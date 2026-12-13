// install(): give the JavaScript engine the browser globals @zubra/runtime and component scripts
// use — document, window, the node and event classes, customElements, location and history — all
// backed by the native DOM. On a phone this runs once, before any component module loads.

import * as canvas from './canvas.js';
import { installPush } from './push.js';
import * as nodes from './nodes.js';
import * as events from './events.js';

const { Document, Node, Element, HTMLElement, MutationObserver, NodeFilter, ElementInternals, formEntries } = nodes;

/** A FormData that also reads a form, as the browser's does (`new FormData(form, submitter)`). */
export class FormData {
  constructor(form, submitter) {
    this._entries = form ? formEntries(form, submitter ?? null).map(([k, v]) => [k, v]) : [];
  }
  append(name, value) { this._entries.push([String(name), value instanceof Object && 'uri' in value ? value : String(value)]); }
  set(name, value) {
    const key = String(name);
    const at = this._entries.findIndex(([k]) => k === key);
    const rest = this._entries.filter(([k]) => k !== key);
    if (at < 0) rest.push([key, String(value)]);
    else rest.splice(at, 0, [key, String(value)]);
    this._entries = rest;
  }
  get(name) { return this._entries.find(([k]) => k === name)?.[1] ?? null; }
  getAll(name) { return this._entries.filter(([k]) => k === name).map(([, v]) => v); }
  has(name) { return this._entries.some(([k]) => k === name); }
  delete(name) { this._entries = this._entries.filter(([k]) => k !== name); }
  entries() { return this._entries[Symbol.iterator](); }
  keys() { return this._entries.map(([k]) => k)[Symbol.iterator](); }
  values() { return this._entries.map(([, v]) => v)[Symbol.iterator](); }
  forEach(fn, self) { for (const [k, v] of this._entries) fn.call(self, v, k, this); }
  [Symbol.iterator]() { return this.entries(); }
  /** The body fetch sends: url-encoded text (files are not supported). */
  toString() { return new URLSearchParams(this._entries.map(([k, v]) => [k, String(v)])).toString(); }
}

/** Constructed stylesheets: the text is kept; the native style engine reads it. */
export class CSSStyleSheet {
  constructor(options = {}) {
    this._text = '';
    this.media = options.media ?? '';
    this.disabled = !!options.disabled;
    this.cssRules = [];
  }
  get _cssText() { return this._text; }
  replaceSync(text) { this._text = String(text); this._version = (this._version ?? 0) + 1; this._onChange?.(); }
  replace(text) { this.replaceSync(text); return Promise.resolve(this); }
  insertRule(rule, index = 0) { this._text += `\n${rule}`; this._onChange?.(); return index; }
  deleteRule() {}
}

class Location {
  // The address is kept as text and parsed when read: install() runs before Expo has put in
  // place a URL with the whole API, and nothing reads the location until the app starts.
  constructor(window, url) {
    this._window = window;
    this._href = String(url);
  }
  get _url() {
    if (this._parsed?.href !== this._href) this._parsed = { href: this._href, url: new URL(this._href) };
    return this._parsed.url;
  }
  get href() { return this._url.href; }
  set href(value) { this.assign(value); }
  get origin() { return this._url.origin; }
  get protocol() { return this._url.protocol; }
  get host() { return this._url.host; }
  get hostname() { return this._url.hostname; }
  get port() { return this._url.port; }
  get pathname() { return this._url.pathname; }
  set pathname(value) { const next = new URL(this._url.href); next.pathname = value; this.assign(next.href); }
  get search() { return this._url.search; }
  set search(value) { const next = new URL(this._url.href); next.search = value; this.assign(next.href); }
  get hash() { return this._url.hash; }
  set hash(value) { const next = new URL(this._url.href); next.hash = value; this._set(next.href); this._window.dispatchEvent(new events.Event('hashchange')); }
  _set(href) {
    this._href = new URL(href, this._href).href;
    this._window.document.URL = this._href;
  }
  assign(href) { this._window.document._navigate?.(new URL(href, this._url.href).href, { history: 'push' }); }
  replace(href) { this._window.document._navigate?.(new URL(href, this._url.href).href, { history: 'replace' }); }
  reload() { this._window.document._navigate?.(this._url.href, { history: 'replace', reload: true }); }
  toString() { return this.href; }
}

