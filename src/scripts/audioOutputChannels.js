// SlopTank modification notice: added or changed by SlopTank on 2026-12-05.
/**
 * Answers how many channels the audio output can play, once per page load.
 * The device profile sends the answer with every PlaybackInfo request, so the
 * first Play of a page needs it; asking is the expensive part (creating the
 * AudioContext that knows the answer cost 0.5 to 0.9 s on a loaded host,
 * measured 2026-12-05), which is why the item details page asks at idle,
 * before the Play click, and the click finds the cached answer.
 * @module audioOutputChannels
 */

let maxChannelCount = null;

/**
 * Reads the audio output's maximum channel count, creating the one
 * AudioContext that answers it the first time and caching the answer for the
 * page's lifetime (a failed first attempt caches -1, as it always has).
 * @returns {number} Maximum channel count, or -1 when the browser cannot say.
 */
export function getSpeakerCount() {
    if (maxChannelCount != null) {
        return maxChannelCount;
    }

    maxChannelCount = -1;

    const AudioContext = window.AudioContext || window.webkitAudioContext || false; /* eslint-disable-line compat/compat */

    if (AudioContext) {
        const audioCtx = new AudioContext();

        maxChannelCount = audioCtx.destination.maxChannelCount;
    }

    return maxChannelCount;
}
