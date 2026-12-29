import { Address, Contract, scValToNative } from "@stellar/stellar-sdk";
import { fromUnits } from "./amount.ts";
import { venueName } from "./config.ts";
import { fromRawPlan, type RawSafety, registryContract, strategyContract } from "./contracts.ts";
import { decodeEvidence, type Evidence, type Replay, replay } from "./decision.ts";
import { dollarPrice, fromReading, type Market, marketFor, observe } from "./market.ts";
import { expectedApr, type Limits, type Plan, type Position, withoutPosition } from "./optimise.ts";
import { assessRisk, type Risk } from "./risk.ts";
import { patiently, server } from "./rpc.ts";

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
  exchanges: string[];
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
  /** The same in dollars, at the reference price. */
  valueUsd: number;
  idle: number;
  supplied: number[];
  /** Value of the liquidity on each exchange, in the deposited asset. */
  liquidity: number[];
  /** Arbitrage so far, and what it earned. */
  trades: number;
  tradeProfit: number;
  debt: number;
  lent: number;
  ltvBps: number;
  sharePrice: number;
  /** Yearly return at current pool rates, after fees. Not a promise. */
  apr: number | null;
  risk: Risk | null;
  history: Checkpoint[];
}

/** What protects members from many bad moves. Losses are fractions of the value. */
export interface Safety {
  /** What trades cost lately. The allowance refills evenly over a day. */
  recentLoss: number;
  maxRecentLoss: number;
  /** The same since launch. It never refills. */
  totalLoss: number;
  maxTotalLoss: number;
  /** Another operator that is about to take over, and when. */
  next: { operator: string; from: number } | null;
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

/** The ledger returns at most this many entries for one request. */
const ENTRIES_PER_CALL = 200;

/**
 * The open strategies that this key operates. It reads the contracts' storage
 * directly, so it costs one call for 200 strategies and not two for each.
 */
export async function listOperatedBy(operator: string): Promise<string[]> {
  const ids = await listStrategyIds();
  const mine = new Set<string>();
  for (let i = 0; i < ids.length; i += ENTRIES_PER_CALL) {
    const keys = ids.slice(i, i + ENTRIES_PER_CALL).map((id) => new Contract(id).getFootprint());
    const { entries } = await patiently(() => server.getLedgerEntries(...keys));
    for (const { val } of entries) {
      if (val.type !== "contractData") continue;
      const { contract, val: instance } = val.value;
      if (instance.type !== "scvContractInstance") continue;
      const stored = new Map(
        (instance.value.storage ?? []).map((x) => [String(scValToNative(x.key)), x.val]),
      );
      const [terms, state] = [stored.get("Terms"), stored.get("State")];
      if (!terms || !state) continue;
      const next = stored.get("Handover");
      const runs = operatorAt(
        scValToNative(terms).operator,
        next && scValToNative(next),
        Date.now() / 1000,
      );
      if (runs === operator && scValToNative(state).open) {
        mine.add(Address.fromScAddress(contract).toString());
      }
    }
  }
  return ids.filter((id) => mine.has(id));
}

/** Who may act, given the stored operator and the one named to follow, if any. */
export function operatorAt(
  operator: string,
  next: { operator: string; from: bigint } | undefined,
  now: number,
): string {
  return next && now >= Number(next.from) ? next.operator : operator;
}

export function fromRawSafety(raw: RawSafety): Safety {
  return {
    recentLoss: raw.recent_loss_ppm / 1e6,
    maxRecentLoss: raw.max_recent_loss_ppm / 1e6,
    totalLoss: raw.total_loss_ppm / 1e6,
    maxTotalLoss: raw.max_total_loss_ppm / 1e6,
    next: raw.next_operator
      ? { operator: raw.next_operator, from: Number(raw.takes_over_at) }
      : null,
  };
}

/** `null` for a strategy from before these limits existed, which has none. */
export async function getSafety(id: string): Promise<Safety | null> {
  try {
    return fromRawSafety((await strategyContract(id).safety()).result);
  } catch (error) {
    if (/WasmVm, MissingValue/.test((error as Error).message)) return null;
    throw error;
  }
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
    exchanges: mandate.markets.map((m) => m.pool),
    limits: {
      maxWeightBps: mandate.max_weight_bps,
      maxLtvBps: mandate.max_ltv_bps,
      trading:
        mandate.markets.length > 0
          ? {
              minLiquidityBps: mandate.min_lp_bps,
              maxLiquidityBps: mandate.max_lp_bps,
              maxGapBps: mandate.max_gap_bps,
              arbitrage: mandate.arbitrage,
            }
          : null,
    },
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
    liquidity: raw.liquidity.map(fromUnits),
    trades: raw.trades,
    tradeProfit: fromUnits(raw.trade_profit),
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
  const known =
    strategy.venues.every((v) => live.venues.some((x) => x.address === v)) &&
    strategy.exchanges.every((v) => live.exchanges.some((x) => x.address === v));
  if (known) {
    const facing = marketFor(live, strategy);
    strategy.valueUsd = strategy.value * dollarPrice(facing);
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
  s: Pick<Strategy, "id" | "asset" | "quote" | "venues" | "exchanges">,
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
      market: fromReading(raw.reading, s, raw.ledger, evidence?.fees),
      // The opening plan is stored before the first deposit arrives.
      amount: raw.reading.value > 0n ? fromUnits(raw.reading.value) : (evidence?.amount ?? 0),
    },
    evidenceHash: Array.from(raw.evidence_hash, (b) => b.toString(16).padStart(2, "0")).join(""),
  };
}

export interface Trade {
  time: number;
  /** Names of the exchanges it bought and sold on. */
  buy: string;
  sell: string;
  amount: number;
  profit: number;
}

/** The latest arbitrages, newest first. */
export async function getTrades(s: Pick<Strategy, "id" | "exchanges">): Promise<Trade[]> {
  const raw = (await strategyContract(s.id).trades()).result;
  const name = (i: number) => venueName(s.exchanges[i] ?? "");
  return raw
    .map((t) => ({
      time: Number(t.timestamp),
      buy: name(t.buy),
      sell: name(t.sell),
      amount: fromUnits(t.amount),
      profit: fromUnits(t.profit),
    }))
    .reverse();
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
