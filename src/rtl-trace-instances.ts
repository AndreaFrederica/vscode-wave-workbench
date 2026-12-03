// SPDX-License-Identifier: MPL-2.0
import type {
  DesignHierarchicalAccess,
  DesignGenerateScope,
  DesignInterfaceUser,
  DesignPortLink,
  DesignSession,
} from "./kdb";
import type {
  AssignmentValue,
  GenerateLabel,
  GuardExpression,
  TraceDirection,
  TraceOptions,
  VideTrace,
} from "./rtl-trace";
import { convertTracePortValue, evaluateTraceValue, traceInteger } from "./rtl-trace-values";
import { packedCoordinateRange } from "./wave-compare-project";
import {
  portSources,
  type DesignPortEndpoint as Port,
  type Location,
} from "./shared/protocol";

export type TracePortQuery = (
  port: Port,
  depth: number,
  direction?: TraceDirection,
  site?: DesignHierarchicalAccess | DesignInterfaceUser,
) => Promise<VideTrace | undefined>;

export type TraceModuleQuery = (
  file: string,
  line: number,
  module: string,
) => Promise<VideTrace | undefined>;

export async function seedModportAlias(
  anchor: VideTrace,
  alias: Port,
  declaration: TraceLocation,
  members: Location[],
  direction: TraceDirection,
  options: TraceOptions,
  sourceUri: (file: string) => string,
  query: TracePortQuery,
): Promise<VideTrace> {
  const root = {
    instance: alias.instance,
    id: 0,
    name: alias.signal,
    declaration,
    signed: false,
    modportAlias: true as const,
  };
  const trace: VideTrace = {
    ...anchor,
    scope: "elaborated",
    root: root.id,
    signals: [root],
    assignments: [],
    frontier: [],
  };
  const slots = new Map<string, VideTrace["signals"][number]>();
  const signalCount = new Set(members.map(({ fullname }) => fullname)).size + 1;
  const assignmentCount = direction === "loads" ? members.length : 1;
  const budget =
    options.maxDepth === 0
      ? "depth"
      : signalCount > (options.maxSignals ?? 256)
        ? "signals"
        : assignmentCount > (options.maxAssignments ?? 512)
          ? "assignments"
          : undefined;
  if (budget) {
    trace.frontier.push({ signal: root.id, reason: budget });
    return trace;
  }

  const assignment = (targets: number[], value: AssignmentValue) => ({
    kind: "port" as const,
    location: declaration,
    targets,
    hasUnresolvedOperands: false,
    value,
    port: { expression: true as const, modportAlias: true as const },
  });
  const input = (signal: number, interfaceRange?: [number, number]) => ({
    signal,
    kind: "data" as const,
    edge: null,
    location: declaration,
    interfaceRange,
  });
  const operands: AssignmentValue[] = [];
  const reads: ReturnType<typeof input>[] = [];
  let remaining = members.reduce(
    (size, member) => size + member.interfaceWidth!,
    0,
  );
  for (const member of members) {
    let source = slots.get(member.fullname);
    if (!source) {
      const name = member.fullname.slice(member.instance.length + 1);
      const entry = await query({ instance: member.instance, signal: name }, 0);
      const signal = entry?.signals.find(({ id }) => id === entry.root);
      if (
        signal?.name !== name ||
        signal.declaration?.uri !== sourceUri(member.file) ||
        signal.declaration.range.start.line !== member.line - 1
      )
        throw Error(
          "Could not verify the RTL declaration for " + member.fullname,
        );
      if (entry.revision !== anchor.revision)
        throw Error("RTL changed during the instance trace.");
      source = {
        ...signal,
        instance: member.instance,
        id: trace.signals.length,
      };
      slots.set(member.fullname, source);
      trace.signals.push(source);
    }
    const range = member.interfaceRange;
    if (direction === "drivers") {
      reads.push(input(source.id, range));
      operands.push(
        range
          ? { op: "select", args: [source.id, ...range] }
          : { op: "signal", args: source.id },
      );
    } else {
      const left = remaining - 1;
      remaining -= member.interfaceWidth!;
      trace.assignments.push({
        ...assignment([source.id], {
          op: "select",
          args: [root.id, left, remaining],
        }),
        inputs: [input(root.id, [left, remaining])],
        targetRange: range,
      });
    }
  }
  if (direction === "drivers")
    trace.assignments.push({
      ...assignment([root.id], { op: "concat", args: operands }),
      inputs: reads,
    });
  return trace;
}

type BoundSelection = Extract<AssignmentValue, { op: "boundSelect" | "packedBoundSelect" }>;
type BoundSelectionTransform = (selection: BoundSelection) => AssignmentValue;

function remap(
  expression: GuardExpression,
  ids: Map<number, number>,
  scopedIds?: ReadonlyMap<number | string, number>,
  generateIndices?: ReadonlyMap<string, number>,
  packedDimensions?: ReadonlyMap<number, [number, number][]>,
  transformBounds?: BoundSelectionTransform,
): GuardExpression | null {
  if (expression.op === "signal") {
    const id = ids.get(expression.args);
    return id === undefined ? null : { op: "signal", args: id };
  }
  if (expression.op === "not") {
    const value = remap(expression.args, ids, scopedIds, generateIndices, packedDimensions, transformBounds);
    return value && { op: "not", args: value };
  }
  if (expression.op === "value") {
    const value = remapValue(expression.args, ids, scopedIds, generateIndices, packedDimensions, transformBounds);
    return value ? { op: "value", args: value } : null;
  }
  const left = remap(expression.args[0], ids, scopedIds, generateIndices, packedDimensions, transformBounds);
  const right = remap(expression.args[1], ids, scopedIds, generateIndices, packedDimensions, transformBounds);
  return left && right && { op: expression.op, args: [left, right] };
}

function remapWaitPredicates(
  predicates: VideTrace["assignments"][number]["waitPredicates"],
  ids: Map<number, number>,
) {
  return predicates?.flatMap(({ location, expression }) => {
    const mapped = remap(expression, ids);
    return mapped ? [{ location, expression: mapped }] : [];
  });
}

function remapVariableDelay(
  delay: VideTrace["assignments"][number]["continuousVariableDelay"],
  ids: ReadonlyMap<number, number>,
): VideTrace["assignments"][number]["continuousVariableDelay"] {
  if (!delay) return;
  const signal = ids.get(delay[0]);
  if (signal !== undefined) return [signal, delay[1]];
}

function remapDelayExpression(
  delay: VideTrace["assignments"][number]["continuousDelayExpression"],
  ids: ReadonlyMap<number, number>,
  scopedIds?: ReadonlyMap<number | string, number>,
  generateIndices?: ReadonlyMap<string, number>,
): VideTrace["assignments"][number]["continuousDelayExpression"] {
  if (!delay) return;
  const value = remapValue(delay[0], ids, scopedIds, generateIndices);
  if (value) return [value, delay[1]];
}

function remapDelayTuple(
  delay: VideTrace["assignments"][number]["continuousDelayTuple"],
  ids: ReadonlyMap<number, number>,
  scopedIds?: ReadonlyMap<number | string, number>,
  generateIndices?: ReadonlyMap<string, number>,
): VideTrace["assignments"][number]["continuousDelayTuple"] {
  if (!delay) return;
  const values = delay[0].map(value => remapValue(value, ids, scopedIds, generateIndices));
  if (values.every(value => value !== undefined)) return [values, delay[1]];
}

function componentKey(offset: number, component: number) {
  return offset + ":" + component;
}

export function remapValue(
  node: AssignmentValue,
  ids: Pick<ReadonlyMap<number, number>, "get">,
  scopedIds?: ReadonlyMap<number | string, number>,
  generateIndices?: ReadonlyMap<string, number>,
  packedDimensions?: ReadonlyMap<number, [number, number][]>,
  transformBounds?: BoundSelectionTransform,
): AssignmentValue | undefined {
  const remapChild = (child: AssignmentValue) =>
    remapValue(child, ids, scopedIds, generateIndices, packedDimensions, transformBounds);
  switch (node.op) {
    case "signal": {
      const id = ids.get(node.args);
      return id === undefined ? undefined : { op: "signal", args: id };
    }
    case "scopedSignal": {
      const id = scopedIds?.get(node.args[1]);
      if (!scopedIds && (generateIndices || transformBounds)) {
        const signal = ids.get(node.args[0]);
        return signal === undefined
          ? undefined
          : { op: "scopedSignal", args: [signal, node.args[1]] };
      }
      return id === undefined ? undefined : { op: "signal", args: id };
    }
    case "scopedSelect": {
      const [signal, offset, left, right] = node.args;
      if (!scopedIds && (generateIndices || transformBounds)) {
        const id = ids.get(signal);
        return id === undefined
          ? undefined
          : { op: "scopedSelect", args: [id, offset, left, right] };
      }
      const id = scopedIds?.get(offset);
      return id === undefined
        ? undefined
        : { op: "select", args: [id, left, right] };
    }
    case "scopedComponent": {
      const [signal, offset, component, range] = node.args;
      if (!scopedIds && (generateIndices || transformBounds)) {
        const id = ids.get(signal);
        return id === undefined
          ? undefined
          : { op: "scopedComponent", args: [id, offset, component, range] };
      }
      const id = scopedIds?.get(componentKey(offset, component));
      if (id === undefined) return;
      return range
        ? { op: "select", args: [id, ...range] }
        : { op: "signal", args: id };
    }
    case "slice": {
      const [value, left, right] = node.args;
      const remapped = remapChild(value);
      return remapped && { op: "slice", args: [remapped, left, right] };
    }
    case "generateIndex": {
      if (!generateIndices) return node;
      const index = generateIndices.get(node.args);
      if (index === undefined) return;
      const bits = BigInt.asUintN(32, BigInt(index))
        .toString(2)
        .padStart(32, "0");
      return { op: "literal", args: [bits, true] };
    }
    case "select": {
      const [old, left, right] = node.args;
      const id = ids.get(old);
      return id === undefined
        ? undefined
        : { op: "select", args: [id, left, right] };
    }
    case "packedCoordinateSelect": {
      const [old, coordinates] = node.args;
      const id = ids.get(old);
      if (id === undefined) return;
      if (!packedDimensions) return { op: node.op, args: [id, coordinates] };
      const range = packedCoordinateRange(packedDimensions.get(id), coordinates);
      return range && { op: "select", args: [id, ...range] };
    }
    case "packedIndexedSelect": {
      const [old, selectors, shape] = node.args;
      const id = ids.get(old);
      const coordinates = selectors.map(remapChild);
      if (id === undefined || coordinates.some(item => !item)) return;
      const dimensions = packedDimensions?.get(id) ?? shape;
      if (packedDimensions && !dimensions) return;
      return { op: node.op, args: [id, coordinates as AssignmentValue[], dimensions] };
    }
    case "packedPartSelect": {
      const [old, prefix, shape, base, part] = node.args;
      const id = ids.get(old);
      const coordinates = prefix.map(remapChild);
      const index = remapChild(base);
      if (id === undefined || !index || coordinates.some(item => !item)) return;
      const dimensions = packedDimensions?.get(id) ?? shape;
      if (packedDimensions && !dimensions) return;
      return { op: node.op, args: [id, coordinates as AssignmentValue[], dimensions, index, part] };
    }
    case "packedBoundSelect": {
      const [old, prefix, shape, first, last] = node.args;
      const id = ids.get(old);
      const coordinates = prefix.map(remapChild);
      const left = remapChild(first);
      const right = remapChild(last);
      if (id === undefined || !left || !right || coordinates.some(item => !item)) return;
      const selection: BoundSelection = {
        op: node.op, args: [id, coordinates as AssignmentValue[], packedDimensions?.get(id) ?? shape, left, right],
      };
      return transformBounds ? transformBounds(selection) : selection;
    }
    case "boundSelect": {
      const [old, first, last] = node.args;
      const id = ids.get(old);
      const left = remapChild(first);
      const right = remapChild(last);
      if (id === undefined || !left || !right) return;
      const selection: BoundSelection = { op: "boundSelect", args: [id, left, right] };
      return transformBounds ? transformBounds(selection) : selection;
    }
    case "bitSelect":
    case "indexedPartSelect": {
      const id = ids.get(node.args[0]);
      const index = remapChild(node.args[1]);
      if (id === undefined || index === undefined) return undefined;
      return node.op === "bitSelect"
        ? { op: "bitSelect", args: [id, index] }
        : { op: "indexedPartSelect", args: [id, index, node.args[2]] };
    }
    case "unary": {
      const [operator, child] = node.args;
      const value = remapChild(child);
      return value && { op: "unary", args: [operator, value] };
    }
    case "binary": {
      const [operator, first, second] = node.args;
      const left = remapChild(first);
      const right = remapChild(second);
      return left && right && { op: "binary", args: [operator, left, right] };
    }
    case "conditional": {
      const [condition, yes, no] = node.args.map(remapChild);
      return (
        condition &&
        yes &&
        no && { op: "conditional", args: [condition, yes, no] }
      );
    }
    case "concat": {
      const parts = node.args.map(remapChild);
      return parts.every((part) => part !== undefined)
        ? { op: "concat", args: parts }
        : undefined;
    }
    case "repeat": {
      const [count, part] = node.args;
      const value = remapChild(part);
      return value && { op: "repeat", args: [count, value] };
    }
    case "typeShape":
      return node;
    case "caseMatch":
    case "membership": {
      const [selector, labels, span] = node.args;
      const value = remapChild(selector);
      if (!value) return;
      const mapped: [AssignmentValue, AssignmentValue?][] = [];
      for (const [first, last] of labels) {
        const lower = remapChild(first);
        const upper = last && remapChild(last);
        if (!lower || (last && !upper)) return;
        mapped.push(upper ? [lower, upper] : [lower]);
      }
      return node.op === "caseMatch"
        ? { op: "caseMatch", args: [value, mapped, span, node.args[3]] }
        : { op: "membership", args: [value, mapped, span] };
    }
    case "cast": {
      const [width, signed, twoState, input] = node.args;
      const value = remapChild(input);
      return value && { op: "cast", args: [width, signed, twoState, value] };
    }
    default:
      return node;
  }
}

