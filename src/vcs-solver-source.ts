// SPDX-License-Identifier: MPL-2.0

import { solverExpressionPaths, solverPathReferences, type SolverPackedMember } from "./vcs-solver-distribution";

type Token = { text: string; offset: number; end: number };

function tokens(source: string): Token[] {
  const pattern = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"|\\[^\s]+|(?:\d[\d_]*)?'[sS]?[bBoOdDhH][\da-fA-FxXzZ?_]+|[\w$]+|===|!==|>>|==|!=|<=|>=|&&|\|\||::|->|[^\s]/g;
  return [...source.matchAll(pattern)].flatMap(match => {
    const text = match[0];
    if (text.startsWith("//") || text.startsWith("/*")) return [];
    return [{ text, offset: match.index, end: match.index + text.length }];
  });
}

const closing = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const closingTokens = new Set(closing.values());

function closingIndex(items: Token[], start: number) {
  const end = closing.get(items[start]?.text);
  if (!end) return -1;
  const pending = [end];
  for (let index = start + 1; index < items.length; index++) {
    const text = items[index].text;
    const next = closing.get(text);
    if (next) pending.push(next);
    else if (closingTokens.has(text)) {
      if (pending.pop() !== text) return -1;
      if (!pending.length) return index;
    }
  }
  return -1;
}

function topLevel(items: Token[], separator: string) {
  const positions: number[] = [];
  for (let index = 0; index < items.length; index++) {
    const text = items[index].text;
    if (text === separator) positions.push(index);
    if (closing.has(text)) {
      index = closingIndex(items, index);
      if (index < 0) return [];
    }
  }
  return positions;
}

function unwrap(items: Token[]) {
  while (items.length > 1 && items[0].text === "(" && closingIndex(items, 0) === items.length - 1)
    items = items.slice(1, -1);
  return items;
}

type Guard = { tokens: Token[]; negated: boolean };
type LoopIndex = { array: string; index: string; dimension: number };
type ConstraintStatement = {
  tokens: Token[];
  guards: Guard[];
  loops: LoopIndex[];
  start: number;
  end: number;
};

function foreachIndices(condition: Token[]): LoopIndex[] {
  const match = /^([A-Za-z_$][\w$]*)\s+\[\s*(.*?)\s*\]$/.exec(condition.map(item => item.text).join(" "));
  if (!match) return [];
  const [, array, indexList] = match;
  const indices = indexList.split(",").map(index => index.trim());
  if (!indices.every(index => !index || /^[A-Za-z_$][\w$]*$/.test(index))) return [];
  return indices.flatMap((index, dimension) => index ? [{ array, index, dimension }] : []);
}

function readStatements(body: Token[]) {
  const statements: ConstraintStatement[] = [];

  function statement(start: number, guards: Guard[], loops: LoopIndex[], depth: number): number {
    const token = body[start]?.text;
    if (!token || depth > 32) return -1;
    if (token === "{") {
      const end = closingIndex(body, start);
      if (end < 0) return -1;
      let index = start + 1;
      while (index < end) {
        index = statement(index, guards, loops, depth + 1);
        if (index < 0) return -1;
      }
      return index === end ? end + 1 : -1;
    }
    if (token === "if" || token === "foreach") {
      if (body[start + 1]?.text !== "(") return -1;
      const close = closingIndex(body, start + 1);
      if (close < 0) return -1;
      const condition = body.slice(start + 2, close);
      if (token === "foreach") {
        const indices = foreachIndices(condition);
        const count = statements.length;
        const end = statement(close + 1, guards, [...loops, ...indices], depth + 1);
        if (!indices.length) statements.length = count;
        return end;
      }
      const count = statements.length;
      const end = statement(close + 1, [...guards, { tokens: condition, negated: false }], loops, depth + 1);
      if (end < 0) return -1;
      if (body[end]?.text === "else")
        return statement(end + 1, [...guards, { tokens: condition, negated: true }], loops, depth + 1);
      if (guards.length === 0 && loops.length === 0 && statements.length === count + 1 &&
          statements[count].start === body[close + 1].offset)
        statements[count].start = body[start].offset;
      return end;
    }
    let end = start;
    while (end < body.length && body[end].text !== ";") {
      const current = body[end].text;
      if (closingTokens.has(current)) return -1;
      if (closing.has(current)) {
        end = closingIndex(body, end);
        if (end < 0) return -1;
      }
      end++;
    }
    if (end >= body.length) return -1;
    if (end > start) statements.push({
      tokens: body.slice(start, end), guards, loops, start: body[start].offset, end: body[end].end,
    });
    return end + 1;
  }

  let index = 0;
  while (index < body.length) {
    index = statement(index, [], [], 0);
    if (index < 0) return [];
  }
  return statements;
}

