import assert from "node:assert/strict";
import { type MockTracker, test } from "node:test";
import {
  Account,
  Asset,
  Keypair,
  nativeToScVal,
  rpc,
  SorobanDataBuilder,
  scValToNative,
  type Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildExit,
  ensureTestUsdc,
  ensureTrustline,
  getTestUsdc,
  hasTrustline,
  keypairSigner,
  TestUsdcSoldOut,
} from "./actions.ts";
import { toUnits } from "./amount.ts";
import { USDC, XLM } from "./config.ts";
import { server } from "./rpc.ts";

const keypair = Keypair.random();
const who = keypair.publicKey();
const usdc = new Asset(USDC.symbol, USDC.issuer);

function simulated(retval: xdr.ScVal): rpc.Api.SimulateTransactionSuccessResponse {
  return {
    id: "sim",
    _parsed: true,
    latestLedger: 1,
    events: [],
    transactionData: new SorobanDataBuilder(),
    minResourceFee: "100",
    result: { auth: [], retval },
  };
}

function contractRefusal(code: number): rpc.Api.SimulateTransactionErrorResponse {
  return {
    id: "sim",
    _parsed: true,
    latestLedger: 1,
    events: [],
    error: `HostError: Error(Contract, #${code})`,
  };
}

function mockExit(mock: MockTracker, base: bigint, quote = 0n, refusal?: number) {
  mock.method(rpc.Server.prototype, "getAccount", async () => new Account(who, "1"));
  const floors: bigint[] = [];
  mock.method(rpc.Server.prototype, "simulateTransaction", async (tx: Transaction) => {
    const [op] = tx.operations;
    assert.ok(
      op?.type === "invokeHostFunction" && op.func.type === "hostFunctionTypeInvokeContract",
    );
    const { args, functionName } = op.func.value;
    assert.equal(functionName.toString(), "exit");
    const minBase = args[2];
    assert.ok(minBase?.type === "scvI128");
    const floor = scValToNative(minBase);
    assert.equal(typeof floor, "bigint");
    floors.push(floor);
    if (refusal !== undefined) return contractRefusal(refusal);
    if (floor > base) return contractRefusal(6);
    return simulated(
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("base"),
          val: nativeToScVal(base, { type: "i128" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("quote"),
          val: nativeToScVal(quote, { type: "i128" }),
        }),
      ]),
    );
  });
  return floors;
}

test("exit sets its minimum from the simulated payout", async ({ mock }) => {
  const base = toUnits(99.91);
  const floors = mockExit(mock, base);
  const tx = await buildExit({ id: XLM.address }, who, toUnits(100));
  assert.deepEqual(tx.result.unwrap(), { base, quote: 0n });
  assert.deepEqual(floors, [0n, toUnits("99.41045")]);
});

test("exit allows a payout in only the quote asset", async ({ mock }) => {
  const quote = toUnits(70);
  const quoteOnlyFloors = mockExit(mock, 0n, quote);
  const quoteOnly = await buildExit({ id: XLM.address }, who, toUnits(100));
  assert.deepEqual(quoteOnly.result.unwrap(), { base: 0n, quote });
  assert.deepEqual(quoteOnlyFloors, [0n, 0n]);
});

test("exit uses the shown quote if it requires a higher minimum", async ({ mock }) => {
  const floors = mockExit(mock, toUnits(99));
  const tx = await buildExit({ id: XLM.address }, who, toUnits(100), undefined, toUnits(100));
  assert.deepEqual(floors, [0n, toUnits(99.5)]);
  assert.throws(() => tx.result.unwrap(), /worse than the caller allowed/);
});

test("exit returns the original contract refusal without a second simulation", async ({ mock }) => {
  const floors = mockExit(mock, 0n, 0n, 7);
  const tx = await buildExit({ id: XLM.address }, who, toUnits(100));
  assert.throws(() => tx.result.unwrap(), /does not hold that many shares/);
  assert.deepEqual(floors, [0n]);
});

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

type SwapOutcome = "success" | "tooFewOffers" | "overSendMax" | "underfunded" | "lineFull";

function swapResult(outcome: SwapOutcome): xdr.TransactionResult {
  const result = xdr.PathPaymentStrictReceiveResult;
  const failed = {
    tooFewOffers: result.pathPaymentStrictReceiveTooFewOffers,
    overSendMax: result.pathPaymentStrictReceiveOverSendmax,
    underfunded: result.pathPaymentStrictReceiveUnderfunded,
    lineFull: result.pathPaymentStrictReceiveLineFull,
  };
  return new xdr.TransactionResult({
    feeCharged: 20_000n,
    result:
      outcome === "success"
        ? xdr.TransactionResultResult.txSuccess([])
        : xdr.TransactionResultResult.txFailed([
            xdr.OperationResult.opInner(
              xdr.OperationResultTr.changeTrust(xdr.ChangeTrustResult.changeTrustSuccess()),
            ),
            xdr.OperationResult.opInner(
              xdr.OperationResultTr.pathPaymentStrictReceive(failed[outcome]()),
            ),
          ]),
    ext: xdr.TransactionResultExt.v0(),
  });
}

