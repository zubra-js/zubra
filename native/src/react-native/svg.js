// SVG, drawn with react-native-svg (which Expo Go includes): an inline <svg> and its shapes become
// the library's components, with paint resolved as a browser does — author CSS over presentation
// attributes over what the parent paints with, and `currentColor` as the element's color. Without
// react-native-svg an <svg> keeps its size and draws nothing.
//
// It also draws a CSS mask image (`mask: url(icon.svg)` over a background color), the way icon
// sets paint tab bars: the image's shapes filled with that color.

import React from 'react';
import { View } from 'react-native';
import { formatColor, parseColor, length } from '../style/values.js';
import { parseInto } from '../dom/parse.js';

const h = React.createElement;

let library = null;
try {
  // An optional dependency: Metro bundles it when the app has it; elsewhere this fails quietly.
  library = require('react-native-svg');
} catch {
  library = null;
}

/** Use this react-native-svg (tests, or an app that loads it its own way). */
export function useSvgLibrary(module) {
  library = module;
}

export const hasSvg = () => !!library;

const SHAPES = {
  path: 'Path', circle: 'Circle', rect: 'Rect', line: 'Line', polyline: 'Polyline', polygon: 'Polygon',
  ellipse: 'Ellipse', g: 'G', text: 'Text', tspan: 'TSpan', defs: 'Defs', use: 'Use', symbol: 'Symbol',
  lineargradient: 'LinearGradient', radialgradient: 'RadialGradient', stop: 'Stop', clippath: 'ClipPath', mask: 'Mask',
};

// Geometry attributes, passed as they are (camel-cased where the library wants it).
const GEOMETRY = ['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points', 'transform',
  'id', 'href', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'fx', 'fy', 'clip-path', 'mask', 'viewBox', 'text-anchor', 'font-size', 'font-weight'];
// Paint properties: CSS or attribute, inherited down the tree.
const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
  'fill-rule', 'clip-rule', 'fill-opacity', 'stroke-opacity', 'opacity', 'vector-effect'];
const NOT_INHERITED = new Set(['opacity']);

const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * One SVG element's paint: author CSS first (a rule naming the property), then its presentation
 * attribute, then the parent's.
 */
