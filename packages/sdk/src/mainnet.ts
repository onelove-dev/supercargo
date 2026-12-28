import type { AssetInfo } from "./config.ts";
import { type Market, observe, type Source } from "./market.ts";

/**
 * Real pools with real money, for reading only. Supercargo is not deployed on
 * mainnet. This shows what its rules would do there today.
 */
export const MAINNET: Source = {
  rpcUrl: "https://mainnet.sorobanrpc.com",
  passphrase: "Public Global Stellar Network ; September 2015",
  base: mainnetAsset("USDC", "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"),
  quote: mainnetAsset("XLM", "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA"),
  venues: [
    {
      name: "Blend Fixed v2.1",
      address: "CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO",
    },
    {
      name: "Blend Fixed v2",
      address: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
    },
    {
      name: "YieldBlox v2",
      address: "CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS",
    },
  ],
  oracle: "CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS",
  exchanges: [],
};

function mainnetAsset(symbol: string, address: string): AssetInfo {
  return { symbol, name: symbol, address, decimals: 7 };
}

export function observeMainnet(): Promise<Market> {
  return observe(MAINNET);
}
