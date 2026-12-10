// The renderer: the native DOM drawn with React Native's views. Each DOM node is one React
// component that watches its node, so when a signal rewrites a text or flips a class, only that
// node's component renders again — the page around it doesn't.
//
// Layout follows the computed CSS: blocks stack, flex containers lay out in a row or column,
// grids are split into rows of their columns, and runs of inline content (text, <strong>, <a>,
// …) become one <Text>, so it wraps as a paragraph does. Form controls become TextInput,
// Pressable and friends, wired back to the DOM's events: a tap is element.click(), typing sets
// .value and fires `input`, so components' own listeners and forms work unchanged.

import React from 'react';
import { View, Text, TextInput, Pressable, Image, ScrollView, Modal, StyleSheet, Animated } from 'react-native';
import { watch, watchAttributes, touch, setFocus } from '../dom/nodes.js';
import { InputEvent, Event, KeyboardEvent } from '../dom/events.js';
import { viewStyle, textStyle, textLayout, gridColumns, displayOf } from '../style/native.js';
import { renderSvg, svgImage } from './svg.js';
import { styleOf, animatedStyle } from '../style/motion.js';
import { length } from '../style/values.js';
import { PickerInput, isPickerType } from './pickers.js';

const h = React.createElement;
const RenderContext = React.createContext(null);

// ---- keys and computed styles ---------------------------------------------------------------------

let nextKey = 1;
const keys = new WeakMap();
const keyOf = (node) => {
  let key = keys.get(node);
  if (key === undefined) keys.set(node, (key = nextKey++));
  return key;
};

/** A node's computed style, recomputed only when it, its parent's style or the sheets change. */
function computedOf(engine, element, parent) {
  return styleOf(engine, element, parent);
}

/**
 * Follow attribute and state changes: the element, everything under it and its later siblings
 * (selectors like `.open .x` and `.a + .b`) are styled again, and its parent lays it out again.
 */
/** Style `node` and everything under it again. */
function restyle(node) {
  if (node.nodeType !== 1) return;
  node._styleVersion = (node._styleVersion ?? 0) + 1;
  touch(node);
  for (const child of node.childNodes) restyle(child);
  if (node._shadowRoot) for (const child of node._shadowRoot.childNodes) restyle(child);
}

export function trackStyles(engine, document) {
  return watchAttributes(document, (element) => {
    const mark = restyle;
    mark(element);
    for (let next = element.nextSibling; next; next = next.nextSibling) mark(next);
    const parent = element.parentNode;
    if (parent && parent.nodeType === 1) touch(parent);
    else if (parent?.host) touch(parent.host);
  });
}

function useNode(node) {
  const version = () => node._version ?? 0;
  // The same snapshot when rendered to a string (react-native-web's previews).
  return React.useSyncExternalStore(React.useCallback((onChange) => watch(node, onChange), [node]), version, version);
}

// ---- classifying children -------------------------------------------------------------------------

const INTERACTIVE = new Set(['button', 'input', 'select', 'textarea', 'img', 'svg', 'video', 'iframe', 'canvas', 'hr', 'progress', 'meter', 'dialog', 'details', 'table']);

/** The nodes an element shows: its shadow root's, with <slot>s filled from the host. */
function shownChildren(element) {
  if (element._shadowRoot) return element._shadowRoot.childNodes;
  if (element.localName === 'template') return [];
  // A closed <details> shows its summary alone, whatever its content's display says.
  if (element.localName === 'details' && !element.hasAttribute('open')) {
    const summary = element.childNodes.find((n) => n.localName === 'summary');
    return summary ? [summary] : [];
  }
  return element.childNodes;
}

function slotted(slot) {
  const root = slot.getRootNode();
  const host = root.host;
  if (!host) return slot.childNodes;
  const name = slot.getAttribute('name') ?? '';
  const assigned = host.childNodes.filter((n) => (n.nodeType === 1 ? (n.getAttribute('slot') ?? '') === name : n.nodeType === 3 && name === ''));
  return assigned.some((n) => n.nodeType === 1 || n.data.trim()) ? assigned : slot.childNodes;
}

// ---- ::before and ::after --------------------------------------------------------------------

const QUOTES = { 'open-quote': '\u201c', 'close-quote': '\u201d', 'no-open-quote': '', 'no-close-quote': '' };

/** The text a `content` value generates, or null when it generates no box (none, normal). */
export function contentText(value, element) {
  if (value == null || value === 'none' || value === 'normal') return null;
  // Alternative text (`content: "x" / "alt"`) is for screen readers.
  const main = value.replace(/\s\/\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|attr\([^)]*\))\s*$/, '');
  let out = '';
  const token = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|attr\(\s*([\w-]+)[^)]*\)|(open-quote|close-quote|no-open-quote|no-close-quote)|counters?\([^)]*\)|url\([^)]*\)/g;
  let found = false;
  for (const m of main.matchAll(token)) {
    found = true;
    if (m[1] !== undefined || m[2] !== undefined) out += unescapeCss(m[1] ?? m[2]);
    else if (m[3]) out += element.getAttribute(m[3]) ?? '';
    else if (m[4]) out += QUOTES[m[4]];
  }
  return found ? out : null;
}

function unescapeCss(text) {
  return text.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([^\n])/g, (_, hex, char) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : char));
}

/** An element's ::before or ::after: `{ which, computed, text }`, or null when it has none. */
function pseudoOf(engine, element, computed, which) {
  const cache = (element._pseudo ??= {});
  const hit = cache[which];
  if (hit && hit.parent === computed && hit.epoch === engine.epoch && hit.version === (element._styleVersion ?? 0)) return hit.value;
  const pc = engine.compute(element, computed, { pseudo: which });
  const text = pc && contentText(pc.values.get('content'), element);
  const value = text === null || displayOf(pc) === 'none' ? null : { which, computed: pc, text, element };
  cache[which] = { parent: computed, epoch: engine.epoch, version: element._styleVersion ?? 0, value };
  return value;
}

