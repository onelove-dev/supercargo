import { AGENT, assetInfo, otherAsset, type Safety, type Strategy, USDC } from "@supercargo/sdk";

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

/** What a dishonest creator could do to a strategy that trades, in words. */
export function dangers(s: Pick<Strategy, "limits" | "operator">, safety: Safety | null): string[] {
  if (!s.limits.trading?.maxLiquidityBps) return [];
  const whole = (n: number) => `${Math.round(n * 100)}%`;
  const who =
    s.operator === AGENT
      ? "Supercargo’s agent runs it, but its creator can choose another key"
      : "It is run by a key its creator chose";
  return safety
    ? [
        `${who}. A dishonest one could make it trade at bad prices. The contract stops trading at a loss of ${whole(safety.maxRecentLoss)}, which refills over a day, and for good at ${whole(safety.maxTotalLoss)}.`,
      ]
    : [
        `${who}. A dishonest one could make it trade at bad prices, and this older version has no limit on the total loss.`,
      ];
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
