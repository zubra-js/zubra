// What comparing every page of a real app on the emulator with the same page in Chrome showed:
// tables, lists, sideways scrolling, and the sizes things are laid out at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as ReactNative from 'react-native';
import { DocumentView } from '../src/react-native/render.js';
import { shareWidth } from '../src/react-native/tables.js';
import { StyleEngine } from '../src/style/index.js';
import { quietly, touch, watch } from '../src/dom/nodes.js';
import { useSvgLibrary } from '../src/react-native/svg.js';
import svgLibrary from 'react-native-svg';

const flat = (style) => [].concat(typeof style === 'function' ? style({ pressed: false }) : style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
const textOf = (instance) => (typeof instance === 'string' ? instance.replace(' ', '') : (instance.children ?? []).map(textOf).join(''));

async function draw(css, html) {
  const sheet = document.createElement('style');
  sheet.textContent = `body { margin: 0; } ${css}`;
  document.head.replaceChildren(sheet);
  document.body.innerHTML = html;
  const engine = new StyleEngine(document);
  engine.media = { ...engine.media, width: 400, height: 800 };
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine })); });
  const all = (type) => renderer.root.findAll((n) => n.type === type);
  const view = (id) => renderer.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
  return {
    engine, renderer, all, view,
    text: (t) => all('Text').filter((n) => textOf(n) === t).at(-1),
    style: (id) => flat(view(id).props.style),
    laidOut: (id, width) => act(async () => { view(id).props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 9 } } }); await settle(); }),
    do: (fn) => act(async () => { await fn(); await settle(); }),
  };
}

// ---- sizes

test('flex on a block that isn’t in a flex container does nothing', async () => {
  const page = await draw('ol { display: flex; flex: 1; } .row { display: flex; } .grid { display: grid; }', '<div><ol id="a"><li>x</li></ol></div><div class="row"><ol id="b"><li>x</li></ol></div><div class="grid"><ol id="c"><li>x</li></ol></div>');
  assert.deepEqual(['a', 'b', 'c'].map((id) => [page.style(id).flexGrow, page.style(id).flexBasis === undefined]), [[undefined, true], [1, false], [undefined, true]]);
  page.renderer.unmount();
});

test('a share of the height of what’s as tall as its content is no height; of one with a height, it is', async () => {
  const page = await draw('p { height: 100%; } #tall { height: 50px; } #over { position: relative; } #d { position: absolute; }', '<div><p id="a">x</p></div><div id="tall"><p id="b">x</p></div><div id="over"><p id="d">x</p></div>');
  assert.deepEqual(['a', 'b', 'd'].map((id) => page.style(id).height), [undefined, '100%', '100%']);
  page.renderer.unmount();
});

test('a share of what scrolls sideways is of the part that shows', async () => {
  const page = await draw('#s { display: flex; overflow-x: auto; } section { flex: 0 0 80%; } aside { width: 25%; } #in { display: flex; } em { display: block; flex: 0 0 50%; }', '<div id="s"><section id="a">x</section><aside id="b">y</aside></div><div id="in"><em id="c">z</em></div>');
  assert.deepEqual([page.style('a').width, page.style('a').flexBasis, page.style('b').width], [320, undefined, 100]);
  assert.equal(page.style('c').flexBasis, '50%');
  await page.laidOut('s', 300);
  assert.deepEqual([page.style('a').width, page.style('b').width], [240, 75]);
  page.renderer.unmount();
});

