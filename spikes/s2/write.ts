/**
 * One state write: publishes {"state":{"desired":{<key>:<value>}}} to the
 * device's state shadow and waits for the device to report the value back.
 * The publish is QoS 0, so it is retried once if no echo arrives in time.
 *
 *   node spikes/s2/write.ts <serial> '{"lightEnabled":false}'
 */

import { appendCapture } from './common.ts';
import { connect, redactTopic } from './broker.ts';

const [serial, json] = process.argv.slice(2);
if (!serial || !json) {
  console.error('usage: write.ts <serial> \'{"key": value}\'');
  process.exit(2);
}
const desired = JSON.parse(json) as Record<string, unknown>;
const stamp = () => new Date().toISOString().slice(11, 23);
const out = (line: string) => console.log(`${stamp()}  ${line}`);

const { client, sub, root } = await connect(out);
const base = `${root}/devices/${serial}/shadows/state`;
await client.subscribeAsync([`${base}/update/#`, `${base}/get/#`], { qos: 1 });

const echoed = new Promise<void>((resolve) => {
  client.on('message', (topic, payload) => {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(payload.toString()) as Record<string, unknown>;
    } catch { /* ignore */ }
    appendCapture('write-log.jsonl', { at: new Date().toISOString(), topic: redactTopic(topic, sub), body });
    const state = (body.state ?? {}) as Record<string, Record<string, unknown> | undefined>;
    const short = topic.slice(base.length + 1);
    out(`${short}: ${JSON.stringify(body).slice(0, 400)}`);
    const reported = state.reported;
    if (reported && Object.entries(desired).every(([k, v]) => JSON.stringify(reported[k]) === JSON.stringify(v))) {
      out(`ECHO: reported matches ${JSON.stringify(desired)} on ${short}`);
      resolve();
    }
  });
});

for (let attempt = 1; attempt <= 2; attempt++) {
  const payload = JSON.stringify({ state: { desired } });
  await client.publishAsync(`${base}/update`, payload, { qos: 0 });
  out(`attempt ${attempt}: published ${payload}`);
  const ok = await Promise.race([echoed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]);
  if (ok) break;
  out(`attempt ${attempt}: no reported echo within 15 s`);
}
await client.endAsync();
