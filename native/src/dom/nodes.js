// The native DOM's node tree: what @zubra/runtime reads and writes, kept as plain JavaScript
// objects. The renderer (react-native/) draws it with native views and is told about each change
// through `watch()`, so a signal that rewrites one text node re-renders that node's view only.
//
// It follows the DOM's semantics where components can tell the difference (live childNodes,
// custom element upgrades and reactions, form controls, events), and leaves out what a phone has
// no use for (layout, namespaces beyond SVG's, editing).

import { EventTarget, Event, CustomEvent, MouseEvent, FocusEvent, InputEvent, SubmitEvent } from './events.js';
import { parseInto, serialize } from './parse.js';
import { matches, querySelectorAll } from './selectors.js';
import { canvasElement, loadImage, canvasBackend, NativeBlob } from './canvas.js';
import { mediaElement } from './media.js';

const ELEMENT = 1;
const TEXT = 3;
const PI = 7;
const COMMENT = 8;
const DOCUMENT = 9;
const FRAGMENT = 11;
export const SVG_NS = 'http://www.w3.org/2000/svg';
export const HTML_NS = 'http://www.w3.org/1999/xhtml';

// ---- change notification (for the renderer) -------------------------------------------------

/**
 * Call `listener(node)` whenever `node` changes in a way that alters what it draws: its children,
 * its attributes, its text, or (for a form control) its value. Returns the unsubscribe.
 */
export function watch(node, listener) {
  (node._watchers ??= new Set()).add(listener);
  return () => node._watchers?.delete(listener);
}

/** Call `listener(element)` for every attribute change anywhere in `doc` (the style engine). */
export function watchAttributes(doc, listener) {
  (doc._attributeWatchers ??= new Set()).add(listener);
  return () => doc._attributeWatchers.delete(listener);
}

/** Call `listener(parent)` when the children of an element in `doc` change (the style engine). */
export function watchChildren(doc, listener) {
  (doc._childWatchers ??= new Set()).add(listener);
  return () => doc._childWatchers.delete(listener);
}

function childrenChanged(parent) {
  changed(parent);
  const watchers = parent.ownerDocument?._childWatchers;
  if (watchers?.size && parent.isConnected) for (const listener of watchers) listener(parent);
}

/** A state no attribute holds changed (checked, valid, shown …): drawn again, and styled again. */
function stateChanged(node) {
  changed(node);
  const watchers = node.ownerDocument?._attributeWatchers;
  if (watchers) for (const listener of watchers) listener(node, ':state');
}

/** What selectors ask of a field's value. */
const standing = (field) => `${field.value === ''}${field.validity?.valid}`;

/** Tell the renderer `node` needs drawing again (the style engine's invalidation uses it). */
export function touch(node) {
  changed(node);
}

// Array.prototype.findLast, which not every engine a phone runs has.
function findLast(list, test) {
  for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return list[i];
  return undefined;
}

function changed(node) {
  node._version = (node._version ?? 0) + 1;
  // What has no box of its own (`display: contents`, a slot) is drawn by the element around it.
  if (node._drawnBy) changed(node._drawnBy);
  if (unsaid) unsaid.add(node);
  else say(node);
}

const say = (node) => { if (node._watchers) for (const listener of node._watchers) listener(node); };

// What changes while the renderer is drawing (an animation its styles start) is said once it's
// done: React takes no change to one component in the middle of drawing another.
let unsaid = null;

/** Run `work`, part of a drawing, and say what it changed after that. */
export function quietly(work) {
  if (unsaid) return work();
  unsaid = new Set();
  try {
    return work();
  } finally {
    const nodes = unsaid;
    unsaid = null;
    if (nodes.size) queueMicrotask(() => { for (const node of nodes) say(node); });
  }
}

// ---- mutation observers ------------------------------------------------------------------------

const observers = new Set();
let deliveryQueued = false;

export class MutationObserver {
  constructor(callback) {
    this._callback = callback;
    this._targets = new Map(); // node → options
    this._records = [];
  }
  observe(target, options = {}) {
    const normalized = { ...options };
    if (normalized.attributeOldValue || normalized.attributeFilter) normalized.attributes ??= true;
    if (normalized.characterDataOldValue) normalized.characterData ??= true;
    this._targets.set(target, normalized);
    observers.add(this);
  }
  disconnect() {
    this._targets.clear();
    this._records = [];
    observers.delete(this);
  }
  takeRecords() {
    const records = this._records;
    this._records = [];
    return records;
  }
}

function queueRecord(type, target, extra) {
  if (!observers.size) return;
  for (const observer of observers) {
    for (const [watched, options] of observer._targets) {
      const direct = watched === target;
      if (!direct && !(options.subtree && isInclusiveAncestor(watched, target))) continue;
      if (type === 'childList' && !options.childList) continue;
      if (type === 'attributes' && (!options.attributes || (options.attributeFilter && !options.attributeFilter.includes(extra.attributeName)))) continue;
      if (type === 'characterData' && !options.characterData) continue;
      observer._records.push({
        type, target, addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null,
        attributeName: null, attributeNamespace: null,
        ...extra,
        oldValue: (type === 'attributes' && options.attributeOldValue) || (type === 'characterData' && options.characterDataOldValue) ? extra.oldValue ?? null : null,
      });
      break;
    }
  }
  if (!deliveryQueued) {
    deliveryQueued = true;
    queueMicrotask(deliver);
  }
}

function deliver() {
  deliveryQueued = false;
  for (const observer of [...observers]) {
    const records = observer.takeRecords();
    if (records.length) {
      try { observer._callback(records, observer); } catch (error) { console.error(error); }
    }
  }
}

function isInclusiveAncestor(ancestor, node) {
  for (let at = node; at; at = at.parentNode ?? (at.nodeType === FRAGMENT ? at.host : null)) if (at === ancestor) return true;
  return false;
}

// ---- Node ----------------------------------------------------------------------------------------

export class Node extends EventTarget {
  static ELEMENT_NODE = 1;
  static ATTRIBUTE_NODE = 2;
  static TEXT_NODE = 3;
  static CDATA_SECTION_NODE = 4;
  static PROCESSING_INSTRUCTION_NODE = 7;
  static COMMENT_NODE = 8;
  static DOCUMENT_NODE = 9;
  static DOCUMENT_TYPE_NODE = 10;
  static DOCUMENT_FRAGMENT_NODE = 11;
  static DOCUMENT_POSITION_DISCONNECTED = 1;
  static DOCUMENT_POSITION_PRECEDING = 2;
  static DOCUMENT_POSITION_FOLLOWING = 4;
  static DOCUMENT_POSITION_CONTAINS = 8;
  static DOCUMENT_POSITION_CONTAINED_BY = 16;

  _initNode(doc, type) {
    this.nodeType = type;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = null;
  }

  get ELEMENT_NODE() { return 1; }
  get TEXT_NODE() { return 3; }
  get COMMENT_NODE() { return 8; }
  get DOCUMENT_FRAGMENT_NODE() { return 11; }

  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling() {
    const parent = this.parentNode;
    if (!parent) return null;
    const siblings = parent.childNodes;
    let index = this._index;
    if (siblings[index] !== this) index = this._index = siblings.indexOf(this);
    return siblings[index + 1] ?? null;
  }
  get previousSibling() {
    const parent = this.parentNode;
    if (!parent) return null;
    const siblings = parent.childNodes;
    let index = this._index;
    if (siblings[index] !== this) index = this._index = siblings.indexOf(this);
    return index > 0 ? siblings[index - 1] : null;
  }
  get parentElement() {
    const parent = this.parentNode;
    return parent && parent.nodeType === ELEMENT ? parent : null;
  }
  get isConnected() {
    let at = this;
    while (at) {
      if (at.nodeType === DOCUMENT) return at._live;
      at = at.parentNode ?? (at.nodeType === FRAGMENT && at.host ? at.host : null);
    }
    return false;
  }
  get nodeValue() { return this.nodeType === TEXT || this.nodeType === COMMENT || this.nodeType === PI ? this.data : null; }
  set nodeValue(value) { if (this.nodeType === TEXT || this.nodeType === COMMENT || this.nodeType === PI) this.data = value; }
  get baseURI() { return this.ownerDocument?.URL ?? ''; }

  get textContent() {
    if (this.nodeType === TEXT || this.nodeType === COMMENT || this.nodeType === PI) return this.data;
    if (this.nodeType === DOCUMENT) return null;
    let out = '';
    const visit = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === TEXT) out += child.data;
        else if (child.nodeType === ELEMENT) visit(child);
      }
    };
    visit(this);
    return out;
  }
  set textContent(value) {
    if (this.nodeType === TEXT || this.nodeType === COMMENT || this.nodeType === PI) { this.data = value; return; }
    const text = value == null ? '' : String(value);
    removeAll(this);
    if (text) insert(this, this.ownerDocument.createTextNode(text), null);
  }

  hasChildNodes() { return this.childNodes.length > 0; }
  contains(other) {
    for (let at = other; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  getRootNode(options) {
    let at = this;
    for (;;) {
      if (at.parentNode) { at = at.parentNode; continue; }
      if (options?.composed && at.nodeType === FRAGMENT && at.host) { at = at.host; continue; }
      return at;
    }
  }
  isSameNode(other) { return other === this; }
  isEqualNode(other) {
    if (!other || other.nodeType !== this.nodeType) return false;
    if (this.nodeType === ELEMENT && (this.localName !== other.localName || this.attributes.length !== other.attributes.length || this.attributes.some((a) => other.getAttribute(a.name) !== a.value))) return false;
    if ((this.nodeType === TEXT || this.nodeType === COMMENT) && this.data !== other.data) return false;
    return this.childNodes.length === other.childNodes.length && this.childNodes.every((c, i) => c.isEqualNode(other.childNodes[i]));
  }
  compareDocumentPosition(other) {
    if (other === this) return 0;
    if (this.contains(other)) return Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_FOLLOWING;
    if (other.contains(this)) return Node.DOCUMENT_POSITION_CONTAINS | Node.DOCUMENT_POSITION_PRECEDING;
    const chain = (node) => { const out = []; for (let at = node; at; at = at.parentNode) out.unshift(at); return out; };
    const a = chain(this);
    const b = chain(other);
    if (a[0] !== b[0]) return Node.DOCUMENT_POSITION_DISCONNECTED;
    let i = 0;
    while (a[i] === b[i]) i++;
    const parent = a[i - 1];
    return parent.childNodes.indexOf(a[i]) < parent.childNodes.indexOf(b[i]) ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
  }
  normalize() {
    for (let i = 0; i < this.childNodes.length; i++) {
      const child = this.childNodes[i];
      if (child.nodeType === TEXT) {
        while (child.nextSibling?.nodeType === TEXT) {
          child.data += child.nextSibling.data;
          remove(child.nextSibling);
        }
        if (!child.data) { remove(child); i--; }
      } else child.normalize?.();
    }
  }

  appendChild(node) { return insert(this, node, null); }
  insertBefore(node, ref) { return insert(this, node, ref ?? null); }
  removeChild(node) {
    if (node.parentNode !== this) throw domError('NotFoundError', "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.");
    remove(node);
    return node;
  }
  replaceChild(node, old) {
    if (old.parentNode !== this) throw domError('NotFoundError', "Failed to execute 'replaceChild' on 'Node': The node to be replaced is not a child of this node.");
    if (node === old) return old;
    const ref = old.nextSibling === node ? node.nextSibling : old.nextSibling;
    remove(old);
    insert(this, node, ref);
    return old;
  }
  cloneNode(deep = false) { return cloneInto(this, this.ownerDocument, deep, this.ownerDocument); }

  // ChildNode / ParentNode mixins live here too, so text and comments have them.
  before(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    let ref = this;
    // A node being inserted can be this node's previous sibling: insert before this node itself.
    insert(parent, toNode(this.ownerDocument, nodes), ref);
  }
  after(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    let ref = this.nextSibling;
    while (ref && nodes.includes(ref)) ref = ref.nextSibling;
    insert(parent, toNode(this.ownerDocument, nodes), ref);
  }
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    let ref = this.nextSibling;
    while (ref && nodes.includes(ref)) ref = ref.nextSibling;
    const fragment = toNode(this.ownerDocument, nodes);
    if (this.parentNode === parent) remove(this);
    insert(parent, fragment, ref);
  }
  remove() { if (this.parentNode) remove(this); }

  _parentFor(event) {
    if (this.parentNode) return this.parentNode;
    if (this.nodeType === FRAGMENT && this.host) return event.composed ? this.host : null;
    if (this.nodeType === DOCUMENT) return this.defaultView ?? null;
    return null;
  }
}

function domError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function toNode(doc, nodes) {
  if (nodes.length === 1 && typeof nodes[0] === 'object') return nodes[0];
  const fragment = doc.createDocumentFragment();
  for (const node of nodes) insert(fragment, typeof node === 'object' ? node : doc.createTextNode(String(node)), null);
  return fragment;
}

// ---- tree mutation (the one place nodes move) ------------------------------------------------------

