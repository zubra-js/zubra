// The app: a Zubra site's pages, drawn natively. Pages come from the app's own server, the one
// that serves its website (@zubra/server and @zubra/router), so `load`, actions, sign-in and every
// other server-side part keep working unchanged: the phone asks for a page's HTML, hydrates it
// with the components bundled into the app, and draws it with native views. Links and forms go
// back to the server the way they would without JavaScript in a browser — a GET for a link, a
// POST for a form, then the page it redirects to — and the bundled components make each page
// interactive in between.
//
// With no server, `routes` renders the app's own pages: components with props given by a
// `load` that runs on the phone.

import { restoreStorage, defaultStorage, defaultFileSystem } from './storage.js';
import { createOffline, fileStore, asyncStore, memoryStore, formSnapshot, formIndex, findForm, checkAgainst, fillForm } from './offline.js';
import { formEntries, resolveURL } from './dom/nodes.js';
import { parseInto } from './dom/parse.js';
import { StyleEngine } from './style/cascade.js';

/**
 * Make an app. Options:
 * - `server`: the URL of the site's server (pages, forms and stylesheets come from it).
 * - `start`: the first path to show (default `/`).
 * - `routes`: pages without a server, `[{ path: '/farms/:id', tag: 'farm-page', load?({ params, url }) }]`.
 * - `styles`: CSS for every page, besides the server's and the components' own.
 * - `headers`: sent with every request (an API key, a client marker).
 * - `fetch`: the fetch to use (defaults to the global one).
 * - `openExternal(url)`: what happens to a link off the site (React Native's Linking).
 * - `prefetch`: `false` to ask for a link's page only once it's tapped, not as soon as a finger is
 *   on it (for a site whose links change something on the server).
 */
