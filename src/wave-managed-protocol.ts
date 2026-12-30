// SPDX-License-Identifier: MPL-2.0

import { femtosecondsPerTick } from "./wave-time";

export const colors = {
  red: "#f45555",
  green: "#55b96a",
  blue: "#5286e5",
  orange: "#e99640",
  yellow: "#dbc742",
  purple: "#aa78ce",
};
export const units = ["s", "ms", "us", "ns", "ps", "fs"] as const;
export const ids = ["a", "b"] as const;
export type Point = { time: string; unit: string };
export type SignalRequest = {
  path: string;
  color?: keyof typeof colors;
  group?: string;
  format?: string;
  source?: string;
};
export type MarkerRequest = Point & {
  label?: string;
  color?: keyof typeof colors;
};
export interface Desired {
  signals?: SignalRequest[];
  cursor?: Point;
  viewport?: { from: string; to: string; unit: string };
  markers?: MarkerRequest[];
  diff?: { source_a?: string; source_b?: string; first_divergence?: Point };
}
export interface ManagedWaveAnnotation {
  id: string;
  timestamp: string;
  markdown: string;
  confidence?: string;
  evidence?: string[];
}

const expectedTime = {
  time: "integer digits, optionally with a unit suffix ('1523400' or '1523400ps')",
  unit: "one of s, ms, us, ns, ps, fs (default 'ps')",
};
const timeExample = { time: "1523400", unit: "ps" };

export class ManagedViewInputError extends Error {
  constructor(
    readonly parameter: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
  reply() {
    return {
      status: "error",
      error_type: "invalid_argument",
      error: this.message,
      parameter: this.parameter,
      ...this.details,
    };
  }
}

function invalid(
  parameter: string,
  message: string,
  details?: Record<string, unknown>,
): never {
  throw new ManagedViewInputError(parameter, message, details);
}

function object(
  raw: unknown,
  parameter: string,
  keys: readonly string[],
  what = parameter,
) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    invalid(parameter, `${what} must be an object.`);
  const value = raw as Record<string, unknown>;
  for (const name of Object.keys(value)) {
    if (keys.includes(name)) continue;
    const suggestion = keys.find(
      (key) => name.startsWith(key) || key.startsWith(name),
    );
    invalid(
      parameter,
      `${what} has unknown field '${name}'; allowed fields: ${keys.join(", ")}`,
      suggestion ? { did_you_mean: suggestion } : undefined,
    );
  }
  return value;
}

function array(raw: unknown, parameter: string, max: number): unknown[] {
  if (!Array.isArray(raw) || raw.length > max)
    invalid(
      parameter,
      `${parameter} must be a list with at most ${max} items.`,
    );
  return raw;
}

function text(
  raw: unknown,
  parameter: string,
  field = parameter,
  maximum = 32768,
) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > maximum)
    invalid(
      parameter,
      `${field} must be a nonempty string of at most ${maximum} characters.`,
    );
  return raw;
}

function choice<T extends string>(
  raw: unknown,
  parameter: string,
  field: string,
  allowed: readonly T[],
): T {
  if (typeof raw !== "string" || !allowed.includes(raw as T))
    invalid(parameter, `${field} must be one of ${allowed.join(", ")}.`);
  return raw as T;
}

function optionalUnit(raw: unknown, parameter: string) {
  return raw == null
    ? undefined
    : choice(
        String(raw).trim().toLowerCase(),
        parameter,
        `${parameter}.unit`,
        units,
      );
}

function parseTime(
  raw: unknown,
  parameter: string,
  what: string,
  unit?: string,
  fractional = false,
): Point {
  const details = { expected: expectedTime, example: timeExample };
  if (
    typeof raw !== "string" &&
    (typeof raw !== "number" || !Number.isSafeInteger(raw))
  )
    invalid(
      parameter,
      `${what} requires digits and an optional physical time unit.`,
      details,
    );
  const pattern = fractional
    ? /^(\d{0,24}\.\d{1,24}|\d{1,32})\s*([a-zA-Z]+)?$/
    : /^(\d{1,32})\s*([a-zA-Z]+)?$/;
  const parts = pattern.exec(String(raw).trim());
  if (!parts)
    invalid(
      parameter,
      `${what} requires digits and an optional physical time unit.`,
      details,
    );
  const [, quantity, suffix] = parts;
  const physical = optionalUnit(suffix, parameter);
  if (unit && physical && unit !== physical)
    invalid(
      parameter,
      `${what} '${raw}' carries unit '${physical}' but the declared unit is '${unit}'.`,
      details,
    );
  const selected = unit ?? physical ?? "ps";
  if (!quantity.includes(".")) return { time: quantity, unit: selected };
  const [whole, decimals] = quantity.split(".");
  const femtoseconds =
    BigInt(whole + decimals) * femtosecondsPerTick("1" + selected);
  return {
    time: String(nearestTick(femtoseconds, 10n ** BigInt(decimals.length))),
    unit: "fs",
  };
}

