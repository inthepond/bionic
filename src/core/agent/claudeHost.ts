import type { AgentHost, ChatItem } from './agent';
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
  limits(): Promise<{ tools?: { maxCount: number } }>;
}
interface ClaudeGlobal {
  use(name: string): Promise<unknown>;
}

let samplePromise: Promise<SampleFn | null> | null = null;

/** Resolves the host's Claude, or null when this page is not running inside one. */
export function hostClaude(): Promise<SampleFn | null> {
  if (!samplePromise) {
    const claude = (globalThis as { claude?: ClaudeGlobal }).claude;
    samplePromise = claude
      ? claude
          .use('sample')
          .then(async (fn) => {
            const sample = fn as SampleFn | null;
            if (!sample) return null;
            const limits = await sample.limits().catch(() => null);
            return limits?.tools ? sample : null;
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
};

export async function runHostTurn(userText: string, host: AgentHost, signal: AbortSignal): Promise<{ granted: boolean }> {
  const sample = await hostClaude();
  if (!sample) return { granted: false };
  const { files, info } = host.getState();
  const workspace = buildSystem(files, info)[1].text;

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
    description: (t.description ?? '').slice(0, 1000),
    inputSchema: t.input_schema,
    execute: async (input) => {
      if (signal.aborted) throw new Error('stopped');
      // Text after a tool call belongs in its own bubble.
      bubbleStart = written.length;
      open = false;
      host.emit({ kind: 'tool', tool: t.name, summary: '', status: 'running' });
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
    const { text, truncated } = await sample(
      [
        { role: 'user', content: `${STATIC_PROMPT}\n\nWeb search and save_part are not available here.\n\n${workspace}` },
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
