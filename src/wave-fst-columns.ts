// SPDX-License-Identifier: MPL-2.0

import type { FstColumn } from "./shared/protocol";
import type { findComparisonSignal } from "./wave-compare";

type Signal = Awaited<ReturnType<typeof findComparisonSignal>>;

export function digitalColumn(signal: Signal): FstColumn | undefined {
  if (
    signal.members ||
    signal.real ||
    signal.text ||
    !signal.supported ||
    signal.width > 65536
  )
    return;
  let offset = signal.bitOffset ?? 0;
  if (signal.slice) {
    if ("offsets" in signal.slice) return;
    offset = signal.slice.offset;
  }
  return { id: signal.id, width: signal.width, offset };
}

// Keep long FST histories columnar. Decode only the times and values visited
// by a query instead of constructing a million [bigint, string] pairs.
export class FstTicks {
  private readonly bytes: Buffer;
  readonly length: number;

  constructor(
    hex: string,
    private readonly scale = 1n,
  ) {
    this.bytes = Buffer.from(hex, "hex");
    if (hex.length % 16 || this.bytes.length * 2 !== hex.length)
      throw Error("Incomplete FST timestamp column.");
    this.length = this.bytes.length / 8;
  }

  at(index: number) {
    if (index < 0) index += this.length;
    if (index < 0 || index >= this.length) return;
    return this.bytes.readBigUInt64BE(index * 8) * this.scale;
  }
}

export function fstEvents(
  column: { ticks: string; bits: string },
  width: number,
  through: bigint,
) {
  const ticks = new FstTicks(column.ticks);
  const bits = column.bits;
  let length = ticks.length;
  if (bits.length !== length * width)
    throw Error("Incomplete FST value column.");
  while (length && ticks.at(length - 1)! > through) length--;
  function at(index: number): [bigint, string] | undefined {
    if (index < 0) index += length;
    if (index < 0 || index >= length) return;
    return [ticks.at(index)!, bits.slice(index * width, (index + 1) * width)];
  }
  return {
    length,
    at,
    *[Symbol.iterator]() {
      for (let index = 0; index < length; index++) yield at(index)!;
    },
  };
}
