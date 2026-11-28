// SPDX-License-Identifier: MPL-2.0

export function femtosecondsPerTick(scale: string) {
  const units = { s: 15, ms: 12, us: 9, ns: 6, ps: 3, fs: 0 };
  const match =
    /^\s*(\d{1,24})(?:\.(\d{1,24}))?(?:e([+-]?\d{1,2}))?\s*(s|ms|us|ns|ps|fs)\s*$/i.exec(
      scale,
    );
  if (!match) throw Error("Unsupported comparison timescale: " + scale);
  const [, whole, fraction = "", exponent = "0", unit] = match;
  const shift =
    units[unit.toLowerCase() as keyof typeof units] +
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
