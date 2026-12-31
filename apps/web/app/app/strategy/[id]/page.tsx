import { AGENT, explorerUrl, venueName } from "@supercargo/sdk";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { TestnetNote, Unreachable } from "@/components/chrome";
import { Decisions } from "@/components/decisions";
import { NameFlags } from "@/components/flag";
import { Allocation } from "@/components/plan";
import { PriceChart } from "@/components/price-chart";
import { RiskReasons } from "@/components/risk";
import { Trade } from "@/components/trade";
import { loadStrategy } from "@/lib/data";
import { dangers, describe, fromGaps, symbolOf } from "@/lib/describe";
import { ago, amount, percent, shorten, signed } from "@/lib/format";

export const revalidate = 20;

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await loadStrategy((await params).id);
  return { title: page?.strategy.name ?? "Strategy" };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 border-t border-line pt-8">
      <h2 className="mb-5 text-[24px]">{title}</h2>
      {children}
    </section>
  );
}

function Account({ id }: { id: string }) {
  return (
    <a
      className="text-signal underline underline-offset-2"
      href={explorerUrl("account", id)}
      target="_blank"
      rel="noreferrer"
    >
      {id === AGENT ? "Supercargo’s agent" : shorten(id)}
    </a>
  );
}

const minutes = (seconds: number) => {
  const [n, unit] =
    seconds >= 3600 ? [seconds / 3600, "hour"] : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};

const moment = (seconds: number) =>
  `${new Date(seconds * 1000).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" })} UTC`;

