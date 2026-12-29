import type { AgentHost } from './agent';
import { executeTool } from './tools';
import { suggestMotor, type Check } from '../bom/checks';
import { shoppingList } from '../bom/slots';
import { slotsOf } from '../project/ops';
import { SCENE_PATH, sceneObjects } from '../project/scene';
import { AROUND, sceneRequest } from './surroundings';
import { parseManifest, MANIFEST_PATH } from '../project/manifest';
import { parseProjectConfig } from '../project/template';
import { familyById, type FamilyId } from '../robots/generate';
import { PART_TEMPLATES } from '../design/templates';
import { designIds, designMetaPath, MATERIALS, parseDesignMeta, type MaterialId } from '../design/types';

/**
 * The built-in guide: bionic with no AI key. It is not a language model and
 * never pretends to be one. It recognises a small set of requests and carries
 * them out with exactly the tools the AI agent uses, so every result it
 * reports was measured in the simulation a moment earlier.
 */

type Tool = (name: string, input: Record<string, unknown>, summary?: string) => Promise<Record<string, unknown>>;

const FAMILY_WORDS: [FamilyId, RegExp][] = [
  ['walker', /\b(dog|puppy|cat|quadruped|walker|walks?|walking|legs?|legged|spider|creature)\b/],
  ['rover', /\b(rover|car|truck|buggy|tank|wheels?|wheeled|drives?|driving|vehicle|vacuum|cart|trolley)\b/],
  ['head', /\b(companion|head|face|buddy|friend|pet|owl|pan.?tilt|look(s|ing)? around|watch(es|ing)? me|webcam)\b/],
  ['arm', /\b(arm|gripper|grab(s|ber)?|pick(s|ing)?|hand|claw|draw(s|ing)?|pen|plotter|manipulator)\b/],
];

export function familyIn(text: string): FamilyId | null {
  for (const [id, re] of FAMILY_WORDS) if (re.test(text)) return id;
  return null;
}

/** First length in the text, in millimetres. */
export function lengthIn(text: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*(mm|millimet\w*|cm|centimet\w*|m|met(?:er|re)s?|in|inch(?:es)?)\b/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2];
  if (u.startsWith('mm') || u.startsWith('milli')) return n;
  if (u.startsWith('c')) return n * 10;
  if (u.startsWith('in')) return n * 25.4;
  return n * 1000;
}

/** The dimension a bare "bigger" or "30 cm" means for each family. */
const MAIN_PARAM: Record<FamilyId, string> = { arm: 'reach', walker: 'leg', rover: 'length', head: 'width' };

export function specFromIdea(text: string, family: FamilyId): Record<string, number> {
  const info = familyById(family)!;
  const params: Record<string, number> = {};
  const main = MAIN_PARAM[family];
  const p = info.params[main];
  const mm = lengthIn(text);
  if (mm !== null) params[main] = mm;
  else if (/\b(tiny|small|mini|little|compact)\b/.test(text)) params[main] = p.min + (p.value - p.min) * 0.2;
  else if (/\b(big|large|huge|long|tall)\b/.test(text)) params[main] = p.value + (p.max - p.value) * 0.6;
  if (family === 'arm' && /\b(no gripper|without a gripper|draw(s|ing)?|pen|plotter|paint(s|ing)?|brush)\b/.test(text)) params.gripper = 0;
  if (family === 'rover' && /\b(four|4)[- ]?wheel|\b4x4\b|\b4wd\b/.test(text)) params.pairs = 2;
  return params;
}

const MATERIAL_WORDS: [MaterialId, RegExp][] = [
  ['pla', /\bpla\b/], ['petg', /\bpetg\b/], ['abs', /\babs\b/], ['tpu', /\b(tpu|rubber|flexible)\b/], ['resin', /\bresin\b/], ['aluminium', /\b(aluminium|aluminum|metal)\b/],
];

export function materialIn(text: string): MaterialId | null {
  for (const [id, re] of MATERIAL_WORDS) if (re.test(text)) return id;
  return null;
}

const checksLine = (checks: Check[]): string => {
  const issues = checks.filter((c) => c.level !== 'pass');
  if (issues.length === 0) return 'Every check passes.';
  return issues.map((c) => `${c.title}. ${c.detail}`).join('\n');
};

