// SPDX-License-Identifier: MPL-2.0

import { spawn } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, resolve } from "node:path";
import { isFsdb, isWaveform } from "./backend-selection";
import { assertFsdbRecordingIdentity, inspectFsdbRecording, isVirtualFsdb } from "./fsdb-recording";
import { readWaveProject, saveWaveProject } from "./project";
import { fsdbContentHash } from "./rtl-execution";
import { sourceWithin } from "./regression-source-changes";
import {
  failureTime,
  readRegressionManifest,
  regressionGroupRepresentatives,
  resolveRegressionSource,
  triageVerificationRegression,
  type Group,
  type Triage,
} from "./verification-regression";
import { readVerificationEvents, type VerificationBackend, type VerificationEvent } from "./verification-events";
import { matchRegressionAssertion, readRerunAssertion } from "./regression-assertion";
import { readAssertionClock, sampleAssertionExpressions } from "./assertion-wave-evidence";
import { femtosecondsPerTick } from "./wave-compare";
import { readComparisonProject, saveComparisonProject } from "./wave-compare-project";
import { readRegressionWaveView, findVcsKdb, vcsCoverageModel } from "./regression-dvsim";
import { stageDvsimVcsFilelists, type DvsimVcsFilelist } from "./dvsim-vcs-build";
import { readRdaBuildResult, readRdaRecipe, readRdaRunResult } from "./regression-rda";
import { collectVerdiAssertionAnalysis } from "./regression-verdi-assertion";

type Command = { program: string; args: string[]; env?: Record<string, string> };

function readCommand(value: unknown): Command {
  const command = value as { program?: unknown; args?: unknown; env?: unknown } | null;
  const text = (input: unknown): input is string => typeof input === "string" && !input.includes("\0");
  if (!text(command?.program) || !command.program ||
    (command.args !== undefined &&
      (!Array.isArray(command.args) || command.args.length > 512 || !command.args.every(text))))
    throw Error("Specify a program and arguments for the regression command.");
  const { env } = command;
  if (env !== undefined &&
    (!env || typeof env !== "object" || Array.isArray(env) ||
      Object.entries(env).some(([name, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !text(value))))
    throw Error("Specify environment variables as string values.");
  return { program: command.program, args: (command.args ?? []) as string[],
    env: env as Record<string, string> | undefined };
}

async function runCommand(command: Command, cwd: string, logfile: string, operation: AbortSignal, stderrFile?: string) {
  operation.throwIfAborted();
  const log = await open(logfile, "wx", 0o600);
  let stderr: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (stderrFile) stderr = await open(stderrFile, "wx", 0o600);
    operation.throwIfAborted();
    return await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>(finish => {
      const processGroup = process.platform !== "win32";
      const child = spawn(command.program, command.args, {
        cwd, detached: processGroup, windowsHide: true, stdio: ["ignore", log.fd, stderr?.fd ?? log.fd],
        env: { ...process.env, ...command.env },
      });
      let error: string | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = (signal: NodeJS.Signals) => {
        if (!child.pid) return;
        try {
          if (processGroup) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== "ESRCH")
            error ??= String(failure);
        }
      };
      const cancel = () => {
        stop("SIGTERM");
        killTimer = setTimeout(() => stop("SIGKILL"), 1000);
      };
      operation.addEventListener("abort", cancel, { once: true });
      child.on("error", cause => { error = String(cause); });
      child.once("close", (code, signal) => {
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
          stop("SIGKILL");
        }
        operation.removeEventListener("abort", cancel);
        finish({ code, signal, error });
      });
      if (operation.aborted) cancel();
    });
  } finally {
    await Promise.all([log.close(), stderr?.close()]);
  }
}

type AssertionEvaluation = {
  version: 1;
  original: string;
  evaluated: string;
  originalIdentity: string;
  evaluatedIdentity: string;
  originalSha256?: string;
  evaluatedSha256?: string;
  importedFrom?: { evaluatorLog: string; inputLog: string; outputLog: string };
};

const assertionEvaluationManifest = (waveform: string) => waveform + ".assert-evaluation.json";

