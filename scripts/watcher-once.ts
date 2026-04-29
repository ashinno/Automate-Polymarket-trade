/**
 * Run a single poll cycle locally:
 *
 *   pnpm watcher:once
 *
 * Useful for verifying the pipeline end-to-end (data fetch → sizing → CLOB stub)
 * before relying on Vercel Cron in production.
 */
import 'dotenv/config';
import { pollAllWallets } from '../lib/watcher/poll';

async function main() {
  const t0 = Date.now();
  const results = await pollAllWallets();
  const elapsed = Date.now() - t0;
  console.log(JSON.stringify({ elapsedMs: elapsed, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
