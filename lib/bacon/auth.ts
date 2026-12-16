/**
 * The Bosch account login (SingleKey ID, OAuth2 with PKCE) and its tokens
 * (docs/cloud.md):
 *
 * - `begin()` gives the login URL. After logging in, the browser fails to open
 *   the app's custom-scheme redirect; the user pastes that URL into
 *   `complete()`, which exchanges its code for tokens.
 * - The access token lasts an hour. `accessToken()` refreshes it when less
 *   than a minute is left; one refresh runs at a time.
 * - The refresh token rotates on every refresh, so each new one is saved at
 *   once. A refused refresh means the login is gone: the tokens are dropped
 *   and the user has to log in again.
 *
 * Tokens are never logged in full.
 */

import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { AUTHORIZE_URL, CLIENT_ID, REDIRECT_URI, SCOPES, TOKEN_URL, USER_AGENT } from './endpoints.js';
import type { Logger } from './log.js';

export interface CloudTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch milliseconds. */
  expires_at: number;
}

/**
 * Where the tokens are kept (Homey settings, lib/homey/token-store.ts). A login or a
 * refresh resolves only once `save` has, so a rotated refresh token is on disk
 * before it is used.
 */
export interface TokenStore {
  load(): CloudTokens | undefined;
  save(tokens: CloudTokens | undefined): void | Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  tokens: CloudTokens | undefined;

  constructor(tokens?: CloudTokens) {
    this.tokens = tokens;
  }

  load(): CloudTokens | undefined {
    return this.tokens;
  }

  save(tokens: CloudTokens | undefined): void {
    this.tokens = tokens;
  }
}

/** A login problem; `needsLogin` when only a new login helps. */
export class AuthError extends Error {
  override name = 'AuthError';
  readonly needsLogin: boolean;

  constructor(message: string, needsLogin: boolean) {
    super(message);
    this.needsLogin = needsLogin;
  }
}

export interface CloudAuthOptions {
  store: TokenStore;
  logger: Logger;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface CloudAuthEvents {
  /** New tokens: after a login or a refresh. */
  tokens: [];
  /** `expired`: Bosch ended the login (a refused refresh); false for a sign-out made here. */
  loggedOut: [reason: string, expired: boolean];
}

/** For logs: the first characters and the length. */
export const shortToken = (token: string): string => `${token.slice(0, 6)}…(${token.length})`;

/** A JWT's payload, read without verification (it is our own token). */
export function jwtClaims(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) return {};
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const REDIRECT_SCHEME = REDIRECT_URI.slice(0, REDIRECT_URI.indexOf('://') + 3);
const REDIRECT_IN_TEXT = new RegExp(`${REDIRECT_SCHEME.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}[^\\s"'<>\`]+`, 'i');
const ENCODED = /%3a|%3f|%3d|%26|%25/i;

/**
 * The code from what the user pasted: the redirect address, the whole Console
 * line around it, either of them URL-encoded, or the bare code.
 */
export function codeFromRedirect(input: string, expectedState?: string): string {
  let text = input.trim();
  if (!text) throw new AuthError(`Paste the ${REDIRECT_SCHEME}… address first`, false);

  for (let i = 0; i < 3 && ENCODED.test(text); i++) {
    try {
      text = decodeURIComponent(text);
    } catch {
      break;
    }
  }

  // A sign-in page address (the authorize or callback URL) carries the redirect
  // address in its `redirect_uri`, but without the code: refuse it before
  // looking for the redirect inside.
  if (/^https?:\/\//i.test(text)) {
    throw new AuthError(
      `That is the address of the sign-in page. After signing in, copy the ${REDIRECT_SCHEME}…?code=… address from the Network tab or the Console`,
      false,
    );
  }
  const embedded = REDIRECT_IN_TEXT.exec(text);
  if (embedded) text = embedded[0];

  if (!text.includes('?') && !text.includes('code=')) {
    if (/^[\w.~-]+$/.test(text)) return text;
    throw new AuthError(`That doesn't look like the ${REDIRECT_SCHEME}… address`, false);
  }

  const params = new URLSearchParams(text.slice(text.indexOf('?') + 1).replace(/&amp;/g, '&'));
  const error = params.get('error');
  if (error) {
    throw new AuthError(`The Bosch sign-in failed: ${error} ${params.get('error_description') ?? ''}`.trim(), false);
  }
  const code = params.get('code');
  if (!code) throw new AuthError('No code in that address; copy all of it', false);
  const state = params.get('state');
  if (expectedState && !state) throw new AuthError('The address is cut off (no state); copy all of it', false);
  if (expectedState && state !== expectedState) {
    throw new AuthError('This redirect belongs to another login attempt; start the login again', false);
  }
  return code;
}

const REFRESH_MARGIN_MS = 60_000;

export class CloudAuth extends EventEmitter<CloudAuthEvents> {
  readonly #store: TokenStore;
  readonly #logger: Logger;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #tokens: CloudTokens | undefined;
  #refreshing?: Promise<void>;
  #login?: { verifier: string; state: string };

