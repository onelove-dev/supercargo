import Link from "next/link";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account";
import { Footer } from "@/components/chrome";
import { Logo } from "@/components/flag";
import { AppNav } from "@/components/nav";
import { WalletProvider } from "@/components/wallet";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <WalletProvider>
      <div className="flex min-h-dvh flex-col">
        <header className="sticky top-0 z-10 border-b border-line bg-white">
          <div className="shell flex min-h-[68px] flex-wrap items-center gap-x-8 pt-3 sm:pt-0">
            <Link href="/" aria-label="Supercargo home">
              <Logo />
            </Link>
            <div className="ml-auto sm:order-3">
              <AccountMenu />
            </div>
            <AppNav />
          </div>
        </header>
        <main className="shell py-10 sm:py-14">{children}</main>
        <Footer />
      </div>
    </WalletProvider>
  );
}
