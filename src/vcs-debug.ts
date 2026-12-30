// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isVcsCheckpointDepth, isVcsReadPath, vcsDebugReal, vcsDebugString, vcsFactoryClass, vcsForceValue, VcsUcliExited, VcsUcliSession, type VcsCheckpointCounts } from "./vcs-ucli";
import { readWaveProject } from "./project";
import { readSimulationBreakpoints, breakpointHitCondition } from "./shared/simulation-breakpoints";
import { liveCaptureCategories, maxVcsWatches, unavailableTextSample, vcsDesignScope, vcsDesignSignal, type LiveCaptureCategory, type LiveDesignScope, type LiveSignalLayout } from "./shared/live-wave";
import { femtosecondsPerTick } from "./wave-compare";
import { timeFs as parseTimeFs } from "./wave-time";
import { waveformHash } from "./rtl-execution";
import { readVcsBuildSources, vcsBuildIdentity } from "./vcs-build-identity";
import { parseLiveLaunch } from "./rtl-live-trace";
import { relocateLivePath } from "./live-checkpoint";
import { mapRegressionSource } from "./regression-source-changes";
import { readSolverDistribution, readSolverRelations, solverExpressionReferences, type readTemporarySolverConstraints, type SolverPackedMember } from "./vcs-solver-distribution";
import { solverPackedFieldReferences } from "./vcs-solver-source";
import { saveUvmSequenceThreadHistory, saveUvmSequenceThreads } from "./uvm-sequence-thread-recording";
import { saveUvmFactoryCreations } from "./uvm-factory-creation-recording";
import { VcsSequenceFieldWave, type WavePackedRange } from "./vcs-sequence-field-wave";
import { mergeVcsWaveSignalLayout, readVcsWaveSignalList, vcsWaveSignalPath, vcsWaveWildcard } from "./vcs-wave-signal-list";
import { parseUvmFactorySnapshot, uvmCommonPhases, uvmFactoryCreationMethods, uvmPhaseStates, uvmSequenceMethods, uvmSequenceStates,
  vcsSequenceClass, type UvmFactoryCreationEvent, type UvmLiveFactoryHistory, type UvmLiveFactorySnapshot, type UvmLivePhase,
  type UvmLiveSequence, type UvmLiveSequenceCatalog, type UvmSequenceThreadEvent } from "./verification-uvm-history";

type Body = Record<string, unknown>;
type FactoryRecording = {
  directory: string;
  staging: string;
  scope: string;
  active?: { path: string; startPass: number; passes: Set<number> };
  files: Map<number, string>;
  serial: number;
};
type Frame = {
  native: number;
  name: string;
  file: string;
  line: number;
  column: number;
  localsThread?: number;
  stackTop?: number;
  assertionScope?: string;
};
const uvmFactoryRoutine = /^\{?uvm_pkg\.\\uvm_default_factory::([\w$]+)(?:\s|\}|$)/;
const uvmRegistryCreation = /^\{?uvm_pkg\.\\uvm_(object|component)_registry#\(.*\)::create_\1(?:\s|\}|$)/;
type SourceLocation = { file: string; line: number };
type InvocationBreakpoint = SourceLocation & { routine: string; entry?: SourceLocation };
const invocationBreakpointKey = ({ routine, file, line, entry }: InvocationBreakpoint) =>
  JSON.stringify(["invocation", routine, file, line, ...(entry ? [entry.file, entry.line] : [])]);

function readInvocationBreakpoints(value: unknown, root?: string): InvocationBreakpoint[] {
  if (!Array.isArray(value) || value.length > 64)
    throw Error("Set vcsInvocationBreakpoints to at most 64 task or function call sites.");
  const location = (value: unknown, label: string): SourceLocation => {
    const point = value as Partial<SourceLocation> | null | undefined;
    const file = point?.file;
    const line = point?.line;
    if (typeof file !== "string" || !file.trim() || /[\0\r\n]/.test(file) ||
        (root === undefined && !isAbsolute(file)) ||
        typeof line !== "number" || !Number.isSafeInteger(line) || line <= 0)
      throw Error("Specify a valid source file and positive line number for the VCS " + label + ".");
    return { file: root === undefined ? file : resolve(root, file), line };
  };
  return value.map((point: unknown) => {
    if (!point || typeof point !== "object") throw Error("Specify a VCS routine and its caller file and line.");
    const { routine, entry } = point as Body;
    if (typeof routine !== "string" || !routine.trim() || /[\0\r\n]/.test(routine))
      throw Error("Specify a qualified VCS routine.");
    return { routine, ...location(point, "caller"), ...(entry === undefined ? {} : { entry: location(entry, "entry") }) };
  });
}
const nativeStopPattern = /\b(?:halted at breakpoint\s+|stop point\s*#)(\d+)\b/gi;
type VcsBaseClass = { constructor: string; name: string; depth: number };
type VcsObjectReference = { path: string; thread: number; baseClass?: VcsBaseClass; frame?: Frame };
type WaveValueKind = "bits" | "string" | "reference" | "real" | "collection" |
  "collection-vpi" | "collection-vpi-bits" | "collection-vpi-real" | "collection-vpi-reference";
const collectionIndex = String.raw`\[(-?\d+|"(?:[^"\\\r\n\0]|\\[^\r\n\0])*")\]`;
const collectionPath = new RegExp(String.raw`^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|${collectionIndex})+$`);
const collectionIndices = new RegExp(collectionIndex, "g");

function vcsCollectionKeyPaths(path: string, output: string) {
  return [...new Set([...output.matchAll(/^WW_VCS_KEYS ((?:[0-9a-f]{2})+)$/gm)]
    .map(([, hex]) => Buffer.from(hex, "hex").toString("utf8"))
    .filter(element => element.startsWith(path + "[") && element.endsWith("]") && collectionPath.test(element)))];
}
function needsCollectionVpi(path: string) {
  return [...path.matchAll(collectionIndices)].some(([, index]) => index.startsWith('"') && index.includes("\\"));
}

function waveCollectionLabel(path: string) {
  return path.replace(collectionIndices, (selector, index: string) => index.startsWith('"')
    ? '["' + encodeURIComponent(index.slice(1, -1)).replaceAll(".", "%2E") + '"]'
    : selector);
}
function decodeWaveValue(value: string, kind: WaveValueKind, width?: number) {
  if (kind === "bits") return /^[01xz]{1,4096}$/.test(value) ? value : undefined;
  if (kind === "collection-vpi-bits") {
    if (width === undefined) return undefined;
    const bits = /^s2762(?:3[01]|78|7a)+$/.test(value) &&
      Buffer.from(value.slice(5), "hex").toString("ascii");
    return bits && bits.length === width ? bits : "x".repeat(width);
  }
  if (kind === "real" || kind === "collection-vpi-real") {
    if (value === "?") return "nan";
    if (!/^r[0-9a-f]{16}$/.test(value)) return undefined;
    const real = Buffer.from(value.slice(1), "hex").readDoubleBE();
    if (Object.is(real, -0)) return "-0";
    return String(real).toLowerCase();
  }
  if (value === "?") return unavailableTextSample;
  if (kind === "collection-vpi-reference")
    return value === "null" ? value : /^h[0-9a-f]{16}$/.test(value) ? "0x" + value.slice(1) : undefined;
  if (kind === "collection-vpi" && value === "null") return value;
  if (kind === "collection-vpi" && value.startsWith("a") && value.length <= 16384) {
    const fields: Record<string, unknown> = Object.create(null);
    const truncated = value.endsWith("!");
    const encoded = value.slice(1, truncated ? -1 : undefined);
    if (encoded && !encoded.endsWith(";")) return undefined;
    for (const entry of encoded.split(";").slice(0, -1)) {
      const match = /^((?:[0-9a-f]{2})+)=(c|n|p[0-7]|\?|r[0-9a-f]{16}|s(?:[0-9a-f]{2})*)$/.exec(entry);
      if (!match) return undefined;
      const [, name, raw] = match;
      const path = Buffer.from(name, "hex").toString("utf8").split(".");
      if (path.some(part => !/^[A-Za-z_$][\w$]*$/.test(part))) continue;
      const field = path.pop()!;
      let parent = fields;
      for (const part of path) {
        const child = parent[part];
        if (!child || typeof child !== "object") return undefined;
        parent = child as Record<string, unknown>;
      }
      if (raw === "c") parent[field] = Object.create(null);
      else if (raw === "n") parent[field] = null;
      else if (raw.startsWith("p")) parent[field] = { $ref: ["$", ...path.slice(0, Number(raw.slice(1)))].join(".") };
      else if (raw === "?") parent[field] = unavailableTextSample;
      else if (raw.startsWith("r")) parent[field] = decodeWaveValue(raw, "collection-vpi-real");
      else parent[field] = Buffer.from(raw.slice(1), "hex").toString("utf8");
    }
    if (truncated) fields["<truncated>"] = true;
    return JSON.stringify(fields);
  }
  if (kind === "collection-vpi" && value.startsWith("r")) {
    const real = decodeWaveValue(value, "collection-vpi-real");
    return real === undefined ? undefined : JSON.stringify(real);
  }
  if ((kind === "string" || kind === "collection" || kind === "collection-vpi") && /^s(?:[0-9a-f]{2})*$/.test(value))
    return JSON.stringify(Buffer.from(value.slice(1), "hex").toString("utf8"));
  if (kind === "reference" && /^o\d+$/.test(value)) return "UVM object #" + value.slice(1);
  if (kind === "reference" && value === "null") return value;
}
type WaveValueTarget = {
  path: string;
  target: string;
  range?: WavePackedRange;
  objectPath?: string;
  runtimeId?: string;
  identity?: string;
  sampleAt?: SourceLocation[];
  collectionStatements?: boolean;
  collectionReal?: boolean;
  classReference?: boolean;
  classPackedRange?: WavePackedRange;
  classHandle?: string;
  pinnedIdentity?: string;
};
type WaveProjection = { start: number; end: number; reverse: boolean };
type HdlForce = {
  path: string;
  mode: "freeze" | "deposit" | "release";
  kind?: "real" | "enum";
  value?: string;
  at: string;
  cancel?: string;
  points?: { value: string; at: string }[];
  repeat?: string;
};
export type VcsActiveForce = { path: string; mode: string; value: string; origin: string; report: string };
export interface VcsWaveRestartState {
  paths: string[];
  layout?: LiveSignalLayout;
  layoutFromViewer?: true;
  pass: number;
  omitted: number;
  forces?: HdlForce[];
}
const isDesignWaveTarget = (target: WaveValueTarget) =>
  !target.classHandle && !target.objectPath && !target.collectionStatements && !target.sampleAt;

function samePackedRange(left: WavePackedRange | undefined, right: WavePackedRange) {
  return left?.[0] === right[0] && left[1] === right[1];
}

function projectWaveValue(value: string, { start, end, reverse }: WaveProjection) {
  const part = value.slice(start, end);
  return reverse ? Array.from(part).reverse().join("") : part;
}
type VcsArrayRange = { first: number; last: number };
type WaveDesignCatalog = Omit<LiveDesignScope, "signals"> & {
  signals: (LiveDesignScope["signals"][number] & { declaration: string })[];
};
type VcsArrayReference = { path: string; dimensions: VcsArrayRange[]; frame?: Frame; scopeFrame?: Frame; thread: number };
const vcsArrayKind = "ARRAY(?:_DYNAMIC|_QUEUE)?";
const vcsAggregateKind = "(?:PACKED_)?(?:STRUCT|UNION)";
const vcsAggregateType = new RegExp("^" + vcsAggregateKind + "\\s");
const vcsTypedScalar = /^(?:ENUM\s|BASE \{\} (?:real|shortreal|realtime|string)$)/;
const vcsVariableType = new RegExp(
  "^[\\t ]*(\\S+)[\\t ]+\\{((?:CLASS|ENUM|BASE|" + vcsArrayKind + "|" + vcsAggregateKind + ")[\\t ][^\\n]*)\\}[\\t ]+([\\w$.[\\]-]+)[\\t ]*$", "gm",
);
const vcsValueType = new RegExp(
  "^(?:\\{[^}\\n]+\\}|\\S+)[\\t ]+\\{((?:CLASS|" + vcsArrayKind + "|" + vcsAggregateKind + ")[\\t ][^\\n]*)\\}$", "m",
);

function vcsArrayDimensions(type: string): VcsArrayRange[] {
  const sized = /^ARRAY_(?:DYNAMIC|QUEUE) (?:\{[^}]*\}|[^ {}\t]+) \{(\d+)\}/.exec(type);
  if (sized) return Number(sized[1]) > 0 ? [{ first: 0, last: Number(sized[1]) - 1 }] : [];
  const fixed = /^ARRAY (?:\{[^}]*\}|[^ {}\t]+) \{((?:\{-?\d+ -?\d+\}\s*)+)\}/.exec(type);
  return fixed ? [...fixed[1].matchAll(/\{(-?\d+) (-?\d+)\}/g)]
    .map(([, first, last]) => ({ first: Number(first), last: Number(last) })) : [];
}

function parseVcsDebugValue(output: string) {
  const match = /^WW_DEBUG_VALUE (integral|enum|real|string|packed) ([0-9a-f]*):([0-9a-f]*):([0-9a-f]*)$/m.exec(output);
  if (!match) return;
  const [, kind, rawValue, rawNames, rawDimensions] = match;
  const value = Buffer.from(rawValue, "hex").toString("utf8");
  const names = Buffer.from(rawNames, "hex").toString("utf8").split("\n").filter(Boolean);
  const dimensions = [...Buffer.from(rawDimensions, "hex").toString("utf8").matchAll(/\{(-?\d+) (-?\d+)\}/g)]
    .map(([, first, last]) => ({ first: Number(first), last: Number(last) }));
  return { kind, value: kind === "string" ? JSON.stringify(value) : value, names, dimensions };
}

function isVcsEditableValue(kind: string, value: string) {
  return kind === "real" || kind === "string" || /^'b[01xz]+$/i.test(value);
}

function vcsPackedBitPath(signal: string, offset: number, type: string, selectionWidth = 1) {
  const packed = /^(?:VECTOR|ARRAY_PACKED) (?:\{[^{}]*\}|[^ {}\t]+) \{((?:\{-?\d+ -?\d+\}\s*)+)\}/.exec(type);
  if (!packed) throw Error("VCS did not report a packed range for breakpoint signal " + signal);
  let remaining = BigInt(offset);
  let selection = BigInt(selectionWidth);
  const indices: string[] = [];
  for (const [, first, last] of [...packed[1].matchAll(/\{(-?\d+) (-?\d+)\}/g)].reverse()) {
    const left = BigInt(first);
    const right = BigInt(last);
    const direction = left < right ? -1n : 1n;
    const width = (left - right) * direction + 1n;
    const position = remaining % width;
    if (selection === 1n) indices.unshift("[" + (right + direction * position) + "]");
    else {
      if (selection % width || position)
        throw Error("Breakpoint bit selection does not match a VCS packed subvector of " + signal);
      selection /= width;
    }
    remaining /= width;
  }
  if (remaining || selection !== 1n || !indices.length) throw Error("Breakpoint bit is outside VCS signal " + signal);
  return signal + indices.join("");
}

type VcsHandle = { path: string; type: string; state: string; identity?: string; sequence?: true };
const firstObjectReference = 0x40000000;
const nativeId = /^\d+$/;
const cleanTime = /^\d{1,30}$/;
const hitCheckpointLabel = "Wave Workbench breakpoint history";
const motionCheckpointLabel = "Wave Workbench simulation history";
const motionHistoryLimit = 8;
const assertionPath = /^[\w$.[\]-]+$/;

function readAssertionBreakpoints(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 64 ||
      !value.every(path => typeof path === "string" && assertionPath.test(path)))
    throw Error("Set vcsAssertionBreakpoints to at most 64 VCS assertion paths.");
  return value;
}

function readSolverBreakpoints(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 64 ||
      !value.every(serial => Number.isSafeInteger(serial) && serial > 0))
    throw Error("Set vcsSolverBreakpoints to at most 64 positive randomize call serial numbers.");
  return value;
}
const watchObjectType = "VCS object";
const unavailableFrame = "VCS cannot read local variables in this stack frame.";
type AssertionStop = { path: string; report?: string };
type SolverStop = { serial: number; report: string };
type SolverPosition = SolverStop & { tick: string };
export type ThreadBreakpoint = {
  id: number;
  threadId: number;
  event: "enter" | "end" | "both";
  condition?: string;
  once?: boolean;
  skip?: number;
};
type ThreadStop = { id: number; event: "enter" | "end" };
type ThreadBreakpointDefinition = Omit<ThreadBreakpoint, "id">;
function threadBreakpointKey(point: ThreadBreakpointDefinition) {
  return JSON.stringify(["thread", point.threadId, point.event, point.condition ?? "", point.once ?? false, point.skip ?? 0]);
}

function projectTimeBreakpointKey(point: { kind: "absolute" | "relative" }) {
  return JSON.stringify(["project-" + point.kind + "-time", point]);
}

function parseThreadBreakpoint(args: Body): ThreadBreakpointDefinition {
  const { threadId, event, once = false, skip = 0 } = args;
  if (event !== "enter" && event !== "end" && event !== "both")
    throw Error("Choose VCS thread entry, exit, or both.");
  if (typeof threadId !== "number" || !Number.isSafeInteger(threadId) || threadId <= 0)
    throw Error("Choose a VCS thread.");
  if (typeof once !== "boolean") throw Error("Set once to a boolean.");
  if (typeof skip !== "number" || !Number.isInteger(skip) || skip < 0 || skip > 2147483646)
    throw Error("Enter a skip count from 0 to 2147483646.");
  if (args.condition !== undefined && (typeof args.condition !== "string" ||
      args.condition.length > 4096 || /[\0\r\n]/.test(args.condition)))
    throw Error("Enter a single-line VCS breakpoint condition.");
  const condition = (args.condition as string | undefined)?.trim();
  return { threadId, event, ...(condition && { condition }), ...(once && { once }), ...(skip && { skip }) };
}

type BreakpointHit = { checkpoint: string; tick: bigint; ids: number[]; assertions?: AssertionStop[]; solver?: SolverStop; threadStops?: ThreadStop[] };
type HitPosition = { hit: BreakpointHit; atHit: boolean };
const archiveFormat = "wave-workbench-vcs-checkpoint";
type ArchivedCounts = [string, string | null][];
type ArchivedTicks = [string, string[]][];
type ArchivedHitHistory = {
  hits: [string, string, string[]][];
  paths: [string, string[]][];
  positions: [string, string, boolean][];
  assertions?: [string, AssertionStop[]][];
  solvers?: [string, SolverStop][];
  threadStops?: [string, [string, ThreadStop["event"]][]][];
};
type ArchivedMotionHistory = { checkpoints: string[]; index: number };

function availableMotionHistory(history: ArchivedMotionHistory, live: ReadonlySet<string>): ArchivedMotionHistory | undefined {
  const { checkpoints, index } = history;
  if (!live.has(checkpoints[index])) return;
  let start = index;
  let end = index + 1;
  while (start > 0 && live.has(checkpoints[start - 1])) start--;
  while (end < checkpoints.length && live.has(checkpoints[end])) end++;
  return { checkpoints: checkpoints.slice(start, end), index: index - start };
}
type LibraryDigests = [string, string][];
type TemporaryConstraint = { object: string; expression: string };
type Archive = {
  format: typeof archiveFormat;
  version: 1;
  checkpoint: string;
  checkpointDepth?: number;
  programHash: string;
  buildLibraries?: [string, string][];
  buildDirectory?: string;
  sourceDirectories?: { compiled: string; local: string };
  sourcePathMappings?: Record<string, string>;
  runtime?: Omit<VcsRuntimeIdentity, "workingDirectory"> & { workingDirectory?: string };
  mappedLibraries?: LibraryDigests;
  startupLibraries?: LibraryDigests;
  tick: string;
  scale: string;
  counts: [string, string][];
  hitTicks?: ArchivedTicks;
  earlierCounts?: [string, ArchivedCounts][];
  checkpointHitTicks?: [string, ArchivedTicks][];
  breakpointHistory?: ArchivedHitHistory;
  relativeTimeBreakpoints?: [string, string][];
  motionHistory?: ArchivedMotionHistory;
  manualSolverPositions?: [string, SolverPosition][];
  temporaryConstraints?: [string, TemporaryConstraint][];
  threadBreakpoints?: ThreadBreakpointDefinition[];
  invocationBreakpoints?: InvocationBreakpoint[];
  assertionBreakpoints?: string[];
  solverBreakpoints?: number[];
};

async function vcsMappedLibraries(pid?: string): Promise<LibraryDigests | undefined> {
  if (process.platform !== "linux" || !pid) return;
  const maps = await readFile("/proc/" + pid + "/maps", "utf8").catch(error => {
    if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) return undefined;
    throw error;
  });
  if (maps === undefined) return;
  const mapped = new Map<string, bigint>();
  for (const line of maps.split("\n")) {
    const row = /^[\da-f]+-[\da-f]+\s+\S{2}x\S\s+[\da-f]+\s+[\da-f]+:[\da-f]+\s+(\d+)\s+(\/.*)$/.exec(line);
    if (!row || row[1] === "0" || !/\.so(?:\.\d+)*(?: \(deleted\))?$/.test(row[2])) continue;
    const path = row[2].replace(/\\012/g, "\n");
    if (path.endsWith(" (deleted)"))
      throw Error("A shared library mapped by VCS was replaced or deleted: " + path);
    mapped.set(path, BigInt(row[1]));
  }
  const digests: LibraryDigests = [];
  for (const path of [...mapped.keys()].sort()) {
    const file = await stat(path, { bigint: true });
    if (file.ino !== mapped.get(path)) throw Error("A shared library mapped by VCS changed: " + path);
    digests.push([path, await waveformHash(path)]);
  }
  return digests;
}

function validLibraryDigests(value: unknown): value is LibraryDigests {
  return Array.isArray(value) && value.every((entry: unknown) =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" &&
    isAbsolute(entry[0]) && typeof entry[1] === "string" && /^[a-f0-9]{64}$/.test(entry[1]),
  ) && new Set(value.map(([path]) => path)).size === value.length;
}

type VcsRuntimeIdentity = { workingDirectory: string; plusargs: readonly string[]; files: [string, string][] };

function readSourcePathMappings(value: unknown, root?: string) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Set sourcePathMappings to an object of compiled and local directory paths.");
  const mappings = new Map<string, string>();
  for (const [from, to] of Object.entries(value)) {
    if (!isAbsolute(from) || /[\0\r\n]/.test(from) ||
        typeof to !== "string" || !to.trim() || /[\0\r\n]/.test(to) ||
        (root === undefined && !isAbsolute(to)))
      throw Error("Source path mappings need absolute compiled directories and valid local directories.");
    const compiled = resolve(from);
    if (mappings.has(compiled)) throw Error("A compiled source directory is mapped twice: " + compiled);
    mappings.set(compiled, resolve(root ?? ".", to));
  }
  return Object.fromEntries(mappings);
}

function reverseSourcePathMappings(mappings: Record<string, string>) {
  const reversed = new Map<string, string>();
  for (const [compiled, local] of Object.entries(mappings)) {
    if (reversed.has(local)) throw Error("More than one compiled directory maps to " + local);
    reversed.set(local, compiled);
  }
  return Object.fromEntries(reversed);
}

async function vcsRuntimeIdentity(workingDirectory: string, plusargs: readonly string[], files: readonly string[]): Promise<VcsRuntimeIdentity> {
  const hashes: VcsRuntimeIdentity["files"] = [];
  for (const file of files) {
    try {
      hashes.push([file, await waveformHash(file)]);
    } catch (error) {
      throw new Error("Cannot verify the VCS checkpoint dependency " + file + ".", { cause: error });
    }
  }
  return { workingDirectory, plusargs, files: hashes };
}

function validArchivedTicks(value: unknown, counts: ReadonlyMap<string, string | null>, end?: bigint) {
  return Array.isArray(value) && value.every((entry: unknown) => {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" ||
        !Array.isArray(entry[1]) || counts.get(entry[0]) !== String(entry[1].length)) return false;
    let previous = 0n;
    for (const tick of entry[1]) {
      if (typeof tick !== "string" || !cleanTime.test(tick)) return false;
      const value = BigInt(tick);
      if (value < previous || (end !== undefined && value > end)) return false;
      previous = value;
    }
    return true;
  });
}

