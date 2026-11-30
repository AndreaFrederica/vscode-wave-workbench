// SPDX-License-Identifier: MPL-2.0

import type { Viewer } from "./viewer";
import type { ClipContext, WaveClip } from "./shared/protocol";
import { findSignal } from "./signal-lookup";
import * as WaveSignal from "./shared/signals";
import { realValue } from "./shared/analog";
import { scaleHertz } from "./shared/time";
import { cursorRange } from "./shared/wave-tick";

export const clipFormats = ["png", "csv", "json", "vcd"] as const;
export type ClipFormat = (typeof clipFormats)[number];
export const ranges = ["view", "cursors", "explicit"] as const;
type ClipRange = (typeof ranges)[number];
export interface ClipOptions {
  range?: ClipRange;
  start?: string;
  end?: string;
  signals?: string[];
  limit?: number;
  eventMode?: "stable" | "ordered";
}

export function collectClip(
  viewer: Viewer,
  options: ClipOptions,
  inline: boolean,
  context?: ClipContext,
) {
  const source = {
    backend: viewer.backend,
    meta: viewer.meta,
    filename: viewer.uri.fsPath,
  };
  return (context ? Promise.resolve(context) : viewer.ui("clipContext")).then(
    (view: ClipContext) => readClip(source, view, options, inline),
  );
}

export async function readClip(
  source: {
    backend: Viewer["backend"];
    meta: Viewer["meta"];
    filename: string;
  },
  view: ClipContext,
  options: ClipOptions,
  inline: boolean,
): Promise<WaveClip> {
  const range =
    options.range ??
    (options.start !== undefined || options.end !== undefined
      ? "explicit"
      : "view");
  if (!ranges.includes(range)) throw Error("Invalid clip range");
  if (
    range !== "explicit" &&
    (options.start !== undefined || options.end !== undefined)
  )
    throw Error("start and end require an explicit range");

  let start = BigInt(view.start);
  let end = BigInt(view.end);
  if (range === "cursors") {
    if (view.cursorB === null) throw Error("Set both A and B cursors first");
    const [first, last] = cursorRange(view.cursorA, view.cursorB);
    start = BigInt(first);
    end = BigInt(last);
  } else if (range === "explicit") {
    if (!/^\d+$/.test(options.start ?? "") || !/^\d+$/.test(options.end ?? ""))
      throw Error("Specify start and end as integer dump ticks");
    start = BigInt(options.start!);
    end = BigInt(options.end!);
  }
  if (
    start >= end ||
    start < BigInt(source.meta.start) ||
    end > BigInt(source.meta.end)
  )
    throw Error("Choose a non-empty range within the waveform time bounds");

  const count = options.signals?.length ?? view.selected.length;
  if (count < 1 || count > 64) throw Error("Choose 1–64 signals to clip");
  const signals = options.signals
    ? await Promise.all(
        options.signals.map(async (name) => {
          const signal = await findSignal(source.backend, name);
          return WaveSignal.findRow(view.displayed, signal) ?? signal;
        }),
      )
    : view.selected;
  const distinct = [
    ...new Map(signals.map(signal => [WaveSignal.rowKey(signal), signal])).values(),
  ];
  if (distinct.some((signal) => !signal.supported))
    throw Error("The selected signals include an unsupported encoding");

  const budget = inline ? 2400 : 64000;
  const countLimit = Math.floor(budget / distinct.length);
  const limit = Math.min(options.limit ?? (inline ? 256 : 5000), countLimit);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw Error("Invalid event limit");
  const ordered = options.eventMode === "ordered" && source.meta.supportsOrderedHistory === true;
  const firstTick = String(start);
  const blocks = await source.backend.request("query", {
    signals: [...new Set(distinct.map((signal) => signal.id))],
    start: String(start),
    end: String(end),
    limit,
    ...(ordered && { preserveSameTick: true, includeEventSequence: true }),
  });
  const traces = distinct.map((signal) => {
    const block = blocks[signal.id];
    const events: [string, string][] = [];
    const sequence = ordered ? block.eventSequence : undefined;
    const eventSequence: (number | null)[] | undefined = sequence && [];
    let initialSample = false;
    for (const [index, [time, raw]] of block.events.entries()) {
      const beforeStart = BigInt(time) < start;
      const tick = beforeStart ? firstTick : time;
      const value = WaveSignal.project(raw, signal);
      if (!ordered && events.at(-1)?.[0] === tick) events[events.length - 1][1] = value;
      else if (
        ordered ||
        (signal.definition?.op === "samples" && signal.definition.linear) ||
        events.at(-1)?.[1] !== value
      ) {
        initialSample ||= beforeStart;
        events.push([tick, value]);
        eventSequence?.push(beforeStart ? null : sequence?.[index] ?? null);
      }
    }
    if (events[0]?.[0] !== firstTick) {
      events.unshift([
        firstTick,
        signal.real ? "NaN" : "x".repeat(signal.width),
      ]);
      eventSequence?.unshift(null);
      initialSample = true;
    }
    const traceTick = signal.traceTick;
    const observation = traceTick !== undefined && BigInt(traceTick) >= start && BigInt(traceTick) <= end
      ? { tick: String(traceTick), color: signal.highlight } : undefined;
    return {
      path: [
        signal.scope,
        WaveSignal.label({ ...signal, displayName: undefined }),
      ]
        .filter(Boolean)
        .join("."),
      label: WaveSignal.label(signal),
      group: signal.group,
      width: signal.width,
      ...(signal.real
        ? {
            real: true,
            unit: signal.unit,
            ...(signal.definition?.op === "samples" && signal.definition.linear
              ? { linear: true }
              : {}),
          }
        : {}),
      decoder: signal.decoder,
      annotation: signal.annotation,
      events,
      ...(eventSequence && { eventSequence }),
      ...(ordered && initialSample && { initialSample: true as const }),
      ...(observation && { observation }),
      truncated: block.truncated,
    };
  });
  const hasSequence = traces.every(trace => trace.eventSequence?.every(
    (sequence, index) => typeof sequence === "number" || (index === 0 && trace.initialSample),
  ));
  return {
    waveform: source.filename,
    timescale: source.meta.scale,
    start: String(start),
    end: String(end),
    traces,
    eventLimitPerSignal: limit,
    truncated: traces.some((trace) => trace.truncated),
    ...(options.eventMode === "ordered" && {
      eventOrder: ordered ? hasSequence ? "recordedSequence" : "perSignal" : "stable",
    }),
    markers: view.markers.filter(
      (marker) => BigInt(marker.time) >= start && BigInt(marker.time) <= end,
    ),
  };
}

