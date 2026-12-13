// Motion: what `element.animate()`, CSS transitions and CSS animations show on a phone.
//
// The DOM's Animation (dom/nodes.js) keeps time; this samples its keyframes. An element's running
// animations are laid over its computed style when it's drawn (`animatedStyle`), so a frame
// redraws the element and nothing else — its children too only when an inherited property
// (a color) is moving. Transitions and CSS animations are started when an element's style is
// worked out again (`styleOf`), by comparing it with the last one.

import { expand, INHERITED } from './shorthands.js';
import { substituteVars, parseColor, formatColor, splitValue, length } from './values.js';
import { setMotion, quietly } from '../dom/nodes.js';

// ---- time and easing ------------------------------------------------------------------------------

/** A CSS time (`250ms`, `0.3s`) in milliseconds, or null. */
export function time(text) {
  const match = /^\s*(-?[\d.]+)(ms|s)\s*$/.exec(text ?? '');
  return match ? Number(match[1]) * (match[2] === 's' ? 1000 : 1) : null;
}

function bezier(x1, y1, x2, y2) {
  const at = (a, b, t) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t ** 2 + t ** 3;
  return (x) => {
    if (x <= 0 || x >= 1) return x <= 0 ? 0 : 1;
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let i = 0; i < 30; i++) {
      const value = at(x1, x2, t);
      if (Math.abs(value - x) < 1e-5) break;
      if (value < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return at(y1, y2, t);
  };
}

const EASINGS = {
  linear: (x) => x,
  ease: bezier(0.25, 0.1, 0.25, 1),
  'ease-in': bezier(0.42, 0, 1, 1),
  'ease-out': bezier(0, 0, 0.58, 1),
  'ease-in-out': bezier(0.42, 0, 0.58, 1),
  'step-start': (x) => (x > 0 ? 1 : 0),
  'step-end': (x) => (x >= 1 ? 1 : 0),
};

/** An easing function for a CSS timing function (`ease-out`, `cubic-bezier(…)`, `steps(4)`). */
export function easing(text) {
  const name = (text ?? 'linear').trim();
  if (EASINGS[name]) return EASINGS[name];
  let m = /^cubic-bezier\(\s*([^,]+),([^,]+),([^,]+),([^)]+)\)$/.exec(name);
  if (m) return bezier(...m.slice(1).map(Number));
  m = /^steps\(\s*(\d+)\s*(?:,\s*([\w-]+))?\s*\)$/.exec(name);
  if (m) {
    const steps = Number(m[1]);
    const start = m[2] === 'start' || m[2] === 'jump-start';
    return (x) => Math.min(1, Math.floor(x * steps + (start ? 1 : 0)) / steps);
  }
  return EASINGS.linear;
}

// ---- interpolation --------------------------------------------------------------------------------

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g;
const mix = (a, b, t) => a + (b - a) * t;
const round = (n) => Math.round(n * 1000) / 1000;

function transformList(value) {
  if (!value || value === 'none') return [];
  return [...value.matchAll(/([\w]+)\(([^)]*)\)/g)].map((m) => ({ name: m[1], args: m[2].trim() }));
}

/** Two values of a property part of the way from one to the other (`t` from 0 to 1). */
export function interpolate(property, from, to, t, context = {}) {
  if (from === to) return to;
  if (t <= 0) return from;
  if (t >= 1 && property !== 'visibility') return to;
  // `display` (with allow-discrete): shown for the whole of the way, into or out of `none`.
  if (property === 'display') return from === 'none' || to === 'none' ? (t <= 0 ? from : t >= 1 ? to : (from === 'none' ? to : from)) : (t < 0.5 ? from : to);
  if (property === 'visibility') return from === 'visible' || to === 'visible' ? (t <= 0 ? from : t >= 1 ? to : 'visible') : (t < 0.5 ? from : to);
  if (property === 'transform' || property === 'translate' || property === 'scale' || property === 'rotate') {
    if (property === 'transform') {
      let a = transformList(from);
      let b = transformList(to);
      // `none` is each function at its identity, in the other's shape (`translate(0px, 0px)`).
      const identity = ({ name, args }) => ({ name, args: args.replace(NUMBER, name.startsWith('scale') ? '1' : '0') });
      if (!a.length) a = b.map(identity);
      if (!b.length) b = a.map(identity);
      if (a.length === b.length && a.every((f, i) => f.name === b[i].name)) {
        return a.map((f, i) => `${f.name}(${skeletonMix(f.args, b[i].args, t, context) ?? (t < 0.5 ? f.args : b[i].args)})`).join(' ');
      }
      return t < 0.5 ? from : to;
    }
  }
  const a = parseColor(from, context.color);
  const b = a && parseColor(to, context.color);
  if (a && b) return formatColor(a.map((channel, i) => (i < 3 ? Math.round(mix(channel, b[i], t)) : round(mix(channel, b[i], t)))));
  return skeletonMix(from, to, t, context) ?? (t < 0.5 ? from : to);
}

