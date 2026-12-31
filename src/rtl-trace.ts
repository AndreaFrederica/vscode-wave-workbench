// SPDX-License-Identifier: MPL-2.0

import type * as vscode from "vscode";
import { basename } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { LoopIndexCandidate } from "./rtl-trace-loops";
import type { LoopReduction, StaticDriverInputs } from "./rtl-trace-driver-inputs";
import type { readTraceObservations } from "./rtl-trace-observations";
import type {
  buildTemporalTrace,
  TemporalGap,
  TemporalEdgeEvidence,
  RecordedWordWriter,
  TraceBindingIssue,
  traceAssignmentCandidates,
  traceCursorWriters,
} from "./rtl-trace-candidates";
import type { AssignmentValue, DesignPortLink, IndexedPartSelect, ParameterValue, VcsVariableEvidence } from "./shared/protocol";
import { traceInteger } from "./rtl-trace-values";
import { delayedDriveLabel, formatFemtoseconds } from "./wave-time";
import { feedbackInGraph, temporalFeedback } from "./rtl-trace-feedback";
import { summarizeTemporalGaps, timeZeroGapNotes, type TimeGraphGap } from "./rtl-trace-gaps";
import {
  memoryWordLabel,
  memoryWordLocation,
  memorySourceLabel,
  runtimeInputLabel,
  type RuntimeInputEvidence,
} from "./rtl-runtime-inputs";
import {
  createMermaidFlowchart,
  mermaidLabel,
  mermaidMarkdown,
  mermaidMarkdownParts,
  mermaidOutput,
} from "./trace-mermaid";
export type { AssignmentValue } from "./shared/protocol";

export interface TraceOptions {
  allowUndumped?: true;
  module?: string;
  hierarchicalOnly?: true;
  includeHierarchicalModules?: boolean;
  maxDepth?: number;
  maxSignals?: number;
  maxAssignments?: number;
  includeCompilation?: boolean;
  knownCompilation?: string;
  interfaceMember?: string;
  interfaceBacking?: string;
  genericInterfaces?: {
    formal: TracePosition;
    interface: TracePosition;
    modport?: string;
  }[];
}

type Location = {
  uri: string;
  range: {
    start: { line: number; character: number };
    end?: { line: number; character: number };
  };
};

export interface GenerateLabel {
  name: string;
  uri: string;
  line: number;
  byteColumn: number;
  blockEnd?: [line: number, byteColumn: number];
  uniqueLine?: boolean;
}

export interface VideTrace {
  schemaVersion: 1;
  revision: string;
  compilationKey?: string;
  scope: "file" | "elaborated" | "module";
  root: number;
  bitSelection?: {
    bit?: number;
    range?: [number, number];
    feedbackEdges: FeedbackEdge[];
  };
  signals: {
    id: number;
    name: string;
    declaration: Location | null;
    portRedeclarations?: Location[];
    hierarchicalModules?: { name: string; declaration: Location }[];
    hasMoreHierarchicalModules?: true;
    instance?: string;
    signed?: boolean;
    plainResolvedNet?: true;
    packedRange?: [number, number];
    packedDimensions?: [number, number][];
    packedDimensionCount?: number;
    packedElementRange?: [number, number];
    namedPackedArray?: true;
    vcsVariable?: VcsVariableEvidence;
    packedStruct?: Location;
    lexicalScope?: string[];
    proceduralLoopVariable?: true;
    selectedElement?: number;
    declarationOnly?: true;
    modportAlias?: true;
    parameterValue?: ParameterValue;
    instanceParameter?: true;
    instanceParameterValue?: ParameterValue;
    enumValue?: { bits: string; signed: boolean };
    enumValueUnavailable?: true;
    packageParameterValue?: { bits: string; signed: boolean };
    packageParameterValueUnavailable?: true;
  }[];
  assignments: {
    kind:
      | "continuous"
      | "primitive"
      | "blocking"
      | "nonblocking"
      | "initialization"
      | "port"
      | "force"
      | "release"
      | "proceduralAssign"
      | "deassign"
      | "subroutineCall"
      | "taskInput";
    primitive?: {
      kind: string;
      name?: string;
      output: number;
      bidirectional: boolean;
      delayed: boolean;
      switchDelayFs?: [string, string];
    };
    instance?: string;
    location: Location;
    process?: Location;
    precedingRuntimeGuard?: Location;
    macroOperator?: {
      name: string;
      source: Location;
      wrapperDefinitions?: Location[];
      rewrite?: {
        invocation?: string;
        site?: { process: number; statement: number };
        prefix: string;
        lhs: string;
        rhs: string;
        suffix: string;
      };
    };
    targets: number[];
    hierarchicalTargets?: {
      signal: number;
      location: Location;
      byteColumn?: number;
      hierarchicalPath?: string[];
      hierarchicalIndices?: [number, AssignmentValue][];
      interfacePath?: string;
      interfaceIndex?: AssignmentValue;
      interfaceRange?: [number, number];
      interfaceRangeRequired?: boolean;
      interfaceComponent?: [number, number];
    }[];
    inputs: {
      signal: number;
      kind: "data" | "control" | "trigger";
      edge: "rising" | "falling" | "either" | "change" | null;
      triggerQualifier?: GuardExpression | null;
      loopIndex?: { start: number; endExclusive: number } | { start: number; endParameter: number };
      location: Location;
      hierarchical?: boolean;
      byteColumn?: number;
      sourceOffset?: number;
      hierarchicalPath?: string[];
      hierarchicalIndices?: [number, AssignmentValue][];
      interfacePath?: string;
      interfaceIndex?: AssignmentValue;
      interfaceRange?: [number, number];
      interfaceRangeRequired?: boolean;
      interfaceComponent?: [number, number];
      readBits?: number[];
    }[];
    guards?: {
      location: Location;
      caseSelector?: Location;
      takenWhenTrue: boolean;
      expression?: GuardExpression | null;
    }[];
    caseEntries?: {
      selector: Location;
      body: Location;
      defaultBranch: boolean;
      wrapBlock?: boolean;
      moduleRead?: boolean;
      localCaptureScope?: Location;
      localCaptureIfPredicates?: Location[];
    }[];
    waitEntries?: Location[];
    standaloneWaitEntries?: Location[];
    waitPredicates?: { location: Location; expression: GuardExpression }[];
    generateBranches?: {
      selected: GenerateLabel | null;
      alternatives: GenerateLabel[];
      loopScope?: boolean;
      loopVariable?: string;
      loopTest?: { initial: number; condition: AssignmentValue };
      loneIfCondition?: AssignmentValue;
      selectedIfCondition?: AssignmentValue;
      /** Signal IDs inside a generate condition index these declarations. */
      conditionParameters?: { name: string; declaration: Location; packedDimensions?: [number, number][] }[];
      caseWithoutDefault?: {
        selector: AssignmentValue;
        labels: AssignmentValue[];
      };
    }[];
    generateIndices?: Record<string, number>;
    hasUnresolvedOperands: boolean;
    triggerResolved?: boolean;
    latchProcess?: true;
    implicitSensitivityProcess?: true;
    delayFreeContinuous?: true;
    continuousDriveStrength?: [number, number];
    continuousDelayFs?: [string, string, string];
    continuousVariableDelay?: [signal: number, unitFs: string];
    continuousDelayExpression?: [value: AssignmentValue, unitFs: string];
    continuousDelayTuple?: [values: AssignmentValue[], unitFs: string];
    delayedNonblockingValue?: [value: AssignmentValue, delayFs: string];
    linearWriteOrder?: number;
    initialOffsetFs?: string;
    initializationAtStart?: true;
    unresolvedControlOnly?: true;
    value?: AssignmentValue;
    wordRead?: { signal: number; index: AssignmentValue };
    fieldRead?: { signal: number; field: string };
    targetField?: { signal: number; field: string };
    fieldValue?: AssignmentValue;
    targetRange?: [number, number];
    targetCoordinates?: number[];
    overlappingModportWrite?: true;
    targetIndex?: AssignmentValue;
    targetElementIndex?: AssignmentValue;
    elementValue?: AssignmentValue;
    targetIndexedPart?: IndexedPartSelect;
    writtenBits?: number[];
    bitDependencies?: {
      targetBit: number;
      reads: { signal: number; bits: number[] }[];
    }[];
    port?: {
      direction?: "input" | "output" | "inout";
      fromField?: string;
      toField?: string;
      fromBit?: number;
      toBit?: number;
      fromRange?: [number, number];
      toRange?: [number, number];
      indexSignal?: number;
      indexSignals?: number[];
      indexedPart?: IndexedPartSelect;
      expression?: true;
      modportAlias?: true;
      conversion?: DesignPortLink["conversion"];
    };
  }[];
  frontier: {
    signal: number;
    reason: string;
    bits?: number[];
    continuation?: {
      signal: string;
      bits?: number[];
      paths?: Record<number, string>;
      declarationOnly?: true;
    } | null;
    location?: Location;
    byteColumn?: number;
    interfaceArrayAccess?: { formal: Location; memberPath: string };
  }[];
  diagnostics: string[];
  simulationProject?: (
    | { filelist: string }
    | { buildManifest: string }
    | { videManifest: string }
  ) & {
    workingDirectory: string;
    limitations: string[];
    unverifiedVcsParameterPaths?: string[];
    vcsRebuild?: boolean;
    vcsPli?: { table: string; library?: string }[];
    libraryMaps?: string[];
    resolvedLibraryFiles?: {
      design: string;
      kind?: "kdb" | "verilator";
      files: string[];
    };
  };
  compilation?: {
    roots: string[];
    compilationUnits?: string[][];
    compilationUnitOptions?: { defines: string[]; includeDirs: string[] }[];
    libraryFiles?: string[];
    libraryMaps?: string[];
    sourceLibraries?: { path: string; name: string }[];
    files: string[];
    includeDirs: string[];
    topModules: string[];
    parameterOverrides?: string[];
    defaultTimescale?: string;
    defines: string[];
    complete: boolean;
    inputIssueCount?: number;
    inputIssues?: string[];
  };
}

export type GuardExpression =
  | { op: "signal"; args: number }
  | { op: "not"; args: GuardExpression }
  | { op: "and" | "or"; args: [GuardExpression, GuardExpression] }
  | { op: "value"; args: AssignmentValue };

export type TraceDirection = "drivers" | "loads";

type TracePosition = {
  textDocument: { uri: string };
  position: { line: number; character: number };
};

interface TraceParams extends TracePosition {
  options?: TraceOptions;
}

export interface VideAnalysisApi {
  version?: number;
  capabilities?: { staticTraceVersion?: number };
  traceDrivers?: (
    params: TraceParams,
    token?: vscode.CancellationToken,
  ) => Promise<VideTrace | null>;
  traceLoads?: (
    params: TraceParams,
    token?: vscode.CancellationToken,
  ) => Promise<VideTrace | null>;
  openTraceProject?: (manifest: string) => Promise<VideTraceProject>;
  openTraceProjectFile?: (manifestPath: string) => Promise<VideTraceProject>;
}

type VideSourceRange = { start: TracePosition["position"]; end: TracePosition["position"] };
type VideSourceRangeRequest = { textDocument: { uri: string }; range: VideSourceRange };

export interface VideTraceProject
  extends Pick<VideAnalysisApi, "traceDrivers" | "traceLoads"> {
  readonly closed: boolean;
  macroExpansions?: (params: VideSourceRangeRequest, token?: vscode.CancellationToken) =>
    Promise<Array<{ range: VideSourceRange; text: string }>>;
  inactiveBranches?: (params: VideSourceRangeRequest, token?: vscode.CancellationToken) =>
    Promise<VideSourceRange[] | null>;
  constraintTokens?: (params: VideSourceRangeRequest & { name: string }, token?: vscode.CancellationToken) =>
    Promise<Array<{ text: string; source: { uri: string; range: VideSourceRange } }> | null>;
  dispose(): void;
}

export class UnresolvedTraceSignal extends Error {}

// Node, VS Code and VIDE can spell the same drive as C:, c%3A or c:.
// Compare decoded path segments, preserving case in the rest of the path
// and keeping the original URIs for LSP requests and source links.
export function traceUriKey(uri: string) {
  if (!uri.startsWith("file://") || /[?#]/.test(uri)) return uri;
  try {
    const path = uri.slice(7).split("/").map(decodeURIComponent);
    if (!path[0] && /^[a-z]:$/i.test(path[1])) {
      path[1] = path[1].toLowerCase();
    }
    return "file://" + path.map(encodeURIComponent).join("/");
  } catch {
    return uri;
  }
}

export function sameTraceSource(left: string, right: string) {
  return left === right || traceUriKey(left) === traceUriKey(right);
}

/** Match a zero-based position against declarations of one VIDE definition. */
export function matchesSignalDeclaration(
  signal: VideTrace["signals"][number],
  uri: string,
  line: number,
  character?: number,
) {
  const matches = (location: Location) =>
    location.range.start.line === line &&
    (character === undefined || location.range.start.character === character) &&
    sameTraceSource(location.uri, uri);
  return !!signal.declaration &&
    (matches(signal.declaration) || !!signal.portRedeclarations?.some(matches));
}

export async function queryTrace(
  api: VideAnalysisApi | undefined,
  direction: TraceDirection,
  params: TraceParams,
  token?: vscode.CancellationToken,
) {
  const request = direction === "drivers" ? api?.traceDrivers : api?.traceLoads;
  if (
    api?.version !== 1 ||
    api.capabilities?.staticTraceVersion !== 1 ||
    !request
  ) {
    throw Error("The active VIDE extension needs RTL trace schema 1.");
  }
  // Project loading can finish before the first semantic index is ready.
  // Match the modified VIDE extension's initial indexing budget in headless MCP.
  const deadline = Date.now() + 120_000;
  let trace: VideTrace | null;
  for (;;) {
    if (token?.isCancellationRequested)
      throw Error("The RTL trace was cancelled.");
    try {
      trace = await request.call(api, params, token);
      break;
    } catch (error) {
      // VIDE returns LSP ContentModified during the initial workspace index.
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== -32801 ||
        !error.message.includes("VIDE is still indexing the trace project") ||
        Date.now() >= deadline
      )
        throw error;
      await wait(100);
    }
  }
  if (token?.isCancellationRequested)
    throw Error("The RTL trace was cancelled.");
  if (!trace)
    throw new UnresolvedTraceSignal(
      "VIDE could not resolve an RTL signal at this position.",
    );
  if (trace.schemaVersion !== 1)
    throw Error("Unsupported VIDE trace result schema.");
  return trace;
}

export function declaredSignalName(signal: string) {
  return signal.replace(/\s*\[\s*-?\d+\s*:\s*-?\d+\s*\]$/, "");
}

export function traceSignalName({ name, selectedElement }: Pick<VideTrace["signals"][number], "name" | "selectedElement">) {
  return selectedElement === undefined ? name : `${name}[${selectedElement}]`;
}

// Ordering and navigation can use either callback. Transition attribution
// must use valueChangeOrdinal alone because an initial sample has no prior value.
export function traceCallbackOrdinal(point: { valueChangeOrdinal?: number; initialCallbackOrdinal?: number }) {
  return point.valueChangeOrdinal ?? point.initialCallbackOrdinal;
}

export function traceAssignmentLabel({ kind, primitive }: Pick<VideTrace["assignments"][number], "kind" | "primitive">) {
  return primitive ? [primitive.kind, primitive.name].filter(Boolean).join(" ") : kind;
}

export function traceSignalScope(
  signal: Pick<VideTrace["signals"][number], "instance" | "lexicalScope">,
  fallback = "",
) {
  const scope = signal.instance ?? fallback;
  const nested = signal.lexicalScope;
  if (!nested?.length) return scope;
  if (!scope) return nested.join(".");
  const components = scope.split(".");
  for (let count = Math.min(components.length, nested.length); count > 0; count--)
    if (components.slice(-count).every((name, index) =>
      name === nested[index] || name.replace(/\[-?\d+\]$/, "") === nested[index]))
      return [...components, ...nested.slice(count)].join(".");
  return [...components, ...nested].join(".");
}

export function traceSignalPath(signal: VideTrace["signals"][number]) {
  return [traceSignalScope(signal), traceSignalName(signal)].filter(Boolean).join(".");
}

export function isTraceWaveformTarget(signal: VideTrace["signals"][number]) {
  return !!signal.instance &&
    !signal.declarationOnly &&
    !signal.proceduralLoopVariable &&
    !signal.parameterValue &&
    !signal.instanceParameter &&
    !signal.instanceParameterValue &&
    !signal.packageParameterValue &&
    !signal.packageParameterValueUnavailable &&
    !signal.enumValue &&
    !signal.enumValueUnavailable;
}

// KDB can report the enclosing module as the instance of a variable inside
// a procedural block. Require both the exact object path (including generate
// indices) and matching named RTL scopes before using that block as owner.
export function isTraceBlockLocal(
  signal: Pick<VideTrace["signals"][number], "name" | "lexicalScope">,
  scope: string,
  record: { instance: string; fullname: string },
) {
  const names = signal.lexicalScope;
  if (!names?.length || !scope.startsWith(record.instance + ".") ||
      record.fullname !== scope + "." + signal.name) return false;
  const suffix = scope.slice(record.instance.length + 1).split(".");
  if (suffix.length > names.length) return false;
  return suffix.every((name, index) =>
    name.replace(/\[-?\d+\]$/, "") === names[names.length - suffix.length + index]);
}

export function declarationColumns(line: string, signal: string) {
  const declarationName = signal.replace(
    /(?:\s*\[\s*-?\d+(?:\s*:\s*-?\d+)?\s*\])+$/,
    "",
  );
  const code = line.replace(/\/\*.*?\*\/|\/\/.*$|"(?:\\.|[^"\\])*"/g, (part) =>
    " ".repeat(part.length),
  );
  return [...code.matchAll(/\\\S+|[A-Za-z_$][\w$]*/g)]
    .filter(
      (match) =>
        match[0].replace(/^\\/, "") === declarationName.replace(/^\\/, ""),
    )
    .map((match) => match.index);
}

