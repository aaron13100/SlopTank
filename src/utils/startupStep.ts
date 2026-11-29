// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** Put a name and deadline on an asynchronous startup operation. */

export class StartupError extends Error {
    constructor(readonly step: string, readonly cause: unknown) {
        super(`${step} failed`);
        Object.setPrototypeOf(this, StartupError.prototype);
        this.name = 'StartupError';
    }
}

/** Reject with the step name and underlying cause if an operation fails to settle in time. */
export async function runStartupStep<T>(step: string, operation: () => T | Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject({ code: 'TIMEOUT', message: `TIMEOUT after ${timeoutMs} ms` }), timeoutMs);
        });
        return await Promise.race([Promise.resolve().then(operation), deadline]);
    } catch (cause) {
        throw new StartupError(step, cause);
    } finally {
        clearTimeout(timer);
    }
}
