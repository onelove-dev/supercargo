import { rpc, StrKey } from "@stellar/stellar-sdk";
import {
  type AssetInfo,
  EXCHANGES,
  type ExchangeInfo,
  NETWORK,
  ORACLE,
  PRICE_FEED,
  USDC,
  VENUES,
  type VenueInfo,
  venueName,
  XLM,
} from "./config.ts";
import type { RawFigures, RawReading } from "./contracts.ts";
import { address, assetKey, patiently, reader, symbolKey, type View } from "./rpc.ts";

/** One asset in one lending pool, in plain units and fractions. */
export interface Reserve {
  supplied: number;
  borrowed: number;
  /** Utilisation the pool aims for, and the most it allows after a borrow. */
  target: number;
  maxUtil: number;
  /** Interest curve: base rate, then the slope up to target, to 95%, to 100%. */
  curve: [number, number, number, number];
  /** Multiplier the pool moves over time to pull utilisation to its target. */
  modifier: number;
  /** Share of the interest the pool keeps. */
  take: number;
  /** How much of a deposit counts as collateral, and of a loan as debt. */
  collateralFactor: number;
  liabilityFactor: number;
}

export interface VenueState {
  address: string;
  name: string;
  /** Blend pool status. 0 and 1 are fully active, 2 and 3 allow no borrowing. */
  status: number;
  base: Reserve;
  quote: Reserve;
}

/** A pool on an exchange that trades the base asset against the quote asset. */
export interface ExchangeState {
  address: string;
  name: string;
  /** What the pool holds of each. */
  base: number;
  quote: number;
  /** The part of each trade that goes to liquidity providers. */
  fee: number;
  /**
   * What providers earned from fees lately, per year. An estimate from the
   * exchange's own statistics: contracts do not record how much was traded.
   */
  feeApr: number;
}

/** Everything the agent looks at before it decides. */
export interface Market {
  ledger: number;
  base: string;
  quote: string;
  /** Price of the base and quote asset, from the oracle the pools use. */
  basePrice: number;
  quotePrice: number;
  /** Independent reference price: base per quote. 0 if there is none. */
  rate: number;
  venues: VenueState[];
  exchanges: ExchangeState[];
}

interface RawReserve {
  config: {
    util: number;
    max_util: number;
    r_base: number;
    r_one: number;
    r_two: number;
    r_three: number;
    c_factor: number;
    l_factor: number;
    decimals: number;
  };
  data: {
    b_rate: bigint;
    d_rate: bigint;
    b_supply: bigint;
    d_supply: bigint;
    ir_mod: bigint;
  };
}

const SCALE_7 = 1e7;
const SCALE_12 = 1e12;

function toReserve({ config, data }: RawReserve, take: number): Reserve {
  const units = 10 ** config.decimals;
  const amount = (shares: bigint, rate: bigint) =>
    ((Number(shares) / units) * Number(rate)) / SCALE_12;
  return {
    supplied: amount(data.b_supply, data.b_rate),
    borrowed: amount(data.d_supply, data.d_rate),
    target: config.util / SCALE_7,
    maxUtil: config.max_util / SCALE_7,
    curve: [
      config.r_base / SCALE_7,
      config.r_one / SCALE_7,
      config.r_two / SCALE_7,
      config.r_three / SCALE_7,
    ],
    modifier: Number(data.ir_mod) / SCALE_7,
    take,
    collateralFactor: config.c_factor / SCALE_7,
    liabilityFactor: config.l_factor / SCALE_7,
  };
}

/** Where to look: a network, the pools on it, and a pair of assets. */
export interface Source {
  rpcUrl: string;
  passphrase: string;
  base: AssetInfo;
  quote: AssetInfo;
  venues: VenueInfo[];
  oracle: string;
  exchanges: ExchangeInfo[];
  /** Where the reference price comes from. Needed only with exchanges. */
  feed?: string;
}

export const TESTNET: Source = {
  rpcUrl: NETWORK.rpcUrl,
  passphrase: NETWORK.passphrase,
  base: XLM,
  quote: USDC,
  venues: VENUES,
  oracle: ORACLE,
  exchanges: EXCHANGES,
  feed: PRICE_FEED,
};

const FEE_STATISTICS = "https://amm-api-testnet.aqua.network/pools/";

/** Yearly fee income of an Aquarius pool, as Aquarius reports it. 0 if unknown. */
async function feeIncome({ kind, address: pool }: ExchangeInfo): Promise<number> {
  if (kind !== "Aquarius") return 0;
  try {
    const answer = await fetch(`${FEE_STATISTICS}${pool}/`, { signal: AbortSignal.timeout(4_000) });
    const apy = Number(((await answer.json()) as { apy?: string }).apy);
    return apy > 0 && apy < 1 ? apy : 0;
  } catch {
    return 0;
  }
}

