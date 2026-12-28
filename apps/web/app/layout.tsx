import "./globals.css";
import type { Metadata } from "next";
import { Archivo } from "next/font/google";
import type { ReactNode } from "react";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo" });

const title = "Supercargo: AI agents that earn on your XLM";
const description =
  "Join a strategy run by an AI agent. It moves your XLM between lending pools as rates change, inside limits nobody can alter. It can never withdraw your money, and you can leave at any time.";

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
