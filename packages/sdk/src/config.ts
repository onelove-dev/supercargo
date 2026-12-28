import deployment from "../deployments/testnet.json" with { type: "json" };

export interface AssetInfo {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  /** Set for classic assets: a wallet needs a trustline before it can hold one. */
  issuer?: string;
}

export interface VenueInfo {
  name: string;
  address: string;
}

export const NETWORK = {
  name: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  explorer: "https://stellar.expert/explorer/testnet",
} as const;

export const XLM: AssetInfo = {
  symbol: "XLM",
  name: "Stellar Lumens",
  address: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  decimals: 7,
};

export const USDC: AssetInfo = {
  symbol: "USDC",
  name: "USD Coin (Blend testnet)",
  address: "CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU",
  decimals: 7,
  issuer: "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56",
};

export const ASSETS: AssetInfo[] = [XLM, USDC];

export const VENUES: VenueInfo[] = [
  {
    name: "Blend V2",
    address: "CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF",
  },
  {
    name: "Blend V2.1",
    address: "CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q",
  },
];

export type ExchangeKind = "Aquarius" | "Soroswap";

export interface ExchangeInfo extends VenueInfo {
  kind: ExchangeKind;
  /** The part of every trade that goes to the people who provide liquidity. */
  fee: number;
}

/** Pools that trade XLM against the same USDC that Blend lends. */
export const EXCHANGES: ExchangeInfo[] = [
  {
    name: "Aquarius",
    kind: "Aquarius",
    address: "CBXVVJ5BOTUVRPXUY54LXFILWC4ZTJWRP2GIVHBMOEAOPHSLGHBG3NNP",
    fee: 0.003,
  },
  {
    name: "Aquarius (0.1% fee)",
    kind: "Aquarius",
    address: "CAM2FIEZINPFYA6T6ACWHBJVIOJSJHGMTCSPJK7HFWBRGU2PLU2BED4F",
    fee: 0.001,
  },
  {
    name: "Soroswap",
    kind: "Soroswap",
    address: "CBR76WMT6J733CCVBP23M2EL5QGP5HXLPEFNFZGZ7IB6QHOJAHP7YM3V",
    fee: 0.003,
  },
];

/** Reflector's feed of prices from outside Stellar. The reference for trades. */
export const PRICE_FEED = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";

/** The oracle Blend's testnet pools use. A mock whose prices are set by hand. */
export const ORACLE = "CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI";

export const REGISTRY: string = deployment.registry;

/** The hosted agent. Name it as operator and it looks after your strategy. */
export const AGENT = "GDSGI2L6EECLZUZQZRCKECZUQA5ASVFGOS5MXCEMQOA5XBKLKA2SIG77";

export function assetInfo(address: string): AssetInfo {
  const known = ASSETS.find((a) => a.address === address);
  const short = `${address.slice(0, 4)}…${address.slice(-4)}`;
  return known ?? { symbol: short, name: address, address, decimals: 7 };
}

/** The other half of the pair. */
export function otherAsset(address: string): AssetInfo {
  return address === USDC.address ? XLM : USDC;
}

export function venueName(address: string): string {
  return (
    [...VENUES, ...EXCHANGES].find((v) => v.address === address)?.name ??
    `${address.slice(0, 4)}…${address.slice(-4)}`
  );
}

export function explorerUrl(kind: "contract" | "tx" | "account", id: string): string {
  return `${NETWORK.explorer}/${kind}/${id}`;
}
