// SlopTank modification notice: added or changed by SlopTank on 2026-11-29, 2026-12-02.
// SlopTank addition, 2026-11-29.
/** Watches one native direct-play source and resumes it after a connection loss. */
const STALL_MS = 10000;
const POLL_MS = 2000;
const ATTEMPT_WINDOW_MS = 120000;
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const TICKS_PER_SECOND = 10000000;

/**
 * Attach recovery for the lifetime of a single video source.
 * @param {HTMLVideoElement} video The existing, mounted media element.
 * @param {object} options Recovery callbacks for the source, player UI and trace.
 * @param {() => number} options.getResumeTicks Last known position in Jellyfin ticks.
 * @param {() => void} options.reload Reloads the exact existing source.
 * @param {(cause: {mediaErrorCode?: number, stallDurationMs: number}, retry: () => void) => void} options.onGiveUp
 * @param {(stage: string, fields: object) => void} options.trace
 * @returns {{handleMediaError: (code: number) => boolean, resumeTicks: number | undefined, detach: () => void}}
 */
export function attachStallRecovery(video, { getResumeTicks, reload, onGiveUp, trace }) {
    const attemptTimes = [];
    let lastPosition = video.currentTime;
    let lastProgressAt = performance.now();
    let recovery;
    let retryTimer;

    function isPlaying() {
        return !video.paused && !video.ended && !video.seeking;
    }

    function resetProgress() {
        lastPosition = video.currentTime;
        lastProgressAt = performance.now();
    }

    function cause(current) {
        return {
            mediaErrorCode: current.mediaErrorCode,
            stallDurationMs: Math.round(performance.now() - current.stalledSince)
        };
    }

    function finish(outcome) {
        clearTimeout(retryTimer);
        window.removeEventListener('online', attemptWhenOnline);
        trace('recovery-outcome', { ...cause(recovery), outcome });
        recovery = undefined;
        resetProgress();
    }

    function retryAfterGiveUp() {
        if (recovery?.phase !== 'exhausted') return;
        trace('recovery-stall', { ...cause(recovery), outcome: 'begin' });
        recovery = { ...recovery, attempts: 0, manual: true, phase: 'backoff' };
        const now = performance.now();
        const eligibleAt = attemptTimes.length < RETRY_DELAYS_MS.length ? now : attemptTimes[0] + ATTEMPT_WINDOW_MS;
        retryTimer = setTimeout(attemptWhenOnline, Math.max(0, eligibleAt - now));
    }

    function scheduleRetry() {
        const now = performance.now();
        while (attemptTimes.length && now - attemptTimes[0] >= ATTEMPT_WINDOW_MS) {
            attemptTimes.shift();
        }
        if (recovery.attempts >= RETRY_DELAYS_MS.length || attemptTimes.length >= RETRY_DELAYS_MS.length) {
            recovery.phase = 'exhausted';
            video.pause();
            const detail = cause(recovery);
            trace('recovery-outcome', { ...detail, outcome: 'rejected' });
            onGiveUp(detail, retryAfterGiveUp);
            return;
        }
        recovery.phase = 'backoff';
        retryTimer = setTimeout(attemptWhenOnline, RETRY_DELAYS_MS[recovery.attempts]);
    }

    function failAttempt(mediaErrorCode) {
        if (mediaErrorCode) recovery.mediaErrorCode = mediaErrorCode;
        trace('recovery-attempt', { ...cause(recovery), outcome: 'rejected' });
        scheduleRetry();
    }

    function attemptWhenOnline() {
        // The native request can start delivering data during the first backoff.
        if (!recovery.attempts && !recovery.manual && !recovery.mediaErrorCode) {
            if (!isPlaying()) {
                finish('cancelled');
                return;
            }
            if (video.currentTime > recovery.ticks / TICKS_PER_SECOND) {
                finish('resolved');
                return;
            }
        }
        // Preserve the due attempt when the browser is explicitly offline.
        if (navigator.onLine === false) {
            window.addEventListener('online', attemptWhenOnline, { once: true });
            return;
        }
        const now = performance.now();
        while (attemptTimes.length && now - attemptTimes[0] >= ATTEMPT_WINDOW_MS) {
            attemptTimes.shift();
        }
        attemptTimes.push(now);
        recovery.attempts++;
        recovery.phase = 'metadata';
        recovery.deadline = now + STALL_MS;
        trace('recovery-attempt', { ...cause(recovery), outcome: 'begin' });
        try {
            reload();
        } catch (error) {
            console.warn('[stallRecovery] source reload failed', error);
            failAttempt(video.error?.code);
        }
    }

    function onLoadedMetadata() {
        if (recovery?.phase !== 'metadata') return;
        const current = recovery;
        const attemptNumber = current.attempts;
        current.phase = 'progress';
        current.target = current.ticks / TICKS_PER_SECOND;
        current.deadline = performance.now() + STALL_MS;
        try {
            video.currentTime = current.target;
            video.playbackRate = current.playbackRate;
            video.play()?.catch(error => {
                if (recovery !== current || current.phase !== 'progress' || current.attempts !== attemptNumber) return;
                console.warn('[stallRecovery] resume play failed', error);
                failAttempt(video.error?.code);
            });
        } catch (error) {
            console.warn('[stallRecovery] resume seek failed', error);
            failAttempt(video.error?.code);
        }
    }

    function startRecovery(mediaErrorCode) {
        recovery = {
            ticks: getResumeTicks(),
            playbackRate: video.playbackRate,
            stalledSince: lastProgressAt,
            mediaErrorCode,
            attempts: 0
        };
        trace('recovery-stall', { ...cause(recovery), outcome: 'begin' });
        scheduleRetry();
    }

    function handleMediaError(code) {
        if (code < 2) return false;
        if (recovery?.phase === 'metadata' || recovery?.phase === 'progress') {
            failAttempt(code);
            return true;
        }
        if (recovery?.attempts || recovery?.phase === 'exhausted') return true;
        if (code !== 2) return false;
        if (recovery) {
            recovery.mediaErrorCode = code;
        } else if (isPlaying()) {
            startRecovery(code);
        } else {
            return false;
        }
        return true;
    }

    function check() {
        const now = performance.now();
        if (recovery) {
            const { phase, attempts, mediaErrorCode, target, deadline } = recovery;
            if (phase === 'progress' && isPlaying() && video.currentTime > target) {
                finish('resolved');
            } else if (phase === 'backoff' && attempts === 0 && !mediaErrorCode && !recovery.manual
                && isPlaying() && video.currentTime > recovery.ticks / TICKS_PER_SECOND) {
                finish('resolved');
            } else if ((phase === 'metadata' || phase === 'progress') && now >= deadline) {
                failAttempt(video.error?.code);
            }
            return;
        }
        if (!isPlaying() || video.currentTime !== lastPosition) {
            resetProgress();
        } else if (now - lastProgressAt >= STALL_MS) {
            startRecovery();
        }
    }

    video.addEventListener('play', resetProgress);
    video.addEventListener('seeked', resetProgress);
    video.addEventListener('waiting', check);
    video.addEventListener('stalled', check);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    const interval = setInterval(check, POLL_MS);

    return {
        handleMediaError,
        get resumeTicks() {
            return recovery?.ticks;
        },
        detach() {
            clearInterval(interval);
            clearTimeout(retryTimer);
            window.removeEventListener('online', attemptWhenOnline);
            video.removeEventListener('play', resetProgress);
            video.removeEventListener('seeked', resetProgress);
            video.removeEventListener('waiting', check);
            video.removeEventListener('stalled', check);
            video.removeEventListener('loadedmetadata', onLoadedMetadata);
            if (recovery && recovery.phase !== 'exhausted') finish('cancelled');
            recovery = undefined;
        }
    };
}
