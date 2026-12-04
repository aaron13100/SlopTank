// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
/**
 * Commit gate: refuses staged JavaScript that calls or reads a name nothing
 * defines (ESLint `no-undef`), checked on the staged bytes.
 *
 * Why: the full typed lint takes many minutes here, so it runs neither in the
 * commit hook nor in the release path, and a module split that leaves a
 * caller behind still bundles and only throws at run time. That is how the
 * item page's Share command called a function moved out of
 * itemContextMenu.js and did nothing from 2026-10-06 until 2026-12-04.
 *
 * How: ESLint's bare Linter with the full lint's parser and no plugins (it
 * loads in seconds instead of the minutes the full configuration takes to
 * read from disk) runs `no-undef` alone over each staged .js/.cjs/.mjs/.jsx
 * file's index content under its real path. Which globals exist where comes
 * from eslint.environments.mjs, the same entries eslint.config.mjs uses.
 * Inline `globals` and disable comments still apply. TypeScript files are left
 * to the type checker, which already refuses an undefined name.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Linter } from 'eslint';
import globals from 'globals';
// eslint-disable-next-line import/no-unresolved -- typescript-eslint publishes only an exports map, which the installed node resolver cannot read; Node resolves it (as in eslint.config.mjs)
import tseslint from 'typescript-eslint';

import { runtimeEnvironments } from '../eslint.environments.mjs';
import { GIT_BINARY_CANDIDATES, findGitBinary } from './gitBinary.mjs';

const LINTED_EXTENSIONS = /\.[cm]?jsx?$/;

/**
 * The gate's flat config: the language options the full configuration takes
 * from its presets (typescript-eslint's base sets its parser and ES modules
 * for every file, the React and jsx-a11y presets enable JSX, and
 * eslint-plugin-compat's flat/recommended gives every file the browser
 * globals), the shared runtime environments, and `no-undef` as the only rule.
 * The parser matters: the environments declare some ES module files
 * commonjs, which this parser accepts and ESLint's default parser refuses.
 *
 * @type {import('eslint').Linter.Config[]}
 */
export const undefinedNamesConfig = [
    {
        languageOptions: {
            parser: tseslint.parser,
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
            globals: { ...globals.browser }
        }
    },
    ...runtimeEnvironments,
    {
        // Disable comments name rules this check does not run, so they are expected to look unused.
        linterOptions: { reportUnusedDisableDirectives: 'off' },
        rules: { 'no-undef': 'error' }
    }
];

/**
 * Lints one staged file's text and keeps what this gate refuses: undefined
 * names, plus a parse failure, which would hide them.
 *
 * @param {Linter} linter The shared linter.
 * @param {{ file: string, absolutePath: string, text: string }} staged The file's repository-relative path, its absolute
 *     path (which selects its environment) and its staged text.
 * @returns {Array<{ file: string, line: number, column: number, message: string }>} The refused problems.
 */
function undefinedNamesIn(linter, staged) {
    return linter.verify(staged.text, undefinedNamesConfig, { filename: staged.absolutePath })
        .filter(message => message.ruleId === 'no-undef' || message.fatal)
        .map(message => ({ file: staged.file, line: message.line, column: message.column, message: message.message }));
}

function main() {
    const gitBinary = findGitBinary();
    if (!gitBinary) {
        console.error(`undefined-names gate: git not found at any of ${GIT_BINARY_CANDIDATES.join(', ')}; refusing to proceed (fail closed).`);
        process.exitCode = 1;
        return;
    }
    const git = (cwd, args) => execFileSync(gitBinary, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

    const repositoryRoot = git(process.cwd(), [ 'rev-parse', '--show-toplevel' ]).trim();
    const staged = git(repositoryRoot, [ 'diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z' ])
        .split('\0')
        .filter(file => LINTED_EXTENSIONS.test(file));
    if (staged.length === 0) {
        return;
    }

    const linter = new Linter({ configType: 'flat', cwd: repositoryRoot });
    const problems = staged.flatMap(file => undefinedNamesIn(linter, {
        file,
        absolutePath: path.join(repositoryRoot, file),
        text: git(repositoryRoot, [ 'show', `:${file}` ])
    }));
    if (problems.length > 0) {
        for (const problem of problems) {
            console.error(`${problem.file}:${problem.line}:${problem.column}  ${problem.message}`);
        }
        console.error(`undefined-names gate: ${problems.length} problem(s) above in the staged files; define or import each undefined name (or fix the code that does not parse), restage, and commit again.`);
        process.exitCode = 1;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch (error) {
        console.error('undefined-names gate: could not lint the staged files:', error);
        process.exitCode = 1;
    }
}
