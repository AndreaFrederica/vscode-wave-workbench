// SPDX-License-Identifier: MPL-2.0

import type { AssignmentValue, IndexedPartSelect } from "./shared/protocol";
import { sampledFunctions } from "./verification-assertion-samples";
import { packedCoordinateSelectionWidth } from "./wave-compare-project";

type Unary = Extract<AssignmentValue, { op: "unary" }>["args"][0];
type Binary = Extract<AssignmentValue, { op: "binary" }>["args"][0];
type Term = { value: AssignmentValue; start: number; end: number };

const unary: Record<string, Unary> = {
  "!": "not", "~": "bitNot", "-": "negate", "&": "reduceAnd", "|": "reduceOr", "^": "reduceXor",
};

const binary: Record<string, [number, Binary]> = {
  "||": [1, "or"], "&&": [2, "and"], "|": [3, "bitOr"],
  "^": [4, "bitXor"], "~^": [4, "bitXor"], "^~": [4, "bitXor"], "&": [5, "bitAnd"],
  "==": [6, "equal"], "!=": [6, "notEqual"], "===": [6, "caseEqual"], "!==": [6, "caseNotEqual"],
  "<": [7, "less"], "<=": [7, "lessEqual"], ">": [7, "greater"], ">=": [7, "greaterEqual"],
  "<<": [8, "shiftLeft"], ">>": [8, "shiftRight"], ">>>": [8, "arithmeticShiftRight"],
  "+": [9, "add"], "-": [9, "subtract"], "*": [10, "multiply"], "/": [10, "divide"], "%": [10, "modulo"],
};

const hierarchicalIdentifier = /(?:[A-Za-z_$][\w$]*(?:\[-?\d+\])?\.)*[A-Za-z_$][\w$]*/;
const identifier = new RegExp("^" + hierarchicalIdentifier.source + "$");
const tokens = new RegExp(
  /\s+|#[+-]?\d+(?:\.\d+)?[A-Za-z]*(?=\s)|\d[\d_]*'[sS]?[bBoOdDhH][0-9A-Fa-f_xXzZ?]+|'[01xXzZ]|\d[\d_]*/.source +
    "|" + hierarchicalIdentifier.source + "|" + /"(?:[^"\\\r\n]|\\[^\r\n])*"/.source + "|" +
    /&&&|\|->|\|=>|===|!==|==\?|!=\?|>>>|<<<|\*\*|--|\+\+|[+-]:|~&|~\||\^~|~\^|==|!=|<=|>=|<<|>>|&&|\|\||[()[\]!~+&|^<>*/%,@?:{}\-]/.source,
  "gy",
);

