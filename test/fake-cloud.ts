/**
 * A stand-in for the Bosch cloud, for tests and for working on the app
 * without an account: the login and claiming endpoints as a `fetch`, and the
 * broker as in-memory links. Its purifiers copy what the cloud spike saw
 * (docs/cloud.md):
 *
 * - a `desired` write is echoed on `update/accepted` at once, and the
 *   purifier's `reported` follows after a delay;
 * - entering `silent` turns the light ring off and marks it `ro` in
 *   `topics/meta`; leaving it turns the ring back on; a write to an `ro` field
 *   is ignored;
 * - after the schedule is switched on, `commands/force_schedule` applies the
 *   schedule's current setting (night mode here).
 *
 * The sample data comes from the spike's captures, with the serials, network
 * and time zone replaced.
 */

import { EventEmitter } from 'node:events';

import type { CloudTokens } from '#lib/bacon/auth.js';
import type { BrokerConnect, BrokerEvents, BrokerLink, BrokerSession } from '#lib/bacon/broker.js';
import { CLAIMING_URL, TOKEN_URL } from '#lib/bacon/endpoints.js';
import type { Doc } from '#lib/bacon/purifier.js';

export const SAMPLE_CLOUD_SERIAL = 'TEST-000-000000-0000000001';

export interface FakeCloudPurifier {
  reported: Doc;
  schedule: Doc;
  meta: Doc;
  info: Doc;
  sensor: Doc;
}

export function samplePurifier(): FakeCloudPurifier {
  return {
    reported: {
      powerEnabled: true,
      opMode: 'auto',
      childLockEnabled: false,
      fanSpeed: 1,
      onTimer: 0,
      offTimer: 0,
      lightEnabled: true,
      filterReset: false,
      displayEnabled: true,
      dataLakeBasePublishInterval: 1800,
    },
    schedule: { env: 'prod', idx: 0, on: false, schedules: 'H4sIAAAAAAAAA', type: 'remote', tz: 'Europe/Berlin' },
    meta: {
      shadows: {
        state: {
          powerEnabled: { type: 'boolean', ro: false },
          opMode: { type: 'string', enum: ['auto', 'manual', 'silent'], ro: false },
          childLockEnabled: { type: 'boolean', ro: false },
          fanSpeed: { type: 'int', min: 1, max: 3, step: 1, ro: false },
          onTimer: { type: 'int', unit: 'min', min: 0, max: 720, step: 60, ro: false },
          offTimer: { type: 'int', unit: 'min', min: 0, max: 720, step: 60, ro: false },
          lightEnabled: { type: 'boolean', ro: false },
          filterReset: { type: 'boolean', ro: false },
          displayEnabled: { type: 'boolean', ro: false },
        },
        schedule: {
          env: { type: 'string', ro: true },
          type: { type: 'string', enum: ['local', 'remote'], ro: true },
          tz: { type: 'string', ro: false },
          on: { type: 'boolean', ro: false },
          idx: { type: 'int', ro: false },
          schedules: { type: 'string', ro: false },
        },
      },
      topics: {
        sensor: {
          timestamp: { type: 'int' },
          airQuality: { type: 'int', min: 1, max: 4 },
          'pm2.5': { type: 'int', unit: 'µg/m3', min: 1, max: 999 },
          pm2_5: { type: 'int', unit: 'µg/m3', min: 1, max: 999 },
          filterCapacity: { type: 'int', unit: '%', min: 0, max: 100 },
        },
      },
      features: { history: ['AP_BASE'] },
    },
    info: {
      online: true,
      timestamp: 1796070794,
      gateway: { serialNumber: SAMPLE_CLOUD_SERIAL, hardwareVersion: 'G10-3', firmwareVersion: '1.0.1' },
      network: { mac: '00:00:00:00:00:00', ssid: 'SG9tZQ==', signalQuality: 'excellent' },
      matterOnboarding: {
        commissioningWindowOpen: false,
        commissioned: true,
        fabrics: [{ vendorId: 4447, label: 'Home' }],
      },
      appliance: { type: 'air_4000i', serialNumber: '0000000000', firmwareVersion: '00.00.02' },
    },
    sensor: { timestamp: 1796077582, airQuality: 1, 'pm2.5': 8, pm2_5: 8, filterCapacity: 93 },
  };
}

export interface FakeCloudOptions {
  serials?: string[];
  /** `appliance.type` by serial, for appliances that are not the sample Air 4000i. */
  types?: Record<string, string>;
  /** How long the simulated purifier takes to report after a write. */
  reportDelayMs?: number;
  tokenLifetimeS?: number;
  sub?: string;
}

const typeOf = (p: FakeCloudPurifier) => (p.info.appliance as Doc).type;

