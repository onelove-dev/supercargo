import {
  type Account,
  Asset,
  BASE_FEE,
  contract,
  Keypair,
  Operation,
  rpc,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { toUnits } from "./amount.ts";
import type { Opportunity } from "./arbitrage.ts";
import { type AssetInfo, EXCHANGES, NETWORK, otherAsset, USDC, VENUES } from "./config.ts";
import { registryContract, type Signer, strategyContract, toRawPlan } from "./contracts.ts";
import { type Decision, encodeEvidence } from "./decision.ts";
import type { Limits } from "./optimise.ts";
import { address, patiently, server, view } from "./rpc.ts";
import type { Strategy } from "./strategies.ts";

export interface Terms {
  name: string;
  /** What people deposit: the address of XLM or USDC. */
  asset: string;
  limits: Limits;
  creatorFeeBps: number;
  minDeposit: number;
  /** Seconds between two rebalances. */
  cooldown: number;
}

export interface Sent<T> {
  hash: string;
  result: T;
}

export function keypairSigner(keypair: Keypair): Signer {
  const { signTransaction } = contract.basicNodeSigner(keypair, NETWORK.passphrase);
  return { publicKey: keypair.publicKey(), signTransaction };
}

/** Allow half a percent of movement between quoting and landing. */
const withSlippage = (units: bigint) => (units * 995n) / 1000n;

/** What trading may cost on the way in, as a fraction of the amount. */
function tradingCost(s: Pick<Strategy, "plan" | "limits">): number {
  const traded = s.plan.liquidityBps.reduce((sum, w) => sum + w, 0) / 10_000;
  return (traded * (s.limits.trading?.maxGapBps ?? 0)) / 10_000;
}

/*
 * The build functions simulate a call and return it unsigned. Nothing happens
 * until someone signs, so they are safe to hand to an AI agent.
 */

export async function buildPublish(
  creator: string,
  operator: string,
  terms: Terms,
  decision: Decision,
  bond: number,
  signer?: Signer,
) {
  const { limits } = terms;
  const { trading } = limits;
  const evidence = encodeEvidence(decision.evidence);
  return registryContract({ publicKey: creator, ...signer }).publish({
    creator,
    operator,
    mandate: {
      name: terms.name,
      asset: terms.asset,
      quote: limits.maxLtvBps > 0 || trading ? otherAsset(terms.asset).address : undefined,
      venues: VENUES.map((v) => v.address),
      markets: trading
        ? EXCHANGES.map((x) => ({ kind: x.kind === "Aquarius" ? 0 : 1, pool: x.address }))
        : [],
      min_lp_bps: trading?.minLiquidityBps ?? 0,
      max_lp_bps: trading?.maxLiquidityBps ?? 0,
      max_gap_bps: trading?.maxGapBps ?? 0,
      arbitrage: trading?.arbitrage ?? false,
      max_weight_bps: limits.maxWeightBps,
      max_ltv_bps: limits.maxLtvBps,
      cooldown: BigInt(terms.cooldown),
      creator_fee_bps: terms.creatorFeeBps,
      min_deposit: toUnits(terms.minDeposit),
    },
    plan: toRawPlan(decision.plan),
    memo: { note: decision.note, evidence },
    bond: toUnits(bond),
  });
}

export async function buildJoin(s: Strategy, from: string, amount: bigint, signer?: Signer) {
  const quoted = s.sharePrice > 0 ? Number(amount) / s.sharePrice : 0;
  const expected = quoted * (1 - tradingCost(s));
  return strategyContract(s.id, { publicKey: from, ...signer }).join({
    from,
    amount,
    min_shares: withSlippage(BigInt(Math.floor(expected))),
  });
}

/** Use the quoted payout, with the same slippage allowance for any quote already shown. */
export async function buildExit(
  s: Pick<Strategy, "id">,
  from: string,
  shares: bigint,
  signer?: Signer,
  shownBase = 0n,
) {
  const strategy = strategyContract(s.id, { publicKey: from, ...signer });
  const leave = (minBase: bigint) => strategy.exit({ from, shares, min_base: minBase });
  const quote = await leave(0n);
  const result = quote.result;
  if (result.isErr()) return quote;
  const { base } = result.unwrap();
  return leave(withSlippage(base > shownBase ? base : shownBase));
}

export async function buildRebalance(s: Strategy, decision: Decision, signer?: Signer) {
  return strategyContract(s.id, { publicKey: s.operator, ...signer }).rebalance({
    plan: toRawPlan(decision.plan),
    memo: { note: decision.note, evidence: encodeEvidence(decision.evidence) },
  });
}

/** Buy on one exchange and sell on another, or do nothing at all. */
export async function buildArbitrage(
  s: Strategy,
  { buy, sell, amount, profit }: Opportunity,
  signer?: Signer,
) {
  // Take the money from where most of it is.
  const venue = s.supplied.indexOf(Math.max(...s.supplied));
  return strategyContract(s.id, { publicKey: s.operator, ...signer }).arbitrage({
    venue,
    buy,
    sell,
    amount: toUnits(amount),
    min_profit: toUnits(profit * 0.8),
  });
}

/** Record the current share price. Anyone may do this and pay the fee. */
export async function checkpoint(id: string, signer: Signer): Promise<void> {
  const tx = await strategyContract(id, signer).checkpoint();
  await tx.signAndSend();
}

export async function buildClaim(id: string, who: string, token: string, signer?: Signer) {
  return strategyContract(id, { publicKey: who, ...signer }).claim({ who, token });
}

export async function getOwed(id: string, who: string, token: string): Promise<bigint> {
  return (await strategyContract(id).owed({ who, token })).result;
}

/** The ledger ran the transaction and refused it. Nothing moved. */
export class TransactionFailed extends Error {
  hash: string;
  constructor(hash: string) {
    super("The pools moved while this was being signed. Nothing was spent except the network fee.");
    this.name = "TransactionFailed";
    this.hash = hash;
  }
}

/** Sign, send, and wait until the ledger has it. */
export async function send<T>(
  tx: contract.AssembledTransaction<contract.Result<T>>,
): Promise<Sent<T>> {
  // Surface a contract error before asking anyone to sign.
  tx.result.unwrap();
  const sent = await tx.signAndSend();
  const hash = sent.sendTransactionResponse?.hash;
  if (!hash) throw new Error("The network did not accept the transaction");
  if (sent.getTransactionResponse?.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new TransactionFailed(hash);
  }
  return { hash, result: sent.result.unwrap() };
}

/** Build and send, and try once more with fresh data if the pools moved. */
export async function perform<T>(
  build: () => Promise<contract.AssembledTransaction<contract.Result<T>>>,
): Promise<Sent<T>> {
  try {
    return await send(await build());
  } catch (error) {
    if (!(error instanceof TransactionFailed)) throw error;
    return send(await build());
  }
}

/** Submit a transaction somebody signed elsewhere, and wait for it. */
export async function submitSigned(
  xdr: string,
): Promise<{ hash: string; status: rpc.Api.GetTransactionStatus }> {
  const { hash, status } = await submitAndPoll(xdr);
  if (status === "ERROR") throw new Error("The network rejected the transaction");
  return { hash, status };
}

async function submitAndPoll(signedXdr: string) {
  const sent = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, NETWORK.passphrase),
  );
  const { hash } = sent;
  if (sent.status === "ERROR") return { hash, status: sent.status, resultXdr: sent.errorResult };
  const final = await server.pollTransaction(hash, { attempts: 30 });
  return {
    hash,
    status: final.status,
    resultXdr: "resultXdr" in final ? final.resultXdr : undefined,
  };
}

