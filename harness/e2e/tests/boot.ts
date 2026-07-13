/**
 * Boot: OPFS seeds the template, the lockstep sim auto-runs, the toolbar
 * shows live telemetry, and edits persist across a reload (OPFS is real
 * storage, not page state).
 */
import type { Browser } from 'playwright-core';
import { expect, getState, newAppPage, untilState } from '../lib';

export const name = 'boot: template seed, lockstep run, OPFS persistence';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl);
  try {
    const { page } = app;

    const state = await getState(page);
    for (const path of ['robot.xml', 'main.control.js', 'main.control.py', 'project.json', 'robot.manifest.json']) {
      expect(state.files[path], `template file ${path} seeded in OPFS`);
    }

    // The lockstep loop advances and publishes state hashes.
    await untilState(page, (s) => s.tick > 20 && s.checksum.length === 16, 'sim ticking with checksums');
    const toolbar = await page.textContent('.telemetry');
    expect(toolbar && /state/.test(toolbar), 'toolbar shows the state hash');

    // OPFS persistence: write a file, reload, expect it back (and no reseed).
    const marker = `e2e marker ${Date.now()}`;
    await page.evaluate((m) => {
      const store = (window as unknown as { __bionicStore?: { getState(): { updateFile(p: string, c: string): void } } })
        .__bionicStore;
      store?.getState().updateFile('notes.txt', m);
    }, marker);
    await page.waitForTimeout(700); // updateFile debounces the OPFS write by 400ms

    await page.reload();
    await page.waitForSelector('.toolbar', { timeout: 60_000 });
    await untilState(page, (s) => s.simStatus === 'running', 'sim running after reload');
    const after = await getState(page);
    expect(after.files['notes.txt'] === marker, 'edited file persisted across reload');
    expect(after.files['robot.xml'] === state.files['robot.xml'], 'template not reseeded on reload');
  } finally {
    await app.close();
  }
}