export function specializePackedCoordinates(
  trace: VideTrace,
  packedDimensions: ReadonlyMap<number, [number, number][]>,
): VideTrace {
  const ids = new Map(trace.signals.map(({ id }) => [id, id]));
  const specialize = (value?: AssignmentValue | null) =>
    value ? remapValue(value, ids, undefined, undefined, packedDimensions) : value;
  return {
    ...trace,
    frontier: [
      ...trace.frontier,
      ...trace.signals.flatMap(({ id, packedDimensionCount }) =>
        packedDimensionCount !== undefined && !packedDimensions.has(id)
          ? [{ signal: id, reason: "packedCoordinateShapeUnavailable" }]
          : []),
    ],
    signals: trace.signals.map(signal => {
      const dimensions = packedDimensions.get(signal.id);
      const width = dimensions?.reduce((width, [left, right]) => width * (Math.abs(left - right) + 1), 1);
      return dimensions && width && Number.isSafeInteger(width)
        ? { ...signal, packedDimensions: dimensions, packedRange: [width - 1, 0] }
        : signal;
    }),
    assignments: trace.assignments.map(assignment => {
      const { targetCoordinates, targets, targetRange } = assignment;
      const range = targetCoordinates
        ? packedCoordinateRange(packedDimensions.get(targets[0]), targetCoordinates)
        : targetRange;
      const value = targetCoordinates && !range ? undefined : specialize(assignment.value);
      return {
        ...assignment,
        targetRange: range,
        value,
        hasUnresolvedOperands: assignment.hasUnresolvedOperands ||
          (!!assignment.value && !value) || (!!targetCoordinates && !range),
        fieldValue: specialize(assignment.fieldValue),
        elementValue: specialize(assignment.elementValue),
        targetIndex: specialize(assignment.targetIndex),
        targetElementIndex: specialize(assignment.targetElementIndex),
        guards: assignment.guards?.map(guard => ({
          ...guard,
          expression: guard.expression && remap(guard.expression, ids, undefined, undefined, packedDimensions),
        })),
      };
    }),
  };
}

