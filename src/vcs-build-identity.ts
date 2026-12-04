// SPDX-License-Identifier: MPL-2.0

import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { waveformHash } from "./rtl-execution";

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
