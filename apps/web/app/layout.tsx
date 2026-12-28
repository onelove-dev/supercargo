import "./globals.css";
import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import type { ReactNode } from "react";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

const title = "Supercargo: build a winning strategy without code";
const description =
  "Tell the AI what you want your money to do. It drafts the strategy and runs it on Stellar. Make it public and earn a share when the people who join you profit.";

export const metadata: Metadata = {
  title: { default: title, template: "%s · Supercargo" },
  description,
  openGraph: { title, description, type: "website" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>{children}</body>
    </html>
  );
}
