// "Sign in with ChatGPT" for people who already pay for a ChatGPT plan.
//
// This is OpenAI's documented flow for open-source apps that run on the user's
// own computer: https://developers.openai.com/siwc/token-sharing-open-source
// No API key and no client secret. Tokens live in ~/.bionic, readable only by
// the user, and never reach the browser page.
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const FIRST_CLIENT = 'dynamic_agent_client';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const APP_NAME = 'Bionic';
const CALLBACK_PATH = '/auth/callback';
const SIGN_IN_WINDOW_MS = 10 * 60_000;

/** Where OpenAI lives. The tests point these at a stand-in. */
export const OPENAI = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  api: 'https://api.openai.com/v1',
};

export const dataDir = () => process.env.BIONIC_HOME || join(homedir(), '.bionic');

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

/** Refresh answers that mean "sign in again", not "try later". */
const DEAD_TOKEN = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused',
]);

export class ChatGpt {
  constructor({ dir = dataDir(), openai = OPENAI, onChange = () => {} } = {}) {
    this.dir = dir;
    this.file = join(dir, 'chatgpt.json');
    this.openai = openai;
    this.onChange = onChange;
    this.pending = new Map();
    this.refreshing = null;
    this.state = this.#load();
  }

  #load() {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      return { hostId: '', account: null, tokens: null };
    }
  }

  /** Whole file at once, owner-only, so a crash can't leave half a token behind. */
  #save() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const next = `${this.file}.${process.pid}.tmp`;
    writeFileSync(next, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    renameSync(next, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows has no such permission; the user folder protects the file there.
    }
  }

  /** What the page may know. Never a token. */
  status() {
    const { account, tokens } = this.state;
    return { signedIn: Boolean(tokens), email: tokens ? account?.email ?? '' : '', plan: Boolean(tokens?.scopes?.includes(PLAN_SCOPE)) };
  }

  /** Starts a sign-in and returns the OpenAI page to open. */
  begin(port, { otherAccount = false } = {}) {
    if (!this.state.hostId) {
      this.state.hostId = `urn:uuid:${randomUUID()}`;
      this.#save();
    }
    const known = otherAccount ? null : this.state.account;
    const verifier = b64url(randomBytes(48));
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    // Must be 127.0.0.1, not localhost, and only the port may differ between runs.
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const q = new URLSearchParams({
      client_id: known?.clientId ?? FIRST_CLIENT,
      ext_agent_host_id: this.state.hostId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      resource: this.openai.api,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    });
    if (known) {
      if (known.idToken) q.set('id_token_hint', known.idToken);
      if (known.email) q.set('login_hint', known.email);
    } else {
      q.set('agent_name_hint', APP_NAME);
    }
    for (const [key, p] of this.pending) if (Date.now() - p.at > SIGN_IN_WINDOW_MS) this.pending.delete(key);
    this.pending.set(state, { verifier, nonce, redirectUri, known, at: Date.now() });
    return `${this.openai.authorize}?${q}`;
  }

  /** Finishes a sign-in from the callback's query string. */
  async finish(query) {
    const started = this.pending.get(query.get('state') ?? '');
    if (!started || Date.now() - started.at > SIGN_IN_WINDOW_MS) throw fail('bad_state', 'This sign-in link is old or was not started by Bionic. Start again from Bionic.');
    this.pending.delete(query.get('state'));
    if (query.get('error')) {
      throw fail(query.get('error'), query.get('error') === 'access_denied' ? 'You chose not to connect ChatGPT. Nothing was changed.' : `ChatGPT answered: ${query.get('error')}`);
    }
    const code = query.get('code');
    const issued = query.get('client_id');
    if (started.known && issued && issued !== started.known.clientId) throw fail('client_mismatch', 'ChatGPT answered for a different app. Start again.');
    const clientId = started.known?.clientId ?? issued;
    if (!code || !clientId || clientId === FIRST_CLIENT) throw fail('incomplete', 'ChatGPT did not finish setting Bionic up. Start again.');

    const answer = await this.#form(this.openai.token, {
      grant_type: 'authorization_code', client_id: clientId, code, code_verifier: started.verifier, redirect_uri: started.redirectUri, resource: this.openai.api,
    });
    const who = await this.#verifyIdToken(answer.id_token, clientId, started.nonce);
    if (started.known && started.known.subject !== who.sub) {
      throw fail('other_account', 'That is a different ChatGPT account from last time. To change accounts, choose "Use another account" in Bionic.');
    }
    const scopes = String(answer.scope ?? query.get('scope') ?? '').split(/\s+/).filter(Boolean);
    const first = !this.state.tokens;
    this.state.account = { clientId, subject: who.sub, email: String(who.email ?? started.known?.email ?? ''), issuer: this.openai.issuer, idToken: answer.id_token };
    this.state.tokens = this.#tokens(answer, scopes);
    this.#save();
    this.onChange();
    return { first, ...this.status() };
  }

  #tokens(answer, scopes, old) {
    return {
      access: answer.access_token,
      refresh: answer.refresh_token ?? old?.refresh,
      expiresAt: Date.now() + Number(answer.expires_in ?? 3600) * 1000,
      scopes,
      savedAt: new Date().toISOString(),
    };
  }

  async #form(url, fields) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(fields) });
    } catch {
      throw fail('offline', 'Could not reach ChatGPT. Check your connection and try again.', 503);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = typeof body.error === 'string' ? body.error : body.error?.code ?? `http_${res.status}`;
      throw fail(code, body.error_description ?? body.error?.message ?? `ChatGPT sign-in failed (${code}).`, res.status);
    }
    return body;
  }

  async #verifyIdToken(token, clientId, nonce) {
    const [head, body, sig] = String(token ?? '').split('.');
    if (!sig) throw fail('no_identity', 'ChatGPT did not say who signed in.');
    const read = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const { alg, kid } = read(head);
    const claims = read(body);
    const { keys = [] } = await (await fetch(this.openai.jwks)).json();
    const jwk = keys.find((k) => k.kid === kid);
    const key = jwk && createPublicKey({ key: jwk, format: 'jwk' });
    const signed = Buffer.from(`${head}.${body}`);
    const good =
      key &&
      (alg === 'RS256' ? verify('RSA-SHA256', signed, key, Buffer.from(sig, 'base64url'))
      : alg === 'ES256' ? verify('SHA256', signed, { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))
      : false);
    const audience = [claims.aud].flat();
    if (!good || claims.iss !== this.openai.issuer || !audience.includes(clientId) || claims.nonce !== nonce || !(claims.exp * 1000 > Date.now())) {
      throw fail('bad_identity', "ChatGPT's answer could not be verified, so nothing was saved. Start again.");
    }
    return claims;
  }

  /** A token good for at least two more minutes. One refresh at a time: each one replaces the last. */
  async accessToken() {
    if (!this.state.tokens) throw fail('signed_out', 'Sign in with ChatGPT first.', 401);
    if (!this.state.tokens.scopes.includes(PLAN_SCOPE)) throw fail('no_plan_permission', 'You signed in without letting Bionic use your ChatGPT plan. Sign in again and allow it.', 403);
    if (this.state.tokens.expiresAt - Date.now() > 120_000) return this.state.tokens.access;
    this.refreshing ??= this.#refresh().finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
    return this.state.tokens.access;
  }

  async #refresh() {
    // Another Bionic on this computer may have refreshed already.
    const disk = this.#load();
    if (disk.tokens && disk.tokens.access !== this.state.tokens.access && disk.tokens.expiresAt - Date.now() > 120_000) {
      this.state = disk;
      return;
    }
    const { account, tokens } = this.state;
    try {
      const answer = await this.#form(this.openai.token, { grant_type: 'refresh_token', client_id: account.clientId, refresh_token: tokens.refresh, resource: this.openai.api });
      const scopes = answer.scope ? answer.scope.split(/\s+/) : tokens.scopes;
      this.state.tokens = this.#tokens(answer, scopes, tokens);
      if (answer.id_token) this.state.account.idToken = answer.id_token;
      this.#save();
    } catch (e) {
      if (!DEAD_TOKEN.has(e.code)) throw e;
      this.state.tokens = null;
      this.#save();
      this.onChange();
      throw fail('signed_out', 'Your ChatGPT sign-in has ended. Sign in again.', 401);
    }
  }

  async signOut() {
    const { account, tokens } = this.state;
    let revoked = !tokens;
    for (let i = 0; tokens && i < 3 && !revoked; i++) {
      try {
        const res = await fetch(this.openai.revoke, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: tokens.refresh, token_type_hint: 'refresh_token', client_id: account.clientId }),
        });
        revoked = res.ok;
        if (res.status < 500 && !res.ok) break;
      } catch {
        // offline: try again, then clear anyway
      }
      if (!revoked) await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
    // The registration and host id stay, for the next sign-in to this account.
    this.state.tokens = null;
    if (this.state.account) delete this.state.account.idToken;
    this.#save();
    this.onChange();
    return { revoked };
  }

  async models() {
    const res = await fetch(`${this.openai.api}/models`, { headers: { authorization: `Bearer ${await this.accessToken()}` } });
    if (!res.ok) throw fail(`http_${res.status}`, 'Could not load the model list from ChatGPT.', res.status);
    const { models = [] } = await res.json();
    return models.filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, name: m.display_name ?? m.slug }));
  }

  /** Forwards one request to the Responses API. The page chooses the words; this fixes how it is sent. */
  async respond({ model, instructions, input, tools, include }, signal) {
    return fetch(`${this.openai.api}/responses`, {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ model, instructions, input, tools, ...(include ? { include } : {}), store: false, stream: true }),
    });
  }
}
