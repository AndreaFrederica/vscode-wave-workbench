// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatTime } from "./wave-mcp-time";
import {
  summarizeDrivers,
  summarizeDriverContributors,
  traceDriverTarget,
  type DriverTrace,
} from "./wave-active-drivers";
import { createDownstreamSampler, traceDownstream } from "./wave-downstream";
import {
  traceSignalScope,
  type GuardExpression,
  type VideTrace,
} from "./rtl-trace";
import { normalizeBits } from "./rtl-trace-values";
import type { WaveToolHandler } from "./wave-tools";
import {
  comparisonSignalIssue,
  digitalValue,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";
import type { McpMaps } from "./wave-mcp-maps";
import {
  annotateMcpMapFsmTransitions,
  runMcpMapTrace,
} from "./wave-mcp-map-trace";
import { findMcpSignal, signalOrigin, type McpSignal } from "./wave-mcp-signal";

export type McpTraceContext = {
  call: WaveToolHandler;
  waveform?: string;
  staticId?: string;
  filelist?: string;
  videManifest?: string;
  scale?: string;
  start?: string;
  drivers: Map<string, string>;
  maps?: McpMaps;
  source?: CompareSource;
};

type DriverSummary = ReturnType<typeof summarizeDrivers>;
type Driver = DriverSummary["drivers"][number];
type Contributor = Driver["contributors"][number];
type Site = VideTrace["assignments"][number]["location"];
type SourceReader = ReturnType<typeof sourceReader>;
type Scope = {
  module?: string;
  instantiation?: { file: string; line: number; column: number };
};
type PortReference = {
  instance: string;
  def?: string;
  port: string;
  direction: "output";
};

function sourceReader() {
  const files = new Map<string, Promise<string[]>>();
  return async (site: Site) => {
    if (!site.uri.startsWith("file:")) return { snippet: "" };
    const file = fileURLToPath(site.uri);
    let pending = files.get(file);
    if (!pending) {
      pending = open(file)
        .then(async (handle) => {
          try {
            if ((await handle.stat()).size > 8 * 1024 * 1024) return [];
            return (await handle.readFile("utf8")).split(/\r?\n/);
          } finally {
            await handle.close();
          }
        })
        .catch((): string[] => []);
      files.set(file, pending);
    }
    const lines = await pending;
    const { start, end } = site.range;
    const terminator =
      end && /^\s*;/.exec(lines[end.line]?.slice(end.character) ?? "")?.[0];
    const snippet =
      end && end.line - start.line <= 8 && end.line >= start.line
        ? lines
            .slice(start.line, end.line + 1)
            .map((line, offset) => {
              const index = start.line + offset;
              return line.slice(
                index === start.line ? start.character : 0,
                index === end.line
                  ? end.character + (terminator?.length ?? 0)
                  : undefined,
              );
            })
            .join("\n")
        : (lines[start.line]?.slice(start.character) ?? "");
    return {
      file,
      line: start.line + 1,
      snippet: snippet.trim().slice(0, 1000),
    };
  };
}

const unique = (rows: string[]) => [...new Set(rows)];
const rtlPath = (row: VideTrace["signals"][number]) =>
  [traceSignalScope(row), row.name].filter(Boolean).join(".");
const isConstant = (row: VideTrace["signals"][number]) =>
  !!(
    row.enumValue ||
    row.packageParameterValue ||
    row.instanceParameter ||
    row.parameterValue
  );
const time = (context: McpTraceContext, tick: string) =>
  context.scale ? formatTime(tick, context.scale) : tick;
const waveformArgs = (context: McpTraceContext) => ({
  waveform: context.waveform,
  filelist: context.filelist,
  videManifest: context.videManifest,
});
const scopeOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf(".")));
const leafOf = (path: string) => path.slice(path.lastIndexOf(".") + 1);
const sliceSuffix = /\s*\[\s*-?\d+\s*(?:(?:[+-]?:)\s*-?\d+\s*)?\]$/;

async function staticMetadata<T>(
  context: McpTraceContext,
  tool: string,
  path: string,
  operation: AbortSignal,
) {
  if (!context.staticId) return;
  try {
    return (await context.call(
      tool,
      { sessionId: context.staticId, path },
      operation,
    )) as T;
  } catch {
    operation.throwIfAborted();
  }
}

async function resolveSelection(
  path: string,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  let waveform: McpSignal | undefined;
  let base: string | undefined;
  if (context.source) {
    try {
      waveform = await findMcpSignal(context.source.backend, path);
      operation.throwIfAborted();
      const origin = signalOrigin(waveform);
      if ("select_of" in origin) base = origin.select_of;
    } catch (error) {
      operation.throwIfAborted();
      const issue = comparisonSignalIssue(error);
      if (issue !== "missingSignal" && issue !== "invalidSlice") throw error;
    }
  }
  if (
    !base &&
    (!waveform || waveform.members) &&
    sliceSuffix.test(path) &&
    context.staticId
  ) {
    const unselected = path.replace(sliceSuffix, "");
    const [exact, whole] = await Promise.all([
      staticMetadata(context, "wave_static_signal_info", path, operation),
      staticMetadata(context, "wave_static_signal_info", unselected, operation),
    ]);
    if (!exact && whole) base = unselected;
  }
  return {
    path: base ?? path,
    waveform,
    annotation:
      base && base !== path
        ? {
            select_of: base,
            select_note:
              "The trace samples the selected bits. Connectivity describes the whole vector.",
          }
        : {},
  };
}