function unsignedLiteral(text: string) {
  const literal = text.toLowerCase().replaceAll("_", "");
  if (/^\d+$/.test(literal)) return { value: BigInt(literal), width: "" };
  const match = /^(\d*)'([bodh])([0-9a-f]+)$/.exec(literal);
  if (!match) return;
  const [, width, radix, digits] = match;
  try {
    return { width, value: BigInt({ b: "0b", o: "0o", d: "", h: "0x" }[radix] + digits) };
  } catch {
    return;
  }
}

function signedSubscriptTokens(items: Token[]) {
  const normalized: Token[] = [];
  for (let index = 0; index < items.length; index++) {
    const token = items[index];
    const number = items[index + 1];
    if (token.text === "-" && items[index - 1]?.text === "[" &&
        number && /^\d+$/.test(number.text) && items[index + 2]?.text === "]") {
      normalized.push({ text: "-" + number.text, offset: token.offset, end: number.end });
      index++;
    } else normalized.push(token);
  }
  return normalized;
}

function matchesLoopSubscript(source: Token[], index: number, loop: LoopIndex) {
  if (source[index - 1]?.text !== "[" || source[index + 1]?.text !== "]") return false;
  let root = index - 2;
  for (let dimension = 0; dimension < loop.dimension; dimension++) {
    if (source[root]?.text !== "]" || source[root - 2]?.text !== "[" ||
        !/^(?:-?\d+|[A-Za-z_$][\w$]*)$/.test(source[root - 1]?.text ?? "")) return false;
    root -= 3;
  }
  const qualifier = source[root - 1]?.text;
  return source[root]?.text === loop.array && qualifier !== "." && qualifier !== "::";
}

function matchTokens(source: Token[], report: Token[], loops: LoopIndex[], bindings: Map<LoopIndex, string>,
  packedMembers: readonly SolverPackedMember[]) {
  source = normalizeIndexedRanges(source, packedMembers);
  source = normalizeDynamicPackedSource(source, packedMembers);
  report = normalizeDynamicPackedReport(report, packedMembers);
  source = signedSubscriptTokens(source);
  report = signedSubscriptTokens(report);
  if (source.length !== report.length) return false;
  return source.every(({ text }, index) => {
    const actual = report[index].text;
    const loop = loops.findLast(loop => loop.index === text);
    if (loop) {
      if (!matchesLoopSubscript(source, index, loop) || !/^-?\d+$/.test(actual)) return false;
      const binding = bindings.get(loop);
      if (binding !== undefined) return binding === actual;
      bindings.set(loop, actual);
      return true;
    }
    if (text === actual) return true;
    const a = unsignedLiteral(text);
    const b = unsignedLiteral(actual);
    return a && b && a.value === b.value && (!a.width || !b.width || a.width === b.width);
  });
}

function reportedGuards(items: Token[]): Guard[] {
  items = unwrap(items);
  const parts = topLevel(items, "&&");
  if (parts.length) {
    const first = parts[0];
    return [...reportedGuards(items.slice(0, first)), ...reportedGuards(items.slice(first + 1))];
  }
  if (items[0]?.text === "!" && items[1]?.text === "(" && closingIndex(items, 1) === items.length - 1)
    return [{ tokens: unwrap(items.slice(1)), negated: true }];
  return [{ tokens: items, negated: false }];
}

