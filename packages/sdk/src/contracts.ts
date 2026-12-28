import { contract } from "@stellar/stellar-sdk";
import { NETWORK, REGISTRY } from "./config.ts";
import { registrySpec, strategySpec } from "./generated/specs.ts";
import type { Plan } from "./optimise.ts";
import { patiently } from "./rpc.ts";

/** Signs a transaction envelope. A keypair or a browser wallet can provide it. */
export interface Signer {
  publicKey: string;
  signTransaction: contract.SignTransaction;
}

type Tx<T> = Promise<contract.AssembledTransaction<T>>;
type Result<T> = contract.Result<T>;

export interface RawCarry {
  borrow_from: number;
  lend_to: number;
  ltv_bps: number;
}
export interface RawPlan {
  weights: number[];
  carry: { tag: "Off"; values?: undefined } | { tag: "On"; values: readonly [RawCarry] };
}
export interface RawMandate {
  name: string;
  asset: string;
  quote: string | undefined;
  venues: string[];
  max_weight_bps: number;
  max_ltv_bps: number;
  cooldown: bigint;
  creator_fee_bps: number;
  min_deposit: bigint;
}
export interface RawMemo {
  note: string;
  evidence: Uint8Array;
}
export interface RawSnapshot {
  terms: {
    registry: string;
    creator: string;
    operator: string;
    protocol: string;
    protocol_fee_bps: number;
  };
  mandate: RawMandate;
  plan: RawPlan;
  open: boolean;
  created_at: bigint;
  last_rebalance: bigint;
  decisions: number;
  members: number;
  total_shares: bigint;
  nav: bigint;
  idle: bigint;
  supplied: bigint[];
  debt: bigint;
  lent: bigint;
  ltv_bps: number;
}
export interface RawFigures {
  supplied: bigint;
  borrowed: bigint;
  ir_mod: bigint;
  target: number;
  max_util: number;
  curve: number[];
  c_factor: number;
  l_factor: number;
}
export interface RawReading {
  value: bigint;
  base_price: bigint;
  quote_price: bigint;
  venues: { status: number; take: number; reserves: RawFigures[] }[];
}
export interface RawLogEntry {
  timestamp: bigint;
  ledger: number;
  plan: RawPlan;
  note: string;
  evidence: Uint8Array;
  evidence_hash: Uint8Array;
  reading: RawReading;
}

export interface StrategyContract {
  join(a: { from: string; amount: bigint; min_shares: bigint }): Tx<Result<bigint>>;
  exit(a: {
    from: string;
    shares: bigint;
    min_base: bigint;
  }): Tx<Result<{ base: bigint; quote: bigint }>>;
  rebalance(a: { plan: RawPlan; memo: RawMemo }): Tx<Result<bigint>>;
  deleverage(): Tx<Result<bigint>>;
  checkpoint(): Tx<void>;
  close(): Tx<void>;
  claim(a: { who: string; token: string }): Tx<Result<bigint>>;
  snapshot(): Tx<Result<RawSnapshot>>;
  member(a: { who: string }): Tx<{ shares: bigint; basis: bigint }>;
  owed(a: { who: string; token: string }): Tx<bigint>;
  decision(a: { index: number }): Tx<RawLogEntry | undefined>;
  history(): Tx<{ timestamp: bigint; share_price: bigint }[]>;
}

export interface RegistryContract {
  publish(a: {
    creator: string;
    operator: string;
    mandate: RawMandate;
    plan: RawPlan;
    memo: RawMemo;
    bond: bigint;
  }): Tx<Result<string>>;
  count(): Tx<number>;
  list(a: { start: number; limit: number }): Tx<string[]>;
  is_strategy(a: { strategy: string }): Tx<boolean>;
}

const specs = {
  registry: new contract.Spec(registrySpec),
  strategy: new contract.Spec(strategySpec),
};

function connect<T>(spec: contract.Spec, contractId: string, signer?: Partial<Signer>): T {
  const client = new contract.Client(spec, {
    contractId,
    rpcUrl: NETWORK.rpcUrl,
    networkPassphrase: NETWORK.passphrase,
    ...signer,
  });
  // Calling a method only prepares a transaction, so it is safe to repeat.
  return new Proxy(client, {
    get(target, name) {
      const method = Reflect.get(target, name);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => patiently(async () => method.apply(target, args));
    },
  }) as unknown as T;
}

export function strategyContract(id: string, signer?: Partial<Signer>): StrategyContract {
  return connect(specs.strategy, id, signer);
}

export function registryContract(signer?: Partial<Signer>, id = REGISTRY): RegistryContract {
  return connect(specs.registry, id, signer);
}

export function toRawPlan({ weightsBps, carry }: Plan): RawPlan {
  return {
    weights: weightsBps,
    carry: carry
      ? {
          tag: "On",
          values: [{ borrow_from: carry.borrowFrom, lend_to: carry.lendTo, ltv_bps: carry.ltvBps }],
        }
      : { tag: "Off" },
  };
}

export function fromRawPlan({ weights, carry }: RawPlan): Plan {
  if (carry.tag === "Off") return { weightsBps: [...weights], carry: null };
  const [c] = carry.values;
  return {
    weightsBps: [...weights],
    carry: { borrowFrom: c.borrow_from, lendTo: c.lend_to, ltvBps: c.ltv_bps },
  };
}
