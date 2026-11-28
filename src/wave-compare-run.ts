// SPDX-License-Identifier: MPL-2.0

import { dirname, resolve } from "node:path";
import { realpath, stat } from "node:fs/promises";
import type * as vscode from "vscode";
import {
  backendFallback,
  backendPlan,
  backendSetting,
  isFsdb,
} from "./backend-selection";
import { compareWaveforms, femtosecondsPerTick, findComparisonSignal, type NativeChangeEvidence } from "./wave-compare";
import { recordedChangeMatches } from "./wave-ordered-projection";
import { readWaveProject } from "./project";
import { VerilatorDesign } from "./verilator";
import type { Metadata } from "./shared/protocol";
import {
  comparisonWaveform,
  comparisonSelection,
  coordinateEndpoint,
  zeroPeriodCondition,
  type ComparisonProject,
} from "./wave-compare-project";
import { compileNCompareRule, readComparisonInput } from "./wave-ncompare";
import { readNCompareReport, type NCompareReportSummary } from "./wave-ncompare-report";
import { withNativeNCompareReport } from "./wave-ncompare-native";

export function createComparisonRunner(
  context: Pick<vscode.ExtensionContext, "asAbsolutePath">,
  configFor: (filename: string) => Pick<vscode.WorkspaceConfiguration, "get">,
  log: (message: string) => void,
) {
  async function resolveDimensions(
    filename: string,
    endpoints: string[],
    meta: Metadata,
    signal: AbortSignal,
  ) {
    const mapped = new Map<string, string>();
    const unresolved = [...new Set(endpoints)].map(endpoint => ({ endpoint, ...comparisonSelection(endpoint) }))
      .filter(item => item.coordinates && !item.coordinates.dimensions);
    if (!unresolved.length || !/\.waveproj$/i.test(filename)) return mapped;
    let design: Awaited<ReturnType<typeof VerilatorDesign.open>> |
      ReturnType<ReturnType<typeof backendPlan>["createKdb"]> | undefined;
    const cancel = () => design?.dispose();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const run = await readWaveProject(filename);
      signal.throwIfAborted();
      if (run.verilator) {
        design = await VerilatorDesign.open(run.verilator, meta.signals, [dirname(filename)]);
      } else if (run.kdb) {
        const config = configFor(run.kdb);
        const preference = config.get<"auto" | "verdi" | "independent">("fsdbBackend") ?? "auto";
        for (const choice of preference === "auto" ? ["verdi", "independent"] as const : [preference]) {
          try {
            design = backendPlan(context, config, "design.fsdb", log, choice).createKdb();
            await design.open(run.kdb);
            break;
          } catch (error) {
            design?.dispose();
            design = undefined;
            signal.throwIfAborted();
            log(String(error));
          }
        }
      }
      signal.throwIfAborted();
      if (!design) return mapped;
      for (const { endpoint, name, coordinates } of unresolved) {
        const declaration = await design.resolve(name);
        signal.throwIfAborted();
        const dimensions = declaration?.packedDimensions;
        if (dimensions && dimensions.length >= 2 && dimensions.length <= 8)
          mapped.set(endpoint, coordinateEndpoint(name, dimensions, coordinates!.points));
      }
    } catch (error) {
      signal.throwIfAborted();
      log(String(error));
    } finally {
      signal.removeEventListener("abort", cancel);
      design?.dispose();
    }
    return mapped;
  }

  function createReaders(signal: AbortSignal) {
    const readers = new Set<
      ReturnType<ReturnType<typeof backendPlan>["createWave"]>
    >();
    const dispose = () => readers.forEach((reader) => reader.dispose());
    const open = async (filename: string) => {
      const config = configFor(filename);
      const preference =
        config.get<"auto" | "independent" | "verdi" | "cadence">(
          backendSetting(filename),
        ) ?? "auto";
      const plan = backendPlan(context, config, filename, log, preference);
      async function load(launch: typeof plan) {
        signal.throwIfAborted();
        const backend = launch.createWave();
        readers.add(backend);
        try {
          const meta = await backend.request("open", {
            path: filename,
            cadenceShm: launch.cadenceShm || undefined,
          });
          return { backend, meta };
        } catch (error) {
          readers.delete(backend);
          backend.dispose();
          throw error;
        }
      }
      try {
        return await load(plan);
      } catch (error) {
        signal.throwIfAborted();
        const alternative = backendFallback(filename, plan.kind, preference);
        if (!alternative) throw error;
        return load(backendPlan(context, config, filename, log, alternative));
      }
    };
    signal.addEventListener("abort", dispose, { once: true });
    return { open, dispose() { signal.removeEventListener("abort", dispose); dispose(); } };
  }

  async function run(
    project: ComparisonProject,
    signal: AbortSignal,
    limit?: number,
    engine?: "workbench",
  ): Promise<ComparisonResult> {
    signal.throwIfAborted();
    const filenames = await Promise.all([
      comparisonWaveform(project.reference),
      comparisonWaveform(project.candidate),
    ]);
    if (project.ncompareRule) {
      if ((project.groups?.flatMap(group => group.pairs) ?? project.pairs)
          .some(pair => pair.textValuePairs || pair.objectReferenceAnchors))
        throw Error("Text value pairs and object reference anchors require a Workbench comparison project.");
      const native = await compileNCompareRule(project.ncompareRule, signal);
      if (!native.project.ncompareRule) throw Error("The saved rule no longer contains combined triggers. Reimport the rule.");
      const expected = await Promise.all([native.project.reference, native.project.candidate].map(file => realpath(file)));
      const actual = await Promise.all(filenames.map(file => realpath(file)));
      if (expected.some((file, index) => file !== actual[index]))
        throw Error("The native rule and comparison project name different waveforms.");
      const portableZeroPeriodRule = (native.project.groups ?? [native.project])
        .every(group => zeroPeriodCondition(group));
      if (engine === "workbench" || portableZeroPeriodRule && filenames.some(file => !isFsdb(file))) {
        if (native.mixedTriggers || project.startFs !== undefined || project.endFs !== undefined)
          throw Error("Mixed condition and strobe assignments or overridden range require Verdi nCompare.");
        const { ncompareRule: _rule, ...rules } = native.project;
        return run({ ...rules, reference: project.reference, candidate: project.candidate }, signal, limit);
      }
      const installation = configFor(filenames[0]).get<string>("verdiHome") || process.env.VERDI_HOME || process.env.NOVAS_HOME;
      const result = await withNativeNCompareReport(native.commands, installation, signal,
        filename => runNativeReport(filename, signal, limit));
      result.reference.project = project.reference;
      result.candidate.project = project.candidate;
      if (result.nativeReport) {
        result.nativeReport.path = project.ncompareRule;
        result.nativeReport.rule = project.ncompareRule;
        result.nativeReport.combinedTriggers = true;
        for (const message of result.nativeReport.messages)
          if (message.line) message.line = native.commands[message.line - 1]?.line ?? message.line;
      }
      return result;
    }
    const readers = createReaders(signal);
    try {
      const opened = await Promise.allSettled(filenames.map(readers.open));
      for (const outcome of opened)
        if (outcome.status === "rejected") throw outcome.reason;
      const [reference, candidate] = opened.map((outcome) => {
        if (outcome.status === "rejected") throw outcome.reason;
        return outcome.value;
      });
      const pairs = project.groups?.flatMap(group => group.pairs) ?? project.pairs;
      const [left, right] = await Promise.all([
        resolveDimensions(project.reference, pairs.map(pair => pair.reference), reference.meta, signal),
        resolveDimensions(project.candidate, pairs.map(pair => pair.candidate), candidate.meta, signal),
      ]);
      const resolvePairs = (entries: typeof pairs) => entries.map(pair => ({
        ...pair,
        reference: left.get(pair.reference) ?? pair.reference,
        candidate: right.get(pair.candidate) ?? pair.candidate,
      }));
      const compared = await compareWaveforms(
        reference,
        candidate,
        {
          ...project,
          pairs: resolvePairs(project.pairs),
          groups: project.groups?.map(group => ({ ...group, pairs: resolvePairs(group.pairs) })),
        },
        signal,
        limit,
      );
      return {
        ...compared,
        reference: {
          path: filenames[0],
          project: project.reference,
          scale: reference.meta.scale,
        },
        candidate: {
          path: filenames[1],
          project: project.candidate,
          scale: candidate.meta.scale,
        },
      };
    } finally {
      readers.dispose();
    }
  }

  async function runNativeReport(filename: string, signal: AbortSignal, limit?: number): Promise<ComparisonResult> {
    const result = await readNCompareReport(filename, signal, limit);
    const rows = result.differences.filter(row => row.nativeCode === 510 &&
      result.groups?.[row.pair]?.digitalSampling === "ordered");
    if (!rows.length) return result;
    const readers = createReaders(signal);
    const sides = ["reference", "candidate"] as const;
    try {
      const evidence = await Promise.allSettled(sides.map(async side => {
        const input = result[side];
        const source = await readers.open(input.path);
        if (!source.meta.supportsOrderedHistory) throw Error("The waveform reader has no ordered history.");
        const scale = femtosecondsPerTick(source.meta.scale);
        if (scale !== femtosecondsPerTick(input.scale)) throw Error("The waveform time unit differs from the report.");
        const descriptors = new Map<string, ReturnType<typeof findComparisonSignal>>();
        const matches = new Map<string, NativeChangeEvidence>();
        const output: NativeChangeEvidence[] = [];
        for (const row of rows) {
          signal.throwIfAborted();
          const name = result.pairs[row.pair][side];
          const time = BigInt(side === "reference" ? row.startFs : row.candidateStartFs!);
          const tick = time / scale;
          if (time % scale || tick < BigInt(source.meta.start) || tick > BigInt(source.meta.end)) {
            output.push({ status: "unavailable", reason: "The reported time is outside the waveform's recorded ticks." });
            continue;
          }
          const value = side === "reference" ? row.referenceValue : row.candidateValue;
          const key = JSON.stringify([name, String(tick), value]);
          let match = matches.get(key);
          if (!match) {
            try {
              let descriptor = descriptors.get(name);
              if (!descriptor) {
                descriptor = findComparisonSignal(source.backend, name);
                descriptors.set(name, descriptor);
              }
              match = await recordedChangeMatches(source, await descriptor, tick, value, signal);
            } catch (error) {
              signal.throwIfAborted();
              match = { status: "unavailable", reason: String(error) };
            }
            matches.set(key, match);
          }
          output.push(match);
        }
        return output;
      }));
      signal.throwIfAborted();
      const matchAt = (side: number, index: number): NativeChangeEvidence => {
        const outcome = evidence[side];
        return outcome.status === "fulfilled" ? outcome.value[index] : { status: "unavailable", reason: String(outcome.reason) };
      };
      for (const [index, row] of rows.entries()) {
        const reference = matchAt(0, index);
        const candidate = matchAt(1, index);
        row.nativeChangeEvidence = { reference, candidate };
        if (reference.status === "matched" || candidate.status === "matched") row.changeOrders = {
          ...(reference.status === "matched" && { reference: reference.order }),
          ...(candidate.status === "matched" && { candidate: candidate.order }),
        };
      }
      return result;
    } finally {
      readers.dispose();
    }
  }

  return {
    run,
    runNativeReport,
    prepareNativeTrace,
    async traceInput(filename: string, args: Record<string, unknown>, operation: AbortSignal) {
      if (/\.nce$/i.test(filename)) {
        const result = await runNativeReport(filename, operation);
        return prepareNativeTrace(result, Number(args.difference ?? 0), operation, {
          rule: args.rule as string | undefined,
          reference: args.referenceProject as string | undefined,
          candidate: args.candidateProject as string | undefined,
        });
      }
      const project = await readComparisonInput(filename, operation);
      if (!project) throw Error("Choose a waveform comparison project.");
      const difference = Number(args.difference ?? 0);
      const result = await run(project, operation, project.ncompareRule ? undefined : difference + 1);
      return result.nativeReport && result.differences[difference]
        ? prepareNativeTrace(result, difference, operation, {
          reference: typeof args.referenceProject === "string" ? args.referenceProject : project.reference,
          candidate: typeof args.candidateProject === "string" ? args.candidateProject : project.candidate,
        })
        : { project, result };
    },
    async fromTool(
      workspace: string,
      args: Record<string, unknown>,
      signal: AbortSignal,
    ) {
      const filename = resolve(workspace, String(args.project));
      const limit = args.limit as number | undefined;
      const engine = args.engine === "workbench" ? "workbench" : undefined;
      if (engine && /\.nce$/i.test(filename))
        throw Error("Use the original rule or comparison project to run a Workbench comparison.");
      const result = /\.nce$/i.test(filename)
        ? await runNativeReport(filename, signal, limit)
        : await runInput(filename, signal, limit, engine);
      return args.format === "text"
        ? { project: filename, text: comparisonReport(result) }
        : { project: filename, ...result };
    },
  };

  async function runInput(filename: string, signal: AbortSignal, limit?: number, engine?: "workbench") {
    const project = await readComparisonInput(filename, signal);
    if (!project) throw Error("Choose a waveform comparison project.");
    return run(project, signal, limit, engine);
  }

  async function prepareNativeTrace(
    report: ComparisonResult, difference: number, operation: AbortSignal,
    files: { rule?: string; reference?: string; candidate?: string; chooseRule?: () => Promise<string | undefined> } = {},
  ): Promise<{ result: ComparisonResult; project: ComparisonProject }> {
    const native = report.nativeReport;
    const seed = report.differences[difference];
    if (!native || !seed || seed.nativeCode !== 510)
      throw Error("Choose a Verdi value mismatch (510) to trace.");
    const base = dirname(native.path);
    let rule = files.rule;
    if (!rule) {
      const candidates = [native.rule && resolve(base, native.rule), native.path.replace(/\.nce$/i, ".ncr")];
      for (const candidate of candidates) {
        if (candidate && await stat(candidate).then(info => info.isFile(), () => false)) {
          rule = candidate;
          break;
        }
      }
      rule ??= await files.chooseRule?.();
    }
    if (!rule || !/\.ncr$/i.test(rule)) throw Error("Provide the original .ncr rule to trace this report.");
    const compiled = await compileNCompareRule(resolve(base, rule), operation);
    const original = compiled.project;
    const verify = async (filename: string, side: "reference" | "candidate") => {
      const [waveform, expected] = await Promise.all([
        comparisonWaveform(filename).then(realpath), realpath(report[side].path),
      ]);
      if (waveform !== expected) throw Error("The " + side + " waveform differs from the one recorded in the report.");
    };
    await Promise.all([verify(original.reference, "reference"), verify(original.candidate, "candidate")]);
    const project = { ...original,
      reference: files.reference ? resolve(base, files.reference) : original.reference,
      candidate: files.candidate ? resolve(base, files.candidate) : original.candidate,
    };
    await Promise.all([verify(project.reference, "reference"), verify(project.candidate, "candidate")]);

    if (original.ncompareRule) {
      const pair = report.pairs[seed.pair];
      const signature = native.pairSettings?.[seed.pair];
      const installation = configFor(report.reference.path).get<string>("verdiHome") || process.env.VERDI_HOME || process.env.NOVAS_HOME;
      const declarations = compiled.pairCommands.filter(selection => {
        const reference = comparisonSelection(pair.reference).name;
        const requested = comparisonSelection(selection.reference).name;
        return selection.pattern || (selection.scope
          ? reference.toLowerCase().startsWith(requested.toLowerCase() + ".")
          : reference.toLowerCase() === requested.toLowerCase() &&
            comparisonSelection(pair.candidate).name.toLowerCase() ===
              comparisonSelection(selection.candidate).name.toLowerCase());
      });
      const matches = new Map<string, { prefix: typeof compiled.commands; shift?: string; delimiter: string }>();
      const reproduces = (replay: ComparisonResult) => replay.differences.some(row => {
        const names = replay.pairs[row.pair];
        return row.nativeCode === seed.nativeCode && names.reference === pair.reference && names.candidate === pair.candidate &&
          row.startFs === seed.startFs && row.endFsExclusive === seed.endFsExclusive &&
          row.candidateStartFs === seed.candidateStartFs && row.candidateEndFsExclusive === seed.candidateEndFsExclusive &&
          row.referenceValue === seed.referenceValue && row.candidateValue === seed.candidateValue &&
          JSON.stringify(replay.nativeReport?.pairSettings?.[row.pair]) === JSON.stringify(signature);
      });
      // Try the declaration alone, then keep its preceding pairs if the
      // native trigger cursor requires the original comparison order.
      for (const keepPreviousPairs of [false, true]) {
        for (const selection of declarations) {
          const preceding = compiled.commands.slice(0, selection.index);
          if (keepPreviousPairs && !preceding.some(row => row.command === "cmpSetSignalPair")) continue;
          const prefix = keepPreviousPairs ? preceding : preceding.filter(row => row.command !== "cmpSetSignalPair");
          const { shift, delimiter } = selection;
          const selectionKey = JSON.stringify([prefix, shift, delimiter]);
          if (matches.has(selectionKey)) continue;
          const replay = await withNativeNCompareReport([
            ...prefix, compiled.commands[selection.index], { command: "cmpCompare", args: [] },
          ], installation, operation, filename => readNCompareReport(filename, operation, 10000));
          if (reproduces(replay)) matches.set(selectionKey, { prefix, shift, delimiter });
        }
        if (matches.size) break;
      }
      if (matches.size !== 1) throw Error(matches.size ?
        "Several combined trigger settings reproduce this report row." :
        "The original combined trigger rule does not reproduce this report row.");
      const selected = matches.values().next().value!;
      const compareNativeFanIn: NonNullable<ComparisonResult["compareNativeFanIn"]> = async (pairs, signal) => {
        const endpoint = (name: string) => "@" + (selected.delimiter === "/" ? name.replaceAll(".", "/") : name);
        const differences: ComparisonResult["differences"] = [];
        const issues: ComparisonResult["issues"] = [];
        let truncated = false;
        // Give every upstream pair the same preceding trigger context.
        for (let first = 0; first < pairs.length; first += 4) {
          const outcomes = await Promise.allSettled(pairs.slice(first, first + 4).map(({ reference, candidate }) =>
            withNativeNCompareReport([
              ...selected.prefix,
              { command: "cmpSetSignalPair", args: [endpoint(reference), endpoint(candidate),
                ...(selected.shift ? ["-shift", selected.shift + "fs"] : [])] },
              { command: "cmpCompare", args: [] },
            ], installation, signal, filename => runNativeReport(filename, signal, 10000))));
          signal.throwIfAborted();
          for (const [position, outcome] of outcomes.entries()) {
            const pair = first + position;
            if (outcome.status === "rejected") {
              issues.push({ pair, reason: String(outcome.reason) });
              continue;
            }
            truncated ||= outcome.value.truncated;
            const requested = pairs[pair];
            for (const row of outcome.value.differences) {
              const names = outcome.value.pairs[row.pair];
              if (names.reference === requested.reference && names.candidate === requested.candidate)
                differences.push({ ...row, pair });
            }
            for (const message of outcome.value.nativeReport?.messages ?? [])
              if (message.code === "101" || message.code === "201") issues.push({ pair, reason: message.text });
          }
        }
        differences.sort((left, right) => BigInt(left.startFs) < BigInt(right.startFs) ? -1 :
          BigInt(left.startFs) > BigInt(right.startFs) ? 1 : left.pair - right.pair);
        return { ...report, pairs, differences, issues, truncated, nativeReport: undefined };
      };
      return { project, result: { ...report, compareNativeFanIn,
        nativeReport: { ...native, combinedTriggers: true, resolvedRule: resolve(base, rule) } } };
    }

    const replay = await run(project, operation, 1);
    const reported = comparisonSettingsFor(report, seed.pair);
    const pair = report.pairs[seed.pair];
    const matches = new Map<string, ReturnType<typeof comparisonSettingsFor>>();
    const nativeWindows = reported.windows ?? [];
    const readers = createReaders(operation);
    const sources = new Map<string, ReturnType<typeof readers.open>>();
    async function sameEndpoint(side: "reference" | "candidate", name: string) {
      if (name === pair[side]) return true;
      if (comparisonSelection(name).name !== comparisonSelection(pair[side]).name) return false;
      const file = report[side].path;
      let source = sources.get(file);
      if (!source) {
        source = readers.open(file);
        sources.set(file, source);
      }
      const { backend } = await source;
      const [a, b] = await Promise.all([name, pair[side]].map(endpoint => findComparisonSignal(backend, endpoint)));
      const slice = (signal: typeof a) => signal.slice && signal.width !== signal.slice.width ? signal.slice : undefined;
      return a.id === b.id && a.width === b.width && JSON.stringify(slice(a)) === JSON.stringify(slice(b));
    }
    try {
      for (const [index, candidate] of replay.pairs.entries()) {
        if (!await sameEndpoint("reference", candidate.reference) || !await sameEndpoint("candidate", candidate.candidate)) continue;
        const group = comparisonSettingsFor(replay, index);
        const { options } = group;
        if (BigInt(options.candidateOffsetFs ?? "0") !== BigInt(reported.alignment.candidateOffsetFs ?? "0") ||
            (options.digitalSampling === "ordered") !== (reported.digitalSampling === "ordered") ||
            Boolean(options.ignoreX) !== reported.options.ignoreX || Boolean(options.ignoreZ) !== reported.options.ignoreZ ||
            (options.edgeTolerance?.earlyFs ?? "0") !== reported.options.edgeTolerance?.earlyFs ||
            (options.edgeTolerance?.lateFs ?? "0") !== reported.options.edgeTolerance?.lateFs)
          continue;
        const triggers = native.pairTriggers[seed.pair];
        if (triggers.some((trigger, side) => {
          const rule = side ? options.trigger?.candidate : options.trigger?.reference;
          return trigger.clock !== Boolean(rule && "clock" in rule) ||
            trigger.cycle !== Boolean(rule && "periodFs" in rule) || trigger.condition !== Boolean(options.condition);
        })) continue;
        const declared = options.timeWindows ?? [{}];
        if (declared.length !== nativeWindows.length || declared.some((window, index) => {
          const reference = nativeWindows[index].reference;
          const replayed = group.windows?.find(row => row.index === index)?.reference;
          return (window.startFs !== undefined && window.startFs !== reference.startFs && replayed?.startFs !== reference.startFs) ||
            (window.endFs !== undefined && window.endFs !== reference.endFs && replayed?.endFs !== reference.endFs);
        })) continue;
        matches.set(JSON.stringify([options, group.alignment]), group);
      }
    } finally {
      readers.dispose();
    }
    if (matches.size !== 1) throw Error(matches.size ?
      "The original rule contains several settings for this report row." :
      "The original rule does not reproduce this report row's signal pair and comparison settings.");
    const settings = matches.values().next().value!;
    const groups = report.groups!.map(group => group.firstPair === seed.pair ? {
      ...group, options: settings.options, alignment: settings.alignment, digitalSampling: settings.digitalSampling,
    } : group);
    return { project, result: { ...report, groups, digitalSampling: settings.digitalSampling,
      nativeReport: { ...native, resolvedRule: resolve(base, rule) } } };
  }
}

