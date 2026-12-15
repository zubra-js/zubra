// <canvas>, <video>, <audio> and <iframe> as native views, each through an optional library the
// app may have (all are in Expo Go):
//
//   <canvas>   @shopify/react-native-skia   the 2D context draws on a Skia surface, shown here
//   <video>    expo-video                   a VideoView of the element's player
//   <audio>    expo-audio                   played with or without the element on the page
//   <iframe>   react-native-webview         a WebView of its src (or srcdoc)
//   files      expo-file-system             a canvas's blob written to upload; a picked photo read
//
// Without one, the element is the box its size gives it (an <iframe> offers to open its page).

import React from 'react';
import { View, Text, Pressable, Image, Linking } from 'react-native';
import { setCanvasBackend } from '../dom/canvas.js';
import { setMediaBackend } from '../dom/media.js';
import { watch } from '../dom/nodes.js';

const h = React.createElement;

// (Metro's optional dependencies: each require directly in its own try, for a bundle without it.)
const libraries = { skia: null, video: null, audio: null, webview: null, files: null };
try { libraries.skia = require('@shopify/react-native-skia'); } catch { /* none */ }
try { libraries.video = require('expo-video'); } catch { /* none */ }
try { libraries.audio = require('expo-audio'); } catch { /* none */ }
try { libraries.webview = require('react-native-webview'); } catch { /* none */ }
try { libraries.files = require('expo-file-system'); } catch { /* none */ }

/** Use these libraries (tests, or an app that loads them its own way). */
export function useMediaLibraries(next) {
  Object.assign(libraries, next);
  connect();
}

let written = 0;
function fileBackend() {
  const fs = libraries.files;
  if (!fs?.File || !fs?.Paths) return {};
  const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  return {
    read: async (uri) => {
      const file = new fs.File(uri);
      return file.bytes ? await file.bytes() : file.bytesSync();
    },
    write: (bytes, type, name) => {
      // (The name is the page's: only its letters, digits, dots and dashes go in the file's name.)
      const safe = String(name || `upload.${EXTENSIONS[type] ?? 'bin'}`).replace(/[^\w.-]/g, '_').replace(/^\.+/, '').slice(-80) || 'upload';
      const file = new fs.File(fs.Paths.cache, `zubra-${Date.now()}-${written++}-${safe}`);
      file.create?.({ overwrite: true });
      file.write(bytes);
      return file.uri;
    },
  };
}

function connect() {
  const Skia = libraries.skia?.Skia ?? null;
  setCanvasBackend(Skia, fileBackend());
  setMediaBackend({ createPlayer });
}

// ---- players ----------------------------------------------------------------------------------------

/** A player for a <video> (expo-video) or an <audio> (expo-audio), reporting to the element. */
function createPlayer(element, kind) {
  const source = element.currentSrc;
  if (kind === 'audio' && libraries.audio?.createAudioPlayer) return audioPlayer(element, source);
  if (libraries.video?.createVideoPlayer) return videoPlayer(element, source);
  if (libraries.audio?.createAudioPlayer) return audioPlayer(element, source);
  return null;
}

function videoPlayer(element, source) {
  const player = libraries.video.createVideoPlayer({ uri: source });
  player.timeUpdateEventInterval = 0.25;
  const report = (status) => element._mediaReport(status);
  const subscriptions = [
    player.addListener?.('statusChange', ({ status, error }) => {
      if (status === 'error') report({ error: error ?? new Error('The video could not be played.') });
      else if (status === 'readyToPlay') report({ ready: true, duration: player.duration });
    }),
    player.addListener?.('sourceLoad', ({ duration, availableVideoTracks }) => {
      const track = availableVideoTracks?.[0]?.size;
      report({ duration, ...(track ? { width: track.width, height: track.height } : {}) });
    }),
    player.addListener?.('timeUpdate', ({ currentTime }) => report({ time: currentTime })),
    player.addListener?.('playingChange', ({ isPlaying }) => { if (!isPlaying) report({ playing: false }); }),
    player.addListener?.('playToEnd', () => report({ ended: true })),
  ].filter(Boolean);
  element._videoPlayer = player;
  return {
    native: player,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: (seconds) => { player.currentTime = seconds; },
    set: (name, value) => {
      if (name === 'volume') player.volume = value;
      else if (name === 'muted') player.muted = value;
      else if (name === 'loop') player.loop = value;
      else if (name === 'rate') player.playbackRate = value;
    },
    release: () => {
      for (const subscription of subscriptions) subscription.remove?.();
      if (element._videoPlayer === player) element._videoPlayer = null;
      player.release?.();
    },
  };
}

