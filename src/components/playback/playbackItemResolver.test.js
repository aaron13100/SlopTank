// SlopTank modification notice: added or changed by SlopTank on 2026-12-04, 2026-12-05.
import { describe, expect, it } from 'vitest';

import { createPlaybackItemResolver } from './playbackItemResolver';

const SERVER_ID = 'playback-item-resolver-test-server';
const BLOCKED = Symbol('blocked');

/**
 * A lookup the test answers by hand, so "the server has not answered yet" is
 * an exact state instead of a timing guess.
 */
function makeDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/**
 * Resolves with the promise's value if it is already settled, else BLOCKED.
 * The race is decided by microtask order alone: an already-settled promise
 * always beats the timer, however loaded the host is.
 */
function settledWithin(promise) {
    return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(BLOCKED), 0))]);
}

function makeResolver() {
    const lookups = [];
    const apiClient = {
        getIntros: (itemId) => {
            const deferred = makeDeferred();
            lookups.push({ itemId, ...deferred });
            return deferred.promise;
        }
    };
    const context = {
        serverConnections: { getApiClient: () => apiClient },
        registry: { getPlayer: () => undefined }
    };
    const resolver = createPlaybackItemResolver(context);
    const movie = { Id: 'movie-1', ServerId: SERVER_ID, MediaType: 'Video', Type: 'Movie' };
    return { resolver, lookups, movie };
}

const PRE_ROLL = { Items: [{ Id: 'pre-roll-1', MediaType: 'Video' }], TotalRecordCount: 1 };
const FRESH_START = { fullscreen: true };

describe('cinema-mode pre-roll lookup', () => {
    it('never makes the start wait for a lookup the server has not answered', async () => {
        const { resolver, lookups, movie } = makeResolver();
        resolver.prefetchIntros(movie);
        expect(lookups).toHaveLength(1);

        const result = await settledWithin(resolver.getIntros(movie, FRESH_START));

        expect(result, 'the start must go ahead without the pre-roll instead of awaiting the request').toEqual({ Items: [] });
    });

    it('plays the pre-roll when the lookup was answered before the start asked', async () => {
        const { resolver, lookups, movie } = makeResolver();
        resolver.prefetchIntros(movie);
        lookups[0].resolve(PRE_ROLL);
        await lookups[0].promise;

        const result = await settledWithin(resolver.getIntros(movie, FRESH_START));

        expect(result).toEqual(PRE_ROLL);
    });

    it('does not go to the server by itself when the start asks without a prefetch', async () => {
        const { resolver, lookups, movie } = makeResolver();

        const result = await settledWithin(resolver.getIntros(movie, FRESH_START));

        expect(result).toEqual({ Items: [] });
        expect(lookups, 'the lookup belongs ahead of the start, never on its critical path').toHaveLength(0);
    });

    it('asks the server once however many times the same item is prefetched', () => {
        const { resolver, lookups, movie } = makeResolver();

        resolver.prefetchIntros(movie);
        resolver.prefetchIntros(movie);

        expect(lookups).toHaveLength(1);
    });

    it('plays a pre-roll once, then looks fresh for the next start', async () => {
        const { resolver, lookups, movie } = makeResolver();
        resolver.prefetchIntros(movie);
        lookups[0].resolve(PRE_ROLL);
        await lookups[0].promise;
        await resolver.getIntros(movie, FRESH_START);

        const second = await settledWithin(resolver.getIntros(movie, FRESH_START));

        expect(second).toEqual({ Items: [] });
    });

    it('treats a failed lookup as no pre-roll', async () => {
        const { resolver, lookups, movie } = makeResolver();
        resolver.prefetchIntros(movie);
        lookups[0].reject(new TypeError('intros request failed'));
        await lookups[0].promise.catch(() => undefined);
        await settledWithin(Promise.resolve());

        const result = await settledWithin(resolver.getIntros(movie, FRESH_START));

        expect(result).toEqual({ Items: [] });
    });

    it('skips the lookup for an item that never gets a pre-roll', () => {
        const { resolver, lookups } = makeResolver();

        resolver.prefetchIntros({ Id: 'song-1', ServerId: SERVER_ID, MediaType: 'Audio', Type: 'Audio' });
        resolver.prefetchIntros({ Id: 'series-1', ServerId: SERVER_ID, MediaType: 'Unknown', Type: 'Series' });

        expect(lookups).toHaveLength(0);
    });

    it('plays no pre-roll when resuming partway through', async () => {
        const { resolver, lookups, movie } = makeResolver();
        resolver.prefetchIntros(movie);
        lookups[0].resolve(PRE_ROLL);
        await lookups[0].promise;

        const result = await settledWithin(resolver.getIntros(movie, { fullscreen: true, startPositionTicks: 600000000 }));

        expect(result).toEqual({ Items: [] });
    });
});
