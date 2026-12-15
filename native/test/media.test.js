// <video>, <audio> and <iframe>, through stand-ins for expo-video, expo-audio and react-native-webview
// with their APIs' shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { useMediaLibraries, SANDBOXED } from '../src/react-native/media.js';
import { StyleEngine } from '../src/style/index.js';

/** A player as expo-video's createVideoPlayer or expo-audio's createAudioPlayer makes one. */
function fakePlayer(source) {
  const listeners = new Map();
  const player = {
    source, playing: false, currentTime: 0, volume: 1, muted: false, loop: false, playbackRate: 1, released: false, seeks: [],
    play() { this.playing = true; },
    pause() { this.playing = false; this.emit('playingChange', { isPlaying: false }); this.emit('playbackStatusUpdate', { playing: false, currentTime: this.currentTime, duration: 30, isLoaded: true }); },
    seekTo(seconds) { this.seeks.push(seconds); this.currentTime = seconds; },
    setPlaybackRate(rate) { this.playbackRate = rate; },
    release() { this.released = true; },
    remove() { this.released = true; },
    addListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); return { remove: () => {} }; },
    emit(type, payload) { for (const listener of listeners.get(type) ?? []) listener(payload); },
  };
  return player;
}
const made = [];
const VideoViewStub = (props) => React.createElement('NativeVideoView', props);
const WebViewStub = React.forwardRef((props, ref) => {
  React.useImperativeHandle(ref, () => ({ injectJavaScript: (code) => made.push(['inject', code]) }));
  return React.createElement('NativeWebView', props);
});
useMediaLibraries({
  video: { createVideoPlayer: (source) => { const p = fakePlayer(source); made.push(['video', p]); return p; }, VideoView: VideoViewStub },
  audio: { createAudioPlayer: (source) => { const p = fakePlayer(source); made.push(['audio', p]); return p; } },
  webview: { WebView: WebViewStub },
});

async function page(html) {
  document.head.replaceChildren();
  document.body.innerHTML = html;
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  return renderer;
}

test('new Audio(url).play(): played by expo-audio with the element nowhere on the page, its events as a browser fires them', async () => {
  made.length = 0;
  const audio = new Audio('/sounds/ding.mp3');
  const events = [];
  for (const type of ['play', 'playing', 'loadedmetadata', 'timeupdate', 'pause', 'ended']) audio.addEventListener(type, () => events.push(type));
  const playing = audio.play();
  const [[kind, player]] = made;
  assert.equal(kind, 'audio');
  assert.equal(player.source.uri, new URL('/sounds/ding.mp3', location.href).href);
  assert.ok(player.playing);
  assert.equal(audio.paused, false);
  player.emit('playbackStatusUpdate', { isLoaded: true, duration: 30, currentTime: 0, playing: true });
  await playing;
  player.emit('playbackStatusUpdate', { isLoaded: true, duration: 30, currentTime: 12.5, playing: true });
  assert.equal(audio.currentTime, 12.5);
  assert.equal(audio.duration, 30);
  player.emit('playbackStatusUpdate', { isLoaded: true, duration: 30, currentTime: 30, playing: false, didJustFinish: true });
  assert.ok(audio.ended && audio.paused);
  assert.deepEqual(events, ['play', 'loadedmetadata', 'playing', 'timeupdate', 'timeupdate', 'pause', 'ended']);
  audio.currentTime = 3;
  assert.deepEqual(player.seeks, [3]);
  audio.volume = 0.5;
  assert.equal(player.volume, 0.5);
  assert.throws(() => { audio.volume = 2; }, { name: 'IndexSizeError' });
});

test('pause() before it starts rejects play(), as in a browser', async () => {
  const audio = new Audio('/a.mp3');
  const playing = audio.play();
  audio.pause();
  await assert.rejects(playing, { name: 'AbortError' });
});

test('a <video> is a VideoView of its player, sized by its attributes; muted autoplay plays', async () => {
  made.length = 0;
  const renderer = await page('<video src="/clip.mp4" width="320" height="180" controls autoplay muted playsinline poster="/poster.jpg"></video>');
  const view = renderer.root.findAll((n) => n.type === 'NativeVideoView')[0];
  const [, player] = made.find(([kind]) => kind === 'video');
  assert.equal(view.props.player, player);
  assert.equal(view.props.nativeControls, true);
  assert.ok(player.playing, 'autoplay (muted)');
  assert.equal(player.muted, true);
  const box = view.parent.parent.props.style;
  assert.equal(box.width, 320);
  renderer.unmount();
});

test('<audio controls> draws a play button; without controls it isn’t drawn', async () => {
  const renderer = await page('<audio src="/a.mp3" controls></audio><audio src="/b.mp3"></audio>');
  const buttons = renderer.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Play' && n.props.onPress);
  assert.equal(buttons.length, 1);
  await act(async () => { buttons[0].props.onPress(); await settle(); });
  assert.equal(document.querySelector('audio').paused, false);
  renderer.unmount();
});

