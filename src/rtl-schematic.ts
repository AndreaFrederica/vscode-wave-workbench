// SPDX-License-Identifier: MPL-2.0

import { pathToFileURL } from "node:url";
import { basename } from "node:path";
import { memorySourceLabel, memoryWordLocation } from "./rtl-runtime-inputs";
import { recordedSwitchStrengths, type RecordedContinuousDriver, type RecordedDefiniteContention,
  type RecordedSwitchHop } from "./rtl-execution";
import {
  guardEntryLabels,
  driverInputLabel,
  staticDriverDetails,
  temporalEdgeLabel,
  temporalGapLabel,
  traceAssignmentLabel,
  isTraceWaveformTarget,
  traceSignalName,
  traceSignalPath,
  traceSignalScope,
  wordWriteLabel,
  type mergeTemporalContinuationGraph,
  type StaticTraceDiagram,
  type TraceDirection,
  type VideTrace,
} from "./rtl-trace";
import type { staticBitPaths } from "./rtl-static-bit-path";
import type { OpenGap } from "./rtl-trace-open-gaps";
import type { SchematicGraph } from "./shared/schematic";
import { driveLabel, inputDelayLabel, type DriverDelta, type DriverInput, type SwitchInput } from "./trace-driver-changes";

export function contentionTitle(signal: string, tick: string, ordinal?: number) {
  const event = ordinal === undefined ? "" : ` · callback #${ordinal}`;
  return `Bus contention · ${signal} @ ${tick}${event}`;
}

function inputWriteLabel(write: NonNullable<DriverInput["matchingWrite"]>) {
  if ("initialOffsetFs" in write) return `initial L${write.line}`;
  return `entry L${write.line} · #${write.entryOrdinal} → #${write.valueChangeOrdinal}`;
}

