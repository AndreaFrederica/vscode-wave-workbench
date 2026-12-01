// SPDX-License-Identifier: MPL-2.0

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { link, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import {
  hasWriteEventCoverage,
  isExecutionEvent,
  isLocalOperandShapes,
  isStatementScopes,
  matchesNativeStatementSite,
  waveformHash,
  type ExecutionEvent,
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
import { normalizeBits } from "./rtl-trace-values";
import type { TraceRuntimeInputs } from "./rtl-build-verification";
import type { LiveWaveUpdate } from "./shared/live-wave";
import { scaleSeconds } from "./shared/time";
import { LiveWaveHistory } from "./live-wave-history";
import { openLiveCheckpoint, saveLiveCheckpoint } from "./live-checkpoint";
import { LiveExchanges, readExchange } from "./live-exchanges";
import { LiveExchangeJournal } from "./live-exchange-journal";
import { breakpointEdgeMatches } from "./shared/simulation-breakpoints";

export interface LiveSnapshot {
  schemaVersion?: 1;
  tick: string;
  scale: string;
  values: Record<string, string>;
  done: boolean;
  executionEvents?: boolean;
  valueChangeEvents?: boolean;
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
  depositSignals?: string[];
  timeBreakpoints?: boolean;
  timeSlotEntryBreakpoints?: boolean;
  persistentCheckpoints?: boolean;
  bufferedOutput?: boolean;
  chunkedOutput?: boolean;
  restoredCheckpoint?: boolean;
  nextEventOrdinal?: number;
  nextExternalOrdinal?: number;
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
  values: Record<string, string>;
}

function parseFrameLocals(raw: unknown): LiveFrameLocals | undefined {
  if (raw === undefined) return;
  if (!raw || typeof raw !== "object")
    throw Error("Invalid Verilator local variable sample.");
  const { routine, values } = raw as Record<string, unknown>;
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
  return { routine, values: locals };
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
  const { workingDirectory, plusargs, stimulusFiles, checkpointPath, externalServiceSocket, externalExchangeJournal,
    externalExchangeLookup, externalPushResume } =
    value as LiveLaunchOptions;
  const validPaths = (entry: unknown) =>
    typeof entry === "string" &&
    entry.trim().length > 0 &&
    !entry.includes("\0");
  if (
    Object.keys(value).some(
      (key) => !["workingDirectory", "plusargs", "stimulusFiles", "checkpointPath", "externalServiceSocket",
        "externalExchangeJournal", "externalExchangeLookup", "externalPushResume"].includes(key),
    ) ||
    (workingDirectory !== undefined && !validPaths(workingDirectory)) ||
    (checkpointPath !== undefined && !validPaths(checkpointPath)) ||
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
    ...(externalServiceSocket === undefined ? {} : { externalServiceSocket }),
    ...(externalExchangeJournal === undefined ? {} : { externalExchangeJournal }),
    ...(externalExchangeLookup === undefined ? {} : { externalExchangeLookup }),
    ...(externalPushResume === undefined ? {} : { externalPushResume }) };
}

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
    fileReply?: { tick: string; operation: "checkpoint" | "output" };
    reject: (error: Error) => void;
  };
  private events: ExecutionEvent[] = [];
  private discardedEvents = 0;
  private discardedThrough?: string;
  private missingOrdinals = 0;
  private nextEventOrdinal = 0;
  private snapshot?: LiveSnapshot;
  private statementSnapshot?: LiveSnapshot;
  private timeEntrySnapshot?: LiveSnapshot;
  private signalChangePause?: { snapshot: LiveSnapshot; event: ExecutionEvent };
  private readonly conditionSampleSignals = new Set<string>();
  private readonly signalChangeStopSignals: Set<string>;
  private get pausedSnapshot() {
    return this.statementSnapshot ?? this.signalChangePause?.snapshot ?? this.timeEntrySnapshot ?? this.snapshot;
  }
  private readonly statementSamples = new Map<number, {
    values: LiveSnapshot["values"];
    callStack?: LiveCallFrame[];
    frameLocals?: LiveFrameLocals;
  }>();
  private replayStatement?: number;
  private stepAtStatement = false;
  private lastStatementPause?: number;
  private snapshots: LiveSnapshot[] = [];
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
    ): ((snapshot: LiveSnapshot, locals?: Record<string, string>) => number | undefined) | undefined;
    sample(snapshot: LiveSnapshot, previous?: LiveSnapshot): number | undefined;
    timeSlotEntry?(snapshot: LiveSnapshot): number | undefined;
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
  private readonly waveListeners = new Set<() => void>();
  private state: "paused" | "running" | "stepping" | "exited" | "error" =
    "paused";
  private failure?: string;
  private harnessSha256?: string;
  private runInputs: TraceRuntimeInputs;
  private run?: Promise<void>;
  private replaying = false;
  private repeatedTick = false;
  private depositBase = 0;
  private deposits: { tick: string; signal: string; value: string }[] = [];
  private nextExternalOrdinal = 0;
  private exchanging = false;
  private replayExternal: boolean;
  private readonly restoringCheckpoint: boolean;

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
        if (!vcs && this.waiting?.command.startsWith("deposit ") && typeof frame.depositError === "string") {
          this.waiting.reject(Error(frame.depositError));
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
          this.events.push(event);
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
            const evaluate = this.debugBreakpoints.statement(event);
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
          if (this.events.length > LIVE_EXECUTION_BUFFER_LIMIT) {
            const discarded = this.events.shift()!;
            this.discardedThrough = discarded.tick;
            this.statementSamples.delete(discarded.ordinal);
            this.discardedEvents++;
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
          (snapshot.timeBreakpoints !== undefined &&
            typeof snapshot.timeBreakpoints !== "boolean") ||
          (snapshot.timeSlotEntryBreakpoints !== undefined &&
            (typeof snapshot.timeSlotEntryBreakpoints !== "boolean" ||
              (snapshot.timeSlotEntryBreakpoints && (!vcs || !snapshot.timeBreakpoints)))) ||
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
        if (snapshot.nextEventOrdinal !== undefined &&
            (!Number.isSafeInteger(snapshot.nextEventOrdinal) || snapshot.nextEventOrdinal !== this.nextEventOrdinal))
          throw Error("The next execution event ordinal does not match the live stream.");
        if (this.exchanging || snapshot.nextExternalOrdinal !== (exchanges ? this.nextExternalOrdinal : undefined))
          throw Error("The next external exchange ordinal does not match the live stream.");
        if (frame.statementPause !== undefined) {
          this.handleStatementPause(frame.statementPause, snapshot, frame.callStack, frame.frameLocals);
          return;
        }
        exchanges?.checkCursor(snapshot.tick, this.nextExternalOrdinal);
        scaleSeconds(snapshot.scale);
        const observed = this.pausedSnapshot;
        const deposits = snapshot.depositSignals;
        if (deposits !== undefined && (vcs || !Array.isArray(deposits) ||
            new Set(deposits).size !== deposits.length || deposits.some(name => typeof name !== "string" ||
              !isVcsLiveSignal(name) || !Object.hasOwn(snapshot.values, name))))
          throw Error("Invalid live deposit signal catalogue.");
        if (observed && !isDeepStrictEqual(deposits, observed.depositSignals))
          throw Error("Live deposit signal catalogue changed during the session.");
        if (this.waiting?.command.startsWith("deposit ")) {
          const [, signal, value] = this.waiting.command.split(" ");
          if (!observed || snapshot.tick !== observed.tick || snapshot.done || snapshot.values[signal] !== value ||
              frame.statementPause !== undefined || frame.timeSlotEntry !== undefined || frame.signalChangePause !== undefined)
            throw Error("The live deposit did not return the requested value at the paused tick.");
        }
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
        const shapes: unknown = frame.snapshot.sampleShapes;
        if (shapes !== undefined) {
          const widths = Object.fromEntries(Object.entries(values).map(([name, bits]) => [name, bits.length]));
          if (!this.vcs || !isLocalOperandShapes(shapes, widths) ||
              Object.keys(shapes).some(name => this.sampleStarts.has(name)))
            throw Error("Invalid VCS sample declaration metadata.");
          for (const [name, shape] of Object.entries(shapes)) this.sampleShapes.set(name, shape);
        }
        if (frame.timeSlotEntry !== undefined) {
          const startup = !observed && vcs?.signalChangeBreakpoints?.length &&
            tick === "0" && this.waiting?.command === "current";
          if (frame.timeSlotEntry !== true || !vcs || !snapshot.timeSlotEntryBreakpoints ||
              (!startup && (this.snapshot ? BigInt(tick) <= BigInt(this.snapshot.tick)
                : this.timeEntrySnapshot?.tick !== tick)) || snapshot.done ||
              !this.waiting || (this.timeEntrySnapshot
                ? this.timeEntrySnapshot.tick !== tick
                : !startup && this.waiting.command !== "advance"))
            throw Error("Invalid live time-slot entry.");
          this.timeEntrySnapshot = snapshot;
          this.signalChangePause = undefined;
          for (const name of Object.keys(values))
            if (!this.sampleStarts.has(name)) this.sampleStarts.set(name, tick);
          this.waiting.resolve(snapshot);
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
        this.timeEntrySnapshot = undefined;
        this.signalChangePause = undefined;
        this.statementSnapshot = undefined;
        this.snapshot = snapshot;
        for (const name of Object.keys(values))
          if (!this.sampleStarts.has(name)) this.sampleStarts.set(name, tick);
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
    });
    const hit = this.debugBreakpoints?.statement(event)?.(snapshot, frameLocals?.values);
    const pauseRequested = this.run && this.state === "paused";
    if (hit === undefined && this.replayStatement !== event.ordinal &&
        !this.stepAtStatement && this.matchingEvent !== event && !pauseRequested) {
      request.refreshTimeout();
      this.child.stdin.write("resume-statement\n");
      return;
    }
    this.statementSnapshot = snapshot;
    this.breakEvent = event;
    this.debugHit = hit;
    if (this.matchingEvent === event) this.breakHit = this.breakpoint;
    this.state = "paused";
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
  ) {
    if (
      vcs &&
      (!vcs.signals.length ||
        vcs.signals.length > 64 ||
        !vcs.signals.every(isVcsLiveSignal))
    )
      throw Error("Choose 1–64 fully qualified VCS signal paths.");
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
    try {
      const initial = await session.request("current");
      session.depositBase = (checkpoint && checkpoint.depositCount) || 0;
      if (vcs?.signalChangeBreakpoints?.length && !initial.signalChangeBreakpoints)
        throw Error("Rebuild simv with the current Wave Workbench VPI probe for signal-change pauses.");
      if (checkpoint && (!initial.persistentCheckpoints || !initial.restoredCheckpoint ||
          initial.tick !== checkpoint.tick || initial.scale !== checkpoint.scale ||
          Boolean(initial.chunkedOutput) !== checkpoint.chunkedOutput ||
          (checkpoint.nextEventOrdinal !== undefined &&
            (initial.nextEventOrdinal !== checkpoint.nextEventOrdinal || session.events.length > 0))))
        throw Error("The harness did not restore the requested live checkpoint.");
      if (checkpoint && checkpoint.nextEventOrdinal)
        session.discardedThrough = initial.tick;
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
      return session;
    } catch (error) {
      session.dispose();
      throw error;
    }
  }

  runtimeInputs(): TraceRuntimeInputs {
    return this.runInputs;
  }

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
        nbaCommitEvents:
          snapshot?.nbaCommitEvents === true ||
          (!this.vcs && this.supportsExecutionEvents()),
        modportCommitEvents: snapshot?.modportCommitEvents === true,
        blockingCommitEvents: snapshot?.blockingCommitEvents === true,
        dynamicSampling: Boolean(this.vcs && snapshot?.dynamicSampling),
        sampleCatalogue: Boolean(this.vcs && snapshot?.sampleCatalogue),
        depositSignals: snapshot?.depositSignals ?? [],
        persistentCheckpoints: this.supportsPersistentCheckpoints(),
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

  sampledDeclarationShapes(): ReadonlyMap<string, LocalOperandShape> {
    return this.sampleShapes;
  }

  get backend() {
    return this.vcs ? "vcs" : "harness";
  }

  async saveCheckpoint(directory: string, shareOutput = false) {
    this.requirePaused();
    if (this.statementSnapshot) throw Error("Finish the current simulation slot before saving a checkpoint.");
    if (this.exchanges && !this.exchanges.journal && !shareOutput)
      throw Error("External service history is available within the current reverse debug session. Configure externalExchangeJournal to save it.");
    return this.writeCheckpoint(directory, this.snapshot, shareOutput, () => this.requirePaused());
  }

  enableNewExchanges() {
    this.replayExternal = false;
  }

  private async externalExchange(value: unknown) {
    const request = this.waiting;
    if (!this.exchanges || !request || this.exchanging ||
        (request.command !== "advance" && request.command !== "resume-statement" &&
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

  private async writeCheckpoint(directory: string, snapshot?: LiveSnapshot, shareOutput = false, checkPaused?: () => void) {
    if (!snapshot || !this.supportsPersistentCheckpoints() || !this.harnessSha256)
      throw Error("The live harness does not provide verified persistent checkpoints.");
    const absolute = path.resolve(this.runInputs.workingDirectory, directory);
    if (/[\r\n\0]/.test(absolute)) throw Error("Invalid checkpoint path.");
    return saveLiveCheckpoint(absolute, {
      executableSha256: this.harnessSha256,
      tick: snapshot.tick,
      scale: snapshot.scale,
      depositCount: this.depositBase + this.deposits.length || undefined,
      nextEventOrdinal: snapshot.nextEventOrdinal,
      nextExternalOrdinal: snapshot.nextExternalOrdinal,
      externalJournal: snapshot.nextExternalOrdinal === undefined
        ? undefined : this.exchanges?.journal?.reference(snapshot.nextExternalOrdinal),
      runtime: this.runInputs,
    }, async statePath => {
      if ((await this.runtimeDifferences(this.runInputs)).length)
        throw Error("Declared simulation stimulus changed during the live session.");
      checkPaused?.();
      if (["exited", "error"].includes(this.state)) throw Error("The simulation stopped before saving the checkpoint.");
      if (snapshot !== this.snapshot) throw Error("The live simulation moved before saving the checkpoint.");
      await this.request(`checkpoint ${statePath}`, { tick: snapshot.tick, operation: "checkpoint" });
    }, snapshot.chunkedOutput ? { share: shareOutput } : undefined);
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
    const tick = BigInt((event ? snapshot : this.statementSnapshot ?? snapshot).tick);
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
      event.kind === "assignment-entered" && this.statementSamples.has(event.ordinal));
  }

  private findPreviousSourceEvent(matches: (event: ExecutionEvent) => boolean) {
    this.requirePaused();
    const tick = BigInt((this.statementSnapshot ?? this.snapshot)!.tick);
    const cursor = this.statementSnapshot ? this.breakEvent : this.sourceReplayCursor;
    if (this.missingOrdinals || this.repeatedTick)
      throw Error("Source replay requires ordered execution events and distinct sampled slots.");
    const event = this.events.findLast(entry => (
      BigInt(entry.tick) < tick ||
        (entry.tick === cursor?.tick && entry.ordinal < cursor.ordinal) ||
        (!cursor && this.snapshot?.interactiveStatements && entry.kind === "assignment-entered" &&
          BigInt(entry.tick) === tick)
    ) && matches(entry));
    if (!event) {
      if (this.discardedEvents) throw Error("No matching source event in the retained execution history.");
      return undefined;
    }
    this.sourceSlot(event.tick);
    return event;
  }

  sourceSlot(tick: string) {
    if (this.missingOrdinals ||
        (this.discardedThrough !== undefined && BigInt(this.discardedThrough) >= BigInt(tick)))
      throw Error("The execution event sequence for this source slot is incomplete.");
    return this.events.filter(event => event.tick === tick);
  }

  selectSourceReplayEvent(event: ExecutionEvent) {
    this.requirePaused();
    if (this.snapshot?.tick !== event.tick || !this.events.includes(event))
      throw Error("The recorded source event is outside the current paused slot.");
    this.sourceReplayCursor = this.breakEvent = event;
  }

  async replayFrom(directory: string, target: bigint, operation: AbortSignal, statement?: ExecutionEvent) {
    this.requirePaused();
    const original = this.snapshot!;
    const originalPause = this.statementSnapshot;
    const originalTick = BigInt((originalPause ?? original).tick);
    if (this.repeatedTick)
      throw Error("Replay needs a distinct simulation tick for each observed time slot.");
    if (target > originalTick || (target === originalTick && !statement))
      throw Error("Choose a time earlier than the paused simulation.");
    if (statement && (!original.interactiveStatements || !this.statementSamples.has(statement.ordinal) ||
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
          checkpointPath: directory,
        }, true, this.exchanges);
      operation.throwIfAborted();
      const first = candidate.snapshot!;
      let depositIndex = candidate.depositBase - this.depositBase;
      if (depositIndex < 0 || depositIndex > this.deposits.length ||
          (this.deposits[depositIndex] && BigInt(this.deposits[depositIndex].tick) < BigInt(first.tick)))
        throw Error("The checkpoint does not match the live deposit history.");
      if (BigInt(first.tick) > target || (statement && BigInt(first.tick) === target))
        throw Error("The requested time is before the replay checkpoint.");
      let start: string | undefined = first.tick;
      let observed = first;
      let verifiedTick: bigint | undefined;
      const intermediate = first.tick !== this.waveUpdate().firstTick;
      const ordered = first.nextEventOrdinal !== undefined;
      if (intermediate && ordered !== (original.nextEventOrdinal !== undefined))
        throw Error("The checkpoint and original run differ in execution ordinal coverage.");
      const expectedByTick = new Map<string, ExecutionEvent[]>();
      if (ordered) {
        const boundary = this.events.find(entry => BigInt(entry.tick) > BigInt(first.tick));
        if (intermediate && first.nextEventOrdinal !== (boundary?.ordinal ?? this.nextEventOrdinal))
          throw Error("The checkpoint has a different execution event ordinal from the original run.");
        for (const event of this.events) {
          const atTick = expectedByTick.get(event.tick) ?? [];
          atTick.push(event);
          expectedByTick.set(event.tick, atTick);
        }
      }
      const committedLimit = statement ? target - 1n : target;
      while (start !== undefined) {
        const page = await this.readWavePage(BigInt(start), committedLimit, 128, operation);
        for (const expected of page.samples) {
          operation.throwIfAborted();
          const tick = BigInt(expected.tick);
          if (verifiedTick === undefined && expected.tick !== first.tick)
            throw Error("The original run has no matching checkpoint sample.");
          if (tick > BigInt(observed.tick)) {
            observed = await candidate.advance();
            if (ordered) {
              const retained = this.discardedThrough === undefined || tick > BigInt(this.discardedThrough);
              if (observed.nextEventOrdinal === undefined ||
                  (retained && !isDeepStrictEqual(expectedByTick.get(expected.tick) ?? [], candidate.sourceSlot(expected.tick))))
                throw Error("Source replay diverged from the recorded statement sequence at tick " + expected.tick + ".");
            }
          }
          while (this.deposits[depositIndex]?.tick === expected.tick) {
            const { signal, value } = this.deposits[depositIndex++];
            observed = await candidate.depositSignal(signal, value);
          }
          if (expected.tick !== observed.tick || original.scale !== observed.scale ||
              !isDeepStrictEqual(expected.values, observed.values) ||
              candidate.repeatedTick || candidate.state !== "paused")
            throw Error("Replay diverged at recorded tick " + expected.tick + ".");
          verifiedTick = tick;
        }
        start = page.nextStart;
      }
      if (verifiedTick === undefined || (!statement && verifiedTick !== target))
        throw Error("The requested time has no recorded end-of-slot sample.");
      if (statement) {
        operation.throwIfAborted();
        candidate.replayStatement = statement.ordinal;
        await candidate.advance();
        candidate.replayStatement = undefined;
        const expected = this.sourceSlot(statement.tick).filter(event => event.ordinal <= statement.ordinal);
        const actual = candidate.sourceSlot(statement.tick);
        if (!candidate.statementSnapshot || candidate.breakEvent?.ordinal !== statement.ordinal ||
            !isDeepStrictEqual(expected, actual) ||
            expected.some(event => !isDeepStrictEqual(
              this.statementSamples.get(event.ordinal), candidate.statementSamples.get(event.ordinal))))
          throw Error("Replay diverged before the recorded statement entry at tick " + statement.tick + ".");
      }
      operation.throwIfAborted();
      if (candidate.waveUpdate().historyFailure)
        throw Error("The replay could not retain its waveform history.");
      if (intermediate) {
        if (!this.supportsIntermediateReplayCheckpoints || !candidate.supportsIntermediateReplayCheckpoints)
          throw Error("Restoring this checkpoint requires a continuous execution event history.");
        if (ordered) {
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
      if (this.snapshot !== original || this.statementSnapshot !== originalPause)
        throw Error("The original simulation moved during replay.");
      candidate.breakpoint = this.breakpoint;
      candidate.checkpointWriter = this.checkpointWriter;
      candidate.depositBase = this.depositBase;
      candidate.deposits = this.deposits.slice(0, depositIndex);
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
  ) {
    const first = BigInt(start);
    const last = BigInt(end);
    const name = instance + "." + signal;
    const changeStart = this.dynamicChangeStarts.get(name);
    const valueChangeEvents =
      this.snapshot?.valueChangeEvents === true &&
      Object.hasOwn(this.snapshot.values, name) &&
      (!this.dynamicallySampled.has(name) || (changeStart !== undefined && first > changeStart));
    const statementScope = !!(valueChangeEvents && this.snapshot?.statementEntryEvents &&
      !this.snapshot.executionEvents && this.nativeStatementScopes?.has(instance));
    const matching = this.events.filter(
      (event) =>
        ((event.instance === instance &&
          (event.kind !== "assignment-entered" || event.signal !== undefined ||
            (statementScope && matchesNativeStatementSite(event, statementSites, this.runInputs.workingDirectory))) &&
          (event.signal === undefined || event.signal === signal)) ||
          event.interfaceAccesses?.some(
            (access) =>
              access.instance === instance && access.signal === signal,
          )) &&
        first <= BigInt(event.tick) &&
        BigInt(event.tick) <= last,
    );
    return {
      events: matching.slice(-responseLimit),
      coverage: {
        available: this.supportsExecutionEvents() || valueChangeEvents,
        ...(valueChangeEvents ? { valueChangeEvents } : {}),
        ...(statementScope
          ? { statementScope: true as const } : {}),
        missingOrdinals: this.missingOrdinals,
        olderEventsDiscarded:
          this.discardedThrough !== undefined &&
          BigInt(this.discardedThrough) >= first,
        responseOmitted: Math.max(0, matching.length - responseLimit),
      },
    };
  }

  sampledPath(name: string, aliases: readonly string[]) {
    if (this.sampleStarts.has(name)) return name;
    const matches = aliases.filter((alias) => this.sampleStarts.has(alias));
    return matches.length === 1 ? matches[0] : name;
  }

  compiledWriteProbes(instance: string, signal: string) {
    return this.writeProbes?.get(instance + "." + signal);
  }

  hasCompiledWriteProbe(statementId: string) {
    return this.writeProbeIds?.has(statementId);
  }

  observations(
    signals: ReadonlyMap<number, string>,
    historyStart = this.snapshots[0]?.tick,
    signedness?: ReadonlyMap<number, boolean>,
    bindings?: ReadonlyMap<number, Signal>,
    tick?: string,
    root?: number,
    packedRoot?: { width: number; bit: number },
  ): Awaited<ReturnType<typeof readTraceObservations>> {
    if (tick !== undefined && !/^\d{1,20}$/.test(tick))
      throw Error("Invalid live trace tick.");
    const current =
      tick === undefined
        ? this.snapshot
        : this.snapshots.find(
            (snapshot) => BigInt(snapshot.tick) === BigInt(tick),
          );
    if (tick !== undefined && !current)
      throw Error("The requested tick has no retained live snapshot.");
    if (
      !current ||
      !historyStart ||
      !/^\d{1,20}$/.test(historyStart) ||
      BigInt(historyStart) > BigInt(current.tick)
    )
      throw Error(
        "The requested history is outside the live simulation window.",
      );
    const requested = BigInt(historyStart);
    const first = BigInt(this.snapshots[0].tick);
    const lower = requested > first ? requested : first;
    const cursor = current;
    const historyTruncated = requested < first && this.discardedSnapshots > 0;
    function observe(
      signal: number,
      watchedSignal: string,
      snapshots: readonly LiveSnapshot[],
      binding?: Signal,
      packedWidth?: number,
    ): Awaited<
      ReturnType<typeof readTraceObservations>
    >["observations"][number] {
      const selection = tracePackedSelection(binding);
      const liveValue = (snapshot: LiveSnapshot) => {
        const raw = Object.hasOwn(snapshot.values, watchedSignal)
          ? snapshot.values[watchedSignal]
          : undefined;
        if (packedWidth !== undefined && raw?.length !== packedWidth) return undefined;
        if (!binding || binding.real) return raw;
        return project(
          normalizeBits(raw, binding.sourceWidth ?? binding.width),
          binding,
        );
      };
      let previous: { tick: string; value: string } | undefined;
      let initial: typeof previous;
      const history: { tick: string; value: string }[] = [];
      for (const snapshot of snapshots) {
        if (BigInt(snapshot.tick) > BigInt(cursor.tick)) break;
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
    const rootBinding = packedRoot && archiveRoot ? {
      ...archiveRoot,
      sourceWidth: packedRoot.width,
      bitOffset: packedRoot.bit,
      packedRange: [packedRoot.width - 1, 0] as [number, number],
    } : archiveRoot;
    const observations = Array.from(signals, ([signal, waveformSignal]) =>
      observe(signal, waveformSignal, this.snapshots,
        signal === root ? rootBinding : bindings?.get(signal),
        signal === root ? packedRoot?.width : undefined),
    );
    const rootSignal = root === undefined ? undefined : signals.get(root);
    const wholeRoot =
      root !== undefined &&
      rootSignal &&
      rootBinding?.bitOffset !== undefined &&
      rootBinding.sourceWidth
        ? observe(root, rootSignal, this.snapshots, {
            ...rootBinding,
            width: rootBinding.sourceWidth,
            bitOffset: undefined,
            sourceWidth: undefined,
          }, packedRoot?.width)
        : undefined;
    return {
      tick: current.tick,
      historyStart: lower.toString(),
      historyEnd: current.tick,
      scale: current.scale,
      automaticSearchLimited: undefined,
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

  private async advance() {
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
      let next = await this.request(this.statementSnapshot ? "resume-statement" : "advance");
      if (this.statementSnapshot) return next;
      while (this.timeEntrySnapshot || this.signalChangePause) {
        let hit: number | undefined;
        if (this.signalChangePause) {
          const { event, snapshot } = this.signalChangePause;
          hit = this.debugBreakpoints?.valueChange?.(event, snapshot);
          if (hit !== undefined) this.breakEvent = event;
        } else {
          hit = this.debugBreakpoints?.timeSlotEntry?.(next);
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
      const sampledHit = this.debugBreakpoints?.sample(next, previous);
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

  async depositSignal(name: unknown, bits: unknown, tick?: unknown) {
    this.requirePaused();
    const snapshot = this.snapshot;
    if (this.statementSnapshot || this.sourceReplayCursor || !snapshot)
      throw Error("Pause at the end of a time slot before depositing a signal.");
    if (tick !== undefined && tick !== snapshot.tick) throw Error("The simulation moved. Reselect the signal before depositing a value.");
    if (typeof name !== "string" || !snapshot.depositSignals?.includes(name))
      throw Error("The live harness does not expose this signal for Deposit.");
    if (typeof bits !== "string" || bits.length !== snapshot.values[name].length || !/^[01]+$/.test(bits))
      throw Error("Enter exactly " + snapshot.values[name].length + " binary digits for this signal.");
    const after = await this.request(`deposit ${name} ${bits}`);
    this.deposits.push({ tick: snapshot.tick, signal: name, value: bits });
    return after;
  }

  private request(command: `signals ${string}`): Promise<string[]>;
  private request(
    command: "current" | "advance" | "resume-statement" | `sample ${string}` | `deposit ${string}` | `watch-change ${number}` | `condition-mask ${string}` | `break-mask ${string}` | `schedule ${bigint}` | `schedule-entry ${bigint}` | `checkpoint ${string}` | `export-output ${string}`,
    fileReply?: NonNullable<LiveTraceSession["waiting"]>["fileReply"],
  ): Promise<LiveSnapshot>;
  private request(command: string, fileReply?: NonNullable<LiveTraceSession["waiting"]>["fileReply"]): Promise<LiveSnapshot | string[]> {
    if (this.waiting)
      return Promise.reject(Error("A live simulation request is pending."));
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.fail(Error("The live simulation timed out."));
        this.dispose();
      }, fileReply === undefined ? 5000 : 60000);
      const settle = () => {
        clearTimeout(timeout);
        this.waiting = undefined;
      };
      this.waiting = {
        command,
        refreshTimeout: () => timeout.refresh(),
        fileReply,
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