/** Insert `node` (or a fragment's children) into `parent` before `ref`. */
export function insert(parent, node, ref) {
  if (node == null || typeof node !== 'object' || !(node instanceof Node)) throw new TypeError("Failed to execute 'insertBefore' on 'Node': parameter 1 is not of type 'Node'.");
  if (ref && ref.parentNode !== parent) throw domError('NotFoundError', "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.");
  if (node.nodeType === DOCUMENT) throw domError('HierarchyRequestError', 'a document cannot be inserted');
  for (let at = parent; at; at = at.parentNode) {
    if (at === node) throw domError('HierarchyRequestError', "Failed to execute 'insertBefore' on 'Node': The new child element contains the parent.");
  }
  if (node.nodeType === FRAGMENT) {
    const moving = node.childNodes.slice();
    if (!moving.length) return node;
    for (const child of moving) detach(child, true);
    node.childNodes.length = 0;
    changed(node);
    queueRecord('childList', node, { removedNodes: moving });
    placeAll(parent, moving, ref);
    return node;
  }
  if (node === ref) ref = node.nextSibling;
  if (node.parentNode) {
    if (node.parentNode === parent && node.nextSibling === ref) {
      // Already there: still a remove-and-insert for observers, but no lifecycle churn.
    }
    removeFrom(node, true);
  }
  placeAll(parent, [node], ref);
  return node;
}

function placeAll(parent, nodes, ref) {
  const doc = parent.nodeType === DOCUMENT ? parent : parent.ownerDocument;
  const siblings = parent.childNodes;
  const at = ref ? siblings.indexOf(ref) : siblings.length;
  for (const node of nodes) {
    node.parentNode = parent;
    if (node.ownerDocument !== doc) adopt(node, doc);
  }
  siblings.splice(at, 0, ...nodes);
  for (let i = at; i < siblings.length; i++) siblings[i]._index = i;
  childrenChanged(parent);
  queueRecord('childList', parent, {
    addedNodes: nodes,
    previousSibling: siblings[at - 1] ?? null,
    nextSibling: ref ?? null,
  });
  if (parent.isConnected) for (const node of nodes) connected(node);
}

/** Take `node` out of its parent, running disconnected reactions. */
export function remove(node) {
  removeFrom(node, false);
}

function removeFrom(node, moving) {
  const parent = node.parentNode;
  if (!parent) return;
  const wasConnected = node.isConnected;
  const siblings = parent.childNodes;
  const index = siblings.indexOf(node);
  const previous = siblings[index - 1] ?? null;
  const next = siblings[index + 1] ?? null;
  siblings.splice(index, 1);
  for (let i = index; i < siblings.length; i++) siblings[i]._index = i;
  node.parentNode = null;
  const doc = node.ownerDocument;
  if (doc?._activeElement && node.contains(doc._activeElement)) doc._activeElement = null;
  childrenChanged(parent);
  queueRecord('childList', parent, { removedNodes: [node], previousSibling: previous, nextSibling: next });
  if (wasConnected) disconnected(node, moving);
}

function detach(node, moving) {
  // A fragment's child leaving it: fragments are never connected.
  node.parentNode = null;
}

function removeAll(parent) {
  for (const child of parent.childNodes.slice()) remove(child);
}

function adopt(node, doc) {
  node.ownerDocument = doc;
  for (const child of node.childNodes) adopt(child, doc);
  if (node.nodeType === ELEMENT && node._shadowRoot) adopt(node._shadowRoot, doc);
}

// ---- custom element reactions ----------------------------------------------------------------------

function* elementsOf(node) {
  if (node.nodeType === ELEMENT) yield node;
  for (const child of node.childNodes.slice()) yield* elementsOf(child);
  if (node.nodeType === ELEMENT && node._shadowRoot) yield* elementsOf(node._shadowRoot);
}

function connected(node) {
  for (const element of elementsOf(node)) {
    if (!element.isConnected) continue; // an earlier callback moved it away
    const registry = element.ownerDocument?._registry;
    if (!element._upgraded && registry) registry._tryUpgrade(element);
    if (element._upgraded && typeof element.connectedCallback === 'function') {
      try { element.connectedCallback(); } catch (error) { console.error(error); }
    }
  }
}

function disconnected(node, moving) {
  for (const element of elementsOf(node)) {
    if (moving && typeof element.connectedMoveCallback === 'function' && element._upgraded) continue;
    if (element._upgraded && typeof element.disconnectedCallback === 'function') {
      try { element.disconnectedCallback(); } catch (error) { console.error(error); }
    }
  }
}

// ---- cloning --------------------------------------------------------------------------------------

export function cloneInto(node, doc, deep, upgradeIn) {
  const copy = cloneShallow(node, doc);
  if (deep) {
    const source = node.nodeType === ELEMENT && node.localName === 'template' ? null : node;
    if (source) for (const child of source.childNodes) {
      const childCopy = cloneInto(child, doc, true, null);
      childCopy.parentNode = copy;
      childCopy._index = copy.childNodes.length;
      copy.childNodes.push(childCopy);
    }
    if (node.nodeType === ELEMENT && node.localName === 'template') {
      for (const child of node.content.childNodes) {
        const childCopy = cloneInto(child, copy.content.ownerDocument, true, null);
        childCopy.parentNode = copy.content;
        childCopy._index = copy.content.childNodes.length;
        copy.content.childNodes.push(childCopy);
      }
    }
  }
  // Custom elements in the copy upgrade once it's whole (their constructors see their attributes
  // and children), in document order, when the copy belongs to a live document.
  if (upgradeIn && upgradeIn._registry && !upgradeIn._inert) {
    for (const element of elementsOf(copy)) if (!element._upgraded) upgradeIn._registry._tryUpgrade(element);
  }
  return copy;
}

function cloneShallow(node, doc) {
  switch (node.nodeType) {
    case TEXT: return doc.createTextNode(node.data);
    case COMMENT: return doc.createComment(node.data);
    case PI: return doc.createProcessingInstruction(node.target, node.data);
    case FRAGMENT: return doc.createDocumentFragment();
    case ELEMENT: {
      const copy = createElementFor(doc, node.localName, node.namespaceURI, node.tagName);
      for (const attr of node._attrs) copy._attrs.push({ name: attr.name, value: attr.value });
      if (node._isValue !== undefined) copy._isValue = node._isValue;
      // Form state that a clone carries (value, checkedness).
      if (node._dirtyValue) { copy._value = node._value; copy._dirtyValue = true; }
      if (node._dirtyChecked) { copy._checked = node._checked; copy._dirtyChecked = true; }
      return copy;
    }
    case DOCUMENT: return new Document();
    default: throw new Error(`cannot clone node type ${node.nodeType}`);
  }
}

// ---- character data -----------------------------------------------------------------------------

export class CharacterData extends Node {
  get data() { return this._data; }
  set data(value) {
    const next = value == null ? '' : String(value);
    if (next === this._data) return;
    const old = this._data;
    this._data = next;
    changed(this);
    if (this.parentNode) changed(this.parentNode);
    queueRecord('characterData', this, { oldValue: old });
  }
  get length() { return this._data.length; }
  appendData(text) { this.data += text; }
  insertData(offset, text) { this.data = this._data.slice(0, offset) + text + this._data.slice(offset); }
  deleteData(offset, count) { this.data = this._data.slice(0, offset) + this._data.slice(offset + count); }
  replaceData(offset, count, text) { this.data = this._data.slice(0, offset) + text + this._data.slice(offset + count); }
  substringData(offset, count) { return this._data.slice(offset, offset + count); }
  get nextElementSibling() { let at = this.nextSibling; while (at && at.nodeType !== ELEMENT) at = at.nextSibling; return at; }
  get previousElementSibling() { let at = this.previousSibling; while (at && at.nodeType !== ELEMENT) at = at.previousSibling; return at; }
}

export class Text extends CharacterData {
  constructor(data = '') {
    super();
    this._initNode(currentDocument(), TEXT);
    this._data = String(data);
  }
  get nodeName() { return '#text'; }
  get wholeText() { return this._data; }
  splitText(offset) {
    const rest = this.ownerDocument.createTextNode(this._data.slice(offset));
    this.data = this._data.slice(0, offset);
    if (this.parentNode) insert(this.parentNode, rest, this.nextSibling);
    return rest;
  }
}

export class Comment extends CharacterData {
  constructor(data = '') {
    super();
    this._initNode(currentDocument(), COMMENT);
    this._data = String(data);
  }
  get nodeName() { return '#comment'; }
}

export class ProcessingInstruction extends CharacterData {
  get nodeName() { return this.target; }
}

// ---- fragments and shadow roots ---------------------------------------------------------------------

export class DocumentFragment extends Node {
  constructor() {
    super();
    this._initNode(currentDocument(), FRAGMENT);
  }
  get nodeName() { return '#document-fragment'; }
  get children() { return this.childNodes.filter((n) => n.nodeType === ELEMENT); }
  get firstElementChild() { return this.childNodes.find((n) => n.nodeType === ELEMENT) ?? null; }
  get lastElementChild() { return findLast(this.childNodes, (n) => n.nodeType === ELEMENT) ?? null; }
  get childElementCount() { return this.children.length; }
  append(...nodes) { insert(this, toNode(this.ownerDocument, nodes), null); }
  prepend(...nodes) { insert(this, toNode(this.ownerDocument, nodes), this.firstChild); }
  replaceChildren(...nodes) { removeAll(this); if (nodes.length) insert(this, toNode(this.ownerDocument, nodes), null); }
  querySelector(selector) { return querySelectorAll(this, selector)[0] ?? null; }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }
  getElementById(id) { return querySelectorAll(this, '*').find((e) => e.id === id) ?? null; }
}

export class ShadowRoot extends DocumentFragment {
  get innerHTML() { return serialize(this, false); }
  set innerHTML(html) {
    removeAll(this);
    const fragment = this.ownerDocument.createDocumentFragment();
    parseInto(fragment, String(html), this.ownerDocument);
    insert(this, fragment, null);
  }
  get activeElement() {
    const active = this.ownerDocument._activeElement;
    return active && this.contains(active) ? active : null;
  }
  get styleSheets() { return []; }
  getSelection() { return null; }
}

// ---- tokens, styles, datasets ------------------------------------------------------------------------

export class DOMTokenList {
  constructor(element, attribute) {
    this._element = element;
    this._attribute = attribute;
  }
  _tokens() {
    const value = this._element.getAttribute(this._attribute);
    return value ? value.split(/\s+/).filter(Boolean) : [];
  }
  _write(tokens) { this._element.setAttribute(this._attribute, [...new Set(tokens)].join(' ')); }
  get length() { return this._tokens().length; }
  get value() { return this._element.getAttribute(this._attribute) ?? ''; }
  set value(text) { this._element.setAttribute(this._attribute, text); }
  item(index) { return this._tokens()[index] ?? null; }
  contains(token) {
    const value = this._element.getAttribute(this._attribute);
    if (!value) return false;
    if (value === token) return true;
    return value.split(/\s+/).includes(token);
  }
  add(...tokens) {
    const current = this._tokens();
    const missing = tokens.filter((t) => !current.includes(t));
    if (missing.length || this._element.getAttribute(this._attribute) === null) this._write([...current, ...missing]);
  }
  remove(...tokens) {
    if (this._element.getAttribute(this._attribute) === null) return;
    const current = this._tokens();
    const next = current.filter((t) => !tokens.includes(t));
    this._write(next);
  }
  toggle(token, force) {
    const has = this.contains(token);
    const want = force === undefined ? !has : !!force;
    if (want && !has) this.add(token);
    else if (!want && has) this.remove(token);
    return want;
  }
  replace(old, next) {
    const current = this._tokens();
    const at = current.indexOf(old);
    if (at < 0) return false;
    current[at] = next;
    this._write(current);
    return true;
  }
  supports() { return true; }
  forEach(fn, self) { this._tokens().forEach(fn, self); }
  entries() { return this._tokens().entries(); }
  keys() { return this._tokens().keys(); }
  values() { return this._tokens().values(); }
  [Symbol.iterator]() { return this._tokens()[Symbol.iterator](); }
  toString() { return this.value; }
}

const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const kebab = (name) => (name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^(webkit|moz|ms)-/, '-$1-'));

/** Parse `style="…"` text into ordered [property, value, important] entries. */
export function parseDeclarations(text) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  const flush = (end) => {
    const part = text.slice(start, end);
    const colon = part.indexOf(':');
    if (colon > 0) {
      let value = part.slice(colon + 1).trim();
      const important = /!\s*important\s*$/i.test(value);
      if (important) value = value.replace(/!\s*important\s*$/i, '').trim();
      const name = part.slice(0, colon).trim();
      if (name && value) out.push([name.startsWith('--') ? name : name.toLowerCase(), value, important]);
    }
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ';' && depth === 0) flush(i);
  }
  flush(text.length);
  return out;
}