function speedEdit(script: string, factor: number): { script: string; speed: number } {
  const m = /var SPEED = ([\d.]+);/.exec(script);
  if (m) {
    const speed = Math.round(Number(m[1]) * factor * 100) / 100;
    return { script: script.replace(m[0], `var SPEED = ${speed};`), speed };
  }
  const line = /\n  t = t \* ([\d.]+); \/\/ speed\n/.exec(script);
  const speed = Math.round((line ? Number(line[1]) : 1) * factor * 100) / 100;
  const next = `\n  t = t * ${speed}; // speed\n`;
  if (line) return { script: script.replace(line[0], next), speed };
  const open = /function control\s*\([^)]*\)\s*\{\n/.exec(script);
  if (!open) throw new Error('this script has no control(t, obs) function to speed up');
  const at = open.index + open[0].length - 1;
  return { script: script.slice(0, at) + next + script.slice(at + 1), speed };
}

function factorIn(text: string): number {
  const pct = /(\d+)\s*(%|percent)/.exec(text);
  const slower = /\b(slow|slower|slowly|calmer|half)\b/.test(text);
  if (pct) return slower ? Math.max(0.1, 1 - Number(pct[1]) / 100) : 1 + Number(pct[1]) / 100;
  const times = /(\d+(?:\.\d+)?)\s*(x|times)\b/.exec(text);
  if (times) return slower ? 1 / Number(times[1]) : Number(times[1]);
  if (/\btwice|double\b/.test(text)) return slower ? 0.5 : 2;
  if (/\bhalf\b/.test(text)) return 0.5;
  return slower ? 0.6 : 1.5;
}

/** How the guide begins when it can't help; the chat offers a real AI next to it. */
export const GUIDE_LIMIT = 'I am the built-in guide, not an AI';

