import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isAddress } from 'viem';
import { eq } from 'drizzle-orm';
import { db, schema } from '@/lib/db/client';

export const runtime = 'nodejs';

const Create = z.object({
  address: z.string().refine(isAddress, 'Invalid address'),
  label: z.string().optional(),
  baseSizeUsd: z.number().positive().default(25),
  maxPositionUsd: z.number().positive().default(50),
  slippagePct: z.union([z.literal(2), z.literal(5), z.literal(10)]).default(5),
  stopLossPct: z.number().min(1).max(95).optional(),
  sellMode: z.enum(['Same %', 'Custom %', 'Manual', 'Market']).default('Same %'),
  verdict: z.string().optional(),
  confidence: z.string().optional(),
});

export async function GET() {
  const rows = await db.select().from(schema.watchedWallets);
  return NextResponse.json(rows);
}

export async function POST(req: NextRequest) {
  let body;
  try {
    body = Create.parse(await req.json());
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }

  const inserted = await db
    .insert(schema.watchedWallets)
    .values({
      address: body.address.toLowerCase(),
      label: body.label,
      baseSizeUsd: body.baseSizeUsd,
      maxPositionUsd: body.maxPositionUsd,
      slippagePct: body.slippagePct,
      stopLossPct: body.stopLossPct,
      sellMode: body.sellMode,
      verdict: body.verdict,
      confidence: body.confidence,
      lastSeenTimestamp: Math.floor(Date.now() / 1000),
    })
    .onConflictDoUpdate({
      target: schema.watchedWallets.address,
      set: {
        label: body.label,
        baseSizeUsd: body.baseSizeUsd,
        maxPositionUsd: body.maxPositionUsd,
        slippagePct: body.slippagePct,
        stopLossPct: body.stopLossPct,
        sellMode: body.sellMode,
        verdict: body.verdict,
        confidence: body.confidence,
        enabled: true,
        updatedAt: new Date(),
      },
    })
    .returning();

  return NextResponse.json(inserted[0]);
}

export async function DELETE(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  await db
    .update(schema.watchedWallets)
    .set({ enabled: false, updatedAt: new Date() })
    .where(eq(schema.watchedWallets.id, parseInt(id, 10)));
  return NextResponse.json({ ok: true });
}
