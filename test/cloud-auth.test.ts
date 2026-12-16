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

describe('codeFromRedirect', () => {
  const redirect = 'com.bosch.tt.dashtt.pointt://app/login?code=abc-123&state=st1&session_state=x';
  const refuses = (input: string, message: RegExp, state?: string) => {
    expect(() => codeFromRedirect(input, state)).toThrow(AuthError);
    expect(() => codeFromRedirect(input, state)).toThrow(message);
  };

  it('takes the address', () => {
    expect(codeFromRedirect(redirect, 'st1')).toBe('abc-123');
  });

  it("takes Chrome's whole Console line", () => {
    const line = `Failed to launch '${redirect}' because the scheme does not have a registered handler.`;
    expect(codeFromRedirect(line, 'st1')).toBe('abc-123');
  });

  it('takes the address in quotes or with text after it', () => {
    expect(codeFromRedirect(`"${redirect}"`, 'st1')).toBe('abc-123');
    expect(codeFromRedirect(`${redirect} (failed)`, 'st1')).toBe('abc-123');
  });

  it('takes the address URL-encoded, once or twice', () => {
    expect(codeFromRedirect(encodeURIComponent(redirect), 'st1')).toBe('abc-123');
    expect(codeFromRedirect(encodeURIComponent(encodeURIComponent(redirect)), 'st1')).toBe('abc-123');
  });

  it('takes &amp; for &', () => {
    expect(codeFromRedirect(redirect.replaceAll('&', '&amp;'), 'st1')).toBe('abc-123');
  });

  it('refuses the sign-in page address', () => {
    refuses('https://singlekey-id.com/auth/connect/authorize?client_id=x&code_challenge=y', /sign-in page/);
    refuses(
      `https://singlekey-id.com/auth/connect/authorize/callback?client_id=x&redirect_uri=${
        encodeURIComponent('com.bosch.tt.dashtt.pointt://app/login')
      }&response_type=code`,
      /sign-in page/,
    );
  });

  it('reports an error redirect', () => {
    refuses(
      'com.bosch.tt.dashtt.pointt://app/login?error=access_denied&error_description=User%20cancelled',
      /access_denied User cancelled/,
    );
  });

  it('refuses an address without its state or code', () => {
    refuses('com.bosch.tt.dashtt.pointt://app/login?code=abc', /cut off/, 'st1');
    refuses('com.bosch.tt.dashtt.pointt://app/login?state=st1', /No code/, 'st1');
  });

  it('refuses an empty paste and text that is no address', () => {
    refuses('   ', /Paste/);
    refuses('I could not find it', /doesn't look like/);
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
    const expired: boolean[] = [];
    auth.on('loggedOut', (reason, wasExpired) => {
      reasons.push(reason);
      expired.push(wasExpired);
    });
    await expect(auth.refresh()).rejects.toMatchObject({ needsLogin: true });
    expect(auth.loggedIn).toBe(false);
    expect(store.tokens).toBeUndefined();
    expect(reasons[0]).toMatch(/expired \(invalid_grant\); log in again/);
    expect(expired).toEqual([true]);
  });

  it('tells a sign-out made here from an expired login', () => {
    const cloud = new FakeCloud();
    const auth = new CloudAuth({
      store: new MemoryTokenStore(cloud.login()),
      logger: quietLogger(),
      fetch: cloud.fetch,
    });
    const expired: boolean[] = [];
    auth.on('loggedOut', (_reason, wasExpired) => expired.push(wasExpired));
    auth.logout();
    expect(expired).toEqual([false]);
  });
});
