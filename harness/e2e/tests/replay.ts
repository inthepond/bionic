/**
 * Replay round-trip: an artifact exported by the real browser engine must
 * verify bit-for-bit in Node (`harness/replay.ts`) — the cross-environment
 * determinism claim, checked end-to-end.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import type { ReplayArtifact } from '../../../src/core/replay/replay';
import { REPO_ROOT, expect, newAppPage, storeAction, untilState } from '../lib';

export const name = 'replay: browser export verifies bit-for-bit in Node';

export function verifyInNode(artifact: ReplayArtifact, label: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'bionic-e2e-'));
  const file = join(dir, `${label}.replay.json`);
  writeFileSync(file, JSON.stringify(artifact));
  const result = spawnSync(join(REPO_ROOT, 'node_modules', '.bin', 'tsx'), ['harness/replay.ts', file], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 180_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.status === 0 && output.includes('PASS'), `Node replay verifier passed for ${label}:\n${output}`);
}

export async function exportReplay(page: import('playwright-core').Page): Promise<ReplayArtifact> {
  const artifact = (await page.evaluate(async () => {
    const store = (window as unknown as { __bionicStore?: { getState(): { exportReplay(): Promise<unknown> } } })
      .__bionicStore;
    return store!.getState().exportReplay();
  })) as ReplayArtifact | null;
  expect(artifact, 'exportReplay returned an artifact');
  return artifact;
}

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl);
  try {
    const { page } = app;

    await untilState(page, (s) => s.tick >= 120, 'sim past tick 120');
    await storeAction(page, 's.pause()');
    await untilState(page, (s) => s.simStatus === 'paused', 'sim paused');

    const artifact = await exportReplay(page);
    expect(artifact.format === 'bionic-replay' && artifact.version === 1, 'artifact format/version');
    expect(artifact.run.ticks >= 120, 'artifact covers the run so far');
    expect(
      artifact.run.checkpoints.some((c) => c.tick === 100),
      'hash trail includes tick 100',
    );
    expect(artifact.files['robot.xml'] !== undefined && artifact.files['project.json'] !== undefined, 'run files embedded');

    verifyInNode(artifact, 'template-arm');
  } finally {
    await app.close();
  }
}
