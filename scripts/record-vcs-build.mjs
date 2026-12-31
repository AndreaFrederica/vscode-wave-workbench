// SPDX-License-Identifier: MPL-2.0

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";

const require = createRequire(import.meta.url);
const { vcsBuildIdentity, vcsBuildSourceFormat } = require("../dist/vcs-build-identity.js");
const { waveformHash } = require("../dist/rtl-execution.js");
const { filelistArguments, readVcsSourceInventory } = require("../dist/vide-project-config.js");

async function identity(filename) {
  const info = await stat(filename, { bigint: true }).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return;
  if (!info.isFile()) throw Error("Expected a regular file: " + filename);
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

function compile(compiler, args, executable) {
  return new Promise((resolve, reject) => {
    const child = spawn(compiler, [...args, "-o", executable], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      code === 0 ? resolve() : reject(Error("VCS compilation exited with " + (signal ?? code))));
  });
}

async function readInventoryWithSources(executable, extraSources) {
  const database = executable + ".daidir";
  const rebuild = (await stat(path.join(database, "vcs_rebuild")).catch(() => undefined))
    ? "vcs_rebuild" : "vcsmx_rebuild";
  const inventory = await readVcsSourceInventory(path.join(database, rebuild), process.cwd());
  if ((!inventory.input?.fingerprint || !inventory.files.length) && !extraSources.length)
    throw Error("VCS did not emit a usable HDL source inventory for " + executable + ". Use a build with source debug metadata.");
  return {
    fingerprint: inventory.input?.fingerprint
      ? JSON.stringify(inventory.inputs ?? [inventory.input])
      : undefined,
    files: [...new Set([...inventory.files, ...extraSources])].sort(),
  };
}

async function directCompilerSources(args, directory, visited = new Set()) {
  const files = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if ((argument === "-f" || argument === "-F") && args[index + 1]) {
      const list = path.resolve(directory, args[++index]);
      if (visited.has(list)) continue;
      visited.add(list);
      const nested = filelistArguments(await readFile(list, "utf8"));
      files.push(...await directCompilerSources(nested, path.dirname(list), visited));
      continue;
    }
    if (argument.startsWith("-") || !/\.(?:c|cc|cpp|cxx|h|hh|hpp|vhd|vhdl)$/i.test(argument)) continue;
    const filename = path.resolve(directory, argument);
    const info = await stat(filename, { bigint: true }).catch(error => {
      if (error.code === "ENOENT" || error.code === "EACCES") return;
      throw error;
    });
    if (info?.isFile()) files.push(filename);
  }
  return [...new Set(files)].sort();
}

async function discoverSources(compiler, args, directory) {
  const staged = await mkdtemp(path.join(directory, ".wave-vcs-discovery-"));
  try {
    const executable = path.join(staged, "simv");
    const buildArgs = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (arg === "-l" || arg === "-Mdir") {
        index++;
      } else if (!arg.startsWith("-Mdir=")) {
        buildArgs.push(arg);
      }
    }
    buildArgs.push("-Mdir=" + path.join(staged, "csrc"));
    await compile(compiler, buildArgs, executable);
    const extraSources = await directCompilerSources(args, directory);
    return (await readInventoryWithSources(executable, extraSources)).files;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

async function main() {
  const separator = process.argv.indexOf("--", 2);
  const argv = separator === -1 ? [] : process.argv.slice(separator + 1);
  const { values } = parseArgs({
    args: process.argv.slice(2, separator === -1 ? undefined : separator),
    options: {
      executable: { type: "string" },
      source: { type: "string", multiple: true },
      "discover-sources": { type: "boolean" },
    },
  });
  const discover = values["discover-sources"];
  if (!values.executable || (!values.source?.length && !discover) || !argv.length || argv.includes("-o"))
    throw Error("Usage: node scripts/record-vcs-build.mjs --executable SIMV [--discover-sources] [--source HDL_FILE ...] -- vcs [ARGS excluding -o]");
  const [compiler, ...args] = argv;
  if (discover && args.includes("-R"))
    throw Error("Source discovery requires a compile-only VCS command. Run the recorded executable separately.");
  const executable = path.resolve(values.executable);
  const discovered = discover ? await discoverSources(compiler, args, path.dirname(executable)) : [];
  const files = [...new Set([...discovered, ...(values.source ?? []).map(file => path.resolve(file))])];
  // Pin the generated map alongside the HDL before VCS runs. A map added
  // after compilation cannot establish which RTL produced this executable.
  const probePackage = files.find(file => path.basename(file) === "wave_workbench_probe.sv");
  if (probePackage) {
    const probes = path.join(path.dirname(probePackage), "execution-probes.json");
    if (!files.includes(probes) && await identity(probes)) files.push(probes);
  }
  if (files.length > 16384 || files.some(file => /[\r\n\0]/.test(file)))
    throw Error("Invalid VCS build source list.");
  if (files.includes(executable)) throw Error("VCS output must differ from every input source.");
  const inputs = [];
  for (const file of files) {
    const before = await identity(file);
    const digest = await waveformHash(file);
    if (await identity(file) !== before) throw Error("VCS source changed while hashing: " + file);
    inputs.push({ file, before, digest });
  }

  const previous = await identity(executable);
  const previousInventory = discover
    ? await readVcsSourceInventory(path.join(executable + ".daidir",
      (await stat(path.join(executable + ".daidir", "vcs_rebuild")).catch(() => undefined))
        ? "vcs_rebuild" : "vcsmx_rebuild"), process.cwd())
      .then(inventory => inventory.input?.fingerprint && inventory.files.length
        ? JSON.stringify(inventory.inputs ?? [inventory.input])
        : undefined)
    : undefined;
  await compile(compiler, args, executable);
  const compiled = await identity(executable);
  if (!compiled || compiled === previous) throw Error("VCS did not generate a fresh executable.");
  const { programHash, buildLibraries } = await vcsBuildIdentity(executable);
  if (await identity(executable) !== compiled) throw Error("The VCS executable changed after compilation.");
  if (discover) {
    const extraSources = await directCompilerSources(args, path.dirname(executable));
    const inventory = await readInventoryWithSources(executable, extraSources);
    if (inventory.fingerprint && previousInventory && inventory.fingerprint === previousInventory)
      throw Error("VCS did not refresh its HDL inventory during the recorded build.");
    if (JSON.stringify(inventory.files) !== JSON.stringify(discovered))
      throw Error("The VCS HDL inventory changed between source discovery and recorded compilation.");
  }
  for (const { file, before, digest } of inputs) {
    if (await identity(file) !== before || await waveformHash(file) !== digest)
      throw Error("VCS source changed during compilation: " + file);
  }

  const manifest = {
    format: vcsBuildSourceFormat,
    version: 1,
    programHash,
    buildLibraries,
    ...(probePackage && { workingDirectory: process.cwd() }),
    sources: inputs.map(({ file, digest }) => [file, digest]),
  };
  const filename = executable + ".wave-vcs-build.json";
  const staged = await mkdtemp(path.join(path.dirname(executable), ".wave-vcs-build-"));
  try {
    const file = path.join(staged, "manifest.json");
    await writeFile(file, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await rename(file, filename);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  process.stdout.write(filename + "\n");
}

main().catch(error => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
