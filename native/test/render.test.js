import { test } from 'node:test';
import assert from 'node:assert/strict';
import { component, settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { StyleEngine } from '../src/style/index.js';

const counter = await component(`
<script>
  let count = 0
</script>
<style>
  :scope { display: block; }
  .card { display: flex; flex-direction: column; gap: 0.5rem; padding: 1rem; border: 1px solid oklch(0.9 0 0); border-radius: 0.5rem; }
  h2 { margin: 0; font-size: 1.25rem; }
  button { padding: 0.5rem 1rem; background: #2563eb; color: white; border: 0; border-radius: 999px; }
  .done { color: green; }
</style>
<native-counter label="Clicks">
  <div class="card">
    <h2>{label}</h2>
    <p>You clicked <strong class={count > 2 ? "done" : ""}>{count}</strong> times.</p>
    <button onclick={() => count++}>Add one</button>
  </div>
</native-counter>
`);

function mount(tag, props = {}) {
  document.body.replaceChildren();
  const element = document.createElement(tag);
  Object.assign(element, props);
  document.body.append(element);
  return element;
}

const flat = (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});

const textOf = (instance) => {
  if (typeof instance === 'string') return instance.replace('\u200a', '');
  return (instance.children ?? []).map(textOf).join('');
};

test('a component renders as native views, styled by its stylesheet', async () => {
  const element = mount(counter.tag);
  await settle();
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const root = renderer.root;
  const heading = root.findAll((n) => n.type === 'Text' && textOf(n) === 'Clicks')[0];
  assert.ok(heading, 'the heading is a Text');
  assert.equal(heading.props.style.fontSize, 20);
  assert.equal(heading.props.style.fontWeight, '700');
  const paragraph = root.findAll((n) => n.type === 'Text' && textOf(n).startsWith('You clicked'))[0];
  assert.equal(textOf(paragraph), 'You clicked 0 times.');
  const button = root.findAll((n) => n.type === 'Pressable')[0];
  assert.equal(flat(button.props.style).backgroundColor, 'rgb(37, 99, 235)');
  const card = root.findAll((n) => n.type === 'View' && n.props.style?.borderTopLeftRadius === 8)[0];
  assert.equal(card.props.style.rowGap, 8);
  assert.equal(card.props.style.borderTopColor, 'rgb(222, 222, 222)');
  renderer.unmount();
});

test('a tap updates only the node that changed', async () => {
  const element = mount(counter.tag);
  await settle();
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const card = element.querySelector('.card');
  const strong = element.querySelector('strong');
  const before = { card: card._renders, host: element._renders, strong: strong._renders };
  const button = renderer.root.findAll((n) => n.type === 'Pressable')[0];
  await act(async () => { button.props.onPress(); await settle(); });
  const paragraph = renderer.root.findAll((n) => n.type === 'Text' && textOf(n).startsWith('You clicked'))[0];
  assert.equal(textOf(paragraph), 'You clicked 1 times.');
  assert.equal(card._renders, before.card, 'the card did not render again');
  assert.equal(element._renders, before.host, 'the component did not render again');
  assert.ok(strong._renders > before.strong, 'the changed text did');
  // A class change restyles: three more taps make the count green.
  await act(async () => { button.props.onPress(); button.props.onPress(); button.props.onPress(); await settle(); });
  const count = renderer.root.findAll((n) => n.type === 'Text' && textOf(n) === '4')[0];
  assert.equal(count.props.style.color, 'rgb(0, 128, 0)');
  renderer.unmount();
});

const card = await component(`
<style>
  .stat { display: flex; flex-direction: column; gap: 4px; }
  .row { display: flex; gap: 8px; }
</style>
<flex-card label="Open" value="5">
  <div class="stat">
    <span class="label">{label}</span>
    <span class="value">{value}</span>
  </div>
  <p>Some <em>inline</em> text, <a href="/x">a link</a>.</p>
  <div class="row"><span>a</span> <span>b</span></div>
</flex-card>
`);

test('each child of a flex container is an item of its own; a block keeps a line of inline text together', async () => {
  mount(card.tag);
  await settle();
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const all = renderer.root.findAll((n) => n.type === 'Text').map(textOf);
  assert.ok(all.includes('Open') && all.includes('5'), `label and value apart: ${JSON.stringify(all)}`);
  assert.ok(!all.some((t) => /Open\s*5/.test(t)), 'not one line');
  assert.ok(all.includes('Some inline text, a link.'), 'the paragraph is one run of text');
  assert.ok(all.includes('a') && all.includes('b') && !all.includes('a b'), 'flex row items apart');
  renderer.unmount();
});

const list = await component(`
<script>
  let items = ["a", "b"]
</script>
<item-list>
  <ul>
    <zb-each items={items} as="item" key={item}><li>{item}</li></zb-each>
  </ul>
  <button onclick={() => items.push("c")}>More</button>
</item-list>
`);

test('a row added to a list draws the row; the rows already there do not draw again', async () => {
  const element = mount(list.tag);
  await settle();
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const [a, b] = element.querySelectorAll('li');
  const before = [a._renders, b._renders];
  await act(async () => { renderer.root.findAll((n) => n.type === 'Pressable')[0].props.onPress(); await settle(); });
  assert.equal(element.querySelectorAll('li').length, 3);
  assert.deepEqual([a._renders, b._renders], before);
  assert.ok(renderer.root.findAll((n) => n.type === 'Text').map(textOf).includes('c'));
  renderer.unmount();
});

