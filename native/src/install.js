// import '@zubra/native/install' — first, in the app's entry file, before any component or
// @zubra/runtime itself: it gives the JavaScript engine the document and the rest of the browser
// globals the runtime and component scripts use.
import { install } from './dom/window.js';

// React Native's own FormData is the one fetch sends as multipart: keep it for forms that upload.
if (globalThis.FormData && !globalThis.__NativeFormData) globalThis.__NativeFormData = globalThis.FormData;

// Nothing here parses a URL yet: React Native's own URL lacks most of the API until Expo puts
// its implementation in place, which happens after this module runs (createApp checks it).

install({ url: 'http://localhost/' });
