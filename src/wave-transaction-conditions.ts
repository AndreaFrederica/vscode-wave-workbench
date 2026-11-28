// SPDX-License-Identifier: MPL-2.0

import { timeFs } from "./wave-time";
import type { VerificationEvent } from "./verification-events";
import { closestVerdiTransactionColor, verdiTransactionColorNames, verdiTransactionColors } from "./wave-verdi-transaction-colors";
import type { TransactionTrackColor } from "./wave-virtual-stream-project";

export type TransactionKey = [format: string, value: string];
type PackedInteger = { integer: bigint; width: number };
type UnknownVector = { rawBits: string };
type StreamValue = { stream: string };
type TimeValue = { fs: bigint } | { ticks: bigint };
type Literal = string | bigint | { fs: bigint } | PackedInteger;
type Lookup = (key: string) => TransactionKey | null | undefined;
type ExpressionValue = Literal | TimeValue | UnknownVector | StreamValue | boolean | undefined;
type Evaluate = (lookup: Lookup, scaleFs: bigint) => ExpressionValue;
const fields = new Map([
  ["$label", "transaction"], ["$stream", "stream"],
  ["$time", "start"], ["$beginTime", "start"], ["$endTime", "end"],
  ["$type", "type"],
]);
const parameterlessPredicates = new Map([
  ["is_unfinish", "unfinished"],
  // VCS records this tag for +expect, even when the actual and expected values agree.
  ["has_error", "presence:tag:__have_expect_val"],
]);
const binaryPrecedence = new Map([
  ["||", 1], ["&&", 2], ["|", 3], ["^", 4], ["&", 5],
  ["==", 6], ["!=", 6], ["<", 7], ["<=", 7], [">", 7], [">=", 7],
  ["<<", 8], [">>", 8], ["+", 9], ["-", 9], ["/", 10], ["%", 10],
]);
const reductions = new Map([
  ["&", "&"], ["|", "|"], ["^", "^"],
  ["~&", "&"], ["~|", "|"], ["~^", "^"], ["^~", "^"],
]);
const tokenPattern = /\s+|"(?:[^"\\\r\n]|\\.)*"|(?:\d+)?'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|0[xX][\da-fA-F]+|0[bB][01]+|\d+(?:\.\d+)?(?:fs|ps|ns|us|ms|s)?|[$a-zA-Z_][$\w.]*|&&|\|\||==|!=|<=|>=|<<|>>|~[&|^]|\^~|[!~<>()&|^+/%-]/gy;

export function transactionNumericValue(format: string, value: string) {
  if (format === "integer" && /^-?\d+$/.test(value)) return BigInt(value);
  if (format === "binary" && /^[01]+$/.test(value)) return BigInt("0b" + value);
}

function canonicalStream(value: string) {
  return value.startsWith("$trans_root.") ? value.replaceAll(".", "/") : value;
}

export function transactionQuickFilterFields(event: VerificationEvent) {
  const transaction = event.nativeTransaction;
  if (!transaction) return [];
  const options: { label: string; description: string; clause: string; literal?: string }[] = [];
  const compare = (label: string, description: string) => {
    options.push({ label, description, clause: label + " == " + description, literal: description });
  };
  compare("$stream", JSON.stringify(canonicalStream(transaction.stream)));
  compare("$label", JSON.stringify(transaction.label));
  const time = event.nativeTime;
  if (time) {
    const scaleFs = BigInt(time.scaleFs);
    compare("$beginTime", String(BigInt(time.start) * scaleFs) + "fs");
    if (time.end !== undefined) compare("$endTime", String(BigInt(time.end) * scaleFs) + "fs");
  }
  const category = transaction.category;
  compare("$type", JSON.stringify(category ? category[0].toUpperCase() + category.slice(1) : "Unknown"));
  for (const { name, format, value } of transaction.attributes) {
    if (format === "unavailable") continue;
    if (format === "tag") {
      options.push({ label: name, description: "Present", clause: "has_tag(" + JSON.stringify(name) + ")" });
    } else if (/^[a-zA-Z_][$\w.]*$/.test(name)) {
      const numeric = transactionNumericValue(format, value);
      if (format === "binary" && numeric !== undefined && value.length <= 65536) {
        compare(name, String(value.length) + "'h" + numeric.toString(16));
      } else {
        compare(name, numeric === undefined ? JSON.stringify(value) : String(numeric));
      }
    }
  }
  return options;
}

