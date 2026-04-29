import type { PolymarketTrade, WalletPosition, WalletStats } from './types';

const DATA_API = 'https://data-api.polymarket.com';
const GAMMA_API = 'https://gamma-api.polymarket.com';

interface RawTrade {
  proxyWallet: string;
  timestamp: number;
  conditionId: string;
  asset: string;
  side: 'BUY' | 'SELL';
  outcome: string;
  price: number;
  size: number;
  transactionHash: string;
  slug?: string;
  title?: string;
  eventSlug?: string;
}

interface RawPosition {
  conditionId: string;
  asset: string;
  size: number;
  avgPrice: number;
  curPrice: number;
  cashPnl: number;
  percentPnl: number;
  outcome: string;
  title?: string;
  endDate?: string;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    // Public Polymarket API has aggressive rate limits; respect them.
    next: { revalidate: 0 },
  });
  if (!res.ok) {
    throw new Error(`Polymarket ${res.status}: ${url}`);
  }
  return (await res.json()) as T;
}

export async function fetchUserTrades(
  address: string,
  opts: { limit?: number; offset?: number; afterTimestamp?: number } = {},
): Promise<PolymarketTrade[]> {
  const params = new URLSearchParams({
    user: address.toLowerCase(),
    limit: String(opts.limit ?? 500),
    offset: String(opts.offset ?? 0),
  });
  const raw = await getJson<RawTrade[]>(`${DATA_API}/trades?${params.toString()}`);
  return raw
    .filter((t) => !opts.afterTimestamp || t.timestamp > opts.afterTimestamp)
    .map((t) => ({
      id: `${t.transactionHash}-${t.asset}`,
      proxyWallet: t.proxyWallet,
      timestamp: t.timestamp,
      conditionId: t.conditionId,
      asset: t.asset,
      side: t.side,
      outcome: t.outcome,
      price: t.price,
      size: t.size,
      usdcSize: t.size * t.price,
      transactionHash: t.transactionHash,
      marketSlug: t.slug,
      marketTitle: t.title,
    }));
}

export async function fetchUserPositions(address: string): Promise<WalletPosition[]> {
  const params = new URLSearchParams({ user: address.toLowerCase(), sizeThreshold: '1' });
  return getJson<WalletPosition[]>(`${DATA_API}/positions?${params.toString()}`);
}

interface RawPnl {
  pnl: number;
  volume: number;
  trades: number;
  winRate: number;
}

export async function fetchUserPnl(address: string): Promise<RawPnl | null> {
  try {
    const params = new URLSearchParams({ user: address.toLowerCase(), interval: 'all' });
    return await getJson<RawPnl>(`${DATA_API}/profitloss?${params.toString()}`);
  } catch {
    return null;
  }
}

interface MarketLiquidity {
  conditionId: string;
  liquidityNum?: number;
  volumeNum?: number;
}

async function fetchMarketLiquidity(conditionIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (conditionIds.length === 0) return map;
  // gamma-api accepts repeated condition_ids params (snake_case).
  const unique = [...new Set(conditionIds)].slice(0, 50);
  const qs = unique.map((id) => `condition_ids=${encodeURIComponent(id)}`).join('&');
  try {
    const markets = await getJson<MarketLiquidity[]>(`${GAMMA_API}/markets?${qs}`);
    for (const m of markets) {
      map.set(m.conditionId, m.liquidityNum ?? 0);
    }
  } catch {
    // Soft-fail; liquidity score will be 0.
  }
  return map;
}

