// SlopTank modification notice: added or changed by SlopTank on 2026-10-06, 2026-11-04, 2026-11-15, 2026-12-04.
/**
 * Publishes, copies and shares an item's permalink link (extracted from
 * itemContextMenu, c188 split): asks the server for the item's permalink
 * aliases, shows progress while it does, then copies the URL with an honest
 * account of what the user got.
 */

import globalize from '../lib/globalize';
import { copy } from '../scripts/clipboard';
import { getShareOrigin } from '../scripts/settings/webSettings';
import loading from './loading/loading';
import { buildShareUrl } from './router/permalinkShare';
import toast from './toast/toast';

/**
 * Guards the shared loading spinner while a permalink ensure/publish call is
 * in flight. Counting overlapping calls keeps one call from hiding the
 * spinner while another call is still running.
 */
let pendingLinkPublishCalls = 0;

function beginLinkPublishProgress() {
    pendingLinkPublishCalls++;
    if (pendingLinkPublishCalls === 1) {
        loading.show();
    }
}

function endLinkPublishProgress() {
    pendingLinkPublishCalls = Math.max(0, pendingLinkPublishCalls - 1);
    if (pendingLinkPublishCalls === 0) {
        loading.hide();
    }
}

/**
 * Asks the server to persist this item's permalink aliases and returns the
 * URL to publish (docs/internal/permalink-url-design.md section 5). Ensure
 * always runs before a permanent URL is constructed, so a published link is
 * one of the aliases persisted by the server, or an explicitly temporary
 * legacy link carrying the server's own reason.
 *
 * Keeps the shared loading spinner visible for the call's full duration
 * (`beginLinkPublishProgress`/`endLinkPublishProgress`) so Copy Link, Copy
 * Play Link and Share all show progress while the server persists the aliases.
 *
 * @param {object} apiClient The legacy api client for the item's server.
 * @param {import('@jellyfin/sdk/lib/api').Api} api The SDK api for the same server.
 * @param {import('@jellyfin/sdk/lib/generated-client/models/base-item-dto').BaseItemDto} item The item being shared.
 * @param {'info'|'watch'} kind Whether the link opens the info page or the player.
 * @returns {Promise<import('./router/permalinkShare').PermalinkShareUrl>} The permanent link, an explicitly temporary one, or the reason no link exists.
 */
async function publishItemLink(apiClient, api, item, kind) {
    beginLinkPublishProgress();
    try {
        const origin = await getShareOrigin(apiClient.serverAddress());
        return await buildShareUrl({ api, origin, item, kind });
    } finally {
        endLinkPublishProgress();
    }
}

/**
 * Publishes the item's link, or tells the user why there is none. The one
 * failure path every link command shares, so Copy Link, Copy Play Link and
 * Share explain a failed or refused publication the same way.
 *
 * @param {object} apiClient The legacy api client for the item's server.
 * @param {import('@jellyfin/sdk/lib/api').Api} api The SDK api for the same server.
 * @param {import('@jellyfin/sdk/lib/generated-client/models/base-item-dto').BaseItemDto} item The item being shared.
 * @param {'info'|'watch'} kind Whether the link opens the info page or the player.
 * @returns {Promise<import('./router/permalinkShare').PermalinkShareUrl|null>} The permanent or temporary link, or null once the user has been told why no link exists.
 */
async function publishItemLinkOrExplain(apiClient, api, item, kind) {
    let link;
    try {
        link = await publishItemLink(apiClient, api, item, kind);
    } catch (error) {
        console.error('[itemLinkSharing] could not build a share link:', error);
        toast(globalize.translate('PermalinkResolveError', String(error)));
        return null;
    }

    if (link.status === 'unavailable') {
        // Nothing to hand over: say why instead of publishing a link that
        // cannot resolve.
        toast(globalize.translate('PermalinkResolveError', link.reason));
        return null;
    }

    return link;
}

/**
 * Copies the item's permanent link, telling the user plainly which of the two
 * they got. A temporary link names the server's own refusal code rather than
 * a generic failure, so the reason is actionable.
 *
 * @param {object} apiClient The legacy api client for the item's server.
 * @param {import('@jellyfin/sdk/lib/api').Api} api The SDK api for the same server.
 * @param {import('@jellyfin/sdk/lib/generated-client/models/base-item-dto').BaseItemDto} item The item being shared.
 * @param {'info'|'watch'} kind Whether the link opens the info page or the player.
 * @param {'CopyLink'|'CopyPlayLink'} stringPrefix The string key family for this command's messages.
 * @returns {Promise<void>} Resolves once the clipboard write and its notification are done.
 */
export async function copyItemLink(apiClient, api, item, kind, stringPrefix) {
    const link = await publishItemLinkOrExplain(apiClient, api, item, kind);
    if (!link) {
        return;
    }

    try {
        await copy(link.url);
        toast(link.status === 'permanent' ?
            globalize.translate(`${stringPrefix}Success`) :
            globalize.translate(`${stringPrefix}TemporarySuccess`, link.reason));
    } catch (error) {
        // Clipboard write refused (permissions, insecure context): fall back to
        // a selectable field rather than losing the link the user asked for.
        console.warn('[itemLinkSharing] clipboard write failed, showing the link instead:', error);
        prompt(globalize.translate(stringPrefix), link.url);
    }
}

/**
 * Opens the native Share sheet with the item's info-page link. It publishes
 * exactly the URL Copy Link does, so a shared link is never weaker than a
 * copied one (docs/internal/permalink-url-design.md section 5).
 *
 * @param {object} apiClient The legacy api client for the item's server.
 * @param {import('@jellyfin/sdk/lib/api').Api} api The SDK api for the same server.
 * @param {import('@jellyfin/sdk/lib/generated-client/models/base-item-dto').BaseItemDto} item The item being shared.
 * @returns {Promise<void>} Resolves once the share sheet has closed or the user has been told why it could not open.
 */
export async function shareItemLink(apiClient, api, item) {
    const link = await publishItemLinkOrExplain(apiClient, api, item, 'info');
    if (!link) {
        return;
    }

    try {
        await navigator.share({
            title: item.Name,
            text: item.Overview,
            url: link.url
        });
    } catch (error) {
        if (error?.name === 'AbortError') {
            // The user closed the sheet without sharing: their choice, not a failure.
            console.debug('[itemLinkSharing] share sheet dismissed');
            return;
        }
        // The browser refused the sheet (for example the click's user
        // activation expired while the link was published): show the link
        // rather than losing what the user asked for.
        console.warn('[itemLinkSharing] share sheet failed, showing the link instead:', error);
        prompt(globalize.translate('Share'), link.url);
    }
}
