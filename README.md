# Polymarket copy trader + latency arb

Two profitable strategies on one stack. Both go through the same CLOB executor with the same kill switches.

| Mode | What it does | Speed | Brain |
| --- | --- | --- | --- |
| **Wallet copy** | Find a profitable Polymarket wallet, evaluate it with Claude, mirror its trades with risk controls. | Vercel Cron, 60s | Claude Sonnet 4.6 (verdict + sizing) |
| **Latency arb** | Exploit the ~2.7s lag between Binance and Polymarket on short-duration BTC/ETH markets. | Long-running worker, 1s tick | Deterministic (Black-Scholes + Kelly) |

Pick one or run both — they share Postgres, CLOB credentials, and the four-layer kill switch.

---

## Workflow at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│                        ── WALLET COPY MODE ──                        │
│                                                                      │
│  you paste 0x…   ─▶  /api/wallets/analyze                            │
│                       │                                              │
│                       ├─ buildWalletStats()                          │
│                       │   ├─ data-api: trades + positions + PnL      │
│                       │   ├─ gamma-api: per-market liquidity         │
│                       │   └─ derived: trades/day, categories,        │
│                       │              equity-curve smoothness         │
│                       │                                              │
│                       ▼                                              │
│                   Claude (AI Gateway)                                │
│                       │                                              │
│                       ▼                                              │
│           { verdict: COPY|WATCHLIST|AVOID,                           │
│             ares: { sizeUsd, slippage, sellMode, … } }               │
│                       │                                              │
│           you click "Start copying"  ─▶  watched_wallets row         │
│                                                                      │
│  every 60s:  Vercel Cron  ─▶  /api/cron/poll                         │
│                       │                                              │
│                       ├─ for each enabled wallet:                    │
│                       │   ├─ fetch trades since lastSeenTimestamp    │
│                       │   └─ for each new trade → mirrorTrade()      │
│                       │       ├─ idempotency check                   │
│                       │       ├─ latency gate (>10min → skip)        │
│                       │       ├─ daily-spend cap                     │
│                       │       ├─ Kelly-style sizing                  │
│                       │       ├─ slippage-adjusted limit price       │
│                       │       └─ placeOrder(GTC)  ─▶  CLOB           │
│                       │                                              │
│                       ▼                                              │
│                  executions table  ─▶  /copies dashboard             │
└──────────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────────┐
│                        ── LATENCY ARB MODE ──                        │
│                                                                      │
│  every 5min:  Vercel Cron  ─▶  /api/cron/arb-housekeep               │
│                       │                                              │
│                       ├─ gamma-api: discover BTC/ETH 5/15/60-min     │
│                       │   markets, parse strike + direction          │
│                       ├─ upsert into arb_markets                     │
│                       └─ reconcile expired positions                 │
│                                                                      │
│  always-on:   arb-worker  (Fly.io / Railway / VPS)                   │
│                       │                                              │
│                       ├── Binance WS ─▶ ring buffer (per symbol)     │
│                       │                                              │
│                       ├── tick loop (every 1s):                      │
│                       │   for each enabled arb_market:               │
│                       │     ┌─ fairYes(spot, strike, dir, ttl, vol)  │
│                       │     ├─ getMid(yesTokenId), getMid(noTokenId) │
│                       │     ├─ pick side with bigger edge            │
│                       │     ├─ edge ≥ ARB_EDGE_THRESHOLD_BPS?        │
│                       │     ├─ kellySize() → suggestedUsd            │
│                       │     └─ executeEdge() ─▶ placeOrder(IOC)      │
│                       │                                              │
│                       └── exit loop (every 3s):                      │
│                           for each open arb_position:                │
│                             ├─ target hit? close                     │
│                             ├─ < 30s to resolve? close               │
│                             ├─ edge inverted by 5pp? close           │
│                             └─ else hold                             │
│                                                                      │
│                                  ▼                                   │
│              arb_signals + arb_positions  ─▶  /arb dashboard         │
└──────────────────────────────────────────────────────────────────────┘
```

---

## How wallet copy mode works

### 1. You analyze a wallet (manual, on-demand)

Open `/`, paste a Polymarket wallet address, hit Analyze.

[`/api/wallets/analyze`](app/api/wallets/analyze/route.ts) calls [`buildWalletStats()`](lib/polymarket/data-api.ts) which fans out three parallel HTTP calls:

- `data-api.polymarket.com/trades?user=…` — last 500 trades
- `data-api.polymarket.com/positions?user=…` — open positions
- `data-api.polymarket.com/profitloss?user=…` — lifetime PnL

It then computes signals you can't get from any single endpoint:

| Signal | What it catches |
| --- | --- |
| trades-per-day | bot vs. human pace |
| top categories (regex over titles) | "specializes in esports + sports" — data-derived, not vibes |
| equity-curve smoothness (stdev of daily PnL deltas) | "1 lucky bet" wallets that look like geniuses for 3 days |
| average market liquidity (joined against gamma-api) | low-liquidity snipers whose edge dies when you copy |

### 2. Claude returns a verdict

[`lib/ai/evaluator.ts`](lib/ai/evaluator.ts) feeds the fact sheet to **Claude Sonnet 4.6 via Vercel AI Gateway** with the structured prompt from the guide. Returns a Zod-validated object:

```ts
{ verdict: 'COPY' | 'WATCHLIST' | 'AVOID',
  confidence: 'LOW' | 'MEDIUM' | 'HIGH',
  reasons: string[], redFlags: string[],
  ares: { buyMode, sellMode, slippagePct, sizeUsd, stopLossPct },
  summary: string }
