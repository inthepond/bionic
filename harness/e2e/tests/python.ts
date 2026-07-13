/**
 * The Pyodide script tier in a real browser: switching project.json to
 * main.control.py runs Python in the lockstep worker, and — because the
 * template trajectories match — its hash trail must be bit-identical to the
 * JS tier's at the same ticks (the Phase 8 claim, checked in-browser).
 */
import type { Browser } from 'playwright-core';
import { expect, getState, newAppPage, storeAction, untilState } from '../lib';
import { exportReplay } from './replay';

export const name = 'python: Pyodide tier reproduces the JS hash trail';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl);
  try {
    const { page } = app;

    // Baseline: JS tier hash at tick 100, from a from-zero deterministic rerun.
    await untilState(page, (s) => s.tick >= 120, 'js sim past tick 120');
    await storeAction(page, 's.pause()');
    await untilState(page, (s) => s.simStatus === 'paused', 'sim paused');
    const jsArtifact = await exportReplay(page);
    const jsAt100 = jsArtifact.run.checkpoints.find((c) => c.tick === 100)?.checksum;
    expect(jsAt100, 'js hash trail includes tick 100');

    // Switch the project to the Python tier and run.
    const files = (await getState(page)).files;
    const config = JSON.parse(files['project.json']) as Record<string, unknown>;
    config.script = 'main.control.py';
    const nextJson = JSON.stringify(config, null, 2) + '\n';
    await page.evaluate((content) => {
      const store = (window as unknown as { __bionicStore?: { getState(): { updateFile(p: string, c: string): void } } })
        .__bionicStore;
      store!.getState().updateFile('project.json', content);
    }, nextJson);
    await storeAction(page, 's.run()');

    // First Python run downloads and boots the Pyodide runtime — be patient.
    await untilState(page, (s) => s.simStatus === 'running', 'python sim running', 240_000);
    await untilState(page, (s) => s.tick >= 120, 'python sim past tick 120', 120_000);
    await storeAction(page, 's.pause()');
    await untilState(page, (s) => s.simStatus === 'paused', 'python sim paused');

    const pyArtifact = await exportReplay(page);
    expect(pyArtifact.files['main.control.py'] !== undefined, 'python script embedded in the artifact');
    const pyAt100 = pyArtifact.run.checkpoints.find((c) => c.tick === 100)?.checksum;
    expect(pyAt100, 'python hash trail includes tick 100');
    expect(
      pyAt100 === jsAt100,
      `python tick-100 hash ${pyAt100} equals js tick-100 hash ${jsAt100}`,
    );
  } finally {
    await app.close();
  }
}
