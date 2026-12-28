import { fromUnits } from "./amount.ts";
import { fromRawPlan, registryContract, strategyContract } from "./contracts.ts";
import { decodeEvidence, type Evidence, type Replay, replay } from "./decision.ts";
import { fromReading, type Market, marketFor, observe } from "./market.ts";
import { expectedApr, type Limits, type Plan, type Position, withoutPosition } from "./optimise.ts";
import { assessRisk, type Risk } from "./risk.ts";

export interface Checkpoint {
  /** Unix seconds. */
  time: number;
  sharePrice: number;
}

export interface Strategy {
  id: string;
  name: string;
  creator: string;
  operator: string;
  asset: string;
  quote: string | null;
  venues: string[];
  limits: Limits;
  cooldown: number;
  creatorFeeBps: number;
  protocolFeeBps: number;
  minDeposit: number;
  plan: Plan;
  open: boolean;
  createdAt: number;
  lastRebalance: number;
  decisions: number;
  members: number;
  totalShares: number;
  /** Total value, in the asset people deposit. */
  value: number;
  /** The same in dollars, at the oracle's price. */
  valueUsd: number;
  idle: number;
  supplied: number[];
  debt: number;
  lent: number;
  ltvBps: number;
  sharePrice: number;
  /** Yearly return at current pool rates, after fees. Not a promise. */
  apr: number | null;
  risk: Risk | null;
  history: Checkpoint[];
}

export interface LoggedDecision {
  index: number;
  time: number;
  ledger: number;
  plan: Plan;
  note: string;
  evidence: Evidence | null;
  /** The market the contract saw, and what the strategy was worth. */
  seen: { market: Market; amount: number };
  evidenceHash: string;
}

export interface Holding {
  shares: number;
  sharesRaw: bigint;
  /** What the member paid for the shares they hold. */
  paid: number;
  value: number;
}

const PRICE_SCALE = 1e12;

export function positionOf(s: Strategy): Position {
  return { supplied: s.supplied, debt: s.debt, lent: s.lent, carry: s.plan.carry };
}

/** Return after the creator's and the protocol's share of profit. */
export function afterFees(apr: number, s: { creatorFeeBps: number; protocolFeeBps: number }) {
  return apr > 0 ? apr * (1 - (s.creatorFeeBps + s.protocolFeeBps) / 10_000) : apr;
}

export async function listStrategyIds(): Promise<string[]> {
  const registry = registryContract();
  const count = (await registry.count()).result;
  const pages = Array.from({ length: Math.ceil(count / 50) }, (_, i) =>
    registry.list({ start: i * 50, limit: 50 }).then((tx) => tx.result),
  );
  return (await Promise.all(pages)).flat();
}

/** Whether our registry deployed this contract. */
export async function isStrategy(id: string): Promise<boolean> {
  return (await registryContract().is_strategy({ strategy: id })).result;
}

export async function getStrategy(id: string, market?: Market): Promise<Strategy> {
  const client = strategyContract(id);
  const [snapshotTx, historyTx, live] = await Promise.all([
    client.snapshot(),
    client.history(),
    market ?? observe(),
  ]);
  const raw = snapshotTx.result.unwrap();
  const { mandate, terms } = raw;
  const strategy: Strategy = {
    id,
    name: mandate.name,
    creator: terms.creator,
    operator: terms.operator,
    asset: mandate.asset,
    quote: mandate.quote ?? null,
    venues: mandate.venues,
    limits: { maxWeightBps: mandate.max_weight_bps, maxLtvBps: mandate.max_ltv_bps },
    cooldown: Number(mandate.cooldown),
    creatorFeeBps: mandate.creator_fee_bps,
    protocolFeeBps: terms.protocol_fee_bps,
    minDeposit: fromUnits(mandate.min_deposit),
    plan: fromRawPlan(raw.plan),
    open: raw.open,
    createdAt: Number(raw.created_at),
    lastRebalance: Number(raw.last_rebalance),
    decisions: raw.decisions,
    members: raw.members,
    totalShares: fromUnits(raw.total_shares),
    value: fromUnits(raw.nav),
    idle: fromUnits(raw.idle),
    supplied: raw.supplied.map(fromUnits),
    debt: fromUnits(raw.debt),
    lent: fromUnits(raw.lent),
    ltvBps: raw.ltv_bps,
    sharePrice: raw.total_shares > 0n ? Number(raw.nav) / Number(raw.total_shares) : 1,
    valueUsd: 0,
    apr: null,
    risk: null,
    history: historyTx.result.map((p) => ({
      time: Number(p.timestamp),
      sharePrice: Number(p.share_price) / PRICE_SCALE,
    })),
  };
  const known = strategy.venues.every((v) => live.venues.some((x) => x.address === v));
  if (known) {
    const facing = marketFor(live, strategy);
    strategy.valueUsd = strategy.value * facing.basePrice;
    strategy.risk = assessRisk(facing, strategy.limits, strategy.plan);
    const own = withoutPosition(facing, positionOf(strategy));
    const gross = expectedApr(own, strategy.plan, strategy.value);
    strategy.apr = gross === null ? null : afterFees(gross, strategy);
  }
  return strategy;
}

/** Every published strategy, most valuable first. */
export async function listStrategies(): Promise<Strategy[]> {
  const [ids, market] = await Promise.all([listStrategyIds(), observe()]);
  const settled = await Promise.allSettled(ids.map((id) => getStrategy(id, market)));
  return settled
    .flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
    .sort((a, b) => b.valueUsd - a.valueUsd);
}

export async function getDecision(
  s: Pick<Strategy, "id" | "asset" | "quote" | "venues">,
  index: number,
): Promise<LoggedDecision | null> {
  const raw = (await strategyContract(s.id).decision({ index })).result;
  if (!raw) return null;
  const evidence = decodeEvidence(raw.evidence);
  return {
    index,
    time: Number(raw.timestamp),
    ledger: raw.ledger,
    plan: fromRawPlan(raw.plan),
    note: raw.note,
    evidence,
    seen: {
      market: fromReading(raw.reading, s, raw.ledger),
      // The opening plan is stored before the first deposit arrives.
      amount: raw.reading.value > 0n ? fromUnits(raw.reading.value) : (evidence?.amount ?? 0),
    },
    evidenceHash: Array.from(raw.evidence_hash, (b) => b.toString(16).padStart(2, "0")).join(""),
  };
}

/** The most recent decisions, newest first. */
export async function getDecisions(s: Strategy, limit = 10): Promise<LoggedDecision[]> {
  const first = Math.max(0, s.decisions - limit);
  const indexes = Array.from({ length: s.decisions - first }, (_, i) => s.decisions - 1 - i);
  const all = await Promise.all(indexes.map((i) => getDecision(s, i)));
  return all.filter((d) => d !== null);
}

/** Judge a decision on the market the contract saw. Null if nothing was claimed. */
export function checkDecision(s: { limits: Limits }, d: LoggedDecision): Replay | null {
  return d.evidence && replay(d.plan, { ...d.seen, limits: s.limits }, d.evidence.apr);
}

export async function getHolding(s: Strategy, who: string): Promise<Holding> {
  const { shares, basis } = (await strategyContract(s.id).member({ who })).result;
  return {
    shares: fromUnits(shares),
    sharesRaw: shares,
    paid: fromUnits(basis),
    value: fromUnits(shares) * s.sharePrice,
  };
}
