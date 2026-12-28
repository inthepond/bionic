/**
 * Building a robot with no key and no account: start screen, a sentence in
 * plain words, the parts list, a part studio slider that reaches the physics,
 * a motor that can't be bought, undo, and a shape that matches Node exactly.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { REPO_ROOT, expect, getState, newAppPage, sendChat, storeAction, until, untilState } from '../lib';

export const name = 'parts: describe, inspect, redesign, swap, undo, no key';

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl, { fresh: true });
  try {
    const { page } = app;
    await page.waitForSelector('.start h1');

    // Plain words, no key.
    await page.fill('.start-line input', 'an arm that picks things up');
    await page.press('.start-line input', 'Enter');
    await untilState(page, (s) => !s.agentBusy && s.chatKinds.includes('assistant'), 'the guide builds an arm', 120_000);
    let state = await getState(page);
    expect(state.actuatorNames.join() === 'pan,lift,elbow,wrist,jaw', `five motors (got ${state.actuatorNames})`);
    expect(state.toolStatuses.every((s) => s === 'ok'), 'every step succeeded');
    expect(state.chatTexts.some((t) => t.includes('Every check passes.')), `the arm passes its checks: ${state.chatTexts.at(-1)}`);

    // Same solids, same fit, same motion as Node: 450 ticks of the default arm.
    const golden = JSON.parse(readFileSync(join(REPO_ROOT, 'harness', 'parts-golden.json'), 'utf8')) as Record<string, string>;
    const run = (await storeAction(page, 's.hashAfter(450)')) as string;
    expect(run === golden['robot:arm'], `browser arm ${run} matches Node ${golden['robot:arm']}`);
    await storeAction(page, 's.run()');

    // The list shows both kinds of part, and opens a studio.
    const list = (await page.textContent('.left-col')) ?? '';
    for (const word of ['Desk arm', 'Forearm', 'Gripper jaw', 'Feetech STS3215', 'Save build pack']) expect(list.includes(word), `parts list shows ${word}`);
    await page.click('.part-row:has-text("Forearm")');
    await page.waitForSelector('.studio .facts');
    const massOf = () =>
      page.evaluate(() => (window as unknown as { __bionicStore: { getState(): { info: { bodyMass: Record<string, number> } | null } } }).__bionicStore.getState().info?.bodyMass.forearm ?? 0);
    const before = await massOf();
    await page.selectOption('.material select', 'aluminium');
    await until(page, async () => (await massOf()) > before * 1.5, 'an aluminium forearm is heavier in the simulation');

    // A motor that can't be bought: swap it and the prints follow.
    await page.click('.part-row:has-text("Feetech STS3215")');
    await page.click('text=I can\'t get this');
    await untilState(page, (s) => s.files['robot.manifest.json'].includes('unavailable'), 'recorded as unavailable');
    expect(((await page.textContent('.left-col')) ?? '').includes('Needs a decision'), 'it moves to the top of the list');
    await page.click('.swap li button');
    await untilState(page, (s) => !s.files['robot.manifest.json'].includes('feetech') && s.simStatus === 'running', 'all five swapped', 60_000);
    state = await getState(page);
    const motorL = (JSON.parse(state.files['design.forearm.json']) as { params: { motorL: number } }).params.motorL;
    expect(motorL !== 45.2, `the forearm pocket changed (${motorL} mm)`);

    // Undo puts all of it back.
    await page.click('.controls >> text=Undo');
    await untilState(page, (s) => s.files['robot.manifest.json'].includes('feetech'), 'undo restores the motor');
    state = await getState(page);
    expect((JSON.parse(state.files['design.forearm.json']) as { params: { motorL: number } }).params.motorL === 45.2, 'and the pocket');

    // The guide says what it can't do instead of pretending.
    await sendChat(page, 'write me a poem');
    await untilState(page, (s) => !s.agentBusy && s.chatTexts.at(-1)!.includes('not an AI'), 'an honest answer to something it does not know');
  } finally {
    await app.close();
  }
}
