import { test } from 'node:test';
import assert from 'node:assert/strict';
import './support/setup.js';
import { StyleEngine, viewStyle, textStyle, parseColor, gridColumns } from '../src/style/index.js';

function styled(css, html, selector) {
  document.head.replaceChildren();
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  document.body.innerHTML = html;
  const engine = new StyleEngine(document);
  const chain = [];
  for (let at = document.body.querySelector(selector); at; at = at.parentElement) chain.unshift(at);
  let computed = null;
  for (const element of chain) computed = engine.compute(element, computed);
  return { computed, engine, view: viewStyle(computed, engine), text: textStyle(computed, engine) };
}

test('colors: hex, rgb, hsl, oklch and color-mix come out as rgb()', () => {
  assert.deepEqual(parseColor('#2563eb'), [37, 99, 235, 1]);
  assert.deepEqual(parseColor('rgb(10 20 30 / 50%)'), [10, 20, 30, 0.5]);
  assert.deepEqual(parseColor('hsl(0 100% 50%)'), [255, 0, 0, 1]);
  assert.deepEqual(parseColor('oklch(0.628 0.2577 29.23)'), [255, 0, 0, 1]);
  assert.deepEqual(parseColor('color-mix(in srgb, white 50%, black)'), [128, 128, 128, 1]);
  assert.deepEqual(parseColor('color-mix(in oklab, red 0%, blue)'), [0, 0, 255, 1]);
});

test('the cascade: unlayered beats layered, later layers beat earlier, !important reverses them', () => {
  const css = '@layer base, components; @layer components { p { color: blue; } } @layer base { p { color: red; } } p.x { color: green; }';
  assert.equal(styled(css, '<p>one</p>', 'p').text.color, 'rgb(0, 0, 255)', 'components over base');
  assert.equal(styled(css, '<p class="x">one</p>', 'p').text.color, 'rgb(0, 128, 0)', 'unlayered over layered');
  const important = '@layer base, components; @layer base { p { color: red !important; } } @layer components { p { color: blue !important; } }';
  assert.equal(styled(important, '<p>one</p>', 'p').text.color, 'rgb(255, 0, 0)', 'important: the earlier layer wins');
});

test('@scope stops at its limit; specificity and order decide the rest', () => {
  const css = '@scope (my-card) to (.inner) { p.s { color: red; } } p { color: blue; } #one { color: purple; } p { font-size: 20px; } p { font-size: 10px; }';
  assert.equal(styled(css, '<my-card><p class="s">a</p></my-card>', 'p').text.color, 'rgb(255, 0, 0)', 'in scope');
  assert.equal(styled(css, '<my-card><div class="inner"><p class="s">a</p></div></my-card>', 'p').text.color, 'rgb(0, 0, 255)', 'past the limit');
  assert.equal(styled(css, '<p class="s">a</p>', 'p').text.color, 'rgb(0, 0, 255)', 'outside the scope');
  assert.equal(styled(css, '<my-card><div class="inner"><p id="one">a</p></div></my-card>', 'p').text.color, 'rgb(128, 0, 128)');
  assert.equal(styled(css, '<p>a</p>', 'p').text.fontSize, 10, 'the later of equal rules');
});

test('custom properties inherit and substitute, with fallbacks; text properties inherit, box ones do not', () => {
  const css = ':root { --accent: #2563eb; --pad: 0.5rem; } .card { padding: var(--pad); color: var(--accent); border: 1px solid var(--missing, #000); font-size: 1.5rem; } .card span { margin: 1em; }';
  const card = styled(css, '<div class="card"><span>x</span></div>', '.card');
  assert.equal(card.view.paddingTop, 8);
  assert.equal(card.view.borderTopColor, 'rgb(0, 0, 0)');
  const span = styled(css, '<div class="card"><span>x</span></div>', 'span');
  assert.equal(span.text.color, 'rgb(37, 99, 235)', 'color inherits');
  assert.equal(span.text.fontSize, 24, 'font size inherits');
  assert.equal(span.view.paddingTop, undefined, 'padding does not');
  assert.equal(span.view.marginTop, 24, 'em is the element’s own font size');
});

test('display decides direction: flex is a row, block a column; grids list their columns', () => {
  const css = '.row { display: flex; gap: 4px; } .grid { display: grid; grid-template-columns: 2fr 1fr 80px; }';
  assert.equal(styled(css, '<div class="row"></div>', '.row').view.flexDirection, 'row');
  assert.equal(styled(css, '<div class="row"></div>', '.row').view.columnGap, 4);
  assert.equal(styled(css, '<section></section>', 'section').view.flexDirection, 'column');
  const grid = styled(css, '<div class="grid"></div>', '.grid');
  assert.deepEqual(gridColumns(grid.computed, grid.engine), [{ fr: 2 }, { fr: 1 }, { px: 80 }]);
});

test('media queries follow the screen', () => {
  const css = 'p { color: red; } @media (min-width: 600px) { p { color: blue; } }';
  assert.equal(styled(css, '<p>a</p>', 'p').text.color, 'rgb(255, 0, 0)', 'a phone is narrower than 600px');
});

test('a grid centres with place-items: across and along', () => {
  const { view } = styled('.b { display: inline-grid; place-items: center; width: 40px; height: 40px; }', '<button class="b">x</button>', '.b');
  assert.equal(view.alignItems, 'center');
  assert.equal(view.justifyContent, 'center');
});
