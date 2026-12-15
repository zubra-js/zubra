// Offline, for createApp({ offline: true }): the pages last seen and their stylesheets kept on the
// phone, a page asked for without a connection shown as it was last time, and a form posted
// without one kept and sent once the connection is back.
//
// Kept in files when the app has expo-file-system (pages are too big for Android's AsyncStorage,
// which holds 6 MB in all), in AsyncStorage otherwise, or in memory.

const PAGES = 40; // pages kept, the least recently seen let go of first
const OUTBOX = 'outbox';
const CONFLICTS = 'conflicts';
const IDENTITY = 'identity';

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
  let held = null;
  const conflicts = async () => (held ??= JSON.parse((await store.get(CONFLICTS)) ?? '[]'));
  let sending = null;
  // Who the kept pages and posts belong to: the server's X-Zubra-Identity, or null when it names
  // nobody (signed out, or a server that doesn't say).
  let who;
  const identity = async () => (who === undefined ? (who = JSON.parse((await store.get(IDENTITY)) ?? 'null')) : who);

  /** Lets go of every kept page, and of the posts and held changes not made by `keep` (or all). */
  async function wipePages() {
    for (const entry of await pages()) await store.remove(`page:${entry.url}`);
    index = [];
    await store.set('pages', '[]');
  }

  return {
    /**
     * The server named who's signed in now. Kept pages are someone's: when that changes (signed
     * out, the session ended, someone else signed in) they're let go of. Kept posts wait while
     * nobody is signed in (they're sent once the same person is back), and are let go of when
     * someone else signs in. Returns what was let go of.
     */
    async identify(next) {
      const was = await identity();
      if (next === undefined || next === was) return { pages: false, posts: 0 };
      await wipePages();
      let dropped = 0;
      if (next !== null) {
        const list = await queue();
        const mine = list.filter((post) => (post.who ?? null) === next);
        dropped = list.length - mine.length;
        outbox = mine;
        await store.set(OUTBOX, JSON.stringify(mine));
        held = (await conflicts()).filter((one) => (one.who ?? null) === next);
        await store.set(CONFLICTS, JSON.stringify(held));
      }
      who = next;
      await store.set(IDENTITY, JSON.stringify(next));
      return { pages: true, posts: dropped };
    },
    identity,
    /** Clear-Site-Data: "cache" lets go of the kept pages and stylesheets, "storage" of the posts and held changes too. */
    async clear({ cache = false, storage = false } = {}) {
      if (cache || storage) await wipePages();
      if (storage) {
        outbox = [];
        held = [];
        await store.set(OUTBOX, '[]');
        await store.set(CONFLICTS, '[]');
      }
    },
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
      list.push({ ...post, who: await identity(), at: new Date().toISOString() });
      await store.set(OUTBOX, JSON.stringify(list));
      return list.length;
    },
    waiting: async () => (await queue()).length,
    /**
     * Sends what's waiting, oldest first, with `send(post)`, which throws when there's still no
     * connection (the rest wait for the next try) and returns `{ status }` once sent, or
     * `{ conflict }` when the page changed since the change was made: then it isn't sent, and
     * waits for a person to look at it (`conflicts()`). What the server refused is let go of.
     */
    flush(send) {
      sending ??= (async () => {
        const list = await queue();
        const held = await conflicts();
        let sent = 0;
        const refused = [];
        const conflicted = [];
        let signedOut = false;
        while (list.length) {
          let result;
          try {
            result = await send(list[0]);
          } catch {
            break; // still offline
          }
          // Nobody signed in: it waits for the same person to sign in again, and so does the rest.
          if (result.signedOut) { signedOut = true; break; }
          const post = list.shift();
          if (result.someoneElse) { refused.push({ ...post, status: 0, someoneElse: true }); await store.set(OUTBOX, JSON.stringify(list)); continue; }
          if (result.conflict) { const one = { ...post, why: result.conflict, id: `${post.at}-${held.length}` }; held.push(one); conflicted.push(one); }
          else if (result.status >= 400) refused.push({ ...post, status: result.status });
          else sent++;
          await store.set(OUTBOX, JSON.stringify(list));
          if (result.conflict) await store.set(CONFLICTS, JSON.stringify(held));
        }
        return { sent, refused, conflicted, signedOut, left: list.length };
      })().finally(() => { sending = null; });
      return sending;
    },
    /** The kept changes the page changed under: each waits until it's reviewed or let go of. */
    conflicts: async () => [...(await conflicts())],
    async resolve(id) {
      const list = await conflicts();
      const at = list.findIndex((one) => one.id === id);
      if (at === -1) return null;
      const [one] = list.splice(at, 1);
      await store.set(CONFLICTS, JSON.stringify(list));
      return one;
    },
  };
}

