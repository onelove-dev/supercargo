import type { McpServer } from "@modelcontextprotocol/server";
import {
  borrowApr,
  buildExit,
  buildJoin,
  buildPublish,
  type Decision,
  decide,
  explorerUrl,
  fromUnits,
  getDecision,
  getDecisions,
  getHolding,
  getStrategy,
  isStrategy,
  type Limits,
  listStrategies,
  NETWORK,
  observe,
  replay,
  type Signer,
  type Strategy,
  send,
  submitSigned,
  supplyApr,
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
   * With a signer the tools act for that account, up to `maxSpend` XLM a call.
   * Without one they return unsigned transactions and never hold a key.
   */
  signer?: Signer;
  maxSpend?: number;
}

const Account = z.string().regex(/^G[A-Z2-7]{55}$/, "A Stellar account starts with G");
const StrategyId = z.string().regex(/^C[A-Z2-7]{55}$/, "A strategy id starts with C");
const Amount = z.number().positive().max(1_000_000_000);
const Style = z.enum(["lend", "carry"]);

const percent = (n: number | null) => (n === null ? null : `${(n * 100).toFixed(2)}%`);
const time = (seconds: number) => new Date(seconds * 1000).toISOString();

const limitsFor = (style: z.infer<typeof Style>): Limits => ({
  maxWeightBps: 7_000,
  maxLtvBps: style === "carry" ? 4_000 : 0,
});

function describePlan(plan: Strategy["plan"], venues: string[]) {
  const name = (i: number) => venueName(venues[i] ?? "");
  return {
    lend: plan.weightsBps.map((w, i) => ({ venue: name(i), share: `${w / 100}%` })),
    carry: plan.carry && {
      borrowUsdcIn: name(plan.carry.borrowFrom),
      lendUsdcIn: name(plan.carry.lendTo),
      debtShareOfCollateral: `${plan.carry.ltvBps / 100}%`,
    },
  };
}

function summary(s: Strategy, siteUrl: string) {
  return {
    id: s.id,
    name: s.name,
    open: s.open,
    expectedYearlyReturnAfterFees: percent(s.apr),
    returnSinceLaunch: percent(s.sharePrice - 1),
    valueXlm: s.value,
    members: s.members,
    minDepositXlm: s.minDeposit,
    creatorShareOfProfit: `${s.creatorFeeBps / 100}%`,
    supercargoShareOfProfit: `${s.protocolFeeBps / 100}%`,
    canBorrow: s.limits.maxLtvBps > 0,
    url: `${siteUrl}/app/strategy/${s.id}`,
  };
}

/** Register every Supercargo tool. Used by the hosted and the local server. */
export function registerTools(server: McpServer, options: ToolOptions): void {
  const { siteUrl, signer, maxSpend = 100 } = options;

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

  const checkSpend = (amount: number, own?: Signer) => {
    if (own && amount > maxSpend) {
      throw new Error(`This server may spend at most ${maxSpend} XLM per call (MAX_SPEND_XLM).`);
    }
  };

  const outcome = async (
    tx: Parameters<typeof send>[0],
    own: Signer | undefined,
    does: string,
    url: string,
  ) => {
    if (own) {
      const { hash, result } = await send(tx);
      const value = typeof result === "string" ? { strategy: result } : {};
      return { done: does, ...value, transaction: explorerUrl("tx", hash) };
    }
    tx.result.unwrap();
    return {
      willDo: does,
      next: `Not sent yet. Sign this within 5 minutes and pass it to submit_transaction, or do it in a browser: ${url}`,
      networkPassphrase: NETWORK.passphrase,
      unsignedTransactionXdr: tx.built?.toXDR(),
    };
  };

  tool(
    "get_market",
    "Live lending and borrowing rates in every pool a strategy can use, from the Stellar ledger.",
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
        xlmPriceUsd: market.basePrice,
        venues: market.venues.map((v) => ({
          name: v.name,
          address: v.address,
          xlm: asset(v.base),
          usdc: asset(v.quote),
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
      const decisions = await getDecisions(s, 5);
      return {
        ...summary(s, siteUrl),
        limits: {
          mostInOneVenue: `${s.limits.maxWeightBps / 100}%`,
          mostDebtAgainstCollateral: `${s.limits.maxLtvBps / 100}%`,
          secondsBetweenMoves: s.cooldown,
        },
        plan: describePlan(s.plan, s.venues),
        debtUsdc: s.debt,
        lentUsdc: s.lent,
        creator: s.creator,
        operator: s.operator,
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
    "Run a past decision again from the market data stored with it on chain, and compare. Shows whether the recorded reasoning holds up.",
    z.object({ strategy: StrategyId, index: z.number().int().min(0) }),
    true,
    async ({ strategy, index }) => {
      await find(strategy);
      const d = await getDecision(strategy, index);
      if (!d) throw new Error("There is no such decision.");
      if (!d.evidence) return { index, note: d.note, checkable: false };
      const r = replay(d.plan, d.evidence);
      return {
        index,
        time: time(d.time),
        note: d.note,
        checkable: true,
        resultMatches: r.matches,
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
          valueXlm: h.value,
          paidXlm: h.paid,
        }));
    },
  );

  const Draft = z.object({
    style: Style.describe('"lend" only lends XLM. "carry" also borrows USDC to lend elsewhere.'),
    amountXlm: Amount.describe("First deposit. Larger amounts move the rates."),
  });
  const draft = async ({ style, amountXlm }: z.infer<typeof Draft>): Promise<Decision> =>
    decide(await observe(), limitsFor(style), amountXlm);

  tool(
    "propose_strategy",
    "Work out the best plan for the market right now, without publishing anything.",
    Draft,
    true,
    async (input) => {
      const { plan, note, evidence } = await draft(input);
      return {
        plan: describePlan(
          plan,
          evidence.market.venues.map((v) => v.address),
        ),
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
      operator: Account.optional().describe("Account that may rebalance. Default: the creator."),
    }),
    false,
    async (input) => {
      const { who, own } = actor(input.creator);
      checkSpend(input.amountXlm, own);
      const terms = {
        name: input.name,
        limits: limitsFor(input.style),
        creatorFeeBps: Math.round(input.feePercent * 100),
        minDeposit: 1,
        cooldown: 600,
      };
      const operator = input.operator ?? who;
      const tx = await buildPublish(who, operator, terms, await draft(input), input.amountXlm, own);
      const does = `Publish "${input.name}" with a first deposit of ${input.amountXlm} XLM`;
      return outcome(tx, own, does, `${siteUrl}/app/new`);
    },
  );

  tool(
    "join_strategy",
    `Deposit XLM into a strategy. ${acts}`,
    z.object({ strategy: StrategyId, amountXlm: Amount, account: Account.optional() }),
    false,
    async ({ strategy, amountXlm, account }) => {
      const { who, own } = actor(account);
      checkSpend(amountXlm, own);
      const s = await find(strategy);
      const tx = await buildJoin(s, who, toUnits(amountXlm), own);
      const url = `${siteUrl}/app/strategy/${s.id}`;
      return outcome(tx, own, `Deposit ${amountXlm} XLM into "${s.name}"`, url);
    },
  );

  tool(
    "exit_strategy",
    `Take money out of a strategy, with your share of the result. Pays ${XLM.symbol}, and any carry profit in ${USDC.symbol}. ${acts}`,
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
      return outcome(tx, own, `Take ${fromUnits(shares)} shares out of "${s.name}"`, url);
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
