// SPDX-License-Identifier: MPL-2.0

import * as path from "node:path";
import { createHash } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import type * as vscode from "vscode";
import {
  readExecutionSourceMap,
  waveformHash,
  type ExecutionEvent,
  type LocalOperandShape,
} from "./rtl-execution";
import {
  liveDepositElementPresent,
  parseLiveLaunch,
  type CollectionReadEvidence,
  type QueryCollectionElement,
  type LiveSnapshot,
  type LiveTraceSession,
} from "./rtl-live-trace";
import { femtosecondsPerTick, matchesDigitalPattern } from "./wave-compare";
import { parseAssertionExpression } from "./assertion-expression";
import { evaluateTraceValue, type TraceOperand } from "./rtl-trace-values";
import { canonicalStringKey, constantLiveInteger, decodeLiveStringSample, liveUnpackedOperands, type LiveCollectionSamples } from "./live-unpacked-operands";
import { readWaveProject } from "./project";
import { relocateLivePath, replayHistoryFilename, type ReplayCheckpointIdentity } from "./live-checkpoint";
import { VcsDebugSession, type VcsWaveRestartState } from "./vcs-debug";
import type { VcsSequenceFieldWave } from "./vcs-sequence-field-wave";
import { VerilatorDesign, verilatorTreeFile } from "./verilator";
import { readVerilatorLiveBuildManifest, verilatorArtifactMismatches } from "./rtl-build-verification";
import {
  breakpointEdgeMatches,
  readSimulationBreakpoints,
  breakpointHitCondition,
  type SimulationBreakpoint,
  type SourceSimulationBreakpoint,
} from "./shared/simulation-breakpoints";

export const liveDebugType = "wave-workbench-live";

type Request = {
  type: "request";
  seq: number;
  command: string;
  arguments?: Record<string, unknown>;
};
type EventBody = Record<string, unknown>;
type Binding = {
  id: number;
  verified: boolean;
  line?: number;
  column?: number;
  message?: string;
};
type SourceMap = Awaited<ReturnType<typeof readExecutionSourceMap>>;
type StartOptions = Parameters<typeof LiveTraceSession.start>;
type ProjectTimeBreakpoint = {
  id: number;
  binding: string;
  target: bigint;
  period?: bigint;
  hitAt?: bigint;
  condition?: DebugCondition;
  skip: number;
  beforeSlot: boolean;
  sampled: boolean;
  restoredAt?: bigint;
  sampledPeriod?: {
    first: bigint;
    initialSkip: number;
    skipped: bigint[];
    decision?: { tick: bigint; accepted: boolean; reads: CollectionReadEvidence[] };
  };
};
type DebugCondition = (
  snapshot: LiveSnapshot,
  event?: ExecutionEvent,
  locals?: Record<string, string>,
  readMissing?: ReadMissing,
) => boolean;
type ReadMissing = (path: string, width: number) => CollectionReadEvidence["value"];

function bindSystemVerilogExpression(
  expression: string,
  values: Record<string, string>,
  localWidths?: Record<string, number>,
  localShapes?: Record<string, LocalOperandShape>,
  sampleShapes?: ReadonlyMap<string, LocalOperandShape>,
  collections?: LiveCollectionSamples,
) {
  const arrays = liveUnpackedOperands(values, sampleShapes, collections);
  const shapeFor = (name: string) => {
    if (localWidths && Object.hasOwn(localWidths, name))
      return localShapes && Object.hasOwn(localShapes, name) ? localShapes[name] : undefined;
    return arrays.selection(name)?.shape ?? sampleShapes?.get(name);
  };
  const parsed = parseAssertionExpression(expression, undefined, {
    constantInteger: constantLiveInteger,
    packedDimensions: name => shapeFor(name)?.dimensions,
    unpackedRank: arrays.rank,
    bindUnpacked: arrays.bind,
    associativeKey: name => localWidths && Object.hasOwn(localWidths, name) ? undefined : arrays.associativeKey(name),
    bindAssociative: arrays.bindAssociative,
    collectionSize: arrays.collectionSize,
    collectionExists: arrays.collectionExists,
    queueLast: arrays.queueLast,
  });
  if (!parsed || parsed.sampledCalls.size)
    throw Error(arrays.error() ?? "Use a side-effect-free SystemVerilog integral expression after sv:.");
  for (const { value } of parsed.operations) {
    if (value.op !== "bitSelect" && value.op !== "indexedPartSelect") continue;
    const name = parsed.operands[value.args[0]];
    if (!shapeFor(name)?.range)
      throw Error("SystemVerilog bit selects require declared HDL index ranges for " + name + ".");
  }
  for (const { id, left, right, dimension } of parsed.fixedPartSelects) {
    const name = parsed.operands[id];
    const shape = shapeFor(name);
    const bounds = dimension === undefined ? shape?.range : shape?.dimensions?.[dimension];
    if (!bounds) throw Error("SystemVerilog part selects require declared HDL index ranges for " + name + ".");
    const [declaredLeft, declaredRight] = bounds;
    if (left !== right && declaredLeft !== declaredRight &&
        (left < right) !== (declaredLeft < declaredRight))
      throw Error("SystemVerilog part select direction must match the declaration of " + name + ".");
  }
  const operands = parsed.operands.map(
    (name): ((snapshot: LiveSnapshot, locals?: Record<string, string>,
      readMissing?: (path: string, width: number) => string | null | undefined) => TraceOperand) => {
      if (name === "$tick")
        return snapshot => ({ width: 64, signed: false, bits: BigInt(snapshot.tick).toString(2) });
      const selection = arrays.selection(name);
      const local = localWidths !== undefined && Object.hasOwn(localWidths, name);
      if (!selection && !local && !Object.hasOwn(values, name))
        throw Error("Signal is not sampled: " + name);
      const width = selection?.width ?? (local ? localWidths[name] : values[name].length);
      const shape = shapeFor(name);
      if (width < 1 || width > 4096)
        throw Error("SystemVerilog breakpoint operands must have 1–4096 bits.");
      return (snapshot, locals, readMissing) => {
        const sample = local ? locals?.[name]
          : arrays.read(name, snapshot, id => operands[id](snapshot, locals, readMissing), readMissing);
        return {
          width, signed: shape?.signed ?? false,
          range: shape?.dimensions ? [width - 1, 0] : shape?.range,
          bits: sample?.length === width ? sample : undefined,
        };
      };
    },
  );
  return (snapshot: LiveSnapshot, locals?: Record<string, string>,
    readMissing?: (path: string, width: number) => string | null | undefined) =>
    evaluateTraceValue(parsed.result, undefined, id => operands[id](snapshot, locals, readMissing))?.bits;
}

function systemVerilogCondition(...args: Parameters<typeof bindSystemVerilogExpression>): DebugCondition {
  const evaluate = bindSystemVerilogExpression(...args);
  return (snapshot, _event, locals, readMissing) => evaluate(snapshot, locals, readMissing)?.includes("1") === true;
}

class MissingCollectionOperand {
  constructor(readonly path: string, readonly width: number) {}
}

async function evaluateWithCollectionReads<T>(
  evaluate: (readMissing: ReadMissing) => T,
  query: QueryCollectionElement,
) {
  const reads = new Map<string, CollectionReadEvidence>();
  const readMissing: ReadMissing = (path, width) => {
    const reply = reads.get(path);
    if (!reply) throw new MissingCollectionOperand(path, width);
    return reply.value;
  };
  for (;;) {
    try {
      return { value: evaluate(readMissing), reads: [...reads.values()] };
    } catch (error) {
      if (!(error instanceof MissingCollectionOperand)) throw error;
      if (reads.size >= 32) throw Error("An expression can query up to 32 unsampled collection elements.");
      const { path, width } = error;
      reads.set(path, { path, width, value: await query(path, width) });
    }
  }
}

function debugCondition(
  expression: string,
  values: Record<string, string>,
  allowInstance: boolean,
  localWidths?: Record<string, number>,
  localShapes?: Record<string, LocalOperandShape>,
  sampleShapes?: ReadonlyMap<string, LocalOperandShape>,
  collections?: LiveCollectionSamples,
): DebugCondition {
  if (expression.length > 4096)
    throw Error("Breakpoint expression is too long.");
  const normalized = expression.trimStart();
  if (normalized.startsWith("sv:"))
    return systemVerilogCondition(normalized.slice(3), values, localWidths, localShapes, sampleShapes, collections);
  const terms = expression.split(/\s*&&\s*/).map((term): DebugCondition => {
    const match = /^\s*(\S+?)\s*(===|!==|==|!=|>=|<=|>|<)\s*(\S+)\s*$/.exec(
      term,
    );
    if (!match) throw Error("Use sampled value comparisons joined with &&.");
    const [, reference, operator, target] = match;
    if (reference === "$tick" && /^\d{1,20}$/.test(target)) {
      const time = BigInt(target);
      return (snapshot) => {
        const tick = BigInt(snapshot.tick);
        switch (operator) {
          case ">=":
            return tick >= time;
          case "<=":
            return tick <= time;
          case ">":
            return tick > time;
          case "<":
            return tick < time;
          case "!=":
          case "!==":
            return tick !== time;
          default:
            return tick === time;
        }
      };
    }
    if (
      !operator.includes("=") ||
      operator.includes(">") ||
      operator.includes("<")
    )
      throw Error(
        "Use equality or inequality for a sampled signal, local variable, or instance.",
      );
    const negated = operator.startsWith("!");
    if (reference === "$instance" && allowInstance)
      return (_, event) =>
        Boolean(event?.instance) && (event?.instance === target) !== negated;
    const local = localWidths !== undefined && Object.hasOwn(localWidths, reference);
    if (!local && !Object.hasOwn(values, reference))
      throw Error("Signal is not sampled: " + reference);
    const width = local ? localWidths[reference] : values[reference].length;
    if (
      !/^[01xz?]+$/i.test(target) ||
      target.length !== width
    )
      throw Error("Use a four-state mask of the width of " + reference + " (" + width + " bits).");
    const pattern = target.toLowerCase();
    return (snapshot, _event, locals) => {
      const sample = (local ? locals?.[reference] : snapshot.values[reference])?.toLowerCase();
      return (
        sample?.length === width &&
        matchesDigitalPattern(sample, pattern) !== negated
      );
    };
  });
  return (snapshot, event, locals) => terms.every((term) => term(snapshot, event, locals));
}

type DebugHitCounter = {
  key?: string;
  hit(tick: string, ordinal?: number): boolean;
  rewind?(tick: bigint, ordinal?: number): void;
  checkpoint?(): [string, number];
  replayHistory?(): CheckpointHitCounter;
};

type CheckpointHitCounter = { baseline: number; history: { tick: string; ordinal?: number }[] };

function debugHitCondition(expression: string | undefined, replay: boolean, baseline: number, key?: string,
  restored?: CheckpointHitCounter): DebugHitCounter {
  if (!expression) return { key, hit: (_tick: string) => true };
  const match = /^\s*(>=|==|%)?\s*(\d+)\s*$/.exec(expression);
  const target = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(target) || target <= 0)
    throw Error("Use a positive hit count, >= N or % N.");
  baseline = restored?.baseline ?? baseline;
  const history = restored?.history.map(point => ({ ...point, tick: BigInt(point.tick) })) ?? [];
  let hits = baseline + history.length;
  return {
    key,
    hit(tick: string, ordinal?: number) {
      hits++;
      if (replay) history.push({ tick: BigInt(tick), ordinal });
      if (match[1] === ">=") return hits >= target;
      return match[1] === "%" ? hits % target === 0 : hits === target;
    },
    rewind(tick: bigint, ordinal?: number) {
      while (history.length) {
        const last = history.at(-1)!;
        if (last.tick < tick || (last.tick === tick &&
            (ordinal === undefined || (last.ordinal !== undefined && last.ordinal <= ordinal)))) break;
        history.pop();
      }
      hits = baseline + history.length;
    },
    ...(key && {
      checkpoint: () => [key, hits] as [string, number],
      replayHistory: () => ({ baseline, history: history.map(point => ({ ...point, tick: String(point.tick) })) }),
    }),
  };
}

type DebugBinding = {
  id: number;
  matches: DebugCondition;
  logMessage?: string;
} & Pick<DebugHitCounter, "key" | "rewind" | "checkpoint" | "replayHistory">;

type ArchivedProjectTime = {
  baseline: { initialSkip: number; first: string; restoredAt?: string };
  hitAt?: string;
  skipped: string[];
  decision?: { tick: string; accepted: boolean; reads: CollectionReadEvidence[] };
};

type ArchivedDebugger = {
  tick: string;
  committedTick: string;
  anchorSha256: string;
  intermediate?: ReplayCheckpointIdentity[];
  timeEntry?: LiveSnapshot;
  statement?: ExecutionEvent;
  counters: Record<string, CheckpointHitCounter>;
  times: Record<string, ArchivedProjectTime>;
  hits: {
    tick: string; key: string; projectKeys?: string[]; statement?: ExecutionEvent;
    timeEntry?: LiveSnapshot; collectionReads?: CollectionReadEvidence[];
  }[];
};

type IntermediateReplayCheckpoint = { tick: bigint; directory: string; archive?: ReplayCheckpointIdentity };
const maxIntermediateReplayCheckpoints = 8;

