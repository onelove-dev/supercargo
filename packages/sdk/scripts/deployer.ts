/** The account that administers our registry, and how it sends transactions. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, rpc, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { NETWORK } from "../src/config.ts";
import { server } from "../src/rpc.ts";

const root = new URL("../../../", import.meta.url);
export const wasm = (name: string) =>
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
export const me = key.publicKey();
await server.getAccount(me).catch(() => server.requestAirdrop(me));

export async function submit(operation: xdr.Operation) {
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

export const record = new URL("../deployments/testnet.json", import.meta.url);
