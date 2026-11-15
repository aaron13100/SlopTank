#!/usr/bin/env node
// SlopTank modification notice: added or changed by SlopTank on 2026-07-23, 2026-09-09, 2026-09-24, 2026-09-27, 2026-10-16, 2026-11-15.
// scripts/validate-features.mjs - Pre-commit + CI gate for feature path coverage
//
// Ported from a shared quality-gates template (validate-features.js)
// to ESM. package.json has no "type": "module" here (webpack/babel own the
// app bundle), so this file uses the .mjs extension to opt into ESM per-file,
// the same convention scripts/developerToolchain.test.mjs already uses in
// this repo, rather than flipping the whole package to "type": "module".
//
// Deviation from the template's testDirs list (['tests', 'test', '__tests__',
// 'src']): this repo keeps its Playwright specs in e2e/, which none of those
// four cover, so every e2e-only path would read as uncovered. 'e2e' is added
// below as a fifth scanned directory.
//
// Reads features.json, scans test files for `// @covers` comment markers
// (this repo has no itCovers() wrapper installed, so only the comment-marker
// convention applies), and fails if any manifest path lacks a test, any
// itCovers()/@covers reference points at an unknown path, or any feature
// lacks unhappy paths (unless kind: read-only / non-interactive). Zero false
// positives by construction: it enforces structural rules (declared path has
// a test), not measurements.
//
// Usage:
//   node scripts/validate-features.mjs
//   node scripts/validate-features.mjs --features path/to/features.json
//   node scripts/validate-features.mjs --staged
//
// --staged checks the git INDEX (what `git commit` would actually commit),
// not the on-disk working tree: features.json and every scanned test file
// are read from indexed blob IDs, and the scanned file set comes from
// `git ls-files` rather than a filesystem walk. This makes the gate immune
// to unrelated, unstaged, in-progress edits elsewhere in a shared worktree
// (e.g. another concurrent task's dirty test file with a stray @covers
// reference): such a file simply is not part of what is being committed, so
// --staged does not see it. An untracked file, or a tracked file's unstaged
// edit, is invisible to --staged by construction. Default (no --staged)
// behavior is unchanged: it still reads whatever sits on disk right now.
//
// Pre-commit (.git/hooks/pre-commit):
//   node scripts/validate-features.mjs --staged

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function parseFeaturesFileArg(argv) {
    const flagIndex = argv.indexOf('--features');
    if (flagIndex !== -1 && argv[flagIndex + 1]) {
        return argv[flagIndex + 1];
    }
    return 'features.json';
}

function hasStagedFlag(argv) {
    return argv.includes('--staged');
}

const argv = process.argv.slice(2);
const featuresFile = parseFeaturesFileArg(argv);
const staged = hasStagedFlag(argv);

// Fixed allowlist of standard install directories for the git binary.
// --staged always invokes git as an absolute path from this list rather
// than a bare 'git' resolved through the inherited PATH: a PATH search
// trusts every directory ahead of the real binary, so if PATH has been
// tampered with upstream of this process (a compromised shell profile, a
// malicious local bin directory prepended earlier in the chain) a bare
// 'git' could silently run something else. Extend this list, do not widen
// it to a PATH search, if a legitimate install location is missing.
const GIT_BINARY_CANDIDATES = [ '/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git' ];

/**
 * Resolve an absolute path to the git binary from GIT_BINARY_CANDIDATES.
 * Only called in --staged mode.
 *
 * @returns {string} absolute path to a git executable.
 */
function resolveGitBinary() {
    const found = GIT_BINARY_CANDIDATES.find((candidate) => fs.existsSync(candidate));
    if (!found) {
        console.error(`--staged requires git; none found at: ${GIT_BINARY_CANDIDATES.join(', ')}`);
        process.exit(2);
    }
    return found;
}

const gitBinary = staged ? resolveGitBinary() : null;

/**
 * Resolve the git repository root (top-level working-tree directory) so
 * every --staged git invocation below operates on repo-root-relative paths
 * regardless of the process's own cwd. Only called in --staged mode.
 *
 * @returns {string} absolute path to the git top-level directory.
 */
function getRepoRoot() {
    try {
        return execFileSync(gitBinary, ['rev-parse', '--show-toplevel'], {
            encoding: 'utf8'
        }).trim();
    } catch (e) {
        console.error('--staged requires running inside a git repository');
        console.error(e.message);
        process.exit(2);
    }
}