export function bindTransactionReference(expression: string, event?: VerificationEvent) {
  let values: Map<string, string> | undefined;
  return expression.replace(new RegExp(tokenPattern.source, "gy"), token => {
    if (token !== "$R" && !token.startsWith("$R.")) return token;
    if (token === "$R") throw Error("Choose a reference field such as $R.$label or $R.$beginTime.");
    if (!event?.nativeTransaction) throw Error("Select a transaction before using $R.");
    if (!values) {
      values = new Map(transactionQuickFilterFields(event).flatMap(field =>
        field.literal === undefined ? [] : [[field.label, field.literal] as const]));
      const start = values.get("$beginTime");
      if (start !== undefined) values.set("$time", start);
    }
    const field = token.slice(3);
    const value = values.get(field) ?? values.get("$" + field);
    if (value === undefined) throw Error("The selected transaction has no comparable value for " + field + ".");
    return value.startsWith("-") ? "(" + value + ")" : value;
  });
}

function literal(token: string): Literal {
  if (token.startsWith('"')) return JSON.parse(token);
  if (/^\d+(?:\.\d+)?(?:fs|ps|ns|us|ms|s)$/.test(token))
    return { fs: BigInt(timeFs(token)) };
  if (/^(?:\d+|0[xX][\da-fA-F]+|0[bB][01]+)$/.test(token)) return BigInt(token);
  const sized = /^(\d+)?'([sS]?)([bBoOdDhH])([0-9a-fA-F_xXzZ?]+)$/.exec(token);
  if (sized) {
    const [, width, signed, radix, raw] = sized;
    const digits = raw.replaceAll("_", "");
    const base = radix.toLowerCase();
    const valid = { b: /^[01]+$/, o: /^[0-7]+$/, d: /^\d+$/, h: /^[\da-f]+$/i };
    if (/[xz?]/i.test(digits)) throw Error("Use a quoted raw value to compare unknown bits.");
    if (!valid[base as keyof typeof valid].test(digits)) throw Error("Invalid digits in numeric literal.");
    const prefix = { b: "0b", o: "0o", d: "", h: "0x" };
    const value = BigInt(prefix[base as keyof typeof prefix] + digits);
    if (!width) return value;
    const bits = Number(width);
    if (!Number.isInteger(bits) || bits < 1 || bits > 65536) throw Error("Invalid numeric literal width.");
    return { integer: signed ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value), width: bits };
  }
  throw Error("Expected a quoted string, integer or time value.");
}

function fieldValue(key: string, value: TransactionKey | null | undefined): ExpressionValue {
  if (!value) return;
  const [format, raw] = value;
  if (key === "stream") return { stream: canonicalStream(raw) };
  const numeric = transactionNumericValue(format, raw);
  if (key === "start" || key === "end") return numeric === undefined ? undefined : { ticks: numeric };
  if (numeric !== undefined && format === "binary") return { integer: numeric, width: raw.length };
  if (format === "binary" && /^[01xz]+$/i.test(raw)) return { rawBits: raw };
  return numeric ?? (format === "tag" ? "Present" : raw);
}

function packed(value: ExpressionValue): PackedInteger | undefined {
  if (typeof value === "object" && "integer" in value) return value;
  if (typeof value !== "bigint") return;
  const width = (value < 0n ? (~value).toString(2).length + 1 : value.toString(2).length);
  return { integer: value, width: Math.max(32, width) };
}

function truth(value: ExpressionValue): boolean {
  if (value === true) return true;
  if (typeof value === "bigint") return value !== 0n;
  return typeof value === "object" && "integer" in value && value.integer !== 0n;
}

function isTime(value: ExpressionValue): value is TimeValue {
  return typeof value === "object" && ("fs" in value || "ticks" in value);
}

function arithmetic(operator: string, left: ExpressionValue, right: ExpressionValue, scaleFs: bigint): ExpressionValue {
  const leftIsTime = isTime(left);
  const rightIsTime = isTime(right);
  if (leftIsTime || rightIsTime) {
    if (!leftIsTime || !rightIsTime || (operator !== "+" && operator !== "-")) return;
    const sign = operator === "-" ? -1n : 1n;
    if ("ticks" in left && "ticks" in right) return { ticks: left.ticks + sign * right.ticks };
    const leftFs = "fs" in left ? left.fs : left.ticks * scaleFs;
    const rightFs = "fs" in right ? right.fs : right.ticks * scaleFs;
    return { fs: leftFs + sign * rightFs };
  }
  const a = typeof left === "object" && "integer" in left ? left.integer : left;
  const b = typeof right === "object" && "integer" in right ? right.integer : right;
  if (typeof a !== "bigint" || typeof b !== "bigint") return;
  switch (operator) {
    case "+": return a + b;
    case "-": return a - b;
    case "/": return b === 0n ? undefined : a / b;
    case "%": return b === 0n ? undefined : a % b;
  }
}