function outsideWaveform({ source }: McpTraceContext, tick: string) {
  if (!source) return false;
  const position = BigInt(tick);
  return position < BigInt(source.meta.start) || position > BigInt(source.meta.end);
}

async function readSettled(
  context: McpTraceContext,
  signal: McpSignal | undefined,
  tick: string,
  operation: AbortSignal,
) {
  if (!context.source || !signal?.supported || outsideWaveform(context, tick)) return;
  const position = BigInt(tick);
  let value: string | undefined;
  for await (const [sample, raw] of readSignalEvents(
    context.source,
    signal,
    position,
    position,
    operation,
    false,
    64,
  )) {
    if (sample <= position)
      value = signal.real || signal.text ? raw : digitalValue(raw, signal);
  }
  return value;
}

async function moduleName(
  path: string,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  try {
    const instance = scopeOf(path);
    if (!instance) return;
    const scope = await staticMetadata<Scope>(
      context,
      "wave_static_scope_info",
      instance,
      operation,
    );
    if (scope?.module) return scope.module;
    if (context.waveform) {
      const reply = (await context.call(
        "wave_source",
        { waveform: context.waveform, signal: path, target: "instance" },
        operation,
      )) as { record?: { module?: string; definitionName?: string } };
      return reply.record?.module ?? reply.record?.definitionName;
    }
  } catch {
    operation.throwIfAborted();
  }
}

async function outputPort(
  trace: VideTrace,
  assignment: number,
  signal: number,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  const driver = trace.assignments[assignment];
  if (driver?.kind !== "port") return;
  const target = trace.signals.find((row) => row.id === signal);
  const from = driver.inputs.filter((row) => row.kind === "data");
  const child =
    from.length === 1
      ? trace.signals.find((row) => row.id === from[0].signal)
      : undefined;
  if (
    !target?.instance ||
    !child?.instance ||
    scopeOf(child.instance) !== target.instance
  )
    return;
  const component = await staticMetadata<Scope>(
    context,
    "wave_static_scope_info",
    child.instance,
    operation,
  );
  const location = component?.instantiation;
  return {
    path: rtlPath(child),
    reference: {
      instance: leafOf(child.instance),
      def: component?.module,
      port: child.name,
      direction: "output",
    } satisfies PortReference,
    site:
      location?.file && location.line > 0
        ? ({
            uri: pathToFileURL(location.file).href,
            range: { start: { line: location.line - 1, character: 0 } },
          } satisfies Site)
        : undefined,
  };
}

function enclosingPortAssignments(trace: VideTrace) {
  const root = trace.signals.find((row) => row.id === trace.root);
  const parent = root?.instance && scopeOf(root.instance);
  const matches = new Map<number, string[]>();
  if (!parent) return matches;
  const signals = new Map(trace.signals.map((row) => [row.id, row]));
  for (const [index, assignment] of trace.assignments.entries()) {
    if (assignment.kind !== "port" || !assignment.targets.includes(trace.root))
      continue;
    const connections = assignment.inputs.flatMap((input) => {
      const signal = signals.get(input.signal);
      return input.kind === "data" && signal?.instance === parent
        ? [rtlPath(signal)]
        : [];
    });
    if (connections.length) matches.set(index, unique(connections));
  }
  return matches;
}

async function loadTrace(
  path: string,
  direction: "drivers" | "loads",
  context: McpTraceContext,
  operation: AbortSignal,
  maxDepth: number,
  tick?: string,
): Promise<DriverTrace> {
  const limits = { maxDepth, maxSignals: 4096, maxAssignments: 4096 };
  const result =
    context.staticId && tick === undefined
      ? (
          (await context.call(
            "wave_static_trace",
            { sessionId: context.staticId, path, direction, ...limits },
            operation,
          )) as { trace?: DriverTrace }
        ).trace
      : ((await context.call(
          tick === undefined
            ? direction === "drivers"
              ? "wave_trace_drivers"
              : "wave_trace_loads"
            : "wave_trace_context",
          {
            ...waveformArgs(context),
            signal: path,
            ...limits,
            output: "trace",
            ...(tick === undefined
              ? { allowUndumped: true }
              : { tick, historyStart: "auto" }),
          },
          operation,
        )) as DriverTrace);
  if (!result?.signals || !result.assignments)
    throw Error("A signal-level RTL model is required.");
  return result;
}

