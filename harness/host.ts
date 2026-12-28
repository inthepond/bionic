/**
 * Bionic on the user's own computer, end to end: signing in to a ChatGPT plan
 * against a stand-in for OpenAI that enforces the documented rules, and an AI
 * app driving the real window over MCP with the official client library.
 *
 *   npm run build && npm run test:host
 */
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium, type Browser, type Page } from 'playwright-core';
import { MCP_INSTRUCTIONS, mcpToolList } from '../src/core/agent/remote';
// @ts-expect-error plain JavaScript, so it runs without a build
import { bridgeSecret, startHost } from '../host/server.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const home = mkdtempSync(join(tmpdir(), 'bionic-host-'));
process.env.BIONIC_HOME = home;
process.env.BIONIC_NO_BROWSER = '1';

let failures = 0;
let passed = 0;
function ok(cond: unknown, what: string): void {
  if (cond) passed++;
  else {
    failures++;
    console.error(`  FAIL ${what}`);
  }
}
async function section(name: string, fn: () => Promise<void> | void): Promise<void> {
  const before = failures;
  const t = Date.now();
  try {
    await fn();
  } catch (e) {
    failures++;
    console.error(`  FAIL ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
  console.log(`${failures === before ? 'PASS' : 'FAIL'}  ${name}  (${((Date.now() - t) / 1000).toFixed(1)}s)`);
}

// --- a stand-in for OpenAI ----------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';

const fake = {
  base: '',
  subject: 'user_1',
  denied: false,
  withoutPlan: false,
  forge: false,
  refreshError: '',
  codes: new Map<string, URLSearchParams>(),
  refreshTokens: new Set<string>(),
  revoked: [] as string[],
  seen: [] as { authorize: URLSearchParams[]; refreshes: number }[],
  authorizes: [] as URLSearchParams[],
  refreshes: 0,
  requests: [] as Record<string, unknown>[],
  /** One scripted answer per request: SSE events, or an error status. */
  answers: [] as (object[] | { status: number; error: object })[],
};

function idToken(clientId: string, nonce: string): string {
  const part = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part({ iss: fake.base, aud: clientId, sub: fake.subject, email: `${fake.subject}@example.com`, nonce, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), fake.forge ? stranger.privateKey : privateKey).toString('base64url')}`;
}

const openaiServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  void (async () => {
    const url = new URL(req.url!, fake.base);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const json = (code: number, body: object) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/authorize') {
      const q = url.searchParams;
      fake.authorizes.push(q);
      const back = new URL(q.get('redirect_uri')!);
      back.searchParams.set('state', q.get('state')!);
      if (fake.denied) back.searchParams.set('error', 'access_denied');
      else {
        const code = randomUUID();
        const fresh = q.get('client_id') === 'dynamic_agent_client';
        const clientId = fresh ? `oaiapp_${randomUUID().slice(0, 8)}` : q.get('client_id')!;
        q.set('issued', clientId);
        fake.codes.set(code, q);
        back.searchParams.set('code', code);
        back.searchParams.set('scope', SCOPE);
        if (fresh) back.searchParams.set('client_id', clientId);
      }
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (url.pathname === '/token') {
      const f = new URLSearchParams(text);
      if (f.get('resource') !== `${fake.base}/v1`) return json(400, { error: 'invalid_target' });
      const grant = (nonce?: string, clientId = f.get('client_id')!) => {
        const refresh = `rt_${randomUUID()}`;
        fake.refreshTokens.add(refresh);
        json(200, {
          access_token: `at_${randomUUID()}`, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600,
          scope: fake.withoutPlan ? 'openid profile email' : SCOPE, ...(nonce ? { id_token: idToken(clientId, nonce) } : {}),
        });
      };
      if (f.get('grant_type') === 'authorization_code') {
        const q = fake.codes.get(f.get('code')!);
        fake.codes.delete(f.get('code')!);
        const challenge = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        if (!q || q.get('code_challenge') !== challenge || q.get('issued') !== f.get('client_id') || q.get('redirect_uri') !== f.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
        return grant(q.get('nonce')!);
      }
      fake.refreshes++;
      if (fake.refreshError) return json(400, { error: fake.refreshError });
      // Each refresh token works once, like the real ones.
      if (!fake.refreshTokens.delete(f.get('refresh_token')!)) return json(400, { error: 'refresh_token_reused' });
      return grant();
    }
    if (url.pathname === '/revoke') {
      fake.revoked.push(new URLSearchParams(text).get('token')!);
      res.writeHead(200);
      return res.end();
    }
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] });
    if (!req.headers.authorization?.startsWith('Bearer at_')) return json(401, { error: { code: 'subscription_sharing_invalid_user' } });
    if (url.pathname === '/v1/models') return json(200, { models: [{ slug: 'hidden-1', display_name: 'Hidden', visibility: 'hide' }, { slug: 'model-a', display_name: 'Model A', visibility: 'list' }, { slug: 'model-b', display_name: 'Model B', visibility: 'list' }] });
    if (url.pathname === '/v1/responses') {
      const body = JSON.parse(text) as Record<string, unknown>;
      fake.requests.push(body);
      const banned = ['background', 'conversation', 'max_output_tokens', 'metadata', 'temperature', 'top_p', 'truncation', 'user', 'previous_response_id'];
      const bad = body.store !== false ? 'store' : body.stream !== true ? 'stream' : !Array.isArray(body.input) ? 'input' : banned.find((k) => k in body);
      if (bad) return json(400, { error: { code: 'subscription_sharing_unsupported_capability', param: bad } });
      const a = fake.answers.shift() ?? { status: 500, error: { code: 'no_script' } };
      if (!Array.isArray(a)) return json(a.status, { error: a.error });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of a) res.write(`event: x\ndata: ${JSON.stringify(e)}\n\n`);
      return res.end();
    }
    json(404, {});
  })();
});
await new Promise<void>((r) => openaiServer.listen(0, '127.0.0.1', () => r()));
fake.base = `http://127.0.0.1:${(openaiServer.address() as AddressInfo).port}`;
const openai = { issuer: fake.base, authorize: `${fake.base}/authorize`, token: `${fake.base}/token`, revoke: `${fake.base}/revoke`, jwks: `${fake.base}/jwks`, api: `${fake.base}/v1` };

