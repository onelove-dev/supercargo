"use client";

import type { Checkpoint } from "@supercargo/sdk";
import { useEffect, useRef, useState } from "react";
import { signed } from "@/lib/format";

const HEIGHT = 220;
const PAD = { top: 16, right: 12, bottom: 28, left: 64 };

const when = (time: number) =>
  new Date(time * 1000).toLocaleString("en-GB", {
    // The server and the browser must agree, so not the reader's own zone.
    timeZone: "UTC",
    timeZoneName: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Return since launch, from share prices the contract recorded itself. */
export function PriceChart({ history }: { history: Checkpoint[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const watcher = new ResizeObserver(() => setWidth(element.clientWidth));
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);

  if (history.length < 2) {
    return (
      <p className="rounded-lg bg-wash p-6 text-soft">
        The contract records the share price every half hour. The line starts at the second point.
      </p>
    );
  }

  const points = history.map((h) => ({ time: h.time, gain: h.sharePrice - 1 }));
  const first = points[0]?.time ?? 0;
  const last = points.at(-1)?.time ?? 1;
  const gains = points.map((p) => p.gain);
  const low = Math.min(0, ...gains);
  const high = Math.max(...gains, low + 1e-6);
  const x = (time: number) =>
    PAD.left + ((time - first) / Math.max(last - first, 1)) * (width - PAD.left - PAD.right);
  const y = (gain: number) =>
    PAD.top + (1 - (gain - low) / (high - low)) * (HEIGHT - PAD.top - PAD.bottom);
  const line = points
    .map((p, i) => `${i ? "L" : "M"}${x(p.time).toFixed(1)} ${y(p.gain).toFixed(1)}`)
    .join("");
  const shown = active === null ? null : points[active];
  const label = "fill-soft text-[12px] tabular-nums";

  const pick = (clientX: number) => {
    const left = box.current?.getBoundingClientRect().left ?? 0;
    const at = clientX - left;
    const distance = points.map((p) => Math.abs(x(p.time) - at));
    setActive(distance.indexOf(Math.min(...distance)));
  };

  return (
    <div ref={box} className="relative">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`Return since launch: ${signed(gains.at(-1) ?? 0)}`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => setActive(null)}
        className="block touch-pan-y"
      >
        {[low, (low + high) / 2, high].map((g) => (
          <g key={g}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(g)} y2={y(g)} stroke="#e7e8ee" />
            <text x={PAD.left - 8} y={y(g) + 4} textAnchor="end" className={label}>
              {signed(g)}
            </text>
          </g>
        ))}
        <path
          d={line}
          fill="none"
          stroke="#1c4fd8"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <text x={PAD.left} y={HEIGHT - 6} className={label}>
          {when(first)}
        </text>
        <text x={width - PAD.right} y={HEIGHT - 6} textAnchor="end" className={label}>
          {when(last)}
        </text>
        {shown && (
          <>
            <line
              x1={x(shown.time)}
              x2={x(shown.time)}
              y1={PAD.top}
              y2={HEIGHT - PAD.bottom}
              stroke="#0c1124"
              strokeOpacity=".3"
            />
            <circle
              cx={x(shown.time)}
              cy={y(shown.gain)}
              r="5"
              fill="#1c4fd8"
              stroke="#fff"
              strokeWidth="2"
            />
          </>
        )}
      </svg>
      {shown && (
        <div
          className="pointer-events-none absolute top-0 rounded-md bg-ink px-2.5 py-1.5 text-[13px] leading-tight text-white"
          style={
            x(shown.time) > width / 2
              ? { right: width - x(shown.time) + 10 }
              : { left: x(shown.time) + 10 }
          }
        >
          <b className="tabular-nums">{signed(shown.gain, 4)}</b>
          <div className="text-white/70">{when(shown.time)}</div>
        </div>
      )}
    </div>
  );
}
