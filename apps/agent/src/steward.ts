import {
  buildArbitrage,
  buildPublish,
  buildRebalance,
  checkpoint,
  type Decision,
  decide,
  expectedApr,
  explain,
  explorerUrl,
  findArbitrage,
  fromUnits,
  getStrategy,
  getTrades,
  listOperatedBy,
  type Market,
  marketFor,
  type Opportunity,
  observe,
  type Plan,
  perform,
  positionOf,
  rank,
  type Sent,
  type Signer,
  type Strategy,
  samePlan,
  type Terms,
  withoutPosition,
} from "@supercargo/sdk";
import { advise } from "./advisor.ts";

/** Moving money costs fees and trust, so a new plan must earn clearly more. */
export const MIN_GAIN = 0.005;

/** Rough cost of moving money into or out of exchange liquidity. */
const TRADING_COST = 0.01;
/** A move into or out of liquidity should pay for itself within a month. */
const PAYBACK_YEARS = 1 / 12;

/**
 * Arbitrage is small and rare on purpose. Prices on testnet stay apart because
 * nobody trades there, and returns made from that would say nothing about real
 * ones.
 */
const ARBITRAGE_EVERY = 6 * 3_600;
const ARBITRAGE_SHARE = 0.05;
const MIN_ARBITRAGE_GAIN = 0.005;

/**
 * Profit from price gaps goes back into one pool, and the contract checks the
 * most a pool may hold only when a plan is set. Past the limit by this much, the
 * agent sets the same plan again, which spreads the money out.
 */
const DRIFT = 0.02;

/** Seconds between points in the track record. The contract keeps one per half hour. */
const CHECKPOINT_EVERY = 1_800;

export interface Review {
  strategy: Strategy;
  /** `null` if prices are disputed, so that no plan is allowed. */
  decision: Decision | null;
  /** Expected return of the current plan and of the proposed one. */
  now: number | null;
  next: number | null;
  action: "rebalance" | "hold" | "wait";
}

/** The part of a strategy that a change of plan moves into or out of liquidity. */
function traded(from: Plan, to: Plan): number {
  const moved = to.liquidityBps.reduce(
    (sum, w, i) => sum + Math.abs(w - (from.liquidityBps[i] ?? 0)),
    0,
  );
  return moved / 10_000;
}

/** What a new plan must earn over the current one, per year. */
export function hurdle(from: Plan, to: Plan): number {
  return MIN_GAIN + (traded(from, to) * TRADING_COST) / PAYBACK_YEARS;
}

/** The largest share in one pool, if that is clearly over what the rules allow. */
export function overCap(s: Pick<Strategy, "supplied" | "value" | "limits">): number | null {
  const share = s.value > 0 ? Math.max(...s.supplied) / s.value : 0;
  return share > s.limits.maxWeightBps / 10_000 + DRIFT ? share : null;
}

/** Whether the contract would accept this now, for example within its loss limits. */
async function accepted(s: Strategy, decision: Decision): Promise<boolean> {
  return (await buildRebalance(s, decision)).result.isOk();
}

/** Look at the market and publish a new strategy, with the first deposit. */
export async function launch(terms: Terms, bond: number, signer: Signer): Promise<Sent<string>> {
  const market = marketFor(await observe(), terms);
  const pick = await advise(market, terms.limits, rank(market, terms.limits, bond), null);
  const decision = decide(market, terms.limits, bond, pick ?? undefined);
  const me = signer.publicKey;
  return perform(() => buildPublish(me, me, terms, decision, bond, signer));
}

/** Decide what a strategy should do now. Changes nothing. */
export async function review(
  strategy: Strategy,
  live: Market,
  now = Date.now() / 1000,
  allows = accepted,
): Promise<Review> {
  const market = withoutPosition(marketFor(live, strategy), positionOf(strategy));
  const { limits, value, plan } = strategy;
  const current = expectedApr(market, plan, value);
  // A plan the pools no longer support (`null`) always has to change.
  const ranking = rank(market, limits, value);
  if (ranking.length === 0) {
    return { strategy, decision: null, now: current, next: null, action: "hold" };
  }
  let better = ranking.filter(
    (c) => !samePlan(c.plan, plan) && (current === null || c.apr - current >= hurdle(plan, c.plan)),
  );
  const cooling = now < strategy.lastRebalance + strategy.cooldown;
  let action: Review["action"] = better.length === 0 ? "hold" : cooling ? "wait" : "rebalance";
  // The contract may refuse to trade: it limits what moves can lose. Moves
  // that only lend are still open then.
  const [best] = better;
  if (action === "rebalance" && best && traded(plan, best.plan) > 0) {
    if (!(await allows(strategy, decide(market, limits, value, best)))) {
      better = better.filter((c) => traded(plan, c.plan) === 0);
      if (better.length === 0) action = "wait";
    }
  }
  // No better plan, but the money no longer follows the current one.
  const share = overCap(strategy);
  const same = ranking.find((c) => samePlan(c.plan, plan));
  if (action === "hold" && share !== null && same) {
    const note = `One pool held ${Math.round(share * 100)}% of the money, and the rules allow ${limits.maxWeightBps / 100}%. Profit from price gaps had gone into it. This spreads it out again. ${explain(market, same)}`;
    const decision = decide(market, limits, value, { plan: same.plan, note });
    const can = !cooling && (await allows(strategy, decision));
    return { strategy, decision, now: current, next: same.apr, action: can ? "rebalance" : "wait" };
  }
  // Asking the model costs money, so do it only when its answer will be used.
  const pick =
    action === "rebalance"
      ? ((await advise(market, limits, better, plan)) ?? better[0])
      : undefined;
  const decision = decide(market, limits, value, pick);
  return { strategy, decision, now: current, next: decision.evidence.apr, action };
}

