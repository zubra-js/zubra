// Shared by the tests: the native DOM installed as Node's globals, the runtime loaded on it, and
// components compiled by the checkout's compiler.
import { install } from '../../src/dom/index.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const window = install({ url: 'https://hq.example/' });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const here = dirname(fileURLToPath(import.meta.url));
const compiler = process.env.ZUBRA_COMPILER ?? join(here, '../../../target/release/zubra');
const out = mkdtempSync(join(tmpdir(), 'zubra-native-'));
let n = 0;

/** Compile a `.zb` source and import it (its runtime is the checkout's). */
export async function component(source) {
  const dir = join(out, String(n++));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'component.zb');
  writeFileSync(file, source);
  const js = execFileSync(compiler, ['compile', file, '--emit', 'js', '--client-only'], { encoding: 'utf8' })
    .replaceAll('"@zubra/runtime"', JSON.stringify(join(here, '../../node_modules/@zubra/runtime/src/index.js')));
  writeFileSync(join(dir, 'component.mjs'), js);
  return import(join(dir, 'component.mjs'));
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
