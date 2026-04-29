import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Polymarket Copy Trader',
  description: 'Wallet-evaluated, risk-controlled copy trading for Polymarket.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">
        <div className="mx-auto max-w-5xl p-6">
          <header className="mb-8 flex items-baseline justify-between">
            <h1 className="text-2xl font-semibold tracking-tight">
              Polymarket <span className="text-cyan-400">copy trader</span>
            </h1>
            <nav className="text-sm text-zinc-400 space-x-4">
              <a href="/" className="hover:text-zinc-200">Analyze</a>
              <a href="/copies" className="hover:text-zinc-200">Copies</a>
              <a href="/arb" className="hover:text-zinc-200">Arb</a>
              <a href="https://polymarket.com" target="_blank" rel="noreferrer" className="hover:text-zinc-200">Polymarket ↗</a>
            </nav>
          </header>
          {children}
        </div>
      </body>
    </html>
  );
}
