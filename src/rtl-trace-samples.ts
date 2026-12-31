// SPDX-License-Identifier: MPL-2.0

import type { Signal } from "./shared/protocol";
import { project } from "./shared/signals";
import {
  tracePackedSelection,
  type readTraceObservations,
} from "./rtl-trace-observations";
import { normalizeBits, sliceTraceBits } from "./rtl-trace-values";

type ObservationWindow = Awaited<ReturnType<typeof readTraceObservations>>;
type Sample = { tick: string; value: string };

export interface TraceSampleSelection {
  signals: ReadonlyMap<number, string>;
  bindings?: ReadonlyMap<number, Signal>;
  signedness?: ReadonlyMap<number, boolean>;
  root?: number;
  packedRoot?: { width: number; bit?: number };
}

// Supply one settled value per slot, including the predecessor of the
// requested window. The cursor may be unavailable even after earlier samples.
type ReadSamples = (
  path: string,
  visit: (tick: string, raw: string | undefined) => void,
) => string | undefined;

export function projectTraceSamples(
  { signals, bindings, signedness, root, packedRoot }: TraceSampleSelection,
  lower: bigint,
  historyTruncated: boolean,
  read: ReadSamples,
): Pick<ObservationWindow, "observations" | "wholeRoot"> {
  function observe(
    signal: number,
    watchedSignal: string,
    binding?: Signal,
    packedWidth?: number,
  ): ObservationWindow["observations"][number] {
    const selection = tracePackedSelection(binding);
    const projectedValue = (raw: string | undefined) => {
      if (packedWidth !== undefined && raw?.length !== packedWidth)
        return undefined;
      if (!binding || binding.real) return raw;
      if (
        packedWidth !== undefined &&
        !selection.projected &&
        binding.width !== packedWidth
      ) {
        if (
          !selection.range ||
          Math.abs(selection.range[0] - selection.range[1]) + 1 !==
            binding.width
        )
          return undefined;
        return sliceTraceBits(raw, [packedWidth - 1, 0], ...selection.range);
      }
      return project(
        normalizeBits(raw, binding.sourceWidth ?? binding.width),
        binding,
      );
    };
    let previous: Sample | undefined;
    let initial: Sample | undefined;
    const history: Sample[] = [];
    const cursor = read(watchedSignal, (tick, raw) => {
      const value = projectedValue(raw);
      if (value === undefined || value === previous?.value) return;
      previous = { tick, value };
      if (BigInt(tick) < lower) initial = previous;
      else history.push(previous);
    });
    const value = projectedValue(cursor);
    const rangeLabel =
      !binding?.real && !selection.projected
        ? /\[\s*-?\d+\s*:\s*-?\d+\s*\]$/.exec(binding?.name ?? "")?.[0]
        : undefined;
    const waveformSignal =
      selection.bit === undefined
        ? watchedSignal + (rangeLabel ?? "")
        : watchedSignal + "[" + selection.bit + "]";
    return {
      signal,
      waveformSignal,
      recordedSignal: undefined,
      width: binding?.width ?? value?.length ?? 0,
      real: binding?.real || undefined,
      signed: signedness?.get(signal),
      ...selection,
      value,
      status: value === undefined ? "unavailable" : "observed",
      initial,
      history,
      historyLimitedToTransition: undefined,
      historyTruncated,
      cursorSamples: undefined,
    };
  }
  const archiveRoot = root === undefined ? undefined : bindings?.get(root);
  // The dump can store a row separately while VPI samples the entire declaration.
  const rootBinding =
    packedRoot?.bit !== undefined && archiveRoot
      ? {
          ...archiveRoot,
          sourceWidth: packedRoot.width,
          bitOffset: packedRoot.bit,
          packedRange: [packedRoot.width - 1, 0] as [number, number],
        }
      : archiveRoot;
  const observations = Array.from(signals, ([signal, path]) =>
    observe(
      signal,
      path,
      signal === root ? rootBinding : bindings?.get(signal),
      signal === root ? packedRoot?.width : undefined,
    ),
  );
  const rootSignal = root === undefined ? undefined : signals.get(root);
  const sourceWidth = packedRoot?.width ?? rootBinding?.sourceWidth;
  const wholeRoot =
    root !== undefined &&
    rootSignal &&
    rootBinding &&
    sourceWidth &&
    (rootBinding.bitOffset !== undefined || rootBinding.width !== sourceWidth)
      ? observe(
          root,
          rootSignal,
          {
            ...rootBinding,
            width: sourceWidth,
            ...(packedRoot && {
              packedRange: [sourceWidth - 1, 0] as [number, number],
            }),
            bitOffset: undefined,
            sourceWidth: undefined,
          },
          packedRoot?.width,
        )
      : undefined;
  return { observations, ...(wholeRoot ? { wholeRoot } : {}) };
}
