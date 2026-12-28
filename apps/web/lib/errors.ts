import { TransactionFailed } from "@supercargo/sdk";

const CONTRACT: Record<string, string> = {
  4: "This strategy is closed to new deposits.",
  5: "That is below the smallest deposit this strategy takes.",
  6: "The price moved too far while you were confirming. Try again.",
  7: "You do not hold that much in this strategy.",
  8: "That would leave too little in the strategy. Take out a little less, or all of it if nobody else holds a share.",
  9: "The creator's first deposit stays in while the strategy is open and other members hold shares.",
  12: "The price feed is out of date. Try again when it updates.",
  17: "The exchanges disagree about the price right now, so the contract will not trade. Try again later.",
  19: "That trade would not have ended with a profit, so nothing happened.",
  15: "There is nothing to collect.",
};

/** Turn a wallet, network or contract error into a sentence for people. */
export function explainError(error: unknown): string {
  if (error instanceof TransactionFailed) return error.message;
  const text =
    error instanceof Error ? error.message : ((error as { message?: string })?.message ?? "");
  const code = text.match(/Error\(Contract, #(\d+)\)/)?.[1];
  if (code && CONTRACT[code]) return CONTRACT[code];
  if (/reject|declin|denied|cancel|closed the modal/i.test(text)) return "You cancelled it.";
  if (/trustline/i.test(text)) return "This account is not set up for USDC yet. Get some first.";
  if (/resulting balance is not within|insufficient|underfunded|#10\)/i.test(text)) {
    return "This account does not have enough. Keep a little XLM for fees.";
  }
  if (/not found|does not exist/i.test(text)) return "This account has no testnet XLM yet.";
  return text.length > 0 && text.length < 160 ? text : "That did not go through. Try again.";
}
