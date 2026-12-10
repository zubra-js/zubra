// The cascade: the stylesheets components adopt (and any the app gives), matched against the
// native DOM, sorted by origin, importance, layer, specificity and order, with custom
// properties, inheritance and font sizes resolved — the computed values the renderer converts to
// React Native styles.

import { flushStyles } from './motion.js';
import { parseStylesheet } from './css.js';
import { expand, INHERITED } from './shorthands.js';
import { substituteVars, parseColor, length } from './values.js';
import { matchComplex, compareSpecificity } from '../dom/selectors.js';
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
button, input, select, textarea { font-size: 13.333px; color: fieldtext; }
button, input[type="submit"], input[type="reset"], input[type="button"] { padding: 1px 6px; border: 2px outset buttonface; border-color: #767676; border-width: 1px; border-radius: 2px; background-color: buttonface; color: buttontext; text-align: center; }
input, textarea, select { padding: 1px 2px; border: 1px solid #767676; border-radius: 2px; background-color: field; }
input[type="checkbox"], input[type="radio"] { margin: 3px; padding: 0; border: none; background-color: transparent; }
input[type="hidden"] { display: none; }
textarea { white-space: pre-wrap; }
img, svg, video, canvas, iframe { display: inline-block; }
summary { display: block; }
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
    // An index by the rule's subject: id, class or tag, or '*' for the rest.
    found.index = new Map();
    for (const rule of found.rules) {
      for (const complex of rule.selector) {
        const subject = complex.compounds[complex.compounds.length - 1];
        const key = keyOf(subject);
        let list = found.index.get(key);
        if (!list) found.index.set(key, (list = []));
        list.push({ rule, complex });
        // Which elements can have a ::before or ::after: the keys of those rules' subjects.
        if (subject.pseudoElement === 'before' || subject.pseudoElement === 'after') (found.pseudoKeys ??= new Set()).add(key);
      }
    }
    if (parsedCache.size > 200) parsedCache.clear();
    parsedCache.set(text, found);
  }
  return found;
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

function candidates(sheet, element) {
  const out = [];
  const push = (key) => { const list = sheet.index.get(key); if (list) out.push(...list); };
  push('*');
  push(element.localName);
  const id = element.getAttribute('id');
  if (id) push(`#${id}`);
  const cls = element.getAttribute('class');
  if (cls) for (const name of new Set(cls.split(/\s+/).filter(Boolean))) push(`.${name}`);
  return out;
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
    return this.sheetsFor(this.document).some(({ sheet }) => sheet.rules.some((rule) => rule.starting));
  }

  /** The sheets in force for elements in `root` (the document or a shadow root), in order. */
  sheetsFor(root) {
    // The document's sheets change only with the epoch (a page shown, a component's sheet
    // adopted): looked up once per epoch, not once per element.
    if (this._sheets?.epoch === this.epoch && this._sheets.root === root) return this._sheets.list;
    const list = this._collectSheets(root);
    this._sheets = { epoch: this.epoch, root, list };
    return list;
  }

  /** Whether any stylesheet could give `element` a ::before or ::after. */
  mayHavePseudo(element) {
    const keys = [];
    for (const { sheet } of this.sheetsFor(this.document)) if (sheet.pseudoKeys) keys.push(sheet.pseudoKeys);
    if (!keys.length) return false;
    const has = (key) => keys.some((set) => set.has(key));
    if (has('*') || has(element.localName)) return true;
    const id = element.getAttribute('id');
    if (id && has(`#${id}`)) return true;
    const cls = element.getAttribute('class');
    return !!cls && cls.split(/\s+/).some((name) => name && has(`.${name}`));
  }

  _collectSheets(root) {
    const sheets = [{ origin: UA, sheet: parsed(USER_AGENT_CSS) }];
    for (const text of this.appStyles) sheets.push({ origin: AUTHOR, sheet: parsed(text) });
    const doc = this.document;
    for (const style of doc.querySelectorAll('style')) sheets.push({ origin: AUTHOR, sheet: parsed(style.textContent) });
    for (const sheet of doc.adoptedStyleSheets ?? []) if (!sheet.disabled) sheets.push({ origin: AUTHOR, sheet: parsed(sheet._cssText ?? '') });
    if (root && root !== doc) {
      for (const sheet of root.adoptedStyleSheets ?? []) if (!sheet.disabled) sheets.push({ origin: AUTHOR, sheet: parsed(sheet._cssText ?? ''), shadow: root });
      for (const style of root.querySelectorAll?.('style') ?? []) sheets.push({ origin: AUTHOR, sheet: parsed(style.textContent), shadow: root });
    }
    return sheets;
  }

  /**
   * The computed style of `element`, given its parent's (null at the top): `{ values, custom,
   * fontSize, color }`, where `values` maps longhand properties to their substituted values.
   */
  /** The `@keyframes` named `name` in force for `element`, or null: the last one defined wins. */
  keyframes(name, element) {
    const root = element.getRootNode();
    let found = null;
    for (const { sheet } of this.sheetsFor(root.nodeType === 11 ? root : this.document)) found = sheet.keyframes?.get(name) ?? found;
    return found;
  }

  compute(element, parent, { pseudo = null, starting = false } = {}) {
    const root = element.getRootNode();
    const sheets = this.sheetsFor(root.nodeType === 11 ? root : this.document);
    // The host's own shadow sheets style it through :host.
    if (element._shadowRoot) {
      for (const sheet of element._shadowRoot.adoptedStyleSheets ?? []) sheets.push({ origin: AUTHOR, sheet: parsed(sheet._cssText ?? ''), hostOf: element });
    }
    const layerOrder = [];
    for (const { sheet } of sheets) for (const layer of sheet.layers) if (!layerOrder.includes(layer)) layerOrder.push(layer);
    const rank = (layer) => {
      if (layer === null) return Infinity;
      // A sublayer sorts with (before) its parent: compare by the full path's first occurrence.
      const at = layerOrder.indexOf(layer);
      return at === -1 ? layerOrder.length : at;
    };

    const matched = [];
    sheets.forEach(({ origin, sheet, shadow, hostOf }, sheetIndex) => {
      for (const { rule, complex } of candidates(sheet, element)) {
        if (rule.media.length && !rule.media.every((q) => evaluateMedia(q, this.media))) continue;
        if (rule.containers && !rule.containers.every((c) => this.containerMatches(c, parent))) continue;
        if (!rule.supports) continue;
        if (rule.starting && !starting) continue;
        let scope = null;
        if (rule.scope) {
          scope = rule.scope.root ? closestMatching(element, rule.scope.root) : (shadow ?? null);
          if (rule.scope.root && !scope) continue;
          if (rule.scope.limit && scope && limited(element, scope, rule.scope.limit)) continue;
        }
        const context = { scope: scope ?? undefined, scopeRoot: scope ?? undefined, host: hostOf ?? shadow?.host, pseudoElement: pseudo };
        if (!matchComplex(element, complex, context)) continue;
        matched.push({ rule, origin, specificity: complex.specificity, layer: rank(rule.layer), order: sheetIndex * 1e6 + rule.order });
      }
    });

    // Declarations in increasing priority, so a later one overrides an earlier.
    const declarations = [];
    for (const m of matched) {
      for (const [name, value, important] of m.rule.declarations) {
        declarations.push({ name, value, important, origin: m.origin, layer: m.layer, specificity: m.specificity, order: m.order, inline: false });
      }
    }
    const inline = pseudo ? null : element.getAttribute('style');
    if (inline) {
      let k = 0;
      for (const [name, value, important] of parseDeclarations(inline)) {
        declarations.push({ name, value, important, origin: AUTHOR, layer: Infinity, specificity: [1e3, 0, 0], order: 1e12 + k++, inline: true });
      }
    }
    declarations.sort(comparePriority);

    // Custom properties first (they inherit), then everything else with var() substituted.
    const custom = new Map(parent?.custom ?? []);
    for (const d of declarations) {
      if (!d.name.startsWith('--')) continue;
      if (d.value === 'initial') custom.delete(d.name);
      else if (d.value === 'inherit') { if (parent?.custom.has(d.name)) custom.set(d.name, parent.custom.get(d.name)); }
      else custom.set(d.name, d.value);
    }
    const values = new Map();
    const own = new Set(); // longhands this element declares itself
    if (parent) for (const [name, value] of parent.values) if (INHERITED.has(name)) values.set(name, value);
    for (const d of declarations) {
      if (d.name.startsWith('--')) continue;
      const substituted = substituteVars(d.value, custom);
      if (substituted === null) {
        // Invalid at computed-value time: inherited properties inherit, others are unset.
        for (const [longhand] of expand(d.name, 'unset')) {
          if (INHERITED.has(longhand) && parent?.values.has(longhand)) values.set(longhand, parent.values.get(longhand));
          else values.delete(longhand);
        }
        continue;
      }
      for (const [longhand, value] of expand(d.name, substituted.trim())) {
        if (value === 'inherit' || (value === 'unset' && INHERITED.has(longhand))) {
          if (parent?.values.has(longhand)) values.set(longhand, parent.values.get(longhand));
          else values.delete(longhand);
        } else if (value === 'initial' || value === 'unset' || value === 'revert' || value === 'revert-layer') { values.delete(longhand); own.delete(longhand); }
        else { values.set(longhand, value); own.add(longhand); }
      }
    }

    // Font size, in pixels: em and % are the parent's.
    const parentSize = parent?.fontSize ?? this.rootFontSize;
    let fontSize = parentSize;
    if (own.has('font-size')) fontSize = fontSizePx(values.get('font-size'), parentSize, this);
    if (element.localName === 'html' && !pseudo) this.rootFontSize = fontSize;

    const parentColor = parent?.color ?? [0, 0, 0, 1];
    const colorValue = values.get('color');
    const color = colorValue ? parseColor(colorValue, parentColor) ?? parentColor : parentColor;
    return { values, custom, fontSize, color, element, own, parent };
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
      const width = this.widthOf(at);
      at.element._containerWidth = width;
      return evaluateMedia(query.replace(/inline-size/g, 'width').replace(/block-size/g, 'height'), { width, height: this.media.height, dark: this.media.dark });
    }
    return false;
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
