// The example app end to end, in Node: its server renders the pages, the native app hydrates
// and draws them, and taps on links, tabs and forms go where they would on a phone.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { components, settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { createApp } from '../src/app.js';
import { DocumentView } from '../src/react-native/render.js';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const example = fileURLToPath(new URL('../../examples/native/', import.meta.url));
let server;
let origin;

before(async () => {
  // The example's own server, in its own process, as on a laptop.
  const port = 31000 + Math.floor(Math.random() * 2000);
  server = spawn(process.execPath, ['server.js'], { cwd: example, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (chunk) => { if (String(chunk).includes('Field HQ on')) resolve(); });
    server.on('exit', (code) => reject(new Error(`the example server exited (${code})`)));
  });
  origin = `http://127.0.0.1:${port}`;
  await components(`${example}components`);
});
after(() => server.kill());

const flat = (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
const textOf = (instance) => (typeof instance === 'string' ? instance.replace('\u200a', '') : (instance.children ?? []).map(textOf).join(''));
const texts = (root) => root.findAll((n) => n.type === 'Text').map(textOf);

async function open(path) {
  const app = createApp({ server: origin, start: path });
  let renderer;
  await act(async () => { await app.start(); });
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document: app.document, engine: app.engine })); await settle(); });
  return { app, renderer, root: () => renderer.root };
}

