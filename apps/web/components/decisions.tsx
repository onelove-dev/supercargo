"use client";

import { checkDecision, type Limits, type LoggedDecision, type Replay } from "@supercargo/sdk";
import { useState } from "react";
import { decider } from "@/lib/describe";
import { ago, percent } from "@/lib/format";

/** Runs a decision again in the reader's own browser, on what the contract saw. */
function Check({ decision, limits }: { decision: LoggedDecision; limits: Limits }) {
  const [result, setResult] = useState<Replay | null>(null);
  if (!decision.evidence) {
    return <p className="mt-3 text-[14px] text-soft">The operator did not say what to expect.</p>;
  }
  if (!result) {
    return (
      <button
        type="button"
        className="mt-3 min-h-11 font-semibold text-signal underline underline-offset-4"
        onClick={() => setResult(checkDecision({ limits }, decision))}
      >
        Check this decision
      </button>
    );
  }
  const good = result.matches;
  return (
    <div className="mt-3 rounded-lg bg-wash p-4 text-[15px]" role="status">
      <b className={good ? "text-gain" : "text-alarm"}>
        {good ? "The claim holds up." : "The claim does not fit what the contract saw."}
      </b>{" "}
      {result.rank > 0 ? (
        <>
          Your browser scored all {result.candidates} plans the rules allowed, on the pool figures
          that the contract read for itself. This one came{" "}
          {result.rank === 1 ? "first" : `#${result.rank}`} with {percent(result.apr)} a year
          {result.rank === 1 ? "" : `, against ${percent(result.bestApr)} for the best`}. The agent
          said {percent(result.claimed)}.
        </>
      ) : (
        "The plan was not one the rules or the open pools allowed."
      )}
    </div>
  );
}

export function Decisions({ decisions, limits }: { decisions: LoggedDecision[]; limits: Limits }) {
  return (
    <ol className="grid gap-6">
      {decisions.map((d) => (
        <li key={d.index} className="border-l-2 border-line pl-5">
          <div className="text-[14px] text-soft" suppressHydrationWarning>
            {d.index === 0 ? "Opening plan" : `Move ${d.index}`}, {ago(d.time)}, picked by{" "}
            {decider(d.evidence?.by)}
          </div>
          <p className="mt-1 max-w-[68ch]">{d.note}</p>
          <Check decision={d} limits={limits} />
        </li>
      ))}
    </ol>
  );
}
