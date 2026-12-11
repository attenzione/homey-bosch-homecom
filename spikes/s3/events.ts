/**
 * Logs every matterjs-server event with a timestamp, after `start_listening`.
 * `attribute_updated` is printed as one line; other events are summarised.
 * Also appended to spikes/s3/captures/events.log.
 *
 *   node spikes/s3/events.ts [--node 1] [--minutes 60]
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { MatterClient, stamp, stringify, type MatterEvent } from './client.ts';

const { values } = parseArgs({ options: { node: { type: 'string' }, minutes: { type: 'string', default: '60' } } });
const node = values.node === undefined ? undefined : Number(values.node);
const captures = join(dirname(fileURLToPath(import.meta.url)), 'captures');
mkdirSync(captures, { recursive: true });
const logFile = join(captures, 'events.log');

const out = (line: string) => {
  console.log(line);
  appendFileSync(logFile, `${line}\n`);
};

function describe(ev: MatterEvent): string | undefined {
  if (ev.event === 'attribute_updated') {
    const [n, path, value] = ev.data as [number, string, unknown];
    if (node !== undefined && n !== node) return undefined;
    return `attribute_updated node ${n} ${path} = ${stringify(value)}`;
  }
  if (ev.event === 'node_updated' || ev.event === 'node_added') {
    const d = ev.data as { node_id: number; available: boolean; attributes?: Record<string, unknown> };
    if (node !== undefined && d.node_id !== node) return undefined;
    const a = d.attributes ?? {};
    const fan = ['1/514/0', '1/514/3', '1/514/10'].map((p) => `${p}=${stringify(a[p])}`).join(' ');
    return `${ev.event} node ${d.node_id} available=${d.available} attributes=${Object.keys(a).length} ${fan}`;
  }
  return `${ev.event} ${stringify(ev.data).slice(0, 300)}`;
}

const client = new MatterClient((ev, at) => {
  const line = describe(ev);
  if (line) out(`${stamp(at)}  ${line}`);
});
const info = await client.connect();
out(`${stamp()}  connected: schema ${info.schema_version}, ${info.sdk_version}`);
const { result } = await client.request<{ node_id: number; available: boolean }[]>('start_listening');
out(`${stamp()}  start_listening: ${result.map((n) => `node ${n.node_id} available=${n.available}`).join(', ')}`);
setTimeout(() => {
  out(`${stamp()}  done: ${values.minutes} min`);
  client.close();
  process.exit(0);
}, Number(values.minutes) * 60_000);
