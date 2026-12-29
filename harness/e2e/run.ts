/**
 * Browser E2E suite: real Chrome (installed, via playwright-core), real
 * engine, real OPFS; the Anthropic API is the only mock (scripted SSE through
 * page.route, zero tokens spent).
 *
 *   npm run e2e             run every test
 *   npm run e2e -- python   run tests whose name contains "python"
 *
 * Tests run sequentially in fresh browser contexts (isolated OPFS each).
 */
import type { Browser } from 'playwright-core';
import { launchBrowser, startAppServer } from './lib';
import * as boot from './tests/boot';
import * as agent from './tests/agent';
import * as checkpoint from './tests/checkpoint';
import * as replay from './tests/replay';
import * as menagerie from './tests/menagerie';
import * as python from './tests/python';
import * as parts from './tests/parts';
import * as environment from './tests/environment';
import * as share from './tests/share';
import * as claudePage from './tests/claudePage';

interface E2eTest {
  name: string;
  run(browser: Browser, baseUrl: string): Promise<void>;
}

const TESTS: E2eTest[] = [boot, parts, environment, share, claudePage, agent, checkpoint, replay, menagerie, python];

const filter = process.argv[2]?.toLowerCase();
const selected = filter ? TESTS.filter((t) => t.name.toLowerCase().includes(filter)) : TESTS;
if (selected.length === 0) {
  console.error(`no test matches "${filter}"`);
  process.exit(2);
}

const server = await startAppServer();
let browser: Browser | null = null;
let failures = 0;

try {
  browser = await launchBrowser();
  console.log(`app: ${server.url} — ${selected.length} test(s)\n`);
  for (const test of selected) {
    const started = Date.now();
    try {
      await test.run(browser, server.url);
      console.log(`PASS  ${test.name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (e) {
      failures++;
      console.error(`FAIL  ${test.name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      console.error(`      ${e instanceof Error ? e.message : String(e)}`);
    }
  }
} finally {
  await browser?.close();
  await server.close();
}

console.log(`\n${selected.length - failures}/${selected.length} passed`);
process.exit(failures > 0 ? 1 : 0);
