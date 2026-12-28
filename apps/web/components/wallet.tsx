"use client";

import { Keypair } from "@stellar/stellar-sdk";
import {
  fromUnits,
  fundTestAccount,
  getBalance,
  getTestUsdc,
  keypairSigner,
  NETWORK,
  type Signer,
  USDC,
  XLM,
} from "@supercargo/sdk";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { explainError } from "@/lib/errors";

type Kind = "wallet" | "test";

interface Wallet {
  signer: Signer | null;
  kind: Kind | null;
  xlm: number | null;
  usdc: number | null;
  busy: boolean;
  error: string | null;
  connect: () => Promise<void>;
  useTestAccount: () => Promise<void>;
  addTestXlm: () => Promise<void>;
  addTestUsdc: () => Promise<void>;
  disconnect: () => void;
  refresh: () => Promise<void>;
}

const Context = createContext<Wallet | null>(null);

const KIND = "supercargo:account";
/** A throwaway testnet key, so people can try the product without a wallet. */
const TEST_KEY = "supercargo:test-key";

export function useWallet(): Wallet {
  const wallet = useContext(Context);
  if (!wallet) throw new Error("useWallet needs a WalletProvider");
  return wallet;
}

/** The wallet kit is large, so load it only when somebody uses a wallet. */
async function loadKit() {
  const [{ StellarWalletsKit }, { defaultModules }, { Networks }] = await Promise.all([
    import("@creit.tech/stellar-wallets-kit/sdk"),
    import("@creit.tech/stellar-wallets-kit/modules/utils"),
    import("@creit.tech/stellar-wallets-kit/types"),
  ]);
  StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET });
  return StellarWalletsKit;
}

async function walletSigner(address: string): Promise<Signer> {
  const kit = await loadKit();
  return {
    publicKey: address,
    signTransaction: (xdr) =>
      kit.signTransaction(xdr, { networkPassphrase: NETWORK.passphrase, address }),
  };
}

function testSigner(): Signer {
  const saved = localStorage.getItem(TEST_KEY);
  const keypair = saved ? Keypair.fromSecret(saved) : Keypair.random();
  if (!saved) localStorage.setItem(TEST_KEY, keypair.secret());
  return keypairSigner(keypair);
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [signer, setSigner] = useState<Signer | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [xlm, setXlm] = useState<number | null>(null);
  const [usdc, setUsdc] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupNotice, setSetupNotice] = useState<string | null>(null);

  const who = signer?.publicKey;

  const refresh = useCallback(async () => {
    if (!who) return;
    const [x, u] = await Promise.all([getBalance(XLM.address, who), getBalance(USDC.address, who)]);
    setXlm(fromUnits(x));
    setUsdc(fromUnits(u));
  }, [who]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Come back to the account used last time.
  useEffect(() => {
    const [saved, address] = (localStorage.getItem(KIND) ?? "").split(":");
    if (saved === "test") {
      setSigner(testSigner());
      setKind("test");
    } else if (saved === "wallet" && address) {
      walletSigner(address).then((s) => {
        setSigner(s);
        setKind("wallet");
      });
    }
  }, []);

  const attempt = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setSetupNotice(null);
    try {
      await work();
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const connect = useCallback(
    () =>
      attempt(async () => {
        const kit = await loadKit();
        const { address } = await kit.authModal();
        setSigner(await walletSigner(address));
        setKind("wallet");
        localStorage.setItem(KIND, `wallet:${address}`);
      }),
    [attempt],
  );

  const useTestAccount = useCallback(
    () =>
      attempt(async () => {
        const s = testSigner();
        if ((await getBalance(XLM.address, s.publicKey)) === 0n) {
          await fundTestAccount(s.publicKey);
        }
        if ((await getBalance(USDC.address, s.publicKey)) === 0n) {
          await getTestUsdc(s).catch((e) => setSetupNotice(explainError(e)));
        }
        setSigner(s);
        setKind("test");
        localStorage.setItem(KIND, "test");
      }),
    [attempt],
  );

  const addTestXlm = useCallback(
    () =>
      attempt(async () => {
        if (who) await fundTestAccount(who);
        await refresh();
      }),
    [attempt, who, refresh],
  );

  const addTestUsdc = useCallback(
    () =>
      attempt(async () => {
        if (signer) await getTestUsdc(signer);
        await refresh();
      }),
    [attempt, signer, refresh],
  );

  const disconnect = useCallback(() => {
    localStorage.removeItem(KIND);
    setSigner(null);
    setKind(null);
    setXlm(null);
    setUsdc(null);
    setSetupNotice(null);
  }, []);

  const value = useMemo(
    () => ({
      signer,
      kind,
      xlm,
      usdc,
      busy,
      error,
      connect,
      useTestAccount,
      addTestXlm,
      addTestUsdc,
      disconnect,
      refresh,
    }),
    [
      signer,
      kind,
      xlm,
      usdc,
      busy,
      error,
      connect,
      useTestAccount,
      addTestXlm,
      addTestUsdc,
      disconnect,
      refresh,
    ],
  );
  return (
    <Context value={value}>
      {setupNotice && (
        <div role="status" className="bg-wash py-3 text-[15px] text-ink">
          <p className="shell">{setupNotice}</p>
        </div>
      )}
      {children}
    </Context>
  );
}