export async function expandInstanceTrace(
  initial: VideTrace,
  instance: string,
  design: DesignSession,
  direction: TraceDirection,
  options: TraceOptions,
  sourceUri: (file: string) => string,
  query: TracePortQuery,
  designMatches: boolean | "unverifiedVcsParameterPath" = true,
  rootElement?: number,
  queryModule?: TraceModuleQuery,
) {
  if (designMatches !== true)
    return {
      ...initial,
      frontier: [
        ...initial.frontier,
        {
          signal: initial.root,
          reason: designMatches === false ? "mismatchedDesign" : designMatches,
        },
      ],
    };
  if (!instance) return initial;
  if (!design.portLinks) {
    return design.kind === "vendor-hdl"
      ? {
          ...initial,
          frontier: [
            ...initial.frontier,
            { signal: initial.root, reason: "vendorPortLinksUnavailable" },
          ],
        }
      : initial;
  }
  const result: VideTrace = {
    ...initial,
    scope: "elaborated",
    signals: [],
    assignments: [],
    frontier: [],
    diagnostics: [
      ...initial.diagnostics,
      design.kind === "kdb" ? "kdbPortLinks" : "verilatorPortLinks",
    ],
  };
  const signalLimit = options.maxSignals ?? 256;
  const assignmentLimit = options.maxAssignments ?? 512;
  // The order in which local traces return is different from the distance
  // from the overall root, especially when a local trace has many branches.
  const discoverySignalLimit = Math.max(
    signalLimit,
    Math.min(signalLimit * 3, 4096),
  );
  const discoveryAssignmentLimit = Math.max(
    assignmentLimit,
    Math.min(assignmentLimit * 3, 12288),
  );
  const ids = new Map<string, number>();
  const ports = new Map<string, number>();
  const queried = new Map<string, number>();
  const visited = new Map<number, number>();
  const assignments = new Set<string>();
  const interfaceSites = new Set<string>();
  const kdbSites = new Set<string>();
  const kdbModules = new Map<string, Promise<VideTrace | undefined>>();
  const sourceModules = new Map<string, Promise<VideTrace | undefined>>();
  const siteKey = (signal: number, location: TraceLocation, write: boolean) =>
    JSON.stringify([signal, location.uri, location.range.start, write]);
  const pending: {
    trace: VideTrace;
    instance: string;
    depth: number;
    bound?: true;
  }[] = [{ trace: initial, instance, depth: options.maxDepth ?? 32 }];
  const links: { local: number; link: DesignPortLink }[] = [];
  const key = (port: Port) => port.instance + "\0" + port.signal;
  const portLocation = ({
    file,
    line,
  }: {
    file: string;
    line: number;
  }): TraceLocation => ({
    uri: sourceUri(file),
    range: { start: { line: line - 1, character: 0 } },
  });
  async function portDeclaration(
    { instance, signal }: Port,
    declaration: VideTrace["signals"][number]["declaration"],
  ) {
    if (!declaration) return;
    const object = await design
      .resolve(instance + "." + signal)
      .catch(() => undefined);
    if (
      object?.file &&
      object.instance === instance &&
      object.line === declaration.range.start.line + 1 &&
      sourceUri(object.file) === declaration.uri
    )
      return object;
  }

  function addAssignment(
    assignment: VideTrace["assignments"][number],
    frontier: number,
  ) {
    const start = assignment.location.range.start;
    const key = JSON.stringify([
      assignment.location.uri,
      start,
      assignment.instance,
      assignment.targets,
      assignment.targetRange,
      assignment.targetIndex,
      assignment.targetIndexedPart,
      assignment.hierarchicalTargets,
      assignment.inputs,
      assignment.port,
    ]);
    if (assignments.has(key)) return;
    if (result.assignments.length >= discoveryAssignmentLimit) {
      result.frontier.push({ signal: frontier, reason: "assignments" });
      return;
    }
    assignments.add(key);
    result.assignments.push(assignment);
  }

  function addSignal(
    signal: VideTrace["signals"][number],
    instance: string,
    frontier: number,
  ) {
    const identity = JSON.stringify([
      signal.instance ?? instance,
      signal.name,
      signal.declaration,
    ]);
    const existing = ids.get(identity);
    if (existing !== undefined) {
      if (signal.parameterValue)
        result.signals[existing].parameterValue = signal.parameterValue;
      if (signal.instanceParameterValue)
        result.signals[existing].instanceParameterValue =
          signal.instanceParameterValue;
      if (signal.hierarchicalModules)
        result.signals[existing].hierarchicalModules =
          signal.hierarchicalModules;
      if (signal.hasMoreHierarchicalModules)
        result.signals[existing].hasMoreHierarchicalModules = true;
      return existing;
    }
    if (result.signals.length >= discoverySignalLimit) {
      result.frontier.push({ signal: frontier, reason: "signals" });
      return undefined;
    }
    const id = result.signals.length;
    ids.set(identity, id);
    result.signals.push({
      ...signal,
      instance: signal.instance ?? instance,
      id,
    });
    return id;
  }

  for (let index = 0; index < pending.length; index++) {
    const { instance, depth, trace: local, bound } = pending[index];
    const generated = bound
      ? local
      : await bindGenerateAssignments(
          local,
          instance,
          design,
          direction,
          sourceUri,
        );
    const selected = bound
      ? local
      : await resolveInterfacePaths(
          await applyGenerateBranches(
            generated,
            instance,
            design,
            direction,
            sourceUri,
          ),
          instance,
          design,
          sourceUri,
        );
    const operands = bound
      ? local
      : bindHierarchicalOperands(
          selected,
          instance,
          design,
          sourceUri,
          undefined,
          await operandBindings(selected, instance, design, sourceUri),
        );
    const scoped = bound
      ? operands
      : await bindGenerateScope(operands, instance, design, sourceUri);
    const trace =
      index === 0 && direction === "drivers" && rootElement !== undefined
        ? selectRootElement(scoped, rootElement)
        : scoped;
    if (trace.revision !== initial.revision)
      throw Error("RTL changed during the instance trace.");
    if (
      options.includeCompilation &&
      JSON.stringify(trace.compilation) !== JSON.stringify(initial.compilation)
    ) {
      result.compilation = undefined;
      if (!result.diagnostics.includes("multipleCompilationProfiles"))
        result.diagnostics.push("multipleCompilationProfiles");
    }
    const mapping = new Map<number, number>();
    const root = trace.signals.find(({ id }) => id === trace.root);
    if (!root) continue;
    const remaining = trace.signals.filter((signal) => signal !== root);
    for (const signal of [root, ...remaining]) {
      const mapped = addSignal(
        signal,
        instance,
        mapping.get(root.id) ?? result.root,
      );
      if (mapped !== undefined) mapping.set(signal.id, mapped);
    }
    const rootId = mapping.get(root.id);
    if (rootId === undefined) continue;
    if (index === 0) {
      result.root = rootId;
      if (direction === "drivers" && rootElement !== undefined)
        result.signals[rootId].selectedElement = rootElement;
    }
    for (const assignment of trace.assignments) {
      const targets = assignment.targets.flatMap((id) =>
        mapping.has(id) ? [mapping.get(id)!] : [],
      );
      const inputs = assignment.inputs.flatMap((input) =>
        mapping.has(input.signal)
          ? [{ ...input, signal: mapping.get(input.signal)!,
              triggerQualifier: input.triggerQualifier ? remap(input.triggerQualifier, mapping) ?? null : input.triggerQualifier }]
          : [],
      );
      if (
        targets.length !== assignment.targets.length ||
        inputs.length !== assignment.inputs.length
      )
        continue;
      const guards = assignment.guards?.map((guard) => ({
        ...guard,
        expression: guard.expression && remap(guard.expression, mapping),
      }));
      const targetIndex =
        assignment.targetIndex && remapValue(assignment.targetIndex, mapping);
      const value =
        assignment.value && (!assignment.targetIndex || targetIndex)
          ? remapValue(assignment.value, mapping)
          : undefined;
      addAssignment(
        {
          ...assignment,
          instance: assignment.instance ?? instance,
          targets,
          inputs,
          guards,
          waitPredicates: remapWaitPredicates(
            assignment.waitPredicates,
            mapping,
          ),
          value,
          continuousVariableDelay: remapVariableDelay(assignment.continuousVariableDelay, mapping),
          continuousDelayExpression: remapDelayExpression(assignment.continuousDelayExpression, mapping),
          continuousDelayTuple: remapDelayTuple(assignment.continuousDelayTuple, mapping),
          delayedNonblockingValue: remapDelayExpression(assignment.delayedNonblockingValue, mapping),
          wordRead: remapWordRead(assignment.wordRead, mapping),
          fieldRead: remapFieldRead(assignment.fieldRead, mapping),
          targetField: remapFieldRead(assignment.targetField, mapping),
          fieldValue:
            assignment.fieldValue && remapValue(assignment.fieldValue, mapping),
          targetIndex,
          targetElementIndex:
            assignment.targetElementIndex &&
            remapValue(assignment.targetElementIndex, mapping),
          elementValue:
            assignment.elementValue &&
            remapValue(assignment.elementValue, mapping),
          hierarchicalTargets: assignment.hierarchicalTargets?.flatMap(
            (target) => {
              const signal = mapping.get(target.signal);
              return signal === undefined ? [] : [{ ...target, signal }];
            },
          ),
        },
        rootId,
      );
    }
    for (const item of trace.frontier) {
      const signal = trace.signals.find(({ id }) => id === item.signal);
      const write = item.reason === "unresolvedHierarchicalWrite";
      if (
        signal &&
        item.location &&
        (write || item.reason === "unresolvedHierarchicalLoad")
      ) {
        const {
          uri,
          range: { start },
        } = item.location;
        // The expanded-design pass below follows every binding for this
        // source site and reports any that cannot be verified.
        if (
          design
            .hierarchicalAccessSites?.(signal.name)
            .some(
              (access) =>
                access.write === write &&
                sourceUri(access.file) === uri &&
                access.line === start.line + 1 &&
                access.column === (item.byteColumn ?? start.character) + 1,
            )
        )
          continue;
      }
      result.frontier.push({
        ...item,
        signal: mapping.get(item.signal) ?? rootId,
      });
    }
    for (const [signal, distance] of traceDistances(trace, direction)) {
      const id = mapping.get(signal);
      if (id === undefined) continue;
      if (result.signals[id].modportAlias) continue;
      const remainingDepth = depth - distance;
      const scoped = trace.signals.find(({ id }) => id === signal)?.instance;
      if (scoped && (!bound || signal !== trace.root)) {
        const remote = { instance: scoped, signal: result.signals[id].name };
        const identity = key(remote);
        if ((queried.get(identity) ?? -1) >= remainingDepth) continue;
        if (remainingDepth <= 0 || pending.length >= signalLimit) {
          result.frontier.push({
            signal: id,
            reason: remainingDepth <= 0 ? "depth" : "signals",
          });
          continue;
        }
        queried.set(identity, remainingDepth);
        const next = await query(remote, remainingDepth);
        if (next)
          pending.push({
            trace: next,
            instance: scoped,
            depth: remainingDepth,
          });
        else
          result.frontier.push({
            signal: id,
            reason:
              direction === "drivers"
                ? "unresolvedHierarchicalRead"
                : "unresolvedHierarchicalWrite",
          });
        continue;
      }
      if ((visited.get(id) ?? -1) >= remainingDepth) continue;
      visited.set(id, remainingDepth);
      const {
        name,
        declaration,
        hierarchicalModules,
        hasMoreHierarchicalModules,
      } = result.signals[id];
      const here = { instance: scoped ?? instance, signal: name };
      if (!declaration) continue;
      if (design.kind === "kdb" && queryModule) {
        const owners = new Set<string>();
        if (hierarchicalModules) {
          for (const module of hierarchicalModules) {
            const instances = await design.instances(module.name);
            for (const location of instances) {
              if (
                location.definitionFile &&
                sourceUri(location.definitionFile) === module.declaration.uri &&
                location.definitionLine ===
                  module.declaration.range.start.line + 1
              )
                owners.add(location.fullname);
              if (owners.size >= discoverySignalLimit) break;
            }
            if (owners.size >= discoverySignalLimit) break;
          }
          if (hasMoreHierarchicalModules || owners.size >= discoverySignalLimit)
            result.frontier.push({ signal: id, reason: "signals" });
        }
        if (!hierarchicalModules || signal !== trace.root) {
          const scope = here.instance.split(".");
          while (scope.length > 1) {
            scope.pop();
            owners.add(scope.join("."));
          }
        }
        for (const owner of owners) {
          let moduleTrace = kdbModules.get(owner);
          if (!moduleTrace) {
            moduleTrace = (async () => {
              const location = await design
                .resolve(owner)
                .catch(() => undefined);
              if (
                location?.fullname !== owner ||
                location.kind !== "npiModule" ||
                !location.module ||
                !location.definitionFile ||
                location.definitionLine < 1
              )
                return;
              const source = JSON.stringify([
                location.definitionFile,
                location.definitionLine,
                location.module,
              ]);
              let request = sourceModules.get(source);
              if (!request) {
                request = queryModule(
                  location.definitionFile,
                  location.definitionLine,
                  location.module,
                );
                sourceModules.set(source, request);
              }
              const trace = await request;
              if (!trace) return;
              return bindModuleGenerateBranches(
                trace,
                owner,
                design,
                sourceUri,
              );
            })();
            kdbModules.set(owner, moduleTrace);
          }
          const graph = await moduleTrace;
          if (!graph) continue;
          if (graph.revision !== initial.revision)
            throw Error("RTL changed during the instance trace.");
          const write = direction === "drivers";
          if (graph.diagnostics.includes("Module assignment limit reached"))
            result.frontier.push({ signal: id, reason: "assignments" });
          const root = graph.signals.find(
            (signal) =>
              signal.name === name &&
              JSON.stringify(signal.declaration) ===
                JSON.stringify(declaration),
          );
          if (!root) continue;
          const unresolvedSites = new Set(
            result.frontier.flatMap(({ signal, reason, location }) =>
              signal === id &&
              location &&
              reason ===
                (write
                  ? "unresolvedHierarchicalWrite"
                  : "unresolvedHierarchicalLoad")
                ? [siteKey(signal, location, write)]
                : [],
            ),
          );
          const otherSites = new Set<string>();
          const matchingSites = new Set<string>();
          const matches: VideTrace["assignments"] = [];
          for (const assignment of graph.assignments) {
            let connected = false;
            const operands = write
              ? (assignment.hierarchicalTargets ?? [])
              : assignment.inputs;
            for (const operand of operands) {
              if (operand.signal !== root.id || !operand.hierarchicalPath)
                continue;
              const member = await resolveKdbOperand(
                design,
                assignment.instance ?? owner,
                operand,
                name,
                graph,
                assignment,
                sourceUri,
              );
              const site = siteKey(id, operand.location, write);
              if (
                !member?.file ||
                member.line !== declaration.range.start.line + 1 ||
                sourceUri(member.file) !== declaration.uri
              ) {
                matchingSites.add(site);
                continue;
              }
              if (member.instance === here.instance) {
                connected = true;
                matchingSites.add(site);
              } else if (unresolvedSites.has(site)) {
                otherSites.add(site);
              }
            }
            if (connected) matches.push(assignment);
          }
          for (const site of otherSites)
            if (!matchingSites.has(site)) kdbSites.add(site);
          if (!matches.length) continue;
          if (remainingDepth <= 0 || pending.length >= signalLimit) {
            result.frontier.push({
              signal: id,
              reason: remainingDepth <= 0 ? "depth" : "signals",
            });
            continue;
          }
          const selected = { ...graph, root: root.id, assignments: matches };
          const relation = bindHierarchicalOperands(
            selected,
            owner,
            design,
            sourceUri,
            here,
            await operandBindings(selected, owner, design, sourceUri),
          );
          const boundRoot = relation.signals.find(
            ({ id }) => id === relation.root,
          );
          const connected = relation.assignments.filter((assignment) =>
            write
              ? assignment.targets.includes(relation.root)
              : assignment.inputs.some(
                  ({ signal }) => signal === relation.root,
                ),
          );
          if (boundRoot?.instance !== here.instance || !connected.length) {
            result.frontier.push({
              signal: id,
              reason: write
                ? "unresolvedHierarchicalWrite"
                : "unresolvedHierarchicalLoad",
            });
            continue;
          }
          for (const assignment of connected)
            for (const operand of write
              ? (assignment.hierarchicalTargets ?? [])
              : assignment.inputs)
              if (operand.signal === boundRoot.id)
                kdbSites.add(siteKey(id, operand.location, write));
          pending.push({
            trace: { ...relation, assignments: connected },
            instance: owner,
            depth: remainingDepth,
            bound: true,
          });
          for (const assignment of connected) {
            const nextDepth = remainingDepth - 1;
            const endpoints = write
              ? assignment.inputs.map(({ signal }) => signal)
              : assignment.targets;
            for (const endpoint of endpoints) {
              const signal = relation.signals.find(({ id }) => id === endpoint);
              if (!signal) continue;
              const other = {
                instance: signal.instance ?? assignment.instance ?? owner,
                signal: signal.name,
              };
              const identity = key(other);
              if ((queried.get(identity) ?? -1) >= nextDepth) continue;
              if (pending.length >= signalLimit) {
                result.frontier.push({ signal: id, reason: "signals" });
                break;
              }
              queried.set(identity, nextDepth);
              const next = await query(other, nextDepth);
              if (next)
                pending.push({
                  trace: next,
                  instance: other.instance,
                  depth: nextDepth,
                });
            }
          }
        }
      }
      if (
        design.interfaceUsers &&
        (await design.resolve(here.instance).catch(() => undefined))?.kind ===
          "npiInterface"
      ) {
        const write = direction === "drivers";
        const reason = write
          ? "unresolvedHierarchicalWrite"
          : "unresolvedHierarchicalLoad";
        const users = await design
          .interfaceUsers(here.instance, name)
          .catch(() => {
            result.frontier.push({ signal: id, reason });
            return [];
          });
        for (const user of users) {
          if (remainingDepth <= 0 || pending.length >= signalLimit) {
            result.frontier.push({
              signal: id,
              reason: remainingDepth <= 0 ? "depth" : "signals",
            });
            break;
          }
          const raw = await query(here, remainingDepth, direction, user);
          if (!raw) {
            result.frontier.push({ signal: id, reason });
            continue;
          }
          if (!raw.assignments.length && !raw.frontier.length) continue;
          const generated = await bindGenerateAssignments(
            raw,
            user.instance,
            design,
            direction,
            sourceUri,
          );
          const selected = selectInterfaceAssignments(
            await resolveInterfacePaths(
              generated,
              user.instance,
              design,
              sourceUri,
            ),
            direction,
            user.interfacePath,
          );
          if (!selected.assignments.length && !selected.frontier.length)
            continue;
          const relation = bindHierarchicalOperands(
            selected,
            user.instance,
            design,
            sourceUri,
            here,
            await operandBindings(selected, user.instance, design, sourceUri),
          );
          const root = relation.signals.find(({ id }) => id === relation.root);
          if (
            root?.instance !== here.instance ||
            JSON.stringify(root.declaration) !== JSON.stringify(declaration)
          ) {
            result.frontier.push({ signal: id, reason });
            continue;
          }
          for (const assignment of relation.assignments) {
            const operands = write
              ? assignment.hierarchicalTargets
              : assignment.inputs;
            for (const operand of operands ?? [])
              if (
                operand.signal === root.id &&
                operand.interfacePath === user.interfacePath
              )
                interfaceSites.add(siteKey(id, operand.location, write));
          }
          pending.push({
            trace: relation,
            instance: user.instance,
            depth: remainingDepth,
            bound: true,
          });
        }
      }
      if (direction === "drivers") {
        for (const write of design.hierarchicalWriters?.(here.instance, name) ??
          []) {
          if (remainingDepth <= 0 || pending.length >= signalLimit) {
            result.frontier.push({
              signal: id,
              reason: remainingDepth <= 0 ? "depth" : "signals",
            });
            continue;
          }
          const raw = await query(here, remainingDepth, "drivers", write);
          if (!raw) {
            result.frontier.push({
              signal: id,
              reason: "unresolvedHierarchicalWrite",
            });
            continue;
          }
          const active = await applyGenerateBranches(
            raw,
            write.owner,
            design,
            direction,
            sourceUri,
          );
          const relation = bindHierarchicalOperands(
            active,
            write.owner,
            design,
            sourceUri,
            here,
          );
          const root = relation.signals.find(({ id }) => id === relation.root);
          if (
            root?.instance === here.instance &&
            JSON.stringify(root.declaration) === JSON.stringify(declaration) &&
            relation.assignments.some((assignment) =>
              assignment.targets.includes(root.id),
            )
          )
            pending.push({
              trace: { ...relation, root: root.id },
              instance: write.owner,
              depth: remainingDepth,
              bound: true,
            });
          else
            result.frontier.push({
              signal: id,
              reason: "unresolvedHierarchicalWrite",
            });
        }
      }
      if (direction === "loads") {
        for (const read of design.hierarchicalConsumers?.(
          here.instance,
          name,
        ) ?? []) {
          const consumer = read.consumer;
          if (!consumer) {
            result.frontier.push({
              signal: id,
              reason: "unresolvedHierarchicalLoad",
            });
            continue;
          }
          if (remainingDepth <= 0 || pending.length + 1 >= signalLimit) {
            result.frontier.push({
              signal: id,
              reason: remainingDepth <= 0 ? "depth" : "signals",
            });
            continue;
          }
          const local = await query(consumer, 1, "drivers");
          const relation =
            local &&
            (await hierarchicalLoad(
              local,
              consumer.instance,
              read,
              declaration,
              design,
              sourceUri,
            ));
          if (!relation) {
            result.frontier.push({
              signal: id,
              reason: "unresolvedHierarchicalLoad",
            });
            continue;
          }
          pending.push({
            trace: relation,
            instance: consumer.instance,
            depth: remainingDepth,
            bound: true,
          });
          const remote = key(consumer);
          const nextDepth = remainingDepth - 1;
          if ((queried.get(remote) ?? -1) >= nextDepth) continue;
          queried.set(remote, nextDepth);
          const next = await query(consumer, nextDepth);
          if (next)
            pending.push({
              trace: next,
              instance: consumer.instance,
              depth: nextDepth,
            });
          else
            result.frontier.push({
              signal: id,
              reason: "unresolvedHierarchicalLoad",
            });
        }
      }
      const portLinks = await design
        .portLinks(here.instance, name)
        .catch(() => {
          result.frontier.push({ signal: id, reason: "unresolvedPortLinks" });
          return [];
        });
      if (
        await design.unresolvedPortExpression?.(here.instance, name, direction)
      )
        result.frontier.push({
          signal: id,
          reason: "unresolvedPortExpression",
        });
      const constant =
        direction === "drivers" &&
        (await design.constantPortDriver?.(here.instance, name));
      if (!portLinks.length && !constant) continue;
      const relevantLinks = portLinks.filter((link) => {
        const endpoints =
          direction === "drivers" ? [link.to] : portSources(link);
        return endpoints.some((endpoint) => key(endpoint) === key(here));
      });
      const object = await portDeclaration(here, declaration);
      if (!object) {
        for (const link of relevantLinks)
          result.frontier.push({
            signal: id,
            reason: "unresolvedDesignSignal",
            location: portLocation(link),
          });
        if (constant)
          result.frontier.push({
            signal: id,
            reason: "unresolvedDesignSignal",
            location: portLocation(constant),
          });
        continue;
      }
      if (!object.interfaceRange && !result.signals[id].packedRange)
        result.signals[id].packedRange = object.packedRange;
      ports.set(key(here), id);
      if (constant) {
        if (remainingDepth <= 0)
          result.frontier.push({ signal: id, reason: "depth" });
        else
          addAssignment(
            {
              kind: "port",
              location: portLocation(constant),
              targets: [id],
              inputs: [],
              hasUnresolvedOperands: false,
              value: { op: "literal", args: [constant.bits, constant.signed] },
            },
            id,
          );
      }
      for (const link of relevantLinks) {
        const sources = portSources(link);
        if (remainingDepth <= 0) {
          result.frontier.push({ signal: id, reason: "depth" });
          continue;
        }
        links.push({ link, local: id });
        const nextDepth = remainingDepth - 1;
        for (const other of direction === "drivers" ? sources : [link.to]) {
          const remote = key(other);
          const known = ports.get(remote);
          if (
            (known !== undefined && (visited.get(known) ?? -1) >= nextDepth) ||
            (queried.get(remote) ?? -1) >= nextDepth
          )
            continue;
          if (pending.length >= signalLimit) {
            result.frontier.push({ signal: id, reason: "signals" });
            continue;
          }
          queried.set(remote, nextDepth);
          const next = await query(other, nextDepth);
          if (next)
            pending.push({
              trace: next,
              instance: other.instance,
              depth: nextDepth,
            });
        }
      }
    }
  }
  for (const { local, link } of links) {
    const to = ports.get(key(link.to));
    const location = portLocation(link);
    if (to === undefined) {
      result.frontier.push({
        signal: local,
        reason: "unresolvedPort",
        location,
      });
      continue;
    }
    const sources = portSources(link);
    if (direction === "loads" && sources.length > 1) {
      // A companion operand is required for the assignment, but its loads are
      // outside the fan-out of the queried signal.
      for (const operand of sources) {
        const port = key(operand);
        if (ports.has(port)) continue;
        if (result.signals.length >= discoverySignalLimit) {
          result.frontier.push({ signal: local, reason: "signals" });
          continue;
        }
        const trace = await query(operand, 0);
        if (trace && trace.revision !== initial.revision)
          throw Error("RTL changed during the instance trace.");
        const root = trace?.signals.find(({ id }) => id === trace.root);
        if (!root) continue;
        const object = await portDeclaration(operand, root.declaration);
        if (!object) continue;
        const packedRange =
          root.packedRange ??
          (object.interfaceRange ? undefined : object.packedRange);
        const id = addSignal({ ...root, packedRange }, operand.instance, local);
        if (id !== undefined && packedRange && !result.signals[id].packedRange)
          result.signals[id].packedRange = packedRange;
        if (id !== undefined) ports.set(port, id);
      }
    }
    const inputs = sources.map((operand) => ports.get(key(operand)));
    const indexSignals = link.expression?.indexOperands
      ?.map((operand) => inputs[operand])
      .filter((id) => id !== undefined);
    const from = link.from && ports.get(key(link.from));
    const index = link.selectIndex && ports.get(key(link.selectIndex));
    const targetIndex =
      link.targetSelectIndex &&
      remapValue(
        link.targetSelectIndex.value,
        new Map(
          link.targetSelectIndex.operands.flatMap((operand, i) => {
            const id = ports.get(key(operand));
            return id === undefined ? [] : [[i, id] as const];
          }),
        ),
      );
    const indexedPart = link.selectIndex?.part;
    if (inputs.some((id) => id === undefined))
      result.frontier.push({
        signal: local,
        reason: "unresolvedPort",
        location,
      });
    if (inputs.length && inputs.every((id) => id === undefined)) continue;
    const sourceRange =
      link.from?.range ??
      (link.from?.bit === undefined
        ? undefined
        : ([link.from.bit, link.from.bit] as const));
    const targetRange =
      link.to.range ??
      (link.to.bit === undefined
        ? undefined
        : ([link.to.bit, link.to.bit] as [number, number]));
    let value: AssignmentValue | undefined;
    if (link.expression) {
      const ids = new Map<number, number>();
      inputs.forEach((id, operand) => {
        if (id !== undefined) ids.set(operand, id);
      });
      value = remapValue(link.expression.value, ids);
    } else if (from !== undefined) {
      if (index !== undefined) {
        const indexValue = { op: "signal", args: index } as const;
        value = indexedPart
          ? { op: "indexedPartSelect", args: [from, indexValue, indexedPart] }
          : { op: "bitSelect", args: [from, indexValue] };
      } else if (sourceRange)
        value = { op: "select", args: [from, ...sourceRange] };
      else if (
        !link.selectIndex &&
        (targetRange || link.conversion || targetIndex !== undefined)
      )
        value = { op: "signal", args: from };
    }
    if (value) value = convertTracePortValue(value, link.conversion);
    addAssignment(
      {
        kind: "port",
        location,
        targets: [to],
        inputs: [...new Set(inputs)]
          .filter((id) => id !== undefined)
          .map((signal) => ({ kind: "data", signal, edge: null, location })),
        hasUnresolvedOperands: inputs.some((id) => id === undefined),
        value: link.from?.field || link.to.field ? undefined : value,
        targetRange,
        targetIndex,
        targetIndexedPart: link.targetSelectIndex?.part,
        port: {
          fromField: link.from?.field,
          toField: link.to.field,
          fromBit: link.from?.bit,
          toBit: link.to.bit,
          fromRange: link.from?.range,
          toRange: link.to.range,
          indexSignal: index,
          indexSignals: indexSignals?.length ? indexSignals : undefined,
          indexedPart,
          expression: link.expression ? true : undefined,
          conversion: link.conversion,
        },
      },
      local,
    );
  }
  const frontier: VideTrace["frontier"] = [];
  for (const item of result.frontier) {
    const { signal, location, reason, interfaceArrayAccess } = item;
    const write = reason === "unresolvedHierarchicalWrite";
    if (location && (write || reason === "unresolvedHierarchicalLoad")) {
      const site = siteKey(signal, location, write);
      if (interfaceSites.has(site) || kdbSites.has(site)) continue;
      const target = result.signals[signal];
      const interfaceMember = design.interfaceMember?.bind(design);
      if (
        interfaceArrayAccess &&
        target?.instance &&
        design.interfaceUsers &&
        interfaceMember
      ) {
        const { formal, memberPath } = interfaceArrayAccess;
        const formalName = memberPath.split("[", 1)[0];
        const users = await design
          .interfaceUsers(target.instance, target.name)
          .catch(() => []);
        const matching = users.filter(
          (user) =>
            sourceUri(user.file) === formal.uri &&
            user.line === formal.range.start.line + 1 &&
            user.interfacePath.startsWith(formalName + "["),
        );
        // An interface declaration is shared by all its elements. Drop a
        // lexical frontier only when the elaborated references point elsewhere.
        let otherElement = matching.length > 0;
        for (const { instance } of matching) {
          const bound = await interfaceMember(instance, memberPath).catch(
            () => undefined,
          );
          if (!bound?.instance || bound.instance === target.instance) {
            otherElement = false;
            break;
          }
        }
        if (otherElement) continue;
      }
    }
    frontier.push(item);
  }
  result.frontier = frontier;
  for (const signal of result.signals) {
    delete signal.hierarchicalModules;
    delete signal.hasMoreHierarchicalModules;
  }
  return limitInstanceTrace(result, direction, signalLimit, assignmentLimit);
}