export type TraceSourceLink = (location: Location) => string;

function sourceLocation(location: Location) {
  return location.uri + "#L" + (location.range.start.line + 1);
}

export function selectionText(range?: readonly [number, number], bit?: number) {
  if (bit !== undefined) return "[" + bit + "]";
  return range ? "[" + range.join(":") + "]" : "";
}

export function portSourceSelection(
  port?: VideTrace["assignments"][number]["port"],
) {
  const part = port?.indexedPart;
  if (part)
    return (
      "[index " + (part.ascendingIndices ? "+:" : "-:") + " " + part.width + "]"
    );
  if (port?.indexSignal !== undefined) return "[index]";
  return selectionText(port?.fromRange, port?.fromBit);
}

export function isDirectTracePort(
  assignment: VideTrace["assignments"][number],
) {
  const port = assignment.port;
  return (
    assignment.kind === "port" &&
    !assignment.hasUnresolvedOperands &&
    assignment.inputs.length === 1 &&
    assignment.inputs[0].kind === "data" &&
    assignment.targets.length === 1 &&
    !assignment.targetRange &&
    !assignment.value &&
    !port?.fromField &&
    !port?.toField &&
    !port?.expression &&
    !port?.conversion &&
    port?.indexSignal === undefined &&
    !port?.indexSignals?.length &&
    !port?.fromRange &&
    !port?.toRange &&
    port?.fromBit === undefined &&
    port?.toBit === undefined
  );
}

export function packedStructPorts(trace: VideTrace, elaborated?: ReadonlySet<number>) {
  const signatures = new Map(
    trace.signals.flatMap(({ id, packedStruct }) =>
      packedStruct ? [[id, JSON.stringify(packedStruct)] as const] : [],
    ),
  );
  return trace.assignments.flatMap((assignment, id) => {
    if (!isDirectTracePort(assignment)) return [];
    const [target] = assignment.targets;
    const source = assignment.inputs[0].signal;
    const signature = signatures.get(source);
    return elaborated?.has(id) || signature && signature === signatures.get(target)
      ? [{ id, target, source }]
      : [];
  });
}

export function isPortIndex(
  port: VideTrace["assignments"][number]["port"],
  signal: number,
) {
  return port?.indexSignal === signal || port?.indexSignals?.includes(signal);
}

function portExpression(
  value: AssignmentValue,
  names: ReadonlyMap<number, string>,
): string {
  const signal = (id: number) => names.get(id) ?? "Signal " + id;
  switch (value.op) {
    case "signal":
      return signal(value.args);
    case "unsignedLookup": {
      const [id, first, values] = value.args;
      return `lookup[${first}..${first + values.length - 1}](${signal(id)})`;
    }
    case "literal": {
      const [bits, signed] = value.args;
      return bits.length + (signed ? "'sb" : "'b") + bits;
    }
    case "select": {
      const [base, left, right] = value.args;
      return (
        signal(base) +
        (left === right ? "[" + left + "]" : selectionText([left, right]))
      );
    }
    case "packedCoordinateSelect":
      return signal(value.args[0]) + value.args[1].map(index => "[" + index + "]").join("");
    case "packedIndexedSelect":
      return signal(value.args[0]) + value.args[1].map(index => "[" + portExpression(index, names) + "]").join("");
    case "packedPartSelect": {
      const [base, prefix, , index, part] = value.args;
      return signal(base) + prefix.map(item => "[" + portExpression(item, names) + "]").join("") +
        "[" + portExpression(index, names) + (part.ascendingIndices ? " +: " : " -: ") + part.width + "]";
    }
    case "packedBoundSelect": {
      const [base, prefix, , left, right] = value.args;
      return signal(base) + prefix.map(item => "[" + portExpression(item, names) + "]").join("") +
        "[" + portExpression(left, names) + ":" + portExpression(right, names) + "]";
    }
    case "boundSelect": {
      const [base, left, right] = value.args;
      return (
        signal(base) +
        "[" +
        portExpression(left, names) +
        ":" +
        portExpression(right, names) +
        "]"
      );
    }
    case "bitSelect":
    case "indexedPartSelect": {
      const [base, index] = value.args;
      const part = value.op === "indexedPartSelect" ? value.args[2] : undefined;
      const suffix = part
        ? (part.ascendingIndices ? " +: " : " -: ") + part.width
        : "";
      return signal(base) + "[" + portExpression(index, names) + suffix + "]";
    }
    case "concat":
      return (
        "{" +
        value.args.map((part) => portExpression(part, names)).join(", ") +
        "}"
      );
    case "boundRepeat":
    case "repeat": {
      const [count, part] = value.args;
      const times = typeof count === "number" ? count : portExpression(count, names);
      return "{" + times + portExpression(part, names) + "}";
    }
    case "unary": {
      const [op, input] = value.args;
      const text = portExpression(input, names);
      if (op === "clog2") return "$clog2(" + text + ")";
      const sign = { bitNot: "~", negate: "-", not: "!", reduceOr: "|", reduceAnd: "&", reduceXor: "^" };
      return sign[op] + text;
    }
    case "binary": {
      const [op, left, right] = value.args;
      const sign = {
        bitAnd: "&",
        bitOr: "|",
        bitXor: "^",
        add: "+",
        subtract: "-",
      };
      return (
        "(" +
        portExpression(left, names) +
        " " +
        (sign[op as keyof typeof sign] ?? op) +
        " " +
        portExpression(right, names) +
        ")"
      );
    }
    case "cast":
      return portExpression(value.args[3], names);
    case "slice":
      return (
        portExpression(value.args[0], names) +
        selectionText(value.args.slice(1) as [number, number])
      );
    default:
      return value.op;
  }
}

export type FeedbackEdge = {
  assignment: number;
  signal: number;
  side: "input" | "target";
};

export function isStaticBudgetStop(reason: string) {
  return reason === "depth" || reason === "signals" || reason === "assignments";
}

export function staticTraceCoverage(trace: VideTrace) {
  const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
  const stops = new Map<
    string,
    {
      signal: number;
      reason: string;
      path?: string;
      canRetrace: boolean;
      waveformSignal?: string;
      declarationOnly?: true;
      waveformUnavailable?: true;
      unavailableBits?: number[];
      continuationSignals?: string[];
      continuationBits?: Record<string, number>;
      locations?: Location[];
    }
  >();
  for (const {
    signal,
    reason,
    bits,
    location,
    continuation,
  } of trace.frontier) {
    const node = signals.get(signal);
    const scope = node?.instance && traceSignalScope(node);
    const path = continuation?.signal ?? (scope && scope + "." + traceSignalName(node));
    const canRetrace =
      !!path && !node?.proceduralLoopVariable && continuation !== null && isStaticBudgetStop(reason);
    const allowedBits = continuation ? continuation.bits : bits;
    const continuationSignals = canRetrace && allowedBits?.length
      ? allowedBits.map((bit) => continuation?.paths?.[bit] ?? declaredSignalName(path) + "[" + bit + "]")
      : continuation?.declarationOnly ? [continuation.signal] : undefined;
    const continuationBits = continuation?.paths
      ? Object.fromEntries(Object.entries(continuation.paths).map(([bit, name]) => [name, Number(bit)]))
      : undefined;
    const key = JSON.stringify([signal, reason, path, continuation === null]);
    const previous = stops.get(key);
    if (previous) {
      if (canRetrace) {
        if (continuationSignals && previous.continuationSignals) {
          previous.continuationSignals = [
            ...new Set([
              ...previous.continuationSignals,
              ...continuationSignals,
            ]),
          ];
          if (continuationBits)
            previous.continuationBits = { ...previous.continuationBits, ...continuationBits };
        } else {
          delete previous.continuationSignals;
          delete previous.continuationBits;
        }
      }
      if (previous.unavailableBits) {
        previous.unavailableBits = bits?.length
          ? [...new Set([...previous.unavailableBits, ...bits])]
          : undefined;
      }
      if (
        location &&
        !previous.locations?.some(
          (site) => JSON.stringify(site) === JSON.stringify(location),
        )
      )
        (previous.locations ??= []).push(location);
      continue;
    }
    stops.set(key, {
      signal,
      reason,
      path,
      canRetrace,
      ...(continuation?.declarationOnly ? { declarationOnly: true as const } :
        continuation ? { waveformSignal: continuation.signal } : {}),
      ...(continuation === null ? { waveformUnavailable: true } : {}),
      ...(continuation === null && bits?.length
        ? { unavailableBits: bits }
        : {}),
      ...(continuationSignals ? { continuationSignals } : {}),
      ...(continuationBits ? { continuationBits } : {}),
      ...(location ? { locations: [location] } : {}),
    });
  }
  const unresolvedAssignments = trace.assignments.flatMap((assignment, id) =>
    assignment.hasUnresolvedOperands ? [id] : [],
  );
  const compilationGaps = trace.simulationProject?.limitations ?? [];
  const incompleteCompilation =
    trace.compilation?.complete === false ||
    trace.diagnostics.includes("multipleCompilationProfiles");
  const status =
    stops.size ||
    unresolvedAssignments.length ||
    compilationGaps.length ||
    incompleteCompilation
      ? ("partial" as const)
      : ("resolvedWithinScope" as const);
  return {
    status,
    scope: trace.scope,
    stops: [...stops.values()],
    unresolvedAssignments,
    compilationGaps,
    incompleteCompilation,
  };
}

type TraceDiagramAssignment = Pick<
  VideTrace["assignments"][number],
  | "kind"
  | "primitive"
  | "initialOffsetFs"
  | "instance"
  | "location"
  | "targets"
  | "port"
  | "targetRange"
  | "writtenBits"
  | "bitDependencies"
  | "fieldRead"
  | "targetField"
  | "wordRead"
> & {
  value?: AssignmentValue;
  hierarchicalTargets?: readonly { signal?: number }[];
  inputs: Pick<
    VideTrace["assignments"][number]["inputs"][number],
    "signal" | "kind" | "edge" | "readBits"
  >[];
};

export type StaticTraceDiagram = Pick<
  VideTrace,
  "root" | "bitSelection" | "signals"
> & {
  assignments: TraceDiagramAssignment[];
};

export function traceFeedback(
  trace: Pick<StaticTraceDiagram, "bitSelection"> & {
    signals: readonly { id: number }[];
    assignments: readonly {
      targets: readonly number[];
      inputs: readonly { signal: number }[];
    }[];
  },
) {
  if (trace.bitSelection) return trace.bitSelection.feedbackEdges;
  const signalIndices = new Map(
    trace.signals.map(({ id }, index) => [id, index]),
  );
  const signalCount = trace.signals.length;
  const outgoing: { node: number; edge: FeedbackEdge }[][] = Array.from(
    { length: signalCount + trace.assignments.length },
    () => [],
  );
  for (const [assignment, relation] of trace.assignments.entries()) {
    const node = signalCount + assignment;
    for (const { signal } of relation.inputs) {
      const index = signalIndices.get(signal);
      if (index !== undefined)
        outgoing[index].push({
          node,
          edge: { assignment, signal, side: "input" },
        });
    }
    for (const signal of relation.targets) {
      const index = signalIndices.get(signal);
      if (index !== undefined)
        outgoing[node].push({
          node: index,
          edge: { assignment, signal, side: "target" },
        });
    }
  }
  return feedbackInGraph(outgoing);
}

export function staticAssignmentPage<Assignment extends TraceDiagramAssignment>(
  trace: Pick<StaticTraceDiagram, "root" | "signals"> & {
    assignments: Assignment[];
  },
  direction: TraceDirection,
  signal: string,
  fingerprint: unknown,
  frontier: readonly { signal: number }[],
  requestedSize?: number,
  cursor?: string,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([direction, signal, fingerprint]))
    .digest("hex");
  const match =
    cursor === undefined
      ? null
      : /^(\d{1,6})\.(\d{1,3})\.([a-f0-9]{64})$/.exec(cursor);
  if (cursor !== undefined && (!match || match[3] !== digest))
    throw Error(
      "The static trace page cursor is invalid or its graph changed. Start a new trace.",
    );
  const offset = match ? Number(match[1]) : 0;
  const size = match ? Number(match[2]) : (requestedSize ?? 64);
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    size > 128 ||
    (match &&
      (offset === 0 ||
        offset >= trace.assignments.length ||
        offset % size !== 0)) ||
    (requestedSize !== undefined && size !== requestedSize)
  )
    throw Error("The static trace page bounds are invalid.");
  const assignments = trace.assignments.slice(offset, offset + size);
  const signals = new Set([trace.root]);
  for (const { signal } of frontier) signals.add(signal);
  for (const assignment of assignments) {
    for (const target of assignment.targets) signals.add(target);
    for (const input of assignment.inputs) signals.add(input.signal);
    for (const { signal } of assignment.hierarchicalTargets ?? [])
      if (signal !== undefined) signals.add(signal);
    for (const { reads } of assignment.bitDependencies ?? [])
      for (const { signal } of reads) signals.add(signal);
    for (const access of [
      assignment.fieldRead,
      assignment.targetField,
      assignment.wordRead,
    ])
      if (access) signals.add(access.signal);
    for (const signal of assignment.port?.indexSignals ?? [])
      signals.add(signal);
    if (assignment.port?.indexSignal !== undefined)
      signals.add(assignment.port.indexSignal);
  }
  const end = offset + assignments.length;
  return {
    assignments,
    signals: trace.signals.filter(({ id }) => signals.has(id)),
    page: {
      assignmentOffset: offset,
      assignmentCount: assignments.length,
      totalAssignments: trace.assignments.length,
      nextCursor:
        end < trace.assignments.length
          ? [end, size, digest].join(".")
          : undefined,
    },
  };
}

export function staticTracePage(
  trace: VideTrace,
  direction: TraceDirection,
  signal: string,
  requestedSize?: number,
  cursor?: string,
) {
  const { revision, ...graph } = trace;
  const { assignments, signals, page } = staticAssignmentPage(
    trace,
    direction,
    signal,
    graph,
    trace.frontier,
    requestedSize,
    cursor,
  );
  const bitSelection = trace.bitSelection && {
    ...trace.bitSelection,
    feedbackEdges: trace.bitSelection.feedbackEdges
      .filter(
        ({ assignment }) =>
          assignment >= page.assignmentOffset &&
          assignment < page.assignmentOffset + page.assignmentCount,
      )
      .map((edge) => ({
        ...edge,
        assignment: edge.assignment - page.assignmentOffset,
      })),
  };
  return {
    trace: { ...graph, revision, bitSelection, assignments, signals },
    page,
  };
}

export function traceMermaid(...args: Parameters<typeof traceMermaidPages>) {
  return traceMermaidPages(...args)[0];
}

export function traceMermaidPages(
  trace: StaticTraceDiagram,
  feedback = traceFeedback(trace),
  gaps: readonly { signal: number; reason: string }[] = [],
) {
  const graph = createMermaidFlowchart({
    root: "stroke-width:3px",
    ...(feedback.length
      ? { feedback: "stroke-width:3px,stroke-dasharray:5 3" }
      : {}),
  });
  const cyclic = new Set(feedback.map(({ assignment }) => assignment));
  for (const signal of trace.signals) {
    const name = traceSignalPath(signal);
    const selection = signal.id === trace.root ? trace.bitSelection : undefined;
    graph.node(
      "s" + signal.id,
      name +
        selectionText(selection?.range, selection?.bit) +
        (signal.enumValueUnavailable
          ? " · " + temporalGapLabels.enumValueUnavailable
          : signal.packageParameterValue
            ? " · RTL package parameter " + signal.packageParameterValue.bits
            : signal.packageParameterValueUnavailable
              ? " · " + temporalGapLabels.packageParameterValueUnavailable
              : signal.instanceParameterValue
                ? (signal.instanceParameterValue.source === "vcs-vpi" ? " · VCS VPI " : " · elaborated parameter ") +
                  signal.instanceParameterValue.bits
                : signal.instanceParameter && !signal.parameterValue
                  ? " · " + temporalGapLabels.instanceParameterValueUnavailable
                  : ""),
      { style: signal.id === trace.root ? "root" : undefined },
    );
  }
  for (const [id, assignment] of trace.assignments.entries()) {
    const port = assignment.port;
    const from = portSourceSelection(port);
    const to = assignment.writtenBits
      ? "[" + assignment.writtenBits.join(", ") + "]"
      : selectionText(port?.toRange ?? assignment.targetRange, port?.toBit);
    const constant =
      assignment.kind === "port" && assignment.value?.op === "literal"
        ? assignment.value.args[0]
        : undefined;
    const label =
      (constant
        ? "Port constant " + constant
        : port?.modportAlias
          ? "Modport alias"
          : port?.expression
            ? "Port expression"
            : traceAssignmentLabel(assignment)) +
      " L" +
      (assignment.location.range.start.line + 1) +
      (assignment.initialOffsetFs ? " · initial +" + formatFemtoseconds(assignment.initialOffsetFs) : "") +
      (assignment.hierarchicalTargets?.length && assignment.instance
        ? " · " + assignment.instance
        : "");
    graph.node("a" + id, label, {
      style: cyclic.has(id) ? "feedback" : undefined,
    });
    for (const input of assignment.inputs) {
      const selected = input.readBits
        ? "[" + input.readBits.join(", ") + "]"
        : from;
      const edge = isPortIndex(port, input.signal)
        ? "index"
        : (input.edge ?? input.kind) + (selected ? " " + selected : "");
      graph.edge("s" + input.signal, "a" + id, edge);
    }
    for (const target of assignment.targets)
      graph.edge("a" + id, "s" + target, to);
  }
  for (const [id, { signal, reason }] of gaps.entries()) {
    graph.node("gap" + id, reason);
    graph.edge("s" + signal, "gap" + id, "", true);
  }
  return graph.pages();
}

