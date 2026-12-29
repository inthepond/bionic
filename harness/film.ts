/**
 * Films the README's GIFs from the real app.
 *
 *   npm run build && npm run film            all of them
 *   npm run film -- describe code            just these
 *
 * Screenshots are slow, so the app is slowed down instead: its clocks run at
 * SLOW speed, pictures are taken as fast as they come, and the result plays
 * back at normal speed. Nothing on screen is staged, but anything the computer
 * has to work out looks quicker than it is.
 *
 * Needs ffmpeg. Uses gifski for better colour if it is on the PATH or in $GIFSKI.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Browser, Locator, Page } from 'playwright-core';
import { REPO_ROOT, launchBrowser } from './e2e/lib';
// @ts-expect-error plain JavaScript, so it runs without a build
import { startHost } from '../host/server.mjs';

const SLOW = Number(process.env.SLOW ?? 0.3);
const FPS = 15;
const VIEW = { width: 1120, height: 700 };
const OUT_WIDTH = 880;
const out = join(REPO_ROOT, '.github', 'media');
const home = mkdtempSync(join(tmpdir(), 'bionic-film-'));
process.env.BIONIC_HOME = home;
process.env.BIONIC_NO_BROWSER = '1';

/** Runs before the app in the page and in its workers: every clock ticks slowly. */
const slowClocks = (k: number) => `(() => {
  const g = globalThis, now = g.performance.now.bind(g.performance), t0 = now(), date = Date.now, d0 = date();
  g.performance.now = () => t0 + (now() - t0) * ${k};
  Date.now = () => Math.round(d0 + (date() - d0) * ${k});
  for (const name of ['setTimeout', 'setInterval']) {
    const real = g[name].bind(g);
    g[name] = (fn, ms = 0, ...a) => real(fn, ms / ${k}, ...a);
  }
})();`;

const inPage = (k: number) => `${slowClocks(k)}
(() => {
  const Real = Worker;
  window.Worker = function (url, options) {
    const src = ${JSON.stringify(slowClocks(k))};
    const shim = 'data:text/javascript,' + encodeURIComponent(src);
    const entry = 'import ' + JSON.stringify(shim) + ';import ' + JSON.stringify(new URL(url, document.baseURI).href) + ';';
    return new Real(URL.createObjectURL(new Blob([entry], { type: 'text/javascript' })), { ...options, type: 'module' });
  };
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.innerHTML = '<svg width="24" height="28" viewBox="0 0 24 28"><path d="M3 2l17 14.5-8 .9 4.6 8.4-3.6 1.8-4.4-8.6L3 24.5z" fill="#0d2023" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>';
    c.style.cssText = 'position:fixed;left:-40px;top:-40px;z-index:99999;pointer-events:none;filter:drop-shadow(0 2px 3px rgba(0,0,0,.25))';
    document.body.append(c);
    addEventListener('mousemove', (e) => { c.style.left = e.clientX - 3 + 'px'; c.style.top = e.clientY - 2 + 'px'; }, true);
  });
})();`;

