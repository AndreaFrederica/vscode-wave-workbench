// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { Metadata, QueryResult, Signal } from "./shared/protocol";
import { label, project } from "./shared/signals";
import { normalizeBits } from "./rtl-trace-values";
import { MAX_DENSE_DRIVE_SIGNALS } from "./rtl-trace-delay";
import { MAX_DRIVE_EVENTS } from "./wave-clock-drive-delay";
import { coordinateEndpoint, packedBitCoverage, packedCoordinatesAtOffset } from "./wave-compare-project";
import { femtosecondsPerTick } from "./wave-time";

// Leave two extra ticks for a boundary change and its predecessor.
export function automaticTraceSpan(scale: string, minimumTicks = 0n) {
  let span: bigint;
  try {
    span = 64_000_000n / femtosecondsPerTick(scale) + 2n;
  } catch {
    span = 256n;
  }
  return minimumTicks > span ? minimumTicks : span;
}

interface CursorSamples {
  initial?: { tick: string; value: string | undefined };
  events: {
    tick: string;
    value: string | undefined;
    recordedEvent?: { id: string; sequence: number };
    unorderedMembers?: true;
  }[];
  truncated: boolean;
}

export type PackedTraceBinding = {
  name: string;
  width: number;
  dimensions: [number, number][];
  pieces: { offset: number; signal: Signal }[];
  struct?: true;
};

export function packedBitBinding(binding: PackedTraceBinding, bit: number) {
  const piece = binding.pieces.find(({ offset, signal }) =>
    bit >= offset && bit < offset + signal.width);
  if (!piece) return;
  const fragment = piece.signal;
  const name = binding.struct && fragment.width === 1 ? fragment.name :
    label({ ...fragment, bitOffset: bit - piece.offset, displayName: undefined });
  return {
    waveform: [fragment.scope, name].filter(Boolean).join("."),
    coordinate: binding.struct ? undefined : coordinateEndpoint(
      binding.name, binding.dimensions, [packedCoordinatesAtOffset(binding.dimensions, bit)]),
  };
}

function packedSamples(binding: PackedTraceBinding, blocks: QueryResult, keepMissing = false) {
  const pieces = binding.pieces;
  const truncated = pieces.some(({ signal }) => blocks[signal.id]?.truncated ?? true);
  const full = pieces.reduce((width, { signal }) => width + signal.width, 0) === binding.width;
  if (!full && !keepMissing) return { events: [], truncated };
  const pending = pieces.flatMap(({ signal }, piece) => {
    const block = blocks[signal.id];
    return (block?.events ?? []).map(([tick, raw], event) => ({
      tick, time: BigInt(tick), raw, piece, sequence: block?.eventSequence?.[event],
    }));
  });
  pending.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  const values: (string | undefined)[] = Array(pieces.length).fill(undefined);
  const events: CursorSamples["events"] = [];
  const sample = () => {
    if (values.some(value => value === undefined)) return;
    if (full) return [...values].reverse().join("");
    const bits = Array<string>(binding.width).fill("?");
    for (const [index, { offset, signal }] of pieces.entries()) {
      const value = values[index]!;
      if (value.length !== signal.width) return;
      const start = binding.width - offset - signal.width;
      for (let bit = 0; bit < value.length; bit++) bits[start + bit] = value[bit];
    }
    return bits.join("");
  };
  for (let index = 0; index < pending.length;) {
    const tick = pending[index].tick;
    let end = index + 1;
    while (pending[end]?.tick === tick) end++;
    const slot = pending.slice(index, end);
    // The native reader reports sequence numbers for the entire FSDB slot.
    // Verify their uniqueness and consistency with each member's event order.
    const sequence = new Set<number>();
    const prior = new Map<number, number>();
    const hasSequence = slot.every(({ piece, sequence: order }) => {
      if (typeof order !== "number" || !Number.isSafeInteger(order) ||
          sequence.has(order) || order <= (prior.get(piece) ?? -1))
        return false;
      sequence.add(order);
      prior.set(piece, order);
      return true;
    });
    if (hasSequence) slot.sort((a, b) => a.sequence! - b.sequence!);
    const changed = new Set<number>();
    const samples: CursorSamples["events"] = [];
    for (const { raw, piece, sequence } of slot) {
      const value = traceSample(raw, pieces[piece].signal);
      if (values[piece] !== value) changed.add(piece);
      values[piece] = value;
      samples.push({ tick, value: sample(),
        ...(hasSequence && typeof sequence === "number" && {
          recordedEvent: { id: pieces[piece].signal.id, sequence },
        }) });
    }
    // A dump orders records within a fragment. Coincident changes on distinct
    // fragments identify the final sample but leave the aggregate order open.
    if (changed.size > 1 && !hasSequence) {
      events.push({ tick, value: undefined }, { tick, value: sample(), unorderedMembers: true });
    } else events.push(...samples);
    index = end;
  }
  return { events, truncated };
}

