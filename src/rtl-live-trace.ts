// SPDX-License-Identifier: MPL-2.0

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { createGunzip, createGzip } from "node:zlib";
import {
  hasWriteEventCoverage,
  isDriverChangeMask,
  isExecutionEvent,
  isLocalOperandShapes,
  isStatementScopes,
  indexExecutionTargets,
  matchesDriverChangeMask,
  matchesNativeStatementSite,
  sampledUnpackedMember,
  waveformHash,
  type ExecutionEvent,
  type ExecutionSignal,
  type LocalOperandShape,
  type NativeStatementSite,
  type readExecutionEvidence,
} from "./rtl-execution";
import {
  tracePackedSelection,
  type readTraceObservations,
} from "./rtl-trace-observations";
import type { Signal } from "./shared/protocol";
import { project } from "./shared/signals";
import { evaluateTraceValue, normalizeBits, sliceTraceBits, traceInteger, type TraceOperand } from "./rtl-trace-values";
import { parseAssertionExpression } from "./assertion-expression";
import { associativeStringKey, constantLiveInteger, decodeLiveStringSample, liveStringKey, liveUnpackedOperands, sampledAssociativeMember,
  type LiveCollectionSamples } from "./live-unpacked-operands";
import { packedCoordinateRange } from "./wave-compare-project";
import type { TraceRuntimeInputs } from "./rtl-build-verification";
import { maxVcsWatches, type LiveWaveUpdate } from "./shared/live-wave";
import { scaleSeconds } from "./shared/time";
import { femtosecondsPerTick } from "./wave-time";
import { LiveWaveHistory } from "./live-wave-history";
import { LiveExecutionHistory } from "./live-execution-history";
import { nextScheduledSignalEditTick, openLiveCheckpoint, saveLiveCheckpoint,
  type LiveCheckpointBreakpoints, type LiveCheckpointStatement, type ReplayCheckpointIdentity } from "./live-checkpoint";
import { LiveExchanges, readExchange } from "./live-exchanges";
import { LiveExchangeJournal } from "./live-exchange-journal";
import { breakpointEdgeMatches } from "./shared/simulation-breakpoints";

type TraceSample = Pick<LiveSnapshot, "tick" | "values" | "scale" | "valueChangeEvents">;

export interface LiveSnapshot extends LiveCollectionSamples {
  schemaVersion?: 1;
  tick: string;
  scale: string;
  values: Record<string, string>;
  done: boolean;
  executionEvents?: boolean;
  valueChangeEvents?: boolean;
  overrideEvents?: boolean;
  driverSamples?: boolean;
  driverChangeSamples?: boolean;
  driverChangeMasks?: Record<string, string>;
  signalChangeBreakpoints?: boolean;
  signalConditionSamples?: boolean;
  dynamicValueChangeEvents?: boolean;
  dynamicSignalChangeBreakpoints?: boolean;
  statementEntryEvents?: boolean;
  interactiveStatements?: boolean;
  nbaCommitEvents?: boolean;
  modportCommitEvents?: boolean;
  blockingCommitEvents?: boolean;
  dynamicSampling?: boolean;
  sampleCatalogue?: boolean;
  watchLimit?: number;
  collectionReads?: boolean;
  depositSignals?: string[];
  statementDeposits?: boolean;
  sampleShapes?: Record<string, LocalOperandShape>;
  depositRanges?: Record<string, LivePackedRange>;
  forceSignals?: string[];
  forcedSignals?: string[];
  forceRanges?: Record<string, LivePackedRange>;
  forceMasks?: Record<string, string>;
  nextEditableTick?: string;
  timeBreakpoints?: boolean;
  timeSlotEntryBreakpoints?: boolean;
  timeSlotEntryCheckpoints?: boolean;
  persistentCheckpoints?: boolean;
  bufferedOutput?: boolean;
  chunkedOutput?: boolean;
  restoredCheckpoint?: boolean;
  nextEventOrdinal?: number;
  nextExternalOrdinal?: number;
}

export type LiveSignalEdit = { signal: string; select?: string } & (
  | { mode: "deposit"; value: string; localRoutine?: string }
  | { mode: "force"; value: string }
  | { mode: "release" }
);

export type ScheduledLiveSignalEdit = LiveSignalEdit & {
  tick: string;
  submittedAt: string;
  repeatTicks?: string;
  untilTick?: string;
  planId?: string;
  planStart?: string;
  cancelledAt?: string;
};

export interface PendingLiveSignalPlan {
  id: string;
  signal: string;
  select?: string;
  edits: ScheduledLiveSignalEdit[];
  canRelease: boolean;
}

function signalEditCommand(edit: LiveSignalEdit) {
  const target = edit.mode === "deposit" && edit.localRoutine
    ? "@" + edit.localRoutine + "." + edit.signal : edit.signal + (edit.select ?? "");
  return edit.mode + " " + target + ("value" in edit ? " " + edit.value : "");
}

type PackedDimension = [number, number];
export type LivePackedRange = PackedDimension | PackedDimension[];

function packedDimensions(range: LivePackedRange) {
  return typeof range[0] === "number" ? [range as PackedDimension] : range as PackedDimension[];
}

function isLivePackedRange(range: unknown, width: number) {
  if (!Array.isArray(range) || !range.length) return false;
  const dimensions = Array.isArray(range[0]) ? range : [range];
  return dimensions.length <= 8 && dimensions.every(dimension =>
    Array.isArray(dimension) && dimension.length === 2 && dimension.every(Number.isSafeInteger)) &&
    dimensions.reduce((size, [left, right]) => size * (Math.abs(left - right) + 1), 1) === width;
}

export function livePackedSelection(range: LivePackedRange | undefined, select: unknown) {
  if (!range || typeof select !== "string") return;
  const parts = [...select.matchAll(/\[(-?\d+)(?::(-?\d+))?\]/g)];
  const dimensions = packedDimensions(range);
  if (!parts.length || parts.length > dimensions.length || parts.map(part => part[0]).join("") !== select ||
      parts.slice(0, -1).some(part => part[2] !== undefined)) return;
  const prefix = parts.slice(0, -1).map(part => Number(part[1]));
  const last = parts.at(-1)!;
  const first = Number(last[1]);
  const end = Number(last[2] ?? last[1]);
  if (![...prefix, first, end].every(Number.isSafeInteger)) return;
  const startRange = packedCoordinateRange(dimensions, [...prefix, first]);
  const endRange = packedCoordinateRange(dimensions, [...prefix, end]);
  if (!startRange || !endRange || startRange[0] < endRange[0]) return;
  const width = dimensions.reduce((size, [left, right]) => size * (Math.abs(left - right) + 1), 1);
  const suffix = prefix.map(index => `[${index}]`).join("") + (first === end ? `[${first}]` : `[${first}:${end}]`);
  return { start: width - startRange[0] - 1, end: width - endRange[1], suffix };
}

function resolveLiveIndex(body: string, snapshot: LiveSnapshot, locals?: LiveFrameLocals, queue?: string) {
  const arrays = liveUnpackedOperands(snapshot.values, Object.entries(snapshot.sampleShapes ?? {}), snapshot);
  const shapeFor = (name: string) => locals && Object.hasOwn(locals.values, name)
    ? locals.shapes?.[name] : arrays.selection(name)?.shape ?? snapshot.sampleShapes?.[name];
  const parsed = parseAssertionExpression(body, undefined, {
    packedDimensions: name => shapeFor(name)?.dimensions,
    constantInteger: constantLiveInteger,
    unpackedRank: name => locals && Object.hasOwn(locals.values, name) ? undefined : arrays.rank(name),
    bindUnpacked: arrays.bind,
    associativeKey: name => locals && Object.hasOwn(locals.values, name) ? undefined : arrays.associativeKey(name),
    bindAssociative: arrays.bindAssociative,
    collectionSize: arrays.collectionSize,
    collectionExists: arrays.collectionExists,
    queueLast: arrays.queueLast,
    queueIndex: queue === undefined ? undefined : arrays.queueLast(queue),
  });
  if (arrays.error()) throw Error(arrays.error());
  if (!parsed || parsed.sampledCalls.size) return;
  const operands = parsed.operands.map(name => {
    const local = locals && Object.hasOwn(locals.values, name);
    const shape = shapeFor(name);
    const selection = arrays.selection(name);
    const editRange = local ? undefined : snapshot.forceRanges?.[name] ?? snapshot.depositRanges?.[name];
    const packedRange = shape?.range ?? (editRange && typeof editRange[0] === "number" ? editRange as PackedDimension : undefined);
    if (name === "$tick" && !local)
      return { sample: () => BigInt(snapshot.tick).toString(2).padStart(64, "0"),
        width: 64, signed: false, range: [63, 0] as PackedDimension };
    if (!selection && !local && !Object.hasOwn(snapshot.values, name))
      throw Error("Index signal is not sampled: " + name);
    const width = selection?.width ?? (local ? locals.values[name] : snapshot.values[name]).length;
    const range: PackedDimension | undefined = shape?.dimensions ? [width - 1, 0] : packedRange;
    return {
      sample: (): string | undefined => local ? locals.values[name] : arrays.read(name, snapshot, readOperand),
      width, signed: shape?.signed ?? false, range,
    };
  });
  const readOperand = (id: number): TraceOperand => {
    const { sample, width, signed, range } = operands[id];
    return { bits: sample(), width, signed, range };
  };
  for (const { value } of parsed.operations) {
    if (value.op !== "bitSelect" && value.op !== "indexedPartSelect") continue;
    if (!operands[value.args[0]].range)
      throw Error("Index operand selections require an advertised packed range for " + parsed.operands[value.args[0]] + ".");
  }
  const result = evaluateTraceValue(parsed.result, undefined, readOperand);
  const index = result && traceInteger(result.bits, result.signed);
  if (index === undefined) throw Error("Use a known integral index in the paused snapshot.");
  const base = Number(index);
  if (!Number.isSafeInteger(base)) return;
  return base;
}

function splitLiveSelectors(input: unknown) {
  if (typeof input !== "string" || input.length > 4096) return;
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === "\\") index++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (depth && char === '"') {
      quoted = true;
      continue;
    }
    if (char === "[") {
      if (depth++ === 0) start = index + 1;
    } else if (char === "]") {
      if (depth === 0) return;
      if (--depth === 0) parts.push(input.slice(start, index).trim());
    } else if (depth === 0 && !/\s/.test(char)) return;
  }
  if (!depth && !quoted && parts.length && parts.every(Boolean)) return parts;
}

/** Resolve integral selectors from the paused snapshot before editing or scheduling. */
export function resolveLivePackedSelection(range: LivePackedRange | undefined, input: unknown, snapshot: LiveSnapshot,
  locals?: LiveFrameLocals) {
  const fixed = livePackedSelection(range, input);
  if (fixed || !range) return fixed;
  const parts = splitLiveSelectors(input);
  const dimensions = packedDimensions(range);
  if (!parts || parts.length > dimensions.length) return;
  const coordinates: string[] = [];
  for (const [axis, body] of parts.entries()) {
    const fixedPart = /^-?\d+(?::-?\d+)?$/.test(body);
    if (fixedPart) {
      coordinates.push("[" + body + "]");
      continue;
    }
    const indexed = /^(.*?)\s*([+-]):\s*(\d+)\s*$/.exec(body);
    const base = resolveLiveIndex(indexed ? indexed[1] : body, snapshot, locals);
    if (base === undefined) return;
    if (!indexed) {
      coordinates.push(`[${base}]`);
      continue;
    }
    const width = Number(indexed[3]);
    const [left, right] = dimensions[axis];
    if (!Number.isSafeInteger(width) || width < 1 || width > Math.abs(left - right) + 1) return;
    const end = base + (indexed[2] === "+" ? width - 1 : 1 - width);
    const low = Math.min(base, end);
    const high = Math.max(base, end);
    coordinates.push(left <= right ? `[${low}:${high}]` : `[${high}:${low}]`);
  }
  return livePackedSelection(range, coordinates.join(""));
}

export function liveSignalEditArrays(snapshot: LiveSnapshot, catalogue: readonly string[]) {
  const arrays = new Map<string, { bounds?: PackedDimension[]; example: string }>();
  for (const signal of catalogue) {
    const associative = snapshot.depositAssociative && Object.hasOwn(snapshot.depositAssociative, signal)
      ? associativeDepositMember(signal) : undefined;
    if (associative) {
      if (!arrays.has(associative.root))
        arrays.set(associative.root, { example: "[" + associative.key + "]" });
      continue;
    }
    const unpacked = snapshot.sampleShapes?.[signal]?.unpacked;
    const member = unpacked && sampledUnpackedMember(signal);
    if (member && !arrays.has(member.name))
      arrays.set(member.name, { bounds: unpacked.dimensions ?? [unpacked.range!], example: signal.slice(member.name.length) });
  }
  return arrays;
}

function associativeDepositMember(signal: string) {
  const member = sampledAssociativeMember(signal);
  return member && signal.length <= 4096 && isVcsLiveSignal(member.root) ? member : undefined;
}

function verifyLiveDepositCatalogue(snapshot: LiveSnapshot, prior: LiveSnapshot) {
  if (!isDeepStrictEqual(snapshot.associativeCatalogues, prior.associativeCatalogues) ||
      !isDeepStrictEqual(snapshot.associativeDefaults, prior.associativeDefaults))
    return false;
  if (snapshot.associativeCatalogues === undefined || snapshot.tick === prior.tick)
    return isDeepStrictEqual(snapshot.depositSignals, prior.depositSignals) &&
      isDeepStrictEqual(snapshot.depositRanges, prior.depositRanges) &&
      isDeepStrictEqual(snapshot.depositAssociative, prior.depositAssociative);
  const registry = snapshot.depositAssociative!;
  const previous = prior.depositAssociative!;
  const discovered = new Set(Object.keys(registry).filter(name => !Object.hasOwn(previous, name)));
  for (const name of discovered) {
    const member = associativeDepositMember(name);
    if (!member || !Object.hasOwn(snapshot.associativeCatalogues, member.root) || snapshot.values[registry[name]] !== "1")
      return false;
  }
  return Object.entries(previous).every(([name, presence]) => Object.hasOwn(registry, name) && registry[name] === presence) &&
    isDeepStrictEqual(snapshot.depositSignals?.filter(name => !discovered.has(name)), prior.depositSignals) &&
    isDeepStrictEqual(Object.fromEntries(Object.entries(snapshot.depositRanges ?? {}).filter(([name]) => !discovered.has(name))),
      prior.depositRanges ?? {});
}

function statementSampleBinding(snapshot: LiveSnapshot) {
  const { depositSignals, depositRanges, depositCollections, queueCollections, depositAssociative, associativeDefaults,
    associativeCatalogues, stringKeySamples, sampleShapes } = snapshot;
  return { depositSignals, depositRanges, depositCollections, queueCollections, depositAssociative, associativeDefaults,
    associativeCatalogues, stringKeySamples, sampleShapes };
}

function liveDepositCollection(snapshot: LiveSnapshot, signal: string) {
  if (!snapshot.depositCollections) return;
  const member = sampledUnpackedMember(signal);
  if (!member || !Object.hasOwn(snapshot.depositCollections, member.name)) return;
  const bits = snapshot.values[snapshot.depositCollections[member.name]];
  return { index: member.indices[0], size: BigInt("0b" + bits) };
}

export function liveDepositElementPresent(snapshot: LiveSnapshot, signal: string) {
  if (snapshot.depositAssociative && Object.hasOwn(snapshot.depositAssociative, signal))
    return snapshot.values[snapshot.depositAssociative[signal]] === "1";
  const collection = liveDepositCollection(snapshot, signal);
  return !collection || BigInt(collection.index) < collection.size;
}

export function resolveLiveSignalEditTarget(snapshot: LiveSnapshot, mode: LiveSignalEdit["mode"],
  name: unknown, input: unknown, locals?: LiveFrameLocals, allowAbsent = false) {
  const catalogue = mode === "deposit" ? snapshot.depositSignals : snapshot.forceSignals;
  if (typeof name !== "string" || !catalogue) throw Error("The live harness does not expose this signal for " + mode + ".");
  let signal = name;
  let select = input;
  if (!catalogue.includes(signal)) {
    const array = liveSignalEditArrays(snapshot, catalogue).get(name);
    if (!array) throw Error("The live harness does not expose this signal for " + mode + ".");
    const parts = splitLiveSelectors(select);
    const rank = array.bounds?.length ?? 1;
    if (!parts || parts.length < rank)
      throw Error("Choose one index for each unpacked dimension before selecting packed bits.");
    if (!array.bounds) {
      const byteKey = snapshot.associativeCatalogues?.[name]?.stringEncoding === "bytes";
      const key = associativeStringKey(parts[0], byteKey) ?? liveStringKey(snapshot, parts[0], byteKey ? "bytes" : "utf8") ??
        (/^-?\d+$/.test(parts[0]) ? Number(parts[0]) : resolveLiveIndex(parts[0], snapshot, locals));
      if (key === undefined || (typeof key === "number" && !Number.isSafeInteger(key)))
        throw Error("Enter a known integer index or a quoted string key.");
      signal += `[${key}]`;
      if (!catalogue.includes(signal) || !snapshot.depositAssociative || !Object.hasOwn(snapshot.depositAssociative, signal))
        throw Error("The live harness does not expose this associative key for Deposit.");
    } else {
      const indices = array.bounds.map(([left, right], axis) => {
        const body = parts[axis];
        const index = /^-?\d+$/.test(body) ? Number(body) : resolveLiveIndex(body, snapshot, locals, name);
        if (index === undefined || !Number.isSafeInteger(index) || index < Math.min(left, right) || index > Math.max(left, right))
          throw Error("Choose an element within the declared unpacked array bounds.");
        return `[${index}]`;
      });
      signal += indices.join("");
      const member = snapshot.sampleShapes?.[signal]?.unpacked;
      if (!catalogue.includes(signal) || !member || !isDeepStrictEqual(member.dimensions ?? [member.range], array.bounds))
        throw Error("The live harness does not expose this array element for " + mode + ".");
    }
    const packed = parts.slice(rank);
    select = packed.length ? packed.map(part => `[${part}]`).join("") : undefined;
  }
  if (mode === "deposit" && !allowAbsent && !liveDepositElementPresent(snapshot, signal))
    throw Error("This collection element is absent at the current pause.");
  const ranges = mode === "deposit" ? snapshot.depositRanges : snapshot.forceRanges;
  const selection = resolveLivePackedSelection(ranges?.[signal], select, snapshot, locals);
  if (select !== undefined && !selection)
    throw Error("Choose a bit or slice within the declared range and in declaration order.");
  return { signal, selection, width: selection ? selection.end - selection.start : snapshot.values[signal].length };
}

function liveForceMask(snapshot: LiveSnapshot, signal: string) {
  return snapshot.forceMasks?.[signal] ??
    (snapshot.forcedSignals?.includes(signal) ? "1" : "0").repeat(snapshot.values[signal].length);
}

interface LiveCallFrame {
  caller: string;
  callee: string;
  file: string;
  line: number;
  column: number;
}

interface LiveFrameLocals {
  routine: string;
  editable?: string[];
  shapes?: Record<string, LocalOperandShape>;
  values: Record<string, string>;
}

function parseFrameLocals(raw: unknown): LiveFrameLocals | undefined {
  if (raw === undefined) return;
  if (!raw || typeof raw !== "object")
    throw Error("Invalid Verilator local variable sample.");
  const { routine, values, editable, shapes } = raw as Record<string, unknown>;
  if (typeof routine !== "string" || !/^[A-Za-z_$][\w$]{0,127}$/.test(routine) ||
      typeof values !== "string" || values.length > 64 * (129 + 4096))
    throw Error("Invalid Verilator local variable sample.");
  const fields = values.split(",");
  if (fields.length > 64) throw Error("Too many Verilator local variables.");
  const locals = Object.create(null) as Record<string, string>;
  for (const field of fields) {
    const match = /^([A-Za-z_][\w$]{0,127})=([01xXzZ]{1,4096})$/.exec(field);
    if (!match || Object.hasOwn(locals, match[1]))
      throw Error("Invalid Verilator local variable sample.");
    locals[match[1]] = match[2].toLowerCase();
  }
  if (editable !== undefined && (!Array.isArray(editable) || editable.length > 64 ||
      new Set(editable).size !== editable.length ||
      editable.some(name => typeof name !== "string" || !Object.hasOwn(locals, name))))
    throw Error("Invalid editable Verilator local variables.");
  if (shapes !== undefined && !isLocalOperandShapes(shapes,
      Object.fromEntries(Object.entries(locals).map(([name, bits]) => [name, bits.length]))))
    throw Error("Invalid Verilator local variable declarations.");
  return { routine, values: locals, ...(editable === undefined ? {} : { editable: editable as string[] }),
    ...(shapes === undefined ? {} : { shapes: shapes as Record<string, LocalOperandShape> }) };
}

interface VcsLiveOptions {
  signals: readonly string[];
  signalChangeBreakpoints?: readonly string[];
  recording?: string;
  statementScopes?: readonly string[];
}

export interface LiveLaunchOptions {
  workingDirectory?: string;
  plusargs?: readonly string[];
  stimulusFiles?: readonly string[];
  checkpointPath?: string;
  relocateCheckpoint?: boolean;
  externalServiceSocket?: string;
  externalExchangeJournal?: string;
  externalExchangeLookup?: boolean;
  externalPushResume?: boolean;
}

const vcsControlArg =
  /^\+wave_(?:watch|execution_events|statement_scope|break_on_change)(?:=|$)/;

