import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { withZubra } = createRequire(import.meta.url)('../metro/index.cjs');
const own = join(dirname(fileURLToPath(import.meta.url)), '..');
const elsewhere = join(own, '..', 'examples', 'native', 'app');

test('a linked @zubra/native is watched, so a change in it reaches the app; an installed one needn’t be', () => {
  assert.deepEqual(withZubra({ projectRoot: elsewhere, watchFolders: ['/lib'] }).watchFolders, ['/lib', own]);
  assert.deepEqual(withZubra({ projectRoot: join(own, '..'), watchFolders: ['/lib'] }).watchFolders, ['/lib'], 'inside the app');
});

test('libraries with native views come from the app, wherever they’re imported', () => {
  const config = withZubra({ projectRoot: elsewhere });
  const from = (name) => config.resolver.resolveRequest({ originModulePath: join(own, 'src', 'x.js'), resolveRequest: (context) => context.originModulePath }, name, 'android');
  for (const name of ['react', 'react-native/Libraries/x', '@zubra/runtime', 'react-native-svg', 'expo-image-picker']) assert.equal(from(name), join(elsewhere, 'package.json'), name);
  assert.equal(from('./render.js'), join(own, 'src', 'x.js'));
});
