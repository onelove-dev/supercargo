/**
 * Keep test USDC on sale, so that new test accounts can swap for some. An
 * account of ours lends its free test XLM to Blend, borrows USDC against it and
 * offers that on Stellar's exchange. Testnet only.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Asset,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { ensureTrustline, fundTestAccount, getBalance, keypairSigner } from "../src/actions.ts";
import { fromUnits, toUnits } from "../src/amount.ts";
import { NETWORK, USDC, VENUES, XLM } from "../src/config.ts";
import { address, server } from "../src/rpc.ts";

const COLLATERAL_XLM = 6_000;
const BORROW_USDC = 1_000;
/** XLM for one USDC, close to what others on the exchange ask. */
const PRICE = "9.1";
const SUPPLY_COLLATERAL = 2;
const BORROW = 4;

const file = new URL("../../../.keys/stock", import.meta.url);
const keypair = existsSync(file)
  ? Keypair.fromSecret(readFileSync(file, "utf8").trim())
  : Keypair.random();
if (!existsSync(file)) writeFileSync(file, `${keypair.secret()}\n`, { mode: 0o600 });
const me = keypair.publicKey();

async function submit(operation: xdr.Operation, soroban: boolean) {
  const draft = new TransactionBuilder(await server.getAccount(me), {
    fee: "100000",
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const tx = soroban ? await server.prepareTransaction(draft) : draft;
  tx.sign(keypair);
  const { hash } = await server.sendTransaction(tx);
  const done = await server.pollTransaction(hash, { attempts: 40 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`Failed: ${hash}`);
}

const request = (asset: string, amount: number, kind: number) =>
  nativeToScVal(
    { address: asset, amount: toUnits(amount), request_type: kind },
    {
      type: {
        address: ["symbol", "address"],
        amount: ["symbol", "i128"],
        request_type: ["symbol", "u32"],
      },
    },
  );

if ((await getBalance(XLM.address, me)) === 0n) await fundTestAccount(me);
await ensureTrustline(keypairSigner(keypair), USDC);
if (fromUnits(await getBalance(USDC.address, me)) < BORROW_USDC / 2) {
  const pool = VENUES.at(-1)?.address ?? "";
  const requests = nativeToScVal([
    request(XLM.address, COLLATERAL_XLM, SUPPLY_COLLATERAL),
    request(USDC.address, BORROW_USDC, BORROW),
  ]);
  await submit(
    Operation.invokeContractFunction({
      contract: pool,
      function: "submit",
      args: [address(me), address(me), address(me), requests],
    }),
    true,
  );
  await submit(
    Operation.manageSellOffer({
      selling: new Asset(USDC.symbol, USDC.issuer),
      buying: Asset.native(),
      amount: String(BORROW_USDC),
      price: PRICE,
      offerId: "0",
    }),
    false,
  );
}
console.log(`${me} has ${fromUnits(await getBalance(USDC.address, me))} test USDC on sale`);
