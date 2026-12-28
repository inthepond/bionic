/**
 * Shared E2E infrastructure: a Vite dev server, headless installed Chrome via
 * playwright-core (CLAUDE.md rule: no one-shot headless flags — they capture
 * before React effects), and a scripted mock of the Anthropic Messages API
 * fulfilled through page.route as SSE, so agent turns cost zero tokens while
 * exercising the real executor, worker RPC, and OPFS.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import type { useAppStore } from '../../src/store';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The dev-only handle main.tsx exposes for this suite. */
type BionicWindow = Window & { __bionicStore?: typeof useAppStore };

export interface AppServer {
  url: string;
  close(): Promise<void>;
}

export async function startAppServer(): Promise<AppServer> {
  const server: ViteDevServer = await createServer({
    root: REPO_ROOT,
    logLevel: process.env.E2E_DEBUG ? 'info' : 'warn',
    server: { port: 5199, strictPort: false },
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('vite dev server reported no local URL');
  return {
    url,
    close: () => server.close(),
  };
}

export function launchBrowser(): Promise<Browser> {
  // playwright-core bundles no browser; drive the installed Chrome. Software
  // rendering keeps the suite working on machines without a GPU (CI).
  return chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
}

export interface AppPage {
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
}

/**
 * Fresh context per test: isolated OPFS and localStorage. Waits for boot and
 * for the sim to be running (boot() auto-runs the template project).
 */
export async function newAppPage(
  browser: Browser,
  baseUrl: string,
  opts: { apiKey?: boolean; fresh?: boolean; phone?: boolean } = {},
): Promise<AppPage> {
  const context = await browser.newContext(
    opts.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } },
  );
  // Most tests start inside the workspace; `fresh` keeps the first-visit screen.
  if (!opts.fresh) await context.addInitScript(() => localStorage.setItem('bionic.started', 'yes'));
  if (opts.apiKey) {
    await context.addInitScript(() => {
      localStorage.setItem('bionic.apiKey', 'sk-ant-e2e-test-key');
    });
  }
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log(`    [pageerror] ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log(`    [console.error] ${msg.text()}`);
  });
  if (process.env.E2E_DEBUG) {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) console.log(`    [nav] ${frame.url()}`);
    });
  }
  await page.goto(baseUrl);
  // Boot gate: the toolbar renders only after OPFS boot completes.
  await page.waitForSelector('.toolbar', { timeout: 90_000 });
  await untilState(page, (s) => s.simStatus === 'running', 'sim running after boot', 90_000);
  return { context, page, close: () => context.close() };
}

/** Serializable projection of store state for assertions. */
export interface StateSnapshot {
  booted: boolean;
  simStatus: string;
  simError: string | null;
  tick: number;
  time: number;
  checksum: string;
  files: Record<string, string>;
  chatTexts: string[];
  chatKinds: string[];
  toolStatuses: string[];
  checkpointLabels: string[];
  agentBusy: boolean;
  actuatorNames: string[];
  meshGeomCount: number;
  logs: string[];
}

export function getState(page: Page): Promise<StateSnapshot> {
  return page.evaluate(() => {
    const store = (window as unknown as BionicWindow).__bionicStore;
    if (!store) throw new Error('__bionicStore is not exposed — is this a dev build?');
    const s = store.getState();
    return {
      booted: s.booted,
      simStatus: s.simStatus,
      simError: s.simError,
      tick: s.tick,
      time: s.time,
      checksum: s.checksum,
      files: s.files,
      chatTexts: s.chat.map((c) => ('text' in c ? c.text : `${c.tool}:${c.summary}`)),
      chatKinds: s.chat.map((c) => c.kind),
      toolStatuses: s.chat.flatMap((c) => (c.kind === 'tool' ? [c.status] : [])),
      checkpointLabels: s.checkpoints.map((c) => c.label),
      agentBusy: s.agentBusy,
      actuatorNames: s.info?.actuators.map((a) => a.name) ?? [],
      meshGeomCount: s.scene?.filter((g) => g.type === 7).length ?? 0,
      logs: s.logs.map((l) => `${l.level}: ${l.text}`),
    };
  });
}

export function storeAction(page: Page, body: string): Promise<unknown> {
  // Runs `fn(store.getState())` in the page; body must be a self-contained expression.
  return page.evaluate((expr) => {
    const store = (window as unknown as BionicWindow).__bionicStore;
    if (!store) throw new Error('__bionicStore is not exposed');
    // eslint-disable-next-line no-new-func
    return (new Function('s', `return (${expr});`) as (s: unknown) => unknown)(store.getState());
  }, body);
}

/** Polls `fn` in Node until truthy. */
export async function until(
  page: Page,
  fn: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 30_000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for: ${what}`);
    await page.waitForTimeout(200);
  }
}

