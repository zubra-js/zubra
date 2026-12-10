// import '@zubra/native/install' — first, in the app's entry file, before any component or
// @zubra/runtime itself: it gives the JavaScript engine the document and the rest of the browser
// globals the runtime and component scripts use.
import { install } from './dom/window.js';

// React Native's own FormData is the one fetch sends as multipart: keep it for forms that upload.
if (globalThis.FormData && !globalThis.__NativeFormData) globalThis.__NativeFormData = globalThis.FormData;

// A URL implementation that has the whole API (Expo ships one; bare React Native needs the polyfill).
let urlWorks = false;
try {
  urlWorks = new URL('/a?b=1#c', 'http://x.example/').pathname === '/a';
} catch { /* not implemented */ }
if (!urlWorks) {
  try {
    require('react-native-url-polyfill/auto');
  } catch {
    throw new Error('@zubra/native needs a complete URL: use Expo, or install react-native-url-polyfill');
  }
}

install({ url: 'http://localhost/' });

// Relative URLs (a component's fetch('/api/…'), an action's endpoint) resolve against the page.
const nativeFetch = globalThis.fetch;
if (nativeFetch && !nativeFetch.__zubra) {
  const resolving = (input, init) => {
    if (typeof input === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(input)) input = new URL(input, globalThis.location.href).href;
    return nativeFetch(input, init);
  };
  resolving.__zubra = true;
  globalThis.fetch = resolving;
}