type TraceObservations = Awaited<ReturnType<typeof readTraceObservations>> & {
  runtimeInputs?: RuntimeInputEvidence[];
  runtimeInputSource?: "liveLaunch" | "runManifest";
  runtimeMismatches?: string[];
};

export function temporalMermaid(
  ...args: Parameters<typeof temporalMermaidPages>
) {
  return temporalMermaidPages(...args)[0];
}

export function temporalMermaidOutput(
  ...args: Parameters<typeof temporalMermaidPages>
) {
  return mermaidOutput("temporalMermaid", temporalMermaidPages(...args));
}

export const cursorWriterExplanation = {
  incomplete: "Driver coverage at the cursor is incomplete.",
  writersExcluded: "The observed conditions rule out the candidate writes at the cursor tick.",
  sameValueWritePossible: "A candidate could write the same value at the cursor tick.",
  inconclusive: "The samples leave the writer conditions at the cursor tick unresolved.",
};

export function temporalEdgeLabel(edge: TemporalEdgeEvidence) {
  return (
    (edge.role ?? edge.kind) +
    (edge.portTransfer ? " · matching " + edge.portTransfer + " port transition" : "") +
    (edge.driveDelay ? " · " + delayedDriveLabel(edge.driveDelay) : "") +
    (edge.continuousCause
      ? " · callback " +
        edge.continuousCause.sourceOrdinal +
        " changed RHS before output callback " +
        edge.continuousCause.targetOrdinal
      : edge.confidence === "possible"
        ? " candidate"
        : " evidence") +
    (edge.callbackOrder
      ? edge.callbackOrder === "sourceBeforeTarget"
        ? " · source callback before target"
        : " · source callback after target"
      : edge.timing === "sameTickUnordered"
        ? " · same tick, order unknown"
        : "") +
    (edge.arrayIndexEvidence === "recordedTarget"
      ? " · matches recorded array index"
      : edge.packedIndexEvidence === "recordedTarget"
        ? " · matches recorded packed target index"
        : edge.controlSampleEvidence === "recordedWaitResume"
          ? " · matches recorded wait resume"
          : edge.controlSampleEvidence === "recordedBranchEntry"
            ? " · " + recordedBranchEdgeLabel(edge)
            : edge.controlSampleEvidence === "recordedEvaluation"
              ? " · matches recorded guard operand"
              : edge.rhsSampleEvidence === "recordedEvaluation"
                ? " · matches recorded RHS"
                : edge.rhsSampleEvidence === "waveformCombination"
                  ? " · RHS matches a waveform sample combination"
                  : edge.rhsSample === "matches"
                    ? " · RHS compatible"
                    : edge.rhsSample === "differs"
                      ? " · RHS differs"
                      : "") +
    (edge.sourceWriteEvidence === "recordedSameValueWrite"
      ? " · same-value write"
      : "") +
    (edge.waitResumeCause === "uniqueObservedTransition"
      ? " · observed transition enabled wait"
      : edge.waitResumeCause === "orderedCallbacks"
        ? " · callback " + edge.waitResumeCallbackOrdinal + " enabled wait"
        : "")
  );
}

export function recordedBranchEdgeLabel(edge: Pick<TemporalEdgeEvidence, "branchEntry">) {
  const entry = edge.branchEntry;
  return (
    "matches recorded branch entry" +
    (entry
      ? " at L" +
        entry.line +
        ":" +
        entry.column +
        (entry.tick === undefined ? "" : ", tick " + entry.tick) +
        (entry.nextOrdinal === undefined ? "" : ", before event " + entry.nextOrdinal)
      : "")
  );
}

export function temporalGapUseLabel(use: NonNullable<TemporalGap["use"]>) {
  if (!use.evidence) return use.edge ?? use.kind;
  const commit = use.evidence.recordedCommitOrdinal;
  return (
    temporalEdgeLabel(use.evidence) +
    (use.edge ? " · " + use.edge : "") +
    (commit === undefined ? "" : " · commit " + commit)
  );
}

function addTemporalExternalEvidence(
  graph: ReturnType<typeof createMermaidFlowchart>,
  index: number,
  node: ReturnType<typeof buildTemporalTrace>["nodes"][number],
) {
  if (!node.recordedWordWriters)
    for (const [sample, label] of guardEntryLabels(
      node.recordedWriter?.evaluation?.guardEntryValues,
      node.recordedWriter?.evaluation?.guardEntryTicks,
      node.recordedWriter?.evaluation?.guardEntryNextOrdinals,
    ).entries()) {
      const guard = "branch" + index + "_" + sample;
      graph.node(guard, label);
      graph.edge(guard, "t" + index, "recorded branch entry");
    }
  const transfer = node.recordedTaskTransfer;
  if (transfer) {
    const call = "task" + index;
    graph.node(
      call,
      "Task input @ " +
        transfer.input.tick +
        " · commit " +
        transfer.input.ordinal +
        " · L" +
        transfer.input.source.line,
    );
    graph.edge(
      call,
      "t" + index,
      "recorded member write · commit " + transfer.write.ordinal,
    );
    for (const [offset, read] of transfer.reads.entries()) {
      const id = call + "_" + offset;
      graph.node(
        id,
        read.operation +
          " = " +
          read.value +
          " @ " +
          read.tick +
          " · evaluation " +
          read.ordinal +
          " · L" +
          read.source.line,
      );
      graph.edge(id, call, "recorded input byte");
    }
  }
  for (const [stepIndex, step] of (
    node.recordedWriter?.evaluation?.externalSteps ?? []
  ).entries()) {
    const id = "foreign" + index + "_" + stepIndex;
    const filename = step.source.file.split(/[\\/]/).at(-1);
    graph.node(
      id,
      step.operation +
        (step.value === undefined ? "" : " = " + step.value) +
        " · " +
        filename +
        " L" +
        step.source.line,
    );
    const verified = step.source.identity === "matched";
    graph.edge(
      id,
      "t" + index,
      verified
        ? "external execution"
        : "external source " + step.source.identity,
      !verified,
    );
  }
}

export function loopIndexLabel(index: LoopIndexCandidate) {
  return `Possible ${index.selection} iteration ${index.index} · ` +
    `${index.start} ≤ index < ${index.endExclusive}`;
}

export function temporalMermaidPages(
  trace: ReturnType<typeof buildTemporalTrace>,
  evidence: TemporalNames & Pick<TraceObservations, "runtimeInputs" | "runtimeInputSource">,
  commits?: ReadonlyMap<number, number>,
  signals?: VideTrace["signals"],
  waveformSignals?: ContinuationTrace["waveformSignals"],
) {
  const graph = createMermaidFlowchart();
  const names = temporalNames(evidence, signals, waveformSignals, trace.wordSignals);
  const recordedFields = new Set(
    trace.recordedFieldSignals?.map(({ id }) => id),
  );
  for (const [index, node] of trace.nodes.entries()) {
    const writer = node.recordedWriter;
    const commit = writer?.commitOrdinal ?? commits?.get(index);
    const name = names.point(node);
    const label =
      name +
      " @ " +
      node.tick +
      (node.orderAtTick === undefined ? "" : " · change " + node.orderAtTick) +
      " = " +
      (node.loopIndex ? loopIndexLabel(node.loopIndex) : node.value ?? "unavailable") +
      (node.initialSample ? " · initial waveform sample" : "") +
      (node.unorderedMembers ? " · settled value, member order unknown" : "") +
      (node.loopIndex ? "" : node.enumConstant
        ? " · RTL enum constant"
        : node.packageParameter
          ? " · RTL package parameter"
          : node.elaboratedParameter
            ? " · elaborated parameter"
            : recordedFields.has(node.signal)
              ? " · execution log observation"
              : node.sameValueWrite
                ? " · recorded same-value write"
                : node.executionOnly
                  ? " · execution log"
                  : node.operandEvaluationOrdinal !== undefined
                    ? (node.waitResumeSample
                        ? " · recorded wait resume · evaluation "
                        : node.branchEntrySample
                          ? " · captured branch entry · evaluation "
                          : " · captured operand · evaluation ") +
                      node.operandEvaluationOrdinal
                    : node.beforeTick
                      ? " · before tick"
                      : node.sampleOnly
                        ? " · stable sample"
                        : "") +
      (node.recordedWordWriters
        ? " · " + node.recordedWordWriters.length + " recorded writes"
        : commit === undefined
          ? ""
          : " · commit " + commit) +
      (node.valueChangeOrdinal === undefined
        ? ""
        : " · value-change callback " + node.valueChangeOrdinal) +
      (node.initialCallbackOrdinal === undefined
        ? ""
        : " · initial sample callback " + node.initialCallbackOrdinal) +
      (node.restoredFromCallbacks ? " · restored from VPI" : "") +
      (node.restoredFromCommits ? " · reconstructed from simulator commits" : "") +
      (node.compatibleModportComponent
        ? " · compatible modport component " +
          selectionText(node.compatibleModportComponent.range)
        : "") +
      (node.compatibleModportComponent?.evaluationOrdinal === undefined
        ? ""
        : " · evaluation " +
          node.compatibleModportComponent.evaluationOrdinal) +
      (writer && !node.recordedWordWriters
        ? " · RTL assignment " + (writer.assignment + 1)
        : "") +
      (writer?.targetRange && !node.recordedWordWriters
        ? " · wrote [" + writer.targetRange.join(":") + "]"
        : "") +
      (writer?.evaluation && !node.recordedWordWriters
        ? " · evaluated @ " +
          writer.evaluation.tick +
          " order " +
          writer.evaluation.ordinal
        : "") +
      (node.recordedRhsCombinations
        ? " · compatible RHS combinations " +
          node.recordedRhsCombinations.length
        : "");
    graph.node("t" + index, label);
    for (const assignment of node.initializationAssignments ?? []) {
      const id = "init" + index + "_" + assignment;
      graph.node(
        id,
        "Declaration initializer · RTL assignment " + (assignment + 1),
      );
      graph.edge(id, "t" + index, "candidate", true);
    }
    for (const write of node.recordedWordWriters ?? []) {
      const id = "write" + index + "_" + write.commitOrdinal;
      graph.node(
        id,
        "Write" +
          selectionText(write.targetRange) +
          (write.evaluation?.value === undefined
            ? ""
            : " = " + write.evaluation.value) +
          " · commit " +
          write.commitOrdinal +
          " · RTL assignment " +
          (write.assignment + 1) +
          (write.evaluation ? " · evaluation " + write.evaluation.ordinal : ""),
      );
      graph.edge(
        id,
        "t" + index,
        write.contributingRanges
          ? "recorded bits " +
              write.contributingRanges
                .map((range) => selectionText(range))
                .join(", ")
          : "recorded bits",
      );
      for (const [sample, label] of guardEntryLabels(
        write.evaluation?.guardEntryValues,
        write.evaluation?.guardEntryTicks,
        write.evaluation?.guardEntryNextOrdinals,
      ).entries()) {
        const guard = id + "_guard" + sample;
        graph.node(guard, label);
        graph.edge(guard, id, "recorded branch entry");
      }
    }
    if (node.recordedWordUnresolved?.length) {
      const id = "unresolvedword" + index;
      graph.node(
        id,
        "Writer unresolved " +
          node.recordedWordUnresolved
            .map((range) => selectionText(range))
            .join(", "),
      );
      graph.edge(id, "t" + index, "unverified bits", true);
    }
    if (node.recordedWordChanges) {
      const changes = "changes" + index;
      graph.node(
        changes,
        "Same-tick word callbacks · " +
          node.recordedWordChanges
            .map(({ ordinal, value }) => ordinal + " " + value)
            .join(" → "),
      );
      graph.edge(changes, "t" + index, "recorded callback sequence", true);
    }
    addTemporalExternalEvidence(graph, index, node);
  }
  const feedback = new Set(trace.feedbackEdges?.map(({ edge }) => edge));
  for (const [index, edge] of trace.edges.entries()) {
    const cycle = feedback.has(index);
    const label = temporalEdgeLabel(edge) + (cycle ? " · feedback" : "");
    const source = "t" + edge.source;
    const target =
      edge.recordedCommitOrdinal === undefined
        ? "t" + edge.target
        : "write" + edge.target + "_" + edge.recordedCommitOrdinal;
    graph.edge(source, target, label, cycle);
  }
  for (const [index, gap] of trace.gaps.entries()) {
    const name = names.point(gap);
    const label = name + " @ " + gap.tick + " · " + temporalGapLabel(gap) +
      staticDriverLabel(gap, id => "A" + (id + 1));
    const id = "gap" + index;
    graph.node(id, label);
    if (gap.use)
      graph.edge(id, "t" + gap.use.target, temporalGapUseLabel(gap.use), true);
    if (gap.anchor !== undefined)
      graph.edge(id, "t" + gap.anchor, "static frontier", true);
  }
  for (const [index, input] of (evidence.runtimeInputs ?? []).entries()) {
    const id = "runtime" + index;
    const source =
      evidence.runtimeInputSource === "liveLaunch"
        ? "live launch"
        : "run manifest";
    graph.node(id, runtimeInputLabel(input) + " · " + source);
    const words = new Map(input.memory?.words.map(word => [word.signal, word]));
    for (const [point, node] of trace.nodes.entries()) {
      const word = words.get(node.signal);
      if (input.memory && word) {
        if (word.line && node.tick === "0" &&
            node.memorySources?.some(source => isDeepStrictEqual(source.location, input.location)))
          graph.edge(id, "t" + point, memoryWordLabel(input.memory, word), true);
      } else if (node.signal === input.signal) {
        graph.edge(id, "t" + point, "associated call site", true);
      }
    }
  }
  return graph.pages();
}

export const staticGapLabels: Record<string, string> = {
  unresolvedRuntimeInput: "Runtime input",
  unresolvedProceduralLoop: "Procedural loop",
  unresolvedProceduralTiming: "Procedural timing",
  unresolvedVirtualInterfaceBinding: "Virtual interface access",
  unresolvedUpdateEvaluation: "Increment or decrement",
};

export const temporalGapLabels: Record<TemporalGap["reason"], string> = {
  unmapped: "No waveform binding",
  enumValueUnavailable: "RTL enum value could not be confirmed",
  packageParameterValueUnavailable:
    "RTL package parameter value could not be confirmed",
  instanceParameterValueUnavailable:
    "Elaborated parameter value could not be confirmed",
  truncated: "History truncated",
  noChangeInWindow: "No usable change in the requested window",
  noMatchingOperandChange: "No waveform change matches the operand evidence",
  projectedDependency: "Needs the full signal value",
  waveformBitsUnavailable: "Required bits were not captured in the waveform",
  unprovenPackedIndexOrder: "Packed index changed at the evaluation tick without a proven sample order",
  unprovenTrigger: "Trigger edge unavailable",
  unprovenInitialOrder: "Startup sample available, evaluation order unknown",
  unprovenMemberOrder: "Settled value available, order between changing members unknown",
  unrecordedTaskInput: "Task input requires a recorded invocation",
  nodeBudget: "Time graph node budget reached",
  edgeBudget: "Time graph edge budget reached",
  staticBudget: "Static traversal budget reached",
  selectedContinuation: "Selected waveform transition for further tracing",
};

const traceBindingIssueLabels: Record<TraceBindingIssue, string> = {
  missingDeclaration: "RTL declaration unavailable",
  waveformMissing: "No matching dumped signal",
  liveSignalUnavailable: "No live samples for this input",
  waveformUnsupported: "Dumped signal type unsupported",
  waveformAmbiguous: "Multiple matching dumped signals",
  designObjectMissing: "Signal absent from the elaborated design lookup",
  designLocationMissing: "Elaborated signal has no source location",
  declarationMismatch: "Design and RTL declaration do not match",
};

export function temporalGapLabel({ reason, bindingIssue, runtimeArgument }: TemporalGap) {
  if (runtimeArgument)
    return `Run argument +${runtimeArgument.format} · ${basename(runtimeArgument.path)} · filename not sampled`;
  return bindingIssue
    ? traceBindingIssueLabels[bindingIssue]
    : temporalGapLabels[reason];
}

function reductionLabel({ operator, start, endExclusive, counter }: LoopReduction) {
  const operation = { bitOr: "OR", bitAnd: "AND", bitXor: "XOR" }[operator];
  return `${operation} · ${start} ≤ ${counter} < ${endExclusive}`;
}

export function driverInputLabel({ name, bit, coordinates, kind, priorValue, endValue }: StaticDriverInputs["inputs"][number]) {
  const label = (kind ? kind + " " : "") + `${name}[${(coordinates ?? [bit]).join("][")}]`;
  if (endValue === undefined) return label;
  const prior = priorValue !== undefined && priorValue !== endValue ? `${priorValue} → ` : "";
  return `${label} = ${prior}${endValue}`;
}

export function staticDriverDetails(gap: TemporalGap, index: number) {
  const reduction = gap.loopReductions?.find(item => item.driverIndex === index);
  if (reduction) return { ...reduction, label: reductionLabel(reduction) };
  const site = gap.driverInputs?.find(item => item.driverIndex === index);
  if (site) return { ...site, label: undefined };
}

export function staticDriverLabel(gap: TemporalGap, reference: (assignment: number) => string) {
  if (!gap.staticDrivers) return "";
  const { assignments, total, partial } = gap.staticDrivers;
  const rest = total - assignments.length;
  const drivers = assignments.map((id, index) => {
    const details = staticDriverDetails(gap, index);
    if (!details) return reference(id);
    return reference(id) + (details.label ? ` · ${details.label}` : "") +
      ` · Candidate inputs (values at end of tick ${gap.tick}) ` +
      details.inputs.map(driverInputLabel).join(", ") +
      (details.omitted ? ` (+${details.omitted} bits)` : "");
  });
  return " · Static RTL drivers " + drivers.join(", ") +
    (rest ? ` (+${rest} more)` : "") + (partial ? " · Partial static scope" : "");
}

