// SlopTank modification notice: added or changed by SlopTank on 2026-09-08, 2026-09-09, 2026-11-29.
import { claimAutomaticStartupRetry, showStartupFailure } from './startupFailure';
import { StartupError } from './startupStep';

type DynamicModuleLoader<T> = () => Promise<T>;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface DynamicImportCause {
    request?: unknown
}

function describeCause(cause: unknown): string {
    if (cause instanceof Error) {
        return `${cause.name}: ${cause.message}`;
    }

    return String(cause);
}

function requestFromCause(cause: unknown): string | undefined {
    if (cause === null || typeof cause !== 'object') {
        return undefined;
    }

    const request = (cause as DynamicImportCause).request;
    return typeof request === 'string' && request.length > 0 ? request : undefined;
}

export class DynamicImportError extends Error {
    readonly cause: unknown;
    readonly moduleSpecifier: string;
    readonly request?: string;

    constructor(moduleSpecifier: string, cause: unknown) {
        const causeDescription = describeCause(cause);
        const request = requestFromCause(cause);
        const requestDescription = request && !causeDescription.includes(request) ?
            ` (${request})` :
            '';

        super(`Failed to load ${moduleSpecifier}: ${causeDescription}${requestDescription}`);
        this.name = 'DynamicImportError';
        this.cause = cause;
        this.moduleSpecifier = moduleSpecifier;
        this.request = request;

        // Required for Error subclasses after transpilation for legacy browsers.
        Object.setPrototypeOf(this, DynamicImportError.prototype);
    }
}

/** Match webpack JS and CSS chunk loads and native lazy-import network failures. */
function isChunkLoadFailure(cause: unknown): boolean {
    if (!(cause instanceof Error)) return false;
    return cause.name === 'ChunkLoadError' ||
        (cause as Error & { code?: string }).code === 'CSS_CHUNK_LOAD_FAILED' ||
        /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(cause.message);
}

/** Load a module, giving a missing chunk one retry and its build one reload. */
export async function loadDynamicModule<T>(
    loader: DynamicModuleLoader<T>,
    moduleSpecifier: string
): Promise<T> {
    try {
        return await loader();
    } catch (cause) {
        if (cause instanceof DynamicImportError) throw cause;
        if (!isChunkLoadFailure(cause)) throw new DynamicImportError(moduleSpecifier, cause);
    }

    await wait(1000);
    try {
        return await loader();
    } catch (cause) {
        const error = new DynamicImportError(moduleSpecifier, cause);
        if (claimAutomaticStartupRetry()) {
            window.location.reload();
            // Let navigation replace this document before delivering the rejection.
            // If navigation is canceled, the same document still gets a failure screen.
            await wait(3000);
        }
        showStartupFailure(new StartupError(moduleSpecifier, error));
        throw error;
    }
}