export function contentionSchematic(
  occurrence: {
    signal: string;
    tick: string;
    changeOrder?: number;
    callbackOrdinal?: number;
    releaseEntry?: { file: string; line: number; ordinal: number };
    precedingForce?: { file: string; line: number; ordinal: number; tick: string };
    continuousDrivers: readonly RecordedContinuousDriver[];
    driverDelta?: DriverDelta;
    driverInputs?: readonly DriverInput[];
    switchInputs?: readonly SwitchInput[];
    switchRoutes?: readonly RecordedSwitchHop[];
    binaryBlockedDrivers?: readonly number[];
    binaryBlockedDriverPairs?: readonly (readonly [number, number])[];
    definiteContention?: RecordedDefiniteContention;
  },
  sourcePath: (file: string) => string | undefined,
) {
  const { signal, tick, changeOrder, continuousDrivers } = occurrence;
  const root = "resolved-net";
  const graph: SchematicGraph = {
    root, partial: false, edges: [],
    nodes: [{ id: root, kind: "signal", label: signal, waveformSignal: signal, wave: true,
      detail: ["X", `tick ${tick}`, changeOrder && `change ${changeOrder}`].filter(Boolean).join(" · ") }],
  };
  const locations = new Map<string, VideTrace["signals"][number]["declaration"]>();
  if (occurrence.releaseEntry) {
    const { file, line, ordinal } = occurrence.releaseEntry;
    graph.nodes.push({
      id: "release", kind: "logic", label: `release #${ordinal}`, detail: `${basename(file)}:${line}`,
      source: locate("release", file, line),
    });
    graph.edges.push({ from: "release", to: root, label: "resolution resumed", control: true });
    const force = occurrence.precedingForce;
    if (force) {
      graph.nodes.push({
        id: "force", kind: "logic", label: `force #${force.ordinal} @${force.tick}`,
        detail: `${basename(force.file)}:${force.line}`, source: locate("force", force.file, force.line),
      });
      graph.edges.push({ from: "force", to: "release", label: "held X", control: true });
    }
  }
  const earlier = new Map(occurrence.driverDelta?.changes.map(change => [change.index, change.before]));
  const indeterminate = occurrence.switchRoutes?.some(hop => hop.control !== undefined);
  const strengthsByRoute = indeterminate && occurrence.switchRoutes &&
    recordedSwitchStrengths(continuousDrivers, occurrence.switchRoutes);
  const strongestByValue = { "0": 1, "1": 1, z: 1 };
  for (const driver of continuousDrivers)
    strongestByValue[driver.value] = Math.max(strongestByValue[driver.value], driver.strength);
  const strongest = Math.max(strongestByValue["0"], strongestByValue["1"]);
  const exits = new Map<string, RecordedSwitchHop[]>();
  for (const hop of occurrence.switchRoutes ?? []) {
    const branches = exits.get(hop.from);
    if (branches) branches.push(hop);
    else exits.set(hop.from, [hop]);
  }
  const nets = new Map<string, SchematicGraph["nodes"][number]>();
  const switches = new Map<string, {
    node: SchematicGraph["nodes"][number];
    edges: SchematicGraph["edges"];
  }>();
  for (const [index, driver] of continuousDrivers.entries()) {
    const id = "driver-" + index;
    const fixedContention = strengthsByRoute && strengthsByRoute.mixed && driver.value !== "z" &&
      strengthsByRoute.fixedDrivers.has(driver) && driver.strength === strengthsByRoute.definite[driver.value];
    const contention = driver.value !== "z" &&
      (fixedContention || driver.strength === (indeterminate ? strongestByValue[driver.value] : strongest));
    const site = `${basename(driver.file)}:${driver.line}`;
    graph.nodes.push({
      id, kind: driver.kind === "port" ? "port" : "logic", contention,
      label: driver.port ?? driver.primitive ?? (exits.size ? undefined : driver.net) ??
        (driver.kind === "primitive" ? "Primitive output" : "Continuous assignment"),
      detail: [site, fixedContention && "definite contention",
        occurrence.binaryBlockedDrivers?.includes(index) && "conflicting binary switch controls",
        occurrence.binaryBlockedDriverPairs?.some(pair => pair.includes(index)) &&
          "cannot conduct with the paired opposite driver"]
        .filter(Boolean).join(" · "),
      source: locate(id, driver.file, driver.line),
    });
    graph.edges.push({ from: id, to: driver.net ? netId(driver.net) : root, contention,
      label: driveLabel(driver, earlier.get(index)) });
    let net = driver.net;
    for (let step = 0; net && step < exits.size; step++) {
      const branches = exits.get(net);
      if (!branches) break;
      for (const hop of branches) addSwitch(hop, contention);
      if (contention) nets.get(net)!.contention = true;
      net = branches[0].to;
    }
  }
  for (const input of occurrence.driverInputs ?? []) {
    const id = "input-" + input.driverIndex;
    const write = input.matchingWrite;
    if (write) locations.set(id, { uri: write.uri, range: { start: { line: write.line - 1, character: 0 } } });
    graph.nodes.push({
      id, kind: "signal", label: input.signal, waveformSignal: input.signal, wave: true, source: !!write,
      detail: `@${input.tick} · ${input.before} → ${input.value}` + (write ? ` · ${inputWriteLabel(write)}` : ""),
    });
    graph.edges.push({ from: id, to: "driver-" + input.driverIndex,
      label: inputDelayLabel(input) ?? (input.tick === tick ? "same tick" : "while forced"), control: true });
  }
  if (occurrence.definiteContention) {
    const fixed = contentionSchematic({
      signal, tick, continuousDrivers: occurrence.definiteContention.drivers,
      switchRoutes: occurrence.definiteContention.switchRoutes,
    }, sourcePath);
    const fixedId = (id: string) => "fixed-" + id;
    for (const node of fixed.graph.nodes) {
      graph.nodes.push(node.id === fixed.graph.root
        ? { ...node, id: fixedId(node.id), detail: "X · uncertain switches open" }
        : { ...node, id: fixedId(node.id) });
    }
    for (const edge of fixed.graph.edges)
      graph.edges.push({ ...edge, from: fixedId(edge.from), to: fixedId(edge.to) });
    graph.edges.push({ from: fixedId(fixed.graph.root), to: root, label: "Definite contention" });
    for (const [id, location] of fixed.locations) locations.set(fixedId(id), location);
  }
  return { graph, locations, signalNodes: new Map<string, number>() };

  function addSwitch(hop: RecordedSwitchHop, contention: boolean) {
    const existing = switches.get(hop.name);
    if (existing) {
      if (contention) {
        existing.node.contention = true;
        for (const edge of existing.edges) edge.contention = true;
      }
      return;
    }
    const id = "switch-" + switches.size;
    const node = {
      id, label: hop.name, kind: "logic" as const,
      detail: [hop.kind, hop.controlValue && `control ${hop.controlValue.toUpperCase()}`,
        hop.controlRequires && `requires ${hop.controlRequires} to conduct`,
        hop.kind.startsWith("r") && "reduces drive strength"]
        .filter(Boolean).join(" · "),
      source: locate(id, hop.file, hop.line), contention,
    };
    const edges: SchematicGraph["edges"] = [
      { from: netId(hop.from), to: id, contention }, { from: id, to: netId(hop.to), contention },
    ];
    if (hop.control && hop.controlValue) {
      const controlId = id + "-control";
      const input = occurrence.switchInputs?.find(change => change.switchName === hop.name);
      const write = input?.matchingWrite;
      const value = hop.controlValue.toUpperCase();
      if (input) {
        const changeId = id + "-change";
        if (write) {
          const source = { uri: write.uri, range: { start: { line: write.line - 1, character: 0 } } };
          locations.set(controlId, source);
          locations.set(changeId, source);
        }
        graph.nodes.push({
          id: changeId, kind: "logic", label: `@${input.tick} · ${input.before} → ${value}`,
          detail: write ? `Matching ${inputWriteLabel(write)}` : "Observed control change", source: !!write,
        });
        graph.edges.push({ from: changeId, to: controlId, control: true });
      }
      graph.nodes.push({ id: controlId, kind: "signal", label: hop.control,
        detail: value, waveformSignal: hop.control, wave: true, source: !!write, contention });
      edges.push({ from: controlId, to: id, label: input ? `${value} · ${inputDelayLabel(input)}` : value, contention });
    }
    switches.set(hop.name, { node, edges });
    graph.nodes.push(node);
    graph.edges.push(...edges);
  }

  function netId(name: string) {
    if (!exits.has(name)) return root;
    let node = nets.get(name);
    if (!node) {
      node = { id: "net-" + nets.size, kind: "net", label: name, detail: "" };
      nets.set(name, node);
      graph.nodes.push(node);
    }
    return node.id;
  }

  function locate(id: string, source: string | undefined, line: number | undefined) {
    const file = source && line && sourcePath(source);
    if (!file || !line) return false;
    locations.set(id, { uri: pathToFileURL(file).href, range: { start: { line: line - 1, character: 0 } } });
    return true;
  }
}

