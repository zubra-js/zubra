// The cascade: the stylesheets components adopt (and any the app gives), matched against the
// native DOM, sorted by origin, importance, layer, specificity and order, with custom
// properties, inheritance and font sizes resolved — the computed values the renderer converts to
// React Native styles.

import { flushStyles } from './motion.js';
import { parseStylesheet } from './css.js';
import { expand, INHERITED } from './shorthands.js';
import { substituteVars, parseColor, length } from './values.js';
import { matchComplex, compareSpecificity, classesOf, dependents, pressables, focusWithins } from '../dom/selectors.js';
import { parseDeclarations } from '../dom/nodes.js';
import { evaluateMedia } from '../dom/window.js';

/** The browser's defaults that components rely on (headings, paragraphs, lists, controls …). */
export const USER_AGENT_CSS = `
html, body, div, section, article, aside, nav, header, footer, main, form, fieldset, figure, figcaption, address, details, summary, dialog, hgroup, search, menu, dl, dd, dt, ul, ol, li, p, h1, h2, h3, h4, h5, h6, pre, blockquote, hr, table, caption, thead, tbody, tfoot, tr, legend, center, output { display: block; }
head, script, style, template, link, meta, title, base, noscript, datalist, param, [hidden]:not([hidden="until-found"]), dialog:not([open]), slot { display: none; }
slot { display: contents; }
table { display: table; } tr { display: table-row; } td, th { display: table-cell; } thead, tbody, tfoot { display: table-row-group; }
li { display: list-item; }
html { color: canvastext; font-size: 16px; line-height: normal; }
body { margin: 8px; }
p, dl, blockquote, figure, pre, menu { margin-top: 1em; margin-bottom: 1em; }
blockquote, figure { margin-left: 40px; margin-right: 40px; }
dd { margin-left: 40px; }
h1 { font-size: 2em; font-weight: bold; margin-top: 0.67em; margin-bottom: 0.67em; }
h2 { font-size: 1.5em; font-weight: bold; margin-top: 0.83em; margin-bottom: 0.83em; }
h3 { font-size: 1.17em; font-weight: bold; margin-top: 1em; margin-bottom: 1em; }
h4 { font-size: 1em; font-weight: bold; margin-top: 1.33em; margin-bottom: 1.33em; }
h5 { font-size: 0.83em; font-weight: bold; margin-top: 1.67em; margin-bottom: 1.67em; }
h6 { font-size: 0.67em; font-weight: bold; margin-top: 2.33em; margin-bottom: 2.33em; }
ul, ol { margin-top: 1em; margin-bottom: 1em; padding-left: 40px; }
ul ul, ol ul, ul ol, ol ol { margin-top: 0; margin-bottom: 0; }
ul { list-style-type: disc; } ol { list-style-type: decimal; }
b, strong, th { font-weight: bold; }
i, em, cite, var, dfn, address { font-style: italic; }
small { font-size: smaller; }
big { font-size: larger; }
sub, sup { font-size: smaller; }
code, kbd, samp, pre, tt { font-family: monospace; }
pre { white-space: pre; }
mark { background-color: mark; color: marktext; }
u, ins { text-decoration: underline; }
s, del, strike { text-decoration: line-through; }
a:any-link { color: linktext; text-decoration: underline; }
abbr[title] { text-decoration: underline dotted; }
hr { border-top-width: 1px; border-top-style: inset; border-top-color: gray; margin-top: 0.5em; margin-bottom: 0.5em; }
th { text-align: center; }
td, th { padding: 1px; }
fieldset { margin-left: 2px; margin-right: 2px; padding: 0.35em 0.75em 0.625em; border: 2px groove threedface; border-color: #c0c0c0; }
legend { padding-left: 2px; padding-right: 2px; }
button, input, select, textarea { font-size: 13.333px; font-weight: normal; letter-spacing: normal; text-align: start; text-transform: none; color: fieldtext; }
button, input[type="submit"], input[type="reset"], input[type="button"] { padding: 1px 6px; border: 2px outset buttonface; border-color: #767676; border-width: 1px; border-radius: 2px; background-color: buttonface; color: buttontext; text-align: center; }
input, textarea, select { padding: 1px 2px; border: 1px solid #767676; border-radius: 2px; background-color: field; }
input[type="checkbox"], input[type="radio"] { margin: 3px; padding: 0; border: none; background-color: transparent; }
input[type="hidden"] { display: none; }
textarea { white-space: pre-wrap; }
img, svg, video, canvas, iframe, audio { display: inline-block; }
audio:not([controls]) { display: none; }
summary { display: list-item; list-style-type: disclosure-closed; }
details[open] > summary { list-style-type: disclosure-open; }
details:not([open]) > :not(summary) { display: none; }
[popover]:not(:popover-open) { display: none; }
[popover] { position: absolute; border: solid 1px; padding: 0.25em; background-color: canvas; }
dialog { position: absolute; left: 0; right: 0; margin: auto; border: solid; padding: 1em; background-color: canvas; color: canvastext; }
progress, meter { display: inline-block; height: 1em; width: 10em; }
`;

