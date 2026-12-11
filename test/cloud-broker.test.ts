import { type AddressInfo, createServer, type Server } from 'node:net';

import { Aedes } from 'aedes';
import mqtt, { type IClientOptions } from 'mqtt';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { brokerOptions, type ClientIdStore, mqttConnector, newClientId } from '#lib/bacon/broker.js';
import { waitFor } from './support.js';

describe('broker requirements', () => {
  it('connects as the cloud broker requires', () => {
    const clientId = newClientId();
    expect(clientId).toMatch(/^[0-9a-f]{64}$/);
    expect(brokerOptions(clientId, { sub: 'user-1', token: 'tok' })).toMatchObject({
      protocolVersion: 5,
      clientId,
      username: 'user-1',
      password: 'tok',
      clean: true,
      reconnectPeriod: 0,
      wsOptions: { headers: { Authorization: 'Bearer tok' } },
    });
  });
});

/** aedes speaks MQTT 3.1.1 only, so the link is tested at protocol 4 over TCP. */
describe('mqtt link', () => {
  let broker: Aedes;
  let server: Server;
  let port: number;
  const seen: IClientOptions[] = [];
  /** Client ids the broker refuses whatever the credentials. */
  let refusedIds: Set<string>;
  const store = (id = newClientId()): ClientIdStore & { id: string } => ({
    id,
    get() {
      return this.id;
    },
    set(next) {
      this.id = next;
    },
  });
  const connector = (clientIds: ClientIdStore = store(), url = '') => mqttConnector({
    clientIds,
    url,
    connect: (_url, options) => {
      seen.push(options);
      return mqtt.connect(`mqtt://127.0.0.1:${port}`, { ...options, protocolVersion: 4, wsOptions: {} });
    },
  });

  beforeEach(async () => {
    broker = await Aedes.createBroker();
    refusedIds = new Set();
    broker.authenticate = (client, username, password, done) => {
      if (!refusedIds.has(client.id) && username === 'user-1' && password?.toString() === 'tok') {
        done(null, true);
        return;
      }
      done(Object.assign(new Error('Not authorized'), { returnCode: 5 as const }), false);
    };
    server = createServer(broker.handle);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => broker.close(() => resolve()));
  });

  it('subscribes, publishes and passes messages on', async () => {
    const link = await connector()({ sub: 'user-1', token: 'tok' });
    expect(seen.at(-1)).toMatchObject({ username: 'user-1', password: 'tok' });
    const messages: string[] = [];
    link.on('message', (topic, payload) => messages.push(`${topic} ${payload.toString()}`));
    await link.subscribe('users/user-1/#');
    await link.publish('users/user-1/devices/X/shadows/state/get', 'hello');
    await waitFor(() => messages.length > 0);
    expect(messages).toEqual(['users/user-1/devices/X/shadows/state/get hello']);
    const closed = new Promise((resolve) => link.once('close', () => resolve(true)));
    await link.end();
    expect(await closed).toBe(true);
  });

  it('rejects when the broker refuses the credentials, and keeps the client id', async () => {
    const ids = store();
    const before = ids.id;
    await expect(connector(ids)({ sub: 'user-1', token: 'wrong' })).rejects.toThrow(/Not authorized/);
    expect(ids.id).toBe(before);
  });

  it('replaces a client id the broker refuses with one it accepts', async () => {
    const ids = store();
    const stale = ids.id;
    refusedIds.add(stale);
    const link = await connector(ids)({ sub: 'user-1', token: 'tok' });
    expect(ids.id).not.toBe(stale);
    expect(ids.id).toMatch(/^[0-9a-f]{64}$/);
    expect(seen.slice(-2).map((o) => o.clientId)).toEqual([stale, ids.id]);
    await link.end();
  });
});
