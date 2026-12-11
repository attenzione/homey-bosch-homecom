/**
 * Subscribes to users/{sub}/#, asks every device for its state shadow, and
 * reports what arrives:
 * - every message, in full, to captures/messages.jsonl (topic with {sub});
 * - the first message per topic kind to captures/first-<kind>.json;
 * - on stdout, one short line per change: state and sensor fields that changed.
 *
 *   node spikes/s2/watch.ts [serial ...]     (serials default to captures/devices.json)
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { CAPTURES, CLAIMING, USER_AGENT, appendCapture, capture, freshTokens, readJson } from './common.ts';
import { connect, redactTopic } from './broker.ts';

const stamp = () => new Date().toISOString().slice(11, 23);
const out = (line: string) => console.log(`${stamp()}  ${line}`);

let serials = process.argv.slice(2);
if (!serials.length && existsSync(join(CAPTURES, 'devices.json'))) {
  // The device list is an array of { serialNumber, userId, type, region, created }.
  serials = readJson<{ serialNumber: string }[]>(join(CAPTURES, 'devices.json')).map((d) => d.serialNumber);
}

const { client, sub, root } = await connect(out);

const granted = await client.subscribeAsync(`${root}/#`, { qos: 1 });
out(`SUBACK ${JSON.stringify(granted.map((g) => ({ topic: redactTopic(g.topic, sub), qos: g.qos })))}`);

const seenKinds = new Set<string>();
const last = new Map<string, Record<string, unknown>>();

function kindOf(topic: string): string {
  // users/{sub}/devices/{serial}/<rest>  →  <rest> with the serial removed
  const parts = topic.split('/');
  const i = parts.indexOf('devices');
  return i >= 0 ? parts.slice(i + 2).join('/') : parts.slice(2).join('/');
}

function diff(key: string, next: Record<string, unknown>): string[] {
  const prev = last.get(key) ?? {};
  const changes: string[] = [];
  for (const [k, v] of Object.entries(next)) {
    if (JSON.stringify(prev[k]) !== JSON.stringify(v)) changes.push(`${k}: ${JSON.stringify(prev[k] ?? null)} → ${JSON.stringify(v)}`);
  }
  last.set(key, { ...prev, ...next });
  return changes;
}

client.on('message', (topic, payload, packet) => {
  const text = payload.toString();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch { /* keep text */ }
  const kind = kindOf(topic);
  const serial = topic.split('/')[3] ?? '?';
  appendCapture('messages.jsonl', { at: new Date().toISOString(), topic: redactTopic(topic, sub), retain: packet.retain, qos: packet.qos, body });
  if (!seenKinds.has(kind)) {
    seenKinds.add(kind);
    capture(`first-${kind.replaceAll('/', '_')}.json`, { topic: redactTopic(topic, sub), body });
    out(`first ${kind} (${text.length} bytes${packet.retain ? ', retained' : ''})`);
  }
  if (typeof body !== 'object' || body === null) return;
  const b = body as Record<string, unknown>;
  const state = (b.state ?? {}) as Record<string, unknown>;
  const reported = state.reported as Record<string, unknown> | undefined;
  const desired = state.desired as Record<string, unknown> | undefined;
  if (kind.startsWith('shadows/state')) {
    if (desired) out(`${kind} desired ${JSON.stringify(desired)}`);
    if (reported) {
      const changes = diff(`${serial}:state`, reported);
      if (changes.length) out(`${kind} reported: ${changes.join(', ')}`);
    }
    if (!desired && !reported) out(`${kind}: ${text.slice(0, 300)}`);
  } else if (kind === 'topics/sensor') {
    const changes = diff(`${serial}:sensor`, b);
    const interesting = changes.filter((c) => !c.startsWith('timestamp'));
    if (interesting.length) out(`sensor: ${interesting.join(', ')}`);
  } else if (kind === 'topics/info' || kind === 'topics/meta') {
    // captured in full above; report only that it changed
    const changes = diff(`${serial}:${kind}`, b);
    if (changes.length && last.has(`${serial}:${kind}`)) out(`${kind} changed: ${changes.map((c) => c.split(':')[0]).join(', ')}`);
  } else {
    out(`${redactTopic(topic, sub)}: ${text.slice(0, 300)}`);
  }
});

for (const serial of serials) {
  await client.publishAsync(`${root}/devices/${serial}/shadows/state/get`, '', { qos: 0 });
  out(`requested state shadow of ${serial.slice(0, 4)}…`);
}

// Presence heartbeat: the service relays device telemetry only while a client
// reports that it is watching. POST {} every 5 minutes (JSON content type, or 415).
async function heartbeat(): Promise<void> {
  const tokens = await freshTokens();
  const res = await fetch(`${CLAIMING}/v1/users/self/live`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json',
      Accept: 'application/json', 'User-Agent': USER_AGENT,
    },
    body: '{}',
  });
  out(`presence heartbeat → HTTP ${res.status}`);
}
await heartbeat();
setInterval(() => void heartbeat().catch((err: unknown) => out(`heartbeat failed: ${String(err)}`)), 5 * 60_000);

out(`watching ${serials.length} device(s); Ctrl+C to stop`);