/** Whether a generated box is only text in the line (no size, image, or position of its own). */
function isTextualPseudo(engine, pseudo) {
  const pc = pseudo.computed;
  if (displayOf(pc) !== 'inline') return false;
  const mask = pc.values.get('mask-image');
  const image = pc.values.get('background-image');
  if ((mask && mask !== 'none') || (image && /url\(/.test(image))) return false;
  const style = viewStyle(pc, engine);
  return style.position !== 'absolute' && style.width === undefined && style.height === undefined && pseudo.text !== '';
}

/**
 * Whether an element is inline text: an inline element with no box of its own whose content is
 * text and more inline text. Those become nested <Text>; everything else is a view.
 */
function isTextual(engine, element, computed) {
  if (element._textual && element._textual.computed === computed && element._textual.version === element._version) return element._textual.value;
  let value = false;
  const display = displayOf(computed);
  if (display === 'inline' && !INTERACTIVE.has(element.localName) && !element._shadowRoot && !element.localName.includes('-')) {
    // An inline element flows with the text around it whatever its padding or border (on the
    // web those don't break the line): it stays text unless it's taken out of the flow, sized,
    // or visually hidden.
    const style = viewStyle(computed, engine);
    if (style.position !== 'absolute' && style.width === undefined && style.height === undefined && style.opacity !== 0) {
      value = element.childNodes.every((child) => {
        if (child.nodeType === 3 || child.nodeType === 8 || child.nodeType === 7) return true;
        if (child.nodeType !== 1) return true;
        if (child.localName === 'br') return true;
        const c = computedOf(engine, child, computed);
        if (displayOf(c) === 'none') return true;
        return isTextual(engine, child, c);
      });
    }
  }
  element._textual = { computed, version: element._version, value };
  return value;
}

/**
 * An element's content as layout items: `{ kind: 'run', nodes }` for inline text (text nodes and
 * textual elements), `{ kind: 'element', node, computed, inline }` for the rest.
 */
function itemsOf(engine, element, computed) {
  const items = [];
  // In a flex or grid container every child element is an item of its own (blockified), and only
  // runs of text between them are anonymous items: no line of inline content crosses elements.
  const ownDisplay = displayOf(computed);
  const blockify = ownDisplay === 'flex' || ownDisplay === 'inline-flex' || ownDisplay === 'grid' || ownDisplay === 'inline-grid';
  const pushText = (node) => {
    const last = items[items.length - 1];
    if (last?.kind === 'run') last.nodes.push(node);
    else items.push({ kind: 'run', nodes: [node] });
  };
  const visit = (nodes, parentComputed) => {
    for (const node of nodes) {
      if (node.nodeType === 3) { pushText({ node, computed: parentComputed }); continue; }
      if (node.nodeType !== 1) continue;
      if (node.localName === 'slot' && node.getRootNode().host) { visit(slotted(node), parentComputed); continue; }
      const c = computedOf(engine, node, parentComputed);
      const display = displayOf(c);
      if (display === 'none') continue;
      if (display === 'contents') { visit(shownChildren(node), c); continue; }
      if (node.localName === 'br') { if (!blockify) pushText({ node, computed: c, br: true }); continue; }
      if (!blockify && isTextual(engine, node, c)) { pushText({ node, computed: c }); continue; }
      if (blockify) { items.push({ kind: 'element', node, computed: c, inline: false }); continue; }
      const inline = display.startsWith('inline') && display !== 'inline-flex' ? true : display.startsWith('inline');
      items.push({ kind: 'element', node, computed: c, inline: inline && !(display === 'inline' && hasBlockChild(engine, node, c)) });
    }
  };
  const generated = (which) => {
    const pseudo = pseudoOf(engine, element, computed, which);
    if (!pseudo) return;
    if (!blockify && isTextualPseudo(engine, pseudo)) pushText({ node: element, computed: pseudo.computed, pseudo });
    else items.push({ kind: 'pseudo', pseudo, computed: pseudo.computed, inline: !blockify && displayOf(pseudo.computed).startsWith('inline') });
  };
  generated('before');
  visit(shownChildren(element), computed);
  generated('after');
  return items;
}

function hasBlockChild(engine, element, computed) {
  return shownChildren(element).some((child) => {
    if (child.nodeType !== 1) return false;
    const d = displayOf(computedOf(engine, child, computed));
    return d === 'block' || d === 'flex' || d === 'grid' || d === 'list-item' || d === 'table';
  });
}

// ---- text runs ------------------------------------------------------------------------------------

const keepsWhitespace = (computed) => /^(pre|pre-wrap|break-spaces|pre-line)$/.test(computed.values.get('white-space') ?? '');

function collapse(text, computed) {
  if (keepsWhitespace(computed)) return computed.values.get('white-space') === 'pre-line' ? text.replace(/[ \t]+/g, ' ') : text;
  return text.replace(/[\t\n\r\f ]+/g, ' ');
}

/** A run's pieces, with whitespace collapsed across them and trimmed at the ends. */
function runPieces(run) {
  const pieces = [];
  let trailingSpace = true; // trims the run's leading whitespace
  const add = (entry) => {
    if (entry.br) { pieces.push({ br: true }); trailingSpace = true; return; }
    if (entry.pseudo) {
      pieces.push({ pseudo: entry.pseudo });
      trailingSpace = /\s$/.test(entry.pseudo.text);
      return;
    }
    if (entry.node.nodeType === 3) {
      let text = collapse(entry.node.data, entry.computed);
      if (!keepsWhitespace(entry.computed)) {
        if (trailingSpace) text = text.replace(/^ /, '');
        if (text) trailingSpace = text.endsWith(' ');
      }
      if (text) pieces.push({ text, node: entry.node });
      return;
    }
    pieces.push({ element: entry.node, computed: entry.computed });
    // An inline element's own text continues the line: its whitespace is collapsed in its render.
    const inner = entry.node.textContent;
    if (inner) trailingSpace = /\s$/.test(inner);
  };
  for (const entry of run.nodes) add(entry);
  // Trim the end.
  for (let i = pieces.length - 1; i >= 0; i--) {
    const piece = pieces[i];
    if (piece.text !== undefined && !keepsWhitespace(run.nodes[0].computed)) {
      piece.text = piece.text.replace(/ $/, '');
      if (!piece.text) { pieces.splice(i, 1); continue; }
    }
    break;
  }
  return pieces;
}

function isBlankRun(run) {
  return run.nodes.every((entry) => !entry.pseudo && entry.node.nodeType === 3 && !entry.br && !keepsWhitespace(entry.computed) && !entry.node.data.trim());
}

/** An inline element inside a run: a nested <Text> with its own style. */
const InlineText = React.memo(function InlineText({ node, parentComputed }) {
  const { engine } = React.useContext(RenderContext);
  useNode(node);
  node._renders = (node._renders ?? 0) + 1;
  const computed = computedOf(engine, node, parentComputed);
  const pieces = [];
  let leading = true;
  const before = pseudoOf(engine, node, computed, 'before');
  if (before?.text) pieces.push(h(Text, { key: 'before', style: textStyle(before.computed, engine) }, before.text));
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      let text = collapse(child.data, computed);
      if (leading && !keepsWhitespace(computed)) text = text.replace(/^ (?=\S)/, (m) => (pieces.length ? m : ' '));
      if (text) pieces.push(text);
      leading = false;
    } else if (child.nodeType === 1) {
      if (child.localName === 'br') { pieces.push('\n'); continue; }
      const c = computedOf(engine, child, computed);
      if (displayOf(c) === 'none') continue;
      pieces.push(h(InlineText, { key: keyOf(child), node: child, parentComputed: computed.forChildren ?? computed }));
    }
  }
  const after = pseudoOf(engine, node, computed, 'after');
  if (after?.text) pieces.push(h(Text, { key: 'after', style: textStyle(after.computed, engine) }, after.text));
  const pressable = node.localName === 'a' || node.localName === 'label' || node._listeners?.get('click')?.length;
  const background = viewStyle(computed, engine).backgroundColor;
  return h(Text, {
    style: background ? { ...textStyle(computed, engine), backgroundColor: background } : textStyle(computed, engine),
    onPress: pressable ? () => node.click() : undefined,
    accessibilityRole: node.localName === 'a' ? 'link' : undefined,
    accessibilityLabel: node.getAttribute('aria-label') ?? undefined,
    ...(textLayout(computed) ?? {}),
  }, ...pieces);
});