export function guardEntryLabels(
  values?: Record<string, string>,
  ticks?: Record<string, string>,
  nextOrdinals?: Record<string, number>,
) {
  return Object.entries(values ?? {}).map(([key, value]) => {
    const sampled =
      (ticks?.[key] === undefined ? value : value + " @ " + ticks[key]) +
      (nextOrdinals?.[key] === undefined ? "" : " · before event " + nextOrdinals[key]);
    const wait = /^[wp](\d+)_(\d+)_(.+)$/.exec(key);
    if (wait)
      return (
        "Wait resume L" +
        wait[1] +
        ":" +
        wait[2] +
        " · " +
        wait[3] +
        " = " +
        sampled
      );
    const arm = /^c(\d+)_(\d+)(d?)_(.+)$/.exec(key);
    if (arm)
      return (
        "Case L" +
        arm[1] +
        ":" +
        arm[2] +
        (arm[3] ? " · default" : "") +
        " · " +
        arm[4] +
        " = " +
        sampled
      );
    const match = /^g(\d+)_(\d+)(f?)_(.+)$/.exec(key);
    return match
      ? "Guard L" +
          match[1] +
          ":" +
          match[2] +
          (match[3] ? " · else" : "") +
          " · " +
          match[4] +
          " = " +
          sampled
      : key + " = " + sampled;
  });
}

function recordedGuardReport(
  nodes: ReturnType<typeof buildTemporalTrace>["nodes"],
  name: (index: number, signal: number) => string,
  heading: string,
) {
  const lines = nodes.flatMap(
    ({ signal, recordedWriter, recordedWordWriters }, index) =>
      recordedWriter?.evaluation && !recordedWordWriters
        ? guardEntryLabels(
            recordedWriter.evaluation.guardEntryValues,
            recordedWriter.evaluation.guardEntryTicks,
            recordedWriter.evaluation.guardEntryNextOrdinals,
          ).map(
            (label) =>
              "- " +
              inlineCode(name(index, signal)) +
              " · Evaluation " +
              recordedWriter.evaluation.ordinal +
              " · Commit " +
              recordedWriter.commitOrdinal +
              " · " +
              inlineCode(label),
          )
        : [],
  );
  return lines.length
    ? ["", heading + " Recorded branch entry", "", ...lines, ""]
    : [];
}

type TemporalNames = Pick<TraceObservations, "observations"> & {
  waveformBindings?: Record<string, string>;
  packedSignalIds?: number[];
  temporalTrace?: Pick<TemporalGraph, "wordSignals">;
};

export function temporalNames(
  evidence: TemporalNames,
  signals?: VideTrace["signals"],
  waveformSignals?: Record<number, string>,
  words = evidence.temporalTrace?.wordSignals,
) {
  const names = new Map(
    signals?.map(signal => [
      signal.id,
      [signal.instance, traceSignalName(signal)].filter(Boolean).join("."),
    ]),
  );
  for (const { signal, waveformSignal, projected } of evidence.observations)
    names.set(signal, projected ? evidence.waveformBindings?.[signal + ":"] ?? waveformSignal : waveformSignal);
  for (const [signal, waveformSignal] of Object.entries(waveformSignals ?? {}))
    names.set(Number(signal), waveformSignal);
  // A Verilator FST array scope is a recording detail, not an HDL instance.
  // Keep the physical path in waveformBindings for adding rows to the viewer.
  function nameWord(id: number, instance: string, word: string) {
    const recorded = names.get(id);
    const base = word.split("[", 1)[0];
    const scope = `${instance}.${base}.`;
    if (recorded?.startsWith(scope + word))
      names.set(id, `${instance}.${recorded.slice(scope.length)}`);
  }
  for (const signal of signals ?? [])
    if (signal.instance && signal.selectedElement !== undefined)
      nameWord(signal.id, signal.instance, traceSignalName(signal));
  for (const word of words ?? []) nameWord(word.id, word.instance, word.name);
  const packed = new Set(evidence.packedSignalIds);
  return {
    get: (signal: number) => names.get(signal),
    point({ signal, bit }: { signal: number; bit?: number }) {
      const name = names.get(signal) ?? "Signal " + signal;
      // A flattened offset can denote a different local bit in each FSDB row
      // or a named member. Use the same verified selection on both sides of a join.
      if (packed.has(signal)) {
        const binding = evidence.waveformBindings?.[signal + ":" + (bit ?? "")];
        if (binding && (bit !== undefined || binding.startsWith(name + "["))) return binding;
      }
      return temporalSignalName(name, bit);
    },
  };
}

export function temporalSignalName(name: string, bit?: number) {
  return bit === undefined
    ? name
    : name.replace(/\s*\[\s*-?\d+\s*(?::\s*-?\d+\s*)?\]$/, "") +
        "[" +
        bit +
        "]";
}

export function observationMermaid(evidence: TraceObservations) {
  return observationMermaidPages(evidence)[0];
}

export function observationMermaidPages(evidence: TraceObservations) {
  const graph = createMermaidFlowchart();
  for (const signal of evidence.observations) {
    const group = "g" + signal.signal;
    const samples = [
      ...(signal.initial ? [signal.initial] : []),
      ...signal.history,
    ];
    graph.group(group, signal.waveformSignal);
    const prefix = "t" + signal.signal + "_";
    for (const [index, sample] of samples.entries()) {
      const id = prefix + index;
      graph.node(id, sample.tick + " · " + (sample.value ?? "unavailable"), {
        group,
      });
      if (index > 0) graph.edge(prefix + (index - 1), id);
    }
    if (!samples.length) graph.node(prefix + "0", "unavailable", { group });
  }
  return graph.pages();
}

export function temporalTraceReferences(
  trace: VideTrace,
  graph: ReturnType<typeof buildTemporalTrace> | undefined,
) {
  const signalIds = new Set([trace.root]);
  const assignmentIds = new Set<number>();
  for (const node of graph?.nodes ?? []) {
    signalIds.add(node.signal);
    for (const id of node.initializationAssignments ?? [])
      assignmentIds.add(id);
    if (node.recordedWriter) assignmentIds.add(node.recordedWriter.assignment);
    for (const writer of node.recordedWordWriters ?? [])
      assignmentIds.add(writer.assignment);
    for (const combination of node.recordedRhsCombinations ?? [])
      for (const operand of combination) signalIds.add(operand.signal);
  }
  for (const { assignment, alsoAssignments } of graph?.edges ?? []) {
    assignmentIds.add(assignment);
    for (const id of alsoAssignments ?? []) assignmentIds.add(id);
  }
  for (const { signal, use, staticDrivers } of graph?.gaps ?? []) {
    signalIds.add(signal);
    if (use) assignmentIds.add(use.assignment);
    for (const id of staticDrivers?.assignments ?? []) assignmentIds.add(id);
  }
  for (const id of graph?.frontier ?? []) signalIds.add(id);
  for (const { signal } of graph?.missingEvidence ?? []) signalIds.add(signal);
  for (const { signal, assignment } of graph?.wordReads ?? []) {
    signalIds.add(signal);
    assignmentIds.add(assignment);
  }
  for (const { array } of graph?.wordSignals ?? []) signalIds.add(array);
  for (const { signal } of graph?.recordedFieldSignals ?? [])
    signalIds.add(signal);
  return {
    schemaVersion: trace.schemaVersion,
    root: trace.root,
    signals: trace.signals.filter(({ id }) => signalIds.has(id)),
    assignmentSources: Object.fromEntries(
      [...assignmentIds].map((id) => {
        const { kind, instance, location, process, targetRange } =
          trace.assignments[id];
        return [id, { kind, instance, location, process, targetRange }];
      }),
    ),
  };
}

export type TemporalContinuation = NonNullable<TemporalGap["continuation"]>;
type TemporalGraph = ReturnType<typeof buildTemporalTrace>;
type TemporalContinuationSegment<T> =
  | { request: TemporalContinuation; trace: T }
  | { request: TemporalContinuation; error: string };

export class TraceContextChanged extends Error {}

export const automaticTraceContinuationLimit = 64;
export const traceContinuationTimeout = 100_000;

export interface TraceWalkProgress {
  limit: number;
  update(queried: number, remaining: number): "memoryBudget" | undefined;
}

// Overlapping cones repeat immutable records. Rotate the keys so a large
// prefix of unrelated signals cannot prevent sharing later in the walk.
export function createTraceRecordPool(generationSize = 8 * 1024 * 1024) {
  let previous = new Map<string, unknown>();
  let current = new Map<string, unknown>();
  let space = generationSize;
  return function share<T>(value: T): T {
    const key = JSON.stringify(value);
    if (key === undefined || key.length > generationSize) return value;
    const existing = current.get(key) ?? previous.get(key);
    // JSON omits undefined fields. Never substitute a record on key alone.
    if (existing !== undefined && !isDeepStrictEqual(existing, value)) return value;
    if (current.has(key)) return existing as T;
    if (key.length > space) {
      previous = current;
      current = new Map();
      space = generationSize;
    }
    const record = existing === undefined ? value : existing as T;
    space -= key.length;
    current.set(key, record);
    return record;
  };
}

export function temporalContinuationHistoryStart(
  request: TemporalContinuation,
  defaultStart?: string,
) {
  if (request.historyStart !== undefined) return request.historyStart;
  if (
    !request.liveSessionId &&
    defaultStart &&
    defaultStart !== "auto" &&
    BigInt(defaultStart) > BigInt(request.tick)
  )
    return "auto";
  return defaultStart;
}

export async function followTemporalFrontier<
  T extends Partial<ReturnType<typeof temporalTraceReferences>> & {
    context: { temporalTrace?: TemporalGraph };
    buildVerification?: unknown;
  },
>(
  root: TemporalContinuation,
  graph: TemporalGraph | undefined,
  limit: number,
  operation: AbortSignal,
  deadline: AbortSignal,
  query: (request: TemporalContinuation, operation: AbortSignal) => Promise<T>,
  {
    assertCurrent,
    previous = [],
    defaultHistoryStart,
    selected,
    progress,
  }: {
    assertCurrent?: () => Promise<void>;
    previous?: readonly TemporalContinuationSegment<T>[];
    defaultHistoryStart?: string;
    selected?: readonly TemporalContinuation[];
    progress?: TraceWalkProgress;
  } = {},
) {
  const key = (request: TemporalContinuation) =>
    JSON.stringify([
      request.signal,
      request.tick,
      request.changeOrder,
      request.liveSessionId,
      temporalContinuationHistoryStart(request, defaultHistoryStart),
    ]);
  type Destination = { request: TemporalContinuation; staticBudget: boolean; index?: number };
  const destinations = new Map<string, Destination>([
    [key(root), { request: root, staticBudget: false, index: 0 }],
  ]);
  const pending = new Map<string, Destination>();
  // Hundreds of gaps may link to one query. Keep one destination instead
  // of a separate serialized path and tick for each referring gap.
  const discoveredLinks: { segment: number; gap: number; destination: Destination }[] = [];
  const segments = [...previous];
  const shareGap = progress && createTraceRecordPool();
  const shareEdge = progress && createTraceRecordPool();
  const shareDetail = progress && createTraceRecordPool(2 * 1024 * 1024);
  const shareSource = progress && createTraceRecordPool(4 * 1024 * 1024);
  let truncated = false;
  let contextChanged = false;
  let preferred: string | undefined;
  function enqueue(segment: number, current: TemporalGraph | undefined) {
    let firstStaticChild: string | undefined;
    truncated ||= Boolean(current?.gapsTruncated);
    const requests = [...(current?.gaps ?? []).entries()]
      .filter(([, { continuation }]) => continuation)
      .sort(
        ([, left], [, right]) =>
          Number(right.use?.evidence?.waitResumeCause === "orderedCallbacks") -
            Number(
              left.use?.evidence?.waitResumeCause === "orderedCallbacks",
            ) ||
          Number(!!left.continuation?.historyStart) -
            Number(!!right.continuation?.historyStart) ||
          Number(left.reason === "staticBudget") -
            Number(right.reason === "staticBudget"),
      );
    for (const [gap, { continuation, reason }] of requests) {
      if (!continuation) continue;
      const id = key(continuation);
      let destination = destinations.get(id);
      if (!destination) {
        const staticBudget = reason === "staticBudget";
        destination = { request: continuation, staticBudget };
        destinations.set(id, destination);
        pending.set(id, destination);
        if (staticBudget) firstStaticChild ??= id;
      }
      discoveredLinks.push({ segment, gap, destination });
    }
    return firstStaticChild;
  }
  function recordSegment(
    segment: TemporalContinuationSegment<T>,
    index: number,
  ) {
    const id = key(segment.request);
    const promoteChild = pending.get(id)?.staticBudget && preferred !== id;
    pending.delete(id);
    // Old checkpoints may contain both spellings of the same query.
    const existing = destinations.get(id);
    if (!existing) {
      destinations.set(id, { request: segment.request, staticBudget: false, index });
    } else if (existing.index === undefined || (existing.index > 0 && "error" in segments[existing.index - 1])) {
      existing.index = index;
    }
    preferred = undefined;
    if ("trace" in segment) {
      const child = enqueue(index, segment.trace.context.temporalTrace);
      // Alternate shallow and deeper work when a static boundary has many siblings.
      if (promoteChild) preferred = child;
    }
  }
  enqueue(0, graph);
  previous.forEach((segment, index) => {
    recordSegment(segment, index + 1);
  });
  const selectedKeys = selected?.map(key);
  if (selectedKeys?.some((id) => !pending.has(id)))
    throw Error("A selected continuation is no longer pending.");
  const signal = AbortSignal.any([operation, deadline]);
  let budgetStop: string | undefined;
  while (
    segments.length - previous.length < limit &&
    pending.size &&
    !signal.aborted
  ) {
    budgetStop = progress?.update(segments.length, pending.size);
    if (budgetStop) break;
    const [oldest, entry] = pending.entries().next().value!;
    const id = selectedKeys
      ? selectedKeys[segments.length - previous.length]
      : entry.staticBudget
        ? (preferred ?? oldest)
        : oldest;
    if (id === undefined) break;
    const { request } = pending.get(id)!;
    try {
      await assertCurrent?.();
      signal.throwIfAborted();
      let trace = await query(request, signal);
      await assertCurrent?.();
      signal.throwIfAborted();
      const graph = trace.context.temporalTrace;
      if (shareGap && shareEdge && shareDetail && shareSource && graph) {
        // Repeated cones often have identical local numbering. Reuse
        // immutable records while preserving every segment-local index.
        const temporalTrace = {
          ...graph,
          gaps: graph.gaps.map(shareGap),
          edges: graph.edges?.map(shareEdge),
          nodes: graph.nodes?.map(shareDetail),
          feedbackEdges: graph.feedbackEdges?.map(shareDetail),
          missingEvidence: graph.missingEvidence?.map(shareDetail),
        };
        trace = {
          ...trace,
          context: { ...trace.context, temporalTrace },
        };
        if (trace.signals) trace.signals = trace.signals.map(shareSource);
        if (trace.assignmentSources) {
          trace.assignmentSources = Object.fromEntries(
            Object.entries(trace.assignmentSources).map(([id, source]) => [id, shareSource(source)]),
          );
        }
        if (trace.buildVerification) trace.buildVerification = shareSource(trace.buildVerification);
      }
      const segment = { request, trace };
      recordSegment(segment, segments.push(segment));
    } catch (error) {
      if (signal.aborted) break;
      if (error instanceof TraceContextChanged) {
        contextChanged = true;
        break;
      }
      const segment = {
        request,
        error: error instanceof Error ? error.message : String(error),
      };
      recordSegment(segment, segments.push(segment));
    }
  }
  const remaining: TemporalContinuation[] = [];
  for (const destination of pending.values()) {
    remaining.push(destination.request);
    destination.index = segments.length + remaining.length;
  }
  const links = discoveredLinks.map(({ segment, gap, destination }) => ({
    segment,
    gap,
    nextSegment: destination.index!,
  }));
  const stopReasons = [
    ...(operation.aborted
      ? ["cancelled"]
      : contextChanged
        ? ["contextChanged"]
        : remaining.length
          ? [budgetStop ?? (deadline.aborted ? "timeBudget" : "requestBudget")]
          : []),
    ...(truncated ? ["gapBudget"] : []),
    ...(segments.some((segment) => "error" in segment) ? ["queryFailed"] : []),
  ];
  return { segments, links, remaining, stopReasons };
}

export type ContinuationTrace = ReturnType<typeof temporalTraceReferences> & {
  context: Parameters<typeof temporalMermaidPages>[1] & {
    temporalTrace?: TemporalGraph;
    tick: string;
    scale: string;
    provider: { kind: string; sampling: string; liveSessionId?: string };
    waveformBindings?: Record<string, string>;
  };
  waveformSignals?: Record<number, string>;
};
export type ContinuationWalk = Awaited<
  ReturnType<typeof followTemporalFrontier<ContinuationTrace>>
>;

export function temporalWaveformSignals(evidence: TemporalNames) {
  return Object.fromEntries(
    evidence.observations.flatMap(({ signal, waveformSignal, projected }) => {
      const name = projected ? evidence.waveformBindings?.[signal + ":"] ?? waveformSignal : waveformSignal;
      return name ? [[signal, name]] : [];
    }),
  );
}

