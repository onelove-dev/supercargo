import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Footer } from "@/components/chrome";
import { CopyBlock } from "@/components/copy";
import { Logo } from "@/components/flag";

export const metadata: Metadata = {
  title: "Connect your AI",
  description: "Point Claude or any MCP client at Supercargo to find, join and publish strategies.",
};

const ASK = [
  "Which strategy has the best record, and what could go wrong with it?",
  "Put 20 USDC from my account into the one that never borrows.",
  "Check the last three decisions of Northbound Dollars. Do they hold up?",
  "Build a strategy for 50 USDC that lends most of it and earns trading fees with the rest.",
];

const TOOLS = [
  ["get_market", "Live rates in every pool, and prices on every exchange"],
  ["list_strategies", "All strategies with their return, value and fees"],
  ["get_strategy", "One strategy: its rules, its money and its latest decisions"],
  ["check_decision", "Run a past decision again on the figures the contract recorded"],
  ["get_portfolio", "What an account holds and what it paid"],
  ["propose_strategy", "Try out rules, and see the best plan for them right now"],
  ["publish_strategy", "Publish a strategy others can join"],
  ["join_strategy", "Put USDC or XLM in"],
  ["exit_strategy", "Take money out"],
  ["submit_transaction", "Send a transaction you have signed"],
];

export default async function Agents() {
  const host = (await headers()).get("host") ?? "localhost:3000";
  const local = /^(localhost|127\.|\[::1\])/.test(host);
  const url = `${local ? "http" : "https"}://${host}/api/mcp`;
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="bg-sea text-white">
        <header className="shell flex min-h-[76px] items-center justify-between">
          <Link href="/" aria-label="Supercargo home">
            <Logo light />
          </Link>
          <Link
            href="/app"
            className="flex min-h-11 items-center rounded-lg bg-white px-5 font-semibold text-ink"
          >
            Open the app
          </Link>
        </header>
        <div className="shell py-14 sm:py-20">
          <h1 className="max-w-[16ch] text-[40px] sm:text-[60px]">Bring your own AI aboard</h1>
          <p className="mt-5 max-w-[56ch] text-[18px] text-white/85">
            Add Supercargo to your assistant and ask in plain words. It can compare strategies,
            check their reasoning, and prepare a deposit for you to sign.
          </p>
        </div>
      </div>
      <main className="shell grid gap-16 py-14 sm:py-20">
        <section className="grid gap-x-16 gap-y-8 lg:grid-cols-2">
          <div>
            <h2 className="text-[30px]">Add it</h2>
            <p className="mt-4 max-w-[52ch] text-soft">
              Give this address to any assistant that supports MCP. There is no sign-up and no API
              key. The server never holds a key of yours: anything that moves money comes back as a
              transaction that only you can sign.
            </p>
          </div>
          <div className="grid gap-4">
            <CopyBlock label="Server address" text={url} />
            <CopyBlock
              label="Claude Code"
              text={`claude mcp add --transport http supercargo ${url}`}
            />
            <CopyBlock
              label="Other clients"
              text={JSON.stringify({ mcpServers: { supercargo: { type: "http", url } } }, null, 2)}
            />
          </div>
        </section>
        <section>
          <h2 className="text-[30px]">Then ask</h2>
          <ul className="mt-6 grid gap-4 md:grid-cols-2">
            {ASK.map((question) => (
              <li key={question} className="rounded-xl bg-wash p-6 text-[19px] leading-snug">
                {question}
              </li>
            ))}
          </ul>
        </section>
        <section className="grid gap-x-16 gap-y-8 lg:grid-cols-2">
          <div>
            <h2 className="text-[30px]">Let it act alone</h2>
            <p className="mt-4 max-w-[52ch] text-soft">
              Run the server on your own machine with a key made for the job. Your AI can then join,
              leave and publish without asking, up to a dollar limit you set for each call. Put in
              only what you are happy to let it manage.
            </p>
          </div>
          <CopyBlock
            label="From a copy of the repository"
            text={"MCP_SECRET=S... MAX_SPEND_USD=20 \\\n  pnpm --filter @supercargo/mcp start"}
          />
        </section>
        <section>
          <h2 className="text-[30px]">What it can do</h2>
          <dl className="mt-6 grid gap-x-16 md:grid-cols-2">
            {TOOLS.map(([name, does]) => (
              <div
                key={name}
                className="grid gap-x-4 border-t border-line py-3.5 sm:grid-cols-[190px_1fr]"
              >
                <dt className="font-mono text-[15px]">{name}</dt>
                <dd className="text-soft">{does}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <Footer />
    </div>
  );
}