function renderRun(run, parentComputed, engine, key) {
  const pieces = runPieces(run);
  if (!pieces.length) return null;
  const children = pieces.map((piece, i) => {
    if (piece.br) return '\n';
    if (piece.text !== undefined) return piece.text;
    if (piece.pseudo) return h(Text, { key: `${piece.pseudo.which}-${i}`, style: textStyle(piece.pseudo.computed, engine) }, piece.pseudo.text);
    return h(InlineText, { key: keyOf(piece.element), node: piece.element, parentComputed });
  });
  return h(Text, { key, style: textStyle(parentComputed, engine), ...(textLayout(parentComputed) ?? {}) }, ...children);
}

// ---- elements ---------------------------------------------------------------------------------------

/** Draw `element`'s content: runs and child views, laid out by its display. */
function renderContent(element, computed, engine, viewStyleOfParent) {
  const items = itemsOf(engine, element, computed);
  const display = displayOf(computed);
  const isFlex = display === 'flex' || display === 'inline-flex';
  const isGrid = display === 'grid' || display === 'inline-grid';
  const out = [];
  // Block flow: inline items sit on lines; a line with inline boxes (badges, inputs) wraps in a row.
  let line = [];
  const flushLine = () => {
    if (!line.length) return;
    const hasBoxes = line.some((item) => item.kind === 'element' || item.kind === 'pseudo');
    if (!hasBoxes) {
      for (const item of line) out.push(renderRun(item, computed, engine, `run-${keyOf(item.nodes[0].node)}`));
    } else {
      const parts = line.map((item) => (item.kind === 'run'
        ? (isBlankRun(item) ? null : renderRun(item, computed, engine, `run-${keyOf(item.nodes[0].node)}`))
        : item.kind === 'pseudo' ? h(PseudoView, { key: `${keyOf(item.pseudo.element)}-${item.pseudo.which}`, pseudo: item.pseudo, flexItem: false })
        : h(NodeView, { key: keyOf(item.node), node: item.node, parentComputed: computed.forChildren ?? computed })));
      const first = line[0];
      const lineKey = first.kind === 'run' ? keyOf(first.nodes[0].node) : first.kind === 'pseudo' ? `${keyOf(first.pseudo.element)}-${first.pseudo.which}` : keyOf(first.node);
      out.push(h(View, { key: `line-${lineKey}`, style: styles.line }, ...parts.filter(Boolean)));
    }
    line = [];
  };
  for (const item of items) {
    if (item.kind === 'run') {
      if (isBlankRun(item)) { if (!isFlex && !isGrid && line.length) line.push(item); continue; }
      if (isFlex || isGrid) { out.push(renderRun(item, computed, engine, `run-${keyOf(item.nodes[0].node)}`)); continue; }
      line.push(item);
      continue;
    }
    if (!isFlex && !isGrid && item.inline) { line.push(item); continue; }
    flushLine();
    if (item.kind === 'pseudo') { out.push(h(PseudoView, { key: `${keyOf(item.pseudo.element)}-${item.pseudo.which}`, pseudo: item.pseudo, flexItem: isFlex || isGrid })); continue; }
    out.push(h(NodeView, { key: keyOf(item.node), node: item.node, parentComputed: computed.forChildren ?? computed }));
  }
  flushLine();
  const rendered = out.filter(Boolean);
  if (isGrid) {
    const areas = gridAreas(computed);
    if (areas && areas[0].length > 1) return areaRows(rendered, items.filter((i) => i.kind !== 'run' || !isBlankRun(i)), areas, computed, engine);
    const columns = gridColumns(computed, engine);
    if (columns) return gridRows(rendered, items.filter((i) => i.kind !== 'run' || !isBlankRun(i)), columns, computed, engine);
  }
  return rendered;
}

