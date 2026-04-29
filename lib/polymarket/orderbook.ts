import { getMarketBookDepth } from './clob';

interface MidQuote {
  bestBid: number;
  bestAsk: number;
  mid: number;
  spreadBps: number;
}

/**
 * Single-shot mid + spread for a token. Cached briefly so the worker's tight
 * inner loop doesn't hammer the CLOB endpoint.
 */
const cache = new Map<string, { at: number; data: MidQuote }>();
const TTL_MS = 750;

export async function getMid(tokenId: string, force = false): Promise<MidQuote> {
  const hit = cache.get(tokenId);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.data;

  const { bestBid, bestAsk } = await getMarketBookDepth(tokenId);
  const mid = (bestBid + bestAsk) / 2;
  const spreadBps = bestAsk > 0 ? Math.round(((bestAsk - bestBid) / mid) * 10_000) : 0;
  const data = { bestBid, bestAsk, mid, spreadBps };
  cache.set(tokenId, { at: Date.now(), data });
  return data;
}

export function clearMidCache(): void {
  cache.clear();
}
