/**
 * Draws every logo file from one set of shapes, so they can't drift apart.
 *
 * The b is a robot part: a printed link with a screw hole at the top and a
 * motor joint for an eye. It is a real one, too. brand/keyring.js is the same
 * outline as a Bionic part script, and brand/keyring.3mf prints.
 *
 *   npm run build && npm run brand
 *
 * The build is needed for the robot on brand/social.png, which is the real one.
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildPart } from '../../src/core/design/build';
import { to3mf } from '../../src/core/design/meshFiles';
// @ts-expect-error plain JavaScript, so it runs without a build
import { startHost } from '../../host/server.mjs';
import { logoMark, logoWord, MARK_BOX, WORD_BOX } from '../../src/ui/logoShapes';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = (...p: string[]) => join(root, ...p);
const INK = '#0d2023';
const BONE = '#f4f1ea';
const JADE = '#0f8a68';
const GLOW = '#8cf2d2';

const svg = (box: string, body: string, size = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"${size} role="img" aria-label="bionic">${body}</svg>\n`;
const icon = (size: number) =>
  svg('0 0 128 128', `<rect width="128" height="128" rx="28" fill="${INK}"/><g transform="translate(11.5 10.4) scale(.85)">${logoMark(BONE, GLOW)}</g>`, ` width="${size}" height="${size}"`);

writeFileSync(at('brand', 'logo.svg'), svg(WORD_BOX, logoWord(INK, JADE)));
writeFileSync(at('brand', 'logo-dark.svg'), svg(WORD_BOX, logoWord(BONE, GLOW)));
writeFileSync(at('brand', 'mark.svg'), svg(MARK_BOX, logoMark(INK, JADE)));
writeFileSync(at('brand', 'mark-dark.svg'), svg(MARK_BOX, logoMark(BONE, GLOW)));
writeFileSync(at('brand', 'mark-black.svg'), svg(MARK_BOX, logoMark('#000', '#000')));
writeFileSync(at('brand', 'icon.svg'), icon(128));
// The page's tab icon sits inside index.html, so it works from any folder.
const page_ = readFileSync(at('index.html'), 'utf8');
writeFileSync(at('index.html'), page_.replace(/(<link rel="icon" href=")[^"]*/, `$1data:image/svg+xml,${encodeURIComponent(icon(32).trim()).replace(/%20/g, ' ').replace(/%3D/g, '=').replace(/%2F/g, '/').replace(/%3A/g, ':').replace(/%22/g, "'")}`));

const script = readFileSync(at('brand', 'keyring.js'), 'utf8');
const ring = await buildPart({ version: 1, id: 'keyring', name: 'Bionic keyring', purpose: 'The logo, as a part', material: 'pla', infill: 100, wall: 1.2, params: {} }, script);
writeFileSync(at('brand', 'keyring.3mf'), to3mf(ring.printMesh, 'Bionic keyring'));

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

/** The desk arm with the cube in its grip, straight from the app, on nothing. */
async function robot(w: number, h: number): Promise<string> {
  const host = await startHost({ port: 0, version: 'brand' });
  const app = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await app.goto(host.url);
  await app.click('.start-robot:has-text("Desk arm")');
  await app.waitForSelector('.checks:has-text("Every check")', { timeout: 120_000 });
  await app.click('.controls >> text=Restart');
  await app.waitForFunction(() => {
    const t = parseFloat(document.querySelector('.telemetry .stat')?.textContent ?? '');
    return t >= 3 && t < 4;
  }, null, { timeout: 60_000, polling: 30 });
  await app.click('.controls >> text=Pause');
  await app.addStyleTag({
    content: `html, body, #root, .app, .workspace, .viewport { background: none !important }
      .toolbar, .left-col, .right-col, .tabs, .notice, .aura, .center-col > :not(.viewport), .viewport > :not(:has(canvas)) { display: none !important }
      .workspace { display: block !important; height: ${h}px } .center-col { height: ${h}px }`,
  });
  await app.mouse.move(w / 2, h / 2);
  for (let i = 0; i < 14; i++) {
    await app.mouse.wheel(0, -120);
    await app.waitForTimeout(120);
  }
  await app.waitForTimeout(1200);
  const png = await app.screenshot({ omitBackground: true });
  await app.close();
  await host.close();
  return png.toString('base64');
}
const arm = await robot(900, 900);

const page = await browser.newPage();
const shot = async (path: string, w: number, h: number, html: string, clear = false) => {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<style>body{margin:0}</style>${html}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path, omitBackground: clear });
};
await shot(at('brand', 'icon.png'), 512, 512, icon(512), true);
copyFileSync(at('brand', 'icon.png'), at('host', 'icon.png'));
const font = (f: string) => readFileSync(at('node_modules', '@fontsource-variable', f)).toString('base64');
// GitHub shows this when someone shares the link (Settings > Social preview).
await shot(
  at('brand', 'social.png'), 1280, 640,
  `<style>
    @font-face{font-family:F;src:url(data:font/woff2;base64,${font('fraunces/files/fraunces-latin-opsz-normal.woff2')});font-weight:100 900}
    main{position:relative;width:1280px;height:640px;overflow:hidden;box-sizing:border-box;padding:84px 88px;background:linear-gradient(180deg,${BONE} 34%,#bbd5cc)}
    svg{display:block;height:148px;margin-left:-6px}
    p{margin:56px 0 0;width:640px;font:380 45px/1.16 F;color:${INK};letter-spacing:-.4px}
    img{position:absolute;right:-110px;top:-46px;width:820px}
  </style><main>${svg(WORD_BOX, logoWord(INK, JADE))}<p>Describe a robot. Get a working simulation, a list of parts to buy, and files to print the rest.</p><img src="data:image/png;base64,${arm}"></main>`,
);
await browser.close();
console.log(`wrote brand/ (keyring ${ring.facts.printSize.map((n) => n.toFixed(0)).join(' x ')} mm, ${ring.facts.massG.toFixed(1)} g)`);
