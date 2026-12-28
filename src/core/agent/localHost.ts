/**
 * The page's side of host/server.mjs, for when Bionic runs on the user's own
 * computer. It carries two things: requests that go to the user's ChatGPT
 * plan, and tool calls that come from another AI app (Claude, Codex) driving
 * this window. On an ordinary website there is no host and this stays quiet.
 */
export interface LocalStatus {
  /** Version of the host. */
  bionic: string;
  chatgpt: { signedIn: boolean; email: string; plan: boolean };
  /** Names of the AI apps connected right now. */
  clients: string[];
  /** Path of the command to give to an AI app. */
  script: string;
}

export interface RemoteCall {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  from: string;
}

const pageId = Math.random().toString(36).slice(2);

const post = (path: string, body: unknown): Promise<Response> =>
  fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function answer<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message ?? 'Bionic on this computer did not answer.');
  return body;
}

export const isLocalPage = (): boolean => typeof location !== 'undefined' && /^(127\.0\.0\.1|localhost)$/.test(location.hostname);

export async function connectLocalHost(on: { status: (s: LocalStatus | null) => void; call: (c: RemoteCall) => Promise<unknown> }): Promise<void> {
  if (!isLocalPage() || typeof EventSource === 'undefined') return;
  const hello = await fetch('/bridge/hello').then((r) => (r.headers.get('content-type')?.includes('json') ? r.json() : null)).catch(() => null) as LocalStatus | null;
  if (!hello || typeof hello.bionic !== 'string') return;

  const events = new EventSource(`/bridge/events?page=${pageId}`);
  events.addEventListener('status', (e) => on.status(JSON.parse((e as MessageEvent<string>).data) as LocalStatus));
  events.addEventListener('call', (e) => {
    const call = JSON.parse((e as MessageEvent<string>).data) as RemoteCall;
    void post('/bridge/taken', { id: call.id }).catch(() => {});
    on.call(call).then(
      (result) => void post('/bridge/result', { id: call.id, ok: true, result }),
      (err: unknown) => void post('/bridge/result', { id: call.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
  });
  // EventSource reconnects by itself; until then nothing here works.
  events.onerror = () => on.status(null);
  addEventListener('focus', () => void post('/bridge/focus', { page: pageId }).catch(() => {}));
}

export async function chatgptSignIn(otherAccount = false): Promise<string> {
  return (await answer<{ url: string }>(await post('/chatgpt/sign-in', { otherAccount }))).url;
}

export async function chatgptSignOut(): Promise<boolean> {
  return (await answer<{ revoked: boolean }>(await post('/chatgpt/sign-out', {}))).revoked;
}

export async function chatgptModels(): Promise<{ id: string; name: string }[]> {
  return (await answer<{ models: { id: string; name: string }[] }>(await fetch('/chatgpt/models'))).models;
}

export function chatgptRequest(body: unknown, signal: AbortSignal): Promise<Response> {
  return fetch('/chatgpt/responses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
}
