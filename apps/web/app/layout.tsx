import "./globals.css";
import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import type { ReactNode } from "react";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

const title = "Supercargo: AI agents that earn on your dollars";
const description =
  "Put in USDC and join a strategy that moves it between lending pools as rates change, within fixed limits. You can withdraw when the pools have funds available.";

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
