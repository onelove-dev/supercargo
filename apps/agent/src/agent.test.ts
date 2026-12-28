import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { type Candidate, type Market, type Strategy, USDC, XLM } from "@supercargo/sdk";
import { advise, shortlist } from "./advisor.ts";
import { review } from "./steward.ts";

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
    venues: [venue("A", 850_000), venue("B", 100_000)],
  };
};
const LEND = { maxWeightBps: 7_000, maxLtvBps: 0, trading: null };
const strategy = (weightsBps: number[], lastRebalance = 0) =>
  ({
    asset: USDC.address,
    quote: null,
    venues: ["A", "B"],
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
  assert.equal(move.decision.evidence.by, "anthropic/claude-opus-5.6");
  assert.equal(calls.length, 1);
});
