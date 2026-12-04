// SlopTank modification notice: added or changed by SlopTank on 2026-10-13, 2026-10-16, 2026-11-15, 2026-11-29, 2026-12-02, 2026-12-03, 2026-12-04.
/**
 * Owns the bounded video-startup trace recorder and its authenticated Jellyfin
 * client-log upload boundary. playbackStartupTraceStore.js persists the traces
 * in session storage across reloads.
 * @module playbackStartupTrace
 */
import { getClientLogApi } from '@jellyfin/sdk/lib/utils/api/client-log-api';
import { getSystemApi } from '@jellyfin/sdk/lib/utils/api/system-api';

import { currentTimeMs } from '../../utils/clock';
import { randomId } from '../../utils/random.ts';
import { toApi } from '../../utils/jellyfin-apiclient/compat';
import {
    MAX_DELIVERIES_PER_PHASE,
    acknowledgePlaybackStartupDelivery,
    claimPlaybackStartupDelivery,
    failPlaybackStartupDelivery,
    readPlaybackStartupDeliveryMirrors,
    serializePlaybackStartupDelivery
} from './playbackStartupTraceDeliveryJournal';
import { errorSummary, reportTraceProblem } from './playbackStartupTraceProblems';
import {
    MAX_TRACE_DOCUMENT_BYTES,
    MAX_TRACE_EVENTS,
    TRACE_OBSERVATIONAL_STAGES,
    TRACE_SCHEMA_VERSION,
    TRACE_STAGES,
    nonNegativeNumber,
    sanitizeMediaSnapshot,
    sanitizeTraceFields,
    traceIdentifier,
    traceTextBytes
} from './playbackStartupTraceSchema';
import {
    MAX_TRACE_RECORDS,
    TRACE_CANCEL_REASONS,
    TRACE_STATE_VERSION,
    TRACE_STORAGE_KEY,
    findAttempt,
    hasPendingUpload,
    isPhasePending,
    readTraceState,
    uploadPhases,
    writeTraceState
} from './playbackStartupTraceStore';

// The startup targets are 2 s (3 s under heavy load) to first frame, so an
// incident is filed at 5 s, while the stage that is still pending is known.
const WATCHDOG_MS = 5 * 1000;
const UPLOAD_TIMEOUT_MS = 20_000;
// An upload pass first asks the server whether it answers at all, so an
// outage never spends one of a phase's bounded deliveries.
const PING_TIMEOUT_MS = 10_000;
const UNREACHABLE_RETRY_DELAYS_MS = [2000, 5000, 10_000, 30_000];
// These journal refusals come from a busy or contended IndexedDB and clear on
// their own, so the phase is tried again instead of waiting for a new trigger.
const TRANSIENT_JOURNAL_REFUSALS = new Set([
    'operation-timeout', 'operation-aborted', 'open-blocked', 'versionchange',
    'transaction-failed', 'transaction-aborted', 'readback-mismatch', 'journal-operation-failed'
]);
const JOURNAL_RETRY_DELAY_MS = 30_000;

const timers = new Map();
const monotonicStarts = new Map();
const apiClients = new Map();
const queuedFlushApiClients = new Map();
const retryWakeups = new Map();
const unreachableRetries = new Map();
const documentEpoch = randomId();
let eventCounter = 0;
let flushInFlight;
let lifecycleListenersBound = false;
let deliveryJournal = {
    acknowledgeDelivery: acknowledgePlaybackStartupDelivery,
    claimDelivery: claimPlaybackStartupDelivery,
    readDeliveryMirrors: readPlaybackStartupDeliveryMirrors,
    recordDeliveryFailure: failPlaybackStartupDelivery
};

const defaultDeliveryJournal = deliveryJournal;