/** `grid-template-areas` as rows of area names (`.` for an empty cell), or null. */
function gridAreas(computed) {
  const template = computed.values.get('grid-template-areas');
  if (!template || template === 'none') return null;
  const rows = [...template.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => (m[1] ?? m[2]).trim().split(/\s+/));
  return rows.length ? rows : null;
}

/** A grid laid out by its areas: each row of the template, its items in their areas' cells. */
function areaRows(rendered, items, areas, computed, engine) {
  const style = viewStyle(computed, engine);
  const tracks = gridColumns(computed, engine) ?? [];
  const byArea = new Map();
  const rest = [];
  rendered.forEach((child, index) => {
    const area = items[index]?.computed?.values.get('grid-area')?.trim();
    if (area && /^[\w-]+$/.test(area) && areas.some((row) => row.includes(area)) && !byArea.has(area)) byArea.set(area, child);
    else rest.push(child);
  });
  const placed = new Set();
  const rows = areas.map((row, r) => {
    const cells = [];
    for (let c = 0; c < row.length; c++) {
      const name = row[c];
      let span = 1;
      while (row[c + span] === name) span++;
      const track = tracks.slice(c, c + span);
      const fr = track.reduce((sum, t) => sum + (t.fr ?? 0), 0);
      const fixed = track.reduce((sum, t) => sum + (t.px ?? 0), 0);
      const size = fr ? { flexGrow: fr, flexShrink: 1, flexBasis: 0, minWidth: 0 } : fixed ? { width: fixed } : { flexGrow: span, flexShrink: 1, flexBasis: 0, minWidth: 0 };
      // An area across several rows is drawn in its first.
      const child = name !== '.' && !placed.has(name) ? byArea.get(name) : null;
      if (child) placed.add(name);
      cells.push(h(View, { key: `${r}-${c}`, style: size }, child ?? null));
      c += span - 1;
    }
    return h(View, { key: `area-row-${r}`, style: { flexDirection: 'row', columnGap: style.columnGap ?? 0 } }, ...cells);
  });
  return [...rows, ...rest];
}

function gridRows(rendered, items, columns, computed, engine) {
  const style = viewStyle(computed, engine);
  const rows = [];
  let row = [];
  let used = 0;
  const flush = () => {
    if (!row.length) return;
    rows.push(h(View, { key: `row-${rows.length}`, style: { flexDirection: 'row', columnGap: style.columnGap ?? 0, alignItems: style.alignItems ?? 'stretch' } }, ...row));
    row = [];
    used = 0;
  };
  rendered.forEach((child, index) => {
    const item = items[index];
    const span = spanOf(item, columns.length);
    if (used + span > columns.length) flush();
    const tracks = columns.slice(used, used + span);
    const fr = tracks.reduce((sum, t) => sum + (t.fr ?? 0), 0);
    const fixed = tracks.reduce((sum, t) => sum + (t.px ?? 0), 0);
    const cell = fr ? { flexGrow: fr, flexShrink: 1, flexBasis: 0, minWidth: 0 } : fixed ? { width: fixed } : { flexShrink: 0 };
    row.push(h(View, { key: `cell-${index}`, style: cell }, child));
    used += span;
    if (used >= columns.length) flush();
  });
  flush();
  return rows;
}

function spanOf(item, total) {
  const column = item?.computed?.values.get('grid-column') ?? item?.computed?.values.get('grid-column-end') ?? '';
  if (/(^|\/)\s*-1\s*$/.test(column) || /span\s+-1/.test(column)) return total;
  const m = /span\s+(\d+)/.exec(column);
  if (m) return Math.min(total, Number(m[1]));
  const range = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(column);
  if (range) return Math.min(total, Math.max(1, Number(range[2]) - Number(range[1])));
  return 1;
}

/**
 * A generated box (::before or ::after with a size, an image or a position): its text, or the
 * SVG its mask or background image names — a mask painted in the box's background color, as icon
 * sets paint tab bars.
 */