const UA = 0;
const AUTHOR = 1;

/** A stylesheet's parsed rules, cached by its text. */
const parsedCache = new Map();
function parsed(text) {
  let found = parsedCache.get(text);
  if (!found) {
    found = parseStylesheet(text);
    for (const rule of found.rules) rule.generates = rule.declarations.some(([name]) => name === 'content');
    // (An app has a sheet per component, so a big one has hundreds in force at once.)
    if (parsedCache.size > 2000) parsedCache.clear();
    parsedCache.set(text, found);
  }
  return found;
}

/** An adopted stylesheet's parsed rules, kept on it until its text changes. */
function parsedSheet(sheet) {
  const text = sheet._cssText ?? '';
  if (sheet._parsedText !== text) { sheet._parsedText = text; sheet._parsed = parsed(text); }
  return sheet._parsed;
}

function keyOf(compound) {
  const id = compound.tests.find((t) => t.kind === 'id');
  if (id) return `#${id.name}`;
  const cls = compound.tests.find((t) => t.kind === 'class');
  if (cls) return `.${cls.name}`;
  const tag = compound.tests.find((t) => t.kind === 'tag');
  if (tag) return tag.name;
  return '*';
}

let nextRule = 1;

/**
 * Many sheets' rules as one index, so styling an element looks at the rules that could match it
 * rather than at every sheet: those for the element itself, by the key of their subject (id, class,
 * tag, or '*' for the rest), and those for its ::before and ::after. What doesn't depend on the
 * element is worked out here, once: media queries, @supports, and each layer's rank.
 */
