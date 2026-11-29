// SlopTank modification notice: added or changed by SlopTank on 2026-11-15, 2026-11-29.
/** Prepare an AJAX request and optionally consume its response within the deadline. */
export function getFetchPromise(request, readResponse) {
    const headers = request.headers || {};

    if (request.dataType === 'json') {
        headers.accept = 'application/json';
    }

    const fetchRequest = {
        headers: headers,
        method: request.type,
        credentials: 'same-origin',
        signal: request.signal
    };

    if (request.redirect) {
        fetchRequest.redirect = request.redirect;
    }

    let contentType = request.contentType;

    if (request.data) {
        if (typeof request.data === 'string') {
            fetchRequest.body = request.data;
        } else {
            fetchRequest.body = paramsToString(request.data);

            contentType = contentType || 'application/x-www-form-urlencoded; charset=UTF-8';
        }
    }

    if (contentType) {
        headers['Content-Type'] = contentType;
    }

    let url = request.url;

    if (request.query) {
        const paramString = paramsToString(request.query);
        if (paramString) {
            url += `?${paramString}`;
        }
    }

    return fetchWithTimeout(url, fetchRequest, request.timeout, readResponse);
}

/** Keep the request path and omit credentials, query parameters and fragments. */
export function safeRequestUrl(url) {
    try {
        const address = new URL(url, typeof document === 'undefined' ? undefined : document.baseURI);
        return address.origin === 'null' ? address.pathname : address.origin + address.pathname;
    } catch (error) {
        console.debug('[fetch] Could not parse request URL', error.name);
        return '(invalid URL)';
    }
}

/** The application HTTP deadline expired and its request was aborted. */
export class RequestTimeoutError extends Error {
    constructor(url, elapsedMs) {
        const safeUrl = safeRequestUrl(url);
        super(`TIMEOUT after ${elapsedMs} ms requesting ${safeUrl}`);
        Object.setPrototypeOf(this, RequestTimeoutError.prototype);
        this.name = 'RequestTimeoutError';
        this.code = 'TIMEOUT';
        this.url = safeUrl;
        this.elapsedMs = elapsedMs;
    }
}

/**
 * Fetch with a deadline and preserve cancellation from an optional caller signal.
 * Pass a response reader to cover the body as well as the response headers.
 * @overload
 * @param {string | URL} url
 * @param {RequestInit} [options]
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
/**
 * @template T
 * @overload
 * @param {string | URL} url
 * @param {RequestInit} options
 * @param {number | undefined} timeoutMs
 * @param {(response: Response) => T | Promise<T>} readResponse
 * @returns {Promise<T>}
 */
export async function fetchWithTimeout(url, options = {}, timeoutMs = 30_000, readResponse) {
    const controller = new AbortController();
    const signal = options.signal;
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });

    const start = performance.now();
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new RequestTimeoutError(url, Math.round(performance.now() - start)));
        }, timeoutMs);
    });

    try {
        const request = fetch(url, { ...options, signal: controller.signal });
        return await Promise.race([readResponse ? request.then(readResponse) : request, deadline]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

/**
     * @param params {Record<string, string | number | boolean>}
     * @returns {string} Query string
     */
function paramsToString(params) {
    return Object.entries(params)
        // eslint-disable-next-line sonarjs/different-types-comparison
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
}

/** Issue an AJAX request and preserve its HTTP response on failure. */
export function ajax(request) {
    if (!request) {
        throw new TypeError('Request cannot be null');
    }

    request.headers = request.headers || {};

    return getFetchPromise(request, response => {
        if (response.status >= 400) {
            return Promise.reject(response);
        }
        if (request.dataType === 'json' || request.headers.accept === 'application/json') {
            return response.json();
        }
        if (request.dataType === 'text' || (response.headers.get('Content-Type') || '').toLowerCase().startsWith('text/')) {
            return response.text();
        }
        return response;
    });
}
