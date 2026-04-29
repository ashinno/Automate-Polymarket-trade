import WebSocket from 'ws';
import { EventEmitter } from 'node:events';

export interface PriceTick {
  symbol: string; // 'BTCUSDT' | 'ETHUSDT'
  price: number;
  ts: number; // ms
}

interface RingBufferEntry {
  ts: number;
  price: number;
}

/**
 * In-memory ring buffer per symbol. Constant-time append, log(n) lookup-by-time.
 * 60s of aggTrades at ~10 events/sec is ~600 entries — keep last 1800 for
 * realized-vol windows up to 3 minutes.
 */
class RingBuffer {
  private readonly capacity = 1800;
  private buf: RingBufferEntry[] = [];

  push(entry: RingBufferEntry): void {
    this.buf.push(entry);
    if (this.buf.length > this.capacity) this.buf.shift();
  }

  latest(): RingBufferEntry | undefined {
    return this.buf[this.buf.length - 1];
  }

  /** Most recent price strictly older than `cutoffMs` ago. Used for vol windows. */
  priceAt(cutoffMs: number): number | undefined {
    const target = Date.now() - cutoffMs;
    for (let i = this.buf.length - 1; i >= 0; i--) {
      if (this.buf[i].ts <= target) return this.buf[i].price;
    }
    return this.buf[0]?.price;
  }

  /** Realized log-return stdev over the last `windowMs`, annualized via sqrt(year). */
  realizedVol(windowMs: number): number {
    const cutoff = Date.now() - windowMs;
    const slice = this.buf.filter((e) => e.ts >= cutoff);
    if (slice.length < 2) return 0;
    const returns: number[] = [];
    for (let i = 1; i < slice.length; i++) {
      returns.push(Math.log(slice[i].price / slice[i - 1].price));
    }
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length;
    const stdevPerSample = Math.sqrt(variance);
    const samplesPerYear = (365 * 24 * 60 * 60 * 1000) / (windowMs / slice.length);
    return stdevPerSample * Math.sqrt(samplesPerYear);
  }

  size(): number {
    return this.buf.length;
  }
}

export class BinanceFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private readonly buffers = new Map<string, RingBuffer>();
  private readonly symbols: string[];
  private reconnectMs = 1000;
  private closing = false;

  constructor(symbols: string[] = ['btcusdt', 'ethusdt']) {
    super();
    this.symbols = symbols.map((s) => s.toLowerCase());
    for (const s of this.symbols) this.buffers.set(s.toUpperCase(), new RingBuffer());
  }

  start(): void {
    const streams = this.symbols.map((s) => `${s}@aggTrade`).join('/');
    const url = `wss://stream.binance.com:9443/stream?streams=${streams}`;
    this.ws = new WebSocket(url);

    this.ws.on('open', () => {
      this.reconnectMs = 1000;
      this.emit('open');
    });

    this.ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          stream: string;
          data: { s: string; p: string; T: number };
        };
        const symbol = msg.data.s;
        const price = parseFloat(msg.data.p);
        const ts = msg.data.T;
        this.buffers.get(symbol)?.push({ ts, price });
        this.emit('tick', { symbol, price, ts } satisfies PriceTick);
      } catch (err) {
        this.emit('error', err);
      }
    });

    this.ws.on('close', () => {
      if (this.closing) return;
      // Exponential backoff up to 30s.
      const delay = Math.min(this.reconnectMs, 30_000);
      this.reconnectMs = Math.min(this.reconnectMs * 2, 30_000);
      setTimeout(() => this.start(), delay);
    });

    this.ws.on('error', (err) => this.emit('error', err));
  }

  stop(): void {
    this.closing = true;
    this.ws?.close();
  }

  latest(symbol: string): PriceTick | null {
    const buf = this.buffers.get(symbol.toUpperCase());
    const e = buf?.latest();
    if (!buf || !e) return null;
    return { symbol: symbol.toUpperCase(), price: e.price, ts: e.ts };
  }

  realizedVol(symbol: string, windowMs: number): number {
    return this.buffers.get(symbol.toUpperCase())?.realizedVol(windowMs) ?? 0;
  }

  priceAgo(symbol: string, msAgo: number): number | undefined {
    return this.buffers.get(symbol.toUpperCase())?.priceAt(msAgo);
  }
}
