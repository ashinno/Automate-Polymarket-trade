import { NextRequest, NextResponse } from 'next/server';
import { pollAllWallets } from '@/lib/watcher/poll';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Vercel Cron entrypoint. Schedule defined in vercel.ts.
 * Vercel automatically attaches `Authorization: Bearer ${CRON_SECRET}` —
 * we verify it to prevent random callers from triggering trades.
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const started = Date.now();
  const results = await pollAllWallets();
  const elapsed = Date.now() - started;

  const totals = results.reduce(
    (acc, r) => ({
      newTrades: acc.newTrades + r.newTrades,
      executed: acc.executed + r.executed,
      skipped: acc.skipped + r.skipped,
      errors: acc.errors + r.errors,
    }),
    { newTrades: 0, executed: 0, skipped: 0, errors: 0 },
  );

  return NextResponse.json({ elapsedMs: elapsed, totals, results });
}
