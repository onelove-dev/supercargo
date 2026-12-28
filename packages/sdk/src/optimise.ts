import { borrowApr, canTrade, type Market, shift, supplyApr } from "./market.ts";

/** What a strategy may do on exchanges. */
export interface Trading {
  /** Bounds on the share kept as exchange liquidity. */
  minLiquidityBps: number;
  maxLiquidityBps: number;
  /** How far a trade may be from the reference price. */
  maxGapBps: number;
  arbitrage: boolean;
}

/** Limits a plan must respect. They mirror the mandate stored on chain. */
export interface Limits {
  maxWeightBps: number;
  /** 0 means the strategy may not borrow. */
  maxLtvBps: number;
  /** `null` keeps the strategy off exchanges. */
  trading: Trading | null;
}

export interface Carry {
  borrowFrom: number;
  lendTo: number;
  ltvBps: number;
}

export interface Plan {
  /** Share lent in each pool. */
  weightsBps: number[];
  /** Share kept as liquidity on each exchange. Empty if it does not trade. */
  liquidityBps: number[];
  carry: Carry | null;
}

/** What the strategy already has in the pools, so it is not counted twice. */
export interface Position {
  supplied: number[];
  debt: number;
  lent: number;
  carry: Carry | null;
}

export interface Candidate {
  plan: Plan;
  /** Expected yearly return on the deposit, before fees. */
  apr: number;
}

const STEP_BPS = 500;
const LIQUIDITY_STEP_BPS = 1_000;
/** The loan must stay healthy if the base asset falls by about a quarter. */
const HEALTH_MARGIN = 1.35;

/** The market as it would look if this strategy were not in it. */
export function withoutPosition(market: Market, own: Position): Market {
  return {
    ...market,
    venues: market.venues.map((v, i) => ({
      ...v,
      base: shift(v.base, { supplied: -(own.supplied[i] ?? 0) }),
      quote: shift(v.quote, {
        borrowed: own.carry?.borrowFrom === i ? -own.debt : 0,
        supplied: own.carry?.lendTo === i ? -own.lent : 0,
      }),
    })),
  };
}

/**
 * Blend marks a pool in trouble with a status above 1. Some of those still take
 * deposits, but a good rate there is a warning, not an offer.
 */
export function isOpen(venue: { status: number }): boolean {
  return venue.status <= 1;
}

/**
 * Expected yearly return of a plan for a deposit of `amount`, including the
 * effect the deposit itself has on rates. `null` if the pools cannot take it.
 */
export function expectedApr(market: Market, plan: Plan, amount: number): number | null {
  const { venues, basePrice, quotePrice } = market;
  let apr = 0;
  for (const [i, weight] of plan.weightsBps.entries()) {
    const venue = venues[i];
    if (!venue) return null;
    if (weight === 0) continue;
    if (!isOpen(venue)) return null;
    const share = weight / 10_000;
    apr += share * supplyApr(shift(venue.base, { supplied: amount * share }));
  }
  for (const [i, weight] of plan.liquidityBps.entries()) {
    const exchange = market.exchanges[i];
    if (!exchange) return null;
    // Half of the money becomes the other asset. Fees are shared with it.
    const added = (amount * weight) / 10_000 / 2;
    if (weight > 0) {
      apr += (weight / 10_000) * exchange.feeApr * (exchange.base / (exchange.base + added));
    }
  }
  const { carry } = plan;
  if (!carry || carry.ltvBps === 0) return apr;

  const from = venues[carry.borrowFrom];
  const to = venues[carry.lendTo];
  if (!from || !to || !isOpen(from) || !isOpen(to)) return null;
  if (basePrice <= 0 || quotePrice <= 0) return null;
  const collateral = (plan.weightsBps[carry.borrowFrom] ?? 0) / 10_000;
  const debtShare = (collateral * carry.ltvBps) / 10_000;
  const loan = (amount * debtShare * basePrice) / quotePrice;
  const afterBorrow = shift(from.quote, { borrowed: loan });
  if (afterBorrow.borrowed > afterBorrow.supplied * from.quote.maxUtil) return null;
  const safeLtv = (from.base.collateralFactor * from.quote.liabilityFactor) / HEALTH_MARGIN;
  if (carry.ltvBps / 10_000 > safeLtv) return null;
  const spread = supplyApr(shift(to.quote, { supplied: loan })) - borrowApr(afterBorrow);
  return apr + debtShare * spread;
}