function limitInstanceTrace(
  trace: VideTrace,
  direction: TraceDirection,
  signalLimit: number,
  assignmentLimit: number,
): VideTrace {
  if (
    trace.signals.length <= signalLimit &&
    trace.assignments.length <= assignmentLimit
  )
    return trace;

  const bySignal = new Map<number, number[]>();
  const members = trace.assignments.map(({ targets, inputs }, index) => {
    const reads = inputs.map(({ signal }) => signal);
    const upstream = direction === "drivers" ? reads : targets;
    const starts = direction === "drivers" ? targets : reads;
    for (const start of new Set(starts)) {
      const adjacent = bySignal.get(start) ?? [];
      adjacent.push(index);
      bySignal.set(start, adjacent);
    }
    return { signals: new Set([...targets, ...reads]), upstream };
  });
  const reached = new Set([trace.root]);
  const retainedSignals = new Set(reached);
  const retainedAssignments = new Set<number>();
  const frontier: VideTrace["frontier"] = [];
  for (const signal of reached) {
    for (const id of bySignal.get(signal) ?? []) {
      if (retainedAssignments.has(id)) continue;
      if (retainedAssignments.size >= assignmentLimit) {
        frontier.push({ signal, reason: "assignments" });
        break;
      }
      const { signals, upstream } = members[id];
      const newSignals = [...signals].filter((id) => !retainedSignals.has(id));
      if (retainedSignals.size + newSignals.length > signalLimit) {
        frontier.push({ signal, reason: "signals" });
        continue;
      }
      retainedAssignments.add(id);
      for (const member of newSignals) retainedSignals.add(member);
      for (const input of upstream) reached.add(input);
    }
  }
  return {
    ...trace,
    signals: trace.signals.filter(({ id }) => retainedSignals.has(id)),
    assignments: trace.assignments.filter((_, id) =>
      retainedAssignments.has(id),
    ),
    frontier: [
      ...trace.frontier.filter(({ signal }) => retainedSignals.has(signal)),
      ...frontier,
    ],
  };
}