function connected(
  trace: VideTrace,
  direction: "drivers" | "loads",
  depth: number,
  limit: number,
  mode: "direct" | "cone" = "cone",
) {
  const signals = new Map(trace.signals.map((row) => [row.id, row]));
  const edges = new Map<number, Set<number>>();
  const assignments =
    mode === "direct" && direction === "loads"
      ? [...trace.assignments].sort((a, b) => {
          const p = a.location.range.start;
          const q = b.location.range.start;
          return (
            a.location.uri.localeCompare(b.location.uri) ||
            p.line - q.line ||
            p.character - q.character
          );
        })
      : trace.assignments;
  for (const { inputs, targets } of assignments) {
    for (const { signal } of inputs)
      for (const target of targets) {
        const [from, to] =
          direction === "loads" ? [signal, target] : [target, signal];
        const peers = edges.get(from) ?? new Set();
        peers.add(to);
        edges.set(from, peers);
      }
  }
  const paths = new Set<string>();
  const distances = new Map([[trace.root, 0]]);
  const pending = [{ signal: trace.root, boundaries: 0 }];
  for (const { signal, boundaries } of pending) {
    const scope = signals.get(signal)?.instance;
    const peers = [...(edges.get(signal) ?? [])].flatMap((id) => {
      const next = signals.get(id);
      return next && (!isConstant(next) || next.declaration) ? [next] : [];
    });
    // Prefer the source module's real dependencies before expanding its port
    // mirrors. Keep an upstream output alias for direct load inspection.
    const local = peers.filter(
      (next) =>
        next.instance === scope ||
        (direction === "loads" &&
          scope &&
          next.instance?.startsWith(scope + ".")),
    );
    const follow = mode === "cone" && local.length ? local : peers;
    for (const next of follow) {
      const peer = next.id;
      const crossed = boundaries + Number(next.instance !== scope);
      if (crossed > depth) continue;
      if (
        direction === "loads" &&
        mode === "cone" &&
        scope &&
        scopeOf(scope) === next.instance &&
        !edges.get(peer)?.size
      )
        continue;
      paths.add(rtlPath(next));
      if (
        depth > 1 &&
        crossed < depth &&
        crossed < (distances.get(peer) ?? Infinity)
      ) {
        distances.set(peer, crossed);
        pending.push({ signal: peer, boundaries: crossed });
      }
    }
  }
  const result = [...paths];
  return (
    (mode === "direct" && direction === "loads") ||
    (direction === "loads" && depth === 1)
      ? result
      : result.sort()
  ).slice(0, limit);
}

function localConnectionPaths(
  trace: VideTrace,
  direction: "drivers" | "loads",
) {
  const root = trace.signals.find((row) => row.id === trace.root);
  const scope = root?.instance;
  const paths = connected(trace, direction, 1, 4096, "direct");
  if (!scope) return paths;
  const candidates = paths.filter((path) =>
    trace.signals.some(
      (row) =>
        rtlPath(row) === path &&
        (row.instance === scope ||
          (direction === "loads" && row.instance?.startsWith(scope + "."))),
    ),
  );
  return candidates.length ? candidates : paths;
}

function displayName(row: Contributor, driver: Driver, relative: boolean) {
  const prefix = driver.instance && driver.instance + ".";
  return relative && prefix && row.rtlSignal.startsWith(prefix)
    ? row.rtlSignal.slice(prefix.length)
    : row.rtlSignal;
}

function inputs(driver: Driver, relative = false, trace?: DriverTrace) {
  const data = driver.contributors.filter((row) => row.role === "data");
  const control = driver.contributors.filter((row) => row.role !== "data");
  const paths = (rows: Contributor[]) =>
    unique(rows.map((row) => displayName(row, driver, relative))).sort();
  const observations = new Map(
    trace?.context?.observations.map((row) => [row.signal, row]),
  );
  const values = (rows: Contributor[]) =>
    Object.fromEntries(
      rows.map((row) => {
        const observation = observations.get(row.signalId);
        const wholeValue =
          observation?.status === "observed" && !observation.projected
            ? observation.real
              ? observation.value
              : normalizeBits(observation.value, observation.width)
            : undefined;
        return [
          displayName(row, driver, relative),
          wholeValue ?? row.constant ?? row.cursorValue ?? null,
        ];
      }),
    );
  return {
    rhs: paths(data),
    control: paths(control),
    rhs_values: values(data),
    control_values: values(control),
  };
}

function guardCondition(
  guard: GuardExpression | null | undefined,
  signals: ReadonlyMap<number, VideTrace["signals"][number]>,
): unknown {
  switch (guard?.op) {
    case "signal":
      return { k: "sig", name: signals.get(guard.args)?.name };
    case "not":
      return {
        k: "un",
        op: "LogicalNot",
        a: guardCondition(guard.args, signals),
      };
    case "and":
    case "or":
      return {
        k: "bin",
        op: guard.op === "and" ? "LogicalAnd" : "LogicalOr",
        l: guardCondition(guard.args[0], signals),
        r: guardCondition(guard.args[1], signals),
      };
    case "value":
      return guard.args.op === "signal"
        ? { k: "sig", name: signals.get(guard.args.args)?.name }
        : { k: "vide", expression: guard.args };
  }
  return null;
}

async function driverRow(
  driver: Driver,
  trace: DriverTrace,
  source: SourceReader,
  relative: boolean,
  port?: Awaited<ReturnType<typeof outputPort>>,
) {
  const signals = new Map(trace.signals.map((row) => [row.id, row]));
  const guard = await Promise.all(
    (driver.guardExpressions ?? []).map(async (row) => ({
      cond: guardCondition(row.expression, signals),
      expect: row.takenWhenTrue ? 1 : 0,
      source: (await source(row.location)).snippet,
    })),
  );
  const { rhs, control, rhs_values, control_values } = inputs(
    driver,
    relative,
    relative ? trace : undefined,
  );
  const sourceInfo = await source(port?.site ?? driver.site);
  return {
    kind: driver.kind === "port" ? "instance_port" : driver.kind,
    ...sourceInfo,
    rhs: port ? [] : rhs,
    control,
    ...(guard.length && { guard }),
    ...(relative && {
      rhs_values: port ? {} : rhs_values,
      control_values,
      guard_active: guard.length
        ? (driver.atCursor?.guardActive ?? null)
        : null,
    }),
    ...(port && {
      [relative ? "driven_by_instance_port" : "port_ref"]: port.reference,
      connection_location: driver.location,
      ...(relative && { port_signal: port.path }),
    }),
    driver_id: driver.driverId,
  };
}

