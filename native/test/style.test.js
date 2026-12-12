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

test('container queries match the nearest query container’s width', () => {
  const css = '.c { container-type: inline-size; padding: 0 20px; } .wide { width: 600px; } p { color: red; } @container (max-width: 500px) { p { color: blue; } } @container side (min-width: 1px) { p { font-size: 30px; } }';
  // The phone is 390px wide: the container's content is 350px.
  assert.equal(styled(css, '<div class="c"><p>a</p></div>', 'p').text.color, 'rgb(0, 0, 255)');
  assert.equal(styled(css, '<div class="c wide"><p>a</p></div>', 'p').text.color, 'rgb(255, 0, 0)', 'wider than the query');
  assert.equal(styled(css, '<p>a</p>', 'p').text.color, 'rgb(255, 0, 0)', 'no container: no match');
  assert.notEqual(styled(css, '<div class="c"><p>a</p></div>', 'p').text.fontSize, 30, 'a named query needs a container of that name');
  // Once laid out, the measured width counts.
  const measured = styled(css, '<div class="c"><p>a</p></div>', 'p');
  document.querySelector('.c')._layout = { width: 800 };
  const again = new StyleEngine(document);
  let c = null;
  for (const element of [document.documentElement, document.body, document.querySelector('.c'), document.querySelector('p')]) c = again.compute(element, c);
  assert.equal(textStyle(c, again).color, 'rgb(255, 0, 0)', 'measured at 800px');
  assert.ok(measured);
});

test('inset shadows are kept; a grid item aligns across by justify-self', () => {
  const { view } = styled('.i { box-shadow: inset 0 2px 0 #2563eb; }', '<div class="i"></div>', '.i');
  assert.equal(view.boxShadow, 'inset 0 2px 0 rgb(37, 99, 235)');
  const css = '.g { display: grid; } .a { align-self: start; } .j { justify-self: center; }';
  const grid = (cls) => {
    document.body.innerHTML = `<div class="g"><div class="${cls}"></div></div>`;
    const engine = new StyleEngine(document);
    let c = null;
    for (const e of [document.documentElement, document.body, document.querySelector('.g'), document.querySelector(`.${cls}`)]) c = engine.compute(e, c);
    return viewStyle(c, engine, { flexItem: true, gridItem: true });
  };
  document.head.innerHTML = `<style>${css}</style>`;
  assert.equal(grid('a').alignSelf, undefined, 'align-self is along: it stays the full width');
  assert.equal(grid('j').alignSelf, 'center');
});

test('align-self does nothing in block flow', () => {
  assert.equal(styled('.s { align-self: start; }', '<div><div class="s"></div></div>', '.s').view.alignSelf, undefined);
});

test('gradients reach React Native with colors it reads', () => {
  const { view } = styled('.g { background: linear-gradient(to right, oklch(0.628 0.2577 29.23), color-mix(in srgb, white 50%, black) 80%); }', '<div class="g"></div>', '.g');
  assert.equal(view.backgroundImage, 'linear-gradient(to right, rgb(255, 0, 0), rgb(128, 128, 128) 80%)');
  assert.equal(view.backgroundColor, 'rgb(255, 0, 0)', 'and a solid fallback');
});

test('elements that match the same rules under the same style share it; one that differs has its own', () => {
  const css = 'li { color: red; } li.odd { color: blue; } li b { margin: 1px; }';
  const { engine } = styled(css, '<ul><li><b>a</b></li><li><b>b</b></li><li class="odd"><b>c</b></li><li style="color: green"><b>d</b></li></ul>', 'ul');
  const ul = engine.compute(document.querySelector('ul'), null);
  const rows = [...document.querySelectorAll('li')].map((li) => engine.compute(li, ul));
  const cells = [...document.querySelectorAll('b')].map((b, i) => engine.compute(b, rows[i]));
  assert.equal(rows[0].values, rows[1].values, 'two alike');
  assert.equal(rows[1].element, document.querySelectorAll('li')[1], 'each still its own element’s');
  assert.equal(cells[0].values, cells[1].values, 'and their children');
  assert.equal(cells[1].parent, rows[1]);
  assert.deepEqual(rows.map((r) => textStyle(r, engine).color), ['rgb(255, 0, 0)', 'rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(0, 128, 0)']);
  assert.deepEqual(cells.map((c) => textStyle(c, engine).color), ['rgb(255, 0, 0)', 'rgb(255, 0, 0)', 'rgb(0, 0, 255)', 'rgb(0, 128, 0)'], 'inherited from its own row');
  // A style converted for drawing is the caller's to change.
  viewStyle(cells[0], engine).marginTop = 99;
  assert.equal(viewStyle(cells[1], engine).marginTop, 1);
});

/** How many times styling `element` climbs from one of its ancestors to the next. */
function climbs(engine, element) {
  const ancestors = [];
  for (let at = element.parentNode; at?.nodeType === 1; at = at.parentNode) ancestors.push(at);
  const parents = ancestors.map((at) => at.parentNode);
  let reads = 0;
  ancestors.forEach((at, i) => Object.defineProperty(at, 'parentNode', { configurable: true, get() { reads++; return parents[i]; } }));
  engine.epoch++;
  const computed = engine.compute(element, null);
  ancestors.forEach((at, i) => { delete at.parentNode; at.parentNode = parents[i]; });
  return { computed, reads };
}

