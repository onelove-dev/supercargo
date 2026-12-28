"use client";

import {
  AGENT,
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
  type Strategy,
  send,
  toUnits,
  USDC,
  XLM,
} from "@supercargo/sdk";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState } from "react";
import { explainError } from "@/lib/errors";
import { amount, percent, signed } from "@/lib/format";
import { refreshLedger } from "@/lib/refresh";
import { ConnectChoices } from "./account";
import { useWallet } from "./wallet";

type Tab = "join" | "leave";
interface Done {
  text: string;
  hash: string;
}

/** Fees on Stellar are tiny, but an account must keep a small reserve. */
const KEEP = 5;

export function Trade({ strategy: initial }: { strategy: Strategy }) {
  const wallet = useWallet();
  const router = useRouter();
  const { signer, xlm } = wallet;
  const [strategy, setStrategy] = useState(initial);
  const [holding, setHolding] = useState<Holding | null>(null);
  const [owed, setOwed] = useState({ who: "", xlm: 0, usdc: 0, needsUsdcTrustline: false });
  const [tab, setTab] = useState<Tab>("join");
  const [deposit, setDeposit] = useState("");
  const [share, setShare] = useState(100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const load = useCallback(async () => {
    const fresh = await getStrategy(initial.id);
    setStrategy(fresh);
    if (!signer) return setHolding(null);
    const me = signer.publicKey;
    const [h, x, u] = await Promise.all([
      getHolding(fresh, me),
      getOwed(fresh.id, me, XLM.address),
      getOwed(fresh.id, me, USDC.address),
    ]);
    setHolding(h);
    setOwed({
      who: me,
      xlm: fromUnits(x),
      usdc: fromUnits(u),
      needsUsdcTrustline: u > 0n && !(await hasTrustline(me, USDC)),
    });
  }, [initial.id, signer]);

  useEffect(() => {
    load().catch((e) => setError(explainError(e)));
  }, [load]);

  // Phones and desktops each get a copy of this panel, so ids must differ.
  const id = useId();

  const act = async (work: () => Promise<Done>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await work());
      setDeposit("");
      await Promise.all([load(), wallet.refresh(), refreshLedger()]);
      router.refresh();
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  };

  const value = Number(deposit);
  const spendable = Math.max(0, Math.floor((xlm ?? 0) - KEEP));
  const problem =
    deposit === "" || !Number.isFinite(value)
      ? null
      : value < strategy.minDeposit
        ? `The smallest deposit is ${strategy.minDeposit} XLM.`
        : xlm !== null && value > spendable
          ? `You can deposit up to ${amount(spendable, 0)} XLM.`
          : null;

  const join = () =>
    act(async () => {
      if (!signer) throw new Error("Connect an account first.");
      const fresh = await getStrategy(strategy.id);
      const { hash } = await send(
        await buildJoin(fresh, signer.publicKey, toUnits(deposit), signer),
      );
      return { hash, text: `You put in ${amount(value)} XLM. It is already earning.` };
    });

  const leave = () =>
    act(async () => {
      if (!signer || !holding) throw new Error("Connect an account first.");
      const fresh = await getStrategy(strategy.id);
      const shares = share === 100 ? holding.sharesRaw : (holding.sharesRaw * BigInt(share)) / 100n;
      const canReceiveUsdc =
        fresh.quote !== USDC.address || (await hasTrustline(signer.publicKey, USDC));
      const { hash, result } = await send(await buildExit(fresh, signer.publicKey, shares, signer));
      const base = `You got back ${amount(fromUnits(result.base), 6)} XLM`;
      if (result.quote === 0n) return { hash, text: `${base}.` };
      const usdc = `${amount(fromUnits(result.quote), 6)} USDC`;
      return {
        hash,
        text: canReceiveUsdc
          ? `${base} and ${usdc}.`
          : `${base}. ${usdc} was set aside for you to collect.`,
      };
    });

  const collect = (token: "xlm" | "usdc") =>
    act(async () => {
      if (!signer) throw new Error("Connect an account first.");
      const asset = token === "xlm" ? XLM : USDC;
      if (token === "usdc") {
        await ensureTrustline(signer, asset);
        setOwed((current) =>
          current.who === signer.publicKey ? { ...current, needsUsdcTrustline: false } : current,
        );
      }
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
            {amount(held.value, 4)} XLM
          </div>
          <div className="text-[15px] tabular-nums text-white/85">
            {signed(held.value / held.paid - 1, 4)} on {amount(held.paid)} XLM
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
                Amount in XLM
              </label>
              {xlm !== null && (
                <button
                  type="button"
                  className="text-[14px] text-signal underline underline-offset-2"
                  onClick={() => setDeposit(String(spendable))}
                >
                  You have {amount(xlm, 0)}
                </button>
              )}
            </div>
            <input
              id={`${id}-deposit`}
              className="field text-[20px] tabular-nums"
              inputMode="decimal"
              autoComplete="off"
              placeholder="100"
              value={deposit}
              onChange={(e) => {
                const next = e.target.value.replace(",", ".");
                if (/^\d*\.?\d{0,7}$/.test(next)) setDeposit(next);
              }}
            />
            {problem && <p className="text-[14px] text-alarm">{problem}</p>}
            {xlm === 0 && (
              <button
                type="button"
                className="button-quiet"
                onClick={wallet.addTestXlm}
                disabled={wallet.busy}
              >
                Get free test XLM
              </button>
            )}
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
            <button type="button" className="button min-h-12" onClick={leave} disabled={busy}>
              {busy
                ? "Waiting for the network…"
                : `Take out about ${amount((held.value * share) / 100, 2)} XLM`}
            </button>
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
          (["xlm", "usdc"] as const)
            .filter((t) => owed[t] > 0)
            .map((t) => (
              <div key={t} className="mt-3">
                <button
                  type="button"
                  className="button-quiet w-full"
                  onClick={() => collect(t)}
                  disabled={busy}
                >
                  Collect {amount(owed[t], 7)} {t.toUpperCase()} set aside for you
                </button>
                {t === "usdc" && owed.needsUsdcTrustline && (
                  <p className="mt-2 text-[14px] text-soft">
                    Your account will first be set up to hold USDC, which locks 0.5 XLM.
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
          This strategy is run by its creator’s own agent, not by Supercargo’s.
        </p>
      )}
    </section>
  );
}