async function readArchive(
  path: string,
  build: Awaited<ReturnType<typeof vcsBuildIdentity>>,
  runtime: VcsRuntimeIdentity,
  relocate: boolean,
  configuredSources: Record<string, string>,
): Promise<Archive> {
  const archive = JSON.parse(await readFile(resolve(path, "manifest.json"), "utf8"));
  if (archive?.format !== archiveFormat || archive.version !== 1 ||
      typeof archive.checkpoint !== "string" || !nativeId.test(archive.checkpoint) ||
      typeof archive.tick !== "string" || !cleanTime.test(archive.tick) ||
      typeof archive.scale !== "string" ||
      !Array.isArray(archive.counts) || !archive.counts.every((entry: unknown) =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" &&
        typeof entry[1] === "string" && nativeId.test(entry[1])))
    throw Error("Invalid Wave Workbench VCS checkpoint archive.");
  femtosecondsPerTick(archive.scale);
  if (archive.checkpointDepth !== undefined && !isVcsCheckpointDepth(archive.checkpointDepth))
    throw Error("Invalid VCS archived checkpoint capacity.");
  if (archive.relativeTimeBreakpoints !== undefined &&
      (!Array.isArray(archive.relativeTimeBreakpoints) || archive.relativeTimeBreakpoints.length > 512 ||
        !archive.relativeTimeBreakpoints.every((entry: unknown) => Array.isArray(entry) && entry.length === 2 &&
          typeof entry[0] === "string" && nativeId.test(entry[0]) &&
          typeof entry[1] === "string" && entry[1].length <= 32768) ||
        new Set(archive.relativeTimeBreakpoints.map(([id]: [string, string]) => id)).size !==
          archive.relativeTimeBreakpoints.length))
    throw Error("Invalid VCS archived relative time breakpoints.");
  if (archive.threadBreakpoints !== undefined) {
    if (!Array.isArray(archive.threadBreakpoints)) throw Error("Invalid VCS archived thread breakpoints.");
    archive.threadBreakpoints = archive.threadBreakpoints.map((point: unknown) => {
      if (!point || typeof point !== "object") throw Error("Invalid VCS archived thread breakpoint.");
      return parseThreadBreakpoint(point as Body);
    });
  }
  if (archive.invocationBreakpoints !== undefined)
    archive.invocationBreakpoints = readInvocationBreakpoints(archive.invocationBreakpoints);
  if (archive.assertionBreakpoints !== undefined)
    archive.assertionBreakpoints = readAssertionBreakpoints(archive.assertionBreakpoints);
  if (archive.solverBreakpoints !== undefined)
    archive.solverBreakpoints = readSolverBreakpoints(archive.solverBreakpoints);
  if (archive.hitTicks !== undefined &&
      !validArchivedTicks(archive.hitTicks, new Map(archive.counts), BigInt(archive.tick)))
    throw Error("Invalid VCS checkpoint hit history.");
  if (archive.earlierCounts !== undefined &&
      (!Array.isArray(archive.earlierCounts) || !archive.earlierCounts.every((item: unknown) =>
        Array.isArray(item) && item.length === 2 && typeof item[0] === "string" &&
        nativeId.test(item[0]) && item[0] !== archive.checkpoint && Array.isArray(item[1]) &&
        item[1].every((entry: unknown) =>
          Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" &&
          (entry[1] === null || typeof entry[1] === "string" && nativeId.test(entry[1]))))))
    throw Error("Invalid VCS archived checkpoint counts.");
  if (archive.checkpointHitTicks !== undefined) {
    const snapshots = new Map<string, ArchivedCounts>(archive.earlierCounts);
    if (!Array.isArray(archive.checkpointHitTicks) || !archive.checkpointHitTicks.every((row: unknown) =>
      Array.isArray(row) && row.length === 2 && typeof row[0] === "string" &&
      snapshots.has(row[0]) && validArchivedTicks(row[1], new Map(snapshots.get(row[0]))),
    )) throw Error("Invalid VCS archived branch hit history.");
  }
  if (archive.breakpointHistory !== undefined) {
    const history = archive.breakpointHistory;
    const isId = (id: unknown) => typeof id === "string" && nativeId.test(id);
    if (!history || !Array.isArray(history.hits) || !history.hits.every((row: unknown) =>
      Array.isArray(row) && row.length === 3 && isId(row[0]) &&
      typeof row[1] === "string" && cleanTime.test(row[1]) &&
      Array.isArray(row[2]) && row[2].every((key: unknown) => typeof key === "string")) ||
      !Array.isArray(history.paths) || !history.paths.every((row: unknown) =>
        Array.isArray(row) && row.length === 2 && isId(row[0]) && Array.isArray(row[1]) && row[1].every(isId)) ||
      !Array.isArray(history.positions) || !history.positions.every((row: unknown) =>
        Array.isArray(row) && row.length === 3 && isId(row[0]) && isId(row[1]) && typeof row[2] === "boolean"))
      throw Error("Invalid VCS archived breakpoint order.");
    if (history.assertions !== undefined) {
      const hits = new Set(history.hits.map(([id]: [string]) => id));
      if (!Array.isArray(history.assertions) || !history.assertions.every((row: unknown) =>
        Array.isArray(row) && row.length === 2 && hits.has(row[0]) && Array.isArray(row[1]) &&
        row[1].every(stop => typeof stop?.path === "string" && assertionPath.test(stop.path) &&
          (stop.report === undefined || typeof stop.report === "string"))))
        throw Error("Invalid VCS archived assertion stops.");
    }
    if (history.solvers !== undefined) {
      const hits = new Set(history.hits.map(([id]: [string]) => id));
      if (!Array.isArray(history.solvers) || !history.solvers.every((row: unknown) =>
        Array.isArray(row) && row.length === 2 && hits.has(row[0]) &&
        Number.isSafeInteger(row[1]?.serial) && row[1].serial > 0 && typeof row[1].report === "string"))
        throw Error("Invalid VCS archived constraint solver stops.");
    }
    if (history.threadStops !== undefined) {
      const hits = new Map<string, string[]>(history.hits.map(([id, , keys]: [string, string, string[]]) => [id, keys]));
      const definitions = new Set<string>(archive.threadBreakpoints?.map(threadBreakpointKey));
      if (!Array.isArray(history.threadStops) || !history.threadStops.every((row: unknown) =>
        Array.isArray(row) && row.length === 2 && hits.has(row[0]) && Array.isArray(row[1]) &&
        row[1].every(entry => Array.isArray(entry) && entry.length === 2 && definitions.has(entry[0]) &&
          hits.get(row[0])?.includes(entry[0]) && (entry[1] === "enter" || entry[1] === "end"))))
        throw Error("Invalid VCS archived thread stops.");
    }
  }
  if (archive.manualSolverPositions !== undefined) {
    const saved = new Set([archive.checkpoint, ...new Map(archive.earlierCounts).keys()]);
    if (!Array.isArray(archive.manualSolverPositions) || !archive.manualSolverPositions.every((row: unknown) =>
      Array.isArray(row) && row.length === 2 && saved.has(row[0]) &&
      Number.isSafeInteger(row[1]?.serial) && row[1].serial > 0 && typeof row[1].report === "string" &&
      typeof row[1].tick === "string" && cleanTime.test(row[1].tick) &&
      (row[0] !== archive.checkpoint || row[1].tick === archive.tick)) ||
      new Map(archive.manualSolverPositions).size !== archive.manualSolverPositions.length)
      throw Error("Invalid VCS archived manual solver positions.");
  }
  if (archive.motionHistory !== undefined) {
    const history = archive.motionHistory;
    const saved = new Set(new Map(archive.earlierCounts).keys());
    if (!history || !Array.isArray(history.checkpoints) || !history.checkpoints.length ||
        history.checkpoints.length > motionHistoryLimit + 1 ||
        !history.checkpoints.every((id: unknown) => typeof id === "string" && saved.has(id)) ||
        new Set(history.checkpoints).size !== history.checkpoints.length ||
        !Number.isInteger(history.index) || history.index < 0 || history.index >= history.checkpoints.length)
      throw Error("Invalid VCS archived simulation command history.");
  }
  if (archive.temporaryConstraints !== undefined &&
      (!Array.isArray(archive.temporaryConstraints) || !archive.temporaryConstraints.every((entry: unknown) =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" &&
        /^wave_workbench_[a-f0-9]{32}$/.test(entry[0]) && typeof entry[1]?.object === "string" &&
        assertionPath.test(entry[1].object) && typeof entry[1].expression === "string" &&
        /^(?=.*\S)[^\0\r\n]{1,4096}$/.test(entry[1].expression))))
    throw Error("Invalid VCS archived temporary constraints.");
  if (archive.programHash !== build.programHash)
    throw Error("The VCS checkpoint was saved with a different simulation executable.");
  if (archive.buildLibraries !== undefined &&
      JSON.stringify(archive.buildLibraries) !== JSON.stringify(build.buildLibraries))
    throw Error("The VCS checkpoint was saved with different simulation libraries in the .daidir directory.");
  if (archive.buildDirectory !== undefined &&
      (typeof archive.buildDirectory !== "string" || !isAbsolute(archive.buildDirectory)))
    throw Error("Invalid VCS checkpoint build directory.");
  if (archive.sourceDirectories !== undefined &&
      (!archive.sourceDirectories || ![archive.sourceDirectories.compiled, archive.sourceDirectories.local]
        .every(directory => typeof directory === "string" && isAbsolute(directory))))
    throw Error("Invalid VCS checkpoint source directories.");
  const archivedSources = readSourcePathMappings(archive.sourcePathMappings);
  const reverseArchivedSources = reverseSourcePathMappings(archivedSources);
  const currentSources = { ...archivedSources, ...configuredSources };
  reverseSourcePathMappings(currentSources);
  archive.sourcePathMappings = currentSources;
  if (archive.runtime !== undefined) {
    if (JSON.stringify(archive.runtime?.plusargs) !== JSON.stringify(runtime.plusargs))
      throw Error("The VCS checkpoint was saved with different simulation plusargs.");
    const origin = archive.runtime.workingDirectory;
    if (origin !== undefined && (typeof origin !== "string" || !isAbsolute(origin)))
      throw Error("Invalid VCS checkpoint working directory.");
    const savedFiles = archive.runtime.files;
    if (!validLibraryDigests(savedFiles))
      throw Error("Invalid VCS checkpoint stimulusFiles records.");
    const files = new Map(savedFiles.map(([file, sha]) => {
      const compiled = mapRegressionSource(file, reverseArchivedSources);
      const mapped = mapRegressionSource(compiled, currentSources);
      return [compiled !== file || mapped !== compiled ? mapped
        : relocate && origin ? relocateLivePath(file, origin, runtime.workingDirectory) : file, sha];
    }));
    if (savedFiles.length !== runtime.files.length || files.size !== savedFiles.length ||
        runtime.files.some(([file, sha]) => files.get(file) !== sha))
      throw Error("The VCS checkpoint was saved with different stimulusFiles dependencies.");
  }
  if (archive.mappedLibraries !== undefined) {
    if (!validLibraryDigests(archive.mappedLibraries))
      throw Error("Invalid VCS checkpoint mapped-library records.");
  }
  const relocatedLibrary = (file: string) => relocate && archive.buildDirectory
    ? relocateLivePath(file, archive.buildDirectory, build.buildDirectory) : file;
  if (archive.mappedLibraries) {
    archive.mappedLibraries = archive.mappedLibraries.map(([file, sha]: [string, string]) => [relocatedLibrary(file), sha]);
    if (!validLibraryDigests(archive.mappedLibraries))
      throw Error("The VCS checkpoint has overlapping mapped library paths after relocation.");
    for (const [file, digest] of archive.mappedLibraries) {
      if (await waveformHash(file).catch(() => undefined) !== digest)
        throw Error("A shared library mapped by the saved VCS simulation changed or is missing: " + file);
    }
  }
  if (archive.startupLibraries !== undefined) {
    if (!validLibraryDigests(archive.startupLibraries))
      throw Error("Invalid VCS checkpoint startup-library records.");
    archive.startupLibraries = archive.startupLibraries.map(([file, sha]: [string, string]) => [relocatedLibrary(file), sha]);
    const savedLibraries = new Map(archive.mappedLibraries);
    if (!validLibraryDigests(archive.startupLibraries) ||
        archive.startupLibraries.some(([file, digest]: [string, string]) => savedLibraries.get(file) !== digest))
      throw Error("Invalid VCS checkpoint startup-library records.");
  }
  const archiveFiles = await Promise.all(["state.ses", "state.ses.data", "state.ses.ucli"].map(
    name => stat(resolve(path, name)),
  ));
  if (archiveFiles.some(file => !file.isFile()) ||
      !(await stat(resolve(path, "state.ses.checkpoints"))).isDirectory())
    throw Error("The VCS checkpoint archive is incomplete.");
  return archive;
}

export class VcsDebugSession {
  private readonly ucli: VcsUcliSession;
  private readonly lifetime = new AbortController();
  private readonly breakpoints = new Map<string, Map<string, string>>();
  private readonly assertionBreakpoints = new Map<string, string>();
  private readonly solverBreakpoints = new Map<string, number>();
  private readonly threadBreakpoints = new Map<string, ThreadBreakpoint>();
  private readonly invocationBreakpoints = new Map<number, InvocationBreakpoint>();
  private solverRevision = 0;
  private solverVariables = new Map<string, string>();
  private solverRelationTree = false;
  private solverComparisonObject?: string;
  private solverPackedMembers: SolverPackedMember[] = [];
  private solverTemporaryRelations: ReturnType<typeof readTemporarySolverConstraints> = [];
  private readonly temporaryConstraints = new Map<string, TemporaryConstraint>();
  private restoredConstraintPosition = false;
  private editedTemporaryConstraints = false;
  private readonly projectBreakpoints = new Set<string>();
  private readonly projectBreakpointKeys = new Map<string, string>();
  private readonly relativeTimeBreakpoints = new Map<string, string>();
  private breakpointHistory: BreakpointHit[] = [];
  private readonly checkpointCounts = new Map<string, VcsCheckpointCounts>();
  private readonly checkpointPositions = new Map<string, HitPosition>();
  private readonly manualSolverPositions = new Map<string, SolverPosition>();
  private manualSolverPosition?: SolverPosition;
  private readonly checkpointHitPaths = new Map<string, BreakpointHit[]>();
  private hitPosition?: HitPosition;
  private hitPath: BreakpointHit[] = [];
  private keepFuture = false;
  private reverseContinueMode: "recorded" | "native" = "recorded";
  private recordMotionHistory = false;
  private motionHistory: string[] = [];
  private motionIndex = -1;
  private archiveCounts = new Map<string, string>();
  private archiveHitTicks = new Map<string, string[]>();
  private archiveEarlierCounts = new Map<string, Map<string, string | null>>();
  private archiveCheckpointHitTicks = new Map<string, Map<string, string[]>>();
  private archiveHitsByBreakpoint = new Map<string, BreakpointHit[]>();
  private archiveThreadStops = new Map<string, { hit: BreakpointHit; event: ThreadStop["event"] }[]>();
  private archiveBase?: string;
  private program = "";
  private buildIdentity?: Awaited<ReturnType<typeof vcsBuildIdentity>>;
  private runtimeIdentity?: VcsRuntimeIdentity;
  private simulatorPid?: string;
  private startupLibraries?: LibraryDigests;
  private archiveLibraries?: LibraryDigests;
  private programDirectory: string;
  private sourceDirectories?: Archive["sourceDirectories"];
  private sourcePathMappings: Record<string, string> = {};
  private nativeSourcePathMappings: Record<string, string> = {};
  private running = false;
  private requests: Promise<unknown> = Promise.resolve();
  private configured = false;
  private stopOnEntry = true;
  private defaultSignals: string[] = [];
  private loadedStartupWaveList = false;
  private tick = "0";
  private scale = "1fs";
  private current?: Frame;
  private currentThread = 1;
  private stoppedAssertion?: string;
  private nativeThreadStack?: Frame[];
  private moduleFrameReads = false;
  private svtbFrameReads = false;
  private frames: Frame[] = [];
  private firstFrameId = 1;
  private nativeThreads = new Set<number>();
  private watchedObjects = new Map<string, VcsObjectReference>();
  private watchedScalarValues = new Map<string, VcsObjectReference>();
  private watchedFrameValues = new Map<number, Map<string, VcsObjectReference>>();
  private watchedArrays = new Map<string, VcsArrayReference>();
  private objectReferences = new Map<number, VcsObjectReference>();
  private aggregateReferences = new Map<number, VcsObjectReference>();
  private arrayReferences = new Map<number, VcsArrayReference>();
  private nextObjectReference = firstObjectReference;
  private objectBrowsePause = 0;
  private groupInheritedMembers = false;
  private sequenceRecording = false;
  private recordingForwardSequences = false;
  private sequencePass = 1;
  private sequenceThreadEvents: UvmSequenceThreadEvent[] = [];
  private droppedSequenceThreadEvents = 0;
  private factoryHistory: UvmLiveFactoryHistory = { enabled: false, missed: 0, dropped: 0, events: [] };
  private recordForwardFactory = false;
  private factoryPass = 0;
  private factoryRecording?: FactoryRecording;
  private factoryClasses: string[] = [];
  private readonly factoryBuildSources = new Map<string, string>();
  private finishFactoryFsdb?: Promise<void>;
  private sequenceFsdb?: string;
  private finishSequenceFsdb?: Promise<void>;
  sequenceFieldWave?: VcsSequenceFieldWave;
  private openWaveCapture = false;
  private fieldWavePass = 0;
  private waveTargets = new Map<string, WaveValueTarget>();
  private fieldProbes = new Map<string, {
    path: string; ids: string[]; width: number; kind: WaveValueKind; projection?: WaveProjection;
    completeRange?: WavePackedRange;
  }>();
  private nextFieldProbe = 0;
  private recordForwardFields = false;
  private readonly hdlForces: HdlForce[] = [];
  private replayHdlForces = true;

  constructor(
    private readonly root: string,
    private readonly event: (name: string, body?: Body) => void,
    private readonly end: () => void,
    private readonly captureChanged?: (wave: VcsSequenceFieldWave, reveal: boolean) => void,
  ) {
    this.ucli = new VcsUcliSession(root, message =>
      this.event("output", { category: "console", output: message + "\n" }),
    message => this.recordSequenceThread(message),
    message => this.recordSequenceField(message),
    message => this.recordFactoryCreation(message));
    this.programDirectory = root;
  }

  async launch(args: Body, restart?: VcsWaveRestartState) {
    if (typeof args.program !== "string" || !args.program.trim())
      throw Error("Choose the VCS simv executable.");
    if (args.vcsRecordUvmSequenceThreads !== undefined && typeof args.vcsRecordUvmSequenceThreads !== "boolean")
      throw Error("Set vcsRecordUvmSequenceThreads to a boolean.");
    if (args.vcsReverseContinueMode !== undefined) {
      const mode = args.vcsReverseContinueMode;
      if (mode !== "recorded" && mode !== "native")
        throw Error("Set vcsReverseContinueMode to recorded or native.");
      this.reverseContinueMode = mode;
    }
    const requestedDepth = args.vcsCheckpointDepth;
    if (requestedDepth !== undefined && !isVcsCheckpointDepth(requestedDepth))
      throw Error("Set vcsCheckpointDepth to an integer from 2 to 50.");
    this.groupInheritedMembers = args.vcsGroupInheritedMembers === true;
    if (args.vcsReplayHdlForces !== undefined && typeof args.vcsReplayHdlForces !== "boolean")
      throw Error("Set vcsReplayHdlForces to a boolean.");
    this.replayHdlForces = args.vcsReplayHdlForces !== false;
    if (args.vcsForceList !== undefined && typeof args.vcsForceList !== "boolean")
      throw Error("Set vcsForceList to a boolean.");
    const forceList = args.vcsForceList === true;
    const configuredInvocations = args.vcsInvocationBreakpoints == null ? undefined
      : readInvocationBreakpoints(args.vcsInvocationBreakpoints, this.root);
    const checkpoint = args.checkpointPath;
    if (checkpoint !== undefined && (typeof checkpoint !== "string" || !checkpoint.trim()))
      throw Error("Specify a VCS saved-state file.");
    this.program = resolve(this.root, args.program);
    const archivePath = typeof checkpoint === "string" ? resolve(this.root, checkpoint) : undefined;
    const isArchive = archivePath !== undefined && (await stat(archivePath)).isDirectory();
    if (args.relocateCheckpoint !== undefined &&
        (typeof args.relocateCheckpoint !== "boolean" || (args.relocateCheckpoint && !isArchive)))
      throw Error("Set relocateCheckpoint with a Wave Workbench VCS checkpoint archive.");
    const settings = parseLiveLaunch({
      workingDirectory: args.cwd, plusargs: args.plusargs, stimulusFiles: args.stimulusFiles,
    });
    const cwd = resolve(this.root, settings.workingDirectory ?? ".");
    const sequenceRecording = args.vcsUvmSequenceThreadRecording as Body | undefined;
    if (sequenceRecording !== undefined &&
        (!sequenceRecording || typeof sequenceRecording !== "object" || Array.isArray(sequenceRecording) ||
         typeof sequenceRecording.directory !== "string" || !sequenceRecording.directory.trim() ||
         typeof sequenceRecording.scope !== "string" || !assertionPath.test(sequenceRecording.scope) ||
         args.vcsRecordUvmSequenceThreads !== true))
      throw Error("Specify a recording directory and a VCS scope with sequence thread recording enabled.");
    const factoryRecording = args.vcsUvmFactoryRecording as Body | undefined;
    if (factoryRecording !== undefined &&
        (!factoryRecording || typeof factoryRecording !== "object" || Array.isArray(factoryRecording) ||
         typeof factoryRecording.directory !== "string" || !factoryRecording.directory.trim() ||
         /[\r\n\0]/.test(factoryRecording.directory) ||
         typeof factoryRecording.scope !== "string" || !assertionPath.test(factoryRecording.scope)))
      throw Error("Specify a new UVM factory recording directory and a VCS scope.");
    const classes = args.vcsUvmFactoryClasses;
    if (classes !== undefined) {
      if (!Array.isArray(classes) || classes.length > 8 ||
          !classes.every(name => typeof name === "string" && vcsFactoryClass.test(name)))
        throw Error("Specify up to eight vcsUvmFactoryClasses as scope::class.");
      this.factoryClasses = [...new Set(classes)];
    }
    const files = [...new Set(settings.stimulusFiles?.map(file => resolve(cwd, file)))].sort();
    const build = isArchive || checkpoint === undefined ? await vcsBuildIdentity(this.program) : undefined;
    const runtimeArgs = forceList ? ["-force_list", ...(settings.plusargs ?? [])] : settings.plusargs ?? [];
    const runtime = build ? await vcsRuntimeIdentity(cwd, runtimeArgs, files) : undefined;
    const configuredSources = readSourcePathMappings(args.sourcePathMappings, this.root);
    const archive = isArchive && build && runtime
      ? await readArchive(archivePath, build, runtime, args.relocateCheckpoint === true, configuredSources) : undefined;
    const invocationPoints = configuredInvocations ?? archive?.invocationBreakpoints ?? [];
    const project = typeof args.breakpointProject === "string"
      ? await readWaveProject(resolve(this.root, args.breakpointProject)) : undefined;
    const projectItems = readSimulationBreakpoints(project?.view.simulationBreakpoints).filter(point => point.enabled);
    const relativeDelays = new Map(projectItems.flatMap(point => point.kind === "relative" && point.timeFs !== "0"
      ? [[projectTimeBreakpointKey(point), point.timeFs] as const] : []));
    const archivedRelativeTimes = new Map(archive?.relativeTimeBreakpoints?.filter(([, key]) => relativeDelays.has(key)));
    let restoredRelativeTimes: ReadonlySet<string> | undefined;
    this.buildIdentity = build;
    this.runtimeIdentity = runtime;
    if (args.vcsKeepFuture !== undefined && typeof args.vcsKeepFuture !== "boolean")
      throw Error("Set vcsKeepFuture to a boolean.");
    if (args.vcsUndoHistory !== undefined && typeof args.vcsUndoHistory !== "boolean")
      throw Error("Set vcsUndoHistory to a boolean.");
    this.recordMotionHistory = args.vcsUndoHistory === true;
    this.keepFuture = args.vcsKeepFuture === true || this.recordMotionHistory;
    this.programDirectory =
      typeof args.sourceDirectory === "string"
        ? resolve(this.root, args.sourceDirectory)
        : dirname(resolve(this.root, args.program));
    const localSource = typeof args.sourceDirectory === "string" ? this.programDirectory : cwd;
    const savedSources = archive?.sourceDirectories;
    const compiledSource = args.relocateCheckpoint === true
      ? savedSources?.compiled ?? archive?.runtime?.workingDirectory ?? localSource
      : savedSources?.local === localSource ? savedSources.compiled : localSource;
    this.sourceDirectories = { compiled: compiledSource, local: localSource };
    const explicitSources = archive?.sourcePathMappings ?? configuredSources;
    this.sourcePathMappings = {
      ...(compiledSource !== localSource && { [compiledSource]: localSource }), ...explicitSources,
    };
    this.nativeSourcePathMappings = reverseSourcePathMappings(this.sourcePathMappings);
    if (args.vcsBuildManifest !== undefined) {
      if (typeof args.vcsBuildManifest !== "string" || !args.vcsBuildManifest.trim())
        throw Error("Specify a VCS build source manifest.");
      const hashes = await readVcsBuildSources(resolve(this.root, args.vcsBuildManifest), build ?? await vcsBuildIdentity(this.program));
      for (const [compiled, digest] of hashes) {
        const local = this.file(compiled);
        const earlier = this.factoryBuildSources.get(local);
        if (earlier !== undefined && earlier !== digest)
          throw Error("Different compiled sources are mapped to " + local + ".");
        this.factoryBuildSources.set(local, digest);
      }
    }
    this.stopOnEntry = args.stopOnEntry !== false;
    const assertions = readAssertionBreakpoints(args.vcsAssertionBreakpoints ?? archive?.assertionBreakpoints ?? []);
    const solvers = readSolverBreakpoints(args.vcsSolverBreakpoints ?? archive?.solverBreakpoints ?? []);
    if (args.signals !== undefined) {
      if (
        !Array.isArray(args.signals) ||
        args.signals.length > maxVcsWatches ||
        !args.signals.every(
          (name) => typeof name === "string" && /^[\w$.[\]-]+$/.test(name),
        )
      )
        throw Error(`Set signals to at most ${maxVcsWatches} VCS hierarchical paths.`);
      this.defaultSignals = [...new Set(args.signals as string[])];
    }
    this.openWaveCapture = args.waveformView === "panel" || args.waveformView === "editor" || args.waveformView === "docked";
    const listPath = args.vcsWaveSignalList;
    if (listPath !== undefined && (typeof listPath !== "string" || !listPath.trim()))
      throw Error("Set vcsWaveSignalList to the path of an nWave signal list.");
    const initialList = typeof listPath === "string"
      ? await readFile(resolve(this.root, listPath), "utf8").then(readVcsWaveSignalList)
      : undefined;
    await this.ucli.invoke(
      {
        action: "open",
        program: args.program,
        cwd: args.cwd,
        plusargs: args.plusargs,
        forceList,
        checkpointPath: archive ? undefined : checkpoint,
        reverse: archive !== undefined || checkpoint === undefined,
        keepFuture: this.keepFuture,
        interruptible: true,
      },
      this.lifetime.signal,
    );
    if ((archive || checkpoint === undefined) && !this.ucli.status().reverseStep)
      throw Error(
        "Reverse debugging requires a VCS -debug_access+reverse build and runtime license.",
      );
    await this.refresh();
    if (this.ucli.status().checkpoint)
      this.startupLibraries = await vcsMappedLibraries(this.simulatorPid);
    if (archive && archivePath) {
      const startup = archive.startupLibraries;
      if (startup && this.startupLibraries) {
        const saved = new Map(startup);
        const launched = new Map(this.startupLibraries);
        const mismatch = startup.find(([file, digest]) => launched.get(file) !== digest) ??
          this.startupLibraries.find(([file]) => !saved.has(file));
        if (mismatch)
          throw Error("The VCS checkpoint was saved with different startup libraries: " + mismatch[0]);
      }
      this.startupLibraries = startup ?? this.startupLibraries;
      this.archiveLibraries = archive.mappedLibraries;
      restoredRelativeTimes = await this.ucli.importCheckpointArchive(
        resolve(archivePath, "state.ses"), archive.checkpoint, this.keepFuture, this.lifetime.signal,
        new Map([...archivedRelativeTimes].map(([id, key]) => [id, relativeDelays.get(key)!])),
      );
      if (archive.temporaryConstraints?.length) {
        await this.ucli.detectRestoredSolver(this.lifetime.signal);
        const live = this.ucli.status().solverActive
          ? new Set((await this.call("solverTemporaryBlocks")).split("\n"))
          : undefined;
        for (const [block, details] of archive.temporaryConstraints) {
          if (!live || live.has(block)) this.temporaryConstraints.set(block, details);
        }
        this.restoredConstraintPosition = !live;
        this.editedTemporaryConstraints = true;
      }
      this.archiveCounts = new Map(archive.counts);
      this.archiveHitTicks = new Map(archive.hitTicks);
      this.archiveBase = archive.checkpoint;
      this.checkpointCounts.set(archive.checkpoint, new Map());
      this.archiveEarlierCounts = new Map(archive.earlierCounts?.map(
        ([id, counts]) => [id, new Map(counts)],
      ));
      this.archiveCheckpointHitTicks = new Map(archive.checkpointHitTicks?.map(
        ([id, ticks]) => [id, new Map(ticks)],
      ));
      for (const id of this.archiveEarlierCounts.keys()) this.checkpointCounts.set(id, new Map());
      for (const [id, position] of archive.manualSolverPositions ?? []) this.manualSolverPositions.set(id, position);
      this.manualSolverPosition = this.manualSolverPositions.get(archive.checkpoint);
      if (archive.breakpointHistory)
        this.loadArchivedHitHistory(archive.breakpointHistory, archive.checkpoint);
      const live = await this.pruneBreakpointHistory();
      if (this.recordMotionHistory && archive.motionHistory) {
        const history = availableMotionHistory(archive.motionHistory, live);
        if (history) {
          this.motionHistory = history.checkpoints;
          this.motionIndex = history.index;
        }
        if (history?.checkpoints.length !== archive.motionHistory.checkpoints.length)
          this.event("output", { category: "console", output: "VCS retained only part of the saved simulation command history.\n" });
      }
      await this.refresh();
    }
    const checkpointDepth = isVcsCheckpointDepth(requestedDepth) ? requestedDepth : archive?.checkpointDepth;
    if (checkpointDepth !== undefined)
      await this.ucli.configureCheckpointDepth(checkpointDepth, this.lifetime.signal);
    if (archive && (archive.tick !== this.tick || archive.scale !== this.scale))
      throw Error("VCS did not restore the saved simulation position.");
    for (const point of archive?.threadBreakpoints ?? []) {
      const restored = await this.setThreadBreakpoint(point, true);
      await this.bindArchivedBreakpoint(threadBreakpointKey(point), String(restored.id));
    }
    const nativeInvocations = invocationPoints.map(point => ({
      ...point, file: this.nativeSourceFile(point.file),
      ...(point.entry && { entry: { ...point.entry, file: this.nativeSourceFile(point.entry.file) } }),
    }));
    for (const [key, point] of new Map(nativeInvocations.map(point => [invocationBreakpointKey(point), point]))) {
      const id = point.entry
        ? await this.call("atSource", { path: point.entry.file, line: String(point.entry.line) })
        : await this.call("atTask", { path: point.routine });
      if (!nativeId.test(id)) throw Error("VCS did not bind the invocation breakpoint for " + point.routine + ".");
      this.invocationBreakpoints.set(Number(id), point);
      this.bindArchivedHits(key, id);
    }
    for (const path of new Set<string>(assertions)) {
      const id = await this.call("atAssertion", { path });
      if (!nativeId.test(id)) throw Error("VCS did not bind assertion " + path + ".");
      this.assertionBreakpoints.set(id, path);
      this.bindArchivedHits(JSON.stringify(["assertion", path]), id);
    }
    for (const serial of new Set<number>(solvers)) {
      const id = await this.call("atSolver", { serial: String(serial) });
      if (!nativeId.test(id)) throw Error("VCS did not bind randomize call " + serial + ".");
      this.solverBreakpoints.set(id, serial);
      this.bindArchivedHits(JSON.stringify(["solver", serial]), id);
    }
    if (this.ucli.status().checkpoint && this.tick === "0") {
      const checkpoints = await this.call("checkpoints");
      for (const entry of checkpoints.matchAll(/^\s*(\d+):\s*Time\s*:\s*0\s+\w+\s+Descr\s*:\s*automatic time checkpoint\s*$/gm))
        this.checkpointCounts.set(entry[1], new Map());
    }
    if (args.vcsRecordUvmSequenceThreads === true) {
      await this.call("recordUvmSequenceThreads");
      this.sequenceRecording = true;
    }
    if (sequenceRecording) {
      const directory = resolve(cwd, sequenceRecording.directory as string);
      await mkdir(directory);
      const file = resolve(directory, "sequences.fsdb");
      await this.call("recordTransactionFsdb", { path: file, scope: sequenceRecording.scope });
      if (!(await stat(file)).isFile()) throw Error("VCS did not create the sequence FSDB.");
      this.sequenceFsdb = file;
    }
    if (factoryRecording) {
      const directory = resolve(cwd, factoryRecording.directory as string);
      await mkdir(directory);
      const staging = resolve(directory, ".recording");
      await mkdir(staging);
      this.factoryRecording = { directory, staging, scope: factoryRecording.scope as string, files: new Map(), serial: 0 };
      this.factoryPass = 1;
      await this.startFactoryFsdb(this.factoryRecording);
      await this.call("recordUvmFactoryCreations", { classes: this.factoryClasses });
      this.factoryHistory.enabled = true;
    }
    if (projectItems.length) {
      for (const item of projectItems) {
        if (item.kind === "source") {
          const hitCondition = breakpointHitCondition(item);
          const runtimeFile = resolve(cwd, item.file);
          const file = args.sourceDirectory === undefined && existsSync(runtimeFile)
            ? runtimeFile : this.file(item.file);
          const nativeFile = await this.verifySourceFile(file);
          const id = await this.call("atSource", {
            path: nativeFile, line: String(item.line),
            instance: item.instance, condition: item.condition, hitCondition,
            objectPath: item.objectPath, objectId: item.objectId,
            ...(item.columns ? { startColumn: String(item.columns[0]), endColumn: String(item.columns[1]) } : {}),
            ...(item.macro ? { macroIndex: String(item.macro.index), macroOffset: String(item.macro.offset) } : {}),
            ...(hitCondition ? { trackHitCount: true } : {}),
          });
          if (!nativeId.test(id)) throw Error("VCS did not bind source breakpoint " + file + ":" + item.line);
          this.projectBreakpoints.add(id);
          const key = JSON.stringify(["project-source", isAbsolute(item.file)
            ? { ...item, file: this.nativeSourceFile(item.file) } : item]);
          this.projectBreakpointKeys.set(id, key);
          await this.bindArchivedBreakpoint(key, id);
        } else if (item.kind === "signal") {
          let signal = item.signal;
          if (item.bitOffset !== undefined) {
            const type = await this.call("packedSignalType", { path: item.signal });
            if (item.partSelect) {
              const left = vcsPackedBitPath(item.signal, item.bitOffset + item.bitWidth! - 1, type);
              const right = vcsPackedBitPath(item.signal, item.bitOffset, type);
              const boundary = left.lastIndexOf("[");
              if (left.slice(0, boundary) !== right.slice(0, right.lastIndexOf("[")))
                throw Error("Breakpoint part-select crosses a packed dimension of " + item.signal);
              signal = left.slice(0, -1) + ":" + right.slice(right.lastIndexOf("[") + 1);
            } else {
              signal = vcsPackedBitPath(item.signal, item.bitOffset, type, item.bitWidth);
            }
          }
          const hitCondition = breakpointHitCondition(item);
          const id = await this.call("atSignal", { path: signal, edge: item.edge,
            condition: item.condition, hitCondition, ...(hitCondition ? { trackHitCount: true } : {}) });
          if (!nativeId.test(id)) throw Error("VCS did not bind signal breakpoint " + signal);
          this.projectBreakpoints.add(id);
          const key = JSON.stringify(["project-signal", item]);
          this.projectBreakpointKeys.set(id, key);
          await this.bindArchivedBreakpoint(key, id);
        } else {
          const relative = item.kind === "relative";
          if (relative && item.timeFs === "0") continue;
          const key = projectTimeBreakpointKey(item);
          const savedId = relative
            ? [...archivedRelativeTimes].find(([, savedKey]) => savedKey === key)?.[0]
            : undefined;
          let id: string;
          if (savedId !== undefined) {
            archivedRelativeTimes.delete(savedId);
            // Allocate a disabled ID for earlier hits of a consumed native stop.
            id = restoredRelativeTimes?.has(savedId)
              ? savedId : await this.call("atTime", { time: "0fs", disabled: true });
          } else {
            id = await this.call("atTime", {
              time: this.timeArgument(item.timeFs), relative,
              repeat: item.kind === "relative" && item.repeat,
              condition: item.condition, once: item.once, skip: item.skip === undefined ? undefined : String(item.skip),
            });
          }
          if (!nativeId.test(id)) throw Error("VCS did not bind time breakpoint at " + item.timeFs + " fs");
          this.projectBreakpoints.add(id);
          this.projectBreakpointKeys.set(id, key);
          if (relative) this.relativeTimeBreakpoints.set(id, key);
          this.bindArchivedHits(key, id);
        }
      }
    }
    if (this.replayHdlForces) {
      for (const force of restart?.forces ?? []) {
        try {
          await this.applyHdlForce(force, false);
          this.hdlForces.push(force);
        } catch (error) {
          this.lifetime.signal.throwIfAborted();
          this.event("output", { category: "stderr", output:
            "VCS restart could not replay " + force.mode + " for " + force.path + " at " + force.at + " fs. " + String(error) + "\n" });
        }
      }
    }
    if (initialList || restart?.paths.length) {
      if (restart) this.fieldWavePass = restart.pass;
      const result = await this.loadWaveSignalList(initialList, true, restart);
      this.loadedStartupWaveList = true;
      if (result.skipped.length)
        this.event("output", { category: "console", output:
          "Unsupported VCS signal list rows: " + result.skipped.slice(0, 12).join(", ") + "\n" });
      if (result.unmatched.length)
        this.event("output", { category: "console", output:
          "No VCS signals match " + result.unmatched.slice(0, 8).join(", ") + ".\n" });
    }
    if (restart?.omitted)
      this.event("output", { category: "console", output:
        "Reselect " + restart.omitted + " run-specific waveform channels after VCS restart.\n" });
  }

