/**
 * The cloud source end to end against the fake cloud, whose purifier behaves
 * as the cloud spike saw.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { CloudApi } from '#lib/bacon/api.js';
import { CloudAuth, type CloudTokens, MemoryTokenStore } from '#lib/bacon/auth.js';
import { CloudSource } from '#lib/bacon/source.js';
import type { PartialState } from '#lib/bacon/types.js';
import { FakeCloud, type FakeCloudOptions, SAMPLE_CLOUD_SERIAL as SERIAL } from './fake-cloud.js';
import { type MemoryLogger, quietLogger, waitFor } from './support.js';

let cloud: FakeCloud;
let store: MemoryTokenStore;
let auth: CloudAuth;
let source: CloudSource;
let changes: PartialState[];
let availability: boolean[];
let logger: MemoryLogger;

async function setup(
  options: {
    tokens?: CloudTokens | null;
    lifetimeS?: number;
    renewMarginMs?: number;
    wait?: boolean;
    cloud?: FakeCloudOptions;
  } = {},
) {
  cloud = new FakeCloud({ reportDelayMs: 10, tokenLifetimeS: options.lifetimeS ?? 3600, ...options.cloud });
  store = new MemoryTokenStore(options.tokens === null ? undefined : (options.tokens ?? cloud.login()));
  logger = quietLogger();
  auth = new CloudAuth({ store, logger, fetch: cloud.fetch });
  const api = new CloudApi({ auth, fetch: cloud.fetch });
  source = new CloudSource({
    auth,
    api,
    connect: cloud.connect,
    logger,
    echoTimeoutMs: 100,
    reconnectMinMs: 20,
    reconnectMaxMs: 50,
    heartbeatMs: 60_000,
    renewMarginMs: options.renewMarginMs ?? 120_000,
  });
  changes = [];
  availability = [];
  source.on('state', (_serial, state) => changes.push(state));
  source.on('availability', (_serial, available) => availability.push(available));
  source.start();
  if (options.wait !== false) {
    await waitFor(() => source.available(SERIAL) && source.state(SERIAL).schedule_mode !== undefined);
  }
}

afterEach(async () => {
  await source.stop();
});

const published = (suffix: string) => cloud.published.filter((p) => p.topic.endsWith(suffix)).map((p) => p.payload);

describe('CloudSource', () => {
  it('leaves alone an appliance in the account that this app does not support', async () => {
    const OTHER = 'TEST-000-000000-00000000FF';
    await setup({ cloud: { serials: [SERIAL, OTHER], types: { [OTHER]: 'other_appliance' } } });
    const touched = () => cloud.published.filter((p) => p.topic.includes(`/devices/${OTHER}/`));
    expect(source.devices().map((d) => d.serial)).toEqual([SERIAL]);
    expect(source.state(OTHER)).toEqual({});
    expect(touched()).toEqual([]);
    await source.refresh(OTHER);
    await expect(source.set(OTHER, 'fan_mode', 'auto')).rejects.toThrow(`no device ${OTHER}`);

    cloud.dropLinks();
    await waitFor(() => cloud.sessions.length === 2 && cloud.links === 1 && source.available(SERIAL));
    await source.refresh(SERIAL);
    expect(touched()).toEqual([]);
    expect(logger.entries().filter((e) => e.message.endsWith('; ignored')).map((e) => e.message)).toEqual([
      `Bosch cloud: ${OTHER} is other_appliance, not a device this app supports; ignored`,
    ]);
  });

  it('names an air conditioner as not supported yet', async () => {
    const AC = 'TEST-000-000000-00000000AC';
    await setup({ cloud: { serials: [SERIAL, AC], types: { [AC]: 'cl_7000i' } } });
    expect(source.devices().map((d) => d.serial)).toEqual([SERIAL]);
    expect(cloud.published.filter((p) => p.topic.includes(`/devices/${AC}/`))).toEqual([]);
    expect(logger.entries().filter((e) => e.message.endsWith('; ignored')).map((e) => e.message)).toEqual([
      `Bosch cloud: ${AC} is cl_7000i, an air conditioner, which this app doesn't support yet; ignored`,
    ]);
  });

  it('finds the purifier and its state, and sends the heartbeat', async () => {
    await setup();
    expect(source.devices().map((d) => d.model)).toEqual(['Air 4000i']);
    expect(source.state(SERIAL)).toEqual({
      fan_state: 'ON',
      fan_mode: 'auto',
      led_enable: true,
      enable_display: true,
      child_lock: 'UNLOCK',
      off_timer: 0,
      on_timer: 0,
      schedule_mode: 'OFF',
      pm25: 8,
      air_quality: 'excellent',
      filter_life: 93,
    });
    expect(cloud.requests).toEqual(expect.arrayContaining(['GET /v2/users/self/devices', 'POST /v1/users/self/live']));
    expect(cloud.sessions[0]?.sub).toBe(cloud.sub);
    expect(source.status.state).toBe('running');
  });

  it("writes and resolves on the purifier's report", async () => {
    await setup();
    await source.set(SERIAL, 'enable_display', false);
    expect(published('/shadows/state/update')).toEqual(['{"state":{"desired":{"displayEnabled":false}}}']);
    expect(source.state(SERIAL).enable_display).toBe(false);
    await source.set(SERIAL, 'fan_mode', 'medium');
    expect(source.state(SERIAL).fan_mode).toBe('medium');
    await source.set(SERIAL, 'child_lock', 'LOCK');
    expect(source.state(SERIAL).child_lock).toBe('LOCK');
  });

  it('turns the light ring off in sleep and refuses to switch it there', async () => {
    await setup();
    await source.set(SERIAL, 'fan_mode', 'sleep');
    await waitFor(() => source.state(SERIAL).led_enable === false);
    await expect(source.set(SERIAL, 'led_enable', true)).rejects.toThrow(
      "the light ring can't be changed in sleep mode",
    );
    await source.set(SERIAL, 'fan_mode', 'auto');
    await waitFor(() => source.state(SERIAL).led_enable === true);
    await source.set(SERIAL, 'led_enable', false);
  });

  it('switches the schedule on as the app does, and then refuses timers', async () => {
    await setup();
    await source.set(SERIAL, 'off_timer', 120);
    expect(source.state(SERIAL).off_timer).toBe(120);
    await source.set(SERIAL, 'schedule_mode', 'ON');
    expect(published('/shadows/schedule/update')).toEqual([
      '{"state":{"desired":{"type":"remote","tz":"Europe/Berlin","on":true,"idx":0}}}',
    ]);
    expect(published('/commands/force_schedule')).toEqual(['']);
    await waitFor(() => source.state(SERIAL).fan_mode === 'sleep');
    await expect(source.set(SERIAL, 'off_timer', 60)).rejects.toThrow("timers can't be set while the schedule is on");
    expect(source.state(SERIAL).off_timer).toBe(120);
  });

  it('publishes once more when the purifier stays silent, then gives up', async () => {
    await setup();
    cloud.muted = true;
    await expect(source.set(SERIAL, 'enable_display', false)).rejects.toThrow(/no answer from Air 4000i/);
    expect(published('/shadows/state/update')).toHaveLength(2);
  });

  it('resets the filter on the shadow accepting it', async () => {
    await setup();
    await source.set(SERIAL, 'reset_filter', 'reset');
    await waitFor(() => source.state(SERIAL).filter_life === 100);
  });

  it('follows the purifier going offline', async () => {
    await setup();
    cloud.setOnline(SERIAL, false);
    await waitFor(() => !source.available(SERIAL));
    await expect(source.set(SERIAL, 'child_lock', 'LOCK')).rejects.toThrow(/offline/);
    cloud.setOnline(SERIAL, true);
    await waitFor(() => source.available(SERIAL));
  });

  it('reconnects after the connection drops', async () => {
    await setup();
    cloud.dropLinks();
    await waitFor(() => availability.includes(false));
    await waitFor(() => source.available(SERIAL));
    expect(cloud.sessions).toHaveLength(2);
    expect(availability).toEqual([true, false, true]);
  });

  it('refreshes the token before it runs out and reconnects with the new one', async () => {
    await setup({ lifetimeS: 3, renewMarginMs: 2_000 });
    const firstRefresh = store.tokens!.refresh_token;
    await waitFor(() => cloud.sessions.length >= 2, 4000);
    await waitFor(() => cloud.links === 1);
    expect(cloud.sessions[1]!.token).not.toBe(cloud.sessions[0]!.token);
    expect(store.tokens!.refresh_token).not.toBe(firstRefresh);
    expect(source.available(SERIAL)).toBe(true);
    expect(source.status.state).toBe('running');
  });

  it('reads the shadows again on refresh', async () => {
    await setup();
    const before = published('/shadows/state/get').length;
    await source.refresh(SERIAL);
    expect(published('/shadows/state/get')).toHaveLength(before + 1);
  });

  it("reports the purifier's own online flag, and not the link to the cloud dropping", async () => {
    await setup();
    expect(source.online(SERIAL)).toBe(true);
    const online: boolean[] = [];
    source.on('online', (_serial, value) => online.push(value));
    cloud.setOnline(SERIAL, false);
    await waitFor(() => online.length === 1);
    expect(source.available(SERIAL)).toBe(false);
    expect(source.online(SERIAL)).toBe(false);
    cloud.setOnline(SERIAL, true);
    await waitFor(() => source.available(SERIAL));

    availability.length = 0;
    cloud.dropLinks();
    await waitFor(() => cloud.links === 1 && availability.length === 2 && source.available(SERIAL));
    expect(availability).toEqual([false, true]);
    expect(online).toEqual([false, true]);
  });

  it('drops purifiers that left the account', async () => {
    await setup();
    const removed: string[] = [];
    source.on('removed', (serial) => removed.push(serial));
    cloud.purifiers.delete(SERIAL);
    cloud.dropLinks();
    await waitFor(() => removed.length > 0);
    expect(source.devices()).toEqual([]);
  });

  it('asks for a login when there are no tokens, or the refresh is refused', async () => {
    await setup({ tokens: null, wait: false });
    expect(source.status).toEqual({ state: 'error', message: 'Not logged in to the Bosch account' });
    await source.stop();
    await setup({ tokens: { access_token: 'x.e30.y', refresh_token: 'stale', expires_at: 0 }, wait: false });
    await waitFor(() => source.status.state === 'error');
    expect(source.status.message).toMatch(/The Bosch login has expired \(invalid_grant\); log in again/);
  });

  it('connects once logged in, and lets its purifiers go on logout', async () => {
    await setup({ tokens: null, wait: false });
    expect(source.connected).toBe(false);
    const url = new URL(auth.begin());
    await auth.complete(`com.bosch.tt.dashtt.pointt://app/login?code=abc&state=${url.searchParams.get('state')}`);
    await waitFor(() => source.available(SERIAL) && source.state(SERIAL).schedule_mode !== undefined);
    expect(source.status).toEqual({ state: 'running' });

    const removed: string[] = [];
    source.on('removed', (serial) => removed.push(serial));
    auth.logout();
    await waitFor(() => removed.length > 0);
    expect(removed).toEqual([SERIAL]);
    expect(source.devices()).toEqual([]);
    expect(source.connected).toBe(false);
    expect(cloud.links).toBe(0);
    expect(source.status).toEqual({ state: 'error', message: 'Logged out of the Bosch account' });
  });
});
