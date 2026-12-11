/**
 * Watches one purifier until its off-timer runs out, to learn whether the
 * timer acts while a schedule is on. Prints offTimer, powerEnabled and
 * schedule changes; exits 3 minutes after offTimer reaches 0 (or after
 * MAX_MINUTES). Sends the presence heartbeat meanwhile, and reconnects with a
 * fresh token when the broker connection closes.
 *
 *   node spikes/s2/wait-timer.ts
 */

import { join } from 'node:path';

import type { MqttClient } from 'mqtt';

import { CAPTURES, CLAIMING, USER_AGENT, appendCapture, freshTokens, readJson } from './common.ts';
import { connect, redactTopic } from './broker.ts';

const MAX_MINUTES = Number(process.env.MAX_MINUTES ?? 75);
const stamp = () => new Date().toISOString().slice(11, 19);
const out = (line: string) => console.log(`${stamp()}  ${line}`);

const serial = readJson<{ serialNumber: string }[]>(join(CAPTURES, 'devices.json'))[0]!.serialNumber;

let client: MqttClient | undefined;
let sub = '';
let finished = false;
let doneTimer: NodeJS.Timeout | undefined;
const finish = (why: string) => {
  finished = true;
  out(`done: ${why}`);
  void (client ? client.endAsync() : Promise.resolve()).finally(() => process.exit(0));
};
setTimeout(() => finish(`${MAX_MINUTES} min limit`), MAX_MINUTES * 60_000).unref();

const last: Record<string, unknown> = {};
function onMessage(topic: string, payload: Buffer): void {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(payload.toString()) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!topic.endsWith('/accepted')) return;
  const state = (body.state ?? {}) as Record<string, Record<string, unknown> | null | undefined>;
  const reported = state.reported;
  if (!reported) return;
  appendCapture('wait-timer.jsonl', { at: new Date().toISOString(), topic: redactTopic(topic, sub), reported });
  const kind = topic.includes('/schedule/') ? 'schedule' : topic.includes('/state/') ? 'state' : '';
  if (!kind) return;
  const keys = kind === 'schedule' ? ['on'] : ['offTimer', 'onTimer', 'powerEnabled', 'opMode'];
  const changes = keys
    .filter((k) => k in reported && JSON.stringify(last[`${kind}.${k}`]) !== JSON.stringify(reported[k]))
    .map((k) => {
      const c = `${kind}.${k}: ${JSON.stringify(last[`${kind}.${k}`] ?? null)} → ${JSON.stringify(reported[k])}`;
      last[`${kind}.${k}`] = reported[k];
      return c;
    });
  if (changes.length) out(changes.join(', '));
  if (kind === 'state' && reported.offTimer === 0 && !doneTimer) {
    out('offTimer reached 0; watching 3 more minutes for the power state');
    doneTimer = setTimeout(() => finish('3 min after offTimer reached 0'), 3 * 60_000);
  }
}

async function start(): Promise<void> {
  const session = await connect(out);
  client = session.client;
  sub = session.sub;
  const base = `${session.root}/devices/${serial}/shadows`;
  client.on('message', onMessage);
  client.once('close', reconnect);
  await client.subscribeAsync(`${base}/#`, { qos: 1 });
  await client.publishAsync(`${base}/state/get`, '', { qos: 0 });
  await client.publishAsync(`${base}/schedule/get`, '', { qos: 0 });
}

function reconnect(): void {
  if (finished) return;
  out('reconnecting in 5 s');
  setTimeout(() => {
    void start().catch((err: Error) => {
      out(`reconnect failed: ${err.message}`);
      reconnect();
    });
  }, 5_000);
}

async function heartbeat(): Promise<void> {
  const tokens = await freshTokens();
  const res = await fetch(`${CLAIMING}/v1/users/self/live`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT },
    body: '{}',
  });
  if (res.status >= 300) out(`heartbeat HTTP ${res.status}`);
}

await start();
await heartbeat();
setInterval(() => void heartbeat().catch(() => {}), 5 * 60_000);
out(`watching until the off-timer runs out (max ${MAX_MINUTES} min)`);
