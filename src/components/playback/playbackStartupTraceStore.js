// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
/**
 * Owns the reload-surviving playback startup trace store: one session storage
 * document holding the newest trace records, validated when read, merged with
 * concurrent writers and bounded when written. It only persists records; the
 * recorder and the upload pass in playbackStartupTrace.js decide what they hold.
 * @module playbackStartupTraceStore
 */
import { currentTimeMs } from '../../utils/clock';
import { MAX_DELIVERIES_PER_PHASE } from './playbackStartupTraceDeliveryJournal';
import { errorSummary, reportTraceProblem } from './playbackStartupTraceProblems';
import {
    MAX_TRACE_DOCUMENT_BYTES,
    MAX_TRACE_EVENTS,
    TRACE_OBSERVATIONAL_STAGES,
    TRACE_STAGES,
    TRACE_STATUSES,
    nonNegativeNumber,
    sanitizeMediaSnapshot,
    sanitizeTraceFields,
    traceIdentifier,
    traceTextBytes
} from './playbackStartupTraceSchema';

/** Session storage key of the trace document. */
export const TRACE_STORAGE_KEY = 'sloptank.playbackStartupTrace.v1';
/** Version of the stored trace document and of each record in it. */
export const TRACE_STATE_VERSION = 1;
/** Most trace records the document keeps. */
export const MAX_TRACE_RECORDS = 4;
/** Reasons a cancelled trace may carry. */
export const TRACE_CANCEL_REASONS = new Set(['cancelled', 'item-switch', 'superseded']);
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function getSessionStorage() {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch (error) {
        // Browser settings can block storage outright; traces then read as empty.
        reportTraceProblem('trace-storage-blocked', errorSummary(error));
        return null;
    }
}

function emptyState() {
    return { version: TRACE_STATE_VERSION, incidents: [] };
}

/**
 * Lists the upload phases a record owes: its incident and, once complete, its late completion.
 * @param {object} record Stored trace record.
 * @returns {Array<'incident'|'completion'>} Phases in upload order.
 */
export function uploadPhases(record) {
    return record.status === 'complete' ? ['incident', 'completion'] : ['incident'];
}

/**
 * Tells whether a phase still owes an upload: started, unacknowledged and within its delivery budget.
 * @param {object} record Stored trace record.
 * @param {'incident'|'completion'} phase Upload phase.
 * @returns {boolean} True when the phase should still be uploaded.
 */
export function isPhasePending(record, phase) {
    const phaseState = record.phaseState[phase];
    return Boolean(phaseState) && !phaseState.acknowledged && phaseState.deliveries < MAX_DELIVERIES_PER_PHASE;
}

/**
 * Tells whether any phase of a record still owes an upload.
 * @param {object} record Stored trace record.
 * @returns {boolean} True when the record must be kept for delivery.
 */
export function hasPendingUpload(record) {
    return uploadPhases(record).some(phase => isPhasePending(record, phase));
}

/**
 * Finds one trace record by its attempt id.
 * @param {{incidents: object[]}} state Trace state.
 * @param {string} attemptId Trace id.
 * @returns {object|undefined} The record, when the state holds it.
 */
export function findAttempt(state, attemptId) {
    return state.incidents.find(record => record.attemptId === attemptId);
}

