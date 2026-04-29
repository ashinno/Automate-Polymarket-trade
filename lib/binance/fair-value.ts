/**
 * Translate "where is BTC right now on Binance" into "what's the implied
 * probability that the Polymarket Yes contract resolves true".
 *
 * For a contract like "Will BTC be above $X at time T", we model the spot
 * price as a geometric Brownian motion using realized vol from the WS feed:
 *
 *     P(S_T > strike) = N( (ln(S_now/strike) + (r - σ²/2)·τ) / (σ·√τ) )
 *
 * For "up vs. down at expiry" markets where the strike == price-at-open, the
 * answer simplifies to roughly N( (drift·τ) / (σ·√τ) ) — but we still need a
 * reference strike, which is "the asset price when the market opened".
 */

const SECS_PER_YEAR = 365 * 24 * 60 * 60;

function erf(x: number): number {
  // Abramowitz & Stegun 7.1.26 — max error ~1.5e-7.
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-a * a);
  return sign * y;
}

function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

export interface FairValueInputs {
  /** Current Binance mid price for the underlying. */
  spot: number;
  /** Strike price (for "BTC > 60k at 4pm"). For up/down markets, pass `referenceOpenPrice`. */
  strike: number;
  /** Direction: 'up' = YES if spot > strike, 'down' = YES if spot < strike. */
  direction: 'up' | 'down';
  /** Seconds remaining until resolution. */
  secondsToExpiry: number;
  /** Annualized realized vol from the WS feed (e.g. 0.6 = 60%). */
  annualizedVol: number;
  /** Optional drift; default 0 — short-duration markets, drift is noise. */
  drift?: number;
}

export interface FairValueResult {
  /** Implied probability of YES (in [0, 1]). */
  yesProb: number;
  /** Number of standard deviations above/below strike. Useful for diagnostics. */
  sigmas: number;
  /** Effective sigma over the time horizon. */
  sigmaT: number;
}

export function computeFairValue(inp: FairValueInputs): FairValueResult {
  const { spot, strike, direction, secondsToExpiry, annualizedVol } = inp;
  const drift = inp.drift ?? 0;

  if (secondsToExpiry <= 0 || annualizedVol <= 0 || spot <= 0 || strike <= 0) {
    // Degenerate: market is at expiry or no vol — bid 1/0 outcome directly.
    if (direction === 'up') return { yesProb: spot > strike ? 1 : 0, sigmas: Infinity, sigmaT: 0 };
    return { yesProb: spot < strike ? 1 : 0, sigmas: Infinity, sigmaT: 0 };
  }

  const tau = secondsToExpiry / SECS_PER_YEAR;
  const sigmaT = annualizedVol * Math.sqrt(tau);
  const d =
    (Math.log(spot / strike) + (drift - 0.5 * annualizedVol ** 2) * tau) / sigmaT;

  // P(S_T > strike) = N(d). For 'down', YES = 1 - N(d).
  const probUp = normalCdf(d);
  const yesProb = direction === 'up' ? probUp : 1 - probUp;

  return { yesProb, sigmas: d, sigmaT };
}

/**
 * Convenience wrapper used by the edge detector — pass the latest tick + a
 * pre-computed annualized vol estimate, get a YES probability back.
 */
export function fairYes(
  spot: number,
  strike: number,
  direction: 'up' | 'down',
  secondsToExpiry: number,
  annualizedVol: number,
): number {
  return computeFairValue({ spot, strike, direction, secondsToExpiry, annualizedVol }).yesProb;
}
