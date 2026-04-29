import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isAddress } from 'viem';
import { buildWalletStats } from '@/lib/polymarket/data-api';
import { evaluateWallet } from '@/lib/ai/evaluator';
import { db, schema } from '@/lib/db/client';

export const runtime = 'nodejs';

const Body = z.object({
  address: z.string().refine(isAddress, 'Invalid Polygon address'),
  copyBankrollUsd: z.number().positive().optional(),
});

export async function POST(req: NextRequest): Promise<NextResponse> {
  let body;
  try {
    body = Body.parse(await req.json());
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }

  const stats = await buildWalletStats(body.address);
  const verdict = await evaluateWallet(stats, body.copyBankrollUsd ?? 1000);

  // Cache verdict for ops/audit. Failure is non-fatal.
  try {
    await db.insert(schema.verdicts).values({
      address: body.address.toLowerCase(),
      verdict: verdict.verdict,
      confidence: verdict.confidence,
      payload: verdict,
      stats,
    });
  } catch (err) {
    console.warn('Failed to persist verdict:', err);
  }

  return NextResponse.json({ stats, verdict });
}
