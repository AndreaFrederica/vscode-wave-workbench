// SPDX-License-Identifier: MPL-2.0

import { traceInteger } from "./rtl-trace-values";

type Bits = string | undefined;
type ReadValue = (signal: string) => Bits;
type Evaluate = (read: ReadValue) => Bits;

const binaryOperators = [
  "LogicalAnd",
  "LogicalOr",
  "Equality",
  "Inequality",
  "CaseEquality",
  "CaseInequality",
  "BinaryAnd",
  "BinaryOr",
  "BinaryXor",
  "LessThan",
  "LessThanEqual",
  "GreaterThan",
  "GreaterThanEqual",
] as const;
type Binary = (typeof binaryOperators)[number];

function extend(bits: string, width: number) {
  return bits.padStart(width, /^[xz]/.test(bits) ? bits[0] : "0");
}

function literal(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return BigInt(value).toString(2);
  if (typeof value !== "string" || value.length > 4096)
    throw Error("Predicate const requires a SystemVerilog integer literal.");
  const raw = value.trim().replaceAll("_", "").toLowerCase();
  if (/^\d{1,1233}$/.test(raw)) return BigInt(raw).toString(2);
  const match = /^(\d{0,4})'s?([bodh])([\da-fxz]+)$/.exec(raw);
  if (!match) throw Error("Invalid predicate literal: " + value);
  const [, size, base, digits] = match;
  const valid = {
    b: /^[01xz]+$/,
    o: /^[0-7xz]+$/,
    d: /^(?:\d{1,1233}|[xz])$/,
    h: /^[\da-fxz]+$/,
  };
  if (!valid[base as keyof typeof valid].test(digits))
    throw Error("Invalid digits in predicate literal: " + value);
  let bits: string;
  if (base === "d") {
    bits = /[xz]/.test(digits) ? digits : BigInt(digits).toString(2);
  } else {
    const digitWidth = base === "b" ? 1 : base === "o" ? 3 : 4;
    const radix = 2 ** digitWidth;
    bits = Array.from(digits, (digit) =>
      /[xz]/.test(digit)
        ? digit.repeat(digitWidth)
        : Number.parseInt(digit, radix).toString(2).padStart(digitWidth, "0"),
    ).join("");
  }
  const width = size ? Number(size) : bits.length;
  if (width < 1 || width > 4096)
    throw Error("Predicate literal width must be between 1 and 4096.");
  return extend(bits.slice(-width), width);
}

function truth(bits: Bits) {
  if (bits?.includes("1")) return true;
  if (bits && !/[xz]/.test(bits)) return false;
}

function bool(value: boolean | undefined) {
  return value === undefined ? "x" : value ? "1" : "0";
}

function invert(bit: string) {
  return bit === "0" ? "1" : bit === "1" ? "0" : "x";
}

function bitwise(
  op: "BinaryOr" | "BinaryAnd" | "BinaryXor",
  left: string,
  right: string,
) {
  if (op === "BinaryAnd" && (left === "0" || right === "0")) return "0";
  if (op === "BinaryOr" && (left === "1" || right === "1")) return "1";
  if (/[xz]/.test(left + right)) return "x";
  return op === "BinaryXor" ? bool(left !== right) : left;
}

function binary(operator: Binary, left: Evaluate, right: Evaluate): Evaluate {
  if (operator === "LogicalAnd" || operator === "LogicalOr") {
    const decisive = operator === "LogicalOr";
    return (read) => {
      const a = truth(left(read));
      if (a === decisive) return bool(decisive);
      const b = truth(right(read));
      if (b === decisive) return bool(decisive);
      return bool(a === undefined || b === undefined ? undefined : !decisive);
    };
  }
  return (read) => {
    const a = left(read);
    const b = right(read);
    if (a === undefined || b === undefined) return;
    switch (operator) {
      case "Equality":
      case "Inequality":
      case "CaseEquality":
      case "CaseInequality": {
        if (
          (operator === "Equality" || operator === "Inequality") &&
          /[xz]/.test(a + b)
        )
          return "x";
        const width = Math.max(a.length, b.length);
        const equal = extend(a, width) === extend(b, width);
        return bool(
          equal === (operator === "Equality" || operator === "CaseEquality"),
        );
      }
      case "BinaryAnd":
      case "BinaryOr":
      case "BinaryXor": {
        const width = Math.max(a.length, b.length);
        const right = extend(b, width);
        return Array.from(extend(a, width), (bit, index) =>
          bitwise(operator, bit, right[index]),
        ).join("");
      }
      default: {
        const lhs = traceInteger(a, false);
        const rhs = traceInteger(b, false);
        if (lhs === undefined || rhs === undefined) return "x";
        if (operator === "LessThan") return bool(lhs < rhs);
        if (operator === "LessThanEqual") return bool(lhs <= rhs);
        if (operator === "GreaterThan") return bool(lhs > rhs);
        return bool(lhs >= rhs);
      }
    }
  };
}