  waveRestartState(): VcsWaveRestartState | undefined {
    const forces = this.replayHdlForces ? this.hdlForces.slice() : [];
    if (!this.sequenceFieldWave && !forces.length) return;
    const paths = this.portableWavePaths();
    return { paths, layout: this.sequenceFieldWave?.signalLayout,
      pass: this.sequenceFieldWave?.pass ?? 0, omitted: this.waveTargets.size - paths.length,
      ...(forces.length && { forces }) };
  }

  private async applyHdlForce(force: HdlForce, immediate: boolean) {
    const at = this.timeArgument(force.at);
    if (BigInt(force.at) < this.timeFs()) throw Error("The requested HDL force time has already passed.");
    return this.call("forceHdlValue", {
      path: force.path, mode: force.mode, value: force.value, kind: force.kind,
      at: immediate && !force.points && !force.repeat ? undefined : at,
      cancel: force.cancel === undefined ? undefined : this.timeArgument(force.cancel),
      points: force.points?.map(point => ({ value: point.value, at: this.timeArgument(point.at) })),
      repeat: force.repeat === undefined ? undefined : this.timeArgument(force.repeat),
    });
  }

  private async hdlForceTarget(args: Body) {
    if (typeof args.path !== "string") throw Error("Select a VCS HDL signal.");
    const expression = args.path.trim();
    const selectionRef = typeof args.memoryReference === "string" ? args.memoryReference : "";
    const watch = /^wave-vcs-watch:(\d+):(\d+)$/.exec(selectionRef);
    const arrayParent = /^wave-vcs-array:(\d+)$/.exec(selectionRef);
    const reference = Number(arrayParent?.[1] ?? args.parentReference);
    const array = this.arrayReferences.get(reference);
    const object = this.objectReferences.get(reference);
    const aggregate = this.aggregateReferences.get(reference);
    let frame = aggregate?.frame ?? array?.scopeFrame ?? array?.frame ?? this.frame(reference - 2);
    let boundPath = expression;
    if (watch) {
      const frameId = Number(watch[2]);
      frame = this.frame(frameId);
      const binding = this.watchedFrameValues.get(frameId)?.get(expression);
      if (Number(watch[1]) !== this.objectBrowsePause || !frame || !binding)
        throw Error("Reselect the VCS Watch expression at the current pause.");
      boundPath = binding.path;
    }
    if (object || (reference > 2 && !frame && !array && !aggregate) || (arrayParent && !array))
      throw Error("Select a static VCS HDL signal or array element at the current pause.");
    if (aggregate && !this.aggregateMemberPath(aggregate, expression))
      throw Error("Select a member of the current VCS aggregate.");
    if (array) {
      const index = expression.startsWith(array.path) && /^\[(-?\d+)\]$/.exec(expression.slice(array.path.length));
      const subscript = index ? Number(index[1]) : NaN;
      const [{ first, last }] = array.dimensions;
      if (array.dimensions.length !== 1 || !Number.isSafeInteger(subscript) ||
          subscript < Math.min(first, last) || subscript > Math.max(first, last))
        throw Error("Select an individual element within this VCS array.");
    }
    const candidates = [boundPath];
    if (frame && !frame.assertionScope && await this.staticReference(frame.name, true))
      candidates.push(frame.name + "." + boundPath);
    for (const path of candidates) {
      const selection = vcsWaveSignalPath(path);
      if (!selection) continue;
      const output = await this.call("forceTargetKind", { path: selection.target }).catch(() => "");
      const targetKind = /^WW_FORCE_TARGET (static|collection|object)$/m.exec(output)?.[1];
      if (targetKind === "collection") throw Error("VCS does not support Freeze or Release on dynamic array, queue, or associative array elements.");
      if (targetKind === "object") throw Error("VCS does not support Freeze or Release on class members. Use Set Value to deposit an editable member.");
      if (targetKind !== "static") continue;
      const value = parseVcsDebugValue(await this.call("readDebugValue", { path }).catch(() => ""));
      if (value?.kind === "string") throw Error("VCS supports Deposit on strings. Freeze and Release require an HDL value that supports force.");
      if (value && isVcsEditableValue(value.kind, value.value)) return {
        path, ...value, pause: this.objectBrowsePause,
      };
    }
    throw Error("Select a qualified VCS HDL signal or scalar array element that supports force.");
  }

  private async changeHdlForce(args: Body) {
    const { path, mode, value, cancelFs, points, repeatFs, clock } = args;
    if (typeof path !== "string" || !vcsWaveSignalPath(path))
      throw Error("Specify a fully qualified VCS HDL signal path.");
    if (mode !== "freeze" && mode !== "deposit" && mode !== "release")
      throw Error("Choose Freeze, Deposit, or Release.");
    if (args.pause !== undefined && args.pause !== this.objectBrowsePause)
      throw Error("The simulation moved. Reselect the VCS HDL signal before changing its value.");
    const selected = args.pause === undefined ? undefined : await this.hdlForceTarget({ path });
    const now = this.timeFs();
    const at = args.timeFs === undefined ? String(now) : this.hdlForceTime(args.timeFs, now);
    const force: HdlForce = { path, mode, at };
    if (selected?.kind === "real" || selected?.kind === "enum") force.kind = selected.kind;
    if (mode === "release" && [cancelFs, points, repeatFs, clock].some(option => option !== undefined))
      throw Error("Release accepts only a simulation time.");
    if (clock !== undefined) {
      if (mode !== "freeze" || points !== undefined || repeatFs !== undefined || value !== undefined ||
          !clock || typeof clock !== "object") throw Error("Choose Freeze and supply only clock settings.");
      const { startValue, periodFs, highFs } = clock as Body;
      if ((startValue !== "0" && startValue !== "1") || typeof periodFs !== "string" || !cleanTime.test(periodFs) ||
          typeof highFs !== "string" || !cleanTime.test(highFs)) throw Error("Specify the clock level, period, and high time.");
      const high = BigInt(highFs);
      const period = BigInt(periodFs);
      if (high <= 0n || high >= period) throw Error("The clock high time must be between zero and its period.");
      const edge = BigInt(at) + (startValue === "1" ? high : period - high);
      force.value = startValue;
      force.points = [{ value: startValue === "1" ? "0" : "1", at: String(edge) }];
      force.repeat = periodFs;
    } else if (mode !== "release") {
      const literal = (entry: unknown) => {
        if (typeof entry !== "string" || entry.length > 4096)
          throw Error("Enter a VCS force value literal.");
        if (force.kind === "real") {
          if (!vcsDebugReal.test(entry) || !Number.isFinite(Number(entry))) throw Error("Enter a finite real value.");
        } else if (selected?.names.includes(entry)) {
          return entry;
        } else if (!vcsForceValue.test(entry)) {
          throw Error("Enter a Verilog integral literal or a declared enum name.");
        } else if (selected && /^-?\d[\d_]*$/.test(entry)) {
          const width = selected.value.length - 2;
          return width + "'b" + BigInt.asUintN(width, BigInt(entry.replaceAll("_", ""))).toString(2);
        }
        return entry;
      };
      force.value = literal(value);
      if (points !== undefined) {
        if (!Array.isArray(points)) throw Error("Specify additional force values and times.");
        let previous = BigInt(at);
        force.points = points.map(point => {
          const at = this.hdlForceTime(point?.timeFs, now);
          if (BigInt(at) <= previous)
            throw Error("The force waveform times must increase strictly.");
          previous = BigInt(at);
          return { value: literal(point.value), at };
        });
      }
      if (repeatFs !== undefined) {
        if (typeof repeatFs !== "string" || !cleanTime.test(repeatFs) ||
            BigInt(repeatFs) <= BigInt(force.points?.at(-1)?.at ?? at) - BigInt(at))
          throw Error("The repeat period must exceed the span of the force waveform.");
        force.repeat = repeatFs;
      }
    }
    if (cancelFs !== undefined) {
      const cancel = this.hdlForceTime(cancelFs, now);
      if (BigInt(cancel) <= BigInt(at))
        throw Error("The force release time must follow the start time.");
      force.cancel = cancel;
    }
    const immediate = BigInt(at) === now;
    this.recordForwardFields = immediate;
    try {
      const output = await this.applyHdlForce(force, immediate);
      if (this.replayHdlForces) this.hdlForces.push(force);
      if (immediate && this.sequenceFieldWave && !this.sequenceFieldWave.closed) {
        for (const probe of this.fieldProbes.values()) {
          const target = this.waveTargets.get(probe.path);
          if (probe.kind !== "bits" || !target || !isDesignWaveTarget(target)) continue;
          const raw = await this.call("readWaveValue", { path: target.target, kind: probe.kind }).catch(() => "?");
          const bits = decodeWaveValue(raw, probe.kind, probe.width);
          if (typeof bits === "string" && bits.length === probe.width) {
            const sample = probe.projection ? projectWaveValue(bits, probe.projection) : bits;
            this.sequenceFieldWave.record(this.tick, this.scale, probe.path, sample);
          }
        }
      }
      if (immediate) this.event("invalidated", { areas: ["variables"] });
      return { output, timeFs: at };
    } finally {
      this.recordForwardFields = false;
    }
  }

  private hdlForceTime(value: unknown, now: bigint) {
    if (typeof value !== "string" || !/^\+?\d{1,30}$/.test(value))
      throw Error("Specify a simulation time or a relative delay in integer femtoseconds.");
    return value.startsWith("+") ? String(now + BigInt(value)) : value;
  }

  private async findHdlForces({ scope, level }: Body) {
    if (scope !== undefined && (typeof scope !== "string" || !vcsDesignScope.test(scope)))
      throw Error("Specify a qualified VCS HDL scope.");
    if (level !== undefined && (!scope || typeof level !== "number" || !Number.isSafeInteger(level) ||
        level < 0 || level > 2147483647)) throw Error("Specify a nonnegative hierarchy depth for the scope.");
    try {
      const output = await this.call("findHdlForces", { scope, level: level === undefined ? undefined : String(level) });
      const forces: VcsActiveForce[] = [];
      const other: string[] = [];
      for (const line of output.split("\n")) {
        if (!line.trim()) continue;
        const match = /^\s*\{(.*)\}\s+(\S+)\s+(.+?)\s+(Design|External)\s*$/.exec(line);
        if (!match) other.push(line);
        else {
          const [, path, mode, value, origin] = match;
          forces.push({ path, mode, value, origin, report: line });
        }
      }
      return { output, forces, other, timeFs: String(this.timeFs()) };
    } catch (error) {
      if (/FIND-FORCE-NO-CAP|needs -force_list/.test(String(error)))
        throw Error("Enable vcsForceList in the VCS launch configuration to query active forces.");
      throw error;
    }
  }

  private portableWavePaths() {
    return [...this.waveTargets.values()]
      .filter(target => isDesignWaveTarget(target) && vcsWaveSignalPath(target.path))
      .map(({ path }) => path);
  }

  get supportsStepBack() {
    return this.ucli.status().reverseStep;
  }

  private timeFs() {
    return BigInt(this.tick) * femtosecondsPerTick(this.scale);
  }

  private timeArgument(timeFs: unknown) {
    if (typeof timeFs !== "string" || !cleanTime.test(timeFs))
      throw Error("Specify the simulation time as integer femtoseconds.");
    const quantization = femtosecondsPerTick(this.scale);
    if (BigInt(timeFs) % quantization)
      throw Error("The selected time falls between two VCS ticks.");
    return timeFs + "fs";
  }

  private async call(action: string, args: Body = {}) {
    const outcome = await this.ucli.invoke(
      { action, ...args },
      this.lifetime.signal,
    );
    if (!("output" in outcome) || outcome.output === undefined)
      throw Error("The VCS command returned no reply.");
    return outcome.output;
  }

  private async refresh() {
    const fields = new Map(
      (await this.call("position")).split("\n").flatMap((line) => {
        const entry = /^(\w+):\s*(.*)$/.exec(line);
        return entry ? [[entry[1], entry[2].trim()] as const] : [];
      }),
    );
    const tick = fields.get("time");
    const scale = fields.get("timePrecision")?.replace(/\s+/g, "");
    if (!tick || !cleanTime.test(tick) || !scale)
      throw Error(
        "VCS did not report the current simulation time and precision.",
      );
    this.tick = tick;
    this.scale = scale;
    const pid = fields.get("pid");
    this.simulatorPid = pid && /^[1-9]\d*$/.test(pid) ? pid : undefined;
    const file = fields.get("activeFile");
    const frame = fields.get("activeFrame") ?? "";
    this.current = file
      ? {
          native: nativeId.test(frame) ? Number(frame) : -1,
          file: this.file(file),
          line: Number(fields.get("activeLine") ?? 0),
          column: Number(fields.get("startCol") ?? 0),
          name: fields.get("activeScope") || "VCS simulation",
        }
      : undefined;
    this.currentThread = Number(fields.get("activeThread")) || 1;
    this.stoppedAssertion = undefined;
    this.nativeThreadStack = undefined;
    this.moduleFrameReads = false;
    const domain = fields.get("activeDomain");
    this.svtbFrameReads = (domain === "TB" || domain === "RandomizeCall") && fields.get("hasTB") === "1" &&
      nativeId.test(frame) && Number(fields.get("activeThread")) > 0;
    const pureVerilog = fields.get("activeDomain") === "Verilog" && fields.get("hasTB") === "0";
    if (this.current && this.current.line > 0 && !nativeId.test(frame) &&
        (pureVerilog || [...this.invocationBreakpoints.values()].some(point => this.isSourceEntry(point, this.current)))) {
      const { thread, frames } = await this.currentNativeThread().catch(() => ({ thread: undefined, frames: [] }));
      const top = frames[0];
      if (thread && top?.name === this.current.name && top.file === this.current.file) {
        this.current.native = top.native;
        this.currentThread = thread;
        this.nativeThreadStack = frames;
        this.moduleFrameReads = pureVerilog;
      }
    }
    this.firstFrameId += this.frames.length;
    this.frames = [];
    this.nativeThreads.clear();
    this.watchedObjects.clear();
    this.watchedScalarValues.clear();
    this.watchedFrameValues.clear();
    this.watchedArrays.clear();
    this.objectReferences.clear();
    this.aggregateReferences.clear();
    this.arrayReferences.clear();
    this.objectBrowsePause++;
  }

  private file(file: string) {
    return isAbsolute(file) ? mapRegressionSource(resolve(file), this.sourcePathMappings)
      : resolve(this.programDirectory, file);
  }

  private nativeSourceFile(file: string) {
    return mapRegressionSource(file, this.nativeSourcePathMappings);
  }

  private async verifySourceFile(file: string) {
    const native = this.nativeSourceFile(file);
    if (native !== file) {
      if (this.file(native) !== file)
        throw Error("This local source is shadowed by another VCS source path mapping: " + file);
      const digest = this.runtimeIdentity?.files.find(([entry]) => file === entry)?.[1];
      if (digest && digest !== await waveformHash(file).catch(() => undefined))
        throw Error("The relocated VCS source differs from the saved stimulusFiles contents.");
    }
    return native;
  }

  private parseStack(output: string): Frame[] {
    return [...output.matchAll(/^\s*(\d+)\s*:\s*-line\s+(\d+)\s+-file\s+(.+?)\s+-scope\s+(.*)$/gm)]
      .reverse().map(row => ({
        native: Number(row[1]), name: row[4].trim(), file: this.file(row[3].replace(/^\{(.*)\}$/, "$1")),
        line: Number(row[2]), column: 0,
      }));
  }

  private isSourceEntry(point: InvocationBreakpoint, position?: Frame) {
    return point.entry && position?.name === point.routine &&
      this.nativeSourceFile(position.file) === point.entry.file && position.line === point.entry.line;
  }

