// SPDX-License-Identifier: MPL-2.0

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { VideTrace } from "./rtl-trace";
import { evaluateGuard } from "./rtl-trace-candidates";
import { evaluateTraceValue, normalizeBits, type TraceOperand } from "./rtl-trace-values";

type Assignment = VideTrace["assignments"][number];
type Location = Assignment["location"];
type Trace = Pick<VideTrace, "root" | "signals" | "assignments" | "scope" | "frontier">;
type Guard = NonNullable<Assignment["guards"]>[number];
type Condition = { text?: string; takenWhenTrue: boolean; source: Location };
type RtlAction = { signal: string; source: Location; text?: string; value?: string; outputConnections: string[] };

export type FsmRtlEvidence = Awaited<ReturnType<typeof inspectFsmRtl>>;
export type FsmRtlQuery = (operation: AbortSignal, direction: "drivers" | "loads", signal?: string) => Promise<Trace>;

function findFsmPortLinks(trace: Trace, direction: "upstream" | "downstream") {
  const signals = new Map(trace.signals.map(signal => [signal.id, signal]));
  const root = signals.get(trace.root);
  if (!root?.instance) return [];
  const byTarget = new Map<number, Assignment[]>();
  type Dependency = { from: number; to: number; assignment: Assignment };
  const dependencies = new Map<number, Dependency[]>();
  for (const assignment of trace.assignments) {
    if (assignment.hasUnresolvedOperands || assignment.targets.length !== 1) continue;
    const target = assignment.targets[0];
    if (!byTarget.has(target)) byTarget.set(target, []);
    byTarget.get(target)!.push(assignment);
    for (const input of new Set(assignment.inputs.filter(input => input.kind !== "trigger").map(input => input.signal))) {
      const key = direction === "upstream" ? target : input;
      if (!dependencies.has(key)) dependencies.set(key, []);
      dependencies.get(key)!.push({ from: input, to: target, assignment });
    }
  }
  const name = (id: number) => {
    const signal = signals.get(id)!;
    return [signal.instance, signal.name].filter(Boolean).join(".");
  };
  function hasStateDispatch(target: number, assignment: Assignment) {
    const rhs = assignment.value ?? assignment.delayedNonblockingValue?.[0];
    const localNext = rhs?.op === "signal" && signals.get(rhs.args)?.instance === signals.get(target)?.instance;
    const writers = [...(byTarget.get(target) ?? []), ...(localNext ? byTarget.get(rhs.args) ?? [] : [])];
    return writers.some(writer => {
      if (!writer.inputs.some(input => input.signal === target && input.kind === "control")) return false;
      const value = writer.value ?? writer.delayedNonblockingValue?.[0];
      if (!value) return false;
      return evaluateTraceValue(value, undefined, id => {
        const input = signals.get(id);
        const constant = input?.enumValue ?? input?.instanceParameterValue ?? input?.parameterValue ?? input?.packageParameterValue;
        return constant && { ...constant, width: constant.bits.length };
      })?.bits !== undefined;
    });
  }
  type Hop = { from: string; to: string; kind: Assignment["kind"]; source: Location };
  const links = new Map<number, { signal: string; direction: typeof direction; path: Hop[] }>();
  const sequential = (assignment: Assignment) => assignment.kind === "nonblocking" &&
    assignment.inputs.some(input => input.kind === "trigger" && (input.edge === "rising" || input.edge === "falling"));
  const stateRegister = (id: number) => byTarget.get(id)?.some(assignment =>
    sequential(assignment) && hasStateDispatch(id, assignment));
  const queue: { id: number; crossedPort: boolean; path: Hop[] }[] = [{ id: trace.root, crossedPort: false, path: [] }];
  const seen = new Set([trace.root + "/false"]);
  for (let index = 0; index < queue.length; index++) {
    const { id, crossedPort, path } = queue[index];
    for (const { from, to, assignment } of dependencies.get(id) ?? []) {
      const other = direction === "upstream" ? from : to;
      const instance = signals.get(other)?.instance;
      if (other === id || !instance || other === trace.root) continue;
      const hop = { from: name(from), to: name(to), kind: assignment.kind, source: assignment.location };
      const nextPath = direction === "upstream" ? [hop, ...path] : [...path, hop];
      if (direction === "downstream" && assignment.kind === "nonblocking") {
        if (crossedPort && instance !== root.instance && !links.has(other) &&
            sequential(assignment) && hasStateDispatch(other, assignment)) {
          links.set(other, { signal: name(other), direction, path: nextPath });
        }
        continue;
      }
      const enterRootStorage = direction === "upstream" && id === trace.root && sequential(assignment);
      if (!enterRootStorage && !["port", "continuous", "blocking"].includes(assignment.kind)) continue;
      const crossed = crossedPort || (assignment.kind === "port" && signals.get(id)?.instance !== instance);
      // An upstream sequential producer terminates the combinational path, even
      // when its writes are not sufficient to recognize it as an FSM.
      if (direction === "upstream" && byTarget.get(other)?.some(write => write.kind === "nonblocking")) {
        if (crossed && instance !== root.instance && !links.has(other) && stateRegister(other)) {
          links.set(other, { signal: name(other), direction, path: nextPath });
        }
        continue;
      }
      const key = other + "/" + crossed;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ id: other, crossedPort: crossed, path: nextPath });
    }
  }
  return [...links.values()];
}

