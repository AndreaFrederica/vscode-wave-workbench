// SPDX-License-Identifier: MPL-2.0

import { traceSignalPath, type VideTrace } from "./rtl-trace";
import { guardReadExpression, loopBitDependencies, packedDependencies } from "./rtl-trace-bits";
import { constantOperand, type SignalMap } from "./rtl-trace-loops";
import { packedCoordinatesAtOffset } from "./wave-compare-project";

type Sample = { waveformSignal?: string; priorValue?: string; endValue?: string };
type Range = readonly [number, number];
type Assignment = VideTrace["assignments"][number];
type Role = "data" | "control";

export interface StaticDriverInputs {
  driverIndex: number;
  inputs: (Sample & {
    kind?: Role;
    signal: string;
    name: string;
    bit: number;
    coordinates?: number[];
    declaration?: VideTrace["signals"][number]["declaration"];
  })[];
  omitted?: number;
}

export interface LoopReduction extends StaticDriverInputs {
  operator: "bitOr" | "bitAnd" | "bitXor";
  counter: string;
  start: number;
  endExclusive: number;
}

// Slot boundary samples cannot establish branch activation, write order
// or the value consumed by a particular iteration.
export function createDriverHints(
  trace: VideTrace,
  signals: SignalMap,
  span: (id: number) => Range | undefined,
  sample: (signal: number, bit: number, tick: string) => Sample | undefined,
) {
  const cache = new Map<number, ReturnType<typeof loopBitDependencies>>();
  let budget = 16_384;
  const rangeOf = (id: number) => signals.get(id)?.packedRange ?? span(id);
  const dependencies = packedDependencies(rangeOf, id => signals.get(id)?.signed, true);
  let work = 16_384;
  function spend(count: number) {
    if (count > work) return false;
    work -= count;
    return true;
  }

  function localReads(
    site: Assignment,
    bit: number | undefined,
    read: (signal: number, bit: number, kind: Role) => void,
  ) {
    if (site.kind !== "blocking" || site.targets.length !== 1 ||
        site.targetIndex || site.targetElementIndex || site.targetIndexedPart ||
        !signals.get(site.targets[0])?.lexicalScope?.length) return;
    // Use only proven positions. A dynamic target or an unknown expression
    // width cannot justify projecting the entire RHS onto one destination bit.
    const range = site.targetRange ?? rangeOf(site.targets[0]);
    if (range && site.value && !site.targetField) {
      const width = Math.abs(range[0] - range[1]) + 1;
      const start = bit === undefined ? 0 : Math.abs(bit - range[1]);
      const end = bit === undefined ? width : start + 1;
      if ((bit === undefined || (bit >= Math.min(...range) && bit <= Math.max(...range))) &&
          spend(end - start)) {
        for (let ordinal = start; ordinal < end; ordinal++) {
          const reads = dependencies(site, ordinal, undefined, width, spend);
          for (const [signal, bits] of reads ?? [])
            for (const position of bits) read(signal, position, "data");
        }
      }
    }
    for (const guard of site.guards ?? []) {
      if (!guard.expression || !spend(1)) continue;
      const reads = dependencies({
        ...site, value: guardReadExpression(guard.expression), hasUnresolvedOperands: false,
        inputs: site.inputs.filter(input => input.kind === "control"),
      }, 0, undefined, 1, spend);
      for (const [signal, bits] of reads ?? [])
        for (const position of bits) read(signal, position, "control");
    }
  }

  return function hintsForGap(
    gap: { signal: number; bit?: number; tick: string },
    assignments: number[],
  ) {
    const loopReductions: LoopReduction[] = [];
    const driverInputs: StaticDriverInputs[] = [];
    let remaining = 32;
    for (const [driverIndex, id] of assignments.entries()) {
      const site = trace.assignments[id];
      const inputs: StaticDriverInputs["inputs"] = [];
      const seen = new Set<string>();
      let omitted = 0;
      function read(signal: number, bit: number, kind?: Role) {
        const source = signals.get(signal);
        if (!source || signal === gap.signal || constantOperand(source)) return;
        if (kind) {
          const key = `${kind}:${signal}:${bit}`;
          if (seen.has(key)) return;
          seen.add(key);
        }
        if (!remaining) {
          omitted++;
          return;
        }
        remaining--;
        const dimensions = source.packedDimensions;
        inputs.push({
          signal: traceSignalPath(source), name: source.name, bit, declaration: source.declaration,
          ...(kind && { kind }),
          ...(dimensions && dimensions.length > 1 && { coordinates: packedCoordinatesAtOffset(dimensions, bit) }),
          ...sample(signal, bit, gap.tick),
        });
      }
      if (!site.inputs.some(input => input.loopIndex)) {
        localReads(site, gap.bit, read);
        if (inputs.length || omitted) driverInputs.push({
          driverIndex, inputs, ...(omitted && { omitted }),
        });
        continue;
      }
      if (site.targetIndex) continue;
      if (!cache.has(id)) {
        const hints = loopBitDependencies(site, signals, budget);
        budget -= hints?.work ?? 0;
        cache.set(id, hints);
      }
      const hints = cache.get(id);
      if (!hints?.reduction || !hints.mappings) continue;
      const { operator, counter, start, endExclusive } = hints.reduction;
      const selected = new Map<number, Set<number>>();
      for (const { targetBit, reads } of hints.mappings) {
        if (gap.bit !== undefined && targetBit !== gap.bit) continue;
        for (const { signal, bits } of reads) {
          if (signal === gap.signal || signal === counter) continue;
          const indices = selected.get(signal) ?? new Set<number>();
          for (const bit of bits) indices.add(bit);
          selected.set(signal, indices);
        }
      }
      for (const [signal, bits] of selected)
        for (const bit of bits) read(signal, bit);
      if (inputs.length || omitted) loopReductions.push({
        driverIndex, operator, counter: signals.get(counter)!.name, start, endExclusive,
        inputs, ...(omitted && { omitted }),
      });
    }
    return {
      ...(loopReductions.length && { loopReductions }),
      ...(driverInputs.length && { driverInputs }),
    };
  };
}