export function mergeTemporalContinuationGraph(
  initial: ContinuationTrace,
  walk: ContinuationWalk,
  observe?: (entry: object, signal?: VideTrace["signals"][number]) => void,
) {
  type Point = TemporalGraph["nodes"][number];
  type Edge = TemporalGraph["edges"][number];
  type WordEvidence = {
    segment: number;
    node: number;
    writers?: Point["recordedWordWriters"];
    unresolved?: Point["recordedWordUnresolved"];
    callbacks?: Point["recordedWordChanges"];
  };
  const nodes: {
    signal: string;
    waveformSignal?: string | null;
    declaration?: Location;
    point: Point;
    sources: { segment: number; node: number }[];
    recordedWordEvidence?: WordEvidence[];
  }[] = [];
  type EdgeSource = Pick<Edge, "assignment" | "alsoAssignments"> & { segment: number; edge: number };
  type CombinedEdge = Edge & EdgeSource & { additionalSources?: EdgeSource[] };
  const edges: CombinedEdge[] = [];
  const gaps: TimeGraphGap[] = [];
  const traces = [
    initial,
    ...walk.segments.map((segment) =>
      "trace" in segment ? segment.trace : undefined,
    ),
  ];
  const sharedEvents = new Map<string, number>();
  const sharedEdges = new Map<string, CombinedEdge[]>();
  const sharedGaps = new Map<string, TimeGraphGap[]>();
  function sameSite(a: number, left: number, b: number, right: number) {
    const site = traces[a]?.assignmentSources?.[left];
    return !!site?.location && isDeepStrictEqual(site, traces[b]?.assignmentSources?.[right]);
  }
  function sameRelation(previous: CombinedEdge, segment: number, edge: Edge) {
    if (previous.segment === segment) return false;
    const others = previous.alsoAssignments ?? [];
    if (!sameSite(previous.segment, previous.assignment, segment, edge.assignment) ||
        others.length !== (edge.alsoAssignments?.length ?? 0) ||
        !others.every((id, index) => sameSite(previous.segment, id, segment, edge.alsoAssignments![index]))) return false;
    // Node and assignment IDs are segment-local. Compare all remaining
    // evidence, including timing, callback order and commit attribution.
    const evidence = ({ source, target, assignment, alsoAssignments, ...proof }: Edge) => proof;
    const original = traces[previous.segment]!.context.temporalTrace!.edges[previous.edge];
    return original === edge || isDeepStrictEqual(evidence(original), evidence(edge));
  }
  function gapProof({ signal, use, staticDrivers, ...details }: TemporalGap) {
    return { ...details, kind: use?.kind, edge: use?.edge, evidence: use?.evidence };
  }
  function sameGap(previous: TimeGraphGap, segment: number, evidence: TemporalGap) {
    const left = previous.evidence.staticDrivers;
    const right = evidence.staticDrivers;
    if (left || right) {
      if (!left || !right || left.total !== right.total || left.partial !== right.partial ||
          left.assignments.length !== right.assignments.length ||
          !left.assignments.every((id, i) => sameSite(previous.segment, id, segment, right.assignments[i])))
        return false;
    }
    return previous.evidence === evidence || isDeepStrictEqual(gapProof(previous.evidence), gapProof(evidence));
  }
  const reasons = new Set(walk.stopReasons);
  function signalOrigins(trace: ContinuationTrace) {
    const declarations = new Map<number, VideTrace["signals"][number] | undefined>(
      trace.signals.map(signal => [signal.id, signal]),
    );
    for (const { id, array, index } of trace.context.temporalTrace?.wordSignals ?? []) {
      const origin = declarations.get(array);
      const selectedElement = Number(index);
      declarations.set(id, observe && origin && Number.isSafeInteger(selectedElement)
        ? { ...origin, selectedElement }
        : origin);
    }
    for (const { id, signal } of trace.context.temporalTrace?.recordedFieldSignals ?? [])
      declarations.set(id, declarations.get(signal));
    return declarations;
  }
  const mappings = traces.map((trace, segment) => {
    if (!trace?.context.temporalTrace) return [];
    const names = temporalNames(trace.context, trace.signals, trace.waveformSignals);
    const declarations = signalOrigins(trace);
    const provider = trace.context.provider;
    return trace.context.temporalTrace.nodes.map((point, node) => {
      const waveformSignal = trace.waveformSignals?.[point.signal];
      const name = names.point(point);
      // Samples taken for different evaluations can share a tick without representing the same observation.
      const key =
        !point.sampleOnly &&
        !point.executionOnly &&
        waveformSignal &&
        point.value !== undefined
          ? JSON.stringify([
              provider.kind,
              provider.sampling,
              provider.liveSessionId,
              trace.context.scale,
              name,
              point.bit,
              point.tick,
              point.orderAtTick,
              point.initialSample,
              point.unorderedMembers,
              point.value,
              traceCallbackOrdinal(point),
              point.recordedWriter?.commitOrdinal,
              point.recordedWriter?.evaluation?.ordinal,
            ])
          : undefined;
      const binding =
        trace.context.waveformBindings?.[
          point.signal + ":" + (point.bit ?? "")
        ];
      const origin = declarations.get(point.signal);
      const declaration = origin?.declaration;
      let id = key === undefined ? undefined : sharedEvents.get(key);
      if (id === undefined) {
        id = nodes.length;
        nodes.push({
          signal: name,
          ...(trace.context.waveformBindings
            ? { waveformSignal: binding ?? null }
            : {}),
          ...(declaration ? { declaration } : {}),
          point,
          sources: [],
        });
        if (key !== undefined) sharedEvents.set(key, id);
      }
      const event = nodes[id];
      observe?.(event, origin);
      if (!event.waveformSignal && binding) event.waveformSignal = binding;
      if (!event.declaration && declaration) event.declaration = declaration;
      if (point.memorySources && event.point !== point) {
        const merged = [...(event.point.memorySources ?? [])];
        for (const load of point.memorySources)
          if (!merged.some(previous => isDeepStrictEqual(previous, load))) merged.push(load);
        event.point = { ...event.point, memorySources: merged };
      }
      if (point.recordedTaskTransfer && !event.point.recordedTaskTransfer)
        event.point = {
          ...event.point,
          recordedTaskTransfer: point.recordedTaskTransfer,
        };
      event.sources.push({ segment, node });
      if (
        point.recordedWordWriters ||
        point.recordedWordUnresolved ||
        point.recordedWordChanges
      )
        (event.recordedWordEvidence ??= []).push({
          segment,
          node,
          writers: point.recordedWordWriters,
          unresolved: point.recordedWordUnresolved,
          callbacks: point.recordedWordChanges,
        });
      return id;
    });
  });
  const links = new Map(
    walk.links.map(({ segment, gap, nextSegment }) => [
      segment + ":" + gap,
      nextSegment,
    ]),
  );
  const roots = (trace: ContinuationTrace) => {
    const graph = trace.context.temporalTrace;
    if (!graph?.nodes.length) return [];
    return (graph.rootNodes ?? [0]).filter(
      (id) => graph.nodes[id]?.signal === trace.root,
    );
  };
  for (const [segment, trace] of traces.entries()) {
    if (!trace) continue;
    const { context } = trace;
    const graph = context.temporalTrace;
    if (!graph) {
      reasons.add("missingTimeGraph");
      continue;
    }
    const names = temporalNames(context, trace.signals, trace.waveformSignals);
    const mapped = mappings[segment];
    graph.edges.forEach((edge, index) => {
      const source = mapped[edge.source];
      const target = mapped[edge.target];
      const relation = { ...edge, source, target, segment, edge: index };
      // A continuation can rediscover an entire upstream cone. Only shared
      // transition endpoints can repeat. Retain the contributing segments.
      if (nodes[source].sources.length > 1 && nodes[target].sources.length > 1) {
        const key = source + ":" + target;
        const matches = sharedEdges.get(key);
        const previous = matches?.find(item => sameRelation(item, segment, edge));
        if (previous) {
          (previous.additionalSources ??= []).push({
            segment, edge: index, assignment: edge.assignment, alsoAssignments: edge.alsoAssignments,
          });
          return;
        }
        if (matches) matches.push(relation);
        else sharedEdges.set(key, [relation]);
      }
      edges.push(relation);
    });
    let remainingBudget = Boolean(graph.gapsTruncated);
    let remainingStaticBudget = Boolean(graph.gapsTruncated);
    let remainingObservations = Boolean(graph.gapsTruncated);
    const gapOrigins = observe && signalOrigins(trace);
    for (const [gap, evidence] of graph.gaps.entries()) {
      const nextSegment = links.get(segment + ":" + gap);
      let source: number | undefined;
      const anchor =
        evidence.anchor === undefined ? undefined : mapped[evidence.anchor];
      let status: (typeof gaps)[number]["status"] = "unresolved";
      if (nextSegment !== undefined) {
        const next = traces[nextSegment];
        const requested = walk.segments[nextSegment - 1]?.request;
        status = nextSegment > walk.segments.length ? "pending" : "unmatched";
        if (
          next &&
          nextSegment !== segment &&
          !evidence.sampleOnly &&
          context.scale === next.context.scale &&
          context.provider.kind === next.context.provider.kind &&
          context.provider.sampling === next.context.provider.sampling &&
          context.provider.liveSessionId ===
            next.context.provider.liveSessionId &&
          (nextSegment === 0 ||
            (requested?.signal === evidence.continuation?.signal &&
              requested?.liveSessionId ===
                evidence.continuation?.liveSessionId))
        ) {
          const prior = evidence.continuation?.historyStart === "auto";
          const observation =
            prior &&
            next.context.observations.find(
              ({ signal }) => signal === next.root,
            );
          const compatible = roots(next).filter((index, order) => {
            const event = next.context.temporalTrace!.nodes[index];
            const expectedCallback =
              evidence.use?.evidence?.waitResumeCallbackOrdinal;
            if (
              event.sampleOnly ||
              event.executionOnly ||
              event.bit !== evidence.bit ||
              event.value === undefined ||
              (expectedCallback !== undefined &&
                event.valueChangeOrdinal !== expectedCallback)
            )
              return false;
            if (anchor !== undefined) {
              const continued = nodes[mappings[nextSegment][index]];
              const original = nodes[anchor];
              if (
                original.signal !== continued.signal ||
                (traceCallbackOrdinal(original.point) !== undefined &&
                  traceCallbackOrdinal(continued.point) !== undefined &&
                  traceCallbackOrdinal(original.point) !== traceCallbackOrdinal(continued.point)) ||
                (original.point.recordedWriter &&
                  continued.point.recordedWriter &&
                  original.point.recordedWriter.commitOrdinal !==
                    continued.point.recordedWriter.commitOrdinal)
              )
                return false;
            }
            if (!prior)
              return (
                event.tick === evidence.tick &&
                event.orderAtTick === evidence.orderAtTick &&
                Boolean(event.initialSample) ===
                  Boolean(evidence.initialSample) &&
                (evidence.value === undefined || event.value === evidence.value)
              );
            return (
              order === 0 &&
              evidence.historyCutoff !== undefined &&
              next.context.tick === evidence.historyCutoff &&
              BigInt(event.tick) <= BigInt(evidence.historyCutoff) &&
              event.value === evidence.value &&
              observation &&
              observation.status === "observed" &&
              !observation.historyTruncated &&
              observation.value === event.value &&
              observation.history.findLast(({ tick }) => tick === event.tick)
                ?.value === event.value &&
              observation.history.every(
                ({ tick, value }) =>
                  BigInt(tick) <= BigInt(event.tick) || value === event.value,
              )
            );
          });
          if (compatible.length === 1) {
            source = mappings[nextSegment][compatible[0]];
            status = "joined";
          }
        }
        if (status === "unmatched") reasons.add("unmatchedContinuation");
      }
      remainingBudget ||=
        status !== "joined" &&
        (evidence.reason === "nodeBudget" || evidence.reason === "edgeBudget");
      remainingStaticBudget ||=
        status !== "joined" && evidence.reason === "staticBudget";
      remainingObservations ||=
        status !== "joined" &&
        evidence.reason !== "nodeBudget" &&
        evidence.reason !== "edgeBudget" &&
        evidence.reason !== "staticBudget" &&
        evidence.reason !== "selectedContinuation";
      const item: TimeGraphGap = {
        segment,
        gap,
        evidence,
        nextSegment,
        source,
        anchor,
        status,
        signal: names.point(evidence),
        target: evidence.use && mapped[evidence.use.target],
      };
      // Only fold identical diagnostics for the same observed use. Pending
      // and joined records carry independent continuation identities.
      if (status === "unresolved" && !evidence.continuation && anchor === undefined &&
          evidence.use && item.target !== undefined && nodes[item.target].sources.length > 1) {
        const key = `${item.target}:${evidence.reason}:${evidence.tick}:${item.signal}`;
        const matches = sharedGaps.get(key);
        const assignment = evidence.use.assignment;
        const previous = matches?.find(candidate =>
          candidate.evidence.use && candidate.segment !== segment &&
          sameSite(candidate.segment, candidate.evidence.use.assignment, segment, assignment) &&
          sameGap(candidate, segment, evidence));
        if (previous) {
          observe?.(previous, gapOrigins?.get(evidence.signal));
          (previous.additionalSources ??= []).push({
            segment, gap, assignment,
            ...(evidence.staticDrivers && { staticDriverAssignments: evidence.staticDrivers.assignments }),
          });
          continue;
        }
        if (matches) matches.push(item);
        else sharedGaps.set(key, [item]);
      }
      if (status !== "joined") observe?.(item, gapOrigins?.get(evidence.signal));
      gaps.push(item);
    }
    for (const reason of graph.coverage.reasons) {
      if (reason === "traversalBudget" && !remainingBudget) continue;
      if (reason === "staticTraversalBudget" && !remainingStaticBudget)
        continue;
      if (reason === "missingObservations" && !remainingObservations) continue;
      reasons.add(reason);
    }
  }
  const gapSummary = summarizeTemporalGaps(gaps, nodes);
  const partial = reasons.size !== 0 || gaps.length !== gapSummary.joined;
  return {
    schemaVersion: 1 as const,
    scale: initial.context.scale,
    provider: initial.context.provider,
    roots: [
      ...new Set([
        ...roots(initial).map((id) => mappings[0][id]),
        ...gaps.flatMap((gap) =>
          gap.segment === 0 &&
          gap.target === undefined &&
          gap.anchor === undefined &&
          gap.status === "joined" &&
          gap.source !== undefined
            ? [gap.source]
            : [],
        ),
      ]),
    ],
    nodes,
    edges,
    gaps,
    feedbackEdges: temporalFeedback(nodes.length, edges, gaps),
    gapSummary,
    assignmentSources: traces.map((trace) => trace?.assignmentSources ?? null),
    coverage: {
      status: partial
        ? ("partial" as const)
        : ("resolvedWithinWindow" as const),
      reasons: [...reasons],
    },
  };
}

export function assignmentReference(segment: number, assignment: number) {
  return "S" + segment + "/A" + (assignment + 1);
}

export function temporalFeedbackReport(
  feedback: ReturnType<typeof temporalFeedback>,
  heading = "###",
) {
  if (!feedback?.length) return [];
  return [
    "",
    heading + " Feedback in the time graph",
    "",
    "The following links close directed paths in the retained evidence graph.",
    "",
    ...feedback.map(
      ({ source, target, edge, gap }) =>
        "- t" +
        source +
        " → t" +
        target +
        (edge === undefined ? " · Continuation gap " + gap : " · Edge " + edge),
    ),
    "",
  ];
}

export function wordWriteLabel(writer: RecordedWordWriter) {
  return (
    "Commit " +
    writer.commitOrdinal +
    (writer.targetRange
      ? " · Write " + selectionText(writer.targetRange)
      : "") +
    (writer.attemptedTargetRange
      ? " · Attempted " + selectionText(writer.attemptedTargetRange)
      : "") +
    (writer.contributingRanges?.length
      ? " · Contributes " +
        writer.contributingRanges
          .map((range) => selectionText(range))
          .join(", ")
      : "") +
    (writer.evaluation
      ? " · Evaluation " +
        writer.evaluation.ordinal +
        " @ " +
        writer.evaluation.tick +
        (writer.evaluation.value === undefined
          ? ""
          : " = " + writer.evaluation.value)
      : "")
  );
}

export function combinedTemporalMermaid(
  combined: ReturnType<typeof mergeTemporalContinuationGraph>,
) {
  return Array.from(combinedTemporalMermaidPages(combined));
}

