/**
 * The cloud source: the Bosch account's devices through the cloud's
 * MQTT broker and device shadows (docs/cloud.md).
 *
 * - On connect it subscribes `users/{sub}/#`, asks each purifier's state and
 *   schedule shadows, and receives the retained `meta`, `info` and `sensor`.
 * - A link lives as long as its access token: shortly before the token runs
 *   out the source refreshes it and opens a new link; the broker would
 *   otherwise drop the old one about 10 minutes after expiry. Any other
 *   drop reconnects with a growing delay.
 * - The presence heartbeat goes out on connect and every 5 minutes.
 * - A write publishes a `desired` document and resolves once the purifier's
 *   `reported` shows it (docs/cloud.md, Writes); after 5 s it is published
 *   once more, then given up. Writes to one device run one at a time.
 * - A login made while it runs connects it; a logout disconnects it and its
 *   purifiers leave (`removed`).
 */

import { EventEmitter } from 'node:events';

import type { CloudApi } from './api.js';
import { AuthError, type CloudAuth } from './auth.js';
import type { BrokerConnect, BrokerLink } from './broker.js';
import { isSupported, unsupportedReason } from './families.js';
import type { Logger } from './log.js';
import {
  applianceType,
  type CloudPurifier,
  type CloudWrite,
  decode,
  describe,
  type Doc,
  planWrite,
  shows,
} from './purifier.js';
import {
  type DeviceSource,
  type PartialState,
  type SourceDevice,
  type SourceEvents,
  type SourceStatus,
  type Value,
  WriteError,
} from './types.js';

export interface CloudSourceOptions {
  auth: CloudAuth;
  api: CloudApi;
  connect: BrokerConnect;
  logger: Logger;
  heartbeatMs?: number;
  /** How long a write waits for the purifier's report before it is sent again. */
  echoTimeoutMs?: number;
  /** How long before the token runs out it is refreshed and the link renewed. */
  renewMarginMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  now?: () => number;
}

interface Entry {
  serial: string;
  raw: CloudPurifier;
  /** `topics/sensor` `deviceType`. */
  sensorType?: string;
  device?: SourceDevice;
  state: PartialState;
  available: boolean;
  /** `topics/info` `online` as last emitted. */
  online?: boolean;
  lastOn?: string;
  queue: Promise<unknown>;
  /** The link the shadows were last asked on; they are asked once the appliance is known to be supported. */
  askedOn?: BrokerLink;
  /** The appliance type, when this app doesn't support it: its messages are dropped. */
  ignored?: string;
}

type Outcome = 'ok' | 'timeout';

interface Waiter {
  serial: string;
  shadow: 'state' | 'schedule';
  kind: 'reported' | 'accepted' | 'get';
  desired?: Doc;
  settle: (outcome: Outcome | Error) => void;
}

const rec = (
  value: unknown,
): Doc | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Doc) : undefined);

export class CloudSource extends EventEmitter<SourceEvents> implements DeviceSource {
  readonly kind = 'cloud';
  readonly #auth: CloudAuth;
  readonly #api: CloudApi;
  readonly #connectBroker: BrokerConnect;
  readonly #logger: Logger;
  readonly #heartbeatMs: number;
  readonly #echoTimeoutMs: number;
  readonly #renewMarginMs: number;
  readonly #reconnectMinMs: number;
  readonly #reconnectMaxMs: number;
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  readonly #waiters = new Set<Waiter>();
  #status: SourceStatus = { state: 'stopped' };
  #running = false;
  #link?: BrokerLink;
  #root = '';
  #connecting?: Promise<void>;
  #delay: number;
  #reconnectTimer?: NodeJS.Timeout;
  #renewTimer?: NodeJS.Timeout;
  #heartbeatTimer?: NodeJS.Timeout;

