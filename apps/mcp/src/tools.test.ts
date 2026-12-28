import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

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
