import { toolSummary, type AgentHost, type ChatItem } from './agent';
import { buildSystem, STATIC_PROMPT } from './systemPrompt';
import { AGENT_TOOLS, executeTool } from './tools';

/**
 * When bionic is published as a page on claude.ai, the page can ask Claude on
 * the visitor's own account: a full agent with no API key to paste. The host
 * offers one function, `sample`, which can call this page's tools.
 */
interface SampleTool {
  name: string;
  description: string;
  inputSchema?: unknown;
  execute(input: Record<string, unknown>): Promise<unknown>;
}
interface SampleFn {
  (
    input: { role: 'user' | 'assistant'; content: string }[],
    options: { tools?: SampleTool[]; signal?: AbortSignal; cache?: false; onText?: (u: { text: string; delta: string }) => void },
  ): Promise<{ text: string; truncated: boolean }>;
  json<T>(input: { role: 'user' | 'assistant'; content: string }[], options: { signal?: AbortSignal; cache?: false }): Promise<T>;
  limits(): Promise<{ tools?: { maxCount: number } }>;
}
export interface HostClaude {
  sample: SampleFn;
  /** Some viewers, such as a phone app, can ask Claude but not lend it this page's tools. */
  tools: boolean;
}
interface ClaudeGlobal {
  use(name: string): Promise<unknown>;
}

let samplePromise: Promise<HostClaude | null> | null = null;

/** Resolves the host's Claude, or null when this page is not running inside one. */
export function hostClaude(): Promise<HostClaude | null> {
  if (!samplePromise) {
    const claude = (globalThis as { claude?: ClaudeGlobal }).claude;
    samplePromise = claude
      ? claude
          .use('sample')
          .then(async (fn) => {
            const sample = fn as SampleFn | null;
            if (!sample) return null;
            const limits = await sample.limits().catch(() => null);
            return { sample, tools: Boolean(limits?.tools) };
          })
          .catch(() => null)
      : Promise.resolve(null);
  }
  return samplePromise;
}

const turns: { role: 'user' | 'assistant'; content: string }[] = [];

export function resetHostConversation(): void {
  turns.length = 0;
}

const FAILURES: Record<string, string> = {
  not_granted: 'Claude was not allowed on this page, so the built-in guide will answer instead.',
  sampling_disabled: 'Claude is not available on this account. The built-in guide still works.',
  rate_limited: 'Claude is at its usage limit for now. Try again later, or use the built-in guide.',
  session_expired: 'Your Claude session ended. Sign in again and retry.',
  refused: 'Claude declined this request.',
  invalid_json: "Claude's answer could not be read. Try again, or ask for one thing at a time.",
};

const MAX_STEPS = 12;

interface Step {
  say?: string;
  calls?: { tool: string; input?: Record<string, unknown> }[];
}

/**
 * The same agent where the viewer has no tool support: Claude answers each
 * round with the steps it wants as JSON, this page does them, and the results
 * go into the next round.
 */
