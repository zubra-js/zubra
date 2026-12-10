import { test } from 'node:test';
import assert from 'node:assert/strict';
import { window } from './support/setup.js';
import { restoreStorage, syncStore } from '../src/storage.js';

/** AsyncStorage's shape, over a Map (the phone's disk). */
function fakeAsyncStorage(disk = new Map()) {
  return {
    disk,
    getItem: async (key) => (disk.has(key) ? disk.get(key) : null),
    setItem: async (key, value) => { disk.set(key, value); },
    removeItem: async (key) => { disk.delete(key); },
    getAllKeys: async () => [...disk.keys()],
    multiGet: async (keys) => keys.map((key) => [key, disk.get(key) ?? null]),
  };
}

test('localStorage is the web’s Storage', () => {
  localStorage.clear();
  localStorage.setItem('theme', 'dark');
  localStorage.setItem(1, 2);
  assert.equal(localStorage.getItem('theme'), 'dark');
  assert.equal(localStorage.getItem('1'), '2', 'keys and values are strings');
  assert.equal(localStorage.length, 2);
  assert.equal(localStorage.getItem('missing'), null);
  localStorage.removeItem('theme');
  assert.equal(localStorage.key(0), '1');
  assert.ok(sessionStorage !== localStorage);
  assert.equal(window.localStorage, localStorage);
  localStorage.clear();
});

test('localStorage is kept between launches', async () => {
  const storage = fakeAsyncStorage();
  localStorage.clear();
  await restoreStorage(storage);
  localStorage.setItem('zubra-sync:outbox', '[1]');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(JSON.parse(storage.disk.get('zubra:localStorage')), { 'zubra-sync:outbox': '[1]' });
  // The next launch: an empty localStorage, filled from the disk before the page.
  localStorage._onChange = null;
  localStorage.clear();
  await restoreStorage(storage);
  assert.equal(localStorage.getItem('zubra-sync:outbox'), '[1]');
  storage.disk.set('zubra:localStorage', '{broken');
  localStorage.clear();
  await restoreStorage(storage);
  assert.equal(localStorage.length, 0, 'a broken save starts over');
  localStorage._onChange = null;
});

test('the sync store keeps documents on the phone, fields merged', async () => {
  const storage = fakeAsyncStorage();
  const first = syncStore(storage);
  await first.set('notes', 'a', { title: 'Hello' });
  await first.set('notes', 'a', { body: 'World' });
  await first.set('notes', 'b', { title: 'Two' });
  await first.set('todos', 'a', { done: true });
  const doc = await first.get('notes', 'a');
  assert.deepEqual(doc, { title: 'Hello', body: 'World' });
  doc.title = 'changed';
  assert.equal((await first.get('notes', 'a')).title, 'Hello', 'a copy, not the stored document');
  const again = syncStore(storage); // the next launch
  assert.deepEqual(await again.get('notes', 'a'), { title: 'Hello', body: 'World' });
  assert.deepEqual((await again.all('notes')).map(([key]) => key), ['a', 'b']);
  assert.equal(await again.get('notes', 'missing'), undefined);
});
