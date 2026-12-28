/**
 * Files out and back in: a project saved from one browser opens in another
 * and runs to the same state; a replay re-verifies itself; every robot
 * family and the phone layout load without errors.
 */
import { readFileSync } from 'node:fs';
import type { Browser } from 'playwright-core';
import { expect, getState, newAppPage, storeAction, until, untilState } from '../lib';

export const name = 'share: project and replay round trip, every family, phone';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl, { fresh: true });
  let project = '';
  let pack = '';
  let replay = '';
  try {
    const { page } = app;
    await page.click('.start-robot:has-text("Desk companion")');
    await untilState(page, (s) => s.actuatorNames.join() === 'turn,nod' && s.simStatus === 'running', 'companion runs', 90_000);
    await untilState(page, (s) => s.tick > 60, 'it moves');
    const save = async (action: string) => {
      const [d] = await Promise.all([page.waitForEvent('download'), storeAction(page, `void s.${action}()`)]);
      return (await d.path())!;
    };
    project = await save('exportProject');
    pack = await save('exportPack');
    replay = await save('exportReplay');
    expect(readFileSync(pack).includes('shopping.csv') && readFileSync(pack).includes('print/head.3mf'), 'the build pack has a shopping list and print files');
  } finally {
    // the downloads live as long as the context, so read them first
  }

  const files = { project: readFileSync(project), pack: readFileSync(pack), replay: readFileSync(replay) };
  await app.close();

  for (const [kind, buffer] of Object.entries(files)) {
    const other = await newAppPage(browser, baseUrl, { fresh: true });
    try {
      const { page } = other;
      await page.setInputFiles('.start input[type=file]', { name: kind === 'replay' ? 'x.replay.json' : 'x.zip', mimeType: 'application/octet-stream', buffer });
      await untilState(page, (s) => s.actuatorNames.join() === 'turn,nod', `${kind} opens in a fresh browser`, 60_000);
      if (kind === 'replay') await until(page, async () => ((await page.textContent('.notice')) ?? '').includes('Replay verified'), 'the replay verifies itself', 60_000);
      else expect((await getState(page)).files['design.head.js'], `${kind} keeps the part scripts`);
    } finally {
      await other.close();
    }
  }

  const phone = await newAppPage(browser, baseUrl, { fresh: true, phone: true });
  try {
    const { page } = phone;
    for (const family of ['Walker', 'Rover', 'Desk arm']) {
      if (family !== 'Walker') await storeAction(page, 's.setStarted(false)');
      await page.click(`.start-robot:has-text("${family}")`);
      await until(page, async () => (await storeAction(page, 's.started && s.working === null && s.simStatus === "running"')) === true, `${family} runs`, 90_000);
      await until(page, async () => ((await page.textContent('.checks')) ?? '').length > 0, 'checks appear');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(!wide, `${family}: nothing wider than the phone`);
    }
    await page.click('.tabs >> text=Parts');
    await page.click('.part-row >> nth=0');
    await page.waitForSelector('.studio');
    await page.click('.tabs >> text=Ask');
    expect(await page.isVisible('.chat-input input'), 'the chat is one tap away');
  } finally {
    await phone.close();
  }
}
