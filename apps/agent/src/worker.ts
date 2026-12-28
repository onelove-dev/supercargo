import { Keypair } from "@stellar/stellar-sdk";
import { keypairSigner } from "@supercargo/sdk";
import { tend } from "./steward.ts";

interface Env {
  AGENT_SECRET: string;
}

/** The hosted agent: one round each time Cloudflare's schedule fires. */
export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await tend(keypairSigner(Keypair.fromSecret(env.AGENT_SECRET)), console.log);
  },
};
