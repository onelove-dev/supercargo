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
    VENUES.find((v) => v.address === address)?.name ?? `${address.slice(0, 4)}…${address.slice(-4)}`
  );
}

export function explorerUrl(kind: "contract" | "tx" | "account", id: string): string {
  return `${NETWORK.explorer}/${kind}/${id}`;
}
