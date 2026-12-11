// Metro's transformer for `.zb` files: the Zubra compiler writes the component's module (the same
// `--emit js` output a browser gets), and the app's usual Babel transformer takes it from there.
// Other files go straight to that transformer.
'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let upstream = null;
function upstreamTransformer() {
  if (upstream) return upstream;
  const candidates = [process.env.ZUBRA_UPSTREAM_TRANSFORMER, '@expo/metro-config/babel-transformer', '@react-native/metro-babel-transformer', 'metro-react-native-babel-transformer'].filter(Boolean);
  for (const id of candidates) {
    try {
      upstream = require(require.resolve(id, { paths: [process.cwd(), __dirname] }));
      return upstream;
    } catch { /* try the next */ }
  }
  throw new Error('@zubra/native: no Babel transformer for Metro found (install @expo/metro-config or @react-native/metro-babel-transformer)');
}

let compiler = null;
async function zubraCompiler() {
  // @zubra/compiler is an ES module: loaded once per worker. import() takes a URL: a bare Windows
  // path (E:\\…) would read as a URL with the scheme "e:".
  compiler ??= await import(pathToFileURL(require.resolve('@zubra/compiler', { paths: [process.cwd(), __dirname] })).href);
  return compiler;
}

/** The module Metro gets for a `.zb` file: its `--emit js` output, imports of other `.zb` kept. */
async function compileZb(filename) {
  const { compileFile } = await zubraCompiler();
  const response = compileFile(filename, { emit: 'js', keepImports: true });
  if (!response.ok) {
    const error = new Error(`${path.relative(process.cwd(), filename)}: ${response.error}`);
    error.filename = filename;
    throw error;
  }
  for (const warning of response.warnings ?? []) console.warn(warning);
  return response.output;
}

module.exports.compileZb = compileZb;

module.exports.transform = async function transform(params) {
  if (params.filename.endsWith('.zb')) {
    const src = await compileZb(path.resolve(params.options?.projectRoot ?? process.cwd(), params.filename));
    return upstreamTransformer().transform({ ...params, src, filename: `${params.filename}.js` });
  }
  return upstreamTransformer().transform(params);
};

module.exports.getCacheKey = function getCacheKey() {
  const own = require('../package.json').version;
  let compilerVersion = 'none';
  try {
    // Read beside its entry: the compiler's `exports` don't offer its package.json.
    const entry = require.resolve('@zubra/compiler', { paths: [process.cwd(), __dirname] });
    compilerVersion = JSON.parse(readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8')).version;
  } catch { /* reported at compile */ }
  const up = upstreamTransformer();
  return ['zubra-native', own, compilerVersion, up.getCacheKey ? up.getCacheKey() : ''].join(':');
};