function replayLocation(checkpoint: IntermediateReplayCheckpoint | undefined, initialPath: string) {
  if (!checkpoint) return initialPath;
  return checkpoint.archive ? { ...checkpoint.archive, directory: checkpoint.directory } : checkpoint.directory;
}

function archivedIntermediateCheckpoints(directory: string, metadata: ArchivedDebugger, committed: bigint) {
  const entries: IntermediateReplayCheckpoint[] = [];
  const index = metadata.intermediate;
  if (index === undefined) return entries;
  if (!Array.isArray(index) || index.length > maxIntermediateReplayCheckpoints)
    throw Error("Invalid archived replay checkpoint index.");
  let previous = BigInt(metadata.committedTick);
  for (const entry of index) {
    if (!entry || typeof entry.tick !== "string" || !/^(?:0|[1-9]\d{0,19})$/.test(entry.tick) ||
        typeof entry.manifestSha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.manifestSha256))
      throw Error("Invalid archived replay checkpoint index.");
    const tick = BigInt(entry.tick);
    if (tick <= previous || tick > committed) throw Error("Invalid archived replay checkpoint order.");
    entries.push({ tick, directory: path.join(directory, "replay-checkpoints", entry.tick), archive: entry });
    previous = tick;
  }
  return entries;
}

async function copyReplayCheckpoint(source: string, destination: string) {
  await mkdir(destination, { mode: 0o700 });
  for (const member of ["checkpoint.json", "state.bin", "output"]) {
    const filename = path.join(source, member);
    const info = await lstat(filename).catch(error => {
      if (member === "output" && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) continue;
    if (member === "output" ? !info.isDirectory() : !info.isFile())
      throw Error("Invalid replay checkpoint member.");
    await cp(filename, path.join(destination, member), { recursive: info.isDirectory(), mode: constants.COPYFILE_FICLONE });
  }
  return waveformHash(path.join(destination, "checkpoint.json"));
}

export interface DebugHost {
  root: string;
  active(): LiveTraceSession | undefined;
  start(...args: StartOptions): Promise<LiveTraceSession>;
  replace?(previous: LiveTraceSession, next: LiveTraceSession): void;
  stop(session: LiveTraceSession): void;
  showWave?(): void;
  canLaunchNative?(): boolean;
  vcsWaveCaptureChanged?(wave: VcsSequenceFieldWave, reveal: boolean): void;
  takeVcsRestartState?(): VcsWaveRestartState | undefined;
  captureVcsRestartLayout?(state: VcsWaveRestartState): Promise<VcsWaveRestartState>;
  saveVcsRestartState?(state: VcsWaveRestartState | undefined): void;
  release(): void;
}

export class LiveDebugAdapter implements vscode.DebugAdapter {
  readonly onDidSendMessage: vscode.Event<vscode.DebugProtocolMessage>;
  private readonly messages: vscode.EventEmitter<vscode.DebugProtocolMessage>;
  private session?: LiveTraceSession;
  private native?: VcsDebugSession;
  get sequenceFieldWave() { return this.native?.sequenceFieldWave; }
  private detachStop?: () => void;
  private ownsSession = false;
  private disposed = false;
  private ended = false;
  private configured = false;
  private variableScopeBase = 3;
  private firstFrameId = 1;
  private lastFrameId = 1;
  private readonly editableWatches = new Map<string, "local" | "signal">();
  private stopOnEntry = true;
  private clock?: string;
  private stopReason = "entry";
  private source?: SourceMap;
  private verilatorShapes?: ReadonlyMap<string, LocalOperandShape>;

  private sampledShapes(session: LiveTraceSession, snapshot?: LiveSnapshot) {
    const shapes = snapshot?.sampleShapes ? new Map(Object.entries(snapshot.sampleShapes)) : session.sampledDeclarationShapes();
    return this.verilatorShapes ? new Map([...shapes, ...this.verilatorShapes]) : shapes;
  }
  private sourceDirectory?: string;
  private executableDirectory?: string;
  private readonly resolvedSources = new Map<string, string>();
  private readonly sourceBindings = new Map<
    string,
    Map<string, DebugBinding>
  >();
  private readonly pendingSites = new Set<number>();
  private signalBindings: DebugBinding[] = [];
  private persistReplayHistory = false;
  private archivedDebugger?: ArchivedDebugger;
  private restoredBreakpointCounts?: { tick: string; statementOrdinal?: number; counts: Record<string, number> };
  private breakpointCollectionReads = false;
  private collectionHit?: { tick: string; id: number; reads: CollectionReadEvidence[] };
  private projectTimes: ProjectTimeBreakpoint[] = [];
  private projectHits?: { tick: string; ids: Set<number>; reads: CollectionReadEvidence[] };
  private replayCheckpoint?: {
    directory: string;
    initialPath: string;
    tick: bigint;
    timeEntry?: LiveSnapshot;
    statement?: ExecutionEvent;
    committedTick: bigint;
    slots: number;
    nextId: number;
    intermediate: IntermediateReplayCheckpoint[];
  };
  private replayOperation?: AbortController;
  private readonly observedHits: {
    tick: bigint; id: number; statement?: ExecutionEvent; timeEntry?: LiveSnapshot;
    collectionReads?: CollectionReadEvidence[]; projectIds?: number[];
  }[] = [];
  private projectSignals = new Map<string, (DebugHitCounter & {
    id: number;
    edge: "change" | "rising" | "falling";
    bitOffset?: number;
    bitWidth?: number;
    ordered: boolean;
    value: string;
    condition?: DebugCondition;
  })[]>();
  private projectEventSample?: LiveSnapshot;
  private needsProjectEventSample = false;
  private sampleScale = 1n;
  private entryBreakpoint?: number;
  private sequence = 0;
  private nextBreakpoint = 0;
  private breakpointRevision = 0;
  private readonly sourceRevisions = new Map<string, number>();

  constructor(
    code: Pick<typeof vscode, "EventEmitter">,
    private readonly host: DebugHost,
  ) {
    this.messages = new code.EventEmitter<vscode.DebugProtocolMessage>();
    this.onDidSendMessage = this.messages.event;
  }

  handleMessage(message: vscode.DebugProtocolMessage) {
    const request = message as Request;
    if (request.type === "request") void this.handle(request);
  }

  private event(event: string, body?: EventBody) {
    if (!this.disposed)
      this.messages.fire({ seq: ++this.sequence, type: "event", event, body });
  }

  private respond(request: Request, body?: EventBody, error?: unknown) {
    if (this.disposed) return;
    this.messages.fire({
      seq: ++this.sequence,
      type: "response",
      request_seq: request.seq,
      command: request.command,
      success: error === undefined,
      body,
      ...(error === undefined
        ? {}
        : { message: error instanceof Error ? error.message : String(error) }),
    });
  }

  private resolve(filename: unknown, label: string) {
    if (
      typeof filename !== "string" ||
      !filename.trim() ||
      filename.includes("\0")
    )
      throw Error(label + " must be a file path.");
    return path.resolve(this.host.root, filename);
  }

  private async connect(request: Request) {
    if (this.session || this.native) throw Error("A simulation is already connected.");
    const args = request.arguments ?? {};
    const attach = request.command === "attach";
    const tree = args.verilatorTree === undefined ? undefined
      : verilatorTreeFile(this.resolve(args.verilatorTree, "verilatorTree"));
    if (args.verilatorTree !== undefined && (!tree || (args.backend && args.backend !== "harness")))
      throw Error("Use the matching Verilator .tree.json or .tree.meta.json with the harness debugger.");
    if (args.verilatorBuildManifest !== undefined && !tree)
      throw Error("Set verilatorTree when using verilatorBuildManifest.");
    const build = args.verilatorBuildManifest === undefined ? undefined
      : await readVerilatorLiveBuildManifest(this.resolve(args.verilatorBuildManifest, "verilatorBuildManifest"));
    if ((args.externalServiceSocket !== undefined || args.externalExchangeJournal !== undefined ||
        args.externalExchangeLookup !== undefined || args.externalPushResume !== undefined) &&
        (attach || (args.backend && args.backend !== "harness")))
      throw Error("Configure externalServiceSocket when launching a Verilator harness.");
    if (args.relocateCheckpoint !== undefined &&
        (typeof args.relocateCheckpoint !== "boolean" ||
          (args.relocateCheckpoint && (attach || !args.checkpointPath ||
            (args.backend && args.backend !== "harness" && args.backend !== "vcs-ucli")))))
      throw Error("Set relocateCheckpoint with checkpointPath when launching a Verilator harness or VCS UCLI.");
    if (args.sourcePathMappings !== undefined && (attach || args.backend !== "vcs-ucli"))
      throw Error("Set sourcePathMappings when launching VCS UCLI.");
    if (args.reverseReplay !== undefined && typeof args.reverseReplay !== "boolean")
      throw Error("Set reverseReplay to true or false.");
    if (args.breakpointCollectionReads !== undefined && (typeof args.breakpointCollectionReads !== "boolean" ||
        (args.breakpointCollectionReads && (attach || (args.backend && args.backend !== "harness")))))
      throw Error("Set breakpointCollectionReads to true or false when launching a harness.");
    this.breakpointCollectionReads = args.breakpointCollectionReads === true;
    const checkpointInterval = args.replayCheckpointInterval ?? 1024;
    if (args.persistReplayHistory !== undefined && (typeof args.persistReplayHistory !== "boolean" ||
        args.persistReplayHistory && !args.reverseReplay))
      throw Error("Set persistReplayHistory with reverseReplay enabled.");
    this.persistReplayHistory = args.persistReplayHistory === true;
    if (args.replayCheckpointInterval !== undefined &&
        (!args.reverseReplay || typeof checkpointInterval !== "number" ||
          !Number.isSafeInteger(checkpointInterval) || checkpointInterval < 1))
      throw Error("Set replayCheckpointInterval to a positive slot count with reverseReplay enabled.");
    if (args.reverseReplay && (attach || !this.host.replace || (args.backend && args.backend !== "harness")))
      throw Error("Reverse replay requires launching a checkpoint-capable harness.");
    if (args.vcsCheckpointDepth !== undefined && (attach || args.backend !== "vcs-ucli"))
      throw Error("Use vcsCheckpointDepth when launching the vcs-ucli debugger.");
    if (args.vcsReverseContinueMode !== undefined && (attach || args.backend !== "vcs-ucli"))
      throw Error("Use vcsReverseContinueMode when launching the vcs-ucli debugger.");
    if (args.vcsWaveSignalList !== undefined && (attach || args.backend !== "vcs-ucli"))
      throw Error("Use vcsWaveSignalList when launching the vcs-ucli debugger.");
    if (args.vcsSignalBreakpointPause !== undefined &&
        ((!attach && args.backend !== "vcs") ||
          (args.vcsSignalBreakpointPause !== "end-of-slot" && args.vcsSignalBreakpointPause !== "value-change")))
      throw Error("Choose end-of-slot or value-change for the VCS VPI debugger.");
    if (!attach && args.backend === "vcs-ucli") {
      if (this.host.canLaunchNative?.() === false)
        throw Error("Native VCS debug requires a trusted workspace with no active simulation.");
      const native = new VcsDebugSession(
        this.host.root,
        (event, body) => this.event(event, body),
        () => this.terminate(),
        this.host.vcsWaveCaptureChanged,
      );
      this.native = native;
      await native.launch(args, this.host.takeVcsRestartState?.());
      if (this.disposed) return;
      this.respond(request);
      this.event("capabilities", { capabilities: {
        supportsStepBack: native.supportsStepBack,
        supportsFunctionBreakpoints: false,
        supportsConditionalBreakpoints: true,
        supportsHitConditionalBreakpoints: true,
        supportsLogPoints: true,
        supportsSetVariable: true,
        supportsSetExpression: true,
      } });
      this.event("initialized");
      return;
    }
    const project = args.breakpointProject === undefined
      ? undefined
      : await readWaveProject(this.resolve(args.breakpointProject, "breakpointProject"));
    const breakpoints = readSimulationBreakpoints(project?.view.simulationBreakpoints)
      .filter(({ enabled }) => enabled);
    this.stopOnEntry = args.stopOnEntry !== false;
    if (
      args.clock !== undefined &&
      (typeof args.clock !== "string" || !args.clock.trim())
    )
      throw Error("Set clock to a sampled one-bit signal path.");
    this.clock = args.clock as string | undefined;
    if (args.sourceDirectory !== undefined)
      this.sourceDirectory = this.resolve(
        args.sourceDirectory,
        "sourceDirectory",
      );
    if (args.executionLog !== undefined) {
      if (build && !build.executionLogSha256)
        throw Error("Seal the execution source map with --execution-log when generating the Verilator live build manifest.");
      this.source = await readExecutionSourceMap(
        this.resolve(args.executionLog, "executionLog"),
        build?.executionLogSha256,
      );
    }
    const design = tree
      ? await VerilatorDesign.open(tree, [], [this.host.root, path.dirname(tree)])
      : undefined;
    const differences = verilatorArtifactMismatches(build?.verilatorArtifacts, design?.verilatorArtifacts);
    if (differences.length) {
      design?.dispose();
      throw Error(differences.join(", ") + " differs from the live build manifest.");
    }
    if (this.disposed) return;
    let session: LiveTraceSession;
    if (attach) {
      session = this.host.active();
      if (!session || ["exited", "error"].includes(session.status().state))
        throw Error("Start a Wave Workbench live simulation before attaching.");
      if (build && (session.backend !== "harness" || session.status().harnessSha256 !== build.executableSha256))
        throw Error("The running harness executable differs from the Verilator live build manifest.");
    } else {
      const executable = this.resolve(args.program, "program");
      if (build && await waveformHash(executable) !== build.executableSha256)
        throw Error("The harness executable differs from the Verilator live build manifest.");
      this.executableDirectory = path.dirname(executable);
      const launch = parseLiveLaunch({
        workingDirectory:
          args.cwd === undefined
            ? this.host.root
            : this.resolve(args.cwd, "cwd"),
        plusargs: args.plusargs,
        stimulusFiles: args.stimulusFiles,
        relocateCheckpoint: args.relocateCheckpoint,
        externalServiceSocket: args.externalServiceSocket,
        externalExchangeJournal: args.externalExchangeJournal,
        externalExchangeLookup: args.externalExchangeLookup,
        externalPushResume: args.externalPushResume,
        checkpointPath: args.checkpointPath === undefined
          ? undefined
          : this.resolve(args.checkpointPath, "checkpointPath"),
      });
      if (
        args.backend !== undefined &&
        args.backend !== "harness" &&
        args.backend !== "vcs"
      )
        throw Error("Use harness or vcs for backend.");
      let vcs: StartOptions[3];
      if (args.backend === "vcs") {
        if (
          !Array.isArray(args.signals) ||
          !args.signals.every((signal) => typeof signal === "string")
        )
          throw Error(
            "VCS launch requires a signals array with the watched signal paths.",
          );
        if (
          args.statementScopes !== undefined &&
          (!Array.isArray(args.statementScopes) ||
            !args.statementScopes.every((scope) => typeof scope === "string"))
        )
          throw Error(
            "VCS statementScopes must be an array of instance paths.",
          );
        const recording =
          args.recording === undefined
            ? undefined
            : this.resolve(args.recording, "recording");
        if (
          recording &&
          args.executionLog !== undefined &&
          recording === this.resolve(args.executionLog, "executionLog")
        )
          throw Error(
            "Choose different files for the VCS recording output and the source map.",
          );
        vcs = {
          signals: [...new Set([
            ...args.signals,
            ...breakpoints.flatMap((entry) => entry.kind === "signal" ? [entry.signal] : []),
          ])],
          signalChangeBreakpoints: args.vcsSignalBreakpointPause === "value-change"
            ? [...new Set(breakpoints.flatMap(entry => entry.kind === "signal" ? [entry.signal] : []))]
            : undefined,
          statementScopes: [...new Set([
            ...((args.statementScopes as string[] | undefined) ?? []),
            ...breakpoints.flatMap(entry => entry.kind === "source" && entry.instance ? [entry.instance] : []),
          ])],
          recording,
        };
      }
      session = await this.host.start(
        executable,
        path.dirname(executable),
        (output) =>
          this.event("output", {
            category: "console",
            output: output.endsWith("\n") ? output : output + "\n",
          }),
        vcs,
        launch,
        false,
        undefined,
        undefined,
        this.persistReplayHistory,
      );
      this.ownsSession = true;
    }
    if (this.disposed) {
      if (this.ownsSession) this.host.stop(session);
      return;
    }
    this.session = session;
    if (session.sourceWorkingDirectory && this.source) {
      const cwd = session.runtimeInputs().workingDirectory;
      for (const [id, site] of this.source) {
        const file = relocateLivePath(site.file, session.sourceWorkingDirectory, cwd);
        if (file !== site.file) this.source.set(id, { ...site, file });
      }
    }
    if (session.restoredBreakpoints?.breakpointCounts) {
      const status = session.status();
      this.restoredBreakpointCounts = {
        tick: session.restoredBreakpoints.tick,
        statementOrdinal: status.statementPaused ? status.breakEvent?.ordinal : undefined,
        counts: session.restoredBreakpoints.breakpointCounts,
      };
    }
    if (this.breakpointCollectionReads && !session.committedSnapshot()?.collectionReads)
      throw Error("Breakpoint collection reads require a harness that supports collectionReads.");
    if (attach && args.vcsSignalBreakpointPause !== undefined && session.backend !== "vcs")
      throw Error("Use vcsSignalBreakpointPause with a VCS VPI simulation.");
    if (build && session.status().harnessSha256 !== build.executableSha256)
      throw Error("The harness executable changed while starting the verified Verilator build.");
    if (design) {
      try {
        if (session.backend !== "harness")
          throw Error("Use the Verilator declaration tree with a harness simulation.");
        this.verilatorShapes = design.liveSignalShapes(session.status().snapshot?.values ?? {});
      } finally {
        design.dispose();
      }
    }
    if (args.reverseReplay) {
      const directory = await mkdtemp(path.join(tmpdir(), "wave-reverse-"));
      try {
        const status = session.status();
        const timeEntry = status.timeSlotPaused ? status.snapshot : undefined;
        const statement = status.statementPaused ? status.breakEvent : undefined;
        let initialPath = statement ? this.resolve(args.checkpointPath, "checkpointPath") : path.join(directory, "initial");
        let intermediate: IntermediateReplayCheckpoint[] = [];
        if (session.restoredBreakpoints?.replayHistory) {
          const archive = this.resolve(args.checkpointPath, "checkpointPath");
          const historyPath = path.join(archive, session.restoredBreakpoints.replayHistory);
          const metadata = await session.loadReplayHistory(historyPath) as ArchivedDebugger | undefined;
          initialPath = path.join(archive, "replay-anchor");
          if (!metadata || !/^\d+$/.test(metadata.tick) || !/^\d+$/.test(metadata.committedTick) ||
              metadata.committedTick !== session.waveUpdate().firstTick ||
              await waveformHash(path.join(initialPath, "checkpoint.json")) !== metadata.anchorSha256 ||
              !Array.isArray(metadata.hits) || !metadata.counters || !metadata.times)
            throw Error("The replay checkpoint anchor does not match its history.");
          this.archivedDebugger = metadata;
          intermediate = archivedIntermediateCheckpoints(archive, metadata, BigInt(session.committedSnapshot()!.tick));
        } else if (!statement) await session.saveCheckpoint(initialPath, true);
        if (this.disposed) throw Error("The debugger closed while saving its replay checkpoint.");
        const committedTick = BigInt(this.archivedDebugger?.committedTick ?? session.committedSnapshot()!.tick);
        const replay = { directory, initialPath, tick: BigInt(this.archivedDebugger?.tick ?? timeEntry?.tick ?? statement?.tick ?? committedTick),
          timeEntry: this.archivedDebugger ? this.archivedDebugger.timeEntry : timeEntry,
          statement: this.archivedDebugger ? this.archivedDebugger.statement : statement,
          committedTick, slots: 0, nextId: 0,
          intermediate };
        this.replayCheckpoint = replay;
        session.setReplayCheckpointWriter(async (tick, save) => {
          if (this.replayCheckpoint !== replay || ++replay.slots < Number(checkpointInterval)) return;
          replay.slots = 0;
          const directory = path.join(replay.directory, String(++replay.nextId));
          try {
            await save(directory);
            if (this.replayCheckpoint !== replay) {
              await rm(directory, { recursive: true, force: true });
              return;
            }
            replay.intermediate.push({ tick: BigInt(tick), directory });
            if (replay.intermediate.length > maxIntermediateReplayCheckpoints) {
              const expired = replay.intermediate.shift()!;
              if (!expired.archive) await rm(expired.directory, { recursive: true, force: true });
            }
          } catch (error) {
            if (this.replayCheckpoint === replay)
              this.event("output", { category: "stderr", output: "Could not save replay checkpoint: " + String(error) + "\n" });
          }
        });
      } catch (error) {
        await rm(directory, { recursive: true, force: true });
        throw error;
      }
    }
    const attachSignalPause = attach ? args.vcsSignalBreakpointPause as "end-of-slot" | "value-change" | undefined : undefined;
    if (breakpoints.length || attachSignalPause !== undefined)
      await this.bindProjectBreakpoints(session, breakpoints, attachSignalPause);
    if (
      this.clock &&
      !/^[01]$/.test(session.status().snapshot?.values[this.clock] ?? "")
    )
      throw Error("The selected clock is unavailable or currently not binary.");
    this.detachStop = session.onStop(() => this.onStop());
    this.respond(request);
    if (this.replayCheckpoint || session.backend === "harness")
      this.event("capabilities", { capabilities: {
        ...(this.replayCheckpoint && { supportsStepBack: true }),
        ...(session.backend === "harness" && { supportsSetVariable: true, supportsSetExpression: true }),
      } });
    this.event("initialized");
  }

  private onStop() {
    if (!this.configured || this.ended || this.disposed) return;
    const status = this.session?.status();
    if (!status) return;
    if (status.state === "exited" || status.state === "error") {
      if (status.failure)
        this.event("output", {
          category: "stderr",
          output: status.failure + "\n",
        });
      this.terminate();
      return;
    }
    if (status.state !== "paused") return;
    this.variableScopeBase += 3;
    this.firstFrameId = this.lastFrameId + 1;
    this.lastFrameId = this.firstFrameId + (status.callStack?.length ?? 0);
    this.editableWatches.clear();
    const hit = status.debugHit ?? this.entryBreakpoint;
    this.entryBreakpoint = undefined;
    const projectHits = this.projectHits;
    if (!status.statementPaused) this.projectHits = undefined;
    const hits = hit === undefined ? [] : [hit];
    if (!status.statementPaused && projectHits && projectHits.tick === status.snapshot?.tick) {
      for (const id of projectHits.ids) if (id !== hit) hits.push(id);
    }
    if (this.replayCheckpoint && hit !== undefined && status.snapshot) {
      const tick = BigInt(status.snapshot.tick);
      const event = status.statementPaused ? status.breakEvent : undefined;
      const statement = event?.statementId && this.source?.get(event.statementId)?.sha256 ? event : undefined;
      const timeEntry = status.timeSlotPaused ? status.snapshot : undefined;
      const last = this.observedHits.at(-1);
      if (last?.tick !== tick || last.id !== hit || last.statement?.ordinal !== statement?.ordinal ||
          !!last.timeEntry !== !!timeEntry) {
        const queryHit = this.collectionHit;
        const collectionReads = queryHit?.id === hit && queryHit.tick === status.snapshot.tick ? queryHit.reads : [];
        const project = !status.statementPaused && projectHits?.tick === status.snapshot.tick ? projectHits : undefined;
        const reads = [...collectionReads, ...project?.reads ?? []];
        this.observedHits.push({ tick, id: hit, statement, timeEntry, collectionReads: reads.length ? reads : undefined,
          projectIds: project && [...project.ids] });
      }
    }
    this.collectionHit = undefined;
    if (hit !== undefined && this.pendingSites.delete(hit)) {
      this.event("breakpoint", {
        reason: "changed",
        breakpoint: {
          id: hit,
          verified: true,
          line: status.breakEvent?.statementSite?.line,
          column: status.breakEvent?.statementSite?.column,
        },
      });
    }
    const reason =
      hit !== undefined || status.breakHit ? "breakpoint" : this.stopReason;
    const tick = status.snapshot
      ? status.snapshot.tick + " × " + status.snapshot.scale
      : "—";
    this.event("stopped", {
      reason,
      threadId: 1,
      allThreadsStopped: true,
      description:
        "RTL · " + tick + (status.statementPaused ? " · statement entry" : status.sourceReplay ? " · recorded statement, end-of-slot"
          : status.timeSlotPaused ? " · time-slot entry"
          : status.signalChangePaused ? " · signal value change"
          : hit === undefined ? "" : " · end-of-tick sample"),
      ...(hits.length ? { hitBreakpointIds: hits } : {}),
    });
    this.stopReason = "pause";
  }

  private async configure(request: Request) {
    const session = this.requireSession();
    if (this.configured) throw Error("The simulation is already configured.");
    this.configured = true;
    if (this.archivedDebugger) {
      const ids = new Map([...this.breakpointKeys()].map(([id, key]) => [key, id]));
      for (const { tick, key, projectKeys, ...hit } of this.archivedDebugger.hits) {
        const id = ids.get(key);
        if (id !== undefined) this.observedHits.push({ ...hit, tick: BigInt(tick), id,
          projectIds: projectKeys?.flatMap(key => ids.has(key) ? [ids.get(key)!] : []) });
      }
    }
    this.host.showWave?.();
    const { state, snapshot, timeSlotPaused, statementPaused } = session.status();
    this.entryBreakpoint = state === "paused" && snapshot && !timeSlotPaused && !statementPaused && !this.archivedDebugger
      ? await this.projectSample(snapshot, undefined,
      this.breakpointCollectionReads && snapshot.collectionReads
        ? (path, width) => session.readCollectionElement(snapshot, path, width) : undefined) : undefined;
    if (state === "paused" && !this.stopOnEntry && this.entryBreakpoint === undefined) {
      this.stopReason = "pause";
      session.resume();
      this.respond(request);
      return;
    }
    this.respond(request);
    if (this.stopOnEntry && (state === "running" || state === "stepping"))
      await session.pause();
    else this.onStop();
  }

  private terminate() {
    if (this.ended) return;
    this.ended = true;
    this.event("terminated");
  }

  private requireSession() {
    if (!this.session || this.ended)
      throw Error("The debugger has no active live simulation.");
    return this.session;
  }

  private updateBreakpoints() {
    this.session?.setDebugBreakpoints({
      statement: (event) => {
        const site = event.statementSite;
        const file = site && this.resolveStatementSource(site.file);
        const mappedKey = event.kind + "\0" + event.statementId;
        const exactKey = file && site?.column !== undefined &&
          this.siteKey(file, site.line, site.column);
        const lineKey = file && this.siteKey(file, site.line);
        const nativeLine = this.session?.backend === "vcs" &&
          event.kind === "assignment-entered" && site?.column === undefined && lineKey;
        const candidates = new Set<DebugBinding>();
        for (const breakpoints of this.sourceBindings.values()) {
          const exact = breakpoints.get(mappedKey + "\0column") ??
            (event.kind === "assignment-entered" && exactKey ? breakpoints.get(exactKey) : undefined);
          const line = breakpoints.get(mappedKey) ??
            (event.kind === "assignment-entered" && lineKey ? breakpoints.get(lineKey) : undefined);
          if (exact) candidates.add(exact);
          if (line) candidates.add(line);
          if (nativeLine) {
            // The editor can send a column for a breakpoint in the gutter.
            // Native VCS statement callbacks identify the source line.
            for (const [key, binding] of breakpoints)
              if (key.startsWith(nativeLine + "\0")) candidates.add(binding);
          }
        }
        if (!candidates.size) return;
        for (const binding of candidates) {
          if (!this.pendingSites.delete(binding.id)) continue;
          this.event("breakpoint", {
            reason: "changed",
            breakpoint: {
              id: binding.id, verified: true, line: site?.line, column: site?.column,
              message: this.session?.status().capabilities.statementPause === "statement-entry"
                ? "Conditions use statement-entry samples." : "Conditions use end-of-tick samples.",
            },
          });
        }
        return {
          sample: (snapshot, locals) => {
            let hit: number | undefined;
            for (const binding of candidates) {
              const result = this.evaluateBreakpoint(binding, snapshot, event, locals);
              hit ??= result;
            }
            return hit;
          },
          ...(this.breakpointCollectionReads && {
            query: (snapshot: LiveSnapshot, locals: Record<string, string> | undefined, query: QueryCollectionElement) =>
              this.evaluateQueriedBreakpoints(candidates, snapshot, query, event, locals),
          }),
        };
      },
      valueChange: (event, snapshot) => {
        if (event.value === undefined) return;
        const signal = event.instance + "." + event.signal;
        const value = event.value.toLowerCase();
        if (!snapshot && this.needsProjectEventSample) {
          if (!this.projectEventSample) {
            const base = this.session?.status().snapshot;
            if (base) this.projectEventSample = { ...base, tick: event.tick, values: { ...base.values } };
          }
          if (this.projectEventSample) this.projectEventSample.values[signal] = value;
        }
        const sample = snapshot ?? this.projectEventSample;
        const bindings = this.projectSignals.get(signal);
        if (!bindings) return;
        let hit: number | undefined;
        for (const binding of bindings) {
          if (!binding.ordered) continue;
          const after = this.breakpointValue(value, binding.bitOffset, binding.bitWidth);
          const matches = breakpointEdgeMatches(binding.edge, binding.value, after);
          binding.value = after;
          if (matches &&
              (!binding.condition || (sample && binding.condition(sample, event))) &&
              binding.hit(event.tick, event.ordinal)) {
            this.recordProjectHit(event.tick, binding.id);
            hit ??= binding.id;
          }
        }
        return hit;
      },
      sample: async (snapshot, previous, query) => {
        this.projectEventSample = undefined;
        this.collectionHit = undefined;
        let hit: number | undefined;
        if (this.breakpointCollectionReads && query) {
          hit = await this.evaluateQueriedBreakpoints(this.signalBindings, snapshot, query);
        } else {
          for (const binding of this.signalBindings) {
            const match = this.evaluateBreakpoint(binding, snapshot);
            hit ??= match;
          }
        }
        const projectHit = await this.projectSample(snapshot, previous, this.breakpointCollectionReads ? query : undefined);
        return hit ?? projectHit;
      },
      nextTimeStop: snapshot => this.nextProjectTimeStop(snapshot),
      timeSlotEntry: (snapshot, query) => this.projectTimeSample(snapshot, undefined,
        this.breakpointCollectionReads ? query : undefined, true),
    });
  }

  private breakpointValue(value: string, bitOffset?: number, bitWidth = 1) {
    if (bitOffset === undefined) return value;
    const end = value.length - bitOffset;
    return value.slice(end - bitWidth, end);
  }

  private recordProjectHit(tick: string, id: number, reads: CollectionReadEvidence[] = []) {
    if (this.projectHits?.tick !== tick) this.projectHits = { tick, ids: new Set(), reads: [] };
    this.projectHits.ids.add(id);
    this.projectHits.reads.push(...reads);
  }

  private async bindProjectBreakpoints(
    session: LiveTraceSession,
    breakpoints: SimulationBreakpoint[],
    attachSignalPause?: "end-of-slot" | "value-change",
  ) {
    const signalBreakpoints = breakpoints.filter(entry => entry.kind === "signal");
    const conditionedSignals = signalBreakpoints.flatMap(entry => entry.condition
      ? [entry.signal] : []);
    const { capabilities } = session.status();
    if (attachSignalPause !== undefined ||
        (capabilities.signalConditionSamples && conditionedSignals.length) ||
        (capabilities.dynamicValueChangeEvents && signalBreakpoints.some(entry =>
          !session.hasOrderedValueChanges(entry.signal))))
      await session.pause();
    const snapshot = session.status().snapshot;
    if (!snapshot) throw Error("The simulator has no initial sample for project breakpoints.");
    this.sampleScale = femtosecondsPerTick(snapshot.scale);
    const current = BigInt(snapshot.tick) * this.sampleScale;
    const checkpointTick = BigInt(snapshot.tick);
    const partialSlot = session.status().timeSlotPaused || session.status().statementPaused;
    const restoredTimes = session.restoredBreakpoints?.projectTimeBreakpoints ?? [];
    const savedTimes = new Map<string, typeof restoredTimes>();
    for (const state of restoredTimes) {
      const matching = savedTimes.get(state.binding) ?? [];
      matching.push(state);
      savedTimes.set(state.binding, matching);
    }
    const periods = new Set<bigint>();
    const timeSlotEntry = session.status().capabilities.timeSlotEntryBreakpoints;
    const shapes = this.sampledShapes(session);
    for (const entry of breakpoints) {
      const id = ++this.nextBreakpoint;
      if (entry.kind === "source") {
        await this.bindProjectSourceBreakpoint(session, entry, id);
      } else if (entry.kind === "signal") {
        const condition = entry.condition ? systemVerilogCondition(entry.condition, snapshot.values, undefined, undefined, shapes, snapshot) : undefined;
        const value = Object.hasOwn(snapshot.values, entry.signal)
          ? snapshot.values[entry.signal]?.toLowerCase()
          : undefined;
        if (value === undefined) throw Error("Breakpoint signal is unavailable: " + entry.signal);
        if (entry.bitOffset !== undefined && entry.bitOffset + (entry.bitWidth ?? 1) > value.length)
          throw Error("Breakpoint bit selection is outside signal: " + entry.signal);
        const items = this.projectSignals.get(entry.signal) ?? [];
        const ordered = await session.ensureOrderedValueChanges(entry.signal);
        this.needsProjectEventSample ||= ordered && !!condition;
        items.push({
          id, edge: entry.edge, bitOffset: entry.bitOffset, bitWidth: entry.bitWidth,
          ordered, condition,
          ...this.breakpointCounter(breakpointHitCondition(entry), ["project-signal", entry]),
          value: this.breakpointValue(value, entry.bitOffset, entry.bitWidth),
        });
        this.projectSignals.set(entry.signal, items);
      } else {
        const time = BigInt(entry.timeFs);
        const binding = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
        const restored = savedTimes.get(binding)?.shift();
        const target = restored ? BigInt(restored.targetFs) : entry.kind === "absolute" ? time : current + time;
        // A restored sample cannot satisfy an absolute stop earlier in the recording.
        // VCS also binds native absolute stops strictly after the current time.
        if (!restored && (target < current || (session.backend === "vcs" && target === current))) continue;
        const condition = entry.condition ? systemVerilogCondition(entry.condition, snapshot.values, undefined, undefined, shapes, snapshot) : undefined;
        if (target / this.sampleScale > (1n << 64n) - 1n)
          throw Error("Simulation breakpoint time exceeds the simulator's tick range.");
        if (condition && target % this.sampleScale)
          throw Error("The conditional breakpoint time falls between simulator ticks.");
        const period = entry.kind === "relative" && entry.repeat ? time : undefined;
        const sampled = session.backend === "harness" &&
          (period !== undefined || !!condition && (capabilities.exactTimeBreakpoints || this.breakpointCollectionReads));
        if (period !== undefined) {
          if (period % this.sampleScale)
            throw Error("The periodic breakpoint interval falls between simulator ticks.");
          if (!sampled) periods.add(period / this.sampleScale);
        }
        const originalSkip = entry.skip ?? 0;
        const history = this.archivedDebugger?.times[binding];
        if (restored && (
          (entry.kind === "absolute" ? target !== time : target < time || target - time > current) ||
          restored.remainingSkip > originalSkip ||
          (restored.beforeSlot && (!timeSlotEntry || target % this.sampleScale !== 0n)) ||
          (restored.consumed && (period !== undefined || target > current)) ||
          (restored.firstPeriodAccepted !== undefined && (!condition || period === undefined || target > current))
        )) throw Error("The checkpoint contains inconsistent project time breakpoint state.");
        const skip = restored?.remainingSkip ?? originalSkip;
        const accepted = restored?.firstPeriodAccepted;
        this.projectTimes.push({ id, binding, target, period, condition, skip, sampled,
          ...(sampled && period !== undefined && {
            sampledPeriod: { first: target, initialSkip: history?.baseline.initialSkip ?? skip,
              skipped: history?.skipped.map(value => BigInt(value)) ?? [],
              decision: history ? history.decision && { ...history.decision, tick: BigInt(history.decision.tick) }
                : accepted === undefined ? undefined : { tick: checkpointTick, accepted, reads: [] },
            },
          }),
          ...(restored && {
            restoredAt: !partialSlot || restored.beforeSlot ? checkpointTick : undefined,
            hitAt: restored.consumed ? checkpointTick : undefined,
          }),
          beforeSlot: restored?.beforeSlot ?? (timeSlotEntry && target > current && target % this.sampleScale === 0n) });
        if (history) {
          const bound = this.projectTimes.at(-1)!;
          if (BigInt(history.baseline.first) !== target || bound.skip !== history.baseline.initialSkip - history.skipped.length)
            throw Error("The archived project time breakpoint does not match its saved state.");
          bound.hitAt = history.hitAt === undefined ? undefined : BigInt(history.hitAt);
          bound.restoredAt = history.baseline.restoredAt === undefined ? undefined : BigInt(history.baseline.restoredAt);
        }
      }
    }
    const scheduled = await session.scheduleDebugTimes(
      this.projectTimes
        .filter(({ target, period }) => period === undefined && target % this.sampleScale === 0n)
        .map(({ target }) => target / this.sampleScale),
      [...periods],
    );
    if (!scheduled) {
      if (periods.size)
        throw Error("Periodic breakpoints require a paused VCS live session with exact time scheduling.");
      if (this.projectTimes.some(entry => entry.condition && !entry.sampled))
        throw Error("Conditional time breakpoints require a paused VCS live session with exact time scheduling.");
    }
    if (attachSignalPause !== undefined)
      await session.configureSignalChangeBreakpoints(attachSignalPause === "value-change"
        ? signalBreakpoints.map(entry => entry.signal) : []);
    await session.configureSignalConditionSamples(conditionedSignals);
    this.updateBreakpoints();
  }

  private debugCounters() {
    const counters = new Set<Pick<DebugHitCounter, "key" | "checkpoint" | "replayHistory"> & { id: number }>(this.signalBindings);
    for (const bindings of this.sourceBindings.values())
      for (const binding of bindings.values()) counters.add(binding);
    for (const bindings of this.projectSignals.values())
      for (const binding of bindings) counters.add(binding);
    return counters;
  }

  private breakpointKeys() {
    const keys = new Map(this.projectTimes.map(entry => [entry.id, entry.binding] as const));
    for (const counter of this.debugCounters())
      if (counter.key) keys.set(counter.id, counter.key);
    return keys;
  }

  private async saveProjectCheckpoint(directory: string) {
    const projectTimeBreakpoints = this.projectTimes.map(entry => ({
      binding: entry.binding,
      targetFs: String(entry.target),
      remainingSkip: entry.skip,
      consumed: entry.hitAt !== undefined,
      beforeSlot: entry.beforeSlot,
      firstPeriodAccepted: entry.sampledPeriod?.decision?.accepted,
    }));
    const counts = [...this.debugCounters()].flatMap(counter => {
      const checkpoint = counter.checkpoint?.();
      return checkpoint ? [checkpoint] : [];
    });
    const breakpoints = {
      projectTimeBreakpoints: projectTimeBreakpoints.length ? projectTimeBreakpoints : undefined,
      breakpointCounts: counts.length ? Object.fromEntries(counts) : undefined,
    };
    const session = this.requireSession();
    const inStatement = session.status().statementPaused;
    if (!inStatement && !this.persistReplayHistory) return session.saveCheckpoint(directory, false, breakpoints);
    const checkpoint = this.replayCheckpoint;
    if (!checkpoint) throw Error("Enable reverseReplay to save a checkpoint at a statement entry.");
    const statement = inStatement ? session.checkpointStatement() : undefined;
    const target = BigInt(session.committedSnapshot()!.tick);
    const nearest = checkpoint.intermediate.findLast(entry => session.canReplayFromIntermediate(entry.tick, target));
    const operation = new AbortController();
    this.replayOperation = operation;
    let candidate: LiveTraceSession | undefined;
    try {
      if (statement) candidate = await session.replayFrom(replayLocation(nearest, checkpoint.initialPath), target, operation.signal);
      const archive = this.persistReplayHistory
        ? (destination: string) => this.writeCheckpointReplay(destination, session, checkpoint, operation.signal)
        : undefined;
      return await (candidate ?? session).saveCheckpoint(directory, false, breakpoints, statement, archive);
    } finally {
      candidate?.dispose();
      candidate?.disposeWaveHistory();
      this.replayOperation = undefined;
    }
  }

  private async writeCheckpointReplay(destination: string, session: LiveTraceSession,
    checkpoint: NonNullable<LiveDebugAdapter["replayCheckpoint"]>, operation: AbortSignal) {
    const anchor = path.join(destination, "replay-anchor");
    const anchorSha256 = await copyReplayCheckpoint(checkpoint.initialPath, anchor);
    if (this.archivedDebugger && anchorSha256 !== this.archivedDebugger.anchorSha256)
      throw Error("The replay checkpoint anchor differs from its history.");
    const intermediate: ReplayCheckpointIdentity[] = [];
    if (checkpoint.intermediate.length) {
      const directory = path.join(destination, "replay-checkpoints");
      await mkdir(directory, { mode: 0o700 });
      for (const entry of checkpoint.intermediate) {
        operation.throwIfAborted();
        const tick = String(entry.tick);
        const manifestSha256 = await copyReplayCheckpoint(entry.directory, path.join(directory, tick));
        if (entry.archive && manifestSha256 !== entry.archive.manifestSha256)
          throw Error("The archived replay checkpoint manifest differs from its history at tick " + tick + ".");
        intermediate.push({ tick, manifestSha256 });
      }
    }
    const keys = this.breakpointKeys();
    const metadata: ArchivedDebugger = {
      tick: String(checkpoint.tick), committedTick: String(checkpoint.committedTick),
      anchorSha256,
      intermediate: intermediate.length ? intermediate : undefined,
      timeEntry: checkpoint.timeEntry,
      statement: checkpoint.statement,
      counters: Object.fromEntries([...this.debugCounters()].flatMap(counter => {
        const history = counter.replayHistory?.();
        return history && counter.key ? [[counter.key, history]] : [];
      })),
      times: Object.fromEntries(this.projectTimes.map(entry => {
        const periodic = entry.sampledPeriod;
        const decision = periodic?.decision;
        return [entry.binding, {
          baseline: {
            initialSkip: periodic?.initialSkip ?? entry.skip, first: String(entry.target),
            restoredAt: entry.restoredAt?.toString(),
          },
          hitAt: entry.hitAt?.toString(), skipped: periodic?.skipped.map(String) ?? [],
          decision: decision && { ...decision, tick: String(decision.tick) },
        }];
      })),
      hits: this.observedHits.flatMap(({ tick, id, projectIds, ...hit }) => {
        const key = keys.get(id);
        return key ? [{ ...hit, tick: String(tick), key,
          projectKeys: projectIds?.flatMap(id => keys.has(id) ? [keys.get(id)!] : []) }] : [];
      }),
    };
    await session.writeReplayHistory(path.join(destination, replayHistoryFilename), metadata, operation);
  }

  private breakpointCounter(expression: string | undefined, definition?: readonly unknown[]) {
    const session = this.requireSession();
    const binding = definition && session.backend === "harness"
      ? createHash("sha256").update(JSON.stringify(definition)).digest("hex") : undefined;
    const saved = this.restoredBreakpointCounts;
    const snapshot = session.committedSnapshot();
    const status = session.status();
    const baseline = saved && binding && snapshot?.tick === saved.tick &&
      (snapshot === status.snapshot || status.timeSlotPaused ||
        saved.statementOrdinal === status.breakEvent?.ordinal && status.statementPaused)
      ? saved.counts[binding] ?? 0 : 0;
    return debugHitCondition(expression, !!this.replayCheckpoint, baseline, binding,
      binding && !this.configured ? this.archivedDebugger?.counters[binding] : undefined);
  }

  private async bindProjectSourceBreakpoint(session: LiveTraceSession, point: SourceSimulationBreakpoint, id: number) {
    const filename = this.resolveStatementSource(point.file, false);
    const resolved = await realpath(filename).catch(() => filename);
    const label = filename + ":" + point.line;
    if (point.macro) throw Error("Macro-position breakpoints require the VCS UCLI backend at " + label);
    if (point.objectPath || point.objectId)
      throw Error("Object source breakpoints require the VCS UCLI backend at " + label);
    const kinds = session.status().capabilities.statementEventKinds;
    const kind = kinds.includes("assignment-entered") ? "assignment-entered"
      : kinds.includes("assignment-evaluated") ? "assignment-evaluated" : undefined;
    if (!kind) throw Error("The simulator cannot bind a project source breakpoint without assignment events at " + label);

    const mapped = await this.sourceBreakpointSites(session, filename, resolved, false);
    if (mapped.changed) throw Error("RTL source differs from the execution recording at " + label);
    const columns = point.columns?.[0] ? point.columns : undefined;
    const sites = mapped.sites.filter(site => site.line === point.line &&
      (!columns || (site.column >= columns[0] && site.column <= columns[1])));
    if (columns && !sites.length)
      throw Error("No mapped assignment for the requested source columns at " + label);
    if (!sites.length && kind !== "assignment-entered")
      throw Error("No mapped assignment for the project source breakpoint at " + label);
    const values = session.status().snapshot?.values ?? {};
    const shapes = this.sampledShapes(session);
    const interactive = session.status().capabilities.statementPause === "statement-entry";
    const predicates = new Map<string | undefined, DebugCondition>();
    try {
      if (point.condition) {
        for (const site of sites.length ? sites : [undefined]) {
          const location = interactive && site ? this.source?.get(site.id) : undefined;
          predicates.set(site?.id, debugCondition("sv:" + point.condition, values, false,
            location?.localWidths, location?.localShapes, shapes, session.committedSnapshot()));
        }
      }
    } catch (error) {
      throw Error("Cannot bind the project source condition at " + label + ". " + String(error));
    }
    const hitCondition = breakpointHitCondition(point);
    const digest = session.backend === "harness"
      ? await waveformHash(resolved).catch(() => undefined) : undefined;
    const counter = this.breakpointCounter(hitCondition, digest
      ? ["project-source", { ...point, file: this.sourceBreakpointIdentity(resolved) },
        digest, kind, interactive, sites.map(site => site.id).sort()]
      : undefined);
    const binding: DebugBinding = { id, ...counter, matches: (snapshot, event, locals, readMissing) => {
      if (point.instance && event?.instance !== point.instance) return false;
      const predicate = predicates.get(sites.length ? event?.statementId : undefined);
      return (!point.condition || !!predicate?.(snapshot, event, locals, readMissing)) &&
        counter.hit(snapshot.tick, event?.ordinal);
    } };
    const bound = new Map<string, DebugBinding>();
    if (sites.length) {
      for (const site of sites) bound.set(kind + "\0" + site.id, binding);
    } else {
      bound.set(this.siteKey(filename, point.line), binding);
      bound.set(this.siteKey(resolved, point.line), binding);
      this.pendingSites.add(id);
    }
    this.sourceBindings.set("\0project\0" + id, bound);
  }

  private nextProjectTimeStop(snapshot: LiveSnapshot) {
    const after = BigInt(snapshot.tick) * this.sampleScale;
    let next: bigint | undefined;
    for (const { target, hitAt, period, sampledPeriod } of this.projectTimes) {
      if (hitAt !== undefined || sampledPeriod?.decision?.accepted === false || target % this.sampleScale) continue;
      let time = target;
      if (sampledPeriod && after >= sampledPeriod.first) {
        const interval = period!;
        time = sampledPeriod.first + ((after - sampledPeriod.first) / interval + 1n) * interval;
      }
      if (time > after && (next === undefined || time < next)) next = time;
    }
    return next === undefined ? undefined : next / this.sampleScale;
  }

  private dueProjectTimes(snapshot: LiveSnapshot, previous?: LiveSnapshot, beforeSlot = false) {
    const time = BigInt(snapshot.tick) * this.sampleScale;
    const before = previous && BigInt(previous.tick) * this.sampleScale;
    return this.projectTimes.filter(entry => {
      const { target, hitAt, period, sampled, sampledPeriod } = entry;
      if (entry.beforeSlot !== beforeSlot || hitAt !== undefined || entry.restoredAt === BigInt(snapshot.tick)) return false;
      if (sampledPeriod) {
        if (time < sampledPeriod.first || sampledPeriod.decision?.accepted === false) return false;
        if (entry.condition && !sampledPeriod.decision) return true;
        return (time - sampledPeriod.first) % period! === 0n;
      }
      return period !== undefined || sampled || beforeSlot ? time === target :
        time >= target && (before === undefined || before <= target);
    });
  }

  private settleProjectTime(entry: ProjectTimeBreakpoint, snapshot: LiveSnapshot, matched: boolean,
    reads: CollectionReadEvidence[] = []) {
    if (entry.sampledPeriod) {
      const periodic = entry.sampledPeriod;
      const tick = BigInt(snapshot.tick);
      if (entry.condition && !periodic.decision) periodic.decision = { tick, accepted: matched, reads };
      if (!matched) return;
      if (entry.skip > 0) {
        periodic.skipped.push(tick);
        entry.skip--;
        return;
      }
      this.recordProjectHit(snapshot.tick, entry.id, reads);
      return entry.id;
    }
    if (!matched) {
      entry.hitAt = BigInt(snapshot.tick);
      if (entry.period !== undefined && !this.projectTimes.some(other =>
          other.period === entry.period && other.hitAt === undefined))
        this.session?.removePeriodicDebugTime(entry.period / this.sampleScale);
      return;
    }
    if (entry.period !== undefined) entry.target += entry.period;
    else entry.hitAt = BigInt(snapshot.tick);
    if (entry.period !== undefined) entry.condition = undefined;
    if (entry.skip) {
      if (entry.period !== undefined) entry.skip--;
      return;
    }
    this.recordProjectHit(snapshot.tick, entry.id, reads);
    return entry.id;
  }

  private async projectTimeSample(snapshot: LiveSnapshot, previous?: LiveSnapshot,
    query?: QueryCollectionElement, beforeSlot = false) {
    let hit: number | undefined;
    for (const entry of this.dueProjectTimes(snapshot, previous, beforeSlot)) {
      const sample = entry.sampled ? snapshot : previous ?? snapshot;
      const condition = entry.sampledPeriod?.decision ? undefined : entry.condition;
      if (condition && entry.sampledPeriod && BigInt(snapshot.tick) * this.sampleScale !== entry.sampledPeriod.first) {
        this.event("output", { category: "stderr",
          output: "The first period of time breakpoint " + entry.id + " has no matching sample.\n" });
        this.settleProjectTime(entry, snapshot, false);
        continue;
      }
      const result = condition && entry.sampled && query
        ? await evaluateWithCollectionReads(read => condition(sample, undefined, undefined, read), query)
        : { value: !condition || condition(sample), reads: [] };
      const match = this.settleProjectTime(entry, snapshot, result.value, result.reads);
      hit ??= match;
    }
    return hit;
  }

  private async projectSample(snapshot: LiveSnapshot, previous?: LiveSnapshot, query?: QueryCollectionElement) {
    let hit = await this.projectTimeSample(snapshot, previous, query);
    for (const [signal, bindings] of this.projectSignals) {
      const value = Object.hasOwn(snapshot.values, signal)
        ? snapshot.values[signal]?.toLowerCase()
        : undefined;
      if (value === undefined) continue;
      for (const binding of bindings) {
        const after = this.breakpointValue(value, binding.bitOffset, binding.bitWidth);
        if (!binding.ordered && breakpointEdgeMatches(binding.edge, binding.value, after)) {
          const condition = binding.condition;
          const result = condition && query
            ? await evaluateWithCollectionReads(read => condition(snapshot, undefined, undefined, read), query)
            : { value: !condition || condition(snapshot), reads: [] };
          if (result.value && binding.hit(snapshot.tick)) {
            this.recordProjectHit(snapshot.tick, binding.id, result.reads);
            hit ??= binding.id;
          }
        }
        binding.value = after;
      }
    }
    return hit;
  }

  private resolveStatementSource(filename: string, recorded = true) {
    const session = this.session;
    if (path.isAbsolute(filename)) {
      const original = session?.sourceWorkingDirectory;
      return recorded && original
        ? relocateLivePath(filename, original, session.runtimeInputs().workingDirectory)
        : path.normalize(filename);
    }
    const cached = this.resolvedSources.get(filename);
    if (cached) return cached;
    const cwd =
      session?.runtimeInputs().workingDirectory ?? this.host.root;
    const runtime = path.resolve(cwd, filename);
    const executable =
      this.executableDirectory &&
      path.resolve(this.executableDirectory, filename);
    const result = this.sourceDirectory
      ? path.resolve(this.sourceDirectory, filename)
      : existsSync(runtime) || !executable || !existsSync(executable)
        ? runtime
        : executable;
    this.resolvedSources.set(filename, result);
    return result;
  }

  private sourceBreakpointIdentity(filename: string) {
    const session = this.session;
    return session?.sourceWorkingDirectory
      ? relocateLivePath(filename, session.runtimeInputs().workingDirectory, session.sourceWorkingDirectory)
      : filename;
  }

  private evaluateBreakpoint(
    binding: DebugBinding,
    snapshot: LiveSnapshot,
    event?: ExecutionEvent,
    locals?: Record<string, string>,
    readMissing?: ReadMissing,
  ) {
    if (!binding.matches(snapshot, event, locals, readMissing)) return undefined;
    if (binding.logMessage === undefined) return binding.id;
    const output = binding.logMessage.replace(
      /\{([^{}]+)\}/g,
      (placeholder, key) => {
        if (key === "$tick") return snapshot.tick;
        if (key === "$instance") return event?.instance ?? "unavailable";
        return locals?.[key] ?? snapshot.values[key] ?? placeholder;
      },
    );
    this.event("output", { category: "console", output: output + "\n" });
    return undefined;
  }

  private async evaluateQueriedBreakpoints(bindings: Iterable<DebugBinding>, snapshot: LiveSnapshot,
    query: QueryCollectionElement, event?: ExecutionEvent, locals?: Record<string, string>) {
    this.collectionHit = undefined;
    let hit: number | undefined;
    for (const binding of bindings) {
      const { value, reads } = await evaluateWithCollectionReads(
        readMissing => this.evaluateBreakpoint(binding, snapshot, event, locals, readMissing), query);
      if (hit === undefined && value !== undefined && reads.length)
        this.collectionHit = { tick: snapshot.tick, id: value, reads };
      hit ??= value;
    }
    return hit;
  }

  private siteKey(filename: string, line: number, column?: number) {
    return "site\0" + filename + "\0" + line + (column === undefined ? "" : "\0" + column);
  }

  private async sourceBreakpointSites(session: LiveTraceSession, filename: string, resolved: string, sourceModified: unknown) {
    const sites: { id: string; line: number; column: number }[] = [];
    let changed = sourceModified === true;
    if (changed || !this.source) return { sites, changed };
    const interactive = session.status().capabilities.statementPause === "statement-entry";
    let sha: string | undefined;
    for (const [id, statement] of this.source) {
      if (statement.file !== filename && statement.file !== resolved) continue;
      if (interactive && session.hasCompiledWriteProbe(id) === false) continue;
      if (statement.sha256) {
        sha ??= await waveformHash(resolved).catch(() => "");
        if (sha !== statement.sha256) {
          changed = true;
          continue;
        }
      }
      sites.push({ id, line: statement.line, column: statement.column });
    }
    return { sites, changed };
  }

  private async breakpointLocations(args: Record<string, unknown>) {
    const session = this.session;
    const source = args.source as { path?: unknown } | undefined;
    const { line, column, endLine = line, endColumn } = args;
    const breakpoints: { line: number; column: number }[] = [];
    if (!session?.status().capabilities.statementEventKinds.length ||
        typeof source?.path !== "string" || !source.path ||
        typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 ||
        typeof endLine !== "number" || !Number.isSafeInteger(endLine) || endLine < line ||
        (column !== undefined && (typeof column !== "number" || !Number.isSafeInteger(column) || column < 1)) ||
        (endColumn !== undefined && (typeof endColumn !== "number" || !Number.isSafeInteger(endColumn) || endColumn < 1)))
      return { breakpoints };
    const filename = path.resolve(source.path);
    const resolved = await realpath(filename).catch(() => filename);
    const { sites, changed } = await this.sourceBreakpointSites(session, filename, resolved, args.sourceModified);
    if (changed) return { breakpoints };
    const firstColumn = typeof column === "number" ? column : 1;
    const lastColumn = typeof endColumn === "number" ? endColumn : Number.MAX_SAFE_INTEGER;
    const seen = new Set<string>();
    for (const site of sites) {
      if (site.line < line || site.line > endLine ||
          (site.line === line && site.column < firstColumn) ||
          (site.line === endLine && site.column > lastColumn))
        continue;
      const key = site.line + ":" + site.column;
      if (seen.has(key)) continue;
      seen.add(key);
      breakpoints.push({ line: site.line, column: site.column });
    }
    breakpoints.sort((a, b) => a.line - b.line || a.column - b.column);
    return { breakpoints };
  }

  private async setSourceBreakpoints(args: Record<string, unknown>) {
    const session = this.requireSession();
    const source = args.source as { path?: string } | undefined;
    const filename = source?.path && path.resolve(source.path);
    const requested = (args.breakpoints ?? []) as {
      line: number;
      column?: number;
      condition?: string;
      hitCondition?: string;
      logMessage?: string;
    }[];
    if (!filename || !Array.isArray(requested)) return { breakpoints: [] };
    const revision = ++this.breakpointRevision;
    this.sourceRevisions.set(filename, revision);
    const resolved = await realpath(filename).catch(() => filename);
    const kinds = session.status().capabilities.statementEventKinds;
    const interactive = session.status().capabilities.statementPause === "statement-entry";
    const kind = kinds.includes("assignment-entered")
      ? "assignment-entered"
      : kinds.includes("assignment-evaluated")
        ? "assignment-evaluated"
        : undefined;
    const mapped = await this.sourceBreakpointSites(session, filename, resolved, args.sourceModified);
    const digest = session.backend === "harness" && requested.length > 0 && !mapped.changed
      ? await waveformHash(resolved).catch(() => undefined) : undefined;
    const byLine = new Map<number, typeof mapped.sites>();
    for (const site of mapped.sites) {
      const sites = byLine.get(site.line) ?? [];
      sites.push(site);
      byLine.set(site.line, sites);
    }
    const bound = new Map<string, DebugBinding>();
    const pending: number[] = [];
    const values = session.status().snapshot?.values ?? {};
    const sampleShapes = this.sampledShapes(session);
    const breakpoints = requested.map(
      ({ line, column, condition, hitCondition, logMessage }): Binding => {
        const id = ++this.nextBreakpoint;
        const lineSites = byLine.get(line);
        const sites = lineSites?.filter(site => column === undefined || site.column === column)
          .map(site => site.id);
        const unverified = (message: string) => ({
          id,
          verified: false,
          line,
          column,
          message,
        });
        if (!Number.isSafeInteger(line) || line < 1 ||
            (column !== undefined && (!Number.isSafeInteger(column) || column < 1)))
          return unverified("Choose a positive source line and column.");
        if (mapped.changed)
          return unverified("RTL source differs from the execution recording.");
        if (column !== undefined && lineSites?.length && !sites?.length)
          return unverified("No recorded assignment starts at this column.");
        let binding: DebugBinding;
        try {
          const compile = (site?: string): DebugCondition => {
            const location = interactive && site ? this.source?.get(site) : undefined;
            return condition
              ? debugCondition(condition, values, true, location?.localWidths, location?.localShapes, sampleShapes, session.committedSnapshot())
              : () => true;
          };
          const predicates = sites?.length
            ? new Map(sites.map(site => [site, compile(site)] as const))
            : undefined;
          const fallback = predicates ? undefined : compile();
          const counter = this.breakpointCounter(hitCondition, digest
            ? ["source", this.sourceBreakpointIdentity(resolved), digest, kind, interactive,
              sites?.toSorted(), line, column, condition, hitCondition, logMessage]
            : undefined);
          binding = { id, logMessage, ...counter,
            matches: (snapshot, event, locals, readMissing) => {
              const predicate = predicates ? predicates.get(event?.statementId ?? "") : fallback;
              return !!predicate?.(snapshot, event, locals, readMissing) && counter.hit(snapshot.tick, event?.ordinal);
            } };
        } catch (error) {
          return unverified(String(error));
        }
        if (!kind)
          return unverified(
            "This simulation has no assignment-entry or evaluation events.",
          );
        if (sites?.length) {
          for (const site of sites)
            bound.set(kind + "\0" + site + (column === undefined ? "" : "\0column"), binding);
          return {
            id,
            verified: true,
            line,
            column,
            message: interactive
              ? "Conditions use statement-entry samples." : "Conditions use end-of-tick samples.",
          };
        }
        if (
          kind === "assignment-entered" &&
          Number.isSafeInteger(line) &&
          line > 0
        ) {
          bound.set(this.siteKey(filename, line, column), binding);
          bound.set(this.siteKey(resolved, line, column), binding);
          pending.push(id);
          return unverified(
            "Waiting to observe this source line in the simulator.",
          );
        }
        return unverified(
          this.source
            ? "No recorded assignment on this line."
            : "Set executionLog to a matching Wave Workbench execution recording.",
        );
      },
    );
    if (!this.disposed && this.sourceRevisions.get(filename) === revision) {
      for (const binding of this.sourceBindings.get(filename)?.values() ?? [])
        this.pendingSites.delete(binding.id);
      for (const id of pending) this.pendingSites.add(id);
      if (bound.size) this.sourceBindings.set(filename, bound);
      else this.sourceBindings.delete(filename);
      this.updateBreakpoints();
    }
    return { breakpoints };
  }

  private setSignalBreakpoints(args: Record<string, unknown>) {
    const session = this.requireSession();
    const values = session.status().snapshot?.values ?? {};
    const sampleShapes = this.sampledShapes(session);
    const requested = (args.breakpoints ?? []) as {
      name: string;
      condition?: string;
      hitCondition?: string;
    }[];
    this.signalBindings = [];
    const breakpoints = requested.map(
      ({ name, condition, hitCondition }): Binding => {
        const id = ++this.nextBreakpoint;
        try {
          const predicate = debugCondition(name, values, false, undefined, undefined, sampleShapes, session.committedSnapshot());
          const extra = condition
            ? debugCondition(condition, values, false, undefined, undefined, sampleShapes, session.committedSnapshot())
            : () => true;
          const counter = this.breakpointCounter(hitCondition, ["function", name, condition, hitCondition]);
          this.signalBindings.push({
            id,
            ...counter,
            matches: (snapshot, event, locals, readMissing) =>
              predicate(snapshot, event, locals, readMissing) && extra(snapshot, event, locals, readMissing)
                && counter.hit(snapshot.tick),
          });
          return {
            id,
            verified: true,
            message: this.breakpointCollectionReads ? "Evaluated at slot end with live collection queries."
              : "Evaluated on end-of-tick samples.",
          };
        } catch (error) {
          return { id, verified: false, message: String(error) };
        }
      },
    );
    this.updateBreakpoints();
    return { breakpoints };
  }

  private stack(args: Record<string, unknown>) {
    const { snapshot, breakEvent, events, callStack, frameLocals } = this.requireSession().status();
    const event =
      breakEvent ??
      events.findLast(
        (entry) =>
          entry.tick === snapshot?.tick &&
          (entry.statementSite || this.source?.has(entry.statementId)),
      );
    const site = this.location(event);
    const frames = [
        {
          id: this.firstFrameId,
          name:
            (frameLocals?.routine ?? callStack?.at(-1)?.callee ?? event?.instance ?? "RTL simulation") +
            " · tick " +
            (snapshot?.tick ?? "—"),
          line: site?.line ?? 0,
          column: site?.column ?? 0,
          ...(site
            ? { source: { name: path.basename(site.file), path: site.file } }
            : {}),
        },
        ...(callStack ?? []).toReversed().map((call, index) => {
          const file = this.resolveStatementSource(call.file);
          return {
            id: this.firstFrameId + index + 1, name: call.caller, line: call.line, column: call.column,
            source: { name: path.basename(file), path: file },
          };
        }),
    ];
    const start = typeof args.startFrame === "number" && Number.isSafeInteger(args.startFrame) && args.startFrame >= 0
      ? args.startFrame : 0;
    const levels = typeof args.levels === "number" && Number.isSafeInteger(args.levels) && args.levels > 0
      ? args.levels : frames.length;
    return {
      stackFrames: frames.slice(start, start + levels),
      totalFrames: frames.length,
    };
  }

  private location(event?: ExecutionEvent) {
    if (!event) return;
    const position = this.source?.get(event.statementId);
    if (position) return position;
    if (event.statementSite)
      return {
        ...event.statementSite,
        file: this.resolveStatementSource(event.statementSite.file),
        column: event.statementSite.column ?? 1,
      };
  }

  private async sourceReplayTarget(current: LiveTraceSession, args: Record<string, unknown>) {
    const { line, column, instance } = args;
    if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 ||
        (column !== undefined && (typeof column !== "number" || !Number.isSafeInteger(column) || column < 1)) ||
        (instance !== undefined && (typeof instance !== "string" || !instance)))
      throw Error("Choose a source line with an optional statement column and instance.");
    const filename = this.resolve(args.path, "Source file");
    const canonical = await realpath(filename);
    const hash = await waveformHash(canonical);
    const sites = new Set<string>();
    let found = false;
    for (const [id, site] of this.source ?? []) {
      if ((path.normalize(site.file) === filename || path.normalize(site.file) === canonical) &&
          site.line === line && (column === undefined || column === site.column)) {
        found = true;
        if (site.sha256 === hash) sites.add(id);
      }
    }
    if (!sites.size)
      throw Error(found ? "The source file differs from the execution map or lacks a recorded digest."
        : "Set executionLog to a matching recording with a statement at this source location.");
    const event = current.previousSourceEvent(entry =>
      (entry.kind === "assignment-evaluated" || entry.kind === "assignment-entered") &&
      entry.statementId !== undefined && sites.has(entry.statementId) &&
      (instance === undefined || entry.instance === instance));
    const source = this.source!.get(event.statementId!)!;
    return { event, canonical, hash, source: { path: source.file, line: source.line, column: source.column } };
  }

  private async previousStatementTarget(current: LiveTraceSession) {
    if (this.clock || !this.source || current.status().capabilities.statementPause !== "statement-entry")
      return undefined;
    const event = current.previousStatement();
    if (!event) return undefined;
    return this.statementReplayTarget(event);
  }

  private async statementReplayTarget(event: ExecutionEvent) {
    const site = event.statementId && this.source?.get(event.statementId);
    if (!site?.sha256) throw Error("The previous assignment needs a source location and digest in executionLog.");
    const canonical = await realpath(site.file);
    const hash = await waveformHash(canonical);
    if (hash !== site.sha256) throw Error("The source file differs from the execution map.");
    return { event, canonical, hash, source: { path: site.file, line: site.line, column: site.column } };
  }

  private async reverse(request: Request, args: Record<string, unknown>) {
    const checkpoint = this.replayCheckpoint;
    const replace = this.host.replace;
    if (!checkpoint || !replace) throw Error("Enable reverseReplay in the harness launch configuration.");
    if (this.replayOperation) throw Error("A reverse replay is already in progress.");
    const current = this.requireSession();
    const snapshot = current.status().snapshot!;
    const tick = BigInt(snapshot.tick);
    const scale = femtosecondsPerTick(snapshot.scale);
    const operation = new AbortController();
    this.replayOperation = operation;
    let candidate: LiveTraceSession | undefined;
    try {
      let target: bigint;
      let reason = "step";
      let hitId: number | undefined;
      let collectionReads: CollectionReadEvidence[] | undefined;
      let projectIds: number[] | undefined;
      let timeEntry: LiveSnapshot | undefined;
      let source = request.command === "waveReverseToSource"
        ? await this.sourceReplayTarget(current, args)
        : request.command === "stepBack" ? await this.previousStatementTarget(current) : undefined;
      if (source) {
        target = BigInt(source.event.tick);
        if (request.command !== "stepBack") reason = "goto";
      } else if (request.command === "waveReverseToTime") {
        if (typeof args.timeFs !== "string" || !/^\d{1,40}$/.test(args.timeFs))
          throw Error("Enter an absolute simulation time in femtoseconds.");
        const time = BigInt(args.timeFs);
        if (time % scale) throw Error("The requested time is between simulation ticks.");
        target = time / scale;
        reason = "goto";
      } else if (request.command === "waveReverseToSignal") {
        const { signal, edge = "change", bitOffset } = args;
        if (typeof signal !== "string" ||
            (edge !== "change" && edge !== "rising" && edge !== "falling") ||
            (bitOffset !== undefined && (typeof bitOffset !== "number" ||
              !Number.isSafeInteger(bitOffset) || bitOffset < 0)))
          throw Error("Choose a sampled signal and transition.");
        target = await current.previousSample(operation.signal, {
          signal, edge, bitOffset: typeof bitOffset === "number" ? bitOffset : undefined,
        });
        reason = "pause";
      } else if (request.command === "reverseContinue") {
        const enabled = new Set([
          ...this.signalBindings.map(binding => binding.id),
          ...[...this.sourceBindings.values()].flatMap(bindings => [...bindings.values()].map(binding => binding.id)),
          ...this.projectTimes.map(binding => binding.id),
          ...[...this.projectSignals.values()].flatMap(bindings => bindings.map(binding => binding.id)),
        ]);
        const status = current.status();
        const cursor = status.statementPaused ? status.breakEvent?.ordinal : undefined;
        const hit = this.observedHits.findLast(entry => enabled.has(entry.id) &&
          (entry.tick < tick || (entry.tick === tick && !status.timeSlotPaused &&
            (entry.timeEntry !== undefined || (entry.statement !== undefined &&
              (cursor === undefined || entry.statement.ordinal < cursor))))));
        if (hit?.statement) source = await this.statementReplayTarget(hit.statement);
        target = hit?.tick ?? checkpoint.tick;
        hitId = hit?.id;
        collectionReads = hit?.collectionReads;
        projectIds = hit?.projectIds;
        timeEntry = hit?.timeEntry;
        reason = "pause";
      } else {
        target = await current.previousSample(operation.signal, this.clock
          ? { signal: this.clock, edge: "rising", binaryClock: true }
          : undefined);
        if ((checkpoint.timeEntry || checkpoint.statement) && !this.clock && target === checkpoint.committedTick)
          target = checkpoint.tick;
      }
      if (checkpoint.timeEntry && !source && !hitId && target === checkpoint.tick)
        timeEntry = checkpoint.timeEntry;
      if (target < checkpoint.tick)
        throw Error("The requested time is before the replay checkpoint.");
      if (current.status().snapshot !== snapshot)
        throw Error("The simulation moved while selecting the replay target.");
      const statement = source?.event.kind === "assignment-entered" &&
        current.status().capabilities.statementPause === "statement-entry" ? source.event
          : !source && !hitId && target === checkpoint.tick ? checkpoint.statement : undefined;
      if (checkpoint.statement && target === checkpoint.tick &&
          (timeEntry || (statement && statement.ordinal < checkpoint.statement.ordinal)))
        throw Error("The requested statement is before the replay checkpoint.");
      const status = current.status();
      if (statement && status.statementPaused && status.breakEvent?.ordinal === statement.ordinal)
        throw Error("Choose a statement earlier than the paused simulation.");
      const sourceReply = source && {
        source: source.source, eventOrdinal: source.event.ordinal,
        pauseTiming: statement ? "statement-entry" : "end-of-slot",
      };
      if (source && target === tick && !statement) {
        current.selectSourceReplayEvent(source.event);
        this.stopReason = reason;
        this.respond(request, { tick: snapshot.tick, timeFs: String(target * scale), ...sourceReply });
        this.onStop();
        return;
      }
      const earlierReads = new Map<string, CollectionReadEvidence[]>();
      const entryReads = new Map<string, CollectionReadEvidence[]>();
      let earliest = collectionReads?.length ? target : undefined;
      if (timeEntry || statement) earliest = target;
      const committedTarget = statement || timeEntry ? target - 1n : target;
      for (const entry of this.projectTimes) {
        const decision = entry.sampledPeriod?.decision;
        if (!decision?.reads.length || decision.tick > (entry.beforeSlot ? target : committedTarget)) continue;
        const tick = String(decision.tick);
        const reads = entry.beforeSlot ? entryReads : earlierReads;
        reads.set(tick, [...reads.get(tick) ?? [], ...decision.reads]);
        if (earliest === undefined || decision.tick < earliest) earliest = decision.tick;
      }
      const nearest = checkpoint.intermediate.findLast(entry => (earliest === undefined || entry.tick < earliest) &&
        current.canReplayFromIntermediate(entry.tick, target));
      candidate = await current.replayFrom(replayLocation(nearest, checkpoint.initialPath),
        target, operation.signal, statement, collectionReads, earlierReads, { target: timeEntry, reads: entryReads });
      if (source) {
        if (await waveformHash(source.canonical) !== source.hash)
          throw Error("The source file changed during replay.");
        if (!statement) {
          const events = candidate.sourceSlot(source.event.tick);
          if (!isDeepStrictEqual(current.sourceSlot(source.event.tick), events))
            throw Error("Source replay diverged from the recorded statement sequence.");
          candidate.selectSourceReplayEvent(events.find(entry => entry.ordinal === source.event.ordinal)!);
        }
      }
      if (this.disposed || this.session !== current || operation.signal.aborted ||
          current.status().state !== "paused" || current.status().snapshot !== snapshot)
        throw Error("The debugger changed during reverse replay.");
      const restored = candidate.status().snapshot!;
      const committed = candidate.committedSnapshot()!;
      const committedTick = BigInt(committed.tick);
      this.detachStop?.();
      try {
        replace(current, candidate);
        candidate.enableNewExchanges();
      } catch (error) {
        this.detachStop = current.onStop(() => this.onStop());
        throw error;
      }
      this.session = candidate;
      this.detachStop = candidate.onStop(() => this.onStop());
      candidate = undefined;
      current.dispose();
      current.disposeWaveHistory();
      for (const binding of this.signalBindings) binding.rewind?.(committedTick);
      for (const entries of this.sourceBindings.values())
        for (const binding of new Set(entries.values())) binding.rewind?.(target, statement?.ordinal);
      for (const entry of this.projectTimes) {
        const through = entry.beforeSlot && (statement || timeEntry) ? target : committedTick;
        if (entry.hitAt !== undefined && entry.hitAt > through) entry.hitAt = undefined;
        const periodic = entry.sampledPeriod;
        if (!periodic) continue;
        if (periodic.decision && periodic.decision.tick > through) periodic.decision = undefined;
        while (periodic.skipped.length && periodic.skipped.at(-1)! > through) periodic.skipped.pop();
        entry.skip = periodic.initialSkip - periodic.skipped.length;
      }
      for (const [signal, bindings] of this.projectSignals)
        for (const binding of bindings) {
          binding.value = this.breakpointValue(committed.values[signal].toLowerCase(), binding.bitOffset, binding.bitWidth);
          binding.rewind?.(committedTick);
        }
      this.projectEventSample = undefined;
      while (this.observedHits.length) {
        const hit = this.observedHits.at(-1)!;
        if (hit.tick <= committedTick || (hit.tick === target &&
            ((hit.timeEntry && (timeEntry || statement)) ||
              (statement && hit.statement && hit.statement.ordinal <= statement.ordinal)))) break;
        this.observedHits.pop();
      }
      checkpoint.slots = 0;
      while (checkpoint.intermediate.length && checkpoint.intermediate.at(-1)!.tick > committedTick) {
        const expired = checkpoint.intermediate.pop()!;
        if (!expired.archive) void rm(expired.directory, { recursive: true, force: true }).catch(() => undefined);
      }
      this.updateBreakpoints();
      this.stopReason = reason;
      this.entryBreakpoint = hitId;
      this.projectHits = projectIds ? { tick: restored.tick, ids: new Set(projectIds), reads: collectionReads ?? [] } : undefined;
      this.respond(request, { tick: restored.tick, timeFs: String(target * scale),
        checkpointTick: String(nearest?.tick ?? checkpoint.committedTick), ...sourceReply });
      this.onStop();
    } finally {
      this.replayOperation = undefined;
      candidate?.dispose();
      candidate?.disposeWaveHistory();
    }
  }

  private editableValue(status: ReturnType<LiveTraceSession["status"]>, name: string, scope: "local" | "signal") {
    if (status.state !== "paused" || status.sourceReplay) return false;
    if (scope === "local") return status.statementPaused && !!status.frameLocals?.editable?.includes(name);
    return status.signalEditPaused && status.capabilities.depositSignals.includes(name) &&
      !status.capabilities.forcedSignals.includes(name);
  }

  private checkFrame(frameId: unknown) {
    // Frame 1 remains a read alias for clients that used the original top frame ID.
    if (frameId === undefined || frameId === 1) return;
    if (typeof frameId !== "number" || !Number.isInteger(frameId) ||
        frameId < this.firstFrameId || frameId > this.lastFrameId)
      throw Error("Reselect a frame at the current pause.");
  }

  private async setValue(request: Request, scopeBase: number) {
    const args = request.arguments ?? {};
    const session = this.requireSession();
    const status = session.status();
    if (scopeBase !== this.variableScopeBase || status.state !== "paused")
      throw Error("The simulation moved. Reselect the variable at the current pause.");
    const expression = request.command === "setExpression";
    const target = expression ? args.expression : args.name;
    if (typeof target !== "string" || typeof args.value !== "string")
      throw Error("Select an editable variable and enter its binary value.");
    const name = target.trim();
    const watched = this.editableWatches.get(name);
    const scope = expression
      ? (args.frameId === this.firstFrameId || args.frameId === undefined && watched === "signal" ? watched : undefined)
      : args.variablesReference === scopeBase + 3 ? "local"
      : args.variablesReference === scopeBase + 1 ? "signal" : undefined;
    if (!scope || !status.snapshot || !this.editableValue(status, name, scope))
      throw Error("Reselect an editable Verilator variable at the current pause.");
    const value = args.value.trim();
    const { signalEditCount } = status.capabilities;
    const ordinal = status.statementPaused ? status.breakEvent?.ordinal : undefined;
    const result = scope === "local"
      ? (await session.depositLocal(name, value, status.frameLocals!.routine, ordinal,
          status.snapshot.tick, signalEditCount)).value
      : (await session.editSignalWithTarget("deposit", name, value, status.snapshot.tick, signalEditCount,
          undefined, ordinal)).snapshot.values[name];
    this.event("invalidated", { areas: ["variables"] });
    this.respond(request, { value: result, variablesReference: 0 });
  }

  private async handle(request: Request) {
    const args = request.arguments ?? {};
    const scopeBase = this.variableScopeBase;
    try {
      for (let pending = this.session?.waitForCollectionRead(); pending; pending = this.session?.waitForCollectionRead())
        await pending.catch(() => undefined);
      if (this.native && !["initialize", "launch", "attach", "disconnect", "terminate"].includes(request.command)) {
        if (this.ended) throw Error("The VCS simulation has ended.");
        if (request.command === "configurationDone") {
          this.respond(request);
          await this.native.request(request.command, args);
          this.native.configurationComplete();
        } else {
          this.respond(request, await this.native.request(request.command, args));
        }
        return;
      }
      if (this.replayOperation && ["continue", "next", "stepIn", "waveSaveCheckpoint", "waveExportLiveOutput",
        "waveScheduleLiveSignalEdit", "waveCancelLiveSignalPlan", "waveDepositLiveLocal", "waveDepositSignal",
        "waveEditLiveSignal", "setVariable", "setExpression", "setBreakpoints", "setFunctionBreakpoints"].includes(request.command))
        throw Error("Wait for reverse replay to finish.");
      switch (request.command) {
        case "initialize":
          this.respond(request, {
            supportsConfigurationDoneRequest: true,
            supportsBreakpointLocationsRequest: true,
            supportsFunctionBreakpoints: true,
            supportsConditionalBreakpoints: true,
            supportsHitConditionalBreakpoints: true,
            supportsLogPoints: true,
            supportsEvaluateForHovers: true,
            supportTerminateDebuggee: true,
          });
          return;
        case "launch":
        case "attach":
          await this.connect(request);
          return;
        case "configurationDone":
          await this.configure(request);
          return;
        case "setExceptionBreakpoints":
          this.respond(request, { breakpoints: [] });
          return;
        case "setBreakpoints":
          this.respond(request, await this.setSourceBreakpoints(args));
          return;
        case "breakpointLocations":
          this.respond(request, await this.breakpointLocations(args));
          return;
        case "setFunctionBreakpoints":
          this.respond(request, this.setSignalBreakpoints(args));
          return;
        case "threads":
          this.respond(request, {
            threads:
              this.session && !this.ended
                ? [{ id: 1, name: "RTL simulation" }]
                : [],
          });
          return;
        case "stackTrace":
          this.respond(request, this.stack(args));
          return;
        case "setVariable":
        case "setExpression":
          await this.setValue(request, scopeBase);
          return;
        case "scopes":
          this.checkFrame(args.frameId);
          this.respond(request, {
            scopes: [
              ...((args.frameId === this.firstFrameId || args.frameId === 1) && this.requireSession().status().frameLocals
                ? [{ name: "Locals", presentationHint: "locals", variablesReference: this.variableScopeBase + 3, expensive: false }]
                : []),
              { name: "Signals", variablesReference: this.variableScopeBase + 1, expensive: false },
              { name: "Simulation", variablesReference: this.variableScopeBase + 2, expensive: false },
            ],
          });
          return;
        case "variables": {
          const status = this.requireSession().status();
          const { snapshot, frameLocals } = status;
          const reference = Number(args.variablesReference);
          const scope = reference >= 1 && reference <= 3 ? reference : reference - this.variableScopeBase;
          const values =
            scope === 3
              ? frameLocals?.values
              : scope === 1
              ? snapshot?.values
              : scope === 2 && snapshot
                ? { tick: snapshot.tick, scale: snapshot.scale }
                : {};
          this.respond(request, {
            variables: Object.entries(values ?? {}).map(([name, value]) => {
              const deposit = scope === 1 && snapshot?.depositSignals?.includes(name) &&
                liveDepositElementPresent(snapshot, name);
              const force = scope === 1 && snapshot?.forceSignals?.includes(name);
              const editableLocal = scope === 3 && frameLocals?.editable?.includes(name);
              return {
                name,
                value,
                ...(scope === 3 || deposit || force ? { evaluateName: name } : {}),
                ...(!(scope === 1 && this.editableValue(status, name, "signal") ||
                  scope === 3 && this.editableValue(status, name, "local")) && { presentationHint: { attributes: ["readOnly"] } }),
                ...(deposit || force ? { __vscodeVariableMenuContext: deposit && force
                  ? "waveWorkbenchEditSignal" : deposit ? "waveWorkbenchDepositSignal" : "waveWorkbenchForceSignal" } : {}),
                ...(editableLocal ? { __vscodeVariableMenuContext: "waveWorkbenchEditableLocal" } : {}),
                variablesReference: 0,
              };
            }),
          });
          return;
        }
        case "evaluate": {
          const session = this.requireSession();
          this.checkFrame(args.frameId);
          const status = session.status();
          const { snapshot, frameLocals } = status;
          const name = String(args.expression ?? "").trim();
          const watch = args.context === "watch" && scopeBase === this.variableScopeBase &&
            (args.frameId === undefined || args.frameId === this.firstFrameId);
          if (watch) this.editableWatches.delete(name);
          const frame = args.frameId === undefined || args.frameId === this.firstFrameId || args.frameId === 1
            ? frameLocals : undefined;
          const local = frame && Object.hasOwn(frame.values, name) ? frame.values[name] : undefined;
          if (snapshot && name.startsWith("sv:")) {
            if (name.length > 4096) throw Error("Watch expression is too long.");
            const widths = frame && Object.fromEntries(Object.entries(frame.values).map(([signal, bits]) => [signal, bits.length]));
            const evaluate = bindSystemVerilogExpression(name.slice(3), snapshot.values, widths, frame?.shapes,
              this.sampledShapes(session, snapshot), snapshot);
            const evaluation = snapshot.collectionReads && session.status().state === "paused"
              ? await evaluateWithCollectionReads(readMissing => evaluate(snapshot, frame?.values, readMissing),
                (path, width) => session.readCollectionElement(snapshot, path, width))
              : { value: evaluate(snapshot, frame?.values), reads: [] };
            if (evaluation.reads.length) {
              const current = session.status();
              if (current.state !== "paused" || current.snapshot !== snapshot)
                throw Error("The simulation moved while reading the collection. Evaluate at the new pause.");
            }
            if (evaluation.value === undefined) throw Error("SystemVerilog expression is unavailable at this pause.");
            this.respond(request, { result: evaluation.value, variablesReference: 0 });
            return;
          }
          const strings = snapshot?.stringKeySamples;
          const carrier = strings && Object.hasOwn(strings, name) ? strings[name] : undefined;
          const string = carrier === undefined ? undefined : typeof carrier === "string"
            ? decodeLiveStringSample(snapshot?.values[carrier])
            : decodeLiveStringSample(snapshot?.values[carrier.signal], carrier.encoding);
          const displayedString = string === undefined ? undefined : typeof carrier === "object"
            ? canonicalStringKey(string) : JSON.stringify(string);
          const result =
            local ?? displayedString ?? (name === "$tick"
              ? snapshot?.tick
              : Object.hasOwn(snapshot?.values ?? {}, name)
                ? snapshot!.values[name]
                : undefined);
          if (result === undefined)
            throw Error("Enter a local variable, sampled signal, $tick, or an sv: expression.");
          const scope = local !== undefined ? "local" : "signal";
          if (watch && displayedString === undefined && (args.frameId !== undefined || scope === "signal") &&
              this.editableValue(status, name, scope))
            this.editableWatches.set(name, scope);
          this.respond(request, { result, variablesReference: 0 });
          return;
        }
        case "waveListLiveSignalPlans": {
          const session = this.requireSession();
          const { snapshot, capabilities } = session.status();
          this.respond(request, { sessionId: session.id, tick: snapshot?.tick,
            editCount: capabilities.signalEditCount, plans: session.pendingSignalPlans() });
          return;
        }
        case "waveCancelLiveSignalPlan": {
          const session = this.requireSession();
          if (args.sessionId !== session.id) throw Error("The live simulation changed. Reselect the signal plan.");
          const result = await session.cancelSignalPlan(args.id, args.release, args.tick, args.editCount);
          if (result.released) this.event("invalidated", { areas: ["variables"] });
          this.respond(request, result);
          return;
        }
        case "waveScheduleLiveSignalEdit": {
          const session = this.requireSession();
          if (args.sessionId !== session.id) throw Error("The live simulation changed. Reselect the signal before editing.");
          this.respond(request, { edits: session.scheduleSignalEdit(args.mode, args.signal, args.value, args.select,
            args.timeFs, args.releaseFs, args.tick, args.editCount,
            { points: args.points, repeatFs: args.repeatFs, clock: args.clock }) });
          return;
        }
        case "waveDepositLiveLocal": {
          const session = this.requireSession();
          if (args.sessionId !== session.id) throw Error("The live simulation changed. Reselect the local variable.");
          const result = await session.depositLocal(args.name, args.value, args.routine,
            args.statementOrdinal, args.tick, args.editCount);
          this.event("invalidated", { areas: ["variables"] });
          this.respond(request, result);
          return;
        }
        case "waveDepositSignal":
        case "waveEditLiveSignal": {
          const session = this.requireSession();
          if (args.sessionId !== session.id) throw Error("The live simulation changed. Reselect the signal before editing.");
          const legacy = request.command === "waveDepositSignal";
          const { snapshot, signal } = legacy
            ? { snapshot: await session.depositSignal(args.signal, args.value, args.tick, args.editCount), signal: String(args.signal) }
            : await session.editSignalWithTarget(args.mode, args.signal, args.value, args.tick, args.editCount, args.select,
              args.statementOrdinal);
          this.event("invalidated", { areas: ["variables"] });
          this.respond(request, { tick: snapshot.tick, value: snapshot.values[signal],
            ...(legacy ? {} : { forced: snapshot.forcedSignals?.includes(signal) ?? false }) });
          return;
        }
        case "waveSaveCheckpoint":
          this.respond(request, await this.saveProjectCheckpoint(
            this.resolve(args.path, "Checkpoint directory"),
          ));
          return;
        case "waveExportLiveOutput":
          this.respond(request, await this.requireSession().exportOutput(this.resolve(args.path, "Output file")));
          return;
        case "stepBack":
        case "reverseContinue":
        case "waveReverseToTime":
        case "waveReverseToSignal":
        case "waveReverseToSource":
          await this.reverse(request, args);
          return;
        case "continue":
          this.stopReason = "pause";
          this.requireSession().resume();
          this.respond(request, { allThreadsContinued: true });
          return;
        case "next":
        case "stepIn": {
          const session = this.requireSession();
          if (session.status().state !== "paused")
            throw Error("Pause the simulation before stepping.");
          this.stopReason = "step";
          const step = request.command === "stepIn" && session.status().capabilities.statementPause === "statement-entry"
            ? session.stepStatement() : this.clock
            ? session.stepClock(this.clock, 1)
            : session.stepSlot();
          this.respond(request);
          void step.catch((error) =>
            this.event("output", {
              category: "stderr",
              output: String(error) + "\n",
            }),
          );
          return;
        }
        case "pause":
          const session = this.requireSession();
          this.replayOperation?.abort();
          this.stopReason = "pause";
          this.respond(request);
          await session.pause();
          return;
        case "disconnect":
        case "terminate": {
          let failure: unknown;
          try {
            if (this.native) {
              const state = args.restart === true ? this.native.waveRestartState() : undefined;
              const restart = state && this.host.captureVcsRestartLayout
                ? await this.host.captureVcsRestartLayout(state) : state;
              await this.native.close();
              this.host.saveVcsRestartState?.(restart);
            }
          } catch (error) {
            failure = error;
          }
          this.respond(request, undefined, failure);
          this.disconnect(
            request.command === "terminate" ||
              args.terminateDebuggee === true ||
              (this.ownsSession && args.terminateDebuggee !== false),
          );
          this.terminate();
          return;
        }
        default:
          throw Error("Unsupported RTL debug request: " + request.command);
      }
    } catch (error) {
      this.respond(request, undefined, error);
      if (request.command === "launch" || request.command === "attach") {
        this.disconnect(this.ownsSession);
        this.terminate();
      }
    }
  }

  private disconnect(stop: boolean) {
    this.replayOperation?.abort();
    const checkpoint = this.replayCheckpoint;
    this.replayCheckpoint = undefined;
    if (checkpoint) void rm(checkpoint.directory, { recursive: true, force: true }).catch(() => undefined);
    this.native?.dispose();
    this.native = undefined;
    this.detachStop?.();
    this.detachStop = undefined;
    this.session?.setDebugBreakpoints();
    this.session?.setReplayCheckpointWriter();
    if (stop && this.session) this.host.stop(this.session);
    this.session = undefined;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.disconnect(this.ownsSession);
    this.messages.dispose();
    this.host.release();
  }
}
