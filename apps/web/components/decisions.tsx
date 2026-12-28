"use client";

import { type LoggedDecision, type Replay, replay } from "@supercargo/sdk";
import { useState } from "react";
import { ago, percent } from "@/lib/format";

/** Runs the recorded decision again, in the reader's own browser. */
function Check({ decision }: { decision: LoggedDecision }) {
  const [result, setResult] = useState<Replay | null>(null);
  const { evidence, plan } = decision;
  if (!evidence) return <p className="mt-3 text-[14px] text-soft">No market data was stored.</p>;
  if (!result) {
    return (
      <button
        type="button"
        className="mt-3 min-h-11 font-semibold text-signal underline underline-offset-4"
        onClick={() => setResult(replay(plan, evidence))}
      >
        Check this decision
      </button>
    );
  }
  const good = result.matches;
  return (
    <div className="mt-3 rounded-lg bg-wash p-4 text-[15px]" role="status">
      <b className={good ? "text-gain" : "text-alarm"}>
        {good ? "The return matches the recorded data." : "This does not match what was recorded."}
      </b>{" "}
      {result.rank > 0 ? (
        <>
          Your browser scored all {result.candidates} plans the rules allowed, using the rates the
          operator recorded. This one came {result.rank === 1 ? "first" : `#${result.rank}`} with{" "}
          {percent(result.apr)} a year
          {result.rank === 1 ? "." : `, against ${percent(result.bestApr)} for the best.`}
        </>
      ) : (
        "The plan is outside the limits it claims to follow."
      )}
    </div>
  );
}

export function Decisions({ decisions }: { decisions: LoggedDecision[] }) {
  return (
    <ol className="grid gap-6">
      {decisions.map((d) => (
        <li key={d.index} className="border-l-2 border-line pl-5">
          <div className="text-[14px] text-soft" suppressHydrationWarning>
            {d.index === 0 ? "Opening plan" : `Move ${d.index}`}, {ago(d.time)}, picked by{" "}
            {d.evidence?.by === "optimiser" ? "the optimiser" : (d.evidence?.by ?? "the operator")}
          </div>
          <p className="mt-1 max-w-[68ch]">{d.note}</p>
          <Check decision={d} />
        </li>
      ))}
    </ol>
  );
}
