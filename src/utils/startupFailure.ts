// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** Present startup failures even if React is unavailable. */

import { getClientLogApi } from '@jellyfin/sdk/lib/utils/api/client-log-api';

import loading from 'components/loading/loading';
import { safeRequestUrl } from './fetch';
import { toApi } from './jellyfin-apiclient/compat';
import { StartupError } from './startupStep';

declare const __webpack_hash__: string;
const RETRY_KEY = 'sloptank.startupRetryBuild';
const FAILURE_ID = 'startupFailure';

type FailureDetail = { status?: unknown, code?: unknown, message?: unknown, name?: unknown };

/** Show the actual failure without exposing credentials or arbitrary response bodies. */
export function formatStartupFailure(step: string, error: unknown): string {
    const cause = error instanceof StartupError ? error.cause : error;
    const details = cause && typeof cause === 'object' ? cause as FailureDetail : undefined;
    const detail = typeof details?.status === 'number' ? `HTTP ${details.status}` :
        [details?.message, details?.code, details?.name, cause].find(value => typeof value === 'string' && value) || 'Unknown error';
    const safeDetail = String(detail)
        .replace(/https?:\/\/[^\s)]+/gi, safeRequestUrl)
        .replace(/([?&](?:api_?key|access_?token|token)=)[^\s&#)]+/gi, '$1[redacted]')
        .replace(/(Token\s*=\s*")[^"]+/gi, '$1[redacted]')
        .slice(0, 400);
    return `SlopTank could not start: ${error instanceof StartupError ? error.step : step} failed (${safeDetail})`;
}

/** Claim one automatic reload of this compiled build per browser tab. */
export function claimAutomaticStartupRetry(): boolean {
    if (typeof __webpack_hash__ === 'undefined') return false;

    try {
        const key = RETRY_KEY + '.' + __webpack_hash__;
        if (sessionStorage.getItem(key) === __webpack_hash__) return false;
        sessionStorage.setItem(key, __webpack_hash__);
        return true;
    } catch (error) {
        console.warn('[startup] Could not store the automatic retry marker', error instanceof Error ? error.name : typeof error);
        return false;
    }
}

/** Report via the existing authenticated ClientLog/Document endpoint when available. */
export async function reportStartupFailure(message: string): Promise<void> {
    console.error(message);
    try {
        const client = window.ApiClient;
        if (!client?.isLoggedIn()) return;
        // The SDK types body as File but sends string bodies as text/plain.
        const body = message as unknown as File;
        await getClientLogApi(toApi(client)).logFile({ body }, { timeout: 2500 });
    } catch (error) {
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        console.warn('[startup] Could not upload the startup failure', status || (error instanceof Error ? error.name : typeof error));
    }
}

/** Whether the shell is already presenting a terminal failure. */
export function hasStartupFailure(): boolean {
    return !!document.getElementById(FAILURE_ID);
}

/** Render a page-level failure using only the existing shell DOM. */
export function showStartupFailure(error: unknown, container?: HTMLElement | null, retryAfterMs?: number): void {
    if (hasStartupFailure()) return;

    const message = formatStartupFailure('startup', error);
    const panel = document.createElement('section');
    panel.id = FAILURE_ID;
    panel.className = 'startupFailure';
    panel.setAttribute('role', 'alert');

    const heading = document.createElement('h1');
    heading.textContent = message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => window.location.reload());

    loading.hide();
    panel.appendChild(heading);
    panel.appendChild(retry);
    if (container) {
        container.textContent = '';
        container.appendChild(panel);
    } else {
        // React may already own the root. Hide it without replacing its children.
        const reactRoot = document.getElementById('reactRoot');
        if (reactRoot) reactRoot.style.display = 'none';
        document.body.appendChild(panel);
    }

    void reportStartupFailure(message);
    if (retryAfterMs && claimAutomaticStartupRetry()) {
        setTimeout(() => window.location.reload(), retryAfterMs);
    }
}
