// SPDX-License-Identifier: MPL-2.0

import type { Signal } from "./shared/protocol";

const variableTypes = [
  "event",
  "integer",
  "parameter",
  "real",
  "real_parameter",
  "reg",
  "supply0",
  "supply1",
  "time",
  "tri",
  "triand",
  "trior",
  "trireg",
  "tri0",
  "tri1",
  "wand",
  "wire",
  "wor",
  "port",
  "sparray",
  "realtime",
  "string",
  "bit",
  "logic",
  "int",
  "shortint",
  "longint",
  "byte",
  "enum",
  "shortreal",
];
const directions = [
  "implicit",
  "input",
  "output",
  "inout",
  "buffer",
  "linkage",
];
const registerTypes = new Set([
  "reg",
  "trireg",
  "logic",
  "bit",
  "integer",
  "int",
  "shortint",
  "longint",
  "byte",
]);
const parameters = new Set(["parameter", "real_parameter"]);
const nonVectors = new Set([
  "real",
  "real_parameter",
  "realtime",
  "shortreal",
  "string",
  "event",
]);
export const signalCategoryOrder: Record<string, number> = {
  Port: 0,
  "Internal-register": 1,
  "Internal-wire": 2,
  Parameter: 3,
};
const basename = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const join = (scope: string, name: string) =>
  scope ? `${scope}.${name}` : name;

export function fstSignal(
  signal: Signal,
  declaration?: [number, number, (string | null)?],
) {
  const rawName = declaration?.[2] ?? signal.name;
  const range = /^(.*?)\s*\[(\d+):(\d+)\]\s*$/.exec(rawName);
  const name = range?.[1] ?? rawName;
  const varType = declaration
    ? (variableTypes[declaration[0]] ?? String(declaration[0]))
    : signal.real
      ? "real"
      : "wire";
  const direction = declaration
    ? (directions[declaration[1]] ?? String(declaration[1]))
    : "implicit";
  const type = parameters.has(varType)
    ? "Parameter"
    : direction !== "implicit" && directions.includes(direction)
      ? "Port"
      : registerTypes.has(varType)
        ? "Internal-register"
        : "Internal-wire";
  return {
    row: {
      name,
      full_path: join(signal.scope, name),
      scope: signal.scope,
      width: signal.width,
      type,
      var_type: varType,
      direction,
    },
    range: range ? [Number(range[2]), Number(range[3])] : undefined,
  };
}
export type FstSignal = ReturnType<typeof fstSignal>;
type FstRow = FstSignal["row"];
const selectPattern = /^(.*?\S)\s*\[\s*(\d+)\s*(?:(:|\+:|-:)\s*(\d+)\s*)?\]$/;

function splitElements(rows: FstRow[], underscore: boolean) {
  const groups = new Map<
    string,
    { index: number; row: FstRow; style: string }[]
  >();
  const others: FstRow[] = [];
  for (const row of rows) {
    const bracket = /^(.+?)\s*\[(\d+)\]\s*$/.exec(row.name);
    const split =
      bracket ?? (underscore ? /^(.*?)_(\d+)$/.exec(row.name) : null);
    if (!split) {
      others.push(row);
      continue;
    }
    const list = groups.get(split[1]) ?? [];
    list.push({
      index: Number(split[2]),
      row,
      style: bracket ? "bracket" : "underscore",
    });
    groups.set(split[1], list);
  }
  return { others, groups };
}

export function aggregateSignals(
  rows: FstRow[],
  underscore: boolean,
  rtlWidth: (path: string) => number | undefined,
) {
  const { others, groups } = splitElements(rows, underscore);
  const merged: (FstRow & Record<string, unknown>)[] = [...others];
  for (const [base, elements] of groups) {
    const sorted = elements.slice().sort((a, b) => a.index - b.index);
    const [{ index: lo, row, style }] = sorted;
    const hi = sorted.at(-1)!.index;
    if (sorted.length === 1) {
      merged.push({
        ...row,
        ...(style === "bracket" && lo === 0 && { maybe_scalar: true }),
      });
      continue;
    }
    const full_path = join(row.scope, base);
    const span = hi - lo + 1;
    const uniform = sorted.every(
      ({ row: element }) => element.width === row.width,
    );
    const width = uniform
      ? row.width > 1
        ? row.width * sorted.length
        : span
      : sorted.reduce((sum, { row }) => sum + row.width, 0);
    const rtl_width = rtlWidth(full_path);
    const width_matches_rtl =
      rtl_width === width || (uniform && rtl_width === row.width);
    merged.push({
      ...row,
      name: `${base}[${hi}:${lo}]`,
      full_path,
      width,
      element_count: sorted.length,
      split_style: style,
      ...(!uniform && { uneven_elements: true }),
      ...(span !== sorted.length && {
        sparse: true,
        present_bits: sorted.map(({ index }) => index),
        note: "non-contiguous bit indices; width is the nominal [hi:lo] span, only present_bits actually exist",
      }),
      ...(rtl_width && {
        rtl_width,
        width_matches_rtl,
        ...(!width_matches_rtl && {
          width_discrepancy: `FST total=${width} (${sorted.length}x${row.width}-bit) vs RTL declared=${rtl_width}; keeping FST width`,
        }),
      }),
    });
  }
  return merged;
}

export function signalMetadata(
  signals: ReadonlyMap<string, FstSignal>,
  path: string,
) {
  const direct = signals.get(path);
  if (direct) return { ...direct.row, msb: direct.row.width - 1, lsb: 0 };
  const select = selectPattern.exec(path);
  const base = select && signals.get(select[1]);
  if (base && select && !nonVectors.has(base.row.var_type)) {
    const [, , start, operator, end] = select;
    const a = Number(start);
    const size = Number(end);
    const b =
      operator === ":"
        ? size
        : operator === "+:"
          ? a + size - 1
          : operator === "-:"
            ? a - size + 1
            : a;
    if (size < 1 && (operator === "+:" || operator === "-:")) return;
    const hi =
      base.range &&
      Math.abs(base.range[0] - base.range[1]) + 1 === base.row.width
        ? Math.max(...base.range)
        : base.row.width - 1;
    const lo =
      base.range &&
      Math.abs(base.range[0] - base.range[1]) + 1 === base.row.width
        ? Math.min(...base.range)
        : 0;
    if (Math.min(a, b) < lo || Math.max(a, b) > hi) return;
    return {
      ...base.row,
      name: basename(path),
      full_path: path,
      width: Math.abs(a - b) + 1,
      select_of: base.row.full_path,
    };
  }
  if (select && select[3] !== ":") return;
  const baseName = basename(select?.[1] ?? path);
  const { groups } = splitElements(
    Array.from(signals.values(), ({ row }) => row),
    false,
  );
  const elements = groups
    .get(baseName)
    ?.filter(
      ({ index }) =>
        !select ||
        (index >= Math.min(Number(select[2]), Number(select[4])) &&
          index <= Math.max(Number(select[2]), Number(select[4]))),
    )
    .sort((a, b) => b.index - a.index);
  if (!elements?.length) return;
  const width = elements.reduce((sum, { row }) => sum + row.width, 0);
  return {
    ...elements[0].row,
    width,
    msb: width - 1,
    lsb: 0,
    aggregated_from: elements.length,
  };
}
