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

export function associativeStringKey(key: string, bytes = false) {
  if (!key.startsWith('"')) return;
  if (bytes) {
    if (!key.endsWith('"') || key.length < 2) return;
    const body = key.slice(1, -1);
    const parts = /[^"\\\r\n]+|\\(?:x[0-9a-fA-F]{1,2}|u00[0-9a-fA-F]{2}|[0-7]{1,3}|["\\/bfnrtva])/gy;
    let length = 0;
    let value = "";
    for (const [part] of body.matchAll(parts)) {
      length += part.length;
      if (!part.startsWith("\\")) {
        value += Buffer.from(part, "utf-8").toString("latin1");
      } else if (part === "\\a" || part === "\\v") {
        value += part === "\\a" ? "\x07" : "\x0b";
      } else if (/^\\[0-7xu]/.test(part)) {
        const hex = part.startsWith("\\x") || part.startsWith("\\u");
        value += String.fromCharCode(Number.parseInt(part.slice(hex ? 2 : 1), hex ? 16 : 8) & 255);
      } else {
        value += JSON.parse('"' + part + '"');
      }
    }
    if (length === body.length) return canonicalStringKey(value);
    return;
  }
  try {
    const decoded: unknown = JSON.parse(key);
    if (typeof decoded === "string")
      return canonicalStringKey(decoded);
  } catch { /* The key must be a complete string literal. */ }
}

