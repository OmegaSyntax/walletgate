const DECIMAL = /^\s*(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/;

export function parse(text: unknown): [bigint, number] {
  const match = DECIMAL.exec(String(text));
  if (!match || !(match[1] || match[2])) throw new Error(`not a positive decimal number: ${JSON.stringify(text)}`);
  const whole = match[1] ?? "";
  const frac = match[2] ?? "";
  const exp = parseInt(match[3] ?? "0", 10);
  const value = BigInt((whole + frac).replace(/^0+(?=\d)/, "") || "0");
  const scale = frac.length - exp;
  if (scale < 0) return [value * 10n ** BigInt(-scale), 0];
  return [value, scale];
}

export const pow10 = (n: number) => 10n ** BigInt(n);

export function ceilDiv(a: bigint, b: bigint): bigint {
  return a % b === 0n ? a / b : a / b + 1n;
}

export function scaledAmount(usd: string, rate: string | null, places: number): bigint {
  const [u, us] = parse(usd);
  if (rate === null) return ceilDiv(u * pow10(places), pow10(us));
  const [r, rs] = parse(rate);
  if (r === 0n) throw new Error("rate is zero");
  return ceilDiv(u * pow10(rs + places), r * pow10(us));
}

export function fixed(scaled: bigint, places: number): string {
  const text = scaled.toString().padStart(places + 1, "0");
  return places ? `${text.slice(0, -places)}.${text.slice(-places)}` : text;
}

export function orderAmount(usd: string, rate: string | null, places: number, decimals: number): [string, string] {
  const scaled = scaledAmount(usd, rate, places);
  return [fixed(scaled, places), (scaled * pow10(decimals - places)).toString()];
}

export function toleranceBp(percent: unknown): number {
  const [value, scale] = parse(percent);
  const bp = (value * 100n) / pow10(scale);
  return Number(bp > 5000n ? 5000n : bp);
}

export function enough(units: string | bigint, bp: number): bigint {
  const u = BigInt(units);
  return u - (u * BigInt(bp)) / 10000n;
}

export function remaining(units: string, received: string | bigint, decimals: number, places: number): string {
  let left = BigInt(units) - BigInt(received);
  if (left < 0n) left = 0n;
  return fixed(ceilDiv(left, pow10(decimals - places)), places);
}

export function display(units: string | bigint, decimals: number): string {
  const text = decimals ? fixed(BigInt(units), decimals) : BigInt(units).toString();
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

export function normalize(text: unknown): string {
  const [value, scale] = parse(text);
  return display(value, scale);
}