export function untilState(
  page: Page,
  pred: (s: StateSnapshot) => boolean,
  what: string,
  timeoutMs = 30_000,
): Promise<void> {
  return until(page, async () => pred(await getState(page)), what, timeoutMs);
}

// ---------------------------------------------------------------------------
// Anthropic Messages API mock (SSE), per CLAUDE.md: page.route on
// https://api.anthropic.com/** with scripted responses.
// ---------------------------------------------------------------------------

export type MockBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

export interface MockTurn {
  blocks: MockBlock[];
  stopReason: 'end_turn' | 'tool_use';
}

export interface CapturedRequest {
  model: string;
  stream: boolean;
  /** Content blocks of the last message in the request (tool results on follow-ups). */
  lastMessageContent: unknown;
  messageCount: number;
}

function sseEvent(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

/** Builds a complete SSE body for one assistant message. */
export function sseBody(turn: MockTurn, model: string): string {
  let out = sseEvent('message_start', {
    message: {
      id: `msg_e2e_${Math.random().toString(36).slice(2)}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  });
  turn.blocks.forEach((block, index) => {
    if (block.type === 'text') {
      out += sseEvent('content_block_start', {
        index,
        content_block: { type: 'text', text: '' },
      });
      // Split into several deltas so the app's snapshot-per-delta path runs.
      const step = Math.max(1, Math.ceil(block.text.length / 4));
      for (let i = 0; i < block.text.length; i += step) {
        out += sseEvent('content_block_delta', {
          index,
          delta: { type: 'text_delta', text: block.text.slice(i, i + step) },
        });
      }
    } else {
      out += sseEvent('content_block_start', {
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      out += sseEvent('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      });
    }
    out += sseEvent('content_block_stop', { index });
  });
  out += sseEvent('message_delta', {
    delta: { stop_reason: turn.stopReason, stop_sequence: null },
    usage: { output_tokens: 50 },
  });
  out += sseEvent('message_stop', {});
  return out;
}

/**
 * Intercepts api.anthropic.com and serves `turns` in order. Returns the
 * captured request log; a request beyond the script is a 400 (the SDK does
 * not retry 400s) and is recorded as an overrun.
 */
export async function mockAnthropic(
  page: Page,
  turns: MockTurn[],
): Promise<{ requests: CapturedRequest[]; overruns: () => number }> {
  const requests: CapturedRequest[] = [];
  let served = 0;
  let overrun = 0;
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? '*',
          'access-control-max-age': '86400',
        },
      });
      return;
    }
    const body = JSON.parse(req.postData() ?? '{}') as {
      model?: string;
      stream?: boolean;
      messages?: { content: unknown }[];
    };
    const messages = body.messages ?? [];
    requests.push({
      model: body.model ?? '',
      stream: !!body.stream,
      lastMessageContent: messages[messages.length - 1]?.content ?? null,
      messageCount: messages.length,
    });
    const turn = turns[served];
    if (!turn) {
      overrun++;
      await route.fulfill({
        status: 400,
        headers: { 'access-control-allow-origin': '*' },
        contentType: 'application/json',
        body: JSON.stringify({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'e2e mock script exhausted' },
        }),
      });
      return;
    }
    served++;
    await route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': '*',
        'cache-control': 'no-cache',
      },
      contentType: 'text/event-stream',
      body: sseBody(turn, body.model ?? 'claude-opus-4-8'),
    });
  });
  return { requests, overruns: () => overrun };
}

/** Types a chat message and submits it. */
export async function sendChat(page: Page, text: string): Promise<void> {
  await page.fill('.chat-input input', text);
  await page.press('.chat-input input', 'Enter');
}

export function expect(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${message}`);
}
