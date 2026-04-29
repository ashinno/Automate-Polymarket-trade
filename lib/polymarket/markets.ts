/**
 * Discover active short-duration crypto markets via gamma-api.
 *
 * Polymarket's "Will BTC be above $X at HH:MM UTC" markets carry slugs like
 *   `btc-above-X-on-DATE` or `btc-up-or-down-15min-…`. We filter by
 *   underlying + remaining time + active status.
 */
export interface DiscoveredMarket {
  conditionId: string;
  slug: string;
  question: string;
  yesTokenId: string;
  noTokenId: string;
  endDate: Date;
  underlying: 'BTC' | 'ETH';
  direction: 'up' | 'down';
  referencePrice: number | null;
}

interface GammaMarket {
  conditionId: string;
  slug: string;
  question: string;
  endDate: string;
  active?: boolean;
  closed?: boolean;
  clobTokenIds?: string;
  outcomes?: string;
}

const GAMMA = 'https://gamma-api.polymarket.com';

function parseStrike(question: string): number | null {
  const m = question.match(/\$?([0-9]+(?:[,.][0-9]+)*[kK]?)/);
  if (!m) return null;
  const raw = m[1].replace(/,/g, '');
  const lastChar = raw.slice(-1).toLowerCase();
  const num = parseFloat(raw);
  if (Number.isNaN(num)) return null;
  return lastChar === 'k' ? num * 1000 : num;
}

function classify(question: string): { underlying: 'BTC' | 'ETH' | null; direction: 'up' | 'down' | null } {
  const q = question.toLowerCase();
  const underlying = /\b(btc|bitcoin)\b/.test(q) ? 'BTC' : /\b(eth|ethereum)\b/.test(q) ? 'ETH' : null;
  const direction =
    /(above|over|>|higher|up)/.test(q) ? 'up'
    : /(below|under|<|lower|down)/.test(q) ? 'down'
    : null;
  return { underlying, direction };
}

export async function discoverShortDurationMarkets(opts: {
  maxMinutesToExpiry?: number;
  limit?: number;
} = {}): Promise<DiscoveredMarket[]> {
  const params = new URLSearchParams({
    active: 'true',
    closed: 'false',
    limit: String(opts.limit ?? 200),
    order: 'endDate',
    ascending: 'true',
  });
  const res = await fetch(`${GAMMA}/markets?${params}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`gamma ${res.status}`);
  const rows = (await res.json()) as GammaMarket[];

  const out: DiscoveredMarket[] = [];
  const cutoffMs = Date.now() + (opts.maxMinutesToExpiry ?? 90) * 60 * 1000;

  for (const m of rows) {
    if (m.closed) continue;
    const end = new Date(m.endDate);
    if (Number.isNaN(end.getTime()) || end.getTime() > cutoffMs || end.getTime() < Date.now()) continue;
    const { underlying, direction } = classify(m.question);
    if (!underlying || !direction) continue;

    let tokens: string[] = [];
    try {
      tokens = JSON.parse(m.clobTokenIds ?? '[]');
    } catch {
      continue;
    }
    if (tokens.length !== 2) continue;

    out.push({
      conditionId: m.conditionId,
      slug: m.slug,
      question: m.question,
      yesTokenId: tokens[0],
      noTokenId: tokens[1],
      endDate: end,
      underlying,
      direction,
      referencePrice: parseStrike(m.question),
    });
  }

  return out;
}
