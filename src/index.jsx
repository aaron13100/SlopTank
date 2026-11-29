// SlopTank modification notice: added or changed by SlopTank on 2026-08-03, 2026-09-08, 2026-09-09, 2026-09-24, 2026-09-27, 2026-11-15, 2026-11-29.
// Import legacy browser polyfills
import 'lib/legacy';

import { loadDynamicModule } from 'utils/dynamicImport';
import { installDynamicImportFailureReporter } from 'utils/dynamicImportFailureReporter';
import { hasStartupFailure, showStartupFailure } from 'utils/startupFailure';
import { runStartupStep } from 'utils/startupStep';

import React from 'react';
import { createRoot } from 'react-dom/client';

// NOTE: We need to import this first to initialize the connection
import { ServerConnections } from 'lib/jellyfin-apiclient';

import { appHost } from './components/apphost';
import autoFocuser from './components/autoFocuser';
import loading from 'components/loading/loading';
import { pluginManager } from './components/pluginManager';
import { appRouter } from './components/router/appRouter';
import { clearRememberedPermalinkAliases } from './components/router/permalinkSession';
import { AppFeature } from 'constants/appFeature';
import globalize from './lib/globalize';
import { loadCoreDictionary } from 'lib/globalize/loader';
import { initialize as initializeAutoCast } from 'scripts/autocast';
import browser from './scripts/browser';
import keyboardNavigation from './scripts/keyboardNavigation';
import { getPlugins } from './scripts/settings/webSettings';
import taskButton from './scripts/taskbutton';
import { pageClassOn, serverAddress } from './utils/dashboard';
import Events from './utils/events';

import RootApp from './RootApp';

// Import the button webcomponent for use throughout the site
// NOTE: This is a bit of a hack, files should ensure the component is imported before use
import './elements/emby-button/emby-button';

// Import auto-running components
// NOTE: This is an anti-pattern
import './components/playback/displayMirrorManager';
import './components/playback/playerSelectionMenu';
import './components/themeMediaPlayer';
import './scripts/autoThemes';
import './scripts/mouseManager';
import './scripts/screensavermanager';
import './scripts/serverNotifications';

// Import site styles
import './styles/site.scss';
import './styles/livetv.scss';
import './styles/dashboard.scss';
import './styles/detailtable.scss';
import './styles/librarybrowser.scss';

installDynamicImportFailureReporter();

let reactRoot;

async function init() {
    // Log current version to console to help out with issue triage and debugging
    console.info(
        `[${__PACKAGE_JSON_NAME__}]
version: ${__PACKAGE_JSON_VERSION__}
commit: ${__COMMIT_SHA__}
build: ${__JF_BUILD_VERSION__}`);

    // Register globals used in plugins
    window.Events = Events;
    window.TaskButton = taskButton;

    // Register handlers to update header classes
    pageClassOn('viewshow', 'standalonePage', function () {
        document.querySelector('.skinHeader').classList.add('noHeaderRight');
    });
    pageClassOn('viewhide', 'standalonePage', function () {
        document.querySelector('.skinHeader').classList.remove('noHeaderRight');
    });

    // Initialize app host
    await runStartupStep('appHost.init', () => appHost.init(), 15_000);

    // Initialize the api client
    // Discovery reads config and then requests public system info (10 seconds each).
    const serverUrl = await runStartupStep('serverAddress', serverAddress, 21_000);
    if (serverUrl) {
        ServerConnections.initApiClient(serverUrl);
    }

    // Initialize automatic (default) cast target
    initializeAutoCast();

    // Load the translation dictionary
    await runStartupStep('loadCoreDictionary', loadCoreDictionary, 20_000);
    // Update localization on user changes
    Events.on(ServerConnections, 'localusersignedin', globalize.updateCurrentCulture);
    Events.on(ServerConnections, 'localusersignedout', globalize.updateCurrentCulture);
    Events.on(ServerConnections, 'localusersignedin', clearRememberedPermalinkAliases);
    Events.on(ServerConnections, 'localusersignedout', clearRememberedPermalinkAliases);

    // Load the font styles
    loadFonts();

    // Load iOS specific styles
    if (browser.iOS) {
        loadDynamicModule(() => import('./styles/ios.scss'), './styles/ios.scss');
    }

    // Load frontend plugins
    await runStartupStep('loadPlugins', loadPlugins, 30_000);

    // Establish the websocket connection
    Events.on(appHost, 'resume', () => {
        ServerConnections.reconnectWebSocket();
    });

    // Register API request error handlers
    ServerConnections.getApiClients().forEach(apiClient => {
        Events.off(apiClient, 'requestfail', appRouter.onRequestFail);
        Events.on(apiClient, 'requestfail', appRouter.onRequestFail);
    });
    Events.on(ServerConnections, 'apiclientcreated', (_e, apiClient) => {
        Events.off(apiClient, 'requestfail', appRouter.onRequestFail);
        Events.on(apiClient, 'requestfail', appRouter.onRequestFail);
    });

    // Render the app
    await runStartupStep('renderApp', renderApp, 15_000);

    // Load platform specific features
    loadPlatformFeatures();

    // Enable navigation controls
    keyboardNavigation.enable();
    autoFocuser.enable();
}

