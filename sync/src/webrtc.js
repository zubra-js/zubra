// Presence device to device: once two viewers of a room have found each other through the
// server, they open a WebRTC data channel and send presence over it directly. On one network the
// traffic stays there; in any case the server stops carrying every pointer move. It still carries
// what a channel can't: introductions (a newcomer's first presence), goodbyes, the signaling to
// open a channel, and presence to anyone without one. Documents never go this way; their changes
// go through the log, which is what makes them durable.
//
// Turned on by connect({ webrtc: true }) or connect({ webrtc: { iceServers } }). Peers on one
// network need no ICE servers; across networks, give STUN, and TURN for pairs that can't connect
// directly (the app provides it; see docs/sync.md).

/**
 * `signal(room, to, data)` sends signaling through the server. Returns the transport's half:
 * `{ receiveSignal, sawPeer, lostPeer, send(message) → true if every peer in the room got it
 * directly, close }`. `deliver(message)` gets presence that arrives over a channel.
 */
const RETRY = 4000;
// What the server takes of presence, which a channel has to hold to as well (security audit 8):
// a room's name is at most 512 characters and a state 4096 of JSON, so a message is under this.
const MAX_ROOM = 512;
const MAX_MESSAGE = 8192;

export function mesh({ self, signal, deliver, iceServers = [] }) {
  // This tab's peer id: a string, or a function giving the current one.
  const me = typeof self === 'function' ? self : () => self;
  const peers = new Map(); // peer → { connection, channel, rooms: Set }
  const rooms = new Map(); // room → Set of peers seen in it

  const open = (peer) => peers.get(peer)?.channel?.readyState === 'open';

  function link(peer, room, fresh = false) {
    let entry = peers.get(peer);
    // A channel that hasn't opened in a while won't: a signal went missing (the other side's
    // stream was reconnecting) or ICE failed. Start again; the next presence through the server
    // brings us here, on either side.
    if (entry && fresh && !open(peer) && Date.now() - entry.started > RETRY) {
      drop(peer);
      entry = null;
    }
    if (entry) {
      entry.rooms.add(room);
      return entry;
    }
    const connection = new RTCPeerConnection({ iceServers });
    // `rooms`: where the server has shown us this peer (its presence there, or a signal), which is
    // where the server's `authorize` let it be. `told`: the rooms this tab has said its presence
    // in through the server since it met the peer there, so the peer has us in its own `rooms`.
    entry = { connection, channel: null, rooms: new Set([room]), told: new Set(), pending: [], started: Date.now() };
    peers.set(peer, entry);
    connection.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate) signal(room, peer, { candidate: candidate.toJSON() });
    });
    connection.addEventListener('connectionstatechange', () => {
      if (['failed', 'closed'].includes(connection.connectionState)) drop(peer);
    });
    const attach = (channel) => {
      entry.channel = channel;
      channel.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string' || data.length > MAX_MESSAGE) return;
        try {
          const message = JSON.parse(data);
          if (!message || typeof message !== 'object') return;
          // The peer doesn't have us in a room we sent it presence for (it missed what we said
          // through the server): the next presence there goes through the server again.
          if (typeof message.unknown === 'string') return void entry.told.delete(message.unknown);
          // Only presence, only from the peer on this channel, and only what the server would
          // have passed on: a state that is an object or null, in a room the server showed us
          // this peer in. A channel is opened for one room; without this, a peer met there could
          // appear among the viewers of any other room this tab has open, whatever the app's
          // `authorize` says of that room, with a state of any size.
          const { room, state } = message;
          if (message.peer !== peer || typeof room !== 'string' || room.length > MAX_ROOM) return;
          if (state !== null && (typeof state !== 'object' || Array.isArray(state))) return;
          if (!entry.rooms.has(room)) {
            try { channel.send(JSON.stringify({ unknown: room })); } catch {}
            return;
          }
          deliver({ room, peer, state });
        } catch {}
      });
      channel.addEventListener('close', () => drop(peer));
    };
    connection.addEventListener('datachannel', ({ channel }) => attach(channel));
    // One side starts: the lower id. Both know both ids, so they agree without talking.
    if (me() < peer) {
      attach(connection.createDataChannel('presence', { ordered: false, maxRetransmits: 0 }));
      connection
        .createOffer()
        .then((offer) => connection.setLocalDescription(offer))
        .then(() => signal(room, peer, { description: connection.localDescription.toJSON() }))
        .catch(() => drop(peer));
    }
    return entry;
  }

  function drop(peer) {
    const entry = peers.get(peer);
    if (!entry) return;
    peers.delete(peer);
    try { entry.connection.close(); } catch {}
  }

  async function receiveSignal({ room, from, data }) {
    if (from === me()) return;
    // A new offer means the other side started again: so do we.
    if (data.description?.type === 'offer' && peers.get(from)?.connection.remoteDescription) drop(from);
    const entry = link(from, room);
    const { connection } = entry;
    try {
      if (data.description) {
        await connection.setRemoteDescription(data.description);
        for (const candidate of entry.pending.splice(0)) await connection.addIceCandidate(candidate);
        if (data.description.type === 'offer') {
          await connection.setLocalDescription(await connection.createAnswer());
          signal(room, from, { description: connection.localDescription.toJSON() });
        }
      } else if (data.candidate) {
        // Candidates can arrive before the description they belong to.
        if (connection.remoteDescription) await connection.addIceCandidate(data.candidate);
        else entry.pending.push(data.candidate);
      }
    } catch {
      drop(from);
    }
  }

  return {
    receiveSignal,
    /** A peer's presence arrived through the server: meet it, if we're both here. */
    sawPeer(room, peer, state) {
      if (peer === me()) return;
      if (state === null) {
        const known = rooms.get(room);
        if (known?.delete(peer) && known.size === 0) rooms.delete(room);
        const entry = peers.get(peer);
        entry?.rooms.delete(room);
        if (entry && entry.rooms.size === 0) drop(peer);
        return;
      }
      if (!rooms.has(room)) rooms.set(room, new Set());
      rooms.get(room).add(peer);
      link(peer, room, true);
    },
    /**
     * Send presence over the open channels; true if that reached everyone known in the room. When
     * it's false the caller sends the message through the server (as it does every goodbye), which
     * is how a peer comes to have this tab in the room: a channel takes presence only for rooms the
     * server showed it the sender in. So a peer gets a room's presence directly only after one
     * through the server.
     */
    send(message) {
      const known = rooms.get(message.room);
      let everyone = Boolean(known && known.size);
      const leaving = message.state === null;
      for (const peer of known ?? []) {
        const entry = peers.get(peer);
        if (open(peer) && entry.told.has(message.room) && !leaving) {
          try {
            entry.channel.send(JSON.stringify(message));
          } catch {
            everyone = false;
          }
        } else {
          everyone = false;
        }
      }
      // What goes through the server now reaches every peer known here, or is a goodbye, after
      // which the next presence in the room is an introduction again.
      if (!everyone) for (const peer of known ?? []) {
        if (leaving) peers.get(peer)?.told.delete(message.room);
        else peers.get(peer)?.told.add(message.room);
      }
      return everyone;
    },
    /** The peers there's an open channel to. */
    direct: () => [...peers.keys()].filter(open),
    close() {
      for (const peer of [...peers.keys()]) drop(peer);
    },
  };
}
