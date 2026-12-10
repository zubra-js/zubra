# @zubra/native

A Zubra app on Android and iOS, drawn with native views. The app's own server renders its pages as it does for a browser; the phone hydrates them with the components bundled into the app and draws them with React Native. Links and forms go back to the server, so `load`, actions, sign-in and the rest of the server stay as they are.

> Experimental, and not published yet. It runs the compiler's `abi: 5` output, which is frozen for 6.x, and needs nothing new from Zubra itself.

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

[`examples/native`](../examples/native) is a whole one: a server-rendered app in potomac-hq's shape and the Expo app that shows it, with the steps to open it on your phone.

## How it works

```
 the app's server ──HTML──▶ native DOM ──▶ @zubra/runtime (unchanged) hydrates it
   (@zubra/server,             │
    @zubra/router)             └──▶ style engine ──▶ React Native views, one per DOM node
        ▲                                                        │
        └──────────── links (GET) and forms (POST) ◀── taps ─────┘
```

- **A native DOM** (`@zubra/native/dom`) stands in for the browser's: nodes, custom elements and their reactions, events, form controls, templates. The runtime and the components' own scripts run against it as they would in a browser: nothing about a component changes to run on a phone.
- **A style engine** (`@zubra/native/style`) cascades the page's stylesheets and the components' (`@layer`, `@scope`, specificity, `!important`, custom properties, inheritance, media queries against the screen) and converts the result to React Native styles. Colors in any syntax (`oklch()`, `color-mix()` …) come out as `rgb()`; `display: flex` lays out in a row and everything else stacks, as on the web; grids are drawn as rows of their columns.
- **A renderer** draws each DOM node with one React component that watches that node, so a signal that changes one text draws that text again and nothing around it. Runs of inline content become one `<Text>`; inputs become `TextInput`, selects a picker, buttons and links `Pressable`, `<dialog>` a `Modal`, `<svg>` react-native-svg (an optional peer; Expo Go has it). `::before` and `::after` are drawn, their text in the line and a CSS mask icon as a tinted SVG; `position: fixed` elements sit in a layer over the page; container queries match the container's measured width. A tap is `element.click()` and typing sets `.value` and fires `input`, so components' listeners and forms work as written.
- **The app** (`createApp`) asks the server for each page (`Accept: text/html`, `X-Zubra-Client: native`), puts its stylesheets and body into the document, and the components hydrate. Links fetch the next page; forms post (url-encoded, or multipart for `enctype="multipart/form-data"`) and show the page the server redirects to. Android's back button goes back through the pages.
- **Metro** compiles `.zb` files with `@zubra/compiler` (`--emit js`, the same module a browser gets) through `withZubra`.

## API

### `createApp(options)`

- `server`: the site's URL. Pages, stylesheets and form posts go there, with the cookies the phone keeps for it.
- `start`: the first path (default `/`).
- `styles`: CSS for every page, besides the server's and the components' own.
- `headers`: sent with every request.
- `routes`, `actions`, `shell`: pages without a server — `[{ path: '/farms/:id', tag: 'farm-page', load({ params, url }) }]`, form handlers by path, and a component to put each page in.
- `openExternal(url)`: links off the site (the phone's browser by default).

It returns `{ document, engine, state, subscribe, navigate, submit, reload, back, start }`.

### `<ZubraApp app={app} />`

The app on screen: the page, a bar while the next one loads, an error with a retry, the back button, and the screen's size and color scheme kept in step with media queries. `loading` and `error` replace the default screens.

### `withZubra(config)`

Compiles `.zb` files and pins `react`, `react-native`, `expo` and `@zubra/runtime` to the app's own copies (a linked package or a components folder beside the app would otherwise bring a second React into the bundle).

## Previews

`npm run preview -- <server> <components folder> <out folder> <path>…` draws pages as the phone would, through react-native-web, into HTML pages at a phone's width: what the app will show, without a phone. With the example's server running, `npm run preview -- http://localhost:3000 ../examples/native/components /tmp/preview / /tasks`. A `!module.js` among the paths runs that module's default export with the app (to sign in first, say).

## What doesn't work yet

- Not yet seen on a phone or emulator: the tests run the app's real Android bundle with the native side stubbed (`examples/native/app`, `npm run test:bundle`), and everything else in Node.
- Scripts in the server's pages don't run; the components they would load are bundled. A page that needs a script of its own needs it ported.
- CSS transitions and animations (`element.animate()` finishes at once), `:hover`, `position: sticky` (drawn in place), grid areas and row templates, and gradients (their first color).
- A mask or background image that isn't SVG (a PNG mask has nothing to tint).
- File inputs, and the date and color pickers (a date is typed).
- `@zubra/sync`'s `'use collection'` (it stores in IndexedDB) and live updates over a socket: untested.

## License

ISC. See `LICENSE`.
