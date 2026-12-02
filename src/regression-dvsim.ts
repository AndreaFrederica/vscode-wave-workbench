// SPDX-License-Identifier: MPL-2.0

import { mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, resolve } from "node:path";
import type { Dirent } from "node:fs";
import { sourceWithin } from "./regression-source-changes";
import { saveWaveProject } from "./project";
import { femtosecondsPerTick } from "./wave-compare";
import type { VerificationBackend } from "./verification-events";
import type { RegressionReferenceIssue } from "./verification-regression";
import { parseComparisonOptions, saveComparisonProject, type ComparisonOptions } from "./wave-compare-project";
import { readDvsimVcsBuild, readDvsimVcsInvocation } from "./dvsim-vcs-build";

const statuses = ["passed", "failed", "killed", "running"] as const;
const waveformFormats = [".fsdb", ".fst", ".vcd"];

export async function vcsCoverageModel(database: string) {
  return !!(await optional(stat(resolve(database, "snps/coverage/db/design"))))?.isDirectory();
}

async function optional<T>(pending: Promise<T>) {
  try {
    return await pending;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function scanDvsimRuns(
  root: string,
  operation: AbortSignal,
  rerunWaves?: "fsdb",
  referenceOnly = false,
  rebuildVcs = false,
) {
  const evidence = new Map<string, { status: typeof statuses[number]; seed?: string }>();
  for (const status of statuses) {
    const entries = await optional(readdir(resolve(root, status), { withFileTypes: true }));
    for (const entry of entries ?? []) {
      operation.throwIfAborted();
      if (!entry.isSymbolicLink()) continue;
      const target = await optional(realpath(resolve(root, status, entry.name)));
      if (!target || !sourceWithin(root, target)) continue;
      const seed = /\.(\d+)$/.exec(entry.name)?.[1];
      const previous = evidence.get(target);
      if (previous && (previous.status !== status || previous.seed !== seed))
        throw Error("Conflicting DVsim status links for " + target);
      evidence.set(target, { status, seed });
    }
  }

  const runs = [];
  const invocations = new Map<string, ReturnType<typeof readDvsimVcsInvocation>>();
  const readInvocation = (program: string) => {
    const pending = invocations.get(program) ?? readDvsimVcsInvocation(program);
    invocations.set(program, pending);
    return pending;
  };
  const cases = await readdir(root, { withFileTypes: true });
  for (const test of cases.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!test.isDirectory() || !/^\d+\..+/.test(test.name)) continue;
    const casePath = resolve(root, test.name);
    const versions = await readdir(casePath, { withFileTypes: true });
    for (const version of versions.sort((a, b) => a.name.localeCompare(b.name))) {
      operation.throwIfAborted();
      if (!version.isDirectory() || !/^(latest|\d{8}_\d{6})$/.test(version.name)) continue;
      const path = resolve(casePath, version.name);
      const log = resolve(path, "run.log");
      const logInfo = await optional(stat(log));
      if (!logInfo?.isFile()) continue;
      const indexed = evidence.get(path);
      if (referenceOnly && indexed?.status !== "passed") continue;
      const file = await open(log, "r");
      let logStart: string;
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(65536), 0, 65536, 0);
        logStart = buffer.toString("utf8", 0, bytesRead);
      } finally {
        await file.close();
      }
      const logSeeds = new Set(Array.from(logStart.matchAll(/\+ntb_random_seed=(\d+)\b/g), match => match[1]));
      const seed = indexed?.seed ?? (logSeeds.size === 1 ? [...logSeeds][0] : undefined);
      const entries = await readdir(path, { withFileTypes: true });
      const waveforms = waveformFormats.map(format => entries.filter(entry =>
        entry.isFile() && extname(entry.name).toLowerCase() === format,
      )).find(entries => entries.length) ?? [];
      const issues = [];
      if (seed === undefined) issues.push("missingSeed");
      if (seed !== undefined && logSeeds.size && (logSeeds.size !== 1 || !logSeeds.has(seed))) issues.push("seedMismatch");
      if (waveforms.length !== 1) issues.push(waveforms.length ? "ambiguousWaveforms" : "missingWaveform");
      const replay = seed !== undefined && indexed?.status !== "running" &&
        !issues.includes("seedMismatch")
        ? await readDvsimVcsRecipe(root, path, logStart, logInfo.mtimeMs, seed, entries, readInvocation, rerunWaves, rebuildVcs)
        : undefined;
      if (replay?.rerun?.dvsimBuildNewerThanLog) issues.push("buildNewerThanLog");
      const rebuildUnavailable = rebuildVcs && !replay?.rerun;
      if (rebuildUnavailable) issues.push("rebuildUnavailable");
      runs.push({
        name: test.name + "/" + version.name,
        test: test.name.replace(/^\d+\./, ""),
        status: indexed?.status ?? (version.name === "latest" ? "unknown" : "archived"),
        seed: seed ?? "unknown",
        events: log,
        waveform: waveforms.length === 1 ? resolve(path, waveforms[0].name) : undefined,
        issues,
        rebuildUnavailable: rebuildUnavailable || undefined,
        ...replay,
      });
      if (runs.length > 200) throw Error("Select a DVsim configuration with up to 200 runs.");
    }
  }
  return runs;
}

