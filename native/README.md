# @zubra/native

A Zubra app on Android and iOS, drawn with native views. The app's own server renders its pages as it does for a browser; the phone hydrates them with the components bundled into the app and draws them with React Native. Links and forms go back to the server, so `load`, actions, sign-in and the rest of the server stay as they are.

> Supported on Android since 6.1.0 (`@zubra/native`, `/install`, `/storage`, `/metro`): changed only in a minor, with a changelog entry that says what to do. `/dom`, `/style` and iOS are Experimental. It runs the compiler's `abi: 5` output, which is frozen for 6.x, and needs nothing new from Zubra itself.

In an Expo app:

```sh
npm install @zubra/native @zubra/runtime @zubra/compiler
npx expo install react-native-svg react-native-safe-area-context   # optional: icons, and room for the notch
```

```js
// index.js of an Expo app
import '@zubra/native/install';           // first: the document the components render into
import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import { createApp, ZubraApp } from '@zubra/native';

const components = require.context('../src', true, /\.zb$/);   // every component the pages use
components.keys().forEach(components);

const app = createApp({ server: 'https://hq.example.com' });
registerRootComponent(() => createElement(ZubraApp, { app }));
```

```js
// metro.config.js
const { getDefaultConfig } = require('expo/metro-config');
const { withZubra } = require('@zubra/native/metro');
module.exports = withZubra(getDefaultConfig(__dirname));
```

