// A CSS selector engine for the native DOM: querySelector, matches and closest, and the style
// engine's rule matching. It covers what components' stylesheets and scripts use: type, class, id
// and attribute selectors, the four combinators, :not/:is/:where/:has, the structural and form
// pseudo-classes, :scope, :host and :state(). Pseudo-elements and `:hover` and `:active` match
// while a finger is on the element.

const cache = new Map();

/** Parse a selector list into `[{ compounds, combinators, specificity }]`, cached by text. */
export function parseSelector(text) {
  let parsed = cache.get(text);
  if (parsed === undefined) {
    parsed = new Parser(text).list();
    if (cache.size > 2000) cache.clear();
    cache.set(text, parsed);
  }
  return parsed;
}

class Parser {
  constructor(text) {
    this.text = text;
    this.at = 0;
  }
  peek() { return this.text[this.at]; }
  space() {
    const start = this.at;
    while (this.at < this.text.length && /\s/.test(this.text[this.at])) this.at++;
    return this.at > start;
  }
  name() {
    let out = '';
    while (this.at < this.text.length) {
      const c = this.text[this.at];
      if (c === '\\') { out += this.text[this.at + 1] ?? ''; this.at += 2; continue; }
      if (/[\w\- -￿]/.test(c)) { out += c; this.at++; continue; }
      break;
    }
    return out;
  }
  until(close) {
    // The text up to the matching `close`, minding nested parentheses and quotes.
    let depth = 0;
    let quote = null;
    const start = this.at;
    while (this.at < this.text.length) {
      const c = this.text[this.at];
      if (quote) { if (c === '\\') this.at++; else if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') { if (depth === 0 && close === ')') break; depth--; }
      else if (c === ']' && close === ']' && depth === 0) break;
      this.at++;
    }
    const inner = this.text.slice(start, this.at);
    this.at++;
    return inner;
  }
  list() {
    const selectors = [];
    for (;;) {
      this.space();
      selectors.push(this.complex());
      this.space();
      if (this.peek() === ',') { this.at++; continue; }
      if (this.at >= this.text.length || this.peek() === ')') break;
      throw new SyntaxError(`unsupported selector: ${this.text}`);
    }
    return selectors;
  }
  complex() {
    const compounds = [this.compound()];
    const combinators = [];
    for (;;) {
      const spaced = this.space();
      const c = this.peek();
      if (c === '>' || c === '+' || c === '~') {
        this.at++;
        this.space();
        combinators.push(c);
      } else if (spaced && c !== undefined && c !== ',' && c !== ')') {
        combinators.push(' ');
      } else break;
      compounds.push(this.compound());
    }
    const specificity = [0, 0, 0];
    for (const compound of compounds) add(specificity, compound.specificity);
    return { compounds, combinators, specificity };
  }
  compound() {
    const tests = [];
    const specificity = [0, 0, 0];
    let pseudoElement = null;
    if (this.peek() === '*') this.at++;
    else if (this.peek() === '&') { this.at++; tests.push({ kind: 'scope' }); }
    else {
      const tag = this.name();
      if (tag) { tests.push({ kind: 'tag', name: tag.toLowerCase() }); specificity[2]++; }
    }
    for (;;) {
      const c = this.peek();
      if (c === '.') { this.at++; tests.push({ kind: 'class', name: this.name() }); specificity[1]++; }
      else if (c === '#') { this.at++; tests.push({ kind: 'id', name: this.name() }); specificity[0]++; }
      else if (c === '[') {
        this.at++;
        tests.push(attribute(this.until(']')));
        specificity[1]++;
      } else if (c === ':') {
        this.at++;
        const element = this.peek() === ':';
        if (element) this.at++;
        const name = this.name().toLowerCase();
        let arg = null;
        if (this.peek() === '(') { this.at++; arg = this.until(')'); }
        if (element || ['before', 'after', 'placeholder', 'marker', 'selection', 'backdrop', 'first-line', 'first-letter'].includes(name)) {
          pseudoElement = name;
          specificity[2]++;
          continue;
        }
        const test = pseudo(name, arg);
        tests.push(test);
        if (name === 'where') {} else if (test.list) add(specificity, maxSpecificity(test.list));
        else if (name === 'host' || name === 'scope' ) specificity[1]++;
        else specificity[1]++;
      } else break;
    }
    return { tests, specificity, pseudoElement };
  }
}

