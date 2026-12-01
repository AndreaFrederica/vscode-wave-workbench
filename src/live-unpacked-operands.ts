// SPDX-License-Identifier: MPL-2.0

import { isDeepStrictEqual } from "node:util";
import { sampledUnpackedMember, type LocalOperandShape } from "./rtl-execution";
import { evaluateTraceValue, traceInteger, type TraceOperand } from "./rtl-trace-values";
import type { AssignmentValue } from "./shared/protocol";

export function constantLiveInteger(value: AssignmentValue) {
  const result = evaluateTraceValue(value, undefined, () => undefined);
  const integer = result && traceInteger(result.bits, result.signed);
  if (integer !== undefined && Number.isSafeInteger(Number(integer))) return Number(integer);
}

export function associativeStringKey(key: string) {
  if (!key.startsWith('"')) return;
  try {
    const decoded: unknown = JSON.parse(key);
    if (typeof decoded === "string")
      return canonicalStringKey(decoded);
  } catch { /* The key must be a complete string literal. */ }
}

function canonicalStringKey(value: string) {
  return JSON.stringify(value).replace(/[\s.\[\]\x7f-\uffff]/g, char =>
    "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function decodeLiveStringSample(bits: string | undefined) {
  if (bits === undefined || bits.length < 16 || bits.length > 4096 || bits.length % 8 || /[^01]/.test(bits)) return;
  const length = Number.parseInt(bits.slice(0, 16), 2);
  const end = 16 + 8 * length;
  if (end > bits.length || bits.indexOf("1", end) !== -1) return;
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++)
    bytes[index] = Number.parseInt(bits.slice(16 + index * 8, 24 + index * 8), 2);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { /* The sample must contain valid UTF-8. */ }
}

