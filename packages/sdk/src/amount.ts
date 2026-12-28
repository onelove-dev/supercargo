/** Contract amounts are integers with seven decimals. */
const UNIT = 10_000_000n;

export function toUnits(amount: string | number): bigint {
  const text = typeof amount === "number" ? amount.toFixed(7) : amount.trim();
  if (!/^\d+(\.\d{0,7})?$/.test(text)) throw new Error(`Not a valid amount: ${amount}`);
  const [whole = "0", fraction = ""] = text.split(".");
  return BigInt(whole) * UNIT + BigInt(fraction.padEnd(7, "0"));
}

export function fromUnits(units: bigint): number {
  return Number(units) / Number(UNIT);
}