export function traceSchematic(
  trace: StaticTraceDiagram & {
    frontier?: VideTrace["frontier"];
    diagnostics?: VideTrace["diagnostics"];
    gaps?: readonly unknown[];
    status?: string;
  },
  boundary?: { gap: OpenGap; direction: TraceDirection },
) {
  const signalId = (id: number) => "signal-" + id;
  const graph: SchematicGraph = {
    nodes: [],
    edges: [],
    root: signalId(trace.root),
    partial: !!(
      trace.frontier?.length ||
      trace.diagnostics?.length ||
      trace.gaps?.length ||
      (trace.status && trace.status !== "resolvedWithinScope")
    ),
  };
  const locations = new Map<
    string,
    VideTrace["signals"][number]["declaration"]
  >();
  const signalNodes = new Map<string, number>();
  const instances = new Map(
    trace.signals.map(({ id, instance }) => [id, instance]),
  );
  for (const signal of trace.signals) {
    const id = signalId(signal.id);
    graph.nodes.push({
      id,
      kind: "signal",
      label: traceSignalName(signal),
      detail: signal.declarationOnly
        ? [signal.instance, "RTL 声明"].filter(Boolean).join(" · ")
        : signal.instance ?? "",
      ...(!isTraceWaveformTarget(signal) && { wave: false }),
      instance: signal.instance,
      signal: signal.instance
        ? [traceSignalScope(signal), traceSignalName(signal)].join(".")
        : undefined,
      source: !!signal.declaration,
    });
    signalNodes.set(id, signal.id);
    if (signal.declaration) locations.set(id, signal.declaration);
  }
  trace.assignments.forEach((assignment, index) => {
    const id = "assignment-" + index;
    const clocked =
      assignment.kind === "nonblocking" &&
      assignment.inputs.some(
        (input) =>
          input.kind === "trigger" &&
          (input.edge === "rising" || input.edge === "falling"),
      );
    const mux = assignment.value?.op === "conditional";
    const operator =
      assignment.value?.op === "binary" || assignment.value?.op === "unary"
        ? assignment.value.args[0]
        : undefined;
    graph.nodes.push({
      id,
      label: clocked ? "DFF" : mux ? "MUX" : operator || traceAssignmentLabel(assignment),
      detail: assignment.targetRange ? assignment.targetRange.join(":") : "",
      kind: clocked ? "register" : mux ? "mux" : "logic",
      instance: assignment.instance ?? instances.get(assignment.targets[0]),
      source: true,
    });
    locations.set(id, assignment.location);
    graph.partial ||=
      "hasUnresolvedOperands" in assignment &&
      assignment.hasUnresolvedOperands === true;
    const inputs = new Map<number, boolean>();
    for (const input of assignment.inputs)
      inputs.set(
        input.signal,
        (inputs.get(input.signal) ?? true) && input.kind !== "data",
      );
    for (const [signal, control] of inputs)
      if (signalNodes.has(signalId(signal)))
        graph.edges.push({ from: signalId(signal), to: id, control });
    for (const target of new Set(assignment.targets))
      if (signalNodes.has(signalId(target)))
        graph.edges.push({ from: id, to: signalId(target) });
  });
  if (boundary && boundary.gap.nodeId !== undefined) {
    const { gap, direction } = boundary;
    const node = boundary.gap.nodeId;
    const id = "gap-" + gap.gapOffset;
    const line = gap.location ? ` · L${gap.location.range.start.line + 1}` : "";
    graph.nodes.push({
      id, kind: "gap", instance: instances.get(node), source: !!gap.location,
      label: gap.detail + line, detail: `${gap.signal} · ${gap.reason}`,
    });
    if (gap.location) locations.set(id, gap.location);
    const signal = signalId(node);
    graph.edges.push(direction === "loads"
      ? { from: signal, to: id, control: true }
      : { from: id, to: signal, control: true });
    graph.partial = true;
  }
  return { graph, locations, signalNodes };
}

