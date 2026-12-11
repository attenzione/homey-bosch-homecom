/**
 * Sends one command to matterjs-server and prints the result.
 *
 *   node spikes/s3/cmd.ts <command> ['<json args>'] [--out FILE] [--timeout SEC]
 *   node spikes/s3/cmd.ts get_node '{"node_id":1}' --out spikes/s3/captures/node.json
 */

import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { MatterClient, parse, stringify } from './client.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, timeout: { type: 'string', default: '60' } },
});
const [command, rawArgs] = positionals;
if (!command) {
  console.error("usage: cmd.ts <command> ['<json args>'] [--out FILE] [--timeout SEC]");
  process.exit(2);
}

const client = new MatterClient();
const info = await client.connect();
console.error(`# schema ${info.schema_version} (min ${info.min_supported_schema_version}), ${info.sdk_version}`);
try {
  const args = rawArgs ? (parse(rawArgs) as Record<string, unknown>) : undefined;
  const { result, ms } = await client.request(command, args, Number(values.timeout) * 1000);
  const text = stringify(result, 2);
  if (values.out) {
    writeFileSync(values.out, `${text}\n`);
    console.error(`# ${command}: ${ms} ms, written to ${values.out}`);
  } else {
    console.log(text);
    console.error(`# ${command}: ${ms} ms`);
  }
} catch (err) {
  console.error(`# ${command} failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  client.close();
}
