// The phone's side of `Notification` and push (dom/push.js), on expo-notifications: permission,
// the device's Expo push token, alerts shown while the app is open, and a tap on an alert opening
// its page in the app (what a page's service worker does on `notificationclick`).
//
// Push needs an app built with your own credentials (a development or store build): Expo Go has
// none on Android since SDK 53. The token is the Expo project's (app.json's
// `extra.eas.projectId`, which `eas init` writes).

import React from 'react';
import { Platform } from 'react-native';
import { setPushBackend } from '../dom/push.js';

const libraries = { notifications: null, constants: null };
// (Metro's optional dependencies: each require directly in its own try.)
try { libraries.notifications = require('expo-notifications'); } catch { /* none */ }
try { libraries.constants = require('expo-constants'); } catch { /* none */ }

/** Use these (tests, or an app that loads them its own way). */
export function useNotificationLibraries(next) {
  Object.assign(libraries, next);
  connect();
}

const CHANNEL = 'default';
let permission = 'default';
let channelMade = false;

function projectId() {
  const Constants = libraries.constants?.default ?? libraries.constants;
  return Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId ?? undefined;
}

const state = (status) => (status?.granted || status?.status === 'granted' ? 'granted' : status?.canAskAgain === false || status?.status === 'denied' ? 'denied' : 'default');

async function channel() {
  const N = libraries.notifications;
  if (channelMade || Platform.OS !== 'android' || !N?.setNotificationChannelAsync) return;
  channelMade = true;
  await N.setNotificationChannelAsync(CHANNEL, { name: 'Alerts', importance: N.AndroidImportance?.HIGH ?? 4 });
}

function connect() {
  const N = libraries.notifications;
  if (!N) { setPushBackend(null); return; }
  // Alerts that arrive while the app is open are shown too, as a browser's service worker shows them.
  N.setNotificationHandler?.({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false, shouldShowAlert: true }),
  });
  N.getPermissionsAsync?.().then((status) => { permission = state(status); }, () => {});
  setPushBackend({
    permission: () => permission,
    async requestPermission() {
      await channel();
      const current = await N.getPermissionsAsync();
      permission = state(current);
      if (permission === 'granted' || current.canAskAgain === false) return permission;
      permission = state(await N.requestPermissionsAsync());
      return permission;
    },
    async subscribe() {
      const { data } = await N.getExpoPushTokenAsync({ projectId: projectId() });
      return data;
    },
    async getSubscription() {
      if (permission !== 'granted') return null;
      try { return (await N.getExpoPushTokenAsync({ projectId: projectId() })).data; } catch { return null; }
    },
    async unsubscribe() { await N.unregisterForNotificationsAsync?.(); },
    async show(title, options = {}) {
      await channel();
      const url = options.data?.url ?? options.url;
      await N.scheduleNotificationAsync({
        identifier: options.tag || undefined,
        content: { title, body: options.body ?? '', data: { ...(options.data ?? {}), ...(url ? { url } : {}) }, sound: options.silent ? undefined : 'default' },
        trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
      });
    },
    async shown() {
      const list = (await N.getPresentedNotificationsAsync?.()) ?? [];
      return list.map((n) => ({ title: n.request.content.title, body: n.request.content.body, tag: n.request.identifier, data: n.request.content.data }));
    },
    close: (tag) => { if (tag) N.dismissNotificationAsync?.(tag); },
  });
}

connect();

/** Where a tapped alert goes: its data's `url` (as HQ's service worker reads it). */
const urlOf = (response) => {
  const data = response?.notification?.request?.content?.data ?? {};
  return typeof data.url === 'string' ? data.url : typeof data.link === 'string' ? data.link : null;
};

/**
 * A tap on an alert opens its page in the app: one tapped while the app was closed (that
 * started it) once the app is ready, and any after.
 */
export function useNotificationTaps(app) {
  React.useEffect(() => {
    const N = libraries.notifications;
    if (!N || !app) return undefined;
    const open = (response) => {
      const url = urlOf(response);
      if (!url) return;
      app.navigate(new URL(url, app.server ?? globalThis.location?.href).href).catch?.(() => {});
    };
    let cancelled = false;
    N.getLastNotificationResponseAsync?.().then((response) => { if (!cancelled && response) open(response); }, () => {});
    const subscription = N.addNotificationResponseReceivedListener?.(open);
    return () => { cancelled = true; subscription?.remove?.(); };
  }, [app]);
}
