// Keeping things on the phone between launches: `localStorage` (what components and
// @zubra/sync's outbox write) and a @zubra/sync store, both over an AsyncStorage-like object
// (`getItem`, `setItem`, `removeItem`, `getAllKeys`, `multiGet`) — by default
// @react-native-async-storage/async-storage, when the app has it.
//
//   createApp({ server, storage: true })            restores localStorage before the first page
//   configure({ store: syncStore() })              @zubra/sync's documents, kept on the phone

const LOCAL = 'zubra:localStorage';
const DOCS = 'zubra-sync:';

/** The app's AsyncStorage, or null when it has none. */
export function defaultStorage() {
  try {
    // Metro's optional dependency: a bundle without the package still builds.
    const module = require('@react-native-async-storage/async-storage');
    return module?.default ?? module ?? null;
  } catch {
    return null;
  }
}

/** The app's expo-file-system, or null. */
export function defaultFileSystem() {
  try {
    return require('expo-file-system');
  } catch {
    return null;
  }
}

/**
 * Fills `localStorage` with what was saved last time, and saves it again on each change (a
 * moment later, all at once). Resolves when restored; without a storage, localStorage stays in
 * memory and this resolves at once.
 */
export async function restoreStorage(storage = defaultStorage(), target = globalThis.localStorage) {
  if (!storage || !target) return;
  let saved = null;
  try {
    saved = JSON.parse((await storage.getItem(LOCAL)) ?? 'null');
  } catch {
    saved = null; // a broken save starts over, as a cleared one would
  }
  if (saved && typeof saved === 'object') {
    for (const [key, value] of Object.entries(saved)) if (target.getItem(key) === null) target._restore(key, String(value));
  }
  let queued = null;
  target._onChange = () => {
    queued ??= setTimeout(() => {
      queued = null;
      storage.setItem(LOCAL, JSON.stringify(target._entries())).catch?.(() => {});
    }, 50);
  };
  if (saved) target._onChange();
}

/**
 * A @zubra/sync store kept in `storage`: one entry per document, the documents read once and
 * held in memory, each write saved through.
 */
export function syncStore(storage = defaultStorage()) {
  const docs = new Map();
  const docId = (collection, key) => `${collection}\u0000${key}`;
  let loading = null;
  const load = () => (loading ??= (async () => {
    if (!storage) return;
    const keys = (await storage.getAllKeys()).filter((key) => key.startsWith(DOCS));
    const entries = storage.multiGet ? await storage.multiGet(keys) : await Promise.all(keys.map(async (key) => [key, await storage.getItem(key)]));
    for (const [key, value] of entries) {
      try {
        if (value !== null && !docs.has(key.slice(DOCS.length))) docs.set(key.slice(DOCS.length), JSON.parse(value));
      } catch { /* skip a broken document */ }
    }
  })());
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  return {
    async get(collection, key) {
      await load();
      return clone(docs.get(docId(collection, key)));
    },
    async set(collection, key, fields) {
      await load();
      const id = docId(collection, key);
      const doc = { ...docs.get(id), ...clone(fields) };
      docs.set(id, doc);
      await storage?.setItem(DOCS + id, JSON.stringify(doc));
    },
    async all(collection, prefix = '') {
      await load();
      const from = docId(collection, prefix);
      return [...docs]
        .filter(([id]) => id.startsWith(from))
        .map(([id, doc]) => [id.slice(collection.length + 1), clone(doc)])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    },
  };
}
