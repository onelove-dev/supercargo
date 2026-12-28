import { registerTools } from "@supercargo/mcp";
import { createMcpHandler } from "mcp-handler";

// The hosted server holds no key. It reads the ledger and prepares transactions
// that the caller signs.
const handler = (request: Request) =>
  createMcpHandler((server) => {
    registerTools(server, { siteUrl: new URL(request.url).origin });
  })(request);

export { handler as GET, handler as POST };