// A bus assignment can have distinct paths for each destination bit. Share a
// writer only across reads contributing to the same bit of that assignment.
export function traceBitSchematic(selection: ReturnType<typeof staticBitPaths>) {
  const { graph: trace, chosen, edges } = selection;
  const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
  const assignments = new Map(trace.assignments.map((site) => [site.id, site]));
  const id = (point: (typeof chosen)[number]) => `bit-${point.signal}-${point.bit}`;
  const roots = [...selection.roots].map(id);
  const graph: SchematicGraph = {
    root: roots[0],
    roots,
    nodes: [],
    edges: [],
    partial: trace.status !== "resolvedWithinScope" ||
      trace.gaps.length > 0 || selection.assignmentsWithoutBitMappings > 0,
  };
  const locations = new Map<string, VideTrace["signals"][number]["declaration"]>();
  for (const point of chosen) {
    const signal = signals.get(point.signal)!;
    graph.nodes.push({
      id: id(point),
      label: `${traceSignalName(signal)}[${point.bit}]`,
      detail: signal.instance ?? "",
      kind: "signal",
      instance: signal.instance,
      signal: traceSignalPath(signal),
      source: !!signal.declaration,
      ...(!isTraceWaveformTarget(signal) && { wave: false }),
    });
    if (signal.declaration) locations.set(id(point), signal.declaration);
  }
  for (const { input, output, assignment, fromPort, fromExpression } of edges) {
    const writer = `assignment-${assignment}-${id(output)}`;
    if (!locations.has(writer)) {
      const site = assignments.get(assignment)!;
      graph.nodes.push({
        id: writer,
        label: traceAssignmentLabel(site),
        detail: `L${site.location.range.start.line + 1}`,
        kind: "logic",
        instance: site.instance ?? signals.get(output.signal)?.instance,
        source: true,
      });
      locations.set(writer, site.location);
      graph.edges.push({ from: writer, to: id(output) });
    }
    graph.edges.push({
      from: id(input),
      to: writer,
      label: fromPort ? "port" : fromExpression ? "RTL" : undefined,
    });
  }
  return { graph, locations };
}

