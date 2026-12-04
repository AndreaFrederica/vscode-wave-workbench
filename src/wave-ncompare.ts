// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { TclRunner } from "./tcl";
import { splitHdlPath } from "./hdl-path";
import { femtosecondsPerTick, timeFs } from "./wave-time";
import { compileNamePattern, parseNameCaptures, type NameCapture } from "./wave-compare-name-pattern";
import { compileComparisonCondition, ncompareConditionExpression, type ComparisonCondition } from "./wave-compare-condition";
import { ncompareDefaultMaxErrors, ncompareDefaultMaxErrorsPerSignal, ncompareZeroMaxErrors,
  parseComparisonOptions, parseNCompareTimeRanges, readComparisonProject, zeroPeriodCondition,
  type ComparisonGroup, type ComparisonOptions, type ComparisonProject, type ComparisonTrigger,
  type NCompareRuleCheck } from "./wave-compare-project";

type NameMap = { referencePattern: string; candidatePattern: string; noCase?: boolean };
type Settings = Pick<ComparisonOptions, "digitalSampling" | "ignoreX" | "ignoreZ" |
  "timeWindows" | "ncompareTimeCheck" | "candidateOffsetFs" | "stateMap" | "trigger" | "condition" | "edgeTolerance"> &
  { nativeMaxErrorsPerSignal: number };
const defaults = (): Settings => ({ digitalSampling: "stable", ignoreX: true, ignoreZ: true,
  nativeMaxErrorsPerSignal: ncompareDefaultMaxErrorsPerSignal });

function booleanSetting(value: string | undefined) {
  if (!value || !/^[TF]$/i.test(value)) throw Error("Expected T or F.");
  return value.toUpperCase() === "T";
}

export async function readNCompareRule(filename: string, signal?: AbortSignal): Promise<ComparisonProject> {
  return (await compileNCompareRule(filename, signal)).project;
}

export async function compileNCompareRule(filename: string, signal?: AbortSignal, waveformPair?: number) {
  const { sections } = await compileNCompareRules(filename, signal);
  if (waveformPair === undefined && sections.length !== 1)
    throw Error("Choose a waveform pair from the nCompare rule.");
  const section = sections[waveformPair ?? 0];
  if (!section) throw Error("Specify a valid zero-based nCompare waveform pair.");
  return section;
}

