// SPDX-License-Identifier: MPL-2.0

export interface VerdiAssertionOperation {
  expression: string;
  value: string;
  tick?: string;
  line: number;
  section: string;
  reference?: string;
}

export function parseVerdiAssertionOperations(contents: string, start: string, end: string) {
  const operations: VerdiAssertionOperation[] = [];
  const localNames = new Set<string>();
  let section = "";
  let sectionStart = true;
  const lines = contents.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    if (/^=+$/.test(line)) {
      sectionStart = true;
      continue;
    }
    if (sectionStart) {
      const header = /^\s*(?:(?:property|sequence)\s+)?([\w$]+)/.exec(line);
      section = header?.[1] ?? "";
      localNames.add(section);
      const parameters = /^\s*(?:property|sequence)\s+\w+(?:\/\*[^*]*\*\/)?\(([^()]*)\)/.exec(line);
      for (const parameter of parameters?.[1].matchAll(/[a-zA-Z_][\w$]*/g) ?? [])
        localNames.add(parameter[0]);
      sectionStart = false;
    }
    const declaration = /^\s*(?:(?:local|var|const)\s+)*(?:time|int|integer|bit|reg|logic|byte|shortint|longint|real|realtime|string)\b([^;]*);/.exec(line);
    for (const name of declaration?.[1].split(",") ?? []) {
      const declared = /([a-zA-Z_][\w$]*)\s*(?:\s*=[\s\S]*)?$/.exec(name.trim());
      if (declared) localNames.add(declared[1]);
    }
    // Skip SV strings and comments before looking for vendor annotations.
    const tokens = /"(?:\\.|[^"\\])*"|\/\/.*|\/\*[^*]*\*\/|(?<![\w$])([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)(?:\/\*([^*]+)\*\/)(?:\/\*(\d{1,20})\*\/)?/g;
    for (const match of line.matchAll(tokens)) {
      const [, expression, value, tick] = match;
      if (!expression || !/^(?:NF|[01xXzZ]|(?:\d*)'[sS]?[bBoOdDhH][\da-fA-F_xXzZ?+-]+|\d+)$/.test(value))
        continue;
      operations.push({
        expression, value, line: index + 1, section,
        tick: tick !== undefined && BigInt(tick) >= BigInt(start) && BigInt(tick) <= BigInt(end) ? tick : undefined,
      });
    }
  }
  for (const operation of operations)
    if (!operation.expression.startsWith("$") && !localNames.has(operation.expression.split(".")[0]))
      operation.reference = operation.expression;
  return operations;
}
