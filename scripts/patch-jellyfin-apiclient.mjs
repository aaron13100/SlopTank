// SlopTank modification notice: added or changed by SlopTank on 2026-08-01, 2026-09-09, 2026-11-29.
/**
 * Apply SlopTank's authorization and request timeout patches to the archived
 * jellyfin-apiclient package after dependency installation.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const LEGACY_TOKEN = '?api_key=';
const CANONICAL_TOKEN = '?ApiKey=';
// Exact snippets from the pinned release. Keep the bundle replacements the
// same width so all subsequent source-map columns stay valid.
const LEGACY_TIMEOUT = 'function T(e,t,r){return new Promise((function(n,i){var o=setTimeout(i,r);(t=t||{}).credentials="same-origin",fetch(e,t).then((function(e){clearTimeout(o),n(e)})).catch((function(e){clearTimeout(o),i(e)}))}))}';
const ABORTING_TIMEOUT = 'function T(e,t,r){var a=new AbortController,o=setTimeout(function(){a.abort()},r);t.signal=a.signal;return fetch(e,t).finally(function(){clearTimeout(o)})}';
const LEGACY_CONNECTION_TIMEOUT = 'r=e.url,n=o,i=e.timeout,console.log("fetchWithTimeout: timeoutMs: ".concat(i,", url: ").concat(r)),new Promise((function(e,t){var o=setTimeout(t,i);(n=n||{}).credentials="same-origin",fetch(r,n).then((function(t){clearTimeout(o),console.log("fetchWithTimeout: succeeded connecting to url: ".concat(r)),e(t)}),(function(e){clearTimeout(o),console.log("fetchWithTimeout: timed out connecting to url: ".concat(r)),t()}))})))';
const ABORTING_CONNECTION_TIMEOUT = 'T(e.url,o,e.timeout))';
const MAPPED_TIMEOUT = `function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal })
        .finally(() => clearTimeout(timeout));
}`;
const DEFAULT_ARTIFACTS = [
    fileURLToPath(new URL('../node_modules/jellyfin-apiclient/dist/jellyfin-apiclient.js', import.meta.url)),
    fileURLToPath(new URL('../node_modules/jellyfin-apiclient/dist/jellyfin-apiclient.js.map', import.meta.url))
];

class DependencyPatchError extends Error {
    /**
     * Describe a dependency patch failure with an actionable code and hint.
     *
     * @param {object} options - Structured failure context.
     * @param {unknown} [options.cause] - Underlying filesystem error, when present.
     * @param {string} options.code - Stable failure code for diagnostics.
     * @param {string} options.hint - Action that should resolve the failure.
     * @param {string} options.message - Specific failure detail.
     */
    constructor({ cause, code, hint, message }) {
        super(message, { cause });
        this.name = 'DependencyPatchError';
        this.code = code;
        this.hint = hint;
    }
}

/**
 * Count non-overlapping occurrences of a literal string.
 *
 * @param {string} source - Text to inspect.
 * @param {string} token - Literal token to count.
 * @returns {number} Number of occurrences.
 */
function countOccurrences(source, token) {
    return source.split(token).length - 1;
}

function replaceBundleTimeout(path, source, legacy, replacement) {
    const patched = replacement.padEnd(legacy.length);
    if (countOccurrences(source, legacy) === 1 && !source.includes(patched)) {
        return source.replace(legacy, patched);
    }
    if (countOccurrences(source, patched) === 1 && !source.includes(legacy)) {
        return source;
    }
    throw new DependencyPatchError({
        code: 'DEPENDENCY_TIMEOUT_SHAPE_MISMATCH',
        hint: 'Verify the jellyfin-apiclient pin and both pinned timeout snippets.',
        message: `Unexpected timeout implementation in ${path}.`
    });
}