type DvsimRun = Awaited<ReturnType<typeof scanDvsimRuns>>[number];

export async function importDvsimRegression(
  directory: string,
  output: string,
  options: {
    reference?: string; referenceDirectory?: string; referenceSourceRoot?: string;
    sourceRoot?: string; filelist?: string; referenceFilelist?: string;
    scale?: string; rerunWaves?: "fsdb"; rebuildVcs?: boolean; comparison?: ComparisonOptions;
  },
  operation: AbortSignal,
  createBackend: VerificationBackend,
) {
  if (options.scale !== undefined) femtosecondsPerTick(options.scale);
  if (options.reference && options.referenceDirectory) throw Error("Select one DVsim reference source.");
  if (options.comparison && !options.reference && !options.referenceDirectory)
    throw Error("Select a reference for the comparison rules.");
  if (options.referenceFilelist && !options.referenceDirectory)
    throw Error("Select a reference DVsim directory for the reference filelist.");
  for (const filelist of [options.filelist, options.referenceFilelist])
    if (filelist && !(await stat(filelist)).isFile()) throw Error("Select a simulator filelist.");
  const root = await realpath(directory);
  const referenceRoot = options.referenceDirectory && await realpath(options.referenceDirectory);
  if (root === referenceRoot) throw Error("Select distinct candidate and reference DVsim directories.");
  const [runs, references] = await Promise.all([
    scanDvsimRuns(root, operation, options.rerunWaves, false, options.rebuildVcs),
    referenceRoot ? scanDvsimRuns(referenceRoot, operation, undefined, true) : [],
  ]);
  if (!runs.length) throw Error("No DVsim run logs were found in " + root);
  const referenceRuns = new Map<string, DvsimRun[]>();
  const runKey = (run: DvsimRun) => JSON.stringify([run.test, run.seed]);
  for (const run of references) {
    if (run.seed === "unknown" || run.issues.includes("seedMismatch")) continue;
    const key = runKey(run);
    const matches = referenceRuns.get(key) ?? [];
    matches.push(run);
    referenceRuns.set(key, matches);
  }

  operation.throwIfAborted();
  const destination = await mkdtemp(resolve(output, "dvsim-"));
  try {
    const referenceProjects = new Map<string, string | undefined>();
    const saveRunProject = async (run: DvsimRun, name: string, filelist?: string) => {
      if (!run.waveform) return;
      const view = await readRegressionWaveView(run.waveform, createBackend, operation);
      if (!view) return;
      const filename = resolve(destination, name);
      const kdb = run.originalKdb;
      await saveWaveProject(filename, run.waveform, view, kdb, undefined, undefined,
        filelist ? { filelist, workingDirectory: dirname(filelist) } : undefined);
      return filename;
    };
    const imported = [];
    for (const [index, run] of runs.entries()) {
      operation.throwIfAborted();
      const { waveform, issues, ...entry } = run;
      const project = await saveRunProject(run, `run-${index + 1}.waveproj`, options.filelist);
      if (waveform && !project) issues.push("unavailableWaveformView");
      let reference = options.reference;
      let referenceRun: string | undefined;
      let referenceIssue: RegressionReferenceIssue | undefined;
      if (referenceRoot && run.status !== "running") {
        const matches = run.issues.includes("seedMismatch") ? [] : referenceRuns.get(runKey(run)) ?? [];
        if (matches.length === 1) {
          const match = matches[0];
          referenceRun = match.name;
          if (!referenceProjects.has(match.name))
            referenceProjects.set(match.name, await saveRunProject(match,
              `reference-${referenceProjects.size + 1}.waveproj`, options.referenceFilelist));
          reference = referenceProjects.get(match.name);
          if (!reference) referenceIssue = "unavailableReferenceWaveform";
        } else referenceIssue = matches.length ? "ambiguousReferenceRun" : "missingReferenceRun";
      }
      if (referenceIssue) issues.push(referenceIssue);
      const comparisonOptions = reference ? options.comparison : undefined;
      let comparison: string | undefined;
      if (project && reference && comparisonOptions) {
        comparison = resolve(destination, `comparison-${index + 1}.waveproj`);
        await saveComparisonProject(comparison, { reference, candidate: project, ...comparisonOptions });
      }
      imported.push({ ...entry, project, issues, waveform, referenceRun, referenceIssue, reference, comparison, comparisonOptions });
    }
    operation.throwIfAborted();
    const manifest = resolve(destination, "regression.json");
    await writeFile(manifest, JSON.stringify({
      version: 1, reference: options.reference,
      runs: imported.map(({ issues, waveform, originalKdb, ...run }) => ({
        ...run, scale: options.scale, traceFilelist: options.filelist,
        referenceTraceFilelist: options.referenceFilelist,
        sourceRoot: options.sourceRoot ?? (options.filelist && dirname(options.filelist)),
        referenceSourceRoot: options.referenceSourceRoot ?? (options.referenceFilelist && dirname(options.referenceFilelist)),
      })),
    }, null, 2) + "\n", { flag: "wx", mode: 0o600, signal: operation });
    return { directory: root, configuration: basename(root), referenceDirectory: referenceRoot, manifest, runs: imported };
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

async function readDvsimVcsRecipe(
  root: string, directory: string, logStart: string, logModified: number,
  seed: string, entries: readonly Dirent[], readInvocation: typeof readDvsimVcsInvocation,
  rerunWaves?: "fsdb", rebuildVcs = false,
) {
  const launches = [...logStart.matchAll(/^cd ([\w./+-]+) && ([\w./+-]+\/simv) ([\w ./+:,=\t-]+)\r?$/gm)];
  if (launches.length !== 1) return;
  const [, oldDirectory, executable, argumentsText] = launches[0];
  if (!isAbsolute(oldDirectory) || !sourceWithin(root, oldDirectory) ||
      dirname(oldDirectory) !== dirname(directory) ||
      !isAbsolute(executable) || !sourceWithin(root, executable)) return;
  const args = argumentsText.trim().split(/\s+/);
  const seeds = args.filter(arg => arg.startsWith("+ntb_random_seed="));
  if (seeds.length !== 1 || seeds[0] !== "+ntb_random_seed=" + seed) return;
  const program = await optional(realpath(executable));
  if (program && !sourceWithin(root, program)) return;
  const build = program ? await optional(stat(program)) : undefined;
  const invocation = await readInvocation(executable);
  const dvsimBuildNewerThanLog = !!build && build.mtimeMs > logModified;
  const source = {
    sourceWorkingDirectory: invocation && invocation.modified <= logModified && !dvsimBuildNewerThanLog
      ? invocation.cwd : undefined,
    rerun: undefined,
  };
  if (!rebuildVcs && !build?.isFile()) return source;
  const environment = resolve(directory, "env_vars");
  const info = await optional(stat(environment));
  if (!info?.isFile() || info.size > 1024 * 1024) return source;
  const contents = await readFile(environment, "utf8");
  const env = Object.fromEntries(Array.from(contents.matchAll(
    /^(SIMULATOR|WAVES|GUI|GUI_DEBUG|TB_TOP|dv_root)=([\w./+-]+)\r?$/gm,
  ), ([, name, value]) => [name, value]));
  const script = args.indexOf("-do");
  if (env.SIMULATOR !== "vcs" || env.GUI !== "0" || env.GUI_DEBUG !== "0" ||
      (env.WAVES !== "none" && env.WAVES !== "fsdb") ||
      !env.TB_TOP || !env.dv_root || !isAbsolute(env.dv_root) ||
      script < 0 || args[script + 1] !== resolve(env.dv_root, "tools/sim.tcl")) return source;
  const inputs = entries.filter(entry => entry.isFile() && /\.(?:vmem|elf|logs\.txt|rodata\.txt)$/.test(entry.name))
    .map(entry => resolve(directory, entry.name));
  if (inputs.length > 200 || (args.some(arg => arg.startsWith("+sw_images=")) && !inputs.length)) return source;
  env.WAVES = rerunWaves ?? env.WAVES;
  const kdb = program && build?.isFile() && env.WAVES === "fsdb" ? await findVcsKdb(program) : undefined;
  const rebuild = rebuildVcs && invocation ? await readDvsimVcsBuild(invocation) : undefined;
  const originalKdb = !dvsimBuildNewerThanLog ? kdb : undefined;
  if (rebuildVcs && !rebuild) return { ...source, build: program, inputs, originalKdb };
  const coverageDirectory = args.indexOf("-cm_dir");
  if (coverageDirectory >= 0) {
    const value = args[coverageDirectory + 1];
    if (!value || /^[-+]/.test(value) || args.lastIndexOf("-cm_dir") !== coverageDirectory)
      return { ...source, build: program, inputs, originalKdb };
    if (rebuild) args[coverageDirectory + 1] = "${output}/build/simv.vdb";
  }
  let dvsimCoverage;
  if (!rebuild && (coverageDirectory >= 0 || args.includes("-cm") ||
      invocation?.args.includes("-cm") || invocation?.args.includes("-cm_dir"))) {
    const candidates = [];
    const compiledDirectory = invocation?.args.indexOf("-cm_dir") ?? -1;
    if (invocation && compiledDirectory >= 0 && invocation.args[compiledDirectory + 1])
      candidates.push(resolve(invocation.cwd, invocation.args[compiledDirectory + 1]));
    candidates.push(executable + ".vdb");
    if (coverageDirectory >= 0)
      candidates.push(resolve(directory, args[coverageDirectory + 1]));
    for (const candidate of new Set(candidates)) {
      if (await vcsCoverageModel(candidate)) {
        dvsimCoverage = { model: candidate };
        break;
      }
    }
    dvsimCoverage ??= {};
  }
  return {
    ...source, build: program, inputs, originalKdb,
    rerun: {
      ...rebuild,
      run: { program: rebuild ? "${output}/build/simv" : program, args, env }, stageInputs: true,
      dvsimCoverage,
      ...(env.WAVES === "fsdb" ? { waveform: "waves.fsdb", waveformView: "auto", kdb: rebuild ? undefined : kdb } : { logOnly: true }),
      dvsimBuildNewerThanLog,
    },
  };
}

export async function findVcsKdb(program: string) {
  const database = program + ".daidir";
  if ((await optional(stat(resolve(database, "simv.kdb"))))?.isFile() ||
      (await optional(stat(resolve(database, "kdb.elab++"))))?.isDirectory())
    return database;
}

export async function readRegressionWaveView(waveform: string, createBackend: VerificationBackend, operation: AbortSignal):
  Promise<import("./shared/protocol").WaveState | undefined> {
  try {
    const backend = createBackend(waveform);
    const dispose = () => backend.dispose();
    operation.addEventListener("abort", dispose, { once: true });
    try {
      operation.throwIfAborted();
      const metadata = await backend.request("open", { path: waveform });
      const start = Number(metadata.start);
      const end = Number(metadata.end);
      if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end)
        return {
          start, end, chosen: [], cursorA: start, cursorB: null, markers: [],
          radix: "hex", displayScale: null, displayFactor: 1,
          groupOrder: [], activeGroup: "", collapsedGroups: [], expandedBuses: [],
          signalFilter: "", virtualDefinitions: [],
        };
    } finally {
      operation.removeEventListener("abort", dispose);
      dispose();
    }
  } catch {
    operation.throwIfAborted();
  }
}

export async function importDvsimRegressionTool(
  workspace: string, args: Record<string, unknown>, operation: AbortSignal,
  createBackend: VerificationBackend,
) {
  const path = (value: unknown, label: string) => {
    if (typeof value !== "string" || !value || value.includes("\0"))
      throw Error("Specify " + label + ".");
    return resolve(workspace, value);
  };
  const optionalPath = (value: unknown, label: string) => value === undefined ? undefined : path(value, label);
  const scale = typeof args.scale === "string" ? args.scale : undefined;
  if (args.scale !== undefined && scale === undefined) throw Error("Specify a timescale as text.");
  const rerunWaves = args.rerunWaves === "fsdb" ? "fsdb" : undefined;
  if (args.rerunWaves !== undefined && rerunWaves === undefined)
    throw Error("The DVsim rerun waveform format must be fsdb.");
  if (args.rebuildVcs !== undefined && typeof args.rebuildVcs !== "boolean")
    throw Error("Specify rebuildVcs as a boolean.");
  if (args.comparison !== undefined &&
      (!args.comparison || typeof args.comparison !== "object" || Array.isArray(args.comparison)))
    throw Error("Specify comparison rules as an object.");
  return importDvsimRegression(path(args.path, "a DVsim configuration directory"),
    path(args.output, "an output directory"), {
      reference: optionalPath(args.reference, "a reference waveform project"),
      referenceDirectory: optionalPath(args.referenceDirectory, "a reference DVsim configuration directory"),
      referenceSourceRoot: optionalPath(args.referenceSourceRoot, "a reference source root"),
      filelist: optionalPath(args.filelist, "a candidate simulator filelist"),
      referenceFilelist: optionalPath(args.referenceFilelist, "a reference simulator filelist"),
      comparison: args.comparison === undefined
        ? undefined
        : parseComparisonOptions(args.comparison as Record<string, unknown>),
      sourceRoot: optionalPath(args.sourceRoot, "a source root"), scale, rerunWaves, rebuildVcs: args.rebuildVcs === true,
    }, operation, createBackend);
}