/** Every way to split `left` over these venues in 5% steps. Closed ones get 0. */
function* splits(open: boolean[], maxBps: number, left: number): Generator<number[]> {
  const [usable, ...others] = open;
  const most = usable ? Math.min(left, maxBps) : 0;
  if (others.length === 0) {
    if (left <= most) yield [left];
    return;
  }
  for (let first = 0; first <= most; first += STEP_BPS) {
    for (const rest of splits(others, maxBps, left - first)) yield [first, ...rest];
  }
}

/** Every split of liquidity the limits and today's prices allow. */
function liquidity(market: Market, trading: Trading | null): number[][] {
  if (!trading) return [[]];
  const usable = market.exchanges.map((_, i) => canTrade(market, i, trading.maxGapBps));
  let found: number[][] = [[]];
  for (const open of usable) {
    found = found.flatMap((start) => {
      const left = trading.maxLiquidityBps - start.reduce((sum, w) => sum + w, 0);
      const most = open ? left : 0;
      const steps = Math.floor(most / LIQUIDITY_STEP_BPS) + 1;
      return Array.from({ length: steps }, (_, i) => [...start, i * LIQUIDITY_STEP_BPS]);
    });
  }
  return found.filter((w) => w.reduce((sum, x) => sum + x, 0) >= trading.minLiquidityBps);
}

/** Every carry the limits allow, starting with none. */
function* carries(venues: number, maxLtvBps: number): Generator<Carry | null> {
  yield null;
  for (let ltvBps = STEP_BPS; ltvBps <= maxLtvBps; ltvBps += STEP_BPS) {
    for (let borrowFrom = 0; borrowFrom < venues; borrowFrom++) {
      for (let lendTo = 0; lendTo < venues; lendTo++) {
        if (borrowFrom !== lendTo) yield { borrowFrom, lendTo, ltvBps };
      }
    }
  }
}

/**
 * Score every allowed plan, best first. Pure and deterministic: the same market
 * always gives the same ranking, so anyone can re-run a decision later.
 */
export function rank(market: Market, limits: Limits, amount: number): Candidate[] {
  const count = market.venues.length;
  const found: Candidate[] = [];
  const open = market.venues.map(isOpen);
  // With too few open pools for the limits, the rest of the money stays idle.
  const room = open.filter(Boolean).length * limits.maxWeightBps;
  for (const liquidityBps of liquidity(market, limits.trading)) {
    const traded = liquidityBps.reduce((sum, w) => sum + w, 0);
    const lent = Math.min(10_000 - traded, Math.floor(room / STEP_BPS) * STEP_BPS);
    // The contract does not mix a loan with liquidity.
    const maxLtvBps = traded > 0 ? 0 : limits.maxLtvBps;
    for (const weightsBps of splits(open, limits.maxWeightBps, lent)) {
      for (const carry of carries(count, maxLtvBps)) {
        if (carry && !weightsBps[carry.borrowFrom]) continue;
        const plan = { weightsBps, liquidityBps, carry };
        const apr = expectedApr(market, plan, amount);
        if (apr !== null) found.push({ plan, apr });
      }
    }
  }
  return found.sort((a, b) => b.apr - a.apr);
}

export function samePlan(a: Plan, b: Plan): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical({ weightsBps, liquidityBps, carry }: Plan) {
  return [weightsBps, liquidityBps, carry && [carry.borrowFrom, carry.lendTo, carry.ltvBps]];
}
