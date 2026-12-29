/**
 * Upload the built strategy code and use it for every strategy published from
 * now on. Strategies that exist keep the code they have.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { contract, Operation } from "@stellar/stellar-sdk";
import { REGISTRY } from "../src/config.ts";
import { registrySpec } from "../src/generated/specs.ts";
import { view } from "../src/rpc.ts";
import { record, submit, wasm } from "./deployer.ts";

const code = createHash("sha256").update(wasm("strategy")).digest();
const current = await view<Record<string, unknown>>(REGISTRY, "settings");
await submit(Operation.uploadContractWasm({ wasm: wasm("strategy") }));
const { hash } = await submit(
  Operation.invokeContractFunction({
    contract: REGISTRY,
    function: "set_settings",
    args: new contract.Spec(registrySpec).funcArgsToScVals("set_settings", {
      settings: { ...current, strategy_code: code },
    }),
  }),
);
const deployment = {
  ...JSON.parse(readFileSync(record, "utf8")),
  strategyCode: code.toString("hex"),
  upgrade: hash,
};
writeFileSync(record, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(deployment);