function styleDeclaration(element) {
  const read = () => parseDeclarations(element.getAttribute('style') ?? '');
  const write = (entries) => {
    const text = entries.map(([name, value, important]) => `${name}: ${value}${important ? ' !important' : ''};`).join(' ');
    if (text) element.setAttribute('style', text);
    else if (element.hasAttribute('style')) element.setAttribute('style', '');
  };
  const api = {
    getPropertyValue(name) { return findLast(read(), ([n]) => n === name)?.[1] ?? ''; },
    getPropertyPriority(name) { return findLast(read(), ([n]) => n === name)?.[2] ? 'important' : ''; },
    setProperty(name, value, priority) {
      if (value == null || value === '') { api.removeProperty(name); return; }
      const entries = read().filter(([n]) => n !== name);
      entries.push([name, String(value), priority === 'important']);
      write(entries);
    },
    removeProperty(name) {
      const entries = read();
      const old = findLast(entries, ([n]) => n === name)?.[1] ?? '';
      if (old !== '') write(entries.filter(([n]) => n !== name));
      return old;
    },
    item(index) { return read()[index]?.[0] ?? ''; },
    get length() { return read().length; },
    get cssText() { return element.getAttribute('style') ?? ''; },
    set cssText(text) { element.setAttribute('style', text); },
  };
  return new Proxy(api, {
    get(target, key) {
      if (key in target || typeof key === 'symbol') return Reflect.get(target, key);
      if (/^\d+$/.test(key)) return target.item(Number(key));
      return target.getPropertyValue(kebab(key));
    },
    set(target, key, value) {
      if (key === 'cssText') { target.cssText = value; return true; }
      target.setProperty(kebab(key), value);
      return true;
    },
  });
}

function dataset(element) {
  return new Proxy({}, {
    get(_, key) { return typeof key === 'string' ? element.getAttribute(`data-${kebab(key)}`) ?? undefined : undefined; },
    set(_, key, value) { element.setAttribute(`data-${kebab(key)}`, String(value)); return true; },
    deleteProperty(_, key) { element.removeAttribute(`data-${kebab(key)}`); return true; },
    has(_, key) { return element.hasAttribute(`data-${kebab(key)}`); },
    ownKeys() { return element._attrs.filter((a) => a.name.startsWith('data-')).map((a) => camel(a.name.slice(5))); },
    getOwnPropertyDescriptor(_, key) {
      const value = element.getAttribute(`data-${kebab(key)}`);
      return value === null ? undefined : { value, enumerable: true, configurable: true, writable: true };
    },
  });
}

// ---- Element ---------------------------------------------------------------------------------------

export class Element extends Node {
  _initElement(doc, localName, namespace = HTML_NS, qualified = localName) {
    this._initNode(doc, ELEMENT);
    this.localName = localName;
    this.namespaceURI = namespace;
    this._tag = namespace === HTML_NS ? localName.toUpperCase() : qualified;
    this._attrs = [];
    this._shadowRoot = null;
    this._upgraded = false;
  }

  get tagName() { return this._tag; }
  get nodeName() { return this._tag; }
  get prefix() { return null; }

  get attributes() {
    const list = this._attrs.map((attr) => ({ name: attr.name, localName: attr.name, value: attr.value, namespaceURI: null, prefix: null, ownerElement: this, specified: true, nodeType: 2 }));
    list.getNamedItem = (name) => list.find((a) => a.name === name.toLowerCase()) ?? null;
    list.item = (index) => list[index] ?? null;
    return list;
  }
  hasAttributes() { return this._attrs.length > 0; }
  getAttributeNames() { return this._attrs.map((a) => a.name); }
  _name(name) { return this.namespaceURI === HTML_NS ? String(name).toLowerCase() : String(name); }
  getAttribute(name) {
    const key = this._name(name);
    const attrs = this._attrs;
    for (let i = 0; i < attrs.length; i++) if (attrs[i].name === key) return attrs[i].value;
    return null;
  }
  /** An attribute by its exact (lowercase) name: what the style engine asks for, by the thousand. */
  _attr(name) {
    const attrs = this._attrs;
    for (let i = 0; i < attrs.length; i++) if (attrs[i].name === name) return attrs[i].value;
    return null;
  }
  getAttributeNS(_, name) { return this.getAttribute(name); }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  hasAttributeNS(_, name) { return this.hasAttribute(name); }
  setAttribute(name, value) {
    const key = this._name(name);
    if (!/^[^\s"'>/=\u0000-\u001f]+$/.test(key)) throw domError('InvalidCharacterError', `Failed to execute 'setAttribute' on 'Element': '${name}' is not a valid attribute name.`);
    const text = String(value);
    const existing = this._attrs.find((a) => a.name === key);
    const old = existing ? existing.value : null;
    if (existing) {
      if (existing.value === text) { this._attributeChanged(key, old, text, false); return; }
      existing.value = text;
    } else this._attrs.push({ name: key, value: text });
    this._attributeChanged(key, old, text, true);
  }
  setAttributeNS(_, name, value) { this.setAttribute(name.includes(':') ? name.split(':')[1] : name, value); }
  removeAttribute(name) {
    const key = this._name(name);
    const at = this._attrs.findIndex((a) => a.name === key);
    if (at < 0) return;
    const old = this._attrs[at].value;
    this._attrs.splice(at, 1);
    this._attributeChanged(key, old, null, true);
  }
  removeAttributeNS(_, name) { this.removeAttribute(name); }
  toggleAttribute(name, force) {
    const has = this.hasAttribute(name);
    const want = force === undefined ? !has : !!force;
    if (want && !has) this.setAttribute(name, '');
    else if (!want && has) this.removeAttribute(name);
    return want;
  }
  _attributeChanged(name, old, value, differs) {
    if (differs) {
      changed(this);
      const doc = this.ownerDocument;
      if (doc?._attributeWatchers) for (const listener of doc._attributeWatchers) listener(this, name);
      queueRecord('attributes', this, { attributeName: name, oldValue: old });
    }
    if (this._upgraded && typeof this.attributeChangedCallback === 'function') {
      const observed = this.constructor.observedAttributes;
      if (observed && [...observed].includes(name)) {
        try { this.attributeChangedCallback(name, old, value); } catch (error) { console.error(error); }
      }
    }
  }

  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get classList() { return (this._classList ??= new DOMTokenList(this, 'class')); }
  set classList(value) { this.setAttribute('class', value); }
  get part() { return (this._partList ??= new DOMTokenList(this, 'part')); }
  get slot() { return this.getAttribute('slot') ?? ''; }
  set slot(value) { this.setAttribute('slot', value); }

  get children() { return this.childNodes.filter((n) => n.nodeType === ELEMENT); }
  get childElementCount() { return this.children.length; }
  get firstElementChild() { return this.childNodes.find((n) => n.nodeType === ELEMENT) ?? null; }
  get lastElementChild() { return findLast(this.childNodes, (n) => n.nodeType === ELEMENT) ?? null; }
  get nextElementSibling() { let at = this.nextSibling; while (at && at.nodeType !== ELEMENT) at = at.nextSibling; return at; }
  get previousElementSibling() { let at = this.previousSibling; while (at && at.nodeType !== ELEMENT) at = at.previousSibling; return at; }

  append(...nodes) { insert(this, toNode(this.ownerDocument, nodes), null); }
  prepend(...nodes) { insert(this, toNode(this.ownerDocument, nodes), this.firstChild); }
  replaceChildren(...nodes) {
    const fragment = nodes.length ? toNode(this.ownerDocument, nodes) : null;
    removeAll(this);
    if (fragment) insert(this, fragment, null);
  }
  moveBefore(node, ref) {
    // An atomic move: the node keeps its state (no disconnect and connect, but a connectedMoveCallback).
    if (ref && ref.parentNode !== this) throw domError('NotFoundError', 'the reference node is not a child of this node');
    const parent = node.parentNode;
    if (!parent) throw domError('HierarchyRequestError', 'the node to move has no parent');
    const siblings = parent.childNodes;
    const from = siblings.indexOf(node);
    siblings.splice(from, 1);
    for (let i = from; i < siblings.length; i++) siblings[i]._index = i;
    changed(parent);
    queueRecord('childList', parent, { removedNodes: [node] });
    node.parentNode = this;
    const to = ref ? this.childNodes.indexOf(ref) : this.childNodes.length;
    this.childNodes.splice(to, 0, node);
    for (let i = to; i < this.childNodes.length; i++) this.childNodes[i]._index = i;
    changed(this);
    queueRecord('childList', this, { addedNodes: [node], nextSibling: ref ?? null });
    for (const element of elementsOf(node)) {
      if (element._upgraded && typeof element.connectedMoveCallback === 'function') element.connectedMoveCallback();
    }
  }
  insertAdjacentElement(where, element) {
    insertAdjacent(this, where, element);
    return element;
  }
  insertAdjacentText(where, text) { insertAdjacent(this, where, this.ownerDocument.createTextNode(text)); }
  insertAdjacentHTML(where, html) {
    const fragment = this.ownerDocument.createDocumentFragment();
    parseInto(fragment, String(html), this.ownerDocument);
    insertAdjacent(this, where, fragment);
  }

  get innerHTML() { return serialize(this.localName === 'template' ? this.content : this, false); }
  set innerHTML(html) {
    const target = this.localName === 'template' ? this.content : this;
    removeAll(target);
    const doc = target.ownerDocument;
    const fragment = doc.createDocumentFragment();
    parseInto(fragment, String(html ?? ''), doc);
    if (!doc._inert && doc._registry) for (const element of elementsOf(fragment)) if (!element._upgraded) doc._registry._tryUpgrade(element);
    insert(target, fragment, null);
  }
  get outerHTML() { return serialize(this, true); }
  set outerHTML(html) {
    if (!this.parentNode) return;
    const fragment = this.ownerDocument.createDocumentFragment();
    parseInto(fragment, String(html), this.ownerDocument);
    this.replaceWith(fragment);
  }
  get innerText() { return this.textContent; }
  set innerText(text) { this.textContent = text; }
  get outerText() { return this.textContent; }

  matches(selector) { return matches(this, selector, { scope: this }); }
  webkitMatchesSelector(selector) { return this.matches(selector); }
  closest(selector) {
    for (let at = this; at && at.nodeType === ELEMENT; at = at.parentNode) if (matches(at, selector, { scope: this })) return at;
    return null;
  }
  querySelector(selector) { return querySelectorAll(this, selector)[0] ?? null; }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }
  getElementsByTagName(name) { return querySelectorAll(this, name === '*' ? '*' : name); }
  getElementsByClassName(names) { return querySelectorAll(this, names.trim().split(/\s+/).map((n) => `.${n}`).join('')); }

  attachShadow(init = {}) {
    if (this._shadowRoot) throw domError('NotSupportedError', "Failed to execute 'attachShadow' on 'Element': Shadow root cannot be created on a host which already hosts a shadow tree.");
    const root = Object.create(ShadowRoot.prototype);
    root._initNode(this.ownerDocument, FRAGMENT);
    root.host = this;
    root.mode = init.mode ?? 'open';
    root.delegatesFocus = !!init.delegatesFocus;
    root.slotAssignment = init.slotAssignment ?? 'named';
    root.adoptedStyleSheets = [];
    root.serializable = !!init.serializable;
    root.clonable = !!init.clonable;
    this._shadowRoot = root;
    changed(this);
    return root;
  }
  get shadowRoot() { return this._shadowRoot?.mode === 'open' ? this._shadowRoot : null; }
  get assignedSlot() { return null; }

  getBoundingClientRect() {
    const box = this._layout ?? { x: 0, y: 0, width: 0, height: 0 };
    return { ...box, top: box.y, left: box.x, right: box.x + box.width, bottom: box.y + box.height, toJSON() { return box; } };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }
  get offsetWidth() { return this._layout?.width ?? 0; }
  get offsetHeight() { return this._layout?.height ?? 0; }
  get clientWidth() { return this._layout?.width ?? 0; }
  get clientHeight() { return this._layout?.height ?? 0; }
  get scrollWidth() { return this._layout?.width ?? 0; }
  get scrollHeight() { return this._layout?.height ?? 0; }
  get offsetTop() { return this._layout?.y ?? 0; }
  get offsetLeft() { return this._layout?.x ?? 0; }
  get offsetParent() { return this.parentElement; }
  get scrollTop() { return this._scrollTop ?? 0; }
  set scrollTop(value) { this._scrollTop = Number(value) || 0; }
  get scrollLeft() { return this._scrollLeft ?? 0; }
  set scrollLeft(value) { this._scrollLeft = Number(value) || 0; }
  scrollIntoView(options) { this.ownerDocument?._scroller?.show(this, { animated: options?.behavior === 'smooth', align: options?.block === 'nearest' ? 'nearest' : options?.block ?? 'start' }); }
  scrollTo() {}
  scrollBy() {}
  scroll() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false; }
  requestFullscreen() { return Promise.reject(new Error('fullscreen is not available')); }
  animate(keyframes, options) { return new Animation(this, keyframes, options); }
  /** The element's running animations (and its subtree's): styles are brought up to date first, so a transition a class change starts is here. */
  getAnimations({ subtree = false } = {}) {
    this.ownerDocument?._flushStyles?.(this);
    const out = [...(this._animations ?? [])].filter((animation) => animation.playState !== 'idle');
    if (subtree) {
      for (const child of this.childNodes) if (child.nodeType === 1) out.push(...child.getAnimations({ subtree: true }));
      if (this._shadowRoot) for (const child of this._shadowRoot.childNodes) if (child.nodeType === 1) out.push(...child.getAnimations({ subtree: true }));
    }
    return out;
  }
  checkVisibility() { return this.isConnected && !this.closest('[hidden]'); }
  computedStyleMap() { return new Map(); }
}

