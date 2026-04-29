/**
 * Arb worker — long-running process. Run on Fly.io / Railway / VPS, NOT on
 * Vercel (Vercel Functions max 300s).
 *
 *   pnpm arb:worker
 *
 * Loop:
 *   1. Connect to Binance WS, build ring buffers per symbol.
 *   2. Every TICK_MS, for each enabled arb market, run the edge detector.
 *   3. If an edge fires above threshold, execute IOC immediately.
 *   4. Every EXIT_SWEEP_MS, sweep open positions for exit conditions.
 *   5. Reload market list every MARKET_REFRESH_MS so newly-listed markets
 *      come online without a restart.
 */
import 'dotenv/config';
import { eq, gt } from 'drizzle-orm';
import { BinanceFeed } from '../lib/binance/ws';
import { db, schema } from '../lib/db/client';
import { detectEdge, isEdge, loadDetectorConfig } from '../lib/arb/edge';
import { executeEdge } from '../lib/arb/executor';
import { sweepOpenPositions } from '../lib/arb/exit';
import type { ArbMarket } from '../lib/db/schema';

const TICK_MS = parseInt(process.env.ARB_TICK_MS ?? '1000', 10);
const EXIT_SWEEP_MS = parseInt(process.env.ARB_EXIT_SWEEP_MS ?? '3000', 10);
const MARKET_REFRESH_MS = parseInt(process.env.ARB_MARKET_REFRESH_MS ?? '30000', 10);

let markets: ArbMarket[] = [];
let lastRefresh = 0;

async function refreshMarkets(): Promise<void> {
  if (Date.now() - lastRefresh < MARKET_REFRESH_MS) return;
  markets = await db
    .select()
    .from(schema.arbMarkets)
    .where(eq(schema.arbMarkets.enabled, true));
  // Drop already-expired in memory.
  const now = new Date();
  markets = markets.filter((m) => m.expiresAt > now);
  lastRefresh = Date.now();
}

async function tickLoop(feed: BinanceFeed): Promise<void> {
  const cfg = loadDetectorConfig();
  while (true) {
    await refreshMarkets();
    if (markets.length === 0) {
      await sleep(TICK_MS);
      continue;
    }
    // Sequentially run detection for each market. Polymarket book endpoint is
    // the slowest hop; cap concurrency to avoid hitting their rate limits.
    for (const m of markets) {
      try {
        const result = await detectEdge(m, feed, cfg);
        if (isEdge(result)) {
          const exec = await executeEdge(result);
          console.log(
            `[edge] ${m.title} ${result.side} ${result.edgeBps}bps $${result.suggestedUsd.toFixed(2)} → ${exec.ok ? `pos=${exec.positionId}` : exec.reason}`,
          );
        }
      } catch (err) {
        console.error(`[detect] ${m.slug}:`, (err as Error).message);
      }
    }
    await sleep(TICK_MS);
  }
}

async function exitLoop(): Promise<void> {
  while (true) {
    try {
      const r = await sweepOpenPositions();
      if (r.exited > 0) console.log(`[exit] checked=${r.checked} exited=${r.exited}`);
    } catch (err) {
      console.error('[exit]', (err as Error).message);
    }
    await sleep(EXIT_SWEEP_MS);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  console.log('arb-worker starting…');
  console.log(`  DRY_RUN=${process.env.DRY_RUN ?? 'true'}`);
  console.log(`  KILL_SWITCH=${process.env.KILL_SWITCH ?? 'false'}`);

  const feed = new BinanceFeed(['btcusdt', 'ethusdt']);
  feed.on('open', () => console.log('binance ws open'));
  feed.on('error', (err) => console.error('binance ws err', err));
  feed.start();

  // Warm up — wait for at least 30s of ticks before trading.
  await sleep(30_000);

  await Promise.all([tickLoop(feed), exitLoop()]);
}

main().catch((err) => {
  console.error('fatal', err);
  process.exit(1);
});
