// npm run preview -- <server> <components folder> <out folder> <path>…
//
// What the phone draws, without a phone: each path is loaded from the server as the app would,
// drawn by the renderer through react-native-web, and written as an HTML page at a phone's width
// (open it in a browser, or screenshot it). A path `!module.js` runs that module's default
// export with the app first (to sign in, say).
import { pathToFileURL } from 'node:url';
import '../../src/dom/window.js';
import { install } from '../../src/dom/index.js';
import { readdirSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

install({ url: 'http://localhost/' });
const [server, componentsDir, outDir, ...paths] = process.argv.slice(2);
if (!server || !componentsDir || !outDir) {
  console.error('usage: npm run preview -- <server> <components folder> <out folder> <path>…');
  process.exit(1);
}
const React = (await import('react')).default;
const { renderToString } = await import('react-dom/server');
const { AppRegistry } = await import('react-native');
const { DocumentView } = await import('../../src/react-native/render.js');
// SVG: react-native-svg's components drawn as the DOM's own <svg>.
(await import('../../src/react-native/svg.js')).useSvgLibrary((await import('./svg-web.js')).default);
const { createApp } = await import('../../src/app.js');

// The components, compiled as Metro would (the checkout's compiler, or $ZUBRA_COMPILER).
const here = dirname(fileURLToPath(import.meta.url));
const compiler = process.env.ZUBRA_COMPILER ?? ['release', 'debug'].map((p) => join(here, `../../../target/${p}/zubra`)).find(existsSync);
if (!compiler) throw new Error('no compiler: build the checkout (cargo build) or set ZUBRA_COMPILER');
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p); } else if (p.endsWith('.zb')) files.push(p); } };
walk(resolve(componentsDir));
const build = join(resolve(outDir), '.components');
for (const file of files) {
  const js = execFileSync(compiler, ['compile', file, '--emit', 'js'], { encoding: 'utf8' });
  const dest = join(build, relative(resolve(componentsDir), file).replace(/\.zb$/, '.js'));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, js);
}
writeFileSync(join(build, 'package.json'), '{"type":"module"}');
for (const file of files) await import(pathToFileURL(join(build, relative(resolve(componentsDir), file).replace(/\.zb$/, '.js'))).href);

// Cookies, as the phone keeps them (Node's fetch doesn't), and redirects followed by hand so a
// cookie set on one is kept.
const jar = new Map();
async function phoneFetch(url, init = {}) {
  let target = url;
  let options = { ...init };
  for (let hop = 0; hop < 10; hop++) {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const response = await fetch(target, { ...options, redirect: 'manual', headers: { ...options.headers, ...(cookie ? { cookie } : {}) } });
    for (const line of response.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(';');
      jar.set(pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1).trim());
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      target = new URL(location, target).href;
      if (response.status !== 307 && response.status !== 308) options = { headers: options.headers };
      continue;
    }
    Object.defineProperty(response, 'url', { value: target });
    return response;
  }
  throw new Error('too many redirects');
}

const app = createApp({ server, fetch: phoneFetch });
let n = 0;
for (const path of paths) {
  if (path.startsWith('!')) { await (await import(pathToFileURL(resolve(path.slice(1))).href)).default(app); continue; }
  await app.navigate(path);
  await new Promise((r) => setTimeout(r, 80));
  AppRegistry.registerComponent('page', () => () => React.createElement(DocumentView, { document: app.document, engine: app.engine }));
  // A first pass starts what the page fetches (images its CSS names); the second draws them.
  renderToString(AppRegistry.getApplication('page', {}).element);
  await new Promise((r) => setTimeout(r, 300));
  const { element, getStyleElement } = AppRegistry.getApplication('page', {});
  const name = `${String(n++).padStart(2, '0')}-${path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home'}.html`;
  writeFileSync(join(resolve(outDir), name), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=390">${renderToString(getStyleElement())}<style>html,body,#root{margin:0;height:100%;font-family:Roboto,system-ui,sans-serif}body{max-width:390px}</style></head><body><div id="root" style="display:flex;min-height:100%">${renderToString(element)}</div></body></html>`);
  console.log(`${path} → ${name} (${app.state.httpStatus ?? app.state.status})`);
}
process.exit(0);
