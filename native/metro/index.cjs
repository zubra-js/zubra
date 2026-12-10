// withZubra(config): a Metro config that compiles `.zb` files.
//
//   // metro.config.js
//   const { getDefaultConfig } = require('expo/metro-config');
//   const { withZubra } = require('@zubra/native/metro');
//   module.exports = withZubra(getDefaultConfig(__dirname));
'use strict';

const path = require('node:path');

// One copy of each in the bundle, the app's own, wherever the importing file is: two Reacts (or two
// Zubra runtimes, with a registry each) render nothing. A linked @zubra/native, or components in a
// folder beside the app, would otherwise find their own.
const SINGLETONS = ['react', 'react-native', '@zubra/runtime', 'expo',
  // (a native view registered twice stops the app)
  'react-native-svg', '@react-native-community/datetimepicker', 'expo-document-picker', 'expo-image-picker', '@react-native-async-storage/async-storage'];

function withZubra(config, options = {}) {
  const upstream = config.transformer?.babelTransformerPath;
  // The transformer runs in Metro's workers: they find the app's own transformer through this.
  if (upstream && !upstream.includes('@zubra/native')) process.env.ZUBRA_UPSTREAM_TRANSFORMER = upstream;
  const sourceExts = config.resolver?.sourceExts ?? ['js', 'jsx', 'json', 'ts', 'tsx'];
  const projectRoot = config.projectRoot ?? process.cwd();
  const singletons = options.singletons ?? SINGLETONS;
  const resolveRequest = config.resolver?.resolveRequest;
  // A linked @zubra/native (a checkout, not a copy in node_modules) is outside the app's folder:
  // unwatched, a change in it wouldn't reach the app until Metro started again.
  const own = path.resolve(__dirname, '..');
  const inside = !path.relative(projectRoot, own).startsWith('..') && !path.isAbsolute(path.relative(projectRoot, own));
  return {
    ...config,
    watchFolders: inside ? config.watchFolders : [...(config.watchFolders ?? []), own],
    resolver: {
      ...config.resolver,
      sourceExts: sourceExts.includes('zb') ? sourceExts : [...sourceExts, 'zb'],
      // The runtime and compiler ship their sources as ES modules with `exports`.
      unstable_enablePackageExports: true,
      resolveRequest(context, moduleName, platform) {
        const pinned = singletons.some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
        const from = pinned ? { ...context, originModulePath: path.join(projectRoot, 'package.json') } : context;
        return (resolveRequest ?? context.resolveRequest)(from, moduleName, platform);
      },
    },
    transformer: {
      ...config.transformer,
      babelTransformerPath: require.resolve('./transformer.cjs'),
    },
  };
}

module.exports = { withZubra };
