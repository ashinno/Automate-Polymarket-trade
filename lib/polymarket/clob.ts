import { ClobClient, OrderType, Side as ClobSide } from '@polymarket/clob-client';
import { Wallet } from 'ethers';
import type { ExecutionResult, OrderArgs } from './types';

export type OrderTimeInForce = 'GTC' | 'IOC' | 'FOK';

// Polygon mainnet chain ID. Polymarket runs on Polygon.
const POLYGON = 137;

let clobClient: ClobClient | null = null;

function dryRun(): boolean {
  return (process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false';
}

function killed(): boolean {
  return (process.env.KILL_SWITCH ?? 'false').toLowerCase() === 'true';
}

async function getClobClient(): Promise<ClobClient> {
  if (clobClient) return clobClient;

  const host = process.env.CLOB_HOST ?? 'https://clob.polymarket.com';
  const pk = process.env.POLY_PRIVATE_KEY;
  const funder = process.env.POLY_FUNDER_ADDRESS;
  const apiKey = process.env.POLY_API_KEY;
  const apiSecret = process.env.POLY_API_SECRET;
  const apiPassphrase = process.env.POLY_API_PASSPHRASE;

  if (!pk || !funder || !apiKey || !apiSecret || !apiPassphrase) {
    throw new Error(
      'Polymarket credentials missing. Run the credential bootstrap (see README) and set POLY_* env vars.',
    );
  }

  const signer = new Wallet(pk);
  // Funder is passed as the 5th positional arg (signatureType=2 = proxy/EOA).
  // This avoids the prior-round "setFunder" cast.
  clobClient = new ClobClient(
    host,
    POLYGON,
    signer,
    { key: apiKey, secret: apiSecret, passphrase: apiPassphrase },
    2,
    funder,
  );
  return clobClient;
}

export async function placeOrder(
  args: OrderArgs,
  tif: OrderTimeInForce = 'GTC',
): Promise<ExecutionResult> {
  if (killed()) {
    return { ok: false, error: 'KILL_SWITCH active', dryRun: dryRun() };
  }
  if (dryRun()) {
    return {
      ok: true,
      dryRun: true,
      filled: args.size,
      avgPrice: args.price,
      orderId: `dry-${Date.now()}`,
    };
  }

  try {
    const client = await getClobClient();
    const signed = await client.createOrder({
      tokenID: args.tokenId,
      side: args.side === 'BUY' ? ClobSide.BUY : ClobSide.SELL,
      price: args.price,
      size: args.size,
      feeRateBps: args.feeRateBps ?? 0,
    });
    const orderType =
      tif === 'IOC' ? OrderType.FOK : tif === 'FOK' ? OrderType.FOK : OrderType.GTC;
    const resp = await client.postOrder(signed, orderType);
    return {
      ok: Boolean(resp?.success),
      orderId: resp?.orderID,
      filled: Number(resp?.makingAmount ?? 0),
      avgPrice: args.price,
      error: resp?.errorMsg,
      dryRun: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message, dryRun: false };
  }
}

export async function getMarketBookDepth(tokenId: string): Promise<{ bestBid: number; bestAsk: number }> {
  const host = process.env.CLOB_HOST ?? 'https://clob.polymarket.com';
  const res = await fetch(`${host}/book?token_id=${tokenId}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Book fetch failed: ${res.status}`);
  }
  const book = (await res.json()) as { bids: Array<{ price: string }>; asks: Array<{ price: string }> };
  return {
    bestBid: parseFloat(book.bids[0]?.price ?? '0'),
    bestAsk: parseFloat(book.asks[0]?.price ?? '1'),
  };
}
