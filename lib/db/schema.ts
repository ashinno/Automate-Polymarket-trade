import {
  pgTable,
  serial,
  text,
  integer,
  doublePrecision,
  timestamp,
  boolean,
  jsonb,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

/**
 * Wallets the user is actively copying. One row per (target wallet) pair.
 * `lastSeenTimestamp` is how the cron poller knows what's already been copied.
 */
export const watchedWallets = pgTable(
  'watched_wallets',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    label: text('label'),
    enabled: boolean('enabled').notNull().default(true),
    baseSizeUsd: doublePrecision('base_size_usd').notNull().default(25),
    maxPositionUsd: doublePrecision('max_position_usd').notNull().default(50),
    slippagePct: integer('slippage_pct').notNull().default(5),
    stopLossPct: integer('stop_loss_pct'),
    sellMode: text('sell_mode').notNull().default('Same %'),
    lastSeenTimestamp: integer('last_seen_timestamp').notNull().default(0),
    verdict: text('verdict'), // COPY / WATCHLIST / AVOID
    confidence: text('confidence'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    addressIdx: uniqueIndex('watched_wallets_addr').on(t.address),
  }),
);

/**
 * Cached AI verdicts so we don't burn tokens analyzing the same wallet repeatedly.
 */
export const verdicts = pgTable(
  'verdicts',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    verdict: text('verdict').notNull(),
    confidence: text('confidence').notNull(),
    payload: jsonb('payload').notNull(),
    stats: jsonb('stats').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    addressIdx: index('verdicts_addr_idx').on(t.address),
  }),
);

/**
 * Every mirror execution we attempt. `dryRun=true` rows are simulations.
 * Use this table to compute realized PnL of the copy program.
 */
export const executions = pgTable(
  'executions',
  {
    id: serial('id').primaryKey(),
    watchedWalletId: integer('watched_wallet_id').notNull(),
    sourceTradeId: text('source_trade_id').notNull(),
    sourceTimestamp: integer('source_timestamp').notNull(),
    sourceTokenId: text('source_token_id').notNull(),
    sourceSide: text('source_side').notNull(),
    sourcePrice: doublePrecision('source_price').notNull(),
    sourceUsd: doublePrecision('source_usd').notNull(),
    marketTitle: text('market_title'),
    ourLimitPrice: doublePrecision('our_limit_price').notNull(),
    ourShares: doublePrecision('our_shares').notNull(),
    ourUsd: doublePrecision('our_usd').notNull(),
    dryRun: boolean('dry_run').notNull(),
    success: boolean('success').notNull(),
    orderId: text('order_id'),
    errorMessage: text('error_message'),
    skippedReason: text('skipped_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    walletIdx: index('exec_wallet_idx').on(t.watchedWalletId),
    sourceUniq: uniqueIndex('exec_source_uniq').on(t.watchedWalletId, t.sourceTradeId),
  }),
);

/**
 * Cumulative spend per UTC day, used by the daily-spend kill switch.
 */
export const dailySpend = pgTable(
  'daily_spend',
  {
    day: text('day').primaryKey(), // YYYY-MM-DD UTC
    usd: doublePrecision('usd').notNull().default(0),
  },
);

export type WatchedWallet = typeof watchedWallets.$inferSelect;
export type NewWatchedWallet = typeof watchedWallets.$inferInsert;
export type Verdict = typeof verdicts.$inferSelect;
export type Execution = typeof executions.$inferSelect;
export type NewExecution = typeof executions.$inferInsert;

// ─── Latency-arbitrage stack ────────────────────────────────────────────────

/**
 * Active short-duration crypto markets we monitor (BTC/ETH 5min, 15min, 1h).
 * Refreshed by `app/api/cron/arb-housekeep`.
 */
