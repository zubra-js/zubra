// CSS that phones needed beyond the first release: :focus-within, grid rows, container units,
// commitStyles() and display transitions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { StyleEngine } from '../src/style/index.js';
import { setFocus } from '../src/dom/nodes.js';

const flat = (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
const views = (renderer, predicate) => renderer.root.findAll((n) => (n.type === 'View' || n.type === 'Pressable') && predicate(flat(n.props.style)));
const redraw = () => act(async () => { await settle(); });

async function page(css, html) {
  document.head.replaceChildren();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  document.body.innerHTML = html;
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  return renderer;
}

test(':focus-within follows the focus as it moves in and out', async () => {
  const renderer = await page(
    '.field { width: 200px; height: 40px; border: 1px solid gray; } .field:focus-within { border-color: rgb(0, 0, 255); } .other { width: 201px; height: 40px; }',
    '<div class="field"><label>Name <input id="name"></label></div><div class="other"><input id="other"></div>',
  );
  const field = () => views(renderer, (s) => s.width === 200)[0];
  assert.equal((flat(field().props.style).borderTopColor ?? flat(field().props.style).borderColor), 'rgb(128, 128, 128)');
  await act(async () => { setFocus(document, document.getElementById('name')); await settle(); });
  assert.equal((flat(field().props.style).borderTopColor ?? flat(field().props.style).borderColor), 'rgb(0, 0, 255)', 'focused inside');
  await act(async () => { setFocus(document, document.getElementById('other')); await settle(); });
  assert.equal((flat(field().props.style).borderTopColor ?? flat(field().props.style).borderColor), 'rgb(128, 128, 128)', 'the focus moved out');
  renderer.unmount();
});

test('an area down several rows is drawn down them: a sidebar beside a header, a main and a footer', async () => {
  const renderer = await page(`
    .layout { display: grid; grid-template-columns: 80px 1fr; grid-template-rows: 50px 1fr 30px; height: 400px; gap: 4px;
      grid-template-areas: "side head" "side main" "side foot"; }
    .s { grid-area: side; } .h { grid-area: head; } .m { grid-area: main; } .f { grid-area: foot; }
  `, '<div class="layout"><nav class="s">Side</nav><header class="h">Head</header><main class="m">Main</main><footer class="f">Foot</footer></div>');
  const textIn = (node) => node.findAll((x) => x.type === 'Text').map((t) => [].concat(t.props.children).filter((c) => typeof c === 'string').join('')).join('').trim();
  const columns = views(renderer, (s) => s.flexDirection === 'row' && s.columnGap === 4)[0];
  assert.ok(columns, 'the template is cut into columns first (no row cut: the side crosses them all)');
  const [left, right] = columns.children.filter((c) => typeof c !== 'string');
  assert.equal(flat(left.props.style).width, 80);
  assert.equal(flat(right.props.style).flexGrow, 1);
  assert.equal(textIn(left), 'Side', 'the side is down the left');
  const rows = right.findAll((x) => x.type === 'View' && flat(x.props.style).flexDirection === 'column' && flat(x.props.style).rowGap === 4)[0];
  const bands = rows.children.filter((c) => typeof c !== 'string');
  assert.deepEqual(bands.map((b) => [flat(b.props.style).height, flat(b.props.style).flexGrow]), [[50, undefined], [undefined, 1], [30, undefined]], 'the rows sized by grid-template-rows');
  assert.deepEqual(bands.map(textIn), ['Head', 'Main', 'Foot']);
  renderer.unmount();
});

test('grid-template-rows and grid-auto-rows size a grid’s rows', async () => {
  const renderer = await page(`.g { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 60px; grid-auto-rows: 20px; } .g > div { height: auto; }`,
    '<div class="g"><div>a</div><div>b</div><div>c</div><div>d</div><div>e</div></div>');
  const rows = views(renderer, (s) => s.flexDirection === 'row' && s.columnGap !== undefined);
  assert.deepEqual(rows.map((r) => flat(r.props.style).height), [60, 20, 20]);
  renderer.unmount();
});

test('container units are a hundredth of the nearest container’s width', async () => {
  const renderer = await page(`
    .card { container-type: inline-size; width: 300px; padding: 10px; }
    .title { font-size: 10cqi; width: 50cqw; height: 20px; }
    .loose { width: 10cqw; height: 21px; }
  `, '<div class="card"><p class="title">Hi</p></div><div class="loose"></div>');
  const title = views(renderer, (s) => s.height === 20)[0];
  assert.equal(flat(title.props.style).width, 140, 'half of the card’s content box (300 − 2 × 10)');
  const text = title.findAll((n) => n.type === 'Text')[0];
  assert.equal(flat(text.props.style).fontSize, 28);
  assert.equal(flat(views(renderer, (s) => s.height === 21)[0].props.style).width, 39, 'outside any container: the screen’s');
  renderer.unmount();
});

test('display transitions with allow-discrete: a panel stays shown while it fades out, and fades in from @starting-style', async () => {
  const renderer = await page(`
    .panel { width: 120px; height: 30px; opacity: 1; transition: opacity 1s linear, display 1s allow-discrete; }
    .panel.gone { display: none; opacity: 0; }
    @starting-style { .panel { opacity: 0; } }
  `, '<div class="panel">Hi</div>');
  const panel = document.querySelector('.panel');
  const shown = () => views(renderer, (s) => s.width === 120)[0];
  for (const running of panel.getAnimations()) running.finish(); // (its own entrance)
  await redraw();
  panel.classList.add('gone');
  const animations = panel.getAnimations();
  assert.deepEqual(animations.map((a) => a.transitionProperty).sort(), ['display', 'opacity']);
  for (const a of animations) { a.pause(); a.currentTime = 500; }
  await redraw();
  assert.ok(shown(), 'still shown half way');
  assert.equal(flat(shown().props.style).opacity, 0.5);
  for (const a of animations) a.finish();
  await redraw();
  assert.equal(shown(), undefined, 'gone at the end');
  // Back again: from display: none, it starts at its @starting-style.
  panel.classList.remove('gone');
  const [enter] = panel.getAnimations().filter((a) => a.transitionProperty === 'opacity');
  assert.ok(enter, 'an entrance from @starting-style');
  enter.pause();
  enter.currentTime = 250;
  await redraw();
  assert.equal(flat(shown().props.style).opacity, 0.25);
  renderer.unmount();
});

test('display without allow-discrete still goes at once', async () => {
  const renderer = await page('.p { width: 121px; height: 30px; transition: opacity 1s, display 1s; } .p.gone { display: none; opacity: 0; }', '<div class="p">Hi</div>');
  const p = document.querySelector('.p');
  p.classList.add('gone');
  assert.deepEqual(p.getAnimations(), []);
  await redraw();
  assert.equal(views(renderer, (s) => s.width === 121)[0], undefined);
  renderer.unmount();
});

test('commitStyles() keeps where an animation had got to, in the style attribute', async () => {
  const renderer = await page('.box { width: 122px; height: 30px; }', '<div class="box"></div>');
  const box = document.querySelector('.box');
  const animation = box.animate([{ opacity: 0, transform: 'translateX(0px)' }, { opacity: 1, transform: 'translateX(100px)' }], { duration: 1000 });
  animation.pause();
  animation.currentTime = 300;
  animation.commitStyles();
  animation.cancel();
  assert.equal(box.style.getPropertyValue('opacity'), '0.3');
  assert.equal(box.style.getPropertyValue('transform'), 'translateX(30px)');
  await redraw();
  const style = flat(views(renderer, (s) => s.width === 122)[0].props.style);
  assert.equal(style.opacity, 0.3, 'drawn from the style attribute once the animation is gone');
  renderer.unmount();
});

test('a property declared and then taken back by inherit (with nothing to inherit) has no value, and styles all the same', async () => {
  const renderer = await page('.a { width: 123px; height: 31px; } .a.b { width: inherit; }', '<div class="a b">x</div>');
  const box = views(renderer, (s) => s.height === 31)[0];
  assert.equal(flat(box.props.style).width, undefined);
  renderer.unmount();
});
