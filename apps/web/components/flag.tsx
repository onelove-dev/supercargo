import type { ReactNode } from "react";

const RED = "#e5261f";
const YELLOW = "#ffcf1a";
const BLUE = "#1c4fd8";
const BLACK = "#111318";
const WHITE = "#ffffff";

const rect = (x: number, y: number, width: number, height: number, fill: string) => (
  <rect key={`${x},${y},${fill}`} x={x} y={y} width={width} height={height} fill={fill} />
);
const all = (fill: string) => rect(0, 0, 60, 60, fill);
const columns = (...fills: string[]) =>
  fills.map((f, i) => rect((60 / fills.length) * i, 0, 60 / fills.length + 0.2, 60, f));
const rows = (...fills: string[]) =>
  fills.map((f, i) => rect(0, (60 / fills.length) * i, 60, 60 / fills.length + 0.2, f));
const quarters = (a: string, b: string) => [all(a), rect(30, 0, 30, 30, b), rect(0, 30, 30, 30, b)];

/** The international code of signals: one flag for each letter, on a 60 by 60 grid. */
const FLAGS: Record<string, ReactNode> = {
  A: columns(WHITE, BLUE),
  B: all(RED),
  C: rows(BLUE, WHITE, RED, WHITE, BLUE),
  D: [all(YELLOW), rect(0, 15, 60, 30, BLUE)],
  E: rows(BLUE, RED),
  F: [all(WHITE), <path key="d" d="M30 0 60 30 30 60 0 30Z" fill={RED} />],
  G: columns(YELLOW, BLUE, YELLOW, BLUE, YELLOW, BLUE),
  H: columns(WHITE, RED),
  I: [all(YELLOW), <circle key="c" cx="30" cy="30" r="15" fill={BLACK} />],
  J: rows(BLUE, WHITE, BLUE),
  K: columns(YELLOW, BLUE),
  L: quarters(YELLOW, BLACK),
  M: [all(BLUE), <path key="x" d="M0 0 60 60M60 0 0 60" stroke={WHITE} strokeWidth="12" />],
  N: [
    all(WHITE),
    ...Array.from({ length: 16 }, (_, i) => [i % 4, Math.floor(i / 4)] as const)
      .filter(([x, y]) => (x + y) % 2 === 0)
      .map(([x, y]) => rect(x * 15, y * 15, 15, 15, BLUE)),
  ],
  O: [all(RED), <path key="t" d="M0 0V60H60Z" fill={YELLOW} />],
  P: [all(BLUE), rect(20, 20, 20, 20, WHITE)],
  Q: all(YELLOW),
  R: [all(RED), rect(24, 0, 12, 60, YELLOW), rect(0, 24, 60, 12, YELLOW)],
  S: [all(WHITE), rect(20, 20, 20, 20, BLUE)],
  T: columns(RED, WHITE, BLUE),
  U: quarters(RED, WHITE),
  V: [all(WHITE), <path key="x" d="M0 0 60 60M60 0 0 60" stroke={RED} strokeWidth="12" />],
  W: [all(BLUE), rect(12, 12, 36, 36, WHITE), rect(22, 22, 16, 16, RED)],
  X: [all(WHITE), rect(24, 0, 12, 60, BLUE), rect(0, 24, 60, 12, BLUE)],
  Y: [
    all(YELLOW),
    <path
      key="s"
      d="M-6 18 18-6M-6 42 42-6M-6 66 66-6M18 66 66 18M42 66 66 42"
      stroke={RED}
      strokeWidth="8"
    />,
  ],
  Z: [
    all(BLACK),
    <path key="t" d="M0 0H60L30 30Z" fill={YELLOW} />,
    <path key="r" d="M60 0V60L30 30Z" fill={BLUE} />,
    <path key="b" d="M0 60H60L30 30Z" fill={RED} />,
  ],
};

export function flagArt(letter: string): ReactNode {
  return FLAGS[letter.toUpperCase()] ?? FLAGS.Q;
}

/** A strategy's initials in signal flags. */
export function NameFlags({ name, size = 28 }: { name: string; size?: number }) {
  const letters = name.match(/\b[a-z]/gi)?.slice(0, 2) ?? ["S"];
  return (
    <span aria-hidden className="inline-flex shrink-0 gap-[3px]">
      {letters.map((letter, i) => (
        <svg
          // biome-ignore lint/suspicious/noArrayIndexKey: two fixed positions
          key={i}
          aria-hidden="true"
          viewBox="0 0 60 60"
          width={size}
          height={size}
          className="overflow-hidden rounded-[3px] outline outline-1 -outline-offset-1 outline-black/15"
        >
          {flagArt(letter)}
        </svg>
      ))}
    </span>
  );
}

const WORD = "SUPERCARGO";

/** A line of flags across the hero. It spells the product's name. */
export function FlagLine() {
  const width = 1440;
  const step = width / WORD.length;
  // The rope sags like a real one: lowest in the middle.
  const sag = (x: number) => 26 + 120 * (1 - ((x - width / 2) / (width / 2)) ** 2);
  const rope = Array.from({ length: 41 }, (_, i) => {
    const x = (width / 40) * i;
    return `${i ? "L" : "M"}${x} ${sag(x)}`;
  }).join("");
  return (
    <svg
      viewBox="0 0 1440 330"
      role="img"
      aria-label="A line of signal flags that spells Supercargo"
      className="block h-[210px] w-full sm:h-auto"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="cloth">
          <stop offset="0" stopColor="#000" stopOpacity=".22" />
          <stop offset=".25" stopColor="#fff" stopOpacity=".16" />
          <stop offset=".55" stopColor="#000" stopOpacity=".12" />
          <stop offset=".8" stopColor="#fff" stopOpacity=".14" />
          <stop offset="1" stopColor="#000" stopOpacity=".18" />
        </linearGradient>
        <clipPath id="wave">
          <path d="M0 0Q15 4 30 0T60 0V60Q45 56 30 60T0 60Z" />
        </clipPath>
      </defs>
      <path d={rope} fill="none" stroke="#fff" strokeOpacity=".75" strokeWidth="2.5" />
      {[...WORD].map((letter, i) => {
        const x = step * i + step / 2;
        const slope = (sag(x + 10) - sag(x - 10)) / 20;
        const angle = (Math.atan(slope) * 180) / Math.PI;
        return (
          <g
            // biome-ignore lint/suspicious/noArrayIndexKey: the word never changes
            key={i}
            transform={`translate(${x} ${sag(x)}) rotate(${angle}) scale(1.95) translate(-30 2)`}
          >
            <g clipPath="url(#wave)">
              {flagArt(letter)}
              <rect width="60" height="60" fill="url(#cloth)" />
            </g>
          </g>
        );
      })}
    </svg>
  );
}

/** The mark: flag S, which stands for Supercargo. */
export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 text-[19px] font-bold tracking-[-0.02em]">
      <svg viewBox="0 0 60 60" width="24" height="24" aria-hidden="true">
        <rect width="60" height="60" rx="8" fill={light ? WHITE : BLUE} />
        <rect x="19" y="19" width="22" height="22" fill={light ? BLUE : WHITE} />
      </svg>
      Supercargo
    </span>
  );
}
