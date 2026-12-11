/**
 * Refreshes the tokens now, whatever their expiry, and reports what changed.
 *   node spikes/s2/refresh.ts
 */

import { describeTokens, loadTokens, refresh, short } from './common.ts';

const before = loadTokens();
console.log(`before:\n  ${describeTokens(before)}`);
const after = await refresh(before);
console.log(`after:\n  ${describeTokens(after)}`);
console.log(`refresh token rotated: ${before.refresh_token !== after.refresh_token} (${short(before.refresh_token)} → ${short(after.refresh_token)})`);
console.log(`granted scope: ${after.scope ?? '(not returned)'}`);
