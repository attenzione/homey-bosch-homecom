/**
 * Tries several MQTT client identifiers against the cloud broker and reports
 * the CONNACK for each, to learn which identifiers the broker accepts.
 *   node spikes/s2/probe-clientid.ts
 */

import { randomUUID } from 'node:crypto';

import mqtt from 'mqtt';

import { BROKER, USER_AGENT, freshTokens, jwtClaims } from './common.ts';

const tokens = await freshTokens();
const sub = String(jwtClaims(tokens.access_token).sub);
const uuid = randomUUID();

const candidates: [label: string, id: string][] = [
  ['sub', sub],
  ['sub-uuid', `${sub}-${uuid}`],
  ['sub_uuid', `${sub}_${uuid}`],
  ['sub:uuid', `${sub}:${uuid}`],
  ['sub/uuid', `${sub}/${uuid}`],
  ['empty (broker assigns)', ''],
  ['uuid', uuid],
];

async function attempt(id: string): Promise<string> {
  const client = mqtt.connect(BROKER, {
    protocolVersion: 5,
    clientId: id,
    clean: true,
    connectTimeout: 15_000,
    reconnectPeriod: 0,
    wsOptions: { headers: { Authorization: `Bearer ${tokens.access_token}`, 'User-Agent': USER_AGENT } },
  });
  try {
    return await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 16_000);
      client.once('connect', (connack) => {
        clearTimeout(timer);
        const assigned = connack.properties?.assignedClientIdentifier;
        resolve(`ACCEPTED (reasonCode ${String(connack.reasonCode ?? 0)}${assigned ? `, assigned id of ${assigned.length} chars` : ''})`);
      });
      client.once('error', (err) => {
        clearTimeout(timer);
        resolve(`refused: ${err.message} (code ${String((err as { code?: unknown }).code)})`);
      });
    });
  } finally {
    await client.endAsync(true).catch(() => {});
  }
}

for (const [label, id] of candidates) {
  console.log(`${label.padEnd(24)} → ${await attempt(id)}`);
}