export default async function StrategyPage({ params }: Props) {
  const page = await loadStrategy((await params).id);
  if (page === undefined) notFound();
  if (page === null) return <Unreachable />;
  const { strategy: s, decisions, trades, safety } = page;
  const figures = [
    ["Yearly rate now, after fees", percent(s.apr)],
    ["One share since launch", signed(s.sharePrice - 1)],
    ["Holds", `${amount(s.value, 0)} ${symbolOf(s)}`],
    ["Members", String(s.members)],
  ];
  const gaps = fromGaps(s);
  const { trading } = s.limits;
  // Only money that goes into exchange liquidity can be traded at a loss.
  const lossRule: [string, ReactNode][] = trading?.maxLiquidityBps
    ? [
        [
          "Most that moves can lose",
          safety
            ? `${percent(safety.maxRecentLoss, 0)}, refilling over a day, and ${percent(safety.maxTotalLoss, 0)} in all`
            : "No limit on the total",
        ],
      ]
    : [];
  const rules: [string, ReactNode][] = [
    ["Lending pools it may use", s.venues.map(venueName).join(" and ")],
    ["Most in one pool", `${s.limits.maxWeightBps / 100}% each time a plan is set`],
    [
      "Most it may borrow",
      s.limits.maxLtvBps > 0 ? `${s.limits.maxLtvBps / 100}% of its collateral` : "Nothing",
    ],
    ...(trading
      ? ([
          ["Exchanges it may use", s.exchanges.map(venueName).join(", ")],
          [
            "Share earning trading fees",
            trading.maxLiquidityBps > 0
              ? `${trading.minLiquidityBps / 100}% to ${trading.maxLiquidityBps / 100}%`
              : "None",
          ],
          ["Price gaps", trading.arbitrage ? "Only when it ends with a profit" : "Not traded"],
          ["Furthest from the outside price", `${trading.maxGapBps / 100}%`],
          ...lossRule,
        ] satisfies [string, ReactNode][])
      : []),
    ["Shortest time between moves", minutes(s.cooldown)],
    [
      "Share of your profit",
      `${s.creatorFeeBps / 100}% to the creator, ${s.protocolFeeBps / 100}% to Supercargo`,
    ],
    ["Created by", <Account key="c" id={s.creator} />],
    ["Run by, for now", <Account key="o" id={s.operator} />],
    [
      "Contract",
      <a
        key="k"
        className="text-signal underline underline-offset-2"
        href={explorerUrl("contract", s.id)}
        target="_blank"
        rel="noreferrer"
      >
        {shorten(s.id)}
      </a>,
    ],
  ];
  const handover = safety ? ", who takes over a day later" : " at once";
  return (
    <div className="grid grid-cols-1 items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 lg:col-start-1">
        <NameFlags name={s.name} size={44} />
        <h1 className="mt-4 text-[38px] sm:text-[46px]">{s.name}</h1>
        <p className="mt-2 text-[17px] text-soft">{describe(s)}</p>
        <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
          {figures.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col justify-between gap-1">
              <dt className="text-[14px] leading-snug text-soft">{label}</dt>
              <dd className="text-[24px] font-bold tracking-tight tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {gaps && (
          <p className="mt-5 rounded-lg bg-wash p-4">
            <b className="font-semibold">
              Do not expect that growth again. It came {gaps} from price gaps:
            </b>{" "}
            {amount(s.tradeProfit)} {symbolOf(s)} in {s.trades}{" "}
            {s.trades === 1 ? "trade" : "trades"}, before fees. Such gaps last on the test network
            because hardly anyone trades there. The yearly rate counts lending
            {s.limits.maxLtvBps > 0 ? ", loans" : ""}
            {trading?.maxLiquidityBps ? " and trading fees" : ""} only.
          </p>
        )}
        <TestnetNote className="mt-5" />
        {safety?.next && (
          <p className="mt-5 rounded-lg bg-[#fff3cc] p-4">
            <b className="font-semibold">Someone else takes over on {moment(safety.next.from)}.</b>{" "}
            The creator chose another key, <Account id={safety.next.operator} />, to run this
            strategy. If you do not trust it, leave before then.
          </p>
        )}
      </div>
      <aside className="min-w-0 lg:sticky lg:top-[92px] lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <Trade strategy={s} />
      </aside>
      <div className="grid min-w-0 grid-cols-1 gap-10 lg:col-start-1">
        <Section title="Where the money is">
          <Allocation strategy={s} />
        </Section>
        <Section title="What could go wrong">
          <RiskReasons risk={s.risk} more={dangers(s, safety)} />
        </Section>
        <Section title="Growth of one share">
          <PriceChart history={s.history} />
        </Section>
        {trading?.arbitrage && (
          <Section title="Price gaps it traded">
            {trades.length === 0 ? (
              <p className="text-soft">
                None yet. It trades only when a gap is worth more than the fees.
              </p>
            ) : (
              <>
                <p className="mb-4">
                  {s.trades} {s.trades === 1 ? "trade" : "trades"} so far, worth{" "}
                  <b className="tabular-nums">
                    {amount(s.tradeProfit)} {symbolOf(s)}
                  </b>
                  . The profit goes into one lending pool, so that pool can hold more than its share
                  for a while. Then the agent spreads the money out again.
                </p>
                <ul>
                  {trades.slice(0, 5).map((t) => (
                    <li
                      key={`${t.time}-${t.amount}`}
                      className="flex justify-between gap-4 border-t border-line py-3"
                    >
                      <span>
                        Bought on {t.buy}, sold on {t.sell}
                        <span className="block text-[14px] text-soft" suppressHydrationWarning>
                          With {amount(t.amount)} {symbolOf(s)}, {ago(t.time)}
                        </span>
                      </span>
                      <b className="text-gain tabular-nums">+{amount(t.profit)}</b>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>
        )}
        <Section title="Every plan, and the reason for it">
          <Decisions decisions={decisions} limits={s.limits} />
        </Section>
        <Section title="Rules nobody can change">
          <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
            {rules.map(([label, value]) => (
              <div
                key={label}
                className="flex min-w-0 justify-between gap-4 border-b border-line py-3"
              >
                <dt className="text-soft">{label}</dt>
                <dd className="text-right font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[15px] text-soft">
            The agent can use these pools{trading ? " and exchanges" : ""} and nothing else. It has
            no way to withdraw. The creator can hand the agent’s job to another key{handover}, or
            close the strategy to new deposits. Withdrawals depend on funds available in the pools.
          </p>
        </Section>
      </div>
    </div>
  );
}