export async function getBalance(token: string, who: string): Promise<bigint> {
  try {
    return await view<bigint>(token, "balance", address(who));
  } catch {
    // The account does not exist yet, or has no trustline.
    return 0n;
  }
}

/** Create a testnet account with free test XLM. */
export async function fundTestAccount(who: string): Promise<void> {
  await server.requestAirdrop(who);
}

/** Let an account hold a classic asset such as USDC. */
export function buildTrustline(account: Account, asset: AssetInfo) {
  if (!asset.issuer) throw new Error(`${asset.symbol} needs no trustline`);
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(Operation.changeTrust({ asset: new Asset(asset.symbol, asset.issuer) }))
    .setTimeout(300)
    .build();
}

export async function hasTrustline(who: string, asset: AssetInfo): Promise<boolean> {
  if (!asset.issuer) return true;
  const { entries } = await server.getLedgerEntries(trustlineKey(who, asset));
  return entries.length > 0;
}

function trustlineKey(who: string, asset: AssetInfo): xdr.LedgerKey {
  return xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(who).xdrAccountId(),
      asset: new Asset(asset.symbol, asset.issuer).toTrustLineXdrObject(),
    }),
  );
}

/** What an account can spend now, in the smallest unit. */
export interface Funds {
  /** Less what the ledger makes every account keep. */
  xlm: bigint;
  /** `null` if the account is not set up to hold it. */
  usdc: bigint | null;
}

/** 0.5 XLM. An account keeps two of these, and one more for each thing it holds. */
const RESERVE = 5_000_000n;