test('a grid has as many columns as fit in its own room, at a column’s largest size if that’s a length', async () => {
  const page = await draw('main { padding: 0 40px; } .g { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 20px; } #b { grid-template-columns: repeat(auto-fit, minmax(80px, 180px)); } #c { grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); }', ['a', 'b', 'c'].map((id) => `<main><div class="g" id="${id}"><p>1</p><p>2</p></div></main>`).join(''));
  const rows = (id) => page.view(id).findAll((n) => n.type === 'View' && flat(n.props.style).flexDirection === 'row').length;
  assert.deepEqual(['a', 'b', 'c'].map(rows), [1, 0, 0], 'two of 180, or 200, don’t fit in 320');
  await page.laidOut('a', 310);
  assert.equal(rows('a'), 0, 'two of 150 and the gap don’t fit in 310');
  await page.laidOut('a', 400);
  assert.equal(rows('a'), 1);
  page.renderer.unmount();
});

test('a ch is as wide as a 0', async () => {
  const page = await draw('#a { max-width: 32ch; font-size: 16px; }', '<p id="a">x</p>');
  assert.equal(page.style('a').maxWidth, 288);
  page.renderer.unmount();
});

// ---- tables

const cells = (page) => ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => Math.round(page.style(id).width));
const TABLE = '<table id="t"><thead><tr><th id="a">Project</th><th id="b">Client</th><th id="c">Open</th></tr></thead><tbody><tr><td id="d">Online booking for the ski shop</td><td id="e">Canaan Valley Ski Shop</td><td id="f">4</td></tr></tbody></table>';

test('a table’s rows agree on their columns, each as wide as what’s in it wants, and fill the room', async () => {
  const page = await draw('th, td { padding: 0 8px; }', TABLE);
  const [a, b, c, ...second] = cells(page);
  assert.deepEqual(second, [a, b, c]);
  assert.ok(a > b && b > c, `${[a, b, c]}`);
  assert.ok(Math.abs(a + b + c - 400) <= 2);
  assert.equal(page.style('a').flexGrow, 0);
  assert.equal(page.all('ScrollView').length, 0);
  await page.laidOut('t', 300);
  assert.ok(Math.abs(cells(page).slice(0, 3).reduce((x, y) => x + y) - 300) <= 2);
  page.renderer.unmount();
});

test('a table too wide for the room scrolls sideways, its words whole', async () => {
  const page = await draw('th { white-space: nowrap; } input { min-width: 300px; }', '<table><tr><th id="a"><b>Where it</b> stands now</th><th id="b">Name</th></tr><tr><td id="c">x</td><td id="d"><input></td></tr></table>');
  const [scroll] = page.all('ScrollView');
  assert.equal(scroll.props.horizontal, true);
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => page.style(id).width);
  assert.deepEqual([c, d], [a, b]);
  assert.ok(a > 140 && b >= 300, `${[a, b]}`);
  assert.equal(flat(scroll.findAll((n) => n.type === 'View')[0].props.style).width, a + b);
  page.renderer.unmount();
});

test('a cell across columns is as wide as they are; what a cell generates counts in its width', async () => {
  const page = await draw('.dot::before { content: ""; display: inline-block; width: 120px; height: 4px; } table { width: 100%; }', '<table><tr><td id="a">a</td><td id="b"><span class="dot">x</span></td><td id="c">abc</td></tr><tr><td id="d" colspan="2">both of them at once</td><td id="e">z</td></tr></table>');
  const width = (id) => page.style(id).width;
  assert.ok(Math.abs(width('d') - width('a') - width('b')) < 0.01);
  assert.ok(Math.abs(width('e') - width('c')) < 0.01);
  assert.ok(width('b') > 120, `${width('b')}`);
  assert.ok(width('a') < 60, `${width('a')}`);
  page.renderer.unmount();
});

test('a table whose rows are made into cards isn’t laid out as one; its sticky heading is one of its row', async () => {
  const cards = await draw('table, tr, td { display: block; }', '<table><tr><td id="a">x</td><td>y</td></tr></table>');
  assert.equal(cards.style('a').width, undefined);
  cards.renderer.unmount();
  const page = await draw('th { position: sticky; left: 0; top: 0; }', '<table><tr><th id="a">x</th><td id="b">y</td></tr></table>');
  assert.equal(page.all('Animated.View').length, 0);
  assert.equal(Math.round(page.style('a').width + page.style('b').width), 400);
  page.renderer.unmount();
});

