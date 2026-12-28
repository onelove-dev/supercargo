import { z } from "zod";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_MODEL = "anthropic/claude-opus-5.6";
const PATIENCE_MS = 45_000;

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

const Reply = z.object({
  choices: z
    .array(z.object({ finish_reason: z.string(), message: z.object({ content: z.string() }) }))
    .min(1),
});

export const modelName = () => process.env.OPENROUTER_MODEL || DEFAULT_MODEL;
export const hasModel = () => Boolean(process.env.OPENROUTER_API_KEY);

/** Ask the model for an answer in exactly this shape. Throws if it gives none. */
export async function ask<S extends z.ZodType>(
  schema: S,
  messages: Message[],
  maxTokens = 8_000,
): Promise<z.infer<S>> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    signal: AbortSignal.timeout(PATIENCE_MS),
    headers: {
      authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: modelName(),
      max_tokens: maxTokens,
      // Code does the maths, so a little thought is enough.
      reasoning: { effort: "low" },
      provider: { require_parameters: true },
      response_format: {
        type: "json_schema",
        json_schema: { name: "answer", strict: true, schema: z.toJSONSchema(schema) },
      },
      messages,
    }),
  });
  if (!response.ok) throw new Error(`OpenRouter answered ${response.status}`);
  const [first] = Reply.parse(await response.json()).choices;
  if (first?.finish_reason !== "stop") throw new Error("the answer was cut short");
  return schema.parse(JSON.parse(first.message.content));
}
