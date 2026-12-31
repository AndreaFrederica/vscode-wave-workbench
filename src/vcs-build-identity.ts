// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { waveformHash } from "./rtl-execution";
import type { VcsVariableEvidence } from "./shared/protocol";

export async function vcsBuildIdentity(program: string) {
  const executable = await realpath(program);
  const programHash = await waveformHash(executable);
  const directory = executable + ".daidir";
  const files = await readdir(directory, { recursive: true, withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const libraries = files
    .filter(file => !file.isDirectory() && /\.so(?:\.\d+)*$/.test(file.name))
    .map(file => resolve(file.parentPath, file.name))
    .sort();
  const buildLibraries: [string, string][] = [];
  for (const library of libraries)
    buildLibraries.push([relative(directory, library), await waveformHash(library)]);
  return { programHash, buildLibraries, buildDirectory: directory };
}

export const vcsBuildSourceFormat = "wave-workbench-vcs-build-sources";
const sha256 = /^[a-f0-9]{64}$/;

export type VcsParameterEntry = [fullname: string, file: string, line: number, bits: string, signed: boolean];
export type VcsScalarPort = [
  formal: string, direction: "input" | "output", file: string, line: number,
];
export type VcsVariableEntry = [
  fullname: string, file: string, line: number, width: number,
  outerRange: [number, number] | null, scopeDepth: number, kind: VcsVariableEvidence["kind"],
  scalarPorts?: VcsScalarPort[],
];
export type VcsParameterSnapshot = {
  entries: VcsParameterEntry[];
  variables?: VcsVariableEntry[];
  buildLibraries: [string, string][];
  sha256: string;
};

export function vcsParameterDigest(
  harness: string,
  waveform: string,
  { buildLibraries, entries, variables }: Omit<VcsParameterSnapshot, "sha256">,
) {
  const data: unknown[] = [harness, waveform, buildLibraries, entries];
  if (variables !== undefined) data.push(variables);
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

function validDeclaration(entry: VcsParameterEntry | VcsVariableEntry, names: Set<string>) {
  const [name, file, line] = entry;
  if (typeof name !== "string" || !name || names.has(name) || /[\r\n\0]/.test(name) ||
      typeof file !== "string" || !isAbsolute(file) || /[\r\n\0]/.test(file) ||
      !Number.isSafeInteger(line) || line < 1) return false;
  names.add(name);
  return true;
}

function validVariable(entry: VcsVariableEntry, names: Set<string>) {
  if (!Array.isArray(entry) || (entry.length !== 7 && entry.length !== 8) ||
      !validDeclaration(entry, names)) return false;
  const [name, , , width, range, depth, kind, ports] = entry;
  if (!Number.isSafeInteger(width) || width < 1 || width > 4096 ||
      !Number.isSafeInteger(depth) || depth < 0 || depth > 128 ||
      (depth > 0 && (name.includes("\\") || name.split(".").length < depth + 2)) ||
      !["reg", "net", "enum", "struct"].includes(kind)) return false;
  if (kind === "struct") return range === null && entry.length === 7;
  if (entry.length === 8) {
    if (!depth || width !== 1 || range !== null || kind === "enum" ||
        !Array.isArray(ports) || ports.length > 64) return false;
    const seen = new Set<string>();
    for (const port of ports) {
      if (!Array.isArray(port) || port.length !== 4) return false;
      const [formal, direction, file, line] = port;
      if (typeof formal !== "string" || !/^[^\\.\r\n\0]+(?:\.[^\\.\r\n\0]+)+$/.test(formal) ||
          formal === name || seen.has(formal) || !["input", "output"].includes(direction) ||
          typeof file !== "string" || !isAbsolute(file) || /[\r\n\0]/.test(file) ||
          !Number.isSafeInteger(line) || line < 1) return false;
      seen.add(formal);
    }
  }
  if (range === null) return depth > 0;
  if (!Array.isArray(range) || range.length !== 2 ||
      !range.every(n => Number.isSafeInteger(n) && n >= -0x80000000 && n <= 0x7fffffff)) return false;
  const elements = Math.abs(range[0] - range[1]) + 1;
  return width === elements || (kind === "enum" && width % elements === 0);
}

function validLibraries(files: VcsParameterSnapshot["buildLibraries"]) {
  if (!Array.isArray(files)) return false;
  const seen = new Set<string>();
  for (const entry of files) {
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [filename, hash] = entry;
    if (typeof filename !== "string" || /[:\0\r\n]/.test(filename) ||
        !/\.so(?:\.\d+)*$/.test(filename) ||
        typeof hash !== "string" || !sha256.test(hash)) return false;
    const parts = filename.split(/[\\/]/);
    if (parts.some(item => !item || item === "." || item === "..")) return false;
    const relative = parts.join("/");
    if (seen.has(relative)) return false;
    seen.add(relative);
  }
  return true;
}

export function validVcsParameters(
  snapshot: VcsParameterSnapshot,
  harness: string | undefined,
  waveform: string,
) {
  if (!harness || !snapshot || !Array.isArray(snapshot.entries) ||
      (!snapshot.entries.length && !snapshot.variables?.length) ||
      snapshot.entries.length > 16384 || !validLibraries(snapshot.buildLibraries)) return false;
  const names = new Set<string>();
  for (const entry of snapshot.entries) {
    if (!Array.isArray(entry) || entry.length !== 5 || !validDeclaration(entry, names) ||
        typeof entry[3] !== "string" || !/^[01xz]{1,4096}$/.test(entry[3]) ||
        typeof entry[4] !== "boolean") return false;
  }
  if (snapshot.variables !== undefined &&
      (!Array.isArray(snapshot.variables) || snapshot.variables.length > 16384 ||
       !snapshot.variables.every(entry => validVariable(entry, names)))) return false;
  return snapshot.sha256 === vcsParameterDigest(harness, waveform, snapshot);
}

export async function readVcsBuildSources(filename: string, build: Awaited<ReturnType<typeof vcsBuildIdentity>>) {
  const info = await stat(filename);
  if (!info.isFile() || info.size > 8 * 1024 * 1024)
    throw Error("Invalid VCS build source manifest.");
  const data = JSON.parse(await readFile(filename, "utf8"));
  if (data?.format !== vcsBuildSourceFormat || data.version !== 1 || !Array.isArray(data.sources) ||
      !data.sources.length || data.sources.length > 16384)
    throw Error("Invalid VCS build source manifest.");
  if (data.programHash !== build.programHash || JSON.stringify(data.buildLibraries) !== JSON.stringify(build.buildLibraries))
    throw Error("The VCS build source manifest belongs to a different executable or build library set.");
  const sources = new Map<string, string>();
  for (const entry of data.sources) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" ||
        !isAbsolute(entry[0]) || /[\r\n\0]/.test(entry[0]) ||
        typeof entry[1] !== "string" || !sha256.test(entry[1]) || sources.has(resolve(entry[0])))
      throw Error("Invalid VCS build source fingerprint.");
    sources.set(resolve(entry[0]), entry[1]);
  }
  return sources;
}