function indexRules(sheets, media, before = null) {
  const layers = before ? before.layers.slice() : [];
  for (const { sheet } of sheets) for (const layer of sheet.layers) if (!layers.includes(layer)) layers.push(layer);
  const rank = new Map(layers.map((layer, i) => [layer, i]));
  const index = { layers, sheets: (before?.sheets ?? 0) + sheets.length, element: new Map(), before: new Map(), after: new Map(), starting: false, place: before?.place.slice() ?? [], press: before?.press.slice() ?? [], focusWithin: before?.focusWithin.slice() ?? [] };
  const queries = new Map();
  const holds = (query) => {
    let found = queries.get(query);
    if (found === undefined) queries.set(query, (found = evaluateMedia(query, media)));
    return found;
  };
  sheets.forEach(({ origin, sheet, shadow, hostOf }, i) => {
    const sheetIndex = (before?.sheets ?? 0) + i;
    for (const rule of sheet.rules) {
      if (rule.starting) index.starting = true;
      if (!rule.supports || !rule.media.every(holds)) continue;
      if (rule.scope?.root && !('rootKeys' in rule.scope)) rule.scope.rootKeys = scopeKeys(rule.scope.root);
      const layer = rule.layer === null ? Infinity : rank.get(rule.layer) ?? layers.length;
      for (const complex of rule.selector) {
        index.place.push(...(complex.dependents ??= dependents(complex)));
        index.press.push(...(complex.pressables ??= pressables(complex)));
        index.focusWithin.push(...(complex.focusWithins ??= focusWithins(complex)));
        complex.above ??= ancestorKeys(complex);
        const subject = complex.compounds[complex.compounds.length - 1];
        const of = subject.pseudoElement ? index[subject.pseudoElement] : index.element;
        // (::placeholder, ::marker, ::selection: nothing a phone draws.)
        if (!(of instanceof Map)) continue;
        const key = keyOf(subject);
        let list = of.get(key);
        if (!list) of.set(key, (list = []));
        list.push({ id: nextRule++, rule, complex, origin, layer, order: sheetIndex * 1e6 + rule.order, shadow, hostOf });
      }
    }
  });
  return index;
}

/** The tag, classes and id a compound asks of an element, as keysOf() names them. */
function compoundKeys(compound) {
  const keys = [];
  for (const test of compound.tests) {
    if (test.kind === 'tag') keys.push(test.name);
    else if (test.kind === 'class') keys.push(`.${test.name}`);
    else if (test.kind === 'id') keys.push(`#${test.name}`);
  }
  return keys;
}

/**
 * The tags, classes and ids a selector needs on the element's ancestors (`.nav a` needs `.nav`
 * above it), or null: those of the compounds a descendant or child step climbs to, up to the
 * first sibling step. Every one must be somewhere above an element for the selector to match it.
 */
function ancestorKeys(complex) {
  const keys = [];
  for (let i = complex.compounds.length - 2; i >= 0; i--) {
    const combinator = complex.combinators[i];
    if (combinator !== ' ' && combinator !== '>') break;
    keys.push(...compoundKeys(complex.compounds[i]));
  }
  return keys.length ? keys : null;
}

/** What an `@scope` root needs of the element or an ancestor: for each selector it lists, one to be met. */
function scopeKeys(root) {
  return root.map((complex) => compoundKeys(complex.compounds[complex.compounds.length - 1]));
}

/** The tags, classes and ids of every element above `element`, through shadow roots to their hosts. */
function keysAbove(element) {
  const keys = new Set();
  for (let at = element.parentNode; at; at = at.parentNode ?? null) {
    if (at.nodeType === 11) { at = at.host; if (!at) break; }
    if (at.nodeType !== 1) break;
    keys.add(at.localName);
    const id = at._attr('id');
    if (id) keys.add(`#${id}`);
    for (const name of classesOf(at)) keys.add(`.${name}`);
  }
  return keys;
}

/** The keys an element's rules are indexed under. */
function keysOf(element) {
  const keys = ['*', element.localName];
  const id = element._attr('id');
  if (id) keys.push(`#${id}`);
  for (const name of classesOf(element)) keys.push(`.${name}`);
  return keys;
}

// expand() for a declaration: the same few hundred are asked for again and again.
const expanded = new Map();
function longhands(name, value) {
  const key = `${name}:${value}`;
  let found = expanded.get(key);
  if (!found) {
    if (expanded.size > 5000) expanded.clear();
    expanded.set(key, (found = expand(name, value)));
  }
  return found;
}

export class StyleEngine {
  /**
   * `options.styles`: CSS text (or a list) the app applies to every page, after the browser's
   * defaults and before components' own; `options.media`: the screen ({ width, height, dark }).
   */
  constructor(document, options = {}) {
    this.document = document;
    this.appStyles = [].concat(options.styles ?? []);
    this.media = options.media ?? { width: 390, height: 844, dark: false };
    this.rootFontSize = 16;
    this.epoch = 0;
    // getAnimations() brings styles up to date first, so the transitions a change starts are there.
    document._flushStyles = (element) => flushStyles(this, element);
  }

