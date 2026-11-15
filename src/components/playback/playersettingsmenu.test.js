// SlopTank modification notice: added or changed by SlopTank on 2026-09-24, 2026-09-29, 2026-11-15.
import { createMemoryHistory } from 'history';
import { beforeAll, describe, expect, it } from 'vitest';

import { ServerConnections } from 'lib/jellyfin-apiclient';

import globalize from '../../lib/globalize';
import appSettings from '../../scripts/settings/appSettings';
import { appRouter } from '../router/appRouter';
import dom from '../../utils/dom';
import { playbackManager } from './playbackmanager';
import playerSettingsMenu from './playersettingsmenu';

/**
 * The player settings menu's Quality choice must stay awaitable until the
 * new stream is actually playing (t_260916_110919_134).
 *
 * showQualityMenu used to call playbackManager.setMaxStreamingBitrate as a
 * bare statement, so the menu's own promise (returned from show() to the
 * video OSD) settled as soon as the sheet closed, while the endpoint
 * lookup, settings write and stream change were still in flight. A re-read
 * of the menu right after the click then showed the old
 * bitrate. This drives the real menu and the real playbackManager. The
 * test-configured boundaries are the Jellyfin server (an offline apiClient registered
 * through ServerConnections.addApiClient) and the media player plugin
 * contract, whose device-profile and play() answers are held open until
 * released.
 */

const SERVER_ID = 'c209-menu-server';
let endpointInfo;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until cond() is truthy; throws after ~3s so failures stay fast. */
async function waitFor(cond) {
    for (let i = 0; i < 300; i++) {
        if (cond()) {
            return;
        }
        await sleep(10);
    }
    throw new TypeError('waitFor: condition never became true');
}

/** A promise plus its resolve/reject, so a test controls when a boundary answers. */
function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** Records whether a promise has settled, without awaiting it. */
function trackSettled(promise) {
    const state = { settled: false, error: null };
    promise.then(() => {
        state.settled = true;
    }, (error) => {
        state.settled = true;
        state.error = error;
    });
    return state;
}

function openActionSheets() {
    return Array.from(document.querySelectorAll('.actionSheet')).filter(sheet => !sheet.classList.contains('hide'));
}

async function clickActionSheetItem(id) {
    await waitFor(() => openActionSheets().some(sheet => sheet.querySelector(`.actionSheetMenuItem[data-id="${id}"]`)));
    const sheets = openActionSheets();
    const sheet = sheets[sheets.length - 1];
    const button = sheet.querySelector(`.actionSheetMenuItem[data-id="${id}"]`);
    expect(button).not.toBeNull();
    const text = button.querySelector('.actionSheetItemText').textContent;
    button.click();
    sheet.dispatchEvent(new Event(dom.whichAnimationEvent()));
    return text;
}

function clickOutsideActionSheet(sheet) {
    const container = sheet.dialogContainer;
    container.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    container.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    sheet.dispatchEvent(new Event(dom.whichAnimationEvent()));
}

/** Negative control: Auto must not start a server bitrate probe. */
const bitrateProbeCalls = [];

/**
 * A local video player mid-playback implementing the media player plugin
 * contract, with its device-profile and play() answers held open until the
 * test releases them.
 */
function createPlayingVideoPlayer() {
    const mediaSource = {
        Id: 'c209-menu-source',
        Container: 'mp4',
        Protocol: 'Http',
        RequiredHttpHeaders: [],
        SupportsDirectPlay: true,
        SupportsDirectStream: true,
        SupportsTranscoding: true,
        RunTimeTicks: 600000000,
        MediaStreams: [{ Index: 0, Type: 'Video', Codec: 'h264', BitRate: 8000000 }]
    };
    const item = {
        Id: 'c209-menu-movie',
        Name: 'Menu Movie',
        ServerId: SERVER_ID,
        MediaType: 'Video',
        Type: 'Movie',
        PresetMediaSource: mediaSource
    };
    const deviceProfile = createDeferred();
    const playback = createDeferred();
    const calls = { deviceProfile: 0, play: [] };
    const player = {
        name: 'c209-menu-player',
        id: 'c209-menu-player',
        isLocalPlayer: true,
        streamInfo: {
            url: 'https://c209.test.invalid/Videos/c209-menu-movie/stream.mp4',
            mediaType: 'Video',
            playMethod: 'DirectPlay',
            item,
            mediaSource
        },
        currentTime: () => 42,
        duration: () => 60,
        paused: () => false,
        getVolume: () => 100,
        isMuted: () => false,
        supports: () => false,
        currentSrc() {
            return this.streamInfo.url;
        },
        getDeviceProfile() {
            calls.deviceProfile++;
            return deviceProfile.promise;
        },
        play(streamInfo) {
            calls.play.push(streamInfo);
            return playback.promise;
        }
    };
    return { player, calls, deviceProfile, playback };
}