const say = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const callTool = (name: string, args: object) => ({ type: 'function_call', call_id: `c_${randomUUID().slice(0, 6)}`, name, arguments: JSON.stringify(args) });
const answer = (...items: object[]) => [
  ...items.flatMap((i) => [
    ...((i as { content?: { text: string }[] }).content?.[0].text.match(/.{1,9}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.output_item.done', item: i },
  ]),
  { type: 'response.completed', response: { output: items } },
];

// -----------------------------------------------------------------------------
await section('the tool list AI apps read is up to date', () => {
  const saved = JSON.parse(readFileSync(join(root, 'host', 'tools.json'), 'utf8')) as object;
  ok(JSON.stringify(saved) === JSON.stringify({ instructions: MCP_INSTRUCTIONS, tools: mcpToolList() }), 'host/tools.json matches the code (npm run host:tools)');
  ok(Buffer.byteLength(MCP_INSTRUCTIONS) < 2048, 'instructions fit the 2 KB some apps keep');
});

ok(existsSync(join(root, 'dist', 'index.html')), 'the app is built (npm run build)');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let host: any = await startHost({ port: 0, openai, version: 'test' });
const same = { origin: host.url.slice(0, -1), 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
/** fetch() refuses to send some headers an attacker's browser would, so speak HTTP directly. */
const raw = (path: string, headers: Record<string, string>, method = 'GET', body = '') =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: host.port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, text }));
    });
    r.on('error', reject);
    r.end(body);
  });
const post = (path: string, body: object = {}) => raw(path, same, 'POST', JSON.stringify(body));
const signIn = async (other = false) => {
  const { url } = JSON.parse((await post('/chatgpt/sign-in', { otherAccount: other })).text) as { url: string };
  return (await fetch(url)).text(); // follows the redirect back to the callback
};
const status = async () => (JSON.parse((await raw('/bridge/hello', { 'x-bionic-secret': bridgeSecret() })).text) as { chatgpt: { signedIn: boolean; email: string; plan: boolean } }).chatgpt;
const saved = () => JSON.parse(readFileSync(join(home, 'chatgpt.json'), 'utf8'));