export async function runGuideTurn(userText: string, host: AgentHost, isStopped: () => boolean): Promise<void> {
  const text = userText.toLowerCase();
  const say = (t: string) => host.emit({ kind: 'assistant', text: t });
  const tool: Tool = async (name, input, summary = '') => {
    if (isStopped()) throw new Error('stopped');
    host.emit({ kind: 'tool', tool: name, summary, status: 'running' });
    try {
      const out = await executeTool(name, input, host);
      host.updateLast({ status: 'ok', detail: out.slice(0, 400) });
      return JSON.parse(out) as Record<string, unknown>;
    } catch (e) {
      host.updateLast({ status: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  };

  try {
    await route(text, host, say, tool);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    host.emit({ kind: 'system', text: message === 'stopped' ? 'Stopped.' : `That didn't work: ${message}` });
  }
}

async function route(text: string, host: AgentHost, say: (t: string) => void, tool: Tool): Promise<void> {
  const files = host.project.files();
  const parts = host.project.parts();
  const config = parseProjectConfig(files['project.json']);
  const family = config.robot ? familyById(config.robot.family) : undefined;

  // --- what stands around it -------------------------------------------------
  const scene = sceneRequest(text, sceneObjects(files[SCENE_PATH]));
  if (scene === 'blind') {
    return say(
      `${GUIDE_LIMIT}. I can put obstacles in the robot's way, but not teach it to deal with them: it has no sensor that sees them, and its script does not look for any. ` +
        'An AI plan can add a distance sensor and rewrite the script. To see what happens without one, say "put a wall in front of it".',
    );
  }
  if (scene) {
    // "A rover in a maze" asks for both.
    const wanted = familyIn(text);
    const aboutThis = /\b(the|its|it|this|my)\s+(robot|arm|rover|walker|dog|car|legs?|wheels?|head|companion)\b|\bit\b/.test(text);
    if (wanted && !aboutThis && wanted !== config.robot?.family) await tool('create_robot', { family: wanted, params: specFromIdea(text, wanted) }, familyById(wanted)!.name);
    const done = await tool('edit_environment', scene.edit as Record<string, unknown>, scene.said.replace(/\.$/, ''));
    const run = await tool('check_robot', { seconds: 10 }, '10 simulated seconds');
    const checks = (run.checks ?? []) as Check[];
    const loose = ((done.environment ?? []) as { name: string; movable: boolean }[]).filter((o) => o.movable);
    const bodies = (run.bodies ?? {}) as Record<string, { start: number[]; final: number[] }>;
    const pushed = loose.flatMap(({ name }) => {
      const b = bodies[name];
      const far = b ? Math.hypot(b.final[0] - b.start[0], b.final[1] - b.start[1]) : 0;
      return far > 0.02 ? [`${name.replace(/_/g, ' ')} ${far.toFixed(2)} m`] : [];
    });
    const moved = checks.find((c) => c.id === 'upright');
    const others = checks.filter((c) => c.level !== 'pass' && c.id !== 'upright');
    return say(
      [
        scene.said,
        [run.completed === false ? `The script stopped with an error: ${String(run.scriptError)}` : '', moved ? `In 10 simulated seconds: ${moved.level === 'pass' ? '' : `${moved.title.toLowerCase()}. `}${moved.level === 'pass' ? moved.detail.replace(/^It /, 'it ') : moved.detail}` : '', pushed.length ? `It pushed ${pushed.join(', ')}.` : ''].filter(Boolean).join(' '),
        others.length ? checksLine(others) : '',
        done.environment && (done.environment as unknown[]).length ? 'Press Environment above the robot to move things about or change their size.' : '',
      ].filter(Boolean).join('\n\n'),
    );
  }
  if (text.startsWith(AROUND.toLowerCase())) {
    return say(
      `${GUIDE_LIMIT}, so I only know some shapes and places: a box, a ball, a post, a wall, a ramp, steps, a bump, ice, carpet or a table, or a maze, an obstacle course, rough ground, a warehouse, a cluttered desk or a living room. ` +
        'For anything else, use an AI plan you already have.',
    );
  }

  // --- a motor or part cannot be bought ------------------------------------
  if (/out of stock|sold out|unavailable|discontinued|can'?t (get|find|buy|source)|cannot (get|find|buy)|\b(swap|replace)\b|stronger motor|bigger motor/.test(text)) {
    const slots = slotsOf(host.project);
    const motors = slots.filter((s) => s.facet === 'actuator' && s.partId);
    const named = motors.find((s) => text.includes(s.name.toLowerCase()) || text.includes(s.label.toLowerCase().replace(/ motor$/, '')));
    const slot = named ?? motors[0];
    if (!slot) return say('This robot has no motors chosen yet, so there is nothing to swap. Open a motor in the parts list to pick one.');
    const current = parts.find((p) => p.id === slot.partId);
    const same = motors.filter((s) => s.partId === slot.partId);
    if (!/stronger|bigger|swap|replace/.test(text)) await tool('set_sourcing', { slot: slot.key, status: 'unavailable' }, slot.label);
    const run = await tool('check_robot', { seconds: 8 }, 'how hard the motors work');
    const effort = (run.effortPeak ?? {}) as Record<string, number>;
    const need = Math.max(...same.map((s) => effort[s.name] ?? 0));
    const manifest = parseManifest(files[MANIFEST_PATH]);
    const next = suggestMotor(need, current, parts, manifest);
    if (!next) return say(`The hardest-working motor needs ${need.toFixed(2)} N·m and nothing else in the catalog covers that comfortably on this power supply. Try a shorter reach, or a different supply.`);
    const done = await tool('choose_part', { slot: slot.key, part_id: next.id, all_matching: true }, `${next.name}, ${same.length === 1 ? '1 motor' : `${same.length} motors`}`);
    const after = await tool('check_robot', { seconds: 8 }, 'with the new motors');
    const reshaped = (done.reshaped ?? []) as string[];
    return say(
      [
        `${current?.name ?? 'That motor'} is swapped for ${next.name} on ${same.length === 1 ? slot.label.toLowerCase() : `all ${same.length} motors`}. The busiest one needed ${need.toFixed(2)} N·m.`,
        reshaped.length ? `Its case is a different size, so these printed parts changed shape to fit: ${reshaped.join(', ')}.` : 'The printed parts already fit it.',
        ...(current && current.manufacturer !== next.manufacturer ? [`On the real robot you will also need a driver board for ${next.manufacturer} motors instead of ${current.manufacturer}.`] : []),
        checksLine((after.checks ?? []) as Check[]),
      ].join('\n\n'),
    );
  }

  // --- speed ----------------------------------------------------------------
  if (/\b(faster|slower|speed|quick(er|ly)?|slow(ly)?|calmer|twice as fast|half speed)\b/.test(text)) {
    const path = 'main.control.js';
    const factor = factorIn(text);
    const edit = speedEdit(files[path] ?? '', factor);
    await tool('edit_file', { path, content: edit.script }, `speed ${edit.speed}`);
    const run = await tool('check_robot', { seconds: 8 }, 'does it still work?');
    if (run.completed === false) return say(`The script stopped with an error: ${String(run.scriptError)}`);
    return say(`It now runs at ${edit.speed} times its original speed. ${checksLine((run.checks ?? []) as Check[])}`);
  }

  // --- a different material --------------------------------------------------
  const material = materialIn(text);
  if (material) {
    const designs = designIds(files).flatMap((id) => parseDesignMeta(files[designMetaPath(id)], id) ?? []);
    const named = designs.filter((d) => text.includes(d.name.toLowerCase()) || d.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && text.includes(w)));
    const chosen = named.length ? named : /\b(all|every\w*|whole|it|them|robot|parts)\b/.test(text) ? designs : [];
    if (chosen.length) {
      let grams = 0;
      for (const d of chosen) grams += Number((await tool('design_part', { id: d.id, material }, `${d.name} in ${MATERIALS[material].name}`)).massG);
      const run = config.robot ? await tool('check_robot', { seconds: 8 }, 'with the new weight') : null;
      return say(
        `${chosen.map((d) => d.name).join(', ')}: now ${MATERIALS[material].name}, about ${Math.round(grams)} g ${chosen.length > 1 ? 'for one of each' : 'each'}. ${MATERIALS[material].hint}` +
          (run ? `\n\n${checksLine((run.checks ?? []) as Check[])}` : ''),
      );
    }
  }

  // --- a different size -----------------------------------------------------
  const exact = /\b(make|set|change|want|need)\b/.test(text) && !familyIn(text) && lengthIn(text) !== null;
  const resize = /\b(longer|shorter|taller|wider|narrower|bigger|larger|smaller)\b/.exec(text) ?? (exact ? ['', 'exactly'] : null);
  if (resize && family && config.robot) {
    const word = resize[1];
    const pick =
      Object.keys(family.params).find((k) => text.includes(family.params[k].label.toLowerCase()) || new RegExp(`\\b${k}\\b`).test(text)) ??
      (/wide|narrow/.test(word) && family.params.width ? 'width' : MAIN_PARAM[family.id]);
    const p = family.params[pick];
    const now = config.robot.params[pick] ?? p.value;
    const up = /longer|taller|wider|bigger|larger/.test(word);
    const mm = lengthIn(text);
    const target = mm === null ? now * (up ? 1.2 : 0.83) : word === 'exactly' ? mm : now + (up ? mm : -mm);
    const value = Math.min(p.max, Math.max(p.min, Math.round(target / p.step) * p.step));
    await tool('create_robot', { family: family.id, params: { ...config.robot.params, [pick]: value }, motor: config.robot.motor }, `${p.label.toLowerCase()} ${value} mm`);
    const run = await tool('check_robot', { seconds: 8 }, 'with the new size');
    const limit = value === p.max || value === p.min ? ` That is as far as this design goes.` : '';
    return say(`${p.label} is now ${value} mm, from ${Math.round(now)} mm.${limit} The printed parts were rebuilt to match.\n\n${checksLine((run.checks ?? []) as Check[])}`);
  }

  // --- stock ----------------------------------------------------------------
  if (/\b(in stock|stock|available|availability|where (can|do) i (buy|get))\b/.test(text)) {
    const { lines } = shoppingList(slotsOf(host.project), parts);
    const asked = lines.filter((l) => l.part.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && text.includes(w)));
    const list = asked.length ? asked : lines;
    if (list.length === 0) return say('Nothing on this robot is set to be bought yet.');
    return say(
      `Bionic can't see live stock, so check with a shop:\n\n${list.map((l) => `${l.part.name}: ${l.part.sources?.[0]?.url ?? 'no page on record'}`).join('\n')}\n\n` +
        'If something is gone, say "the motor is out of stock", or open it in the parts list and press "I can\'t get this".',
    );
  }

  // --- cost -----------------------------------------------------------------
  if (/\b(cost|costs|price|prices|how much|budget|cheap|shopping|expensive)\b/.test(text)) {
    const { lines, totalUsd, unpriced } = shoppingList(slotsOf(host.project), parts);
    if (lines.length === 0) return say('Nothing on this robot is set to be bought yet.');
    return say(
      `${lines.map((l) => `${l.count} x ${l.part.name}: ${l.subtotalUsd === null ? 'no price on record' : `$${l.subtotalUsd}`}`).join('\n')}\n\n` +
        `Known prices add up to $${totalUsd} US${unpriced ? `, with ${unpriced} still to look up` : ''}. Shipping, screws and wire are extra.`,
    );
  }

  // --- a part on its own ----------------------------------------------------
  const loose = PART_TEMPLATES.filter((t) => t.standalone).find((t) =>
    t.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && !['plain', 'motor', 'lower'].includes(w) && text.includes(w)),
  );
  const wantsPart = /\b(part|bracket|case|enclosure|box|print|mount)\b/.test(text);
  if (loose && (wantsPart || !familyIn(text)) && /\b(design|make|print|need|create|build|a|new)\b/.test(text)) {
    const made = await tool('design_part', { template: loose.id }, loose.name);
    const size = (made.sizeMm as number[]).map((x) => Math.round(x)).join(' x ');
    return say(`Here is a ${loose.name.toLowerCase()}, ${size} mm and about ${Math.round(Number(made.massG))} g. Open it in the parts list to change its size and save it for printing.`);
  }

  // --- a whole robot --------------------------------------------------------
  // "Make the arm stronger" is about the robot on screen. Never replace it on a guess.
  const about = config.robot !== undefined && /\b(the|its|it|this|my)\b/.test(text) && !/\b(build|create|start|give me|i want|new|instead)\b|\b(an?|another)\b/.test(text);
  const idea = about ? null : familyIn(text);
  if (idea && !/\b(check|strong enough|work\?)\b/.test(text)) {
    const params = specFromIdea(text, idea);
    const info = familyById(idea)!;
    const made = await tool('create_robot', { family: idea, params }, info.name);
    const run = await tool('check_robot', { seconds: 10 }, 'does it work?');
    const slots = slotsOf(host.project);
    const buy = slots.filter((s) => s.partId).length;
    const print = slots.filter((s) => s.designId).length;
    const used = made.params as Record<string, number>;
    const main = MAIN_PARAM[idea];
    return say(
      `Here is your ${info.name.toLowerCase()}, with ${info.params[main].label.toLowerCase()} set to ${Math.round(used[main])} mm. It needs ${buy} bought parts and ${print} printed ones.\n\n` +
        `${checksLine((run.checks ?? []) as Check[])}\n\n` +
        'Press any part to see it on its own, change it, or swap it.',
    );
  }

  // --- does it work? --------------------------------------------------------
  if (/\b(check|work|works|strong|hold|safe|ready|test|build it|problem|wrong)\b/.test(text)) {
    const run = await tool('check_robot', { seconds: 10 }, '10 simulated seconds');
    const checks = (run.checks ?? []) as Check[];
    return say(checks.map((c) => `${c.level === 'pass' ? '' : 'Needs a look: '}${c.title}. ${c.detail}`).join('\n'));
  }

  say(
    `${GUIDE_LIMIT}, so I only know a few things:\n\n` +
      'Build an arm, a walker, a rover or a desk companion\n' +
      'Make it bigger, smaller, faster or slower\n' +
      'Swap a motor you can\'t buy\n' +
      'Print a part in another material\n' +
      'Check whether it works, or what it costs\n' +
      'Design a bracket, a wheel or a case\n' +
      'Put a ramp, a wall or boxes around it, or a whole maze or room\n\n' +
      'For anything else, use an AI plan you already have.',
  );
}

/** Prompts that suit the robot on screen. */
export function guidePrompts(files: Record<string, string>): string[] {
  const config = parseProjectConfig(files['project.json']);
  switch (config.robot?.family) {
    case 'arm':
      return ['The motor is out of stock', 'Make the reach longer', 'Put it on a cluttered desk', 'Move twice as fast', 'What does it cost?'];
    case 'walker':
      return ['Will the motors hold up?', 'Make the legs longer', 'Put a ramp in front of it', 'The motor is out of stock', 'What does it cost?'];
    case 'rover':
      return ['Make it wider', 'Give me one with four wheels', 'Put it in a maze', 'Drive slower', 'What does it cost?'];
    case 'head':
      return ['Look around more slowly', 'Make the head bigger', 'Put it in a living room', 'What does it cost?', 'Check it'];
    default:
      return ['Build me a small robot dog', 'I want an arm that picks things up', 'Make a rover with four wheels', 'Design a bracket for a motor'];
  }
}