  constructor(options: CloudSourceOptions) {
    super();
    this.#auth = options.auth;
    this.#api = options.api;
    this.#connectBroker = options.connect;
    this.#logger = options.logger;
    this.#heartbeatMs = options.heartbeatMs ?? 300_000;
    this.#echoTimeoutMs = options.echoTimeoutMs ?? 5_000;
    this.#renewMarginMs = options.renewMarginMs ?? 120_000;
    this.#reconnectMinMs = options.reconnectMinMs ?? 2_000;
    this.#reconnectMaxMs = options.reconnectMaxMs ?? 60_000;
    this.#now = options.now ?? Date.now;
    this.#delay = this.#reconnectMinMs;
    // A login made while the source runs connects it.
    this.#auth.on('tokens', () => {
      if (this.#running && !this.#link) void this.#connect();
    });
    // Without a login the account's purifiers are no longer configured here:
    // they leave.
    this.#auth.on('loggedOut', (reason) => {
      void this.#disconnect().then(() => this.#forgetAll());
      this.#setStatus({ state: 'error', message: reason });
    });
  }

  get status(): SourceStatus {
    return this.#status;
  }

  get connected(): boolean {
    return this.#link !== undefined;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    if (!this.#auth.loggedIn) {
      this.#setStatus({ state: 'error', message: 'Not logged in to the Bosch account' });
      return;
    }
    void this.#connect();
  }

  async stop(): Promise<void> {
    this.#running = false;
    await this.#disconnect();
    this.#setStatus({ state: 'stopped' });
  }

  devices(): SourceDevice[] {
    return [...this.#entries.values()].flatMap((e) => (e.device ? [e.device] : []));
  }

  state(serial: string): PartialState {
    const entry = this.#entries.get(serial);
    return entry?.device ? { ...entry.state } : {};
  }

  available(serial: string): boolean {
    return this.#entries.get(serial)?.available ?? false;
  }

  online(serial: string): boolean | undefined {
    const entry = this.#entries.get(serial);
    return entry?.device ? entry.online : undefined;
  }

  async set(serial: string, property: string, value: Value): Promise<void> {
    const entry = this.#entries.get(serial);
    if (!entry?.device) throw new WriteError(`no device ${serial} in the Bosch account`);
    const run = entry.queue.then(() => this.#write(entry, property, value));
    entry.queue = run.catch(() => {});
    await run;
  }

  async refresh(serial: string): Promise<void> {
    const link = this.#link;
    if (!link || !this.#entries.get(serial)?.device) return;
    const got = this.#wait({ serial, shadow: 'state', kind: 'get' });
    await this.#requestShadows(link, serial);
    await got;
  }

  async #write(entry: Entry, property: string, value: Value): Promise<void> {
    const device = entry.device!;
    const write = planWrite(property, value, { raw: entry.raw, device, lastOn: entry.lastOn });
    if (!write) return;
    const link = this.#link;
    if (!link) throw new WriteError('not connected to the Bosch cloud');
    if (!entry.available) throw new WriteError(`${device.model} ${device.serial} is offline in the Bosch cloud`);
    const topic = `${this.#root}/devices/${entry.serial}/shadows/${write.shadow}/update`;
    const payload = JSON.stringify({ state: { desired: write.desired } });
    if (await this.#publishAndWait(link, topic, payload, entry.serial, write) !== 'ok') {
      throw new WriteError(`no answer from ${device.model} ${device.serial} through the Bosch cloud`);
    }
    if (write.after === 'force_schedule') {
      await link.publish(`${this.#root}/devices/${entry.serial}/commands/force_schedule`, '');
    }
  }

  async #publishAndWait(
    link: BrokerLink,
    topic: string,
    payload: string,
    serial: string,
    write: CloudWrite,
  ): Promise<Outcome> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const waiting = this.#wait({ serial, shadow: write.shadow, kind: write.confirm, desired: write.desired });
      await link.publish(topic, payload);
      const outcome = await waiting;
      if (outcome === 'ok') return outcome;
      if (attempt === 1) {
        this.#logger.debug(`No echo from ${serial} within ${this.#echoTimeoutMs} ms; publishing again`);
      }
    }
    return 'timeout';
  }

  /** Resolves when the waiter is met, or with 'timeout'; rejects with a WriteError on a refusal. */
  async #wait(waiter: Omit<Waiter, 'settle'>): Promise<Outcome> {
    const entry = this.#entries.get(waiter.serial);
    if (waiter.kind === 'reported' && waiter.desired && entry) {
      const doc = waiter.shadow === 'state' ? entry.raw.reported : entry.raw.schedule;
      if (shows(doc, waiter.desired)) return 'ok';
    }
    return new Promise<Outcome>((resolve, reject) => {
      const timer = setTimeout(() => full.settle('timeout'), this.#echoTimeoutMs);
      const full: Waiter = {
        ...waiter,
        settle: (outcome) => {
          clearTimeout(timer);
          this.#waiters.delete(full);
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        },
      };
      this.#waiters.add(full);
    });
  }

  async #connect(): Promise<void> {
    this.#connecting ??= this.#doConnect().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #doConnect(): Promise<void> {
    clearTimeout(this.#reconnectTimer);
    if (!this.#running) return;
    if (!this.#link) this.#setStatus({ state: 'starting', message: 'connecting to the Bosch cloud' });
    try {
      const token = await this.#auth.accessToken();
      const sub = this.#auth.sub;
      if (!sub) throw new AuthError('The Bosch token carries no user id; log in again', true);
      await this.#loadDeviceList();
      const link = await this.#connectBroker({ sub, token });
      if (!this.#running || !this.#auth.loggedIn) {
        await link.end();
        return;
      }
      const old = this.#link;
      this.#link = link;
      this.#root = `users/${sub}`;
      link.on('message', (topic, payload) => this.#onMessage(topic, payload));
      link.on('close', () => {
        if (this.#link === link) this.#onLinkClosed();
      });
      await link.subscribe(`${this.#root}/#`);
      if (old) void old.end().catch(() => {});
      this.#delay = this.#reconnectMinMs;
      this.#logger.info(`Connected to the Bosch cloud${old ? ' with a new token' : ''}`);
      this.#setStatus({ state: 'running' });
      for (const entry of this.#entries.values()) this.#askShadows(entry);
      for (const entry of this.#entries.values()) this.#update(entry);
      this.#scheduleRenew();
      this.#startHeartbeat();
    } catch (err) {
      if (err instanceof AuthError && err.needsLogin) {
        this.#setStatus({ state: 'error', message: err.message });
        return;
      }
      const delay = this.#delay;
      this.#delay = Math.min(delay * 2, this.#reconnectMaxMs);
      const message = `Bosch cloud: ${(err as Error).message}; retrying in ${Math.round(delay / 1000)} s`;
      this.#logger.warn(message);
      if (!this.#link) this.#setStatus({ state: 'error', message });
      this.#reconnectTimer = setTimeout(() => void this.#connect(), delay);
    }
  }

  async #loadDeviceList(): Promise<void> {
    try {
      this.#syncDeviceList((await this.#api.devices()).map((d) => d.serialNumber));
    } catch (err) {
      // The broker pushes the list too (`users/{sub}/devices`).
      this.#logger.warn(`Bosch cloud: the device list failed: ${(err as Error).message}`);
    }
  }

  #syncDeviceList(serials: string[]): void {
    for (const serial of serials) this.#entry(serial);
    for (const [serial, entry] of this.#entries) {
      if (serials.includes(serial)) continue;
      this.#entries.delete(serial);
      if (entry.device) {
        this.#logger.info(`Bosch cloud: ${entry.device.model} ${serial} left the account`);
        this.emit('removed', serial);
      }
    }
  }

  #forgetAll(): void {
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    for (const entry of entries) if (entry.device) this.emit('removed', entry.serial);
  }

  #entry(serial: string): Entry {
    let entry = this.#entries.get(serial);
    if (!entry) {
      entry = { serial, raw: { reported: {} }, state: {}, available: false, queue: Promise.resolve() };
      this.#entries.set(serial, entry);
    }
    return entry;
  }

  /**
   * Asks for a device's shadows once per link. An appliance whose type is
   * not known yet waits for its retained `topics/info` or sensor reading, so
   * nothing is asked of appliances this app doesn't support.
   */
  #askShadows(entry: Entry): void {
    const link = this.#link;
    const type = applianceType(entry.raw, entry.sensorType);
    if (!link || entry.ignored || entry.askedOn === link || type === undefined || !isSupported(type)) return;
    entry.askedOn = link;
    void this.#requestShadows(link, entry.serial);
  }

  /** An appliance this app doesn't support: logged once, then left alone. */
  #ignore(entry: Entry, type: string): void {
    entry.ignored = type;
    entry.raw = { reported: {} };
    entry.state = {};
    this.#logger.info(`Bosch cloud: ${entry.serial} is ${type}, ${unsupportedReason(type)}; ignored`);
    if (entry.device) {
      entry.device = undefined;
      this.emit('removed', entry.serial);
    }
  }

  async #requestShadows(link: BrokerLink, serial: string): Promise<void> {
    const base = `${this.#root}/devices/${serial}/shadows`;
    try {
      await link.publish(`${base}/state/get`, '');
      await link.publish(`${base}/schedule/get`, '');
    } catch (err) {
      this.#logger.debug(`Bosch cloud: asking ${serial}'s shadows failed: ${(err as Error).message}`);
    }
  }

  #onLinkClosed(): void {
    this.#link = undefined;
    clearInterval(this.#heartbeatTimer);
    clearTimeout(this.#renewTimer);
    for (const entry of this.#entries.values()) this.#update(entry);
    if (!this.#running) return;
    this.#logger.warn('Disconnected from the Bosch cloud; reconnecting');
    this.#setStatus({ state: 'starting', message: 'reconnecting to the Bosch cloud' });
    const delay = this.#delay;
    this.#delay = Math.min(delay * 2, this.#reconnectMaxMs);
    this.#reconnectTimer = setTimeout(() => void this.#connect(), delay);
  }

  async #disconnect(): Promise<void> {
    clearTimeout(this.#reconnectTimer);
    clearTimeout(this.#renewTimer);
    clearInterval(this.#heartbeatTimer);
    const link = this.#link;
    this.#link = undefined;
    for (const entry of this.#entries.values()) this.#update(entry);
    await link?.end().catch(() => {});
  }

  /** Refreshes the token shortly before it runs out, then opens a new link with it. */
  #scheduleRenew(): void {
    clearTimeout(this.#renewTimer);
    const expiresAt = this.#auth.expiresAt;
    if (expiresAt === undefined) return;
    const delay = Math.max(1_000, expiresAt - this.#renewMarginMs - this.#now());
    this.#renewTimer = setTimeout(() => {
      void this.#auth.refresh().then(
        () => this.#connect(),
        (err: Error) => this.#logger.warn(`Bosch cloud: token refresh failed: ${err.message}`),
      );
    }, delay);
    this.#renewTimer.unref();
  }

  #startHeartbeat(): void {
    clearInterval(this.#heartbeatTimer);
    const beat = () =>
      void this.#api.live().catch((err: Error) => this.#logger.debug(`Bosch cloud heartbeat failed: ${err.message}`));
    beat();
    this.#heartbeatTimer = setInterval(beat, this.#heartbeatMs);
    this.#heartbeatTimer.unref();
  }

  #onMessage(topic: string, payload: Buffer): void {
    if (!topic.startsWith(`${this.#root}/`)) return;
    const rest = topic.slice(this.#root.length + 1);
    const text = payload.toString('utf8');
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      return;
    }
    if (rest === 'devices') {
      if (Array.isArray(body)) {
        this.#syncDeviceList(
          body.flatMap((d) => (typeof rec(d)?.serialNumber === 'string' ? [String(rec(d)!.serialNumber)] : [])),
        );
      }
      return;
    }
    const m = /^devices\/([^/]+)\/(.+)$/.exec(rest);
    if (!m) return;
    const [, serial, path] = m as unknown as [string, string, string];
    const entry = this.#entry(serial);
    if (entry.ignored) return;
    const doc = rec(body);
    const state = rec(doc?.state);
    const reported = rec(state?.reported);
    switch (path) {
      case 'shadows/state/get/accepted':
        entry.raw.reported = { ...reported };
        break;
      case 'shadows/state/update/accepted':
        if (reported) entry.raw.reported = { ...entry.raw.reported, ...reported };
        break;
      case 'shadows/schedule/get/accepted':
        if (reported) entry.raw.schedule = { ...reported };
        break;
      case 'shadows/schedule/update/accepted':
        if (reported) entry.raw.schedule = { ...entry.raw.schedule, ...reported };
        break;
      case 'topics/meta':
        if (doc) entry.raw.meta = doc;
        break;
      case 'topics/info':
        if (doc) entry.raw.info = doc;
        break;
      case 'topics/sensor': {
        const item = rec(Array.isArray(doc?.items) ? (doc.items as unknown[])[0] : undefined);
        if (item) entry.raw.sensor = item;
        if (typeof doc?.deviceType === 'string') entry.sensorType = doc.deviceType;
        break;
      }
      default:
        break;
    }
    const type = applianceType(entry.raw, entry.sensorType);
    if (type !== undefined && !isSupported(type)) {
      this.#ignore(entry, type);
      return;
    }
    this.#askShadows(entry);
    this.#update(entry);
    this.#checkWaiters(entry, path, state);
  }

  #checkWaiters(entry: Entry, path: string, state: Doc | undefined): void {
    for (const waiter of [...this.#waiters]) {
      if (waiter.serial !== entry.serial) continue;
      const base = `shadows/${waiter.shadow}`;
      if (path === `${base}/update/rejected` && waiter.kind !== 'get') {
        waiter.settle(new WriteError(`the Bosch cloud refused the write (${JSON.stringify(state ?? {})})`));
      } else if (waiter.kind === 'get' && path === `${base}/get/accepted`) {
        waiter.settle('ok');
      } else if (
        waiter.kind === 'accepted' && path === `${base}/update/accepted`
        && shows(rec(state?.desired), waiter.desired ?? {})
      ) {
        waiter.settle('ok');
      } else if (waiter.kind === 'reported' && path.startsWith(base) && path.endsWith('/accepted')) {
        const doc = waiter.shadow === 'state' ? entry.raw.reported : entry.raw.schedule;
        if (shows(doc, waiter.desired ?? {})) waiter.settle('ok');
      }
    }
  }

  /** Describes the device and emits what changed: the device, its values, its availability. */
  #update(entry: Entry): void {
    const device = describe(entry.serial, entry.raw, entry.sensorType);
    if (!device) return;
    if (!entry.device || JSON.stringify(device) !== JSON.stringify(entry.device)) {
      if (!entry.device) this.#logger.info(`Bosch cloud: ${device.model} ${device.serial}`);
      entry.device = device;
      this.emit('device', device);
    }
    const next = decode(entry.raw, device.fanModes);
    const changed: PartialState = {};
    for (const [key, value] of Object.entries(next)) if (entry.state[key] !== value) changed[key] = value;
    if (typeof next.fan_mode === 'string' && next.fan_mode !== 'off') entry.lastOn = next.fan_mode;
    if (Object.keys(changed).length) {
      entry.state = { ...entry.state, ...changed };
      this.emit('state', entry.serial, changed);
    }
    const online = entry.raw.info?.online;
    if (typeof online === 'boolean' && online !== entry.online) {
      entry.online = online;
      this.emit('online', entry.serial, online);
    }
    const available = this.#link !== undefined && online === true;
    if (available !== entry.available) {
      entry.available = available;
      this.emit('availability', entry.serial, available);
    }
  }

  #setStatus(status: SourceStatus): void {
    if (JSON.stringify(status) === JSON.stringify(this.#status)) return;
    this.#status = status;
    this.emit('status');
  }
}
