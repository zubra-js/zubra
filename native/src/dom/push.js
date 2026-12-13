// Notifications and push on a phone, with the web's API: `Notification`, `navigator.serviceWorker`
// (a registration that does what a page's service worker would for alerts), `PushManager` and
// `PushSubscription`. A page's code turns alerts on as it does in a browser; underneath, the
// backend (expo-notifications, set by the renderer) asks the phone's permission and gets the
// device's push token. A subscription's endpoint is `expo:ExponentPushToken[…]`, which a server
// sends to through Expo's push service rather than Web Push (its keys are empty).
//
// A service worker's script itself never runs (the app runs no code from the server): what HQ's
// does — show an alert, open its page when it's tapped — the phone does natively.

import { EventTarget, Event } from './events.js';

let backend = null;

/**
 * `{ permission(), requestPermission(), subscribe(options), getSubscription(), unsubscribe(), show(title, options), shown(), close(tag) }`
 */
export function setPushBackend(next) { backend = next; }

const notSupported = (what) => Object.assign(new Error(`${what} needs expo-notifications (and a development build: Expo Go has no push).`), { name: 'NotSupportedError' });

export class NativeNotification extends EventTarget {
  static get permission() { return backend?.permission() ?? 'denied'; }
  static async requestPermission(callback) {
    const result = backend ? await backend.requestPermission() : 'denied';
    callback?.(result);
    return result;
  }
  static get maxActions() { return 2; }
  constructor(title, options = {}) {
    super();
    this.title = String(title);
    Object.assign(this, { body: '', tag: '', icon: '', badge: '', image: '', data: null, lang: '', dir: 'auto', silent: false, requireInteraction: false, actions: [], ...options });
    this.onclick = null;
    this.onclose = null;
    this.onerror = null;
    this.onshow = null;
    if (NativeNotification.permission !== 'granted') {
      queueMicrotask(() => this._fire('error'));
      return;
    }
    Promise.resolve(backend.show(this.title, options, this)).then(() => this._fire('show'), () => this._fire('error'));
  }
  _fire(type) {
    const event = new Event(type);
    this[`on${type}`]?.(event);
    this.dispatchEvent?.(event);
  }
  close() { backend?.close?.(this.tag); this._fire('close'); }
}

export class PushSubscription {
  constructor({ endpoint, expirationTime = null, options = {} }) {
    this.endpoint = endpoint;
    this.expirationTime = expirationTime;
    this.options = options;
  }
  /** Web Push's encryption keys: none for a phone's push token (the server sends it through Expo). */
  getKey() { return new ArrayBuffer(0); }
  toJSON() { return { endpoint: this.endpoint, expirationTime: this.expirationTime, keys: { p256dh: '', auth: '' } }; }
  async unsubscribe() { if (backend) await backend.unsubscribe(); return true; }
}

export class PushManager {
  static get supportedContentEncodings() { return ['aes128gcm']; }
  async subscribe(options = {}) {
    if (!backend) throw notSupported('Push');
    if ((await backend.requestPermission()) !== 'granted') throw Object.assign(new Error('Permission to show alerts was not given.'), { name: 'NotAllowedError' });
    const token = await backend.subscribe(options);
    return new PushSubscription({ endpoint: `expo:${token}`, options });
  }
  async getSubscription() {
    const token = backend ? await backend.getSubscription() : null;
    return token ? new PushSubscription({ endpoint: `expo:${token}` }) : null;
  }
  async permissionState() { return backend?.permission() === 'granted' ? 'granted' : backend?.permission() === 'denied' ? 'denied' : 'prompt'; }
}

export class ServiceWorkerRegistration extends EventTarget {
  constructor(scriptURL, scope) {
    super();
    this.scope = scope;
    this.pushManager = new PushManager();
    // The worker's script is the server's: never run, so there's no installing or waiting one.
    this.active = { scriptURL, state: 'activated', postMessage() {}, addEventListener() {}, removeEventListener() {} };
    this.installing = null;
    this.waiting = null;
    this.navigationPreload = { enable: async () => {}, disable: async () => {}, setHeaderValue: async () => {}, getState: async () => ({ enabled: false }) };
    this.updateViaCache = 'imports';
  }
  async showNotification(title, options = {}) {
    if (NativeNotification.permission !== 'granted') throw new TypeError('No permission to show alerts.');
    await backend.show(String(title), options);
  }
  async getNotifications(filter = {}) {
    const shown = (await backend?.shown?.()) ?? [];
    return shown.filter((n) => !filter.tag || n.tag === filter.tag).map((n) => ({ ...n, close: () => backend.close?.(n.tag) }));
  }
  async update() { return this; }
  async unregister() { return true; }
}

export class ServiceWorkerContainer extends EventTarget {
  constructor() {
    super();
    this.controller = null;
    this._registration = null;
    let resolve;
    this.ready = new Promise((done) => { resolve = done; });
    this._resolveReady = resolve;
    this.oncontrollerchange = null;
    this.onmessage = null;
  }
  async register(scriptURL, options = {}) {
    const url = new URL(scriptURL, globalThis.location?.href ?? 'http://localhost/');
    const scope = new URL(options.scope ?? './', url).href;
    this._registration ??= new ServiceWorkerRegistration(url.href, scope);
    this._resolveReady(this._registration);
    return this._registration;
  }
  async getRegistration() { return this._registration ?? undefined; }
  async getRegistrations() { return this._registration ? [this._registration] : []; }
  startMessages() {}
}

/** Installs these on the window (and navigator.serviceWorker), where the platform has none of its own. */
export function installPush(window) {
  const define = (name, value) => { if (window[name] === undefined) { try { Object.defineProperty(window, name, { value, configurable: true, writable: true }); } catch { /* fixed */ } } };
  define('Notification', NativeNotification);
  define('PushManager', PushManager);
  define('PushSubscription', PushSubscription);
  define('ServiceWorkerRegistration', ServiceWorkerRegistration);
  define('ServiceWorkerContainer', ServiceWorkerContainer);
  const navigator = window.navigator;
  if (navigator && navigator.serviceWorker === undefined) {
    try { Object.defineProperty(navigator, 'serviceWorker', { value: new ServiceWorkerContainer(), configurable: true }); } catch { /* frozen */ }
  }
}
