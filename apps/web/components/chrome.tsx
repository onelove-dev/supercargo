import { explorerUrl, REGISTRY } from "@supercargo/sdk";
import Link from "next/link";
import { Logo } from "./flag";

export function Footer() {
  const link = "underline-offset-4 hover:underline";
  return (
    <footer className="mt-auto bg-sea text-white">
      <div className="shell flex flex-wrap items-start justify-between gap-8 py-12">
        <div className="max-w-[44ch]">
          <Logo light />
          <p className="mt-3 text-[15px] text-white/75">
            Supercargo runs on the Stellar test network. The money is test money, and the contracts
            have not been audited.
          </p>
        </div>
        <nav aria-label="Footer" className="grid gap-2 text-[15px]">
          <Link className={link} href="/app">
            Strategies
          </Link>
          <Link className={link} href="/app/new">
            Publish a strategy
          </Link>
          <Link className={link} href="/agents">
            Connect your AI
          </Link>
          <a
            className={link}
            href={explorerUrl("contract", REGISTRY)}
            target="_blank"
            rel="noreferrer"
          >
            Contract on Stellar
          </a>
        </nav>
      </div>
    </footer>
  );
}

/** Shown when the Stellar network cannot be read. */
export function Unreachable() {
  return (
    <div className="panel p-8">
      <h2 className="text-[22px]">We cannot read the Stellar network right now</h2>
      <p className="mt-2 text-soft">
        Your money is not affected. It sits in the contracts, not on this site. Reload in a minute.
      </p>
    </div>
  );
}

export function TestnetNote({ className = "" }: { className?: string }) {
  return (
    <p className={`text-[14px] text-soft ${className}`}>
      These are live rates from Stellar’s test network, where pools pay far more than real ones do.
      Expect much lower numbers with real money.
    </p>
  );
}