type TraceLocation = VideTrace["assignments"][number]["location"];

function hasUniqueGenerateLine(label: GenerateLabel) {
  return Boolean(label.blockEnd && label.uniqueLine);
}

function generateSourceLineMatches(
  label: GenerateLabel,
  record: Location | undefined,
  sourceUri: (file: string) => string,
) {
  return (
    record?.kind === "npiGenScope" &&
    record.line === label.line + 1 &&
    !!record.file &&
    sourceUri(record.file) === label.uri
  );
}

function generateSourcePositionMatches(
  label: GenerateLabel,
  position: { file: string; line: number; column: number } | undefined,
  sourceUri: (file: string) => string,
) {
  if (
    !position?.file ||
    !position.line ||
    !position.column ||
    sourceUri(position.file) !== label.uri
  )
    return false;
  const line = position.line - 1;
  const column = position.column - 1;
  if (!label.blockEnd)
    return line === label.line && column === label.byteColumn;
  const [endLine, endColumn] = label.blockEnd;
  return (
    (line > label.line ||
      (line === label.line && column >= label.byteColumn)) &&
    (line < endLine || (line === endLine && column < endColumn))
  );
}

async function bindGenerateAssignments(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  direction: TraceDirection,
  sourceUri: (file: string) => string,
): Promise<VideTrace> {
  if (
    (design.kind !== "kdb" && !design.generateScopes) ||
    !trace.assignments.some((assignment) =>
      assignment.generateBranches?.some(
        (branch) => branch.loopScope && branch.selected,
      ),
    )
  )
    return trace;

  let module = instance;
  for (;;) {
    const subject = await design.resolve(module).catch(() => undefined);
    if (!subject) return trace;
    if (subject.kind !== "npiGenScope") break;
    const parent =
      design.kind === "kdb"
        ? subject.instance
        : await design.parent(module).catch(() => "");
    if (!parent || !module.startsWith(parent + ".")) return trace;
    module = parent;
  }

  const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
  const bindings = new Map<string, number | null>();
  const copies = new Map<number, number[]>();
  let nextSignal = trace.signals.reduce(
    (next, signal) => Math.max(next, signal.id + 1),
    0,
  );
  const assignments: VideTrace["assignments"] = [];
  const scopes = new Map<
    string,
    Promise<readonly (Location | DesignGenerateScope)[]>
  >();
  let scanBudget = 4096;

  function branchIsInactive(
    branch: NonNullable<
      VideTrace["assignments"][number]["generateBranches"]
    >[number],
    indices: ReadonlyMap<string, number>,
  ) {
    const noSignals = new Map<number, number>();
    function bits(expression: AssignmentValue) {
      const value = remapValue(expression, noSignals, undefined, indices);
      return (
        value && evaluateTraceValue(value, undefined, () => undefined)?.bits
      );
    }
    if (branch.loneIfCondition) {
      const condition = bits(branch.loneIfCondition);
      return condition !== undefined && /^0+$/.test(condition);
    }
    const match = branch.caseWithoutDefault;
    if (!match?.labels.length || match.labels.length > 32) return false;
    const selector = bits(match.selector);
    if (!selector) return false;
    // The width of any case item can affect all comparisons.
    return match.labels.every((expression) => {
      const label = bits(expression);
      return label?.length === selector.length && label !== selector;
    });
  }

  async function owners(
    branches: NonNullable<VideTrace["assignments"][number]["generateBranches"]>,
  ) {
    let parents = [{ scope: module, indices: new Map<string, number>() }];
    for (const branch of branches) {
      if (parents.length === 0) break;
      const selected = branch.selected;
      if (!selected) return;
      const labels = [selected, ...branch.alternatives];
      if (
        design.kind === "kdb" &&
        labels.some((label) => !label.name && !hasUniqueGenerateLine(label))
      )
        return;
      const next = [];
      for (const { scope: parent, indices } of parents) {
        let children = scopes.get(parent);
        if (!children) {
          children = design.generateScopes
            ? Promise.resolve(design.generateScopes(parent))
            : design.children(parent, true);
          scopes.set(parent, children);
        }
        const records = await children.catch(() => undefined);
        if (!records || records.length >= 1500) return;
        const seen = new Set<number | undefined>();
        let alternative = false;
        for (const child of records) {
          if (
            ("kind" in child && child.kind !== "npiGenScope") ||
            !child.fullname.startsWith(parent + ".")
          )
            continue;
          const name = child.fullname.slice(parent.length + 1);
          const iteration = /\[(-?\d+)\]$/.exec(name);
          if (
            name.includes(".") ||
            Boolean(branch.loopScope) !== Boolean(iteration)
          )
            continue;
          const base = iteration ? name.slice(0, iteration.index) : name;
          const candidates = labels.filter(
            (label) => !label.name || label.name === base,
          );
          if (!candidates.length) continue;
          if (--scanBudget < 0) return;
          let matches: GenerateLabel[];
          if (design.kind === "kdb") {
            const declaration = await design
              .resolve(child.fullname)
              .catch(() => undefined);
            if (!declaration?.file || !declaration.line) return;
            matches = candidates.filter((label) =>
              generateSourceLineMatches(label, declaration, sourceUri),
            );
          } else {
            if (
              !("column" in child) ||
              !child.file ||
              !child.line ||
              !child.column
            )
              return;
            matches = candidates.filter((label) =>
              generateSourcePositionMatches(label, child, sourceUri),
            );
          }
          if (matches.length > 1) return;
          const [label] = matches;
          if (!label) {
            if (candidates.some(({ name }) => name)) return;
            continue;
          }
          if (label === selected) {
            const locals = new Map(indices);
            const index = iteration ? Number(iteration[1]) : undefined;
            if (seen.has(index)) return;
            seen.add(index);
            if (index !== undefined) {
              if (index < -0x80000000 || index > 0x7fffffff) return;
              if (branch.loopVariable) locals.set(branch.loopVariable, index);
            }
            next.push({ scope: child.fullname, indices: locals });
          } else {
            alternative = true;
          }
        }
        if (
          Boolean(seen.size) === alternative &&
          (seen.size || !branchIsInactive(branch, indices))
        )
          return;
      }
      parents = next;
    }
    return parents;
  }

  async function bind(id: number, owner: string) {
    const signal = signals.get(id);
    if (!signal?.declaration) return;
    if (signal.instance) return id;
    for (
      let scope = owner;
      scope.length >= module.length;
      scope = scope.slice(0, scope.lastIndexOf("."))
    ) {
      const key = JSON.stringify([id, scope]);
      const cached = bindings.get(key);
      if (cached !== null) {
        if (cached !== undefined) return cached;
        if (--scanBudget < 0) return;
        const record = await design
          .resolve(scope + "." + signal.name)
          .catch(() => undefined);
        if (
          record?.instance === scope &&
          record.file &&
          sourceUri(record.file) === signal.declaration.uri &&
          record.line === signal.declaration.range.start.line + 1
        ) {
          const bound = instance === scope ? id : nextSignal++;
          bindings.set(key, bound);
          if (bound !== id) {
            signals.set(bound, { ...signal, id: bound, instance: scope });
            const items = copies.get(id) ?? [];
            items.push(bound);
            copies.set(id, items);
          }
          return bound;
        }
        bindings.set(key, null);
      }
      if (scope === module) break;
    }
  }

  for (const assignment of trace.assignments) {
    const branches = assignment.generateBranches;
    if (!branches?.some((branch) => branch.loopScope && branch.selected)) {
      assignments.push(assignment);
      continue;
    }
    const generatedOwners = await owners(branches);
    if (!generatedOwners) {
      assignments.push(assignment);
      continue;
    }
    const boundAssignments = [];
    const scoped = new Set([
      ...assignment.inputs
        .filter(({ hierarchical }) => hierarchical)
        .map(({ signal }) => signal),
      ...(assignment.hierarchicalTargets?.map(({ signal }) => signal) ?? []),
    ]);
    const participants = new Set([
      ...assignment.targets,
      ...assignment.inputs.map((input) => input.signal),
    ]);
    for (const { scope: owner, indices } of generatedOwners) {
      const ids = new Map<number, number>();
      for (const id of participants) {
        const bound = scoped.has(id) ? id : await bind(id, owner);
        if (bound !== undefined) ids.set(id, bound);
      }
      if (ids.size !== participants.size) break;
      const targetIndex =
        assignment.targetIndex &&
        remapValue(assignment.targetIndex, ids, undefined, indices);
      const constant =
        targetIndex && targetIndex.op !== "packedIndexedSelect" && targetIndex.op !== "packedPartSelect" &&
        evaluateTraceValue(targetIndex, undefined, () => undefined);
      const fixedBit = constant && traceInteger(constant.bits, constant.signed);
      const bit =
        !assignment.targetIndexedPart &&
        fixedBit !== undefined &&
        fixedBit >= -0x80000000n &&
        fixedBit <= 0x7fffffffn
          ? Number(fixedBit)
          : undefined;
      const value =
        assignment.value && (!assignment.targetIndex || targetIndex)
          ? remapValue(assignment.value, ids, undefined, indices)
          : undefined;
      const targetElementIndex =
        assignment.targetElementIndex &&
        remapValue(assignment.targetElementIndex, ids, undefined, indices);
      const elementValue =
        assignment.elementValue &&
        remapValue(assignment.elementValue, ids, undefined, indices);
      boundAssignments.push({
        ...assignment,
        instance: owner,
        generateBranches: undefined,
        generateIndices: indices.size ? Object.fromEntries(indices) : undefined,
        targets: assignment.targets.map((id) => ids.get(id)!),
        inputs: assignment.inputs.map((input) => ({
          ...input,
          signal: ids.get(input.signal)!,
          triggerQualifier: input.triggerQualifier
            ? remap(input.triggerQualifier, ids, undefined, indices) ?? null : input.triggerQualifier,
          hierarchicalIndices: input.hierarchicalIndices?.map(
            ([position, index]) => [position, remapValue(index, ids)],
          ),
          interfaceIndex:
            input.interfaceIndex && remapValue(input.interfaceIndex, ids),
        })),
        guards: assignment.guards?.map((guard) => ({
          ...guard,
          expression:
            guard.expression &&
            remap(guard.expression, ids, undefined, indices),
        })),
        waitPredicates: remapWaitPredicates(assignment.waitPredicates, ids),
        value,
        continuousVariableDelay: remapVariableDelay(assignment.continuousVariableDelay, ids),
        continuousDelayExpression: remapDelayExpression(assignment.continuousDelayExpression, ids, undefined, indices),
        continuousDelayTuple: remapDelayTuple(assignment.continuousDelayTuple, ids, undefined, indices),
        delayedNonblockingValue: remapDelayExpression(assignment.delayedNonblockingValue, ids, undefined, indices),
        wordRead: remapWordRead(assignment.wordRead, ids, undefined, indices),
        fieldRead: remapFieldRead(assignment.fieldRead, ids),
        targetField: remapFieldRead(assignment.targetField, ids),
        fieldValue:
          assignment.fieldValue &&
          remapValue(assignment.fieldValue, ids, undefined, indices),
        targetElementIndex,
        elementValue,
        targetIndex: bit === undefined ? targetIndex : undefined,
        targetRange: bit === undefined ? assignment.targetRange : [bit, bit],
        hasUnresolvedOperands:
          assignment.hasUnresolvedOperands ||
          (assignment.targetIndex !== undefined && targetIndex === undefined) ||
          (assignment.value !== undefined && value === undefined),
        unresolvedControlOnly:
          value || elementValue ? assignment.unresolvedControlOnly : undefined,
        hierarchicalTargets: assignment.hierarchicalTargets?.flatMap(
          (target) => {
            const signal = ids.get(target.signal);
            return signal === undefined
              ? []
              : [
                  {
                    ...target,
                    signal,
                    hierarchicalIndices: target.hierarchicalIndices?.map(
                      ([position, index]) => [position, remapValue(index, ids)],
                    ),
                    interfaceIndex:
                      target.interfaceIndex &&
                      remapValue(target.interfaceIndex, ids),
                  },
                ];
          },
        ),
      });
    }
    if (boundAssignments.length === generatedOwners.length)
      assignments.push(...boundAssignments);
    else assignments.push(assignment);
  }
  const graph = { ...trace, assignments };
  if (trace.scope === "module")
    return { ...graph, signals: [...signals.values()] };
  const reachable = traceDistances(graph, direction);
  const retained = new Set(reachable.keys());
  const connected = assignments.filter((assignment) => {
    const inputs = assignment.inputs.map((input) => input.signal);
    if (
      !(direction === "drivers" ? assignment.targets : inputs).some((id) =>
        reachable.has(id),
      )
    )
      return false;
    for (const id of [...assignment.targets, ...inputs]) retained.add(id);
    return true;
  });
  return {
    ...graph,
    assignments: connected,
    signals: [...signals.values()].filter((signal) => retained.has(signal.id)),
    frontier: trace.frontier.flatMap((item) =>
      [item.signal, ...(copies.get(item.signal) ?? [])]
        .filter((signal) => reachable.has(signal))
        .map((signal) => ({ ...item, signal })),
    ),
  };
}

