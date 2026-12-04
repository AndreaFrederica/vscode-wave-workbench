// SPDX-License-Identifier: MPL-2.0

import { vcsDesignScope, vcsDesignSignal, type LiveSignalLayout } from "./shared/live-wave";
import type { Radix } from "./shared/protocol";
import type { WavePackedRange } from "./vcs-sequence-field-wave";

const magic = "Magic 271485";
type SignalListRow = LiveSignalLayout["rows"][number] & { wildcard?: true };
const radixFlags: Record<Radix, string> = {
  bin: "-UNSIGNED -BIN", oct: "-UNSIGNED -OCT", hex: "-UNSIGNED -HEX",
  unsigned: "-UNSIGNED -UDEC", signed: "-2COMP -UDEC",
};

function signalRadix(options: string): Radix | undefined {
  const flags = new Set(options.trim().split(/\s+/));
  if (flags.has("-1COMP") || flags.has("-MAGN") || flags.has("-lF")) return;
  if (flags.has("-UDEC")) return flags.has("-2COMP") ? "signed" : "unsigned";
  if (flags.has("-2COMP")) return;
  if (flags.has("-BIN")) return "bin";
  if (flags.has("-OCT")) return "oct";
  if (flags.has("-HEX")) return "hex";
}

export function vcsWaveSignalPath(path: string): { target: string; range?: WavePackedRange } | undefined {
  if (path.length > 512 || path.startsWith("uvm_sequences.")) return;
  const suffix = /\[(-?\d+):(-?\d+)\]$/.exec(path);
  const target = suffix ? path.slice(0, suffix.index) : path;
  if (!vcsDesignSignal.test(target) || target.split(".").includes("$end")) return;
  if (!suffix) return { target };
  const left = Number(suffix[1]);
  const right = Number(suffix[2]);
  if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) return { target, range: [left, right] };
}

export function vcsWaveWildcard(path: string) {
  const boundary = path.lastIndexOf(".");
  const scope = path.slice(0, boundary);
  const packed = /\[(-?\d+):(-?\d+)\]$/.exec(path);
  const leaf = path.slice(boundary + 1, packed?.index ?? path.length);
  const range = packed ? [Number(packed[1]), Number(packed[2])] as const : undefined;
  const [name, ...indices] = leaf.split("[");
  if (boundary < 1 || path.length > 512 || !vcsDesignScope.test(scope) ||
      !/^[A-Za-z_$*?][\w$*?]*$/.test(name) ||
      indices.some(index => !/^(?:-?\d+|\*)\]$/.test(index)) || (range && !range.every(Number.isSafeInteger))) return;
  return {
    scope,
    indexed: indices.length > 0,
    range,
    globName: /[*?]/.test(name),
    matches(candidate: string) {
      if (!candidate.startsWith(scope + ".")) return false;
      const [signal, ...coordinates] = candidate.slice(boundary + 1).split("[");
      if (!/^[A-Za-z_$][\w$]*$/.test(signal) || indices.length !== coordinates.length ||
          indices.some((index, i) => index !== "*]" && index !== coordinates[i])) return false;
      let p = 0;
      let s = 0;
      let star = -1;
      let consumed = 0;
      while (s < signal.length) {
        if (name[p] === "?" || name[p] === signal[s]) { p++; s++; }
        else if (name[p] === "*") { star = p++; consumed = s; }
        else if (star >= 0) { p = star + 1; s = ++consumed; }
        else return false;
      }
      return /^\**$/.test(name.slice(p));
    },
  };
}

function expandedBitPaths(path: string) {
  const spec = vcsWaveSignalPath(path);
  if (!spec?.range) return [];
  const [left, right] = spec.range;
  const step = left <= right ? 1 : -1;
  const width = Math.abs(left - right) + 1;
  if (width < 2 || width > 65536) return [];
  return Array.from({ length: width }, (_, index) => spec.target + "[" + (left + index * step) + "]");
}

