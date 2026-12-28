import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Asset, Keypair, rpc, type Transaction, xdr } from "@stellar/stellar-sdk";
import { ensureTrustline, hasTrustline, keypairSigner } from "./actions.ts";
import { USDC, XLM } from "./config.ts";
import { server } from "./rpc.ts";

const keypair = Keypair.random();
const who = keypair.publicKey();
const usdc = new Asset(USDC.symbol, USDC.issuer);

test("native assets and existing trustlines need no setup", async ({ mock }) => {
  const getEntries = mock.method(server, "getLedgerEntries", async (key: xdr.LedgerKey) => {
    assert.ok(xdr.LedgerKey.is(key) && key.type === "trustline");
    const { accountId, asset } = key.value;
    assert.deepEqual(accountId, keypair.xdrAccountId());
    assert.deepEqual(asset, usdc.toTrustLineXdrObject());
    const val = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId,
        asset,
        balance: 0n,
        limit: 10_000_000n,
        flags: 1,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    );
    return { entries: [{ key, val }], latestLedger: 1 };
  });
  const signer = {
    publicKey: who,
    signTransaction: async () => assert.fail("Wallet should not be asked to sign"),
  };
  assert.equal(await hasTrustline(who, XLM), true);
  await ensureTrustline(signer, XLM);
  assert.equal(getEntries.mock.callCount(), 0);
  assert.equal(await hasTrustline(who, USDC), true);
  await ensureTrustline(signer, USDC);
  assert.equal(getEntries.mock.callCount(), 2);
});

test("a failed RPC lookup is different from an absent trustline", async ({ mock }) => {
  const getEntries = mock.method(server, "getLedgerEntries", async () => ({
    entries: [],
    latestLedger: 1,
  }));
  assert.equal(await hasTrustline(who, USDC), false);

  const offline = new Error("RPC is offline");
  getEntries.mock.mockImplementation(async () => {
    throw offline;
  });
  await assert.rejects(hasTrustline(who, USDC), offline);
});

test("trustline setup signs a changeTrust and requires ledger confirmation", async ({ mock }) => {
  mock.method(server, "getLedgerEntries", async () => ({ entries: [], latestLedger: 1 }));
  mock.method(server, "getAccount", async () => new Account(who, "1"));
  const signer = keypairSigner(keypair);
  let envelope: xdr.TransactionEnvelope | undefined;
  mock.method(server, "sendTransaction", async (tx: Transaction) => {
    assert.equal(tx.signatures.length, 1);
    assert.equal(tx.sequence, "2");
    const [op] = tx.operations;
    assert.ok(op?.type === "changeTrust");
    assert.deepEqual(op.line, usdc);
    envelope = tx.toEnvelope();
    return { hash: "trustline", status: "PENDING", latestLedger: 1, latestLedgerCloseTime: 0 };
  });

  const pending: rpc.Api.GetMissingTransactionResponse = {
    status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    txHash: "trustline",
    latestLedger: 1,
    latestLedgerCloseTime: 0,
    oldestLedger: 1,
    oldestLedgerCloseTime: 0,
  };
  let confirmed = false;
  mock.method(
    server,
    "pollTransaction",
    async (hash: string): Promise<rpc.Api.GetTransactionResponse> => {
      assert.equal(hash, "trustline");
      assert.ok(envelope);
      if (!confirmed) return pending;
      return {
        ...pending,
        status: rpc.Api.GetTransactionStatus.SUCCESS,
        ledger: 2,
        createdAt: 0,
        applicationOrder: 0,
        feeBump: false,
        envelopeXdr: envelope,
        resultXdr: new xdr.TransactionResult({
          feeCharged: 100n,
          result: xdr.TransactionResultResult.txSuccess([]),
          ext: xdr.TransactionResultExt.v0(),
        }),
        resultMetaXdr: xdr.TransactionMeta.operations([]),
        events: { transactionEventsXdr: [], contractEventsXdr: [] },
      };
    },
  );

  await assert.rejects(ensureTrustline(signer, USDC), /did not confirm the USDC setup/);
  confirmed = true;
  envelope = undefined;
  await ensureTrustline(signer, USDC);
});
