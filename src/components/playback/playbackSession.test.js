// SlopTank modification notice: added or changed by SlopTank on 2026-12-03, 2026-12-04.
import { describe, expect, it } from 'vitest';

import Events from '../../utils/events.ts';
import { createPlaybackItemResolver } from './playbackItemResolver';
import { createPlaybackSession } from './playbackSession';
import PlayQueueManager from './playqueuemanager';

/**
 * A session whose item resolver records the order of the steps that run before
 * the first frame. Resolving the start rejects so play() stops right after the
 * steps under test, with nothing started on a player.
 */
function makeSession() {
    const steps = [];
    const context = {
        manager: { _currentPlayer: null },
        items: {
            prefetchIntros: (item) => steps.push(`prefetch-intros:${item.Id}`),
            resolvePlaybackStart: () => {
                steps.push('resolve-start');
                return Promise.reject(new TypeError('stop after resolve-start'));
            }
        },
        serverConnections: { getApiClient: () => ({}) }
    };
    return { session: createPlaybackSession(context), steps };
}

describe('playback session start', () => {
    it('starts the pre-roll lookup before resolving what to start, so it can finish while that runs', async () => {
        const { session, steps } = makeSession();
        const item = { Id: 'episode-1', ServerId: 'session-test-server', MediaType: 'Audio', Type: 'Audio' };

        await expect(session.play({ items: [item], fullscreen: false })).rejects.toThrow('stop after resolve-start');

        expect(steps).toEqual(['prefetch-intros:episode-1', 'resolve-start']);
    });
});

const SERVER_ID = 'session-queue-test-server';
const SERIES_ID = 'series-1';

/**
 * An episode DTO. MediaType is left out so a start opens no startup-timing
 * trace (that module has its own tests); nothing about the queue depends on it.
 */
function episode(number, fields = {}) {
    return { Id: `episode-${number}`, Name: `Episode ${number}`, ServerId: SERVER_ID, SeriesId: SERIES_ID, Type: 'Episode', IndexNumber: number, ...fields };
}

/**
 * Lets every already-settled promise chain run to the end. A timer callback
 * runs only after the microtask queue is empty, so this is decided by
 * ordering alone, not by how loaded the host is.
 */
function afterSettledWork() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * The server boundary: the series' episode list answers only when the test
 * releases it, so "the queue has not arrived yet" is an exact state. Other
 * requests answer at once.
 */
function makeServer() {
    const episodeRequests = [];
    let releaseEpisodes;
    const episodesAnswer = new Promise(resolve => {
        releaseEpisodes = resolve;
    });
    const additionalParts = new Map();
    const apiClient = {
        getCurrentUserId: () => 'user-1',
        getCurrentUser: () => Promise.resolve({ Id: 'user-1' }),
        getEpisodes: (seriesId, query) => {
            episodeRequests.push({ seriesId, query });
            return episodesAnswer;
        },
        getAdditionalVideoParts: (userId, itemId) => Promise.resolve({ Items: additionalParts.get(itemId) || [] })
    };
    return {
        apiClient,
        episodeRequests,
        additionalParts,
        release: (items) => releaseEpisodes({ Items: items, TotalRecordCount: items.length })
    };
}

/**
 * A playback session wired to the real item resolver and the real play
 * queue. The launcher stands in for the media element: it records each start
 * and reports it started, as the real launcher does once the player plays.
 */
function makeQueueSession(server) {
    const player = { name: 'local video', isLocalPlayer: true, supportsProgress: true };
    const starts = [];
    const queueChanges = [];
    const errors = [];
    const queueManager = new PlayQueueManager();
    const context = {
        manager: { _currentPlayer: null, _playQueueManager: queueManager },
        registry: { getPlayer: () => player },
        streams: { getSavedMaxStreamingBitrate: () => Promise.resolve(120000000) },
        pluginManager: { ofType: () => [] },
        serverConnections: { getApiClient: () => server.apiClient },
        showPlaybackError: (error) => errors.push(error),
        launcher: {
            playAfterBitrateDetect(bitrate, item, playOptions, onPlaybackStarted) {
                starts.push({ item, playOptions });
                context.manager._currentPlayer = player;
                onPlaybackStarted();
                return Promise.resolve();
            }
        }
    };
    context.items = createPlaybackItemResolver(context);
    Events.on(player, 'playlistitemadd', () => queueChanges.push(queueManager.getPlaylist().map(item => item.Id)));
    return { session: createPlaybackSession(context), starts, queueChanges, errors, queueManager };
}

