// SlopTank modification notice: added or changed by SlopTank on 2026-07-23, 2026-09-09, 2026-09-26, 2026-11-15, 2026-12-04.
import { appHost } from 'components/apphost';
import focusManager from 'components/focusManager';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import { AppFeature } from 'constants/appFeature';
import dom from 'utils/dom';

let lastInputTime = new Date().getTime();
let lastInputType = 'pointer';

/**
 * Record the input preceding focus changes, including script-driven focus.
 * @param {Event} event Captured keyboard, mouse or touch input.
 * @returns {void}
 */
export function recordInputType(event) {
    lastInputType = event.type === 'keydown' ? 'keyboard' : 'pointer';
}

/**
 * Whether the most recent captured input came from the keyboard.
 * @returns {boolean} False until the first keyboard input or after pointer input.
 */
export function isKeyboardInput() {
    return lastInputType === 'keyboard';
}

export function notify() {
    lastInputTime = new Date().getTime();
    handleCommand('unknown');
}

export function notifyMouseMove() {
    lastInputTime = new Date().getTime();
}

export function idleTime() {
    return new Date().getTime() - lastInputTime;
}

export function select(sourceElement) {
    sourceElement.click();
}

let eventListenerCount = 0;
export function on(scope, fn) {
    eventListenerCount++;
    dom.addEventListener(scope, 'command', fn, {});
}

export function off(scope, fn) {
    if (eventListenerCount) {
        eventListenerCount--;
    }

    dom.removeEventListener(scope, 'command', fn, {});
}

const commandTimes = {};

function checkCommandTime(command) {
    const last = commandTimes[command] || 0;
    const now = new Date().getTime();

    if ((now - last) < 1000) {
        return false;
    }

    commandTimes[command] = now;
    return true;
}

/**
 * The element a command with no explicit source goes to: the focused element,
 * unless an open dialog is on top and focus is outside it (a popup opened with
 * the mouse never takes focus), in which case the top dialog.
 * @returns {Element|Window} The command target.
 */
export function getDefaultCommandTarget() {
    const focused = document.activeElement || window;
    const dialogs = document.querySelectorAll('.dialogContainer .dialog.opened');
    const topDialog = dialogs.length ? dialogs[dialogs.length - 1] : null;

    return topDialog && !topDialog.contains(focused) ? topDialog : focused;
}

export function handleCommand(commandName, options) {
    lastInputTime = new Date().getTime();

    let sourceElement = (options ? options.sourceElement : null);

    if (sourceElement) {
        sourceElement = focusManager.focusableParent(sourceElement);
    }

    if (!sourceElement) {
        sourceElement = getDefaultCommandTarget();
    }

    if (eventListenerCount) {
        const customEvent = new CustomEvent('command', {
            detail: {
                command: commandName
            },
            bubbles: true,
            cancelable: true
        });

        const eventResult = sourceElement.dispatchEvent(customEvent);
        if (!eventResult) {
            // event cancelled
            return;
        }
    }

    const keyActions = (command) => ({
        'up': () => {
            focusManager.moveUp(sourceElement);
        },
        'down': () => {
            focusManager.moveDown(sourceElement);
        },
        'left': () => {
            focusManager.moveLeft(sourceElement);
        },
        'right': () => {
            focusManager.moveRight(sourceElement);
        },
        'home': () => {
            appRouter.goHome();
        },
        'settings': () => {
            appRouter.showSettings();
        },
        'back': () => {
            if (appRouter.canGoBack()) {
                appRouter.back();
            } else if (appHost.supports(AppFeature.Exit)) {
                appHost.exit();
            } else if (!appRouter.isStartPage()) {
                // Nowhere back and no app shell to exit (e.g. a permalink
                // opened in a fresh browser tab): leave toward home instead
                // of silently doing nothing.
                appRouter.goHome();
            }
        },
        'select': () => {
            select(sourceElement);
        },
        'nextchapter': () => {
            playbackManager.nextChapter();
        },
        'next': () => {
            playbackManager.nextTrack();
        },
        'nexttrack': () => {
            playbackManager.nextTrack();
        },
        'previous': () => {
            playbackManager.previousTrack();
        },
        'previoustrack': () => {
            playbackManager.previousTrack();
        },
        'previouschapter': () => {
            playbackManager.previousChapter();
        },
        'guide': () => {
            appRouter.showGuide();
        },
        'recordedtv': () => {
            appRouter.showRecordedTV();
        },
        'livetv': () => {
            appRouter.showLiveTV();
        },
        'mute': () => {
            playbackManager.setMute(true);
        },
        'unmute': () => {
            playbackManager.setMute(false);
        },
        'togglemute': () => {
            playbackManager.toggleMute();
        },
        'channelup': () => {
            playbackManager.channelUp();
        },
        'channeldown': () => {
            playbackManager.channelDown();
        },
        'volumedown': () => {
            playbackManager.volumeDown();
        },
        'volumeup': () => {
            playbackManager.volumeUp();
        },
        'play': () => {
            playbackManager.unpause();
        },
        'pause': () => {
            playbackManager.pause();
        },
        'playpause': () => {
            playbackManager.playPause();
        },
        'stop': () => {
            if (checkCommandTime('stop')) {
                playbackManager.stop();
            }
        },
        'changezoom': () => {
            playbackManager.toggleAspectRatio();
        },
        'increaseplaybackrate': () => {
            playbackManager.increasePlaybackRate();
        },
        'decreaseplaybackrate': () => {
            playbackManager.decreasePlaybackRate();
        },
        'changeaudiotrack': () => {
            playbackManager.changeAudioStream();
        },
        'changesubtitletrack': () => {
            playbackManager.changeSubtitleStream();
        },
        'search': () => {
            appRouter.showSearch();
        },
        'favorites': () => {
            appRouter.showFavorites();
        },
        'fastforward': () => {
            playbackManager.fastForward();
        },
        'rewind': () => {
            playbackManager.rewind();
        },
        'seek': () => {
            playbackManager.seekMs(options);
        },
        'togglefullscreen': () => {
            playbackManager.toggleFullscreen();
        },
        'disabledisplaymirror': () => {
            playbackManager.enableDisplayMirroring(false);
        },
        'enabledisplaymirror': () => {
            playbackManager.enableDisplayMirroring(true);
        },
        'toggledisplaymirror': () => {
            playbackManager.toggleDisplayMirroring();
        },
        'nowplaying': () => {
            appRouter.showNowPlaying();
        },
        'repeatnone': () => {
            playbackManager.setRepeatMode('RepeatNone');
        },
        'repeatall': () => {
            playbackManager.setRepeatMode('RepeatAll');
        },
        'repeatone': () => {
            playbackManager.setRepeatMode('RepeatOne');
        },
        'unknown': () => {
            // This is the command given by 'notify', it's a no-op
        }
    })[command];

    const action = keyActions(commandName);
    if (action !== undefined) {
        action.call();
    } else {
        console.debug(`inputManager: tried to process command with no action assigned: ${commandName}`);
    }
}

dom.addEventListener(document, 'click', notify, {
    passive: true
});

export default {
    recordInputType: recordInputType,
    isKeyboardInput: isKeyboardInput,
    handleCommand: handleCommand,
    getDefaultCommandTarget: getDefaultCommandTarget,
    notify: notify,
    notifyMouseMove: notifyMouseMove,
    idleTime: idleTime,
    on: on,
    off: off
};
