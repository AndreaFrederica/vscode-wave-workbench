// SPDX-License-Identifier: MPL-2.0

import { closestVerdiTransactionColor, verdiTransactionColors as colors } from "./wave-verdi-transaction-colors";
import { isDeepStrictEqual } from "node:util";
import { femtosecondsPerTick } from "./wave-time";
import { parseDecimalRatio } from "./shared/wave-tick";
import type { TransactionOverviewMode, TransactionTrackColor, TransactionTrackConditions, TransactionTrackRef, TransactionTrackText } from "./wave-virtual-stream-project";
import { isHierarchyRowMode } from "./wave-virtual-stream-project";

type Time = { start: string; end: string; cursor: string };
type Bounds = Omit<Time, "cursor">;
const header = "@verdi rc file Version 1.0";
const section = "[pabWin]";
const nativeRoot = "$trans_root";
const virtualRoot = "VirtualStreamRoot/";
type CommonConditions = Omit<TransactionTrackConditions, "track">;
type SessionTextOptions = Omit<TransactionTrackText, "limit" | "useStreamFields">;

const unescapeExpression = (value: string) => value.replace(/\\(["\\]|040)/g,
  (_, escaped: string) => escaped === "040" ? " " : escaped);

function escapeExpression(value: string) {
  if (/[\r\n\0]/.test(value)) throw Error("A Verdi transaction session expression must fit on one line.");
  // Verdi removes literal spaces from saved conditions while loading a session.
  // An octal space inside a quoted value keeps the comparison exact.
  return value.replace(/"(?:\\.|[^"\\])*"|["\\]/g, token =>
    token.replace(/["\\ ]/g, character => character === " " ? "\\040" : "\\" + character));
}

function readColor(code: string) {
  if (!/^(?:0|[1-9]\d*)$/.test(code)) throw Error("Invalid Verdi transaction color code " + code + ".");
  const number = Number(code);
  const color = number < 64 ? colors[number] : number < 67 ? colors[0] :
    number < 128 ? colors[number - 67] : undefined;
  if (!color) throw Error("Unsupported Verdi transaction color code " + code + ".");
  return color;
}

function readCommonConditions(fields: Map<string, string>): CommonConditions {
  const filter = fields.get("commonFilterExpression");
  const indexes = new Set<number>();
  for (const name of fields.keys()) {
    const index = /^commonFilterColor(?:Expr|Codes)(\d+)$/.exec(name);
    if (!index) continue;
    const number = Number(index[1]);
    if (!Number.isSafeInteger(number) || String(number) !== index[1])
      throw Error("Invalid Verdi transaction color rule index.");
    indexes.add(number);
  }
  const rules = new Map<string, TransactionTrackColor>();
  for (const index of [...indexes].sort((a, b) => a - b)) {
    const value = fields.get("commonFilterColorExpr" + index);
    const code = fields.get("commonFilterColorCodes" + index);
    if (!value || code === undefined)
      throw Error("Incomplete Verdi transaction color rule " + index + ".");
    const color = readColor(code);
    const expression = unescapeExpression(value);
    rules.delete(expression);
    rules.set(expression, { expression, color });
  }
  return {
    ...(filter && { filter: unescapeExpression(filter) }),
    ...(rules.size && { colors: [...rules.values()] }),
  };
}

function encodeCommonConditions(conditions: CommonConditions) {
  const rules = conditions.colors ?? [];
  const codes = rules.map(rule => closestVerdiTransactionColor(rule.color));
  const lines = [
    ...(conditions.filter ? ["commonFilterExpression = " + escapeExpression(conditions.filter)] : []),
    ...rules.map(({ expression }, index) => "commonFilterColorExpr" + index + " = " + escapeExpression(expression)),
    ...codes.map((code, index) => "commonFilterColorCodes" + index + " = " + code),
  ];
  const remapped = rules.some(({ color }, index) => color.toUpperCase() !== colors[codes[index]]);
  return { lines, remapped };
}

function trackPath([kind, name]: TransactionTrackRef) {
  if (kind === "virtual") return virtualRoot + name;
  if (!name.startsWith(nativeRoot + ".")) throw Error("Unsupported FSDB stream name: " + name);
  return name.replaceAll(".", "/");
}

const shortColumn = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function readPerTrackConditions(fields: Map<string, string>, tracks: TransactionTrackRef[]) {
  if (!fields.has("filterAppliedColumnNames") && !fields.has("colorAppliedColumnNames")) return;
  const conditions = new Map<string, TransactionTrackConditions>();
  const splitRows = new Map<TransactionTrackRef, Set<number>>();
  const skipped = new Set<string>();
  const paths = tracks.map(track => ({ track, path: trackPath(track) }));
  for (const kind of ["filter", "color"] as const) {
    const columns = (fields.get(kind + "AppliedColumnNames") ?? "").split(/\s+/).filter(Boolean);
    for (const column of new Set(columns)) {
      const candidates = paths.filter(({ path }) => path === column || shortColumn(path) === column);
      const prefix = (kind === "filter" ? "filterExpr_" : "filterColorExpr_") + column;
      const rows = fields.get(prefix);
      if (candidates.length !== 1 || !rows || !/^(?:\d+:)+$/.test(rows)) {
        skipped.add(column);
        continue;
      }
      const { track } = candidates[0];
      const listed = [...new Set(rows.slice(0, -1).split(":").map(Number))];
      if (listed.some(row => !Number.isSafeInteger(row)))
        throw Error("Invalid Verdi transaction display row for " + column + ".");
      for (const row of listed) {
        const ref: TransactionTrackRef = [track[0], track[1], row];
        const assigned = splitRows.get(track) ?? new Set<number>();
        assigned.add(row);
        splitRows.set(track, assigned);
        const key = JSON.stringify(ref);
        const entry = conditions.get(key) ?? { track: ref };
        if (kind === "filter") {
          const expression = fields.get(prefix + "_" + row);
          if (!expression) throw Error("Missing Verdi transaction filter for " + column + ".");
          entry.filter = unescapeExpression(expression);
        } else {
          const rules = [];
          const keyPrefix = prefix + "_" + row + "_";
          for (const [name, value] of fields) {
            if (!name.startsWith(keyPrefix)) continue;
            const index = name.slice(keyPrefix.length);
            const match = /^(\d+):(.+)$/.exec(value);
            if (!/^(?:0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index)) || !match)
              throw Error("Invalid Verdi transaction color rule for " + column + ".");
            rules.push({ index: Number(index), expression: unescapeExpression(match[2]), color: readColor(match[1]) });
          }
          if (!rules.length) throw Error("Missing Verdi transaction colors for " + column + ".");
          entry.colors = rules.sort((a, b) => a.index - b.index).map(({ index: _index, ...rule }) => rule);
        }
        conditions.set(key, entry);
      }
    }
  }
  const expanded = tracks.flatMap((track): TransactionTrackRef[] => {
    const rows = splitRows.get(track);
    if (!rows) return [track];
    if (rows.size === 1 && rows.has(0)) return [[track[0], track[1], 0]];
    return [track, ...[...rows].sort((a, b) => a - b).map(
      (row): TransactionTrackRef => [track[0], track[1], row])];
  });
  return { conditions: [...conditions.values()], skipped: [...skipped], tracks: expanded };
}

function encodePerTrackConditions(
  paths: string[], names: string[], conditions: TransactionTrackConditions[],
) {
  const filters: string[] = [];
  const colorsApplied: string[] = [];
  const lines: string[] = [];
  let remapped = false;
  for (const [index, path] of paths.entries()) {
    const group = conditions.filter(entry => entry.track && trackPath(entry.track) === path);
    const individual = group.some(entry => entry.track?.[2] !== undefined);
    const name = names[index];
    const filterRows: number[] = [];
    const colorRows: number[] = [];
    const rows = new Map<number, CommonConditions>();
    for (const entry of group) {
      if (individual && entry.track?.[2] === undefined) continue;
      if (!entry.filter && !entry.colors?.length) continue;
      if (!name || /[\s=]/.test(name))
        throw Error("Verdi per-stream conditions require column names without spaces or equals signs.");
      const row = entry.track?.[2] ?? 0;
      const existing = rows.get(row) ?? {};
      if ((entry.filter && existing.filter && entry.filter !== existing.filter) ||
          (entry.colors?.length && existing.colors?.length && !isDeepStrictEqual(entry.colors, existing.colors)))
        throw Error("Conflicting Verdi conditions for stream " + name + " at row " + (row + 1) + ".");
      rows.set(row, { filter: entry.filter ?? existing.filter,
        colors: entry.colors?.length ? entry.colors : existing.colors });
    }
    for (const [row, conditions] of rows) {
      if (conditions.filter) {
        lines.push("filterExpr_" + name + "_" + row + " = " + escapeExpression(conditions.filter));
        filterRows.push(row);
      }
      if (conditions.colors?.length) {
        for (const [index, rule] of conditions.colors.entries()) {
          const code = closestVerdiTransactionColor(rule.color);
          remapped ||= rule.color.toUpperCase() !== colors[code];
          lines.push("filterColorExpr_" + name + "_" + row + "_" + index + " = " + code + ":" + escapeExpression(rule.expression));
        }
        colorRows.push(row);
      }
    }
    if (filterRows.length) {
      lines.push("filterExpr_" + name + " = " + filterRows.sort((a, b) => a - b).join(":") + ":");
      filters.push(name);
    }
    if (colorRows.length) {
      lines.push("filterColorExpr_" + name + " = " + colorRows.sort((a, b) => a - b).join(":") + ":");
      colorsApplied.push(name);
    }
  }
  if (filters.length) lines.push("filterAppliedColumnNames = " + filters.join(" ") + " ");
  if (colorsApplied.length) lines.push("colorAppliedColumnNames = " + colorsApplied.join(" ") + " ");
  return { lines, remapped };
}

export function readVerdiTransactionSession(text: string) {
  const lines = text.replace(/\\\r?\n/g, "").trim().split(/\r?\n/);
  if (lines[0] !== header || !lines.includes(section))
    throw Error("Select a Verdi transaction analyzer session (.rc).");
  const fields = new Map<string, string>();
  const streams = new Map<number, TransactionTrackRef>();
  const keys = new Set<string>();
  for (const line of lines.slice(lines.indexOf(section) + 1)) {
    if (line.trim().startsWith("[")) break;
    const match = /^\s*([^\s=]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, name, value] = match;
    const index = /^stream([1-9]\d*)$/.exec(name);
    if (!index) {
      fields.set(name, value);
      continue;
    }
    const order = Number(index[1]);
    if (!Number.isSafeInteger(order) || streams.has(order))
      throw Error("Invalid Verdi transaction stream index.");
    let ref: TransactionTrackRef;
    if (value.startsWith(virtualRoot) && value.length > virtualRoot.length) {
      ref = ["virtual", value.slice(virtualRoot.length)];
    } else if (value.startsWith(nativeRoot + "/") && value.length > nativeRoot.length + 1) {
      ref = ["native", value.replaceAll("/", ".")];
    } else {
      throw Error("Unsupported Verdi transaction stream: " + value);
    }
    const key = JSON.stringify(ref);
    if (keys.has(key)) throw Error("Duplicate Verdi transaction stream: " + value);
    keys.add(key);
    streams.set(order, ref);
  }
  const recording = fields.get("fsdb");
  if (!recording || !/\.fsdb$/i.test(recording) || recording.includes("\0"))
    throw Error("The Verdi session does not name an FSDB recording.");
  const tracks = [...streams].sort(([a], [b]) => a - b).map(([, ref]) => ref);
  const overviewMode = fields.get("waveWorkbenchOverviewMode");
  if (overviewMode !== undefined && overviewMode !== "transaction-start" && overviewMode !== "interval-occupancy")
    throw Error("Invalid Workbench transaction overview mode.");
  const parsedOverviewMode = overviewMode as TransactionOverviewMode | undefined;
  const textOptions: SessionTextOptions = {
    names: fields.get("pabDisplayAttrName") === "On",
    detail: fields.get("pabDetailTransactionInfo") === "On",
    streams: tracks.flatMap(([kind, name]): SessionTextOptions["streams"] => {
      const names = fields.get(trackPath([kind, name]))?.split(":").filter(Boolean);
      return names?.length ? [{ stream: [kind, name], fields: [...new Set(names)] }] : [];
    }),
  };
  return {
    recording,
    tracks,
    ...(parsedOverviewMode && { overviewMode: parsedOverviewMode }),
    conditions: readCommonConditions(fields),
    perTrack: readPerTrackConditions(fields, tracks),
    fullStreamNames: fields.get("pabFullStreamName") === "On",
    text: textOptions,
    fields,
  };
}

export function verdiTransactionTime(fields: Map<string, string>, scale: string, bounds: Bounds) {
  const values = ["drawVisibleStartTime", "drawVisibleEndTime", "drawCursorTime"];
  if (values.every(name => !fields.has(name))) return;
  const unit = fields.get("timeScaleUnit");
  const multiplier = parseDecimalRatio(fields.get("timeMultiplier") ?? "1");
  if (unit === undefined || !/^[munpf]?s?$/.test(unit) || !multiplier?.[0])
    throw Error("Unsupported Verdi transaction session time unit or multiplier.");
  const unitFs = femtosecondsPerTick("1" + unit.replace(/s$/, "") + "s");
  const tickFs = femtosecondsPerTick(scale);
  const [factor, divisor] = multiplier;
  const low = BigInt(bounds.start);
  const high = BigInt(bounds.end);
  function ticks(name: string, rounding: "down" | "up" | "nearest") {
    const value = fields.get(name);
    if (value === undefined) return;
    const negative = value.startsWith("-");
    const decimal = parseDecimalRatio(negative ? value.slice(1) : value);
    if (!decimal) throw Error("Invalid Verdi transaction time: " + value);
    const numerator = decimal[0] * factor * unitFs * (negative ? -1n : 1n);
    const denominator = decimal[1] * divisor * tickFs;
    if (numerator <= low * denominator) return low;
    if (numerator >= high * denominator) return high;
    if (rounding === "nearest") return (numerator + denominator / 2n) / denominator;
    return rounding === "up" ? (numerator + denominator - 1n) / denominator : numerator / denominator;
  }
  const start = ticks(values[0], "down");
  const end = ticks(values[1], "up");
  const cursor = ticks(values[2], "nearest");
  if ((start === undefined) !== (end === undefined))
    throw Error("The Verdi session has an incomplete transaction range.");
  const range = start !== undefined && end !== undefined && start < end ?
    { start: String(start), end: String(end) } : undefined;
  return {
    range,
    cursor: cursor === undefined ? range?.start : String(cursor),
    rangeOutsideRecording: start !== undefined && !range,
  };
}

export function writeVerdiTransactionSession(
  recording: string, tracks: TransactionTrackRef[], time: Time, scale: string, conditions: CommonConditions = {},
  perTrack?: TransactionTrackConditions[], fullStreamNames = false, textOptions?: SessionTextOptions,
  overviewMode?: TransactionOverviewMode,
) {
  if (perTrack?.some(entry => isHierarchyRowMode(entry.track?.[3]) && (entry.filter || entry.colors?.length)))
    throw Error("Save hierarchy row conditions in the waveform project. Verdi session row numbers depend on its hierarchy layout.");
  const tickFs = femtosecondsPerTick(scale);
  const ns = (tick: string) => {
    const fs = BigInt(tick) * tickFs;
    return String(fs / 1000000n) + "." + String(fs % 1000000n).padStart(6, "0");
  };
  const paths = [...new Set(tracks.map(trackPath))];
  if ([recording, ...paths].some(value => /[\r\n\0]/.test(value)))
    throw Error("The Verdi session contains an invalid recording path or stream name.");
  const common = perTrack ? { lines: [], remapped: false } : encodeCommonConditions(conditions);
  const shortNames = paths.map(shortColumn);
  const requiresFullNames = !!perTrack?.some(entry => entry.filter || entry.colors?.length) &&
    new Set(shortNames).size !== shortNames.length;
  const useFullNames = fullStreamNames || requiresFullNames;
  const individual = perTrack && encodePerTrackConditions(paths, useFullNames ? paths : shortNames, perTrack);
  const textByStream = new Map(textOptions?.streams.map(({ stream, fields }) => [trackPath(stream), fields]));
  let skippedText = false;
  const text = [
    header, section,
    "viewport = 0 25 900 175",
    "fsdb = " + recording,
    ...(overviewMode ? ["waveWorkbenchOverviewMode = " + overviewMode] : []),
    "SelectRow = -1",
    "SelectRadix = 0",
    "commonStreamRowHeight = 32",
    ...common.lines,
    "UTBDisplayType = true",
    ...paths.flatMap((stream, i) => {
      const lines = ["stream" + (i + 1) + " = " + stream];
      const fields = textByStream.get(stream);
      if (fields?.length) {
        if (/[\s=]/.test(stream) || fields.some(field => !field || /[:\r\n\0]/.test(field) || field.trim() !== field))
          skippedText = true;
        else lines.push(stream + " = " + fields.join(":"));
      }
      return lines;
    }),
    "drawOffsetHeight = 0",
    "drawOffsetWidth = 0",
    "drawTimeZoomScale = 1.000000",
    "drawChannelZoomScale = 96.000000",
    "drawVisibleStartTime = " + ns(time.start),
    "drawVisibleEndTime = " + ns(time.end),
    "timeScaleUnit = n",
    "timeMultiplier = 1.000000",
    "drawCursorTime = " + ns(time.cursor),
    ...(individual ? individual.lines : []),
    ...(useFullNames ? ["pabFullStreamName = On"] : []),
    ...(textOptions?.detail ? ["pabDetailTransactionInfo = On"] : []),
    ...(textOptions?.names ? ["pabDisplayAttrName = On"] : []),
    "pabShowGloablDrawArea = On",
    "pabDetailsTableArea = On",
    "pabHierTreeArea = On",
    "",
  ].join("\n");
  return {
    text,
    remappedColors: common.remapped || !!individual && individual.remapped,
    perTrackNames: individual?.lines.length ? (useFullNames ? "full" : "short") : undefined,
    expandedStreamNames: requiresFullNames && !fullStreamNames,
    skippedText,
  };
}
