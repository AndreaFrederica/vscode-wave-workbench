// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DivergenceSource } from "./wave-divergence";
import type { SimulationManifest } from "./vide-project-config";
import { compiledHdlIncludes } from "./verification-uvm-history";

type Side = DivergenceSource["side"];
type Files = Record<Side, string>;
type Span = { start: number; count: number };
type Hunk = Record<Side, Span>;
type FileChange = "added" | "deleted";
type FileHunk = { hunk: Hunk; fingerprint: string; fileChange?: FileChange };
export type SourceFilePair = Record<Side, string>;
export type AssertionSourcePair = Record<Side, { file: string; line: number }> & { path: string };
export type SourceRename = SourceFilePair & ({ similarity: number; configured?: never } | { configured: true });
type SourceMatch = FileHunk & { file: string; paths: Files; rename?: SourceRename; evidence: DivergenceSource[] };
type SourceFile = { file: string; paths: Files; locations: DivergenceSource[]; reference?: string; candidate?: string };
type SourceMappings = Record<string, string>;
const runGit = promisify(execFile);
const sourceFileLimit = 8 * 1024 * 1024;

export function sourceWithin(root: string, filename: string) {
  const name = relative(root, filename);
  return name &&
    name !== ".." &&
    !name.startsWith(".." + sep) &&
    !isAbsolute(name)
    ? name.split(sep).join("/")
    : undefined;
}

export async function sourceWithinResolved(root: string, filename: string) {
  const logical = sourceWithin(root, filename);
  if (logical !== undefined) return logical;
  const [physicalRoot, physicalFile] = await Promise.all([
    realpath(root).catch(() => undefined),
    realpath(filename).catch(() => undefined),
  ]);
  return physicalRoot && physicalFile ? sourceWithin(physicalRoot, physicalFile) : undefined;
}

export function mapRegressionSource(filename: string, mappings?: SourceMappings) {
  if (!mappings || !isAbsolute(filename)) return filename;
  let bestPrefix = "";
  let mapped = filename;
  for (const [prefix, destination] of Object.entries(mappings)) {
    if (prefix.length <= bestPrefix.length) continue;
    const suffix = filename === prefix ? "" : sourceWithin(prefix, filename);
    if (suffix === undefined) continue;
    bestPrefix = prefix;
    mapped = resolve(destination, suffix);
  }
  return mapped;
}

function diffLines(files: Files, signal: AbortSignal) {
  return new Promise<FileHunk[]>((accept, reject) => {
    execFile("git", [
      "--no-pager", "diff", "--no-index", "--no-ext-diff", "--no-textconv",
      "--no-color", "--text", "--unified=0", "--inter-hunk-context=0",
      "--", files.reference, files.candidate,
    ], { signal, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, output) => {
      if (error && error.code !== 1) return reject(error);
      const headers = [...output.matchAll(
        /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n/gm,
      )];
      const hunks = headers.map((header, index) => {
        const [, left, leftCount, right, rightCount] = header;
        const body = output.slice(header.index + header[0].length, headers[index + 1]?.index);
        return {
          hunk: {
            reference: { start: Number(left), count: Number(leftCount ?? 1) },
            candidate: { start: Number(right), count: Number(rightCount ?? 1) },
          },
          fingerprint: createHash("sha256").update(body).digest("hex"),
        };
      });
      accept(hunks);
    });
  });
}

function intersects(span: Span, location: DivergenceSource["location"]) {
  const { start, end } = location.range;
  const first = start.line + 1;
  const last = end
    ? Math.max(first, end.line + (end.character > 0 ? 1 : 0))
    : first;
  return span.count > 0 && first < span.start + span.count && last >= span.start;
}

async function resolveSourceFile(root: string, file: string) {
  try {
    return await realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // An absent path under an available checkout is a file change. A broken
    // symlink or unavailable checkout is a gap in the source evidence.
    for (let ancestor = file; ancestor !== root; ancestor = dirname(ancestor)) {
      const entry = await lstat(ancestor).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "ENOENT") throw cause;
      });
      if (entry) {
        if (!(await stat(ancestor)).isDirectory()) throw error;
        break;
      }
    }
    if (!(await stat(root)).isDirectory()) throw error;
  }
}

