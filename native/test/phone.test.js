// What running on an Android emulator showed, reproduced in Node: focus, the keyboard, scrolling,
// margins, and the boxes pages are laid out in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as ReactNative from 'react-native';
import { DocumentView } from '../src/react-native/render.js';
import { ZubraApp } from '../src/react-native/app.js';
import { createApp } from '../src/app.js';
import { StyleEngine } from '../src/style/index.js';
import { useSvgLibrary } from '../src/react-native/svg.js';
import svgLibrary from 'react-native-svg';

const flat = (style) => [].concat(typeof style === 'function' ? style({ pressed: false }) : style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
const textOf = (instance) => (typeof instance === 'string' ? instance.replace('\u200a', '') : (instance.children ?? []).map(textOf).join(''));

async function draw(css, html) {
  const sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.replaceChildren(sheet);
  document.body.innerHTML = html;
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const all = (type) => renderer.root.findAll((n) => n.type === type);
  return {
    engine, renderer, all,
    text: (t) => all('Text').filter((n) => textOf(n) === t).at(-1),
    /** The style of the view drawn for `id`. */
    style: (id) => flat(renderer.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0].props.style),
    do: (fn) => act(async () => { await fn(); await settle(); }),
  };
}

// ---- changes that must be drawn

test('a change inside an element with no box of its own (display: contents) is drawn', async () => {
  const page = await draw('x-bar { display: contents; }', '<div><x-bar><button>Go to</button></x-bar></div>');
  assert.ok(page.text('Go to'));
  await page.do(() => document.querySelector('button').remove());
  assert.equal(page.text('Go to'), undefined);
  await page.do(() => { document.querySelector('x-bar').innerHTML = '<x-in style="display: contents"><p>Back</p></x-in>'; });
  await page.do(() => { document.querySelector('p').replaceWith('Nested'); });
  assert.ok(page.text('Nested'), 'one inside another');
  page.renderer.unmount();
});

test(':focus styles come and go with the focus', async () => {
  const page = await draw('input { border: 1px solid red; } input:focus { border-color: blue; }', '<input id="a"><input id="b">');
  const box = (id) => flat(page.all('TextInput').find((n) => n.props.testID === id).parent.parent.props.style).borderTopColor;
  await page.do(() => document.getElementById('a').focus());
  assert.deepEqual([box('a'), box('b')], ['rgb(0, 0, 255)', 'rgb(255, 0, 0)']);
  await page.do(() => document.getElementById('b').focus());
  assert.deepEqual([box('a'), box('b')], ['rgb(255, 0, 0)', 'rgb(0, 0, 255)']);
  page.renderer.unmount();
});

// ---- fields

test('moving from one field to the next leaves the next one focused', async () => {
  const page = await draw('', '<input id="a"><input id="b">');
  const field = (id) => page.all('TextInput').find((n) => n.props.testID === id);
  await page.do(() => field('a').props.onFocus());
  const calls = ReactNative.TextInput.calls;
  calls.length = 0;
  // As Android does it: the old field loses the focus, then the new one has it.
  await page.do(() => field('a').props.onBlur());
  await page.do(() => field('b').props.onFocus());
  assert.deepEqual(calls.filter(([what]) => what === 'blur' || what === 'focus'), [], 'the phone moved it: it isn’t told to');
  assert.equal(document.activeElement.id, 'b');
  await page.do(() => document.getElementById('a').focus());
  assert.deepEqual(calls.at(-1), ['focus', 'a'], 'a script’s focus does move the phone’s');
  page.renderer.unmount();
});

test('a field’s box is drawn around it, its padding inside it', async () => {
  const page = await draw('input { padding: 4px 12px; border: 1px solid red; box-shadow: 0 0 2px red; margin: 5px; }', '<input id="a">');
  const input = page.all('TextInput')[0];
  const inside = flat(input.props.style);
  const box = flat(input.parent.parent.props.style);
  assert.equal(inside.paddingLeft, 12);
  assert.equal(inside.borderTopWidth, undefined);
  assert.equal(inside.boxShadow, undefined);
  assert.equal(box.paddingLeft, undefined);
  assert.equal(box.borderTopWidth, 1);
  assert.equal(box.marginTop, 5);
  page.renderer.unmount();
});

test('inputmode picks the keyboard', async () => {
  const page = await draw('', '<input id="a" inputmode="decimal"><input id="b" type="tel"><input id="c" inputmode="none">');
  assert.deepEqual(page.all('TextInput').map((n) => n.props.keyboardType), ['decimal-pad', 'phone-pad', 'default']);
  page.renderer.unmount();
});

test('a select draws its arrow unless the page draws one (appearance: none)', async () => {
  const page = await draw('#b { appearance: none; }', '<select id="a"><option>One</option></select><select id="b"><option>Two</option></select>');
  assert.equal(page.all('Text').filter((n) => textOf(n) === '▾').length, 1);
  page.renderer.unmount();
});