  /** Whether any stylesheet has a `@starting-style` rule (where first transitions start from). */
  hasStartingStyle() {
    return this._documentIndex().starting;
  }

  /** Whether a rule styles `element` while it's pressed (`:active`, `:hover`). */
  asksPress(element) {
    return this._documentIndex().press.some((complex) => matchComplex(element, complex, {}));
  }

  /** Whether a rule styles `element` by whether the focus is inside it (`:focus-within`). */
  asksFocusWithin(element) {
    return this._documentIndex().focusWithin.some((complex) => matchComplex(element, complex, {}));
  }

  /** Whether a rule asks where `element` is among its siblings: one coming or going can restyle it. */
  asksPlace(element) {
    return this._documentIndex().place.some((complex) => matchComplex(element, complex, {}));
  }

  /** The sheets in force for elements in `root` (the document or a shadow root), in order. */
  sheetsFor(root) {
    const sheets = this._documentSheets();
    return root && root.nodeType === 11 && root.host ? [...sheets, ...shadowSheets(root)] : sheets;
  }

  /**
   * The document's sheets change only with the epoch (a page shown, a component's sheet adopted):
   * looked up once per epoch, and indexed again only if they, or the screen, really changed.
   */
  _documentSheets() {
    if (this._sheets?.epoch === this.epoch) return this._sheets.list;
    const list = [{ origin: UA, sheet: parsed(USER_AGENT_CSS) }];
    const doc = this.document;
    for (const text of this.appStyles) list.push({ origin: AUTHOR, sheet: parsed(text) });
    for (const style of doc.querySelectorAll('style')) list.push({ origin: AUTHOR, sheet: parsed(style.textContent) });
    for (const sheet of doc.adoptedStyleSheets ?? []) if (!sheet.disabled) list.push({ origin: AUTHOR, sheet: parsedSheet(sheet) });
    const was = this._sheets;
    const screen = JSON.stringify(this.media);
    const same = was && was.screen === screen && was.list.length === list.length && was.list.every((one, i) => one.sheet === list[i].sheet && one.origin === list[i].origin);
    this._sheets = same ? { ...was, epoch: this.epoch } : { epoch: this.epoch, list, screen, index: null };
    this._shadowIndexes = new WeakMap();
    return this._sheets.list;
  }

  _documentIndex() {
    const list = this._documentSheets();
    return (this._sheets.index ??= indexRules(list, this.media));
  }

  /** The rules of a shadow root's own sheets: for what's in it, or (`:host`) for its host. */
  _shadowIndex(root, host) {
    const document = this._documentIndex();
    let found = this._shadowIndexes.get(root);
    if (!found) this._shadowIndexes.set(root, (found = {}));
    return host
      ? (found.host ??= indexRules(shadowSheets(root).map(({ origin, sheet }) => ({ origin, sheet, hostOf: root.host })), this.media, document))
      : (found.inner ??= indexRules(shadowSheets(root), this.media, document));
  }

