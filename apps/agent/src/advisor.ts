import {
  assessRisk,
  type Candidate,
  explain,
  type Limits,
  MAX_NOTE_BYTES,
  type Market,
  type Plan,
  supplyApr,
  utilisation,
} from "@supercargo/sdk";
import { z } from "zod";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "anthropic/claude-opus-5.6";
const PATIENCE_MS = 45_000;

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

const Reply = z.object({
  choices: z
    .array(z.object({ finish_reason: z.string(), message: z.object({ content: z.string() }) }))
    .min(1),
});

const SYSTEM = `You run a lending strategy on Stellar for other people's money.
Code has already scored every plan the strategy's rules allow. Choose one from
the list. Prefer the highest return, unless a plan with nearly the same return
is clearly safer: less debt, less money in a pool that is close to fully lent
out, or a smaller move from the current plan. In the note, say what the plan
does and its main risk, using only the numbers given. Do not promise a return.`;

/**
 * A short list with real alternatives, best first: the best plan for each kind of
 * loan, then the next best plans of any kind until the list is full.
 */
export function shortlist(ranking: Candidate[], size = 6): Candidate[] {
  const seen = new Set<string>();
  const distinct = ranking.filter(({ plan }) => {
    const shape = `${plan.carry?.borrowFrom}-${plan.carry?.lendTo}-${plan.carry?.ltvBps}`;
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
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  const model = process.env.OPENROUTER_MODEL || DEFAULT_MODEL;
  const options = shortlist(ranking);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      signal: AbortSignal.timeout(PATIENCE_MS),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        max_tokens: 8_000,
        // Code has done the maths already, so a little thought is enough.
        reasoning: { effort: "low" },
        provider: { require_parameters: true },
        response_format: {
          type: "json_schema",
          json_schema: { name: "choice", strict: true, schema: z.toJSONSchema(Choice) },
        },
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: question(market, limits, options, current) },
        ],
      }),
    });
    if (!response.ok) throw new Error(`OpenRouter answered ${response.status}`);
    const [first] = Reply.parse(await response.json()).choices;
    if (first?.finish_reason !== "stop") throw new Error("the answer was cut short");
    const choice = Choice.parse(JSON.parse(first.message.content));
    const chosen = options[choice.candidate - 1];
    if (!chosen) throw new Error("it picked a plan that is not on the list");
    if (Buffer.byteLength(choice.note) > MAX_NOTE_BYTES) throw new Error("its note is too long");
    return { plan: chosen.plan, note: choice.note, by: model };
  } catch (error) {
    console.warn(
      `No usable answer from ${model}, using the optimiser: ${(error as Error).message}`,
    );
    return null;
  }
}
