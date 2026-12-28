import { assetInfo, otherAsset, type Strategy, USDC } from "@supercargo/sdk";

export const symbolOf = (s: Pick<Strategy, "asset">) => assetInfo(s.asset).symbol;

/** Sort order for lists: dollar strategies, then the rest. */
export const dollarsFirst = (a: Strategy, b: Strategy) =>
  Number(b.asset === USDC.address) - Number(a.asset === USDC.address);

/** What a strategy does, in a few words. */
export function describe(s: Pick<Strategy, "asset" | "limits">): string {
  const other = otherAsset(s.asset).symbol;
  const { maxLtvBps, trading } = s.limits;
  const also = [
    maxLtvBps > 0 && `may borrow some ${other}`,
    trading && trading.maxLiquidityBps > 0 && "earns trading fees",
    trading?.arbitrage && "trades price gaps",
  ].filter(Boolean);
  const lends = `Lends ${symbolOf(s)}`;
  return also.length > 0 ? [lends, ...also].join(", ") : `${lends} only`;
}

/** "anthropic/claude-opus-5.6" becomes "Claude Opus 5.6". */
export function decider(by: string | undefined): string {
  if (!by) return "the operator";
  if (by === "optimiser") return "the optimiser";
  const model = by.split("/")[1];
  if (!model) return by;
  const words = model.split("-");
  const name = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  // The chain cannot prove which model it was.
  return `${name}, according to the operator`;
}