// Values with the same shape (`10px 20px`, `0 2px 4px rgb(…)`) mix number by number; single
// lengths in different units are compared in pixels.
function skeletonMix(from, to, t, context) {
  const shape = (text) => text.replace(NUMBER, '#');
  if (shape(from) === shape(to)) {
    const numbers = from.match(NUMBER) ?? [];
    let i = 0;
    return to.replace(NUMBER, (n) => String(round(mix(Number(numbers[i++]), Number(n), t))));
  }
  const pa = length(from, { fontSize: context.fontSize ?? 16, rootFontSize: 16 });
  const pb = length(to, { fontSize: context.fontSize ?? 16, rootFontSize: 16 });
  if (typeof pa === 'number' && typeof pb === 'number') return `${round(mix(pa, pb, t))}px`;
  return null;
}

// ---- keyframes ------------------------------------------------------------------------------------

const kebab = (name) => (name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));

/**
 * Keyframes as `element.animate()` takes them — a list of frames, or an object of lists — as
 * `[{ offset, easing, values: [[property, value]] }]`, offsets filled in.
 */
export function normalizeKeyframes(keyframes) {
  if (!keyframes) return [];
  let frames;
  if (Array.isArray(keyframes)) frames = keyframes.map((frame) => ({ ...frame }));
  else {
    const count = Math.max(0, ...Object.entries(keyframes).filter(([k]) => k !== 'offset' && k !== 'easing' && k !== 'composite').map(([, v]) => (Array.isArray(v) ? v.length : 1)));
    frames = Array.from({ length: count }, () => ({}));
    for (const [key, list] of Object.entries(keyframes)) {
      const values = Array.isArray(list) ? list : [list];
      values.forEach((value, i) => { frames[Math.round(i * (count - 1) / Math.max(1, values.length - 1))][key] = value; });
    }
  }
  const out = frames.map((frame) => ({
    offset: typeof frame.offset === 'number' ? frame.offset : null,
    easing: frame.easing ?? null,
    values: Object.entries(frame).filter(([key]) => !['offset', 'easing', 'composite'].includes(key)).map(([key, value]) => [kebab(key), String(value)]),
  }));
  // Frames without an offset are spread evenly between those with one (the first at 0, the last at 1).
  if (out.length === 1 && out[0].offset === null) out[0].offset = 1;
  if (out.length > 1) {
    if (out[0].offset === null) out[0].offset = 0;
    if (out[out.length - 1].offset === null) out[out.length - 1].offset = 1;
    for (let i = 1; i < out.length - 1; i++) {
      if (out[i].offset !== null) continue;
      let j = i;
      while (out[j].offset === null) j++;
      const start = out[i - 1].offset;
      for (let k = i; k < j; k++) out[k].offset = start + (out[j].offset - start) * (k - i + 1) / (j - i + 1);
    }
  }
  return out;
}

// The frames' properties as longhands (a `background` in a keyframe moves `background-color`).
function longhandFrames(animation) {
  if (animation._longhands) return animation._longhands;
  animation._longhands = animation._frames.map((frame) => ({
    ...frame,
    values: frame.values.flatMap(([name, value]) => (name.startsWith('--') ? [[name, value]] : expand(name, value))),
  }));
  return animation._longhands;
}

/** The properties an animation moves. */
export function animatedProperties(animation) {
  const names = new Set();
  for (const frame of longhandFrames(animation)) for (const [name] of frame.values) names.add(name);
  return names;
}

