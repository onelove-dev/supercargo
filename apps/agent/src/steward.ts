import {
  buildArbitrage,
  buildPublish,
  buildRebalance,
  checkpoint,
  type Decision,
  decide,
  expectedApr,
  explorerUrl,
  findArbitrage,
  fromUnits,
  getStrategy,
  getTrades,
  listStrategyIds,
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

/** What a new plan must earn over the current one, per year. */
export function hurdle(from: Plan, to: Plan): number {
  const moved = to.liquidityBps.reduce(
    (sum, w, i) => sum + Math.abs(w - (from.liquidityBps[i] ?? 0)),
    0,
  );
  return MIN_GAIN + ((moved / 10_000) * TRADING_COST) / PAYBACK_YEARS;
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
): Promise<Review> {
  const market = withoutPosition(marketFor(live, strategy), positionOf(strategy));
  const { limits, value, plan } = strategy;
  const current = expectedApr(market, plan, value);
  // A plan the pools no longer support (`null`) always has to change.
  const ranking = rank(market, limits, value);
  if (ranking.length === 0) {
    return { strategy, decision: null, now: current, next: null, action: "hold" };
  }
  const better = ranking.filter(
    (c) => !samePlan(c.plan, plan) && (current === null || c.apr - current >= hurdle(plan, c.plan)),
  );
  const cooling = now < strategy.lastRebalance + strategy.cooldown;
  const action = better.length === 0 ? "hold" : cooling ? "wait" : "rebalance";
  // Asking the model costs money, so do it only when its answer will be used.
  const pick = action === "rebalance" ? await advise(market, limits, better, plan) : null;
  const decision = decide(market, limits, value, pick ?? undefined);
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

/** Every open strategy this key operates. */
export async function mine(signer: Signer, market: Market): Promise<Strategy[]> {
  const all = await Promise.all((await listStrategyIds()).map((id) => getStrategy(id, market)));
  return all.filter((s) => s.open && s.operator === signer.publicKey);
}

const percent = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(2)}%`);

/**
 * One round: review every strategy, move the ones where it pays, then bring
 * track records up to date. The market is read once, because a hosted agent may
 * only make so many calls per round. Moves come first, so running out of calls
 * can only delay the bookkeeping.
 */
export async function tend(signer: Signer, log: (line: string) => void): Promise<void> {
  // One strategy in trouble must not stop the others from being looked after.
  const attempt = async (s: Strategy, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      log(`${s.name}: will try again, ${(error as Error).message}`);
    }
  };

  let market = await observe();
  let moved = false;
  const quiet: Strategy[] = [];
  for (const s of await mine(signer, market)) {
    await attempt(s, async () => {
      // Our own move changed the rates, so look again before the next decision.
      if (moved) market = await observe();
      moved = false;
      const r = await review(s, market);
      log(`${s.name}: earning ${percent(r.now)}, best plan ${percent(r.next)}, ${r.action}`);
      if (r.action === "rebalance" && r.decision) {
        moved = true;
        const { hash } = await rebalance(s, r.decision, signer);
        log(r.decision.note);
        log(explorerUrl("tx", hash));
        return;
      }
      const found = await chance(s, market);
      if (found) {
        moved = true;
        const { result, hash } = await perform(() => buildArbitrage(s, found, signer));
        log(`${s.name}: arbitrage with ${found.amount.toFixed(2)} made ${fromUnits(result)}`);
        log(explorerUrl("tx", hash));
        return;
      }
      quiet.push(s);
    });
  }

  for (const s of quiet) {
    const recorded = s.history.at(-1)?.time ?? 0;
    if (Date.now() / 1000 - recorded < CHECKPOINT_EVERY) continue;
    await attempt(s, async () => {
      await checkpoint(s.id, signer);
      log(`${s.name}: added a point to the track record`);
    });
  }
}
