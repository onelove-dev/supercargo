import {
  buildPublish,
  buildRebalance,
  checkpoint,
  type Decision,
  decide,
  expectedApr,
  explorerUrl,
  getStrategy,
  listStrategyIds,
  type Market,
  marketFor,
  observe,
  perform,
  positionOf,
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

/** Seconds between points in the track record. The contract keeps one per half hour. */
const CHECKPOINT_EVERY = 1_800;

export interface Review {
  strategy: Strategy;
  decision: Decision;
  /** Expected return of the current plan and of the proposed one. */
  now: number | null;
  next: number;
  action: "rebalance" | "hold" | "wait";
}

/** Look at the market and publish a new strategy, with the first deposit. */
export async function launch(terms: Terms, bond: number, signer: Signer): Promise<Sent<string>> {
  const market = await observe();
  const pick = await advise(market, terms.limits, bond, null);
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
  const market = withoutPosition(marketFor(live, strategy.venues), positionOf(strategy));
  const { limits, value, plan } = strategy;
  const pick = await advise(market, limits, value, plan);
  const decision = decide(market, limits, value, pick ?? undefined);
  const current = expectedApr(market, plan, value);
  const next = decision.evidence.apr;
  const cooling = now < strategy.lastRebalance + strategy.cooldown;
  // A plan the pools no longer support (`null`) always has to change.
  const better = current === null || next - current >= MIN_GAIN;
  const move = better && !samePlan(plan, decision.plan);
  return {
    strategy,
    decision,
    now: current,
    next,
    action: !move ? "hold" : cooling ? "wait" : "rebalance",
  };
}

export async function rebalance(r: Review, signer: Signer): Promise<Sent<bigint>> {
  return perform(() => buildRebalance(r.strategy, r.decision, signer));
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
      if (r.action !== "rebalance") {
        quiet.push(s);
        return;
      }
      moved = true;
      const { hash } = await rebalance(r, signer);
      log(r.decision.note);
      log(explorerUrl("tx", hash));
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