function PseudoView({ pseudo, flexItem }) {
  const { engine, document } = React.useContext(RenderContext);
  const [, redraw] = React.useReducer((n) => n + 1, 0);
  const pc = pseudo.computed;
  const style = viewStyle(pc, engine, { flexItem });
  const mask = pc.values.get('mask-image');
  const background = pc.values.get('background-image');
  const source = mask && mask !== 'none' ? mask : background && /url\(/.test(background) ? background : null;
  const href = source && /url\(\s*(['"]?)(.*?)\1\s*\)/.exec(source)?.[2];
  let image = null;
  if (href) {
    const url = /^data:/.test(href) ? href : new URL(href, globalThis.location?.href ?? 'http://localhost/').href;
    const tint = mask && mask !== 'none' ? style.backgroundColor : undefined;
    if (tint) delete style.backgroundColor;
    if (/^data:image\/svg|\.svg(\?|#|$)/i.test(url)) {
      const svg = svgImage(url, document, redraw);
      if (svg) image = renderSvg(svg, { engine, computed: pc, style: { width: style.width ?? '100%', height: style.height ?? '100%' }, tint, computedOf });
    } else {
      // A raster mask: its opaque pixels in the box's color (Image's tintColor is that).
      image = h(Image, { source: { uri: url }, resizeMode: 'contain', tintColor: tint, style: { width: '100%', height: '100%' } });
    }
  }
  const text = pseudo.text ? h(Text, { style: textStyle(pc, engine) }, pseudo.text) : null;
  return h(View, { style, accessibilityElementsHidden: true, importantForAccessibility: 'no' }, image, text);
}

/** One element, as the view its tag and computed style call for. */
export const NodeView = React.memo(function NodeView({ node, parentComputed, inFixedLayer = false, inSticky = false }) {
  const context = React.useContext(RenderContext);
  const { engine } = context;
  useNode(node);
  const viewRef = React.useRef(null);
  node._viewRef = viewRef; // a sticky child measures its containing block through it
  node._renders = (node._renders ?? 0) + 1; // how often it drew: the tests' measure of fine-grained updates
  // Its running animations and transitions over its style: a frame redraws this element only.
  const computed = animatedStyle(computedOf(engine, node, parentComputed), node);
  const fixed = computed.values.get('position') === 'fixed';
  // A fixed element is drawn in the document's top layer, against the screen, not in the page.
  const entry = fixed && !inFixedLayer ? context.fixed.hold(node, parentComputed) : null;
  React.useEffect(() => {
    if (!entry) return undefined;
    context.fixed.announce();
    return () => context.fixed.release(node);
  }, [entry, node, parentComputed]);
  if (displayOf(computed) === 'none' || entry) return null;
  if (computed.values.get('position') === 'sticky' && !inSticky && context.scroll) {
    return h(StickyView, { node, parentComputed, top: length(computed.values.get('top'), { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize }) });
  }
  const parentDisplay = parentComputed ? displayOf(parentComputed) : 'block';
  const flexItem = /^(inline-)?(flex|grid)$/.test(parentDisplay);
  const gridItem = /^(inline-)?grid$/.test(parentDisplay);
  const holdsBlocks = displayOf(computed) === 'inline' && hasBlockChild(engine, node, computed);
  const style = viewStyle(computed, engine, { flexItem, gridItem, holdsBlocks });
  // A flex item no narrower than its longest word (the web's `min-width: auto`): one that is a
  // single word doesn't shrink at all.
  if (flexItem && !computed.values.has('flex-shrink') && !/\s/.test(node.textContent.trim()) && node.textContent.length < 40) style.flexShrink = 0;
  const tag = node.localName;
  const a11y = accessibility(node);
  switch (tag) {
    case 'input': return h(InputView, { node, computed, style, engine });
    case 'textarea': return h(InputView, { node, computed, style, engine, multiline: true });
    case 'select': return h(SelectView, { node, computed, style, engine });
    case 'img': return h(ImageView, { node, style });
    case 'svg': return renderSvg(node, { engine, computed, style: pick(style, ['margin', 'align', 'width', 'height', 'flex', 'opacity', 'transform', 'position', 'top', 'left', 'right', 'bottom']), computedOf, a11y });
    case 'hr': return h(View, { style: { ...style, height: style.borderTopWidth ? 0 : 1, backgroundColor: style.backgroundColor } });
    case 'progress': case 'meter': return h(ProgressView, { node, style });
    case 'dialog': return h(DialogView, { node, computed, style, engine });
    default: break;
  }
  if (style.flexDirection === 'column' && !style.alignItems) {
    // Block flow: children fill the width (the web's block behaviour); inline-blocks shrink (their own alignSelf).
  }
  // A query container is measured: its container queries were matched against an estimate of
  // its width, and its content is styled again if the laid-out width tells otherwise.
  const container = computed.values.get('container-type');
  const onLayout = container && container !== 'normal' ? (event) => {
    const { x, y, width, height } = event.nativeEvent.layout;
    const before = node._layout?.width;
    node._layout = { x, y, width, height };
    if (before === undefined || Math.abs(before - width) > 1) {
      const content = width - engine.inset(computed);
      if (node._containerWidth === undefined || Math.abs(node._containerWidth - content) > 1) {
        node._containerWidth = content;
        engine.epoch++;
        for (const child of shownChildren(node)) restyle(child);
        touch(node);
      }
    }
  } : undefined;
  const content = renderContent(node, computed, engine);
  const children = listMarker(node, computed, engine, content);
  const scrolls = scrollDirection(computed);
  const clickable = tag === 'button' || tag === 'summary' || (tag === 'a' && node.hasAttribute('href')) || tag === 'label' || node._listeners?.get('click')?.length || node.getAttribute('role') === 'button';
  if (clickable) {
    const disabled = (tag === 'button' && node.matches(':disabled')) || node.getAttribute('aria-disabled') === 'true';
    return h(Pressable, {
      ref: viewRef,
      style: ({ pressed }) => [style, pressed && !disabled ? styles.pressed : null],
      onLayout,
      onPress: () => node.click(),
      disabled,
      ...a11y,
      accessibilityRole: tag === 'a' ? 'link' : 'button',
      accessibilityState: { disabled, expanded: node.getAttribute('aria-expanded') === null ? undefined : node.getAttribute('aria-expanded') === 'true', selected: node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-current') === 'page' },
    }, ...children);
  }
  if (scrolls) {
    return h(ScrollView, { ref: viewRef, onLayout, horizontal: scrolls === 'x', style: pick(style, ['margin', 'width', 'height', 'max', 'min', 'flex', 'align', 'border', 'background', 'position', 'top', 'left', 'right', 'bottom']), contentContainerStyle: { flexDirection: style.flexDirection, ...pick(style, ['padding', 'gap', 'rowGap', 'columnGap', 'alignItems', 'justifyContent', 'flexWrap']) }, ...a11y }, ...children);
  }
  return h(View, { ref: viewRef, style, onLayout, ...a11y }, ...children);
});

/** The element whose box a sticky element stays inside: its parent, across a shadow root. */
function containingBlock(node) {
  let parent = node.assignedSlot ?? node.parentNode;
  while (parent && parent.nodeType !== 1) parent = parent.host ?? parent.parentNode;
  // A slot draws nothing of its own: the box is its host's (or the slot's parent's).
  while (parent && parent.localName === 'slot') parent = parent.parentNode?.host ?? parent.parentNode;
  return parent;
}

/**
 * `position: sticky` (with `top`): the element scrolls with the page until it reaches `top`
 * from the top of the screen, then stays there until its containing block's end pushes it up.
 * The page's scroll offset moves it on the native driver, so it keeps up with the finger.
 */
function StickyView({ node, parentComputed, top }) {
  const { scroll } = React.useContext(RenderContext);
  const placeholder = React.useRef(null);
  const [box, setBox] = React.useState(null);
  const measure = React.useCallback(() => {
    const content = scroll.content.current;
    const view = placeholder.current;
    if (!content || !view?.measureLayout) return;
    view.measureLayout(content, (x, y, width, height) => {
      const done = (end) => setBox((was) => (was && was.y === y && was.height === height && was.end === end ? was : { y, height, end }));
      const parent = containingBlock(node)?._viewRef?.current;
      if (parent?.measureLayout) parent.measureLayout(content, (px, py, pw, ph) => done(py + ph), () => done(Infinity));
      else done(Infinity);
    }, () => {});
  }, [scroll, node]);
  // Content above it changing size moves it without a layout of its own: measured again then.
  React.useEffect(() => scroll.onContentSize(measure), [scroll, measure]);
  let translateY = 0;
  if (box && typeof top === 'number') {
    const start = box.y - top;
    const travel = Number.isFinite(box.end) ? box.end - box.y - box.height : 1e6;
    if (travel > 0) translateY = scroll.y.interpolate({ inputRange: [start, start + travel], outputRange: [0, travel], extrapolate: 'clamp' });
  }
  return h(View, { ref: placeholder, onLayout: measure, collapsable: false, style: { zIndex: 10 } },
    h(Animated.View, { style: { transform: [{ translateY }] } }, h(NodeView, { node, parentComputed, inSticky: true })));
}

function scrollDirection(computed) {
  const x = computed.values.get('overflow-x');
  const y = computed.values.get('overflow-y');
  if ((y === 'auto' || y === 'scroll') && computed.values.get('max-height') && computed.values.get('max-height') !== 'none') return 'y';
  if ((x === 'auto' || x === 'scroll') && (computed.values.get('display') ?? '').includes('flex')) return 'x';
  return null;
}

function pick(style, prefixes) {
  const out = {};
  for (const [key, value] of Object.entries(style)) if (prefixes.some((p) => key.startsWith(p))) out[key] = value;
  return out;
}

function accessibility(node) {
  const out = {};
  const label = node.getAttribute('aria-label');
  if (label) out.accessibilityLabel = label;
  if (node.getAttribute('aria-hidden') === 'true') { out.accessibilityElementsHidden = true; out.importantForAccessibility = 'no-hide-descendants'; }
  const testID = node.getAttribute('data-testid') ?? node.getAttribute('id');
  if (testID) out.testID = testID;
  const live = node.getAttribute('aria-live') ?? (node.getAttribute('role') === 'status' ? 'polite' : node.getAttribute('role') === 'alert' ? 'assertive' : null);
  if (live && live !== 'off') out.accessibilityLiveRegion = live;
  return out;
}

function listMarker(node, computed, engine, content) {
  if (node.localName !== 'li' || displayOf(computed) !== 'list-item') return content;
  const type = computed.values.get('list-style-type') ?? 'disc';
  if (type === 'none') return content;
  const list = node.parentNode;
  const index = list ? list.children.filter((c) => c.localName === 'li').indexOf(node) + 1 : 1;
  const marker = type === 'decimal' ? `${index}.` : type === 'circle' ? '◦' : type === 'square' ? '▪' : '•';
  return [h(View, { key: 'li', style: styles.listItem },
    h(Text, { style: [textStyle(computed, engine), styles.marker] }, marker),
    h(View, { style: styles.listBody }, ...content))];
}

// ---- controls ----------------------------------------------------------------------------------------

const KEYBOARDS = { email: 'email-address', number: 'numeric', tel: 'phone-pad', url: 'url', search: 'web-search' };

function InputView({ node, computed, style, engine, multiline }) {
  const context = React.useContext(RenderContext);
  const ref = React.useRef(null);
  React.useEffect(() => {
    context.inputs.set(node, ref);
    return () => context.inputs.delete(node);
  }, [node]);
  const type = multiline ? 'textarea' : node.type;
  if (type === 'hidden') return null;
  const disabled = node.matches(':disabled');
  if (type === 'checkbox' || type === 'radio') {
    const checked = node.checked;
    const accent = textStyle(computed, engine).color;
    const size = Math.max(16, Math.round(computed.fontSize * 1.15));
    return h(Pressable, {
      onPress: () => node.click(),
      disabled,
      hitSlop: 8,
      accessibilityRole: type,
      accessibilityState: { checked, disabled },
      testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined,
      style: [pick(style, ['margin', 'align']), {
        width: size, height: size, borderWidth: 2, borderColor: checked ? '#2563eb' : '#71717a',
        borderRadius: type === 'radio' ? size / 2 : 4, backgroundColor: checked ? '#2563eb' : 'transparent',
        alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.5 : 1,
      }],
    }, checked ? h(Text, { style: { color: '#fff', fontSize: size * 0.7, lineHeight: size * 0.85, fontWeight: '700' } }, type === 'radio' ? '●' : '✓') : null);
  }
  if (type === 'submit' || type === 'reset' || type === 'button' || type === 'image') {
    return h(Pressable, { onPress: () => node.click(), disabled, style: ({ pressed }) => [style, pressed ? styles.pressed : null], accessibilityRole: 'button' },
      h(Text, { style: textStyle(computed, engine) }, node.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '')));
  }
  if (isPickerType(type)) {
    return h(PickerInput, { node, style, text: textStyle(computed, engine), disabled: disabled || node.hasAttribute('readonly'), testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined });
  }
  const text = textStyle(computed, engine);
  const placeholderColor = 'rgba(113, 113, 122, 0.9)';
  return h(TextInput, {
    ref,
    value: node.value,
    placeholder: node.getAttribute('placeholder') ?? undefined,
    placeholderTextColor: placeholderColor,
    editable: !disabled && !node.hasAttribute('readonly'),
    secureTextEntry: type === 'password',
    keyboardType: KEYBOARDS[type] ?? 'default',
    autoCapitalize: type === 'email' || type === 'url' || type === 'password' || node.getAttribute('autocapitalize') === 'none' ? 'none' : 'sentences',
    autoCorrect: !(type === 'email' || type === 'url' || type === 'password'),
    autoComplete: node.getAttribute('autocomplete') === 'one-time-code' ? 'sms-otp' : undefined,
    maxLength: node.hasAttribute('maxlength') ? Number(node.getAttribute('maxlength')) : undefined,
    multiline: !!multiline,
    numberOfLines: multiline ? Number(node.getAttribute('rows') ?? 3) : undefined,
    textAlignVertical: multiline ? 'top' : 'center',
    accessibilityLabel: node.getAttribute('aria-label') ?? node.labels?.[0]?.textContent?.trim() ?? undefined,
    testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined,
    style: [style, text, multiline ? { minHeight: (Number(node.getAttribute('rows') ?? 3)) * computed.fontSize * 1.4 } : null, disabled ? { opacity: 0.6 } : null],
    onChangeText: (value) => {
      node.value = value;
      node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    },
    onFocus: () => { node._valueAtFocus = node.value; setFocus(node.ownerDocument, node); },
    onBlur: () => {
      if (node._valueAtFocus !== node.value) node.dispatchEvent(new Event('change', { bubbles: true }));
      if (node.ownerDocument._activeElement === node) setFocus(node.ownerDocument, null);
    },
    onSubmitEditing: multiline ? undefined : () => {
      const proceed = node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true }));
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, composed: true }));
      if (proceed) implicitSubmit(node);
    },
    returnKeyType: node.form ? 'go' : 'done',
    blurOnSubmit: true,
  });
}

