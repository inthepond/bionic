/**
 * The streaming agent loop against a scripted SSE mock: text deltas render
 * into chat bubbles, tool_use blocks drive the real executor (worker RPC,
 * OPFS writes), and all results return in one user message.
 *
 * The run_sim turn doubles as the cross-environment determinism check: the
 * tool result the browser sends back must contain the same state hash the
 * Node harness records in harness/golden.json (500 ticks = 10 s at 50 Hz).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { REPO_ROOT, expect, getState, mockAnthropic, newAppPage, sendChat, untilState } from '../lib';

export const name = 'agent: streaming SSE turn, tool loop, golden state hash';

const MARKER_SCRIPT = `// e2e: hold still
function control(t, obs) {
  return { shoulder_pan: 0, shoulder_lift: 0, elbow: 0 };
}
`;

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const golden = JSON.parse(readFileSync(join(REPO_ROOT, 'harness', 'golden.json'), 'utf8')) as {
    ticks: number;
    checksum: string;
  };

  const app = await newAppPage(browser, baseUrl, { apiKey: true });
  try {
    const { page } = app;
    const mock = await mockAnthropic(page, [
      {
        blocks: [
          { type: 'text', text: 'Running the baseline simulation first.' },
          { type: 'tool_use', id: 'toolu_e2e_1', name: 'run_sim', input: { seconds: 10 } },
        ],
        stopReason: 'tool_use',
      },
      {
        blocks: [
          { type: 'tool_use', id: 'toolu_e2e_2', name: 'edit_file', input: { path: 'main.control.js', content: MARKER_SCRIPT } },
        ],
        stopReason: 'tool_use',
      },
      { blocks: [{ type: 'text', text: 'All done.' }], stopReason: 'end_turn' },
    ]);

    await sendChat(page, 'run a baseline, then freeze the arm');
    await untilState(page, (s) => !s.agentBusy && s.chatTexts.includes('All done.'), 'agent turn completes', 120_000);

    const state = await getState(page);
    expect(state.chatTexts.includes('Running the baseline simulation first.'), 'streamed text rendered as a bubble');
    expect(state.toolStatuses.length === 2 && state.toolStatuses.every((s) => s === 'ok'), 'both tool chips ended ok');
    expect(state.files['main.control.js'] === MARKER_SCRIPT, 'edit_file committed through OPFS');
    expect(state.checkpointLabels.length === 1, 'one checkpoint per user turn');

    // Request 2 carries the run_sim tool_result: the browser's 500-tick hash.
    expect(mock.requests.length === 3, `exactly 3 API calls (got ${mock.requests.length})`);
    expect(mock.overruns() === 0, 'mock script not overrun');
    const toolResults = mock.requests[1].lastMessageContent as {
      type: string;
      tool_use_id: string;
      content: string;
    }[];
    expect(Array.isArray(toolResults) && toolResults[0]?.type === 'tool_result', 'follow-up starts with tool_result');
    const runSim = JSON.parse(toolResults[0].content) as { completed: boolean; ticksRun: number; checksum: string };
    expect(runSim.completed, 'run_sim completed');
    expect(runSim.ticksRun === golden.ticks, `run_sim ran ${golden.ticks} ticks (got ${runSim.ticksRun})`);
    expect(
      runSim.checksum === golden.checksum,
      `browser state hash ${runSim.checksum} matches Node golden ${golden.checksum}`,
    );
  } finally {
    await app.close();
  }
}