function traceSample(raw: string | undefined, signal: Signal) {
  if (signal.real) return raw;
  if (signal.traceSliceOffset !== undefined && signal.sourceWidth !== undefined) {
    const end = signal.sourceWidth - signal.traceSliceOffset;
    return normalizeBits(raw, signal.sourceWidth)?.slice(end - signal.width, end);
  }
  const value = project(raw, signal);
  return normalizeBits(value, signal.width) ?? value;
}

export function tracePackedSelection(binding?: Signal) {
  const declared = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(binding?.name ?? "");
  const parsedRange = declared
    ? ([Number(declared[1]), Number(declared[2])] as const)
    : undefined;
  const range =
    binding?.packedRange ??
    (parsedRange?.every(Number.isSafeInteger) ? parsedRange : undefined);
  const offset = binding?.bitOffset;
  const bit =
    range &&
    offset !== undefined &&
    Math.abs(range[0] - range[1]) + 1 === binding.sourceWidth
      ? range[1] + (range[0] < range[1] ? -1 : 1) * offset
      : undefined;
  return { range, bit, projected: Number.isInteger(offset) };
}

// Explicit part selects use HDL indices, including ascending declarations.
// The complete declaration suffix is also the canonical name of a bus.
export function tracePartSelection(fullname: string, binding: Signal,
  displayedRange?: readonly [number, number]): [number, number] | undefined {
  const match = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(fullname);
  if (!match || binding.bitOffset !== undefined) return;
  const { range } = tracePackedSelection(binding);
  const displayed = displayedRange ?? range;
  const left = Number(match[1]);
  const right = Number(match[2]);
  if (!range || !displayed || Math.abs(range[0] - range[1]) + 1 !== binding.width ||
      !Number.isSafeInteger(left) || !Number.isSafeInteger(right) ||
      left < Math.min(...displayed) || left > Math.max(...displayed) ||
      right < Math.min(...displayed) || right > Math.max(...displayed) ||
      (left - right) * (displayed[0] - displayed[1]) < 0)
    throw Error("Packed selection does not match the dumped range for " + fullname);
  if (left !== displayed[0] || right !== displayed[1]) return [left, right];
}

async function findProjectedHistoryAnchor(
  backend: Backend,
  signal: Signal,
  fileStart: bigint,
  anchor: bigint,
  span: bigint,
  operation?: AbortSignal,
) {
  let end = anchor;
  let window = span;
  let dense = false;
  let observedThroughStart = true;
  for (let attempt = 0; attempt < 8; attempt++) {
    operation?.throwIfAborted();
    const start = end - fileStart > window ? end - window : fileStart;
    const seed = start > fileStart ? start - 1n : start;
    const result = await backend.request("query", {
      signals: [signal.id],
      start: seed.toString(),
      end: end.toString(),
      limit: 128,
      preserveSameTick: true,
    });
    const block = result[signal.id];
    if (!block) return { limited: true };
    if (block.truncated) {
      if (end - start <= 1n) return { limited: true };
      window = (end - start) / 2n;
      dense = true;
      continue;
    }
    let previous: string | undefined;
    let transition: bigint | undefined;
    const first = block.events[0];
    observedThroughStart &&= first !== undefined && BigInt(first[0]) <= start;
    for (const [tick, raw] of block.events) {
      const value = traceSample(raw, signal);
      observedThroughStart &&= value !== undefined;
      if (previous !== undefined && value !== undefined && value !== previous)
        transition = BigInt(tick);
      previous = value;
    }
    if (transition !== undefined) return { tick: transition, limited: false };
    if (start === fileStart)
      return {
        // Match the time graph's tick-zero initial sample semantics.
        tick: observedThroughStart && start === 0n ? start : undefined,
        limited: false,
      };
    end = start;
    if (!dense) window *= 4n;
  }
  return { limited: true };
}

