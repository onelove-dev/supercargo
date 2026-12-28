"use client";

import { getHolding, type Holding, type Strategy } from "@supercargo/sdk";
import Link from "next/link";
import { useEffect, useState } from "react";
import { symbolOf } from "@/lib/describe";
import { explainError } from "@/lib/errors";
import { amount, percent, signed } from "@/lib/format";
import { ConnectChoices } from "./account";
import { NameFlags } from "./flag";
import { useWallet } from "./wallet";

interface Row {
  strategy: Strategy;
  holding: Holding;
}

export function Portfolio({ strategies }: { strategies: Strategy[] }) {
  const { signer } = useWallet();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const who = signer?.publicKey;

  useEffect(() => {
    if (!who) return;
    let current = true;
    setRows(null);
    Promise.all(strategies.map(async (s) => ({ strategy: s, holding: await getHolding(s, who) })))
      .then((all) => current && setRows(all.filter((r) => r.holding.shares > 0)))
      .catch((e) => current && setError(explainError(e)));
    return () => {
      current = false;
    };
  }, [who, strategies]);

  const price = (s: Strategy) => (s.value > 0 ? s.valueUsd / s.value : 0);
  const value = rows?.reduce((sum, r) => sum + r.holding.value * price(r.strategy), 0) ?? 0;
  return (
    <>
      <h1 className="text-[38px] sm:text-[46px]">Your money</h1>
      {!who ? (
        <div className="panel mt-8 max-w-[440px] p-6">
          <p className="mb-5 text-soft">Connect an account to see what you hold.</p>
          <ConnectChoices />
        </div>
      ) : error ? (
        <p className="mt-6 rounded-lg bg-[#fdeceb] p-4">{error}</p>
      ) : rows === null ? (
        <p className="mt-6 text-soft">Reading the ledger…</p>
      ) : rows.length === 0 ? (
        <div className="panel mt-8 p-8">
          <h2 className="text-[22px]">You have not joined a strategy yet</h2>
          <p className="mt-2 mb-5 text-soft">Start with any amount from 1 USDC.</p>
          <Link href="/app" className="button">
            See the strategies
          </Link>
        </div>
      ) : (
        <>
          <p className="mt-4 text-[40px] font-bold leading-tight tracking-tight tabular-nums">
            ${amount(value, 2)}
          </p>
          <p className="text-soft">
            Of test money, at today’s test prices. Returns below are before fees on profit.
          </p>
          <ul className="panel mt-8 divide-y divide-line">
            {rows.map(({ strategy: s, holding: h }) => (
              <li
                key={s.id}
                className="relative flex flex-wrap items-center gap-x-6 gap-y-2 p-5 hover:bg-wash"
              >
                <NameFlags name={s.name} />
                <Link
                  href={`/app/strategy/${s.id}`}
                  className="font-semibold after:absolute after:inset-0"
                >
                  {s.name}
                </Link>
                <span className="text-soft tabular-nums">{percent(s.apr)} a year now</span>
                <span className="ml-auto text-right tabular-nums">
                  <b className="font-semibold">
                    {amount(h.value, 4)} {symbolOf(s)}
                  </b>
                  <span className="ml-3 text-soft">{signed(h.value / h.paid - 1, 4)}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