function insertAdjacent(element, where, node) {
  switch (where.toLowerCase()) {
    case 'beforebegin': if (element.parentNode) insert(element.parentNode, node, element); break;
    case 'afterbegin': insert(element, node, element.firstChild); break;
    case 'beforeend': insert(element, node, null); break;
    case 'afterend': if (element.parentNode) insert(element.parentNode, node, element.nextSibling); break;
    default: throw new SyntaxError(`insertAdjacent: '${where}' is not a position`);
  }
}

/** Element.animate(): no animation engine draws it; it finishes at once, so `finished` resolves. */
// Animations keep time here; style/motion.js samples their keyframes when the target is drawn.
const clock = () => globalThis.performance?.now?.() ?? Date.now();
const runningAnimations = new Set();
let frameQueued = false;
function queueFrame() {
  if (frameQueued) return;
  frameQueued = true;
  const next = globalThis.requestAnimationFrame ?? ((callback) => setTimeout(callback, 16));
  next(() => {
    frameQueued = false;
    const now = clock();
    for (const animation of [...runningAnimations]) animation._tick(now);
    if (runningAnimations.size) queueFrame();
  });
}

// style/motion.js's keyframe reader and easing functions, set when it loads.
let normalize = null;
let easingOf = null;
let commitOf = null;
export function setMotion(motion) { ({ normalize, easing: easingOf, commit: commitOf } = motion); }

function abortError() {
  const error = new Error('The animation was cancelled.');
  error.name = 'AbortError';
  return error;
}

/** The Web Animations API's Animation, timed by the clock and drawn by the renderer. */
export class Animation extends EventTarget {
  constructor(target, keyframes, options) {
    super();
    const timing = typeof options === 'number' ? { duration: options } : { ...(options ?? {}) };
    this._timing = {
      duration: Math.max(0, Number(timing.duration) || 0),
      delay: Number(timing.delay) || 0,
      endDelay: Number(timing.endDelay) || 0,
      iterations: timing.iterations === undefined ? 1 : Number(timing.iterations),
      direction: timing.direction ?? 'normal',
      easing: timing.easing ?? 'linear',
      fill: timing.fill ?? 'auto',
    };
    this._composite = timing.composite ?? 'replace';
    this._frames = normalize ? normalize(keyframes) : [];
    this._ease = this._timing.easing !== 'linear' && easingOf ? easingOf(this._timing.easing) : null;
    this._target = target;
    this.id = timing.id ?? '';
    this.playbackRate = 1;
    this.pending = false;
    this.onfinish = null;
    this.oncancel = null;
    const timingOf = () => this._timing;
    this.effect = {
      target,
      getKeyframes: () => this._frames.map((frame) => ({ offset: frame.offset, easing: frame.easing ?? 'linear', ...Object.fromEntries(frame.values) })),
      getTiming: () => ({ ...timingOf() }),
      getComputedTiming: () => {
        const t = timingOf();
        const active = t.duration * t.iterations;
        return { ...t, activeDuration: active, endTime: Math.max(0, t.delay + active + t.endDelay), localTime: this.currentTime, progress: this._progress() };
      },
      updateTiming: (changes) => { Object.assign(this._timing, changes); this._redraw(); },
    };
    this._newFinished();
    this.ready = Promise.resolve(this);
    this._start = clock();
    this._held = null;
    this.playState = 'running';
    (target._animations ??= []).push(this);
    runningAnimations.add(this);
    queueFrame();
    this._redraw();
  }

  _newFinished() {
    this.finished = new Promise((resolve, reject) => { this._resolve = resolve; this._reject = reject; });
    this.finished.catch(() => {}); // a cancelled animation's rejection is for those who wait on it
  }

  get currentTime() {
    if (this.playState === 'idle') return null;
    return this._held ?? (clock() - this._start) * this.playbackRate;
  }
  set currentTime(value) {
    if (this._held !== null) this._held = value;
    else this._start = clock() - value / this.playbackRate;
    this._redraw();
  }
  get startTime() { return this._held === null ? this._start : null; }

  get _endTime() {
    const t = this._timing;
    return Math.max(0, t.delay + t.duration * t.iterations + t.endDelay);
  }

  /** How far through its keyframes the animation is now (0 to 1, eased), or null when it shows nothing. */
  _progress() {
    if (this.playState === 'idle') return null;
    const t = this._timing;
    const fill = t.fill === 'auto' ? 'none' : t.fill;
    const local = this.currentTime - t.delay;
    const active = t.duration * t.iterations;
    let overall;
    if (local < 0) {
      if (fill !== 'backwards' && fill !== 'both') return null;
      overall = 0;
    } else if (local >= active) {
      if (fill !== 'forwards' && fill !== 'both') return null;
      overall = t.iterations;
    } else overall = t.duration ? local / t.duration : t.iterations;
    let iteration = Math.floor(overall);
    let within = overall - iteration;
    if (within === 0 && overall > 0 && overall >= t.iterations) { within = 1; iteration -= 1; }
    const reversed = t.direction === 'reverse' || (t.direction === 'alternate' && iteration % 2 === 1) || (t.direction === 'alternate-reverse' && iteration % 2 === 0);
    if (reversed) within = 1 - within;
    return this._ease ? this._ease(within) : within;
  }

  _tick(now) {
    if (this._held !== null) return;
    // Taken out of the page: a CSS animation or transition ends (as display: none ends it on the
    // web), and so does one that would otherwise run for ever.
    if (!this._target.isConnected && (this.animationName || this.transitionProperty || this._endTime === Infinity)) {
      this.cancel();
      return;
    }
    this._redraw();
    const time = (now - this._start) * this.playbackRate;
    if (this.playbackRate >= 0 ? time >= this._endTime : time <= 0) this._finishNow();
  }

  _finishNow() {
    runningAnimations.delete(this);
    this.playState = 'finished';
    this._held = this.playbackRate >= 0 ? this._endTime : 0;
    const fill = this._timing.fill;
    if (fill !== 'forwards' && fill !== 'both') this._detach();
    this._redraw();
    this._resolve(this);
    const event = new Event('finish');
    this.onfinish?.(event);
    this.dispatchEvent(event);
  }

  _detach() {
    const list = this._target._animations;
    if (list) {
      const at = list.indexOf(this);
      if (at !== -1) list.splice(at, 1);
    }
  }

  _redraw() { changed(this._target); }

  play() {
    if (this.playState === 'finished') { this._held = null; this._start = clock(); this._newFinished(); if (!this._target._animations?.includes(this)) (this._target._animations ??= []).push(this); }
    else if (this._held !== null) { this._start = clock() - this._held / this.playbackRate; this._held = null; }
    this.playState = 'running';
    runningAnimations.add(this);
    queueFrame();
  }
  pause() {
    if (this.playState !== 'running') return;
    this._held = this.currentTime;
    this.playState = 'paused';
    runningAnimations.delete(this);
  }
  finish() { if (this.playState !== 'idle') this._finishNow(); }
  reverse() {
    const at = this.currentTime ?? 0;
    this.playbackRate = -this.playbackRate;
    this._held = null;
    this._start = clock() - at / this.playbackRate;
    this.playState = 'running';
    runningAnimations.add(this);
    queueFrame();
  }
  updatePlaybackRate(rate) {
    const at = this.currentTime ?? 0;
    this.playbackRate = rate;
    if (this._held === null) this._start = clock() - at / rate;
  }
  persist() {}
  /** Writes the values it gives its target now into the target's style attribute (to keep them once it's cancelled). */
  commitStyles() { commitOf?.(this); }
  cancel() {
    if (this.playState === 'idle') return;
    runningAnimations.delete(this);
    this._detach();
    this.playState = 'idle';
    this._redraw();
    this._reject(abortError());
    this._newFinished();
    const event = new Event('cancel');
    this.oncancel?.(event);
    this.dispatchEvent(event);
  }
}

// ---- HTML elements -----------------------------------------------------------------------------------

let upgrading = null; // the element whose custom element constructor is running (an upgrade)

export class HTMLElement extends Element {
  constructor() {
    super();
    if (upgrading) {
      const element = upgrading;
      upgrading = null;
      return element;
    }
    const doc = currentDocument();
    const definition = doc._registry?._byConstructor(new.target);
    if (!definition) throw new TypeError("Failed to construct 'HTMLElement': Illegal constructor");
    this._initElement(doc, definition.name);
    this._upgraded = true;
  }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { this.toggleAttribute('hidden', !!value); }
  get title() { return this.getAttribute('title') ?? ''; }
  set title(value) { this.setAttribute('title', value); }
  get lang() { return this.getAttribute('lang') ?? ''; }
  set lang(value) { this.setAttribute('lang', value); }
  get dir() { return this.getAttribute('dir') ?? ''; }
  set dir(value) { this.setAttribute('dir', value); }
  get accessKey() { return this.getAttribute('accesskey') ?? ''; }
  get translate() { return this.getAttribute('translate') !== 'no'; }
  get inert() { return this.hasAttribute('inert'); }
  set inert(value) { this.toggleAttribute('inert', !!value); }
  get draggable() { return this.getAttribute('draggable') === 'true'; }
  set draggable(value) { this.setAttribute('draggable', String(!!value)); }
  get contentEditable() { return this.getAttribute('contenteditable') ?? 'inherit'; }
  get isContentEditable() { return false; }
  get popover() { return this.getAttribute('popover'); }
  set popover(value) { if (value == null) this.removeAttribute('popover'); else this.setAttribute('popover', value); }
  get tabIndex() {
    const value = this.getAttribute('tabindex');
    if (value !== null && /^-?\d+$/.test(value)) return Number(value);
    return ['a', 'button', 'input', 'select', 'textarea'].includes(this.localName) ? 0 : -1;
  }
  set tabIndex(value) { this.setAttribute('tabindex', String(value)); }
  get style() { return (this._style ??= styleDeclaration(this)); }
  set style(text) { this.setAttribute('style', text); }
  get dataset() { return (this._dataset ??= dataset(this)); }
  get autofocus() { return this.hasAttribute('autofocus'); }
  set autofocus(value) { this.toggleAttribute('autofocus', !!value); }
  get nonce() { return this.getAttribute('nonce') ?? ''; }

  attachInternals() {
    if (this._internals) throw domError('NotSupportedError', "Failed to execute 'attachInternals' on 'HTMLElement': ElementInternals for the specified element was already attached.");
    this._internals = new ElementInternals(this);
    return this._internals;
  }

  click() {
    if (this._clicking) return;
    if (isDisabledControl(this)) return;
    this._clicking = true;
    try {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
      const proceed = this.dispatchEvent(event);
      if (proceed) activate(this, event);
    } finally {
      this._clicking = false;
    }
  }
  focus() { setFocus(this.ownerDocument, focusTarget(this)); }
  blur() { if (this.ownerDocument._activeElement === this) setFocus(this.ownerDocument, null); }
  showPopover() {
    if (this._popoverOpen) return;
    this._popoverOpen = true;
    this._states ??= new Set();
    stateChanged(this);
    this.dispatchEvent(new Event('toggle'));
  }
  hidePopover() {
    if (!this._popoverOpen) return;
    this._popoverOpen = false;
    stateChanged(this);
    this.dispatchEvent(new Event('toggle'));
  }
  togglePopover(force) {
    const want = force === undefined ? !this._popoverOpen : !!force;
    if (want) this.showPopover(); else this.hidePopover();
    return want;
  }
}

function focusTarget(element) {
  if (element._shadowRoot?.delegatesFocus) {
    const inner = element._shadowRoot.querySelector('input, select, textarea, button, a[href], [tabindex]');
    if (inner) return inner;
  }
  return element;
}

/**
 * Move focus, firing blur/focusout on the old element and focus/focusin on the new one. With
 * `fromView` the phone has already moved it, and isn't told to: an answer to the field that lost
 * focus would take it from the one that just got it.
 */
export function setFocus(doc, element, { fromView = false } = {}) {
  const previous = doc._activeElement;
  if (previous === element) return;
  doc._activeElement = element;
  // `:focus` starts and stops matching: styled again, as for an attribute.
  for (const node of [previous, element]) if (node && doc._attributeWatchers) for (const listener of doc._attributeWatchers) listener(node);
  if (previous) {
    previous.dispatchEvent(new FocusEvent('blur', { relatedTarget: element, composed: true }));
    previous.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: element, composed: true }));
    changed(previous);
  }
  if (element) {
    element.dispatchEvent(new FocusEvent('focus', { relatedTarget: previous, composed: true }));
    element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: previous, composed: true }));
    changed(element);
  }
  doc._focusMoved?.(previous, element);
  if (!fromView) doc._onFocus?.(element);
}

export class ElementInternals {
  constructor(element) {
    this._element = element;
    this.states = new CustomStateSet(element);
    element._states = this.states;
    this._value = null;
    this._validity = { valid: true, valueMissing: false, typeMismatch: false, patternMismatch: false, tooLong: false, tooShort: false, rangeUnderflow: false, rangeOverflow: false, stepMismatch: false, badInput: false, customError: false };
    this._message = '';
    this.role = null;
    this.ariaLabel = null;
    this.shadowRoot = null;
  }
  get form() { return this._element.closest('form'); }
  get labels() { return []; }
  get willValidate() { return true; }
  get validity() { return this._validity; }
  get validationMessage() { return this._message; }
  setFormValue(value) { this._value = value; }
  setValidity(flags = {}, message = '') {
    const validity = { ...this._validity, ...Object.fromEntries(Object.keys(this._validity).map((k) => [k, false])) };
    let any = false;
    for (const [key, on] of Object.entries(flags)) if (on && key in validity) { validity[key] = true; any = true; }
    validity.valid = !any;
    this._validity = validity;
    this._message = any ? message : '';
  }
  checkValidity() {
    if (this._validity.valid) return true;
    this._element.dispatchEvent(new Event('invalid', { cancelable: true }));
    return false;
  }
  reportValidity() { return this.checkValidity(); }
}