test('a rule that needs an ancestor class, id or tag no ancestor has is passed over without climbing the page', () => {
  // A hundred rules like `.missing-7 span`, against a span a hundred elements deep: each would
  // otherwise look at every ancestor for its class.
  const rules = Array.from({ length: 100 }, (_, i) => `.missing-${i} span { color: red; } nav-${i} span { color: red; }`).join('\n');
  const { engine } = styled(`${rules}\n.outer span { color: blue; }`, `<div class="outer">${'<div>'.repeat(100)}<span>deep</span>`, 'span');
  const { computed, reads } = climbs(engine, document.querySelector('span'));
  assert.equal(textStyle(computed, engine).color, 'rgb(0, 0, 255)', 'the rule whose ancestor is there still matches');
  assert.ok(reads < 1000, `climbed ${reads} times`);
});

test('a component’s @scope is looked for only where the component is', () => {
  // The compiler writes a light-DOM component's CSS as `@scope (its-tag) to (…)`.
  const rules = Array.from({ length: 100 }, (_, i) => `@scope (x-card-${i}) to ([data-zb-slotted="x-card-${i}"]) { span { color: red; } }`).join('\n');
  const { engine } = styled(`${rules}\n@scope (x-page) { span { color: blue; } }`, `<x-page>${'<div>'.repeat(100)}<span>deep</span></x-page>`, 'span');
  const { computed, reads } = climbs(engine, document.querySelector('span'));
  assert.equal(textStyle(computed, engine).color, 'rgb(0, 0, 255)', 'its own component’s scope still styles it');
  assert.ok(reads < 1000, `climbed ${reads} times`);
});

test('rules that need an ancestor match through ids, child and sibling steps, and a shadow host', () => {
  const css = '#top .a > .b i { color: red; } .x + .y i { margin-top: 3px; } .host-side i { margin-left: 4px; } .none .y i { margin-right: 5px; }';
  const { engine } = styled(css, '<div id="top"><div class="a"><div class="b"><div class="x"></div><div class="y"><p><i>i</i></p></div></div></div></div><div class="host-side"><x-box></x-box></div>', 'i');
  const i = document.querySelector('i');
  const view = viewStyle(engine.compute(i, null), engine);
  assert.equal(textStyle(engine.compute(i, null), engine).color, 'rgb(255, 0, 0)');
  assert.equal(view.marginTop, 3, 'the sibling step’s');
  assert.equal(view.marginRight, undefined, 'no .none above it');
  // A shadow root's own rule climbs to its host and past it, as the matcher does.
  const host = document.querySelector('x-box');
  host.attachShadow({ mode: 'open' }).innerHTML = '<style>.host-side i { margin-left: 4px; }</style><p><i>in</i></p>';
  engine.epoch++;
  assert.equal(viewStyle(engine.compute(host.shadowRoot.querySelector('i'), null), engine).marginLeft, 4);
});

test('a scope’s root can be the element itself, an ancestor by tag, or a shadow host', () => {
  const css = '@scope (p) { :scope { color: red; } } @scope (section.box) { b { margin-top: 2px; } } @scope (x-host) { b { margin-left: 6px; } } @scope (aside) { b { margin-right: 7px; } }';
  const { engine } = styled(css, '<section class="box"><p><b>b</b></p></section><x-host></x-host>', 'b');
  assert.equal(textStyle(engine.compute(document.querySelector('p'), null), engine).color, 'rgb(255, 0, 0)');
  const view = viewStyle(engine.compute(document.querySelector('b'), null), engine);
  assert.equal(view.marginTop, 2);
  assert.equal(view.marginRight, undefined, 'no aside around it');
  const host = document.querySelector('x-host');
  host.attachShadow({ mode: 'open' }).innerHTML = '<p><b>in</b></p>';
  engine.epoch++;
  assert.equal(viewStyle(engine.compute(host.shadowRoot.querySelector('b'), null), engine).marginLeft, 6);
});

