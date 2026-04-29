import { fetchKlines, rollingAnnualizedVol, type Kline } from './binance-history';
import { fairYes } from '../binance/fair-value';
import { kellySize } from '../arb/kelly';

export interface BacktestConfig {
  underlying: 'BTC' | 'ETH';
  /** 5min, 15min, 1h durations to simulate. */
  marketDurationSec: 300 | 900 | 3600;
  /** Backtest window. */
  startMs: number;
  endMs: number;
  edgeBpsThreshold: number;
  bankrollUsd: number;
  kellyFractionCap: number;
  maxStakeFraction: number;
  maxPositionUsd: number;
  /** Polymarket profit fee. */
  feeBps: number;
  /** Per-trade slippage assumption (subtract from entry edge). */
  slippageBps: number;
  /** How wide the assumed CLOB spread is (one side). */
  spreadBps: number;
  /** Realized-vol lookback in seconds. Should match production. */
  volWindowSec: number;
}

export interface SimulatedTrade {
  marketOpenMs: number;
  marketResolveMs: number;
  spot: number;
  strike: number;
  direction: 'up' | 'down';
  fairProbAtEntry: number;
  polymarketPriceAssumed: number;
  side: 'YES' | 'NO';
  edgeBps: number;
  stakeUsd: number;
  shares: number;
  resolved: 'YES' | 'NO';
  grossPnl: number;
  netPnl: number;
}

export interface BacktestReport {
  scenario: string;
  config: BacktestConfig;
  trades: SimulatedTrade[];
  wins: number;
  losses: number;
  grossPnl: number;
  netPnl: number;
  maxDrawdown: number;
  hitRate: number;
  avgEdgeBps: number;
  sharpe: number;
}

/**
 * Backtest assumes Polymarket lags Binance by `lagMs`. We open the market at t0
 * with strike = spot at t0, and pretend Polymarket's *price* at any later time
 * is what fair value was `lagMs` ago. The bot sees Binance "now" but trades
 * against a Polymarket price that's `lagMs` stale.
 *
 * This is the structural exploit the guide describes. It compresses every
 * detail of the live system into the lag parameter — narrow it to model a
 * harder market, widen it to simulate 2024 conditions.
 */
const DEFAULT_LAG_MS = 2700;

function pickSliceAt(klines: Kline[], ts: number): Kline | undefined {
  // Binary search for the kline whose close-time straddles ts.
  let lo = 0;
  let hi = klines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (klines[mid].ts >= ts) hi = mid;
    else lo = mid + 1;
  }
  return klines[lo];
}

