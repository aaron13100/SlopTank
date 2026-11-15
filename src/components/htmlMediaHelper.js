// SlopTank modification notice: added or changed by SlopTank on 2026-07-23, 2026-07-24, 2026-08-01, 2026-09-09, 2026-09-24, 2026-09-27, 2026-10-07, 2026-10-08, 2026-11-15.
import appSettings from '../scripts/settings/appSettings' ;
import browser from '../scripts/browser';
import Events from '../utils/events.ts';
import { MediaError } from 'types/mediaError';

export function getSavedVolume() {
    return appSettings.get('volume') || 1;
}

export function saveVolume(value) {
    if (value) {
        appSettings.set('volume', value);
    }
}

export function getCrossOriginValue(mediaSource) {
    if (mediaSource.IsRemote) {
        return null;
    }

    return 'anonymous';
}

function canPlayNativeHls() {
    const media = document.createElement('video');

    return !!(media.canPlayType('application/x-mpegURL').replace(/no/, '')
            || media.canPlayType('application/vnd.apple.mpegURL').replace(/no/, ''));
}

export function enableHlsJsPlayerForCodecs(mediaSource, mediaType) {
    // Workaround for VP9 HLS support on desktop Safari
    // Force using HLS.js because desktop Safari's native HLS player does not play VP9 over HLS
    // browser.osx will return true on iPad, cannot use
    if (!browser.iOS && browser.safari && mediaSource.MediaStreams.some(x => x.Codec === 'vp9')) {
        return true;
    }
    return enableHlsJsPlayer(mediaSource.RunTimeTicks, mediaType);
}

export function enableHlsJsPlayer(runTimeTicks, mediaType) {
    if (window.MediaSource == null) {
        return false;
    }

    // hls.js is only in beta. needs more testing.
    if (browser.iOS) {
        return false;
    }

    // The native players on these devices support seeking live streams, no need to use hls.js here
    if (browser.tizen || browser.web0s) {
        return false;
    }

    if (canPlayNativeHls()) {
        // Android Webview's native HLS has performance and compatiblity issues
        if (browser.android && (mediaType === 'Audio' || mediaType === 'Video')) {
            return true;
        }

        // Chromium 141+ brings native HLS support that does not support switching HDR/SDR playlists.
        // Always use hls.js to avoid falling back to transcoding from remuxing and client side tone-mapping.
        if (browser.chrome || browser.edgeChromium || browser.opera) {
            return true;
        }

        // simple playback should use the native support
        if (runTimeTicks) {
            return false;
        }
    }

    return true;
}

let recoverDecodingErrorDate;
let recoverSwapAudioCodecDate;
export function handleHlsJsMediaError(instance, reject) {
    const hlsPlayer = instance._hlsPlayer;

    if (!hlsPlayer) {
        return;
    }

    let now = Date.now();

    if (window.performance?.now) {
        now = performance.now();
    }

    if (!recoverDecodingErrorDate || (now - recoverDecodingErrorDate) > 3000) {
        recoverDecodingErrorDate = now;
        console.debug('try to recover media Error ...');
        hlsPlayer.recoverMediaError();
    } else if (!recoverSwapAudioCodecDate || (now - recoverSwapAudioCodecDate) > 3000) {
        recoverSwapAudioCodecDate = now;
        console.debug('try to swap Audio Codec and recover media Error ...');
        hlsPlayer.swapAudioCodec();
        hlsPlayer.recoverMediaError();
    } else {
        console.error('cannot recover, last media error recovery failed ...');

        if (reject) {
            reject(MediaError.FATAL_HLS_ERROR);
        } else {
            onErrorInternal(instance, MediaError.FATAL_HLS_ERROR);
        }
    }
}

export function onErrorInternal(instance, type) {
    // Needed for video
    if (instance.destroyCustomTrack) {
        instance.destroyCustomTrack(instance._mediaElement);
    }

    Events.trigger(instance, 'error', [{ type }]);
}

export function isValidDuration(duration) {
    return duration
            && !isNaN(duration)
            && duration !== Number.POSITIVE_INFINITY
            && duration !== Number.NEGATIVE_INFINITY;
}

function setCurrentTimeIfNeeded(element, seconds) {
    // If it's worth skipping (1 sec or less of a difference)
    if (Math.abs((element.currentTime || 0) - seconds) >= 1) {
        element.currentTime = seconds;
    }
}

/** Bounds seekOnPlaybackStart's deferred retry loop (see its own comment). */
const MAX_DEFERRED_SEEK_ATTEMPTS = 20;