/** Enter in a field submits its form: through its default button if it has one. */
function implicitSubmit(input) {
  const form = input.form;
  if (!form) return;
  const button = form.elements.find((e) => (e.localName === 'button' && e.type === 'submit') || (e.localName === 'input' && (e.type === 'submit' || e.type === 'image')));
  if (button) { if (!button.matches(':disabled')) button.click(); return; }
  const blocking = form.elements.filter((e) => e.localName === 'input' && !['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file'].includes(e.type));
  if (blocking.length <= 1) form.requestSubmit();
}

function SelectView({ node, computed, style, engine }) {
  const [open, setOpen] = React.useState(false);
  const options = node.options;
  const selected = options.find((o) => o.selected);
  const text = textStyle(computed, engine);
  const disabled = node.matches(':disabled');
  const choose = (option) => {
    setOpen(false);
    if (option.selected) return;
    node.value = option.value;
    node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };
  return h(React.Fragment, null,
    h(Pressable, { onPress: () => setOpen(true), disabled, style: [style, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, disabled ? { opacity: 0.6 } : null], accessibilityRole: 'combobox', testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined },
      h(Text, { style: [text, { flexShrink: 1 }], numberOfLines: 1 }, selected?.text ?? ''),
      h(Text, { style: [text, { marginLeft: 8, opacity: 0.6 }] }, '▾')),
    open && h(Modal, { visible: true, transparent: true, animationType: 'fade', onRequestClose: () => setOpen(false) },
      h(Pressable, { style: styles.backdrop, onPress: () => setOpen(false) },
        h(View, { style: styles.sheet },
          h(ScrollView, { style: { maxHeight: 420 } },
            ...options.filter((o) => !o.hidden).map((option) => h(Pressable, {
              key: keyOf(option),
              disabled: option.disabled,
              onPress: () => choose(option),
              style: ({ pressed }) => [styles.option, option.selected ? styles.optionSelected : null, pressed ? styles.pressed : null, option.disabled ? { opacity: 0.4 } : null],
              accessibilityRole: 'menuitem',
              accessibilityState: { selected: option.selected, disabled: option.disabled },
            }, h(Text, { style: { fontSize: 16, color: '#18181b' } }, option.text))))))));
}

