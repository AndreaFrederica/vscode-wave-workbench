// SPDX-License-Identifier: MPL-2.0

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createRequire } from "node:module";
import {
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

async function sha256(filename) {
  if (!(await stat(filename)).isFile())
    throw Error("Expected a regular file: " + filename);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

async function fingerprint(filename) {
  try {
    const info = await stat(filename, { bigint: true });
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
      ":",
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

async function readBuildTemplate(filename) {
  const base = path.dirname(path.resolve(filename));
  const build = JSON.parse(await readFile(filename, "utf8"));
  if (build.schemaVersion !== 1 || build.format !== "wave-workbench-build")
    throw Error("Expected a Wave Workbench build manifest.");
  const absolute = (file) => path.resolve(base, file);
  return {
    ...build,
    roots: build.roots.map(absolute),
    include_dirs: build.include_dirs.map(absolute),
    files: build.files.map((file) => ({ ...file, path: absolute(file.path) })),
    vcs_pli: build.vcs_pli?.map(({ table, library, ...entry }) => ({
      ...entry,
      table: { ...table, path: absolute(table.path) },
      library: library && { ...library, path: absolute(library.path) },
    })),
    vcs_trace_library: build.vcs_trace_library && {
      ...build.vcs_trace_library,
      path: absolute(build.vcs_trace_library.path),
    },
    library_files: build.library_files?.map(absolute),
    library_maps: build.library_maps?.map(absolute),
    source_libraries: build.source_libraries?.map((entry) => ({
      ...entry,
      path: absolute(entry.path),
    })),
    compilation_units: build.compilation_units?.map((unit) =>
      unit.map(absolute),
    ),
    compilation_unit_options: build.compilation_unit_options?.map(
      (options) => ({
        ...options,
        include_dirs: options.include_dirs?.map(absolute),
      }),
    ),
  };
}

// VIDE parses the original HDL. Keep the probe executable, PLI libraries
// and run inputs as recorded, and remove only the generated helper package.
function originalVcsBuild(build, probes) {
  if (!probes) return build;
  const { originals, packageFile } = probes;
  const source = file => originals.get(file)?.path ?? file;
  const designFiles = names => names.filter(file => file !== packageFile).map(source);
  const units = build.compilation_units?.map(designFiles);
  return {
    ...build,
    roots: designFiles(build.roots),
    library_files: designFiles(build.library_files),
    source_libraries: build.source_libraries?.filter(file => file.path !== packageFile)
      .map(file => ({ ...file, path: source(file.path) })),
    compilation_units: units?.filter(unit => unit.length),
    compilation_unit_options: build.compilation_unit_options?.filter((_, i) => units[i].length),
    files: build.files.filter(file => file.path !== packageFile)
      .map(file => originals.get(file.path) ?? file),
  };
}

async function readVcsBuild(database, reference) {
  const require = createRequire(import.meta.url);
  const {
    discoverVcsRebuild,
    readSimulationFilelist,
    readVcsSourceInventory,
    simulationFilelistsCurrent,
    simulationInputFingerprint,
  } = require("../dist/vide-project-config.js");
  const rebuild = await discoverVcsRebuild(database);
  if (!rebuild) throw Error("No VCS rebuild metadata found in " + database);
  const profile = await readSimulationFilelist(
    rebuild.filelist,
    rebuild.workingDirectory,
    undefined,
    rebuild.rebuild,
  );
  const roots = profile.sources.map(({ path }) => path);
  const libraries = profile.libraryFiles.map(({ path }) => path);
  if (!roots.length && !libraries.length)
    throw Error("The VCS rebuild metadata contains no RTL sources.");
  const inventory = await readVcsSourceInventory(
    rebuild.filelist,
    rebuild.workingDirectory,
  );
  const canonical = (file) => realpath(file).catch(() => path.resolve(file));
  const compiled = new Set(await Promise.all(inventory.files.map(canonical)));
  const buildFiles = await Promise.all([...roots, ...libraries].map(canonical));
  const selected = new Set([
    ...buildFiles,
    ...compiled,
    ...(await Promise.all((profile.libraryMaps ?? []).map(canonical))),
  ]);
  const executable = path.dirname(rebuild.filelist).slice(0, -".daidir".length);
  const recordedSources = executable + ".wave-vcs-build.json";
  let compiledIdentity;
  const { readVcsBuildSources, vcsBuildIdentity, vcsProbeSources } = require("../dist/vcs-build-identity.js");
  let probes;
  // record-vcs-build fingerprints the inputs before compilation. A current
  // checkout alone cannot identify the files used to produce this simv.
  if (!reference && (await fingerprint(recordedSources))) {
    try {
      const identity = await vcsBuildIdentity(executable);
      const sources = await readVcsBuildSources(recordedSources, identity);
      probes = await vcsProbeSources(sources);
      reference = { files: Array.from(sources, ([path, sha256]) => ({ path, sha256 })) };
      compiledIdentity = identity;
    } catch (error) {
      console.warn(`Ignoring ${recordedSources}: ${error.message}`);
    }
  }
  const files = [];
  for (const file of reference?.files ?? []) {
    if (selected.has(await canonical(file.path))) files.push(file);
  }
  const hashed = new Set(
    await Promise.all(files.map(({ path }) => canonical(path))),
  );
  const filesComplete =
    !!reference &&
    reference.files_complete !== false &&
    !inventory.invalidEncoding?.length &&
    !reference.unsupported?.includes(
      "Header hashes unavailable from VCS rebuild metadata",
    ) &&
    buildFiles.every((file) => compiled.has(file)) &&
    [...selected].every((file) => hashed.has(file));
  const inputs = [
    ...profile.filelists,
    ...profile.sourceFingerprints,
    ...(inventory.inputs ?? (inventory.input ? [inventory.input] : [])),
    ...(await Promise.all(
      [...new Set([...inventory.files, ...files.map(({ path }) => path)])].map(
        simulationInputFingerprint,
      ),
    )),
  ];
  if (probes) {
    for (const file of [probes.packageFile, ...probes.originals.keys()]) {
      if (!selected.has(file)) throw Error("Missing VCS probe input in the compiled design: " + file);
    }
    inputs.push(await simulationInputFingerprint(probes.mapFile));
    for (const file of probes.originals.values())
      inputs.push(await simulationInputFingerprint(file.path));
  }
  async function recordPliFile(filename, limit) {
    inputs.push(await simulationInputFingerprint(filename));
    const attributes = await stat(filename).catch((error) => {
      if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
    });
    return {
      path: filename,
      ...(attributes?.isFile() && attributes.size <= limit
        ? { sha256: await sha256(filename) }
        : {}),
    };
  }
  const vcsPli = [];
  for (const entry of profile.vcsPli ?? []) {
    const table = await recordPliFile(entry.table, 1024 * 1024);
    const library =
      entry.library && (await recordPliFile(entry.library, 128 * 1024 * 1024));
    vcsPli.push({
      table,
      library,
      ...(table.sha256 && entry.calls ? { calls: entry.calls } : {}),
    });
  }
  const traceLibrary =
    profile.vcsTraceLibrary &&
    (await recordPliFile(profile.vcsTraceLibrary, 128 * 1024 * 1024));
  const debug = rebuild.rebuild.args.filter(arg => /^-debug_(access|region)(\+|$)/.test(arg));
  return {
    executable,
    parameterCapture: compiledIdentity && traceLibrary?.sha256 && filesComplete
      ? {
          buildLibraries: compiledIdentity.buildLibraries, directory: rebuild.workingDirectory,
          originals: probes?.originals,
          scalarPorts: debug.length === 1 && debug[0] === "-debug_access+all",
        }
      : undefined,
    build: originalVcsBuild({
      schemaVersion: 1,
      format: "wave-workbench-build",
      roots,
      include_dirs: profile.includeDirectories,
      defines: profile.defines,
      top_modules: profile.topModules,
      parameter_overrides: profile.parameterOverrides,
      default_timescale: profile.defaultTimescale,
      library_files: libraries,
      library_maps: profile.libraryMaps,
      source_libraries: profile.sourceLibraries,
      compilation_units: profile.compilationUnits,
      compilation_unit_options: profile.compilationUnitOptions,
      files,
      files_complete: filesComplete,
      vcs_pli: vcsPli.length ? vcsPli : undefined,
      vcs_trace_library: traceLibrary,
      unsupported: profile.unsupported,
    }, probes),
    assertCurrent: async () => {
      if (!(await simulationFilelistsCurrent(inputs)))
        throw Error("The VCS rebuild inputs changed during the simulation.");
      if (probes && await sha256(probes.mapFile) !== probes.mapSha256)
        throw Error("The VCS probe map changed during the simulation.");
      if (compiledIdentity) {
        const current = await vcsBuildIdentity(executable);
        if (current.programHash !== compiledIdentity.programHash ||
            JSON.stringify(current.buildLibraries) !== JSON.stringify(compiledIdentity.buildLibraries))
          throw Error("The VCS executable or build libraries changed during the simulation.");
      }
    },
  };
}

async function runSimulator(executable, args, cwd, capture) {
  const directory = capture && await mkdtemp(path.join(tmpdir(), "wave-vpi-"));
  const filename = directory && path.join(directory, "parameters.jsonl");
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd, stdio: "inherit",
        env: filename ? { ...process.env, WAVE_WORKBENCH_VPI_PARAMETERS: filename } : process.env,
      });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) resolve();
        else reject(Error("Simulator exited with " + (signal ?? code)));
      });
    });
    if (!filename || !(await fingerprint(filename))) return;
    const info = await stat(filename);
    if (!info.isFile() || info.size > 5 * 1024 * 1024) return;
    const lines = (await readFile(filename, "utf8")).trimEnd().split("\n");
    // Each terminator closes a complete hierarchy walk. An older probe
    // emits parameters only. A capped variable walk must not hide them.
    const end = lines.indexOf("[]");
    if (end < 0) return;
    const variableEnd = lines.indexOf("[]", end + 1);
    function sourcePath(file) {
      const compiled = path.resolve(capture.directory, file);
      return capture.originals?.get(compiled)?.path ?? compiled;
    }
    function declaration(line, length) {
      const entry = JSON.parse(line);
      if (!Array.isArray(entry) || (entry.length !== length && !(length === 7 && entry.length === 8)))
        throw Error("Invalid VPI declaration.");
      entry[1] = sourcePath(entry[1]);
      if (entry.length === 8) {
        if (capture.scalarPorts) {
          for (const port of entry[7]) port[2] = sourcePath(port[2]);
        } else entry.pop();
      }
      return entry;
    }
    try {
      const entries = lines.slice(0, end).map(line => {
        const entry = declaration(line, 5);
        entry[3] = entry[3].toLowerCase();
        return entry;
      });
      const variables = variableEnd > end + 1
        ? lines.slice(end + 1, variableEnd).map(line => declaration(line, 7))
        : undefined;
      if (entries.length || variables) return { entries, variables, buildLibraries: capture.buildLibraries };
    } catch {
      console.warn("Skipping malformed VCS instance parameter data.");
    }
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

