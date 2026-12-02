// SPDX-License-Identifier: MPL-2.0

import { parseAssertionExpression } from "./assertion-expression";
import { timeFs } from "./wave-time";

export interface ComparisonCondition {
  expression: string;
  signals?: Record<string, string>;
  source?: "reference" | "candidate";
  delayFs?: string;
  timeUnitFs?: string;
  noCase?: boolean;
}

export function ncompareConditionExpression(text: string) {
  // nCompare binds an adjacent unquoted single select as part of the
  // recorded signal name. Multiple subscripts must be quoted together.
  let invalid = false;
  const expression = text.replace(/"[^"]*"|@?[A-Za-z_$][\w$./]*(?:\[[^\[\]\r\n]+\]|\\\[[^\[\]\\\r\n]+\\\])+(?![\w$.\[])/g,
    operand => {
      if (operand.startsWith('"')) return operand;
      if (operand.indexOf("[") !== operand.lastIndexOf("[")) invalid = true;
      return '"' + operand + '"';
    });
  if (invalid || /[\[\]]/.test(expression.replace(/"[^"]*"/g, ""))) return;
  return expression;
}

export function compileComparisonCondition(text: string, unit = 1000000000000000n) {
  if (text.length > 4096) return;
  const paths = new Map<string, string>();
  const converted = text.replace(/"([^"]+)"/g, (_, path: string) => {
    let alias = "waveCondition" + paths.size;
    while (text.includes(alias) || paths.has(alias)) alias += "_";
    paths.set(alias, path);
    return alias;
  });
  const operands = new Map<string, { name: string; path: string; delay: bigint }>();
  const offset = (token: string) => BigInt(timeFs(token, unit));
  const parsed = parseAssertionExpression(converted, {
    offset,
    operand(name, delay) {
      const key = name + "#" + delay;
      operands.set(key, { name, path: paths.get(name) ?? name, delay });
      return key;
    },
  });
  if (!parsed || parsed.sampledCalls.size) return;
  return { value: parsed.result, operands: parsed.operands.map(key => operands.get(key)!) };
}
