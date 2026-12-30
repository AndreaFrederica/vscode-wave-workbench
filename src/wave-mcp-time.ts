// SPDX-License-Identifier: MPL-2.0

import { femtosecondsPerTick } from "./wave-time";

const units = ["s", "ms", "us", "ns", "ps", "fs"];
const factors = units.map((unit) => femtosecondsPerTick("1" + unit));
const secondsPerUnit = factors.map((factor) => Number(factor) / 1e15);

// Tencent's wire format accepts bare seconds. Workbench's wave_* tools use
// bare ticks. Resolve at the boundary, before passing a query to the reader.
export function mcpTick(text: string, scale: string): bigint {
  const match =
    text.length <= 96 && /^(\d*\.?\d+)\s*([munpf]?s)?$/i.exec(text.trim());
  if (!match) throw Error(`Invalid time: ${text}`);
  const [whole, fraction = ""] = match[1].split(".");
  const fs = factors[units.indexOf((match[2] ?? "s").toLowerCase())];
  const numerator = BigInt(whole + fraction) * fs;
  const denominator =
    10n ** BigInt(fraction.length) * femtosecondsPerTick(scale);
  const base = numerator / denominator;
  const twice = 2n * (numerator % denominator);
  const tick =
    twice > denominator || (twice === denominator && base % 2n !== 0n)
      ? base + 1n
      : base;
  if (tick > 0xffff_ffff_ffff_ffffn)
    throw Error("Requested time exceeds the FST time range.");
  return tick;
}

export function formatTime(tick: string | bigint | number, scale: string) {
  // Match wave-mcp's seconds-then-units conversion for display only. Tick
  // coordinates and query fingerprints always retain the original integer.
  const period = Number(femtosecondsPerTick(scale)) / 1e15;
  const seconds = Number(tick) * period;
  const index = secondsPerUnit.findIndex(
    (unit) => (Math.abs(seconds) || period) >= unit,
  );
  const scaled = seconds / secondsPerUnit[index];
  const integer = Math.round(scaled);
  if (Math.abs(scaled - integer) < 1e-9)
    return `${BigInt(integer)}${units[index]}`;
  const value = Math.abs(scaled);
  const places = value < 10 ? 3 : value < 100 ? 2 : value < 1000 ? 1 : 0;
  // Python's .4g rounds exact halves to even. Check the binary fraction
  // before decimal scaling, which can introduce a spurious halfway tie.
  const half = (value * 2 ** places) % 1 === 0.5;
  const lower = Math.floor(value * 10 ** places);
  const adjusted = half && lower % 2 === 0 ? lower / 10 ** places : value;
  const [digits, exponent] = adjusted.toPrecision(4).split("e");
  const label = exponent
    ? `${Number(digits)}e+${String(Number(exponent)).padStart(2, "0")}`
    : Number(digits);
  return `${scaled < 0 ? "-" : ""}${label}${units[index]}`;
}

export function scaleExponent(scale: string) {
  const fs = femtosecondsPerTick(scale).toString();
  if (!/^10*$/.test(fs)) throw Error("Expected a power-of-ten FST time unit.");
  return fs.length - 16;
}

// Keep exact ticks even on clients that parse JSON numbers as doubles.
export function wireTick(tick: string | bigint | number) {
  const value = BigInt(tick);
  return value > BigInt(Number.MAX_SAFE_INTEGER)
    ? String(value)
    : Number(value);
}
