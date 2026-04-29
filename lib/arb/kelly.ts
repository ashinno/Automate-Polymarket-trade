/**
 * Fractional Kelly for binary contracts.
 *
 *   For a YES contract priced at p with our estimated true probability q:
 *     payoff if win  = 1 - p     (we paid p, get back 1)
 *     payoff if lose = -p
 *     edge          = q*(1-p) - (1-q)*p = q - p
 *     Kelly fraction = edge / (1 - p) = (q - p) / (1 - p)
 *
 *   We then multiply by `kellyFractionCap` (¼ Kelly default) and clamp to
 *   [0, maxStakeFractionOfBankroll].
 */

export interface KellyInputs {
  /** Polymarket ask we'd pay (or implied price we'd accept). */
  price: number;
  /** Our model's true probability estimate for that side resolving YES. */
  trueProb: number;
  /** Bankroll to size against. */
  bankrollUsd: number;
  /** Multiplier on full-Kelly. Default 0.25. Anything >0.5 invites ruin. */
  kellyFractionCap?: number;
  /** Hard ceiling per trade as fraction of bankroll. Default 0.05 (5%). */
  maxStakeFraction?: number;
  /** Hard ceiling per trade in absolute dollars (env-driven). */
  maxPositionUsd?: number;
}

export interface KellyResult {
  fullKelly: number;
  stakeFraction: number;
  usd: number;
  edge: number;
  ev: number;
  reason?: string;
}

export function kellySize(inp: KellyInputs): KellyResult {
  const { price, trueProb, bankrollUsd } = inp;
  const cap = inp.kellyFractionCap ?? 0.25;
  const maxFrac = inp.maxStakeFraction ?? 0.05;

  if (price <= 0 || price >= 1) {
    return { fullKelly: 0, stakeFraction: 0, usd: 0, edge: 0, ev: 0, reason: 'invalid-price' };
  }

  const edge = trueProb - price;
  const ev = edge; // per-$ stake EV in expectation (binary, $1 payoff)

  if (edge <= 0) {
    return { fullKelly: 0, stakeFraction: 0, usd: 0, edge, ev, reason: 'no-edge' };
  }

  const fullKelly = edge / (1 - price);
  let stakeFraction = Math.max(0, fullKelly * cap);
  stakeFraction = Math.min(stakeFraction, maxFrac);

  let usd = stakeFraction * bankrollUsd;
  if (inp.maxPositionUsd != null) usd = Math.min(usd, inp.maxPositionUsd);

  return { fullKelly, stakeFraction, usd, edge, ev };
}
