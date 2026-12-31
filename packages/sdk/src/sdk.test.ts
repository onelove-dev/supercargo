import assert from "node:assert/strict";
import { test } from "node:test";
import { fromUnits, toUnits } from "./amount.ts";
import { findArbitrage, roundTrip } from "./arbitrage.ts";
import { USDC } from "./config.ts";
import { decide, decodeEvidence, encodeEvidence, pricesDisputed, replay } from "./decision.ts";
import { market, reserve } from "./fixtures.ts";
import { borrowApr, dollarPrice, flip, fromReading, marketFor, supplyApr } from "./market.ts";
import { expectedApr, rank, withoutPosition } from "./optimise.ts";
import { assessRisk } from "./risk.ts";
import { patiently } from "./rpc.ts";
import { fromRawSafety, operatorAt } from "./strategies.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const LEND = { maxWeightBps: 7_000, maxLtvBps: 0, trading: null };
const CARRY = { maxWeightBps: 7_000, maxLtvBps: 4_000, trading: null };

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
  assert.deepEqual(best?.plan, { weightsBps: [3_000, 7_000], liquidityBps: [], carry: null });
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
  const plan = { weightsBps: [5_000, 5_000], liquidityBps: [], carry: null };
  const small = expectedApr(market(), plan, 100) ?? 0;
  const large = expectedApr(market(), plan, 1_000_000) ?? 0;
  assert.ok(large < small);
});

test("a pool with a warning status gets no money, and the rest stays idle", () => {
  const troubled = market();
  if (troubled.venues[1]) troubled.venues[1].status = 3;
  const plans = rank(troubled, CARRY, 100).map((c) => c.plan);
  assert.deepEqual(plans, [{ weightsBps: [7_000, 0], liquidityBps: [], carry: null }]);
});

test("with every pool in trouble, everything stays idle", () => {
  const closed = market();
  for (const v of closed.venues) v.status = 2;
  const best = rank(closed, CARRY, 100);
  assert.deepEqual(best, [{ plan: { weightsBps: [0, 0], liquidityBps: [], carry: null }, apr: 0 }]);
});

test("a market can face either asset", () => {
  const dollars = marketFor(market(), { asset: "USDC", venues: ["B", "A"] });
  assert.deepEqual([dollars.base, dollars.quote], ["USDC", "XLM"]);
  assert.deepEqual([dollars.basePrice, dollars.quotePrice], [1, 0.4]);
  assert.equal(dollars.venues[0]?.address, "B");
  assert.deepEqual(flip(flip(market())), market());
  assert.throws(() => marketFor(market(), { asset: "EURC" }));
});