function remapWordRead(
  read: VideTrace["assignments"][number]["wordRead"],
  ids: Pick<ReadonlyMap<number, number>, "get">,
  scopedIds?: ReadonlyMap<number | string, number>,
  generateIndices?: ReadonlyMap<string, number>,
) {
  if (!read) return undefined;
  const signal = ids.get(read.signal);
  const index = remapValue(read.index, ids, scopedIds, generateIndices);
  if (signal !== undefined && index) return { signal, index };
}

function remapFieldRead(
  read: VideTrace["assignments"][number]["fieldRead"],
  ids: Pick<ReadonlyMap<number, number>, "get">,
) {
  if (!read) return undefined;
  const signal = ids.get(read.signal);
  if (signal !== undefined) return { ...read, signal };
}

function selectRootElement(trace: VideTrace, element: number): VideTrace {
  if (
    !trace.assignments.some(
      ({ targets, targetElementIndex }) =>
        targetElementIndex && targets.includes(trace.root),
    )
  )
    return trace;
  const assignments = trace.assignments.flatMap((assignment) => {
    if (
      !assignment.targets.includes(trace.root) ||
      !assignment.targetElementIndex
    )
      return [assignment];
    const selected = evaluateTraceValue(
      assignment.targetElementIndex,
      undefined,
      () => undefined,
    );
    const index = selected && traceInteger(selected.bits, selected.signed);
    if (index === undefined) return [assignment];
    if (index !== BigInt(element)) return [];
    return [{ ...assignment, value: assignment.elementValue }];
  });
  const graph = { ...trace, assignments };
  const reachable = traceDistances(graph, "drivers");
  const connected = assignments.filter(({ targets }) =>
    targets.some((id) => reachable.has(id)),
  );
  const retained = new Set(reachable.keys());
  for (const { targets } of connected)
    for (const target of targets) retained.add(target);
  return {
    ...graph,
    assignments: connected,
    signals: trace.signals.filter(({ id }) => retained.has(id)),
    frontier: trace.frontier.filter(({ signal }) => reachable.has(signal)),
  };
}

async function bindGenerateScope(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  sourceUri: (file: string) => string,
): Promise<VideTrace> {
  if (design.kind !== "kdb" && !design.generateScopes) return trace;
  const ancestors: string[] = [instance];
  for (;;) {
    const scope = ancestors[ancestors.length - 1];
    const resolved = await design.resolve(scope).catch(() => undefined);
    if (resolved?.kind !== "npiGenScope") break;
    const parent = await design.parent(scope).catch(() => "");
    if (!parent || !scope.startsWith(parent + ".")) break;
    ancestors.push(parent);
  }
  if (ancestors.length === 1) return trace;
  const inherited = new Map<number, string>();
  for (const signal of trace.signals) {
    if (signal.instance || !signal.declaration) continue;
    for (const scope of ancestors) {
      const record = await design
        .resolve(scope + "." + signal.name)
        .catch(() => undefined);
      if (
        record?.instance !== scope ||
        !record.file ||
        sourceUri(record.file) !== signal.declaration.uri ||
        record.line !== signal.declaration.range.start.line + 1
      )
        continue;
      if (scope !== instance) inherited.set(signal.id, scope);
      break;
    }
  }
  if (!inherited.size) return trace;
  return {
    ...trace,
    signals: trace.signals.map((signal) => {
      const owner = inherited.get(signal.id);
      return owner ? { ...signal, instance: owner } : signal;
    }),
    // Query assignments for inherited targets from their owning scope.
    assignments: trace.assignments.filter((assignment) =>
      assignment.targets.some((signal) => !inherited.has(signal)),
    ),
  };
}
async function resolveInterfacePaths(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  sourceUri: (file: string) => string,
): Promise<VideTrace> {
  const declarations = new Map(
    trace.signals.map((signal) => [signal.id, { ...signal }]),
  );
  const resolvedParameters = new Map<
    string,
    ReturnType<typeof lookupParameter>
  >();

  async function lookupParameter(id: number, owner: string) {
    const signal = declarations.get(id);
    if (!signal?.declaration) return;
    return resolveInstanceParameter(design, sourceUri, owner, signal);
  }

  function parameter(id: number, owner: string) {
    const key = JSON.stringify([id, owner]);
    let pending = resolvedParameters.get(key);
    if (!pending) {
      pending = lookupParameter(id, owner);
      resolvedParameters.set(key, pending);
    }
    return pending;
  }

  function selectionBounds(value: BoundSelection) {
    return value.op === "packedBoundSelect" ? [value.args[3], value.args[4]] : [value.args[1], value.args[2]];
  }

  function resolveBoundSelection(
    value: BoundSelection,
    values: ReadonlyMap<number, VideTrace["signals"][number]["parameterValue"]>,
  ): AssignmentValue {
    const packed = value.op === "packedBoundSelect" ? value.args : undefined;
    const signal = value.args[0];
    const bounds = selectionBounds(value).map((bound) => {
      const result = evaluateTraceValue(bound, undefined, (id) => {
        const parameter = values.get(id);
        return parameter && { ...parameter, width: parameter.bits.length };
      });
      return result && traceInteger(result.bits, result.signed);
    });
    const [first, last] = bounds;
    if (
      first === undefined ||
      last === undefined ||
      first < -0x80000000n ||
      first > 0x7fffffffn ||
      last < -0x80000000n ||
      last > 0x7fffffffn ||
      Math.abs(Number(first - last)) >= 4096
    )
      return value;
    if (packed)
      return { op: "packedPartSelect", args: [
        signal, packed[1], packed[2],
        { op: "literal", args: [BigInt.asUintN(32, last).toString(2).padStart(32, "0"), true] },
        { width: Math.abs(Number(first - last)) + 1, ascendingIndices: first >= last, fixedBounds: true },
      ] };
    return { op: "select", args: [signal, Number(first), Number(last)] };
  }

  const identityIds = new Map(trace.signals.map(({ id }) => [id, id]));

  function mapAssignmentSelections(
    assignment: VideTrace["assignments"][number],
    transform: BoundSelectionTransform,
  ) {
    const value = (expression?: AssignmentValue) =>
      expression && (remapValue(expression, identityIds, undefined, undefined, undefined, transform) ?? expression);
    const guard = (expression: GuardExpression) =>
      remap(expression, identityIds, undefined, undefined, undefined, transform) ?? expression;
    return {
      value: value(assignment.value),
      fieldValue: value(assignment.fieldValue),
      elementValue: value(assignment.elementValue),
      targetIndex: value(assignment.targetIndex),
      targetElementIndex: value(assignment.targetElementIndex),
      wordRead: assignment.wordRead && { ...assignment.wordRead, index: value(assignment.wordRead.index)! },
      guards: assignment.guards?.map(entry => ({
        ...entry, expression: entry.expression && guard(entry.expression),
      })),
      waitPredicates: assignment.waitPredicates?.map(entry => ({ ...entry, expression: guard(entry.expression) })),
    };
  }

  async function resolveAssignmentSelections(assignment: VideTrace["assignments"][number], owner: string) {
    let hasBounds = false;
    const parameterIds = new Set<number>();
    mapAssignmentSelections(assignment, selection => {
      hasBounds = true;
      for (const bound of selectionBounds(selection))
        remapValue(bound, { get: id => { parameterIds.add(id); return id; } });
      return selection;
    });
    if (!hasBounds) return;
    const values = new Map(await Promise.all([...parameterIds].map(async id => {
      const declaration = declarations.get(id);
      const value = declaration?.packageParameterValue ?? declaration?.enumValue ?? await parameter(id, owner);
      return [id, value] as const;
    })));
    const result = mapAssignmentSelections(assignment, selection => resolveBoundSelection(selection, values));
    for (const [id, value] of values)
      if (value && declarations.has(id)) declarations.get(id)!.parameterValue = value;
    return result;
  }

  async function resolve<
    T extends { interfacePath?: string; interfaceIndex?: AssignmentValue },
  >(
    operand: T,
    owner: string,
    indices: ReadonlyMap<string, number>,
  ): Promise<T> {
    if (!operand.interfacePath || !operand.interfaceIndex) return operand;
    const parameters = new Set<number>();
    const specialized = remapValue(
      operand.interfaceIndex,
      {
        get(id: number) {
          parameters.add(id);
          return id;
        },
      },
      undefined,
      indices,
    );
    const values = new Map<
      number,
      NonNullable<VideTrace["signals"][number]["parameterValue"]>
    >();
    for (const id of parameters) {
      const value = await parameter(id, owner);
      if (!value) return operand;
      values.set(id, value);
    }
    const value =
      specialized &&
      evaluateTraceValue(specialized, undefined, (id) => {
        const parameter = values.get(id);
        return parameter && { ...parameter, width: parameter.bits.length };
      });
    const index = value && traceInteger(value.bits, value.signed);
    if (index === undefined || index < -0x80000000n || index > 0x7fffffffn)
      return operand;
    for (const [id, parameter] of values)
      declarations.get(id)!.parameterValue = parameter;
    const dot = operand.interfacePath.indexOf(".");
    return {
      ...operand,
      interfacePath:
        operand.interfacePath.slice(0, dot) +
        "[" +
        index +
        "]" +
        operand.interfacePath.slice(dot),
      interfaceIndex: undefined,
    };
  }
  const assignments = await Promise.all(
    trace.assignments.map(async (assignment) => {
      const owner = assignment.instance ?? instance;
      const selections = await resolveAssignmentSelections(assignment, owner);
      if (
        !selections &&
        !assignment.inputs.some((input) => input.interfaceIndex) &&
        !assignment.hierarchicalTargets?.some(
          (target) => target.interfaceIndex,
        )
      )
        return assignment;
      const indices = new Map(Object.entries(assignment.generateIndices ?? {}));
      return {
        ...assignment,
        ...selections,
        inputs: await Promise.all(
          assignment.inputs.map((input) => resolve(input, owner, indices)),
        ),
        hierarchicalTargets:
          assignment.hierarchicalTargets &&
          (await Promise.all(
            assignment.hierarchicalTargets.map((target) =>
              resolve(target, owner, indices),
            ),
          )),
      };
    }),
  );
  await Promise.all(
    [...declarations.values()].map(async (signal) => {
      if (signal.instanceParameter && !signal.parameterValue) {
        const value = await parameter(signal.id, instance);
        if (value) signal.instanceParameterValue = value;
      }
    }),
  );
  return { ...trace, assignments, signals: [...declarations.values()] };
}

function selectInterfaceAssignments(
  trace: VideTrace,
  direction: TraceDirection,
  path: string,
): VideTrace {
  const assignments = trace.assignments.filter((assignment) => {
    const operands =
      direction === "drivers"
        ? assignment.hierarchicalTargets
        : assignment.inputs;
    const aliases = operands?.filter(
      (operand) => operand.signal === trace.root && operand.interfacePath,
    );
    return (
      !aliases?.length ||
      aliases.some(
        (operand) => operand.interfaceIndex || operand.interfacePath === path,
      )
    );
  });
  const graph = { ...trace, assignments };
  const reachable = traceDistances(graph, direction);
  return {
    ...graph,
    assignments: assignments.filter((assignment) =>
      (direction === "drivers"
        ? assignment.targets
        : assignment.inputs.map(({ signal }) => signal)
      ).some((signal) => reachable.has(signal)),
    ),
  };
}

