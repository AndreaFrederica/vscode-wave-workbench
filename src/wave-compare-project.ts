// SPDX-License-Identifier: MPL-2.0

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readWaveProject } from "./project";
import { isWaveform } from "./backend-selection";
import { compileNamePattern, parseNameCaptures, type NameCapture } from "./wave-compare-name-pattern";
import { compileComparisonCondition, type ComparisonCondition } from "./wave-compare-condition";
import { timeFs } from "./wave-time";
import { splitHdlPath } from "./hdl-path";

export const comparisonFormat = "wave-workbench-comparison";

type Selection = {
  name: string;
  range?: readonly [number, number];
  bits?: number[];
  coordinates?: { dimensions?: [number, number][]; points: number[][] };
};

export function comparisonSelection(name: string): Selection {
  const coordinateList = /^(.*)@((?:\[-?\d+:-?\d+\]){2,8})?\{(\(-?\d+(?:,-?\d+)+\)(?:,\(-?\d+(?:,-?\d+)+\))*)\}$/.exec(name);
  if (coordinateList) return {
    name: coordinateList[1],
    coordinates: {
      dimensions: coordinateList[2] ? Array.from(coordinateList[2].matchAll(/\[(-?\d+):(-?\d+)\]/g),
        ([, left, right]) => [Number(left), Number(right)]) : undefined,
      points: Array.from(coordinateList[3].matchAll(/\(([^)]+)\)/g),
        ([, point]) => point.split(",").map(Number)),
    },
  };
  const list = /^(.*)\{(-?\d+(?:\s*,\s*-?\d+)*)\}$/.exec(name);
  if (list) return { name: list[1], bits: list[2].split(",").map(Number) };
  const range = /^(.*)\[\s*(-?\d+)\s*(?::\s*(-?\d+)\s*)?\]$/.exec(name);
  return range
    ? { name: range[1], range: [Number(range[2]), Number(range[3] ?? range[2])] }
    : { name };
}

export function coordinateEndpoint(name: string, dimensions: [number, number][] | undefined, points: number[][]) {
  const shape = dimensions?.map(([left, right]) => "[" + left + ":" + right + "]").join("") ?? "";
  return name + "@" + shape + "{" + points.map(point => "(" + point.join(",") + ")").join(",") + "}";
}

export function packedCoordinateLayouts(dimensions: [number, number][], point: number[]) {
  if (dimensions.length !== point.length) return undefined;
  const layouts: { prefix: number; width: number; offset: number }[] = [];
  let width = 1;
  let offset = 0;
  for (let index = dimensions.length - 1; index >= 0; index--) {
    const [left, right] = dimensions[index];
    const size = Math.abs(left - right) + 1;
    const bit = (point[index] - right) * (left >= right ? 1 : -1);
    if (![left, right, size, bit, width * size].every(Number.isSafeInteger) || bit < 0 || bit >= size)
      return undefined;
    offset += bit * width;
    width *= size;
    layouts.push({ prefix: index, width, offset });
  }
  return layouts;
}

export function packedCoordinatesAtOffset(dimensions: [number, number][], offset: number) {
  const point: number[] = [];
  for (let index = dimensions.length - 1; index >= 0; index--) {
    const [left, right] = dimensions[index];
    const size = Math.abs(left - right) + 1;
    point.unshift(right + (offset % size) * (left >= right ? 1 : -1));
    offset = Math.floor(offset / size);
  }
  return point;
}

export function packedCoordinateSelectionWidth(dimensions: [number, number][], selectors: number) {
  return dimensions.slice(selectors).reduce((width, [left, right]) => width * (Math.abs(left - right) + 1), 1);
}

export function packedCoordinateRange(dimensions: [number, number][] | undefined, point: number[]): [number, number] | undefined {
  if (!dimensions || !point.length || point.length > dimensions.length) return;
  const width = packedCoordinateSelectionWidth(dimensions, point.length);
  const fullPoint = [...point, ...dimensions.slice(point.length).map(([, right]) => right)];
  const layout = packedCoordinateLayouts(dimensions, fullPoint)?.at(-1);
  if (layout && width <= 4096) return [layout.offset + width - 1, layout.offset];
}

export function packedBitCoverage(ranges: [number, number][], totalBits: number) {
  ranges.sort((a, b) => a[0] - b[0]);
  let end = 0;
  let overlapping = false;
  let coveredBits = 0;
  const missingOffsets: [number, number][] = [];
  for (const [start, next] of ranges) {
    if (start > end) missingOffsets.push([end, start - 1]);
    overlapping ||= start < end;
    coveredBits += Math.max(0, next - Math.max(end, start));
    end = Math.max(end, next);
  }
  if (end < totalBits) missingOffsets.push([end, totalBits - 1]);
  return { coveredBits, missingOffsets, overlapping, end };
}