function attribute(text) {
  const match = /^\s*([\w\-:]+)\s*(?:([~|^$*]?=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s\]]+))\s*(i|s)?)?\s*$/.exec(text);
  if (!match) throw new SyntaxError(`unsupported attribute selector: [${text}]`);
  const value = match[3] ?? match[4] ?? match[5];
  return { kind: 'attr', name: match[1].toLowerCase(), op: match[2] ?? null, value: value?.replace(/\\(.)/g, '$1'), insensitive: match[6] === 'i' };
}

function pseudo(name, arg) {
  switch (name) {
    case 'not': case 'is': case 'where': case 'matches': case 'has':
      return { kind: name === 'matches' ? 'is' : name, list: name === 'has' ? relative(arg) : parseSelector(arg) };
    case 'host':
      return { kind: 'host', list: arg ? parseSelector(arg) : null };
    case 'nth-child': case 'nth-last-child': case 'nth-of-type': case 'nth-last-of-type': {
      const [formula, of] = arg.split(/\s+of\s+/);
      return { kind: name, nth: nth(formula), list: of ? parseSelector(of) : null };
    }
    case 'state':
      return { kind: 'state', name: arg.trim() };
    case 'lang': case 'dir':
      return { kind: 'never' };
    default:
      return { kind: name };
  }
}

/** Split on the commas that aren't inside brackets or quotes. */
function splitTop(text) {
  const out = [''];
  let depth = 0;
  let quote = null;
  for (const c of text) {
    if (quote) { if (c === quote) quote = null; } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0 && !quote) out.push(''); else out[out.length - 1] += c;
  }
  return out;
}

// `:has(> .x)`: the argument is relative to the element.
function relative(text) {
  return splitTop(text).map((part) => {
    const trimmed = part.trim();
    const combinator = /^[>+~]/.test(trimmed) ? trimmed[0] : ' ';
    const rest = combinator === ' ' ? trimmed : trimmed.slice(1);
    return { combinator, selector: parseSelector(rest)[0] };
  });
}

function nth(text) {
  const t = text.replace(/\s+/g, '').toLowerCase();
  if (t === 'odd') return [2, 1];
  if (t === 'even') return [2, 0];
  const match = /^([+-]?\d*)n([+-]\d+)?$/.exec(t);
  if (match) {
    const a = match[1] === '' || match[1] === '+' ? 1 : match[1] === '-' ? -1 : Number(match[1]);
    return [a, Number(match[2] ?? 0)];
  }
  return [0, Number(t)];
}

const add = (into, from) => { into[0] += from[0]; into[1] += from[1]; into[2] += from[2]; };
const maxSpecificity = (list) => list.map((s) => (s.selector ?? s).specificity).reduce((best, s) => (compareSpecificity(s, best) > 0 ? s : best), [0, 0, 0]);
export const compareSpecificity = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

const asksInside = (test) => test.kind === 'has' || (test.list ?? []).some((c) => c.compounds?.some((compound) => compound.tests.some(asksInside)));
const asksPress = (test) => test.kind === 'active' || test.kind === 'hover' || (test.list ?? []).some((c) => (c.compounds ?? []).some((compound) => compound.tests.some(asksPress)));
const BY_PLACE = /^(first|last|only|nth)-|^empty$/;
const asksPlace = (test) => BY_PLACE.test(test.kind) || (test.list ?? []).some((c) => (c.compounds ?? []).some((compound) => compound.tests.some(asksPlace)) || (c.combinators ?? []).some((x) => x === '+' || x === '~'));