/** A hand on the mouse and keyboard, in the film's own time. */
class Actor {
  x = 800;
  y = 250;
  constructor(readonly page: Page) {}
  /** Film seconds. */
  wait(s: number) {
    return new Promise((r) => setTimeout(r, (s * 1000) / SLOW));
  }
  async moveTo(x: number, y: number, s = 0.45) {
    const [x0, y0] = [this.x, this.y];
    const start = Date.now();
    for (;;) {
      const u = Math.min(1, (Date.now() - start) / ((s * 1000) / SLOW));
      const e = u * u * (3 - 2 * u);
      await this.page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e);
      if (u === 1) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    this.x = x;
    this.y = y;
  }
  async over(what: Locator, s?: number, dx = 0.5) {
    await what.scrollIntoViewIfNeeded();
    const b = (await what.boundingBox())!;
    await this.moveTo(b.x + b.width * dx, b.y + b.height / 2, s);
  }
  async click(selector: string, s?: number) {
    const what = this.page.locator(selector).first();
    await what.waitFor();
    await this.over(what, s);
    await this.wait(0.12);
    await this.page.mouse.down();
    await this.page.mouse.up();
  }
  async type(text: string, perLetter = 0.055) {
    for (const ch of text) {
      await this.page.keyboard.type(ch);
      await this.wait(perLetter);
    }
  }
  /** Drags a slider to a value, letting the part follow. */
  async slide(selector: string, to: number, s = 1.1) {
    const el = this.page.locator(selector).first();
    await el.scrollIntoViewIfNeeded();
    const { from, min, max } = await el.evaluate((n: HTMLInputElement) => ({ from: +n.value, min: +n.min, max: +n.max }));
    const b = (await el.boundingBox())!;
    const px = (v: number) => b.x + 8 + ((v - min) / (max - min)) * (b.width - 16);
    await this.moveTo(px(from), b.y + b.height / 2, 0.4);
    await this.page.mouse.down();
    await this.moveTo(px(to), b.y + b.height / 2, s);
    await this.page.mouse.up();
  }
  /** Where to grab something in the 3D view: tried out without moving the filmed mouse. */
  async handle(): Promise<{ x: number; y: number }> {
    const at = await this.page.evaluate(() => {
      const canvas = document.querySelector('.viewport canvas')!;
      const b = canvas.getBoundingClientRect();
      const hits: { x: number; y: number }[] = [];
      // The last one is an empty corner, so nothing stays lit up.
      const tries: [number, number][] = [];
      for (let y = b.top + b.height * 0.3; y < b.bottom - 20; y += 9) for (let x = b.left + 20; x < b.right - 20; x += 9) tries.push([x, y]);
      tries.push([b.left + 4, b.top + 4]);
      for (const [x, y] of tries) {
        canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, pointerId: 1, pointerType: 'mouse' }));
        if (document.body.style.cursor === 'grab') hits.push({ x, y });
      }
      return hits[Math.floor(hits.length / 2)] ?? null;
    });
    if (!at) throw new Error('nothing in the view can be dragged');
    return at;
  }
  async idle() {
    await this.page.waitForFunction(() => !document.querySelector('.chat-input')?.textContent?.includes('Stop'), null, { timeout: 120_000 });
  }
}

interface Film {
  name: string;
  /** Window size, and the part of it to show. */
  view?: { width: number; height: number };
  clip?: { x: number; y: number; width: number; height: number };
  /** The camera moves for most of it, which would make a very large file: smaller, fewer pictures and colours. */
  moving?: boolean;
  /** Extra setup that is not filmed. */
  before?(a: Actor): Promise<void>;
  play(a: Actor, port: number): Promise<void>;
}

