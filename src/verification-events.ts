// SPDX-License-Identifier: MPL-2.0

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { femtosecondsPerTick } from "./wave-compare";
import type { DecodeResult, DecoderTransaction } from "./decoder-runtime/types";
import type { Backend } from "./backend";
import type { BackendProtocol } from "./shared/protocol";
import { VcsFailureReader, vcsDiagnosticTail, type VcsFailure } from "./verification-vcs-failures";
import { assertionSamplePrefix, associateAssertionSamples, readAssertionSample, type AssertionSample } from "./verification-assertion-samples";
import { assertionStagePrefix, readAssertionStage, type AssertionStage } from "./verification-assertion-stages";
import { readAssertionWindow, type AssertionWindow } from "./verification-assertion-index";
import type { LogWindow } from "./verification-log-index";
import { readReplayCache, writeReplayCache } from "./rtl-execution-cache";
import { inspectFsdbRecording, isFsdb } from "./fsdb-recording";
import { readSegmentedTransactions, type TransactionSegment } from "./verification-segmented-transactions";
import { parseUvmFactorySnapshot, recordedUvmFactory, recordedUvmSequence, uvmHistoryStream,
  type RecordedUvmFactoryEvent, type RecordedUvmSequence, type UvmFactorySnapshot, type UvmHistoryStream } from "./verification-uvm-history";

export type VerificationBackend = (filename: string) => Backend;
type ReadOptions = {
  scale?: string;
  limit?: number;
  kind?: VerificationEvent["kind"];
  backend?: VerificationBackend;
  independentTransactions?: boolean;
  independentAssertions?: boolean;
  assertionQuery?: BackendProtocol["fsdbAssertions"]["args"]["assertionQuery"];
  assertionWindow?: AssertionWindow;
  replayAssertion?: { path: string; startFs: string; endFs: string };
  assertionRecord?: number;
  recordingIdentity?: string;
  captureFsdbRange?: boolean | "segmented";
  assertionRecords?: readonly number[];
  assertionStagesOnly?: boolean;
  textWindow?: LogWindow;
  failuresOnly?: boolean;
  visitFailure?: (event: VerificationEvent) => void | Promise<void>;
  transactionQuery?: Omit<
    NonNullable<
      BackendProtocol["fsdbTransactions"]["args"]["transactionQuery"]
    >,
    "scaleFs" | "index" | "buildIndex"
  >;
};

export interface VerificationEvent {
  kind: "assertion" | "log" | "uvm" | "transaction";
  path: string;
  tick?: string;
  endTick?: string;
  attempt?: string;
  result?:
    | "pass"
    | "fail"
    | "vacuous"
    | "disabled"
    | "accepted"
    | "incomplete"
    | "no-match"
    | "unknown";
  severity?: string;
  message?: string;
  source?: { file: string; line: number; column?: number };
  signals?: string[];
  component?: string;
  sequence?: string;
  subsequences?: string[];
  localVariables?: Record<string, string | number | boolean | null>;
  attributes?: Record<string, string | number | boolean | null>;
  record: number;
  nativeTime?: { start: string; end?: string; scaleFs: string };
  nativeStatus?: string;
  diagnostic?: VcsFailure;
  offendingExpressions?: string[];
  sampledValues?: AssertionSample[];
  nativeTransaction?: Omit<
    BackendProtocol["fsdbTransactions"]["result"]["transactions"][number],
    "start" | "end"
  >;
  uvmHistory?: UvmHistoryStream;
  uvmSequence?: RecordedUvmSequence;
  uvmFactory?: RecordedUvmFactoryEvent;
  uvmFactorySnapshot?: UvmFactorySnapshot;
}

export function isVerificationFailure(event: VerificationEvent) {
  const severity = event.severity?.replace(/^UVM_/, "");
  return event.result === "fail" || severity === "ERROR" || severity === "FATAL";
}

const nativeHeader = "wave-workbench-vpi-sva";
const nativeEnd = "wave-workbench-vpi-sva-end";
const nativeCounters = [
  "assertions",
  "starts",
  "results",
  "invalidAttempts",
  "missingResultCallbacks",
  "missingVacuousCallbacks",
  "missingDisabledCallbacks",
] as const;
type NativeSummary = Record<(typeof nativeCounters)[number], number>;

const tick = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,20}$/.test(value);

function structured(value: unknown, record: number): VerificationEvent {
  const entry = value as VerificationEvent;
  if (
    !entry ||
    !["assertion", "log", "uvm", "transaction"].includes(entry.kind) ||
    typeof entry.path !== "string" ||
    !entry.path ||
    (entry.tick !== undefined && !tick(entry.tick)) ||
    (entry.endTick !== undefined &&
      (!tick(entry.endTick) ||
        !entry.tick ||
        BigInt(entry.endTick) < BigInt(entry.tick))) ||
    (entry.kind === "assertion" &&
      (!entry.attempt ||
        !entry.tick ||
        !entry.endTick ||
        !entry.result ||
        ![
          "pass",
          "fail",
          "vacuous",
          "disabled",
          "accepted",
          "incomplete",
          "no-match",
          "unknown",
        ].includes(entry.result)))
  )
    throw Error("Invalid verification event.");
  for (const key of [
    "attempt",
    "message",
    "severity",
    "component",
    "sequence",
  ] as const)
    if (entry[key] !== undefined && typeof entry[key] !== "string")
      throw Error("Invalid verification event " + key + ".");
  if (
    entry.subsequences !== undefined &&
    (!Array.isArray(entry.subsequences) ||
      entry.subsequences.length > 64 ||
      entry.subsequences.some(
        (name) => typeof name !== "string" || !name || name.length > 4096,
      ))
  )
    throw Error("Invalid verification event subsequences.");
  if (
    entry.localVariables !== undefined &&
    (!entry.localVariables ||
      typeof entry.localVariables !== "object" ||
      Array.isArray(entry.localVariables) ||
      Object.keys(entry.localVariables).length > 64 ||
      Object.entries(entry.localVariables).some(
        ([name, value]) =>
          !name || name.length > 4096 ||
          (value !== null && !["string", "number", "boolean"].includes(typeof value)),
      ))
  )
    throw Error("Invalid verification event local variables.");
  if (
    entry.source !== undefined &&
    (!entry.source ||
      typeof entry.source.file !== "string" ||
      !entry.source.file ||
      !Number.isSafeInteger(entry.source.line) ||
      entry.source.line < 1 ||
      (entry.source.column !== undefined &&
        (!Number.isSafeInteger(entry.source.column) ||
          entry.source.column < 1)))
  )
    throw Error("Invalid event source location.");
  if (
    entry.signals !== undefined &&
    (!Array.isArray(entry.signals) ||
      entry.signals.length > 64 ||
      entry.signals.some((name) => typeof name !== "string" || !name))
  )
    throw Error("Invalid verification event signals.");
  if (entry.offendingExpressions !== undefined &&
      (!Array.isArray(entry.offendingExpressions) || entry.offendingExpressions.length > 64 ||
       entry.offendingExpressions.some(expression => typeof expression !== "string" || !expression || expression.length > 4096)))
    throw Error("Invalid assertion offending expressions.");
  const native = entry.nativeTime;
  if (native !== undefined &&
      (!native || !tick(native.start) || !tick(native.scaleFs) ||
        BigInt(native.scaleFs) === 0n ||
        (native.end !== undefined &&
          (!tick(native.end) || BigInt(native.end) < BigInt(native.start)))))
    throw Error("Invalid native verification event time.");
  if (
    entry.attributes !== undefined &&
    (!entry.attributes ||
      typeof entry.attributes !== "object" ||
      Array.isArray(entry.attributes) ||
      Object.values(entry.attributes).some(
        (value) =>
          value !== null &&
          !["string", "number", "boolean"].includes(typeof value),
      ))
  )
    throw Error("Invalid verification event attributes.");
  const event = { ...entry, record };
  delete event.sampledValues;
  return event;
}

