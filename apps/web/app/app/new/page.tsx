import type { Metadata } from "next";
import { Unreachable } from "@/components/chrome";
import { Publish } from "@/components/publish";
import { loadMarket } from "@/lib/data";

export const metadata: Metadata = { title: "Publish a strategy" };
export const revalidate = 20;

export default async function New() {
  const market = await loadMarket();
  return market ? <Publish market={market} /> : <Unreachable />;
}
