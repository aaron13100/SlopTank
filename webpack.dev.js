// SlopTank modification notice: added or changed by SlopTank on 2026-07-24, 2026-08-03, 2026-08-29, 2026-09-09, 2026-10-13, 2026-10-14, 2026-11-03, 2026-11-05, 2026-11-15.
const { merge } = require('webpack-merge');
const path = require('path');

const common = require('./webpack.common');

// Browser verification checks types separately with build:check. Avoid
// running a second full-project checker and production notice inventory in
// this isolated, disk-backed dev preview under the contended host load.
if (process.env.SLOPTANK_DEV_UI_VERIFY === '1') {
    common.plugins = common.plugins.filter(plugin =>
        !['ForkTsCheckerWebpackPlugin', 'ThirdPartyNoticesPlugin'].includes(plugin.constructor.name));
}

module.exports = merge(common, {
    // CleanWebpackPlugin runs when the dev server starts. Keep its output path
    // separate so `npm run serve` can never erase the deployed production build.
    output: {
        path: path.resolve(__dirname, '.webpack-dev'),
        publicPath: '/web/'
    },
    // In order for live reload to work we must use "web" as the target not "browserslist"
    target: process.env.WEBPACK_SERVE ? 'web' : 'browserslist',
    mode: 'development',
    entry: {
        ...common.entry,
        'serviceworker': './serviceworker.js'
    },
    devtool: 'eval-cheap-module-source-map',
    module: {
        rules: [
            {
                test: /\.(js|jsx|ts|tsx)$/,
                exclude: /node_modules/,
                enforce: 'pre',
                use: ['source-map-loader']
            }
        ]
    },
    devServer: {
        webSocketServer: {
            type: 'ws',
            options: {
                path: '/webpack-ws'
            }
        },
        compress: true,
        client: {
            webSocketURL: {
                pathname: '/webpack-ws'
            },
            overlay: {
                errors: true,
                warnings: false
            }
        },
        devMiddleware: {
            publicPath: '/web/',
            writeToDisk: process.env.SLOPTANK_DEV_WRITE_TO_DISK === '1'
        },
        headers: {
            'Service-Worker-Allowed': '/'
        },
        historyApiFallback: {
            index: '/web/index.html',
            disableDotRule: false
        },
        proxy: [
            {
                context: pathname => {
                    const apiRoots = /^\/(?:[A-Z][^/]*|videos|emby|health|socket|users)(?:\/|$)/;
                    return pathname === '/ws' || apiRoots.test(pathname);
                },
                target: process.env.SLOPTANK_DEV_SERVER_URL || 'http://127.0.0.1:8096',
                changeOrigin: true,
                ws: true
            }
        ]
    }
});
