// SPDX-License-Identifier: MPL-2.0

import {
  readExecutionEvidenceBatch,
  type ObservedExecutionSignal,
} from "./rtl-execution";
import { executionSignalKey } from "./rtl-execution-probes";
import { isVcsLiveSignal } from "./rtl-live-trace";
import type { readTraceObservations } from "./rtl-trace-observations";
import {
  projectTraceSamples,
  type TraceSampleSelection,
} from "./rtl-trace-samples";

export async function recordedTraceWindow(
  filename: string,
  waveform: string,
  scale: string,
  tick: string,
  selection: TraceSampleSelection,
  operation?: AbortSignal,
) {
  const names = [...new Set(selection.signals.values())];
  const targets = names.map((name) => {
    const dot = name.lastIndexOf(".");
    return { instance: name.slice(0, dot), signal: name.slice(dot + 1) };
  });
  let watches: ReadonlyMap<string, ObservedExecutionSignal>;
  const values = new Map<string, Map<string, string>>();
  let retained = 0;
  // The seed predates time-zero callbacks. Overwrite a slot until it settles,
  // keeping every intermediate ordinal in the independent execution stream.
  await readExecutionEvidenceBatch(
    filename,
    waveform,
    scale,
    targets,
    "0",
    tick,
    0,
    operation,
    false,
    {
      register(observed) {
        watches = observed;
        for (const [index, target] of targets.entries()) {
          const watch = observed.get(executionSignalKey(target));
          if (!watch) continue;
          const name = names[index];
          if (watch.initialValue === undefined)
            throw Error(
              `Missing VPI startup value for ${name}. Rebuild the VPI probe and record again with +wave_watch.`,
            );
          values.set(name, new Map([["0", watch.initialValue.toLowerCase()]]));
        }
      },
      change(instance, signal, time, value) {
        const slots = values.get(instance + "." + signal);
        if (!slots) return;
        if (!slots.has(time)) retained += value.length + 96;
        if (retained > 64 * 1024 * 1024)
          throw Error(
            "Recorded VPI slot history exceeds the sample budget. Select an earlier tick or a smaller cone.",
          );
        slots.set(time, value.toLowerCase());
      },
    },
  );
  function watchNames() {
    return Array.from(watches.values(), ({ instance, signal }) => {
      const path = instance + "." + signal;
      if (!isVcsLiveSignal(path))
        throw Error("Invalid VCS watch path in execution recording.");
      return path;
    });
  }
  function readWindow(
    historyStart = "0",
  ): Awaited<ReturnType<typeof readTraceObservations>> {
    if (
      !/^(0|[1-9]\d{0,19})$/.test(historyStart) ||
      BigInt(historyStart) > BigInt(tick)
    )
      throw Error(
        "The recorded history must start at or before the requested tick.",
      );
    const samples = projectTraceSamples(
      selection,
      BigInt(historyStart),
      false,
      (name, visit) => {
        const slots = values.get(name);
        if (!slots) return;
        let cursor;
        for (const [time, value] of slots) {
          visit(time, value);
          cursor = value;
        }
        return cursor;
      },
    );
    return {
      tick,
      historyStart,
      historyEnd: tick,
      scale,
      automaticSearchLimited: undefined,
      ...samples,
    };
  }
  return { readWindow, watchNames };
}