function selectDriver(drivers: Driver[]) {
  const exact = drivers
    .map((row, i) => (row.evidence === "recordedCommit" ? i : -1))
    .filter((i) => i >= 0);
  if (exact.length === 1) return { index: exact[0], method: "recorded_commit" };
  if (drivers.length === 1 && drivers[0].atCursor?.guardActive !== false)
    return { index: 0, method: "single" };
  const matched = drivers
    .map((row, i) => (row.atCursor?.guardActive === true ? i : -1))
    .filter((i) => i >= 0);
  if (
    matched.length === 1 &&
    drivers.every(
      (row, i) => i === matched[0] || row.atCursor?.guardActive === false,
    )
  )
    return { index: matched[0], method: "guard" };
  const consistent = drivers
    .map((row, i) => (row.status === "active" ? i : -1))
    .filter((i) => i >= 0);
  if (
    consistent.length === 1 &&
    drivers.every(
      (row, i) => i === consistent[0] || row.status === "suppressed",
    )
  )
    return { index: consistent[0], method: "waveform_observations" };
  return {
    index: null,
    method: matched.length > 1 ? "multiple_possible_drivers" : "undetermined",
  };
}

type TraceTree = {
  signal: string;
  value: string | null;
  hex: string | null;
  contributors?: TraceTree[];
  conflicting_drivers?: { driver: object; contributors: TraceTree[] }[];
  truncated?: true;
  boundary?: string;
  note?: string;
  crosses_into?: string | PortReference;
  driver?: object;
  sample_time?: string;
  select_of?: string;
  select_note?: string;
};

function hex(value: string | null) {
  return value && /^[01]+$/.test(value)
    ? BigInt("0b" + value).toString(16)
    : null;
}

