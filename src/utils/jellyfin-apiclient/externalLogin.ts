// SlopTank modification notice: added or changed by SlopTank on 2026-11-15.
import type { ApiClient } from 'jellyfin-apiclient';

import { appHost } from 'components/apphost';
import { ajax } from 'utils/fetch';

interface ExternalProvider {
    id: string
    displayName: string
}

interface LinkChallenge {
    schemaVersion: number
    redirectUrl?: string
    errorCode?: string
}

/** Preserves a provider-neutral refusal without exposing credentials. */
export class ExternalLoginError extends Error {
    readonly hint = 'Keep local sign-in available and check the provider configuration.';
    readonly cause?: unknown;
    readonly status?: number;

    constructor(readonly code: string, options?: { cause?: unknown, status?: number }) {
        super(`External sign-in request was refused (${code}).`);
        Object.setPrototypeOf(this, new.target.prototype);
        this.name = 'ExternalLoginError';
        this.cause = options?.cause;
        this.status = options?.status;
    }
}

/** Sends explicit local credentials only to this origin and rejects every
 * redirect before another request, including an older backend's302 response. */
async function request(client: ApiClient, options: {
    route: string
    method?: 'GET' | 'POST'
    query?: Record<string, string>
}): Promise<unknown> {
    if (new URL(client.serverAddress()).origin !== window.location.origin) {
        throw new ExternalLoginError('EXTERNAL_COOKIE_ORIGIN_MISMATCH');
    }
    const headers = {};
    client.setRequestHeaders(headers);
    try {
        return await ajax({
            type: options.method || 'GET',
            url: client.getUrl(options.route, options.query),
            headers,
            redirect: 'error',
            dataType: 'json'
        });
    } catch (cause) {
        const response = cause as Response | null;
        let code = cause instanceof Error ? cause.name : 'TRANSPORT_UNAVAILABLE';
        if (response?.status) code = `HTTP_${response.status}`;
        if (typeof response?.json === 'function') {
            try {
                const refusal = await response.json() as LinkChallenge;
                if (refusal?.schemaVersion === 1 && typeof refusal.errorCode === 'string') code = refusal.errorCode;
            } catch (parseCause) {
                throw new ExternalLoginError(code, { cause: parseCause, status: response.status });
            }
        }
        throw new ExternalLoginError(code, { cause, status: response?.status });
    }
}

/** Reads enabled provider labels from the versioned login API. */
export async function getExternalLoginProviders(client: ApiClient): Promise<ExternalProvider[]> {
    let document;
    try {
        document = await request(client, { route: '/Auth/External/Providers' }) as {
            schemaVersion: number
            providers: ExternalProvider[]
        };
    } catch (cause) {
        if (cause instanceof ExternalLoginError && cause.status === 404) return [];
        throw cause;
    }
    if (!document || document.schemaVersion !== 1 || !Array.isArray(document.providers)
        || document.providers.some(provider => !provider || typeof provider.id !== 'string' || !provider.id || typeof provider.displayName !== 'string')) {
        throw new ExternalLoginError('DISCOVERY_SCHEMA');
    }
    return document.providers;
}

/** Reads authoritative links for the authenticated requesting user. */
export async function getExternalAccountLinks(client: ApiClient): Promise<string[]> {
    const document = await request(client, { route: '/Auth/External/Links' }) as {
        schemaVersion: number
        providerIds: string[]
    };
    if (!document || document.schemaVersion !== 1 || !Array.isArray(document.providerIds)
        || document.providerIds.some(id => typeof id !== 'string' || !id)) {
        throw new ExternalLoginError('LINK_STATE_SCHEMA');
    }
    return document.providerIds;
}

/** Starts a consented local-account link. Tokens stay in the header; the
 * caller receives only the registered provider's public challenge URL. */
export async function beginExternalAccountLink(client: ApiClient, providerId: string): Promise<string> {
    if (!client.accessToken()) throw new ExternalLoginError('LOCAL_SESSION_REQUIRED');
    const challenge = await request(client, {
        route: `/Auth/External/BeginLink/${encodeURIComponent(providerId)}`,
        method: 'POST',
        query: {
            appName: appHost.appName(),
            appVersion: appHost.appVersion(),
            deviceId: appHost.deviceId(),
            deviceName: appHost.deviceName(),
            responseMode: 'json'
        }
    }) as LinkChallenge;
    if (!challenge || challenge.schemaVersion !== 1 || !challenge.redirectUrl || challenge.errorCode) {
        throw new ExternalLoginError(challenge?.errorCode || 'CHALLENGE_SCHEMA');
    }
    const destination = new URL(challenge.redirectUrl);
    if (destination.protocol !== 'https:' && !(window.location.protocol === 'http:' && destination.protocol === 'http:')) {
        throw new ExternalLoginError('CHALLENGE_TRANSPORT');
    }
    return destination.href;
}