export function expandCoordinatePair(pair: ComparisonOptions["pairs"][number]) {
  const { reference, candidate } = pair;
  const left = comparisonSelection(reference);
  const right = comparisonSelection(candidate);
  if (!left.coordinates && !right.coordinates) return [pair];
  const separate = (selection: Selection, endpoint: string) => {
    if (selection.coordinates) {
      const { dimensions, points } = selection.coordinates;
      return points.map(point => coordinateEndpoint(selection.name, dimensions, [point]));
    }
    if (selection.bits) return selection.bits.map(bit => selection.name + "[" + bit + "]");
    return [endpoint];
  };
  const a = separate(left, reference);
  const b = separate(right, candidate);
  if (a.length !== b.length || a.length > 512 || new Set(a).size !== a.length || new Set(b).size !== b.length)
    throw Error("Coordinate comparison requires equal-length lists of distinct bits.");
  if (pair.candidateAlternatives?.length)
    throw Error("Coordinate pairs require an explicit candidate selection.");
  return a.map((name, index) => ({ ...pair, reference: name, candidate: b[index] }));
}

export interface AlignmentSide {
  clock?: string;
  edge?: "rising" | "falling";
  gate?: { signal: string; value: string };
}

export type ComparisonClockTrigger = {
  clock: string; source?: "reference" | "candidate"; edge?: "rising" | "falling" | "both";
  sampleFs?: string; setupFs?: string; holdFs?: string; noCase?: boolean;
  useReferenceClockDefaults?: true;
};
export type ComparisonTrigger = ComparisonClockTrigger |
  { periodFs: string; delayFs?: string; widthFs?: string; clockFilter?: ComparisonClockTrigger };

type ComparisonNameMap = { noCase?: boolean } & ({
  referencePrefix?: string;
  candidatePrefix?: string;
  referenceSuffix?: string;
  candidateSuffix?: string;
} | { referencePattern: string; candidatePattern: string });

export interface ComparisonScopeRule {
  referenceScope: string;
  candidateScope: string;
  recursive?: boolean;
  noCase?: boolean;
  absoluteNameMaps?: boolean;
  nameMaps?: ComparisonNameMap[];
  typeVariables?: Record<string, NameCapture>;
  signalPattern?: { reference: string; candidate?: string };
}

export interface ComparisonGroup {
  pairs: {
    reference: string;
    candidate: string;
    noCase?: boolean;
    candidateAlternatives?: { name: string; noCase?: boolean }[];
    textValuePairs?: { reference: string; candidate: string }[];
    objectReferenceAnchors?: { reference: string; candidate: string }[];
  }[];
  pairRules?: ComparisonScopeRule[];
  startFs?: string;
  endFs?: string;
  timeWindows?: { startFs?: string; endFs?: string }[];
  ncompareTimeCheck?: number;
  candidateOffsetFs?: string;
  toleranceFs?: string;
  edgeTolerance?: { earlyFs: string; lateFs: string };
  ignoreX?: boolean;
  ignoreZ?: boolean;
  digitalSampling?: "auto" | "stable" | "ordered";
  nativeMaxErrorsPerSignal?: number;
  stateMap?: Record<string, "equal" | "different" | "ignore">;
  alignment?: { reference: AlignmentSide; candidate: AlignmentSide };
  trigger?: { reference: ComparisonTrigger; candidate: ComparisonTrigger };
  condition?: {
    reference: ComparisonCondition;
    candidate: ComparisonCondition;
    declaredOn?: "reference" | "candidate";
    declaredOnBoth?: true;
    conditionOnly?: true;
  };
  analog?: {
    sampleStepFs: string;
    interpolation: "linear" | "hold";
    absoluteTolerance: number;
    unit?: string;
  };
}

export interface ComparisonOptions extends ComparisonGroup {
  groups?: ComparisonGroup[];
  nativeMaxErrors?: number;
  ncompareRuleChecks?: NCompareRuleCheck[];
}

export function declaredNCompareClockGate(group: Pick<ComparisonGroup,
  "nativeMaxErrorsPerSignal" | "trigger" | "condition">) {
  const { nativeMaxErrorsPerSignal, trigger, condition } = group;
  if (nativeMaxErrorsPerSignal !== undefined && trigger &&
      "clock" in trigger.reference && "clock" in trigger.candidate)
    return condition?.declaredOn;
}