export async function compileNCompareRules(filename: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const file = await open(filename, "r");
  let script: string;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error("Invalid nCompare rule file size.");
    script = await file.readFile({ encoding: "utf8", signal });
  } finally {
    await file.close();
  }
  const directory = dirname(filename);
  let waves: string[] = [];
  let delimiter = ".";
  let scopes = ["", ""];
  let scopeSpellings = ["", ""];
  let maps: NameMap[] = [];
  let variables: Record<string, NameCapture> = {};
  let noCase = false;
  let compared = false;
  let comparisonCount = 0;
  let commandStart = 0;
  let roundGroupStart = 0;
  const rounds: { project: ComparisonProject; firstGroup: number; groupCount: number; comparisonCommand: number }[] = [];
  const sections: ReturnType<typeof finishSection>[] = [];
  let compareLine: number | undefined;
  let unpairedTriggers = false;
  let maxErrors = ncompareDefaultMaxErrors;
  let appliedMaxErrors = maxErrors;
  let settings = defaults();
  let applied: ComparisonGroup | undefined;
  let appliedSettings: string | undefined;
  const clockTriggers: (Extract<ComparisonTrigger, { clock: string }> | undefined)[] = [];
  const clockParameters: Partial<Pick<Extract<ComparisonTrigger, { clock: string }>,
    "setupFs" | "holdFs" | "edge" | "sampleFs">>[] = [];
  const ruleChecks: NCompareRuleCheck[] = [];
  const cycleTriggers: (Extract<ComparisonTrigger, { periodFs: string }> | undefined)[] = [];
  const conditions: [ComparisonCondition?, ComparisonCondition?] = [];
  const groups: ComparisonGroup[] = [];
  let timeUnit: bigint | undefined;
  let problem: Error | undefined;
  const execution = { nativeOnly: false, mixedTriggers: false, strength: false };
  let compareStrength = false;
  const commands: { command: string; args: string[]; line?: number }[] = [];
  const pairCommands: { index: number; group: number; reference: string; candidate: string; scope: boolean; recursive: boolean;
    pattern?: boolean; shift?: string; delimiter: string }[] = [];

  const name = (value: string) => (delimiter === "/" ? splitHdlPath(value, "/").join(".") : value);
  const qualify = (value: string, side: number) =>
    value.startsWith("@") || (delimiter === "/" && value.startsWith("/"))
      ? name(value.replace(/^@/, "")) : [scopes[side], name(value)].filter(Boolean).join(".");
  const alternatives = (reference: string) => maps.flatMap(map => {
    const target = compileNamePattern(map.referencePattern, map.candidatePattern, variables, map.noCase)(reference);
    return target === undefined ? [] : [{ name: target, noCase: map.noCase }];
  });

  function setTrigger(args: string[], line?: number) {
    const selector = args[0]?.toUpperCase();
    const sides = selector === "GOLDEN" ? [0] : selector === "SECONDARY" ? [1] : [0, 1];
    const index = selector === "GOLDEN" || selector === "SECONDARY" ? 1 : 0;
    const clauses: string[][] = [];
    for (const token of args.slice(index)) {
      if (/^-(clock|cycle|when)$/i.test(token) || !clauses.length) clauses.push([]);
      clauses.at(-1)!.push(token);
    }
    if (!clauses.length) {
      for (const side of sides) clockTriggers[side] = cycleTriggers[side] = conditions[side] = undefined;
    }
    if (clauses.some(([kind]) => kind.toLowerCase() === "-clock") &&
        clauses.some(([kind]) => kind.toLowerCase() === "-cycle"))
      throw Error("Clock and period cannot be set in the same trigger command.");
    for (const clause of clauses) setTriggerClause(clause, sides, line);
  }

  function setTriggerClause([kind, ...fields]: string[], sides: number[], line?: number) {
    if (!kind) {
      for (const side of sides) clockTriggers[side] = cycleTriggers[side] = conditions[side] = undefined;
      return;
    }
    if (kind.toLowerCase() === "-when") {
      const selector = fields[0]?.toUpperCase();
      const source = selector === "G:" ? "reference" : selector === "S:" ? "candidate" : undefined;
      if (source) fields.shift();
      const spelling = fields.join(" ");
      const expression = ncompareConditionExpression(spelling.trim());
      const parsed = expression ? compileComparisonCondition(expression, timeUnit) : undefined;
      const error = !fields.length && source ? "Wrong number of args for option or command <-when>." :
        fields.length && !parsed ? "Wrong logical expression: " + spelling + "." :
        parsed?.operands.length && !waves.length ? "You must declare a waveform file first." : undefined;
      if (error) {
        ruleChecks.push({ error, line });
        return;
      }
      if (parsed && !parsed.operands.length)
        ruleChecks.push({ error: "No signals in logical expression: " + spelling + ".", line });
      for (const side of sides) {
        const owner = source === "reference" ? 0 : source === "candidate" ? 1 : side;
        if (parsed) {
          for (const { path } of parsed.operands) {
            const conditionSignal = qualify(path, owner);
            ruleChecks.push({ conditionSignal, spelling: path, side: owner === 0 ? "reference" : "candidate", noCase, line });
          }
        }
        conditions[side] = parsed && expression ? {
          expression,
          signals: Object.fromEntries(parsed.operands.map(({ name, path }) => [name, qualify(path, owner)])),
          source,
          timeUnitFs: timeUnit?.toString(),
          noCase,
        } : undefined;
      }
      return;
    }
    if (kind.toLowerCase() === "-clock") {
      const sourceSelector = fields[0]?.toUpperCase();
      const source = sourceSelector === "G:" ? "reference" : sourceSelector === "S:" ? "candidate" : undefined;
      if (source) fields.shift();
      const clock = fields.shift();
      const error = !waves.length ? "You must declare a waveform file first." :
        !clock && source ? "Wrong number of args for option or command <-clock>." :
        clock?.startsWith("-") ? "You should declare a clock first." : undefined;
      if (error) {
        ruleChecks.push({ error, line });
        return;
      }
      const changes: NonNullable<typeof clockParameters[number]> = {};
      for (let token = 0; token < fields.length; token += 2) {
        const option = fields[token].toLowerCase();
        const value = fields[token + 1];
        switch (option) {
          case "-setup": changes.setupFs = timeFs(value ?? "", timeUnit); break;
          case "-hold": changes.holdFs = timeFs(value ?? "", timeUnit); break;
          case "-sample": changes.sampleFs = timeFs(value ?? "", timeUnit); break;
          case "-trigger": {
            const edges = { R: "rising", F: "falling", B: "both" } as const;
            const selected = value?.toUpperCase() as keyof typeof edges;
            if (!Object.hasOwn(edges, selected)) throw Error("Expected trigger edge R, F or B.");
            changes.edge = edges[selected];
            break;
          }
          default: throw Error("Unsupported nCompare clock trigger option " + option + ".");
        }
      }
      for (const side of sides) {
        const owner = source === "reference" ? 0 : source === "candidate" ? 1 : side;
        if (!clock) {
          clockTriggers[side] = undefined;
          continue;
        }
        const spelling = clock.startsWith("@") ? clock.slice(1) :
          [scopeSpellings[owner], clock].filter(Boolean).join(delimiter);
        const normalized = name(spelling);
        ruleChecks.push({ clock: normalized, ...(spelling !== normalized && { spelling }),
          side: owner === 0 ? "reference" : "candidate", noCase, line });
        if (fields.length) clockParameters[side] = { ...clockParameters[side], ...changes };
        const parameters = clockParameters[side];
        // A bare initial declaration uses the preset 20 ns. The first
        // declaration with flags initializes defaults in rule time units.
        const defaultDuration = parameters === undefined ? "20000000" :
          timeUnit === undefined ? undefined : String(20n * timeUnit);
        const setupFs = parameters?.setupFs ?? defaultDuration;
        const holdFs = parameters?.holdFs ?? defaultDuration;
        clockTriggers[side] = {
          clock: normalized, source, edge: parameters?.edge ?? "rising", sampleFs: parameters?.sampleFs ?? "0",
          noCase, setupFs, holdFs,
          ...((setupFs === undefined || holdFs === undefined) && { useReferenceClockDefaults: true }),
        };
      }
      return;
    }
    if (kind.toLowerCase() !== "-cycle") throw Error("Unsupported nCompare trigger " + kind + ".");
    const period = fields.shift();
    if (period?.startsWith("-")) {
      ruleChecks.push({ error: "Unrecognized option <" + period + ">.", line });
      return;
    }
    let delayFs = "0";
    let width: string | undefined;
    for (let token = 0; token < fields.length; token += 2) {
      const option = fields[token].toLowerCase();
      const value = fields[token + 1];
      if ((option === "-delay" || option === "-width") && (!value || value.startsWith("-"))) {
        ruleChecks.push({ error: "Wrong number of args for option or command <" + option + ">.", line });
        return;
      }
      switch (option) {
        case "-delay": delayFs = timeFs(value ?? "", timeUnit); break;
        case "-width": width = timeFs(value ?? "", timeUnit); break;
        default: throw Error("Unsupported nCompare cycle trigger option " + fields[token] + ".");
      }
    }
    for (const side of sides) {
      cycleTriggers[side] = period ? {
        periodFs: timeFs(period, timeUnit), delayFs,
        widthFs: width ?? "50000000",
      } : undefined;
    }
  }

  function dispatch(command: string, args: string[], line?: number) {
    switch (command) {
      case "__ncompareUnknown":
        throw Error("Unsupported nCompare command " + args[0] + ".");
      case "cmpOpenFsdb": {
        if (!args.length || args.length > 2)
          throw Error("Specify one or two waveform paths for cmpOpenFsdb.");
        if (waves.length) {
          sections.push(finishSection());
          commandStart = commands.length;
          groups.length = pairCommands.length = ruleChecks.length = 0;
          compareLine = undefined;
          comparisonCount = 0;
          rounds.length = 0;
          roundGroupStart = 0;
          compared = unpairedTriggers = execution.nativeOnly = execution.mixedTriggers = execution.strength = false;
          applied = undefined;
          appliedSettings = undefined;
        }
        const [left, right = left] = args;
        waves = [resolve(directory, left), resolve(directory, right)];
        setTrigger([]);
        settings = { ...settings, timeWindows: undefined, ncompareTimeCheck: undefined };
        break;
      }
      case "cmpSetDelimiter":
        if (args.length !== 1 || ![".", "/"].includes(args[0]) || maps.length || scopes.some(Boolean))
          throw Error("Set the period or slash delimiter before scopes and name maps.");
        [delimiter] = args;
        break;
      case "cmpSetScopePath": {
        if (args.length > 2) throw Error("Specify up to two default scope paths.");
        const [left = "", right = left] = args;
        scopes = [name(left), name(right)];
        scopeSpellings = [left, right];
        break;
      }
      case "cmpSetTimeUnit": {
        if (args[0] && !/^\d/.test(args[0])) {
          ruleChecks.push({ error: "Unrecognized option <" + args[0] + ">.", line });
          break;
        }
        if (waves.length || args.length < 1 || args.length > 2)
          throw Error("Set the time unit before cmpOpenFsdb.");
        const value = args.join("");
        timeUnit = femtosecondsPerTick(/^\d+(?:\.\d+)?$/.test(value) ? value + "ns" : value);
        break;
      }
      case "cmpSetTypeVar": {
        const [key, definition, ...flags] = args;
        const match = /^(\d+)?(STRING|INTEGER|HIERARCHY|CHAR)$/i.exec(definition ?? "");
        if (!match) throw Error("Expected a type variable definition.");
        const capture: NameCapture = {
          type: match[2].toLowerCase() as NameCapture["type"],
          length: match[1] ? Number(match[1]) : undefined,
        };
        for (const flag of flags) {
          if (flag.toUpperCase() === "+EMPTY") capture.allowEmpty = true;
          else if (flag.toUpperCase() === "-INTEGER") capture.excludeDigits = true;
          else if (/^-'[^']'$/.test(flag)) capture.exclude = (capture.exclude ?? "") + flag[2];
          else throw Error("Unsupported cmpSetTypeVar flag " + flag + ".");
        }
        variables = { ...variables, ...parseNameCaptures({ [key]: capture }) };
        break;
      }
      case "cmpSetNameMap": {
        maps = [];
        let index = 0;
        while (index < args.length) {
          const referencePattern = name(args[index++]);
          const next = args[index++];
          if (!referencePattern || !next) throw Error("Expected reference and candidate name patterns.");
          const trailingComma = next.endsWith(",");
          const candidatePattern = name(trailingComma ? next.slice(0, -1) : next);
          const ignore = !trailingComma && args[index]?.toLowerCase() === "-nocase";
          if (ignore) index++;
          if (!trailingComma && index < args.length && args[index++] !== ",")
            throw Error("Separate nCompare name maps with a comma.");
          compileNamePattern(referencePattern, candidatePattern, variables, ignore);
          maps.push({ referencePattern, candidatePattern, noCase: ignore });
        }
        break;
      }
      case "cmpSetCmpOption":
        if (!args.length) {
          const { stateMap } = settings;
          settings = { ...defaults(), stateMap };
          noCase = false;
          compareStrength = false;
          maxErrors = ncompareDefaultMaxErrors;
        }
        for (let index = 0; index < args.length; index++) {
          const option = args[index].toLowerCase();
          switch (option) {
            case "-nocase":
              noCase = /^[TF]$/i.test(args[index + 1] ?? "") ? booleanSetting(args[++index]) : true;
              break;
            case "-x": settings.ignoreX = !booleanSetting(args[++index]); break;
            case "-z": settings.ignoreZ = !booleanSetting(args[++index]); break;
            case "-glitch": settings.digitalSampling = booleanSetting(args[++index]) ? "ordered" : "stable"; break;
            case "-strength": compareStrength = booleanSetting(args[++index]); break;
            case "-maxerror":
            case "-maxerrorpersignal": {
              const value = args[++index] ?? "";
              const count = Number(value);
              if (!/^\d+$/.test(value) || !Number.isSafeInteger(count))
                throw Error("Specify a nonnegative mismatch limit.");
              const limit = count === 0 ? ncompareZeroMaxErrors : count;
              if (option === "-maxerror") maxErrors = limit;
              else settings.nativeMaxErrorsPerSignal = limit;
              break;
            }
            case "-tolerance": {
              const first = args[++index] ?? "";
              const comma = first.endsWith(",");
              const earlyFs = timeFs(comma ? first.slice(0, -1) : first, timeUnit);
              if (args[index + 1] === ",") index++;
              const next = args[index + 1];
              const lateFs = next && /^[+-]?\d/.test(next) ? timeFs(args[++index], timeUnit) : earlyFs;
              settings.edgeTolerance = { earlyFs, lateFs };
              break;
            }
            case "-time": {
              const ranges = [];
              if (args[index + 1] && !/^-[A-Za-z]/.test(args[index + 1])) ranges.push(args[++index]);
              while (/^[,(]/.test(args[index + 1] ?? "")) ranges.push(args[++index]);
              const timeRanges = ranges.join(" ");
              const check = ruleChecks.length;
              ruleChecks.push({ timeRanges, timeUnitFs: timeUnit?.toString(), line,
                ...(!waves.length && { beforeOpen: true }) });
              const parsed = parseNCompareTimeRanges(timeRanges, timeUnit);
              settings.timeWindows = "windows" in parsed && parsed.windows.slice(0, -1).every(window =>
                window.endFs !== undefined) ? parsed.windows : undefined;
              settings.ncompareTimeCheck = settings.timeWindows ? undefined : check;
              break;
            }
            default: throw Error("Unsupported cmpSetCmpOption option " + args[index] + ".");
          }
        }
        break;
      case "cmpSetStateMap": {
        const directional = args[0]?.toLowerCase() === "-asym";
        const entries: NonNullable<Settings["stateMap"]> = {};
        for (const value of args.slice(directional ? 1 : 0)) {
          const match = /^\(\s*([01xz*])\s*,\s*([01xz*])\s*,\s*([tf-])\s*\)$/i.exec(value);
          if (!match) throw Error("Specify four-state nCompare rules as (bit,bit,T|F|-).");
          const [, left, right, treatment] = match.map(item => item.toLowerCase());
          const rule = treatment === "t" ? "equal" : treatment === "f" ? "different" : "ignore";
          for (const reference of left === "*" ? "01xz" : left)
            for (const candidate of right === "*" ? "01xz" : right) {
              entries[reference + candidate] = rule;
              if (!directional) entries[candidate + reference] = rule;
            }
        }
        settings.stateMap = Object.keys(entries).length ? entries : undefined;
        break;
      }
      case "cmpSetCmpTrigger":
        setTrigger(args, line);
        break;
      case "cmpSetSignalPair": {
        if (!waves.length) throw Error("Open the waveforms before selecting nCompare pairs.");
        compared = false;
        const endpoints = [];
        let recursive: boolean | undefined;
        let offset: string | undefined;
        for (let index = 0; index < args.length; index++) {
          const argument = args[index];
          switch (argument.toLowerCase()) {
            case "-level": {
              const depth = args[++index];
              if (depth !== "0" && depth !== "1") throw Error("Only nCompare levels 0 and 1 are supported.");
              if (args[index + 1] === depth) index++;
              recursive = depth === "0";
              break;
            }
            case "-shift":
              offset = timeFs(args[++index] ?? "", timeUnit);
              break;
            default:
              if (argument.startsWith("-")) throw Error("Unsupported cmpSetSignalPair option " + argument + ".");
              endpoints.push(argument);
          }
        }
        const [left, right] = endpoints;
        if (!left || endpoints.length > 2)
          throw Error("Specify nCompare signal or module paths.");
        const reference = qualify(left, 0);
        const candidate = right ? qualify(right, 1) : qualify(left, 1);
        const pattern = endpoints.some(endpoint => endpoint.includes("%"));
        if (pattern && recursive !== undefined) throw Error("An nCompare signal pattern cannot set module depth.");
        const scope = !pattern && (recursive !== undefined ||
          (splitHdlPath(reference, ".").length === 1 && splitHdlPath(candidate, ".").length === 1));
        const [golden, secondary] = ([0, 1] as const).map(side => {
          const clock = clockTriggers[side];
          const cycle = cycleTriggers[side];
          if (!cycle) return clock;
          return clock ? { ...cycle, clockFilter: clock } : cycle;
        });
        let trigger = golden && secondary ? { reference: golden, candidate: secondary } : undefined;
        const [referenceCondition, candidateCondition] = conditions;
        unpairedTriggers ||= Boolean(golden || referenceCondition) !== Boolean(secondary || candidateCondition);
        const pairsWithCondition = (rule: ComparisonTrigger | undefined) =>
          rule && ("clock" in rule || !rule.clockFilter && BigInt(rule.periodFs) > 0n);
        const whenSide = referenceCondition && !candidateCondition && !golden && pairsWithCondition(secondary) ? "reference" :
          candidateCondition && !referenceCondition && !secondary && pairsWithCondition(golden) ? "candidate" : undefined;
        if (whenSide) {
          const zero = { periodFs: "0", delayFs: "0", widthFs: "0" };
          trigger = { reference: golden ?? zero, candidate: secondary ?? zero };
        }
        execution.nativeOnly ||= Boolean(golden || secondary) && Boolean(referenceCondition || candidateCondition);
        const bothZeroCycles = cycleTriggers.every(cycle => cycle?.periodFs === "0");
        const orderedMixedCyclePoints = settings.digitalSampling === "ordered" &&
          cycleTriggers.some(cycle => cycle?.periodFs === "0") &&
          cycleTriggers.every(cycle => cycle && BigInt(cycle.widthFs ?? "0") === 0n) &&
          !clockTriggers.some(Boolean);
        let condition: ComparisonGroup["condition"] = referenceCondition && candidateCondition ? {
          reference: referenceCondition, candidate: candidateCondition,
          ...((bothZeroCycles || orderedMixedCyclePoints) && referenceCondition.source &&
            referenceCondition.source === candidateCondition.source && { declaredOnBoth: true }),
        } : undefined;
        const loneCondition = referenceCondition ?? candidateCondition;
        if (loneCondition && !condition) {
          // nCompare applies a lone expression to both triggers and keeps
          // the expression bound to the waveform from its declaration.
          const declared = referenceCondition ? "reference" : "candidate";
          const shared = { ...loneCondition, source: loneCondition.source ?? declared };
          const inherited: NonNullable<ComparisonGroup["condition"]> = {
            reference: shared, candidate: shared,
            ...(loneCondition.source || !cycleTriggers.every(cycle => cycle?.periodFs === "0") ? { declaredOn: declared } : {}),
            ...(whenSide && { conditionOnly: true }),
          };
          if (golden && "clock" in golden && secondary && "clock" in secondary ||
              zeroPeriodCondition({ ...settings, trigger, condition: inherited }))
            condition = inherited;
        }
        execution.mixedTriggers ||= !whenSide && Boolean(golden) !== Boolean(secondary) ||
          Boolean(referenceCondition) !== Boolean(candidateCondition) && !condition;
        const current = { ...settings, candidateOffsetFs: offset, trigger, condition,
          nativeMaxErrorsPerSignal: Math.min(settings.nativeMaxErrorsPerSignal, maxErrors) };
        if (trigger || condition) current.edgeTolerance = undefined;
        else if (current.digitalSampling === "ordered")
          current.edgeTolerance ??= { earlyFs: "0", lateFs: "0" };
        const settingsKey = JSON.stringify(current);
        if (!applied || appliedSettings !== settingsKey) {
          applied = { ...current, pairs: [], pairRules: [] };
          groups.push(applied);
          appliedSettings = settingsKey;
        }
        pairCommands.push({ index: commands.length, group: groups.length - 1, reference, candidate,
          scope, recursive: recursive ?? false, pattern, shift: offset, delimiter });
        if (pattern) {
          const patternScope = (value: string) => {
            const literal = value.split("%", 1)[0];
            return literal.slice(0, Math.max(0, literal.lastIndexOf(".")));
          };
          applied.pairRules!.push({
            referenceScope: patternScope(reference), candidateScope: patternScope(candidate),
            recursive: true, noCase, typeVariables: variables,
            signalPattern: { reference, candidate: right ? candidate : undefined },
          });
        } else if (scope) {
          applied.pairRules!.push({
            referenceScope: reference, candidateScope: candidate, recursive: recursive ?? false,
            noCase, absoluteNameMaps: true, typeVariables: variables, nameMaps: maps,
          });
        } else {
          const candidateAlternatives = right ? [] : alternatives(reference);
          applied.pairs.push({ reference, candidate, noCase, candidateAlternatives });
        }
        break;
      }
      case "cmpCompare":
        if (args.length) throw Error("Only plain cmpCompare is supported.");
        appliedMaxErrors = maxErrors;
        compareLine = line;
        compared = true;
        execution.strength ||= compareStrength;
        comparisonCount++;
        const roundGroups = groups.slice(roundGroupStart);
        if (roundGroups.length || ruleChecks.length)
          rounds.push({ project: buildProject(roundGroups), firstGroup: roundGroupStart,
            groupCount: roundGroups.length, comparisonCommand: commands.length });
        roundGroupStart = groups.length;
        applied = undefined;
        appliedSettings = undefined;
        break;
    }
    return "TRUE";
  }

  function buildProject(sourceGroups: ComparisonGroup[]) {
    const checks = [...ruleChecks];
    const selectedGroups = sourceGroups.map(group => ({ ...group }));
    const addBounds = (clock: NonNullable<typeof clockTriggers[number]>, side: 0 | 1) => {
      const { setupFs, holdFs, sampleFs } = clock;
      checks.push({ durations: { setupFs, holdFs, sampleFs },
        side: side === 0 ? "reference" : "candidate", line: compareLine });
    };
    const addCycleBounds = (cycle: ComparisonTrigger | undefined, side: number) => {
      if (!cycle || !("periodFs" in cycle)) return false;
      const period = BigInt(cycle.periodFs);
      if (period < 0n || BigInt(cycle.delayFs ?? "0") + BigInt(cycle.widthFs ?? "0") > period) {
        checks.push({ error: "<-width or -delay> out of range.", line: compareLine });
        return true;
      }
      if (period > 0n)
        checks.push({ periodFs: cycle.periodFs, side: side === 0 ? "reference" : "candidate", line: compareLine });
      return false;
    };
    for (const group of selectedGroups) {
      if (!group.trigger) continue;
      const { reference, candidate } = group.trigger;
      let invalidCycle = false;
      for (const [side, trigger] of ([reference, candidate] as const).entries()) {
        const clock = "clock" in trigger ? trigger : trigger.clockFilter;
        if (clock) addBounds(clock, side === 0 ? 0 : 1);
        invalidCycle = addCycleBounds(trigger, side) || invalidCycle;
      }
      // Keep the rule loadable so the failure can be shown at cmpCompare.
      if (invalidCycle) delete group.trigger;
    }
    for (const side of [0, 1] as const) {
      const clock = clockTriggers[side];
      if (clock) addBounds(clock, side);
      addCycleBounds(cycleTriggers[side], side);
    }
    const triggered = [0, 1].map(side => Boolean(clockTriggers[side] || cycleTriggers[side] || conditions[side]));
    if (unpairedTriggers || triggered[0] !== triggered[1])
      checks.push({ error: "GOLDEN(SECONDARY) trigger must be setted if SECONDARY(GOLDEN) trigger has been setted.",
        line: compareLine });
    const options = parseComparisonOptions({
      ...(selectedGroups.length === 1 ? selectedGroups[0] : selectedGroups.length ? { groups: selectedGroups } : { pairs: [] }),
      nativeMaxErrors: appliedMaxErrors,
      ncompareRuleChecks: checks,
    });
    return { ...options, reference: waves[0], candidate: waves[1],
      ...((execution.nativeOnly || execution.strength) && { ncompareRule: filename }) } satisfies ComparisonProject;
  }

  function finishSection() {
    if (!compared || !waves.length) throw Error("Expected cmpOpenFsdb and cmpCompare.");
    const project = rounds.length === 1 ? rounds[0].project : buildProject(groups);
    return {
      project, commandStart, commands: commands.slice(commandStart),
      pairCommands: pairCommands.map(pair => ({ ...pair, index: pair.index - commandStart })),
      combinedTriggers: execution.nativeOnly, mixedTriggers: execution.mixedTriggers,
      strength: execution.strength, comparisonCount, rounds: [...rounds],
    };
  }

  const runner = new TclRunner(async (command, args, _directory, line) => {
    try {
      const values = args.map(({ value }) => value);
      const response = dispatch(command, values, line);
      commands.push({ command, args: command === "cmpOpenFsdb" ? waves : values, line });
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problem ??= Error(command === "__ncompareUnknown" ? message : command + ": " + message);
      throw problem;
    }
  }, { mode: "ncompare" });
  const cancel = () => runner.dispose();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    await runner.run(script.replace(/^\uFEFF/, ""), directory);
    if (problem) throw problem;
    sections.push(finishSection());
    return { sections, commands };
  } catch (error) {
    signal?.throwIfAborted();
    const reason = problem ?? error;
    throw Error(filename + ": " + (reason instanceof Error ? reason.message : String(reason)));
  } finally {
    signal?.removeEventListener("abort", cancel);
    runner.dispose();
  }
}

export function readComparisonInput(filename: string, signal?: AbortSignal) {
  return /\.ncr$/i.test(filename) ? readNCompareRule(filename, signal) : readComparisonProject(filename);
}