async function traceTree(
  name: "trace_value" | "trace_x",
  path: string,
  tick: string,
  depthLimit: number,
  trace: DriverTrace,
  context: McpTraceContext,
  source: SourceReader,
  operation: AbortSignal,
  selection?: Awaited<ReturnType<typeof resolveSelection>>["annotation"],
  value?: string,
) {
  const declarations = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const observations = new Map(
    trace.context?.observations.map((row) => [row.signal, row]),
  );
  const timePoint = time(context, tick);
  const rootValue = value ?? observations.get(trace.root)?.value ?? null;
  const unknown = (value: string | null | undefined) =>
    typeof value === "string" && /[xz]/i.test(value);
  if (name === "trace_x" && rootValue === null)
    return {
      available: false,
      signal: path,
      time: timePoint,
      reason: "No waveform value was observed at the requested time.",
    };
  if (name === "trace_x" && !unknown(rootValue))
    return {
      available: true,
      signal: path,
      time: timePoint,
      result: "no-x",
      value: rootValue,
      note: "The signal has no X/Z at this time.",
    };
  const graph =
    trace.context?.sourceMatch !== "mismatched"
      ? trace.context?.temporalTrace
      : undefined;
  const nodes = graph?.nodes ?? [];
  const roots = graph?.rootNodes ?? (nodes.length ? [0] : []);
  const edges = new Map<number, NonNullable<typeof graph>["edges"]>();
  for (const edge of graph?.edges ?? []) {
    const incoming = edges.get(edge.target) ?? [];
    incoming.push(edge);
    edges.set(edge.target, incoming);
  }
  const summary = {
    max_depth: 0,
    total_nodes: 0,
    truncated_nodes: 0,
    modules_crossed: 0,
  };
  const seen = new Set<number>();
  let usedSettledEvidence = false;
  // A feedback loop may visit the same assignment at several earlier ticks.
  // Only the root change is aligned with the requested cursor.
  const comparisons = new Map<number, Driver>();
  if (trace.context?.assignmentCandidates?.candidates.some(row => row.beforeChange)) {
    const { drivers } = summarizeDrivers(trace, undefined, { maxDrivers: 4096 });
    for (const driver of drivers) {
      if (driver.beforeChange) comparisons.set(driver.assignment, driver);
    }
  }
  const driverSources = new Map<
    string,
    Promise<{ row: object; port?: PortReference }>
  >();
  const sourceFor = (index: number, signal: number, depth: number) => {
    const comparison = depth === 0 ? comparisons.get(index) : undefined;
    const key = `${index}:${signal}:${!!comparison}`;
    let pending = driverSources.get(key);
    const assignment = trace.assignments[index];
    if (!pending && assignment) {
      pending = outputPort(trace, index, signal, context, operation).then(
        async (port) => ({
          row: {
            kind:
              assignment.kind === "port" ? "instance_port" : assignment.kind,
            ...(await source(port?.site ?? assignment.location)),
            ...(port && { connection_location: assignment.location }),
            ...(comparison && {
              before_change: comparison.beforeChange,
              guard_active: comparison.atCursor?.guardActive,
            }),
          },
          port: port?.reference,
        }),
      );
      driverSources.set(key, pending);
    }
    return pending;
  };
  const build = async (
    id: number | undefined,
    depth: number,
    parent?: number,
  ): Promise<TraceTree> => {
    const point = id === undefined ? undefined : nodes[id];
    const signal = point?.signal ?? trace.root;
    const decl = declarations.get(signal);
    const value = (depth === 0 ? rootValue : point?.value) ?? null;
    const nameOfSignal =
      point &&
      trace.context?.waveformBindings?.[`${signal}:${point.bit ?? ""}`];
    const entry: TraceTree = {
      signal:
        depth === 0
          ? path
          : (nameOfSignal ?? (decl ? rtlPath(decl) : String(signal))),
      value,
      hex: hex(value),
      ...(point && { sample_time: time(context, point.tick) }),
      ...(depth === 0 && selection),
    };
    summary.total_nodes++;
    summary.max_depth = Math.max(summary.max_depth, depth);
    if (
      parent !== undefined &&
      decl?.instance &&
      decl.instance !== declarations.get(parent)?.instance
    ) {
      entry.crosses_into = decl.instance;
      summary.modules_crossed++;
    }
    if (
      depth >= depthLimit ||
      summary.total_nodes >= 2048 ||
      (id !== undefined && seen.has(id))
    ) {
      summary.truncated_nodes++;
      entry.truncated = true;
      return entry;
    }
    if (id !== undefined) seen.add(id);
    const incoming = id === undefined ? [] : (edges.get(id) ?? []);
    const assignments = new Map<number, typeof incoming>();
    for (const edge of incoming) {
      for (const assignment of [
        edge.assignment,
        ...(edge.alsoAssignments ?? []),
      ]) {
        const branch = assignments.get(assignment) ?? [];
        branch.push(edge);
        assignments.set(assignment, branch);
      }
    }
    const recorded = point?.recordedWriter?.assignment;
    if (recorded !== undefined && !assignments.has(recorded))
      assignments.set(recorded, []);
    const contributors = async (rows: typeof incoming) => {
      const result: TraceTree[] = [];
      for (const child of new Set(rows.map((row) => row.source))) {
        if (summary.total_nodes >= 2048) {
          if (!entry.truncated) summary.truncated_nodes++;
          entry.truncated = true;
          break;
        }
        if (name === "trace_x" && !unknown(nodes[child]?.value)) continue;
        result.push(await build(child, depth + 1, signal));
      }
      return result;
    };
    if (assignments.size === 1) {
      const [index, rows] = assignments.entries().next().value!;
      const driver = await sourceFor(index, signal, depth);
      if (driver)
        entry.driver = {
          ...driver.row,
          selection_method:
            recorded === index ? "recorded_commit" : "waveform_observations",
        };
      if (driver?.port) entry.crosses_into = driver.port;
      if (rows.length) entry.contributors = await contributors(rows);
      if (trace.assignments[index]?.kind === "nonblocking")
        entry.note =
          "Sequential value. Contributor samples are linked to the observed write.";
    } else if (assignments.size > 1) {
      entry.conflicting_drivers = [];
      for (const [index, rows] of assignments) {
        const driver = await sourceFor(index, signal, depth);
        if (driver)
          entry.conflicting_drivers.push({
            driver: driver.row,
            contributors: await contributors(rows),
          });
      }
      entry.note =
        "Multiple driver candidates. Waveform evidence can leave the contributing assignment undecidable.";
    } else {
      entry.boundary = trace.assignments.some((assignment) =>
        assignment.targets.includes(signal),
      )
        ? "missing-temporal-evidence"
        : "primary-input/port/constant";
      if (
        depth === 0 &&
        entry.boundary === "missing-temporal-evidence" &&
        trace.context?.sourceMatch !== "mismatched"
      ) {
        const { drivers } = summarizeDrivers(trace);
        const selected = selectDriver(drivers);
        const driver =
          selected.index === null ? undefined : drivers[selected.index];
        if (driver) {
          usedSettledEvidence = true;
          const reference = await sourceFor(driver.assignment, signal, depth);
          entry.driver = {
            ...reference?.row,
            selection_method: "settled_guard",
          };
          if (reference?.port) entry.crosses_into = reference.port;
          entry.note =
            "The guard matches the requested settled sample. The recorded history does not identify the writer of this value.";
          const inputs = new Map<string, Contributor>();
          for (const input of driver.contributors) {
            if (name === "trace_x" && !unknown(input.cursorValue)) continue;
            inputs.set(input.rtlSignal, input);
          }
          entry.contributors = [...inputs.values()].map((input) => {
            const value = input.cursorValue ?? null;
            const child: TraceTree = {
              signal: input.rtlSignal,
              value,
              hex: hex(value),
              sample_time: timePoint,
              boundary: "settled-sample",
            };
            if (input.signalId === signal || depthLimit === 1) {
              child.truncated = true;
              summary.truncated_nodes++;
            }
            return child;
          });
          summary.total_nodes += inputs.size;
          if (inputs.size) summary.max_depth = 1;
        }
      }
    }
    return entry;
  };
  const root =
    roots.find(
      (index) =>
        nodes[index]?.signal === trace.root && nodes[index]?.bit === undefined,
    ) ?? roots.find((index) => nodes[index]?.signal === trace.root);
  const tree = await build(root, 0);
  return {
    available: true,
    signal: path,
    time: timePoint,
    mode: name,
    tree,
    tree_summary: summary,
    coverage: usedSettledEvidence
      ? { status: "partial", reasons: ["missingTemporalWriter"] }
      : (graph?.coverage ?? {
          status: "partial",
          reasons: ["missingTemporalGraph"],
        }),
  };
}

async function observeTrace(
  path: string,
  structuralPath: string,
  tick: string,
  depth: number,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  if (outsideWaveform(context, tick)) {
    return {
      trace: await loadTrace(structuralPath, "drivers", context, operation, depth),
      observationIssue: "Trace observation window is outside the waveform.",
    };
  }
  try {
    return {
      trace: await loadTrace(path, "drivers", context, operation, depth, tick),
    };
  } catch (error) {
    operation.throwIfAborted();
    const observationIssue =
      error instanceof Error ? error.message : String(error);
    const trace = await loadTrace(
      structuralPath,
      "drivers",
      context,
      operation,
      depth,
    );
    return { trace, observationIssue };
  }
}

