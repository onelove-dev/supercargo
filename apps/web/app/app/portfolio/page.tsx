import type { Metadata } from "next";
import { Unreachable } from "@/components/chrome";
import { Portfolio } from "@/components/portfolio";
import { loadStrategies } from "@/lib/data";

export const metadata: Metadata = { title: "Your money" };
export const revalidate = 20;

export default async function PortfolioPage() {
  const strategies = await loadStrategies();
  return strategies ? <Portfolio strategies={strategies} /> : <Unreachable />;
}