export function pointTime(point: Point) {
  return BigInt(point.time) * femtosecondsPerTick("1" + point.unit);
}

export function nearestTick(time: bigint, scale: bigint) {
  const tick = time / scale;
  const twice = 2n * (time % scale);
  return twice > scale || (twice === scale && tick % 2n === 1n)
    ? tick + 1n
    : tick;
}

const signalFormats = ["hex", "bin", "dec", "signed", "ascii", "oct"];
const colorNames = Object.keys(colors) as (keyof typeof colors)[];

export function managedOpenArgs(args: Record<string, unknown>) {
  const paths = array(args.fst_paths, "fst_paths", 2).map((value) =>
    text(value, "fst_paths"),
  );
  if (!paths.length)
    invalid(
      "fst_paths",
      "Provide one waveform path, or at most two for a comparison.",
    );
  const labels =
    args.labels == null
      ? undefined
      : array(args.labels, "labels", 2).map((value) => {
          if (typeof value !== "string" || value.length > 120)
            invalid(
              "labels",
              "Each label must be a string of at most 120 characters.",
            );
          return value;
        });
  if (labels?.length && labels.length !== paths.length)
    invalid("labels", "Provide one label per waveform.");
  return { paths, labels };
}

export function validateManagedTool(
  name: string,
  args: Record<string, unknown>,
) {
  const updateFields = [
    "signals",
    "cursor",
    "viewport",
    "markers",
    "annotation",
  ];
  if (name === "open_wave_view")
    object(
      args,
      "fst_paths",
      ["fst_paths", "labels", "diff", ...updateFields],
      "open_wave_view",
    );
  if (name === "update_wave_view")
    object(args, "view_id", ["view_id", ...updateFields], "update_wave_view");
  if (name === "get_view_state")
    object(args, "view_id", ["view_id"], "get_view_state");
  if (name === "list_wave_views")
    object(args, "arguments", [], "list_wave_views");
  if (name === "close_wave_view") {
    object(args, "view_id", ["view_id", "all_views"], "close_wave_view");
    if (args.all_views != null && typeof args.all_views !== "boolean")
      invalid("all_views", "all_views must be a boolean.");
    if (args.all_views === true) return;
  }
  if (
    ["update_wave_view", "get_view_state", "close_wave_view"].includes(name)
  ) {
    if (name === "close_wave_view" && !args.view_id)
      invalid("view_id", "Provide view_id, or set all_views=true.");
    text(args.view_id, "view_id", "view_id", 128);
  }
}

