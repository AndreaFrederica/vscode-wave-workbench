// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { Signal } from "./shared/protocol";
import { fsdbGenerateScope, normalName } from "./signal-lookup";

export type ComparisonArray = Signal & { members: Signal[]; declaration: string; vhdlAggregate?: true };

export function vhdlAggregateValue(value: string) {
  return value.replace(/[ux01zwlh-]/gi, bit => "01xz"["ux01zwlh-".indexOf(bit.toLowerCase()) & 3]);
}

export function vhdlAggregateShape(aggregate: Pick<ComparisonArray, "declaration" | "members">) {
  const root = normalName(aggregate.declaration, ".");
  return JSON.stringify(aggregate.members.map(member => [
    (member.scope + "." + member.name).slice(root.length),
    member.width,
  ]));
}

const elementLimit = 512;
const elementSuffix = /^(?:\[-?\d+\])+$/;

// VCS registers a packed struct as one value. FSDB can instead expose only
// its fields, including indexed and nested structs. Retain the field ranges
// so two runs cannot silently match different layouts of the same width.
export async function findFsdbPackedMembers(backend: Backend, declaration: string, width: number) {
  const members = new Map<string, Signal>();
  const names = new Set<string>();
  let bits = 0;
  for (const root of new Set([declaration, fsdbGenerateScope(declaration)])) {
    for (const query of [root + ".", root + "["]) {
      let offset = 0;
      for (;;) {
        const page = await backend.request("search", { query, startsWith: true, offset, limit: elementLimit });
        for (const signal of page.signals) {
          const full = signal.scope + "." + signal.name;
          if (!full.startsWith(query)) continue;
          const suffix = full.slice(root.length);
          if (!/^(?:\[-?\d+\])*\./.test(suffix)) continue;
          const key = normalName(suffix, ".");
          if (!signal.supported || signal.real || signal.text || signal.objectReference ||
              names.has(key) || signal.width < 1 || bits + signal.width > width)
            throw Error("Invalid packed FSDB member: " + full);
          names.add(key);
          members.set(suffix, signal);
          bits += signal.width;
        }
        offset += page.signals.length;
        if (offset >= page.total) break;
        if (!page.signals.length || offset >= 10000)
          throw Error("Incomplete packed FSDB member search: " + declaration);
      }
    }
  }
  if (bits !== width) throw Error(`Packed FSDB members cover ${bits} of ${width} bits: ${declaration}`);
  return members;
}

export function vhdlComparisonAggregate(declaration: string, members: Signal[]): ComparisonArray | undefined {
  if (!members.length || members.length > elementLimit ||
      members.some(signal => !signal.supported || signal.real || signal.text)) return;
  const boundary = declaration.lastIndexOf(".");
  return {
    id: "aggregate:" + declaration,
    name: declaration.slice(boundary + 1),
    scope: declaration.slice(0, boundary),
    width: members.reduce((width, signal) => width + signal.width, 0),
    supported: true,
    members,
    declaration,
    vhdlAggregate: true,
  };
}

export async function findVhdlComparisonAggregate(
  backend: Backend, name: string, noCase = false,
): Promise<ComparisonArray | undefined> {
  const query = normalName(name, ".");
  const key = (path: string) => noCase ? path.toLowerCase() : path;
  const matches = new Map<string, Signal[]>();
  let offset = 0;
  do {
    const page = await backend.request("search", { query, startsWith: true, offset, limit: elementLimit });
    for (const member of page.signals) {
      for (const declaration of member.vhdlAggregates ?? []) {
        if (key(declaration) !== key(name) && key(normalName(declaration, ".")) !== key(name)) continue;
        let members = matches.get(declaration);
        if (!members) matches.set(declaration, members = []);
        members.push(member);
        if (members.length > elementLimit) throw Error("Comparison array exceeds the element limit: " + name);
      }
    }
    offset += page.signals.length;
    if (!page.signals.length || offset >= page.total) break;
    if (offset >= 10000) throw Error("Comparison array exceeds the element limit: " + name);
  } while (true);
  const exact = matches.get(name);
  if (exact) return vhdlComparisonAggregate(name, exact);
  if (matches.size > 1) throw Error("Comparison array declaration is ambiguous: " + name);
  const [match] = matches;
  return match && vhdlComparisonAggregate(...match);
}

