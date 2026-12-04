// SlopTank modification notice: added or changed by SlopTank on 2026-08-01, 2026-09-09, 2026-11-29, 2026-12-04.
/**
 * CLI contract tests for the jellyfin-apiclient compatibility patch.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const SCRIPT_PATH = fileURLToPath(new URL('./patch-jellyfin-apiclient.mjs', import.meta.url));
const INSTALLED_BUNDLE = new URL('../node_modules/jellyfin-apiclient/dist/jellyfin-apiclient.js', import.meta.url);
const INSTALLED_SOURCE_MAP = new URL('../node_modules/jellyfin-apiclient/dist/jellyfin-apiclient.js.map', import.meta.url);
const fixtureDirectories = new Set();

test.afterEach(async () => {
    await Promise.all(Array.from(fixtureDirectories, directory => (
        rm(directory, { force: true, recursive: true })
    )));
    fixtureDirectories.clear();
});

async function createFixture() {
    const directory = await mkdtemp(join(tmpdir(), 'sloptank-jellyfin-apiclient-'));
    fixtureDirectories.add(directory);
    const bundlePath = join(directory, 'jellyfin-apiclient.js');
    const sourceMapPath = join(directory, 'jellyfin-apiclient.js.map');
    const [bundle, sourceMap] = await Promise.all([
        readFile(INSTALLED_BUNDLE, 'utf8'),
        readFile(INSTALLED_SOURCE_MAP, 'utf8')
    ]);
    const originalBundle = bundle.replace('?ApiKey=', '?api_key=');
    await writeFile(bundlePath, originalBundle);
    await writeFile(sourceMapPath, sourceMap.replace('?ApiKey=', '?api_key='));
    return { bundlePath, sourceMapPath, originalBundle };
}

function runPatch(bundlePath, sourceMapPath) {
    return spawnSync(process.execPath, [ SCRIPT_PATH, bundlePath, sourceMapPath ], {
        encoding: 'utf8'
    });
}

test('patches the installed bundle and source map and remains idempotent', async () => {
    const fixture = await createFixture();

    const firstRun = runPatch(fixture.bundlePath, fixture.sourceMapPath);
    assert.equal(firstRun.status, 0, firstRun.stderr);
    const patchedBundle = await readFile(fixture.bundlePath, 'utf8');
    const patchedMap = await readFile(fixture.sourceMapPath, 'utf8');
    assert.match(patchedBundle, /\?ApiKey=/);
    assert.match(patchedMap, /\?ApiKey=/);

    const secondRun = runPatch(fixture.bundlePath, fixture.sourceMapPath);
    assert.equal(secondRun.status, 0, secondRun.stderr);
    assert.equal(await readFile(fixture.bundlePath, 'utf8'), patchedBundle);
    assert.equal(await readFile(fixture.sourceMapPath, 'utf8'), patchedMap);
});

test('every bundling npm script applies the patch before webpack runs', async () => {
    // postinstall only patches at install time, so a later change to this
    // patch never reached an existing node_modules: the release build clone
    // links the shared tree's node_modules and shipped without the timeout
    // patch until it was applied by hand (c337, 2026-12-03).
    const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const bundling = Object.entries(packageJson.scripts).filter(([, command]) => /\bwebpack\b/.test(command));
    assert.ok(bundling.length > 0, 'no npm script invokes webpack');
    for (const [name, command] of bundling) {
        assert.ok(
            command.startsWith('node scripts/patch-jellyfin-apiclient.mjs && '),
            `npm script ${name} bundles without first applying the jellyfin-apiclient patch: ${command}`
        );
    }
});

test('fails before writing when a dependency artifact is missing', async () => {
    const fixture = await createFixture();
    const missingSourceMap = `${fixture.sourceMapPath}.missing`;

    const result = runPatch(fixture.bundlePath, missingSourceMap);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /could not read dependency artifact/i);
    assert.equal(await readFile(fixture.bundlePath, 'utf8'), fixture.originalBundle);
});

test('fails without partial writes when an artifact has an ambiguous patch shape', async () => {
    const fixture = await createFixture();
    const ambiguousBundle = `${fixture.originalBundle}\n${fixture.originalBundle}`;
    await writeFile(fixture.bundlePath, ambiguousBundle);

    const result = runPatch(fixture.bundlePath, fixture.sourceMapPath);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /expected exactly one legacy or canonical websocket token/i);
    assert.equal(await readFile(fixture.bundlePath, 'utf8'), ambiguousBundle);
    assert.match(await readFile(fixture.sourceMapPath, 'utf8'), /\?api_key=/);
});
