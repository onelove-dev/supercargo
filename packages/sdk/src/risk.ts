import { assetInfo } from "./config.ts";
import { type Market, utilisation } from "./market.ts";
import type { Limits, Plan } from "./optimise.ts";

export interface Risk {
  /** Never "low": every strategy can lose money if a lending pool fails. */
  level: "Lower" | "Medium" | "Higher";
  reasons: string[];
}

const LEVELS = ["Lower", "Medium", "Higher"] as const;
/** Above this, a wave of withdrawals could empty a pool for a while. */
const TIGHT = 0.9;
const MODEST_LTV_BPS = 4_000;

const percent = (n: number) => `${Math.round(n * 100)}%`;

/**
 * Judge a strategy by what its rules allow and by the pools it uses now. The
 * rules count even when unused, because the agent may use them tomorrow.
 */
export function assessRisk(market: Market, limits: Limits, plan: Plan): Risk {
  const base = assetInfo(market.base).symbol;
  const quote = assetInfo(market.quote).symbol;
  const reasons: string[] = [];
  let score = 0;

  if (limits.maxLtvBps === 0) {
    reasons.push("It only lends. Its rules never let it borrow.");
  } else {
    score += limits.maxLtvBps > MODEST_LTV_BPS ? 2 : 1;
    reasons.push(
      `It may borrow ${quote}, up to ${limits.maxLtvBps / 100}% of the ${base} behind the loan.`,
    );
  }

  const { carry } = plan;
  const from = carry && market.venues[carry.borrowFrom];
  if (carry && from && carry.ltvBps > 0) {
    const limit = from.base.collateralFactor * from.quote.liabilityFactor;
    const rise = limit / (carry.ltvBps / 10_000) - 1;
    reasons.push(
      `The pool could sell its ${base} if ${quote} rose more than about ${percent(rise)} against ${base}.`,
    );
  }

  const used = market.venues.filter((_, i) => (plan.weightsBps[i] ?? 0) > 0);
  const tight = used.filter((v) => utilisation(v.base) > TIGHT);
  if (tight.length > 0) {
    score += 1;
    for (const v of tight) {
      const out = percent(utilisation(v.base));
      reasons.push(`${v.name} has lent out ${out} of its ${base}. At 100%, withdrawals must wait.`);
    }
  }
  for (const v of used.filter((v) => v.status > 1)) {
    score += 2;
    reasons.push(`${v.name} has a warning status, so the agent will move out.`);
  }
  return { level: LEVELS[Math.min(score, 2)] ?? "Higher", reasons };
}