await section('other websites and programs are kept out', async () => {
  const evil = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' };
  ok((await raw('/chatgpt/responses', evil, 'POST', '{}')).status === 403, 'a website cannot spend the plan');
  ok((await raw('/chatgpt/sign-in', evil, 'POST', '{}')).status === 403, 'a website cannot start a sign-in');
  ok((await raw('/bridge/events', evil)).status === 403, 'a website cannot pose as the Bionic window');
  ok((await raw('/bridge/call', evil, 'POST', '{"tool":"query_robot"}')).status === 403, 'a website cannot call tools');
  ok((await raw('/bridge/call', { 'content-type': 'application/json', 'x-bionic-secret': 'x'.repeat(64) }, 'POST', '{}')).status === 403, 'nor can a program without the secret');
  ok((await raw('/bridge/hello', { host: 'evil.example' })).status === 403, 'a borrowed host name is refused');
  ok((await raw('/chatgpt/sign-in', { ...same, 'content-type': 'text/plain' }, 'POST', '{}')).status === 415, 'form-style posts are refused');
  ok(!(await raw('/bridge/hello', evil)).text.includes('chatgpt'), 'a website learns nothing about the account');
  ok((await raw('/..%2f..%2fpackage.json', {})).status === 404, 'files outside the app are not served');
  ok(readFileSync(join(root, 'host', 'server.mjs'), 'utf8').includes("listen(port, '127.0.0.1'"), 'only this computer can connect');
});

await section('signing in with a ChatGPT plan', async () => {
  ok((await post('/chatgpt/responses')).status === 401, 'no plan use before signing in');
  ok((await signIn()).includes('You are connected'), 'the callback says it worked');
  const q = fake.authorizes.at(-1)!;
  ok(q.get('client_id') === 'dynamic_agent_client' && q.get('agent_name_hint') === 'Bionic', 'first time, Bionic registers itself');
  ok(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(q.get('redirect_uri')!) && q.get('code_challenge_method') === 'S256' && /^urn:uuid:/.test(q.get('ext_agent_host_id')!), 'loopback address, PKCE and host id as documented');
  const s = await status();
  ok(s.signedIn && s.plan && s.email === 'user_1@example.com', 'the page learns who is signed in');
  ok(!JSON.stringify(await status()).includes('at_') && !(await raw('/bridge/hello', same)).text.includes('rt_'), 'and never sees a token');
  if (process.platform !== 'win32') ok((statSync(join(home, 'chatgpt.json')).mode & 0o777) === 0o600, 'the sign-in is readable by this user only');

  const clientId = saved().account.clientId;
  await signIn();
  const again = fake.authorizes.at(-1)!;
  ok(again.get('client_id') === clientId && !again.has('agent_name_hint') && again.get('login_hint') === 'user_1@example.com', 'next time it reuses its registration');
  ok(again.get('ext_agent_host_id') === q.get('ext_agent_host_id'), 'with the same host id');
});

await section('sign-ins that should not count', async () => {
  const before = readFileSync(join(home, 'chatgpt.json'), 'utf8');
  fake.denied = true;
  ok((await signIn()).includes('You chose not to connect'), 'declining is respected');
  fake.denied = false;
  fake.forge = true;
  ok((await signIn()).includes('could not be verified'), 'a forged identity is rejected');
  fake.forge = false;
  fake.subject = 'user_2';
  ok((await signIn()).includes('different ChatGPT account'), 'another account does not silently replace this one');
  ok((await raw('/auth/callback?code=x&state=made-up', {})).text.includes('not started by Bionic'), 'a made-up callback is rejected');
  ok(readFileSync(join(home, 'chatgpt.json'), 'utf8') === before, 'none of that changed the saved sign-in');
  ok((await signIn(true)).includes('You are connected') && (await status()).email === 'user_2@example.com', 'choosing another account works');
  fake.subject = 'user_1';
  await signIn(true);
});

await section('staying signed in, and signing out', async () => {
  const expire = () => {
    host.chatgpt.state.tokens.expiresAt = Date.now() + 1000;
  };
  expire();
  const first = saved().tokens;
  fake.refreshes = 0;
  const all = await Promise.all([1, 2, 3].map(() => raw('/chatgpt/models', same)));
  ok(all.every((r) => r.status === 200) && fake.refreshes === 1, `three requests at once refresh once (${fake.refreshes})`);
  ok(JSON.parse(all[0].text).models.map((m: { id: string }) => m.id).join() === 'model-a,model-b', 'only listed models are offered, in order');
  ok(saved().tokens.refresh !== first.refresh, 'the new refresh token replaces the old one');
  expire();
  fake.refreshError = 'refresh_token_expired';
  const ended = await raw('/chatgpt/models', same);
  ok(ended.status === 401 && ended.text.includes('Sign in again') && !(await status()).signedIn, 'an ended sign-in asks to sign in again');
  fake.refreshError = '';
  await signIn();
  const live = saved().tokens.refresh as string;
  ok((JSON.parse((await post('/chatgpt/sign-out')).text) as { revoked: boolean }).revoked && fake.revoked.includes(live), 'signing out tells OpenAI');
  ok(saved().tokens === null && saved().account.clientId && !saved().account.idToken, 'tokens are gone, the registration stays');
  fake.withoutPlan = true;
  ok((await signIn()).includes('Almost there') && !(await status()).plan, 'signing in without allowing plan use is noticed');
  ok((await post('/chatgpt/responses')).status === 403, 'and the plan is not used');
  fake.withoutPlan = false;
  await post('/chatgpt/sign-out');
});

