import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { Readable } from 'node:stream';
import { createSyncServer, memoryLog, allowAnyone } from '../src/server.js';
import { backends, binaryPath, startBinary } from './backends.js';

const change = (field, value, clock = '000000000000001-00000-dev1') => ({ collection: 'tasks', key: 't1', field, value, clock });
/** A device whose clock runs 30 s ahead of the server's: inside maxSkew, so its changes are taken. */
const AHEAD = `${String(Date.now() + 30_000).padStart(15, '0')}-00003-fast`;
const push = (sync, changes, headers = {}) =>
  sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'POST', body: JSON.stringify({ changes }), headers: { 'content-type': 'application/json', ...headers } }));
const pull = async (sync, since = 0) => (await sync.fetch(new Request(`http://localhost/_zb/sync/pull?since=${since}`))).json();

/** The stream's next event, or a failure after two seconds (a test fails rather than hangs). */
const soon = (stream) => Promise.race([stream.next(), new Promise((_, reject) => setTimeout(() => reject(new Error('no event within 2 s')), 2000).unref())]);

for (const backend of backends) {
test(`${backend.name}: changes come back out in order, after a cursor`, async () => {
  const sync = await backend.start();
  assert.equal((await push(sync, [change('title', 'a'), change('done', true)])).status, 200);
  assert.equal((await push(sync, [change('title', 'b', '000000000000002-00000-dev2')])).status, 200);
  const all = await pull(sync);
  assert.deepEqual(all.changes.map((c) => c.value), ['a', true, 'b']);
  assert.equal(all.cursor, 3);
  assert.deepEqual((await pull(sync, 2)).changes.map((c) => c.value), ['b']);
  sync.close();
});

test(`${backend.name}: a page on one of \`origins\` writes and reads from its own site, and no other site does`, async () => {
  const app = 'https://app.example';
  const sync = await backend.start({ origins: [app] });
  // What a browser sends from another site: Sec-Fetch-Site and Origin both.
  const from = (origin) => ({ origin, 'sec-fetch-site': 'cross-site' });
  const allowedTo = (response) => response.headers.get('access-control-allow-origin');

  const pushed = await push(sync, [change('title', 'from the app')], from(app));
  assert.equal(pushed.status, 200);
  assert.equal(allowedTo(pushed), app);
  assert.match(pushed.headers.get('vary') ?? '', /origin/i);
  const joined = await sync.fetch(new Request('http://localhost/_zb/sync/presence', { method: 'POST', body: JSON.stringify({ room: 'tasks/t1', peer: 'p1', state: null }), headers: { 'content-type': 'application/json', ...from(app) } }));
  assert.notEqual(joined.status, 403);
  assert.equal(allowedTo(joined), app);
  // It may read what it's sent: a pull, and the live stream.
  const read = await sync.fetch(new Request('http://localhost/_zb/sync/pull?since=0', { headers: from(app) }));
  assert.equal(allowedTo(read), app);
  assert.deepEqual((await read.json()).changes.map((c) => c.value), ['from the app']);
  const stop = new AbortController();
  const live = await sync.fetch(new Request('http://localhost/_zb/sync/live?since=0', { headers: from(app), signal: stop.signal }));
  assert.equal(live.status, 200);
  assert.equal(allowedTo(live), app);
  stop.abort();
  await live.body?.cancel().catch(() => {});
  // Before it sends JSON its browser asks, and is told what it may send.
  const asked = await sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'OPTIONS', headers: { ...from(app), 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } }));
  assert.equal(asked.status, 204);
  assert.equal(allowedTo(asked), app);
  assert.match(asked.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(asked.headers.get('access-control-allow-headers') ?? '', /content-type/i);

  // Another site: no write, and nothing its browser would let it read.
  const evil = 'https://evil.example';
  const refused = await push(sync, [change('title', 'from elsewhere')], from(evil));
  assert.equal(refused.status, 403);
  assert.equal(allowedTo(refused), null);
  assert.equal(allowedTo(await sync.fetch(new Request('http://localhost/_zb/sync/pull?since=0', { headers: from(evil) }))), null);
  assert.equal(allowedTo(await sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'OPTIONS', headers: from(evil) }))), null);
  // The server's own pages need none.
  assert.equal(allowedTo(await sync.fetch(new Request('http://localhost/_zb/sync/pull?since=0', { headers: { 'sec-fetch-site': 'same-origin' } }))), null);
  assert.deepEqual((await pull(sync)).changes.map((c) => c.value), ['from the app']);
  sync.close();
});

