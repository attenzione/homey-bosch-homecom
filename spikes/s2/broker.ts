/**
 * Connects to the cloud broker: MQTT 5 over WSS. What the broker requires:
 * - the Bearer token in the WebSocket handshake;
 * - a client identifier of 64 lowercase hex characters (anything else is
 *   refused with CONNACK 135 "Not authorized");
 * - MQTT CONNECT username = the token's `sub`, password = the access token.
 * Shared by watch.ts and write.ts.
 *
 * CLIENT_ID env overrides the identifier (default: a fresh 64-hex id).
 */

import { createHash, randomBytes } from 'node:crypto';

import mqtt, { type MqttClient } from 'mqtt';

import { BROKER, USER_AGENT, freshTokens, jwtClaims } from './common.ts';

export interface Session {
  client: MqttClient;
  sub: string;
  root: string;
}

export async function connect(log: (line: string) => void = console.log): Promise<Session> {
  const tokens = await freshTokens();
  const sub = String(jwtClaims(tokens.access_token).sub);
  const clientId = process.env.CLIENT_ID ?? createHash('sha256').update(randomBytes(16)).digest('hex');
  log(`connecting to ${BROKER} (MQTT 5), client id ${clientId.length} chars, username = sub, password = token`);

  const client = mqtt.connect(BROKER, {
    protocolVersion: 5,
    clientId,
    username: sub,
    password: tokens.access_token,
    clean: true,
    keepalive: 60,
    connectTimeout: 20_000,
    reconnectPeriod: 0,
    wsOptions: { headers: { Authorization: `Bearer ${tokens.access_token}`, 'User-Agent': USER_AGENT } },
  });

  await new Promise<void>((resolve, reject) => {
    client.once('connect', (connack) => {
      log(`CONNACK reasonCode=${String(connack.reasonCode ?? connack.returnCode)} sessionPresent=${connack.sessionPresent} properties=${JSON.stringify(connack.properties ?? {})}`);
      resolve();
    });
    client.once('error', (err) => reject(err));
    client.once('close', () => reject(new Error('connection closed before CONNACK')));
  });
  client.on('disconnect', (packet) => log(`DISCONNECT from broker: reasonCode=${String(packet.reasonCode)} ${JSON.stringify(packet.properties ?? {})}`));
  client.on('close', () => log('connection closed'));
  client.on('error', (err) => log(`error: ${err.message}`));
  return { client, sub, root: `users/${sub}` };
}

/** Replaces the user id in a topic, so logs and notes don't carry it. */
export function redactTopic(topic: string, sub: string): string {
  return topic.replace(sub, '{sub}');
}