class History {
  constructor(window) {
    this._window = window;
    this._entries = [{ url: window.location._href, state: null }];
    this._at = 0;
    this.scrollRestoration = 'auto';
  }
  get length() { return this._entries.length; }
  get state() { return this._entries[this._at].state; }
  pushState(state, _title, url) {
    const href = url == null ? this._window.location.href : new URL(url, this._window.location.href).href;
    this._entries.splice(this._at + 1, Infinity, { url: href, state: structuredClone(state) });
    this._at++;
    this._window.location._set(href);
  }
  replaceState(state, _title, url) {
    const href = url == null ? this._window.location.href : new URL(url, this._window.location.href).href;
    this._entries[this._at] = { url: href, state: structuredClone(state) };
    this._window.location._set(href);
  }
  go(delta = 0) {
    const to = this._at + delta;
    if (delta === 0 || to < 0 || to >= this._entries.length) return;
    this._keepScroll();
    this._at = to;
    const entry = this._entries[to];
    this._window.location._set(entry.url);
    queueMicrotask(() => {
      const event = new events.Event('popstate');
      event.state = entry.state;
      this._window.dispatchEvent(event);
      this._window.document._traverse?.(entry.url);
    });
  }
  /** Where this page was scrolled to, for coming back to it. */
  _keepScroll(y = this._window.document._scroller?.at ?? 0) { this._entries[this._at].scroll = y; }
  get _scroll() { return this._entries[this._at].scroll ?? 0; }
  back() { this.go(-1); }
  forward() { this.go(1); }
  get canGoBack() { return this._at > 0; }
}

