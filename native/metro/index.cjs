// withZubra(config): a Metro config that compiles `.zb` files.
//
//   // metro.config.js
//   const { getDefaultConfig } = require('expo/metro-config');
//   const { withZubra } = require('@zubra/native/metro');
//   module.exports = withZubra(getDefaultConfig(__dirname));
'use strict';

function withZubra(config) {
  const upstream = config.transformer?.babelTransformerPath;
  // The transformer runs in Metro's workers: they find the app's own transformer through this.
  if (upstream && !upstream.includes('@zubra/native')) process.env.ZUBRA_UPSTREAM_TRANSFORMER = upstream;
  const sourceExts = config.resolver?.sourceExts ?? ['js', 'jsx', 'json', 'ts', 'tsx'];
  return {
    ...config,
    resolver: {
      ...config.resolver,
      sourceExts: sourceExts.includes('zb') ? sourceExts : [...sourceExts, 'zb'],
      // The runtime and compiler ship their sources as ES modules with `exports`.
      unstable_enablePackageExports: true,
    },
    transformer: {
      ...config.transformer,
      babelTransformerPath: require.resolve('./transformer.cjs'),
    },
  };
}

module.exports = { withZubra };