  /** The rules that match `element` (or its `pseudo`), in no order. */
  _matching(element, parent, pseudo, starting) {
    const root = element.getRootNode();
    const indexes = [this._documentIndex()];
    if (root.nodeType === 11 && root.host) indexes.push(this._shadowIndex(root, false));
    // The host's own shadow sheets style it through :host.
    if (element._shadowRoot) indexes.push(this._shadowIndex(element._shadowRoot, true));
    const keys = keysOf(element);
    const matched = [];
    let above = null; // keysAbove(element), once a rule asks
    for (const index of indexes) {
      const rules = index[pseudo ?? 'element'];
      if (!rules.size) continue;
      for (const key of keys) {
        const list = rules.get(key);
        if (!list) continue;
        for (const entry of list) {
          const { rule, complex, shadow, hostOf } = entry;
          if (rule.starting && !starting) continue;
          if (complex.above) {
            above ??= keysAbove(element);
            if (!complex.above.every((key) => above.has(key))) continue;
          }
          let scope = null;
          if (rule.scope) {
            // A root no ancestor (nor the element) could be: no climbing to look for it.
            if (rule.scope.rootKeys) {
              above ??= keysAbove(element);
              if (!rule.scope.rootKeys.some((needs) => needs.every((key) => above.has(key) || keys.includes(key)))) continue;
            }
            scope = rule.scope.root ? closestMatching(element, rule.scope.root) : (shadow ?? null);
            if (rule.scope.root && !scope) continue;
          }
          if (!matchComplex(element, complex, { scope: scope ?? undefined, scopeRoot: scope ?? undefined, host: hostOf ?? shadow?.host, pseudoElement: pseudo })) continue;
          if (scope && rule.scope.limit && limited(element, scope, rule.scope.limit)) continue;
          if (rule.containers && !rule.containers.every((c) => this.containerMatches(c, parent))) continue;
          matched.push(entry);
        }
      }
    }
    return matched;
  }

  /** The `@keyframes` named `name` in force for `element`, or null: the last one defined wins. */
  keyframes(name, element) {
    const root = element.getRootNode();
    let found = null;
    for (const { sheet } of this.sheetsFor(root)) found = sheet.keyframes?.get(name) ?? found;
    return found;
  }

