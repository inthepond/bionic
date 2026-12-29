/**
 * Putting things around the robot: a shape from the panel, dragged with the
 * mouse and resized, a ready-made place, undo, a plain-words request, and a
 * replay of the result that Node reproduces bit for bit.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { REPO_ROOT, expect, getState, newAppPage, storeAction, until, untilState } from '../lib';
import { exportReplay, verifyInNode } from './replay';

export const name = 'environment: add, drag, resize, ready-made, describe, replay';

const scene = async (page: Page) => (await getState(page)).files['scene.xml'] as string | undefined;
const placeOf = (xml: string | undefined, thing: string) => new RegExp(`name="${thing}" pos="([^"]*)"`).exec(xml ?? '')?.[1].split(' ').map(Number) ?? [];

/** Finds something that can be dragged, by where the cursor turns into a hand. */
async function handle(page: Page): Promise<[number, number]> {
  const box = (await page.locator('.viewport canvas').boundingBox())!;
  for (let dy = 0.4; dy < 0.9; dy += 0.035) {
    for (let dx = 0.3; dx < 0.95; dx += 0.035) {
      const [x, y] = [box.x + box.width * dx, box.y + box.height * dy];
      await page.mouse.move(x, y);
      if ((await page.evaluate(() => document.body.style.cursor)) === 'grab') return [x, y];
    }
  }
  throw new Error('nothing in the view can be dragged');
}

export async function run(browser: Browser, baseUrl: string): Promise<void> {
  const app = await newAppPage(browser, baseUrl);
  try {
    const { page } = app;
    await storeAction(page, "s.createRobot({ family: 'rover', params: {}, motor: null })");
    await untilState(page, (s) => s.simStatus === 'running' && s.actuatorNames.join() === 'left,right', 'a rover', 60_000);

    // A shape from the panel. Two quick presses are two boxes.
    await page.click('.arrange-open');
    await page.click('[data-shape=box]');
    await page.click('[data-shape=box]');
    await untilState(page, (s) => (s.files['scene.xml'] ?? '').includes('box_2'), 'two boxes');
    await page.click('text=Remove it');
    await until(page, async () => !(await scene(page))?.includes('box_2'), 'the second one is removed again');
    await untilState(page, (s) => s.simStatus === 'running', 'running again');
    await page.waitForTimeout(1200); // the camera steps back

    // Dragging moves it in the file and starts the run again.
    const before = placeOf(await scene(page), 'box_1');
    const [x, y] = await handle(page);
    await page.mouse.down();
    await page.mouse.move(x - 60, y + 50, { steps: 5 });
    await page.mouse.move(x - 120, y + 90, { steps: 5 });
    await page.mouse.up();
    await until(page, async () => placeOf(await scene(page), 'box_1').join() !== before.join(), 'the box moved in scene.xml');
    const after = placeOf(await scene(page), 'box_1');
    expect(Math.hypot(after[0] - before[0], after[1] - before[1]) > 0.05 && after[2] === before[2], `along the floor (${before} to ${after})`);
    expect((await getState(page)).checkpointLabels.at(-1) === 'move box 1', 'as one step to undo');

    // Its size, exactly.
    await page.waitForSelector('.arrange-thing');
    await page.fill('.arrange-thing input[aria-label=Height]', '120');
    await until(page, async () => ((await scene(page)) ?? '').includes('size="0.04 0.04 0.06"'), 'the box is 120 mm high');
    await page.click('.arrange-thing .switch');
    await until(page, async () => ((await scene(page)) ?? '').includes('box_1_free'), 'and can be pushed');

    // A ready-made place replaces it, and undo brings it back.
    await page.click('.arrange-thing >> text=Done');
    await page.click('.arrange >> text="Maze"');
    await until(page, async () => ((await scene(page)) ?? '').includes('model="maze"'), 'the maze');
    expect((await page.textContent('.arrange-things'))?.includes('inner 1') === true, 'its walls are listed');
    await page.click('.controls >> text=Undo');
    await until(page, async () => ((await scene(page)) ?? '').includes('box_1_free'), 'undo brings the box back');

    // Plain words, no key. Browser and Node agree on what happens next.
    await page.click('.arrange >> text="Maze"');
    await until(page, async () => ((await scene(page)) ?? '').includes('model="maze"'), 'the maze again');
    await page.fill('#arrange-ask', 'a cluttered desk');
    await page.press('#arrange-ask', 'Enter');
    await untilState(page, (s) => !s.agentBusy && s.chatKinds.includes('assistant'), 'the guide answers', 120_000);
    let state = await getState(page);
    expect(state.toolStatuses.every((s) => s === 'ok') && state.files['scene.xml'].includes('model="desk"'), `on a desk: ${state.chatTexts.at(-1)}`);
    expect(state.chatTexts.at(-1)?.includes('on a cluttered desk') === true, 'and says so');
    const golden = JSON.parse(readFileSync(join(REPO_ROOT, 'harness', 'environments-golden.json'), 'utf8')) as Record<string, string>;
    const run = (await storeAction(page, 's.hashAfter(600)')) as string;
    expect(run === golden['desk/rover'], `browser ${run} matches Node ${golden['desk/rover']}`);
    const artifact = await exportReplay(page);
    expect(artifact.files['scene.xml'] === state.files['scene.xml'], 'the replay carries its surroundings');
    verifyInNode(artifact, 'rover-desk');

    // Clearing the floor leaves the project as it was.
    await page.click('text=Remove everything');
    await untilState(page, (s) => s.files['scene.xml'] === undefined && s.simStatus === 'running', 'an empty floor');
    await page.click('.arrange >> text=Close');
    expect(((await page.textContent('.left-col')) ?? '').includes('Rover'), 'and the parts list is back');
    state = await getState(page);
    expect(state.simError === null, 'no errors');
  } finally {
    await app.close();
  }

  const phone = await newAppPage(browser, baseUrl, { phone: true });
  try {
    const { page } = phone;
    await page.tap('.arrange-open');
    await page.tap('[data-shape=wall]');
    await untilState(page, (s) => (s.files['scene.xml'] ?? '').includes('wall_1'), 'a wall, on a phone');
    const sheet = (await page.locator('.arrange').boundingBox())!;
    expect(sheet.width <= 390 && sheet.y > 300, 'the panel leaves the robot in view');
    await page.tap('.tabs >> text=Parts');
    expect(await page.locator('.parts-head').isVisible(), 'and gets out of the way of the parts');
  } finally {
    await phone.close();
  }
}
