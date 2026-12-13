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
import { Keyboard, View, Text, TextInput, Pressable, Image, ScrollView, Modal, Platform, StyleSheet, Animated } from 'react-native';
import { watch, watchAttributes, watchChildren, touch, setFocus } from '../dom/nodes.js';
import { InputEvent, Event, KeyboardEvent } from '../dom/events.js';
import { hasChanged } from '../dom/selectors.js';
import { viewStyle, textStyle, textLayout, gridColumns, gridRowTracks, displayOf, accentColor } from '../style/native.js';
import { renderSvg, svgImage } from './svg.js';
import { CanvasView, VideoView, AudioView, IframeView } from './media.js';
import { styleOf, animatedStyle } from '../style/motion.js';
import { length } from '../style/values.js';
import { PickerInput, isPickerType } from './pickers.js';
import { measureColumns, shareWidth } from './tables.js';

const h = React.createElement;
const RenderContext = React.createContext(null);
/** The widths of the columns of the table a cell is in. */
const TableContext = React.createContext(null);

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

/**
 * A finger put on `node`, or taken off: it and the elements around it match `:active` and `:hover`
 * meanwhile. Only what a rule asks about is styled again.
 */
function press(engine, node, on) {
  const doc = node.ownerDocument;
  const mark = (chain, pressed) => {
    for (const element of chain) element._pressed = pressed;
    const outermost = chain.filter((element) => element.isConnected && engine.asksPress(element)).pop();
    if (!outermost) return;
    restyle(outermost);
    const parent = outermost.parentNode;
    if (parent?.nodeType === 1) touch(parent);
    else if (parent?.host) touch(parent.host);
  };
  // What was pressed before is let go of: kept, since one its own tap took off the page has
  // nothing around it any more to find.
  if (doc._pressed) mark(doc._pressed, false);
  doc._pressed = null;
  if (!on) return;
  const chain = [];
  for (let up = node; up; up = up.parentNode ?? up.host) if (up.nodeType === 1) chain.push(up);
  doc._pressed = chain;
  mark(chain, true);
  // A link under the finger: its page can be on its way before the finger lifts.
  const link = chain.find((element) => element.localName === 'a' && element.hasAttribute('href'));
  if (link) doc._prefetch?.(link);
}

/** The handlers that press a node (one that's disabled can't be, but its tap may be what disabled it). */
const pressing = (engine, node, disabled = false) => ({ ...(disabled ? null : { onPressIn: () => press(engine, node, true) }), onPressOut: () => { if (node._pressed) press(engine, node, false); } });

/** What a press looks like: the page's own rule for it, or dimmed. */
const pressedStyle = (engine, node, pressed) => (pressed && !engine.asksPress(node) ? styles.pressed : null);

export function trackStyles(engine, document) {
  /** Style an element again, and lay it out again in its parent (it may show now, or not). */
  const again = (element) => {
    restyle(element);
    const parent = element.parentNode;
    if (parent?.nodeType === 1) touch(parent);
    else if (parent?.host) touch(parent.host);
  };
  // The elements around a change that a rule with `:has()` asks about: styled again when the
  // answer is another one, once the changes are all made.
  const asked = new Set();
  const around = (from) => {
    for (let up = from; up; up = up.parentNode ?? up.host) {
      if (!up._has) continue;
      if (!asked.size) queueMicrotask(() => { for (const element of asked) if (hasChanged(element)) again(element); asked.clear(); });
      asked.add(up);
    }
  };
  const attributes = watchAttributes(document, (element) => {
    again(element);
    for (let next = element.nextSibling; next; next = next.nextSibling) restyle(next);
    around(element.parentNode);
  });
  const children = watchChildren(document, (parent) => {
    if (parent.nodeType === 1 && engine.asksPlace(parent)) again(parent); // (:empty)
    else for (const child of parent.childNodes) if (child.nodeType === 1 && child._computed && engine.asksPlace(child)) restyle(child);
    around(parent);
  });
  // `:focus-within`: the elements the focus came into or left, the outermost a rule asks about
  // styled again (with what's under it).
  const chainOf = (node) => { const chain = []; for (let up = node; up; up = up.parentNode ?? up.host) if (up.nodeType === 1) chain.push(up); return chain; };
  // A canvas drawn on: its view shows the new picture.
  document._canvasDrawn = (canvas) => touch(canvas);
  document._focusMoved = (previous, element) => {
    const before = chainOf(previous);
    const after = chainOf(element);
    const moved = [...before.filter((up) => !after.includes(up)), ...after.filter((up) => !before.includes(up))];
    const asked = moved.filter((up) => up.isConnected && engine.asksFocusWithin(up));
    // Outermost first; one inside another already styled again is covered by it.
    const done = [];
    for (const up of asked.sort((a, b) => chainOf(a).length - chainOf(b).length)) {
      if (done.some((outer) => outer.contains(up) || outer._shadowRoot?.contains?.(up))) continue;
      done.push(up);
      again(up);
    }
  };
  return () => { attributes(); children(); document._focusMoved = null; };
}

/** An element's display as shown: a `display` transition (allow-discrete) keeps it shown meanwhile. */
const shownDisplay = (computed, element) => displayOf(element._animations?.length ? animatedStyle(computed, element) : computed);

function useNode(node) {
  const version = () => node._version ?? 0;
  // The same snapshot when rendered to a string (react-native-web's previews).
  return React.useSyncExternalStore(React.useCallback((onChange) => watch(node, onChange), [node]), version, version);
}

// ---- classifying children -------------------------------------------------------------------------

const INTERACTIVE = new Set(['button', 'input', 'select', 'textarea', 'img', 'svg', 'video', 'audio', 'iframe', 'canvas', 'hr', 'progress', 'meter', 'dialog', 'details', 'table']);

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
  const token = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|attr\(\s*([\w-]+)[^)]*\)|(open-quote|close-quote|no-open-quote|no-close-quote)|counter\(\s*([\w-]+)[^)]*\)|counters\([^)]*\)|url\([^)]*\)/g;
  let found = false;
  for (const m of main.matchAll(token)) {
    found = true;
    if (m[1] !== undefined || m[2] !== undefined) out += unescapeCss(m[1] ?? m[2]);
    else if (m[3]) out += element.getAttribute(m[3]) ?? '';
    else if (m[4]) out += QUOTES[m[4]];
    else if (m[5]) out += countOf(m[5], element);
  }
  return found ? out : null;
}

