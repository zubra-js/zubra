// A sandbox for the app's Android JavaScript bundle: what the phone's native side gives the
// bundle (TurboModules, Fabric's UIManager, Expo's host object), stubbed, so the bundle can run in
// Node. Fabric's calls are recorded as a tree of native views; fetch is Node's, so the app reaches
// the example server as it would from the phone.
'use strict';
const vm = require('node:vm');

/** A value that answers anything: a native module this test doesn't care about. */
function anything() {
  const fn = function () {};
  return new Proxy(fn, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => 0;
      if (key === 'then') return undefined;
      if (key === Symbol.iterator) return function* () {};
      if (key === 'length') return 0;
      if (key === 'toString') return () => '';
      return anything();
    },
    apply: () => anything(),
    construct: () => anything(),
  });
}

function load(bundle, { log = () => {} } = {}) {
  const modules = {
    PlatformConstants: { getConstants: () => ({ reactNativeVersion: { major: 0, minor: 88, patch: 2, prerelease: null }, Version: 35, Release: '15', Serial: '', Fingerprint: '', Model: 'Sandbox', ServerHost: 'localhost', uiMode: 'normal', Brand: 'zubra', Manufacturer: 'zubra', isTesting: true, isDisableAnimations: true }) },
    DeviceInfo: { getConstants: () => ({ Dimensions: { window: { width: 390, height: 844, scale: 2, fontScale: 1 }, screen: { width: 390, height: 844, scale: 2, fontScale: 1 } } }) },
    I18nManager: { getConstants: () => ({ isRTL: false, doLeftAndRightSwapInRTL: true, localeIdentifier: 'en_US' }) },
    Appearance: { getColorScheme: () => 'light', addListener() {}, removeListeners() {} },
    SourceCode: { getConstants: () => ({ scriptURL: 'http://localhost:8081/index.bundle' }) },
    StatusBarManager: { getConstants: () => ({ HEIGHT: 24 }), setStyle() {}, setHidden() {}, setTranslucent() {}, setColor() {} },
    NativeMicrotasksCxx: { queueMicrotask: (fn) => queueMicrotask(fn) },
    NativeIdleCallbacksCxx: { requestIdleCallback: (fn) => setTimeout(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1), cancelIdleCallback: (id) => clearTimeout(id) },
  };
  const turbo = (name) => (modules[name] ? new Proxy(modules[name], { get: (t, k) => (k in t ? t[k] : anything()) }) : anything());
  let root = [];
  let views = 0;
  const fabric = {
    createNode(tag, viewName, rootTag, props, handle) { views++; return { tag, viewName, props, handle, children: [] }; },
    cloneNodeWithNewProps: (node, props) => ({ ...node, props: { ...node.props, ...props } }),
    cloneNodeWithNewChildren: (node) => ({ ...node, children: [] }),
    cloneNodeWithNewChildrenAndProps: (node, props) => ({ ...node, props: { ...node.props, ...props }, children: [] }),
    cloneNode: (node) => ({ ...node }),
    createChildSet: () => [],
    appendChild(parent, child) { parent.children.push(child); },
    appendChildToSet(set, child) { set.push(child); },
    completeRoot(_, set) { root = set; },
    registerEventHandler(fn) { sandbox.__dispatchEvent = fn; },
    setNativeProps() {}, dispatchCommand() {}, sendAccessibilityEvent() {}, measure() {}, measureInWindow() {}, measureLayout() {},
    getBoundingClientRect: () => [0, 0, 0, 0], findShadowNodeByTag_DEPRECATED: () => null, findNodeAtPoint() {}, configureNextLayoutAnimation() {},
    unstable_DefaultEventPriority: 32, unstable_DiscreteEventPriority: 2, unstable_getCurrentEventPriority: () => 32,
  };
  class Emitter { addListener() { return { remove() {} }; } removeListener() {} removeAllListeners() {} emit() {} listenerCount() { return 0; } }
  const errors = [];
  const sandbox = {
    console: { ...console, log, info: log, debug: () => {}, warn: (...a) => log('warn:', ...a), error: (...a) => { errors.push(a.map((x) => x?.stack ?? String(x)).join(' ')); log('error:', ...a); } },
    setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, queueMicrotask, atob, btoa, TextEncoder, TextDecoder,
    __DEV__: true, RN$Bridgeless: true, RN$enableMicrotasksInReact: true,
    nativeFabricUIManager: fabric, __turboModuleProxy: turbo, nativeModuleProxy: new Proxy({}, { get: (_, k) => turbo(k) }),
    __nativeComponentRegistry__hasComponent: () => true, RN$unstable_hasComponent: () => true,
    nativeCallSyncHook: () => null, performance: { now: () => performance.now() },
    RN$registerCallableModule: (name, fn) => { (sandbox.__callable ??= {})[name] = fn; },
    expo: {
      EventEmitter: Emitter, NativeModule: Emitter, SharedObject: Emitter, SharedRef: Emitter,
      modules: new Proxy({}, { get: () => anything() }), uuidv4: () => 'uuid', uuidv5: () => 'uuid', getViewConfig: () => null, reloadAppAsync() {},
    },
  };
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInContext(bundle, vm.createContext(sandbox), { filename: 'index.bundle' });
  sandbox.ErrorUtils?.setGlobalHandler((error) => errors.push(error.stack ?? String(error)));
  // The platform's fetch reaches nothing here; the phone's would reach the server.
  for (const name of ['fetch', 'Headers', 'Request', 'Response']) Object.defineProperty(sandbox, name, { value: globalThis[name], configurable: true, writable: true });
  const registry = sandbox.__callable.AppRegistry();
  return {
    sandbox,
    errors,
    get views() { return views; },
    run() { registry.runApplication('main', { rootTag: 11, initialProps: {}, fabric: true }); },
    /** The text the screen shows now, in order. */
    texts() {
      const out = [];
      const walk = (node) => {
        if (node.viewName === 'RCTRawText' && node.props.text?.trim()) out.push(node.props.text);
        for (const child of node.children ?? []) walk(child);
      };
      for (const node of root) walk(node);
      return out;
    },
    /** The views the screen holds now. */
    tree() { return root; },
  };
}

module.exports = { load };
