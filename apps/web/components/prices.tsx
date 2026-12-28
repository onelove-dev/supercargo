import { type Market, marketFor, priceGap, USDC } from "@supercargo/sdk";
import { percent } from "@/lib/format";

/** The furthest from the outside price at which our strategies still trade. */
const LIMIT = 0.05;

/** What the contract compares before it puts money on an exchange. */
export function Prices({ market }: { market: Market }) {
  const seen = marketFor(market, { asset: USDC.address });
  const row = "flex items-center justify-between gap-4 border-b border-line py-3.5";
  return (
    <div className="panel p-5 sm:p-7">
      <h3 className="text-[19px]">The price of one XLM, right now</h3>
      <ul className="mt-4">
        <li className={row}>
          <span>
            Reflector
            <span className="block text-[14px] text-soft">Prices from outside Stellar</span>
          </span>
          <b className="text-[20px] tabular-nums">${seen.rate.toFixed(4)}</b>
        </li>
        {seen.exchanges.map((x) => {
          const gap = priceGap(seen, x);
          const fine = Math.abs(gap) <= LIMIT;
          return (
            <li key={x.address} className={row}>
              <span>
                {x.name}
                <span className={`block text-[14px] ${fine ? "text-gain" : "text-alarm"}`}>
                  {percent(Math.abs(gap))} {gap < 0 ? "below" : "above"}
                  {fine ? ", close enough" : ", too far to trust"}
                </span>
              </span>
              <b className="text-[20px] tabular-nums">${(x.base / x.quote).toFixed(4)}</b>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-[14px] text-soft">
        Live from Stellar’s test network, where few people trade and prices drift. The limit here is{" "}
        {percent(LIMIT, 0)}.
      </p>
    </div>
  );
}