export function serializeClip(
  clip: WaveClip,
  format: Exclude<ClipFormat, "png">,
) {
  if (format === "json") return JSON.stringify(clip, null, 2) + "\n";
  if (format === "csv") {
    const hertz = scaleHertz(clip.timescale);
    const hasObservations = clip.traces.some(trace => trace.observation);
    const hasSequences = clip.traces.some(trace => trace.eventSequence);
    const mixed =
      hertz !== undefined || clip.traces.some((trace) => trace.real);
    const rows = [
      mixed
        ? "signal,tick,timescale,value,truncated,value_type,unit" +
          (hertz === undefined ? "" : ",frequency_hz")
        : "signal,tick,timescale,value_binary,truncated",
    ];
    if (hasSequences) rows[0] += ",event_sequence";
    if (hasObservations) rows[0] += ",waveform_group,observation_tick";
    const csvField = (value: string) => '"' + value.replaceAll('"', '""') + '"';
    for (const trace of clip.traces) {
      for (const [index, [time, value]] of trace.events.entries())
        rows.push(
          [
            csvField(trace.path),
            time,
            csvField(clip.timescale),
            csvField(value),
            String(trace.truncated),
            ...(mixed
              ? [trace.real ? "real" : "digital", csvField(trace.unit ?? "")]
              : []),
            ...(hertz === undefined ? [] : [String(Number(time) * hertz)]),
            ...(hasSequences ? [trace.eventSequence?.[index] ?? ""] : []),
            ...(hasObservations ? [csvField(trace.group ?? ""), trace.observation?.tick ?? ""] : []),
          ].join(","),
        );
    }
    return rows.join("\n") + "\n";
  }

  // VCD uses offset timestamps and stable ASCII references. Comments preserve original paths.
  const scale = /^(1|10|100)\s*(s|ms|us|ns|ps|fs)$/.exec(
    clip.timescale.toLowerCase(),
  );
  if (!scale) throw Error("The source timescale cannot be represented in VCD");
  const rows = [
    `$timescale ${scale[1]} ${scale[2]} $end`,
    `$comment First tick in source: ${clip.start} $end`,
    "$scope module clip $end",
  ];
  const first = BigInt(clip.start);
  const transitions = new Map<bigint, {
    value: string;
    initial?: boolean;
    sequence?: number | null;
  }[]>();
  for (const [index, trace] of clip.traces.entries()) {
    const ref = "s" + index;
    const leaf = trace.label.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 80);
    const original = trace.path.replace(/[\r\n$]/g, "_");
    if (trace.observation) {
      const group = (trace.group ?? "").replace(/[\r\n$]/g, "_");
      rows.push(`$comment ${ref} observation at source tick ${trace.observation.tick} ${group} $end`);
    }
    rows.push(
      `$comment ${ref} = ${original} $end`,
      `$var ${trace.real ? "real 64" : "wire " + trace.width} ${ref} ${ref}_${leaf} $end`,
    );
    for (const [index, [time, value]] of trace.events.entries()) {
      const offset = BigInt(time) - first;
      if (!trace.real && !/^[01xz]+$/i.test(value))
        throw Error("Invalid digital signal value in VCD export");
      if (!transitions.has(offset)) transitions.set(offset, []);
      transitions.get(offset)!.push({
        sequence: trace.eventSequence?.[index],
        initial: index === 0 && trace.initialSample,
        value: trace.real
          ? `r${realValue(value) ?? "NaN"} ${ref}`
          : trace.width === 1
            ? value + ref
            : `b${value} ${ref}`,
      });
    }
  }
  rows.push("$upscope $end", "$enddefinitions $end");
  for (const [offset, values] of [...transitions].sort(
    ([left], [right]) => left < right ? -1 : left > right ? 1 : 0,
  )) {
    const observed = values.filter(event => !event.initial);
    if (observed.every(event => typeof event.sequence === "number"))
      observed.sort((left, right) => left.sequence! - right.sequence!);
    rows.push("#" + offset,
      ...values.filter(event => event.initial).map(event => event.value),
      ...observed.map(event => event.value));
  }
  const duration = BigInt(clip.end) - first;
  if (!transitions.has(duration)) rows.push("#" + duration);
  return rows.join("\n") + "\n";
}
