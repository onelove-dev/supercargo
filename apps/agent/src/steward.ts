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
export async function review(strategy: Strategy, now = Date.now() / 1000): Promise<Review> {
  const market = withoutPosition(marketFor(await observe(), strategy.venues), positionOf(strategy));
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
export async function mine(signer: Signer): Promise<Strategy[]> {
  const market = await observe();
  const all = await Promise.all((await listStrategyIds()).map((id) => getStrategy(id, market)));
  return all.filter((s) => s.open && s.operator === signer.publicKey);
}

const percent = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(2)}%`);

/** One round: review every strategy and act where it pays. */
export async function tend(signer: Signer, log: (line: string) => void): Promise<void> {
  for (const strategy of await mine(signer)) {
    try {
      await tendOne(strategy, signer, log);
    } catch (error) {
      // One strategy in trouble must not stop the others from being looked after.
      log(`${strategy.name}: will try again, ${(error as Error).message}`);
    }
  }
}

async function tendOne(strategy: Strategy, signer: Signer, log: (line: string) => void) {
  const r = await review(strategy);
  log(`${strategy.name}: earning ${percent(r.now)}, best plan ${percent(r.next)}, ${r.action}`);
  if (r.action === "rebalance") {
    const { hash } = await rebalance(r, signer);
    log(r.decision.note);
    log(explorerUrl("tx", hash));
    return;
  }
  const recorded = strategy.history.at(-1)?.time ?? 0;
  if (Date.now() / 1000 - recorded >= CHECKPOINT_EVERY) {
    await checkpoint(strategy.id, signer);
    log(`${strategy.name}: added a point to the track record`);
  }
}