function matchesReport(candidate: ConstraintStatement, expression: Token[], packedMembers: readonly SolverPackedMember[]) {
  const sourceSoft = candidate.tokens[0]?.text === "soft";
  const reportSoft = expression[0]?.text === "soft" || expression.at(-1)?.text === "soft";
  if (sourceSoft !== reportSoft) return false;
  if (expression[0]?.text === "soft") expression = expression.slice(1);
  else if (reportSoft) expression = expression.slice(0, -1);
  expression = unwrap(expression);
  const arrows = topLevel(expression, "->");
  if (arrows.length > 1) return false;
  const arrow = arrows[0];
  const guards = arrow === undefined ? [] : reportedGuards(expression.slice(0, arrow));
  // A source guard can itself contain a conjunction.
  const sourceGuards = candidate.guards.flatMap(guard => guard.negated
    ? [{ ...guard, tokens: unwrap(guard.tokens) }] : reportedGuards(guard.tokens));
  if (guards.length !== sourceGuards.length) return false;
  const bindings = new Map<LoopIndex, string>();
  if (!sourceGuards.every((guard, index) => guard.negated === guards[index].negated &&
      matchTokens(guard.tokens, guards[index].tokens, candidate.loops, bindings, packedMembers))) return false;
  const value = arrow === undefined ? expression : expression.slice(arrow + 1);
  return matchTokens(unwrap(candidate.tokens.slice(sourceSoft ? 1 : 0)), unwrap(value), candidate.loops, bindings, packedMembers);
}

function normalizeIndexedRanges(items: Token[], members: readonly SolverPackedMember[]) {
  if (!members.length || !items.some(item => item.text === ":")) return items;
  const paths = members.flatMap(member => member.dimensions ? [{
    path: tokens(member.name).map(token => token.text), dimensions: member.dimensions,
  }] : []);
  const normalized = [...items];
  for (let start = 0; start < normalized.length; start++) {
    if (normalized[start - 1]?.text === "." || normalized[start - 1]?.text === "::") continue;
    const member = paths.find(({ path }) => path.every((part, index) => part === normalized[start + index]?.text));
    if (!member) continue;
    let index = start + member.path.length;
    for (const [left, right] of member.dimensions) {
      if (normalized[index]?.text !== "[") break;
      const close = closingIndex(normalized, index);
      if (close < 0) break;
      const range = normalized.slice(index + 1, close).map(token => token.text).join("");
      const match = /^(-?\d+)([+-]):(\d+)$/.exec(range);
      if (match) {
        const base = Number(match[1]), width = Number(match[3]);
        const edge = base + (match[2] === "+" ? width - 1 : 1 - width);
        if (width > 0 && [base, edge].every(value =>
          Number.isSafeInteger(value) && value >= Math.min(left, right) && value <= Math.max(left, right))) {
          const first = left <= right ? Math.min(base, edge) : Math.max(base, edge);
          const last = first === base ? edge : base;
          const replacement = tokens("[" + (width === 1 ? first : first + ":" + last) + "]");
          normalized.splice(index, close - index + 1, ...replacement);
          index += replacement.length;
          continue;
        }
      }
      index = close + 1;
    }
  }
  return normalized;
}

function packedSelection(selection: string) {
  const match = /^(.*)\[(\d+)(?::(\d+))?\]$/.exec(selection);
  if (!match) return;
  const [, root, first, last = first] = match;
  const high = Number(first), low = Number(last);
  if (Number.isSafeInteger(high) && Number.isSafeInteger(low) && high >= low) return { root, high, low };
}

type PackedOffset = { constant: bigint; terms: Map<string, bigint> };

function addOffset(target: PackedOffset, source: PackedOffset, scale: bigint) {
  target.constant += source.constant * scale;
  for (const [name, coefficient] of source.terms)
    target.terms.set(name, (target.terms.get(name) ?? 0n) + coefficient * scale);
  return target;
}

