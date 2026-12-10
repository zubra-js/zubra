// <ZubraApp app={createApp(…)} />: the app on screen — the page, a loading bar while the next one
// comes, an error with a retry, Android's back button going back through the pages, and the
// screen's size and color scheme kept in step with the stylesheets' media queries.
import React from 'react';
import { View, Text, Pressable, BackHandler, Linking, StatusBar, AccessibilityInfo, StyleSheet, useWindowDimensions, useColorScheme } from 'react-native';
import { DocumentView } from './render.js';

const h = React.createElement;

export function ZubraApp({ app, style, loading: Loading, error: ErrorScreen }) {
  const [state, setState] = React.useState(app.state);
  const { width, height } = useWindowDimensions();
  const scheme = useColorScheme();
  const reducedMotion = useReducedMotion();
  React.useEffect(() => app.subscribe(setState), [app]);
  React.useEffect(() => { app.openExternal ??= openExternal; }, [app]);
  React.useEffect(() => {
    if (app.state.status === 'idle') app.start();
  }, [app]);
  React.useEffect(() => {
    app.setMedia({ width, height, dark: scheme === 'dark', reducedMotion });
  }, [app, width, height, scheme, reducedMotion]);
  React.useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => app.back());
    return () => subscription.remove();
  }, [app]);
  const first = state.status === 'loading' && !state.url;
  if (state.status === 'error' && !app.document.body.firstChild) {
    return ErrorScreen ? h(ErrorScreen, { error: state.error, retry: app.reload }) : h(Failure, { error: state.error, retry: () => app.reload() });
  }
  return h(View, { style: [styles.fill, { paddingTop: StatusBar.currentHeight ?? 0 }, style] },
    first ? (Loading ? h(Loading) : h(View, { style: styles.center }, h(Text, { style: styles.muted }, 'Loading…'))) : h(DocumentView, { document: app.document, engine: app.engine }),
    state.status === 'loading' && !first ? h(View, { style: styles.bar }) : null,
    state.status === 'error' && app.document.body.firstChild ? h(Pressable, { style: styles.toast, onPress: () => app.reload() },
      h(Text, { style: styles.toastText }, `${message(state.error)} — tap to retry`)) : null);
}

/** Whether the phone is set to reduce motion (`prefers-reduced-motion: reduce`). */
function useReducedMotion() {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    if (!AccessibilityInfo?.isReduceMotionEnabled) return undefined;
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced, () => {});
    const subscription = AccessibilityInfo.addEventListener?.('reduceMotionChanged', setReduced);
    return () => subscription?.remove?.();
  }, []);
  return reduced;
}

function message(error) {
  if (!error) return 'Something went wrong';
  if (/Network request failed|fetch failed|ECONNREFUSED/i.test(String(error.message))) return "Can't reach the server";
  return error.message;
}

function Failure({ error, retry }) {
  return h(View, { style: [styles.fill, styles.center, { padding: 24 }] },
    h(Text, { style: styles.title }, message(error)),
    h(Text, { style: [styles.muted, { textAlign: 'center', marginTop: 8 }] }, String(error?.stack ?? error).split('\n').slice(0, 3).join('\n')),
    h(Pressable, { onPress: retry, style: styles.button }, h(Text, { style: styles.buttonText }, 'Try again')));
}

/** Links off the site open in the phone's browser. */
export const openExternal = (url) => Linking.openURL(url);

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: '#71717a' },
  title: { fontSize: 18, fontWeight: '600', color: '#18181b', textAlign: 'center' },
  bar: { position: 'absolute', top: StatusBar.currentHeight ?? 0, left: 0, right: 0, height: 3, backgroundColor: '#2563eb' },
  toast: { position: 'absolute', bottom: 24, left: 16, right: 16, padding: 14, borderRadius: 10, backgroundColor: '#18181b' },
  toastText: { color: '#fff', textAlign: 'center' },
  button: { marginTop: 20, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 999, backgroundColor: '#2563eb' },
  buttonText: { color: '#fff', fontWeight: '600' },
});
