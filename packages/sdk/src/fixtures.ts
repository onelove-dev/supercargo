import type { Market, Reserve } from "./market.ts";

/** A pool like the ones on testnet, for tests. */
export function reserve(over: Partial<Reserve> = {}): Reserve {
  return {
    supplied: 1_000_000,
    borrowed: 500_000,
    target: 0.5,
    maxUtil: 0.95,
    curve: [0.01, 0.04, 0.2, 1],
    modifier: 1,
    take: 0.1,
    collateralFactor: 0.9,
    liabilityFactor: 0.95,
    ...over,
  };
}

export function market(over: Partial<Market> = {}): Market {
  return {
    ledger: 1,
    base: "XLM",
    quote: "USDC",
    basePrice: 0.4,
    quotePrice: 1,
    rate: 2.5,
    exchanges: [],
    venues: [
      { address: "A", name: "A", status: 0, base: reserve(), quote: reserve({ modifier: 3 }) },
      { address: "B", name: "B", status: 0, base: reserve({ modifier: 2 }), quote: reserve() },
    ],
    ...over,
  };
}
