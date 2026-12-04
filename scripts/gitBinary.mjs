// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
// @ts-check
/**
 * Where the commit-time gates find git.
 *
 * Gates invoke git by an absolute path from a fixed list of standard install
 * directories rather than a bare 'git' resolved through the inherited PATH: a
 * PATH search trusts every directory ahead of the real binary, so if PATH has
 * been tampered with upstream of the process (a compromised shell profile, a
 * malicious local bin directory prepended earlier in the chain) a bare 'git'
 * could silently run something else. Extend the list, do not widen it to a
 * PATH search, if a legitimate install location is missing.
 *
 * Shared by scripts/validate-features.mjs and
 * scripts/check-staged-undefined-names.mjs so both gates trust the same
 * locations.
 *
 * @module scripts/gitBinary
 */
import fs from 'node:fs';

/** Standard install locations of git, in the order they are tried. */
export const GIT_BINARY_CANDIDATES = [ '/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git' ];

/**
 * The first git executable found in GIT_BINARY_CANDIDATES.
 *
 * @returns {string | undefined} Its absolute path, or undefined when none exists.
 */
export function findGitBinary() {
    return GIT_BINARY_CANDIDATES.find((candidate) => fs.existsSync(candidate));
}