const bar = await component(`
<script>
  let count = 0
  let shown = true
</script>
<style>
  .tabs { position: fixed; left: 0; right: 0; bottom: 0; display: flex; }
</style>
<fixed-bar>
  <p>Page</p>
  <nav zb-if={shown} class="tabs"><button onclick={() => count++}>Tapped {count}</button></nav>
  <button class="hide" onclick={() => (shown = false)}>Hide</button>
</fixed-bar>
`);

test('a fixed element is drawn over the page against the screen, not in the scrolling content', async () => {
  mount(bar.tag);
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); await settle(); });
  const scroll = renderer.root.findByType('Animated.ScrollView');
  const inPage = scroll.findAll((n) => n.type === 'Text').map(textOf);
  assert.ok(inPage.includes('Page') && !inPage.some((t) => t.startsWith('Tapped')), `not in the page: ${JSON.stringify(inPage)}`);
  const tab = () => renderer.root.findAll((n) => n.type === 'Pressable' && textOf(n).startsWith('Tapped'))[0];
  assert.ok(tab(), 'drawn in the top layer');
  const nav = renderer.root.findAll((n) => n.type === 'View' && flat(n.props.style).bottom === 0)[0];
  assert.equal(flat(nav.props.style).position, 'absolute');
  await act(async () => { tab().props.onPress(); await settle(); });
  assert.equal(textOf(tab()), 'Tapped 1', 'it updates there');
  const hide = renderer.root.findAll((n) => n.type === 'Pressable' && textOf(n) === 'Hide')[0];
  await act(async () => { hide.props.onPress(); await settle(); });
  assert.equal(tab(), undefined, 'and leaves with its element');
  renderer.unmount();
});

const areas = await component(`
<style>
  .layout { display: grid; grid-template-columns: 1fr 2fr; grid-template-areas: "head head" "side main"; gap: 8px; }
  .h { grid-area: head; } .s { grid-area: side; } .m { grid-area: main; }
</style>
<area-layout>
  <div class="layout"><p class="m">Main</p><p class="s">Side</p><p class="h">Head</p></div>
</area-layout>
`);

test('a grid with template areas puts each item in its area', async () => {
  mount(areas.tag);
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  // Cut into a band for the head and a band of columns for the side and the main.
  const bands = renderer.root.findAll((n) => n.type === 'View' && n.props.style?.flexDirection === 'column' && n.props.style?.rowGap === 8 && n.props.style?.position === 'static' && n.props.style?.flexGrow === 1)[0].children.filter((c) => typeof c !== 'string');
  assert.equal(bands.length, 2);
  assert.equal(textOf(bands[0]), 'Head', 'the head spans the first row');
  const columns = bands[1].findAll((n) => n.type === 'View' && flat(n.props.style).flexDirection === 'row' && n.props.style?.columnGap === 8)[0];
  const [side, main] = columns.children.filter((c) => typeof c !== 'string');
  assert.equal(textOf(side), 'Side');
  assert.equal(textOf(main), 'Main');
  assert.equal(main.props.style.flexGrow, 2, 'sized by its column track');
  renderer.unmount();
});

test('a sticky header follows the scroll offset, within its containing block', async () => {
  document.head.replaceChildren();
  document.body.innerHTML = '<style>.section { height: 600px; } .head { position: sticky; top: 8px; height: 40px; background: white; }</style><p>intro</p><div class="section"><h2 class="head">Today</h2></div>';
  const { layout } = await import('react-native');
  // The header is 100 down the page, and its section ends 700 down.
  layout.of = (props) => (props.collapsable === false && props.style?.zIndex === 10 ? { y: 100, height: 40 } : flat(props.style).height === 600 ? { y: 100, height: 600 } : { y: 0, height: 0 });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  await act(async () => { renderer.root.findAll((n) => n.props.collapsable === false && n.props.style?.zIndex === 10)[0].props.onLayout(); });
  const moving = renderer.root.findAll((n) => n.type === 'Animated.View')[0];
  const { interpolation } = moving.props.style.transform[0].translateY;
  assert.deepEqual(interpolation.inputRange, [92, 652], 'it starts sticking 8 short of its place, and stops at the section’s end');
  assert.deepEqual(interpolation.outputRange, [0, 560]);
  assert.equal(interpolation.extrapolate, 'clamp');
  const view = moving.findAll((n) => n.type === 'View' && flat(n.props.style).height === 40)[0];
  assert.equal(view.props.style.top, undefined, 'its own offset is the scroll’s, not a relative shift');
  const scroller = renderer.root.findAll((n) => n.type === 'Animated.ScrollView')[0];
  assert.equal(scroller.props.onScroll.config.useNativeDriver, true);
  layout.of = () => ({ y: 0, height: 0 });
  renderer.unmount();
});

test('a component’s stylesheet arriving redraws the page, without making the styles it was just drawn with stale', async () => {
  document.body.innerHTML = '<i>after</i>';
  const engine = new StyleEngine(document);
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('i { color: red; }');
  await act(async () => { document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; await settle(); });
  const text = renderer.root.findAll((n) => n.type === 'Text' && textOf(n) === 'after').at(-1);
  assert.equal(flat(text.props.style).color, 'rgb(255, 0, 0)');
  const epoch = engine.epoch;
  await act(async () => { engine.onSheetsChanged(); });
  assert.equal(engine.epoch, epoch);
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
  renderer.unmount();
});
