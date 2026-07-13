/**
 * Menagerie import: loading SO-ARM100 from the toolbar writes files + binary
 * meshes into OPFS, the engine compiles MJCF through the MuJoCo VFS, the
 * component tree shows the vendored robot with its part assignments, and a
 * replay with embedded mesh assets still verifies in Node.
 */
import type { Browser } from 'playwright-core';
import { expect, getState, newAppPage, storeAction, untilState } from '../lib';
import { exportReplay, verifyInNode } from './replay';

export const name = 'menagerie: SO-ARM100 loads, renders meshes, replays';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl);
  try {
    const { page } = app;

    await page.selectOption('.robot-select', 'trs_so_arm100');
    await untilState(
      page,
      (s) => s.actuatorNames.includes('Rotation') && s.simStatus === 'running',
      'SO-ARM100 compiled and running',
      120_000,
    );
    await untilState(page, (s) => s.tick >= 120, 'arm sim past tick 120', 60_000);

    const state = await getState(page);
    expect(state.actuatorNames.length === 6, `six actuators (got ${state.actuatorNames.join(', ')})`);
    expect(state.meshGeomCount > 0, 'scene contains mesh geometry');
    expect(
      state.checkpointLabels.some((l) => l.startsWith('load SO-ARM100')),
      'robot load recorded as an undoable checkpoint',
    );

    // The component tree renders the new model with its part badges.
    const tree = await page.textContent('.left-col');
    expect(tree && tree.includes('Rotation'), 'component tree shows the arm joints/actuators');
    expect(tree && tree.includes('Feetech STS3215'), 'part badges show the STS3215 assignment');

    // Replay with embedded binary assets round-trips through the Node verifier.
    await storeAction(page, 's.pause()');
    await untilState(page, (s) => s.simStatus === 'paused', 'sim paused');
    const artifact = await exportReplay(page);
    expect(artifact.assets && Object.keys(artifact.assets).length > 0, 'mesh assets embedded in the artifact');
    verifyInNode(artifact, 'so-arm100');
  } finally {
    await app.close();
  }
}