async function readExchange(
  view: View,
  info: ExchangeInfo,
  baseFirst: boolean,
): Promise<ExchangeState> {
  const [reserves, feeApr] = await Promise.all([
    view<[bigint, bigint]>(info.address, "get_reserves"),
    feeIncome(info),
  ]);
  const [first, second] = reserves.map((r) => Number(r) / SCALE_7) as [number, number];
  const [base, quote] = baseFirst ? [first, second] : [second, first];
  return { address: info.address, name: info.name, base, quote, fee: info.fee, feeApr };
}

/** Dollar price of an asset from the reference feed. 0 if it has none. */
async function reference(view: View, feed: string, symbol: string): Promise<number> {
  const data = await view<{ price: bigint } | null>(feed, "lastprice", symbolKey(symbol));
  return data ? Number(data.price) : 0;
}

/** Exchanges sort their two tokens by the raw bytes of the address. */
const sortsFirst = (a: string, b: string) =>
  Buffer.compare(StrKey.decodeContract(a), StrKey.decodeContract(b)) < 0;

/** Read the current state of every venue for one pair of assets. */
export async function observe(source: Source = TESTNET): Promise<Market> {
  const { base, quote, venues, oracle } = source;
  const server = new rpc.Server(source.rpcUrl);
  const view = reader(server, source.passphrase);
  const price = async (asset: AssetInfo) => {
    const data = await view<{ price: bigint } | null>(oracle, "lastprice", assetKey(asset.address));
    if (!data) throw new Error(`The oracle has no price for ${asset.symbol}`);
    return Number(data.price) / SCALE_7;
  };
  const venue = async ({ address: pool, name }: VenueInfo): Promise<VenueState> => {
    const [config, baseRaw, quoteRaw] = await Promise.all([
      view<{ status: number; bstop_rate: number }>(pool, "get_config"),
      view<RawReserve>(pool, "get_reserve", address(base.address)),
      view<RawReserve>(pool, "get_reserve", address(quote.address)),
    ]);
    const take = config.bstop_rate / SCALE_7;
    return {
      address: pool,
      name,
      status: config.status,
      base: toReserve(baseRaw, take),
      quote: toReserve(quoteRaw, take),
    };
  };
  const rate = async () => {
    if (!source.feed) return 0;
    const [b, q] = await Promise.all(
      [base, quote].map(({ symbol }) => reference(view, source.feed as string, symbol)),
    );
    return b && q ? q / b : 0;
  };
  const baseFirst = sortsFirst(base.address, quote.address);
  const [{ sequence: ledger }, basePrice, quotePrice, states, exchanges, fair] = await Promise.all([
    patiently(() => server.getLatestLedger()),
    price(base),
    price(quote),
    Promise.all(venues.map(venue)),
    Promise.all(source.exchanges.map((x) => readExchange(view, x, baseFirst))),
    rate(),
  ]);
  return {
    ledger,
    base: base.address,
    quote: quote.address,
    basePrice,
    quotePrice,
    rate: fair,
    venues: states,
    exchanges,
  };
}

/**
 * What one unit of the base asset is worth in dollars, counting USDC as one. It
 * uses the reference price. The pools' own oracle is a mock on testnet, and only
 * stands in when there is no reference.
 */
export function dollarPrice(market: Market): number {
  if (market.base === USDC.address) return 1;
  return market.rate > 0 ? 1 / market.rate : market.basePrice;
}

/** The same market for people who deposit the other asset. */
export function flip(market: Market): Market {
  return {
    ...market,
    base: market.quote,
    quote: market.base,
    basePrice: market.quotePrice,
    quotePrice: market.basePrice,
    rate: market.rate > 0 ? 1 / market.rate : 0,
    venues: market.venues.map((v) => ({ ...v, base: v.quote, quote: v.base })),
    exchanges: market.exchanges.map((x) => ({ ...x, base: x.quote, quote: x.base })),
  };
}

/** The market as seen by a strategy: its asset first, its venues in its order. */
export function marketFor(
  market: Market,
  s: { asset: string; venues?: string[]; exchanges?: string[] },
): Market {
  const facing = s.asset === market.quote ? flip(market) : market;
  if (facing.base !== s.asset) throw new Error("Unknown asset");
  if (!s.venues) return facing;
  return {
    ...facing,
    exchanges: (s.exchanges ?? []).map((address) => {
      const exchange = facing.exchanges.find((x) => x.address === address);
      if (!exchange) throw new Error(`Unknown exchange ${address}`);
      return exchange;
    }),
    venues: s.venues.map((address) => {
      const venue = facing.venues.find((v) => v.address === address);
      if (!venue) throw new Error(`Unknown venue ${address}`);
      return venue;
    }),
  };
}

