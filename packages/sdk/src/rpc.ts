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

const BUSY = /queue full|retry later|fetch failed|too many requests|\b(429|502|503|504)\b/i;
const PAUSES_MS = [400, 1_200, 2_500];

/**
 * Public servers turn requests away when they are busy. Ask again a few times.
 * Only for reading and preparing: a transaction must never be sent twice.
 */
export async function patiently<T>(ask: () => Promise<T>, pauses = PAUSES_MS): Promise<T> {
  for (const pause of pauses) {
    try {
      return await ask();
    } catch (error) {
      if (!BUSY.test((error as { message?: string } | null)?.message ?? "")) throw error;
      await new Promise((done) => setTimeout(done, pause));
    }
  }
  return ask();
}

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

/** The key an oracle uses for an asset it knows by name. */
export function symbolKey(symbol: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(symbol)]);
}

export type View = <T>(contract: string, fn: string, ...args: xdr.ScVal[]) => Promise<T>;

/** Call a read-only contract function and return a plain value. */
export const view: View = (contract, fn, ...args) =>
  simulate(server, NETWORK.passphrase, contract, fn, args);

/** The same, for another network. */
export function reader(other: rpc.Server, passphrase: string): View {
  return (contract, fn, ...args) => simulate(other, passphrase, contract, fn, args);
}

async function simulate<T>(
  server: rpc.Server,
  networkPassphrase: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
): Promise<T> {
  const tx = new TransactionBuilder(new Account(READER, "0"), {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(60)
    .build();
  const result = await patiently(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(result)) throw new Error(`${fn} failed: ${result.error}`);
  if (!result.result) throw new Error(`${fn} returned nothing`);
  return scValToNative(result.result.retval) as T;
}
