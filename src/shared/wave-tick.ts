// SPDX-License-Identifier: MPL-2.0

// Preserve the numeric representation used in existing projects and APIs for
// safe ticks. Larger ticks use a decimal string so they survive JSON.
export type WaveTick = number | string;

export function waveTick(value: bigint): WaveTick {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : String(value);
}

export function parseWaveTick(value: unknown): bigint | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;
  if (typeof value === "string" && /^\d{1,20}$/.test(value)) {
    const tick = BigInt(value);
    if (tick <= 0xffffffffffffffffn) return tick;
  }
}

export function cursorRange(a: WaveTick, b: WaveTick) {
  return BigInt(a) <= BigInt(b) ? [a, b] as const : [b, a] as const;
}

export function parseDecimalRatio(value: string) {
  const match = /^\+?(\d*)(?:\.(\d*))?(?:e([+-]?\d{1,3}))?$/i.exec(value);
  if (!match || !(match[1] || match[2]) || value.length > 64) return;
  const fraction = match[2] ?? "";
  const power = Number(match[3] ?? 0) - fraction.length;
  const coefficient = BigInt(match[1] + fraction);
  return power < 0
    ? [coefficient, 10n ** BigInt(-power)] as const
    : [coefficient * 10n ** BigInt(power), 1n] as const;
}

type TickRatio = readonly [bigint, bigint];

export function displayToWaveTick(input: string, factor: number | TickRatio) {
  const time = parseDecimalRatio(input);
  const scale = typeof factor === "number" ? parseDecimalRatio(String(factor)) : factor;
  if (!time || !scale || scale[0] === 0n) return;
  const n = time[0] * scale[0];
  const d = time[1] * scale[1];
  const remainder = n % d;
  const distance = remainder <= d / 2n ? remainder : d - remainder;
  // Accept decimal input with the same small rounding tolerance as safe ticks.
  if (distance * 100000n > d) return;
  return parseWaveTick(String(n / d + (remainder * 2n >= d ? 1n : 0n)));
}

export function displayWaveTick(value: WaveTick | bigint, factor: number | TickRatio): string {
  if (typeof factor === "number" && typeof value === "number" && Math.abs(value / factor) <= Number.MAX_SAFE_INTEGER)
    return String(value / factor);
  const scale = typeof factor === "number" ? parseDecimalRatio(String(factor)) : factor;
  if (!scale || scale[0] === 0n) return String(value);
  const tick = BigInt(value);
  const n = (tick < 0n ? -tick : tick) * scale[1];
  const whole = String(n / scale[0]);
  let remainder = n % scale[0];
  let fraction = "";
  // Enough digits to round-trip the time even if the scale is recurring.
  while (remainder && fraction.length < 24) {
    remainder *= 10n;
    fraction += String(remainder / scale[0]);
    remainder %= scale[0];
  }
  return (tick < 0n ? "-" : "") + whole + (fraction ? "." + fraction : "");
}