function packedOffset(items: Token[], depth = 0): PackedOffset | undefined {
  if (depth > 24) return;
  items = unwrap(items);
  if (items.length === 1) {
    const text = items[0].text;
    if (/^\d+$/.test(text)) return { constant: BigInt(text), terms: new Map() };
    if (/^[A-Za-z_$][\w$]*$/.test(text)) return { constant: 0n, terms: new Map([[text, 1n]]) };
    return;
  }
  if ((items[0]?.text === "signed" || items[0]?.text === "32") && items[1]?.text === "'" &&
      items[2]?.text === "(" && closingIndex(items, 2) === items.length - 1) {
    const inner = packedOffset(items.slice(2), depth + 1);
    if (inner?.terms.size === 1 && inner.constant === 0n && [...inner.terms.values()][0] === 1n) return inner;
    return;
  }
  const additive = Math.max(topLevel(items, "+").at(-1) ?? -1, topLevel(items, "-").at(-1) ?? -1);
  const split = additive >= 0 ? additive : topLevel(items, "*").at(-1);
  if (split === undefined) return;
  const left = split === 0 && items[0].text === "-" ? { constant: 0n, terms: new Map<string, bigint>() }
    : packedOffset(items.slice(0, split), depth + 1);
  const right = packedOffset(items.slice(split + 1), depth + 1);
  if (!left || !right) return;
  if (items[split].text === "*") {
    if (!left.terms.size) return addOffset({ constant: 0n, terms: new Map() }, right, left.constant);
    if (!right.terms.size) return addOffset({ constant: 0n, terms: new Map() }, left, right.constant);
    return;
  }
  return addOffset(left, right, items[split].text === "-" ? -1n : 1n);
}

function packedOffsetToken(root: string, width: number, offset: PackedOffset, span: Token): Token | undefined {
  const terms = [...offset.terms].filter(([, coefficient]) => coefficient !== 0n).sort(([a], [b]) => a.localeCompare(b));
  if (!terms.length || width < 1 || !Number.isSafeInteger(width)) return;
  return { ...span, text: "packed offset " + root + " " + width + " " + offset.constant +
    " " + terms.map(([name, coefficient]) => name + "=" + coefficient).join(",") };
}

function dynamicSourceSelect(items: Token[], start: number, member: SolverPackedMember) {
  const dimensions = member.dimensions;
  const range = packedSelection(member.selection);
  const path = tokens(member.name);
  if (!dimensions || !range || !path.every(({ text }, index) => items[start + index]?.text === text)) return;
  let end = start + path.length;
  let stride = range.high - range.low + 1;
  let width = stride;
  const offset: PackedOffset = { constant: BigInt(range.low), terms: new Map() };
  for (const [left, right] of dimensions) {
    if (items[end]?.text !== "[") break;
    const close = closingIndex(items, end);
    if (close < 0) return;
    const index = items.slice(end + 1, close).map(token => token.text).join("");
    const select = /^(-?\d+|[A-Za-z_$][\w$]*)(?:(:|[+-]:)(-?\d+))?$/.exec(index);
    if (!select) return;
    const [, base, operator, argument] = select;
    const direction = left >= right ? 1n : -1n;
    stride /= Math.abs(left - right) + 1;
    let low = /^-?\d+$/.test(base) ? BigInt(base) : undefined;
    let count = 1n;
    if (operator === ":") {
      if (low === undefined) return;
      const end = BigInt(argument);
      count = (low - end) * direction + 1n;
      low = end;
    } else if (operator) {
      count = BigInt(argument);
      const adjust = operator === "+:" && direction < 0n ? count - 1n
        : operator === "-:" && direction > 0n ? 1n - count : 0n;
      if (low === undefined) offset.constant += adjust * direction * BigInt(stride);
      else low += adjust;
    }
    if (count < 1n || count > BigInt(Math.abs(left - right) + 1)) return;
    if (low !== undefined) {
      const position = (low - BigInt(right)) * direction;
      if (position < 0n || position + count > BigInt(Math.abs(left - right) + 1)) return;
      offset.constant += position * BigInt(stride);
    } else {
      const coefficient = direction * BigInt(stride);
      offset.constant -= BigInt(right) * coefficient;
      offset.terms.set(base, (offset.terms.get(base) ?? 0n) + coefficient);
    }
    width = Number(count) * stride;
    end = close + 1;
    if (operator) break;
  }
  if (items[end]?.text === "[" || items[end]?.text === ".") return;
  const token = packedOffsetToken(range.root, width, offset, items[start]);
  if (token) return { end, token };
}

