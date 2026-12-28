import { venueName } from "./config.ts";
import { borrowApr, type Market, type Reserve, supplyApr } from "./market.ts";
import { type Candidate, type Limits, type Plan, rank, samePlan } from "./optimise.ts";

/**
 * What a decision was based on. Stored on chain next to the decision, so the
 * reasoning can be checked long after the market has moved.
 */
export interface Evidence {
  v: 1;
  /** Who picked from the ranking: the optimiser, or a named model. */
  by: string;
  amount: number;
  limits: Limits;
  market: Market;
  apr: number;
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
export function explain(market: Market, { plan, apr }: Candidate, base = "XLM", quote = "USDC") {
  const venues = market.venues;
  const lend = plan.weightsBps
    .map((w, i) => ({ share: w / 10_000, venue: venues[i] }))
    .filter((x) => x.share > 0 && x.venue)
    .map(
      ({ share, venue }) =>
        `${Math.round(share * 100)}% in ${venue?.name} at ${percent(supplyApr(venue?.base as Reserve))}`,
    );
  const parts = [`Lend ${base}: ${lend.join(", ")}.`];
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

export function decide(
  market: Market,
  limits: Limits,
  amount: number,
  pick?: { plan: Plan; note: string; by: string },
): Decision {
  const ranking = rank(market, limits, amount);
  const best = ranking[0];
  if (!best) throw new Error("No plan fits these limits in the current market");
  const chosen = pick ? ranking.find((c) => samePlan(c.plan, pick.plan)) : best;
  if (!chosen) throw new Error("The picked plan is not allowed by the limits");
  const evidence: Evidence = {
    v: 1,
    by: pick?.by ?? "optimiser",
    amount,
    limits,
    market: { ...market, venues: market.venues.map((v) => ({ ...v, name: venueName(v.address) })) },
    apr: chosen.apr,
  };
  return { plan: chosen.plan, note: pick?.note ?? explain(market, chosen), evidence };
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
      value?.v === 1 &&
      Array.isArray(value.market?.venues) &&
      typeof value.amount === "number" &&
      typeof value.apr === "number" &&
      typeof value.limits?.maxWeightBps === "number";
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
  /** The recorded return matches what the recorded market gives. */
  matches: boolean;
}

/** Run a recorded decision again from its own evidence. */
export function replay(plan: Plan, evidence: Evidence): Replay {
  const ranking = rank(evidence.market, evidence.limits, evidence.amount);
  const index = ranking.findIndex((c) => samePlan(c.plan, plan));
  const apr = ranking[index]?.apr ?? 0;
  return {
    rank: index + 1,
    candidates: ranking.length,
    apr,
    bestApr: ranking[0]?.apr ?? 0,
    matches: index >= 0 && Math.abs(apr - evidence.apr) < 1e-9,
  };
}
