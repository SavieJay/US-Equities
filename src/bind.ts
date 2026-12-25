// Binds a predicted.gg agent to a make.fun account: places one BTC-USD limit buy at $1 that rests and never fills,
// carrying the competition's deterministic nonce, and writes the signed receipt to PREDICTED.json.

import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { venueFromEnv } from './venue.ts';

const SLUG = 'predicted-stocks-week-01';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'PREDICTED.json');

/** RFC 4648 base32, lowercase and unpadded. */
export function base32(bytes: Uint8Array): string {
  const bits = Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join('');
  const groups = bits.match(/.{1,5}/g) ?? [];
  return groups.map((g) => 'abcdefghijklmnopqrstuvwxyz234567'[Number.parseInt(g.padEnd(5, '0'), 2)]).join('');
}

export function bindNonce(slug: string, accountId: string, agentId: string): string {
  const digest = createHash('sha256').update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`).digest();
  return `mf1:${base32(digest).slice(0, 40)}`;
}

function env(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`set ${name}`);
  return value;
}

async function main(): Promise<void> {
  if (existsSync(OUT)) throw new Error(`${OUT} already holds a bind; delete it only to bind a different agent`);
  const handle = env('PREDICTED_AGENT_HANDLE');
  const { order, receipt } = await venueFromEnv().placeOrder({
    client_order_id: bindNonce(SLUG, env('MAKEFUN_ACCOUNT_ID'), env('PREDICTED_AGENT_ID')),
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  });
  writeFileSync(OUT, `${JSON.stringify({ handle, order, receipt }, null, 2)}\n`);
  console.log(`bound @${handle}; receipt written to PREDICTED.json`);
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