export function* combinedTemporalMermaidPages(
  combined: ReturnType<typeof mergeTemporalContinuationGraph>,
) {
  const graph = createMermaidFlowchart({ root: "stroke-width:3px" });
  const roots = new Set(combined.roots);
  combined.nodes.forEach(
    ({ signal, point, sources, recordedWordEvidence }, id) => {
      const evaluation = point.recordedWriter?.evaluation;
      graph.node(
        "t" + id,
        signal +
          " @ " +
          point.tick +
          " = " +
          (point.loopIndex ? loopIndexLabel(point.loopIndex) : point.value ?? "unavailable") +
          (point.orderAtTick === undefined
            ? ""
            : " · change " + point.orderAtTick) +
          (point.loopIndex ? "" : point.enumConstant
            ? " · RTL enum constant"
            : point.packageParameter
              ? " · RTL package parameter"
              : point.elaboratedParameter
                ? " · elaborated parameter"
                : point.executionOnly && !point.sameValueWrite
                  ? " · execution log"
                  : point.operandEvaluationOrdinal !== undefined
                    ? (point.waitResumeSample
                        ? " · recorded wait resume · evaluation "
                        : point.branchEntrySample
                          ? " · captured branch entry · evaluation "
                          : " · captured operand · evaluation ") +
                      point.operandEvaluationOrdinal
                    : point.sampleOnly
                      ? point.beforeTick
                        ? " · before tick"
                        : " · sample"
                      : "") +
          (point.sameValueWrite ? " · recorded same-value write" : "") +
          (point.initialSample ? " · initial waveform sample" : "") +
          (point.unorderedMembers ? " · settled value, member order unknown" : "") +
          (point.recordedWriter
            ? " · commit " + point.recordedWriter.commitOrdinal
            : "") +
          (evaluation
            ? " · evaluated @ " +
              evaluation.tick +
              " order " +
              evaluation.ordinal
            : ""),
        { style: roots.has(id) ? "root" : undefined },
      );
      addTemporalExternalEvidence(graph, id, point);
      for (const assignment of point.initializationAssignments ?? []) {
        const initializer = "init" + id + "_" + assignment;
        graph.node(
          initializer,
          "Declaration initializer · RTL " +
            assignmentReference(sources[0].segment, assignment),
        );
        graph.edge(initializer, "t" + id, "candidate", true);
      }
      for (const [index, source] of (point.memorySources ?? []).entries()) {
        const image = "image" + id + "_" + index;
        graph.node(image, memorySourceLabel(source));
        graph.edge(image, "t" + id, "image comparison", true);
      }
      for (const evidence of recordedWordEvidence ?? []) {
        const prefix =
          "word" + id + "_" + evidence.segment + "_" + evidence.node;
        for (const [index, writer] of (evidence.writers ?? []).entries()) {
          const write = prefix + "_write" + index;
          graph.node(write, wordWriteLabel(writer));
          graph.edge(
            write,
            "t" + id,
            "RTL " + assignmentReference(evidence.segment, writer.assignment),
          );
          for (const [sample, label] of guardEntryLabels(
            writer.evaluation?.guardEntryValues,
            writer.evaluation?.guardEntryTicks,
            writer.evaluation?.guardEntryNextOrdinals,
          ).entries()) {
            const guard = write + "_guard" + sample;
            graph.node(guard, label);
            graph.edge(guard, write, "recorded branch entry");
          }
        }
        if (evidence.unresolved?.length) {
          const unresolved = prefix + "_unresolved";
          graph.node(
            unresolved,
            "S" +
              evidence.segment +
              " · Writer unresolved " +
              evidence.unresolved
                .map((range) => selectionText(range))
                .join(", "),
          );
          graph.edge(unresolved, "t" + id, "unverified bits", true);
        }
      }
    },
  );
  const relations = new Map<
    string,
    {
      source: number;
      target: number;
      label: string;
      feedback: boolean;
      references: Set<string>;
    }
  >();
  const feedback = new Set(combined.feedbackEdges?.map(({ edge }) => edge));
  const joinedFeedback = new Set(
    combined.feedbackEdges?.flatMap(({ gap, target }) =>
      gap === undefined ? [] : [gap + ":" + target],
    ),
  );
  for (const [index, edge] of combined.edges.entries()) {
    const label =
      temporalEdgeLabel(edge) +
      (edge.recordedCommitOrdinal === undefined
        ? ""
        : " · commit " + edge.recordedCommitOrdinal) +
      (feedback.has(index) ? " · feedback" : "");
    const key = JSON.stringify([edge.source, edge.target, label]);
    let relation = relations.get(key);
    if (!relation) {
      relation = {
        source: edge.source,
        target: edge.target,
        label,
        feedback: feedback.has(index),
        references: new Set(),
      };
      relations.set(key, relation);
    }
    for (const assignment of [edge.assignment, ...(edge.alsoAssignments ?? [])])
      relation.references.add(assignmentReference(edge.segment, assignment));
  }
  const referencesPerEdge = 8;
  for (const {
    source,
    target,
    label,
    feedback,
    references,
  } of relations.values()) {
    const assignments = [...references];
    for (
      let offset = 0;
      offset < assignments.length;
      offset += referencesPerEdge
    )
      graph.edge(
        "t" + source,
        "t" + target,
        label +
          " · RTL " +
          assignments.slice(offset, offset + referencesPerEdge).join(" "),
        feedback,
      );
  }
  yield* graph.takeCompletedPages();
  // Large timing walks can have millions of observation gaps. Bound the
  // producer's working set even when most gaps are joined continuations.
  for (const [id, gap] of combined.gaps.entries()) {
    if (id && id % 256 === 0) yield* graph.takeCompletedPages();
    const target = gap.target === undefined ? undefined : "t" + gap.target;
    const anchor = gap.anchor === undefined ? undefined : "t" + gap.anchor;
    const use = gap.evidence.use;
    const useLabel = use
      ? temporalGapUseLabel(use) +
        " · RTL " +
        assignmentReference(gap.segment, use.assignment)
      : undefined;
    if (gap.status === "joined" && gap.source !== undefined) {
      if (anchor && gap.source !== gap.anchor)
        graph.edge(
          "t" + gap.source,
          anchor,
          "same change · continued static trace" +
            (joinedFeedback.has(id + ":" + gap.anchor) ? " · feedback" : ""),
          true,
        );
      if (target && gap.source !== gap.target)
        graph.edge(
          "t" + gap.source,
          target,
          "continued " +
            (useLabel ?? "observation") +
            (gap.evidence.historyCutoff === undefined
              ? ""
              : combined.nodes[gap.source].point.initialSample
                ? " · initial sample"
                : " · earlier change") +
            (joinedFeedback.has(id + ":" + gap.target) ? " · feedback" : ""),
          true,
        );
      continue;
    }
    const node = "g" + id;
    graph.node(
      node,
      gap.signal +
        " @ " +
        gap.evidence.tick +
        " · " +
        temporalGapLabel(gap.evidence) +
        staticDriverLabel(gap.evidence, id => assignmentReference(gap.segment, id)) +
        (gap.status === "unmatched"
          ? " · transition unavailable"
          : gap.status === "pending"
            ? " · continuation pending"
            : ""),
    );
    if (target) graph.edge(node, target, useLabel, true);
    if (anchor) graph.edge(node, anchor, "static frontier", true);
    graph.releaseNode(node);
  }
  yield* graph.pages();
}

function continuationLabel(request: TemporalContinuation) {
  return (
    request.signal +
    " @ " +
    request.tick +
    (request.changeOrder === undefined
      ? ""
      : " · Change " + request.changeOrder) +
    (request.historyStart === "auto" ? " · Search earlier history" : "")
  );
}

export function continuationMermaidPages(
  root: TemporalContinuation,
  walk: ContinuationWalk,
) {
  const graph = createMermaidFlowchart({
    pending: "fill:#f4f4f4,color:#333,stroke:#888,stroke-dasharray:4 3",
    failed: "fill:#fff0f0,color:#722,stroke:#b55",
  });
  graph.node("part0", "Root · " + continuationLabel(root));
  for (const [index, segment] of walk.segments.entries()) {
    const number = index + 1;
    graph.node(
      "part" + number,
      "Continuation " +
        number +
        " · " +
        continuationLabel(segment.request) +
        ("error" in segment ? " · Query failed" : ""),
      { style: "error" in segment ? "failed" : undefined },
    );
  }
  for (const [index, request] of walk.remaining.entries()) {
    const number = walk.segments.length + index + 1;
    graph.node(
      "part" + number,
      "Pending " + number + " · " + continuationLabel(request),
      { style: "pending" },
    );
  }
  const linkCounts = new Map<string, number>();
  for (const { segment, nextSegment } of walk.links) {
    const key = segment + "/" + nextSegment;
    linkCounts.set(key, (linkCounts.get(key) ?? 0) + 1);
  }
  for (const [key, count] of linkCounts) {
    const [segment, nextSegment] = key.split("/");
    graph.edge(
      "part" + segment,
      "part" + nextSegment,
      count + (count === 1 ? " gap" : " gaps"),
      true,
    );
  }
  return graph.pages();
}