test(`${backend.name}: malformed changes, cross-site writes and other paths are refused`, async () => {
  const sync = await backend.start();
  assert.equal((await push(sync, [{ collection: 'tasks' }])).status, 400);
  assert.equal((await push(sync, [change('$clocks', {})])).status, 400);
  assert.equal((await push(sync, [change('title', 'x')], { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' })).status, 403);
  assert.equal((await sync.fetch(new Request('http://localhost/_zb/sync/nope'))).status, 404);
  assert.deepEqual((await pull(sync)).changes, []);
  sync.close();
});
}

test('behind a proxy that ends TLS, a page on this host writes without Sec-Fetch-Site, and another site still can\'t', async () => {
  // Node sees http://; the page is https://. Browsers without Sec-Fetch-Site (Safari before 16.4,
  // Firefox before 90) send only Origin: it names this host by https, as the zubra-sync binary takes.
  const sync = createSyncServer({ authorize: allowAnyone });
  const server = createServer(async (req, res) => { if (!(await sync.handle(req, res))) res.writeHead(404).end(); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const host = `127.0.0.1:${server.address().port}`;
  const post = (origin, extra = {}) => fetch(`http://${host}/_zb/sync/push`, { method: 'POST', headers: { 'content-type': 'application/json', origin, ...extra }, body: JSON.stringify({ changes: [change('title', origin)] }) }).then((r) => r.status);
  try {
    assert.equal(await post(`https://${host}`), 200, 'this host, by https');
    assert.equal(await post(`http://${host}`), 200, 'this host, by http');
    assert.equal(await post('https://evil.example'), 403, 'another site');
    assert.equal(await post(`https://${host}.evil.example`), 403, 'a host that only starts with this one');
    assert.equal(await post('https://127.0.0.1:1'), 403, 'this address on another port');
    assert.equal(await post(`https://${host}`, { 'sec-fetch-site': 'cross-site' }), 403, 'Sec-Fetch-Site still decides when it is sent');
    for (const origin of [`https://evil${host}`, `https://sub.${host}`, `ftp://${host}`, 'null', `https://${host}/`]) {
      assert.equal(await post(origin), 403, origin);
    }
    // The proxy says the page is https: an http page of this host is a network attacker's.
    assert.equal(await post(`http://${host}`, { 'x-forwarded-proto': 'https' }), 403, 'this host by http, on an https site');
    assert.equal(await post(`https://${host}`, { 'x-forwarded-proto': 'https' }), 200, 'this host by https, said by the proxy');
  } finally {
    server.close();
  }
});

// Security audit of #435: an http page of this host is what a network attacker can write into an
// https site with no HSTS, and an old browser sends its Origin with the site's cookies.
test('an https request takes this host by https only; Node ending TLS itself is https', async () => {
  const sync = createSyncServer({ authorize: allowAnyone, allowedHosts: ['app.example'] });
  const push = (url, origin) => sync.fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ changes: [change('title', origin)] }) })).then((r) => r.status);
  assert.equal(await push('https://app.example/_zb/sync/push', 'https://app.example'), 200);
  assert.equal(await push('https://app.example/_zb/sync/push', 'http://app.example'), 403);
  // handle() builds an https URL when Node itself ends TLS, as @zubra/actions' adapter does.
  let seen;
  const spy = createSyncServer({ authorize: ({ request }) => ((seen = request.url), true) });
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ changes: [change('title', 'tls')] }))]), {
    method: 'POST', url: '/_zb/sync/push', socket: { encrypted: true },
    headers: { host: 'app.example', 'content-type': 'application/json', origin: 'http://app.example' },
  });
  const res = { statusCode: 0, on() {}, writeHead(status) { this.statusCode = status; return this; }, setHeader() {}, write() { return true; }, end() { return this; } };
  await spy.handle(req, res);
  assert.equal(res.statusCode, 403, 'an http page may not write to an https server');
  req.headers.origin = 'https://app.example';
  const again = Object.assign(Readable.from([Buffer.from(JSON.stringify({ changes: [change('title', 'tls')] }))]), { method: 'POST', url: '/_zb/sync/push', socket: { encrypted: true }, headers: req.headers });
  await spy.handle(again, res);
  assert.equal(res.statusCode, 200);
  assert.match(seen, /^https:\/\/app\.example\//);
});

test('requests outside the mount are not the JavaScript server\'s', async () => {
  assert.equal(await createSyncServer({ authorize: allowAnyone }).fetch(new Request('http://localhost/elsewhere')), null);
});

test('authorize() decides who writes and who sees what', async () => {
  const sync = createSyncServer({ authorize: ({ request, key, write }) => (write ? request.headers.get('x-user') === 'ada' : key !== 'secret') });
  assert.equal((await push(sync, [change('title', 'x')])).status, 403);
  assert.equal((await push(sync, [change('title', 'x')], { 'x-user': 'ada' })).status, 200);
  assert.equal((await push(sync, [{ ...change('title', 'y'), key: 'secret' }], { 'x-user': 'ada' })).status, 200);
  assert.deepEqual((await pull(sync)).changes.map((c) => c.key), ['t1']);
});

/** Read server-sent events from a live response, as `{ event, data }`. */
async function* events(response, keys = []) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let at;
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event === 'hello') keys.push(JSON.parse(data).key); // the stream's key for its peer id
      else if (event) yield { event, data: JSON.parse(data) };
    }
  }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
const live = (sync, peer, since = 0, signal, key) => sync.fetch(new Request(`http://localhost/_zb/sync/live?since=${since}&peer=${peer}${key ? `&key=${key}` : ''}`, { signal }));
const say = (sync, message, headers = {}) => sync.fetch(new Request('http://localhost/_zb/sync/presence', { method: 'POST', body: JSON.stringify(message), headers: { 'content-type': 'application/json', ...headers } }));