function reduceBits(operator: string, value: ExpressionValue): bigint | undefined {
  if (typeof value === "object" && "rawBits" in value) {
    if (operator === "&" && value.rawBits.includes("0")) return 0n;
    if (operator === "|" && value.rawBits.includes("1")) return 1n;
    return;
  }
  const operand = packed(value);
  if (!operand) return;
  const bits = BigInt.asUintN(operand.width, operand.integer);
  if (operator === "&") return bits === (1n << BigInt(operand.width)) - 1n ? 1n : 0n;
  if (operator === "|") return bits === 0n ? 0n : 1n;
  let parity = 0n;
  for (const bit of bits.toString(2)) if (bit === "1") parity ^= 1n;
  return parity;
}

function shift(operator: string, left: ExpressionValue, right: ExpressionValue): PackedInteger | undefined {
  const operand = packed(left);
  const count = packed(right)?.integer;
  if (!operand || count === undefined || count < 0n) return;
  const { integer, width } = operand;
  if (count >= BigInt(width)) return { integer: 0n, width };
  const bits = BigInt.asUintN(width, integer);
  const shifted = operator === "<<" ? BigInt.asUintN(width, bits << count) : bits >> count;
  return { integer: shifted, width };
}

function binary(operator: string, left: Evaluate, right: Evaluate): Evaluate {
  if (operator === "||") return (lookup, scale) => truth(left(lookup, scale)) || truth(right(lookup, scale));
  if (operator === "&&") return (lookup, scale) => truth(left(lookup, scale)) && truth(right(lookup, scale));
  if (operator === "+" || operator === "-" || operator === "/" || operator === "%")
    return (lookup, scale) => arithmetic(operator, left(lookup, scale), right(lookup, scale), scale);
  if (operator === "<<" || operator === ">>")
    return (lookup, scale) => shift(operator, left(lookup, scale), right(lookup, scale));
  return (lookup, scale) => {
    let a = left(lookup, scale);
    let b = right(lookup, scale);
    if (operator === "&" || operator === "|" || operator === "^") {
      const leftBits = packed(a);
      const rightBits = packed(b);
      if (!leftBits || !rightBits) return;
      const x = leftBits.integer;
      const y = rightBits.integer;
      const value = operator === "&" ? x & y : operator === "|" ? x | y : x ^ y;
      return { integer: value, width: Math.max(leftBits.width, rightBits.width) };
    }
    const aPacked = typeof a === "object" && "integer" in a ? a : undefined;
    const bPacked = typeof b === "object" && "integer" in b ? b : undefined;
    a = aPacked?.integer ?? a;
    b = bPacked?.integer ?? b;
    if (typeof a === "object" && "stream" in a) {
      a = a.stream;
      if (typeof b === "string") b = canonicalStream(b);
    }
    if (typeof b === "object" && "stream" in b) {
      b = b.stream;
      if (typeof a === "string") a = canonicalStream(a);
    }
    if (typeof a === "object" && "rawBits" in a) a = a.rawBits;
    if (typeof b === "object" && "rawBits" in b) b = b.rawBits;
    if ((operator === "==" || operator === "!=") && typeof a === "bigint" && typeof b === "bigint") {
      const positive = a < 0n ? bPacked : aPacked;
      const negative = a < 0n ? a : b;
      if (positive && positive.integer >= 0n && negative < 0n &&
          BigInt.asIntN(positive.width, negative) === negative) {
        const equal = positive.integer === BigInt.asUintN(positive.width, negative);
        return operator === "==" ? equal : !equal;
      }
    }
    const physical = (typeof a === "object" && "fs" in a) || (typeof b === "object" && "fs" in b);
    if (physical && (typeof a !== "object" || typeof b !== "object")) return false;
    if (isTime(a)) a = "ticks" in a ? a.ticks * (physical ? scale : 1n) : a.fs;
    if (isTime(b)) b = "ticks" in b ? b.ticks * (physical ? scale : 1n) : b.fs;
    return (typeof a === "string" && typeof b === "string" || typeof a === "bigint" && typeof b === "bigint")
      && compare(a, b, operator);
  };
}

