// SPDX-License-Identifier: MPL-2.0

export type NameCapture = {
  type: "string" | "integer" | "hierarchy" | "char";
  length?: number;
  exclude?: string;
  excludeDigits?: boolean;
  allowEmpty?: boolean;
};
type Captures = Map<string, string[]>;
type Expression = (captures: Captures) => bigint;
type ReferenceToken = string | { name: string; capture: NameCapture };
type CaptureLookup = (name: string, index: string) => (captures: Captures) => string;

const builtinCaptures: Record<string, NameCapture> = {
  s: { type: "string" }, d: { type: "integer" },
  h: { type: "hierarchy" }, c: { type: "char" },
};
const operators = new Map<string, [number, (left: bigint, right: bigint) => bigint]>([
  ["+", [1, (left, right) => left + right]], ["-", [1, (left, right) => left - right]],
  ["*", [2, (left, right) => left * right]], ["/", [2, (left, right) => left / right]],
  ["%", [2, (left, right) => left % right]],
]);
const maxIndexMagnitude = 10n ** 4096n;

export function parseNameCaptures(input: unknown): Record<string, NameCapture> {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Specify comparison name variable definitions.");
  const entries: [string, NameCapture][] = [];
  for (const [name, value] of Object.entries(input)) {
    if (!/^[A-Za-z]$/.test(name) || Object.hasOwn(builtinCaptures, name) ||
        !value || !["string", "integer", "hierarchy", "char"].includes(value.type) ||
        (value.length !== undefined && (value.type === "char" ||
          !Number.isInteger(value.length) || value.length < 1 || value.length > 4096)) ||
        (value.exclude !== undefined && (typeof value.exclude !== "string" || /[\0\r\n]/.test(value.exclude))) ||
        (value.excludeDigits !== undefined && typeof value.excludeDigits !== "boolean") ||
        (value.allowEmpty !== undefined && typeof value.allowEmpty !== "boolean"))
      throw Error("Invalid comparison name variable " + name + ".");
    const { type, length, exclude, excludeDigits, allowEmpty } = value;
    entries.push([name, { type, length, exclude, excludeDigits, allowEmpty }]);
  }
  return Object.fromEntries(entries);
}

function expressionParser(
  tail: string,
  captureAt: CaptureLookup,
  definitions: Record<string, NameCapture>,
) {
  const token = /\s*(%([0-9]*)([A-Za-z])|[0-9]+|[-+*/%()])/y;
  let current = token.exec(tail);
  let tokenCount = 0;
  const consume = () => {
    if (++tokenCount > 128) throw Error("Comparison name expression has too many terms.");
    const previous = current;
    current = token.exec(tail);
    return previous;
  };
  function expression(precedence: number): Expression {
    const item = consume();
    if (!item) throw Error("Incomplete comparison name expression.");
    let left: Expression;
    if (item[1] === "(") {
      left = expression(0);
      if (consume()?.[1] !== ")") throw Error("Unclosed comparison name expression.");
    } else if (item[1] === "-" || item[1] === "+") {
      const operand = expression(3);
      left = item[1] === "-" ? captures => -operand(captures) : operand;
    } else if (item[3] && definitions[item[3]]?.type === "integer") {
      const digits = captureAt(item[3], item[2]);
      left = captures => {
        const value = digits(captures);
        if (!value) throw RangeError("Empty integer capture.");
        return BigInt(value);
      };
    } else if (/^[0-9]+$/.test(item[1])) {
      const value = BigInt(item[1]);
      left = () => value;
    } else throw Error("Invalid operand in comparison name expression.");
    for (let operator = operators.get(current?.[1] ?? "");
         operator && operator[0] >= precedence; operator = operators.get(current?.[1] ?? "")) {
      consume();
      const [priority, apply] = operator;
      const previous = left;
      const right = expression(priority + 1);
      left = captures => {
        const result = apply(previous(captures), right(captures));
        if (result >= maxIndexMagnitude || result <= -maxIndexMagnitude)
          throw RangeError("Comparison name expression exceeds the index size limit.");
        return result;
      };
    }
    return left;
  }
  const evaluate = expression(0);
  if (current?.[1] !== ")") throw Error("Invalid comparison name expression.");
  return { evaluate, length: current.index + current[0].length };
}