/**
 * Resolve symlinks in a path without requiring the path itself to exist on
 * disk (e.g. a file that is staged but has since been deleted from the
 * working tree). Falls back to resolving the nearest existing ancestor.
 *
 * @param {string} candidatePath - absolute path to resolve.
 * @returns {string} the symlink-resolved absolute path.
 */
function realpathTolerant(candidatePath) {
    try {
        return fs.realpathSync(candidatePath);
    } catch {
        // allow-silent-catch: candidatePath itself may not exist on disk
        // (staged then locally deleted); resolve its parent instead.
        return path.join(fs.realpathSync(path.dirname(candidatePath)), path.basename(candidatePath));
    }
}

/**
 * Convert an absolute (or cwd-relative) filesystem path into a repo-relative,
 * forward-slash path suitable for `git show :<path>` / comparison against
 * `git ls-files` output. Both sides are realpath-resolved before comparing:
 * `git rev-parse --show-toplevel` resolves symlinks (e.g. macOS's
 * /var -> /private/var), but a path built from `os.tmpdir()` or a bare CLI
 * argument typically has not, so comparing them raw can misreport a path
 * inside the repo as outside it.
 *
 * @param {string} targetPath - path to convert.
 * @param {string} root - absolute git top-level directory.
 * @returns {string} repo-root-relative path with forward slashes.
 */
function toRepoRelative(targetPath, root) {
    const resolvedTarget = realpathTolerant(path.resolve(process.cwd(), targetPath));
    const resolvedRoot = fs.realpathSync(root);
    const relative = path.relative(resolvedRoot, resolvedTarget);
    if (relative.startsWith('..')) {
        console.error(`${targetPath} is outside the git repository at ${root}`);
        process.exit(2);
    }
    return relative.split(path.sep).join('/');
}

class StagedIndexError extends Error {
    /**
     * Describe an index transport failure and how to resolve it.
     * @param {string} code - Stable failure code.
     * @param {string} message - Description of the failure.
     * @param {string} hint - Action to resolve the failure.
     * @param {Error} [cause] - Underlying error, when available.
     */
    constructor(code, message, hint, cause) {
        super(message, { cause });
        this.name = 'StagedIndexError';
        this.code = code;
        this.hint = hint;
    }
}

let indexPathBytes = 0;
/**
 * Read the index once, retaining the stage-0 blob ID for every path.
 * Unmerged paths are retained without an ID so a later read refuses them.
 * @param {string} root - repository root.
 * @returns {Map<string, string|null>} paths and their staged object IDs.
 */
function readIndex(root) {
    // The old path-only listing was limited to 1 MiB. Each NUL-terminated
    // path consumes at least two bytes there; even at SHA-256's 74 metadata
    // bytes per entry, any previously accepted listing fits within 128 MiB.
    const records = execFileSync(gitBinary, ['ls-files', '--stage', '-z'], { cwd: root, maxBuffer: 128 * 1024 * 1024 });
    const entries = new Map();
    let offset = 0;
    while (offset < records.length) {
        const end = records.indexOf(0, offset);
        const tab = records.indexOf(9, offset);
        if (end < 0 || tab < 0 || tab >= end) throw new StagedIndexError('INDEX_RECORD', 'Invalid git index record', 'Inspect the index with git ls-files --stage.');
        const match = /^(\d{6}) ([0-9a-f]+) ([0-3])$/.exec(records.subarray(offset, tab).toString('ascii'));
        if (!match) throw new StagedIndexError('INDEX_RECORD', 'Invalid git index record', 'Inspect the index with git ls-files --stage.');
        const pathBytes = records.subarray(tab + 1, end);
        indexPathBytes += pathBytes.length + 1;
        entries.set(pathBytes.toString('utf8'), match[3] === '0' ? match[2] : null);
        offset = end + 1;
    }
    return entries;
}

/**
 * Read indexed blobs by object ID, never interpreting a path as a revision.
 * @param {string} root - repository root.
 * @param {Map<string, string|null>} entries - index entries.
 * @param {string[]} paths - paths to read in order.
 * @returns {string[]} UTF-8-decoded staged contents in the same order.
 */