class CustomStateSet extends Set {
  constructor(element) {
    super();
    this._element = element;
  }
  add(state) {
    if (!this.has(state)) {
      super.add(state);
      if (this._element) { changed(this._element); this._element.ownerDocument?._attributeWatchers?.forEach((l) => l(this._element, ':state')); }
    }
    return this;
  }
  delete(state) {
    const had = super.delete(state);
    if (had && this._element) { changed(this._element); this._element.ownerDocument?._attributeWatchers?.forEach((l) => l(this._element, ':state')); }
    return had;
  }
}

function isDisabledControl(element) {
  return ['button', 'input', 'select', 'textarea'].includes(element.localName) && element.matches(':disabled');
}

/** What a click does once its listeners have let it (the element's activation behaviour). */
function activate(element, event) {
  // Clicks inside a link or a button activate it.
  const actor = element.closest('a[href], button, input, label, summary');
  if (!actor) return;
  switch (actor.localName) {
    case 'a': actor.ownerDocument._navigate?.(actor.href, { element: actor, target: actor.getAttribute('target') }); break;
    case 'button': {
      if (actor.matches(':disabled')) break;
      const type = actor.type;
      const form = actor.form;
      const commandFor = actor.getAttribute('commandfor') ?? actor.getAttribute('popovertarget');
      if (commandFor) {
        const target = actor.ownerDocument.getElementById(commandFor);
        const command = actor.getAttribute('command') ?? actor.getAttribute('popovertargetaction') ?? 'toggle';
        if (target?.localName === 'dialog') {
          if (command === 'show-modal') target.showModal(); else if (command === 'close') target.close(actor.value); else if (target.open) target.close(); else target.showModal();
        } else if (target?.togglePopover) {
          if (/show/.test(command)) target.showPopover(); else if (/hide/.test(command)) target.hidePopover(); else target.togglePopover();
        }
        break;
      }
      if (!form) break;
      if (type === 'submit') {
        const dialog = form.getAttribute('method') === 'dialog' ? actor.closest('dialog') : null;
        if (dialog) { dialog.close(actor.value); break; }
        form.requestSubmit(actor);
      } else if (type === 'reset') form.reset();
      break;
    }
    case 'input': {
      if (actor !== element && element !== actor) break;
      const type = actor.type;
      if (type === 'checkbox' || type === 'radio') {
        // The toggle happened before dispatch (see HTMLInputElement.click); fire input and change.
        actor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
        actor.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (type === 'submit' || type === 'image') actor.form?.requestSubmit(actor);
      else if (type === 'reset') actor.form?.reset();
      break;
    }
    case 'label': {
      const control = actor.control;
      if (control && control !== element && !control.contains(element)) { control.focus(); control.click(); }
      break;
    }
    case 'summary': {
      const details = actor.parentNode;
      if (details?.localName === 'details') details.toggleAttribute('open');
      break;
    }
  }
}

// Form-associated controls the form collects, and the values they submit.
const LISTED = new Set(['button', 'fieldset', 'input', 'object', 'output', 'select', 'textarea']);

export class HTMLFormElement extends HTMLElement {
  get elements() {
    const controls = querySelectorAll(this, '*').filter((e) => LISTED.has(e.localName) || e._formAssociated);
    const doc = this.ownerDocument;
    if (this.id) for (const e of querySelectorAll(doc, `[form="${this.id}"]`)) if (!controls.includes(e)) controls.push(e);
    const list = controls.filter((e) => e.form === this);
    list.namedItem = (name) => list.find((e) => e.getAttribute('name') === name || e.id === name) ?? null;
    return new Proxy(list, { get: (target, key) => (key in target || typeof key === 'symbol' ? target[key] : target.namedItem(key)) });
  }
  get length() { return this.elements.length; }
  get action() { return resolveURL(this.ownerDocument, this.getAttribute('action') ?? ''); }
  set action(value) { this.setAttribute('action', value); }
  get method() { const m = (this.getAttribute('method') ?? 'get').toLowerCase(); return ['get', 'post', 'dialog'].includes(m) ? m : 'get'; }
  set method(value) { this.setAttribute('method', value); }
  get enctype() { return this.getAttribute('enctype') ?? 'application/x-www-form-urlencoded'; }
  get noValidate() { return this.hasAttribute('novalidate'); }
  set noValidate(value) { this.toggleAttribute('novalidate', !!value); }
  get name() { return this.getAttribute('name') ?? ''; }
  get target() { return this.getAttribute('target') ?? ''; }
  checkValidity() {
    let ok = true;
    for (const control of this.elements) if (typeof control.checkValidity === 'function' && !control.checkValidity()) ok = false;
    return ok;
  }
  reportValidity() { return this.checkValidity(); }
  requestSubmit(submitter = null) {
    if (submitter && submitter.form !== this) throw domError('NotFoundError', 'The specified element is not owned by this form element.');
    const validate = !this.noValidate && !submitter?.hasAttribute?.('formnovalidate');
    if (validate) {
      // As a browser does: the first field that's wrong gets the focus and says why, unless its
      // `invalid` event was prevented (by a component that says so itself).
      const said = [];
      let ok = true;
      for (const control of this.elements) {
        if (typeof control.checkValidity !== 'function' || control.willValidate === false || control.validity?.valid !== false) continue;
        ok = false;
        if (control.dispatchEvent(new Event('invalid', { cancelable: true }))) said.push(control);
      }
      if (said[0]) {
        said[0].focus();
        said[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
        this.ownerDocument._onInvalid?.(said[0], said[0].validationMessage);
      }
      if (!ok) return;
    }
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter });
    if (this.dispatchEvent(event)) this.submit(submitter);
  }
  submit(submitter = null) {
    this.ownerDocument._submit?.(this, submitter);
  }
  reset() {
    if (!this.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }))) return;
    for (const control of this.elements) control._reset?.();
  }
}

/** The entries a form submits: name → value pairs, in tree order (the FormData algorithm). */
export function formEntries(form, submitter = null) {
  const entries = [];
  for (const control of form.elements) {
    if (control.matches(':disabled') || control.localName === 'fieldset') continue;
    if (control._formAssociated) {
      const value = control._internals?._value;
      const name = control.getAttribute('name');
      if (name && value != null) {
        if (value instanceof globalThis.FormData) for (const [k, v] of value) entries.push([k, v]);
        else entries.push([name, value]);
      }
      continue;
    }
    const name = control.getAttribute('name');
    if (!name) continue;
    if (control.localName === 'button' || ['submit', 'image', 'reset', 'button'].includes(control.type)) {
      if (control === submitter && control.type !== 'reset' && control.type !== 'button') entries.push([name, control.value]);
      continue;
    }
    if (control.localName === 'input' && (control.type === 'checkbox' || control.type === 'radio')) {
      if (control.checked) entries.push([name, control.getAttribute('value') ?? 'on']);
      continue;
    }
    if (control.localName === 'input' && control.type === 'file') {
      for (const file of control._files ?? []) entries.push([name, file]);
      continue;
    }
    if (control.localName === 'select') {
      for (const option of control.options) if (option.selected && !option.disabled) entries.push([name, option.value]);
      continue;
    }
    entries.push([name, control.value]);
  }
  return entries;
}

function formOwner(control) {
  const id = control.getAttribute('form');
  if (id !== null) {
    const found = control.ownerDocument.getElementById(id);
    return found?.localName === 'form' ? found : null;
  }
  for (let at = control.parentNode; at; at = at.parentNode) {
    if (at.localName === 'form') return at;
    if (at.nodeType === FRAGMENT && at.host) return null;
  }
  return null;
}

// Validity for the constraints a phone form uses: required, pattern, min/max lengths and values,
// and the email/url/number types.
function validityOf(control) {
  const flags = { valueMissing: false, typeMismatch: false, patternMismatch: false, tooLong: false, tooShort: false, rangeUnderflow: false, rangeOverflow: false, stepMismatch: false, badInput: false, customError: !!control._customMessage };
  const value = control.value;
  const type = control.type;
  if (control.hasAttribute('required')) {
    if (type === 'checkbox') flags.valueMissing = !control.checked;
    else if (type === 'radio') {
      const name = control.getAttribute('name');
      const group = name ? querySelectorAll(control.form ?? control.getRootNode(), `input[type="radio"][name="${name}"]`) : [control];
      flags.valueMissing = !group.some((r) => r.checked);
    } else flags.valueMissing = value === '';
  }
  if (value !== '' && control.localName !== 'select') {
    if (type === 'email') flags.typeMismatch = !value.split(control.hasAttribute('multiple') ? ',' : '\u0000').every((v) => /^[^\s@]+@[^\s@]+$/.test(v.trim()));
    if (type === 'url') flags.typeMismatch = !/^[a-z][a-z0-9+.-]*:\S+$/i.test(value);
    const pattern = control.getAttribute('pattern');
    if (pattern) {
      try { flags.patternMismatch = !new RegExp(`^(?:${pattern})$`, 'v').test(value); } catch {
        try { flags.patternMismatch = !new RegExp(`^(?:${pattern})$`).test(value); } catch { /* an invalid pattern constrains nothing */ }
      }
    }
    const max = control.getAttribute('maxlength');
    const min = control.getAttribute('minlength');
    if (max !== null && control._dirtyValue && value.length > Number(max)) flags.tooLong = true;
    if (min !== null && control._dirtyValue && value.length < Number(min)) flags.tooShort = true;
    if (type === 'number' || type === 'range') {
      const n = Number(value);
      if (Number.isNaN(n)) flags.badInput = true;
      const lo = control.getAttribute('min');
      const hi = control.getAttribute('max');
      if (lo !== null && n < Number(lo)) flags.rangeUnderflow = true;
      if (hi !== null && n > Number(hi)) flags.rangeOverflow = true;
    }
  }
  const valid = !Object.values(flags).some(Boolean);
  return { ...flags, valid };
}

function validationMessage(control) {
  const v = control.validity;
  if (v.valid) return '';
  if (v.customError) return control._customMessage;
  if (v.valueMissing) return control.type === 'checkbox' ? 'Please check this box if you want to proceed.' : control.localName === 'select' ? 'Please select an item in the list.' : 'Please fill out this field.';
  if (v.typeMismatch) return control.type === 'email' ? 'Please enter an email address.' : 'Please enter a URL.';
  if (v.patternMismatch) return 'Please match the requested format.';
  if (v.tooShort) return `Please lengthen this text to ${control.getAttribute('minlength')} characters or more.`;
  if (v.tooLong) return `Please shorten this text to ${control.getAttribute('maxlength')} characters or less.`;
  if (v.rangeUnderflow) return `Value must be greater than or equal to ${control.getAttribute('min')}.`;
  if (v.rangeOverflow) return `Value must be less than or equal to ${control.getAttribute('max')}.`;
  if (v.badInput) return 'Please enter a number.';
  return 'Please enter a valid value.';
}

const controlMixin = {
  get form() { return formOwner(this); },
  get name() { return this.getAttribute('name') ?? ''; },
  set name(value) { this.setAttribute('name', value); },
  get disabled() { return this.hasAttribute('disabled'); },
  set disabled(value) { this.toggleAttribute('disabled', !!value); },
  get required() { return this.hasAttribute('required'); },
  set required(value) { this.toggleAttribute('required', !!value); },
  get validity() { return validityOf(this); },
  get validationMessage() { return validationMessage(this); },
  get willValidate() { return !this.matches(':disabled') && !this.hasAttribute('readonly'); },
  get labels() {
    const doc = this.ownerDocument;
    const out = this.id ? querySelectorAll(doc, `label[for="${this.id}"]`) : [];
    const wrapping = this.closest('label');
    if (wrapping && !out.includes(wrapping)) out.push(wrapping);
    return out;
  },
  setCustomValidity(message) { this._customMessage = String(message ?? ''); stateChanged(this); },
  checkValidity() {
    if (!this.willValidate || this.validity.valid) return true;
    this.dispatchEvent(new Event('invalid', { cancelable: true }));
    return false;
  },
  reportValidity() { return this.checkValidity(); },
};

function mixin(target, source) {
  for (const key of Object.keys(Object.getOwnPropertyDescriptors(source))) {
    Object.defineProperty(target.prototype, key, Object.getOwnPropertyDescriptor(source, key));
  }
}

