// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
/**
 * Reports why a playback startup trace could not be recorded, stored or
 * delivered. Trace failures never reach playback, so each one is logged on a
 * single console channel with a stable code instead of vanishing.
 * @module playbackStartupTraceProblems
 */

/**
 * Logs one trace problem.
 * @param {string} code Stable problem code.
 * @param {object} [detail] Ids, reason codes and error summaries; never tokens or URLs.
 */
export function reportTraceProblem(code, detail = {}) {
    console.warn(`[PlaybackStartupTrace] ${code}`, detail);
}

/**
 * Reduces an error to the parts that are safe to log: its name, code, HTTP
 * status and a bounded message, never its request, headers or URL.
 * @param {unknown} error Caught error.
 * @returns {{name: string, code: unknown, status: unknown, message: string|undefined}} Loggable summary.
 */
export function errorSummary(error) {
    return {
        name: typeof error?.name === 'string' ? error.name : typeof error,
        code: error?.code ?? error?.reasonCode,
        status: error?.response?.status ?? error?.status,
        message: typeof error?.message === 'string' ? error.message.slice(0, 160) : undefined
    };
}
