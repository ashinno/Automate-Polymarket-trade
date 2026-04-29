import { WalletAnalyzer } from '@/components/WalletAnalyzer';
import Link from 'next/link';

function getHealth() {
  return {
    dryRun: (process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false',
    killSwitch: (process.env.KILL_SWITCH ?? 'false').toLowerCase() === 'true',
    bankroll: parseFloat(process.env.COPY_BANKROLL_USD ?? '1000'),
    maxDaily: parseFloat(process.env.MAX_DAILY_SPEND_USD ?? '200'),
  };
}

export default function Page() {
  const health = getHealth();
  return (
    <main className="space-y-6">
      <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-xs text-zinc-400 flex items-center gap-4">
          <span>
            mode:{' '}
            <span className={health.dryRun ? 'text-amber-400' : 'text-emerald-400'}>
              {health.dryRun ? 'DRY-RUN' : 'LIVE'}
            </span>
          </span>
          <span>kill switch: <span className={health.killSwitch ? 'text-rose-400' : 'text-emerald-400'}>{health.killSwitch ? 'ON' : 'off'}</span></span>
          <span>bankroll: ${health.bankroll}</span>
          <span>daily cap: ${health.maxDaily}</span>
          <span className="ml-auto"><Link href="/copies" className="hover:text-zinc-200">→ active copies</Link></span>
      </div>
      <WalletAnalyzer />
    </main>
  );
}