function normalizeDynamicPackedSource(items: Token[], members: readonly SolverPackedMember[]) {
  if (!members.length || !items.some(token => token.text === "[")) return items;
  const result: Token[] = [];
  for (let index = 0; index < items.length;) {
    const qualified = items[index - 1]?.text === "." || items[index - 1]?.text === "::";
    let mapped;
    if (!qualified) {
      for (const member of members) {
        mapped = dynamicSourceSelect(items, index, member);
        if (mapped) break;
      }
    }
    result.push(mapped?.token ?? items[index]);
    index = mapped?.end ?? index + 1;
  }
  return result;
}

function decodePackedShift(items: Token[], width: number, members: readonly SolverPackedMember[], span: Token) {
  items = unwrap(items);
  const shifts = topLevel(items, ">>");
  if (shifts.length !== 1) return;
  const split = shifts[0];
  const left = unwrap(items.slice(0, split)).map(token => token.text).join("");
  const selection = packedSelection(left);
  const roots = members.map(({ selection }) => packedSelection(selection)?.root);
  if (!roots.includes(selection?.root ?? left) ||
      (selection && (!members.some(member => member.selection === left) || width > selection.high - selection.low + 1))) return;
  const offset = packedOffset(items.slice(split + 1));
  if (!offset) return;
  offset.constant += BigInt(selection?.low ?? 0);
  return packedOffsetToken(selection?.root ?? left, width, offset, span);
}

function normalizeDynamicPackedReport(items: Token[], members: readonly SolverPackedMember[]) {
  if (!members.length || !items.some(token => token.text === ">>")) return items;
  const result: Token[] = [];
  for (let index = 0; index < items.length; index++) {
    const start = items[index];
    const cast = /^\d+$/.test(start.text) && items[index + 1]?.text === "'" && items[index + 2]?.text === "(";
    const end = closingIndex(items, cast ? index + 2 : index);
    let token: Token | undefined;
    if (end >= 0 && cast) {
      token = decodePackedShift(items.slice(index + 2, end + 1), Number(start.text), members, start);
    } else if (end >= 0 && start.text === "(") {
      const body = unwrap(items.slice(index, end + 1));
      const and = topLevel(body, "&");
      const mask = and.length === 1 && body.length - and[0] === 2 && unsignedLiteral(body[and[0] + 1].text);
      if (mask && mask.width && mask.value > 0n && (mask.value & (mask.value + 1n)) === 0n) {
        const width = mask.value.toString(2).length;
        if (width === Number(mask.width)) token = decodePackedShift(body.slice(0, and[0]), width, members, start);
      }
    }
    result.push(token ?? start);
    if (token) index = end;
  }
  const withoutWrappers: Token[] = [];
  for (let index = 0; index < result.length; index++) {
    const item = result[index];
    if (item.text.startsWith("packed offset ")) {
      while (withoutWrappers.at(-1)?.text === "(" && result[index + 1]?.text === ")") {
        if (/^(?:[A-Za-z_$][\w$]*|\]|\))$/.test(withoutWrappers.at(-2)?.text ?? "")) break;
        withoutWrappers.pop();
        index++;
      }
    }
    withoutWrappers.push(item);
  }
  return withoutWrappers;
}

