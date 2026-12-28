import assert from "node:assert/strict";
import { test } from "node:test";
import { fromUnits, toUnits } from "./amount.ts";
import { decide, decodeEvidence, encodeEvidence, replay } from "./decision.ts";
import { market, reserve } from "./fixtures.ts";
import { borrowApr, supplyApr } from "./market.ts";
import { expectedApr, rank, withoutPosition } from "./optimise.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const LEND = { maxWeightBps: 7_000, maxLtvBps: 0 };
const CARRY = { maxWeightBps: 7_000, maxLtvBps: 4_000 };

test("interest follows the three parts of the curve", () => {
  near(borrowApr(reserve({ borrowed: 250_000 })), 0.03);
  near(borrowApr(reserve({ borrowed: 500_000 })), 0.05);
  near(borrowApr(reserve({ borrowed: 725_000 })), 0.15);
  near(borrowApr(reserve({ borrowed: 1_000_000 })), 1.25);
  near(borrowApr(reserve({ borrowed: 975_000, modifier: 2 })), 1);
  near(supplyApr(reserve()), 0.05 * 0.5 * 0.9);
});

test("the best lending plan fills the better pool up to the limit", () => {
  const best = rank(market(), LEND, 100)[0];
  assert.deepEqual(best?.plan, { weightsBps: [3_000, 7_000], carry: null });
});

test("a plan never breaks its limits", () => {
  for (const { plan } of rank(market(), CARRY, 100)) {
    assert.equal(
      plan.weightsBps.reduce((a, b) => a + b),
      10_000,
    );
    assert.ok(Math.max(...plan.weightsBps) <= CARRY.maxWeightBps);
    assert.ok((plan.carry?.ltvBps ?? 0) <= CARRY.maxLtvBps);
  }
});

test("a carry is used only when lending pays more than borrowing", () => {
  const cheap = reserve({ borrowed: 100_000 });
  const rich = reserve({ borrowed: 900_000, modifier: 3 });
  const venues = (a = cheap, b = rich) => [
    { address: "A", name: "A", status: 0, base: reserve(), quote: a },
    { address: "B", name: "B", status: 0, base: reserve(), quote: b },
  ];
  const best = rank(market({ venues: venues() }), CARRY, 100)[0];
  assert.deepEqual(best?.plan.carry, { borrowFrom: 0, lendTo: 1, ltvBps: 4_000 });
  const flat = rank(market({ venues: venues(cheap, cheap) }), CARRY, 100)[0];
  assert.equal(flat?.plan.carry, null);
});

test("a large deposit is worth less than a small one, because it moves rates", () => {
  const plan = { weightsBps: [5_000, 5_000], carry: null };
  const small = expectedApr(market(), plan, 100) ?? 0;
  const large = expectedApr(market(), plan, 1_000_000) ?? 0;
  assert.ok(large < small);
});

test("a pool that allows no borrowing cannot fund a carry", () => {
  const frozen = market();
  for (const v of frozen.venues) v.status = 2;
  assert.ok(rank(frozen, CARRY, 100).every((c) => c.plan.carry === null));
});

test("a strategy does not count its own money as somebody else's", () => {
  const carry = { borrowFrom: 0, lendTo: 1, ltvBps: 1_000 };
  const own = { supplied: [100, 200], debt: 10, lent: 11, carry };
  const [a, b] = withoutPosition(market(), own).venues;
  assert.equal(a?.base.supplied, 999_900);
  assert.equal(b?.base.supplied, 999_800);
  assert.equal(a?.quote.borrowed, 499_990);
  assert.equal(b?.quote.supplied, 999_989);
});

test("a decision survives the trip on chain and can be run again", () => {
  const { plan, evidence, note } = decide(market(), CARRY, 250);
  const stored = decodeEvidence(encodeEvidence(evidence));
  assert.ok(stored && note.length <= 600);
  const result = replay(plan, stored);
  assert.equal(result.rank, 1);
  assert.equal(result.matches, true);
});

test("a replay exposes a claimed return that the market did not offer", () => {
  const { plan, evidence } = decide(market(), CARRY, 250);
  assert.equal(replay(plan, { ...evidence, apr: evidence.apr + 0.01 }).matches, false);
});

test("a model cannot pick a plan outside the limits", () => {
  const plan = { weightsBps: [0, 10_000], carry: null };
  assert.throws(() => decide(market(), LEND, 100, { plan, note: "", by: "model" }));
});

test("evidence that is not ours is ignored", () => {
  assert.equal(decodeEvidence(new TextEncoder().encode("hello")), null);
  assert.equal(decodeEvidence(new Uint8Array()), null);
});

test("amounts convert exactly", () => {
  assert.equal(toUnits("1.0000001"), 10_000_001n);
  assert.equal(toUnits(25), 250_000_000n);
  assert.equal(fromUnits(5_000_000n), 0.5);
  assert.throws(() => toUnits("-1"));
  assert.throws(() => toUnits("1.00000001"));
});
