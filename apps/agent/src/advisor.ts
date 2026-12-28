import {
  assessRisk,
  type Candidate,
  explain,
  type Limits,
  MAX_NOTE_BYTES,
  type Market,
  type Plan,
  priceGap,
  supplyApr,
  utilisation,
} from "@supercargo/sdk";
import { z } from "zod";
import { ask, hasModel, modelName } from "./model.ts";

export interface Pick {
  plan: Plan;
  note: string;
  by: string;
}

const Choice = z.object({
  candidate: z.int().describe("Number of the chosen plan"),
  note: z
    .string()
    .describe("Two or three plain sentences for the people whose money this is, under 500 letters"),
});

const SYSTEM = `You run a strategy on Stellar for other people's money. It lends, and may
borrow or provide liquidity on exchanges if its rules say so.
Code has already scored every plan the strategy's rules allow. Choose one from
the list. Prefer the highest return, unless a plan with nearly the same return
is clearly safer: less debt, less money in a pool that is close to fully lent
out, less exposure to another asset, or a smaller move from the current plan. In the note, say what the plan
does and its main risk, using only the numbers given. Do not promise a return.`;

/**
 * A short list with real alternatives, best first: the best plan for each kind of
 * loan or liquidity, then the next best plans of any kind until the list is full.
 */
export function shortlist(ranking: Candidate[], size = 6): Candidate[] {
  const seen = new Set<string>();
  const distinct = ranking.filter(({ plan }) => {
    const shape = `${plan.liquidityBps}-${plan.carry?.borrowFrom}-${plan.carry?.lendTo}-${plan.carry?.ltvBps}`;
    if (seen.has(shape)) return false;
    seen.add(shape);
    return true;
  });
  const others = ranking.filter((c) => !distinct.includes(c));
  return [...distinct, ...others].slice(0, size).sort((a, b) => b.apr - a.apr);
}

function question(market: Market, limits: Limits, options: Candidate[], current: Plan | null) {
  const percent = (n: number) => `${(n * 100).toFixed(2)}%`;
  const pools = market.venues.map(
    (v) =>
      `- ${v.name}: pays ${percent(supplyApr(v.base))}, has lent out ${percent(utilisation(v.base))}`,
  );
  const exchanges = market.exchanges.map(
    (x) =>
      `- ${x.name}: price ${percent(priceGap(market, x))} from the reference, fees lately paid ${percent(x.feeApr)} a year`,
  );
  if (limits.trading) pools.push(...exchanges);
  const plans = options.map((c, i) => {
    const { level, reasons } = assessRisk(market, limits, c.plan);
    return `${i + 1}. ${explain(market, c)} Risk: ${level}. ${reasons.join(" ")}`;
  });
  const now = current ? `The current plan is ${JSON.stringify(current)}.` : "There is no plan yet.";
  return `${now}\n\nPools:\n${pools.join("\n")}\n\nPlans:\n${plans.join("\n")}`;
}

/**
 * Let a language model choose between plans that code has already found valid.
 * It cannot invent one. Returns `null` when there is no key or no usable
 * answer, and the optimiser's first choice stands.
 */
export async function advise(
  market: Market,
  limits: Limits,
  ranking: Candidate[],
  current: Plan | null,
): Promise<Pick | null> {
  if (!hasModel()) return null;
  const options = shortlist(ranking);
  try {
    const choice = await ask(Choice, [
      { role: "system", content: SYSTEM },
      { role: "user", content: question(market, limits, options, current) },
    ]);
    const chosen = options[choice.candidate - 1];
    if (!chosen) throw new Error("it picked a plan that is not on the list");
    if (Buffer.byteLength(choice.note) > MAX_NOTE_BYTES) throw new Error("its note is too long");
    return { plan: chosen.plan, note: choice.note, by: modelName() };
  } catch (error) {
    console.warn(
      `No usable answer from ${modelName()}, using the optimiser: ${(error as Error).message}`,
    );
    return null;
  }
}