export const vcsLogHeader =
  /^(Error|Fatal|Warning):\s*"([^"]+)",\s*(\d+):\s+(\S+):\s+at time (\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\b/;

const verilatorAssertionHeader =
  /^\[\s*(\d{1,20}(?:\.\d{1,12})?)\s*(fs|ps|ns|us|ms|s)?\]\s+%(?:Error|Fatal):\s+(.+):([1-9]\d{0,8}):\s+Assertion failed in ([^\s:]+)(?::\s*(.*))?$/;
const verilatorStop = /^%Error:\s+(.+):([1-9]\d{0,8}):\s+Verilog \$stop$/;

function logEvent(
  line: string,
  record: number,
  scaleFs?: bigint,
): VerificationEvent | undefined {
  const attempt =
    /^"([^"]+)",\s*(\d+):\s+(\S+):\s+started at (\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\s+(failed|passed) at (\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)/.exec(
      line,
    );
  const vcs = vcsLogHeader.exec(line);
  const verilator = verilatorAssertionHeader.exec(line);
  const uvm =
    /^(UVM_\w+)\s+(\S+?)\((\d+)\)\s+@\s+(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)?\s*:\s*(\S+)\s*(?:\[([^\]]+)\]\s*)?(.*)$/.exec(
      line.trim(),
    );
  const general =
    /^(?:\[([0-9.]+)\s*(fs|ps|ns|us|ms|s)?\]\s*)?(ERROR|FATAL|WARNING|WARN|INFO|DEBUG)\b\s*:?[ \t]*(.*)$/i.exec(
      line.trim(),
    );
  if (!uvm && !general && !attempt && !vcs && !verilator) return undefined;
  const convert = (time: string | undefined, unit: string | undefined) => {
    if (!time) return undefined;
    if (!unit) return tick(time) ? time : undefined;
    if (Number(time) === 0) return "0";
    const physical = femtosecondsPerTick(time + unit);
    return scaleFs && physical % scaleFs === 0n
      ? String(physical / scaleFs)
      : undefined;
  };
  if (verilator) {
    const [, timestamp, unit, file, lineNumber, path, message] = verilator;
    const reported = unit || scaleFs !== undefined ? convert(timestamp, unit) : undefined;
    const point = unit
      ? { tick: Number(timestamp) === 0 ? "0" : String(femtosecondsPerTick(timestamp + unit)), scale: "1" }
      : reported !== undefined && scaleFs !== undefined ? { tick: reported, scale: String(scaleFs) } : undefined;
    return {
      kind: "assertion", path, result: "fail", attempt: "verilator:" + record,
      tick: reported, endTick: reported,
      nativeTime: point && { start: point.tick, end: point.tick, scaleFs: point.scale },
      source: { file, line: Number(lineNumber) }, message, record,
    };
  }
  if (attempt)
    return {
      kind: "assertion" as const,
      path: attempt[3],
      attempt: "log:" + record,
      tick: convert(attempt[4], attempt[5]),
      endTick: convert(attempt[7], attempt[8]),
      nativeTime: {
        start: Number(attempt[4]) === 0 ? "0" : String(femtosecondsPerTick(attempt[4] + attempt[5])),
        end: Number(attempt[7]) === 0 ? "0" : String(femtosecondsPerTick(attempt[7] + attempt[8])),
        scaleFs: "1",
      },
      result: attempt[6] === "failed" ? ("fail" as const) : ("pass" as const),
      source: { file: attempt[1], line: Number(attempt[2]) },
      record,
    };
  if (vcs)
    return {
      kind: "log" as const,
      path: vcs[4],
      tick: convert(vcs[5], vcs[6]),
      severity: vcs[1].toUpperCase(),
      source: { file: vcs[2], line: Number(vcs[3]) },
      message: line,
      record,
    };
  return uvm
    ? {
        kind: "uvm" as const,
        path: uvm[6],
        component: uvm[6],
        tick: convert(uvm[4], uvm[5]),
        severity: uvm[1],
        source: { file: uvm[2], line: Number(uvm[3]) },
        message: (uvm[7] ? "[" + uvm[7] + "] " : "") + uvm[8],
        record,
      }
    : {
        kind: "log" as const,
        path: "",
        tick: convert(general![1], general![2]),
        severity: general![3].toUpperCase(),
        message: general![4],
        record,
      };
}

