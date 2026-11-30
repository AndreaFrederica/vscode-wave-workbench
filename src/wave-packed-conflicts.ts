// SPDX-License-Identifier: MPL-2.0

import type { Signal } from "./shared/protocol";
import { fsdbGenerateScope } from "./signal-lookup";
import { digitalValue, readSignalEventRecords, type CompareSource, type PackedWaveFragment } from "./wave-compare";
import { comparisonSelection, packedCoordinateRange } from "./wave-compare-project";

export type PackedRecordingConflict = {
  tick: string;
  offset: number;
  primary: string;
  alternative: string;
  primaryValues: string[];
  alternativeValues: string[];
  primarySequences?: number[];
  alternativeSequences?: number[];
  kind: "settledValue" | "orderedChanges";
};

export async function findPackedRecordingConflicts(source: CompareSource, name: string, dimensions: [number, number][],
  pieces: PackedWaveFragment[], start: bigint, end: bigint, operation: AbortSignal) {
  const split = name.lastIndexOf(".");
  const scope = name.slice(0, split);
  const base = name.slice(split + 1);
  const conflicts: PackedRecordingConflict[] = [];
  const disputedWindows = new Map<number, { start: bigint; last?: bigint }[]>();
  const ordered = source.meta.supportsOrderedHistory === true;
  const sequenced = ordered && source.meta.supportsEventSequence === true;
  for (const spelling of new Set([scope, fsdbGenerateScope(scope)])) {
    for (let offset = 0; ; ) {
      operation.throwIfAborted();
      const { signals, total } = await source.backend.request("search", {
        query: spelling + "." + base + "[", startsWith: true, limit: 512, offset,
      });
      for (const signal of signals) {
        const coordinate = fragmentRange(signal, spelling, base, dimensions);
        if (!coordinate) continue;
        const [left, right] = coordinate;
        const primary = pieces.find(piece => right >= piece.offset && left < piece.offset + piece.signal.width);
        if (!primary || primary.signal.id === signal.id) continue;
        conflicts.push(...await compareRecords(primary, { signal, offset: right }));
      }
      offset += signals.length;
      if (!signals.length || offset >= total) break;
    }
  }
  conflicts.sort((a, b) => a.tick === b.tick ? a.offset - b.offset : BigInt(a.tick) < BigInt(b.tick) ? -1 : 1);
  return {
    conflicts,
    isDisputed: (offset: number, tick: bigint) =>
      disputedWindows.get(offset)?.some(window => tick >= window.start && (window.last === undefined || tick <= window.last)) ?? false,
  };

  async function compareRecords(primary: PackedWaveFragment, alternative: PackedWaveFragment) {
    const parts = [primary, alternative].map(({ signal, offset }) => ({
      signal, offset, name: signal.scope + "." + signal.name,
      iterator: readSignalEventRecords(source, signal, BigInt(source.meta.start), end, operation, ordered, 4096, sequenced),
      held: undefined as string | undefined,
    }));
    const found = new Map<number, PackedRecordingConflict>();
    type DisputedWindow = { start: bigint; last?: bigint; evidence: PackedRecordingConflict };
    const active = new Map<number, DisputedWindow>();
    const width = alternative.signal.width;
    type Sample = { value: string; sequence?: number };
    try {
      const heads = await Promise.all(parts.map(part => part.iterator.next()));
      for (;;) {
        operation.throwIfAborted();
        const times = heads.flatMap(head => head.done ? [] : [head.value[0]]);
        const tick = times.reduce<bigint | undefined>((min, time) =>
          min === undefined || time < min ? time : min, undefined);
        if (tick === undefined) break;
        const rows = await Promise.all(parts.map(async (part, index) => {
          const samples: Sample[] = part.held === undefined ? [] : [{ value: part.held }];
          let head = heads[index];
          while (!head.done && head.value[0] === tick) {
            part.held = digitalValue(head.value[1], part.signal);
            if (part.held !== undefined && samples.at(-1)?.value !== part.held) {
              const sequence = head.value[2];
              samples.push({ value: part.held,
                sequence: typeof sequence === "number" && Number.isSafeInteger(sequence) ? sequence : undefined });
            }
            head = await part.iterator.next();
          }
          heads[index] = head;
          return samples;
        }));
        check(tick, rows);
      }
      for (const [bit, window] of active) rememberWindow(bit, window);
      return [...found.values()];
    } finally {
      await Promise.all(parts.map(part => part.iterator.return(undefined)));
    }

    function check(tick: bigint, rows: Sample[][]) {
      if (rows.some(row => !row.length)) return;
      for (let bit = alternative.offset; bit < alternative.offset + width; bit++) {
        const [primarySamples, alternativeSamples] = parts.map((part, index) => {
          const local = part.signal.width - 1 - (bit - part.offset);
          return rows[index].map(({ value, sequence }) => ({ value: value[local], sequence }))
            .filter((sample, index, values) => !index || sample.value !== values[index - 1].value);
        });
        const primaryValues = primarySamples.map(sample => sample.value);
        const alternativeValues = alternativeSamples.map(sample => sample.value);
        const settled = primaryValues.at(-1) !== alternativeValues.at(-1);
        const disagreement = settled || (ordered && primaryValues.join("") !== alternativeValues.join(""));
        if (disagreement && !active.has(bit)) {
          const primarySequences = sequences(primarySamples);
          const alternativeSequences = sequences(alternativeSamples);
          const evidence: PackedRecordingConflict = {
            tick: String(tick), offset: bit, primary: parts[0].name, alternative: parts[1].name,
            primaryValues, alternativeValues, kind: settled ? "settledValue" : "orderedChanges",
            ...(primarySequences && { primarySequences }), ...(alternativeSequences && { alternativeSequences }),
          };
          active.set(bit, { start: tick, evidence });
        }
        const window = active.get(bit);
        // Equal X values can still be held from different transitions. Agreement
        // on a known value gives the next X onset a common starting point.
        if (window && !settled && primaryValues.at(-1) !== "x") {
          window.last = tick;
          rememberWindow(bit, window);
          active.delete(bit);
        }
      }
    }

    function rememberWindow(bit: number, window: DisputedWindow) {
      if (window.last !== undefined && window.last < start) return;
      const windows = disputedWindows.get(bit) ?? [];
      windows.push({ start: window.start, last: window.last });
      disputedWindows.set(bit, windows);
      if (!found.has(bit)) found.set(bit, window.evidence);
    }

    function sequences(samples: Sample[]) {
      const events = samples.slice(1).map(sample => sample.sequence);
      if (!events.length || events.some((sequence, index) =>
        sequence === undefined || (index > 0 && sequence <= events[index - 1]!))) return;
      return events as number[];
    }
  }
}

function fragmentRange(signal: Signal, scope: string, name: string, dimensions: [number, number][]) {
  if (signal.scope !== scope || !signal.name.startsWith(name + "[") || !signal.supported || signal.real || signal.text) return;
  const indices = signal.name.slice(name.length).replace(/\s*\[\s*-?\d+\s*:\s*-?\d+\s*\]$/, "");
  if (!/^(?:\[\s*-?\d+\s*\])+$/.test(indices)) return;
  const point = [...indices.matchAll(/\[\s*(-?\d+)\s*\]/g)].map(([, index]) => Number(index));
  const coordinate = packedCoordinateRange(dimensions, point);
  if (!coordinate || signal.width !== coordinate[0] - coordinate[1] + 1) return;
  if (point.length === dimensions.length - 1) {
    const named = signal.packedRange ??
      (indices !== signal.name.slice(name.length) ? comparisonSelection(signal.name).range : undefined);
    const inner = dimensions.at(-1)!;
    if (named && (named[0] !== inner[0] || named[1] !== inner[1])) return;
  }
  return coordinate;
}
