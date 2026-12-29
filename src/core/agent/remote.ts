import type { AgentHost, ChatItem } from './agent';
import { toolSummary } from './agent';
import type { RemoteCall } from './localHost';
import { buildSystem, STATIC_PROMPT } from './systemPrompt';
import { AGENT_TOOLS, executeTool } from './tools';

/** Tools only another AI app needs: this window's own agents already see all this. */
export const REMOTE_TOOLS = [
  {
    name: 'open_bionic',
    description:
      'Call this first. Opens the Bionic window on this computer if it is closed, and returns how Bionic works, the rules for robot and part files, and the robot that is open now.',
    input_schema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'look_at_robot',
    description: 'Returns a picture of the robot as it stands in the Bionic window. Use it to judge how something looks; use check_robot and read_telemetry to judge whether it works.',
    input_schema: { type: 'object' as const, properties: {} },
  },
];

const READ_ONLY = new Set(['open_bionic', 'look_at_robot', 'query_robot', 'read_telemetry', 'check_robot', 'run_sim']);
export const changesProject = (tool: string): boolean => !READ_ONLY.has(tool);

/** Everything offered over MCP, in the shape host/tools.json stores. */
export function mcpToolList() {
  const title = (name: string) => name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return [...REMOTE_TOOLS, ...AGENT_TOOLS].map((t) => ({
    name: t.name,
    title: title(t.name),
    description: t.description ?? '',
    inputSchema: t.input_schema,
    annotations: { title: title(t.name), readOnlyHint: !changesProject(t.name), destructiveHint: false, openWorldHint: false },
  }));
}

export const MCP_INSTRUCTIONS =
  'Bionic is a robot design tool open in a browser window on this computer. The user watches that window while you work: every tool here changes or reads the robot they are looking at. ' +
  'Call open_bionic first. It returns the file formats, the part-design API and the current robot. ' +
  'For "a robot dog", "an arm" and the like, start with create_robot, then adapt it. If a part is out of stock or was never made, use set_sourcing, then choose_part or design_part. ' +
  'To test it against obstacles or in a place such as a maze or a room, use edit_environment, then run it. ' +
  'After a change, run check_robot and report what did not pass. Say something works only if a run showed it. Bionic has no live stock or price data. ' +
  'Everything can be undone in the window.';

export async function runRemoteTool(call: RemoteCall, host: AgentHost, capture: () => Promise<string | null>): Promise<unknown> {
  if (call.tool === 'open_bionic') {
    const { files, info } = host.getState();
    return `${STATIC_PROMPT}\n\n${buildSystem(files, info ?? (await host.initSim(false)))[1].text}`;
  }
  if (call.tool === 'look_at_robot') {
    const image = await capture();
    if (!image) throw new Error('The robot is not on screen yet. Run it first, then look again.');
    return { image };
  }
  host.emit({ kind: 'tool', tool: call.tool, summary: toolSummary(call.tool, call.input), status: 'running' });
  try {
    const out = await executeTool(call.tool, call.input, host);
    host.updateLast({ status: 'ok', detail: out.slice(0, 400) } as Partial<ChatItem>);
    return out;
  } catch (e) {
    host.updateLast({ status: 'error', detail: e instanceof Error ? e.message : String(e) } as Partial<ChatItem>);
    throw e;
  }
}
