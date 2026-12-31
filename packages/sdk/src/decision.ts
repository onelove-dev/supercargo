import { assetInfo } from "./config.ts";
import { borrowApr, canTrade, type Market, type Reserve, supplyApr } from "./market.ts";
import { type Candidate, type Limits, type Plan, rank, samePlan } from "./optimise.ts";

/**
 * What the agent claims about a decision. It holds no market data: the contract
 * reads that from the pools itself, so an agent cannot dress up a bad decision.
 */
export interface Evidence {
  v: 3;
  /** Who picked from the ranking: the optimiser, or a named model. */
  by: string;
  amount: number;
  /** Expected yearly return, before fees. */
  apr: number;
  /**
   * Yearly fee income assumed for each exchange. The one input the contract
   * cannot check, so it is written down for anyone to question.
   */
  fees: number[];
}

export interface Decision {
  plan: Plan;
  note: string;
  evidence: Evidence;
}

export const MAX_EVIDENCE_BYTES = 4_096;
export const MAX_NOTE_BYTES = 600;

const percent = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 2 : 1)}%`;

/** Say in plain words what a plan does and why it was picked. */
export function explain(market: Market, { plan, apr }: Candidate): string {
  const [base, quote] = [market.base, market.quote].map((a) => assetInfo(a).symbol);
  const venues = market.venues;
  const lend = plan.weightsBps
    .map((w, i) => ({ share: w / 10_000, venue: venues[i] }))
    .filter((x) => x.share > 0 && x.venue)
    .map(
      ({ share, venue }) =>
        `${Math.round(share * 100)}% in ${venue?.name} at ${percent(supplyApr(venue?.base as Reserve))}`,
    );
  const parts = [lend.length > 0 ? `Lend ${base}: ${lend.join(", ")}.` : `Keep all ${base} idle.`];
  for (const [i, weight] of plan.liquidityBps.entries()) {
    const exchange = market.exchanges[i];
    if (weight === 0 || !exchange) continue;
    parts.push(
      `Provide ${base}-${quote} liquidity on ${exchange.name} with ${weight / 100}%, where fees lately paid ${percent(exchange.feeApr)}.`,
    );
  }
  const placed = [...plan.weightsBps, ...plan.liquidityBps].reduce((sum, w) => sum + w, 0);
  const idle = 1 - placed / 10_000;
  if (idle > 0 && lend.length > 0) {
    parts.push(`Keep ${Math.round(idle * 100)}% idle, because too few pools are open.`);
  }
  if (plan.carry) {
    const from = venues[plan.carry.borrowFrom];
    const to = venues[plan.carry.lendTo];
    if (from && to) {
      parts.push(
        `Borrow ${quote} in ${from.name} at ${percent(borrowApr(from.quote))} and lend it in ${to.name} at ${percent(supplyApr(to.quote))}, with debt at ${plan.carry.ltvBps / 100}% of the collateral.`,
      );
    }
  }
  parts.push(`Expected ${percent(apr)} a year at current rates.`);
  return parts.join(" ");
}

/** Whether prices are too far apart for these limits to put anything on an exchange. */
export function pricesDisputed(market: Market, { trading }: Limits): boolean {
  if (!trading || trading.maxLiquidityBps === 0) return false;
  return !market.exchanges.some((_, i) => canTrade(market, i, trading.maxGapBps));
}

/** Why `rank` found nothing, in words for the person who chose the limits. */
function whyNoPlan(market: Market, limits: Limits): string {
  const least = limits.trading?.minLiquidityBps ?? 0;
  return least > 0 && pricesDisputed(market, limits)
    ? `Exchange prices are too far from the outside price right now, so no strategy may add liquidity, and these rules need at least ${least / 100}%. Set the least liquidity to 0% to lend for now. The agent can add liquidity once prices agree.`
    : "No plan fits these limits in the current market";
}

/** `market` must face the strategy: its asset as the base. See `marketFor`. */
export function decide(
  market: Market,
  limits: Limits,
  amount: number,
  pick?: { plan: Plan; note?: string; by?: string },
): Decision {
  const ranking = rank(market, limits, amount);
  const best = ranking[0];
  if (!best) throw new Error(whyNoPlan(market, limits));
  const chosen = pick ? ranking.find((c) => samePlan(c.plan, pick.plan)) : best;
  if (!chosen) throw new Error("The picked plan is not allowed by the limits");
  return {
    plan: chosen.plan,
    note: pick?.note ?? explain(market, chosen),
    evidence: {
      v: 3,
      by: pick?.by ?? "optimiser",
      amount,
      apr: chosen.apr,
      fees: limits.trading ? market.exchanges.map((x) => x.feeApr) : [],
    },
  };
}

export function encodeEvidence(evidence: Evidence): Uint8Array {
  const bytes = new TextEncoder().encode(JSON.stringify(evidence));
  if (bytes.length > MAX_EVIDENCE_BYTES) throw new Error("The evidence is too large to store");
  return bytes;
}

export function decodeEvidence(bytes: Uint8Array): Evidence | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    const ok =
      value?.v === 3 &&
      typeof value.by === "string" &&
      typeof value.amount === "number" &&
      typeof value.apr === "number" &&
      Array.isArray(value.fees) &&
      value.fees.every((x: unknown) => typeof x === "number" && x >= 0 && x < 1);
    return ok ? (value as Evidence) : null;
  } catch {
    return null;
  }
}

export interface Replay {
  /** The plan's place in the ranking, 1 being best. 0 if it breaks a limit. */
  rank: number;
  candidates: number;
  apr: number;
  bestApr: number;
  /** What the agent said the plan would earn. */
  claimed: number;
  /** The claim fits the market that the contract saw. */
  matches: boolean;
}

/**
 * The agent decides a few seconds before the contract looks, and interest moves
 * in between. A claim may be off by this much: 2% of itself, or 0.1 points.
 */
const tolerance = (claimed: number) => Math.max(0.001, Math.abs(claimed) * 0.02);

/** Run a decision again on the market the contract recorded with it. */
export function replay(
  plan: Plan,
  seen: { market: Market; limits: Limits; amount: number },
  claimed: number,
): Replay {
  const ranking = rank(seen.market, seen.limits, seen.amount);
  const index = ranking.findIndex((c) => samePlan(c.plan, plan));
  const apr = ranking[index]?.apr ?? 0;
  return {
    rank: index + 1,
    candidates: ranking.length,
    apr,
    bestApr: ranking[0]?.apr ?? 0,
    claimed,
    matches: index >= 0 && Math.abs(apr - claimed) <= tolerance(claimed),
  };
}
