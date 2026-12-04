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
import { compareWaveforms, femtosecondsPerTick, findComparisonSignal, nativeOutOfWindowValue, type CompareSource,
  type ComparisonMeasurements, type NativeChangeEvidence } from "./wave-compare";
import { recordedChangeMatches } from "./wave-ordered-projection";
import { readWaveProject } from "./project";
import { VerilatorDesign } from "./verilator";
import type { Metadata } from "./shared/protocol";
import {
  comparisonWaveform,
  comparisonSelection,
  coordinateEndpoint,
  declaredNCompareClockGate,
  zeroPeriodCondition,
  type ComparisonProject,
} from "./wave-compare-project";
import { compileNCompareRule, compileNCompareRules, readComparisonInput } from "./wave-ncompare";
import { ncompareMixedTimeUnitsWarning, readNCompareReport, readNCompareReports, type NCompareReportSummary } from "./wave-ncompare-report";
import { withNativeNCompareReport, withNCompareRuleFile } from "./wave-ncompare-native";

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
      if (!native.project.ncompareRule) throw Error("The saved rule no longer requires Verdi nCompare. Reimport the rule.");
      const expected = await Promise.all([native.project.reference, native.project.candidate].map(file => realpath(file)));
      const actual = await Promise.all(filenames.map(file => realpath(file)));
      if (expected.some((file, index) => file !== actual[index]))
        throw Error("The native rule and comparison project name different waveforms.");
      const portableRule = (native.project.groups ?? [native.project])
        .every(group => zeroPeriodCondition(group) || declaredNCompareClockGate(group));
      if (engine === "workbench" || portableRule && filenames.some(file => !isFsdb(file))) {
        if (native.strength) throw Error("Strength comparison requires Verdi nCompare.");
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
        result.nativeReport.combinedTriggers = native.combinedTriggers;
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
    return enrichNativeReport(await readNCompareReport(filename, signal, limit), signal);
  }

  async function runNativeReports(filename: string, signal: AbortSignal, limit?: number, pair?: unknown) {
    const reports = await readNCompareReports(filename, signal, limit);
    const selected = selectWaveformPair(reports, pair);
    for (const report of selected) {
      signal.throwIfAborted();
      await enrichNativeReport(report, signal);
    }
    return selected;
  }

  function selectWaveformPair<T>(sections: T[], pair: unknown) {
    if (pair === undefined) return sections;
    if (typeof pair !== "number" || !Number.isSafeInteger(pair) || !sections[pair])
      throw Error("Specify a valid zero-based nCompare waveform pair.");
    return [sections[pair]];
  }

  async function runNativeRuleCommands(
    commands: Awaited<ReturnType<typeof compileNCompareRules>>["commands"],
    reference: string, signal: AbortSignal, limit?: number, pair?: number,
  ) {
    const installation = configFor(reference).get<string>("verdiHome") || process.env.VERDI_HOME || process.env.NOVAS_HOME;
    return withNativeNCompareReport(commands, installation, signal, report => runNativeReports(report, signal, limit, pair));
  }

  async function runRuleFile(filename: string, signal: AbortSignal, limit?: number, engine?: "workbench", pair?: unknown) {
    return runCompiledRule(filename, await compileNCompareRules(filename, signal), signal, limit, engine, pair);
  }

  async function runCompiledRule(filename: string, { sections, commands }: Awaited<ReturnType<typeof compileNCompareRules>>,
    signal: AbortSignal, limit?: number, engine?: "workbench", pair?: unknown,
  ) {
    const selected = selectWaveformPair(sections, pair);
    const needsNative = selected.some(section => section.comparisonCount > 1 ||
      sections.length > 1 && section.project.ncompareRule);
    if (needsNative && engine === "workbench") {
      if (selected.some(section => section.comparisonCount > 1))
        throw Error("Repeated cmpCompare on the same open waveforms requires Verdi nCompare.");
    } else if (needsNative) {
      const ordinal = pair === undefined ? undefined : sections.indexOf(selected[0]);
      const replay = ordinal === undefined ? commands : commands.slice(0, selected[0].commandStart + selected[0].commands.length);
      const reports = await runNativeRuleCommands(replay, selected[0].project.reference, signal, limit, ordinal);
      for (const result of reports) {
        const summary = result.nativeReport!;
        summary.path = summary.rule = filename;
        for (const message of summary.messages)
          if (message.line) message.line = commands[message.line - 1]?.line ?? message.line;
      }
      return reports;
    }
    const results = [];
    for (const { project, mixedTriggers } of selected) {
      if (sections.length > 1 && project.ncompareRule) {
        const portable = (project.groups ?? [project]).every(group => zeroPeriodCondition(group) || declaredNCompareClockGate(group));
        if (!portable || mixedTriggers) throw Error("The selected rule section requires Verdi nCompare.");
        const { ncompareRule: _rule, ...options } = project;
        results.push(await run(options, signal, limit, engine));
      } else {
        results.push(await run(project, signal, limit, engine));
      }
    }
    return results;
  }

  async function enrichNativeReport(result: ComparisonResult, signal: AbortSignal): Promise<ComparisonResult> {
    await inspectNativeOutOfWindowValues(result, signal);
    if (!result.groups?.some(group => group.digitalSampling === "ordered")) return result;
    const rows = result.differences.filter(row => row.nativeCode === 510 &&
      result.groups?.[row.pair]?.digitalSampling === "ordered");
    const readers = createReaders(signal);
    const sides = ["reference", "candidate"] as const;
    try {
      const evidence = await Promise.allSettled(sides.map(async side => {
        const input = result[side];
        const source = await readers.open(input.path);
        if (!source.meta.supportsOrderedHistory) return { ordered: false, rows: [] };
        if (!rows.length) return { ordered: true, rows: [] };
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
        return { ordered: true, rows: output };
      }));
      signal.throwIfAborted();
      const [reference, candidate] = evidence;
      if (reference.status === "fulfilled" && candidate.status === "fulfilled" &&
          (!reference.value.ordered || !candidate.value.ordered)) {
        result.orderedHistory = { reference: reference.value.ordered, candidate: candidate.value.ordered };
      }
      const matchAt = (side: number, index: number): NativeChangeEvidence => {
        const outcome = evidence[side];
        return outcome.status === "fulfilled" ? outcome.value.rows[index] ??
          { status: "unavailable", reason: "The waveform reader has no ordered history." } :
          { status: "unavailable", reason: String(outcome.reason) };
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

  async function signalLanguages(result: ComparisonResult, side: "reference" | "candidate", signal: AbortSignal) {
    const indices = [...new Set(result.differences.map(row => row.pair))];
    const languages: Record<number, "verilog" | "vhdl"> = {};
    if (!indices.length) return languages;
    const readers = createReaders(signal);
    try {
      const { backend } = await readers.open(result[side].path);
      const descriptors = new Map<string, ReturnType<typeof findComparisonSignal>>();
      for (let offset = 0; offset < indices.length; offset += 32) {
        signal.throwIfAborted();
        const resolved = await Promise.all(indices.slice(offset, offset + 32).map(async index => {
          const name = result.pairs[index][side];
          if (!descriptors.has(name)) descriptors.set(name, findComparisonSignal(backend, name));
          const descriptor = await descriptors.get(name)?.catch(() => undefined);
          return descriptor ? [{ index, descriptor }] : [];
        }));
        const batch = resolved.flat();
        if (!batch.length) continue;
        for (const { index, descriptor } of batch) {
          if (descriptor.vhdlAggregate) languages[index] = "vhdl";
        }
        const values = await backend.request("hdlLanguages", {
          descriptors: batch.map(({ descriptor: { id, scope, name } }) => ({ id, scope, name })),
        });
        for (const [index, language] of values.entries())
          if (language === "verilog" || language === "vhdl") languages[batch[index].index] = language;
      }
    } catch (error) {
      signal.throwIfAborted();
      log("Unable to read HDL language for " + result[side].path + ". " + String(error));
    } finally {
      readers.dispose();
    }
    return languages;
  }

  return {
    run,
    signalLanguages,
    runNativeReport,
    runNativeReports,
    runRuleFile,
    prepareNativeTrace,
    regressionInput,
    async traceInput(filename: string, args: Record<string, unknown>, operation: AbortSignal) {
      if (/\.nce$/i.test(filename)) {
        const result = args.waveformPair === undefined ? await runNativeReport(filename, operation) :
          (await runNativeReports(filename, operation, undefined, args.waveformPair))[0];
        return prepareNativeTrace(result, Number(args.difference ?? 0), operation, {
          rule: args.rule as string | undefined,
          reference: args.referenceProject as string | undefined,
          candidate: args.candidateProject as string | undefined,
        });
      }
      if (/\.ncr$/i.test(filename)) {
        const difference = Number(args.difference ?? 0);
        const results = await runRuleFile(filename, operation, undefined, undefined, args.waveformPair);
        if (results.length !== 1) throw Error("Choose a waveform pair from the nCompare rule.");
        const result = results[0];
        if (result.nativeReport && result.differences[difference]) {
          return prepareNativeTrace(result, difference, operation, {
            reference: args.referenceProject as string | undefined,
            candidate: args.candidateProject as string | undefined,
          });
        }
        const { project } = await compileNCompareRule(filename, operation, args.waveformPair as number | undefined);
        return { project, result };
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
      if (!/\.nc[er]$/i.test(filename) && args.waveformPair !== undefined)
        throw Error("Waveform pair selection requires an nCompare report or rule.");
      const results = /\.nce$/i.test(filename)
        ? await runNativeReports(filename, signal, limit, args.waveformPair)
        : /\.ncr$/i.test(filename) ? await runRuleFile(filename, signal, limit, engine, args.waveformPair)
        : [await runInput(filename, signal, limit, engine)];
      return comparisonReportOutput(filename, results, args.format === "text");
    },
  };

  async function runInput(filename: string, signal: AbortSignal, limit?: number, engine?: "workbench") {
    const project = await readComparisonInput(filename, signal);
    if (!project) throw Error("Choose a waveform comparison project.");
    return run(project, signal, limit, engine);
  }

  async function matchesWaveforms(
    project: Pick<ComparisonProject, "reference" | "candidate">,
    reference: string,
    candidate: string,
  ) {
    const [left, right, expectedLeft, expectedRight] = await Promise.all(
      [project.reference, project.candidate, reference, candidate].map(file => comparisonWaveform(file).then(realpath)),
    );
    return left === expectedLeft && right === expectedRight;
  }

  async function matchingRules(rule: Awaited<ReturnType<typeof compileNCompareRules>>,
    reference: string, candidate: string, signal: AbortSignal) {
    const matches = [];
    for (const [index, section] of rule.sections.entries()) {
      signal.throwIfAborted();
      if (await matchesWaveforms(section.project, reference, candidate).catch(() => false))
        matches.push(index);
    }
    return matches;
  }

  async function findNativeRule(native: NCompareReportSummary) {
    const base = dirname(native.path);
    for (const candidate of [native.rule && resolve(base, native.rule), native.path.replace(/\.nce$/i, ".ncr")]) {
      if (candidate && /\.ncr$/i.test(candidate) && await stat(candidate).then(info => info.isFile(), () => false))
        return candidate;
    }
  }

  async function regressionInput(filename: string, reference: string, candidate: string, signal: AbortSignal) {
    const reportInput = /\.nce$/i.test(filename);
    let project: ComparisonProject;
    let result: ComparisonResult;
    if (reportInput) {
      const reports = await readNCompareReports(filename, signal);
      const matches = [];
      for (const item of reports) {
        if (await matchesWaveforms({ reference: item.reference.path, candidate: item.candidate.path }, reference, candidate)
          .catch(() => false)) matches.push(item);
      }
      if (matches.length !== 1) return;
      result = await enrichNativeReport(matches[0], signal);
      project = { reference, candidate, pairs: result.pairs };
    } else if (/\.ncr$/i.test(filename)) {
      const compiled = await compileNCompareRules(filename, signal);
      const matches = await matchingRules(compiled, reference, candidate, signal);
      if (matches.length !== 1) return;
      const [index] = matches;
      const section = compiled.sections[index];
      project = { ...section.project, reference, candidate };
      if (section.comparisonCount === 1 && (compiled.sections.length === 1 || !section.project.ncompareRule))
        result = await run(project, signal);
      else
        [result] = await runCompiledRule(filename, compiled, signal, undefined, undefined, index);
    } else {
      const input = await readComparisonInput(filename, signal);
      if (!input || input.reference !== reference || input.candidate !== candidate) return;
      project = { ...input, reference, candidate };
      result = await run(project, signal);
    }
    const report = result.nativeReport;
    const needsSamples = result.differences.some(row => needsNativeSample(result, row));
    if (!report || !needsSamples) return { project, result };
    const rule = await findNativeRule(report);
    if (!rule) return { project, result };
    try {
      const compilation = await compileNCompareRules(rule, signal);
      const matches = await matchingRules(compilation, reference, candidate, signal);
      const ordinal = report.waveformPair;
      const index = ordinal !== undefined && matches.includes(ordinal) ? ordinal : matches.length === 1 ? matches[0] : undefined;
      if (index === undefined) return { project, result };
      const bound = { ...compilation.sections[index].project, reference, candidate };
      return { project, result: await verifyNativeSamples(result, bound, signal, reportInput, undefined, compilation, index) };
    } catch (error) {
      signal.throwIfAborted();
      log("Unable to load the original comparison rule: " + String(error));
      return { project, result };
    }
  }

  async function verifyNativeSamples(result: ComparisonResult, bound: ComparisonProject, signal: AbortSignal,
    reportInput: boolean, selected?: number, compilation?: Awaited<ReturnType<typeof compileNCompareRules>>,
    sectionIndex?: number): Promise<ComparisonResult> {
    try {
      const section = sectionIndex === undefined ? undefined : compilation?.sections[sectionIndex];
      if (section && section.comparisonCount > 1 && compilation && bound.ncompareRule && sectionIndex !== undefined) {
        const archived = reportInput ? (await runCompiledRule(bound.ncompareRule, compilation,
          signal, undefined, undefined, sectionIndex))[0] : result;
        if (!archived.complete) return result;
        const verified = new Map<number, ComparisonResult["differences"][number] | undefined>();
        let previous = new Map<string, number>();
        for (const [position, { project, comparisonCommand }] of section.rounds.entries()) {
          const replayed = position === section.rounds.length - 1 ? archived :
            (await runNativeRuleCommands(compilation.commands.slice(0, comparisonCommand + 1),
              bound.reference, signal, 10000, sectionIndex))[0];
          if (!replayed.complete) return result;
          const current = nativeSampleCounts(replayed);
          const groups = project.groups ?? [project];
          const supported = groups.some(group => group.condition && group.trigger) &&
            groups.every(group => !group.condition || !group.trigger ||
              zeroPeriodCondition(group) || declaredNCompareClockGate(group));
          if (!supported) {
            previous = current;
            continue;
          }
          const added = new Set([...current].filter(([key, count]) => count === 1 && !previous.has(key)).map(([key]) => key));
          previous = current;
          const { ncompareRule: _native, ...options } = project;
          const replay = await run({ ...options, reference: bound.reference, candidate: bound.candidate },
            signal, undefined, "workbench");
          const checked = await applyVerifiedSamples(result, replay, archived, signal, selected, true);
          for (const [index, row] of checked.differences.entries()) {
            if (row === result.differences[index] || !added.has(nativeSampleKey(result, result.differences[index]))) continue;
            verified.set(index, verified.has(index) ? undefined : row);
          }
        }
        const differences = result.differences.map((row, index) => verified.get(index) ?? row);
        return { ...result, differences, firstDifference: differences[0] ?? null };
      }
      const scoped = Boolean(compilation && compilation.sections.length > 1);
      const { ncompareRule, ...portable } = bound;
      if (scoped && (section?.mixedTriggers ||
          !(bound.groups ?? [bound]).every(group => zeroPeriodCondition(group) || declaredNCompareClockGate(group)))) return result;
      const replay = await run(scoped ? portable : bound, signal, undefined, "workbench");
      const replayedReport = !reportInput ? result : scoped && compilation && ncompareRule
        ? (await runCompiledRule(ncompareRule, compilation, signal, undefined, undefined, sectionIndex))[0]
        : await run(bound, signal);
      return await applyVerifiedSamples(result, replay, replayedReport, signal, selected);
    } catch (error) {
      signal.throwIfAborted();
      log("Unable to verify samples with the original comparison rule: " + String(error));
      return result;
    }
  }

  async function applyVerifiedSamples(result: ComparisonResult, replay: ComparisonResult, replayedReport: ComparisonResult,
    signal: AbortSignal, selected?: number, strict = false): Promise<ComparisonResult> {
    if (replay.truncated || replay.ruleDiagnostics?.length || !replay.differences.length) return result;
    const readers = createReaders(signal);
    const aliases = await Promise.all((["reference", "candidate"] as const).map(async side => {
      const names = new Set([...result.pairs, ...replay.pairs].map(pair => pair[side]));
      const fullRanges = [...names].filter(name => {
        const selection = comparisonSelection(name);
        return selection.range && names.has(selection.name);
      });
      const aliases = new Map<string, string>();
      if (!fullRanges.length) return aliases;
      const { backend } = await readers.open(result[side].path);
      for (const name of fullRanges) {
        signal.throwIfAborted();
        try {
          const { width, slice } = await findComparisonSignal(backend, name);
          if (slice && "offset" in slice && slice.offset === 0 && slice.width === width)
            aliases.set(name, comparisonSelection(name).name);
        } catch (error) {
          signal.throwIfAborted();
          log("Unable to resolve comparison endpoint " + name + ": " + String(error));
        }
      }
      return aliases;
    })).finally(() => readers.dispose());
    const canonicalPair = (comparison: ComparisonResult, pair: number) => {
      const { reference, candidate } = comparison.pairs[pair];
      return [aliases[0].get(reference) ?? reference, aliases[1].get(candidate) ?? candidate];
    };
    const identity = (comparison: ComparisonResult, row: ComparisonResult["differences"][number]) => JSON.stringify([
      ...canonicalPair(comparison, row.pair),
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
      row.referenceValue, row.candidateValue,
    ]);
    const nativeIdentity = (comparison: ComparisonResult, row: ComparisonResult["differences"][number]) => JSON.stringify([
      comparison.pairs[row.pair], identity(comparison, row), row.nativeCode, comparison.nativeReport?.pairSettings?.[row.pair],
    ]);
    if (!replayedReport.nativeReport || !replayedReport.complete) return result;
    const verified = new Map<string, number | undefined>();
    for (const row of replayedReport.differences) {
      const key = nativeIdentity(replayedReport, row);
      verified.set(key, verified.has(key) ? undefined : row.pair);
    }
    const reportOccurrences = new Map<string, number>();
    for (const row of result.differences) {
      if (row.nativeCode !== 510 || !nativeReportNeedsSample(result, row.pair)) continue;
      const key = identity(result, row);
      reportOccurrences.set(key, (reportOccurrences.get(key) ?? 0) + 1);
    }
    const rows = new Map<string, ComparisonResult["differences"][number] | undefined>();
    for (const row of replay.differences) {
      const { condition, trigger } = comparisonSettingsFor(replay, row.pair).options;
      if (!condition || !trigger) continue;
      const key = identity(replay, row);
      rows.set(key, rows.has(key) ? undefined : row);
    }
    const checkedPairs = new Map<string, boolean>();
    const differences = result.differences.map((row, index) => {
      if ((selected !== undefined && index !== selected) || !needsNativeSample(result, row)) return row;
      const key = identity(result, row);
      const verifiedPair = verified.get(nativeIdentity(result, row));
      if (reportOccurrences.get(key) !== 1 || verifiedPair === undefined) return row;
      const sample = rows.get(key);
      if (!sample || sample.candidateSampleFs === undefined || sample.referenceSampleFs === undefined) return row;
      const { trigger } = comparisonSettingsFor(replay, sample.pair).options;
      const pairedClocks = trigger && "clock" in trigger.reference && "clock" in trigger.candidate;
      if (strict || !replay.complete || pairedClocks) {
        const pairKey = `${row.pair}/${verifiedPair}/${sample.pair}`;
        if (!checkedPairs.has(pairKey)) checkedPairs.set(pairKey, canVerifyReplayPair(replay, sample.pair) &&
          sameFanInRecords(result, pair => pair === row.pair, replay, sample.pair) &&
          (replayedReport === result || sameFanInRecords(replayedReport, pair => pair === verifiedPair, replay, sample.pair)));
        if (!checkedPairs.get(pairKey)) return row;
      }
      return withNativeSample(row, sample);
    });
    const nativeSampleReplay = !replay.complete ? {
      issues: replay.issues.map(({ pair, ...issue }) => ({ ...issue, pair: replay.pairs[pair] })),
      mappingIssues: replay.mappingIssues, omittedMappingIssues: replay.omittedMappingIssues,
      clockGap: replay.alignment.clockGap,
    } : undefined;
    return { ...result, differences, firstDifference: differences[0] ?? null, nativeSampleReplay };
  }

  async function inspectNativeOutOfWindowValues(result: ComparisonResult, signal: AbortSignal) {
    // The archived report and waveforms can identify a reported value seen
    // after the selection. Sample verification still needs the rule.
    const periodicRows = result.differences.flatMap(row => {
      if (row.nativeCode !== 510 || row.window === undefined ||
          !result.nativeReport?.pairTriggers[row.pair]?.every(trigger => trigger.cycle && trigger.condition && !trigger.clock))
        return [];
      const settings = comparisonSettingsFor(result, row.pair);
      if (settings.digitalSampling !== "stable") return [];
      const window = settings.windows?.find(window => window.index === row.window);
      return window ? [{ row, window }] : [];
    });
    if (!periodicRows.length) return;
    const readers = createReaders(signal);
    const sides = ["reference", "candidate"] as const;
    try {
      const evidence = await Promise.allSettled(sides.map(async side => {
        const input = result[side];
        const source = await readers.open(input.path);
        if (femtosecondsPerTick(source.meta.scale) !== femtosecondsPerTick(input.scale))
          throw Error("The waveform time unit differs from the report.");
        const checked = new Map<string, Awaited<ReturnType<typeof nativeOutOfWindowValue>>>();
        const values = [];
        for (const { row, window } of periodicRows) {
          signal.throwIfAborted();
          const anchor = side === "reference" ? row.startFs : row.candidateStartFs;
          const end = window[side]?.endFs;
          if (anchor === undefined || end === undefined) {
            values.push(undefined);
            continue;
          }
          const name = result.pairs[row.pair][side];
          const reported = side === "reference" ? row.referenceValue : row.candidateValue;
          const key = JSON.stringify([name, anchor, end, reported]);
          if (!checked.has(key)) {
            try {
              checked.set(key, await nativeOutOfWindowValue(source, name, BigInt(anchor), BigInt(end), reported, signal));
            } catch (error) {
              signal.throwIfAborted();
              checked.set(key, undefined);
              log("Unable to check the reported value against the waveform: " + String(error));
            }
          }
          values.push(checked.get(key));
        }
        return values;
      }));
      signal.throwIfAborted();
      for (const [index, { row }] of periodicRows.entries()) {
        const values = evidence.flatMap((outcome, side) => {
          const value = outcome.status === "fulfilled" ? outcome.value[index] : undefined;
          return value ? [{ side: sides[side], ...value }] : [];
        });
        if (values.length) row.nativeOutOfWindowValues = values;
      }
    } finally {
      readers.dispose();
    }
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
    const rule = files.rule ?? await findNativeRule(native) ?? await files.chooseRule?.();
    if (!rule || !/\.ncr$/i.test(rule)) throw Error("Provide the original .ncr rule to trace this report.");
    const rulePath = resolve(base, rule);
    const compilation = await compileNCompareRules(rulePath, operation);
    const { sections, commands } = compilation;
    const matchingSections = await matchingRules(compilation, report.reference.path, report.candidate.path, operation);
    const ordinal = native.waveformPair;
    const sectionIndex = sections.length === 1 ? 0 :
      ordinal !== undefined && matchingSections.includes(ordinal) ? ordinal :
      matchingSections.length === 1 ? matchingSections[0] : undefined;
    const compiled = sectionIndex === undefined ? undefined : sections[sectionIndex];
    if (!compiled) throw Error(matchingSections.length ? "Several rule sections match the reported waveforms." :
      "The rule names different waveforms from those recorded in the report.");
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
      if (compiled.comparisonCount > 1 && (nativeSampleCounts(report).get(nativeSampleKey(report, seed)) ?? 0) > 1)
        throw Error("Identical native rows do not identify a unique comparison round.");
      const earlierSections = commands.slice(0, compiled.commandStart);
      const runProbe = async (probe: typeof commands, signal: AbortSignal) =>
        (await runNativeRuleCommands(probe, report.reference.path, signal, 10000, sectionIndex))[0];
      if (needsNativeSample(report, seed)) {
        const fromArchivedReport = !native.combinedTriggers || native.path !== original.ncompareRule;
        report = await verifyNativeSamples(report, project, operation, fromArchivedReport, difference, compilation, sectionIndex);
      }
      const pair = report.pairs[seed.pair];
      const signature = JSON.stringify(native.pairSettings?.[seed.pair]);
      const sameSettings = (result: ComparisonResult, index: number) =>
        JSON.stringify(result.nativeReport?.pairSettings?.[index]) === signature;
      const declarations = compiled.pairCommands.filter(selection => {
        const reference = comparisonSelection(pair.reference).name;
        const requested = comparisonSelection(selection.reference).name;
        return selection.pattern || (selection.scope
          ? reference.toLowerCase().startsWith(requested.toLowerCase() + ".")
          : reference.toLowerCase() === requested.toLowerCase() &&
            comparisonSelection(pair.candidate).name.toLowerCase() ===
              comparisonSelection(selection.candidate).name.toLowerCase());
      });
      const matches = new Map<string, { prefix: typeof compiled.commands; group: number; shift?: string; delimiter: string }>();
      const reproduces = (replay: ComparisonResult) => replay.differences.some(row => {
        const names = replay.pairs[row.pair];
        return row.nativeCode === seed.nativeCode && names.reference === pair.reference && names.candidate === pair.candidate &&
          row.startFs === seed.startFs && row.endFsExclusive === seed.endFsExclusive &&
          row.candidateStartFs === seed.candidateStartFs && row.candidateEndFsExclusive === seed.candidateEndFsExclusive &&
          row.referenceValue === seed.referenceValue && row.candidateValue === seed.candidateValue &&
          sameSettings(replay, row.pair);
      });
      const inheritedSeed = new Map<number, boolean>();
      // Try the declaration alone, then keep its preceding pairs if the
      // native trigger cursor requires the original comparison order.
      for (const keepPreviousPairs of [false, true]) {
        for (const selection of declarations) {
          const preceding = compiled.commands.slice(0, selection.index);
          const block = preceding.findLastIndex(row => row.command === "cmpCompare") + 1;
          if (block && !inheritedSeed.has(block)) {
            const earlier = await runProbe([...earlierSections, ...preceding.slice(0, block)], operation);
            if (!earlier.complete) throw Error("The earlier comparison rounds did not replay completely.");
            inheritedSeed.set(block, reproduces(earlier));
          }
          if (inheritedSeed.get(block)) continue;
          const current = preceding.slice(block);
          if (keepPreviousPairs && !current.some(row => row.command === "cmpSetSignalPair")) continue;
          const prefix = [...earlierSections, ...preceding.slice(0, block),
            ...(keepPreviousPairs ? current : current.filter(row => row.command !== "cmpSetSignalPair"))];
          const { group, shift, delimiter } = selection;
          const selectionKey = JSON.stringify([prefix, group, shift, delimiter]);
          if (matches.has(selectionKey)) continue;
          const replay = await runProbe([
            ...prefix, compiled.commands[selection.index], { command: "cmpCompare", args: [] },
          ], operation);
          if (reproduces(replay)) matches.set(selectionKey, { prefix, group, shift, delimiter });
        }
        if (matches.size) break;
      }
      if (matches.size !== 1) throw Error(matches.size ?
        "Several combined trigger settings reproduce this report row." :
        "The original combined trigger rule does not reproduce this report row.");
      const selected = matches.values().next().value!;
      const compareNativeFanIn: NonNullable<ComparisonResult["compareNativeFanIn"]> = async (pairs, sources, signal, bounds) => {
        const endpoint = (name: string) => "@" + (selected.delimiter === "/" ? name.replaceAll(".", "/") : name);
        const differences: ComparisonResult["differences"] = [];
        const stabilityViolations: ComparisonResult["stabilityViolations"] = [];
        const conditionExhaustions: ComparisonResult["conditionExhaustions"] = [];
        const issues: ComparisonResult["issues"] = [];
        type Probe = { result: ComparisonResult; includes: (index: number) => boolean;
          commands?: { command: string; args: string[] }[] };
        const probes = new Map<number, Probe>();
        const replays = new Map<number, Awaited<ReturnType<typeof replayProbe>>>();
        const hasPreviousPairs = selected.prefix.slice(compiled.commandStart).some(row => row.command === "cmpSetSignalPair");
        const takeRows = ({ result: source, includes }: Probe, pair: number) => {
          const replay = replays.get(pair);
          const samples = new Map<string, ComparisonResult["differences"][number] | undefined>();
          if (replay && "portable" in replay && sameFanInRecords(source, includes, replay.portable, replay.target)) {
            for (const row of replay.portable.differences) {
              if (row.pair !== replay.target) continue;
              const key = nativeDifferenceKey(row);
              samples.set(key, samples.has(key) ? undefined : row);
            }
          }
          const rows = source.differences.filter(row => includes(row.pair));
          const counts = new Map<string, number>();
          for (const row of rows) {
            const key = nativeDifferenceKey(row);
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          for (const row of rows) {
            const key = nativeDifferenceKey(row);
            const sample = counts.get(key) === 1 ? samples.get(key) : undefined;
            if (sample?.candidateSampleFs !== undefined && sample.referenceSampleFs !== undefined) {
              const verified = withNativeSample(row, sample);
              if (sample.cycle !== undefined) verified.cycle = sample.cycle;
              differences.push({ ...verified, pair });
            } else differences.push({ ...row, pair });
          }
          for (const row of source.stabilityViolations) {
            if (includes(row.pair)) stabilityViolations.push({ ...row, pair });
          }
          for (const row of source.conditionExhaustions) {
            if (includes(row.pair)) conditionExhaustions.push({ ...row, pair });
          }
        };
        let truncated = false;
        // Give every upstream pair the same preceding trigger context.
        for (let first = 0; first < pairs.length; first += 4) {
          const outcomes = await Promise.allSettled(pairs.slice(first, first + 4).map(async ({ reference, candidate }) => {
            // Reusing an already compared pair preserves its position in the
            // original rule and avoids duplicate native records for that pair.
            const existing = hasPreviousPairs && report.complete ? report.pairs.flatMap((names, index) =>
              names.reference === reference && names.candidate === candidate && sameSettings(report, index) ? [index] : []) : [];
            if (existing.length === 1) return { result: report, existing: existing[0] };
            const commands = [
              ...selected.prefix,
              { command: "cmpSetSignalPair", args: [endpoint(reference), endpoint(candidate),
                ...(selected.shift ? ["-shift", selected.shift + "fs"] : [])] },
              { command: "cmpCompare", args: [] },
            ];
            const result = await runProbe(commands, signal);
            return { result, commands };
          }));
          signal.throwIfAborted();
          for (const [position, outcome] of outcomes.entries()) {
            const pair = first + position;
            if (outcome.status === "rejected") {
              issues.push({ pair, reason: String(outcome.reason) });
              continue;
            }
            const { result, existing, commands } = outcome.value;
            truncated ||= result.truncated;
            if (existing !== undefined) {
              const includes = (index: number) => index === existing;
              probes.set(pair, { result, includes });
              continue;
            }
            const requested = pairs[pair];
            const includes = (index: number) => {
              if (!hasPreviousPairs) return true;
              const names = result.pairs[index];
              return names.reference === requested.reference && names.candidate === requested.candidate && sameSettings(result, index);
            };
            probes.set(pair, { result, includes, commands });
            for (const message of result.nativeReport?.messages ?? []) {
              // The same clock options are replayed for each fan-in pair.
              const inheritedResolutionWarning = /^The time unit of <[^>]+> is smaller than the time unit <[^>]+> of <(?:golden|secondary)> waveform file\.$/.test(message.text) &&
                native.messages.some(prior => prior.code === "201" && prior.text === message.text);
              if (message.code === "101" || message.code === "201" &&
                  message.text !== ncompareMixedTimeUnitsWarning && !inheritedResolutionWarning)
                issues.push({ pair, reason: message.text });
            }
          }
          await Promise.all(pairs.slice(first, first + 4).map(async (_, position) => {
            const pair = first + position;
            const probe = probes.get(pair);
            if (!probe) return;
            if (probe.result.differences.some(row => probe.includes(row.pair) && needsNativeSample(probe.result, row)))
              replays.set(pair, await replayProbe(pair, probe));
          }));
          for (let pair = first; pair < Math.min(first + 4, pairs.length); pair++) {
            const probe = probes.get(pair);
            if (probe) takeRows(probe, pair);
          }
        }
        async function replayProbe(pair: number, probe: Probe) {
          if (!probe.result.complete || issues.some(issue => issue.pair === pair))
            return { reason: "incompleteNativeFanIn" } as const;
          try {
            const replay = probe.commands
              ? await withNCompareRuleFile(probe.commands, signal, filename => compileNCompareRule(filename, signal, sectionIndex))
              : compiled;
            // Replay the entire rule for its trigger context, then measure only
            // the settings group containing the selected or appended declaration.
            const targetGroup = probe.commands ? replay.pairCommands.at(-1)?.group : selected.group;
            const round = targetGroup === undefined ? undefined : replay.rounds.find(({ firstGroup, groupCount }) =>
              targetGroup >= firstGroup && targetGroup < firstGroup + groupCount);
            if (!round || targetGroup === undefined) return { reason: "nativeSamplingPlanUnavailable" } as const;
            const { project } = round;
            const groupIndex = targetGroup - round.firstGroup;
            const settings = project.groups ?? [project];
            const target = settings[groupIndex];
            if (replay.mixedTriggers || !target?.trigger || !target.condition) {
              return { reason: "nativeSamplingPlanUnavailable" } as const;
            }
            const measurements: ComparisonMeasurements | undefined = bounds && { samples: new Map(), ...bounds };
            const portable = await compareWaveforms(sources.reference, sources.candidate, project, signal, 10000, measurements);
            const names = pairs[pair];
            const group = portable.groups?.[groupIndex];
            const firstPair = group?.firstPair ?? 0;
            const pairCount = group?.pairCount ?? (project.groups ? 0 : portable.pairs.length);
            const targets = portable.pairs.slice(firstPair, firstPair + pairCount).flatMap((row, index) =>
              row.reference === names.reference && row.candidate === names.candidate ? [firstPair + index] : []);
            if (targets.length !== 1 || !canVerifyReplayPair(portable, targets[0]) || measurements?.conditionHistoryGap)
              return { reason: "nativeSamplingReplayMismatch" } as const;
            return { portable, target: targets[0], zeroPeriod: zeroPeriodCondition(target),
              pairedClockSamples: Boolean(declaredNCompareClockGate(target)), measurements } as const;
          } catch (error) {
            signal.throwIfAborted();
            log("Unable to replay native fan-in samples: " + String(error));
            return { reason: "nativeSamplingPlanUnavailable" } as const;
          }
        }
        differences.sort((left, right) => BigInt(left.startFs) < BigInt(right.startFs) ? -1 :
          BigInt(left.startFs) > BigInt(right.startFs) ? 1 : left.pair - right.pair);
        const measureNativeFanIn: NonNullable<ComparisonResult["measureNativeFanIn"]> = async (indices, operation) => {
          const measured: NativeFanInMeasurement[] = [];
          for (const pair of indices) {
            operation.throwIfAborted();
            const probe = probes.get(pair);
            const replay = probe && (replays.get(pair) ?? await replayProbe(pair, probe));
            if (!probe || !replay || "reason" in replay || !replay.measurements) {
              measured.push({ pair, reason: replay?.reason ?? "incompleteNativeFanIn" });
              continue;
            }
            const { portable, target, zeroPeriod, pairedClockSamples, measurements } = replay;
            const completeDuration = measurements.completeStrobeDurations?.has(target);
            const durations = zeroPeriod || completeDuration
              ? measurements.strobeDurations?.get(target) : undefined;
            if (!sameFanInRecords(probe.result, probe.includes, portable, target,
              !zeroPeriod && completeDuration ? durations?.candidateWindows : undefined)) {
              measured.push({ pair, reason: "nativeSamplingReplayMismatch" });
              continue;
            }
            const samples = zeroPeriod || pairedClockSamples ? measurements.samples.get(target) : undefined;
            if (samples?.compared && durations?.compared)
              measured.push({ pair, reason: "mixedNativeSampleMeasures" });
            else if (samples?.compared) measured.push({ pair, measure: samples.measure, total: BigInt(samples.compared),
              mismatch: BigInt(samples.mismatched), missingSamples: samples.missing, unstableSamples: samples.unstable });
            else if (durations?.compared) measured.push({ pair, measure: "durationFs", total: durations.compared,
              mismatch: durations.mismatched });
            else measured.push({ pair, reason: samples || durations ? "noComparableSamples" : "unmeasuredConditionalStrobes" });
          }
          return measured;
        };
        return { ...report, pairs, differences, firstDifference: differences[0] ?? null,
          stabilityViolations, conditionExhaustions, issues, truncated, nativeReport: undefined, measureNativeFanIn };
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
  nativeSampleReplay?: {
    issues: { pair: ComparisonResult["pairs"][number]; side?: "reference" | "candidate"; reason: string }[];
    mappingIssues: ComparisonResult["mappingIssues"];
    omittedMappingIssues: number;
    clockGap: boolean;
  };
  compareNativeFanIn?: (pairs: ComparisonResult["pairs"], sources: { reference: CompareSource; candidate: CompareSource },
    operation: AbortSignal, bounds?: { referenceStartFs: bigint; candidateCutoffFs: bigint }) => Promise<ComparisonResult>;
  measureNativeFanIn?: (indices: number[], operation: AbortSignal) => Promise<NativeFanInMeasurement[]>;
};

type NativeFanInMeasurement = { pair: number; reason: string } | {
  pair: number;
  measure: "pairedSamples" | "analogSamples" | "durationFs";
  total: bigint;
  mismatch: bigint;
  missingSamples?: number;
  unstableSamples?: number;
};

function canVerifyReplayPair(replay: Awaited<ReturnType<typeof compareWaveforms>>, pair: number) {
  if (replay.complete) return true;
  if (replay.truncated || replay.ruleDiagnostics?.length) return false;
  const group = replay.groups?.find(({ firstPair, pairCount }) => pair >= firstPair && pair < firstPair + pairCount);
  if (group?.complete) return true;
  const settings = group ?? replay;
  if (!settings.range || settings.alignment.clockGap || replay.mappingIssues.length || replay.omittedMappingIssues) return false;
  const issues = group ? replay.issues.filter(issue => issue.pair >= group.firstPair && issue.pair < group.firstPair + group.pairCount)
    : replay.issues;
  // An unresolved endpoint is skipped before comparing data or advancing the shared cursor.
  return issues.length > 0 && issues.every(issue => issue.pair !== pair && issue.reason === "missingSignal");
}

function nativeDifferenceKey(row: ComparisonResult["differences"][number], referenceEnd = row.endFsExclusive,
  candidateEnd = row.candidateEndFsExclusive) {
  return JSON.stringify([row.nativeCode ?? 510, row.startFs, referenceEnd, row.candidateStartFs, candidateEnd,
    row.referenceValue, row.candidateValue]);
}

function nativeSampleKey(result: ComparisonResult, row: ComparisonResult["differences"][number]) {
  return JSON.stringify([result.pairs[row.pair], nativeDifferenceKey(row), result.nativeReport?.pairSettings?.[row.pair]]);
}

function nativeSampleCounts(result: ComparisonResult) {
  const counts = new Map<string, number>();
  for (const row of result.differences) {
    const key = nativeSampleKey(result, row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function withNativeSample(row: ComparisonResult["differences"][number], sample: ComparisonResult["differences"][number]) {
  const sameTicks = row.candidateTick === sample.candidateTick && row.referenceTick === sample.referenceTick;
  return { ...row, candidateSampleFs: sample.candidateSampleFs, referenceSampleFs: sample.referenceSampleFs,
    candidateTick: sample.candidateTick, referenceTick: sample.referenceTick, window: sample.window ?? row.window,
    ...(row.nativeOutOfWindowValues && { nativeOutOfWindowValues: undefined }),
    ...(!sameTicks && { nativeChangeEvidence: undefined, changeOrders: sample.changeOrders, orderedChanges: sample.orderedChanges }) };
}

function sameFanInRecords(native: ComparisonResult, nativePair: (index: number) => boolean,
  portable: Awaited<ReturnType<typeof compareWaveforms>>, portablePair: number,
  comparedWindows?: { start: bigint; end: bigint }[]) {
  const measuredEnd = (windows: { start: bigint; end: bigint }[], start: bigint, end: bigint) => {
    let low = 0;
    let high = windows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (windows[middle].start < end) low = middle + 1;
      else high = middle;
    }
    const window = windows[low - 1];
    return !window || window.end <= start ? start : window.end < end ? window.end : end;
  };
  const records = (result: typeof portable, includes: (index: number) => boolean) => {
    const mismatches = result.differences.filter(row => includes(row.pair)).map(row => {
      let referenceEnd = row.endFsExclusive;
      let candidateEnd = row.candidateEndFsExclusive;
      if (comparedWindows && row.candidateStartFs !== undefined && candidateEnd !== undefined &&
        BigInt(candidateEnd) > BigInt(row.candidateStartFs) &&
        BigInt(referenceEnd) - BigInt(row.startFs) === BigInt(candidateEnd) - BigInt(row.candidateStartFs)) {
        // Keep the reported anchor and values. A difference can extend across
        // an inactive gap, but only compared time contributes to the ranking.
        const candidateStart = BigInt(row.candidateStartFs);
        const stop = measuredEnd(comparedWindows, candidateStart, BigInt(candidateEnd));
        referenceEnd = String(BigInt(row.startFs) + stop - candidateStart);
        candidateEnd = String(stop);
      }
      return nativeDifferenceKey(row, referenceEnd, candidateEnd);
    }).sort();
    const stability = result.stabilityViolations.filter(row => includes(row.pair))
      .map(row => JSON.stringify([row.side, row.kind, row.startFs, row.endFs])).sort();
    const exhaustions = result.conditionExhaustions.filter(row => includes(row.pair))
      .map(row => JSON.stringify([row.side, row.startFs, row.endFs])).sort();
    return JSON.stringify([mismatches, stability, exhaustions]);
  };
  return records(native, nativePair) === records(portable, index => index === portablePair);
}

export function nativeReportNeedsSample(result: ComparisonResult, pair: number) {
  const triggers = result.nativeReport?.pairTriggers[pair];
  return triggers?.some(trigger => trigger.condition) && triggers.some(trigger => trigger.clock || trigger.cycle);
}

function needsNativeSample(result: ComparisonResult, row: ComparisonResult["differences"][number]) {
  return row.nativeCode === 510 && row.candidateSampleFs === undefined && nativeReportNeedsSample(result, row.pair);
}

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
  const hasOutOfWindowValues = result.differences.some(row => row.nativeOutOfWindowValues?.length);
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
    ...(result.orderedHistory ? ["Recording history · reference " +
      (result.orderedHistory.reference ? "ordered events" : "slot-end values") + " · candidate " +
      (result.orderedHistory.candidate ? "ordered events" : "slot-end values")] : []),
    "Comparison options " + JSON.stringify(result.options),
    ...(result.groups?.map((group, index) =>
      "Group " + (index + 1) + " " + JSON.stringify(group)) ?? []),
    "",
    "Start (fs)\tEnd exclusive (fs)\tReference tick\tCandidate tick\tReference signal\tCandidate signal\tReference value\tCandidate value\tCycle (zero-based)\tReference ordered changes\tCandidate ordered changes" +
      (result.windows || result.groups ? "\tWindow" : "") +
      (hasCandidateIntervals ? "\tCandidate start (fs)\tCandidate end exclusive (fs)" : "") +
      (hasChangeOrders ? "\tReference change order\tCandidate change order" : "") +
      (hasNativeChangeEvidence ? "\tReference change evidence\tCandidate change evidence" : "") +
      (hasOutOfWindowValues ? "\tOut-of-window value evidence" : "") +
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
        ...(hasOutOfWindowValues ? [row.nativeOutOfWindowValues ? JSON.stringify(row.nativeOutOfWindowValues) : ""] : []),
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

export function comparisonReportOutput(filename: string, results: ComparisonResult[], text: boolean) {
  if (text) return { project: filename, text: results.map(comparisonReport).join("\n\n") };
  return results.length === 1 ? { project: filename, ...results[0] }
    : { project: filename, waveformPairs: results };
}