for (const backend of backends) {
if (backend.name === 'binary') test('binary: a long live backlog streams in order while new changes arrive', { timeout: 30000 }, async () => {
  const sync = await backend.start();
  let stream;
  try {
    for (let batch = 0; batch < 17; batch++) {
      const changes = Array.from({ length: 1000 }, (_, i) => change('title', batch * 1000 + i));
      assert.equal((await push(sync, changes)).status, 200);
    }
    stream = events(await live(sync, 'backlog'));
    const seen = new Set((await soon(stream)).value.data.changes.map((c) => c.value));
    assert.equal((await push(sync, [change('title', 17000)])).status, 200);
    let cursor = 0;
    while (cursor < 17001) {
      const page = (await soon(stream)).value.data;
      for (const item of page.changes) seen.add(item.value);
      cursor = Math.max(cursor, Number(page.cursor));
    }
    assert.equal(seen.size, 17001);
    assert.ok(seen.has(17000));
  } finally {
    await stream?.return();
    sync.close();
  }
});

test(`${backend.name}: live: the backlog, then each push as it happens`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  await push(sync, [change('title', 'before')]);
  const stream = events(await live(sync, 'p1'));
  assert.deepEqual((await stream.next()).value.data.changes.map((c) => c.value), ['before']);
  await push(sync, [change('title', 'after', '000000000000002-00000-dev2')]);
  const next = (await stream.next()).value;
  assert.equal(next.event, 'changes');
  assert.deepEqual(next.data.changes.map((c) => c.value), ['after']);
  assert.equal(next.data.cursor, 2);
  await stream.return();
  sync.close();
});

test(`${backend.name}: presence: reaches the other viewers, not the sender; a dropped connection leaves`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const leaving = new AbortController();
  const theirs = await live(sync, 'p1', 0, leaving.signal);
  const keys = [];
  const p1 = events(theirs, keys);
  await p1.next(); // the (empty) backlog, after hello
  const mine = events(await live(sync, 'p2'));
  await mine.next(); // the (empty) backlog
  assert.equal((await say(sync, { room: 'boards/b1', peer: 'p1', state: { cursor: { x: 1 } }, key: keys[0] })).status, 200);
  assert.deepEqual((await mine.next()).value, { event: 'presence', data: { room: 'boards/b1', peer: 'p1', state: { cursor: { x: 1 } } } });
  // p1's connection drops (a crash, no goodbye): the others hear that it left.
  leaving.abort();
  await p1.return();
  assert.deepEqual((await mine.next()).value, { event: 'presence', data: { room: 'boards/b1', peer: 'p1', state: null } });
  await mine.return();
  sync.close();
});

test(`${backend.name}: signaling reaches only the peer it's for`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const send = (message, headers = {}) =>
    sync.fetch(new Request('http://localhost/_zb/sync/signal', { method: 'POST', body: JSON.stringify(message), headers: { 'content-type': 'application/json', ...headers } }));
  const keys = [];
  const caller = events(await live(sync, 'p1'), keys);
  const target = events(await live(sync, 'p2'));
  const bystander = events(await live(sync, 'p3'));
  await caller.next();
  await target.next();
  await bystander.next();
  const offer = { room: 'boards/b1', from: 'p1', to: 'p2', data: { description: { type: 'offer', sdp: 'v=0' } } };
  assert.equal((await send({ ...offer, key: keys[0] })).status, 200);
  assert.deepEqual((await target.next()).value, { event: 'signal', data: offer }, 'the key is not passed on');
  assert.equal((await send({ ...offer, to: 'p3', key: keys[0] })).status, 200);
  assert.deepEqual((await bystander.next()).value.data.to, 'p3'); // p3's first event is its own, not p2's
  assert.equal((await send({ ...offer, data: 'not an object' })).status, 400);
  assert.equal((await send({ ...offer, to: 'bad peer!' })).status, 400);
  assert.equal((await send(offer, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403);
  await caller.return();
  await target.return();
  await bystander.return();
  sync.close();
});

test(`${backend.name}: a peer id belongs to its live stream: nobody else speaks, leaves or listens as it`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const open = [];
  const track = (stream) => (open.push(stream), stream);
  try {
    const send = (path, message) => sync.fetch(new Request(`http://localhost/_zb/sync/${path}`, { method: 'POST', body: JSON.stringify(message), headers: { 'content-type': 'application/json' } }));
    const keys = [];
    const alice = track(events(await live(sync, 'alice', 0), keys));
    await alice.next();
    const bob = track(events(await live(sync, 'bob')));
    await bob.next();
    const here = { room: 'boards/b1', peer: 'alice', state: { typing: 'hi' } };
    assert.equal((await send('presence', here)).status, 403, 'as alice, without her key');
    assert.equal((await send('presence', { ...here, key: 'f'.repeat(32) })).status, 403, 'with a wrong key');
    assert.equal((await send('presence', { ...here, state: null })).status, 403, 'nor leave for her');
    assert.equal((await send('presence', { ...here, key: keys[0] })).status, 200);
    assert.deepEqual((await soon(bob)).value, { event: 'presence', data: here }, 'her own presence, without the key');
    const offer = { room: 'boards/b1', from: 'alice', to: 'bob', data: { sdp: 'v=0' } };
    assert.equal((await send('signal', offer)).status, 403, 'a signal as alice needs her key');
    assert.equal((await send('signal', { ...offer, from: 'nobody' })).status, 403, 'and comes from a peer with a stream');
    // A second stream can't take alice's id (and with it her signals) without her key.
    assert.equal((await live(sync, 'alice')).status, 409);
    // Her reconnect, with the key, takes over quietly: no goodbye, and the key still works.
    const again = track(events(await live(sync, 'alice', 0, undefined, keys[0])));
    await again.next();
    await alice.return(); // the old connection goes, as a browser's does
    assert.equal((await send('presence', { ...here, state: { typing: 'back' }, key: keys[0] })).status, 200);
    assert.deepEqual((await soon(bob)).value.data.state, { typing: 'back' }, 'bob heard no goodbye in between');
  } finally {
    for (const stream of open) await stream.return().catch(() => {});
    sync.close();
  }
});

