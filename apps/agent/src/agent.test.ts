import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  type Candidate,
  expectedApr,
  explain,
  type Market,
  positionOf,
  rank,
  type Strategy,
  USDC,
  withoutPosition,
  XLM,
} from "@supercargo/sdk";
import { advise, shortlist } from "./advisor.ts";
import { draft } from "./builder.ts";
import { chance, hurdle, inTurn, overCap, review } from "./steward.ts";

const plan = (ltvBps: number, apr: number): Candidate => ({
  plan: {
    weightsBps: [5_000, 5_000],
    liquidityBps: [],
    carry: ltvBps ? { borrowFrom: 0, lendTo: 1, ltvBps } : null,
  },
  apr,
});

/** Pool A pays far more than pool B, for either asset. */
const market = (): Market => {
  const reserve = (borrowed: number) => ({
    supplied: 1_000_000,
    borrowed,
    target: 0.8,
    maxUtil: 0.95,
    curve: [0.01, 0.05, 0.5, 1.5] as [number, number, number, number],
    modifier: 1,
    take: 0.2,
    collateralFactor: 0.9,
    liabilityFactor: 0.9,
  });
  const venue = (address: string, borrowed: number) => ({
    address,
    name: address,
    status: 0,
    base: reserve(borrowed),
    quote: reserve(borrowed),
  });
  return {
    ledger: 1,
    base: XLM.address,
    quote: USDC.address,
    basePrice: 0.1,
    quotePrice: 1,
    rate: 0.1,
    exchanges: [],
    venues: [venue("A", 850_000), venue("B", 100_000)],
  };
};
const LEND = { maxWeightBps: 7_000, maxLtvBps: 0, trading: null };
const strategy = (weightsBps: number[], lastRebalance = 0) =>
  ({
    asset: USDC.address,
    quote: null,
    venues: ["A", "B"],
    exchanges: [],
    trades: 0,
    limits: LEND,
    value: 100,
    supplied: weightsBps.map((w) => w / 100),
    idle: 0,
    debt: 0,
    lent: 0,
    plan: { weightsBps, liquidityBps: [], carry: null },
    lastRebalance,
    cooldown: 600,
  }) as unknown as Strategy;

const realFetch = globalThis.fetch;
let calls: { url: string; body: { model: string } }[] = [];
const answer = (content: unknown, status = 200) => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const message = { content: JSON.stringify(content) };
    return Response.json({ choices: [{ finish_reason: "stop", message }] }, { status });
  };
};
beforeEach(() => {
  calls = [];
  process.env.OPENROUTER_API_KEY = "test-only";
  delete process.env.OPENROUTER_MODEL;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.OPENROUTER_API_KEY;
});

test("a strategy that only lends still gets a real choice", () => {
  const lend = [plan(0, 0.25), plan(0, 0.24), plan(0, 0.23)];
  assert.deepEqual(shortlist(lend, 2), lend.slice(0, 2));
});

test("the model gets one plan of each shape, best first", () => {
  const list = shortlist([plan(4_000, 0.3), plan(4_000, 0.29), plan(0, 0.2), plan(500, 0.1)], 2);
  assert.deepEqual(
    list.map((c) => c.apr),
    [0.3, 0.2],
  );
});

test("the model's choice and its reason are used", async () => {
  answer({ candidate: 2, note: "Less debt for nearly the same return." });
  const options = [plan(4_000, 0.3), plan(0, 0.29)];
  const pick = await advise(market(), { ...LEND, maxLtvBps: 4_000, trading: null }, options, null);
  assert.equal(pick?.plan, options[1]?.plan);
  assert.equal(pick?.by, "anthropic/claude-opus-5.6");
});

test("a bad answer or an error leaves the optimiser in charge", async () => {
  const ask = () => advise(market(), LEND, [plan(0, 0.2)], null);
  answer({ candidate: 9, note: "Not on the list." });
  assert.equal(await ask(), null);
  answer({ candidate: 1, note: "x".repeat(601) });
  assert.equal(await ask(), null);
  answer({ note: "No choice." });
  assert.equal(await ask(), null);
  answer({ candidate: 1, note: "Fine." }, 402);
  assert.equal(await ask(), null);
});