describe('player settings menu quality choice', () => {
    beforeAll(async () => {
        appRouter.initialize(createMemoryHistory());
        globalize.register({ name: 'core', strings: [{ lang: 'en-us', path: 'en-us.json' }] });
        globalize.defaultModule('core');
        await globalize.loadStrings('core');

        let serverInfo = { Id: SERVER_ID };
        ServerConnections.addApiClient({
            serverAddress: () => 'https://c209.test.invalid',
            serverInfo(info) {
                if (info) {
                    serverInfo = info;
                }
                return serverInfo;
            },
            serverId: () => SERVER_ID,
            getCurrentUserId: () => 'user-1',
            getCurrentUser: () => Promise.resolve({ Id: 'user-1', Policy: { EnableVideoPlaybackTranscoding: true } }),
            deviceId: () => 'c209-device',
            accessToken: () => 'c209-token',
            getUrl: (name, params) => `https://c209.test.invalid/${name}?${new URLSearchParams(params || {}).toString()}`,
            getSavedEndpointInfo: () => ({ IsInNetwork: false }),
            getEndpointInfo: () => endpointInfo.promise,
            detectBitrate(force) {
                bitrateProbeCalls.push(force);
                return Promise.resolve(0);
            },
            reportPlaybackProgress: () => Promise.resolve()
        });
    });

    it('keeps the menu promise pending until the Auto quality stream is playing', async () => {
        endpointInfo = createDeferred();
        bitrateProbeCalls.length = 0;
        // The user had forced the lowest tier; Auto is the change under test.
        appSettings.enableAutomaticBitrateDetection(false, 'Video', false);
        appSettings.maxStreamingBitrate(false, 'Video', 420000);
        const { player, calls, deviceProfile, playback } = createPlayingVideoPlayer();

        const state = trackSettled(playerSettingsMenu.show({ player, quality: true }));

        expect(await clickActionSheetItem('quality')).toBe(globalize.translate('Quality'));
        expect(await clickActionSheetItem('0')).toBe('Auto');
        expect(state.settled).toBe(false);
        expect(calls.deviceProfile).toBe(0);

        endpointInfo.resolve({ IsInNetwork: false });
        await waitFor(() => calls.deviceProfile === 1);
        expect(appSettings.enableAutomaticBitrateDetection(false, 'Video')).toBe(true);
        expect(Number(appSettings.maxStreamingBitrate(false, 'Video'))).toBe(150000000);
        expect(bitrateProbeCalls).toEqual([]);
        expect(state.settled).toBe(false);

        deviceProfile.resolve({});
        await waitFor(() => calls.play.length === 1);
        expect(state.settled).toBe(false);

        playback.resolve();
        await waitFor(() => state.settled);
        expect(state.error).toBeNull();
        expect(appSettings.enableAutomaticBitrateDetection(false, 'Video')).toBe(true);
        expect(playbackManager.getMaxStreamingBitrate(player)).toBe(150000000);
    });

    /**
     * Owner decision 2026-09-27: subtitle offset moved to the Subtitles (CC)
     * menu next to appearance. Even for an offset-capable player mid-playback
     * with subtitle tracks present -- the exact state that used to put the
     * entry on this sheet -- the gear menu must no longer offer it. The
     * pre-move caller (settingsOverlays) passed suboffset: true after
     * checking the player itself, so the option being ignored is what proves
     * the entry is gone.
     */
    it('no longer lists the subtitle offset entry, even for an offset-capable player', async () => {
        const { player } = createPlayingVideoPlayer();
        player.setSubtitleOffset = () => undefined;
        player.streamInfo.mediaSource.MediaStreams.push({
            Index: 1,
            Type: 'Subtitle',
            Codec: 'srt',
            DisplayTitle: 'English',
            IsExternal: true
        });

        // Attach the outcome observer before the first await: show() rejects
        // with the bare `undefined` the menu uses for "closed without a
        // choice", which would otherwise land as an unhandled rejection while
        // waitFor is still polling.
        const outcome = playerSettingsMenu.show({
            player,
            stats: true,
            suboffset: true
        }).then(() => 'resolved', () => 'rejected');

        await waitFor(() => openActionSheets().length === 1);
        const sheet = openActionSheets()[0];
        const ids = Array.from(sheet.querySelectorAll('.actionSheetMenuItem'), item => item.getAttribute('data-id'));
        expect(ids).not.toContain('suboffset');
        expect(ids).toContain('stats');
        clickOutsideActionSheet(sheet);
        expect(await outcome).toBe('rejected');
    });
});