function packedMemberReference(
  reference: NonNullable<ReturnType<typeof packedSelection>>,
  member: SolverPackedMember,
) {
  const range = packedSelection(member.selection);
  if (!range || range.root !== reference.root || reference.high > range.high || reference.low < range.low) return;
  if (range.high === reference.high && range.low === reference.low) return member.name;
  if (!member.dimensions) return;
  let high = reference.high - range.low, low = reference.low - range.low;
  let stride = range.high - range.low + 1;
  let name = member.name;
  for (const [left, right] of member.dimensions) {
    stride /= Math.abs(left - right) + 1;
    const direction = left >= right ? 1 : -1;
    const first = right + direction * Math.floor(high / stride);
    const last = right + direction * Math.floor(low / stride);
    high %= stride;
    low %= stride;
    if (high === stride - 1 && low === 0)
      return name + "[" + first + (first === last ? "" : ":" + last) + "]";
    if (first !== last) return;
    name += "[" + first + "]";
  }
}

export function solverPackedExpression(expression: string, members: readonly SolverPackedMember[]) {
  if (!members.length) return expression;
  const selection = String.raw`[A-Za-z_$][\w$]*(?:\[-?\d+\]|\.[A-Za-z_$][\w$]*)*\[\d+(?::\d+)?\]`;
  const patterns = [
    String.raw`"(?:[^"\\]|\\.)*"`,
    String.raw`(?<![\w$.'])\(signed'\(\((${selection})\)\)\)`,
    String.raw`(?<![\w$.:])signed'\(\((${selection})\)\)`,
    String.raw`(?<![\w$.'])\((${selection})\)`,
    String.raw`(?<![\w$.:])(${selection})(?![\w$.\[])`,
  ];
  const normalized = expression.replace(new RegExp(patterns.join("|"), "g"),
    (text: string, wrappedCast?: string, cast?: string, wrapped?: string, direct?: string) => {
      const key = wrappedCast ?? cast ?? wrapped ?? direct;
      const reference = key ? packedSelection(key) : undefined;
      if (!reference) return text;
      const matching = members.flatMap(member => {
        const name = packedMemberReference(reference, member);
        return name ? [name] : [];
      });
      return matching.length === 1 ? matching[0] : text;
    });
  if (normalized === expression) return expression;
  return normalized.replace(/"(?:[^"\\]|\\.)*"|\((-\d+)\)/g, (text, number?: string) => {
    return number ?? text;
  });
}

type SolverSourceRange = { start: number; end: number };
export type SolverMacroExpansion = SolverSourceRange & { text: string };

const conditionalDirectives = new Map([
  ["ifdef", 3], ["ifndef", 3], ["elsif", 3], ["else", 2], ["endif", 2],
]);

function conditionalDirectiveLength(items: Token[], index: number) {
  return items[index]?.text === "`" ? conditionalDirectives.get(items[index + 1]?.text) ?? 0 : 0;
}

function constraintHeader(items: Token[], name: string, declarationStart: number, declarationEnd: number) {
  const starts = items.flatMap((token, index) => token.text === "constraint" &&
    items[index + 1]?.text === name && items[index + 2]?.text === "{" &&
    token.offset <= declarationEnd && items[index + 1].end > declarationStart ? [index] : []);
  if (starts.length === 1) return starts[0];
}

function constraintBody(items: Token[], name: string, declarationStart: number, declarationEnd: number) {
  const start = constraintHeader(items, name, declarationStart, declarationEnd);
  if (start === undefined) return;
  const end = closingIndex(items, start + 2);
  if (end < 0) return;
  return {
    body: items.slice(start + 3, end),
    start: items[start + 2].end,
    end: items[end].offset,
  };
}

export function solverConstraintMacroRange(source: string, name: string, declarationStart: number, declarationEnd: number) {
  return constraintMacroRange(tokens(source), source.length, name, declarationStart, declarationEnd);
}