export function traceTimeSchematic(
  trace: VideTrace | undefined,
  time: ReturnType<typeof mergeTemporalContinuationGraph>,
) {
  const pointId = (index: number) => "event-" + index;
  const graph: SchematicGraph = {
    nodes: [],
    edges: [],
    root: time.roots.length ? pointId(time.roots[0]) : "",
    roots: time.roots.map(pointId),
    partial: time.coverage.status === "partial",
  };
  const locations = new Map<
    string,
    VideTrace["signals"][number]["declaration"]
  >();
  const signalNodes = new Map<string, number>();
  const signals = new Map(trace?.signals.map((signal) => [signal.id, signal]));
  for (const [index, event] of time.nodes.entries()) {
    const { signal, point, sources, waveformSignal } = event;
    const id = pointId(index);
    const local = sources.some(({ segment }) => segment === 0);
    const declaration =
      event.declaration ??
      (local ? signals.get(point.signal)?.declaration : undefined);
    if (local && waveformSignal === undefined)
      signalNodes.set(id, point.signal);
    if (declaration) locations.set(id, declaration);
    const split = signal.lastIndexOf(".");
    graph.nodes.push({
      id,
      kind: "signal",
      label: signal.slice(split + 1),
      instance: split > 0 ? signal.slice(0, split) : undefined,
      signal,
      ...(waveformSignal ? { waveformSignal, wave: true } : {}),
      ...(waveformSignal === null ? { wave: false } : {}),
      detail: [
        "tick " + point.tick,
        point.value === undefined ? undefined : "= " + point.value,
        point.initialSample ? "初始波形采样" : undefined,
        point.unorderedMembers ? "稳定值，成员变化顺序未知" : undefined,
        ...(point.memorySources ?? []).map(memorySourceLabel),
        point.orderAtTick === undefined
          ? undefined
          : "事件 " + point.orderAtTick,
        point.valueChangeOrdinal === undefined ? undefined : "回调 #" + point.valueChangeOrdinal,
        point.initialCallbackOrdinal === undefined ? undefined : "初始采样回调 #" + point.initialCallbackOrdinal,
        point.loopIndex
          ? `候选循环下标 ${point.loopIndex.index} · ${point.loopIndex.start} ≤ i < ${point.loopIndex.endExclusive}`
          : point.enumConstant
          ? "RTL 枚举常量"
          : point.packageParameter
            ? "RTL package 参数"
            : point.elaboratedParameter
              ? "展开参数"
              : point.operandEvaluationOrdinal !== undefined
                ? "求值 " + point.operandEvaluationOrdinal + " 的操作数"
                : point.executionOnly
                  ? "执行记录"
                  : point.sampleOnly
                    ? "采样"
                    : undefined,
        point.recordedWriter
          ? "提交 " + point.recordedWriter.commitOrdinal
          : undefined,
        ...guardEntryLabels(
          point.recordedWriter?.evaluation?.guardEntryValues,
          point.recordedWriter?.evaluation?.guardEntryTicks,
          point.recordedWriter?.evaluation?.guardEntryNextOrdinals,
        ),
      ]
        .filter(Boolean)
        .join(" · "),
      source: !!declaration,
    });
  }
  for (const [index, { point }] of time.nodes.entries()) {
    const id = pointId(index);
    for (const [offset, load] of (point.memorySources ?? []).entries()) {
      const location = memoryWordLocation(load.path, load.word);
      if (!location) continue;
      const image = `${id}-image-${offset}`;
      graph.nodes.push({
        id: image,
        label: `${basename(load.path)} L${load.word.line}`,
        detail: memorySourceLabel(load),
        kind: "constant",
        instance: graph.nodes[index].instance,
        source: true,
      });
      locations.set(image, location);
      graph.edges.push({ from: image, to: id, label: "初值对照", control: true });
    }
    const task = point.recordedTaskTransfer;
    if (task) {
      const callId = id + "-task-input";
      const writeId = id + "-member-write";
      addExecutionSource(
        callId,
        "Task input commit " + task.input.ordinal,
        "tick " + task.input.tick,
        task.input.source,
      );
      addExecutionSource(
        writeId,
        "Member write commit " + task.write.ordinal,
        "tick " + task.write.tick,
        task.write.source,
      );
      graph.edges.push(
        { from: callId, to: writeId },
        { from: writeId, to: id },
      );
      for (const [offset, read] of task.reads.entries()) {
        const readId = callId + "-" + offset;
        addExecutionSource(
          readId,
          read.operation,
          read.value + " · tick " + read.tick + " · evaluation " + read.ordinal,
          read.source,
        );
        graph.edges.push({ from: readId, to: callId });
      }
    }
  }

  function addExecutionSource(
    id: string,
    label: string,
    detail: string,
    source: { file: string; line: number; column: number },
  ) {
    graph.nodes.push({ id, label, detail, kind: "logic", source: true });
    locations.set(id, {
      uri: pathToFileURL(source.file).href,
      range: { start: { line: source.line - 1, character: source.column - 1 } },
    });
  }

  const assignments = new Set<string>();
  const addAssignment = (
    segment: number,
    assignment: number,
    target: number,
  ) => {
    const id = `writer-${segment}-${assignment}-${target}`;
    if (assignments.has(id)) return id;
    assignments.add(id);
    const record = time.assignmentSources[segment]?.[assignment];
    graph.nodes.push({
      id,
      label: record?.kind ?? "RTL 赋值",
      kind: "logic",
      detail: "tick " + time.nodes[target].point.tick,
      source: !!record?.location,
      instance: record?.instance ?? graph.nodes[target]?.instance,
    });
    if (record?.location) locations.set(id, record.location);
    graph.edges.push({ from: id, to: pointId(target) });
    return id;
  };

  for (const [target, { point, sources }] of time.nodes.entries())
    for (const assignment of point.initializationAssignments ?? [])
      addAssignment(sources[0].segment, assignment, target);

  for (const edge of time.edges) {
    for (const assignment of [
      edge.assignment,
      ...(edge.alsoAssignments ?? []),
    ]) {
      graph.edges.push({
        from: pointId(edge.source),
        to: addAssignment(edge.segment, assignment, edge.target),
        label: temporalEdgeLabel(edge),
        control: edge.kind !== "data",
      });
    }
  }
  // Recorded writes can have no incoming dependency, such as a constant assignment.
  for (const [
    index,
    { point, sources, recordedWordEvidence },
  ] of time.nodes.entries()) {
    if (point.recordedWriter && !point.recordedWordWriters)
      addAssignment(sources[0].segment, point.recordedWriter.assignment, index);
    for (const { segment, node, writers } of recordedWordEvidence ?? []) {
      for (const [offset, writer] of (writers ?? []).entries()) {
        const id = `write-${segment}-${node}-${offset}`;
        const location =
          time.assignmentSources[segment]?.[writer.assignment]?.location;
        graph.nodes.push({
          id,
          kind: "logic",
          label: "提交 " + writer.commitOrdinal,
          detail: wordWriteLabel(writer),
          source: !!location,
          instance: graph.nodes[index]?.instance,
        });
        if (location) locations.set(id, location);
        graph.edges.push({ from: id, to: pointId(index) });
      }
    }
  }
  for (const [index, gap] of time.gaps.entries()) {
    let id: string;
    if (gap.status === "joined" && gap.source !== undefined) {
      id = pointId(gap.source);
    } else {
      id = "gap-" + index;
      graph.nodes.push({
        id,
        label: gap.signal,
        instance: gap.signal.includes(".")
          ? gap.signal.slice(0, gap.signal.lastIndexOf("."))
          : undefined,
        kind: "gap",
        source: !!gap.evidence.declaration,
        detail:
          "tick " + gap.evidence.tick + " · " + temporalGapLabel(gap.evidence),
      });
      if (gap.evidence.declaration) locations.set(id, gap.evidence.declaration);
      const drivers = gap.evidence.staticDrivers?.assignments ?? [];
      for (const [driverIndex, assignment] of drivers.entries()) {
        const site = time.assignmentSources[gap.segment]?.[assignment];
        if (!site) continue;
        const details = staticDriverDetails(gap.evidence, driverIndex);
        const driver = `static-driver-${gap.segment}-${assignment}` + (details ? `-${index}` : "");
        if (!assignments.has(driver)) {
          assignments.add(driver);
          graph.nodes.push({
            id: driver,
            label: "静态驱动 · L" + (site.location.range.start.line + 1),
            kind: "logic",
            instance: site.instance,
            detail: (details?.label ?? site.kind) + " · 执行情况未知" +
              (details?.omitted ? ` · 另有 ${details.omitted} 个候选位` : ""),
            source: true,
          });
          locations.set(driver, site.location);
        }
        for (const [slot, input] of details?.inputs.entries() ?? []) {
          const signal = `${driver}-input-${slot}`;
          const split = input.signal.lastIndexOf(".");
          graph.nodes.push({
            id: signal, kind: "signal", signal: input.signal,
            instance: split > 0 ? input.signal.slice(0, split) : undefined,
            label: driverInputLabel(input), source: !!input.declaration,
            wave: !!input.waveformSignal, waveformSignal: input.waveformSignal,
            detail: input.endValue === undefined ? "静态候选输入" :
              `静态候选输入 · tick ${gap.evidence.tick} 结束时的采样值`,
          });
          if (input.declaration) locations.set(signal, input.declaration);
          graph.edges.push({ from: signal, to: driver, control: true });
        }
        graph.edges.push({ from: driver, to: id, label: "静态候选", control: true });
      }
    }
    if (gap.target !== undefined) {
      const use = gap.evidence.use;
      graph.edges.push({
        from: id,
        to: use
          ? addAssignment(gap.segment, use.assignment, gap.target)
          : pointId(gap.target),
        control: use?.kind !== "data",
        label: gap.status === "joined" ? "续查" : undefined,
      });
    }
    if (gap.anchor !== undefined && id !== pointId(gap.anchor))
      graph.edges.push({ from: id, to: pointId(gap.anchor), control: true });
  }
  return { graph, locations, signalNodes };
}