test('room is shared out between the narrowest and the widest columns can be', () => {
  const columns = [{ min: 50, max: 100 }, { min: 50, max: 300 }];
  assert.deepEqual(shareWidth(columns, 80), [50, 50]);
  assert.deepEqual(shareWidth(columns, 250), [75, 175]);
  assert.deepEqual(shareWidth(columns, 800), [200, 600]);
});

// ---- text and lists

test('a link with room above and below it stays in its sentence; on its own, it keeps the room', async () => {
  const page = await draw('a { display: inline-block; padding-block: 4px; }', '<ul><li>On the <a href="/x">call list</a>, unless.</li><li><a href="/y" id="own">Alone</a></li></ul><p>In <a id="box" style="background: red">a box</a></p>');
  assert.ok(page.text('On the call list, unless.'));
  assert.equal(page.style('own').paddingTop, 4);
  assert.equal(page.style('box').paddingTop, 4);
  page.renderer.unmount();
});

test('a list’s marker is in the room its padding makes, beside its first line', async () => {
  const page = await draw('ul { padding-left: 40px; } .flush { padding: 0; } li > p { margin: 15px 0; }', '<ul><li id="a"><p id="p">x</p></li></ul><ul class="flush"><li>y</li></ul>');
  const [hung, flush] = page.all('Text').filter((n) => textOf(n) === '•').map((n) => flat(n.props.style));
  assert.deepEqual([hung.width, hung.marginLeft, hung.textAlign], [40, -40, 'right']);
  assert.equal(flush.marginLeft, undefined);
  assert.equal(page.style('p').marginTop, 0, 'what’s above its first line is above the marker too');
  page.renderer.unmount();
});

test('a counter numbers the children of what starts it', async () => {
  const page = await draw('ol { counter-reset: step; list-style: none; } ol.late { counter-reset: other step 4; } li span::before { counter-increment: step; content: counter(step) "."; } p::before { content: "[" counter(none) "]"; }', '<ol><li><span>a</span></li><li><span>b</span></li></ol><ol class="late"><li><span>c</span></li></ol><p>d</p>');
  for (const said of ['1.a', '2.b', '5.c', '[]d']) assert.ok(page.text(said), said);
  page.renderer.unmount();
});

test('Android draws text with a hair of space after it, so its last word fits where it was measured; one line has none', async () => {
  const page = await draw('.one { white-space: nowrap; }', '<p>Your usual week</p><p class="one">Just one</p>');
  assert.equal(page.text('Your usual week').children.at(-1), ' ');
  assert.deepEqual(page.text('Just one').children, ['Just one']);
  page.renderer.unmount();
});

// ---- controls

test('a field’s text starts at its start, whatever’s around it', async () => {
  const page = await draw('', '<table><tr><th><input id="a" value="Antietam"></th></tr></table>');
  assert.equal(flat(page.all('TextInput')[0].props.style).textAlign, 'left');
  page.renderer.unmount();
});

test('a checkbox is the size and the color its page gives it, and where', async () => {
  const page = await draw('input { width: 26px; height: 26px; accent-color: rgb(1, 2, 3); } #gone { position: absolute; opacity: 0; }', '<input type="checkbox" id="a" checked><input type="radio" id="gone">');
  assert.deepEqual([page.style('a').width, page.style('a').backgroundColor], [26, 'rgb(1, 2, 3)']);
  assert.deepEqual([page.style('gone').position, page.style('gone').opacity], ['absolute', 0]);
  page.renderer.unmount();
});

