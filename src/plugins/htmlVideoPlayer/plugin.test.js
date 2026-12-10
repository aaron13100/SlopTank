// SlopTank modification notice: added or changed by SlopTank on 2026-12-04, 2026-12-10.
/**
 * Player behaviour at stream start: creating the video element (only the
 * player's own stylesheet may come before the element is handed over), and
 * keeping subtitles on the media's own clock over HLS.
 */
import { createServer } from 'node:http';
import { transferableAbortController } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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

describe('subtitle timing on an HLS stream that starts off its segment boundary', () => {
    const cueStart = 1921;
    const cueText = 'the cue';
    let server;
    let origin;
    const jsdomAbortController = globalThis.AbortController;

    beforeAll(async () => {
        // Node's fetch only accepts Node's own AbortSignal, not jsdom's.
        globalThis.AbortController = transferableAbortController().constructor;

        // A real server: the subtitle track is answered, the playlist never
        // is, so hls.js stays alive and the test reports its timeline itself.
        server = createServer((request, response) => {
            if (!request.url.startsWith('/subtitles.js')) return;
            response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': window.location.origin });
            response.end(JSON.stringify({
                TrackEvents: [{ Text: cueText, StartPositionTicks: cueStart * 1e7, EndPositionTicks: (cueStart + 1) * 1e7 }]
            }));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        origin = `http://127.0.0.1:${server.address().port}`;
    });

    afterAll(() => {
        globalThis.AbortController = jsdomAbortController;
        server.closeAllConnections();
        server.close();
    });

    function playOptions(playMethod) {
        return {
            url: `${origin}/master.m3u8`,
            playMethod,
            playerStartPositionTicks: 19205000000,
            item: { Id: 'local:episode', ServerId: 'server' },
            mediaSource: {
                Container: 'mp4',
                RunTimeTicks: 31770000000,
                DefaultSubtitleStreamIndex: -1,
                MediaStreams: [{
                    Type: 'Subtitle', Index: 0, Codec: 'srt', IsExternal: true, DeliveryMethod: 'External', Path: `${origin}/subtitles.js`
                }]
            }
        };
    }

    async function startHlsPlayback() {
        const player = new HtmlVideoPlayer();
        players.push(player);
        const options = playOptions('Transcode');
        const video = await player.createMediaElement(options);
        // jsdom decodes nothing: give the element a clock and a picture size.
        Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 0 });
        Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
        Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
        player._currentPlayOptions = options;
        player.setSrcWithHlsJs(video, options, options.url).catch(error => console.debug('startup never settles here', error));
        await vi.waitFor(() => expect(player._hlsPlayer).toBeTruthy(), { timeout: 30000 });
        return { player, video, hls: player._hlsPlayer };
    }

    /** hls.js reports the media time it placed at playlist time zero. */
    function anchor(hls, seconds, frag = { cc: 0, initSegment: {} }) {
        hls.trigger('hlsInitPtsFound', {
            frag, id: 'main', trackId: 2, initPTS: Math.round(seconds * 48000), timescale: 48000
        });
    }

    async function selectSubtitles(player) {
        player.setSubtitleStreamIndex(0);
        await vi.waitFor(() => expect(document.querySelector('.videoSubtitlesInner')).toBeTruthy(), { timeout: 30000 });
    }

    function shownAt(video, time) {
        video.currentTime = time;
        video.dispatchEvent(new Event('timeupdate'));
        const line = document.querySelector('.videoSubtitlesInner');
        return !line.classList.contains('hide') && line.textContent.includes(cueText);
    }

    it('shows a cue by the media time on screen when the stream runs ahead of the player clock', async () => {
        const { player, hls, video } = await startHlsPlayback();
        anchor(hls, 0.148);
        await selectSubtitles(player);

        expect(shownAt(video, cueStart - 0.2), 'media time is still before the cue').toBe(false);
        expect(shownAt(video, cueStart - 0.1), 'media time is already inside the cue').toBe(true);
        expect(shownAt(video, cueStart + 0.9), 'media time is already past the cue').toBe(false);
    }, 60000);

    it('holds a cue back when the stream runs behind the player clock', async () => {
        const { player, hls, video } = await startHlsPlayback();
        await selectSubtitles(player);
        anchor(hls, -0.044);

        expect(shownAt(video, cueStart + 0.02), 'media time is still before the cue').toBe(false);
        expect(shownAt(video, cueStart + 0.06)).toBe(true);
    }, 60000);

    it('leaves the clock alone for MPEG-TS segments, whose muxer adds its own time base', async () => {
        const { player, hls, video } = await startHlsPlayback();
        await selectSubtitles(player);
        anchor(hls, 10, { cc: 0 });

        expect(shownAt(video, cueStart + 0.02)).toBe(true);
    }, 60000);

    it('forgets the stream offset when another source replaces it', async () => {
        const { player, hls, video } = await startHlsPlayback();
        anchor(hls, 0.5);
        player.setCurrentSrc(video, playOptions('DirectPlay')).catch(error => console.debug('jsdom cannot play', error));
        await selectSubtitles(player);

        expect(shownAt(video, cueStart - 0.1)).toBe(false);
        expect(shownAt(video, cueStart + 0.02)).toBe(true);
    }, 60000);
});
