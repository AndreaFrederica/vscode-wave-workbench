// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { DivergenceSource } from "./wave-divergence";

type Side = DivergenceSource["side"];
type Files = Record<Side, string>;
type Span = { start: number; count: number };
type Hunk = Record<Side, Span>;
type FileHunk = { hunk: Hunk; fingerprint: string };
type SourceMappings = Record<string, string>;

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

export async function correlateRegressionChanges(
  roots: Files,
  sites: DivergenceSource[],
  operation: AbortSignal,
  mappings?: Partial<Record<Side, SourceMappings>>,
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
  const matches: (FileHunk & { file: string; paths: Files; evidence: DivergenceSource[] })[] = [];
  let comparedFiles = 0;
  let sharedFiles = 0;
  const entries = [...byFile].slice(0, 64);
  for (const [file, locations] of entries) {
    operation.throwIfAborted();
    const paths = { reference: resolve(roots.reference, file), candidate: resolve(roots.candidate, file) };
    try {
      const [reference, candidate] = await Promise.all([
        realpath(paths.reference), realpath(paths.candidate),
      ]);
      if (reference === candidate) {
        sharedFiles++;
        continue;
      }
      const info = await Promise.all([stat(reference), stat(candidate)]);
      if (info.some((entry) => !entry.isFile() || entry.size > 8 * 1024 * 1024)) {
        issues.push({ file, reason: "unsupportedSourceFile" });
        continue;
      }
      const hunks = await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      for (const { hunk, fingerprint } of hunks) {
        const evidence = locations.filter(({ side, location }) => intersects(hunk[side], location));
        if (evidence.length) matches.push({ file, paths, hunk, fingerprint, evidence });
      }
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
    omittedFiles: byFile.size - entries.length,
    issues,
    matches,
  };
}
