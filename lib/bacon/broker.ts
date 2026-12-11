/**
 * The connection to the cloud's MQTT broker, behind a small `BrokerLink` so
 * the source can run against the fake cloud. What the broker requires
 * (docs/cloud.md, Broker; anything else is CONNACK 135 "Not authorized"):
 *
 * - MQTT 5 over WSS, with the access token as a Bearer header in the
 *   WebSocket handshake;
 * - a client id of 64 lowercase hex characters, stable per installation;
 * - username = the token's `sub`, password = the access token.
 *
 * The password is the token, so a link lives as long as its token; the source
 * opens a new link after each refresh. Maximum QoS is 1; the shadow service
 * takes publishes at QoS 0.
 *
 * The broker can refuse an installation's client id for good while it takes
 * the same token under a new one (docs/cloud.md, Broker). On "Not authorized"
 * the connector tries once with a new id, and keeps it only if it is accepted.
 */

import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';

import { BROKER_URL, USER_AGENT } from './endpoints.js';
import type { Logger } from './log.js';

export interface BrokerEvents {
  message: [topic: string, payload: Buffer];
  close: [];
}

export interface BrokerLink extends EventEmitter<BrokerEvents> {
  subscribe(topic: string): Promise<void>;
  publish(topic: string, payload: string): Promise<void>;
  end(): Promise<void>;
}

export interface BrokerSession {
  sub: string;
  token: string;
}

export type BrokerConnect = (session: BrokerSession) => Promise<BrokerLink>;

/** A new client id: 64 lowercase hex characters. Keep it per installation. */
export function newClientId(): string {
  return createHash('sha256').update(randomBytes(32)).digest('hex');
}

export function brokerOptions(clientId: string, session: BrokerSession): IClientOptions {
  return {
    protocolVersion: 5,
    clientId,
    username: session.sub,
    password: session.token,
    clean: true,
    keepalive: 60,
    connectTimeout: 20_000,
    reconnectPeriod: 0,
    wsOptions: { headers: { Authorization: `Bearer ${session.token}`, 'User-Agent': USER_AGENT } },
  };
}

/** Where the installation's client id is kept. */
export interface ClientIdStore {
  get(): string;
  set(clientId: string): void;
}

export interface MqttConnectorOptions {
  clientIds: ClientIdStore;
  url?: string;
  logger?: Logger;
  /** Replaced in tests. */
  connect?: (url: string, options: IClientOptions) => MqttClient;
}

/** CONNACK "Not authorized": reason 135 in MQTT 5, return code 5 in MQTT 3.1.1. */
function notAuthorized(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return code === 135 || code === 5;
}

/** Connects with mqtt.js; resolves on CONNACK. */
export function mqttConnector(
  { clientIds, url = BROKER_URL, logger, connect = mqtt.connect }: MqttConnectorOptions,
): BrokerConnect {
  const open = (clientId: string, session: BrokerSession) => openLink(connect(url, brokerOptions(clientId, session)));
  return async (session) => {
    try {
      return await open(clientIds.get(), session);
    } catch (err) {
      if (!notAuthorized(err)) throw err;
      const fresh = newClientId();
      let link: BrokerLink;
      try {
        link = await open(fresh, session);
      } catch {
        // Refused under a new id as well: the credentials are at fault, not the id.
        throw err;
      }
      clientIds.set(fresh);
      logger?.warn('Bosch cloud: the broker refused the client id; using a new one from now on');
      return link;
    }
  };
}

async function openLink(client: MqttClient): Promise<BrokerLink> {
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      client.off('error', fail);
      client.off('close', closed);
    };
    const fail = (err: Error) => {
      done();
      client.end(true);
      reject(err);
    };
    const closed = () => fail(new Error('the broker closed the connection before accepting it'));
    client.once('connect', () => {
      done();
      resolve();
    });
    client.on('error', fail);
    client.on('close', closed);
  });
  return new MqttLink(client);
}

class MqttLink extends EventEmitter<BrokerEvents> implements BrokerLink {
  readonly #client: MqttClient;

  constructor(client: MqttClient) {
    super();
    this.#client = client;
    client.on('message', (topic, payload) => this.emit('message', topic, payload));
    client.on('close', () => this.emit('close'));
    client.on('error', () => {
      // A close follows.
    });
  }

  async subscribe(topic: string): Promise<void> {
    await this.#client.subscribeAsync(topic, { qos: 1 });
  }

  async publish(topic: string, payload: string): Promise<void> {
    await this.#client.publishAsync(topic, payload, { qos: 0 });
  }

  async end(): Promise<void> {
    await this.#client.endAsync();
  }
}