test("the model is asked only when moving is worth it and allowed", async () => {
  answer({ candidate: 1, note: "Pool A pays more." });
  const now = 10_000;
  assert.equal((await review(strategy([7_000, 3_000]), market(), now)).action, "hold");
  assert.equal((await review(strategy([3_000, 7_000], now), market(), now)).action, "wait");
  assert.equal(calls.length, 0);
  const move = await review(strategy([3_000, 7_000]), market(), now);
  assert.equal(move.action, "rebalance");
  assert.equal(move.decision?.evidence.by, "anthropic/claude-opus-5.6");
  assert.equal(calls.length, 1);
});

test("without a usable answer, the optimiser picks the best plan that clears its hurdle", async () => {
  answer({ candidate: 99, note: "Not on the list." });
  const trading = { minLiquidityBps: 0, maxLiquidityBps: 2_000, maxGapBps: 500, arbitrage: false };
  const exchange = {
    address: "X",
    name: "X",
    base: 100_000,
    quote: 1_000_000,
    fee: 0.003,
    feeApr: 0.05,
  };
  const live = {
    ...market(),
    exchanges: [exchange, { ...exchange, address: "Y", name: "Y", feeApr: 0 }],
  };
  const current = strategy([6_500, 3_500]);
  const s = {
    ...current,
    asset: XLM.address,
    exchanges: ["X", "Y"],
    limits: { ...LEND, trading },
    plan: { ...current.plan, liquidityBps: [0, 0] },
  };
  const adjusted = withoutPosition(live, positionOf(s));
  const ranking = rank(adjusted, s.limits, s.value);
  const best = ranking[0];
  const lend = ranking.find((c) => c.plan.liquidityBps.every((w) => w === 0));
  const now = expectedApr(adjusted, s.plan, s.value);
  assert.ok(best && lend && now !== null);
  assert.ok(best.plan.liquidityBps.some((w) => w > 0));
  assert.ok(best.apr - now < hurdle(s.plan, best.plan));
  assert.ok(lend.apr - now >= hurdle(s.plan, lend.plan));

  const move = await review(s, live, 10_000);
  assert.equal(calls.length, 1);
  assert.equal(move.action, "rebalance");
  assert.deepEqual(move.decision?.plan, lend.plan);
  assert.equal(move.decision?.note, explain(adjusted, lend));
  assert.equal(move.decision?.evidence.by, "optimiser");
  assert.equal(move.next, lend.apr);
});

test("a trade the contract refuses is not put to the model, but lending still is", async () => {
  const trading = { minLiquidityBps: 0, maxLiquidityBps: 6_000, maxGapBps: 500, arbitrage: false };
  const exchange = (address: string) => ({
    address,
    name: address,
    base: 1_000_000,
    quote: 10_000_000,
    fee: 0.003,
    feeApr: 5,
  });
  const live = { ...market(), exchanges: [exchange("X"), exchange("Y")] };
  const at = (weightsBps: number[]) => {
    const current = strategy(weightsBps);
    return {
      ...current,
      asset: XLM.address,
      exchanges: ["X", "Y"],
      limits: { ...LEND, trading },
      plan: { ...current.plan, liquidityBps: [0, 0] },
    };
  };
  answer({ candidate: 1, note: "Best on the list." });
  const trades = (r: { decision: { plan: { liquidityBps: number[] } } | null }) =>
    r.decision?.plan.liquidityBps.some((w) => w > 0);

  const allowed = await review(at([3_000, 7_000]), live, 10_000, async () => true);
  assert.deepEqual([allowed.action, trades(allowed)], ["rebalance", true]);
  const refused = await review(at([3_000, 7_000]), live, 10_000, async () => false);
  assert.deepEqual([refused.action, trades(refused)], ["rebalance", false]);

  const asked = calls.length;
  const stuck = await review(at([7_000, 3_000]), live, 10_000, async () => false);
  assert.equal(stuck.action, "wait");
  assert.equal(calls.length, asked);
});

