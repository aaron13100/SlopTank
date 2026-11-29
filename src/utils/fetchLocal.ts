// SlopTank modification notice: added or changed by SlopTank on 2026-09-08, 2026-09-09, 2026-11-29.
import { fetchWithTimeout, RequestTimeoutError } from './fetch';

interface FetchOptions {
    cache?: RequestCache
}

const CONFIG_TIMEOUT_MS = 10_000;
const PACKAGED_RESOURCE_ERROR = 'Packaged resource request failed';

function readPackagedResource(requestUrl: URL, cache?: RequestCache) {
    const request = new XMLHttpRequest();
    request.open('GET', requestUrl.href);
    request.timeout = CONFIG_TIMEOUT_MS;

    if (cache) {
        request.setRequestHeader('Cache-Control', cache);
    }

    const started = performance.now();
    const completion = new Promise<Response>((accept, decline) => {
        request.addEventListener('load', () => {
            // A successful file:// XMLHttpRequest has status 0.
            const responseStatus = request.status === 0 ? 200 : request.status;
            /* eslint-disable-next-line compat/compat */
            accept(new Response(request.responseText, { status: responseStatus }));
        });
        request.addEventListener('timeout', () => {
            decline(new RequestTimeoutError(requestUrl, Math.round(performance.now() - started)));
        });
        request.addEventListener('error', () => {
            decline(new TypeError(PACKAGED_RESOURCE_ERROR));
        });
    });

    request.send();
    return completion;
}

/**
 * Fetch text resources while retaining support for packaged file:// clients.
 * Network resources use the application HTTP deadline. XMLHttpRequest is
 * reserved for local files because fetch does not consistently expose them.
 */
export default async function fetchLocal<T = Response>(
    url: string,
    options?: FetchOptions,
    readResponse?: (response: Response) => T | Promise<T>
): Promise<T | Response> {
    const requestUrl = new URL(url, document.baseURI);
    if (requestUrl.protocol !== 'file:') {
        return readResponse ?
            fetchWithTimeout(url, { cache: options?.cache }, CONFIG_TIMEOUT_MS, readResponse) :
            fetchWithTimeout(url, { cache: options?.cache }, CONFIG_TIMEOUT_MS);
    }
    const response = await readPackagedResource(requestUrl, options?.cache);
    return readResponse ? readResponse(response) : response;
}