const FILMS: Film[] = [
  {
    name: 'describe',
    async play(a) {
      await a.click('.start-line input', 0.5);
      await a.type('a small robot dog');
      await a.wait(0.25);
      await a.page.keyboard.press('Enter');
      await a.page.waitForSelector('.checks');
      await a.moveTo(700, 130, 0.5);
      await a.wait(3.2);
      await a.click('.chat-input input', 0.5);
      await a.type('make the legs longer', 0.045);
      await a.page.keyboard.press('Enter');
      await a.wait(0.3);
      await a.moveTo(700, 130, 0.4);
      await a.idle();
      await a.wait(3.4);
    },
  },
  {
    name: 'out-of-stock',
    async before(a) {
      await a.page.click('.start-robot:has-text("Walker")');
      await a.page.waitForSelector('.checks:has-text("Every check")', { timeout: 120_000 });
    },
    async play(a) {
      await a.wait(0.9);
      await a.click('.part-row:has-text("Feetech STS3215")', 0.6);
      await a.wait(1);
      await a.click("text=I can't get this", 0.5);
      await a.page.waitForSelector('.swap li button');
      await a.wait(1.1);
      await a.click('.swap li button', 0.5);
      await a.page.waitForFunction(() => !document.querySelector('.left-col')?.textContent?.includes('Feetech'));
      await a.wait(1.2);
      await a.click('.part-row:has-text("Upper leg")', 0.5);
      await a.wait(1.5);
      await a.click('.studio-title .link-btn', 0.5);
      await a.wait(2.4);
    },
  },
  {
    name: 'environment',
    view: { width: 1200, height: 720 },
    clip: { x: 0, y: 56, width: 910, height: 664 },
    moving: true,
    async before(a) {
      await a.page.click('.start-robot:has-text("Rover")');
      await a.page.waitForSelector('.checks:has-text("Every check")', { timeout: 120_000 });
      await a.page.click('.arrange-open');
      await a.moveTo(620, 640, 0.1);
      await a.wait(0.8);
    },
    async play(a) {
      await a.wait(0.4);
      await a.click('[data-shape=box]', 0.6);
      await a.page.waitForSelector('.arrange-thing');
      // The rover drives up to the box and stops, and so does the camera that follows it.
      await a.wait(2.3);
      const box = await a.handle();
      await a.moveTo(box.x, box.y, 0.4);
      await a.page.mouse.down();
      await a.moveTo(box.x + 70, box.y - 75, 0.7);
      await a.page.mouse.up();
      await a.wait(1.5);
      await a.click('.arrange-thing >> text=Done', 0.5);
      await a.click('.arrange >> text="Obstacle course"', 0.4);
      await a.moveTo(620, 690, 0.5);
      await a.wait(3);
      await a.click('#arrange-ask', 0.5);
      await a.type('a maze', 0.05);
      await a.page.keyboard.press('Enter');
      await a.moveTo(620, 690, 0.4);
      await a.idle();
      await a.wait(2.2);
    },
  },
  {
    name: 'design-a-part',
    view: { width: 1440, height: 640 },
    clip: { x: 376, y: 62, width: 734, height: 578 },
    async before(a) {
      await a.page.click('text=Design a single part');
      await a.page.waitForSelector('.studio .slider');
      await a.page.waitForSelector('.studio .facts');
      await a.wait(1);
    },
    async play(a) {
      await a.wait(0.6);
      const slider = (n: number) => `.studio .slider >> nth=${n} >> input[type=range]`;
      await a.slide(slider(0), await a.page.locator(slider(0)).evaluate((n: HTMLInputElement) => +n.min + 0.72 * (+n.max - +n.min)), 1.2);
      await a.wait(0.4);
      await a.slide(slider(1), await a.page.locator(slider(1)).evaluate((n: HTMLInputElement) => +n.min + 0.6 * (+n.max - +n.min)), 1);
      await a.wait(0.6);
      await a.click('text=On the printer', 0.5);
      await a.wait(1.6);
      await a.click('text=Save 3MF', 0.5);
      await a.wait(1.2);
    },
  },
  {
    name: 'ask-in-claude',
    async play(a, port) {
      const client = new Client({ name: 'Claude', version: '1' });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(REPO_ROOT, 'bin', 'bionic.mjs'), 'mcp', '--port', String(port)],
          env: { ...process.env, BIONIC_HOME: home, BIONIC_NO_BROWSER: '1' } as Record<string, string>,
          stderr: 'ignore',
        }),
      );
      const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 170_000 });
      await a.wait(0.7);
      await call('open_bionic');
      await call('create_robot', { family: 'arm', params: { reach: 420 } });
      await call('check_robot', { seconds: 8 });
      await a.wait(2.6);
      await call('set_sourcing', { slot: 'actuator:pan', status: 'unavailable' });
      await a.wait(1.2);
      await call('choose_part', { slot: 'actuator:pan', part_id: 'dynamixel-xm430-w210', all_matching: true });
      await call('check_robot', { seconds: 8 });
      await a.wait(4);
      await client.close();
    },
  },
  {
    name: 'code',
    async before(a) {
      await a.page.click('.start-robot:has-text("Desk arm")');
      await a.page.waitForSelector('.checks:has-text("Every check")', { timeout: 120_000 });
      await a.moveTo(700, 130, 0.1);
      await a.wait(0.5);
    },
    async play(a) {
      await a.wait(1.4);
      await a.click('text=Code', 0.6);
      await a.wait(1.4);
      const line = a.page.locator('.cm-line:has-text("var SPEED = 1")').first();
      await line.waitFor();
      const end = await line.evaluate((n) => {
        const r = document.createRange();
        const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
        let seen = 0;
        for (let t = w.nextNode(); t; t = w.nextNode()) {
          const at = 'var SPEED = 1'.length - seen;
          if (t.textContent!.length >= at) {
            r.setStart(t, at);
            break;
          }
          seen += t.textContent!.length;
        }
        const b = r.getBoundingClientRect();
        return { x: b.x, y: b.y + b.height / 2 };
      });
      await a.moveTo(end.x, end.y, 0.6);
      await a.page.mouse.down();
      await a.page.mouse.up();
      await a.wait(0.3);
      await a.page.keyboard.press('Backspace');
      await a.wait(0.25);
      await a.type('2');
      await a.wait(0.4);
      await a.click('.controls >> text=Restart', 0.6);
      await a.wait(1.2);
      await a.click('text=Build', 0.6);
      await a.moveTo(800, 250, 0.4);
      await a.wait(3);
    },
  },
];

