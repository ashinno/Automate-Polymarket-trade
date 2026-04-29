import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { fetchUserTrades } from '../polymarket/data-api';
import { mirrorTrade } from './executor';

interface PollResult {
  wallet: string;
  newTrades: number;
  executed: number;
  skipped: number;
  errors: number;
}

export async function pollAllWallets(): Promise<PollResult[]> {
  const wallets = await db
    .select()
    .from(schema.watchedWallets)
    .where(eq(schema.watchedWallets.enabled, true));

  const results: PollResult[] = [];

  for (const w of wallets) {
    const result: PollResult = {
      wallet: w.address,
      newTrades: 0,
      executed: 0,
      skipped: 0,
      errors: 0,
    };

    try {
      const trades = await fetchUserTrades(w.address, {
        afterTimestamp: w.lastSeenTimestamp,
        limit: 50,
      });

      // Trades come newest-first. We mirror in chronological order so size/state
      // for each market evolves naturally (e.g. SELL after BUY).
      const ordered = trades.sort((a, b) => a.timestamp - b.timestamp);
      result.newTrades = ordered.length;

      for (const trade of ordered) {
        const outcome = await mirrorTrade(w, trade);
        if (outcome.executed) result.executed++;
        else if (outcome.error) result.errors++;
        else result.skipped++;
      }

      const newCursor = ordered.length
        ? ordered[ordered.length - 1].timestamp
        : w.lastSeenTimestamp;

      await db
        .update(schema.watchedWallets)
        .set({ lastSeenTimestamp: newCursor, updatedAt: new Date() })
        .where(eq(schema.watchedWallets.id, w.id));
    } catch (err) {
      console.error(`Poll error for ${w.address}:`, err);
      result.errors++;
    }

    results.push(result);
  }

  return results;
}
