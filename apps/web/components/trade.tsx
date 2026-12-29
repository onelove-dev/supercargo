"use client";

import {
  AGENT,
  type AssetInfo,
  assetInfo,
  buildClaim,
  buildExit,
  buildJoin,
  ensureTrustline,
  explorerUrl,
  fromUnits,
  getHolding,
  getOwed,
  getStrategy,
  type Holding,
  hasTrustline,
  otherAsset,
  type Strategy,
  send,
  TransactionFailed,
  toUnits,
  USDC,
  XLM,
} from "@supercargo/sdk";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState } from "react";
import { explainError } from "@/lib/errors";
import { amount, percent, signed } from "@/lib/format";
import { refreshLedger } from "@/lib/refresh";
import { ConnectChoices, TestMoney } from "./account";
import { useWallet } from "./wallet";

type Tab = "join" | "leave";
interface Done {
  text: string;
  hash: string;
}

/** XLM to leave behind: fees are tiny, but an account must keep a small reserve. */
const KEEP = 5;

/** What leaving would pay now, for one choice of how much to take out. */
type Quote = {
  who: string;
  strategyId: string;
  shares: bigint;
  round: number;
} & ({ base: bigint; other: number } | { why: string });

interface Owed {
  asset: AssetInfo;
  amount: number;
  needsTrustline: boolean;
}

