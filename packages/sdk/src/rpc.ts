import {
  Account,
  Address,
  Contract,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { NETWORK } from "./config.ts";

/** Reads are simulated, so they need a source account but never a real one. */
const READER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const server = new rpc.Server(NETWORK.rpcUrl);

export function address(value: string): xdr.ScVal {
  return new Address(value).toScVal();
}

/** The key Blend's oracle uses for a Stellar asset. */
export function assetKey(value: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), address(value)]);
}

/** Call a read-only contract function and return a plain value. */
export async function view<T>(contract: string, fn: string, ...args: xdr.ScVal[]): Promise<T> {
  const tx = new TransactionBuilder(new Account(READER, "0"), {
    fee: "100",
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(60)
    .build();
  const result = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(result)) throw new Error(`${fn} failed: ${result.error}`);
  if (!result.result) throw new Error(`${fn} returned nothing`);
  return scValToNative(result.result.retval) as T;
}

export async function latestLedger(): Promise<number> {
  return (await server.getLatestLedger()).sequence;
}
