// Shared by the tests: the native DOM installed as Node's globals, the runtime loaded on it, and
// components compiled by the checkout's compiler.
import { install } from '../../src/dom/index.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const window = install({ url: 'https://hq.example/' });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const here = dirname(fileURLToPath(import.meta.url));
const built = ['release', 'debug'].map((profile) => join(here, `../../../target/${profile}/zubra${process.platform === 'win32' ? '.exe' : ''}`));
const compiler = process.env.ZUBRA_COMPILER ?? built.find((path) => existsSync(path)) ?? built[0];
const out = mkdtempSync(join(tmpdir(), 'zubra-native-'));
let n = 0;

/** Compile a `.zb` source and import it (its runtime is the checkout's). */
export async function component(source) {
  const dir = join(out, String(n++));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'component.zb');
  writeFileSync(file, source);
  const js = execFileSync(compiler, ['compile', file, '--emit', 'js', '--client-only'], { encoding: 'utf8' })
    .replaceAll('"@zubra/runtime"', JSON.stringify(new URL('../../node_modules/@zubra/runtime/src/index.js', import.meta.url).href));
  writeFileSync(join(dir, 'component.mjs'), js);
  return import(pathToFileURL(join(dir, 'component.mjs')).href);
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Compile every `.zb` under `dir` (imports between them kept as modules) and import them all. */
export async function components(dir) {
  const { readdirSync, statSync } = await import('node:fs');
  const { relative } = await import('node:path');
  const target = join(out, `app-${n++}`);
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.zb')) files.push(p); } };
  walk(dir);
  const runtime = JSON.stringify(new URL('../../node_modules/@zubra/runtime/src/index.js', import.meta.url).href);
  for (const file of files) {
    const js = execFileSync(compiler, ['compile', file, '--emit', 'js'], { encoding: 'utf8' });
    const dest = join(target, relative(dir, file).replace(/\.zb$/, '.js'));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, js);
  }
  for (const file of files) await import(pathToFileURL(join(target, relative(dir, file).replace(/\.zb$/, '.js'))).href);
}