  compute(element, parent, { pseudo = null, starting = false } = {}) {
    const matched = this._matching(element, parent, pseudo, starting);
    // No rule gives it `content`: no ::before or ::after, and no style to work out.
    if (pseudo && !matched.some((m) => m.rule.generates)) return null;
    // No @starting-style for it: nowhere for a first transition to start from.
    if (starting && !matched.some((m) => m.rule.starting)) return null;
    const style = pseudo ? null : element._attr('style');

    // Elements under one parent that match the same rules have the same style (a list's rows and
    // their cells): worked out once.
    const key = parent ? `${matched.map((m) => m.id).join()}|${pseudo ?? ''}|${style ?? ''}` : null;
    const shared = key !== null ? parent.styled.get(key) : undefined;
    if (shared) return { ...shared, element, parent, width: undefined };

    // Declarations in increasing priority, so a later one overrides an earlier.
    const declarations = [];
    for (const m of matched) {
      for (const [name, value, important] of m.rule.declarations) {
        declarations.push({ name, value, important, origin: m.origin, layer: m.layer, specificity: m.complex.specificity, order: m.order, inline: false });
      }
    }
    if (style) {
      let k = 0;
      for (const [name, value, important] of parseDeclarations(style)) {
        declarations.push({ name, value, important, origin: AUTHOR, layer: Infinity, specificity: [1e3, 0, 0], order: 1e12 + k++, inline: true });
      }
    }
    declarations.sort(comparePriority);

    // Custom properties first (they inherit), then everything else with var() substituted.
    // (an element that sets none has its parent's, the same map).
    let custom = parent?.custom ?? new Map();
    if (declarations.some((d) => d.name.startsWith('--'))) custom = new Map(custom);
    for (const d of declarations) {
      if (!d.name.startsWith('--')) continue;
      if (d.value === 'initial') custom.delete(d.name);
      else if (d.value === 'inherit') { if (parent?.custom.has(d.name)) custom.set(d.name, parent.custom.get(d.name)); }
      else custom.set(d.name, d.value);
    }
    const values = new Map();
    const own = new Set(); // longhands this element declares itself
    if (parent) for (const [name, value] of (parent.inherited ??= [...parent.values].filter(([name]) => INHERITED.has(name)))) values.set(name, value);
    for (const d of declarations) {
      if (d.name.startsWith('--')) continue;
      const substituted = substituteVars(d.value, custom);
      if (substituted === null) {
        // Invalid at computed-value time: inherited properties inherit, others are unset.
        for (const [longhand] of longhands(d.name, 'unset')) {
          if (INHERITED.has(longhand) && parent?.values.has(longhand)) values.set(longhand, parent.values.get(longhand));
          else values.delete(longhand);
        }
        continue;
      }
      for (const [longhand, value] of longhands(d.name, substituted.trim())) {
        if (value === 'inherit' || (value === 'unset' && INHERITED.has(longhand))) {
          if (parent?.values.has(longhand)) values.set(longhand, parent.values.get(longhand));
          else values.delete(longhand);
        } else if (value === 'initial' || value === 'unset' || value === 'revert' || value === 'revert-layer') { values.delete(longhand); own.delete(longhand); }
        else { values.set(longhand, value); own.add(longhand); }
      }
    }

    // Container units (`cqw`, `cqi`, `cqh`, `cqb`, `cqmin`, `cqmax`): a hundredth of the nearest
    // query container's width or height (the small viewport's when there's none), as pixels.
    for (const name of own) {
      const value = values.get(name);
      // (Declared and then taken back, `width: inherit` with nothing to inherit: there's no value.)
      if (typeof value !== 'string' || !value.includes('cq') || !/\dcq(w|h|i|b|min|max)\b/.test(value)) continue;
      const size = this.containerSize(parent);
      values.set(name, value.replace(/(-?[\d.]+)cq(w|h|i|b|min|max)\b/g, (_, n, unit) => {
        const of = unit === 'w' || unit === 'i' ? size.width : unit === 'h' || unit === 'b' ? size.height : unit === 'min' ? Math.min(size.width, size.height) : Math.max(size.width, size.height);
        return `${Math.round(Number(n) * of) / 100}px`;
      }));
    }

    // Font size, in pixels: em and % are the parent's.
    const parentSize = parent?.fontSize ?? this.rootFontSize;
    let fontSize = parentSize;
    if (own.has('font-size')) fontSize = fontSizePx(values.get('font-size'), parentSize, this);
    if (element.localName === 'html' && !pseudo) this.rootFontSize = fontSize;

    const parentColor = parent?.color ?? [0, 0, 0, 1];
    const colorValue = values.get('color');
    const color = colorValue ? parseColor(colorValue, parentColor) ?? parentColor : parentColor;
    // `styled`, the styles of its children by the rules they match, is shared with the elements
    // that share this one: their children have the same parent style too.
    const computed = { values, custom, fontSize, color, element, own, parent, styled: new Map() };
    if (key !== null) parent.styled.set(key, computed);
    return computed;
  }

  /**
   * Whether a container query holds: against the nearest ancestor that is a query container
   * (of that name, if it names one), at its laid-out width once the renderer has measured it
   * and an estimate until then.
   */
  containerMatches({ name, query }, parent) {
    for (let at = parent; at; at = at.parent) {
      const type = at.values.get('container-type');
      if (!type || type === 'normal') continue;
      if (name && !(at.values.get('container-name') ?? '').split(/\s+/).includes(name)) continue;
      // (Its width is asked for by every container rule under it: worked out once for each layout.)
      const laidOut = at.element._layout ?? null;
      if (at.width?.laidOut !== laidOut) at.width = { laidOut, is: this.widthOf(at) };
      const width = at.width.is;
      at.element._containerWidth = width;
      return evaluateMedia(query.replace(/inline-size/g, 'width').replace(/block-size/g, 'height'), { width, height: this.media.height, dark: this.media.dark });
    }
    return false;
  }

  /** The size container units are a hundredth of: the nearest query container's, or the screen's. */
  containerSize(parent) {
    for (let at = parent; at; at = at.parent) {
      const type = at.values.get('container-type');
      if (!type || type === 'normal') continue;
      const laidOut = at.element._layout;
      return { width: this.widthOf(at), height: type === 'size' && laidOut?.height ? laidOut.height : this.media.height };
    }
    return { width: this.media.width, height: this.media.height };
  }