function compare(left: string | bigint, right: string | bigint, operator: string) {
  switch (operator) {
    case "==": return left === right;
    case "!=": return left !== right;
    case "<": return left < right;
    case "<=": return left <= right;
    case ">": return left > right;
    case ">=": return left >= right;
  }
  return false;
}

export function compileTransactionCondition(expression: string) {
  if (!expression.trim() || expression.length > 4096)
    throw Error("Enter a transaction expression of up to 4096 characters.");
  const tokens = [];
  const pattern = new RegExp(tokenPattern);
  while (pattern.lastIndex < expression.length) {
    const offset = pattern.lastIndex;
    const token = pattern.exec(expression)?.[0];
    if (!token) throw Error("Unexpected text at character " + (offset + 1) + ".");
    if (token.trim()) tokens.push(token);
  }
  if (tokens.length > 512) throw Error("The transaction expression contains too many tokens.");

  const keys = new Set<string>();
  let index = 0;
  const consume = (token: string) => {
    if (tokens[index] !== token) return false;
    index++;
    return true;
  };
  const requireToken = (token: string) => {
    if (!consume(token)) throw Error("Expected " + token + " in the transaction expression.");
  };
  const field = (name: string) => {
    const mapped = fields.get(name);
    if (name.startsWith("$") && !mapped)
      throw Error("Unsupported transaction field " + name + ".");
    const key = mapped ?? "attribute:" + name;
    keys.add(key);
    return key;
  };
  function unary(): Evaluate {
    const token = tokens[index];
    const reduction = reductions.get(token);
    if (reduction) {
      index++;
      const nested = unary();
      return (lookup, scaleFs) => {
        const bit = reduceBits(reduction, nested(lookup, scaleFs));
        if (bit === undefined) return;
        return { integer: token.length === 2 ? bit ^ 1n : bit, width: 1 };
      };
    }
    if (consume("!")) {
      const nested = unary();
      return (lookup, scaleFs) => !truth(nested(lookup, scaleFs));
    }
    if (consume("~")) {
      const nested = unary();
      return (lookup, scaleFs) => {
        const operand = packed(nested(lookup, scaleFs));
        if (!operand) return;
        return { integer: BigInt.asUintN(operand.width, ~operand.integer), width: operand.width };
      };
    }
    if (consume("(")) {
      const nested = parseBinary(1);
      requireToken(")");
      return nested;
    }
    if (consume("-")) {
      const value = packed(literal(tokens[index++] ?? ""));
      if (!value) throw Error("A minus sign requires an integer.");
      return () => -value.integer;
    }
    const name = tokens[index++] ?? "";
    if (!name) throw Error("Expected a transaction field, predicate or value.");
    if (!/^[$a-zA-Z_][$\w.]*$/.test(name)) {
      const value = literal(name);
      return () => value;
    }
    if (consume("(")) {
      const predicate = parameterlessPredicates.get(name);
      if (predicate !== undefined) {
        requireToken(")");
        keys.add(predicate);
        return lookup => Boolean(lookup(predicate));
      }
      if (name !== "has_attribute" && name !== "has_tag" && name !== "has_relation")
        throw Error("Unsupported transaction predicate " + name + ".");
      let argument = "";
      if (!consume(")")) {
        const token = tokens[index++] ?? "";
        if (!token.startsWith('"')) throw Error("Enter a quoted name or leave the argument empty.");
        argument = JSON.parse(token) as string;
        if (argument.includes("\0")) throw Error("The name contains a null character.");
        requireToken(")");
      }
      let key: string;
      if (name === "has_relation") {
        if (!argument) key = "relation:any";
        else if (argument.endsWith("_fr")) key = "relation:from:" + argument.slice(0, -3);
        else if (argument.endsWith("_to")) key = "relation:to:" + argument.slice(0, -3);
        else key = "relation:both:" + argument;
        if (key.endsWith(":")) throw Error("Enter the relation name before the direction suffix.");
      } else {
        const category = name === "has_tag" ? "tag" : "attribute";
        key = "presence:" + category + (argument ? ":" + argument : "");
      }
      keys.add(key);
      return lookup => Boolean(lookup(key));
    }
    const key = field(name);
    return lookup => fieldValue(key, lookup(key));
  }
  function parseBinary(minimum: number): Evaluate {
    let left = unary();
    while (index < tokens.length) {
      const operator = tokens[index];
      const precedence = binaryPrecedence.get(operator);
      if (precedence === undefined || precedence < minimum) break;
      index++;
      left = binary(operator, left, parseBinary(precedence + 1));
    }
    return left;
  }
  const evaluate = parseBinary(1);
  if (index !== tokens.length) throw Error("Unexpected token " + tokens[index] + ".");
  if (keys.size > 16) throw Error("A transaction expression can reference up to 16 distinct fields.");
  // A field-free condition still needs the native list of candidate transactions.
  if (!keys.size) keys.add("transaction");
  return {
    keys: [...keys],
    matches: (lookup: Lookup, scaleFs: bigint) => truth(evaluate(lookup, scaleFs)),
  };
}

