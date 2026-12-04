// SlopTank modification notice: added or changed by SlopTank on 2026-10-13, 2026-10-16, 2026-11-15, 2026-11-29, 2026-12-02, 2026-12-03, 2026-12-04.
/**
 * Owns the bounded, reload-surviving video-startup trace, its session storage,
 * and its authenticated Jellyfin client-log upload boundary.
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
import {
    MAX_TRACE_DOCUMENT_BYTES,
    MAX_TRACE_EVENTS,
    TRACE_MEDIA_EVENTS,
    TRACE_SCHEMA_VERSION,
    TRACE_STAGES,
    TRACE_STATUSES,
    sanitizeMediaSnapshot,
    sanitizeTraceFields,
    traceIdentifier
} from './playbackStartupTraceSchema';

const STORAGE_KEY = 'sloptank.playbackStartupTrace.v1';
const SCHEMA_VERSION = 1;
const MAX_INCIDENTS = 4;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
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

const OBSERVATIONAL_STAGES = new Set([...TRACE_MEDIA_EVENTS, 'osd-preparing', 'osd-ready', 'pagehide']);
const ALLOWED_CANCEL_REASONS = new Set(['cancelled', 'item-switch', 'superseded']);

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

function getSessionStorage() {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
        return null;
    }
}

function emptyState() {
    return { version: SCHEMA_VERSION, incidents: [] };
}

/**
 * Reports why a trace could not be recorded or delivered. Trace failures never
 * reach playback, so each one is logged with a stable code instead of vanishing.
 * @param {string} code Stable problem code.
 * @param {object} [detail] Ids, reason codes and error summaries; never tokens or URLs.
 */
function reportTraceProblem(code, detail = {}) {
    console.warn(`[PlaybackStartupTrace] ${code}`, detail);
}

