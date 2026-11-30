// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import type { Backend } from "./backend";
import type { Metadata } from "./shared/protocol";
import { findSignal } from "./signal-lookup";
import { parseWaveTick, waveTick } from "./shared/wave-tick";
import type { UnknownFanin } from "./wave-analysis-tools";

export async function addDirectFanin(
  view: Parameters<typeof editWaveView>[0],
  group: string,
  marks: NonNullable<UnknownFanin["marks"]>,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const colors = { root: "#68c7f4", active: "#68c7f4", possible: "#efbf64", other: "#8d97a8" };
  const signals = await Promise.all(marks.map(async mark => {
    const signal = await findSignal(view.backend, mark.signal);
    if (!signal.supported) throw Error("A selected fan-in signal has an unsupported encoding.");
    return { ...signal, highlight: colors[mark.role], group };
  }));
  const times = new Map<string, string>();
  for (const mark of marks) {
    const time = parseWaveTick(mark.tick);
    if (time === undefined || time < BigInt(view.meta.start) || time > BigInt(view.meta.end)) continue;
    const key = String(time);
    if (!times.has(key) || mark.role === "root") times.set(key, colors[mark.role]);
  }
  operation.throwIfAborted();
  const markerGroup = group.length <= 96 ? group :
    group.slice(0, 76) + " … " + createHash("sha256").update(group).digest("hex").slice(0, 12);
  await view.ui("addSignals", {
    signals,
    faninGroup: group,
    faninMarkers: [...times].map(([tick, color]) => ({
      name: markerGroup + " · " + tick,
      time: waveTick(BigInt(tick)),
      color,
    })),
  });
}

export async function editWaveView(
  view: {
    backend: Backend;
    meta: Metadata;
    ui(action: string, args?: unknown): Promise<unknown>;
  },
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const tick = (name: string) => {
    const raw = args[name];
    const time = typeof raw === "string" ? parseWaveTick(raw) : undefined;
    if (time === undefined || time < BigInt(view.meta.start) || time > BigInt(view.meta.end))
      throw Error(`Specify ${name} as a tick within the open waveform.`);
    return waveTick(time);
  };
  switch (args.action) {
    case "snapshot":
      return view.ui("snapshot");
    case "add":
    case "remove":
    case "select": {
      const selectors = args.signals as string[] | undefined;
      if (!selectors?.length) throw Error("Specify the signals to change.");
      const signals = await Promise.all(
        selectors.map((name) => findSignal(view.backend, name)),
      );
      signal.throwIfAborted();
      if (signals.some((signal) => !signal.supported))
        throw Error("A selected signal has an unsupported encoding.");
      const action = {
        add: "addSignals",
        remove: "deleteSignals",
        select: "selectSignals",
      }[args.action];
      await view.ui(action, { signals, reveal: args.reveal === true });
      break;
    }
    case "window": {
      const start = tick("start");
      const end = tick("end");
      if (BigInt(start) >= BigInt(end)) throw Error("Choose a non-empty waveform window.");
      await view.ui("window", { start, end });
      break;
    }
    case "cursor":
      await view.ui("cursor", {
        time: tick("tick"),
        reveal: args.reveal === true,
      });
      break;
    case "marker":
      await view.ui("marker", {
        time: tick("tick"),
        name: args.name ?? "B",
        keepView: args.reveal !== true,
      });
      break;
    case "fit":
      await view.ui("fit");
      break;
    default:
      throw Error("Unknown waveform view action.");
  }
  return { changed: true };
}