// --- the real app in a real browser --------------------------------------------
const browser: Browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
/** With a request waiting, the window goes straight to the robot and skips the first screen. */
const openApp = async (url: string, firstScreen = true): Promise<Page> => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.on('pageerror', (e) => ok(false, `page error: ${e.message}`));
  await page.goto(url);
  await page.waitForSelector(firstScreen ? '.start h1' : '.start h1, .parts-head');
  return page;
};
const chat = async (page: Page, text: string) => {
  await page.fill('.chat-input input', text);
  await page.press('.chat-input input', 'Enter');
  await page.waitForSelector('.chat-input >> text=Send', { timeout: 60_000 });
  return page.innerText('.chat-body');
};

await section('building a robot on a ChatGPT plan', async () => {
  const page = await openApp(host.url);
  await page.click('.start-robot:has-text("Desk companion")');
  await page.waitForSelector('.checks', { timeout: 60_000 });
  await page.click('.chat-mode >> text=Use my AI plan');
  await page.click('label:has-text("Your ChatGPT plan")');
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('text=Continue with ChatGPT')]);
  await popup.waitForSelector('text=You are connected');
  await page.waitForSelector('text=Signed in as user_1@example.com');
  ok((await page.locator('.connect select option').allInnerTexts()).join() === 'Model A,Model B', 'the model list is offered');
  await page.click('.connect >> text=Done');
  ok((await page.innerText('.chat-mode')).includes('Using ChatGPT plan. Manage usage'), 'it says whose plan is used, with the usage link');

  fake.requests.length = 0;
  fake.answers = [
    answer({ type: 'reasoning', id: 'rs_1', encrypted_content: 'sealed' }, say('Building a rover.'), callTool('create_robot', { family: 'rover' }), callTool('check_robot', { seconds: 4 })),
    answer(say('Here is your rover. Every check passes.')),
  ];
  let body = await chat(page, 'make me something with wheels');
  ok(body.includes('Building a rover.') && body.includes('Here is your rover. Every check passes.'), 'both messages arrive whole');
  ok((await page.innerText('.parts-head')).includes('Rover'), 'the robot on screen is the one it built');
  const second = fake.requests[1].input as { type?: string; output?: string }[];
  ok(second.filter((i) => i.type === 'function_call_output').length === 2 && second.some((i) => i.output?.includes('checks')), 'tool results go back');
  ok(second.some((i) => i.type === 'reasoning'), 'with its reasoning, so it keeps its train of thought');
  ok((fake.requests[0].tools as { name: string }[]).length === 10 && String(fake.requests[0].instructions).includes('robot.xml'), 'it has the same tools and knows the files');

  fake.answers = [{ status: 400, error: { code: 'subscription_sharing_unsupported_capability', param: 'include' } }, answer(say('Still here.'))];
  body = await chat(page, 'hello');
  ok(body.includes('Still here.') && !(fake.requests.at(-1)!.input as { type?: string }[]).some((i) => i.type === 'reasoning'), 'a model that cannot carry reasoning still works');
  fake.answers = [{ status: 429, error: { code: 'subscription_sharing_usage_limit_exceeded' } }];
  ok((await chat(page, 'more')).includes('Usage limit reached'), 'a used-up plan is explained');
  fake.answers = [[{ type: 'response.output_text.delta', delta: 'Half an ans' }]];
  ok((await chat(page, 'again')).includes('ended early'), 'a cut-off answer is not passed off as finished');
  fake.answers = [answer(callTool('create_robot', { family: 'dragon' })), answer(say('I only have four kinds.'))];
  body = await chat(page, 'a dragon');
  ok(body.includes('I only have four kinds.') && JSON.stringify(fake.requests.at(-1)).includes('unknown robot family'), 'a failed step is reported back, and it recovers');

  await page.click('.chat-mode >> text=Change');
  await page.click('.connect >> text=Sign out');
  await page.waitForSelector('text=Continue with ChatGPT');
  await page.click('.connect >> text=Done');
  ok((await page.innerText('.chat-mode')).includes('built-in guide'), 'after signing out, the guide answers');
  await page.context().close();
});
await host.close();
host = null;

