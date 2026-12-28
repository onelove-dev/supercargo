import type { ExchangeState, Market } from "./market.ts";

export interface Opportunity {
  /** Indexes into `Market.exchanges`. */
  buy: number;
  sell: number;
  /** Base asset to put in, and what is left over at the end. */
  amount: number;
  profit: number;
}

/** What a constant-product pool pays out, after its fee. */
export function swapOut(amount: number, held: { in: number; out: number }, fee: number): number {
  const paid = amount * (1 - fee);
  return (held.out * paid) / (held.in + paid);
}

/** Buy the quote asset in one pool, sell it in the other, and count the base. */
export function roundTrip(amount: number, buy: ExchangeState, sell: ExchangeState): number {
  const bought = swapOut(amount, { in: buy.base, out: buy.quote }, buy.fee);
  return swapOut(bought, { in: sell.quote, out: sell.base }, sell.fee) - amount;
}

/**
 * The most profitable trade between two exchanges, with at most `most` of the
 * base asset. Bigger is not better: each unit moves both prices together, so
 * the profit rises to one peak and falls again.
 */
export function findArbitrage(market: Market, most: number): Opportunity | null {
  let best: Opportunity | null = null;
  for (const [buy, a] of market.exchanges.entries()) {
    for (const [sell, b] of market.exchanges.entries()) {
      if (buy === sell || a.base <= 0 || b.base <= 0) continue;
      let [low, high] = [0, most];
      for (let i = 0; i < 60; i++) {
        const third = (high - low) / 3;
        if (roundTrip(low + third, a, b) < roundTrip(high - third, a, b)) low += third;
        else high -= third;
      }
      const amount = (low + high) / 2;
      const profit = roundTrip(amount, a, b);
      if (profit > (best?.profit ?? 0)) best = { buy, sell, amount, profit };
    }
  }
  return best;
}