export class HTMLInputElement extends HTMLElement {
  get type() {
    const type = (this.getAttribute('type') ?? 'text').toLowerCase();
    return ['hidden', 'text', 'search', 'tel', 'url', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number', 'range', 'color', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button'].includes(type) ? type : 'text';
  }
  set type(value) { this.setAttribute('type', value); }
  get value() {
    if (this.type === 'checkbox' || this.type === 'radio') return this.getAttribute('value') ?? 'on';
    if (this.type === 'file') return this._files?.length ? `C:\\fakepath\\${this._files[0].name}` : '';
    if (this._dirtyValue) return this._value;
    const value = this.getAttribute('value') ?? '';
    return ['text', 'search', 'tel', 'url', 'email', 'password', 'hidden'].includes(this.type) ? value.replace(/[\r\n]/g, '') : value;
  }
  set value(next) {
    if (this.type === 'checkbox' || this.type === 'radio') { this.setAttribute('value', next); return; }
    if (this.type === 'file') { if (next === '' || next == null) this._setFiles([]); return; }
    const text = next == null ? '' : String(next);
    if (this._dirtyValue && this._value === text) return;
    const before = standing(this);
    this._value = text;
    this._dirtyValue = true;
    if (standing(this) === before) changed(this); else stateChanged(this);
  }
  get defaultValue() { return this.getAttribute('value') ?? ''; }
  set defaultValue(value) { this.setAttribute('value', value); }
  get valueAsNumber() { const n = Number(this.value); return this.value === '' ? NaN : n; }
  set valueAsNumber(n) { this.value = Number.isNaN(n) ? '' : String(n); }
  get valueAsDate() { const d = new Date(this.value); return Number.isNaN(d.getTime()) ? null : d; }
  set valueAsDate(d) { this.value = d ? d.toISOString().slice(0, 10) : ''; }
  get checked() { return this._dirtyChecked ? this._checked : this.hasAttribute('checked'); }
  set checked(value) {
    const next = !!value;
    if (this._dirtyChecked && this._checked === next) return;
    this._checked = next;
    this._dirtyChecked = true;
    if (next && this.type === 'radio') uncheckGroup(this);
    stateChanged(this);
  }
  get defaultChecked() { return this.hasAttribute('checked'); }
  set defaultChecked(value) { this.toggleAttribute('checked', !!value); }
  get indeterminate() { return !!this._indeterminate; }
  set indeterminate(value) { this._indeterminate = !!value; stateChanged(this); }
  get placeholder() { return this.getAttribute('placeholder') ?? ''; }
  set placeholder(value) { this.setAttribute('placeholder', value); }
  get readOnly() { return this.hasAttribute('readonly'); }
  set readOnly(value) { this.toggleAttribute('readonly', !!value); }
  get multiple() { return this.hasAttribute('multiple'); }
  get min() { return this.getAttribute('min') ?? ''; }
  get max() { return this.getAttribute('max') ?? ''; }
  get step() { return this.getAttribute('step') ?? ''; }
  get pattern() { return this.getAttribute('pattern') ?? ''; }
  get maxLength() { return Number(this.getAttribute('maxlength') ?? -1); }
  get minLength() { return Number(this.getAttribute('minlength') ?? -1); }
  get autocomplete() { return this.getAttribute('autocomplete') ?? ''; }
  get files() {
    if (this.type !== 'file') return null;
    const list = [...(this._files ?? [])];
    list.item = (index) => list[index] ?? null;
    return list;
  }
  set files(list) { this._setFiles(list ? [...list] : []); }
  /** What the phone's picker chose: File-like `{ uri, name, type, size }` (React Native uploads by uri). */
  _setFiles(files) {
    // (A File made here, from a canvas say, stays itself: its file is written when it's sent.)
    this._files = files.map((f) => (f instanceof NativeBlob ? f : { lastModified: Date.now(), size: 0, type: 'application/octet-stream', ...f }));
    changed(this);
  }
  get selectionStart() { return this.value.length; }
  get selectionEnd() { return this.value.length; }
  setSelectionRange() {}
  select() {}
  setRangeText() {}
  showPicker() { this.ownerDocument._showPicker?.(this); }
  stepUp(n = 1) { this.value = String((Number(this.value) || 0) + n * (Number(this.step) || 1)); }
  stepDown(n = 1) { this.stepUp(-n); }
  click() {
    if (this.matches(':disabled')) return;
    const type = this.type;
    if (type === 'checkbox' || type === 'radio') {
      // Toggle first; a cancelled click puts it back (the legacy-pre-activation behaviour).
      const was = this.checked;
      if (type === 'checkbox') this.checked = !was;
      else this.checked = true;
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
      const proceed = this.dispatchEvent(event);
      if (!proceed) { this.checked = was; return; }
      if (type === 'radio' && was) return;
      activate(this, event);
      return;
    }
    HTMLElement.prototype.click.call(this);
  }
  _reset() {
    this._dirtyValue = false;
    this._dirtyChecked = false;
    stateChanged(this);
  }
}
mixin(HTMLInputElement, controlMixin);

function uncheckGroup(radio) {
  const name = radio.getAttribute('name');
  if (!name) return;
  const scope = radio.form ?? radio.getRootNode();
  for (const other of querySelectorAll(scope, 'input')) {
    if (other !== radio && other.type === 'radio' && other.getAttribute('name') === name && other.form === radio.form && other.checked) {
      other._checked = false;
      other._dirtyChecked = true;
      stateChanged(other);
    }
  }
}

export class HTMLTextAreaElement extends HTMLElement {
  get type() { return 'textarea'; }
  get value() { return this._dirtyValue ? this._value : this.textContent; }
  set value(next) {
    const text = next == null ? '' : String(next);
    if (this._dirtyValue && this._value === text) return;
    const before = standing(this);
    this._value = text;
    this._dirtyValue = true;
    if (standing(this) === before) changed(this); else stateChanged(this);
  }
  get defaultValue() { return this.textContent; }
  set defaultValue(value) { this.textContent = value; }
  get placeholder() { return this.getAttribute('placeholder') ?? ''; }
  set placeholder(value) { this.setAttribute('placeholder', value); }
  get rows() { return Number(this.getAttribute('rows') ?? 2); }
  get readOnly() { return this.hasAttribute('readonly'); }
  get textLength() { return this.value.length; }
  get selectionStart() { return this.value.length; }
  get selectionEnd() { return this.value.length; }
  setSelectionRange() {}
  select() {}
  _reset() { this._dirtyValue = false; changed(this); }
}
mixin(HTMLTextAreaElement, controlMixin);

export class HTMLSelectElement extends HTMLElement {
  get type() { return this.multiple ? 'select-multiple' : 'select-one'; }
  get multiple() { return this.hasAttribute('multiple'); }
  set multiple(value) { this.toggleAttribute('multiple', !!value); }
  get options() {
    const list = querySelectorAll(this, 'option');
    list.namedItem = (name) => list.find((o) => o.id === name || o.getAttribute('name') === name) ?? null;
    return list;
  }
  get length() { return this.options.length; }
  get selectedOptions() { return this.options.filter((o) => o.selected); }
  get selectedIndex() {
    const options = this.options;
    return options.findIndex((o) => o.selected);
  }
  set selectedIndex(index) {
    this.options.forEach((option, i) => { option._selected = i === index; option._dirtySelected = true; });
    stateChanged(this);
  }
  get value() {
    const selected = this.options.find((o) => o.selected);
    return selected ? selected.value : '';
  }
  set value(next) {
    const text = String(next);
    let found = false;
    for (const option of this.options) {
      const pick = !found && option.value === text;
      if (pick) found = true;
      option._selected = pick;
      option._dirtySelected = true;
    }
    stateChanged(this);
  }
  add(option, before) { insert(this, option, typeof before === 'number' ? this.options[before] ?? null : before ?? null); }
  item(index) { return this.options[index] ?? null; }
  namedItem(name) { return this.options.namedItem(name); }
  showPicker() { this.ownerDocument._showPicker?.(this); }
  _reset() { for (const option of this.options) option._dirtySelected = false; changed(this); }
}
mixin(HTMLSelectElement, controlMixin);

export class HTMLOptionElement extends HTMLElement {
  get value() { return this.getAttribute('value') ?? this.text; }
  set value(value) { this.setAttribute('value', value); }
  get text() { return this.textContent.replace(/\s+/g, ' ').trim(); }
  set text(value) { this.textContent = value; }
  get label() { return this.getAttribute('label') ?? this.text; }
  get disabled() { return this.hasAttribute('disabled') || !!this.closest('optgroup[disabled]'); }
  set disabled(value) { this.toggleAttribute('disabled', !!value); }
  get defaultSelected() { return this.hasAttribute('selected'); }
  set defaultSelected(value) { this.toggleAttribute('selected', !!value); }
  get select() { return this.closest('select'); }
  get selected() {
    const select = this.closest('select');
    if (this._dirtySelected) return !!this._selected;
    if (this.hasAttribute('selected')) {
      if (!select || select.multiple) return true;
      // The last option marked selected wins in a single select.
      const marked = select.options.filter((o) => !o._dirtySelected && o.hasAttribute('selected'));
      return marked[marked.length - 1] === this;
    }
    if (!select || select.multiple) return false;
    // Nothing selected in a single select: the first enabled option is.
    const options = select.options;
    if (options.some((o) => (o._dirtySelected ? o._selected : o.hasAttribute('selected')))) return false;
    return options.find((o) => !o.disabled) === this;
  }
  set selected(value) {
    const select = this.closest('select');
    if (value && select && !select.multiple) {
      for (const option of select.options) { option._selected = option === this; option._dirtySelected = true; }
    } else {
      this._selected = !!value;
      this._dirtySelected = true;
    }
    changed(select ?? this);
  }
  get index() { return this.closest('select')?.options.indexOf(this) ?? 0; }
  get form() { return this.closest('select')?.form ?? null; }
}

export class HTMLButtonElement extends HTMLElement {
  get type() {
    const type = (this.getAttribute('type') ?? 'submit').toLowerCase();
    return ['submit', 'reset', 'button'].includes(type) ? type : 'submit';
  }
  set type(value) { this.setAttribute('type', value); }
  get value() { return this.getAttribute('value') ?? ''; }
  set value(value) { this.setAttribute('value', value); }
  get formNoValidate() { return this.hasAttribute('formnovalidate'); }
  get formAction() { return resolveURL(this.ownerDocument, this.getAttribute('formaction') ?? this.form?.getAttribute('action') ?? ''); }
  get formMethod() { return (this.getAttribute('formmethod') ?? this.form?.method ?? 'get').toLowerCase(); }
  get commandForElement() { const id = this.getAttribute('commandfor'); return id ? this.ownerDocument.getElementById(id) : null; }
  get command() { return this.getAttribute('command') ?? ''; }
  get popoverTargetElement() { const id = this.getAttribute('popovertarget'); return id ? this.ownerDocument.getElementById(id) : null; }
}
mixin(HTMLButtonElement, controlMixin);
// A button has no value constraints: it is always valid.
Object.defineProperty(HTMLButtonElement.prototype, 'validity', { get() { return { valid: true }; } });