test(`${backend.name}: when a stream drops, its peer id waits for its own page: nobody else takes it in the gap`, { timeout: 8000 }, async () => {
  const sync = await backend.start();
  const open = [];
  const track = (stream) => (open.push(stream), stream);
  try {
    const send = (path, message) => sync.fetch(new Request(`http://localhost/_zb/sync/${path}`, { method: 'POST', body: JSON.stringify(message), headers: { 'content-type': 'application/json' } }));
    const keys = [];
    const cut = new AbortController();
    const alice = events(await live(sync, 'alice', 0, cut.signal), keys);
    await alice.next();
    const bob = track(events(await live(sync, 'bob')));
    await bob.next();
    const here = { room: 'boards/b1', peer: 'alice', state: { typing: 'hi' }, key: keys[0] };
    assert.equal((await send('presence', here)).status, 200);
    await soon(bob);
    cut.abort(); // her connection drops, as a phone's does going into a tunnel
    await alice.return().catch(() => {});
    let gone;
    do gone = (await soon(bob)).value; while (gone.data.state !== null);
    assert.equal(gone.data.peer, 'alice', 'her stream is gone: she left the room');
    // Someone asking for her id now gets neither the id nor, with it, the signals sent to her.
    assert.equal((await live(sync, 'alice')).status, 409);
    assert.equal((await send('presence', { ...here, key: undefined })).status, 403, 'nor speaks as her');
    const offer = { room: 'boards/b1', from: 'alice', to: 'bob', data: { sdp: 'v=0' } };
    assert.equal((await send('signal', offer)).status, 403);
    // Her page, coming back with its key, gets it, and the key carries over.
    const back = [];
    track(events(await live(sync, 'alice', 0, undefined, keys[0]), back));
    await open.at(-1).next();
    assert.equal(back[0], keys[0]);
  } finally {
    for (const stream of open) await stream.return().catch(() => {});
    sync.close();
  }
});

test(`${backend.name}: a signal reaches its peer only if that peer's scope has the room`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const open = [];
  const track = (stream) => (open.push(stream), stream);
  try {
    const keys = [];
    const caller = track(events(await sync.fetch(new Request(`http://localhost/_zb/sync/live?since=0&peer=caller&scope=${encodeURIComponent(JSON.stringify({ orders: 'biz-a/' }))}`)), keys));
    await caller.next();
    const other = track(events(await sync.fetch(new Request(`http://localhost/_zb/sync/live?since=0&peer=other&scope=${encodeURIComponent(JSON.stringify({ orders: 'biz-b/' }))}`))));
    await other.next();
    const send = (message) => sync.fetch(new Request('http://localhost/_zb/sync/signal', { method: 'POST', body: JSON.stringify(message), headers: { 'content-type': 'application/json' } }));
    assert.equal((await send({ room: 'orders/biz-a/1', from: 'caller', to: 'other', data: { sdp: 'a' }, key: keys[0] })).status, 200);
    assert.equal((await send({ room: 'orders/biz-b/1', from: 'caller', to: 'other', data: { sdp: 'b' }, key: keys[0] })).status, 200);
    assert.equal((await soon(other)).value.data.room, 'orders/biz-b/1', "biz-a's offer never reached it");
  } finally {
    for (const stream of open) await stream.return().catch(() => {});
    sync.close();
  }
});

test(`${backend.name}: a push carries at most 1000 changes`, async () => {
  const sync = await backend.start();
  try {
    const push = (count) => sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changes: Array.from({ length: count }, (_, i) => ({ collection: 'notes', key: `n${i}`, field: 'x', value: 1, clock: `${String(Date.now() - 5000).padStart(15, '0')}-${String(i % 99999).padStart(5, '0')}-dev1` })) }) })).then((r) => r.status);
    assert.equal(await push(1001), 413);
    assert.equal(await push(1000), 200);
  } finally {
    sync.close();
  }
});