export type TransactionCondition = { name: string; expression: string };
const listHeader = "@verdi rc file Version 1.0";
const listSection = "[EV_EXPR_LIST]";
const colorListSection = "[EV_EXPR_COLOR_LIST]";
const encodeListValue = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, char =>
  "%" + char.charCodeAt(0).toString(16).toUpperCase());

export function readTransactionConditions(text: string): TransactionCondition[] {
  const [header, section, ...items] = text.trim().split(/\r?\n/);
  if (header !== listHeader || section !== listSection)
    throw Error("Select a Verdi transaction expression list.");
  const indexed = new Map<number, TransactionCondition>();
  for (const line of items) {
    if (!line.trim()) continue;
    const match = /^Item_(\d+)\s*=\s*(\S+)\s+(\S+)\s*$/.exec(line);
    if (!match) throw Error("Invalid transaction expression list entry.");
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || indexed.has(index)) throw Error("Invalid Verdi expression list index.");
    const name = decodeURIComponent(match[2]);
    const expression = decodeURIComponent(match[3]);
    if (!name.trim() || !expression.trim() || name.includes("\0") || expression.includes("\0"))
      throw Error("Invalid name or expression in Verdi expression list.");
    indexed.set(index, { name, expression });
  }
  return [...indexed.entries()].sort(([a], [b]) => a - b).map(([, condition]) => condition);
}

export function writeTransactionConditions(conditions: TransactionCondition[]) {
  const items = conditions.map(({ name, expression }, index) =>
    "Item_" + index + " = " + encodeListValue(name) + " " + encodeListValue(expression));
  return [listHeader, listSection, ...items, ""].join("\n");
}

export function readTransactionColorList(text: string): TransactionTrackColor[] {
  const [header, section, ...lines] = text.trim().split(/\r?\n/);
  if (header !== listHeader || section !== colorListSection)
    throw Error("Select a Verdi transaction color rule list.");
  const indexed = new Map<number, TransactionTrackColor>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const match = /^Item_(\d+)\s*=\s*([01])(\S+)\s+(\S+)\s+(\S+)\s*$/.exec(line);
    if (!match) throw Error("Invalid Verdi transaction color rule entry.");
    const [, rawIndex, enabled, rawName, rawExpression, colorName] = match;
    const index = Number(rawIndex);
    if (!Number.isSafeInteger(index) || indexed.has(index)) throw Error("Invalid Verdi color rule index.");
    const color = verdiTransactionColors[verdiTransactionColorNames.indexOf(colorName)];
    if (!color) throw Error("Unsupported Verdi transaction color " + colorName + ".");
    const expression = decodeURIComponent(rawExpression);
    const name = decodeURIComponent(rawName);
    if (!expression.trim() || expression.length > 4096 || expression.includes("\0") || !name.trim() || name.includes("\0"))
      throw Error("Invalid name or expression in Verdi transaction color rule.");
    indexed.set(index, { name, expression, color, ...(enabled === "0" && { enabled: false }) });
  }
  return [...indexed.entries()].sort(([a], [b]) => a - b).map(([, rule]) => rule);
}

export function writeTransactionColorList(rules: TransactionTrackColor[]) {
  let remappedColors = false;
  const entries = rules.map(({ name, expression, color, enabled }, index) => {
    const code = closestVerdiTransactionColor(color);
    remappedColors ||= color.toUpperCase() !== verdiTransactionColors[code];
    return "Item_" + index + " = " + (enabled === false ? "0" : "1") +
      encodeListValue(name ?? "exp" + (index + 1)) + " " + encodeListValue(expression) +
      " " + verdiTransactionColorNames[code];
  });
  const text = [listHeader, colorListSection, ...entries, ""].join("\n");
  return { text, remappedColors };
}
