'use client';

import { useState } from 'react';
import type { WalletStats } from '@/lib/polymarket/types';
import type { WalletVerdict } from '@/lib/ai/evaluator';

interface AnalyzeResponse {
  stats: WalletStats;
  verdict: WalletVerdict;
}

const verdictColor = (v: WalletVerdict['verdict']) =>
  v === 'COPY' ? 'text-emerald-400' : v === 'WATCHLIST' ? 'text-amber-400' : 'text-rose-400';

export function WalletAnalyzer() {
  const [address, setAddress] = useState('');
  const [bankroll, setBankroll] = useState(1000);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [adding, setAdding] = useState(false);
  const [addedId, setAddedId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function analyze() {
    setLoading(true);
    setError(null);
    setData(null);
    setAddedId(null);
    try {
      const res = await fetch('/api/wallets/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: address.trim(), copyBankrollUsd: bankroll }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Failed to analyze');
      setData(json);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function startCopying() {
    if (!data) return;
    setAdding(true);
    try {
      const res = await fetch('/api/copies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address,
          baseSizeUsd: data.verdict.ares.sizeUsd,
          maxPositionUsd: data.verdict.ares.sizeUsd * 2,
          slippagePct: data.verdict.ares.slippagePct,
          stopLossPct: data.verdict.ares.stopLossPct,
          sellMode: data.verdict.ares.sellMode,
          verdict: data.verdict.verdict,
          confidence: data.verdict.confidence,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Failed to start copying');
      setAddedId(json.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
        <h2 className="text-lg font-semibold">Evaluate a wallet</h2>
        <p className="text-sm text-zinc-400">
          Paste a Polymarket wallet (the address that signs trades). Claude reviews PnL, win rate,
          frequency, categories, and liquidity, then returns a verdict + Ares-style settings.
        </p>
        <div className="flex gap-2">
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="0x161eb16874e34f545991e774b4e1ac5b65f86ef0"
            className="flex-1 bg-zinc-950 border border-zinc-800 rounded px-3 py-2 font-mono text-sm focus:outline-none focus:border-cyan-500"
          />
          <input
            type="number"
            value={bankroll}
            onChange={(e) => setBankroll(Number(e.target.value))}
            className="w-32 bg-zinc-950 border border-zinc-800 rounded px-3 py-2 text-sm"
          />
          <button
            onClick={analyze}
            disabled={loading || !address}
            className="bg-cyan-500 hover:bg-cyan-400 disabled:bg-zinc-700 text-black font-medium rounded px-4"
          >
            {loading ? 'Analyzing…' : 'Analyze'}
          </button>
        </div>
        {error && <p className="text-rose-400 text-sm">{error}</p>}
      </section>

      {data && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-5">
          <div className="flex items-baseline justify-between">
            <div>
              <span className={`text-2xl font-bold ${verdictColor(data.verdict.verdict)}`}>
                {data.verdict.verdict}
              </span>
              <span className="ml-3 text-sm text-zinc-400">confidence: {data.verdict.confidence}</span>
            </div>
            <button
              onClick={startCopying}
              disabled={adding || data.verdict.verdict === 'AVOID' || addedId !== null}
              className="bg-emerald-500 hover:bg-emerald-400 disabled:bg-zinc-700 text-black font-medium rounded px-4 py-2 text-sm"
            >
              {addedId ? '✓ Copying' : adding ? 'Adding…' : data.verdict.verdict === 'AVOID' ? 'Blocked (AVOID)' : 'Start copying'}
            </button>
          </div>

          <p className="text-zinc-300">{data.verdict.summary}</p>

          <div className="grid grid-cols-2 gap-4 text-sm">
            <Stat label="PnL (lifetime)" value={`$${data.stats.pnl.toFixed(0)}`} />
            <Stat label="Win rate" value={`${(data.stats.winRate * 100).toFixed(1)}%`} />
            <Stat label="Trades" value={String(data.stats.totalTrades)} />
            <Stat label="Trades / day" value={data.stats.tradesPerDay.toFixed(1)} />
            <Stat label="Avg trade" value={`$${data.stats.avgTradeUsd.toFixed(0)}`} />
            <Stat label="Categories" value={data.stats.topCategories.join(', ') || '—'} />
            <Stat label="Account age" value={`${data.stats.accountAgeDays}d`} />
            <Stat label="Smoothness" value={data.stats.smoothness.toFixed(2)} />
          </div>

          <div>
            <h3 className="text-sm font-medium text-zinc-200 mb-2">Why</h3>
            <ul className="space-y-1 text-sm text-zinc-300 list-disc pl-5">
              {data.verdict.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          </div>

          {data.verdict.redFlags.length > 0 && (
            <div>
              <h3 className="text-sm font-medium text-rose-300 mb-2">Red flags</h3>
              <ul className="space-y-1 text-sm text-rose-300 list-disc pl-5">
                {data.verdict.redFlags.map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            </div>
          )}

          <div>
            <h3 className="text-sm font-medium text-zinc-200 mb-2">Recommended Ares-style settings</h3>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <Stat label="Buy mode" value={data.verdict.ares.buyMode} />
              <Stat label="Sell mode" value={data.verdict.ares.sellMode} />
              <Stat label="Execution" value={data.verdict.ares.execution} />
              <Stat label="Slippage" value={`${data.verdict.ares.slippagePct}%`} />
              <Stat label="Size" value={`${data.verdict.ares.sizeQualitative} ($${data.verdict.ares.sizeUsd})`} />
              <Stat label="Stop loss" value={data.verdict.ares.stopLossPct ? `${data.verdict.ares.stopLossPct}%` : '—'} />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded px-3 py-2">
      <div className="text-zinc-500 text-xs uppercase tracking-wider">{label}</div>
      <div className="text-zinc-100">{value}</div>
    </div>
  );
}
