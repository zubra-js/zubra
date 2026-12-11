// The WebRTC mesh's bookkeeping: rooms that peers have left are forgotten. (The channels
// themselves are covered in browser.test.js.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryObjects } from 'node:v8';
import { mesh } from '../src/webrtc.js';

/** Enough of RTCPeerConnection for a peer to be met: nothing ever connects. */
class Connection {
  addEventListener() {}
  createDataChannel() { return { addEventListener() {}, readyState: 'connecting' }; }
  createOffer() { return new Promise(() => {}); }
  close() {}
}

test("rooms a peer has left aren't kept, nor rooms only heard leaving", () => {
  const real = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = Connection;
  try {
    const net = mesh({ self: 'me', signal() {}, deliver() {} });
    const count = () => queryObjects(Set, { format: 'count' });
    const before = count();
    for (let i = 0; i < 500; i++) {
      net.sawPeer(`room-${i}`, 'them', { here: true });
      net.sawPeer(`room-${i}`, 'them', null);
      net.sawPeer(`gone-${i}`, 'someone', null); // a goodbye from a room we never saw them in
    }
    const after = count();
    assert.ok(after - before < 20, `${after - before} more Sets after 500 rooms were left`);
    net.close();
  } finally {
    globalThis.RTCPeerConnection = real;
  }
});

/** A connection whose data channel is open at once: what was sent on it, and a way to say things to this side. */
function openChannels() {
  const channels = [];
  class Channel extends EventTarget {
    readyState = 'open';
    sent = [];
    send(text) { this.sent.push(JSON.parse(text)); }
    hear(message) { this.dispatchEvent(Object.assign(new Event('message'), { data: typeof message === 'string' ? message : JSON.stringify(message) })); }
  }
  class Open extends Connection {
    createDataChannel() {
      const channel = new Channel();
      channels.push(channel);
      return channel;
    }
  }
  return { Open, channels };
}

// Security audit 8: the server decides who may be present in a room, and caps a state; a channel
// opened for one room took presence for any room, of any size and shape.
test('a channel takes presence only as the server would pass it on: a room the server showed the peer in, a state that is an object or null, a message no longer than the server takes', () => {
  const real = globalThis.RTCPeerConnection;
  const { Open, channels } = openChannels();
  globalThis.RTCPeerConnection = Open;
  try {
    const delivered = [];
    const net = mesh({ self: 'a-me', signal() {}, deliver: (message) => delivered.push(message) });
    net.sawPeer('docs/shared', 'mallory', { name: 'Mallory' }); // the server's word: she is in this room
    const [channel] = channels;
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: { name: 'Mallory' } });
    assert.deepEqual(delivered, [{ room: 'docs/shared', peer: 'mallory', state: { name: 'Mallory' } }]);
    channel.hear({ room: 'payroll/private', peer: 'mallory', state: { name: 'The auditor' } });
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: { blob: 'x'.repeat(10_000) } });
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: 'a string' });
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: [1] });
    channel.hear({ room: 'docs/shared', peer: 'mallory' });
    channel.hear({ room: `docs/${'x'.repeat(600)}`, peer: 'mallory', state: {} });
    channel.hear({ room: 'docs/shared', peer: 'someone-else', state: {} });
    channel.hear('not json');
    assert.equal(delivered.length, 1, JSON.stringify(delivered.slice(1)).slice(0, 200));
    // Nothing but the fields presence has is handed on.
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: null, extra: 'x' });
    assert.deepEqual(delivered[1], { room: 'docs/shared', peer: 'mallory', state: null });
    // Once the server says she left the room, the channel takes nothing for it.
    net.sawPeer('docs/other', 'mallory', {});
    net.sawPeer('docs/shared', 'mallory', null);
    channel.hear({ room: 'docs/shared', peer: 'mallory', state: {} });
    assert.equal(delivered.length, 2);
    net.close();
  } finally {
    globalThis.RTCPeerConnection = real;
  }
});

test("a room's presence goes through the server once before it goes directly, and again when the peer says it doesn't have us there", () => {
  const real = globalThis.RTCPeerConnection;
  const { Open, channels } = openChannels();
  globalThis.RTCPeerConnection = Open;
  try {
    const net = mesh({ self: 'a-me', signal() {}, deliver() {} });
    net.sawPeer('docs/d1', 'them', {});
    const [channel] = channels;
    const here = { room: 'docs/d1', peer: 'a-me', state: { x: 1 } };
    // The first: the caller sends it through the server, where `authorize` is asked, and the peer
    // hears from the server that we are in the room.
    assert.equal(net.send(here), false);
    assert.deepEqual(channel.sent, []);
    assert.equal(net.send(here), true);
    assert.deepEqual(channel.sent, [here]);
    // The peer never heard it (its stream was reconnecting): it says so, and we start over.
    channel.hear({ room: 'docs/d1', peer: 'them', state: {} });
    channel.hear({ unknown: 'docs/d1' });
    assert.equal(net.send(here), false, 'through the server again');
    assert.equal(net.send(here), true);
    // A goodbye always goes through the server, and the next presence introduces us again.
    assert.equal(net.send({ ...here, state: null }), false);
    assert.equal(net.send(here), false);
    assert.equal(net.send(here), true);
    // Presence for a room the server never showed the peer in is answered with `unknown`.
    channel.sent.length = 0;
    channel.hear({ room: 'docs/elsewhere', peer: 'them', state: {} });
    assert.deepEqual(channel.sent, [{ unknown: 'docs/elsewhere' }]);
    net.close();
  } finally {
    globalThis.RTCPeerConnection = real;
  }
});
