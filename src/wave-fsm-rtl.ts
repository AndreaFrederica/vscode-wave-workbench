// SPDX-License-Identifier: MPL-2.0

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { VideTrace } from "./rtl-trace";
import { evaluateGuard } from "./rtl-trace-candidates";
import { evaluateTraceValue, normalizeBits, type TraceOperand } from "./rtl-trace-values";

type Assignment = VideTrace["assignments"][number];
type Location = Assignment["location"];
type Trace = Pick<VideTrace, "root" | "signals" | "assignments" | "scope">;

export type FsmRtlEvidence = Awaited<ReturnType<typeof extractFsmRtl>>;
export type FsmRtlQuery = (operation: AbortSignal) => Promise<Trace>;

export async function extractFsmRtl(
  trace: Trace, width: number, labels: Record<string, string>, operation: AbortSignal,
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
    conditions: { text?: string; takenWhenTrue: boolean; source: Location }[];
  }[] = [];
  const unresolved = new Set<Assignment>();
  const controls = new Set<string>();
  for (const assignment of writers) {
    operation.throwIfAborted();
    const value = entireValue(assignment);
    if (!value || !["nonblocking", "blocking", "continuous"].includes(assignment.kind)) {
      unresolved.add(assignment);
      continue;
    }
    if (value.op === "signal" && (value.args === root.id || value.args === nextId)) continue;
    const to = normalizeBits(evaluateTraceValue(value, width, id => constants.get(id))?.bits, width);
    if (!to) {
      unresolved.add(assignment);
      continue;
    }
    const paths = assignment.targets[0] === nextId ? transfers : [undefined];
    for (const transfer of paths) {
      const guards = [...(transfer?.guards ?? []), ...(assignment.guards ?? [])];
      if (guards.some(guard => !guard.expression)) {
        unresolved.add(assignment);
        continue;
      }
      for (const [from] of labelsByBits) {
        const clauses = guards.map(guard => {
          let readsState = false;
          const value = evaluateGuard(guard.expression!, id => {
            readsState ||= id === root.id;
            return stateRead(from, id);
          });
          return { guard, value, readsState };
        });
        if (clauses.some(({ guard, value }) => value !== undefined && (value === 1) !== guard.takenWhenTrue)) continue;
        if (clauses.some(({ readsState, value }) => readsState && value === undefined)) {
          unresolved.add(assignment);
          continue;
        }
        for (const input of [...(transfer?.inputs ?? []), ...assignment.inputs]) {
          if (input.kind !== "control" || input.signal === root.id || constants.has(input.signal)) continue;
          const name = fullName(input.signal);
          if (name) controls.add(name);
        }
        const conditions = await Promise.all(clauses.filter(item => item.value === undefined).map(async ({ guard }) => ({
          text: await sourceText(guard.location), takenWhenTrue: guard.takenWhenTrue, source: guard.location,
        })));
        const storageDelayFs = (transfer ?? assignment).delayedNonblockingValue?.[1];
        candidates.push({ from, to, source: assignment.location, conditions,
          ...(storageDelayFs !== undefined && { storageDelayFs }) });
      }
    }
  }
  operation.throwIfAborted();
  return {
    scope: trace.scope,
    states: Object.fromEntries(labelsByBits),
    current: { signal: fullName(root.id)!, declaration: root.declaration },
    next: nextId === undefined ? undefined : { signal: fullName(nextId)!, declaration: declarations.get(nextId)?.declaration },
    triggers: [...triggers.values()],
    controls: [...controls],
    candidates,
    unresolved: [...unresolved].map(assignment => assignment.location),
  };
}