export function parseLiveLaunch(value: unknown): LiveLaunchOptions {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Use a JSON object for the simulation launch options.");
  const { workingDirectory, plusargs, stimulusFiles, checkpointPath, relocateCheckpoint, externalServiceSocket, externalExchangeJournal,
    externalExchangeLookup, externalPushResume } =
    value as LiveLaunchOptions;
  const validPaths = (entry: unknown) =>
    typeof entry === "string" &&
    entry.trim().length > 0 &&
    !entry.includes("\0");
  if (
    Object.keys(value).some(
      (key) => !["workingDirectory", "plusargs", "stimulusFiles", "checkpointPath", "relocateCheckpoint", "externalServiceSocket",
        "externalExchangeJournal", "externalExchangeLookup", "externalPushResume"].includes(key),
    ) ||
    (workingDirectory !== undefined && !validPaths(workingDirectory)) ||
    (checkpointPath !== undefined && !validPaths(checkpointPath)) ||
    (relocateCheckpoint !== undefined && (typeof relocateCheckpoint !== "boolean" || (relocateCheckpoint && !checkpointPath))) ||
    (externalServiceSocket !== undefined && !validPaths(externalServiceSocket)) ||
    (externalExchangeJournal !== undefined && (!validPaths(externalExchangeJournal) || externalServiceSocket === undefined)) ||
    (externalExchangeLookup !== undefined && (typeof externalExchangeLookup !== "boolean" ||
      (externalExchangeLookup && externalExchangeJournal === undefined))) ||
    (externalPushResume !== undefined && (typeof externalPushResume !== "boolean" ||
      (externalPushResume && externalExchangeJournal === undefined))) ||
    (plusargs !== undefined &&
      (!Array.isArray(plusargs) ||
        !plusargs.every(
          (arg) => validPaths(arg) && arg.startsWith("+") && arg.length > 1,
        ))) ||
    (stimulusFiles !== undefined &&
      (!Array.isArray(stimulusFiles) || !stimulusFiles.every(validPaths)))
  )
    throw Error(
      "Use paths for workingDirectory, checkpointPath, and external service settings. External recovery requires a journal.",
    );
  return { workingDirectory, plusargs, stimulusFiles, ...(checkpointPath === undefined ? {} : { checkpointPath }),
    ...(relocateCheckpoint === undefined ? {} : { relocateCheckpoint }),
    ...(externalServiceSocket === undefined ? {} : { externalServiceSocket }),
    ...(externalExchangeJournal === undefined ? {} : { externalExchangeJournal }),
    ...(externalExchangeLookup === undefined ? {} : { externalExchangeLookup }),
    ...(externalPushResume === undefined ? {} : { externalPushResume }) };
}

const legacyVcsWatches = 64;

export function isVcsLiveSignal(signal: string) {
  return (
    signal.length <= 4096 &&
    /^[A-Za-z_$][\w$]*(?:\[-?\d+\])?(?:\.[A-Za-z_$][\w$]*(?:\[-?\d+\])?)*\.[A-Za-z_$][\w$]*(?:\[-?\d+\])*$/.test(
      signal,
    )
  );
}

const vcsFramePrefix = "wave-workbench ";

const statementEventKinds = [
  "assignment-entered",
  "branch-taken",
  "assignment-evaluated",
  "assignment-committed",
  "assignment-superseded",
] as const;
export const LIVE_EXECUTION_BUFFER_LIMIT = 2048;
type LiveWriteProbe = { instance: string; signal: string; statementId: string };
type StatementEventKind = (typeof statementEventKinds)[number];
type ExecutionReplayMatch =
  | "matched"
  | "liveCoverageIncomplete"
  | "recordingCoverageIncomplete"
  | "eventSequenceDiffers";

export function matchLiveExecution(
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  live: ReturnType<LiveTraceSession["executionWindow"]>,
  primary: boolean,
): ExecutionReplayMatch {
  const { coverage } = live;
  if (
    !coverage.available ||
    coverage.missingOrdinals ||
    coverage.olderEventsDiscarded ||
    coverage.responseOmitted
  )
    return "liveCoverageIncomplete";
  const sequenceMatches = (events: readonly ExecutionEvent[]) =>
    isDeepStrictEqual(
      events,
      recording.events.map(
        ({ source: _source, resolvedExternalSteps: _external, ...event }) =>
          event,
      ),
    )
      ? "matched"
      : "eventSequenceDiffers";
  if (coverage.valueChangeEvents) {
    if (
      recording.waveformMatch !== "verified" ||
      recording.observationCoverage?.status !== "complete" ||
      recording.truncated
    )
      return "recordingCoverageIncomplete";
    if (recording.observationCoverage.noPriorOverrides !== coverage.noPriorOverrides)
      return "eventSequenceDiffers";
    return sequenceMatches(live.events);
  }
  const declared = recording.coverage.declared;
  if (
    recording.waveformMatch !== "verified" ||
    !(primary
      ? recording.coverage.status === "complete"
      : hasWriteEventCoverage(recording.coverage)) ||
    !declared ||
    (primary && BigInt(declared.start) > BigInt(recording.start)) ||
    recording.truncated
  )
    return "recordingCoverageIncomplete";
  // Secondary replay streams retain process events for declared writers only.
  const events = primary
    ? live.events
    : live.events.filter(
        (event) =>
          event.signal !== undefined ||
          declared.writers.includes(event.processId),
      );
  return sequenceMatches(events);
}

export function isStatementEventKind(
  value: unknown,
): value is StatementEventKind {
  return statementEventKinds.some((kind) => kind === value);
}
export type LiveBreakpoint =
  | { signal: string; value: string }
  | {
      instance: string;
      statementId: string;
      eventKind: StatementEventKind;
      timing?: ExecutionEvent["timing"];
    };

type CollectionRead = { path: string; width: number; tick: string; ordinal?: number; associative: boolean };
type CollectionReadResult = string | null | undefined;
export type CollectionReadEvidence = { path: string; width: number; value: CollectionReadResult };
function timeEntrySampleSha256(snapshot: LiveSnapshot) {
  const sorted = (fields: Record<string, string> = {}) => Object.entries(fields).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0);
  return createHash("sha256").update(JSON.stringify([
    snapshot.tick, snapshot.scale, sorted(snapshot.values), sorted(snapshot.depositAssociative),
    snapshot.nextEventOrdinal, snapshot.nextExternalOrdinal,
  ])).digest("hex");
}
type ReplayTimeEntries = {
  target?: LiveSnapshot;
  reads: ReadonlyMap<string, CollectionReadEvidence[]>;
};
type StatementSample = {
  values: LiveSnapshot["values"];
  beforeDeposit?: LiveSnapshot["values"];
  beforeDepositLocals?: LiveFrameLocals;
  editBinding?: ReturnType<typeof statementSampleBinding>;
  callStack?: LiveCallFrame[];
  frameLocals?: LiveFrameLocals;
};
type RecordedExecution = { event: ExecutionEvent; statement?: StatementSample };
const lastExecutionTick = 99999999999999999999n;

function restoreStatementSample(sample: StatementSample): StatementSample {
  const locals = (frame?: LiveFrameLocals) => frame && {
    ...frame, values: Object.assign(Object.create(null), frame.values),
  };
  return {
    ...sample, callStack: sample.callStack, frameLocals: locals(sample.frameLocals),
    ...(Object.hasOwn(sample, "beforeDeposit") && { beforeDepositLocals: locals(sample.beforeDepositLocals) }),
    editBinding: sample.editBinding && statementSampleBinding(sample.editBinding as LiveSnapshot),
  };
}
export type QueryCollectionElement = (path: string, width: number) => Promise<CollectionReadResult>;

export class LiveTraceSession {
  private writeProbes?: Map<string, ReadonlySet<string>>;
  private nativeStatementScopes?: ReadonlySet<string>;
  private writeProbeIds?: ReadonlySet<string>;
  readonly id = randomUUID();
  private readonly child: ChildProcessWithoutNullStreams;
  private waiting?: {
    command: string;
    refreshTimeout: () => void;
    resolve: (snapshot: LiveSnapshot) => void;
    catalogue?: (names: string[]) => void;
    collectionRead?: CollectionRead & { resolve(bits: CollectionReadResult): void };
    fileReply?: { tick: string; operation: "checkpoint" | "output" };
    signalEdit?: LiveSignalEdit;
    scheduledEdits?: ScheduledLiveSignalEdit[];
    reject: (error: Error) => void;
  };
  private pendingCollectionRead?: Promise<CollectionReadResult>;
  private events: ExecutionEvent[] = [];
  private executionHistory?: LiveExecutionHistory<RecordedExecution>;
  private discardedEvents = 0;
  private discardedThrough?: string;
  private missingOrdinals = 0;
  private nextEventOrdinal = 0;
  private snapshot?: LiveSnapshot;
  private statementSnapshot?: LiveSnapshot;
  private statementProbe?: { snapshot: LiveSnapshot; event: ExecutionEvent; locals?: Record<string, string> };
  private timeEntrySnapshot?: LiveSnapshot;
  private signalChangePause?: { snapshot: LiveSnapshot; event: ExecutionEvent };
  private readonly conditionSampleSignals = new Set<string>();
  private readonly signalChangeStopSignals: Set<string>;
  private get pausedSnapshot() {
    return this.statementSnapshot ?? this.signalChangePause?.snapshot ?? this.timeEntrySnapshot ?? this.snapshot;
  }
  private readonly statementSamples = new Map<number, StatementSample>();
  private replayStatement?: number;
  private stepAtStatement = false;
  private lastStatementPause?: number;
  private snapshots: LiveSnapshot[] = [];
  private uninterruptedValueCallbacks = true;
  private discardedSnapshots = 0;
  private breakpoint?: LiveBreakpoint;
  private breakHit?: LiveBreakpoint;
  private breakEvent?: ExecutionEvent;
  private sourceReplayCursor?: ExecutionEvent;
  private advancing = false;
  private matchingEvent?: ExecutionEvent;
  private debugStatements: {
    event: ExecutionEvent;
    evaluate: (snapshot: LiveSnapshot) => number | undefined;
  }[] = [];
  private debugHit?: number;
  private debugValueHit?: { id: number; event: ExecutionEvent };
  private debugBreakpoints?: {
    statement(
      event: ExecutionEvent,
    ): {
      sample(snapshot: LiveSnapshot, locals?: Record<string, string>): number | undefined;
      query?(snapshot: LiveSnapshot, locals: Record<string, string> | undefined, query: QueryCollectionElement):
        Promise<number | undefined>;
    } | undefined;
    sample(snapshot: LiveSnapshot, previous?: LiveSnapshot, query?: QueryCollectionElement):
      number | undefined | Promise<number | undefined>;
    nextTimeStop?(snapshot: LiveSnapshot): bigint | undefined;
    timeSlotEntry?(snapshot: LiveSnapshot, query?: QueryCollectionElement):
      number | undefined | Promise<number | undefined>;
    valueChange?(event: ExecutionEvent, snapshot?: LiveSnapshot): number | undefined;
  };
  private readonly stopListeners = new Set<() => void>();
  private waveHistory = new LiveWaveHistory();
  private checkpointWriter?: (
    tick: string,
    save: (directory: string) => ReturnType<typeof saveLiveCheckpoint>,
  ) => Promise<void>;
  private readonly sampleStarts = new Map<string, string>();
  private readonly sampleShapes = new Map<string, LocalOperandShape>();
  private readonly driverChangeMasks = new Map<string, string>();
  private readonly waveListeners = new Set<() => void>();
  private state: "paused" | "running" | "stepping" | "exited" | "error" =
    "paused";
  private failure?: string;
  private harnessSha256?: string;
  private runInputs: TraceRuntimeInputs;
  private run?: Promise<void>;
  private replaying = false;
  private repeatedTick = false;
  private signalEditBase = 0;
  private scheduledEdits: ScheduledLiveSignalEdit[] = [];
  restoredBreakpoints?: Readonly<LiveCheckpointBreakpoints> & { tick: string; replayHistory?: string };
  private signalEdits: (LiveSignalEdit & { tick: string; statementOrdinal?: number })[] = [];
  private nextExternalOrdinal = 0;
  private exchanging = false;
  private replayExternal: boolean;
  private readonly restoringCheckpoint: boolean;

  async writeReplayHistory(filename: string, metadata: unknown, operation: AbortSignal) {
    const snapshot = this.snapshot;
    if (!snapshot || this.repeatedTick || this.waveUpdate().historyFailure)
      throw Error("The simulation does not have a complete timeline for checkpoint replay.");
    const record = {
      version: this.executionHistory ? 2 : 1, metadata, signalEditBase: this.signalEditBase, signalEdits: this.signalEdits,
      scheduledEdits: this.scheduledEdits, events: this.events, statements: [...this.statementSamples],
      discardedEvents: this.discardedEvents, discardedThrough: this.discardedThrough,
      missingOrdinals: this.missingOrdinals,
    };
    const write = async function* (this: LiveTraceSession) {
      yield JSON.stringify(record) + "\n";
      const batch = [];
      for (const execution of this.executionHistory?.range(0n, lastExecutionTick) ?? []) {
        operation.throwIfAborted();
        batch.push(JSON.stringify({ execution }));
        if (batch.length === 128) {
          yield batch.join("\n") + "\n";
          batch.length = 0;
        }
      }
      if (batch.length) yield batch.join("\n") + "\n";
      const first = this.waveUpdate().firstTick;
      let start = first;
      while (start !== undefined) {
        operation.throwIfAborted();
        const page = await this.readWavePage(BigInt(start), BigInt(snapshot.tick), 256, operation);
        if (!page.samples.length) break;
        yield page.samples.map(sample => JSON.stringify(sample)).join("\n") + "\n";
        start = page.nextStart;
      }
    };
    await pipeline(Readable.from(write.call(this)), createGzip({ level: 1 }),
      createWriteStream(filename, { flags: "wx", mode: 0o600 }), { signal: operation });
  }

  async loadReplayHistory(filename: string) {
    this.requirePaused();
    const snapshot = this.snapshot!;
    const history = new LiveWaveHistory();
    const input = createReadStream(filename);
    const decoder = filename.endsWith(".gz") ? createGunzip() : undefined;
    const stream = decoder ?? input;
    const decompression = decoder && pipeline(input, decoder);
    void decompression?.catch(() => undefined);
    const readLines = async function* () {
      let pending = "";
      for await (const chunk of stream.setEncoding("utf8")) {
        const parts = (pending + chunk).split("\n");
        pending = parts.pop()!;
        yield* parts;
      }
      if (pending) yield pending;
    };
    let record;
    const archived = new LiveExecutionHistory<RecordedExecution>();
    let previousArchived: ExecutionEvent | undefined;
    let last: string | undefined;
    const starts = new Map<string, string>();
    let tail: LiveSnapshot[] = [];
    try {
      for await (const line of readLines()) {
        const item = JSON.parse(line);
        if (!record) {
          if ((item?.version !== 1 && item?.version !== 2) || !Number.isSafeInteger(item.signalEditBase) || item.signalEditBase < 0 ||
              !Array.isArray(item.signalEdits) || !Array.isArray(item.scheduledEdits) || !Array.isArray(item.events) ||
              item.events.length > LIVE_EXECUTION_BUFFER_LIMIT || !item.events.every(isExecutionEvent) ||
              !Array.isArray(item.statements) || !Number.isSafeInteger(item.missingOrdinals) ||
              !Number.isSafeInteger(item.discardedEvents))
            throw Error("Invalid checkpoint replay history header.");
          record = item;
          continue;
        }
        if (record.version === 2 && item?.execution) {
          const { event, statement } = item.execution;
          if (last !== undefined || !isExecutionEvent(event) ||
              (previousArchived && (event.ordinal <= previousArchived.ordinal ||
                BigInt(event.tick) < BigInt(previousArchived.tick))) ||
              (record.events[0] && (event.ordinal >= record.events[0].ordinal ||
                BigInt(event.tick) > BigInt(record.events[0].tick))))
            throw Error("Invalid archived execution event order.");
          archived.append({ event, statement });
          previousArchived = event;
          continue;
        }
        if (!item || typeof item.tick !== "string" || !/^\d{1,20}$/.test(item.tick) ||
            (last !== undefined && BigInt(item.tick) <= BigInt(last)) || BigInt(item.tick) > BigInt(snapshot.tick) ||
            !item.values || typeof item.values !== "object" || Array.isArray(item.values) ||
            !Object.values(item.values).every(value => typeof value === "string" && /^[01xz]+$/i.test(value)))
          throw Error("Invalid sample in the checkpoint replay history.");
        const sample = { tick: item.tick, values: item.values };
        last = sample.tick;
        for (const name of Object.keys(sample.values))
          if (!starts.has(name)) starts.set(name, last!);
        history.push(sample);
        tail.push({ ...snapshot, ...sample });
        if (tail.length === 512) tail = tail.slice(-256);
      }
      await decompression;
      const activeOrdinal = this.statementSnapshot ? this.breakEvent?.ordinal : undefined;
      const activeEvents = this.statementSnapshot ? this.sourceSlot(this.statementSnapshot.tick) : undefined;
      const archivedActive = this.statementSnapshot && [...archived.range(BigInt(this.statementSnapshot.tick),
        BigInt(this.statementSnapshot.tick))].map(item => item.event);
      if (!record || last !== snapshot.tick || !isDeepStrictEqual(tail.at(-1)?.values, snapshot.values) ||
          record.signalEditBase + record.signalEdits.length !== this.signalEditBase + this.signalEdits.length ||
          (record.events.at(-1)?.ordinal ?? previousArchived?.ordinal ?? -1) >= this.nextEventOrdinal ||
          (activeOrdinal !== undefined && !isDeepStrictEqual(activeEvents, [
            ...archivedActive || [], ...record.events.filter((event: ExecutionEvent) => event.tick === this.statementSnapshot!.tick),
          ])) ||
          history.overviewFrame().historyFailure)
        throw Error("The replay history does not match the restored simulation.");
      this.waveHistory.dispose();
      this.waveHistory = history;
      this.sampleStarts.clear();
      for (const [name, tick] of starts) this.sampleStarts.set(name, tick);
      this.snapshots = tail.slice(-256);
      this.discardedSnapshots = history.sampleCount - this.snapshots.length;
      this.events = record.events;
      this.statementSamples.clear();
      for (const [ordinal, sample] of record.statements)
        this.statementSamples.set(ordinal, restoreStatementSample(sample));
      if (record.version === 2) {
        this.executionHistory?.dispose();
        this.executionHistory = archived;
      }
      this.discardedEvents = record.discardedEvents;
      this.discardedThrough = record.discardedThrough;
      this.missingOrdinals = record.missingOrdinals;
      this.signalEditBase = record.signalEditBase;
      this.signalEdits = record.signalEdits;
      this.scheduledEdits = record.scheduledEdits;
      return record.metadata as unknown;
    } catch (error) {
      history.dispose();
      archived.dispose();
      throw error;
    } finally {
      stream.destroy();
      input.destroy();
    }
  }