function ImageView({ node, style }) {
  const src = node.getAttribute('src');
  if (!src) return null;
  const width = style.width ?? (Number(node.getAttribute('width')) || undefined);
  const height = style.height ?? (Number(node.getAttribute('height')) || undefined);
  const fit = node.computedFit;
  return h(Image, {
    source: { uri: node.src },
    accessibilityLabel: node.getAttribute('alt') ?? undefined,
    resizeMode: fit ?? 'cover',
    style: [style, { width: width ?? '100%', height: height ?? (width && typeof width === 'number' ? width : 160) }],
  });
}

function ProgressView({ node, style }) {
  const max = Number(node.getAttribute('max') ?? 1) || 1;
  const value = node.hasAttribute('value') ? Math.max(0, Math.min(1, Number(node.getAttribute('value')) / max)) : 0.3;
  return h(View, { style: [{ height: 8, borderRadius: 4, backgroundColor: '#e4e4e7', overflow: 'hidden', alignSelf: 'stretch' }, style] },
    h(View, { style: { width: `${value * 100}%`, height: '100%', backgroundColor: '#2563eb' } }));
}

function DialogView({ node, computed, style, engine }) {
  const content = renderContent(node, computed, engine);
  if (!node.hasAttribute('open')) return null;
  const { position, left, right, top, bottom, ...box } = style;
  if (!node._modal) return h(View, { style: box }, ...content);
  return h(Modal, { visible: true, transparent: true, animationType: 'fade', onRequestClose: () => (node.requestClose ? node.requestClose() : node.close()) },
    h(View, { style: styles.backdrop },
      h(ScrollView, { contentContainerStyle: styles.dialogScroll, keyboardShouldPersistTaps: 'handled' },
        h(View, { style: [box, { alignSelf: 'stretch', marginHorizontal: 16 }] }, ...content))));
}