test(`${backend.name}: a page hears nothing of writes outside its scope, not even an empty event`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const open = [];
  try {
    const b = events(await sync.fetch(new Request(`http://localhost/_zb/sync/live?since=0&peer=bpage&scope=${encodeURIComponent(JSON.stringify({ orders: 'biz-b/' }))}`)));
    open.push(b);
    await soon(b); // the backlog
    const push = (key, n) => sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ changes: [{ collection: 'orders', key, field: 'total', value: n, clock: `${String(Date.now() - 1000 + n).padStart(15, '0')}-00000-dev1` }] }) }));
    for (let n = 1; n <= 3; n++) assert.equal((await push(`biz-a/${n}`, n)).status, 200);
    assert.equal((await push('biz-b/1', 9)).status, 200);
    const next = (await soon(b)).value;
    assert.deepEqual(next.data.changes.map((change) => change.key), ['biz-b/1'], "biz-a's three writes sent it nothing at all");
  } finally {
    for (const stream of open) await stream.return().catch(() => {});
    sync.close();
  }
});

test(`${backend.name}: presence: malformed messages are refused`, async () => {
  const sync = await backend.start();
  assert.equal((await say(sync, { room: 'nocollection', peer: 'p1', state: {} })).status, 400);
  assert.equal((await say(sync, { room: 'boards/b1', peer: 'bad peer!', state: {} })).status, 400);
  assert.equal((await say(sync, { room: 'boards/b1', peer: 'p1', state: [1] })).status, 400);
  assert.equal((await say(sync, { room: 'boards/b1', peer: 'p1', state: { big: 'x'.repeat(5000) } })).status, 400);
  assert.equal((await say(sync, { room: 'boards/b1', peer: 'p1', state: {} }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403);
  sync.close();
});

// Security audit 8: a stream keeps its peer's rooms, and a room's name goes to every viewer of it.
// With neither limited, 300 posts of 1 MB room names left the server holding 324 MB.
test(`${backend.name}: presence: a room's name is at most 512 characters, in presence and in signals`, { timeout: 5000 }, async () => {
  const sync = await backend.start();
  const keys = [];
  const mine = events(await live(sync, 'p1'), keys);
  await mine.next();
  const signal = (room) => sync.fetch(new Request('http://localhost/_zb/sync/signal', { method: 'POST', body: JSON.stringify({ room, from: 'p1', to: 'p2', data: { candidate: {} }, key: keys[0] }), headers: { 'content-type': 'application/json' } }));
  const longest = `boards/${'x'.repeat(505)}`; // 512
  try {
    assert.equal((await say(sync, { room: longest, peer: 'p1', state: {}, key: keys[0] })).status, 200);
    assert.equal((await signal(longest)).status, 200);
    assert.equal((await say(sync, { room: `${longest}x`, peer: 'p1', state: {}, key: keys[0] })).status, 400);
    assert.equal((await say(sync, { room: `${longest}x`, peer: 'p1', state: null, key: keys[0] })).status, 400);
    assert.equal((await signal(`${longest}x`)).status, 400);
  } finally {
    await mine.return();
    sync.close();
  }
});

test(`${backend.name}: presence: a viewer is in at most 256 rooms at once`, { timeout: 20000 }, async () => {
  const sync = await backend.start();
  const keys = [];
  const mine = events(await live(sync, 'p1'), keys);
  await mine.next();
  const others = events(await live(sync, 'p2'));
  await others.next();
  const join = (room, state = {}) => say(sync, { room, peer: 'p1', state, key: keys[0] });
  try {
    for (let i = 0; i < 256; i++) {
      assert.equal((await join(`boards/b${i}`)).status, 200, `room ${i}`);
      await soon(others); // read as they come: a stream 64 events behind is closed
    }
    assert.equal((await join('boards/one-more')).status, 400);
    // Refused before anyone is told.
    assert.equal((await join('boards/b0', { again: true })).status, 200, 'a room it is in already');
    assert.deepEqual((await soon(others)).value.data, { room: 'boards/b0', peer: 'p1', state: { again: true } });
    // Leaving one makes room for another.
    assert.equal((await join('boards/b1', null)).status, 200);
    assert.equal((await join('boards/one-more')).status, 200);
    assert.equal((await join('boards/and-another')).status, 400);
  } finally {
    await mine.return();
    await others.return();
    sync.close();
  }
});
}

test('presence: rooms you may not join are refused (authorize)', async () => {
  const sync = createSyncServer({ authorize: ({ key }) => key !== 'private' });
  assert.equal((await say(sync, { room: 'boards/private', peer: 'p1', state: {} })).status, 403);
});

// ---- the server taking part: authorize's kind, documents(), write() ------------------------

test('authorize() is told what kind of request it is, at every place it is asked', { timeout: 5000 }, async () => {
  let seen = [];
  const sync = createSyncServer({
    authorize: ({ kind, write, collection }) => {
      seen.push(`${kind}:${write}`);
      // Orders are the server's to write, but anyone may be in an order's room.
      return !(collection === 'orders' && kind === 'change');
    },
  });
  const step = async (what) => {
    seen = [];
    await what();
    return seen;
  };
  // A refused push: asked once, as a change.
  assert.deepEqual(await step(async () => assert.equal((await push(sync, [{ ...change('status', 'delivered'), collection: 'orders' }])).status, 403)), ['change:true']);
  // An accepted push with nobody listening: a change, and no reads.
  assert.deepEqual(await step(() => push(sync, [change('title', 'x')])), ['change:true']);
  // A live page's backlog: each change it would be sent is a read.
  let stream;
  assert.deepEqual(await step(async () => { stream = events(await live(sync, 'p1')); await stream.next(); }), ['read:false']);
  // A push with that page listening: the change, then a read for the page it's sent to.
  assert.deepEqual(await step(async () => { await push(sync, [change('title', 'y', '000000000000002-00000-dev1')]); await stream.next(); }), ['change:true', 'read:false']);
  // Joining a room: presence, then a read for the other page it's shown to.
  assert.deepEqual(await step(async () => { assert.equal((await say(sync, { room: 'orders/o1', peer: 'p2', state: { looking: 'driver' } })).status, 200); await stream.next(); }), ['presence:true', 'read:false']);
  // A pull: a read per document (both changes are to one), asked once.
  assert.deepEqual(await step(() => pull(sync)), ['read:false']);
  await stream.return();
});

test('documents(): every document as the devices merge it, from the log and kept current', async () => {
  const sync = createSyncServer({ authorize: allowAnyone });
  await push(sync, [change('title', 'first'), change('done', false)]);
  await push(sync, [change('title', 'stale', '000000000000000-00000-old')]); // earlier clock: loses
  const docs = await sync.documents();
  assert.deepEqual(docs.get('tasks', 't1'), { title: 'first', done: false });
  await push(sync, [change('done', true, '000000000000009-00000-dev2')]);
  assert.deepEqual(docs.get('tasks', 't1'), { title: 'first', done: true }, 'kept current');
  assert.deepEqual(docs.all('tasks'), [{ key: 't1', title: 'first', done: true }]);
  assert.equal(docs.get('tasks', 'nope'), undefined);
  // A copy: changing what it returns changes nothing.
  docs.get('tasks', 't1').title = 'mutated';
  assert.equal(docs.get('tasks', 't1').title, 'first');
});

test('write(): the server writes to the log and to every live page, and wins over what came before', { timeout: 5000 }, async () => {
  const sync = createSyncServer({ authorize: allowAnyone });
  // A device whose clock runs ahead: the server's next write still comes after it.
  await push(sync, [{ ...change('status', 'placed', AHEAD), collection: 'orders', key: 'o1' }]);
  const stream = events(await live(sync, 'p1'));
  await stream.next(); // the backlog
  const written = await sync.write('orders', 'o1', { status: 'claimed', driver: 'jules' });
  assert.equal(written.length, 2);
  assert.ok(written.every((c) => c.clock > AHEAD && c.clock.endsWith('-server')), written[0].clock);
  const next = (await stream.next()).value;
  assert.equal(next.event, 'changes');
  assert.deepEqual(next.data.changes.map((c) => [c.field, c.value]), [['status', 'claimed'], ['driver', 'jules']]);
  assert.deepEqual((await sync.documents()).get('orders', 'o1'), { status: 'claimed', driver: 'jules' });
  assert.deepEqual((await pull(sync)).changes.map((c) => c.value), ['placed', 'claimed', 'jules']);
  await stream.return();
  await assert.rejects(() => sync.write('orders', 'o1', { $clocks: {} }), /can't be a field name/);
  await assert.rejects(() => sync.write('orders', 'o1', null), /sync\.write/);
});

test('documents() and write(): a check and a write with no await between can\'t be interleaved', async () => {
  const sync = createSyncServer({ authorize: allowAnyone });
  await sync.write('stock', 'squash', { qty: 1 });
  const docs = await sync.documents();
  // Two requests for the last one, at once: each checks, then writes.
  const order = async () => {
    await Promise.resolve(); // whatever came before (parsing the request, …)
    const left = docs.get('stock', 'squash')?.qty ?? 0;
    if (left < 1) return 'sold out';
    const done = sync.write('stock', 'squash', { qty: left - 1 });
    await done;
    return 'ordered';
  };
  assert.deepEqual((await Promise.all([order(), order()])).sort(), ['ordered', 'sold out']);
  assert.equal(docs.get('stock', 'squash').qty, 0);
});

test('documents() is built from a log that already has changes, once, however many ask', async () => {
  const sync = createSyncServer({ authorize: allowAnyone });
  for (let i = 0; i < 7; i++) await push(sync, [change('n', i, `00000000000001${i}-00000-dev1`)]);
  const [a, b] = await Promise.all([sync.documents(), sync.documents()]);
  assert.equal(a, b);
  assert.equal(a.get('tasks', 't1').n, 6);
});

test('the server\'s device name is checked', () => {
  assert.throws(() => createSyncServer({ authorize: allowAnyone, device: 'has space' }), /device/);
});

test('a change that comes in while documents() is first reading the log is in them', async () => {
  // A log whose reads and appends finish when the test says: each read sees the log as it was
  // when it was asked, so a push can land between the build's last read and its end.
  const log = memoryLog();
  const held = [];
  const hold = () => new Promise((release) => held.push(release));
  const gated = {
    async append(changes) { await hold(); return log.append(changes); },
    async after(...args) { const page = await log.after(...args); await hold(); return page; },
  };
  const waitFor = async (n) => { while (held.length < n) await new Promise((r) => setTimeout(r, 1)); };
  await log.append([change('title', 'before')]);
  const sync = createSyncServer({ authorize: allowAnyone, log: gated });
  const building = sync.documents();
  await waitFor(1);
  held.shift()(); // the build's first page: 'before'
  await waitFor(1); // its second read is taken (nothing new yet) and held
  const pushed = push(sync, [{ ...change('title', 'pushed', '000000000000005-00000-dev1'), key: 't2' }]);
  await waitFor(2);
  held.splice(1, 1)[0](); // the push is logged and recorded while the build still holds its last read…
  assert.equal((await pushed).status, 200);
  held.shift()(); // …which then comes back with nothing new, and the build ends
  const docs = await building;
  assert.deepEqual(docs.get('tasks', 't1'), { title: 'before' });
  assert.deepEqual(docs.get('tasks', 't2'), { title: 'pushed' }, 'the push that landed during the build');
});

test("a server that starts on a log writes after every clock in it, without documents() first", async () => {
  const log = memoryLog();
  await log.append([{ ...change('status', 'placed', AHEAD), collection: 'orders', key: 'o1' }]);
  // A restart (or an evicted Durable Object): a new server on the same log.
  const sync = createSyncServer({ authorize: allowAnyone, log });
  const [written] = await sync.write('orders', 'o1', { status: 'claimed' });
  assert.ok(written.clock > AHEAD, written.clock);
  assert.deepEqual((await sync.documents()).get('orders', 'o1'), { status: 'claimed' });
});

test('one append that fails fails only its own push; the next ones are logged', async () => {
  const log = memoryLog();
  let fail = true;
  const flaky = { append: async (changes) => { if (fail) { fail = false; throw new Error('disk full'); } return log.append(changes); }, after: (...args) => log.after(...args) };
  const sync = createSyncServer({ authorize: allowAnyone, log: flaky });
  await assert.rejects(push(sync, [change('title', 'lost')]), /disk full/);
  assert.equal((await push(sync, [change('title', 'kept', '000000000000002-00000-dev1')])).status, 200);
  await sync.write('tasks', 't9', { title: 'also kept' });
  assert.deepEqual((await pull(sync)).changes.map((c) => c.value), ['kept', 'also kept']);
});

test("what the log refuses isn't in the documents: a failed push, and a failed write taken back", async () => {
  const log = memoryLog();
  let fail = 0;
  const flaky = { append: async (changes) => { if (fail) { fail--; throw new Error('disk full'); } return log.append(changes); }, after: (...args) => log.after(...args) };
  const sync = createSyncServer({ authorize: allowAnyone, log: flaky });
  await sync.write('stock', 'eggs', { qty: 3, price: 450 });
  const docs = await sync.documents();
  fail = 1;
  await assert.rejects(push(sync, [{ ...change('qty', 99, `${String(Date.now() + 20_000).padStart(15, '0')}-00000-dev1`), collection: 'stock', key: 'eggs' }]), /disk full/);
  assert.equal(docs.get('stock', 'eggs').qty, 3, 'a push the log refused');
  fail = 1;
  await assert.rejects(sync.write('stock', 'eggs', { qty: 2 }), /disk full/);
  assert.deepEqual(docs.get('stock', 'eggs'), { qty: 3, price: 450 }, 'a write the log refused, taken back');
  fail = 1;
  await assert.rejects(sync.write('stock', 'beans', { qty: 1 }));
  assert.equal(docs.get('stock', 'beans'), undefined, 'a new document taken back entirely');
  await sync.write('stock', 'eggs', { qty: 2 });
  assert.equal(docs.get('stock', 'eggs').qty, 2);
});

test("handle(): a Host header that isn't a host is a 400, and the server keeps answering", { timeout: 10_000 }, async () => {
  const sync = createSyncServer({ log: memoryLog() });
  const server = createServer(async (req, res) => {
    if (await sync.handle(req, res)) return;
    res.end('page');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  server.unref(); // a crash mustn't leave the test run waiting on this server
  const { port } = server.address();
  try {
    const answer = await new Promise((done) => {
      let out = '';
      const socket = connect(port, '127.0.0.1', () => socket.write('GET /_zb/sync/pull HTTP/1.1\r\nHost: a:99999\r\nConnection: close\r\n\r\n'));
      socket.setTimeout(3000, () => socket.destroy());
      socket.on('data', (chunk) => (out += chunk));
      socket.on('close', () => done(out));
    });
    assert.match(answer, /^HTTP\/1\.1 400/);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'page');
    // A Host carrying a path would choose what is answered past the app's check on req.url.
    const pathed = await new Promise((done) => {
      let out = '';
      const socket = connect(port, '127.0.0.1', () => socket.write('GET /_zb/sync/x HTTP/1.1\r\nHost: localhost/_zb/sync/pull?\r\nConnection: close\r\n\r\n'));
      socket.setTimeout(3000, () => socket.destroy());
      socket.on('data', (chunk) => (out += chunk));
      socket.on('close', () => done(out));
    });
    assert.match(pathed, /^HTTP\/1\.1 400/);
  } finally {
    server.close();
  }
});

test('a push is at most maxBytes and maxChanges, refused before anyone is asked', async () => {
  let asked = 0;
  const sync = createSyncServer({ log: memoryLog(), authorize: () => (asked++, true), maxBytes: 4096, maxChanges: 3 });
  const body = (text) => sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: text })).then((r) => r.status);
  assert.equal(await body(JSON.stringify({ changes: [change('title', 'x'.repeat(5000))] })), 413, 'declared length over');
  const stream = new ReadableStream({ start(controller) { for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(1000))); controller.close(); } });
  assert.equal((await sync.fetch(new Request('http://localhost/_zb/sync/push', { method: 'POST', body: stream, duplex: 'half' }))).status, 413, 'streamed past the limit');
  const four = Array.from({ length: 4 }, (_, i) => change('title', String(i), `00000000000000${i + 1}-00000-dev1`));
  assert.equal(await body(JSON.stringify({ changes: four })), 413, 'too many changes');
  assert.equal(asked, 0, 'authorize never asked');
  assert.equal(await body(JSON.stringify({ changes: four.slice(0, 3) })), 200);
  const presence = await sync.fetch(new Request('http://localhost/_zb/sync/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room: 'tasks/t1', peer: 'abcdefgh', state: { x: 'y'.repeat(5000) } }) }));
  assert.equal(presence.status, 413, 'presence too');
});

