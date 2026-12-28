import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Keypair } from "@stellar/stellar-sdk";
import { keypairSigner } from "@supercargo/sdk";
import { registerTools } from "./tools.ts";

// Set MCP_SECRET to let the tools act for that account. Without it they only
// return unsigned transactions.
const secret = process.env.MCP_SECRET;
const signer = secret ? keypairSigner(Keypair.fromSecret(secret)) : undefined;

serveStdio(() => {
  const server = new McpServer({ name: "supercargo", version: "0.1.0" });
  registerTools(server, {
    siteUrl: process.env.SITE_URL ?? "http://localhost:3000",
    signer,
    maxSpend: Number(process.env.MAX_SPEND_XLM ?? 100),
  });
  return server;
});