const NOTHING: Reserve = {
  supplied: 0,
  borrowed: 0,
  target: 1,
  maxUtil: 0,
  curve: [0, 0, 0, 0],
  modifier: 1,
  take: 0,
  collateralFactor: 0,
  liabilityFactor: 0,
};

/** Turn what a contract read from the pools into the market it describes. */
export function fromReading(
  reading: RawReading,
  s: { asset: string; quote: string | null; venues: string[]; exchanges: string[] },
  ledger: number,
  /** Fee income the agent assumed. The contract cannot know it. */
  fees: number[] = [],
): Market {
  const reserve = (raw: RawFigures | undefined, take: number): Reserve => {
    if (!raw) return NOTHING;
    const [base = 0, one = 0, two = 0, three = 0] = raw.curve.map((x) => x / SCALE_7);
    return {
      supplied: Number(raw.supplied) / SCALE_7,
      borrowed: Number(raw.borrowed) / SCALE_7,
      target: raw.target / SCALE_7,
      maxUtil: raw.max_util / SCALE_7,
      curve: [base, one, two, three],
      modifier: Number(raw.ir_mod) / SCALE_7,
      take,
      collateralFactor: raw.c_factor / SCALE_7,
      liabilityFactor: raw.l_factor / SCALE_7,
    };
  };
  return {
    ledger,
    base: s.asset,
    quote: s.quote ?? "",
    basePrice: Number(reading.base_price) / SCALE_7,
    quotePrice: Number(reading.quote_price) / SCALE_7,
    rate: Number(reading.rate) / SCALE_12,
    exchanges: reading.markets.map(({ base, quote }, i) => ({
      address: s.exchanges[i] ?? "",
      name: venueName(s.exchanges[i] ?? ""),
      base: Number(base) / SCALE_7,
      quote: Number(quote) / SCALE_7,
      fee: EXCHANGES.find((x) => x.address === s.exchanges[i])?.fee ?? 0,
      feeApr: fees[i] ?? 0,
    })),
    venues: reading.venues.map(({ status, take, reserves }, i) => {
      const address = s.venues[i] ?? "";
      const [base, quote] = reserves.map((r) => reserve(r, take / SCALE_7));
      return {
        address,
        name: venueName(address),
        status,
        base: base ?? NOTHING,
        quote: quote ?? NOTHING,
      };
    }),
  };
}

/** How far a pool's price is from the reference, as a fraction of it. */
export function priceGap(market: Market, x: ExchangeState): number {
  if (market.rate <= 0 || x.quote <= 0) return Number.POSITIVE_INFINITY;
  return x.base / x.quote / market.rate - 1;
}

/**
 * The contract's own test before a trade: this pool and at least one other must
 * agree with the reference price.
 */
export function canTrade(market: Market, index: number, maxGapBps: number): boolean {
  const agrees = market.exchanges.map((x) => Math.abs(priceGap(market, x)) <= maxGapBps / 10_000);
  return (agrees[index] ?? false) && agrees.filter(Boolean).length > 1;
}

export function utilisation(r: Reserve): number {
  return r.supplied > 0 ? Math.min(r.borrowed / r.supplied, 1) : 0;
}

/** What borrowers pay per year. This is Blend's three-part interest curve. */
export function borrowApr(r: Reserve): number {
  const util = utilisation(r);
  const [base, one, two, three] = r.curve;
  if (util <= r.target) return ((util / r.target) * one + base) * r.modifier;
  if (util <= 0.95) {
    return (((util - r.target) / (0.95 - r.target)) * two + one + base) * r.modifier;
  }
  return ((util - 0.95) / 0.05) * three + (two + one + base) * r.modifier;
}

/** What lenders earn per year, after the pool's own cut. */
export function supplyApr(r: Reserve): number {
  return borrowApr(r) * utilisation(r) * (1 - r.take);
}

/** The reserve after money has been added (or removed, if negative). */
export function shift(r: Reserve, change: { supplied?: number; borrowed?: number }): Reserve {
  return {
    ...r,
    supplied: Math.max(r.supplied + (change.supplied ?? 0), 0),
    borrowed: Math.max(r.borrowed + (change.borrowed ?? 0), 0),
  };
}
