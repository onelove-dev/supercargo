import type { Recipe } from "@supercargo/sdk";

/** Where the chat lives. The agent's server holds the AI key, this site does not. */
const URL =
  process.env.NEXT_PUBLIC_BUILDER_URL ?? "https://supercargo-agent.muxpay-server.workers.dev/draft";

export interface Message {
  role: "user" | "assistant";
  content: string;
}

export interface Draft {
  reply: string;
  recipe: Recipe | null;
}

/** The server accepts this many, so a long talk drops its oldest messages. */
const MOST_MESSAGES = 15;

/**
 * Ask the AI for the next draft. It sees the recipe as it is now, because the
 * person may have changed it by hand since the last answer.
 */
export async function askBuilder(messages: Message[], recipe: Recipe): Promise<Draft> {
  const recent = messages.slice(-MOST_MESSAGES);
  const last = recent.at(-1);
  const body = {
    messages: [
      ...recent.slice(0, -1),
      { role: "user", content: `${last?.content}\n\nMy draft now: ${JSON.stringify(recipe)}` },
    ],
  };
  let response: Response;
  try {
    response = await fetch(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new Error("The AI could not be reached. Try again, or start from a template.");
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error ?? "The AI did not answer. Try again.");
  return answer;
}

const IDEA = "supercargo-idea";

/** Carry a wish typed on the home page over to the builder. */
export const keepIdea = (idea: string) => sessionStorage.setItem(IDEA, idea);
export function takeIdea(): string | null {
  const idea = sessionStorage.getItem(IDEA);
  sessionStorage.removeItem(IDEA);
  return idea;
}