export function seekOnPlaybackStart(instance, element, ticks, onMediaReady) {
    const seconds = (ticks || 0) / 10000000;

    if (seconds) {
        // Appending #t=xxx to the query string doesn't seem to work with HLS
        // For plain video files, not all browsers support it either

        if (element.duration >= seconds) {
            // media is ready, seek immediately
            setCurrentTimeIfNeeded(element, seconds);
            if (onMediaReady) onMediaReady();
        } else {
            // update video player position when media is ready to be sought
            let attempts = 0;
            let finished = false;
            // 'timeupdate' and 'seeked' are watched in addition to the
            // metadata-arrival events below for two reasons found by
            // fault-injection testing (c273, t_260922_231151_281 followup,
            // see htmlMediaHelper.test.js):
            //  1. This function is invoked from the real call sites
            //     (htmlVideoPlayer/plugin.js's onCanPlay/onPlaying) only
            //     after 'durationchange', 'loadedmetadata' and 'loadeddata'
            //     have each already fired once for this load -- none of the
            //     three fires again. If duration genuinely is not knowable
            //     until later (e.g. a moov atom needing more of the file),
            //     nothing in the original list could ever catch it.
            //  2. A currentTime write can be silently declined by the
            //     element (a seek target outside the current seekable
            //     range) instead of throwing or queuing it; retrying on the
            //     next recurring event, rather than trusting the first
            //     write and tearing listeners down immediately, is what
            //     actually lands the seek once more data has buffered.
            // 'timeupdate' fires repeatedly once playback is under way
            // regardless of when this function was called, closing both
            // gaps; MAX_DEFERRED_SEEK_ATTEMPTS bounds the retry so a
            // genuinely unreachable target (duration wrong, position past
            // the real end of the file) cannot hang onMediaReady forever --
            // callers gate hiding the "Preparing" OSD state on it.
            const events = ['durationchange', 'loadeddata', 'play', 'loadedmetadata', 'timeupdate', 'seeked'];
            const finish = function() {
                finished = true;
                events.forEach(name => {
                    element.removeEventListener(name, onMediaChange);
                });
                if (onMediaReady) onMediaReady();
            };
            const onMediaChange = function(e) {
                if (finished || element.duration < seconds) {
                    return;
                }

                if (Math.abs((element.currentTime || 0) - seconds) < 1) {
                    // Already landed, whether from this function's own
                    // earlier attempt or otherwise -- done.
                    finish();
                    return;
                }

                attempts += 1;
                console.debug(`seeking to ${seconds} on ${e.type} event (attempt ${attempts})`);
                setCurrentTimeIfNeeded(element, seconds);

                if (Math.abs((element.currentTime || 0) - seconds) < 1) {
                    finish();
                } else if (attempts >= MAX_DEFERRED_SEEK_ATTEMPTS) {
                    console.error(`seekOnPlaybackStart: gave up seeking to ${seconds}s after ${attempts} attempts; landed at ${element.currentTime}`);
                    finish();
                }
            };
            events.forEach(name => {
                element.addEventListener(name, onMediaChange);
            });
        }
    }
}

export function applySrc(elem, src, options) {
    if (window.Windows && options.mediaSource?.IsLocal) {
        return Windows.Storage.StorageFile.getFileFromPathAsync(options.url).then(function (file) {
            const playlist = new Windows.Media.Playback.MediaPlaybackList();

            const source1 = Windows.Media.Core.MediaSource.createFromStorageFile(file);
            const startTime = (options.playerStartPositionTicks || 0) / 10000;
            playlist.items.append(new Windows.Media.Playback.MediaPlaybackItem(source1, startTime));
            elem.src = URL.createObjectURL(playlist, { oneTimeOnly: true });
            return Promise.resolve();
        });
    } else {
        elem.src = src;
    }

    return Promise.resolve();
}

export function resetSrc(elem) {
    elem.src = '';
    elem.innerHTML = '';
    elem.removeAttribute('src');
}

function onSuccessfulPlay(elem, onErrorFn) {
    elem.addEventListener('error', onErrorFn);
}

export function playWithPromise(elem, onErrorFn) {
    try {
        return elem.play()
            .catch((e) => {
                const errorName = (e.name || '').toLowerCase();
                // safari uses aborterror
                if (errorName === 'notallowederror'
                        || errorName === 'aborterror') {
                    // swallow this error because the user can still click the play button on the video element
                    return Promise.resolve();
                }
                return Promise.reject(e);
            })
            .then(() => {
                onSuccessfulPlay(elem, onErrorFn);
                return Promise.resolve();
            });
    } catch (err) {
        console.error('error calling video.play: ' + err);
        return Promise.reject();
    }
}

export function destroyCastPlayer(instance) {
    const player = instance._castPlayer;
    if (player) {
        try {
            player.unload();
        } catch (err) {
            console.error(err);
        }

        instance._castPlayer = null;
    }
}

export function destroyHlsPlayer(instance) {
    const player = instance._hlsPlayer;
    if (player) {
        try {
            player.destroy();
        } catch (err) {
            console.error(err);
        }

        instance._hlsPlayer = null;
    }
}

export function destroyFlvPlayer(instance) {
    const player = instance._flvPlayer;
    if (player) {
        try {
            player.unload();
            player.detachMediaElement();
            player.destroy();
        } catch (err) {
            console.error(err);
        }

        instance._flvPlayer = null;
    }
}

const MAX_FATAL_NETWORK_ERROR_RETRIES = 3;