function categorize(title: string | undefined): string {
  if (!title) return 'unknown';
  const t = title.toLowerCase();
  if (/(election|president|senate|congress|trump|biden|harris)/.test(t)) return 'politics';
  if (/(bitcoin|btc|ethereum|eth|solana|sol|crypto|coin)/.test(t)) return 'crypto';
  if (/(nfl|nba|mlb|nhl|soccer|football|tennis|ufc|mma|f1|nascar|cricket|premier league|champions league)/.test(t)) return 'sports';
  if (/(lol|cs2|valorant|dota|esport|league of legends|counter-strike)/.test(t)) return 'esports';
  if (/(weather|hurricane|temperature|rain|snow)/.test(t)) return 'weather';
  if (/(oscar|grammy|emmy|film|movie|tv|culture|music|netflix|spotify)/.test(t)) return 'culture';
  if (/(ai|openai|anthropic|tech|apple|google|microsoft|nvidia|tesla)/.test(t)) return 'tech';
  if (/(fed|inflation|gdp|unemployment|stock|sp500|nasdaq)/.test(t)) return 'finance';
  return 'other';
}

function topN<T extends string | number>(arr: T[], n = 3): T[] {
  const counts = new Map<T, number>();
  for (const x of arr) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}

function smoothnessFromTrades(trades: PolymarketTrade[]): number {
  // Crude proxy: stdev of daily PnL deltas vs. mean. Lower stdev → smoother → score → 1.
  if (trades.length < 30) return 0.4;
  const buckets = new Map<string, number>();
  for (const t of trades) {
    const day = new Date(t.timestamp * 1000).toISOString().slice(0, 10);
    const delta = t.side === 'BUY' ? -t.usdcSize : t.usdcSize;
    buckets.set(day, (buckets.get(day) ?? 0) + delta);
  }
  const values = [...buckets.values()];
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const stdev = Math.sqrt(variance);
  const ratio = Math.abs(mean) / (stdev + 1);
  return Math.max(0, Math.min(1, ratio));
}

export async function buildWalletStats(address: string): Promise<WalletStats> {
  const [trades, positions, pnlInfo] = await Promise.all([
    fetchUserTrades(address, { limit: 500 }),
    fetchUserPositions(address).catch(() => [] as WalletPosition[]),
    fetchUserPnl(address),
  ]);

  if (trades.length === 0) {
    return {
      address,
      pnl: pnlInfo?.pnl ?? 0,
      winRate: pnlInfo?.winRate ?? 0,
      totalTrades: 0,
      accountAgeDays: 0,
      avgTradeUsd: 0,
      activePositions: positions.length,
      topCategories: [],
      tradesPerDay: 0,
      tradesPerMonth: 0,
      topWins: [],
      liquidityScore: 0,
      smoothness: 0,
    };
  }

  const oldest = trades[trades.length - 1].timestamp;
  const newest = trades[0].timestamp;
  const ageDays = Math.max(1, (Date.now() / 1000 - oldest) / 86400);
  const span = Math.max(1, (newest - oldest) / 86400);
  const avgUsd =
    trades.reduce((acc, t) => acc + t.usdcSize, 0) / trades.length;

  const liquidity = await fetchMarketLiquidity(trades.map((t) => t.conditionId));
  const liquidityVals = trades.map((t) => liquidity.get(t.conditionId) ?? 0);
  const meanLiq = liquidityVals.reduce((a, b) => a + b, 0) / liquidityVals.length;
  const liquidityScore = Math.min(1, meanLiq / 50_000); // $50k+ liquidity → score 1

  const categories = trades.map((t) => categorize(t.marketTitle));
  const topCategories = topN(categories, 3);

  // Top wins: aggregate realized PnL by market from positions.
  const topWins = positions
    .filter((p) => p.cashPnl > 0)
    .sort((a, b) => b.cashPnl - a.cashPnl)
    .slice(0, 5)
    .map((p) => ({ market: p.title ?? p.conditionId, pnl: p.cashPnl }));

  return {
    address,
    pnl: pnlInfo?.pnl ?? positions.reduce((a, p) => a + p.cashPnl, 0),
    winRate: pnlInfo?.winRate ?? 0,
    totalTrades: pnlInfo?.trades ?? trades.length,
    accountAgeDays: Math.round(ageDays),
    avgTradeUsd: avgUsd,
    activePositions: positions.length,
    topCategories,
    tradesPerDay: trades.length / span,
    tradesPerMonth: (trades.length / span) * 30,
    topWins,
    liquidityScore,
    smoothness: smoothnessFromTrades(trades),
  };
}