async function main() {
  const separator = process.argv.indexOf("--", 2);
  const command = separator === -1 ? [] : process.argv.slice(separator + 1);
  const { values } = parseArgs({
    args: process.argv.slice(2, separator === -1 ? undefined : separator),
    options: {
      manifest: { type: "string" },
      "vcs-kdb": { type: "string" },
      waveform: { type: "string" },
      input: { type: "string", multiple: true },
    },
  });
  if (
    (!values.manifest && !values["vcs-kdb"]) ||
    !values.waveform ||
    !command.length
  )
    throw Error(
      "Usage: node scripts/record-trace-run.mjs [--manifest BUILD.json] [--vcs-kdb SIMV.daidir] --waveform OUTPUT [--input STIMULUS] -- SIMULATOR [ARG ...]",
    );

  const cwd = process.cwd();
  const filename = path.resolve(values.waveform) + ".wave-build.json";
  const reference =
    values.manifest && (await readBuildTemplate(values.manifest));
  const vcs =
    values["vcs-kdb"] && (await readVcsBuild(values["vcs-kdb"], reference));

  const files = await Promise.all(
    [
      ...new Set((values.input ?? []).map((file) => path.resolve(cwd, file))),
    ].map(async (file) => ({ path: file, sha256: await sha256(file) })),
  );
  const previous = await fingerprint(values.waveform);
  const [executable, ...args] = command;
  // A wrapper or a different binary can still record a waveform, but cannot
  // attest that this particular elaborated VCS executable produced it.
  const harnessPath = path.resolve(cwd, executable);
  const harness =
    vcs && (path.isAbsolute(executable) || executable.includes(path.sep))
      ? await realpath(harnessPath).catch(() => undefined)
      : undefined;
  const expectedHarness =
    vcs && (await realpath(vcs.executable).catch(() => undefined));
  const harnessSha256 =
    harness && harness === expectedHarness ? await sha256(harness) : undefined;
  const parameters = await runSimulator(executable, args, cwd, harnessSha256 && vcs?.parameterCapture);
  const current = await fingerprint(values.waveform);
  if (!current || current === previous)
    throw Error("Simulator did not produce a fresh waveform.");
  for (const file of files)
    if ((await sha256(file.path)) !== file.sha256)
      throw Error("Stimulus changed during the simulation: " + file.path);
  const waveformSha256 = await sha256(values.waveform);
  if ((await fingerprint(values.waveform)) !== current)
    throw Error("Waveform changed during verification.");

  await vcs?.assertCurrent();
  if (
    harnessSha256 &&
    ((await realpath(harnessPath)) !== harness ||
      (await sha256(harness)) !== harnessSha256)
  )
    throw Error("The VCS executable changed during the simulation.");
  const manifest = {
    ...(vcs?.build ?? reference),
    ...(vcs ? { harnessSha256 } : {}),
    waveformSha256,
    runtime: {
      workingDirectory: cwd,
      plusargs: args.filter((arg) => arg.startsWith("+")),
      files,
    },
  };
  if (parameters) {
    const { vcsParameterDigest, validVcsParameters } = createRequire(import.meta.url)("../dist/vcs-build-identity.js");
    for (const variables of parameters.variables ? [parameters.variables, undefined] : [undefined]) {
      const inventory = { ...parameters, variables };
      const sha256 = vcsParameterDigest(harnessSha256, waveformSha256, inventory);
      const snapshot = { ...inventory, sha256 };
      if (!validVcsParameters(snapshot, harnessSha256, waveformSha256)) continue;
      manifest.runtime.vcsParameters = snapshot;
      if (Buffer.byteLength(JSON.stringify(manifest, null, 2)) < 8 * 1024 * 1024) break;
      delete manifest.runtime.vcsParameters;
    }
    if (!manifest.runtime.vcsParameters)
      console.warn("The VCS instance parameter inventory was ambiguous or exceeded the manifest budget.");
  }
  const temporary = await mkdtemp(
    path.join(path.dirname(filename), ".wave-run-"),
  );
  try {
    const staged = path.join(temporary, "manifest.json");
    await writeFile(staged, JSON.stringify(manifest, null, 2) + "\n", {
      mode: 0o600,
    });
    await rename(staged, filename);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