function parseStoredState(serialized) {
    try {
        const saved = JSON.parse(serialized || 'null');
        if (saved?.version !== TRACE_STATE_VERSION || !Array.isArray(saved.incidents)) return emptyState();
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
                const elapsedMs = nonNegativeNumber(event.elapsedMs);
                if (elapsedMs === undefined) return [];
                const eventDocumentEpoch = traceIdentifier(event.documentEpoch, 64) ? event.documentEpoch : 'legacy';
                const savedEventCounter = Number.isSafeInteger(event.eventCounter) && event.eventCounter >= 0 ? event.eventCounter : index;
                const recordedAtMs = nonNegativeNumber(event.recordedAtMs) ?? (startedAtMs + elapsedMs);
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
                version: TRACE_STATE_VERSION,
                startedAt: new Date(startedAtMs).toISOString(),
                itemId: traceIdentifier(record.itemId),
                serverId: traceIdentifier(record.serverId),
                status: record.status,
                pendingStage: record.pendingStage,
                events,
                phaseState,
                mediaSnapshot: sanitizeMediaSnapshot(record.mediaSnapshot),
                ...(TRACE_CANCEL_REASONS.has(record.cancelReason) ? { cancelReason: record.cancelReason } : {})
            }];
        });
        return { version: TRACE_STATE_VERSION, incidents: retainIncidents(incidents) };
    } catch (error) {
        reportTraceProblem('trace-state-unreadable', errorSummary(error));
        return emptyState();
    }
}

function trimIncident(record) {
    while (traceTextBytes(JSON.stringify(record)) > MAX_TRACE_DOCUMENT_BYTES && record.events.length) {
        record.events.shift();
    }
    return record;
}

function retainIncidents(incidents) {
    const protectedRecords = incidents.filter(record => record.status === 'starting' || hasPendingUpload(record));
    const nonUploadable = incidents.filter(record => record.status !== 'starting' && !hasPendingUpload(record));
    const retainedProtected = protectedRecords.slice(-MAX_TRACE_RECORDS);
    if (protectedRecords.length > retainedProtected.length) {
        // The schema has a hard four-record cap; retain the newest uploadable
        // incidents and active starts deterministically; expose overflow without IDs.
        console.warn('[PlaybackStartupTrace] protected trace retention cap reached');
    }
    const retainedIds = new Set(retainedProtected.map(record => record.attemptId));
    const available = MAX_TRACE_RECORDS - retainedProtected.length;
    const retainedOther = available > 0 ? nonUploadable.slice(-available) : [];
    for (const record of retainedOther) retainedIds.add(record.attemptId);
    return incidents.filter(record => retainedIds.has(record.attemptId)).map(trimIncident);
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
    const operationEvents = events.filter(event => !TRACE_OBSERVATIONAL_STAGES.has(event.stage));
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
    return { version: TRACE_STATE_VERSION, incidents: retainIncidents(Array.from(byAttempt.values())) };
}

/**
 * Reads the stored trace document; a missing, unreadable or expired one reads as empty.
 * @returns {{version: number, incidents: object[]}} Current trace state.
 */
export function readTraceState() {
    const storage = getSessionStorage();
    return storage ? parseStoredState(storage.getItem(TRACE_STORAGE_KEY)) : emptyState();
}

/**
 * Merges a changed state into the stored document and confirms it by reading it back.
 * @param {{version: number, incidents: object[]}} state Changed trace state.
 * @returns {object[]|undefined} The records now stored, or undefined when the write failed (already reported).
 */
export function writeTraceState(state) {
    const storage = getSessionStorage();
    if (!storage) {
        reportTraceProblem('trace-write-failed', { reason: 'storage-unavailable' });
        return undefined;
    }
    let candidate = state;
    let lastError;
    for (let pass = 0; pass < 3; pass++) {
        try {
            candidate = mergeStates(parseStoredState(storage.getItem(TRACE_STORAGE_KEY)), candidate);
            candidate.incidents = retainIncidents(candidate.incidents);
            const serialized = JSON.stringify(candidate);
            storage.setItem(TRACE_STORAGE_KEY, serialized);
            const readback = storage.getItem(TRACE_STORAGE_KEY);
            if (readback === serialized) {
                return candidate.incidents;
            }
            candidate = mergeStates(parseStoredState(readback), candidate);
        } catch (error) {
            // Retry one bounded re-read/merge cycle after storage races or quota
            // failures; diagnostic storage never rejects playback work.
            lastError = error;
        }
    }
    reportTraceProblem('trace-write-failed', lastError ? { reason: 'storage-error', error: errorSummary(lastError) } : { reason: 'readback-mismatch' });
    return undefined;
}