test('a label isn’t announced as a button', async () => {
  const page = await draw('label { display: block; }', '<label for="a">Name</label><input id="a">');
  const label = page.all('Pressable').find((n) => textOf(n) === 'Name');
  assert.equal(label.props.accessibilityRole, undefined);
  page.renderer.unmount();
});

test('submitting a form with a field that’s wrong goes to the field and says why', async () => {
  const page = await draw('', '<form action="/x"><label for="a">Name</label><input id="a" required><input id="b" required><button>Go</button></form>');
  const said = [];
  document._onInvalid = (control, message) => said.push([control.id, message]);
  let sent = 0;
  document.querySelector('form').addEventListener('submit', (event) => { sent++; event.preventDefault(); });
  await page.do(() => document.querySelector('button').click());
  assert.deepEqual(said, [['a', document.getElementById('a').validationMessage]]);
  assert.ok(said[0][1]);
  assert.equal(document.activeElement.id, 'a');
  // One whose component says so itself is left to it.
  document.getElementById('a').addEventListener('invalid', (event) => event.preventDefault());
  await page.do(() => document.querySelector('button').click());
  assert.equal(said.at(-1)[0], 'b');
  document.getElementById('a').value = '1';
  document.getElementById('b').value = '2';
  await page.do(() => document.querySelector('button').click());
  assert.equal(sent, 1);
  document._onInvalid = null;
  page.renderer.unmount();
});

// ---- scrolling and the keyboard

const scrolls = () => ReactNative.Animated.ScrollView.calls.filter(([what]) => what === 'scrollTo').map(([, y]) => y);
const scrolled = (page, y) => page.do(() => page.all('Animated.ScrollView')[0].props.onScroll({ nativeEvent: { contentOffset: { y } } }));

test('the page scrolls to a place or an element, and says where it is', async () => {
  ReactNative.layout.of = (props) => (props.testID === 'far' ? { y: 900, height: 50 } : { y: 0, height: 0 });
  const page = await draw('', '<p>top</p><div id="far">far</div>');
  ReactNative.Animated.ScrollView.calls.length = 0;
  await page.do(() => window.scrollTo(0, 120));
  await page.do(() => window.scrollTo({ top: 200 }));
  assert.deepEqual(scrolls(), [120, 200]);
  await scrolled(page, 333);
  assert.equal(window.scrollY, 333);
  await page.do(() => window.scrollBy(0, 10));
  assert.equal(scrolls().at(-1), 343);
  await page.do(() => document.getElementById('far').scrollIntoView());
  assert.equal(scrolls().at(-1), 892);
  ReactNative.layout.of = () => ({ y: 0, height: 0 });
  page.renderer.unmount();
});

test('the keyboard takes its height off the page, and the field being typed in is brought above it', async () => {
  ReactNative.layout.of = (props) => (flat(props.style).marginTop === 7 ? { y: 700, height: 40 } : { y: 0, height: 0 });
  const page = await draw('input { margin-top: 7px; }', '<input id="a">');
  const view = () => page.all('Animated.ScrollView')[0];
  await page.do(() => view().props.onLayout({ nativeEvent: { layout: { height: 800 } } }));
  await page.do(() => page.all('TextInput')[0].props.onFocus());
  ReactNative.Animated.ScrollView.calls.length = 0;
  // The stand-in's page is at 24–824 on the screen; the keyboard's top is at 524.
  await page.do(async () => { ReactNative.Keyboard.emit('keyboardDidShow', { endCoordinates: { screenY: 524 } }); await new Promise((r) => setTimeout(r, 80)); });
  assert.equal(flat(view().props.style).marginBottom, 300);
  assert.deepEqual(scrolls(), [700 + 40 + 24 - 500]);
  await page.do(() => ReactNative.Keyboard.emit('keyboardDidHide'));
  assert.equal(flat(view().props.style).marginBottom, 0);
  ReactNative.layout.of = () => ({ y: 0, height: 0 });
  page.renderer.unmount();
});

test('a new page opens at its top or the element it names; one come back to, where it was left', async () => {
  const app = createApp({ routes: [{ path: '/', tag: 'home-page' }, { path: '/b', tag: 'b-page', load: () => ({ innerHTML: '<p id="add">x</p>' }) }] });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(ZubraApp, { app })); await settle(); });
  const landed = [];
  const { land } = document._scroller;
  document._scroller.land = (target) => { landed.push([target.y, target.node?.id ?? null]); land(target); };
  document._scroller.at = 450;
  await act(async () => { await app.navigate('/b'); await settle(); });
  document._scroller.at = 70;
  await act(async () => { await app.navigate('/b#add'); await settle(); });
  await act(async () => { app.back(); await settle(); });
  await act(async () => { app.back(); await settle(); });
  document._scroller.at = 33;
  await act(async () => { history.go(1); await settle(); });
  await act(async () => { app.back(); await settle(); });
  await act(async () => { history.go(1); await settle(); });
  await act(async () => { await app.navigate('/b#add', { reload: true }); await settle(); });
  await act(async () => { await app.reload(); await settle(); });
  assert.deepEqual(landed, [[0, null], [0, 'add'], [70, null], [450, null], [70, null], [33, null], [70, null], [0, 'add']]);
  await act(async () => { document._scroller.settle(); renderer.unmount(); });
});