export function zeroPeriodCondition({ condition, trigger, digitalSampling }:
  Pick<ComparisonGroup, "condition" | "trigger" | "digitalSampling">) {
  if (!condition || !trigger) return;
  const { reference, candidate } = trigger;
  if (condition.conditionOnly && isDeepStrictEqual(condition.reference, condition.candidate)) {
    if (condition.declaredOn === "reference" && "periodFs" in reference && reference.periodFs === "0" && "clock" in candidate)
      return { zeroSide: 0 as const, conditionSide: 0 as const, bothZero: false, independent: false };
    if (condition.declaredOn === "candidate" && "periodFs" in candidate && candidate.periodFs === "0" && "clock" in reference)
      return { zeroSide: 1 as const, conditionSide: 1 as const, bothZero: false, independent: false };
  }
  if (!("periodFs" in reference) || !("periodFs" in candidate) || reference.clockFilter || candidate.clockFilter)
    return;
  const bothZero = reference.periodFs === "0" && candidate.periodFs === "0";
  const source = condition.reference.source;
  if (!source || !isDeepStrictEqual(condition.reference, condition.candidate)) {
    if (reference.periodFs === "0") return { zeroSide: 0 as const, conditionSide: 1 as const, bothZero, independent: true };
    if (candidate.periodFs === "0") return { zeroSide: 1 as const, conditionSide: 0 as const, bothZero, independent: true };
    return;
  }
  const declared = condition.declaredOn ?? source;
  const conditionSide = declared === "reference" ? 0 as const : 1 as const;
  const pointSamples = BigInt(reference.widthFs ?? "0") === 0n && BigInt(candidate.widthFs ?? "0") === 0n;
  if (pointSamples && digitalSampling === "ordered" && !bothZero &&
      !condition.declaredOn && !condition.declaredOnBoth) return;
  if (bothZero)
    return { zeroSide: conditionSide === 0 ? 1 as const : 0 as const, conditionSide, bothZero };
  if (reference.periodFs === "0" && BigInt(candidate.periodFs) > 0n) return { zeroSide: 0 as const, conditionSide };
  if (candidate.periodFs === "0" && BigInt(reference.periodFs) > 0n) return { zeroSide: 1 as const, conditionSide };
}

type NCompareSide = "reference" | "candidate";
export type NCompareRuleCheck = ({
  clock: string;
  spelling?: string;
  side: NCompareSide;
  noCase: boolean;
} | {
  conditionSignal: string;
  spelling: string;
  side: NCompareSide;
  noCase: boolean;
} | {
  error: string;
} | {
  durations: Pick<ComparisonClockTrigger, "setupFs" | "holdFs" | "sampleFs">;
  side: NCompareSide;
} | {
  periodFs: string;
  side: NCompareSide;
} | {
  timeRanges: string;
  timeUnitFs?: string;
  beforeOpen?: true;
}) & { line?: number };

export function parseNCompareTimeRanges(text: string, timeUnit?: bigint, referenceEnd?: bigint):
    { windows: NonNullable<ComparisonGroup["timeWindows"]> } | { error: string } {
  if (!text) return { error: "Wrong number of args for option or command <Time>." };
  if (!/^\([^()]*\)(?:[\s,]*\([^()]*\))*$/.test(text))
    return { error: "Syntax error in time range <" + text + ">." };
  const windows: NonNullable<ComparisonGroup["timeWindows"]> = [];
  let previousEnd = 0n;
  for (const [range] of text.matchAll(/\([^()]*\)/g)) {
    const comma = range.indexOf(",");
    if (comma < 0 || windows.length === 128)
      return { error: "Syntax error in time range <" + range + ">." };
    const start = range.slice(1, comma);
    const end = range.slice(comma + 1, -1).trimStart().replaceAll(",", "");
    const endpoint = (value: string) => {
      if (/\s|[A-Z]/.test(value.replace(/E(?=[+-]?\d)/, "e"))) throw Error("Invalid time value.");
      return BigInt(value ? timeFs(value, timeUnit) : "0");
    };
    let from: bigint;
    let to: bigint;
    let field = start;
    try {
      from = endpoint(field);
      field = end;
      to = endpoint(field);
    } catch {
      return { error: "<" + field + "> is an illegal time value." };
    }
    const last = to === 0n ? referenceEnd : to;
    if (from < 0n || from < previousEnd ||
        (last !== undefined && (from > last || (referenceEnd !== undefined && last > referenceEnd))))
      return { error: "<" + range + "> out of range." };
    windows.push({ startFs: String(from), ...(to !== 0n && { endFs: String(to) }) });
    previousEnd = to;
  }
  return { windows };
}

export interface ComparisonProject extends ComparisonOptions {
  reference: string;
  candidate: string;
  ncompareRule?: string;
}

export const ncompareDefaultMaxErrors = 1000;
export const ncompareDefaultMaxErrorsPerSignal = 100;
export const ncompareZeroMaxErrors = 200000;

const signalName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() === value &&
  !!value &&
  value.length <= 4096 &&
  !/[\0\r\n]/.test(value);

const hdlName = (value: unknown): value is string =>
  signalName(value) || (typeof value === "string" && value.length <= 4096 &&
    signalName(value.trimEnd()) && /^\\\S+[ \t]+$/.test(splitHdlPath(value, ".").at(-1) ?? ""));

function parseAlignmentSide(value: unknown): AlignmentSide {
  if (!value || typeof value !== "object")
    throw Error("Specify the reference and candidate alignment rules.");
  const { clock, edge, gate } = value as Record<string, unknown>;
  const side: AlignmentSide = {};
  if (clock !== undefined) {
    if (!signalName(clock)) throw Error("Specify the alignment clock path.");
    side.clock = clock;
    side.edge = "rising";
  }
  if (edge !== undefined) {
    if (!side.clock || (edge !== "rising" && edge !== "falling"))
      throw Error("Use a rising or falling edge on an alignment clock.");
    side.edge = edge;
  }
  if (gate !== undefined) {
    const rule = gate as Record<string, unknown> | null;
    if (
      !rule ||
      !signalName(rule.signal) ||
      typeof rule.value !== "string" ||
      !/^[01xz?]+$/i.test(rule.value)
    )
      throw Error("Specify an alignment condition with a four-state mask.");
    side.gate = { signal: rule.signal, value: rule.value.toLowerCase() };
  }
  if (!side.clock && !side.gate)
    throw Error("Specify a clock or a start condition for each run.");
  return side;
}