async function unresolvedTrace(
  name: "trace_value" | "trace_x",
  path: string,
  tick: string,
  depth: number,
  selected: Awaited<ReturnType<typeof resolveSelection>>,
  trace: DriverTrace,
  context: McpTraceContext,
  operation: AbortSignal,
  source: SourceReader,
  issue: string,
  sampled: string | undefined,
) {
  const timestamp = time(context, tick);
  const outside = outsideWaveform(context, tick);
  const value = outside ? "" : sampled ?? null;
  if (name === "trace_x" && sampled !== undefined && !/[xz]/i.test(sampled))
    return {
      available: true,
      signal: path,
      time: timestamp,
      result: "no-x",
      value,
    };
  const drivers = summarizeDrivers(trace).drivers;
  const tree: TraceTree = {
    signal: path,
    value,
    hex: hex(value),
    ...selected.annotation,
    boundary: outside
      ? "outside-waveform"
      : sampled === undefined ? "undumped-signal" : "missing-temporal-evidence",
  };
  const summary = {
    max_depth: 0,
    total_nodes: 1,
    truncated_nodes: 0,
    modules_crossed: 0,
  };
  const candidates = [];
  for (const driver of drivers) {
    const port = await outputPort(
      trace,
      driver.assignment,
      trace.root,
      context,
      operation,
    );
    const row = {
      ...(await driverRow(driver, trace, source, false, port)),
      selection_method: "structural",
    };
    candidates.push(row);
    if (drivers.length !== 1) continue;
    tree.driver = row;
    if (outside || !port || depth < 2 || (name === "trace_x" && sampled === undefined))
      continue;
    tree.crosses_into = port.reference;
    try {
      const child = await loadTrace(
        port.path,
        "drivers",
        context,
        operation,
        depth - 1,
        tick,
      );
      const reply = await traceTree(
        name,
        port.path,
        tick,
        depth - 1,
        child,
        context,
        source,
        operation,
      );
      if ("tree" in reply) {
        tree.contributors = [reply.tree];
        summary.max_depth += reply.tree_summary.max_depth + 1;
        summary.total_nodes += reply.tree_summary.total_nodes;
        summary.truncated_nodes += reply.tree_summary.truncated_nodes;
        summary.modules_crossed += reply.tree_summary.modules_crossed + 1;
      }
    } catch {
      operation.throwIfAborted();
    }
  }
  return {
    available: true,
    signal: path,
    time: timestamp,
    mode: name,
    tree,
    tree_summary: summary,
    ...(candidates.length > 1 && { structural_candidates: candidates }),
    ...(name === "trace_x" &&
      sampled === undefined && { result: "no_observation" }),
    waveform_value_available: sampled !== undefined,
    coverage: { status: "partial", reasons: [tree.boundary] },
    observation_issue: issue,
  };
}

async function emptyReason(
  path: string,
  direction: "drivers" | "loads",
  context: McpTraceContext,
  operation: AbortSignal,
) {
  const info = await staticMetadata<{ direction?: string; kind?: string }>(
    context,
    "wave_static_signal_info",
    path,
    operation,
  );
  if (!info) return "parameter_or_constant";
  if (info.kind === "Parameter") return "parameter_or_constant";
  if (direction === "drivers")
    return info.direction === "input"
      ? "primary_input"
      : info.direction === "inout"
        ? "inout_port"
        : "undriven_signal";
  if (info.direction === "input") return "unused_input";
  if (info.direction === "output")
    return scopeOf(scopeOf(path)) ? "submodule_output_port" : "dut_output_port";
  return "unused_signal";
}