/** The values `animation` gives its target now, over `base` (the target's own values), or null. */
function sample(animation, base, context) {
  const progress = animation._progress();
  if (progress === null) return null;
  const frames = longhandFrames(animation);
  const out = new Map();
  for (const property of animatedProperties(animation)) {
    const own = base.get(property) ?? (property === 'transform' ? 'none' : property === 'opacity' ? '1' : '');
    // The frames with this property; a missing first or last frame is the element's own value.
    const stops = frames.filter((frame) => frame.values.some(([name]) => name === property)).map((frame) => ({
      offset: frame.offset, easing: frame.easing, value: frame.values.findLast?.(([name]) => name === property)?.[1] ?? frame.values.filter(([name]) => name === property).pop()[1],
    }));
    if (!stops.length) continue;
    if (stops[0].offset > 0) stops.unshift({ offset: 0, value: own, easing: null });
    if (stops[stops.length - 1].offset < 1) stops.push({ offset: 1, value: own, easing: null });
    let i = 0;
    while (i < stops.length - 2 && progress > stops[i + 1].offset) i++;
    const a = stops[i];
    const b = stops[i + 1] ?? a;
    const span = b.offset - a.offset;
    let local = span > 0 ? (progress - a.offset) / span : 1;
    if (a.easing) local = easing(a.easing)(Math.min(1, Math.max(0, local)));
    const resolve = (value) => substituteVars(value, context.custom) ?? value;
    let value = interpolate(property, resolve(a.value), resolve(b.value), local, context);
    // `composite: 'add'`: a transform on top of the element's own.
    if (animation._composite === 'add' && property === 'transform' && own && own !== 'none') value = value === 'none' ? own : `${own} ${value}`;
    out.set(property, value);
  }
  return out;
}

/**
 * `computed` with `element`'s running animations laid over it, or `computed` itself when nothing
 * is moving. `forChildren` is the style its children inherit from: the animated one only when an
 * inherited property moves.
 */
export function animatedStyle(computed, element) {
  const animations = element._animations;
  if (!animations?.length) return computed;
  const values = new Map(computed.values);
  let inherited = false;
  const context = { custom: computed.custom, color: computed.color, fontSize: computed.fontSize };
  for (const animation of animations) {
    const sampled = sample(animation, values, context);
    if (!sampled) continue;
    for (const [name, value] of sampled) {
      values.set(name, value);
      if (INHERITED.has(name)) inherited = true;
    }
  }
  const color = values.get('color') !== computed.values.get('color') ? parseColor(values.get('color'), computed.parent?.color) ?? computed.color : computed.color;
  const shown = { ...computed, values, color, styled: new Map(), inherited: undefined };
  shown.forChildren = inherited ? shown : computed;
  return shown;
}

// ---- transitions and CSS animations -----------------------------------------------------------------

function list(values, name, fallback) {
  const value = values.get(name);
  return value ? splitValue(value, ',').map((part) => part.trim()) : [fallback];
}

