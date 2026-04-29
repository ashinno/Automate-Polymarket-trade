import { db, schema } from '@/lib/db/client';
import { desc } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

async function loadData() {
  try {
    const [wallets, recent] = await Promise.all([
      db.select().from(schema.watchedWallets).orderBy(desc(schema.watchedWallets.createdAt)),
      db.select().from(schema.executions).orderBy(desc(schema.executions.createdAt)).limit(50),
    ]);
    return { wallets, recent };
  } catch (err) {
    return { wallets: [], recent: [], error: (err as Error).message };
  }
}

export default async function CopiesPage() {
  const { wallets, recent, error } = await loadData();

  return (
    <main className="space-y-8">
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          Database not reachable: {error}. Run <code>vercel env pull</code> and <code>pnpm db:push</code>.
        </div>
      )}

      <section>
        <h2 className="text-lg font-semibold mb-3">Wallets being copied</h2>
        {wallets.length === 0 ? (
          <p className="text-zinc-400 text-sm">None yet. <a className="text-cyan-400" href="/">Analyze a wallet →</a></p>
        ) : (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">Wallet</th>
                  <th className="text-left px-3 py-2">Verdict</th>
                  <th className="text-right px-3 py-2">Base $</th>
                  <th className="text-right px-3 py-2">Max $</th>
                  <th className="text-right px-3 py-2">Slip</th>
                  <th className="text-left px-3 py-2">Sell</th>
                  <th className="text-left px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {wallets.map((w) => (
                  <tr key={w.id} className="border-t border-zinc-800">
                    <td className="px-3 py-2 font-mono text-xs">
                      {w.label && <span className="text-zinc-300">{w.label} · </span>}
                      <span className="text-zinc-500">{w.address.slice(0, 10)}…{w.address.slice(-6)}</span>
                    </td>
                    <td className="px-3 py-2">
                      <span className={
                        w.verdict === 'COPY' ? 'text-emerald-400' :
                        w.verdict === 'WATCHLIST' ? 'text-amber-400' :
                        w.verdict === 'AVOID' ? 'text-rose-400' : 'text-zinc-400'
                      }>{w.verdict ?? '—'}</span>
                      {w.confidence && <span className="text-zinc-500 text-xs ml-2">{w.confidence}</span>}
                    </td>
                    <td className="px-3 py-2 text-right">${w.baseSizeUsd}</td>
                    <td className="px-3 py-2 text-right">${w.maxPositionUsd}</td>
                    <td className="px-3 py-2 text-right">{w.slippagePct}%</td>
                    <td className="px-3 py-2">{w.sellMode}</td>
                    <td className="px-3 py-2">
                      {w.enabled ? (
                        <span className="text-emerald-400">active</span>
                      ) : (
                        <span className="text-zinc-500">paused</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-3">Recent mirror executions</h2>
        {recent.length === 0 ? (
          <p className="text-zinc-400 text-sm">No executions yet — cron polls every minute.</p>
        ) : (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2">When</th>
                  <th className="text-left px-3 py-2">Side</th>
                  <th className="text-left px-3 py-2">Market</th>
                  <th className="text-right px-3 py-2">Src $</th>
                  <th className="text-right px-3 py-2">Our $</th>
                  <th className="text-right px-3 py-2">Price</th>
                  <th className="text-left px-3 py-2">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((e) => (
                  <tr key={e.id} className="border-t border-zinc-800">
                    <td className="px-3 py-2 text-zinc-400 text-xs">{new Date(e.createdAt).toLocaleString()}</td>
                    <td className={`px-3 py-2 ${e.sourceSide === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{e.sourceSide}</td>
                    <td className="px-3 py-2 truncate max-w-xs">{e.marketTitle ?? e.sourceTokenId.slice(0, 10)}</td>
                    <td className="px-3 py-2 text-right">${e.sourceUsd.toFixed(0)}</td>
                    <td className="px-3 py-2 text-right">${e.ourUsd.toFixed(2)}</td>
                    <td className="px-3 py-2 text-right">{e.ourLimitPrice.toFixed(3)}</td>
                    <td className="px-3 py-2 text-xs">
                      {e.skippedReason ? <span className="text-zinc-500">skipped: {e.skippedReason}</span>
                        : e.success ? <span className="text-emerald-400">{e.dryRun ? 'dry-run ✓' : 'filled ✓'}</span>
                        : <span className="text-rose-400">err: {e.errorMessage?.slice(0, 40)}</span>}
                    </td>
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
