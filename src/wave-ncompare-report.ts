// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { splitHdlPath } from "./hdl-path";
import type { ComparisonResult } from "./wave-compare-run";
import { femtosecondsPerTick, timeFs } from "./wave-time";

export const ncompareMixedTimeUnitsWarning = "The time unit of golden waveform file is different from the time unit of secondary waveform file.";

export interface NCompareReportSummary {
  path: string;
  waveformPair?: number;
  rule?: string;
  resolvedRule?: string;
  combinedTriggers?: boolean;
  comparedSignals: number;
  mismatchedSignals: number;
  mismatches: number;
  messages: { code: string; line?: number; text: string }[];
  pairTriggers: { clock: boolean; cycle: boolean; condition: boolean }[][];
  pairSettings?: string[][];
  pairProperties?: (Pick<Options, "compareStrength" | "maxErrors" | "maxErrorsPerSignal" |
    "referenceLanguage" | "candidateLanguage"> | undefined)[];
}

type Range = NonNullable<ComparisonResult["range"]>;
type Options = {
  offset: bigint;
  windows: NonNullable<ComparisonResult["windows"]>;
  ordered: boolean;
  compareX: boolean;
  compareZ: boolean;
  compareStrength?: boolean;
  maxErrors?: string;
  maxErrorsPerSignal?: string;
  referenceLanguage?: string;
  candidateLanguage?: string;
  earlyFs: string;
  lateFs: string;
};
const time = (field: string) => {
  const ticks = /^([+-]?\d+(?:\.\d+)?)x(.+)$/i.exec(field);
  return ticks ? BigInt(timeFs(ticks[1], BigInt(timeFs(ticks[2])))) : BigInt(timeFs(field));
};
function oneSidedTime(field: string, referenceScale: bigint, sideScale: bigint) {
  if (sideScale !== referenceScale) {
    // Verdi 2.0 mixed-scale 53x records can print the side's tick count
    // with the golden waveform's time unit.
    const stamped = /^([+-]?\d+(?:\.\d+)?)(x)?((?:\d+)?(?:fs|ps|ns|us|ms|s))$/i.exec(field);
    if (stamped) {
      const [, count, separator, unit] = stamped;
      if (BigInt(timeFs(separator ? unit : "1" + unit)) === referenceScale)
        return BigInt(timeFs(count, sideScale));
    }
  }
  return time(field);
}
const strip = (field: string) => /^[`"]/.test(field) ? field.slice(1, -1) : field;
const signalName = (field: string) => splitHdlPath(strip(field), "/").join(".");
const scaleUnit = (field: string) => /[mupnf]$/i.test(field) ? field + "s" : field;
const range = (start: bigint, end: bigint): Range => ({ startFs: String(start), endFs: String(end) });

export async function readNCompareReport(filename: string, operation: AbortSignal, limit = 1000): Promise<ComparisonResult> {
  const reports = await readNCompareReports(filename, operation, limit);
  if (reports.length !== 1) throw Error("Select a waveform pair from the nCompare report.");
  return reports[0];
}

export async function readNCompareReports(filename: string, operation: AbortSignal, limit = 1000): Promise<ComparisonResult[]> {
  operation.throwIfAborted();
  const file = await open(filename, "r");
  let report: string;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 128 * 1024 * 1024) throw Error("Invalid nCompare report file size.");
    report = await file.readFile({ encoding: "utf8", signal: operation });
  } finally {
    await file.close();
  }
  const header: string[] = [];
  const sections: string[][] = [];
  let section: string[] | undefined;
  for (const line of report.split(/\r?\n/)) {
    operation.throwIfAborted();
    if (!/^\s*\d/.test(line)) continue;
    if (/^\s*500\s/.test(line)) {
      section = [];
      sections.push(section);
    }
    (section ?? header).push(line);
  }
  if (!sections.length) return [readSection(filename, header, operation, limit)];
  return sections.map((section, index) =>
    readSection(filename, [...header, ...section], operation, limit, sections.length > 1 ? index : undefined));
}

function readSection(filename: string, lines: string[], operation: AbortSignal, limit: number, waveformPair?: number): ComparisonResult {
  const options = new Map<string, Options>();
  const triggerOptions = new Map<string, NCompareReportSummary["pairTriggers"][number][number]>();
  const rawOptions = new Map<string, string>();
  const pairs: ComparisonResult["pairs"] = [];
  const pairOptions: string[] = [];
  const pairIndex = new Map<string, number>();
  const counterparts = new Map<string, number>();
  const differences: ComparisonResult["differences"] = [];
  const stabilityViolations: ComparisonResult["stabilityViolations"] = [];
  const conditionExhaustions: ComparisonResult["conditionExhaustions"] = [];
  const summary: NCompareReportSummary = { path: filename, comparedSignals: 0, mismatchedSignals: 0, mismatches: 0, messages: [], pairTriggers: [] };
  if (waveformPair !== undefined) summary.waveformPair = waveformPair;
  const settings: string[][] = [];
  let reference: ComparisonResult["reference"] | undefined;
  let candidate: ComparisonResult["candidate"] | undefined;
  let scales: readonly [bigint, bigint] = [1n, 1n];
  let truncated = false;
  let unknownRecords = false;
  let nativeMixedTimeUnits = false;

  function registerPair(reference: string, candidate: string, option: string, triggerRefs: string, triggerCandidate: string) {
    const key = JSON.stringify([reference, candidate, option, triggerRefs, triggerCandidate]);
    const existing = pairIndex.get(key);
    if (existing !== undefined) return existing;
    const pair = pairs.length;
    pairIndex.set(key, pair);
    pairs.push({ reference, candidate });
    pairOptions.push(option);
    settings.push([option, triggerRefs, triggerCandidate].map(id => rawOptions.get(id) ?? ""));
    summary.pairTriggers.push([triggerRefs, triggerCandidate].map(id => triggerOptions.get(id) ?? { clock: false, cycle: false, condition: false }));
    for (const [side, signal] of [reference, candidate].entries()) {
      if (!signal) continue;
      const endpoint = JSON.stringify([side, signal, option, triggerRefs, triggerCandidate]);
      counterparts.set(endpoint, counterparts.has(endpoint) ? -1 : pair);
    }
    return pair;
  }

  function readBounded<T>(rows: T[], create: () => T) {
    if (rows.length < limit) rows.push(create());
    else truncated = true;
  }

  const oneSided: string[][] = [];
  for (const line of lines) {
    operation.throwIfAborted();
    if (!/^\s*\d/.test(line)) continue;
    const [code, ...fields] = line.match(/"(?:\\.|[^"\\])*"|`[^`]*`|\S+/g) ?? [];
    try {
      switch (code) {
        case "100":
          summary.rule = strip(fields[0]);
          break;
        case "101":
        case "201":
        case "301":
          const message = strip(fields[1]);
          summary.messages.push({ code, line: Number(fields[0]), text: message });
          if (code === "201" && message === "Maximum of total errors reached.") truncated = true;
          if (code === "201" && message === ncompareMixedTimeUnitsWarning)
            nativeMixedTimeUnits = true;
          break;
        case "010": {
          rawOptions.set(fields[0], JSON.stringify(fields.slice(1)));
          const offset = time(fields[9]);
          const count = Number(fields[10]);
          if (!Number.isSafeInteger(count) || count < 0 || count * 2 + 11 > fields.length)
            throw Error("Invalid time window count.");
          const windows: Options["windows"] = [];
          for (let index = 0; index < count; index++) {
            const start = time(fields[11 + index * 2]);
            const end = time(fields[12 + index * 2]);
            windows.push({ index, reference: range(start, end), candidate: range(start - offset, end - offset) });
          }
          options.set(fields[0], {
            offset, windows, ordered: fields[1] === "T", compareX: fields[5] === "T", compareZ: fields[6] === "T",
            compareStrength: fields[2] === "T" ? true : fields[2] === "F" ? false : undefined,
            maxErrors: /^\d+$/.test(fields[3] ?? "") ? fields[3] : undefined,
            maxErrorsPerSignal: /^\d+$/.test(fields[4] ?? "") ? fields[4] : undefined,
            referenceLanguage: fields[11 + count * 2],
            candidateLanguage: fields[12 + count * 2],
            earlyFs: String(time(fields[8])), lateFs: String(time(fields[7])),
          });
          break;
        }
        case "011":
          rawOptions.set(fields[0], JSON.stringify(fields.slice(1)));
          triggerOptions.set(fields[0], { clock: fields[1] === "T", cycle: fields[7] === "T", condition: fields[11] === "T" });
          break;
        case "500": {
          const [left, right, leftScale, rightScale, compared, mismatched, errors] = fields;
          const base = dirname(filename);
          const leftPath = resolve(base, strip(left));
          const rightPath = resolve(base, strip(right));
          reference = { path: leftPath, project: leftPath, scale: scaleUnit(leftScale) };
          candidate = { path: rightPath, project: rightPath, scale: scaleUnit(rightScale) };
          scales = [femtosecondsPerTick(reference.scale), femtosecondsPerTick(candidate.scale)];
          summary.comparedSignals += Number(compared);
          summary.mismatchedSignals += Number(mismatched);
          summary.mismatches += Number(errors);
          break;
        }
        case "510":
        case "511":
        case "512":
        case "513":
          readBounded(differences, () => {
            const [start, candidateStart, duration, candidateDuration] = fields.slice(0, 4).map(time);
            const pair = registerPair(signalName(fields[4]), signalName(fields[5]), fields[6], fields[7], fields[8]);
            const windows = options.get(fields[6])?.windows;
            let window = windows?.find(({ reference }) =>
              start >= BigInt(reference.startFs) && start <= BigInt(reference.endFs))?.index;
            // The reference anchor alone cannot identify which selection paired this boundary sample.
            if (code === "510" && window !== undefined && windows && summary.pairTriggers[pair].every(trigger =>
              trigger.clock && !trigger.cycle && !trigger.condition)) {
              const current = windows[window];
              const next = windows[window + 1];
              if (current.reference.endFs === String(start) && next?.reference.startFs === String(start) &&
                  current.candidate && next.candidate && candidateStart > BigInt(current.candidate.endFs) &&
                  candidateStart <= BigInt(next.candidate.endFs)) window = next.index;
            }
            if (duration < 0n && candidateDuration < 0n) {
              // A reopened gate can put both anchors in a later selection
              // while both signed endpoints still identify the originating selection.
              const endingWithin = ({ startFs, endFs }: Range, end: bigint, anchor: bigint) =>
                end >= BigInt(startFs) && end <= BigInt(endFs) && anchor > BigInt(endFs);
              const matches = windows?.filter(item => endingWithin(item.reference, start + duration, start) &&
                item.candidate && endingWithin(item.candidate, candidateStart + candidateDuration, candidateStart));
              if (matches?.length === 1) window = matches[0].index;
            }
            return {
              pair, window, nativeCode: Number(code) as 510 | 511 | 512 | 513,
              startFs: String(start), endFsExclusive: String(start + duration),
              candidateStartFs: String(candidateStart), candidateEndFsExclusive: String(candidateStart + candidateDuration),
              referenceTick: String(start / scales[0]), candidateTick: String(candidateStart / scales[1]),
              referenceValue: fields[9] ?? "", candidateValue: fields[10] ?? "",
            };
          });
          break;
        case "530":
        case "531":
        case "532":
        case "533":
          readBounded(oneSided, () => [code, ...fields]);
          break;
        case "540":
          truncated = true;
          summary.messages.push({ code, text: fields.join(" ") });
          break;
        default:
          unknownRecords = true;
          summary.messages.push({ code, text: fields.join(" ") });
      }
    } catch (error) {
      throw Error("Invalid nCompare record " + code + " in " + filename + ". " + String(error));
    }
  }
  if (!reference || !candidate) {
    const errors = summary.messages.filter(row => row.code === "101").map(row => row.text);
    throw Error(errors.length ? errors.join("\n") : "The nCompare report has no waveform pair.");
  }
  for (const [code, start, width, golden, name, option, triggerRefs, triggerCandidate] of oneSided) {
    const side = golden === "T" ? "reference" : "candidate";
    const ordinal = side === "reference" ? 0 : 1;
    const signal = signalName(name);
    const endpoint = JSON.stringify([ordinal, signal, option, triggerRefs, triggerCandidate]);
    const counterpart = counterparts.get(endpoint) ?? -1;
    const pair = counterpart >= 0 ? counterpart : registerPair(
      ordinal === 0 ? signal : "", ordinal === 1 ? signal : "", option, triggerRefs, triggerCandidate,
    );
    const printedScale = nativeMixedTimeUnits ? scales[0] : scales[ordinal];
    const instant = oneSidedTime(start, printedScale, scales[ordinal]);
    const startFs = String(instant);
    const endFs = String(instant + oneSidedTime(width, printedScale, scales[ordinal]));
    const startTick = String(instant / scales[ordinal]);
    const windows = options.get(option)?.windows;
    let window = windows?.find(item => {
      const bounds = item[side]!;
      return instant >= BigInt(bounds.startFs) && instant <= BigInt(bounds.endFs);
    })?.index;
    // An exhausted cursor can read ahead into a later selection. Its signed
    // endpoint still identifies the selection whose comparison exhausted.
    if (code === "533" && BigInt(endFs) < instant) {
      const matches = windows?.filter(item => item[side]?.endFs === endFs);
      if (matches?.length === 1) window = matches[0].index;
    }
    if (code === "533") conditionExhaustions.push({ pair, side, window, startFs, endFs, startTick });
    else stabilityViolations.push({ pair, side, window, startFs, endFs, startTick,
      kind: code === "530" ? "setup" : code === "531" ? "hold" : "cycle" });
  }
  const applicableOptions = waveformPair !== undefined
    ? [...new Set(pairOptions)].flatMap(id => options.get(id) ?? [])
    : [...options.values()];
  const reportWindows = applicableOptions.flatMap(option => option.windows);
  summary.pairSettings = settings;
  summary.pairProperties = pairOptions.map(id => {
    const option = options.get(id);
    if (!option) return;
    const { compareStrength, maxErrors, maxErrorsPerSignal, referenceLanguage, candidateLanguage } = option;
    return { compareStrength, maxErrors, maxErrorsPerSignal, referenceLanguage, candidateLanguage };
  });
  const ranges = (windows: Options["windows"], side: "reference" | "candidate") => {
    const bounds = windows.flatMap(window => window[side] ? [window[side]] : []);
    if (!bounds.length) return null;
    return bounds.reduce((result, row) => range(
      BigInt(row.startFs) < BigInt(result.startFs) ? BigInt(row.startFs) : BigInt(result.startFs),
      BigInt(row.endFs) > BigInt(result.endFs) ? BigInt(row.endFs) : BigInt(result.endFs),
    ));
  };
  const referenceRange = ranges(reportWindows, "reference");
  const candidateRange = ranges(reportWindows, "candidate");
  const alignmentFor = (offset?: bigint): ComparisonResult["alignment"] => ({
    mode: "time", candidateOffsetFs: offset?.toString(),
    referenceStartTick: String(BigInt(referenceRange?.startFs ?? "0") / scales[0]),
    candidateStartTick: String(BigInt(candidateRange?.startFs ?? "0") / scales[1]),
    clockGap: false, rule: undefined, referenceCycles: undefined, candidateCycles: undefined,
    clockHistoryTruncated: undefined, unpairedTriggerSamples: undefined,
  });
  const groups = pairOptions.map((id, firstPair) => {
    const settings = options.get(id);
    return { firstPair, pairCount: 1, options: settings ? {
      digitalSampling: settings.ordered ? "ordered" as const : "stable" as const,
      ignoreX: !settings.compareX, ignoreZ: !settings.compareZ,
      edgeTolerance: { earlyFs: settings.earlyFs, lateFs: settings.lateFs },
    } : {}, alignment: alignmentFor(settings?.offset),
      digitalSampling: settings?.ordered ? "ordered" as const : "stable" as const,
      range: ranges(settings?.windows ?? [], "reference") ?? referenceRange,
      candidateRange: ranges(settings?.windows ?? [], "candidate") ?? candidateRange,
      windows: settings?.windows,
    };
  });
  differences.sort((a, b) => BigInt(a.startFs) < BigInt(b.startFs) ? -1 : BigInt(a.startFs) > BigInt(b.startFs) ? 1 : 0);
  return {
    reference, candidate, nativeReport: summary,
    range: referenceRange, candidateRange, pairs, groups, options: {}, windows: undefined, reason: undefined,
    alignment: alignmentFor(applicableOptions.length === 1 ? applicableOptions[0].offset : undefined),
    digitalSampling: "mixed",
    differences, firstDifference: differences[0] ?? null, stabilityViolations, conditionExhaustions,
    truncated, issues: [], mappingIssues: [], omittedMappingIssues: 0,
    complete: !truncated && !unknownRecords && !summary.messages.some(row => row.code === "101"),
  };
}
