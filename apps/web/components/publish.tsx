"use client";

import {
  AGENT,
  afterFees,
  buildPublish,
  decide,
  type Limits,
  type Market,
  observe,
  send,
  venueName,
} from "@supercargo/sdk";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { explainError } from "@/lib/errors";
import { percent } from "@/lib/format";
import { refreshLedger } from "@/lib/refresh";
import { ConnectChoices } from "./account";
import { TestnetNote } from "./chrome";
import { NameFlags } from "./flag";
import { useWallet } from "./wallet";

const PROTOCOL_FEE_BPS = 200;

const STYLES = {
  lend: {
    title: "Lend only",
    text: "Splits XLM between pools. Never borrows.",
    limits: { maxWeightBps: 7_000, maxLtvBps: 0 },
  },
  carry: {
    title: "Lend and carry",
    text: "Also borrows USDC where it is cheap and lends it where it pays more. Higher return, more risk.",
    limits: { maxWeightBps: 7_000, maxLtvBps: 4_000 },
  },
} satisfies Record<string, { title: string; text: string; limits: Limits }>;

type Style = keyof typeof STYLES;

export function Publish({ market }: { market: Market }) {
  const { signer, xlm, refresh } = useWallet();
  const router = useRouter();
  const [name, setName] = useState("");
  const [style, setStyle] = useState<Style>("lend");
  const [bond, setBond] = useState("100");
  const [fee, setFee] = useState(10);
  const [hosted, setHosted] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deposit = Number(bond);
  const { limits } = STYLES[style];
  const draft = useMemo(() => {
    try {
      return decide(market, limits, deposit > 0 ? deposit : 1);
    } catch {
      return null;
    }
  }, [market, limits, deposit]);
  const net = draft
    ? afterFees(draft.evidence.apr, {
        creatorFeeBps: fee * 100,
        protocolFeeBps: PROTOCOL_FEE_BPS,
      })
    : null;
  const short = xlm !== null && deposit > xlm - 10;
  const ready = name.trim().length > 0 && deposit >= 1 && !short && draft !== null;

  const publish = async () => {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      // Decide on rates from this moment, not from when the page was opened.
      const decision = decide(await observe(), limits, deposit);
      const terms = {
        name: name.trim(),
        limits,
        creatorFeeBps: fee * 100,
        minDeposit: 1,
        cooldown: 600,
      };
      const operator = hosted ? AGENT : signer.publicKey;
      const { result: id } = await send(
        await buildPublish(signer.publicKey, operator, terms, decision, deposit, signer),
      );
      await Promise.all([refresh(), refreshLedger()]);
      router.push(`/app/strategy/${id}`);
    } catch (e) {
      setError(explainError(e));
      setBusy(false);
    }
  };

  const choice =
    "flex cursor-pointer gap-3 rounded-lg border border-line p-4 has-checked:border-signal has-checked:bg-signal/5 has-focus-visible:outline-2 has-focus-visible:outline-signal";
  return (
    <div className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_380px]">
      <form
        className="grid max-w-[620px] gap-8"
        onSubmit={(e) => {
          e.preventDefault();
          void publish();
        }}
      >
        <div>
          <h1 className="text-[38px] sm:text-[46px]">Publish a strategy</h1>
          <p className="mt-3 text-[17px] text-soft">
            You make the first deposit, others can join, and you earn a share of their profit. The
            rules are fixed once you publish.
          </p>
        </div>
        <div className="grid gap-2">
          <label htmlFor="name" className="font-semibold">
            Name
          </label>
          <input
            id="name"
            className="field"
            maxLength={32}
            autoComplete="off"
            placeholder="Quiet Harbour"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <fieldset className="grid gap-2.5">
          <legend className="mb-2 font-semibold">What may it do?</legend>
          {(Object.keys(STYLES) as Style[]).map((key) => (
            <label key={key} className={choice}>
              <input
                type="radio"
                name="style"
                className="mt-1 size-4 accent-signal"
                checked={style === key}
                onChange={() => setStyle(key)}
              />
              <span>
                <b className="font-semibold">{STYLES[key].title}</b>
                <span className="block text-[15px] text-soft">{STYLES[key].text}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-6 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            <label htmlFor="bond" className="font-semibold">
              Your first deposit, in XLM
            </label>
            <input
              id="bond"
              className="field tabular-nums"
              inputMode="decimal"
              value={bond}
              onChange={(e) => /^\d*\.?\d{0,7}$/.test(e.target.value) && setBond(e.target.value)}
            />
            <p className={`text-[14px] ${short ? "text-alarm" : "text-soft"}`}>
              {short
                ? "That is more than this account can spare."
                : "It stays in while the strategy is open, so members know you share the risk."}
            </p>
          </div>
          <div className="grid content-start gap-2">
            <label htmlFor="fee" className="flex justify-between font-semibold">
              Your share of profit <span className="tabular-nums">{fee}%</span>
            </label>
            <input
              id="fee"
              type="range"
              min={0}
              max={30}
              value={fee}
              onChange={(e) => setFee(Number(e.target.value))}
              className="h-12 accent-signal"
            />
          </div>
        </div>
        <fieldset className="grid gap-2.5">
          <legend className="mb-2 font-semibold">Who looks after it?</legend>
          <label className={choice}>
            <input
              type="radio"
              name="operator"
              className="mt-1 size-4 accent-signal"
              checked={hosted}
              onChange={() => setHosted(true)}
            />
            <span>
              <b className="font-semibold">Supercargo’s agent</b>
              <span className="block text-[15px] text-soft">
                It checks the pools every ten minutes and moves when it pays.
              </span>
            </span>
          </label>
          <label className={choice}>
            <input
              type="radio"
              name="operator"
              className="mt-1 size-4 accent-signal"
              checked={!hosted}
              onChange={() => setHosted(false)}
            />
            <span>
              <b className="font-semibold">Your own agent</b>
              <span className="block text-[15px] text-soft">
                Only your key can move the money between pools. You run the agent.
              </span>
            </span>
          </label>
        </fieldset>
        {signer ? (
          <button type="submit" className="button min-h-12" disabled={!ready || busy}>
            {busy ? "Publishing…" : `Publish and put in ${bond || 0} XLM`}
          </button>
        ) : (
          <ConnectChoices />
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-[#fdeceb] p-3 text-[15px]">
            {error}
          </p>
        )}
      </form>
      <aside className="panel p-6 lg:sticky lg:top-[92px]">
        <div className="flex items-center gap-3">
          <NameFlags name={name || "Quiet Harbour"} size={34} />
          <h2 className="text-[21px]">{name || "Your strategy"}</h2>
        </div>
        {draft ? (
          <>
            <dl className="mt-6">
              <dt className="text-[14px] text-soft">Members would earn, a year, after fees</dt>
              <dd className="text-[34px] font-bold tracking-tight tabular-nums">{percent(net)}</dd>
            </dl>
            <h3 className="mt-6 text-[17px]">Opening plan</h3>
            <ul className="mt-2 grid gap-1.5 text-[15px]">
              {draft.plan.weightsBps.map((w, i) => (
                <li key={market.venues[i]?.address} className="flex justify-between">
                  <span>Lend in {venueName(market.venues[i]?.address ?? "")}</span>
                  <span className="tabular-nums">{w / 100}%</span>
                </li>
              ))}
              {draft.plan.carry && (
                <li className="flex justify-between">
                  <span>Borrow USDC against it</span>
                  <span className="tabular-nums">{draft.plan.carry.ltvBps / 100}%</span>
                </li>
              )}
            </ul>
            <p className="mt-4 text-[14px] text-soft">
              Worked out from the live rates in {market.venues.length} pools. It is worked out again
              when you publish.
            </p>
            <TestnetNote className="mt-4 border-t border-line pt-4" />
          </>
        ) : (
          <p className="mt-4 text-soft">No plan fits these rules in the current market.</p>
        )}
      </aside>
    </div>
  );
}
