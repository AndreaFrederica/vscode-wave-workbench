// SPDX-License-Identifier: MPL-2.0

import type { DesignSession } from "./kdb";
import type { BackendProtocol } from "./shared/protocol";
import {
  compareWaveforms, comparisonSignalIssue, findComparisonSignal,
  type CompareSource, type ComparisonDifference,
} from "./wave-compare";
import type { ComparisonResult } from "./wave-compare-run";
import { comparisonSelection, packedBitCoverage, packedCoordinateLayouts } from "./wave-compare-project";
import { label } from "./shared/signals";

type Side = "reference" | "candidate";
type Scan = BackendProtocol["kdbPortLinks"]["result"];
type Port = NonNullable<Scan["ports"]>[number];
type Pair = { reference: string; candidate: string };

export async function scanDutPorts(
  viewer: { ready: Promise<unknown>; kdb?: DesignSession; attachKdb(): Promise<boolean> },
  scope: string,
  operation: AbortSignal,
) {
  await viewer.ready;
  operation.throwIfAborted();
  if (!viewer.kdb) await viewer.attachKdb();
  operation.throwIfAborted();
  if (!viewer.kdb?.scanPorts) throw Error("An elaborated design with port directions is required.");
  return viewer.kdb.scanPorts(scope);
}

export async function compareDutBoundary(
  sources: Record<Side, CompareSource>,
  scanPorts: (side: Side, scope: string, operation: AbortSignal) => Promise<Scan>,
  result: ComparisonResult,
  scope: string,
  referenceScope: string,
  seed: { pair: Pair; difference: ComparisonDifference },
  startFs: string,
  upstream: {
    pair: Pair;
    difference: ComparisonDifference;
    evidence: { side: Side; path: string[] }[];
  }[],
  operation: AbortSignal,
) {
  const sides = ["reference", "candidate"] as const;
  const scopes = { reference: referenceScope, candidate: scope };
  const scans = await Promise.all(sides.map(async side => {
    try {
      const scan = await scanPorts(side, scopes[side], operation);
      const ports = (scan.ports ?? []).filter(port => port.instance === scopes[side]);
      return { side, ports, partial: scan.truncated || !!scan.portsIncomplete || !ports.length };
    } catch (error) {
      operation.throwIfAborted();
      return { side, ports: [] as Port[], partial: true, error: String(error) };
    }
  }));
  const portsBySide = Object.fromEntries(scans.map(({ side, ports }) => [
    side, new Map(ports.map(port => [port.instance + "." + port.signal, port])),
  ])) as Record<Side, Map<string, Port>>;
  const portName = (side: Side, name: string) =>
    portsBySide[side].has(name) ? name : comparisonSelection(name).name;
  const pairs: (Pair & { direction: Port["direction"] })[] = [];
  const pairKeys = new Set<string>();
  const selections: Record<Side, Map<string, string[]>> = { reference: new Map(), candidate: new Map() };
  const mappingIssues: ({ pair: Pair; reason: string } | { side: Side; port: string; reason: string })[] = [];
  for (const pair of result.pairs) {
    const left = portsBySide.reference.get(portName("reference", pair.reference));
    const right = portsBySide.candidate.get(portName("candidate", pair.candidate));
    if (!left || !right) continue;
    if (left.direction !== right.direction) {
      mappingIssues.push({ pair, reason: "directionMismatch" });
      continue;
    }
    const key = JSON.stringify([pair.reference, pair.candidate]);
    if (pairKeys.has(key)) continue;
    pairKeys.add(key);
    pairs.push({ ...pair, direction: left.direction });
    for (const side of sides) {
      const base = portName(side, pair[side]);
      const mapped = selections[side].get(base) ?? [];
      mapped.push(pair[side]);
      selections[side].set(base, mapped);
    }
  }
  for (const [name, port] of portsBySide.reference) {
    const candidate = scope + "." + port.signal;
    if (selections.reference.has(name) || selections.candidate.has(candidate) ||
        portsBySide.candidate.get(candidate)?.direction !== port.direction)
      continue;
    pairs.push({ reference: name, candidate, direction: port.direction });
    selections.reference.set(name, [name]);
    selections.candidate.set(candidate, [candidate]);
  }
  const unmatched = [];
  const coordinateCoverage = [];
  const physicalNames: Record<Side, Map<string, string>> = { reference: new Map(), candidate: new Map() };
  for (const side of sides)
    for (const [name, port] of portsBySide[side]) {
      operation.throwIfAborted();
      const mapped = selections[side].get(name);
      if (!mapped?.length) {
        unmatched.push({ side, name, direction: port.direction, reason: "unmappedPort" });
        continue;
      }
      const selected = mapped.map(comparisonSelection);
      const coordinates = selected.find(item => item.coordinates)?.coordinates;
      const dimensions = coordinates?.dimensions;
      if (mapped.includes(name)) {
        if (mapped.length > 1) mappingIssues.push({ side, port: name, reason: "overlappingMappings" });
        continue;
      }
      try {
        const backend = sources[side].backend;
        const coordinateLayout = dimensions && packedCoordinateLayouts(dimensions, dimensions.map(([, right]) => right))?.at(-1);
        if (coordinates && !coordinateLayout) throw Error("Packed port dimensions are unavailable.");
        const whole = selected.every(item => item.coordinates) ? undefined : await findComparisonSignal(backend, name);
        const totalBits = coordinateLayout?.width ?? whole!.width;
        if (whole && whole.width !== totalBits) throw Error("Packed port width differs from its coordinate layout.");
        const ranges: [number, number][] = [];
        const unavailableCoordinates: string[] = [];
        for (const [index, endpoint] of mapped.entries()) {
          operation.throwIfAborted();
          const selection = selected[index].coordinates;
          const layout = selection?.dimensions && packedCoordinateLayouts(selection.dimensions, selection.points[0])?.at(-1);
          if (selection) {
            if (!layout || JSON.stringify(selection.dimensions) !== JSON.stringify(dimensions))
              throw Error("Packed mappings declare different layouts for the same port.");
            const piece = await findComparisonSignal(backend, endpoint).catch((error) => {
              operation.throwIfAborted();
              if (!(error instanceof Error) || comparisonSignalIssue(error) !== "unavailableCoordinate")
                throw error;
              return undefined;
            });
            if (!piece?.supported) {
              unavailableCoordinates.push(endpoint);
              continue;
            }
            ranges.push([layout.offset, layout.offset + 1]);
            physicalNames[side].set(endpoint, [piece.scope, label(piece)].filter(Boolean).join("."));
            continue;
          }
          const piece = await findComparisonSignal(backend, endpoint);
          if (piece.id !== whole?.id) throw Error("Slice did not resolve to the elaborated port.");
          const slice = piece.slice;
          if (slice && "offsets" in slice) ranges.push(...slice.offsets.map(bit => [bit, bit + 1] as [number, number]));
          else {
            const offset = slice && "offset" in slice ? slice.offset : piece.bitOffset ?? 0;
            ranges.push([offset, offset + piece.width]);
          }
        }
        const { coveredBits, missingOffsets, overlapping, end } = packedBitCoverage(ranges, totalBits);
        if (dimensions) coordinateCoverage.push({
          side, name, direction: port.direction, dimensions, coveredBits, totalBits, missingOffsets,
          ...(unavailableCoordinates.length ? { unavailableCoordinates } : {}),
        });
        if (overlapping) mappingIssues.push({ side, port: name, reason: "overlappingMappings" });
        if (missingOffsets.length || end > totalBits)
          unmatched.push({ side, name, direction: port.direction, reason: "partialPackedPort" });
      } catch (error) {
        operation.throwIfAborted();
        unmatched.push({ side, name, direction: port.direction, reason: "unresolvedPackedPort", error: String(error) });
      }
    }
  const { pairRules: _rules, analog: _analog, ...settings } = result.options;
  const comparison = pairs.length ? await compareWaveforms(
    sources.reference, sources.candidate,
    { ...settings, pairs, startFs, endFs: seed.difference.startFs },
    operation,
  ) : undefined;
  const atPort = (side: Side, signal: string, port: string) => {
    if (signal === port) return true;
    const selected = comparisonSelection(signal);
    const mapped = comparisonSelection(port);
    if (mapped.coordinates)
      return signal === physicalNames[side].get(port) ||
        (selected.name === mapped.name && !!selected.coordinates &&
          JSON.stringify(selected.coordinates.points) === JSON.stringify(mapped.coordinates.points));
    if (selected.coordinates) return physicalNames[side].get(signal) === port;
    if (selected.name !== mapped.name) return false;
    if (mapped.bits)
      return mapped.bits.some(bit => selected.bits ? selected.bits.includes(bit) :
        !selected.range || (bit >= Math.min(...selected.range) && bit <= Math.max(...selected.range)));
    if (selected.bits)
      return selected.bits.some(bit =>
        !mapped.range || (bit >= Math.min(...mapped.range) && bit <= Math.max(...mapped.range)));
    return !selected.range || !mapped.range ||
      (Math.min(...selected.range) <= Math.max(...mapped.range) &&
        Math.min(...mapped.range) <= Math.max(...selected.range));
  };
  const firstByPort = new Map<number, {
    difference: ComparisonDifference;
    linkedDifference?: ComparisonDifference;
  }>();
  const overlaps = (left: ComparisonDifference, right: ComparisonDifference) =>
    left.startFs === right.startFs ||
    (BigInt(left.startFs) < BigInt(right.endFsExclusive) &&
      BigInt(right.startFs) < BigInt(left.endFsExclusive));
  for (const difference of comparison?.differences ?? []) {
    const port = pairs[difference.pair];
    const match = firstByPort.get(difference.pair) ?? { difference };
    if (!match.linkedDifference && upstream.some(item =>
      overlaps(item.difference, difference) &&
      sides.every(side => atPort(side, item.pair[side], port[side])) &&
      item.evidence.some(({ side, path }) => path.length > 1 && atPort(side, path[0], port[side]))))
      match.linkedDifference = difference;
    firstByPort.set(difference.pair, match);
  }
  const changes = [...firstByPort].map(([index, { difference, linkedDifference }]) => ({
    ...pairs[index], difference, linked: linkedDifference !== undefined,
    linkedDifference: linkedDifference === difference ? undefined : linkedDifference,
  }));
  const input = changes.filter(({ direction }) => direction === "input");
  const inout = changes.filter(({ direction }) => direction === "inout");
  const sourcePorts = pairs.filter(({ direction }) => direction !== "output");
  const tracesInternal = upstream.some(({ pair }) => sides.every(side =>
    pair[side].startsWith(scopes[side] + ".") &&
    !portsBySide[side].has(portName(side, pair[side]))));
  const inputCoverage = !!sourcePorts.length && !!comparison?.range &&
    !scans.some(({ partial }) => partial) && !unmatched.some(port => port.direction !== "output") &&
    !mappingIssues.length &&
    !!comparison && !comparison.truncated && !comparison.alignment.clockGap &&
    !comparison.issues.some(({ pair }) => pairs[pair].direction !== "output");
  const assessment = input.some(({ linked }) => linked) ? "tracedInputDifference"
    : input.length ? "inputDifferenceObserved"
    : inout.length ? "inoutDifferenceObserved"
    : tracesInternal && inputCoverage ? "internalDivergenceWithMatchingInputs"
    : tracesInternal ? "internalDivergenceWithPartialInputCoverage"
    : "inconclusive";
  return {
    scope, referenceScope, assessment, inputCoverage, changes, unmatched, mappingIssues, coordinateCoverage,
    sampling: comparison?.digitalSampling,
    range: comparison?.range,
    scans: scans.map(({ side, ports, partial, error }) => ({ side, ports: ports.length, partial, error })),
    issues: comparison?.issues.map(({ pair, ...issue }) => ({ ...issue, port: pairs[pair] })) ?? [],
    truncated: comparison?.truncated ?? false,
  };
}
