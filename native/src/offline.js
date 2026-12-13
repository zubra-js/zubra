// Offline, for createApp({ offline: true }): the pages last seen and their stylesheets kept on the
// phone, a page asked for without a connection shown as it was last time, and a form posted
// without one kept and sent once the connection is back.
//
// Kept in files when the app has expo-file-system (pages are too big for Android's AsyncStorage,
// which holds 6 MB in all), in AsyncStorage otherwise, or in memory.

const PAGES = 40; // pages kept, the least recently seen let go of first
const OUTBOX = 'outbox';

/** A key-value store: `{ get(key), set(key, text), remove(key) }`, each async. */
export function memoryStore() {
  const map = new Map();
  return { get: async (key) => map.get(key) ?? null, set: async (key, text) => { map.set(key, text); }, remove: async (key) => { map.delete(key); } };
}

/** The store over expo-file-system's files (a folder in the app's own documents), or null. */
export function fileStore(fs) {
  if (!fs?.Directory || !fs?.File || !fs?.Paths) return null;
  const folder = new fs.Directory(fs.Paths.document, 'zubra-offline');
  const fileOf = (key) => new fs.File(folder, `${hash(key)}.json`);
  const ready = () => { if (!folder.exists) folder.create({ intermediates: true, idempotent: true }); };
  return {
    async get(key) {
      const file = fileOf(key);
      if (!file.exists) return null;
      const text = file.text ? await file.text() : file.textSync();
      // (Two keys with one hash: the file names the key it's for.)
      const nl = text.indexOf('\n');
      return text.slice(0, nl) === key ? text.slice(nl + 1) : null;
    },
    async set(key, text) { ready(); const file = fileOf(key); file.create?.({ overwrite: true }); file.write(`${key}\n${text}`); },
    async remove(key) { const file = fileOf(key); if (file.exists) file.delete(); },
  };
}

/** The store over an AsyncStorage-like object. */
export function asyncStore(storage) {
  if (!storage) return null;
  return {
    get: (key) => storage.getItem(`zubra-offline:${key}`),
    set: (key, text) => storage.setItem(`zubra-offline:${key}`, text),
    remove: (key) => storage.removeItem(`zubra-offline:${key}`),
  };
}

function hash(text) {
  // FNV-1a, 52 bits: a file name for a key.
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) h = BigInt.asUintN(64, (h ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n);
  return h.toString(36);
}

export function createOffline(store) {
  let index = null; // [{ url, at }], most recent first
  const pages = async () => (index ??= JSON.parse((await store.get('pages')) ?? '[]'));
  let outbox = null;
  const queue = async () => (outbox ??= JSON.parse((await store.get(OUTBOX)) ?? '[]'));
  let sending = null;

  return {
    /** A page loaded: kept, as the copy to show without a connection. */
    async savePage(url, html, status) {
      if (status >= 400 || !html) return;
      const key = url.split('#')[0];
      const list = (await pages()).filter((entry) => entry.url !== key);
      const at = new Date().toISOString();
      list.unshift({ url: key, at });
      for (const old of list.splice(PAGES)) await store.remove(`page:${old.url}`);
      index = list;
      await store.set(`page:${key}`, JSON.stringify({ html, at }));
      await store.set('pages', JSON.stringify(list));
    },
    /** The page as it was last seen (`{ html, at }`), or null. */
    async page(url) {
      const text = await store.get(`page:${url.split('#')[0]}`);
      return text ? JSON.parse(text) : null;
    },
    async saveStylesheet(href, text) { if (text) await store.set(`css:${href}`, text); },
    stylesheet: (href) => store.get(`css:${href}`),

    /** A form that couldn't be sent: kept, in order, to send when the connection is back. */
    async keep(post) {
      const list = await queue();
      list.push({ ...post, at: new Date().toISOString() });
      await store.set(OUTBOX, JSON.stringify(list));
      return list.length;
    },
    waiting: async () => (await queue()).length,
    /**
     * Sends what's waiting, oldest first, with `send(post)` (which throws when there's still no
     * connection: then the rest wait for the next try). What the server refused is let go of.
     */
    flush(send) {
      sending ??= (async () => {
        const list = await queue();
        let sent = 0;
        const refused = [];
        while (list.length) {
          let status;
          try {
            status = await send(list[0]);
          } catch {
            break; // still offline
          }
          const post = list.shift();
          if (status >= 400) refused.push({ ...post, status });
          else sent++;
          await store.set(OUTBOX, JSON.stringify(list));
        }
        return { sent, refused, left: list.length };
      })().finally(() => { sending = null; });
      return sending;
    },
  };
}