test('autofocus passes over a field that isn’t showing', async () => {
  const app = createApp({ routes: [{ path: '/', tag: 'focus-page', load: () => ({ innerHTML: '<dialog><button id="no" autofocus>x</button></dialog><input id="yes" autofocus>' }) }] });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(ZubraApp, { app })); await settle(); });
  assert.equal(document.activeElement.id, 'yes');
  await act(async () => renderer.unmount());
});

// ---- the screen

test('a page stays clear of the phone’s own bars', async () => {
  const get = ReactNative.Dimensions.get;
  ReactNative.Dimensions.get = (what) => ({ ...get(what), height: what === 'screen' ? 900 : 844 });
  const app = createApp({ routes: [{ path: '/', tag: 'bars-page', load: () => ({ textContent: 'x' }) }], styles: 'body { background: blue; }' });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(ZubraApp, { app })); await settle(); });
  const page = renderer.root.findAll((n) => n.type === 'View' && flat(n.props.style).paddingTop === 24)[0];
  assert.equal(flat(page.props.style).paddingBottom, 900 - 844 - 24);
  assert.equal(flat(page.props.style).backgroundColor, 'rgb(0, 0, 255)', 'the page’s own color is behind them');
  ReactNative.Dimensions.get = get;
  await act(async () => renderer.unmount());
});

test('matchMedia says when its answer changes, and the window’s size is the screen’s', () => {
  const app = createApp({ routes: [] });
  app.setMedia({ width: 400, height: 800, dark: false });
  const list = matchMedia('(prefers-color-scheme: dark)');
  const heard = [];
  list.addEventListener('change', (event) => heard.push(event.matches));
  app.setMedia({ dark: true });
  app.setMedia({ width: 500 });
  assert.deepEqual(heard, [true]);
  assert.deepEqual([window.innerWidth, window.innerHeight], [500, 800]);
});

// ---- boxes

test('margins between blocks collapse, and a first or last child’s goes outside its parent', async () => {
  const page = await draw(`body { margin: 0; } div, p, section { display: block; margin: 0; }
    #a { margin-bottom: 20px; } #b { margin-top: 30px; margin-bottom: 8px; } #c { margin-top: 5px; }
    #in { margin-top: 12px; margin-bottom: 40px; } #boxed { padding: 1px; } #edge { margin: 6px 0; }
    #row { display: flex; flex-direction: column; } #x { margin-bottom: 9px; } #y { margin-top: 9px; }`,
  '<p id="a">a</p><p id="b">b</p><section id="c"><p id="in">in</p></section><div id="boxed"><p id="edge">e</p></div><div id="row"><p id="x">x</p><p id="y">y</p></div>');
  const top = (id) => page.style(id).marginTop ?? 0;
  const bottom = (id) => page.style(id).marginBottom ?? 0;
  assert.equal(bottom('a') + top('b'), 30, 'the larger of 20 and 30');
  assert.equal(bottom('b') + top('c'), 12, 'of 8, 5 and the child’s 12');
  assert.equal(top('in'), 0);
  assert.equal(bottom('c'), 40, 'the last child’s');
  assert.equal(bottom('in'), 0);
  assert.equal(top('edge'), 6, 'padding keeps it in');
  assert.equal(bottom('x') + top('y'), 18, 'a flex container’s don’t collapse');
  page.renderer.unmount();
});

test('what’s absolute is placed by the nearest positioned box, as on the web', async () => {
  const page = await draw('#plain { display: flex; } #rel { position: relative; } #moved { transform: translateX(2px); } #item { z-index: 2; }',
    '<div id="plain"><div id="item">i</div></div><div id="rel">r</div><div id="moved">m</div>');
  assert.equal(page.style('plain').position, 'static');
  assert.equal(page.style('rel').position, 'relative');
  assert.equal(page.style('moved').position, undefined, 'a transform positions');
  assert.equal(page.style('item').position, undefined, 'and a flex item’s z-index counts');
  page.renderer.unmount();
});

test('order puts flex items in their order', async () => {
  const page = await draw('div { display: flex; } #b { order: -1; } #c { order: 1; }', '<div><p id="c">c</p><p id="a">a</p><p id="b">b</p></div>');
  assert.deepEqual(page.all('Text').map(textOf).filter((t) => t.length === 1), ['b', 'a', 'c']);
  page.renderer.unmount();
});

