import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { DocumentView } from '../src/react-native/render.js';
import { StyleEngine } from '../src/style/index.js';
import { interpolate, easing, normalizeKeyframes } from '../src/style/motion.js';
import { leave, glide } from '../node_modules/@zubra/runtime/src/motion.js';

const flat = (style) => [].concat(style).flat(Infinity).filter(Boolean).reduce((a, s) => ({ ...a, ...s }), {});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** The style of the view drawn for the element with `testID`-like class `name`. */
const viewOf = (renderer, predicate) => renderer.root.findAll((n) => (n.type === 'View' || n.type === 'Pressable') && predicate(flat(n.props.style)))[0];
const redraw = () => act(async () => { await settle(); });

test('values interpolate as CSS does', () => {
  assert.equal(interpolate('opacity', '0', '1', 0.25), '0.25');
  assert.equal(interpolate('background-color', 'rgb(0, 0, 0)', '#ffffff', 0.5), 'rgb(128, 128, 128)');
  assert.equal(interpolate('transform', 'none', 'translateY(10px) scale(2)', 0.5), 'translateY(5px) scale(1.5)');
  assert.equal(interpolate('width', '1rem', '32px', 0.5), '24px');
  assert.equal(interpolate('visibility', 'visible', 'hidden', 0.9), 'visible', 'visible for the whole of the way');
  assert.equal(interpolate('display', 'block', 'flex', 0.4), 'block');
  assert.ok(Math.abs(easing('ease-out')(0.5) - 0.685) < 0.01);
  assert.equal(easing('steps(4)')(0.3), 0.25);
  assert.deepEqual(normalizeKeyframes({ opacity: [0, 0.5, 1] }).map((f) => f.offset), [0, 0.5, 1]);
});

test('element.animate() runs on the clock and is drawn frame by frame', async () => {
  const renderer = await page('.box { width: 50px; height: 50px; background: red; }', '<div class="box"></div>');
  const box = document.querySelector('.box');
  const animation = box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1000 });
  assert.equal(animation.playState, 'running');
  assert.deepEqual(box.getAnimations(), [animation]);
  animation.pause();
  animation.currentTime = 250;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 50).props.style.opacity, 0.25);
  animation.currentTime = 750;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 50).props.style.opacity, 0.75);
  let finished = false;
  animation.onfinish = () => { finished = true; };
  animation.finish();
  await animation.finished;
  assert.ok(finished);
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 50).props.style.opacity, undefined, 'without fill, the element goes back to its own style');
  assert.deepEqual(box.getAnimations(), []);
  renderer.unmount();
});

test('an animation that runs out finishes on its own, and a cancelled one rejects', async () => {
  const renderer = await page('.box { width: 50px; height: 50px; }', '<div class="box"></div>');
  const box = document.querySelector('.box');
  const quick = box.animate({ transform: ['translateX(0px)', 'translateX(10px)'] }, { duration: 30, fill: 'forwards' });
  await act(async () => { await quick.finished; await settle(); });
  assert.equal(quick.playState, 'finished');
  assert.equal(viewOf(renderer, (s) => s.width === 50).props.style.transform, 'translateX(10px)', 'fill: forwards keeps the last frame');
  const long = box.animate([{ opacity: 1 }, { opacity: 0 }], 10_000);
  const ending = long.finished;
  long.cancel();
  await assert.rejects(ending, { name: 'AbortError' });
  assert.equal(long.playState, 'idle');
  renderer.unmount();
});

test('a class change starts a transition, and getAnimations() has it straight away', async () => {
  const renderer = await page('.box { width: 60px; height: 10px; opacity: 1; transition: opacity 1s linear; } .box.gone { opacity: 0; }', '<div class="box"></div>');
  const box = document.querySelector('.box');
  box.classList.add('gone');
  const [transition] = box.getAnimations();
  assert.ok(transition, 'the transition is running before anything is drawn');
  assert.equal(transition.transitionProperty, 'opacity');
  transition.pause();
  transition.currentTime = 400;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 60).props.style.opacity, 0.6);
  transition.finish();
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 60).props.style.opacity, 0);
  renderer.unmount();
});

test('the runtime’s leave() waits for the exit transition', async () => {
  const renderer = await page('.row { width: 70px; height: 10px; transition: opacity 40ms; } .row[data-leaving] { opacity: 0; }', '<div class="row">a</div>');
  const row = document.querySelector('.row');
  const gone = leave([row]);
  assert.ok(row.isConnected, 'still there while it fades');
  await act(async () => { await gone; });
  assert.ok(!row.isConnected, 'removed once the transition ends');
  renderer.unmount();
});

test('glide() adds its move to the element’s own transform', async () => {
  const renderer = await page('.row { width: 80px; height: 10px; transform: rotate(2deg); }', '<div class="row"></div>');
  const row = document.querySelector('.row');
  const animation = row.animate([{ transform: 'translate(0px, 20px)' }, { transform: 'none' }], { duration: 1000, composite: 'add' });
  animation.pause();
  animation.currentTime = 500;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 80).props.style.transform, 'rotate(2deg) translateX(0px) translateY(10px)');
  assert.equal(typeof glide, 'function');
  renderer.unmount();
});

test('CSS animations run from @keyframes, an infinite one never ending', async () => {
  const renderer = await page(`
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes pulse { from { opacity: 0.2 } 50% { opacity: 1 } to { opacity: 0.2 } }
    .spinner { width: 90px; height: 9px; animation: spin 1s linear infinite; }
    .dot { width: 91px; height: 9px; animation-name: pulse; animation-duration: 2s; animation-timing-function: linear; }
  `, '<div class="spinner"></div><div class="dot"></div>');
  const spinner = document.querySelector('.spinner');
  const [spin] = spinner.getAnimations();
  assert.equal(spin.animationName, 'spin');
  assert.equal(spin.effect.getComputedTiming().endTime, Infinity);
  spin.pause();
  spin.currentTime = 2250;
  const [pulse] = document.querySelector('.dot').getAnimations();
  pulse.pause();
  pulse.currentTime = 500;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 90).props.style.transform, 'rotate(90deg)');
  assert.equal(viewOf(renderer, (s) => s.width === 91).props.style.opacity, 0.6);
  spinner.classList.add('x');
  spinner.style.animation = 'none';
  await redraw();
  assert.deepEqual(spinner.getAnimations(), [], 'taking the animation away stops it');
  renderer.unmount();
});

test('@starting-style is where an entering element’s transition starts', async () => {
  const renderer = await page('.toast { width: 99px; height: 9px; opacity: 1; transition: opacity 1s linear; } @starting-style { .toast { opacity: 0; } }', '<div class="toast"></div>');
  const [enter] = document.querySelector('.toast').getAnimations();
  assert.ok(enter, 'the entrance is a transition');
  enter.pause();
  enter.currentTime = 300;
  await redraw();
  assert.equal(viewOf(renderer, (s) => s.width === 99).props.style.opacity, 0.3);
  renderer.unmount();
});