export class HTMLFieldSetElement extends HTMLElement {
  get elements() { return querySelectorAll(this, 'button, fieldset, input, object, output, select, textarea'); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { this.toggleAttribute('disabled', !!value); }
  get form() { return formOwner(this); }
  get name() { return this.getAttribute('name') ?? ''; }
  get type() { return 'fieldset'; }
  get validity() { return { valid: true }; }
  checkValidity() { return true; }
}

export class HTMLOutputElement extends HTMLElement {
  get value() { return this.textContent; }
  set value(text) { this.textContent = text; }
  get form() { return formOwner(this); }
  get name() { return this.getAttribute('name') ?? ''; }
  get type() { return 'output'; }
  get validity() { return { valid: true }; }
  checkValidity() { return true; }
}

export class HTMLLabelElement extends HTMLElement {
  get htmlFor() { return this.getAttribute('for') ?? ''; }
  set htmlFor(value) { this.setAttribute('for', value); }
  get control() {
    const id = this.getAttribute('for');
    if (id !== null) {
      const found = this.ownerDocument.getElementById(id) ?? this.getRootNode().getElementById?.(id);
      return found && (LISTED.has(found.localName) || found._formAssociated) ? found : null;
    }
    return querySelectorAll(this, 'button, input, select, textarea, meter, output, progress').find((e) => e.type !== 'hidden') ?? null;
  }
  get form() { return this.control?.form ?? null; }
}

export class HTMLAnchorElement extends HTMLElement {
  get href() { const href = this.getAttribute('href'); return href === null ? '' : resolveURL(this.ownerDocument, href); }
  set href(value) { this.setAttribute('href', value); }
  get target() { return this.getAttribute('target') ?? ''; }
  get rel() { return this.getAttribute('rel') ?? ''; }
  get relList() { return (this._relList ??= new DOMTokenList(this, 'rel')); }
  get download() { return this.getAttribute('download') ?? ''; }
  get text() { return this.textContent; }
  get pathname() { try { return new URL(this.href).pathname; } catch { return ''; } }
  get search() { try { return new URL(this.href).search; } catch { return ''; } }
  get hash() { try { return new URL(this.href).hash; } catch { return ''; } }
  get origin() { try { return new URL(this.href).origin; } catch { return ''; } }
  get host() { try { return new URL(this.href).host; } catch { return ''; } }
  get hostname() { try { return new URL(this.href).hostname; } catch { return ''; } }
  get protocol() { try { return new URL(this.href).protocol; } catch { return ''; } }
  toString() { return this.href; }
}

export class HTMLImageElement extends HTMLElement {
  get src() { const src = this.getAttribute('src'); return src === null ? '' : resolveURL(this.ownerDocument, src); }
  set src(value) { this.setAttribute('src', value); }
  get alt() { return this.getAttribute('alt') ?? ''; }
  set alt(value) { this.setAttribute('alt', value); }
  get width() { return Number(this.getAttribute('width') ?? 0); }
  get height() { return Number(this.getAttribute('height') ?? 0); }
  // Its picture is decoded (for a canvas to draw) only when a script waits for it: React Native's
  // own Image shows it on the screen.
  get complete() { return !this._skImageLoad || !!this._skImage || this._skImageSrc !== this.src; }
  get naturalWidth() { return this._skImage?.width() ?? this.width; }
  get naturalHeight() { return this._skImage?.height() ?? this.height; }
  addEventListener(type, listener, options) {
    super.addEventListener(type, listener, options);
    if ((type === 'load' || type === 'error') && canvasBackend()) queueMicrotask(() => loadImage(this));
  }
  get loading() { return this.getAttribute('loading') ?? 'auto'; }
  get currentSrc() { return this.src; }
  decode() {
    if (!canvasBackend()) return Promise.resolve();
    return loadImage(this).then((image) => { if (!image && this.src) throw Object.assign(new Error('The image could not be decoded.'), { name: 'EncodingError' }); });
  }
}

export class HTMLDialogElement extends HTMLElement {
  get open() { return this.hasAttribute('open'); }
  set open(value) { this.toggleAttribute('open', !!value); }
  get returnValue() { return this._returnValue ?? ''; }
  set returnValue(value) { this._returnValue = String(value); }
  show() { if (!this.open) { this._modal = false; this.setAttribute('open', ''); } }
  showModal() {
    if (this.open) return;
    this._modal = true;
    this.setAttribute('open', '');
    const focusable = this.querySelector('[autofocus]') ?? this.querySelector('input, select, textarea, button');
    if (focusable) focusable.focus();
  }
  close(value) {
    if (!this.open) return;
    if (value !== undefined) this._returnValue = String(value);
    this._modal = false;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  }
  requestClose(value) {
    if (this.dispatchEvent(new Event('cancel', { cancelable: true }))) this.close(value);
  }
}

export class HTMLDetailsElement extends HTMLElement {
  get open() { return this.hasAttribute('open'); }
  set open(value) { this.toggleAttribute('open', !!value); }
  _attributeChanged(name, old, value, differs) {
    super._attributeChanged(name, old, value, differs);
    if (name === 'open' && differs && (old === null) !== (value === null)) queueMicrotask(() => this.dispatchEvent(new Event('toggle')));
  }
}

export class HTMLProgressElement extends HTMLElement {
  get value() { return Number(this.getAttribute('value') ?? 0); }
  set value(value) { this.setAttribute('value', String(value)); }
  get max() { return Number(this.getAttribute('max') ?? 1); }
  set max(value) { this.setAttribute('max', String(value)); }
  get position() { return this.hasAttribute('value') ? this.value / this.max : -1; }
}

export class HTMLMeterElement extends HTMLProgressElement {
  get min() { return Number(this.getAttribute('min') ?? 0); }
}

export class HTMLTemplateElement extends HTMLElement {
  get content() {
    if (!this._content) {
      const inert = this.ownerDocument._inertDocument();
      this._content = inert.createDocumentFragment();
    }
    return this._content;
  }
}

export class HTMLSlotElement extends HTMLElement {
  get name() { return this.getAttribute('name') ?? ''; }
  set name(value) { this.setAttribute('name', value); }
  assignedNodes(options) {
    const root = this.getRootNode();
    const host = root.host;
    if (!host) return options?.flatten ? this.childNodes.slice() : [];
    const name = this.name;
    return host.childNodes.filter((n) => (n.nodeType === ELEMENT ? (n.getAttribute('slot') ?? '') === name : name === '' && n.nodeType === TEXT));
  }
  assignedElements(options) { return this.assignedNodes(options).filter((n) => n.nodeType === ELEMENT); }
  assign() {}
}

export class HTMLUnknownElement extends HTMLElement {}
export class HTMLDivElement extends HTMLElement {}
export class HTMLSpanElement extends HTMLElement {}
export class HTMLParagraphElement extends HTMLElement {}
export class HTMLHeadingElement extends HTMLElement {}
export class HTMLUListElement extends HTMLElement {}
export class HTMLOListElement extends HTMLElement {}
export class HTMLLIElement extends HTMLElement {}
export class HTMLTableElement extends HTMLElement {}
export class HTMLTableRowElement extends HTMLElement {}
export class HTMLTableCellElement extends HTMLElement {}
export class HTMLTableSectionElement extends HTMLElement {}
export class HTMLBRElement extends HTMLElement {}
export class HTMLHRElement extends HTMLElement {}
export class HTMLPreElement extends HTMLElement {}
export class HTMLStyleElement extends HTMLElement {}
export class HTMLScriptElement extends HTMLElement {}
export class HTMLLinkElement extends HTMLElement {}
export class HTMLMetaElement extends HTMLElement {}
export class HTMLBodyElement extends HTMLElement {}
export class HTMLHeadElement extends HTMLElement {}
export class HTMLHtmlElement extends HTMLElement {}
export class HTMLTimeElement extends HTMLElement {
  get dateTime() { return this.getAttribute('datetime') ?? ''; }
}
export class HTMLDataListElement extends HTMLElement {
  get options() { return querySelectorAll(this, 'option'); }
}
export class HTMLCanvasElement extends HTMLElement {}
Object.defineProperties(HTMLCanvasElement.prototype, Object.getOwnPropertyDescriptors(canvasElement));
export class HTMLIFrameElement extends HTMLElement {
  get src() { const src = this.getAttribute('src'); return src === null ? '' : resolveURL(this.ownerDocument, src); }
  set src(value) { this.setAttribute('src', value); }
  get srcdoc() { return this.getAttribute('srcdoc') ?? ''; }
  set srcdoc(value) { this.setAttribute('srcdoc', value); }
  get name() { return this.getAttribute('name') ?? ''; }
  set name(value) { this.setAttribute('name', value); }
  get allow() { return this.getAttribute('allow') ?? ''; }
  get sandbox() { return (this._sandbox ??= new DOMTokenList(this, 'sandbox')); }
  get loading() { return this.getAttribute('loading') ?? 'eager'; }
  /** Another origin's page: none of its document, and messages to it through the WebView. */
  get contentDocument() { return null; }
  get contentWindow() {
    const frame = this;
    return (this._contentWindow ??= {
      postMessage(message, targetOrigin = '/') {
        // Delivered only if the frame's page is still the origin named ('*' for any), as a browser checks.
        const target = typeof targetOrigin === 'object' ? targetOrigin?.targetOrigin ?? '/' : targetOrigin;
        let wanted;
        if (target === '*') wanted = '*';
        else if (target === '/') wanted = new URL(globalThis.location?.href ?? 'http://localhost/').origin;
        else { try { wanted = new URL(target).origin; } catch { throw Object.assign(new Error(`Invalid target origin '${target}'.`), { name: 'SyntaxError' }); } }
        const data = JSON.stringify(message ?? null);
        const origin = JSON.stringify(wanted);
        frame._webview?.current?.injectJavaScript(`(function(){var o=${origin};if(o==='*'||location.origin===o)window.dispatchEvent(new MessageEvent('message',{data:${data},origin:${JSON.stringify(new URL(globalThis.location?.href ?? 'http://localhost/').origin)}}));})();true;`);
      },
      get location() { return { href: frame.src }; },
      get parent() { return globalThis.window; },
      get top() { return globalThis.window; },
    });
  }
}
export class HTMLMediaElement extends HTMLElement {}
Object.defineProperties(HTMLMediaElement.prototype, Object.getOwnPropertyDescriptors(mediaElement));
Object.assign(HTMLMediaElement, { HAVE_NOTHING: 0, HAVE_METADATA: 1, HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3, HAVE_ENOUGH_DATA: 4, NETWORK_EMPTY: 0, NETWORK_IDLE: 1, NETWORK_LOADING: 2, NETWORK_NO_SOURCE: 3 });
export class HTMLVideoElement extends HTMLMediaElement {}
export class HTMLAudioElement extends HTMLMediaElement {}
export class HTMLPictureElement extends HTMLElement {}
export class HTMLSourceElement extends HTMLElement {}
export class SVGElement extends Element {
  get style() { return (this._style ??= styleDeclaration(this)); }
  get dataset() { return (this._dataset ??= dataset(this)); }
  get className() { return { baseVal: this.getAttribute('class') ?? '', animVal: this.getAttribute('class') ?? '' }; }
  set className(value) { this.setAttribute('class', value); }
  get ownerSVGElement() { return this.parentNode?.closest?.('svg') ?? null; }
  focus() {}
  blur() {}
}

const CLASSES = {
  form: HTMLFormElement, input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement,
  option: HTMLOptionElement, button: HTMLButtonElement, fieldset: HTMLFieldSetElement, output: HTMLOutputElement,
  label: HTMLLabelElement, a: HTMLAnchorElement, img: HTMLImageElement, dialog: HTMLDialogElement,
  details: HTMLDetailsElement, progress: HTMLProgressElement, meter: HTMLMeterElement, template: HTMLTemplateElement,
  slot: HTMLSlotElement, div: HTMLDivElement, span: HTMLSpanElement, p: HTMLParagraphElement,
  h1: HTMLHeadingElement, h2: HTMLHeadingElement, h3: HTMLHeadingElement, h4: HTMLHeadingElement, h5: HTMLHeadingElement, h6: HTMLHeadingElement,
  ul: HTMLUListElement, ol: HTMLOListElement, li: HTMLLIElement, table: HTMLTableElement, tr: HTMLTableRowElement,
  td: HTMLTableCellElement, th: HTMLTableCellElement, thead: HTMLTableSectionElement, tbody: HTMLTableSectionElement, tfoot: HTMLTableSectionElement,
  br: HTMLBRElement, hr: HTMLHRElement, pre: HTMLPreElement, style: HTMLStyleElement, script: HTMLScriptElement,
  link: HTMLLinkElement, meta: HTMLMetaElement, body: HTMLBodyElement, head: HTMLHeadElement, html: HTMLHtmlElement,
  time: HTMLTimeElement, datalist: HTMLDataListElement, canvas: HTMLCanvasElement, iframe: HTMLIFrameElement,
  video: HTMLVideoElement, audio: HTMLAudioElement, picture: HTMLPictureElement, source: HTMLSourceElement,
};

/** A fresh element of the right class for its tag (not upgraded: see the registry). */
export function createElementFor(doc, localName, namespace = HTML_NS, qualified = localName) {
  const Class = namespace === SVG_NS ? SVGElement : CLASSES[localName] ?? HTMLElement;
  const element = Object.create(Class.prototype);
  element._initElement(doc, localName, namespace, qualified);
  return element;
}

// ---- URL resolution --------------------------------------------------------------------------------

export function resolveURL(doc, href) {
  try {
    return new URL(href, doc?.URL || 'about:blank').href;
  } catch {
    return href;
  }
}

// ---- the custom element registry -------------------------------------------------------------------------

const VALID_NAME = /^[a-z][.0-9_a-z·À-ÖØ-öø-ͽͿ-῿‌-‍‿-⁀⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�-]*-[.0-9_a-z·À-ÖØ-öø-ͽͿ-῿‌-‍‿-⁀⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�-]*$/;

export class CustomElementRegistry {
  constructor(doc) {
    this._doc = doc;
    this._definitions = new Map(); // name → { name, constructor }
    this._waiting = new Map(); // name → [resolve]
  }
  define(name, constructor, options = {}) {
    if (!VALID_NAME.test(name)) throw domError('SyntaxError', `Failed to execute 'define' on 'CustomElementRegistry': "${name}" is not a valid custom element name`);
    if (this._definitions.has(name)) throw domError('NotSupportedError', `Failed to execute 'define' on 'CustomElementRegistry': the name "${name}" has already been used with this registry`);
    if ([...this._definitions.values()].some((d) => d.constructor === constructor)) throw domError('NotSupportedError', "Failed to execute 'define' on 'CustomElementRegistry': this constructor has already been used with this registry");
    const definition = { name, constructor, extends: options.extends ?? null };
    this._definitions.set(name, definition);
    constructor._formAssociated = !!constructor.formAssociated;
    // Upgrade the matching elements already in the document, in tree order.
    for (const element of [...elementsOf(this._doc)]) {
      if (!element._upgraded && element.localName === name) {
        this._tryUpgrade(element);
        if (element._upgraded && element.isConnected && typeof element.connectedCallback === 'function') {
          try { element.connectedCallback(); } catch (error) { console.error(error); }
        }
      }
    }
    for (const resolve of this._waiting.get(name) ?? []) resolve(constructor);
    this._waiting.delete(name);
  }
  get(name) { return this._definitions.get(name)?.constructor; }
  getName(constructor) { return [...this._definitions.values()].find((d) => d.constructor === constructor)?.name ?? null; }
  whenDefined(name) {
    const found = this._definitions.get(name);
    if (found) return Promise.resolve(found.constructor);
    return new Promise((resolve) => {
      const list = this._waiting.get(name) ?? [];
      list.push(resolve);
      this._waiting.set(name, list);
    });
  }
  upgrade(root) { for (const element of elementsOf(root)) if (!element._upgraded) this._tryUpgrade(element); }
  _byConstructor(constructor) { return [...this._definitions.values()].find((d) => d.constructor === constructor) ?? null; }
  _tryUpgrade(element) {
    if (element._upgraded || element._upgrading) return;
    const definition = this._definitions.get(element.localName);
    if (!definition || element.namespaceURI !== HTML_NS) return;
    element._upgrading = true;
    const { constructor } = definition;
    Object.setPrototypeOf(element, constructor.prototype);
    element._formAssociated = !!constructor.formAssociated;
    upgrading = element;
    try {
      const made = new constructor();
      if (made !== element) throw new TypeError('a custom element constructor must not return a different object');
      element._upgraded = true;
    } catch (error) {
      console.error(error);
      element._failed = true;
    } finally {
      upgrading = null;
      element._upgrading = false;
    }
    if (!element._upgraded) return;
    // Reactions for the attributes the element already has.
    const observed = constructor.observedAttributes;
    if (observed && typeof element.attributeChangedCallback === 'function') {
      for (const name of [...observed]) {
        const value = element.getAttribute(name);
        if (value !== null) {
          try { element.attributeChangedCallback(name, null, value); } catch (error) { console.error(error); }
        }
      }
    }
  }
}

// ---- Document ----------------------------------------------------------------------------------------

let activeDocument = null;
/** The document `new Text()`, `new HTMLElement()` and friends belong to. */
export const currentDocument = () => activeDocument;

export class Document extends Node {
  constructor(options = {}) {
    super();
    this._initNode(null, DOCUMENT);
    this.ownerDocument = null;
    this._inert = !!options.inert;
    this._live = !options.inert;
    this._registry = options.inert ? null : new CustomElementRegistry(this);
    this._activeElement = null;
    this.URL = options.url ?? 'about:blank';
    this.defaultView = null;
    this.adoptedStyleSheets = [];
    this.styleSheets = [];
    this.readyState = 'complete';
    this.visibilityState = 'visible';
    this.hidden = false;
    this.cookie = '';
    this.referrer = '';
    this.characterSet = 'UTF-8';
    this.contentType = 'text/html';
    this.compatMode = 'CSS1Compat';
    this.fonts = { ready: Promise.resolve(), check: () => true, load: () => Promise.resolve([]), add() {}, delete() {}, forEach() {} };
    if (!activeDocument && !options.inert) activeDocument = this;
    if (!options.inert) {
      const html = createElementFor(this, 'html');
      const head = createElementFor(this, 'head');
      const body = createElementFor(this, 'body');
      html.parentNode = this;
      this.childNodes.push(html);
      html._index = 0;
      head.parentNode = html; head._index = 0;
      body.parentNode = html; body._index = 1;
      html.childNodes.push(head, body);
    }
  }
  get nodeName() { return '#document'; }
  get documentElement() { return this.childNodes.find((n) => n.nodeType === ELEMENT) ?? null; }
  get head() { return this.documentElement?.childNodes.find((n) => n.localName === 'head') ?? null; }
  get body() { return this.documentElement?.childNodes.find((n) => n.localName === 'body') ?? null; }
  get activeElement() { return this._activeElement ?? this.body; }
  get location() { return this.defaultView?.location ?? null; }
  get documentURI() { return this.URL; }
  get title() { return this.querySelector('title')?.textContent ?? ''; }
  set title(text) {
    let title = this.querySelector('title');
    if (!title) { title = this.createElement('title'); this.head?.append(title); }
    title.textContent = text;
  }
  get children() { return this.childNodes.filter((n) => n.nodeType === ELEMENT); }
  get scrollingElement() { return this.documentElement; }
  get customElements() { return this._registry; }
  get forms() { return this.querySelectorAll('form'); }
  get links() { return this.querySelectorAll('a[href]'); }
  get images() { return this.querySelectorAll('img'); }
  hasFocus() { return true; }
  _inertDocument() {
    if (this._inert) return this;
    return (this._inertDoc ??= Object.assign(new Document({ inert: true, url: this.URL }), { _host: this }));
  }