type OperandBinding = Pick<
  DesignHierarchicalAccess,
  "line" | "column" | "signal" | "instance" | "write"
> & {
  uri: string;
  owner: string;
  component?: number;
  shape?: { width: number; twoState: boolean };
};

async function operandBindings(
  trace: VideTrace,
  owner: string,
  design: DesignSession,
  sourceUri: (file: string) => string,
): Promise<OperandBinding[]> {
  if (
    design.kind !== "kdb" &&
    !design.interfaceMember &&
    !design.interfaceMembers
  )
    return [];
  const declarations = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const references: OperandBinding[] = [];
  for (const assignment of trace.assignments) {
    for (const [write, operands] of [
      [false, assignment.inputs],
      [true, assignment.hierarchicalTargets ?? []],
    ] as const) {
      for (const operand of operands) {
        const signal = declarations.get(operand.signal);
        if (
          !signal?.declaration ||
          operand.interfaceIndex ||
          (!operand.interfacePath && !operand.hierarchicalPath)
        )
          continue;
        const scope = assignment.instance ?? owner;
        const part = operand.interfaceComponent;
        const members =
          part &&
          operand.interfacePath &&
          (await design
            .interfaceMembers?.(scope, operand.interfacePath)
            .catch(() => undefined));
        const member = operand.interfacePath
          ? part
            ? members && members.length === part[1]
              ? members[part[0]]
              : undefined
            : await design
                .interfaceMember?.(scope, operand.interfacePath)
                .catch(() => undefined)
          : await resolveKdbOperand(
              design,
              scope,
              operand,
              signal.name,
              trace,
              assignment,
              sourceUri,
            );
        if (
          !member?.file ||
          !member.instance ||
          (part &&
            (!Number.isInteger(member.interfaceWidth) ||
              member.interfaceWidth! < 1 ||
              member.interfaceTwoState === undefined)) ||
          member.interfaceRange?.[0] !== operand.interfaceRange?.[0] ||
          member.interfaceRange?.[1] !== operand.interfaceRange?.[1] ||
          member.fullname !== member.instance + "." + signal.name ||
          sourceUri(member.file) !== signal.declaration.uri ||
          member.line !== signal.declaration.range.start.line + 1
        )
          continue;
        const {
          uri,
          range: { start },
        } = operand.location;
        references.push({
          owner: assignment.instance ?? owner,
          uri,
          line: start.line + 1,
          column: (operand.byteColumn ?? start.character) + 1,
          instance: member.instance,
          signal: signal.name,
          write,
          component: part?.[0],
          shape: part && {
            width: member.interfaceWidth!,
            twoState: member.interfaceTwoState!,
          },
        });
      }
    }
  }
  return references;
}

async function resolveInstanceParameter(
  design: DesignSession,
  sourceUri: (file: string) => string,
  owner: string,
  signal: VideTrace["signals"][number],
) {
  const declaration = signal.declaration;
  if (!declaration) return;
  for (let scope = signal.instance ?? owner; scope; ) {
    const record = await design
      .resolve(scope + "." + signal.name)
      .catch(() => undefined);
    if (record) {
      if (
        record.kind === "npiParameter" &&
        record.instance === scope &&
        record.parameterValue &&
        sourceUri(record.file) === declaration.uri &&
        record.line === declaration.range.start.line + 1
      )
        return record.parameterValue;
      return;
    }
    if (signal.instance) return;
    const node = await design.resolve(scope).catch(() => undefined);
    if (node?.kind !== "npiGenScope") return;
    scope = await design.parent(scope).catch(() => "");
  }
}

async function resolveKdbOperand(
  design: DesignSession,
  owner: string,
  operand: {
    hierarchicalPath?: string[];
    hierarchicalIndices?: [number, AssignmentValue][];
  },
  signal: string,
  trace: VideTrace,
  assignment: VideTrace["assignments"][number],
  sourceUri: (file: string) => string,
) {
  const { hierarchicalPath: path, hierarchicalIndices } = operand;
  if (design.kind !== "kdb" || !path?.length || path.length > 64) return;
  const indices = new Map(hierarchicalIndices);
  const scopes: string[] = [];
  for (const [position, segment] of path.entries()) {
    const parsed =
      /^([a-zA-Z_][\w$]*)(?:\[(-?\d+|[a-zA-Z_][\w$]*|\?)\])?$/.exec(segment);
    if (!parsed) return;
    const [, name, index] = parsed;
    if (!index || /^-?\d+$/.test(index)) {
      scopes.push(segment);
      continue;
    }
    const expression = indices.get(position);
    let value;
    if (index === "?") {
      if (!expression) return;
      const parameters = new Set<number>();
      remapValue(expression, {
        get(id) {
          parameters.add(id);
          return id;
        },
      });
      const values = new Map(
        await Promise.all(
          [...parameters].map(async (id) => {
            const parameter = trace.signals.find(
              (candidate) => candidate.id === id,
            );
            const value =
              parameter &&
              (parameter.packageParameterValue ??
                (await resolveInstanceParameter(
                  design,
                  sourceUri,
                  owner,
                  parameter,
                )));
            return [
              id,
              value && { ...value, width: value.bits.length },
            ] as const;
          }),
        ),
      );
      value = evaluateTraceValue(expression, undefined, (id) => values.get(id));
    } else {
      const parameters = trace.signals.filter(
        (candidate) =>
          candidate.name === index &&
          (candidate.instanceParameter || candidate.packageParameterValue) &&
          assignment.inputs.some(
            (input) => input.signal === candidate.id && !input.hierarchical,
          ),
      );
      if (parameters.length !== 1) return;
      const parameter = parameters[0];
      value =
        parameter.packageParameterValue ??
        (await resolveInstanceParameter(design, sourceUri, owner, parameter));
    }
    const resolved = value && traceInteger(value.bits, value.signed);
    if (
      resolved === undefined ||
      resolved < -2147483648n ||
      resolved > 2147483647n
    )
      return;
    scopes.push(`${name}[${resolved}]`);
  }
  async function memberAt(instance: string) {
    const fullname = instance + "." + signal;
    const member = await design.resolve(fullname).catch(() => undefined);
    if (member?.fullname === fullname && member.instance === instance)
      return member;
  }
  const local = await memberAt([owner, ...scopes].join("."));
  if (local) return local;
  const [qualifier, ...children] = scopes;
  const ancestors = owner.split(".");
  while (ancestors.length) {
    const scope = ancestors.join(".");
    const location = await design.resolve(scope).catch(() => undefined);
    // A module type can qualify an upward scope even when each instance
    // has a different name. Match the nearest elaborated scope.
    if (
      location?.fullname === scope &&
      (ancestors.at(-1) === qualifier ||
        (location.kind === "npiModule" && location.module === qualifier))
    )
      return memberAt([scope, ...children].join("."));
    ancestors.pop();
  }
}

async function hierarchicalLoad(
  trace: VideTrace,
  instance: string,
  read: DesignHierarchicalAccess,
  declaration: VideTrace["signals"][number]["declaration"],
  design: DesignSession,
  sourceUri: (file: string) => string,
): Promise<VideTrace | undefined> {
  const active = await applyGenerateBranches(
    trace,
    instance,
    design,
    "drivers",
    sourceUri,
  );
  const drivers = bindHierarchicalOperands(active, instance, design, sourceUri);
  const source = drivers.signals.find(
    (signal) =>
      signal.instance === read.instance &&
      signal.name === read.signal &&
      JSON.stringify(signal.declaration) === JSON.stringify(declaration),
  );
  if (!source) return;
  const uri = sourceUri(read.file);
  const assignments = drivers.assignments.filter((assignment) =>
    assignment.inputs.some(
      (input) =>
        input.signal === source.id &&
        input.hierarchical &&
        input.location.uri === uri &&
        input.location.range.start.line === read.line - 1 &&
        (input.byteColumn ?? input.location.range.start.character) ===
          read.column - 1,
    ),
  );
  if (!assignments.length) return;
  const retained = new Set(
    assignments.flatMap(({ targets, inputs }) => [
      ...targets,
      ...inputs.map(({ signal }) => signal),
    ]),
  );
  return {
    ...drivers,
    root: source.id,
    signals: drivers.signals.filter(({ id }) => retained.has(id)),
    assignments,
    frontier: drivers.frontier.filter(({ signal }) => retained.has(signal)),
  };
}

function bindHierarchicalOperands(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  sourceUri: (file: string) => string,
  targetRoot?: Port,
  interfaceReferences: readonly OperandBinding[] = [],
): VideTrace {
  if (
    !trace.assignments.some(
      (assignment) =>
        assignment.hierarchicalTargets?.length ||
        assignment.inputs.some((input) => input.hierarchical),
    )
  )
    return trace;
  const site = (
    owner: string,
    uri: string,
    line: number,
    column: number,
    signal: string,
    write: boolean,
    component?: number,
  ) => JSON.stringify([owner, uri, line, column, signal, write, component]);
  const references = new Map<
    string,
    Pick<OperandBinding, "instance" | "shape"> | null
  >();
  const elaboratedReferences = design.hierarchicalAccesses?.(instance) ?? [];
  for (const read of [
    ...elaboratedReferences.map((read) => ({
      ...read,
      owner: instance,
      uri: sourceUri(read.file),
    })),
    ...interfaceReferences,
  ]) {
    const location = site(
      read.owner,
      read.uri,
      read.line - 1,
      read.column - 1,
      read.signal,
      read.write,
      "component" in read ? read.component : undefined,
    );
    const previous = references.get(location);
    const shape = "shape" in read ? read.shape : undefined;
    references.set(
      location,
      previous === undefined ||
        (previous?.instance === read.instance &&
          previous.shape?.width === shape?.width &&
          previous.shape?.twoState === shape?.twoState)
        ? { instance: read.instance, shape }
        : null,
    );
  }
  const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
  const localIds = new Map(trace.signals.map(({ id }) => [id, id]));
  const frontier = trace.frontier.map((item) => ({ ...item }));
  const scoped = new Map<string, number>();
  let next = Math.max(...signals.keys()) + 1;
  const bind = (
    operand: {
      signal: number;
      location: VideTrace["assignments"][number]["location"];
      byteColumn?: number;
      interfaceComponent?: [number, number];
    },
    write: boolean,
    owner: string,
  ) => {
    const signal = signals.get(operand.signal);
    if (!signal) return undefined;
    const { line, character } = operand.location.range.start;
    const member = references.get(
      site(
        owner,
        operand.location.uri,
        line,
        operand.byteColumn ?? character,
        signal.name,
        write,
        operand.interfaceComponent?.[0],
      ),
    );
    if (!member) return undefined;
    const scope = member.instance;
    const identity = JSON.stringify([signal.id, scope]);
    const id = scoped.get(identity) ?? next++;
    scoped.set(identity, id);
    signals.set(id, { ...signal, id, instance: scope });
    return { id, shape: member.shape };
  };
  const assignments = trace.assignments.flatMap((assignment) => {
    const owner = assignment.instance ?? instance;
    const scopedIds = new Map<number | string, number>();
    let unresolved = false;
    const inputs = assignment.inputs.flatMap((input) => {
      if (!input.hierarchical) return [input];
      const member = bind(input, false, owner);
      if (!member) {
        unresolved = true;
        return [];
      }
      if (input.sourceOffset !== undefined) {
        const part = input.interfaceComponent;
        scopedIds.set(
          part ? componentKey(input.sourceOffset, part[0]) : input.sourceOffset,
          member.id,
        );
      }
      const { hierarchicalPath, hierarchicalIndices, ...bound } = input;
      return [{ ...bound, signal: member.id }];
    });
    const originalTargets = new Set(
      assignment.hierarchicalTargets?.map(({ signal }) => signal),
    );
    const shapes = new Map<number, NonNullable<OperandBinding["shape"]>>();
    const hierarchicalTargets = assignment.hierarchicalTargets?.flatMap(
      (target) => {
        const member = bind(target, true, owner);
        if (member) {
          if (target.interfaceComponent && member.shape)
            shapes.set(target.interfaceComponent[0], member.shape);
          const { hierarchicalPath, hierarchicalIndices, ...bound } = target;
          return [{ ...bound, signal: member.id }];
        }
        for (const input of inputs)
          frontier.push({
            signal: input.signal,
            reason: "unresolvedHierarchicalWrite",
          });
        return [];
      },
    );
    const targets = [
      ...assignment.targets.filter((target) => !originalTargets.has(target)),
      ...(hierarchicalTargets?.map(({ signal }) => signal) ?? []),
    ];
    if (unresolved) {
      for (const signal of targets)
        frontier.push({ signal, reason: "unresolvedHierarchicalRead" });
    }
    const bound: VideTrace["assignments"][number] = {
      ...assignment,
      inputs,
      targets,
      hierarchicalTargets,
      hasUnresolvedOperands: unresolved || assignment.hasUnresolvedOperands,
      continuousVariableDelay: unresolved ? undefined : remapVariableDelay(assignment.continuousVariableDelay, localIds),
      continuousDelayExpression: unresolved ? undefined :
        remapDelayExpression(assignment.continuousDelayExpression, localIds, scopedIds),
      continuousDelayTuple: unresolved ? undefined : remapDelayTuple(assignment.continuousDelayTuple, localIds, scopedIds),
      delayedNonblockingValue: unresolved ? undefined :
        remapDelayExpression(assignment.delayedNonblockingValue, localIds, scopedIds),
      unresolvedControlOnly: unresolved
        ? undefined
        : assignment.unresolvedControlOnly,
      value:
        !unresolved && assignment.value
          ? remapValue(assignment.value, localIds, scopedIds)
          : undefined,
      wordRead: unresolved
        ? undefined
        : remapWordRead(assignment.wordRead, localIds, scopedIds),
      fieldRead: unresolved
        ? undefined
        : remapFieldRead(assignment.fieldRead, localIds),
      targetField: unresolved
        ? undefined
        : remapFieldRead(assignment.targetField, localIds),
      fieldValue:
        !unresolved && assignment.fieldValue
          ? remapValue(assignment.fieldValue, localIds, scopedIds)
          : undefined,
      targetIndex:
        !unresolved && assignment.targetIndex
          ? remapValue(assignment.targetIndex, localIds, scopedIds)
          : undefined,
      guards: assignment.guards?.map((guard) => ({
        ...guard,
        expression: unresolved
          ? null
          : guard.expression && remap(guard.expression, localIds, scopedIds),
      })),
      waitPredicates: unresolved
        ? undefined
        : remapWaitPredicates(assignment.waitPredicates, localIds),
    };
    if (
      assignment.hierarchicalTargets?.some(
        (target) => target.interfaceComponent,
      )
    )
      return splitCompoundWrite(bound, shapes, frontier);
    return [bound];
  });
  const scopedRoot =
    targetRoot && signals.get(trace.root)?.name === targetRoot.signal
      ? scoped.get(JSON.stringify([trace.root, targetRoot.instance]))
      : undefined;
  const root = scopedRoot ?? trace.root;
  const retained = new Set([root]);
  for (const { targets, inputs } of assignments) {
    for (const id of targets) retained.add(id);
    for (const { signal } of inputs) retained.add(signal);
  }
  for (const item of frontier)
    if (!retained.has(item.signal)) item.signal = root;
  return {
    ...trace,
    root,
    signals: [...signals.values()].filter(({ id }) => retained.has(id)),
    assignments: assignments.filter((assignment) => assignment.targets.length),
    frontier,
  };
}

