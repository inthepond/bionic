import { toolSummary, type AgentHost, type ChatItem } from './agent';
import { chatgptRequest } from './localHost';
import { buildSystem, STATIC_PROMPT } from './systemPrompt';
import { AGENT_TOOLS, executeTool } from './tools';

/**
 * The agent on the user's ChatGPT plan. Same tools and prompt as every other
 * agent here; requests go through the local host, which holds the sign-in.
 * OpenAI stores nothing for these requests, so each one carries the history.
 */
type Item = Record<string, unknown> & { type?: string };
interface FunctionCall extends Item {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}
interface ApiError {
  code?: string;
  message?: string;
  param?: string;
}

const MAX_ITERATIONS = 24;
const REASONING = 'reasoning.encrypted_content';

let history: Item[] = [];
/** False once this account or model has said it can't carry its reasoning over. */
let keepReasoning = true;

export function resetChatgptConversation(): void {
  history = [];
}

class PlanError extends Error {
  constructor(readonly detail: ApiError, readonly status: number) {
    super(detail.message ?? 'ChatGPT could not answer.');
  }
}

const WORDS: Record<string, string> = {
  subscription_sharing_usage_limit_exceeded: "Usage limit reached. Review your plan or Bionic's limit in ChatGPT settings.",
  subscription_sharing_user_not_eligible: 'Your ChatGPT plan or workspace does not allow use in other apps. The built-in guide still works.',
  subscription_sharing_usage_unavailable: 'ChatGPT could not check your usage just now. Try again in a minute.',
  subscription_sharing_user_unavailable: 'ChatGPT is having trouble with your account just now. Try again in a minute.',
  signed_out: 'Your ChatGPT sign-in has ended. Press Change below to sign in again.',
  no_plan_permission: 'Bionic is signed in but not allowed to use your ChatGPT plan. Press Change below and sign in again to allow it.',
  offline: 'Could not reach ChatGPT. Check your connection and try again.',
};

/** Reads one streamed response to its end. Only `response.completed` counts as success. */
export async function readResponse(body: ReadableStream<Uint8Array>, onText: (whole: string) => void): Promise<Item[]> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  const done: Item[] = [];
  let buffer = '';
  let text = '';
  const handle = (chunk: string): Item[] | null => {
    const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') return null;
    const e = JSON.parse(data) as { type: string; delta?: string; item?: Item; response?: { output?: Item[]; error?: ApiError; incomplete_details?: { reason?: string } } } & ApiError;
    switch (e.type) {
      case 'response.output_text.delta':
        text += e.delta ?? '';
        onText(text);
        return null;
      case 'response.output_item.done':
        if (e.item) done.push(e.item);
        if (e.item?.type === 'message') text = '';
        return null;
      case 'response.completed':
        return e.response?.output?.length ? e.response.output : done;
      case 'response.failed':
        throw new PlanError(e.response?.error ?? {}, 200);
      case 'response.incomplete':
        throw new PlanError({ code: 'incomplete', message: 'The answer was cut short. Ask for one thing at a time.' }, 200);
      case 'error':
        throw new PlanError({ code: e.code, message: e.message }, 200);
      default:
        return null;
    }
  };
  for (;;) {
    const { value, done: ended } = await reader.read();
    buffer += value ?? '';
    const chunks = buffer.replace(/\r\n/g, '\n').split('\n\n');
    buffer = ended ? '' : (chunks.pop() ?? '');
    for (const c of chunks) {
      const output = handle(c);
      if (output) return output;
    }
    if (ended) throw new PlanError({ code: 'cut_off', message: 'The connection to ChatGPT ended early. Try again.' }, 200);
  }
}

async function ask(model: string, host: AgentHost, signal: AbortSignal, onText: (whole: string) => void): Promise<Item[]> {
  for (let attempt = 0; ; attempt++) {
    const { files, info } = host.getState();
    const res = await chatgptRequest(
      {
        model,
        instructions: `${STATIC_PROMPT}\n\nWeb search and save_part are not available here.\n\n${buildSystem(files, info)[1].text}`,
        input: keepReasoning ? history : history.filter((i) => i.type !== 'reasoning'),
        tools: AGENT_TOOLS.filter((t) => t.name !== 'save_part').map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })),
        ...(keepReasoning ? { include: [REASONING] } : {}),
      },
      signal,
    );
    if (res.ok && res.body) return readResponse(res.body, onText);
    const error = ((await res.json().catch(() => ({}))) as { error?: ApiError }).error ?? {};
    // Not every model carries reasoning over; the conversation works without it.
    if (res.status === 400 && keepReasoning && (String(error.param).startsWith('include') || String(error.message).includes('reasoning'))) {
      keepReasoning = false;
      continue;
    }
    if (res.status === 503 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
      continue;
    }
    throw new PlanError(error, res.status);
  }
}

export async function runChatgptTurn(userText: string, model: string, host: AgentHost, signal: AbortSignal): Promise<void> {
  const start = history.length;
  history.push({ role: 'user', content: [{ type: 'input_text', text: userText }] });
  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      let open = false;
      let shown = '';
      const output = await ask(model, host, signal, (whole) => {
        if (!whole.trim()) return;
        // A second message in one answer starts again from nothing.
        if (whole.length < shown.length) open = false;
        shown = whole;
        if (open) host.updateLast({ text: whole } as Partial<ChatItem>);
        else host.emit({ kind: 'assistant', text: whole });
        open = true;
      });
      history.push(...output);
      const calls = output.filter((o): o is FunctionCall => o.type === 'function_call');
      if (calls.length === 0) return;
      for (const call of calls) {
        if (signal.aborted) throw new DOMException('stopped', 'AbortError');
        let input: Record<string, unknown> = {};
        let result: string;
        try {
          input = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
          host.emit({ kind: 'tool', tool: call.name, summary: toolSummary(call.name, input), status: 'running' });
          result = await executeTool(call.name, input, host);
          host.updateLast({ status: 'ok', detail: result.slice(0, 400) } as Partial<ChatItem>);
        } catch (e) {
          result = `Error: ${e instanceof Error ? e.message : String(e)}`;
          host.updateLast({ status: 'error', detail: result.slice(7) } as Partial<ChatItem>);
        }
        history.push({ type: 'function_call_output', call_id: call.call_id, output: result });
      }
    }
    host.emit({ kind: 'system', text: `Stopped after ${MAX_ITERATIONS} steps. Ask again to carry on.` });
  } catch (e) {
    // A half-finished turn would confuse the next one. Changes already made stay, and Undo covers them.
    history.length = start;
    if (signal.aborted) host.emit({ kind: 'system', text: 'Stopped.' });
    else if (e instanceof PlanError) host.emit({ kind: 'system', text: WORDS[e.detail.code ?? ''] ?? e.message });
    else host.emit({ kind: 'system', text: 'Bionic on this computer stopped answering. Start it again and reload this page.' });
  }
}