/**
 * The elements a selector asks their place among their siblings (`:first-child`, `a + b`, `:empty`):
 * one coming or going can restyle them. Each as a selector of the rest that's asked of it: an
 * element that doesn't match that needn't be styled again.
 */
export function dependents(complex) {
  const place = [];
  complex.compounds.forEach((compound, i) => {
    if (!compound.tests.some(asksPlace) && complex.combinators[i - 1] !== '+' && complex.combinators[i - 1] !== '~') return;
    const tests = compound.tests.filter((test) => !asksInside(test) && !asksPlace(test) && test.kind !== 'scope');
    place.push({ compounds: [{ tests, pseudoElement: null }], combinators: [], specificity: [0, 0, 0] });
  });
  return place;
}

/** The elements a selector asks whether they're pressed (`:active`, `:hover`), as `dependents` gives its. */
const asksFocusWithin = (test) => test.kind === 'focus-within' || (test.list ?? []).some((c) => (c.compounds ?? []).some((compound) => compound.tests.some(asksFocusWithin)));

/** The compounds of a selector that ask `:focus-within`, as selectors of the rest asked of them. */
export function focusWithins(complex) {
  return complex.compounds.filter((compound) => compound.tests.some(asksFocusWithin)).map((compound) => ({
    compounds: [{ tests: compound.tests.filter((test) => !asksInside(test) && !asksPlace(test) && !asksPress(test) && !asksFocusWithin(test) && test.kind !== 'scope'), pseudoElement: null }], combinators: [], specificity: [0, 0, 0],
  }));
}

export function pressables(complex) {
  return complex.compounds.filter((compound) => compound.tests.some(asksPress)).map((compound) => ({
    compounds: [{ tests: compound.tests.filter((test) => !asksInside(test) && !asksPlace(test) && !asksPress(test) && test.kind !== 'scope'), pseudoElement: null }], combinators: [], specificity: [0, 0, 0],
  }));
}

// ---- matching --------------------------------------------------------------------------------

const parentElement = (node) => {
  const parent = node.parentNode;
  return parent && parent.nodeType === 1 ? parent : null;
};
const elementSiblings = (element) => {
  const parent = element.parentNode;
  return parent ? parent.childNodes.filter((n) => n.nodeType === 1) : [element];
};

/**
 * Whether `element` matches `selector` (text or parsed). `context.scope` is the element `:scope`
 * means (and, for `@scope (x) to (y)`, the root the match must stay under); `context.host` is the
 * shadow host `:host` means.
 */
export function matches(element, selector, context = {}) {
  const list = typeof selector === 'string' ? parseSelector(selector) : selector;
  return list.some((complex) => matchComplex(element, complex, context));
}

export function matchComplex(element, complex, context) {
  const { compounds, combinators } = complex;
  // A pseudo-element belongs to the subject: `a::before` matches only when its ::before is asked
  // for, and `a` only when the element itself is.
  if ((compounds[compounds.length - 1].pseudoElement ?? null) !== (context.pseudoElement ?? null)) return false;
  return matchFrom(element, compounds, combinators, compounds.length - 1, context);
}

function matchFrom(element, compounds, combinators, index, context) {
  if (!matchCompound(element, compounds[index], context)) return false;
  if (index === 0) return true;
  const combinator = combinators[index - 1];
  const bound = context.scopeRoot ?? null;
  if (combinator === '>') {
    const parent = parentElement(element) ?? hostOf(element, context);
    return !!parent && withinScope(parent, bound) && matchFrom(parent, compounds, combinators, index - 1, context);
  }
  if (combinator === ' ') {
    for (let up = parentElement(element) ?? hostOf(element, context); up; up = parentElement(up) ?? hostOf(up, context)) {
      if (!withinScope(up, bound)) return false;
      if (matchFrom(up, compounds, combinators, index - 1, context)) return true;
    }
    return false;
  }
  const siblings = elementSiblings(element);
  const at = siblings.indexOf(element);
  if (combinator === '+') return at > 0 && matchFrom(siblings[at - 1], compounds, combinators, index - 1, context);
  for (let i = at - 1; i >= 0; i--) if (matchFrom(siblings[i], compounds, combinators, index - 1, context)) return true;
  return false;
}