test("risk follows the rules, the debt and how easily money can leave", () => {
  const plan = { weightsBps: [5_000, 5_000], liquidityBps: [], carry: null };
  assert.equal(assessRisk(market(), LEND, plan).level, "Lower");
  assert.equal(assessRisk(market(), CARRY, plan).level, "Medium");
  const tight = market();
  if (tight.venues[0]) tight.venues[0].base.borrowed = 950_000;
  assert.equal(assessRisk(tight, LEND, plan).level, "Medium");
  assert.equal(assessRisk(tight, CARRY, plan).level, "Higher");
  const borrowed = { ...plan, carry: { borrowFrom: 0, lendTo: 1, ltvBps: 4_000 } };
  // 0.9 x 0.95 / 0.4 is 2.14, so the loan can grow by 114%.
  assert.ok(assessRisk(market(), CARRY, borrowed).reasons.some((r) => r.includes("114%")));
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

/** What the contract stores for the market in the fixtures. */
function reading() {
  const raw = (r: ReturnType<typeof reserve>) => ({
    supplied: BigInt(r.supplied * 1e7),
    borrowed: BigInt(r.borrowed * 1e7),
    ir_mod: BigInt(r.modifier * 1e7),
    target: r.target * 1e7,
    max_util: r.maxUtil * 1e7,
    curve: r.curve.map((x) => x * 1e7),
    c_factor: r.collateralFactor * 1e7,
    l_factor: r.liabilityFactor * 1e7,
  });
  return {
    value: 250n * 10_000_000n,
    base_price: 4_000_000n,
    quote_price: 10_000_000n,
    rate: 2_500_000_000_000n,
    markets: [],
    venues: market().venues.map((v) => ({
      status: v.status,
      take: v.base.take * 1e7,
      reserves: [raw(v.base), raw(v.quote)],
    })),
  };
}
const PAIR = { asset: "XLM", quote: "USDC", venues: ["A", "B"], exchanges: [] };

test("a decision can be run again on what the contract saw", () => {
  const { plan, evidence, note } = decide(market(), CARRY, 250);
  const stored = decodeEvidence(encodeEvidence(evidence));
  assert.ok(stored && note.length <= 600);
  const seen = { market: fromReading(reading(), PAIR, 1), limits: CARRY, amount: 250 };
  const result = replay(plan, seen, stored.apr);
  assert.equal(result.rank, 1);
  assert.equal(result.matches, true);
});

test("a claim that does not fit what the contract saw is exposed", () => {
  const { plan, evidence } = decide(market(), CARRY, 250);
  const seen = { market: fromReading(reading(), PAIR, 1), limits: CARRY, amount: 250 };
  assert.equal(replay(plan, seen, evidence.apr + 0.01).matches, false);
  const broken = { weightsBps: [10_000, 0], liquidityBps: [], carry: null };
  assert.equal(replay(broken, seen, evidence.apr).rank, 0);
});

test("a model cannot pick a plan outside the limits", () => {
  const plan = { weightsBps: [0, 10_000], liquidityBps: [], carry: null };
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

test("a busy server is asked again, but a real error is not repeated", async () => {
  let asked = 0;
  const busyTwice = async () => {
    asked += 1;
    // The Stellar SDK throws the server's plain error object, not an Error.
    if (asked < 3) throw { code: -32_603, message: "preflight queue full; retry later" };
    return "ready";
  };
  assert.equal(await patiently(busyTwice, [0, 0, 0]), "ready");
  assert.equal(asked, 3);

  asked = 0;
  const refused = async () => {
    asked += 1;
    throw new Error("Error(Contract, #5)");
  };
  await assert.rejects(patiently(refused, [0, 0, 0]), /#5/);
  assert.equal(asked, 1);
});

const exchange = (address: string, base: number, quote: number, feeApr = 0) => ({
  address,
  name: address,
  base,
  quote,
  fee: 0.003,
  feeApr,
});
/** The reference says 2.5 base per quote. */
const trading = (...exchanges: ReturnType<typeof exchange>[]) => market({ exchanges });
const MIXED = {
  maxWeightBps: 7_000,
  maxLtvBps: 0,
  trading: { minLiquidityBps: 3_000, maxLiquidityBps: 6_000, maxGapBps: 500, arbitrage: true },
};

test("liquidity stays inside the creator's bounds", () => {
  const plans = rank(
    trading(exchange("X", 25_000, 10_000), exchange("Y", 25_000, 10_000)),
    MIXED,
    10,
  );
  assert.ok(plans.length > 0);
  for (const { plan } of plans) {
    const traded = plan.liquidityBps.reduce((a, b) => a + b);
    assert.ok(traded >= 3_000 && traded <= 6_000);
    assert.equal(traded + plan.weightsBps.reduce((a, b) => a + b), 10_000);
  }
});

test("no liquidity goes to an exchange with a disputed price", () => {
  const off = exchange("Z", 35_000, 10_000, 0.9);
  const seen = trading(exchange("X", 25_000, 10_000), exchange("Y", 25_500, 10_000), off);
  assert.ok(rank(seen, MIXED, 10).every(({ plan }) => plan.liquidityBps[2] === 0));
  // One pool alone cannot vouch for a price.
  assert.equal(rank(trading(exchange("X", 25_000, 10_000), off), MIXED, 10).length, 0);
});

test("with disputed prices, the error says why and what to do instead", () => {
  const far = trading(exchange("X", 75_000, 10_000), exchange("Y", 95_000, 10_000));
  assert.throws(() => decide(far, MIXED, 10), /at least 30%. Set the least liquidity to 0%/);
  const relaxed = { ...MIXED, trading: { ...MIXED.trading, minLiquidityBps: 0 } };
  assert.ok(pricesDisputed(far, relaxed));
  assert.ok(decide(far, relaxed, 10).plan.liquidityBps.every((w) => w === 0));
});

test("arbitrage finds the most profitable size", () => {
  const seen = trading(exchange("X", 25_000, 10_000), exchange("Y", 35_000, 10_000));
  const found = findArbitrage(seen, 1_000_000);
  assert.ok(found && found.buy === 0 && found.sell === 1);
  const [x, y] = seen.exchanges as [ReturnType<typeof exchange>, ReturnType<typeof exchange>];
  for (const other of [found.amount * 0.9, found.amount * 1.1]) {
    assert.ok(roundTrip(other, x, y) < found.profit);
  }
  assert.ok((findArbitrage(seen, 10)?.amount ?? 0) <= 10);
  // The fees eat a small difference.
  assert.equal(
    findArbitrage(trading(exchange("X", 25_000, 10_000), exchange("Y", 25_050, 10_000)), 100),
    null,
  );
});

test("dollar values use the reference price, not the pools' own oracle", () => {
  near(dollarPrice(market({ basePrice: 0.42, rate: 10 })), 0.1);
  near(dollarPrice(market({ base: USDC.address, quote: "XLM", rate: 0.1 })), 1);
  near(dollarPrice(market({ basePrice: 0.42, rate: 0 })), 0.42);
});

test("a named operator takes over only when its time has come", () => {
  const next = { operator: "NEW", from: 1_000n };
  assert.equal(operatorAt("OLD", undefined, 5_000), "OLD");
  assert.equal(operatorAt("OLD", next, 999), "OLD");
  assert.equal(operatorAt("OLD", next, 1_000), "NEW");
});

test("losses read as fractions, and a change of operator only if there is one", () => {
  const raw = {
    recent_loss_ppm: 2_500,
    max_recent_loss_ppm: 10_000,
    total_loss_ppm: 40_000,
    max_total_loss_ppm: 100_000,
    next_operator: undefined,
    takes_over_at: 0n,
  };
  assert.deepEqual(fromRawSafety(raw), {
    recentLoss: 0.0025,
    maxRecentLoss: 0.01,
    totalLoss: 0.04,
    maxTotalLoss: 0.1,
    next: null,
  });
  const coming = fromRawSafety({ ...raw, next_operator: "NEW", takes_over_at: 5n });
  assert.deepEqual(coming.next, { operator: "NEW", from: 5 });
});
