import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Keypair } from "@stellar/stellar-sdk";
import { fundTestAccount } from "@supercargo/sdk";

// Runs the real server against testnet. It holds no key, so it cannot spend.
const client = new Client({ name: "test", version: "0" });
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as { text: string }[];
  return { value: JSON.parse(content?.text ?? "null"), isError: result.isError === true };
};

before(async () => {
  const env = { ...process.env, MCP_SECRET: "" } as Record<string, string>;
  const command = { command: process.execPath, args: ["src/stdio.ts"], env };
  await client.connect(new StdioClientTransport(command));
});
after(() => client.close());

test("an agent can find, inspect and check a strategy", async () => {
  const { value: list } = await call("list_strategies");
  assert.ok(list.length > 0);
  const { value: one } = await call("get_strategy", { strategy: list[0].id });
  assert.equal(one.name, list[0].name);
  const { value: check } = await call("check_decision", { strategy: list[0].id, index: 0 });
  assert.equal(check.claimMatches, true);
});

test("joining without a key returns an unsigned transaction", async () => {
  const { value: list } = await call("list_strategies");
  const { value: full } = await call("get_strategy", { strategy: list[0].id });
  const { value } = await call("join_strategy", {
    strategy: list[0].id,
    amount: 5,
    account: full.creator,
  });
  assert.match(value.unsignedTransactionXdr, /^AAAA/);
  assert.match(value.next, /Not sent yet/);
});

test("the example on the website holds up: both decisions of Second Mate replay", async () => {
  const { value: list } = await call("list_strategies");
  const strategy = list.find((s: { name: string }) => s.name === "Second Mate").id;
  const { value: full } = await call("get_strategy", { strategy });
  const last = full.decisions.slice(0, 2);
  assert.equal(last.length, 2);
  for (const { index } of last) {
    const { value: check } = await call("check_decision", { strategy, index });
    assert.equal(check.claimMatches, true);
  }
});

test("an account without the money hears what it lacks, and how to get it", async () => {
  const { value: list } = await call("list_strategies");
  const taking = (asset: string) =>
    list.find((s: { asset: string; open: boolean }) => s.asset === asset && s.open).id;
  const join = (account: string, asset: string, amount: number) =>
    call("join_strategy", { strategy: taking(asset), amount, account });

  const nobody = Keypair.random().publicKey();
  const draft = { asset: "XLM", style: "lend", amount: 5, name: "Test" };
  for (const { value, isError } of [
    await join(nobody, "USDC", 5),
    await call("publish_strategy", { ...draft, creator: nobody }),
  ]) {
    assert.equal(isError, true);
    assert.match(value.error, /has no funds.*friendbot/);
  }

  const newcomer = Keypair.random().publicKey();
  await fundTestAccount(newcomer);
  assert.match((await join(newcomer, "USDC", 5)).value.error, /has no USDC.*\/app\/strategy\/C/);
  assert.match((await join(newcomer, "XLM", 20_000)).value.error, /can spend .* this needs 20000/);
  assert.match((await join(newcomer, "XLM", 9_999)).value.error, /network fees/);
  assert.match((await join(newcomer, "XLM", 5)).value.unsignedTransactionXdr, /^AAAA/);
});

test("publishing hands the strategy to the hosted agent unless told otherwise", async () => {
  const creator = Keypair.random().publicKey();
  await fundTestAccount(creator);
  const draft = { asset: "XLM", style: "lend", amount: 5, name: "Test", creator };
  assert.match((await call("publish_strategy", draft)).value.willDo, /run by Supercargo's hosted/);
  const own = await call("publish_strategy", { ...draft, operator: creator });
  assert.match(own.value.willDo, new RegExp(`run by ${creator}`));
});

test("a contract that Supercargo did not deploy is refused", async () => {
  const strategy = "CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI";
  const { value, isError } = await call("get_strategy", { strategy });
  assert.equal(isError, true);
  assert.match(value.error, /not a Supercargo strategy/);
});

test("the server refuses to start with a spending limit it cannot read", () => {
  for (const MAX_SPEND_USD of ["$20", "20 USD", "0", "-5", "Infinity"]) {
    const env = { ...process.env, MCP_SECRET: "", MAX_SPEND_USD };
    const run = spawnSync(process.execPath, ["src/stdio.ts"], { env, input: "", timeout: 20_000 });
    assert.equal(run.status, 1, MAX_SPEND_USD);
    assert.match(String(run.stderr), /MAX_SPEND_USD must be a number/);
  }
});
