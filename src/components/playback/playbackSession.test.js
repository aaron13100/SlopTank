// SlopTank modification notice: added or changed by SlopTank on 2026-12-03.
import { describe, expect, it } from 'vitest';

import { createPlaybackSession } from './playbackSession';

/**
 * A session whose item resolver records the order of the steps that run before
 * the first frame. translate-items rejects so play() stops right after the
 * steps under test, with nothing started on a player.
 */
function makeSession() {
    const steps = [];
    const context = {
        manager: { _currentPlayer: null },
        items: {
            prefetchIntros: (item) => steps.push(`prefetch-intros:${item.Id}`),
            translateItemsForPlayback: () => {
                steps.push('translate-items');
                return Promise.reject(new TypeError('stop after translate-items'));
            }
        },
        serverConnections: { getApiClient: () => ({}) }
    };
    return { session: createPlaybackSession(context), steps };
}

describe('playback session start', () => {
    it('starts the pre-roll lookup before the slow queue resolution, so it can finish while that runs', async () => {
        const { session, steps } = makeSession();
        const item = { Id: 'episode-1', ServerId: 'session-test-server', MediaType: 'Audio', Type: 'Audio' };

        await expect(session.play({ items: [item], fullscreen: false })).rejects.toThrow('stop after translate-items');

        expect(steps).toEqual(['prefetch-intros:episode-1', 'translate-items']);
    });
});
