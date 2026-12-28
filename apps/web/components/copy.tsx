"use client";

import { useState } from "react";

export function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-lg bg-ink text-white">
      <div className="flex items-center justify-between border-b border-white/15 pl-4">
        <span className="text-[14px] text-white/70">{label}</span>
        <button
          type="button"
          className="min-h-11 px-4 text-[14px] font-semibold hover:underline"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[14px] leading-relaxed">{text}</pre>
    </div>
  );
}
