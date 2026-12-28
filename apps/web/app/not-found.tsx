import Link from "next/link";
import { Logo } from "@/components/flag";

export default function NotFound() {
  return (
    <main className="shell grid min-h-dvh content-center justify-items-start gap-5">
      <Logo />
      <h1 className="text-[42px]">There is nothing at this address</h1>
      <p className="max-w-[50ch] text-soft">
        If someone sent you a strategy link, check it. A contract that is not on our list was not
        published through Supercargo.
      </p>
      <Link href="/app" className="button">
        See the strategies
      </Link>
    </main>
  );
}