```

The verdict is cached in `verdicts`. The UI disables "Start copying" when verdict is `AVOID`.

### 3. Click Start copying

`POST /api/copies` writes a row into `watched_wallets` with the AI-recommended sizing/slippage. `lastSeenTimestamp = now` — only forward-going trades are mirrored.

### 4. Cron runs every minute (automatic)

`vercel.ts` schedules `/api/cron/poll`. Vercel adds `Authorization: Bearer $CRON_SECRET`; the route rejects everything else.

[`pollAllWallets()`](lib/watcher/poll.ts) per enabled wallet:

1. Fetches trades since `lastSeenTimestamp`.
2. Sorts chronologically (so SELL after BUY is consistent).
3. Calls `mirrorTrade(wallet, trade)` for each.
4. Advances the cursor.

### 5. Mirror execution — six gates

[`lib/watcher/executor.ts`](lib/watcher/executor.ts):

```
┌─ Idempotency       unique(walletId, sourceTradeId)? skip
├─ Latency           trade > 10min old? skip ("don't chase stale prices")
├─ Daily-spend cap   already + this > MAX_DAILY_SPEND_USD? skip
├─ SELL branch       fetch holdings; if 0, skip
├─ Sizing            base × conviction-multiplier × max-cap
└─ Slippage clamp    limit = trader_price ± slippage%, in [0.01, 0.99]
```

Then `placeOrder(GTC)` → CLOB. Records to `executions` with `dryRun=true|false`.

### 6. Watch `/copies`

Server component lists active wallets and the last 50 mirror executions. Skip reasons (`latency`, `daily-cap-reached`, `already-mirrored`) are visible — that's how you confirm the safety logic is firing.

---

## How latency arb mode works

This one doesn't follow a wallet — it follows **Binance**. Polymarket's short-duration BTC/ETH markets re-price on a ~2.7s lag because there's no market-making desk. We trade against that lag.

### 1. Discovery (housekeep cron, every 5 min)

`/api/cron/arb-housekeep` calls [`discoverShortDurationMarkets()`](lib/polymarket/markets.ts) which queries gamma-api for active markets, filters for BTC/ETH, parses direction (`up`/`down`) and strike from the question text:

```
"Will BTC be above $62,000 at 4PM UTC?"
   → underlying=BTC, direction=up, referencePrice=62000, expiresAt=…
   → yesTokenId, noTokenId