function readIndexFiles(root, entries, paths) {
    if (paths.length === 0) return [];
    const ids = paths.map((file) => {
        const id = entries.get(file);
        if (!id) throw new StagedIndexError('INDEX_ENTRY', `No stage-0 index entry for ${file}`, 'Resolve the conflict or stage the file.');
        return id;
    });
    const maxBlobBytes = 1024 * 1024; // execFileSync's former per-file maxBuffer
    const output = execFileSync(gitBinary, ['cat-file', '--batch'], {
        cwd: root,
        input: `${ids.join('\n')}\n`,
        maxBuffer: paths.length * (maxBlobBytes + 128)
    });
    let offset = 0;
    const contents = ids.map((id) => {
        const end = output.indexOf(10, offset);
        if (end < 0) throw new StagedIndexError('BATCH_HEADER', 'Truncated git cat-file header', 'Check the Git object store and retry.');
        const header = output.subarray(offset, end).toString('ascii');
        const match = /^([0-9a-f]+) blob (\d+)$/.exec(header);
        if (!match || match[1] !== id) throw new StagedIndexError('BATCH_HEADER', `Invalid git cat-file header: ${header}`, 'Check the Git object store and retry.');
        const size = Number(match[2]);
        if (!Number.isSafeInteger(size) || size > maxBlobBytes) throw new StagedIndexError('BLOB_SIZE', `Indexed blob exceeds ${maxBlobBytes} bytes`, 'Reduce the staged file size.');
        const start = end + 1;
        offset = start + size;
        if (offset >= output.length || output[offset] !== 10) throw new StagedIndexError('BATCH_BLOB', 'Truncated git cat-file blob', 'Check the Git object store and retry.');
        const content = output.subarray(start, offset).toString('utf8');
        offset++;
        return content;
    });
    if (offset !== output.length) throw new StagedIndexError('BATCH_OUTPUT', 'Unexpected git cat-file output', 'Check the Git object store and retry.');
    return contents;
}

const repoRoot = staged ? getRepoRoot() : null;
const featuresPath = path.resolve(process.cwd(), featuresFile);

let featuresSource;
if (staged) {
    const relativeFeaturesPath = toRepoRelative(featuresPath, repoRoot);
    try {
        featuresSource = execFileSync(gitBinary, ['show', `:${relativeFeaturesPath}`], { cwd: repoRoot, encoding: 'utf8' });
    } catch (e) {
        console.error(`${featuresFile} has no staged content in the git index (${relativeFeaturesPath})`);
        console.error('--staged mode reads staged content: `git add` it first, or omit --staged to check the working tree.');
        console.error(e.message);
        process.exit(2);
    }
} else {
    if (!fs.existsSync(featuresPath)) {
        console.error(`features.json not found at ${featuresPath}`);
        console.error('Create features.json at the project root.');
        process.exit(2);
    }
    featuresSource = fs.readFileSync(featuresPath, 'utf8');
}

let manifest;
try {
    manifest = JSON.parse(featuresSource);
} catch (e) {
    console.error(`Failed to parse ${featuresFile}: ${e.message}`);
    process.exit(2);
}

if (!manifest.features || !Array.isArray(manifest.features)) {
    console.error(`${featuresFile} must have a "features" array at the top level`);
    process.exit(2);
}

if (manifest.exempt) {
    console.log(`OK: project is exempt from feature path coverage (${manifest.exempt})`);
    process.exit(0);
}

const errors = [];

const allManifestPaths = [];
for (const feature of manifest.features) {
    if (!feature.id) {
        errors.push('A feature is missing an "id" field');
        continue;
    }
    if (!feature.paths || !Array.isArray(feature.paths) || feature.paths.length === 0) {
        errors.push(`Feature "${feature.id}" has no paths declared`);
        continue;
    }

    const happyPaths = feature.paths.filter((p) => p.type === 'happy');
    const unhappyPaths = feature.paths.filter((p) => p.type === 'unhappy');

    if (happyPaths.length === 0) {
        errors.push(`Feature "${feature.id}" has no happy path`);
    }

    const isExempt = feature.kind === 'read-only' || feature.kind === 'non-interactive';
    if (!isExempt && unhappyPaths.length < 2) {
        errors.push(
            `Feature "${feature.id}" needs at least 2 unhappy paths (has ${unhappyPaths.length}). `
            + 'Set kind: "read-only" or "non-interactive" to exempt.'
        );
    }

    for (const p of feature.paths) {
        if (!p.id) {
            errors.push(`A path in feature "${feature.id}" is missing an "id" field`);
        } else {
            allManifestPaths.push(p.id);
        }
    }
}

const testDirs = ['tests', 'test', '__tests__', 'src', 'e2e'].filter((d) =>
    fs.existsSync(path.resolve(process.cwd(), d))
);

if (testDirs.length === 0) {
    console.error('No test directories found (looked for tests/, test/, __tests__/, src/, e2e/)');
    process.exit(2);
}