function audioPlayer(element, source) {
  const player = libraries.audio.createAudioPlayer({ uri: source }, { updateInterval: 250 });
  let finished = false;
  const subscription = player.addListener?.('playbackStatusUpdate', (status) => {
    if (status.error) { element._mediaReport({ error: new Error(status.error) }); return; }
    element._mediaReport({
      duration: status.duration,
      ready: status.isLoaded || undefined,
      time: status.currentTime,
      playing: status.playing,
      ended: status.didJustFinish && !finished ? true : undefined,
    });
    finished = !!status.didJustFinish;
  });
  return {
    native: player,
    play: () => { finished = false; player.play(); },
    pause: () => player.pause(),
    seek: (seconds) => player.seekTo(seconds),
    set: (name, value) => {
      if (name === 'volume') player.volume = value;
      else if (name === 'muted') player.muted = value;
      else if (name === 'loop') player.loop = value;
      else if (name === 'rate') player.setPlaybackRate?.(value);
    },
    release: () => { subscription?.remove?.(); player.remove?.() ?? player.release?.(); },
  };
}

connect();

// ---- views --------------------------------------------------------------------------------------------

function useVersion(node) {
  const version = () => node._version ?? 0;
  return React.useSyncExternalStore(React.useCallback((onChange) => watch(node, onChange), [node]), version, version);
}

/** A box's size: its CSS size, or its attributes' (300 × 150 for a canvas, video or iframe by default). */
function sized(node, style, ratio) {
  const out = { ...style };
  const attribute = (name, fallback) => { const n = parseInt(node.getAttribute(name) ?? '', 10); return n >= 0 ? n : fallback; };
  if (out.width === undefined && !(out.flexGrow > 0) && out.alignSelf !== 'stretch') out.width = attribute('width', 300);
  if (out.height === undefined) {
    if (ratio && typeof out.width === 'number') out.height = out.width / ratio;
    else if (ratio && !out.aspectRatio) out.aspectRatio = ratio;
    else if (!ratio) out.height = attribute('height', 150);
  }
  return out;
}

export function CanvasView({ node, style, computed }) {
  useVersion(node);
  const skia = libraries.skia;
  const box = sized(node, style, node.width && node.height ? node.width / node.height : null);
  if (!skia?.Canvas || !node._surface) return h(View, { style: box, accessibilityRole: 'image', accessibilityLabel: node.getAttribute('aria-label') ?? undefined });
  const image = node._snapshot();
  const fit = { contain: 'contain', cover: 'cover', none: 'none', 'scale-down': 'scaleDown' }[computed?.values.get('object-fit')] ?? 'fill';
  return h(View, { style: box, accessibilityRole: 'image', accessibilityLabel: node.getAttribute('aria-label') ?? undefined },
    h(skia.Canvas, { style: { flex: 1 } }, h(skia.Image, { image, x: 0, y: 0, width: box.width ?? node.width, height: box.height ?? node.height, fit })));
}

export function VideoView({ node, style, computed }) {
  useVersion(node);
  const player = node._player?.();
  React.useEffect(() => {
    // `autoplay`: a browser plays it only when it's muted (and so does this).
    if (node.autoplay && node.muted && node.paused) node.play().catch(() => {});
  }, [node, player]);
  const fit = computed?.values.get('object-fit');
  const box = sized(node, style, node.videoWidth && node.videoHeight ? node.videoWidth / node.videoHeight : 16 / 9);
  const native = player?.native;
  const poster = node.poster && node.paused && node.currentTime === 0 ? h(Image, { source: { uri: new URL(node.poster, globalThis.location?.href).href }, resizeMode: fit === 'cover' ? 'cover' : 'contain', style: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } }) : null;
  if (!native || !libraries.video?.VideoView) {
    return h(View, { style: { ...box, backgroundColor: box.backgroundColor ?? 'black' }, accessibilityLabel: node.getAttribute('aria-label') ?? node.getAttribute('title') ?? 'Video' }, poster);
  }
  return h(View, { style: box },
    h(libraries.video.VideoView, {
      player: native, style: { flex: 1 }, nativeControls: node.controls, allowsFullscreen: true, allowsPictureInPicture: false,
      contentFit: fit === 'cover' ? 'cover' : fit === 'fill' ? 'fill' : 'contain',
    }),
    poster);
}

const clock = (seconds) => (Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '0:00');

/** An <audio controls>: a play/pause button and the time (one without controls isn't drawn). */
export function AudioView({ node, style, text }) {
  useVersion(node);
  const [, redraw] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    const events = ['play', 'pause', 'timeupdate', 'durationchange', 'ended'];
    for (const type of events) node.addEventListener(type, redraw);
    if (node.autoplay && node.paused) node.play().catch(() => {});
    return () => { for (const type of events) node.removeEventListener(type, redraw); };
  }, [node]);
  if (!node.controls) return null;
  const playing = !node.paused;
  return h(View, { style: { flexDirection: 'row', alignItems: 'center', minHeight: 44, minWidth: 220, paddingHorizontal: 12, borderRadius: 22, backgroundColor: 'rgb(241, 243, 244)', ...style } },
    h(Pressable, { accessibilityRole: 'button', accessibilityLabel: playing ? 'Pause' : 'Play', hitSlop: 8, onPress: () => (playing ? node.pause() : node.play().catch(() => {})) },
      h(Text, { style: { fontSize: 18, width: 28, color: text?.color ?? 'black' } }, playing ? '❚❚' : '▶')),
    h(Text, { style: { marginLeft: 8, fontVariant: ['tabular-nums'], color: text?.color ?? 'black' } }, `${clock(node.currentTime)} / ${clock(node.duration)}`));
}

