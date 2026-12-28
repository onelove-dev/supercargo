import { assetInfo, otherAsset, type Strategy, USDC } from "@supercargo/sdk";

export const symbolOf = (s: Pick<Strategy, "asset">) => assetInfo(s.asset).symbol;

/** Sort order for lists: dollar strategies, then the rest. */
export const dollarsFirst = (a: Strategy, b: Strategy) =>
  Number(b.asset === USDC.address) - Number(a.asset === USDC.address);

/** What a strategy does, in a few words. */
export function describe(s: Pick<Strategy, "asset" | "limits">): string {
  const base = symbolOf(s);
  return s.limits.maxLtvBps > 0
    ? `Lends ${base}, may borrow some ${otherAsset(s.asset).symbol}`
    : `Lends ${base} only`;
}

/** "anthropic/claude-sonnet-5.6" becomes "Claude Sonnet 5.6". */
export function decider(by: string | undefined): string {
  if (!by) return "the operator";
  if (by === "optimiser") return "the optimiser";
  const model = by.split("/")[1];
  if (!model) return by;
  const words = model.split("-");
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}
