import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  type Candidate,
  explain,
  type Limits,
  MAX_NOTE_BYTES,
  type Market,
  type Plan,
  rank,
} from "@supercargo/sdk";
import { z } from "zod";

const MODEL = "claude-opus-5-6";

export interface Pick {
  plan: Plan;
  note: string;
  by: string;
}

const Choice = z.object({
  candidate: z.number().int().describe("Number of the chosen plan"),
  note: z
    .string()
    .describe("Two or three plain sentences for the people whose money this is, under 500 letters"),
});

const SYSTEM = `You run a lending strategy on Stellar for other people's money.
Code has already scored every plan the mandate allows. Choose one from the list.
Prefer the highest return, unless a plan with nearly the same return is clearly
safer: less debt, less money in a pool that is close to fully borrowed, or a
smaller move from the current plan. In the note, say what the plan does and the
main risk, using only the numbers given. Do not promise a return.`;

/** The best plan for each distinct shape, so the choice is a real one. */
export function shortlist(ranking: Candidate[], size = 6): Candidate[] {
  const seen = new Set<string>();
  const distinct = ranking.filter(({ plan }) => {
    const shape = `${plan.carry?.borrowFrom}-${plan.carry?.lendTo}-${plan.carry?.ltvBps}`;
    if (seen.has(shape)) return false;
    seen.add(shape);
    return true;
  });
  return distinct.slice(0, size);
}

/**
 * Let Claude choose between plans that code has already found valid. It cannot
 * invent one. Returns `null` when there is no key or no usable answer, and the
 * optimiser's first choice stands.
 */
export async function advise(
  market: Market,
  limits: Limits,
  amount: number,
  current: Plan | null,
): Promise<Pick | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const options = shortlist(rank(market, limits, amount));
  const lines = options.map((c, i) => `${i + 1}. ${explain(market, c)}`);
  const now = current ? `The current plan is ${JSON.stringify(current)}.` : "No plan yet.";
  try {
    const reply = await new Anthropic().messages.parse({
      model: MODEL,
      max_tokens: 16_000,
      system: SYSTEM,
      output_config: { effort: "medium", format: zodOutputFormat(Choice) },
      messages: [{ role: "user", content: `${now}\n\nPlans:\n${lines.join("\n")}` }],
    });
    const choice = reply.stop_reason === "end_turn" ? reply.parsed_output : null;
    const chosen = choice && options[choice.candidate - 1];
    if (!chosen || Buffer.byteLength(choice.note) > MAX_NOTE_BYTES) return null;
    return { plan: chosen.plan, note: choice.note, by: MODEL };
  } catch (error) {
    console.warn(`Claude was not available, using the optimiser: ${(error as Error).message}`);
    return null;
  }
}