const RECIPE = {
  name: "Steady Tide",
  asset: "USDC",
  maxPoolPercent: 70,
  maxBorrowPercent: 40,
  minLiquidityPercent: 34,
  maxLiquidityPercent: 500,
  arbitrage: true,
  feePercent: 90,
};

test("whatever the model drafts ends up inside the allowed ranges", async () => {
  answer({ reply: "Here it is.", recipe: RECIPE });
  const { recipe } = await draft([{ role: "user", content: "Some of everything" }], market());
  assert.deepEqual(recipe, {
    ...RECIPE,
    maxBorrowPercent: 0,
    minLiquidityPercent: 30,
    maxLiquidityPercent: 80,
    feePercent: 30,
  });
});

test("the builder can answer without a recipe", async () => {
  answer({ reply: "Which coin do you hold?", recipe: null });
  const said = await draft([{ role: "user", content: "Hello" }], market());
  assert.deepEqual(said, { reply: "Which coin do you hold?", recipe: null });
});

test("a pool that grew over its limit is put back to plan, without asking the model", async () => {
  answer({ candidate: 1, note: "Not needed." });
  // The plan says 70/30, but profit from price gaps all went into the first pool.
  const grown = { ...strategy([7_000, 3_000]), supplied: [97, 3] };
  const back = await review(grown, market(), 10_000, async () => true);
  assert.equal(back.action, "rebalance");
  assert.deepEqual(back.decision?.plan, grown.plan);
  assert.match(back.decision?.note ?? "", /held 97% of the money, and the rules allow 70%/);
  assert.ok(new TextEncoder().encode(back.decision?.note).length <= 600);
  assert.equal(back.decision?.evidence.by, "optimiser");
  assert.equal(calls.length, 0);

  const paused = { ...grown, lastRebalance: 10_000 };
  assert.equal((await review(paused, market(), 10_000, async () => true)).action, "wait");
  assert.equal((await review(grown, market(), 10_000, async () => false)).action, "wait");
  // Interest alone moves the shares a little. That is not worth a transaction.
  assert.equal(overCap({ ...grown, supplied: [71, 29] }), null);
});

test("moving into liquidity has to earn back what trading costs", () => {
  const lend = { weightsBps: [7_000, 3_000], liquidityBps: [0, 0], carry: null };
  const mixed = { weightsBps: [5_000, 0], liquidityBps: [5_000, 0], carry: null };
  assert.ok(hurdle(lend, mixed) > 10 * hurdle(lend, { ...lend, weightsBps: [3_000, 7_000] }));
});

test("arbitrage is only for strategies that allow it, and stays small", async () => {
  const exchange = (address: string, base: number) => ({
    address,
    name: address,
    base,
    quote: 100_000,
    fee: 0.003,
    feeApr: 0,
  });
  // Seen from XLM. XLM costs more dollars on the first exchange.
  const live = { ...market(), exchanges: [exchange("X", 800_000), exchange("Y", 1_000_000)] };
  const trading = { minLiquidityBps: 0, maxLiquidityBps: 0, maxGapBps: 500, arbitrage: true };
  const s = { ...strategy([7_000, 3_000]), exchanges: ["X", "Y"] };
  assert.equal(await chance(s, live), null);
  const found = await chance({ ...s, limits: { ...LEND, trading } }, live);
  assert.ok(found && found.profit > 0 && found.amount <= 5.001);
});

test("a long list is covered in turns, and nobody is left out", () => {
  const all = Array.from({ length: 14 }, (_, i) => i);
  const rounds = [100, 101, 102].map((round) => inTurn(all, { round, most: 6 }));
  assert.ok(rounds.every((r) => r.length <= 6));
  assert.deepEqual(
    rounds.flat().sort((a, b) => a - b),
    all,
  );
  assert.deepEqual(inTurn([1, 2], { round: 7, most: 6 }), [1, 2]);
  assert.deepEqual(inTurn([], { round: 7, most: 6 }), []);
});