/** Where a sandboxed frame from the app's own site is shown: an origin that belongs to nobody. */
export const SANDBOXED = 'https://sandboxed.invalid/';
const safeURL = (href, base) => { try { return new URL(href, base).href; } catch { return null; } };
const sameOrigin = (a, b) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };
const escapeAttribute = (text) => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function IframeView({ node, style }) {
  useVersion(node);
  const box = sized(node, style, null);
  const src = node.getAttribute('src');
  const srcdoc = node.getAttribute('srcdoc');
  const Web = libraries.webview?.WebView ?? libraries.webview?.default;
  const ref = React.useRef(null);
  React.useEffect(() => {
    node._webview = ref;
    return () => { if (node._webview === ref) node._webview = null; };
  }, [node]);
  const sandbox = node.getAttribute('sandbox');
  const scripts = sandbox === null || /\ballow-scripts\b/.test(sandbox);
  const here = globalThis.location?.href;
  const url = src ? safeURL(src, here) : null;
  // A frame sandboxed without allow-same-origin has an origin of its own in a browser, so its
  // scripts can't act as the page. A WebView shares the app's cookies, so one loaded from the
  // app's own site would run as the signed-in person: its page is fetched here instead and shown
  // at an origin that is nobody's, with a <base> back to where it came from.
  const opaque = sandbox !== null && !/\ballow-same-origin\b/.test(sandbox);
  const ownSite = opaque && (srcdoc !== null || (url !== null && sameOrigin(url, here)));
  const [fetched, setFetched] = React.useState(null);
  React.useEffect(() => {
    if (!Web || !ownSite || srcdoc !== null || !url) return undefined;
    let live = true;
    setFetched(null);
    Promise.resolve().then(() => globalThis.fetch(url)).then((response) => response.text()).then(
      (html) => { if (live) setFetched({ url, html }); },
      () => { if (live) { setFetched({ url, html: '' }); node.dispatchEvent(new (globalThis.Event)('error')); } });
    return () => { live = false; };
  }, [Web, ownSite, srcdoc, url, node]);
  if (!Web) {
    return h(View, { style: { ...box, alignItems: 'center', justifyContent: 'center', borderWidth: box.borderWidth ?? 1, borderColor: box.borderColor ?? 'rgb(204, 204, 204)' } },
      url ? h(Pressable, { accessibilityRole: 'link', onPress: () => Linking.openURL(url) }, h(Text, { style: { color: 'rgb(0, 0, 238)', textDecorationLine: 'underline' } }, node.title || 'Open')) : null);
  }
  let source;
  if (ownSite) {
    const html = srcdoc ?? (fetched?.url === url ? fetched.html : null);
    if (html === null) return h(View, { style: box });
    source = { html: `<base href="${escapeAttribute(srcdoc !== null ? here ?? '' : url)}">${html}`, baseUrl: SANDBOXED };
  } else {
    source = srcdoc !== null ? { html: srcdoc, baseUrl: here } : url ? { uri: url } : { html: '' };
  }
  return h(View, { style: box },
    h(Web, {
      ref, source, style: { flex: 1, backgroundColor: 'transparent' }, javaScriptEnabled: scripts, originWhitelist: ['*'],
      thirdPartyCookiesEnabled: false,
      // Nor can it go back to being the app's site: a load of a page there, in the frame, is refused.
      onShouldStartLoadWithRequest: ownSite ? (request) => !sameOrigin(request.url, here) : undefined,
      // (Its own links stay in it, as an iframe's do; a target=_top one goes to the app.)
      setSupportMultipleWindows: false, mediaPlaybackRequiresUserAction: true, allowsInlineMediaPlayback: true,
      accessibilityLabel: node.title || undefined,
      onLoadEnd: () => node.dispatchEvent(new (globalThis.Event)('load')),
      onError: () => node.dispatchEvent(new (globalThis.Event)('error')),
      onMessage: (event) => {
        // The page's postMessage(): a message event on the window, from this frame.
        const MessageEvent = globalThis.MessageEvent ?? globalThis.Event;
        const message = new MessageEvent('message');
        let data = event.nativeEvent.data;
        try { data = JSON.parse(data); } catch { /* text */ }
        // Its origin is the page's that sent it, wherever the frame has gone since it opened.
        let origin = 'null';
        try { origin = event.nativeEvent.url ? new URL(event.nativeEvent.url).origin : 'null'; } catch { origin = 'null'; }
        if (opaque || srcdoc !== null || origin === 'null' || /^(about|data|blob):/.test(event.nativeEvent.url ?? '')) origin = 'null';
        Object.defineProperties(message, { data: { value: data }, source: { value: node.contentWindow }, origin: { value: origin } });
        globalThis.window?.dispatchEvent?.(message);
      },
    }));
}