test('a grid column as wide as its content is as wide in every row', async () => {
  const page = await draw('dl { display: grid; grid-template-columns: max-content 1fr; }', '<dl><dt>a</dt><dd>1</dd><dt>long</dt><dd>2</dd></dl>');
  const cells = () => page.all('View').filter((n) => n.props.onLayout && flat(n.props.style).flexShrink === 0);
  assert.equal(cells().length, 2);
  await page.do(() => cells()[0].props.onLayout({ nativeEvent: { layout: { width: 20 } } }));
  await page.do(() => cells()[1].props.onLayout({ nativeEvent: { layout: { width: 63.2 } } }));
  await page.do(() => cells()[0].props.onLayout({ nativeEvent: { layout: { width: 30 } } }));
  assert.deepEqual(cells().map((n) => flat(n.props.style).minWidth), [63.2, 63.2]);
  // As a phone lays it out, on its own pixels: that's not wider.
  await page.do(() => cells()[1].props.onLayout({ nativeEvent: { layout: { width: 63.62 } } }));
  assert.deepEqual(cells().map((n) => flat(n.props.style).minWidth), [63.2, 63.2]);
  await page.do(() => { document.querySelector('dl').style.gridTemplateColumns = 'minmax(80px, max-content) 1fr'; });
  assert.deepEqual(cells().map((n) => flat(n.props.style).minWidth), [80, 80]);
  page.renderer.unmount();
});

test('a grid item goes in the column it names, in the next row when that one is past', async () => {
  const page = await draw('#g { display: grid; grid-template-columns: 24px minmax(0, 1fr); } #go { grid-column: 2; } #wide { grid-column: 1 / -1; } #rest { grid-column: 2 / -1; } #three { display: grid; grid-template-columns: 10px 20px 30px; } .first { grid-column: 1; }',
    '<div id="g"><i id="mark">o</i><p id="words">w</p><button id="go">Go</button><p id="wide">x</p><p id="rest">y</p></div><div id="three"><p>a</p><p>b</p><p class="first">c</p></div>');
  const layout = () => {
    const grid = page.renderer.root.findAll((n) => n.type === 'View' && flat(n.props.style).flexDirection === 'row' && n.children.every((c) => flat(c.props.style).position === 'static'));
    return grid.map((r) => r.children.map((c) => [flat(c.props.style).width ?? 'fr', textOf(c)]));
  };
  assert.deepEqual(layout(), [[[24, 'o'], ['fr', 'w']], [[24, ''], ['fr', 'Go']], [['fr', 'x']], [[24, ''], ['fr', 'y']], [[10, 'a'], [20, 'b'], [30, '']], [[10, 'c'], [20, ''], [30, '']]]);
  page.renderer.unmount();
});

test('a grid’s last row keeps its columns’ widths when it isn’t full', async () => {
  const page = await draw('div { display: grid; grid-template-columns: 1fr 2fr; }', '<div><p>a</p><p>b</p><p>c</p></div>');
  const grows = page.all('View').filter((n) => flat(n.props.style).flexBasis === 0).map((n) => [flat(n.props.style).flexGrow, textOf(n)]);
  assert.deepEqual(grows, [[1, 'a'], [2, 'b'], [1, 'c'], [2, '']]);
  page.renderer.unmount();
});

test('a summary has its marker, turned when it’s open; one that says it has none, none', async () => {
  const page = await draw('#plain summary { list-style: none; }', '<details id="d"><summary>More</summary><p>x</p></details><details id="plain"><summary>Bare</summary></details>');
  const marks = () => page.all('Text').map(textOf).filter((t) => t === '▶' || t === '▼');
  assert.deepEqual(marks(), ['▶']);
  await page.do(() => document.getElementById('d').setAttribute('open', ''));
  assert.deepEqual(marks(), ['▼']);
  page.renderer.unmount();
});

test('a button’s words are in its middle', async () => {
  const page = await draw('#f { display: flex; }', '<button id="b">b</button><button id="f">f</button>');
  assert.equal(page.style('b').justifyContent, 'center');
  assert.equal(page.style('f').justifyContent, undefined);
  page.renderer.unmount();
});

test('an inline-block with nothing to see of its box flows with the text; one with a background doesn’t', async () => {
  const page = await draw('b { display: inline-block; min-width: 20px; } i { display: inline-block; background: red; }', '<p id="p"><b>To-do</b> Call</p><p id="q"><i>New</i> Call</p>');
  assert.ok(page.text('To-do Call'));
  assert.equal(page.text('New Call'), undefined);
  page.renderer.unmount();
});

