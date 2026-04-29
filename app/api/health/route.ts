import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json({
    ok: true,
    dryRun: (process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false',
    killSwitch: (process.env.KILL_SWITCH ?? 'false').toLowerCase() === 'true',
    bankroll: parseFloat(process.env.COPY_BANKROLL_USD ?? '1000'),
    maxDaily: parseFloat(process.env.MAX_DAILY_SPEND_USD ?? '200'),
  });
}