export function comparisonInteger(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !/^-?\d{1,48}$/.test(value))
    throw Error("Invalid " + label + ".");
  return BigInt(value);
}

export function parseComparisonOptions(
  data: Record<string, unknown>,
): ComparisonOptions {
  const maximum = (value: unknown, key: string) => {
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw Error("Specify a nonnegative integer for " + key + ".");
    return value === 0 ? ncompareZeroMaxErrors : value;
  };
  const nativeMaxErrors = maximum(data.nativeMaxErrors, "maximum errors");
  let ncompareRuleChecks: NCompareRuleCheck[] | undefined;
  const checks = data.ncompareRuleChecks ?? data.ncompareClockChecks;
  if (checks !== undefined) {
    if (!Array.isArray(checks) || checks.length > 200000)
      throw Error("Invalid nCompare rule checks.");
    ncompareRuleChecks = checks.map((check: unknown) => {
      const value = check as Record<string, unknown> | null;
      if (!value ||
          (value.line !== undefined && (typeof value.line !== "number" || !Number.isSafeInteger(value.line) || value.line < 1)))
        throw Error("Invalid nCompare rule check.");
      const line = typeof value.line === "number" ? { line: value.line } : {};
      if (value.timeRanges !== undefined) {
        if (typeof value.timeRanges !== "string" || value.timeRanges.length > 1024 * 1024 ||
            (value.beforeOpen !== undefined && value.beforeOpen !== true))
          throw Error("Invalid nCompare time range declaration.");
        const timeUnit = value.timeUnitFs === undefined ? undefined : comparisonInteger(value.timeUnitFs, "rule time unit");
        if (timeUnit !== undefined && timeUnit <= 0n) throw Error("Invalid nCompare time unit.");
        return { timeRanges: value.timeRanges, ...line,
          ...(timeUnit !== undefined && { timeUnitFs: String(timeUnit) }),
          ...(value.beforeOpen && { beforeOpen: true as const }),
        };
      }
      if (value.error !== undefined) {
        if (!signalName(value.error)) throw Error("Invalid nCompare rule error.");
        return { error: value.error, ...line };
      }
      if (value.side !== "reference" && value.side !== "candidate")
        throw Error("Invalid nCompare trigger waveform.");
      if (value.periodFs !== undefined) {
        const period = comparisonInteger(value.periodFs, "nCompare cycle period");
        if (period <= 0n) throw Error("Invalid nCompare cycle period.");
        return { periodFs: String(period), side: value.side, ...line };
      }
      if (value.durations !== undefined) {
        const durations = value.durations as Record<string, unknown> | null;
        if (!durations || typeof durations !== "object" || Array.isArray(durations))
          throw Error("Invalid nCompare clock durations.");
        const parsed: Pick<ComparisonClockTrigger, "setupFs" | "holdFs" | "sampleFs"> = {};
        for (const field of ["setupFs", "holdFs", "sampleFs"] as const)
          if (durations[field] !== undefined) parsed[field] = String(comparisonInteger(durations[field], field));
        return { durations: parsed, side: value.side, ...line };
      }
      if (value.conditionSignal !== undefined) {
        if (!signalName(value.conditionSignal) || !signalName(value.spelling) || typeof value.noCase !== "boolean")
          throw Error("Invalid nCompare condition signal.");
        return { conditionSignal: value.conditionSignal, spelling: value.spelling, side: value.side, noCase: value.noCase, ...line };
      }
      if (!signalName(value.clock) || (value.spelling !== undefined && !signalName(value.spelling)) ||
          typeof value.noCase !== "boolean") throw Error("Invalid nCompare clock signal.");
      return { clock: value.clock, side: value.side, noCase: value.noCase,
        ...(typeof value.spelling === "string" && { spelling: value.spelling }),
        ...line };
    });
  }
  if (data.groups !== undefined) {
    if (!Array.isArray(data.groups) || !data.groups.length || data.groups.length > 512 ||
        (Array.isArray(data.pairs) && data.pairs.length) ||
        (Array.isArray(data.pairRules) && data.pairRules.length))
      throw Error("Specify comparison groups separately from top-level pairs and scope rules.");
    const groups = data.groups.map((group) => {
      if (!group || typeof group !== "object" || Array.isArray(group) || group.groups !== undefined ||
          group.nativeMaxErrors !== undefined || group.ncompareClockChecks !== undefined || group.ncompareRuleChecks !== undefined)
        throw Error("Invalid comparison group.");
      return parseComparisonOptions(group);
    });
    if (groups.reduce((sum, group) => sum + group.pairs.length, 0) > 512 ||
        groups.reduce((sum, group) => sum + (group.pairRules?.length ?? 0), 0) > 32 ||
        groups.reduce((sum, group) => sum + group.pairs.flatMap(expandCoordinatePair).length, 0) > 10000)
      throw Error("Comparison groups exceed the total signal pair or scope rule limit.");
    const result: ComparisonOptions = { pairs: [], groups };
    if (ncompareRuleChecks?.length) result.ncompareRuleChecks = ncompareRuleChecks;
    if (nativeMaxErrors !== undefined) result.nativeMaxErrors = nativeMaxErrors;
    for (const key of ["startFs", "endFs"] as const)
      if (data[key] !== undefined) result[key] = String(comparisonInteger(data[key], key));
    if (result.startFs !== undefined && result.endFs !== undefined &&
        BigInt(result.startFs) > BigInt(result.endFs))
      throw Error("Comparison start is after the end.");
    for (const key of ["timeWindows", "ncompareTimeCheck", "candidateOffsetFs", "toleranceFs", "edgeTolerance", "ignoreX", "ignoreZ",
      "digitalSampling", "stateMap", "alignment", "trigger", "condition", "analog", "nativeMaxErrorsPerSignal"] as const)
      if (data[key] !== undefined) throw Error("Set " + key + " on each comparison group.");
    return result;
  }
  const pairs = data.pairs === undefined ? [] : data.pairs;
  if (
    !Array.isArray(pairs) ||
    pairs.length > 512 ||
    pairs.some(
      (pair) =>
        !pair || !hdlName(pair.reference) || !hdlName(pair.candidate),
    )
  )
    throw Error(
      "Specify up to 512 explicit reference and candidate signal pairs.",
    );
  const result: ComparisonOptions = {
    ...(ncompareRuleChecks?.length && { ncompareRuleChecks }),
    pairs: pairs.map(({ reference, candidate, noCase, candidateAlternatives, textValuePairs, objectReferenceAnchors }) => {
      if (noCase !== undefined && typeof noCase !== "boolean")
        throw Error("Invalid signal pair noCase.");
      if (candidateAlternatives !== undefined &&
          (!Array.isArray(candidateAlternatives) || candidateAlternatives.length > 32 ||
           candidateAlternatives.some((item) => !item || !signalName(item.name) ||
             (item.noCase !== undefined && typeof item.noCase !== "boolean"))))
        throw Error("Specify up to 32 alternative candidate names per signal pair.");
      if (textValuePairs !== undefined) {
        const valid = (value: unknown) => typeof value === "string" && value.length <= 4096;
        if (!Array.isArray(textValuePairs) || !textValuePairs.length || textValuePairs.length > 512 ||
            textValuePairs.some(row => !row || !valid(row.reference) || !valid(row.candidate)) ||
            new Set(textValuePairs.map(row => row.reference)).size !== textValuePairs.length ||
            new Set(textValuePairs.map(row => row.candidate)).size !== textValuePairs.length)
          throw Error("Specify 1–512 unique text value pairs for a waveform signal pair.");
      }
      if (objectReferenceAnchors !== undefined &&
          (!Array.isArray(objectReferenceAnchors) || !objectReferenceAnchors.length || objectReferenceAnchors.length > 64 ||
           objectReferenceAnchors.some(row => !row || !signalName(row.reference) || !signalName(row.candidate))))
        throw Error("Specify 1–64 pairs of recorded object reference anchor paths.");
      return { reference, candidate,
        ...(noCase !== undefined && { noCase }),
        ...(candidateAlternatives?.length && { candidateAlternatives }),
        ...(objectReferenceAnchors && {
          objectReferenceAnchors: objectReferenceAnchors.map(({ reference, candidate }) => ({ reference, candidate })),
        }),
        ...(textValuePairs && { textValuePairs: textValuePairs.map(({ reference, candidate }) => ({ reference, candidate })) }) };
    }),
  };
  if (nativeMaxErrors !== undefined) result.nativeMaxErrors = nativeMaxErrors;
  const nativeMaxErrorsPerSignal = maximum(data.nativeMaxErrorsPerSignal, "maximum errors per signal");
  if (nativeMaxErrorsPerSignal !== undefined) result.nativeMaxErrorsPerSignal = nativeMaxErrorsPerSignal;
  if (result.pairs.reduce((count, pair) => count + expandCoordinatePair(pair).length, 0) > 10000)
    throw Error("Comparison coordinate pairs exceed the signal pair limit.");
  if (data.pairRules !== undefined) {
    if (!Array.isArray(data.pairRules) || data.pairRules.length > 32)
      throw Error("Specify up to 32 comparison scope rules.");
    result.pairRules = data.pairRules.map((value: ComparisonScopeRule) => {
      if (
        !value ||
        !(hdlName(value.referenceScope) || value.signalPattern && value.referenceScope === "") ||
        !(hdlName(value.candidateScope) || value.signalPattern && value.candidateScope === "") ||
        (value.recursive !== undefined && typeof value.recursive !== "boolean") ||
        (value.noCase !== undefined && typeof value.noCase !== "boolean") ||
        (value.absoluteNameMaps !== undefined && typeof value.absoluteNameMaps !== "boolean")
      )
        throw Error("Specify reference and candidate scopes for each rule.");
      const rule: ComparisonScopeRule = {
        referenceScope: value.referenceScope,
        candidateScope: value.candidateScope,
        recursive: value.recursive,
      };
      if (value.noCase !== undefined) rule.noCase = value.noCase;
      if (value.absoluteNameMaps !== undefined) rule.absoluteNameMaps = value.absoluteNameMaps;
      if (value.typeVariables !== undefined)
        rule.typeVariables = parseNameCaptures(value.typeVariables);
      if (value.signalPattern !== undefined) {
        const pattern = value.signalPattern;
        if (!pattern || !signalName(pattern.reference) ||
            (pattern.candidate !== undefined && !signalName(pattern.candidate)))
          throw Error("Specify valid nCompare signal patterns.");
        compileNamePattern(pattern.reference, pattern.candidate ?? "", rule.typeVariables);
        rule.signalPattern = { reference: pattern.reference, candidate: pattern.candidate };
      }
      if (value.nameMaps !== undefined) {
        if (!Array.isArray(value.nameMaps) || value.nameMaps.length > 32)
          throw Error("Specify up to 32 name maps per scope rule.");
        rule.nameMaps = value.nameMaps.map((entry: Record<string, unknown>) => {
          if (!entry || typeof entry !== "object") throw Error("Invalid comparison name map.");
          const { noCase } = entry;
          if (noCase !== undefined && typeof noCase !== "boolean")
            throw Error("Invalid name map noCase.");
          const caseOption = typeof noCase === "boolean" ? { noCase } : {};
          if ("referencePattern" in entry || "candidatePattern" in entry) {
            if (!signalName(entry.referencePattern) || !signalName(entry.candidatePattern))
              throw Error("Specify reference and candidate name patterns.");
            const { referencePattern, candidatePattern } = entry;
            compileNamePattern(referencePattern, candidatePattern, rule.typeVariables);
            return { referencePattern, candidatePattern, ...caseOption };
          }
          const keys = [
            "referencePrefix",
            "candidatePrefix",
            "referenceSuffix",
            "candidateSuffix",
          ] as const;
          if (
            !(entry.referencePrefix || entry.referenceSuffix) ||
            keys.some(
              (key) =>
                entry[key] !== undefined &&
                entry[key] !== "" &&
                !signalName(entry[key]),
            )
          )
            throw Error("A name map requires a reference prefix or suffix.");
          return { ...Object.fromEntries(keys.map((key) => [key, entry[key]])), ...caseOption };
        });
      }
      return rule;
    });
  }
  if (!result.pairs.length && !result.pairRules?.length && !ncompareRuleChecks?.length)
    throw Error("Specify signal pairs or comparison scope rules.");
  for (const key of [
    "startFs",
    "endFs",
    "candidateOffsetFs",
    "toleranceFs",
  ] as const)
    if (data[key] !== undefined)
      result[key] = String(comparisonInteger(data[key], key));
  if (result.toleranceFs !== undefined && BigInt(result.toleranceFs) < 0n)
    throw Error("Comparison tolerance must be nonnegative.");
  if (data.edgeTolerance !== undefined) {
    const tolerance = data.edgeTolerance as Record<string, unknown> | null;
    const early = comparisonInteger(tolerance?.earlyFs, "early edge tolerance");
    const late = comparisonInteger(tolerance?.lateFs, "late edge tolerance");
    if (early < 0n || late < 0n) throw Error("Edge tolerances must be nonnegative.");
    if (data.toleranceFs !== undefined || data.alignment !== undefined || data.trigger !== undefined ||
        data.condition !== undefined || data.analog !== undefined)
      throw Error("Edge tolerance applies to digital time comparison without triggers or a duration tolerance.");
    result.edgeTolerance = { earlyFs: String(early), lateFs: String(late) };
  }
  if (data.timeWindows !== undefined) {
    if (!Array.isArray(data.timeWindows) || !data.timeWindows.length || data.timeWindows.length > 128)
      throw Error("Specify between 1 and 128 comparison time windows.");
    let previousEnd: bigint | undefined;
    result.timeWindows = data.timeWindows.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item))
        throw Error("Invalid comparison time window " + (index + 1) + ".");
      const start = item.startFs === undefined ? undefined : comparisonInteger(item.startFs, "window start");
      const end = item.endFs === undefined ? undefined : comparisonInteger(item.endFs, "window end");
      if ((start !== undefined && end !== undefined && start > end) ||
          (index > 0 && (previousEnd === undefined || start === undefined || start < previousEnd)))
        throw Error("Comparison time window " + (index + 1) + " is reversed, overlaps or is out of order.");
      previousEnd = end;
      return {
        ...(start !== undefined && { startFs: String(start) }),
        ...(end !== undefined && { endFs: String(end) }),
      };
    });
  }
  if (data.ncompareTimeCheck !== undefined) {
    if (typeof data.ncompareTimeCheck !== "number" || !Number.isSafeInteger(data.ncompareTimeCheck) ||
        data.ncompareTimeCheck < 0 || data.ncompareTimeCheck >= 200000)
      throw Error("Invalid nCompare time range reference.");
    result.ncompareTimeCheck = data.ncompareTimeCheck;
  }
  for (const key of ["ignoreX", "ignoreZ"] as const) {
    if (data[key] === undefined) continue;
    if (typeof data[key] !== "boolean") throw Error("Invalid " + key + ".");
    result[key] = data[key];
  }
  if (data.digitalSampling !== undefined) {
    if (data.digitalSampling !== "auto" && data.digitalSampling !== "stable" && data.digitalSampling !== "ordered")
      throw Error("Use auto, stable or ordered digital sampling.");
    result.digitalSampling = data.digitalSampling;
  }
  if (data.stateMap !== undefined) {
    if (
      !data.stateMap ||
      typeof data.stateMap !== "object" ||
      Array.isArray(data.stateMap)
    )
      throw Error("Specify digital state comparisons as a four-state map.");
    const stateMap = Object.entries(data.stateMap);
    if (
      stateMap.some(
        ([key, rule]) =>
          !/^[01xz]{2}$/.test(key) ||
          !["equal", "different", "ignore"].includes(rule),
      )
    )
      throw Error(
        "Use two four-state bits and equal, different or ignore in the state map.",
      );
    result.stateMap = Object.fromEntries(stateMap);
  }
  if (data.alignment !== undefined) {
    const alignment = data.alignment as Record<string, unknown> | null;
    const reference = parseAlignmentSide(alignment?.reference);
    const candidate = parseAlignmentSide(alignment?.candidate);
    if (Boolean(reference.clock) !== Boolean(candidate.clock))
      throw Error("Use a clock on both runs for cycle alignment.");
    if (
      reference.clock &&
      (result.candidateOffsetFs !== undefined ||
        result.toleranceFs !== undefined)
    )
      throw Error(
        "Physical time shift and duration tolerance apply to time alignment.",
      );
    result.alignment = { reference, candidate };
  }
  if (data.trigger !== undefined) {
    const trigger = data.trigger as Record<string, unknown> | null;
    if (result.alignment || result.analog || result.toleranceFs !== undefined)
      throw Error("Sampled comparison triggers require digital comparison without an additional alignment or tolerance rule.");
    const duration = (value: unknown, label: string) => {
      const time = value === undefined ? 0n : comparisonInteger(value, label);
      if (time < 0n) throw Error(label + " must be nonnegative.");
      return String(time);
    };
    const read = (input: unknown): ComparisonTrigger => {
      const value = input as Record<string, unknown> | null;
      if (value?.clock !== undefined) {
        const { clock, source, edge, sampleFs, noCase, useReferenceClockDefaults } = value;
        if (!signalName(clock) || (source !== undefined && source !== "reference" && source !== "candidate") ||
            (edge !== undefined && edge !== "rising" && edge !== "falling" && edge !== "both") ||
            (noCase !== undefined && typeof noCase !== "boolean") ||
            (useReferenceClockDefaults !== undefined && useReferenceClockDefaults !== true))
          throw Error("Invalid comparison clock trigger.");
        return { clock, source: source as ComparisonClockTrigger["source"], edge: edge as ComparisonClockTrigger["edge"],
          noCase: noCase as ComparisonClockTrigger["noCase"],
          sampleFs: sampleFs === undefined ? undefined : String(comparisonInteger(sampleFs, "sample offset")),
          ...(useReferenceClockDefaults === true && { useReferenceClockDefaults: true }),
          setupFs: useReferenceClockDefaults && value.setupFs === undefined ? undefined : duration(value.setupFs, "Setup duration"),
          holdFs: useReferenceClockDefaults && value.holdFs === undefined ? undefined : duration(value.holdFs, "Hold duration") };
      }
      const period = comparisonInteger(value?.periodFs, "trigger period");
      const delay = value?.delayFs === undefined ? 0n : comparisonInteger(value.delayFs, "trigger delay");
      const widthFs = duration(value?.widthFs, "Cycle width");
      if (period < 0n || delay < 0n || delay + BigInt(widthFs) > period)
        throw Error("Use a nonnegative trigger period and a delay and width that fit within it.");
      const clockFilter = value?.clockFilter;
      if (clockFilter !== undefined && (!clockFilter || typeof clockFilter !== "object" || !("clock" in clockFilter)))
        throw Error("Specify a clock trigger for the cycle filter.");
      return { periodFs: String(period), delayFs: String(delay), widthFs,
        ...(clockFilter !== undefined && { clockFilter: read(clockFilter) as ComparisonClockTrigger }) };
    };
    result.trigger = { reference: read(trigger?.reference), candidate: read(trigger?.candidate) };
  }
  if (data.condition !== undefined) {
    if (result.alignment || result.toleranceFs !== undefined)
      throw Error("Comparison conditions require physical time without additional alignment or duration tolerance.");
    const read = (input: unknown): ComparisonCondition => {
      const value = input as Record<string, unknown> | null;
      const unit = value?.timeUnitFs === undefined ? undefined : comparisonInteger(value.timeUnitFs, "condition time unit");
      if (!value || (unit !== undefined && unit <= 0n) || typeof value.expression !== "string" ||
          !compileComparisonCondition(value.expression, unit))
        throw Error("Unsupported waveform comparison condition.");
      const { expression, signals, source, delayFs, noCase } = value;
      if (signals !== undefined && (!signals || typeof signals !== "object" ||
          Array.isArray(signals) || Object.values(signals).some(name => !signalName(name))))
        throw Error("Invalid comparison condition signal paths.");
      if (source !== undefined && source !== "reference" && source !== "candidate")
        throw Error("Invalid comparison condition waveform.");
      if (noCase !== undefined && typeof noCase !== "boolean")
        throw Error("Invalid comparison condition case setting.");
      return {
        expression: expression as string, signals: signals as ComparisonCondition["signals"],
        source: source === "reference" || source === "candidate" ? source : undefined,
        delayFs: delayFs === undefined ? undefined : String(comparisonInteger(delayFs, "condition delay")),
        timeUnitFs: unit?.toString(),
        noCase: noCase === true,
      };
    };
    const value = data.condition as Record<string, unknown>;
    const declaredOn = value?.declaredOn;
    result.condition = { reference: read(value?.reference), candidate: read(value?.candidate),
      ...(declaredOn === "reference" || declaredOn === "candidate" ? { declaredOn } : {}),
      ...(value?.declaredOnBoth === true && { declaredOnBoth: true }),
      ...(value?.conditionOnly === true && { conditionOnly: true }) };
  }
  if (data.analog !== undefined) {
    const analog = data.analog as Record<string, unknown> | null;
    if (
      (analog?.interpolation !== "linear" &&
        analog?.interpolation !== "hold") ||
      typeof analog.absoluteTolerance !== "number" ||
      !Number.isFinite(analog.absoluteTolerance) ||
      analog.absoluteTolerance < 0 ||
      (analog.unit !== undefined && !signalName(analog.unit))
    )
      throw Error(
        "Specify analog interpolation and a finite absolute tolerance.",
      );
    const sampleStepFs = comparisonInteger(
      analog.sampleStepFs,
      "analog sampleStepFs",
    );
    if (sampleStepFs <= 0n)
      throw Error("The analog sample step must be positive.");
    if (result.alignment?.reference.clock || result.trigger)
      throw Error("Analog grids use physical time alignment.");
    result.analog = {
      sampleStepFs: String(sampleStepFs),
      interpolation: analog.interpolation,
      absoluteTolerance: analog.absoluteTolerance,
      unit: analog.unit as string | undefined,
    };
  }
  if (
    result.startFs !== undefined &&
    result.endFs !== undefined &&
    BigInt(result.startFs) > BigInt(result.endFs)
  )
    throw Error("Comparison start is after the end.");
  return result;
}

