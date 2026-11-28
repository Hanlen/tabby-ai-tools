const path = require('path')
const webpack = require('webpack')

module.exports = (_, { mode } = {}) => ({
  target: 'node',
  entry: './src/index.ts',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'index.js',
    libraryTarget: 'umd',
  },
  resolve: { extensions: ['.ts', '.js'] },
  module: { rules: [
    { test: /\.ts$/, use: 'ts-loader' },
    { test: /\.pug$/, use: ['apply-loader', { loader: 'pug-loader', options: { globals: ['TABBY_TASK_ROUTING_DEBUG'] } }] },
    { test: /\.css$/, type: 'asset/source' },
  ] },
  plugins: [new webpack.DefinePlugin({ TABBY_TASK_ROUTING_DEBUG: mode === 'development' })],
  externals: [
    'child_process', 'path', 'fs', 'readline', 'os', 'electron', '@electron/remote', /^rxjs/, /^@angular/, /^tabby-/,
  ],
})