const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export class FakeCloud {
  readonly sub: string;
  readonly purifiers = new Map<string, FakeCloudPurifier>();
  /** What clients published, in order. */
  readonly published: { topic: string; payload: string }[] = [];
  /** Every broker connection, with the token it used. */
  readonly sessions: BrokerSession[] = [];
  /** Every HTTP request: method and path. */
  readonly requests: string[] = [];
  /** When set, the purifier never reports (writes are accepted, nothing follows). */
  muted = false;
  readonly #reportDelayMs: number;
  readonly #lifetimeS: number;
  readonly #links = new Set<FakeLink>();
  #issued = 0;
  #access = new Map<string, number>();
  #refresh?: string;

  constructor(options: FakeCloudOptions = {}) {
    this.sub = options.sub ?? '00000000-0000-4000-8000-000000000001';
    for (const serial of options.serials ?? [SAMPLE_CLOUD_SERIAL]) {
      const p = samplePurifier();
      const type = options.types?.[serial];
      if (type) p.info.appliance = { ...(p.info.appliance as Doc), type };
      this.purifiers.set(serial, p);
    }
    this.#reportDelayMs = options.reportDelayMs ?? 20;
    this.#lifetimeS = options.tokenLifetimeS ?? 3600;
  }

  /** Tokens as a login would give them. */
  login(now = Date.now()): CloudTokens {
    const body = this.#issue(now);
    return {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_at: now + body.expires_in * 1000,
    };
  }

  /** Expires every access token issued so far, as time passing would. */
  expireTokens(): void {
    for (const token of this.#access.keys()) this.#access.set(token, 0);
  }

  get links(): number {
    return this.#links.size;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? 'GET';
    this.requests.push(`${method} ${url.pathname}`);
    const json = (status: number, body?: unknown) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (url.href === TOKEN_URL) {
      const body = init?.body;
      const form = body instanceof URLSearchParams ? body : new URLSearchParams(typeof body === 'string' ? body : '');
      if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') !== this.#refresh) {
        return json(400, { error: 'invalid_grant' });
      }
      return json(200, this.#issue(Date.now()));
    }
    if (url.origin === new URL(CLAIMING_URL).origin) {
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      if (!this.#valid(auth.replace(/^Bearer /, ''))) return json(401, { message: 'Unauthorized' });
      if (url.pathname === '/v2/users/self/devices') {
        return json(
          200,
          [...this.purifiers.keys()].map((serialNumber) => ({
            serialNumber,
            userId: this.sub,
            type: 'commissioning',
            region: 'eu-central-1',
          })),
        );
      }
      if (url.pathname === '/v1/users/self/live') return new Response(null, { status: 204 });
    }
    return json(404, { message: 'Not found' });
  }) as typeof fetch;

  readonly connect: BrokerConnect = async (session) => {
    this.sessions.push(session);
    if (session.sub !== this.sub || !this.#valid(session.token)) throw new Error('Connection refused: Not authorized');
    const link = new FakeLink(this, session);
    this.#links.add(link);
    return link;
  };

  /** Drops every broker connection, as a network blip would. */
  dropLinks(): void {
    for (const link of [...this.#links]) link.drop();
  }

  setSensor(serial: string, item: Doc): void {
    const p = this.purifiers.get(serial);
    if (!p) return;
    p.sensor = { ...p.sensor, ...item };
    this.#send(serial, 'topics/sensor', { deviceType: typeOf(p), items: [p.sensor] });
  }

  setOnline(serial: string, online: boolean): void {
    const p = this.purifiers.get(serial);
    if (!p) return;
    p.info = { ...p.info, online };
    this.#send(serial, 'topics/info', p.info);
  }

  /** Changes the purifier's state as if from its own buttons. */
  report(serial: string, changes: Doc): void {
    const p = this.purifiers.get(serial);
    if (!p) return;
    this.#apply(serial, p, changes);
  }

  /** @internal */
  unlink(link: FakeLink): void {
    this.#links.delete(link);
  }

  /** @internal A client's publish. */
  handle(topic: string, payload: string): void {
    this.published.push({ topic, payload });
    const m = /^users\/([^/]+)\/devices\/([^/]+)\/(.+)$/.exec(topic);
    if (m?.[1] !== this.sub) return;
    const serial = m[2]!;
    const path = m[3]!;
    const p = this.purifiers.get(serial);
    if (!p) return;
    const desired = (() => {
      try {
        return ((JSON.parse(payload) as { state?: { desired?: Doc } }).state?.desired) ?? {};
      } catch {
        return {};
      }
    })();
    switch (path) {
      case 'shadows/state/get':
        this.#send(serial, 'shadows/state/get/accepted', {
          state: { desired: { ...p.reported }, reported: { ...p.reported } },
        });
        return;
      case 'shadows/schedule/get':
        this.#send(serial, 'shadows/schedule/get/accepted', { state: { reported: { ...p.schedule } } });
        return;
      case 'shadows/state/update':
        this.#send(serial, 'shadows/state/update/accepted', { state: { desired } });
        if (!this.muted) this.#later(() => this.#apply(serial, p, desired));
        return;
      case 'shadows/schedule/update':
        this.#send(serial, 'shadows/schedule/update/accepted', { state: { desired } });
        if (!this.muted) {
          this.#later(() => {
            p.schedule = { ...p.schedule, ...desired };
            const { schedules: _blob, ...reported } = p.schedule;
            this.#send(serial, 'shadows/schedule/update/accepted', { state: { desired: null, reported } });
          });
        }
        return;
      case 'commands/force_schedule':
        if (p.schedule.on === true) this.#later(() => this.#apply(serial, p, { powerEnabled: true, opMode: 'silent' }));
        return;
      default:
        return;
    }
  }

  /** @internal Retained topics and the device list, on subscribe. */
  greet(link: FakeLink): void {
    link.deliver(`users/${this.sub}/devices`, [...this.purifiers.keys()].map((serialNumber) => ({ serialNumber })));
    for (const [serial, p] of this.purifiers) {
      const base = `users/${this.sub}/devices/${serial}`;
      link.deliver(`${base}/topics/meta`, p.meta);
      link.deliver(`${base}/topics/info`, p.info);
      link.deliver(`${base}/topics/sensor`, { deviceType: typeOf(p), items: [p.sensor] });
    }
  }

  /** The purifier applies a change and reports what actually changed. */
  #apply(serial: string, p: FakeCloudPurifier, desired: Doc): void {
    const meta = (p.meta.shadows as Doc).state as Record<string, Doc>;
    const next = { ...p.reported };
    for (const [key, value] of Object.entries(desired)) {
      if (meta[key]?.ro === true) continue;
      next[key] = value;
    }
    if (desired.filterReset === true) {
      next.filterReset = false;
      this.setSensor(serial, { filterCapacity: 100 });
    }
    const wasSilent = p.reported.opMode === 'silent';
    const silent = next.opMode === 'silent';
    if (silent && !wasSilent) next.lightEnabled = false;
    if (!silent && wasSilent) next.lightEnabled = true;
    if (silent !== wasSilent) {
      meta.lightEnabled = { ...meta.lightEnabled, ro: silent };
      this.#send(serial, 'topics/meta', p.meta);
    }
    const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => p.reported[k] !== v));
    p.reported = next;
    if (Object.keys(changed).length) {
      this.#send(serial, 'shadows/state/update/accepted', { state: { reported: changed } });
    }
  }

  #later(fn: () => void): void {
    setTimeout(fn, this.#reportDelayMs).unref();
  }

  #send(serial: string, path: string, body: unknown): void {
    for (const link of this.#links) link.deliver(`users/${this.sub}/devices/${serial}/${path}`, body);
  }

  #issue(now: number): { access_token: string; refresh_token: string; expires_in: number; token_type: string } {
    const n = ++this.#issued;
    const access = `${enc({ alg: 'none' })}.${
      enc({ sub: this.sub, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + this.#lifetimeS, n })
    }.fake`;
    this.#access.set(access, now + this.#lifetimeS * 1000);
    this.#refresh = `refresh-${n}-${'x'.repeat(40)}`;
    return { access_token: access, refresh_token: this.#refresh, expires_in: this.#lifetimeS, token_type: 'Bearer' };
  }

  #valid(token: string): boolean {
    return (this.#access.get(token) ?? 0) > Date.now();
  }
}

class FakeLink extends EventEmitter<BrokerEvents> implements BrokerLink {
  readonly #cloud: FakeCloud;
  readonly #session: BrokerSession;
  #open = true;
  #subscribed = false;

  constructor(cloud: FakeCloud, session: BrokerSession) {
    super();
    this.#cloud = cloud;
    this.#session = session;
  }

  async subscribe(topic: string): Promise<void> {
    if (topic !== `users/${this.#session.sub}/#`) return;
    this.#subscribed = true;
    queueMicrotask(() => this.#cloud.greet(this));
  }

  async publish(topic: string, payload: string): Promise<void> {
    if (!this.#open) throw new Error('connection closed');
    this.#cloud.handle(topic, payload);
  }

  async end(): Promise<void> {
    this.drop();
  }

  deliver(topic: string, body: unknown): void {
    if (!this.#open || !this.#subscribed) return;
    const payload = Buffer.from(body === '' ? '' : JSON.stringify(body));
    queueMicrotask(() => {
      if (this.#open) this.emit('message', topic, payload);
    });
  }

  drop(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#cloud.unlink(this);
    queueMicrotask(() => this.emit('close'));
  }
}
