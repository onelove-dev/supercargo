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
import { describe, symbolOf } from "@/lib/describe";
import { amount, percent, shorten, signed } from "@/lib/format";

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

export default async function StrategyPage({ params }: Props) {
  const page = await loadStrategy((await params).id);
  if (page === undefined) notFound();
  if (page === null) return <Unreachable />;
  const { strategy: s, decisions } = page;
  const figures = [
    ["Yearly rate now, after fees", percent(s.apr)],
    ["Since launch", signed(s.sharePrice - 1)],
    ["Holds", `${amount(s.value, 0)} ${symbolOf(s)}`],
    ["Members", String(s.members)],
  ];
  const rules: [string, ReactNode][] = [
    ["Pools it may use", s.venues.map(venueName).join(" and ")],
    ["Most in one pool", `${s.limits.maxWeightBps / 100}%`],
    [
      "Most it may borrow",
      s.limits.maxLtvBps > 0 ? `${s.limits.maxLtvBps / 100}% of its collateral` : "Nothing",
    ],
    ["Shortest time between moves", minutes(s.cooldown)],
    [
      "Share of your profit",
      `${s.creatorFeeBps / 100}% to the creator, ${s.protocolFeeBps / 100}% to Supercargo`,
    ],
    ["Created by", <Account key="c" id={s.creator} />],
    ["Run by", <Account key="o" id={s.operator} />],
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
        <TestnetNote className="mt-5" />
      </div>
      <aside className="min-w-0 lg:sticky lg:top-[92px] lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <Trade strategy={s} />
      </aside>
      <div className="grid min-w-0 grid-cols-1 gap-10 lg:col-start-1">
        <Section title="Where the money is">
          <Allocation strategy={s} />
        </Section>
        <Section title="What could go wrong">
          <RiskReasons risk={s.risk} />
        </Section>
        <Section title="Growth of one share">
          <PriceChart history={s.history} />
        </Section>
        <Section title="Every move, and the reason for it">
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
            The agent can move money between these pools and nowhere else. It has no way to
            withdraw. The creator can hand the agent’s job to another key, or close the strategy to
            new deposits. Withdrawals depend on funds available in the pools.
          </p>
        </Section>
      </div>
    </div>
  );
}