export function sampledAssociativeMember(signal: string) {
  const match = /^(.*)\[((?:-?(?:0|[1-9]\d*))|(?:"(?:[^"\\]|\\.)*"))\]$/.exec(signal);
  if (!match) return;
  const [, root, key] = match;
  if (key.startsWith('"') ? associativeStringKey(key) !== key : !Number.isSafeInteger(Number(key)) || key === "-0") return;
  return { root, key };
}

export type LiveAssociativeSamples = {
  depositAssociative?: Record<string, string>;
  associativeDefaults?: Record<string, string>;
  stringKeySamples?: Record<string, string>;
};

export function liveStringKey(snapshot: LiveAssociativeSamples & { values: Record<string, string> }, name: string) {
  const source = snapshot.stringKeySamples;
  if (!source || !Object.hasOwn(source, name)) return;
  const value = decodeLiveStringSample(snapshot.values[source[name]]);
  if (value !== undefined) return canonicalStringKey(value);
}

export function liveUnpackedOperands(values: Record<string, string>,
  shapes?: Iterable<[string, LocalOperandShape]>, associative?: LiveAssociativeSamples) {
  type ArraySample = {
    shape: LocalOperandShape;
    width: number;
    ranges: [number, number][];
    members: Map<string, { name: string; indices: number[] }>;
    consistent: boolean;
  };
  const arrays = new Map<string, ArraySample>();
  for (const [member, shape] of shapes ?? []) {
    if (!shape.unpacked || !Object.hasOwn(values, member)) continue;
    const coordinate = sampledUnpackedMember(member);
    if (!coordinate) continue;
    const { name, indices } = coordinate;
    const width = values[member].length;
    const ranges = shape.unpacked.dimensions ?? [shape.unpacked.range!];
    const array = arrays.get(name) ?? { shape, width, ranges, members: new Map(), consistent: true };
    if (array.width !== width || !isDeepStrictEqual(array.shape, shape)) array.consistent = false;
    array.members.set(indices.join(","), { name: member, indices });
    arrays.set(name, array);
  }
  const associativeArrays = new Map<string, {
    type: "integer" | "string";
    width: number;
    shape?: LocalOperandShape;
    members: Map<string, { name: string; present: string }>;
  }>();
  const declarations = new Map(shapes);
  for (const [name, present] of Object.entries(associative?.depositAssociative ?? {})) {
    const coordinate = sampledAssociativeMember(name);
    if (!coordinate || !Object.hasOwn(values, name)) continue;
    const { root, key } = coordinate;
    const type = key.startsWith('"') ? "string" : "integer";
    const array = associativeArrays.get(root) ?? {
      type, width: values[name].length, shape: declarations.get(name), members: new Map(),
    };
    array.members.set(key, { name, present });
    associativeArrays.set(root, array);
  }
  const selections = new Map<string, { array: ArraySample; indices: AssignmentValue[] }>();
  const keyedSelections = new Map<string, {
    array: NonNullable<ReturnType<typeof associativeArrays.get>>;
    key: { literal: string } | { sample: string } | AssignmentValue;
    missing?: string;
  }>();
  let bindingError: string | undefined;
  return {
    rank: (name: string) => arrays.get(name)?.ranges.length,
    associativeKey: (name: string) => associativeArrays.get(name)?.type,
    bindAssociative(name: string, key: string | AssignmentValue) {
      const array = associativeArrays.get(name)!;
      const keyValue = typeof key === "string" ? associativeStringKey(key) : constantLiveInteger(key)?.toString();
      const sampledString = typeof key === "string" && associative?.stringKeySamples &&
        Object.hasOwn(associative.stringKeySamples, key);
      if ((typeof key === "string" && keyValue === undefined && !sampledString) ||
          (keyValue !== undefined && !array.members.has(keyValue))) {
        bindingError = "Select a sampled associative key for " + name + ".";
        throw Error(bindingError);
      }
      const selection = name + "[]" + keyedSelections.size;
      keyedSelections.set(selection, {
        array,
        key: keyValue !== undefined ? { literal: keyValue } : typeof key === "string" ? { sample: key } : key,
        missing: associative?.associativeDefaults?.[name],
      });
      return selection;
    },
    bind(name: string, indices: AssignmentValue[]) {
      const array = arrays.get(name)!;
      const constants = indices.map(constantLiveInteger);
      const member = array.members.get(constants.join(","));
      if (array.consistent && member) return member.name;
      let expected = 1;
      for (const [axis, [left, right]] of array.ranges.entries()) {
        const index = constants[axis];
        if (index === undefined) expected *= Math.abs(left - right) + 1;
        else if (index < Math.min(left, right) || index > Math.max(left, right)) expected = 0;
      }
      const available = [...array.members.values()].filter(member =>
        constants.every((index, axis) => index === undefined || index === member.indices[axis]));
      if (!array.consistent || available.length !== expected) {
        bindingError = "Sample every element for dynamic indexing of " + name + ", or select a sampled element by constant index.";
        throw Error(bindingError);
      }
      const selection = name + "[]" + selections.size;
      selections.set(selection, { array, indices });
      return selection;
    },
    selection: (name: string) => selections.get(name)?.array ?? keyedSelections.get(name)?.array,
    read(name: string, samples: Record<string, string>, operand: (index: number) => TraceOperand | undefined) {
      const keyed = keyedSelections.get(name);
      if (keyed) {
        const { key, array, missing } = keyed;
        const result = "op" in key ? evaluateTraceValue(key, undefined, operand) : undefined;
        const resolved = "literal" in key ? key.literal : "sample" in key
          ? liveStringKey({ ...associative, values: samples }, key.sample)
          : result && traceInteger(result.bits, result.signed)?.toString();
        const member = resolved === undefined ? undefined : array.members.get(resolved);
        if (!member) return "x".repeat(array.width);
        if (samples[member.present] === "0" && missing !== undefined) return missing;
        return samples[member.name];
      }
      const selection = selections.get(name);
      if (!selection) return samples[name];
      const indices = selection.indices.map(index => evaluateTraceValue(index, undefined, operand));
      if (indices.some(index => index === undefined)) return;
      const key = indices.map(index => traceInteger(index!.bits, index!.signed)).join(",");
      const member = selection.array.members.get(key);
      return member ? samples[member.name]
        : (selection.array.shape.unpacked?.twoState ? "0" : "x").repeat(selection.array.width);
    },
    error: () => bindingError,
  };
}
