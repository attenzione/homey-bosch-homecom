/**
 * Local only: points the same mqtt.js WSS setup at a throwaway HTTP server and
 * prints the WebSocket handshake it sends, to confirm the Authorization header
 * and the mqtt subprotocol are really on the wire. No broker involved.
 *   node spikes/s2/probe-handshake.ts
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import mqtt from 'mqtt';

import { freshTokens } from './common.ts';

const tokens = await freshTokens();
const server = createServer();
const seen = new Promise<{ headers: Record<string, unknown>; method: string; url: string }>((resolve) => {
  server.on('upgrade', (req, socket) => {
    resolve({ headers: req.headers, method: req.method ?? '', url: req.url ?? '' });
    socket.destroy();
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;

const client = mqtt.connect(`ws://127.0.0.1:${port}/mqtt`, {
  protocolVersion: 5,
  clientId: 'probe',
  reconnectPeriod: 0,
  connectTimeout: 3000,
  wsOptions: { headers: { Authorization: `Bearer ${tokens.access_token}`, 'User-Agent': 'probe-ua' } },
});
client.on('error', () => {});

const { headers, method, url } = await seen;
await client.endAsync(true).catch(() => {});
server.close();

console.log(`${method} ${url}`);
for (const [k, v] of Object.entries(headers)) {
  const val = k === 'authorization' ? `${String(v).slice(0, 15)}… (${String(v).length} chars)` : String(v);
  console.log(`  ${k}: ${val}`);
}
console.log(`\nAuthorization present: ${'authorization' in headers}`);
console.log(`sec-websocket-protocol: ${String(headers['sec-websocket-protocol'] ?? '(none)')}`);
