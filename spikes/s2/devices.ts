/**
 * The account's device list from the claiming service. Tries GET first; if
 * that is refused with 404/405, tries POST with an empty body, to learn the verb.
 *   node spikes/s2/devices.ts
 */

import { CLAIMING, USER_AGENT, capture, freshTokens } from './common.ts';

const tokens = await freshTokens();
const url = `${CLAIMING}/v2/users/self/devices`;

async function call(method: 'GET' | 'POST') {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  const text = await res.text();
  const headers = Object.fromEntries([...res.headers].filter(([k]) => /content-type|x-amzn|server|via|allow/i.test(k)));
  console.log(`${method} ${url} → HTTP ${res.status}`);
  console.log(`  headers: ${JSON.stringify(headers)}`);
  console.log(`  body: ${text.slice(0, 2000)}`);
  return { status: res.status, text };
}

let result = await call('GET');
if (result.status === 404 || result.status === 405) result = await call('POST');
if (result.status === 200) {
  const path = capture('devices.json', result.text);
  console.log(`saved ${path}`);
}
