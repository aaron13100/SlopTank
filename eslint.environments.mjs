// SlopTank modification notice: added or changed by SlopTank on 2026-12-04.
// @ts-check
/**
 * Where each file of this repository runs, as ESLint flat-config language
 * options: which global names exist there and which module system applies.
 *
 * eslint.config.mjs spreads these entries into the full lint configuration,
 * and the commit-time undefined-names gate
 * (scripts/check-staged-undefined-names.mjs) lints with them on their own.
 * The gate has to fit the commit hook's budget, so it cannot load the full
 * configuration, whose plugins and TypeScript parser take minutes to read
 * from this host's disk. Keeping the environments here gives both one source
 * of truth for which names exist where.
 */
import globals from 'globals';

/** @type {import('eslint').Linter.Config[]} */
export const runtimeEnvironments = [
    // `ignores: [ 'src' ]` matches only a path named src, not the files in it,
    // so ESLint applies the next two entries to src/ as well (checked with
    // calculateConfigForFile, 2026-12-04). They are kept as upstream wrote them.

    // Config files use node globals
    {
        ignores: [ 'src' ],
        languageOptions: {
            globals: {
                ...globals.node
            }
        }
    },

    // Config files are commonjs by default
    {
        files: [ '**/*.{cjs,js}' ],
        ignores: [ 'src' ],
        languageOptions: {
            sourceType: 'commonjs'
        }
    },

    // App files
    {
        files: [
            'src/**/*.{js,jsx,ts,tsx}'
        ],
        languageOptions: {
            globals: {
                ...globals.browser,
                // Tizen globals
                'tizen': false,
                'webapis': false,
                // WebOS globals
                'webOS': false,
                // Dependency globals
                '$': false,
                'jQuery': false,
                // Jellyfin globals
                'ApiClient': true,
                'Events': true,
                'chrome': true,
                'Emby': false,
                'Hls': true,
                'LibraryMenu': true,
                'Windows': false,
                // Build time definitions
                __COMMIT_SHA__: false,
                __JF_BUILD_VERSION__: false,
                __PACKAGE_JSON_NAME__: false,
                __PACKAGE_JSON_VERSION__: false,
                __USE_SYSTEM_FONTS__: false,
                __WEBPACK_SERVE__: false
            }
        }
    },

    // Service worker
    {
        files: [ 'src/serviceworker.js' ],
        languageOptions: {
            globals: {
                ...globals.serviceworker
            }
        }
    }
];
