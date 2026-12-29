import Anthropic from '@anthropic-ai/sdk';
import { AGENT_TOOLS, executeTool, type ToolContext } from './tools';
import { buildSystem } from './systemPrompt';

export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; tool: string; summary: string; status: 'running' | 'ok' | 'error'; detail?: string }
  | { kind: 'system'; text: string };

/** Friendly names for tool chips; the raw name stays in the tooltip. */
export const TOOL_LABELS: Record<string, string> = {
  edit_file: 'Edit script',
  edit_robot_model: 'Edit robot',
  run_sim: 'Run',
  read_telemetry: 'Read results',
  query_robot: 'Look at robot',
  save_part: 'Add to catalogue',
  create_robot: 'Create robot',
  choose_part: 'Choose part',
  design_part: 'Design part',
  set_sourcing: 'Update list',
  edit_environment: 'Set the scene',
  check_robot: 'Check',
  web_search: 'Search the web',
};

export interface AgentHost extends ToolContext {
  emit: (item: ChatItem) => void;
  updateLast: (patch: Partial<ChatItem>) => void;
}

const MAX_ITERATIONS = 24;
const MAX_WEB_SEARCHES = 5;

/**
 * Server-side web search executes on Anthropic's infrastructure (billed per
 * search to the user's key); the newer dynamic-filtering variant needs a
 * 4.6+/Sonnet-5/Opus-4.7+ model, older models get the basic one.
 */
function webSearchToolFor(model: string): Anthropic.ToolUnion {
  const modern =
    /^claude-(opus-4-[6-9]|sonnet-4-6|sonnet-5|fable|mythos)/.test(model);
  return modern
    ? { type: 'web_search_20260209', name: 'web_search', max_uses: MAX_WEB_SEARCHES }
    : { type: 'web_search_20250305', name: 'web_search', max_uses: MAX_WEB_SEARCHES };
}

// Conversation history lives for the session; checkpoint restores annotate it
// rather than rewriting it.
let conversation: Anthropic.MessageParam[] = [];
let activeAbort: AbortController | null = null;

export function abortAgentTurn(): void {
  activeAbort?.abort();
}

export function resetConversation(): void {
  conversation = [];
}

export function toolSummary(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'edit_file':
      return String(input.path ?? '');
    case 'edit_robot_model':
      return typeof input.mjcf === 'string' ? 'rewrite robot.xml' : 'patch robot.xml';
    case 'run_sim':
      return `${Number(input.seconds) || 0}s`;
    case 'read_telemetry':
      return Array.isArray(input.signals) ? input.signals.join(', ') : 'summary';
    case 'save_part':
      return String((input.record as { id?: unknown } | undefined)?.id ?? '');
    case 'create_robot':
      return String(input.family ?? '');
    case 'choose_part':
      return `${String(input.slot ?? '')}: ${String(input.part_id ?? 'none')}`;
    case 'design_part':
      return String(input.name ?? input.id ?? input.template ?? '');
    case 'set_sourcing':
      return String(input.slot ?? '');
    case 'edit_environment': {
      const named = (x: unknown, key: string) => (Array.isArray(x) ? x.map((o) => String((o as Record<string, unknown> | null)?.[key] ?? '')).join(', ') : '');
      const added = named(input.add, 'shape');
      const changed = named(input.change, 'name');
      return [
        typeof input.preset === 'string' ? input.preset.replace(/-/g, ' ') : '',
        typeof input.mjcf === 'string' ? 'rewrite scene.xml' : '',
        Array.isArray(input.remove) && input.remove.length ? `remove ${input.remove.join(', ')}` : '',
        changed && `change ${changed}`,
        added && `add ${added}`,
      ].filter(Boolean).join('; ');
    }
    default:
      return '';
  }
}