export async function readVerificationEvents(
  filename: string,
  options: ReadOptions,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const selected = options.assertionRecord;
  if (options.assertionStagesOnly && isFsdb(filename))
    throw Error("Select the simulator assertion stage log.");
  if (selected !== undefined &&
      (!Number.isSafeInteger(selected) || selected < 1 || options.kind !== "assertion" ||
       options.assertionQuery || options.assertionWindow || options.replayAssertion))
    throw Error("Specify a positive assertion record number.");
  if (isFsdb(filename))
    return readFsdbVerification(filename, options, operation);
  if (options.recordingIdentity !== undefined) throw Error("A recording identity requires FSDB input.");
  if (options.transactionQuery)
    throw Error("Native transaction queries require an FSDB file.");
  if (options.assertionQuery || options.assertionWindow)
    throw Error("An assertion path and start-time query requires an FSDB file.");
  const scaleFs = options.scale
    ? femtosecondsPerTick(options.scale)
    : undefined;
  const window = options.textWindow;
  const requestedRecords = window && new Set(window.records);
  const lastRequested = window?.records.at(-1);
  const input = createReadStream(filename, {
    encoding: "utf8",
    signal: operation,
    start: window?.offset,
  });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const events: VerificationEvent[] = [];
  const vcsFailures = new VcsFailureReader();
  const issues: { record: number; message: string }[] = [];
  let native: { scaleFs: string; scope: string } | undefined;
  let summary: NativeSummary | undefined;
  let nativeResults = 0,
    unaligned = 0;
  let record = (window?.record ?? 1) - 1,
    truncated = false,
    invalid = 0;
  let logFailure: VerificationEvent | undefined;
  let factoryReport: { event: VerificationEvent; lines: string[]; size: number } | undefined;
  const assertionSamples: ReturnType<typeof readAssertionSample>[] = [];
  let assertionSamplesTruncated = false;
  let hasAssertionSamples = false;
  const assertionStages: AssertionStage[] = [];
  const replay = options.replayAssertion;
  const visitFailure = options.visitFailure;
  const pending: VerificationEvent[] = [];
  let assertionStagesTruncated = false;
  let assertionStagesInvalid = 0;
  try {
    for await (const raw of lines) {
      operation.throwIfAborted();
      record++;
      while (pending.length && record > pending[0].record + vcsDiagnosticTail) {
        const visited = visitFailure?.(pending.shift()!);
        if (visited) await visited;
      }
      if (selected !== undefined && record !== 1 && record < selected) continue;
      const line = raw.trim();
      if (options.assertionStagesOnly && !line.startsWith(assertionStagePrefix)) continue;
      if (factoryReport) {
        if (line === "####") {
          const snapshot = parseUvmFactorySnapshot(factoryReport.lines);
          if (snapshot) factoryReport.event.uvmFactorySnapshot = snapshot;
          factoryReport = undefined;
          continue;
        }
        if ((line && !factoryReport.lines.length && !line.startsWith("#### Factory Configuration")) ||
            /^(?:UVM_\w+\s|(?:ERROR|FATAL|WARNING|WARN)\b)/.test(line) ||
            factoryReport.size + raw.length > 256 * 1024 ||
            factoryReport.lines.length >= 16_384) factoryReport = undefined;
        else if (line || factoryReport.lines.length) {
          factoryReport.lines.push(raw);
          factoryReport.size += raw.length;
          continue;
        }
      }
      if (logFailure && /^\s+Offending\s+'/.test(raw)) {
        const expression = /^Offending\s+'(.{1,4096})'\s*$/.exec(line)?.[1];
        if (expression) {
          const expressions = logFailure.offendingExpressions ??= [];
          if (expressions.length < 64 && !expressions.includes(expression))
            expressions.push(expression);
          continue;
        }
      }
      if (logFailure?.attempt === "verilator:" + (record - 1) && logFailure.source) {
        const stop = verilatorStop.exec(line);
        if (stop && Number(stop[2]) === logFailure.source.line &&
            stop[1].split(/[\\/]/).at(-1) === logFailure.source.file) {
          logFailure.source.file = stop[1];
          continue;
        }
      }
      if (selected !== undefined && record > selected) break;
      if (lastRequested !== undefined && record > lastRequested + vcsDiagnosticTail) break;
      logFailure = undefined;
      if (!line) continue;
      try {
        if (line.length > 256 * 1024)
          throw Error("Verification record exceeds 256 KiB.");
        if (!native && line.startsWith(assertionSamplePrefix)) {
          if (!options.kind || options.kind === "assertion") {
            const sample = readAssertionSample(line);
            hasAssertionSamples = true;
            if (!visitFailure && (!replay || sample.path === replay.path && sample.endFs === replay.endFs &&
                (sample.startFs === undefined || sample.startFs === replay.startFs))) {
              if (assertionSamples.length < 65536) assertionSamples.push(sample);
              else assertionSamplesTruncated = true;
            }
          }
          continue;
        }
        if (!native && line.startsWith(assertionStagePrefix)) {
          if (!options.kind || options.kind === "assertion") {
            try {
              const stage = readAssertionStage(line, record);
              if (!visitFailure && (!replay || stage.path === replay.path && stage.startFs === replay.startFs)) {
                if (assertionStages.length < 65536) assertionStages.push(stage);
                else assertionStagesTruncated = true;
              }
            } catch (error) {
              assertionStagesInvalid++;
              if (issues.length < 100) issues.push({ record, message: String(error) });
            }
          }
          continue;
        }
        const object = line.startsWith("{") ? JSON.parse(line) : undefined;
        if (object?.format === nativeHeader) {
          if (
            native ||
            record !== 1 ||
            object.version !== 1 ||
            !tick(object.scaleFs) ||
            BigInt(object.scaleFs) === 0n ||
            typeof object.scope !== "string"
          )
            throw Error("Invalid VPI assertion recording header.");
          native = { scaleFs: object.scaleFs, scope: object.scope };
          continue;
        }
        if (selected !== undefined && record !== selected) continue;
        if (object?.format === nativeEnd) {
          if (
            !native ||
            summary ||
            !nativeCounters.every(
              (key) => Number.isSafeInteger(object[key]) && object[key] >= 0,
            )
          )
            throw Error("Invalid VPI assertion recording summary.");
          summary = Object.fromEntries(
            nativeCounters.map((key) => [key, object[key]]),
          ) as NativeSummary;
          continue;
        }
        if (summary)
          throw Error(
            "Unexpected record after VPI assertion recording summary.",
          );
        const entry = line.startsWith("{")
          ? structured(object, record)
          : vcsFailures.read(line, record) ?? logEvent(line, record, scaleFs);
        if (entry?.kind === "assertion" && entry.result === "fail" &&
            (entry.attempt === "log:" + record || entry.attempt === "verilator:" + record))
          logFailure = entry;
        if (native) {
          if (
            entry?.kind !== "assertion" ||
            entry.tick === undefined ||
            entry.endTick === undefined
          )
            throw Error("Invalid VPI assertion attempt record.");
          nativeResults++;
          const sourceScale = BigInt(native.scaleFs);
          const start = BigInt(entry.tick) * sourceScale;
          const end = BigInt(entry.endTick) * sourceScale;
          const targetScale = scaleFs ?? sourceScale;
          entry.nativeTime = {
            start: entry.tick,
            end: entry.endTick,
            scaleFs: native.scaleFs,
          };
          if (start % targetScale === 0n && end % targetScale === 0n) {
            entry.tick = String(start / targetScale);
            entry.endTick = String(end / targetScale);
          } else {
            entry.tick = entry.endTick = undefined;
            unaligned++;
          }
        }
        if (!entry || (options.kind && entry.kind !== options.kind)) continue;
        if (requestedRecords && !requestedRecords.has(record)) continue;
        if (options.failuresOnly && !isVerificationFailure(entry)) continue;
        if (replay) {
          const time = entry.nativeTime;
          if (entry.kind !== "assertion" || entry.path !== replay.path || time?.end === undefined ||
              String(BigInt(time.end) * BigInt(time.scaleFs)) !== replay.endFs) continue;
        }
        if (events.length >= (options.limit ?? 10000)) {
          truncated = true;
          break;
        }
        if (visitFailure) pending.push(entry);
        else {
          events.push(entry);
          if (entry.kind === "uvm" && entry.message?.startsWith("[UVM/FACTORY/PRINT]"))
            factoryReport = { event: entry, lines: [], size: 0 };
        }
      } catch (error) {
        invalid++;
        if (issues.length < 100)
          issues.push({ record, message: String(error) });
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  for (const entry of pending) {
    const visited = visitFailure?.(entry);
    if (visited) await visited;
  }
  events.sort((a, b) => {
    if (a.tick === undefined)
      return b.tick === undefined ? a.record - b.record : 1;
    if (b.tick === undefined) return -1;
    const x = BigInt(a.endTick ?? a.tick),
      y = BigInt(b.endTick ?? b.tick);
    return x < y ? -1 : x > y ? 1 : a.record - b.record;
  });
  const coverage = native && {
    format: nativeHeader,
    ...native,
    summary,
    unaligned,
    finalized: summary !== undefined && summary.results === nativeResults,
    complete: Boolean(
      summary &&
        summary.results === nativeResults &&
        summary.assertions > 0 &&
        summary.starts === summary.results &&
        !summary.missingResultCallbacks &&
        !summary.missingVacuousCallbacks &&
        !summary.missingDisabledCallbacks &&
        !summary.invalidAttempts &&
        !invalid &&
        !truncated &&
        !unaligned,
    ),
  };
  const readAllSamples = !truncated && !assertionSamplesTruncated && !invalid;
  const association = assertionSamples.length
    ? associateAssertionSamples(readAllSamples ? events : [], assertionSamples, scaleFs)
    : undefined;
  const sampleAssociation = association && {
    ...association,
    complete: readAllSamples && !association.ambiguous && !association.unmatched && !association.conflicts,
  };
  const assertionStageLog = (assertionStages.length || assertionStagesInvalid) ? {
    stages: assertionStages,
    invalid: assertionStagesInvalid,
    truncated: assertionStagesTruncated,
    complete: !truncated && !invalid && !assertionStagesTruncated && !assertionStagesInvalid,
  } : undefined;
  return {
    filename,
    events,
    truncated,
    invalid,
    issues,
    ...(coverage && { coverage }),
    ...(sampleAssociation && { sampleAssociation }),
    ...(visitFailure && hasAssertionSamples && { hasAssertionSamples: true }),
    ...(assertionStageLog && { assertionStageLog }),
  };
}

async function readFsdbVerification(
  filename: string,
  options: ReadOptions,
  operation: AbortSignal,
) {
  if (!options.backend)
    throw Error(
      "Reading verification records from FSDB requires a configured FSDB backend.",
    );
  const createBackend = options.backend;
  const transactionQuery = options.transactionQuery;
  const assertionQuery = options.assertionQuery;
  const assertionWindow = options.assertionWindow;
  const assertionRecords = options.assertionRecords;
  if (transactionQuery && options.kind && options.kind !== "transaction")
    throw Error("FSDB stream, time and ID queries apply to transactions.");
  if ((assertionQuery || assertionWindow) && (transactionQuery || (options.kind && options.kind !== "assertion")))
    throw Error("FSDB assertion path and start-time filters apply to assertions.");
  if (assertionQuery && assertionWindow) throw Error("Choose one FSDB assertion filter.");
  if (assertionRecords !== undefined &&
      (options.kind !== "assertion" || assertionQuery || assertionWindow || transactionQuery || options.assertionRecord !== undefined ||
       !assertionRecords.length || assertionRecords.length > 1000 ||
       assertionRecords.some((record, index) => !Number.isSafeInteger(record) ||
         record < 1 || (index > 0 && record <= assertionRecords[index - 1]))))
    throw Error("Specify 1 to 1000 distinct FSDB assertion records in ascending order.");
  const recording = await inspectFsdbRecording(filename);
  const identity = recording?.identity;
  const assertionSegments = options.independentAssertions && recording?.segmented
    ? { mode: recording.modes[0] ?? "stitch", paths: recording.segments } as const : undefined;
  if (options.recordingIdentity !== undefined && options.recordingIdentity !== identity)
    throw Error("The FSDB recording changed. Read the current recording before reusing record numbers or transaction IDs.");
  const query = async <M extends "fsdbAssertions" | "fsdbTransactions">(
    method: M, offset?: number, retainedBackend?: Backend, limit = options.limit,
    records?: readonly number[], indexOptions?: { buildIndex?: boolean; index?: unknown; streamsOnly?: boolean },
    window: BackendProtocol["fsdbAssertions"]["args"]["assertionWindow"] = assertionWindow,
    input = filename,
    transactionOverride?: BackendProtocol["fsdbTransactions"]["args"]["transactionQuery"],
  ) => {
    operation.throwIfAborted();
    const backend = retainedBackend ?? createBackend(input);
    const dispose = () => backend.dispose();
    operation.addEventListener("abort", dispose, { once: true });
    try {
      return await backend.request(method, {
        path: input,
        limit: Number.isFinite(limit) ? limit : undefined,
        ...(offset !== undefined && { offset }),
        ...(retainedBackend && { keepAssertionCursor: true }),
        ...(records !== undefined && { assertionRecords: records }),
        ...(method === "fsdbAssertions" && assertionQuery && { assertionQuery }),
        ...(method === "fsdbAssertions" && window && { assertionWindow: window }),
        ...(method === "fsdbAssertions" && assertionSegments && { assertionSegments }),
        ...(method === "fsdbTransactions" &&
          (transactionOverride || transactionQuery || indexOptions) && {
            transactionQuery: transactionOverride ?? (indexOptions?.streamsOnly ? { streamsOnly: true } : {
              ...transactionQuery,
              ...indexOptions,
              ...(options.scale && {
                scaleFs: String(femtosecondsPerTick(options.scale)),
              }),
            }),
          }),
      });
    } finally {
      operation.removeEventListener("abort", dispose);
      if (!retainedBackend) dispose();
    }
  };
  let transactionSegments: TransactionSegment[] | undefined;
  let transactionSource: string | undefined;
  const readTransactions = async () => {
    let input = (transactionQuery?.streamsOnly || options.independentTransactions) && recording?.segments.length === 1
      ? recording.segments[0] : filename;
    if (recording && recording.segments.length > 1) {
      // NPI can repeat one member's transactions and omit another's under the virtual handle.
      const sources: TransactionSegment[] = [];
      let empty: BackendProtocol["fsdbTransactions"]["result"] | undefined;
      for (const [index, segment] of recording.segments.entries()) {
        const catalog = await query("fsdbTransactions", undefined, undefined, 1, undefined,
          { streamsOnly: true }, undefined, segment);
        if (catalog.unreadable || catalog.truncated)
          throw Error("Could not verify the transaction stream catalogue in " + segment);
        if (!catalog.streams?.length) {
          if (!empty || catalog.finalized === false) empty = catalog;
          continue;
        }
        sources.push({ index: index + 1, path: segment, catalog });
      }
      if (!sources.length) {
        if (transactionQuery?.stream) throw Error("FSDB transaction stream not found: " + transactionQuery.stream);
        return empty!;
      }
      if (sources.length > 1) {
        transactionSegments = sources;
        return readSegmentedTransactions(sources, {
          ...transactionQuery,
          ...(options.scale && { scaleFs: String(femtosecondsPerTick(options.scale)) }),
        }, options.limit, (path, localQuery, limit) =>
          query("fsdbTransactions", undefined, undefined, limit, undefined, undefined, undefined, path, localQuery));
      }
      input = sources[0].path;
    }
    if (recording?.segmented) transactionSource = recording.segments.length === 1 ? recording.segments[0] : input;
    const read = (indexOptions?: { buildIndex: boolean; index?: unknown }) =>
      query("fsdbTransactions", undefined, undefined, options.limit, undefined, indexOptions, undefined, input);
    if (transactionQuery?.start === undefined || transactionQuery.end === undefined || transactionQuery.streamsOnly ||
        identity === undefined)
      return read();
    const key = JSON.stringify(["fsdb-transaction-index-v3", filename, input, transactionQuery.stream ?? null, identity]);
    const index = await readReplayCache(key, "transaction");
    let result: Awaited<ReturnType<typeof read>>;
    try {
      result = await read({ buildIndex: true, index });
    } catch (error) {
      if (index === undefined || operation.aborted) throw error;
      result = await read({ buildIndex: true });
    }
    if (identity !== (await inspectFsdbRecording(filename))?.identity) {
      if (result.indexUsed) return read();
    } else if (result.index) {
      await writeReplayCache(key, result.index, "transaction");
    }
    return result;
  };
  let unaligned = 0;
  let unknown = 0;
  const scaleFor = (scale: string) =>
    femtosecondsPerTick(scale.replace(/^(\d+)\s*([mupnf])$/, "$1$2s"));
  const requestedScale = options.scale ? femtosecondsPerTick(options.scale) : undefined;
  const timing = (sourceStart: string, sourceEnd: string | undefined, sourceScale: bigint) => {
    const targetScale = requestedScale ?? sourceScale;
    const start = BigInt(sourceStart) * sourceScale;
    const end =
      sourceEnd !== undefined ? BigInt(sourceEnd) * sourceScale : undefined;
    const aligned =
      start % targetScale === 0n &&
      (end === undefined || end % targetScale === 0n);
    if (!aligned) unaligned++;
    return {
      tick: aligned ? String(start / targetScale) : undefined,
      endTick:
        aligned && end !== undefined ? String(end / targetScale) : undefined,
      nativeTime: {
        start: sourceStart,
        end: sourceEnd,
        scaleFs: String(sourceScale),
      },
    };
  };
  const outcomes = new Map<string, VerificationEvent["result"]>([
    ["success", "pass"],
    ["nonvacuous-success", "pass"],
    ["match", "pass"],
    ["failure", "fail"],
    ["vacuous-success", "vacuous"],
    ["disabled", "disabled"],
    ["accepted", "accepted"],
    ["incomplete", "incomplete"],
    ["no-match", "no-match"],
  ]);
  const readAssertions = async () => {
    if (assertionSegments && recording!.modes.length > 1)
      throw Error("Independent assertion reads require one merge mode across multi-member manifests.");
    const input = assertionSegments?.paths[0] ?? filename;
    const selected = options.assertionRecord;
    const paged = (options.failuresOnly || selected !== undefined || assertionRecords !== undefined) &&
      !assertionQuery && !assertionWindow;
    operation.throwIfAborted();
    let backend: Backend | undefined;
    try {
      const offset = selected === undefined ? undefined : selected - 1;
      const single = offset === undefined ? undefined :
        await query("fsdbAssertions", offset, undefined, 1, undefined, undefined, undefined, input);
      const requestedPage = assertionRecords === undefined ? undefined :
        await query("fsdbAssertions", undefined, undefined, assertionRecords.length, assertionRecords, undefined, undefined, input);
      const returned = requestedPage?.recordNumbers;
      if (returned && (returned.length !== requestedPage.attempts.length ||
          returned.some((record, index) => record !== assertionRecords?.[index])))
        throw Error("The FSDB reader returned unexpected assertion record numbers.");
      const direct = returned ? requestedPage : (single && single.recordOffset === offset ? single : undefined);
      backend = paged && !direct ? createBackend(input) : undefined;
      const readWindow = (window: BackendProtocol["fsdbAssertions"]["args"]["assertionWindow"]) =>
        query("fsdbAssertions", undefined, undefined, options.limit, undefined, undefined, window, input);
      const windowRead = assertionWindow && await readAssertionWindow(
        createBackend, filename, identity, assertionWindow, options.limit, scaleFor, operation, readWindow,
        options.independentAssertions,
      );
      let page = direct ?? windowRead?.page ??
        await query("fsdbAssertions", undefined, backend, undefined, undefined, undefined, undefined, input);
      const scale = page.scale;
      const sourceScale = scaleFor(scale);
      const first = assertionWindow?.firstStartFs === undefined ? undefined : BigInt(assertionWindow.firstStartFs);
      const lastStart = assertionWindow?.lastStartFs === undefined ? undefined : BigInt(assertionWindow.lastStartFs);
      const events: VerificationEvent[] = [];
      let record = direct?.recordOffset ?? 0;
      const selectedRecords = assertionRecords && new Set(assertionRecords);
      const last = assertionRecords?.at(-1) ?? selected;
      let finalized = true;
      let unreadable = 0;
      for (;;) {
        const records = page.windowApplied ? page.recordNumbers : returned;
        if (page.windowApplied && (!records || records.length !== page.attempts.length ||
            records.some((value, index) => !Number.isSafeInteger(value) || value < 1 || (index > 0 && records[index - 1] >= value))))
          throw Error("The FSDB reader returned invalid assertion window record numbers.");
        finalized &&= page.finalized;
        unreadable = Math.max(unreadable, page.unreadable);
        for (const [index, attempt] of page.attempts.entries()) {
          record = records?.[index] ?? record + 1;
          if (selected !== undefined && record !== selected) continue;
          if (selectedRecords && !selectedRecords.has(record)) continue;
          if (assertionWindow) {
            const start = BigInt(attempt.start) * sourceScale;
            if ((assertionWindow.paths?.length && !assertionWindow.paths.includes(attempt.path)) ||
                (first !== undefined && start < first) || (lastStart !== undefined && start > lastStart)) {
              if (page.windowApplied) throw Error("The FSDB reader returned an assertion outside the requested window.");
              continue;
            }
          }
          const result = outcomes.get(attempt.status);
          if (!result) unknown++;
          const time = timing(attempt.start, attempt.end, sourceScale);
          if (options.failuresOnly && result !== "fail") continue;
          const event: VerificationEvent = {
            kind: "assertion",
            path: attempt.path,
            attempt: "fsdb:" + record,
            ...time,
            result: result ?? "unknown",
            record,
            nativeStatus: attempt.status,
          };
          if (options.visitFailure) {
            const visited = options.visitFailure(event);
            if (visited) await visited;
          } else events.push(event);
        }
        if (direct || !paged || page.nextOffset == null || (last !== undefined && record >= last)) break;
        const offset = page.nextOffset;
        if (!page.truncated || offset !== record)
          throw Error("Invalid FSDB assertion page boundary.");
        page = await query("fsdbAssertions", offset, page.cursorRetained ? backend : undefined,
          undefined, undefined, undefined, undefined, input);
        if (page.scale !== scale || !page.attempts.length)
          throw Error("The FSDB assertion pages describe different recordings.");
      }
      if (paged && (direct || record !== page.attempts.length)) {
        if (identity !== (await inspectFsdbRecording(filename))?.identity)
          throw Error("The FSDB changed while reading its assertion pages.");
      }
      const { truncated, queryApplied, windowApplied, visited } = page;
      return { events, scale, truncated, queryApplied, windowApplied, visited, finalized, unreadable,
        indexUsed: windowRead?.indexUsed, sparseIndexUsed: page.assertionSparseIndexUsed, ranges: page.assertionRanges };
    } finally {
      backend?.dispose();
    }
  };
  const [assertions, transactions] = await Promise.all([
    !transactionQuery && (!options.kind || options.kind === "assertion")
      ? readAssertions()
      : undefined,
    !assertionQuery && !assertionWindow && (!options.kind || options.kind === "transaction")
      ? readTransactions()
      : undefined,
  ]);
  let recordingRange: { startFs: string; endFs: string } | undefined;
  let transactionRanges: NonNullable<typeof recordingRange>[] | undefined;
  if (!assertions?.ranges &&
      (options.captureFsdbRange === true || (recording?.segmented && options.captureFsdbRange === "segmented"))) {
    const readRange = async (path: string) => {
      operation.throwIfAborted();
      const backend = createBackend(path);
      const dispose = () => backend.dispose();
      operation.addEventListener("abort", dispose, { once: true });
      try {
        const metadata = await backend.request("open", { path });
        const tickFs = scaleFor(metadata.scale);
        return { startFs: String(BigInt(metadata.start) * tickFs), endFs: String(BigInt(metadata.end) * tickFs) };
      } finally {
        operation.removeEventListener("abort", dispose);
        dispose();
      }
    };
    if (transactionSegments) {
      transactionRanges = [];
      for (const segment of transactionSegments) transactionRanges.push(await readRange(segment.path));
    } else {
      recordingRange = await readRange(filename);
    }
  }
  operation.throwIfAborted();
  if ((recording?.segmented || options.recordingIdentity !== undefined) &&
      identity !== (await inspectFsdbRecording(filename))?.identity)
    throw Error("The virtual FSDB changed while reading verification records.");
  if (transactionQuery?.id !== undefined &&
      (transactions?.transactions.length !== 1 ||
        transactions.transactions[0]?.id !== transactionQuery.id))
    throw Error("The FSDB reader did not return the requested transaction ID.");
  const sourceScale = scaleFor(assertions?.scale ?? transactions?.scale ?? options.scale ?? "1fs");
  const transactionScale = transactions ? scaleFor(transactions.scale) : sourceScale;
  const events = assertions?.events ?? [];
  for (const { start, end, ...entry } of transactions?.transactions ?? []) {
    const uvmHistory = uvmHistoryStream(entry.stream);
    const attributes = Object.fromEntries(
      entry.attributes.flatMap<[string, string | number | boolean]>(
        ({ name, format, value }) => {
          if (format === "unavailable") return [];
          if (format === "tag") return [[name, true]];
          // Keep vectors lossless. Convert exact integral values only for decoder field mapping.
          const numeric =
            format === "binary" && /^[01]+$/.test(value)
              ? BigInt("0b" + value)
              : format === "integer" && /^-?\d+$/.test(value)
                ? BigInt(value)
                : undefined;
          return [
            [
              name,
              numeric !== undefined && Number.isSafeInteger(Number(numeric))
                ? Number(numeric)
                : value,
            ],
          ];
        },
      ),
    );
    const uvmSequence = recordedUvmSequence(entry.stream, attributes);
    const uvmFactory = uvmHistory?.kind === "factory" ? recordedUvmFactory(entry.label, attributes) : undefined;
    events.push({
      kind: "transaction",
      path: entry.stream,
      message: entry.label,
      attributes,
      ...timing(start, end ?? undefined, transactionScale),
      nativeTransaction: entry,
      ...(uvmHistory && { uvmHistory }),
      ...(uvmSequence && { uvmSequence }),
      ...(uvmFactory && { uvmFactory }),
      record: events.length + 1,
    });
  }
  // Window pages use native stream order so record numbers stay stable.
  if (transactionQuery?.offset === undefined) events.sort((left, right) => {
    const a = BigInt(left.nativeTime!.end ?? left.nativeTime!.start),
      b = BigInt(right.nativeTime!.end ?? right.nativeTime!.start);
    return a < b ? -1 : a > b ? 1 : left.record - right.record;
  });
  const limit = options.limit ?? 10000;
  const truncated = Boolean(
    assertions?.truncated || transactions?.truncated || events.length > limit,
  );
  const unreadable =
    (assertions?.unreadable ?? 0) + (transactions?.unreadable ?? 0);
  const finalized =
    assertions?.finalized !== false && transactions?.finalized !== false;
  events.length = Math.min(events.length, limit);
  const ids = new Set(
    events.flatMap((event) =>
      event.nativeTransaction ? [event.nativeTransaction.id] : [],
    ),
  );
  const requestedIds = transactionQuery?.ids;
  const idBatchApplied = transactions?.idBatchApplied === true;
  if (requestedIds && idBatchApplied) {
    const requested = new Set(requestedIds);
    if (ids.size !== events.length || [...ids].some(id => !requested.has(id)))
      throw Error("The FSDB reader returned unexpected transaction IDs.");
  }
  const missingTransactionIds = idBatchApplied ? requestedIds?.filter(id => !ids.has(id)) : undefined;
  const relations = (transactions?.relations ?? []).filter(
    ({ master, slave }) => ids.has(master) || ids.has(slave),
  );
  const missingEndpoints = relations.filter(
    ({ master, slave }) => !ids.has(master) || !ids.has(slave),
  ).length;
  return {
    filename,
    events,
    truncated,
    invalid: unreadable,
    issues: [],
    relations,
    ...(requestedIds && { idBatchApplied, missingTransactionIds }),
    ...(transactionSource && { transactionSource }),
    transactionStreams: transactions?.streams ?? [],
    ...(transactions?.relationNames && { transactionRelationNames: transactions.relationNames }),
    ...(transactions?.overview && { transactionOverview: transactions.overview }),
    ...(transactions?.overview && { transactionOverviewSemantics: transactions.overviewSemantics ?? "transaction-start" as const }),
    ...(typeof transactions?.offset === "number" && { transactionOffset: transactions.offset }),
    ...(transactions?.orderKeys && { transactionOrderKeys: transactions.orderKeys }),
    coverage: {
      format: "fsdb",
      finalized,
      unaligned,
      unknown,
      missingEndpoints,
      ...(recording?.segmented && { recordingIdentity: identity }),
      ...(recordingRange && { recordingRange }),
      ...(assertions?.ranges && { assertionRanges: assertions.ranges }),
      ...(transactionRanges && { transactionRanges }),
      ...(transactions && { visitedTransactions: transactions.visited }),
      ...(transactions?.transactionDetailsComplete === false && { transactionDetailsComplete: false }),
      ...(transactions?.indexUsed && { transactionIndexUsed: true }),
      ...(assertions?.queryApplied && { assertionQuery, visitedAssertions: assertions.visited }),
      ...(assertions?.windowApplied && { assertionWindow, visitedAssertions: assertions.visited }),
      ...(assertions?.indexUsed && { assertionIndexUsed: true }),
      ...(assertions?.sparseIndexUsed && { assertionSparseIndexUsed: true }),
      scaleFs: String(sourceScale),
      complete:
        finalized &&
        !truncated &&
        !unreadable &&
        !unaligned &&
        !unknown &&
        !missingEndpoints &&
        transactions?.transactionDetailsComplete !== false &&
        (!requestedIds || (idBatchApplied && !missingTransactionIds?.length)),
    },
  };
}

export function verificationEventsTool(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend?: VerificationBackend,
  independentBackend?: VerificationBackend,
) {
  const { stream, start, end, streamsOnly, transactionId, transactionIds, overviewBins, overviewMode } = args;
  const filename = resolve(workspace, String(args.path));
  const independent = args.backend === "independent";
  const kind = (args.kind ?? (args.assertionRecord !== undefined ? "assertion" :
    independent ? "transaction" : undefined)) as VerificationEvent["kind"] | undefined;
  if (independent) {
    if (!isFsdb(filename) || (kind !== "transaction" && kind !== "assertion"))
      throw Error("Select FSDB assertions or transactions for the independent verification backend.");
    backend = independentBackend;
  }
  const transactionQuery =
    transactionId !== undefined ||
    transactionIds !== undefined ||
    stream !== undefined ||
    start !== undefined ||
    end !== undefined ||
    overviewBins !== undefined ||
    overviewMode !== undefined ||
    streamsOnly === true
      ? {
          id: transactionId as string | undefined,
          ids: transactionIds as string[] | undefined,
          stream: stream as string | undefined,
          start: start as string | undefined,
          end: end as string | undefined,
          streamsOnly: streamsOnly === true,
          overviewBins: overviewBins as number | undefined,
          overviewMode: overviewMode as "transaction-start" | "interval-occupancy" | undefined,
        }
      : undefined;
  return readVerificationEvents(
    filename,
    {
      scale: args.scale as string | undefined,
      limit: args.limit as number | undefined,
      kind,
      assertionRecord: args.assertionRecord as number | undefined,
      recordingIdentity: args.recordingIdentity as string | undefined,
      backend,
      independentTransactions: independent && kind === "transaction",
      independentAssertions: independent && kind === "assertion",
      transactionQuery,
    },
    operation,
  );
}

export function linkVerificationTransactions(
  events: readonly VerificationEvent[],
  transactions: readonly DecoderTransaction[],
  fields: Record<string, string>,
  latitude: bigint,
  operation: AbortSignal,
) {
  const bindings = Object.entries(fields);
  if (
    !bindings.length ||
    bindings.length > 16 ||
    bindings.some(
      ([attribute, field]) => !attribute || typeof field !== "string" || !field,
    )
  )
    throw Error("Map 1–16 verification attributes to transaction fields.");
  if (latitude < 0n)
    throw Error("Event correlation tolerance must be nonnegative.");
  const key = (values: unknown[]) =>
    values.every((value) =>
      ["string", "number", "boolean"].includes(typeof value),
    )
      ? JSON.stringify(values)
      : undefined;
  const byIdentity = new Map<string, number[]>();
  for (const [index, transaction] of transactions.entries()) {
    const identity = key(
      bindings.map(([, field]) => {
        if (field === "$kind") return transaction.kind;
        if (field === "$start") return transaction.start;
        if (field === "$accept")
          return transaction.points?.find(point =>
            point.channel === "A" && point.label === "UL A · " + transaction.label)?.tick;
        if (transaction.fields && Object.hasOwn(transaction.fields, field))
          return transaction.fields[field];
      }),
    );
    if (identity === undefined) continue;
    const matches = byIdentity.get(identity) ?? [];
    matches.push(index);
    byIdentity.set(identity, matches);
  }
  const linked = [];
  for (const event of events) {
    operation.throwIfAborted();
    if (event.kind !== "uvm" && event.kind !== "transaction") continue;
    if (
      event.nativeTransaction &&
      event.nativeTransaction.category !== "transaction"
    )
      continue;
    const identity = key(
      bindings.map(([name]) => {
        if (name === "$label") return event.nativeTransaction?.label;
        if (name === "$start") return event.tick;
        if (event.attributes && Object.hasOwn(event.attributes, name))
          return event.attributes[name];
      }),
    );
    if (identity === undefined || event.tick === undefined) {
      linked.push({
        record: event.record,
        status: !event.tick ? "untimed" : "missingIdentity",
        candidates: [],
      });
      continue;
    }
    const from = BigInt(event.tick) - latitude;
    const to = BigInt(event.endTick ?? event.tick) + latitude;
    const candidates = (byIdentity.get(identity) ?? []).filter(
      (index) =>
        BigInt(transactions[index].start) <= to &&
        BigInt(transactions[index].end) > from,
    );
    linked.push({
      record: event.record,
      status:
        candidates.length === 1
          ? "linked"
          : candidates.length > 1
            ? "ambiguous"
            : "noMatchingTransaction",
      candidates,
    });
  }
  return linked;
}

export type TransactionVerification = Awaited<
  ReturnType<typeof readVerificationEvents>
> & {
  links: ReturnType<typeof linkVerificationTransactions>;
  complete: boolean;
};

export async function decoderVerificationResult(
  result: DecodeResult,
  workspace: string,
  scale: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend?: VerificationBackend,
): Promise<DecodeResult & { verification?: TransactionVerification }> {
  if (
    args.verificationPath === undefined &&
    args.verificationFields === undefined &&
    args.verificationToleranceTicks === undefined
  )
    return result;
  if (
    typeof args.verificationPath !== "string" ||
    !args.verificationPath ||
    !args.verificationFields ||
    typeof args.verificationFields !== "object" ||
    Array.isArray(args.verificationFields)
  )
    throw Error("Supply both verificationPath and verificationFields.");
  const tolerance = args.verificationToleranceTicks ?? "0";
  if (typeof tolerance !== "string" || !/^\d{1,20}$/.test(tolerance))
    throw Error(
      "Use a nonnegative decimal correlation tolerance in waveform ticks.",
    );
  const verification = await readVerificationEvents(
    resolve(workspace, args.verificationPath),
    {
      scale,
      backend,
      ...(isFsdb(args.verificationPath) && {
        kind: "transaction" as const,
      }),
    },
    operation,
  );
  const links = linkVerificationTransactions(
    verification.events,
    result.transactions,
    args.verificationFields as Record<string, string>,
    BigInt(tolerance),
    operation,
  );
  return {
    ...result,
    verification: {
      ...verification,
      links,
      complete:
        !result.truncated &&
        !verification.truncated &&
        !verification.invalid &&
        verification.coverage?.complete !== false,
    },
  };
}