export function readVcsWaveSignalList(
  source: string,
  onSignal?: (row: { path?: string; options?: string }) => void,
) {
  const lines = source.trimStart().split(/\r?\n/);
  if (lines[0]?.trim() !== magic)
    throw Error("Choose a signal .rc file saved by nWave or Wave Workbench.");
  const skipped: number[] = [];
  const layout: { groups: LiveSignalLayout["groups"]; rows: SignalListRow[] } = { groups: [], rows: [] };
  const groupIds = new Set<string>();
  const groupStack: string[] = [];
  let scope: string | undefined;
  for (const [index, line] of lines.entries()) {
    const group = /^\s*(addGroup|addSubGroup|endSubGroup)\s+"((?:[^"\\]|\\["\\])*)"(?:\s+-e\s+(TRUE|FALSE))?\s*$/.exec(line);
    if (group) {
      const [, command, escapedName, expanded] = group;
      if (command === "endSubGroup") {
        if (groupStack.length > 1) groupStack.pop();
        continue;
      }
      if (command === "addGroup") groupStack.length = 0;
      const name = escapedName.replace(/\\(["\\])/g, "$1");
      let id = name;
      for (let n = 2; groupIds.has(id); n++) id = name + " (" + n + ")";
      const parent = groupStack.at(-1);
      if (!name) continue;
      groupIds.add(id);
      layout.groups.push({ id, name, parent, collapsed: expanded === "FALSE" });
      groupStack.push(id);
      continue;
    }
    if (/^\s*activeDirFile\b/.test(line)) scope = undefined;
    const signal = /^\s*addSignal\s+(.*)$/.exec(line);
    if (!signal) continue;
    const row = signal[1].trimEnd();
    const name = /(?:^|\s)(?:"([^"]+)"|(\S+))$/.exec(row);
    const options = name && row.slice(0, name.index);
    const raw = name?.[1] ?? name?.[2];
    let path: string | undefined;
    if (raw?.startsWith("/")) {
      path = raw.slice(1).replaceAll("/", ".");
      scope = path.slice(0, path.lastIndexOf(".")) || undefined;
    } else if (scope && raw && options && /(?:^|\s)-holdScope(?:\s|$)/.test(options)) {
      path = scope + "." + raw;
    }
    onSignal?.({ path, options });
    const wildcard = /(?:^|\s)-wildcard(?:\s|$)/.test(options ?? "");
    if (path && !/(?:^|\s)-(?:i|hideAttr)(?:\s|$)/.test(options ?? "") &&
        (wildcard ? vcsWaveWildcard(path) : vcsWaveSignalPath(path))) {
      const expanded = /(?:^|\s)-expanded(?:\s|$)/.test(options ?? "");
      layout.rows.push({ path, group: groupStack.at(-1), radix: signalRadix(options ?? ""),
        ...(expanded && { expanded: true }), ...(wildcard && { wildcard: true }) });
    } else
      skipped.push(index + 1);
  }
  const rows: SignalListRow[] = [];
  for (let index = 0; index < layout.rows.length; index++) {
    const row = layout.rows[index];
    rows.push(row);
    if (!row.expanded) continue;
    const bits = expandedBitPaths(row.path);
    const columns = new Map(bits.map((path, column) => [path, column]));
    const children: NonNullable<typeof row.bits> = [];
    let lastColumn = -1;
    for (let next = index + 1; next < layout.rows.length; next++) {
      const bit = layout.rows[next];
      const column = columns.get(bit.path);
      if (column === undefined || column <= lastColumn || bit.group !== row.group || bit.expanded || bit.wildcard) break;
      children.push({
        offset: bits.length - column - 1,
        ...(bit.radix && bit.radix !== "bin" && { radix: bit.radix }),
      });
      lastColumn = column;
    }
    if (children.length && (children.length !== bits.length || children.some(bit => bit.radix))) row.bits = children;
    index += children.length;
  }
  layout.rows = rows;
  return { signals: [...new Set(rows.filter(row => !row.wildcard).map(row => row.path))], skipped, layout };
}

export function writeVcsWaveSignalList(paths: readonly string[], layout?: LiveSignalLayout) {
  if (!paths.length || paths.some(path => !vcsWaveSignalPath(path)))
    throw Error("The VCS waveform has no exportable signal list.");
  const available = new Set(paths);
  const lines = [magic];
  const remaining = new Set(paths);
  function signalLine(path: string, radix?: Radix, expanded = false) {
    return "addSignal " + (expanded ? "-expanded " : "") + "-h 15 " +
      (radix ? radixFlags[radix] + " " : "") + "/" + path.replaceAll(".", "/");
  }
  function row({ path, radix, expanded, bits }: LiveSignalLayout["rows"][number]) {
    if (!available.has(path)) return;
    remaining.delete(path);
    const bitPaths = expanded ? expandedBitPaths(path) : [];
    lines.push(signalLine(path, radix, bitPaths.length > 0));
    if (bits) {
      for (const bit of bits) {
        const bitPath = bitPaths[bitPaths.length - bit.offset - 1];
        if (bitPath) lines.push(signalLine(bitPath, bit.radix));
      }
    } else {
      for (const bitPath of bitPaths) lines.push(signalLine(bitPath));
    }
  }
  for (const signal of layout?.rows ?? []) {
    if (!signal.group) row(signal);
  }
  function groups(parent?: string) {
    for (const group of layout?.groups ?? []) {
      if (group.parent !== parent) continue;
      const name = '"' + group.name.replace(/["\\]/g, "\\$&") + '"';
      lines.push((parent ? "addSubGroup " : "addGroup ") + name + (group.collapsed ? " -e FALSE" : ""));
      for (const signal of layout!.rows) {
        if (signal.group === group.id) row(signal);
      }
      groups(group.id);
      if (parent) lines.push("endSubGroup " + name);
    }
  }
  groups();
  if (remaining.size) {
    let name = "G1";
    for (let n = 2; layout?.groups.some(group => group.name === name); n++) name = "G" + n;
    lines.push('addGroup "' + name + '"');
    for (const path of remaining) row({ path });
  }
  return lines.join("\n") + "\n";
}

export function mergeVcsWaveSignalLayout(previous: LiveSignalLayout | undefined, next: LiveSignalLayout): LiveSignalLayout {
  if (!previous) return next;
  const groups = new Map(previous.groups.map(group => [group.id, group]));
  const groupIds = new Map<string, string>();
  for (const group of next.groups) {
    const parent = group.parent && groupIds.get(group.parent);
    const existing = groups.get(group.id);
    let id = group.id;
    if (existing && (existing.name !== group.name || existing.parent !== parent)) {
      const match = [...groups.values()].find(entry => entry.name === group.name && entry.parent === parent);
      if (match) id = match.id;
      else for (let n = 2; groups.has(id); n++) id = group.name + " (" + n + ")";
    }
    groups.set(id, { ...group, id, parent });
    groupIds.set(group.id, id);
  }
  const paths = new Set(next.rows.map(row => row.path));
  const rows = next.rows.map(row => ({ ...row, group: row.group && groupIds.get(row.group) }));
  const incomingIds = new Set(groupIds.values());
  const groupOrder = [...groups.keys()].filter(id => !incomingIds.has(id)).concat([...incomingIds]);
  const hidden = [...new Set([...(previous.hidden ?? []), ...(next.hidden ?? [])])].filter(path => !paths.has(path));
  return {
    groups: groupOrder.map(id => groups.get(id)!),
    rows: [...previous.rows.filter(row => !paths.has(row.path) && !hidden.includes(row.path)), ...rows],
    ...(hidden.length && { hidden }),
  };
}
