// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
/**
 * Creating the video element for a start: only the player's own stylesheet
 * may come before the element is handed over to load the stream.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import HtmlVideoPlayer from './plugin';

const players = [];

beforeAll(() => {
    // The app shell's backdrop layers, which the player restores when it is destroyed.
    document.body.insertAdjacentHTML('beforeend', '<div class="backgroundContainer"></div><div class="backdropContainer"></div>');
});

afterEach(() => {
    for (const player of players.splice(0)) player.destroy();
    document.querySelectorAll('.videoPlayerContainer').forEach(container => {
        container.remove();
    });
});

/**
 * Lets every already-settled promise chain run to the end. A timer callback
 * runs only after the microtask queue is empty, so this is decided by
 * ordering alone, not by how loaded the host is.
 */
function afterSettledWork() {
    return new Promise(resolve => setTimeout(resolve, 0));
}

describe('creating the video element', () => {
    it('hands the element over for a fullscreen start while the zoom-in is still playing', async () => {
        const player = new HtmlVideoPlayer();
        players.push(player);
        let created = null;

        // jsdom runs no CSS animations, so the zoom-in never reports its end:
        // anything that waits for that end never gets the element.
        void player.createMediaElement({ fullscreen: true }).then(element => {
            created = element;
        });
        await vi.dynamicImportSettled();
        await afterSettledWork();

        const container = document.querySelector('.videoPlayerContainer');
        expect(container?.style.animation, 'the zoom-in still plays').toContain('htmlvideoplayer-zoomin');
        expect(created, 'the stream must not wait for the zoom-in to end').toBe(container.querySelector('video'));
    });
});
