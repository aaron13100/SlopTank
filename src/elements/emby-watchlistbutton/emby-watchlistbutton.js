// SlopTank modification notice: added or changed by SlopTank on 2026-10-06, 2026-11-15, 2026-11-29, 2026-12-04.
/**
 * The My List toggle for details pages and card menus.
 * The details controller supplies its item directly, including on permalink
 * routes. Cards supply their item id in the markup and read membership on
 * demand, so rendering a grid does not make a request per card.
 */

import globalize from '../../lib/globalize';
import toast from '../../components/toast/toast';
import { deleteErrorSuffix } from '../../scripts/deleteHelper';
import { addToWatchlist, isInWatchlist, removeFromWatchlist } from '../../utils/watchlist';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import EmbyButtonPrototype from '../emby-button/emby-button';

/** Item types the My List contract covers. */
const WATCHLIST_ITEM_TYPES = ['Movie', 'Series'];

function apiClientFor(serverId) {
    return serverId ? ServerConnections.getApiClient(serverId) : ServerConnections.currentApiClient();
}

/** Apply a known membership state or the neutral My List action. */
function setState(button, inWatchlist) {
    if (inWatchlist == null) {
        delete button.dataset.inwatchlist;
    } else {
        button.dataset.inwatchlist = String(inWatchlist);
    }

    const icon = button.querySelector('.material-icons');
    if (icon) {
        icon.classList.toggle('bookmark', inWatchlist == null);
        icon.classList.toggle('library_add', inWatchlist === false);
        icon.classList.toggle('bookmark_remove', inWatchlist === true);
    }

    const stateLabel = inWatchlist ? 'RemoveFromMyList' : 'AddToMyList';
    button.title = globalize.translate(inWatchlist == null ? 'Watchlist' : stateLabel);

    const text = button.querySelector('.button-text');
    if (text) {
        text.textContent = button.title;
    }
}

/** Toggle the current membership, restoring it if the server rejects the change. */
async function onClick(e) {
    const button = e.currentTarget;
    const { itemid: itemId, serverid: serverId, activation } = button.dataset;
    if (!itemId || button.getAttribute('aria-busy') === 'true') {
        return;
    }

    button.setAttribute('aria-busy', 'true');
    let wasInWatchlist;
    try {
        const apiClient = apiClientFor(serverId);
        const userId = apiClient.getCurrentUserId();
        wasInWatchlist = await isInWatchlist(apiClient, userId, itemId);
        const change = wasInWatchlist ? removeFromWatchlist : addToWatchlist;
        await change(apiClient, userId, itemId);
        if (button.dataset.activation === activation) {
            setState(button, !wasInWatchlist);
        }
    } catch (error) {
        if (button.dataset.activation === activation) {
            setState(button, wasInWatchlist);
        }
        const membershipErrorLabel = wasInWatchlist ? 'ErrorRemovingFromWatchlist' : 'ErrorAddingToWatchlist';
        const errorLabel = wasInWatchlist == null ? 'Watchlist' : membershipErrorLabel;
        toast(globalize.translate(errorLabel) + await deleteErrorSuffix(error));
    } finally {
        button.removeAttribute('aria-busy');
    }
}

const EmbyWatchlistButtonPrototype = Object.create(EmbyButtonPrototype);

/** Populate the details-page control from the loaded item. */
EmbyWatchlistButtonPrototype.setItem = function (item) {
    const itemId = item?.Id;
    const serverId = item?.ServerId || '';
    const activation = (Number(this.dataset.activation) || 0) + 1;
    this.dataset.activation = String(activation);
    this.classList.add('hide');

    if (!itemId || !WATCHLIST_ITEM_TYPES.includes(item.Type)) {
        delete this.dataset.itemid;
        return;
    }

    this.dataset.itemid = itemId;
    this.dataset.serverid = serverId;

    const apiClient = apiClientFor(serverId);
    const userId = apiClient.getCurrentUserId();
    isInWatchlist(apiClient, userId, itemId).then(inWatchlist => {
        if (Number(this.dataset.activation) === activation) {
            setState(this, inWatchlist);
            this.classList.remove('hide');
        }
    }, error => {
        console.warn('[emby-watchlistbutton] membership check failed for', itemId, error);
    });
};

EmbyWatchlistButtonPrototype.createdCallback = function () {
    EmbyButtonPrototype.createdCallback?.call(this);
};

EmbyWatchlistButtonPrototype.attachedCallback = function () {
    this.addEventListener('click', onClick);
};

EmbyWatchlistButtonPrototype.detachedCallback = function () {
    this.removeEventListener('click', onClick);
};

document.registerElement('emby-watchlistbutton', {
    prototype: EmbyWatchlistButtonPrototype,
    extends: 'button'
});
