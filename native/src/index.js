// @zubra/native: Zubra components as native Android and iOS views.
//
//   import '@zubra/native/install'          // first: the document the runtime renders into
//   import { createApp, ZubraApp } from '@zubra/native'
//   const app = createApp({ server: 'https://example.com', openExternal })
//   export default () => <ZubraApp app={app} />
export { createApp, matchPath } from './app.js';
export { ZubraApp, DocumentView, openExternal } from './react-native/index.js';
export { StyleEngine } from './style/cascade.js';
