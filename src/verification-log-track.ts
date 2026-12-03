// SPDX-License-Identifier: MPL-2.0

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

export type LogTrackMatch = { line: number; text: string };
export type LogAttribute = { key: string; value: string };

function parseAttributes(text: string) {
  const attributes: LogAttribute[] = [];
  for (const match of text.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*\(/g)) {
    const key = match[1];
    let depth = 1;
    let index = match.index! + match[0].length;
    for (; index < text.length && depth; index++) {
      if (text[index] === "(") depth++;
      else if (text[index] === ")") depth--;
    }
    if (depth === 0) {
      const value = text
        .slice(match.index! + match[0].length, index - 1)
        .trim();
      if (value) attributes.push({ key, value });
    }
  }
  return attributes;
}

function attributeMap(text: string) {
  return new Map(
    parseAttributes(text).map((attribute) => [attribute.key, attribute.value]),
  );
}

export async function trackVerificationLog(
  file: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const keywords = (value: unknown) => {
    if (value === undefined) return [];
    if (
      !Array.isArray(value) ||
      value.length > 64 ||
      !value.every(
        (term) =>
          typeof term === "string" && term.trim() && term.length <= 1024,
      )
    )
      throw Error(
        "Enter up to 64 nonempty keywords of at most 1024 characters.",
      );
    return value as string[];
  };
  const include = keywords(args.include);
  const exclude = keywords(args.exclude);
  if (!include.length && !exclude.length)
    throw Error("Enter an include or exclude keyword.");
  const includeMode = args.includeMode ?? "any";
  if (includeMode !== "any" && includeMode !== "all")
    throw Error("Choose any or all include keywords.");
  const startLine = args.startLine ?? Number.MAX_SAFE_INTEGER;
  const limit = args.limit ?? 100;
  if (
    typeof startLine !== "number" ||
    !Number.isSafeInteger(startLine) ||
    startLine < 1
  )
    throw Error("Enter a positive start line number.");
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw Error("Choose a result limit from 1 to 500.");
  if (/\.(?:fsdb|vcd|fst|gz)$/i.test(file) || !(await stat(file)).isFile())
    throw Error("Choose an uncompressed text log.");
  operation.throwIfAborted();
  const input = createReadStream(file, { encoding: "utf8", signal: operation });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const buffer: LogTrackMatch[] = [];
  let line = 0;
  let total = 0;
  try {
    for await (const text of lines) {
      operation.throwIfAborted();
      line++;
      const contains = (term: string) => text.includes(term);
      const included =
        !include.length ||
        (includeMode === "all"
          ? include.every(contains)
          : include.some(contains));
      if (included && !exclude.some(contains)) {
        buffer[total % limit] = { line, text };
        total++;
      }
      if (line === startLine) break;
    }
    operation.throwIfAborted();
  } finally {
    lines.close();
    input.destroy();
  }
  if (args.startLine !== undefined && line < startLine)
    throw Error("The start line is past the end of the log.");
  const matches = buffer.sort((left, right) => right.line - left.line);
  return {
    file,
    startLine: line,
    matches,
    total,
    nextStartLine:
      total > matches.length ? matches.at(-1)!.line - 1 : undefined,
  };
}

export async function trackRelatedVerificationLog(
  file: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const anchorLine = args.anchorLine ?? Number.MAX_SAFE_INTEGER;
  const lookback = args.lookback ?? 256;
  const keys = args.attributeKeys;
  const attributeMode = args.attributeMode ?? "any";
  if (
    typeof anchorLine !== "number" ||
    !Number.isSafeInteger(anchorLine) ||
    anchorLine < 1
  )
    throw Error("Enter a positive anchor line number.");
  if (
    typeof lookback !== "number" ||
    !Number.isSafeInteger(lookback) ||
    lookback < 1 ||
    lookback > 4096
  )
    throw Error("Choose a lookback window from 1 to 4096 lines.");
  if (
    keys !== undefined &&
    (!Array.isArray(keys) ||
      keys.length > 64 ||
      keys.some(
        (key) =>
          typeof key !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(key),
      ))
  )
    throw Error("Attribute keys must be simple names.");
  if (attributeMode !== "any" && attributeMode !== "all")
    throw Error("Choose any or all related attributes.");
  if (/\.(?:fsdb|vcd|fst|gz)$/i.test(file) || !(await stat(file)).isFile())
    throw Error("Choose an uncompressed text log.");
  const input = createReadStream(file, { encoding: "utf8", signal: operation });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const window: LogTrackMatch[] = [];
  let line = 0;
  try {
    for await (const text of lines) {
      operation.throwIfAborted();
      line++;
      if (line > anchorLine) break;
      window.push({ line, text });
      while (window.length > lookback) window.shift();
    }
  } finally {
    lines.close();
    input.destroy();
  }
  if (args.anchorLine !== undefined && line < anchorLine)
    throw Error("The anchor line is past the end of the log.");
  const anchor = window.findLast(
    (entry) => entry.line === Math.min(anchorLine, line),
  );
  const anchorAttributes = anchor
    ? attributeMap(anchor.text)
    : new Map<string, string>();
  const attributeEntry = anchorAttributes.size
    ? anchor
    : window.findLast((entry) => attributeMap(entry.text).size >= 2);
  const selected = new Map<string, string>();
  for (const [key, value] of attributeMap(attributeEntry?.text ?? "")) {
    if (!keys || (keys as string[]).includes(key)) selected.set(key, value);
  }
  if (!selected.size)
    throw Error(
      "The anchor and its preceding log window contain no attribute-value details.",
    );
  const matches = window
    .filter((entry) => {
      if (entry.line === attributeEntry?.line) return true;
      const attributes = attributeMap(entry.text);
      const matches = [...selected].filter(
        ([key, value]) => attributes.get(key) === value,
      );
      return attributeMode === "all"
        ? matches.length === selected.size
        : matches.length > 0;
    })
    .reverse();
  return {
    file,
    anchorLine: Math.min(anchorLine, line),
    attributeLine: attributeEntry?.line,
    attributes: Object.fromEntries(selected),
    attributeMode,
    matches,
    truncated: Math.min(anchorLine, line) > lookback,
  };
}

export function verificationLogTrackTool(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
) {
  if (typeof args.path !== "string" || !args.path)
    throw Error("Choose a text log.");
  if (args.related === true)
    return trackRelatedVerificationLog(
      resolve(workspace, args.path),
      args,
      operation,
    );
  return trackVerificationLog(resolve(workspace, args.path), args, operation);
}