export async function runAgentTurn(userText: string, host: AgentHost): Promise<void> {
  const { apiKey, model } = host.getState();
  // BYOK, browser-direct: the SDK sets anthropic-dangerous-direct-browser-access.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  activeAbort = new AbortController();

  const turnStart = conversation.length;
  conversation.push({ role: 'user', content: userText });

  try {
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      const { files, info } = host.getState();
      const stream = client.messages.stream(
        {
          model,
          max_tokens: 64000,
          thinking: { type: 'adaptive' },
          system: buildSystem(files, info),
          tools: [...AGENT_TOOLS, webSearchToolFor(model)],
          messages: conversation,
        },
        { signal: activeAbort.signal },
      );

      // Text streams into one chat bubble per text block; the bubble is opened
      // lazily on the first non-whitespace delta so blank blocks emit nothing.
      let textOpen = false;
      let lastSearchQuery = '';
      stream.on('text', (_delta, snapshot) => {
        if (!snapshot.trim()) return;
        if (textOpen) {
          host.updateLast({ text: snapshot } as Partial<ChatItem>);
        } else {
          host.emit({ kind: 'assistant', text: snapshot });
          textOpen = true;
        }
      });
      // Fires once per completed content block, in block order.
      stream.on('contentBlock', (block) => {
        if (block.type === 'text') {
          textOpen = false;
        } else if (block.type === 'server_tool_use') {
          // Executed server-side; render the call so the user sees the search.
          lastSearchQuery = String((block.input as { query?: unknown } | null)?.query ?? '');
          host.emit({ kind: 'tool', tool: block.name, summary: lastSearchQuery, status: 'running' });
        } else if (block.type === 'web_search_tool_result') {
          if (Array.isArray(block.content)) {
            host.updateLast({
              status: 'ok',
              summary: `${lastSearchQuery} (${block.content.length} results)`,
            } as Partial<ChatItem>);
          } else {
            host.updateLast({ status: 'error', detail: block.content.error_code } as Partial<ChatItem>);
          }
        }
      });

      const response = await stream.finalMessage();

      // Echo the full content (including thinking blocks) back into history.
      conversation.push({ role: 'assistant', content: response.content });

      if (response.stop_reason === 'refusal') {
        host.emit({ kind: 'system', text: 'the model declined this request' });
        return;
      }

      // The API pauses long server-tool turns; resend the conversation as-is.
      if (response.stop_reason === 'pause_turn') continue;

      const toolUses = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      if (response.stop_reason !== 'tool_use' || toolUses.length === 0) return;

      // All results for one assistant turn go back in a single user message.
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const use of toolUses) {
        const input = (use.input ?? {}) as Record<string, unknown>;
        host.emit({ kind: 'tool', tool: use.name, summary: toolSummary(use.name, input), status: 'running' });
        try {
          const result = await executeTool(use.name, input, host);
          host.updateLast({ status: 'ok', detail: result.slice(0, 400) } as Partial<ChatItem>);
          results.push({ type: 'tool_result', tool_use_id: use.id, content: result });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          host.updateLast({ status: 'error', detail: message } as Partial<ChatItem>);
          results.push({ type: 'tool_result', tool_use_id: use.id, content: message, is_error: true });
        }
      }
      conversation.push({ role: 'user', content: results });
    }
    host.emit({ kind: 'system', text: `stopped after ${MAX_ITERATIONS} tool iterations` });
  } catch (e) {
    // Truncate the failed turn wholesale: a dangling tool_use without its
    // tool_result would 400 the next request. File edits made this turn
    // persist; the checkpoint from sendChat can roll them back.
    conversation.length = turnStart;
    if (e instanceof Anthropic.APIUserAbortError) {
      host.emit({ kind: 'system', text: 'stopped' });
    } else if (e instanceof Anthropic.AuthenticationError) {
      host.emit({ kind: 'system', text: 'authentication failed — check your API key in settings' });
    } else if (e instanceof Anthropic.RateLimitError) {
      host.emit({ kind: 'system', text: 'rate limited — wait a moment and try again' });
    } else if (e instanceof Anthropic.APIError) {
      host.emit({ kind: 'system', text: `API error ${e.status ?? ''}: ${e.message}` });
    } else {
      host.emit({ kind: 'system', text: `error: ${e instanceof Error ? e.message : String(e)}` });
    }
  } finally {
    activeAbort = null;
  }
}