export function bindEventsToHlsPlayer(instance, hls, elem, onErrorFn, resolve, reject) {
    // A fatal NETWORK_ERROR with no response object means hls.js already
    // exhausted its own internal retry ladder on a request that never
    // completed (e.g. a segment hung server-side), not a completed 4xx/5xx
    // or CORS response. Calling hls.startLoad() unconditionally here would
    // just repeat the same hang forever: a real fragment never buffers, so
    // the retry count below only resets on genuine progress.
    let fatalNetworkErrorRetries = 0;
    let rejectStartup = reject;

    hls.on(Hls.Events.FRAG_BUFFERED, function () {
        fatalNetworkErrorRetries = 0;
    });

    hls.on(Hls.Events.MANIFEST_PARSED, function () {
        playWithPromise(elem, onErrorFn).then(function () {
            // The startup promise is settled. Future HLS errors belong to the
            // active player and must flow through its visible error event.
            rejectStartup = null;
            resolve();
        }, function () {
            if (rejectStartup) {
                rejectStartup();
                rejectStartup = null;
            }
        });
    });

    hls.on(Hls.Events.ERROR, function (event, data) {
        console.error('HLS Error: Type: ' + data.type + ' Details: ' + (data.details || '') + ' Fatal: ' + (data.fatal || false));

        // try to recover network error
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR
                && data.response?.code && data.response.code >= 400
        ) {
            console.debug('hls.js response error code: ' + data.response.code);

            // Trigger failure differently depending on whether this is prior to start of playback, or after
            hls.destroy();

            if (rejectStartup) {
                rejectStartup(MediaError.SERVER_ERROR);
                rejectStartup = null;
            } else {
                onErrorInternal(instance, MediaError.SERVER_ERROR);
            }

            return;
        }

        if (data.fatal) {
            switch (data.type) {
                case Hls.ErrorTypes.NETWORK_ERROR:

                    if (data.response && data.response.code === 0) {
                        // This could be a CORS error related to access control response headers

                        console.debug('hls.js response error code: ' + data.response.code);

                        // Trigger failure differently depending on whether this is prior to start of playback, or after
                        hls.destroy();

                        if (rejectStartup) {
                            rejectStartup(MediaError.NETWORK_ERROR);
                            rejectStartup = null;
                        } else {
                            onErrorInternal(instance, MediaError.NETWORK_ERROR);
                        }
                    } else if (fatalNetworkErrorRetries < MAX_FATAL_NETWORK_ERROR_RETRIES) {
                        fatalNetworkErrorRetries += 1;
                        console.debug(`fatal network error encountered, try to recover (attempt ${fatalNetworkErrorRetries}/${MAX_FATAL_NETWORK_ERROR_RETRIES})`);
                        hls.startLoad();
                    } else {
                        console.error('fatal network error encountered, retry limit exceeded - giving up');

                        // Trigger failure differently depending on whether this is prior to start of playback, or after
                        hls.destroy();

                        if (rejectStartup) {
                            rejectStartup(MediaError.NETWORK_ERROR);
                            rejectStartup = null;
                        } else {
                            onErrorInternal(instance, MediaError.NETWORK_ERROR);
                        }
                    }

                    break;
                case Hls.ErrorTypes.MEDIA_ERROR:
                    console.debug('fatal media error encountered, try to recover');
                    handleHlsJsMediaError(instance, rejectStartup);
                    rejectStartup = null;
                    break;
                default:

                    console.debug('Cannot recover from hls error - destroy and trigger error');
                    // cannot recover
                    // Trigger failure differently depending on whether this is prior to start of playback, or after
                    hls.destroy();

                    if (rejectStartup) {
                        rejectStartup(MediaError.FATAL_HLS_ERROR);
                        rejectStartup = null;
                    } else {
                        onErrorInternal(instance, MediaError.FATAL_HLS_ERROR);
                    }
                    break;
            }
        }
    });
}

export function onEndedInternal(instance, elem, onErrorFn) {
    // A video player can have debounced subtitle-offset work queued while
    // tracks are initializing. Cancel it before clearing the playback options
    // that the callback consumes. Other player types do not define this API.
    instance.setSubtitleOffset?.cancel?.();
    elem.removeEventListener('error', onErrorFn);

    resetSrc(elem);

    destroyHlsPlayer(instance);
    destroyFlvPlayer(instance);
    destroyCastPlayer(instance);

    const stopInfo = {
        src: instance._currentSrc
    };

    Events.trigger(instance, 'stopped', [stopInfo]);

    instance._currentTime = null;
    instance._currentSrc = null;
    instance._currentPlayOptions = null;
}

export function getBufferedRanges(instance, elem) {
    const ranges = [];
    const seekable = elem.buffered || [];

    let offset;
    const currentPlayOptions = instance._currentPlayOptions;
    if (currentPlayOptions) {
        offset = currentPlayOptions.transcodingOffsetTicks;
    }

    offset = offset || 0;

    for (let i = 0, length = seekable.length; i < length; i++) {
        let start = seekable.start(i);
        let end = seekable.end(i);

        if (!isValidDuration(start)) {
            start = 0;
        }
        if (!isValidDuration(end)) {
            // eslint-disable-next-line sonarjs/no-dead-store
            end = 0;
            continue;
        }

        ranges.push({
            start: (start * 10000000) + offset,
            end: (end * 10000000) + offset
        });
    }

    return ranges;
}
