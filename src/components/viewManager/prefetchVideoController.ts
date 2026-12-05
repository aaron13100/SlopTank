// SlopTank modification notice: added or changed by SlopTank on 2026-09-23, 2026-11-15, 2026-12-05.
import { AppType } from 'constants/appType';
import { getSpeakerCount } from 'scripts/audioOutputChannels';

export type ImportControllerFn = (
    appType: AppType,
    controller: string,
    view: string
) => Promise<unknown>;

type Scheduler = (run: () => void) => void;

/** Used only when the browser has no requestIdleCallback (older Safari). */
const IDLE_FALLBACK_MS = 1500;

const defaultScheduler: Scheduler = (run) => {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(run);
    } else {
        setTimeout(run, IDLE_FALLBACK_MS);
    }
};

/**
 * Speculatively warms the video player controller (its JS chunk and legacy
 * view HTML) while the item details page is on screen, at idle priority so
 * it never competes with the details page's own fetches (Similar, posters,
 * UserViews). By the time the user reaches the Play button, the fetch,
 * parse and top-level module evaluation this normally pays for only after
 * the click has often already happened.
 *
 * The same idle slot also asks the browser how many channels the audio output
 * has, because the first PlaybackInfo's device profile carries that count and
 * creating the AudioContext that answers it is slow enough to show between the
 * Play click and the first frame.
 *
 * A miss costs nothing: `importController` here is the exact function real
 * navigation uses, so a warmed chunk is reused (not re-fetched) on the real
 * click, and a failed or skipped warmup just leaves the real navigation to
 * fetch and report normally, same as before this existed.
 */
export function prefetchVideoController(
    appType: AppType,
    controller: string,
    importController: ImportControllerFn,
    schedule: Scheduler = defaultScheduler
): void {
    if (controller !== 'itemDetails/index') return;

    schedule(() => {
        importController(appType, 'playback/video/index', 'playback/video/index.html')
            .catch(() => { /* warmup only; a real click retries and surfaces the failure itself */ });

        // The device profile sent with the first PlaybackInfo needs the audio output's channel
        // count, and creating the AudioContext that knows it cost 0.5 to 0.9 s on a loaded host
        // when it happened after the Play click. Asking here caches the answer for the click.
        try {
            getSpeakerCount();
        } catch (error) {
            console.warn('[prefetchVideoController] audio output channel probe failed; the device profile keeps the default channel count for this page', error);
        }
    });
}
