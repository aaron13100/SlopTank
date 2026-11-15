// SlopTank modification notice: added or changed by SlopTank on 2026-09-08, 2026-09-09, 2026-09-15, 2026-10-13, 2026-10-16, 2026-11-15.
// NOTE: This is used for jsdoc return type
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { Api } from '@jellyfin/sdk';
import { Credentials } from 'jellyfin-apiclient';

import { appHost } from 'components/apphost';
import appSettings from 'scripts/settings/appSettings';
import { setUserInfo } from 'scripts/settings/userSettings';
import Dashboard from 'utils/dashboard';
import Events from 'utils/events.ts';
import { toApi } from 'utils/jellyfin-apiclient/compat';
import { invalidateBootstrapCurrentUser } from 'utils/bootstrapCurrentUser';
import { queryClient } from 'utils/query/queryClient';
import { flushPendingPlaybackStartupTraces } from 'components/playback/playbackStartupTrace';

import ConnectionManager from './connectionManager';
import CookieSessionApiClient from './CookieSessionApiClient';

const normalizeImageOptions = options => {
    if (!options.quality && (options.maxWidth || options.width || options.maxHeight || options.height || options.fillWidth || options.fillHeight)) {
        options.quality = 90;
    }
};

const getMaxBandwidth = () => {
    if (navigator.connection) {
        let max = navigator.connection.downlinkMax;
        if (max && max > 0 && max < Number.POSITIVE_INFINITY) {
            max /= 8;
            max *= 1000000;
            max *= 0.7;
            return parseInt(max, 10);
        }
    }

    return null;
};

class ServerConnections extends ConnectionManager {
    constructor() {
        super(...arguments);
        this.localApiClient = null;
        this.firstConnection = null;

        Events.on(this, 'localusersignedout', (_e, logoutInfo) => {
            setUserInfo(null, null);
            // Ensure the updated credentials are persisted to storage
            credentialProvider.credentials(credentialProvider.credentials());

            if (window.NativeShell && typeof window.NativeShell.onLocalUserSignedOut === 'function') {
                window.NativeShell.onLocalUserSignedOut(logoutInfo);
            }
        });

        Events.on(this, 'localusersignedin', (_e, user) => {
            if (!user?.ServerId) return;
            void flushPendingPlaybackStartupTraces(this.getApiClient(user.ServerId));
        });

        Events.on(this, 'apiclientcreated', (_e, apiClient) => {
            apiClient.getMaxBandwidth = getMaxBandwidth;
            apiClient.normalizeImageOptions = normalizeImageOptions;
            // SlopTank: stop the apiclient's own 6-second post-auth bitrate
            // self-probe (it fires for internally created ApiClients too,
            // which is why this lives on the event rather than on the local
            // singleton). The property is pinned read-only because the
            // apiclient's connect/authentication flow reassigns it from its
            // options object (undefined) on every sign-in, which re-arms the
            // timer; writes are ignored and reads stay false. Every browser
            // client of this server is on its LAN and the library is
            // pre-encoded for universal direct play, so the idle probe buys
            // nothing, costs three escalating multi-MB /Playback/BitrateTest
            // round trips shortly after login, and under load can measure LOW
            // and cache a bitrate that later requests a transcode this
            // server cannot perform. Playback-path detection is separately
            // gated by appSettings.enableAutomaticBitrateDetection
            // (in-network Video never detects; remote playback is unchanged
            // and simply probes fresh instead of using this cache).
            let enableAutomaticBitrateDetection = false;
            Object.defineProperty(apiClient, 'enableAutomaticBitrateDetection', {
                configurable: true,
                get: () => enableAutomaticBitrateDetection,
                set: () => {
                    enableAutomaticBitrateDetection = false;
                }
            });
        });
    }

    initApiClient(server) {
        console.debug('creating ApiClient singleton');

        const apiClient = new CookieSessionApiClient(
            server,
            appHost.appName(),
            appHost.appVersion(),
            appHost.deviceName(),
            appHost.deviceId()
        );

        apiClient.enableAutomaticNetworking = false;
        apiClient.manualAddressOnly = true;

        this.addApiClient(apiClient);

        this.setLocalApiClient(apiClient);

        console.debug('loaded ApiClient singleton');
    }

    connect(options) {
        return super.connect({
            enableAutoLogin: appSettings.enableAutoLogin(),
            ...options
        });
    }

    setLocalApiClient(apiClient) {
        if (apiClient) {
            if (this.localApiClient && this.localApiClient !== apiClient) {
                invalidateBootstrapCurrentUser(this.localApiClient);
                invalidateBootstrapCurrentUser(apiClient);
                queryClient.removeQueries({ queryKey: [ 'SystemInfo' ] });
                queryClient.removeQueries({ queryKey: [ 'BrandingOptions' ] });
            }
            this.localApiClient = apiClient;
            window.ApiClient = apiClient;
        }
    }

    getLocalApiClient() {
        return this.localApiClient;
    }

    /**
     * Gets the ApiClient that is currently connected.
     * @returns {ApiClient|undefined} apiClient
     */
    currentApiClient() {
        let apiClient = this.getLocalApiClient();

        if (!apiClient) {
            const server = this.getLastUsedServer();

            if (server) {
                apiClient = this.getApiClient(server.Id);
            }
        }

        return apiClient;
    }

    /**
     * Gets the Api that is currently connected.
     * @returns {Api|undefined} The current Api instance.
     */
    getCurrentApi() {
        const apiClient = this.currentApiClient();
        if (!apiClient) return;

        return toApi(apiClient);
    }

    /**
     * Gets the ApiClient that is currently connected or throws if not defined.
     * @async
     * @returns {Promise<ApiClient>} The current ApiClient instance.
     */
    async getCurrentApiClientAsync() {
        const apiClient = this.currentApiClient();
        if (!apiClient) throw new Error('[ServerConnection] No current ApiClient instance');

        return apiClient;
    }

    onLocalUserSignedIn(user) {
        const apiClient = this.getApiClient(user.ServerId);
        this.setLocalApiClient(apiClient);
        return setUserInfo(user.Id, apiClient).then(() => {
            if (window.NativeShell && typeof window.NativeShell.onLocalUserSignedIn === 'function') {
                return window.NativeShell.onLocalUserSignedIn(user, apiClient.accessToken());
            }
            return Promise.resolve();
        });
    }
}

const credentialProvider = new Credentials();

const capabilities = Dashboard.capabilities(appHost);

export default new ServerConnections(
    credentialProvider,
    appHost.appName(),
    appHost.appVersion(),
    appHost.deviceName(),
    appHost.deviceId(),
    capabilities);