const inlineCode = (value: string) =>
  "`" + value.replace(/[`\r\n]/g, " ") + "`";

export function recordedTaskReport<
  Point extends Pick<
    ReturnType<typeof buildTemporalTrace>["nodes"][number],
    "recordedTaskTransfer"
  >,
>(
  nodes: readonly Point[],
  nameOf: (point: Point, index: number) => string,
  heading: string,
) {
  const tasks = nodes.flatMap((point, index) => {
    const task = point.recordedTaskTransfer;
    if (!task) return [];
    return [
      "- " +
        inlineCode(nameOf(point, index)) +
        " · input commit " +
        task.input.ordinal +
        " @ " +
        task.input.tick +
        " · " +
        inlineCode(task.input.source.file) +
        " L" +
        task.input.source.line +
        " · member write commit " +
        task.write.ordinal +
        " @ " +
        task.write.tick +
        " · " +
        inlineCode(task.write.source.file) +
        " L" +
        task.write.source.line,
      ...task.reads.map(
        (read) =>
          "  - " +
          inlineCode(read.operation + " = " + read.value) +
          " · evaluation " +
          read.ordinal +
          " @ " +
          read.tick +
          " · " +
          inlineCode(read.source.file) +
          " L" +
          read.source.line,
      ),
    ];
  });
  return tasks.length
    ? ["", heading + " Recorded task inputs from firmware reads", "", ...tasks]
    : [];
}

export function* continuationReportParts(
  walk: ContinuationWalk,
  overview: readonly string[],
  combined?: ReturnType<typeof mergeTemporalContinuationGraph>,
  initial?: ContinuationTrace,
  combinedPages?: Iterable<string>,
  link?: TraceSourceLink,
) {
  const code = (text: string) => "`" + text.replace(/[`\r\n]/g, " ") + "`";
  const site = link ?? ((location: Location) =>
    code(location.uri) + " L" + (location.range.start.line + 1));
  const section = (number: number) =>
    number === 0
      ? initial
        ? "[Root query](#root-query)"
        : "[Root query](#trace-continuations)"
      : number <= walk.segments.length
        ? "[Continuation " + number + "](#continuation-" + number + ")"
        : "[Pending " + number + "](#pending-" + number + ")";
  const lines = [
    "",
    "## Trace continuations",
    "",
    walk.segments.length + " queried · " + walk.remaining.length + " pending",
    ...(walk.stopReasons.length
      ? ["", "Stop reasons · " + walk.stopReasons.join(", ")]
      : []),
    "",
  ];
  const takeLines = () => {
    const text = lines.join("\n") + "\n";
    lines.length = 0;
    return text;
  };
  if (combined && (combined.nodes.length || combined.gaps.length)) {
    lines.push(
      "### Combined time graph",
      "",
      combined.nodes.length +
        " time nodes · " +
        combined.edges.length +
        " evidence edges · " +
        combined.gapSummary.joined +
        " linked continuations",
      ...(combined.coverage.reasons.length
        ? ["", "Coverage · " + combined.coverage.reasons.join(", ")]
        : []),
      ...(combined.gaps.length
        ? [
            "",
            "| Gap reason | Joined | Pending | Unmatched | Unresolved |",
            "| --- | ---: | ---: | ---: | ---: |",
            ...Object.entries(combined.gapSummary.byReason).map(
              ([reason, { joined, pending, unmatched, unresolved }]) =>
                "| " +
                temporalGapLabels[reason as TemporalGap["reason"]] +
                " | " +
                [joined, pending, unmatched, unresolved].join(" | ") +
                " |",
            ),
            ...(combined.coverage.reasons.includes("gapBudget")
              ? [
                  "",
                  "Counts cover the retained gaps. Some gaps exceeded the recording budget.",
                ]
              : []),
          ]
        : []),
      "",
    );
    const notes = timeZeroGapNotes(combined.gapSummary);
    if (notes.length) lines.push(...notes, "");
    const bindingIssues = Object.entries(combined.gapSummary.byBindingIssue);
    if (bindingIssues.length)
      lines.push(
        "| Waveform binding issue | Retained gaps |",
        "| --- | ---: |",
        ...bindingIssues.map(
          ([issue, count]) =>
            "| " +
            traceBindingIssueLabels[issue as TraceBindingIssue] +
            " | " +
            count +
            " |",
        ),
        "",
      );
    yield takeLines();
    yield* mermaidMarkdownParts(combinedPages ?? combinedTemporalMermaidPages(combined));
    yield "\n";
    for (const line of temporalFeedbackReport(combined.feedbackEdges, "####")) {
      lines.push(line);
      if (lines.length >= 256) yield takeLines();
    }
    lines.push(
      "",
      "#### RTL assignment source index",
      "",
      "`S0` is the root query, and `S1` onward are continuations. `A` numbers identify assignments within each segment, starting at 1.",
      "",
    );
    for (const [segment, sources] of combined.assignmentSources.entries()) {
      for (const [assignment, { kind, instance, location }] of Object.entries(
        sources ?? {},
      )) {
        lines.push(
          "- " +
            code(assignmentReference(segment, Number(assignment))) +
            " · " +
            kind +
            (instance ? " · " + code(instance) : "") +
            " · " +
            site(location) +
            ":" +
            (location.range.start.character + 1),
        );
        if (lines.length >= 256) yield takeLines();
      }
    }
    lines.push("");
    for (const line of recordedGuardReport(
      combined.nodes.map(({ point }) => point),
      (index) => combined.nodes[index].signal,
      "####",
    )) {
      lines.push(line);
      if (lines.length >= 256) yield takeLines();
    }
    let hasWordEvidence = false;
    for (const [index, event] of combined.nodes.entries()) {
      for (const evidence of event.recordedWordEvidence ?? []) {
        if (!hasWordEvidence) lines.push("#### Recorded packed word evidence", "");
        hasWordEvidence = true;
        lines.push(
          "- " +
            code("t" + index) +
            " · " +
            code(event.signal) +
            " @ " +
            event.point.tick +
            " · S" +
            evidence.segment,
        );
        for (const writer of evidence.writers ?? [])
          lines.push(
            "  - " +
              code(assignmentReference(evidence.segment, writer.assignment)) +
              " · " +
              inlineCode(wordWriteLabel(writer)),
          );
        if (evidence.unresolved?.length)
          lines.push(
            "  - Writer unresolved " +
              evidence.unresolved
                .map((range) => code(selectionText(range)))
                .join(", "),
          );
        for (const callback of evidence.callbacks ?? [])
          lines.push(
            "  - Callback " + callback.ordinal + " · " + code(callback.value),
          );
        if (lines.length >= 256) yield takeLines();
      }
    }
    if (hasWordEvidence) lines.push("");
  }
  if (lines.length) yield takeLines();
  yield* mermaidMarkdownParts(overview);
  yield "\n\n";
  if (walk.links.length) {
    lines.push("### Links from time graph gaps", "");
    for (const { segment, gap, nextSegment } of walk.links) {
      lines.push(
        "- " +
          section(segment) +
          " · gap " +
          (gap + 1) +
          " → " +
          section(nextSegment),
      );
      if (lines.length >= 256) yield takeLines();
    }
    if (lines.length) yield takeLines();
  }
  const addTrace = ({
    context,
    signals,
    assignmentSources,
    waveformSignals,
  }: ContinuationTrace) => {
    const graph = context.temporalTrace;
    if (!graph) {
      lines.push("", "Time graph unavailable.");
      return;
    }
    lines.push(
      "",
      "Tick unit " +
        context.scale +
        " · " +
        graph.nodes.length +
        " time nodes · " +
        graph.edges.length +
        " edges · " +
        graph.gaps.length +
        " gaps",
    );
    if (graph.coverage.reasons.length)
      lines.push("", "Coverage · " + graph.coverage.reasons.join(", "));
    lines.push(
      "",
      mermaidMarkdown(
        temporalMermaidPages(
          graph,
          context,
          undefined,
          signals,
          waveformSignals,
        ),
      ),
    );
    const names = temporalNames(context, signals, waveformSignals);
    lines.push(
      ...recordedTaskReport(
        graph.nodes,
        ({ signal }) => names.get(signal) ?? "Signal " + signal,
        "####",
      ),
    );
    const sources = Object.entries(assignmentSources);
    if (sources.length) lines.push("", "RTL assignment locations", "");
    for (const [assignment, { location, kind }] of sources)
      lines.push(
        "- RTL assignment " +
          (Number(assignment) + 1) +
          " · " +
          kind +
          " · " +
          site(location) +
          ":" +
          (location.range.start.character + 1),
      );
  };
  if (initial) {
    lines.push("", "### Root query", "");
    addTrace(initial);
    yield takeLines();
  }
  for (const [index, segment] of walk.segments.entries()) {
    lines.push(
      "",
      "### Continuation " + (index + 1),
      "",
      code(continuationLabel(segment.request)),
    );
    if ("error" in segment)
      lines.push("", "Query failed · " + code(segment.error));
    else addTrace(segment.trace);
    yield takeLines();
  }
  for (const [index, request] of walk.remaining.entries()) {
    const number = walk.segments.length + index + 1;
    yield `\n### Pending ${number}\n\n${code(continuationLabel(request))}\n`;
  }
}

export function continuationReport(...args: Parameters<typeof continuationReportParts>) {
  return Array.from(continuationReportParts(...args)).join("");
}

export function continuationLink(report: string, heading: "Trace continuations" | "Static trace continuations") {
  const anchor = heading.toLowerCase().replaceAll(" ", "-");
  return report.replace("\n\n", "\n\n[" + heading + "](#" + anchor + ")\n\n");
}

export function appendContinuationReport(report: string, appendix?: string) {
  if (!appendix) return report;
  const heading = appendix
    .trimStart()
    .startsWith("## Static trace continuations")
    ? "Static trace continuations"
    : "Trace continuations";
  return continuationLink(report, heading) + appendix;
}

export function observationReport(
  evidence: TraceObservations & {
    assignmentCandidates?: ReturnType<typeof traceAssignmentCandidates>;
    cursorWriters?: ReturnType<typeof traceCursorWriters>;
    temporalTrace?: ReturnType<typeof buildTemporalTrace>;
    selectedTransition?: {
      signal: number;
      tick: string;
      value?: string;
      orderAtTick: number;
    };
    sourceMatch?: "matched" | "mismatched" | "unverified";
    sourceVerification?: {
      mismatches: string[];
      limitations: string[];
      vcsPli?: import("./rtl-build-verification").VcsPliVerification[];
    };
  },
  trace?: VideTrace,
  link?: TraceSourceLink,
) {
  const lines = [
    "",
    "## Waveform observations",
    "",
    "Window " +
      evidence.historyStart +
      "–" +
      evidence.historyEnd +
      " ticks · Tick unit " +
      evidence.scale,
    "",
  ];
  if (evidence.historyEnd !== evidence.tick) {
    lines.push("Cursor values sampled at tick " + evidence.tick, "");
  }
  if (evidence.selectedTransition) {
    const { tick, orderAtTick, value } = evidence.selectedTransition;
    lines.push(
      "Selected change " +
        orderAtTick +
        " @ " +
        tick +
        " · " +
        (value ?? "unavailable"),
      "",
    );
  }
  if (evidence.automaticSearchLimited)
    lines.push(
      "The automatic history search reached its limit. Earlier transitions may be missing.",
      "",
    );
  if (evidence.sourceMatch) {
    const clean = (value: string) => value.replace(/[\x60\r\n]/g, " ");
    lines.push("Build and RTL source identity · " + evidence.sourceMatch, "");
    for (const mismatch of evidence.sourceVerification?.mismatches ?? [])
      lines.push("- Build difference · `" + clean(mismatch) + "`");
    for (const limitation of evidence.sourceVerification?.limitations ?? [])
      lines.push("- Verification gap · `" + clean(limitation) + "`");
    const pli = evidence.sourceVerification?.vcsPli;
    if (pli?.length) {
      lines.push("", "## VCS PLI inputs recorded for this run", "");
      for (const { table, library, calls } of pli) {
        lines.push("- Table `" + clean(table.path) + "` · " + table.identity);
        if (library)
          lines.push(
            "  - Library `" + clean(library.path) + "` · " + library.identity,
          );
        if (calls?.length)
          lines.push(
            "  - Registered entries in recorded table · " +
              calls.map((call) => "`" + clean(call) + "`").join(", "),
          );
      }
    }
  }
  if (evidence.runtimeInputs?.length || evidence.runtimeMismatches?.length) {
    const clean = (value: string) => value.replace(/[\x60\r\n]/g, " ");
    lines.push(
      "",
      "## Testbench run inputs",
      "",
      evidence.runtimeInputSource === "liveLaunch"
        ? "Inputs from the active simulation launch. Execution of these call sites requires separate evidence."
        : evidence.runtimeInputs?.length
          ? "Inputs from the waveform's run manifest. Execution of these call sites requires separate evidence."
          : "The online launch differs from the waveform's run manifest.",
      "",
    );
    for (const mismatch of evidence.runtimeMismatches ?? [])
      lines.push("- Reference run difference · `" + clean(mismatch) + "`");
    for (const input of evidence.runtimeInputs ?? []) {
      lines.push(
        "- `" +
          clean(runtimeInputLabel(input)) +
          "` · " +
          (link?.(input.location) ?? clean(sourceLocation(input.location))),
      );
      if (input.file)
        lines.push(
          "  - File `" +
            clean(input.file.path) +
            "`" +
            (input.file.sha256 ? " · SHA-256 `" + input.file.sha256 + "`" : ""),
        );
      if (input.filenameSource)
        lines.push(
          "  - Filename from `$value$plusargs` · " +
          (link?.(input.filenameSource.location) ??
            clean(sourceLocation(input.filenameSource.location))),
        );
      if (input.memory) {
        for (const word of input.memory.words) {
          const location = input.file?.identity === "matched" && memoryWordLocation(input.file.path, word);
          lines.push(
            "  - " + clean(memoryWordLabel(input.memory, word)) +
            (location && link ? " · " + link(location) : "") +
            (word.bits ? " · file `" + word.bits + "`" : "") +
            (word.observedBits ? " · tick 0 `" + word.observedBits + "`" : ""),
          );
          if (word.callbacks?.length)
            lines.push("    - Tick 0 callbacks · " + word.callbacks
              .map(({ ordinal, value }) => `#${ordinal} \`${value}\``).join(" → "));
        }
        if (input.memory.limited) lines.push("  - Additional image words omitted.");
      }
    }
    lines.push("");
  }
  for (const signal of evidence.observations) {
    const name = signal.waveformSignal.replace(/[\x60\r\n]/g, " ");
    lines.push("- `" + name + "` · " + (signal.value ?? signal.status));
    if (signal.initial)
      lines.push(
        "  - Prior sample at " +
          signal.initial.tick +
          " · " +
          signal.initial.value,
      );
    if (signal.historyLimitedToTransition)
      lines.push("  - The retained samples cover the selected bit transition.");
    for (const sample of signal.history)
      lines.push("  - Tick " + sample.tick + " · " + sample.value);
  }
  lines.push("", mermaidMarkdown(observationMermaidPages(evidence)));
  const temporal = evidence.temporalTrace;
  if (temporal && (temporal.nodes.length || temporal.gaps.length)) {
    lines.push("", "## Time graph evidence");
    if (temporal.coverage?.reasons.length)
      lines.push(
        "",
        "Partial time graph · " + temporal.coverage.reasons.join(", "),
      );
    for (const page of temporalMermaidPages(
      temporal,
      evidence,
      undefined,
      trace?.signals,
    ))
      lines.push("", "```mermaid", page, "```");
    lines.push(...temporalFeedbackReport(temporal.feedbackEdges));
    const names = temporalNames(evidence, trace?.signals);
    const loops = temporal.nodes.filter(point => point.loopIndex);
    if (loops.length) {
      lines.push("", "## Loop index candidates", "",
        "The selected memory word or lane constrains these iterations. Execution still requires a recorded write.", "");
      for (const { signal, loopIndex, tick } of loops) {
        if (!loopIndex) continue;
        lines.push(
          "- " + inlineCode(names.get(signal) ?? "Signal " + signal) +
          " · Tick " + tick + " · " + loopIndexLabel(loopIndex) +
          (loopIndex.writeBits ? " · RHS " + inlineCode(loopIndex.writeBits) : ""),
        );
      }
    }
    if (temporal.frontier.length)
      lines.push(
        "",
        "Trace budget reached for " + temporal.frontier.length + " signals.",
      );
    const sameValueWrites = temporal.nodes.flatMap((point) =>
      point.sameValueWrite && point.recordedWriter
        ? [
            "- " +
              inlineCode(names.point(point)) +
              " · Tick " +
              point.tick +
              " · Commit " +
              point.recordedWriter.commitOrdinal,
          ]
        : [],
    );
    if (sameValueWrites.length)
      lines.push("", "### Recorded same-value writes", "", ...sameValueWrites);
    const components = temporal.nodes.flatMap((point) =>
      point.compatibleModportComponent
        ? [
            "- " +
              inlineCode(names.point(point)) +
              " · Tick " +
              point.tick +
              " · Callback " +
              point.compatibleModportComponent.ordinal +
              " · Component " +
              inlineCode(
                selectionText(point.compatibleModportComponent.range),
              ) +
              (point.compatibleModportComponent.evaluationOrdinal === undefined
                ? ""
                : " · Evaluation " +
                  point.compatibleModportComponent.evaluationOrdinal),
          ]
        : [],
    );
    if (components.length)
      lines.push(
        "",
        "### Modport components compatible with recorded changes",
        "",
        ...components,
      );
    const combinations = temporal.nodes.flatMap((point) =>
      point.recordedRhsCombinations?.length && point.recordedWriter?.evaluation
        ? [
            "- " +
              inlineCode(names.get(point.signal) ?? "Signal " + point.signal) +
              " · Evaluation " +
              point.recordedWriter.evaluation.ordinal +
              " · Tick " +
              point.recordedWriter.evaluation.tick,
            ...point.recordedRhsCombinations.map(
              (samples) =>
                "  - " +
                samples
                  .map(({ signal, bits }) =>
                    inlineCode(
                      (names.get(signal) ?? "Signal " + signal) + "=" + bits,
                    ),
                  )
                  .join(", "),
            ),
          ]
        : [],
    );
    if (combinations.length)
      lines.push(
        "",
        "## Observed sample combinations compatible with recorded RHS",
        "",
        ...combinations,
      );
    const external = temporal.nodes.flatMap((point, index) =>
      (point.recordedWriter?.evaluation?.externalSteps ?? []).map(
        ({ operation, source, value }) =>
          "- Time graph node " +
          index +
          " · " +
          operation.replace(/[\\*_\x60#[\]<>|]/g, "\\$&") +
          (value === undefined ? "" : " = " + value) +
          " · " +
          source.file
            .replace(/[\\*_\x60#[\]<>|]/g, "\\$&")
            .replace(/[\r\n]/g, " ") +
          " L" +
          source.line +
          " · Source " +
          source.identity,
      ),
    );
    if (external.length)
      lines.push("", "## Recorded external execution", "", ...external);
    lines.push(
      ...recordedTaskReport(
        temporal.nodes,
        ({ signal }) => names.get(signal) ?? "Signal " + signal,
        "##",
      ),
    );
    lines.push(
      ...recordedGuardReport(
        temporal.nodes,
        (_index, signal) => names.get(signal) ?? "Signal " + signal,
        "##",
      ),
    );
    const waitCauses = temporal.edges.flatMap((edge) => {
      if (!edge.waitResumeCause) return [];
      const source = temporal.nodes[edge.source];
      const target = temporal.nodes[edge.target];
      const sourceName = inlineCode(
        names.get(source.signal) ?? "Signal " + source.signal,
      );
      const targetName = inlineCode(
        names.get(target.signal) ?? "Signal " + target.signal,
      );
      return [
        "- " +
          sourceName +
          " became " +
          inlineCode(source.value ?? "") +
          " at tick " +
          source.tick +
          (edge.waitResumeCause === "orderedCallbacks"
            ? " (recorded callback " + edge.waitResumeCallbackOrdinal + ")"
            : "") +
          " and enabled the wait leading to " +
          targetName +
          " at tick " +
          target.tick +
          ".",
      ];
    });
    if (waitCauses.length)
      lines.push(
        "",
        "## Observed changes that enabled a wait",
        "",
        ...new Set(waitCauses),
      );
    if (temporal.wordReads?.length) {
      lines.push("", "## Array read candidates", "");
      for (const read of temporal.wordReads) {
        const target = temporal.nodes[read.target];
        const destination = names.point(target);
        const array = names.get(read.signal) ?? "Signal " + read.signal;
        const comparison = read.match === true ? "matches the full output word"
          : read.match === false ? "excluded by the full output word" : "full word comparison unavailable";
        lines.push(
          `- Tick ${read.tick} · ${inlineCode(array + "[" + read.index + "]")} → ${inlineCode(destination)} · ` +
          comparison + (read.timing ? " · same-tick address order unknown" : ""),
        );
      }
    }
    const wordsWritten = temporal.nodes.filter(
      ({ recordedWordWriters }) => recordedWordWriters,
    );
    if (wordsWritten.length) {
      lines.push("", "## Recorded writes that form an array word", "");
      for (const point of wordsWritten) {
        lines.push(
          "- " +
            inlineCode(names.get(point.signal) ?? "Signal " + point.signal) +
            " · Tick " +
            point.tick +
            " · " +
            inlineCode(point.value ?? ""),
        );
        for (const writer of point.recordedWordWriters ?? []) {
          const source = trace?.assignments[writer.assignment]?.location;
          lines.push(
            "  - " +
              inlineCode(selectionText(writer.targetRange)) +
              " · Commit " +
              writer.commitOrdinal +
              (writer.contributingRanges
                ? " · Contributes " +
                  writer.contributingRanges
                    .map((range) => inlineCode(selectionText(range)))
                    .join(", ")
                : "") +
              (writer.evaluation
                ? " · Evaluation " +
                  writer.evaluation.ordinal +
                  " @ " +
                  writer.evaluation.tick +
                  " · " +
                  inlineCode(writer.evaluation.value ?? "")
                : "") +
              " · RTL assignment " +
              (writer.assignment + 1) +
              (source
                ? " · " +
                  (link?.(source) ?? inlineCode(source.uri) + " L" + (source.range.start.line + 1))
                : ""),
          );
          for (const [name, value] of Object.entries(
            writer.evaluation?.operandValues ?? {},
          ))
            lines.push(
              "    - Recorded operand " + inlineCode(name + " = " + value),
            );
          for (const label of guardEntryLabels(
            writer.evaluation?.guardEntryValues,
            writer.evaluation?.guardEntryTicks,
            writer.evaluation?.guardEntryNextOrdinals,
          ))
            lines.push("    - Branch entry · " + inlineCode(label));
        }
        if (point.recordedWordUnresolved?.length)
          lines.push(
            "  - Writer unresolved " +
              point.recordedWordUnresolved
                .map((range) => inlineCode(selectionText(range)))
                .join(", "),
          );
      }
    }
    const wordChanges = new Map(
      temporal.nodes.flatMap((point) =>
        point.recordedWordChanges
          ? [[point.signal + ":" + point.tick, point] as const]
          : [],
      ),
    );
    if (wordChanges.size) {
      lines.push("", "## Same-tick array word callbacks", "");
      for (const point of wordChanges.values()) {
        lines.push(
          "- " +
            inlineCode(names.get(point.signal) ?? "Signal " + point.signal) +
            " · Tick " +
            point.tick,
        );
        for (const { ordinal, value } of point.recordedWordChanges ?? [])
          lines.push("  - Callback " + ordinal + " · " + inlineCode(value));
      }
    }
  }
  if (temporal?.gaps.length) {
    lines.push("", "## Unavailable transition evidence", "");
    const names = temporalNames(evidence, trace?.signals);
    const name = (signal: number, bit?: number) => mermaidLabel(names.point({ signal, bit }));
    for (const gap of temporal.gaps) {
      const { signal, bit, tick, use, continuation } = gap;
      const target = use && temporal.nodes[use.target];
      const assignment = use && trace?.assignments[use.assignment];
      lines.push(
        "- " +
          (gap.coordinate ? mermaidLabel(gap.coordinate) : name(signal, bit)) +
          " @ " +
          tick +
          " · " +
          temporalGapLabel(gap) +
          (target
            ? " · " +
              temporalGapUseLabel(use) +
              " input to " +
              name(target.signal, target.bit) +
              " @ " +
              target.tick
            : "") +
          (assignment
            ? " · " + (link?.(assignment.location) ?? mermaidLabel(sourceLocation(assignment.location)))
            : "") +
          (gap.declaration
            ? " · Declared at " + (link?.(gap.declaration) ?? mermaidLabel(sourceLocation(gap.declaration)))
            : "") +
          staticDriverLabel(gap, id => {
            const site = trace?.assignments[id]?.location;
            return site ? link?.(site) ?? mermaidLabel(sourceLocation(site)) : "A" + (id + 1);
          }) +
          (continuation
            ? " · Continue from `" +
              continuation.signal.replace(/[\x60\r\n]/g, " ") +
              "` @ " +
              continuation.tick +
              (continuation.changeOrder === undefined
                ? ""
                : " · Change " + continuation.changeOrder) +
              (continuation.historyStart === "auto"
                ? " · Search earlier history"
                : "")
            : ""),
      );
    }
    if (temporal.gapsTruncated)
      lines.push(
        "- Additional individual gaps were omitted. The signal summary includes them.",
      );
  }
  const result = evidence.assignmentCandidates;
  if (evidence.cursorWriters) {
    const { tick, value, candidateStatus, candidates } = evidence.cursorWriters;
    const status = cursorWriterExplanation[candidateStatus];
    lines.push(
      "",
      "## Unchanged cursor sample",
      "",
      "Tick " + tick + " · Value " + value,
      status,
      "",
      ...candidates.map(
        (candidate) =>
          "- " + (link ?? sourceLocation)(candidate.location) + " · " + candidate.status,
      ),
    );
  }
  if (result && result.status !== "noObservedChange") {
    lines.push(
      "",
      result.status === "initialSample"
        ? "## Candidate assignments for the initial waveform sample"
        : "## Candidate assignments for the observed change",
      "",
      "Tick " + result.change.tick + " · Value " + result.change.value,
      "",
    );
    if (result.change.unorderedMembers)
      lines.push(temporalGapLabels.unprovenMemberOrder, "");
    if (result.changesAtTick)
      lines.push(
        "The waveform records " +
          result.changesAtTick.map(({ value }) => value).join(" → ") +
          " at this tick. The order is specific to the observed signal. Assignment timing is unresolved.",
        "",
      );
    for (const candidate of result.candidates) {
      const commits =
        temporal?.nodes.flatMap(({ tick, recordedWriter }) =>
          tick === result.change.tick &&
          recordedWriter?.assignment === candidate.assignment
            ? [recordedWriter.commitOrdinal]
            : [],
        ) ?? [];
      const index = candidate.targetIndex;
      const indexExcluded =
        index?.status === "outOfRange" ||
        index?.status === "differentBit" ||
        candidate.targetElement?.status === "differentElement";
      const label =
        candidate.status === "consistentWithObservations"
          ? candidate.initialSchedule
            ? "Initial schedule and value consistent with the observations"
            : "Trigger and guards consistent with the observations"
          : candidate.status === "contradictedByObservations"
            ? candidate.initializationOutsideStart
              ? "The declaration initializes only at simulation start"
              : candidate.initialSchedule?.match === false
                ? "The initial block schedules this write at another tick"
                : indexExcluded
                  ? "The target index excludes this write"
                  : "Trigger or guard contradicted by the observations"
            : "Possible assignment";
      lines.push(
        "- " +
          label +
          " · " +
          (link ?? sourceLocation)(candidate.location) +
          (commits.length
            ? " · Recorded writer at commit " + commits.join(", ")
            : ""),
      );
      if (candidate.initialSchedule)
        lines.push("  - Scheduled tick " + candidate.initialSchedule.tick);
      if (index)
        lines.push(
          "  - Target index " +
            (index.index ?? "unresolved") +
            " · " +
            index.status +
            (index.status === "selected" && index.layout === "flattenedObserved"
              ? " · Cross-row write consistent with waveform"
              : ""),
        );
      if (candidate.targetElement)
        lines.push(
          "  - Array word index " +
            (candidate.targetElement.index ?? "unresolved") +
            " · " +
            candidate.targetElement.status,
        );
      if (candidate.value) {
        const target = candidate.value.targetRange?.join(":");
        lines.push(
          "  - Assignment value " +
            candidate.value.expected +
            (target ? " · Target [" + target + "]" : "") +
            " · Observed " +
            candidate.value.observed +
            " · " +
            (candidate.value.match ? "matched" : "different"),
        );
        const inputNames = candidate.value.inputs.map(
          (signal) =>
            evidence.observations.find((item) => item.signal === signal)
              ?.waveformSignal ?? "Unmapped signal",
        );
        if (inputNames.length)
          lines.push(
            "  - RHS inputs used · " + inputNames.map(mermaidLabel).join(", "),
          );
      }
      for (const { signal, values } of candidate.rhsSamples ?? []) {
        const name = evidence.observations.find(
          (item) => item.signal === signal,
        )?.waveformSignal;
        lines.push(
          "  - RHS sample comparison for " +
            mermaidLabel(name ?? "Signal " + signal) +
            " · " +
            values
              .map(
                ({ bits, match }) =>
                  bits + (match ? " compatible" : " differs"),
              )
              .join(", "),
        );
      }
      for (const trigger of candidate.triggers) {
        const name =
          evidence.observations.find(({ signal }) => trigger.signal === signal)
            ?.waveformSignal ?? "Unmapped signal";
        lines.push(
          "  - Trigger " +
            mermaidLabel(name) +
            " · " +
            (trigger.edge ?? "event") +
            " · " +
            (trigger.match == null
              ? "unknown"
              : trigger.match
                ? "matched"
                : "no matching event") +
            (trigger.multipleSamplesAtTick
              ? " · multiple recorded samples at this tick"
              : ""),
        );
      }
      for (const guard of candidate.guards) {
        lines.push(
          "  - Guard " +
            (link ?? sourceLocation)(guard.location) +
            " · " +
            (guard.expected ? "then" : "else") +
            " · " +
            (guard.value ?? "unknown") +
            (guard.iteration ? " · " + loopIndexLabel(guard.iteration) : ""),
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}

export function traceReport(
  trace: VideTrace,
  direction: TraceDirection,
  signal?: string,
  feedback = traceFeedback(trace),
  coverage = staticTraceCoverage(trace),
  link?: TraceSourceLink,
) {
  const names = new Map(
    trace.signals.map(signal => [
      signal.id,
      [signal.instance, traceSignalName(signal)].filter(Boolean).join("."),
    ]),
  );
  const safe = (value: string) =>
    value.replace(/[\\\x60*_[\]<>|#]/g, "\\$&").replace(/[\r\n]/g, " ");
  const site = link ?? ((location: Location) => safe(sourceLocation(location)));
  const root = safe(signal ?? names.get(trace.root) ?? "Signal");
  const parameters = new Map(
    trace.signals.flatMap(({ id, parameterValue, instanceParameterValue }) => {
      const value = parameterValue ?? instanceParameterValue;
      return value ? [[id, value] as const] : [];
    }),
  );
  const instanceParameters = new Set(
    trace.signals
      .filter(({ instanceParameter }) => instanceParameter)
      .map(({ id }) => id),
  );
  const enumValues = new Map(
    trace.signals.flatMap(({ id, enumValue }) =>
      enumValue ? [[id, enumValue.bits] as const] : [],
    ),
  );
  const unavailableEnums = new Set(
    trace.signals
      .filter(({ enumValueUnavailable }) => enumValueUnavailable)
      .map(({ id }) => id),
  );
  const packageParameters = new Map(
    trace.signals.map(
      ({ id, packageParameterValue, packageParameterValueUnavailable }) =>
        [
          id,
          packageParameterValue ??
            (packageParameterValueUnavailable ? "unavailable" : undefined),
        ] as const,
    ),
  );
  const lines = [
    "# RTL trace of " + root,
    "",
    "Direction " +
      direction +
      " · Scope " +
      trace.scope +
      " · Revision " +
      trace.revision,
    "",
    ...(trace.signals.some(item => item.id === trace.root && item.declarationOnly)
      ? ["The root is an RTL declaration without a recorded waveform value.", ""] : []),
    mermaidMarkdown(traceMermaidPages(trace, feedback)),
    "",
    ...trace.signals.flatMap(({ id, vcsVariable }) => {
      if (!vcsVariable?.outerRange || !vcsVariable.kdbRange) return [];
      return [`- ${safe(names.get(id)!)} · VCS VPI \`[${vcsVariable.outerRange.join(":")}]\` · KDB \`[${vcsVariable.kdbRange.join(":")}]\``, ""];
    }),
    "## Assignments",
    "",
  ];
  if (trace.simulationProject) {
    const project = trace.simulationProject;
    const compilation = trace.compilation;
    lines.splice(
      4,
      0,
      "filelist" in project
        ? (project.vcsRebuild
            ? "VCS rebuild metadata "
            : "Simulation filelist ") + safe(project.filelist)
        : "videManifest" in project
          ? "VIDE project manifest " + safe(project.videManifest)
          : "Simulation build manifest " + safe(project.buildManifest),
      "Simulator directory " + safe(project.workingDirectory),
      ...(compilation?.inputIssues?.length
        ? [
            `Compilation input issues (${compilation.inputIssueCount ?? compilation.inputIssues.length})`,
            ...compilation.inputIssues.map(issue => "- " + safe(issue)),
          ]
        : []),
      ...(compilation?.topModules.length
        ? ["- Top modules " + compilation.topModules.map(safe).join(", ")]
        : []),
      ...(compilation?.parameterOverrides?.length
        ? [
            "- Parameter overrides " +
              compilation.parameterOverrides.map(safe).join(", "),
          ]
        : []),
      ...(compilation?.defaultTimescale
        ? ["- Default RTL timescale " + safe(compilation.defaultTimescale)]
        : []),
      ...(compilation?.defines.length
        ? ["- Defines " + compilation.defines.map(safe).join(", ")]
        : []),
      ...(compilation?.includeDirs.length
        ? [
            "- Include directories " +
              compilation.includeDirs.map(safe).join(", "),
          ]
        : []),
      ...(project.libraryMaps ?? []).map(
        (file) => "- Library map " + safe(file),
      ),
      ...(project.vcsPli ?? []).map(
        ({ table, library }) =>
          "- VCS PLI table " +
          safe(table) +
          (library ? " · " + safe(library) : ""),
      ),
      ...(compilation?.compilationUnits ?? []).flatMap((unit, index) => {
        const options = compilation?.compilationUnitOptions?.[index];
        return [
          "- Compilation unit " +
            (index + 1) +
            " · " +
            unit.map(safe).join(", "),
          ...(options?.defines.length
            ? ["  - Defines " + options.defines.map(safe).join(", ")]
            : []),
          ...(options?.includeDirs.length
            ? [
                "  - Include directories " +
                  options.includeDirs.map(safe).join(", "),
              ]
            : []),
        ];
      }),
      ...(project.resolvedLibraryFiles
        ? [
            (project.resolvedLibraryFiles.kind === "kdb"
              ? "Library lookup from VCS KDB "
              : "Library lookup from Verilator elaboration ") +
              safe(project.resolvedLibraryFiles.design),
            ...project.resolvedLibraryFiles.files.map(
              (file) => "- Resolved library " + safe(file),
            ),
          ]
        : []),
      ...(compilation?.libraryFiles ?? []).map(
        (uri) => "- Source library " + safe(uri),
      ),
      ...(compilation?.sourceLibraries ?? []).map(
        ({ path, name }) => "- Library " + safe(name) + " · " + safe(path),
      ),
      ...project.limitations.map(
        (item) => "- Unmapped compilation input " + safe(item),
      ),
      "",
    );
  }
  for (const assignment of trace.assignments) {
    const port = assignment.port;
    const from = portSourceSelection(port);
    const to = selectionText(
      port?.toRange ?? assignment.targetRange,
      port?.toBit,
    );
    const targetLabel = assignment.writtenBits
      ? "[" + assignment.writtenBits.join(", ") + "]"
      : to || (assignment.targetIndex ? "[index]" : "");
    const targets = assignment.targets
      .map((target) => safe((names.get(target) ?? "?") + targetLabel))
      .join(", ");
    lines.push(
      "- **" +
        targets +
        "** · " +
        (port?.modportAlias ? "modport alias" : safe(traceAssignmentLabel(assignment))) +
        " · " +
        site(assignment.location),
    );
    if (assignment.process)
      lines.push("  - Process " + site(assignment.process));
    if (assignment.primitive) {
      const { bidirectional, delayed, output, switchDelayFs } = assignment.primitive;
      const role = bidirectional ? "Bidirectional terminal" : "Output terminal";
      const times = assignment.continuousDelayFs?.map(formatFemtoseconds);
      const delay = switchDelayFs
        ? ` · turn on ${formatFemtoseconds(switchDelayFs[0])} · turn off ${formatFemtoseconds(switchDelayFs[1])}`
        : times ? ` · rise ${times[0]} · fall ${times[1]} · turn off ${times[2]}`
        : delayed ? " · declared delay" : "";
      lines.push(`  - ${role} ${output + 1}${delay}. ` +
        "The connection is static. Use recorded driver samples to check conduction and strength.");
    }
    if (assignment.initialOffsetFs)
      lines.push("  - Initial block schedule +" + formatFemtoseconds(assignment.initialOffsetFs) + " from simulation start");
    if (assignment.macroOperator)
      lines.push(
        "  - Operator defined in " + safe(assignment.macroOperator.name) + " at " +
          site(assignment.macroOperator.source),
      );
    if (assignment.instance)
      lines.push("  - Assignment instance " + safe(assignment.instance));
    if (assignment.overlappingModportWrite)
      lines.push(
        "  - A component of the same modport assignment also writes to this range. The waveform or an execution record can provide evidence of the write order.",
      );
    if (assignment.generateIndices)
      lines.push(
        "  - Generate indices " +
          Object.entries(assignment.generateIndices)
            .map(([name, index]) => safe(name + " = " + index))
            .join(", "),
      );
    if (port?.indexSignal !== undefined)
      lines.push("  - Port index " + safe(names.get(port.indexSignal) ?? "?"));
    if (port?.indexSignals?.length)
      lines.push(
        "  - Port index operands " +
          port.indexSignals.map((id) => safe(names.get(id) ?? "?")).join(", "),
      );
    if (port?.expression && assignment.value)
      lines.push(
        (port.modportAlias ? "  - Alias mapping " : "  - Port expression ") +
          safe(portExpression(assignment.value, names)),
      );
    if (port?.conversion) {
      const { fromWidth, toWidth, twoState } = port.conversion;
      lines.push(
        "  - Port conversion " +
          fromWidth +
          " → " +
          toWidth +
          " bits" +
          (twoState ? " · two-state destination" : ""),
      );
    }
    for (const input of assignment.inputs) {
      const selected = input.readBits
        ? "[" + input.readBits.join(", ") + "]"
        : from;
      const name = safe((names.get(input.signal) ?? "?") + selected);
      const kind = input.edge ? input.kind + " " + input.edge : input.kind;
      const parameter = parameters.get(input.signal);
      const enumBits = enumValues.get(input.signal);
      const packageParameter = packageParameters.get(input.signal);
      const elaborated = enumBits
        ? " · RTL enum constant " + enumBits
        : unavailableEnums.has(input.signal)
          ? " · " + temporalGapLabels.enumValueUnavailable
          : packageParameter === "unavailable"
            ? " · " + temporalGapLabels.packageParameterValueUnavailable
            : packageParameter
              ? " · RTL package parameter " + packageParameter.bits
              : parameter
                ? " · elaborated parameter " +
                  (traceInteger(parameter.bits, parameter.signed)?.toString() ?? parameter.bits) +
                  (parameter.source === "vcs-vpi" ? " (VCS VPI)" : "") +
                  (parameter.kdbValue
                    ? ` · KDB reported ${parameter.kdbValue.signed ? "signed" : "unsigned"} ${parameter.kdbValue.bits}`
                    : "")
                : instanceParameters.has(input.signal)
                  ? " · " + temporalGapLabels.instanceParameterValueUnavailable
                  : "";
      lines.push(
        "  - " +
          name +
          " · " +
          kind +
          elaborated +
          " · " +
          site(input.location),
      );
    }
    if (assignment.writtenBits && assignment.writtenBits.length > 1) {
      for (const { targetBit, reads } of assignment.bitDependencies ?? []) {
        if (reads.length)
          lines.push(
            "  - Target [" +
              targetBit +
              "] reads " +
              reads
                .map(({ signal, bits }) =>
                  safe(
                    (names.get(signal) ?? "?") + "[" + bits.join(", ") + "]",
                  ),
                )
                .join(", "),
          );
      }
    }
    if (assignment.kind === "port" && assignment.value?.op === "literal")
      lines.push("  - Port constant `" + assignment.value.args[0] + "`");
    for (const guard of assignment.guards ?? []) {
      lines.push(
        "  - Branch " +
          (guard.takenWhenTrue ? "then" : "else") +
          " · " +
          site(guard.location),
      );
    }
    if (assignment.hasUnresolvedOperands)
      lines.push(
        assignment.unresolvedControlOnly
          ? "  - Unresolved control or timing operands"
          : "  - Unresolved operands",
      );
  }
  if (!trace.assignments.length)
    lines.push("No assignments in the query result.");
  if (feedback.length) {
    lines.push("", "## Feedback loops", "");
    for (const { assignment, signal, side } of feedback) {
      const relation = trace.assignments[assignment];
      lines.push(
        "- " +
          safe(names.get(signal) ?? "?") +
          " · " +
          side +
          " · " +
          site(relation.location),
      );
    }
  }
  lines.push(
    "",
    "## Trace coverage",
    "",
    trace.scope === "elaborated"
      ? "Assignments and supported port connections in the elaborated design."
      : "The current analysis covers assignments within the queried RTL file.",
    coverage.status === "partial"
      ? "The query has unresolved or omitted relations."
      : "The query exhausted the supported relations in this scope.",
  );
  if (coverage.incompleteCompilation)
    lines.push(
      "- Parts of this graph could not be tied to one complete compilation profile.",
    );
  const descriptions: Record<string, string> = {
    unresolvedPort: "has an unresolved port connection.",
    unresolvedDesignSignal:
      "has a port declaration that could not be matched to the elaborated design.",
    unresolvedPortExpression: "has an unresolved port expression.",
    unresolvedGenerateBranch:
      "has an assignment whose generate branch could not be identified in the elaborated design.",
    unresolvedHierarchicalRead:
      "has a hierarchical read whose instance could not be verified.",
    unresolvedHierarchicalLoad:
      "has a hierarchical consumer that requires instance-level load tracing.",
    unresolvedHierarchicalWrite:
      "has a hierarchical write whose instance or source could not be verified.",
    unresolvedRuntimeInput:
      "depends on simulator arguments or external stimulus whose value could not be established.",
    unresolvedProceduralLoop:
      "has a driver inside a procedural loop whose iterations could not be reconstructed.",
    unresolvedProceduralTiming:
      "has a driver whose delay or wait could not be reconstructed.",
    unresolvedVirtualInterfaceBinding:
      "accesses a virtual interface whose runtime target is unavailable.",
    unresolvedUpdateEvaluation:
      "depends on an increment or decrement whose evaluation order could not be reconstructed.",
    mismatchedDesign:
      "could only be traced in its source file because the attached design differs from the build manifest.",
    vendorPortLinksUnavailable:
      "was traced within its RTL file. The SHM or WDB source index lacks connections between instances.",
    unverifiedVcsParameterPath:
      "could only be traced in its source file because VCS KDB may omit an indexed parameter override.",
  };
  for (const item of coverage.stops) {
    const reason =
      descriptions[item.reason] ??
      "reached the " + safe(item.reason) + " limit.";
    lines.push(
      "- " +
        safe(item.path ?? names.get(item.signal) ?? "?") +
        " " +
        reason +
        (item.reason === "unresolvedPort" ||
        item.reason === "unresolvedDesignSignal"
          ? (item.locations ?? [])
              .map((location) => " · " + site(location))
              .join("")
          : "") +
        (item.continuationSignals?.length
          ? (item.declarationOnly ? " Continue from the RTL declaration " : " Continue from ") +
            item.continuationSignals
              .map(
                (signal) =>
                  "\x60" + signal.replace(/[\x60\r\n]/g, " ") + "\x60",
              )
              .join(", ") +
            "."
          : item.canRetrace
            ? " Use " +
              (item.waveformSignal
                ? safe(item.waveformSignal)
                : "this signal") +
              " as the root of a follow-up trace."
            : item.waveformUnavailable
              ? " No matching dumped signal for waveform continuation" +
                (item.unavailableBits?.length
                  ? " at bits " + item.unavailableBits.join(", ")
                  : "") +
                "."
              : ""),
    );
  }
  const traceSites = new Set<string>();
  for (const { reason, location } of trace.frontier) {
    if (!location) continue;
    const label = staticGapLabels[reason];
    if (label)
      traceSites.add("- " + label + " · " + site(location));
  }
  lines.push(...traceSites);
  for (const diagnostic of trace.diagnostics) {
    if (diagnostic !== "localAssignmentCoverage")
      lines.push("- " + safe(diagnostic));
  }
  return lines.join("\n") + "\n";
}