```

Upserts into `arb_markets`. Expired rows are flipped `enabled=false` (kept for backtest joins). Resolved positions get reconciled.

### 2. The arb worker (always-on, on Fly.io)

[`scripts/arb-worker.ts`](scripts/arb-worker.ts) runs **outside Vercel** because Vercel Functions cap at 300s. Two concurrent loops.

**Tick loop, every 1s** — see the diagram above. The math:

- **Fair YES probability** ([`lib/binance/fair-value.ts`](lib/binance/fair-value.ts)): GBM model. `P(S_T > strike) = N( (ln(S_now/strike) + (drift − σ²/2)·τ) / (σ·√τ) )`. Vol comes from realized stdev of log returns over a 60s window in the ring buffer.

- **Edge** ([`lib/arb/edge.ts`](lib/arb/edge.ts)): for each market, compute edge against both YES ask and NO ask, pick the side with more edge. Skip if `< ARB_EDGE_THRESHOLD_BPS` (default 800 bps = 8 percentage points), if spread is wider than 200 bps, or if TTL is under 60s.

- **Kelly sizing** ([`lib/arb/kelly.ts`](lib/arb/kelly.ts)): `(q − p) / (1 − p)` × ¼-Kelly cap × max-stake-fraction × env max-position. Conservative on purpose.

- **IOC execution** ([`lib/arb/executor.ts`](lib/arb/executor.ts)): IOC, **not GTC**. The whole point of latency arb is that the gap closes within seconds — a GTC order sits on the book and you become the bagholder of the post-correction price.

**Exit loop, every 3s** ([`lib/arb/exit.ts`](lib/arb/exit.ts)):

```
expired (< 30s to resolution)?       → exit at market
book has converged to target ± 1pp?  → exit, bank profit
edge inverted by 5pp?                → exit, cut loss
otherwise                            → hold
```

Records realized PnL net of 2% Polymarket fee.

### 3. Backtest gate (before live)

`pnpm backtest --underlying BTC --duration 900 --days 7` runs the entire pipeline against historical Binance 1s klines. Same fair-value math, same Kelly, same edge threshold. Models Polymarket as "fair value 2.7s ago + half-spread", applies fees and slippage, prints hit rate / Sharpe / max drawdown / net PnL.

Persists to `backtest_runs`. Visible on `/arb`. **Don't flip `DRY_RUN=false` until this is positive across multiple windows.**

---

## The four-layer kill switch

Both pipelines route every order through [`lib/polymarket/clob.ts`](lib/polymarket/clob.ts). Four independent kill points checked per order:

1. `KILL_SWITCH=true` (env) → return error immediately, no API call.
2. `DRY_RUN=true` (env) → fabricate a successful response, log it, no API call.
3. `daily_spend` table → executor refuses if today's total + this trade > `MAX_DAILY_SPEND_USD`.
4. Per-row `enabled=false` → cron skips entirely.

Any one of these stops trades. Even if Postgres goes down, the env-level switches still work.

Plus structural protections:

- **Idempotency**: unique constraint on `(walletId, sourceTradeId)` for copies, on `(marketId, side, status='open')` for arb. Restarting workers never double-fills.
- **Slippage clamp**: limit prices bounded to `[0.01, 0.99]` so we can't accidentally pay $1+ per share.
- **Latency rejection**: copy mode skips trades >10min old; arb mode skips markets with TTL <60s.

---

## Setup

### 0. Prereqs

- Node 20+, pnpm or npm
- A **dedicated** Polygon wallet with USDC. Cap the funds you put in it. Don't reuse a personal wallet.
- A Vercel account (free tier works)
- A Fly.io account if you want latency-arb mode (free tier works)

### 1. Install + link

```bash
pnpm install
cp .env.example .env.local
vercel link
vercel install neon          # provisions Postgres, injects POSTGRES_URL
vercel env pull .env.local   # syncs DB + AI_GATEWAY_API_KEY
pnpm db:push                 # creates all tables (copy + arb)
```

### 2. Polymarket credentials

After the one-time bootstrap (see [Polymarket docs](https://docs.polymarket.com/)) you'll have:

```env
POLY_PRIVATE_KEY=0x...              # signs orders
POLY_FUNDER_ADDRESS=0x...           # proxy wallet that funds them
POLY_PROXY_WALLET_ADDRESS=0x...     # same as funder for most setups
POLY_API_KEY=...                    # derived via clob_client.create_or_derive_api_creds
POLY_API_SECRET=...
POLY_API_PASSPHRASE=...
```

```bash
vercel env add POLY_PRIVATE_KEY production
# repeat for the rest
```

### 3. Run locally in DRY_RUN

```bash
pnpm dev
# → open http://localhost:3000
# → paste 0x161eb16874e34f545991e774b4e1ac5b65f86ef0 (valnecy from guide 1)
```

`DRY_RUN=true` is the default. Mirror executions are simulated and recorded with `dryRun=true` so you can verify sizing, slippage, and idempotency without spending real USDC.

### 4. Smoke-test the cron

```bash
pnpm watcher:once
```

Same code path the cron uses — runs once, prints results.

### 5. Deploy Vercel side

```bash
vercel deploy --prod
vercel cron list             # confirm /api/cron/poll + /api/cron/arb-housekeep registered
```

### 6. (Latency arb only) Deploy worker

**Required: backtest first.** Don't skip this. The guide's OpenClaw run got liquidated because they did.

```bash
pnpm backtest --underlying BTC --duration 900 --days 7
pnpm backtest --underlying ETH --duration 300 --days 3
```

Both should report positive net PnL after fees. View on `/arb`.

Then ship the worker:

```bash
fly launch --no-deploy --copy-config   # uses fly.toml
fly secrets import < .env.local        # POSTGRES_URL, POLY_*, ARB_*
fly deploy
fly logs                               # watch edges fire
```

### 7. Go live (only after 24h+ in dry-run)

```bash
vercel env add DRY_RUN production       # value: false
vercel deploy --prod
fly secrets set DRY_RUN=false
```

If anything goes wrong:

```bash
vercel env add KILL_SWITCH production   # value: true   (instant stop, no redeploy)
fly secrets set KILL_SWITCH=true
```

---

## Architecture

```
                 ┌────────────────────────────────────────┐
   Browser  ──▶  │  Next.js 16 (App Router) on Vercel     │
                 │   /            wallet analyzer         │
                 │   /copies      active copies + history │
                 │   /arb         arb dashboard           │
                 │   /api/wallets/analyze                 │
                 │   /api/copies                          │
                 │   /api/cron/poll          (1/min)      │
                 │   /api/cron/arb-housekeep (5/min)      │
                 └────────────┬───────────────────────────┘
                              │
            ┌─────────────────┼──────────────────────────┐
            ▼                 ▼                          ▼
   ┌────────────────┐ ┌────────────────┐      ┌──────────────────────┐
   │ Vercel AI       │ │ Polymarket      │      │ Polymarket CLOB     │
   │ Gateway →      │ │ data-api +      │      │ (signed orders via  │
   │ Claude Sonnet  │ │ gamma-api       │      │ @polymarket/clob-   │
   │ 4.6            │ │                 │      │ client)             │
   └────────────────┘ └────────────────┘      └──────────────────────┘
                              ▲                          ▲
                              │                          │
                       ┌──────┴──────────────────────────┴───────┐
                       │  arb-worker (Fly.io, always-on)         │
                       │   Binance WS ─▶ fair value ─▶ edge ─▶  │
                       │   IOC executor + exit watcher           │
                       └─────────────────────────────────────────┘
                                       │
                                       ▼
                              ┌────────────────┐
                              │ Neon Postgres  │
                              │ (Drizzle ORM)  │
                              │                │
                              │ watched_wallets│
                              │ executions     │
                              │ verdicts       │
                              │ daily_spend    │
                              │ arb_markets    │
                              │ arb_signals    │
                              │ arb_positions  │
                              │ backtest_runs  │
                              └────────────────┘
