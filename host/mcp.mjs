// Bionic as an MCP server: Claude, Codex or any other AI app that speaks MCP
// drives the Bionic window on the same computer. The AI runs in the user's own
// app on the user's own plan; Bionic never sees an account.
//
// One JSON message per line on stdin and stdout, as the protocol asks. Nothing
// else may be printed to stdout.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DEFAULT_PORT, bridgeSecret, findHost, startHost } from './server.mjs';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const { instructions, tools } = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url), 'utf8'));

export async function runMcp({ port = DEFAULT_PORT, version = '0', dist, input = process.stdin, output = process.stdout } = {}) {
  const me = randomUUID();
  const log = (m) => process.stderr.write(`[bionic] ${m}\n`);
  let name = 'an AI app';
  let host = null;
  let linking = null;

  const post = (path, body) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bionic-secret': bridgeSecret() }, body: JSON.stringify(body) }).then((r) => r.json());

  /** Uses the Bionic that is already running, or becomes it. */
  function link() {
    linking ??= (async () => {
      if (!host && !(await findHost(port))) {
        try {
          host = await startHost({ port, dist, version, log });
          log(`ready on ${host.url}`);
        } catch (e) {
          // Two apps can start at the same moment; the loser uses the winner's.
          if (e.code !== 'EADDRINUSE' || !(await findHost(port))) throw new Error(`Bionic could not start on port ${port}: ${e.message}`);
        }
      }
      await post('/bridge/client', { id: me, name });
    })().finally(() => {
      linking = null;
    });
    return linking;
  }

  const reply = (id, result) => output.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  const refuse = (id, code, message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);

  async function callTool({ name: tool, arguments: args = {} }) {
    await link();
    const r = await post('/bridge/call', { tool, input: args, from: name });
    if (!r.ok) return { content: [{ type: 'text', text: r.error }], isError: true };
    if (r.result?.image) {
      const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/s.exec(r.result.image) ?? [];
      return { content: [{ type: 'image', mimeType, data }, ...(r.result.text ? [{ type: 'text', text: r.result.text }] : [])] };
    }
    return { content: [{ type: 'text', text: typeof r.result === 'string' ? r.result : JSON.stringify(r.result) }] };
  }

  async function handle(msg) {
    const { id, method, params = {} } = msg;
    if (id === undefined) return; // notifications need no answer
    switch (method) {
      case 'initialize':
        name = String(params.clientInfo?.title ?? params.clientInfo?.name ?? name);
        reply(id, {
          protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'bionic', title: 'Bionic', version },
          instructions,
        });
        // Being ready early means an open window can say who is connected.
        link().catch((e) => log(e.message));
        return;
      case 'ping':
        return reply(id, {});
      case 'tools/list':
        return reply(id, { tools });
      case 'tools/call':
        if (!tools.some((t) => t.name === params.name)) return refuse(id, -32602, `unknown tool: ${params.name}`);
        try {
          return reply(id, await callTool(params));
        } catch (e) {
          return reply(id, { content: [{ type: 'text', text: e.message }], isError: true });
        }
      default:
        return refuse(id, -32601, `unknown method: ${method}`);
    }
  }

  const lines = createInterface({ input });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } })}\n`);
    }
    for (const m of [msg].flat()) handle(m).catch((e) => log(e.message));
  });
  await new Promise((r) => lines.once('close', r));
  await post('/bridge/client', { id: me, name: null }).catch(() => {});
  await host?.close();
}