export async function readComparisonProject(filename: string) {
  const file = await fs.open(filename);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 64 * 1024 * 1024)
      throw Error("Invalid waveform project file.");
    const data = JSON.parse(await file.readFile("utf8"));
    if (data?.format !== comparisonFormat) return undefined;
    if (
      data.version !== 1 ||
      !signalName(data.reference) ||
      !signalName(data.candidate) ||
      (data.ncompareRule !== undefined && (!signalName(data.ncompareRule) || !/\.ncr$/i.test(data.ncompareRule)))
    )
      throw Error("Invalid waveform comparison project.");
    return {
      reference: path.resolve(path.dirname(filename), data.reference),
      candidate: path.resolve(path.dirname(filename), data.candidate),
      ...(data.ncompareRule && { ncompareRule: path.resolve(path.dirname(filename), data.ncompareRule) }),
      ...parseComparisonOptions(data),
    } satisfies ComparisonProject;
  } finally {
    await file.close();
  }
}

export async function saveComparisonProject(
  filename: string,
  project: ComparisonProject,
) {
  const directory = path.dirname(filename);
  const temporary = path.join(directory, ".wave-comparison-" + randomUUID());
  try {
    await fs.writeFile(
      temporary,
      JSON.stringify(
        {
          format: comparisonFormat,
          version: 1,
          ...parseComparisonOptions({ ...project }),
          reference: path.relative(directory, project.reference),
          candidate: path.relative(directory, project.candidate),
          ...(project.ncompareRule && { ncompareRule: path.relative(directory, project.ncompareRule) }),
        },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function comparisonWaveform(filename: string) {
  if (/\.waveproj$/i.test(filename)) {
    const run = await readWaveProject(filename);
    return run.waveform;
  }
  if (!isWaveform(filename))
    throw Error("Select a waveform or single-run .waveproj.");
  return filename;
}
