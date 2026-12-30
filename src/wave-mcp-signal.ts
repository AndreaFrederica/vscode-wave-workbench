// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { Signal } from "./shared/protocol";
import { findSignal, normalName } from "./signal-lookup";
import { comparisonSignalIssue, findComparisonSignal } from "./wave-compare";

export type McpSignal = Awaited<ReturnType<typeof findComparisonSignal>>;

// An FST can contain individual mem[0], mem[1] declarations or a single
// packed vector mem [7:0]. Resolve a declared element before slicing a bus.
export async function findMcpSignal(
  backend: Backend,
  name: string,
  aggregate = true,
): Promise<McpSignal> {
  const range = /^(.*)\[\s*(-?\d+)\s*([+-]?:)\s*(-?\d+)\s*\]$/.exec(name);
  const base = range?.[1] ?? name;
  const first = Number(range?.[2]);
  const widthOrLast = Number(range?.[4]);
  const indexed = range && range[3] !== ":";
  if (indexed && widthOrLast < 1)
    throw Error(`Invalid packed comparison slice: ${name}`);
  const last = indexed
    ? first + (range[3] === "+:" ? 1 : -1) * (widthOrLast - 1)
    : widthOrLast;
  const lo = Math.min(first, last);
  const hi = Math.max(first, last);
  try {
    const signal = await findSignal(backend, base, ".");
    if (!range) return signal;
    const indices = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(signal.name);
    const [left, right] =
      signal.packedRange ??
      (indices
        ? [Number(indices[1]), Number(indices[2])]
        : [signal.width - 1, 0]);
    const offset = left >= right ? lo - right : right - hi;
    const width = hi - lo + 1;
    if (
      signal.real ||
      signal.text ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(width) ||
      offset < 0 ||
      offset + width > signal.width
    )
      throw Error(`Invalid packed comparison slice: ${name}`);
    return { ...signal, width, slice: { offset, width: signal.width } };
  } catch (error) {
    if (
      !aggregate ||
      comparisonSignalIssue(error) !== "missingSignal" ||
      indexed
    )
      throw error;
    // The interchange format orders recorded elements MSB first, even when
    // the dump declared them in ascending order or omitted some indices.
    const members: { index: number; signal: Signal }[] = [];
    let offset = 0;
    for (;;) {
      const page = await backend.request("search", {
        query: `${base}[`,
        startsWith: true,
        offset,
        limit: 512,
      });
      for (const signal of page.signals) {
        const full = normalName(`${signal.scope}.${signal.name}`, ".");
        if (!full.startsWith(base)) continue;
        const suffix = /^\[(-?\d+)\]$/.exec(full.slice(base.length));
        if (!suffix || !signal.supported || signal.real || signal.text)
          continue;
        const index = Number(suffix[1]);
        if (!range || (lo <= index && index <= hi))
          members.push({ index, signal });
      }
      offset += page.signals.length;
      if (members.length > 4096 || offset > 65536)
        throw Error(`Specify a smaller array slice for ${name}.`);
      if (!page.signals.length || offset >= page.total) break;
    }
    if (!members.length) throw error;
    members.sort((a, b) => b.index - a.index);
    const width = members.reduce((sum, item) => sum + item.signal.width, 0);
    if (width > 1048576)
      throw Error(`Specify a smaller array slice for ${name}.`);
    return {
      id: `aggregate:${name}`,
      scope: members[0].signal.scope,
      name: base.slice(base.lastIndexOf(".") + 1),
      width,
      members: members.map((item) => item.signal),
      declaration: name,
      supported: true,
    };
  }
}

export function signalOrigin(signal: McpSignal) {
  if (signal.members) return { aggregated_from: signal.members.length };
  if (signal.slice || signal.bitOffset !== undefined)
    return { select_of: normalName(`${signal.scope}.${signal.name}`, ".") };
  return {};
}
