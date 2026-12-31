import { getDecision, type LoggedDecision, type Strategy } from "@supercargo/sdk";
import Link from "next/link";
import type { ReactNode } from "react";
import { Footer, TestnetNote } from "@/components/chrome";
import { Decisions } from "@/components/decisions";
import { FlagLine, Logo, NameFlags } from "@/components/flag";
import { Idea } from "@/components/idea";
import { Mainnet } from "@/components/mainnet";
import { Prices } from "@/components/prices";
import { RiskLabel } from "@/components/risk";
import { loadMainnet, loadMarket, loadStrategies } from "@/lib/data";
import { describe, dollarsFirst, isTestRun, symbolOf } from "@/lib/describe";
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
        <h1 className="max-w-[18ch] text-[44px] sm:text-[64px] lg:text-[84px]">
          Build a winning strategy. No code.
        </h1>
        <p className="mt-6 max-w-[54ch] text-[18px] text-white/85 sm:text-[20px]">
          Tell the AI what you want your money to do. It reads the live markets, drafts the strategy
          and runs it for you. Make it public, and earn a share when the people who join you profit.
        </p>
        <div className="mt-9">
          <Idea />
          <p className="mt-5 text-white/85">
            Rather not build?{" "}
            <Link href="/app" className="font-semibold text-white underline underline-offset-4">
              Join somebody else’s strategy
            </Link>
          </p>
        </div>
      </div>
      <FlagLine />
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
    "Lend, trade and borrow within the rules you set",
    "Use the pools and exchanges on the list",
    "Give its reason in writing when it changes the plan",
  ];
  const cannot = [
    "Withdraw your money to an account",
    "Move into an exchange whose price nothing else confirms",
    "Change the rules or the fees after you join",
    "Refuse when you ask to leave",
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
          The AI works under orders it cannot rewrite
        </h2>
        <p className="mt-5 max-w-[58ch] text-[18px] text-white/85">
          Each strategy is a contract on Stellar with its rules built in. It refuses any move
          outside them. A bad or dishonest agent can still lose money inside the rules, above all in
          strategies that trade, so join creators you trust. And it chooses the pools: if one has
          lent out nearly everything, you wait for your money until some is paid back.
        </p>
        <div className="mt-12 grid gap-x-16 gap-y-10 md:grid-cols-2">
          <div>
            <h3 className="mb-4 text-[22px]">It can</h3>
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
            <h3 className="mb-4 text-[22px]">It cannot</h3>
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

const STEPS = [
  [
    "Describe it",
    "Say what you want in your own words, like how much risk you accept. The AI compares the pools and exchanges and drafts a strategy. Change anything, by chat or by hand.",
  ],
  [
    "Publish it",
    "Put in the first deposit and your strategy goes live as its own contract on Stellar. Our agent checks the markets every ten minutes, takes the strategies in turn, and acts when it pays.",
  ],
  [
    "Let others join",
    "Anyone can put money in next to yours. When they take out a profit, your share of it is paid to you by the contract.",
  ],
];

function Steps() {
  return (
    <section id="how" className="shell py-16 sm:py-24">
      <h2 className="max-w-[22ch] text-[32px] sm:text-[44px]">From an idea to a live strategy</h2>
      <ol className="mt-10 grid gap-x-10 gap-y-9 md:grid-cols-3">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="border-t-4 border-signal pt-5">
            <h3 className="text-[24px]">
              {i + 1}. {title}
            </h3>
            <p className="mt-3 text-[17px] text-soft">{text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

const BLOCKS = [
  ["Lend", "Split money between lending pools, and move it as their rates change."],
  ["Earn trading fees", "Put part of it in exchange pools and collect a cut of every trade there."],
  ["Trade price gaps", "Buy where a coin is cheap and sell where it is dear, in a single step."],
  ["Borrow", "Take a small loan where it is cheap and lend it where it pays more."],
];

function Blocks() {
  return (
    <section className="bg-wash">
      <div className="shell grid gap-x-16 gap-y-10 py-16 sm:py-24 lg:grid-cols-[1fr_1.35fr]">
        <div>
          <h2 className="text-[32px] sm:text-[44px]">Four ways to earn, mixed your way</h2>
          <p className="mt-5 max-w-[48ch] text-[18px] text-soft">
            Use one or combine them. You set how far each may go, and the AI finds the best mix
            inside those limits.
          </p>
          <Link href="/app/new" className="button mt-8 min-h-12">
            Start building
          </Link>
        </div>
        <dl className="grid gap-x-10 sm:grid-cols-2">
          {BLOCKS.map(([name, text]) => (
            <div key={name} className="border-t border-ink/20 py-6">
              <dt className="text-[21px] font-bold tracking-tight">{name}</dt>
              <dd className="mt-2 text-soft">{text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** What happens to 100 USDC of profit. */
function Fees() {
  const parts = [
    { who: "People who joined", part: 78, look: "bg-sea text-white" },
    { who: "You, the creator", part: 20, look: "bg-sun text-ink" },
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
            <span className="ml-auto font-semibold tabular-nums">{p.part} USDC</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[14px] text-soft">
        For 100 USDC of profit made by the people who joined, if you choose a 20% share. You can
        choose up to 30%, and it is fixed once you publish.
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
              <p className="mt-2 text-[15px] text-soft">{describe(s)}.</p>
              <div className="mt-3">
                <RiskLabel risk={s.risk} />
              </div>
              <dl className="mt-auto grid grid-cols-2 pt-6">
                <dt className="text-[14px] text-soft">Yearly rate now</dt>
                <dt className="text-[14px] text-soft">Holds</dt>
                <dd className="text-[22px] font-bold tabular-nums">{percent(s.apr)}</dd>
                <dd className="text-[22px] font-bold tabular-nums">
                  {amount(s.value, 0)} {symbolOf(s)}
                </dd>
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
    "Yes. Lending pools can fail. Money that earns trading fees is half in another coin, so it loses when that coin falls. A loan can cost more than it earns. Bad trades can lose money too. New strategies stop them at a loss of 1%, which refills over a day, and for good at 10%. Older ones have no such limit, so a dishonest creator could drain one that trades. Each strategy’s page says which kind it is. A strategy that only lends carries less of it.",
  ],
  [
    "Do I need to know how to code or trade?",
    "No. You describe what you want and the AI turns it into rules you can read and change. Knowing what you want helps: how much risk you accept, and which coin you hold.",
  ],
  [
    "Who decides whether my strategy is any good?",
    "Its record does. Every move is public, with the reason for each change of plan, and so is what one share is worth over time. A good record does not promise a good future.",
  ],
  [
    "Who holds my money?",
    "The strategy’s contract, and through it the lending pools and exchanges it uses. Supercargo does not hold it, and neither does the agent or the creator.",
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
    "Your money stays where it was last put and keeps earning. You can withdraw when the pools have funds available. If a loan drifts over its limit, anyone can call the contract to pay it down.",
  ],
];

export default async function Home() {
  const [strategies, mainnet, market] = await Promise.all([
    loadStrategies(),
    loadMainnet(),
    loadMarket(),
  ]);
  const open = (strategies?.filter((s) => s.open && !isTestRun(s)) ?? [])
    .sort(dollarsFirst)
    .slice(0, 3);
  const featured = open[0];
  const decision: LoggedDecision | null = featured
    ? await getDecision(featured, featured.decisions - 1).catch(() => null)
    : null;
  return (
    <div className="flex min-h-dvh flex-col">
      <Hero />
      <main>
        <Steps />
        <Blocks />
        <Split
          title="A good strategy earns twice"
          text={
            <>
              <p>
                Once on your own money, and once more when people join you. You choose your share of
                their profit, and the contract pays it out.
              </p>
              <p>
                Supercargo charges nothing to join or leave. Strategies that use exchanges pay
                trading costs both ways, and you see what you would get before you leave. If
                somebody leaves with less than they put in, they pay nothing and you earn nothing.
                You only win when they do.
              </p>
            </>
          }
        >
          <Fees />
        </Split>
        <Orders />
        {market && market.rate > 0 && (
          <Split
            flip
            title="It asks around before it trades"
            text={
              <>
                <p>
                  One wrong price can empty a strategy. So before the contract puts money on an
                  exchange, that pool has to agree with an outside price feed, and so does at least
                  one other pool. If they disagree, nothing moves.
                </p>
                <p>
                  Price gaps work the other way round: the difference is the point. There the
                  contract checks the result, and cancels the whole trade unless it ended with a
                  profit.
                </p>
              </>
            }
          >
            <Prices market={market} />
          </Split>
        )}
        {open.length > 0 && <Picks strategies={open} />}
        {decision && featured && (
          <Split
            title="Every change of plan comes with its reason"
            text={
              <>
                <p>
                  The agent writes down why, and what it expects to earn. In the same transaction
                  the contract reads every pool for itself and stores what it saw, so anyone can
                  test the claim.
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
              <Decisions decisions={[decision]} limits={featured.limits} />
            </div>
          </Split>
        )}
        <Split
          flip
          title="Rates move all day. You have better things to do."
          text={
            <>
              <p>
                The same dollar earns different amounts in different pools, and the best one keeps
                changing. Keeping up by hand means watching charts and paying fees for moves that
                turn out not to matter.
              </p>
              <p>
                The agent reads every market straight from the ledger, works out what each possible
                mix would earn, and moves only when the gain is worth it.
              </p>
            </>
          }
        >
          {mainnet ? (
            <Mainnet market={mainnet} />
          ) : (
            <p className="panel p-7 text-soft">Live rates are not available right now.</p>
          )}
        </Split>
        <section className="bg-sun">
          <div className="shell grid items-center gap-x-16 gap-y-10 py-16 sm:py-24 lg:grid-cols-2">
            <div>
              <h2 className="text-[32px] sm:text-[44px]">Or let your own AI do it</h2>
              <p className="mt-5 max-w-[52ch] text-[18px]">
                Connect Claude, or any assistant that supports MCP, and it can compare strategies,
                check their reasoning, build a new one, and prepare a deposit for you to sign.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link
                  href="/agents"
                  className="inline-flex min-h-12 items-center rounded-lg bg-ink px-6 font-semibold text-white hover:bg-sea"
                >
                  Connect your AI
                </Link>
              </div>
            </div>
            <figure className="rounded-xl bg-ink p-6 text-white sm:p-8">
              <blockquote className="grid gap-5 text-[17px]">
                <p className="ml-auto max-w-[34ch] rounded-lg bg-white/12 px-4 py-3">
                  Find me a strategy that never borrows and put 20 USDC in it.
                </p>
                <p className="max-w-[40ch]">
                  Harbour Dollars only lends, and its creator takes 5% of profit. I have prepared a
                  20 USDC deposit. Sign it and you are in.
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
              Try it with free test dollars
            </Link>
            <p className="text-soft">No wallet needed. It takes about 30 seconds.</p>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