function sourceLineCount(content: Buffer) {
  if (!content.length) return 0;
  let count = content[content.length - 1] === 10 ? 0 : 1;
  for (const byte of content) if (byte === 10) count++;
  return count;
}

async function wholeFileChange(path: string, side: Side): Promise<FileHunk[]> {
  const content = await readFile(path);
  const count = sourceLineCount(content);
  if (!count) return [];
  const fileChange = side === "candidate" ? "added" : "deleted";
  const present = { start: 1, count };
  const absent = { start: 0, count: 0 };
  const hunk = side === "candidate"
    ? { reference: absent, candidate: present } : { reference: present, candidate: absent };
  return [{ hunk, fingerprint: createHash("sha256").update(fileChange).update(content).digest("hex"), fileChange }];
}

export async function gitSourceRenames(roots: Files, signal: AbortSignal): Promise<SourceRename[]> {
  const options = { signal, timeout: 5000, maxBuffer: 4 * 1024 * 1024 };
  const repo = async (root: string) => {
    const directory = await realpath(root);
    const { stdout } = await runGit("git", ["-C", directory, "rev-parse",
      "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD"], options);
    const [top, common, commit] = stdout.trimEnd().split(/\r?\n/);
    return { directory, top, common: await realpath(common), commit };
  };
  try {
    const [reference, candidate] = await Promise.all([repo(roots.reference), repo(roots.candidate)]);
    if (reference.common !== candidate.common || reference.commit === candidate.commit) return [];
    const { stdout } = await runGit("git", ["-C", reference.top, "--no-pager", "diff",
      "--no-ext-diff", "--no-textconv", "--no-relative", "--find-renames", "-l500",
      "--diff-filter=R", "--raw", "--no-abbrev", "-z", reference.commit, candidate.commit, "--"], options);
    const fields = stdout.split("\0");
    const renames: SourceRename[] = [];
    for (let i = 0; i + 2 < fields.length; i += 3) {
      const score = /^:100(?:644|755) 100(?:644|755) [a-f0-9]+ [a-f0-9]+ R(\d+)$/.exec(fields[i]);
      if (!score) continue;
      const from = sourceWithin(reference.directory, resolve(reference.top, fields[i + 1]));
      const to = sourceWithin(candidate.directory, resolve(candidate.top, fields[i + 2]));
      if (from && to && from !== to) renames.push({ reference: from, candidate: to, similarity: Number(score[1]) });
    }
    return renames;
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

async function sourceFiles(paths: Files) {
  const info = await Promise.all(Object.values(paths).map(path => stat(path)));
  return info.every(entry => entry.isFile() && entry.size <= sourceFileLimit);
}

function hdlSpacingKey(line: string) {
  // Preserve quoted text, escaped identifiers, and preprocessor lines verbatim.
  return /["\\`]/.test(line) ? line : line.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[ \t]+/g, " ");
}

function standaloneAssertion(lines: string[]) {
  const text = lines.join(" ").trim().replace(/[ \t]+/g, " ");
  const match = /^([a-zA-Z_][\w$]*): assert property (\([^;]*\));$/.exec(text);
  if (!match || /["\\`]|\/\/|\/\*/.test(text)) return;
  let depth = 0;
  const expression = match[2];
  for (let index = 0; index < expression.length; index++) {
    if (expression[index] === "(") depth++;
    if (expression[index] === ")") {
      depth--;
      if (depth === 0 && index !== expression.length - 1) return;
    }
  }
  if (depth === 0) return { name: match[1], text };
}

function assertionsInSpan(source: string[], span: Span) {
  const assertions: { assertion: NonNullable<ReturnType<typeof standaloneAssertion>>; span: Span }[] = [];
  for (let index = 0; index < source.length; index++) {
    if (!/^\s*[a-zA-Z_][\w$]*\s*:\s*assert\s+property\b/.test(source[index])) continue;
    const start = index;
    while (index + 1 < source.length && !source[index].includes(";")) index++;
    const statement = standaloneAssertion(source.slice(start, index + 1));
    if (statement) assertions.push({ assertion: statement, span: { start: span.start + start, count: index - start + 1 } });
  }
  return assertions;
}

function assertionFingerprint(reference: string, candidate: string) {
  return reference === candidate ? undefined :
    createHash("sha256").update(JSON.stringify([reference, candidate])).digest("hex");
}

export async function readAssertionSourcePair(roots: Files, pair: AssertionSourcePair, signal: AbortSignal) {
  const files = { reference: resolve(roots.reference, pair.reference.file),
    candidate: resolve(roots.candidate, pair.candidate.file) };
  try {
    if (!await sourceFiles(files)) return;
    const read = async (side: Side) => {
      const content = await readFile(files[side], { signal, encoding: "utf8" });
      if (/\\\r?\n|\uFFFD/.test(content)) return;
      const label = pair.path.split(".").at(-1);
      const { line } = pair[side];
      const lines = content.split(/\r?\n/);
      const first = lines[line - 1];
      if (!first || !/^\s*[a-zA-Z_][\w$]*\s*:\s*assert\s+property\b/.test(first)) return;
      let end = line;
      while (end < lines.length && !lines[end - 1].includes(";")) end++;
      const assertion = standaloneAssertion(lines.slice(line - 1, end));
      if (assertion?.name === label) return assertion;
    };
    const [reference, candidate] = await Promise.all([read("reference"), read("candidate")]);
    if (reference && candidate)
      return { file: pair.reference.file, line: pair.reference.line,
        fingerprint: assertionFingerprint(reference.text, candidate.text) };
  } catch {
    signal.throwIfAborted();
  }
}

export async function findIncludedAssertionPair(
  roots: Files, file: string, line: number, path: string, signal: AbortSignal,
  compilation?: SimulationManifest,
) {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const label = path.split(".").at(-1);
  const header = resolve(roots.candidate, file);
  const physicalHeader = await realpath(header).catch(() => header);
  const includePattern = /^[ \t]*`include[ \t]+"([^"\r\n]+)"[ \t]*$/gm;
  const resolveInclude = async (argument: string, directories: readonly string[]) => {
    for (const directory of new Set(directories)) {
      budget.throwIfAborted();
      const target = resolve(directory, argument);
      const information = await stat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        return undefined;
      });
      if (information?.isFile()) return await realpath(target);
    }
  };
  const read = async (candidate: string) => {
    const info = await stat(candidate);
    if (!info.isFile() || info.size > sourceFileLimit) return;
    return readFile(candidate, { encoding: "utf8", signal: budget });
  };
  async function* archivedIncludes() {
    const directories = [roots.candidate];
    for (const directory of directories) {
      budget.throwIfAborted();
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        budget.throwIfAborted();
        const candidate = resolve(directory, entry.name);
        if (entry.isDirectory() && entry.name !== ".git") {
          directories.push(candidate);
          continue;
        }
        if (!entry.isFile() || !/\.(?:svh?|vh?)$/i.test(entry.name) || candidate === header) continue;
        const content = await read(candidate);
        if (content === undefined) continue;
        const code = content.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\[^\r\n])*"/g,
          fragment => fragment.startsWith('"') ? fragment : fragment.replace(/[^\r\n]/g, " "));
        for (const match of code.matchAll(includePattern)) {
          if (resolve(directory, match[1]) === header)
            yield { parent: candidate, offset: match.index };
        }
      }
    }
  }
  try {
    let matches: AsyncIterable<{ parent: string; offset: number }> | { parent: string; offset: number }[];
    if (compilation) {
      const units = (compilation.compilationUnits ?? [compilation.sources.map(({ path }) => path)]).map((files, index) => ({
        files,
        defines: [...compilation.defines, ...(compilation.compilationUnitOptions?.[index]?.defines ?? [])],
        includeDirectories: [compilation.workingDirectory, ...compilation.includeDirectories,
          ...(compilation.compilationUnitOptions?.[index]?.include_dirs ?? [])],
      }));
      const includes = await compiledHdlIncludes(units, read, resolveInclude, budget);
      if (!includes) return;
      matches = includes.filter(include => include.child === physicalHeader);
    } else matches = archivedIncludes();
    let match: { parent: string; offset: number } | undefined;
    for await (const candidate of matches) {
      if (match) return;
      match = candidate;
    }
    if (!match || !label) return;
    const { parent: candidate, offset } = match;
    const parent = sourceWithin(roots.candidate, candidate);
    if (!parent) return;
    const reference = resolve(roots.reference, parent);
    const referenceText = await read(reference);
    const candidateText = await read(candidate);
    if (referenceText === undefined || candidateText === undefined) return;
    const before = referenceText.split(/\r?\n/);
    const includeLine = candidateText.slice(0, offset).split("\n").length;
    const changes = await diffLines({ reference, candidate }, budget);
    const replacement = changes.find(({ hunk }) => includeLine >= hunk.candidate.start &&
      includeLine < hunk.candidate.start + hunk.candidate.count);
    if (!replacement) return;
    const span = replacement.hunk.reference;
    const declarations = assertionsInSpan(before.slice(span.start - 1, span.start - 1 + span.count), span)
      .filter(({ assertion }) => assertion.name === label);
    if (declarations.length !== 1) return;
    const declaration = declarations[0];
    const scope = assertionScopes(referenceText)?.(declaration.span.start, label, true);
    const parentLines = candidateText.split(/\r?\n/);
    parentLines[includeLine - 1] = declaration.assertion.text;
    const candidateScope = assertionScopes(parentLines.join("\n"))?.(includeLine, label, true);
    if (!scope || !candidateScope || JSON.stringify(scope) !== JSON.stringify(candidateScope) ||
      !assertionPathInScope(path.split("."), scope.slice(1))) return;
    return await readAssertionSourcePair(roots, {
      path, reference: { file: parent, line: declaration.span.start }, candidate: { file, line },
    }, budget);
  } catch {
    signal.throwIfAborted();
  }
}

function assertionScopes(text: string) {
  // Keep line numbers while excluding keywords and labels inside comments or strings.
  const source = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\[^\r\n])*"|\\[^\s]+/g,
    fragment => fragment.replace(/[^\r\n]/g, " "));
  type Scope = { path: string[]; labels: Map<string, number>; declarations: Map<string, number> };
  const lines: (Scope | undefined)[] = [undefined];
  const scopeCounts = new Map<string, number>();
  const blocks: (Scope | undefined)[] = [];
  let module: Scope | undefined;
  let generate = false;
  let procedure = false;
  let subprogram = false;
  const addScope = (path: string[]) => {
    const key = JSON.stringify(path);
    scopeCounts.set(key, (scopeCounts.get(key) ?? 0) + 1);
    return { path, labels: new Map<string, number>(), declarations: new Map<string, number>() };
  };
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:module|macromodule)\b/.test(line)) {
      const name = /^\s*(?:module|macromodule)\s+(?:(?:automatic|static)\s+)?([a-zA-Z_][\w$]*)/.exec(line)?.[1];
      if (!name || module) return;
      module = addScope([name]);
    } else if (/^\s*endmodule\b/.test(line)) {
      if (!module || generate || blocks.length) return;
      module = undefined;
    }
    if (/^\s*(?:initial|final|always(?:_comb|_ff|_latch)?)\b/.test(line))
      procedure = true;
    if (/^\s*(?:function|task)\b/.test(line)) subprogram = true;
    if (/^\s*(?:endfunction|endtask)\b/.test(line)) subprogram = false;
    let scope = blocks.length ? blocks.at(-1) : module;
    for (const token of line.matchAll(/(?<![\w$`])(endgenerate|generate|end|begin)(?![\w$])(?:\s*:\s*([a-zA-Z_][\w$]*))?/g)) {
      const [, keyword, name] = token;
      if (keyword === "generate") {
        if (!module || generate) return;
        generate = true;
      } else if (keyword === "endgenerate") {
        if (!generate || blocks.length) return;
        generate = false;
      } else if (module && keyword === "begin") {
        const header = line.slice(0, token.index).trim().replace(/[ \t]+/g, " ");
        const conditional = /^(?:if|for)\s*\(.+\)$/.test(header);
        const generated = !procedure && !subprogram && (generate || conditional);
        // The simulator assigns genblkN. Match unnamed blocks by their unique
        // source header and verify the generated suffix in the diagnostic.
        const part = name ?? (conditional && !/[`\\]/.test(header) ? "@" + header : undefined);
        scope = scope && generated && part ? addScope([...scope.path, part]) : undefined;
        blocks.push(scope);
        procedure = false;
      } else if (module && keyword === "end") {
        if (!blocks.length) return;
        blocks.pop();
        scope = blocks.length ? blocks.at(-1) : module;
      }
    }
    if (procedure && /;\s*$/.test(line)) procedure = false;
    if (scope) {
      for (const [, label] of line.matchAll(/\b([a-zA-Z_][\w$]*)\s*:(?!:)/g))
        scope.labels.set(label, (scope.labels.get(label) ?? 0) + 1);
      const declaration = /^\s*([a-zA-Z_][\w$]*)\s*:\s*assert\s+property\b/.exec(line);
      if (declaration) scope.declarations.set(declaration[1], lines.length);
    }
    lines.push(scope);
  }
  if (module || generate) return;
  return (line: number, name: string, requireDeclaration = false) => {
    const scope = lines[line];
    if (scope && (!requireDeclaration || scope.declarations.get(name) === line) &&
      scope.labels.get(name) === 1 && scope.path.every((_, index) =>
      scopeCounts.get(JSON.stringify(scope.path.slice(0, index + 1))) === 1))
      return scope.path;
  };
}

function assertionPathInScope(path: string[], scope: string[]) {
  return scope.every((part, index) => {
    const component = path.at(index - scope.length - 1);
    const name = component?.replace(/\[-?\d+\]$/, "");
    return part.startsWith("@") ? name !== undefined && /^genblk\d+$/.test(name) : name === part;
  });
}

export async function mapRegressionSourceLines(paths: Files, signal: AbortSignal) {
  try {
    const [reference, candidate] = await Promise.all([realpath(paths.reference), realpath(paths.candidate)]);
    if (!await sourceFiles({ reference, candidate })) return;
    const [left, right] = await Promise.all([readFile(reference, { signal }), readFile(candidate, { signal })]);
    let changes = left.equals(right) ? [] : await diffLines({ reference, candidate }, signal);
    const assertions = new Map<Hunk, { name: string; referenceStart: number; candidate: Span; fingerprint?: string; scope?: string[] }[]>();
    const hdl = /\.(?:svh?|vh?)$/i;
    const referenceText = hdl.test(paths.reference) ? left.toString("utf8") : undefined;
    const candidateText = hdl.test(paths.candidate) ? right.toString("utf8") : undefined;
    let scopes: { reference: ReturnType<typeof assertionScopes>; candidate: ReturnType<typeof assertionScopes> } | undefined;
    const getScopes = () => {
      if (scopes) return scopes;
      if (referenceText === undefined || candidateText === undefined ||
        /\\\r?\n|\uFFFD/.test(referenceText) || /\\\r?\n|\uFFFD/.test(candidateText)) return;
      return scopes = {
        reference: assertionScopes(referenceText),
        candidate: assertionScopes(candidateText),
      };
    };
    if (changes.length && referenceText !== undefined && candidateText !== undefined) {
      // A continued string or macro can make spacing on the next line significant.
      if (!/\\\r?\n|\uFFFD/.test(referenceText) && !/\\\r?\n|\uFFFD/.test(candidateText)) {
        const referenceSource = referenceText.split(/\r?\n/);
        const candidateSource = candidateText.split(/\r?\n/);
        type Assertion = NonNullable<ReturnType<typeof standaloneAssertion>>;
        const removed: { assertion: Assertion; span: Span }[] = [];
        const inserted: { assertion: Assertion; span: Span; hunk: Hunk }[] = [];
        const pair = (
          reference: Assertion, candidate: Assertion, hunk: Hunk, referenceStart: number,
          candidateSpan: Span, scope?: string[],
        ) => {
          const fingerprint = assertionFingerprint(reference.text, candidate.text);
          const entries = assertions.get(hunk) ?? [];
          entries.push({ name: candidate.name, referenceStart, candidate: candidateSpan, fingerprint, scope });
          assertions.set(hunk, entries);
        };
        changes = changes.flatMap(change => {
          const { hunk } = change;
          const normalize = (source: string[], span: Span) => span.count
            ? source.slice(span.start - 1, span.start - 1 + span.count).map(hdlSpacingKey)
            : [];
          const before = normalize(referenceSource, hunk.reference);
          const after = normalize(candidateSource, hunk.candidate);
          if (before.length === after.length && before.every((line, index) => line === after[index])) return [];
          const referenceAssertion = standaloneAssertion(before);
          const candidateAssertion = standaloneAssertion(after);
          if (referenceAssertion && candidateAssertion?.name === referenceAssertion.name)
            pair(referenceAssertion, candidateAssertion, hunk, hunk.reference.start, hunk.candidate);
          else if (hunk.candidate.count === 0)
            removed.push(...assertionsInSpan(before, hunk.reference));
          else if (hunk.reference.count === 0)
            inserted.push(...assertionsInSpan(after, hunk.candidate).map(entry => ({ ...entry, hunk })));
          const fingerprint = createHash("sha256").update(JSON.stringify([before, after])).digest("hex");
          return [{ ...change, fingerprint }];
        });
        if (removed.length && inserted.length) {
          const pairScopes = getScopes();
          const deletedByScope = new Map<string, (typeof removed)[number]>();
          for (const entry of removed) {
            const { name } = entry.assertion;
            const scope = pairScopes?.reference?.(entry.span.start, name, true);
            if (scope) deletedByScope.set(JSON.stringify([scope, name]), entry);
          }
          for (const added of inserted) {
            const { name } = added.assertion;
            const scope = pairScopes?.candidate?.(added.span.start, name, true);
            const deleted = scope && deletedByScope.get(JSON.stringify([scope, name]));
            if (deleted && scope)
              pair(deleted.assertion, added.assertion, added.hunk, deleted.span.start, added.span, scope.slice(1));
          }
        }
      }
    }
    const referenceLines = sourceLineCount(left);
    const candidateLines = sourceLineCount(right);
    const mapLine = (line: number, assertionPath?: string) => {
      if (line > candidateLines) return;
      let shift = 0;
      for (const { hunk, fingerprint } of changes) {
        const { start, count } = hunk.candidate;
        const first = count === 0 ? start + 1 : start;
        if (line < first) break;
        if (line < first + count) {
          const assertion = assertions.get(hunk)?.find(({ candidate }) =>
            line >= candidate.start && line < candidate.start + candidate.count);
          const path = assertionPath?.split(".");
          if (assertion && path?.at(-1) === assertion.name && assertionPathInScope(path, assertion.scope ?? []))
            return assertion.fingerprint === undefined ? assertion.referenceStart : {
              referenceStart: assertion.referenceStart, offset: 0, fingerprint: assertion.fingerprint,
            };
          return { referenceStart: hunk.reference.start, offset: line - first, fingerprint };
        }
        shift += hunk.reference.count - count;
      }
      const mapped = line + shift;
      if (mapped > 0 && mapped <= referenceLines) return mapped;
    };
    function assertionGroupPath(line: number, referenceLine: number, path: string) {
      if (!/\.genblk\d+(?:\[-?\d+\])?\./.test(path)) return;
      const parts = path.split(".");
      const name = parts.at(-1)!;
      const pairScopes = getScopes();
      const candidate = pairScopes?.candidate?.(line, name, true);
      const reference = pairScopes?.reference?.(referenceLine, name, true);
      if (!candidate || !reference || JSON.stringify(candidate) !== JSON.stringify(reference)) return;
      const scope = candidate.slice(1);
      if (!scope.some(part => part.startsWith("@")) || !assertionPathInScope(parts, scope)) return;
      const start = parts.length - scope.length - 1;
      for (const [index, part] of scope.entries()) {
        if (part.startsWith("@"))
          parts[start + index] = parts[start + index].replace(/^genblk\d+/, "genblk");
      }
      return parts.join(".");
    }
    return Object.assign(mapLine, { assertionGroupPath });
  } catch {
    signal.throwIfAborted();
  }
}

export async function mapGitRenameSourceLines(roots: Files, rename: SourceFilePair, signal: AbortSignal) {
  try {
    // The working tree may have changed since the rename was committed.
    const [newInReference, oldInCandidate] = await Promise.all([
      resolveSourceFile(resolve(roots.reference), resolve(roots.reference, rename.candidate)),
      resolveSourceFile(resolve(roots.candidate), resolve(roots.candidate, rename.reference)),
    ]);
    if (newInReference || oldInCandidate) return;
    return await mapRegressionSourceLines({
      reference: resolve(roots.reference, rename.reference),
      candidate: resolve(roots.candidate, rename.candidate),
    }, signal);
  } catch {
    signal.throwIfAborted();
  }
}

export async function correlateRegressionChanges(
  roots: Files,
  sites: DivergenceSource[],
  operation: AbortSignal,
  mappings?: Partial<Record<Side, SourceMappings>>,
  sourceFilePairs?: readonly SourceFilePair[],
) {
  const byFile = new Map<string, DivergenceSource[]>();
  const relativePaths: Record<Side, Map<string, string | undefined>> = {
    reference: new Map(),
    candidate: new Map(),
  };
  let outsideRoots = 0;
  for (const site of sites) {
    operation.throwIfAborted();
    const uri = site.location.uri;
    const cache = relativePaths[site.side];
    if (!cache.has(uri)) {
      const relative = uri.startsWith("file:")
        ? await sourceWithinResolved(roots[site.side],
          mapRegressionSource(fileURLToPath(uri), mappings?.[site.side]))
        : undefined;
      cache.set(uri, relative);
    }
    const file = cache.get(uri);
    if (!file) {
      outsideRoots++;
      continue;
    }
    const list = byFile.get(file) ?? [];
    list.push(site);
    byFile.set(file, list);
  }
  const issues: { file: string; reason: string }[] = [];
  const matches: SourceMatch[] = [];
  const renames: (SourceRename & { changed: boolean; paths: Files })[] = [];
  const oneSided = new Map<string, SourceFile>();
  const collect = (hunks: FileHunk[], file: string, paths: Files, locations: DivergenceSource[],
    rename?: SourceRename) => {
    for (const change of hunks) {
      const evidence = locations.filter(({ side, location }) => intersects(change.hunk[side], location));
      if (evidence.length) matches.push({ file, paths, ...change, ...(rename && { rename }), evidence });
    }
  };
  let comparedFiles = 0;
  let sharedFiles = 0;
  const tracedFiles = byFile.size;
  const pairs = sourceFilePairs ?? [];
  const configured = new Set(pairs.map(pair => pair.reference));
  const configuredTargets = new Set(pairs.map(pair => pair.candidate));
  const entries = new Map([...byFile].slice(0, 64));
  for (const pair of pairs) {
    operation.throwIfAborted();
    const locations = (side: Side) => {
      const sites = entries.get(pair[side]) ?? [];
      const retained = sites.filter(site => site.side !== side);
      if (retained.length) entries.set(pair[side], retained);
      else entries.delete(pair[side]);
      return sites.filter(site => site.side === side);
    };
    const evidence = [...locations("reference"), ...locations("candidate")];
    if (!evidence.length) continue;
    const paths = { reference: resolve(roots.reference, pair.reference), candidate: resolve(roots.candidate, pair.candidate) };
    try {
      const [reference, candidate] = await Promise.all([
        resolveSourceFile(resolve(roots.reference), paths.reference),
        resolveSourceFile(resolve(roots.candidate), paths.candidate),
      ]);
      if (!reference || !candidate || !await sourceFiles({ reference, candidate })) {
        issues.push({ file: pair.candidate, reason: "configuredSourcePairUnavailable" });
        continue;
      }
      const rename = { ...pair, configured: true } as const;
      const hunks = reference === candidate ? [] : await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      renames.push({ ...rename, changed: hunks.length > 0, paths });
      collect(hunks, pair.candidate, paths, evidence, rename);
    } catch {
      operation.throwIfAborted();
      issues.push({ file: pair.candidate, reason: "configuredSourcePairUnavailable" });
    }
  }
  for (const [file, locations] of entries) {
    operation.throwIfAborted();
    const paths = { reference: resolve(roots.reference, file), candidate: resolve(roots.candidate, file) };
    try {
      const [reference, candidate] = await Promise.all([
        resolveSourceFile(resolve(roots.reference), paths.reference),
        resolveSourceFile(resolve(roots.candidate), paths.candidate),
      ]);
      if (!reference && !candidate) {
        issues.push({ file, reason: "sourceOrGitUnavailable" });
        continue;
      }
      if (reference === candidate) {
        sharedFiles++;
        continue;
      }
      if (!reference || !candidate) {
        oneSided.set(file, { file, paths, locations, reference, candidate });
        continue;
      }
      if (!await sourceFiles({ reference, candidate })) {
        issues.push({ file, reason: "unsupportedSourceFile" });
        continue;
      }
      const hunks = await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      collect(hunks, file, paths, locations);
    } catch (error) {
      operation.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      issues.push({ file, reason: code === "ENOENT" ? "sourceOrGitUnavailable" : "sourceDiffFailed" });
    }
  }
  for (const rename of oneSided.size ? await gitSourceRenames(roots, operation) : []) {
    operation.throwIfAborted();
    if (configured.has(rename.reference) || configuredTargets.has(rename.candidate)) continue;
    const left = oneSided.get(rename.reference);
    const right = oneSided.get(rename.candidate);
    if ((!left?.reference && !right?.candidate) || left?.candidate || right?.reference) continue;
    const paths = { reference: resolve(roots.reference, rename.reference),
      candidate: resolve(roots.candidate, rename.candidate) };
    try {
      const [reference, candidate, currentOldPath, previousNewPath] = await Promise.all([
        left?.reference ?? resolveSourceFile(resolve(roots.reference), paths.reference),
        right?.candidate ?? resolveSourceFile(resolve(roots.candidate), paths.candidate),
        left ? undefined : resolveSourceFile(resolve(roots.candidate), resolve(roots.candidate, rename.reference)),
        right ? undefined : resolveSourceFile(resolve(roots.reference), resolve(roots.reference, rename.candidate)),
      ]);
      if (!reference || !candidate || currentOldPath || previousNewPath ||
          !await sourceFiles({ reference, candidate })) continue;
      const hunks = await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      renames.push({ ...rename, changed: hunks.length > 0, paths });
      const locations = [...(left?.locations ?? entries.get(rename.reference) ?? []).filter(site => site.side === "reference"),
        ...(right?.locations ?? entries.get(rename.candidate) ?? []).filter(site => site.side === "candidate")];
      collect(hunks, rename.candidate, paths, locations, rename);
      oneSided.delete(rename.reference);
      oneSided.delete(rename.candidate);
    } catch {
      operation.throwIfAborted();
    }
  }
  for (const { file, paths, locations, reference, candidate } of oneSided.values()) {
    operation.throwIfAborted();
    try {
      const path = (reference ?? candidate)!;
      const info = await stat(path);
      if (!info.isFile() || info.size > sourceFileLimit) {
        issues.push({ file, reason: "unsupportedSourceFile" });
        continue;
      }
      const hunks = await wholeFileChange(path, reference ? "reference" : "candidate");
      comparedFiles++;
      collect(hunks, file, paths, locations);
    } catch (error) {
      operation.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      issues.push({ file, reason: code === "ENOENT" ? "sourceOrGitUnavailable" : "sourceDiffFailed" });
    }
  }
  return {
    roots,
    tracedSites: sites.length,
    outsideRoots,
    comparedFiles,
    sharedFiles,
    omittedFiles: Math.max(0, tracedFiles - 64),
    issues,
    matches,
    ...(renames.length && { renames }),
  };
}
