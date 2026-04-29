import { NextRequest, NextResponse } from 'next/server';
import { eq, lt } from 'drizzle-orm';
import { db, schema } from '@/lib/db/client';
import { discoverShortDurationMarkets } from '@/lib/polymarket/markets';
import { reconcileResolvedMarkets } from '@/lib/arb/exit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Cron handler — refresh the active short-duration markets, prune expired,
 * mark resolved positions. Runs every 5 minutes.
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const t0 = Date.now();
  const discovered = await discoverShortDurationMarkets({ maxMinutesToExpiry: 90, limit: 200 });

  let inserted = 0;
  for (const m of discovered) {
    const r = await db
      .insert(schema.arbMarkets)
      .values({
        conditionId: m.conditionId,
        yesTokenId: m.yesTokenId,
        noTokenId: m.noTokenId,
        slug: m.slug,
        title: m.question,
        underlying: m.underlying,
        direction: m.direction,
        referencePrice: m.referencePrice,
        expiresAt: m.endDate,
      })
      .onConflictDoNothing();
    if ((r as unknown as { count?: number }).count) inserted++;
  }

  // Disable expired rows (keep them around for backtest joins).
  await db
    .update(schema.arbMarkets)
    .set({ enabled: false })
    .where(lt(schema.arbMarkets.expiresAt, new Date()));

  const reconciled = await reconcileResolvedMarkets();

  return NextResponse.json({
    elapsedMs: Date.now() - t0,
    discovered: discovered.length,
    inserted,
    reconciled,
  });
}
