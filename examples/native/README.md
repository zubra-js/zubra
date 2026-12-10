# Field HQ: a Zubra app on your phone

A small business's task and client app, built the way potomac-hq is: a Node server with `@zubra/server` and `@zubra/router`, pages that `load` on the server, a shell (`components/app.zb`), and forms that post and redirect. `app/` is the same app on Android and iOS: an Expo app that asks this server for each page and draws it with native views through [`@zubra/native`](../../native).

```
components/            the pages and parts, one .zb each (shared by the server and the phone)
  app.zb               the shell around every page
  routes/              Today (/), Tasks (/tasks, /tasks/:id), Clients (/clients)
  parts/               stat-card, status-badge, page-header, empty-state
server.js              the server: pages, the three forms, the stylesheet
store.js               the data (in memory)
app/                   the phone app (Expo)
```

![Today, Tasks, a task and Clients, as the phone draws them](screens.png)

(Drawn by `@zubra/native`'s renderer from this server's pages, through react-native-web at a phone's width.)

## See it on your Android phone

You need Node 20 or later, and [Expo Go](https://play.google.com/store/apps/details?id=host.exp.exponent) on the phone. The phone and the computer must be on the same Wi-Fi.

1. In this folder, start the server:

   ```sh
   npm install
   npm start
   ```

   It prints two addresses. Open `http://localhost:3000` in a browser to see the web version.

2. In a second terminal, start the app:

   ```sh
   cd app
   npm install
   npx expo start
   ```

3. Open Expo Go on the phone and scan the QR code the terminal shows.

The app finds the server on the computer `expo start` runs on, port 3000. If it says it can't reach the server, the computer's firewall is the usual reason (allow Node on port 3000). To point it elsewhere, set `EXPO_PUBLIC_ZUBRA_SERVER` before `npx expo start`, for example `EXPO_PUBLIC_ZUBRA_SERVER=http://192.168.1.20:3000 npx expo start`. In tunnel mode (`--tunnel`), the server has to be reachable from the phone too: set the variable to an address it can reach.

Things to try: tap **Tasks**, then the **Done** and **All** tabs (filtered on the phone, no request); type a task and **Add task** (a form post, and the page the server redirects to); tick one off; open one and save a note; search **Clients** as you type. Android's back button goes back. Edit a `.zb` file and reload the app (shake the phone, then **Reload**); restart the server too if the change is to a page's `load`.

## Your own app

The phone app is a few lines (`app/index.js`). For another Zubra server, potomac-hq for one:

1. Copy `app/` next to the app's components.
2. Point `require.context` in `index.js` at the folder that holds them (`../src` for potomac-hq) and `metro.config.js`'s `watchFolders` at the same folder.
3. Set `EXPO_PUBLIC_ZUBRA_SERVER` to the server: a local one on your network, or the deployed site.

Signing in works as on the web: the sign-in form posts, the server sets its cookie, and the phone keeps it for the next requests. A page whose components aren't in the app's bundle still shows its server HTML, without its interactivity.

## Tests

- `../../native`: `npm test` runs this app end to end in Node: the server renders, the native app hydrates and draws, and taps on links, tabs and forms do what they would on a phone.
- `app`: `npm run test:bundle` builds the app's Android bundle as Expo serves it to a phone and runs it in Node, with the native side stubbed, against this server.
