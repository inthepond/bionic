// Bionic on the user's own computer: serves the app to their browser, signs in
// to their ChatGPT plan, and lets other AI apps on the same computer drive the
// open window. Listens on 127.0.0.1 only and has no dependencies.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatGpt, dataDir } from './chatgpt.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORT = 4620;
const CALL_TIMEOUT_MS = 180_000;
const PAGE_WAIT_MS = 45_000;
const MAX_BODY = 24 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.zip': 'application/zip', '.stl': 'model/stl', '.svg': 'image/svg+xml',
};

export function openInBrowser(url) {
  if (process.env.BIONIC_NO_BROWSER) return;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** A secret other programs of this user can read, and web pages can't. */
export function bridgeSecret() {
  const file = join(dataDir(), 'bridge-secret');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch {
    // first run
  }
  mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const made = randomBytes(32).toString('hex');
  writeFileSync(file, made, { mode: 0o600 });
  return made;
}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const notePage = (title, text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-content:center;padding:24px;background:linear-gradient(#f4f1ea 40%,#bbd5cc);color:#0d2023;font:18px/1.5 system-ui,sans-serif;text-align:center}h1{font:350 44px/1.1 Georgia,serif;margin:0 0 12px}p{margin:0;max-width:44ch}</style>
<h1>${esc(title)}</h1><p>${esc(text)}</p>`;

export async function startHost({ port = DEFAULT_PORT, dist = join(here, '..', 'dist'), version = '0', openai, log = () => {} } = {}) {
  const secret = bridgeSecret();
  /** Open Bionic windows, newest last. */
  const pages = [];
  const calls = new Map();
  /** AI apps connected through MCP: id -> name. */
  const clients = new Map();
  let waiting = [];
  let callSeq = 0;

  const send = (page, type, data) => page.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  const chatgpt = new ChatGpt({ openai, onChange: () => tellPages() });
  const status = () => ({ bionic: version, chatgpt: chatgpt.status(), clients: [...new Set(clients.values())], script: join(here, '..', 'bin', 'bionic.mjs') });
  const tellPages = () => pages.forEach((p) => send(p, 'status', status()));

  function pageReady(open) {
    if (pages.length) return Promise.resolve(pages.at(-1));
    if (open) openInBrowser(`http://127.0.0.1:${server.address().port}/`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting = waiting.filter((w) => w !== done);
        reject(new Error(`Bionic's window did not open. Open http://127.0.0.1:${server.address().port}/ in a browser and try again.`));
      }, PAGE_WAIT_MS);
      const done = (page) => {
        clearTimeout(timer);
        resolve(page);
      };
      waiting.push(done);
    });
  }

  /** Runs one tool in the open window, opening it first if needed. */
  async function call(tool, input, from) {
    const page = await pageReady(true);
    const id = String(++callSeq);
    const outcome = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(new Error('Bionic took too long to answer.'));
      }, CALL_TIMEOUT_MS);
      calls.set(id, {
        page,
        taken: false,
        settle: (r) => {
          clearTimeout(timer);
          calls.delete(id);
          if (r.ok || r.unseen) resolve(r);
          else reject(new Error(r.error || 'Bionic could not do that.'));
        },
      });
      send(page, 'call', { id, tool, input, from });
    });
    // The window went away before it saw the request, so asking a new one is safe.
    return outcome.unseen ? call(tool, input, from) : outcome.result;
  }

  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  async function body(req) {
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw Object.assign(new Error('too large'), { status: 413 });
      parts.push(chunk);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
  }

  async function handle(req, res) {
    const at = server.address().port;
    // Another site can point a name at 127.0.0.1; only our own names are served.
    const hosts = [`127.0.0.1:${at}`, `localhost:${at}`];
    if (!hosts.includes(req.headers.host ?? '')) return json(res, 403, { error: 'wrong host' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;

    if (path === '/auth/callback' && req.method === 'GET') {
      const html = (code, title, text) => {
        res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        res.end(notePage(title, text));
      };
      try {
        const r = await chatgpt.finish(url.searchParams);
        return r.plan
          ? html(200, 'You are connected', 'Go back to Bionic. It is using your ChatGPT plan now. You can close this tab.')
          : html(200, 'Almost there', 'You signed in, but did not let Bionic use your ChatGPT plan. Go back to Bionic and sign in again to allow it.');
      } catch (e) {
        return html(400, 'That did not work', e.message);
      }
    }

    if (path.startsWith('/bridge/') || path.startsWith('/chatgpt/')) {
      // Programs prove themselves with the secret; the page by being same-origin.
      const key = req.headers['x-bionic-secret'];
      const program = typeof key === 'string' && same(key, secret);
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      const ownPage = (origin === undefined || hosts.includes(origin.replace(/^http:\/\//, ''))) && (site === undefined ? origin !== undefined : site === 'same-origin');
      if (path === '/bridge/hello' && req.method === 'GET' && origin === undefined) return json(res, 200, program || ownPage ? status() : { bionic: version });
      if (!program && !ownPage) return json(res, 403, { error: 'not allowed' });
      if (req.method === 'POST' && !String(req.headers['content-type']).startsWith('application/json')) return json(res, 415, { error: 'send JSON' });

      if (path === '/bridge/events' && req.method === 'GET' && ownPage) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const page = { res, id: url.searchParams.get('page') };
        pages.push(page);
        send(page, 'status', status());
        const beat = setInterval(() => res.write(': still here\n\n'), 20_000);
        req.on('close', () => {
          clearInterval(beat);
          pages.splice(pages.indexOf(page), 1);
          for (const c of [...calls.values()]) if (c.page === page) c.settle(c.taken ? { ok: false, error: 'The Bionic window was closed while it was working. Look at the robot before trying again.' } : { unseen: true });
        });
        waiting.splice(0).forEach((w) => w(page));
        return;
      }
      if (path === '/bridge/taken' && req.method === 'POST' && ownPage) {
        const c = calls.get(String((await body(req)).id));
        if (c) c.taken = true;
        return json(res, 200, {});
      }
      if (path === '/bridge/result' && req.method === 'POST' && ownPage) {
        const r = await body(req);
        calls.get(String(r.id))?.settle(r);
        return json(res, 200, {});
      }
      if (path === '/bridge/focus' && req.method === 'POST' && ownPage) {
        // With several windows open, calls go to the one last looked at.
        const { page: id } = await body(req);
        const n = pages.findIndex((p) => p.id === id);
        if (n >= 0) pages.push(...pages.splice(n, 1));
        return json(res, 200, {});
      }
      if (path === '/bridge/call' && req.method === 'POST' && program) {
        const { tool, input, from } = await body(req);
        try {
          return json(res, 200, { ok: true, result: await call(tool, input ?? {}, from) });
        } catch (e) {
          return json(res, 200, { ok: false, error: e.message });
        }
      }
      if (path === '/bridge/client' && req.method === 'POST' && program) {
        const { id, name } = await body(req);
        if (name) clients.set(id, String(name).slice(0, 60));
        else clients.delete(id);
        tellPages();
        return json(res, 200, {});
      }

      try {
        if (path === '/chatgpt/sign-in' && req.method === 'POST' && ownPage) return json(res, 200, { url: chatgpt.begin(at, await body(req)) });
        if (path === '/chatgpt/sign-out' && req.method === 'POST' && ownPage) return json(res, 200, await chatgpt.signOut());
        if (path === '/chatgpt/models' && req.method === 'GET' && ownPage) return json(res, 200, { models: await chatgpt.models() });
        if (path === '/chatgpt/responses' && req.method === 'POST' && ownPage) {
          const stop = new AbortController();
          res.on('close', () => stop.abort());
          const up = await chatgpt.respond(await body(req), stop.signal);
          res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' });
          if (up.body) for await (const chunk of up.body) res.write(chunk);
          return res.end();
        }
      } catch (e) {
        if (res.headersSent) return res.end();
        return json(res, e.status ?? 502, { error: { code: e.code ?? 'failed', message: e.message } });
      }
      return json(res, 404, { error: 'not found' });
    }

    // The app itself.
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'not allowed' });
    const file = normalize(join(dist, path === '/' ? 'index.html' : decodeURIComponent(path)));
    if (!file.startsWith(normalize(dist) + sep) || !existsSync(file) || !statSync(file).isFile()) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      log(`error: ${e.message}`);
      if (!res.headersSent) json(res, e.status ?? 400, { error: e.message });
      else res.end();
    });
  });
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  return {
    port: actual,
    url: `http://127.0.0.1:${actual}/`,
    call,
    chatgpt,
    async close() {
      pages.forEach((p) => p.res.end());
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

/** Finds a Bionic already running on this port, or null. */
export async function findHost(port = DEFAULT_PORT) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/bridge/hello`, { headers: { 'x-bionic-secret': bridgeSecret() }, signal: AbortSignal.timeout(1500) });
    const hello = await res.json();
    return typeof hello.bionic === 'string' ? hello : null;
  } catch {
    return null;
  }
}
