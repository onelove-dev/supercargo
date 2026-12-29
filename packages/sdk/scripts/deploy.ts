/**
 * Deploy a registry to testnet. Upload the strategy code, then deploy the
 * registry that will create strategies from it, and save the address.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Address, contract, Operation, hash as sha256 } from "@stellar/stellar-sdk";
import { ASSETS, EXCHANGES, NETWORK, PRICE_FEED, VENUES } from "../src/config.ts";
import { registrySpec } from "../src/generated/specs.ts";
import { me, record, submit, wasm } from "./deployer.ts";

const PROTOCOL_FEE_BPS = 200;

const strategyCode = createHash("sha256").update(wasm("strategy")).digest();
await submit(Operation.uploadContractWasm({ wasm: wasm("strategy") }));
await submit(Operation.uploadContractWasm({ wasm: wasm("registry") }));

const constructorArgs = new contract.Spec(registrySpec).funcArgsToScVals("__constructor", {
  settings: {
    admin: me,
    protocol: me,
    protocol_fee_bps: PROTOCOL_FEE_BPS,
    strategy_code: strategyCode,
  },
  venues: VENUES.map((v) => v.address),
  markets: EXCHANGES.map((x) => x.address),
  assets: ASSETS.map((a) => [a.address, { oracle: PRICE_FEED, symbol: a.symbol }]),
});
const { hash, value } = await submit(
  Operation.createCustomContract({
    address: new Address(me),
    wasmHash: sha256(wasm("registry")),
    constructorArgs,
  }),
);
if (!value) throw new Error("The deployment returned no address");
const deployment = {
  network: NETWORK.name,
  registry: Address.fromScVal(value).toString(),
  strategyCode: strategyCode.toString("hex"),
  transaction: hash,
};
writeFileSync(record, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(deployment);