  /** An element's content width: as laid out, or estimated from the screen and the boxes around it. */
  widthOf(computed) {
    const measured = computed.element._layout?.width;
    if (measured) return measured - this.inset(computed);
    const context = { fontSize: computed.fontSize, rootFontSize: this.rootFontSize, width: this.media.width, height: this.media.height };
    const own = length(computed.values.get('width') ?? 'auto', context);
    const outer = computed.parent ? this.widthOf(computed.parent) : this.media.width;
    let width = typeof own === 'number' ? own : outer - this.margins(computed, context);
    const max = length(computed.values.get('max-width') ?? 'none', { ...context, percentOf: outer });
    if (typeof max === 'number') width = Math.min(width, max);
    return Math.max(0, width - this.inset(computed));
  }

  margins(computed, context) {
    const one = (name) => { const v = length(computed.values.get(name) ?? '0', context); return typeof v === 'number' ? v : 0; };
    return one('margin-left') + one('margin-right');
  }

  inset(computed) {
    const context = { fontSize: computed.fontSize, rootFontSize: this.rootFontSize, width: this.media.width, height: this.media.height };
    const one = (name) => { const v = length(computed.values.get(name) ?? '0', context); return typeof v === 'number' ? v : 0; };
    const border = (side) => ((computed.values.get(`border-${side}-style`) ?? 'none') === 'none' ? 0 : one(`border-${side}-width`));
    return one('padding-left') + one('padding-right') + border('left') + border('right');
  }
}

function shadowSheets(root) {
  const list = [];
  for (const sheet of root.adoptedStyleSheets ?? []) if (!sheet.disabled) list.push({ origin: AUTHOR, sheet: parsedSheet(sheet), shadow: root });
  for (const style of root.querySelectorAll?.('style') ?? []) list.push({ origin: AUTHOR, sheet: parsed(style.textContent), shadow: root });
  return list;
}

function comparePriority(a, b) {
  // Normal declarations: user agent < author; within author, layers in order then unlayered,
  // then specificity, then order. Important ones reverse origin and layer order and beat all
  // normal declarations.
  if (a.important !== b.important) return a.important ? 1 : -1;
  if (a.origin !== b.origin) return a.important ? b.origin - a.origin : a.origin - b.origin;
  if (a.inline !== b.inline) return a.inline ? 1 : -1;
  if (a.layer !== b.layer) return a.important ? b.layer - a.layer : a.layer - b.layer;
  const s = compareSpecificity(a.specificity, b.specificity);
  if (s !== 0) return s;
  return a.order - b.order;
}

function closestMatching(element, selector) {
  for (let at = element; at; at = at.parentNode ?? (at.nodeType === 11 ? at.host : null)) {
    if (at.nodeType === 1 && selector.some((c) => matchComplex(at, c, {}))) return at;
  }
  return null;
}

// Whether an element between `element` (inclusive) and the scope root matches the scope's limit.
function limited(element, root, limit) {
  for (let at = element; at && at !== root; at = at.parentNode) {
    if (at.nodeType === 1 && limit.some((c) => matchComplex(at, c, { scope: root }))) return true;
  }
  return false;
}

const KEYWORD_SIZES = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };
function fontSizePx(value, parentSize, engine) {
  const v = value.trim().toLowerCase();
  if (KEYWORD_SIZES[v]) return KEYWORD_SIZES[v];
  if (v === 'smaller') return parentSize / 1.2;
  if (v === 'larger') return parentSize * 1.2;
  const px = length(v, { fontSize: parentSize, rootFontSize: engine.rootFontSize, percentOf: parentSize, width: engine.media.width, height: engine.media.height });
  return typeof px === 'number' && px >= 0 ? px : parentSize;
}