/** Web Storage, in memory: @zubra/native/storage keeps localStorage between launches. */
class Storage {
  #items = new Map();
  get length() { return this.#items.size; }
  key(index) { return [...this.#items.keys()][index] ?? null; }
  getItem(key) { return this.#items.has(String(key)) ? this.#items.get(String(key)) : null; }
  setItem(key, value) { this.#items.set(String(key), String(value)); this._onChange?.(); }
  removeItem(key) { if (this.#items.delete(String(key))) this._onChange?.(); }
  clear() { if (this.#items.size) { this.#items.clear(); this._onChange?.(); } }
  /** @internal */ _restore(key, value) { this.#items.set(key, value); }
  /** @internal */ _entries() { return Object.fromEntries(this.#items); }
}

function structuredCloneShim(value, seen = new Map()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (value instanceof Map) { const out = new Map(); seen.set(value, out); for (const [k, v] of value) out.set(structuredCloneShim(k, seen), structuredCloneShim(v, seen)); return out; }
  if (value instanceof Set) { const out = new Set(); seen.set(value, out); for (const v of value) out.add(structuredCloneShim(v, seen)); return out; }
  if (Array.isArray(value)) { const out = []; seen.set(value, out); for (const v of value) out.push(structuredCloneShim(v, seen)); return out; }
  if (typeof value === 'function') throw new Error('DataCloneError: a function could not be cloned');
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = structuredCloneShim(value[key], seen);
  return out;
}

/** media query evaluation, by the screen size the renderer reports. */
export function evaluateMedia(query, environment) {
  const env = environment ?? globalThis.__zubraMedia ?? { width: 390, height: 844, dark: false, reducedMotion: false };
  return query.split(',').some((part) => {
    let text = part.trim().toLowerCase();
    let negate = false;
    if (text.startsWith('not ')) { negate = true; text = text.slice(4); }
    text = text.replace(/^only\s+/, '');
    const pieces = text.split(/\s+and\s+/);
    const result = pieces.every((piece) => {
      const p = piece.trim();
      if (p === 'screen' || p === 'all' || p === '') return true;
      if (p === 'print' || p === 'speech') return false;
      const m = /^\((.+)\)$/.exec(p);
      if (!m) return false;
      const feature = m[1].trim();
      // Range syntax: (width >= 40rem), (40rem <= width < 60rem)
      const range = /^(?:([\d.]+[a-z%]*)\s*(<=|<|>=|>)\s*)?(width|height)\s*(?:(<=|<|>=|>)\s*([\d.]+[a-z%]*))?$/.exec(feature);
      if (range && (range[1] || range[5])) {
        const size = range[3] === 'width' ? env.width : env.height;
        const check = (value, op, flipped) => {
          const n = lengthPx(value);
          const o = flipped ? { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }[op] : op;
          return o === '<' ? size < n : o === '<=' ? size <= n : o === '>' ? size > n : size >= n;
        };
        return (!range[1] || check(range[1], range[2], true)) && (!range[5] || check(range[5], range[4], false));
      }
      const [name, raw = ''] = feature.split(':').map((s) => s.trim());
      switch (name) {
        case 'min-width': return env.width >= lengthPx(raw);
        case 'max-width': return env.width <= lengthPx(raw);
        case 'min-height': return env.height >= lengthPx(raw);
        case 'max-height': return env.height <= lengthPx(raw);
        case 'prefers-color-scheme': return raw === (env.dark ? 'dark' : 'light');
        case 'prefers-reduced-motion': return raw === (env.reducedMotion ? 'reduce' : 'no-preference');
        case 'hover': case 'any-hover': return raw === 'none';
        case 'pointer': case 'any-pointer': return raw === 'coarse';
        case 'orientation': return raw === (env.width > env.height ? 'landscape' : 'portrait');
        case 'display-mode': return raw === 'standalone';
        case 'forced-colors': return raw === 'none';
        case 'prefers-contrast': return raw === 'no-preference';
        default: return false;
      }
    });
    return negate ? !result : result;
  });
}

function lengthPx(text) {
  const m = /^([\d.]+)(px|rem|em)?$/.exec(text.trim());
  if (!m) return Number.NaN;
  return Number(m[1]) * (m[2] === 'rem' || m[2] === 'em' ? 16 : 1);
}

/**
 * Install the browser globals. `url` is the address the app's pages are at (the server its forms
 * post to and its relative links resolve against). Returns the window.
 */
export function install({ url = 'http://localhost/', target = globalThis } = {}) {
  if (target.__zubraNativeWindow) return target.__zubraNativeWindow;
  const document = new Document({ url });
  const window = target;
  // The window is an event target (popstate, resize, keydown …) without being a node.
  const windowEvents = new events.EventTarget();
  windowEvents._parentFor = () => null;
  const bindings = {
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    dispatchEvent: (event) => {
      event.target = window;
      return events.EventTarget.prototype.dispatchEvent.call(windowEvents, event);
    },
  };
  document.defaultView = window;
  // Bubbling from the document reaches the window's listeners.
  document._parentFor = () => windowEvents;
  const define = (name, value) => {
    // React Native 0.88 makes `window` (the global itself) read-only: a property that already
    // holds the value, or that the platform has fixed, is left as it is.
    if (window[name] === value) return;
    try {
      Object.defineProperty(window, name, { value, configurable: true, writable: true, enumerable: false });
    } catch {
      try {
        window[name] = value;
      } catch { /* read-only on this platform: its own stays */ }
    }
  };
  const globals = {
    window, self: window, document, customElements: document._registry,
    Node, Element, HTMLElement, Document, MutationObserver, NodeFilter, ElementInternals,
    CharacterData: nodes.CharacterData, Text: nodes.Text, Comment: nodes.Comment, ProcessingInstruction: nodes.ProcessingInstruction,
    DocumentFragment: nodes.DocumentFragment, ShadowRoot: nodes.ShadowRoot, DOMTokenList: nodes.DOMTokenList,
    CustomElementRegistry: nodes.CustomElementRegistry, TreeWalker: nodes.TreeWalker, Range: nodes.Range, Animation: nodes.Animation,
    HTMLFormElement: nodes.HTMLFormElement, HTMLInputElement: nodes.HTMLInputElement, HTMLTextAreaElement: nodes.HTMLTextAreaElement,
    HTMLSelectElement: nodes.HTMLSelectElement, HTMLOptionElement: nodes.HTMLOptionElement, HTMLButtonElement: nodes.HTMLButtonElement,
    HTMLFieldSetElement: nodes.HTMLFieldSetElement, HTMLOutputElement: nodes.HTMLOutputElement, HTMLLabelElement: nodes.HTMLLabelElement,
    HTMLAnchorElement: nodes.HTMLAnchorElement, HTMLImageElement: nodes.HTMLImageElement, HTMLDialogElement: nodes.HTMLDialogElement,
    HTMLDetailsElement: nodes.HTMLDetailsElement, HTMLProgressElement: nodes.HTMLProgressElement, HTMLMeterElement: nodes.HTMLMeterElement,
    HTMLTemplateElement: nodes.HTMLTemplateElement, HTMLSlotElement: nodes.HTMLSlotElement, HTMLDivElement: nodes.HTMLDivElement,
    HTMLSpanElement: nodes.HTMLSpanElement, HTMLParagraphElement: nodes.HTMLParagraphElement, HTMLHeadingElement: nodes.HTMLHeadingElement,
    HTMLUListElement: nodes.HTMLUListElement, HTMLOListElement: nodes.HTMLOListElement, HTMLLIElement: nodes.HTMLLIElement,
    HTMLTableElement: nodes.HTMLTableElement, HTMLTableRowElement: nodes.HTMLTableRowElement, HTMLTableCellElement: nodes.HTMLTableCellElement,
    HTMLBRElement: nodes.HTMLBRElement, HTMLStyleElement: nodes.HTMLStyleElement, HTMLScriptElement: nodes.HTMLScriptElement,
    HTMLTimeElement: nodes.HTMLTimeElement, HTMLUnknownElement: nodes.HTMLUnknownElement, HTMLCanvasElement: nodes.HTMLCanvasElement,
    SVGElement: nodes.SVGElement,
    Event: events.Event, CustomEvent: events.CustomEvent, UIEvent: events.UIEvent, MouseEvent: events.MouseEvent,
    PointerEvent: events.PointerEvent, KeyboardEvent: events.KeyboardEvent, FocusEvent: events.FocusEvent,
    InputEvent: events.InputEvent, SubmitEvent: events.SubmitEvent, ToggleEvent: events.ToggleEvent,
    AnimationEvent: events.AnimationEvent, TransitionEvent: events.TransitionEvent, ErrorEvent: events.ErrorEvent,
    PromiseRejectionEvent: events.PromiseRejectionEvent,
    CSSStyleSheet, FormData,
    HTMLIFrameElement: nodes.HTMLIFrameElement, HTMLVideoElement: nodes.HTMLVideoElement, HTMLAudioElement: nodes.HTMLAudioElement,
    HTMLMediaElement: nodes.HTMLMediaElement,
    CanvasRenderingContext2D: canvas.CanvasRenderingContext2D, CanvasGradient: canvas.CanvasGradient, CanvasPattern: canvas.CanvasPattern,
    Path2D: canvas.Path2D, ImageData: canvas.ImageData, ImageBitmap: canvas.ImageBitmap, createImageBitmap: canvas.createImageBitmap,
    // (A File from bytes, a canvas's say, is kept as a file to upload; the phone's own Blob stays.)
    File: canvas.NativeFile, DataTransfer: canvas.DataTransfer,
    // `new Audio(url)`, as browsers have it.
    Audio: function Audio(src) { const audio = document.createElement('audio'); audio.setAttribute('preload', 'auto'); if (src !== undefined) audio.src = src; return audio; },
  };
  // Keep the engine's own EventTarget and Event where it has them (AbortSignal uses its own).
  for (const [name, value] of Object.entries(globals)) define(name, value);
  if (typeof window.EventTarget !== 'function') define('EventTarget', events.EventTarget);
  for (const [name, value] of Object.entries(bindings)) define(name, value);
  if (typeof window.structuredClone !== 'function') define('structuredClone', (value) => structuredCloneShim(value));
  if (typeof window.reportError !== 'function') define('reportError', events.reportError);
  if (typeof window.queueMicrotask !== 'function') define('queueMicrotask', (fn) => Promise.resolve().then(fn));
  if (typeof window.requestAnimationFrame !== 'function') {
    define('requestAnimationFrame', (fn) => setTimeout(() => fn(Date.now()), 16));
    define('cancelAnimationFrame', (id) => clearTimeout(id));
  }
  if (typeof window.requestIdleCallback !== 'function') {
    define('requestIdleCallback', (fn) => setTimeout(() => fn({ didTimeout: false, timeRemaining: () => 16 }), 1));
    define('cancelIdleCallback', (id) => clearTimeout(id));
  }
  if (!window.localStorage) {
    define('localStorage', new Storage());
    define('sessionStorage', new Storage());
    define('Storage', Storage);
  }
  define('location', new Location(window, url));
  define('history', new History(window));
  define('getComputedStyle', (element) => element.ownerDocument?._computedStyle?.(element) ?? element.style);
  // The screen turned, or went dark (the app's setMedia): the queries that now answer otherwise say so.
  const mediaLists = new Set();
  define('__zubraMediaChanged', () => {
    for (const list of mediaLists) list._check();
    window.dispatchEvent(new events.Event('resize'));
  });
  define('matchMedia', (query) => {
    const listeners = new Set();
    const list = {
      media: query,
      get matches() { return evaluateMedia(query); },
      addEventListener: (type, fn) => { listeners.add(fn); mediaLists.add(list); },
      removeEventListener: (type, fn) => listeners.delete(fn),
      addListener: (fn) => { listeners.add(fn); mediaLists.add(list); },
      removeListener: (fn) => listeners.delete(fn),
      onchange: null,
    };
    let was = list.matches;
    list._check = () => {
      if (list.matches === was) return;
      was = list.matches;
      const event = Object.assign(new events.Event('change'), { matches: was, media: query });
      list.onchange?.(event);
      for (const listener of [...listeners]) listener.handleEvent ? listener.handleEvent(event) : listener.call(list, event);
    };
    return list;
  });
  // A new window is the phone's browser; there's no window to close (the app is the page).
  define('open', (href) => {
    if (href) document._navigate?.(new URL(href, window.location.href).href, { target: '_blank' });
    return null;
  });
  define('close', () => {});
  define('print', () => {});
  define('alert', (message) => window.__zubraAlert?.(String(message ?? '')));
  define('confirm', () => true);
  define('prompt', () => null);
  const scroll = (x, y) => {
    const to = typeof x === 'object' && x !== null ? x : { top: y };
    if (to.top !== undefined) document._scroller?.to(Number(to.top) || 0, to.behavior === 'smooth');
  };
  define('scrollTo', scroll);
  define('scroll', scroll);
  define('scrollBy', (x, y) => scroll(typeof x === 'object' && x !== null ? { ...x, top: (document._scroller?.at ?? 0) + (x.top ?? 0) } : { top: (document._scroller?.at ?? 0) + (y ?? 0) }));
  define('scrollX', 0);
  define('pageXOffset', 0);
  for (const name of ['scrollY', 'pageYOffset']) Object.defineProperty(window, name, { get: () => document._scroller?.at ?? 0, configurable: true });
  define('devicePixelRatio', window.devicePixelRatio ?? 2);
  for (const [name, size] of [['innerWidth', 'width'], ['innerHeight', 'height']]) {
    try {
      Object.defineProperty(window, name, { get: () => globalThis.__zubraMedia?.[size] ?? (size === 'width' ? 390 : 844), configurable: true });
    } catch { /* fixed by the platform: its own stays */ }
  }
  define('isSecureContext', true);
  Object.defineProperty(window, 'origin', { get: () => window.location.origin, configurable: true });
  define('CSS', {
    supports: () => false,
    escape: (text) => String(text).replace(/[^\w-]/g, (c) => `\\${c}`),
    registerProperty() {},
  });
  define('IntersectionObserver', class { constructor(callback) { this._callback = callback; } observe(target) { queueMicrotask(() => this._callback([{ target, isIntersecting: true, intersectionRatio: 1 }], this)); } unobserve() {} disconnect() {} takeRecords() { return []; } });
  define('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  if (window.navigator == null) define('navigator', {});
  const navigator = window.navigator;
  installPush(window);
  for (const [key, value] of Object.entries({ language: 'en-US', languages: ['en-US'], onLine: true, platform: 'Android', userAgent: navigator.userAgent ?? 'ZubraNative', clipboard: navigator.clipboard ?? { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } })) {
    if (navigator[key] === undefined) {
      try { Object.defineProperty(navigator, key, { value, configurable: true }); } catch { /* frozen */ }
    }
  }
  define('__zubraNativeWindow', window);
  return window;
}