test('handle(): a body that says it is past maxBytes is refused before it is read', { timeout: 20_000 }, async () => {
  const sync = createSyncServer({ log: memoryLog(), authorize: allowAnyone, maxBytes: 1 << 20 });
  const server = createServer(async (req, res) => {
    if (await sync.handle(req, res)) return;
    res.end('page');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  const { port } = server.address();
  try {
    // Says 100 MB, sends ten bytes and waits: the answer can't depend on reading the rest.
    const answer = await new Promise((done) => {
      let out = '';
      const socket = connect(port, '127.0.0.1', () => socket.write('POST /_zb/sync/push HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100000000\r\n\r\n{"changes"'));
      socket.setTimeout(3000, () => socket.destroy());
      socket.on('data', (chunk) => { out += chunk; socket.destroy(); });
      socket.on('close', () => done(out));
    });
    assert.match(answer, /^HTTP\/1\.1 413/);
    const chunked = new ReadableStream({ start(controller) { for (let i = 0; i < 3; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(1 << 19))); controller.close(); } });
    assert.equal((await fetch(`http://127.0.0.1:${port}/_zb/sync/push`, { method: 'POST', body: chunked, duplex: 'half' })).status, 413, 'and one that turns out longer');
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'page');
  } finally {
    server.close();
  }
});