function errorSummary(error) {
    return {
        name: typeof error?.name === 'string' ? error.name : typeof error,
        code: error?.code ?? error?.reasonCode,
        status: error?.response?.status ?? error?.status,
        message: typeof error?.message === 'string' ? error.message.slice(0, 160) : undefined
    };
}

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
    while (queuedFlushApiClients.size > MAX_INCIDENTS) {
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

function utf8Size(value) {
    return new Blob([value]).size;
}

function finiteNumber(value, minimum = 0) {
    return typeof value === 'number' && Number.isFinite(value) && value >= minimum ? value : undefined;
}

function rangeSummary(ranges) {
    if (!ranges || typeof ranges.length !== 'number') return undefined;
    const count = Math.min(ranges.length, 4);
    const summary = [];
    for (let index = 0; index < count; index++) {
        const start = finiteNumber(ranges.start(index));
        const end = finiteNumber(ranges.end(index));
        if (start !== undefined && end !== undefined) summary.push({ start, end });
    }
    return summary;
}

function readState() {
    const storage = getSessionStorage();
    if (!storage) {
        reconcileAttemptMemory([]);
        return emptyState();
    }
    const state = parseStoredState(storage.getItem(STORAGE_KEY));
    reconcileAttemptMemory(state.incidents);
    return state;
}

function parseStoredState(serialized) {
    try {
        const saved = JSON.parse(serialized || 'null');
        if (saved?.version !== SCHEMA_VERSION || !Array.isArray(saved.incidents)) return emptyState();
        const oldest = currentTimeMs() - RETENTION_MS;
        const incidents = saved.incidents.flatMap(record => {
            const startedAtMs = Date.parse(record?.startedAt || '');
            if (!Number.isFinite(startedAtMs) || startedAtMs < oldest || !traceIdentifier(record?.attemptId, 64)
                || !TRACE_STATUSES.has(record.status) || !TRACE_STAGES.has(record.pendingStage)) return [];
            const phaseState = {};
            for (const phase of ['incident', 'completion']) {
                const savedPhase = record.phaseState?.[phase];
                if (savedPhase && Number.isInteger(savedPhase.deliveries) && savedPhase.deliveries >= 0) {
                    phaseState[phase] = {
                        deliveries: Math.min(savedPhase.deliveries, MAX_DELIVERIES_PER_PHASE),
                        acknowledged: savedPhase.acknowledged === true
                    };
                }
            }
            const events = Array.isArray(record.events) ? record.events.flatMap((event, index) => {
                if (!TRACE_STAGES.has(event?.stage)) return [];
                const elapsedMs = finiteNumber(event.elapsedMs);
                if (elapsedMs === undefined) return [];
                const eventDocumentEpoch = traceIdentifier(event.documentEpoch, 64) ? event.documentEpoch : 'legacy';
                const savedEventCounter = Number.isSafeInteger(event.eventCounter) && event.eventCounter >= 0 ? event.eventCounter : index;
                const recordedAtMs = finiteNumber(event.recordedAtMs) ?? (startedAtMs + elapsedMs);
                const eventSnapshot = event.mediaSnapshot && typeof event.mediaSnapshot === 'object' ?
                    sanitizeMediaSnapshot(event.mediaSnapshot) : undefined;
                return [{
                    stage: event.stage,
                    elapsedMs,
                    documentEpoch: eventDocumentEpoch,
                    eventCounter: savedEventCounter,
                    recordedAtMs,
                    ...(eventSnapshot ? { mediaSnapshot: eventSnapshot } : {}),
                    ...sanitizeTraceFields(event)
                }];
            }).slice(-MAX_TRACE_EVENTS) : [];
            return [{
                attemptId: record.attemptId,
                version: SCHEMA_VERSION,
                startedAt: new Date(startedAtMs).toISOString(),
                itemId: traceIdentifier(record.itemId),
                serverId: traceIdentifier(record.serverId),
                status: record.status,
                pendingStage: record.pendingStage,
                events,
                phaseState,
                mediaSnapshot: sanitizeMediaSnapshot(record.mediaSnapshot),
                ...(ALLOWED_CANCEL_REASONS.has(record.cancelReason) ? { cancelReason: record.cancelReason } : {})
            }];
        });
        return { version: SCHEMA_VERSION, incidents: retainIncidents(incidents) };
    } catch (error) {
        reportTraceProblem('trace-state-unreadable', errorSummary(error));
        return emptyState();
    }
}

function trimIncident(record) {
    while (utf8Size(JSON.stringify(record)) > MAX_TRACE_DOCUMENT_BYTES && record.events.length) {
        record.events.shift();
    }
    return record;
}

function retainIncidents(incidents) {
    const protectedRecords = incidents.filter(record => record.status === 'starting' || hasPendingUpload(record));
    const nonUploadable = incidents.filter(record => record.status !== 'starting' && !hasPendingUpload(record));
    const retainedProtected = protectedRecords.slice(-MAX_INCIDENTS);
    if (protectedRecords.length > retainedProtected.length) {
        // The schema has a hard four-record cap; retain the newest uploadable
        // incidents and active starts deterministically; expose overflow without IDs.
        console.warn('[PlaybackStartupTrace] protected trace retention cap reached');
    }
    const retainedIds = new Set(retainedProtected.map(record => record.attemptId));
    const available = MAX_INCIDENTS - retainedProtected.length;
    const retainedOther = available > 0 ? nonUploadable.slice(-available) : [];
    for (const record of retainedOther) retainedIds.add(record.attemptId);
    return incidents.filter(record => retainedIds.has(record.attemptId)).map(trimIncident);
}

function writeState(state) {
    const storage = getSessionStorage();
    if (!storage) {
        reportTraceProblem('trace-write-failed', { reason: 'storage-unavailable' });
        return false;
    }
    let candidate = state;
    let lastError;
    for (let pass = 0; pass < 3; pass++) {
        try {
            candidate = mergeStates(parseStoredState(storage.getItem(STORAGE_KEY)), candidate);
            candidate.incidents = retainIncidents(candidate.incidents);
            const serialized = JSON.stringify(candidate);
            storage.setItem(STORAGE_KEY, serialized);
            const readback = storage.getItem(STORAGE_KEY);
            if (readback === serialized) {
                reconcileAttemptMemory(candidate.incidents);
                return true;
            }
            candidate = mergeStates(parseStoredState(readback), candidate);
        } catch (error) {
            // Retry one bounded re-read/merge cycle after storage races or quota
            // failures; diagnostic storage never rejects playback work.
            lastError = error;
        }
    }
    reportTraceProblem('trace-write-failed', lastError ? { reason: 'storage-error', error: errorSummary(lastError) } : { reason: 'readback-mismatch' });
    return false;
}

const STATUS_PRECEDENCE = new Map([
    ['starting', 0], ['abandoned', 1], ['incident', 2], ['complete', 3], ['cancelled', 4]
]);

function compareEvents(left, right) {
    return left.recordedAtMs - right.recordedAtMs
        || left.documentEpoch.localeCompare(right.documentEpoch)
        || left.eventCounter - right.eventCounter;
}

function eventIdentity(event) {
    return `${event.documentEpoch}:${event.eventCounter}`;
}

function mergePhaseStates(left = {}, right = {}) {
    const result = {};
    for (const phase of ['incident', 'completion']) {
        const a = left[phase];
        const b = right[phase];
        if (!a && !b) continue;
        result[phase] = {
            deliveries: Math.max(a?.deliveries || 0, b?.deliveries || 0),
            acknowledged: a?.acknowledged === true || b?.acknowledged === true
        };
    }
    return result;
}

function mergeRecords(latest, candidate) {
    if (!latest) return candidate;
    if (!candidate) return latest;
    const byIdentity = new Map();
    for (const event of [...latest.events, ...candidate.events]) byIdentity.set(eventIdentity(event), event);
    const events = Array.from(byIdentity.values()).sort(compareEvents).slice(-MAX_TRACE_EVENTS);
    const operationEvents = events.filter(event => !OBSERVATIONAL_STAGES.has(event.stage));
    const latestOperation = operationEvents[operationEvents.length - 1];
    const newestMedia = events.slice().reverse().find(event => event.mediaSnapshot);
    const candidatePrecedence = STATUS_PRECEDENCE.get(candidate.status);
    const latestPrecedence = STATUS_PRECEDENCE.get(latest.status);
    const status = candidatePrecedence > latestPrecedence ? candidate.status : latest.status;
    return {
        ...latest,
        ...candidate,
        startedAt: latest.startedAt,
        status,
        pendingStage: latestOperation?.stage || latest.pendingStage,
        events,
        phaseState: mergePhaseStates(latest.phaseState, candidate.phaseState),
        mediaSnapshot: newestMedia?.mediaSnapshot || candidate.mediaSnapshot || latest.mediaSnapshot || {}
    };
}

function mergeStates(latest, candidate) {
    const byAttempt = new Map();
    for (const record of latest.incidents) byAttempt.set(record.attemptId, record);
    for (const record of candidate.incidents) {
        byAttempt.set(record.attemptId, mergeRecords(byAttempt.get(record.attemptId), record));
    }
    return { version: SCHEMA_VERSION, incidents: retainIncidents(Array.from(byAttempt.values())) };
}

function findAttempt(state, attemptId) {
    return state.incidents.find(record => record.attemptId === attemptId);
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
        mediaReadyState: finiteNumber(element.readyState),
        mediaNetworkState: finiteNumber(element.networkState),
        currentTime: finiteNumber(element.currentTime),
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
    while (utf8Size(serializePlaybackStartupDelivery(text, MAX_DELIVERIES_PER_PHASE)) > MAX_TRACE_DOCUMENT_BYTES && body.events.length) {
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

function uploadPhases(record) {
    return record.status === 'complete' ? ['incident', 'completion'] : ['incident'];
}

function isPhasePending(record, phase) {
    const phaseState = record.phaseState[phase];
    return Boolean(phaseState) && !phaseState.acknowledged && phaseState.deliveries < MAX_DELIVERIES_PER_PHASE;
}

function hasPendingUpload(record) {
    return uploadPhases(record).some(phase => isPhasePending(record, phase));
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

function publicTraceRecord(record) {
    return {
        ...record,
        events: record.events.map(event => Object.fromEntries(Object.entries(event).filter(([key]) =>
            !['documentEpoch', 'eventCounter', 'recordedAtMs', 'mediaSnapshot'].includes(key)
        )))
    };
}

async function flushPhase(apiClient, record, phase) {
    const payloadTemplate = serializablePhaseTemplate(publicTraceRecord(record), phase);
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
        const timer = setTimeout(() => void flushPendingPlaybackStartupTraces(apiClient), retryInMs);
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
            version: SCHEMA_VERSION,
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
        const event = appendEvent(record, stage, fields, !OBSERVATIONAL_STAGES.has(stage));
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
        appendEvent(record, stage, fields, !OBSERVATIONAL_STAGES.has(stage));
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
        const event = appendEvent(record, stage, { outcome: 'complete' }, !OBSERVATIONAL_STAGES.has(stage));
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
        record.cancelReason = ALLOWED_CANCEL_REASONS.has(reason) ? reason : 'cancelled';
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
    return STORAGE_KEY;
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
