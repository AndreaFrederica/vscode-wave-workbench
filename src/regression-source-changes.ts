// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DivergenceSource } from "./wave-divergence";

type Side = DivergenceSource["side"];
type Files = Record<Side, string>;
type Span = { start: number; count: number };
type Hunk = Record<Side, Span>;
type FileChange = "added" | "deleted";
type FileHunk = { hunk: Hunk; fingerprint: string; fileChange?: FileChange };
export type SourceFilePair = Record<Side, string>;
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

export async function mapRegressionSourceLines(paths: Files, signal: AbortSignal) {
  try {
    const [reference, candidate] = await Promise.all([realpath(paths.reference), realpath(paths.candidate)]);
    if (!await sourceFiles({ reference, candidate })) return;
    const [left, right] = await Promise.all([readFile(reference, { signal }), readFile(candidate, { signal })]);
    const changes = left.equals(right) ? [] : await diffLines({ reference, candidate }, signal);
    const referenceLines = sourceLineCount(left);
    const candidateLines = sourceLineCount(right);
    return (line: number) => {
      if (line > candidateLines) return;
      let shift = 0;
      for (const { hunk, fingerprint } of changes) {
        const { start, count } = hunk.candidate;
        const first = count === 0 ? start + 1 : start;
        if (line < first) break;
        if (line < first + count) return {
          referenceStart: hunk.reference.start,
          offset: line - first,
          fingerprint,
        };
        shift += hunk.reference.count - count;
      }
      const mapped = line + shift;
      if (mapped > 0 && mapped <= referenceLines) return mapped;
    };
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