export function managedFragment(
  args: Record<string, unknown>,
  count: number,
  fromHttp = false,
) {
  if (fromHttp)
    object(
      args,
      "arguments",
      ["signals", "cursor", "viewport", "markers", "diff", "annotations"],
      "View-state body",
    );
  const fragment: Desired = {};
  if (args.signals != null) {
    fragment.signals = array(args.signals, "signals", 256).map((raw, index) => {
      const what = `signals[${index}]`;
      const item = object(raw, what, [
        "path",
        "color",
        "group",
        "format",
        "source",
      ]);
      const path = text(item.path, what, `${what}.path`);
      const color =
        item.color == null
          ? undefined
          : choice(item.color, what, `${what}.color`, colorNames);
      const format =
        item.format == null
          ? undefined
          : choice(item.format, what, `${what}.format`, signalFormats);
      const source =
        item.source == null
          ? undefined
          : choice(item.source, what, `${what}.source`, ids.slice(0, count));
      const group =
        item.group == null || item.group === ""
          ? undefined
          : text(item.group, what, `${what}.group`, 120);
      return { path, color, format, source, group };
    });
  }
  if (args.cursor != null) {
    const item = object(args.cursor, "cursor", ["time", "unit"]);
    fragment.cursor = parseTime(
      item.time,
      "cursor",
      "cursor.time",
      optionalUnit(item.unit, "cursor"),
    );
  }
  if (args.viewport != null) {
    const item = object(args.viewport, "viewport", ["from", "to", "unit"]);
    const unit = optionalUnit(item.unit, "viewport");
    const from = parseTime(item.from, "viewport", "viewport.from", unit);
    const to = parseTime(item.to, "viewport", "viewport.to", unit);
    if (from.unit !== to.unit)
      invalid(
        "viewport",
        "viewport.from/to carry different units; declare one viewport.unit.",
      );
    if (pointTime(from) >= pointTime(to))
      invalid("viewport", "View window start must precede the end.");
    fragment.viewport = { from: from.time, to: to.time, unit: from.unit };
  }
  if (args.markers != null) {
    fragment.markers = array(args.markers, "markers", 128).map((raw, index) => {
      const what = `markers[${index}]`;
      const item = object(raw, what, ["time", "unit", "label", "color"]);
      const point = parseTime(
        item.time,
        what,
        `${what}.time`,
        optionalUnit(item.unit, what),
      );
      const label =
        item.label == null
          ? undefined
          : text(item.label, what, `${what}.label`, 120);
      const color =
        item.color == null
          ? undefined
          : choice(item.color, what, `${what}.color`, colorNames);
      return { ...point, label, color };
    });
  }
  if (args.diff != null) {
    const item = object(args.diff, "diff", [
      "source_a",
      "source_b",
      "first_divergence",
    ]);
    const source_a =
      item.source_a == null
        ? undefined
        : choice(item.source_a, "diff", "diff.source_a", ids);
    const source_b =
      item.source_b == null
        ? undefined
        : choice(item.source_b, "diff", "diff.source_b", ids);
    if (source_a && source_a === source_b)
      invalid(
        "diff",
        "Diff presentation requires two different waveform sources.",
      );
    const raw =
      item.first_divergence == null
        ? undefined
        : object(
            item.first_divergence,
            "diff",
            ["time", "unit", "time_units"],
            "diff.first_divergence",
          );
    const first_divergence =
      raw &&
      parseTime(
        raw.time,
        "diff",
        "diff.first_divergence.time",
        optionalUnit(raw.unit, "diff"),
        true,
      );
    fragment.diff = { source_a, source_b, first_divergence };
  }
  const annotationValues = fromHttp
    ? args.annotations == null
      ? []
      : array(args.annotations, "annotation", 128)
    : args.annotation == null
      ? []
      : [args.annotation];
  const annotations = annotationValues.map((raw) => {
    const item = object(raw, "annotation", [
      "markdown",
      "id",
      "timestamp",
      "confidence",
      "evidence",
    ]);
    const markdown = text(item.markdown, "annotation", "annotation.markdown");
    const id =
      item.id == null
        ? undefined
        : text(item.id, "annotation", "annotation.id", 120);
    const timestamp =
      item.timestamp == null
        ? undefined
        : text(item.timestamp, "annotation", "annotation.timestamp", 120);
    const confidence =
      item.confidence == null
        ? undefined
        : choice(item.confidence, "annotation", "annotation.confidence", [
            "high",
            "medium",
            "low",
          ]);
    const evidence =
      item.evidence == null
        ? undefined
        : array(item.evidence, "annotation", 32).map((value) =>
            text(value, "annotation", "annotation.evidence", 1024),
          );
    return { id, timestamp, markdown, confidence, evidence };
  });
  return { fragment, annotations };
}

export function initialViewerActual() {
  return {
    applied_revision: 0,
    cursor: null as unknown,
    viewport: null as unknown,
    selected_signals: [] as string[],
    displayed_signals: [] as string[],
    user_dirty: false,
    updated_at: null as string | null,
    page_ready: false,
    page_error: null as string | null,
  };
}

export function viewerActualPatch(
  value: Record<string, unknown>,
  revision: number,
) {
  const out: Partial<ReturnType<typeof initialViewerActual>> = {};
  if (
    typeof value.applied_revision === "number" &&
    Number.isSafeInteger(value.applied_revision) &&
    value.applied_revision >= 0 &&
    value.applied_revision <= revision
  )
    out.applied_revision = value.applied_revision;
  for (const name of ["cursor", "viewport"] as const) {
    const entry = value[name];
    if (entry === null) out[name] = null;
    else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const point = entry as Record<string, unknown>;
      const keys =
        name === "cursor" ? ["time", "unit"] : ["from", "to", "unit"];
      const fields = keys.filter(
        (key) => typeof point[key] === "string" && point[key].length <= 64,
      );
      if (fields.length === keys.length)
        out[name] = Object.fromEntries(fields.map((key) => [key, point[key]]));
    }
  }
  for (const name of ["selected_signals", "displayed_signals"] as const) {
    const paths = value[name];
    if (
      Array.isArray(paths) &&
      paths.length <= 256 &&
      paths.every((path) => typeof path === "string" && path.length <= 4096)
    )
      out[name] = paths;
  }
  for (const name of ["user_dirty", "page_ready"] as const)
    if (typeof value[name] === "boolean") out[name] = value[name];
  if (value.page_error === null) out.page_error = null;
  else if (
    typeof value.page_error === "string" &&
    value.page_error.length <= 4096
  )
    out.page_error = value.page_error;
  return { ...out, updated_at: new Date().toISOString() };
}