/** What a counter says at an element, when each child of the list that starts it counts one: the usual numbering. */
function countOf(name, element) {
  for (let at = element, up; (up = at.parentNode ?? at.host); at = up) {
    const reset = up._computed?.value?.values.get('counter-reset');
    if (!reset?.split(/\s+/).includes(name)) continue;
    const from = Number(new RegExp(`(?:^|\\s)${name}\\s+(-?\\d+)`).exec(reset)?.[1] ?? 0);
    return String(from + up.children.indexOf(at) + 1);
  }
  return '';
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
  if ((display === 'inline' || display === 'inline-block') && !INTERACTIVE.has(element.localName) && !element._shadowRoot && !element.localName.includes('-')) {
    // An inline element flows with the text around it whatever its padding or border (on the
    // web those don't break the line): it stays text unless it's taken out of the flow, sized,
    // or visually hidden.
    const style = viewStyle(computed, engine);
    // (An inline-block with nothing to see of its box is text too: a word with room after it.)
    // Padding above and below it, for a finger, doesn't take it out of its sentence.
    const inSentence = display === 'inline-block' && element.parentNode?.childNodes.some((n) => n.nodeType === 3 && n.data.trim());
    const boxed = display === 'inline-block' && Object.keys(style).some((key) => /^(background|border|padding|box|overflow|transform)/.test(key) && style[key] && !(inSentence && /^padding(Top|Bottom)$/.test(key)));
    if (style.position !== 'absolute' && !boxed && style.width === undefined && style.height === undefined && style.opacity !== 0) {
      value = element.childNodes.every((child) => {
        if (child.nodeType === 3 || child.nodeType === 8 || child.nodeType === 7) return true;
        if (child.nodeType !== 1) return true;
        if (child.localName === 'br') return true;
        const c = computedOf(engine, child, computed);
        if (shownDisplay(c, child) === 'none') return true;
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
  // Asked for to draw it, and to see whether margins go through it: worked out once.
  const cache = element._items;
  if (cache && cache.computed === computed && cache.version === element._version && cache.epoch === engine.epoch) return cache.items;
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
      if (node.localName === 'slot' && node.getRootNode().host) { node._drawnBy = element; visit(slotted(node), parentComputed); continue; }
      const c = computedOf(engine, node, parentComputed);
      const display = shownDisplay(c, node);
      if (display === 'none') { node._drawnBy = undefined; continue; }
      node._drawnBy = display === 'contents' ? element : undefined;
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
  element._items = { computed, version: element._version, epoch: engine.epoch, items };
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
      if (shownDisplay(c, child) === 'none') continue;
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
    ...(pressable ? pressing(engine, node) : null),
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
  const layout = textLayout(parentComputed);
  // Android measures some text a hair narrower than it draws it, and in a box that fits it (a
  // button, a tab) the last word goes to a line that isn't there. A hair of space is room enough.
  if (Platform.OS === 'android' && !layout) children.push('\u200a');
  return h(Text, { key, style: textStyle(parentComputed, engine), ...layout }, ...children);
}

// ---- elements ---------------------------------------------------------------------------------------

// ---- margins ----------------------------------------------------------------------------------------

/**
 * On the web, vertical margins in block flow don't add up: between two blocks the larger one
 * counts, and a block's first (or last) child's goes outside it when no border or padding is in
 * the way. React Native adds them all, so the renderer works out what each block's comes to.
 */
const isBlock = (display) => display === 'block' || display === 'list-item';

const marginOf = (computed, engine, side) => {
  const margin = viewStyle(computed, engine)[side === 'top' ? 'marginTop' : 'marginBottom'];
  return typeof margin === 'number' ? margin : 0;
};

/** Whether a block's first (last) child's margin goes outside it. */
function letsMarginThrough(node, computed, engine, side) {
  if (!isBlock(displayOf(computed)) || node.localName === 'button' || node.localName === 'dialog' || node.localName === 'fieldset') return false;
  const style = viewStyle(computed, engine);
  if (style.position === 'absolute' || style.overflow) return false;
  if (side === 'bottom' && (style.height !== undefined || style.minHeight)) return false;
  return side === 'top' ? !style.paddingTop && !style.borderTopWidth : !style.paddingBottom && !style.borderBottomWidth;
}

/** The margin above (below) a block, with the child's that goes through it. */
function outerMargin(node, computed, engine, side) {
  const own = marginOf(computed, engine, side);
  if (!letsMarginThrough(node, computed, engine, side)) return own;
  const items = itemsOf(engine, node, computed).filter((item) => !(item.kind === 'run' && isBlankRun(item)) && !outOfFlow(item));
  const edge = side === 'top' ? items[0] : items[items.length - 1];
  return edge?.kind === 'element' && !edge.inline ? collapsed(own, outerMargin(edge.node, edge.computed, engine, side)) : own;
}

const collapsed = (a, b) => (a >= 0 && b >= 0 ? Math.max(a, b) : a < 0 && b < 0 ? Math.min(a, b) : a + b);

const outOfFlow = (item) => item.kind === 'element' && /^(absolute|fixed)$/.test(item.computed.values.get('position') ?? '');

/** Draw `element`'s content: runs and child views, laid out by its display. */
function renderContent(element, computed, engine, through = {}) {
  const items = itemsOf(engine, element, computed).slice();
  const display = displayOf(computed);
  const isFlex = display === 'flex' || display === 'inline-flex';
  const isGrid = display === 'grid' || display === 'inline-grid';
  if ((isFlex || isGrid) && items.some((item) => orderOf(item))) items.sort((a, b) => orderOf(a) - orderOf(b));
  const out = [];
  // Block flow: inline items sit on lines; a line with inline boxes (badges, inputs) wraps in a row.
  let line = [];
  const flows = isBlock(display);
  let above = null; // the bottom margin of the block just above, in block flow
  let last = null;
  const flushLine = () => {
    if (!line.length) return;
    if (!line.every((item) => item.kind === 'run' && isBlankRun(item))) above = null;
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
    const props = { key: keyOf(item.node), node: item.node, parentComputed: computed.forChildren ?? computed };
    if (flows && !outOfFlow(item)) {
      const top = outerMargin(item.node, item.computed, engine, 'top');
      const bottom = outerMargin(item.node, item.computed, engine, 'bottom');
      // The first block's top margin is the element's own where it goes through; another's is
      // what it adds to the one above it.
      props.marginTop = above === null ? (out.length || !through.top ? top : 0) : collapsed(above, top) - above;
      props.marginBottom = bottom;
      above = bottom;
      last = { props, at: out.length };
    }
    out.push(h(NodeView, props));
  }
  flushLine();
  // So is the last one's bottom margin.
  if (last && last.at === out.length - 1 && through.bottom) out[last.at] = h(NodeView, { ...last.props, marginBottom: 0 });
  const rendered = out.filter(Boolean);
  if (isGrid) {
    const areas = gridAreas(computed);
    if (areas && (areas.length > 1 || areas[0].length > 1)) return areaRows(rendered, items.filter((i) => i.kind !== 'run' || !isBlankRun(i)), areas, computed, engine);
    const columns = gridColumns(computed, engine, engine.widthOf(computed));
    if (columns) return gridRows(rendered, items.filter((i) => i.kind !== 'run' || !isBlankRun(i)), columns, computed, engine);
  }
  return rendered;
}

const orderOf = (item) => (item.kind === 'run' ? 0 : Number(item.computed.values.get('order')) || 0);

/** `grid-template-areas` as rows of area names (`.` for an empty cell), or null. */
function gridAreas(computed) {
  const template = computed.values.get('grid-template-areas');
  if (!template || template === 'none') return null;
  const rows = [...template.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => (m[1] ?? m[2]).trim().split(/\s+/));
  return rows.length ? rows : null;
}

/**
 * A grid laid out by its areas. The template is cut, where no area crosses the cut, into bands of
 * rows or of columns, and those again, down to single areas: a sidebar down the side of a header
 * and a main is a column beside a column of rows. Rows and columns are sized by their tracks.
 * A template no cut divides (areas wound round each other) falls back to row by row.
 */
function areaRows(rendered, items, areas, computed, engine) {
  const style = viewStyle(computed, engine);
  const columns = gridColumns(computed, engine, engine.widthOf(computed)) ?? [];
  const rowTracks = gridRowTracks(computed, engine);
  const rowTrack = (r) => rowTracks?.rows[r] ?? rowTracks?.auto ?? { auto: true };
  const byArea = new Map();
  const rest = [];
  rendered.forEach((child, index) => {
    const area = items[index]?.computed?.values.get('grid-area')?.trim();
    if (area && /^[\w-]+$/.test(area) && areas.some((row) => row.includes(area)) && !byArea.has(area)) byArea.set(area, child);
    else rest.push(child);
  });
  const width = Math.max(...areas.map((row) => row.length));
  const at = (r, c) => areas[r]?.[c] ?? '.';
  // ('.' cells are each a space of their own: a cut may pass between them.)
  const same = (r1, c1, r2, c2) => at(r1, c1) !== '.' && at(r1, c1) === at(r2, c2);
  const placed = new Set();
  const sizeAlong = (tracks, horizontal, count = tracks.length) => {
    const flexible = (n) => ({ flexGrow: n, flexShrink: 1, flexBasis: 0, [horizontal ? 'minWidth' : 'minHeight']: 0 });
    if (!tracks.length) return horizontal ? flexible(count) : {};
    const fr = tracks.reduce((sum, t) => sum + (t.fr ?? 0), 0);
    const px = tracks.reduce((sum, t) => sum + (t.px ?? 0), 0);
    if (fr) return flexible(fr);
    if (px && tracks.every((t) => t.px !== undefined)) return horizontal ? { width: px } : { height: px };
    return horizontal ? flexible(tracks.length) : {};
  };
  let key = 0;
  const region = (r0, r1, c0, c1) => {
    const name = at(r0, c0);
    let whole = true;
    for (let r = r0; r < r1 && whole; r++) for (let c = c0; c < c1; c++) if (at(r, c) !== name || (name === '.' && (r1 - r0 > 1 || c1 - c0 > 1))) { whole = false; break; }
    if (whole) {
      const child = name !== '.' && !placed.has(name) ? byArea.get(name) : null;
      if (child) placed.add(name);
      return child ?? null;
    }
    // Between rows first (the usual header / body / footer), then between columns.
    const rowCuts = [];
    for (let k = r0 + 1; k < r1; k++) {
      let crossed = false;
      for (let c = c0; c < c1; c++) if (same(k - 1, c, k, c)) { crossed = true; break; }
      if (!crossed) rowCuts.push(k);
    }
    if (rowCuts.length) {
      const bounds = [r0, ...rowCuts, r1];
      const bands = bounds.slice(0, -1).map((from, i) => {
        const to = bounds[i + 1];
        const tracks = Array.from({ length: to - from }, (_, j) => rowTrack(from + j));
        return h(View, { key: `band-${key++}`, style: { position: 'static', ...sizeAlong(tracks, false) } }, region(from, to, c0, c1));
      });
      return h(View, { key: `rows-${key++}`, style: { position: 'static', flexGrow: 1, flexDirection: 'column', rowGap: style.rowGap ?? 0 } }, ...bands);
    }
    const columnCuts = [];
    for (let k = c0 + 1; k < c1; k++) {
      let crossed = false;
      for (let r = r0; r < r1; r++) if (same(r, k - 1, r, k)) { crossed = true; break; }
      if (!crossed) columnCuts.push(k);
    }
    if (columnCuts.length) {
      const bounds = [c0, ...columnCuts, c1];
      const bands = bounds.slice(0, -1).map((from, i) => {
        const to = bounds[i + 1];
        return h(View, { key: `band-${key++}`, style: { position: 'static', ...sizeAlong(columns.slice(from, to), true, to - from) } }, region(r0, r1, from, to));
      });
      return h(View, { key: `columns-${key++}`, style: { position: 'static', flexGrow: 1, flexDirection: 'row', columnGap: style.columnGap ?? 0, alignItems: 'stretch' } }, ...bands);
    }
    return null;
  };
  const whole = region(0, areas.length, 0, width);
  if (whole !== null || placed.size) return [whole, ...rest];
  // No cut divides it: row by row, an area over several rows drawn in its first.
  placed.clear();
  const rows = areas.map((row, r) => {
    const cells = [];
    for (let c = 0; c < row.length; c++) {
      const name = row[c];
      let span = 1;
      while (row[c + span] === name) span++;
      const child = name !== '.' && !placed.has(name) ? byArea.get(name) : null;
      if (child) placed.add(name);
      cells.push(h(View, { key: `${r}-${c}`, style: { position: 'static', ...sizeAlong(columns.slice(c, c + span), true, span) } }, child ?? null));
      c += span - 1;
    }
    return h(View, { key: `area-row-${r}`, style: { position: 'static', flexDirection: 'row', columnGap: style.columnGap ?? 0, ...sizeAlong([rowTrack(r)], false) } }, ...cells);
  });
  return [...rows, ...rest];
}

function gridRows(rendered, items, columns, computed, engine) {
  return [h(GridRows, { key: 'rows', rendered, places: items.map((item) => placeOf(item, columns.length)), columns, computed, engine })];
}

/**
 * A grid's rows. Each is laid out by itself, so a column as wide as its content (`auto`,
 * `max-content`) is measured: every row's is made as wide as the widest.
 */
function GridRows({ rendered, places, columns, computed, engine }) {
  const style = viewStyle(computed, engine);
  const rowTracks = gridRowTracks(computed, engine);
  const [widths, setWidths] = React.useState({});
  const rows = [];
  let row = [];
  let used = 0;
  const several = places.reduce((sum, { span }) => sum + span, 0) > columns.length;
  // A column with nothing in it keeps its width.
  const empty = (to) => {
    for (; used < to; used++) {
      const { fr, px } = columns[used];
      row.push(h(View, { key: `empty-${used}`, style: { position: 'static', ...(fr ? { flexGrow: fr, flexShrink: 1, flexBasis: 0, minWidth: 0 } : { width: px ?? widths[used] ?? columns[used].min ?? 0 }) } }));
    }
  };
  const flush = (last) => {
    if (!row.length) return;
    // (A grid of one short row is left to fill the width: `auto-fit` has it so.)
    if (rows.length || !last) empty(columns.length);
    // Its height: the row's track in grid-template-rows (or grid-auto-rows), if a length.
    const track = rowTracks?.rows[rows.length] ?? rowTracks?.auto;
    const height = track?.px !== undefined ? { height: track.px } : track?.fr ? { flexGrow: track.fr, flexBasis: 0 } : null;
    rows.push(h(View, { key: `row-${rows.length}`, style: { position: 'static', flexDirection: 'row', columnGap: style.columnGap ?? 0, alignItems: style.alignItems ?? 'stretch', ...height } }, ...row));
    row = [];
    used = 0;
  };
  rendered.forEach((child, index) => {
    const { start, span } = places[index] ?? { start: null, span: 1 };
    // In the column it names, or the next free one; in the next row when there's no room in this.
    if (start === null ? used + span > columns.length : start < used) flush();
    if (start !== null) empty(start);
    const tracks = columns.slice(used, used + span);
    const fr = tracks.reduce((sum, t) => sum + (t.fr ?? 0), 0);
    const fixed = tracks.reduce((sum, t) => sum + (t.px ?? 0), 0);
    const column = used;
    const auto = !fr && !fixed;
    const cell = fr ? { flexGrow: fr, flexShrink: 1, flexBasis: 0, minWidth: 0 } : fixed ? { width: fixed } : { flexShrink: tracks[0]?.max ? 0 : 1, minWidth: Math.max(widths[column] ?? 0, tracks[0]?.min ?? 0) || undefined };
    const measured = auto && span === 1 && several ? {
      onLayout: (event) => {
        // (Wider by more than a pixel's rounding: a cell made this wide is laid out on the
        // screen's own pixels, and reports a little more.)
        const { width } = event.nativeEvent.layout;
        setWidths((was) => (width > (was[column] ?? 0) + 0.75 ? { ...was, [column]: width } : was));
      },
    } : null;
    row.push(h(View, { key: `cell-${index}`, style: { position: 'static', ...cell }, ...measured }, child));
    used += span;
    if (used >= columns.length) flush();
  });
  flush(true);
  return h(React.Fragment, null, ...rows);
}

/** Where a grid item goes: the column it names (from 0), or null for the next free one, and how many it takes. */
function placeOf(item, total) {
  const values = item?.computed?.values;
  const span = spanOf(item, total);
  const line = /^\s*(\d+)\s*(\/|$)/.exec(values?.get('grid-column') ?? values?.get('grid-column-start') ?? '');
  if (!line) return { start: null, span };
  return { start: Math.min(total, Math.max(1, Number(line[1]))) - 1, span };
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
export const NodeView = React.memo(function NodeView({ node, parentComputed, inFixedLayer = false, inSticky = false, marginTop, marginBottom }) {
  const context = React.useContext(RenderContext);
  const { engine } = context;
  const columns = React.useContext(TableContext);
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
    if (entry) context.fixed.announce();
  }, [entry, node, parentComputed]);
  // (Let go of when it leaves, or isn't fixed any more: not each time it's styled again, when
  // it has just been taken hold of.)
  React.useEffect(() => (entry ? () => context.fixed.release(node) : undefined), [entry, node]);
  if (displayOf(computed) === 'none' || entry) return null;
  // (A table's cell isn't: it's placed by its row, inside what scrolls the table.)
  if (computed.values.get('position') === 'sticky' && !inSticky && context.scroll && displayOf(computed) !== 'table-cell') {
    const edge = (side) => length(computed.values.get(side), { fontSize: computed.fontSize, rootFontSize: engine.rootFontSize });
    return h(StickyView, { node, parentComputed, top: edge('top'), bottom: edge('bottom') });
  }
  const parentDisplay = parentComputed ? displayOf(parentComputed) : 'block';
  const flexItem = /^(inline-)?(flex|grid)$/.test(parentDisplay);
  const gridItem = /^(inline-)?grid$/.test(parentDisplay);
  const holdsBlocks = displayOf(computed) === 'inline' && hasBlockChild(engine, node, computed);
  const style = viewStyle(computed, engine, { flexItem, gridItem, holdsBlocks });
  // A flex item no narrower than its longest word (the web's `min-width: auto`): one that is a
  // single word doesn't shrink at all.
  if (flexItem && !computed.values.has('flex-shrink') && !/\s/.test(node.textContent.trim()) && node.textContent.length < 40) style.flexShrink = 0;
  if (marginTop !== undefined) { if (marginTop || style.marginTop) style.marginTop = marginTop; if (marginBottom || style.marginBottom) style.marginBottom = marginBottom; }
  // A share of the height of what's only as tall as its content is no height at all.
  if (typeof style.height === 'string' && style.position !== 'absolute' && parentComputed && !hasHeight(parentComputed)) delete style.height;
  // A share of what scrolls sideways is of the part that shows, not of all there is in it.
  if (parentComputed?.element && scrollDirection(parentComputed) === 'x') {
    // (And a basis is its width: React Native heeds no basis where there's no end to the room.)
    if (style.flexBasis !== undefined && style.flexBasis !== 'auto') { style.width = style.flexBasis; delete style.flexBasis; }
    for (const key of ['width', 'minWidth', 'maxWidth']) if (/%$/.test(style[key])) style[key] = engine.widthOf(parentComputed) * parseFloat(style[key]) / 100;
  }
  if (columns && displayOf(computed) === 'table-cell') {
    const [start, span] = columnOf(node, parentComputed, engine);
    const width = columns.widths.slice(start, start + span).reduce((sum, w) => sum + w, 0);
    if (width) Object.assign(style, { width, flexGrow: 0, flexShrink: 0, flexBasis: 'auto', minWidth: undefined, maxWidth: undefined });
  }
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
    case 'canvas': return h(CanvasView, { node, style, computed });
    case 'video': return h(VideoView, { node, style, computed });
    case 'audio': return h(AudioView, { node, style, text: textStyle(computed, engine) });
    case 'iframe': return h(IframeView, { node, style });
    default: break;
  }
  // A button's words are in its middle, however tall it is.
  if (tag === 'button' && !/flex|grid/.test(displayOf(computed))) style.justifyContent ??= 'center';
  // A query container is measured: its container queries were matched against an estimate of
  // its width, and its content is styled again if the laid-out width tells otherwise.
  const container = computed.values.get('container-type');
  const scrolls = scrollDirection(computed);
  // So is what's laid out by how much room it has: a table, a grid of as many columns as fit,
  // and what scrolls sideways (its content is sized by the part that shows).
  const byRoom = tag === 'table' || scrolls === 'x' || (displayOf(computed) === 'grid' && /auto-fi/.test(computed.values.get('grid-template-columns') ?? ''));
  const onLayout = container && container !== 'normal' ? (event) => {
    const { x, y, width, height } = event.nativeEvent.layout;
    const before = node._layout?.width;
    node._layout = { x, y, width, height };
    if (before === undefined || Math.abs(before - width) > 1) {
      const content = width - engine.inset(computed);
      if (node._containerWidth === undefined || Math.abs(node._containerWidth - content) > 1) {
        node._containerWidth = content;
        // What's in it is styled again: not the page around it, which this doesn't touch.
        for (const child of shownChildren(node)) restyle(child);
        touch(node);
      }
    }
  } : byRoom ? (event) => {
    const { x, y, width, height } = event.nativeEvent.layout;
    const before = engine.widthOf(computed);
    node._layout = { x, y, width, height };
    if (Math.abs(engine.widthOf(computed) - before) <= 1) return;
    touch(node);
    if (scrolls === 'x') for (const child of shownChildren(node)) if (child.nodeType === 1) touch(child);
  } : undefined;
  const through = marginTop === undefined ? undefined : { top: letsMarginThrough(node, computed, engine, 'top'), bottom: letsMarginThrough(node, computed, engine, 'bottom') };
  const content = renderContent(node, computed, engine, through);
  const children = tag === 'table' ? tableContent(node, computed, engine, content) : listMarker(node, computed, engine, content);
  const clickable = tag === 'button' || tag === 'summary' || (tag === 'a' && node.hasAttribute('href')) || tag === 'label' || node._listeners?.get('click')?.length || node.getAttribute('role') === 'button';
  if (clickable) {
    const disabled = (tag === 'button' && node.matches(':disabled')) || node.getAttribute('aria-disabled') === 'true';
    return h(Pressable, {
      ref: viewRef,
      style: ({ pressed }) => [style, pressedStyle(engine, node, pressed && !disabled)],
      ...pressing(engine, node, disabled),
      onLayout,
      onPress: () => node.click(),
      disabled,
      ...a11y,
      // (A label's tap goes to its field: it isn't a button of its own to a screen reader.)
      accessibilityRole: tag === 'a' ? 'link' : tag === 'label' ? undefined : 'button',
      accessibilityState: { disabled, expanded: node.getAttribute('aria-expanded') === null ? undefined : node.getAttribute('aria-expanded') === 'true', selected: node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-current') === 'page' },
    }, ...children);
  }
  if (scrolls) {
    return h(ScrollView, { ref: viewRef, onLayout, nestedScrollEnabled: true, horizontal: scrolls === 'x', style: pick(style, ['margin', 'width', 'height', 'max', 'min', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'border', 'background', 'position', 'top', 'left', 'right', 'bottom', 'zIndex', 'boxShadow', 'opacity']), contentContainerStyle: { flexDirection: style.flexDirection, ...pick(style, ['padding', 'gap', 'rowGap', 'columnGap', 'alignItems', 'alignContent', 'justifyContent', 'flexWrap']) }, ...a11y }, ...children);
  }
  return h(View, { ref: viewRef, style, onLayout, ...a11y }, ...children);
});

/** Whether an element's height is its own, and not only its content's: what a share of it can be of. */
function hasHeight(computed) {
  const v = computed.values;
  const height = v.get('height');
  return (height !== undefined && height !== 'auto') || (v.get('aspect-ratio') ?? 'auto') !== 'auto' || /^(absolute|fixed)$/.test(v.get('position') ?? '');
}

// ---- tables -----------------------------------------------------------------------------------------

/** The column a cell starts in, and how many it takes. */
function columnOf(cell, parentComputed, engine) {
  const spanOfCell = (one) => Number(one.getAttribute('colspan')) || 1;
  let start = 0;
  for (const one of cell.parentNode?.children ?? []) {
    if (one === cell) break;
    if (displayOf(computedOf(engine, one, parentComputed)) === 'table-cell') start += spanOfCell(one);
  }
  return [start, spanOfCell(cell)];
}

/** A table's rows, with the widths of their columns: in a sideways scroll when they need more room than there is. */
function tableContent(table, computed, engine, content) {
  const kids = (node) => (node.localName === 'slot' && node.getRootNode().host ? slotted(node) : shownChildren(node));
  const measured = measureColumns(table, computed, engine, { kids, styleOf: (node, parent) => computedOf(engine, node, parent), pseudoOf: (node, own, which) => pseudoOf(engine, node, own, which) });
  if (!measured) return content;
  const room = engine.widthOf(computed);
  const widths = shareWidth(measured, room);
  // (The same one as before when nothing moved: what's in the table isn't drawn again.)
  if (table._columns?.widths.join() !== widths.join()) table._columns = { widths };
  const total = widths.reduce((sum, w) => sum + w, 0);
  return [h(TableContext.Provider, { key: 'rows', value: table._columns },
    total > room + 1 ? h(ScrollView, { horizontal: true, nestedScrollEnabled: true }, h(View, { style: { width: total } }, ...content)) : content)];
}

/** The element whose box a sticky element stays inside: its parent, across a shadow root. */
function containingBlock(node) {
  let parent = node.assignedSlot ?? node.parentNode;
  while (parent && parent.nodeType !== 1) parent = parent.host ?? parent.parentNode;
  // A slot draws nothing of its own: the box is its host's (or the slot's parent's).
  while (parent && parent.localName === 'slot') parent = parent.parentNode?.host ?? parent.parentNode;
  return parent;
}

/**
 * `position: sticky`: the element scrolls with the page until it reaches `top` from the top of
 * the screen, then stays there until its containing block's end pushes it up. With `bottom`, it
 * stays that far above the bottom of the screen until the page reaches its own place.
 * The page's scroll offset moves it on the native driver, so it keeps up with the finger.
 */
function StickyView({ node, parentComputed, top, bottom }) {
  const { scroll } = React.useContext(RenderContext);
  const placeholder = React.useRef(null);
  const [box, setBox] = React.useState(null);
  const measure = React.useCallback(() => {
    const content = scroll.content.current;
    const view = placeholder.current;
    if (!content || !view?.measureLayout) return;
    view.measureLayout(content, (x, y, width, height) => {
      const done = (begin, end) => setBox((was) => (was && was.y === y && was.height === height && was.end === end && was.begin === begin && was.shown === scroll.height ? was : { y, height, begin, end, shown: scroll.height }));
      const parent = containingBlock(node)?._viewRef?.current;
      if (parent?.measureLayout) parent.measureLayout(content, (px, py, pw, ph) => done(py, py + ph), () => done(0, Infinity));
      else done(0, Infinity);
    }, () => {});
  }, [scroll, node]);
  // Content above it changing size moves it without a layout of its own: measured again then.
  React.useEffect(() => scroll.onContentSize(measure), [scroll, measure]);
  let translateY = 0;
  if (box && typeof top === 'number') {
    const start = box.y - top;
    const travel = Number.isFinite(box.end) ? box.end - box.y - box.height : 1e6;
    if (travel > 0) translateY = scroll.y.interpolate({ inputRange: [start, start + travel], outputRange: [0, travel], extrapolate: 'clamp' });
  } else if (box && typeof bottom === 'number' && box.shown) {
    const start = box.y + box.height + bottom - box.shown; // scrolled this far, it's in its place
    const travel = box.y - box.begin;
    if (travel > 0) translateY = scroll.y.interpolate({ inputRange: [start - travel, start], outputRange: [-travel, 0], extrapolate: 'clamp' });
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

const listMarks = (node, computed) => (node.localName === 'li' || node.localName === 'summary') && displayOf(computed) === 'list-item' && computed.values.get('list-style-type') !== 'none';

function listMarker(node, computed, engine, content) {
  if (!listMarks(node, computed)) return content;
  const type = computed.values.get('list-style-type') ?? 'disc';
  if (node.localName === 'summary') {
    return [h(View, { key: 'li', style: styles.listItem },
      h(Text, { style: [textStyle(computed, engine), { width: computed.fontSize * 1.1, fontSize: computed.fontSize * 0.65 }], accessibilityElementsHidden: true, importantForAccessibility: 'no' }, type === 'disclosure-open' ? '▼' : '▶'),
      h(View, { style: styles.listBody }, ...content))];
  }
  const list = node.parentNode;
  const index = list ? list.children.filter((c) => c.localName === 'li').indexOf(node) + 1 : 1;
  // The marker is outside the text, in the room the list's padding makes for it.
  const room = computed.parent ? viewStyle(computed.parent, engine).paddingLeft : 0;
  const hang = typeof room === 'number' && room >= 14 && computed.values.get('list-style-position') !== 'inside' ? { width: Math.min(room, 40), marginLeft: -Math.min(room, 40), paddingRight: 7, textAlign: 'right' } : null;
  const marker = type === 'decimal' ? `${index}.` : type === 'circle' ? '◦' : type === 'square' ? '▪' : '•';
  return [h(View, { key: 'li', style: styles.listItem },
    h(Text, { style: [textStyle(computed, engine), styles.marker, hang] }, marker),
    h(View, { style: styles.listBody }, ...content))];
}

// ---- controls ----------------------------------------------------------------------------------------

// (`inputmode` says which keyboard, whatever the type; a number's is the one with a point.)
const INPUT_MODES = { decimal: 'decimal-pad', numeric: 'number-pad', tel: 'phone-pad', email: 'email-address', url: 'url', search: 'web-search' };
const KEYBOARDS = { email: 'email-address', number: 'numeric', tel: 'phone-pad', url: 'url', search: 'web-search' };

function InputView({ node, computed, style, engine, multiline }) {
  const context = React.useContext(RenderContext);
  const ref = React.useRef(null);
  const boxRef = React.useRef(null);
  node._viewRef = boxRef; // what's scrolled to when it gets the focus
  React.useEffect(() => {
    context.inputs.set(node, ref);
    return () => context.inputs.delete(node);
  }, [node]);
  const type = multiline ? 'textarea' : node.type;
  if (type === 'hidden') return null;
  const disabled = node.matches(':disabled');
  if (type === 'checkbox' || type === 'radio') {
    const checked = node.checked;
    const press = { ref: boxRef, onPress: () => node.click(), disabled, hitSlop: 8, accessibilityRole: type, accessibilityState: { checked, disabled }, testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined };
    // One the page draws for itself (`appearance: none`): its box, and the tick it generates.
    if (computed.values.get('appearance') === 'none' && !/url\(/.test(computed.values.get('background-image') ?? '')) {
      const ticks = ['before', 'after'].map((which) => pseudoOf(engine, node, computed, which)).filter(Boolean);
      return h(Pressable, { ...press, accessibilityLabel: node.getAttribute('aria-label') ?? undefined, style: [style, /grid|flex/.test(displayOf(computed)) ? { alignItems: 'center', justifyContent: 'center' } : null] },
        ...ticks.map((pseudo) => h(PseudoView, { key: pseudo.which, pseudo, flexItem: true })));
    }
    const size = Math.max(16, typeof style.width === 'number' ? style.width : Math.round(computed.fontSize * 1.15));
    const accent = accentColor(computed) ?? '#2563eb';
    return h(Pressable, {
      ...press,
      style: [pick(style, ['margin', 'align', 'position', 'top', 'right', 'bottom', 'left']), {
        width: size, height: size, borderWidth: 2, borderColor: checked ? accent : '#71717a',
        borderRadius: type === 'radio' ? size / 2 : 4, backgroundColor: checked ? accent : 'transparent',
        alignItems: 'center', justifyContent: 'center', opacity: style.opacity ?? (disabled ? 0.5 : 1),
      }],
    }, checked ? h(Text, { style: { color: '#fff', fontSize: size * 0.7, lineHeight: size * 0.85, fontWeight: '700' } }, type === 'radio' ? '●' : '✓') : null);
  }
  if (type === 'submit' || type === 'reset' || type === 'button' || type === 'image') {
    return h(Pressable, { onPress: () => node.click(), ...pressing(engine, node, disabled), disabled, style: ({ pressed }) => [style, pressedStyle(engine, node, pressed)], accessibilityRole: 'button' },
      h(Text, { style: textStyle(computed, engine) }, node.value || (type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '')));
  }
  if (isPickerType(type)) {
    return h(PickerInput, { node, style, text: textStyle(computed, engine), disabled: disabled || node.hasAttribute('readonly'), testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined });
  }
  const text = textStyle(computed, engine);
  const placeholderColor = 'rgba(113, 113, 122, 0.9)';
  // The box is a view around the field. Android's field forgets its padding when its border or
  // shadow changes (the ring it gets on focus), so it draws neither.
  const box = { ...style };
  const padding = { paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, ...pick(style, ['padding']) };
  for (const key of Object.keys(box)) if (key.startsWith('padding')) delete box[key];
  return h(View, { ref: boxRef, style: [box, disabled ? { opacity: 0.6 } : null] }, h(TextInput, {
    ref,
    value: node.value,
    placeholder: node.getAttribute('placeholder') ?? undefined,
    placeholderTextColor: placeholderColor,
    editable: !disabled && !node.hasAttribute('readonly'),
    secureTextEntry: type === 'password',
    keyboardType: INPUT_MODES[node.getAttribute('inputmode')] ?? KEYBOARDS[type] ?? 'default',
    autoCapitalize: type === 'email' || type === 'url' || type === 'password' || node.getAttribute('autocapitalize') === 'none' ? 'none' : 'sentences',
    autoCorrect: !(type === 'email' || type === 'url' || type === 'password'),
    autoComplete: node.getAttribute('autocomplete') === 'one-time-code' ? 'sms-otp' : undefined,
    maxLength: node.hasAttribute('maxlength') ? Number(node.getAttribute('maxlength')) : undefined,
    multiline: !!multiline,
    numberOfLines: multiline ? Number(node.getAttribute('rows') ?? 3) : undefined,
    textAlignVertical: multiline ? 'top' : 'center',
    accessibilityLabel: node.getAttribute('aria-label') ?? node.labels?.[0]?.textContent?.trim() ?? undefined,
    testID: node.getAttribute('id') ?? node.getAttribute('name') ?? undefined,
    style: [text, padding, { flexGrow: 1 }, multiline ? { minHeight: (Number(node.getAttribute('rows') ?? 3)) * computed.fontSize * 1.4 } : null],
    onChangeText: (value) => {
      node.value = value;
      node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    },
    onFocus: () => { node._valueAtFocus = node.value; setFocus(node.ownerDocument, node, { fromView: true }); context.scroll?.show(node, { animated: true, align: 'nearest' }); },
    onBlur: () => {
      if (node._valueAtFocus !== node.value) node.dispatchEvent(new Event('change', { bubbles: true }));
      if (node.ownerDocument._activeElement === node) setFocus(node.ownerDocument, null, { fromView: true });
    },
    onSubmitEditing: multiline ? undefined : () => {
      const proceed = node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, composed: true }));
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, composed: true }));
      if (proceed) implicitSubmit(node);
    },
    returnKeyType: node.form ? 'go' : 'done',
    blurOnSubmit: true,
  }));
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
      // (`appearance: none`: the page draws an arrow of its own.)
      computed.values.get('appearance') === 'none' || computed.values.get('-webkit-appearance') === 'none' ? null : h(Text, { style: [text, { marginLeft: 8, opacity: 0.6 }] }, '▾')),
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
        h(View, { style: [box, { margin: 0, marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, maxWidth: '100%', alignSelf: box.width === undefined ? 'stretch' : 'center' }] }, ...content))));
}

