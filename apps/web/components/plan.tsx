import { type Strategy, venueName } from "@supercargo/sdk";
import { amount } from "@/lib/format";

const FILLS = ["#1c4fd8", "#d98a00", "#0a8f74", "#7340d0"];

/** Where a strategy's money is right now. */
export function Allocation({ strategy }: { strategy: Strategy }) {
  const { venues, supplied, idle, debt, lent, plan } = strategy;
  const parts = [
    ...venues.map((v, i) => ({
      name: venueName(v),
      value: supplied[i] ?? 0,
      fill: FILLS[i] ?? FILLS[0],
    })),
    { name: "Not lent", value: idle, fill: "#a9adba" },
  ].filter((p) => p.value > 0.005);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  const { carry } = plan;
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
            <span className="ml-auto tabular-nums">{amount(p.value)} XLM</span>
            <span className="w-14 text-right tabular-nums text-soft">
              {Math.round((p.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
      {carry && (
        <p className="mt-4 border-t border-line pt-4 text-[15px] text-soft">
          Against the XLM in {venueName(venues[carry.borrowFrom] ?? "")}, it borrowed{" "}
          <b className="font-semibold text-ink">{amount(debt)} USDC</b> and lent{" "}
          <b className="font-semibold text-ink">{amount(lent)} USDC</b> in{" "}
          {venueName(venues[carry.lendTo] ?? "")}, where it earns more than the loan costs.
        </p>
      )}
    </div>
  );
}
