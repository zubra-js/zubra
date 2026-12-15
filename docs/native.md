# Native: a Zubra app on Android and iOS

`@zubra/native` puts a server-rendered Zubra app on a phone. The server sends the same pages it sends a browser; the app draws them with React Native's own views instead of a web view, and your components run in it unchanged. Links, forms, `load`, actions and sign-in still go to your server. It's for an app you already have on the web: there are no screens to write again.

> **Supported on Android** since 6.1.0: `createApp` and what an app imports change only in a minor, with a changelog entry that says what to do. It runs Potomac HQ's phone app. The native DOM and style engine (`/dom`, `/style`) stay Experimental, and so does **iOS**, which builds and hasn't been tried. [Stability](stability.md#zubranative) has each entry.

## Try the example

[Field HQ](../examples/native) is a small task app with a phone version. You need Node 20 or later, and [Expo Go](https://expo.dev/go) on a phone on the same Wi-Fi as your computer.

```sh
git clone https://github.com/zubra-js/zubra && cd zubra/examples/native
npm install && npm start                          # the server

cd app && npm install && npx expo start           # in a second terminal: the app
```

Scan the code it shows with Expo Go.

## Add it to your app

Make an Expo app in a folder beside your components, and install the package:

```sh
npx create-expo-app@latest app --template blank
cd app
npm install @zubra/native @zubra/runtime @zubra/compiler
npx expo install react-native-svg react-native-safe-area-context
```

The last line is optional: icons, and room for the notch. Then write these two files, over what Expo wrote.

```js
// app/index.js
import '@zubra/native/install';           // first: the document your components render into
import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import { createApp, ZubraApp } from '@zubra/native';

// Every component your pages use goes in the app.
const components = require.context('../src', true, /\.zb$/);
components.keys().forEach(components);

const app = createApp({ server: 'https://example.com' });
registerRootComponent(() => createElement(ZubraApp, { app }));
```

```js
// app/metro.config.js
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const { withZubra } = require('@zubra/native/metro');

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, '../src')];
module.exports = withZubra(config);
```

Set `package.json`'s `"main"` to `"index.js"`, change `../src` to wherever your `.zb` files are, and run `npx expo start`.

**A server on your own computer:** the phone can't use `localhost`, which is the phone. Give `server` your computer's address on the network, such as `http://192.168.1.20:3000`. In Android's emulator, your computer is `http://10.0.2.2:3000`.

## What runs where

| What | Where |
|---|---|
| Pages, `load`, `'use server'` actions | Your server, as on the web |
| Components, their state and events | The phone, from the app's bundle |
| A script the server's page names | Nowhere. Pass a stand-in with `createApp`'s `scripts` option |
| Sign-in | Your server's cookie, which the phone keeps |
| `localStorage` | The phone. Add `storage: true` to keep it between launches |
| Pages and forms without a connection | The phone, with `offline: true`: pages seen open as they were, forms wait until the connection is back, and one whose page changed meanwhile waits for you to review it instead of overwriting the change |
| Who's signed in, for what the phone keeps | Your server: send `X-Zubra-Identity` (an opaque value per person) with each signed-in page, and the phone lets go of kept pages when it changes and never sends one person's queued change as another |
| A service worker's script | Nowhere. Alerts (`showNotification`, a tap opening its page) the phone does itself |

A page that uses a component the app wasn't built with still shows the HTML the server sent; that part just doesn't respond. So a change to a page shows at once, and a change to a component needs a new build of the app.

The app sends `X-Zubra-Client: native` with each request, for a server that wants to know.

## How pages look

Your CSS is applied on the phone and turned into native layout: flex, grid, tables, media and container queries, `:has()`, transitions and `@keyframes`. Text is in the phone's font. A few things differ from a browser:

- A table wider than the screen scrolls sideways by itself.
- A `<select>` opens a list. Date, time, color, range and file fields open a picker; [some need a library](../native/README.md#how-it-works).
- `<canvas>`, `<video>`, `<audio>` and iframes are drawn by libraries the app adds: Skia, `expo-video`, `expo-audio` and `react-native-webview` (all in Expo Go).

## Alerts

A page turns alerts on with the web's API (`Notification.requestPermission()`, `navigator.serviceWorker.register()`, `pushManager.subscribe()`), and it works on the phone too, through `expo-notifications`. The subscription's `endpoint` is `expo:` and the phone's Expo push token, and its keys are empty: your server sends to it by posting to [Expo's push service](https://docs.expo.dev/push-notifications/sending-notifications/) instead of Web Push, with the page to open as `data.url`. A tapped alert opens that page in the app.

Push needs the app's own build: Expo Go has none on Android. Make one with EAS (`eas init`, which writes the project's id into `app.json`, then `eas build --profile development`), after giving the Expo project Android's push credentials (a Firebase service account, uploaded with `eas credentials`).

The [package's README](../native/README.md) has every option, how it works, and [the whole list of what doesn't yet](../native/README.md#what-doesnt-work-yet).
