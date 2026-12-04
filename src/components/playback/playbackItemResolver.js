// SlopTank modification notice: added or changed by SlopTank on 2026-09-24, 2026-11-03, 2026-11-15, 2026-11-29, 2026-12-04.

/**
 * Owns turning a play/queue request into the ordered list of items to play:
 * resolving a play/queue request (a single item, a folder, series, season,
 * episode, playlist, artist, genre, studio, person, photo album, ...) into
 * the concrete ordered list of items the play queue will contain, plus
 * fetching cinema-mode intros and additional video parts for an item. A lone
 * episode's series list is resolved alongside its start instead of before it
 * (resolvePlaybackStart).
 *
 * Uses from the shared context:
 * - context.serverConnections: getApiClient, to reach the item's own server.
 * - context.registry: getPlayer, to check whether the active player supports
 *   progress tracking before resolving a single episode's follow-on episodes,
 *   and whether this client manages that player's queue.
 *
 * Created by the PlaybackManager facade (playbackmanager.js), which builds
 * the shared PlaybackContext and passes it to this factory as `context.items`.
 *
 * @module playbackItemResolver
 */

import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { ItemFilter } from '@jellyfin/sdk/lib/generated-client/models/item-filter';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { MediaType } from '@jellyfin/sdk/lib/generated-client/models/media-type';
import merge from 'lodash-es/merge';

import { getItems } from '../../utils/jellyfin-apiclient/getItems.ts';
import * as userSettings from '../../scripts/settings/userSettings';
import { isServerItem } from './playbackMediaSource';
import { enableLocalPlaylistManagement } from './playerRegistry';

const UNLIMITED_ITEMS = -1;

/**
 * Creates the playback item resolver.
 *
 * @param {object} context - The shared PlaybackContext built by playbackmanager.js.
 * @returns {object} getItemsForPlayback, prefetchIntros, getIntros,
 * translateItemsForPlayback, resolvePlaybackStart, getAdditionalParts.
 */