export async function runBacktest(cfg: BacktestConfig): Promise<BacktestReport> {
  const symbol = `${cfg.underlying}USDT`;
  const klines = await fetchKlines({
    symbol,
    interval: '1s',
    startMs: cfg.startMs,
    endMs: cfg.endMs,
  });
  if (klines.length < 1000) {
    throw new Error(`insufficient klines: got ${klines.length}`);
  }

  const volWindowSamples = cfg.volWindowSec; // 1s candles, so 1 sample per second
  const vols = rollingAnnualizedVol(klines, volWindowSamples);

  const trades: SimulatedTrade[] = [];
  // Open a fresh market every `marketDurationSec`. (Live Polymarket actually
  // staggers its 15-min markets, but for an aggregate edge estimate this is fine.)
  const stepMs = cfg.marketDurationSec * 1000;

  for (let openTs = cfg.startMs; openTs + stepMs <= cfg.endMs; openTs += stepMs) {
    const openK = pickSliceAt(klines, openTs);
    const resolveTs = openTs + stepMs;
    const resolveK = pickSliceAt(klines, resolveTs);
    if (!openK || !resolveK) continue;

    const strike = openK.close;
    const direction: 'up' | 'down' = Math.random() < 0.5 ? 'up' : 'down';

    // Walk the market every 5 seconds, looking for an edge.
    for (let t = openTs + 5000; t < resolveTs; t += 5000) {
      const idx = Math.floor((t - cfg.startMs) / 1000);
      const k = klines[idx];
      if (!k) break;
      const ttl = (resolveTs - t) / 1000;
      const annualVol = vols[idx];
      if (annualVol <= 0) continue;

      const fair = fairYes(k.close, strike, direction, ttl, annualVol);

      // Polymarket "shown" price = fair value `lagMs` ago.
      const lagIdx = Math.max(0, idx - Math.floor(DEFAULT_LAG_MS / 1000));
      const stalePrice = fairYes(klines[lagIdx].close, strike, direction, ttl, vols[lagIdx]);

      // Apply assumed half-spread as our buying cost.
      const polyAsk = Math.min(0.99, stalePrice + cfg.spreadBps / 10_000);
      const polyAskNo = Math.min(0.99, 1 - stalePrice + cfg.spreadBps / 10_000);

      const yesEdge = fair - polyAsk;
      const noEdge = (1 - fair) - polyAskNo;
      const side: 'YES' | 'NO' = yesEdge >= noEdge ? 'YES' : 'NO';
      const trueProb = side === 'YES' ? fair : 1 - fair;
      const price = side === 'YES' ? polyAsk : polyAskNo;
      const edgeBps = Math.round((trueProb - price) * 10_000) - cfg.slippageBps;
      if (edgeBps < cfg.edgeBpsThreshold) continue;

      const sized = kellySize({
        price,
        trueProb,
        bankrollUsd: cfg.bankrollUsd,
        kellyFractionCap: cfg.kellyFractionCap,
        maxStakeFraction: cfg.maxStakeFraction,
        maxPositionUsd: cfg.maxPositionUsd,
      });
      if (sized.usd < 1) continue;

      const shares = sized.usd / price;
      const upAtResolve = resolveK.close > strike;
      const yesWon = direction === 'up' ? upAtResolve : !upAtResolve;
      const won = side === 'YES' ? yesWon : !yesWon;
      const grossPnl = won ? shares * (1 - price) : -shares * price;
      const netPnl = grossPnl > 0 ? grossPnl * (1 - cfg.feeBps / 10_000) : grossPnl;

      trades.push({
        marketOpenMs: openTs,
        marketResolveMs: resolveTs,
        spot: k.close,
        strike,
        direction,
        fairProbAtEntry: fair,
        polymarketPriceAssumed: price,
        side,
        edgeBps,
        stakeUsd: sized.usd,
        shares,
        resolved: yesWon ? 'YES' : 'NO',
        grossPnl,
        netPnl,
      });
      break; // one trade per market in the simple harness
    }
  }

  let cum = 0;
  let peak = 0;
  let maxDD = 0;
  const dailyPnls = new Map<string, number>();
  let wins = 0;
  let edgeSum = 0;
  for (const t of trades) {
    cum += t.netPnl;
    peak = Math.max(peak, cum);
    maxDD = Math.max(maxDD, peak - cum);
    if (t.netPnl > 0) wins++;
    edgeSum += t.edgeBps;
    const day = new Date(t.marketResolveMs).toISOString().slice(0, 10);
    dailyPnls.set(day, (dailyPnls.get(day) ?? 0) + t.netPnl);
  }

  // Sharpe over daily PnL series, annualized to 365.
  const daily = [...dailyPnls.values()];
  const mean = daily.reduce((a, b) => a + b, 0) / Math.max(1, daily.length);
  const variance =
    daily.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, daily.length);
  const stdev = Math.sqrt(variance);
  const sharpe = stdev > 0 ? (mean / stdev) * Math.sqrt(365) : 0;

  const grossPnl = trades.reduce((a, t) => a + t.grossPnl, 0);
  const netPnl = trades.reduce((a, t) => a + t.netPnl, 0);

  return {
    scenario: `${cfg.underlying}-${cfg.marketDurationSec}s-thresh${cfg.edgeBpsThreshold}bps`,
    config: cfg,
    trades,
    wins,
    losses: trades.length - wins,
    grossPnl,
    netPnl,
    maxDrawdown: maxDD,
    hitRate: trades.length ? wins / trades.length : 0,
    avgEdgeBps: trades.length ? edgeSum / trades.length : 0,
    sharpe,
  };
}
