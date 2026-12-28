import { borrowApr, type Market, shift, supplyApr } from "./market.ts";

/** Limits a plan must respect. They mirror the mandate stored on chain. */
export interface Limits {
  maxWeightBps: number;
  /** 0 means the strategy may not borrow. */
  maxLtvBps: number;
}

export interface Carry {
  borrowFrom: number;
  lendTo: number;
  ltvBps: number;
}

export interface Plan {
  weightsBps: number[];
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
    if (venue.status > 3) return null;
    const share = weight / 10_000;
    apr += share * supplyApr(shift(venue.base, { supplied: amount * share }));
  }
  const { carry } = plan;
  if (!carry || carry.ltvBps === 0) return apr;

  const from = venues[carry.borrowFrom];
  const to = venues[carry.lendTo];
  if (!from || !to || from.status > 1 || to.status > 3) return null;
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

/** Every way to split 100% over `venues` places in 5% steps. */
function* splits(venues: number, maxBps: number, left = 10_000): Generator<number[]> {
  if (venues === 1) {
    if (left <= maxBps) yield [left];
    return;
  }
  for (let first = 0; first <= Math.min(left, maxBps); first += STEP_BPS) {
    for (const rest of splits(venues - 1, maxBps, left - first)) yield [first, ...rest];
  }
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
  for (const weightsBps of splits(count, limits.maxWeightBps)) {
    for (const carry of carries(count, limits.maxLtvBps)) {
      if (carry && !weightsBps[carry.borrowFrom]) continue;
      const plan = { weightsBps, carry };
      const apr = expectedApr(market, plan, amount);
      if (apr !== null) found.push({ plan, apr });
    }
  }
  return found.sort((a, b) => b.apr - a.apr);
}

export function samePlan(a: Plan, b: Plan): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical({ weightsBps, carry }: Plan) {
  return [weightsBps, carry && [carry.borrowFrom, carry.lendTo, carry.ltvBps]];
}