test('an <iframe> is a WebView of its page; load fires, and postMessage goes both ways', async () => {
  made.length = 0;
  const renderer = await page('<iframe src="/preview/1" title="Preview" sandbox="allow-scripts allow-same-origin" style="width: 100%; height: 300px"></iframe>');
  const frame = document.querySelector('iframe');
  const web = renderer.root.findAll((n) => n.type === 'NativeWebView')[0];
  assert.equal(web.props.source.uri, new URL('/preview/1', location.href).href);
  assert.equal(web.props.javaScriptEnabled, true);
  let loaded = false;
  frame.addEventListener('load', () => { loaded = true; });
  web.props.onLoadEnd();
  assert.ok(loaded);
  const messages = [];
  window.addEventListener('message', (event) => messages.push([event.data, event.source === frame.contentWindow]));
  const origins = [];
  window.addEventListener('message', (event) => origins.push(event.origin));
  web.props.onMessage({ nativeEvent: { data: '{"height":420}', url: 'https://builder.example/preview/1' } });
  assert.deepEqual(messages, [[{ height: 420 }, true]]);
  web.props.onMessage({ nativeEvent: { data: 'hi', url: 'https://elsewhere.example/page' } });
  assert.deepEqual(origins, ['https://builder.example', 'https://elsewhere.example'], 'the origin of the page that sent it, where the frame went since');
  frame.contentWindow.postMessage({ theme: 'dark' }, 'https://builder.example');
  const code = made.filter(([kind]) => kind === 'inject').pop()[1];
  assert.match(code, /var o="https:\/\/builder\.example";if\(o==='\*'\|\|location\.origin===o\)/, 'only to that origin');
  assert.match(code, /data:\{"theme":"dark"\}/);
  // The script the page's data goes into: as JSON, it can't break out of its place.
  frame.contentWindow.postMessage('</script>"); alert(1); ("', '*');
  const second = made.filter(([kind]) => kind === 'inject').pop()[1];
  assert.ok(second.includes(JSON.stringify('</script>"); alert(1); ("')));
  assert.throws(() => frame.contentWindow.postMessage('x', 'not a url'), { name: 'SyntaxError' });
  renderer.unmount();
  const sandboxed = await page('<iframe srcdoc="<p>Hi</p>" sandbox></iframe>');
  const doc = sandboxed.root.findAll((n) => n.type === 'NativeWebView')[0];
  assert.equal(doc.props.source.html, `<base href="${location.href}"><p>Hi</p>`);
  assert.equal(doc.props.source.baseUrl, SANDBOXED, 'a sandboxed srcdoc has no origin of the page’s either');
  assert.equal(doc.props.javaScriptEnabled, false, 'a sandbox without allow-scripts runs none');
  sandboxed.unmount();
});

test('a frame from the app’s own site, sandboxed without allow-same-origin, is shown at an origin that is nobody’s: its scripts can’t act as the signed-in person', async () => {
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { fetched.push(String(url)); return { text: async () => '<p>A client site</p><script>fetch("/clients")</script>' }; };
  try {
    const renderer = await page('<iframe src="/builder/preview/tok/" sandbox="allow-scripts"></iframe>');
    await act(async () => { await settle(); await new Promise((resolve) => setTimeout(resolve, 0)); await settle(); });
    const web = renderer.root.findAll((n) => n.type === 'NativeWebView')[0];
    const url = new URL('/builder/preview/tok/', location.href).href;
    assert.deepEqual([...new Set(fetched)], [url], 'its page comes through the app, as a browser loads the frame');
    assert.equal(web.props.source.uri, undefined, 'not loaded at the app’s own origin');
    assert.equal(web.props.source.baseUrl, SANDBOXED);
    assert.equal(web.props.source.html, `<base href="${url}"><p>A client site</p><script>fetch("/clients")</script>`);
    assert.equal(web.props.thirdPartyCookiesEnabled, false);
    assert.equal(web.props.onShouldStartLoadWithRequest({ url }), false, 'nor can it go back to being the site');
    assert.equal(web.props.onShouldStartLoadWithRequest({ url: 'https://cdn.example/x.js' }), true);
    const origins = [];
    window.addEventListener('message', (event) => origins.push(event.origin));
    web.props.onMessage({ nativeEvent: { data: 'hi', url: SANDBOXED } });
    assert.deepEqual(origins, ['null'], 'its messages come from no origin, as a browser says');
    renderer.unmount();
    // Someone else's site keeps its own origin: the WebView's cookies there aren't the app's.
    const other = await page('<iframe src="https://maps.example/embed" sandbox="allow-scripts"></iframe>');
    assert.equal(other.root.findAll((n) => n.type === 'NativeWebView')[0].props.source.uri, 'https://maps.example/embed');
    other.unmount();
  } finally { globalThis.fetch = realFetch; }
});

test('a file name from the page can’t leave the cache folder', async () => {
  const written = [];
  class FsFile { constructor(dir, name) { this.uri = `${dir.uri}/${name}`; written.push(name); } create() {} write() {} }
  useMediaLibraries({ files: { File: FsFile, Paths: { cache: { uri: 'file:///cache' } } } });
  const blob = new File([new Uint8Array([1, 2, 3])], '../../../files/secret.db', { type: 'image/jpeg' });
  assert.ok(blob.uri.startsWith('file:///cache/') && !blob.uri.slice('file:///cache/'.length).includes('/'), `${blob.uri}: directly in the cache folder`);
  assert.match(written.pop(), /^zubra-\d+-\d+-_.._.._files_secret\.db$/);
});

test('a link off the site opens only the kinds meant for people: the web, mail, calls, texts and maps', async () => {
  const { openExternal } = await import('../src/react-native/app.js');
  const { Linking } = await import('react-native');
  Linking.opened.length = 0;
  for (const url of ['https://example.com/', 'mailto:a@b.example', 'tel:+13045550100', 'sms:+13045550100', 'geo:39.4,-79.4', 'intent://scan/#Intent;scheme=zxing;end', 'file:///data/data/app/files/x', 'javascript:alert(1)', 'not a url', 'someapp://do-something']) openExternal(url);
  assert.deepEqual(Linking.opened, ['https://example.com/', 'mailto:a@b.example', 'tel:+13045550100', 'sms:+13045550100', 'geo:39.4,-79.4']);
});