  constructor(options: CloudAuthOptions) {
    super();
    this.#store = options.store;
    this.#logger = options.logger;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#tokens = this.#store.load();
  }

  get loggedIn(): boolean {
    return this.#tokens !== undefined;
  }

  get expiresAt(): number | undefined {
    return this.#tokens?.expires_at;
  }

  /** The account's user id: the access token's `sub`, also the broker username. */
  get sub(): string | undefined {
    const sub = this.#tokens ? jwtClaims(this.#tokens.access_token).sub : undefined;
    return typeof sub === 'string' ? sub : undefined;
  }

  /** Starts a login; returns the URL to open in a browser. */
  begin(): string {
    const verifier = randomBytes(48).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    this.#login = { verifier, state };
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES.join(' '),
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'login',
      state,
      nonce: randomBytes(16).toString('base64url'),
    }).toString();
    return url.toString();
  }

  /** Finishes the login with the redirect URL the browser couldn't open. */
  async complete(redirect: string): Promise<void> {
    const login = this.#login;
    if (!login) throw new AuthError('Start the login first', false);
    const code = codeFromRedirect(redirect, login.state);
    if (!code) throw new AuthError('No code in that URL', false);
    const body = await this.#tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: login.verifier,
    }, false);
    this.#login = undefined;
    await this.#keep(body, undefined);
    this.#logger.info('Logged in to the Bosch account');
    this.emit('tokens');
  }

  /** Whether a login was started and not yet completed. */
  get loginPending(): boolean {
    return this.#login !== undefined;
  }

  logout(reason = 'Logged out of the Bosch account', expired = false): void {
    this.#tokens = undefined;
    this.#login = undefined;
    void Promise.resolve(this.#store.save(undefined)).catch((err: unknown) =>
      this.#logger.error('Removing the Bosch tokens from the configuration failed:', err)
    );
    this.#logger.info(reason);
    this.emit('loggedOut', reason, expired);
  }

  /** A valid access token, refreshed first when it has less than a minute left. */
  async accessToken(): Promise<string> {
    if (!this.#tokens) throw new AuthError('Not logged in to the Bosch account', true);
    if (this.#tokens.expires_at - this.#now() < REFRESH_MARGIN_MS) await this.refresh();
    return this.#tokens.access_token;
  }

  /** Refreshes now; concurrent callers share one refresh. */
  async refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    const previous = this.#tokens;
    if (!previous) throw new AuthError('Not logged in to the Bosch account', true);
    const body = await this.#tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: previous.refresh_token,
      client_id: CLIENT_ID,
    }, true);
    await this.#keep(body, previous);
    this.#logger.debug(
      `Bosch token refreshed: access ${shortToken(this.#tokens!.access_token)}, expires in ${
        Math.round((this.#tokens!.expires_at - this.#now()) / 1000)
      } s`,
    );
    this.emit('tokens');
  }

  async #keep(body: Record<string, unknown>, previous: CloudTokens | undefined): Promise<void> {
    if (typeof body.access_token !== 'string') throw new AuthError('The login service answered without a token', false);
    this.#tokens = {
      access_token: body.access_token,
      refresh_token: typeof body.refresh_token === 'string' ? body.refresh_token : (previous?.refresh_token ?? ''),
      expires_at: this.#now() + Number(body.expires_in ?? 3600) * 1000,
    };
    await this.#store.save(this.#tokens);
  }

  async #tokenRequest(form: Record<string, string>, isRefresh: boolean): Promise<Record<string, unknown>> {
    const res = await this.#fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams(form),
    });
    let body: Record<string, unknown> = {};
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      // Not JSON; the status says enough.
    }
    if (res.ok) return body;
    const error = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
    if (isRefresh && (res.status === 400 || res.status === 401)) {
      this.logout(`The Bosch login has expired (${error}); log in again`, true);
      throw new AuthError(`The Bosch login has expired (${error}); log in again`, true);
    }
    throw new AuthError(`The Bosch login service refused the request (${error})`, false);
  }
}
