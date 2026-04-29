import { generateObject } from 'ai';
import { z } from 'zod';
import type { WalletStats } from '../polymarket/types';

export const VerdictSchema = z.object({
  verdict: z.enum(['COPY', 'WATCHLIST', 'AVOID']),
  confidence: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  reasons: z.array(z.string()).min(3).max(5),
  redFlags: z.array(z.string()),
  ares: z.object({
    buyMode: z.enum(['Fixed', 'Percentage', 'Portfolio %', 'Range']),
    sellMode: z.enum(['Same %', 'Custom %', 'Manual', 'Market']),
    execution: z.enum(['Priority', 'Standard']),
    slippagePct: z.union([z.literal(2), z.literal(5), z.literal(10)]),
    sizeQualitative: z.enum(['small', 'medium', 'large']),
    sizeUsd: z.number().positive(),
    stopLossPct: z.number().min(0).max(100).optional(),
  }),
  summary: z.string(),
});

export type WalletVerdict = z.infer<typeof VerdictSchema>;

const SYSTEM = `You are evaluating a Polymarket wallet for copy trading.

Wallet types to AVOID in your verdict:
- hyper-fast crypto bots (15-min markets, 1000+ trades/month, sub-minute holds)
- insider-style wallets (1-2 huge bets, less than 1 month of history)
- low-liquidity snipers (thin markets where copy size moves the price)

Wallet types to PREFER:
- niche specialists focused on 1-3 categories: esports, sports, politics, tech, culture, finance
- 1-10 trades per day (human pace, not bot)
- smooth equity curve over 2+ months
- liquid markets only
- medium size traders (balance roughly $10K-$100K — large enough for serious edge,
  small enough that copy volume doesn't move price)

Be honest. If a wallet has red flags, mark AVOID even if PnL looks impressive.

For Ares settings:
- Buy Mode: Fixed when sizes are predictable, Percentage for high-frequency, Portfolio % for diversified, Range for variable.
- Sell Mode: Same % to mirror exits, Custom % to take profit earlier, Market for fast exits, Manual when you'll override.
- Execution: Priority for time-sensitive trades, Standard otherwise.
- Slippage: 2 for liquid, 5 default, 10 only for thin markets.
- Position size from a $1000 copy bankroll: small ≤$25, medium $25-$75, large $75-$150.`;

function formatStats(stats: WalletStats): string {
  return [
    `- Address: ${stats.address}`,
    `- PnL (USD): ${stats.pnl.toFixed(0)}`,
    `- Win rate: ${(stats.winRate * 100).toFixed(1)}%`,
    `- Total trades: ${stats.totalTrades}`,
    `- Account age (days): ${stats.accountAgeDays}`,
    `- Average trade size (USD): ${stats.avgTradeUsd.toFixed(2)}`,
    `- Active positions: ${stats.activePositions}`,
    `- Top categories: ${stats.topCategories.join(', ') || 'unknown'}`,
    `- Trades per day: ${stats.tradesPerDay.toFixed(2)}`,
    `- Trades per month: ${stats.tradesPerMonth.toFixed(0)}`,
    `- Equity-curve smoothness (0-1): ${stats.smoothness.toFixed(2)}`,
    `- Avg market liquidity score (0-1): ${stats.liquidityScore.toFixed(2)}`,
    `- Top 5 wins: ${stats.topWins.map((w) => `${w.market} (+$${w.pnl.toFixed(0)})`).join(' | ') || 'none'}`,
  ].join('\n');
}

export async function evaluateWallet(stats: WalletStats, copyBankrollUsd = 1000): Promise<WalletVerdict> {
  const prompt = `${formatStats(stats)}

Copy bankroll available: $${copyBankrollUsd}.

Return:
1. Verdict (COPY/WATCHLIST/AVOID)
2. Confidence (LOW/MEDIUM/HIGH)
3. 3-5 reasons grounded in the data above
4. Red flags (empty array if none)
5. Ares settings (buyMode, sellMode, execution, slippagePct, sizeQualitative, sizeUsd, stopLossPct)
6. One-paragraph summary`;

  const { object } = await generateObject({
    model: 'anthropic/claude-sonnet-4-6',
    schema: VerdictSchema,
    system: SYSTEM,
    prompt,
    temperature: 0.2,
  });
  return object;
}