test('a checkbox its page draws (appearance: none) is its box and what it generates', async () => {
  const page = await draw('input { appearance: none; display: inline-grid; width: 30px; height: 20px; background: white; border: 2px solid red; } input:checked { background: blue; } input:checked::before { content: ""; width: 9px; height: 5px; background: lime; }', '<input type="checkbox" id="a" aria-label="Pick">');
  const box = () => page.style('a');
  assert.deepEqual([box().width, box().height, box().backgroundColor, box().borderTopColor], [30, 20, 'rgb(255, 255, 255)', 'rgb(255, 0, 0)']);
  const ticks = () => page.view('a').findAll((n) => n.type === 'View' && flat(n.props.style).width === 9).length;
  assert.equal(ticks(), 0);
  assert.equal(page.view('a').props.accessibilityLabel, 'Pick');
  await page.do(() => document.getElementById('a').click());
  assert.equal(box().backgroundColor, 'rgb(0, 0, 255)');
  assert.equal(ticks(), 1);
  assert.deepEqual([box().alignItems, box().justifyContent], ['center', 'center']);
  page.renderer.unmount();
});

// ---- scrolling

test('what sticks to the bottom stays there until the page gets to its place', async () => {
  // Its list starts 100 down the page; its own place is at 1000, and it's 60 tall.
  ReactNative.layout.of = (props) => (props.collapsable === false && props.style?.zIndex === 10 ? { y: 1000, height: 60 } : flat(props.style).height === 999 ? { y: 100, height: 999 } : { y: 0, height: 0 });
  const page = await draw('section { height: 999px; } form { position: sticky; bottom: 20px; }', '<section><form>bar</form></section>');
  await page.do(() => page.all('Animated.ScrollView')[0].props.onLayout({ nativeEvent: { layout: { height: 800 } } }));
  await page.do(() => page.all('Animated.ScrollView')[0].props.onContentSizeChange());
  const { interpolation } = page.all('Animated.View')[0].props.style.transform[0].translateY;
  assert.deepEqual([interpolation.inputRange, interpolation.outputRange, interpolation.extrapolate], [[-620, 280], [-900, 0], 'clamp']);
  ReactNative.layout.of = () => ({ y: 0, height: 0 });
  page.renderer.unmount();
});

// ---- what the console said

test('a transition that starts as an element’s parent is drawn doesn’t redraw it in the middle of that', async () => {
  const said = [];
  const { error } = console;
  console.error = (...args) => said.push(args.join(' '));
  try {
    const page = await draw('p { opacity: 1; transition: opacity 5s; } .on p { opacity: 0.2; } .on b { display: block; }', '<section><p id="a"><b>x</b></p></section>');
    await page.do(() => { document.querySelector('section').className = 'on'; });
    assert.equal(document.querySelector('p').getAnimations().length, 1);
    assert.deepEqual(said.filter((text) => /while rendering/.test(text)), []);
    await page.do(() => new Promise((resolve) => setTimeout(resolve, 60)));
    assert.ok(page.style('a').opacity < 1, 'and it runs');
    page.renderer.unmount();
  } finally {
    console.error = error;
  }
});

test('an SVG that’s transformed is, in the terms react-native-svg reads', async () => {
  useSvgLibrary(svgLibrary);
  const page = await draw('.flip { transform: scaleX(-1); } .turn { transform: translateX(4px) rotate(45deg); } .half { transform: translateX(-50%); }', ['flip', 'turn', 'half'].map((c) => `<svg class="${c}" viewBox="0 0 9 9"></svg>`).join(''));
  assert.deepEqual(page.all('Svg').map((n) => flat(n.props.style).transform), [[{ scaleX: -1 }], [{ translateX: 4 }, { rotate: '45deg' }], [{ translateX: '-50%' }]]);
  page.renderer.unmount();
});

test('what changes quietly is said once, when that’s done', async () => {
  const node = document.createElement('p');
  let said = 0;
  const stop = watch(node, () => { said++; });
  quietly(() => { touch(node); quietly(() => touch(node)); assert.equal(said, 0); });
  assert.equal(said, 0);
  await settle();
  assert.equal(said, 1);
  touch(node);
  assert.equal(said, 2);
  stop();
});