// In a shadow root's stylesheet, a selector climbs from the root's top elements to the host.
function hostOf(element, context) {
  if (!context.host) return null;
  const parent = element.parentNode;
  return parent && parent.nodeType === 11 && parent.host === context.host ? context.host : null;
}

// `@scope (root)`: matching never climbs past the scope root's own parent.
function withinScope(element, root) {
  if (!root) return true;
  for (let up = element; up; up = up.parentNode) if (up === root) return true;
  return false;
}

const NO_CLASSES = new Set();
/** An element's classes as a set, split again only when its class attribute changes. */
export function classesOf(element) {
  const text = element._attr('class');
  if (!text) return NO_CLASSES;
  if (element._classText !== text) {
    element._classText = text;
    element._classSet = new Set(text.split(/\s+/).filter(Boolean));
  }
  return element._classSet;
}

function matchCompound(element, compound, context) {
  for (const test of compound.tests) if (!matchTest(element, test, context)) return false;
  return true;
}

function matchTest(element, test, context) {
  switch (test.kind) {
    case 'tag': return element.localName === test.name;
    case 'class': return classesOf(element).has(test.name);
    case 'id': return element._attr('id') === test.name;
    case 'attr': return matchAttribute(element, test);
    case 'not': return !test.list.some((c) => matchComplex(element, c, { ...context, scopeRoot: null, pseudoElement: null }));
    case 'is': case 'where': return test.list.some((c) => matchComplex(element, c, { ...context, pseudoElement: null }));
    case 'has': {
      const found = has(element, test, context);
      // Kept, to tell when a change inside the element changes the answer.
      (element._has ??= new Map()).set(test, { found, context });
      return found;
    }
    case 'scope': return context.scope ? element === context.scope : element === element.ownerDocument?.documentElement;
    case 'root': return element === element.ownerDocument?.documentElement;
    case 'host': return element === context.host && (!test.list || matches(element, test.list, {}));
    case 'state': return !!element._states?.has(test.name);
    case 'defined': return !element.localName.includes('-') || !!element._upgraded;
    case 'first-child': return elementSiblings(element)[0] === element;
    case 'last-child': { const s = elementSiblings(element); return s[s.length - 1] === element; }
    case 'only-child': return elementSiblings(element).length === 1;
    case 'first-of-type': return elementSiblings(element).find((e) => e.localName === element.localName) === element;
    case 'last-of-type': { const s = elementSiblings(element).filter((e) => e.localName === element.localName); return s[s.length - 1] === element; }
    case 'only-of-type': return elementSiblings(element).filter((e) => e.localName === element.localName).length === 1;
    case 'nth-child': case 'nth-last-child': case 'nth-of-type': case 'nth-last-of-type': {
      let siblings = elementSiblings(element);
      if (test.kind.endsWith('of-type')) siblings = siblings.filter((e) => e.localName === element.localName);
      if (test.list) siblings = siblings.filter((e) => matches(e, test.list, context));
      if (test.kind.includes('last')) siblings = siblings.slice().reverse();
      const position = siblings.indexOf(element) + 1;
      if (position === 0) return false;
      const [a, b] = test.nth;
      return a === 0 ? position === b : (position - b) / a >= 0 && (position - b) % a === 0;
    }
    case 'empty': return element.childNodes.every((n) => n.nodeType === 8 || n.nodeType === 7 || (n.nodeType === 3 && n.data === ''));
    case 'checked': return !!element.checked || (element.localName === 'option' && !!element.selected);
    case 'disabled': return isDisabled(element);
    case 'enabled': return ['input', 'button', 'select', 'textarea', 'option', 'fieldset'].includes(element.localName) && !isDisabled(element);
    case 'required': return element.hasAttribute('required');
    case 'optional': return ['input', 'select', 'textarea'].includes(element.localName) && !element.hasAttribute('required');
    case 'read-only': return element.hasAttribute('readonly');
    case 'placeholder-shown': return element.hasAttribute('placeholder') && !element.value;
    case 'invalid': case 'user-invalid': return typeof element.checkValidity === 'function' && element.localName !== 'form' && !element.validity?.valid;
    case 'valid': case 'user-valid': return typeof element.checkValidity === 'function' && !!element.validity?.valid;
    case 'focus': case 'focus-visible': return element.ownerDocument?.activeElement === element;
    case 'focus-within': { const active = element.ownerDocument?.activeElement; return !!active && element.contains(active); }
    case 'open': return element.hasAttribute('open');
    case 'popover-open': return !!element._popoverOpen;
    case 'modal': return !!element._modal && element.hasAttribute('open');
    case 'link': case 'any-link': return element.localName === 'a' && element.hasAttribute('href');
    // While a finger is on it. (A browser on a phone does the same, and keeps :hover after.)
    case 'active': case 'hover': return !!element._pressed;
    default: return false; // :visited, :target, :never …
  }
}

