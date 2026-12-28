import { Keypair } from "@stellar/stellar-sdk";
import { keypairSigner, observe } from "@supercargo/sdk";
import { Conversation, draft } from "./builder.ts";
import { hasModel } from "./model.ts";
import { tend } from "./steward.ts";

interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  AGENT_SECRET: string;
  /** Websites that may use the chat. */
  SITES: string;
  /** Answers the chat may give a day, for everyone together. Each one costs money. */
  CHATS_PER_DAY: string;
  PER_VISITOR: Limiter;
  USAGE: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
  };
}

const MAX_BODY = 30_000;

/** Cloudflare's free plan allows 50 calls per run. Six strategies and a move fit in that. */
const PER_ROUND = 6;
/** The time between runs, as in wrangler.jsonc. */
const EVERY_MS = 600_000;

/** The strategy builder's side of the chat. It drafts, and can touch nothing. */
async function chat(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("origin") ?? "";
  const headers = {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "content-type",
    vary: "origin",
  };
  const say = (status: number, body: unknown) => Response.json(body, { status, headers });

  if (!env.SITES.split(" ").includes(origin)) return new Response("Not found", { status: 404 });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST" || new URL(request.url).pathname !== "/draft") {
    return say(404, { error: "Not found" });
  }
  const text = await request.text();
  if (text.length > MAX_BODY) return say(413, { error: "That is too long." });
  let conversation: Conversation;
  try {
    conversation = Conversation.parse(JSON.parse(text));
  } catch {
    return say(400, { error: "That message could not be read." });
  }

  const visitor = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await env.PER_VISITOR.limit({ key: visitor })).success) {
    return say(429, { error: "That was quick. Wait a minute and try again." });
  }
  const today = `chats-${new Date().toISOString().slice(0, 10)}`;
  const used = Number(await env.USAGE.get(today)) || 0;
  if (!hasModel() || used >= Number(env.CHATS_PER_DAY)) {
    return say(503, { error: "The AI has had enough questions for today. Start from a template." });
  }
  await env.USAGE.put(today, String(used + 1), { expirationTtl: 172_800 });

  try {
    return say(200, await draft(conversation.messages, await observe()));
  } catch (error) {
    console.warn(`The builder gave no answer: ${(error as Error).message}`);
    return say(502, { error: "The AI did not answer. Try again, or start from a template." });
  }
}

export default {
  /** The hosted agent: one round each time Cloudflare's schedule fires. */
  async scheduled(event: { scheduledTime: number }, env: Env): Promise<void> {
    const round = Math.floor(event.scheduledTime / EVERY_MS);
    const signer = keypairSigner(Keypair.fromSecret(env.AGENT_SECRET));
    await tend(signer, console.log, { round, most: PER_ROUND });
  },
  fetch: chat,
};
