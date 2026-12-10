// The app. First the document the components render into; then every component, bundled; then
// the app, pointed at the example's server.
import '@zubra/native/install';
import { registerRootComponent } from 'expo';
import Constants from 'expo-constants';
import { createElement } from 'react';
import { StatusBar } from 'expo-status-bar';
import { createApp, ZubraApp } from '@zubra/native';

// Every component the server's pages can hold (require.context bundles the whole folder).
const components = require.context('../components', true, /\.zb$/);
components.keys().forEach(components);

// The server: EXPO_PUBLIC_ZUBRA_SERVER if set, otherwise the computer `expo start` runs on, port 3000.
const host = Constants.expoConfig?.hostUri?.split(':')[0] ?? 'localhost';
const server = process.env.EXPO_PUBLIC_ZUBRA_SERVER ?? `http://${host}:3000`;

const app = createApp({ server });

function FieldHQ() {
  return [createElement(StatusBar, { key: 'bar', style: 'light' }), createElement(ZubraApp, { key: 'app', app })];
}

registerRootComponent(FieldHQ);