  private constructor(
    private readonly executable: string,
    cwd: string,
    private readonly log: (message: string) => void,
    plusargs: readonly string[],
    private readonly vcs?: VcsLiveOptions,
    checkpointState?: string,
    checkpointOrdinal?: number,
    outputDirectory?: string,
    privateCheckpoint?: boolean,
    private readonly exchanges?: LiveExchanges,
    externalOrdinal?: number,
  ) {
    this.nextEventOrdinal = checkpointOrdinal ?? 0;
    this.nextExternalOrdinal = externalOrdinal ?? 0;
    this.replayExternal = Boolean(privateCheckpoint);
    this.restoringCheckpoint = checkpointState !== undefined;
    this.runInputs = { workingDirectory: cwd, plusargs };
    this.signalChangeStopSignals = new Set(vcs?.signalChangeBreakpoints);
    const args = [
      ...plusargs,
      ...(vcs?.signals.map((signal) => "+wave_watch=" + signal) ?? []),
      ...(vcs?.signalChangeBreakpoints?.map(signal => "+wave_break_on_change=" + signal) ?? []),
    ];
    if (vcs?.recording) args.push("+wave_execution_events=" + vcs.recording);
    for (const scope of vcs?.statementScopes ?? [])
      args.push("+wave_statement_scope=" + scope);
    this.child = spawn(executable, args, {
      cwd,
      env: {
        ...process.env,
        WAVE_WORKBENCH_LIVE: "1",
        WAVE_WORKBENCH_LIVE_WRITE_PROBES: "1",
        WAVE_WORKBENCH_CHECKPOINT_RESTORE: checkpointState,
        WAVE_WORKBENCH_OUTPUT_DIRECTORY: outputDirectory,
        WAVE_WORKBENCH_PRIVATE_CHECKPOINT: privateCheckpoint ? "1" : undefined,
        ...(vcs ? { WAVE_WORKBENCH_VPI_LIVE: "1" } : {}),
      },
      windowsHide: true,
    });
    exchanges?.retain();
    this.child.stderr.setEncoding("utf8").on("data", log);
    this.child.on("error", (error) => this.fail(error));
    this.child.stdin.on("error", (error) => this.fail(error));
    this.child.on("close", () => {
      exchanges?.release();
      if (outputDirectory)
        void rm(outputDirectory, { recursive: true, force: true }).catch(error => log(String(error)));
      if (this.waiting)
        this.fail(Error("The live simulation closed before its reply."));
      if (this.state !== "error") this.state = "exited";
      if (!this.run) this.notifyStop();
    });
    const lines = createInterface({
      input: this.child.stdout,
      crlfDelay: Infinity,
    });
    lines.on("line", (line) => {
      try {
        if (vcs && !line.startsWith(vcsFramePrefix)) {
          log(line);
          return;
        }
        const frame = JSON.parse(
          vcs ? line.slice(vcsFramePrefix.length) : line,
        );
        if (frame.collectionRead !== undefined || this.waiting?.collectionRead) {
          const request = this.waiting?.collectionRead;
          const reply = frame.collectionRead;
          if (!request || !reply || reply.path !== request.path || reply.tick !== request.tick ||
              reply.statementOrdinal !== request.ordinal ||
              (reply.absent !== undefined && (reply.absent !== true || !request.associative || reply.bits !== null)) ||
              (reply.bits !== null &&
                (typeof reply.bits !== "string" || reply.bits.length !== request.width || !/^[01xz]+$/i.test(reply.bits))))
            throw Error("The collection read reply does not match the paused query.");
          request.resolve(reply.absent ? null : reply.bits ?? undefined);
          return;
        }
        if (frame.externalExchange !== undefined) {
          void this.externalExchange(frame.externalExchange).catch(error => {
            this.fail(error instanceof Error ? error : Error(String(error)));
            this.dispose();
          });
          return;
        }
        if (vcs && typeof frame.error === "string") throw Error(frame.error);
        if (vcs && typeof frame.sampleError === "string") {
          this.waiting?.reject(Error(frame.sampleError));
          return;
        }
        const signalEdit = this.waiting?.signalEdit;
        const scheduledEdits = this.waiting?.scheduledEdits;
        if (scheduledEdits && typeof frame.scheduledEditError === "string")
          throw Error(frame.scheduledEditError);
        const editError = signalEdit?.mode === "deposit" ? frame.depositError : frame.forceError;
        if (!vcs && signalEdit && typeof editError === "string") {
          this.waiting?.reject(Error(editError));
          return;
        }
        if (!vcs && this.waiting?.fileReply) {
          const { tick, operation } = this.waiting.fileReply;
          const error = frame[operation === "checkpoint" ? "checkpointError" : "outputError"];
          if (typeof error === "string") {
            this.waiting.reject(Error(error));
            return;
          }
          const success = frame[operation === "checkpoint" ? "checkpointSaved" : "outputExported"];
          if (success !== true || frame.tick !== tick || !this.snapshot)
            throw Error("The live " + operation + " reply does not match the paused tick.");
          this.waiting.resolve(this.snapshot);
          return;
        }
        if (vcs && Array.isArray(frame.sampleCandidates)) {
          if (
            !this.waiting?.catalogue ||
            frame.sampleCandidates.length > 1500 ||
            !frame.sampleCandidates.every(
              (name: unknown) => typeof name === "string",
            )
          )
            throw Error("Invalid simulation signal catalogue.");
          this.waiting.catalogue(frame.sampleCandidates);
          return;
        }
        if (frame.statementScopes !== undefined) {
          const scopes: unknown = frame.statementScopes;
          const requested = new Set(vcs?.statementScopes);
          if (this.nativeStatementScopes || this.snapshot || !isStatementScopes(scopes) ||
              scopes.length !== requested.size || !scopes.every((scope) => requested.has(scope)))
            throw Error("Invalid live native statement scopes.");
          this.nativeStatementScopes = new Set(scopes);
          return;
        }
        if (frame.writeProbes !== undefined) {
          const probes: unknown = frame.writeProbes;
          if (this.writeProbes || this.snapshot || !Array.isArray(probes) ||
              !probes.every((probe: LiveWriteProbe | undefined) =>
                probe && typeof probe.instance === "string" &&
                typeof probe.signal === "string" &&
                isVcsLiveSignal(probe.instance + "." + probe.signal) &&
                typeof probe.statementId === "string" &&
                /^[a-f0-9]{64}$/.test(probe.statementId)))
            throw Error("Invalid live write probe catalogue.");
          const bySignal = new Map<string, Set<string>>();
          const ids = new Set<string>();
          for (const { instance, signal, statementId } of probes as LiveWriteProbe[]) {
            const name = instance + "." + signal;
            const sites = bySignal.get(name) ?? new Set<string>();
            sites.add(statementId);
            ids.add(statementId);
            bySignal.set(name, sites);
          }
          this.writeProbes = bySignal;
          this.writeProbeIds = ids;
          return;
        }
        if (frame.execution !== undefined) {
          if (this.waiting?.command.startsWith("advance-entry "))
            throw Error("The harness executed an event before the time-slot entry.");
          const event: unknown = frame.execution;
          const previous = this.events.at(-1);
          if (!isExecutionEvent(event))
            throw Error("Invalid live execution event.");
          if (
            event.ordinal < this.nextEventOrdinal ||
            (previous && BigInt(event.tick) < BigInt(previous.tick)) ||
            (this.snapshot && BigInt(event.tick) < BigInt(this.snapshot.tick))
          )
            throw Error("Live execution events are out of order.");
          this.missingOrdinals += event.ordinal - this.nextEventOrdinal;
          this.nextEventOrdinal = event.ordinal + 1;
          this.recordExecution(event);
          const signal = event.instance + "." + event.signal;
          let conditionSample: LiveSnapshot | undefined;
          if (frame.conditionValues !== undefined) {
            const values: unknown = frame.conditionValues;
            const previous = this.snapshot;
            if (!this.advancing || !previous || event.kind !== "signal-value-changed" ||
                !this.conditionSampleSignals.has(signal) || !values ||
                typeof values !== "object" || Array.isArray(values) ||
                Object.keys(values).length !== Object.keys(previous.values).length ||
                !Object.entries(values).every(([name, bits]) => Object.hasOwn(previous.values, name) &&
                  typeof bits === "string" && bits.length === previous.values[name].length && /^[01xz]+$/i.test(bits)))
              throw Error("Invalid live signal breakpoint condition sample.");
            conditionSample = { ...previous, tick: event.tick, values: values as LiveSnapshot["values"] };
          }
          if (this.advancing && this.debugBreakpoints) {
            if (event.kind === "signal-value-changed" &&
                !this.signalChangeStopSignals.has(signal)) {
              const hit = this.debugBreakpoints.valueChange?.(event, conditionSample);
              if (hit !== undefined && !this.debugValueHit)
                this.debugValueHit = { id: hit, event };
            }
            const evaluate = this.debugBreakpoints.statement(event)?.sample;
            if (evaluate && !(this.snapshot?.interactiveStatements && event.kind === "assignment-entered"))
              this.debugStatements.push({ event, evaluate });
          }
          const breakpoint = this.breakpoint;
          if (
            this.advancing &&
            !this.matchingEvent &&
            breakpoint &&
            "statementId" in breakpoint &&
            event.instance === breakpoint.instance &&
            event.statementId === breakpoint.statementId &&
            event.kind === breakpoint.eventKind &&
            (breakpoint.timing === undefined ||
              event.timing === breakpoint.timing)
          ) {
            this.matchingEvent = event;
          }
          return;
        }
        const snapshot = frame.snapshot as LiveSnapshot | undefined;
        if (
          snapshot?.schemaVersion !== undefined &&
          snapshot.schemaVersion !== 1
        )
          throw Error("Unsupported live simulation snapshot schema.");
        if (
          !snapshot ||
          !/^\d{1,20}$/.test(snapshot.tick) ||
          typeof snapshot.done !== "boolean" ||
          (snapshot.executionEvents !== undefined &&
            typeof snapshot.executionEvents !== "boolean") ||
          (snapshot.valueChangeEvents !== undefined &&
            typeof snapshot.valueChangeEvents !== "boolean") ||
          (snapshot.overrideEvents !== undefined && typeof snapshot.overrideEvents !== "boolean") ||
          (snapshot.driverSamples !== undefined && typeof snapshot.driverSamples !== "boolean") ||
          (snapshot.driverChangeSamples !== undefined && typeof snapshot.driverChangeSamples !== "boolean") ||
          (snapshot.statementEntryEvents !== undefined &&
            typeof snapshot.statementEntryEvents !== "boolean") ||
          (snapshot.interactiveStatements !== undefined && (typeof snapshot.interactiveStatements !== "boolean" ||
            (snapshot.interactiveStatements && !snapshot.statementEntryEvents))) ||
          (snapshot.nbaCommitEvents !== undefined &&
            typeof snapshot.nbaCommitEvents !== "boolean") ||
          (snapshot.modportCommitEvents !== undefined &&
            typeof snapshot.modportCommitEvents !== "boolean") ||
          (snapshot.blockingCommitEvents !== undefined &&
            typeof snapshot.blockingCommitEvents !== "boolean") ||
          (snapshot.dynamicSampling !== undefined &&
            typeof snapshot.dynamicSampling !== "boolean") ||
          (snapshot.sampleCatalogue !== undefined &&
            typeof snapshot.sampleCatalogue !== "boolean") ||
          (snapshot.watchLimit !== undefined &&
            (!vcs || !Number.isSafeInteger(snapshot.watchLimit) || snapshot.watchLimit < 1)) ||
          (snapshot.collectionReads !== undefined &&
            (typeof snapshot.collectionReads !== "boolean" || (vcs && snapshot.collectionReads))) ||
          (snapshot.timeBreakpoints !== undefined &&
            typeof snapshot.timeBreakpoints !== "boolean") ||
          (snapshot.timeSlotEntryBreakpoints !== undefined &&
            (typeof snapshot.timeSlotEntryBreakpoints !== "boolean" ||
              (snapshot.timeSlotEntryBreakpoints && !snapshot.timeBreakpoints))) ||
          (snapshot.timeSlotEntryCheckpoints !== undefined &&
            (typeof snapshot.timeSlotEntryCheckpoints !== "boolean" ||
              (snapshot.timeSlotEntryCheckpoints && (vcs || !snapshot.timeSlotEntryBreakpoints || !snapshot.persistentCheckpoints)))) ||
          (snapshot.signalChangeBreakpoints !== undefined &&
            (typeof snapshot.signalChangeBreakpoints !== "boolean" ||
              (snapshot.signalChangeBreakpoints && (!vcs || !snapshot.valueChangeEvents)))) ||
          (snapshot.signalConditionSamples !== undefined &&
            (typeof snapshot.signalConditionSamples !== "boolean" ||
              (snapshot.signalConditionSamples && (!vcs || !snapshot.valueChangeEvents)))) ||
          (snapshot.dynamicValueChangeEvents !== undefined &&
            (typeof snapshot.dynamicValueChangeEvents !== "boolean" ||
              (snapshot.dynamicValueChangeEvents && (!vcs || !snapshot.valueChangeEvents)))) ||
          (snapshot.dynamicSignalChangeBreakpoints !== undefined &&
            (typeof snapshot.dynamicSignalChangeBreakpoints !== "boolean" ||
              (snapshot.dynamicSignalChangeBreakpoints && (!vcs || !snapshot.signalChangeBreakpoints)))) ||
          (snapshot.persistentCheckpoints !== undefined && typeof snapshot.persistentCheckpoints !== "boolean") ||
          (snapshot.bufferedOutput !== undefined && typeof snapshot.bufferedOutput !== "boolean") ||
          (snapshot.chunkedOutput !== undefined && (typeof snapshot.chunkedOutput !== "boolean" ||
            (snapshot.chunkedOutput && (!snapshot.bufferedOutput || !snapshot.persistentCheckpoints)))) ||
          (snapshot.restoredCheckpoint !== undefined && typeof snapshot.restoredCheckpoint !== "boolean") ||
          typeof snapshot.scale !== "string" ||
          !snapshot.values ||
          typeof snapshot.values !== "object" ||
          Array.isArray(snapshot.values) ||
          !Object.values(snapshot.values).every(
            (value) => typeof value === "string" && /^[01xz]+$/i.test(value),
          )
        )
          throw Error("Invalid live simulation reply.");
        if (vcs) {
          const limit = Math.min(snapshot.watchLimit ?? legacyVcsWatches, maxVcsWatches);
          if (this.snapshot && this.snapshot.watchLimit !== snapshot.watchLimit)
            throw Error("The VCS watch limit changed during the session.");
          if (vcs.signals.length > limit || Object.keys(snapshot.values).length > limit)
            throw Error(`This VCS probe supports up to ${limit} sampled signals.`);
        }
        if (snapshot.nextEventOrdinal !== undefined &&
            (!Number.isSafeInteger(snapshot.nextEventOrdinal) || snapshot.nextEventOrdinal !== this.nextEventOrdinal))
          throw Error("The next execution event ordinal does not match the live stream.");
        if (this.exchanging || snapshot.nextExternalOrdinal !== (exchanges ? this.nextExternalOrdinal : undefined))
          throw Error("The next external exchange ordinal does not match the live stream.");
        if (this.waiting?.command === "advance" && this.snapshot?.nextEditableTick !== undefined &&
            snapshot.tick !== this.snapshot.nextEditableTick)
          throw Error("The harness advanced to a tick different from its timed-edit lookahead.");
        const command = this.waiting?.command;
        const harnessEntry = !vcs && command?.startsWith("advance-entry ");
        if (harnessEntry && (frame.timeSlotEntry !== true || frame.statementPause !== undefined ||
            frame.signalChangePause !== undefined ||
            snapshot.tick !== command!.slice("advance-entry ".length) || snapshot.done ||
            snapshot.nextEditableTick !== undefined || !snapshot.timeSlotEntryBreakpoints || this.timeEntrySnapshot ||
            !!snapshot.timeSlotEntryCheckpoints !== !!this.snapshot?.timeSlotEntryCheckpoints))
          throw Error("The harness did not enter the requested time slot.");
        if (!vcs && this.timeEntrySnapshot && snapshot.tick !== this.timeEntrySnapshot.tick)
          throw Error("The harness did not resume at the paused time-slot entry.");
        if (command?.startsWith("advance-to ") &&
            (snapshot.tick !== command.slice("advance-to ".length) || snapshot.done ||
              snapshot.nextEditableTick !== this.snapshot?.nextEditableTick ||
              frame.statementPause !== undefined || frame.timeSlotEntry !== undefined || frame.signalChangePause !== undefined))
          throw Error("The harness did not return the requested slot-end time without consuming its next event.");
        if (scheduledEdits && (snapshot.tick !== scheduledEdits[0].tick ||
            frame.statementPause !== undefined || frame.timeSlotEntry !== undefined || frame.signalChangePause !== undefined))
          throw Error("The harness did not complete the scheduled signal edits at the requested tick.");
        if (scheduledEdits && !isDeepStrictEqual(frame.scheduledEditDeposits,
          scheduledEdits.flatMap(edit => edit.mode === "deposit" ? [edit.value] : [])))
          throw Error("The harness did not confirm the scheduled Deposit values.");
        if (!vcs && snapshot.sampleShapes !== undefined && !isLocalOperandShapes(snapshot.sampleShapes,
          Object.fromEntries(Object.entries(snapshot.values).map(([name, bits]) => [name, bits.length]))))
          throw Error("Invalid Verilator sample declaration metadata.");
        if ((snapshot.depositCollections !== undefined || snapshot.depositAssociative !== undefined ||
            snapshot.associativeCatalogues !== undefined || snapshot.queueCollections !== undefined ||
            snapshot.stringKeySamples !== undefined) && vcs)
          throw Error("Live collection metadata requires a Verilator harness.");
        if (signalEdit && this.statementSnapshot) {
          this.acceptStatementDeposit(signalEdit, frame.statementPause, snapshot, frame.frameLocals);
          return;
        }
        if (frame.statementPause !== undefined) {
          this.handleStatementPause(frame.statementPause, snapshot, frame.callStack, frame.frameLocals);
          return;
        }
        exchanges?.checkCursor(snapshot.tick, this.nextExternalOrdinal);
        scaleSeconds(snapshot.scale);
        const observed = this.pausedSnapshot;
        if (signalEdit && (snapshot.tick !== this.snapshot?.tick || snapshot.done ||
            frame.timeSlotEntry !== undefined || frame.signalChangePause !== undefined))
          throw Error("The live signal edit did not return an end-of-slot snapshot at the paused tick.");
        if (
          observed &&
          snapshot.schemaVersion !== observed.schemaVersion
        )
          throw Error(
            "Live simulation snapshot schema changed during the session.",
          );
        if (observed && snapshot.scale !== observed.scale)
          throw Error("Simulation time unit changed during the session.");
        const previousEvent = this.events.at(-1);
        if (
          (this.snapshot &&
            BigInt(snapshot.tick) < BigInt(this.snapshot.tick)) ||
          (previousEvent && BigInt(snapshot.tick) < BigInt(previousEvent.tick))
        )
          throw Error("Simulation time moved backwards.");
        const { tick, values } = snapshot;
        const masks = snapshot.driverChangeMasks;
        if (masks !== undefined) {
          if (!vcs || !snapshot.driverChangeSamples || !masks || typeof masks !== "object" || Array.isArray(masks))
            throw Error("Invalid VCS driver change coverage.");
          for (const [name, mask] of Object.entries(masks)) {
            if (!isDriverChangeMask(mask) || !Object.hasOwn(values, name) ||
                mask.length !== values[name].length || this.driverChangeMasks.has(name))
              throw Error("Invalid VCS driver change mask for " + name);
            this.driverChangeMasks.set(name, mask);
          }
        }
        const shapes: unknown = frame.snapshot.sampleShapes;
        if (vcs && shapes !== undefined) {
          const widths = Object.fromEntries(Object.entries(values).map(([name, bits]) => [name, bits.length]));
          if (!isLocalOperandShapes(shapes, widths) ||
              Object.keys(shapes).some(name => this.sampleStarts.has(name)))
            throw Error("Invalid VCS sample declaration metadata.");
          for (const [name, shape] of Object.entries(shapes)) this.sampleShapes.set(name, shape);
        }
        if (frame.timeSlotEntry !== undefined) {
          const startup = !observed && vcs?.signalChangeBreakpoints?.length &&
            tick === "0" && this.waiting?.command === "current";
          if (!harnessEntry && (frame.timeSlotEntry !== true || !vcs || !snapshot.timeSlotEntryBreakpoints ||
              (!startup && (this.snapshot ? BigInt(tick) <= BigInt(this.snapshot.tick)
                : this.timeEntrySnapshot?.tick !== tick)) || snapshot.done ||
              !this.waiting || (this.timeEntrySnapshot
                ? this.timeEntrySnapshot.tick !== tick
                : !startup && this.waiting.command !== "advance")))
            throw Error("Invalid live time-slot entry.");
          if (harnessEntry) this.verifySignalEditSnapshot(snapshot);
          this.timeEntrySnapshot = snapshot;
          this.signalChangePause = undefined;
          for (const name of Object.keys(values))
            if (!this.sampleStarts.has(name)) this.sampleStarts.set(name, tick);
          this.waiting!.resolve(snapshot);
          return;
        }
        if (frame.signalChangePause !== undefined) {
          const ordinal: unknown = frame.signalChangePause;
          const prior = this.signalChangePause?.event;
          const event = Number.isSafeInteger(ordinal)
            ? this.events.findLast(candidate => candidate.ordinal === ordinal)
            : undefined;
          if (!snapshot.signalChangeBreakpoints || !observed || snapshot.done ||
              !event || event.kind !== "signal-value-changed" || event.tick !== tick ||
              (prior && (event.ordinal < prior.ordinal ||
                (event.ordinal === prior.ordinal && this.waiting?.command === "advance"))) ||
              (!prior && this.waiting?.command !== "advance") || !this.waiting ||
              (!this.signalChangeStopSignals.has(event.instance + "." + event.signal) &&
                prior?.ordinal !== event.ordinal))
            throw Error("Invalid live signal-change pause.");
          this.timeEntrySnapshot = undefined;
          this.signalChangePause = { snapshot, event };
          for (const name of Object.keys(values))
            if (!this.sampleStarts.has(name)) this.sampleStarts.set(name, tick);
          this.waiting.resolve(snapshot);
          return;
        }
        if (!vcs && (snapshot.timeBreakpoints && !snapshot.done && snapshot.nextEditableTick === undefined ||
            this.snapshot && (!!this.snapshot.timeBreakpoints !== !!snapshot.timeBreakpoints ||
              !!this.snapshot.timeSlotEntryBreakpoints !== !!snapshot.timeSlotEntryBreakpoints ||
              !!this.snapshot.timeSlotEntryCheckpoints !== !!snapshot.timeSlotEntryCheckpoints)))
          throw Error("The harness must preserve its exact time breakpoint capability and ordinary tick lookahead.");
        this.verifySignalEditSnapshot(snapshot, this.snapshot, scheduledEdits?.filter(edit => edit.mode !== "deposit") ??
          (signalEdit ? [signalEdit] : []));
        if (signalEdit) this.signalEdits.push({ ...signalEdit, tick });
        this.timeEntrySnapshot = undefined;
        this.signalChangePause = undefined;
        this.statementSnapshot = undefined;
        this.snapshot = snapshot;
        for (const name of Object.keys(values))
          if (!this.sampleStarts.has(name)) this.sampleStarts.set(name, tick);
        if (!snapshot.valueChangeEvents) this.uninterruptedValueCallbacks = false;
        this.waveHistory.push({ tick, values });
        if (this.snapshots.at(-1)?.tick === snapshot.tick)
          this.snapshots[this.snapshots.length - 1] = snapshot;
        else this.snapshots.push(snapshot);
        if (this.snapshots.length > 256) {
          this.snapshots.shift();
          this.discardedSnapshots++;
        }
        if (snapshot.done) this.state = "exited";
        this.waiting?.resolve(snapshot);
        this.notifyWave();
      } catch (error) {
        this.fail(error instanceof Error ? error : Error(String(error)));
        this.dispose();
      }
    });
  }

