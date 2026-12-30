// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  TraceBuildManifest,
  TraceRuntimeInputs,
} from "./rtl-build-verification";
import { waveformHash } from "./rtl-execution";
import {
  compareMemoryImage,
  type MemoryImageEvidence,
  type MemorySamples,
} from "./rtl-memory-image";
import type { VideTrace } from "./rtl-trace";
import type { buildTemporalTrace } from "./rtl-trace-candidates";

type FileIdentity = "matched" | "mismatched" | "missing" | "unverified";

export type RuntimeInputEvidence = {
  signal: number;
  location: NonNullable<VideTrace["frontier"][number]["location"]>;
  call: "$test$plusargs" | "$value$plusargs" | "$readmemh" | "$readmemb";
  literal: string;
  argument?: { present: boolean; value?: string };
  file?: { path: string; sha256?: string; identity: FileIdentity };
  filenameSource?: {
    variable: string;
    signal: number;
    format: string;
    location: RuntimeInputEvidence["location"];
  };
  memory?: MemoryImageEvidence;
};

type Site = RuntimeInputEvidence["location"];

export interface MemoryWordSource {
  name: string;
  path: string;
  sha256: string;
  call: "$readmemh" | "$readmemb";
  location: Site;
  argument?: { format: string; variable: string; location: Site };
  word: Omit<MemoryImageEvidence["words"][number], "signal">;
}

// Segment-local signal numbers cannot identify words after a continuation
// merge. Keep the file and comparison with the initial sample they describe.
export function linkMemoryInputs(
  inputs: RuntimeInputEvidence[],
  trace: VideTrace,
  graph: ReturnType<typeof buildTemporalTrace>,
) {
  for (const { memory, call, file, filenameSource, location } of inputs) {
    if (!memory || !file?.sha256 || file.identity !== "matched" ||
        (call !== "$readmemh" && call !== "$readmemb")) continue;
    const words = new Map(memory.words.map(({ signal, ...word }) => [signal, word]));
    const argument = filenameSource && {
      format: filenameSource.format,
      variable: filenameSource.variable,
      location: filenameSource.location,
    };
    for (const node of graph.nodes) {
      if (node.tick !== "0" || node.sampleOnly || node.executionOnly) continue;
      const word = words.get(node.signal);
      if (!word) continue;
      const last = word.callbacks?.at(-1);
      if (!node.initialSample && (!last || last.ordinal !== node.valueChangeOrdinal)) continue;
      if (node.initialSample && last && node.bit === undefined && node.value !== last.value) continue;
      (node.memorySources ??= []).push({
        name: memory.name, path: file.path, sha256: file.sha256, call, location, argument, word,
      });
    }
    if (!filenameSource) continue;
    for (const gap of graph.gaps) {
      if (gap.reason !== "unmapped" || gap.signal !== filenameSource.signal ||
          gap.use?.kind !== "data" || gap.tick !== "0") continue;
      const site = trace.assignments[gap.use.assignment]?.location;
      if (site?.uri !== location.uri || site.range.start.line !== location.range.start.line ||
          site.range.start.character !== location.range.start.character) continue;
      const target = graph.nodes[gap.use.target];
      if (target?.memorySources?.some(load => load.location === location))
        gap.runtimeArgument = { format: filenameSource.format, path: file.path };
    }
  }
}

function sourceText(lines: string[], { range: { start, end } }: Site) {
  if (!end || !lines[start.line] || end.line < start.line ||
      end.line >= lines.length || end.line - start.line > 128) return;
  if (start.line === end.line)
    return lines[start.line].slice(start.character, end.character);
  return [
    lines[start.line].slice(start.character),
    ...lines.slice(start.line + 1, end.line),
    lines[end.line].slice(0, end.character),
  ].join("\n");
}

function memoryLayout(
  declaration: string,
  name: string,
  start?: string,
  end?: string,
) {
  const match = /^\s*(?:logic|reg)\s*(?:unsigned\s*)?\[\s*(\d+)\s*:\s*(\d+)\s*\]\s*([a-zA-Z_]\w*)\s*\[\s*(\d+)\s*:\s*(\d+)\s*\]\s*;\s*(?:\/\/.*)?$/.exec(declaration);
  if (!match || match[3] !== name) return;
  const width = Math.abs(Number(match[1]) - Number(match[2])) + 1;
  const low = Number(match[4]);
  const high = Number(match[5]);
  const first = start === undefined ? low : Number(start);
  const last = end === undefined ? high : Number(end);
  if (![width, low, high, first, last].every(Number.isSafeInteger) ||
      width > 4096 || low > first || first > last || last > high)
    return;
  return { name, width, start: first, end: last };
}