function recordedArray(name: string, signals: Signal[]): ComparisonArray | undefined {
  const boundary = name.lastIndexOf(".");
  const prefix = name.slice(boundary + 1);
  const members = signals.map(signal => ({
    signal,
    indices: [...normalName(signal.name, ".").slice(prefix.length).matchAll(/\[(-?\d+)\]/g)]
      .map(([, index]) => Number(index)),
  }));
  if (!members.length || members.length > elementLimit) return;
  const first = members[0];
  const dimensions = first.indices.map((_, column) => [...new Set(members.map(member => member.indices[column]))]);
  const size = dimensions.reduce((count, axis) => count * axis.length, 1);
  const hasConsistentOrder = dimensions.every(axis => axis.every((index, position) =>
    Number.isSafeInteger(index) && (position === 0 ||
      index === axis[0] + position * Math.sign(axis[1] - axis[0]))));
  // The native and VCD catalogs enumerate recorded leaves in declaration
  // order. Require a complete, contiguous traversal of the observed shape.
  if (size !== members.length || !hasConsistentOrder ||
      !members.every((member, position) => {
        if (member.indices.length !== dimensions.length || !member.signal.supported ||
            member.signal.real || member.signal.text || member.signal.width !== first.signal.width) return false;
        let index = position;
        return dimensions.every((_, reverseColumn) => {
          const column = dimensions.length - 1 - reverseColumn;
          const axis = dimensions[column];
          const matches = member.indices[column] === axis[index % axis.length];
          index = Math.floor(index / axis.length);
          return matches;
        });
      })) return;
  const outer = dimensions[0];
  if (!outer?.length) return;
  const declaration = name + "[" + outer[0] + ":" + outer.at(-1) + "]";
  return {
    ...first.signal, id: "array:" + declaration, name: prefix, declaration,
    width: size * first.signal.width, packedRange: undefined,
    members: members.map(({ signal }) => signal),
  };
}

export function comparisonArrayDeclarations(signals: Signal[], descendSigned: boolean) {
  const roots = new Map<string, Signal[]>();
  for (const signal of signals) {
    const name = normalName(signal.name, ".");
    const match = /^(.*?)(\[-?\d+\](?:\[-?\d+\])*)$/.exec(name);
    if (!match) continue;
    const root = signal.scope + "." + match[1];
    const members = roots.get(root) ?? [];
    members.push(signal);
    roots.set(root, members);
  }
  const declarations: ComparisonArray[] = [];
  const covered = new Set<Signal>();
  function add(name: string, members: Signal[]) {
    if (/\[-\d+\]/.test(name.slice(name.lastIndexOf(".") + 1))) {
      for (const signal of members) covered.add(signal);
      return;
    }
    const array = recordedArray(name, members);
    if (!array) return;
    // Verdi's range patterns enumerate unsigned declarations. When the
    // outer range is signed, the unsigned child declarations remain visible.
    if (!/\[-\d+(?::|\])/.test(array.declaration.slice(array.declaration.lastIndexOf(".") + 1))) {
      declarations.push(array);
      for (const signal of members) covered.add(signal);
      return;
    }
    if (!descendSigned) {
      for (const signal of members) covered.add(signal);
      return;
    }
    const groups = new Map<string, Signal[]>();
    for (const signal of members) {
      const full = signal.scope + "." + normalName(signal.name, ".");
      const child = /^(\[-?\d+\])\[/.exec(full.slice(name.length));
      if (!child) {
        covered.add(signal);
        continue;
      }
      const branch = name + child[1];
      const group = groups.get(branch) ?? [];
      group.push(signal);
      groups.set(branch, group);
    }
    for (const [branch, group] of groups) add(branch, group);
  }
  for (const [name, members] of roots) add(name, members);
  return { declarations, covered };
}

export async function findComparisonArray(
  backend: Backend,
  name: string,
  noCase = false,
): Promise<ComparisonArray | undefined> {
  const boundary = name.lastIndexOf(".");
  if (boundary < 0) return;
  const scope = name.slice(0, boundary);
  const prefix = name.slice(boundary + 1) + "[";
  const fold = (text: string) => noCase ? text.toLowerCase() : text;
  const members: Signal[] = [];
  const limit = elementLimit;
  let offset = 0;
  do {
    const page = await backend.request("search", {
      query: scope + "." + prefix, startsWith: true, offset, limit,
    });
    if (page.total > limit) throw Error("Comparison array exceeds the element limit: " + name);
    for (const signal of page.signals) {
      const leaf = normalName(signal.name, ".");
      if (fold(signal.scope) !== fold(scope) || !fold(leaf).startsWith(fold(prefix))) continue;
      const suffix = leaf.slice(prefix.length - 1);
      if (elementSuffix.test(suffix)) members.push(signal);
    }
    offset += page.signals.length;
    if (!page.signals.length || offset >= page.total) break;
  } while (offset < limit);
  if (!members.length) return;
  const array = recordedArray(name, members);
  if (!array) throw Error("Comparison array declaration is ambiguous: " + name);
  return array;
}