  private verifySignalEditSnapshot(snapshot: LiveSnapshot, prior?: LiveSnapshot, edits: readonly LiveSignalEdit[] = []) {
    const { depositSignals, depositRanges, depositCollections, depositAssociative, forceSignals, forcedSignals, forceRanges, forceMasks, values } = snapshot;
    for (const catalogue of [depositSignals, forceSignals]) {
      if (catalogue !== undefined && (this.vcs || !Array.isArray(catalogue) ||
          new Set(catalogue).size !== catalogue.length || catalogue.some(name => typeof name !== "string" ||
            (!isVcsLiveSignal(name) && !(catalogue === depositSignals &&
              depositAssociative && Object.hasOwn(depositAssociative, name) && associativeDepositMember(name))) ||
            !Object.hasOwn(values, name))))
        throw Error("Invalid live editable signal catalogue.");
    }
    if (prior && (
        !isDeepStrictEqual(depositCollections, prior.depositCollections) ||
        !isDeepStrictEqual(snapshot.queueCollections, prior.queueCollections) ||
        !isDeepStrictEqual(snapshot.stringKeySamples, prior.stringKeySamples) ||
        !isDeepStrictEqual(forceSignals, prior.forceSignals) ||
        !isDeepStrictEqual(forceRanges, prior.forceRanges)))
      throw Error("The editable signal catalogue changed during the session.");
    const stringKeys = snapshot.stringKeySamples;
    if (stringKeys !== undefined && (!stringKeys || typeof stringKeys !== "object" || Array.isArray(stringKeys) ||
        Object.entries(stringKeys).some(([name, carrier]) => {
          const signal = typeof carrier === "string" ? carrier : carrier?.signal;
          if (typeof carrier !== "string" && (!carrier || carrier.encoding !== "bytes")) return true;
          return !isVcsLiveSignal(name) || typeof signal !== "string" || !Object.hasOwn(values, signal) ||
            depositSignals?.includes(signal) || forceSignals?.includes(signal) ||
            decodeLiveStringSample(values[signal], typeof carrier === "string" ? "utf8" : carrier.encoding) === undefined ||
            (prior && prior.values[signal]?.length !== values[signal].length);
        })))
      throw Error("Invalid live string key sample.");
    const associativeDefaults = snapshot.associativeDefaults;
    if (associativeDefaults !== undefined && (!depositAssociative || !associativeDefaults ||
        typeof associativeDefaults !== "object" || Array.isArray(associativeDefaults)))
      throw Error("Invalid live associative read defaults.");
    const catalogues = snapshot.associativeCatalogues;
    if (catalogues !== undefined && (!depositAssociative || !depositSignals || !associativeDefaults || !catalogues ||
        typeof catalogues !== "object" || Array.isArray(catalogues) ||
        Object.entries(catalogues).some(([root, declaration]) => {
          const bits = associativeDefaults[root];
          return !isVcsLiveSignal(root) || (depositCollections && Object.hasOwn(depositCollections, root)) ||
            !declaration || typeof declaration !== "object" ||
            (declaration.key !== "integer" && declaration.key !== "string") ||
            (declaration.partial !== undefined && declaration.partial !== true) ||
            (declaration.stringEncoding !== undefined &&
              (declaration.key !== "string" || declaration.stringEncoding !== "bytes")) ||
            typeof bits !== "string" || !/^[01xz]{1,4096}$/i.test(bits) ||
            !isLocalOperandShapes({ [root]: declaration.element }, { [root]: bits.length }) ||
            declaration.element.unpacked !== undefined;
        })))
      throw Error("Invalid live associative array declaration.");
    if (depositAssociative !== undefined) {
      if (!depositAssociative || typeof depositAssociative !== "object" || Array.isArray(depositAssociative))
        throw Error("Invalid live associative Deposit keys.");
      const keyTypes = new Map(Object.entries(catalogues ?? {}).map(([root, declaration]) => [root, declaration.key === "string"]));
      const widths = new Map(Object.keys(catalogues ?? {}).map(root => [root, associativeDefaults![root].length]));
      for (const [signal, present] of Object.entries(depositAssociative)) {
        const member = associativeDepositMember(signal);
        if (!member || !depositSignals?.includes(signal) || forceSignals?.includes(signal) ||
            (depositCollections && Object.hasOwn(depositCollections, member.root)) ||
            typeof present !== "string" || !Object.hasOwn(values, present) ||
            !/^[01]$/.test(values[present]) || depositSignals.includes(present) || forceSignals?.includes(present) ||
            (values[present] === "0" && !/^x+$/i.test(values[signal])))
          throw Error("Invalid live associative key or presence sample.");
        const isString = member.key.startsWith('"');
        if (catalogues?.[member.root]?.stringEncoding === "bytes" &&
            associativeStringKey(member.key, true) !== member.key)
          throw Error("Invalid byte string key in the live associative catalogue.");
        if (keyTypes.has(member.root) && keyTypes.get(member.root) !== isString)
          throw Error("The associative array key type changed within a live snapshot.");
        keyTypes.set(member.root, isString);
        const width = values[signal].length;
        if (widths.has(member.root) && widths.get(member.root) !== width)
          throw Error("The associative array element width changed within a live snapshot.");
        widths.set(member.root, width);
        const declared = catalogues && Object.hasOwn(catalogues, member.root) ? catalogues[member.root].element : undefined;
        if (declared && (!isDeepStrictEqual(depositRanges?.[signal], declared.dimensions ?? declared.range) ||
            !isDeepStrictEqual(snapshot.sampleShapes?.[signal], declared)))
          throw Error("The live associative array element declaration does not match its catalogue.");
        if (prior?.tick === snapshot.tick && prior.values[present] !== values[present])
          throw Error("The associative key presence changed while paused.");
      }
      for (const [root, bits] of Object.entries(associativeDefaults ?? {})) {
        if (typeof bits !== "string" || !/^[01xz]+$/i.test(bits) || bits.length !== widths.get(root))
          throw Error("Invalid live associative read default for " + root + ".");
      }
    }
    if (prior && !verifyLiveDepositCatalogue(snapshot, prior))
      throw Error("The editable signal catalogue changed during the session.");
    const queues = snapshot.queueCollections;
    if (queues !== undefined && (!Array.isArray(queues) || new Set(queues).size !== queues.length ||
        queues.some(root => typeof root !== "string" || !depositCollections || !Object.hasOwn(depositCollections, root))))
      throw Error("Invalid live queue collection catalogue.");
    if (depositCollections !== undefined) {
      if (!depositCollections || typeof depositCollections !== "object" || Array.isArray(depositCollections))
        throw Error("Invalid live Deposit collections.");
      const arrays = liveSignalEditArrays(snapshot, depositSignals ?? []);
      for (const [name, sizeSignal] of Object.entries(depositCollections)) {
        const bounds = arrays.get(name)?.bounds;
        if (!bounds || bounds.length !== 1 || bounds[0][0] !== 0 || bounds[0][1] < 0 ||
            typeof sizeSignal !== "string" || !Object.hasOwn(values, sizeSignal) ||
            !/^[01]{1,64}$/.test(values[sizeSignal]) || depositSignals?.includes(sizeSignal))
          throw Error("Invalid live collection size or tracked bounds.");
        if (prior?.tick === snapshot.tick && prior.values[sizeSignal] !== values[sizeSignal])
          throw Error("The live collection size changed while paused.");
      }
      for (const signal of depositSignals ?? []) {
        const collection = liveDepositCollection(snapshot, signal);
        if (collection && (forceSignals?.includes(signal) || collection.index < 0 ||
            (BigInt(collection.index) >= collection.size && !/^x+$/i.test(values[signal]))))
          throw Error("Invalid editable live collection element.");
      }
    }
    if (forceSignals === undefined ? forcedSignals !== undefined
        : !Array.isArray(forcedSignals) || new Set(forcedSignals).size !== forcedSignals.length ||
          forcedSignals.some(name => !forceSignals.includes(name)))
      throw Error("Invalid active live forces.");
    for (const [catalogue, ranges] of [[depositSignals, depositRanges], [forceSignals, forceRanges]] as const) {
      if (ranges === undefined) continue;
      if (!ranges || typeof ranges !== "object" || Array.isArray(ranges) ||
          Object.entries(ranges).some(([name, range]) => !catalogue?.includes(name) ||
            !isLivePackedRange(range, values[name].length)))
        throw Error("Invalid packed live edit ranges.");
    }
    if (depositRanges && forceRanges && Object.entries(depositRanges).some(([name, range]) =>
      Object.hasOwn(forceRanges, name) && !isDeepStrictEqual(range, forceRanges[name])))
      throw Error("The live Deposit and Force ranges disagree.");
    if (forceRanges !== undefined || forceMasks !== undefined) {
      if (!forceRanges || !forceMasks || typeof forceMasks !== "object" || Array.isArray(forceMasks) ||
          Object.keys(forceMasks).length !== Object.keys(forceRanges).length)
        throw Error("Invalid packed live force metadata.");
      for (const name of Object.keys(forceRanges)) {
        const mask = forceMasks[name];
        if (!Object.hasOwn(forceMasks, name) || typeof mask !== "string" ||
            mask.length !== values[name].length || !/^[01]+$/.test(mask) ||
            mask.includes("1") !== forcedSignals!.includes(name))
          throw Error("Invalid packed live force metadata.");
      }
    }
    if (snapshot.nextEditableTick !== undefined && (this.vcs || snapshot.done ||
        typeof snapshot.nextEditableTick !== "string" || !/^(?:0|[1-9]\d{0,19})$/.test(snapshot.nextEditableTick) ||
        BigInt(snapshot.nextEditableTick) <= BigInt(snapshot.tick) ||
        BigInt(snapshot.nextEditableTick) > 0xffffffffffffffffn))
      throw Error("Invalid next timed-edit tick.");
    if (prior && !snapshot.done && (prior.nextEditableTick !== undefined) !== (snapshot.nextEditableTick !== undefined))
      throw Error("The harness changed its timed signal edit capability.");
    if (!prior) return;
    if (prior.tick === snapshot.tick && prior.nextEditableTick !== snapshot.nextEditableTick)
      throw Error("The next timed-edit tick changed while paused.");
    const affected = new Set([...(forceSignals ?? []), ...edits.map(edit => edit.signal)]);
    for (const signal of affected) {
      const mask = Array.from(liveForceMask(prior, signal));
      const expected = mask.map((enabled, index) => enabled === "1" ? prior.values[signal][index] : undefined);
      for (const edit of edits) {
        if (edit.signal !== signal) continue;
        const ranges = edit.mode === "deposit" ? depositRanges : forceRanges;
        const select = edit.select && livePackedSelection(ranges?.[signal], edit.select);
        const start = select ? select.start : 0;
        const end = select ? select.end : mask.length;
        for (let bit = start; bit < end; bit++) {
          if (edit.mode === "force") mask[bit] = "1";
          if (edit.mode === "release") mask[bit] = "0";
          expected[bit] = "value" in edit ? edit.value[bit - start] : undefined;
        }
      }
      if (mask.join("") !== liveForceMask(snapshot, signal))
        throw Error("The live harness reported unexpected active force bits.");
      if (expected.some((bit, index) => bit !== undefined && bit !== values[signal][index]))
        throw Error("The live signal edit did not return the expected value.");
    }
  }

  private acceptStatementDeposit(edit: LiveSignalEdit, ordinal: unknown, snapshot: LiveSnapshot, rawLocals: unknown) {
    const previous = this.statementSnapshot!;
    const event = this.breakEvent;
    if (!event || ordinal !== event.ordinal || edit.mode !== "deposit" ||
        snapshot.tick !== previous.tick || snapshot.scale !== previous.scale || snapshot.done ||
        snapshot.schemaVersion !== previous.schemaVersion || snapshot.statementDeposits !== previous.statementDeposits ||
        !isDeepStrictEqual(statementSampleBinding(snapshot), statementSampleBinding(previous)))
      throw Error("The harness did not confirm the Deposit at the paused statement.");
    this.verifySignalEditSnapshot(snapshot, previous);
    const sample = this.statementSamples.get(event.ordinal)!;
    const locals = parseFrameLocals(rawLocals);
    if (locals?.routine !== sample.frameLocals?.routine ||
        !isDeepStrictEqual(locals?.editable, sample.frameLocals?.editable) ||
        !isDeepStrictEqual(locals?.shapes, sample.frameLocals?.shapes))
      throw Error("The harness changed the local variable binding during Deposit.");
    const value = edit.localRoutine ? locals?.values[edit.signal] : snapshot.values[edit.signal];
    const previousValue = edit.localRoutine ? sample.frameLocals?.values[edit.signal] : previous.values[edit.signal];
    const selection = livePackedSelection(snapshot.depositRanges?.[edit.signal], edit.select);
    if (value === undefined || value.length !== previousValue?.length ||
        (selection ? value.slice(selection.start, selection.end) : value) !== edit.value ||
        (edit.localRoutine === undefined && snapshot.statementDeposits !== true))
      throw Error("The live statement Deposit did not return the expected value.");
    this.statementSamples.set(event.ordinal, {
      ...sample, beforeDeposit: sample.beforeDeposit ?? previous.values,
      beforeDepositLocals: sample.beforeDepositLocals ?? sample.frameLocals,
      values: snapshot.values, frameLocals: locals,
    });
    this.signalEdits.push({ ...edit, tick: snapshot.tick, statementOrdinal: event.ordinal });
    this.statementSnapshot = snapshot;
    this.waiting?.resolve(snapshot);
  }

