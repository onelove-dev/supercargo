import type { Strategy } from "@supercargo/sdk";
import type { Metadata } from "next";
import Link from "next/link";
import { TestnetNote, Unreachable } from "@/components/chrome";
import { NameFlags } from "@/components/flag";
import { RiskLabel } from "@/components/risk";
import { loadStrategies } from "@/lib/data";
import { describe, dollarsFirst, fromGaps, isTestRun, symbolOf } from "@/lib/describe";
import { amount, percent, signed } from "@/lib/format";

export const metadata: Metadata = { title: "Strategies" };
export const revalidate = 20;

const CELL = "px-4 py-4 text-right tabular-nums";

function Row({ s }: { s: Strategy }) {
  const gaps = fromGaps(s);
  return (
    <tr className="relative border-t border-line hover:bg-wash">
      <td className="py-4 pr-4 pl-5">
        <Link
          href={`/app/strategy/${s.id}`}
          className="flex items-center gap-3.5 font-semibold after:absolute after:inset-0"
        >
          <NameFlags name={s.name} />
          <span>
            {s.name}
            <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[14px] font-normal text-soft">
              {describe(s)}
              <RiskLabel risk={s.risk} />
            </span>
          </span>
        </Link>
      </td>
      <td className={`${CELL} font-semibold`}>{percent(s.apr)}</td>
      <td className={`${CELL} hidden sm:table-cell ${gaps ? "text-soft" : ""}`}>
        {signed(s.sharePrice - 1, gaps ? 0 : 3)}
        {gaps && <span className="block text-[13px]">{gaps} from test price gaps</span>}
      </td>
      <td className={`${CELL} hidden sm:table-cell`}>
        {amount(s.value, 0)} {symbolOf(s)}
      </td>
      <td className={`${CELL} hidden md:table-cell`}>{s.members}</td>
      <td className={`${CELL} hidden md:table-cell`}>{s.creatorFeeBps / 100}%</td>
    </tr>
  );
}

function List({ strategies }: { strategies: Strategy[] }) {
  const head = "px-4 py-3 text-right font-medium";
  return (
    <div className="panel overflow-hidden">
      <table className="w-full border-collapse">
        <thead className="text-[14px] text-soft">
          <tr>
            <th className="py-3 pr-4 pl-5 text-left font-medium">Strategy</th>
            <th className={head}>Yearly rate now</th>
            <th className={`${head} hidden sm:table-cell`}>Since launch</th>
            <th className={`${head} hidden sm:table-cell`}>Holds</th>
            <th className={`${head} hidden md:table-cell`}>Members</th>
            <th className={`${head} hidden md:table-cell`}>Creator’s cut of profit</th>
          </tr>
        </thead>
        <tbody>
          {strategies.map((s) => (
            <Row key={s.id} s={s} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function Strategies() {
  const strategies = await loadStrategies();
  if (!strategies) return <Unreachable />;
  const open = strategies.filter((s) => s.open).sort(dollarsFirst);
  const total = open.reduce((sum, s) => sum + s.valueUsd, 0);
  const tests = open.filter(isTestRun);
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h1 className="text-[38px] sm:text-[46px]">Strategies</h1>
          <p className="mt-3 max-w-[56ch] text-[17px] text-soft">
            {open.length} open, looking after ${amount(total, 0)} of test money. Pick one to put
            USDC or XLM to work. Withdrawals depend on funds available in the pools.
          </p>
        </div>
        <Link href="/app/new" className="button-quiet">
          Build your own
        </Link>
      </div>
      {open.length === 0 ? (
        <div className="panel mt-8 p-8">
          <h2 className="text-[22px]">Nobody has published a strategy yet</h2>
          <p className="mt-2 mb-5 text-soft">Be the first. It takes about a minute.</p>
          <Link href="/app/new" className="button">
            Build a strategy
          </Link>
        </div>
      ) : (
        <div className="mt-8">
          <List strategies={open.filter((s) => !isTestRun(s))} />
        </div>
      )}
      <TestnetNote className="mt-4" />
      {tests.length > 0 && (
        <section className="mt-12">
          <h2 className="text-[24px]">Test runs</h2>
          <p className="mt-2 mb-5 max-w-[62ch] text-soft">
            Left over from our demo command and from people trying the app out. They work, but
            nobody is building a record with them.
          </p>
          <List strategies={tests} />
        </section>
      )}
    </>
  );
}
