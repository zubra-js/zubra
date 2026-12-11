import { test } from 'node:test';
import assert from 'node:assert/strict';
import { component, settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import svgStandIn from './support/react-native-svg.js';
import { DocumentView, contentText } from '../src/react-native/render.js';
import { useSvgLibrary } from '../src/react-native/svg.js';
import { StyleEngine } from '../src/style/index.js';

useSvgLibrary(svgStandIn);

const textOf = (instance) => (typeof instance === 'string' ? instance.replace('\u200a', '') : (instance.children ?? []).map(textOf).join(''));
const flat = (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});

test('content values: strings with escapes, attr(), quotes; none and normal make no box', () => {
  const element = document.createElement('a');
  element.setAttribute('data-count', '3');
  assert.equal(contentText('"\\2192  next"', element), '→ next');
  assert.equal(contentText('"(" attr(data-count) ")"', element), '(3)');
  assert.equal(contentText('open-quote', element), '“');
  assert.equal(contentText('""', element), '');
  assert.equal(contentText('"★" / "starred"', element), '★');
  assert.equal(contentText('none', element), null);
  assert.equal(contentText('normal', element), null);
});

const icon = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="black" d="M3 3h18v18H3z"/></svg>');
const tabs = await component(`
<style>
  :scope { display: block; color: #2563eb; }
  .req::after { content: " *"; color: red; }
  .more::before { content: "\\2192  "; }
  nav { display: flex; }
  nav a { display: flex; flex-direction: column; align-items: center; text-decoration: none; color: inherit; }
  nav a::before { content: ""; width: 24px; height: 24px; background: currentColor; mask: var(--icon) center / contain no-repeat; }
  nav a[href="/"] { --icon: url("data:image/svg+xml,${icon}"); }
  .gone::before { content: "never"; display: none; }
  .note::before { content: "Note: "; font-weight: bold; }
  .png::before { content: ""; width: 16px; height: 16px; background: #16a34a; mask: url("/icons/check.png") center / contain no-repeat; }
</style>
<tab-bar>
  <label class="req">Name</label>
  <p><a class="more" href="/more">More</a></p>
  <nav><a href="/">Home</a></nav>
  <p class="gone">Plain</p>
  <p class="note">bring the keys</p>
  <div class="png">Done</div>
</tab-bar>
`);

test('::before and ::after: text joins its line, a sized box with a mask is an icon in the color', async () => {
  document.body.replaceChildren(document.createElement(tabs.tag));
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  const texts = renderer.root.findAll((n) => n.type === 'Text').map(textOf);
  assert.ok(texts.includes('Name *'), `the asterisk follows the label: ${JSON.stringify(texts)}`);
  const star = renderer.root.findAll((n) => n.type === 'Text' && textOf(n) === ' *')[0];
  assert.equal(flat(star.props.style).color, 'rgb(255, 0, 0)');
  assert.ok(texts.includes('→ More'), `generated text inside an inline link: ${JSON.stringify(texts)}`);
  assert.ok(texts.includes('Plain') && !texts.some((t) => t.includes('never')), 'display: none generates nothing');
  assert.ok(texts.includes('Note: bring the keys'), 'a block’s generated text is the start of its line');
  const png = renderer.root.findAll((n) => n.type === 'Image')[0];
  assert.equal(png.props.tintColor, 'rgb(22, 163, 74)', 'a raster mask is the image tinted in the box’s color');
  assert.match(png.props.source.uri, /\/icons\/check\.png$/);
  const svg = renderer.root.findAll((n) => n.type === 'Svg')[0];
  assert.ok(svg, 'the mask image is drawn');
  assert.equal(svg.findByType('Path').props.fill, 'rgb(37, 99, 235)', 'in the box’s background color (currentColor)');
  renderer.unmount();
});