export async function inspectFsmRtl(query: FsmRtlQuery, width: number | undefined, labels: Record<string, string> | ((width: number) => Record<string, string>), operation: AbortSignal) {
  const drivers = await query(operation, "drivers");
  const range = drivers.signals.find(signal => signal.id === drivers.root)?.packedRange;
  width ??= range ? Math.abs(range[0] - range[1]) + 1 : undefined;
  if (width === undefined || !Number.isSafeInteger(width) || width < 1)
    throw Error("Could not resolve the RTL state signal width.");
  const names = typeof labels === "function" ? labels(width) : labels;
  const loads = await query(operation, "loads").catch(error => {
    operation.throwIfAborted();
    return { error: error instanceof Error ? error.message : String(error) };
  });
  const result = await extractFsmRtl(drivers, width, names, operation, "error" in loads ? undefined : loads);
  return { ...result, width, ...("error" in loads && { actionsError: loads.error }) };
}

export async function extractFsmRtl(
  trace: Trace, width: number, labels: Record<string, string>, operation: AbortSignal, loads?: Trace,
) {
  const declarations = new Map(trace.signals.map(signal => [signal.id, signal]));
  const root = declarations.get(trace.root);
  if (!root) throw Error("The RTL trace has no current-state declaration.");
  const constants = new Map<number, TraceOperand>();
  for (const signal of trace.signals) {
    const constant = signal.enumValue ?? signal.instanceParameterValue ?? signal.parameterValue ?? signal.packageParameterValue;
    if (constant) constants.set(signal.id, { ...constant, width: constant.bits.length });
  }
  const writes = (id: number) => trace.assignments.filter(assignment => assignment.targets.includes(id));
  const entireValue = (assignment: Assignment) => assignment.targets.length === 1 &&
    !assignment.targetRange && !assignment.targetCoordinates && !assignment.targetField &&
    !assignment.targetIndex && !assignment.targetElementIndex && !assignment.targetIndexedPart &&
    !assignment.hasUnresolvedOperands && (assignment.value ?? assignment.delayedNonblockingValue?.[0]);
  const stateWrites = writes(root.id);
  const aliases = new Set(stateWrites.flatMap(assignment => {
    const value = entireValue(assignment);
    if (!value || value.op !== "signal" || value.args === root.id || constants.has(value.args)) return [];
    const next = declarations.get(value.args);
    return next && next.instance === root.instance && writes(next.id).some(writer => writer.kind === "blocking" || writer.kind === "continuous")
      ? [next.id] : [];
  }));
  const nextId = aliases.size === 1 ? [...aliases][0] : undefined;
  const fullName = (id: number) => {
    const signal = declarations.get(id);
    return signal && [signal.instance, signal.name].filter(Boolean).join(".");
  };
  const storage = stateWrites.filter(assignment => assignment.kind === "nonblocking");
  const triggers = new Map<string, { signal: string; edge: "rising" | "falling" }>();
  for (const assignment of storage) {
    for (const input of assignment.inputs) {
      if (input.kind !== "trigger" || (input.edge !== "rising" && input.edge !== "falling")) continue;
      const signal = fullName(input.signal);
      if (signal) triggers.set(signal + "/" + input.edge, { signal, edge: input.edge });
    }
  }
  const stateRead = (bits: string, id: number): TraceOperand | undefined =>
    id === root.id ? { bits, width, signed: root.signed, range: root.packedRange } : constants.get(id);
  const labelsByBits = new Map(Object.entries(labels));
  const nextWrites = nextId === undefined ? [] : writes(nextId);
  const transfers = stateWrites.filter(assignment => {
    const value = entireValue(assignment);
    return value && value.op === "signal" && value.args === nextId;
  });
  const writers = [...stateWrites, ...nextWrites];
  for (const assignment of writers) {
    const value = entireValue(assignment);
    if (!value) continue;
    const bits = normalizeBits(evaluateTraceValue(value, width, id => constants.get(id))?.bits, width);
    if (!bits || labelsByBits.has(bits)) continue;
    const declaration = value.op === "signal" ? declarations.get(value.args) : undefined;
    labelsByBits.set(bits, declaration?.name ?? bits);
  }
  const files = new Map<string, Promise<string[]>>();
  async function sourceText(location: Location) {
    if (!location.uri.startsWith("file:") || !location.range.end) return;
    let lines = files.get(location.uri);
    if (!lines) {
      lines = readFile(fileURLToPath(location.uri), { encoding: "utf8", signal: operation })
        .then(text => text.split(/\r?\n/), () => []);
      files.set(location.uri, lines);
    }
    const source = await lines;
    const { start, end } = location.range;
    const selected = source.slice(start.line, end.line + 1);
    if (!selected.length) return;
    selected[selected.length - 1] = selected.at(-1)!.slice(0, end.character);
    selected[0] = selected[0].slice(start.character);
    return selected.join(" ").trim().replace(/\s+/g, " ");
  }
  const candidates: {
    from: string; to: string; source: Location;
    storageDelayFs?: string;
    conditions: Condition[];
    overriddenBy?: { conditions: Condition[]; source: Location }[];
    hold?: "explicit" | "implicit";
    actions?: RtlAction[];
  }[] = [];
  const unresolved = new Set<Assignment>();
  const controls = new Set<string>();
  function selectGuards(assignment: Assignment, from: string): Guard[] | null | undefined {
    const conditions: Guard[] = [];
    let unresolved = false;
    for (const guard of assignment.guards ?? []) {
      if (!guard.expression) {
        unresolved = true;
        continue;
      }
      let readsState = false;
      let missingConstant = false;
      const value = evaluateGuard(guard.expression, id => {
        readsState ||= id === root.id;
        const declaration = declarations.get(id);
        missingConstant ||= !constants.has(id) && !!(declaration?.enumValueUnavailable ||
          declaration?.packageParameterValueUnavailable || declaration?.instanceParameter);
        return stateRead(from, id);
      });
      if (value !== undefined && (value === 1) !== guard.takenWhenTrue) return null;
      if (value === undefined) {
        const expression = guard.expression;
        const caseSelector = expression.op === "value" && (expression.args.op === "caseMatch" ||
          (expression.args.op === "binary" && expression.args.args[0].startsWith("caseItem")));
        unresolved ||= missingConstant || (readsState && caseSelector);
        conditions.push(guard);
      }
    }
    return unresolved ? undefined : conditions;
  }
  const conditionText = (guards: Guard[]) => Promise.all(guards.map(async guard => ({
    text: await sourceText(guard.location), takenWhenTrue: guard.takenWhenTrue, source: guard.location,
  })));
  const process = (assignment: Assignment) => JSON.stringify([assignment.instance, assignment.process]);
  function orderedWrites(assignments: Assignment[]) {
    const first = assignments[0];
    if (!first?.process || trace.frontier?.some(stop => first.targets.includes(stop.signal)) ||
        !assignments.every(assignment =>
      assignment.kind === first.kind && process(assignment) === process(first) &&
      assignment.linearWriteOrder !== undefined && entireValue(assignment) &&
      assignment.delayedNonblockingValue?.[1] === first.delayedNonblockingValue?.[1] &&
      !(assignment.kind === "blocking" && assignment.inputs.some(input =>
        input.kind === "control" && assignment.targets.includes(input.signal))))) return [];
    if (new Set(assignments.map(assignment => assignment.linearWriteOrder)).size !== assignments.length) return [];
    return assignments.slice().sort((a, b) => a.linearWriteOrder! - b.linearWriteOrder!);
  }
  const orderedState = orderedWrites(stateWrites);
  const orderedNext = orderedWrites(nextWrites);
  const later = (assignment: Assignment, ordered: Assignment[]) => {
    const index = ordered.indexOf(assignment);
    return index < 0 ? [] : ordered.slice(index + 1);
  };
  const atom = (guard: Guard) => JSON.stringify(guard.expression);
  function blockers(assignments: Assignment[], from: string, conditions: Guard[]) {
    const predicates = new Map(conditions.map(guard => [atom(guard), guard.takenWhenTrue]));
    return assignments.flatMap(assignment => {
      const guards = selectGuards(assignment, from);
      if (!guards || guards.some(guard => predicates.has(atom(guard)) &&
          predicates.get(atom(guard)) !== guard.takenWhenTrue)) return [];
      return [{ assignment, guards: guards.filter(guard => !predicates.has(atom(guard))) }];
    });
  }
  const sourceBlockers = (items: ReturnType<typeof blockers>) => Promise.all(items.map(async ({ assignment, guards }) => ({
    source: assignment.location, conditions: await conditionText(guards),
  })));
  function coversAll(items: ReturnType<typeof blockers>) {
    if (items.some(({ guards }) => !guards.length)) return true;
    const singles = items.filter(({ guards }) => guards.length === 1).map(({ guards }) => guards[0]);
    const identities = new Map(singles.map(guard => [atom(guard), guard.takenWhenTrue]));
    return singles.some(guard => identities.get(atom(guard)) !== guard.takenWhenTrue);
  }
  for (const assignment of writers) {
    operation.throwIfAborted();
    const value = entireValue(assignment);
    if (!value || !["nonblocking", "blocking", "continuous"].includes(assignment.kind)) {
      unresolved.add(assignment);
      continue;
    }
    if (value.op === "signal" && value.args === nextId) continue;
    const hold = value.op === "signal" && value.args === root.id;
    if (hold && !orderedState.includes(assignment) && !orderedNext.includes(assignment)) continue;
    const to = hold ? undefined : normalizeBits(evaluateTraceValue(value, width, id => constants.get(id))?.bits, width);
    if (!hold && !to) {
      unresolved.add(assignment);
      continue;
    }
    const paths = assignment.targets[0] === nextId ? transfers : [undefined];
    for (const transfer of paths) {
      const overrides = transfer ? [...later(assignment, orderedNext), ...later(transfer, orderedState)]
        : later(assignment, orderedState);
      for (const [from] of labelsByBits) {
        const transferGuards = transfer ? selectGuards(transfer, from) : [];
        const assignmentGuards = selectGuards(assignment, from);
        if (transferGuards === null || assignmentGuards === null) continue;
        if (!transferGuards || !assignmentGuards || overrides.some(writer => selectGuards(writer, from) === undefined)) {
          unresolved.add(assignment);
          continue;
        }
        const guards = [...transferGuards, ...assignmentGuards];
        const applicableOverrides = blockers(overrides, from, guards);
        if (coversAll(applicableOverrides)) continue;
        for (const input of [...(transfer?.inputs ?? []), ...assignment.inputs]) {
          if (input.kind !== "control" || input.signal === root.id || constants.has(input.signal)) continue;
          const name = fullName(input.signal);
          if (name) controls.add(name);
        }
        const conditions = await conditionText(guards);
        const storageDelayFs = (transfer ?? assignment).delayedNonblockingValue?.[1];
        candidates.push({ from, to: hold ? from : to!, source: assignment.location, conditions,
          ...(hold && { hold: "explicit" as const }),
          ...(applicableOverrides.length && { overriddenBy: await sourceBlockers(applicableOverrides) }),
          ...(storageDelayFs !== undefined && { storageDelayFs }) });
      }
    }
  }
  // A synchronous register without a matching write retains its old state.
  if (orderedState.length && orderedState[0].kind === "nonblocking" &&
      !orderedState[0].delayedNonblockingValue && triggers.size) {
    for (const [from] of labelsByBits) {
      if (orderedState.some(writer => selectGuards(writer, from) === undefined)) continue;
      const writes = blockers(orderedState, from, []);
      if (coversAll(writes)) continue;
      candidates.push({ from, to: from, source: orderedState[0].process!, conditions: [], hold: "implicit",
        ...(writes.length && { overriddenBy: await sourceBlockers(writes) }) });
    }
  }
  operation.throwIfAborted();
  const stateActions: Record<string, RtlAction[]> = {};
  if (loads) {
    const loadSignals = new Map(loads.signals.map(signal => [signal.id, signal]));
    const loadRoot = loadSignals.get(loads.root);
    const loadName = (id: number) => {
      const signal = loadSignals.get(id);
      return signal && [signal.instance, signal.name].filter(Boolean).join(".");
    };
    const edgeWriters = new Map(writers.map(writer => [JSON.stringify(writer.location), writer]));
    const guardSite = (guard: Guard) => JSON.stringify([guard.location, guard.takenWhenTrue]);
    for (const assignment of loads.assignments) {
      operation.throwIfAborted();
      const value = entireValue(assignment);
      const target = loadSignals.get(assignment.targets[0]);
      if (!value || !target || target.instance !== root.instance || target.id === loads.root ||
          loadName(target.id) === (nextId === undefined ? undefined : fullName(nextId)) ||
          !["continuous", "blocking", "nonblocking"].includes(assignment.kind) ||
          !assignment.inputs.some(input => input.signal === loads.root && input.kind !== "trigger")) continue;
      const guards = assignment.guards ?? [];
      if (guards.some(guard => !guard.expression)) continue;
      const outputConnections = [...new Set(loads.assignments.flatMap(link =>
        link.kind === "port" && link.inputs.some(input => input.signal === target.id)
          ? link.targets.map(loadName).filter((name): name is string => !!name) : []))];
      const evidence = { signal: loadName(target.id)!, source: assignment.location,
        text: await sourceText(assignment.location), outputConnections };
      const sites = guards.map(guardSite);
      const transitions = assignment.process && sites.length ? candidates.filter(candidate => {
        if (candidate.hold || candidate.from === candidate.to) return false;
        const writer = edgeWriters.get(JSON.stringify(candidate.source));
        const edgeSites = writer?.guards?.map(guardSite) ?? [];
        return writer?.process && process(writer) === process(assignment) && edgeSites.length === sites.length &&
          edgeSites.every((site, index) => site === sites[index]);
      }) : [];
      if (transitions.length) {
        for (const candidate of transitions) (candidate.actions ??= []).push(evidence);
        continue;
      }
      if (assignment.kind === "nonblocking") continue;
      const range = target.packedRange;
      const targetWidth = range ? Math.abs(range[0] - range[1]) + 1 : undefined;
      for (const [bits] of labelsByBits) {
        const operand = (id: number): TraceOperand | undefined => {
          if (id === loads.root) return { bits, width, range: loadRoot?.packedRange, signed: loadRoot?.signed };
          const signal = loadSignals.get(id);
          const constant = signal?.enumValue ?? signal?.instanceParameterValue ?? signal?.parameterValue ?? signal?.packageParameterValue;
          return constant && { ...constant, width: constant.bits.length };
        };
        if (!guards.every(guard => {
          const result = evaluateGuard(guard.expression!, operand);
          return result !== undefined && (result === 1) === guard.takenWhenTrue;
        })) continue;
        const evaluated = evaluateTraceValue(value, targetWidth, operand)?.bits;
        (stateActions[bits] ??= []).push({ ...evidence, ...(evaluated && { value: evaluated }) });
      }
    }
  }
  return {
    scope: trace.scope,
    states: Object.fromEntries(labelsByBits),
    current: { signal: fullName(root.id)!, declaration: root.declaration },
    next: nextId === undefined ? undefined : { signal: fullName(nextId)!, declaration: declarations.get(nextId)?.declaration },
    triggers: [...triggers.values()],
    portLinks: [
      ...(loads ? findFsmPortLinks(loads, "downstream") : []),
      ...findFsmPortLinks(trace, "upstream"),
    ],
    controls: [...controls],
    candidates,
    stateActions,
    unresolved: [...unresolved].map(assignment => assignment.location),
  };
}
