import { otherAsset, type Strategy, venueName } from "@supercargo/sdk";
import { symbolOf } from "@/lib/describe";
import { amount } from "@/lib/format";

const FILLS = ["#1c4fd8", "#d98a00", "#0a8f74", "#7340d0", "#c2407a"];

/** Where a strategy's money is right now. */
export function Allocation({ strategy }: { strategy: Strategy }) {
  const { venues, exchanges, liquidity, supplied, idle, debt, lent, plan } = strategy;
  const all = [
    ...venues.map((v, i) => ({
      name: venueName(v),
      value: supplied[i] ?? 0,
      fill: FILLS[i] ?? FILLS[0],
    })),
    ...exchanges.map((x, i) => ({
      name: `Trading fees on ${venueName(x)}`,
      value: liquidity[i] ?? 0,
      fill: FILLS[venues.length + i] ?? FILLS[0],
    })),
    { name: "Not in use", value: idle, fill: "#a9adba" },
  ];
  const total = all.reduce((sum, p) => sum + p.value, 0);
  // Rounding leaves crumbs that would only clutter the list.
  const parts = all.filter((p) => p.value > total * 0.005);
  const { carry } = plan;
  const base = symbolOf(strategy);
  const quote = otherAsset(strategy.asset).symbol;
  return (
    <div>
      <div className="flex h-9 gap-[2px]" aria-hidden>
        {parts.map((p) => (
          <div
            key={p.name}
            className="first:rounded-l-md last:rounded-r-md"
            style={{ width: `${(p.value / total) * 100}%`, background: p.fill }}
          />
        ))}
      </div>
      <ul className="mt-4 grid gap-2">
        {parts.map((p) => (
          <li key={p.name} className="flex items-baseline gap-2.5">
            <span className="size-3 rounded-[3px]" style={{ background: p.fill }} />
            <span>{p.name}</span>
            <span className="ml-auto tabular-nums">
              {amount(p.value)} {base}
            </span>
            <span className="w-14 text-right tabular-nums text-soft">
              {Math.round((p.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
      {carry && (
        <p className="mt-4 border-t border-line pt-4 text-[15px] text-soft">
          Against the {base} in {venueName(venues[carry.borrowFrom] ?? "")}, it borrowed{" "}
          <b className="font-semibold text-ink">
            {amount(debt)} {quote}
          </b>{" "}
          and lent{" "}
          <b className="font-semibold text-ink">
            {amount(lent)} {quote}
          </b>{" "}
          in {venueName(venues[carry.lendTo] ?? "")}, where it earns more than the loan costs.
        </p>
      )}
    </div>
  );
}