const ids = (items) => items.map(item => item.Id);

describe('playing a single episode', () => {
    it('starts the episode without waiting for the rest of its series', async () => {
        const server = makeServer();
        const { session, starts, errors } = makeQueueSession(server);

        void session.play({ items: [episode(3)], fullscreen: false });
        await afterSettledWork();

        expect(server.episodeRequests, 'the series is still asked for').toHaveLength(1);
        expect(ids(starts.map(start => start.item)), 'the first frame must not wait for the 100-episode request').toEqual(['episode-3']);
        expect(errors).toEqual([]);
    });

    it('builds the same queue around the started episode once the series arrives', async () => {
        const server = makeServer();
        const { session, starts, queueChanges, errors, queueManager } = makeQueueSession(server);
        server.additionalParts.set('episode-4', [{ Id: 'episode-4-part-2', ServerId: SERVER_ID, Type: 'Episode' }]);
        // Started from the player's episode menu, whose DTO carries no chapters.
        const started = episode(3, { MediaSources: [{ Id: 'source-3' }] });

        void session.play({ items: [started], fullscreen: false });
        await afterSettledWork();
        expect(ids(queueManager.getPlaylist())).toEqual(['episode-3']);

        server.release([
            episode(2),
            episode(3, { Chapters: [{ StartPositionTicks: 0 }, { StartPositionTicks: 600000000 }] }),
            episode(4, { PartCount: 2 }),
            episode(5)
        ]);
        await afterSettledWork();

        expect(server.episodeRequests).toEqual([{
            seriesId: SERIES_ID,
            query: {
                IsVirtualUnaired: false,
                IsMissing: false,
                UserId: 'user-1',
                Fields: ['Chapters', 'Trickplay'],
                limit: 100,
                startItemId: 'episode-3'
            }
        }]);
        const expected = ['episode-2', 'episode-3', 'episode-4', 'episode-4-part-2', 'episode-5'];
        expect(ids(queueManager.getPlaylist())).toEqual(expected);
        expect(queueChanges, 'the player is told its queue changed, once').toEqual([expected]);
        expect(queueManager.getCurrentItem(), 'the playing item stays current').toBe(starts[0].item);
        expect(queueManager.getCurrentPlaylistIndex()).toBe(1);
        expect(queueManager.getNextItemInfo()).toMatchObject({ index: 2, item: { Id: 'episode-4' } });
        expect(starts[0].item.Chapters, 'the started episode gains the series fields').toHaveLength(2);
        expect(starts[0].item.MediaSources, 'and keeps its own').toEqual([{ Id: 'source-3' }]);
        expect(starts).toHaveLength(1);
        expect(errors).toEqual([]);
    });

    it('shuffles the arrived episodes when shuffle was turned on before they arrived', async () => {
        const server = makeServer();
        const { session, queueManager } = makeQueueSession(server);

        void session.play({ items: [episode(3)], fullscreen: false });
        await afterSettledWork();
        queueManager.setShuffleMode('Shuffle');
        server.release([episode(3), episode(4), episode(5), episode(6)]);
        await afterSettledWork();

        expect(queueManager.getShuffleMode()).toBe('Shuffle');
        expect(queueManager.getCurrentPlaylistIndex(), 'the playing episode leads the shuffled queue').toBe(0);
        expect(ids(queueManager.getPlaylist()).sort()).toEqual(['episode-3', 'episode-4', 'episode-5', 'episode-6']);
        queueManager.setShuffleMode('Sorted');
        expect(ids(queueManager.getPlaylist()), 'turning shuffle off restores series order').toEqual(['episode-3', 'episode-4', 'episode-5', 'episode-6']);
    });

    it('leaves a newer play alone when the earlier series arrives after it', async () => {
        const server = makeServer();
        const { session, starts, queueChanges, queueManager } = makeQueueSession(server);

        void session.play({ items: [episode(3)], fullscreen: false });
        await afterSettledWork();
        void session.play({ items: [{ Id: 'movie-1', ServerId: SERVER_ID, Type: 'Movie' }], fullscreen: false });
        await afterSettledWork();
        server.release([episode(3), episode(4)]);
        await afterSettledWork();

        expect(ids(starts.map(start => start.item))).toEqual(['episode-3', 'movie-1']);
        expect(ids(queueManager.getPlaylist())).toEqual(['movie-1']);
        expect(queueChanges).toEqual([]);
    });
});
