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
  const send = async (post) => { tried.push(post.action); if (!up) throw new TypeError('offline'); return { status: post.action === '/a/2' ? 422 : 303 }; };
  assert.deepEqual(await offline.flush(send), { sent: 0, refused: [], conflicted: [], signedOut: false, left: 3 });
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

// ---- a change made offline isn't sent over one made since ---------------------------------------

/** A task's page on a fake network: its edit form, with a token that's new on every load. */
function taskServer() {
  const net = { up: true, posts: [], title: 'Call Ann', notes: 'Before noon', loads: 0, gone: false, lastNote: '' };
  const page = () => `<!doctype html><html><head></head><body><h1>Task</h1>
    <form method="post" action="/tasks/7"><input type="hidden" name="token" value="t${++net.loads}">
    <input name="title" value="${net.title}"><textarea name="notes">${net.notes}</textarea>
    <select name="who"><option value="me" selected>Me</option><option value="sam">Sam</option></select>
    <label><input type="checkbox" name="urgent" value="yes"> Urgent</label><button>Save</button></form>
    <form method="post" action="/tasks/7/delete" data-offline="never"><button>Delete</button></form>
    <form method="post" action="/log" data-offline="always"><input name="note" value="${net.lastNote}"><button>Log</button></form></body></html>`;
  net.fetch = async (url, init = {}) => {
    if (!net.up) throw new TypeError('Network request failed');
    const { pathname } = new URL(url);
    if (init.method === 'POST') {
      net.posts.push([pathname, String(init.body)]);
      const r = new Response('<p>Saved</p>', { headers: { 'content-type': 'text/html' } });
      Object.defineProperty(r, 'url', { value: new URL('/tasks/7?saved', url).href });
      return r;
    }
    const found = pathname === '/tasks/7' && !net.gone;
    const r = new Response(found ? page() : 'Not found', { status: found ? 200 : 404, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  return net;
}

async function editOffline(net, change) {
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  const form = app.document.querySelector('form');
  change(form);
  await act(async () => { form.querySelector('button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  return app;
}

test('a change made offline is sent when nobody changed the page since, with the page’s fresh token', async () => {
  const net = taskServer();
  const app = await editOffline(net, (form) => { form.elements.find((e) => e.name === 'title').value = 'Call Ann at 3'; });
  net.up = true;
  await act(async () => { await app.flushOffline(); });
  assert.equal(net.posts.length, 1);
  const sent = new URLSearchParams(net.posts[0][1]);
  assert.equal(sent.get('title'), 'Call Ann at 3');
  assert.equal(sent.get('token'), 't2', 'the token from the page as it is now, not the one kept');
  assert.equal(app.state.conflicts, 0);
});

test('a change made offline isn’t sent over one made since: it waits for a look, and Review puts it back over the latest', async () => {
  const net = taskServer();
  const app = await editOffline(net, (form) => { form.elements.find((e) => e.name === 'title').value = 'Call Ann at 3'; });
  net.title = 'Call Bob'; // changed on the web meanwhile
  net.up = true;
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts, [], 'nothing overwritten');
  assert.equal(app.state.conflicts, 1);
  assert.equal(app.state.waiting, 0);
  assert.match(app.state.notice.text, /changed since. Review it before sending/);
  assert.match(offlineLine(app.state), /1 change needs a look before sending/);
  const [held] = await app.conflicts();
  assert.equal(held.why, 'changed');
  await act(async () => { await app.reviewConflict(); await settle(); });
  const title = app.document.querySelector('form').elements.find((e) => e.name === 'title');
  assert.equal(title.defaultValue, 'Call Bob', 'the latest, from the server');
  assert.equal(title.value, 'Call Ann at 3', 'with the change from offline over it, to check and send');
  assert.equal(app.state.conflicts, 0);
  assert.match(app.state.notice.text, /filled in over the latest/);
  await act(async () => { app.document.querySelector('form button').click(); await settle(); });
  await until(() => net.posts.length === 1);
  assert.equal(new URLSearchParams(net.posts[0][1]).get('title'), 'Call Ann at 3', 'sent once a person chose to');
});

test('any field changed since counts, not only the one edited; a page that’s gone holds the change too', async () => {
  const net = taskServer();
  const app = await editOffline(net, (form) => { form.elements.find((e) => e.name === 'title').value = 'New title'; });
  net.notes = 'After lunch';
  net.up = true;
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts, [], 'sending the whole form would put the old notes back');
  const other = taskServer();
  const second = await editOffline(other, (form) => { form.elements.find((e) => e.name === 'urgent').checked = true; });
  other.gone = true;
  other.up = true;
  await act(async () => { await second.flushOffline(); });
  assert.deepEqual(other.posts, []);
  assert.equal((await second.conflicts())[0].why, 'gone');
  await act(async () => { await second.discardConflict((await second.conflicts())[0].id); });
  assert.equal(second.state.conflicts, 0);
});

test('data-offline="never" needs the connection; data-offline="always" is sent without the check', async () => {
  const net = taskServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  const [, remove, log] = app.document.querySelectorAll('form');
  await act(async () => { remove.querySelector('button').click(); await settle(); });
  await until(() => app.state.status === 'error');
  assert.equal(app.state.waiting, 0, 'a delete isn’t kept to happen later');
  await act(async () => { await app.navigate('/tasks/7'); await settle(); }); // (the kept copy, offline)
  log.ownerDocument.querySelectorAll('form')[2].elements.find((e) => e.name === 'note').value = 'Called';
  await act(async () => { app.document.querySelectorAll('form')[2].querySelector('button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  net.lastNote = 'Someone else’s note'; // its own form changed meanwhile
  net.up = true;
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts.map(([path]) => path), ['/log'], 'sent though the page changed: it adds, it doesn’t overwrite');
});

test('offline.never: what the app names (a payment) isn’t kept, and says it needs a connection', async () => {
  const net = taskServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore(), never: /^\/tasks\/\d+$/ } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  await act(async () => { app.document.querySelector('form button').click(); await settle(); });
  await until(() => app.state.status === 'error');
  assert.equal(app.state.waiting, 0);
  assert.match(app.state.error.message, /needs a connection/);
  const byFunction = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore(), never: (path) => path.startsWith('/log') } });
  net.up = true;
  await act(async () => { await byFunction.start(); });
  await act(async () => { await byFunction.navigate('/tasks/7'); await settle(); });
  net.up = false;
  await act(async () => { byFunction.document.querySelectorAll('form')[2].querySelector('button').click(); await settle(); });
  await until(() => byFunction.state.status === 'error');
  assert.equal(byFunction.state.waiting, 0);
});

// ---- who's signed in: X-Zubra-Identity and Clear-Site-Data -----------------------------------------

/** HQ's way: a signed-in page names its person (X-Zubra-Identity); signed out, a page is the sign-in (401). */
function signedServer() {
  const net = { up: true, who: 'u1', posts: [], title: 'Call Ann', clear: null };
  const headers = (extra = {}) => ({ 'content-type': 'text/html', ...(net.who ? { 'x-zubra-identity': net.who } : {}), ...(net.clear ? { 'clear-site-data': net.clear } : {}), ...extra });
  net.fetch = async (url, init = {}) => {
    if (!net.up) throw new TypeError('Network request failed');
    const { pathname } = new URL(url);
    if (!net.who && pathname !== '/sign-in') {
      const r = new Response('<form method="post" action="/sign-in"><input type="password" name="p"></form>', { status: 401, headers: headers() });
      Object.defineProperty(r, 'url', { value: url });
      return r;
    }
    if (init.method === 'POST') {
      net.posts.push([net.who, pathname, String(init.body)]);
      const r = new Response('<p>Saved</p>', { headers: headers() });
      Object.defineProperty(r, 'url', { value: new URL('/tasks/7?saved', url).href });
      return r;
    }
    const r = new Response(`<!doctype html><html><head></head><body><form method="post" action="/tasks/7"><input name="title" value="${net.title}"><button>Save</button></form></body></html>`, { headers: headers() });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  return net;
}

test('signing out lets go of the kept pages: nobody opens your pages offline after you', async () => {
  const net = signedServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.who = null; // signed out (on the web, or the session ended)
  await act(async () => { await app.navigate('/tasks/7'); await settle(); }); // the sign-in page
  net.up = false;
  await act(async () => { await app.navigate('/tasks/7'); });
  assert.equal(app.state.status, 'error', 'the page kept while signed in isn’t shown any more');
});

test('a change made offline waits while nobody is signed in, and goes once the same person is back', async () => {
  const net = signedServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  app.document.querySelector('form').elements.find((e) => e.name === 'title').value = 'Call Ann at 3';
  await act(async () => { app.document.querySelector('form button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  net.up = true;
  net.who = null; // the session ended meanwhile
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts, []);
  assert.equal(app.state.waiting, 1, 'kept, not refused');
  assert.match(app.state.notice.text, /Sign in again to send the change made offline/);
  net.who = 'u1'; // signed in again
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  await until(() => net.posts.length === 1);
  assert.deepEqual(net.posts[0].slice(0, 2), ['u1', '/tasks/7']);
  await until(() => app.state.waiting === 0);
});

test('someone else signing in on the phone: a change made offline is never sent as them', async () => {
  const net = signedServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  await act(async () => { app.document.querySelector('form button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  net.up = true;
  net.who = 'u2';
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  await act(async () => { await app.flushOffline(); });
  assert.deepEqual(net.posts, [], 'nothing sent as u2');
  assert.equal(app.state.waiting, 0);
  assert.match(app.state.notice.text, /by someone else signed in on this phone was let go of/);
});

test('Clear-Site-Data from the server lets go of what it names', async () => {
  const net = signedServer();
  const app = createApp({ server: 'https://hq.example', fetch: net.fetch, offline: { store: memoryStore() } });
  await act(async () => { await app.start(); });
  await act(async () => { await app.navigate('/tasks/7'); await settle(); });
  net.up = false;
  await act(async () => { app.document.querySelector('form button').click(); await settle(); });
  await until(() => app.state.waiting === 1);
  localStorage.setItem('draft', 'x');
  net.up = true;
  net.title = 'changed'; // (so the flush holds it rather than sending it)
  net.clear = '"cache", "storage"';
  await act(async () => { await app.navigate('/'); await settle(); });
  net.clear = null;
  assert.equal(app.state.waiting, 0, 'the posts kept, let go of');
  assert.equal(localStorage.getItem('draft'), null);
  net.up = false;
  await act(async () => { await app.navigate('/tasks/7'); });
  assert.equal(app.state.status, 'error', 'and the pages');
});