export async function readTraceObservations(
  backend: Backend,
  metadata: Pick<Metadata, "start" | "end" | "scale"> &
    Pick<Metadata, "supportsOrderedHistory" | "supportsEventSequence">,
  signals: ReadonlyMap<number, Signal>,
  tick: string,
  historyStart = tick,
  root?: number,
  signedness?: ReadonlyMap<number, boolean>,
  operation?: AbortSignal,
  historyAnchor?: string,
  packedBindings?: ReadonlyMap<number, PackedTraceBinding>,
  includeDirectEventSequence = false,
  driveHistory?: { minimumTicks: bigint; signalIds: ReadonlySet<string> },
) {
  operation?.throwIfAborted();
  const isTick = (value: string) => /^\d{1,20}$/.test(value);
  if (!isTick(tick) || (historyStart !== "auto" && !isTick(historyStart))) {
    throw Error("Trace time must be a decimal waveform tick.");
  }
  const position = BigInt(tick);
  const fileStart = BigInt(metadata.start);
  let lower = historyStart === "auto" ? position : BigInt(historyStart);
  if (
    lower < fileStart ||
    lower > position ||
    position > BigInt(metadata.end)
  ) {
    throw Error("Trace observation window is outside the waveform.");
  }

  // A point query can supply the last event's original timestamp. Center the
  // history on that timestamp when a signal has held since its last write.
  let historyEnd = position;
  let automaticSearchLimited = false;
  let projectedAnchor: bigint | undefined;
  const rootBinding = root === undefined ? undefined : signals.get(root);
  if (historyStart === "auto" && rootBinding && position > fileStart) {
    const timestamp =
      historyAnchor ??
      (
        await backend.request("query", {
          signals: [rootBinding.id],
          start: tick,
          end: tick,
          limit: 2,
        })
      )[rootBinding.id]?.events.at(-1)?.[0];
    if (
      timestamp &&
      isTick(timestamp) &&
      BigInt(timestamp) >= fileStart &&
      BigInt(timestamp) <= position
    )
      historyEnd = BigInt(timestamp);
    const span = automaticTraceSpan(metadata.scale, driveHistory?.minimumTicks);
    if (historyAnchor === undefined && (rootBinding.bitOffset !== undefined || rootBinding.traceSliceOffset !== undefined)) {
      const fallback = await findProjectedHistoryAnchor(
        backend,
        rootBinding,
        fileStart,
        historyEnd,
        span,
        operation,
      );
      automaticSearchLimited = fallback.limited;
      projectedAnchor = fallback.tick;
      historyEnd = projectedAnchor ?? historyEnd;
    }
    lower = historyEnd - fileStart > span ? historyEnd - span : fileStart;
  }

  const ids = [...new Set([
    ...Array.from(signals.values(), ({ id }) => id),
    ...Array.from(packedBindings?.values() ?? []).flatMap(({ pieces }) => pieces.map(({ signal }) => signal.id)),
  ])];
  const blocks = Object.create(null) as QueryResult;
  const cursorBlocks =
    historyEnd === position ? blocks : (Object.create(null) as QueryResult);
  // Readers with ordered history include the value strictly before the start.
  // Earlier readers need a one-tick lookback to seed a boundary transition.
  const orderedStart = metadata.supportsOrderedHistory;
  const includeEventSequence = metadata.supportsEventSequence && (includeDirectEventSequence ||
    Array.from(packedBindings?.entries() ?? []).some(([id, { pieces }]) => pieces.length > 1 || id === root));
  const queryStart = !orderedStart && lower > fileStart ? lower - 1n : lower;
  const cursorStart =
    !orderedStart && position > fileStart ? position - 1n : position;
  for (let offset = 0; offset < ids.length; offset += 64) {
    operation?.throwIfAborted();
    Object.assign(
      blocks,
      await backend.request("query", {
        signals: ids.slice(offset, offset + 64),
        start: queryStart.toString(),
        end: historyEnd.toString(),
        limit: 128,
        preserveSameTick: true,
        includeEventSequence,
      }),
    );
    if (cursorBlocks !== blocks)
      Object.assign(
        cursorBlocks,
        await backend.request("query", {
          signals: ids.slice(offset, offset + 64),
          start: cursorStart.toString(),
          end: tick,
          limit: 128,
          preserveSameTick: true,
          includeEventSequence,
        }),
      );
  }
  if (driveHistory) {
    // Retry just the clipped scalar pins. Bound the extra batch to 64K
    // events plus one seed per pin even on a very wide combinational cone.
    const dense = [...driveHistory.signalIds].filter(id => blocks[id]?.truncated).slice(0, MAX_DENSE_DRIVE_SIGNALS);
    if (dense.length) {
      operation?.throwIfAborted();
      Object.assign(blocks, await backend.request("query", {
        signals: dense, start: queryStart.toString(), end: historyEnd.toString(),
        limit: MAX_DRIVE_EVENTS + 1, preserveSameTick: true, includeEventSequence,
      }));
    }
  }
  let focusedRoot: QueryResult[string] | undefined;
  if (
    rootBinding &&
    projectedAnchor !== undefined &&
    blocks[rootBinding.id]?.truncated
  ) {
    operation?.throwIfAborted();
    const result = await backend.request("query", {
      signals: [rootBinding.id],
      start: (orderedStart || projectedAnchor <= fileStart
        ? projectedAnchor
        : projectedAnchor - 1n
      ).toString(),
      end: projectedAnchor.toString(),
      limit: 128,
      preserveSameTick: true,
      includeEventSequence,
    });
    focusedRoot = result[rootBinding.id];
  }
  operation?.throwIfAborted();
  function observe(signal: number, binding: Signal, narrowed = false) {
    const block = narrowed && focusedRoot ? focusedRoot : blocks[binding.id];
    const observationStart =
      narrowed && focusedRoot && projectedAnchor !== undefined
        ? projectedAnchor
        : lower;
    const mapSamples = (block: QueryResult[string] | undefined): CursorSamples["events"] =>
      block?.events.map(([tick, value], index) => {
        const sequence = block.eventSequence?.[index];
        return {
          tick,
          value: traceSample(value, binding),
          ...(includeDirectEventSequence && typeof sequence === "number" && Number.isSafeInteger(sequence) &&
            { recordedEvent: { id: binding.id, sequence } }),
        };
      }) ?? [];
    const samples = mapSamples(block);
    const initial = samples.findLast(
      ({ tick }) => BigInt(tick) < observationStart,
    );
    const cursor = cursorBlocks === blocks ? block : cursorBlocks[binding.id];
    const cursorSamples = cursor === block ? samples : mapSamples(cursor);
    const value = cursor?.truncated
      ? undefined
      : traceSample(cursor?.events.at(-1)?.[1], binding);
    return {
      signal,
      width: binding.width,
      real: binding.real || undefined,
      signed: signedness?.get(signal),
      ...tracePackedSelection(binding),
      waveformSignal: binding.scope + "." + (binding.traceSliceOffset !== undefined
        ? binding.name.replace(/\[\s*-?\d+\s*:\s*-?\d+\s*\]$/, "") +
          `[${binding.traceSliceOffset + binding.width - 1}:${binding.traceSliceOffset}]`
        : label({ ...binding, displayName: undefined })),
      recordedSignal: {
        id: binding.id, scope: binding.scope, name: binding.name, supported: binding.supported,
        width: binding.width, sourceWidth: binding.sourceWidth, bitOffset: binding.bitOffset,
        traceSliceOffset: binding.traceSliceOffset,
        real: binding.real, text: binding.text, packedRange: binding.packedRange,
      } satisfies Signal as Signal | undefined,
      value,
      status: cursor?.truncated
        ? "truncated"
        : value === undefined
          ? "unavailable"
          : "observed",
      initial,
      history: samples.filter(({ tick }) => BigInt(tick) >= observationStart),
      historyLimitedToTransition: narrowed && focusedRoot ? true : undefined,
      historyTruncated: block?.truncated ?? false,
      cursorSamples: {
        initial: cursorSamples.findLast(({ tick }) => BigInt(tick) < position),
        events: cursorSamples.filter(({ tick }) => BigInt(tick) === position),
        truncated: cursor?.truncated ?? true,
      } as CursorSamples | undefined,
    };
  }
  const observations = Array.from(signals, ([signal, binding]) =>
    observe(signal, binding, signal === root),
  ).filter(({ signal }) => signal === root || !packedBindings?.has(signal));
  const packedFragments = new Map<number, typeof observations>();
  const packedWaveformCoverage = [];
  let partialPackedRoot: CursorSamples | undefined;
  for (const [signal, binding] of packedBindings ?? []) {
    packedFragments.set(signal, binding.pieces.map(({ offset, signal: record }) => observe(signal, {
      ...record, packedRange: [offset + record.width - 1, offset],
    })));
    const { coveredBits, missingOffsets } = packedBitCoverage(binding.pieces.map(({ offset, signal }) =>
      [offset, offset + signal.width]), binding.width);
    if (missingOffsets.length) packedWaveformCoverage.push({
      signal, dimensions: binding.dimensions, totalBits: binding.width, coveredBits, missingOffsets,
    });
    // Keep the selected row's value, history and change order at the root.
    // The other rows are used only when a dependency addresses their bits.
    if (signal === root && rootBinding) continue;
    if (signal === root && coveredBits && missingOffsets.length) {
      const partial = packedSamples(binding, cursorBlocks, true);
      partialPackedRoot = {
        initial: partial.events.findLast(sample => BigInt(sample.tick) < position),
        events: partial.events.filter(sample => BigInt(sample.tick) === position),
        truncated: partial.truncated,
      };
    }
    const range: [number, number] = [binding.width - 1, 0];
    const history = packedSamples(binding, blocks);
    const cursor = cursorBlocks === blocks ? history : packedSamples(binding, cursorBlocks);
    const value = cursor.truncated ? undefined : cursor.events.at(-1)?.value;
    observations.push({
      signal, width: binding.width, range, bit: undefined, projected: false,
      real: undefined, signed: signedness?.get(signal), waveformSignal: binding.name, recordedSignal: undefined, value,
      ...(binding.struct && { aggregateHistory: "fsdbMemberChanges" as const }),
      status: cursor.truncated ? "truncated" : value === undefined ? "unavailable" : "observed",
      initial: history.events.findLast(sample => BigInt(sample.tick) < lower),
      history: history.events.filter(sample => BigInt(sample.tick) >= lower),
      historyLimitedToTransition: undefined, historyTruncated: history.truncated,
      cursorSamples: {
        initial: cursor.events.findLast(sample => BigInt(sample.tick) < position),
        events: cursor.events.filter(sample => BigInt(sample.tick) === position),
        truncated: cursor.truncated,
      },
    });
  }
  const wholeRoot =
    root !== undefined &&
    rootBinding?.bitOffset !== undefined &&
    rootBinding.sourceWidth
      ? observe(root, {
          ...rootBinding,
          width: rootBinding.sourceWidth,
          bitOffset: undefined,
          sourceWidth: undefined,
        })
      : undefined;
  return {
    tick: position.toString(),
    historyStart: lower.toString(),
    historyEnd: historyEnd.toString(),
    scale: metadata.scale,
    automaticSearchLimited: automaticSearchLimited || undefined,
    observations,
    ...(packedFragments.size ? { packedFragments } : {}),
    ...(packedWaveformCoverage.length ? { packedWaveformCoverage } : {}),
    ...(partialPackedRoot ? { partialPackedRoot } : {}),
    ...(wholeRoot ? { wholeRoot } : {}),
  };
}
