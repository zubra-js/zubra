import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { withZubra } = require('../metro/index.cjs');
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

test('an app without the optional libraries builds: Metro sees every import of one as optional', () => {
  // Metro's own reading of the sources: it fails a build over a package that isn't installed unless
  // the require itself is inside a try (inside a function called from a try doesn't count).
  const { parse } = require('@babel/parser');
  const collect = require('metro/private/ModuleGraph/worker/collectDependencies').default;
  const { peerDependencies, peerDependenciesMeta } = require('../package.json');
  const optional = Object.keys(peerDependenciesMeta);
  const found = new Set();
  for (const file of readdirSync(join(own, 'src'), { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const ast = parse(readFileSync(join(own, 'src', file), 'utf8'), { sourceType: 'module' });
    const { dependencies } = collect(ast, { asyncRequireModulePath: 'async', dependencyMapName: null, dynamicRequires: 'reject', inlineableCalls: [], keepRequireNames: true, allowOptionalDependencies: true, dependencyTransformer: undefined, unstable_allowRequireContext: false, unstable_isESMImportAtSource: null });
    for (const { name, data } of dependencies) {
      if (name.startsWith('.')) continue;
      const pkg = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
      assert.ok(pkg in peerDependencies, `${file} imports ${pkg}, which package.json doesn't name`);
      found.add(pkg);
      if (optional.includes(pkg)) assert.ok(data.isOptional, `${file}: ${name} isn't optional to Metro`);
    }
  }
  assert.deepEqual(optional.filter((name) => !found.has(name)), [], 'every optional peer is one the sources use');
});

test('a component is compiled again when @zubra/compiler changes: its version is in Metro’s cache key', () => {
  const before = process.env.ZUBRA_UPSTREAM_TRANSFORMER;
  process.env.ZUBRA_UPSTREAM_TRANSFORMER = join(own, 'test', 'support', 'transformer.cjs');
  try {
    const key = require('../metro/transformer.cjs').getCacheKey();
    const { version } = require('../package.json');
    const compiler = JSON.parse(readFileSync(join(own, '..', 'compiler', 'package.json'), 'utf8')).version;
    assert.equal(key, `zubra-native:${version}:${compiler}:upstream`);
  } finally {
    if (before === undefined) delete process.env.ZUBRA_UPSTREAM_TRANSFORMER;
    else process.env.ZUBRA_UPSTREAM_TRANSFORMER = before;
  }
});
