// SPDX-License-Identifier: MPL-2.0

import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { assertFsdbRecordingIdentity } from "./fsdb-recording";

export interface VerdiAssertionOperation {
  expression: string;
  value: string;
  tick?: string;
  line: number;
  section: string;
  reference?: string;
  local?: "variable" | "parameter";
  declaration?: "assertion" | "property" | "sequence";
  declarationLine?: number;
  bitIndex?: number;
}

type AssertionAnalysisLocation = { path: string; waveform: string; start: string; end: string };

export function verdiAssertionDump(contents: string, expected: AssertionAnalysisLocation) {
  const header = /^Assertion Name: (.+)\r?\nCurrent Active FSDB: (.+)\r?\nBegin Time: (\d+)\r?\nEnd +Time: (\d+)\r?$/m.exec(contents);
  if (!header || header[1] !== expected.path || header[2] !== expected.waveform ||
      BigInt(header[3]) !== BigInt(expected.start) || BigInt(header[4]) !== BigInt(expected.end))
    throw Error("The native Analyzer output does not identify the matched FSDB attempt.");
  const dump = /^\*+ Dump +\*+\r?\n([\s\S]+?)^\*+ End of Dump +\*+\r?$/m.exec(contents.slice(header.index + header[0].length));
  if (!dump || !dump[1].trim()) throw Error("Verdi returned no annotated property text.");
  return dump[1];
}

export function parseVerdiAssertionReport(contents: string, directory: string) {
  try {
    const { verdiAssertionAnalysis: analysis, waveProject, waveform } = JSON.parse(contents);
    const nativeLog = resolve(directory, "verdi-assertion", "verdiLog", "turbo.log");
    if (analysis?.status !== "collected" || typeof waveform !== "string" || analysis.waveform !== waveform ||
        waveProject !== resolve(directory, "collected.waveproj") || analysis.nativeLog !== nativeLog ||
        analysis.annotations !== resolve(directory, "verdi-assertion", "annotations.txt") ||
        typeof analysis.path !== "string" || !analysis.path.includes(".") ||
        ![analysis.start, analysis.end, analysis.scaleFs].every(
          value => typeof value === "string" && /^\d{1,20}$/.test(value),
        ) || BigInt(analysis.start) > BigInt(analysis.end) || BigInt(analysis.scaleFs) === 0n) return;
    const { annotations, start, end, scaleFs, path } = analysis as Record<
      "annotations" | "start" | "end" | "scaleFs" | "path", string
    >;
    const identity = analysis.recordingIdentity;
    if (identity !== undefined && (typeof identity !== "string" || identity.length > 512)) return;
    return { annotations, nativeLog, start, end, scaleFs, path, waveform, waveProject: waveProject as string,
      recordingIdentity: identity as string | undefined };
  } catch {
    return;
  }
}

export async function readVerdiAssertionReport(filename: string, signal: AbortSignal) {
  const read = async (path: string) => {
    const info = await stat(path);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      throw Error("The Verdi Analyzer evidence file is missing or exceeds 16 MiB.");
    return readFile(path, { encoding: "utf8", signal });
  };
  const analysis = parseVerdiAssertionReport(await read(filename), dirname(filename));
  if (!analysis) throw Error("Select a collected Verdi assertion analysis report.");
  const [nativeLog, annotations] = await Promise.all([read(analysis.nativeLog), read(analysis.annotations)]);
  if (verdiAssertionDump(nativeLog, analysis) !== annotations)
    throw Error("The saved annotations differ from the native Analyzer output.");
  await assertFsdbRecordingIdentity(analysis.waveform, analysis.recordingIdentity);
  return { analysis, operations: parseVerdiAssertionOperations(annotations, analysis.start, analysis.end) };
}