// ---- a kept form against the page as it is now ---------------------------------------------------

const SKIPPED = new Set(['submit', 'button', 'reset', 'image', 'file']);

/**
 * What a form shows before anyone types in it (its fields' defaults, as the server wrote them):
 * `shown` for what a person sees and changes, `hidden` for hidden fields (tokens, ids), which
 * change on their own and aren't compared.
 */
export function formSnapshot(form) {
  const shown = [];
  const hidden = [];
  for (const control of form.elements ?? []) {
    const name = control.getAttribute?.('name');
    if (!name) continue;
    const tag = control.localName;
    if (tag === 'input') {
      const type = (control.getAttribute('type') ?? 'text').toLowerCase();
      if (SKIPPED.has(type)) continue;
      if (type === 'hidden') { hidden.push([name, control.getAttribute('value') ?? '']); continue; }
      if (type === 'checkbox' || type === 'radio') { if (control.hasAttribute('checked')) shown.push([name, control.getAttribute('value') ?? 'on']); continue; }
      shown.push([name, control.getAttribute('value') ?? '']);
    } else if (tag === 'textarea') {
      shown.push([name, control.textContent.replace(/^\n/, '')]);
    } else if (tag === 'select') {
      const options = control.querySelectorAll('option');
      const chosen = options.filter((o) => o.hasAttribute('selected'));
      const picked = chosen.length ? chosen : control.hasAttribute('multiple') || !options.length ? [] : [options[0]];
      for (const option of picked) shown.push([name, option.getAttribute('value') ?? option.textContent.trim()]);
    }
  }
  return { shown, hidden };
}

const same = (a, b) => a.length === b.length && a.every(([n, v], i) => b[i][0] === n && b[i][1] === v);

/** The form a kept post came from, in a page's forms: the same action and method, at the same place among them. */
export function findForm(root, post, pageURL) {
  const forms = root.querySelectorAll('form').filter((form) => sameForm(form, post, pageURL));
  return forms[post.formIndex ?? 0] ?? forms[0] ?? null;
}

function sameForm(form, post, pageURL) {
  const method = (form.getAttribute('method') ?? 'get').toLowerCase();
  let action;
  try { action = new URL(form.getAttribute('action') ?? pageURL, pageURL).href; } catch { return false; }
  return method === 'post' && action === post.action;
}

/** Where a form is among the page's forms that post to the same place (to find it again). */
export function formIndex(form, post, pageURL) {
  return form.ownerDocument.querySelectorAll('form').filter((f) => sameForm(f, post, pageURL)).indexOf(form);
}

/**
 * Whether a kept post can be sent over the page as it is now: `{ ok, entries }` with the page's
 * hidden fields brought up to date, or `{ ok: false, why }` — 'changed' when what the form shows
 * differs from what it showed when the change was made (someone changed it since), 'gone' when
 * the page or its form isn't there any more.
 */
export function checkAgainst(post, form) {
  if (!form) return { ok: false, why: 'gone' };
  const now = formSnapshot(form);
  if (!same(now.shown, post.baseline)) return { ok: false, why: 'changed' };
  const fresh = new Map(now.hidden);
  const hiddenNames = new Set(post.hiddenNames ?? []);
  return { ok: true, entries: post.entries.map(([name, value]) => (hiddenNames.has(name) && fresh.has(name) ? [name, fresh.get(name)] : [name, value])) };
}

/** Puts a kept change back into a form (the fields a person sees), to check and send again. */
export function fillForm(form, entries) {
  const byName = new Map();
  for (const [name, value] of entries) byName.set(name, [...(byName.get(name) ?? []), value]);
  for (const control of form.elements ?? []) {
    const name = control.getAttribute?.('name');
    if (!name || !byName.has(name)) continue;
    const values = byName.get(name).filter((v) => typeof v === 'string');
    const tag = control.localName;
    const type = (control.getAttribute('type') ?? 'text').toLowerCase();
    if (tag === 'input' && (SKIPPED.has(type) || type === 'hidden')) continue;
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) { control.checked = values.includes(control.getAttribute('value') ?? 'on'); continue; }
    if (tag === 'select') { for (const option of control.querySelectorAll('option')) option.selected = values.includes(option.value); continue; }
    control.value = values.shift() ?? '';
    byName.set(name, values);
  }
}
