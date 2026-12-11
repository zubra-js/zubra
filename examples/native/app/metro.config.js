// Metro, with .zb files compiled by Zubra. The components live beside the server (../components),
// so Metro watches that folder and the @zubra/native checkout too.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const { withZubra } = require('@zubra/native/metro');

const config = withZubra(getDefaultConfig(__dirname));
config.watchFolders = [path.resolve(__dirname, '../components'), path.resolve(__dirname, '../../../native')];
// The components import @zubra/runtime: always this app's copy.
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];
module.exports = config;