function constraintMacroRange(items: Token[], sourceLength: number, name: string, declarationStart: number, declarationEnd: number) {
  const block = constraintBody(items, name, declarationStart, declarationEnd);
  if (block && !block.body.some(token => token.text === "`")) return;
  const header = constraintHeader(items, name, declarationStart, declarationEnd);
  if (header !== undefined) {
    const end = items.slice(header + 3).find(token => token.text === "endclass")?.offset ?? sourceLength;
    const body = block?.body ?? items.slice(header + 3).filter(token => token.offset < end);
    if (body.some((token, index) => token.text === "`" && body[index + 1]?.text === "include"))
      return { start: items[header + 2].end, end: block?.end ?? end, conditional: false, includes: true };
    if (block && !block.body.some((_, index) => conditionalDirectiveLength(block.body, index) > 0))
      return { start: block.start, end: block.end, conditional: false };

    // An inactive branch can contain braces that do not balance with the active ones.
    return { start: items[header + 2].end, end, conditional: true };
  }
  const call = solverConstraintCallRange(items, declarationStart, declarationEnd);
  return call && { ...call, conditional: false };
}

function solverConstraintCallRange(items: Token[], declarationStart: number, declarationEnd: number) {
  const calls = items.flatMap((token, index) => {
    if (token.text !== "`" || token.offset < declarationStart || token.offset > declarationEnd ||
        !/^[A-Za-z_$][\w$]*$/.test(items[index + 1]?.text ?? "")) return [];
    const end = items[index + 2]?.text === "(" ? closingIndex(items, index + 2) : index + 1;
    return end < 0 ? [] : [{ start: token.offset, end: items[end].end }];
  });
  if (calls.length) return { start: calls[0].start, end: Math.max(...calls.map(call => call.end)) };
}

function expandConstraintBody(body: Token[], expansions: readonly SolverMacroExpansion[]) {
  const ordered = [...expansions].sort((a, b) => a.start - b.start || b.end - a.end);
  const expanded: Token[] = [];
  let index = 0;
  let previous: SolverMacroExpansion | undefined;
  for (const expansion of ordered) {
    if (previous && expansion.start < previous.end) {
      if (expansion.end > previous.end ||
          (expansion.start === previous.start && expansion.end === previous.end && expansion.text !== previous.text))
        return;
      continue;
    }
    while (body[index] && body[index].offset < expansion.start) expanded.push(body[index++]);
    if (body[index]?.offset !== expansion.start || body[index].text !== "`") return;
    while (body[index] && body[index].end <= expansion.end) index++;
    if (body[index - 1]?.end !== expansion.end) return;
    expanded.push(...tokens(expansion.text).map(({ text }) => ({ text, offset: expansion.start, end: expansion.end })));
    previous = expansion;
  }
  expanded.push(...body.slice(index));
  if (expanded.some(token => token.text === "`")) return;
  return expanded;
}

function removeInactiveTokens(items: Token[], bounds: SolverSourceRange, inactive: readonly SolverSourceRange[]) {
  const active: Token[] = [];
  for (let index = 0; index < items.length;) {
    const token = items[index];
    const length = token.offset >= bounds.start && token.end <= bounds.end ? conditionalDirectiveLength(items, index) : 0;
    if (!length && !inactive.some(range => token.offset >= range.start && token.end <= range.end))
      active.push(token);
    index += length || 1;
  }
  return active;
}

function findSolverStatement(
  source: string, name: string, declarationStart: number, declarationEnd: number, expression: string,
  packedMembers: readonly SolverPackedMember[] = [], expansions?: readonly SolverMacroExpansion[],
  inactive?: readonly SolverSourceRange[],
) {
  const original = tokens(source);
  const macroRange = inactive && constraintMacroRange(original, source.length, name, declarationStart, declarationEnd);
  const items = macroRange?.conditional ? removeInactiveTokens(original, macroRange, inactive ?? []) : original;
  const block = constraintBody(items, name, declarationStart, declarationEnd);
  let body = block?.body;
  if (expansions) {
    if (block) body = expandConstraintBody(block.body, expansions.filter(expansion =>
      expansion.start >= block.start && expansion.end <= block.end &&
      !inactive?.some(range => expansion.start >= range.start && expansion.end <= range.end)));
    else {
      const range = solverConstraintCallRange(items, declarationStart, declarationEnd);
      if (!range) return;
      const call = items.filter(token => token.offset >= range.start && token.end <= range.end);
      const expanded = expandConstraintBody(call, expansions);
      if (expanded) body = constraintBody(expanded, name, declarationStart, declarationEnd)?.body;
    }
  }
  if (!body || body.some(token => token.text === "`")) return;
  return matchSolverBody(body, expression, packedMembers);
}

