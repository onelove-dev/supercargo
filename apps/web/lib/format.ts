export function percent(n: number | null, digits = 1): string {
  return n === null ? "–" : `${(n * 100).toFixed(digits)}%`;
}

export function signed(n: number, digits = 3): string {
  // Do not show "-0.000%" for a rounding error.
  const value = Number((n * 100).toFixed(digits));
  return `${value > 0 ? "+" : ""}${(value || 0).toFixed(digits)}%`;
}

export function amount(n: number, digits = 2): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function shorten(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export function ago(seconds: number, now = Date.now() / 1000): string {
  const age = Math.max(0, now - seconds);
  if (age < 90) return "just now";
  if (age < 5400) return `${Math.round(age / 60)} min ago`;
  if (age < 129_600) return `${Math.round(age / 3600)} h ago`;
  return `${Math.round(age / 86_400)} days ago`;
}
