import { and, eq, lt } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { getMid } from '../polymarket/orderbook';
import { placeOrder } from '../polymarket/clob';

interface ExitDecision {
  positionId: number;
  shouldExit: boolean;
  reason: 'target-hit' | 'expired' | 'edge-inverted' | 'hold';
  exitPrice?: number;
}

const EXIT_BUFFER_BPS = 100; // close 1pp inside fair value to bank the profit
const EXPIRY_BUFFER_SEC = 30;

export async function evaluatePosition(positionId: number): Promise<ExitDecision> {
  const rows = await db
    .select()
    .from(schema.arbPositions)
    .where(eq(schema.arbPositions.id, positionId))
    .limit(1);
  const pos = rows[0];
  if (!pos || pos.status !== 'open') {
    return { positionId, shouldExit: false, reason: 'hold' };
  }

  const market = (
    await db.select().from(schema.arbMarkets).where(eq(schema.arbMarkets.id, pos.marketId)).limit(1)
  )[0];
  if (!market) return { positionId, shouldExit: false, reason: 'hold' };

  const ttl = (market.expiresAt.getTime() - Date.now()) / 1000;
  if (ttl < EXPIRY_BUFFER_SEC) {
    return { positionId, shouldExit: true, reason: 'expired' };
  }

  const book = await getMid(pos.tokenId).catch(() => null);
  if (!book) return { positionId, shouldExit: false, reason: 'hold' };

  // Target hit: price has converged to (or past) fair value minus a buffer.
  const targetMinusBuffer = pos.targetExitPrice - EXIT_BUFFER_BPS / 10_000;
  if (book.bestBid >= targetMinusBuffer) {
    return { positionId, shouldExit: true, reason: 'target-hit', exitPrice: book.bestBid };
  }

  // Edge inverted: book has moved past fair value the wrong way.
  const inverted =
    pos.side === 'YES'
      ? book.bestBid > pos.fairValueAtEntry + 0.05
      : book.bestBid > 1 - pos.fairValueAtEntry + 0.05;
  if (inverted) {
    return { positionId, shouldExit: true, reason: 'edge-inverted', exitPrice: book.bestBid };
  }

  return { positionId, shouldExit: false, reason: 'hold' };
}

export async function exitPosition(positionId: number): Promise<{ ok: boolean; pnl?: number }> {
  const rows = await db
    .select()
    .from(schema.arbPositions)
    .where(eq(schema.arbPositions.id, positionId))
    .limit(1);
  const pos = rows[0];
  if (!pos || pos.status !== 'open') return { ok: false };

  const book = await getMid(pos.tokenId).catch(() => null);
  if (!book) return { ok: false };

  const result = await placeOrder(
    { tokenId: pos.tokenId, side: 'SELL', price: book.bestBid, size: pos.shares },
    'IOC',
  );

  if (!result.ok) return { ok: false };

  const grossPnl = (book.bestBid - pos.entryPrice) * pos.shares;
  // Polymarket charges 2% on profits.
  const netPnl = grossPnl > 0 ? grossPnl * 0.98 : grossPnl;

  await db
    .update(schema.arbPositions)
    .set({ status: 'closed', closedAt: new Date(), realizedPnl: netPnl })
    .where(eq(schema.arbPositions.id, positionId));

  return { ok: true, pnl: netPnl };
}

export async function sweepOpenPositions(): Promise<{ checked: number; exited: number }> {
  const opens = await db
    .select({ id: schema.arbPositions.id })
    .from(schema.arbPositions)
    .where(eq(schema.arbPositions.status, 'open'));

  let exited = 0;
  for (const { id } of opens) {
    const decision = await evaluatePosition(id);
    if (decision.shouldExit) {
      const r = await exitPosition(id);
      if (r.ok) exited++;
    }
  }
  return { checked: opens.length, exited };
}

/**
 * Mark resolved markets' positions as 'resolved'. Called by housekeep cron.
 */
export async function reconcileResolvedMarkets(): Promise<number> {
  const expired = await db
    .select({ id: schema.arbMarkets.id })
    .from(schema.arbMarkets)
    .where(lt(schema.arbMarkets.expiresAt, new Date()));
  if (expired.length === 0) return 0;

  let count = 0;
  for (const { id } of expired) {
    const r = await db
      .update(schema.arbPositions)
      .set({ status: 'resolved', closedAt: new Date() })
      .where(
        and(eq(schema.arbPositions.marketId, id), eq(schema.arbPositions.status, 'open')),
      );
    count += (r as unknown as { count?: number }).count ?? 0;
  }
  return count;
}
