// SlopTank modification notice: added or changed by SlopTank on 2026-12-03, 2026-12-04, 2026-12-05.
import { describe, expect, it } from 'vitest';

import { createPlaybackLauncher } from './playbackLauncher';

const SERVER_ID = 'playback-launcher-test-server';

/**
 * Builds a launcher whose collaborators record, in order, every request the
 * start makes. The item arrives without MediaStreams, like a list-query item,
 * so an unneeded track-selection fetch shows up as an 'item-streams' entry.
 */
function makeLauncher({ nextMediaStreams = [] } = {}) {
    const calls = [];
    const requests = [];
    const player = {
        isLocalPlayer: true,
        getDeviceProfile: () => {
            calls.push('device-profile');
            return Promise.resolve({});
        },
        play: () => {
            calls.push('player-play');
            return Promise.resolve();
        }
    };
    const apiClient = {
        serverAddress: () => 'https://jellyfin.test.invalid',
        serverId: () => SERVER_ID,
        getCurrentUserId: () => 'user-1',
        getItem: () => {
            calls.push('item-streams');
            return Promise.resolve({ MediaStreams: nextMediaStreams });
        },
        getCurrentUser: () => {
            calls.push('current-user');
            return Promise.resolve({ Configuration: { RememberAudioSelections: true, RememberSubtitleSelections: true } });
        }
    };
    const context = {
        manager: { _currentPlayer: null, trackHasSecondarySubtitleSupport: () => true },
        registry: { getPlayer: () => player },
        lifecycle: { onPlaybackStarted: () => undefined, onPlaybackError: () => undefined },
        serverConnections: { getApiClient: () => apiClient },
        mediaSource: {
            getPlaybackMediaSource: (_player, _apiClient, _profile, _item, mediaSourceId, options) => {
                calls.push('playback-info');
                requests.push({ mediaSourceId, audioStreamIndex: options.audioStreamIndex, subtitleStreamIndex: options.subtitleStreamIndex });
                return Promise.resolve({
                    Id: 'source-1',
                    Container: 'mp4',
                    MediaStreams: [],
                    DefaultAudioStreamIndex: 1,
                    DefaultSubtitleStreamIndex: -1
                });
            }
        },
        state: { getPlayerData: () => ({}) },
        streamInfo: { createStreamInfo: () => ({ playMethod: 'DirectPlay' }) },
        showPlaybackError: () => undefined
    };
    const item = { Id: 'item-1', ServerId: SERVER_ID, MediaType: 'Video', Type: 'Episode' };
    return { launcher: createPlaybackLauncher(context), item, calls, requests };
}

describe('playback launcher critical path', () => {
    it('asks the server for PlaybackInfo without first fetching track-selection data on a fresh start', async () => {
        const { launcher, item, calls } = makeLauncher();

        await launcher.playAfterBitrateDetect(1000000, item, { items: [item], startPositionTicks: 0 }, () => undefined);

        expect(calls, 'a fresh start has no previous track to carry forward, so it needs no item refetch and no user preference').toEqual([
            'device-profile',
            'playback-info',
            'player-play'
        ]);
    });

    it('passes an explicit audio and subtitle choice straight to PlaybackInfo', async () => {
        const { launcher, item, requests } = makeLauncher();

        await launcher.playAfterBitrateDetect(1000000, item, {
            items: [item],
            startPositionTicks: 0,
            mediaSourceId: 'source-1',
            audioStreamIndex: 3,
            subtitleStreamIndex: 5
        }, () => undefined);

        expect(requests).toEqual([{ mediaSourceId: 'source-1', audioStreamIndex: 3, subtitleStreamIndex: 5 }]);
    });

    it('still carries the previous item track choice forward onto the next item', async () => {
        const { launcher, item, calls, requests } = makeLauncher({
            nextMediaStreams: [
                { Index: 0, Type: 'Video' },
                { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'eng', DisplayTitle: 'English AAC' },
                { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'spa', DisplayTitle: 'Spanish AAC' }
            ]
        });
        const prevSource = {
            DefaultAudioStreamIndex: 2,
            DefaultSubtitleStreamIndex: -1,
            MediaStreams: [
                { Index: 0, Type: 'Video' },
                { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'eng', DisplayTitle: 'English AAC' },
                { Index: 2, Type: 'Audio', Codec: 'aac', Language: 'spa', DisplayTitle: 'Spanish AAC' }
            ]
        };

        await launcher.playAfterBitrateDetect(1000000, item, { items: [item], startPositionTicks: 0 }, () => undefined, prevSource);

        expect(calls).toContain('item-streams');
        expect(calls).toContain('current-user');
        expect(requests).toEqual([{ mediaSourceId: 'item-1', audioStreamIndex: 2, subtitleStreamIndex: -1 }]);
    });
});