function patchMappedTimeouts(path, source) {
    const map = JSON.parse(source);
    for (const file of ['apiClient.js', 'connectionManager.js']) {
        const index = map.sources.findIndex(name => name.endsWith('/' + file));
        const original = map.sourcesContent[index];
        const pattern = /function fetchWithTimeout\(url, options, timeoutMs\) \{[\s\S]*?\n\}/;
        if (!pattern.test(original)) {
            throw new DependencyPatchError({
                code: 'DEPENDENCY_TIMEOUT_MAP_SHAPE_MISMATCH',
                hint: 'Verify the timeout source in the pinned jellyfin-apiclient source map.',
                message: `Missing ${file} timeout implementation in ${path}.`
            });
        }
        map.sourcesContent[index] = original.replace(pattern, matched => {
            const addedLines = countOccurrences(matched, '\n') - countOccurrences(MAPPED_TIMEOUT, '\n');
            return MAPPED_TIMEOUT + '\n'.repeat(addedLines);
        });
    }
    return JSON.stringify(map);
}

/**
 * Validate and prepare one dependency artifact without writing it.
 *
 * @param {string} path - Artifact path used in diagnostic messages.
 * @param {string} source - Installed artifact contents.
 * @param {boolean} isSourceMap - Whether this is the source map instead of the bundle.
 * @returns {{ changed: boolean, path: string, source: string }} Prepared artifact.
 */
function prepareArtifact(path, source, isSourceMap) {
    const legacyCount = countOccurrences(source, LEGACY_TOKEN);
    const canonicalCount = countOccurrences(source, CANONICAL_TOKEN);
    if (legacyCount + canonicalCount !== 1) {
        throw new DependencyPatchError({
            code: 'DEPENDENCY_PATCH_SHAPE_MISMATCH',
            hint: 'Verify jellyfin-apiclient is still pinned to 1.11.0, then update this patch for the new artifact shape.',
            message: `Expected exactly one legacy or canonical WebSocket token in ${path}; found ${legacyCount} legacy and ${canonicalCount} canonical tokens.`
        });
    }

    const authorization = source.replace(LEGACY_TOKEN, CANONICAL_TOKEN);
    const updated = isSourceMap ?
        patchMappedTimeouts(path, authorization) :
        replaceBundleTimeout(path,
            replaceBundleTimeout(path, authorization, LEGACY_TIMEOUT, ABORTING_TIMEOUT),
            LEGACY_CONNECTION_TIMEOUT, ABORTING_CONNECTION_TIMEOUT);
    return { changed: updated !== source, path, source: updated };
}

/**
 * Patch all artifacts only after every input has been read and validated.
 *
 * @param {string[]} paths - Bundle and source-map paths to patch.
 * @returns {Promise<number>} Number of artifacts changed.
 */
async function patchArtifacts(paths) {
    let sources;
    try {
        sources = await Promise.all(paths.map(path => readFile(path, 'utf8')));
    } catch (cause) {
        throw new DependencyPatchError({
            cause,
            code: 'DEPENDENCY_ARTIFACT_UNREADABLE',
            hint: 'Run npm install with Node 24+ and confirm jellyfin-apiclient@1.11.0 is present.',
            message: `Could not read dependency artifact: ${cause instanceof Error ? cause.message : String(cause)}`
        });
    }

    const prepared = paths.map((path, index) => prepareArtifact(path, sources[index], index === 1));
    const changed = prepared.filter(artifact => artifact.changed);
    await Promise.all(changed.map(artifact => writeFile(artifact.path, artifact.source)));
    return changed.length;
}

const artifactPaths = process.argv.slice(2);
const paths = artifactPaths.length > 0 ? artifactPaths : DEFAULT_ARTIFACTS;

if (paths.length !== 2) {
    console.error('DependencyPatchError [DEPENDENCY_ARTIFACT_COUNT]: expected exactly two artifact paths (bundle and source map). Hint: omit arguments for the installed dependency, or pass both fixture paths.');
    process.exitCode = 1;
} else {
    try {
        const changedCount = await patchArtifacts(paths);
        console.log(`jellyfin-apiclient authorization and timeout patches ready (${changedCount} artifact${changedCount === 1 ? '' : 's'} changed).`);
    } catch (error) {
        if (error instanceof DependencyPatchError) {
            console.error(`${error.name} [${error.code}]: ${error.message} Hint: ${error.hint}`);
        } else {
            console.error(`DependencyPatchError [UNEXPECTED_FAILURE]: ${error instanceof Error ? error.message : String(error)}. Hint: inspect the installed jellyfin-apiclient artifacts before retrying.`);
        }
        process.exitCode = 1;
    }
}