export function createApp(options = {}) {
  const document = globalThis.document;
  if (!document?._registry) throw new Error('@zubra/native: import "@zubra/native/install" first, before any component (it gives the runtime its document)');
  ensureURL();
  const server = options.server ? new URL(options.server) : null;
  const doFetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const engine = new StyleEngine(document, { styles: options.styles, media: options.media });
  const listeners = new Set();
  const linked = new Map(); // stylesheet URL → its text (or a promise of it)
  let state = { status: 'idle', url: null, error: null, offline: null, waiting: 0, conflicts: 0 };
  let generation = 0;
  // `offline`: pages kept to show without a connection, and posts kept until it's back.
  const offline = options.offline
    ? createOffline(options.offline.store ?? fileStore(defaultFileSystem()) ?? asyncStore(defaultStorage()) ?? memoryStore())
    : null;

  const external = (url) => (options.openExternal ?? app.openExternal ?? (() => {}))(url);
  const set = (next) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  };
  const base = () => (server ? server.href : 'http://localhost/');

  // ---- requests -----------------------------------------------------------------------------

  async function request(url, init = {}) {
    const headers = { Accept: 'text/html,application/xhtml+xml', 'X-Zubra-Client': 'native', ...options.headers, ...init.headers };
    const response = await doFetch(url, { credentials: 'include', redirect: 'follow', ...init, headers });
    const text = await response.text();
    return { status: response.status, url: response.url || url, text, type: response.headers?.get?.('content-type') ?? '', header: (name) => response.headers?.get?.(name) ?? null };
  }

  /**
   * A form with files: sent by XMLHttpRequest, which reads each from its place on the phone as it
   * goes. (Expo's fetch can't: it takes a file only as its bytes.)
   */
  function upload(url, body, headers) {
    return new Promise((resolve, reject) => {
      const xhr = new globalThis.XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      for (const [name, value] of Object.entries({ Accept: 'text/html,application/xhtml+xml', 'X-Zubra-Client': 'native', ...options.headers, ...headers })) xhr.setRequestHeader(name, value);
      xhr.onload = () => resolve({ status: xhr.status, url: xhr.responseURL || url, text: xhr.responseText, type: xhr.getResponseHeader('content-type') ?? '', header: (name) => xhr.getResponseHeader(name) });
      xhr.onerror = xhr.ontimeout = () => reject(new Error('Network request failed'));
      xhr.send(body);
    });
  }

  async function stylesheet(href) {
    if (!linked.has(href)) {
      linked.set(href, doFetch(href, { headers: { Accept: 'text/css', ...options.headers } })
        .then((r) => (r.ok ? r.text() : ''))
        .then((text) => { linked.set(href, text); offline?.saveStylesheet(href, text).catch(() => {}); return text; }, async () => {
          linked.delete(href);
          // Without a connection: the copy kept last time.
          return (await offline?.stylesheet(href).catch(() => null)) ?? '';
        }));
    }
    return linked.get(href);
  }

  /** A post's body, as a browser sends it: multipart with files, or url-encoded. */
  function postBody(entries, multipart) {
    const headers = {};
    let body;
    if (multipart && globalThis.__NativeFormData) {
      body = new globalThis.__NativeFormData();
      // A chosen file uploads from its uri, as React Native's FormData sends it.
      for (const [k, v] of entries) body.append(k, isFile(v) ? { uri: v.uri, name: v.name, type: v.type } : String(v));
    } else {
      // Without multipart, a browser sends a file's name.
      body = new URLSearchParams(entries.map(([k, v]) => [k, isFile(v) ? v.name : String(v)])).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    return { body, headers };
  }

  function post(action, entries, multipart, origin) {
    const { body, headers } = postBody(entries, multipart);
    // The page's origin, as a browser sends with a form post (servers check it against CSRF).
    headers.Origin = origin;
    const native = typeof body !== 'string' && !options.fetch && globalThis.XMLHttpRequest;
    return native ? upload(action, body, headers) : request(action, { method: 'POST', body, headers });
  }

  /** A page that came: kept for offline, and what was waiting for the connection sent. */
  /** Who a response says is signed in: its X-Zubra-Identity, or null. */
  const identityOf = (response) => response.header?.('x-zubra-identity') || null;

  /**
   * What a response says about what the phone keeps: `Clear-Site-Data` lets go of it (as a
   * browser does), and a change of who's signed in (X-Zubra-Identity) lets go of the kept pages
   * and of the posts kept for someone else.
   */
  async function observe(response) {
    if (!offline) return;
    const clear = (response.header?.('clear-site-data') ?? '').toLowerCase();
    if (clear) {
      const all = clear.includes('"*"');
      const storage = all || clear.includes('"storage"');
      await offline.clear({ cache: all || clear.includes('"cache"'), storage });
      if (storage) {
        try { globalThis.localStorage?.clear(); globalThis.sessionStorage?.clear(); } catch { /* none */ }
      }
    }
    const { posts } = await offline.identify(identityOf(response));
    const [waiting, held] = await Promise.all([offline.waiting(), offline.conflicts()]);
    const changed = waiting !== state.waiting || held.length !== state.conflicts;
    if (posts) set({ waiting, conflicts: held.length, notice: { text: `${posts === 1 ? 'A change' : `${posts} changes`} made offline by someone else signed in on this phone ${posts === 1 ? 'was' : 'were'} let go of.` } });
    else if (changed) set({ waiting, conflicts: held.length });
  }

  async function online(url, response) {
    if (!offline) return;
    await observe(response).catch(() => {});
    if (response.status < 400) offline.savePage(url, response.text, response.status).catch(() => {});
    if (state.offline) set({ offline: null });
    flushOffline();
  }

  /** Sends the posts kept while offline (once the connection is back). */
  async function flushOffline() {
    if (!offline) return;
    const me = await offline.identity();
    const { sent, refused, conflicted, signedOut, left } = await offline.flush(async (kept) => {
      // Sent only by whoever made it, and over the page as it was when the change was made:
      // someone may have changed it since.
      let entries = kept.entries;
      const now = kept.page ? await request(kept.page) : null;
      if (now) {
        const who = identityOf(now);
        // Nobody signed in: it waits until the person who made it signs in again.
        if (now.status === 401 || (who === null && (kept.who ?? null) !== null)) return { signedOut: true };
        // Someone else signed in: never sent as them.
        if (who !== (kept.who ?? null) || (kept.who ?? null) !== me) return { someoneElse: true };
      }
      if (kept.baseline && now) {
        let form = null;
        if (now.status < 400) {
          const inert = document._inertDocument();
          const holder = inert.createDocumentFragment();
          parseInto(holder, now.text, inert);
          form = findForm(holder, kept, now.url || kept.page);
        }
        const check = checkAgainst(kept, form);
        if (!check.ok) return { conflict: check.why };
        entries = check.entries;
      }
      const response = await post(kept.action, entries, kept.multipart, kept.origin);
      if (response.status === 401) return { signedOut: true };
      return { status: response.status };
    });
    if (signedOut) set({ waiting: left, notice: { text: `Sign in again to send ${left === 1 ? 'the change' : `the ${left} changes`} made offline.` } });
    if (!sent && !refused.length && !conflicted.length) return;
    const lines = [];
    if (sent) lines.push(`${sent === 1 ? 'A change' : `${sent} changes`} made offline ${sent === 1 ? 'was' : 'were'} saved.`);
    if (conflicted.length) lines.push(`${conflicted.length === 1 ? 'A change' : `${conflicted.length} changes`} made offline ${conflicted.length === 1 ? 'wasn’t' : 'weren’t'} sent: ${conflicted.length === 1 ? 'its page' : 'their pages'} changed since. Review ${conflicted.length === 1 ? 'it' : 'them'} before sending.`);
    const someoneElse = refused.filter((one) => one.someoneElse).length;
    const turnedDown = refused.length - someoneElse;
    if (someoneElse) lines.push(`${someoneElse === 1 ? 'A change' : `${someoneElse} changes`} made offline by someone else signed in on this phone ${someoneElse === 1 ? 'was' : 'were'} let go of.`);
    if (turnedDown) lines.push(`${turnedDown === 1 ? 'A change' : `${turnedDown} changes`} made offline couldn’t be saved (the server refused ${turnedDown === 1 ? 'it' : 'them'}).`);
    set({ waiting: left, conflicts: (await offline.conflicts()).length, notice: { text: lines.join(' ') } });
  }

  /**
   * A change made offline that its page changed under: the page as it is now, with the change put
   * back into its form, for a person to check against what's there and send (or leave).
   */
  async function reviewConflict(id) {
    if (!offline) return;
    const list = await offline.conflicts();
    const one = id === undefined ? list[0] : list.find((c) => c.id === id);
    if (!one) return;
    await navigate(one.page);
    const form = findForm(document, one, globalThis.location.href);
    await offline.resolve(one.id);
    const left = (await offline.conflicts()).length;
    if (!form) {
      set({ conflicts: left, notice: { text: 'The form for this change isn’t on its page any more, so it was let go of.' } });
      return;
    }
    fillForm(form, one.entries);
    form.scrollIntoView?.();
    set({ conflicts: left, notice: { text: 'Your change from offline is filled in over the latest. Check it, then send it — or leave the page to let it go.' } });
  }

  async function discardConflict(id) {
    if (!offline) return;
    await offline.resolve(id);
    set({ conflicts: (await offline.conflicts()).length });
  }

  // ---- showing a page --------------------------------------------------------------------------

  /** Put a server page's HTML in the document: its stylesheets, its body, hydrated. */
  async function show(html, url) {
    const inert = document._inertDocument();
    const holder = inert.createDocumentFragment();
    parseInto(holder, html, inert);
    const find = (name) => {
      const stack = [...holder.childNodes];
      while (stack.length) {
        const node = stack.shift();
        if (node.nodeType !== 1) continue;
        if (node.localName === name) return node;
        stack.unshift(...node.childNodes);
      }
      return null;
    };
    const head = find('head');
    const body = find('body') ?? holder;
    // Stylesheets: inline <style> and fetched <link rel=stylesheet>, in document order.
    const sheets = [];
    for (const node of head ? head.querySelectorAll('style, link') : []) {
      if (node.localName === 'style') sheets.push(Promise.resolve(node.textContent));
      else if (/\bstylesheet\b/i.test(node.getAttribute('rel') ?? '') && node.getAttribute('href') && !node.hasAttribute('disabled')) {
        // A stylesheet for other media (print, the dark scheme on a light screen) is kept as
        // an @media block, so it applies when the screen matches.
        const media = node.getAttribute('media');
        if (media && media !== 'all' && media !== 'screen') {
          sheets.push(stylesheet(new URL(node.getAttribute('href'), url).href).then((text) => `@media ${media} {\n${text}\n}`));
          continue;
        }
        sheets.push(stylesheet(new URL(node.getAttribute('href'), url).href));
      }
    }
    const texts = await Promise.all(sheets);
    // Scripts from the server never run: code comes only from the app's bundle, where the
    // components they would load already are. A data script (JSON) stays, for the components
    // that read it; a script whose src the app lists in `scripts` runs its bundled stand-in.
    const pageScripts = [];
    for (const script of [...(head?.querySelectorAll('script') ?? []), ...(body.querySelectorAll?.('script') ?? [])]) {
      const type = (script.getAttribute('type') ?? '').trim().toLowerCase();
      if (/^application\/([\w.+-]+\+)?json$/.test(type)) continue;
      const src = script.getAttribute('src');
      if (src && options.scripts) {
        const path = new URL(src, url);
        const entry = options.scripts[path.pathname] ?? options.scripts[path.href];
        if (typeof entry === 'function') pageScripts.push(entry);
      }
      script.remove();
    }
    globalThis.location._set(url);
    const title = head?.querySelector('title')?.textContent;
    const target = document.body;
    const headStyles = document.head;
    headStyles.replaceChildren(...texts.map((text) => {
      const style = document.createElement('style');
      style.textContent = text;
      return style;
    }));
    if (title) document.title = title;
    // The old page goes first: what's left of it isn't styled again for the new page's attributes.
    target.replaceChildren();
    if (body.localName === 'body') {
      for (const attr of target.getAttributeNames()) target.removeAttribute(attr);
      for (const { name, value } of body.attributes) target.setAttribute(name, value);
    }
    const html_ = find('html');
    if (html_) for (const { name, value } of html_.attributes) document.documentElement.setAttribute(name, value);
    // Moving the nodes into the live document upgrades the custom elements, which hydrate.
    const content = document.importNode(body.localName === 'body' ? fragmentOf(inert, body) : body, true);
    target.replaceChildren(content);
    redrawn();
    focusAutofocus();
    for (const run of pageScripts) {
      try {
        await run({ url, document });
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  }

  /** A new page: drawn from the root down, once (its styles and its content have both changed). */
  function redrawn() {
    engine.epoch++;
    engine.onSheetsChanged?.();
  }

  function fragmentOf(doc, element) {
    const fragment = doc.createDocumentFragment();
    fragment.append(...element.childNodes);
    return fragment;
  }

  function focusAutofocus() {
    // (Not one that isn't showing: a closed dialog's is for when it opens.)
    const auto = [...document.body.querySelectorAll('[autofocus]')].find((element) => !element.closest('dialog:not([open]), details:not([open]), [hidden]'));
    if (auto) queueMicrotask(() => auto.focus());
  }

  /** A page of the app's own routes (no server). */
  async function showRoute(url) {
    const path = new URL(url).pathname;
    for (const route of options.routes ?? []) {
      const params = matchPath(route.path, path);
      if (!params) continue;
      const props = route.load ? await route.load({ params, url: new URL(url), app }) : {};
      if (props && props.redirect) return navigate(new URL(props.redirect, url).href, { history: 'replace' });
      globalThis.location._set(url);
      const element = document.createElement(route.tag);
      Object.assign(element, props ?? {});
      for (const [name, value] of Object.entries(params)) if (!(name in (props ?? {}))) element[name] = value;
      const shell = options.shell ? document.createElement(options.shell) : null;
      if (shell) { Object.assign(shell, options.shellProps?.({ url: new URL(url) }) ?? {}); shell.append(element); }
      document.body.replaceChildren(shell ?? element);
      redrawn();
      focusAutofocus();
      return;
    }
    throw Object.assign(new Error(`No page at ${path}`), { status: 404 });
  }

  // ---- navigation ------------------------------------------------------------------------------

  // A link's page, asked for while the finger is still on it, for the tap to show: once, and only
  // while it's fresh.
  const AHEAD_MS = 5000;
  let ahead = null;
  const pageOf = (url) => url.split('#')[0];

  function prefetch(link) {
    if (options.prefetch === false || !server) return;
    const target = link.getAttribute('target');
    if (link.hasAttribute('download') || (target && !['_self', '_top', '_parent'].includes(target))) return;
    const url = link.href;
    if (!url || !sameSite(url)) return;
    const here = globalThis.location?.href;
    if (here && pageOf(url) === pageOf(here) && url.includes('#')) return; // a place on this page
    if (ahead?.page === pageOf(url) && Date.now() - ahead.at < AHEAD_MS) return;
    ahead = { page: pageOf(url), at: Date.now(), response: request(pageOf(url)).catch(() => null) };
  }

  /** The page asked for ahead for `url`, if there's one fresh: taken, so it's shown once. */
  function takeAhead(url) {
    const was = ahead;
    ahead = null;
    return was && was.page === pageOf(url) && Date.now() - was.at < AHEAD_MS ? was.response : null;
  }

  const sameSite = (url) => {
    const u = new URL(url);
    return server ? u.origin === server.origin : u.origin === new URL(base()).origin;
  };

  /** Show the page at `href`: from the server, or the app's routes. */
  async function navigate(href, { history = 'push', reload = false } = {}) {
    // Relative to the page — or to the server, before the first page has loaded.
    const page = globalThis.location?.href;
    const url = new URL(href, page && sameSite(page) ? page : base()).href;
    if (!sameSite(url)) {
      external(url);
      return;
    }
    const here = state.url && new URL(state.url);
    const there = new URL(url);
    if (!reload && here && here.origin === there.origin && here.pathname === there.pathname && here.search === there.search && there.hash) {
      // A link within the page: nothing to load.
      if (history === 'push') { globalThis.history._keepScroll(); globalThis.history.pushState(null, '', url); }
      set({ url });
      land(history);
      return;
    }
    const mine = ++generation;
    set({ status: 'loading', error: null });
    try {
      if (server) {
        const early = reload ? null : await takeAhead(url);
        let response;
        try {
          response = early ?? await request(url);
        } catch (error) {
          // No connection: the page as it was last seen, if it was kept.
          const kept = offline ? await offline.page(url).catch(() => null) : null;
          if (!kept || mine !== generation) throw error;
          if (history === 'push') globalThis.history._keepScroll();
          await show(kept.html, url);
          record(url, history);
          land(history);
          set({ status: 'ready', url, httpStatus: 200, offline: { since: kept.at } });
          return;
        }
        if (mine !== generation) return;
        online(url, response);

        if (history === 'push') globalThis.history._keepScroll();
        // (A redirect that names no fragment keeps the link's.)
        const at = response.url.includes('#') ? response.url : response.url + there.hash;
        await show(response.text, at);
        record(at, history);
        land(reload && history === 'replace' ? 'reload' : history);
        set({ status: 'ready', url: at, httpStatus: response.status });
      } else {
        if (history === 'push') globalThis.history._keepScroll();
        await showRoute(url);
        if (mine !== generation) return;
        record(url, history);
        land(reload && history === 'replace' ? 'reload' : history);
        set({ status: 'ready', url });
      }
    } catch (error) {
      if (mine !== generation) return;
      set({ status: 'error', error, url });
    }
  }

  /**
   * Where a page shown is scrolled to, as in a browser: a new one to its top (or the element its
   * address names), one come back to where it was left, one loaded again where it is.
   */
  function land(history) {
    if (history === 'reload') return;
    const id = decodeURIComponent(globalThis.location.hash.slice(1));
    const node = history !== 'none' && id ? document.getElementById(id) : null;
    const target = { y: history === 'none' ? globalThis.history._scroll : 0, node };
    if (document._scroller) document._scroller.land(target);
    else document._landing = target; // not drawn yet
  }

  function record(url, history) {
    if (history === 'push' && state.url) globalThis.history.pushState(null, '', url);
    else if (history !== 'none') globalThis.history.replaceState(null, '', url);
  }

  /** Send a form to its action, the way a browser does, and show the page that comes back. */
  async function submit(form, submitter) {
    const method = (submitter?.getAttribute?.('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase();
    const action = resolveURL(document, submitter?.getAttribute?.('formaction') ?? form.getAttribute('action') ?? globalThis.location.href);
    const entries = formEntries(form, submitter);
    if (method === 'dialog') {
      form.closest('dialog')?.close(submitter?.value);
      return;
    }
    if (!sameSite(action)) { external(action); return; }
    if (method !== 'post') {
      const url = new URL(action);
      url.search = new URLSearchParams(entries.map(([k, v]) => [k, isFile(v) ? v.name : String(v)])).toString();
      return navigate(url.href);
    }
    if (!server) {
      const handler = (options.actions ?? {})[new URL(action).pathname];
      if (!handler) { set({ status: 'error', error: new Error(`No action at ${new URL(action).pathname}`) }); return; }
      const result = await handler({ form: Object.fromEntries(entries), entries, app });
      return navigate(result?.redirect ? new URL(result.redirect, action).href : globalThis.location.href, { history: result?.redirect ? 'push' : 'replace', reload: true });
    }
    const multipart = (submitter?.getAttribute?.('formenctype') ?? form.getAttribute('enctype')) === 'multipart/form-data';
    const origin = new URL(globalThis.location.href).origin;
    const mine = ++generation;
    set({ status: 'loading', error: null });
    let response;
    try {
      response = await post(action, entries, multipart, origin);
    } catch (error) {
      if (mine !== generation) return;
      // (A form marked data-offline="never" needs the connection: it isn't kept.)
      // (Nor one whose action the app names in `offline.never`: a payment, an email sent.)
      const never = options.offline?.never;
      const path = new URL(action).pathname;
      const refused = form.getAttribute('data-offline') === 'never'
        || (never instanceof RegExp ? never.test(path) : typeof never === 'function' ? never(path, form) : false);
      if (!offline || refused) {
        set({ status: 'error', error: Object.assign(new Error('You’re offline, and this needs a connection. Try again once you’re back online.'), { cause: error, offline: true }) });
        return;
      }
      // No connection: kept, to send when it's back (its files are on the phone already), with
      // what the form showed before it was changed, so it isn't sent over a change made since.
      const page = globalThis.location.href;
      const snapshot = formSnapshot(form);
      const kept = {
        action, multipart, origin, page,
        entries: entries.map(([k, v]) => [k, isFile(v) ? { uri: v.uri, name: v.name, type: v.type } : String(v)]),
      };
      if (form.getAttribute('data-offline') !== 'always') {
        Object.assign(kept, { baseline: snapshot.shown, hiddenNames: snapshot.hidden.map(([name]) => name), formIndex: formIndex(form, kept, page) });
      }
      const waiting = await offline.keep(kept);
      set({ status: 'ready', waiting, offline: state.offline ?? { since: null }, notice: { text: 'You’re offline. This is kept on the phone and will be sent when you’re back online.' } });
      return;
    }
    try {
      if (mine !== generation) return;
      online(response.url, response);
      globalThis.history._keepScroll();
      await show(response.text, response.url);
      // A redirect after the post (the usual answer) is a new page; a page re-rendered with errors replaces this one.
      record(response.url, response.url !== state.url ? 'push' : 'replace');
      land('push');
      set({ status: 'ready', url: response.url, httpStatus: response.status });
    } catch (error) {
      if (mine !== generation) return;
      set({ status: 'error', error });
    }
  }

  // The DOM hands links and forms to the app.
  document._navigate = (href, info = {}) => {
    if (info.target === '_blank') return external(new URL(href).href);
    return navigate(href, { history: info.history ?? 'push', reload: info.reload });
  };
  document._submit = (form, submitter) => submit(form, submitter);
  document._prefetch = prefetch;
  document._onInvalid = (control, message) => {
    const name = control.labels?.[0]?.textContent.trim() || control.getAttribute('aria-label');
    set({ notice: { text: name ? `${name}: ${message}` : message } });
  };
  document._traverse = (url) => navigate(url, { history: 'none' });

  const app = {
    document,
    engine,
    server,
    get state() { return state; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    navigate,
    submit,
    /** Sends what was kept while offline: the app calls it when it comes back to the front. */
    flushOffline,
    /** The changes made offline that the page changed under, each waiting for a look. */
    conflicts: () => offline?.conflicts() ?? Promise.resolve([]),
    reviewConflict,
    discardConflict,
    reload: () => navigate(globalThis.location.href, { history: 'replace', reload: true }),
    back() {
      if (!globalThis.history.canGoBack) return false;
      globalThis.history.back();
      return true;
    },
    start() {
      resolveRelativeFetches();
      // What a last launch left kept or held, counted for the bar.
      if (offline) Promise.all([offline.waiting(), offline.conflicts()]).then(([waiting, held]) => { if (waiting || held.length) set({ waiting, conflicts: held.length }); }, () => {});
      const start = new URL(options.start ?? '/', base()).href;
      globalThis.location._set(start);
      // `storage`: localStorage as it was at the last launch, before any component reads it.
      if (options.storage) {
        const storage = options.storage === true ? defaultStorage() : options.storage;
        set({ status: 'loading', error: null }); // the loading screen while it's read
        // A storage that never answers doesn't keep the app from starting.
        const restored = Promise.race([restoreStorage(storage).catch(() => {}), new Promise((done) => setTimeout(done, 2000))]);
        return restored.then(() => navigate(start, { history: 'replace' }));
      }
      return navigate(start, { history: 'replace' });
    },
    /** The screen changed size (or scheme): media queries and viewport units follow. */
    setMedia(media) {
      engine.media = { ...engine.media, ...media };
      globalThis.__zubraMedia = engine.media;
      engine.epoch++;
      engine.onSheetsChanged?.();
      globalThis.__zubraMediaChanged?.();
    },
  };
  return app;
}

/**
 * Relative URLs given to fetch (a component's fetch('/api/…'), a server function's endpoint)
 * resolve against the page, as in a browser. Wrapped when the app starts: by then the platform's
 * own fetch (Expo's) is in place.
 */
function resolveRelativeFetches() {
  const current = globalThis.fetch;
  if (!current || current.__zubra) return;
  const resolving = (input, init) => {
    if (typeof input === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(input)) input = new URL(input, globalThis.location.href).href;
    return current(input, init);
  };
  resolving.__zubra = true;
  try {
    globalThis.fetch = resolving;
  } catch { /* a fetch that can't be replaced: absolute URLs only */ }
}

/** A URL with the whole API: Expo's, or react-native-url-polyfill's for a bare React Native app. */
function ensureURL() {
  const works = () => {
    try {
      const url = new URL('/a?b=1#c', 'http://x.example/');
      return url.pathname === '/a' && url.search === '?b=1' && url.hash === '#c';
    } catch {
      return false;
    }
  };
  if (works()) return;
  try {
    require('react-native-url-polyfill/auto');
  } catch { /* not installed */ }
  if (!works()) throw new Error('@zubra/native needs a complete URL: use Expo, or install react-native-url-polyfill and import it first');
}

const isFile = (value) => typeof value === 'object' && value !== null && 'uri' in value;

/** Match a URLPattern-style path (`/farms/:id`, `/docs/:path*`, `/tab/:tab?`) → params or null. */
export function matchPath(pattern, path) {
  const names = [];
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\/:(\w+)\*/g, (_, name) => { names.push(name); return '(?:/(.*))?'; })
    .replace(/\/:(\w+)\?/g, (_, name) => { names.push(name); return '(?:/([^/]+))?'; })
    .replace(/:(\w+)/g, (_, name) => { names.push(name); return '([^/]+)'; });
  const m = new RegExp(`^${source}/?$`).exec(path);
  if (!m) return null;
  return Object.fromEntries(names.map((name, i) => [name, m[i + 1] === undefined ? undefined : decodeURIComponent(m[i + 1])]));
}