function splitCompoundWrite(
  assignment: VideTrace["assignments"][number],
  shapes: ReadonlyMap<number, NonNullable<OperandBinding["shape"]>>,
  frontier: VideTrace["frontier"],
): VideTrace["assignments"] {
  const parts = assignment.hierarchicalTargets ?? [];
  const size = [...shapes.values()].reduce(
    (total, { width }) => total + width,
    0,
  );
  const complete =
    parts.length >= 2 &&
    parts.length === shapes.size &&
    parts.every(
      (target, index) =>
        target.interfaceComponent?.[0] === index &&
        target.interfaceComponent[1] === parts.length,
    );
  if (!complete || size > 4096) {
    for (const signal of assignment.targets)
      frontier.push({ signal, reason: "unresolvedHierarchicalWrite" });
    return [
      {
        ...assignment,
        hasUnresolvedOperands: true,
        unresolvedControlOnly: undefined,
        value: undefined,
      },
    ];
  }
  const packed: AssignmentValue | undefined = assignment.value && {
    op: "cast",
    args: [size, false, false, assignment.value],
  };
  let end = size;
  return parts.map((part, index) => {
    const { width, twoState } = shapes.get(index)!;
    const left = end - 1;
    end -= width;
    const slice: AssignmentValue | undefined = packed && {
      op: "slice",
      args: [packed, left, end],
    };
    const range = part.interfaceRange;
    const overlaps = parts.some((other, otherIndex) => {
      if (otherIndex === index || part.signal !== other.signal) return false;
      const otherRange = other.interfaceRange;
      return (
        !range ||
        !otherRange ||
        (Math.min(...range) <= Math.max(...otherRange) &&
          Math.min(...otherRange) <= Math.max(...range))
      );
    });
    return {
      ...assignment,
      targets: [part.signal],
      hierarchicalTargets: [part],
      targetRange: range,
      overlappingModportWrite: overlaps ? true : undefined,
      value:
        slice && twoState
          ? { op: "cast", args: [width, false, true, slice] }
          : slice,
    };
  });
}

export async function bindModuleGenerateBranches(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  sourceUri: (file: string) => string,
) {
  const bound = await bindGenerateAssignments(
    trace,
    instance,
    design,
    "drivers",
    sourceUri,
  );
  return applyGenerateBranches(bound, instance, design, "drivers", sourceUri);
}

async function applyGenerateBranches(
  trace: VideTrace,
  instance: string,
  design: DesignSession,
  direction: TraceDirection,
  sourceUri: (file: string) => string,
): Promise<VideTrace> {
  if (!trace.assignments.some((item) => item.generateBranches?.length))
    return trace;
  const labelKey = ({ uri, name, line, byteColumn }: GenerateLabel) =>
    JSON.stringify([uri, name, line, byteColumn]);
  const sites = design.generateLabels?.(instance) ?? [];
  const elaborated = new Set(
    sites
      .filter(({ unnamed }) => !unnamed)
      .map(({ file, name, line, column }) =>
        labelKey({
          uri: sourceUri(file),
          name,
          line: line - 1,
          byteColumn: column - 1,
        }),
      ),
  );
  const unnamedSites = sites
    .filter(({ unnamed }) => unnamed)
    .map((site) => ({
      ...site,
      uri: sourceUri(site.file),
      line: site.line - 1,
      column: site.column - 1,
    }));
  const uncertain = new Set<VideTrace["assignments"][number]>();
  const assignments: VideTrace["assignments"] = [];
  const kdbLabels = new Map<string, Promise<string | undefined>>();
  const kdbScopes = new Map<string, Promise<Location[]>>();
  function selectedInDesign(label: GenerateLabel, scope: string) {
    const { blockEnd } = label;
    if (design.kind !== "kdb") {
      if (label.name)
        return elaborated.has(labelKey(label)) ? scope : undefined;
      if (!blockEnd) return;
      const [endLine, endColumn] = blockEnd;
      const matches = unnamedSites.filter(
        ({ uri, line, column }) =>
          uri === label.uri &&
          (line > label.line ||
            (line === label.line && column >= label.byteColumn)) &&
          (line < endLine || (line === endLine && column < endColumn)),
      );
      return matches.length === 1 ? scope : undefined;
    }
    if (!label.name) {
      if (!hasUniqueGenerateLine(label)) return;
      let children = kdbScopes.get(scope);
      if (!children) {
        children = (async () => {
          const records = await design.children(scope, true).catch(() => []);
          if (records.length >= 1500) return [];
          const scopes = records.filter(
            ({ kind, fullname }) =>
              kind === "npiGenScope" && fullname.startsWith(scope + "."),
          );
          if (scopes.length > 256) return [];
          return (
            await Promise.all(
              scopes.map(({ fullname }) =>
                design.resolve(fullname).catch(() => undefined),
              ),
            )
          ).filter((record): record is Location => !!record);
        })();
        kdbScopes.set(scope, children);
      }
      return children.then((records) => {
        const matches = records.filter((record) =>
          generateSourceLineMatches(label, record, sourceUri),
        );
        return matches.length === 1 ? matches[0].fullname : undefined;
      });
    }
    const fullname = scope + "." + label.name;
    const key = JSON.stringify([fullname, labelKey(label)]);
    let resolved = kdbLabels.get(key);
    if (!resolved) {
      resolved = design.resolve(fullname).then(
        (object) =>
          object?.fullname === fullname &&
          generateSourceLineMatches(label, object, sourceUri)
            ? fullname
            : undefined,
        () => undefined,
      );
      kdbLabels.set(key, resolved);
    }
    return resolved;
  }
  for (const assignment of trace.assignments) {
    let scope = instance;
    let resolved = true;
    let excluded = false;
    for (const branch of assignment.generateBranches ?? []) {
      if (branch.loopScope) {
        resolved = false;
        break;
      }
      const selected =
        branch.selected && (await selectedInDesign(branch.selected, scope));
      let alternative = false;
      for (const site of branch.alternatives)
        if (await selectedInDesign(site, scope)) {
          alternative = true;
          break;
        }
      // Absence alone gives no proof. An elaborated sibling proves exclusion
      // only when both alternatives have source locations.
      if (branch.selected && !selected && alternative) {
        excluded = true;
        break;
      }
      if (!selected || alternative) resolved = false;
      if (design.kind === "kdb") {
        if (!resolved) break;
        scope = selected!;
      }
    }
    if (excluded) continue;
    if (!resolved) uncertain.add(assignment);
    if (trace.scope === "module") {
      if (resolved)
        assignments.push({
          ...assignment,
          instance: assignment.instance ?? scope,
        });
    } else {
      assignments.push(assignment);
    }
  }
  if (trace.scope === "module")
    return {
      ...trace,
      assignments,
      diagnostics: uncertain.size
        ? [...(trace.diagnostics ?? []), "unresolvedGenerateBranch"]
        : trace.diagnostics,
    };
  if (assignments.length === trace.assignments.length && !uncertain.size)
    return trace;
  const distances = traceDistances({ ...trace, assignments }, direction);
  const retainedSignals = new Set(distances.keys());
  const frontier = trace.frontier.filter((item) => distances.has(item.signal));
  const connected = assignments.flatMap((assignment) => {
    const inputs = assignment.inputs.map(({ signal }) => signal);
    const starts = direction === "drivers" ? assignment.targets : inputs;
    const reachable = starts.find((id) => distances.has(id));
    if (reachable === undefined) return [];
    for (const id of [...assignment.targets, ...inputs])
      retainedSignals.add(id);
    if (uncertain.has(assignment)) {
      frontier.push({ signal: reachable, reason: "unresolvedGenerateBranch" });
      return [
        {
          ...assignment,
          hasUnresolvedOperands: true,
          unresolvedControlOnly: undefined,
        },
      ];
    }
    return [assignment];
  });
  return {
    ...trace,
    signals: trace.signals.filter(({ id }) => retainedSignals.has(id)),
    assignments: connected,
    frontier,
  };
}

function traceDistances(trace: VideTrace, direction: TraceDirection) {
  const edges = new Map<number, Set<number>>();
  for (const assignment of trace.assignments) {
    const inputs = assignment.inputs.map(({ signal }) => signal);
    const [starts, ends] =
      direction === "drivers"
        ? [assignment.targets, inputs]
        : [inputs, assignment.targets];
    for (const start of starts) {
      const neighbors = edges.get(start) ?? new Set<number>();
      for (const end of ends) neighbors.add(end);
      edges.set(start, neighbors);
    }
  }
  const distances = new Map([[trace.root, 0]]);
  for (const [signal, distance] of distances) {
    for (const next of edges.get(signal) ?? []) {
      if (!distances.has(next)) distances.set(next, distance + 1);
    }
  }
  return distances;
}