async function runBySteps(sample: SampleFn, opening: string, userText: string, host: AgentHost, signal: AbortSignal): Promise<string> {
  const tools = AGENT_TOOLS.filter((t) => t.name !== 'save_part').map((t) => ({ name: t.name, description: t.description, input: t.input_schema }));
  const protocol =
    'You act by replying with one JSON object and nothing else: {"say": "words for the user", "calls": [{"tool": "name", "input": {}}]}. ' +
    'The page runs the calls in order and shows you the results. Leave "calls" empty when you are done; "say" is then your final answer. ' +
    `The tools:\n${JSON.stringify(tools)}`;
  const talk: { role: 'user' | 'assistant'; content: string }[] = [
    { role: 'user', content: `${opening}\n\n${protocol}` },
    ...turns.slice(-12),
    { role: 'user', content: userText },
  ];
  let said = '';
  for (let n = 0; n < MAX_STEPS; n++) {
    const step = await sample.json<Step>(talk, { signal, cache: false });
    if (typeof step.say === 'string' && step.say.trim()) {
      said = step.say.trim();
      host.emit({ kind: 'assistant', text: said });
    }
    const calls = Array.isArray(step.calls) ? step.calls : [];
    if (calls.length === 0) return said;
    const results: string[] = [];
    for (const c of calls) {
      if (signal.aborted) throw Object.assign(new Error('stopped'), { code: 'cancelled' });
      const input = c.input ?? {};
      host.emit({ kind: 'tool', tool: c.tool, summary: toolSummary(c.tool, input), status: 'running' });
      try {
        const out = await executeTool(c.tool, input, host);
        host.updateLast({ status: 'ok', detail: out.slice(0, 400) });
        results.push(`${c.tool}: ${out.slice(0, 20_000)}`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        host.updateLast({ status: 'error', detail: message });
        results.push(`${c.tool} failed: ${message}`);
      }
    }
    talk.push({ role: 'assistant', content: JSON.stringify(step) }, { role: 'user', content: `Results from the page, not from the user:\n${results.join('\n')}` });
  }
  host.emit({ kind: 'system', text: `Stopped after ${MAX_STEPS} steps. Ask again to carry on.` });
  return said;
}

export async function runHostTurn(userText: string, host: AgentHost, signal: AbortSignal): Promise<{ granted: boolean }> {
  const claude = await hostClaude();
  if (!claude) return { granted: false };
  const { sample } = claude;
  const { files, info } = host.getState();
  const workspace = buildSystem(files, info)[1].text;

  const opening = `${STATIC_PROMPT}\n\nWeb search and save_part are not available here.\n\n${workspace}`;

  let bubbleStart = 0;
  let open = false;
  const show = (text: string) => {
    const visible = text.slice(bubbleStart).trim();
    if (!visible) return;
    if (open) host.updateLast({ text: visible } as Partial<ChatItem>);
    else host.emit({ kind: 'assistant', text: visible });
    open = true;
  };
  let written = '';

  const tools: SampleTool[] = AGENT_TOOLS.filter((t) => t.name !== 'save_part').map((t) => ({
    name: t.name,
    // The host allows 1 KB of UTF-8.
    description: new TextDecoder().decode(new TextEncoder().encode(t.description ?? '').slice(0, 1000)),
    inputSchema: t.input_schema,
    execute: async (input) => {
      if (signal.aborted) throw new Error('stopped');
      // Text after a tool call belongs in its own bubble.
      bubbleStart = written.length;
      open = false;
      host.emit({ kind: 'tool', tool: t.name, summary: toolSummary(t.name, input ?? {}), status: 'running' });
      try {
        const out = await executeTool(t.name, input ?? {}, host);
        host.updateLast({ status: 'ok', detail: out.slice(0, 400) });
        return out.length > 30_000 ? out.slice(0, 30_000) : out;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        host.updateLast({ status: 'error', detail: message });
        throw new Error(message);
      }
    },
  }));

  try {
    if (!claude.tools) {
      const text = await runBySteps(sample, opening, userText, host, signal);
      turns.push({ role: 'user', content: userText }, { role: 'assistant', content: text || 'Done.' });
      return { granted: true };
    }
    const { text, truncated } = await sample(
      [
        { role: 'user', content: opening },
        ...turns.slice(-12),
        { role: 'user', content: userText },
      ],
      {
        tools,
        signal,
        cache: false,
        onText: ({ text: all }) => {
          written = all;
          show(all);
        },
      },
    );
    show(text);
    turns.push({ role: 'user', content: userText }, { role: 'assistant', content: text });
    if (truncated) host.emit({ kind: 'system', text: 'The answer was cut short. Ask for the rest, or for one thing at a time.' });
    return { granted: true };
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (code === 'cancelled' || signal.aborted) host.emit({ kind: 'system', text: 'Stopped.' });
    else host.emit({ kind: 'system', text: FAILURES[code] ?? 'Claude could not be reached. Try again.' });
    return { granted: !['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled'].includes(code) };
  }
}