function mockSwaps(mock: MockTracker, outcomes: SwapOutcome[]) {
  const swaps: { wanted: bigint; max: bigint }[] = [];
  mock.method(server, "getAccount", async () => new Account(who, String(swaps.length + 1)));
  let envelope: xdr.TransactionEnvelope;
  mock.method(server, "sendTransaction", async (tx: Transaction) => {
    assert.equal(tx.signatures.length, 1);
    const [trust, payment] = tx.operations;
    assert.ok(trust?.type === "changeTrust" && payment?.type === "pathPaymentStrictReceive");
    assert.deepEqual(trust.line, usdc);
    assert.deepEqual(payment.destAsset, usdc);
    assert.ok(payment.sendAsset.isNative());
    assert.equal(payment.destination, who);
    swaps.push({ wanted: toUnits(payment.destAmount), max: toUnits(payment.sendMax) });
    envelope = tx.toEnvelope();
    return { hash: "swap", status: "PENDING", latestLedger: 1, latestLedgerCloseTime: 0 };
  });
  mock.method(server, "pollTransaction", async (): Promise<rpc.Api.GetTransactionResponse> => {
    const outcome = outcomes[swaps.length - 1];
    assert.ok(outcome);
    return {
      status:
        outcome === "success"
          ? rpc.Api.GetTransactionStatus.SUCCESS
          : rpc.Api.GetTransactionStatus.FAILED,
      txHash: "swap",
      latestLedger: 2,
      latestLedgerCloseTime: 0,
      oldestLedger: 1,
      oldestLedgerCloseTime: 0,
      ledger: 2,
      createdAt: 0,
      applicationOrder: 0,
      feeBump: false,
      envelopeXdr: envelope,
      resultXdr: swapResult(outcome),
      resultMetaXdr: xdr.TransactionMeta.operations([]),
      events: { transactionEventsXdr: [], contractEventsXdr: [] },
    };
  });
  return swaps;
}

test("test USDC tries 50, then 20 at up to 15 XLM per USDC", async ({ mock }) => {
  const swaps = mockSwaps(mock, ["tooFewOffers", "success"]);
  await getTestUsdc(keypairSigner(keypair));
  assert.deepEqual(swaps, [
    { wanted: toUnits(50), max: toUnits(750) },
    { wanted: toUnits(20), max: toUnits(300) },
  ]);
});

test("test USDC reports sold out when neither amount is affordable", async ({ mock }) => {
  const swaps = mockSwaps(mock, ["overSendMax", "tooFewOffers"]);
  await assert.rejects(getTestUsdc(keypairSigner(keypair)), {
    name: TestUsdcSoldOut.name,
    message: "Test USDC is sold out. XLM works too.",
  });
  assert.equal(swaps.length, 2);
});

test("test USDC tries a smaller swap when the account cannot afford 50 USDC", async ({ mock }) => {
  const swaps = mockSwaps(mock, ["underfunded", "success"]);
  await getTestUsdc(keypairSigner(keypair));
  assert.equal(swaps.length, 2);
});

test("test USDC does not retry unrelated payment failures", async ({ mock }) => {
  const swaps = mockSwaps(mock, ["lineFull"]);
  await assert.rejects(getTestUsdc(keypairSigner(keypair)), /did not confirm the swap/);
  assert.equal(swaps.length, 1);
});

test("ensure test USDC buys only the shortfall and checks the balance after the last swap", async ({
  mock,
}) => {
  const swaps = mockSwaps(mock, ["success", "success", "success", "success", "success"]);
  const balances = ["5", "7", "10", "15", "19.75", "20"].map(toUnits);
  mock.method(server, "simulateTransaction", async () => {
    const balance = balances.shift();
    assert.notEqual(balance, undefined);
    return simulated(nativeToScVal(balance, { type: "i128" }));
  });

  await ensureTestUsdc(keypairSigner(keypair), 20);
  assert.deepEqual(
    swaps,
    ["15", "13", "10", "5", "0.25"].map((amount) => {
      const wanted = toUnits(amount);
      return { wanted, max: wanted * 15n };
    }),
  );
  assert.equal(balances.length, 0);
});
