/**
 * SingleKey ID login with PKCE.
 *
 *   node spikes/s2/login.ts start              prints (and opens) the login URL, keeps the verifier
 *   node spikes/s2/login.ts exchange '<url>'   takes the URL the browser failed to open after login
 *                                              (com.bosch.tt.dashtt.pointt://app/login?code=…) or
 *                                              just the code, and exchanges it for tokens
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';

import {
  AUTHORIZE_URL, CLIENT_ID, REDIRECT_URI, SCOPES, SECRETS, describeTokens, jwtClaims, readJson, saveTokens,
  tokenRequest, writeSecret,
} from './common.ts';

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'start') {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  writeSecret('pkce.json', { verifier, state, created_at: Date.now() });
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'login',
    state,
    nonce,
  }).toString();
  console.log(url.toString());
  if (process.env.NO_OPEN !== '1') execFile('open', [url.toString()], () => {});
} else if (cmd === 'exchange') {
  if (!arg) throw new Error('Pass the redirect URL (or the code)');
  const pkce = readJson<{ verifier: string; state: string; created_at: number }>(join(SECRETS, 'pkce.json'));
  let code = arg.trim();
  if (code.includes('code=')) {
    const query = code.slice(code.indexOf('?') + 1);
    const params = new URLSearchParams(query);
    code = params.get('code') ?? '';
    const state = params.get('state');
    if (state && state !== pkce.state) console.error('# warning: state does not match this login attempt');
  }
  if (!code) throw new Error('No code found');
  console.log(`# login started ${Math.round((Date.now() - pkce.created_at) / 1000)} s ago`);
  const { status, body } = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: pkce.verifier,
  });
  if (status !== 200) {
    console.error(`token exchange failed: HTTP ${status}`, body);
    process.exit(1);
  }
  const tokens = saveTokens(body);
  console.log(`token exchange OK (HTTP ${status}); token_type=${String(body.token_type)} expires_in=${String(body.expires_in)}`);
  console.log(`granted scope: ${String(body.scope)}`);
  console.log(`id_token: ${body.id_token ? 'present' : 'absent'}; sub present: ${Boolean(jwtClaims(tokens.access_token).sub)}`);
  console.log(`  ${describeTokens(tokens)}`);
} else {
  console.error('usage: login.ts start | exchange <redirect-url-or-code>');
  process.exit(2);
}