async function waitFor(app, check) {
  for (let i = 0; i < 100; i++) {
    if (app.state.status !== 'loading' && check()) return;
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  throw new Error(`timed out waiting (status ${app.state.status} ${app.state.error?.stack ?? ''})`);
}

test('the server page is hydrated and drawn natively, with its theme and components styled', async () => {
  const { app, root, renderer } = await open('/');
  assert.equal(app.state.status, 'ready', app.state.error?.stack);
  const all = texts(root());
  assert.ok(all.includes('Field HQ'), 'the shell');
  assert.ok(all.includes('Open tasks'), 'a stat card');
  assert.ok(all.some((t) => t.startsWith('Good ') || t === 'Hello'), 'the greeting');
  // The page's stylesheet (fetched from its <link>) and the component's both apply.
  const bar = root().findAll((n) => n.type === 'View' && flat(n.props.style).backgroundColor === 'rgb(24, 24, 27)');
  assert.ok(bar.length, 'the shell bar is dark');
  const value = root().findAll((n) => n.type === 'Text' && flat(n.props.style).fontSize === 28);
  assert.ok(value.length >= 3, 'three big numbers');
  // The stats grid is laid out in rows of two, the last spanning both.
  const shellAfterHydrate = app.document.querySelector('field-shell');
  assert.ok(shellAfterHydrate, 'the shell element');
  renderer.unmount();
});

test('a link loads the next page from the server; a tab filters on the phone', async () => {
  const { app, root, renderer } = await open('/');
  const tasksLink = root().findAll((n) => n.type === 'Pressable' && n.props.accessibilityRole === 'link' && textOf(n) === 'Tasks')[0]
    ?? root().findAll((n) => n.type === 'Text' && textOf(n) === 'Tasks' && n.props.onPress)[0];
  assert.ok(tasksLink, 'the Tasks link');
  await act(async () => { tasksLink.props.onPress(); });
  await waitFor(app, () => app.document.querySelector('tasks-page'));
  assert.equal(new URL(app.state.url).pathname, '/tasks');
  const page = app.document.querySelector('tasks-page');
  const before = page.querySelectorAll('li').length;
  const doneTab = root().findAll((n) => n.type === 'Pressable' && textOf(n).startsWith('Done'))[0];
  await act(async () => { doneTab.props.onPress(); await settle(); });
  const after = page.querySelectorAll('li').length;
  assert.ok(after < before, `the Done tab shows fewer (${before} → ${after})`);
  assert.equal(app.state.url, `${origin}/tasks`, 'no request: still the same page');
  // Back goes back.
  await act(async () => { app.back(); });
  await waitFor(app, () => app.document.querySelector('today-page'));
  renderer.unmount();
});

test('typing in a field and submitting its form posts to the server and shows where it redirects', async () => {
  const { app, root, renderer } = await open('/tasks');
  const input = () => root().findAll((n) => n.type === 'TextInput' && n.props.testID === 'task-title')[0];
  const addButton = () => root().findAll((n) => n.type === 'Pressable' && textOf(n) === 'Add task')[0];
  assert.equal(addButton().props.disabled, true, 'nothing typed: the button is off');
  await act(async () => { input().props.onChangeText('Order business cards'); await settle(); });
  assert.equal(input().props.value, 'Order business cards');
  assert.equal(addButton().props.disabled, false, 'typed: on');
  assert.ok(texts(root()).includes('20/120'), 'the count follows the typing');
  // A choice in a select.
  const select = app.document.getElementById('task-priority');
  const picker = root().findAll((n) => n.type === 'Pressable' && n.props.testID === 'task-priority')[0];
  assert.ok(picker, 'the select is a picker');
  select.value = 'high';
  await act(async () => { addButton().props.onPress(); });
  await waitFor(app, () => app.document.querySelector('.added'));
  assert.equal(new URL(app.state.url).pathname, '/tasks');
  assert.match(app.document.querySelector('.added').textContent, /Order business cards/);
  assert.ok(texts(root()).some((t) => t.includes('Order business cards')), 'the new task is drawn');
  renderer.unmount();
});

test('a task ticked off with its form comes back done', async () => {
  const { app, root, renderer } = await open('/tasks');
  const first = app.document.querySelector('tasks-page li');
  const title = first.querySelector('.body a').textContent;
  const tick = root().findAll((n) => n.type === 'Pressable' && n.props.accessibilityLabel === `Done: ${title}`)[0];
  assert.ok(tick, 'the tick button');
  await act(async () => { tick.props.onPress(); });
  await waitFor(app, () => app.document.querySelector('tasks-page') && !app.document.querySelector('tasks-page').querySelectorAll('.body a').some((a) => a.textContent === title));
  renderer.unmount();
});

test('server scripts never run: data scripts stay, and a listed script runs its bundled stand-in', async () => {
  const html = `<!doctype html><html><head><script src="/assets/page.js" type="module"></script><script>globalThis.evaluated = true</script></head>
    <body><script type="application/json" id="state">{"count":3}</script><p>Hi</p><script src="/other.js"></script></body></html>`;
  const fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  const ran = [];
  const app = createApp({ server: 'https://scripts.example', fetch, scripts: { '/assets/page.js': ({ url, document }) => ran.push([url, document.getElementById('state') !== null]) } });
  await act(async () => { await app.start(); });
  assert.equal(globalThis.evaluated, undefined, 'an inline script is not evaluated');
  assert.deepEqual(JSON.parse(app.document.getElementById('state').textContent), { count: 3 }, 'a JSON script stays for components to read');
  assert.equal(app.document.querySelectorAll('script:not([type="application/json"])').length, 0);
  assert.deepEqual(ran, [['https://scripts.example/', true]], 'the listed script ran once, after the page was in place');
});

test('a form post carries the page’s Origin, as a browser’s does', async () => {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url: String(url), method: init.method ?? 'GET', origin: init.headers?.Origin });
    const html = init.method === 'POST' ? '<p>Saved</p>' : '<form method="post" action="/save"><input name="a" value="1"><button>Save</button></form>';
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  };
  const app = createApp({ server: 'https://origin.example', fetch });
  await act(async () => { await app.start(); });
  await act(async () => { app.document.querySelector('button').click(); await settle(); });
  await waitFor(app, () => app.document.body.textContent.includes('Saved'));
  const post = seen.find((r) => r.method === 'POST');
  assert.equal(post.url, 'https://origin.example/save');
  assert.equal(post.origin, 'https://origin.example');
  assert.equal(seen[0].origin, undefined, 'not on a page load');
});

// React Native draws at the end of the tick: what isn't announced in the same tick as the page
// is drawn twice. (The test renderer draws later, so this is what it's told, and when.)
test('a new page is announced to be drawn from the root, once, with its content', async () => {
  const { app, renderer } = await open('/');
  const told = [];
  app.engine.onSheetsChanged = () => told.push([app.state.status, !!app.document.querySelector('tasks-page')]);
  await act(async () => { await app.navigate('/tasks'); });
  assert.deepEqual(told, [['loading', true]]);
  renderer.unmount();
});
