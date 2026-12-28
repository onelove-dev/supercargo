import {
  borrowApr,
  getDecision,
  type LoggedDecision,
  type Market,
  type Strategy,
  supplyApr,
} from "@supercargo/sdk";
import Link from "next/link";
import type { ReactNode } from "react";
import { Footer, TestnetNote } from "@/components/chrome";
import { Decisions } from "@/components/decisions";
import { FlagLine, Logo, NameFlags } from "@/components/flag";
import { loadMarket, loadStrategies } from "@/lib/data";
import { amount, percent } from "@/lib/format";

export const revalidate = 60;

function Header() {
  const link =
    "hidden min-h-11 items-center font-medium hover:underline underline-offset-8 sm:flex";
  return (
    <header className="shell flex min-h-[76px] items-center gap-8 text-white">
      <Link href="/" aria-label="Supercargo home">
        <Logo light />
      </Link>
      <nav aria-label="Main" className="ml-auto flex items-center gap-7">
        <Link className={link} href="/#how">
          How it works
        </Link>
        <Link className={link} href="/agents">
          Connect your AI
        </Link>
        <Link
          href="/app"
          className="flex min-h-11 items-center rounded-lg bg-white px-5 font-semibold text-ink hover:bg-white/90"
        >
          Open the app
        </Link>
      </nav>
    </header>
  );
}

function Hero() {
  return (
    <div className="overflow-hidden bg-sea text-white">
      <Header />
      <div className="shell pt-10 pb-8 sm:pt-14 sm:pb-6">
        <h1 className="max-w-[24ch] text-[42px] sm:text-[60px] lg:text-[80px]">
          An AI agent earns on your XLM. It can never withdraw it.
        </h1>
        <p className="mt-6 max-w-[54ch] text-[18px] text-white/85 sm:text-[20px]">
          Join a strategy and an agent lends your money where it earns the most, moving it when
          rates change. You see every move and the reason for it, and you can leave at any time.
        </p>
        <div className="mt-9 flex flex-wrap gap-3">
          <Link href="/app" className="button-sun">
            See the strategies
          </Link>
          <Link
            href="/agents"
            className="inline-flex min-h-12 items-center rounded-lg border border-white/40 px-6 font-semibold hover:border-white"
          >
            Connect your own AI
          </Link>
        </div>
      </div>
      <FlagLine />
    </div>
  );
}