```

---

## File map

```
app/
  page.tsx                          wallet analyzer UI
  copies/page.tsx                   active copies + execution history
  arb/page.tsx                      arb dashboard (markets, signals, positions, backtests)
  layout.tsx, globals.css
  api/
    wallets/analyze/route.ts        POST: stats + Claude verdict
    copies/route.ts                 GET/POST/DELETE watched wallets
    cron/poll/route.ts              Vercel Cron (1/min) — copy mode
    cron/arb-housekeep/route.ts     Vercel Cron (5/min) — arb market discovery
    health/route.ts

lib/
  ai/evaluator.ts                   Claude wallet evaluator (AI Gateway)
  polymarket/
    types.ts
    data-api.ts                     trades / positions / PnL / liquidity
    markets.ts                      gamma-api short-duration discovery
    clob.ts                         signed orders, GTC + IOC, kill switches
    orderbook.ts                    cached mid-quote helper
  watcher/
    poll.ts                         Vercel Cron handler logic
    executor.ts                     mirror trade with 6 gates
  arb/
    edge.ts                         fair-value vs book edge detector
    kelly.ts                        fractional Kelly sizer
    executor.ts                     IOC executor with dedupe + spend cap
    exit.ts                         target-hit / inverted / expiry exits
  backtest/
    binance-history.ts              klines fetcher + rolling vol
    replay.ts                       full pipeline replay against history
  binance/
    ws.ts                           WebSocket + ring buffer
    fair-value.ts                   Black-Scholes implied probability
  risk/
    sizing.ts                       conviction-scaled copy sizing
  db/
    schema.ts                       Drizzle schema (8 tables)
    client.ts                       Postgres client

scripts/
  watcher-once.ts                   manual single-cycle copy poll
  arb-worker.ts                     long-running arb worker (Fly.io entrypoint)
  backtest.ts                       pnpm backtest CLI

