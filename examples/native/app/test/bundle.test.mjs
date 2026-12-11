// The app's own Android bundle, as Expo builds it for a phone, run against the example's server:
// it loads, hydrates and draws the first page, follows a link and posts a form.
//   npm run test:bundle
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { load } = require('./sandbox.cjs');
const app = fileURLToPath(new URL('..', import.meta.url));
const example = fileURLToPath(new URL('../..', import.meta.url));
const port = 31000 + Math.floor(Math.random() * 2000);
const out = `/tmp/zubra-native-bundle-${port}`;
let server;
let phone;

const wait = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out: ${what}\n${phone.errors.join('\n')}\nscreen: ${JSON.stringify(phone.texts())}`);
};

before(async () => {
  server = spawn(process.execPath, ['server.js'], { cwd: example, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => server.stdout.on('data', (c) => String(c).includes('Field HQ on') && resolve()));
  // The bundle, as `expo start` serves it to a phone (development, not minified).
  // Expo's command line run by this Node: npx itself is a .cmd on Windows, which needs a shell.
  execFileSync(process.execPath, [require.resolve('expo/bin/cli'), 'export', '--platform', 'android', '--dev', '--no-minify', '--no-bytecode', '--output-dir', out], {
    cwd: app, env: { ...process.env, EXPO_PUBLIC_ZUBRA_SERVER: `http://127.0.0.1:${port}`, CI: '1' }, stdio: 'ignore',
  });
  const dir = `${out}/_expo/static/js/android`;
  phone = load(readFileSync(`${dir}/${readdirSync(dir).find((f) => f.endsWith('.js'))}`, 'utf8'));
  phone.run();
});
after(() => { server?.kill(); rmSync(out, { recursive: true, force: true }); });

test('the first page comes from the server, hydrated, as native views', async () => {
  await wait(() => phone.texts().includes('Due today'), 'the Today page');
  const texts = phone.texts();
  assert.ok(texts.includes('Field HQ'));
  assert.ok(texts.includes('Open tasks'));
  assert.ok(texts.some((t) => /^Good (morning|afternoon|evening)$/.test(t)), 'onMount ran on the phone');
  assert.equal(phone.sandbox.document.querySelector('today-page')?._upgraded, true);
  assert.deepEqual(phone.errors, []);
});

test('a tap on a link shows the next page; a form posts and shows the page it redirects to', async () => {
  const { document } = phone.sandbox;
  document.querySelector('nav a[href="/tasks"]').click();
  await wait(() => phone.texts().includes('Add a task') && phone.texts().some((t) => t.startsWith('Open ·')), 'the Tasks page');
  const input = document.getElementById('task-title');
  input.value = 'Ring the sandbox';
  input.dispatchEvent(new phone.sandbox.InputEvent('input', { bubbles: true }));
  await wait(() => phone.texts().includes('16/120'), 'the count following the typing');
  document.querySelector('#add button').click();
  await wait(() => phone.texts().some((t) => t.includes('Ring the sandbox')), 'the new task');
  assert.match(phone.sandbox.location.href, /\/tasks\?added=Ring/);
  assert.deepEqual(phone.errors, []);
});
