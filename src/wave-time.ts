// SPDX-License-Identifier: MPL-2.0

// Keep every significant digit, including delays outside Number's integer range.
export function formatFemtoseconds(value: string) {
  if (!/^\d{1,20}$/.test(value)) return `${value} fs`;
  const digits = value.replace(/^0+(?=\d)/, "");
  const units = ["fs", "ps", "ns", "us", "ms", "s"];
  const unit = Math.min(Math.floor((digits.length - 1) / 3), units.length - 1);
  const split = digits.length - unit * 3;
  const fraction = digits.slice(split).replace(/0+$/, "");
  return `${digits.slice(0, split)}${fraction ? "." + fraction : ""} ${units[unit]}`;
}

export type DriveDelay = { delayFs: string; delayKind: "rise" | "fall" | "turnOff" };
export type DelayedDrive = DriveDelay & {
  evaluatedTick: string;
  callbacks?: { sourceOrdinal: number; targetOrdinal: number };
};

export function fixedDriveDelay(delays: readonly [string, string, string], value: string): DriveDelay | undefined {
  if (value === "1") return { delayKind: "rise", delayFs: delays[0] };
  if (value === "0") return { delayKind: "fall", delayFs: delays[1] };
  if (value === "z") return { delayKind: "turnOff", delayFs: delays[2] };
}

export function inputDelayLabel({ delayKind, delayFs }:
  DriveDelay | { delayKind: "turnOn" | "turnOff"; delayFs: string } | { delayKind?: undefined; delayFs?: undefined }
) {
  if (delayFs === undefined) return;
  if (delayFs === "0") return "same tick";
  const edge = { rise: "rise", fall: "fall", turnOn: "turn-on", turnOff: "turn-off" }[delayKind];
  return `${edge} delay ${formatFemtoseconds(delayFs)}`;
}

export function delayedDriveLabel(delay: DelayedDrive) {
  const { callbacks } = delay;
  const order = callbacks ? ` · callback #${callbacks.sourceOrdinal} → #${callbacks.targetOrdinal}` : "";
  return `${inputDelayLabel(delay)} · input @${delay.evaluatedTick}${order}`;
}

export function femtosecondsPerTick(scale: string) {
  const units = { s: 15, m: 12, u: 9, n: 6, p: 3, f: 0 };
  const match =
    /^\s*(\d{1,24})(?:\.(\d{1,24}))?(?:e([+-]?\d{1,2}))?\s*(s|[munpf]s?)\s*$/i.exec(
      scale,
    );
  if (!match) throw Error("Unsupported comparison timescale: " + scale);
  const [, whole, fraction = "", exponent = "0", unit] = match;
  const shift =
    units[unit[0].toLowerCase() as keyof typeof units] +
    Number(exponent) -
    fraction.length;
  const integer = BigInt(whole + fraction);
  const divisor = shift < 0 ? 10n ** BigInt(-shift) : 1n;
  if (!integer || integer % divisor)
    throw Error(
      "Comparison requires an integral femtosecond timescale: " + scale,
    );
  return shift < 0 ? integer / divisor : integer * 10n ** BigInt(shift);
}

// A coarse dump cannot distinguish two events that fall inside one tick.
export function offsetTicks(offsetFs: string | undefined, scale: string | undefined) {
  if (!offsetFs || !scale || !/^\d{1,20}$/.test(offsetFs)) return;
  let tickFs: bigint;
  try {
    tickFs = femtosecondsPerTick(scale);
  } catch {
    return;
  }
  const offset = BigInt(offsetFs);
  if (offset % tickFs !== 0n) return;
  return offset / tickFs;
}

export function initialScheduleAt(offsetFs: string | undefined, scale: string | undefined, tick: string) {
  const scheduled = offsetTicks(offsetFs, scale);
  if (scheduled === undefined) return;
  return { tick: String(scheduled), match: scheduled === BigInt(tick) };
}

export function timeFs(value: string, defaultUnit?: bigint) {
  const match = /^([+-]?)(\d+(?:\.\d+)?(?:e[+-]?\d+)?)(\s*(?:fs|ps|ns|us|ms|s))?$/i.exec(value);
  if (!match) throw Error("Expected an nCompare time value: " + value);
  const [, sign, number, unit] = match;
  if (/^0+(?:\.0+)?(?:e[+-]?\d+)?$/i.test(number)) return "0";
  if (!unit && defaultUnit === undefined)
    throw Error("Use explicit time units or cmpSetTimeUnit for " + value + ".");
  const fs = unit ? femtosecondsPerTick(number + unit) :
    femtosecondsPerTick(number + "s") * defaultUnit!;
  const denominator = unit ? 1n : 1000000000000000n;
  if (fs % denominator) throw Error("Expected an integral number of femtoseconds: " + value);
  return String((sign === "-" ? -fs : fs) / denominator);
}
