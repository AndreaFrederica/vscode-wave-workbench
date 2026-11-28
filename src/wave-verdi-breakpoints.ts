// SPDX-License-Identifier: MPL-2.0

import type { Signal } from "./shared/protocol";
import type { BreakpointEdge, SimulationBreakpoint } from "./shared/simulation-breakpoints";
import { readSimulationBreakpoints } from "./shared/simulation-breakpoints";
import {
  packedCoordinateLayouts, packedCoordinateSelectionWidth, packedCoordinatesAtOffset,
} from "./wave-compare-project";
import { timeFs } from "./wave-time";

const signalEdges = { change: "change", posedge: "rising", negedge: "falling" } as const;
const verdiEdges: Record<BreakpointEdge, keyof typeof signalEdges> = {
  change: "change", rising: "posedge", falling: "negedge",
};
const hierarchicalName = /^[a-zA-Z_][\w$]*(?:\[-?\d+\])*(?:\.[a-zA-Z_][\w$]*(?:\[-?\d+\])*)+$/;
type FindSignal = (name: string) => Promise<Signal | undefined>;
type FindDimensions = (name: string) => Promise<[number, number][] | undefined>;

function literalWords(source: string) {
  const words: string[] = [];
  for (let index = 0; index < source.length;) {
    if (/\s/.test(source[index])) {
      index++;
      continue;
    }
    const opening = source[index];
    if (opening === "{" || opening === '"') {
      const start = ++index;
      let depth = 1;
      while (index < source.length && depth) {
        const char = source[index++];
        if (char === "\\") {
          if (opening === '"') return;
          index++;
        } else if (opening === "{") {
          if (char === "{") depth++;
          if (char === "}") depth--;
        } else if (char === '"') depth = 0;
      }
      if (depth || (index < source.length && !/\s/.test(source[index]))) return;
      const word = source.slice(start, index - 1);
      if (opening === '"' && /[$\[]/.test(word)) return;
      words.push(word);
    } else {
      const start = index++;
      while (index < source.length && !/\s/.test(source[index])) index++;
      const word = source.slice(start, index);
      if (/["{};\\]/.test(word)) return;
      words.push(word);
    }
  }
  return words;
}

function readOptions(words: string[], allowed: readonly string[]) {
  const point: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (let index = 0; index < words.length; index++) {
    const option = words[index] === "-cond" ? "-condition" : words[index];
    if (!allowed.includes(option) || seen.has(option)) return;
    seen.add(option);
    switch (option) {
      case "-file":
      case "-instance":
      case "-object":
      case "-object_id":
      case "-condition": {
        const value = words[++index];
        if (!value || allowed.includes(value) || value === "-cond") return;
        point[option.slice(1)] = value;
        break;
      }
      case "-skip":
      case "-start_col":
      case "-end_col":
      case "-mindex":
      case "-moffset": {
        const count = words[++index];
        if (!/^\d+$/.test(count)) return;
        point[option.slice(1)] = Number(count);
        break;
      }
      case "-once": point.once = true; break;
      case "-repeat": point.repeat = true; break;
      case "-disable": point.enabled = false; break;
      default: return;
    }
  }
  return point;
}

function readSourceBreakpoint(record: string) {
  const words = literalWords(record);
  if (!words || words[1] !== "-line" || !/^[1-9]\d*$/.test(words[2])) return;
  const policy = readOptions(words.slice(3), [
    "-file", "-instance", "-condition", "-skip", "-once", "-disable",
    "-start_col", "-end_col", "-mindex", "-moffset", "-object", "-object_id",
  ]);
  if (!policy) return;
  const { start_col, end_col, mindex, moffset, object, object_id, ...options } = policy;
  try {
    return readSimulationBreakpoints([{
      enabled: true, kind: "source", line: Number(words[2]), ...options,
      ...(start_col === undefined && end_col === undefined ? {} : { columns: [start_col, end_col] }),
      ...(mindex === undefined && moffset === undefined ? {} : { macro: { index: mindex, offset: moffset } }),
      ...(object === undefined ? {} : { objectPath: object }),
      ...(object_id === undefined ? {} : { objectId: object_id }),
    }])[0];
  } catch {
    return undefined;
  }
}

function bracedWord(value: string) {
  const escaped = "{" + value + "}";
  if (literalWords(escaped)?.[0] !== value)
    throw Error("Verdi breakpoint export cannot represent a source argument.");
  return escaped;
}

function serializedWord(value: string) {
  return /^[\w./:+-]+$/.test(value) ? value : bracedWord(value);
}

function recordedRange(signal: Signal | undefined) {
  if (!signal?.supported || signal.real || signal.bitOffset !== undefined) return;
  const suffix = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(signal.name);
  const range = signal.packedRange ?? (suffix ? [Number(suffix[1]), Number(suffix[2])] : undefined);
  if (!range || !range.every(Number.isSafeInteger)) return;
  if (Math.abs(range[0] - range[1]) + 1 === signal.width) return range;
}

function packedPath(base: string, indices: number[]) {
  return base + indices.map(index => "[" + index + "]").join("");
}

async function recordedPackedSelection(
  base: string, coordinates: number[], dimensions: [number, number][], findSignal: FindSignal,
) {
  if (!coordinates.length || coordinates.length > dimensions.length) return;
  const fullPoint = [...coordinates, ...dimensions.slice(coordinates.length).map(([, right]) => right)];
  const layouts = packedCoordinateLayouts(dimensions, fullPoint);
  if (!layouts) return;
  for (const { prefix, width } of layouts) {
    if (prefix > coordinates.length) continue;
    const recorded = await findSignal(packedPath(base, coordinates.slice(0, prefix)));
    if (!recorded?.supported || recorded.real || recorded.bitOffset !== undefined || recorded.width !== width)
      continue;
    const range = recordedRange(recorded);
    if (prefix === dimensions.length - 1 && range &&
        (range[0] !== dimensions[prefix][0] || range[1] !== dimensions[prefix][1]))
      continue;
    return {
      bitOffset: layouts.at(-1)!.offset,
      width: packedCoordinateSelectionWidth(dimensions, coordinates.length),
    };
  }
}

async function indexedBreakpoint(value: string, findSignal: FindSignal, findDimensions?: FindDimensions) {
  const suffix = /(?:\[-?\d+\])+$/.exec(value);
  if (!suffix) return;
  const base = value.slice(0, suffix.index);
  const indices = Array.from(suffix[0].matchAll(/\[(-?\d+)\]/g), ([, index]) => Number(index));
  for (let prefix = 0; findDimensions && prefix < indices.length; prefix++) {
    const signal = packedPath(base, indices.slice(0, prefix));
    const dimensions = await findDimensions(signal);
    const coordinates = indices.slice(prefix);
    if (!dimensions || dimensions.length < 2 || coordinates.length > dimensions.length) continue;
    const range = await recordedPackedSelection(signal, coordinates, dimensions, findSignal);
    return range && { signal, bitOffset: range.bitOffset, bitWidth: range.width > 1 ? range.width : undefined };
  }
  const signal = packedPath(base, indices.slice(0, -1));
  const range = recordedRange(await findSignal(signal));
  const layout = range && packedCoordinateLayouts([range], indices.slice(-1))?.[0];
  if (layout) return { signal, bitOffset: layout.offset, bitWidth: undefined };
}

function packedSelectionCoordinates(dimensions: [number, number][], offset: number, width: number) {
  if (offset % width) return;
  for (let prefix = dimensions.length; prefix > 0; prefix--) {
    if (packedCoordinateSelectionWidth(dimensions, prefix) === width)
      return packedCoordinatesAtOffset(dimensions, offset).slice(0, prefix);
  }
}

export function breakpointTimeText(femtoseconds: string, separator = " ") {
  const value = BigInt(femtoseconds);
  for (const [unit, scale] of Object.entries({
    s: 10n ** 15n, ms: 10n ** 12n, us: 10n ** 9n, ns: 10n ** 6n, ps: 1000n, fs: 1n,
  })) {
    if (value > 0n && value % scale === 0n)
      return String(value / scale) + separator + unit;
  }
  return femtoseconds + separator + "fs";
}

export async function readVerdiBreakpoints(source: string, findSignal: FindSignal, findDimensions?: FindDimensions) {
  const items: SimulationBreakpoint[] = [];
  const skipped: { line: number; reason: string }[] = [];
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    let record = lines[index];
    while (record.endsWith("\\") && index + 1 < lines.length)
      record = record.slice(0, -1) + " " + lines[++index];
    record = record.trim();
    if (!record || record.startsWith("#")) continue;
    if (!/^stop(?:\s|$)/.test(record))
      throw Error(`Expected a Verdi breakpoint record on line ${line}.`);
    if (/^stop\s+-line(?:\s|$)/.test(record)) {
      const point = readSourceBreakpoint(record);
      if (point) items.push(point);
      else skipped.push({ line, reason: "Unsupported Verdi source breakpoint or option" });
      continue;
    }
    const words = literalWords(record);
    const kind = words?.[1]?.slice(1);
    let value = words?.[2];
    if (!words || !value || !kind || words[1] !== "-" + kind ||
        (kind !== "absolute" && kind !== "relative" && !Object.hasOwn(signalEdges, kind))) {
      skipped.push({ line, reason: "Unsupported Verdi breakpoint or option" });
      continue;
    }
    const options = readOptions(words.slice(3), [
      "-condition", "-disable", "-once", "-skip", ...(kind === "relative" ? ["-repeat"] : []),
    ]);
    if (!options) {
      skipped.push({ line, reason: "Unsupported Verdi breakpoint or option" });
      continue;
    }
    const entry = { enabled: true, ...options };
    if (kind === "absolute" || kind === "relative") {
      if (options.repeat && options.once) {
        skipped.push({ line, reason: "Verdi rejects -repeat together with -once" });
        continue;
      }
      try {
        if (!/^\d{1,24}(?:\.\d{1,24})?(?:fs|ps|ns|us|ms|s)$/i.test(value))
          throw Error();
        const physical = timeFs(value);
        if (physical.length > 40) throw Error();
        if (kind === "relative" && physical === "0") {
          skipped.push({ line, reason: "Verdi requires a positive relative breakpoint delay" });
        } else {
          items.push(readSimulationBreakpoints([{ ...entry, kind, timeFs: physical }])[0]);
        }
      } catch {
        skipped.push({ line, reason: "Time requires a nonnegative integral number of femtoseconds with an explicit unit" });
      }
      continue;
    }
    let part = /^(.*)\[(-?\d+):(-?\d+)\]$/.exec(value);
    if (part && part[2] === part[3]) {
      value = part[1] + "[" + part[2] + "]";
      part = null;
    }
    if (value.length > 4096 || !hierarchicalName.test(part ? part[1] : value)) {
      skipped.push({ line, reason: "Unsupported signal name" });
      continue;
    }
    const edge = signalEdges[kind as keyof typeof signalEdges];
    let signal = value;
    let bitOffset: number | undefined;
    let bitWidth: number | undefined;
    const direct = part ? undefined : await findSignal(value);
    if (part) {
      const left = await indexedBreakpoint(part[1] + "[" + part[2] + "]", findSignal, findDimensions);
      const right = await indexedBreakpoint(part[1] + "[" + part[3] + "]", findSignal, findDimensions);
      if (!left || !right || left.signal !== right.signal || left.bitWidth || right.bitWidth ||
          left.bitOffset <= right.bitOffset) {
        skipped.push({ line, reason: "Part-select requires an in-range, correctly ordered packed dimension" });
        continue;
      }
      signal = left.signal;
      bitOffset = right.bitOffset;
      bitWidth = left.bitOffset - right.bitOffset + 1;
    } else if (!direct && value.endsWith("]")) {
      const bit = await indexedBreakpoint(value, findSignal, findDimensions);
      if (bit) {
        ({ signal, bitOffset, bitWidth } = bit);
      } else {
        skipped.push({ line, reason: "Indexed signal requires a matching waveform declaration" });
        continue;
      }
    } else if (direct && (!direct.supported || direct.real)) {
      skipped.push({ line, reason: "Breakpoint requires a digital signal" });
      continue;
    }
    try {
      items.push(readSimulationBreakpoints([{ ...entry, kind: "signal", signal, edge, bitOffset, bitWidth,
        ...(part ? { partSelect: true } : {}) }])[0]);
    } catch {
      skipped.push({ line, reason: "Unsupported signal breakpoint policy" });
    }
  }
  return { items, skipped };
}

export async function writeVerdiBreakpoints(
  items: SimulationBreakpoint[], findSignal: FindSignal, findDimensions?: FindDimensions,
) {
  const records: string[] = [];
  for (const entry of items) {
    const state = entry.enabled ? "" : " -disable";
    const condition = entry.condition ? " -condition " + bracedWord(entry.condition) : "";
    if (entry.kind === "source") {
      records.push("stop -line " + entry.line + " -file " + serializedWord(entry.file) +
        (entry.instance ? " -instance " + serializedWord(entry.instance) : "") +
        (entry.macro ? " -mindex " + entry.macro.index + " -moffset " + entry.macro.offset : "") +
        (entry.columns ? " -start_col " + entry.columns[0] + " -end_col " + entry.columns[1] : "") +
        (entry.objectPath ? " -object " + serializedWord(entry.objectPath) : "") +
        (entry.objectId ? " -object_id " + serializedWord(entry.objectId) : "") +
        state +
        condition +
        (entry.once ? " -once" : "") +
        (entry.skip ? " -skip " + entry.skip : ""));
      continue;
    }
    if (entry.kind !== "signal") {
      if (entry.kind === "relative" && BigInt(entry.timeFs) === 0n)
        throw Error("Verdi requires a positive relative breakpoint delay.");
      const repeat = entry.kind === "relative" && entry.repeat ? " -repeat" : "";
      records.push("stop -" + entry.kind + " " + breakpointTimeText(entry.timeFs, "") + state +
        repeat + (entry.once ? " -once" : "") + (entry.skip ? " -skip " + entry.skip : "") + condition);
      continue;
    }
    let name = entry.signal;
    if (!hierarchicalName.test(name)) throw Error("Verdi breakpoint export cannot represent signal " + name);
    if (entry.bitOffset !== undefined) {
      const declared = await findDimensions?.(name);
      const range = declared && declared.length > 1 ? undefined : recordedRange(await findSignal(name));
      const dimensions = declared && declared.length > 1 ? declared : range ? [range] : undefined;
      const width = entry.bitWidth ?? 1;
      if (entry.partSelect && dimensions) {
        const leftOffset = entry.bitOffset + width - 1;
        const left = packedCoordinatesAtOffset(dimensions, leftOffset);
        const right = packedCoordinatesAtOffset(dimensions, entry.bitOffset);
        const mappedLeft = await recordedPackedSelection(name, left, dimensions, findSignal);
        const mappedRight = await recordedPackedSelection(name, right, dimensions, findSignal);
        if (mappedLeft?.bitOffset !== leftOffset || mappedRight?.bitOffset !== entry.bitOffset ||
            left.slice(0, -1).some((value, index) => value !== right[index]))
          throw Error("Verdi breakpoint part-select crosses a packed dimension of " + name);
        name = packedPath(name, left.slice(0, -1)) + "[" + left.at(-1) + ":" + right.at(-1) + "]";
      } else {
        const point = dimensions && packedSelectionCoordinates(dimensions, entry.bitOffset, width);
        const mapped = dimensions && point && await recordedPackedSelection(name, point, dimensions, findSignal);
        if (!mapped || mapped.bitOffset !== entry.bitOffset || mapped.width !== width || !point || entry.partSelect)
          throw Error("Verdi breakpoint export needs the waveform declaration for " + name);
        name = packedPath(name, point);
        if (width === 1 && await findSignal(name)) throw Error("Ambiguous Verdi breakpoint target " + name);
      }
    }
    records.push("stop -" + verdiEdges[entry.edge] + " " + serializedWord(name) + state +
      (entry.once ? " -once" : "") + (entry.skip ? " -skip " + entry.skip : "") + condition);
  }
  return records.length ? records.join("\n") + "\n" : "";
}