const has = (element, test, context) => test.list.some(({ combinator, selector }) => hasMatch(element, combinator, selector, { ...context, pseudoElement: null }));

/** Whether a `:has()` asked of `element` would be answered otherwise now. */
export function hasChanged(element) {
  for (const [test, { found, context }] of element._has ?? []) if (has(element, test, context) !== found) return true;
  return false;
}

function hasMatch(element, combinator, selector, context) {
  if (combinator === '>') return element.childNodes.some((c) => c.nodeType === 1 && matchComplex(c, selector, context));
  if (combinator === '+' || combinator === '~') {
    const siblings = elementSiblings(element);
    const rest = siblings.slice(siblings.indexOf(element) + 1);
    return combinator === '+' ? !!rest[0] && matchComplex(rest[0], selector, context) : rest.some((s) => matchComplex(s, selector, context));
  }
  const stack = [...element.childNodes];
  while (stack.length) {
    const node = stack.shift();
    if (node.nodeType !== 1) continue;
    if (matchComplex(node, selector, context)) return true;
    stack.unshift(...node.childNodes);
  }
  return false;
}

function isDisabled(element) {
  if (!['input', 'button', 'select', 'textarea', 'option', 'fieldset', 'optgroup'].includes(element.localName) && !element._formAssociated) return false;
  if (element.hasAttribute('disabled')) return true;
  for (let up = element.parentNode; up && up.nodeType === 1; up = up.parentNode) {
    if (up.localName === 'fieldset' && up.hasAttribute('disabled')) return true;
  }
  return false;
}

function matchAttribute(element, test) {
  const actual = element._attr(test.name);
  if (actual === null) return false;
  if (!test.op) return true;
  const a = test.insensitive ? actual.toLowerCase() : actual;
  const v = test.insensitive ? test.value.toLowerCase() : test.value;
  switch (test.op) {
    case '=': return a === v;
    case '~=': return a.split(/\s+/).includes(v);
    case '|=': return a === v || a.startsWith(`${v}-`);
    case '^=': return v !== '' && a.startsWith(v);
    case '$=': return v !== '' && a.endsWith(v);
    case '*=': return v !== '' && a.includes(v);
    default: return false;
  }
}

/** Every element under `root` (not `root` itself) matching `selector`, in document order. */
export function querySelectorAll(root, selector) {
  const list = parseSelector(selector);
  const scope = root.nodeType === 1 ? root : null;
  const out = [];
  const visit = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      if (list.some((c) => matchComplex(child, c, { scope }))) out.push(child);
      visit(child);
      if (child.localName === 'template') {} // a template's content is its own fragment
    }
  };
  visit(root);
  return out;
}
