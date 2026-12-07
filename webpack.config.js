const path = require('path');
const webpack = require('webpack');
const TerserPlugin = require('terser-webpack-plugin');
const pkg = require('./package.json');

module.exports = (env, argv) => {
  const isProd = argv.mode === 'production';

  return {
    entry: './src/core/index.js',

    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: isProd ? 'jampolls.min.js' : 'jampolls.js',
      library: {
        name: 'JamPolls',
        type: 'umd',
        export: 'default',
      },
      globalObject: 'this',
      // Only the dev pass cleans dist: `npm run build` runs dev then prod,
      // and the prod pass must not wipe the unminified jampolls.js that
      // package.json's main/require entries point at.
      clean: !isProd,
    },

    plugins: [
      // Keeps the X-SDK-Version header in lockstep with package.json.
      new webpack.DefinePlugin({
        __SDK_VERSION__: JSON.stringify(pkg.version),
      }),
    ],

    module: {
      rules: [
        {
          test: /\.js$/,
          exclude: /node_modules/,
          use: {
            loader: 'babel-loader',
            options: {
              presets: [
                ['@babel/preset-env', { targets: '> 1%, last 2 versions, not IE 11' }],
              ],
            },
          },
        },
        {
          test: /\.css$/,
          use: ['style-loader', 'css-loader'],
        },
      ],
    },

    optimization: isProd
      ? {
          minimize: true,
          minimizer: [
            new TerserPlugin({
              terserOptions: {
                compress: { drop_console: true, drop_debugger: true },
                mangle: { reserved: ['JamPolls'] },
                format: { comments: false },
              },
              extractComments: false,
            }),
          ],
        }
      : {},

    devtool: isProd ? false : 'source-map',

    devServer: {
      static: { directory: path.join(__dirname, '.') },
      compress: true,
      port: 8080,
      open: true,
    },
  };
};