import { isOpen, type Market, rank, supplyApr } from "@supercargo/sdk";
import { percent } from "@/lib/format";

const EXAMPLE = 1_000;
const LEND_ONLY = { maxWeightBps: 7_000, maxLtvBps: 0, trading: null };

const millions = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)} million` : `$${Math.round(n / 1_000)} thousand`;

/** Real pools, and what our lend-only rules would do with them today. */
export function Mainnet({ market }: { market: Market }) {
  const best = rank(market, LEND_ONLY, EXAMPLE)[0];
  const weights = best?.plan.weightsBps ?? [];
  const used = market.venues
    .map((v, i) => ({ name: v.name, share: (weights[i] ?? 0) / 100 }))
    .filter((v) => v.share > 0);
  const idle = 100 - used.reduce((sum, v) => sum + v.share, 0);
  const restricted = market.venues.filter((v) => !isOpen(v)).length;
  return (
    <div className="panel p-5 sm:p-7">
      <h3 className="text-[19px]">What real pools pay for USDC today</h3>
      <ul className="mt-4">
        {market.venues.map((v) => (
          <li
            key={v.address}
            className="flex items-center justify-between gap-4 border-b border-line py-3.5"
          >
            <span>
              {v.name}
              <span className="block text-[14px] text-soft">Holds {millions(v.base.supplied)}</span>
            </span>
            {isOpen(v) ? (
              <b className="text-[22px] tabular-nums">{percent(supplyApr(v.base))}</b>
            ) : (
              <span className="text-soft">Not used: the pool is restricted</span>
            )}
          </li>
        ))}
      </ul>
      {best && used.length > 0 && (
        <p className="mt-5">
          With $1,000 and lend-only rules, the agent would put{" "}
          {used.map((v) => `${v.share}% in ${v.name}`).join(" and ")}
          {idle > 0 && ` and keep ${idle}% aside, since its rules cap each pool`}. That earns about{" "}
          <b>{percent(best.apr)} a year</b> before fees.
        </p>
      )}
      <p className="mt-4 text-[14px] text-soft">
        Read from Stellar’s main network.
        {restricted > 0 &&
          " The agent does not use pools that are restricted, for example to stop new loans."}{" "}
        Supercargo itself runs on the test network for now.
      </p>
    </div>
  );
}
