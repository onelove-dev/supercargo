"use client";

import {
  AGENT,
  afterFees,
  assessRisk,
  assetOf,
  buildPublish,
  decide,
  limitsOf,
  type Market,
  marketFor,
  observe,
  otherAsset,
  pricesDisputed,
  type Recipe,
  STYLES,
  type Style,
  send,
  tidy,
  venueName,
  XLM,
} from "@supercargo/sdk";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { explainError } from "@/lib/errors";
import { percent } from "@/lib/format";
import { refreshLedger } from "@/lib/refresh";
import { ConnectChoices, TestMoney } from "./account";
import { Chat } from "./chat";
import { TestnetNote } from "./chrome";
import { NameFlags } from "./flag";
import { RiskLabel } from "./risk";
import { useWallet } from "./wallet";

const PROTOCOL_FEE_BPS = 200;

const TEMPLATES: Record<Style, string> = {
  lend: "Lend only",
  carry: "Lend and borrow",
  liquidity: "Lend and earn trading fees",
  arbitrage: "Lend and trade price gaps",
};

const START: Recipe = { name: "", asset: "USDC", feePercent: 10, ...STYLES.lend };

function Slider({
  id,
  label,
  hint,
  value,
  shown,
  onChange,
  ...range
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  shown: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="grid content-start gap-1">
      <label htmlFor={id} className="flex justify-between gap-3 font-semibold">
        {label} <span className="tabular-nums">{shown}</span>
      </label>
      <input
        id={id}
        type="range"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 w-full accent-signal"
        aria-describedby={`${id}-hint`}
        {...range}
      />
      <p id={`${id}-hint`} className="text-[14px] text-soft">
        {hint}
      </p>
    </div>
  );
}