// ---- the root ------------------------------------------------------------------------------------------

/**
 * Draw `node` (by default the document's body) and everything in it. `engine` is the StyleEngine
 * the app's computed styles come from.
 */
/** The fixed elements of a page, held for the top layer. */
function fixedLayer() {
  const held = new Map(); // node → parentComputed
  const listeners = new Set();
  let version = 0;
  return {
    hold(node, parentComputed) {
      const was = held.get(node);
      if (was !== parentComputed) { held.set(node, parentComputed); version++; }
      return node;
    },
    release(node) {
      if (held.delete(node)) { version++; for (const listener of listeners) listener(); }
    },
    announce() { for (const listener of listeners) listener(); },
    entries: () => [...held].filter(([node]) => node.isConnected),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    version: () => version,
  };
}

/** The top layer: fixed elements over the page, against the screen's edges. */
function FixedLayer() {
  const { fixed } = React.useContext(RenderContext);
  React.useSyncExternalStore(fixed.subscribe, fixed.version, fixed.version);
  const entries = fixed.entries();
  if (!entries.length) return null;
  return h(View, { style: StyleSheet.absoluteFill ?? { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, pointerEvents: 'box-none' },
    ...entries.map(([node, parentComputed]) => h(NodeView, { key: keyOf(node), node, parentComputed, inFixedLayer: true })));
}

export function DocumentView({ document, engine, node = document.body, scroll = true, style }) {
  const inputs = React.useMemo(() => new Map(), []);
  const fixed = React.useMemo(() => fixedLayer(), []);
  const [, rerender] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => trackStyles(engine, document), [engine, document]);
  React.useEffect(() => {
    // Focus from a script (element.focus()) moves the native focus too.
    document._onFocus = (element) => {
      const ref = element && inputs.get(element);
      if (ref?.current && !ref.current.isFocused?.()) ref.current.focus();
      if (!element) for (const r of inputs.values()) r.current?.blur?.();
    };
    // New component stylesheets restyle the page (whoever tells it has raised the epoch: raising
    // it again here would style a page twice that had already been drawn with them).
    engine.onSheetsChanged = rerender;
    return () => { document._onFocus = null; engine.onSheetsChanged = null; };
  }, [document, engine]);
  watchSheets(document, engine);
  // The page's scroll offset, for sticky elements, and the scrolled content they're measured against.
  const scrollState = React.useMemo(() => {
    const sizeListeners = new Set();
    return {
      y: new Animated.Value(0),
      content: { current: null },
      onContentSize(listener) { sizeListeners.add(listener); return () => sizeListeners.delete(listener); },
      contentSized() { for (const listener of sizeListeners) listener(); },
    };
  }, []);
  const onScroll = React.useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollState.y } } }], { useNativeDriver: true }), [scrollState]);
  const value = React.useMemo(() => ({ engine, document, inputs, fixed, scroll: scroll ? scrollState : null }), [engine, document, inputs, fixed, scroll, scrollState]);
  const rootComputed = computedOf(engine, document.documentElement, null);
  const bodyComputed = node === document.body ? computedOf(engine, document.body, rootComputed) : null;
  const tree = node === document.body
    ? h(NodeView, { node: document.body, parentComputed: rootComputed })
    : h(NodeView, { node, parentComputed: computedOf(engine, node.parentNode, null) });
  const background = bodyComputed ? viewStyle(bodyComputed, engine).backgroundColor ?? viewStyle(rootComputed, engine).backgroundColor : undefined;
  return h(RenderContext.Provider, { value },
    h(View, { style: [{ flex: 1, backgroundColor: background }, style] },
      scroll
        ? h(Animated.ScrollView, {
          style: { flex: 1 }, keyboardShouldPersistTaps: 'handled', contentInsetAdjustmentBehavior: 'automatic',
          onScroll, scrollEventThrottle: 16, onContentSizeChange: () => scrollState.contentSized(),
        }, h(View, { ref: scrollState.content, collapsable: false }, tree))
        : tree,
      h(FixedLayer)));
}

// document.adoptedStyleSheets is assigned as components define themselves; notice each new sheet.
function watchSheets(document, latest) {
  document._styledBy = latest; // the engine drawing it now
  if (document._sheetsWatched) return;
  document._sheetsWatched = true;
  let sheets = document.adoptedStyleSheets ?? [];
  Object.defineProperty(document, 'adoptedStyleSheets', {
    configurable: true,
    get: () => sheets,
    set: (next) => {
      sheets = next;
      const engine = document._styledBy;
      for (const sheet of next) sheet._onChange ??= () => { document._styledBy.epoch++; document._styledBy.onSheetsChanged?.(); };
      engine.epoch++;
      queueMicrotask(() => engine.onSheetsChanged?.());
    },
  });
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start' },
  marker: { width: 22 },
  listBody: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.45)', justifyContent: 'center', padding: 16 },
  sheet: { backgroundColor: '#fff', borderRadius: 12, paddingVertical: 8, overflow: 'hidden' },
  option: { paddingVertical: 12, paddingHorizontal: 16 },
  optionSelected: { backgroundColor: '#eff6ff' },
  dialogScroll: { flexGrow: 1, justifyContent: 'center', paddingVertical: 24 },
});
