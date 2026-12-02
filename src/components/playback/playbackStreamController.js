// SlopTank modification notice: added or changed by SlopTank on 2026-09-24, 2026-11-03, 2026-11-05, 2026-11-15, 2026-11-29, 2026-12-02.
/**
 * Owns the stream a player is fed: bitrate caps (automatic or user-set),
 * seeking, and re-requesting a stream mid-playback when the
 * bitrate, audio/subtitle track, or position changes in a way the player
 * cannot handle natively.
 *
 * Uses context.manager (the PlaybackManager instance, for _currentPlayer and
 * the other public members other modules assign onto it),
 * context.state.getPlayerData / getCurrentTicks, context.session
 * (getDefaultPlayOptions, cancelPlayback), context.mediaSource
 * (fetchPlaybackInfo, validatePlaybackInfoResult), context.streamInfo
 * (createStreamInfo), context.reporting.sendProgressUpdate,
 * context.lifecycle.onPlaybackError, context.serverConnections,
 * context.showPlaybackError.
 *
 * Created by the PlaybackManager facade (playbackmanager.js), which builds
 * the shared context object and passes it to every collaborator factory.
 */

import appSettings from '../../scripts/settings/appSettings';
import { MediaError } from 'types/mediaError';
import { getMediaError } from 'utils/mediaError';
import { enableLocalPlaylistManagement } from './playerRegistry';
import { PlaybackManagerError, PlaybackManagerErrorCode } from './playbackManagerError';

/**
 * Creates the playback stream controller module.
 * @param {object} context The shared PlaybackContext built by
 *   playbackmanager.js.
 * @returns {object} getMaxStreamingBitrate, enableAutomaticBitrateDetection,
 *   setMaxStreamingBitrate, seek, seekRelative (public members);
 *   getSavedMaxStreamingBitrate, canPlayerSeek, changeStream
 *   (internal members used by sibling modules through context.streams).
 */
