// SlopTank modification notice: added or changed by SlopTank on 2026-12-04, 2026-12-05.
/**
 * Owns the playback startup trace document contract: the stages, outcomes and
 * fields a trace may carry, the rule each field obeys, and the shared limits.
 * The trace recorder sanitizes with these rules and the delivery journal
 * validates every upload with the same rules, so a stage or field added for
 * one of them is accepted by the other.
 * @module playbackStartupTraceSchema
 */

/** Version of the uploaded trace document. */
export const TRACE_SCHEMA_VERSION = 1;
/** Newest events kept in one trace and in one uploaded document. */
export const MAX_TRACE_EVENTS = 32;
/** Largest uploaded trace document, in UTF-8 bytes. */
export const MAX_TRACE_DOCUMENT_BYTES = 32768;

/** Upload phases of one trace: the incident itself and a late completion. */
export const TRACE_PHASES = new Set(['incident', 'completion']);
/** Lifecycle states of one trace. */
export const TRACE_STATUSES = new Set(['starting', 'incident', 'abandoned', 'complete', 'cancelled']);
/** Media element events; recording one never changes a trace's pending stage. */
export const TRACE_MEDIA_EVENTS = new Set([
    'loadstart', 'loadedmetadata', 'canplay', 'playing', 'waiting', 'stalled',
    'seeked', 'error', 'abort', 'firstvideoframe', 'videoready'
]);
/** Every stage a trace event may name. */
export const TRACE_STAGES = new Set([
    'route', 'item-fetch', 'translate-items', 'additional-parts', 'intro-lookup',
    'preplay-interceptors', 'bitrate', 'player-choice', 'device-profile',
    'current-user', 'media-streams', 'playback-info', 'stream-info', 'player-play', 'playback-start',
    'create-media-element', 'update-video-url', 'set-current-src', 'osd-preparing',
    'osd-ready', 'pagehide', 'cancelled', ...TRACE_MEDIA_EVENTS,
    'recovery-stall', 'recovery-attempt', 'recovery-outcome'
]);
/** Stages that note what the page or media element did; they never change a trace's pending stage. */
export const TRACE_OBSERVATIONAL_STAGES = new Set([...TRACE_MEDIA_EVENTS, 'osd-preparing', 'osd-ready', 'pagehide']);

const OUTCOMES = new Set(['begin', 'resolved', 'rejected', 'visible', 'hidden', 'abandoned', 'cancelled', 'complete']);
const REQUEST_KINDS = new Set(['playback-info', 'video', 'subtitle']);
const PLAY_METHODS = new Set(['DirectPlay', 'DirectStream', 'Transcode', 'Remux']);
const MAX_RANGES = 4;
const MEDIA_SNAPSHOT_FIELDS = new Set([
    'mediaReadyState', 'mediaNetworkState', 'currentTime', 'buffered', 'seekable', 'mediaErrorCode'
]);
const DOCUMENT_FIELDS = [
    'version', 'attemptId', 'phase', 'startedAt', 'elapsedMs',
    'serverId', 'status', 'pendingStage', 'events', 'mediaSnapshot'
];

/**
 * Returns a bounded identifier (ids, codes, container names) or undefined.
 * @param {unknown} value Candidate text.
 * @param {number} [maxLength] Longest accepted length.
 * @returns {string|undefined} The value when it is a safe identifier.
 */
export function traceIdentifier(value, maxLength = 128) {
    return typeof value === 'string'
        && value.length > 0
        && value.length <= maxLength
        && /^[A-Za-z0-9_.+-]+$/.test(value) ? value : undefined;
}

/** Stateless encoder shared by every size check: the trace measures its documents on each stored write. */
const traceTextEncoder = new TextEncoder();

/**
 * Measures trace text the way the size limit counts it, in UTF-8 bytes. A Blob
 * costs about 100 us per call whatever the text size (several times that under
 * CPU throttling) and the store measures a record on every parse, merge and
 * write of a Play, so the count comes from a shared TextEncoder instead; both
 * encode a lone surrogate as U+FFFD, so the two agree on every string.
 * @param {string} text Serialized trace text.
 * @returns {number} Size in UTF-8 bytes.
 */
export function traceTextBytes(text) {
    return traceTextEncoder.encode(text).length;
}

/**
 * Returns a finite, non-negative number (times, counts, positions) or undefined.
 * @param {unknown} value Candidate number.
 * @returns {number|undefined} The value when it is a finite number of at least zero.
 */
export function nonNegativeNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function integerFrom(minimum, maximum = Number.MAX_SAFE_INTEGER) {
    return value => (Number.isInteger(value) && value >= minimum && value <= maximum ? value : undefined);
}

function memberOf(allowed) {
    return value => (allowed.has(value) ? value : undefined);
}