/** Compile the wave-mcp JSON predicate into four-state lookups over the batch. */
export function compileWindowPredicate(
  value: unknown,
  allowConstant = false,
  mode: "query" | "guard" = "query",
) {
  const signals = new Set<string>();
  // Elaborated case labels can form a long left-associated OR expression.
  const maxDepth = mode === "guard" ? 256 : 24;
  const maxNodes = mode === "guard" ? 4096 : 128;
  let nodes = 0;
  function compile(value: unknown, depth: number): Evaluate {
    if (++nodes > maxNodes || depth > maxDepth)
      throw Error(
        `Limit predicate expressions to ${maxNodes} nodes and ${maxDepth} nesting levels.`,
      );
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("Expected a predicate expression object.");
    const node = value as Record<string, unknown>;
    switch (node.k) {
      case "sig": {
        const { name } = node;
        if (typeof name !== "string" || !name.trim())
          throw Error("Predicate sig requires a full waveform signal path.");
        signals.add(name);
        return (read) => read(name);
      }
      case "const": {
        // Symbolic enum labels without a numeric literal are unknown. A
        // different operand may still decide a logical AND or OR.
        if (
          mode === "guard" &&
          typeof node.lit === "string" &&
          /^[a-z_$]/i.test(node.lit)
        )
          return () => undefined;
        const bits = literal(node.lit);
        return () => bits;
      }
      case "bitselect": {
        const { idx } = node;
        if (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0)
          throw Error(
            "Predicate bitselect requires a non-negative offset from the least-significant bit.",
          );
        const base = compile(node.base, depth + 1);
        return (read) => base(read)?.at(-idx - 1) ?? "x";
      }
      case "un": {
        const operand = compile(node.a, depth + 1);
        switch (node.op) {
          case "LogicalNot":
            return (read) => invert(bool(truth(operand(read))));
          case "BitwiseNot":
            return (read) => {
              const bits = operand(read);
              return bits === undefined
                ? undefined
                : Array.from(bits, invert).join("");
            };
          case "Plus":
            return operand;
          case "Minus":
            return (read) => {
              const bits = operand(read);
              if (bits === undefined) return;
              const magnitude = traceInteger(bits, false);
              return magnitude === undefined
                ? "x".repeat(bits.length)
                : BigInt.asUintN(bits.length, -magnitude)
                    .toString(2)
                    .padStart(bits.length, "0");
            };
          default:
            throw Error(
              "Unsupported unary predicate operator: " + String(node.op),
            );
        }
      }
      case "bin": {
        if (!binaryOperators.includes(node.op as Binary))
          throw Error(
            "Unsupported binary predicate operator: " + String(node.op),
          );
        return binary(
          node.op as Binary,
          compile(node.l, depth + 1),
          compile(node.r, depth + 1),
        );
      }
      case "cond": {
        const test =
          node.cond == null ? () => undefined : compile(node.cond, depth + 1);
        const yes = compile(node.t, depth + 1);
        const no = compile(node.f, depth + 1);
        return (read) => {
          const branch = truth(test(read));
          return branch === undefined ? "x" : (branch ? yes : no)(read);
        };
      }
      case "unknown":
        return () => undefined;
      default:
        throw Error("Unsupported predicate node: " + String(node.k));
    }
  }
  const evaluate = compile(value, 1);
  if (!signals.size && !allowConstant)
    throw Error("A predicate must reference at least one waveform signal.");
  return {
    signals: [...signals],
    evaluate: (read: ReadValue) => truth(evaluate(read)),
  };
}
