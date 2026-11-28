// SPDX-License-Identifier: MPL-2.0

export type SolverSampleColumn = {
  name: string;
  type: string;
  values: string[];
  original?: string;
  queryVariable?: string;
};

export function readSolverVariables(report: string) {
  return [...report.matchAll(/^([^\t\r\n]+)\tType:Rand Mode:ON\tValue:([^\r\n]*)$/gm)]
    .map(([, name, value]) => ({ name, value: value.trim() }));
}

export function readSolverPartitions(report: string) {
  const sections = report.split(/^Variable List in Partition #:[\t ]*(\d+)[\t ]*\r?$/m);
  const partitions = new Map<string, Set<string>>();
  for (let index = 1; index + 1 < sections.length; index += 2) {
    const id = sections[index];
    const variables = partitions.get(id) ?? new Set<string>();
    for (const { name } of readSolverVariables(sections[index + 1])) variables.add(name);
    if (variables.size) partitions.set(id, variables);
  }
  return [...partitions].map(([id, variables]) => ({ id, variables: [...variables] }));
}

export function readVcsAggregate(value: string): string[] | undefined {
  if (!value.startsWith("(") || !value.endsWith(")")) return;
  if (value === "()") return [];
  const parts: string[] = [];
  const delimiters = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
  const pending: string[] = [];
  let quoted = false;
  let start = 1;
  for (let index = start; index < value.length - 1; index++) {
    const char = value[index];
    if (quoted && char === "\\") {
      index++;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (quoted || char === '"') continue;
    const close = delimiters.get(char);
    if (close) pending.push(close);
    else if (char === ")" || char === "]" || char === "}") {
      if (pending.pop() !== char) return;
    } else if (char === "," && !pending.length) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (pending.length || quoted) return;
  parts.push(value.slice(start, -1).trim());
  return parts.every(part => part && part !== "...") ? parts : undefined;
}

function readVcsRecordMembers(value: string) {
  const members = readVcsAggregate(value)?.map(part => /^([A-Za-z_][\w$]*)\s*=>\s*(.+)$/s.exec(part));
  if (members?.length && members.every(member => member !== null)) return members;
}

export function addVcsRecordFields(values: Map<string, string>, name: string, value: string, depth = 0) {
  values.set(name, value);
  if (depth >= 16) return;
  const members = readVcsRecordMembers(value);
  if (!members) return;
  for (const [, member, data] of members) addVcsRecordFields(values, name + "." + member, data, depth + 1);
}

export function readVcsPackedBits(value: string): string | undefined {
  const match = /^(\d*)'(?:s)?([boh])([0-9a-fxz]+)$/i.exec(value);
  if (!match) return;
  const [, digits, radix, data] = match;
  const base = { b: 2, o: 8, h: 16 }[radix.toLowerCase()];
  if (!base) return;
  const digitWidth = Math.log2(base);
  const groups: string[] = [];
  for (const digit of data.toLowerCase()) {
    if (digit === "x" || digit === "z") groups.push(digit.repeat(digitWidth));
    else {
      const number = parseInt(digit, base);
      if (!Number.isInteger(number)) return;
      groups.push(number.toString(2).padStart(digitWidth, "0"));
    }
  }
  const bits = groups.join("");
  if (!digits) return bits;
  const width = Number(digits);
  if (!Number.isSafeInteger(width) || width < 1 || width > 16384) return;
  const fill = /^[xz]/.test(bits) ? bits[0] : "0";
  return bits.slice(-width).padStart(width, fill);
}

export type SolverPackedMember = {
  name: string;
  selection: string;
  dimensions?: [number, number][];
};

type SolverEnum = { name: string; symbols: { label: string; bits: string }[] };

function readVcsEnum(type: string, width: number): SolverEnum | undefined {
  const header = /^ENUM\s+(\S+)\s+\{([\s\S]*)\}$/.exec(type.trim());
  // VCS T-2022.06-SP2 emits enum metadata as signed 32-bit decimal values.
  // Wider entries can be truncated even when the solver samples retain all bits.
  if (!header || !Number.isInteger(width) || width < 1 || width > 32) return;
  const [, name, entries] = header;
  const entry = /\{\s*([A-Za-z_$][\w$]*)\s+(\S+?)\s*\}/g;
  if (entries.replace(entry, "").trim()) return;
  const symbols: SolverEnum["symbols"] = [];
  const seen = new Set<string>();
  const limit = 1n << BigInt(width);
  for (const [, label, value] of entries.matchAll(entry)) {
    if (!signedInteger.test(value)) return;
    const number = BigInt(value);
    if (number >= limit || number < -(limit >> 1n)) return;
    const bits = BigInt.asUintN(width, number).toString(2).padStart(width, "0");
    if (seen.has(bits)) return;
    seen.add(bits);
    symbols.push({ label, bits });
  }
  if (symbols.length) return { name, symbols };
}

export function readVcsPackedMemberType(type: string, width: number) {
  const shape = /^(?:VECTOR|ARRAY_PACKED) \{[^{}]*\} \{((?:\s*\{-?\d+\s+-?\d+\})+)\}/.exec(type)?.[1];
  const bounds = [...(shape ?? "").matchAll(/\{(-?\d+)\s+(-?\d+)\}/g)]
    .map(([, left, right]): [number, number] => [Number(left), Number(right)]);
  const scalar = type.split(/\s+/).at(-1);
  const signed = /^(?:signed_[A-Za-z0-9_]+|byte|shortint|int|integer|longint)$/.test(scalar ?? "");
  const dimensions = bounds.length && bounds.every(pair => pair.every(Number.isSafeInteger)) &&
    bounds.reduce((size, [left, right]) => size * (Math.abs(left - right) + 1), 1) === width ? bounds : undefined;
  const enumeration = readVcsEnum(type, width);
  return { signed, dimensions, ...(enumeration ? { enumeration } : {}) };
}
export type SolverPackedLayout = {
  root: string;
  originalBits: string;
  members: (SolverPackedMember & { high: number; low: number; signed: boolean; enumeration?: SolverEnum })[];
};

export function solverPackedColumnType(type: string, width: number) {
  if (type === "bit[" + (width - 1) + ":0]") return "unsigned";
  if (type === "bit signed[" + (width - 1) + ":0]") return "signed";
}

export function splitVcsPackedStruct(name: string, binaryRecord: string, packedValue?: string) {
  const fields = readVcsRecordMembers(binaryRecord);
  if (!fields) return;
  let offset = 0;
  const members: { name: string; offset: number; length: number }[] = [];
  const chunks: string[] = [];
  const seen = new Set<string>();
  function collect(parent: string, children: NonNullable<ReturnType<typeof readVcsRecordMembers>>, depth: number) {
    if (depth > 16) return false;
    for (const [, field, value] of children) {
      const path = parent + "." + field;
      if (seen.has(path)) return false;
      seen.add(path);
      const member = { name: path, offset, length: 0 };
      members.push(member);
      const nested = readVcsRecordMembers(value);
      if (nested) {
        if (!collect(path, nested, depth + 1)) return false;
      } else {
        const bits = /^'b([01xz]+)$/i.exec(value)?.[1].toLowerCase();
        if (!bits) return false;
        offset += bits.length;
        chunks.push(bits);
      }
      member.length = offset - member.offset;
    }
    return true;
  }
  if (!collect(name, fields, 1)) return;
  const live = chunks.join("");
  const packed = packedValue === undefined ? live : readVcsPackedBits(packedValue);
  if (packed === undefined || packed.length !== live.length || !live.length) return;
  const results = members.map(member => ({
    name: member.name, bits: packed.slice(member.offset, member.offset + member.length),
  }));
  const ranges = members.map(member => {
    const high = packed.length - member.offset - 1;
    return { name: member.name, high, low: high - member.length + 1 };
  });
  const selections: SolverPackedMember[] = ranges.map(({ name: field, high, low }) => {
    return { name: field, selection: name + "[" + high + ":" + low + "]" };
  });
  return { bits: packed, members: results, ranges, selections };
}

export function readSolverRelations(constraints: string, related: string, solvedTogether: string) {
  const blocks = [...constraints.matchAll(/^([^\t\r\n]+)\tfile:([^\t\r\n]+)\tline:(\d+)\tMode:(\S+)[\t ]*\r?\n\{\r?\n([\s\S]*?)^\}/gm)]
    .map(([, name, file, line, mode, body]) => ({
      name,
      file,
      line: Number(line),
      mode,
      expressions: body.trim().split(/\r?\n/).map(row => row.split("\t")[0].trim()).filter(Boolean),
    }));
  const variables = new Map<string, { name: string; solvedTogether: boolean }>();
  for (const [report, together] of [[related, false], [solvedTogether, true]] as const) {
    for (const [, name] of report.matchAll(/^([^\t\r\n]+)\tValue:/gm))
      variables.set(name, { name, solvedTogether: together });
  }
  return {
    blocks,
    variables: [...variables.values()],
    raw: { constraints, related, solvedTogether },
  };
}

export type SolverVariableLocation = { file: string; line: number };

export function readSolverVariableLocation(report: string, variable: string): SolverVariableLocation | undefined {
  let location: SolverVariableLocation | undefined;
  for (const [, name, file, digits] of report.matchAll(/^([^\t\r\n]+)\tfile:([^\t\r\n]+)\tline:(\d+)\tType:/gm)) {
    if (name !== variable) continue;
    const line = Number(digits);
    if (!Number.isSafeInteger(line) || line < 1) continue;
    if (location && (location.file !== file || location.line !== line)) return;
    location = { file, line };
  }
  return location;
}

export function readTemporarySolverConstraints(report: string) {
  const changes = /^4\. Constraints to Enable\/Disable\r?\n([\s\S]*?)^5\. Constraints to Add\r?\n([\s\S]*?)^End of changes for Randomize Call:/m.exec(report);
  if (!changes) return [];
  const block = /^[\t ]+constraint (wave_workbench_[a-f0-9]{32})[\t ]+\{[^\r\n]*\r?\n([\s\S]*?)^[\t ]*\}[\t ]*$/gm;
  const disabled = new Map<string, Map<string, number>>();
  for (const [, name, body] of changes[1].matchAll(block)) {
    const counts = new Map<string, number>();
    for (const [, expression] of body.matchAll(/^\s*\/\/ DISABLED:\s*([^\r\n]+)$/gm)) {
      const key = expression.trim();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    disabled.set(name, counts);
  }
  return [...changes[2].matchAll(block)].map(([, name, body]) => {
    const counts = disabled.get(name);
    const expressions = body.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(text => {
      const remaining = counts?.get(text) ?? 0;
      if (remaining) counts?.set(text, remaining - 1);
      return { text, enabled: remaining === 0 };
    });
    return { name, expressions };
  });
}

export function* solverExpressionPaths(expression: string) {
  // Skip literal contents and consume full identifiers before checking member paths.
  const tokens = /"(?:[^"\\]|\\.)*"|(?:\d+)?'[sS]?[bBoOdDhH][\da-fA-FxXzZ?_]+|'[01xXzZ]|[A-Za-z_$][\w$]*(?:\s*(?:\.|::)\s*[A-Za-z_$][\w$]*|\s*\[\s*-?\d+(?:\s*:\s*-?\d+)?\s*\])*(?:\s*\(\s*\))?/g;
  for (const [token] of expression.matchAll(tokens)) {
    if (/^["'\d]/.test(token)) continue;
    yield token.replace(/\s+/g, "").replace(/^this\./, "");
  }
}

export function solverPathReferences(path: string, field: string) {
  return path === field || path.startsWith(field + ".") || path.startsWith(field + "[") ||
    field.startsWith(path + ".") || field.startsWith(path + "[");
}

export function solverExpressionReferences(expression: string, field: string) {
  for (const path of solverExpressionPaths(expression)) {
    if (solverPathReferences(path, field)) return true;
  }
  return false;
}

type HistogramRange = { min: string; max: string; width: string };

export function readSolverDistribution(raw: string, layouts: readonly SolverPackedLayout[] = []): SolverSampleColumn[] {
  if (!raw.trim()) return [];
  const rows = raw.trim().split(/\r?\n/).map(line => {
    const fields = line.split(",").map(field => field.trim());
    if (fields.at(-1) === "") fields.pop();
    return fields;
  });
  const [names, types, ...samples] = rows;
  if (rows.length < 2 || !names.length || names.some(name => !name) ||
      rows.some(row => row.length !== names.length))
    throw Error("VCS returned a distribution table with incomplete columns.");
  const columns: SolverSampleColumn[] = names.map((name, column) => ({
    name,
    type: types[column],
    values: samples.map(row => row[column]),
  }));
  const allNames = new Set(names);
  const byRoot = new Map(layouts.map(layout => [layout.root, layout]));
  return columns.flatMap(column => {
    const layout = byRoot.get(column.name);
    if (!layout || !column.values.length || names.indexOf(column.name) !== names.lastIndexOf(column.name)) return [column];
    const width = layout.originalBits.length;
    const type = solverPackedColumnType(column.type, width);
    if (!type || !/^[01]+$/.test(layout.originalBits)) return [column];
    const samples: string[] = [];
    for (const value of column.values) {
      const literal = /^(\d+)'[bodh][\da-f]+$/i.exec(value);
      if (!signedInteger.test(value) && (!literal || Number(literal[1]) !== width)) return [column];
      const numeric = solverInteger(literal ? value.slice(literal[1].length) : value);
      if (numeric === undefined) return [column];
      if (numeric < 0n && (type !== "signed" || BigInt.asIntN(width, numeric) !== numeric)) return [column];
      const bits = (numeric < 0n ? BigInt.asUintN(width, numeric) : numeric).toString(2);
      if (bits.length > width) return [column];
      samples.push(bits.padStart(width, "0"));
    }
    const members: SolverSampleColumn[] = [];
    for (const { name, high, low, signed, enumeration } of layout.members) {
      if (allNames.has(name) || !Number.isInteger(high) || !Number.isInteger(low) ||
          low < 0 || low > high || high >= width) continue;
      const size = high - low + 1;
      const original = layout.originalBits.slice(width - high - 1, width - low);
      if (!/^[01]+$/.test(original)) continue;
      const labels = new Map(enumeration?.symbols.map(({ label, bits }) => [bits, label]));
      const enumValue = (bits: string) => {
        const literal = size + "'b" + bits;
        const label = labels.get(bits);
        return label ? label + " (" + literal + ")" : literal;
      };
      const values = samples.map(bits => {
        const selected = bits.slice(width - high - 1, width - low);
        if (enumeration) return enumValue(selected);
        const numeric = BigInt("0b" + selected);
        return String(signed ? BigInt.asIntN(size, numeric) : numeric);
      });
      members.push({
        name, type: enumeration?.name ?? (signed ? "signed " : "") + "bit[" + (size - 1) + ":0]",
        original: enumeration ? enumValue(original) : size + (signed ? "'sb" : "'b") + original,
        values, queryVariable: column.name,
      });
      allNames.add(name);
    }
    if (!members.length) return [column];
    const aggregate = {
      ...column,
      original: width + (type === "signed" ? "'sb" : "'b") + layout.originalBits,
      values: samples.map(bits => {
        const value = BigInt("0b" + bits);
        return String(type === "signed" ? BigInt.asIntN(width, value) : value);
      }),
    };
    return [aggregate, ...members];
  });
}

const signedInteger = /^[+-]?\d+$/;
const maxBins = 100n;

function solverInteger(value: string): bigint | undefined {
  if (signedInteger.test(value)) return BigInt(value);
  const enumValue = /^\S+ \(([+-]?\d+)\)$/.exec(value);
  if (enumValue) return BigInt(enumValue[1]);
  const literal = /^(\d*)'(s?)([bodh])([\da-f]+)$/i.exec(value);
  if (!literal) return;
  const [, digits, signed, base, bits] = literal;
  const width = Number(digits);
  if ((!digits && signed) || (digits && (width < 1 || width > 16384))) return;
  const prefix = { b: "0b", o: "0o", d: "", h: "0x" }[base.toLowerCase()];
  try {
    const number = BigInt(prefix + bits);
    if (!digits) return number;
    return signed ? BigInt.asIntN(width, number) : BigInt.asUintN(width, number);
  } catch {
    return undefined;
  }
}

function originalSolverValues(originalReport: string) {
  const original = new Map<string, string>();
  const repeated = new Set<string>();
  for (const { name, value } of readSolverVariables(originalReport)) {
    if (original.has(name)) repeated.add(name);
    original.set(name, value);
  }
  for (const name of repeated) original.delete(name);
  return original;
}

export function readOriginalSolverObject(report: string) {
  const values = originalSolverValues(report);
  const sizes = new Map<string, number>();
  for (const [name, value] of values) {
    if (!name.endsWith(".size()")) continue;
    const size = solverInteger(value);
    if (size !== undefined && size >= 0n && size <= BigInt(Number.MAX_SAFE_INTEGER))
      sizes.set(name.slice(0, -".size()".length), Number(size));
  }
  return { values, sizes };
}

export function sameSolverValue(left: string, right: string) {
  if (left === right) return true;
  const a = solverInteger(left);
  const b = solverInteger(right);
  return a === undefined || b === undefined ? undefined : a === b;
}

export function compareSolverSamples(columns: SolverSampleColumn[], originalReport: string) {
  const original = originalSolverValues(originalReport);
  return columns.map(column => {
    const value = column.original ?? original.get(column.name);
    if (value === undefined) return { status: "unavailable" as const };
    if (value === "NULL") return { status: "unsolved" as const };
    const numeric = solverInteger(value);
    const matches = column.values.filter(sample => sameSolverValue(sample, value)).length;
    return { status: "compared" as const, original: value,
      decimal: numeric === undefined ? undefined : String(numeric),
      matches, differences: column.values.length - matches };
  });
}

export function solverHistogram(column: SolverSampleColumn, range?: HistogramRange) {
  if (!column.values.length || !column.values.every(value => signedInteger.test(value))) {
    const counts = new Map<string, number>();
    for (const value of column.values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return { bins: [...counts].map(([label, count]) => ({ label: label || "(empty)", count })), outside: 0 };
  }
  const values = column.values.map(value => BigInt(value));
  let min = values[0];
  let max = min;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  let width = (max - min + 10n) / 10n;
  if (range) {
    if (![range.min, range.max, range.width].every(value => typeof value === "string" &&
        value.length <= 2048 && signedInteger.test(value)))
      throw Error("Enter integer limits and bin width.");
    min = BigInt(range.min);
    max = BigInt(range.max);
    width = BigInt(range.width);
    if (min > max || width <= 0n) throw Error("Use an ordered range and a positive bin width.");
  }
  const length = (max - min) / width + 1n;
  if (length > maxBins) throw Error("Choose a bin width that gives at most 100 bins.");
  const counts = Array<number>(Number(length)).fill(0);
  let outside = 0;
  for (const value of values) {
    if (value < min || value > max) outside++;
    else counts[Number((value - min) / width)]++;
  }
  const bins = counts.map((count, index) => {
    const start = min + BigInt(index) * width;
    const end = start + width - 1n < max ? start + width - 1n : max;
    return { label: start === end ? String(start) : start + " to " + end, count };
  });
  return { bins, outside, range: { min: String(min), max: String(max), width: String(width) } };
}