export function canonicalStringKey(value: string) {
  return JSON.stringify(value).replace(/[\s.\[\]\x7f-\uffff]/g, char =>
    "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function decodeLiveStringSample(bits: string | undefined, encoding: "bytes" | "utf8" = "utf8") {
  if (bits === undefined || bits.length < 16 || bits.length > 4096 || bits.length % 8 || /[^01]/.test(bits)) return;
  const length = Number.parseInt(bits.slice(0, 16), 2);
  const end = 16 + 8 * length;
  if (end > bits.length || bits.indexOf("1", end) !== -1) return;
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++)
    bytes[index] = Number.parseInt(bits.slice(16 + index * 8, 24 + index * 8), 2);
  if (encoding === "bytes") return Buffer.from(bytes).toString("latin1");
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

export type LiveCollectionSamples = {
  depositCollections?: Record<string, string>;
  queueCollections?: string[];
  depositAssociative?: Record<string, string>;
  associativeDefaults?: Record<string, string>;
  associativeCatalogues?: Record<string, {
    key: "integer" | "string";
    element: LocalOperandShape;
    stringEncoding?: "bytes";
    partial?: true;
  }>;
  stringKeySamples?: Record<string, string | { signal: string; encoding: "bytes" }>;
};

export function liveStringKey(snapshot: LiveCollectionSamples & { values: Record<string, string> }, name: string,
  encoding?: "bytes" | "utf8") {
  const source = snapshot.stringKeySamples;
  if (!source || !Object.hasOwn(source, name)) return;
  const carrier = source[name];
  const value = typeof carrier === "string"
    ? decodeLiveStringSample(snapshot.values[carrier], encoding)
    : decodeLiveStringSample(snapshot.values[carrier.signal], encoding ?? carrier.encoding);
  if (value !== undefined) return canonicalStringKey(value);
}

export function liveUnpackedOperands(values: Record<string, string>,
  shapes?: Iterable<[string, LocalOperandShape]>, collectionSamples?: LiveCollectionSamples) {
  type ArraySample = {
    shape: LocalOperandShape;
    width: number;
    ranges: [number, number][];
    members: Map<string, { name: string; indices: number[] }>;
    consistent: boolean;
  };
  const arrays = new Map<string, ArraySample>();
  const declarations = new Map(shapes);
  for (const [member, shape] of declarations) {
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
  type AssociativeArraySample = {
    type: "integer" | "string";
    width: number;
    shape?: LocalOperandShape;
    members: Map<string, { name: string; present: string }>;
    catalogue?: string;
    bytes?: boolean;
    partial?: boolean;
  };
  const associativeArrays = new Map<string, AssociativeArraySample>();
  for (const [root, { key, element, stringEncoding, partial }] of Object.entries(collectionSamples?.associativeCatalogues ?? {}))
    associativeArrays.set(root, {
      type: key, width: collectionSamples!.associativeDefaults![root].length, shape: element,
      members: new Map(), catalogue: root, bytes: stringEncoding === "bytes", partial,
    });
  for (const [name, present] of Object.entries(collectionSamples?.depositAssociative ?? {})) {
    const coordinate = sampledAssociativeMember(name);
    if (!coordinate || !Object.hasOwn(values, name)) continue;
    const { root, key } = coordinate;
    const type = key.startsWith('"') ? "string" : "integer";
    const array: AssociativeArraySample = associativeArrays.get(root) ?? {
      type, width: values[name].length, shape: declarations.get(name), members: new Map(),
    };
    if (!array.catalogue) array.members.set(key, { name, present });
    associativeArrays.set(root, array);
  }
  const collections = new Map(Object.entries(collectionSamples?.depositCollections ?? {}));
  const collectionSizes = new Map<string, { root: string; kind: "size" | "last" | "associative" }>();
  for (const root of collections.keys()) collectionSizes.set(root + ".size()", { root, kind: "size" });
  const queueIndices = new Map<string, string>();
  for (const root of collectionSamples?.queueCollections ?? []) {
    const name = root + "[$]";
    queueIndices.set(root, name);
    collectionSizes.set(name, { root, kind: "last" });
  }
  for (const [root, declaration] of Object.entries(collectionSamples?.associativeCatalogues ?? {})) {
    if (declaration.partial) continue;
    for (const method of ["size", "num"])
      collectionSizes.set(root + "." + method + "()", { root, kind: "associative" });
  }
  const sizeShape = { width: 32, shape: { signed: true, range: [31, 0] } as LocalOperandShape };
  const intBits = (value: bigint) => BigInt.asUintN(32, value).toString(2).padStart(32, "0");
  const collectionSize = (snapshot: LiveCollectionSamples & { values: Record<string, string> }, root: string) => {
    const path = snapshot.depositCollections && Object.hasOwn(snapshot.depositCollections, root)
      ? snapshot.depositCollections[root] : undefined;
    const bits = path && snapshot.values[path];
    return bits && /^[01]+$/.test(bits) ? BigInt("0b" + bits) : undefined;
  };
  const selections = new Map<string, { array: ArraySample; indices: AssignmentValue[]; collection?: string }>();
  const keyedSelections = new Map<string, {
    array: NonNullable<ReturnType<typeof associativeArrays.get>>;
    key: { literal: string } | { sample: string } | AssignmentValue;
    missing?: string;
    exists: boolean;
  }>();
  let bindingError: string | undefined;
  function bindAssociative(name: string, key: string | AssignmentValue, exists = false) {
    const array = associativeArrays.get(name)!;
    const keyValue = typeof key === "string" ? associativeStringKey(key, array.bytes) : constantLiveInteger(key)?.toString();
    const sampledString = typeof key === "string" && collectionSamples?.stringKeySamples &&
      Object.hasOwn(collectionSamples.stringKeySamples, key);
    if ((typeof key === "string" && keyValue === undefined && !sampledString) ||
        (keyValue !== undefined && !array.catalogue && !array.members.has(keyValue))) {
      bindingError = "Select a sampled associative key for " + name + ".";
      throw Error(bindingError);
    }
    const selection = name + "[]" + keyedSelections.size;
    keyedSelections.set(selection, {
      array,
      key: keyValue !== undefined ? { literal: keyValue } : typeof key === "string" ? { sample: key } : key,
      missing: collectionSamples?.associativeDefaults?.[name],
      exists,
    });
    return selection;
  }
  return {
    rank: (name: string) => arrays.get(name)?.ranges.length,
    queueLast: (name: string) => queueIndices.get(name),
    collectionSize: (name: string) => collectionSizes.has(name + "()") ? name + "()" : undefined,
    collectionExists(name: string) {
      if (!name.endsWith(".exists")) return;
      const root = name.slice(0, -".exists".length);
      const array = associativeArrays.get(root);
      if (array?.catalogue) return { key: array.type, bind: (key: string | AssignmentValue) => bindAssociative(root, key, true) };
    },
    associativeKey: (name: string) => associativeArrays.get(name)?.type,
    bindAssociative,
    bind(name: string, indices: AssignmentValue[]) {
      const array = arrays.get(name)!;
      const selection = name + "[]" + selections.size;
      if (collections.has(name) && array.consistent) {
        selections.set(selection, { array, indices, collection: name });
        return selection;
      }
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
      selections.set(selection, { array, indices });
      return selection;
    },
    selection: (name: string) => collectionSizes.has(name) || keyedSelections.get(name)?.exists ? sizeShape
      : selections.get(name)?.array ?? keyedSelections.get(name)?.array,
    read(name: string, snapshot: LiveCollectionSamples & { values: Record<string, string> },
      operand: (index: number) => TraceOperand | undefined,
      readMissing?: (path: string, width: number) => string | null | undefined) {
      const samples = snapshot.values;
      const method = collectionSizes.get(name);
      if (method) {
        const { root, kind } = method;
        if (kind === "associative") {
          const declaration = snapshot.associativeCatalogues?.[root];
          if (!declaration || declaration.partial) return;
          let count = 0;
          for (const [path, presence] of Object.entries(snapshot.depositAssociative ?? {})) {
            if (path.startsWith(root + "[") && samples[presence] === "1" && sampledAssociativeMember(path)?.root === root)
              count++;
          }
          return intBits(BigInt(count));
        }
        const size = collectionSize(snapshot, root);
        return size === undefined ? undefined : intBits(kind === "last" ? size - 1n : size);
      }
      const keyed = keyedSelections.get(name);
      if (keyed) {
        const { key, array, missing, exists } = keyed;
        const result = "op" in key ? evaluateTraceValue(key, undefined, operand) : undefined;
        const resolved = "literal" in key ? key.literal : "sample" in key
          ? liveStringKey(snapshot, key.sample, array.bytes ? "bytes" : "utf8")
          : result && traceInteger(result.bits, result.signed)?.toString();
        if (array.catalogue) {
          if (!snapshot.associativeCatalogues || !Object.hasOwn(snapshot.associativeCatalogues, array.catalogue))
            return "x".repeat(exists ? sizeShape.width : array.width);
          if (resolved === undefined) {
            if (exists && result) return intBits(0n);
            return "x".repeat(exists ? sizeShape.width : array.width);
          }
          const path = array.catalogue + "[" + resolved + "]";
          const catalogue = snapshot.depositAssociative;
          if (array.partial && (!catalogue || !Object.hasOwn(catalogue, path))) {
            const bits = readMissing?.(path, array.width);
            if (bits === undefined) return "x".repeat(exists ? sizeShape.width : array.width);
            if (exists) return intBits(bits === null ? 0n : 1n);
            return bits ?? missing;
          }
          const present = catalogue && Object.hasOwn(catalogue, path) && samples[catalogue[path]] === "1";
          return exists ? intBits(present ? 1n : 0n) : present ? samples[path] : missing;
        }
        if (resolved === undefined) return "x".repeat(array.width);
        const member = array.members.get(resolved);
        if (!member) return "x".repeat(array.width);
        if (samples[member.present] === "0" && missing !== undefined) return missing;
        return samples[member.name];
      }
      const selection = selections.get(name);
      if (!selection) return samples[name];
      const evaluated = selection.indices.map(value => evaluateTraceValue(value, undefined, operand));
      if (evaluated.some(value => value === undefined)) return;
      const indices = evaluated.map(index => traceInteger(index!.bits, index!.signed));
      const { array, collection } = selection;
      const invalid = () => (array.shape.unpacked?.twoState ? "0" : "x").repeat(array.width);
      if (collection) {
        const size = collectionSize(snapshot, collection);
        if (size === undefined) return;
        const [index] = indices;
        if (index === undefined || index < 0n || index >= size) return invalid();
        const member = array.members.get(index.toString());
        return (member && samples[member.name]) ??
          readMissing?.(collection + "[" + index + "]", array.width) ?? "x".repeat(array.width);
      }
      const member = array.members.get(indices.join(","));
      return member ? samples[member.name] : invalid();
    },
    error: () => bindingError,
  };
}
