import type { Risk } from "@supercargo/sdk";

const LOOK = {
  Lower: "bg-[#e6f5ec]",
  Medium: "bg-[#fff3cc]",
  Higher: "bg-[#fdeceb]",
};

export function RiskLabel({ risk }: { risk: Risk | null }) {
  if (!risk) return null;
  return (
    <span
      className={`inline-block rounded px-2 py-0.5 text-[13px] font-medium whitespace-nowrap text-ink ${LOOK[risk.level]}`}
    >
      {risk.level} risk
    </span>
  );
}

export function RiskReasons({ risk, more = [] }: { risk: Risk | null; more?: string[] }) {
  if (!risk) return <p className="text-soft">The risk cannot be worked out right now.</p>;
  return (
    <>
      <RiskLabel risk={risk} />
      <ul className="mt-4 grid max-w-[68ch] list-disc gap-2 pl-5">
        {[...risk.reasons, ...more].map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
        <li>Any lending pool can fail, and these contracts have not been audited.</li>
      </ul>
      <p className="mt-4 text-[15px] text-soft">
        The label compares strategies here with each other. None of them is free of risk.
      </p>
    </>
  );
}
