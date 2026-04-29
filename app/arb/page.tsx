import { db, schema } from '@/lib/db/client';
import { desc, eq } from 'drizzle-orm';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

async function load() {
  try {
    const [markets, signals, positions, backtests] = await Promise.all([
      db.select().from(schema.arbMarkets).where(eq(schema.arbMarkets.enabled, true)).limit(20),
      db.select().from(schema.arbSignals).orderBy(desc(schema.arbSignals.detectedAt)).limit(50),
      db.select().from(schema.arbPositions).orderBy(desc(schema.arbPositions.createdAt)).limit(20),
      db.select().from(schema.backtestRuns).orderBy(desc(schema.backtestRuns.createdAt)).limit(5),
    ]);
    return { markets, signals, positions, backtests };
  } catch (err) {
    return { markets: [], signals: [], positions: [], backtests: [], error: (err as Error).message };
  }
}

export default async function ArbPage() {
  const { markets, signals, positions, backtests, error } = await load();
  const openPositions = positions.filter((p) => p.status === 'open');
  const closed = positions.filter((p) => p.status !== 'open');
  const realized = closed.reduce((a, p) => a + (p.realizedPnl ?? 0), 0);

  return (
    <main className="space-y-8">
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          DB unreachable: {error}
        </div>
      )}

      <section className="grid grid-cols-4 gap-3 text-sm">
        <Stat label="Active markets" value={String(markets.length)} />
        <Stat label="Open positions" value={String(openPositions.length)} />
        <Stat label="Realized PnL" value={`$${realized.toFixed(2)}`} tone={realized >= 0 ? 'good' : 'bad'} />
        <Stat label="Recent signals" value={String(signals.length)} />
      </section>

      <section>
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-lg font-semibold">Active markets</h2>
          <Link href="/" className="text-xs text-cyan-400">← back to wallet copy</Link>
        </div>
        {markets.length === 0 ? (
          <p className="text-zinc-400 text-sm">
            No active markets yet. Wait for the housekeep cron (5min) or hit{' '}
            <code className="text-zinc-300">/api/cron/arb-housekeep</code> manually with{' '}
            <code className="text-zinc-300">Bearer $CRON_SECRET</code>.
          </p>
        ) : (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">Market</th>
                  <th className="text-left px-3 py-2">Asset</th>
                  <th className="text-left px-3 py-2">Dir</th>
                  <th className="text-right px-3 py-2">Strike</th>
                  <th className="text-right px-3 py-2">Expires</th>
                </tr>
              </thead>
              <tbody>
                {markets.map((m) => (
                  <tr key={m.id} className="border-t border-zinc-800">
                    <td className="px-3 py-2 truncate max-w-md">{m.title}</td>
                    <td className="px-3 py-2">{m.underlying}</td>
                    <td className={`px-3 py-2 ${m.direction === 'up' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.direction}
                    </td>
                    <td className="px-3 py-2 text-right">{m.referencePrice ? `$${m.referencePrice.toLocaleString()}` : '—'}</td>
                    <td className="px-3 py-2 text-right text-zinc-400 text-xs">{new Date(m.expiresAt).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Recent signals</h2>
        {signals.length === 0 ? (
          <p className="text-zinc-400 text-sm">Worker hasn't detected any edges yet.</p>
        ) : (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">When</th>
                  <th className="text-left px-3 py-2">Side</th>
                  <th className="text-right px-3 py-2">Edge</th>
                  <th className="text-right px-3 py-2">Fair</th>
                  <th className="text-right px-3 py-2">Mid</th>
                  <th className="text-right px-3 py-2">$ size</th>
                  <th className="text-left px-3 py-2">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {signals.map((s) => (
                  <tr key={s.id} className="border-t border-zinc-800">
                    <td className="px-3 py-2 text-zinc-400 text-xs">{new Date(s.detectedAt).toLocaleTimeString()}</td>
                    <td className={`px-3 py-2 ${s.side === 'YES_BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{s.side}</td>
                    <td className="px-3 py-2 text-right">{s.edgeBps} bps</td>
                    <td className="px-3 py-2 text-right">{s.binanceImpliedProb.toFixed(3)}</td>
                    <td className="px-3 py-2 text-right">{s.polymarketYesMid.toFixed(3)}</td>
                    <td className="px-3 py-2 text-right">${s.suggestedUsd.toFixed(2)}</td>
                    <td className="px-3 py-2 text-xs">
                      {s.executed ? <span className="text-emerald-400">filled</span> :
                        <span className="text-zinc-500">{s.skippedReason ?? '—'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Backtests</h2>
        {backtests.length === 0 ? (
          <p className="text-zinc-400 text-sm">
            None yet. Run <code className="text-zinc-300">pnpm backtest --underlying BTC --duration 900 --days 7</code>{' '}
            before flipping <code className="text-zinc-300">DRY_RUN=false</code>.
          </p>
        ) : (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">Scenario</th>
                  <th className="text-right px-3 py-2">Trades</th>
                  <th className="text-right px-3 py-2">Hit %</th>
                  <th className="text-right px-3 py-2">Net PnL</th>
                  <th className="text-right px-3 py-2">Max DD</th>
                  <th className="text-right px-3 py-2">Sharpe</th>
                </tr>
              </thead>
              <tbody>
                {backtests.map((b) => (
                  <tr key={b.id} className="border-t border-zinc-800">
                    <td className="px-3 py-2 font-mono text-xs">{b.scenario}</td>
                    <td className="px-3 py-2 text-right">{b.trades}</td>
                    <td className="px-3 py-2 text-right">{b.trades ? ((b.wins / b.trades) * 100).toFixed(1) : '—'}%</td>
                    <td className={`px-3 py-2 text-right ${b.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>${b.netPnl.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right text-rose-300">${b.maxDrawdown.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right">{b.sharpe?.toFixed(2) ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  const cls = tone === 'good' ? 'text-emerald-400' : tone === 'bad' ? 'text-rose-400' : 'text-zinc-100';
  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded px-3 py-2">
      <div className="text-zinc-500 text-xs uppercase tracking-wider">{label}</div>
      <div className={`text-lg ${cls}`}>{value}</div>
    </div>
  );
}
