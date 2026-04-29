import type { PolymarketTrade } from '../polymarket/types';

export interface SizingInputs {
  /** What the source trader spent in USDC on this trade. */
  sourceUsd: number;
  /** Source trader's typical trade size, used to detect outliers. */
  sourceAvgUsd: number;
  /** Source trader's bankroll proxy (sum of active positions + recent volume). */
  sourceBankrollUsd: number;
  /** Copier's bankroll dedicated to this wallet. */
  copyBankrollUsd: number;
  /** Hard ceiling per position from env. */
  maxPositionUsd: number;
  /** Per-trade base, in dollars (from the AI verdict). */
  baseSizeUsd: number;
}

export interface SizingDecision {
  usdToSpend: number;
  shares: number;
  reasoning: string;
  skip: boolean;
}

/**
 * Translate the source trader's USDC trade into a sized copy trade.
 *
 * The rule of thumb (matches the guide): never copy 1:1 unless the source
 * bankroll is similar to ours. Default to a fixed fraction of our bankroll,
 * scaled down when the source is making a "big bet" relative to their average.
 */
export function sizeMirrorTrade(trade: PolymarketTrade, inputs: SizingInputs): SizingDecision {
  if (trade.side === 'SELL') {
    // For sells, we use Same-% by default: caller passes the share count we currently hold.
    return { usdToSpend: 0, shares: 0, reasoning: 'SELL handled by holdings ratio elsewhere', skip: false };
  }

  if (trade.price <= 0 || trade.price >= 1) {
    return { usdToSpend: 0, shares: 0, reasoning: `Invalid price ${trade.price}`, skip: true };
  }

  const sourceConvictionMultiplier = Math.min(
    2,
    inputs.sourceAvgUsd > 0 ? inputs.sourceUsd / inputs.sourceAvgUsd : 1,
  );

  // Start with the AI-recommended base size, scale by conviction, cap by per-position max.
  const proposed = inputs.baseSizeUsd * sourceConvictionMultiplier;
  const usd = Math.min(proposed, inputs.maxPositionUsd, inputs.copyBankrollUsd);

  if (usd < 1) {
    return { usdToSpend: 0, shares: 0, reasoning: 'Below $1 threshold', skip: true };
  }

  // Polymarket CLOB orders are denominated in shares, not USDC.
  const shares = Math.floor((usd / trade.price) * 100) / 100;

  return {
    usdToSpend: usd,
    shares,
    reasoning: [
      `base=$${inputs.baseSizeUsd.toFixed(0)}`,
      `conviction×${sourceConvictionMultiplier.toFixed(2)}`,
      `proposed=$${proposed.toFixed(2)}`,
      `clamped=$${usd.toFixed(2)}`,
    ].join(' '),
    skip: false,
  };
}

/**
 * Derive the slippage-adjusted limit price. We add a worsening buffer
 * (slippage) so the order behaves like a "market-up-to" instruction.
 */
export function slippageAdjustedPrice(traderPrice: number, side: 'BUY' | 'SELL', slippagePct: number): number {
  const buffer = slippagePct / 100;
  if (side === 'BUY') {
    // Willing to pay up to traderPrice * (1 + slip), capped at 0.99.
    return Math.min(0.99, traderPrice * (1 + buffer));
  }
  // SELL: willing to accept down to traderPrice * (1 - slip), floored at 0.01.
  return Math.max(0.01, traderPrice * (1 - buffer));
}

/**
 * Latency penalty — if too much time passed since the source trade, the price
 * has likely moved past our slippage tolerance. We bail rather than chase.
 */
export function latencyAcceptable(tradeTimestampSec: number, maxLagSec = 300): boolean {
  const lag = Date.now() / 1000 - tradeTimestampSec;
  return lag <= maxLagSec;
}
