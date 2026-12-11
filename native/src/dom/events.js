// Events for the native DOM: EventTarget, Event and the event classes components construct,
// dispatched the way a browser does (capture, target, bubble; `composed` crosses shadow roots).

export class Event {
  static NONE = 0;
  static CAPTURING_PHASE = 1;
  static AT_TARGET = 2;
  static BUBBLING_PHASE = 3;
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError("Failed to construct 'Event': 1 argument required");
    this.type = String(type);
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.composed = !!init.composed;
    this.defaultPrevented = false;
    this.isTrusted = false;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.timeStamp = Date.now();
    this._stop = false;
    this._stopNow = false;
    this._path = [];
    this._passive = false;
  }
  get srcElement() { return this.target; }
  get cancelBubble() { return this._stop; }
  set cancelBubble(value) { if (value) this._stop = true; }
  get returnValue() { return !this.defaultPrevented; }
  set returnValue(value) { if (!value) this.preventDefault(); }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = true; this._stopNow = true; }
  preventDefault() { if (this.cancelable && !this._passive) this.defaultPrevented = true; }
  composedPath() { return this._path.slice(); }
}

export class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

export class UIEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? 0;
    this.view = init.view ?? null;
  }
}

export class MouseEvent extends UIEvent {
  constructor(type, init = {}) {
    super(type, init);
    for (const key of ['clientX', 'clientY', 'screenX', 'screenY', 'pageX', 'pageY', 'offsetX', 'offsetY', 'button', 'buttons']) this[key] = init[key] ?? 0;
    for (const key of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) this[key] = !!init[key];
    this.relatedTarget = init.relatedTarget ?? null;
  }
  getModifierState(key) { return !!this[`${key.toLowerCase()}Key`]; }
}

export class PointerEvent extends MouseEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'touch';
    this.isPrimary = init.isPrimary ?? true;
  }
}

export class KeyboardEvent extends UIEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.repeat = !!init.repeat;
    this.isComposing = !!init.isComposing;
    for (const key of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) this[key] = !!init[key];
  }
  getModifierState(key) { return !!this[`${key.toLowerCase()}Key`]; }
}

export class FocusEvent extends UIEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.relatedTarget = init.relatedTarget ?? null;
  }
}

export class InputEvent extends UIEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.data = init.data ?? null;
    this.inputType = init.inputType ?? '';
    this.isComposing = !!init.isComposing;
  }
}

export class SubmitEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.submitter = init.submitter ?? null;
  }
}

export class ToggleEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.oldState = init.oldState ?? '';
    this.newState = init.newState ?? '';
  }
}

export class AnimationEvent extends Event {}
export class TransitionEvent extends Event {}
export class ErrorEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.error = init.error;
    this.message = init.message ?? '';
  }
}
export class PromiseRejectionEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.promise = init.promise;
    this.reason = init.reason;
  }
}

/** Report an error thrown by a listener without stopping the dispatch (window.reportError). */
export function reportError(error) {
  const handler = globalThis.ErrorUtils?.reportError ?? globalThis.ErrorUtils?.getGlobalHandler?.();
  if (typeof handler === 'function') handler(error);
  else console.error(error);
}

export class EventTarget {
  constructor() {
    this._listeners = null; // type → [{ callback, capture, once, passive, signal }]
  }
  addEventListener(type, callback, options) {
    if (!callback) return;
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    const once = typeof options === 'object' && !!options?.once;
    const passive = typeof options === 'object' && !!options?.passive;
    const signal = typeof options === 'object' ? options?.signal : undefined;
    if (signal?.aborted) return;
    this._listeners ??= new Map();
    let list = this._listeners.get(type);
    if (!list) this._listeners.set(type, (list = []));
    if (list.some((l) => l.callback === callback && l.capture === capture)) return;
    const listener = { callback, capture, once, passive, removed: false };
    list.push(listener);
    signal?.addEventListener?.('abort', () => this.removeEventListener(type, callback, { capture }));
  }
  removeEventListener(type, callback, options) {
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    const list = this._listeners?.get(type);
    if (!list) return;
    const index = list.findIndex((l) => l.callback === callback && l.capture === capture);
    if (index >= 0) {
      list[index].removed = true;
      list.splice(index, 1);
    }
  }
  /** The target an event goes to next, bubbling: overridden by nodes. */
  _parentFor() { return null; }
  dispatchEvent(event) {
    if (!(event instanceof Event)) throw new TypeError("Failed to execute 'dispatchEvent': parameter 1 is not of type 'Event'");
    event.target = this;
    event._stop = false;
    event._stopNow = false;
    const path = [this];
    for (let at = this._parentFor(event); at; at = at._parentFor(event)) path.push(at);
    event._path = path;
    // Retargeting: a listener above a shadow root sees the host as the target.
    const targetFor = (index) => {
      let target = this;
      for (let k = 0; k < index; k++) {
        if (path[k].nodeType === 11 && path[k].host && path[k + 1] === path[k].host) target = path[k].host;
      }
      return target;
    };
    const run = (node, phase, index) => {
      const list = node._listeners?.get(event.type);
      if (!list || !list.length) return;
      event.currentTarget = node;
      event.eventPhase = phase;
      event.target = targetFor(index);
      for (const listener of list.slice()) {
        if (listener.removed) continue;
        if (phase === Event.CAPTURING_PHASE && !listener.capture) continue;
        if (phase === Event.BUBBLING_PHASE && listener.capture) continue;
        if (listener.once) node.removeEventListener(event.type, listener.callback, { capture: listener.capture });
        event._passive = listener.passive;
        try {
          if (typeof listener.callback === 'function') listener.callback.call(node, event);
          else listener.callback.handleEvent(event);
        } catch (error) {
          reportError(error);
        }
        event._passive = false;
        if (event._stopNow) break;
      }
    };
    for (let k = path.length - 1; k > 0 && !event._stop; k--) run(path[k], Event.CAPTURING_PHASE, k);
    if (!event._stop) {
      // At the target, capture listeners run before the others.
      const list = this._listeners?.get(event.type);
      if (list) {
        event.currentTarget = this;
        event.eventPhase = Event.AT_TARGET;
        event.target = this;
        for (const listener of list.slice().sort((a, b) => Number(b.capture) - Number(a.capture))) {
          if (listener.removed) continue;
          if (listener.once) this.removeEventListener(event.type, listener.callback, { capture: listener.capture });
          event._passive = listener.passive;
          try {
            if (typeof listener.callback === 'function') listener.callback.call(this, event);
            else listener.callback.handleEvent(event);
          } catch (error) {
            reportError(error);
          }
          event._passive = false;
          if (event._stopNow) break;
        }
      }
    }
    if (event.bubbles) for (let k = 1; k < path.length && !event._stop; k++) run(path[k], Event.BUBBLING_PHASE, k);
    event.currentTarget = null;
    event.eventPhase = 0;
    event.target = targetFor(0);
    return !event.defaultPrevented;
  }
}

export class AbortSignalShim extends EventTarget {}