export function parseVerdiAssertionOperations(contents: string, start: string, end: string) {
  const operations: VerdiAssertionOperation[] = [];
  type Declaration = { kind: NonNullable<VerdiAssertionOperation["declaration"]>; line: number };
  type Local = { kind: NonNullable<VerdiAssertionOperation["local"]>; line: number };
  const sections = new Map<string, Declaration[]>();
  const localScopes = new Map<VerdiAssertionOperation, Map<string, Local>>();
  let locals = new Map<string, Local>();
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
      const header = /^\s*(?:(property|sequence)\s+)?([\w$]+)/.exec(line);
      section = header?.[2] ?? "";
      if (section) {
        const kind = header?.[1] === "property" || header?.[1] === "sequence" ? header[1] : "assertion";
        const definitions = sections.get(section) ?? [];
        definitions.push({ kind, line: index + 1 });
        sections.set(section, definitions);
      }
      locals = new Map();
      const parameters = /^\s*(?:property|sequence)\s+[\w$]+(?:\/\*[^*]*\*\/)*\s*\(([^()]*)\)/.exec(line);
      for (const parameter of parameters?.[1].split(",") ?? []) {
        const name = /([a-zA-Z_][\w$]*)\s*(?:=.+)?$/.exec(parameter.trim());
        if (name) locals.set(name[1], { kind: "parameter", line: index + 1 });
      }
      sectionStart = false;
    }
    const declaration = /^\s*(?:(?:local|var|const)\s+)*(?:time|int|integer|bit|reg|logic|byte|shortint|longint|real|realtime|string)\b([^;]*);/.exec(line);
    for (const name of declaration?.[1].split(",") ?? []) {
      const declared = /([a-zA-Z_][\w$]*)\s*(?:\s*=[\s\S]*)?$/.exec(name.trim());
      if (declared) locals.set(declared[1], { kind: "variable", line: index + 1 });
    }
    // Skip SV strings and comments before looking for vendor annotations.
    const tokens = /"(?:\\.|[^"\\])*"|\/\/.*|\/\*[^*]*\*\/|(?<![\w$])([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)(?:\/\*([^*]+)\*\/)(?:\/\*(\d{1,20})\*\/)?/g;
    for (const match of line.matchAll(tokens)) {
      const [, expression, value, tick] = match;
      if (!expression || !/^(?:NF|[01xXzZ]|(?:\d*)'[sS]?[bBoOdDhH][\da-fA-F_xXzZ?+-]+|\d+)$/.test(value))
        continue;
      const bitIndex = annotatedBitIndex(line.slice(match.index + match[0].length));
      const operation = {
        expression, value, line: index + 1, section,
        tick: tick !== undefined && BigInt(tick) >= BigInt(start) && BigInt(tick) <= BigInt(end) ? tick : undefined,
        ...(bitIndex === undefined ? {} : { bitIndex }),
      };
      operations.push(operation);
      localScopes.set(operation, locals);
    }
  }
  for (const operation of operations) {
    const root = operation.expression.split(".")[0];
    const local = localScopes.get(operation)?.get(root);
    const definitions = sections.get(operation.expression);
    const declaration = definitions?.find(entry => entry.line === operation.line) ??
      (definitions?.length === 1 ? definitions[0] : undefined);
    if (local) {
      operation.local = local.kind;
      operation.declarationLine = local.line;
    } else if (declaration) {
      operation.declaration = declaration.kind;
      operation.declarationLine = declaration.line;
    }
    else if (!definitions && !operation.expression.startsWith("$")) operation.reference = operation.expression;
  }
  return operations;
}

function annotatedBitIndex(tail: string) {
  const match = /^\s*\[\s*(?:(-?\d+)|[a-zA-Z_$][\w$]*\/\*([^*]+)\*\/(?:\/\*\d{1,20}\*\/)?)\s*\]/.exec(tail);
  if (!match) return;
  const raw = match[1] ?? match[2];
  if (raw.length > 24) return;
  const based = /^\d*'([bBoOdDhH])([\da-fA-F_]+)$/.exec(raw);
  const digits = based?.[2].replaceAll("_", "");
  const base = based?.[1].toLowerCase();
  let index: number;
  if (/^-?\d+$/.test(raw)) index = Number(raw);
  else if (base === "h" && digits) index = Number("0x" + digits);
  else if (base === "b" && digits) index = Number("0b" + digits);
  else if (base === "o" && digits) index = Number("0o" + digits);
  else if (base === "d" && digits && /^\d+$/.test(digits)) index = Number(digits);
  else return;
  if (Number.isSafeInteger(index)) return index;
}