export const arbMarkets = pgTable(
  'arb_markets',
  {
    id: serial('id').primaryKey(),
    conditionId: text('condition_id').notNull(),
    yesTokenId: text('yes_token_id').notNull(),
    noTokenId: text('no_token_id').notNull(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    underlying: text('underlying').notNull(), // 'BTC' | 'ETH'
    direction: text('direction').notNull(), // 'up' | 'down'
    referencePrice: doublePrecision('reference_price'), // strike if explicit (e.g. "BTC > 60000")
    expiresAt: timestamp('expires_at').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    conditionUniq: uniqueIndex('arb_markets_cond').on(t.conditionId),
    expiresIdx: index('arb_markets_exp').on(t.expiresAt),
  }),
);

/**
 * Every edge the detector sees, even if not executed. Diagnostic + backtest input.
 */
export const arbSignals = pgTable(
  'arb_signals',
  {
    id: serial('id').primaryKey(),
    marketId: integer('market_id').notNull(),
    detectedAt: timestamp('detected_at').notNull().defaultNow(),
    binanceMid: doublePrecision('binance_mid').notNull(),
    binanceImpliedProb: doublePrecision('binance_implied_prob').notNull(),
    polymarketYesMid: doublePrecision('polymarket_yes_mid').notNull(),
    edgeBps: integer('edge_bps').notNull(), // signed: +ve = buy YES, -ve = buy NO
    side: text('side').notNull(), // 'YES_BUY' | 'NO_BUY'
    kellyFraction: doublePrecision('kelly_fraction').notNull(),
    suggestedUsd: doublePrecision('suggested_usd').notNull(),
    executed: boolean('executed').notNull().default(false),
    executionId: integer('execution_id'),
    skippedReason: text('skipped_reason'),
  },
  (t) => ({
    marketIdx: index('arb_signals_market').on(t.marketId),
    detectedIdx: index('arb_signals_at').on(t.detectedAt),
  }),
);

/**
 * Open arb positions tracked separately from copy-trade executions so the
 * exit watcher can find them quickly.
 */
export const arbPositions = pgTable(
  'arb_positions',
  {
    id: serial('id').primaryKey(),
    marketId: integer('market_id').notNull(),
    signalId: integer('signal_id').notNull(),
    tokenId: text('token_id').notNull(),
    side: text('side').notNull(), // 'YES' | 'NO'
    entryPrice: doublePrecision('entry_price').notNull(),
    shares: doublePrecision('shares').notNull(),
    usdSpent: doublePrecision('usd_spent').notNull(),
    fairValueAtEntry: doublePrecision('fair_value_at_entry').notNull(),
    targetExitPrice: doublePrecision('target_exit_price').notNull(),
    status: text('status').notNull().default('open'), // open | closed | resolved
    closedAt: timestamp('closed_at'),
    realizedPnl: doublePrecision('realized_pnl'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    statusIdx: index('arb_pos_status').on(t.status),
  }),
);

/**
 * Backtest report log. Each row is one run of the harness.
 */
export const backtestRuns = pgTable('backtest_runs', {
  id: serial('id').primaryKey(),
  scenario: text('scenario').notNull(),
  edgeBpsThreshold: integer('edge_bps_threshold').notNull(),
  kellyFraction: doublePrecision('kelly_fraction').notNull(),
  feeBps: integer('fee_bps').notNull(),
  startTs: integer('start_ts').notNull(),
  endTs: integer('end_ts').notNull(),
  trades: integer('trades').notNull(),
  wins: integer('wins').notNull(),
  grossPnl: doublePrecision('gross_pnl').notNull(),
  netPnl: doublePrecision('net_pnl').notNull(),
  maxDrawdown: doublePrecision('max_drawdown').notNull(),
  sharpe: doublePrecision('sharpe'),
  payload: jsonb('payload'), // per-trade detail
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export type ArbMarket = typeof arbMarkets.$inferSelect;
export type NewArbMarket = typeof arbMarkets.$inferInsert;
export type ArbSignal = typeof arbSignals.$inferSelect;
export type NewArbSignal = typeof arbSignals.$inferInsert;
export type ArbPosition = typeof arbPositions.$inferSelect;
export type NewArbPosition = typeof arbPositions.$inferInsert;
export type BacktestRun = typeof backtestRuns.$inferSelect;
