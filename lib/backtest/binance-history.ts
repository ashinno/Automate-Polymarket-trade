/**
 * Pull historical Binance kline (candlestick) data for backtesting. Public
 * REST endpoint, no auth, generous rate limit.
 *
 *   GET https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime=...
 */

export interface Kline {
  ts: number; // open time, ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const BASE = 'https://api.binance.com';

const VALID_INTERVALS = new Set(['1s', '1m', '5m', '15m', '1h']);

export async function fetchKlines(opts: {
  symbol: string;
  interval: '1s' | '1m' | '5m' | '15m' | '1h';
  startMs: number;
  endMs: number;
}): Promise<Kline[]> {
  if (!VALID_INTERVALS.has(opts.interval)) throw new Error(`bad interval ${opts.interval}`);
  const out: Kline[] = [];
  let cursor = opts.startMs;
  // Binance returns max 1000 candles per call; loop until done.
  while (cursor < opts.endMs) {
    const params = new URLSearchParams({
      symbol: opts.symbol.toUpperCase(),
      interval: opts.interval,
      startTime: String(cursor),
      endTime: String(opts.endMs),
      limit: '1000',
    });
    const res = await fetch(`${BASE}/api/v3/klines?${params}`);
    if (!res.ok) throw new Error(`binance ${res.status}`);
    const rows = (await res.json()) as unknown[][];
    if (rows.length === 0) break;
    for (const r of rows) {
      out.push({
        ts: Number(r[0]),
        open: parseFloat(r[1] as string),
        high: parseFloat(r[2] as string),
        low: parseFloat(r[3] as string),
        close: parseFloat(r[4] as string),
        volume: parseFloat(r[5] as string),
      });
    }
    cursor = Number(rows[rows.length - 1][6]) + 1; // close-time + 1ms
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * Realized vol over a sliding window, computed from a kline series.
 */
export function rollingAnnualizedVol(klines: Kline[], windowSize: number): number[] {
  const out: number[] = new Array(klines.length).fill(0);
  if (klines.length < windowSize + 1) return out;
  const returns: number[] = new Array(klines.length - 1);
  for (let i = 1; i < klines.length; i++) {
    returns[i - 1] = Math.log(klines[i].close / klines[i - 1].close);
  }
  const intervalSec = (klines[1].ts - klines[0].ts) / 1000;
  const samplesPerYear = (365 * 24 * 60 * 60) / intervalSec;
  const sqrtScale = Math.sqrt(samplesPerYear);
  for (let i = windowSize; i < klines.length; i++) {
    const slice = returns.slice(i - windowSize, i);
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / slice.length;
    out[i] = Math.sqrt(variance) * sqrtScale;
  }
  return out;
}
