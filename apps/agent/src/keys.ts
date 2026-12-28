import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { fundTestAccount, getBalance, keypairSigner, type Signer, XLM } from "@supercargo/sdk";

const DIR = new URL("../../../.keys/", import.meta.url);

/**
 * The agent signs with AGENT_SECRET. Without one it makes a testnet key, keeps
 * it in .keys (which git ignores), and funds it with free test XLM.
 */
export async function loadSigner(name = "agent"): Promise<Signer> {
  const signer = keypairSigner(readKeypair(name));
  if ((await getBalance(XLM.address, signer.publicKey)) === 0n) {
    await fundTestAccount(signer.publicKey);
  }
  return signer;
}

function readKeypair(name: string): Keypair {
  const secret = process.env[`${name.toUpperCase()}_SECRET`];
  if (secret) return Keypair.fromSecret(secret);
  const file = new URL(name, DIR);
  if (existsSync(file)) return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  const keypair = Keypair.random();
  mkdirSync(DIR, { recursive: true });
  writeFileSync(file, `${keypair.secret()}\n`, { mode: 0o600 });
  return keypair;
}