function rangeList(value) {
    if (!Array.isArray(value)) return undefined;
    return value.slice(0, MAX_RANGES).flatMap(range => {
        const start = nonNegativeNumber(range?.start);
        const end = nonNegativeNumber(range?.end);
        return start !== undefined && end !== undefined && end >= start ? [{ start, end }] : [];
    });
}

// One rule per field, in serialization order. A rule returns the accepted
// value or undefined; the recorder keeps accepted values and the journal
// accepts a field only when its rule returns it unchanged.
const FIELD_RULES = new Map([
    ['outcome', memberOf(OUTCOMES)],
    ['mediaSourceId', value => traceIdentifier(value, 64)],
    ['container', value => traceIdentifier(value, 64)],
    ['playMethod', memberOf(PLAY_METHODS)],
    ['audioStreamIndex', integerFrom(-1)],
    ['subtitleStreamIndex', integerFrom(-1)],
    ['httpStatus', value => (value === 'unknown' ? value : integerFrom(100, 599)(value))],
    ['requestKind', memberOf(REQUEST_KINDS)],
    ['mediaErrorCode', integerFrom(0)],
    ['mediaReadyState', integerFrom(0)],
    ['mediaNetworkState', integerFrom(0)],
    ['currentTime', nonNegativeNumber],
    ['buffered', rangeList],
    ['seekable', rangeList],
    ['event', memberOf(TRACE_MEDIA_EVENTS)],
    ['resourceDurationMs', nonNegativeNumber],
    ['resourceTransferSize', nonNegativeNumber],
    ['stallDurationMs', nonNegativeNumber]
]);

function sanitizeWith(fieldNames, fields) {
    const safe = {};
    if (!fields || typeof fields !== 'object') return safe;
    for (const [key, rule] of FIELD_RULES) {
        if (!fieldNames.has(key)) continue;
        const value = fields[key];
        if (value === undefined || value === null) continue;
        const accepted = rule(value);
        if (accepted !== undefined) safe[key] = accepted;
    }
    return safe;
}

function exactlyAccepted(fieldNames, fields) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return false;
    return Object.entries(fields).every(([key, value]) => fieldNames.has(key)
        && JSON.stringify(FIELD_RULES.get(key)(value)) === JSON.stringify(value));
}

const EVENT_FIELDS = new Set(FIELD_RULES.keys());

/**
 * Keeps only the allowlisted event fields whose values pass their rule.
 * @param {object} [fields] Caller-supplied stage metadata.
 * @returns {object} Fields safe to store and upload.
 */
export function sanitizeTraceFields(fields = {}) {
    return sanitizeWith(EVENT_FIELDS, fields);
}

/**
 * Keeps only the media-element snapshot fields whose values pass their rule.
 * @param {object} [snapshot] Candidate media snapshot.
 * @returns {object} Snapshot safe to store and upload.
 */
export function sanitizeMediaSnapshot(snapshot = {}) {
    return sanitizeWith(MEDIA_SNAPSHOT_FIELDS, snapshot);
}

function isTraceEvent(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)
        || !TRACE_STAGES.has(event.stage) || nonNegativeNumber(event.elapsedMs) === undefined) return false;
    const fields = { ...event };
    delete fields.stage;
    delete fields.elapsedMs;
    return exactlyAccepted(EVENT_FIELDS, fields);
}

/**
 * Checks a parsed upload document against the contract: exact top-level
 * fields, known phase, status and stages, and every field exactly as the
 * recorder's rules would have produced it.
 * @param {object} document Parsed trace document without a delivery ordinal.
 * @returns {boolean} True when the document may be uploaded.
 */
export function isTraceDocument(document) {
    if (!document || typeof document !== 'object' || Array.isArray(document)) return false;
    const expected = DOCUMENT_FIELDS.concat(document.itemId !== undefined ? ['itemId'] : []);
    const keys = Object.keys(document);
    return keys.length === expected.length && expected.every(key => keys.includes(key))
        && document.version === TRACE_SCHEMA_VERSION && TRACE_PHASES.has(document.phase)
        && traceIdentifier(document.serverId) !== undefined && traceIdentifier(document.attemptId) !== undefined
        && TRACE_STATUSES.has(document.status) && TRACE_STAGES.has(document.pendingStage)
        && typeof document.startedAt === 'string' && Number.isFinite(Date.parse(document.startedAt))
        && nonNegativeNumber(document.elapsedMs) !== undefined
        && (document.itemId === undefined || traceIdentifier(document.itemId) !== undefined)
        && Array.isArray(document.events) && document.events.length <= MAX_TRACE_EVENTS
        && document.events.every(isTraceEvent)
        && exactlyAccepted(MEDIA_SNAPSHOT_FIELDS, document.mediaSnapshot);
}
