import { parseArgs } from "node:util";
import {
  type AssetInfo,
  borrowApr,
  buildExit,
  buildJoin,
  ensureTestUsdc,
  explorerUrl,
  fromUnits,
  getHolding,
  getStrategy,
  limitsOf,
  observe,
  otherAsset,
  perform,
  type Signer,
  STYLES,
  type Style,
  supplyApr,
  type Terms,
  TestUsdcSoldOut,
  toUnits,
  USDC,
  utilisation,
  venueName,
  XLM,
} from "@supercargo/sdk";
import { loadSigner } from "./keys.ts";
import { launch, tend } from "./steward.ts";

const HELP = `Usage: pnpm agent <command>

  observe                 Show live rates in every lending pool
  launch [options]        Publish a strategy and make the first deposit
      --name <text>       Name people will see
      --style <style>     "lend", "carry" to also borrow, "liquidity" to also provide it
                          on exchanges, or "arbitrage" (default: carry)
      --asset <asset>     What people deposit, "usdc" or "xlm" (default: usdc)
      --bond <amount>     First deposit, in that asset (default: 20)
      --fee <percent>     Your share of profit, up to 30 (default: 10)
  run [options]           Look after every strategy this key operates
      --once              Do one round and stop
      --minutes <n>       Pause between rounds (default: 10)
  demo                    Publish, join and leave a strategy with test accounts
`;

const percent = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(2)}%`);
const log = (...parts: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...parts);

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    style: { type: "string", default: "carry" },
    asset: { type: "string" },
    bond: { type: "string", default: "20" },
    fee: { type: "string", default: "10" },
    once: { type: "boolean", default: false },
    minutes: { type: "string", default: "10" },
  },
});

function chosenAsset() {
  const asset = values.asset ?? "usdc";
  if (asset !== "usdc" && asset !== "xlm") {
    throw new Error(`Unknown asset: ${asset}`);
  }
  return asset === "usdc" ? USDC : XLM;
}

function terms(name: string, asset: AssetInfo): Terms {
  const style = values.style;
  if (!style || !(style in STYLES)) throw new Error(`Unknown style: ${style}`);
  return {
    name,
    asset: asset.address,
    limits: limitsOf(STYLES[style as Style]),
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

async function publish(name: string, bond: number, asset: AssetInfo, signer: Signer) {
  const { result: id, hash } = await launch(terms(name, asset), bond, signer);
  log(`Published ${name}: ${id}`);
  log(explorerUrl("tx", hash));
  return id;
}

async function run() {
  const pause = Number(values.minutes) * 60_000;
  const signer = await loadSigner();
  for (;;) {
    try {
      await tend(signer, log);
    } catch (error) {
      if (values.once) throw error;
      log("Will try again:", (error as Error).message);
    }
    if (values.once) return;
    await new Promise((done) => setTimeout(done, pause));
  }
}

async function demo() {
  let asset = chosenAsset();
  await showMarket();
  const signer = await loadSigner();
  const member = await loadSigner("member");
  const bond = 20;
  const deposit = 10;
  if (asset === USDC) {
    try {
      await ensureTestUsdc(signer, bond);
      await ensureTestUsdc(member, deposit);
    } catch (error) {
      if (values.asset !== undefined || !(error instanceof TestUsdcSoldOut)) throw error;
      log("Test USDC is sold out. Using XLM for the demo.");
      asset = XLM;
    }
  }
  const id = await publish(values.name ?? "Demo Carry", bond, asset, signer);
  const strategy = await getStrategy(id);
  strategy.plan.weightsBps.forEach((w, i) => {
    log(`  ${w / 100}% in ${venueName(strategy.venues[i] ?? "")}`);
  });

  const { symbol } = asset;
  const joined = await perform(() =>
    buildJoin(strategy, member.publicKey, toUnits(deposit), member),
  );
  log(`A second account joined with ${deposit} ${symbol}`, explorerUrl("tx", joined.hash));

  const after = await getStrategy(id);
  log(`The strategy holds ${after.value.toFixed(4)} ${symbol} from ${after.members} members`);

  const holding = await getHolding(after, member.publicKey);
  const left = await perform(() => buildExit(after, member.publicKey, holding.sharesRaw, member));
  const { base, quote } = left.result;
  log(
    `It left with ${fromUnits(base)} ${symbol} and ${fromUnits(quote)} ${otherAsset(strategy.asset).symbol}`,
  );
  log(explorerUrl("tx", left.hash));
}

const commands: Record<string, () => Promise<unknown>> = {
  observe: showMarket,
  launch: async () => {
    const signer = await loadSigner();
    const asset = chosenAsset();
    const bond = Number(values.bond);
    if (asset === USDC) await ensureTestUsdc(signer, bond);
    return publish(values.name ?? "Steady Carry", bond, asset, signer);
  },
  run,
  demo,
};

const command = commands[positionals[0] ?? ""];
if (command) await command();
else console.log(HELP);
