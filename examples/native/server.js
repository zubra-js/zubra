// The example's server: the same kind of server as potomac-hq's — @zubra/server for the
// components, @zubra/router for the pages, and a few form handlers — and the only one there is.
// A browser gets its pages; so does the phone app in app/, which draws them natively.
//
//   npm start            http://localhost:3000, and on your network for the phone
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createZubra } from '@zubra/server';
import { createRouter } from '@zubra/router';
import { addTask, findTask } from './store.js';

const components = fileURLToPath(new URL('./components', import.meta.url));
const zubra = createZubra({ components, inline: false });
const router = await createRouter({
  zubra,
  components,
  lang: 'en',
  head: '<link rel="stylesheet" href="/app.css">',
});
const css = readFileSync(new URL('./public/app.css', import.meta.url), 'utf8');

/** A posted form's fields. */
async function fields(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return Object.fromEntries(new URLSearchParams(body));
}

const see = (res, location) => res.writeHead(303, { location }).end();

export const server = createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/app.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(css);
    if (zubra.handle(req, res)) return;
    if (req.method === 'POST') {
      const form = await fields(req);
      if (pathname === '/tasks') {
        if (!form.title?.trim()) return see(res, '/tasks');
        const task = addTask(form);
        return see(res, `/tasks?added=${encodeURIComponent(task.title)}`);
      }
      const toggle = /^\/tasks\/([\w-]+)\/toggle$/.exec(pathname);
      if (toggle) {
        const task = findTask(toggle[1]);
        if (task) task.done = !task.done;
        return see(res, form.back?.startsWith('/') ? form.back : '/tasks');
      }
      const save = /^\/tasks\/([\w-]+)$/.exec(pathname);
      if (save) {
        const task = findTask(save[1]);
        if (task) task.notes = form.notes ?? '';
        return see(res, `/tasks/${save[1]}?saved`);
      }
    }
    if (await router.handle(req, res)) return;
    await router.notFound(req, res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Something went wrong');
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, '0.0.0.0', () => {
    const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    console.log(`Field HQ on http://localhost:${port}${lan ? ` and http://${lan}:${port} (for the phone)` : ''}`);
  });
}
