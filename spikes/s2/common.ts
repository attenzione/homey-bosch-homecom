/**
 * Shared bits for the cloud spike scripts (throwaway; not part of the app).
 * Tokens live in spikes/s2/secrets/ and captures in spikes/s2/captures/, both gitignored.
 * Tokens are never printed in full.
 */

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIR = fileURLToPath(new URL('.', import.meta.url));
export const SECRETS = join(DIR, 'secrets');
export const CAPTURES = join(DIR, 'captures');
mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
mkdirSync(CAPTURES, { recursive: true });

export const AUTHORIZE_URL = 'https://singlekey-id.com/auth/connect/authorize';
export const TOKEN_URL = 'https://singlekey-id.com/auth/connect/token';
export const CLIENT_ID = '762162C0-FA2D-4540-AE66-6489F189FADC';
export const REDIRECT_URI = 'com.bosch.tt.dashtt.pointt://app/login';
export const SCOPES = [
  'openid', 'email', 'profile', 'offline_access',
  'pointt.gateway.claiming', 'pointt.gateway.removal', 'pointt.gateway.list', 'pointt.gateway.users',
  'pointt.gateway.resource.dashapp', 'pointt.castt.flow.token-exchange', 'bacon', 'hcc.tariff.read',
];
export const CLAIMING = 'https://claiming.euc1.bacon.bosch-tt-cw.com';
export const BROKER = 'wss://broker.euc1.bacon.bosch-tt-cw.com:443/mqtt';
export const USER_AGENT = 'homey-bosch-homecom-spike/0.0';

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch ms
  scope?: string;
  obtained_at: number;
}

const TOKENS = join(SECRETS, 'tokens.json');

export const short = (t: string | undefined) => (t ? `${t.slice(0, 8)}…(${t.length})` : '(none)');

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

export function writeSecret(name: string, value: unknown): void {
  writeFileSync(join(SECRETS, name), JSON.stringify(value, null, 2), { mode: 0o600 });
}

export function capture(name: string, value: unknown): string {
  const path = join(CAPTURES, name);
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return path;
}

export function appendCapture(name: string, value: unknown): void {
  appendFileSync(join(CAPTURES, name), `${JSON.stringify(value)}\n`);
}

export function loadTokens(): Tokens {
  if (!existsSync(TOKENS)) throw new Error('No tokens yet: run login.ts start, then login.ts exchange <redirect-url>');
  return readJson<Tokens>(TOKENS);
}

export function saveTokens(body: Record<string, unknown>, previous?: Tokens): Tokens {
  const now = Date.now();
  const tokens: Tokens = {
    access_token: String(body.access_token),
    refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : (previous?.refresh_token ?? ''),
    expires_at: now + Number(body.expires_in ?? 0) * 1000,
    scope: typeof body.scope === 'string' ? body.scope : previous?.scope,
    obtained_at: now,
  };
  writeSecret('tokens.json', tokens);
  return tokens;
}

/** Payload of a JWT, decoded locally (no verification: we only read our own token). */
export function jwtClaims(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) throw new Error('Not a JWT');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

export async function tokenRequest(form: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT, Accept: 'application/json' },
    body: new URLSearchParams(form),
  });
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { raw: text.slice(0, 500) };
  }
  return { status: res.status, body };
}

export async function refresh(previous: Tokens): Promise<Tokens> {
  const { status, body } = await tokenRequest({
    grant_type: 'refresh_token', refresh_token: previous.refresh_token, client_id: CLIENT_ID,
  });
  if (status !== 200) throw new Error(`refresh failed: HTTP ${status} ${JSON.stringify(body)}`);
  return saveTokens(body, previous);
}

/** Tokens valid for at least another 60 s, refreshing if needed. */
export async function freshTokens(): Promise<Tokens> {
  const t = loadTokens();
  if (t.expires_at - Date.now() > 60_000) return t;
  console.error(`# access token expires in ${Math.round((t.expires_at - Date.now()) / 1000)} s; refreshing`);
  return refresh(t);
}

export function describeTokens(t: Tokens): string {
  const c = jwtClaims(t.access_token);
  return [
    `access ${short(t.access_token)}`,
    `refresh ${short(t.refresh_token)}`,
    `expires in ${Math.round((t.expires_at - Date.now()) / 1000)} s`,
    `claims: ${Object.keys(c).join(', ')}`,
    `aud=${JSON.stringify(c.aud)} iss=${String(c.iss)}`,
    `lifetime=${Number(c.exp) - Number(c.iat)} s`,
  ].join('\n  ');
}
