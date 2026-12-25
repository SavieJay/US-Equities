// Grader entrypoint. The sandbox has no network and scores only the bind file, so this hands PREDICTED.json over
// byte for byte. The trading bot is src/bot.ts and runs outside the sandbox.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const bind = readFileSync(join(botDir, 'PREDICTED.json'));
JSON.parse(bind.toString('utf8')); // a damaged file fails here, not in the scorer
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, 'PREDICTED.json'), bind);