export function createPlaybackItemResolver(context) {
    function getItemsForPlayback(serverId, query) {
        const apiClient = context.serverConnections.getApiClient(serverId);

        if (query.Ids && query.Ids.split(',').length === 1) {
            const itemId = query.Ids.split(',');

            return apiClient.getItem(apiClient.getCurrentUserId(), itemId).then(function (item) {
                return {
                    Items: [item],
                    TotalRecordCount: 1
                };
            });
        } else {
            if (query.Limit === UNLIMITED_ITEMS) {
                delete query.Limit;
            } else {
                query.Limit = query.Limit || 300;
            }
            query.Fields = ['Chapters', 'Trickplay'];
            query.ExcludeLocationTypes = 'Virtual';
            query.EnableTotalRecordCount = false;
            query.CollapseBoxSetItems = false;

            return getItems(apiClient, apiClient.getCurrentUserId(), query);
        }
    }

    function mergePlaybackQueries(obj1, obj2) {
        const query = merge({}, obj1, obj2);

        const filters = query.Filters?.split(',') || [];
        if (!filters.includes(ItemFilter.IsNotFolder)) {
            filters.push(ItemFilter.IsNotFolder);
        }
        query.Filters = filters.join(',');
        return query;
    }

    function enableIntros(item) {
        if (item.MediaType !== 'Video') {
            return false;
        }
        if (item.Type === 'TvChannel') {
            return false;
        }
        // disable for in-progress recordings
        if (item.Status === 'InProgress') {
            return false;
        }

        return isServerItem(item);
    }

    function wantsIntros(item) {
        return enableIntros(item) && userSettings.enableCinemaMode();
    }

    /**
     * The one pre-roll lookup started ahead of its play request, or null.
     * A later prefetch for another item replaces it, so nothing accumulates
     * and no expiry is needed: a pre-roll is a trailer or bumper, which does
     * not go stale. `result` stays null until the server has answered.
     */
    let prefetchedIntros = null;

    /**
     * Starts the cinema-mode pre-roll lookup for an item the user is about to
     * play, so the answer is already here when the start asks for it. Safe to
     * call repeatedly: an item already looked up is not asked again. A failure
     * is logged and means no pre-roll, never a failed start.
     *
     * @param {object} item The item that may be played next.
     */
    function prefetchIntros(item) {
        if (!item || !wantsIntros(item) || prefetchedIntros?.itemId === item.Id) {
            return;
        }

        const entry = { itemId: item.Id, result: null };
        prefetchedIntros = entry;
        try {
            context.serverConnections.getApiClient(item.ServerId).getIntros(item.Id).then(function (result) {
                entry.result = result;
            }, function (error) {
                console.warn('[playbackmanager] intros request failed:', error);
                entry.result = { Items: [] };
            });
        } catch (error) {
            console.warn('[playbackmanager] intros request could not be started:', error);
            entry.result = { Items: [] };
        }
    }

    /**
     * The pre-roll to play before an item, from the lookup prefetchIntros
     * started. Never waits for the network: when the lookup has not been
     * started or the server has not answered yet, the start goes ahead without
     * a pre-roll. A pre-roll plays once; the next start looks it up afresh.
     *
     * @param {object} firstItem The item about to start.
     * @param {object} options The play options of the request.
     * @returns {Promise<{Items: object[]}>} The pre-roll items, possibly none.
     */
    function getIntros(firstItem, options) {
        const none = { Items: [] };

        if (options.startPositionTicks || options.startIndex || options.fullscreen === false || !wantsIntros(firstItem)) {
            return Promise.resolve(none);
        }

        const entry = prefetchedIntros;
        if (entry?.itemId !== firstItem.Id || !entry.result) {
            return Promise.resolve(none);
        }

        prefetchedIntros = null;
        return Promise.resolve(entry.result);
    }

    async function translateItemsForPlayback(items, options) {
        if (!items.length) return [];

        sortItemsIfNeeded(items, options);

        const firstItem = items[0];
        const serverId = firstItem.ServerId;
        const queryOptions = options.queryOptions || {};

        const promise = getPlaybackPromise(firstItem, serverId, options, queryOptions, items);

        if (promise) {
            const result = await promise;
            return result ? result.Items : items;
        } else {
            return items;
        }
    }

    /**
     * Resolves what to start playing and, separately, the play queue around it.
     *
     * A lone episode on a player whose queue this client keeps starts as it
     * is: the request for its series' episodes (up to 100) is sent now but not
     * waited for, so the first frame waits only for PlaybackInfo and the
     * stream. Every other request resolves its whole list first, as
     * translateItemsForPlayback always has.
     *
     * @param {Array<object>} items - The requested items.
     * @param {object} options - The play options. options.startIndex is set
     * only when the whole list is resolved here.
     * @returns {Promise<{items: Array<object>, queue: (Promise<(Array<object>|null)>|null)}>}
     * items: the list to start from. queue: the full list the lone episode
     * belongs in, still arriving, settling to null when it cannot be loaded;
     * null when items already is the full list.
     */
    async function resolvePlaybackStart(items, options) {
        if (!startsBeforeItsSeries(items, options)) {
            return { items: await translateItemsForPlayback(items, options), queue: null };
        }

        // The copied options take the start index the series list reports;
        // the start itself is the lone episode at index 0.
        const queue = translateItemsForPlayback(items.slice(), { ...options }).catch(error => {
            console.warn(`[playbackmanager] the episodes around ${items[0].Id} could not be loaded; it plays on its own:`, error);
            return null;
        });
        return { items, queue };
    }

    function startsBeforeItsSeries(items, options) {
        const firstItem = items[0];
        if (firstItem?.Type !== BaseItemKind.Episode || !firstItem.SeriesId) return false;

        const player = getSeriesPlayer(items, options);
        return Boolean(player) && enableLocalPlaylistManagement(player);
    }

    /**
     * The player a lone item will play on, when that player goes on to the
     * episodes after it (it tracks progress); otherwise null.
     */
    function getSeriesPlayer(items, options) {
        if (items.length !== 1) return null;

        const player = context.registry.getPlayer(items[0], options);
        return player.supportsProgress !== false ? player : null;
    }

    function sortItemsIfNeeded(items, options) {
        if (items.length > 1 && options?.ids) {
            // Use the original request id array for sorting the result in the proper order
            items.sort(function (a, b) {
                return options.ids.indexOf(a.Id) - options.ids.indexOf(b.Id);
            });
        }
    }

    function getPlaybackPromise(firstItem, serverId, options, queryOptions, items) {
        const SortBy = options.shuffle ? ItemSortBy.Random : ItemSortBy.SortName;

        switch (firstItem.Type) {
            case BaseItemKind.Program:
                return getItemsForPlayback(serverId, {
                    Ids: firstItem.ChannelId
                });
            case BaseItemKind.Playlist:
                return getItemsForPlayback(serverId, {
                    ParentId: firstItem.Id,
                    SortBy: options.shuffle ? SortBy : undefined
                });
            case BaseItemKind.MusicArtist:

                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    ArtistIds: firstItem.Id,
                    Recursive: true,
                    SortBy: options.shuffle ? SortBy : [
                        ItemSortBy.Album,
                        ItemSortBy.ParentIndexNumber,
                        ItemSortBy.IndexNumber,
                        ItemSortBy.SortName
                    ].join(','),
                    MediaTypes: MediaType.Audio
                }, queryOptions));
            case BaseItemKind.PhotoAlbum:
                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    ParentId: firstItem.Id,
                    // Setting this to true may cause some incorrect sorting
                    Recursive: false,
                    SortBy,
                    // Only include Photos because we do not handle mixed queues currently
                    MediaTypes: MediaType.Photo,
                    Limit: UNLIMITED_ITEMS
                }, queryOptions));
            case BaseItemKind.MusicGenre:
                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    GenreIds: firstItem.Id,
                    Recursive: true,
                    SortBy,
                    MediaTypes: MediaType.Audio
                }, queryOptions));
            case BaseItemKind.Genre:
                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    GenreIds: firstItem.Id,
                    ParentId: firstItem.ParentId,
                    Recursive: true,
                    SortBy,
                    MediaTypes: MediaType.Video
                }, queryOptions));
            case BaseItemKind.Studio:
                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    StudioIds: firstItem.Id,
                    Recursive: true,
                    SortBy,
                    MediaTypes: MediaType.Video
                }, queryOptions));
            case BaseItemKind.Person:
                return getItemsForPlayback(serverId, mergePlaybackQueries({
                    PersonIds: firstItem.Id,
                    ParentId: firstItem.ParentId,
                    Recursive: true,
                    SortBy,
                    MediaTypes: MediaType.Video
                }, queryOptions));
            case BaseItemKind.Series:
            case BaseItemKind.Season:
                return getSeriesOrSeasonPlaybackPromise(firstItem, options, items);
            case BaseItemKind.Episode:
                return getEpisodePlaybackPromise(firstItem, options, items);
        }

        return getNonItemTypePromise(firstItem, serverId, options, queryOptions);
    }

    function getNonItemTypePromise(firstItem, serverId, options, queryOptions) {
        if (firstItem.MediaType === 'Photo') {
            return getItemsForPlayback(serverId, mergePlaybackQueries({
                ParentId: firstItem.ParentId,
                Filters: 'IsNotFolder',
                // Setting this to true may cause some incorrect sorting
                Recursive: false,
                SortBy: options.shuffle ? 'Random' : 'SortName',
                MediaTypes: 'Photo,Video',
                Limit: UNLIMITED_ITEMS
            }, queryOptions)).then(function (result) {
                const playbackItems = result.Items;

                let index = playbackItems.map(function (i) {
                    return i.Id;
                }).indexOf(firstItem.Id);

                if (index === -1) {
                    index = 0;
                }

                options.startIndex = index;

                return Promise.resolve(result);
            });
        } else if (firstItem.IsFolder && firstItem.CollectionType === 'homevideos') {
            return getItemsForPlayback(serverId, mergePlaybackQueries({
                ParentId: firstItem.Id,
                Filters: 'IsNotFolder',
                Recursive: true,
                SortBy: options.shuffle ? 'Random' : 'SortName',
                // Only include Photos because we do not handle mixed queues currently
                MediaTypes: 'Photo',
                Limit: UNLIMITED_ITEMS
            }, queryOptions));
        } else if (firstItem.IsFolder && firstItem.CollectionType === 'musicvideos') {
            return getItemsForPlayback(serverId, mergePlaybackQueries({
                ParentId: firstItem.Id,
                Filters: 'IsNotFolder',
                Recursive: true,
                SortBy: options.shuffle ? 'Random' : 'SortName',
                MediaTypes: 'Video',
                Limit: UNLIMITED_ITEMS
            }, queryOptions));
        } else if (firstItem.IsFolder) {
            let sortBy = null;
            if (options.shuffle) {
                sortBy = 'Random';
            } else if (firstItem.Type !== 'BoxSet') {
                if (firstItem.CollectionType === 'music' || firstItem.MediaType === 'Audio') {
                    sortBy = 'Album,ParentIndexNumber,IndexNumber,SortName';
                } else {
                    sortBy = 'SortName';
                }
            }

            return getItemsForPlayback(serverId, mergePlaybackQueries({
                ParentId: firstItem.Id,
                Filters: 'IsNotFolder',
                Recursive: true,
                // These are pre-sorted
                SortBy: sortBy,
                MediaTypes: 'Audio,Video'
            }, queryOptions));
        }

        return null;
    }

    async function getSeriesOrSeasonPlaybackPromise(firstItem, options, items) {
        const apiClient = context.serverConnections.getApiClient(firstItem.ServerId);
        const startSeasonId = firstItem.Type === 'Season' ? items[options.startIndex || 0].Id : undefined;

        const seasonId = (startSeasonId && items.length === 1) ? startSeasonId : undefined;
        const SeriesId = firstItem.SeriesId || firstItem.Id;
        const UserId = apiClient.getCurrentUserId();

        let startItemId;

        // Start from a specific (the next unwatched) episode if we want to watch in order and have not chosen a specific season
        if (!options.shuffle && !seasonId) {
            const nextUp = await apiClient.getNextUpEpisodes({ SeriesId, UserId });
            startItemId = nextUp?.Items?.[0]?.Id;
        }

        const episodesResult = await apiClient.getEpisodes(SeriesId, {
            IsVirtualUnaired: false,
            IsMissing: false,
            SeasonId: seasonId,
            // default to first 100 episodes if no season was specified to avoid loading too large payloads
            limit: seasonId ? undefined : 100,
            SortBy: options.shuffle ? 'Random' : undefined,
            UserId,
            Fields: ['Chapters', 'Trickplay'],
            startItemId
        });

        if (options.shuffle) {
            episodesResult.StartIndex = 0;
        } else {
            episodesResult.StartIndex = undefined;
            let seasonStartIndex;
            for (const [index, e] of episodesResult.Items.entries()) {
                if (startSeasonId && items.length != 1) {
                    if (e.SeasonId == startSeasonId) {
                        if (seasonStartIndex === undefined) {
                            seasonStartIndex = index;
                        }
                    } else {
                        continue;
                    }
                }
                if (!e.UserData?.Played) {
                    episodesResult.StartIndex = index;
                    break;
                }
            }
            episodesResult.StartIndex = episodesResult.StartIndex || seasonStartIndex || 0;
        }

        // TODO: fix calling code to read episodesResult.StartIndex instead when set.
        options.startIndex = episodesResult.StartIndex;

        // An explicit start position (including zero for Restart) takes precedence.
        if (!options.shuffle && options.startPositionTicks == null) {
            const episode = episodesResult.Items[options.startIndex];
            options.startPositionTicks = firstItem.UserData?.PlaybackPositionTicks || episode?.UserData?.PlaybackPositionTicks || 0;
        }

        episodesResult.TotalRecordCount = episodesResult.Items.length;

        return episodesResult;
    }

    function getEpisodePlaybackPromise(firstItem, options, items) {
        if (getSeriesPlayer(items, options)) {
            return getEpisodes(firstItem, options);
        } else {
            return null;
        }
    }

    function getEpisodes(firstItem, options) {
        return new Promise(function (resolve, reject) {
            const apiClient = context.serverConnections.getApiClient(firstItem.ServerId);

            const { SeriesId, Id } = firstItem;
            if (!SeriesId) {
                resolve(null);
                return;
            }

            apiClient.getEpisodes(SeriesId, {
                IsVirtualUnaired: false,
                IsMissing: false,
                UserId: apiClient.getCurrentUserId(),
                Fields: ['Chapters', 'Trickplay'],
                // limit to loading 100 episodes to avoid loading too large payload
                limit: 100,
                startItemId: Id
            }).then(function (episodesResult) {
                resolve(filterEpisodes(episodesResult, firstItem, options));
            }, reject);
        });
    }

    function filterEpisodes(episodesResult, firstItem, options) {
        for (const [index, e] of episodesResult.Items.entries()) {
            if (e.Id === firstItem.Id) {
                // Keep the details payload's streams and sources when the
                // smaller queue DTO omits them. Dropping them forces another
                // whole-item request before PlaybackInfo can start.
                episodesResult.Items[index] = { ...firstItem, ...e };
                episodesResult.StartIndex = index;
                break;
            }
        }

        // TODO: fix calling code to read episodesResult.StartIndex instead when set.
        options.startIndex = episodesResult.StartIndex;
        episodesResult.TotalRecordCount = episodesResult.Items.length;
        return episodesResult;
    }

    const getAdditionalParts = async (items) => {
        const getItemAndParts = async function (item) {
            if (
                item.PartCount && item.PartCount > 1
                && [ BaseItemKind.Episode, BaseItemKind.Movie ].includes(item.Type)
            ) {
                const client = context.serverConnections.getApiClient(item.ServerId);
                const user = await client.getCurrentUser();
                const additionalParts = await client.getAdditionalVideoParts(user.Id, item.Id);
                if (additionalParts.Items.length) {
                    return [ item, ...additionalParts.Items ];
                }
            }
            return [ item ];
        };

        return Promise.all(items.map(getItemAndParts));
    };

    return {
        getItemsForPlayback,
        prefetchIntros,
        getIntros,
        translateItemsForPlayback,
        resolvePlaybackStart,
        getAdditionalParts
    };
}
