"use client";

import { type AssetInfo, explorerUrl, USDC, XLM } from "@supercargo/sdk";
import { amount, shorten } from "@/lib/format";
import { useWallet } from "./wallet";

/** Ways to get an account, shown wherever one is needed. */
export function ConnectChoices() {
  const { connect, useTestAccount: startTest, busy, error } = useWallet();
  return (
    <div className="grid gap-2.5">
      <button type="button" className="button" onClick={startTest} disabled={busy}>
        {busy ? "One moment…" : "Try it with a test account"}
      </button>
      <button type="button" className="button-quiet" onClick={connect} disabled={busy}>
        Connect a Stellar wallet
      </button>
      <p className="text-[14px] text-soft">
        The test account lives in this browser. It comes with free test XLM you can swap for test
        USDC.
      </p>
      {error && (
        <p role="alert" className="text-[14px] text-alarm">
          {error}
        </p>
      )}
    </div>
  );
}

/** Free test money. USDC comes from swapping some of the free test XLM. */
export function TestMoney({ asset }: { asset: AssetInfo }) {
  const { addTestXlm, addTestUsdc, xlm, busy } = useWallet();
  const swap = asset === USDC && xlm !== 0;
  return (
    <button
      type="button"
      className="button-quiet"
      onClick={swap ? addTestUsdc : addTestXlm}
      disabled={busy}
    >
      {busy ? "One moment…" : swap ? "Swap test XLM for USDC" : "Get free test XLM"}
    </button>
  );
}

export function AccountMenu() {
  const wallet = useWallet();
  const { signer, kind, xlm, usdc } = wallet;
  return (
    <details className="group relative">
      <summary className="button-quiet list-none px-4 [&::-webkit-details-marker]:hidden">
        {signer ? (
          <>
            <span className="tabular-nums">{usdc === null ? "…" : amount(usdc, 0)} USDC</span>
            <span className="hidden font-normal text-soft sm:inline">
              {shorten(signer.publicKey)}
            </span>
          </>
        ) : (
          "Connect"
        )}
      </summary>
      <div className="panel absolute right-0 z-20 mt-2 w-[300px] p-4 shadow-xl shadow-ink/10">
        {signer ? (
          <div className="grid gap-3 text-[15px]">
            <div>
              <div className="font-semibold">
                {kind === "test" ? "Test account in this browser" : "Your wallet"}
              </div>
              <a
                className="text-signal underline underline-offset-2"
                href={explorerUrl("account", signer.publicKey)}
                target="_blank"
                rel="noreferrer"
              >
                {shorten(signer.publicKey)}
              </a>
            </div>
            <dl className="grid grid-cols-2 gap-y-1 tabular-nums">
              <dt className="text-soft">USDC</dt>
              <dd className="text-right">{usdc === null ? "…" : amount(usdc)}</dd>
              <dt className="text-soft">XLM</dt>
              <dd className="text-right">{xlm === null ? "…" : amount(xlm)}</dd>
            </dl>
            <TestMoney asset={xlm === 0 ? XLM : USDC} />
            {wallet.error && (
              <p role="alert" className="text-[14px] text-alarm">
                {wallet.error}
              </p>
            )}
            <button type="button" className="button-quiet" onClick={wallet.disconnect}>
              Disconnect
            </button>
          </div>
        ) : (
          <ConnectChoices />
        )}
      </div>
    </details>
  );
}