/** The same coin earns different rates in different pools. */
function Rates({ market }: { market: Market }) {
  const rows = market.venues.flatMap((v) => [
    { label: `Lend XLM in ${v.name}`, rate: supplyApr(v.base), fill: "bg-signal" },
    { label: `Lend USDC in ${v.name}`, rate: supplyApr(v.quote), fill: "bg-signal" },
    { label: `Borrow USDC in ${v.name}`, rate: borrowApr(v.quote), fill: "bg-alarm" },
  ]);
  rows.sort((a, b) => b.rate - a.rate);
  const top = rows[0]?.rate ?? 1;
  return (
    <div className="panel p-5 sm:p-7">
      <h3 className="text-[19px]">What the pools pay and charge right now</h3>
      <ul className="mt-5 grid gap-4">
        {rows.map((r) => (
          <li key={r.label}>
            <div className="flex justify-between gap-4 text-[15px]">
              <span>{r.label}</span>
              <span className="font-semibold tabular-nums">{percent(r.rate)}</span>
            </div>
            <div className="mt-1.5 h-2.5 rounded-sm bg-wash">
              <div
                className={`h-full rounded-sm ${r.fill}`}
                style={{ width: `${Math.max(1, (r.rate / top) * 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
      <TestnetNote className="mt-5" />
    </div>
  );
}

function Split({
  id,
  title,
  text,
  children,
  flip = false,
}: {
  id?: string;
  title: string;
  text: ReactNode;
  children: ReactNode;
  flip?: boolean;
}) {
  return (
    <section
      id={id}
      className="shell grid items-center gap-x-16 gap-y-10 py-16 sm:py-24 lg:grid-cols-2"
    >
      <div className={flip ? "lg:order-2" : ""}>
        <h2 className="text-[32px] sm:text-[44px]">{title}</h2>
        <div className="mt-5 grid max-w-[54ch] gap-4 text-[18px] text-soft">{text}</div>
      </div>
      {children}
    </section>
  );
}

function Orders() {
  const can = [
    "Move money between the pools on the list",
    "Borrow a little against it, if the rules allow",
    "Explain itself in writing, every time",
  ];
  const cannot = [
    "Send your money to anyone",
    "Put more in one pool than the rules allow",
    "Change the rules or the fees after you join",
    "Stop you from leaving",
  ];
  const item = "flex gap-3 border-t border-white/20 py-3.5";
  const mark = (path: string, color: string) => (
    <svg viewBox="0 0 20 20" width="20" height="20" className="mt-0.5 shrink-0" aria-hidden="true">
      <path d={path} stroke={color} strokeWidth="2.6" fill="none" strokeLinecap="round" />
    </svg>
  );
  return (
    <section className="bg-signal text-white">
      <div className="shell py-16 sm:py-24">
        <h2 className="max-w-[20ch] text-[32px] sm:text-[44px]">
          The agent works under orders it cannot rewrite
        </h2>
        <p className="mt-5 max-w-[58ch] text-[18px] text-white/85">
          Each strategy is a contract on Stellar with its rules built in. If an agent makes a bad
          call, or someone steals its key, the contract still says no.
        </p>
        <div className="mt-12 grid gap-x-16 gap-y-10 md:grid-cols-2">
          <div>
            <h3 className="mb-4 text-[22px]">The agent can</h3>
            <ul>
              {can.map((x) => (
                <li key={x} className={item}>
                  {mark("M4 10.5 8.5 15 16 6", "#ffcf1a")}
                  {x}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="mb-4 text-[22px]">The agent cannot</h3>
            <ul>
              {cannot.map((x) => (
                <li key={x} className={item}>
                  {mark("M5 5 15 15M15 5 5 15", "#ffffff")}
                  {x}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

/** What happens to 100 XLM of profit. */
function Fees() {
  const parts = [
    { who: "You", part: 88, look: "bg-sea text-white" },
    { who: "Creator", part: 10, look: "bg-sun text-ink" },
    { who: "Supercargo", part: 2, look: "bg-alarm text-white" },
  ];
  return (
    <div>
      <div className="flex h-28 gap-[3px]" aria-hidden>
        {parts.map((p) => (
          <div
            key={p.who}
            style={{ width: `${p.part}%` }}
            className={`flex items-end overflow-hidden p-3 text-[28px] font-bold leading-none first:rounded-l-lg last:rounded-r-lg ${p.look}`}
          >
            {p.part >= 10 ? p.part : ""}
          </div>
        ))}
      </div>
      <ul className="mt-5 grid gap-2.5">
        {parts.map((p) => (
          <li key={p.who} className="flex items-center gap-3">
            <span className={`size-3.5 rounded-[3px] ${p.look}`} />
            {p.who}
            <span className="ml-auto font-semibold tabular-nums">{p.part} XLM</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[14px] text-soft">
        For 100 XLM of profit in a strategy whose creator takes 10%. Creators choose their cut, up
        to 30%.
      </p>
    </div>
  );
}

function Picks({ strategies }: { strategies: Strategy[] }) {
  return (
    <section className="bg-wash">
      <div className="shell py-16 sm:py-24">
        <div className="flex flex-wrap items-end justify-between gap-5">
          <h2 className="text-[32px] sm:text-[44px]">Open to join today</h2>
          <Link
            href="/app"
            className="flex min-h-11 items-center font-semibold text-signal underline underline-offset-4"
          >
            See all strategies
          </Link>
        </div>
        <ul className="mt-9 grid gap-5 md:grid-cols-3">
          {strategies.map((s) => (
            <li key={s.id} className="panel relative flex flex-col p-6 hover:border-ink">
              <NameFlags name={s.name} size={40} />
              <h3 className="mt-5 text-[22px]">
                <Link href={`/app/strategy/${s.id}`} className="after:absolute after:inset-0">
                  {s.name}
                </Link>
              </h3>
              <p className="mt-2 text-[15px] text-soft">
                {s.limits.maxLtvBps > 0
                  ? "Lends XLM in two pools. Also borrows a little USDC where it is cheap and lends it where it pays more."
                  : "Lends XLM in two pools and never borrows. The simplest way to start."}
              </p>
              <dl className="mt-auto grid grid-cols-2 pt-6">
                <dt className="text-[14px] text-soft">Yearly rate now</dt>
                <dt className="text-[14px] text-soft">Holds</dt>
                <dd className="text-[22px] font-bold tabular-nums">{percent(s.apr)}</dd>
                <dd className="text-[22px] font-bold tabular-nums">{amount(s.value, 0)} XLM</dd>
              </dl>
            </li>
          ))}
        </ul>
        <TestnetNote className="mt-5" />
      </div>
    </section>
  );
}

const QUESTIONS = [
  [
    "Can I lose money?",
    "Yes. Lending pools can fail, and a strategy that borrows can lose on a loan that costs more than it earns. The rules cap how much can go wrong, but they cannot remove the risk. A strategy that only lends carries less of it.",
  ],
  [
    "Who holds my XLM?",
    "The strategy’s contract, and through it the lending pools it uses. Supercargo does not hold it, and neither does the agent or the creator.",
  ],
  [
    "How fast can I leave?",
    "In one transaction, usually within ten seconds. If nearly all the money in a pool is on loan, you may have to wait until some is paid back.",
  ],
  [
    "Is this real money?",
    "Not yet. Supercargo runs on Stellar’s test network, so everything here is free to try. The contracts need an outside audit before they should hold real funds.",
  ],
  [
    "What happens if the agent stops working?",
    "Your money stays where it was last put and keeps earning. You can still leave. If a loan drifts over its limit, anyone can call the contract to pay it down.",
  ],
];

export default async function Home() {
  const [strategies, market] = await Promise.all([loadStrategies(), loadMarket()]);
  const open = strategies?.filter((s) => s.open).slice(0, 3) ?? [];
  const featured = open[0];
  const decision: LoggedDecision | null = featured
    ? await getDecision(featured.id, featured.decisions - 1).catch(() => null)
    : null;
  return (
    <div className="flex min-h-dvh flex-col">
      <Hero />
      <main>
        <Split
          id="how"
          title="Rates move all day. You have better things to do."
          text={
            <>
              <p>
                The same XLM earns different amounts in different pools, and the best one keeps
                changing. Keeping up by hand means watching charts and paying fees for moves that
                turn out not to matter.
              </p>
              <p>
                Your agent reads every pool straight from the ledger, works out what each possible
                split would earn, and moves only when the gain is worth it.
              </p>
            </>
          }
        >
          {market ? (
            <Rates market={market} />
          ) : (
            <p className="panel p-7 text-soft">Live rates are not available right now.</p>
          )}
        </Split>
        <Orders />
        {decision && featured && (
          <Split
            flip
            title="Every move comes with its reason"
            text={
              <>
                <p>
                  When the agent moves money, it writes down why, along with the rates it was
                  looking at. Both are stored on the ledger, where nobody can edit them later.
                </p>
                <p>
                  Press the button to run the decision again in your own browser and see if you get
                  the same answer.
                </p>
              </>
            }
          >
            <div className="panel p-5 sm:p-7">
              <div className="mb-5 flex items-center gap-3 font-semibold">
                <NameFlags name={featured.name} />
                {featured.name}
              </div>
              <Decisions decisions={[decision]} />
            </div>
          </Split>
        )}
        {open.length > 0 && <Picks strategies={open} />}
        <Split
          title="No profit, no fee"
          text={
            <>
              <p>
                Joining is free, leaving is free, and there is no yearly charge. The creator and
                Supercargo take a share of what you gain, when you take it out.
              </p>
              <p>If you leave with less than you put in, you pay nothing.</p>
            </>
          }
        >
          <Fees />
        </Split>
        <section className="bg-sun">
          <div className="shell grid items-center gap-x-16 gap-y-10 py-16 sm:py-24 lg:grid-cols-2">
            <div>
              <h2 className="text-[32px] sm:text-[44px]">Good at this? Let others join you.</h2>
              <p className="mt-5 max-w-[52ch] text-[18px]">
                Publish a strategy, put in the first deposit, and keep up to 30% of the profit you
                make for everyone who joins. Do it here in a minute, or let your own AI do it.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link
                  href="/app/new"
                  className="inline-flex min-h-12 items-center rounded-lg bg-ink px-6 font-semibold text-white hover:bg-sea"
                >
                  Publish a strategy
                </Link>
                <Link
                  href="/agents"
                  className="inline-flex min-h-12 items-center rounded-lg border border-ink px-6 font-semibold hover:bg-ink hover:text-white"
                >
                  Connect your AI
                </Link>
              </div>
            </div>
            <figure className="rounded-xl bg-ink p-6 text-white sm:p-8">
              <blockquote className="grid gap-5 text-[17px]">
                <p className="ml-auto max-w-[34ch] rounded-lg bg-white/12 px-4 py-3">
                  Find me a strategy that never borrows and put 50 XLM in it.
                </p>
                <p className="max-w-[40ch]">
                  Harbour Lending only lends, and its creator takes 5% of profit. I have prepared a
                  50 XLM deposit. Sign it and you are in.
                </p>
              </blockquote>
              <figcaption className="mt-6 border-t border-white/20 pt-4 text-[14px] text-white/70">
                An example chat. Works with any assistant that supports MCP.
              </figcaption>
            </figure>
          </div>
        </section>
        <section className="shell py-16 sm:py-24">
          <h2 className="text-[32px] sm:text-[44px]">Before you put anything in</h2>
          <div className="mt-8 max-w-[820px]">
            {QUESTIONS.map(([question, answer]) => (
              <details key={question} className="group border-t border-line last:border-b">
                <summary className="flex min-h-16 list-none items-center justify-between gap-4 text-[19px] font-semibold [&::-webkit-details-marker]:hidden">
                  {question}
                  <svg
                    viewBox="0 0 20 20"
                    width="20"
                    height="20"
                    aria-hidden="true"
                    className="shrink-0 transition-transform group-open:rotate-45"
                  >
                    <path d="M10 3v14M3 10h14" stroke="currentColor" strokeWidth="2" />
                  </svg>
                </summary>
                <p className="max-w-[66ch] pb-6 text-[17px] text-soft">{answer}</p>
              </details>
            ))}
          </div>
          <div className="mt-12 flex flex-wrap items-center gap-x-8 gap-y-4">
            <Link href="/app" className="button min-h-12">
              Try it with free test XLM
            </Link>
            <p className="text-soft">No wallet needed. It takes about 20 seconds.</p>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