function guardedFilename(
  trace: VideTrace,
  lines: string[],
  site: Site,
  signal: number,
  variable: string,
  runtime: TraceRuntimeInputs,
  fileHashes: Map<string, string>,
) {
  const assignment = trace.assignments?.find(({ kind, targets, location }) =>
    kind === "subroutineCall" && targets.length === 1 && targets[0] === signal &&
    location.uri === site.uri && location.range.start.line === site.range.start.line &&
    location.range.start.character === site.range.start.character,
  );
  const guard = assignment?.precedingRuntimeGuard;
  if (!guard?.range.end || guard.uri !== site.uri ||
      assignment?.process?.uri !== site.uri) return;
  const prefix = lines[assignment.process.range.start.line]?.slice(assignment.process.range.start.character);
  if (!prefix || !/^initial\b/.test(prefix)) return;
  const text = sourceText(lines, guard);
  // VIDE checks adjacency in the same sequential block. Also require a plain
  // string destination and an immediate fatal failure on a missing argument.
  const match = text && /^\s*if\s*\(\s*!\s*\$value\$plusargs\s*\(\s*"([^"\\%\s]+%s)"\s*,\s*([a-zA-Z_]\w*)\s*\)\s*\)\s*\$fatal\s*(?:\(\s*(?:[012]\s*(?:,\s*"[^"\\]*"\s*)?)?\))?\s*;\s*$/.exec(text);
  if (!match || match[2] !== variable) return;
  const data = assignment.inputs.filter(input => input.kind === "data");
  if (data.length !== 1) return;
  const input = trace.signals.find(item => item.id === data[0].signal);
  const declaration = input?.declaration;
  if (input?.name !== variable || declaration?.uri !== site.uri ||
      sourceText(lines, declaration) !== variable ||
      /^\s*string\s+([a-zA-Z_]\w*)\s*;\s*(?:\/\/.*)?$/.exec(lines[declaration.range.start.line])?.[1] !== variable)
    return;
  const format = match[1];
  const key = "+" + format.slice(0, -2);
  const value = runtime.plusargs?.find(arg => arg.startsWith(key))?.slice(key.length);
  if (!value || /\s/.test(value) ||
      !fileHashes.has(path.resolve(runtime.workingDirectory, value))) return;
  return {
    literal: value,
    argument: { present: true, value },
    filenameSource: { variable, signal: input.id, format, location: guard },
  };
}

