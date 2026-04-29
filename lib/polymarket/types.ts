export type Side = 'BUY' | 'SELL';

export interface PolymarketTrade {
  // Stable identifier we use to dedupe (transactionHash + tokenId works well).
  id: string;
  proxyWallet: string;
  timestamp: number; // unix seconds
  conditionId: string;
  asset: string; // tokenId of the YES/NO outcome
  side: Side;
  outcome: 'Yes' | 'No' | string;
  price: number; // 0..1
  size: number; // shares
  usdcSize: number; // notional in USDC
  transactionHash: string;
  marketSlug?: string;
  marketTitle?: string;
}

export interface WalletPosition {
  conditionId: string;
  asset: string;
  size: number;
  avgPrice: number;
  curPrice: number;
  cashPnl: number;
  percentPnl: number;
  outcome: string;
  title?: string;
}

export interface WalletStats {
  address: string;
  pnl: number; // lifetime realized + unrealized in USD
  winRate: number; // 0..1 over resolved markets
  totalTrades: number;
  accountAgeDays: number;
  avgTradeUsd: number;
  activePositions: number;
  topCategories: string[];
  tradesPerDay: number;
  tradesPerMonth: number;
  topWins: Array<{ market: string; pnl: number }>;
  // Convenience: derived fields used by the AI evaluator and risk module.
  liquidityScore: number; // 0..1 — heuristic from avg market 24h volume
  smoothness: number; // 0..1 — how steady the equity curve looks
}

export interface OrderArgs {
  tokenId: string;
  side: Side;
  // For market-style fills we set price slightly worse than the trader's fill
  // by `slippageBps`; CLOB will fill at the best available level.
  price: number; // 0..1
  size: number; // shares (BUY = USDC notional / price; SELL = shares)
  feeRateBps?: number;
}

export interface ExecutionResult {
  ok: boolean;
  orderId?: string;
  filled?: number;
  avgPrice?: number;
  error?: string;
  dryRun: boolean;
}
