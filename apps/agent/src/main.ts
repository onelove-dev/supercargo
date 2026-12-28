import { parseArgs } from "node:util";
import {
  borrowApr,
  buildExit,
  buildJoin,
  checkpoint,
  explorerUrl,
  fromUnits,
  getHolding,
  getStrategy,
  observe,
  perform,
  supplyApr,
  type Terms,
  toUnits,
  utilisation,
  venueName,
} from "@supercargo/sdk";
import { loadSigner } from "./keys.ts";
import { launch, mine, rebalance, review } from "./steward.ts";

const HELP = `Usage: pnpm agent <command>

  observe                 Show live rates in every lending pool
  launch [options]        Publish a strategy and make the first deposit
      --name <text>       Name people will see
      --style <style>     "lend", or "carry" to also borrow (default: carry)
      --bond <xlm>        First deposit (default: 100)
      --fee <percent>     Your share of profit, up to 30 (default: 10)
  run [options]           Look after every strategy this key operates
      --once              Do one round and stop
      --minutes <n>       Pause between rounds (default: 10)
  demo                    Publish, join and leave a strategy with test accounts
`;

/** Seconds between points in the track record. The contract keeps one per half hour. */
const CHECKPOINT_EVERY = 1_800;

const percent = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(2)}%`);
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    style: { type: "string", default: "carry" },
    bond: { type: "string", default: "100" },
    fee: { type: "string", default: "10" },
    once: { type: "boolean", default: false },
    minutes: { type: "string", default: "10" },
  },
});

function terms(name: string, style = values.style): Terms {
  if (style !== "lend" && style !== "carry") throw new Error(`Unknown style: ${style}`);
  return {
    name,
    limits: { maxWeightBps: 7_000, maxLtvBps: style === "carry" ? 4_000 : 0 },
    creatorFeeBps: Math.round(Number(values.fee) * 100),
    minDeposit: 1,
    cooldown: 600,
  };
}

async function showMarket() {
  const market = await observe();
  console.table(
    market.venues.map((v) => ({
      venue: v.name,
      "XLM lending": percent(supplyApr(v.base)),
      "XLM used": percent(utilisation(v.base)),
      "USDC lending": percent(supplyApr(v.quote)),
      "USDC borrowing": percent(borrowApr(v.quote)),
      "USDC used": percent(utilisation(v.quote)),
    })),
  );
}

async function publish(name: string, bond: number, style?: string) {
  const signer = await loadSigner();
  const { result: id, hash } = await launch(terms(name, style), bond, signer);
  log(`Published ${name}: ${id}`);
  log(explorerUrl("tx", hash));
  return id;
}

async function tend() {
  const signer = await loadSigner();
  for (const strategy of await mine(signer)) {
    const r = await review(strategy);
    log(`${strategy.name}: earning ${percent(r.now)}, best plan ${percent(r.next)}, ${r.action}`);
    if (r.action !== "rebalance") {
      const recorded = strategy.history.at(-1)?.time ?? 0;
      if (Date.now() / 1000 - recorded >= CHECKPOINT_EVERY) await checkpoint(strategy.id, signer);
      continue;
    }
    const { hash } = await rebalance(r, signer);
    log(r.decision.note);
    log(explorerUrl("tx", hash));
  }
}

async function run() {
  const pause = Number(values.minutes) * 60_000;
  for (;;) {
    try {
      await tend();
    } catch (error) {
      if (values.once) throw error;
      log("Will try again:", (error as Error).message);
    }
    if (values.once) return;
    await new Promise((done) => setTimeout(done, pause));
  }
}

async function demo() {
  await showMarket();
  const id = await publish(values.name ?? "Demo Carry", 100);
  const strategy = await getStrategy(id);
  strategy.plan.weightsBps.forEach((w, i) => {
    log(`  ${w / 100}% in ${venueName(strategy.venues[i] ?? "")}`);
  });

  const member = await loadSigner("member");
  const joined = await perform(() => buildJoin(strategy, member.publicKey, toUnits(50), member));
  log("A second account joined with 50 XLM", explorerUrl("tx", joined.hash));

  const after = await getStrategy(id);
  log(`The strategy holds ${after.value.toFixed(4)} XLM from ${after.members} members`);

  const holding = await getHolding(after, member.publicKey);
  const left = await perform(() => buildExit(after, member.publicKey, holding.sharesRaw, member));
  const { base, quote } = left.result;
  log(`It left with ${fromUnits(base)} XLM and ${fromUnits(quote)} USDC`);
  log(explorerUrl("tx", left.hash));
}

const commands: Record<string, () => Promise<unknown>> = {
  observe: showMarket,
  launch: () => publish(values.name ?? "Steady Carry", Number(values.bond)),
  run,
  demo,
};

const command = commands[positionals[0] ?? ""];
if (command) await command();
else console.log(HELP);