export async function runMcpTrace(
  name: string,
  args: Record<string, unknown>,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  const path = String(args.path ?? "");
  const tick = typeof args.time === "string" ? args.time : undefined;
  if (
    ["active_drivers", "trace_value", "trace_x"].includes(name) &&
    !context.waveform
  )
    return {
      status: "error",
      error_type: "no_waveform",
      error: `${name} requires a waveform.`,
      hint: "Open a session with a waveform.",
    };
  if (
    ["active_drivers", "trace_value", "trace_x"].includes(name) &&
    tick === undefined
  )
    return {
      status: "error",
      error_type: "invalid_argument",
      parameter: "time",
      error: "Specify a time or set the query defaults window start.",
    };
  const maxDepth = Math.max(
    1,
    Math.min(
      name.startsWith("trace_") ? 50 : 8,
      Number(args.max_depth ?? (name.startsWith("trace_") ? 12 : 1)),
    ),
  );
  const limit = Math.max(1, Math.min(4096, Number(args.limit ?? 500)));
  const source = sourceReader();
  try {
    if (context.maps)
      return await runMcpMapTrace(
        name,
        args,
        { maps: context.maps, source: context.source },
        operation,
      );
    if (name === "driver_contributors") {
      const id = String(args.driver_unique_id ?? "");
      const driverId =
        context.drivers.get(id) ?? (id.startsWith("v1.") ? id : undefined);
      if (!driverId)
        return {
          available: false,
          reason: `Unknown driver ID ${id}.`,
          hint: "Query active_drivers or signal_drivers first.",
        };
      const trace = await loadTrace(
        traceDriverTarget(driverId),
        "drivers",
        context,
        operation,
        2,
      );
      const result = summarizeDriverContributors(trace, driverId);
      const { rhs, control } = inputs(result.driver, true);
      const port = await outputPort(
        trace,
        result.driver.assignment,
        trace.root,
        context,
        operation,
      );
      return {
        available: true,
        driver_unique_id: id,
        rhs_signals: port ? [] : rhs,
        control_signals: control,
        ...(await source(port?.site ?? result.driver.site)),
        ...(port && {
          port_ref: port.reference,
          connection_location: result.driver.location,
        }),
        contributors: result.roles,
        coverage: result.coverage,
      };
    }
    const resolved = await resolveSelection(path, context, operation);
    const target = resolved.path;
    const envelope = { available: true, signal: path, ...resolved.annotation };
    if (
      name === "signal_connectivity" ||
      name === "signal_loads" ||
      name === "signal_fanin" ||
      name === "signal_downstream"
    ) {
      const depth =
        name === "signal_connectivity" || name === "signal_loads"
          ? 1
          : maxDepth;
      const traceDepth = depth > 1 ? 256 : 2;
      const needUpstream =
        name === "signal_connectivity" || name === "signal_fanin";
      const needDownstream = name !== "signal_fanin";
      const drivers = needUpstream
        ? await loadTrace(target, "drivers", context, operation, traceDepth)
        : undefined;
      const loads = needDownstream
        ? await loadTrace(target, "loads", context, operation, traceDepth)
        : undefined;
      const incoming = drivers && enclosingPortAssignments(drivers);
      const parentConnections = unique(
        incoming ? [...incoming.values()].flat() : [],
      );
      const cone =
        drivers && incoming?.size
          ? {
              ...drivers,
              assignments: drivers.assignments.filter(
                (_, index) => !incoming.has(index),
              ),
            }
          : drivers;
      const upstream = cone
        ? name === "signal_connectivity"
          ? localConnectionPaths(cone, "drivers")
          : connected(cone, "drivers", depth, limit)
        : [];
      const downstream = loads
        ? name === "signal_connectivity" || name === "signal_loads"
          ? localConnectionPaths(loads, "loads")
          : connected(loads, "loads", depth, limit)
        : [];
      const fallback = (direction: "drivers" | "loads") =>
        emptyReason(target, direction, context, operation);
      const peer = parentConnections.length
        ? { port_connections: parentConnections }
        : {};
      if (name === "signal_connectivity") {
        const connected = unique([...upstream, ...downstream])
          .sort()
          .slice(0, limit);
        return {
          ...envelope,
          connected,
          ...peer,
          ...(!connected.length && { reason: await fallback("loads") }),
        };
      }
      if (name === "signal_fanin")
        return {
          ...envelope,
          fan_in: upstream,
          ...peer,
          ...(!upstream.length && {
            reason: parentConnections.length
              ? "primary_input"
              : await fallback("drivers"),
          }),
        };
      if (name === "signal_loads")
        return {
          ...envelope,
          loads: downstream,
          ...(!downstream.length && { reason: await fallback("loads") }),
        };
      if (!downstream.length)
        return {
          ...envelope,
          fan_out: downstream,
          reason: await fallback("loads"),
        };
      if (tick === undefined || !context.waveform)
        return {
          ...envelope,
          fan_out: downstream,
          ...(tick &&
            !context.waveform && {
              timing_note:
                "This session has no waveform. The result contains RTL reachability.",
            }),
        };
      const timed = (await context
        .call(
          "wave_trace_downstream",
          {
            ...waveformArgs(context),
            signal: target,
            tick,
            limit: 4096,
            maxDepth: depth === 1 ? 1 : 8,
          },
          operation,
        )
        .catch(() => {
          operation.throwIfAborted();
          return undefined;
        })) as Awaited<ReturnType<typeof traceDownstream>> | undefined;
      const sampler =
        context.source &&
        createDownstreamSampler(
          {
            source: context.source,
            tick: BigInt(tick),
            end: BigInt(context.source.meta.end),
            maxEvents: 100000,
          },
          operation,
        );
      try {
        const byPath = new Map(
          timed?.downstream.map((row) => [row.rtlPath ?? row.path, row]),
        );
        const rows = [];
        for (const path of downstream) {
          const row = byPath.get(path);
          const sample =
            !row && (await sampler?.firstChange(path, BigInt(tick)));
          const status =
            row?.waveformStatus || (sample && sample.status) || "not_sampled";
          const change =
            row?.firstChangeAfter ??
            (sample && sample.status === "observed"
              ? sample.change
              : undefined);
          rows.push({
            path,
            in_waveform: status !== "missingSignal" && status !== "not_sampled",
            ...(status !== "missingSignal" && {
              first_change_after: change ? time(context, change.tick) : null,
            }),
            timing_status: status,
            ...(row?.propagated?.status === "observed" && {
              arrival: time(context, row.propagated.change.tick),
              via: row.propagated.from,
              same_tick: row.propagated.sameTick,
            }),
          });
        }
        return {
          ...envelope,
          fan_out: downstream,
          after: time(context, tick),
          downstream: rows,
          note: "Reachability comes from RTL. Waveform timing shows correlation.",
          coverage: timed?.diagnostics,
        };
      } finally {
        await sampler?.close();
      }
    }
    if (name === "trace_value" || name === "trace_x") {
      const sample = await readSettled(
        context,
        resolved.waveform,
        tick!,
        operation,
      );
      if (name === "trace_x" && sample !== undefined && !/[xz]/i.test(sample))
        return {
          ...envelope,
          time: time(context, tick!),
          result: "no-x",
          value: sample,
        };
      const { trace, observationIssue } = await observeTrace(
        path,
        target,
        tick!,
        maxDepth,
        context,
        operation,
      );
      return observationIssue
        ? unresolvedTrace(
            name,
            path,
            tick!,
            maxDepth,
            resolved,
            trace,
            context,
            operation,
            source,
            observationIssue,
            sample,
          )
        : traceTree(
            name,
            path,
            tick!,
            maxDepth,
            trace,
            context,
            source,
            operation,
            resolved.annotation,
            sample,
          );
    }
    if (name === "signal_drivers" || name === "active_drivers") {
      const dynamic = name === "active_drivers";
      const { trace, observationIssue } = dynamic
        ? await observeTrace(target, target, tick!, 4, context, operation)
        : {
            trace: await loadTrace(target, "drivers", context, operation, 2),
            observationIssue: undefined,
          };
      const summary = summarizeDrivers(trace, undefined, { maxDrivers: 4096 });
      const incoming = enclosingPortAssignments(trace);
      const parentConnections = unique([...incoming.values()].flat());
      const localDrivers = summary.drivers.filter(
        (driver) => !incoming.has(driver.assignment),
      );
      const module = await moduleName(target, context, operation);
      const leaf = leafOf(target);
      const rows = await Promise.all(
        localDrivers.map(async (driver, index) => {
          const driver_unique_id = `${module ?? driver.instance ?? "rtl"}.${leaf}#${index}`;
          context.drivers.set(driver_unique_id, driver.driverId);
          const port = await outputPort(
            trace,
            driver.assignment,
            trace.root,
            context,
            operation,
          );
          const row = await driverRow(driver, trace, source, dynamic, port);
          return {
            ...row,
            driver_unique_id,
            ...(dynamic && {
              evidence: driver.evidence,
              transition_status: driver.status,
              before_change: driver.beforeChange,
            }),
          };
        }),
      );
      const reply = {
        ...envelope,
        module,
        coverage: summary.coverage,
        ...(parentConnections.length && {
          port_connections: parentConnections,
        }),
        ...(!rows.length && {
          reason: parentConnections.length
            ? "primary_input"
            : await emptyReason(target, "drivers", context, operation),
        }),
      };
      if (!dynamic) return { ...reply, drivers: rows };
      const selected = selectDriver(localDrivers);
      return {
        ...reply,
        time: time(context, tick!),
        active_drivers: rows,
        likely_active_index: selected.index,
        selection_method: selected.method,
        ...(observationIssue && {
          waveform_value_available: false,
          observation_issue: observationIssue,
        }),
        note: "Settled branch guards and evidence of the observed write are reported separately.",
      };
    }
    throw Error(`Unknown trace tool ${name}.`);
  } catch (error) {
    operation.throwIfAborted();
    return {
      available: false,
      feature: name,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function annotateMcpFsmTransitions(
  path: string,
  ticks: BigUint64Array,
  context: McpTraceContext,
  operation: AbortSignal,
) {
  if (context.maps)
    return annotateMcpMapFsmTransitions(
      path,
      ticks,
      { maps: context.maps, source: context.source },
      operation,
    );
  const source = sourceReader();
  try {
    const initial = summarizeDrivers(
      await loadTrace(path, "drivers", context, operation, 1),
      undefined,
      { maxDrivers: 4096 },
    );
    if (!initial.drivers.length)
      return { branches_note: "No associated RTL driver was found." };
    const branches = await Promise.all(
      initial.drivers.map(async (driver) => {
        const guards = await Promise.all(
          (driver.guardExpressions ?? []).map(async (row) => {
            const label = (await source(row.location)).snippet;
            return row.takenWhenTrue ? label : `!(${label})`;
          }),
        );
        return {
          driver_id: driver.driverId,
          guard: guards.join(" && ") || "(unconditional)",
          ...(await source(driver.site)),
          taken: false,
          count: 0,
          undecidable: 0,
          first_time: undefined as string | undefined,
        };
      }),
    );
    const maxProbes = 128;
    for (const tick of ticks.slice(0, maxProbes)) {
      operation.throwIfAborted();
      if (BigInt(tick) <= BigInt(context.start ?? "0")) {
        for (const row of branches) row.undecidable++;
        continue;
      }
      const previous = String(BigInt(tick) - 1n);
      const summary = summarizeDrivers(
        await loadTrace(path, "drivers", context, operation, 1, previous),
        undefined,
        { maxDrivers: 4096 },
      );
      const drivers = new Map(
        summary.drivers.map((driver) => [driver.driverId, driver]),
      );
      for (const branch of branches) {
        const guard = drivers.get(branch.driver_id)?.atCursor?.guardActive;
        if (guard === true) {
          branch.taken = true;
          branch.count++;
          branch.first_time ??= time(context, String(tick));
        } else if (guard !== false) branch.undecidable++;
      }
    }
    const reported = branches.map((row) => ({
      ...row,
      ...(row.undecidable && {
        undecided_at: row.undecidable,
        undecided_note:
          "Some transition instants lack sufficient guard evidence.",
      }),
    }));
    return {
      branches: reported,
      branches_note:
        "Guards use recorded values immediately before each sampled transition.",
      ...(ticks.length > maxProbes && {
        branches_truncated: true,
        branches_sampled: maxProbes,
      }),
    };
  } catch (error) {
    operation.throwIfAborted();
    return {
      branches_note: error instanceof Error ? error.message : String(error),
    };
  }
}