export function Publish({ market: live }: { market: Market }) {
  const { signer, xlm, usdc, refresh } = useWallet();
  const router = useRouter();
  const [recipe, setRecipe] = useState<Recipe>(START);
  const [bond, setBond] = useState("20");
  const [hosted, setHosted] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deposit = Number(bond);
  const { name, feePercent: fee } = recipe;
  const asset = assetOf(recipe);
  const limits = useMemo(() => limitsOf(recipe), [recipe]);
  // Every change goes through the same rules as a draft from the AI.
  const change = (part: Partial<Recipe>) =>
    setRecipe((r) => ({ ...tidy({ ...r, ...part }), name: part.name ?? r.name }));
  const market = useMemo(() => marketFor(live, { asset: asset.address }), [live, asset]);
  const other = otherAsset(asset.address).symbol;
  const draft = useMemo(() => {
    try {
      return decide(market, limits, deposit > 0 ? deposit : 1);
    } catch {
      return null;
    }
  }, [market, limits, deposit]);
  const disputed = pricesDisputed(market, limits);
  const net = draft
    ? afterFees(draft.evidence.apr, {
        creatorFeeBps: fee * 100,
        protocolFeeBps: PROTOCOL_FEE_BPS,
      })
    : null;
  const balance = asset === XLM ? xlm : usdc;
  const short = balance !== null && deposit > balance - (asset === XLM ? 10 : 0);
  const ready = name.trim().length > 0 && deposit >= 1 && !short && draft !== null;

  const publish = async () => {
    if (!signer) return;
    setBusy(true);
    setError(null);
    try {
      // Decide on rates from this moment, not from when the page was opened.
      const decision = decide(
        marketFor(await observe(), { asset: asset.address }),
        limits,
        deposit,
      );
      const terms = {
        name: name.trim(),
        asset: asset.address,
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
  const { minLiquidityPercent: least, maxLiquidityPercent: most } = recipe;
  return (
    <div className="grid items-start gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="grid min-w-0 max-w-[680px] gap-9">
        <div>
          <h1 className="text-[38px] sm:text-[46px]">Build a strategy</h1>
          <p className="mt-3 text-[17px] text-soft">
            Say what you want in your own words. The AI reads the live markets and drafts it, you
            change what you like, and the rules are fixed once you publish.
          </p>
        </div>
        <div className="grid gap-3">
          <Chat recipe={recipe} onRecipe={setRecipe} />
          <div className="flex flex-wrap items-center gap-2 text-[15px]">
            <span className="mr-1 text-soft">Or start from</span>
            {(Object.keys(TEMPLATES) as Style[]).map((key) => (
              <button
                key={key}
                type="button"
                className="min-h-11 rounded-lg border border-line px-3.5 hover:border-ink"
                onClick={() => change(STYLES[key])}
              >
                {TEMPLATES[key]}
              </button>
            ))}
          </div>
        </div>
        <form
          className="grid gap-9"
          onSubmit={(e) => {
            e.preventDefault();
            void publish();
          }}
        >
          <fieldset className="grid gap-7">
            <legend className="mb-5 text-[24px] font-bold tracking-tight">The rules</legend>
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="grid content-start gap-2">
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
                  onChange={(e) => change({ name: e.target.value })}
                />
              </div>
              <fieldset>
                <legend className="mb-2 font-semibold">People put in</legend>
                <div className="grid grid-cols-2 gap-2.5">
                  {(["USDC", "XLM"] as const).map((symbol) => (
                    <label
                      key={symbol}
                      className="flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border border-line px-4 has-checked:border-signal has-checked:bg-signal/5 has-focus-visible:outline-2 has-focus-visible:outline-signal"
                    >
                      <input
                        type="radio"
                        name="asset"
                        className="size-4 accent-signal"
                        checked={recipe.asset === symbol}
                        onChange={() => change({ asset: symbol })}
                      />
                      {symbol}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
              <Slider
                id="pool"
                label="Most in one lending pool"
                hint="Lower spreads the money out more."
                value={recipe.maxPoolPercent}
                shown={`${recipe.maxPoolPercent}%`}
                min={50}
                max={100}
                step={5}
                onChange={(maxPoolPercent) => change({ maxPoolPercent })}
              />
              <Slider
                id="borrow"
                label={`Most ${other} it may borrow`}
                hint={
                  least > 0
                    ? "Not possible while some money must earn trading fees."
                    : "To lend where it pays more than the loan costs. Adds risk."
                }
                value={recipe.maxBorrowPercent}
                shown={recipe.maxBorrowPercent === 0 ? "Nothing" : `${recipe.maxBorrowPercent}%`}
                min={0}
                max={40}
                step={5}
                onChange={(maxBorrowPercent) =>
                  change({
                    maxBorrowPercent,
                    ...(maxBorrowPercent > 0 && { minLiquidityPercent: 0 }),
                  })
                }
              />
              <Slider
                id="liquidity"
                label="Most earning trading fees"
                hint={`Kept in exchange pools, half as ${other}. Loses if ${other} falls.`}
                value={most}
                shown={most === 0 ? "Nothing" : `${most}%`}
                min={0}
                max={80}
                step={10}
                onChange={(maxLiquidityPercent) => change({ maxLiquidityPercent })}
              />
              {most > 0 && (
                <Slider
                  id="liquidity-least"
                  label="And at least"
                  hint="0% lets the agent stay out when lending pays more."
                  value={least}
                  shown={`${least}%`}
                  min={0}
                  max={80}
                  step={10}
                  onChange={(minLiquidityPercent) =>
                    change({
                      minLiquidityPercent,
                      maxLiquidityPercent: Math.max(most, minLiquidityPercent),
                    })
                  }
                />
              )}
            </div>
            <label className={choice}>
              <input
                type="checkbox"
                className="mt-1 size-4 accent-signal"
                checked={recipe.arbitrage}
                onChange={(e) => change({ arbitrage: e.target.checked })}
              />
              <span>
                <b className="font-semibold">Trade price gaps</b>
                <span className="block text-[15px] text-soft">
                  Buy on one exchange and sell on another in a single step. The contract cancels the
                  trade unless it ends with a profit.
                </span>
              </span>
            </label>
          </fieldset>
          <div className="grid gap-6 sm:grid-cols-2">
            <div className="grid content-start gap-2">
              <label htmlFor="bond" className="font-semibold">
                Your first deposit, in {asset.symbol}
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
                  : "It stays in while the strategy is open and other members hold shares."}
              </p>
              {short && <TestMoney asset={asset} />}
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
                onChange={(e) => change({ feePercent: Number(e.target.value) })}
                className="h-12 accent-signal"
              />
              <p className="text-[14px] text-soft">What you earn when the people who join do.</p>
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
                  It checks the markets every ten minutes, takes the strategies in turn, and acts
                  when it pays.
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
                  Only your key can move the money within the rules. You run the agent.
                </span>
              </span>
            </label>
          </fieldset>
          {signer ? (
            <button type="submit" className="button min-h-12" disabled={!ready || busy}>
              {busy ? "Publishing…" : `Publish and put in ${bond || 0} ${asset.symbol}`}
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
      </div>
      <aside className="panel p-6 lg:sticky lg:top-[92px]">
        <div className="flex items-center gap-3">
          <NameFlags name={name || "Quiet Harbour"} size={34} />
          <h2 className="min-w-0 text-[21px] break-words">{name || "Your strategy"}</h2>
        </div>
        {draft ? (
          <>
            <dl className="mt-6">
              <dt className="text-[14px] text-soft">Members would earn, a year, after fees</dt>
              <dd className="text-[34px] font-bold tracking-tight tabular-nums">{percent(net)}</dd>
            </dl>
            <div className="mt-3">
              <RiskLabel risk={assessRisk(market, limits, draft.plan)} />
            </div>
            <h3 className="mt-6 text-[17px]">Opening plan</h3>
            <ul className="mt-2 grid gap-1.5 text-[15px]">
              {draft.plan.weightsBps.map(
                (w, i) =>
                  w > 0 && (
                    <li key={market.venues[i]?.address} className="flex justify-between">
                      <span>Lend in {venueName(market.venues[i]?.address ?? "")}</span>
                      <span className="tabular-nums">{w / 100}%</span>
                    </li>
                  ),
              )}
              {draft.plan.liquidityBps.map(
                (w, i) =>
                  w > 0 && (
                    <li key={market.exchanges[i]?.address} className="flex justify-between">
                      <span>Trading fees on {market.exchanges[i]?.name}</span>
                      <span className="tabular-nums">{w / 100}%</span>
                    </li>
                  ),
              )}
              {draft.plan.carry && (
                <li className="flex justify-between">
                  <span>Borrow {other} against it</span>
                  <span className="tabular-nums">{draft.plan.carry.ltvBps / 100}%</span>
                </li>
              )}
            </ul>
            {recipe.arbitrage && (
              <p className="mt-3 text-[15px]">
                Price gaps come on top. Nobody can say how often, so they are not in the rate.
              </p>
            )}
            {disputed && (
              <p className="mt-3 text-[15px]">
                It only lends for now, because exchange prices are too far from the outside price.
                The agent can start earning trading fees once they agree.
              </p>
            )}
            <p className="mt-4 text-[14px] text-soft">
              Worked out from live rates and prices. Trading fees are an estimate. It is worked out
              again when you publish.
            </p>
            <TestnetNote className="mt-4 border-t border-line pt-4" />
          </>
        ) : disputed ? (
          <div className="mt-4 grid gap-4">
            <p>
              <b className="font-semibold">This cannot be published right now.</b> It must keep at
              least {least}% in exchange pools, but their prices are too far from the outside price,
              so the contract would refuse. That happens on the test network, where few people
              trade.
            </p>
            <p className="text-soft">
              You can let it lend for now. The agent may still put up to {most}% in exchange pools
              later, once prices agree.
            </p>
            <button
              type="button"
              className="button min-h-12"
              onClick={() => change({ minLiquidityPercent: 0 })}
            >
              Lend for now
            </button>
          </div>
        ) : (
          <p className="mt-4 text-soft">
            No plan fits these rules right now. Ask for less in exchange pools, or allow more in one
            lending pool.
          </p>
        )}
      </aside>
    </div>
  );
}