function matchSolverBody(body: Token[], expression: string, packedMembers: readonly SolverPackedMember[]) {
  const normalized = solverPackedExpression(expression, packedMembers);
  const targets = normalized === expression ? [tokens(expression)] : [tokens(expression), tokens(normalized)];
  const matches = readStatements(body).filter(statement =>
    targets.some(target => matchesReport(statement, target, []) ||
      (packedMembers.length > 0 && matchesReport(statement, target, packedMembers))));
  if (matches.length === 1) return matches[0];
}

type SolverMappedPosition = { line: number; character: number };
type SolverMappedToken = {
  text: string;
  source: { uri: string; range: { start: SolverMappedPosition; end: SolverMappedPosition } };
};

export function findIncludedSolverSource(
  emitted: readonly SolverMappedToken[], expression: string, packedMembers: readonly SolverPackedMember[] = [],
) {
  const body: Token[] = [];
  for (let index = 0; index < emitted.length; index++) {
    const { text } = emitted[index];
    // Slang emits the size, radix and digits of a based literal as separate tokens.
    const base = /^\d[\d_]*$/.test(text) ? index + 1 : index;
    const radix = emitted[base]?.text;
    const digits = emitted[base + 1]?.text;
    if (radix && /^'[sS]?[bBoOdDhH]$/.test(radix) && digits && /^[\da-fA-FxXzZ?_]+$/.test(digits)) {
      const literal = (base === index ? "" : text) + radix + digits;
      body.push({ text: literal, offset: index, end: base + 2 });
      index = base + 1;
    } else {
      body.push(...tokens(text).map(token => ({ text: token.text, offset: index, end: index + 1 })));
    }
  }
  const statement = matchSolverBody(body, expression, packedMembers);
  if (!statement) return;
  const mapped = emitted.slice(statement.start, statement.end);
  const first = mapped[0]?.source;
  const last = mapped.at(-1)?.source;
  if (first && last && mapped.every(token => token.source.uri === first.uri))
    return { uri: first.uri, start: first.range.start, end: last.range.end };
}

export function findSolverExpressionSource(
  source: string, name: string, declarationStart: number, declarationEnd: number, expression: string,
  packedMembers: readonly SolverPackedMember[] = [], expansions?: readonly SolverMacroExpansion[],
  inactive?: readonly SolverSourceRange[],
) {
  const match = findSolverStatement(source, name, declarationStart, declarationEnd, expression, packedMembers, expansions, inactive);
  if (match) return { start: match.start, end: match.end };
}

export function solverPackedFieldReferences(
  expression: string, field: string, members: readonly SolverPackedMember[],
  declaration?: { source: string; name: string; start: number; end: number },
) {
  const member = members.find(candidate => candidate.name === field);
  const range = member && packedSelection(member.selection);
  const matches = (path: string) => {
    const selection = range && packedSelection(path);
    if (range && selection?.root === range.root)
      return selection.low <= range.high && selection.high >= range.low;
    return solverPathReferences(path, field);
  };
  if (declaration && range && expression.includes(">>")) {
    const { source, name, start, end } = declaration;
    const statement = findSolverStatement(source, name, start, end, expression, members);
    if (statement) {
      const sourceTokens = [...statement.guards.flatMap(guard => guard.tokens), ...statement.tokens];
      return [...solverExpressionPaths(sourceTokens.map(token => token.text).join(" "))].some(matches);
    }
  }
  return [...solverExpressionPaths(expression)].some(matches);
}