export function Trade({ strategy: initial }: { strategy: Strategy }) {
  const wallet = useWallet();
  const router = useRouter();
  const { signer } = wallet;
  const asset = assetInfo(initial.asset);
  const { symbol } = asset;
  const balance = asset === XLM ? wallet.xlm : wallet.usdc;
  const [strategy, setStrategy] = useState(initial);
  const [holding, setHolding] = useState<Holding | null>(null);
  const [owed, setOwed] = useState<{ who: string; items: Owed[] }>({ who: "", items: [] });
  const [tab, setTab] = useState<Tab>("join");
  const [deposit, setDeposit] = useState("");
  const [share, setShare] = useState(100);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteRound, setQuoteRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const load = useCallback(async () => {
    const fresh = await getStrategy(initial.id);
    setStrategy(fresh);
    if (!signer) return setHolding(null);
    const me = signer.publicKey;
    const readOwed = async (asset: AssetInfo): Promise<Owed> => {
      const amount = await getOwed(fresh.id, me, asset.address);
      const needsTrustline = amount > 0n && !(await hasTrustline(me, asset));
      return { asset, amount: fromUnits(amount), needsTrustline };
    };
    const [h, ...items] = await Promise.all([getHolding(fresh, me), readOwed(USDC), readOwed(XLM)]);
    setHolding(h);
    setOwed({ who: me, items: items.filter((o) => o.amount > 0) });
  }, [initial.id, signer]);

  useEffect(() => {
    load().catch((e) => setError(explainError(e)));
  }, [load]);

  const leaving =
    !holding || share === 100
      ? (holding?.sharesRaw ?? 0n)
      : (holding.sharesRaw * BigInt(share)) / 100n;
  const who = signer?.publicKey;

  // Ask the contract what it would pay, once the slider rests.
  useEffect(() => {
    if (tab !== "leave" || !who || leaving === 0n) return;
    const request = { who, strategyId: strategy.id, shares: leaving, round: quoteRound };
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const { base, quote } = (await buildExit(strategy, who, leaving)).result.unwrap();
        if (current) setQuote({ ...request, base, other: fromUnits(quote) });
      } catch (e) {
        if (current) setQuote({ ...request, why: explainError(e) });
      }
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [tab, who, leaving, strategy, quoteRound]);

  // Phones and desktops each get a copy of this panel, so ids must differ.
  const id = useId();

  const act = async (work: () => Promise<Done>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await work());
      setDeposit("");
      // The money has moved. Failing to redraw the page is not worth an alarm.
      await Promise.all([load(), wallet.refresh(), refreshLedger()]).catch(console.warn);
      router.refresh();
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  };

  const value = Number(deposit);
  const spendable = Math.max(0, Math.floor((balance ?? 0) - (asset === XLM ? KEEP : 0)));
  const problem =
    deposit === "" || !Number.isFinite(value)
      ? null
      : value < strategy.minDeposit
        ? `The smallest deposit is ${strategy.minDeposit} ${symbol}.`
        : balance !== null && value > spendable
          ? `You can deposit up to ${amount(spendable, 0)} ${symbol}.`
          : null;

  const join = () =>
    act(async () => {
      if (!signer) throw new Error("Connect an account first.");
      const fresh = await getStrategy(strategy.id);
      const { hash } = await send(
        await buildJoin(fresh, signer.publicKey, toUnits(deposit), signer),
      );
      return { hash, text: `You put in ${amount(value)} ${symbol}. It is already earning.` };
    });

  const currentQuote =
    quote?.who === who &&
    quote?.strategyId === strategy.id &&
    quote.shares === leaving &&
    quote.round === quoteRound
      ? quote
      : null;
  const pays = currentQuote && "base" in currentQuote ? currentQuote : null;
  const blocked = currentQuote && "why" in currentQuote ? currentQuote.why : null;

  const leave = () =>
    act(async () => {
      if (!signer || !holding) throw new Error("Connect an account first.");
      const fresh = await getStrategy(strategy.id);
      const other = otherAsset(fresh.asset);
      const canReceive = !fresh.quote || (await hasTrustline(signer.publicKey, other));
      const tx = await buildExit(fresh, signer.publicKey, leaving, signer, pays?.base);
      const simulatedRefusal = tx.result.isErr();
      const { hash, result } = await send(tx).catch((error) => {
        if (simulatedRefusal || error instanceof TransactionFailed) {
          setQuoteRound((round) => round + 1);
        }
        throw error;
      });
      const base = `You got back ${amount(fromUnits(result.base), 6)} ${symbol}`;
      if (result.quote === 0n) return { hash, text: `${base}.` };
      const profit = `${amount(fromUnits(result.quote), 6)} ${other.symbol}`;
      return {
        hash,
        text: canReceive
          ? `${base} and ${profit}.`
          : `${base}. ${profit} was set aside for you to collect.`,
      };
    });

  const collect = (asset: AssetInfo) =>
    act(async () => {
      if (!signer) throw new Error("Connect an account first.");
      await ensureTrustline(signer, asset);
      const { hash, result } = await send(
        await buildClaim(strategy.id, signer.publicKey, asset.address, signer),
      );
      return { hash, text: `You collected ${amount(fromUnits(result), 6)} ${asset.symbol}.` };
    });

  const held = holding && holding.shares > 0 ? holding : null;
  const bonded = signer?.publicKey === strategy.creator && strategy.open && strategy.members > 1;

  return (
    <section className="panel overflow-hidden" aria-label="Your money in this strategy">
      {held && (
        <div className="bg-sea p-5 text-white">
          <div className="text-[14px] text-white/75">You have</div>
          <div className="text-[30px] font-bold leading-tight tracking-tight tabular-nums">
            {amount(held.value, 4)} {symbol}
          </div>
          <div className="text-[15px] tabular-nums text-white/85">
            {signed(held.value / held.paid - 1, 4)} on {amount(held.paid)} {symbol}
          </div>
        </div>
      )}
      <div className="p-5">
        <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-wash p-1">
          {(["join", "leave"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setError(null);
                setDone(null);
              }}
              className="min-h-11 rounded-md font-semibold text-soft aria-pressed:bg-white aria-pressed:text-ink aria-pressed:shadow-sm"
            >
              {t === "join" ? "Put in" : "Take out"}
            </button>
          ))}
        </div>

        {!signer ? (
          <ConnectChoices />
        ) : tab === "join" ? (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void join();
            }}
          >
            <div className="flex items-baseline justify-between">
              <label htmlFor={`${id}-deposit`} className="font-semibold">
                Amount in {symbol}
              </label>
              {balance !== null && (
                <button
                  type="button"
                  className="text-[14px] text-signal underline underline-offset-2"
                  onClick={() => setDeposit(String(spendable))}
                >
                  You have {amount(balance, 0)}
                </button>
              )}
            </div>
            <input
              id={`${id}-deposit`}
              className="field text-[20px] tabular-nums"
              inputMode="decimal"
              autoComplete="off"
              placeholder="10"
              value={deposit}
              onChange={(e) => {
                const next = e.target.value.replace(",", ".");
                if (/^\d*\.?\d{0,7}$/.test(next)) setDeposit(next);
              }}
            />
            {problem && <p className="text-[14px] text-alarm">{problem}</p>}
            {balance !== null && balance < strategy.minDeposit && <TestMoney asset={asset} />}
            {wallet.error && <p className="text-[14px] text-alarm">{wallet.error}</p>}
            <button
              type="submit"
              className="button min-h-12"
              disabled={busy || !strategy.open || !(value > 0) || problem !== null}
            >
              {busy ? "Waiting for the network…" : strategy.open ? "Put it to work" : "Closed"}
            </button>
            <p className="text-[14px] text-soft">
              The creator and Supercargo take{" "}
              {percent((strategy.creatorFeeBps + strategy.protocolFeeBps) / 10_000, 0)} of any
              profit.
            </p>
          </form>
        ) : held ? (
          <div className="grid gap-3">
            <label htmlFor={`${id}-share`} className="flex justify-between font-semibold">
              How much to take out <span className="tabular-nums">{share}%</span>
            </label>
            <input
              id={`${id}-share`}
              type="range"
              min={5}
              max={100}
              step={5}
              value={share}
              onChange={(e) => setShare(Number(e.target.value))}
              className="h-11 w-full accent-signal"
            />
            <button
              type="button"
              className="button min-h-12"
              onClick={leave}
              disabled={busy || (!pays && !blocked)}
            >
              {busy
                ? "Waiting for the network…"
                : pays
                  ? `Take out about ${amount(fromUnits(pays.base), 4)} ${symbol}`
                  : `Take out ${share}%`}
            </button>
            <p className="text-[14px] text-soft" aria-live="polite">
              {pays
                ? `This is what the contract would pay now, after fees and trading costs${
                    pays.other > 0
                      ? `, plus ${amount(pays.other, 4)} ${otherAsset(strategy.asset).symbol}`
                      : ""
                  }.`
                : (blocked ?? "Asking the contract what it would pay…")}
            </p>
            {strategy.liquidity.some((x) => x > 0) && (
              <p className="text-[14px] text-soft">
                Part of the money is in exchange pools and has to be sold first, so what you get can
                differ from the value shown above.
              </p>
            )}
            <p className="text-[14px] text-soft">
              If a pool has lent out nearly all its funds, you’ll need to wait for repayments.
            </p>
            {bonded && (
              <p className="text-[14px] text-soft">
                Your first deposit stays in while the strategy is open and other members hold
                shares.
              </p>
            )}
          </div>
        ) : (
          <p className="text-soft">You have nothing in this strategy yet.</p>
        )}

        {signer?.publicKey === owed.who &&
          owed.items.map((o) => (
            <div key={o.asset.symbol} className="mt-3">
              <button
                type="button"
                className="button-quiet w-full"
                onClick={() => collect(o.asset)}
                disabled={busy}
              >
                Collect {amount(o.amount, 7)} {o.asset.symbol} set aside for you
              </button>
              {o.needsTrustline && (
                <p className="mt-2 text-[14px] text-soft">
                  Your account will first be set up to hold {o.asset.symbol}, which locks 0.5 XLM.
                </p>
              )}
            </div>
          ))}

        <div aria-live="polite">
          {error && <p className="mt-4 rounded-lg bg-[#fdeceb] p-3 text-[15px]">{error}</p>}
          {done && (
            <p className="mt-4 rounded-lg bg-[#e6f5ec] p-3 text-[15px]">
              {done.text}{" "}
              <a
                className="underline underline-offset-2"
                href={explorerUrl("tx", done.hash)}
                target="_blank"
                rel="noreferrer"
              >
                See it on the ledger
              </a>
            </p>
          )}
        </div>
      </div>
      {strategy.operator !== AGENT && (
        <p className="border-t border-line px-5 py-3 text-[14px] text-soft">
          This strategy is run by a key its creator chose, not by Supercargo’s agent. Join only if
          you trust them.
        </p>
      )}
    </section>
  );
}