function paintOf(element, computed, parentPaint, tint) {
  const paint = {};
  for (const name of PAINT) {
    let value;
    if (computed?.own?.has(name)) value = computed.values.get(name);
    else if (element.hasAttribute(name)) value = element.getAttribute(name);
    else if (!NOT_INHERITED.has(name) && parentPaint && parentPaint[name] !== undefined) value = parentPaint[name];
    if (value === undefined) continue;
    paint[name] = value;
  }
  const style = element.getAttribute('style');
  if (style) for (const part of style.split(';')) {
    const at = part.indexOf(':');
    const name = part.slice(0, at).trim();
    if (PAINT.includes(name)) paint[name] = part.slice(at + 1).trim();
  }
  const color = computed?.color ?? [0, 0, 0, 1];
  const resolve = (value) => {
    if (value === undefined || value === 'none' || value === 'transparent') return value === undefined ? undefined : 'none';
    if (/^url\(/.test(value)) return value;
    if (tint) return tint;
    const c = parseColor(value, color);
    return c ? formatColor(c) : undefined;
  };
  return { ...paint, _fill: resolve(paint.fill), _stroke: resolve(paint.stroke) };
}

function propsOf(element, paint) {
  const props = {};
  for (const name of GEOMETRY) {
    const value = element.getAttribute(name);
    if (value === null) continue;
    if (name === 'href') { props.href = value; continue; }
    props[name === 'viewBox' ? 'viewBox' : camel(name)] = value;
  }
  if (!props.href) {
    const xlink = element.getAttribute('xlink:href');
    if (xlink) props.href = xlink;
  }
  // Fill defaults to black, stroke to none: the library's defaults are the same.
  if (paint._fill !== undefined) props.fill = paint._fill;
  if (paint._stroke !== undefined) props.stroke = paint._stroke;
  for (const name of PAINT) {
    if (name === 'fill' || name === 'stroke' || paint[name] === undefined) continue;
    props[camel(name)] = paint[name];
  }
  return props;
}

/** The React elements for an SVG subtree (the children of an <svg> or a shape). */
function children(element, engine, computed, paint, tint, computedOf) {
  const out = [];
  let index = 0;
  for (const child of element.childNodes) {
    if (child.nodeType === 3 && (element.localName === 'text' || element.localName === 'tspan')) {
      if (child.data.trim()) out.push(child.data);
      continue;
    }
    if (child.nodeType !== 1) continue;
    const Component = library[SHAPES[child.localName.toLowerCase()]];
    if (!Component) continue;
    const childComputed = computedOf ? computedOf(engine, child, computed) : engine.compute(child, computed);
    if (childComputed.values.get('display') === 'none' || child.hasAttribute('hidden')) continue;
    const childPaint = paintOf(child, childComputed, paint, tint);
    out.push(h(Component, { key: index++, ...propsOf(child, childPaint) }, ...children(child, engine, childComputed, childPaint, tint, computedOf)));
  }
  return out;
}

/**
 * An <svg> element as a react-native-svg <Svg>, sized by its CSS, then its attributes, then its
 * viewBox. `style` is its view style; `tint` paints every shape one color (a mask image).
 */
export function renderSvg(element, { engine, computed, style = {}, tint, computedOf, a11y = {} }) {
  const viewBox = element.getAttribute('viewBox') ?? element.getAttribute('viewbox');
  const box = viewBox?.trim().split(/[\s,]+/).map(Number);
  const attribute = (name) => {
    const value = element.getAttribute(name);
    if (value === null) return undefined;
    const px = length(/^[\d.]+$/.test(value) ? `${value}px` : value, { fontSize: computed?.fontSize ?? 16, rootFontSize: 16 });
    return typeof px === 'number' ? px : undefined;
  };
  let width = typeof style.width === 'number' ? style.width : attribute('width');
  let height = typeof style.height === 'number' ? style.height : attribute('height');
  if (box?.length === 4 && box[2] > 0 && box[3] > 0) {
    if (width === undefined && height !== undefined) width = (height * box[2]) / box[3];
    if (height === undefined && width !== undefined) height = (width * box[3]) / box[2];
  }
  width ??= box?.[2] ?? 24;
  height ??= box?.[3] ?? 24;
  const sized = { ...style, width, height };
  // react-native-svg reads a transform's text as SVG's, which has no `scaleX()` or `translateX()`.
  if (typeof sized.transform === 'string') sized.transform = [...sized.transform.matchAll(/([a-zA-Z]+)\(\s*([^)]+?)\s*\)/g)].map(([, name, value]) => ({ [name]: /^-?[\d.]+(px)?$/.test(value) ? parseFloat(value) : value }));
  if (!library) return h(View, { style: sized, ...a11y });
  // (A mask's shapes are filled, black, unless they say otherwise: that's the part that shows.)
  const paint = paintOf(element, computed, tint ? { fill: 'black' } : null, tint);
  return h(library.Svg ?? library.default, {
    ...a11y,
    width, height,
    viewBox: viewBox ?? `0 0 ${width} ${height}`,
    style: sized,
    color: computed ? formatColor(computed.color) : undefined,
    ...propsOf({ getAttribute: () => null }, paint),
  }, ...children(element, engine, computed, paint, tint, computedOf));
}

// ---- mask images ------------------------------------------------------------------------------

const images = new Map(); // url → parsed <svg> element, or a promise of it, or null

/**
 * The SVG at `url`, parsed into the native DOM (inert): what a `mask` or `background-image`
 * names. Calls `ready()` once it has arrived, to draw again.
 */
export function svgImage(url, document, ready) {
  const found = images.get(url);
  // (Pending is any thenable: a fetch polyfill's promise needn't be this realm's Promise.)
  const pending = typeof found?.then === 'function';
  if (found && !pending) return found;
  if (found === null) return null;
  if (/^data:/.test(url)) {
    images.set(url, parseSvg(decodeDataURL(url), document));
    return images.get(url);
  }
  if (!found) {
    const loading = Promise.resolve(globalThis.fetch(url, { headers: { Accept: 'image/svg+xml' } })
      .then((r) => (r.ok ? r.text() : ''))
      .then((text) => {
        const svg = parseSvg(text, document);
        images.set(url, svg);
        return svg;
      }, () => { images.set(url, null); return null; }));
    images.set(url, loading);
    loading.then(() => ready?.());
  } else found.then(() => ready?.());
  return null;
}

function parseSvg(text, document) {
  const inert = document._inertDocument();
  const holder = inert.createDocumentFragment();
  parseInto(holder, text.replace(/<\?xml[^>]*\?>/, ''), inert);
  return holder.childNodes.find((n) => n.nodeType === 1 && n.localName === 'svg') ?? null;
}

function decodeDataURL(url) {
  const comma = url.indexOf(',');
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  if (/;base64$/i.test(meta)) return globalThis.atob(body);
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}
