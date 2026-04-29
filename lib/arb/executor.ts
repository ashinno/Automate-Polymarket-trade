import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { placeOrder } from '../polymarket/clob';
import type { EdgeDetection } from './edge';

export interface ArbExecutionResult {
  ok: boolean;
  signalId: number;
  positionId?: number;
  filled?: number;
  reason?: string;
  dryRun: boolean;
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

/**
 * Concurrent-edge dedupe: don't open a second position on the same market while
 * the first is still live.
 */
async function alreadyOpen(marketId: number, side: string): Promise<boolean> {
  const rows = await db
    .select({ id: schema.arbPositions.id })
    .from(schema.arbPositions)
    .where(
      and(
        eq(schema.arbPositions.marketId, marketId),
        eq(schema.arbPositions.side, side),
        eq(schema.arbPositions.status, 'open'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function executeEdge(edge: EdgeDetection): Promise<ArbExecutionResult> {
  const sideShort = edge.side === 'YES_BUY' ? 'YES' : 'NO';
  const tokenId = edge.side === 'YES_BUY' ? edge.market.yesTokenId : edge.market.noTokenId;
  const price = edge.side === 'YES_BUY' ? edge.polymarketYesAsk : edge.polymarketNoAsk;
  const trueProb = edge.side === 'YES_BUY' ? edge.binanceImpliedProb : 1 - edge.binanceImpliedProb;

  // Daily-spend kill switch.
  const dailyCap = parseFloat(process.env.MAX_DAILY_SPEND_USD ?? '200');
  const already = await spentToday();
  if (already + edge.suggestedUsd > dailyCap) {
    const sig = await persistSignal(edge, 'daily-cap');
    return { ok: false, signalId: sig.id, reason: 'daily-cap', dryRun: true };
  }

  if (await alreadyOpen(edge.market.id, sideShort)) {
    const sig = await persistSignal(edge, 'already-open');
    return { ok: false, signalId: sig.id, reason: 'already-open', dryRun: true };
  }

  // We submit a limit at the trader's ask + 0 buffer with IOC: either we fill
  // at-or-better immediately, or we cancel and move on. No standing orders.
  const shares = Math.floor((edge.suggestedUsd / price) * 100) / 100;
  if (shares < 1) {
    const sig = await persistSignal(edge, 'shares<1');
    return { ok: false, signalId: sig.id, reason: 'shares<1', dryRun: true };
  }

  const sig = await persistSignal(edge);

  const result = await placeOrder(
    { tokenId, side: 'BUY', price, size: shares },
    'IOC',
  );

  if (result.ok) {
    const targetExit =
      edge.side === 'YES_BUY' ? Math.min(0.99, trueProb) : Math.min(0.99, trueProb);
    const inserted = await db
      .insert(schema.arbPositions)
      .values({
        marketId: edge.market.id,
        signalId: sig.id,
        tokenId,
        side: sideShort,
        entryPrice: price,
        shares,
        usdSpent: edge.suggestedUsd,
        fairValueAtEntry: trueProb,
        targetExitPrice: targetExit,
        status: 'open',
      })
      .returning({ id: schema.arbPositions.id });

    await db
      .update(schema.arbSignals)
      .set({ executed: true, executionId: inserted[0].id })
      .where(eq(schema.arbSignals.id, sig.id));

    if (!result.dryRun) await bumpSpend(edge.suggestedUsd);

    return {
      ok: true,
      signalId: sig.id,
      positionId: inserted[0].id,
      filled: result.filled,
      dryRun: result.dryRun,
    };
  }

  await db
    .update(schema.arbSignals)
    .set({ skippedReason: result.error ?? 'unfilled' })
    .where(eq(schema.arbSignals.id, sig.id));

  return {
    ok: false,
    signalId: sig.id,
    reason: result.error ?? 'unfilled',
    dryRun: result.dryRun,
  };
}

async function persistSignal(
  edge: EdgeDetection,
  skippedReason?: string,
): Promise<{ id: number }> {
  const inserted = await db
    .insert(schema.arbSignals)
    .values({
      marketId: edge.market.id,
      binanceMid: edge.binanceMid,
      binanceImpliedProb: edge.binanceImpliedProb,
      polymarketYesMid: edge.polymarketYesMid,
      edgeBps: edge.edgeBps,
      side: edge.side,
      kellyFraction: edge.kellyFraction,
      suggestedUsd: edge.suggestedUsd,
      skippedReason,
    })
    .returning({ id: schema.arbSignals.id });
  return inserted[0];
}
