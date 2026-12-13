// Notification, navigator.serviceWorker and PushManager on a phone, through a stand-in for
// expo-notifications with its API's shape: HQ's own way of turning alerts on, unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './support/setup.js';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useNotificationLibraries, useNotificationTaps } from '../src/react-native/notifications.js';

const calls = [];
let permission = { status: 'undetermined', granted: false, canAskAgain: true };
let answer = { status: 'granted', granted: true, canAskAgain: true };
let lastResponse = null;
const tapListeners = new Set();
const fake = {
  AndroidImportance: { HIGH: 4 },
  setNotificationHandler: (handler) => calls.push(['handler', handler]),
  getPermissionsAsync: async () => permission,
  requestPermissionsAsync: async () => { calls.push(['ask']); permission = answer; return answer; },
  setNotificationChannelAsync: async (id, options) => calls.push(['channel', id, options.importance]),
  getExpoPushTokenAsync: async ({ projectId }) => { calls.push(['token', projectId]); return { type: 'expo', data: 'ExponentPushToken[abc123]' }; },
  scheduleNotificationAsync: async (request) => { calls.push(['show', request]); return 'id'; },
  getPresentedNotificationsAsync: async () => [],
  dismissNotificationAsync: async () => {},
  getLastNotificationResponseAsync: async () => lastResponse,
  addNotificationResponseReceivedListener: (listener) => { tapListeners.add(listener); return { remove: () => tapListeners.delete(listener) }; },
};
useNotificationLibraries({ notifications: fake, constants: { expoConfig: { extra: { eas: { projectId: 'proj-1' } } } } });

test('the web’s push API is there, as a page checks for it', () => {
  assert.ok('serviceWorker' in navigator);
  assert.ok('PushManager' in window);
  assert.ok('Notification' in window);
  assert.equal(Notification.permission, 'default');
});

test('turning alerts on as HQ’s Settings page does: permission, the worker registered, a subscription with an Expo token', async () => {
  calls.length = 0;
  assert.equal(await Notification.requestPermission(), 'granted');
  assert.ok(calls.some(([kind]) => kind === 'ask'));
  assert.ok(calls.some(([kind, id]) => kind === 'channel' && id === 'default'), 'an Android channel for its alerts');
  const registration = await navigator.serviceWorker.register('/sw.js');
  assert.equal(await navigator.serviceWorker.ready, registration);
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: new Uint8Array(65) });
  assert.equal(subscription.endpoint, 'expo:ExponentPushToken[abc123]');
  assert.equal(subscription.getKey('p256dh').byteLength, 0, 'no Web Push keys: Expo sends it');
  assert.deepEqual(calls.find(([kind]) => kind === 'token'), ['token', 'proj-1'], 'the Expo project’s token');
  assert.equal(Notification.permission, 'granted');
  assert.equal((await registration.pushManager.getSubscription()).endpoint, subscription.endpoint);
});

test('showNotification() and new Notification() show alerts that open their page', async () => {
  calls.length = 0;
  const registration = await navigator.serviceWorker.getRegistration();
  await registration.showNotification('Site down: Acme', { body: 'HQ couldn’t reach it.', data: { url: '/sites' }, tag: 'site-1' });
  const [, request] = calls.find(([kind]) => kind === 'show');
  assert.equal(request.content.title, 'Site down: Acme');
  assert.equal(request.content.data.url, '/sites');
  assert.equal(request.identifier, 'site-1');
  calls.length = 0;
  const shown = await new Promise((resolve) => { const n = new Notification('Hi', { body: 'There' }); n.onshow = () => resolve(n); });
  assert.equal(shown.title, 'Hi');
  assert.ok(calls.some(([kind]) => kind === 'show'));
});

test('a tapped alert opens its page in the app, one that started the app too', async () => {
  const opened = [];
  const app = { server: new URL('https://hq.example/'), navigate: async (url) => { opened.push(url); } };
  lastResponse = { notification: { request: { content: { data: { url: '/calls' } } } } };
  function Probe() { useNotificationTaps(app); return null; }
  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(Probe)); await settle(); });
  assert.deepEqual(opened, ['https://hq.example/calls'], 'the one that started it');
  for (const listener of tapListeners) listener({ notification: { request: { content: { data: { url: '/notices/7' } } } } });
  assert.deepEqual(opened, ['https://hq.example/calls', 'https://hq.example/notices/7']);
  await act(async () => renderer.unmount());
  assert.equal(tapListeners.size, 0, 'let go of with the app');
  lastResponse = null;
});

test('refused, a subscription is refused too', async () => {
  permission = { status: 'denied', granted: false, canAskAgain: false };
  useNotificationLibraries({ notifications: fake });
  await settle();
  const registration = await navigator.serviceWorker.register('/sw.js');
  await assert.rejects(registration.pushManager.subscribe({}), { name: 'NotAllowedError' });
  assert.equal(await Notification.requestPermission(), 'denied');
});