export async function readAssertionEvaluation(waveform: string): Promise<AssertionEvaluation | undefined> {
  const file = await open(assertionEvaluationManifest(waveform), "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  let data: Partial<AssertionEvaluation>;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 64 * 1024)
      throw Error("Invalid assertion evaluation manifest.");
    data = JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
  if (data?.version !== 1 || data.evaluated !== waveform ||
      typeof data.original !== "string" || !isAbsolute(data.original) || !isFsdb(data.original) ||
      data.original === waveform || !data.evaluatedIdentity || typeof data.evaluatedIdentity !== "string" ||
      !data.originalIdentity || typeof data.originalIdentity !== "string" ||
      (data.originalSha256 !== undefined && !/^[a-f0-9]{64}$/.test(data.originalSha256)) ||
      (data.evaluatedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(data.evaluatedSha256)))
    throw Error("Invalid assertion evaluation manifest.");
  await Promise.all([
    assertFsdbRecordingIdentity(waveform, data.evaluatedIdentity),
    assertFsdbRecordingIdentity(data.original, data.originalIdentity),
  ]);
  if (data.originalSha256 !== undefined && data.evaluatedSha256 !== undefined) {
    const [originalSha256, evaluatedSha256] = await Promise.all([
      fsdbContentHash(data.original), fsdbContentHash(waveform),
    ]);
    if (originalSha256 !== data.originalSha256 || evaluatedSha256 !== data.evaluatedSha256)
      throw Error("The assertion evaluation recording contents changed.");
  }
  return data as AssertionEvaluation;
}

export async function importAssertionEvaluation(
  waveform: string, logDirectory: string, operation: AbortSignal, consoleLog?: string,
) {
  operation.throwIfAborted();
  waveform = await realpath(waveform);
  if (!isFsdb(waveform) || isVirtualFsdb(waveform))
    throw Error("Select a physical Verdi evaluation FSDB.");
  const existing = await readAssertionEvaluation(waveform);
  if (existing) return existing;
  const evaluatorLog = resolve(logDirectory, "turbo.log");
  const inputLog = resolve(logDirectory, "fsdb.00000.log");
  const outputLog = consoleLog ? resolve(consoleLog) : resolve(logDirectory, "fsdb.00001.log");
  const evidence = async (filename: string, tail = false) => {
    const handle = await open(filename, "r");
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) throw Error("Select a Verdi log file.");
      const { size, mtimeNs } = info;
      const length = Number(size > 65536n ? 65536n : size);
      const buffer = Buffer.alloc(length);
      const start = tail ? size - BigInt(length) : 0n;
      if (start > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("Verdi log exceeds the supported size.");
      const { bytesRead } = await handle.read(buffer, 0, length, Number(start));
      let text = buffer.toString("utf8", 0, bytesRead);
      if (start > 0n) {
        const head = Buffer.alloc(16384);
        const first = await handle.read(head, 0, head.length, 0);
        text = head.toString("utf8", 0, first.bytesRead) + "\n" + text;
      }
      return { text, mtimeNs };
    } finally {
      await handle.close();
    }
  };
  const [evaluator, input, output] = await Promise.all([
    evidence(evaluatorLog), evidence(inputLog), evidence(outputLog, Boolean(consoleLog)),
  ]);
  const recordedPath = (text: string) => /^# The corresponding FSDB file is (.+)\r?$/m.exec(text)?.[1].trim();
  const originalPath = recordedPath(input.text);
  const evaluatedPath = consoleLog
    ? /^INFO: Evaluator Finished and Saved the result to `([^\r\n]+)`\r?$/m.exec(output.text)?.[1]
    : recordedPath(output.text);
  const command = /^Command Line: .*\bassertEval(?:\.exe)?[ \t]+([^\r\n]+)/m.exec(evaluator.text)?.[1];
  const inputArgument = /(?:^|[ \t])-ssf[ \t]+(.+?)(?=[ \t]+[-+]\S|$)/.exec(command ?? "")?.[1];
  const consoleDirectory = /^logDir = ([^\r\n]+)\r?$/m.exec(output.text)?.[1];
  if (!inputArgument ||
      !/^\[BASIC\]dumper version : FSDB Dumper for VCS,/m.test(input.text) ||
      !originalPath || !evaluatedPath || !isAbsolute(originalPath) || !isAbsolute(evaluatedPath) ||
      !isFsdb(originalPath) || isVirtualFsdb(originalPath) || await realpath(evaluatedPath) !== waveform ||
      (consoleLog && (!consoleDirectory || await realpath(consoleDirectory) !== await realpath(logDirectory))))
    throw Error("The Verdi logs do not identify a VCS input and the selected evaluation FSDB.");
  const original = await realpath(originalPath);
  const argumentPath = isAbsolute(inputArgument) ? inputArgument :
    basename(logDirectory) === "assertEvalLog" && !/(?:^|[ \t])-logdir[ \t]/.test(command ?? "")
      ? resolve(dirname(logDirectory), inputArgument) : undefined;
  if (argumentPath && await realpath(argumentPath) !== original)
    throw Error("The Verdi command and reader log name different input recordings.");
  if (original === waveform) throw Error("The original and evaluated recordings must be distinct.");
  const [originalSnapshot, evaluatedSnapshot, originalInfo, evaluatedInfo] = await Promise.all([
    inspectFsdbRecording(original), inspectFsdbRecording(waveform),
    stat(original, { bigint: true }), stat(waveform, { bigint: true }),
  ]);
  if (!originalSnapshot || !evaluatedSnapshot || originalSnapshot.segmented || evaluatedSnapshot.segmented ||
      originalInfo.mtimeNs > input.mtimeNs || evaluatedInfo.mtimeNs > output.mtimeNs)
    throw Error("An FSDB was modified after the Verdi logs recorded it.");
  const [originalSha256, evaluatedSha256] = await Promise.all([
    fsdbContentHash(original), fsdbContentHash(waveform),
  ]);
  const pair: AssertionEvaluation = {
    version: 1, original, evaluated: waveform, originalIdentity: originalSnapshot.identity,
    evaluatedIdentity: evaluatedSnapshot.identity, importedFrom: { evaluatorLog, inputLog, outputLog },
    originalSha256, evaluatedSha256,
  };
  await Promise.all([
    assertFsdbRecordingIdentity(original, pair.originalIdentity),
    assertFsdbRecordingIdentity(waveform, pair.evaluatedIdentity),
  ]);
  operation.throwIfAborted();
  await writeFile(assertionEvaluationManifest(waveform), JSON.stringify(pair, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  return pair;
}

export async function evaluateRecordedVerdiAssertions(
  original: string, source: string, operation: AbortSignal,
  configuredVerdiHome?: string,
) {
  operation.throwIfAborted();
  if (!isFsdb(original) || isVirtualFsdb(original))
    throw Error("Select a physical VCS FSDB to evaluate.");
  original = await realpath(original);
  source = resolve(source);
  const extension = extname(source).toLowerCase();
  if (![".f", ".sv", ".v"].includes(extension) || !(await stat(source)).isFile())
    throw Error("Select a Verdi file list or Verilog source file.");
  const recording = await inspectFsdbRecording(original);
  if (!recording || recording.segmented) throw Error("Select a physical VCS FSDB to evaluate.");
  const output = await mkdtemp(resolve(tmpdir(), "wave-workbench-assertion-evaluation-"));
  const evaluated = resolve(output, "evaluated.fsdb");
  const log = resolve(output, "assertEval.log");
  const statistics = resolve(output, "statistics.log");
  const verdiHome = configuredVerdiHome || process.env.VERDI_HOME || process.env.NOVAS_HOME;
  const exit = await runCommand({
    program: verdiHome ? resolve(verdiHome, "bin", "assertEval") : "assertEval",
    args: ["-sv", ...(extension === ".f" ? ["-f"] : []), source, "-ssf", original, "-store", "all",
      "-logdir", resolve(output, "assertEvalLog"), "-out_fsdb", evaluated, "-statistic_report", statistics,
      "-filter_cover_no_match", "off", "-filter_reset_success", "off", "-filter_vacuous_success", "off"],
  }, dirname(source), log, operation);
  operation.throwIfAborted();
  const logFile = await open(log, "r");
  let completed = false;
  try {
    const { size } = await logFile.stat();
    const tail = Buffer.alloc(Math.min(size, 32 * 1024));
    const { bytesRead } = await logFile.read(tail, 0, tail.length, size - tail.length);
    completed = tail.toString("utf8", 0, bytesRead).includes("INFO: Evaluator Finished and Saved the result to");
  } finally {
    await logFile.close();
  }
  const result = await inspectFsdbRecording(evaluated);
  if (exit.code !== 0 || !completed || !result || result.segmented)
    throw Error("Verdi assertEval did not complete. See " + log + (exit.error ? " · " + exit.error : ""));
  await assertFsdbRecordingIdentity(original, recording.identity);
  const [originalSha256, evaluatedSha256] = await Promise.all([
    fsdbContentHash(original), fsdbContentHash(evaluated),
  ]);
  const manifest: AssertionEvaluation = {
    version: 1, original, evaluated, originalIdentity: recording.identity, evaluatedIdentity: result.identity,
    originalSha256, evaluatedSha256,
  };
  await writeFile(assertionEvaluationManifest(evaluated), JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  return { evaluated, log, statistics };
}

export async function collectRecordedVerdiAssertion(
  waveform: string, simulation: string, event: VerificationEvent, backend: VerificationBackend,
  operation: AbortSignal, verdiHome?: string, recordingIdentity?: string,
) {
  const timing = event.nativeTime;
  if (!isFsdb(waveform) || event.kind !== "assertion" || timing?.end === undefined)
    throw Error("Select a completed FSDB assertion attempt.");
  const physical = (tick: string, scale: string) => BigInt(tick) * BigInt(scale);
  const startFs = physical(timing.start, timing.scaleFs);
  const endFs = physical(timing.end, timing.scaleFs);
  const recording = await readVerificationEvents(waveform, { kind: "assertion", backend,
    recordingIdentity,
    assertionQuery: { path: event.path, startFs: String(startFs) } }, operation);
  const matches = recording.events.filter(candidate => {
    const time = candidate.nativeTime;
    return candidate.path === event.path && time?.end !== undefined &&
      physical(time.start, time.scaleFs) === startFs && physical(time.end, time.scaleFs) === endFs;
  });
  if (recording.truncated || recording.invalid || recording.coverage?.complete !== true)
    throw Error("The FSDB reader could not verify the selected attempt.");
  if (matches.length !== 1 || matches[0].nativeStatus !== event.nativeStatus)
    throw Error("Verdi Analyzer needs one uniquely identified FSDB attempt at the selected interval.");
  const design = await findVcsKdb(simulation);
  if (!design || !(await stat(simulation)).isFile())
    throw Error("Select the VCS executable and its matching KDB.");
  const view = await readRegressionWaveView(waveform, backend, operation);
  if (!view) throw Error("Could not initialize a view for the assertion FSDB.");
  operation.throwIfAborted();
  const output = await mkdtemp(resolve(tmpdir(), "wave-workbench-assertion-"));
  const report = resolve(output, "result.json");
  const waveProject = resolve(output, "collected.waveproj");
  const native = matches[0].nativeTime!;
  await assertFsdbRecordingIdentity(waveform, recordingIdentity);
  const verdiAssertionAnalysis = await collectVerdiAssertionAnalysis(output, simulation, waveform, event.path, native,
    (command, directory, log) => runCommand(command, directory, log,
      AbortSignal.any([operation, AbortSignal.timeout(60000)])), verdiHome);
  operation.throwIfAborted();
  await assertFsdbRecordingIdentity(waveform, recordingIdentity);
  if (verdiAssertionAnalysis.status === "collected") await saveWaveProject(waveProject, waveform, view, design);
  await writeFile(report, JSON.stringify({
    waveform, waveProject, verdiAssertionAnalysis,
  }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { report, verdiAssertionAnalysis };
}

export async function rerunVerificationRegression(
  manifestFile: string,
  name: string,
  operation: AbortSignal,
  checkpoint?: { record: number; backend?: VerificationBackend },
  backend?: VerificationBackend,
  assertionRecord?: number,
) {
  if (checkpoint && assertionRecord !== undefined)
    throw Error("Select either an assertion rerun or a checkpoint rerun.");
  const manifest = checkpoint
    ? await triageVerificationRegression(manifestFile, operation, backend ?? checkpoint?.backend)
    : await readRegressionManifest(manifestFile, operation);
  const original = manifest.runs.find(run => run.name === name);
  if (!original) throw Error("Regression run not found.");
  let target: { record: number; time?: bigint } | undefined;
  if (checkpoint) {
    if (!Number.isSafeInteger(checkpoint.record) || checkpoint.record < 1)
      throw Error("Select a positive failure record number.");
    const selected = (manifest as Triage).groups.flatMap(group => group.failures).find(
      entry => entry.run === name && entry.event.record === checkpoint.record,
    );
    target = {
      record: checkpoint.record,
      time: selected && failureTime(selected.event,
        !selected.event.nativeTime && original.scale ? femtosecondsPerTick(original.scale) : undefined),
    };
  }
  let assertion: VerificationEvent | undefined;
  if (assertionRecord !== undefined) {
    if (original.events) {
      const { events } = await readVerificationEvents(original.events, {
        kind: "assertion", assertionRecord, scale: original.scale, backend,
      }, operation);
      assertion = events.find(event => event.record === assertionRecord && event.result === "fail");
    }
    if (!assertion) throw Error("Select an assertion failure record in the regression run.");
  }
  return rerunRegressionRun(manifest, original, operation, target, backend ?? checkpoint?.backend, undefined, assertion);
}

type Manifest = Awaited<ReturnType<typeof readRegressionManifest>>;
type Run = Manifest["runs"][number];

async function rerunRegressionRun(
  manifest: Manifest,
  original: Run,
  operation: AbortSignal,
  checkpoint?: { record: number; time?: bigint },
  backend?: VerificationBackend,
  failureLogs?: ReadonlySet<string>,
  assertion?: VerificationEvent,
) {
  const manifestFile = manifest.filename;
  const name = original.name;
  const recipe = original.rerun as {
    run?: unknown; build?: unknown; waveform?: unknown; events?: unknown; project?: unknown;
    vcsCheckpointLeadFs?: unknown;
    vcsSvaScope?: unknown;
    assertionClock?: unknown;
    verdiAssertionAnalyzer?: unknown;
    stageInputs?: boolean;
    logOnly?: boolean;
    waveformView?: unknown;
    kdb?: unknown;
    rda?: unknown;
    dvsimBuild?: {
      log?: unknown; cwd?: unknown; filelist?: unknown; filelistBase?: unknown; filelists?: unknown; sources?: unknown;
      traceArguments?: unknown;
    };
    dvsimBuildNewerThanLog?: boolean;
    dvsimCoverage?: { model?: unknown };
  } | undefined;
  if (!recipe) throw Error("The selected regression run has no rerun recipe.");
  const assertionClock = assertion ? readAssertionClock(recipe.assertionClock) : undefined;
  if (recipe.verdiAssertionAnalyzer !== undefined && typeof recipe.verdiAssertionAnalyzer !== "boolean")
    throw Error("Set verdiAssertionAnalyzer to true or false.");
  const manifestRoot = dirname(manifestFile);
  const rda = recipe.rda === undefined ? undefined : readRdaRecipe(recipe.rda, manifestRoot);
  if (rda && (!backend || !original.events))
    throw Error("RDA scripts require the original simulation log and a waveform backend.");
  if (rda && (recipe.run !== undefined || recipe.build !== undefined || recipe.dvsimBuild !== undefined ||
      recipe.waveform !== undefined || recipe.project !== undefined || recipe.events !== undefined ||
      recipe.kdb !== undefined || recipe.logOnly || recipe.dvsimCoverage !== undefined || checkpoint))
    throw Error("RDA scripts supply the build, run and evidence paths.");
  const simulation = rda ? undefined : readCommand(recipe.run);
  const build = recipe.build === undefined ? undefined : readCommand(recipe.build);
  const recordedBuild = recipe.dvsimBuild;
  const absolutePath = (value: unknown): value is string =>
    typeof value === "string" && isAbsolute(value) && !value.includes("\0");
  const coverageRecipe = recipe.dvsimCoverage;
  if (coverageRecipe !== undefined && (build || !coverageRecipe || typeof coverageRecipe !== "object" ||
      Array.isArray(coverageRecipe) || (coverageRecipe.model !== undefined && !absolutePath(coverageRecipe.model))))
    throw Error("A DVsim coverage archive requires a prebuilt simulator and an absolute model path.");
  let dvsimBuild: {
    log: string; cwd?: string; filelist?: string; filelistBase?: string; filelists?: DvsimVcsFilelist[]; sources?: string;
    traceArguments?: string[];
  } | undefined;
  if (recordedBuild !== undefined) {
    if (!build || !absolutePath(recordedBuild?.log) ||
        (recordedBuild.sources !== undefined && !absolutePath(recordedBuild.sources)) ||
        (recordedBuild.cwd !== undefined && !absolutePath(recordedBuild.cwd)))
      throw Error("A DVsim rebuild requires a build command and absolute build evidence paths.");
    const { filelist, filelistBase, filelists, traceArguments } = recordedBuild;
    dvsimBuild = {
      log: recordedBuild.log,
      cwd: typeof recordedBuild.cwd === "string" ? recordedBuild.cwd : undefined,
      sources: typeof recordedBuild.sources === "string" ? recordedBuild.sources : undefined,
    };
    if (filelists === undefined) {
      if (!absolutePath(filelist) || (filelistBase !== undefined && !absolutePath(filelistBase)))
        throw Error("A DVsim rebuild requires absolute filelist evidence paths.");
      dvsimBuild.filelist = filelist;
      if (typeof filelistBase === "string") dvsimBuild.filelistBase = filelistBase;
    } else {
      if (traceArguments !== undefined) {
        if (!Array.isArray(traceArguments) || !traceArguments.length || traceArguments.length > 512 ||
            !traceArguments.every(arg => typeof arg === "string" && arg && !/[\0\r\n]/.test(arg)))
          throw Error("Invalid DVsim rebuild trace arguments.");
        dvsimBuild.traceArguments = traceArguments;
      }
      if (!dvsimBuild.cwd || !Array.isArray(filelists) ||
          (!dvsimBuild.traceArguments && filelists.length < 2) ||
          !filelists.every((list): list is DvsimVcsFilelist =>
            absolutePath(list?.file) && (list.base === undefined || absolutePath(list.base))))
        throw Error("A DVsim rebuild requires a compiler directory and absolute filelist evidence paths.");
      dvsimBuild.filelists = filelists.map(({ file, base }) => ({ file, base }));
    }
  }
  let target: { failureFs: bigint; timeFs: bigint; record: number } | undefined;
  if (checkpoint) {
    const lead = recipe.vcsCheckpointLeadFs;
    if (typeof lead !== "string" || !/^\d{1,30}$/.test(lead) || BigInt(lead) === 0n)
      throw Error("Set a positive vcsCheckpointLeadFs for the VCS rerun.");
    if (simulation!.args.some(arg => ["-ucli", "-do", "-ucli2Proc"].includes(arg)))
      throw Error("The VCS checkpoint runner supplies its own UCLI arguments.");
    const failureFs = checkpoint.time;
    if (failureFs === undefined || failureFs === 0n)
      throw Error("The selected record requires a timed failure after simulation start.");
    const timeFs = failureFs > BigInt(lead) ? failureFs - BigInt(lead) : 0n;
    target = { failureFs, timeFs, record: checkpoint.record };
  }
  const artifactName = (value: unknown, label: string) => {
    if (typeof value !== "string" || value.includes("\0") ||
      !sourceWithin(manifestRoot, resolve(manifestRoot, value)) || isAbsolute(value))
      throw Error("Specify " + label + " relative to the run output directory.");
    return value;
  };
  const svaScope = assertion || (!target && recipe.waveform === undefined && recipe.logOnly !== true)
    ? recipe.vcsSvaScope : undefined;
  if (svaScope !== undefined && (typeof svaScope !== "string" || !/^[\w$]+(?:\.[\w$]+|\[\d+\])*$/.test(svaScope) ||
      !simulation || simulation.args.some(arg => ["-ucli", "-do", "-ucli2Proc"].includes(arg))))
    throw Error("Set vcsSvaScope to a VCS hierarchy path and supply a run command without UCLI arguments.");
  const dumpWave = typeof svaScope === "string" ? "assertions.fsdb" : undefined;
  if (dumpWave && !backend) throw Error("Collecting VCS assertion evidence requires a waveform backend.");
  const waveform = dumpWave ?? (recipe.waveform === undefined ? undefined : artifactName(recipe.waveform, "a waveform"));
  if (assertion && (!backend || (!rda && !/\.fsdb$/i.test(waveform ?? ""))))
    throw Error("Configure an FSDB rerun or set vcsSvaScope to collect native assertion attempts.");
  if (waveform && !isWaveform(waveform)) throw Error("Unsupported rerun waveform format.");
  const collectsWave = !!(waveform || rda);
  if (!collectsWave && recipe.logOnly !== true) throw Error("Specify a rerun waveform or enable log-only collection.");
  const events = recipe.events === undefined ? "run.log" : artifactName(recipe.events, "an evidence file");
  const project = dumpWave || recipe.project === undefined ? undefined : artifactName(recipe.project, "a waveform project");
  const autoView = !!(rda || dumpWave) || recipe.waveformView === "auto";
  if (recipe.waveformView !== undefined && (recipe.waveformView !== "auto" || !collectsWave || !backend || project))
    throw Error("An automatic waveform view requires a waveform output and waveform backend.");
  if (recipe.kdb !== undefined && (!autoView || typeof recipe.kdb !== "string" || !recipe.kdb || recipe.kdb.includes("\0")))
    throw Error("Specify a KDB path for the automatic waveform view.");
  const kdb = typeof recipe.kdb === "string" ? resolve(manifestRoot, recipe.kdb) : undefined;
  if (waveform && !autoView && !project && !original.project)
    throw Error("Specify the waveform project produced by this rerun.");
  if (!waveform && (project || target))
    throw Error("This rerun requires a waveform output.");
  const template = waveform && !project && !autoView ? await readWaveProject(original.project!) : undefined;
  const reference = original.reference ?? manifest.reference;
  const comparison = collectsWave && original.comparison ? await readComparisonProject(original.comparison) : undefined;
  if (collectsWave && original.comparison && (!comparison || comparison.reference !== reference || comparison.candidate !== original.project))
    throw Error("The comparison project does not match the regression run.");
  const comparisonOptions = comparison ?? original.comparisonOptions;
  operation.throwIfAborted();
  const attempts = resolve(manifestRoot, "reruns");
  await mkdir(attempts, { recursive: true });
  const output = await realpath(await mkdtemp(resolve(attempts, "run-")));
  const fields: Record<string, string> = { seed: original.seed, output, manifestRoot };
  const expand = (value: string) =>
    value.replace(/\$\{(seed|output|manifestRoot)\}/g, (_match, field: string) => fields[field]);
  const command = (value: Command) => {
    const program = expand(value.program);
    return {
      program: /[/\\]/.test(program) ? resolve(manifestRoot, program) : program,
      args: value.args.map(expand),
      env: value.env && Object.fromEntries(Object.entries(value.env).map(([key, text]) => [key, expand(text)])),
    };
  };
  const buildLog = (build || rda) && resolve(output, "build.log");
  const buildDirectory = dvsimBuild ? resolve(output, "build") : output;
  const stagedFilelist = dvsimBuild ? resolve(buildDirectory, "sources.f") : undefined;
  const hookFiles = rda && {
    bucketList: rda.bucketList ?? resolve(output, "rda_bucket_list.txt"),
    buildStderr: resolve(output, "build.stderr.log"),
    runStdout: resolve(output, "rerun.stdout.log"),
    runStderr: resolve(output, "rerun.stderr.log"),
  };
  let runLog = hookFiles?.runStdout ?? resolve(output, "run.log");
  const buildCommand: Command | undefined = rda && hookFiles ? {
    program: rda.buildScript, args: [hookFiles.bucketList],
    env: rda.compileOptions === undefined ? undefined : { SNPS_RCA_COMP_OPT: rda.compileOptions },
  } : build && command(build);
  if (dvsimBuild && buildCommand) {
    const toolDirectories = new Set<string>();
    for (const flag of ["-cc", "-cpp"]) {
      const index = buildCommand.args.indexOf(flag);
      const compiler = index < 0 ? undefined : buildCommand.args[index + 1];
      if (absolutePath(compiler)) toolDirectories.add(dirname(compiler));
    }
    if (toolDirectories.size)
      buildCommand.env = {
        ...buildCommand.env,
        PATH: [...toolDirectories, buildCommand.env?.PATH ?? process.env.PATH ?? ""].join(delimiter),
      };
  }
  const run: Command = rda && hookFiles ? {
    program: rda.rerunScript, args: [hookFiles.bucketList, original.events!],
    env: rda.runOptions === undefined ? undefined : { SNPS_RCA_RUN_OPT: rda.runOptions },
  } : command(simulation!);
  const coverageIndex = run.args.indexOf("-cm_dir");
  const coverageDatabase = coverageRecipe || (!build && !rda && recipe.stageInputs === true &&
      run.env?.SIMULATOR === "vcs" && (coverageIndex >= 0 || run.args.includes("-cm")))
    ? resolve(output, "simv.vdb") : undefined;
  let coverage: { database: string; model: "copied" | "unavailable" } | undefined;
  const checkpointScript = "checkpoint.tcl";
  const checkpointPath = resolve(output, "pre_failure");
  const positionPath = resolve(output, "checkpoint-position.txt");
  if (target) run.args.push("-ucli", "-do", checkpointScript);
  const assertionScript = "assertions.tcl";
  if (dumpWave) run.args.push("+fsdb+sva_success", "-ucli", "-do", assertionScript);
  const statusFile = resolve(output, "result.json");
  const commandMetadata = ({ program, args, env }: Command) => ({ program, args, environmentKeys: env && Object.keys(env) });
  let rdaBuildStatus: string | undefined;
  let rdaWorkingDirectory: string | undefined;
  let rebuiltProgram: string | undefined;
  const metadata = {
    run: name, seed: original.seed, sourceManifest: manifestFile, output, statusFile, buildLog,
    buildCommand: buildCommand && commandMetadata(buildCommand),
    dvsimBuild,
    ...(recipe.dvsimBuildNewerThanLog && { dvsimBuildNewerThanLog: true }),
  };
  const finish = async <const T extends Record<string, unknown>>(result: T) => {
    const response = {
      ...metadata, runLog, command: commandMetadata(run),
      coverage,
      rda: hookFiles && { ...hookFiles, buildStatus: rdaBuildStatus, workingDirectory: rdaWorkingDirectory },
      ...result,
    };
    await writeFile(statusFile, JSON.stringify(response, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return response;
  };
  let buildExit;
  let simulationExit;
  try {
    if (dumpWave) {
      const script = [
        "proc ww_dump_assertions {} {",
        "  fsdbDumpfile " + dumpWave,
        "  fsdbDumpvars 0 {" + svaScope + "}",
        "  fsdbDumpSVA 0 {" + svaScope + "}",
        "}",
        'if {[catch {ww_dump_assertions} message]} {puts stderr $message; quit}',
        "run",
        "quit",
      ].join("\n") + "\n";
      await writeFile(resolve(output, assertionScript), script, { flag: "wx", mode: 0o600 });
    }
    if (rda && hookFiles) {
      if (!(await stat(original.events!)).isFile())
        throw Error("The original RDA simulation log is not a file.");
      if (rda.bucketList) {
        if (!(await stat(rda.bucketList)).isFile()) throw Error("The RDA bucket list is not a file.");
      } else {
        const logs = new Set([original.events!, ...(failureLogs ?? [])]);
        if ([...logs].some(log => /[\r\n]/.test(log)))
          throw Error("RDA bucket log paths must fit on one line.");
        await writeFile(hookFiles.bucketList, [...logs].join("\n") + "\n", { flag: "wx", mode: 0o600 });
      }
    }
    if (recipe.stageInputs === true) {
      for (const input of original.inputs ?? []) {
        operation.throwIfAborted();
        if (!(await stat(input)).isFile()) throw Error("Rerun input is not a regular file: " + input);
        await copyFile(input, resolve(output, basename(input)), constants.COPYFILE_EXCL);
      }
    }
    if (coverageDatabase) {
      const candidates = [coverageRecipe?.model];
      if (!coverageRecipe) {
        candidates.push(run.program + ".vdb");
        if (coverageIndex >= 0 && absolutePath(run.args[coverageIndex + 1]))
          candidates.push(run.args[coverageIndex + 1]);
      }
      coverage = { database: coverageDatabase, model: "unavailable" };
      for (const candidate of candidates) {
        if (typeof candidate !== "string" || !await vcsCoverageModel(candidate)) continue;
        operation.throwIfAborted();
        const testData = resolve(candidate, "snps/coverage/db/testdata");
        await cp(candidate, coverageDatabase, {
          recursive: true, dereference: true, errorOnExist: true, force: false,
          filter: source => {
            operation.throwIfAborted();
            return resolve(source) !== testData;
          },
        });
        coverage.model = "copied";
        break;
      }
      if (coverageIndex < 0) {
        run.args.push("-cm_dir", coverageDatabase);
      } else {
        const value = run.args[coverageIndex + 1];
        if (!value || /^[-+]/.test(value) || run.args.lastIndexOf("-cm_dir") !== coverageIndex)
          throw Error("Invalid VCS runtime coverage directory.");
        run.args[coverageIndex + 1] = coverageDatabase;
      }
    }
    if (buildCommand && buildLog) {
      if (dvsimBuild && stagedFilelist) {
        await mkdir(buildDirectory);
        const cwd = dvsimBuild.cwd ?? original.sourceWorkingDirectory ??
          (dvsimBuild.sources && dirname(dvsimBuild.sources));
        const filelists = dvsimBuild.filelists ?? [{ file: dvsimBuild.filelist!, base: dvsimBuild.filelistBase }];
        if (cwd) {
          await stageDvsimVcsFilelists(filelists, cwd, dvsimBuild.sources, stagedFilelist, operation,
            { ...process.env, ...buildCommand.env }, dvsimBuild.traceArguments);
        } else {
          await copyFile(filelists[0].file, stagedFilelist, constants.COPYFILE_EXCL);
        }
        if (dvsimBuild.sources)
          await cp(dvsimBuild.sources, resolve(buildDirectory, "src"), {
            recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
          });
      }
      buildExit = await runCommand(buildCommand, buildDirectory, buildLog, operation, hookFiles?.buildStderr);
      operation.throwIfAborted();
      if (buildExit.code !== 0)
        return finish({ status: "buildFailed", buildExit });
      if (rda) {
        const result = await readRdaBuildResult(buildLog);
        rdaBuildStatus = result.status;
        if (result.status === "FAIL")
          return finish({ status: "buildFailed", buildExit, error: "The RDA build script reported FAIL." });
        run.args.push(result.program);
        if (result.status === "SUCCESS") rebuiltProgram = result.program;
      }
      if (dvsimBuild) {
        const rebuilt = await realpath(run.program).catch(() => undefined);
        if (!rebuilt || !sourceWithin(buildDirectory, rebuilt) || !(await stat(rebuilt)).isFile())
          return finish({ status: "buildFailed", buildExit, error: "VCS did not produce the rebuilt simulation executable." });
      }
    }
    if (target) {
      // Relative paths keep the UCLI program independent of manifest path quoting.
      const script = [
        "proc ww_save_checkpoint {} {",
        `  run -absolute ${target.timeFs}fs`,
        "  set state [senv]",
        "  save pre_failure",
        "  set file [open checkpoint-position.txt {WRONLY CREAT EXCL}]",
        "  puts $file $state",
        "  close $file",
        "}",
        'if {[catch {ww_save_checkpoint} message]} {puts stderr $message; quit}',
        "run",
        "quit",
      ].join("\n") + "\n";
      await writeFile(resolve(output, checkpointScript), script, { flag: "wx", mode: 0o600 });
    }
    simulationExit = await runCommand(run, output, runLog, operation, hookFiles?.runStderr);
    operation.throwIfAborted();
    if (simulationExit.error)
      return finish({ status: "launchFailed", buildExit, simulationExit });
    if (rda && simulationExit.code !== 0)
      return finish({ status: "rerunFailed", buildExit, simulationExit, error: "The RDA rerun script exited unsuccessfully." });
    const actualArtifact = async (file: string) => {
      const path = await realpath(resolve(output, file));
      if (!sourceWithin(output, path)) throw Error("Artifact is outside the output directory: " + file);
      return path;
    };
    const rdaResult = rda ? await readRdaRunResult(runLog, original.events!) : undefined;
    const wave = rdaResult?.wave ?? (waveform && await actualArtifact(waveform));
    const eventFile = rdaResult?.events ?? await actualArtifact(events);
    if (rdaResult) {
      runLog = rdaResult.events;
      rdaWorkingDirectory = rdaResult.directory;
    }
    let savedCheckpoint;
    if (target) {
      const position = await readFile(positionPath, "utf8");
      const tick = /^time:\s*(\d+)\s*$/m.exec(position)?.[1];
      const scale = /^timePrecision:\s*(.+)$/m.exec(position)?.[1].replace(/\s+/g, "");
      if (!tick || !scale || BigInt(tick) * femtosecondsPerTick(scale) !== target.timeFs)
        throw Error("VCS did not stop at the requested checkpoint time.");
      const checkpointInfo = await stat(checkpointPath);
      if (!checkpointInfo.isFile() || !checkpointInfo.size)
        throw Error("VCS did not write a saved simulation state.");
      const restoreDirectory = resolve(output, "restore");
      await mkdir(restoreDirectory);
      const restoreScript = resolve(restoreDirectory, "restore.tcl");
      await writeFile(restoreScript, "restore ../pre_failure\nsenv\n", { flag: "wx", mode: 0o600 });
      const args = run.args.slice(0, -3);
      const debugConfiguration = args.every(arg => arg.startsWith("+") && arg.length > 1) && !run.env
        ? {
          name: "Restore " + name,
          type: "wave-workbench-live",
          request: "launch",
          backend: "vcs-ucli",
          program: run.program,
          cwd: restoreDirectory,
          plusargs: args,
          checkpointPath,
        }
        : undefined;
      savedCheckpoint = {
        simulator: "vcs", path: checkpointPath, timeFs: String(target.timeFs),
        failureFs: String(target.failureFs), record: target.record,
        restoreDirectory, restoreScript, program: run.program,
        args, debugConfiguration,
      };
    }
    if (!(await stat(eventFile)).isFile()) throw Error("The rerun did not produce a usable evidence file.");
    let waveProject: string | undefined;
    if (wave) {
      const waveInfo = await stat(wave);
      if (!(waveInfo.isDirectory() ? /\.shm$/i.test(wave) : waveInfo.isFile() && waveInfo.size))
        throw Error("The rerun did not produce a usable waveform.");
      waveProject = resolve(output, "collected.waveproj");
      if (autoView) {
        const view = await readRegressionWaveView(wave, backend!, operation);
        if (!view) throw Error("Could not initialize a view for the rerun waveform.");
        const filelist = original.traceFilelist ?? stagedFilelist;
        const rebuilt = rebuiltProgram ?? (rdaWorkingDirectory && resolve(rdaWorkingDirectory, "simv"));
        const design = rebuilt ? await findVcsKdb(rebuilt)
          : dvsimBuild || dumpWave ? await findVcsKdb(run.program) : kdb;
        await saveWaveProject(waveProject, wave, view, design, undefined, undefined,
          filelist ? { filelist, workingDirectory: dirname(filelist) } : undefined);
      } else {
        const design = template ?? await readWaveProject(await actualArtifact(project!));
        await saveWaveProject(waveProject, wave, design.view, design.kdb, design.verilator,
          design.designView, design.traceProject, design.rtlBinding, undefined, design.virtualStreams,
          design.transactionTrackLayouts, design.fsmViews);
      }
    }
    let comparisonProject: string | undefined;
    if (comparisonOptions && reference && waveProject) {
      comparisonProject = resolve(output, "comparison.waveproj");
      await saveComparisonProject(comparisonProject, { ...comparisonOptions, reference, candidate: waveProject });
    }
    const assertionEvidence = assertion && wave
      ? await matchRegressionAssertion(assertion, original.scale ? femtosecondsPerTick(original.scale) : undefined,
        wave, backend!, operation).catch(error => {
          operation.throwIfAborted();
          return { status: "unavailable" as const, original: assertion, error: String(error) };
        })
      : undefined;
    let expressionEvidence;
    let sampledValues;
    let sampleAssociation;
    let stageEvidence;
    let verdiAssertionAnalysis;
    if (assertionEvidence && "expected" in assertionEvidence && assertionEvidence.status === "matched" && assertion && wave) {
      try {
        const { event: replay, sampleAssociation: association, stageEvidence: stages } =
          await readRerunAssertion(assertion.path, assertionEvidence.expected, runLog, operation, assertionEvidence.attemptsAtStart);
        sampleAssociation = association;
        stageEvidence = stages;
        const replayExpressions = replay?.offendingExpressions;
        sampledValues = replay?.sampledValues;
        const expressions = replayExpressions ?? assertion.offendingExpressions;
        if (expressions?.length || assertionClock) {
          const sampled = await sampleAssertionExpressions(
            assertion.path, expressions ?? [], assertionEvidence.expected.endFs, wave, backend!, operation, sampledValues,
            assertionClock && { clock: assertionClock, startFs: assertionEvidence.expected.startFs },
          );
          expressionEvidence = { ...sampled, expressionSource: replayExpressions ? "rerunLog" : "originalRecord" };
        }
      } catch (error) {
        operation.throwIfAborted();
        expressionEvidence = { status: "unavailable" as const, error: String(error), signals: [] };
      }
      const timing = assertionEvidence.candidates[0]?.nativeTime;
      if (recipe.verdiAssertionAnalyzer && timing) {
        const program = rebuiltProgram ?? (rdaWorkingDirectory ? resolve(rdaWorkingDirectory, "simv") : run.program);
        try {
          verdiAssertionAnalysis = assertionEvidence.attemptsAtInterval !== 1
            ? { status: "ambiguous" as const, path: assertion.path, ...timing }
            : await collectVerdiAssertionAnalysis(
              output, program, wave, assertion.path, timing,
              (command, directory, log) => runCommand(command, directory, log,
                AbortSignal.any([operation, AbortSignal.timeout(60000)])),
            );
        } catch (error) {
          operation.throwIfAborted();
          verdiAssertionAnalysis = { status: "unavailable" as const, error: String(error) };
        }
      }
    }
    operation.throwIfAborted();
    const collectedManifest = resolve(output, "regression.json");
    await writeFile(collectedManifest, JSON.stringify({
      version: 1,
      reference: manifest.reference,
      referenceSourceRoot: manifest.referenceSourceRoot,
      referenceSourcePathMappings: manifest.referenceSourcePathMappings,
      dutScope: manifest.dutScope,
      referenceDutScope: manifest.referenceDutScope,
      runs: [{
        ...original, build: rda ? rebuiltProgram : dvsimBuild ? run.program : original.build,
        status: undefined, events: eventFile, project: waveProject, comparison: comparisonProject, rerun: undefined,
      }],
    }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return finish({
      status: "collected", buildExit, simulationExit,
      waveform: wave, events: eventFile, waveProject, comparisonProject,
      manifest: collectedManifest, checkpoint: savedCheckpoint,
      assertionEvidence,
      sampledValues,
      sampleAssociation,
      stageEvidence,
      verdiAssertionAnalysis,
      expressionEvidence,
    });
  } catch (error) {
    return finish({
      status: operation.aborted ? "cancelled" : "collectionFailed",
      buildExit, simulationExit, error: String(error),
    });
  }
}

export async function rerunRegressionGroups(
  triage: Triage,
  groups: Group[],
  operation: AbortSignal,
  backend?: VerificationBackend,
  checkpoints = false,
) {
  const evidence = (failure: Group["failures"][number], run?: Run) => {
    const { file, event } = failure;
    const source = event.source;
    return {
      file, event, project: run?.project,
      source: failure.physicalSource ?? (run && source && {
        file: resolveRegressionSource(run, source.file, dirname(run.project ?? file)), line: source.line,
      }),
    };
  };
  operation.throwIfAborted();
  const root = resolve(dirname(triage.filename), "reruns");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(resolve(root, "batch-"));
  const planned = new Map<string, {
    run: Run;
    checkpoint?: { record: number; time: bigint };
    failureLogs: Set<string>;
  }>();
  const selections = groups.map(group => {
    const representatives = regressionGroupRepresentatives(triage, group);
    const eligible = triage.runs.filter(run => run.rerun && representatives.has(run.name));
    const run = eligible.find(run => planned.has(run.name)) ?? eligible[0];
    const { key, label } = group;
    if (!run) return { key, label };
    const { failure, time } = representatives.get(run.name)!;
    const record = failure.event.record;
    const plan = planned.get(run.name) ?? { run, failureLogs: new Set<string>() };
    for (const failure of group.failures) plan.failureLogs.add(failure.file);
    const configured = (run.rerun as { vcsCheckpointLeadFs?: unknown }).vcsCheckpointLeadFs !== undefined;
    if (checkpoints && configured && time !== undefined && time > 0n &&
      (!plan.checkpoint || time < plan.checkpoint.time))
      plan.checkpoint = { record, time };
    planned.set(run.name, plan);
    const original = evidence(failure, run);
    return { key, label, run: run.name, seed: run.seed, record, time, original };
  });

  type Collected = Extract<Awaited<ReturnType<typeof rerunRegressionRun>>, { status: "collected" }>;
  const outcomes = new Map<string, {
    status: string; statusFile?: string; error?: string; checkpoint?: Collected["checkpoint"];
  }>();
  const collected: Run[] = [];
  for (const { run, checkpoint, failureLogs } of planned.values()) {
    if (operation.aborted) break;
    try {
      const result = await rerunRegressionRun(triage, run, operation, checkpoint, backend, failureLogs);
      outcomes.set(run.name, {
        status: result.status, statusFile: result.statusFile,
        error: "error" in result && typeof result.error === "string" ? result.error : undefined,
        checkpoint: result.status === "collected" ? result.checkpoint : undefined,
      });
      if ("manifest" in result && typeof result.manifest === "string") {
        const manifest = await readRegressionManifest(result.manifest, operation);
        collected.push(...manifest.runs);
      }
    } catch (error) {
      if (!operation.aborted)
        outcomes.set(run.name, { status: "rerunFailed", error: String(error) });
    }
  }
  let manifest: string | undefined;
  let observed: Triage | undefined;
  let evidenceError: string | undefined;
  if (collected.length) {
    manifest = resolve(directory, "regression.json");
    await writeFile(manifest, JSON.stringify({
      version: 1, reference: triage.reference, referenceSourceRoot: triage.referenceSourceRoot,
      referenceSourcePathMappings: triage.referenceSourcePathMappings,
      dutScope: triage.dutScope, referenceDutScope: triage.referenceDutScope, runs: collected,
    }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    if (!operation.aborted) {
      try {
        observed = await triageVerificationRegression(manifest, operation, backend);
      } catch (error) {
        evidenceError = String(error);
      }
    }
  }
  const observedGroups = new Map(observed?.groups.map(group => [group.key, group]));
  const collectedRuns = new Map(collected.map(run => [run.name, run]));
  const gaps = new Set(observed?.gaps
    .filter(({ reason }) => reason !== "missingWaveformProject")
    .map(({ run }) => run));
  const report = {
    sourceManifest: triage.filename,
    directory,
    statusFile: resolve(directory, "result.json"),
    manifest,
    cancelled: operation.aborted,
    evidenceError,
    runs: [...planned.values()].map(({ run, checkpoint }) => ({
      run: run.name, seed: run.seed, checkpointRecord: checkpoint?.record,
      ...(outcomes.get(run.name) ?? { status: "notStarted" }),
    })),
    groups: selections.map(({ time, ...selection }): {
      key: string; label: string; run?: string; seed?: string; record?: number; status: string;
      original?: ReturnType<typeof evidence>; rerun?: ReturnType<typeof evidence>;
      occurrences?: number; representativeTimeFs?: string; rerunFirstTimeFs?: string;
      representativeTiming?: "sameTime" | "differentTime";
    } => {
      const { run } = selection;
      if (!run) return { ...selection, status: "missingRecipe" };
      const representativeTimeFs = time?.toString();
      const outcome = outcomes.get(run)?.status;
      if (outcome !== "collected")
        return { ...selection, representativeTimeFs, status: outcome ?? "notStarted" };
      const group = observedGroups.get(selection.key);
      const count = group?.failures.filter(failure => failure.run === run).length ?? 0;
      const first = observed && group ? regressionGroupRepresentatives(observed, group).get(run) : undefined;
      const firstTime = first?.time;
      const rerun = first && evidence(first.failure, collectedRuns.get(run));
      return {
        ...selection, representativeTimeFs, rerun,
        status: count ? "reproduced" : !observed || gaps.has(run) ? "evidenceIncomplete" : "notObserved",
        occurrences: count,
        rerunFirstTimeFs: firstTime?.toString(),
        representativeTiming: firstTime === undefined || time === undefined ? undefined
          : firstTime === time ? "sameTime" : "differentTime",
      };
    }),
  };
  await writeFile(report.statusFile, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return report;
}

export async function regressionRerunTool(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend: VerificationBackend,
) {
  const path = resolve(workspace, String(args.path));
  const all = args.allGroups === true;
  const selected = args.groups;
  if (Number(args.run !== undefined) + Number(args.group !== undefined) +
      Number(selected !== undefined) + Number(all) !== 1)
    throw Error("Select a run, one or more failure groups, or all failure groups.");
  if (selected !== undefined && (!Array.isArray(selected) || !selected.length ||
      selected.some(key => typeof key !== "string" || !key.trim())))
    throw Error("Provide one or more exact failure group keys.");
  if (args.run !== undefined) {
    if (args.checkpoints !== undefined) throw Error("Use checkpointRecord for a single run.");
    return rerunVerificationRegression(path, String(args.run), operation,
      args.checkpointRecord === undefined ? undefined : { record: Number(args.checkpointRecord), backend }, backend,
      args.assertionRecord === undefined ? undefined : Number(args.assertionRecord));
  }
  if (args.checkpointRecord !== undefined)
    throw Error("Use checkpoints to save VCS states when rerunning failure groups.");
  if (args.assertionRecord !== undefined)
    throw Error("Select a run to rerun a specific assertion failure.");
  const triage = await triageVerificationRegression(path, operation, backend);
  const keys = new Set<string>(Array.isArray(selected) ? selected :
    typeof args.group === "string" ? [args.group] : []);
  const groups = all ? triage.groups : triage.groups.filter(({ key }) => keys.has(key));
  if (!all && (!keys.size || groups.length !== keys.size)) throw Error("Regression failure group not found.");
  return rerunRegressionGroups(triage, groups, operation, backend, args.checkpoints === true);
}
