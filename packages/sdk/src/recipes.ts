import { USDC, XLM } from "./config.ts";
import type { Limits } from "./optimise.ts";

/**
 * A strategy in the words people use. A person can fill it in, and so can an AI
 * they talk to. `limitsOf` turns it into the limits the contract enforces.
 */
export interface Recipe {
  name: string;
  /** What people deposit. */
  asset: "USDC" | "XLM";
  /** Most of the money that may sit in one lending pool. */
  maxPoolPercent: number;
  /** Most debt, as a share of the collateral behind it. 0 forbids borrowing. */
  maxBorrowPercent: number;
  /** Bounds on the share kept as liquidity on exchanges. */
  minLiquidityPercent: number;
  maxLiquidityPercent: number;
  /** Buy on one exchange and sell on another when that ends with a profit. */
  arbitrage: boolean;
  /** The creator's share of members' profit. */
  feePercent: number;
}

export type Style = "lend" | "carry" | "liquidity" | "arbitrage";

const PLAIN = {
  maxPoolPercent: 70,
  maxBorrowPercent: 0,
  minLiquidityPercent: 0,
  maxLiquidityPercent: 0,
  arbitrage: false,
};

/** Starting points. */
export const STYLES: Record<Style, Omit<Recipe, "name" | "asset" | "feePercent">> = {
  lend: PLAIN,
  carry: { ...PLAIN, maxBorrowPercent: 40 },
  liquidity: { ...PLAIN, minLiquidityPercent: 30, maxLiquidityPercent: 60 },
  arbitrage: { ...PLAIN, arbitrage: true },
};

/** How far a trade may be from the reference price. The contract's cap is 8%. */
const MAX_GAP_BPS = 500;

/** Bring every number into the range that makes sense. Safe on any input. */
export function tidy(r: Recipe): Recipe {
  const within = (n: number, low: number, high: number, step = 1) =>
    Math.min(high, Math.max(low, Math.round((Number(n) || 0) / step) * step));
  const maxLiquidityPercent = within(r.maxLiquidityPercent, 0, 80, 10);
  const minLiquidityPercent = Math.min(
    within(r.minLiquidityPercent, 0, 80, 10),
    maxLiquidityPercent,
  );
  return {
    name: r.name.trim().slice(0, 32),
    asset: r.asset === "XLM" ? "XLM" : "USDC",
    maxPoolPercent: within(r.maxPoolPercent, 50, 100, 5),
    // A plan cannot hold a loan and liquidity at once.
    maxBorrowPercent: minLiquidityPercent > 0 ? 0 : within(r.maxBorrowPercent, 0, 40, 5),
    minLiquidityPercent,
    maxLiquidityPercent,
    arbitrage: Boolean(r.arbitrage),
    feePercent: within(r.feePercent, 0, 30),
  };
}

export function limitsOf(r: Omit<Recipe, "name" | "asset" | "feePercent">): Limits {
  const trades = r.arbitrage || r.maxLiquidityPercent > 0;
  return {
    maxWeightBps: r.maxPoolPercent * 100,
    maxLtvBps: r.maxBorrowPercent * 100,
    trading: trades
      ? {
          minLiquidityBps: r.minLiquidityPercent * 100,
          maxLiquidityBps: r.maxLiquidityPercent * 100,
          maxGapBps: MAX_GAP_BPS,
          arbitrage: r.arbitrage,
        }
      : null,
  };
}

export const assetOf = (r: Pick<Recipe, "asset">) => (r.asset === "XLM" ? XLM : USDC);
