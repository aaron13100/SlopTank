// SlopTank modification notice: added or changed by SlopTank on 2026-08-11, 2026-09-09, 2026-12-06.
import * as viewContainer from '../viewContainer';
import focusManager from '../focusManager';
import layoutManager from '../layoutManager';

let currentView;
let dispatchPageEvents;

viewContainer.setOnBeforeChange(function (newView, isRestored, options) {
    const lastView = currentView;
    if (lastView) {
        const beforeHideResult = dispatchViewEvent(lastView, null, 'viewbeforehide', true);

        if (!beforeHideResult) {
            // todo: cancel
        }
    }

    const eventDetail = getViewEventDetail(newView, options, isRestored);

    if (!newView.initComplete) {
        newView.initComplete = true;

        if (typeof options.controllerFactory === 'function') {
            // eslint-disable-next-line new-cap
            new options.controllerFactory(newView, eventDetail.detail.params);
        } else if (options.controllerFactory && typeof options.controllerFactory.default === 'function') {
            new options.controllerFactory.default(newView, eventDetail.detail.params);
        }

        if (!options.controllerFactory || dispatchPageEvents) {
            dispatchViewEvent(newView, eventDetail, 'viewinit');
        }
    }

    dispatchViewEvent(newView, eventDetail, 'viewbeforeshow');
});

function onViewChange(view, options, isRestore) {
    const lastView = currentView;
    if (lastView) {
        dispatchViewEvent(lastView, null, 'viewhide');
    }

    currentView = view;

    const eventDetail = getViewEventDetail(view, options, isRestore);

    if (!isRestore) {
        if (options.autoFocus !== false) {
            focusManager.autoFocus(view);
        }
    } else if (!layoutManager.mobile) {
        if (view.activeElement && document.body.contains(view.activeElement) && focusManager.isCurrentlyFocusable(view.activeElement)) {
            focusManager.focus(view.activeElement);
        } else {
            focusManager.autoFocus(view);
        }
    }

    view.dispatchEvent(new CustomEvent('viewshow', eventDetail));

    if (dispatchPageEvents) {
        view.dispatchEvent(new CustomEvent('pageshow', eventDetail));
    }
}

function getProperties(view) {
    const props = view.getAttribute('data-properties');

    if (props) {
        return props.split(',');
    }

    return [];
}

function dispatchViewEvent(view, eventInfo, eventName, isCancellable) {
    if (!eventInfo) {
        eventInfo = {
            detail: {
                type: view.getAttribute('data-type'),
                properties: getProperties(view)
            },
            bubbles: true,
            cancelable: isCancellable
        };
    }

    eventInfo.cancelable = isCancellable || false;

    const eventResult = view.dispatchEvent(new CustomEvent(eventName, eventInfo));

    if (dispatchPageEvents) {
        eventInfo.cancelable = false;
        view.dispatchEvent(new CustomEvent(eventName.replace('view', 'page'), eventInfo));
    }

    return eventResult;
}

function getViewEventDetail(view, { state, url, options = {} }, isRestored) {
    const index = url.indexOf('?');
    // eslint-disable-next-line compat/compat
    const searchParams = new URLSearchParams(url.substring(index + 1));
    const params = {};

    searchParams.forEach((value, key) => {
        params[key] = value;
    });

    return {
        detail: {
            type: view.getAttribute('data-type'),
            properties: getProperties(view),
            params,
            isRestored,
            state,
            // The route options
            options
        },
        bubbles: true,
        cancelable: false
    };
}

function resetCachedViews() {
    // Reset all cached views whenever the skin changes
    viewContainer.reset();
}

document.addEventListener('skinunload', resetCachedViews);

class ViewManager {
    loadView(options) {
        const lastView = currentView;

        // Record the element that has focus
        if (lastView) {
            lastView.activeElement = document.activeElement;
        }

        if (options.cancel) {
            return;
        }

        viewContainer.loadView(options).then(function (view) {
            onViewChange(view, options);
        });
    }

    hideView() {
        if (currentView) {
            dispatchViewEvent(currentView, null, 'viewbeforehide');
            dispatchViewEvent(currentView, null, 'viewhide');
            currentView.classList.add('hide');
            currentView = null;
        }
    }

    tryRestoreView(options, onViewChanging) {
        if (options.cancel) {
            return Promise.reject({ cancelled: true });
        }

        // Record the element that has focus
        if (currentView) {
            currentView.activeElement = document.activeElement;
        }

        return viewContainer.tryRestoreView(options).then(function (view) {
            if (onViewChanging) onViewChanging();
            onViewChange(view, options, true);
        });
    }

    currentView() {
        return currentView;
    }

    /**
     * The URL the on-screen view was loaded for, or null when none has been.
     *
     * @returns {string|null} The recorded URL of the on-screen view.
     */
    currentViewUrl() {
        return viewContainer.getCurrentViewUrl();
    }

    /**
     * The path the on-screen view answers to now, or null when none has been
     * loaded.
     *
     * @returns {string|null} The path of the on-screen view's recorded URL.
     */
    currentViewPath() {
        return viewContainer.getCurrentViewPath();
    }

    /**
     * Whether the on-screen view has answered to `path`, under that address or
     * under any it was re-labelled from; what makes a rewrite's claim about the
     * view stay true when an earlier rewrite in its chain is consumed first.
     *
     * @param {string} path A router path, without query string.
     * @returns {boolean} True when the on-screen view has answered to `path`.
     */
    currentViewAnswersTo(path) {
        return viewContainer.currentViewAnswersTo(path);
    }

    /**
     * Re-labels the on-screen view with a new URL without rebuilding it, for a
     * route change that is a pure re-spelling of the same content. Rebuilding
     * would dispatch `viewbeforehide`, on which the video OSD stops playback.
     *
     * @param {string} url The URL the on-screen view should now answer to.
     * @returns {boolean} Whether a view was on screen to re-label.
     */
    retargetCurrentView(url) {
        return viewContainer.retargetCurrentView(url);
    }

    dispatchPageEvents(value) {
        dispatchPageEvents = value;
    }
}

const viewManager = new ViewManager();
viewManager.dispatchPageEvents(true);

export default viewManager;