test('a dialog is no wider than the screen, whatever its width and margins', async () => {
  const page = await draw('dialog { width: 379px; margin: auto; }', '<dialog id="d"><p>Sure?</p></dialog>');
  await page.do(() => document.getElementById('d').showModal());
  const box = page.all('View').map((n) => flat(n.props.style)).find((s) => s.width === 379);
  assert.equal(box.maxWidth, '100%');
  assert.equal(box.alignSelf, 'center');
  assert.deepEqual([box.marginLeft, box.marginTop, box.marginHorizontal], [0, 0, undefined]);
  page.renderer.unmount();
});

// ---- the server

const page = (body, url) => Object.assign(new Response(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`, { headers: { 'content-type': 'text/html' } }), { fakeUrl: url });
const serve = (pages) => async (url) => {
  const path = new URL(url).pathname;
  const response = page(pages[path], url);
  Object.defineProperty(response, 'url', { value: url.split('#')[0] });
  return response;
};

/** A server of `pages` that writes down each path asked for, and fails a path once if told to. */
function counting(pages, { failOnce = new Set() } = {}) {
  const asked = [];
  const fetch = async (url) => {
    const path = new URL(url).pathname;
    asked.push(path);
    if (failOnce.delete(path)) throw new TypeError('Network request failed');
    return serve(pages)(url);
  };
  return { asked, fetch };
}

/** The app at `/` drawn, with its links' handlers to touch. */
async function drawn(app) {
  await app.start();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document: app.document, engine: app.engine })); await settle(); });
  const link = (text) => renderer.root.findAll((n) => n.props.accessibilityRole === 'link' && n.props.onPressIn && textOf(n) === text)[0];
  const touch = (text) => act(async () => { link(text).props.onPressIn(); await settle(); });
  const tap = async (text, until) => {
    await act(async () => { link(text).props.onPress(); });
    for (let i = 0; i < 50 && !document.body.textContent.includes(until); i++) await act(async () => { await settle(); });
  };
  return { renderer, touch, tap };
}

const LINKS = '<a href="/b">B</a> <a href="/c" target="_blank">C</a> <a href="/d" download>D</a> <a href="https://elsewhere.example/">E</a> <a href="#top">Top</a>';

test('a finger on a link starts its page loading; the tap shows it without asking again', async () => {
  const { asked, fetch } = counting({ '/': LINKS, '/b': '<p>page b</p>' });
  const app = createApp({ server: 'https://hq.example/', fetch, openExternal: () => {} });
  const { renderer, touch, tap } = await drawn(app);
  asked.length = 0;
  await touch('B');
  await touch('B');
  assert.deepEqual(asked, ['/b'], 'asked for while the finger is down, once for two touches');
  await tap('B', 'page b');
  assert.equal(app.state.url, 'https://hq.example/b');
  assert.deepEqual(asked, ['/b'], 'and only then');
  // Shown once: going there again asks the server again.
  await act(async () => { await app.navigate('/'); await app.navigate('/b'); });
  assert.deepEqual(asked, ['/b', '/', '/b']);
  renderer.unmount();
});

test('nothing is loaded ahead for a link that opens elsewhere, downloads, leaves the site or stays on the page', async () => {
  const { asked, fetch } = counting({ '/': LINKS });
  const app = createApp({ server: 'https://hq.example/', fetch, openExternal: () => {} });
  const { renderer, touch } = await drawn(app);
  asked.length = 0;
  for (const text of ['C', 'D', 'E', 'Top']) await touch(text);
  assert.deepEqual(asked, []);
  renderer.unmount();
});

test('an app can turn loading ahead off', async () => {
  const { asked, fetch } = counting({ '/': LINKS });
  const app = createApp({ server: 'https://hq.example/', fetch, prefetch: false });
  const { renderer, touch } = await drawn(app);
  asked.length = 0;
  await touch('B');
  assert.deepEqual(asked, []);
  renderer.unmount();
});

test('a page loaded ahead that failed, or is a while old, is asked for again on the tap', async () => {
  const { asked, fetch } = counting({ '/': LINKS, '/b': '<p>page b</p>' }, { failOnce: new Set(['/b']) });
  const app = createApp({ server: 'https://hq.example/', fetch });
  const { renderer, touch, tap } = await drawn(app);
  asked.length = 0;
  await touch('B');
  await tap('B', 'page b');
  assert.equal(app.state.status, 'ready', app.state.error?.stack);
  assert.deepEqual(asked, ['/b', '/b'], 'the failed one asked again');
  await act(async () => { await app.navigate('/'); });
  await act(async () => { await settle(); });
  asked.length = 0;
  await touch('B');
  const now = Date.now;
  Date.now = () => now() + 60_000;
  try {
    await tap('B', 'page b');
  } finally {
    Date.now = now;
  }
  assert.deepEqual(asked, ['/b', '/b'], 'a minute later: asked again');
  renderer.unmount();
});

test('a link’s fragment is kept in the address, where the page’s components read it', async () => {
  const app = createApp({ server: 'https://hq.example/', fetch: serve({ '/': '<p>home</p>', '/b': '<p id="add">b</p>' }) });
  await app.start();
  await app.navigate('/b#add');
  assert.equal(location.href, 'https://hq.example/b#add');
  assert.equal(app.state.url, 'https://hq.example/b#add');
});

test('a form with a file goes by XMLHttpRequest, its file named by its place on the phone', async () => {
  const sent = [];
  globalThis.XMLHttpRequest = class {
    headers = {};
    open(method, url) { Object.assign(this, { method, url }); }
    setRequestHeader(name, value) { this.headers[name] = value; }
    getResponseHeader() { return 'text/html'; }
    send(body) {
      sent.push({ method: this.method, url: this.url, headers: this.headers, body: body.parts });
      Object.assign(this, { status: 200, responseURL: 'https://hq.example/done', responseText: '<html><body><p>Saved</p></body></html>' });
      queueMicrotask(this.onload);
    }
  };
  globalThis.__NativeFormData = class { parts = []; append(name, value) { this.parts.push([name, value]); } };
  const fetched = globalThis.fetch;
  globalThis.fetch = serve({ '/': '<form action="/up" method="post" enctype="multipart/form-data"><input name="a" value="1"><input type="file" name="f"><button>Go</button></form>' });
  try {
    const app = createApp({ server: 'https://hq.example/', headers: { 'X-Key': 'k' } });
    await app.start();
    document.querySelector('[type=file]')._files = [{ uri: 'file:///x/r.png', name: 'r.png', type: 'image/png', size: 3 }];
    document.querySelector('button').click();
    for (let i = 0; i < 50 && !document.body.textContent.includes('Saved'); i++) await settle();
    assert.equal(sent.length, 1, app.state.error?.stack);
    assert.equal(`${sent[0].method} ${sent[0].url}`, 'POST https://hq.example/up');
    assert.equal(sent[0].headers.Origin, 'https://hq.example');
    assert.equal(sent[0].headers['X-Key'], 'k');
    assert.deepEqual(sent[0].body, [['a', '1'], ['f', { uri: 'file:///x/r.png', name: 'r.png', type: 'image/png' }]]);
    assert.equal(app.state.url, 'https://hq.example/done');
  } finally {
    globalThis.fetch = fetched;
    delete globalThis.XMLHttpRequest;
    delete globalThis.__NativeFormData;
  }
});

test('what’s wrong with a field is said on the screen', async () => {
  const app = createApp({ server: 'https://hq.example/', fetch: serve({ '/': '<form action="/x"><label for="a">Name</label><input id="a" required><button>Go</button></form>' }) });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(ZubraApp, { app })); await settle(); });
  await act(async () => { await settle(); await settle(); });
  await act(async () => { document.querySelector('button').click(); await settle(); });
  const said = renderer.root.findAll((n) => n.type === 'Text').map(textOf).find((t) => t.startsWith('Name: '));
  assert.equal(said, `Name: ${document.getElementById('a').validationMessage}`);
  await act(async () => renderer.unmount());
});

test('a container’s width is worked out again once it’s been laid out', async () => {
  const page = await draw('#out { color: black; } main { container-type: inline-size; } p { color: red; } @container (min-width: 700px) { p { color: blue; } }', '<u id="out">out</u><main id="m"><p>a</p></main>');
  let outside = 0;
  const compute = page.engine.compute.bind(page.engine);
  page.engine.compute = (element, ...rest) => { if (element.id === 'out') outside++; return compute(element, ...rest); };
  const color = () => flat(page.text('a').props.style).color;
  assert.equal(color(), 'rgb(255, 0, 0)');
  for (const [width, is] of [[800, 'rgb(0, 0, 255)'], [300, 'rgb(255, 0, 0)']]) {
    await page.do(() => page.all('View').find((n) => n.props.testID === 'm').props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 9 } } }));
    assert.equal(color(), is);
  }
  await page.do(() => page.engine.onSheetsChanged());
  assert.equal(outside, 0, 'what’s outside it isn’t styled again');
  page.renderer.unmount();
});

test('a mask’s shapes are painted the box’s color, the ones that name no fill too', async () => {
  useSvgLibrary(svgLibrary);
  const svg = "data:image/svg+xml,%3Csvg viewBox='0 0 9 9'%3E%3Cpath d='M0 0h9'/%3E%3Ccircle r='2' fill='none'/%3E%3C/svg%3E";
  const page = await draw(`p::before { content: ""; width: 9px; height: 9px; display: block; background: currentColor; mask: url("${svg}"); } p { color: blue; }`, '<p>a</p>');
  assert.equal(page.all('Path')[0].props.fill, 'rgb(0, 0, 255)');
  assert.equal(page.all('Circle')[0].props.fill, 'none');
  page.renderer.unmount();
});

// ---- states and places

test('a checkbox’s state restyles it, what follows it, and what has it inside', async () => {
  const page = await draw(`.card { color: black; } .card:has(input:checked) { color: blue; } input:checked + i { color: green; }
    .bar:not(:has([name="x,y"]:checked, .never)) u { color: red; }`,
  '<div class="card"><p id="p">card</p><input type="checkbox"><i>next</i></div><div class="bar"><u>none</u><input name="x,y" type="radio" checked><input name="x,y" type="radio"></div>');
  const color = (text) => flat(page.text(text).props.style).color;
  assert.equal(color('next'), 'rgb(0, 0, 0)');
  await page.do(() => { document.querySelector('.card input').checked = true; });
  assert.equal(color('next'), 'rgb(0, 128, 0)');
  assert.equal(color('card'), 'rgb(0, 0, 255)');
  await page.do(() => document.querySelector('.card input').click());
  assert.equal(color('card'), 'rgb(0, 0, 0)');
  assert.equal(color('none'), 'rgb(0, 0, 0)');
  await page.do(() => { document.querySelector('.bar input').checked = false; });
  assert.equal(color('none'), 'rgb(255, 0, 0)');
  page.renderer.unmount();
});

test('a radio losing its check to another is restyled', async () => {
  const page = await draw('b { color: black; } input:checked + b { color: blue; }', '<input type="radio" name="r" checked><b>one</b><input type="radio" name="r"><b>two</b>');
  const color = (text) => flat(page.text(text).props.style).color;
  // (By a click on the other only: the first hears of it from the group.)
  await page.do(() => document.querySelectorAll('input')[1].click());
  assert.deepEqual([color('one'), color('two')], ['rgb(0, 0, 0)', 'rgb(0, 0, 255)']);
  page.renderer.unmount();
});

test('what a field holds restyles it: empty or not, valid or not', async () => {
  const page = await draw('i { color: black; } input:placeholder-shown + i { color: green; } input:invalid + i { color: red; }', '<input placeholder="p" type="email"><i>x</i><textarea placeholder="q"></textarea>');
  const color = () => flat(page.text('x').props.style).color;
  const input = document.querySelector('input');
  assert.equal(color(), 'rgb(0, 128, 0)');
  await page.do(() => { input.value = 'nope'; });
  assert.equal(color(), 'rgb(255, 0, 0)');
  await page.do(() => { input.value = 'a@b.co'; });
  assert.equal(color(), 'rgb(0, 0, 0)');
  await page.do(() => input.setCustomValidity('no'));
  assert.equal(color(), 'rgb(255, 0, 0)');
  page.renderer.unmount();
});

test('one coming or going restyles the ones whose place it changes, and what has it inside', async () => {
  const page = await draw('li { color: black; } li + li { color: blue; } li:last-child { font-size: 30px; } p:empty { display: none; } p { color: red; }', '<ul><li>a</li><li>b</li></ul><p></p>');
  const of = (text) => flat(page.text(text).props.style);
  assert.equal(of('a').color, 'rgb(0, 0, 0)');
  assert.equal(of('b').fontSize, 30);
  await page.do(() => { const li = document.createElement('li'); li.textContent = 'first'; document.querySelector('ul').prepend(li); });
  assert.equal(of('a').color, 'rgb(0, 0, 255)', 'no longer the first');
  await page.do(() => { const li = document.createElement('li'); li.textContent = 'last'; li.className = 'new'; document.querySelector('ul').append(li); });
  assert.notEqual(of('b').fontSize, 30, 'no longer the last');
  await page.do(() => document.querySelector('.new').remove());
  assert.equal(of('b').fontSize, 30);
  await page.do(() => document.querySelector('p').append('said'));
  assert.ok(page.text('said'));
  page.renderer.unmount();
});

test('one coming restyles the one after it, when a rule asks (a + b)', async () => {
  const page = await draw('b { color: black; } i + b { color: blue; }', '<p><u>u</u><b>b</b></p>');
  await page.do(() => document.querySelector('b').before(document.createElement('i')));
  assert.equal(flat(page.text('b').props.style).color, 'rgb(0, 0, 255)');
  page.renderer.unmount();
});

test('one coming or going restyles what it’s inside, when a rule asks (:has)', async () => {
  const page = await draw('section { display: none; } div:has(.new) section { display: block; }', '<div><section>shown</section><ul></ul></div>');
  assert.equal(page.text('shown'), undefined);
  const version = document.querySelector('div')._styleVersion;
  await page.do(() => { document.querySelector('ul').innerHTML = '<li>o</li>'; });
  assert.equal(document.querySelector('div')._styleVersion, version, 'the answer’s the same: nothing to style again');
  await page.do(() => { document.querySelector('ul').innerHTML = '<li class="new">n</li>'; });
  assert.ok(page.text('shown'));
  page.renderer.unmount();
});

test('what scrolls sideways lays its content out in its content', async () => {
  const page = await draw('#s { display: flex; overflow-x: auto; align-items: start; align-self: center; gap: 4px; }', '<div id="s"><p>a</p></div>');
  const view = page.all('ScrollView').find((n) => n.props.testID === 's');
  const style = flat(view.props.style);
  assert.deepEqual([style.alignItems, style.flexDirection, style.alignSelf], [undefined, undefined, undefined]);
  assert.equal(flat(view.props.contentContainerStyle).alignItems, 'flex-start');
  page.renderer.unmount();
});

test('a fixed element stays on the screen when the page is styled again', async () => {
  const page = await draw('nav { position: fixed; bottom: 0; color: black; } @media (prefers-color-scheme: dark) { body { color: white; } nav { color: blue; } .gone { position: static; } }', '<nav>tabs</nav>');
  assert.ok(page.text('tabs'));
  await page.do(() => { page.engine.media = { ...page.engine.media, dark: true }; page.engine.epoch++; page.engine.onSheetsChanged(); });
  assert.equal(flat(page.text('tabs').props.style).color, 'rgb(0, 0, 255)');
  // No longer fixed: in the page, and only there.
  await page.do(() => { document.querySelector('nav').className = 'gone'; });
  assert.equal(page.all('Text').filter((n) => textOf(n) === 'tabs').length, 1);
  await page.do(() => document.querySelector('nav').remove());
  assert.equal(page.text('tabs'), undefined);
  page.renderer.unmount();
});

// ---- pressing

test('a finger on an element is :active and :hover, for it and what it’s in; lifted, it isn’t', async () => {
  const page = await draw(`li { color: black; } li:hover { color: blue; } button:active { background: red; } button:not(:disabled):hover { border: 1px solid green; } a:active { color: red; }
    @media (hover: hover) { button:hover { margin: 9px; } }`,
  '<ul><li><u>row</u><button id="b">Go</button></li><li><u>other</u></li></ul><button id="off" disabled>Off</button><p><a href="/x">link</a></p>');
  const control = (id) => page.all('Pressable').find((n) => n.props.testID === id).parent;
  const color = (text) => flat(page.text(text).props.style).color;
  const other = document.querySelectorAll('li')[1];
  const version = other._styleVersion;
  await page.do(() => control('b').props.onPressIn());
  const look = () => flat(page.all('Pressable').find((n) => n.props.testID === 'b').props.style);
  assert.deepEqual([look().backgroundColor, look().borderTopColor, look().marginTop], ['rgb(255, 0, 0)', 'rgb(0, 128, 0)', undefined]);
  assert.equal(color('row'), 'rgb(0, 0, 255)');
  assert.equal(color('other'), 'rgb(0, 0, 0)');
  assert.equal(other._styleVersion, version, 'the rows beside it aren’t styled again');
  await page.do(() => control('b').props.onPressOut());
  assert.notEqual(look().backgroundColor, 'rgb(255, 0, 0)');
  assert.equal(color('row'), 'rgb(0, 0, 0)');
  assert.equal(control('off').props.onPressIn, undefined);
  await page.do(() => page.text('link').props.onPressIn());
  assert.equal(color('link'), 'rgb(255, 0, 0)');
  page.renderer.unmount();
});

test('one disabled or taken away by its own tap doesn’t stay pressed', async () => {
  const page = await draw('p:hover { color: blue; } p { color: black; }', '<p><u>one</u><button id="a">a</button><button id="b">b</button></p><div><button id="c">c</button></div>');
  const control = (id) => page.all('Pressable').find((n) => n.props.testID === id).parent;
  const color = () => flat(page.text('one').props.style).color;
  await page.do(() => control('a').props.onPressIn());
  await page.do(() => { document.getElementById('a').disabled = true; });
  await page.do(() => control('a').props.onPressOut());
  assert.equal(color(), 'rgb(0, 0, 0)');
  await page.do(() => control('b').props.onPressIn());
  assert.equal(color(), 'rgb(0, 0, 255)');
  await page.do(() => document.getElementById('b').remove()); // never let go of
  await page.do(() => control('c').props.onPressIn());
  assert.equal(color(), 'rgb(0, 0, 0)');
  page.renderer.unmount();
});

test('a press no rule styles is dimmed', async () => {
  const page = await draw('#b:active { background: red; }', '<button id="a">a</button><button id="b">b</button>');
  const dim = (id) => flat(page.renderer.root.findAll((n) => n.props.testID === id && typeof n.props.style === 'function')[0].props.style({ pressed: true })).opacity;
  assert.deepEqual([dim('a'), dim('b')], [0.7, undefined]);
  page.renderer.unmount();
});
