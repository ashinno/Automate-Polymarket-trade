import type { ArbMarket } from '../db/schema';
import type { BinanceFeed } from '../binance/ws';
import { fairYes } from '../binance/fair-value';
import { getMid } from '../polymarket/orderbook';
import { kellySize } from './kelly';

export interface EdgeDetection {
  market: ArbMarket;
  binanceMid: number;
  binanceImpliedProb: number;
  polymarketYesMid: number;
  polymarketYesAsk: number;
  polymarketNoAsk: number;
  edgeBps: number; // signed: positive = Yes is underpriced (BUY YES); negative = No is underpriced
  side: 'YES_BUY' | 'NO_BUY';
  kellyFraction: number;
  suggestedUsd: number;
  reason?: string;
}

export interface DetectorConfig {
  edgeBpsThreshold: number; // ignore signals below this (e.g. 800 = 8 percentage points)
  bankrollUsd: number;
  kellyFractionCap: number;
  maxStakeFraction: number;
  maxPositionUsd: number;
  /** Skip when book is wider than this. Wide books = bad fills. */
  maxSpreadBps: number;
  /** Skip when less than this many seconds remain — execution lag eats the edge. */
  minSecondsToExpiry: number;
  /** Realized-vol window in ms. */
  volWindowMs: number;
}

const DEFAULT_CFG: DetectorConfig = {
  edgeBpsThreshold: 800,
  bankrollUsd: 1000,
  kellyFractionCap: 0.25,
  maxStakeFraction: 0.05,
  maxPositionUsd: 50,
  maxSpreadBps: 200,
  minSecondsToExpiry: 60,
  volWindowMs: 60_000,
};

export function loadDetectorConfig(): DetectorConfig {
  return {
    edgeBpsThreshold: parseInt(process.env.ARB_EDGE_THRESHOLD_BPS ?? '800', 10),
    bankrollUsd: parseFloat(process.env.COPY_BANKROLL_USD ?? '1000'),
    kellyFractionCap: parseFloat(process.env.ARB_KELLY_CAP ?? '0.25'),
    maxStakeFraction: parseFloat(process.env.ARB_MAX_STAKE_FRACTION ?? '0.05'),
    maxPositionUsd: parseFloat(process.env.MAX_POSITION_USD ?? '50'),
    maxSpreadBps: parseInt(process.env.ARB_MAX_SPREAD_BPS ?? '200', 10),
    minSecondsToExpiry: parseInt(process.env.ARB_MIN_TTL_SEC ?? '60', 10),
    volWindowMs: parseInt(process.env.ARB_VOL_WINDOW_MS ?? '60000', 10),
  };
}

interface Skip {
  reason: string;
}

export async function detectEdge(
  market: ArbMarket,
  feed: BinanceFeed,
  cfg: DetectorConfig = DEFAULT_CFG,
): Promise<EdgeDetection | Skip> {
  const symbol = `${market.underlying}USDT`;
  const tick = feed.latest(symbol);
  if (!tick) return { reason: 'no-binance-tick' };

  const ttl = (market.expiresAt.getTime() - Date.now()) / 1000;
  if (ttl < cfg.minSecondsToExpiry) return { reason: `ttl<${cfg.minSecondsToExpiry}s` };

  const vol = feed.realizedVol(symbol, cfg.volWindowMs);
  if (vol <= 0) return { reason: 'no-vol-yet' };

  const strike = market.referencePrice ?? tick.price;
  const fairProb = fairYes(tick.price, strike, market.direction as 'up' | 'down', ttl, vol);

  const [yesBook, noBook] = await Promise.all([
    getMid(market.yesTokenId).catch(() => null),
    getMid(market.noTokenId).catch(() => null),
  ]);
  if (!yesBook || !noBook) return { reason: 'no-book' };
  if (yesBook.spreadBps > cfg.maxSpreadBps && noBook.spreadBps > cfg.maxSpreadBps) {
    return { reason: `spread>${cfg.maxSpreadBps}bps` };
  }

  // Two candidate trades: BUY YES at yesBook.bestAsk vs BUY NO at noBook.bestAsk.
  // Pick whichever has more edge. (We never sell first — IOC posting only.)
  const yesEdge = fairProb - yesBook.bestAsk;
  const noEdge = (1 - fairProb) - noBook.bestAsk;

  let side: 'YES_BUY' | 'NO_BUY';
  let trueProb: number;
  let price: number;
  if (yesEdge >= noEdge) {
    side = 'YES_BUY';
    trueProb = fairProb;
    price = yesBook.bestAsk;
  } else {
    side = 'NO_BUY';
    trueProb = 1 - fairProb;
    price = noBook.bestAsk;
  }

  const edgeBps = Math.round((trueProb - price) * 10_000);
  if (edgeBps < cfg.edgeBpsThreshold) {
    return { reason: `edge=${edgeBps}bps<${cfg.edgeBpsThreshold}` };
  }

  const sized = kellySize({
    price,
    trueProb,
    bankrollUsd: cfg.bankrollUsd,
    kellyFractionCap: cfg.kellyFractionCap,
    maxStakeFraction: cfg.maxStakeFraction,
    maxPositionUsd: cfg.maxPositionUsd,
  });
  if (sized.usd < 1) return { reason: `kelly-too-small (${sized.reason ?? 'sub-$1'})` };

  return {
    market,
    binanceMid: tick.price,
    binanceImpliedProb: fairProb,
    polymarketYesMid: yesBook.mid,
    polymarketYesAsk: yesBook.bestAsk,
    polymarketNoAsk: noBook.bestAsk,
    edgeBps,
    side,
    kellyFraction: sized.stakeFraction,
    suggestedUsd: sized.usd,
  };
}

export function isEdge(x: EdgeDetection | Skip): x is EdgeDetection {
  return 'edgeBps' in x;
}
