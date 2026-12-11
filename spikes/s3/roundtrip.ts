/**
 * Write round-trip on Fan Control, then restore. Reads FanMode (1/514/0),
 * PercentSetting (2), PercentCurrent (3) and WindSetting (10); toggles sleep
 * (WindSetting 0 ↔ 1, or sleep on when the purifier is off); logs the write
 * result and every Fan Control `attribute_updated` with its delay after the
 * write was sent; then restores the starting state the same way.
 * Explicit writes replace the toggle: each `path=value` is written in order.
 *
 *   node spikes/s3/roundtrip.ts [--node 1] [--wait 8] [path=value …]
 *   node spikes/s3/roundtrip.ts 1/514/0=5 1/514/10=1 1/514/10=0 1/514/0=0
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { MatterClient, stamp, stringify } from './client.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { node: { type: 'string', default: '1' }, wait: { type: 'string', default: '8' } },
});
const node_id = Number(values.node);
const waitMs = Number(values.wait) * 1000;
const captures = join(dirname(fileURLToPath(import.meta.url)), 'captures');
mkdirSync(captures, { recursive: true });
const out = (line: string) => {
  const l = `${stamp()}  ${line}`;
  console.log(l);
  appendFileSync(join(captures, 'roundtrip.log'), `${l}\n`);
};

const FAN = ['1/514/0', '1/514/2', '1/514/3', '1/514/10'];
let writeSentAt = 0;
const client = new MatterClient((ev, at) => {
  if (ev.event !== 'attribute_updated') return;
  const [n, path, value] = ev.data as [number, string, unknown];
  if (n === node_id && path.startsWith('1/514/')) out(`  +${at - writeSentAt} ms  attribute_updated ${path} = ${stringify(value)}`);
});
await client.connect();
await client.request('start_listening');

async function read(): Promise<Record<string, unknown>> {
  const { result } = await client.request<Record<string, unknown>>('read_attribute', { node_id, attribute_path: FAN });
  return result;
}

async function write(path: string, value: number): Promise<void> {
  out(`write_attribute ${path} = ${value}`);
  writeSentAt = Date.now();
  const { result, ms } = await client.request('write_attribute', { node_id, attribute_path: path, value });
  out(`  +${ms} ms  response ${stringify(result)}`);
  await new Promise((r) => setTimeout(r, waitMs));
  out(`  after ${waitMs / 1000} s: ${stringify(await read())}`);
}

const start = await read();
out(`start: ${stringify(start)}`);
const fanMode = Number(start['1/514/0']);
const wind = Number(start['1/514/10']);

if (positionals.length) {
  for (const w of positionals) {
    const [path, value] = w.split('=');
    await write(path!, Number(value));
  }
} else {
  // Change: toggle sleep. Off (FanMode 0) → sleep on.
  await write('1/514/10', fanMode === 0 ? 1 : wind & 1 ? 0 : 1);
  // Restore: sleep back on, the old FanMode, or off.
  if (fanMode === 0) await write('1/514/0', 0);
  else if (wind & 1) await write('1/514/10', 1);
  else await write('1/514/0', fanMode);
}

const end = await read();
out(`end: ${stringify(end)} (${['1/514/0', '1/514/10'].every((p) => end[p] === start[p]) ? 'restored' : 'NOT restored'})`);
client.close();