await section('Claude, or any MCP app, drives the window', async () => {
  const PORT = 4657;
  const connect = async (name: string) => {
    const client = new Client({ name, version: '1' });
    const transport = new StdioClientTransport({
      command: process.execPath, args: [join(root, 'bin', 'bionic.mjs'), 'mcp', '--port', String(PORT)], env: { ...process.env, BIONIC_HOME: home, BIONIC_NO_BROWSER: '1' } as Record<string, string>, stderr: 'ignore',
    });
    await client.connect(transport);
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    return { error: r.isError === true, content: r.content as { type: string; text?: string; data?: string; mimeType?: string }[] };
  };
  const claude = await connect('Claude Code');
  ok(claude.getServerVersion()?.name === 'bionic' && claude.getInstructions()?.includes('open_bionic'), 'it introduces itself');
  const { tools } = await claude.listTools();
  ok(tools.length === 13 && tools.every((t) => t.inputSchema.type === 'object'), `13 tools are listed (${tools.length})`);

  // Asked before any window is open: the call waits for one.
  const early = call(claude, 'open_bionic');
  await new Promise((r) => setTimeout(r, 400));
  const page = await openApp(`http://127.0.0.1:${PORT}/`, false);
  const hello = await early;
  ok(!hello.error && hello.content[0].text!.includes('### robot.xml'), 'open_bionic waits for the window, then describes the robot');
  ok((await page.innerText('.chat-body')).includes('Claude Code is working in this window'), 'the window says who is working in it');

  const made = await call(claude, 'create_robot', { family: 'walker', params: { leg: 150 } });
  ok(!made.error && made.content[0].text!.includes('"ok":true'), 'it builds a robot');
  ok((await page.innerText('.parts-head')).includes('Walker'), 'which appears in the window');
  const seen = JSON.parse((await call(claude, 'query_robot')).content[0].text!) as { interface: { actuators: unknown[] } };
  ok(seen.interface.actuators.length === 8, `it is told about the new robot, not the last one (${seen.interface.actuators.length} motors)`);
  const checked = JSON.parse((await call(claude, 'check_robot', { seconds: 5 })).content[0].text!) as { completed: boolean; checks: { level: string }[] };
  ok(checked.completed && checked.checks.every((c) => c.level === 'pass'), 'it can check it');
  const look = await call(claude, 'look_at_robot');
  const jpeg = Buffer.from(look.content[0]?.data ?? '', 'base64');
  ok(look.content[0]?.type === 'image' && look.content[0].mimeType === 'image/jpeg' && jpeg.length > 8000, `it can see it (${jpeg.length} bytes)`);
  if (process.env.SAVE_LOOK) (await import('node:fs')).writeFileSync(process.env.SAVE_LOOK, jpeg);
  const wrong = await call(claude, 'choose_part', { slot: 'actuator:nothing', part_id: 'nope' });
  ok(wrong.error, 'mistakes come back as errors it can read');
  const lost = await call(claude, 'choose_part', { slot: 'all motors', part_id: 'dynamixel-xm430-w210' });
  ok(lost.error && lost.content[0].text!.includes('actuator:hip_fl'), 'a slot that does not exist is an error that lists the real ones');

  // A second app shares the same window instead of fighting over it.
  const codex = await connect('Codex');
  const both = await Promise.all([call(claude, 'set_sourcing', { slot: 'actuator:hip_fl', status: 'unavailable' }), call(codex, 'query_robot')]);
  ok(both.every((r) => !r.error), 'two apps can share one window');
  await page.click('.chat-mode >> text=Change');
  await page.click('label:has-text("Your Claude plan")');
  ok((await page.innerText('.connected')).includes('Claude Code and Codex connected'), 'the window names who is connected');
  await page.click('.connect >> text=Done');
  await codex.close();

  await page.waitForSelector('.chat-mode:has-text("built-in guide")', { timeout: 20_000 });
  ok((await page.innerText('.toolbar')).includes('Pause'), 'afterwards the robot is left moving');
  await page.click('.controls >> text=Undo');
  await page.waitForFunction(() => !document.querySelector('.parts-head')?.textContent?.includes('Walker'), null, { timeout: 20_000 });
  ok(true, 'and one Undo takes back everything it did');

  await page.context().close();
  const closed = call(claude, 'query_robot');
  await new Promise((r) => setTimeout(r, 500));
  const reopened = await openApp(`http://127.0.0.1:${PORT}/`, false);
  const after = await closed;
  ok(!after.error, `closing and reopening the window is fine (${after.content[0]?.text?.slice(0, 120)})`);
  await reopened.context().close();
  await claude.close();
});

await browser.close();
openaiServer.close();
rmSync(home, { recursive: true, force: true });
console.log(`\n${passed} checks passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