function literal(text: string): AssignmentValue | undefined {
  const raw = text.replace(/_/g, "").toLowerCase();
  if (/^'[01]$/.test(raw)) return { op: "fillBit", args: raw[1] === "1" };
  if (/^'[xz]$/.test(raw)) return { op: "fillUnknown", args: raw[1] as "x" | "z" };
  if (/^\d+$/.test(raw)) {
    if (raw.length > 1233) return;
    const bits = BigInt(raw).toString(2);
    if (bits.length >= 4096) return;
    return { op: "literal", args: [bits.padStart(Math.max(32, bits.length + 1), "0"), true] };
  }
  const sized = /^(\d+)'(s?)([bodh])([0-9a-fxz?]+)$/.exec(raw);
  if (!sized) return;
  const [, count, signed, base, digits] = sized;
  const width = Number(count);
  if (width < 1 || width > 4096) return;
  let bits: string;
  if (base === "d") {
    if (/^[xz?]$/.test(digits)) bits = digits.replace("?", "z");
    else if (/^\d+$/.test(digits)) bits = BigInt(digits).toString(2);
    else return;
  } else {
    const radix = base === "b" ? 2 : base === "o" ? 8 : 16;
    const digitWidth = base === "b" ? 1 : base === "o" ? 3 : 4;
    const parsed = [];
    for (const digit of digits) {
      if (/^[xz?]$/.test(digit)) parsed.push(digit.replace("?", "z").repeat(digitWidth));
      else {
        const value = parseInt(digit, radix);
        if (!Number.isFinite(value)) return;
        parsed.push(value.toString(2).padStart(digitWidth, "0"));
      }
    }
    bits = parsed.join("");
  }
  const highest = bits[0];
  return { op: "literal", args: [bits.slice(-width).padStart(width, /^[xz]$/.test(highest) ? highest : "0"), !!signed] };
}

export function parseAssertionExpression(text: string, timing?: {
  offset: (token: string) => bigint;
  operand: (name: string, delay: bigint) => string;
}, breakpoint?: {
  constantInteger(value: AssignmentValue): number | undefined;
  packedDimensions(name: string): [number, number][] | undefined;
  unpackedRank?(name: string): number | undefined;
  bindUnpacked?(name: string, indices: AssignmentValue[]): string;
  associativeKey?(name: string): "string" | "integer" | undefined;
  bindAssociative?(name: string, key: string | AssignmentValue): string;
  collectionSize?(name: string): string | undefined;
  collectionExists?(name: string): { key: "string" | "integer"; bind(key: string | AssignmentValue): string } | undefined;
  queueLast?(name: string): string | undefined;
  queueIndex?: string;
}) {
  if (text.length > 4096) return;
  const parts: { text: string; start: number; end: number }[] = [];
  let consumed = 0;
  for (const match of text.matchAll(tokens)) {
    consumed = match.index + match[0].length;
    if (!/^\s/.test(match[0])) parts.push({ text: match[0], start: match.index, end: consumed });
  }
  if (consumed !== text.length || !parts.length || parts.length > 256) return;
  const operands = new Map<string, number>();
  const sampledCalls = new Set<string>();
  const operations: Term[] = [];
  const fixedPartSelects: { id: number; left: number; right: number; dimension?: number }[] = [];
  let usesUnsignedIndex = false;
  let operandReferences = 0;
  let cursor = 0;
  let queueIndex = breakpoint?.queueIndex;

  function operand(name: string) {
    operandReferences++;
    const previous = operands.get(name);
    if (previous !== undefined) return previous;
    const id = operands.size;
    operands.set(name, id);
    return id;
  }

  const constant = (value: AssignmentValue, references: number) => {
    if (references) throw Error("Part select bounds and widths must be constant");
    const number = breakpoint?.constantInteger(value);
    if (number === undefined)
      throw Error("Part select requires known integral bounds");
    return number;
  };

  function select(id: number, delay: bigint, dimensions?: [number, number][], depth = 0) {
    cursor++;
    const beforeIndex = operandReferences;
    const index = expression(delay);
    const indexReferences = operandReferences - beforeIndex;
    const operator = parts[cursor]?.text;
    let partSelect: IndexedPartSelect | undefined;
    if (breakpoint && (operator === ":" || operator === "+:" || operator === "-:")) {
      cursor++;
      const beforeBound = operandReferences;
      const bound = expression(delay);
      const end = constant(bound.value, operandReferences - beforeBound);
      if (operator === ":") {
        const start = constant(index.value, indexReferences);
        fixedPartSelects.push({ id, left: start, right: end, dimension: dimensions && depth });
        partSelect = { width: Math.abs(start - end) + 1, ascendingIndices: start <= end };
      } else {
        partSelect = { width: end, ascendingIndices: operator === "+:" };
      }
      const elementWidth = dimensions ? packedCoordinateSelectionWidth(dimensions, depth + 1) : 1;
      if (partSelect.width < 1 || partSelect.width * elementWidth > 4096)
        throw Error("Part select width must be 1–4096 bits");
    }
    const closing = parts[cursor++];
    if (closing?.text !== "]") throw Error("Unclosed select");
    if (partSelect && parts[cursor]?.text === "[")
      throw Error("A part select must be the final packed selection");
    return { index: index.value, partSelect, end: closing.end };
  }

  function primary(delay: bigint): Term {
    const part = parts[cursor++];
    if (!part) throw Error("Incomplete expression");
    if (part.text === "(") {
      const inside = expression(delay);
      const next = parts[cursor++];
      if (next?.text !== ")") throw Error("Unclosed parentheses");
      return { ...inside, start: part.start, end: next.end };
    }
    if (timing && part.text.startsWith("#")) {
      const inside = primary(delay + timing.offset(part.text.slice(1)));
      return { ...inside, start: part.start };
    }
    const operator = Object.hasOwn(unary, part.text) ? unary[part.text] : undefined;
    if (operator) {
      const child = primary(delay);
      const term: Term = { start: part.start, end: child.end, value: { op: "unary", args: [operator, child.value] } };
      operations.push(term);
      return term;
    }
    if (sampledFunctions.has(part.text) && parts[cursor]?.text === "(") {
      cursor++;
      let depth = 1;
      while (cursor < parts.length) {
        const next = parts[cursor++];
        if (next.text === "(") depth++;
        if (next.text === ")" && --depth === 0) {
          const call = text.slice(part.start, next.end);
          sampledCalls.add(call);
          const term: Term = {
            start: part.start, end: next.end, value: { op: "signal", args: operand(call) },
          };
          operations.push(term);
          return term;
        }
      }
      throw Error("Unclosed sampled function");
    }
    if (identifier.test(part.text)) {
      let name = timing ? timing.operand(part.text, delay) : part.text;
      let operandEnd = part.end;
      const sizeOperand = parts[cursor]?.text === "(" && breakpoint?.collectionSize?.(name);
      const exists = parts[cursor]?.text === "(" && breakpoint?.collectionExists?.(name);
      const keyType = exists ? exists.key : breakpoint?.associativeKey?.(name);
      const unpackedRank = breakpoint?.unpackedRank?.(name);
      if (sizeOperand) {
        cursor++;
        const closing = parts[cursor++];
        if (closing?.text !== ")") throw Error("Collection size takes no arguments");
        name = sizeOperand;
        operandEnd = closing.end;
      } else if (keyType) {
        if (parts[cursor++]?.text !== (exists ? "(" : "[")) throw Error("Expected an associative key");
        const key = keyType === "string" ? parts[cursor++]?.text : expression(delay).value;
        const closing = parts[cursor++];
        if (key === undefined || closing?.text !== (exists ? ")" : "]")) throw Error("Expected an associative key");
        name = exists ? exists.bind(key) : breakpoint!.bindAssociative!(name, key);
        operandEnd = closing.end;
      } else if (unpackedRank) {
        const indices: AssignmentValue[] = [];
        for (let axis = 0; axis < unpackedRank; axis++) {
          if (parts[cursor++]?.text !== "[") throw Error("Expected an unpacked subscript");
          const previousQueue = queueIndex;
          queueIndex = breakpoint?.queueLast?.(name);
          indices.push(expression(delay).value);
          queueIndex = previousQueue;
          const closing = parts[cursor++];
          if (closing?.text !== "]") throw Error("Expected an unpacked index");
          operandEnd = closing.end;
        }
        name = breakpoint!.bindUnpacked!(name, indices);
      }
      if (name === "$" && queueIndex) name = queueIndex;
      const id = operand(name);
      if (parts[cursor]?.text !== "[") return { ...part, end: operandEnd, value: { op: "signal", args: id } };
      const dimensions = breakpoint?.packedDimensions(name);
      if (dimensions) {
        const indices: AssignmentValue[] = [];
        let term: Term | undefined;
        while (parts[cursor]?.text === "[") {
          if (indices.length === dimensions.length) throw Error("Too many packed indices");
          const { index, partSelect, end } = select(id, delay, dimensions, indices.length);
          let value: AssignmentValue;
          if (partSelect) {
            value = { op: "packedPartSelect", args: [id, indices, dimensions, index, partSelect] };
          } else {
            indices.push(index);
            value = { op: "packedIndexedSelect", args: [id, indices, dimensions] };
          }
          term = { start: part.start, end, value };
        }
        if (!term) throw Error("Expected a packed index");
        operations.push(term);
        return term;
      }
      const { index, partSelect, end } = select(id, delay);
      let value: AssignmentValue = partSelect
        ? { op: "indexedPartSelect", args: [id, index, partSelect] }
        : { op: "bitSelect", args: [id, index] };
      if (index.op === "signal" && !breakpoint) {
        usesUnsignedIndex = true;
        value = { op: "bitSelect", args: [id, { op: "cast", args: [null, false, false, index] }] };
      }
      const term: Term = {
        start: part.start, end, value,
      };
      operations.push(term);
      return term;
    }
    const value = literal(part.text);
    if (!value) throw Error("Unsupported operand");
    return { ...part, value };
  }

  function expression(delay: bigint, priority = 1): Term {
    let left = primary(delay);
    while (cursor < parts.length) {
      const token = parts[cursor].text;
      const operator = Object.hasOwn(binary, token) ? binary[token] : undefined;
      if (!operator || operator[0] < priority) break;
      cursor++;
      const right = expression(delay, operator[0] + 1);
      const value: AssignmentValue = { op: "binary", args: [operator[1], left.value, right.value] };
      left = { start: left.start, end: right.end,
        value: token === "~^" || token === "^~" ? { op: "unary", args: ["bitNot", value] } : value };
      operations.push(left);
    }
    return left;
  }

  try {
    const result = expression(0n);
    if (cursor === parts.length)
      return { result: result.value, operands: [...operands.keys()], operations, sampledCalls, usesUnsignedIndex, fixedPartSelects };
  } catch {
    return;
  }
}