[`examples/native`](https://github.com/zubra-js/zubra/tree/main/examples/native) is a whole one: a server-rendered app in potomac-hq's shape and the Expo app that shows it, with the steps to open it on your phone. Potomac HQ's own phone app (all 238 of its components, sign-in and the admin's Home) is built the same way.

## How it works

```
 the app's server ──HTML──▶ native DOM ──▶ @zubra/runtime (unchanged) hydrates it
   (@zubra/server,             │
    @zubra/router)             └──▶ style engine ──▶ React Native views, one per DOM node
        ▲                                                        │
        └──────────── links (GET) and forms (POST) ◀── taps ─────┘
```

- **A native DOM** (`@zubra/native/dom`) stands in for the browser's: nodes, custom elements and their reactions, events, form controls, templates. The runtime and the components' own scripts run against it as they would in a browser: nothing about a component changes to run on a phone.
- **A style engine** (`@zubra/native/style`) cascades the page's stylesheets and the components' (`@layer`, `@scope`, specificity, `!important`, custom properties, inheritance, media queries against the screen) and converts the result to React Native styles. Colors in any syntax (`oklch()`, `color-mix()` …) come out as `rgb()`; `display: flex` lays out in a row and everything else stacks, as on the web; grids are drawn as rows of their columns, and a table’s rows share the widths of theirs (one too wide scrolls sideways).
- **A renderer** draws each DOM node with one React component that watches that node, so a signal that changes one text draws that text again and nothing around it. Runs of inline content become one `<Text>`; inputs become `TextInput`, selects a picker, buttons and links `Pressable`, `<dialog>` a `Modal`, `<svg>` react-native-svg (an optional peer; Expo Go has it). `::before` and `::after` are drawn, their text in the line and a CSS mask icon as a tinted SVG (or a tinted image for a PNG); gradients are React Native's own; `grid-template-areas` places items in their areas; `position: fixed` elements sit in a layer over the page, and `position: sticky` ones move with the scroll on the native driver; container queries match the container's measured width. Date, time, color, range and file inputs open the phone's pickers (`@react-native-community/datetimepicker`, `expo-document-picker` and `expo-image-picker`, optional peers).
- **Motion**: `element.animate()` keeps time on the frame clock and its keyframes are laid over the element's style each frame, so the runtime's `animate` directive, `leave()` and `glide()` run as written. A style change starts the transitions its `transition` asks for (from `@starting-style` for an entering element), and `@keyframes` run as CSS animations. The phone's reduce-motion setting is `prefers-reduced-motion: reduce`. A finger on an element is `:active` and `:hover` (one no rule styles so is dimmed). A tap is `element.click()` and typing sets `.value` and fires `input`, so components' listeners and forms work as written.
- **The app** (`createApp`) asks the server for each page (`Accept: text/html`, `X-Zubra-Client: native`), puts its stylesheets and body into the document, and the components hydrate. Links fetch the next page; forms post (url-encoded, or multipart for `enctype="multipart/form-data"`, files streamed from the phone, with the page's `Origin` as a browser sends) and show the page the server redirects to. Android's back button goes back through the pages.
- **Scrolling and the keyboard**: a new page opens at its top, or at the element its address names; Back returns to where the page was; `scrollTo()`, `scrollIntoView()` and `scrollY` work. The keyboard takes its height off the page and the field being typed in is kept above it. A form with a field that's wrong goes to the field and says why.
- **Canvas, media and frames**: `<canvas>`'s 2D context draws on Skia (`@shopify/react-native-skia`): paths, transforms, gradients, text, images, pixel data, `toBlob()` and `toDataURL()`. `createImageBitmap()` decodes a picked photo, and `File` and `DataTransfer` keep a canvas's blob as a file to upload (`expo-file-system`), so a page that shrinks a photo before sending it works as written. `<video>` plays in a VideoView (`expo-video`), `<audio>` and `new Audio()` through `expo-audio`, with the media events and `play()`'s promise as in a browser; `<iframe>` is a WebView (`react-native-webview`) whose `load` and `postMessage` reach the page. All optional peers, all in Expo Go.
- **Alerts**: `Notification`, `navigator.serviceWorker` and `PushManager` have the web's API on `expo-notifications`, so a page turns alerts on as in a browser. A subscription's endpoint is the device's Expo push token (`expo:ExponentPushToken[…]`, no Web Push keys), for the server to send to through [Expo's push service](https://docs.expo.dev/push-notifications/sending-notifications/). A service worker's script never runs; what it does for alerts the phone does: `showNotification()` shows one, and a tapped alert opens its `data.url` in the app. Push needs the app's own build (Expo Go has none on Android), with the Expo project's id in `app.json`.
- **Offline** (`offline: true`): the last 40 pages and their stylesheets are kept on the phone; one opened without a connection shows as it was, and a form posted without one is kept and sent once the connection is back — but not over a change made since. Before sending, the app loads the form's page again: if what the form shows there differs from what it showed when the change was made (someone changed it on the web meanwhile), or the page is gone, the change isn't sent. It waits, and **Review** opens the page as it is now with the change filled in over it, to check and send. Hidden fields aren't compared (a token changes on its own), and the page's fresh ones are sent. **Who's signed in.** A server that answers each signed-in page with an `X-Zubra-Identity` header (any opaque value that names the person, the same each time; HQ's is a keyed hash of the user) lets the app keep offline data to that person: when the identity changes or goes (signed out, the session ended, someone else signed in) the kept pages are let go of; a kept post waits while nobody is signed in and is sent once the same person is back, and is let go of, never sent, when someone else signs in. A replay answered 401 waits too. `Clear-Site-Data` on a page or a post's answer is honoured as a browser does: `"cache"` lets go of the kept pages, `"storage"` of the kept posts and `localStorage` too. A form with `data-offline="never"` isn't kept (a delete, a payment: it needs the connection); one with `data-offline="always"` is sent without the check (one that adds, like a note, can't overwrite).
- **Scripts from the server never run**: the app's code is its bundle. JSON data scripts stay for the components that read them, and `scripts` maps a page script's `src` to a bundled stand-in.
- **Metro** compiles `.zb` files with `@zubra/compiler` (`--emit js`, the same module a browser gets) through `withZubra`.

## API

### `createApp(options)`

- `server`: the site's URL. Pages, stylesheets and form posts go there, with the cookies the phone keeps for it.
- `start`: the first path (default `/`).
- `styles`: CSS for every page, besides the server's and the components' own.
- `headers`: sent with every request.
- `routes`, `actions`, `shell`: pages without a server — `[{ path: '/farms/:id', tag: 'farm-page', load({ params, url }) }]`, form handlers by path, and a component to put each page in.
- `openExternal(url)`: links off the site (the phone's browser by default).
- `storage`: `true` (or an AsyncStorage-like object) keeps `localStorage` between launches, restored before the first page: `@react-native-async-storage/async-storage`, an optional peer.
- `scripts`: `{ '/assets/page.js': ({ url, document }) => … }`, bundled stand-ins for page scripts, run once the page is in place.
- `offline`: `true` keeps pages for when there's no connection and posts until there is one (in files with `expo-file-system`, else AsyncStorage); `{ store }` gives it its own `{ get, set, remove }`, and `{ never }` names actions never kept (a RegExp or a function of the path): payments, emails sent, anything that mustn't happen twice or late. `state.offline` says the page shown is a kept copy (`since`), `state.waiting` how many posts wait, and `state.conflicts` how many wait for a look because their page changed; `conflicts()`, `reviewConflict(id?)` and `discardConflict(id)` deal with those.
- `prefetch`: `false` to ask for a link's page only when it's tapped. By default it's asked for as soon as a finger is on the link, and the tap shows it. Turn it off for a site whose links change something on a plain visit.

It returns `{ document, engine, state, subscribe, navigate, submit, reload, back, start, flushOffline, conflicts, reviewConflict, discardConflict }`.

### `<ZubraApp app={app} />`

The app on screen: the page, a bar while the next one loads, an error with a retry, the back button, and the screen's size and color scheme kept in step with media queries. `loading` and `error` replace the default screens. Offline, a slim bar says so; a tapped alert opens its page.

### `@zubra/native/storage`

`syncStore(storage?)` is a `@zubra/sync` store kept in AsyncStorage: `configure({ store: syncStore() })` before the components start, and `'use collection'` state survives a restart (without it, Sync keeps it in memory). Its outbox is in `localStorage`, so use `createApp`'s `storage` option too. Live updates fall back to polling: React Native has no `EventSource`.

### `withZubra(config)`

Compiles `.zb` files and pins `react`, `react-native`, `expo` and `@zubra/runtime` to the app's own copies (a linked package or a components folder beside the app would otherwise bring a second React into the bundle), and the native libraries it can use to the app's. It watches a linked `@zubra/native` for changes.

## Previews

In a checkout of the repository, `npm run preview -- <server> <components folder> <out folder> <path>…` draws pages as the phone would, through react-native-web, into HTML pages at a phone's width: what the app will show, without a phone. With the example's server running, `npm run preview -- http://localhost:3000 ../examples/native/components /tmp/preview / /tasks`. A `!module.js` among the paths runs that module's default export with the app (to sign in first, say).

## What doesn't work yet

- Seen on Android (Potomac HQ, in Expo Go and an emulator), not yet on iOS, where the page keeps clear of the notch only when the app has `react-native-safe-area-context`. Push and offline haven't been on a phone yet. The tests run in Node, with real Skia (CanvasKit) for canvas and the apps' real Android bundles (`examples/native/app`, `npm run test:bundle`) with the native side stubbed.
- `isPointInStroke()`, `OffscreenCanvas`, WebGL and `captureStream()`; `<track>` captions; an iframe's own document (it's another page, as across origins).
- Picture-in-picture, background audio, and a service worker's own code (fetch caching, background sync): what HQ's does for alerts the phone does natively.
- `@zubra/sync` over a live socket (polling instead) and WebRTC presence: untested on a phone.

## License

ISC. See `LICENSE`.
