/**
 * Run the latency-arbitrage backtest harness.
 *
 *   pnpm backtest --underlying BTC --duration 900 --days 7
 *
 * Persists the report to `backtest_runs` (if Postgres is configured) and prints
 * a summary table.
 */
import 'dotenv/config';
import { runBacktest } from '../lib/backtest/replay';
import { db, schema } from '../lib/db/client';

function arg(name: string, dflt: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] ?? dflt : dflt;
}

async function main() {
  const underlying = arg('underlying', 'BTC') as 'BTC' | 'ETH';
  const duration = parseInt(arg('duration', '900'), 10) as 300 | 900 | 3600;
  const days = parseInt(arg('days', '3'), 10);
  const threshold = parseInt(arg('threshold', '800'), 10);

  const endMs = Date.now();
  const startMs = endMs - days * 24 * 60 * 60 * 1000;

  console.log(`Running backtest: ${underlying} ${duration}s markets, ${days}d, ${threshold}bps threshold`);

  const report = await runBacktest({
    underlying,
    marketDurationSec: duration,
    startMs,
    endMs,
    edgeBpsThreshold: threshold,
    bankrollUsd: parseFloat(process.env.COPY_BANKROLL_USD ?? '1000'),
    kellyFractionCap: parseFloat(process.env.ARB_KELLY_CAP ?? '0.25'),
    maxStakeFraction: parseFloat(process.env.ARB_MAX_STAKE_FRACTION ?? '0.05'),
    maxPositionUsd: parseFloat(process.env.MAX_POSITION_USD ?? '50'),
    feeBps: 200,
    slippageBps: 30,
    spreadBps: 50,
    volWindowSec: 60,
  });

  console.log(`\nScenario: ${report.scenario}`);
  console.log(`Trades:       ${report.trades.length}`);
  console.log(`Wins/Losses:  ${report.wins} / ${report.losses}  (hit rate ${(report.hitRate * 100).toFixed(1)}%)`);
  console.log(`Avg edge:     ${report.avgEdgeBps.toFixed(0)} bps`);
  console.log(`Gross PnL:    $${report.grossPnl.toFixed(2)}`);
  console.log(`Net PnL:      $${report.netPnl.toFixed(2)}`);
  console.log(`Max drawdown: $${report.maxDrawdown.toFixed(2)}`);
  console.log(`Sharpe (~365): ${report.sharpe.toFixed(2)}`);
  console.log();
  console.log(report.netPnl > 0 ? '✓ POSITIVE NET PNL — strategy is plausible.' : '✗ NEGATIVE NET PNL — do not deploy.');

  try {
    await db.insert(schema.backtestRuns).values({
      scenario: report.scenario,
      edgeBpsThreshold: threshold,
      kellyFraction: report.config.kellyFractionCap,
      feeBps: report.config.feeBps,
      startTs: Math.floor(startMs / 1000),
      endTs: Math.floor(endMs / 1000),
      trades: report.trades.length,
      wins: report.wins,
      grossPnl: report.grossPnl,
      netPnl: report.netPnl,
      maxDrawdown: report.maxDrawdown,
      sharpe: report.sharpe,
      payload: report.trades.slice(0, 200), // sample to keep row size sane
    });
    console.log('Persisted to backtest_runs.');
  } catch (err) {
    console.warn('DB persist skipped:', (err as Error).message);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
