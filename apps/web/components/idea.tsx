"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { keepIdea } from "@/lib/builder";

/** The first message to the builder, typed on the home page. */
export function Idea() {
  const router = useRouter();
  const [text, setText] = useState("");
  return (
    <form
      className="max-w-[680px] rounded-xl bg-white p-2.5 text-ink sm:flex sm:items-end sm:gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) keepIdea(text.trim());
        router.push("/app/new");
      }}
    >
      <label htmlFor="idea" className="sr-only">
        Describe your strategy
      </label>
      <textarea
        id="idea"
        rows={2}
        maxLength={600}
        className="w-full resize-none rounded-lg px-3 py-2 text-[17px] placeholder:text-soft"
        placeholder="Lend most of my USDC, earn trading fees with the rest, and never borrow"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <button type="submit" className="button-sun w-full shrink-0 sm:w-auto">
        Build my strategy
      </button>
    </form>
  );
}