export type ComparisonResult = Awaited<ReturnType<typeof compareWaveforms>> & {
  reference: { path: string; project: string; scale: string };
  candidate: { path: string; project: string; scale: string };
  nativeReport?: NCompareReportSummary;
  compareNativeFanIn?: (pairs: ComparisonResult["pairs"], operation: AbortSignal) => Promise<ComparisonResult>;
};

export function comparisonSettingsFor(result: ComparisonResult, pair: number) {
  return result.groups?.find(group => pair >= group.firstPair && pair < group.firstPair + group.pairCount) ?? result;
}

export function referenceWindowFor(result: ComparisonResult, difference: ComparisonResult["differences"][number]) {
  const settings = comparisonSettingsFor(result, difference.pair);
  return settings.windows?.find(({ index }) => index === difference.window)?.reference ?? settings.range;
}

export function comparisonPlotRange(start: bigint, end: bigint, window: bigint) {
  const [lower, upper] = start <= end ? [start, end] : [end, start];
  const padding = upper - lower + window / 40n + 1n;
  return { start: lower - padding, end: upper + padding };
}

export function comparisonReport(result: ComparisonResult) {
  const failed = result.ruleDiagnostics?.length || result.nativeReport?.messages.some(item => item.code === "101");
  const hasCandidateIntervals = result.differences.some(row => row.candidateStartFs !== undefined);
  const hasChangeOrders = result.differences.some(row => row.changeOrders !== undefined);
  const hasNativeChangeEvidence = result.differences.some(row => row.nativeChangeEvidence !== undefined);
  const lines = [
    "Reference " + result.reference.project,
    "Candidate " + result.candidate.project,
    ...(result.nativeReport ? ["Verdi nCompare report " + result.nativeReport.path,
      "Compared signals " + result.nativeReport.comparedSignals,
      "Mismatched signals " + result.nativeReport.mismatchedSignals,
      "Mismatch records " + result.nativeReport.mismatches] : []),
    ...(result.windows?.length
      ? result.windows.map(({ index, reference, candidate }) =>
        "Window " + (index + 1) + " reference " + reference.startFs + "–" + reference.endFs +
        " fs, candidate " + (candidate ? candidate.startFs + "–" + candidate.endFs + " fs" : "no samples"))
      : [result.range
        ? "Range " + result.range.startFs + "–" + result.range.endFs + " fs"
        : failed ? result.nativeReport ? "" : "Compared signals 0" : "No overlapping time range"]),
    "Result " + (failed ? "failed" : result.complete ? "complete" : "partial"),
    "Alignment " + JSON.stringify(result.alignment),
    "Digital sampling " + result.digitalSampling,
    "Comparison options " + JSON.stringify(result.options),
    ...(result.groups?.map((group, index) =>
      "Group " + (index + 1) + " " + JSON.stringify(group)) ?? []),
    "",
    "Start (fs)\tEnd exclusive (fs)\tReference tick\tCandidate tick\tReference signal\tCandidate signal\tReference value\tCandidate value\tCycle (zero-based)\tReference ordered changes\tCandidate ordered changes" +
      (result.windows || result.groups ? "\tWindow" : "") +
      (hasCandidateIntervals ? "\tCandidate start (fs)\tCandidate end exclusive (fs)" : "") +
      (hasChangeOrders ? "\tReference change order\tCandidate change order" : "") +
      (hasNativeChangeEvidence ? "\tReference change evidence\tCandidate change evidence" : "") +
      (result.nativeReport ? "\tVerdi code" : ""),
  ];
  for (const row of result.differences) {
    const pair = result.pairs[row.pair];
    lines.push(
      [
        row.startFs,
        row.endFsExclusive,
        row.referenceTick,
        row.candidateTick,
        pair.reference,
        pair.candidate,
        row.referenceValue,
        row.candidateValue,
        row.cycle ?? "",
        row.orderedChanges ? JSON.stringify(row.orderedChanges.reference) : "",
        row.orderedChanges ? JSON.stringify(row.orderedChanges.candidate) : "",
        ...(result.windows || result.groups ? [row.window === undefined ? "" : row.window + 1] : []),
        ...(hasCandidateIntervals ? [row.candidateStartFs ?? "", row.candidateEndFsExclusive ?? ""] : []),
        ...(hasChangeOrders ? [row.changeOrders?.reference ?? "", row.changeOrders?.candidate ?? ""] : []),
        ...(hasNativeChangeEvidence ? ["reference", "candidate"].map(side => {
          const evidence = row.nativeChangeEvidence?.[side as "reference" | "candidate"];
          return evidence ? JSON.stringify(evidence) : "";
        }) : []),
        ...(result.nativeReport ? [row.nativeCode ?? ""] : []),
      ].join("\t"),
    );
  }
  if (result.stabilityViolations?.length) {
    lines.push("", "Stability violations",
      "Side\tSignal\tCheck\tWindow start (fs)\tWindow end (fs)\tSample (fs)\tChange (fs)");
    for (const row of result.stabilityViolations)
      lines.push([row.side, result.pairs[row.pair][row.side], row.kind,
        row.startFs, row.endFs, row.sampleFs, row.changeFs].join("\t"));
  }
  if (result.conditionExhaustions.length) {
    lines.push("", "Condition trigger exhaustion (533)",
      "Side\tSignal\tStart (fs)\tEnd (fs)\tStart tick\tWindow");
    for (const row of result.conditionExhaustions)
      lines.push([row.side, result.pairs[row.pair][row.side], row.startFs, row.endFs,
        row.startTick, row.window === undefined ? "" : row.window + 1].join("\t"));
  }
  if (result.issues.length) {
    lines.push("", "Comparison gaps");
    for (const issue of result.issues)
      lines.push([issue.pair + 1, issue.side ?? "", issue.reason].join("\t"));
  }
  if (result.nativeReport?.messages.length) {
    lines.push("", "Verdi messages");
    for (const item of result.nativeReport.messages)
      lines.push([item.code, item.line, item.text].join("\t"));
  }
  if (result.ruleDiagnostics?.length) {
    lines.push("", "Comparison rule errors");
    for (const item of result.ruleDiagnostics)
      lines.push([item.code, item.line, item.side, item.clock, item.text].join("\t"));
  }
  if (result.truncated)
    lines.push("", "Only the earliest differences are listed.");
  if (result.mappingIssues.length) {
    lines.push("", "Scope mapping gaps");
    for (const issue of result.mappingIssues)
      lines.push(
        [
          issue.rule + 1,
          issue.side ?? "",
          issue.signal ?? "",
          issue.reason,
        ].join("\t"),
      );
    if (result.omittedMappingIssues)
      lines.push("Additional mapping gaps " + result.omittedMappingIssues);
  }
  return lines.join("\n") + "\n";
}
