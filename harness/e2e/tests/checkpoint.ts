/**
 * Checkpoint restore: a turn's file edits roll back, and the sim moment
 * reproduces — restore rebuilds from the restored files, fast-forwards to the
 * checkpoint tick, and the state hash must verify (Phase 4).
 */
import type { Browser } from 'playwright-core';
import { expect, getState, mockAnthropic, newAppPage, sendChat, untilState } from '../lib';

export const name = 'checkpoint: restore reverts files and reproduces the sim state';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl, { apiKey: true });
  try {
    const { page } = app;

    // Let the sim reach a nonzero tick so the checkpoint captures a real moment.
    await untilState(page, (s) => s.tick > 30, 'sim past tick 30');
    const before = await getState(page);
    const original = before.files['main.control.js'];

    await mockAnthropic(page, [
      {
        blocks: [
          {
            type: 'tool_use',
            id: 'toolu_cp_1',
            name: 'edit_file',
            input: { path: 'main.control.js', old_string: '0.6 * Math.sin', new_string: '1.2 * Math.sin' },
          },
        ],
        stopReason: 'tool_use',
      },
      { blocks: [{ type: 'text', text: 'Doubled the pan amplitude.' }], stopReason: 'end_turn' },
    ]);

    await sendChat(page, 'double the pan amplitude');
    await untilState(page, (s) => !s.agentBusy && s.chatTexts.includes('Doubled the pan amplitude.'), 'turn completes', 120_000);

    let state = await getState(page);
    expect(state.files['main.control.js'].includes('1.2 * Math.sin'), 'edit applied');
    expect(state.checkpointLabels.length === 1, 'checkpoint recorded for the turn');

    // Restore from the checkpoint list UI.
    await page.click('.chat-checkpoints summary');
    await page.click('.checkpoint-list li:last-child button');

    await untilState(
      page,
      (s) => s.chatTexts.some((t) => t.startsWith('restored checkpoint')),
      'restore announced in chat',
    );
    await untilState(
      page,
      (s) => s.chatTexts.some((t) => t.includes('checksum verified')),
      'restored sim state reproduces the recorded hash',
      60_000,
    );

    state = await getState(page);
    expect(state.files['main.control.js'] === original, 'file contents reverted to the checkpoint');
    expect(state.checkpointLabels.length === 0, 'consumed checkpoint removed from the list');
  } finally {
    await app.close();
  }
}