function captureEnds(text: string, start: number, capture: NameCapture, noCase: boolean) {
  const { type, length, allowEmpty, exclude, excludeDigits } = capture;
  const ends = allowEmpty ? [start] : [];
  const hierarchy = type === "hierarchy";
  const limit = type === "char" ? 1 : !hierarchy && length ? length : text.length;
  const excluded = noCase ? exclude?.toLowerCase() : exclude;
  let components = 1, componentLength = 0;
  for (let end = start; end < text.length && end - start < limit; end++) {
    const char = text[end];
    if (excluded?.includes(noCase ? char.toLowerCase() : char) ||
        (excludeDigits && /[0-9]/.test(char)) ||
        (type === "integer" && !/[0-9]/.test(char))) break;
    if (char === ".") {
      if (!hierarchy || componentLength === 0 || components === length) break;
      components++;
      componentLength = 0;
      continue;
    }
    componentLength++;
    if (hierarchy ? !length || components === length : !length || end - start + 1 === length)
      ends.push(end + 1);
  }
  return ends;
}

function matchReference(tokens: ReferenceToken[], text: string, noCase: boolean): Captures | undefined {
  const failures = tokens.map(() => new Set<number>());
  const captures: Captures = new Map();
  const startsWith = (literal: string, offset: number) => noCase
    ? text.slice(offset, offset + literal.length).toLowerCase() === literal.toLowerCase()
    : text.startsWith(literal, offset);
  function match(index: number, offset: number): boolean {
    if (index === tokens.length) return offset === text.length;
    const failed = failures[index];
    if (failed.has(offset)) return false;
    const token = tokens[index];
    if (typeof token === "string") {
      if (startsWith(token, offset) && match(index + 1, offset + token.length)) return true;
    } else {
      const values = captures.get(token.name) ?? [];
      captures.set(token.name, values);
      const ends = captureEnds(text, offset, token.capture, noCase);
      for (let i = ends.length - 1; i >= 0; i--) {
        const end = ends[i];
        const next = tokens[index + 1];
        if (typeof next === "string" && !startsWith(next, end)) continue;
        values.push(text.slice(offset, end));
        if (match(index + 1, end)) return true;
        values.pop();
      }
    }
    failed.add(offset);
    return false;
  }
  return match(0, 0) ? captures : undefined;
}

export function compileNamePattern(
  reference: string,
  candidate: string,
  variables: Record<string, NameCapture> = {},
  noCase = false,
) {
  const captures: Record<string, NameCapture> = { ...builtinCaptures, ...variables };
  const counts = new Map<string, number>();
  const tokens: ReferenceToken[] = [];
  const referenceParts = reference.match(/[^%]+|%[A-Za-z%.]|%/g) ?? [];
  for (const part of referenceParts) {
    if (part[0] !== "%") tokens.push(part);
    else if (part === "%%" || part === "%.") tokens.push(part[1]);
    else {
      const name = part[1];
      if (!name || !Object.hasOwn(captures, name))
        throw Error("Unknown comparison name variable " + part + ".");
      tokens.push({ name, capture: captures[name] });
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  if (tokens.length > 128) throw Error("Comparison name pattern has too many parts.");
  const captureAt = (name: string, index: string) => {
    const occurrence = index ? Number(index) : 1;
    if (occurrence < 1 || occurrence > (counts.get(name) ?? 0))
      throw Error("Comparison name pattern references an unavailable capture.");
    return (match: Captures) => match.get(name)![occurrence - 1];
  };
  const parts: (string | ((match: Captures) => string))[] = [];
  let rest = candidate;
  while (rest) {
    const literal = /^[^%]+/.exec(rest)?.[0];
    if (literal) {
      parts.push(literal);
      rest = rest.slice(literal.length);
    } else if (rest.startsWith("%(")) {
      const { evaluate, length } = expressionParser(rest.slice(2), captureAt, captures);
      parts.push(match => String(evaluate(match)));
      rest = rest.slice(2 + length);
    } else {
      const capture = /^%([0-9]*)([A-Za-z])/.exec(rest);
      if (capture) {
        parts.push(captureAt(capture[2], capture[1]));
        rest = rest.slice(capture[0].length);
      } else if (rest.startsWith("%%") || rest.startsWith("%.")) {
        parts.push(rest[1]);
        rest = rest.slice(2);
      } else throw Error("Invalid escape in comparison name replacement.");
    }
  }
  return (name: string) => {
    const match = matchReference(tokens, name, noCase);
    if (!match) return;
    try {
      return parts.map(part => typeof part === "string" ? part : part(match)).join("");
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  };
}