test('a live stream closed while its backlog is read starts no keep-alive', async () => {
  // A log whose first read waits until the test lets it go.
  const log = memoryLog();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const after = log.after.bind(log);
  log.after = async (...args) => { await gate; return after(...args); };
  const sync = createSyncServer({ log, authorize: allowAnyone, heartbeat: 5 });
  const started = new Set();
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
  globalThis.setInterval = (...args) => { const timer = realSet(...args); started.add(timer); return timer; };
  globalThis.clearInterval = (timer) => { started.delete(timer); realClear(timer); };
  try {
    const cut = new AbortController();
    const response = await live(sync, 'p1', 0, cut.signal);
    cut.abort();
    await response.body.cancel().catch(() => {});
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(started.size, 0, 'an interval is still running for a stream that has gone');
  } finally {
    for (const timer of started) realClear(timer);
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    sync.close?.();
  }
});

// Security audit of #435: the binary read only Origin and Host, so an http page of this host
// (what a network attacker can write into an https site without HSTS) wrote from any browser.
// It decides now as the JavaScript server does: Sec-Fetch-Site first, then Origin.
test('the binary decides a write as the JavaScript server does', { skip: !binaryPath && 'needs the zubra-sync binary' }, async () => {
  const { base, close } = await startBinary(['--open', '--origin', 'https://shop.example']);
  const host = new URL(base).host;
  const post = (headers) => fetch(`${base}/_zb/sync/push`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ changes: [change('title', JSON.stringify(headers))] }) }).then((r) => r.status);
  try {
    assert.equal(await post({}), 200, 'no Origin: not a browser');
    assert.equal(await post({ origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), 200);
    assert.equal(await post({ 'sec-fetch-site': 'none' }), 200);
    assert.equal(await post({ origin: `http://${host}`, 'sec-fetch-site': 'same-site' }), 403, 'an http page of this host, from a browser that says so');
    assert.equal(await post({ origin: `https://${host}`, 'sec-fetch-site': 'cross-site' }), 403);
    assert.equal(await post({ origin: 'https://shop.example', 'sec-fetch-site': 'cross-site' }), 200, 'a listed origin');
    // No Sec-Fetch-Site (Safari before 16.4, Firefox before 90): Origin decides.
    assert.equal(await post({ origin: `https://${host}` }), 200);
    assert.equal(await post({ origin: `http://${host}` }), 200, 'nothing says the page is https');
    assert.equal(await post({ origin: `http://${host}`, 'x-forwarded-proto': 'https' }), 403, 'the proxy says the page is https');
    assert.equal(await post({ origin: `https://${host}`, 'x-forwarded-proto': 'https' }), 200);
    for (const origin of ['https://evil.example', `https://evil${host}`, `https://sub.${host}`, `ftp://${host}`, 'null', `https://${host}/`]) {
      assert.equal(await post({ origin }), 403, origin);
    }
  } finally {
    close();
  }
});
