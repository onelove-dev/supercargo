import {
  getDecisions,
  getSafety,
  getStrategy,
  getTrades,
  isStrategy,
  type LoggedDecision,
  listStrategies,
  type Market,
  observe,
  observeMainnet,
  REGISTRY,
  type Safety,
  type Strategy,
  type Trade,
} from "@supercargo/sdk";
import { unstable_cache } from "next/cache";
import { LEDGER } from "./tag";

/** Share one ledger read between visitors for a few seconds. */
const recent = { revalidate: 20, tags: [LEDGER] };

/** The ledger can be unreachable. Pages then say so instead of breaking. */
async function attempt<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    console.error("Could not read the ledger:", (error as Error).message);
    return null;
  }
}

export const loadStrategies = (): Promise<Strategy[] | null> =>
  attempt(unstable_cache(listStrategies, ["strategies", REGISTRY], recent));

export const loadMarket = (): Promise<Market | null> =>
  attempt(unstable_cache(() => observe(), ["market", REGISTRY], recent));

/** Real rates, for comparison. They move slowly, so read them less often. */
export const loadMainnet = (): Promise<Market | null> =>
  attempt(unstable_cache(observeMainnet, ["mainnet", REGISTRY], { revalidate: 300 }));

export interface StrategyPage {
  strategy: Strategy;
  decisions: LoggedDecision[];
  trades: Trade[];
  /** `null` for a strategy from before the loss limits. */
  safety: Safety | null;
}

/** `undefined` if there is no such strategy, `null` if the ledger is unreachable. */
export async function loadStrategy(id: string): Promise<StrategyPage | null | undefined> {
  if (!/^C[A-Z2-7]{55}$/.test(id)) return undefined;
  const known = await attempt(() => isStrategy(id));
  if (known === null) return null;
  if (!known) return undefined;
  const read = async () => {
    const strategy = await getStrategy(id);
    const [decisions, trades, safety] = await Promise.all([
      getDecisions(strategy),
      strategy.trades > 0 ? getTrades(strategy) : [],
      getSafety(id),
    ]);
    return { strategy, decisions, trades, safety };
  };
  return attempt(unstable_cache(read, ["strategy", REGISTRY, id], recent));
}