/** The transition for each property the element transitions: `property → { duration, delay, easing }`. */
export function transitionsOf(values) {
  const properties = list(values, 'transition-property', 'all');
  const durations = list(values, 'transition-duration', '0s');
  const delays = list(values, 'transition-delay', '0s');
  const easings = list(values, 'transition-timing-function', 'ease');
  const behaviors = list(values, 'transition-behavior', 'normal');
  // The `transition` shorthand, which the cascade keeps whole.
  const shorthand = values.get('transition');
  const out = new Map();
  if (shorthand && shorthand !== 'none' && !values.has('transition-duration')) {
    for (const part of splitValue(shorthand, ',')) {
      const tokens = splitValue(part.trim());
      const times = tokens.filter((token) => time(token) !== null).map(time);
      const timing = tokens.find((token) => EASINGS[token] || /^(cubic-bezier|steps)\(/.test(token));
      const property = tokens.find((token) => !EASINGS[token] && time(token) === null && !/^(cubic-bezier|steps)\(/.test(token) && token !== 'allow-discrete' && token !== 'normal') ?? 'all';
      if ((times[0] ?? 0) > 0) out.set(property, { duration: times[0], delay: times[1] ?? 0, easing: timing ?? 'ease', discrete: tokens.includes('allow-discrete') });
    }
    return out;
  }
  properties.forEach((property, i) => {
    const duration = time(durations[i % durations.length]) ?? 0;
    if (duration > 0 && property !== 'none') out.set(property, { duration, delay: time(delays[i % delays.length]) ?? 0, easing: easings[i % easings.length], discrete: behaviors[i % behaviors.length] === 'allow-discrete' });
  });
  return out;
}

function transitionFor(transitions, property) {
  if (transitions.has(property)) return transitions.get(property);
  // A shorthand names its longhands: `transition: background 200ms` moves background-color.
  for (const [name, value] of transitions) {
    if (name === 'all' || property.startsWith(`${name}-`)) return value;
  }
  return null;
}

const DISCRETE = new Set(['display', 'content', 'transition', 'transition-property', 'transition-duration', 'transition-delay', 'transition-timing-function', 'animation', 'animation-name', 'container-type', 'container-name']);

/**
 * Starts the transitions a style change calls for: each transitioned property whose value
 * changed moves from what was shown to the new value. `before` is null when the element is styled
 * for the first time, and then its `@starting-style` values (if any) are where it starts.
 */
export function startTransitions(engine, element, before, after, parent) {
  const transitions = transitionsOf(after.values);
  if (!transitions.size) return;
  // An element coming out of `display: none` has no style to start from but its @starting-style.
  if (!before || before.values.get('display') === 'none') {
    if (!engine.hasStartingStyle?.()) return;
    const starting = engine.compute(element, parent, { starting: true });
    if (!starting) return;
    before = before ? { ...starting, values: new Map([...starting.values].filter(([name]) => name !== 'display').concat([['display', 'none']])) } : starting;
  }
  // Going to `display: none` ends at once, unless display itself is transitioned (allow-discrete):
  // then it stays shown while the rest moves.
  const discreteDisplay = transitionFor(transitions, 'display')?.discrete;
  if (after.values.get('display') === 'none' && !discreteDisplay) return;
  const shownBefore = animatedStyle(before, element);
  const names = new Set([...before.values.keys(), ...after.values.keys()]);
  for (const property of names) {
    if ((DISCRETE.has(property) && !(property === 'display' && discreteDisplay)) || property.startsWith('--')) continue;
    const from = shownBefore.values.get(property) ?? (property === 'opacity' ? '1' : property === 'transform' ? 'none' : undefined);
    const to = after.values.get(property) ?? (property === 'opacity' ? '1' : property === 'transform' ? 'none' : undefined);
    if (from === undefined || to === undefined || from === to) continue;
    const transition = transitionFor(transitions, property);
    if (!transition) continue;
    // (A discrete property moves only when allowed to: display, here.)
    if (property === 'display' && !transition.discrete) continue;
    // A transition already running on this property is replaced, from where it had got to.
    for (const running of [...(element._animations ?? [])]) {
      if (running._transitionProperty === property) running.cancel();
    }
    const animation = element.animate([{ [property]: from }, { [property]: to }], {
      duration: transition.duration, delay: transition.delay, easing: transition.easing, fill: 'backwards',
    });
    animation._transitionProperty = property;
    animation.transitionProperty = property;
  }
}

/** Starts and stops the element's CSS animations (`animation-name`) as its style changes. */
export function updateAnimations(engine, element, after) {
  const values = after.values;
  let names = list(values, 'animation-name', 'none');
  let shorthandParts = null;
  if (!values.has('animation-name') && values.get('animation') && values.get('animation') !== 'none') {
    shorthandParts = splitValue(values.get('animation'), ',').map((part) => splitValue(part.trim()));
    names = shorthandParts.map((tokens) => tokens.find((token) => engine.keyframes(token, element)) ?? 'none');
  }
  const wanted = names.filter((name) => name !== 'none');
  const current = (element._animations ?? []).filter((animation) => animation.animationName);
  for (const animation of current) if (!wanted.includes(animation.animationName)) animation.cancel();
  wanted.forEach((name) => {
    if (current.some((animation) => animation.animationName === name)) return;
    const frames = engine.keyframes(name, element);
    if (!frames) return;
    const i = names.indexOf(name);
    let options;
    if (shorthandParts) {
      const tokens = shorthandParts[i];
      const times = tokens.filter((token) => time(token) !== null).map(time);
      const count = tokens.find((token) => token === 'infinite' || /^\d+(\.\d+)?$/.test(token));
      options = {
        duration: times[0] ?? 0, delay: times[1] ?? 0,
        easing: tokens.find((token) => EASINGS[token] || /^(cubic-bezier|steps)\(/.test(token)) ?? 'ease',
        iterations: count === 'infinite' ? Infinity : count ? Number(count) : 1,
        direction: tokens.find((token) => /^(reverse|alternate|alternate-reverse)$/.test(token)) ?? 'normal',
        fill: tokens.find((token) => /^(forwards|backwards|both)$/.test(token)) ?? 'none',
      };
    } else {
      const at = (property, fallback) => { const all = list(values, property, fallback); return all[i % all.length]; };
      const count = at('animation-iteration-count', '1');
      options = {
        duration: time(at('animation-duration', '0s')) ?? 0, delay: time(at('animation-delay', '0s')) ?? 0,
        easing: at('animation-timing-function', 'ease'), iterations: count === 'infinite' ? Infinity : Number(count) || 1,
        direction: at('animation-direction', 'normal'), fill: at('animation-fill-mode', 'none'),
      };
    }
    const keyframes = frames.map((frame) => {
      const out = { offset: frame.offset };
      for (const [property, value] of frame.declarations) {
        if (property === 'animation-timing-function') out.easing = value;
        else out[property] = value;
      }
      return out;
    });
    // Each keyframe's easing is the one for the stretch after it; the animation's own is per stretch too.
    const easingOf = options.easing;
    for (const frame of keyframes) frame.easing ??= easingOf;
    const animation = element.animate(keyframes, { ...options, easing: 'linear' });
    animation.animationName = name;
  });
}

/**
 * The computed style of `element` (cached until its style or the page changes), starting the
 * transitions and CSS animations a change calls for.
 */
export function styleOf(engine, element, parent) {
  const cache = element._computed;
  const version = element._styleVersion ?? 0;
  if (cache && cache.parent === parent && cache.version === version && cache.epoch === engine.epoch) return cache.value;
  const value = engine.compute(element, parent);
  element._computed = { parent, version, epoch: engine.epoch, value };
  if (element.nodeType === 1 && !engine.still) {
    quietly(() => {
      startTransitions(engine, element, cache?.value ?? null, value, parent);
      if (value.values.has('animation-name') || value.values.has('animation') || element._animations?.some((animation) => animation.animationName)) updateAnimations(engine, element, value);
    });
  }
  return value;
}

/**
 * Brings the styles of `root` and what's under it up to date, now (what `getAnimations()` does
 * first, so the transitions a class change starts are there to wait for). Only elements already
 * drawn are styled.
 */
export function flushStyles(engine, root) {
  const renewed = new Map();
  const visit = (node) => {
    if (node.nodeType !== 1) return;
    const cache = node._computed;
    if (cache) {
      const parent = renewed.get(cache.parent) ?? cache.parent;
      const value = styleOf(engine, node, parent);
      if (value !== cache.value) renewed.set(cache.value, value);
    }
    for (const child of node.childNodes) visit(child);
    if (node._shadowRoot) for (const child of node._shadowRoot.childNodes) visit(child);
  };
  visit(root);
}

/** `animation.commitStyles()`: what it shows now, written into its target's style attribute. */
function commit(animation) {
  const target = animation._target;
  const computed = target?._computed?.value;
  if (!computed) return;
  const values = new Map(computed.values);
  // Below it, the animations started before it: what it adds to (composite add) is what they show.
  for (const other of target._animations ?? []) {
    if (other === animation) break;
    for (const [name, value] of sample(other, values, { custom: computed.custom, color: computed.color, fontSize: computed.fontSize }) ?? []) values.set(name, value);
  }
  const sampled = sample(animation, values, { custom: computed.custom, color: computed.color, fontSize: computed.fontSize });
  if (!sampled) return;
  for (const [name, value] of sampled) target.style.setProperty(name, value);
}

setMotion({ normalize: normalizeKeyframes, easing, commit });
