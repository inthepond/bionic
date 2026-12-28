/**
 * Bionic as a page on claude.ai, answered on the visitor's own Claude plan.
 * A stand-in plays the viewer twice: one that lends Claude this page's tools,
 * and one that can only ask Claude for text (as some phone viewers do).
 */
import type { Browser } from 'playwright-core';
import { expect, getState, newAppPage, sendChat, untilState } from '../lib';

export const name = 'claude.ai page: the visitor\'s own plan, with and without tool support';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  for (const withTools of [true, false]) {
    const app = await newAppPage(browser, baseUrl);
    try {
      const { page } = app;
      // tsx names inner functions through this helper, which the page doesn't have.
      await page.addInitScript('globalThis.__name = (f) => f');
      await page.addInitScript((tools) => {
        type Tool = { name: string; description: string; execute(i: object): Promise<unknown> };
        const w = window as unknown as { claude: object; __asked: { chars: number; over: string[] }[]; __deny?: boolean };
        w.__asked = [];
        let round = 0;
        const note = (input: { content: string }[], list: Tool[] = []) =>
          w.__asked.push({ chars: input.reduce((n, m) => n + m.content.length, 0), over: list.filter((t) => new Blob([t.description]).size > 1024).map((t) => t.name) });
        const sample = Object.assign(
          async (input: { content: string }[], o: { tools: Tool[]; onText(u: { text: string }): void }) => {
            note(input, o.tools);
            if (w.__deny) throw { code: 'not_granted', message: '' };
            const use = (n: string, i: object) => o.tools.find((t) => t.name === n)!.execute(i);
            o.onText({ text: 'On it.' });
            await use('create_robot', { family: 'head', params: {} });
            await use('create_robot', { family: 'dragon' }).catch(() => {});
            const text = 'On it.\n\nYour desk companion is ready.';
            o.onText({ text });
            return { text, truncated: false };
          },
          {
            json: async (input: { content: string }[]) => {
              note(input);
              return [
                { say: 'On it.', calls: [{ tool: 'create_robot', input: { family: 'head' } }, { tool: 'create_robot', input: { family: 'dragon' } }] },
                { say: input.at(-1)!.content.includes('unknown robot family') ? 'Your desk companion is ready.' : 'I was not told what failed.', calls: [] },
              ][round++];
            },
            limits: async () => ({ maxPromptBytes: 262144, ...(tools ? { tools: { maxCount: 32 } } : {}) }),
          },
        );
        w.claude = { use: async (n: string) => (n === 'sample' ? sample : null) };
      }, withTools);
      await page.reload();
      await page.waitForSelector('.chat-mode:has-text("your Claude plan")');
      await sendChat(page, 'something that keeps me company');
      await untilState(page, (s) => !s.agentBusy && s.chatTexts.at(-1) === 'Your desk companion is ready.', `an answer (${withTools ? 'with' : 'without'} tools)`, 60_000);
      // Claude never ran it here; the page must still bring the new robot to life.
      await untilState(page, (x) => x.actuatorNames.join() === 'turn,nod' && x.simStatus === 'running', 'the new robot is built and moving', 30_000);
      const s = await getState(page);
      expect(s.toolStatuses.join() === 'ok,error', 'each step is shown, failures too');
      const asked = await page.evaluate(() => (window as unknown as { __asked: { chars: number; over: string[] }[] }).__asked);
      expect(asked.every((a) => a.chars < 250_000 && a.over.length === 0), `requests fit the viewer's limits (${JSON.stringify(asked)})`);

      if (withTools) {
        await page.evaluate(() => {
          (window as unknown as { __deny: boolean }).__deny = true;
        });
        await sendChat(page, 'make the head bigger');
        await untilState(page, (x) => !x.agentBusy && x.chatTexts.at(-1)!.includes('Head width is now'), 'after a no, the guide answers instead', 60_000);
      }
    } finally {
      await app.close();
    }
  }
}
