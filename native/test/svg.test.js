import { test } from 'node:test';
import assert from 'node:assert/strict';
import { component, settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import svgStandIn from './support/react-native-svg.js';
import { DocumentView } from '../src/react-native/render.js';
import { useSvgLibrary } from '../src/react-native/svg.js';
import { StyleEngine } from '../src/style/index.js';

useSvgLibrary(svgStandIn);

const icons = await component(`
<style>
  :scope { display: block; color: #2563eb; }
  button { color: inherit; }
  .big { width: 2rem; }
  .red path { fill: red; }
</style>
<icon-row>
  <button><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>Add</button>
  <svg class="big" viewBox="0 0 12 18"><g stroke="green" stroke-width="2"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5" stroke="none"/></g></svg>
  <svg class="red" viewBox="0 0 24 24" width="24" height="24"><path fill="blue" d="M0 0h24v24H0z"/></svg>
</icon-row>
`);

test('inline SVG is drawn with react-native-svg: sized by CSS, attributes or viewBox, painted as a browser paints it', async () => {
  document.body.replaceChildren(document.createElement(icons.tag));
  await settle();
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(DocumentView, { document, engine: new StyleEngine(document) })); });
  const svgs = renderer.root.findAll((n) => n.type === 'Svg');
  assert.equal(svgs.length, 3);
  const [plus, grip, square] = svgs;
  assert.equal(plus.props.width, 18);
  assert.equal(plus.props.viewBox, '0 0 24 24');
  assert.equal(plus.findByType('Path').props.fill, 'rgb(37, 99, 235)', 'currentColor is the CSS color');
  assert.equal(grip.props.width, 32, 'CSS width');
  assert.equal(grip.props.height, 48, 'height from the viewBox ratio');
  const [one, two] = grip.findAll((n) => n.type === 'Circle');
  assert.equal(one.props.stroke, 'rgb(0, 128, 0)', 'inherited from the group');
  assert.equal(one.props.strokeWidth, '2');
  assert.equal(two.props.stroke, 'none', 'its own attribute');
  assert.equal(square.findByType('Path').props.fill, 'rgb(255, 0, 0)', 'author CSS beats the presentation attribute');
  renderer.unmount();
});

test('a mask image fetched through another realm’s promise still draws once loaded', async () => {
  const { svgImage } = await import('../src/react-native/svg.js');
  const realFetch = globalThis.fetch;
  const vm = await import('node:vm');
  const OtherPromise = vm.runInNewContext('Promise');
  globalThis.fetch = () => OtherPromise.resolve({ ok: true, text: () => OtherPromise.resolve('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>') });
  try {
    let ready = 0;
    assert.equal(svgImage('https://icons.example/other-realm.svg', document, () => ready++), null, 'loading');
    assert.equal(svgImage('https://icons.example/other-realm.svg', document), null, 'still loading: not the pending promise');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(ready, 1);
    assert.equal(svgImage('https://icons.example/other-realm.svg', document).localName, 'svg');
  } finally {
    globalThis.fetch = realFetch;
  }
});
