// SlopTank modification notice: added or changed by SlopTank on 2026-12-10.
/**
 * The time subtitle cues are written against, and when to look at it again.
 *
 * A video element's clock is not always the media's. A progressive transcode
 * starts its clock at the resume position, and hls.js moves the first
 * fragmented-MP4 segment it appends onto that segment's nominal playlist
 * start, although a copied-video segment begins at a keyframe (or the audio
 * packet before it). Custom cues are also re-checked on every decoded frame,
 * because timeupdate alone is up to 250 ms late.
 */
export class SubtitleClock {
    #host;
    #hlsAnchor = 0;
    /** @type {number | undefined} */
    #frameCallbackId;

    /**
     * @param {Object} host - The player that renders the cues.
     * @param {() => number | undefined} host.transcodingOffsetTicks - Where the stream's own clock starts.
     * @param {() => void} host.onShift - The offset moved; re-time what is rendering.
     * @param {(video: HTMLVideoElement) => boolean} host.wantsFrames - Whether cues are showing on this element.
     * @param {(elementTime: number) => void} host.onFrame - A frame was decoded at this element time.
     */
    constructor(host) {
        this.#host = host;
    }

    /** @returns {number} Seconds to add to the element's clock to get media time. */
    get offset() {
        return (this.#host.transcodingOffsetTicks() || 0) / 10000000 + this.#hlsAnchor;
    }

    /** Another source is about to load. */
    reset() {
        this.#hlsAnchor = 0;
    }

    /**
     * Take the media time hls.js placed at the element's time zero.
     * @param {Object} hls - The instance about to load the stream.
     * @param {() => boolean} isCurrent - False once the instance has been replaced.
     * @returns {void}
     */
    follow(hls, isCurrent) {
        hls.on(Hls.Events.INIT_PTS_FOUND, (_event, data) => {
            // Fragmented MP4 keeps the source's timestamps; the MPEG-TS muxer
            // adds its own base. Track -1 is hls.js finding no timestamp.
            if (isCurrent() && data.frag.initSegment && data.trackId !== -1) {
                this.#hlsAnchor = data.initPTS / data.timescale;
                this.#host.onShift();
            }
        });
    }

    /**
     * Refresh cues on decoded frames without changing the media clock.
     * @param {HTMLVideoElement | null | undefined} video - The playing element.
     * @returns {void}
     */
    startFrames(video) {
        if (!video || video.paused || this.#frameCallbackId != null
            || typeof video.requestVideoFrameCallback !== 'function'
            || !this.#host.wantsFrames(video)) {
            return;
        }

        const callbackId = video.requestVideoFrameCallback(() => {
            if (this.#frameCallbackId !== callbackId) {
                return;
            }

            this.#frameCallbackId = undefined;
            if (video.paused || !this.#host.wantsFrames(video)) {
                return;
            }

            this.#host.onFrame(video.currentTime);
            this.startFrames(video);
        });
        this.#frameCallbackId = callbackId;
    }

    /**
     * Stop the custom-cue callback independently of the startup callback.
     * @param {HTMLVideoElement | null | undefined} video - The element it was requested on.
     * @returns {void}
     */
    stopFrames(video) {
        if (this.#frameCallbackId != null) {
            video?.cancelVideoFrameCallback?.(this.#frameCallbackId);
            this.#frameCallbackId = undefined;
        }
    }
}
