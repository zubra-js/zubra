// Offline: pages kept and shown without a connection, posts kept and sent once it's back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import { act } from 'react-test-renderer';
import { createApp } from '../src/app.js';
import { memoryStore, createOffline } from '../src/offline.js';
import { offlineLine } from '../src/react-native/app.js';

/** A server on a fake network that can be cut. */
function network() {
  const net = { up: true, posts: [], pages: { '/': '<p>Home</p><a href="/tasks">Tasks</a>', '/tasks': '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><p class="t">Tasks</p><form method="post" action="/tasks"><input name="title" value="Call Ann"><button>Add</button></form></body></html>' } };
  net.fetch = async (url, init = {}) => {
    if (!net.up) throw new TypeError('Network request failed');
    const { pathname } = new URL(url);
    if (pathname === '/app.css') return new Response('.t { color: rgb(1, 2, 3); }', { headers: { 'content-type': 'text/css' } });
    if (init.method === 'POST') {
      net.posts.push([pathname, String(init.body), init.headers?.Origin]);
      const r = new Response('<p>Added</p>', { headers: { 'content-type': 'text/html' } });
      Object.defineProperty(r, 'url', { value: new URL('/tasks?added', url).href });
      return r;
    }
    const html = net.pages[pathname];
    const r = new Response(html ?? 'Not found', { status: html ? 200 : 404, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  return net;
}
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); assert.ok(check()); };

test('a page seen before is shown without a connection, its stylesheet too, and says so', async () => {
  const net = network();
  const store = memoryStore();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks'); await settle(); });
  assert.equal(app.state.offline, null);
  // A new launch with no connection.
  net.up = false;
  const later = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store } });
  await act(async () => { await later.start(); });
  await act(async () => { await later.navigate('/tasks'); await settle(); });
  assert.equal(later.state.status, 'ready');
  assert.ok(later.document.querySelector('.t'), 'the page as it was');
  assert.ok(later.state.offline?.since, 'marked offline, with when it was kept');
  const sheets = [...later.document.head.querySelectorAll('style')].map((s) => s.textContent).join('');
  assert.match(sheets, /rgb\(1, 2, 3\)/, 'its stylesheet from the phone');
  assert.match(offlineLine(later.state), /^Offline · this page as of /);
  // One never seen: the error, as before.
  await act(async () => { await later.navigate('/never'); });
  assert.equal(later.state.status, 'error');
});

test('a form posted without a connection is kept, and sent once it’s back', async () => {
  const net = network();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks'); await settle(); });
  net.up = false;
  await act(async () => { app.document.querySelector('button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  assert.equal(app.state.status, 'ready', 'still on the page, not an error');
  assert.match(app.state.notice.text, /kept on the phone/);
  assert.equal(offlineLine(app.state), 'Offline · 1 change waiting to send');
  assert.deepEqual(net.posts, []);
  net.up = true;
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts, [['/tasks', 'title=Call+Ann', 'https://hq.example']], 'sent as it would have been, Origin and all');
  assert.equal(app.state.waiting, 0);
  assert.match(app.state.notice.text, /A change made offline was saved/);
});

test('the outbox sends oldest first, stops while still offline, and lets go of what the server refused', async () => {
  const offline = createOffline(memoryStore());
  for (const n of [1, 2, 3]) await offline.keep({ action: `/a/${n}` });
  const tried = [];
  let up = false;
  const send = async (post) => { tried.push(post.action); if (!up) throw new TypeError('offline'); return post.action === '/a/2' ? 422 : 303; };
  assert.deepEqual(await offline.flush(send), { sent: 0, refused: [], left: 3 });
  up = true;
  const result = await offline.flush(send);
  assert.equal(result.sent, 2);
  assert.deepEqual(result.refused.map((p) => [p.action, p.status]), [['/a/2', 422]]);
  assert.deepEqual(tried, ['/a/1', '/a/1', '/a/2', '/a/3']);
  assert.equal(await offline.waiting(), 0);
});

test('only the last 40 pages are kept', async () => {
  const store = memoryStore();
  const offline = createOffline(store);
  for (let i = 0; i < 45; i++) await offline.savePage(`https://hq.example/p/${i}`, `<p>${i}</p>`, 200);
  assert.equal(await offline.page('https://hq.example/p/0'), null);
  assert.equal((await offline.page('https://hq.example/p/44')).html, '<p>44</p>');
  await offline.savePage('https://hq.example/err', '<p>Oops</p>', 500);
  assert.equal(await offline.page('https://hq.example/err'), null, 'an error page isn’t kept');
});

test('kept in files with expo-file-system (its File and Directory API)', async () => {
  const files = new Map();
  class File {
    constructor(dir, name) { this.path = typeof dir === 'string' ? dir : `${dir.path}/${name}`; }
    get exists() { return files.has(this.path); }
    create() {}
    write(text) { files.set(this.path, text); }
    async text() { return files.get(this.path); }
    delete() { files.delete(this.path); }
  }
  class Directory { constructor(parent, name) { this.path = `${parent.uri ?? parent.path}/${name}`; this.exists = false; } create() { this.exists = true; } }
  const { fileStore } = await import('../src/offline.js');
  const store = fileStore({ File, Directory, Paths: { document: { uri: 'file:///docs' } } });
  const offline = createOffline(store);
  await offline.savePage('https://hq.example/a', '<p>A</p>', 200);
  assert.ok([...files.keys()].every((path) => path.startsWith('file:///docs/zubra-offline/')));
  assert.equal((await createOffline(store).page('https://hq.example/a')).html, '<p>A</p>', 'read back by the next launch');
});
