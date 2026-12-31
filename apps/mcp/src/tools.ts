import type { McpServer } from "@modelcontextprotocol/server";
import {
  AGENT,
  assetInfo,
  borrowApr,
  buildExit,
  buildJoin,
  buildPublish,
  checkDecision,
  decide,
  dollarPrice,
  explorerUrl,
  fromUnits,
  getDecision,
  getDecisions,
  getFunds,
  getHolding,
  getSafety,
  getStrategy,
  isStrategy,
  limitsOf,
  listStrategies,
  marketFor,
  NETWORK,
  observe,
  otherAsset,
  priceGap,
  type Recipe,
  type Signer,
  STYLES,
  type Strategy,
  send,
  submitSigned,
  supplyApr,
  tidy,
  toUnits,
  USDC,
  utilisation,
  venueName,
  XLM,
} from "@supercargo/sdk";
import { z } from "zod";

export interface ToolOptions {
  /** Where people can look at a strategy and sign with a wallet. */
  siteUrl: string;
  /**
   * With a signer the tools act for that account, up to `maxSpend` dollars a call.
   * Without one they return unsigned transactions and never hold a key.
   */
  signer?: Signer;
  maxSpend?: number;
}

const Account = z.string().regex(/^G[A-Z2-7]{55}$/, "A Stellar account starts with G");
const StrategyId = z.string().regex(/^C[A-Z2-7]{55}$/, "A strategy id starts with C");
const Amount = z.number().positive().max(1_000_000_000);
const Style = z.enum(["lend", "carry", "liquidity", "arbitrage"]);
const ASSETS = { USDC, XLM };
const symbolOf = (s: Pick<Strategy, "asset">) => assetInfo(s.asset).symbol;

const percent = (n: number | null) => (n === null ? null : `${(n * 100).toFixed(2)}%`);
const time = (seconds: number) => new Date(seconds * 1000).toISOString();

function describePlan({
  plan,
  venues,
  exchanges,
  asset,
}: Pick<Strategy, "plan" | "venues" | "exchanges" | "asset">) {
  const name = (i: number) => venueName(venues[i] ?? "");
  return {
    lend: plan.weightsBps.map((w, i) => ({ venue: name(i), share: `${w / 100}%` })),
    exchangeLiquidity: plan.liquidityBps.map((w, i) => ({
      exchange: venueName(exchanges[i] ?? ""),
      share: `${w / 100}%`,
    })),
    carry: plan.carry && {
      asset: otherAsset(asset).symbol,
      borrowIn: name(plan.carry.borrowFrom),
      lendIn: name(plan.carry.lendTo),
      debtShareOfCollateral: `${plan.carry.ltvBps / 100}%`,
    },
  };
}

function summary(s: Strategy, siteUrl: string) {
  return {
    id: s.id,
    name: s.name,
    open: s.open,
    asset: symbolOf(s),
    expectedYearlyReturnAfterFees: percent(s.apr),
    returnSinceLaunch: percent(s.sharePrice - 1),
    // Testnet prices drift much further apart than real ones, so say how much is from that.
    ofWhichPriceGapTrades: s.trades > 0 ? { trades: s.trades, profit: s.tradeProfit } : null,
    value: s.value,
    valueUsd: s.valueUsd,
    members: s.members,
    minDeposit: s.minDeposit,
    creatorShareOfProfit: `${s.creatorFeeBps / 100}%`,
    supercargoShareOfProfit: `${s.protocolFeeBps / 100}%`,
    canBorrow: s.limits.maxLtvBps > 0,
    providesLiquidity: (s.limits.trading?.maxLiquidityBps ?? 0) > 0,
    arbitrages: s.limits.trading?.arbitrage ?? false,
    risk: s.risk,
    url: `${siteUrl}/app/strategy/${s.id}`,
  };
}

/** Who pays for a transaction, and what it takes from them besides fees. */
interface Payment {
  who: string;
  own: Signer | undefined;
  asset: string;
  amount?: bigint;
}