async function film(browser: Browser, f: Film): Promise<void> {
  const host = await startHost({ port: 0, version: 'film' });
  const context = await browser.newContext({ viewport: f.view ?? VIEW });
  await context.addInitScript(inPage(SLOW));
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`  page error: ${e.message}`));
  const cdp = await context.newCDPSession(page);
  // Some versions of Chrome take the height of a window frame off the size asked for.
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...(f.view ?? VIEW), deviceScaleFactor: 1, mobile: false });
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: SLOW });
  await page.goto(host.url);
  await page.waitForSelector('.start h1');
  const actor = new Actor(page);
  await page.mouse.move(actor.x, actor.y);
  await f.before?.(actor);

  const frames = mkdtempSync(join(tmpdir(), `film-${f.name}-`));
  const taken: { file: string; at: number }[] = [];
  let rolling = true;
  const start = Date.now();
  const camera = (async () => {
    while (rolling) {
      const at = Date.now() - start;
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, ...(f.clip ? { clip: { ...f.clip, scale: 1 } } : {}) });
      const file = join(frames, `s${String(taken.length).padStart(5, '0')}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      taken.push({ file, at });
    }
  })();
  try {
    await f.play(actor, host.port as number);
  } finally {
    rolling = false;
    await camera;
  }
  await context.close();
  await host.close();

  // Even out the timing, then encode.
  const seconds = (ms: number) => (ms / 1000) * SLOW;
  const list = taken.map((t, i) => `file '${t.file}'\nduration ${seconds((taken[i + 1]?.at ?? t.at + 1200 / SLOW) - t.at).toFixed(4)}`).join('\n');
  writeFileSync(join(frames, 'list.txt'), `${list}\nfile '${taken.at(-1)!.file}'\n`);
  mkdirSync(out, { recursive: true });
  const gif = join(out, `${f.name}.gif`);
  const input = ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(frames, 'list.txt')];
  const [width, fps] = f.moving ? [680, 10] : [OUT_WIDTH, FPS];
  const shape = `fps=${fps},scale=${width}:-2:flags=lanczos`;
  const gifski = process.env.GIFSKI ?? 'gifski';
  if (spawnSync(gifski, ['--version']).status === 0) {
    execFileSync('ffmpeg', [...input, '-vf', shape, join(frames, 'e%05d.png')]);
    const even = readdirSync(frames).filter((n) => n.startsWith('e')).sort().map((n) => join(frames, n));
    // Without --width, gifski halves large pictures.
    execFileSync(gifski, ['--width', String(width), '--fps', String(fps), '--quality', process.env.QUALITY ?? '80', '-o', gif, ...even], { stdio: 'ignore' });
  } else {
    const [soften, colors, dither] = f.moving ? ['hqdn3d=3:3:6:6,', 64, 'none'] : ['', 256, 'bayer:bayer_scale=4'];
    execFileSync('ffmpeg', [...input, '-vf', `${soften}${shape},split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=${dither}:diff_mode=rectangle`, gif]);
  }
  const length = seconds(taken.at(-1)!.at);
  console.log(`${f.name}.gif  ${length.toFixed(1)} s, ${(taken.length / length).toFixed(0)} pictures a second, ${(statSync(gif).size / 1e6).toFixed(2)} MB`);
  rmSync(frames, { recursive: true, force: true });
}

const wanted = process.argv.slice(2);
const browser = await launchBrowser();
for (const f of FILMS) if (wanted.length === 0 || wanted.includes(f.name)) await film(browser, f);
await browser.close();
rmSync(home, { recursive: true, force: true });
process.exit(0);