/** `null` if the account does not exist yet: nobody has sent it any XLM. */
export async function getFunds(who: string): Promise<Funds | null> {
  const accountId = Keypair.fromPublicKey(who).xdrAccountId();
  const keys = [
    xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
    trustlineKey(who, USDC),
  ];
  const { entries } = await patiently(() => server.getLedgerEntries(...keys));
  let xlm: bigint | null = null;
  let usdc: bigint | null = null;
  for (const { val } of entries) {
    if (val.type === "account") xlm = spendableXlm(val.account);
    if (val.type === "trustline") {
      const { balance, ext } = val.trustLine;
      usdc = balance - (ext.type === "v1" ? ext.v1.liabilities.selling : 0n);
    }
  }
  return xlm === null ? null : { xlm, usdc };
}

function spendableXlm({ balance, numSubEntries, ext }: xdr.AccountEntry): bigint {
  let reserves = 2 + numSubEntries;
  let selling = 0n;
  if (ext.type === "v1") {
    selling = ext.v1.liabilities.selling;
    const more = ext.v1.ext;
    if (more.type === "v2") reserves += more.v2.numSponsoring - more.v2.numSponsored;
  }
  const free = balance - selling - BigInt(reserves) * RESERVE;
  return free > 0n ? free : 0n;
}

export async function ensureTrustline(signer: Signer, asset: AssetInfo): Promise<void> {
  if (await hasTrustline(signer.publicKey, asset)) return;
  const tx = buildTrustline(await server.getAccount(signer.publicKey), asset);
  await confirm(signer, tx, `${asset.symbol} setup`);
}

/** Sign a plain Stellar transaction, send it and insist that it worked. */
async function confirm(signer: Signer, tx: Transaction, what: string): Promise<void> {
  const { signedTxXdr, error } = await signer.signTransaction(tx.toXDR(), {
    address: signer.publicKey,
    networkPassphrase: NETWORK.passphrase,
  });
  if (error || !signedTxXdr) {
    throw new Error(error?.message || `Your wallet did not sign the ${what}.`);
  }
  const { status, resultXdr } = await submitAndPoll(signedTxXdr).catch((cause) => {
    throw new Error(`The ${what} failed. Check your XLM balance and try again.`, { cause });
  });
  const swapError = failedUsdcSwap(resultXdr);
  if (swapError) throw swapError;
  if (status === "ERROR")
    throw new Error(`The ${what} failed. Check your XLM balance and try again.`);
  if (status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`The network did not confirm the ${what}. Try again.`);
  }
}

export class TestUsdcSoldOut extends Error {
  constructor() {
    super("Test USDC is sold out. XLM works too.");
    this.name = "TestUsdcSoldOut";
  }
}

class TestUsdcUnderfunded extends Error {
  constructor() {
    super("This account does not have enough XLM for the test USDC swap.");
  }
}

function failedUsdcSwap(tx?: xdr.TransactionResult): Error | undefined {
  if (tx?.result.type !== "txFailed") return;
  for (const op of tx.result.value) {
    if (op.type !== "opInner" || op.value.type !== "pathPaymentStrictReceive") continue;
    switch (op.value.value.type) {
      case "pathPaymentStrictReceiveTooFewOffers":
      case "pathPaymentStrictReceiveOverSendmax":
        return new TestUsdcSoldOut();
      case "pathPaymentStrictReceiveUnderfunded":
        return new TestUsdcUnderfunded();
    }
  }
}

const MAX_XLM_PER_USDC = 15n;

function classicAmount(units: bigint): string {
  const digits = units.toString().padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

async function buyTestUsdc(signer: Signer, wanted: bigint): Promise<void> {
  const usdc = new Asset(USDC.symbol, USDC.issuer);
  const tx = new TransactionBuilder(await server.getAccount(signer.publicKey), {
    fee: "10000",
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: classicAmount(wanted * MAX_XLM_PER_USDC),
        destination: signer.publicKey,
        destAsset: usdc,
        destAmount: classicAmount(wanted),
      }),
    )
    .setTimeout(300)
    .build();
  await confirm(signer, tx, "swap for test USDC");
}

/** Try a smaller swap if 50 USDC is unavailable or costs more XLM than the account holds. */
export async function getTestUsdc(signer: Signer): Promise<void> {
  try {
    await buyTestUsdc(signer, toUnits(50));
  } catch (error) {
    if (!(error instanceof TestUsdcSoldOut || error instanceof TestUsdcUnderfunded)) throw error;
    await buyTestUsdc(signer, toUnits(20));
  }
}

/** Swap until the account holds at least this much test USDC. */
export async function ensureTestUsdc(signer: Signer, amount: number): Promise<void> {
  const wanted = toUnits(amount);
  let balance = await getBalance(USDC.address, signer.publicKey);
  for (let swaps = 0; balance < wanted && swaps < 5; swaps++) {
    await buyTestUsdc(signer, wanted - balance);
    balance = await getBalance(USDC.address, signer.publicKey);
  }
  if (balance < wanted) throw new Error(`Could not get ${amount} test USDC.`);
}
