"use client";

import type { Recipe } from "@supercargo/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { askBuilder, type Message, takeIdea } from "@/lib/builder";

const IDEAS = [
  "Something calm that never borrows",
  "Earn trading fees, but keep most of it lent out",
  "Trade price gaps between exchanges",
  "The most you can get, I can take risk",
];

const MAX_LETTERS = 600;

/** Say what you want, and the draft beside it changes. */
export function Chat({ recipe, onRecipe }: { recipe: Recipe; onRecipe: (recipe: Recipe) => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  const say = useCallback(
    async (content: string, before: Message[]) => {
      const next: Message[] = [...before, { role: "user", content }];
      setMessages(next);
      setText("");
      setError(null);
      setBusy(true);
      try {
        const draft = await askBuilder(next, recipe);
        setMessages([...next, { role: "assistant", content: draft.reply }]);
        if (draft.recipe) onRecipe(draft.recipe);
      } catch (e) {
        setMessages(before);
        setText(content);
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [recipe, onRecipe],
  );

  // A wish typed on the home page is the first message.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const idea = takeIdea();
    if (idea) void say(idea.slice(0, MAX_LETTERS), []);
  }, [say]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the talk grows
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, busy]);

  const send = () => {
    const content = text.trim();
    if (content && !busy) void say(content, messages);
  };

  return (
    <section className="overflow-hidden rounded-xl bg-sea text-white" aria-label="Chat with the AI">
      {(messages.length > 0 || busy) && (
        <ol
          ref={list}
          className="grid max-h-[420px] gap-4 overflow-y-auto p-5 sm:p-6"
          aria-live="polite"
        >
          {messages.map((m, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: messages are only ever added
              key={i}
              className={
                m.role === "user"
                  ? "ml-auto max-w-[85%] rounded-lg bg-white/12 px-4 py-2.5"
                  : "max-w-[62ch] whitespace-pre-line"
              }
            >
              {m.content}
            </li>
          ))}
          {busy && <li className="text-white/70">Reading the pools and drafting…</li>}
        </ol>
      )}
      <form
        className={`p-5 sm:p-6 ${messages.length > 0 || busy ? "border-t border-white/15" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor="wish" className="font-semibold">
          {messages.length > 0 ? "Change anything" : "What should it do?"}
        </label>
        <div className="mt-2.5 flex items-end gap-2.5">
          <textarea
            id="wish"
            rows={2}
            maxLength={MAX_LETTERS}
            className="field resize-none py-3"
            placeholder={
              messages.length > 0
                ? "Less risk, please"
                : "Lend most of my USDC, and earn trading fees with the rest"
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button type="submit" className="button-sun shrink-0" disabled={busy || !text.trim()}>
            Draft it
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-[#fdeceb] p-3 text-[15px] text-ink">
            {error}
          </p>
        )}
        {messages.length === 0 && !busy && (
          <ul className="mt-4 flex flex-wrap gap-2">
            {IDEAS.map((idea) => (
              <li key={idea}>
                <button
                  type="button"
                  className="min-h-11 rounded-lg border border-white/30 px-3.5 text-left text-[15px] hover:border-white"
                  onClick={() => void say(idea, [])}
                >
                  {idea}
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
    </section>
  );
}
