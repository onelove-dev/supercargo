import {
  assetOf,
  borrowApr,
  decide,
  findArbitrage,
  limitsOf,
  type Market,
  marketFor,
  priceGap,
  type Recipe,
  STYLES,
  supplyApr,
  tidy,
  utilisation,
} from "@supercargo/sdk";
import { z } from "zod";
import { ask, type Message } from "./model.ts";

/** What the website sends: the conversation so far, newest last. */
export const Conversation = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(1_500) }))
    .min(1)
    .max(16)
    .refine((all) => all.at(-1)?.role === "user", "The last message must be the person's"),
});

export type Conversation = z.infer<typeof Conversation>;

const Answer = z.object({
  reply: z.string().describe("What to say to the person. Plain words, under 90 words."),
  recipe: z
    .object({
      name: z.string().describe("Two or three words, fitting the idea. No promises."),
      asset: z.enum(["USDC", "XLM"]),
      maxPoolPercent: z.number().describe("50 to 100: most of the money in one lending pool"),
      maxBorrowPercent: z.number().describe("0 to 40: most debt against collateral. 0 = never"),
      minLiquidityPercent: z.number().describe("0 to 80, in tens"),
      maxLiquidityPercent: z.number().describe("0 to 80, in tens"),
      arbitrage: z.boolean(),
      feePercent: z.number().describe("0 to 30: the creator's share of members' profit"),
    })
    .nullable()
    .describe("The strategy, once there is enough to go on. Null while you only answer."),
});

export interface Draft {
  reply: string;
  recipe: Recipe | null;
}

const SYSTEM = `You help people design an investment strategy on Stellar without code.
They describe what they want, and you turn it into a recipe. A contract then
enforces it, an agent runs it, others can join, and the creator earns a share of
their profit.

The building blocks:
- Lending USDC or XLM in Blend pools. Always there. The base of every strategy.
- Borrowing the other asset where it is cheap and lending it where it pays more
  (maxBorrowPercent). More risk. Cannot be combined with a minimum of liquidity.
- Liquidity on exchanges (minLiquidityPercent, maxLiquidityPercent): earns trading
  fees, but half of that money becomes the other asset, so it loses if prices part.
- Arbitrage: buy on one exchange and sell on another in one transaction. It only
  goes through if it ends with a profit, so the money at work is never spent on a
  bad trade. How often there is a chance is unknown.

Rules for you:
- Give a recipe as soon as the wish is clear. Make sensible choices for the rest
  and say which. Ask at most one question, and only if the answer changes a lot.
- If the person changes something, return the whole recipe again.
- Use the figures below when you explain a choice. Never invent one, never
  promise or predict a return, and do not state an expected return for the whole
  strategy: the website works it out and shows it next to your answer.
- This is testnet: the money is not real and rates are far higher than real ones.
- Say the main risk in one sentence.
- If they ask for something the blocks cannot do, say so and offer the nearest.
- Do not give personal financial advice, and stay on this subject.
- No headings, lists or markdown in the reply.`;

const percent = (n: number) => `${(n * 100).toFixed(1)}%`;

/** The figures the model may use. */
export function briefing(live: Market): string {
  const lines: string[] = [];
  for (const asset of ["USDC", "XLM"] as const) {
    const market = marketFor(live, { asset: assetOf({ asset }).address });
    lines.push(`Lending ${asset}:`);
    for (const { name, base } of market.venues) {
      lines.push(
        `- ${name}: pays ${percent(supplyApr(base))}, costs ${percent(borrowApr(base))} to borrow, has lent out ${percent(utilisation(base))}`,
      );
    }
    for (const [style, recipe] of Object.entries(STYLES)) {
      try {
        const { note } = decide(market, limitsOf(recipe), 100);
        lines.push(`- Best plan today for a "${style}" ${asset} strategy: ${note}`);
      } catch {
        lines.push(`- A "${style}" ${asset} strategy has no allowed plan right now.`);
      }
    }
  }
  const usdc = marketFor(live, { asset: assetOf({ asset: "USDC" }).address });
  lines.push("Exchanges for XLM and USDC, against the outside price from Reflector:");
  for (const x of usdc.exchanges) {
    const gap = priceGap(usdc, x);
    const where = Number.isFinite(gap) ? `XLM is ${percent(gap)} from it` : "no outside price";
    lines.push(`- ${x.name}: ${where}, trading fees lately paid ${percent(x.feeApr)} a year`);
  }
  const chance = findArbitrage(usdc, 10);
  lines.push(
    chance
      ? `Arbitrage with 10 USDC right now: buy XLM on ${usdc.exchanges[chance.buy]?.name}, sell on ${usdc.exchanges[chance.sell]?.name}, ends ${chance.profit.toFixed(2)} USDC up. Testnet prices drift apart like this. Real ones rarely do.`
      : "There is no arbitrage right now.",
  );
  return lines.join("\n");
}

/** One turn of the conversation. The recipe is tidied, so it is always valid. */
export async function draft(messages: Message[], live: Market): Promise<Draft> {
  const { reply, recipe } = await ask(
    Answer,
    [{ role: "system", content: `${SYSTEM}\n\nToday's figures:\n${briefing(live)}` }, ...messages],
    3_000,
  );
  return { reply, recipe: recipe && tidy(recipe) };
}