export async function traceRuntimeInputs(
  manifest: TraceBuildManifest,
  trace: VideTrace,
  runtime: TraceRuntimeInputs | undefined = manifest.runtime,
  samples?: MemorySamples,
) {
  if (!runtime || !trace.frontier.some(stop => stop.reason === "unresolvedRuntimeInput"))
    return [];
  const { workingDirectory } = runtime;

  const canonical = (file: string) => realpath(file).catch(() => file);
  const sourceHashes = new Map(
    await Promise.all(
      manifest.files.map(
        async ({ path, sha256 }) => [await canonical(path), sha256] as const,
      ),
    ),
  );
  const sources = new Map<string, string[] | undefined>();
  const fileHashes = new Map(
    runtime.files?.map(({ path, sha256 }) => [path, sha256]),
  );
  const files = new Map<string, NonNullable<RuntimeInputEvidence["file"]>>();
  const seen = new Set<string>();
  const inputs: RuntimeInputEvidence[] = [];

  async function stimulus(filename: string) {
    const resolved = path.resolve(workingDirectory, filename);
    const existing = files.get(resolved);
    if (existing) return existing;
    const sha256 = fileHashes.get(resolved);
    let identity: FileIdentity = "unverified";
    if (sha256) {
      try {
        identity =
          (await waveformHash(resolved)) === sha256 ? "matched" : "mismatched";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          identity = "missing";
      }
    }
    const file = { path: resolved, sha256, identity };
    files.set(resolved, file);
    return file;
  }

  for (const { signal, location, reason } of trace.frontier) {
    if (
      reason !== "unresolvedRuntimeInput" ||
      !location?.uri.startsWith("file:")
    )
      continue;
    const {
      uri,
      range: { start, end },
    } = location;
    if (!end) continue;
    const key = JSON.stringify([signal, uri, start, end]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!sources.has(uri)) {
      let lines: string[] | undefined;
      const filename = await canonical(fileURLToPath(uri));
      const sha256 = sourceHashes.get(filename);
      if (sha256) {
        try {
          const info = await stat(filename);
          if (info.isFile() && info.size <= 16 * 1024 * 1024) {
            const bytes = await readFile(filename);
            if (createHash("sha256").update(bytes).digest("hex") === sha256)
              lines = bytes.toString("utf8").split(/\r\n|\n/);
          }
        } catch {
          // The call site may be unavailable from the current source snapshot.
        }
      }
      sources.set(uri, lines);
    }
    const lines = sources.get(uri);
    if (!lines) continue;
    const text = sourceText(lines, location);
    if (!text || text.length > 8192) continue;
    const load = /^\s*(\$readmem[hb])\s*\(\s*(?:"([^"\\\r\n]+)"|([a-zA-Z_]\w*))\s*,\s*([a-zA-Z_]\w*)\s*(?:,\s*(\d+)\s*(?:,\s*(\d+)\s*)?)?\)\s*$/.exec(text);
    if (load) {
      const [, call, literal, variable, name, first, last] = load;
      const filename = variable
        ? guardedFilename(trace, lines, location, signal, variable, runtime, fileHashes)
        : { literal };
      if (!filename) continue;
      const file = await stimulus(filename.literal);
      const input: RuntimeInputEvidence = {
        signal, location, call: call as "$readmemh" | "$readmemb", ...filename, file,
      };
      const memory = trace.signals?.find(item => item.id === signal);
      if (samples && file.identity === "matched" && file.sha256 &&
          memory?.name === name && memory.declaration?.uri === uri &&
          sourceText(lines, memory.declaration) === name) {
        const layout = memoryLayout(lines[memory.declaration.range.start.line], name, first, last);
        if (layout)
          input.memory = await compareMemoryImage(file.path, file.sha256,
            { ...layout, radix: call === "$readmemh" ? 16 : 2 }, signal, samples);
      }
      inputs.push(input);
      continue;
    }
    // Preserve literal file associations even for unsupported address expressions.
    const invocation =
      /^\s*(\$test\$plusargs|\$value\$plusargs|\$readmem[hb])\s*\(\s*"([^"\\\r\n]+)"\s*([,)])/.exec(
        text,
      );
    if (!invocation) continue;
    const call = invocation[1] as RuntimeInputEvidence["call"];
    const literal = invocation[2];
    const input: RuntimeInputEvidence = { signal, location, call, literal };
    if (call === "$readmemh" || call === "$readmemb") {
      if (invocation[3] !== ",") continue;
      input.file = await stimulus(literal);
    } else if (runtime.plusargs) {
      if (call === "$test$plusargs") {
        if (invocation[3] !== ")") continue;
        input.argument = {
          present: runtime.plusargs.some((arg) =>
            arg.startsWith("+" + literal),
          ),
        };
      } else {
        const format = /^([^%]*)%([bodhexfgs])$/i.exec(literal);
        if (!format || invocation[3] !== ",") continue;
        const prefix = "+" + format[1];
        const match = runtime.plusargs.find((arg) => arg.startsWith(prefix));
        const value = match?.slice(prefix.length);
        input.argument = { present: match !== undefined, value };
        if (
          format[2].toLowerCase() === "s" &&
          value &&
          fileHashes.has(path.resolve(runtime.workingDirectory, value))
        )
          input.file = await stimulus(value);
      }
    } else {
      continue;
    }
    inputs.push(input);
  }
  return inputs;
}

export function runtimeInputLabel(input: RuntimeInputEvidence) {
  const { call, literal, argument, file, filenameSource, memory } = input;
  return [
    filenameSource
      ? call + "(" + filenameSource.variable + ") · +" + filenameSource.format
      : call + '("' + literal + '")',
    argument &&
      (!argument.present
        ? "argument absent"
        : argument.value === undefined
          ? "argument present"
          : "argument = " + argument.value),
    file && "file " + file.identity,
    memory?.words.length === 1 && memoryWordLabel(memory, memory.words[0]),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function memoryWordLabel(
  memory: Pick<MemoryImageEvidence, "name">,
  word: MemoryWordSource["word"],
) {
  const comparison = {
    match: "matches tick 0",
    different: "differs at tick 0",
    outsideImage: "outside loaded words",
    unavailable: "initial word unavailable",
  }[word.comparison];
  return memory.name + "[" + word.index + "]" +
    (word.line ? " · image line " + word.line : "") + " · " + comparison +
    (word.callbacks?.length ? " · callback #" + word.callbacks.at(-1)!.ordinal : "");
}

export function memorySourceLabel(source: MemoryWordSource) {
  return [
    source.call,
    source.argument && "+" + source.argument.format,
    path.basename(source.path),
    memoryWordLabel(source, source.word),
  ].filter(Boolean).join(" · ");
}

export function memoryWordLocation(filename: string, word: MemoryWordSource["word"]): Site | undefined {
  if (!word.line) return;
  const start = { line: word.line - 1, character: (word.column ?? 1) - 1 };
  const end = word.tokenLength && { ...start, character: start.character + word.tokenLength };
  return { uri: pathToFileURL(filename).href, range: { start, ...(end && { end }) } };
}