function cleanupAttemptMemory(attemptId) {
    const timer = timers.get(attemptId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(attemptId);
    monotonicStarts.delete(attemptId);
    apiClients.delete(attemptId);
}

function clearAttemptTimer(attemptId) {
    const timer = timers.get(attemptId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(attemptId);
}

function reconcileAttemptMemory(incidents) {
    const retained = new Map(incidents.map(record => [record.attemptId, record]));
    for (const attemptId of timers.keys()) {
        if (retained.get(attemptId)?.status !== 'starting') clearAttemptTimer(attemptId);
    }
    for (const attemptId of monotonicStarts.keys()) {
        const record = retained.get(attemptId);
        if (!record || (record.status !== 'starting' && record.status !== 'incident')) monotonicStarts.delete(attemptId);
    }
    for (const attemptId of apiClients.keys()) {
        const record = retained.get(attemptId);
        if (!record || (record.status !== 'starting' && record.status !== 'incident'
            && !(record.status === 'complete' && hasPendingUpload(record)))) apiClients.delete(attemptId);
    }
    for (const serverId of queuedFlushApiClients.keys()) {
        if (!incidents.some(record => record.serverId === serverId && hasPendingUpload(record))) {
            queuedFlushApiClients.delete(serverId);
        }
    }
    while (queuedFlushApiClients.size > MAX_TRACE_RECORDS) {
        queuedFlushApiClients.delete(queuedFlushApiClients.keys().next().value);
    }
    for (const serverId of unreachableRetries.keys()) {
        if (!incidents.some(record => record.serverId === serverId && hasPendingUpload(record))) {
            clearUnreachableRetry(serverId);
        }
    }
    const retainedPhases = new Map();
    for (const record of incidents) {
        for (const phase of uploadPhases(record)) {
            if (isPhasePending(record, phase)) {
                retainedPhases.set(phaseWakeupKey(record.serverId, record.attemptId, phase), true);
            }
        }
    }
    for (const [key, wakeup] of retryWakeups) {
        if (!retainedPhases.has(key)) {
            clearTimeout(wakeup.timer);
            retryWakeups.delete(key);
        }
    }
}

function rangeSummary(ranges) {
    if (!ranges || typeof ranges.length !== 'number') return undefined;
    const count = Math.min(ranges.length, 4);
    const summary = [];
    for (let index = 0; index < count; index++) {
        const start = nonNegativeNumber(ranges.start(index));
        const end = nonNegativeNumber(ranges.end(index));
        if (start !== undefined && end !== undefined) summary.push({ start, end });
    }
    return summary;
}

function readState() {
    const state = readTraceState();
    reconcileAttemptMemory(state.incidents);
    return state;
}

function writeState(state) {
    const stored = writeTraceState(state);
    if (stored) reconcileAttemptMemory(stored);
    return Boolean(stored);
}

function appendEvent(record, stage, fields = {}, updatePendingStage = true) {
    if (!TRACE_STAGES.has(stage)) {
        reportTraceProblem('trace-stage-unknown', { attemptId: record.attemptId, stage: traceIdentifier(stage, 64) ?? 'invalid' });
        return;
    }
    const event = {
        stage,
        elapsedMs: Math.max(0, Math.round(monotonicNow() - (monotonicStarts.get(record.attemptId) ?? monotonicNow()))),
        documentEpoch,
        eventCounter: ++eventCounter,
        recordedAtMs: currentTimeMs(),
        ...sanitizeTraceFields(fields)
    };
    if (updatePendingStage) record.pendingStage = stage;
    record.events.push(event);
    if (record.events.length > MAX_TRACE_EVENTS) record.events.splice(0, record.events.length - MAX_TRACE_EVENTS);
    return event;
}

function monotonicNow() {
    try {
        return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : currentTimeMs();
    } catch {
        return currentTimeMs();
    }
}

function mediaSnapshot(element) {
    if (!element) return {};
    const snapshot = {
        mediaReadyState: nonNegativeNumber(element.readyState),
        mediaNetworkState: nonNegativeNumber(element.networkState),
        currentTime: nonNegativeNumber(element.currentTime),
        buffered: rangeSummary(element.buffered),
        seekable: rangeSummary(element.seekable)
    };
    if (Number.isInteger(element.error?.code) && element.error.code >= 0) {
        snapshot.mediaErrorCode = element.error.code;
    }
    return sanitizeMediaSnapshot(snapshot);
}

function bindLifecycleListeners() {
    if (lifecycleListenersBound || typeof window === 'undefined') return;
    lifecycleListenersBound = true;
    const onPageExit = () => {
        const state = readState();
        let changed = false;
        const apiClientsToFlush = new Set();
        for (const record of state.incidents) {
            if (record.status !== 'starting') continue;
            record.status = 'abandoned';
            record.phaseState.incident ||= { deliveries: 0, acknowledged: false };
            appendEvent(record, 'pagehide', { outcome: 'abandoned' }, false);
            record.mediaSnapshot ||= {};
            changed = true;
            const timer = timers.get(record.attemptId);
            if (timer !== undefined) clearTimeout(timer);
            timers.delete(record.attemptId);
            const apiClient = apiClients.get(record.attemptId);
            if (apiClient) apiClientsToFlush.add(apiClient);
        }
        if (changed) writeState(state);
        for (const apiClient of apiClientsToFlush) void flushPendingPlaybackStartupTraces(apiClient);
    };
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
}

function armWatchdog(attemptId) {
    const oldTimer = timers.get(attemptId);
    if (oldTimer !== undefined) clearTimeout(oldTimer);
    const timer = setTimeout(() => {
        if (timers.get(attemptId) === timer) timers.delete(attemptId);
        const state = readState();
        const record = findAttempt(state, attemptId);
        if (!record || record.status !== 'starting') {
            cleanupAttemptMemory(attemptId);
            return;
        }
        record.status = 'incident';
        record.phaseState.incident ||= { deliveries: 0, acknowledged: false };
        appendEvent(record, record.pendingStage || 'route', { outcome: 'rejected' });
        record.mediaSnapshot ||= {};
        writeState(state);
        const apiClient = apiClients.get(attemptId);
        if (apiClient) void flushPendingPlaybackStartupTraces(apiClient);
    }, WATCHDOG_MS);
    timers.set(attemptId, timer);
}

function serializablePhaseTemplate(record, phase) {
    const body = {
        version: TRACE_SCHEMA_VERSION,
        attemptId: record.attemptId,
        phase,
        startedAt: record.startedAt,
        elapsedMs: record.events[record.events.length - 1]?.elapsedMs || 0,
        ...(record.itemId ? { itemId: record.itemId } : {}),
        serverId: record.serverId,
        status: record.status,
        pendingStage: record.pendingStage,
        events: record.events.slice(-MAX_TRACE_EVENTS).map(event => Object.fromEntries(Object.entries(event).filter(([key]) =>
            !['documentEpoch', 'eventCounter', 'recordedAtMs', 'mediaSnapshot'].includes(key)
        ))),
        mediaSnapshot: record.mediaSnapshot || {}
    };
    let text = JSON.stringify(body);
    while (traceTextBytes(serializePlaybackStartupDelivery(text, MAX_DELIVERIES_PER_PHASE)) > MAX_TRACE_DOCUMENT_BYTES && body.events.length) {
        body.events.shift();
        text = JSON.stringify(body);
    }
    return text;
}

async function dispatchIncident(apiClient, template, deliveryOrdinal) {
    const body = serializePlaybackStartupDelivery(template, deliveryOrdinal);
    // This generated SDK method declares File, but serializes every non-string
    // body as JSON (including Blob/File) before its text/plain POST. A string
    // preserves the exact bounded document at the actual SDK transport seam.
    return getClientLogApi(toApi(apiClient)).logFile({ body }, { timeout: UPLOAD_TIMEOUT_MS });
}

function serverIdFromApiClient(apiClient) {
    try {
        return apiClient.serverId?.() || apiClient.serverInfo?.()?.Id;
    } catch (error) {
        reportTraceProblem('server-id-unreadable', errorSummary(error));
        return undefined;
    }
}

function journalInput(record, phase, payloadTemplate) {
    return {
        serverId: record.serverId,
        attemptId: record.attemptId,
        phase,
        attemptStartedAtMs: Date.parse(record.startedAt),
        payloadTemplate,
        documentEpoch
    };
}

function phaseWakeupKey(serverId, attemptId, phase) {
    return JSON.stringify([serverId, attemptId, phase]);
}

function clearDeliveryWakeup(serverId, attemptId, phase) {
    const key = phaseWakeupKey(serverId, attemptId, phase);
    const existing = retryWakeups.get(key);
    if (existing) clearTimeout(existing.timer);
    retryWakeups.delete(key);
}

function scheduleDeliveryWakeup(apiClient, record, phase, retryAtMs) {
    if (!record.serverId || !Number.isFinite(retryAtMs)) return;
    const key = phaseWakeupKey(record.serverId, record.attemptId, phase);
    const existing = retryWakeups.get(key);
    if (existing && existing.retryAtMs <= retryAtMs) return;
    if (existing) clearTimeout(existing.timer);
    const delay = Math.max(0, retryAtMs - currentTimeMs());
    const timer = setTimeout(() => {
        retryWakeups.delete(key);
        void flushPendingPlaybackStartupTraces(apiClient);
    }, delay);
    retryWakeups.set(key, { timer, retryAtMs });
}

/**
 * Copies the journal's delivery count and acknowledgement into the trace.
 * @param {object} record Trace record whose phase was claimed.
 * @param {'incident'|'completion'} phase Upload phase.
 * @returns {Promise<object|undefined>} The journal row's mirror, when readable.
 */
async function reconcileJournalMirror(record, phase) {
    if (!record?.serverId) return undefined;
    const request = {
        serverId: record.serverId,
        attemptId: record.attemptId,
        phase,
        attemptStartedAtMs: Date.parse(record.startedAt)
    };
    const result = await deliveryJournal.readDeliveryMirrors([request]);
    if (result.kind !== 'read') {
        reportTraceProblem('delivery-mirror-unreadable', { attemptId: record.attemptId, phase, reasonCode: result.reasonCode });
        return undefined;
    }
    const mirror = result.rows.find(row => row.serverId === record.serverId
        && row.attemptId === record.attemptId && row.phase === phase);
    const state = readState();
    const current = findAttempt(state, record.attemptId);
    if (mirror && current) {
        const previous = current.phaseState[phase];
        current.phaseState[phase] = {
            deliveries: Math.max(previous?.deliveries || 0, mirror.deliveries),
            acknowledged: previous?.acknowledged === true || mirror.acknowledged
        };
        writeState(state);
    }
    return mirror;
}

function isDefiniteHttpFailure(error) {
    const status = error?.response?.status ?? error?.status;
    return Number.isInteger(status) && status >= 100 && status <= 599;
}

async function flushPhase(apiClient, record, phase) {
    const payloadTemplate = serializablePhaseTemplate(record, phase);
    const request = journalInput(record, phase, payloadTemplate);
    const claim = await deliveryJournal.claimDelivery(request);
    if (claim.kind === 'claimed') {
        await deliverClaim(apiClient, record, phase, request, claim);
    } else if (claim.kind === 'defer') {
        scheduleDeliveryWakeup(apiClient, record, phase, claim.retryAtMs);
    } else if (claim.kind === 'done') {
        clearDeliveryWakeup(record.serverId, record.attemptId, phase);
        const mirror = await reconcileJournalMirror(record, phase);
        if (mirror && !mirror.acknowledged) {
            reportTraceProblem('delivery-budget-exhausted', { attemptId: record.attemptId, phase, deliveries: mirror.deliveries });
        }
    } else {
        const retrying = TRANSIENT_JOURNAL_REFUSALS.has(claim.reasonCode);
        reportTraceProblem('delivery-refused', { attemptId: record.attemptId, phase, reasonCode: claim.reasonCode, retrying });
        if (retrying) scheduleDeliveryWakeup(apiClient, record, phase, currentTimeMs() + JOURNAL_RETRY_DELAY_MS);
    }
}

function mirrorClaim(attemptId, phase, ordinal) {
    const state = readState();
    const current = findAttempt(state, attemptId);
    if (!current) return true;
    const previous = current.phaseState[phase];
    current.phaseState[phase] = {
        deliveries: Math.max(previous?.deliveries || 0, ordinal),
        acknowledged: previous?.acknowledged === true
    };
    return writeState(state);
}

/**
 * Sends one claimed delivery and settles its claim in the journal.
 * @param {object} apiClient Signed-in legacy Jellyfin API client.
 * @param {object} record Trace record being delivered.
 * @param {'incident'|'completion'} phase Upload phase.
 * @param {object} request Journal binding for the phase.
 * @param {{claimId: string, ordinal: number, payloadTemplate: string, expiresAtMs: number}} claim Granted claim.
 */
async function deliverClaim(apiClient, record, phase, request, claim) {
    const claimed = { ...request, claimId: claim.claimId, ordinal: claim.ordinal };
    const delivery = { attemptId: record.attemptId, phase, ordinal: claim.ordinal };
    if (!mirrorClaim(record.attemptId, phase, claim.ordinal)) {
        // writeState has reported the storage failure; release the unsent claim.
        settleUnsentClaim(apiClient, record, phase, claim, await deliveryJournal.recordDeliveryFailure(claimed));
        return;
    }
    try {
        await dispatchIncident(apiClient, claim.payloadTemplate, claim.ordinal);
    } catch (error) {
        if (isDefiniteHttpFailure(error)) {
            reportTraceProblem('delivery-upload-failed', { ...delivery, error: errorSummary(error) });
            const settlement = await deliveryJournal.recordDeliveryFailure(claimed);
            await reconcileJournalMirror(record, phase);
            settleUnsentClaim(apiClient, record, phase, claim, settlement);
        } else {
            // A timeout, abort or missing HTTP response has unknown server
            // settlement. Keep the lease unchanged until its fixed expiry.
            reportTraceProblem('delivery-upload-unanswered', { ...delivery, error: errorSummary(error) });
            if (claim.ordinal >= MAX_DELIVERIES_PER_PHASE) reportTraceProblem('delivery-budget-exhausted', delivery);
            else scheduleDeliveryWakeup(apiClient, record, phase, claim.expiresAtMs);
        }
        return;
    }
    const settlement = await deliveryJournal.acknowledgeDelivery(claimed);
    if (settlement.kind === 'committed') {
        clearDeliveryWakeup(record.serverId, record.attemptId, phase);
    } else {
        reportTraceProblem('delivery-acknowledgement-unsettled', { ...delivery, kind: settlement.kind, reasonCode: settlement.reasonCode });
        scheduleDeliveryWakeup(apiClient, record, phase, claim.expiresAtMs);
    }
    await reconcileJournalMirror(record, phase);
}

function settleUnsentClaim(apiClient, record, phase, claim, settlement) {
    const delivery = { attemptId: record.attemptId, phase, ordinal: claim.ordinal };
    if (settlement.kind !== 'committed') {
        // The failure was not recorded, so the claim stays leased until it expires.
        reportTraceProblem('delivery-failure-unsettled', { ...delivery, kind: settlement.kind, reasonCode: settlement.reasonCode });
        scheduleDeliveryWakeup(apiClient, record, phase, claim.expiresAtMs);
    } else if (Number.isFinite(settlement.retryAtMs)) {
        scheduleDeliveryWakeup(apiClient, record, phase, settlement.retryAtMs);
    } else {
        reportTraceProblem('delivery-budget-exhausted', delivery);
    }
}

function clearUnreachableRetry(serverId) {
    const retry = unreachableRetries.get(serverId);
    if (retry) clearTimeout(retry.timer);
    unreachableRetries.delete(serverId);
}

/**
 * Asks the server whether it answers before a delivery is claimed. While it
 * does not, the pass retries on a backoff and spends no delivery.
 * @param {object} apiClient Signed-in legacy Jellyfin API client.
 * @param {string} serverId Server the pending phases belong to.
 * @returns {Promise<boolean>} True when the server answered the ping.
 */
async function serverAnswers(apiClient, serverId) {
    try {
        await getSystemApi(toApi(apiClient)).getPingSystem({ timeout: PING_TIMEOUT_MS });
    } catch (error) {
        const failures = (unreachableRetries.get(serverId)?.failures || 0) + 1;
        const retryInMs = UNREACHABLE_RETRY_DELAYS_MS[Math.min(failures, UNREACHABLE_RETRY_DELAYS_MS.length) - 1];
        reportTraceProblem('server-unreachable', { failures, retryInMs, error: errorSummary(error) });
        clearUnreachableRetry(serverId);
        const timer = setTimeout(() => {
            void flushPendingPlaybackStartupTraces(apiClient);
        }, retryInMs);
        unreachableRetries.set(serverId, { failures, timer });
        return false;
    }
    clearUnreachableRetry(serverId);
    return true;
}

/**
 * Starts and persists a video-startup trace before the caller begins an async
 * operation. The generated id is safe on the app's plain-HTTP LAN origin.
 * @param {{itemId?: string, serverId?: string, startupTraceId?: string, apiClient?: object, stage?: string, fields?: object, element?: HTMLMediaElement}} options Trace identity and first pending stage.
 * @returns {string|undefined} Trace id, or undefined when trace creation fails.
 */
export function beginPlaybackStartupTrace(options = {}) {
    try {
        const state = readState();
        const attemptId = traceIdentifier(options.startupTraceId, 64) || randomId();
        const existing = findAttempt(state, attemptId);
        if (existing) {
            if (options.apiClient) apiClients.set(attemptId, options.apiClient);
            return attemptId;
        }
        const now = currentTimeMs();
        const record = {
            attemptId,
            version: TRACE_STATE_VERSION,
            startedAt: new Date(now).toISOString(),
            itemId: traceIdentifier(options.itemId),
            serverId: traceIdentifier(options.serverId || serverIdFromApiClient(options.apiClient)),
            status: 'starting',
            pendingStage: TRACE_STAGES.has(options.stage) ? options.stage : 'route',
            events: [],
            phaseState: {},
            mediaSnapshot: options.element ? mediaSnapshot(options.element) : {}
        };
        monotonicStarts.set(attemptId, monotonicNow());
        appendEvent(record, record.pendingStage, { ...options.fields, outcome: 'begin' });
        state.incidents.push(record);
        const persisted = writeState(state);
        bindLifecycleListeners();
        if (!persisted || !state.incidents.some(item => item.attemptId === attemptId)) {
            cleanupAttemptMemory(attemptId);
            return undefined;
        }
        if (options.apiClient) apiClients.set(attemptId, options.apiClient);
        if (!record.serverId) reportTraceProblem('trace-without-server', { attemptId, stage: record.pendingStage });
        if (options.stage !== 'recovery-stall') armWatchdog(attemptId);
        if (options.apiClient && state.incidents.some(item => item.attemptId !== attemptId && hasPendingUpload(item))) {
            void flushPendingPlaybackStartupTraces(options.apiClient);
        }
        return attemptId;
    } catch (error) {
        reportTraceProblem('trace-begin-failed', errorSummary(error));
        return undefined;
    }
}

/**
 * Records a sanitized stage transition synchronously before the next await.
 * @param {string|undefined} attemptId Trace id returned by beginPlaybackStartupTrace.
 * @param {string} stage Named operation or media event.
 * @param {object} [fields] Strictly filtered numeric/enumerated metadata.
 * @param {HTMLMediaElement} [element] Media element used for a safe state snapshot.
 */
export function recordPlaybackStartupTrace(attemptId, stage, fields, element) {
    if (!attemptId) return;
    try {
        const state = readState();
        const record = findAttempt(state, attemptId);
        if (!record || record.status === 'complete' || record.status === 'cancelled') return;
        const event = appendEvent(record, stage, fields, !TRACE_OBSERVATIONAL_STAGES.has(stage));
        if (element) {
            record.mediaSnapshot = mediaSnapshot(element);
            if (event) event.mediaSnapshot = record.mediaSnapshot;
        }
        writeState(state);
    } catch (error) {
        // Diagnostic failures are intentionally isolated from playback.
        reportTraceProblem('trace-record-failed', { attemptId, stage: traceIdentifier(stage, 64), error: errorSummary(error) });
    }
}

/**
 * Pauses a requested item's watchdog while a separately traced intro plays.
 * @param {string|undefined} attemptId Requested item's trace id.
 */
export function suspendPlaybackStartupTrace(attemptId) {
    if (!attemptId) return;
    const timer = timers.get(attemptId);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(attemptId);
}

/**
 * Restarts a requested item's watchdog when its own startup resumes.
 * @param {string|undefined} attemptId Requested item's trace id.
 */
export function resumePlaybackStartupTrace(attemptId) {
    if (!attemptId) return;
    const state = readState();
    const record = findAttempt(state, attemptId);
    if (record?.status === 'starting') armWatchdog(attemptId);
}

/**
 * Marks a failed stage while preserving only a numeric SDK status, when known.
 * @param {string|undefined} attemptId Trace id.
 * @param {string} stage Failed operation name.
 * @param {object} [fields] Allowlisted fields, normally numeric httpStatus.
 */
export function failPlaybackStartupTrace(attemptId, stage, fields = {}) {
    recordPlaybackIncident(attemptId, stage, { ...fields, outcome: 'rejected' });
}

/**
 * Uploads the complete recovery incident, including successful resumes.
 * @param {string|undefined} attemptId Recovery's trace id.
 * @param {object} fields Sanitized recovery outcome and cause.
 */
export function finishPlaybackRecoveryTrace(attemptId, fields) {
    recordPlaybackIncident(attemptId, 'recovery-outcome', fields);
}

function recordPlaybackIncident(attemptId, stage, fields) {
    if (!attemptId) return;
    try {
        const state = readState();
        const record = findAttempt(state, attemptId);
        if (!record) {
            reportTraceProblem('trace-record-missing', { attemptId, stage: traceIdentifier(stage, 64) });
            return;
        }
        record.status = 'incident';
        record.phaseState.incident ||= { deliveries: 0, acknowledged: false };
        appendEvent(record, stage, fields, !TRACE_OBSERVATIONAL_STAGES.has(stage));
        record.mediaSnapshot ||= {};
        writeState(state);
        const timer = timers.get(attemptId);
        if (timer !== undefined) clearTimeout(timer);
        timers.delete(attemptId);
        const apiClient = apiClients.get(attemptId);
        if (apiClient) void flushPendingPlaybackStartupTraces(apiClient);
    } catch (error) {
        // Error reporting must never reject the playback promise.
        reportTraceProblem('trace-incident-failed', { attemptId, stage: traceIdentifier(stage, 64), error: errorSummary(error) });
    }
}

/**
 * Finishes a startup; fast successes are discarded while incidents retain a
 * single late-completion phase for diagnosis.
 * @param {string|undefined} attemptId Trace id.
 * @param {string} stage Completion stage, usually firstvideoframe or videoready.
 * @param {HTMLMediaElement} [element] Active media element.
 */
export function completePlaybackStartupTrace(attemptId, stage, element) {
    if (!attemptId) return;
    try {
        const state = readState();
        const record = findAttempt(state, attemptId);
        if (!record) return;
        const event = appendEvent(record, stage, { outcome: 'complete' }, !TRACE_OBSERVATIONAL_STAGES.has(stage));
        if (element) {
            record.mediaSnapshot = mediaSnapshot(element);
            if (event) event.mediaSnapshot = record.mediaSnapshot;
        }
        const timer = timers.get(attemptId);
        if (timer !== undefined) clearTimeout(timer);
        timers.delete(attemptId);
        if (record.status === 'starting') {
            record.status = 'complete';
            writeState(state);
            cleanupAttemptMemory(attemptId);
        } else {
            record.status = 'complete';
            record.phaseState.completion ||= { deliveries: 0, acknowledged: false };
            writeState(state);
            const apiClient = apiClients.get(attemptId);
            if (apiClient) void flushPendingPlaybackStartupTraces(apiClient);
        }
    } catch (error) {
        // Completion telemetry is best effort and never affects playback.
        reportTraceProblem('trace-complete-failed', { attemptId, error: errorSummary(error) });
    }
}

/**
 * Marks a cancelled or superseded startup with a bounded reason code.
 * @param {string|undefined} attemptId Trace id.
 * @param {'cancelled'|'item-switch'|'superseded'} reason Safe fixed reason code.
 */
export function cancelPlaybackStartupTrace(attemptId, reason = 'cancelled') {
    if (!attemptId) return;
    try {
        const state = readState();
        const record = findAttempt(state, attemptId);
        if (!record) return;
        const apiClient = apiClients.get(attemptId);
        record.status = 'cancelled';
        appendEvent(record, 'cancelled', { outcome: 'cancelled' });
        record.phaseState.incident ||= { deliveries: 0, acknowledged: false };
        record.cancelReason = TRACE_CANCEL_REASONS.has(reason) ? reason : 'cancelled';
        const timer = timers.get(attemptId);
        if (timer !== undefined) clearTimeout(timer);
        timers.delete(attemptId);
        writeState(state);
        apiClients.delete(attemptId);
        monotonicStarts.delete(attemptId);
        if (apiClient) void flushPendingPlaybackStartupTraces(apiClient);
    } catch (error) {
        // Cancellation telemetry must not interrupt player teardown.
        reportTraceProblem('trace-cancel-failed', { attemptId, error: errorSummary(error) });
    }
}

/**
 * Flushes pending diagnostics through the SDK's authenticated client-log API.
 * A phase's dispatch count is persisted before each POST, bounding retries at
 * two even when the response is lost and the server may have stored the file.
 * The pass pings the server first, so an outage spends none of those two.
 * @param {object} apiClient Signed-in legacy Jellyfin API client.
 * @returns {Promise<void>} Settles after one bounded upload pass.
 */
function flushPending(apiClient, skipPhases = new Set()) {
    const signedInServerId = serverIdFromApiClient(apiClient);
    if (!signedInServerId) {
        if (readState().incidents.some(hasPendingUpload)) reportTraceProblem('delivery-without-server');
        return Promise.resolve();
    }
    if (flushInFlight) {
        queuedFlushApiClients.set(signedInServerId, apiClient);
        return flushInFlight;
    }
    const attemptedPhases = new Set();
    flushInFlight = (async () => {
        try {
            const pending = pendingPhases(readState(), signedInServerId, skipPhases);
            for (const { record, phase } of pending) attemptedPhases.add(`${record.attemptId}:${phase}`);
            if (!pending.length || !(await serverAnswers(apiClient, signedInServerId))) return;
            for (const { record, phase } of pending) await flushPhase(apiClient, record, phase);
        } catch (error) {
            // Upload failure is diagnostic-only and never affects playback or auth;
            // the durable unacknowledged state waits for a later trigger.
            reportTraceProblem('delivery-pass-failed', errorSummary(error));
        }
    })().finally(() => {
        flushInFlight = undefined;
        const queuedApiClients = Array.from(queuedFlushApiClients.values());
        queuedFlushApiClients.clear();
        for (const queuedApiClient of queuedApiClients) {
            void flushPending(queuedApiClient, attemptedPhases);
        }
    });
    return flushInFlight;
}

function pendingPhases(state, serverId, skipPhases) {
    return state.incidents.flatMap(record => {
        if (record.serverId !== serverId || record.status === 'starting') return [];
        return uploadPhases(record)
            .filter(phase => isPhasePending(record, phase) && !skipPhases.has(`${record.attemptId}:${phase}`))
            .map(phase => ({ record, phase }));
    });
}

export function flushPendingPlaybackStartupTraces(apiClient) {
    return flushPending(apiClient);
}

/**
 * Exposes the schema key for contract tests and diagnostics tooling.
 * @returns {string} Session storage key for schema version 1.
 */
export function playbackStartupTraceStorageKey() {
    return TRACE_STORAGE_KEY;
}

/**
 * Returns bounded in-memory ownership counts for source-level contract tests.
 * @returns {{timers: number, monotonicStarts: number, apiClients: number, queuedFlushApiClients: number}} Current trace-owned references.
 */
export function playbackStartupTraceMemoryStatsForTest() {
    return {
        timers: timers.size,
        monotonicStarts: monotonicStarts.size,
        apiClients: apiClients.size,
        queuedFlushApiClients: queuedFlushApiClients.size
    };
}

/** @param {object} journal Test-only adapter for the upload boundary. */
export function setPlaybackStartupTraceDeliveryJournalForTest(journal) {
    deliveryJournal = journal || defaultDeliveryJournal;
}
