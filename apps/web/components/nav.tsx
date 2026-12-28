"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/app", label: "Strategies" },
  { href: "/app/portfolio", label: "Your money" },
  { href: "/app/new", label: "Publish" },
];

export function AppNav() {
  const path = usePathname();
  return (
    <nav aria-label="App" className="-mx-3 flex w-full gap-1 sm:mx-0 sm:w-auto">
      {LINKS.map(({ href, label }) => {
        const here = path === href || (href === "/app" && path.startsWith("/app/strategy"));
        return (
          <Link
            key={href}
            href={href}
            aria-current={here ? "page" : undefined}
            className="flex min-h-11 items-center rounded-lg px-3 font-medium text-soft hover:text-ink aria-[current]:text-ink aria-[current]:underline aria-[current]:decoration-2 aria-[current]:underline-offset-8"
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
