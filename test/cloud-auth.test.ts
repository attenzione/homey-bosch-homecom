import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { AuthError, CloudAuth, codeFromRedirect, MemoryTokenStore } from '#lib/bacon/auth.js';
import { FakeCloud } from './fake-cloud.js';
import { quietLogger, waitFor } from './support.js';

function setup(options: { tokens?: boolean; now?: () => number } = {}) {
  const cloud = new FakeCloud();
  const store = new MemoryTokenStore(options.tokens === false ? undefined : cloud.login());
  const forms: URLSearchParams[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.body instanceof URLSearchParams) forms.push(init.body);
    return cloud.fetch(input, init);
  }) as typeof globalThis.fetch;
  const logger = quietLogger();
  const auth = new CloudAuth({ store, logger, fetch, ...(options.now ? { now: options.now } : {}) });
  return { cloud, store, forms, logger, auth };
}

describe('login', () => {
  it('builds the PKCE login URL and exchanges the pasted redirect for tokens', async () => {
    const { auth, forms, store, cloud } = setup({ tokens: false });
    expect(auth.loggedIn).toBe(false);
    const url = new URL(auth.begin());
    expect(url.origin + url.pathname).toBe('https://singlekey-id.com/auth/connect/authorize');
    const q = url.searchParams;
    expect(q.get('client_id')).toBe('762162C0-FA2D-4540-AE66-6489F189FADC');
    expect(q.get('redirect_uri')).toBe('com.bosch.tt.dashtt.pointt://app/login');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('prompt')).toBe('login');
    expect(q.get('scope')?.split(' ')).toContain('bacon');

    await auth.complete(`com.bosch.tt.dashtt.pointt://app/login?code=abc&state=${q.get('state')}`);
    const form = forms[0]!;
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('abc');
    const verifier = form.get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(q.get('code_challenge'));
    expect(auth.loggedIn).toBe(true);
    expect(auth.sub).toBe(cloud.sub);
    expect(store.tokens?.refresh_token).toMatch(/^refresh-/);
  });

  it('refuses a redirect from another login attempt', async () => {
    const { auth } = setup({ tokens: false });
    auth.begin();
    await expect(auth.complete('com.bosch.tt.dashtt.pointt://app/login?code=abc&state=other')).rejects.toBeInstanceOf(
      AuthError,
    );
  });

  it('takes a bare code too', () => {
    expect(codeFromRedirect('  abc123 ')).toBe('abc123');
  });
});

describe('tokens', () => {
  it('refreshes when less than a minute is left, and saves the rotated refresh token', async () => {
    let now = Date.now();
    const { auth, store, forms, logger } = setup({ now: () => now });
    const first = await auth.accessToken();
    const firstRefresh = store.tokens!.refresh_token;
    expect(forms).toHaveLength(0);
    now += 3600_000 - 30_000;
    const second = await auth.accessToken();
    expect(second).not.toBe(first);
    expect(forms[0]?.get('grant_type')).toBe('refresh_token');
    expect(forms[0]?.get('refresh_token')).toBe(firstRefresh);
    expect(store.tokens!.refresh_token).not.toBe(firstRefresh);
    expect(logger.entries().some((e) => e.message.includes(second) || e.message.includes(store.tokens!.refresh_token)))
      .toBe(false);
  });

  it('runs one refresh for concurrent callers', async () => {
    const { auth, forms } = setup();
    await Promise.all([auth.refresh(), auth.refresh(), auth.refresh()]);
    expect(forms).toHaveLength(1);
  });

  it('resolves a login and a refresh only once the store has saved the tokens', async () => {
    const cloud = new FakeCloud();
    const saved: (string | undefined)[] = [];
    let release: (() => void) | undefined;
    const store = {
      load: () => undefined,
      save: async (tokens: { refresh_token: string } | undefined) => {
        await new Promise<void>((resolve) => (release = resolve));
        saved.push(tokens?.refresh_token);
      },
    };
    const auth = new CloudAuth({ store, logger: quietLogger(), fetch: cloud.fetch });
    const url = new URL(auth.begin());
    let done = false;
    const login = auth.complete(`code=abc&state=${url.searchParams.get('state')}`).then(() => (done = true));
    await waitFor(() => release !== undefined);
    expect(done).toBe(false);
    release!();
    await login;
    expect(saved).toHaveLength(1);

    release = undefined;
    done = false;
    const refresh = auth.refresh().then(() => (done = true));
    await waitFor(() => release !== undefined);
    expect(done).toBe(false);
    release!();
    await refresh;
    expect(saved).toHaveLength(2);
    expect(saved[1]).not.toBe(saved[0]);
  });

  it('logs out when the refresh is refused', async () => {
    const cloud = new FakeCloud();
    const store = new MemoryTokenStore({ ...cloud.login(), refresh_token: 'stale' });
    const auth = new CloudAuth({ store, logger: quietLogger(), fetch: cloud.fetch });
    const reasons: string[] = [];
    auth.on('loggedOut', (reason) => reasons.push(reason));
    await expect(auth.refresh()).rejects.toMatchObject({ needsLogin: true });
    expect(auth.loggedIn).toBe(false);
    expect(store.tokens).toBeUndefined();
    expect(reasons[0]).toMatch(/expired \(invalid_grant\); log in again/);
  });
});