/** Register every Supercargo tool. Used by the hosted and the local server. */
export function registerTools(server: McpServer, options: ToolOptions): void {
  const { siteUrl, signer, maxSpend = 20 } = options;

  const reply = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  });

  const tool = <S extends z.ZodObject>(
    name: string,
    description: string,
    inputSchema: S,
    readOnly: boolean,
    run: (input: z.infer<S>) => Promise<unknown>,
  ) => {
    const annotations = { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: true };
    const handler = async (input: z.infer<S>) => {
      try {
        return reply(await run(input));
      } catch (error) {
        return { ...reply({ error: (error as Error).message }), isError: true };
      }
    };
    // The SDK infers the handler from a concrete schema, which S hides.
    server.registerTool(name, { description, inputSchema, annotations }, handler as never);
  };

  /** Only ever talk to contracts that our registry deployed. */
  const find = async (id: string) => {
    if (!(await isStrategy(id))) {
      throw new Error("This is not a Supercargo strategy. Use list_strategies to find one.");
    }
    return getStrategy(id);
  };

  const actor = (account?: string) => {
    const who = account ?? signer?.publicKey;
    if (!who) throw new Error("Pass the account that will sign.");
    return { who, own: signer?.publicKey === who ? signer : undefined };
  };

  const checkSpend = async (amount: number, asset: string, own?: Signer) => {
    if (!own) return;
    const price = dollarPrice(marketFor(await observe(), { asset }));
    if (!(price > 0)) throw new Error("There is no price to check the spending limit with.");
    if (!(amount * price <= maxSpend)) {
      throw new Error(`This server may spend at most $${maxSpend} per call (MAX_SPEND_USD).`);
    }
  };

  /**
   * Say what is missing before the contract is asked. It would refuse too, but
   * with an error of the token that reads like one of the strategy.
   */
  const checkFunds = async ({ who, asset, amount = 0n }: Payment, url: string, fee = 0n) => {
    const funds = await getFunds(who);
    if (!funds) {
      throw new Error(
        `The account ${who} has no funds: it does not exist on testnet yet. Friendbot gives test XLM for free: https://friendbot.stellar.org/?addr=${who}`,
      );
    }
    if (asset === USDC.address) {
      const swap = `Connect the account at ${url} to swap test XLM for test USDC, or join a strategy that takes XLM.`;
      if (funds.usdc === null) {
        throw new Error(`The account ${who} has no USDC, and is not set up to hold it. ${swap}`);
      }
      if (funds.usdc < amount) {
        throw new Error(
          `The account ${who} has ${fromUnits(funds.usdc)} USDC, and this needs ${fromUnits(amount)}. ${swap}`,
        );
      }
    }
    const xlm = fee + (asset === XLM.address ? amount : 0n);
    if (funds.xlm < xlm) {
      const fees = fee > 0n ? `, of which up to ${fromUnits(fee)} for network fees` : "";
      throw new Error(
        `The account ${who} can spend ${fromUnits(funds.xlm)} XLM, and this needs ${fromUnits(xlm)}${fees}. Use a smaller amount, or send it more XLM.`,
      );
    }
  };

  const outcome = async (
    tx: Parameters<typeof send>[0],
    payment: Payment,
    does: string,
    url: string,
  ) => {
    tx.result.unwrap();
    await checkFunds(payment, url, BigInt(tx.built?.fee ?? 0));
    if (payment.own) {
      const { hash, result } = await send(tx);
      const value = typeof result === "string" ? { strategy: result } : {};
      return { done: does, ...value, transaction: explorerUrl("tx", hash) };
    }
    return {
      willDo: does,
      next: `Not sent yet. Sign this within 5 minutes and pass it to submit_transaction, or do it in a browser: ${url}`,
      networkPassphrase: NETWORK.passphrase,
      unsignedTransactionXdr: tx.built?.toXDR(),
    };
  };

  tool(
    "get_market",
    "Live rates in every lending pool and prices on every exchange a strategy can use, from the Stellar ledger.",
    z.object({}),
    true,
    async () => {
      const market = await observe();
      const asset = (r: (typeof market.venues)[number]["base"]) => ({
        lendingRate: percent(supplyApr(r)),
        borrowingRate: percent(borrowApr(r)),
        shareBorrowed: percent(utilisation(r)),
        supplied: Math.round(r.supplied),
      });
      return {
        network: NETWORK.name,
        ledger: market.ledger,
        xlmPriceUsd: dollarPrice(market),
        venues: market.venues.map((v) => ({
          name: v.name,
          address: v.address,
          xlm: asset(v.base),
          usdc: asset(v.quote),
        })),
        exchanges: market.exchanges.map((x) => ({
          name: x.name,
          address: x.address,
          usdcPerXlm: x.quote / x.base,
          // `market` is seen from XLM, so turn the gap around.
          differenceFromReferencePrice: percent(1 / (1 + priceGap(market, x)) - 1),
          yearlyTradingFeesEstimate: percent(x.feeApr),
        })),
      };
    },
  );

  tool(
    "list_strategies",
    "Every published strategy with its return, value, fees and members. Start here to find one to join.",
    z.object({}),
    true,
    async () => (await listStrategies()).map((s) => summary(s, siteUrl)),
  );

  tool(
    "get_strategy",
    "One strategy in full: its fixed limits, where the money is now, and the reasons for its latest decisions.",
    z.object({ strategy: StrategyId }),
    true,
    async ({ strategy }) => {
      const s = await find(strategy);
      const [decisions, safety] = await Promise.all([getDecisions(s, 5), getSafety(s.id)]);
      return {
        ...summary(s, siteUrl),
        limits: {
          mostInOneVenue: `${s.limits.maxWeightBps / 100}%`,
          mostDebtAgainstCollateral: `${s.limits.maxLtvBps / 100}%`,
          exchangeLiquidity: s.limits.trading
            ? `${s.limits.trading.minLiquidityBps / 100}% to ${s.limits.trading.maxLiquidityBps / 100}%`
            : "none",
          secondsBetweenMoves: s.cooldown,
        },
        plan: describePlan(s),
        debt: s.debt,
        debtLentOnward: s.lent,
        arbitrageTrades: s.trades,
        arbitrageProfit: s.tradeProfit,
        debtAsset: s.quote && assetInfo(s.quote).symbol,
        creator: s.creator,
        operator: s.operator,
        operatedBySupercargo: s.operator === AGENT,
        // Without these limits, many bad trades by the operator can add up.
        lossLimits: safety
          ? {
              refillsOverADay: `${safety.maxRecentLoss * 100}%`,
              forLife: `${safety.maxTotalLoss * 100}%`,
              lostSoFar: `${(safety.totalLoss * 100).toFixed(2)}%`,
            }
          : "none: an older version of the contract",
        nextOperator: safety?.next
          ? { account: safety.next.operator, takesOver: time(safety.next.from) }
          : null,
        decisions: decisions.map((d) => ({
          index: d.index,
          time: time(d.time),
          note: d.note,
          by: d.evidence?.by ?? "unknown",
        })),
      };
    },
  );

  tool(
    "check_decision",
    "Run a past decision again on the pool figures the contract itself recorded with it, and compare with what the agent claimed.",
    z.object({ strategy: StrategyId, index: z.number().int().min(0) }),
    true,
    async ({ strategy, index }) => {
      const s = await find(strategy);
      const d = await getDecision(s, index);
      if (!d) throw new Error("There is no such decision.");
      const r = checkDecision(s, d);
      if (!r) return { index, note: d.note, checkable: false };
      return {
        index,
        time: time(d.time),
        note: d.note,
        checkable: true,
        claimMatches: r.matches,
        claimedReturn: percent(r.claimed),
        rankAmongAllowedPlans: `${r.rank} of ${r.candidates}`,
        expectedReturn: percent(r.apr),
        bestPossibleReturn: percent(r.bestApr),
      };
    },
  );

  tool(
    "get_portfolio",
    "What an account holds in every strategy, and what it paid.",
    z.object({ account: Account.optional() }),
    true,
    async ({ account }) => {
      const { who } = actor(account);
      const rows = await Promise.all(
        (await listStrategies()).map(async (s) => ({ s, h: await getHolding(s, who) })),
      );
      return rows
        .filter(({ h }) => h.shares > 0)
        .map(({ s, h }) => ({
          strategy: s.id,
          name: s.name,
          shares: h.shares,
          asset: symbolOf(s),
          value: h.value,
          paid: h.paid,
        }));
    },
  );

  const Percent = z.number().min(0).max(100);
  const Draft = z.object({
    asset: z.enum(["USDC", "XLM"]).default("USDC").describe("What people deposit"),
    style: Style.describe(
      'Where to start. "lend" only lends. "carry" may borrow the other asset to lend it. "liquidity" keeps 30-60% as exchange liquidity. "arbitrage" lends and trades price gaps. The options below change it.',
    ),
    maxPoolPercent: Percent.optional().describe("Most of the money in one lending pool, 50-100"),
    maxBorrowPercent: Percent.optional().describe("Most debt against collateral, 0-40"),
    minLiquidityPercent: Percent.optional().describe("Least kept as exchange liquidity, 0-80"),
    maxLiquidityPercent: Percent.optional().describe("Most kept as exchange liquidity, 0-80"),
    arbitrage: z.boolean().optional().describe("Trade price gaps, only when they end in profit"),
    amount: Amount.describe("First deposit, in that asset. Larger amounts move the rates."),
  });
  const recipeOf = ({ style, amount: _, ...over }: z.infer<typeof Draft>, name = "", fee = 0) => {
    const given = Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined));
    return tidy({ ...STYLES[style], ...given, name, feePercent: fee } as Recipe);
  };
  const draft = async (input: z.infer<typeof Draft>) => {
    const market = marketFor(await observe(), { asset: ASSETS[input.asset].address });
    return { market, decision: decide(market, limitsOf(recipeOf(input)), input.amount) };
  };

  tool(
    "propose_strategy",
    "Try out rules for a strategy: get the best plan they allow right now, without publishing anything.",
    Draft,
    true,
    async (input) => {
      const { market, decision } = await draft(input);
      const { plan, note, evidence } = decision;
      const venues = market.venues.map((v) => v.address);
      return {
        rules: recipeOf(input),
        plan: describePlan({
          plan,
          venues,
          exchanges: market.exchanges.map((x) => x.address),
          asset: market.base,
        }),
        note,
        expectedYearlyReturnBeforeFees: percent(evidence.apr),
      };
    },
  );

  const acts = signer
    ? `Acts at once for ${signer.publicKey}, or returns an unsigned transaction for another account.`
    : "Returns an unsigned transaction. Nothing happens until the account holder signs it.";

  tool(
    "publish_strategy",
    `Publish a strategy other people and agents can join. The creator's first deposit stays in while the strategy is open and other members hold shares. ${acts}`,
    Draft.extend({
      name: z.string().min(1).max(48),
      feePercent: z.number().min(0).max(30).default(10).describe("Your share of members' profit"),
      creator: Account.optional(),
      operator: Account.optional().describe(
        "Account that runs the strategy. Default: Supercargo's hosted agent, which looks after it for free. Give your own account only if you run an agent with its key, because otherwise nobody will.",
      ),
    }),
    false,
    async (input) => {
      const { who, own } = actor(input.creator);
      const asset = ASSETS[input.asset];
      await checkSpend(input.amount, asset.address, own);
      const terms = {
        name: input.name,
        asset: asset.address,
        limits: limitsOf(recipeOf(input)),
        creatorFeeBps: Math.round(input.feePercent * 100),
        minDeposit: 1,
        cooldown: 600,
      };
      const url = `${siteUrl}/app/new`;
      const payment = { who, own, asset: asset.address, amount: toUnits(input.amount) };
      await checkFunds(payment, url);
      const operator = input.operator ?? AGENT;
      const { decision } = await draft(input);
      const tx = await buildPublish(who, operator, terms, decision, input.amount, own);
      const runner = operator === AGENT ? "Supercargo's hosted agent" : operator;
      const does = `Publish "${input.name}" with a first deposit of ${input.amount} ${asset.symbol}, run by ${runner}`;
      return outcome(tx, payment, does, url);
    },
  );

  tool(
    "join_strategy",
    `Deposit into a strategy, in the asset it takes. ${acts}`,
    z.object({ strategy: StrategyId, amount: Amount, account: Account.optional() }),
    false,
    async ({ strategy, amount, account }) => {
      const { who, own } = actor(account);
      const s = await find(strategy);
      await checkSpend(amount, s.asset, own);
      const url = `${siteUrl}/app/strategy/${s.id}`;
      const payment = { who, own, asset: s.asset, amount: toUnits(amount) };
      await checkFunds(payment, url);
      const tx = await buildJoin(s, who, payment.amount, own);
      const does = `Deposit ${amount} ${symbolOf(s)} into "${s.name}"`;
      return outcome(tx, payment, does, url);
    },
  );

  tool(
    "exit_strategy",
    `Take money out of a strategy, with your share of the result. Pays the asset you put in, and any carry profit in the borrowed one. ${acts}`,
    z.object({
      strategy: StrategyId,
      percent: z.number().positive().max(100).default(100).describe("How much of the holding"),
      account: Account.optional(),
    }),
    false,
    async (input) => {
      const { who, own } = actor(input.account);
      const s = await find(input.strategy);
      const { sharesRaw } = await getHolding(s, who);
      const part = BigInt(Math.round(input.percent * 100));
      const shares = (sharesRaw * part) / 10_000n;
      if (shares === 0n) throw new Error("This account has nothing in the strategy.");
      const tx = await buildExit(s, who, shares, own);
      const url = `${siteUrl}/app/strategy/${s.id}`;
      const does = `Take ${fromUnits(shares)} shares out of "${s.name}"`;
      return outcome(tx, { who, own, asset: s.asset }, does, url);
    },
  );

  tool(
    "submit_transaction",
    "Send a transaction that the account holder has signed, and wait until the ledger has it.",
    z.object({ signedTransactionXdr: z.string().min(1).max(100_000) }),
    false,
    async ({ signedTransactionXdr }) => {
      const { hash, status } = await submitSigned(signedTransactionXdr);
      return { status, transaction: explorerUrl("tx", hash) };
    },
  );
}