function loadFonts() {
    if (browser.tv && !browser.android) {
        console.debug('using system fonts with explicit sizes');
        loadDynamicModule(() => import('./styles/fonts.sized.scss'), './styles/fonts.sized.scss');
    } else if (__USE_SYSTEM_FONTS__) {
        console.debug('using system fonts');
        loadDynamicModule(() => import('./styles/fonts.scss'), './styles/fonts.scss');
    } else {
        console.debug('using default fonts');
        loadDynamicModule(() => import('./styles/fonts.scss'), './styles/fonts.scss');
        loadDynamicModule(() => import('./styles/fonts.noto.scss'), './styles/fonts.noto.scss');
    }
}

async function loadPlugins() {
    console.groupCollapsed('loading installed plugins');
    console.dir(pluginManager);

    let list = await getPlugins();
    if (!appHost.supports(AppFeature.RemoteControl)) {
        // Disable remote player plugins if not supported
        list = list.filter(plugin => !plugin.startsWith('sessionPlayer')
            && !plugin.startsWith('chromecastPlayer'));
    } else if (!browser.chrome && !browser.edgeChromium && !browser.opera) {
        // Disable chromecast player in unsupported browsers
        list = list.filter(plugin => !plugin.startsWith('chromecastPlayer'));
    }

    // add any native plugins
    if (window.NativeShell) {
        list = list.concat(window.NativeShell.getPlugins());
    }

    try {
        await Promise.all(list.map(plugin => pluginManager.loadPlugin(plugin)));
        console.debug('finished loading plugins');
    } catch (e) {
        console.warn('failed loading plugins', e);
    }

    console.groupEnd('loading installed plugins');
}

function loadPlatformFeatures() {
    if (!browser.tv && !browser.xboxOne && !browser.ps4) {
        loadDynamicModule(() => import('./components/nowPlayingBar/nowPlayingBar'), './components/nowPlayingBar/nowPlayingBar');
    }

    if (appHost.supports(AppFeature.RemoteControl)) {
        loadDynamicModule(() => import('./components/playback/playerSelectionMenu'), './components/playback/playerSelectionMenu');
        loadDynamicModule(() => import('./components/playback/remotecontrolautoplay'), './components/playback/remotecontrolautoplay');
    }

    if (!appHost.supports(AppFeature.PhysicalVolumeControl) || browser.touch) {
        loadDynamicModule(() => import('./components/playback/volumeosd'), './components/playback/volumeosd');
    }

    if (!browser.tv && !browser.xboxOne) {
        loadDynamicModule(() => import('./components/playback/playbackorientation'), './components/playback/playbackorientation');
        loadDynamicModule(() => import('./components/playback/playbackReloadCapture'), './components/playback/playbackReloadCapture');
        registerServiceWorker();

        if (window.Notification) {
            loadDynamicModule(() => import('./components/notifications/notifications'), './components/notifications/notifications');
        }
    }
}

function registerServiceWorker() {
    if (navigator.serviceWorker && window.appMode !== 'cordova' && window.appMode !== 'android') {
        const webBase = new URL(document.baseURI);
        const deploymentScope = new URL('../', webBase).pathname;
        navigator.serviceWorker.register(
            new URL('serviceworker.js', webBase),
            { scope: deploymentScope }
        ).then(() =>
            console.log('serviceWorker registered')
        ).catch(error =>
            console.log('error registering serviceWorker: ' + error)
        );
    } else {
        console.warn('serviceWorker unsupported');
    }
}

async function renderApp() {
    if (hasStartupFailure()) return;

    const container = document.getElementById('reactRoot');
    // Remove the splash logo
    container.innerHTML = '';

    loading.show();

    reactRoot = createRoot(container);
    return new Promise(resolve => {
        reactRoot.render(<RootApp onMounted={resolve} />);
    });
}

init().catch(error => {
    reactRoot?.unmount();
    showStartupFailure(error, document.getElementById('reactRoot'), 3000);
});
