// <ZubraApp app={createApp(…)} />: the app on screen — the page, a loading bar while the next one
// comes, an error with a retry, Android's back button going back through the pages, and the
// screen's size and color scheme kept in step with the stylesheets' media queries.
import React from 'react';
import { Dimensions, Platform, View, Text, Pressable, BackHandler, Linking, StatusBar, AccessibilityInfo, AppState, StyleSheet, useWindowDimensions, useColorScheme } from 'react-native';
import { DocumentView } from './render.js';
import { useNotificationTaps } from './notifications.js';

const h = React.createElement;

// The phone in navigator.userAgent and .platform, as a browser names its system ("Android 15",
// "iPhone OS 18"): a page that says which device something is on can.
{
  const navigator = globalThis.navigator;
  const agent = Platform.OS === 'android' ? `Mozilla/5.0 (Linux; Android ${Platform.Version}) ZubraNative` : Platform.OS === 'ios' ? `Mozilla/5.0 (iPhone; CPU iPhone OS ${String(Platform.Version).replace(/\./g, '_')} like Mac OS X) ZubraNative` : null;
  if (navigator && agent && (navigator.userAgent === 'ZubraNative' || navigator.userAgent === undefined)) {
    try { Object.defineProperty(navigator, 'userAgent', { value: agent, configurable: true }); } catch { /* fixed */ }
    try { Object.defineProperty(navigator, 'platform', { value: Platform.OS === 'ios' ? 'iPhone' : 'Linux armv8l', configurable: true }); } catch { /* fixed */ }
  }
}

let safeArea = null;
try {
  // An optional dependency: Metro bundles it when the app has it.
  safeArea = require('react-native-safe-area-context').initialWindowMetrics?.insets ?? null;
} catch { /* not installed */ }

/** The room the phone's own bars take at the top and bottom of the screen: the page stays between them. */
function bars(windowHeight) {
  const top = StatusBar.currentHeight ?? safeArea?.top ?? 0;
  // Without that library: what's left of Android's screen once the window and the top bar are taken off.
  const bottom = safeArea ? safeArea.bottom : Platform.OS === 'android' ? Math.max(0, Dimensions.get('screen').height - windowHeight - top) : 0;
  return { paddingTop: top, paddingBottom: bottom };
}

export function ZubraApp({ app, style, loading: Loading, error: ErrorScreen }) {
  const [state, setState] = React.useState(app.state);
  const { width, height } = useWindowDimensions();
  const scheme = useColorScheme();
  const reducedMotion = useReducedMotion();
  React.useEffect(() => app.subscribe(setState), [app]);
  // A tapped alert opens its page here.
  useNotificationTaps(app);
  // What was kept while offline is sent when the app comes back to the front, and every little
  // while as long as something is waiting.
  React.useEffect(() => {
    if (!app.flushOffline) return undefined;
    const subscription = AppState?.addEventListener?.('change', (now) => { if (now === 'active') app.flushOffline(); });
    return () => subscription?.remove?.();
  }, [app]);
  React.useEffect(() => {
    if (!state.waiting) return undefined;
    const timer = setInterval(() => app.flushOffline(), 20000);
    return () => clearInterval(timer);
  }, [app, state.waiting]);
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
  // A word for the person (a field that's wrong), there for a few seconds.
  const [notice, setNotice] = React.useState(null);
  React.useEffect(() => {
    if (!state.notice) return undefined;
    setNotice(state.notice);
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [state.notice]);
  const first = state.status === 'loading' && !state.url;
  if (state.status === 'error' && !app.document.body.firstChild) {
    return ErrorScreen ? h(ErrorScreen, { error: state.error, retry: app.reload }) : h(Failure, { error: state.error, retry: () => app.reload() });
  }
  const clear = bars(height);
  return h(View, { style: [styles.fill, style] },
    first ? (Loading ? h(Loading) : h(View, { style: styles.center }, h(Text, { style: styles.muted }, 'Loading…'))) : h(DocumentView, { document: app.document, engine: app.engine, style: clear }),
    state.status === 'loading' && !first ? h(View, { style: styles.bar }) : null,
    state.offline || state.waiting || state.conflicts ? h(View, { style: [styles.offline, { top: clear.paddingTop }], accessibilityLiveRegion: 'polite' },
      h(Text, { style: styles.offlineText }, offlineLine(state)),
      state.conflicts ? h(Pressable, { accessibilityRole: 'button', onPress: () => app.reviewConflict(), hitSlop: 8 }, h(Text, { style: [styles.offlineText, styles.review] }, 'Review')) : null) : null,
    notice ? h(Pressable, { style: [styles.toast, { bottom: undefined, top: clear.paddingTop + 12 }], onPress: () => setNotice(null), accessibilityLiveRegion: 'assertive' }, h(Text, { style: styles.toastText }, notice.text)) : null,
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

/** "Offline · as of 3:42 PM · 2 changes waiting to send". */
export function offlineLine(state) {
  const parts = [];
  if (state.offline) {
    parts.push('Offline');
    if (state.offline.since) {
      const at = new Date(state.offline.since);
      const today = at.toDateString() === new Date().toDateString();
      parts.push(`this page as of ${today ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : at.toLocaleDateString([], { month: 'short', day: 'numeric' })}`);
    }
  }
  if (state.waiting) parts.push(`${state.waiting} ${state.waiting === 1 ? 'change' : 'changes'} waiting to send`);
  if (state.conflicts) parts.push(`${state.conflicts} ${state.conflicts === 1 ? 'change needs' : 'changes need'} a look before sending`);
  return parts.join(' · ');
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
/**
 * A link off the site, to the phone's browser or the app for it. Only the kinds a page means for
 * people (the web, mail, calls, texts, maps): any other scheme could start whatever app claims it.
 */
export const openExternal = (url) => {
  let scheme = '';
  try { scheme = new URL(url).protocol; } catch { return undefined; }
  if (!/^(https?|mailto|tel|sms|geo):$/.test(scheme)) return undefined;
  return Linking.openURL(url);
};

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  muted: { color: '#71717a' },
  title: { fontSize: 18, fontWeight: '600', color: '#18181b', textAlign: 'center' },
  bar: { position: 'absolute', top: StatusBar.currentHeight ?? 0, left: 0, right: 0, height: 3, backgroundColor: '#2563eb' },
  toast: { position: 'absolute', bottom: 24, left: 16, right: 16, padding: 14, borderRadius: 10, backgroundColor: '#18181b' },
  toastText: { color: '#fff', textAlign: 'center' },
  offline: { position: 'absolute', left: 0, right: 0, paddingVertical: 4, paddingHorizontal: 12, backgroundColor: '#3f3f46', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', columnGap: 12 },
  review: { fontWeight: '700', textDecorationLine: 'underline' },
  offlineText: { color: '#fff', fontSize: 12, textAlign: 'center' },
  button: { marginTop: 20, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 999, backgroundColor: '#2563eb' },
  buttonText: { color: '#fff', fontWeight: '600' },
});
