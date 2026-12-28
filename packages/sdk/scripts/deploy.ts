/**
 * Deploy a registry to testnet. Upload the strategy code, then deploy the
 * registry that will create strategies from it, and save the address.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  Address,
  contract,
  Keypair,
  Operation,
  rpc,
  hash as sha256,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { ASSETS, EXCHANGES, NETWORK, PRICE_FEED, VENUES } from "../src/config.ts";
import { registrySpec } from "../src/generated/specs.ts";
import { server } from "../src/rpc.ts";

const PROTOCOL_FEE_BPS = 200;

const root = new URL("../../../", import.meta.url);
const wasm = (name: string) =>
  readFileSync(new URL(`target/wasm32v1-none/release/supercargo_${name}.wasm`, root));

function deployer(): Keypair {
  const file = new URL(".keys/deployer", root);
  if (existsSync(file)) return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  const keypair = Keypair.random();
  mkdirSync(new URL(".keys/", root), { recursive: true });
  writeFileSync(file, `${keypair.secret()}\n`, { mode: 0o600 });
  return keypair;
}

const key = deployer();
const me = key.publicKey();
await server.getAccount(me).catch(() => server.requestAirdrop(me));

async function submit(operation: xdr.Operation) {
  const draft = new TransactionBuilder(await server.getAccount(me), {
    fee: "1000000",
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const tx = await server.prepareTransaction(draft);
  tx.sign(key);
  const { hash, errorResult } = await server.sendTransaction(tx);
  if (errorResult) throw new Error(`Rejected: ${errorResult.toXDR("base64")}`);
  const done = await server.pollTransaction(hash, { attempts: 40 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Failed: ${hash}`);
  return { hash, value: done.returnValue };
}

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
const file = new URL("../deployments/testnet.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(deployment);