components/
  WalletAnalyzer.tsx                client-side analyze form

vercel.ts                           framework + cron schedule
fly.toml                            arb worker deployment
Dockerfile                          arb worker image (NOT used by Vercel)
drizzle.config.ts
```

---

## Knobs (env vars)

### Safety (both modes)

| Var | Default | Effect |
| --- | --- | --- |
| `DRY_RUN` | `true` | Simulate orders, don't post to CLOB. |
| `KILL_SWITCH` | `false` | Hard stop — no orders even in dry-run. |
| `MAX_DAILY_SPEND_USD` | `200` | Daily cumulative cap on BUY notional. |
| `MAX_POSITION_USD` | `50` | Per-trade ceiling. |
| `COPY_BANKROLL_USD` | `1000` | Bankroll the AI sizes against. |

### Latency arb only

| Var | Default | Effect |
| --- | --- | --- |
| `ARB_EDGE_THRESHOLD_BPS` | `800` | Don't trade unless ≥ 8pp edge. |
| `ARB_KELLY_CAP` | `0.25` | ¼-Kelly. Higher invites ruin. |
| `ARB_MAX_STAKE_FRACTION` | `0.05` | Hard ceiling: 5% of bankroll per trade. |
| `ARB_MAX_SPREAD_BPS` | `200` | Skip wide books — fills will be bad. |
| `ARB_MIN_TTL_SEC` | `60` | Don't trade in the last minute. |
| `ARB_VOL_WINDOW_MS` | `60000` | Realized-vol lookback. Match backtest. |
| `ARB_TICK_MS` | `1000` | How often to scan markets. |
| `ARB_EXIT_SWEEP_MS` | `3000` | How often to check open positions. |

---

## What the user actually does

| Frequency | Action |
| --- | --- |
| Once | `pnpm install && pnpm db:push && vercel deploy && fly deploy` |
| Once | Run backtest, eyeball net PnL > 0 across BTC/ETH and 5min/15min/1h |
| Once per wallet | Paste address into `/`, click "Start copying" if verdict is COPY |
| Continuously | Watch `/copies` and `/arb` for skip reasons (proves safety logic is firing) |
| When confident | Flip `DRY_RUN=false` in both Vercel and Fly |
| If anything goes sideways | Flip `KILL_SWITCH=true` — instant stop, no redeploy |

The point: **you decide when to flip live, the system never decides for you.** Everything below that line is automatic.

---

## Why this implements both guides

| Guide claim | Implementation |
| --- | --- |
| **Guide 1**: "wallet selection decides who wins" | Claude evaluator + computed signals (smoothness, liquidity, cadence) — `AVOID` disables the start button. |
| **Guide 1**: "copying late = bad trade" | 10min latency rejection in [executor.ts:55](lib/watcher/executor.ts:55). |
| **Guide 1**: "1:1 sizing wipes you out" | Conviction-scaled sizing in [sizing.ts:31](lib/risk/sizing.ts:31), capped by env. |
| **Guide 1**: "no stop loss = no setup" | `stopLossPct` stored per wallet; SELL mode mirrors source exits. |
| **Guide 2**: "edge is the 2.7s lag" | Backtest parameterizes lag explicitly via `DEFAULT_LAG_MS`. |
| **Guide 2**: "Kelly, not emotion" | [lib/arb/kelly.ts](lib/arb/kelly.ts) — fractional Kelly only. |
| **Guide 2**: "backtest first or you blow up" | [lib/backtest/replay.ts](lib/backtest/replay.ts) + `pnpm backtest`, persisted to DB, visible on `/arb`. |
| **Guide 2**: "sub-100ms execution" | `arb-worker` on Fly `iad`, IOC orders, 1s tick loop. |
| **Guide 2**: "hard kill switch" | 4-layer kill: `DRY_RUN`, `KILL_SWITCH`, daily cap, per-row `enabled`. |

---

## What this is not

- **Not an audited financial product.** Read every file before flipping `DRY_RUN=false`.
- **Not a get-rich-quick claim.** Both guides describe edges that real operators run; both edges are narrowing. The repo gives you the disciplined version of executing them.
- **Not perpetual stop-loss tracking** for the copy mode (we set the parameter but don't run an `avgPrice` watcher loop). Add `lib/watcher/stoploss.ts` if you need it.
- **Not a Telegram alert system.** One route file away if you want it.