  private handleStatementPause(ordinal: unknown, snapshot: LiveSnapshot, callStack: unknown, rawLocals: unknown) {
    const event = this.events.at(-1);
    const request = this.waiting;
    if (this.vcs || !this.snapshot?.interactiveStatements || !snapshot.interactiveStatements ||
        !request || (request.command !== "advance" && request.command !== "resume-statement") ||
        !event || event.kind !== "assignment-entered" || event.ordinal !== ordinal ||
        event.tick !== snapshot.tick || snapshot.scale !== this.snapshot.scale || snapshot.done ||
        ordinal === this.lastStatementPause ||
        snapshot.nextEventOrdinal !== this.nextEventOrdinal || BigInt(snapshot.tick) <= BigInt(this.snapshot.tick))
      throw Error("Invalid interactive statement pause.");
    if (snapshot.statementDeposits !== undefined && typeof snapshot.statementDeposits !== "boolean")
      throw Error("Invalid statement Deposit capability.");
    if (snapshot.statementDeposits && !Array.isArray(snapshot.depositSignals))
      throw Error("Invalid statement Deposit catalogue.");
    this.verifySignalEditSnapshot(snapshot);
    if (callStack !== undefined && (!Array.isArray(callStack) || callStack.length > 64 ||
        !callStack.every((frame, index) => frame &&
          [frame.caller, frame.callee, frame.file].every(value =>
            typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f]/.test(value)) &&
          Number.isSafeInteger(frame.line) && frame.line > 0 &&
          Number.isSafeInteger(frame.column) && frame.column > 0 &&
          (index === 0 || callStack[index - 1].callee === frame.caller))))
      throw Error("Invalid Verilator call stack.");
    const frameLocals = parseFrameLocals(rawLocals);
    this.lastStatementPause = event.ordinal;
    this.statementSamples.set(event.ordinal, {
      values: snapshot.values,
      callStack: Array.isArray(callStack) ? callStack : undefined,
      frameLocals,
      editBinding: statementSampleBinding(snapshot),
    });
    this.statementProbe = { snapshot, event, locals: frameLocals?.values };
    this.timeEntrySnapshot = undefined;
    request.resolve(snapshot);
  }

  static async start(
    executable: string,
    cwd: string,
    log: (message: string) => void,
    vcs?: VcsLiveOptions,
    launch: LiveLaunchOptions = {},
    privateCheckpoint = false,
    replayExchanges?: LiveExchanges,
    expectedReplay?: ReplayCheckpointIdentity,
    retainExecutionHistory = false,
  ) {
    if (
      vcs &&
      (!vcs.signals.length ||
        vcs.signals.length > maxVcsWatches ||
        !vcs.signals.every(isVcsLiveSignal))
    )
      throw Error(`Choose 1–${maxVcsWatches} fully qualified VCS signal paths.`);
    if (
      vcs?.statementScopes &&
      (vcs.statementScopes.length > 16 ||
        vcs.statementScopes.some((scope) => !isVcsLiveSignal(scope + ".x")))
    )
      throw Error("Choose up to 16 VCS module instance paths.");
    if (vcs?.signalChangeBreakpoints?.some(signal => !vcs.signals.includes(signal)))
      throw Error("VCS signal-change breakpoints require watched signals.");
    const settings = parseLiveLaunch(launch);
    if (vcs && settings.checkpointPath)
      throw Error("Restore VCS checkpoints with the vcs-ucli backend.");
    if (settings.externalServiceSocket && (vcs || process.platform === "win32"))
      throw Error("The external service requires a Unix harness session.");
    const runDirectory = await realpath(
      path.resolve(cwd, settings.workingDirectory ?? "."),
    );
    const plusargs = [...(settings.plusargs ?? [])];
    if (vcs && plusargs.some((arg) => vcsControlArg.test(arg)))
      throw Error(
        "Set VCS trace controls through the watch, recording, and scope options.",
      );
    const stimulusFiles = new Set(
      settings.stimulusFiles?.map((file) => path.resolve(runDirectory, file)).sort(),
    );
    const hash = (file: string) => waveformHash(file).catch(() => undefined);
    const [before, files] = await Promise.all([
      hash(executable),
      Promise.all(
        [...stimulusFiles].map(async (file) => ({
          path: file,
          sha256: await hash(file),
        })),
      ),
    ]);
    const checkpoint = settings.checkpointPath && await openLiveCheckpoint(
      path.resolve(runDirectory, settings.checkpointPath), before,
      { workingDirectory: runDirectory, plusargs, files },
      expectedReplay,
      settings.relocateCheckpoint,
    );
    let exchanges = replayExchanges;
    if (settings.externalServiceSocket) {
      const socket = path.resolve(runDirectory, settings.externalServiceSocket);
      if (checkpoint && (!checkpoint.externalJournal || checkpoint.nextExternalOrdinal === undefined ||
          !settings.externalExchangeJournal))
        throw Error("Restore an external service checkpoint with its original exchange journal.");
      const journal = settings.externalExchangeJournal ? await LiveExchangeJournal.start(
        path.resolve(runDirectory, settings.externalExchangeJournal), socket, before,
        checkpoint && checkpoint.externalJournal && checkpoint.nextExternalOrdinal !== undefined
          ? { reference: checkpoint.externalJournal, ordinal: checkpoint.nextExternalOrdinal } : undefined,
        settings.externalPushResume,
      ) : undefined;
      exchanges = new LiveExchanges(socket, journal, settings.externalExchangeLookup);
    } else if (!exchanges && checkpoint && checkpoint.externalJournalArchive &&
        checkpoint.externalJournal && checkpoint.nextExternalOrdinal !== undefined) {
      const { filename, throughOrdinal, prefixSha256 } = checkpoint.externalJournalArchive;
      const journal = await LiveExchangeJournal.openArchive(
        filename, { id: checkpoint.externalJournal.id, prefixSha256 }, throughOrdinal);
      journal.verify(checkpoint.externalJournal, checkpoint.nextExternalOrdinal);
      exchanges = new LiveExchanges(undefined, journal);
    }
    if (checkpoint && Boolean(exchanges) !== (checkpoint.nextExternalOrdinal !== undefined))
      throw Error("This checkpoint requires the original external service history.");
    if (checkpoint && replayExchanges && Boolean(replayExchanges.journal) !== Boolean(checkpoint.externalJournal))
      throw Error("The replay checkpoint does not match the external exchange journal.");
    if (checkpoint?.externalJournal && checkpoint.nextExternalOrdinal !== undefined && replayExchanges?.journal)
      replayExchanges.journal.verify(checkpoint.externalJournal, checkpoint.nextExternalOrdinal);
    const outputDirectory = vcs ? undefined : await mkdtemp(path.join(tmpdir(), "wave-live-output-"));
    const session = new LiveTraceSession(
      executable,
      runDirectory,
      log,
      plusargs,
      vcs,
      checkpoint ? checkpoint.statePath : undefined,
      checkpoint ? checkpoint.nextEventOrdinal : undefined,
      outputDirectory,
      privateCheckpoint,
      exchanges || undefined,
      checkpoint ? checkpoint.nextExternalOrdinal : undefined,
    );
    session.sourceWorkingDirectory = checkpoint ? checkpoint.sourceWorkingDirectory : undefined;
    // A VCS slot may carry many ordered callbacks even when no net changed.
    // Keep them addressable for as long as the corresponding waves can be read.
    if (vcs || retainExecutionHistory || checkpoint?.replayHistory)
      session.executionHistory = new LiveExecutionHistory();
    try {
      const initial = await session.request("current");
      session.signalEditBase = (checkpoint && checkpoint.signalEditCount) || 0;
      if (checkpoint && checkpoint.scheduledEdits?.length) {
        if (!initial.nextEditableTick) throw Error("The harness cannot restore scheduled signal edits.");
        for (const edit of checkpoint.scheduledEdits) {
          const resolved = session.prepareSignalEdit(initial, edit.mode, edit.signal,
            "value" in edit ? edit.value : undefined, edit.select, undefined, true);
          if (resolved.select !== edit.select)
            throw Error("The checkpoint needs a resolved bit or slice for each scheduled edit.");
        }
        session.scheduledEdits = checkpoint.scheduledEdits.map((edit, index) => edit.planId
          ? edit : { ...edit, planId: `00000000-0000-0000-0000-${index.toString(16).padStart(12, "0")}` });
        const identities = new Map<string, ScheduledLiveSignalEdit>();
        for (const edit of session.scheduledEdits) {
          const prior = identities.get(edit.planId!);
          if (prior && (prior.signal !== edit.signal || prior.select !== edit.select ||
              prior.submittedAt !== edit.submittedAt || prior.planStart !== edit.planStart))
            throw Error("The checkpoint contains inconsistent live signal plan targets.");
          identities.set(edit.planId!, edit);
        }
      }
      if (vcs?.signalChangeBreakpoints?.length && !initial.signalChangeBreakpoints)
        throw Error("Rebuild simv with the current Wave Workbench VPI probe for signal-change pauses.");
      if (checkpoint && (!initial.persistentCheckpoints || !initial.restoredCheckpoint ||
          initial.tick !== checkpoint.tick || initial.scale !== checkpoint.scale ||
          !isDeepStrictEqual(new Set(initial.forcedSignals), new Set(checkpoint.forcedSignals)) ||
          !isDeepStrictEqual(initial.forceMasks, checkpoint.forceMasks) ||
          Boolean(initial.chunkedOutput) !== checkpoint.chunkedOutput ||
          (checkpoint.nextEventOrdinal !== undefined &&
            (initial.nextEventOrdinal !== checkpoint.nextEventOrdinal || session.events.length > 0))))
        throw Error("The harness did not restore the requested live checkpoint.");
      if (checkpoint && checkpoint.nextEventOrdinal)
        session.discardedThrough = initial.tick;
      if (checkpoint) session.restoredBreakpoints = {
        tick: checkpoint.tick,
        replayHistory: checkpoint.replayHistory,
        projectTimeBreakpoints: checkpoint.projectTimeBreakpoints,
        breakpointCounts: checkpoint.breakpointCounts,
      };
      const [after, checkedFiles] = await Promise.all([
        hash(executable),
        Promise.all(
          files.map(async (file) => ({
            path: file.path,
            sha256:
              file.sha256 && file.sha256 === (await hash(file.path))
                ? file.sha256
                : undefined,
          })),
        ),
      ]);
      if (before && before === after) session.harnessSha256 = before;
      if (checkpoint && (!session.harnessSha256 || checkedFiles.some(file => !file.sha256)))
        throw Error("The executable or stimulus changed while restoring the checkpoint.");
      session.runInputs.files = checkedFiles;
      if (checkpoint && checkpoint.timeSlotEntry) {
        if (!initial.timeSlotEntryCheckpoints) throw Error("The harness cannot restore a time-slot entry checkpoint.");
        const entry = await session.advanceToTimeEntry(BigInt(checkpoint.timeSlotEntry.tick));
        if (timeEntrySampleSha256(entry) !== checkpoint.timeSlotEntry.sampleSha256)
          throw Error("The restored time-slot entry sample differs from the checkpoint.");
      }
      if (checkpoint && checkpoint.statement && !privateCheckpoint) {
        session.replayExternal = true;
        await session.restoreCheckpointStatement(checkpoint.statement);
        session.enableNewExchanges();
      }
      return session;
    } catch (error) {
      session.dispose();
      session.disposeWaveHistory();
      throw error;
    }
  }

  runtimeInputs(): TraceRuntimeInputs {
    return this.runInputs;
  }

  sourceWorkingDirectory?: string;

  async runtimeDifferences(reference: TraceRuntimeInputs) {
    const differences: string[] = [];
    const canonical = (file: string) => realpath(file).catch(() => file);
    const directory = await canonical(reference.workingDirectory);
    if (directory !== this.runInputs.workingDirectory)
      differences.push("Simulation working directory");
    const plusargs = this.vcs
      ? reference.plusargs?.filter((arg) => !vcsControlArg.test(arg))
      : reference.plusargs;
    if (plusargs && !isDeepStrictEqual(this.runInputs.plusargs, plusargs))
      differences.push("Simulation plusargs");
    if (reference.files) {
      const live = new Map(
        this.runInputs.files?.map((file) => [file.path, file.sha256]),
      );
      for (const file of reference.files)
        if (
          !file.sha256 ||
          file.sha256 !== live.get(file.path) ||
          file.sha256 !== (await waveformHash(file.path).catch(() => undefined))
        )
          differences.push("Simulation stimulus " + file.path);
    }
    return differences;
  }

  status() {
    const snapshot = this.pausedSnapshot;
    const statementSample = this.statementSnapshot && this.breakEvent
      ? this.statementSamples.get(this.breakEvent.ordinal) : undefined;
    return {
      state: this.state,
      liveSessionId: this.id,
      snapshot,
      statementPaused: this.statementSnapshot !== undefined,
      signalEditPaused: !this.vcs && snapshot !== undefined && this.sourceReplayCursor === undefined &&
        (snapshot === this.snapshot || (snapshot === this.statementSnapshot && snapshot.statementDeposits === true)),
      signalChangePaused: this.signalChangePause !== undefined && this.state === "paused",
      timeSlotPaused: this.timeEntrySnapshot !== undefined && this.state === "paused",
      callStack: statementSample?.callStack,
      frameLocals: statementSample?.frameLocals,
      harnessSha256: this.harnessSha256,
      breakpoint: this.breakpoint,
      breakHit: this.breakHit,
      breakEvent: this.breakEvent,
      sourceReplay: this.sourceReplayCursor !== undefined,
      debugHit: this.debugHit,
      sampleStarts: Object.fromEntries(this.sampleStarts),
      capabilities: {
        statementBreakpoints: this.breakpointKinds().length > 0,
        statementEventKinds: this.breakpointKinds(),
        statementPause: this.snapshot?.interactiveStatements ? "statement-entry" as const : "end-of-slot" as const,
        exactTimeBreakpoints: snapshot?.timeBreakpoints === true,
        timeSlotEntryBreakpoints: snapshot?.timeSlotEntryBreakpoints === true,
        signalChangeBreakpoints: snapshot?.signalChangeBreakpoints === true,
        signalConditionSamples: snapshot?.signalConditionSamples === true,
        dynamicValueChangeEvents: snapshot?.dynamicValueChangeEvents === true,
        valueChangeEvents: snapshot?.valueChangeEvents === true,
        ...(snapshot?.overrideEvents && { overrideEvents: true }),
        ...(snapshot?.driverSamples && { driverSamples: true }),
        ...(snapshot?.driverChangeSamples && { driverChangeSamples: true }),
        nbaCommitEvents:
          snapshot?.nbaCommitEvents === true ||
          (!this.vcs && this.supportsExecutionEvents()),
        modportCommitEvents: snapshot?.modportCommitEvents === true,
        blockingCommitEvents: snapshot?.blockingCommitEvents === true,
        dynamicSampling: Boolean(this.vcs && snapshot?.dynamicSampling),
        sampleCatalogue: Boolean(this.vcs && snapshot?.sampleCatalogue),
        ...(this.vcs && { watchLimit: this.vcsWatchLimit }),
        depositSignals: snapshot?.depositSignals?.filter(signal => liveDepositElementPresent(snapshot, signal)) ?? [],
        depositRanges: snapshot?.depositRanges ?? {},
        forceSignals: this.statementSnapshot ? [] : this.snapshot?.forceSignals ?? [],
        forcedSignals: this.snapshot?.forcedSignals ?? [],
        forceRanges: this.snapshot?.forceRanges ?? {},
        forceMasks: this.snapshot?.forceMasks ?? {},
        signalEditCount: this.signalEditBase + this.signalEdits.length,
        timedSignalEdits: snapshot === this.snapshot && snapshot?.nextEditableTick !== undefined,
        pendingSignalEdits: this.scheduledEdits.flatMap(edit => {
          const tick = nextScheduledSignalEditTick(edit, BigInt(this.snapshot?.tick ?? "0"));
          return tick === undefined ? [] : [{ ...edit, tick: String(tick) }];
        }),
        persistentCheckpoints: this.supportsPersistentCheckpoints(),
        timeSlotEntryCheckpoints: snapshot?.timeSlotEntryCheckpoints === true,
        bufferedOutput: !this.vcs && this.snapshot?.bufferedOutput === true,
      },
      failure: this.failure,
      discardedEvents: this.discardedEvents,
      missingOrdinals: this.missingOrdinals,
      discardedSnapshots: this.discardedSnapshots,
      events: this.events.slice(-256),
    };
  }

  private supportsPersistentCheckpoints() {
    return !this.vcs && this.snapshot?.persistentCheckpoints === true &&
      this.harnessSha256 !== undefined && !this.runInputs.files?.some(file => !file.sha256);
  }

  committedSnapshot() { return this.snapshot; }

  retainedTraceStart() { return this.waveHistory.startTick ?? this.snapshots[0]?.tick; }

  async rangeTraceEnd(to: unknown, operation: AbortSignal) {
    const end = this.snapshot?.tick;
    if (this.discardedSnapshots && end && typeof to === "string" && /^\d{1,20}$/.test(to) &&
        BigInt(to) < BigInt(end) && this.waveHistory.startTick !== undefined) {
      const page = await this.readWavePage(BigInt(to), BigInt(end), 1, operation);
      return page.samples[0]?.tick ?? end;
    }
    return end;
  }

  sampledDeclarationShapes(): ReadonlyMap<string, LocalOperandShape> {
    return this.vcs ? this.sampleShapes : new Map(Object.entries(this.snapshot?.sampleShapes ?? {}));
  }

  get backend() {
    return this.vcs ? "vcs" : "harness";
  }

  private get vcsWatchLimit() {
    return Math.min(this.snapshot?.watchLimit ?? legacyVcsWatches, maxVcsWatches);
  }

  vcsWatches(includeDynamic: boolean) {
    if (!this.vcs) return;
    const signals = includeDynamic ? [...this.vcs.signals, ...this.dynamicallySampled] : this.vcs.signals;
    return { signals, limit: this.vcsWatchLimit };
  }

  async saveCheckpoint(directory: string, shareOutput = false, breakpoints?: LiveCheckpointBreakpoints,
    statement?: LiveCheckpointStatement, replay?: (directory: string) => Promise<void>) {
    this.requirePaused();
    const entry = this.timeEntrySnapshot;
    if (this.statementSnapshot || (entry && !entry.timeSlotEntryCheckpoints))
      throw Error("Finish the current simulation slot before saving a checkpoint.");
    if (this.exchanges && !this.exchanges.journal && !shareOutput)
      throw Error("External service history is available within the current reverse debug session. Configure externalExchangeJournal to save it.");
    const snapshot = this.snapshot;
    return this.writeCheckpoint(directory, snapshot, shareOutput, () => {
      this.requirePaused();
      if (this.pausedSnapshot !== (entry ?? snapshot)) throw Error("The simulation moved before saving the checkpoint.");
    }, breakpoints, entry, statement, replay);
  }

  checkpointStatement() {
    this.requirePaused();
    const snapshot = this.statementSnapshot;
    const event = this.breakEvent;
    if (!snapshot || !event || this.snapshot?.nextEventOrdinal === undefined || this.missingOrdinals || this.repeatedTick)
      throw Error("Saving a statement requires a complete, ordered statement-entry replay.");
    return {
      tick: snapshot.tick, ordinal: event.ordinal,
      sampleSha256: this.statementCheckpointDigest(snapshot),
      deposits: this.signalEdits.flatMap(({ tick, statementOrdinal, ...edit }) =>
        tick === snapshot.tick && statementOrdinal !== undefined && edit.mode === "deposit"
          ? [{ ...edit, statementOrdinal }] : []),
    };
  }

  private statementCheckpointDigest(snapshot: LiveSnapshot) {
    const events = this.sourceSlot(snapshot.tick);
    const captures = events.map(event => this.statementSample(event));
    return createHash("sha256").update(JSON.stringify([timeEntrySampleSha256(snapshot), events, captures],
      (_key, value) => value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
        : value)).digest("hex");
  }

  private async advanceToStatement(ordinal: number, tick: string) {
    if (this.statementSnapshot?.tick === tick && this.breakEvent?.ordinal === ordinal) return;
    this.replayStatement = ordinal;
    try {
      await this.advance();
    } finally {
      this.replayStatement = undefined;
    }
    if (this.statementSnapshot?.tick !== tick || this.breakEvent?.ordinal !== ordinal)
      throw Error("Replay did not reach the recorded statement at tick " + tick + ".");
  }

  private async restoreCheckpointStatement(statement: LiveCheckpointStatement) {
    if (!this.snapshot?.interactiveStatements || this.snapshot.nextEventOrdinal === undefined)
      throw Error("The harness cannot restore a statement-entry checkpoint.");
    for (const edit of statement.deposits) {
      await this.advanceToStatement(edit.statementOrdinal, statement.tick);
      if (edit.localRoutine !== undefined)
        await this.depositLocal(edit.signal, edit.value, edit.localRoutine, edit.statementOrdinal);
      else await this.editSignal("deposit", edit.signal, edit.value, undefined, undefined, edit.select);
    }
    await this.advanceToStatement(statement.ordinal, statement.tick);
    if (this.statementCheckpointDigest(this.statementSnapshot!) !== statement.sampleSha256)
      throw Error("The restored statement-entry sample differs from the checkpoint.");
  }

  enableNewExchanges() {
    this.replayExternal = false;
  }

  private async externalExchange(value: unknown) {
    const request = this.waiting;
    if (!this.exchanges || !request || this.exchanging ||
        (request.command !== "advance" && request.command !== "resume-statement" && !request.scheduledEdits &&
          (request.command !== "current" || this.restoringCheckpoint)))
      throw Error("Unexpected external exchange outside a live advance.");
    const entry = readExchange(value);
    if (entry.ordinal !== this.nextExternalOrdinal ||
        (this.snapshot && BigInt(entry.tick) <= BigInt(this.snapshot.tick)))
      throw Error("The external exchange does not match the current simulation slot.");
    request.refreshTimeout();
    this.exchanging = true;
    try {
      const response = await this.exchanges.exchange(entry, this.replayExternal);
      if (this.waiting !== request) return;
      request.refreshTimeout();
      this.nextExternalOrdinal++;
      this.child.stdin.write("exchange-reply " + entry.ordinal + " " + response + "\n");
    } finally {
      this.exchanging = false;
    }
  }

  async exportOutput(filename: string) {
    this.requirePaused();
    if (this.statementSnapshot) throw Error("Finish the current simulation slot before exporting output.");
    const snapshot = this.snapshot;
    if (this.vcs || snapshot?.bufferedOutput !== true)
      throw Error("The live harness does not provide buffered simulation output.");
    const destination = path.resolve(this.runInputs.workingDirectory, filename);
    if (/[\r\n\0]/.test(destination)) throw Error("Invalid simulation output path.");
    const directory = await mkdtemp(path.join(path.dirname(destination), ".wave-output-"));
    const temporary = path.join(directory, "output");
    try {
      this.requirePaused();
      if (this.snapshot !== snapshot) throw Error("The simulation moved before exporting its output.");
      await this.request(`export-output ${temporary}`, { tick: snapshot.tick, operation: "output" });
      if (!(await lstat(temporary)).isFile()) throw Error("The harness wrote no regular output file.");
      await link(temporary, destination);
      return { path: destination, tick: snapshot.tick };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async writeCheckpoint(directory: string, snapshot?: LiveSnapshot, shareOutput = false, checkPaused?: () => void,
    breakpoints?: LiveCheckpointBreakpoints, entry?: LiveSnapshot, statement?: LiveCheckpointStatement,
    replay?: (directory: string) => Promise<void>) {
    if (!snapshot || !this.supportsPersistentCheckpoints() || !this.harnessSha256)
      throw Error("The live harness does not provide verified persistent checkpoints.");
    const absolute = path.resolve(this.runInputs.workingDirectory, directory);
    if (/[\r\n\0]/.test(absolute)) throw Error("Invalid checkpoint path.");
    const schedule = this.scheduledEdits;
    const pending = schedule.filter(edit => nextScheduledSignalEditTick(edit, BigInt(snapshot.tick)) !== undefined);
    const journal = this.exchanges?.journal;
    const externalOrdinal = snapshot.nextExternalOrdinal;
    // A rewound session can still replay exchanges that were recorded after this pause.
    const throughOrdinal = journal?.records.length ?? 0;
    const archiveExchanges = !shareOutput && journal && externalOrdinal !== undefined ? {
      throughOrdinal,
      prefixSha256: journal.reference(throughOrdinal).prefixSha256,
      write: (filename: string) => journal.writeArchive(filename, throughOrdinal),
    } : undefined;
    return saveLiveCheckpoint(absolute, {
      executableSha256: this.harnessSha256,
      tick: snapshot.tick,
      scale: snapshot.scale,
      signalEditCount: this.signalEditBase + this.signalEdits.length || undefined,
      forcedSignals: snapshot.forcedSignals,
      forceMasks: snapshot.forceMasks,
      scheduledEdits: pending.length ? pending : undefined,
      ...breakpoints,
      timeSlotEntry: entry && !shareOutput ? { tick: entry.tick, sampleSha256: timeEntrySampleSha256(entry) } : undefined,
      statement,
      nextEventOrdinal: snapshot.nextEventOrdinal,
      nextExternalOrdinal: externalOrdinal,
      externalJournal: externalOrdinal === undefined ? undefined : journal?.reference(externalOrdinal),
      runtime: this.runInputs,
      sourceWorkingDirectory: this.sourceWorkingDirectory,
    }, async statePath => {
      if ((await this.runtimeDifferences(this.runInputs)).length)
        throw Error("Declared simulation stimulus changed during the live session.");
      checkPaused?.();
      if (["exited", "error"].includes(this.state)) throw Error("The simulation stopped before saving the checkpoint.");
      if (snapshot !== this.snapshot || schedule !== this.scheduledEdits)
        throw Error("The live simulation or scheduled edits changed before saving the checkpoint.");
      await this.request(entry ? `checkpoint-entry ${statePath}` : `checkpoint ${statePath}`,
        { tick: snapshot.tick, operation: "checkpoint" });
    }, snapshot.chunkedOutput ? { share: shareOutput } : undefined, replay, archiveExchanges);
  }

  setReplayCheckpointWriter(writer?: LiveTraceSession["checkpointWriter"]) {
    this.checkpointWriter = writer;
  }

  get supportsIntermediateReplayCheckpoints() {
    return this.supportsPersistentCheckpoints() && !this.repeatedTick &&
      (this.snapshot?.nextEventOrdinal !== undefined
        ? this.missingOrdinals === 0
        : !this.snapshot?.valueChangeEvents && !this.supportsExecutionEvents() && this.events.length === 0);
  }

  canReplayFromIntermediate(tick: bigint, target: bigint) {
    if (!this.supportsIntermediateReplayCheckpoints) return false;
    if (this.snapshot?.nextEventOrdinal === undefined) return tick <= target;
    return tick < target && (this.discardedThrough === undefined || tick >= BigInt(this.discardedThrough));
  }

  async previousSample(
    operation: AbortSignal,
    event?: { signal: string; edge: "change" | "rising" | "falling"; bitOffset?: number; binaryClock?: true },
  ) {
    this.requirePaused();
    const snapshot = this.snapshot!;
    const tick = BigInt((this.timeEntrySnapshot ?? (event ? snapshot : this.statementSnapshot ?? snapshot)).tick);
    const initial = event && Object.hasOwn(snapshot.values, event.signal)
      ? snapshot.values[event.signal] : undefined;
    if (event && (!initial ||
        (event.bitOffset !== undefined && event.bitOffset >= initial.length) ||
        (event.edge !== "change" && event.bitOffset === undefined && initial.length !== 1)))
      throw Error("Choose a sampled signal, or a sampled bit for an edge.");
    let later: { tick: string; value: string } | undefined;
    for await (const sample of this.waveHistory.before(tick, operation)) {
      if (!event) return BigInt(sample.tick);
      const value = Object.hasOwn(sample.values, event.signal) ? sample.values[event.signal] : undefined;
      if (!value) throw Error("The signal has a gap in its sampled history.");
      const selected = event.bitOffset === undefined ? value : value[value.length - 1 - event.bitOffset];
      if (later) {
        const matched = event.binaryClock
          ? selected === "0" && later.value === "1"
          : breakpointEdgeMatches(event.edge, selected.toLowerCase(), later.value.toLowerCase());
        if (matched) return BigInt(later.tick);
      }
      later = { tick: sample.tick, value: selected };
    }
    throw Error(event ? "No earlier matching sampled transition." : "No earlier sampled time slot.");
  }

  previousSourceEvent(matches: (event: ExecutionEvent) => boolean) {
    const event = this.findPreviousSourceEvent(matches);
    if (!event) throw Error("No earlier execution event matches this source location.");
    return event;
  }

  previousStatement() {
    return this.findPreviousSourceEvent(event =>
      event.kind === "assignment-entered" && this.statementSample(event) !== undefined);
  }

  private recordExecution(event: ExecutionEvent, sample?: StatementSample) {
    this.events.push(event);
    if (sample) this.statementSamples.set(event.ordinal, sample);
    if (this.events.length <= LIVE_EXECUTION_BUFFER_LIMIT) return;
    const oldest = this.events.shift()!;
    if (this.executionHistory) {
      const archived = this.executionHistory.length;
      try {
        this.executionHistory.append({ event: oldest, statement: this.statementSamples.get(oldest.ordinal) });
      } catch (error) {
        // VCS can keep running with the in-memory tail. Checkpoint replay,
        // in contrast, requires a continuous history.
        if (!this.vcs) throw error;
        const history = this.executionHistory;
        this.executionHistory = undefined;
        this.discardedEvents += archived;
        this.log(`Live execution history is limited to the last ${LIVE_EXECUTION_BUFFER_LIMIT} events. ${error}`);
        try {
          history.dispose();
        } catch (cleanupError) {
          this.log(`Could not remove the live execution archive. ${cleanupError}`);
        }
      }
    }
    if (!this.executionHistory) {
      this.discardedThrough = oldest.tick;
      this.discardedEvents++;
    }
    this.statementSamples.delete(oldest.ordinal);
  }

  private *recordedExecution(first = 0n, last = lastExecutionTick, reverse = false) {
    if (!reverse) yield* this.executionHistory?.range(first, last) ?? [];
    const lowerBound = (tick: bigint, start = 0) => {
      let end = this.events.length;
      while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (BigInt(this.events[middle].tick) < tick) start = middle + 1;
        else end = middle;
      }
      return start;
    };
    const start = lowerBound(first);
    const end = lowerBound(last + 1n, start);
    for (let index = reverse ? end - 1 : start; index >= start && index < end; index += reverse ? -1 : 1) {
      const event = this.events[index];
      yield { event, statement: this.statementSamples.get(event.ordinal) };
    }
    if (reverse) yield* this.executionHistory?.range(first, last, true) ?? [];
  }

  private statementSample(event: ExecutionEvent) {
    const recent = this.statementSamples.get(event.ordinal);
    if (recent) return recent;
    const tick = BigInt(event.tick);
    for (const record of this.executionHistory?.range(tick, tick) ?? [])
      if (record.event.ordinal === event.ordinal && record.statement) return restoreStatementSample(record.statement);
  }

  private findPreviousSourceEvent(matches: (event: ExecutionEvent) => boolean) {
    this.requirePaused();
    const tick = BigInt(this.pausedSnapshot!.tick);
    const cursor = this.statementSnapshot ? this.breakEvent : this.sourceReplayCursor;
    if (this.missingOrdinals || this.repeatedTick)
      throw Error("Source replay requires ordered execution events and distinct sampled slots.");
    for (const { event: entry } of this.recordedExecution(0n, tick, true)) {
      if (!(BigInt(entry.tick) < tick ||
        (entry.tick === cursor?.tick && entry.ordinal < cursor.ordinal) ||
        (!cursor && this.snapshot?.interactiveStatements && entry.kind === "assignment-entered" &&
          BigInt(entry.tick) === tick)
      ) || !matches(entry)) continue;
      this.sourceSlot(entry.tick);
      return entry;
    }
    if (this.discardedEvents) throw Error("No matching source event in the retained execution history.");
  }

  sourceSlot(tick: string) {
    if (this.missingOrdinals ||
        (this.discardedThrough !== undefined && BigInt(this.discardedThrough) >= BigInt(tick)))
      throw Error("The execution event sequence for this source slot is incomplete.");
    const time = BigInt(tick);
    return Array.from(this.recordedExecution(time, time), record => record.event);
  }

  selectSourceReplayEvent(event: ExecutionEvent) {
    this.requirePaused();
    if (this.snapshot?.tick !== event.tick || !this.sourceSlot(event.tick).some(record => record.ordinal === event.ordinal))
      throw Error("The recorded source event is outside the current paused slot.");
    this.sourceReplayCursor = this.breakEvent = event;
  }

  async replayFrom(checkpoint: string | (ReplayCheckpointIdentity & { directory: string }),
    target: bigint, operation: AbortSignal, statement?: ExecutionEvent,
    collectionReads?: readonly CollectionReadEvidence[], earlierReads?: ReadonlyMap<string, CollectionReadEvidence[]>,
    timeEntries?: ReplayTimeEntries) {
    this.requirePaused();
    const original = this.snapshot!;
    const originalPause = this.statementSnapshot;
    const originalEntry = this.timeEntrySnapshot;
    const originalTick = BigInt(this.pausedSnapshot!.tick);
    const targetEntry = timeEntries?.target;
    const partialSlot = !!statement || !!targetEntry;
    if (this.repeatedTick)
      throw Error("Replay needs a distinct simulation tick for each observed time slot.");
    if (target > originalTick || (target === originalTick && (!partialSlot || originalEntry)))
      throw Error("Choose a time earlier than the paused simulation.");
    if (statement && (!original.interactiveStatements || !this.statementSample(statement) ||
        BigInt(statement.tick) !== target))
      throw Error("The selected assignment lacks a recorded statement-entry sample.");
    if (this.waveUpdate().historyFailure)
      throw Error("The original sample history is incomplete.");
    this.replaying = true;
    let candidate: LiveTraceSession | undefined;
    let transferred = false;
    try {
      const { workingDirectory, plusargs, files } = this.runInputs;
      candidate = await LiveTraceSession.start(this.executable, workingDirectory, this.log,
        undefined, {
          workingDirectory,
          plusargs,
          stimulusFiles: files?.map(file => file.path),
          checkpointPath: typeof checkpoint === "string" ? checkpoint : checkpoint.directory,
          relocateCheckpoint: this.sourceWorkingDirectory !== undefined,
        }, true, this.exchanges, typeof checkpoint === "string" ? undefined : checkpoint, !!this.executionHistory);
      operation.throwIfAborted();
      const first = candidate.snapshot!;
      if ((original.associativeCatalogues !== undefined || first.associativeCatalogues !== undefined) &&
          (!isDeepStrictEqual(first.associativeCatalogues, original.associativeCatalogues) ||
            !isDeepStrictEqual(first.associativeDefaults, original.associativeDefaults)))
        throw Error("The checkpoint has different associative array declarations from the original run.");
      const associativeKeys = original.associativeCatalogues && Object.entries(original.depositAssociative!);
      let editIndex = candidate.signalEditBase - this.signalEditBase;
      if (editIndex < 0 || editIndex > this.signalEdits.length ||
          (this.signalEdits[editIndex] && BigInt(this.signalEdits[editIndex].tick) < BigInt(first.tick)) ||
          (editIndex > 0 && BigInt(this.signalEdits[editIndex - 1].tick) > BigInt(first.tick)))
        throw Error("The checkpoint does not match the live signal edit history.");
      if (BigInt(first.tick) > target || (partialSlot && BigInt(first.tick) === target))
        throw Error("The requested time is before the replay checkpoint.");
      const firstTick = BigInt(first.tick);
      let pendingIndex = 0;
      for (const { cancelledAt, ...edit } of this.scheduledEdits) {
        if (BigInt(edit.submittedAt) > firstTick || (cancelledAt && BigInt(cancelledAt) < firstTick) ||
            nextScheduledSignalEditTick(edit, firstTick) === undefined) continue;
        if (isDeepStrictEqual(edit, candidate.scheduledEdits[pendingIndex])) {
          pendingIndex++;
        } else if (edit.submittedAt !== first.tick && cancelledAt !== first.tick) {
          throw Error("The checkpoint is missing a scheduled signal edit.");
        }
      }
      if (pendingIndex !== candidate.scheduledEdits.length)
        throw Error("The checkpoint does not match the scheduled signal edit history.");
      candidate.scheduledEdits = this.scheduledEdits.filter(edit => BigInt(edit.submittedAt) <= target)
        .map(({ cancelledAt, ...edit }) => cancelledAt && BigInt(cancelledAt) <= target
          ? { ...edit, cancelledAt } : edit);
      let start: string | undefined = first.tick;
      let observed = first;
      let verifiedTick: bigint | undefined;
      const intermediate = first.tick !== this.waveUpdate().firstTick;
      const ordered = first.nextEventOrdinal !== undefined;
      if (intermediate && ordered !== (original.nextEventOrdinal !== undefined))
        throw Error("The checkpoint and original run differ in execution ordinal coverage.");
      if (ordered) {
        const nextEvent = this.recordedExecution(firstTick + 1n).next();
        const boundary = nextEvent.done === false ? nextEvent.value.event : undefined;
        if (intermediate && first.nextEventOrdinal !== (boundary?.ordinal ?? this.nextEventOrdinal))
          throw Error("The checkpoint has a different execution event ordinal from the original run.");
      }
      let verifiedCollectionReads = false;
      const verifyCollectionReads = async (snapshot: LiveSnapshot, reads: readonly CollectionReadEvidence[]) => {
        for (const { path, width, value } of reads) {
          operation.throwIfAborted();
          if (await candidate!.readCollectionElement(snapshot, path, width) !== value)
            throw Error("Replay diverged at a collection operand of the breakpoint at tick " + snapshot.tick + ".");
        }
      };
      const replayStatementDeposits = async (tick: string, lastOrdinal = Infinity) => {
        let verifiedOrdinal: number | undefined;
        while (this.signalEdits[editIndex]?.tick === tick) {
          const edit = this.signalEdits[editIndex];
          const ordinal = edit.statementOrdinal;
          if (ordinal === undefined || ordinal > lastOrdinal) break;
          operation.throwIfAborted();
          await candidate!.advanceToStatement(ordinal, tick);
          if (!candidate!.statementSnapshot || !("value" in edit))
            throw Error("Replay did not reach the recorded Deposit statement at tick " + tick + ".");
          if (ordinal !== verifiedOrdinal) {
            const source = this.statementSample(candidate!.breakEvent!);
            const replay = candidate!.statementSamples.get(ordinal);
            if (!isDeepStrictEqual(source?.beforeDeposit, candidate!.statementSnapshot.values) ||
                !isDeepStrictEqual(source?.beforeDepositLocals, replay?.frameLocals))
              throw Error("Replay diverged before the recorded statement Deposit at tick " + tick + ".");
            if (!isDeepStrictEqual(source?.editBinding, replay?.editBinding))
              throw Error("Replay changed the HDL binding of the recorded statement Deposit at tick " + tick + ".");
            if (collectionReads?.length && ordinal === statement?.ordinal) {
              await verifyCollectionReads(candidate!.statementSnapshot, collectionReads);
              verifiedCollectionReads = true;
            }
            verifiedOrdinal = ordinal;
          }
          if (edit.mode === "deposit" && edit.localRoutine)
            await candidate!.depositLocal(edit.signal, edit.value, edit.localRoutine, ordinal);
          else
            await candidate!.editSignal(edit.mode, edit.signal, edit.value, undefined, undefined, edit.select);
          editIndex++;
        }
      };
      const verifyEntryReads = async (tick: bigint) => {
        const reads = timeEntries?.reads.get(String(tick));
        if (reads?.length) await verifyCollectionReads(await candidate!.advanceToTimeEntry(tick), reads);
      };
      const committedLimit = partialSlot ? target - 1n : target;
      while (start !== undefined) {
        const page = await this.readWavePage(BigInt(start), committedLimit, 128, operation);
        for (const expected of page.samples) {
          operation.throwIfAborted();
          const tick = BigInt(expected.tick);
          if (verifiedTick === undefined && expected.tick !== first.tick)
            throw Error("The original run has no matching checkpoint sample.");
          if (tick > BigInt(observed.tick)) {
            await verifyEntryReads(tick);
            await replayStatementDeposits(expected.tick);
            observed = await candidate.advance(tick);
            if (ordered) {
              const retained = this.discardedThrough === undefined || tick > BigInt(this.discardedThrough);
              if (observed.nextEventOrdinal === undefined ||
                  (retained && !isDeepStrictEqual(this.sourceSlot(expected.tick), candidate.sourceSlot(expected.tick))))
                throw Error("Source replay diverged from the recorded statement sequence at tick " + expected.tick + ".");
            }
          }
          const reads = earlierReads?.get(expected.tick);
          if (reads?.length) await verifyCollectionReads(observed, reads);
          if (tick === target && collectionReads?.length) await verifyCollectionReads(observed, collectionReads);
          while (this.signalEdits[editIndex]?.tick === expected.tick) {
            const edit = this.signalEdits[editIndex++];
            observed = await candidate.editSignal(edit.mode, edit.signal, "value" in edit ? edit.value : undefined,
              undefined, undefined, edit.select);
          }
          if (expected.tick !== observed.tick || original.scale !== observed.scale ||
              !isDeepStrictEqual(expected.values, observed.values) ||
              (associativeKeys && (associativeKeys.some(([name, presence]) =>
                Object.hasOwn(expected.values, name) && observed.depositAssociative?.[name] !== presence) ||
                Object.keys(observed.depositAssociative ?? {}).some(name => !Object.hasOwn(original.depositAssociative!, name)))) ||
              candidate.repeatedTick || candidate.state !== "paused")
            throw Error("Replay diverged at recorded tick " + expected.tick + ".");
          verifiedTick = tick;
        }
        start = page.nextStart;
      }
      if (verifiedTick === undefined || (!partialSlot && verifiedTick !== target))
        throw Error("The requested time has no recorded end-of-slot sample.");
      if (targetEntry) {
        operation.throwIfAborted();
        const entry = await candidate.advanceToTimeEntry(target);
        if (!isDeepStrictEqual(entry.values, targetEntry.values) ||
            !isDeepStrictEqual(entry.depositAssociative, targetEntry.depositAssociative))
          throw Error("Replay diverged at the recorded time-slot entry at tick " + target + ".");
        await verifyCollectionReads(entry, [...collectionReads ?? [], ...timeEntries?.reads.get(entry.tick) ?? []]);
      } else if (statement) {
        operation.throwIfAborted();
        await verifyEntryReads(target);
        await replayStatementDeposits(statement.tick, statement.ordinal);
        await candidate.advanceToStatement(statement.ordinal, statement.tick);
        const expected = this.sourceSlot(statement.tick).filter(event => event.ordinal <= statement.ordinal);
        const actual = candidate.sourceSlot(statement.tick);
        if (!candidate.statementSnapshot || candidate.breakEvent?.ordinal !== statement.ordinal ||
            !isDeepStrictEqual(expected, actual) ||
            expected.some(event => !isDeepStrictEqual(
              this.statementSample(event), candidate.statementSample(event))))
          throw Error("Replay diverged before the recorded statement entry at tick " + statement.tick + ".");
        if (collectionReads?.length && !verifiedCollectionReads)
          await verifyCollectionReads(candidate.statementSnapshot, collectionReads);
      }
      operation.throwIfAborted();
      if (candidate.waveUpdate().historyFailure)
        throw Error("The replay could not retain its waveform history.");
      if (intermediate) {
        if (!this.supportsIntermediateReplayCheckpoints || !candidate.supportsIntermediateReplayCheckpoints)
          throw Error("Restoring this checkpoint requires a continuous execution event history.");
        if (ordered && candidate.executionHistory) {
          const suffixHistory = candidate.executionHistory;
          const suffixRecords = candidate.events.map(event => ({ event, statement: candidate!.statementSamples.get(event.ordinal) }));
          candidate.executionHistory = new LiveExecutionHistory();
          candidate.events = [];
          candidate.statementSamples.clear();
          candidate.discardedThrough = this.discardedThrough;
          candidate.discardedEvents = this.discardedEvents;
          try {
            for (const { event, statement } of this.recordedExecution(0n, firstTick)) {
              operation.throwIfAborted();
              candidate.recordExecution(event, statement && restoreStatementSample(statement));
            }
            for (const { event, statement } of suffixHistory.range(0n, lastExecutionTick)) {
              operation.throwIfAborted();
              candidate.recordExecution(event, statement && restoreStatementSample(statement));
            }
            for (const { event, statement } of suffixRecords) candidate.recordExecution(event, statement);
          } finally {
            suffixHistory.dispose();
          }
        } else if (ordered) {
          const prefix = this.events.filter(event => BigInt(event.tick) <= BigInt(first.tick));
          const combined = [...prefix, ...candidate.events];
          const trimmed = Math.max(0, combined.length - LIVE_EXECUTION_BUFFER_LIMIT);
          candidate.discardedThrough = candidate.discardedEvents > 0
            ? candidate.discardedThrough
            : combined[trimmed - 1]?.tick ?? this.discardedThrough;
          candidate.discardedEvents += this.discardedEvents + trimmed;
          candidate.events = combined.slice(trimmed);
          for (const event of candidate.events) {
            if (BigInt(event.tick) > BigInt(first.tick)) continue;
            const sample = this.statementSamples.get(event.ordinal);
            if (sample) candidate.statementSamples.set(event.ordinal, sample);
          }
          const retained = new Set(candidate.events.map(event => event.ordinal));
          for (const ordinal of candidate.statementSamples.keys())
            if (!retained.has(ordinal)) candidate.statementSamples.delete(ordinal);
        }
        candidate.waveHistory.dispose();
        candidate.waveHistory = await this.waveHistory.prefix(verifiedTick, operation);
        const earlier: LiveSnapshot[] = [];
        for await (const sample of candidate.waveHistory.before(verifiedTick, operation)) {
          earlier.push({ ...observed, ...sample });
          if (earlier.length === 255) break;
        }
        candidate.snapshots = [...earlier.reverse(), observed];
        candidate.discardedSnapshots = candidate.waveHistory.sampleCount - candidate.snapshots.length;
        candidate.sampleStarts.clear();
        for (const [name, tick] of this.sampleStarts)
          if (BigInt(tick) <= verifiedTick) candidate.sampleStarts.set(name, tick);
      }
      operation.throwIfAborted();
      this.replaying = false;
      this.requirePaused();
      if (this.snapshot !== original || this.statementSnapshot !== originalPause || this.timeEntrySnapshot !== originalEntry)
        throw Error("The original simulation moved during replay.");
      candidate.breakpoint = this.breakpoint;
      candidate.checkpointWriter = this.checkpointWriter;
      candidate.signalEditBase = this.signalEditBase;
      candidate.signalEdits = this.signalEdits.slice(0, editIndex);
      transferred = true;
      return candidate;
    } finally {
      this.replaying = false;
      if (!transferred && candidate) {
        candidate.dispose();
        candidate.disposeWaveHistory();
      }
    }
  }

  executionWindow(
    instance: string,
    signal: string,
    start: string,
    end: string,
    responseLimit = 256,
    statementSites: readonly NativeStatementSite[] = [],
    verifyOverridePrefix = false,
  ) {
    return this.executionWindows([{ instance, signal, statementSites, verifyOverridePrefix }], start, end, responseLimit)[0];
  }

  executionWindows(
    targets: readonly (ExecutionSignal & {
      statementSites?: readonly NativeStatementSite[];
      verifyOverridePrefix?: boolean;
    })[],
    start: string,
    end: string,
    responseLimit = 256,
  ) {
    const first = BigInt(start);
    const last = BigInt(end);
    if (!targets.length) return [];
    const windows = targets.map(target => {
      const name = target.instance + "." + target.signal;
      const changeStart = this.dynamicChangeStarts.get(name);
      const valueChangeEvents =
        this.snapshot?.valueChangeEvents === true &&
        Object.hasOwn(this.snapshot.values, name) &&
        (!this.dynamicallySampled.has(name) || (changeStart !== undefined && first > changeStart));
      const driverChangeMask = valueChangeEvents && this.snapshot?.driverSamples && !this.snapshot.driverChangeSamples
        ? "0".repeat(this.snapshot.values[name].length)
        : this.driverChangeMasks.get(name);
      const statementScope = !!(valueChangeEvents && this.snapshot?.statementEntryEvents &&
        !this.snapshot.executionEvents && this.nativeStatementScopes?.has(target.instance));
      const noPriorOverrides = target.verifyOverridePrefix && valueChangeEvents && this.snapshot?.overrideEvents &&
        !this.dynamicallySampled.has(name) && !this.missingOrdinals && this.discardedThrough === undefined;
      return {
        target, valueChangeEvents, driverChangeMask, statementScope, noPriorOverrides,
        events: [] as ExecutionEvent[], matched: 0,
      };
    });
    const index = indexExecutionTargets(windows, (event, { statementScope, target }) =>
      statementScope && matchesNativeStatementSite(event, target.statementSites ?? [], this.runInputs.workingDirectory));
    const checkPrefix = first > 0n && windows.some(window => window.noPriorOverrides);
    for (const { event } of this.recordedExecution(checkPrefix ? 0n : first, last)) {
      // Prefix events prove whether a force was already active. They do not
      // count against the result limit of any signal in the requested window.
      if (checkPrefix && BigInt(event.tick) < first) {
        if (event.signal !== undefined && (event.kind === "signal-forced" || event.kind === "signal-released"))
          for (const window of index.forSignal({ instance: event.instance, signal: event.signal }) ?? [])
            window.noPriorOverrides = false;
        continue;
      }
      for (const window of index.forEvent(event) ?? []) {
        const { target, driverChangeMask } = window;
        if (driverChangeMask && event.instance === target.instance && event.signal === target.signal &&
            (event.kind === "signal-value-changed" || event.kind === "contention-sampled") &&
            !matchesDriverChangeMask(event, driverChangeMask))
          throw Error("Driver callback does not match the registered signal bits.");
        window.matched++;
        window.events.push(event);
        if (window.events.length > responseLimit) window.events.shift();
      }
    }
    return windows.map(({ events, matched, valueChangeEvents, driverChangeMask, statementScope, noPriorOverrides }) => ({
      events,
      coverage: {
        available: this.supportsExecutionEvents() || valueChangeEvents,
        ...(valueChangeEvents ? { valueChangeEvents } : {}),
        ...(valueChangeEvents && this.snapshot?.overrideEvents && { overrideEvents: true }),
        ...(noPriorOverrides && { noPriorOverrides: true as const }),
        ...(valueChangeEvents && this.snapshot?.driverSamples && { driverSamples: true }),
        ...(valueChangeEvents && this.snapshot?.driverChangeSamples && { driverChangeSamples: true }),
        ...(valueChangeEvents && driverChangeMask && { driverChangeMask }),
        ...(statementScope
          ? { statementScope: true as const } : {}),
        missingOrdinals: this.missingOrdinals,
        olderEventsDiscarded:
          this.discardedThrough !== undefined &&
          BigInt(this.discardedThrough) >= first,
        responseOmitted: matched - events.length,
      },
    }));
  }

  sampledPath(name: string, aliases: readonly string[]) {
    if (this.sampleStarts.has(name)) return name;
    const matches = aliases.filter((alias) => this.sampleStarts.has(alias));
    return matches.length === 1 ? matches[0] : name;
  }

  sampledAt(name: string, tick: string) {
    const first = this.sampleStarts.get(name);
    return first !== undefined && BigInt(first) <= BigInt(tick);
  }

  compiledWriteProbes(instance: string, signal: string) {
    return this.writeProbes?.get(instance + "." + signal);
  }

  hasCompiledWriteProbe(statementId: string) {
    return this.writeProbeIds?.has(statementId);
  }

  // VCS need not stop at every tick. Between retained slot ends an earlier
  // observation is valid only with uninterrupted callbacks and no intervening
  // event. Do not insert an extra snapshot or a synthetic transition.
  private heldTraceSample(tick: bigint, signals: ReadonlyMap<number, string>, snapshots: readonly TraceSample[]) {
    if (!this.vcs || this.missingOrdinals || !this.snapshot?.valueChangeEvents) return;
    const index = snapshots.findIndex(sample => BigInt(sample.tick) > tick);
    if (index < 1) return;
    const earlier = snapshots[index - 1];
    const later = snapshots[index];
    const start = BigInt(earlier.tick);
    if (!earlier.valueChangeEvents || !later.valueChangeEvents ||
        (this.discardedThrough !== undefined && BigInt(this.discardedThrough) > start) ||
        !this.recordedExecution(start + 1n, tick).next().done) return;
    const watched = new Set(this.vcs.signals);
    let sampled = false;
    for (const signal of signals.values()) {
      if (!Object.hasOwn(earlier.values, signal)) continue;
      const dynamic = this.dynamicChangeStarts.get(signal);
      if (!watched.has(signal) && (dynamic === undefined || dynamic > start)) return;
      sampled = true;
    }
    if (sampled) return { earlier, nextTick: later.tick };
  }

  async traceWindow(signals: ReadonlyMap<number, string>, operation: AbortSignal, tick?: string, historyStart?: string) {
    operation.throwIfAborted();
    const current = this.snapshot;
    if (!current || !this.discardedSnapshots || this.waveHistory.startTick === undefined) return;
    if (tick !== undefined && !/^\d{1,20}$/.test(tick)) throw Error("Invalid live trace tick.");
    if (historyStart !== undefined && !/^\d{1,20}$/.test(historyStart))
      throw Error("The requested history is outside the live simulation window.");
    const end = BigInt(tick ?? current.tick);
    const start = historyStart === undefined ? undefined : BigInt(historyStart);
    if (start !== undefined && start >= BigInt(this.snapshots[0].tick) && start <= end) return;
    const history = this.waveHistory;
    const names = [...new Set(signals.values())].filter(name => this.sampleStarts.has(name));
    const { samples, limited } = await history.traceWindow(end, start, names, operation);
    if (current !== this.snapshot || history !== this.waveHistory)
      throw Error("The live simulation changed during trace.");
    const snapshots = samples.map(sample => ({
      ...sample, scale: current.scale, valueChangeEvents: this.uninterruptedValueCallbacks,
    }));
    return { snapshots, limited };
  }

  observations(
    signals: ReadonlyMap<number, string>,
    historyStart?: string,
    signedness?: ReadonlyMap<number, boolean>,
    bindings?: ReadonlyMap<number, Signal>,
    tick?: string,
    root?: number,
    packedRoot?: { width: number; bit?: number },
    archive?: { snapshots: readonly TraceSample[]; limited: boolean },
  ): Awaited<ReturnType<typeof readTraceObservations>> & {
    heldSample?: { fromTick: string; nextSnapshotTick: string };
  } {
    if (tick !== undefined && !/^\d{1,20}$/.test(tick))
      throw Error("Invalid live trace tick.");
    const snapshots = archive?.snapshots ?? this.snapshots;
    const automaticSearchLimited = historyStart === undefined && archive?.limited;
    historyStart ??= snapshots[0]?.tick;
    const position = tick === undefined ? undefined : BigInt(tick);
    const exact =
      position === undefined
        ? this.snapshot
        : snapshots.find(snapshot => BigInt(snapshot.tick) === position);
    const held = !exact && position !== undefined ? this.heldTraceSample(position, signals, snapshots) : undefined;
    const current = exact ?? held?.earlier;
    if (tick !== undefined && !current)
      throw Error("The requested tick has no retained live snapshot.");
    if (
      !current ||
      !historyStart ||
      !/^\d{1,20}$/.test(historyStart) ||
      BigInt(historyStart) > (position ?? BigInt(current.tick))
    )
      throw Error(
        "The requested history is outside the live simulation window.",
      );
    const requested = BigInt(historyStart);
    const first = BigInt(snapshots[0].tick);
    const lower = requested > first ? requested : first;
    const cursor = current;
    const end = position ?? BigInt(current.tick);
    const historyTruncated = requested < first && (archive ? archive.limited : this.discardedSnapshots > 0);
    function observe(
      signal: number,
      watchedSignal: string,
      binding?: Signal,
      packedWidth?: number,
    ): Awaited<
      ReturnType<typeof readTraceObservations>
    >["observations"][number] {
      const selection = tracePackedSelection(binding);
      const liveValue = (snapshot: TraceSample) => {
        const raw = Object.hasOwn(snapshot.values, watchedSignal)
          ? snapshot.values[watchedSignal]
          : undefined;
        if (packedWidth !== undefined && raw?.length !== packedWidth) return undefined;
        if (!binding || binding.real) return raw;
        if (packedWidth !== undefined && !selection.projected && binding.width !== packedWidth) {
          if (!selection.range || Math.abs(selection.range[0] - selection.range[1]) + 1 !== binding.width)
            return undefined;
          return sliceTraceBits(raw, [packedWidth - 1, 0], ...selection.range);
        }
        return project(
          normalizeBits(raw, binding.sourceWidth ?? binding.width),
          binding,
        );
      };
      let previous: { tick: string; value: string } | undefined;
      let initial: typeof previous;
      const history: { tick: string; value: string }[] = [];
      for (const snapshot of snapshots) {
        if (BigInt(snapshot.tick) > end) break;
        const value = liveValue(snapshot);
        if (value === undefined || value === previous?.value) continue;
        previous = { tick: snapshot.tick, value };
        if (BigInt(snapshot.tick) < lower) initial = previous;
        else history.push(previous);
      }
      const value = liveValue(cursor);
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
    // A reference dump can store a row separately while the simulator samples the entire declaration.
    const rootBinding = packedRoot?.bit !== undefined && archiveRoot ? {
      ...archiveRoot,
      sourceWidth: packedRoot.width,
      bitOffset: packedRoot.bit,
      packedRange: [packedRoot.width - 1, 0] as [number, number],
    } : archiveRoot;
    const observations = Array.from(signals, ([signal, waveformSignal]) =>
      observe(signal, waveformSignal,
        signal === root ? rootBinding : bindings?.get(signal),
        signal === root ? packedRoot?.width : undefined),
    );
    const rootSignal = root === undefined ? undefined : signals.get(root);
    const sourceWidth = packedRoot?.width ?? rootBinding?.sourceWidth;
    const wholeRoot =
      root !== undefined &&
      rootSignal &&
      rootBinding && sourceWidth &&
      (rootBinding.bitOffset !== undefined || rootBinding.width !== sourceWidth)
        ? observe(root, rootSignal, {
            ...rootBinding,
            width: sourceWidth,
            ...(packedRoot && { packedRange: [sourceWidth - 1, 0] as [number, number] }),
            bitOffset: undefined,
            sourceWidth: undefined,
          }, packedRoot?.width)
        : undefined;
    return {
      tick: end.toString(),
      historyStart: lower.toString(),
      historyEnd: end.toString(),
      ...(held && { heldSample: { fromTick: current.tick, nextSnapshotTick: held.nextTick } }),
      scale: current.scale,
      automaticSearchLimited: automaticSearchLimited || undefined,
      observations,
      ...(wholeRoot ? { wholeRoot } : {}),
    };
  }

  setBreakpoint(breakpoint?: LiveBreakpoint) {
    if (breakpoint && "statementId" in breakpoint) {
      const kinds = this.breakpointKinds();
      if (!kinds.length)
        throw Error(
          "The running simulation does not provide statement events.",
        );
      if (!kinds.includes(breakpoint.eventKind))
        throw Error(
          "The running simulation does not provide " +
            breakpoint.eventKind +
            " events.",
        );
      if (!breakpoint.instance.trim() || !breakpoint.statementId.trim())
        throw Error("Choose a recorded instance and statement ID.");
      if (
        breakpoint.timing !== undefined &&
        breakpoint.eventKind !== "assignment-committed"
      )
        throw Error(
          "Commit timing requires an assignment-committed breakpoint.",
        );
      if (
        breakpoint.timing === "simulator-commit" &&
        this.vcs &&
        !this.snapshot?.nbaCommitEvents &&
        !this.snapshot?.modportCommitEvents &&
        !this.snapshot?.blockingCommitEvents
      )
        throw Error(
          "The running VCS simulation does not provide simulator commit events.",
        );
    } else if (breakpoint && "signal" in breakpoint) {
      if (
        !Object.hasOwn(this.snapshot?.values ?? {}, breakpoint.signal) ||
        !/^[01xz]+$/i.test(breakpoint.value)
      )
        throw Error(
          "Use a sampled signal path and a binary, X or Z breakpoint value.",
        );
    }
    this.breakpoint = breakpoint;
    this.breakHit = undefined;
    this.breakEvent = undefined;
    this.matchingEvent = undefined;
    return this.status();
  }

  setDebugBreakpoints(breakpoints?: LiveTraceSession["debugBreakpoints"]) {
    this.debugBreakpoints = breakpoints;
    this.debugStatements = [];
    if (!breakpoints) this.periodicDebugTimes.clear();
  }

  hasOrderedValueChanges(signal: string) {
    return (
      this.pausedSnapshot?.valueChangeEvents === true &&
      (this.vcs?.signals.includes(signal) === true || this.dynamicChangeStarts.has(signal))
    );
  }

  async ensureOrderedValueChanges(signal: string) {
    if (this.hasOrderedValueChanges(signal)) return true;
    const snapshot = this.pausedSnapshot;
    if (!snapshot?.dynamicValueChangeEvents || this.state !== "paused" ||
        !this.dynamicallySampled.has(signal)) return false;
    const index = Object.keys(snapshot.values).indexOf(signal);
    if (index < 0) return false;
    try {
      await this.request(`watch-change ${index}`);
    } catch (error) {
      if (error instanceof Error && error.message === "VCS cannot register a live value-change callback for this signal.")
        return false;
      throw error;
    }
    this.dynamicChangeStarts.set(signal, BigInt(snapshot.tick));
    return true;
  }

  async configureSignalConditionSamples(signals: readonly string[]) {
    if (!this.vcs || !this.pausedSnapshot?.signalConditionSamples || this.state !== "paused") return;
    await this.configureWatchMask("condition-mask", this.conditionSampleSignals,
      signals.filter(signal => !this.signalChangeStopSignals.has(signal)));
  }

  async configureSignalChangeBreakpoints(signals: readonly string[]) {
    if (!this.pausedSnapshot?.dynamicSignalChangeBreakpoints || this.state !== "paused")
      throw Error("Attach with a current VCS VPI probe to change the signal breakpoint pause mode.");
    if (!signals.every(signal => this.hasOrderedValueChanges(signal)))
      throw Error("Value-change pauses require ordered callbacks for each breakpoint signal.");
    await this.configureWatchMask("break-mask", this.signalChangeStopSignals, signals);
  }

  private async configureWatchMask(command: "condition-mask" | "break-mask", active: Set<string>, signals: readonly string[]) {
    const watched = Object.keys(this.pausedSnapshot.values);
    const selected = watched.filter(signal => signals.includes(signal) && this.hasOrderedValueChanges(signal));
    if (selected.length === active.size && selected.every(signal => active.has(signal))) return;
    let mask = 0n;
    for (const [index, signal] of watched.entries())
      if (selected.includes(signal)) mask |= 1n << BigInt(index);
    await this.request(`${command} ${mask.toString(16)}`);
    active.clear();
    for (const signal of selected) active.add(signal);
  }

  private readonly periodicDebugTimes = new Map<bigint, bigint>();

  removePeriodicDebugTime(period: bigint) {
    this.periodicDebugTimes.delete(period);
  }

  async scheduleDebugTimes(times: Iterable<bigint>, periods: bigint[] = []) {
    const snapshot = this.pausedSnapshot;
    if (!this.vcs || !snapshot?.timeBreakpoints || this.state !== "paused")
      return false;
    const current = BigInt(snapshot.tick);
    const targets = new Set(times);
    for (const period of periods) targets.add(current + period);
    for (const target of targets)
      if (target > current) await this.scheduleDebugTime(target);
    for (const period of periods) this.periodicDebugTimes.set(period, current + period);
    return true;
  }

  private scheduleDebugTime(target: bigint) {
    return this.request(this.pausedSnapshot?.timeSlotEntryBreakpoints
      ? `schedule-entry ${target}` : `schedule ${target}`);
  }

  private async rearmPeriodicDebugTimes(tick: bigint) {
    const targets = new Set<bigint>();
    for (const [period, target] of this.periodicDebugTimes) {
      if (tick < target) continue;
      const following = target + ((tick - target) / period + 1n) * period;
      if (following > (1n << 64n) - 1n) this.periodicDebugTimes.delete(period);
      else {
        this.periodicDebugTimes.set(period, following);
        targets.add(following);
      }
    }
    for (const target of targets) await this.scheduleDebugTime(target);
  }

  onStop(listener: () => void) {
    this.stopListeners.add(listener);
    return () => this.stopListeners.delete(listener);
  }

  private notifyStop() {
    this.notifyWave();
    for (const listener of this.stopListeners) listener();
  }

  waveUpdate(): LiveWaveUpdate {
    return {
      sessionId: this.id,
      state: this.state,
      failure: this.failure,
      scale: this.pausedSnapshot?.scale,
      ...this.waveHistory.overviewFrame(),
    };
  }

  readWaveWindow(start: bigint, end: bigint, cursor: bigint) {
    return this.waveHistory.read(start, end, cursor);
  }

  readWavePage(start: bigint, end: bigint, limit: number, signal: AbortSignal) {
    return this.waveHistory.page(start, end, limit, signal);
  }

  disposeWaveHistory() {
    this.waveHistory.dispose();
    this.executionHistory?.dispose();
  }

  onWaveUpdate(listener: () => void) {
    this.waveListeners.add(listener);
    return () => this.waveListeners.delete(listener);
  }

  private notifyWave() {
    for (const listener of this.waveListeners) listener();
  }

  private clearHit() {
    this.breakHit = undefined;
    this.breakEvent = undefined;
    this.sourceReplayCursor = undefined;
    this.debugHit = undefined;
  }

  private supportsExecutionEvents() {
    return this.pausedSnapshot?.executionEvents ?? this.events.length > 0;
  }

  private breakpointKinds(): readonly StatementEventKind[] {
    return statementEventKinds.filter((kind) =>
      kind === "assignment-entered"
        ? this.pausedSnapshot?.statementEntryEvents === true
        : this.supportsExecutionEvents() &&
          (kind !== "assignment-superseded" || !this.vcs),
    );
  }

  async pause() {
    if (this.state === "running" || this.state === "stepping")
      this.state = "paused";
    await this.run;
    return this.status();
  }

  resume() {
    this.requirePaused();
    this.state = "running";
    this.notifyWave();
    this.clearHit();
    this.run = (async () => {
      try {
        while (this.state === "running") await this.advance();
      } catch (error) {
        this.fail(error instanceof Error ? error : Error(String(error)));
      } finally {
        this.run = undefined;
        this.notifyStop();
      }
    })();
    return this.status();
  }

  async stepClock(clock: string, cycles: number, operation?: AbortSignal) {
    operation?.throwIfAborted();
    this.requirePaused();
    if (
      !Number.isInteger(cycles) ||
      cycles < 1 ||
      cycles > 1000 ||
      !/^[01]$/.test((this.snapshot ?? this.pausedSnapshot)?.values[clock] ?? "")
    )
      throw Error("Choose a sampled one-bit clock and 1–1000 cycles.");
    let remaining = cycles;
    await this.step(
      10000,
      () => remaining > 0,
      (previous, next) => {
        if (previous.values[clock] === "0" && next.values[clock] === "1")
          remaining--;
      },
      operation,
    );
    return { ...this.status(), elapsedCycles: cycles - remaining };
  }

  async stepSlot() {
    this.requirePaused();
    await this.step(1, () => true);
    return this.status();
  }

  async stepStatement() {
    this.requirePaused();
    if (!this.snapshot?.interactiveStatements) return this.stepSlot();
    this.stepAtStatement = true;
    try {
      await this.step(10000, () => true);
      return this.status();
    } finally {
      this.stepAtStatement = false;
    }
  }

  private async step(
    limit: number,
    more: () => boolean,
    advanced?: (previous: LiveSnapshot, next: LiveSnapshot) => void,
    operation?: AbortSignal,
  ) {
    this.state = "stepping";
    this.notifyWave();
    this.clearHit();
    let slots = 0;
    this.run = (async () => {
      try {
        // Let the current command finish so the next request starts at a slot boundary.
        while (
          more() &&
          this.state === "stepping" &&
          !operation?.aborted &&
          slots++ < limit
        ) {
          const previous = this.snapshot ?? this.pausedSnapshot;
          const next = await this.advance();
          if (!this.statementSnapshot && !this.timeEntrySnapshot && !this.signalChangePause) advanced?.(previous, next);
        }
      } catch (error) {
        if (this.state !== "exited")
          this.fail(error instanceof Error ? error : Error(String(error)));
      } finally {
        if (this.state === "stepping") this.state = "paused";
        this.run = undefined;
        this.notifyStop();
      }
    })();
    await this.run;
    operation?.throwIfAborted();
  }

  private requirePaused() {
    if (this.state !== "paused" || this.waiting || this.run || this.replaying)
      throw Error("The live simulation is not ready for this action.");
  }

  private advanceToTimeEntry(tick: bigint) {
    const snapshot = this.snapshot;
    if (this.vcs || !snapshot?.timeSlotEntryBreakpoints || !snapshot.nextEditableTick ||
        this.timeEntrySnapshot || this.statementSnapshot ||
        tick <= BigInt(snapshot.tick) || tick > BigInt(snapshot.nextEditableTick))
      throw Error("The harness cannot enter the requested time slot.");
    return this.request(`advance-entry ${tick}`);
  }

  private async advance(replayTick?: bigint) {
    const previous = this.snapshot;
    this.advancing = true;
    if (!this.statementSnapshot) {
      this.debugValueHit = undefined;
      this.debugStatements = [];
    }
    this.matchingEvent = undefined;
    try {
      if (!this.debugBreakpoints) {
        if (this.conditionSampleSignals.size) {
          await this.request("condition-mask 0");
          this.conditionSampleSignals.clear();
        }
        if (this.signalChangeStopSignals.size && this.pausedSnapshot?.dynamicSignalChangeBreakpoints) {
          await this.request("break-mask 0");
          this.signalChangeStopSignals.clear();
        }
      }
      const upcoming = previous?.nextEditableTick;
      const due: ScheduledLiveSignalEdit[] = [];
      let exactStop: bigint | undefined;
      if (upcoming && previous) {
        const next = BigInt(upcoming);
        const after = BigInt(previous.tick);
        let deadline = this.timeEntrySnapshot ? BigInt(this.timeEntrySnapshot.tick) : undefined;
        if (deadline === undefined && previous.timeBreakpoints && !this.statementSnapshot) {
          deadline = replayTick ?? this.debugBreakpoints?.nextTimeStop?.(previous);
          if (replayTick === undefined && previous.timeSlotEntryBreakpoints &&
              deadline !== undefined && after < deadline && deadline <= next) {
            const entry = await this.advanceToTimeEntry(deadline);
            const hit = await this.debugBreakpoints?.timeSlotEntry?.(entry,
              entry.collectionReads ? (path, width) => this.queryCollectionElement(entry, path, width) : undefined);
            if (hit !== undefined || this.state === "paused") {
              this.debugHit = hit;
              this.state = "paused";
              return entry;
            }
          }
        }
        if (deadline !== undefined && after < deadline && deadline < next) exactStop = deadline;
        for (const edit of this.scheduledEdits) {
          const tick = nextScheduledSignalEditTick(edit, after);
          if (tick !== undefined && tick < next && (exactStop === undefined || tick <= exactStop))
            throw Error("The harness has no simulation slot at a scheduled signal edit time.");
          if (exactStop === undefined && tick === next) {
            if (edit.mode === "deposit" && !liveDepositElementPresent(previous, edit.signal)) {
              this.log("Skipped scheduled Deposit at tick " + upcoming + " because " + edit.signal + " was absent.");
            } else {
              due.push({ ...edit, tick: upcoming });
            }
          }
        }
      }
      const command = exactStop !== undefined ? `advance-to ${exactStop}` as const
        : due.length ? `advance-edits ${upcoming}\t${due.map(signalEditCommand).join("\t")}` as const
        : this.statementSnapshot ? "resume-statement" : "advance";
      let next = await this.request(command, undefined, undefined, due.length ? due : undefined);
      while (this.statementProbe) {
        const { snapshot, event, locals } = this.statementProbe;
        const breakpoint = this.debugBreakpoints?.statement(event);
        const hit = breakpoint?.query && snapshot.collectionReads
          ? await breakpoint.query(snapshot, locals,
            (path, width) => this.queryCollectionElement(snapshot, path, width, event.ordinal))
          : breakpoint?.sample(snapshot, locals);
        this.statementProbe = undefined;
        if (hit !== undefined || this.replayStatement === event.ordinal || this.stepAtStatement ||
            this.matchingEvent === event || (this.run && this.state === "paused")) {
          this.statementSnapshot = snapshot;
          this.breakEvent = event;
          this.debugHit = hit;
          if (this.matchingEvent === event) this.breakHit = this.breakpoint;
          this.state = "paused";
          return next;
        }
        next = await this.request("resume-statement");
      }
      while (this.timeEntrySnapshot || this.signalChangePause) {
        let hit: number | undefined;
        if (this.signalChangePause) {
          const { event, snapshot } = this.signalChangePause;
          hit = this.debugBreakpoints?.valueChange?.(event, snapshot);
          if (hit !== undefined) this.breakEvent = event;
        } else {
          hit = await this.debugBreakpoints?.timeSlotEntry?.(next);
          await this.rearmPeriodicDebugTimes(BigInt(next.tick));
        }
        if (hit !== undefined || this.state === "paused") {
          this.debugHit = hit;
          this.state = "paused";
          return next;
        }
        next = await this.request("advance");
      }
      if (previous && BigInt(previous.tick) === BigInt(next.tick))
        this.repeatedTick = true;
      if (this.checkpointWriter && this.state !== "exited" && this.supportsIntermediateReplayCheckpoints)
        await this.checkpointWriter(next.tick, directory => this.writeCheckpoint(directory, next, true));
      const breakpoint = this.breakpoint;
      if (breakpoint) {
        const matched =
          "statementId" in breakpoint
            ? this.matchingEvent !== undefined
            : next.values[breakpoint.signal]?.toLowerCase() ===
              breakpoint.value.toLowerCase();
        if (matched) {
          this.breakHit = breakpoint;
          this.breakEvent = this.matchingEvent;
          if (!next.done) this.state = "paused";
        }
      }
      let debugHit: number | undefined;
      for (const statement of this.debugStatements) {
        const hit = statement.evaluate(next);
        if (hit !== undefined && debugHit === undefined) {
          debugHit = hit;
          this.breakEvent = statement.event;
        }
      }
      const changed = this.debugValueHit as { id: number; event: ExecutionEvent } | undefined;
      if (changed && debugHit === undefined) {
        debugHit = changed.id;
        this.breakEvent = changed.event;
      }
      const sampledHit = await this.debugBreakpoints?.sample(next, previous,
        next.collectionReads && !next.done ? (path, width) => this.queryCollectionElement(next, path, width) : undefined);
      if (!next.done && !next.timeSlotEntryBreakpoints && this.periodicDebugTimes.size)
        await this.rearmPeriodicDebugTimes(BigInt(next.tick));
      debugHit ??= sampledHit;
      if (debugHit !== undefined) {
        this.debugHit = debugHit;
        if (!next.done) this.state = "paused";
      }
      return next;
    } finally {
      this.advancing = false;
      this.statementProbe = undefined;
      this.matchingEvent = undefined;
      if (!this.statementSnapshot) this.debugStatements = [];
    }
  }

  private readonly dynamicallySampled = new Set<string>();
  private readonly dynamicChangeStarts = new Map<string, bigint>();

  async availableSampleSignals(scope: string) {
    if (!this.vcs || !this.pausedSnapshot?.sampleCatalogue)
      throw Error(
        "The simulation provider does not expose its signal catalogue.",
      );
    if (this.state !== "paused") throw Error("Pause the simulation first.");
    if (
      !/^[A-Za-z_$][\w$]*(?:\[-?\d+\])?(?:\.[A-Za-z_$][\w$]*(?:\[-?\d+\])?)*$/.test(
        scope,
      ) ||
      scope.length > 4096
    )
      throw Error("Enter an elaborated VCS instance path.");
    const candidates = await this.request(`signals ${scope}`);
    return [...new Set(candidates)]
      .filter((name) => isVcsLiveSignal(name) && !this.sampleStarts.has(name))
      .sort();
  }

  async addSampleSignal(name: string) {
    const snapshot = this.pausedSnapshot;
    if (!this.vcs || !snapshot?.dynamicSampling)
      throw Error(
        "The simulation provider does not support adding sampled signals.",
      );
    if (this.state !== "paused") throw Error("Pause the simulation first.");
    if (!isVcsLiveSignal(name))
      throw Error("Enter a fully qualified VCS signal path.");
    if (Object.hasOwn(snapshot.values, name))
      return this.status();
    if (Object.keys(snapshot.values).length >= this.vcsWatchLimit)
      throw Error(`This VCS probe supports up to ${this.vcsWatchLimit} sampled signals.`);
    if (this.waiting) throw Error("A live simulation request is pending.");
    this.dynamicallySampled.add(name);
    try {
      await this.request(`sample ${name}`);
    } catch (error) {
      this.dynamicallySampled.delete(name);
      throw error;
    }
    return this.status();
  }

  async depositSignal(name: unknown, bits: unknown, tick?: unknown, editCount?: unknown) {
    return this.editSignal("deposit", name, bits, tick, editCount);
  }

  async editSignal(mode: unknown, name: unknown, bits?: unknown, tick?: unknown, editCount?: unknown,
    select?: unknown, statementOrdinal?: unknown) {
    return (await this.editSignalWithTarget(mode, name, bits, tick, editCount, select, statementOrdinal)).snapshot;
  }

  async editSignalWithTarget(mode: unknown, name: unknown, bits?: unknown, tick?: unknown, editCount?: unknown,
    select?: unknown, statementOrdinal?: unknown) {
    const snapshot = this.signalEditPause(tick, editCount, mode === "deposit");
    if (statementOrdinal !== undefined && (!this.statementSnapshot || statementOrdinal !== this.breakEvent?.ordinal))
      throw Error("The simulation moved to a different statement. Reselect the signal.");
    const locals = this.statementSnapshot && this.breakEvent
      ? this.statementSamples.get(this.breakEvent.ordinal)?.frameLocals : undefined;
    const edit = this.prepareSignalEdit(snapshot, mode, name, bits, select, locals);
    const selection = edit.select && livePackedSelection(
      (edit.mode === "deposit" ? snapshot.depositRanges : snapshot.forceRanges)?.[edit.signal], edit.select);
    const active = snapshot.forcedSignals?.includes(edit.signal) &&
      (!selection || liveForceMask(snapshot, edit.signal).slice(selection.start, selection.end).includes("1"));
    if (edit.mode === "release" && !active) throw Error("This selection has no active live force.");
    if (edit.mode === "deposit" && active) throw Error("Release the signal or selected bits before depositing a value.");
    const updated = await this.request(signalEditCommand(edit) as `${LiveSignalEdit["mode"]} ${string}`, undefined, edit);
    return { snapshot: updated, signal: edit.signal };
  }

  async depositLocal(name: unknown, value: unknown, routine: unknown, ordinal: unknown, tick?: unknown, editCount?: unknown) {
    this.requirePaused();
    const snapshot = this.statementSnapshot;
    const event = this.breakEvent;
    const locals = event && this.statementSamples.get(event.ordinal)?.frameLocals;
    if (!snapshot || !event || ordinal !== event.ordinal || routine !== locals?.routine ||
        (tick !== undefined && tick !== snapshot.tick) ||
        (editCount !== undefined && editCount !== this.signalEditBase + this.signalEdits.length))
      throw Error("The simulation moved to a different statement or edit. Reselect the local variable.");
    if (typeof name !== "string" || !locals?.editable?.includes(name))
      throw Error("The paused frame does not expose this local variable for Deposit.");
    const width = locals.values[name].length;
    if (typeof value !== "string" || value.length !== width || !/^[01]+$/.test(value))
      throw Error("Enter exactly " + width + " binary digits for this local variable.");
    const edit = { mode: "deposit" as const, signal: name, value, localRoutine: locals.routine };
    await this.request(signalEditCommand(edit) as `deposit ${string}`, undefined, edit);
    return { tick: snapshot.tick, value };
  }

  scheduleSignalEdit(mode: unknown, name: unknown, bits: unknown, select: unknown,
    atFs: unknown, releaseFs: unknown, tick?: unknown, editCount?: unknown,
    waveform?: { points?: unknown; repeatFs?: unknown; clock?: unknown }) {
    const snapshot = this.signalEditPause(tick, editCount);
    if (!snapshot.nextEditableTick) throw Error("The live harness does not advertise timed signal edits.");
    const earliest = BigInt(snapshot.nextEditableTick);
    const scale = femtosecondsPerTick(snapshot.scale);
    const now = BigInt(snapshot.tick);
    const ticks = (time: unknown, relative: boolean) => {
      const format = relative ? /^\+?\d{1,40}$/ : /^\d{1,40}$/;
      if (typeof time !== "string" || !format.test(time))
        throw Error("Enter a simulation time or relative delay in femtoseconds.");
      const fs = BigInt(time);
      if (fs % scale) throw Error("The requested time is between simulation ticks.");
      return fs / scale;
    };
    const resolveTick = (time: unknown) => {
      const target = ticks(time, true) + (typeof time === "string" && time.startsWith("+") ? now : 0n);
      if (target < earliest || target > 0xffffffffffffffffn)
        throw Error("Choose a future simulation tick supported by the harness.");
      return target;
    };

    const at = resolveTick(atFs);
    const edits: ScheduledLiveSignalEdit[] = [];
    let repeat = waveform?.repeatFs === undefined ? undefined : ticks(waveform.repeatFs, false);
    const add = (value: unknown, target: bigint) => {
      const prior = edits.at(-1);
      if (target > 0xffffffffffffffffn || (prior && target <= BigInt(prior.tick)))
        throw Error("Waveform times must increase and fit the simulation tick range.");
      const edit = this.prepareSignalEdit(snapshot, mode, name, value, select);
      edits.push({ ...edit, tick: String(target), submittedAt: snapshot.tick });
    };

    if (waveform?.clock !== undefined) {
      const clock = waveform.clock as { periodFs?: unknown; highFs?: unknown; startValue?: unknown } | null;
      if (!clock || mode !== "force" || waveform.points !== undefined || repeat !== undefined ||
          (clock.startValue !== "0" && clock.startValue !== "1"))
        throw Error("Choose a valid periodic Force clock.");
      repeat = ticks(clock.periodFs, false);
      const high = ticks(clock.highFs, false);
      if (high <= 0n || high >= repeat) throw Error("The clock high time must be within its period.");
      const { width } = resolveLiveSignalEditTarget(snapshot, mode, name, select);
      const level = (high: boolean) => (high ? "1" : "0").repeat(width);
      const startsHigh = clock.startValue === "1";
      add(level(startsHigh), at);
      add(level(!startsHigh), at + (startsHigh ? high : repeat - high));
    } else {
      add(bits, at);
      if (waveform?.points !== undefined) {
        if (mode === "release" || !Array.isArray(waveform.points) || waveform.points.length > 256)
          throw Error("Provide up to 256 ordered Force or Deposit waveform points.");
        for (const point of waveform.points) {
          if (!point || typeof point !== "object") throw Error("Invalid timed waveform point.");
          add(point.value, resolveTick(point.timeFs));
        }
      }
    }

    if (repeat !== undefined && (mode === "release" || repeat <= BigInt(edits.at(-1)!.tick) - at ||
        repeat > 0xffffffffffffffffn))
      throw Error("The repeat period must exceed the span of the waveform.");
    const release = releaseFs === undefined ? undefined : resolveTick(releaseFs);
    if (release !== undefined && (mode === "release" || (mode === "deposit" && repeat === undefined)))
      throw Error("Specify a release for Force or a stop time for repeating Deposit.");
    if (release !== undefined && release <= at) throw Error("Schedule Release after Force or Deposit starts.");
    const planId = randomUUID();
    const scheduled: ScheduledLiveSignalEdit[] = edits.filter(edit => release === undefined || BigInt(edit.tick) < release).map(edit => ({
      ...edit,
      planId,
      planStart: String(at),
      ...(repeat !== undefined && { repeatTicks: String(repeat) }),
      ...(release !== undefined && { untilTick: String(release) }),
    }));
    if (release !== undefined && mode === "force") {
      const { signal, select } = scheduled[0];
      scheduled.push({ mode: "release", signal, ...(select && { select }), tick: String(release), submittedAt: snapshot.tick,
        planId, planStart: String(at) });
    }
    const schedule = [...this.scheduledEdits, ...scheduled];
    if (Buffer.byteLength(JSON.stringify(schedule)) > 512 * 1024)
      throw Error("The scheduled signal edit history is full.");
    this.scheduledEdits = schedule;
    return scheduled;
  }

  pendingSignalPlans(): PendingLiveSignalPlan[] {
    const snapshot = this.snapshot;
    if (!snapshot?.nextEditableTick) return [];
    const now = BigInt(snapshot.tick);
    const plans = new Map<string, PendingLiveSignalPlan>();
    for (const edit of this.scheduledEdits) {
      const next = nextScheduledSignalEditTick(edit, now);
      if (next === undefined || !edit.planId) continue;
      const plan = plans.get(edit.planId) ?? {
        id: edit.planId, signal: edit.signal, ...(edit.select && { select: edit.select }),
        edits: [], canRelease: false,
      };
      plan.edits.push({ ...edit, tick: String(next) });
      if (edit.mode === "release" || (edit.mode === "force" && BigInt(edit.planStart ?? edit.tick) <= now)) {
        const selection = livePackedSelection(snapshot.forceRanges?.[edit.signal], edit.select);
        const mask = liveForceMask(snapshot, edit.signal);
        plan.canRelease ||= (selection ? mask.slice(selection.start, selection.end) : mask).includes("1");
      }
      plans.set(plan.id, plan);
    }
    const ordered = (a: ScheduledLiveSignalEdit, b: ScheduledLiveSignalEdit) =>
      BigInt(a.tick) < BigInt(b.tick) ? -1 : BigInt(a.tick) > BigInt(b.tick) ? 1 : 0;
    for (const plan of plans.values()) plan.edits.sort(ordered);
    return [...plans.values()].sort((a, b) => ordered(a.edits[0], b.edits[0]));
  }

  async cancelSignalPlan(id: unknown, release: unknown, tick: unknown, editCount: unknown) {
    const snapshot = this.signalEditPause(tick, editCount);
    const plan = this.pendingSignalPlans().find(plan => plan.id === id);
    if (!plan) throw Error("The selected signal plan has no pending edits.");
    if (release !== undefined && typeof release !== "boolean")
      throw Error("Choose whether to release the selected HDL bits.");
    if (release) {
      if (!plan.canRelease) throw Error("The selected signal plan has no active force to release.");
      await this.editSignal("release", plan.signal, undefined, tick, editCount, plan.select);
    }
    this.scheduledEdits = this.scheduledEdits.map(edit => edit.planId === plan.id
      ? { ...edit, cancelledAt: snapshot.tick } : edit);
    return { tick: snapshot.tick, released: release === true };
  }

  private signalEditPause(tick: unknown, editCount: unknown, permitStatement = false) {
    this.requirePaused();
    const snapshot = this.pausedSnapshot;
    const editableStatement = permitStatement && snapshot === this.statementSnapshot && snapshot?.statementDeposits === true;
    if (!snapshot || (snapshot !== this.snapshot && !editableStatement) || this.sourceReplayCursor)
      throw Error("Pause at an editable signal or at the end of a time slot.");
    if ((tick !== undefined && tick !== snapshot.tick) ||
        (editCount !== undefined && editCount !== this.signalEditBase + this.signalEdits.length))
      throw Error("The simulation moved or a signal was edited. Reselect the signal.");
    return snapshot;
  }

  private prepareSignalEdit(snapshot: LiveSnapshot, mode: unknown, name: unknown, bits: unknown, select: unknown,
    locals?: LiveFrameLocals, allowAbsent = false): LiveSignalEdit {
    if (mode !== "deposit" && mode !== "force" && mode !== "release")
      throw Error("Select a supported live signal edit.");
    const { signal, selection, width } = resolveLiveSignalEditTarget(snapshot, mode, name, select, locals, allowAbsent);
    const target = { signal, ...(selection && { select: selection.suffix }) };
    if (mode === "release") return { ...target, mode };
    if (typeof bits !== "string" || bits.length !== width || !/^[01]+$/.test(bits))
      throw Error("Enter exactly " + width + " binary digits for this selection.");
    return { ...target, mode, value: bits };
  }

  waitForCollectionRead() { return this.pendingCollectionRead; }

  async readCollectionElement(snapshot: LiveSnapshot, path: string, width: number) {
    while (this.pendingCollectionRead) await this.pendingCollectionRead;
    this.requirePaused();
    return this.queryCollectionElement(snapshot, path, width, this.statementSnapshot ? this.breakEvent?.ordinal : undefined);
  }

  private async queryCollectionElement(snapshot: LiveSnapshot, path: string, width: number, ordinal?: number) {
    if (!snapshot.collectionReads || (this.statementProbe?.snapshot ?? this.pausedSnapshot) !== snapshot)
      throw Error("The simulation moved while reading the collection. Evaluate at the new pause.");
    const keyed = associativeDepositMember(path);
    const declaration = keyed && snapshot.associativeCatalogues?.[keyed.root];
    const associative = Boolean(keyed && declaration && declaration.partial &&
      (keyed.key.startsWith('"') ? declaration.key === "string" &&
        associativeStringKey(keyed.key, declaration.stringEncoding === "bytes") === keyed.key
        : declaration.key === "integer") &&
      snapshot.associativeDefaults?.[keyed.root]?.length === width);
    const indexed = sampledUnpackedMember(path);
    if (!Number.isSafeInteger(width) || width < 1 || width > 4096 ||
        (!associative && (!isVcsLiveSignal(path) || !indexed || indexed.indices.length !== 1 ||
          !Object.hasOwn(snapshot.depositCollections ?? {}, indexed.name) ||
          indexed.indices[0] < 0 || !liveDepositElementPresent(snapshot, path))))
      throw Error("Choose an existing live collection and a valid element coordinate.");
    const pending = this.request("read-collection " + path, undefined, undefined, undefined,
      { path, width, tick: snapshot.tick, ordinal, associative });
    this.pendingCollectionRead = pending;
    try {
      const result = await pending;
      return typeof result === "string" ? result.toLowerCase() : result;
    } finally {
      this.pendingCollectionRead = undefined;
    }
  }

  private request(command: `signals ${string}`): Promise<string[]>;
  private request(command: string, fileReply: undefined, signalEdit: undefined,
    scheduledEdits: undefined, collectionRead: CollectionRead): Promise<CollectionReadResult>;
  private request(
    command: "current" | "advance" | `advance-entry ${bigint}` | `advance-to ${bigint}` | `advance-edits ${string}` | "resume-statement" | `sample ${string}` | `${LiveSignalEdit["mode"]} ${string}` | `watch-change ${number}` | `condition-mask ${string}` | `break-mask ${string}` | `schedule ${bigint}` | `schedule-entry ${bigint}` | `checkpoint ${string}` | `checkpoint-entry ${string}` | `export-output ${string}`,
    fileReply?: NonNullable<LiveTraceSession["waiting"]>["fileReply"],
    signalEdit?: LiveSignalEdit,
    scheduledEdits?: ScheduledLiveSignalEdit[],
  ): Promise<LiveSnapshot>;
  private request(command: string, fileReply?: NonNullable<LiveTraceSession["waiting"]>["fileReply"],
    signalEdit?: LiveSignalEdit, scheduledEdits?: ScheduledLiveSignalEdit[],
    collectionRead?: CollectionRead): Promise<LiveSnapshot | string[] | CollectionReadResult> {
    if (this.waiting)
      return Promise.reject(Error("A live simulation request is pending."));
    return new Promise((resolve, reject) => {
      // VCS loads the design and initializes its PLI libraries before it can
      // return the first snapshot. Subsequent commands use the interactive limit.
      const startingVcs = this.vcs && command === "current";
      const timeout = setTimeout(() => {
        this.fail(Error("The live simulation timed out."));
        this.dispose();
      }, fileReply || startingVcs ? 60000 : 5000);
      const settle = () => {
        clearTimeout(timeout);
        this.waiting = undefined;
      };
      this.waiting = {
        command,
        refreshTimeout: () => timeout.refresh(),
        fileReply,
        signalEdit,
        scheduledEdits,
        ...(collectionRead && { collectionRead: { ...collectionRead, resolve(bits: CollectionReadResult) {
          settle();
          resolve(bits);
        } } }),
        resolve: (value) => {
          settle();
          resolve(value);
        },
        ...(command.startsWith("signals ")
          ? {
              catalogue: (names: string[]) => {
                settle();
                resolve(names);
              },
            }
          : {}),
        reject: (error) => {
          settle();
          reject(error);
        },
      };
      this.child.stdin.write(command + "\n", (error) => {
        if (error) this.fail(error);
      });
    });
  }

  private fail(error: Error) {
    if (this.state === "exited") return;
    this.failure = error.message;
    this.state = "error";
    this.waiting?.reject(error);
  }

  dispose() {
    if (this.state !== "error") this.state = "exited";
    this.waiting?.reject(Error("Live trace session closed."));
    this.child.kill();
    if (!this.run) this.notifyStop();
  }
}
