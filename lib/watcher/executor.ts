import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import type { PolymarketTrade } from '../polymarket/types';
import { fetchUserPositions } from '../polymarket/data-api';
import { placeOrder } from '../polymarket/clob';
import { latencyAcceptable, sizeMirrorTrade, slippageAdjustedPrice } from '../risk/sizing';
import type { WatchedWallet as DbWatched } from '../db/schema';

interface MirrorOutcome {
  executed: boolean;
  skipped?: string;
  error?: string;
}

const today = () => new Date().toISOString().slice(0, 10);

async function spentToday(): Promise<number> {
  const row = await db
    .select()
    .from(schema.dailySpend)
    .where(eq(schema.dailySpend.day, today()))
    .limit(1);
  return row[0]?.usd ?? 0;
}

async function bumpSpend(usd: number): Promise<void> {
  await db
    .insert(schema.dailySpend)
    .values({ day: today(), usd })
    .onConflictDoUpdate({
      target: schema.dailySpend.day,
      set: { usd: sql`${schema.dailySpend.usd} + ${usd}` },
    });
}

async function recordExecution(row: typeof schema.executions.$inferInsert): Promise<void> {
  try {
    await db.insert(schema.executions).values(row).onConflictDoNothing();
  } catch (err) {
    console.error('Failed to record execution:', err);
  }
}

export async function mirrorTrade(
  wallet: DbWatched,
  trade: PolymarketTrade,
): Promise<MirrorOutcome> {
  // 1. Already mirrored? (idempotency)
  const existing = await db
    .select({ id: schema.executions.id })
    .from(schema.executions)
    .where(
      and(
        eq(schema.executions.watchedWalletId, wallet.id),
        eq(schema.executions.sourceTradeId, trade.id),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    return { executed: false, skipped: 'already-mirrored' };
  }

  // 2. Stale trades — bail rather than chase a moved price.
  if (!latencyAcceptable(trade.timestamp, 10 * 60)) {
    await recordExecution({
      watchedWalletId: wallet.id,
      sourceTradeId: trade.id,
      sourceTimestamp: trade.timestamp,
      sourceTokenId: trade.asset,
      sourceSide: trade.side,
      sourcePrice: trade.price,
      sourceUsd: trade.usdcSize,
      marketTitle: trade.marketTitle,
      ourLimitPrice: 0,
      ourShares: 0,
      ourUsd: 0,
      dryRun: true,
      success: false,
      skippedReason: 'latency>10min',
    });
    return { executed: false, skipped: 'latency' };
  }

  // 3. Daily-spend kill-switch.
  const dailyCap = parseFloat(process.env.MAX_DAILY_SPEND_USD ?? '200');
  const already = await spentToday();
  if (already >= dailyCap) {
    return { executed: false, skipped: 'daily-cap-reached' };
  }

  // 4. SELL handling: scale our exit to the same fraction of holdings the trader sold.
  let ourShares = 0;
  let ourUsd = 0;

  if (trade.side === 'SELL') {
    const proxy = process.env.POLY_PROXY_WALLET_ADDRESS;
    if (!proxy) {
      return { executed: false, skipped: 'no-proxy-wallet-configured' };
    }
    const positions = await fetchUserPositions(proxy).catch(() => []);
    const holding = positions.find((p) => p.asset === trade.asset);
    if (!holding || holding.size <= 0) {
      return { executed: false, skipped: 'no-holdings-to-sell' };
    }
    // Mirror the source trader's exit ratio (Same %).
    // We don't know their pre-trade size; approximate by using trade.size / (trade.size + their remaining).
    // Conservative fallback: sell our entire holding when the source SELLs.
    ourShares = holding.size;
    ourUsd = ourShares * trade.price;
  } else {
    const decision = sizeMirrorTrade(trade, {
      sourceUsd: trade.usdcSize,
      sourceAvgUsd: trade.usdcSize, // single-trade approximation; cron sees one at a time
      sourceBankrollUsd: 0,
      copyBankrollUsd: parseFloat(process.env.COPY_BANKROLL_USD ?? '1000'),
      maxPositionUsd: wallet.maxPositionUsd,
      baseSizeUsd: wallet.baseSizeUsd,
    });

    if (decision.skip) {
      return { executed: false, skipped: decision.reasoning };
    }
    ourShares = decision.shares;
    ourUsd = decision.usdToSpend;
  }

  // 5. Slippage-aware limit price.
  const limitPrice = slippageAdjustedPrice(trade.price, trade.side, wallet.slippagePct);

  // 6. Submit (or dry-run).
  const result = await placeOrder({
    tokenId: trade.asset,
    side: trade.side,
    price: limitPrice,
    size: ourShares,
  });

  await recordExecution({
    watchedWalletId: wallet.id,
    sourceTradeId: trade.id,
    sourceTimestamp: trade.timestamp,
    sourceTokenId: trade.asset,
    sourceSide: trade.side,
    sourcePrice: trade.price,
    sourceUsd: trade.usdcSize,
    marketTitle: trade.marketTitle,
    ourLimitPrice: limitPrice,
    ourShares,
    ourUsd,
    dryRun: result.dryRun,
    success: result.ok,
    orderId: result.orderId,
    errorMessage: result.error,
  });

  if (result.ok && trade.side === 'BUY' && !result.dryRun) {
    await bumpSpend(ourUsd);
  }

  if (!result.ok) {
    return { executed: false, error: result.error ?? 'unknown' };
  }
  return { executed: true };
}