test('a sheet adopted later, or a screen turned, styles the next elements by the rules then in force', () => {
  const { engine } = styled('p { color: red; } @media (min-width: 600px) { p { color: blue; } }', '<p>a</p>', 'p');
  const p = document.querySelector('p');
  const color = () => textStyle(engine.compute(p, null), engine).color;
  assert.equal(color(), 'rgb(255, 0, 0)');
  engine.media = { ...engine.media, width: 800 };
  engine.epoch++;
  assert.equal(color(), 'rgb(0, 0, 255)', 'the wider screen’s');
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('p { color: green; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  engine.epoch++;
  assert.equal(color(), 'rgb(0, 128, 0)', 'the new sheet’s');
  sheet.replaceSync('p { color: red; }');
  engine.epoch++;
  assert.equal(color(), 'rgb(255, 0, 0)', 'its new text’s');
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
});

test('a shadow root’s rules style what’s in it and (:host) its host, and nothing outside', () => {
  const { engine } = styled('', '<x-box></x-box><p>out</p>', 'x-box');
  const host = document.querySelector('x-box');
  host.attachShadow({ mode: 'open' }).innerHTML = '<style>:host { color: blue; } p { color: green; }</style><p>in</p>';
  const of = (element) => textStyle(engine.compute(element, null), engine).color;
  assert.equal(of(host), 'rgb(0, 0, 255)');
  assert.equal(of(host.shadowRoot.querySelector('p')), 'rgb(0, 128, 0)');
  assert.equal(of(document.querySelector('p')), 'rgb(0, 0, 0)');
});

test('an element no rule gives `content` has no ::before to work out', () => {
  const { engine } = styled('*::before { box-sizing: border-box; } p::before { content: "x"; }', '<p>a</p><b>c</b>', 'p');
  assert.equal(engine.compute(document.querySelector('b'), null, { pseudo: 'before' }), null);
  assert.equal(engine.compute(document.querySelector('p'), null, { pseudo: 'before' }).values.get('content'), '"x"');
});

test(':empty is empty with only comments and processing instructions (hydration markers) in it', () => {
  const css = 'td:empty { color: red; }';
  document.body.innerHTML = '<p></p>';
  const p = document.querySelector('p');
  assert.ok(p.matches(':empty'));
  p.append(document.createComment('x'), document.createProcessingInstruction('zb', '['));
  assert.ok(p.matches(':empty'));
  p.append(' ');
  assert.ok(!p.matches(':empty'));
  assert.ok(css);
});

test('env() is nothing to inset, or its fallback’s place', () => {
  assert.equal(styled('p { padding-bottom: calc(4px + env(safe-area-inset-bottom)); }', '<p>a</p>', 'p').view.paddingBottom, 4);
  assert.equal(styled('p { padding-bottom: env(safe-area-inset-bottom, 20px); }', '<p>a</p>', 'p').view.paddingBottom, 0);
  assert.equal(styled('p { --b: env(keyboard-inset-height, max(1px, 2px)); padding-bottom: calc(var(--b) + 3px); }', '<p>a</p>', 'p').view.paddingBottom, 3);
});

test('text of a transparent color isn’t drawn in Android’s default one', () => {
  const alpha = (css) => Number(/([\d.]+)\)$/.exec(styled(`p { color: ${css}; }`, '<p>a</p>', 'p').text.color)[1]);
  assert.ok(alpha('transparent') > 0 && alpha('transparent') < 0.02);
  assert.equal(styled('p { color: rgb(1 2 3 / 50%); }', '<p>a</p>', 'p').text.color, 'rgba(1, 2, 3, 0.5)');
});

test('a transform moves by a share of the element, or by its font size', () => {
  assert.deepEqual(styled('p { transform: translateY(-70%) rotate(45deg); }', '<p>a</p>', 'p').view.transform, [{ translateY: '-70%' }, { rotate: '45deg' }]);
  assert.equal(styled('p { font-size: 20px; transform: translateY(-0.5em); }', '<p>a</p>', 'p').view.transform, 'translateY(-10px)');
});

test('an outline is a ring outside the box', () => {
  const view = styled('p { outline: 2px solid blue; outline-offset: 1px; }', '<p>a</p>', 'p').view;
  assert.deepEqual([view.outlineWidth, view.outlineColor, view.outlineStyle, view.outlineOffset], [2, 'rgb(0, 0, 255)', 'solid', 1]);
  assert.equal(styled('p { outline: none; }', '<p>a</p>', 'p').view.outlineWidth, undefined);
});

test('a flex container that wraps stretches its lines, unless it says otherwise', () => {
  assert.equal(styled('p { display: flex; flex-wrap: wrap; }', '<p>a</p>', 'p').view.alignContent, 'stretch');
  assert.equal(styled('p { display: flex; flex-wrap: wrap; align-content: center; }', '<p>a</p>', 'p').view.alignContent, 'center');
  assert.equal(styled('p { display: flex; }', '<p>a</p>', 'p').view.alignContent, undefined);
});

test('minmax() up to its content is as wide as it, and as its least at least', () => {
  const columns = (template) => { const { computed, engine } = styled(`p { display: grid; grid-template-columns: ${template}; }`, '<p>a</p>', 'p'); return gridColumns(computed, engine); };
  assert.deepEqual(columns('minmax(5rem, max-content) minmax(0, 1fr)'), [{ auto: true, max: true, min: 80 }, { fr: 1 }]);
  assert.deepEqual(columns('minmax(min-content, auto) 1fr'), [{ auto: true, max: false, min: undefined }, { fr: 1 }]);
});

test('a dashed border the same all round is one border, which Android can dash', () => {
  const one = styled('p { border: 1px dashed red; }', '<p>a</p>', 'p').view;
  assert.deepEqual([one.borderStyle, one.borderWidth, one.borderColor, one.borderTopWidth], ['dashed', 1, 'rgb(255, 0, 0)', undefined]);
  const other = styled('p { border: 1px dashed red; border-top-width: 2px; }', '<p>a</p>', 'p').view;
  assert.deepEqual([other.borderWidth, other.borderTopWidth], [undefined, 2]);
});