  private async currentNativeThread() {
    const output = await this.call("threads");
    const current = /^thread #(\d+)\s*:[^\r\n]*\bCURRENT\s*$/m.exec(output);
    if (!current) return { thread: undefined, frames: [] };
    const description = output.slice(current.index + current[0].length).split(/^thread #\d+/m, 1)[0];
    return { thread: Number(current[1]), frames: this.parseStack(description) };
  }

  private selectActiveFrame() {
    return this.nativeThreadStack || this.svtbFrameReads
      ? this.call("thread", { thread: String(this.currentThread) })
      : this.call("activeScope");
  }

  private async runToBreakpoint(action: string, args: Body) {
    for (;;) {
      const motion = await this.ucli.invoke({ action, ...args }, this.lifetime.signal);
      if (!("output" in motion) || motion.output === undefined)
        throw Error("The VCS command returned no reply.");
      const output = motion.output;
      const solverLocation = "solverActive" in motion && motion.solverActive && "location" in motion
        ? motion.location : undefined;
      const ids = [...new Set([...output.matchAll(nativeStopPattern)].map(match => Number(match[1])))];
      const candidates = ids.filter(id => this.invocationBreakpoints.has(id));
      if (!candidates.length || /\b(?:INT-2|UCLI-REV-(?:RS|START))\b/.test(output)) return { output, ids, solverLocation };

      const needsEntryStack = candidates.some(id => this.invocationBreakpoints.get(id)?.entry);
      if (!needsEntryStack) await this.call("activeScope");
      let stack = this.parseStack(await this.call("stack"));
      if (!stack.length && needsEntryStack) stack = (await this.currentNativeThread()).frames;
      const [routine, caller] = stack;
      const remaining = ids.filter(id => {
        const point = this.invocationBreakpoints.get(id);
        return !point || (routine?.name === point.routine && caller &&
          this.nativeSourceFile(caller.file) === point.file && caller.line === point.line);
      });
      // Only continue uninterrupted run operations. A statement step can pause
      // at the same position even when the invocation breakpoint did not match.
      if (remaining.length || !["run", "runToTime", "reverseContinue"].includes(action))
        return { output, ids: remaining, solverLocation };
    }
  }

  private stopped(reason: string, hitBreakpointIds?: number[], assertions?: AssertionStop[],
    restored = false, solver?: SolverStop, threadStops?: ThreadStop[]) {
    this.stoppedAssertion = assertions?.[0]?.path;
    for (const stop of assertions ?? []) {
      const label = restored ? "Recorded assertion failure" : "Assertion failure";
      this.event("output", { category: "console", output: label + " · " + stop.path + "\n" +
        (stop.report ? stop.report + "\n" : "") });
    }
    if (solver) {
      const label = restored ? "Recorded constraint solver stop" : "Constraint solver stop";
      this.event("output", { category: "console", output: label + " · randomize #" + solver.serial + "\n" +
        solver.report + "\n" });
    }
    const threadLabels = hitBreakpointIds?.flatMap(id => {
      const stop = this.threadBreakpoints.get(String(id));
      if (!stop) return [];
      const event = threadStops?.find(hit => hit.id === id)?.event ?? stop.event;
      const label = event === "enter" ? " entered" : event === "end" ? " ended" : " breakpoint";
      return ["VCS thread " + stop.threadId + label];
    });
    const text = solver ? "Constraint solver · randomize #" + solver.serial :
      [...assertions?.map(stop => stop.path) ?? [], ...threadLabels ?? []].join(", ");
    this.event("stopped", {
      reason,
      threadId: this.currentThread,
      allThreadsStopped: true,
      description: "VCS · " + this.tick + " × " + this.scale,
      ...(hitBreakpointIds?.length ? { hitBreakpointIds } : {}),
      ...(text ? { text } : {}),
    });
  }

  private activeBreakpointIds() {
    return new Set([...this.projectBreakpoints, ...this.assertionBreakpoints.keys(), ...this.solverBreakpoints.keys(),
      ...this.threadBreakpoints.keys(),
      ...[...this.invocationBreakpoints.keys()].map(String),
      ...[...this.breakpoints.values()].flatMap(file => [...file.values()])]);
  }

  private get tracksHitPath() {
    return this.keepFuture || this.archiveBase !== undefined;
  }

  private loadArchivedHitHistory(history: ArchivedHitHistory, base: string) {
    const hits = new Map<string, BreakpointHit>();
    const assertions = new Map(history.assertions);
    const solvers = new Map(history.solvers);
    for (const [checkpoint, tick, keys] of history.hits) {
      const hit = { checkpoint, tick: BigInt(tick), ids: [],
        assertions: assertions.get(checkpoint), solver: solvers.get(checkpoint) };
      hits.set(checkpoint, hit);
      for (const key of new Set(keys)) {
        const matching = this.archiveHitsByBreakpoint.get(key) ?? [];
        matching.push(hit);
        this.archiveHitsByBreakpoint.set(key, matching);
      }
    }
    this.breakpointHistory = [...hits.values()];
    for (const [checkpoint, stops] of history.threadStops ?? []) {
      const hit = hits.get(checkpoint);
      if (!hit) continue;
      for (const [key, event] of stops) {
        const archived = this.archiveThreadStops.get(key) ?? [];
        archived.push({ hit, event });
        this.archiveThreadStops.set(key, archived);
      }
    }
    for (const [checkpoint, path] of history.paths)
      this.checkpointHitPaths.set(checkpoint, path.flatMap(id => hits.get(id) ?? []));
    for (const [checkpoint, hitId, atHit] of history.positions) {
      const hit = hits.get(hitId);
      if (hit) this.checkpointPositions.set(checkpoint, { hit, atHit });
    }
    this.hitPosition = this.checkpointPositions.get(base);
    this.hitPath = this.checkpointHitPaths.get(base) ?? [];
  }

  private bindArchivedHits(key: string, id: string) {
    for (const hit of this.archiveHitsByBreakpoint.get(key) ?? []) hit.ids.push(Number(id));
    this.archiveHitsByBreakpoint.delete(key);
    for (const { hit, event } of this.archiveThreadStops.get(key) ?? [])
      (hit.threadStops ??= []).push({ id: Number(id), event });
    this.archiveThreadStops.delete(key);
  }

  private async bindArchivedBreakpoint(key: string, id: string) {
    this.bindArchivedHits(key, id);
    for (const [checkpoint, counts] of this.archiveEarlierCounts) {
      const saved = counts.get(key);
      if (saved === undefined) continue;
      const snapshot = this.checkpointCounts.get(checkpoint);
      if (snapshot) this.checkpointCounts.set(checkpoint,
        this.ucli.bindCheckpointCount(snapshot, id, saved === null ? undefined : BigInt(saved)));
      const ticks = this.archiveCheckpointHitTicks.get(checkpoint)?.get(key);
      if (ticks) await this.ucli.bindArchiveCheckpointTicks(checkpoint, id, ticks, this.lifetime.signal);
    }
    const saved = this.archiveCounts.get(key);
    if (saved === undefined) return;
    await this.ucli.restoreArchiveBreakpointCount(id, BigInt(saved), this.archiveHitTicks.get(key), this.lifetime.signal);
    this.archiveCounts.delete(key);
    this.archiveHitTicks.delete(key);
    if (this.archiveBase)
      await this.recordCheckpointCounts(this.archiveBase, await this.ucli.checkpointBreakpointCounts(this.lifetime.signal));
  }

  private async pruneBreakpointHistory() {
    const checkpoints = (await this.call("checkpoints")).split("\n");
    const live = new Set(checkpoints.flatMap(line => /^\s*(\d+):/.exec(line)?.[1] ?? []));
    const expired = [...this.checkpointCounts.keys()].filter(checkpoint => !live.has(checkpoint));
    for (const checkpoint of expired) {
      this.checkpointCounts.delete(checkpoint);
      this.checkpointHitPaths.delete(checkpoint);
      this.archiveEarlierCounts.delete(checkpoint);
      this.archiveCheckpointHitTicks.delete(checkpoint);
    }
    if (this.tracksHitPath)
      await this.ucli.forgetCheckpointTimelines(expired, this.lifetime.signal);
    for (const checkpoint of this.checkpointPositions.keys())
      if (!live.has(checkpoint)) this.checkpointPositions.delete(checkpoint);
    for (const checkpoint of this.manualSolverPositions.keys())
      if (!live.has(checkpoint)) this.manualSolverPositions.delete(checkpoint);
    const available = new Set(checkpoints.flatMap(line => {
      const entry = /^\s*(\d+):.*\bDescr\s*:\s*(.+)$/.exec(line);
      return entry?.[2] === hitCheckpointLabel ? [entry[1]] : [];
    }));
    this.breakpointHistory = this.breakpointHistory.filter(hit => available.has(hit.checkpoint));
    return live;
  }

  private async saveCheckpoint(label: unknown) {
    const counts = await this.ucli.checkpointBreakpointCounts(this.lifetime.signal);
    const checkpoint = await this.call("checkpoint", { label });
    if (nativeId.test(checkpoint)) {
      await this.recordCheckpointCounts(checkpoint, counts);
      if (this.manualSolverPosition) this.manualSolverPositions.set(checkpoint, this.manualSolverPosition);
    }
    return checkpoint;
  }

  private async recordCheckpointCounts(checkpoint: string, counts: VcsCheckpointCounts) {
    if (this.tracksHitPath) await this.ucli.saveCheckpointTimeline(checkpoint, this.lifetime.signal);
    this.checkpointCounts.set(checkpoint, counts);
  }

  private async saveMotionPosition() {
    const checkpoint = await this.saveCheckpoint(motionCheckpointLabel);
    if (!nativeId.test(checkpoint)) throw Error("VCS did not return a simulation history checkpoint.");
    if (this.hitPosition) this.checkpointPositions.set(checkpoint, this.hitPosition);
    this.checkpointHitPaths.set(checkpoint, this.hitPath);
    return checkpoint;
  }

  private async discardMotionPositions(positions: string[]) {
    if (!positions.length) return;
    const live = await this.pruneBreakpointHistory();
    for (const checkpoint of positions) {
      if (live.has(checkpoint)) await this.call("deleteCheckpoint", { checkpoint });
    }
    await this.pruneBreakpointHistory();
  }

  private async navigateMotionHistory(offset: number) {
    if (!this.recordMotionHistory) throw Error("Enable vcsUndoHistory in the VCS launch configuration.");
    const index = this.motionIndex + offset;
    const checkpoint = this.motionHistory[index];
    if (!checkpoint) throw Error(offset < 0 ? "No simulation command to undo." : "No simulation command to redo.");
    if (!(await this.pruneBreakpointHistory()).has(checkpoint))
      throw Error("VCS no longer retains the selected simulation history checkpoint.");
    const position = this.checkpointPositions.get(checkpoint);
    const reply = await this.move("rewind", { checkpoint }, "goto", position?.atHit ? position.hit : undefined, false);
    this.motionIndex = index;
    return reply;
  }

  private async recordNativeStopCheckpoint(previous: Set<string>, stopIds: number[]) {
    const output = await this.call("checkpoints");
    const currentTime = String(this.timeFs());
    const candidates = [...output.matchAll(
      /^[\t ]*(\d+):[\t ]*Time[\t ]*:[\t ]*(\d+(?:\.\d+)?[\t ]*(?:fs|ps|ns|us|ms|s))[\t ]+Descr[\t ]*:[\t ]*stop at (\d+), hit #\d+[\t ]*$/gm,
    )].filter(([, checkpoint, time, stopId]) => {
      if (previous.has(checkpoint) || !stopIds.includes(Number(stopId))) return false;
      try {
        return parseTimeFs(time) === currentTime;
      } catch {
        return false;
      }
    });
    if (candidates.length !== 1) return;
    const [, checkpoint] = candidates[0];
    const counts = await this.ucli.checkpointBreakpointCounts(this.lifetime.signal);
    await this.recordCheckpointCounts(checkpoint, counts);
    if (this.hitPosition) this.checkpointPositions.set(checkpoint, this.hitPosition);
    this.checkpointHitPaths.set(checkpoint, this.hitPath);
  }

  private async saveBreakpointHit(ids: number[], assertions: AssertionStop[], solver?: SolverStop, threadStops?: ThreadStop[]) {
    if (!ids.length || !this.ucli.status().checkpoint) return;
    const enabled = this.activeBreakpointIds();
    const tracked = ids.filter(id => enabled.has(String(id)));
    if (!tracked.length) return;
    try {
      await this.pruneBreakpointHistory();
      const checkpoint = await this.saveCheckpoint(hitCheckpointLabel);
      if (!nativeId.test(checkpoint)) throw Error("VCS did not return a breakpoint checkpoint ID.");
      const hit = { checkpoint, tick: BigInt(this.tick), ids: tracked,
        ...(assertions.length ? { assertions } : {}), solver, threadStops };
      this.breakpointHistory.push(hit);
      this.hitPosition = { hit, atHit: true };
      if (this.tracksHitPath) {
        this.hitPath = [...this.hitPath.slice(-15), hit];
        this.checkpointHitPaths.set(checkpoint, this.hitPath);
      }
      if (this.breakpointHistory.length > 16) {
        const expired = this.breakpointHistory.shift()!;
        await this.call("deleteCheckpoint", { checkpoint: expired.checkpoint });
        this.checkpointCounts.delete(expired.checkpoint);
        this.checkpointHitPaths.delete(expired.checkpoint);
        if (this.tracksHitPath)
          await this.ucli.forgetCheckpointTimelines([expired.checkpoint], this.lifetime.signal);
      }
    } catch (error) {
      this.event("output", { category: "stderr", output: "VCS breakpoint history: " + String(error) + "\n" });
    }
  }

  private async reverseContinue() {
    if (this.reverseContinueMode === "recorded" && this.breakpointHistory.length) {
      await this.pruneBreakpointHistory();
      const enabled = this.activeBreakpointIds();
      const position = this.hitPosition;
      const path = this.tracksHitPath
        ? this.hitPath.filter(hit => this.breakpointHistory.includes(hit))
        : this.breakpointHistory;
      const currentIndex = position ? path.indexOf(position.hit) : -1;
      const history = currentIndex === -1
        ? path.filter(hit => hit.tick < BigInt(this.tick))
        : path.slice(0, currentIndex + (position?.atHit ? 0 : 1));
      const previous = history.findLast(hit => hit.ids.some(id => enabled.has(String(id))));
      if (previous)
        return this.move("rewind", { checkpoint: previous.checkpoint }, "breakpoint", previous);
    }
    return this.move("reverseContinue", {}, "pause");
  }

  private async move(action: string, args: Body, reason: string, recordedHit?: BreakpointHit,
    recordMotion = this.recordMotionHistory) {
    this.archiveCounts.clear();
    this.archiveHitTicks.clear();
    this.archiveEarlierCounts.clear();
    this.archiveCheckpointHitTicks.clear();
    this.archiveHitsByBreakpoint.clear();
    this.archiveThreadStops.clear();
    if (recordMotion && this.motionIndex < 0) {
      this.motionHistory.push(await this.saveMotionPosition());
      this.motionIndex = 0;
    }
    const forward = ["run", "runToTime", "step", "next", "stepSolver"].includes(action);
    this.solverVariables.clear();
    this.restoredConstraintPosition = false;
    const previousCheckpoints = this.keepFuture && forward
      ? await this.pruneBreakpointHistory()
      : undefined;
    this.running = true;
    this.recordingForwardSequences = this.sequenceRecording && forward;
    this.recordForwardFactory = this.factoryHistory.enabled && forward;
    this.recordForwardFields = forward;
    const rebindCapture = !forward && this.waveTargets.size > 0;
    this.sequenceFieldWave?.position(this.tick, this.scale, "running");
    if (this.sequenceRecording && !forward) this.sequencePass++;
    const previousTick = this.tick;
    const previousFrame = this.current;
    const previousThread = this.currentThread;
    const previousPosition = this.hitPosition;
    this.hitPosition = undefined;
    this.manualSolverPosition = undefined;
    this.event("continued", {
      threadId: this.currentThread,
      allThreadsContinued: true,
    });
    try {
      const factory = this.factoryRecording;
      if (factory) {
        if (!forward) {
          await this.sealFactoryFsdb(factory, true);
        } else if (!factory.active) {
          await this.startFactoryFsdb(factory).catch(error => this.reportFactoryRecordingError(error));
        }
      }
      if (!forward && (factory || this.factoryHistory.enabled)) this.factoryPass++;
      if (rebindCapture) {
        this.sequenceFieldWave?.finish();
        await this.removeWaveValueProbes();
      }
      const { output, ids: stops, solverLocation } = await this.runToBreakpoint(action, args);
      if (output)
        this.event("output", { category: "console", output: output + "\n" });
      await this.refresh();
      let ids = stops;
      const reachedStart = /\bUCLI-REV-(?:RS|START)\b/.test(output);
      const interrupted = /\bINT-2\b/.test(output);
      if (action === "rewind" && !interrupted) {
        const checkpoint = String(args.checkpoint);
        const counts = this.checkpointCounts.get(checkpoint);
        if (counts) {
          await this.ucli.restoreCheckpointBreakpointCounts(
            counts, this.lifetime.signal, this.tracksHitPath ? checkpoint : undefined,
          );
        } else if (BigInt(this.tick) <= BigInt(previousTick)) {
          await this.restoreCountsAtCurrentTick(false);
        } else if (await this.ucli.markBreakpointCountGap(BigInt(previousTick), this.lifetime.signal)) {
          this.reportUnrestoredBreakpointCounts();
        }
        this.hitPosition = this.checkpointPositions.get(checkpoint);
        if (this.tracksHitPath)
          this.hitPath = this.checkpointHitPaths.get(checkpoint) ??
            this.hitPath.filter(hit => hit.tick < BigInt(this.tick));
        if (this.checkpointCounts.size || this.checkpointPositions.size)
          await this.pruneBreakpointHistory();
      } else if (action.startsWith("reverse")) {
        const atStart = action === "reverseToTimePoint" && !interrupted && !ids.length &&
          BigInt(previousTick) > BigInt(this.tick) && args.time === this.timeFs() + "fs";
        await this.restoreCountsAtCurrentTick(atStart);
        if (this.tracksHitPath) this.hitPath = this.hitPath.filter(hit => hit.tick < BigInt(this.tick));
      }
      let assertions: AssertionStop[] = [];
      let solver: SolverStop | undefined;
      if (action === "rewind" && !interrupted) {
        const position = this.manualSolverPositions.get(String(args.checkpoint));
        if (position?.tick === this.tick) {
          this.manualSolverPosition = position;
          solver = position;
        }
      }
      let threadStops: ThreadStop[] = [...output.matchAll(/stop point\s*#(\d+)[^\r\n]*\breason:\s*(Enter Thread|End Of Thread)\s*#(\d+)\b/gi)]
        .flatMap(([, id, event, thread]) => this.threadBreakpoints.get(id)?.threadId === Number(thread)
          ? [{ id: Number(id), event: /^enter/i.test(event) ? "enter" : "end" }]
          : []);
      if (recordedHit && !interrupted) {
        if (BigInt(this.tick) !== recordedHit.tick)
          throw Error("VCS did not restore the recorded breakpoint time.");
        this.hitPosition = { hit: recordedHit, atHit: true };
        const enabled = this.activeBreakpointIds();
        ids = recordedHit.ids.filter(id => enabled.has(String(id)));
        assertions = recordedHit.assertions ?? [];
        solver = recordedHit.solver;
        threadStops = recordedHit.threadStops ?? [];
      } else if (!interrupted && forward) {
        // A successful forward move to a different location keeps the last
        // recorded hit behind the cursor, even if simulation time is unchanged.
        if (previousPosition && (
          !previousPosition.atHit || previousTick !== this.tick || previousThread !== this.currentThread ||
          previousFrame?.file !== this.current?.file || previousFrame?.line !== this.current?.line ||
          previousFrame?.column !== this.current?.column || previousFrame?.name !== this.current?.name
        )) this.hitPosition = { hit: previousPosition.hit, atHit: false };
        for (const id of new Set(ids)) {
          const path = this.assertionBreakpoints.get(String(id));
          if (!path) continue;
          const report = await this.call("assertionReport", { path }).catch(() => undefined);
          assertions.push({ path, report });
        }
        const solverBreakpoint = ids.map(id => this.solverBreakpoints.get(String(id))).find(serial => serial !== undefined);
        if (action === "stepSolver" && solverLocation) {
          const serial = /(?:^|\s)serial:(\d+)(?=\s|$)/m.exec(solverLocation)?.[1];
          if (serial) {
            solver = await this.readSolverStop(Number(serial), solverLocation);
            this.manualSolverPosition = { ...solver, tick: this.tick };
          }
        } else if (solverBreakpoint !== undefined) {
          solver = await this.captureSolverStop(solverBreakpoint);
        }
        await this.saveBreakpointHit(ids, assertions, solver, threadStops);
        if (previousCheckpoints && ids.length)
          await this.recordNativeStopCheckpoint(previousCheckpoints, ids);
      }
      if (recordMotion) {
        // Keep the redo branch available until a new movement has succeeded.
        const checkpoint = await this.saveMotionPosition();
        const expired = this.motionHistory.splice(this.motionIndex + 1);
        this.motionHistory.push(checkpoint);
        if (this.motionHistory.length > motionHistoryLimit + 1)
          expired.push(...this.motionHistory.splice(0, this.motionHistory.length - motionHistoryLimit - 1));
        this.motionIndex = this.motionHistory.length - 1;
        await this.discardMotionPositions(expired);
      }
      const missedThread = args.thread !== undefined && String(this.currentThread) !== args.thread;
      if (missedThread && !interrupted && !reachedStart && !ids.length)
        this.event("output", { category: "console", output:
          "VCS stopped in thread " + this.currentThread + " while stepping thread " + args.thread + ".\n" });
      if (rebindCapture) await this.restoreWaveCapture();
      this.sequenceFieldWave?.position(this.tick, this.scale, "paused");
      this.stopped(
        interrupted
          ? "pause"
          : reachedStart
            ? "entry"
            : ids.length
              ? "breakpoint"
              : missedThread ? "pause" : reason,
        ids,
        assertions,
        recordedHit !== undefined || (action === "rewind" && this.manualSolverPosition !== undefined),
        solver,
        threadStops,
      );
      return {
        tick: this.tick,
        scale: this.scale,
        timeFs: String(this.timeFs()),
        output,
        allThreadsContinued: true,
      };
    } catch (error) {
      this.lifetime.signal.throwIfAborted();
      if (forward && error instanceof VcsUcliExited && error.code === 0 && error.signal === null) {
        // VS Code may tear down the adapter on termination. Reply to the
        // outstanding run request before delivering the terminal events.
        if (this.sequenceFsdb || this.sequenceFieldWave || this.factoryRecording) {
          await this.ucli.waitForProcessClose();
          await Promise.all([this.finishSequenceThreadRecording(), this.finishFactoryCreationRecording()]);
        }
        this.sequenceFieldWave?.finish();
        setImmediate(() => {
          this.event("exited", { exitCode: 0 });
          this.end();
        });
        return { allThreadsContinued: true };
      }
      if (this.recordMotionHistory) {
        const expired = this.motionHistory.splice(0);
        this.motionIndex = -1;
        await this.discardMotionPositions(expired).catch(() => undefined);
      }
      if (!this.ucli.status().active) this.end();
      else {
        try {
          await this.refresh();
          if (rebindCapture && this.sequenceFieldWave?.closed) await this.restoreWaveCapture();
          this.sequenceFieldWave?.position(this.tick, this.scale, "paused");
          this.stopped("pause");
        } catch {
          this.dispose();
          this.end();
        }
      }
      throw error;
    } finally {
      this.recordingForwardSequences = false;
      this.recordForwardFactory = false;
      this.recordForwardFields = false;
      this.running = false;
    }
  }

  private async restoreCountsAtCurrentTick(atStart: boolean) {
    const exact = await this.ucli.restoreBreakpointCountsBefore(
      BigInt(this.tick), atStart, this.lifetime.signal,
    );
    if (!exact) this.reportUnrestoredBreakpointCounts();
  }

  private reportUnrestoredBreakpointCounts() {
    this.event("output", { category: "stderr", output: "VCS breakpoint counts could not be restored at this position.\n" });
  }

  private async setBreakpoints(args: Body) {
    const file = (args.source as { path?: unknown } | undefined)?.path;
    if (typeof file !== "string") return { breakpoints: [] };
    const localFile = resolve(this.programDirectory, file);
    const key = this.nativeSourceFile(localFile);
    const retained = this.breakpoints.get(key) ?? new Map<string, string>();
    this.breakpoints.set(key, retained);
    const points = Array.isArray(args.breakpoints)
      ? (args.breakpoints as Body[])
      : [];
    const requested = points.map(point => {
      const line = Number(point?.line);
      try {
        if (point.column !== undefined)
          throw Error("VCS UCLI source breakpoints use line numbers.");
        if (point.logMessage !== undefined && typeof point.logMessage !== "string")
          throw Error("Enter a VCS UCLI log message as text.");
        if (point.condition !== undefined && typeof point.condition !== "string")
          throw Error("Enter a VCS UCLI breakpoint condition as text.");
        if (point.hitCondition !== undefined && typeof point.hitCondition !== "string")
          throw Error("Enter a VCS UCLI breakpoint hit count as text.");
        let condition = typeof point.condition === "string" ? point.condition.trim() : "";
        let objectPath: string | undefined;
        if (/^\$object\b/.test(condition)) {
          const selector = /^\$object\s*==\s*([\w$.[\]-]+)(?:\s*&&\s*(\S[^\r\n]*))?$/.exec(condition);
          if (!selector) throw Error("Use $object == path, optionally followed by && and a VCS condition.");
          objectPath = selector[1];
          condition = selector[2] ?? "";
        }
        const hitCondition = typeof point.hitCondition === "string" ? point.hitCondition.trim() : "";
        const logMessage = typeof point.logMessage === "string" ? point.logMessage : undefined;
        return {
          line, condition, hitCondition, logMessage, objectPath,
          identity: JSON.stringify([line, condition, hitCondition, logMessage, objectPath]),
        };
      } catch (error) {
        return { line, verified: false, message: String(error) };
      }
    });
    let sourceError: string | undefined;
    if (requested.length && key !== localFile) {
      try {
        if (args.sourceModified === true)
          throw Error("Save the relocated VCS source before setting a breakpoint.");
        await this.verifySourceFile(localFile);
      } catch (error) {
        sourceError = String(error);
      }
    }
    const identities = new Set(sourceError ? [] : requested.map(point => point.identity));
    for (const [identity, breakpoint] of retained) {
      if (identities.has(identity)) continue;
      try {
        await this.call("deleteBreakpoint", { breakpoint });
      } catch (error) {
        // A native one-shot breakpoint is removed as soon as VCS stops on it.
        if (!/\bUCLI-009\b/.test(String(error))) throw error;
      }
      retained.delete(identity);
    }
    const breakpoints = [];
    for (const point of requested) {
      if (point.identity === undefined) {
        breakpoints.push(point);
        continue;
      }
      const { line, condition, hitCondition, logMessage, objectPath, identity } = point;
      if (sourceError) {
        breakpoints.push({ line, verified: false, message: sourceError });
        continue;
      }
      try {
        let id = retained.get(identity);
        if (id === undefined) {
          id = await this.call("atSource", {
            path: key, line: String(line),
            ...(condition ? { condition } : {}),
            ...(hitCondition ? { hitCondition } : {}),
            ...(hitCondition ? { trackHitCount: true } : {}),
            ...(logMessage === undefined ? {} : { logMessage }),
            ...(objectPath === undefined ? {} : { objectPath }),
          });
          if (!nativeId.test(id)) throw Error("VCS did not bind this line.");
          retained.set(identity, id);
          await this.bindArchivedBreakpoint(JSON.stringify([key, identity]), id);
        }
        breakpoints.push({ id: Number(id), line, verified: true });
      } catch (error) {
        breakpoints.push({ line, verified: false, message: String(error) });
      }
    }
    return { breakpoints };
  }

  private async threads() {
    const output = await this.call("threads");
    const threads = [...output.matchAll(/^thread #(\d+)\s*:\s*(.*)$/gm)].map(
      (row) => ({
        id: Number(row[1]),
        name: "VCS thread " + row[1] + " · " + row[2].trim(),
      }),
    );
    this.nativeThreads = new Set(threads.map(({ id }) => id));
    if (!this.nativeThreads.has(this.currentThread))
      threads.unshift({ id: this.currentThread, name: "VCS simulation" });
    return { threads };
  }

  private async requireThread(thread: unknown): Promise<string> {
    await this.threads();
    if (typeof thread !== "number" || !this.nativeThreads.has(thread))
      throw Error("The selected VCS thread is no longer available.");
    return String(thread);
  }

  private async setThreadBreakpoint(args: Body, restored = false) {
    const definition = parseThreadBreakpoint(args);
    const { threadId, event, condition, once = false, skip = 0 } = definition;
    const key = threadBreakpointKey(definition);
    const existing = [...this.threadBreakpoints.values()].find(row => threadBreakpointKey(row) === key);
    if (existing) return existing;
    // A restored native session can retain earlier checkpoints where an ended thread still exists.
    const thread = restored ? String(threadId) : await this.requireThread(threadId);
    const hitCondition = once || skip ? (once ? "" : ">= ") + (skip + 1) : undefined;
    const id = await this.call("atThread", { thread, event, condition, hitCondition, trackHitCount: true });
    if (!nativeId.test(id)) throw Error("VCS did not return a thread breakpoint ID.");
    const breakpoint = { id: Number(id), ...definition };
    this.threadBreakpoints.set(id, breakpoint);
    return breakpoint;
  }

  private async stack(args: Body) {
    const requestedThread = Number(args.threadId);
    if (requestedThread !== this.currentThread && !this.nativeThreads.size)
      await this.threads();
    if (requestedThread > 1 && requestedThread !== this.currentThread && !this.nativeThreads.has(requestedThread))
      return { stackFrames: [], totalFrames: 0 };
    const thread = this.nativeThreads.has(requestedThread) ? requestedThread : this.currentThread;
    let frames: Frame[];
    if (this.nativeThreadStack) {
      frames = thread === this.currentThread ? this.nativeThreadStack.map(frame => ({ ...frame }))
        : this.parseStack(await this.call("threadStack", { thread: String(thread) }));
    } else if (this.svtbFrameReads) {
      frames = this.parseStack(await this.call("threadStack", { thread: String(thread) }));
    } else {
      if (thread === this.currentThread)
        await this.selectActiveFrame();
      else if (this.nativeThreads.has(thread))
        await this.call("thread", { thread: String(thread) });
      frames = this.parseStack(await this.call("stack"));
    }
    if (!frames.length && thread === this.currentThread && this.stoppedAssertion && (this.current?.native ?? -1) < 0) {
      // Assertion callbacks can report an unrelated source line with no native frame.
      const path = this.stoppedAssertion;
      const location = /(?:^|\n)([0-9a-f]+) ([1-9]\d*)$/.exec(
        await this.call("declaration", { path }).catch(() => ""),
      );
      if (location) frames = [{
        native: -1, name: path, file: this.file(Buffer.from(location[1], "hex").toString("utf8")),
        line: Number(location[2]), column: 0, assertionScope: path.slice(0, path.lastIndexOf(".")),
      }];
    }
    const found = frames.length ? frames : this.current ? [this.current] : [];
    const top = frames[0];
    const current = this.current;
    // VCS can put a scope's declaration line in stack even at a statement stop.
    if (thread === this.currentThread && current && current.line > 0 &&
        top?.file === current.file && top.name === current.name) {
      top.line = current.line;
      top.column = current.column;
    }
    const frameBase = this.firstFrameId + this.frames.length;
    this.frames.push(...found.map((frame, index) => {
      if ((this.moduleFrameReads || this.svtbFrameReads) && top)
        return { ...frame, localsThread: thread, stackTop: top.native };
      return index === 0 ? { ...frame, localsThread: thread } : frame;
    }));
    return {
      stackFrames: found.map((frame, index) => ({
        id: frameBase + index,
        name: frame.name,
        line: frame.line,
        column: frame.column,
        source: { path: frame.file, name: basename(frame.file) },
      })),
      totalFrames: found.length,
    };
  }

  private isActiveFrame(frame: Frame) {
    return frame.localsThread === this.currentThread &&
      frame.native >= 0 && frame.native === this.current?.native && frame.name === this.current.name;
  }

  private frame(id: unknown) {
    return this.frames[Number(id) - this.firstFrameId];
  }

  private selectableFrameThread(frame?: Frame) {
    if (!frame || frame.stackTop === undefined ||
        frame.native < 0 || frame.native > frame.stackTop || this.isActiveFrame(frame))
      return undefined;
    if (this.moduleFrameReads) return frame.localsThread;
    if (this.svtbFrameReads && (frame.localsThread === this.currentThread && frame.native > 0 ||
        (frame.native === frame.stackTop && frame.name === this.current?.name && frame.file === this.current.file)))
      return frame.localsThread;
    return undefined;
  }

  private async readSelectedFrame<T>(frame: Frame, thread: number, read: () => Promise<T>) {
    try {
      await this.call("thread", { thread: String(thread) });
      const up = (frame.stackTop ?? frame.native) - frame.native;
      if (up > 0) await this.call("stackUp", { count: String(up) });
      const selection = await this.call("position");
      const field = (key: string) => new RegExp("^" + key + ":[ \\t]*(.*)$", "m").exec(selection)?.[1].trim();
      if (field("thread") !== String(thread) || field("frame") !== String(frame.native) || field("scope") !== frame.name)
        throw Error(unavailableFrame);
      return await read();
    } finally {
      await this.selectActiveFrame();
    }
  }

  private async staticReference(path: string, scope = false) {
    const quotedIndex = path.indexOf('["');
    const staticPath = !scope && quotedIndex !== -1 ? path.slice(0, quotedIndex) : path;
    if (!assertionPath.test(staticPath)) return false;
    const output = await this.call("staticReference", { path: staticPath, scope }).catch(() => "");
    return /^WW_STATIC_REFERENCE 1$/m.test(output);
  }

  private async expressionPath(expression: string, frameId: unknown) {
    if (frameId === undefined) return expression;
    const frame = this.frame(frameId);
    if (frame && this.isActiveFrame(frame)) {
      await this.selectActiveFrame();
      return expression;
    }
    if (frame && await this.staticReference(expression)) return expression;
    const scope = frame?.assertionScope ?? frame?.name;
    if (scope && await this.staticReference(scope, true)) {
      const path = scope + "." + expression;
      if (await this.staticReference(path)) return path;
    }
    throw Error(unavailableFrame);
  }

  private async evaluateFrameValue<T extends { result: string }>(
    expression: string, frameId: unknown, read: (path: string) => Promise<T>,
  ) {
    const frame = this.frame(frameId);
    const thread = this.selectableFrameThread(frame);
    if (frame && thread !== undefined) {
      const value = await this.readSelectedFrame(frame, thread, () => read(expression));
      return { ...value, path: undefined };
    }
    const path = await this.expressionPath(expression, frameId);
    try {
      return { ...await read(path), path };
    } catch (error) {
      // UCLI can reject even a simple relative HDL name while stopped at a module statement.
      const qualified = frame && path === expression && frame.name + "." + expression;
      if (!qualified || !vcsWaveSignalPath(qualified) || !await this.staticReference(frame.name, true)) throw error;
      return { ...await read(qualified), path: qualified };
    }
  }

  private objectReference(path: string, thread: number, baseClass?: VcsBaseClass, frame?: Frame) {
    const reference = this.nextObjectReference++;
    this.objectReferences.set(reference, { path, thread, baseClass, frame });
    return reference;
  }

  private arrayReference(array: VcsArrayReference) {
    const reference = this.nextObjectReference++;
    this.arrayReferences.set(reference, array);
    const { first, last } = array.dimensions[0];
    return { variablesReference: reference, indexedVariables: Math.abs(last - first) + 1 };
  }

  private aggregateReference(aggregate: VcsObjectReference, packed = false) {
    const variablesReference = this.nextObjectReference++;
    this.aggregateReferences.set(variablesReference, aggregate);
    return { type: packed ? "VCS packed value" : "VCS aggregate", variablesReference };
  }

  private aggregateMemberPath(parent: VcsObjectReference, path: string) {
    return path.startsWith(parent.path + ".") && /^[A-Za-z_$][\w$]*$/.test(path.slice(parent.path.length + 1));
  }

  private async aggregateMembers(aggregate: VcsObjectReference) {
    const read = () => this.call("aggregateMembers", { path: aggregate.path });
    if (!aggregate.frame) await this.selectActiveFrame();
    const output = aggregate.frame
      ? await this.readSelectedFrame(aggregate.frame, aggregate.thread, read)
      : await read();
    const rows = output.matchAll(/(?:^|\s)WW_AGGREGATE ((?:[0-9a-f]*:){2}[0-9a-f]*)(?=\s|$)/g);
    const variables: Body[] = [];
    for (const [, row] of rows) {
      const [name, value, type] = row.split(":").map(field => Buffer.from(field, "hex").toString("utf8"));
      const path = aggregate.path + "." + name;
      const dimensions = vcsArrayDimensions(type);
      if (dimensions.length) {
        variables.push({ name, value, evaluateName: path, ...this.arrayReference({ ...aggregate, path, dimensions }) });
        continue;
      }
      if (vcsAggregateType.test(type)) {
        variables.push(await this.aggregateVariable(name, value, { ...aggregate, path }, type.startsWith("PACKED_")));
        continue;
      }
      if (type.startsWith("ARRAY_PACKED ") && value.startsWith("(")) {
        variables.push(await this.aggregateVariable(name, value, { ...aggregate, path }, true));
        continue;
      }
      const editable = (!aggregate.frame || this.isActiveFrame(aggregate.frame)) &&
        (/^'b[01xz]+$/i.test(value) || vcsTypedScalar.test(type));
      variables.push({ name, value, evaluateName: path, variablesReference: 0,
        ...(editable && { type: "VCS HDL member", __vscodeVariableMenuContext: "waveVcsHdlMember" }) });
    }
    return { variables };
  }

  private async aggregateVariable(name: string, value: string, aggregate: VcsObjectReference,
      tryPacked: boolean, memoryReference?: string, frameSelected = false) {
    const read = () => this.readWatchValue(aggregate.path);
    const packed = tryPacked && (!aggregate.frame || this.isActiveFrame(aggregate.frame))
      ? await (aggregate.frame && !frameSelected ? this.readSelectedFrame(aggregate.frame, aggregate.thread, read) : read())
          .catch(() => undefined)
      : undefined;
    const editable = packed?.kind === "packed";
    const dimensions = packed?.dimensions ?? [];
    return { name, value: editable ? packed.result : value, evaluateName: aggregate.path,
      ...(dimensions.length
        ? { ...this.arrayReference({ ...aggregate, dimensions }), type: "VCS packed value" }
        : this.aggregateReference(aggregate, editable)),
      ...(editable && { __vscodeVariableMenuContext: "waveVcsHdlMember", memoryReference }) };
  }

  private async arrayMembers(array: VcsArrayReference, args: Body, parentReference?: number) {
    if (args.filter === "named") return { variables: [] };
    const [{ first, last }, ...dimensions] = array.dimensions;
    const size = Math.abs(last - first) + 1;
    const start = Math.max(0, Math.trunc(Number(args.start)) || 0);
    const requested = Math.trunc(Number(args.count)) || size;
    const count = Math.max(0, Math.min(requested, size - start));
    const direction = first <= last ? 1 : -1;
    const variables = [];
    const read = async () => {
      for (let offset = 0; offset < count; offset += 256) {
        const indices = Array.from({ length: Math.min(256, count - offset) },
          (_, index) => first + direction * (start + offset + index));
        if (dimensions.length) {
          for (const index of indices) {
            const name = "[" + index + "]";
            const path = array.path + name;
            const reference = this.arrayReference({ ...array, path, dimensions });
            variables.push({ name, value: "Array (" + reference.indexedVariables + ")", ...reference });
          }
        } else {
          const output = await this.call("arrayElements", { path: array.path, indices: indices.join(" ") });
          const values = [...output.matchAll(/^WW_ARRAY ([0-9a-f]*):([0-9a-f]*):([0123])$/gm)];
          for (const [position, index] of indices.entries()) {
            const name = "[" + index + "]";
            const [, encodedValue, encodedPath, editable] = values[position] ?? [];
            const value = encodedValue === undefined ? "Unavailable" : Buffer.from(encodedValue, "hex").toString("utf8");
            const element = array.path + name;
            if (editable === "2" || editable === "3") {
              variables.push(await this.aggregateVariable(name, value,
                { path: element, thread: array.thread, frame: array.frame }, editable === "3",
                parentReference === undefined ? undefined : "wave-vcs-array:" + parentReference, true));
              continue;
            }
            const objectPath = encodedPath ? Buffer.from(encodedPath, "hex").toString("utf8") : undefined;
            let path: string | undefined;
            if (objectPath && assertionPath.test(objectPath)) path = array.frame ? element : objectPath;
            variables.push({
              ...this.objectVariable(name, value, path, array.thread, array.frame),
              evaluateName: path ?? element,
              ...(editable === "1" && (!array.frame || this.isActiveFrame(array.frame))
                ? { type: "VCS array element", __vscodeVariableMenuContext: "waveVcsEditableMember",
                    ...(parentReference !== undefined && { memoryReference: "wave-vcs-array:" + parentReference }) } : {}),
            });
          }
        }
      }
      return { variables };
    };
    if (array.frame) return this.readSelectedFrame(array.frame, array.thread, read);
    await this.selectActiveFrame();
    return read();
  }

  private async browseObjectScope(path: unknown, options: {
    members?: boolean; locals?: boolean; sequences?: boolean; arrayLimit?: number; elements?: string[];
  } = {}) {
    const { members, locals, sequences, arrayLimit, elements } = options;
    const output = await this.call("browseObjects", {
      path, members, locals, sequences, elements, arrayLimit: arrayLimit === undefined ? undefined : String(arrayLimit),
    });
    const scopes = new Map<string, string>();
    const objects: VcsHandle[] = [];
    const associative: { path: string; count: number }[] = [];
    for (const line of output.split("\n")) {
      if (!/^(?:[0-9a-f]{2})+(?::(?:[0-9a-f]{2})*){2,4}$/.test(line)) continue;
      const [kind, path, type, state, identity] = line.split(":").map(field => Buffer.from(field, "hex").toString("utf8"));
      if (kind === "scope" && assertionPath.test(path)) scopes.set(path, type);
      if (kind === "assoc" && collectionPath.test(path) && nativeId.test(type))
        associative.push({ path, count: Number(type) });
      if ((kind === "object" || kind === "sequence") && isVcsReadPath(path))
        objects.push({ path, type, state, identity: identity || undefined, ...(kind === "sequence" && { sequence: true }) });
    }
    const arrays = /^WW_VCS_ARRAYS (\d+) (\d+) ([01])$/m.exec(output);
    return {
      scopes: [...scopes].map(([path, type]) => ({ path, type })),
      objects, associative, truncated: arrays?.[3] === "1" || /number of results has reached the maximum/i.test(output),
      arrayElements: Number(arrays?.[1] ?? 0),
      associativeArrays: Number(arrays?.[2] ?? 0),
      localThread: Number(/^WW_VCS_LOCAL_THREAD (\d+)$/m.exec(output)?.[1]) || undefined,
    };
  }

  private async expandAssociativeObjectHandles(
    listing: Awaited<ReturnType<VcsDebugSession["browseObjectScope"]>>, limit: number, sequences = false,
  ) {
    const elements: string[] = [];
    let unavailable = 0;
    for (const { path, count } of listing.associative) {
      if (elements.length === limit) {
        listing.truncated = true;
        break;
      }
      // UCLI reports the declaration for frame-relative containers, but VPI needs a
      // static path to avoid resolving through a different automatic activation.
      if (!await this.staticReference(path)) {
        unavailable++;
        continue;
      }
      const output = await this.call("waveCollectionKeys", { path });
      if (!/^WW_VCS_KEYS done$/m.test(output)) {
        unavailable++;
        continue;
      }
      const keys = vcsCollectionKeyPaths(path, output).filter(key => key.length <= 512);
      const remaining = limit - elements.length;
      if (keys.length > remaining || keys.length < count) listing.truncated = true;
      elements.push(...keys.slice(0, remaining));
    }
    if (elements.length) {
      const evaluated = await this.browseObjectScope(undefined, { elements, sequences });
      listing.arrayElements += elements.length;
      listing.objects.push(...evaluated.objects);
      unavailable += elements.length - evaluated.objects.length;
    }
    return unavailable;
  }

  private async scanObjectHandles(
    extraScopes: string[],
    visit: (handle: VcsHandle, thread?: number) => boolean | void,
    sequences = false,
  ) {
    const scopes = new Set<string | undefined>([undefined, ...extraScopes]);
    const scannedObjects = new Set<string>();
    const pending: { path?: string; members?: boolean; locals?: boolean; thread?: number }[] =
      [...scopes].map(path => ({ path }));
    pending.push({ locals: true });
    let truncated = false;
    let unavailable = 0;
    let inspected = 0;
    let arrayElements = 0;
    let associativeArrays = 0;
    scan: for (const entry of pending) {
      if (inspected >= (sequences ? 128 : 512)) {
        truncated = true;
        break;
      }
      inspected++;
      let listing: Awaited<ReturnType<VcsDebugSession["browseObjectScope"]>>;
      try {
        listing = await this.browseObjectScope(entry.path, {
          members: entry.members, locals: entry.locals, sequences, arrayLimit: 256 - arrayElements,
        });
      } catch (error) {
        this.lifetime.signal.throwIfAborted();
        if (!entry.path && !entry.locals) throw error;
        unavailable++;
        continue;
      }
      const localThread = listing.localThread ?? entry.thread;
      // A frame-relative reference cannot safely be resolved by a static VPI query.
      const missingKeys = localThread ? listing.associative.length :
        await this.expandAssociativeObjectHandles(listing, 256 - arrayElements - listing.arrayElements, sequences);
      unavailable += missingKeys;
      truncated ||= listing.truncated;
      arrayElements += listing.arrayElements;
      associativeArrays += listing.associativeArrays;
      const addScope = (path: string) => {
        if (scopes.has(path)) return;
        scopes.add(path);
        pending.push({ path });
      };
      for (const { path } of listing.scopes) addScope(path);
      if (localThread) this.nativeThreads.add(localThread);
      for (const handle of listing.objects) {
        if (visit(handle, localThread)) break scan;
        if (!handle.identity) {
          if (handle.state !== "null") unavailable++;
          continue;
        }
        const owner = /^\\([\w$.\[\]-]+)::/.exec(handle.identity)?.[1];
        if (owner) addScope(owner);
        // An upcast handle and a concrete handle of the same object can expose different members.
        const view = handle.identity + "\0" + handle.type;
        if (!scannedObjects.has(view)) {
          scannedObjects.add(view);
          pending.push({ path: handle.path, members: true, thread: localThread });
        }
      }
    }
    return { inspected, truncated, unavailable, arrayElements, associativeArrays };
  }

  private async scanObjectReferences(object: VcsObjectReference, extraScopes: string[]) {
    const identity = await this.call("objectIdentity", { path: object.path });
    if (!identity) throw Error("The selected handle has no VCS object ID.");
    const matches = new Map<string, number | undefined>([[object.path, undefined]]);
    const coverage = await this.scanObjectHandles(extraScopes, (handle, thread) => {
      if (handle.identity === identity) matches.set(handle.path, thread);
    });
    return {
      identity, ...coverage,
      references: [...matches.keys()].sort().map(path => ({
        path, thread: matches.get(path), reference: this.objectReference(path, matches.get(path) ?? object.thread),
      })),
    };
  }

  private async liveUvmSequence(path: string, identity?: string, thread?: number): Promise<UvmLiveSequence> {
    const read = (member: string) => this.call("get", { path: path + "." + member, radix: "decimal" }).catch(() => "");
    identity ??= await this.call("objectIdentity", { path }).catch(() => "");
    const state = uvmSequenceStates.get(Number((await read("m_sequence_state")).trim()));
    const name = await read("m_leaf_name");
    if (!identity || !state || !name)
      throw Error("VCS could not resolve a live UVM sequence at " + path + ".");
    const parent = await read("m_parent_sequence.m_leaf_name");
    const sequencer = await read("m_sequencer.m_name");
    const runtimeId = this.sequenceRecording ? await read("m_inst_id") : "";
    return {
      path, identity, state, name,
      ...(parent && { parent }),
      ...(sequencer && { sequencer }),
      variablesReference: this.objectReference(path, thread ?? this.currentThread),
      pause: this.objectBrowsePause,
      ...(thread !== undefined && { thread }),
      ...(nativeId.test(runtimeId) && { runtimeId }),
    };
  }

  private recordSequenceThread(message: string) {
    if (!this.recordingForwardSequences) return;
    const match = /^(start|body|end) (\d{1,30}) (\d{1,6}(?:fs|ps|ns|us|ms|s)) ([1-9]\d*) (\d+) ((?:[0-9a-f]{2})*)$/.exec(message);
    if (!match) return;
    const [, phase, tick, scale, thread, object, encoded] = match;
    this.sequenceThreadEvents.push({
      phase: phase as UvmSequenceThreadEvent["phase"], tick, scale, thread: Number(thread), object,
      name: Buffer.from(encoded, "hex").toString("utf8"), pass: this.sequencePass,
    });
    if (this.sequenceThreadEvents.length > 4096) {
      this.sequenceThreadEvents.shift();
      this.droppedSequenceThreadEvents++;
    }
  }

  private recordFactoryCreation(message: string) {
    if (!this.recordForwardFactory) return;
    const row = /^(\d{1,30}) (\d{1,6}(?:fs|ps|ns|us|ms|s)) (\w+) (null|\d+) ((?:[0-9a-f]{2})+) ([1-9]\d{0,7}) ((?:[0-9a-f]{2})*) ((?:[0-9a-f]{2})*) (-|(?:[0-9a-f]{2}){1,8192})(?: ((?:[0-9a-f]{2})+))?$/.exec(message);
    if (!row || !Object.hasOwn(uvmFactoryCreationMethods, row[3]) || (row[4] !== "null" && !row[8])) {
      this.factoryHistory.missed++;
      return;
    }
    const [, tick, scale, method, id, file, line, instance, type, callers, encodedFactory] = row;
    const decode = (value: string) => Buffer.from(value, "hex").toString("utf8");
    const { events } = this.factoryHistory;
    const [factory, caller, outer] = this.parseStack(decode(callers));
    const factoryClass = encodedFactory ? decode(encodedFactory) : undefined;
    const nativeClass = factoryClass && vcsFactoryClass.exec(factoryClass);
    const nativeRoutine = nativeClass && nativeClass[1] + ".\\" + nativeClass[2] + "::" + method;
    const validFrame = nativeRoutine ? factory?.name.replace(/^\{|\s*\}$/g, "") === nativeRoutine
      : uvmFactoryRoutine.exec(factory?.name ?? "")?.[1] === method;
    let frame = factory && caller && caller.native + 1 === factory.native &&
      validFrame ? caller : undefined;
    // type_id::create dispatches through the standard registry before calling the factory.
    if (frame && basename(frame.file) === "uvm_registry.svh" &&
        /^\{?uvm_pkg\.\\uvm_(?:object|component)_registry#\(.*\)::create(?:\s|\}|$)/.test(frame.name))
      frame = outer && outer.native + 1 === frame.native ? outer : undefined;
    const callSite = frame && Number.isSafeInteger(frame.line) && frame.line > 0
      ? { file: frame.file, line: frame.line } : undefined;
    const common = { tick, scale, method: method as UvmFactoryCreationEvent["method"], instancePath: decode(instance),
      source: { file: this.file(decode(file)), line: Number(line) }, pass: this.factoryPass, ...(callSite && { callSite }),
      ...(factoryClass && { factory: factoryClass }) };
    if (id === "null") {
      const name = decode(type);
      const request = !factoryClass && method.endsWith("_by_type") ? { resolvedType: name } : { requestedType: name };
      events.push({ ...common, outcome: "null", ...request });
    } else {
      events.push({ ...common, id, type: decode(type) });
    }
    this.factoryRecording?.active?.passes.add(this.factoryPass);
    if (events.length > 4096) {
      events.shift();
      this.factoryHistory.dropped++;
    }
  }

  private finishSequenceThreadRecording() {
    const file = this.sequenceFsdb;
    if (!file) return;
    return this.finishSequenceFsdb ??= (async () => {
      try {
        const history = [...this.sequenceThreadEvents];
        const dropped = this.droppedSequenceThreadEvents;
        const path = await saveUvmSequenceThreadHistory(resolve(dirname(file), "sequences.uvm-sequence-history.json"), history, dropped);
        this.event("output", { category: "console", output: "Saved UVM sequence thread recording " + path + "\n" });
        if (this.sequencePass === 1)
          await saveUvmSequenceThreads(file, history, dropped);
      } catch (error) {
        this.event("output", { category: "stderr", output: "UVM sequence thread recording: " + String(error) + "\n" });
      }
    })();
  }

  private async startFactoryFsdb(recording: FactoryRecording) {
    const path = resolve(recording.staging, "factory-" + ++recording.serial + ".fsdb");
    await this.call("recordScopedFsdb", { path, scope: recording.scope });
    if (!(await stat(path)).isFile()) throw Error("VCS did not create the factory FSDB.");
    recording.active = { path, startPass: this.factoryPass, passes: new Set([this.factoryPass]) };
  }

  private reportFactoryRecordingError(error: unknown) {
    this.event("output", { category: "stderr", output: "UVM factory recording: " + String(error) + "\n" });
  }

  private async sealFactoryFsdb(recording: FactoryRecording, beforeReverse: boolean) {
    const segment = recording.active;
    if (!segment) return;
    recording.active = undefined;
    try {
      if (beforeReverse) {
        const next = resolve(recording.staging, "transition-" + recording.serial + ".fsdb");
        await this.call("switchScopedFsdb", { path: segment.path, next });
      }
      // Check the same physical-file final size as the independent FSDB reader.
      const handle = await open(segment.path, "r");
      try {
        const size = Buffer.alloc(8);
        const { bytesRead } = await handle.read(size, 0, size.length, 0x528);
        if (bytesRead !== size.length || size.readBigUInt64LE() !== (await handle.stat({ bigint: true })).size)
          throw Error("VCS did not close factory FSDB for pass " + segment.startPass + ".");
      } finally {
        await handle.close();
      }
      const name = segment.startPass === 1 ? "factory.fsdb" : "factory-pass-" + segment.startPass + ".fsdb";
      const saved = resolve(recording.directory, name);
      // A restored VCS process may reuse its previous dump path.
      await rename(segment.path, saved);
      for (const pass of segment.passes) recording.files.set(pass, saved);
    } catch (error) {
      this.reportFactoryRecordingError(error);
    }
  }

  private finishFactoryCreationRecording() {
    const recording = this.factoryRecording;
    if (!recording) return;
    return this.finishFactoryFsdb ??= (async () => {
      try {
        await this.sealFactoryFsdb(recording, false);
        const archive = resolve(recording.directory, "creations.uvm-factory.json");
        const history = { ...this.factoryHistory, events: [...this.factoryHistory.events] };
        await saveUvmFactoryCreations(archive, history, recording.files, this.factoryBuildSources);
        await rm(recording.staging, { recursive: true, force: true });
        this.event("output", { category: "console", output: "Saved UVM factory creation history " + archive + "\n" });
      } catch (error) {
        this.reportFactoryRecordingError(error);
      }
    })();
  }

  private recordSequenceField(message: string) {
    if (!this.recordForwardFields || this.sequenceFieldWave?.closed) return;
    const match = /^(\d+) (\d{1,16}) (\d{1,6}(?:fs|ps|ns|us|ms|s)) (\S+)$/.exec(message);
    if (!match) return;
    const [, key, tick, scale, raw] = match;
    const field = this.fieldProbes.get(key);
    if (!field) return;
    const value = decodeWaveValue(raw, field.kind, field.width);
    if (value !== undefined && (field.kind !== "bits" || value.length === field.width)) {
      const sample = field.projection ? projectWaveValue(value, field.projection) : value;
      this.sequenceFieldWave?.record(tick, scale, field.path, sample);
    }
  }

  private async captureSequenceFields(object: VcsObjectReference, identity: string, fields: unknown) {
    if (!Array.isArray(fields) || fields.length < 1 || fields.length > 16 ||
        fields.some(field => typeof field !== "string" || field.length > 128 ||
          !/^[A-Za-z_$][\w$]*(?:\[-?\d+\]|\.[A-Za-z_$][\w$]*)*$/.test(field)))
      throw Error("Choose 1–16 sequence fields using member names or integer indices.");
    const runtimeId = await this.call("get", { path: object.path + ".m_inst_id", radix: "decimal" });
    if (!nativeId.test(runtimeId)) throw Error("The sequence runtime identity is unavailable.");
    const sequence = await this.liveUvmSequence(object.path);
    const name = sequence.name.replace(/[^\w$]/g, "_");
    const root = "uvm_sequences." + name + "_" + runtimeId;
    const selected = [...new Set<string>(fields)].map(field => ({
      path: root + "." + field, target: object.path + "." + field, objectPath: object.path, runtimeId, identity,
    }));
    const added = await this.captureWaveValues(selected);
    return { fields: added.signals, tick: added.tick, scale: added.scale };
  }

  private async removeWaveValueProbes() {
    for (const probe of this.fieldProbes.values())
      for (const id of probe.ids)
        await this.call("removeWaveValue", { id }).catch(() => undefined);
    this.fieldProbes.clear();
    this.lifetime.signal.throwIfAborted();
  }

  private async waveValueDeclaration(path: string) {
    const [type, left, right] = (await this.call("waveValueKind", { path }).catch(() => "bits"))
      .split(/\r?\n/).at(-1)!.split(" ");
    const range = [Number(left), Number(right)] as const;
    return { type, range: range.every(Number.isSafeInteger) ? range : undefined };
  }

  private async installWaveValue(target: WaveValueTarget, reboundHandle = target.classHandle) {
    const pinRoot = target.pinnedIdentity ? reboundHandle : undefined;
    const path = pinRoot ? pinRoot + target.target.slice(target.classHandle!.length) : target.target;
    let kind: WaveValueKind = "collection";
    let reportedRange: WavePackedRange | undefined;
    const objectRange = target.classPackedRange;
    if (target.classHandle) {
      kind = objectRange ? "collection-vpi-bits" : target.classReference ? "collection-vpi-reference" :
        target.collectionReal ? "collection-vpi-real" : "collection-vpi";
    } else if (target.sampleAt || target.collectionStatements) {
      const containers = [...path.matchAll(collectionIndices)].map(index => path.slice(0, index.index));
      let supported = false;
      for (const container of containers) {
        const output = await this.call("waveCollectionType", { path: container }).catch(() => "");
        if (/^ARRAY_(?:DYNAMIC|QUEUE|ASSOC)\b/m.test(output)) {
          supported = true;
          break;
        }
      }
      this.lifetime.signal.throwIfAborted();
      if (!supported)
        throw Error("Choose an element or member of a VCS dynamic array, queue, or associative array.");
      if (target.collectionStatements || needsCollectionVpi(path)) {
        kind = target.collectionReal ? "collection-vpi-real" : "collection-vpi";
      } else {
        const type = (await this.call("waveValueKind", { path }).catch(() => "")).split(/\r?\n/).at(-1);
        this.lifetime.signal.throwIfAborted();
        if (type === "real") kind = "real";
      }
    } else {
      const { type, range } = await this.waveValueDeclaration(path);
      kind = type === "string" || type === "reference" || type === "real" ? type : "bits";
      reportedRange = range;
    }
    const key = String(++this.nextFieldProbe);
    const ids: string[] = [];
    let statementScope: string | undefined;
    try {
      let raw: string;
      if (target.collectionStatements) {
        const [scope, count, unavailable, initial] =
          (await this.call("watchCollectionStatements", { path, key, pinRoot, reference: target.classReference })).split(" ");
        ids.push("auto:" + key);
        statementScope = scope;
        raw = initial;
        if (Number(unavailable)) this.event("output", { category: "console",
          output: "VCS statement sampling for " + path + " in " + scope + " registered " + count +
            " callbacks and skipped " + unavailable + " source locations.\n" });
      } else {
        raw = await this.call("readWaveValue", { path, kind });
      }
      if (kind === "collection-vpi" && raw.startsWith("r")) kind = "collection-vpi-real";
      const objectWidth = objectRange && Math.abs(objectRange[0] - objectRange[1]) + 1;
      const value = raw === "?" && !(kind === "collection" || kind.startsWith("collection-vpi"))
        ? undefined : decodeWaveValue(raw, kind, objectWidth);
      if (value === undefined) {
        if (kind === "real")
          throw Error("Full-precision sampling of " + path + " requires the Wave Workbench VPI real reader and a readable VPI handle. You can also open a native FSDB recording.");
        throw Error("VCS could not sample " + path + ".");
      }
      const width = objectWidth ?? (kind === "bits" ? value.length : 1);
      const naturalRange = objectRange ?? (kind === "bits" && reportedRange?.every(Number.isSafeInteger) &&
        Math.abs(reportedRange[0] - reportedRange[1]) + 1 === width ? reportedRange : undefined);
      let projection: WaveProjection | undefined;
      if (target.range) {
        if (!naturalRange || target.range.some(bit => bit < Math.min(...naturalRange) ||
            bit > Math.max(...naturalRange)))
          throw Error("VCS could not resolve the packed range of " + target.path + ".");
        const from = Math.abs(naturalRange[0] - target.range[0]);
        const to = Math.abs(naturalRange[0] - target.range[1]);
        projection = { start: Math.min(from, to), end: Math.max(from, to) + 1, reverse: from > to };
      }
      if (!target.collectionStatements) {
        for (const point of target.sampleAt ?? [undefined]) {
          ids.push(await this.call("recordWaveValue", {
            path, objectPath: target.objectPath, runtimeId: target.runtimeId, key, kind, width: String(width),
            ...(point && { file: await this.verifySourceFile(point.file), line: String(point.line) }),
          }));
        }
      }
      if (kind === "collection-vpi-real") target.collectionReal = true;
      return {
        key, ids, path: target.path, value: projection ? projectWaveValue(value, projection) : value,
        width, kind, range: target.range ?? naturalRange, projection, sampleAt: target.sampleAt, statementScope,
        completeRange: naturalRange && isDesignWaveTarget(target) &&
          (!target.range || samePackedRange(target.range, naturalRange)) ? naturalRange : undefined,
      };
    } catch (error) {
      for (const id of ids) await this.call("removeWaveValue", { id }).catch(() => undefined);
      throw error;
    }
  }

  private appendWaveCapture(
    probes: Awaited<ReturnType<VcsDebugSession["installWaveValue"]>>[],
    reveal = false,
    missingPinned: readonly WaveValueTarget[] = [],
    layout?: LiveSignalLayout,
  ) {
    if (!probes.length && !missingPinned.length && !this.openWaveCapture) return;
    const newPass = !this.sequenceFieldWave || this.sequenceFieldWave.closed;
    if (newPass) this.sequenceFieldWave = new VcsSequenceFieldWave(++this.fieldWavePass, this.sequenceFieldWave?.signalLayout);
    const wave = this.sequenceFieldWave!;
    for (const { key, ids, path, value, width, kind, range, projection, completeRange, sampleAt, statementScope } of probes) {
      this.fieldProbes.set(key, { path, ids, width, kind, projection, completeRange });
      if (sampleAt) wave.registerSourceSamples(path, sampleAt);
      if (statementScope) wave.registerStatementSamples(path, statementScope);
      const channel = kind === "real" || kind === "collection-vpi-real" ? "real" :
        kind === "bits" || kind === "collection-vpi-bits" ? "digital" : "text";
      wave.record(this.tick, this.scale, path, value, channel, range);
    }
    for (const { path, collectionReal, classPackedRange } of missingPinned) {
      if (classPackedRange) {
        const [left, right] = classPackedRange;
        wave.record(this.tick, this.scale, path, "x".repeat(Math.abs(left - right) + 1), "digital", classPackedRange);
      } else {
        const value = collectionReal ? "nan" : unavailableTextSample;
        wave.record(this.tick, this.scale, path, value, collectionReal ? "real" : "text");
      }
    }
    if (layout) wave.setSignalLayout(mergeVcsWaveSignalLayout(wave.signalLayout, layout));
    wave.position(this.tick, this.scale, "paused");
    if (newPass) this.captureChanged?.(wave, reveal);
  }

  private async restoreWaveCapture() {
    const unavailable: string[] = [];
    const missingPinned: WaveValueTarget[] = [];
    const probes = [];
    const identities = new Map<string, { identity: string; runtimeId: string } | undefined>();
    const pinnedHandles = new Map<string, string | undefined>();
    if (BigInt(this.tick) <= BigInt(Number.MAX_SAFE_INTEGER)) {
      await this.selectActiveFrame();
      for (const target of this.waveTargets.values()) {
        try {
          const { pinnedIdentity, classHandle } = target;
          if (pinnedIdentity && classHandle) {
            if (!pinnedHandles.has(pinnedIdentity)) {
              const current = await this.call("objectIdentity", { path: classHandle }).catch(() => "");
              let handle = current === pinnedIdentity ? classHandle : undefined;
              if (!handle) {
                await this.scanObjectHandles([classHandle.slice(0, classHandle.lastIndexOf("."))], candidate => {
                  if (candidate.identity === pinnedIdentity && collectionPath.test(candidate.path)) {
                    handle = candidate.path;
                    return true;
                  }
                });
              }
              pinnedHandles.set(pinnedIdentity, handle);
            }
            const handle = pinnedHandles.get(pinnedIdentity);
            if (!handle) {
              unavailable.push(target.path);
              missingPinned.push(target);
              continue;
            }
            probes.push(await this.installWaveValue(target, handle));
            continue;
          }
          const { objectPath } = target;
          if (objectPath) {
            if (!identities.has(objectPath)) {
              const actual = await this.call("objectIdentity", { path: objectPath }).catch(() => "");
              const runtimeId = actual && await this.call("get", { path: objectPath + ".m_inst_id", radix: "decimal" })
                .catch(() => "");
              identities.set(objectPath, actual && runtimeId ? { identity: actual, runtimeId } : undefined);
            }
            const actual = identities.get(objectPath);
            if (actual?.identity !== target.identity || actual?.runtimeId !== target.runtimeId || !actual) {
              unavailable.push(target.path);
              continue;
            }
          }
          probes.push(await this.installWaveValue(target));
        } catch {
          this.lifetime.signal.throwIfAborted();
          unavailable.push(target.path);
          if (target.pinnedIdentity) missingPinned.push(target);
        }
      }
    } else unavailable.push(...this.waveTargets.keys());
    this.appendWaveCapture(probes, this.openWaveCapture, missingPinned);
    if (unavailable.length)
      this.event("output", { category: "console",
        output: "VCS waveform channels unavailable at " + this.tick + " × " + this.scale +
          " — " + unavailable.join(", ") + "\n" });
  }

  private async readWaveDesignScope(
    scope: string | undefined, portsOnly: boolean, categories: readonly LiveCaptureCategory[],
  ): Promise<WaveDesignCatalog | undefined> {
    const output = await this.call("waveDesignScope", { path: scope, portsOnly, categories: categories.join(" ") });
    if (/^scopeUnavailable$/m.test(output)) return;
    const scopes = new Map<string, { path: string; kind: string }>();
    const signals = new Map<string, WaveDesignCatalog["signals"][number]>();
    const collections = new Map<string, NonNullable<LiveDesignScope["collections"]>[number]>();
    const objects = new Set<string>();
    for (const [, category, hex, detail] of output.matchAll(/^(scope|port|signal|collection|object):((?:[0-9a-f]{2})+):(\w+)$/gm)) {
      const path = Buffer.from(hex, "hex").toString("utf8");
      if (path.length > 512 || (scope && !path.startsWith(scope + "."))) continue;
      if (category === "scope" && vcsDesignScope.test(path)) scopes.set(path, { path, kind: detail });
      if (category === "object" && vcsDesignSignal.test(path)) objects.add(path);
      if (category === "collection" && vcsDesignSignal.test(path) &&
          (detail === "ARRAY_DYNAMIC" || detail === "ARRAY_QUEUE" || detail === "ARRAY_ASSOC"))
        collections.set(path, { path, kind: detail });
      if ((category === "port" || category === "signal") && vcsDesignSignal.test(path) && !signals.has(path)) {
        const declaration = Buffer.from(detail, "hex").toString("utf8");
        signals.set(path, { path, declaration, ...(category === "port" && { port: true }) });
      }
    }
    return { scopes: [...scopes.values()], signals: [...signals.values()],
      ...(collections.size && { collections: [...collections.values()] }),
      ...(objects.size && { objects: [...objects] }), truncated: /^truncated$/m.test(output) };
  }

  private async waveDesignScope(
    value: unknown, portsOnly = false, depth = 1, categories: readonly LiveCaptureCategory[] = liveCaptureCategories,
  ) {
    if ((value !== undefined || portsOnly) &&
        (typeof value !== "string" || value.length > 512 || !vcsDesignScope.test(value)))
      throw Error("Choose an elaborated VCS instance path.");
    const scope = value as string | undefined;
    const directory = new Map<string | undefined, WaveDesignCatalog | undefined>();
    const read = async (path: string | undefined) => {
      if (!directory.has(path)) directory.set(path, await this.readWaveDesignScope(path, portsOnly, categories));
      return directory.get(path);
    };
    const children = async (path: string | undefined): Promise<LiveDesignScope> => {
      let catalog = await read(path);
      let ancestor = path;
      // UCLI flattens generate scopes into their nearest enclosing instance.
      while (!catalog && ancestor?.includes(".") && !portsOnly) {
        ancestor = ancestor.slice(0, ancestor.lastIndexOf("."));
        catalog = await read(ancestor);
      }
      if (!catalog) throw Error("VCS could not resolve instance " + path + ".");
      const prefix = path ? path + "." : "";
      const scopes = new Map<string, LiveDesignScope["scopes"][number]>();
      const signals: LiveDesignScope["signals"] = [];
      const addIntermediate = (fullPath: string) => {
        const boundary = fullPath.indexOf(".", prefix.length);
        if (boundary < 0) return false;
        const parent = fullPath.slice(0, boundary);
        if (!scopes.has(parent)) scopes.set(parent, { path: parent, kind: "generate" });
        return true;
      };
      for (const item of catalog.scopes) {
        if (item.path.startsWith(prefix) && !addIntermediate(item.path)) scopes.set(item.path, item);
      }
      for (const item of catalog.signals) {
        if (item.declaration.startsWith(prefix) && !addIntermediate(item.declaration))
          signals.push({ path: item.path, ...(item.port && { port: true }) });
      }
      const collections = catalog.collections?.filter(item => item.path.startsWith(prefix) && !addIntermediate(item.path));
      const objects = catalog.objects?.filter(item => item.startsWith(prefix) && !addIntermediate(item));
      if (ancestor !== path && !signals.length && !scopes.size && !collections?.length && !objects?.length && !catalog.truncated)
        throw Error("VCS could not resolve instance " + path + ".");
      return { scopes: [...scopes.values()], signals, ...(collections?.length && { collections }),
        ...(objects?.length && { objects }), truncated: catalog.truncated };
    };
    const first = await children(scope);
    if (depth === 1) return first;
    const signals = new Map(first.signals.map(item => [item.path, item]));
    const pending = first.scopes.map(item => ({ path: item.path, level: 2 }));
    let truncated = first.truncated;
    for (let index = 0; index < pending.length && !truncated; index++) {
      const { path, level } = pending[index];
      if (depth !== 0 && level > depth) break;
      const nested = await children(path);
      for (const item of nested.signals) signals.set(item.path, item);
      truncated = nested.truncated || signals.size > 128;
      if (depth === 0 || level < depth)
        for (const item of nested.scopes) pending.push({ path: item.path, level: level + 1 });
    }
    return { scopes: first.scopes, signals: [...signals.values()], truncated };
  }

  private async resolveWaveWildcards(patterns: unknown) {
    if (!Array.isArray(patterns) || patterns.length > 128)
      throw Error("Choose up to 128 waveform wildcard patterns.");
    const catalogs = new Map<string, LiveDesignScope>();
    const ranges = new Map<string, WavePackedRange | undefined>();
    const matches: { pattern: string; paths: string[] }[] = [];
    for (const pattern of new Set<unknown>(patterns)) {
      const matcher = typeof pattern === "string" && vcsWaveWildcard(pattern);
      if (!matcher || typeof pattern !== "string")
        throw Error("Use a qualified VCS scope and a wildcard signal name.");
      const { scope, indexed, range, globName } = matcher;
      const catalogKey = scope + (indexed ? "[]" : "");
      let catalog = catalogs.get(catalogKey);
      if (!catalog) {
        try {
          catalog = await this.waveDesignScope(scope, false, 1, indexed ? ["mda"] : []);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "VCS could not resolve instance " + scope + ".")
            throw error;
          catalog = { scopes: [], signals: [], truncated: false };
        }
        if (catalog.truncated) throw Error("VCS could not enumerate all signals under " + scope + ".");
        catalogs.set(catalogKey, catalog);
      }
      const candidates = catalog.signals.map(signal => signal.path).filter(matcher.matches);
      if (!indexed) candidates.sort();
      if (!range) {
        matches.push({ pattern, paths: candidates });
        continue;
      }
      if (indexed) candidates.sort((left, right) => {
        const [a, ...leftIndices] = left.split("[");
        const [b, ...rightIndices] = right.split("[");
        if (a !== b) return a < b ? -1 : 1;
        for (let i = 0; i < leftIndices.length; i++) {
          const difference = Number.parseInt(leftIndices[i], 10) - Number.parseInt(rightIndices[i], 10);
          if (difference) return difference;
        }
        return 0;
      });
      const paths: string[] = [];
      for (const candidate of candidates) {
        if (!ranges.has(candidate)) ranges.set(candidate, (await this.waveValueDeclaration(candidate)).range);
        const natural = ranges.get(candidate);
        if (!natural) continue;
        if (indexed) paths.push(candidate + "[" + natural.join(":") + "]");
        else if (globName ? samePackedRange(natural, range) :
          range.every(bit => bit >= Math.min(...natural) && bit <= Math.max(...natural))) {
          paths.push(candidate + "[" + range.join(":") + "]");
        }
      }
      matches.push({ pattern, paths });
    }
    return { matches };
  }

  private async loadWaveSignalList(
    list: ReturnType<typeof readVcsWaveSignalList> | undefined,
    launch = false,
    restart?: VcsWaveRestartState,
  ) {
    const sourceLayout = list?.layout ?? { groups: [], rows: [] };
    const patterns = sourceLayout.rows.filter(row => row.wildcard).map(row => row.path);
    const { matches } = await this.resolveWaveWildcards(patterns);
    const resolved = new Map(matches.map(({ pattern, paths }) => [pattern, paths]));
    const rows = sourceLayout.rows.flatMap(({ wildcard, path, ...row }) =>
      (wildcard ? resolved.get(path) ?? [] : [path]).map(path => ({ path, ...row })));
    const paths = [...new Set(rows.map(row => row.path))];
    const unmatched = matches.filter(item => !item.paths.length).map(item => item.pattern);
    if (list && !paths.length)
      throw Error(unmatched.length ? "No VCS signals match " + unmatched.join(", ") + "." :
        "The signal list does not contain supported HDL paths.");
    const targets = new Map(paths.map(path => [path, { path, ...vcsWaveSignalPath(path)! }]));
    if (launch) {
      for (const path of this.defaultSignals)
        if (!targets.has(path)) targets.set(path, { path, target: path });
    }
    for (const path of restart?.paths ?? []) {
      if (targets.has(path)) continue;
      const selection = vcsWaveSignalPath(path);
      if (selection) targets.set(path, { path, ...selection });
    }
    const loaded = { groups: sourceLayout.groups, rows };
    const layout = restart?.layoutFromViewer && restart.layout ? restart.layout
      : restart?.layout ? mergeVcsWaveSignalLayout(loaded, restart.layout) : loaded;
    await this.selectActiveFrame();
    const { signals } = await this.captureWaveValues([...targets.values()], { layout, reveal: launch });
    return { signals, unmatched, skipped: list?.skipped ?? [] };
  }

  private async captureWaveValues(
    selected: WaveValueTarget[], options?: { layout: LiveSignalLayout; reveal: boolean },
  ) {
    if (this.sequenceFieldWave?.closed) {
      await this.removeWaveValueProbes();
    }
    const existing = new Set([...this.fieldProbes.values()].map(probe => probe.path));
    if (BigInt(this.tick) > BigInt(Number.MAX_SAFE_INTEGER))
      throw Error("The live waveform time exceeds the viewer's supported integer range.");
    const knownPaths = new Set(this.waveTargets.keys());
    const complete = new Map<string, { path: string; range: WavePackedRange }>();
    let installed = 0;
    for (const probe of this.fieldProbes.values()) {
      installed += probe.ids.length;
      const target = this.waveTargets.get(probe.path);
      if (target && probe.completeRange) complete.set(target.target, { path: target.path, range: probe.completeRange });
    }
    const aliases = new Map<string, string>();
    const pending: Awaited<ReturnType<VcsDebugSession["installWaveValue"]>>[] = [];
    const fresh: WaveValueTarget[] = [];
    try {
      for (const target of selected) {
        if (existing.has(target.path) || aliases.has(target.path)) continue;
        const full = isDesignWaveTarget(target) && complete.get(target.target);
        if (full && (!target.range || samePackedRange(target.range, full.range))) {
          aliases.set(target.path, full.path);
          continue;
        }
        knownPaths.add(target.path);
        if (knownPaths.size > 128)
          throw Error("The live VCS waveform holds up to 128 signals and fields.");
        if (installed + (target.sampleAt?.length ?? 1) > 128)
          throw Error("The live VCS waveform holds up to 128 active probes.");
        const probe = await this.installWaveValue(target);
        pending.push(probe);
        fresh.push(target);
        installed += probe.ids.length;
        existing.add(target.path);
        if (probe.completeRange) complete.set(target.target, { path: target.path, range: probe.completeRange });
      }
    } catch (error) {
      for (const probe of pending)
        for (const id of probe.ids)
          await this.call("removeWaveValue", { id }).catch(() => undefined);
      throw error;
    }
    for (const target of fresh) this.waveTargets.set(target.path, target);
    const layout = options && {
      groups: options.layout.groups,
      rows: options.layout.rows.map(row => ({ ...row, path: aliases.get(row.path) ?? row.path })),
      ...(options.layout.hidden?.length && {
        hidden: [...new Set(options.layout.hidden.map(path => aliases.get(path) ?? path))],
      }),
    };
    this.appendWaveCapture(pending, options?.reveal, [], layout);
    return {
      signals: [...new Set(selected.map(({ path }) => aliases.get(path) ?? path))],
      tick: this.tick, scale: this.scale,
      ...(aliases.size && { aliases: Object.fromEntries(aliases) }),
    };
  }

  private async selectedObjectWaveform(args: Body) {
    await this.selectActiveFrame();
    if (args.path !== undefined) {
      if (typeof args.path !== "string" || args.path.length > 512 || !vcsDesignSignal.test(args.path))
        throw Error("Choose a qualified VCS class handle.");
      return { path: args.path, member: undefined, fixedOnly: false };
    }
    const expression = typeof args.watchExpression === "string" ? args.watchExpression.trim() : undefined;
    const object = expression
      ? this.watchedObjects.get(expression)
      : this.objectReferences.get(Number(args.variablesReference || args.parentReference));
    if (!object || object.baseClass)
      throw Error("The selected object is unavailable at the current pause.");
    const member = args.memberPath;
    const direct = expression || args.variablesReference;
    let path = object.path;
    if (typeof member === "string" && !direct && !member.startsWith(path + "."))
      throw Error("Choose a member of the selected VCS object.");
    const suffix = typeof member === "string" && !direct ? member.slice(path.length) : undefined;
    const fixedOnly = !await this.staticReference(path);
    if (fixedOnly) {
      if (object.thread !== this.currentThread || (object.frame && !this.isActiveFrame(object.frame)))
        throw Error("Select the active VCS frame to capture a local object.");
      const scope = this.current?.name;
      if (!scope || !vcsDesignScope.test(scope))
        throw Error("VCS did not report an active scope for the selected local object.");
      if (!path.startsWith(scope + ".")) {
        const resolved = await this.watchObjectPath(path);
        if (!resolved || !resolved.startsWith(scope + "."))
          throw Error("VCS could not resolve the local object in the active frame.");
        path = resolved;
      }
    }
    if (path.length > 512 || !collectionPath.test(path))
      throw Error("VCS did not report a qualified handle for the selected object.");
    return { path, member: suffix === undefined ? undefined : path + suffix, fixedOnly };
  }

  private objectVariable(name: string, value: string, path: string | undefined, thread: number, frame?: Frame) {
    if (!path) return { name, value, variablesReference: 0 };
    if (value === "()") return {
      name, value, evaluateName: path, variablesReference: 0,
      __vscodeVariableMenuContext: "waveVcsDeclaration",
    };
    return {
      name,
      value,
      evaluateName: path,
      variablesReference: this.objectReference(path, thread, undefined, frame),
      ...(!frame && this.ucli.status().checkpoint
        ? { type: watchObjectType, __vscodeVariableMenuContext: "waveVcsObject" }
        : { type: "VCS class", __vscodeVariableMenuContext: "waveVcsObjectTrack" }),
    };
  }

  private async objectMembers(reference: number) {
    const object = this.objectReferences.get(reference);
    if (!object) return { variables: [] };
    if (!object.frame && this.nativeThreads.has(object.thread))
      await this.call("thread", { thread: String(object.thread) });
    const depth = object.baseClass?.depth ?? 0;
    const output = object.frame
      ? await this.readSelectedFrame(object.frame, object.thread,
          () => this.call("frameObjectMembers", { path: object.path }))
      : await this.call("objectMembers", {
          path: object.path,
          inheritanceDepth: this.groupInheritedMembers ? String(depth) : undefined,
        });
    const variables = output.split("\n").flatMap<Body>(line => {
      if (!/^(?:[0-9a-f]*:){4}3[012]$/.test(line)) return [];
      const [name, value, type, path, inspectable] = line.split(":").map(field => Buffer.from(field, "hex").toString("utf8"));
      if (inspectable === "2") return [{
        name, value, type: "VCS super · " + type,
        variablesReference: this.objectReference(object.path, object.thread, {
          constructor: path, name: type, depth: depth + 1,
        }),
        __vscodeVariableMenuContext: "waveVcsDeclaration",
      }];
      const memberPath = isVcsReadPath(path) ? path : undefined;
      const dimensions = vcsArrayDimensions(type);
      if (memberPath && dimensions.length) return [{
        name, value, evaluateName: memberPath,
        ...this.arrayReference({ path: memberPath, dimensions, thread: object.thread, frame: object.frame }),
      }];
      if (memberPath && vcsAggregateType.test(type)) return [{
        name, value, evaluateName: memberPath, ...this.aggregateReference({ ...object, path: memberPath }),
      }];
      const variable = this.objectVariable(
        name, value, inspectable === "1" ? memberPath : undefined, object.thread, object.frame,
      );
      const editable = memberPath && inspectable === "0" && (!object.frame || this.isActiveFrame(object.frame)) &&
        (/^'b[01xz]+$/i.test(value) || vcsTypedScalar.test(type));
      return [{
        type: memberPath ? (editable ? "VCS editable member · " : "VCS member · ") + type : type,
        ...(memberPath ? { __vscodeVariableMenuContext: editable ? "waveVcsEditableMember" : "waveVcsObjectMember" } : {}),
        ...variable,
        evaluateName: memberPath,
      }];
    });
    return { variables };
  }

  private async watchObjectPath(expression: string) {
    const output = await this.call("watchObjectPath", { path: expression }).catch(() => "");
    const encoded = /^WW_WATCH_OBJECT ((?:[0-9a-f]{2})+)$/m.exec(output)?.[1];
    const path = encoded && Buffer.from(encoded, "hex").toString("utf8");
    return path && isVcsReadPath(path) ? path : undefined;
  }

  private async readWatchValue(path: string) {
    const typed = parseVcsDebugValue(await this.call("readDebugValue", { path }).catch(() => ""));
    if (typed) return { result: typed.value, kind: typed.kind, dimensions: typed.dimensions };
    return { result: await this.call("get", { path }), kind: "integral", dimensions: [] };
  }

  private async evaluateWatch(expression: string, frameId: unknown) {
    this.watchedObjects.delete(expression);
    this.watchedScalarValues.delete(expression);
    this.watchedArrays.delete(expression);
    const watchFrameId = Number(frameId ?? 0);
    const frameValues = this.watchedFrameValues.get(watchFrameId) ?? new Map<string, VcsObjectReference>();
    frameValues.delete(expression);
    const frame = this.frame(frameId);
    const thread = this.currentThread;

    // VS Code keeps the previous type on errors or when an evaluate response omits it.
    let result: string | undefined;
    let kind = "integral";
    let packedDimensions: VcsArrayRange[] = [];
    let resolvedPath: string | undefined;
    let knownObjectPath: string | undefined;
    try {
      ({ result, kind, dimensions: packedDimensions, path: resolvedPath } =
        await this.evaluateFrameValue(expression, frameId, path => this.readWatchValue(path)));
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      // A named testbench block can expose an exact handle even when its frame is unavailable.
      if (message === unavailableFrame && expression.includes(".") && !expression.startsWith("this.")) {
        await this.selectActiveFrame();
        knownObjectPath = await this.watchObjectPath(expression);
        if (knownObjectPath === expression) {
          try {
            ({ result, kind } = await this.readWatchValue(knownObjectPath));
          } catch (error) {
            message = error instanceof Error ? error.message : String(error);
          }
        }
      }
      if (result === undefined) return { result: message, type: "Unavailable", variablesReference: 0 };
    }
    const selectedThread = this.selectableFrameThread(frame);
    const valuePath = resolvedPath ?? expression;
    if (isVcsEditableValue(kind, result) && isVcsReadPath(valuePath)) {
      const reference = {
        path: valuePath, thread: selectedThread ?? thread, frame: selectedThread === undefined ? undefined : frame,
      };
      this.watchedScalarValues.set(expression, reference);
      frameValues.set(expression, reference);
      this.watchedFrameValues.set(watchFrameId, frameValues);
      return { result, ...(packedDimensions.length
          ? { ...this.arrayReference({ ...reference, dimensions: packedDimensions }), type: "VCS packed value" }
          : kind === "packed" ? this.aggregateReference(reference, true)
          : { type: "VCS " + kind + " value", variablesReference: 0 }),
        ...(frame && { memoryReference: "wave-vcs-watch:" + this.objectBrowsePause + ":" + watchFrameId }) };
    }
    const readType = () => this.call("valueType", { path: valuePath });
    const type = !knownObjectPath && result.startsWith("(") && result !== "()"
      ? vcsValueType.exec(await (frame && selectedThread !== undefined
          ? this.readSelectedFrame(frame, selectedThread, readType) : readType()).catch(() => ""))?.[1]
      : undefined;
    const dimensions = type ? vcsArrayDimensions(type) : [];
    if (dimensions.length) {
      const array = {
        path: valuePath, dimensions, thread: selectedThread ?? this.currentThread,
        frame: selectedThread === undefined ? undefined : frame, scopeFrame: frame,
      };
      this.watchedArrays.set(expression, array);
      return { result, type: "VCS array", ...this.arrayReference(array) };
    }
    if (type && vcsAggregateType.test(type))
      return { result, ...this.aggregateReference({ path: valuePath, thread: selectedThread ?? thread,
        frame: selectedThread === undefined ? undefined : frame }) };
    if (frame && selectedThread !== undefined && result.startsWith("(") && result !== "()") {
      if (type?.startsWith("CLASS ")) {
        const variablesReference = this.objectReference(expression, selectedThread, undefined, frame);
        this.watchedObjects.set(expression, { path: expression, thread: selectedThread, frame });
        return { result, type: "VCS class", variablesReference };
      }
    }
    if (result.startsWith("(") && result !== "()") {
      const path = knownObjectPath ?? (resolvedPath !== undefined ? await this.watchObjectPath(resolvedPath) : undefined);
      if (path) {
        const variablesReference = this.objectReference(path, thread);
        this.watchedObjects.set(expression, { path, thread });
        return { result, type: this.ucli.status().checkpoint ? watchObjectType : "VCS class", variablesReference };
      }
    }
    return { result, type: "Value", variablesReference: 0 };
  }

  private async depositDebugValue(args: Body, watchFrameId?: number) {
    if (args.pause !== undefined && args.pause !== this.objectBrowsePause)
      throw Error("The simulation moved. Reselect the VCS variable before changing its value.");
    const expression = typeof args.watchExpression === "string" ? args.watchExpression.trim() : undefined;
    const watchParent = typeof args.watchParent === "string" ? args.watchParent.trim() : undefined;
    const parentReference = Number(args.parentReference);
    const array = expression ? undefined : this.arrayReferences.get(parentReference) ??
      (watchParent ? this.watchedArrays.get(watchParent) : undefined);
    const aggregate = this.aggregateReferences.get(parentReference);
    const watchValues = watchFrameId === undefined ? this.watchedScalarValues : this.watchedFrameValues.get(watchFrameId);
    let reference = expression ? watchValues?.get(expression)
      : array ?? aggregate ?? (watchParent ? this.watchedObjects.get(watchParent) : this.objectReferences.get(parentReference));
    let path = expression ? reference?.path : args.memberPath;
    if (!reference && !expression && typeof path === "string" && /^[A-Za-z_$][\w$]*$/.test(path)) {
      const frame = this.frame(Number(args.parentReference) - 2);
      const thread = this.selectableFrameThread(frame);
      if (frame && frame.assertionScope === undefined) {
        if (thread === undefined) path = await this.expressionPath(path, Number(args.parentReference) - 2);
        reference = { path: "", thread: thread ?? this.currentThread, frame: thread === undefined ? undefined : frame };
      }
    }
    if (!reference || typeof path !== "string" || !isVcsReadPath(path))
      throw Error("Reselect an editable VCS variable or class member at the current pause.");
    if (array) {
      const index = path.startsWith(array.path) && /^\[(-?\d+)\]$/.exec(path.slice(array.path.length));
      const subscript = index ? Number(index[1]) : NaN;
      const [{ first, last }] = array.dimensions;
      if (array.dimensions.length !== 1 || !Number.isSafeInteger(subscript) ||
          subscript < Math.min(first, last) || subscript > Math.max(first, last))
        throw Error("Select an individual element within this VCS array.");
    } else if (aggregate ? !this.aggregateMemberPath(aggregate, path)
      : !expression && reference.path && !path.startsWith(reference.path + ".")) {
      throw Error("Reselect an editable VCS variable or class member at the current pause.");
    }
    const target = path;
    const { frame, thread } = reference;
    // UCLI reads through an attached frame, but Force/Deposit resolves relative paths in the active frame.
    if (frame && !this.isActiveFrame(frame) &&
        !(expression === target && watchFrameId !== undefined && await this.staticReference(target)))
      throw Error("VCS Deposit requires the active execution frame.");
    // A Watch expression can be evaluated in a different stack frame while the input box is open.
    const binding = JSON.stringify([target, thread, frame?.native, frame?.name, frame?.file]);
    if (args.binding !== undefined && args.binding !== binding)
      throw Error("The VCS variable binding changed. Reselect the variable before changing its value.");
    const read = async () => {
      const value = parseVcsDebugValue(await this.call("readDebugValue", { path: target }));
      if (!value) throw Error("VCS could not read the selected editable value.");
      if (!isVcsEditableValue(value.kind, value.value))
        throw Error("VCS could not read the selected integral value.");
      return value;
    };
    const perform = async () => {
      const before = await read();
      if (args.value === undefined) return { path: target, ...before, pause: this.objectBrowsePause, binding };
      if (typeof args.value !== "string" || args.value.length > 4096) throw Error("Enter a VCS value literal.");
      let value = args.value;
      if (before.kind === "real") {
        if (!vcsDebugReal.test(value) || !Number.isFinite(Number(value))) throw Error("Enter a finite real value.");
      } else if (before.kind === "string") {
        if (!vcsDebugString.test(value)) throw Error("Enter a double-quoted string literal.");
      } else if (!(before.kind === "enum" && before.names.includes(value))) {
        if (!vcsForceValue.test(value)) throw Error("Enter a Verilog integral literal or a declared enum name.");
        if (/^-?\d[\d_]*$/.test(value)) {
          const width = before.value.length - 2;
          value = width + "'b" + BigInt.asUintN(width, BigInt(value.replaceAll("_", ""))).toString(2);
        }
      }
      this.recordForwardFields = true;
      try {
        await this.call("depositDebugValue", { path: target, value, kind: before.kind });
        const after = await read();
        this.event("invalidated", { areas: ["variables"] });
        return { path: target, ...after, pause: this.objectBrowsePause };
      } finally {
        this.recordForwardFields = false;
      }
    };
    await this.selectActiveFrame();
    return perform();
  }

  private async variables(args: Body): Promise<{ variables: Body[] }> {
    const ref = Number(args.variablesReference);
    const array = this.arrayReferences.get(ref);
    if (array) return this.arrayMembers(array, args, ref);
    const aggregate = this.aggregateReferences.get(ref);
    if (aggregate) return this.aggregateMembers(aggregate);
    if (ref >= firstObjectReference) return this.objectMembers(ref);
    const frame = this.frame(ref - 2);
    const variableTypes = new Map<string, { type: string; path: string }>();
    let selectedThread: number | undefined;
    let values: [string, string][];
    if (ref === 1)
      values = [
        ["tick", this.tick],
        ["scale", this.scale],
      ];
    else if (ref === 2) {
      values = [];
      for (const name of this.defaultSignals)
        values.push([
          name,
          await this.call("get", { path: name }).catch(() => "Unavailable"),
        ]);
    } else {
      if (!frame || frame.assertionScope !== undefined) return { variables: [] };
      const active = this.isActiveFrame(frame);
      selectedThread = this.selectableFrameThread(frame);
      if (active) await this.selectActiveFrame();
      else if (selectedThread === undefined && !await this.staticReference(frame.name, true)) return {
        variables: [{ name: "Locals", value: unavailableFrame, variablesReference: 0 }],
      };
      const scope = active || selectedThread !== undefined ? {} : { path: frame.name };
      const read = async () => {
        const output = await this.call("variables", scope);
        const types = output ? await this.call("variableObjectPaths", scope).catch(() => "") : "";
        return { output, types };
      };
      const { output, types } = selectedThread === undefined ? await read()
        : await this.readSelectedFrame(frame, selectedThread, read);
      values = output.split("\n").flatMap((line) => {
        const entry = /^(\S+)\s+(.*)$/.exec(line.trim());
        return entry ? [[entry[1], entry[2]]] : [];
      });
      for (const [, name, type, path] of types.matchAll(vcsVariableType)) {
        variableTypes.set(name, { type, path: selectedThread === undefined ? path : name });
      }
    }
    return {
      variables: values.map(([name, value]) => {
        if (ref === 2) return { name, value, evaluateName: name, variablesReference: 0,
          __vscodeVariableMenuContext: "waveVcsHdlSignal" };
        const variable = variableTypes.get(name);
        const thread = selectedThread ?? this.currentThread;
        const selection = selectedThread === undefined ? undefined : frame;
        const dimensions = variable ? vcsArrayDimensions(variable.type) : [];
        if (variable && dimensions.length) return {
          name, value, evaluateName: variable.path,
          ...this.arrayReference({ path: variable.path, dimensions, thread, frame: selection }),
        };
        if (variable && vcsAggregateType.test(variable.type)) return { name, value, evaluateName: variable.path,
          ...this.aggregateReference({ path: variable.path, thread, frame: selection }) };
        const path = variable?.type.startsWith("CLASS ") ? variable.path : undefined;
        if (frame && !path && /^[A-Za-z_$][\w$]*$/.test(name) &&
            (/^'b[01xz]+$/i.test(value) || variable && vcsTypedScalar.test(variable.type))) return {
          name, value, evaluateName: name, variablesReference: 0,
          ...(this.isActiveFrame(frame) && { __vscodeVariableMenuContext: "waveVcsIntegralLocal" }),
        };
        return this.objectVariable(name, value, path, thread, selection);
      }),
    };
  }

  private async setVariable(args: Body) {
    const parentReference = Number(args.variablesReference);
    const name = args.name;
    if (typeof name !== "string" || typeof args.value !== "string")
      throw Error("Select an editable VCS variable and enter a value.");
    const array = this.arrayReferences.get(parentReference);
    let variables: Body[];
    if (array) {
      const [{ first, last }] = array.dimensions;
      const index = /^\[(-?\d+)\]$/.exec(name);
      const subscript = index ? Number(index[1]) : NaN;
      if (array.dimensions.length !== 1 || !Number.isSafeInteger(subscript) ||
          subscript < Math.min(first, last) || subscript > Math.max(first, last))
        throw Error("Select an individual element within this VCS array.");
      const start = Math.abs(subscript - first);
      ({ variables } = await this.arrayMembers(array, { start, count: 1 }));
    } else {
      ({ variables } = await this.variables({ variablesReference: parentReference }));
    }
    const selection = variables.filter(variable => variable.name === name);
    if (selection.length !== 1 || !this.editableVariable(selection[0]))
      throw Error("Reselect an editable VCS variable or class member at the current pause.");
    const { value } = await this.depositDebugValue({ parentReference, memberPath: selection[0].evaluateName,
      value: args.value.trim(), pause: args.pause });
    return { value, variablesReference: selection[0].variablesReference };
  }

  private editableVariable(variable: Body) {
    return variable.__vscodeVariableMenuContext === "waveVcsEditableMember" ||
      variable.__vscodeVariableMenuContext === "waveVcsHdlMember" ||
      variable.__vscodeVariableMenuContext === "waveVcsIntegralLocal";
  }

  request(command: string, args: Body): Promise<Body | undefined> {
    if (command === "pause" && this.running) {
      if (this.ucli.interrupt()) return Promise.resolve(undefined);
      return Promise.reject(
        Error("Wait until VCS is executing the run or step command."),
      );
    }
    if (this.running && (command === "waveVcsForceHdlValue" || command === "waveVcsHdlForceTarget" ||
        command === "waveVcsFindHdlForces" || command === "waveVcsDepositDebugValue"))
      return Promise.reject(Error("Pause the VCS simulation before working with signal forces."));
    if (command === "setVariable" || command === "setExpression") {
      if (this.running) return Promise.reject(Error("Pause the VCS simulation before changing a variable."));
      args = { ...args, pause: this.objectBrowsePause };
    }
    if (this.running && ["waveVcsCaptureWaveSignals", "waveVcsLoadWaveSignalList", "waveVcsResolveWaveWildcards", "waveVcsWaveSignalList", "waveVcsBrowseDesign",
      "waveVcsDiscoverCollectionElements", "waveVcsCaptureCollectionElements",
      "waveVcsDiscoverObjectTracks", "waveVcsCaptureObjectTracks"].includes(command))
      return Promise.reject(Error("Pause the VCS simulation before selecting waveform signals."));
    const reply = this.requests.then(() => {
      this.lifetime.signal.throwIfAborted();
      return this.handleRequest(command, args);
    });
    this.requests = reply.catch(() => undefined);
    return reply;
  }

  private async handleRequest(
    command: string,
    args: Body,
  ): Promise<Body | undefined> {
    switch (command) {
      case "waveVcsForceHdlValue":
        return this.changeHdlForce(args);
      case "waveVcsHdlForceTarget":
        return this.hdlForceTarget(args);
      case "waveVcsDepositDebugValue":
        return this.depositDebugValue(args);
      case "setVariable":
        return this.setVariable(args);
      case "setExpression": {
        if (typeof args.expression !== "string" || typeof args.value !== "string")
          throw Error("Select an editable VCS Watch expression and enter a value.");
        if (args.frameId !== undefined) {
          const frame = this.frame(args.frameId);
          if (!frame) throw Error("VCS Deposit requires a current execution frame.");
          if (!this.isActiveFrame(frame) && !await this.staticReference(args.expression.trim()))
            throw Error("VCS Deposit requires the active execution frame for a relative path.");
        }
        const watchFrameId = Number(args.frameId ?? 0);
        const expression = args.expression.trim();
        const { value, kind, dimensions } = await this.depositDebugValue({ watchExpression: expression,
          value: args.value.trim(), pause: args.pause }, watchFrameId);
        const reference = this.watchedFrameValues.get(watchFrameId)?.get(expression);
        return { value, ...(reference && dimensions?.length
          ? this.arrayReference({ ...reference, dimensions })
          : kind === "packed" && reference ? this.aggregateReference(reference, true)
          : { variablesReference: 0 }) };
      }
      case "waveVcsFindHdlForces":
        return this.findHdlForces(args);
      case "waveVcsActiveHdlScope":
        return { path: this.current?.name && vcsDesignScope.test(this.current.name) ? this.current.name : undefined };
      case "configurationDone":
        if (this.configured)
          throw Error("The simulation is already configured.");
        this.configured = true;
        if (this.openWaveCapture && !this.loadedStartupWaveList) {
          for (const path of this.defaultSignals) this.waveTargets.set(path, { path, target: path });
          try {
            await this.restoreWaveCapture();
          } catch (error) {
            this.lifetime.signal.throwIfAborted();
            this.event("output", { category: "stderr", output: String(error) + "\n" });
          }
        }
        if (this.stopOnEntry) return;
        return this.move("run", {}, "pause");
      case "setBreakpoints":
        return this.setBreakpoints(args);
      case "breakpointLocations":
        return { breakpoints: [] };
      case "setExceptionBreakpoints":
        return { breakpoints: [] };
      case "threads":
        return this.threads();
      case "stackTrace":
        return this.stack(args);
      case "scopes": {
        const frame = this.frame(args.frameId);
        if (!frame) throw Error("Select a current execution frame before browsing variables.");
        return {
          scopes: [
            { name: "Simulation", variablesReference: 1, expensive: false },
            ...(this.defaultSignals.length
              ? [{ name: "Signals", variablesReference: 2, expensive: false }]
              : []),
            ...(frame.assertionScope === undefined
              ? [
                  {
                    name: "Locals",
                    variablesReference: Number(args.frameId) + 2,
                    expensive: false,
                  },
                ]
              : []),
          ],
        };
      }
      case "variables": {
        const result = await this.variables(args);
        return { variables: result.variables.map((variable: Body) => this.editableVariable(variable) ? variable
          : { ...variable, presentationHint: { attributes: ["readOnly"] } }) };
      }
      case "evaluate": {
        const expression = String(args.expression ?? "").trim();
        if (args.frameId !== undefined && !this.frame(args.frameId))
          throw Error("Select a current execution frame before evaluating an expression.");
        if (args.context === "watch" && expression !== "$tick" && expression !== "$timeFs")
          return this.evaluateWatch(expression, args.frameId);
        const result =
          expression === "$tick"
            ? this.tick
            : expression === "$timeFs"
              ? String(this.timeFs())
              : (await this.evaluateFrameValue(expression, args.frameId, async path => ({
                  result: await this.call("get", { path }),
                }))).result;
        return { result, variablesReference: 0, ...(args.context === "watch" ? { type: "Value" } : {}) };
      }
      case "continue":
        return this.move("run", {}, "pause");
      case "waveVcsStepIntoSolver":
        return this.move("stepSolver", {}, "step");
      case "next":
      case "stepIn":
      case "stepBack": {
        const action = command === "stepIn" ? "step" : command === "stepBack" ? "reverseStep" : "next";
        const thread = args.threadId;
        if (thread === undefined)
          return this.move(action, {}, "step");
        if (thread === this.currentThread) {
          if (action === "reverseStep") {
            await this.threads();
            if (this.nativeThreads.has(thread)) return this.move(action, { thread: String(thread) }, "step");
          }
          return this.move(action, {}, "step");
        }
        return this.move(action, { thread: await this.requireThread(thread) }, "step");
      }
      case "reverseContinue":
        return this.reverseContinue();
      case "waveRunToTime":
      case "waveReverseToTime": {
        const time = this.timeArgument(args.timeFs);
        const reverse = command === "waveReverseToTime";
        if (
          reverse
            ? BigInt(String(args.timeFs)) >= this.timeFs()
            : BigInt(String(args.timeFs)) <= this.timeFs()
        )
          throw Error("Choose a time in the requested simulation direction.");
        return this.move(
          reverse ? "reverseToTimePoint" : "runToTime",
          { time },
          "goto",
        );
      }
      case "waveReverseToSignal":
        return this.move(
          "reverseToSignal",
          { path: args.signal, edge: args.edge ?? "change" },
          "breakpoint",
        );
      case "waveReverseToSource":
        if (typeof args.path !== "string") throw Error("Choose a VCS source path.");
        return this.move(
          "reverseToSource",
          { line: String(args.line), path: await this.verifySourceFile(args.path) },
          "goto",
        );
      case "waveVcsToggleInheritedMembers":
        this.groupInheritedMembers = !this.groupInheritedMembers;
        for (const [reference, object] of this.objectReferences) {
          if (object.baseClass) this.objectReferences.delete(reference);
        }
        this.event("invalidated", { areas: ["variables"] });
        return { grouped: this.groupInheritedMembers };
      case "waveVcsUvmComponent": {
        const name = args.name;
        if (typeof name !== "string" || name.length > 512 ||
            !/^[\w$-]+(?:\.[\w$-]+)*$/.test(name))
          throw Error("Choose a recorded UVM component name.");
        const path = "uvm_pkg.uvm_top" + name.split(".").map(part =>
          ".m_children[" + JSON.stringify(part) + "]").join("");
        let object: { identity?: string; constructor?: string };
        let instanceId: string;
        try {
          instanceId = (await this.call("get", { path: path + ".m_inst_id", radix: "decimal" })).trim();
          object = JSON.parse(await this.call("objectClass", { path }));
        } catch {
          throw Error("VCS could not resolve this UVM component at the current pause.");
        }
        if (!/^\d+$/.test(instanceId))
          throw Error("VCS could not resolve this UVM component at the current pause.");
        return { name, path, instanceId, ...object,
          variablesReference: this.objectReference(path, this.currentThread), tick: this.tick, scale: this.scale };
      }
      case "waveVcsUvmSequence": {
        const path = args.path ?? "this";
        if (typeof path !== "string" || !isVcsReadPath(path))
          throw Error("Specify a VCS sequence handle path.");
        await this.selectActiveFrame();
        return { ...await this.liveUvmSequence(path, undefined, path === "this" ? this.currentThread : undefined) };
      }
      case "waveVcsUvmSequenceThreadHistory": {
        const object = args.object;
        if (object !== undefined && (typeof object !== "string" || !nativeId.test(object)))
          throw Error("Specify a UVM runtime object ID.");
        return { enabled: this.sequenceRecording, dropped: this.droppedSequenceThreadEvents,
          events: this.sequenceThreadEvents.filter(event => object === undefined || event.object === object) };
      }
      case "waveVcsUvmSequenceCatalog": {
        const scope = args.scope;
        if (scope !== undefined && (typeof scope !== "string" || !assertionPath.test(scope)))
          throw Error("Specify a VCS scope path.");
        await this.selectActiveFrame();
        const receiver = await this.liveUvmSequence("this", undefined, this.currentThread).catch(() => undefined);
        const candidates = new Map<string, { handle: VcsHandle; thread?: number; concrete: boolean }>();
        const coverage = await this.scanObjectHandles(typeof scope === "string" ? [scope] : [], (handle, thread) => {
          if (!handle.sequence || !handle.identity) return;
          const concrete = vcsSequenceClass(handle.identity)?.split("::").at(-1) === handle.type;
          const previous = candidates.get(handle.identity);
          if (!previous || (concrete && !previous.concrete) ||
              (concrete === previous.concrete && handle.path.length < previous.handle.path.length))
            candidates.set(handle.identity, { handle, thread, concrete });
        }, true);
        await this.selectActiveFrame();
        const sequences: UvmLiveSequence[] = [];
        for (const [identity, { handle, thread }] of candidates) {
          const sequence = await this.liveUvmSequence(handle.path, identity, thread).catch(() => undefined);
          if (sequence) sequences.push(sequence);
          else coverage.unavailable++;
        }
        if (receiver) {
          const alias = sequences.find(row => row.identity === receiver.identity);
          if (alias) alias.thread = receiver.thread;
          else sequences.push(receiver);
        }
        return { sequences, ...coverage, tick: this.tick, scale: this.scale } satisfies UvmLiveSequenceCatalog;
      }
      case "waveVcsDiscoverCollectionElements": {
        const { path } = args;
        if (typeof path !== "string" || path.length > 512 || !collectionPath.test(path))
          throw Error("Enter a qualified collection or element path.");
        await this.selectActiveFrame();
        const type = needsCollectionVpi(path) ? "" :
          (await this.call("waveCollectionType", { path })).split(/\r?\n/).at(-1) ?? "";
        const collection = /^(ARRAY_DYNAMIC|ARRAY_QUEUE|ARRAY_ASSOC)\s+\S+\s+\{(\d+)\}/.exec(type);
        let keysUnavailable = false;
        let truncated = false;
        let elements = [path];
        if (collection) {
          const count = Number(collection[2]);
          if (collection[1] === "ARRAY_ASSOC") {
            const output = count ? await this.call("waveCollectionKeys", { path }) : "";
            elements = vcsCollectionKeyPaths(path, output);
            keysUnavailable = count > 0 && !/^WW_VCS_KEYS done$/m.test(output);
            truncated = !keysUnavailable && elements.length < count;
          } else {
            elements = Array.from({ length: Math.min(count, 32) }, (_, index) => path + "[" + index + "]");
          }
          truncated ||= elements.length > 32 || !keysUnavailable && elements.length < count;
        } else if (!path.includes("[")) {
          throw Error("Choose a VCS dynamic array, queue, associative array, or one of its elements.");
        }
        const tracks: { path: string; kind: string }[] = [];
        for (const element of elements.slice(0, 32)) {
          const action = needsCollectionVpi(element) ? "waveCollectionVpiMembers" : "waveCollectionMembers";
          const output = await this.call(action, { path: element }).catch(() => "");
          this.lifetime.signal.throwIfAborted();
          const rows = [...output.matchAll(/^member ((?:[0-9a-f]{2})+) (\w+)$/gm)]
            .map(([, hex, kind]) => ({ path: Buffer.from(hex, "hex").toString("utf8"), kind }))
            .filter(row => collectionPath.test(row.path) && (row.path === element || row.path.startsWith(element + ".")));
          tracks.push(...(rows.length ? rows : [{ path: element, kind: "unavailable" }]));
          truncated ||= output.includes("member_limit 1");
          if (tracks.length >= 128) {
            truncated ||= element !== elements.at(-1) || tracks.length > 128;
            break;
          }
        }
        return { tracks: tracks.slice(0, 128), keysUnavailable, truncated };
      }
      case "waveVcsCaptureCollectionElements": {
        const { elements, sampleAt, observation } = args;
        if (!Array.isArray(elements) || !elements.length || elements.length > 16 ||
            elements.some(path => typeof path !== "string" || path.length > 512 ||
              !collectionPath.test(path) || !path.includes("[") || !path.includes(".")))
          throw Error("Choose 1–16 qualified collection elements or members with explicit indices or keys.");
        const collectionStatements = observation === "statements";
        if (collectionStatements ? sampleAt !== undefined : !Array.isArray(sampleAt) || !sampleAt.length ||
            sampleAt.length > 16 || elements.length * sampleAt.length > 128)
          throw Error("Choose source observation lines within the 128-probe limit.");
        const points = new Map<string, SourceLocation>();
        for (const point of Array.isArray(sampleAt) ? sampleAt : []) {
          const { file, line } = (point ?? {}) as Partial<SourceLocation>;
          if (typeof file !== "string" || !file.trim() || /[\0\r\n{}]/.test(file) ||
              typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)
            throw Error("Specify a source file and positive line for each collection observation.");
          const resolved = resolve(this.root, file);
          points.set(JSON.stringify([resolved, line]), { file: resolved, line });
        }
        await this.selectActiveFrame();
        return this.captureWaveValues([...new Set<string>(elements)].map(target => {
          const name = waveCollectionLabel(target);
          return { path: "vcs_collections." + name, target,
            ...(collectionStatements ? { collectionStatements } : { sampleAt: [...points.values()] }) };
        }));
      }
      case "waveVcsBrowseDesign":
        return { ...await this.waveDesignScope(args.scope) };
      case "waveVcsDiscoverObjectTracks":
      case "waveVcsCaptureObjectTracks": {
        if (command === "waveVcsCaptureObjectTracks" && args.pause !== this.objectBrowsePause)
          throw Error("The simulation position changed. Select the object again at the current pause.");
        const { path, member, fixedOnly } = await this.selectedObjectWaveform(args);
        const type = await this.call("waveCollectionType", { path });
        if (!/^CLASS\b/m.test(type)) throw Error("Choose a VCS class handle.");
        const output = await this.call("waveCollectionVpiMembers", { path, direct: true });
        const packedRanges = new Map<string, WavePackedRange>();
        for (const [, encoded, first, last] of output.matchAll(/^packed ((?:[0-9a-f]{2})+) (-?\d+) (-?\d+)$/gm)) {
          const left = Number(first), right = Number(last);
          if (Number.isSafeInteger(left) && Number.isSafeInteger(right) && Math.abs(left - right) < 4096)
            packedRanges.set(Buffer.from(encoded, "hex").toString("utf8"), [left, right]);
        }
        const tracks = [...output.matchAll(/^member ((?:[0-9a-f]{2})+) (\w+)$/gm)]
          .map(([, encoded, kind]) => {
            const path = Buffer.from(encoded, "hex").toString("utf8");
            return { path, kind, range: packedRanges.get(path) };
          })
          .filter(item => collectionPath.test(item.path) && (item.path === path || item.path.startsWith(path + ".")) &&
            (member === undefined || item.path === member || item.path.startsWith(member + "[")));
        if (!tracks.length) throw Error("VCS could not read the class handle. Use a VCS build linked with the current Workbench VPI library.");
        if (command === "waveVcsDiscoverObjectTracks")
          return { path, member: tracks.length === 1 ? member : undefined, tracks, fixedOnly,
            truncated: output.includes("member_limit 1"), pause: this.objectBrowsePause,
            identity: await this.call("objectIdentity", { path }).catch(() => "") };
        const elements = args.elements ?? [];
        const references = args.references ?? [];
        const packed = args.packed ?? [];
        if (!Array.isArray(elements) || !Array.isArray(references) || !Array.isArray(packed) ||
            elements.length + references.length + packed.length === 0 ||
            elements.length + references.length + packed.length > 16 ||
            elements.some(item => !tracks.some(track => track.path === item)) ||
            packed.some(item => elements.includes(item) || !tracks.some(track => track.path === item && track.range)) ||
            references.some(item => !tracks.some(track => track.path === item && track.kind === "CLASS")))
          throw Error("Select up to 16 currently available object tracks.");
        const identity = args.identity;
        if (fixedOnly && identity === undefined)
          throw Error("A local object waveform requires its current VCS object ID.");
        if (identity !== undefined && (typeof identity !== "string" || !/ @\d+$/.test(identity) ||
            identity !== await this.call("objectIdentity", { path }).catch(() => "")))
          throw Error("The selected object ID is no longer bound to this handle.");
        const suffix = typeof identity === "string" ? "@" + identity.split("@").at(-1) : "";
        const objectTrack = (target: string, classReference?: boolean, classPackedRange?: WavePackedRange): WaveValueTarget => ({
          path: (classReference ? "vcs_object_references." : "vcs_objects.") +
            waveCollectionLabel(path) + suffix + waveCollectionLabel(target.slice(path.length)),
          target, classHandle: path,
          ...(typeof identity === "string" && { pinnedIdentity: identity }),
          collectionStatements: true, classReference, classPackedRange,
        });
        return this.captureWaveValues([
          ...[...new Set<string>(elements)].map(target => objectTrack(target)),
          ...[...new Set<string>(references)].map(target => objectTrack(target, true)),
          ...[...new Set<string>(packed)].map(target => objectTrack(target, false, packedRanges.get(target))),
        ]);
      }
      case "waveVcsWaveSignalList": {
        const signals = this.portableWavePaths();
        return { signals, omitted: this.waveTargets.size - signals.length };
      }
      case "waveVcsResolveWaveWildcards":
        return this.resolveWaveWildcards(args.patterns);
      case "waveVcsLoadWaveSignalList":
        if (typeof args.source !== "string")
          throw Error("Provide the contents of an nWave signal list.");
        return this.loadWaveSignalList(readVcsWaveSignalList(args.source));
      case "waveVcsCaptureWaveSignals": {
        const signals = args.signals;
        const portsOnly = args.portsOf !== undefined;
        const categories = args.categories ?? (portsOnly ? liveCaptureCategories : []);
        if (!Array.isArray(categories) || categories.length > liveCaptureCategories.length ||
            categories.some(category => !liveCaptureCategories.includes(category)))
          throw Error("Choose the supported packed array, memory, or structure capture categories.");
        if (portsOnly || args.signalsOf !== undefined) {
          if (signals !== undefined || (portsOnly &&
              (args.signalsOf !== undefined || args.depth !== undefined || args.categories !== undefined)))
            throw Error("Select signal paths, instance ports, or the signals within one scope.");
          const depth = args.depth ?? 1;
          if (!Number.isSafeInteger(depth) || Number(depth) < 0)
            throw Error("Set the capture depth to a positive integer or 0 for all levels.");
          const catalog = await this.waveDesignScope(
            portsOnly ? args.portsOf : args.signalsOf, portsOnly, Number(depth), [...new Set<LiveCaptureCategory>(categories)]);
          if (catalog.truncated || catalog.signals.length > 128)
            throw Error("The selected hierarchy exceeds the live capture limits. Select fewer levels or individual signals.");
          if (!catalog.signals.length) throw Error("The selection has no supported signals.");
          await this.selectActiveFrame();
          return this.captureWaveValues(catalog.signals.map(({ path }) => ({ path, target: path })));
        }
        if (args.depth !== undefined || args.categories !== undefined)
          throw Error("Set capture depth and categories with an instance scope.");
        if (!Array.isArray(signals) || signals.length < 1 || signals.length > 128)
          throw Error("Choose 1–128 fully qualified VCS design signals.");
        const targets = [...new Set<unknown>(signals)].map(path => {
          const selection = typeof path === "string" && vcsWaveSignalPath(path);
          if (!selection || typeof path !== "string")
            throw Error("Choose fully qualified VCS design signals, integer-indexed elements, or packed slices.");
          return { path, ...selection };
        });
        await this.selectActiveFrame();
        return this.captureWaveValues(targets);
      }
      case "waveVcsUvmSequenceWatch":
      case "waveVcsCaptureSequenceFields":
      case "waveSetVcsUvmSequenceBreakpoint": {
        const object = this.objectReferences.get(Number(args.variablesReference));
        if (!object || args.pause !== this.objectBrowsePause)
          throw Error("The sequence selection expired. Select the current live object again.");
        await this.selectActiveFrame();
        const identity = await this.call("objectIdentity", { path: object.path });
        if (!identity || identity !== args.identity) throw Error("The sequence handle no longer names the selected object.");
        if (command === "waveVcsCaptureSequenceFields") {
          if (!object.path.includes(".") && !object.path.includes("["))
            throw Error("Select a fully qualified sequence handle to capture its fields.");
          return this.captureSequenceFields(object, identity, args.fields);
        }
        if (command === "waveVcsUvmSequenceWatch") {
          const target = args.sequencer === true ? object.path + ".m_sequencer" : object.path;
          if ((!object.path.includes(".") && !object.path.includes("[")) ||
              await this.watchObjectPath(target) !== target)
            throw Error("VCS could not resolve the selected object through a full Watch path.");
          return { expression: target };
        }
        const method = uvmSequenceMethods.find(name => name === args.method);
        if (!method) throw Error("Choose a supported UVM sequence method.");
        if (!object.path.includes(".") && !object.path.includes("["))
          throw Error("Select a fully qualified sequence handle to set a method breakpoint.");
        const id = await this.call("atTask", {
          path: object.path + "." + method, objectId: identity, hitCondition: "1",
        });
        if (!nativeId.test(id)) throw Error("VCS did not return a sequence breakpoint ID.");
        return { id: Number(id), identity, method };
      }
      case "waveVcsBrowseObjects": {
        const scope = args.scope;
        const reference = args.variablesReference;
        const object = reference === undefined ? undefined : this.objectReferences.get(Number(reference));
        if (reference !== undefined && (!object || object.baseClass))
          throw Error("The selected class object is no longer available at the current pause.");
        if (object?.frame) throw Error("VCS Object Browser requires an object from the active frame.");
        if (object && this.nativeThreads.has(object.thread))
          await this.call("thread", { thread: String(object.thread) });
        const listing = await this.browseObjectScope(object?.path ?? scope, { members: !!object, arrayLimit: 128 });
        const unavailable = await this.expandAssociativeObjectHandles(listing, 128 - listing.arrayElements);
        return {
          scopes: listing.scopes, truncated: listing.truncated, unavailable,
          objects: listing.objects.map(handle => ({
            ...handle, reference: this.objectReference(handle.path, object?.thread ?? this.currentThread),
          })),
          tick: this.tick, scale: this.scale, pause: this.objectBrowsePause,
          canReverse: this.ucli.status().checkpoint,
        };
      }
      case "waveVcsObjectReferences": {
        const object = this.objectReferences.get(Number(args.variablesReference));
        if (!object || object.baseClass)
          throw Error("The selected class object is no longer available at the current pause.");
        if (object.frame) throw Error("VCS object reference scanning requires an object from the active frame.");
        const scopes = args.scopes ?? [];
        if (!Array.isArray(scopes) || scopes.length > 128 ||
            !scopes.every(path => typeof path === "string" && assertionPath.test(path)))
          throw Error("Specify up to 128 VCS scopes for the reference scan.");
        if (this.nativeThreads.has(object.thread))
          await this.call("thread", { thread: String(object.thread) });
        return this.scanObjectReferences(object, scopes);
      }
      case "waveVcsDeclaration": {
        const reference = Number(args.variablesReference);
        const object = reference >= firstObjectReference
          ? this.objectReferences.get(reference)
          : typeof args.watchExpression === "string"
            ? this.watchedObjects.get(args.watchExpression)
            : undefined;
        if ((reference >= firstObjectReference || typeof args.watchExpression === "string") && !object)
          throw Error("The selected variable is unavailable at the current pause.");
        const frame = object?.frame ?? this.frame(reference - 2);
        const frameThread = this.selectableFrameThread(frame);
        const thread = object?.thread ?? frame?.localsThread;
        if (frameThread === undefined && thread !== undefined && this.nativeThreads.has(thread))
          await this.call("thread", { thread: String(thread) });
        const baseClass = args.memberPath === undefined ? object?.baseClass : undefined;
        const dynamicClass = args.classDeclaration && object ? JSON.parse(
          await this.call("objectClass", { path: object.path }),
        ).constructor as string | undefined : undefined;
        if (args.classDeclaration && !dynamicClass)
          throw Error("VCS did not report the dynamic class for this object.");
        const location = /(?:^|\n)([0-9a-f]+) ([1-9]\d*)$/;
        const definition = baseClass
          ? location.exec(await this.call("classDeclaration", { path: baseClass.constructor }).catch(() => ""))
          : null;
        const match = definition ?? location.exec(dynamicClass
          ? await this.call("classDeclaration", { path: dynamicClass })
          : baseClass
          ? await this.call("classConstructorDeclaration", { path: baseClass.constructor })
          : frame && frameThread !== undefined
            ? await this.readSelectedFrame(frame, frameThread,
                () => this.call("declaration", { path: args.memberPath ?? object?.path }))
            : await this.call("declaration", { path: args.memberPath ?? object?.path }));
        if (!match) throw Error("VCS did not report a source declaration for this variable.");
        const file = this.file(Buffer.from(match[1], "hex").toString("utf8"));
        return { file, line: Number(match[2]), ...(baseClass && !definition ? { className: baseClass.name } : {}) };
      }
      case "waveReverseToObjectCreation": {
        let objectPath = args.objectPath;
        let object: VcsObjectReference | undefined;
        if (typeof args.watchExpression === "string") {
          object = this.watchedObjects.get(args.watchExpression.trim());
          if (!object) throw Error("The Watch expression has no class object at the current pause.");
        } else if (args.variablesReference !== undefined) {
          object = this.objectReferences.get(Number(args.variablesReference));
          if (!object || object.path !== objectPath || object.baseClass)
            throw Error("The selected class object is no longer available at the current pause.");
        }
        if (object) {
          if (object.frame) throw Error("VCS reverse object creation requires an object from the active frame.");
          if (this.nativeThreads.has(object.thread))
            await this.call("thread", { thread: String(object.thread) });
          objectPath = object.path;
        }
        return this.move("reverseToObjectCreation", {
          path: args.path, objectPath, objectId: args.objectId,
        }, "goto");
      }
      case "waveSetVcsRoutineBreakpoint": {
        const id = await this.call("atTask", { path: args.path, condition: args.condition, hitCondition: "1" });
        if (!nativeId.test(id)) throw Error("VCS did not return a routine breakpoint ID.");
        return { id: Number(id) };
      }
      case "waveVcsThreadBreakpoints":
        return { breakpoints: [...this.threadBreakpoints.values()] };
      case "waveSetVcsThreadBreakpoint":
        return this.setThreadBreakpoint(args);
      case "waveRemoveVcsThreadBreakpoint": {
        const id = String(args.id);
        const breakpoint = this.threadBreakpoints.get(id);
        if (!breakpoint) throw Error("The VCS thread breakpoint is no longer available.");
        try {
          await this.call("deleteBreakpoint", { breakpoint: id });
        } catch (error) {
          if (!breakpoint.once || this.ucli.status().checkpoint || !/\bUCLI-009\b/.test(String(error))) throw error;
        }
        this.threadBreakpoints.delete(id);
        return { id: Number(id) };
      }
      case "waveVcsUvmFactoryHistory":
        return { ...this.factoryHistory, events: [...this.factoryHistory.events] };
      case "waveVcsExportUvmFactoryHistory": {
        if (typeof args.path !== "string" || !args.path.trim() || /[\r\n\0]/.test(args.path))
          throw Error("Provide a UVM factory history output path.");
        const path = await saveUvmFactoryCreations(resolve(this.root, args.path), this.factoryHistory, undefined, this.factoryBuildSources);
        return { path, count: this.factoryHistory.events.length };
      }
      case "waveVcsRecordUvmFactoryCreations": {
        if (this.running) throw Error("Pause VCS to change factory creation recording.");
        if (typeof args.enabled !== "boolean") throw Error("Specify whether factory creation recording is enabled.");
        if (args.enabled !== this.factoryHistory.enabled) {
          await this.call(args.enabled ? "recordUvmFactoryCreations" : "stopUvmFactoryCreations", { classes: this.factoryClasses });
          this.factoryHistory.enabled = args.enabled;
          if (args.enabled) this.factoryPass++;
        }
        return { enabled: this.factoryHistory.enabled };
      }
      case "waveSetVcsUvmFactoryCreationBreakpoint": {
        if (this.running) throw Error("Pause VCS before setting a factory creation breakpoint.");
        const method = args.method;
        if (typeof method !== "string" || !Object.hasOwn(uvmFactoryCreationMethods, method))
          throw Error("Choose a UVM factory creation method.");
        const name = args.name;
        if (name !== undefined && (typeof name !== "string" || !/^[\w$.\[\]-]{1,256}$/.test(name)))
          throw Error("Specify an exact factory instance name.");
        const id = await this.call("atTask", {
          path: "uvm_pkg.\\uvm_default_factory::" + method + " ", hitCondition: "1",
          ...(name !== undefined && { condition: "name == " + JSON.stringify(name) }),
        });
        if (!nativeId.test(id)) throw Error("VCS did not return a factory breakpoint ID.");
        return { id: Number(id), method, name };
      }
      case "waveVcsUvmFactorySnapshot": {
        if (this.running) throw Error("Pause VCS before reading the UVM factory.");
        await this.selectActiveFrame();
        const [active, caller] = this.parseStack(await this.call("stack"));
        const readString = async (path: string) =>
          (await this.call("get", { path, radix: "decimal" }).catch(() => "")).trim();
        const readSource = async (frame: Frame) => {
          const info = await stat(frame.file).catch(() => undefined);
          if (!info?.isFile() || info.size > 1024 * 1024) return [];
          const source = await readFile(frame.file, "utf8").catch(() => "");
          return source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\r\n]/g, " ")).split(/\r?\n/);
        };
        const registry = uvmRegistryCreation.test(active?.name ?? "") && caller &&
          active.native === caller.native + 1 && uvmFactoryRoutine.test(caller.name);
        const frame = registry ? caller : active;
        const routine = uvmFactoryRoutine.exec(frame?.name ?? "")?.[1];
        if (!routine)
          throw Error("Stop in a uvm_default_factory method to read the live VCS factory.");
        let result: NonNullable<UvmLiveFactorySnapshot["creation"]>["result"];
        if (registry && /^\s*return\s+obj\s*;/.test((await readSource(active))[active.line - 1] ?? "")) {
          const id = await readString("obj.m_inst_id");
          const type = await readString("obj.type_name");
          if (nativeId.test(id) && type)
            result = { id, type, source: { file: active.file, line: active.line } };
        }
        let selectedCaller = false;
        try {
          if (registry) {
            const selected = await this.call("stackUp", { count: "1" });
            selectedCaller = true;
            if (!new RegExp("(?:^|\\n)" + frame.native + "$").test(selected))
              throw Error("VCS did not select the factory caller frame.");
          }
          let creation: UvmLiveFactorySnapshot["creation"];
          if (Object.hasOwn(uvmFactoryCreationMethods, routine)) {
            const parent = await readString("parent_inst_path");
            const name = await readString("name");
            const byName = routine.endsWith("_by_name");
            const source = await readSource(frame);
            const dispatch = /^\s*return\s+(wrapper|requested_type)\.create_(?:object|component)\s*\(/.exec(source[frame.line - 1] ?? "");
            const nextBoundary = source.slice(frame.line - 1)
              .find(line => /^\s*(?:endfunction\b|requested_type\s*=\s*find_override_by_type\s*\()/.test(line));
            const beforeOverride = nextBoundary !== undefined && !/^\s*endfunction\b/.test(nextBoundary);
            const requestedType = byName ? await readString("requested_type_name") :
              beforeOverride ? await readString("requested_type.type_name") : "";
            const resolvedType = dispatch ? await readString(dispatch[1] + ".type_name") : "";
            creation = {
              method: routine as keyof typeof uvmFactoryCreationMethods,
              instancePath: [parent, name].filter(Boolean).join(".") || undefined,
              ...(requestedType && { requestedType }),
              ...(resolvedType && { resolvedType }),
              ...(result && { result }),
            };
          }
          // Calling a SystemVerilog method from the suspended caller can change
          // the active simulator process. Read only the caller's existing values.
          if (registry)
            return { tick: this.tick, scale: this.scale, namedTypes: [], overrides: [], creation } satisfies UvmLiveFactorySnapshot;
          const lines = (await this.call("uvmFactoryPrint")).split(/\r?\n/);
          const start = lines.findIndex(line => /^#### Factory Configuration(?: \(\*\))?$/.test(line.trim()));
          const end = lines.findIndex((line, index) => index > start && line.trim() === "####");
          const snapshot = start >= 0 && end > start ? parseUvmFactorySnapshot(lines.slice(start, end)) : undefined;
          if (!snapshot || snapshot.registeredTypeCount === undefined)
            throw Error("VCS returned no complete UVM factory print report at this stop.");
          return { tick: this.tick, scale: this.scale, ...snapshot, ...(creation && { creation }) } satisfies UvmLiveFactorySnapshot;
        } finally {
          if (selectedCaller) await this.call("stackDown", { count: "1" });
        }
      }
      case "waveVcsUvmPhaseStates": {
        const phases: UvmLivePhase[] = [];
        const optional = async (action: string, path: string, options: Body = {}) => {
          try {
            return (await this.call(action, { path, ...options })).trim();
          } catch (error) {
            if (!/UCLI-CMD-UNKNOWN-OBJ|UCLI-CMD-NULL-OBJ|Invalid object|Null object|UCLI-GET-ERR-MSG[\s\S]*vpi_get_value\(\) for object/i.test(String(error)))
              throw error;
            return "";
          }
        };
        const read = (path: string) => optional("get", path, { radix: "decimal" });
        const state = (raw: string) => uvmPhaseStates.get(Number(raw)) ?? "Unknown (" + raw + ")";
        const catalog = (await this.call("uvmPhaseCatalog")).trim().split("\n");
        const catalogStatus = /^WW_UVM_CATALOG ([01])$/.exec(catalog[0]);
        const decode = (value: string) => Buffer.from(value, "hex").toString("utf8");
        let catalogTruncated = catalogStatus?.[1] === "1";
        if (catalogStatus) {
          for (const line of catalog.slice(1)) {
            const row = /^WW_UVM_PHASE (\d+):(\d+):([0-9a-f]+):([0-9a-f]+):([0-9a-f]*)(?::(\d+):([0-9a-f]+):(-?\d+))?$/.exec(line);
            if (!row) {
              catalogTruncated = true;
              continue;
            }
            const [, id, raw, phase, domain, schedule, objectionId, objectionName, total] = row;
            phases.push({ id, state: state(raw), phase: decode(phase), domain: decode(domain),
              ...(schedule && { schedule: decode(schedule) }),
              ...(objectionId && { objection: { id: objectionId, name: decode(objectionName),
                ...(/^\d+$/.test(total) && { total: Number(total) }) } }) });
          }
        }
        if (!phases.length) {
          for (const phase of uvmCommonPhases) {
            const path = "uvm_pkg." + phase + "_ph";
            const raw = await read(path + ".m_state");
            if (!nativeId.test(raw)) continue;
            const id = await read(path + ".m_inst_id");
            phases.push({ phase, domain: "common", state: state(raw), ...(nativeId.test(id) && { id }) });
          }
        }
        let current: UvmLivePhase | undefined;
        for (const object of ["phase", "this"]) {
          if (!/\bCLASS\\? uvm_phase\b/.test(await optional("valueType", object)) ||
              await read(object + ".m_phase_type") !== "1") continue;
          const phase = await read(object + ".m_leaf_name");
          const id = await read(object + ".m_inst_id");
          const raw = await read(object + ".m_state");
          const schedulePath = [];
          let domain: string | undefined;
          for (let depth = 1; depth <= 8; depth++) {
            const parent = object + ".m_parent".repeat(depth);
            const kind = await read(parent + ".m_phase_type");
            if (!kind) break;
            if (kind === "3") schedulePath.unshift(await read(parent + ".m_leaf_name"));
            if (kind === "4") {
              domain = await read(parent + ".m_leaf_name");
              break;
            }
          }
          if (phase && domain && nativeId.test(id) && nativeId.test(raw)) {
            const objectionId = await read(object + ".phase_done.m_inst_id");
            const objectionName = nativeId.test(objectionId) ? await read(object + ".phase_done.m_leaf_name") : "";
            current = {
              phase, domain, id, state: state(raw),
              ...(schedulePath.length > 0 && { schedule: schedulePath.join("."), schedulePath }),
              ...(objectionName && { objection: phases.find(row => row.id === id &&
                row.objection?.id === objectionId)?.objection ?? { name: objectionName, id: objectionId } }),
            };
            break;
          }
        }
        if (current?.domain === "common" && !phases.some(row => row.phase === current.phase)) {
          phases.push(current);
        }
        return { tick: this.tick, scale: this.scale, phases, ...(current && { current }),
          ...(catalogStatus && { catalog: { truncated: catalogTruncated } }) };
      }
      case "waveSaveCheckpoint":
        return this.saveCheckpointArchive(args.path);
      case "waveCheckpoint": {
        const checkpoint = await this.saveCheckpoint(args.label ?? "Wave Workbench");
        if (this.hitPosition && nativeId.test(checkpoint))
          this.checkpointPositions.set(checkpoint, this.hitPosition);
        if (this.tracksHitPath && nativeId.test(checkpoint))
          this.checkpointHitPaths.set(checkpoint, this.hitPath);
        return { checkpoint };
      }
      case "waveCheckpoints":
        return { output: (await this.call("checkpoints")).split("\n")
          .filter(line => ![hitCheckpointLabel, motionCheckpointLabel]
            .some(label => line.trimEnd().endsWith("Descr : " + label))).join("\n") };
      case "waveUndoSimulation":
        return this.navigateMotionHistory(-1);
      case "waveRedoSimulation":
        return this.navigateMotionHistory(1);
      case "waveSolverConstraint": {
        const { mode, object, block, id } = args;
        this.solverVariables.clear();
        const output = await this.call("solverConstraint", { mode, object, block, id });
        this.event("output", { category: "console", output:
          "VCS constraint " + mode + " · " + object + "." + block + " expression " + id +
          "\n" + output + "\n" });
        return { output };
      }
      case "waveSolverTemporaryConstraints":
        return { constraints: [...this.temporaryConstraints].map(([block, details]) => ({ block, ...details })) };
      case "waveSolverAddConstraint": {
        const { object, expression } = args;
        if (typeof object !== "string" || typeof expression !== "string")
          throw Error("Specify a class object path and a constraint expression.");
        const block = "wave_workbench_" + randomUUID().replaceAll("-", "");
        this.solverVariables.clear();
        const output = await this.call("solverAddConstraint", { object, block, expression });
        if (output.trim() !== "ok") throw Error(output || "VCS did not confirm adding the constraint.");
        this.temporaryConstraints.set(block, { object, expression });
        this.editedTemporaryConstraints = true;
        this.event("output", { category: "console", output:
          "Temporary VCS constraint added · " + object + "." + block + "\n" + expression + "\n" });
        return { block, object, expression };
      }
      case "waveSolverRemoveConstraint": {
        const { block } = args;
        const details = typeof block === "string" ? this.temporaryConstraints.get(block) : undefined;
        if (!details || typeof block !== "string") throw Error("The temporary constraint is unavailable in this session.");
        this.solverVariables.clear();
        const output = await this.call("solverRemoveConstraint", { object: details.object, block });
        if (output.trim() !== "ok") throw Error(output || "VCS did not confirm removing the constraint.");
        this.temporaryConstraints.delete(block);
        this.event("output", { category: "console", output:
          "Temporary VCS constraint removed · " + details.object + "." + block + "\n" });
        return { block };
      }
      case "waveSolverRerandomizeOnce": {
        const revision = ++this.solverRevision;
        this.solverVariables.clear();
        this.solverPackedMembers = [];
        this.solverTemporaryRelations = [];
        this.solverRelationTree = true;
        const result = await this.ucli.invoke({ action: "solverRerandomizeOnce", object: args.object }, this.lifetime.signal);
        if (!("comparison" in result) || !result.comparison)
          throw Error("VCS did not return a solver comparison.");
        const { comparison, output, reportedVariables, packedMembers } = result;
        this.solverComparisonObject = comparison.object;
        if (!comparison.failed) {
          this.solverPackedMembers = packedMembers;
          const reported = new Set(reportedVariables);
          for (const name of reported) this.solverVariables.set(name, name);
          for (const { name } of comparison.fields) {
            let ancestor = name;
            while (!reported.has(ancestor) && /\.[A-Za-z_][\w$]*$/.test(ancestor))
              ancestor = ancestor.slice(0, ancestor.lastIndexOf("."));
            this.solverVariables.set(name, reported.has(ancestor) ? ancestor : name);
          }
          if ([...this.temporaryConstraints.values()].some(details => details.object === comparison.object)) {
            try {
              const changes = await this.ucli.invoke({ action: "solverTemporaryBlocks" }, this.lifetime.signal);
              this.solverTemporaryRelations = changes.temporaryBlocks?.filter(block =>
                this.temporaryConstraints.get(block.name)?.object === comparison.object) ?? [];
            } catch (error) {
              this.lifetime.signal.throwIfAborted();
              this.event("output", { category: "console", output: "VCS temporary constraint report unavailable · " + error + "\n" });
            }
          }
        }
        this.event("output", { category: "console", output:
          "VCS single re-randomization · " + comparison.object + "\n" + output + "\n" });
        return { ...comparison, revision };
      }
      case "waveSolverRerandomize": {
        const revision = ++this.solverRevision;
        this.solverVariables.clear();
        this.solverPackedMembers = [];
        this.solverTemporaryRelations = [];
        this.solverRelationTree = false;
        this.solverComparisonObject = undefined;
        const result = await this.ucli.invoke({
          action: "solverRerandomize", samples: args.samples, object: args.object, sourceDirectory: this.programDirectory,
        }, this.lifetime.signal);
        if (!("distribution" in result) || result.distribution === undefined)
          throw Error("VCS did not return solver distribution data.");
        const { distribution, output, original, object, packedLayouts } = result;
        this.solverComparisonObject = object;
        this.event("output", { category: "console", output: "VCS re-randomization · " + args.samples + " requested samples\n" +
          (output ? output + "\n" : "") + (distribution || "VCS returned no solution samples.") + "\n" });
        try {
          for (const { name, queryVariable } of readSolverDistribution(distribution, packedLayouts))
            this.solverVariables.set(name, queryVariable ?? name);
          this.solverPackedMembers = packedLayouts.flatMap(layout => layout.members.filter(member =>
            this.solverVariables.get(member.name) === layout.root));
        } catch {
          // The native text remains available for formats without a supported table layout.
        }
        return { output, distribution, original, revision, ...(object ? { packedLayouts } : {}) };
      }
      case "waveSolverRelations": {
        const { revision, variable } = args;
        if (typeof variable !== "string") throw Error("Select a solver variable.");
        const queryVariable = this.solverVariables.get(variable);
        if (revision !== this.solverRevision || !queryVariable)
          throw Error("This view is from an earlier solver state. Re-randomize to inspect the current constraints.");
        const result = await this.ucli.invoke({
          action: "solverRelations", variable: queryVariable, field: variable, object: this.solverComparisonObject,
        }, this.lifetime.signal);
        if (!("constraints" in result) || result.constraints === undefined)
          throw Error("VCS did not return constraint relationships.");
        const relations = readSolverRelations(result.constraints, result.related, result.solvedTogether);
        const packedMembers = this.solverPackedMembers;
        const packedField = packedMembers.some(member => member.name === variable);
        if (result.unfiltered || packedField) {
          const sources = new Map<string, string | undefined>();
          const blocks: typeof relations.blocks = [];
          for (const block of relations.blocks) {
            let declaration;
            if (packedField && block.line > 0 && block.expressions.some(text => text.includes(">>"))) {
              const file = this.file(block.file);
              if (!sources.has(file)) sources.set(file, await readFile(file, "utf8").catch(() => undefined));
              const source = sources.get(file);
              if (source !== undefined) {
                const lines = source.split("\n");
                if (block.line <= lines.length) {
                  let start = 0;
                  for (let index = 0; index < block.line - 1; index++) start += lines[index].length + 1;
                  declaration = { source, name: block.name, start, end: start + lines[block.line - 1].length };
                }
              }
            }
            const expressions = block.expressions.filter(text => solverPackedFieldReferences(text, variable, packedMembers, declaration));
            if (expressions.length) blocks.push({ ...block, expressions });
          }
          relations.blocks = blocks;
        }
        for (const block of relations.blocks) block.file = this.file(block.file);
        if (this.solverRelationTree) {
          for (const { name } of relations.variables) {
            if (!this.solverVariables.has(name)) this.solverVariables.set(name, name);
          }
        }
        const temporaryConstraints = this.solverTemporaryRelations.flatMap(({ name, expressions }) => {
          const matches = expressions.filter(({ text }) => solverExpressionReferences(text, variable));
          return matches.length ? [{ name, expressions: matches }] : [];
        });
        const temporaryRelated = new Set<string>();
        for (const { expressions } of temporaryConstraints) {
          for (const { text, enabled } of expressions) {
            if (!enabled) continue;
            for (const [candidate, nativeName] of this.solverVariables) {
              if (nativeName === candidate && candidate !== queryVariable && solverExpressionReferences(text, candidate))
                temporaryRelated.add(candidate);
            }
          }
        }
        const declaration = result.declaration && { ...result.declaration, file: this.file(result.declaration.file) };
        return { ...relations, queryVariable, temporaryConstraints, temporaryRelated: [...temporaryRelated], declaration,
          ...(packedMembers.length ? { packedMembers } : {}) };
      }
      case "waveRestoreCheckpoint": {
        const checkpoint = String(args.checkpoint);
        if (!nativeId.test(checkpoint) || !(await this.pruneBreakpointHistory()).has(checkpoint))
          throw Error("The selected VCS checkpoint is no longer available.");
        return this.move("rewind", { checkpoint }, "goto");
      }
      case "waveSimulationPosition":
        return {
          tick: this.tick,
          scale: this.scale,
          timeFs: String(this.timeFs()),
        };
      case "pause":
        this.stopped("pause");
        return;
      default:
        throw Error("Unsupported VCS debug request: " + command);
    }
  }

  configurationComplete() {
    if (!this.stopOnEntry) return;
    const hit = this.hitPosition?.atHit ? this.hitPosition.hit : undefined;
    const enabled = this.activeBreakpointIds();
    const ids = hit?.ids.filter(id => enabled.has(String(id)));
    if (hit && (ids?.length || hit.assertions?.length || hit.solver || hit.threadStops?.length)) {
      this.stopped("entry", ids, hit.assertions, true, hit.solver, hit.threadStops);
    } else if (this.manualSolverPosition) {
      this.stopped("entry", undefined, undefined, true, this.manualSolverPosition);
    } else {
      this.stopped("entry");
    }
  }

  private async captureSolverStop(serial: number): Promise<SolverStop> {
    const entered = await this.ucli.invoke({ action: "stepSolver" }, this.lifetime.signal);
    if (!("solverActive" in entered) || !entered.solverActive)
      throw Error("VCS did not enter the solver for randomize #" + serial + ".");
    await this.refresh();
    return this.readSolverStop(serial, entered.location);
  }

  private async readSolverStop(serial: number, location: string) {
    const sections = [location];
    for (const action of ["solverStats", "solverInconsistent", "solverVariables"]) {
      try {
        sections.push(await this.call(action));
      } catch (error) {
        this.lifetime.signal.throwIfAborted();
        sections.push(String(error));
      }
    }
    return { serial, report: sections.filter(Boolean).join("\n\n") };
  }

  private async saveCheckpointArchive(value: unknown) {
    if (typeof value !== "string" || !value.trim()) throw Error("Choose a new VCS checkpoint directory.");
    const path = resolve(this.root, value);
    const operation = this.lifetime.signal;
    const build = await vcsBuildIdentity(this.program);
    if (JSON.stringify(build) !== JSON.stringify(this.buildIdentity))
      throw Error("The VCS simulation build changed after launch. Start a new session before saving a checkpoint.");
    const runtime = this.runtimeIdentity;
    if (!runtime) throw Error("A reverse-enabled VCS session is required to save a checkpoint.");
    const currentRuntime = await vcsRuntimeIdentity(runtime.workingDirectory, runtime.plusargs, runtime.files.map(([file]) => file));
    if (JSON.stringify(currentRuntime.files) !== JSON.stringify(runtime.files))
      throw Error("A VCS stimulusFiles dependency changed after launch. Start a new session before saving.");
    const mappedLibraries = new Map(await vcsMappedLibraries(this.simulatorPid));
    // Native checkpoint restore can replace file-backed mappings with anonymous mappings.
    for (const [file, digest] of [...(this.archiveLibraries ?? []), ...(this.startupLibraries ?? [])]) {
      const current = mappedLibraries.get(file) ?? await waveformHash(file).catch(() => undefined);
      if (current !== digest)
        throw Error("A VCS shared library dependency changed or is missing: " + file);
      mappedLibraries.set(file, digest);
    }
    const nativeCounts = await this.ucli.archiveBreakpointCounts(operation);
    const counts: Archive["counts"] = [];
    const hitTicks: NonNullable<Archive["hitTicks"]> = [];
    const earlierCounts: NonNullable<Archive["earlierCounts"]> = [];
    const checkpointHitTicks: NonNullable<Archive["checkpointHitTicks"]> = [];
    const keys = this.breakpointArchiveKeys();
    if (this.editedTemporaryConstraints) {
      // VCS can leave a partial session file while exporting these internal solver checkpoints.
      const checkpoints = await this.call("checkpoints");
      const internal = [...checkpoints.matchAll(
        /^[\t ]*(\d+):[^\r\n]*\bDescr\s*:\s*after (?:constraints|re-randomize)[\t ]*$/gm,
      )].map(row => row[1]).filter(id => !this.checkpointCounts.has(id));
      for (const checkpoint of internal) await this.call("deleteCheckpoint", { checkpoint });
      if (internal.length)
        this.event("output", { category: "console",
          output: "Removed VCS internal solver checkpoints before saving the session.\n" });
    }
    const live = await this.pruneBreakpointHistory();
    const motionHistory = availableMotionHistory({ checkpoints: this.motionHistory, index: this.motionIndex }, live);
    let temporaryConstraints: NonNullable<Archive["temporaryConstraints"]> = [];
    if (this.temporaryConstraints.size && this.ucli.status().solverActive) {
      const active = new Set((await this.call("solverTemporaryBlocks")).split("\n"));
      temporaryConstraints = [...this.temporaryConstraints].filter(([block]) => active.has(block));
    } else if (this.restoredConstraintPosition) {
      temporaryConstraints = [...this.temporaryConstraints];
    }
    for (const [checkpoint, snapshot] of this.checkpointCounts) {
      const entries: ArchivedCounts = [];
      const timelines: ArchivedTicks = [];
      for (const [number, key] of keys) {
        const id = String(number);
        const count = this.ucli.checkpointCountForBreakpoint(snapshot, id);
        if (count === undefined) continue;
        entries.push([key, count === null ? null : String(count)]);
        if (this.tracksHitPath && count !== null && count > 0n) {
          const ticks = await this.ucli.archiveBreakpointTicks(id, count, operation, checkpoint);
          if (ticks?.length) timelines.push([key, ticks]);
        }
      }
      earlierCounts.push([checkpoint, entries]);
      if (timelines.length) checkpointHitTicks.push([checkpoint, timelines]);
    }
    for (const [id, count] of nativeCounts) {
      const key = keys.get(Number(id));
      if (key === undefined) continue;
      counts.push([key, String(count)]);
      const ticks = await this.ucli.archiveBreakpointTicks(id, count, operation);
      if (ticks?.length) hitTicks.push([key, ticks]);
    }
    await mkdir(path, { mode: 0o700 });
    try {
      const { checkpoint, retained, depth } = await this.ucli.exportCheckpointArchive(resolve(path, "state.ses"), operation);
      const manualSolverPositions = new Map(this.manualSolverPositions);
      if (this.manualSolverPosition) manualSolverPositions.set(checkpoint, this.manualSolverPosition);
      const archive: Archive = {
        format: archiveFormat, version: 1, checkpoint, ...build, runtime, tick: this.tick, scale: this.scale,
        sourceDirectories: this.sourceDirectories,
        sourcePathMappings: Object.fromEntries(Object.entries(this.sourcePathMappings).filter(([from, to]) =>
          this.sourceDirectories?.compiled !== from || this.sourceDirectories?.local !== to)),
        ...(depth !== undefined ? { checkpointDepth: depth } : {}),
        ...(mappedLibraries.size ? { mappedLibraries: [...mappedLibraries] } : {}),
        ...(this.startupLibraries ? { startupLibraries: this.startupLibraries } : {}),
        counts, ...(hitTicks.length ? { hitTicks } : {}),
        ...(earlierCounts.length ? { earlierCounts } : {}),
        ...(checkpointHitTicks.length ? { checkpointHitTicks } : {}),
        ...(this.breakpointHistory.length ? { breakpointHistory: this.archiveHitHistory(checkpoint, keys) } : {}),
        ...(this.relativeTimeBreakpoints.size ? { relativeTimeBreakpoints: [...this.relativeTimeBreakpoints] } : {}),
        ...(motionHistory ? { motionHistory } : {}),
        ...(manualSolverPositions.size ? { manualSolverPositions: [...manualSolverPositions] } : {}),
        ...(temporaryConstraints.length ? { temporaryConstraints } : {}),
        ...(this.threadBreakpoints.size ? { threadBreakpoints: [...this.threadBreakpoints.values()].map(({ id, ...point }) => point) } : {}),
        ...(this.invocationBreakpoints.size ? { invocationBreakpoints: [...this.invocationBreakpoints.values()] } : {}),
        ...(this.assertionBreakpoints.size ? { assertionBreakpoints: [...this.assertionBreakpoints.values()] } : {}),
        ...(this.solverBreakpoints.size ? { solverBreakpoints: [...this.solverBreakpoints.values()] } : {}),
      };
      await writeFile(resolve(path, "manifest.json"), JSON.stringify(archive, null, 2) + "\n", {
        flag: "wx", mode: 0o600,
      });
      if (retained) {
        await this.recordCheckpointCounts(checkpoint, await this.ucli.checkpointBreakpointCounts(operation));
        if (this.hitPosition) this.checkpointPositions.set(checkpoint, this.hitPosition);
        if (this.manualSolverPosition) this.manualSolverPositions.set(checkpoint, this.manualSolverPosition);
        if (this.tracksHitPath) this.checkpointHitPaths.set(checkpoint, this.hitPath);
      }
      return { path, tick: this.tick, scale: this.scale };
    } catch (error) {
      await rm(path, { recursive: true, force: true });
      throw error;
    }
  }

  private breakpointArchiveKeys() {
    const keys = new Map<number, string>();
    for (const [id, path] of this.assertionBreakpoints) keys.set(Number(id), JSON.stringify(["assertion", path]));
    for (const [id, serial] of this.solverBreakpoints) keys.set(Number(id), JSON.stringify(["solver", serial]));
    for (const [id, key] of this.projectBreakpointKeys) keys.set(Number(id), key);
    for (const [file, breakpoints] of this.breakpoints)
      for (const [identity, id] of breakpoints) keys.set(Number(id), JSON.stringify([file, identity]));
    for (const point of this.threadBreakpoints.values()) keys.set(point.id, threadBreakpointKey(point));
    for (const [id, point] of this.invocationBreakpoints) keys.set(id, invocationBreakpointKey(point));
    return keys;
  }

  private archiveHitHistory(base: string, keys: ReadonlyMap<number, string>): ArchivedHitHistory {
    const hits: ArchivedHitHistory["hits"] = this.breakpointHistory.map(hit =>
      [hit.checkpoint, String(hit.tick), hit.ids.flatMap(id => keys.get(id) ?? [])],
    );
    const positions = new Map(this.checkpointPositions);
    for (const hit of this.breakpointHistory) positions.set(hit.checkpoint, { hit, atHit: true });
    if (this.hitPosition) positions.set(base, this.hitPosition);
    const checkpoints = [...this.checkpointCounts.keys(), base];
    const paths: ArchivedHitHistory["paths"] = checkpoints.map(checkpoint => {
      const path = this.tracksHitPath
        ? checkpoint === base ? this.hitPath : this.checkpointHitPaths.get(checkpoint) ?? []
        : this.breakpointHistory.filter(hit => BigInt(hit.checkpoint) <= BigInt(checkpoint));
      return [checkpoint, path.map(hit => hit.checkpoint)];
    });
    const assertions: NonNullable<ArchivedHitHistory["assertions"]> = this.breakpointHistory.flatMap(hit =>
      hit.assertions?.length ? [[hit.checkpoint, hit.assertions]] : []);
    const solvers: NonNullable<ArchivedHitHistory["solvers"]> = this.breakpointHistory.flatMap(hit =>
      hit.solver ? [[hit.checkpoint, hit.solver]] : []);
    const threadStops: NonNullable<ArchivedHitHistory["threadStops"]> = [];
    for (const hit of this.breakpointHistory) {
      const stops = (hit.threadStops ?? []).flatMap<[string, ThreadStop["event"]]>(({ id, event }) => {
        const key = keys.get(id);
        return key === undefined ? [] : [[key, event]];
      });
      if (stops.length) threadStops.push([hit.checkpoint, stops]);
    }
    return { hits, paths, positions: [...positions].map(([id, position]) =>
      [id, position.hit.checkpoint, position.atHit]), ...(assertions.length ? { assertions } : {}),
      ...(solvers.length ? { solvers } : {}), ...(threadStops.length ? { threadStops } : {}) };
  }

  dispose() {
    this.sequenceFieldWave?.finish();
    this.lifetime.abort();
    this.ucli.dispose();
  }

  async close() {
    this.sequenceFieldWave?.finish();
    const closing = this.ucli.close();
    this.lifetime.abort();
    await closing;
    await Promise.all([this.finishSequenceThreadRecording(), this.finishFactoryCreationRecording()]);
  }
}