export async function rebalance(
  s: Strategy,
  decision: Decision,
  signer: Signer,
): Promise<Sent<bigint>> {
  return perform(() => buildRebalance(s, decision, signer));
}

/** An arbitrage worth making now, or `null`. */
export async function chance(
  s: Strategy,
  live: Market,
  now = Date.now() / 1000,
): Promise<Opportunity | null> {
  if (!s.limits.trading?.arbitrage) return null;
  const most = Math.min(s.value * ARBITRAGE_SHARE, Math.max(...s.supplied) * 0.9);
  const found = findArbitrage(marketFor(live, s), most);
  if (!found || found.profit < found.amount * MIN_ARBITRAGE_GAIN) return null;
  const last = s.trades > 0 ? ((await getTrades(s))[0]?.time ?? 0) : 0;
  return now - last >= ARBITRAGE_EVERY ? found : null;
}

/** Which strategies to look at, for an agent that cannot look at all of them each time. */
export interface Turn {
  /** Counts up by one each round. */
  round: number;
  /** Most strategies in one round. */
  most: number;
}

/** The part of a list whose turn it is. Every item comes up once in each cycle. */
export function inTurn<T>(all: T[], { round, most }: Turn): T[] {
  const turns = Math.max(1, Math.ceil(all.length / most));
  const start = (round % turns) * most;
  return all.slice(start, start + most);
}

/** The open strategies this key operates, or those whose turn it is. */
export async function mine(
  signer: Signer,
  market: Market,
  log: (line: string) => void,
  turn?: Turn,
): Promise<Strategy[]> {
  const ids = await listOperatedBy(signer.publicKey);
  const now = turn ? inTurn(ids, turn) : ids;
  const read = await Promise.allSettled(now.map((id) => getStrategy(id, market)));
  return read.flatMap((r, i) => {
    if (r.status === "fulfilled") return [r.value];
    log(`${now[i]}: could not be read, ${(r.reason as Error).message}`);
    return [];
  });
}

const percent = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(2)}%`);

/**
 * One round: review the strategies and act on the first one where it pays. If
 * nothing does, add a point to the track record that needs it most.
 *
 * One transaction per round is on purpose. A hosted agent may only make so many
 * calls each time it runs, and our own move changes the rates that the next
 * decision would rest on. A strategy that just moved has to pause, so the
 * others get their turn in the following rounds.
 */
export async function tend(
  signer: Signer,
  log: (line: string) => void,
  turn?: Turn,
): Promise<void> {
  const market = await observe();
  const strategies = await mine(signer, market, log, turn);
  for (const s of strategies) {
    // One strategy in trouble must not stop the others from being looked after.
    try {
      if (await act(s, market, signer, log)) return;
    } catch (error) {
      log(`${s.name}: will try again, ${(error as Error).message}`);
    }
  }

  const recorded = (s: Strategy) => s.history.at(-1)?.time ?? 0;
  const [oldest] = strategies.sort((a, b) => recorded(a) - recorded(b));
  if (!oldest || Date.now() / 1000 - recorded(oldest) < CHECKPOINT_EVERY) return;
  await checkpoint(oldest.id, signer);
  log(`${oldest.name}: added a point to the track record`);
}

/** Do what is best for one strategy now. `true` if that took a transaction. */
async function act(
  s: Strategy,
  market: Market,
  signer: Signer,
  log: (line: string) => void,
): Promise<boolean> {
  const r = await review(s, market);
  log(`${s.name}: earning ${percent(r.now)}, best plan ${percent(r.next)}, ${r.action}`);
  if (r.action === "rebalance" && r.decision) {
    const { hash } = await rebalance(s, r.decision, signer);
    log(r.decision.note);
    log(explorerUrl("tx", hash));
    return true;
  }
  const found = await chance(s, market);
  if (!found) return false;
  const { result, hash } = await perform(() => buildArbitrage(s, found, signer));
  log(`${s.name}: arbitrage with ${found.amount.toFixed(2)} made ${fromUnits(result)}`);
  log(explorerUrl("tx", hash));
  return true;
}