export function createPlaybackStreamController(context) {
    const { manager } = context;

    function clearPendingStreamChange(playerData, streamChangeId) {
        if (playerData.streamChangeId === streamChangeId) {
            playerData.isChangingStream = false;
            playerData.pendingSeekTicks = null;
        }
    }

    function changeStreamToUrl(apiClient, player, playSessionId, streamInfo, streamChangeId) {
        const playerData = context.state.getPlayerData(player);

        playerData.isChangingStream = true;

        if (playerData.streamInfo && playSessionId) {
            return apiClient.stopActiveEncodings(playSessionId).then(function () {
                if (playerData.streamChangeId !== streamChangeId) {
                    return;
                }

                // Stop the first transcoding afterwards because the player may still send requests to the original url
                const afterSetSrc = function () {
                    apiClient.stopActiveEncodings(playSessionId);
                };
                return setSrcIntoPlayer(apiClient, player, streamInfo, streamChangeId).then(afterSetSrc, afterSetSrc);
            });
        } else {
            return setSrcIntoPlayer(apiClient, player, streamInfo, streamChangeId);
        }
    }

    function setSrcIntoPlayer(apiClient, player, streamInfo, streamChangeId) {
        const playerData = context.state.getPlayerData(player);

        playerData.streamInfo = streamInfo;

        return player.play(streamInfo).then(function () {
            if (playerData.streamChangeId !== streamChangeId) {
                return;
            }

            clearPendingStreamChange(playerData, streamChangeId);
            streamInfo.started = true;
            streamInfo.ended = false;

            context.reporting.sendProgressUpdate(player, 'timeupdate');
        }, function (e) {
            if (playerData.streamChangeId !== streamChangeId) {
                return;
            }

            clearPendingStreamChange(playerData, streamChangeId);

            context.lifecycle.onPlaybackError.call(player, e, {
                type: getMediaError(e),
                streamInfo
            });
        });
    }

    function getSavedMaxStreamingBitrate(apiClient, mediaType) {
        if (!apiClient) {
            // This should hopefully never happen
            apiClient = context.serverConnections.currentApiClient();
        }

        const endpointInfo = apiClient.getSavedEndpointInfo() || {};

        return appSettings.maxStreamingBitrate(endpointInfo.IsInNetwork, mediaType);
    }

    // Returns true if the player can seek using native client-side seeking functions
    function canPlayerSeek(player) {
        if (!player) {
            throw new PlaybackManagerError(PlaybackManagerErrorCode.MissingPlayer, 'player cannot be null');
        }

        const playerData = context.state.getPlayerData(player);

        const currentSrc = (playerData.streamInfo.url || '').toLowerCase();

        if (currentSrc.indexOf('.m3u8') !== -1) {
            return true;
        }

        if (player.seekable) {
            return player.seekable();
        }

        const isPlayMethodTranscode = manager.playMethod(player) === 'Transcode';

        if (isPlayMethodTranscode) {
            return false;
        }

        return player.duration();
    }

    function changeStream(player, ticks, params) {
        if (canPlayerSeek(player) && params == null) {
            const streamInfo = context.state.getPlayerData(player).streamInfo;
            const beforeHlsStart = manager.playMethod(player) === 'Transcode'
                && (streamInfo.url || '').toLowerCase().indexOf('.m3u8') !== -1
                && ticks < (streamInfo.playerStartPositionTicks || 0) + (streamInfo.transcodingOffsetTicks || 0);
            if (!beforeHlsStart) {
                const offset = streamInfo?.transcodingOffsetTicks || 0;
                player.currentTime(Math.max(0, Math.floor((ticks - offset) / 10000)));
                return;
            }
        }

        params = params || {};
        const playerData = context.state.getPlayerData(player);
        const streamChangeId = (playerData.streamChangeId || 0) + 1;
        playerData.streamChangeId = streamChangeId;
        playerData.pendingSeekTicks = ticks;
        playerData.isChangingStream = true;

        const liveStreamId = playerData.streamInfo.liveStreamId;
        const lastMediaInfoQuery = playerData.streamInfo.lastMediaInfoQuery;

        const playSessionId = manager.playSessionId(player);

        const currentItem = manager.currentItem(player);

        return player.getDeviceProfile(currentItem, {
            isRetry: params.EnableDirectPlay === false
        }).then(function (deviceProfile) {
            const audioStreamIndex = params.AudioStreamIndex == null ? context.state.getPlayerData(player).audioStreamIndex : params.AudioStreamIndex;
            const subtitleStreamIndex = params.SubtitleStreamIndex == null ? context.state.getPlayerData(player).subtitleStreamIndex : params.SubtitleStreamIndex;
            const secondarySubtitleStreamIndex = params.SecondarySubtitleStreamIndex == null ? context.state.getPlayerData(player).secondarySubtitleStreamIndex : params.SecondarySubtitleStreamIndex;

            let currentMediaSource = manager.currentMediaSource(player);
            const apiClient = context.serverConnections.getApiClient(currentItem.ServerId);

            if (ticks) {
                ticks = parseInt(ticks, 10);
            }

            const maxBitrate = params.MaxStreamingBitrate || manager.getMaxStreamingBitrate(player);

            const currentPlayOptions = currentItem.playOptions || context.session.getDefaultPlayOptions();

            const options = {
                maxBitrate,
                startPosition: ticks,
                isPlayback: true,
                audioStreamIndex,
                subtitleStreamIndex,
                enableDirectPlay: params.EnableDirectPlay,
                enableDirectStream: params.EnableDirectStream,
                allowVideoStreamCopy: params.AllowVideoStreamCopy,
                allowAudioStreamCopy: params.AllowAudioStreamCopy
            };

            return context.mediaSource.fetchPlaybackInfo(player, apiClient, currentItem, deviceProfile, currentMediaSource.Id, liveStreamId, options).then(function (result) {
                if (playerData.streamChangeId !== streamChangeId) {
                    return;
                }

                if (context.mediaSource.validatePlaybackInfoResult(result)) {
                    currentMediaSource = result.MediaSources[0];

                    const streamInfo = context.streamInfo.createStreamInfo(apiClient, currentItem.MediaType, currentItem, currentMediaSource, ticks, player);
                    streamInfo.fullscreen = currentPlayOptions.fullscreen;
                    streamInfo.alreadyOnVideoOsd = currentPlayOptions.alreadyOnVideoOsd;
                    streamInfo.lastMediaInfoQuery = lastMediaInfoQuery;
                    streamInfo.resetSubtitleOffset = false;
                    // Keep the fallback bound even if this server omits TranscodeReasons.
                    streamInfo.playbackFallbackAttempted = playerData.streamInfo?.playbackFallbackAttempted
                        && (params.EnableDirectPlay === false || streamInfo.playSessionId === playSessionId);

                    if (!streamInfo.url) {
                        clearPendingStreamChange(playerData, streamChangeId);
                        context.session.cancelPlayback();
                        context.showPlaybackError(`PlaybackError.${MediaError.NO_MEDIA_ERROR}`);
                        return;
                    }

                    context.state.getPlayerData(player).subtitleStreamIndex = subtitleStreamIndex;
                    context.state.getPlayerData(player).secondarySubtitleStreamIndex = secondarySubtitleStreamIndex;
                    context.state.getPlayerData(player).audioStreamIndex = audioStreamIndex;
                    context.state.getPlayerData(player).maxStreamingBitrate = maxBitrate;

                    return changeStreamToUrl(apiClient, player, playSessionId, streamInfo, streamChangeId);
                }

                clearPendingStreamChange(playerData, streamChangeId);
            });
        }).catch(function (error) {
            clearPendingStreamChange(playerData, streamChangeId);
            console.error('[playbackmanager] failed to change stream:', error);
        });
    }

    const getMaxStreamingBitrate = function (player) {
        player = player || manager._currentPlayer;
        if (player?.getMaxStreamingBitrate) {
            return player.getMaxStreamingBitrate();
        }

        const playerData = context.state.getPlayerData(player);

        if (playerData.maxStreamingBitrate) {
            return playerData.maxStreamingBitrate;
        }

        const mediaType = playerData.streamInfo ? playerData.streamInfo.mediaType : null;
        const currentItem = manager.currentItem(player);

        const apiClient = currentItem ? context.serverConnections.getApiClient(currentItem.ServerId) : context.serverConnections.currentApiClient();
        return getSavedMaxStreamingBitrate(apiClient, mediaType);
    };

    const enableAutomaticBitrateDetection = function (player) {
        player = player || manager._currentPlayer;
        if (player?.enableAutomaticBitrateDetection) {
            return player.enableAutomaticBitrateDetection();
        }

        const playerData = context.state.getPlayerData(player);
        const mediaType = playerData.streamInfo ? playerData.streamInfo.mediaType : null;
        const currentItem = manager.currentItem(player);

        const apiClient = currentItem ? context.serverConnections.getApiClient(currentItem.ServerId) : context.serverConnections.currentApiClient();
        const endpointInfo = apiClient.getSavedEndpointInfo() || {};

        return appSettings.enableAutomaticBitrateDetection(endpointInfo.IsInNetwork, mediaType);
    };

    const setMaxStreamingBitrate = function (options, player) {
        player = player || manager._currentPlayer;
        if (player?.setMaxStreamingBitrate) {
            return player.setMaxStreamingBitrate(options);
        }

        const apiClient = context.serverConnections.getApiClient(manager.currentItem(player).ServerId);

        // Return the whole chain (endpoint lookup, settings
        // write, stream change) so callers such as the quality menu resolve
        // only once the new stream is actually playing.
        return apiClient.getEndpointInfo().then(function (endpointInfo) {
            const playerData = context.state.getPlayerData(player);
            const mediaType = playerData.streamInfo ? playerData.streamInfo.mediaType : null;

            appSettings.enableAutomaticBitrateDetection(endpointInfo.IsInNetwork, mediaType, options.enableAutomaticBitrateDetection);
            if (!options.enableAutomaticBitrateDetection) {
                appSettings.maxStreamingBitrate(endpointInfo.IsInNetwork, mediaType, options.maxBitrate);
            }

            return changeStream(player, context.state.getCurrentTicks(player), {
                MaxStreamingBitrate: appSettings.maxStreamingBitrate(endpointInfo.IsInNetwork, mediaType)
            });
        });
    };

    const seek = function (ticks, player) {
        ticks = Math.max(0, ticks);

        player = player || manager._currentPlayer;
        if (player && !enableLocalPlaylistManagement(player)) {
            return player.seek(ticks);
        }

        return changeStream(player, ticks);
    };

    const seekRelative = function (offsetTicks, player) {
        player = player || manager._currentPlayer;
        if (player && !enableLocalPlaylistManagement(player) && player.seekRelative) {
            return player.seekRelative(offsetTicks);
        }

        const ticks = context.state.getCurrentTicks(player) + offsetTicks;
        return manager.seek(ticks, player);
    };

    return {
        getSavedMaxStreamingBitrate,
        canPlayerSeek,
        changeStream,
        getMaxStreamingBitrate,
        enableAutomaticBitrateDetection,
        setMaxStreamingBitrate,
        seek,
        seekRelative
    };
}
