// <video> and <audio>: HTMLMediaElement's state and methods, played by a backend the renderer
// sets (expo-video for video, expo-audio for audio). The element asks the backend for a player
// when it first needs one; the player reports back (time, duration, playing, ended), and the
// element fires the media events a page listens for.

let backend = null;

const resolve = (src) => { try { return new URL(src, globalThis.location?.href ?? 'http://localhost/').href; } catch { return src; } };

/**
 * `createPlayer(element, kind)` → `{ play(), pause(), seek(seconds), set(name, value), release() }`
 * or null. A player reports through `element._mediaReport({ time, duration, playing, ended, error, ready })`.
 */
export function setMediaBackend(next) { backend = next; }

const HAVE_NOTHING = 0;
const HAVE_METADATA = 1;
const HAVE_ENOUGH_DATA = 4;

function mediaError(code, message) {
  return { code, message, MEDIA_ERR_ABORTED: 1, MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3, MEDIA_ERR_SRC_NOT_SUPPORTED: 4 };
}

/** What <video> and <audio> share: mixed into HTMLMediaElement (dom/nodes.js). */
export const mediaElement = {
  _mediaState() {
    return (this._media ??= { paused: true, time: 0, duration: NaN, ended: false, volume: 1, muted: null, rate: 1, readyState: HAVE_NOTHING, error: null, player: null, source: null, pending: [] });
  },
  get src() { const src = this.getAttribute('src'); return src === null ? '' : resolve(src); },
  set src(value) { this.setAttribute('src', value); },
  get currentSrc() {
    if (this.hasAttribute('src')) return this.src;
    const source = [...this.childNodes].find((n) => n.localName === 'source' && n.getAttribute('src'));
    return source ? resolve(source.getAttribute('src')) : '';
  },
  get paused() { return this._mediaState().paused; },
  get ended() { return this._mediaState().ended; },
  get duration() { return this._mediaState().duration; },
  get readyState() { return this._mediaState().readyState; },
  get networkState() { return this.currentSrc ? 1 : 3; },
  get error() { return this._mediaState().error; },
  get seeking() { return false; },
  get currentTime() { return this._mediaState().time; },
  set currentTime(value) {
    const state = this._mediaState();
    state.time = Math.max(0, Number(value) || 0);
    this._player()?.seek(state.time);
    this.dispatchEvent(new (globalThis.Event)('seeking'));
    queueMicrotask(() => { this.dispatchEvent(new (globalThis.Event)('timeupdate')); this.dispatchEvent(new (globalThis.Event)('seeked')); });
  },
  get volume() { return this._mediaState().volume; },
  set volume(value) {
    const n = Number(value);
    if (!(n >= 0 && n <= 1)) throw Object.assign(new Error('The volume is out of range.'), { name: 'IndexSizeError' });
    this._mediaState().volume = n;
    this._player()?.set('volume', n);
    this.dispatchEvent(new (globalThis.Event)('volumechange'));
  },
  get muted() { const state = this._mediaState(); return state.muted ?? this.hasAttribute('muted'); },
  set muted(value) {
    this._mediaState().muted = !!value;
    this._player()?.set('muted', !!value);
    this.dispatchEvent(new (globalThis.Event)('volumechange'));
  },
  get defaultMuted() { return this.hasAttribute('muted'); },
  set defaultMuted(value) { this.toggleAttribute('muted', !!value); },
  get playbackRate() { return this._mediaState().rate; },
  set playbackRate(value) { this._mediaState().rate = Number(value) || 1; this._player()?.set('rate', this._mediaState().rate); this.dispatchEvent(new (globalThis.Event)('ratechange')); },
  get loop() { return this.hasAttribute('loop'); },
  set loop(value) { this.toggleAttribute('loop', !!value); this._player()?.set('loop', !!value); },
  get autoplay() { return this.hasAttribute('autoplay'); },
  set autoplay(value) { this.toggleAttribute('autoplay', !!value); },
  get controls() { return this.hasAttribute('controls'); },
  set controls(value) { this.toggleAttribute('controls', !!value); },
  get preload() { return this.getAttribute('preload') ?? 'metadata'; },
  set preload(value) { this.setAttribute('preload', value); },
  get playsInline() { return this.hasAttribute('playsinline'); },
  set playsInline(value) { this.toggleAttribute('playsinline', !!value); },
  get poster() { return this.getAttribute('poster') ?? ''; },
  set poster(value) { this.setAttribute('poster', value); },
  get buffered() { const end = this._mediaState().duration; return { length: Number.isFinite(end) ? 1 : 0, start: () => 0, end: () => end }; },
  get played() { return this.buffered; },
  get seekable() { return this.buffered; },
  get videoWidth() { return this._mediaState().width ?? 0; },
  get videoHeight() { return this._mediaState().height ?? 0; },
  canPlayType(type) { return /^(video\/(mp4|webm|quicktime|3gpp)|audio\/(mpeg|mp4|aac|wav|ogg|webm|x-m4a))/.test(String(type)) ? 'maybe' : ''; },

  /** The backend's player for its current source, made when first needed (or null). */
  _player() {
    const state = this._mediaState();
    const source = this.currentSrc;
    if (!source || !backend) return null;
    if (state.player && state.source === source) return state.player;
    state.player?.release();
    state.source = source;
    state.readyState = HAVE_NOTHING;
    state.player = backend.createPlayer(this, this.localName === 'audio' ? 'audio' : 'video');
    if (state.player) {
      state.player.set('volume', state.volume);
      state.player.set('muted', this.muted);
      state.player.set('loop', this.loop);
      if (state.rate !== 1) state.player.set('rate', state.rate);
      this.dispatchEvent(new (globalThis.Event)('loadstart'));
    }
    return state.player;
  },
  load() {
    const state = this._mediaState();
    state.player?.release();
    state.player = null;
    state.source = null;
    state.time = 0;
    state.ended = false;
    state.readyState = HAVE_NOTHING;
    if (!state.paused) { state.paused = true; this.dispatchEvent(new (globalThis.Event)('pause')); }
    this.dispatchEvent(new (globalThis.Event)('emptied'));
    if (this.autoplay) this.play().catch(() => {});
    else this._player();
  },
  play() {
    const state = this._mediaState();
    const player = this._player();
    if (!player) {
      const error = Object.assign(new Error(this.currentSrc ? 'Playing media needs expo-video or expo-audio.' : 'There is nothing to play.'), { name: 'NotSupportedError' });
      return Promise.reject(error);
    }
    if (state.ended) { state.ended = false; state.time = 0; player.seek(0); }
    player.play();
    if (state.paused) {
      state.paused = false;
      this.dispatchEvent(new (globalThis.Event)('play'));
    }
    return new Promise((resolve, reject) => {
      if (state.readyState >= HAVE_ENOUGH_DATA) { queueMicrotask(() => this.dispatchEvent(new (globalThis.Event)('playing'))); resolve(); return; }
      state.pending.push({ resolve, reject });
    });
  },
  pause() {
    const state = this._mediaState();
    // (Paused, and a play() still waiting told so, before the player reports anything.)
    const was = state.paused;
    state.paused = true;
    for (const { reject } of state.pending.splice(0)) reject(Object.assign(new Error('The play() request was interrupted by a call to pause().'), { name: 'AbortError' }));
    state.player?.pause();
    if (!was) this.dispatchEvent(new (globalThis.Event)('pause'));
  },
  fastSeek(time) { this.currentTime = time; },

  /** What the player reports: the element's state brought up to date, and its events fired. */
  _mediaReport({ time, duration, playing, ended, error, ready, width, height }) {
    const state = this._mediaState();
    const fire = (type) => this.dispatchEvent(new (globalThis.Event)(type));
    if (error) {
      state.error = mediaError(4, String(error.message ?? error));
      state.readyState = HAVE_NOTHING;
      fire('error');
      for (const { reject } of state.pending.splice(0)) reject(Object.assign(new Error(state.error.message), { name: 'NotSupportedError' }));
      return;
    }
    if (width !== undefined) { state.width = width; state.height = height; }
    if (duration !== undefined && duration !== state.duration && Number.isFinite(duration) && duration > 0) {
      state.duration = duration;
      if (state.readyState < HAVE_METADATA) { state.readyState = HAVE_METADATA; fire('durationchange'); fire('loadedmetadata'); }
      else fire('durationchange');
    }
    if (ready && state.readyState < HAVE_ENOUGH_DATA) {
      state.readyState = HAVE_ENOUGH_DATA;
      fire('loadeddata');
      fire('canplay');
      fire('canplaythrough');
      if (!state.paused) fire('playing');
      for (const { resolve } of state.pending.splice(0)) resolve();
    }
    if (time !== undefined && Math.abs(time - state.time) > 0.001) { state.time = time; fire('timeupdate'); }
    if (playing === false && !state.paused && !ended) { state.paused = true; fire('pause'); }
    if (ended && !state.ended) {
      if (this.loop) { state.time = 0; this._player()?.seek(0); this._player()?.play(); return; }
      state.ended = true;
      state.paused = true;
      fire('pause');
      fire('ended');
    }
  },
};