  createElement(name, options) {
    const localName = String(name).toLowerCase();
    if (!/^[a-z][^\s/>\u0000]*$/i.test(localName)) throw domError('InvalidCharacterError', `Failed to execute 'createElement' on 'Document': The tag name provided ('${name}') is not a valid name.`);
    const element = createElementFor(this, localName);
    if (options?.is) element._isValue = options.is;
    if (!this._inert && this._registry && localName.includes('-')) this._registry._tryUpgrade(element);
    return element;
  }
  createElementNS(namespace, qualified) {
    const local = qualified.includes(':') ? qualified.split(':')[1] : qualified;
    if (namespace === HTML_NS || namespace == null) return this.createElement(local);
    return createElementFor(this, namespace === SVG_NS ? local : local, namespace, qualified);
  }
  createTextNode(data) {
    const node = Object.create(Text.prototype);
    node._initNode(this, TEXT);
    node._data = String(data);
    return node;
  }
  createComment(data) {
    const node = Object.create(Comment.prototype);
    node._initNode(this, COMMENT);
    node._data = String(data);
    return node;
  }
  createProcessingInstruction(target, data) {
    const node = Object.create(ProcessingInstruction.prototype);
    node._initNode(this, PI);
    node.target = target;
    node._data = String(data);
    return node;
  }
  createCDATASection(data) { return this.createTextNode(data); }
  createDocumentFragment() {
    const node = Object.create(DocumentFragment.prototype);
    node._initNode(this, FRAGMENT);
    return node;
  }
  createAttribute(name) { return { name, value: '' }; }
  createEvent(kind) {
    const event = new Event('');
    event.initEvent = (type, bubbles, cancelable) => { event.type = type; event.bubbles = !!bubbles; event.cancelable = !!cancelable; };
    event.initCustomEvent = (type, bubbles, cancelable, detail) => { event.initEvent(type, bubbles, cancelable); event.detail = detail; };
    return event;
  }
  importNode(node, deep = false) {
    if (node.nodeType === DOCUMENT) throw domError('NotSupportedError', 'a document cannot be imported');
    return cloneInto(node, this, deep, this);
  }
  adoptNode(node) {
    if (node.parentNode) remove(node);
    adopt(node, this);
    if (!this._inert && this._registry) for (const element of elementsOf(node)) if (!element._upgraded) this._registry._tryUpgrade(element);
    return node;
  }
  getElementById(id) {
    const stack = [...this.childNodes];
    while (stack.length) {
      const node = stack.shift();
      if (node.nodeType === ELEMENT) {
        if (node.getAttribute('id') === id) return node;
        stack.unshift(...node.childNodes);
      }
    }
    return null;
  }
  getElementsByTagName(name) { return querySelectorAll(this, name); }
  getElementsByClassName(names) { return querySelectorAll(this, names.trim().split(/\s+/).map((n) => `.${n}`).join('')); }
  getElementsByName(name) { return querySelectorAll(this, `[name="${name}"]`); }
  querySelector(selector) { return querySelectorAll(this, selector)[0] ?? null; }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }
  append(...nodes) { insert(this, toNode(this, nodes), null); }
  prepend(...nodes) { insert(this, toNode(this, nodes), this.firstChild); }
  replaceChildren(...nodes) { removeAll(this); if (nodes.length) insert(this, toNode(this, nodes), null); }
  createTreeWalker(root, whatToShow = 0xffffffff, filter = null) { return new TreeWalker(root, whatToShow, filter); }
  createNodeIterator(root, whatToShow = 0xffffffff, filter = null) {
    const walker = new TreeWalker(root, whatToShow, filter);
    let first = true;
    return {
      root,
      nextNode: () => {
        if (first) { first = false; if (accepts(root, whatToShow, filter)) return root; }
        return walker.nextNode();
      },
      previousNode: () => null,
      detach() {},
    };
  }
  createRange() { return new Range(this); }
  getSelection() { return null; }
  elementFromPoint() { return null; }
  elementsFromPoint() { return []; }
  startViewTransition(update) {
    const done = Promise.resolve().then(() => update?.());
    return { finished: done, ready: done, updateCallbackDone: done, skipTransition() {} };
  }
}

// ---- traversal --------------------------------------------------------------------------------------------

export const NodeFilter = Object.freeze({
  FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3,
  SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 0x1, SHOW_ATTRIBUTE: 0x2, SHOW_TEXT: 0x4, SHOW_CDATA_SECTION: 0x8,
  SHOW_PROCESSING_INSTRUCTION: 0x80, SHOW_COMMENT: 0x80 << 1, SHOW_DOCUMENT: 0x100, SHOW_DOCUMENT_FRAGMENT: 0x400,
});

function accepts(node, whatToShow, filter) {
  if (!(whatToShow & (1 << (node.nodeType - 1)))) return false;
  if (!filter) return true;
  const verdict = typeof filter === 'function' ? filter(node) : filter.acceptNode(node);
  return verdict === NodeFilter.FILTER_ACCEPT;
}

export class TreeWalker {
  constructor(root, whatToShow, filter) {
    this.root = root;
    this.whatToShow = whatToShow;
    this.filter = filter;
    this.currentNode = root;
  }
  _following(node) {
    if (node.firstChild) return node.firstChild;
    for (let at = node; at && at !== this.root; at = at.parentNode) {
      if (at.nextSibling) return at.nextSibling;
    }
    return null;
  }
  nextNode() {
    for (let at = this._following(this.currentNode); at; at = this._following(at)) {
      if (accepts(at, this.whatToShow, this.filter)) return (this.currentNode = at);
    }
    return null;
  }
  previousNode() {
    const all = [];
    const visit = (node) => { for (const child of node.childNodes) { all.push(child); visit(child); } };
    visit(this.root);
    for (let i = all.indexOf(this.currentNode) - 1; i >= 0; i--) {
      if (accepts(all[i], this.whatToShow, this.filter)) return (this.currentNode = all[i]);
    }
    return null;
  }
  parentNode() {
    for (let at = this.currentNode.parentNode; at && at !== this.root.parentNode; at = at.parentNode) {
      if (accepts(at, this.whatToShow, this.filter)) return (this.currentNode = at);
      if (at === this.root) break;
    }
    return null;
  }
  firstChild() {
    const child = this.currentNode.childNodes.find((n) => accepts(n, this.whatToShow, this.filter));
    return child ? (this.currentNode = child) : null;
  }
  lastChild() {
    const child = findLast(this.currentNode.childNodes, (n) => accepts(n, this.whatToShow, this.filter));
    return child ? (this.currentNode = child) : null;
  }
  nextSibling() {
    for (let at = this.currentNode.nextSibling; at; at = at.nextSibling) if (accepts(at, this.whatToShow, this.filter)) return (this.currentNode = at);
    return null;
  }
  previousSibling() {
    for (let at = this.currentNode.previousSibling; at; at = at.previousSibling) if (accepts(at, this.whatToShow, this.filter)) return (this.currentNode = at);
    return null;
  }
}

/** Ranges between siblings, which is what blocks clear (setStartAfter, setEndBefore, deleteContents). */
export class Range {
  constructor(doc) {
    this._doc = doc;
    this.startContainer = doc;
    this.startOffset = 0;
    this.endContainer = doc;
    this.endOffset = 0;
  }
  get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
  get commonAncestorContainer() { return this.startContainer; }
  setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
  setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
  setStartBefore(node) { this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node)); }
  setStartAfter(node) { this.setStart(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1); }
  setEndBefore(node) { this.setEnd(node.parentNode, node.parentNode.childNodes.indexOf(node)); }
  setEndAfter(node) { this.setEnd(node.parentNode, node.parentNode.childNodes.indexOf(node) + 1); }
  selectNode(node) { this.setStartBefore(node); this.setEndAfter(node); }
  selectNodeContents(node) { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); }
  collapse(toStart) { if (toStart) this.setEnd(this.startContainer, this.startOffset); else this.setStart(this.endContainer, this.endOffset); }
  _nodes() {
    if (this.startContainer !== this.endContainer) throw new Error('native DOM ranges span one parent');
    return this.startContainer.childNodes.slice(this.startOffset, this.endOffset);
  }
  deleteContents() {
    for (const node of this._nodes()) remove(node);
    this.endOffset = this.startOffset;
  }
  extractContents() {
    const fragment = this._doc.createDocumentFragment();
    for (const node of this._nodes()) insert(fragment, node, null);
    this.endOffset = this.startOffset;
    return fragment;
  }
  cloneContents() {
    const fragment = this._doc.createDocumentFragment();
    for (const node of this._nodes()) insert(fragment, node.cloneNode(true), null);
    return fragment;
  }
  insertNode(node) { insert(this.startContainer, node, this.startContainer.childNodes[this.startOffset] ?? null); }
  createContextualFragment(html) {
    const fragment = this._doc.createDocumentFragment();
    parseInto(fragment, html, this._doc);
    return fragment;
  }
  getBoundingClientRect() { return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }; }
  getClientRects() { return []; }
  cloneRange() { const r = new Range(this._doc); Object.assign(r, this); return r; }
  detach() {}
}

export { CustomEvent, Event };