function walkFiles(dir, extensions) {
    const results = [];
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        // allow-silent-catch: permission denied on unreadable dirs is expected
        return results;
    }
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        if (entry.isDirectory()) {
            results.push(...walkFiles(fullPath, extensions));
        } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
            results.push(fullPath);
        }
    }
    return results;
}

const testExtensions = ['.test.js', '.test.ts', '.test.jsx', '.test.tsx', '.spec.js', '.spec.ts', '.spec.jsx', '.spec.tsx', '.test.mjs', '.spec.mjs'];

/**
 * List every git-indexed test file under the given directories, using the
 * staged file set so an untracked or unstaged-only file never appears.
 *
 * @param {Map<string, string|null>} entries - staged index entries.
 * @param {string[]} dirs - repo-root-relative test directories to scan.
 * @param {string[]} extensions - test-file suffixes to match.
 * @returns {string[]} repo-relative paths of matching indexed test files.
 */
function listStagedTestFiles(entries, dirs, extensions) {
    if (indexPathBytes > 1024 * 1024) throw new StagedIndexError('INDEX_SIZE', 'Indexed path listing exceeds git output limit', 'Reduce the indexed path listing.');
    return [...entries.keys()].filter((repoRelativePath) => {
        const inTestDir = dirs.some((dir) => (
            repoRelativePath === dir || repoRelativePath.startsWith(`${dir}/`)
        ));
        return inTestDir && extensions.some((ext) => repoRelativePath.endsWith(ext));
    });
}

let testFiles;
let indexEntries;
if (staged) {
    // Entries are repo-relative paths; readIndexFiles below reads their
    // staged content directly, mirroring the disk-mode branch's absolute
    // paths + fs.readFileSync.
    indexEntries = readIndex(repoRoot);
    testFiles = listStagedTestFiles(indexEntries, testDirs, testExtensions);
} else {
    testFiles = [];
    for (const dir of testDirs) {
        testFiles.push(...walkFiles(path.resolve(process.cwd(), dir), testExtensions));
    }
}

const COVERS_PATTERNS = [/itCovers\s*[.(]\s*['"`]([^'"`]+)['"`]/g, /\/\/\s*@covers\s+([\w.]+)/g];

const coveredPathIds = new Set();
// Git's old UTF-8 path decoding substitutes U+FFFD for invalid bytes. Keep
// its original lookup for these rare paths, including valid-name collisions.
const ordinaryFiles = staged ? testFiles.filter((file) => !file.includes('\uFFFD')) : [];
const readContents = staged ? readIndexFiles(repoRoot, indexEntries, ordinaryFiles) : [];
const stagedContents = staged ? new Map(ordinaryFiles.map((file, index) => [file, readContents[index]])) : null;
for (const file of testFiles) {
    let content;
    if (!staged) content = fs.readFileSync(file, 'utf8');
    else if (file.includes('\uFFFD')) content = execFileSync(gitBinary, ['show', `:${file}`], { cwd: repoRoot, encoding: 'utf8' });
    else content = stagedContents.get(file);
    for (const re of COVERS_PATTERNS) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(content)) !== null) {
            coveredPathIds.add(match[1]);
        }
    }
}

const uncovered = allManifestPaths.filter((p) => !coveredPathIds.has(p));
const orphans = [...coveredPathIds].filter((p) => !allManifestPaths.includes(p));

if (uncovered.length > 0) {
    errors.push(
        `${uncovered.length} manifest path(s) have no covering test (itCovers() or // @covers):\n`
        + uncovered.map((p) => `    - ${p}`).join('\n')
    );
}

if (orphans.length > 0) {
    errors.push(
        `${orphans.length} itCovers()/@covers reference(s) point to unknown path IDs (not in ${featuresFile}):\n`
        + orphans.map((p) => `    - ${p}`).join('\n')
    );
}

if (errors.length > 0) {
    console.error('FEATURE PATH COVERAGE FAILED:\n');
    errors.forEach((e, i) => {
        console.error(`  ${i + 1}. ${e}\n`);
    });
    console.error('Every feature must have:');
    console.error('  - At least 1 happy path');
    console.error('  - At least 2 unhappy paths (unless read-only/non-interactive)');
    console.error('  - An itCovers() test or // @covers comment for every declared path');
    console.error('  - No orphan references to unknown path IDs\n');
    process.exit(1);
}

console.log(`OK: ${allManifestPaths.length} paths across ${manifest.features.length} features, all covered`);