// ---- scrolling --------------------------------------------------------------------------------------

/** The native view a node is drawn by: its own, or the nearest one around it (text in a line). */
function viewOf(node) {
  for (let at = node; at; at = at.parentNode ?? at.host) if (at._viewRef?.current) return at._viewRef.current;
  return null;
}

/**
 * The page's scrolling: its offset (for sticky elements), and going somewhere in it — a place, an
 * element, or where a page just shown belongs.
 */
function pageScroller() {
  const sizeListeners = new Set();
  let landing = null; // where a page just shown is going, until it's laid out that far
  let timers = [];
  const self = {
    y: new Animated.Value(0),
    at: 0, // the offset now
    height: 0, // how much of the page shows
    covered: 0, // and how much of that the keyboard covers
    frame: { current: null },
    view: { current: null },
    content: { current: null },
    onContentSize(listener) { sizeListeners.add(listener); return () => sizeListeners.delete(listener); },
    contentSized() { for (const listener of sizeListeners) listener(); arrive(); },
    to(y, animated = false) {
      self.view.current?.scrollTo?.({ y: Math.max(0, y), animated });
      if (!animated) self.at = Math.max(0, y);
    },
    /** Scroll to an element: to the top, or ('nearest') only as far as it takes to see it. */
    show(node, { animated = false, align = 'start' } = {}) {
      const view = viewOf(node);
      if (!view?.measureLayout || !self.content.current) return;
      view.measureLayout(self.content.current, (x, y, width, height) => {
        // (At the top when the page hasn't been laid out yet.)
        if (align === 'start' || !self.height) return self.to(y - 8, animated);
        // Clear of the edges by a little; an element too tall to see whole, from its top.
        const room = self.height - self.covered;
        if (align === 'center' && height <= room) self.to(y - (room - height) / 2, animated);
        else if (y + height + 24 > self.at + room && height + 48 <= room) self.to(y + height + 24 - room, animated);
        else if (y - 24 < self.at || y > self.at + room) self.to(y - 24, animated);
        return undefined;
      }, () => {});
    },
    /** A page has been shown: go to `y`, or to `node`. What's far down it is laid out in a moment. */
    land({ y = 0, node = null }) {
      self.settle();
      if (!node && !y) return self.to(0);
      self.to(node ? 0 : y);
      landing = { y, node };
      timers = [0, 120, 400, 900].map((delay) => setTimeout(arrive, delay));
      timers.push(setTimeout(self.settle, 1000));
      return undefined;
    },
    /** Stop going there (it's reached, or the person scrolls). */
    settle() { landing = null; for (const timer of timers) clearTimeout(timer); timers = []; },
  };
  function arrive() {
    if (!landing) return;
    if (landing.node) self.show(landing.node);
    else self.to(landing.y);
  }
  return self;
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
  const scrollState = React.useMemo(pageScroller, []);
  const onScroll = React.useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollState.y } } }], {
    useNativeDriver: true, listener: (event) => { scrollState.at = event.nativeEvent.contentOffset.y; },
  }), [scrollState]);
  React.useEffect(() => {
    if (!scroll) return undefined;
    document._scroller = scrollState;
    if (document._landing) { scrollState.land(document._landing); document._landing = null; }
    return () => { if (document._scroller === scrollState) document._scroller = null; };
  }, [document, scroll, scrollState]);
  // The keyboard covers the bottom of the page: that much less of it shows, and the field being
  // typed in is brought above it.
  const [covered, setCovered] = React.useState(0);
  React.useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => {
      scrollState.frame.current?.measureInWindow((x, y, width, height) => {
        scrollState.covered = Math.max(0, y + height - endCoordinates.screenY);
        setCovered(scrollState.covered);
        const field = document._activeElement;
        if (field) setTimeout(() => scrollState.show(field, { animated: true, align: 'nearest' }), 50);
      });
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => { scrollState.covered = 0; setCovered(0); });
    return () => { shown.remove(); hidden.remove(); };
  }, [document, scrollState]);
  const value = React.useMemo(() => ({ engine, document, inputs, fixed, scroll: scroll ? scrollState : null }), [engine, document, inputs, fixed, scroll, scrollState]);
  const rootComputed = computedOf(engine, document.documentElement, null);
  const bodyComputed = node === document.body ? computedOf(engine, document.body, rootComputed) : null;
  const tree = node === document.body
    ? h(NodeView, { node: document.body, parentComputed: rootComputed })
    : h(NodeView, { node, parentComputed: computedOf(engine, node.parentNode, null) });
  const background = bodyComputed ? viewStyle(bodyComputed, engine).backgroundColor ?? viewStyle(rootComputed, engine).backgroundColor : undefined;
  return h(RenderContext.Provider, { value },
    h(View, { style: [{ flex: 1, backgroundColor: background }, style] }, h(View, { ref: scrollState.frame, collapsable: false, style: { flex: 1 } },
      scroll
        ? h(Animated.ScrollView, {
          ref: scrollState.view, onLayout: (event) => { scrollState.height = event.nativeEvent.layout.height; }, onScrollBeginDrag: () => scrollState.settle(),
          style: { flex: 1, marginBottom: covered }, keyboardShouldPersistTaps: 'handled', contentInsetAdjustmentBehavior: 'automatic',
          onScroll, scrollEventThrottle: 16, onContentSizeChange: () => scrollState.contentSized(),
        }, h(View, { ref: scrollState.content, collapsable: false }, tree))
        : tree,
      h(FixedLayer))));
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
  line: { position: 'static', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4 },
  listItem: { position: 'static', flexDirection: 'row', alignItems: 'flex-start' },
  marker: { width: 22 },
  listBody: { position: 'static', flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.45)', justifyContent: 'center', padding: 16 },
  sheet: { backgroundColor: '#fff', borderRadius: 12, paddingVertical: 8, overflow: 'hidden' },
  option: { paddingVertical: 12, paddingHorizontal: 16 },
  optionSelected: { backgroundColor: '#eff6ff' },
  dialogScroll: { flexGrow: 1, justifyContent: 'center', paddingVertical: 24 },
});
