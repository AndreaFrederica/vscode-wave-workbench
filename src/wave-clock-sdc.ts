// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";
import { dirname } from "node:path";
import { isMissingKdbDeclaration, type DesignSession } from "./kdb";
import { TclRunner, type TclNode } from "./tcl";
import type { analyzeClockDomains } from "./wave-clock-domains";

type ObjectQuery = "get_ports" | "get_pins" | "get_nets" | "get_cells";
type Selector =
  | { kind: "clocks"; values: string[] }
  | { kind: "smsScenarios"; values: string[] }
  | {
      kind: "objects" | "pins" | "cells";
      values: string[];
      patterns?: Map<string, ObjectQuery>;
      filters?: Map<string, string>;
      hierarchical?: boolean;
      regexp?: boolean;
    };
const scopeKinds = ["npiModule", "npiGenScope", "npiInterface"];
type Clock = {
  name: string;
  targets: string[];
  period?: number;
  waveform?: number[];
  generated?: {
    source: string;
    master?: string;
    divideBy: number;
    multiplyBy: number;
    inverted: boolean;
    combinational: boolean;
    preinverted?: boolean;
    edges?: number[];
    edgeShift?: number[];
    dutyCycle?: number;
    pllOutput?: string;
    pllFeedback?: string;
    smsScenarios?: string[];
    comment?: string;
    resolvedMaster?: string;
  };
};
type GroupRule = {
  kind: "asynchronous" | "logicallyExclusive" | "physicallyExclusive";
  groups: string[][];
};
type NetworkRule = {
  kind: "propagatedClock" | "idealNetwork";
  selector: Selector;
};
type ClockUncertainty = {
  value: number;
  objects?: string[];
  simpleKind?: "clock" | "object";
  from?: PathSelector;
  to?: PathSelector;
  check?: "setup" | "hold";
  transition?: Transition;
  smsScenarios?: string[];
};
type ClockUncertaintyResolution = {
  targetClock?: string;
  from?: string;
  to?: string;
  object?: string;
  rules: number[];
  appliedRule: number;
  value: number;
  priority: "interclock" | "port/pin" | "clock";
  check?: "setup" | "hold";
  transition?: Transition;
};
type ClockTransition = {
  value: number;
  clocks: string[];
  check?: "min" | "max";
  transition?: Transition;
};
type ClockTransitionResolution = {
  clock: string;
  check: "min" | "max";
  transition: Transition;
  rules: number[];
  appliedRule: number;
  value: number;
};
type CaseAnalysis = {
  value: "0" | "1" | "static" | "rising" | "falling";
  objects: string[];
  comment?: string;
};
type CaseAnalysisResolution = CaseAnalysis & {
  object: string;
  rules: number[];
  appliedRule: number;
};
type LoadConstraint = {
  value: number;
  objects: string[];
  check?: "min" | "max";
  transition?: Transition;
  pinLoad?: boolean;
  wireLoad?: boolean;
  subtractPinLoad?: boolean;
  allowNegativeCap?: boolean;
};
type LoadResolution = {
  object: string;
  check: "min" | "max";
  transition: Transition;
  rules: number[];
  appliedRule: number;
  value: number;
  pinLoad?: boolean;
  wireLoad?: boolean;
  subtractPinLoad?: boolean;
  allowNegativeCap?: boolean;
};
type DrivingCellConstraint = {
  objects: string[];
  libCell?: string;
  pin?: string;
  fromPin?: string;
  library?: string;
  clock?: string;
  clockFall?: boolean;
  smsScenarios?: string[];
  check?: "min" | "max";
  transition?: Transition;
  inputTransitionRise?: number;
  inputTransitionFall?: number;
  noDesignRule?: boolean;
};
type DrivingCellResolution = Omit<DrivingCellConstraint, "objects" | "check" | "transition"> & {
  object: string;
  check: "min" | "max";
  transition: Transition;
  rules: number[];
  appliedRule: number;
};
type SizeOnlyConstraint = { objects: string[]; value?: boolean };
type SizeOnlyResolution = { object: string; rules: number[]; appliedRule: number; value: boolean };
type CriticalRangeConstraint = { value: number; objects: string[] };
type IoDelay = {
  kind: "input" | "output";
  delay: number;
  ports: string[];
  clock?: string[];
  referencePin?: string;
  levelSensitive?: boolean;
  smsScenarios?: string[];
  check?: "min" | "max";
  transition?: Transition;
  clockFall?: boolean;
  addDelay?: boolean;
  sourceLatencyIncluded?: boolean;
  networkLatencyIncluded?: boolean;
};
type IoDelayResolution = {
  kind: IoDelay["kind"];
  port: string;
  clock?: string;
  referencePin?: string;
  levelSensitive?: boolean;
  smsScenarios?: string[];
  rules: number[];
  appliedRules: number[];
  selectedRule?: number;
  totalDelay: number;
  sourceLatencyIncluded?: boolean;
  networkLatencyIncluded?: boolean;
};
type ClockLatency = {
  delay: number;
  clocks: string[];
  source?: boolean;
  check?: "min" | "max";
  transition?: Transition;
  earlyLate?: "early" | "late";
};
type ClockLatencyResolution = {
  clock: string;
  rules: number[];
  appliedRules: number[];
  selectedRule?: number;
};
type Transition = "rising" | "falling";
type PathSelector = Selector & { edge?: Transition };
type FalsePath = {
  from?: PathSelector;
  to?: PathSelector;
  through: PathSelector[];
  check?: "setup" | "hold";
  endpointTransition?: Transition;
  comment?: string;
};
type TimingException =
  | {
      kind: "multicycle";
      cycles: number;
      relativeTo?: "start" | "end";
      defaultHoldCycles?: 0;
    }
  | {
      kind: "maxDelay" | "minDelay";
      delay: number;
      ignoreClockLatency?: boolean;
      probe?: boolean;
    };
type TimingPath = FalsePath & { exception: TimingException };
type PathChange =
  | { reset: FalsePath }
  | { rule: number }
  | { timingRule: number };
type TimingCheck = { check: "setup" | "hold"; transition: Transition };
type EffectiveFalsePath = Pick<FalsePath, "from" | "to" | "through"> & {
  rule: number;
  timing: TimingCheck[];
};
type EffectiveTimingPath = EffectiveFalsePath & { exception: TimingException };
type EffectivePath = EffectiveFalsePath & { exception?: TimingException };
type Analysis = Awaited<ReturnType<typeof analyzeClockDomains>>;
const timingChecks: TimingCheck[] = [
  { check: "setup", transition: "rising" },
  { check: "setup", transition: "falling" },
  { check: "hold", transition: "rising" },
  { check: "hold", transition: "falling" },
];

function timingFor(rule: FalsePath) {
  return timingChecks.filter(
    ({ check, transition }) =>
      (!rule.check || check === rule.check) &&
      (!rule.endpointTransition || transition === rule.endpointTransition),
  );
}

function argumentsFor(
  args: TclNode[],
  flags: string[],
  values: string[],
  repeated: string[] = [],
  signedPositional = false,
) {
  const options = new Map<string, TclNode[]>();
  const ordered: [string, TclNode][] = [];
  const positional: TclNode[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (flags.includes(argument.value)) {
      options.set(argument.value, []);
    } else if (values.includes(argument.value)) {
      const value = args[++index];
      if (!value || (!value.items && value.value.startsWith("-")))
        throw Error("Missing value for " + argument.value);
      if (options.has(argument.value) && !repeated.includes(argument.value))
        throw Error("Repeated option " + argument.value);
      options.set(argument.value, [
        ...(options.get(argument.value) ?? []),
        value,
      ]);
      ordered.push([argument.value, value]);
    } else if (
      argument.value.startsWith("-") &&
      !(signedPositional && numericValue.test(argument.value))
    ) {
      throw Error("Unsupported option " + argument.value);
    } else positional.push(argument);
  }
  return {
    positional,
    options,
    ordered,
    one: (name: string) => options.get(name)?.[0],
    has: (name: string) => options.has(name),
  };
}

function names(node: TclNode) {
  return node.items?.map(({ value }) => value) ?? [node.value];
}

function edgeOption(option: string): Transition | undefined {
  if (option.startsWith("-rise_")) return "rising";
  if (option.startsWith("-fall_")) return "falling";
}

const numericValue = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function number(node: TclNode | undefined, label: string, signed = false) {
  if (!node || !numericValue.test(node.value))
    throw Error("Expected a finite number for " + label);
  const value = Number(node.value);
  if (!Number.isFinite(value) || (!signed && value < 0))
    throw Error("Expected a finite number for " + label);
  return value;
}

export async function readClockSdc(
  filename: string,
  design: DesignSession,
  instance: string | undefined,
  operation: AbortSignal,
) {
  operation.throwIfAborted();
  const file = await open(filename, "r");
  let script: string;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024)
      throw Error("Select an SDC file up to 1 MiB.");
    script = await file.readFile({ encoding: "utf8", signal: operation });
  } finally {
    await file.close();
  }
  const roots = instance ? [] : await design.children();
  const scope =
    instance ?? (roots.length === 1 ? roots[0].fullname : undefined);
  if (instance) {
    const object = await design.resolve(instance);
    if (!object || !scopeKinds.includes(object.kind))
      throw Error("Unknown SDC design scope " + instance);
  }
  const collections = new Map<string, Selector>();
  const clocks = new Map<string, Clock>();
  const groupRules: GroupRule[] = [];
  const falsePaths: FalsePath[] = [];
  const timingPaths: TimingPath[] = [];
  const networkRules: NetworkRule[] = [];
  const clockUncertainties: ClockUncertainty[] = [];
  const clockUncertaintyResolution: ClockUncertaintyResolution[] = [];
  const clockTransitions: ClockTransition[] = [];
  const clockTransitionResolution: ClockTransitionResolution[] = [];
  const caseAnalyses: CaseAnalysis[] = [];
  const caseAnalysisResolution: CaseAnalysisResolution[] = [];
  const loadConstraints: LoadConstraint[] = [];
  const loadResolution: LoadResolution[] = [];
  const drivingCellConstraints: DrivingCellConstraint[] = [];
  const drivingCellResolution: DrivingCellResolution[] = [];
  const sizeOnlyConstraints: SizeOnlyConstraint[] = [];
  const sizeOnlyResolution: SizeOnlyResolution[] = [];
  const criticalRangeConstraints: CriticalRangeConstraint[] = [];
  const ioDelays: IoDelay[] = [];
  const ioDelayResolution: IoDelayResolution[] = [];
  const clockLatencies: ClockLatency[] = [];
  const pathChanges: PathChange[] = [];
  const issues: { command: string; reason: string }[] = [];
  const issue = (command: string, reason: string) => {
    if (
      issues.length < 256 &&
      !issues.some((item) => item.command === command && item.reason === reason)
    )
      issues.push({ command, reason });
  };
  const resolveCache = new Map<string, Promise<string | undefined>>();
  function resolveObject(value: string, cell: boolean) {
    const name = value.replace(/^\//, "").replaceAll("/", ".");
    const key = (cell ? "cell:" : "signal:") + name;
    let pending = resolveCache.get(key);
    if (!pending) {
      pending = (async () => {
        const candidates =
          scope && !name.startsWith(scope + ".")
            ? [scope + "." + name, name]
            : [name];
        for (const path of candidates) {
          operation.throwIfAborted();
          const record = await design.resolve(path).catch((error) => {
            if (!isMissingKdbDeclaration(error)) throw error;
          });
          if (
            record &&
            record.fullname === path &&
            (cell
              ? record.kind === "npiModule"
              : !scopeKinds.includes(record.kind))
          )
            return record.fullname;
        }
      })();
      resolveCache.set(key, pending);
    }
    return pending;
  }
  function selector(node: TclNode, fallback: Selector["kind"]) {
    const inputs = names(node);
    const values: string[] = [];
    const patterns = new Map<string, ObjectQuery>();
    const filters = new Map<string, string>();
    let kind: Selector["kind"] | undefined;
    for (const input of inputs) {
      const collection = collections.get(input);
      const nextKind = collection?.kind ?? fallback;
      if (kind && kind !== nextKind)
        throw Error("Mixed clock and object collections");
      kind = nextKind;
      values.push(...(collection?.values ?? [input]));
      if (collection && collection.kind !== "clocks" && collection.kind !== "smsScenarios")
        for (const [pattern, query] of collection.patterns ?? [])
          patterns.set(pattern, query);
      if (collection && collection.kind !== "clocks" && collection.kind !== "smsScenarios")
        for (const [pattern, filter] of collection.filters ?? [])
          filters.set(pattern, filter);
    }
    if (!values.length) throw Error("Empty selector");
    if (kind === "smsScenarios") return { kind, values };
    if (kind !== "clocks") return {
      kind: kind ?? fallback,
      values,
      patterns,
      filters,
      hierarchical: inputs.some((input) => {
        const collection = collections.get(input);
        return collection?.kind !== "clocks" && collection?.kind !== "smsScenarios" && collection?.hierarchical === true;
      }),
      regexp: inputs.some((input) => {
        const collection = collections.get(input);
        return collection?.kind !== "clocks" && collection?.kind !== "smsScenarios" && collection?.regexp === true;
      }),
    };
    return { kind: kind ?? fallback, values };
  }
  async function expandHierarchicalObjects(
    value: string,
    query: ObjectQuery,
    regexp = false,
    recursive = true,
  ) {
    const pattern = value.replace(/^\//, "").replaceAll("/", ".");
    const base = scope ?? "";
    const scopes = await design.children(base, recursive);
    const relative = (fullname: string) =>
      base && fullname.startsWith(base + ".")
        ? fullname.slice(base.length + 1)
        : fullname;
    const candidates = (fullname: string) => {
      const name = relative(fullname);
      const leaf = name.split(".").at(-1) ?? name;
      return regexp ? [name, leaf, fullname] : pattern.includes(".") ? [name, fullname] : [leaf];
    };
    const matchesObject = (names: string[]) =>
      regexp ? names.some((name) => new RegExp(pattern).test(name)) : matches(names, [pattern]);
    const results: string[] = [];
    if (query === "get_cells") {
      for (const item of scopes) {
        operation.throwIfAborted();
        if (item.kind === "npiModule" && matchesObject(candidates(item.fullname)))
          results.push(item.fullname);
      }
    } else {
      for (const item of scopes) {
        operation.throwIfAborted();
        if (!scopeKinds.includes(item.kind)) continue;
        if (query === "get_nets") {
          const signals = await design.signals?.(item.fullname);
          if (!signals) throw Error("Signal declarations unavailable for pattern: " + value);
          for (const signal of signals) {
            const fullname = item.fullname + "." + signal;
            if (matchesObject(candidates(fullname))) results.push(fullname);
          }
        } else {
          const scan = await design.scanPorts?.(item.fullname);
          if (!scan?.ports || scan.truncated || (design.kind === "kdb" && scan.portsIncomplete))
            throw Error("Incomplete port declarations for pattern: " + value);
          for (const port of scan.ports) {
            if (port.instance !== item.fullname) continue;
            const fullname = item.fullname + "." + port.signal;
            if (matchesObject(candidates(fullname))) results.push(fullname);
          }
        }
      }
    }
    return results;
  }
  async function expandRegexpObjects(value: string, query: ObjectQuery, hierarchical: boolean) {
    return expandHierarchicalObjects(value, query, true, hierarchical);
  }
  async function expandObjects(value: string, query: ObjectQuery, hierarchical = false) {
    if (hierarchical) return expandHierarchicalObjects(value, query);
    const parts = value.replace(/^\//, "").split(/[/.]/);
    if (parts.some((part) => !part))
      throw Error("Invalid design object pattern: " + value);
    if (query === "get_ports" && parts.length > 1)
      throw Error("Port pattern must be local to the SDC scope: " + value);
    const scopeParts = scope?.split(".") ?? [];
    const qualified =
      scopeParts.length > 0 &&
      scopeParts.every((part, index) => parts[index] === part);
    let parents = [qualified ? "" : (scope ?? "")];
    const leaf = parts.pop()!;
    const join = (parent: string, name: string) =>
      parent ? parent + "." + name : name;
    async function children(parent: string) {
      operation.throwIfAborted();
      const items = await design.children(parent, true);
      if (design.kind === "kdb" && items.length >= 1500)
        throw Error("Incomplete design hierarchy for pattern: " + value);
      return items;
    }
    for (const part of parts) {
      const next: string[] = [];
      for (const parent of parents) {
        operation.throwIfAborted();
        if (/[*?]/.test(part)) {
          for (const item of await children(parent)) {
            const name = parent
              ? item.fullname.slice(parent.length + 1)
              : item.fullname;
            if (scopeKinds.includes(item.kind) && matches([name], [part]))
              next.push(item.fullname);
          }
        } else {
          const path = join(parent, part);
          const item = await design.resolve(path).catch((error) => {
            if (!isMissingKdbDeclaration(error)) throw error;
            return undefined;
          });
          if (item?.fullname === path && scopeKinds.includes(item.kind))
            next.push(path);
        }
        if (next.length > 1024)
          throw Error("Too many design scopes for pattern: " + value);
      }
      parents = next;
    }
    const results: string[] = [];
    for (const parent of parents) {
      operation.throwIfAborted();
      if (query === "get_cells") {
        for (const item of await children(parent)) {
          const name = parent
            ? item.fullname.slice(parent.length + 1)
            : item.fullname;
          if (item.kind === "npiModule" && matches([name], [leaf]))
            results.push(item.fullname);
        }
      } else if (!parent) continue;
      else if (query === "get_nets") {
        const signals = await design.signals?.(parent);
        if (!signals)
          throw Error("Signal declarations unavailable for pattern: " + value);
        for (const name of signals)
          if (matches([name], [leaf])) results.push(join(parent, name));
      } else {
        const scan = await design.scanPorts?.(parent);
        if (
          !scan?.ports ||
          scan.truncated ||
          (design.kind === "kdb" && scan.portsIncomplete)
        )
          throw Error("Incomplete port declarations for pattern: " + value);
        for (const port of scan.ports)
          if (port.instance === parent && matches([port.signal], [leaf]))
            results.push(join(parent, port.signal));
      }
      if (results.length > 4096)
        throw Error("Too many design objects for pattern: " + value);
    }
    return results;
  }
  async function matchesFilter(path: string, expression: string) {
    const split = (text: string, operator: string) =>
      text.split(new RegExp("\\s+" + operator + "\\s+"));
    const evaluate = async (text: string): Promise<boolean> => {
      const clause = text.trim().replace(/^\((.*)\)$/, "$1");
      const any = split(clause, "\\|\\|");
      if (any.length > 1) return (await Promise.all(any.map(evaluate))).some(Boolean);
      const all = split(clause, "&&");
      if (all.length > 1) return (await Promise.all(all.map(evaluate))).every(Boolean);
      if (clause.startsWith("!")) return !(await evaluate(clause.slice(1)));
      const comparison = clause.match(/^([A-Za-z_][A-Za-z0-9_.]*)\s*(==|!=|=~|!~)\s*(.*)$/);
      if (!comparison) throw Error("Unsupported collection filter: " + expression);
      const [, attribute, operator, rawExpected] = comparison;
      const expected = rawExpected.trim().replace(/^(?:\"(.*)\"|'(.*)'|\{(.*)\})$/, "$1$2$3");
      const record = await design.resolve(path).catch((error) => {
        if (!isMissingKdbDeclaration(error)) throw error;
        return undefined;
      });
      const name = path.split(".").at(-1) ?? path;
      const actual = attribute === "full_name" || attribute === "fullname"
        ? path
        : attribute === "name"
          ? name
          : attribute === "ref_name" || attribute === "reference_name" || attribute === "module"
            ? record?.module
            : attribute === "object_class"
              ? record?.kind
              : attribute === "is_hierarchical"
                ? String(record ? scopeKinds.includes(record.kind) : false)
                : undefined;
      if (actual === undefined) return false;
      if (operator === "==") return actual === expected;
      if (operator === "!=") return actual !== expected;
      const matched = matches([actual], [expected]);
      return operator === "=~" ? matched : !matched;
    };
    return evaluate(expression);
  }
  async function objects(
    selection: Selector,
    command: string,
    allowCells = false,
  ) {
    if (
      selection.kind === "clocks" || selection.kind === "smsScenarios" ||
      (selection.kind === "cells" && !allowCells)
    )
      throw Error("Expected a design object collection");
    const hierarchical = selection.hierarchical;
    const regexp = selection.regexp;
    const results = new Set<string>();
    for (const value of selection.values) {
      if (hierarchical || regexp || /[*?]/.test(value)) {
        const query = selection.patterns?.get(value);
        const filter = selection.filters?.get(value);
        if (!query) {
          issue(
            command,
            "Object pattern requires a design object collection: " + value,
          );
          continue;
        }
        try {
          const expanded = regexp
            ? await expandRegexpObjects(value, query, hierarchical)
            : await expandObjects(value, query, hierarchical);
          if (!expanded.length)
            issue(command, "Unbound design object pattern: " + value);
          for (const path of expanded)
            if (!filter || await matchesFilter(path, filter)) results.add(path);
        } catch (error) {
          operation.throwIfAborted();
          issue(
            command,
            error instanceof Error ? error.message : String(error),
          );
        }
        continue;
      }
      const path = await resolveObject(value, selection.kind === "cells");
      const filter = selection.filters?.get(value);
      if (!path) issue(command, "Unbound design object: " + value);
      else if (!filter || await matchesFilter(path, filter)) results.add(path);
    }
    return [...results];
  }
  async function crossingSelector(
    option: [string, TclNode] | undefined,
    command: string,
  ): Promise<PathSelector | undefined> {
    if (!option) return;
    const [flag, node] = option;
    const selected = selector(node, "objects");
    const edge = edgeOption(flag);
    const bound =
      selected.kind === "clocks"
        ? selected
        : {
            kind: selected.kind,
            values: await objects(selected, command, true),
          };
    return edge ? { ...bound, edge } : bound;
  }

  let commands = 0;
  const runner = new TclRunner(
    async (command, args) => {
      operation.throwIfAborted();
      if (++commands > 4096) throw Error("SDC command limit reached");
      try {
        if (command === "get_sms_scenarios") {
          const options = argumentsFor(args, ["-quiet"], []);
          if (!options.positional.length)
            throw Error("Missing SMS scenario collection pattern");
          const token = "@clock-sdc-" + commands;
          collections.set(token, { kind: "smsScenarios", values: options.positional.flatMap(names) });
          return token;
        }
        if (
          [
            "get_clocks",
            "get_ports",
            "get_pins",
            "get_nets",
            "get_cells",
          ].includes(command)
        ) {
          const options = argumentsFor(args, ["-quiet", "-hierarchical", "-regexp"], ["-filter"]);
          if (!options.positional.length)
            throw Error("Missing collection pattern");
          const token = "@clock-sdc-" + commands;
          const values = options.positional.flatMap(names);
          collections.set(
            token,
            command === "get_clocks"
              ? { kind: "clocks", values }
              : {
                  kind:
                    command === "get_cells"
                      ? "cells"
                      : command === "get_pins"
                        ? "pins"
                        : "objects",
                  values,
                  ...(options.has("-hierarchical") && { hierarchical: true }),
                  ...(options.has("-regexp") && { regexp: true }),
                  ...(options.one("-filter") && {
                    filters: new Map(values.map((value) => [value, options.one("-filter")!.value])),
                  }),
                  patterns: new Map(
                    values.map((value) => [value, command as ObjectQuery]),
                  ),
                },
          );
          return token;
        }
        if (
          command === "create_clock" ||
          command === "create_generated_clock"
        ) {
          const generated = command === "create_generated_clock";
          const options = generated
            ? argumentsFor(
                args,
                ["-add", "-invert", "-preinvert", "-combinational"],
                [
                  "-name",
                  "-source",
                  "-master_clock",
                  "-divide_by",
                  "-multiply_by",
                  "-edges",
                  "-edge_shift",
                  "-duty_cycle",
                  "-pll_output",
                  "-pll_feedback",
                  "-sms_scenarios",
                  "-comment",
                ],
              )
            : argumentsFor(args, ["-add"], ["-name", "-period", "-waveform"]);
          if (options.positional.length > 1)
            throw Error("Expected one clock target collection");
          if (generated && options.has("-add") && !options.has("-name"))
            throw Error("The -add option requires -name for a generated clock");
          if (generated && options.has("-add") && !options.has("-master_clock"))
            throw Error("The -add option requires -master_clock for a generated clock");
          const target =
            options.positional[0] && selector(options.positional[0], "objects");
          const targets = target ? await objects(target, command) : [];
          if (target && !targets.length) return "";
          const single =
            target?.values.length === 1 ? target.values[0] : undefined;
          const name =
            options.one("-name")?.value ??
            (single && /[*?]/.test(single)
              ? targets.length === 1
                ? targets[0].split(".").pop()
                : undefined
              : single);
          if (!name || (generated && !target))
            throw Error("Missing clock name or target");
          const clock: Clock = { name, targets };
          if (generated) {
            const source = options.one("-source");
            if (!source) throw Error("Missing generated clock source");
            const bound = await objects(selector(source, "objects"), command);
            if (bound.length !== 1)
              throw Error("Expected one generated clock source");
            const divideBy = options.has("-divide_by")
              ? number(options.one("-divide_by"), "-divide_by")
              : 1;
            const multiplyBy = options.has("-multiply_by")
              ? number(options.one("-multiply_by"), "-multiply_by")
              : 1;
            if (options.has("-divide_by") && options.has("-multiply_by"))
              throw Error("Cannot specify -multiply_by with -edges or -divide_by");
            if (
              ![divideBy, multiplyBy].every(
                (factor) => Number.isSafeInteger(factor) && factor > 0,
              )
            )
              throw Error("Clock rate factors must be positive integers");
            if (
              options.has("-combinational") &&
              (divideBy !== 1 ||
                options.has("-multiply_by") ||
                options.has("-edges"))
            )
              throw Error("A combinational generated clock has no rate change");
            const master = options.one("-master_clock");
            const masters = master ? selector(master, "clocks") : undefined;
            if (
              masters &&
              (masters.kind !== "clocks" || masters.values.length !== 1)
            )
              throw Error("Expected one master clock name");
            const pllPin = async (option: string) => {
              const node = options.one(option);
              if (!node) return;
              const bound = await objects(selector(node, "objects"), command, true);
              if (bound.length !== 1)
                throw Error("Expected one " + option + " object");
              return bound[0];
            };
            const pllOutput = await pllPin("-pll_output");
            const pllFeedback = await pllPin("-pll_feedback");
            const scenarios = options.one("-sms_scenarios");
            const scenarioCollection = scenarios && collections.get(scenarios.value);
            if (scenarioCollection && scenarioCollection.kind !== "smsScenarios")
              throw Error("-sms_scenarios requires get_sms_scenarios");
            const smsScenarios = scenarioCollection?.values ?? (scenarios ? names(scenarios) : undefined);
            const edgeList = options.one("-edges");
            const edges =
              edgeList &&
              (edgeList.items ?? [edgeList]).map((item) =>
                number(item, "-edges"),
              );
            if (
              edges &&
              (edges.length < 3 ||
                edges.length % 2 === 0 ||
                edges.some(
                  (edge, index) =>
                    !Number.isSafeInteger(edge) ||
                    edge < 1 ||
                    edge < edges[index - 1],
                ))
            )
              throw Error(
                "Expected an odd list of at least three nondecreasing positive edge indices",
              );
            if (
              edges &&
              (options.has("-divide_by") ||
                options.has("-multiply_by") ||
                options.has("-invert") ||
                options.has("-preinvert"))
            )
              throw Error(
                "An edge-derived clock cannot also use rate or inversion options",
              );
            const shiftList = options.one("-edge_shift");
            const edgeShift =
              shiftList &&
              (shiftList.items ?? [shiftList]).map((item) =>
                number(item, "-edge_shift", true),
              );
            if (edgeShift && (!edges || edgeShift.length !== edges.length))
              throw Error(
                "-edge_shift requires one offset for each selected edge",
              );
            const dutyCycle = options.has("-duty_cycle")
              ? number(options.one("-duty_cycle"), "-duty_cycle")
              : undefined;
            if (
              dutyCycle !== undefined &&
              (!options.has("-multiply_by") ||
                dutyCycle <= 0 ||
                dutyCycle >= 100)
            )
              throw Error(
                "-duty_cycle requires multiplication and a percentage between 0 and 100",
              );
            clock.generated = {
              source: bound[0],
              master: masters?.values[0],
              divideBy,
              multiplyBy,
              inverted: options.has("-invert"),
              combinational: options.has("-combinational"),
              ...(options.has("-preinvert") && { preinverted: true }),
              ...(edges && { edges }),
              ...(edgeShift && { edgeShift }),
              ...(dutyCycle !== undefined && { dutyCycle }),
              ...(pllOutput && { pllOutput }),
              ...(pllFeedback && { pllFeedback }),
              ...(smsScenarios?.length ? { smsScenarios } : {}),
              ...(options.one("-comment") ? { comment: options.one("-comment")!.value } : {}),
            };
          } else {
            const period = number(options.one("-period"), "-period");
            if (period <= 0) throw Error("Clock period must be positive");
            clock.period = period;
            const waveform = options.one("-waveform");
            if (waveform) {
              const edges = waveform.items?.map((edge) =>
                number(edge, "-waveform"),
              );
              if (
                edges?.length !== 2 ||
                edges[1] <= edges[0] ||
                edges[1] - edges[0] >= period ||
                edges[0] >= period
              )
                throw Error(
                  "Expected rising and falling waveform edges within one period",
                );
              clock.waveform = [edges[0], edges[1]];
            }
          }
          if (clocks.has(name))
            throw Error("Clock name is already defined: " + name);
          if (!options.has("-add"))
            for (const [existingName, existing] of clocks)
              if (targets.some((path) => existing.targets.includes(path))) {
                existing.targets = existing.targets.filter(
                  (path) => !targets.includes(path),
                );
                if (!existing.targets.length) clocks.delete(existingName);
              }
          clocks.set(name, clock);
        } else if (command === "set_propagated_clock" || command === "set_ideal_network") {
          const options = argumentsFor(args, ["-quiet"], []);
          if (options.positional.length !== 1)
            throw Error("Expected one network collection");
          const selected = selector(options.positional[0], command === "set_propagated_clock" ? "clocks" : "objects");
          if (command === "set_propagated_clock" && selected.kind !== "clocks")
            throw Error("set_propagated_clock requires a clock collection");
          if (command === "set_ideal_network" && selected.kind === "clocks")
            throw Error("set_ideal_network requires design objects");
          const values = selected.kind === "clocks"
            ? selected.values
            : await objects(selected, command, true);
          networkRules.push({
            kind: command === "set_propagated_clock" ? "propagatedClock" : "idealNetwork",
            selector: { kind: selected.kind, values },
          });
        } else if (command === "set_clock_uncertainty") {
          const endpoints = ["-from", "-rise_from", "-fall_from", "-to", "-rise_to", "-fall_to"];
          const options = argumentsFor(args, ["-setup", "-hold", "-rise", "-fall"], [...endpoints, "-sms_scenarios"]);
          if (options.positional.length < 1 || options.positional.length > 2)
            throw Error("Expected an uncertainty value and optional object collection");
          const starts = options.ordered.filter(([option]) => option.endsWith("from"));
          const ends = options.ordered.filter(([option]) => option.endsWith("to"));
          if (starts.length > 1 || ends.length > 1)
            throw Error("Use only one start and one end option per clock uncertainty");
          if (options.positional.length === 2 && (starts.length || ends.length))
            throw Error("Simple uncertainty cannot be combined with -from or -to");
          const from = await crossingSelector(starts[0], command);
          const to = await crossingSelector(ends[0], command);
          if ((from && from.kind !== "clocks") || (to && to.kind !== "clocks"))
            throw Error("Clock uncertainty endpoints must be clock collections");
          const simple = options.positional[1] && selector(options.positional[1], "objects");
          const simpleObjects = simple && (simple.kind === "clocks"
            ? simple.values
            : await objects(simple, command, true));
          if (!simple && !from && !to)
            throw Error("Clock uncertainty requires an object collection or -from/-to");
          if (simpleObjects && !simpleObjects.length) return "";
          const scenarios = options.one("-sms_scenarios");
          const scenarioSelection = scenarios && collections.get(scenarios.value);
          if (scenarioSelection && scenarioSelection.kind !== "smsScenarios")
            throw Error("Clock uncertainty -sms_scenarios requires get_sms_scenarios");
          clockUncertainties.push({
            value: number(options.positional[0], "clock uncertainty", true),
            ...(simpleObjects ? {
              objects: simpleObjects,
              simpleKind: simple?.kind === "clocks" ? "clock" : "object",
            } : { from, to }),
            ...(options.has("-setup") !== options.has("-hold") && {
              check: options.has("-setup") ? "setup" : "hold",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
            ...((scenarioSelection?.values ?? (scenarios ? names(scenarios) : undefined))?.length ?
              { smsScenarios: scenarioSelection?.values ?? names(scenarios!) } : {}),
          });
        } else if (command === "set_input_delay" || command === "set_output_delay") {
          const options = argumentsFor(
            args,
            ["-clock_fall", "-level_sensitive", "-min", "-max", "-rise", "-fall", "-add_delay", "-source_latency_included", "-network_latency_included"],
            ["-clock", "-reference_pin", "-sms_scenarios"],
          );
          if (options.positional.length !== 2)
            throw Error("Expected one delay value and one port collection");
          const clock = options.one("-clock") && selector(options.one("-clock")!, "clocks");
          if (clock && clock.kind !== "clocks")
            throw Error("I/O delay clock must be a clock collection");
          const portSelection = selector(options.positional[1], "objects");
          if (portSelection.kind === "clocks" || portSelection.kind === "cells")
            throw Error("I/O delay target must be a port collection");
          const ports = await objects(portSelection, command);
          if (!ports.length) return "";
          const reference = options.one("-reference_pin");
          const referenceSelection = reference && selector(reference, "objects");
          const referenceObjects = referenceSelection && await objects(referenceSelection, command, true);
          if (referenceObjects && referenceObjects.length !== 1)
            throw Error("I/O delay reference pin requires one object");
          const scenarios = options.one("-sms_scenarios");
          const scenarioSelection = scenarios && collections.get(scenarios.value);
          if (scenarioSelection && scenarioSelection.kind !== "smsScenarios")
            throw Error("I/O delay -sms_scenarios requires get_sms_scenarios");
          ioDelays.push({
            kind: command === "set_input_delay" ? "input" : "output",
            delay: number(options.positional[0], "I/O delay", true),
            ports,
            ...(clock && { clock: clock.values }),
            ...(referenceObjects?.[0] && { referencePin: referenceObjects[0] }),
            ...(options.has("-level_sensitive") && { levelSensitive: true }),
            ...((scenarioSelection?.values ?? (scenarios ? names(scenarios) : undefined))?.length ?
              { smsScenarios: scenarioSelection?.values ?? names(scenarios!) } : {}),
            ...(options.has("-min") !== options.has("-max") && {
              check: options.has("-min") ? "min" : "max",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
            ...(options.has("-clock_fall") && { clockFall: true }),
            ...(options.has("-add_delay") && { addDelay: true }),
            ...(options.has("-source_latency_included") && { sourceLatencyIncluded: true }),
            ...(options.has("-network_latency_included") && { networkLatencyIncluded: true }),
          });
        } else if (command === "set_clock_latency") {
          const options = argumentsFor(
            args,
            ["-source", "-early", "-late", "-min", "-max", "-rise", "-fall"],
            [],
          );
          if (options.positional.length !== 2)
            throw Error("Expected one latency value and one clock collection");
          if (options.has("-early") && options.has("-late"))
            throw Error("Clock latency cannot be both early and late");
          if (options.has("-early") && !options.has("-source"))
            throw Error("Clock latency -early requires -source");
          if (options.has("-min") && options.has("-max"))
            throw Error("Clock latency cannot be both min and max");
          if (options.has("-rise") && options.has("-fall"))
            throw Error("Clock latency cannot be both rise and fall");
          const selected = selector(options.positional[1], "clocks");
          if (selected.kind !== "clocks")
            throw Error("Clock latency requires a clock collection");
          clockLatencies.push({
            delay: number(options.positional[0], "clock latency", true),
            clocks: selected.values,
            ...(options.has("-source") && { source: true }),
            ...(options.has("-min") !== options.has("-max") && {
              check: options.has("-min") ? "min" : "max",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
            ...(options.has("-early") !== options.has("-late") && {
              earlyLate: options.has("-early") ? "early" : "late",
            }),
          });
        } else if (command === "set_clock_transition") {
          const options = argumentsFor(args, ["-rise", "-fall", "-min", "-max"], []);
          if (options.positional.length !== 2)
            throw Error("Expected one transition value and one clock collection");
          if (options.has("-rise") && options.has("-fall"))
            throw Error("Clock transition cannot be both rise and fall");
          if (options.has("-min") && options.has("-max"))
            throw Error("Clock transition cannot be both min and max");
          const selected = selector(options.positional[1], "clocks");
          if (selected.kind !== "clocks")
            throw Error("Clock transition requires a clock collection");
          clockTransitions.push({
            value: number(options.positional[0], "clock transition", true),
            clocks: selected.values,
            ...(options.has("-min") !== options.has("-max") && {
              check: options.has("-min") ? "min" : "max",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
          });
        } else if (command === "set_case_analysis") {
          const options = argumentsFor(args, [], ["-comment"]);
          if (options.positional.length !== 2)
            throw Error("Expected a static 0/1 value and one object collection");
          const value = options.positional[0].value;
          const normalized = ({ zero: "0", one: "1", static: "static", rise: "rising", rising: "rising", fall: "falling", falling: "falling" } as const)[value];
          if (!normalized)
            throw Error("Case analysis value must be 0, 1, static, rising, or falling");
          const selected = selector(options.positional[1], "objects");
          if (selected.kind === "clocks")
            throw Error("Case analysis requires design objects");
          const objectsBound = await objects(selected, command, true);
          if (!objectsBound.length) return "";
          caseAnalyses.push({ value: normalized, objects: objectsBound,
            ...(options.one("-comment") && { comment: options.one("-comment")!.value }) });
        } else if (command === "set_load") {
          const options = argumentsFor(args, ["-min", "-max", "-rise", "-fall", "-pin_load", "-wire_load", "-subtract_pin_load", "-allow_negative_cap"], []);
          if (options.positional.length !== 2)
            throw Error("Expected one load value and one object collection");
          if (options.has("-min") && options.has("-max"))
            throw Error("Load cannot be both min and max");
          if (options.has("-rise") && options.has("-fall"))
            throw Error("Load cannot be both rise and fall");
          if (options.has("-allow_negative_cap") && !options.has("-subtract_pin_load"))
            throw Error("Load -allow_negative_cap requires -subtract_pin_load");
          const selected = selector(options.positional[1], "objects");
          if (selected.kind === "clocks")
            throw Error("Load requires design objects");
          const objectsBound = await objects(selected, command, true);
          if (!objectsBound.length) return "";
          loadConstraints.push({
            value: number(options.positional[0], "load", true),
            objects: objectsBound,
            ...(options.has("-min") !== options.has("-max") && {
              check: options.has("-min") ? "min" : "max",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
            ...(options.has("-pin_load") && { pinLoad: true }),
            ...(options.has("-wire_load") && { wireLoad: true }),
            ...(options.has("-subtract_pin_load") && { subtractPinLoad: true }),
            ...(options.has("-allow_negative_cap") && { allowNegativeCap: true }),
          });
        } else if (command === "set_driving_cell") {
          const options = argumentsFor(
            args,
            ["-min", "-max", "-rise", "-fall", "-clock_fall", "-no_design_rule"],
            ["-lib_cell", "-pin", "-from_pin", "-library", "-input_transition_rise", "-input_transition_fall", "-clock", "-sms_scenarios"],
          );
          if (options.positional.length !== 1)
            throw Error("Expected one driving-cell object collection");
          if (!options.one("-lib_cell"))
            throw Error("Driving cell requires -lib_cell");
          if (options.has("-min") && options.has("-max"))
            throw Error("Driving cell cannot be both min and max");
          if (options.has("-rise") && options.has("-fall"))
            throw Error("Driving cell cannot be both rise and fall");
          const selected = selector(options.positional[0], "objects");
          if (selected.kind === "clocks")
            throw Error("Driving cell requires design objects");
          const objectsBound = await objects(selected, command, true);
          if (!objectsBound.length) return "";
          const clock = options.one("-clock");
          const clockSelection = clock && selector(clock, "clocks");
          if (clockSelection && (clockSelection.kind !== "clocks" || clockSelection.values.length !== 1))
            throw Error("Driving cell clock requires one clock collection");
          const scenarios = options.one("-sms_scenarios");
          const scenarioSelection = scenarios && collections.get(scenarios.value);
          if (scenarioSelection && scenarioSelection.kind !== "smsScenarios")
            throw Error("Driving cell -sms_scenarios requires get_sms_scenarios");
          drivingCellConstraints.push({
            objects: objectsBound,
            ...(options.one("-lib_cell") && { libCell: options.one("-lib_cell")!.value }),
            ...(options.one("-pin") && { pin: options.one("-pin")!.value }),
            ...(options.one("-from_pin") && { fromPin: options.one("-from_pin")!.value }),
            ...(options.one("-library") && { library: options.one("-library")!.value }),
            ...(clockSelection && { clock: clockSelection.values[0] }),
            ...(options.has("-clock_fall") && { clockFall: true }),
            ...((scenarioSelection?.values ?? (scenarios ? names(scenarios) : undefined))?.length ?
              { smsScenarios: scenarioSelection?.values ?? names(scenarios!) } : {}),
            ...(options.has("-min") !== options.has("-max") && {
              check: options.has("-min") ? "min" : "max",
            }),
            ...(options.has("-rise") !== options.has("-fall") && {
              transition: options.has("-rise") ? "rising" : "falling",
            }),
            ...(options.one("-input_transition_rise") && {
              inputTransitionRise: number(options.one("-input_transition_rise"), "input transition rise", true),
            }),
            ...(options.one("-input_transition_fall") && {
              inputTransitionFall: number(options.one("-input_transition_fall"), "input transition fall", true),
            }),
            ...(options.has("-no_design_rule") && { noDesignRule: true }),
          });
        } else if (command === "set_size_only") {
          const options = argumentsFor(args, [], []);
          if (options.positional.length < 1 || options.positional.length > 2)
            throw Error("Expected a size-only object collection and optional Boolean value");
          const selected = selector(options.positional[0], "objects");
          if (selected.kind !== "cells")
            throw Error("Size-only requires a cell collection");
          const value = options.positional[1]?.value;
          if (value !== undefined && value !== "true" && value !== "false")
            throw Error("Size-only value must be true or false");
          const objectsBound = await objects(selected, command, true);
          if (!objectsBound.length) return "";
          sizeOnlyConstraints.push({ objects: objectsBound, ...(value === undefined ? {} : { value: value === "true" }) });
        } else if (command === "set_critical_range") {
          const options = argumentsFor(args, [], []);
          if (options.positional.length !== 2)
            throw Error("Expected one critical-range value and one object collection");
          const selected = selector(options.positional[1], "objects");
          if (selected.kind === "clocks")
            throw Error("Critical range requires design objects");
          const objectsBound = await objects(selected, command, true);
          if (!objectsBound.length) return "";
          criticalRangeConstraints.push({
            value: number(options.positional[0], "critical range", true),
            objects: objectsBound,
          });
        } else if (command === "set_clock_groups") {
          const options = argumentsFor(
            args,
            ["-asynchronous", "-logically_exclusive", "-physically_exclusive"],
            ["-name", "-group"],
            ["-group"],
          );
          const relations = [
            ["-asynchronous", "asynchronous"],
            ["-logically_exclusive", "logicallyExclusive"],
            ["-physically_exclusive", "physicallyExclusive"],
          ] as const;
          const active = relations.filter(([flag]) => options.has(flag));
          const groups = (options.options.get("-group") ?? []).map((group) =>
            selector(group, "clocks"),
          );
          if (
            options.positional.length ||
            active.length !== 1 ||
            !groups.length ||
            groups.some(({ kind }) => kind !== "clocks")
          )
            throw Error("Expected clock groups and one relationship");
          groupRules.push({
            kind: active[0][1],
            groups: groups.map(({ values }) => values),
          });
        } else if (
          [
            "set_false_path",
            "reset_path",
            "set_multicycle_path",
            "set_max_delay",
            "set_min_delay",
          ].includes(command)
        ) {
          const multicycle = command === "set_multicycle_path";
          const delay =
            command === "set_max_delay" || command === "set_min_delay";
          const timingPath = multicycle || delay;
          const endpoints = [
            "-from",
            "-rise_from",
            "-fall_from",
            "-to",
            "-rise_to",
            "-fall_to",
          ];
          const throughOptions = ["-through", "-rise_through", "-fall_through"];
          const options = argumentsFor(
            args,
            [
              ...(!delay ? ["-setup", "-hold"] : []),
              "-rise",
              "-fall",
              ...(command !== "reset_path" ? ["-reset_path"] : []),
              ...(multicycle ? ["-start", "-end"] : []),
              ...(delay ? ["-ignore_clock_latency", "-probe"] : []),
            ],
            [
              ...endpoints,
              ...throughOptions,
              ...(command !== "reset_path" ? ["-comment"] : []),
            ],
            throughOptions,
            timingPath,
          );
          if (options.positional.length !== (timingPath ? 1 : 0))
            throw Error(
              timingPath
                ? "Expected one path multiplier or delay"
                : "Unexpected false-path argument",
            );
          const starts = options.ordered.filter(([option]) =>
            option.endsWith("from"),
          );
          const ends = options.ordered.filter(([option]) =>
            option.endsWith("to"),
          );
          if (starts.length > 1 || ends.length > 1)
            throw Error("Use only one start and one end option per false path");
          const from = await crossingSelector(starts[0], command);
          const to = await crossingSelector(ends[0], command);
          const through: PathSelector[] = [];
          for (const option of options.ordered.filter(([flag]) =>
            throughOptions.includes(flag),
          )) {
            const point = await crossingSelector(option, command);
            if (!point || point.kind === "clocks")
              throw Error("Expected design objects for " + option[0]);
            through.push(point);
          }
          const rule: FalsePath = { from, to, through };
          if (options.has("-setup") !== options.has("-hold"))
            rule.check = options.has("-setup") ? "setup" : "hold";
          if (options.has("-rise") !== options.has("-fall"))
            rule.endpointTransition = options.has("-rise")
              ? "rising"
              : "falling";
          if (options.has("-comment"))
            rule.comment = options.one("-comment")!.value;
          let exception: TimingException | undefined;
          if (multicycle) {
            if (options.has("-start") && options.has("-end"))
              throw Error("Use only one clock reference per multicycle path");
            const cycles = number(
              options.positional[0],
              "path multiplier",
              true,
            );
            if (!Number.isSafeInteger(cycles))
              throw Error("Expected an integer path multiplier");
            exception = {
              kind: "multicycle",
              cycles,
              ...(!options.has("-setup") &&
                !options.has("-hold") && { defaultHoldCycles: 0 as const }),
              ...(options.has("-start") && { relativeTo: "start" as const }),
              ...(options.has("-end") && { relativeTo: "end" as const }),
            };
          } else if (delay) {
            rule.check = command === "set_max_delay" ? "setup" : "hold";
            exception = {
              kind: command === "set_max_delay" ? "maxDelay" : "minDelay",
              delay: number(options.positional[0], "path delay", true),
              ...(options.has("-ignore_clock_latency") && {
                ignoreClockLatency: true,
              }),
              ...(options.has("-probe") && { probe: true }),
            };
          }
          if (command === "reset_path" || options.has("-reset_path")) {
            if (!from && !to && !through.length)
              throw Error("A path reset requires -from, -to, or -through");
            pathChanges.push({ reset: { ...rule } });
          }
          if (command === "set_false_path") {
            falsePaths.push(rule);
            pathChanges.push({ rule: falsePaths.length });
          }
          if (exception) {
            timingPaths.push({ ...rule, exception });
            pathChanges.push({ timingRule: timingPaths.length });
          }
        } else {
          issue(command, "Outside clock-domain import");
        }
      } catch (error) {
        operation.throwIfAborted();
        issue(command, error instanceof Error ? error.message : String(error));
      }
      return "";
    },
    { mode: "sdc" },
  );
  const abort = () => runner.dispose();
  operation.addEventListener("abort", abort, { once: true });
  try {
    operation.throwIfAborted();
    await runner.run(script, dirname(filename));
  } catch (error) {
    operation.throwIfAborted();
    issue("Tcl", error instanceof Error ? error.message : String(error));
  } finally {
    operation.removeEventListener("abort", abort);
    runner.dispose();
  }
  const knownClocks = [...clocks.keys()];
  for (const clock of clocks.values())
    if (clock.generated?.master && !clocks.has(clock.generated.master))
      issue(
        "create_generated_clock",
        "Unbound master clock: " + clock.generated.master,
      );
  for (const rule of groupRules)
    for (const patterns of rule.groups)
      for (const pattern of patterns)
        if (!matches(knownClocks, [pattern]))
          issue("set_clock_groups", "Unbound clock selector: " + pattern);
  for (const latency of clockLatencies)
    for (const pattern of latency.clocks)
      if (!matches(knownClocks, [pattern]))
        issue("set_clock_latency", "Unbound clock selector: " + pattern);
  for (const transition of clockTransitions)
    for (const pattern of transition.clocks)
      if (!matches(knownClocks, [pattern]))
        issue("set_clock_transition", "Unbound clock selector: " + pattern);
  const ioGroups = new Map<string, {
    kind: IoDelay["kind"];
    port: string;
    clock?: string;
    dimensionKey: string;
    rules: number[];
    appliedRules: number[];
    selectedRule: number;
    selectedDelay: IoDelay;
    totalDelay: number;
  }>();
  for (const [index, delay] of ioDelays.entries())
    for (const port of delay.ports)
      for (const clock of delay.clock?.length ? delay.clock : [undefined]) {
        const dimensionKey = JSON.stringify([
          delay.kind,
          port,
          delay.check ?? "all",
          delay.transition ?? "all",
          delay.clockFall ?? false,
          delay.referencePin ?? "",
          delay.levelSensitive ?? false,
          delay.smsScenarios ?? [],
          delay.sourceLatencyIncluded ?? false,
          delay.networkLatencyIncluded ?? false,
        ]);
        if (!delay.addDelay)
          for (const [key, group] of ioGroups)
            if (group.dimensionKey === dimensionKey) ioGroups.delete(key);
        const key = JSON.stringify([dimensionKey, clock]);
        const group = ioGroups.get(key);
        if (!group || !delay.addDelay) {
          ioGroups.set(key, {
            kind: delay.kind, port, clock, dimensionKey,
            rules: [index + 1], appliedRules: [index + 1], selectedRule: index + 1,
            selectedDelay: delay, totalDelay: delay.delay,
          });
        } else {
          const preferNew = delay.check === "min"
            ? delay.delay < group.totalDelay
            : delay.delay > group.totalDelay;
          group.rules.push(index + 1);
          group.appliedRules.push(index + 1);
          if (preferNew) {
            group.selectedRule = index + 1;
            group.selectedDelay = delay;
            group.totalDelay = delay.delay;
          }
        }
      }
  for (const { kind, port, clock, rules, appliedRules, selectedRule, selectedDelay, totalDelay } of ioGroups.values())
    ioDelayResolution.push({
      kind, port, ...(clock && { clock }), rules, appliedRules, selectedRule, totalDelay,
      ...(selectedDelay.referencePin && { referencePin: selectedDelay.referencePin }),
      ...(selectedDelay.levelSensitive && { levelSensitive: true }),
      ...(selectedDelay.smsScenarios?.length && { smsScenarios: selectedDelay.smsScenarios }),
      ...(selectedDelay.sourceLatencyIncluded && { sourceLatencyIncluded: true }),
      ...(selectedDelay.networkLatencyIncluded && { networkLatencyIncluded: true }),
    });
  const loadCells = new Map<string, {
    object: string;
    check: "min" | "max";
    transition: Transition;
    rules: number[];
    appliedRule: number;
    value: number;
    subtractPinLoad?: boolean;
  }>();
  for (const [index, load] of loadConstraints.entries()) {
    const checks: ("min" | "max")[] = load.check ? [load.check] : ["min", "max"];
    const transitions: Transition[] = load.transition ? [load.transition] : ["rising", "falling"];
    for (const object of load.objects)
      for (const check of checks)
        for (const transition of transitions) {
          const key = JSON.stringify([object, check, transition]);
          const previous = loadCells.get(key);
          loadCells.set(key, {
            object, check, transition,
            rules: [...(previous?.rules ?? []), index + 1],
            appliedRule: index + 1,
            value: load.value,
            ...(load.pinLoad && { pinLoad: true }),
            ...(load.wireLoad && { wireLoad: true }),
            ...(load.subtractPinLoad && { subtractPinLoad: true }),
            ...(load.allowNegativeCap && { allowNegativeCap: true }),
          });
        }
  }
  loadResolution.push(...loadCells.values());
  const drivingCells = new Map<string, DrivingCellResolution>();
  for (const [index, driving] of drivingCellConstraints.entries()) {
    const checks: ("min" | "max")[] = driving.check ? [driving.check] : ["min", "max"];
    const transitions: Transition[] = driving.transition ? [driving.transition] : ["rising", "falling"];
    const { objects, check: _check, transition: _transition, ...metadata } = driving;
    for (const object of objects)
      for (const check of checks)
        for (const transition of transitions) {
          const key = JSON.stringify([object, check, transition]);
          const previous = drivingCells.get(key);
          drivingCells.set(key, {
            ...metadata,
            object, check, transition,
            rules: [...(previous?.rules ?? []), index + 1],
            appliedRule: index + 1,
          });
        }
  }
  drivingCellResolution.push(...drivingCells.values());
  const clockLatencyResolution: ClockLatencyResolution[] = knownClocks.map((clock) => {
    const rules = clockLatencies
      .map((latency, index) => ({ latency, rule: index + 1 }))
      .filter(({ latency }) => matches([clock], latency.clocks))
      .sort((left, right) => {
        const specificity = (latency: ClockLatency) =>
          Number(latency.clocks.includes(clock)) +
          Number(latency.source !== undefined) +
          Number(latency.check !== undefined) +
          Number(latency.transition !== undefined) +
          Number(latency.earlyLate !== undefined);
        return specificity(right.latency) - specificity(left.latency) || right.rule - left.rule;
      })
      .map(({ rule }) => rule);
    return {
      clock,
      rules,
      appliedRules: rules,
      ...(rules.length && { selectedRule: rules[0] }),
    };
  });
  const transitionCells = new Map<string, ClockTransitionResolution>();
  for (const [index, transition] of clockTransitions.entries()) {
    const checks: ("min" | "max")[] = transition.check ? [transition.check] : ["min", "max"];
    const edges: Transition[] = transition.transition ? [transition.transition] : ["rising", "falling"];
    for (const clockPattern of transition.clocks)
      for (const clock of knownClocks.filter((name) => matches([name], [clockPattern])))
        for (const check of checks)
          for (const edge of edges) {
            const key = JSON.stringify([clock, check, edge]);
            const previous = transitionCells.get(key);
            transitionCells.set(key, {
              clock, check, transition: edge,
              rules: [...(previous?.rules ?? []), index + 1],
              appliedRule: index + 1,
              value: transition.value,
            });
          }
  }
  clockTransitionResolution.push(...transitionCells.values());
  const uncertaintyGroups = new Map<string, {
    targetClock?: string;
    from?: string;
    to?: string;
    object?: string;
    rules: number[];
    appliedRule: number;
    value: number;
    priority: ClockUncertaintyResolution["priority"];
    check?: "setup" | "hold";
    transition?: Transition;
  }>();
  const priorityRank = { clock: 1, "port/pin": 2, interclock: 3 };
  for (const [index, uncertainty] of clockUncertainties.entries()) {
    const priority: ClockUncertaintyResolution["priority"] = uncertainty.from && uncertainty.to
      ? "interclock" : uncertainty.simpleKind === "clock" ? "clock" : "port/pin";
    const targets: { targetClock?: string; from?: string; to?: string; object?: string }[] = uncertainty.from && uncertainty.to
      ? uncertainty.to.values.map((to) => ({ targetClock: to, from: uncertainty.from!.values.join(","), to }))
      : (uncertainty.objects ?? []).map((object) => uncertainty.simpleKind === "clock"
        ? { targetClock: object } : { object });
    for (const target of targets) {
      const key = JSON.stringify([target.targetClock, target.from, target.to, target.object,
        uncertainty.check ?? "all", uncertainty.transition ?? "all"]);
      const existing = uncertaintyGroups.get(key);
      if (!existing) {
        uncertaintyGroups.set(key, {
          ...target, rules: [index + 1], appliedRule: index + 1, value: uncertainty.value,
          priority,
          ...(uncertainty.check && { check: uncertainty.check }),
          ...(uncertainty.transition && { transition: uncertainty.transition }),
        });
      } else {
        existing.rules.push(index + 1);
        if (priorityRank[priority] > priorityRank[existing.priority] ||
            priorityRank[priority] === priorityRank[existing.priority]) {
          existing.appliedRule = index + 1;
          existing.value = uncertainty.value;
          existing.priority = priority;
        }
      }
    }
  }
  const interclockTargets = new Set([...uncertaintyGroups.values()]
    .filter((group) => group.priority === "interclock" && group.targetClock)
    .map((group) => JSON.stringify([group.targetClock, group.check ?? "all", group.transition ?? "all"])));
  for (const group of uncertaintyGroups.values()) {
    if (group.priority === "clock" && group.targetClock &&
        interclockTargets.has(JSON.stringify([group.targetClock, group.check ?? "all", group.transition ?? "all"])))
      continue;
    clockUncertaintyResolution.push(group);
  }
  const caseCells = new Map<string, CaseAnalysisResolution>();
  for (const [index, analysis] of caseAnalyses.entries())
    for (const object of analysis.objects) {
      const previous = caseCells.get(object);
      caseCells.set(object, {
        ...analysis, object,
        rules: [...(previous?.rules ?? []), index + 1],
        appliedRule: index + 1,
      });
    }
  caseAnalysisResolution.push(...caseCells.values());
  const sizeCells = new Map<string, SizeOnlyResolution>();
  for (const [index, sizeOnly] of sizeOnlyConstraints.entries())
    for (const object of sizeOnly.objects) {
      const previous = sizeCells.get(object);
      sizeCells.set(object, {
        object,
        rules: [...(previous?.rules ?? []), index + 1],
        appliedRule: index + 1,
        value: sizeOnly.value ?? true,
      });
    }
  sizeOnlyResolution.push(...sizeCells.values());
  function checkClockSelectors(rule: FalsePath, command: string) {
    for (const selection of [rule.from, rule.to])
      if (selection?.kind === "clocks")
        for (const pattern of selection.values)
          if (!matches(knownClocks, [pattern]))
            issue(command, "Unbound clock selector: " + pattern);
  }
  for (const rule of falsePaths) checkClockSelectors(rule, "set_false_path");
  for (const rule of timingPaths)
    checkClockSelectors(
      rule,
      rule.exception.kind === "multicycle"
        ? "set_multicycle_path"
        : rule.exception.kind === "maxDelay"
          ? "set_max_delay"
          : "set_min_delay",
    );
  const hasReset = pathChanges.some((change) => "reset" in change);
  let effectiveFalsePaths: EffectiveFalsePath[] | undefined;
  let effectiveTimingPaths: EffectiveTimingPath[] | undefined;
  if (hasReset) {
    for (const change of pathChanges)
      if ("reset" in change) checkClockSelectors(change.reset, "reset_path");
    try {
      ({ effectiveFalsePaths, effectiveTimingPaths } = applyPathResets(
        falsePaths,
        timingPaths,
        pathChanges,
        knownClocks,
        operation,
      ));
    } catch (error) {
      operation.throwIfAborted();
      issue(
        "reset_path",
        error instanceof Error ? error.message : String(error),
      );
      effectiveFalsePaths = [];
      effectiveTimingPaths = [];
    }
  }
  return {
    filename,
    scope,
    clocks: [...clocks.values()],
    groupRules,
    falsePaths,
    ...(hasReset && { pathChanges, effectiveFalsePaths }),
    ...(timingPaths.length && {
      timingPaths,
      ...(hasReset && { effectiveTimingPaths }),
    }),
    ...(networkRules.length && { networkRules }),
    ...(clockUncertainties.length && { clockUncertainties }),
    ...(clockUncertaintyResolution.length && { clockUncertaintyResolution }),
    ...(clockTransitions.length && { clockTransitions }),
    ...(clockTransitionResolution.length && { clockTransitionResolution }),
    ...(caseAnalyses.length && { caseAnalyses }),
    ...(caseAnalysisResolution.length && { caseAnalysisResolution }),
    ...(loadConstraints.length && { loadConstraints }),
    ...(loadResolution.length && { loadResolution }),
    ...(drivingCellConstraints.length && { drivingCellConstraints }),
    ...(drivingCellResolution.length && { drivingCellResolution }),
    ...(sizeOnlyConstraints.length && { sizeOnlyConstraints }),
    ...(sizeOnlyResolution.length && { sizeOnlyResolution }),
    ...(criticalRangeConstraints.length && { criticalRangeConstraints }),
    ...(ioDelays.length && { ioDelays }),
    ...(ioDelayResolution.length && { ioDelayResolution }),
    ...(clockLatencies.length && { clockLatencies }),
    ...(clockLatencies.length && { clockLatencyResolution }),
    issues,
  };
}

type Constraints = Awaited<ReturnType<typeof readClockSdc>>;

function generatedTiming(
  clock: NonNullable<Clock["generated"]>,
  master: Clock,
) {
  const masterPeriod = master.period!;
  const masterWaveform = master.waveform ?? [0, masterPeriod / 2];
  const invert = (edges: number[], period: number) => [
    ...edges.slice(1),
    edges[0] + period,
  ];
  const source = clock.preinverted
    ? invert(masterWaveform, masterPeriod)
    : masterWaveform;
  if (clock.edges) {
    const times = clock.edges.map(
      (edge, index) =>
        source[(edge - 1) % source.length] +
        Math.floor((edge - 1) / source.length) * masterPeriod +
        (clock.edgeShift?.[index] ?? 0),
    );
    return {
      period: times.at(-1)! - times[0],
      waveform: times.slice(0, -1),
      times,
    };
  }
  const period = (masterPeriod * clock.divideBy) / clock.multiplyBy;
  const rise = source[0];
  let waveform: number[];
  if (clock.multiplyBy !== 1 || clock.dutyCycle !== undefined) {
    const start = (rise * clock.divideBy) / clock.multiplyBy;
    waveform = [start, start + period * ((clock.dutyCycle ?? 50) / 100)];
  } else if (
    clock.divideBy > 1 &&
    Number.isInteger(Math.log2(clock.divideBy))
  ) {
    waveform = [rise, rise + period / 2];
  } else {
    waveform = source.map((edge) => edge * clock.divideBy);
  }
  if (clock.inverted) waveform = invert(waveform, period);
  return { period, waveform, times: [...waveform, waveform[0] + period] };
}

function matches(names: string[], patterns: string[]) {
  return patterns.some((pattern) => {
    if (!/[*?]/.test(pattern)) return names.includes(pattern);
    const regex = new RegExp(
      "^" +
        pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replaceAll("*", ".*")
          .replaceAll("?", ".") +
        "$",
    );
    return names.some((name) => regex.test(name));
  });
}

function applyPathResets(
  rules: FalsePath[],
  timingRules: TimingPath[],
  changes: PathChange[],
  clockNames: string[],
  operation: AbortSignal,
) {
  type Fragment = {
    rule: number;
    points: (PathSelector | undefined)[];
    timing: TimingCheck[];
    exception?: TimingException;
  };
  type Selection = { index: number; values: Set<string> };
  let fragments: Fragment[] = [];
  let remaining = 100_000;
  const step = () => {
    operation.throwIfAborted();
    if (--remaining < 0) throw Error("Path reset analysis limit reached");
  };
  const expand = (selector?: PathSelector) =>
    selector?.kind === "clocks"
      ? {
          ...selector,
          values: clockNames.filter((name) => matches([name], selector.values)),
        }
      : selector;
  const points = ({ from, to, through }: FalsePath) => [
    expand(from),
    expand(to),
    ...through,
  ];
  const overlaps = (left: PathSelector | undefined, right: PathSelector) =>
    left?.kind === right.kind &&
    left.edge === right.edge &&
    left.values.some((value) => right.values.includes(value));

  for (const change of changes) {
    step();
    if (!("reset" in change)) {
      const index = "rule" in change ? change.rule : change.timingRule;
      const rule = "rule" in change ? rules[index - 1] : timingRules[index - 1];
      fragments.push({
        rule: index,
        points: points(rule),
        timing: timingFor(rule),
        ...("timingRule" in change && {
          exception: timingRules[index - 1].exception,
        }),
      });
      continue;
    }
    const [from, to, ...through] = points(change.reset);
    const resetTiming = new Set(timingFor(change.reset));
    const kept: Fragment[] = [];
    for (const fragment of fragments) {
      step();
      if (
        (from && !overlaps(fragment.points[0], from)) ||
        (to && !overlaps(fragment.points[1], to)) ||
        !fragment.timing.some((timing) => resetTiming.has(timing))
      ) {
        kept.push(fragment);
        continue;
      }
      let alignments: Selection[][] = [
        [
          ...(from ? [{ index: 0, values: new Set(from.values) }] : []),
          ...(to ? [{ index: 1, values: new Set(to.values) }] : []),
        ],
      ];
      for (const point of through) {
        const next: Selection[][] = [];
        const values = new Set(point.values);
        for (const alignment of alignments)
          for (
            let index = Math.max(2, (alignment.at(-1)?.index ?? 1) + 1);
            index < fragment.points.length;
            index++
          ) {
            step();
            if (overlaps(fragment.points[index], point))
              next.push([...alignment, { index, values }]);
          }
        alignments = next;
      }
      let residual = [fragment];
      for (const alignment of alignments) {
        const next: Fragment[] = [];
        for (const part of residual) {
          step();
          const inside = [...part.points];
          // Keep the slices outside the reset selection along each dimension.
          let intersects = true;
          for (const { index, values } of alignment) {
            step();
            const point = inside[index]!;
            const common = point.values.filter((value) => values.has(value));
            if (!common.length) {
              next.push({ ...part, points: inside });
              intersects = false;
              break;
            }
            if (common.length !== point.values.length) {
              const outside = [...inside];
              outside[index] = {
                ...point,
                values: point.values.filter((value) => !values.has(value)),
              };
              next.push({ ...part, points: outside });
              inside[index] = { ...point, values: common };
            }
          }
          if (intersects) {
            const timing = part.timing.filter((item) => !resetTiming.has(item));
            if (timing.length) next.push({ ...part, points: inside, timing });
          }
        }
        residual = next;
      }
      kept.push(...residual);
    }
    fragments = kept;
  }
  const effectiveFalsePaths: EffectiveFalsePath[] = [];
  const effectiveTimingPaths: EffectiveTimingPath[] = [];
  for (const {
    rule,
    points: [from, to, ...through],
    timing,
    exception,
  } of fragments) {
    const scope = {
      rule,
      from,
      to,
      through: through as PathSelector[],
      timing,
    };
    if (exception) effectiveTimingPaths.push({ ...scope, exception });
    else effectiveFalsePaths.push(scope);
  }
  return { effectiveFalsePaths, effectiveTimingPaths };
}

function instanceOf(signal: string) {
  return signal.slice(0, Math.max(0, signal.lastIndexOf(".")));
}

type ThroughPoint = { values: ReadonlySet<string>; cell: boolean };

function pathIncludesPoints(path: string[], points: readonly ThroughPoint[]) {
  let index = 0;
  for (const signal of path) {
    const point = points[index];
    if (!point) break;
    if (point.values.has(point.cell ? instanceOf(signal) : signal)) index++;
  }
  return index === points.length;
}

function matchesRoute(
  path: string[],
  points: readonly ThroughPoint[],
  capturePins: ReadonlySet<string>,
) {
  return (
    (!capturePins.size || capturePins.has(path.at(-2)!)) &&
    pathIncludesPoints(path, points)
  );
}

function precedenceCandidate(rule: EffectivePath, declared: FalsePath) {
  const endpoints = (selection?: PathSelector) =>
    selection && selection.kind !== "clocks"
      ? "pin"
      : selection?.kind === "clocks"
        ? "clock"
        : "";
  const specificity = [
    "pin:pin",
    "pin:clock",
    "pin:",
    "clock:pin",
    ":pin",
    "clock:clock",
    "clock:",
    ":clock",
    ":",
  ].indexOf(endpoints(rule.from) + ":" + endpoints(rule.to));
  const selectionKey = (point?: PathSelector) =>
    point &&
    JSON.stringify({
      kind: point.kind,
      values: [...new Set(point.values)].sort(),
    });
  const points = [rule.from, rule.to, ...rule.through];
  return {
    rule,
    specificity,
    kind: rule.exception?.kind ?? ("falsePath" as const),
    scope: JSON.stringify(points.map(selectionKey)),
    qualifiers: JSON.stringify([
      declared.endpointTransition,
      ...points.map((point) => point?.edge),
    ]),
  };
}

function comparePrecedence(
  a: ReturnType<typeof precedenceCandidate>,
  b: ReturnType<typeof precedenceCandidate>,
) {
  const precedence = { falsePath: 3, maxDelay: 2, minDelay: 2, multicycle: 1 };
  const level = precedence[a.kind] - precedence[b.kind];
  if (level || a.kind !== b.kind) return level;
  // PrimeTime prioritizes a pin endpoint over through-only rules, and a
  // through point over clock-only endpoints for the same exception type.
  const through =
    Number(Boolean(a.rule.through.length)) -
    Number(Boolean(b.rule.through.length));
  if (through && a.specificity >= 5 && b.specificity >= 5) return through;
  if (a.specificity !== b.specificity) return b.specificity - a.specificity;
  const left = a.rule.exception;
  const right = b.rule.exception;
  if (left?.kind === "multicycle" && right?.kind === "multicycle")
    return a.scope === b.scope && a.qualifiers === b.qualifiers
      ? a.rule.rule - b.rule.rule
      : 0;
  if (
    !left ||
    !right ||
    left.kind === "multicycle" ||
    right.kind === "multicycle"
  )
    return 0;
  if (a.scope === b.scope && a.qualifiers === b.qualifiers) {
    const latency =
      Number(Boolean(right.ignoreClockLatency)) -
      Number(Boolean(left.ignoreClockLatency));
    return latency || a.rule.rule - b.rule.rule;
  }
  if (
    a.scope === b.scope ||
    (a.rule.through.length > 0 && b.rule.through.length > 0)
  )
    return left.kind === "maxDelay"
      ? right.delay - left.delay
      : left.delay - right.delay;
  return 0;
}

export function applyClockSdc(
  { visitCrossingPaths, inputPins, ...result }: Analysis,
  constraints?: Constraints,
) {
  if (!constraints)
    return {
      ...result,
      sourceGroups: result.sourceGroups.map((group) => ({
        ...group,
        sdcClockNames: undefined,
      })),
      crossings: result.crossings.map((crossing) => ({
        ...crossing,
        sdc: undefined,
      })),
      constraints: undefined,
    };
  const clocksByTarget = new Map<string, string[]>();
  const clocksByName = new Map(
    constraints.clocks.map((clock) => [clock.name, { ...clock }]),
  );
  for (const clock of constraints.clocks)
    for (const path of clock.targets) {
      const names = clocksByTarget.get(path) ?? [];
      names.push(clock.name);
      clocksByTarget.set(path, names);
    }
  const domains = new Map(result.domains.map((domain) => [domain.id, domain]));
  const issues = [...constraints.issues];
  const generatedIssue = (clock: Clock, reason: string) => {
    if (issues.length < 256)
      issues.push({
        command: "create_generated_clock",
        reason: clock.name + ": " + reason,
      });
  };
  const visited = new Set<string>();
  function resolveTiming(clock: Clock) {
    if (!clock.generated || visited.has(clock.name)) return;
    visited.add(clock.name);
    const generated = clock.generated;
    const direct = clocksByTarget.get(generated.source);
    const candidates = generated.master
      ? [generated.master]
      : (direct ?? [
          ...new Set(
            result.domains.flatMap((domain) =>
              domain.sourcePath.includes(generated.source)
                ? (clocksByTarget.get(domain.source) ?? [])
                : [],
            ),
          ),
        ]);
    const master =
      candidates.length === 1 ? clocksByName.get(candidates[0]) : undefined;
    if (!master) {
      if (!generated.master)
        generatedIssue(
          clock,
          candidates.length
            ? "Ambiguous source clocks"
            : "No declared source clock",
        );
      return;
    }
    resolveTiming(master);
    if (master.period === undefined) {
      generatedIssue(
        clock,
        "Source waveform is unavailable for " + master.name,
      );
      return;
    }
    const { period, waveform, times } = generatedTiming(generated, master);
    if (
      !(period > 0 && Number.isFinite(period)) ||
      times.some(
        (edge, index) => !Number.isFinite(edge) || edge <= times[index - 1],
      )
    ) {
      generatedIssue(clock, "Derived edges must have finite, increasing times");
      return;
    }
    clock.period = period;
    clock.waveform = waveform;
    clock.generated = { ...generated, resolvedMaster: master.name };
  }
  for (const clock of clocksByName.values()) resolveTiming(clock);
  const groupId = (source: string, edge: string) =>
    source +
    ":" +
    (edge === "high" ? "rising" : edge === "low" ? "falling" : edge);
  const sourceGroups = result.sourceGroups.map((group) => {
    const names = clocksByTarget.get(group.source) ?? [];
    const parents = new Set(group.parentClockGroups);
    for (const name of names) {
      const generated = clocksByName.get(name)?.generated;
      if (!generated) continue;
      const masterName = generated.resolvedMaster ?? generated.master;
      const master = masterName ? clocksByName.get(masterName) : undefined;
      if (
        (generated.master && !master) ||
        (generated.edges && !generated.resolvedMaster)
      )
        continue;
      const candidates = master?.targets ?? [generated.source];
      const inverted = generated.inverted !== Boolean(generated.preinverted);
      const structuralEdge = inverted
        ? group.edge === "rising"
          ? "falling"
          : group.edge === "falling"
            ? "rising"
            : group.edge
        : group.edge;
      const offset = group.edge === "falling" || group.edge === "low" ? 1 : 0;
      const edges = generated.edges
        ? new Set(
            generated.edges
              .slice(0, -1)
              .flatMap((edge, index) =>
                index % 2 === offset ? [edge % 2 ? "rising" : "falling"] : [],
              ),
          )
        : new Set([structuralEdge]);
      for (const source of candidates) {
        const match = result.domains.find((domain) =>
          domain.sourcePath.includes(source),
        );
        for (const edge of edges)
          parents.add(groupId(match?.source ?? source, edge));
      }
    }
    parents.delete(group.id);
    return { ...group, sdcClockNames: names, parentClockGroups: [...parents] };
  });
  const namesForDomain = (id: string) => {
    const domain = domains.get(id);
    return domain ? (clocksByTarget.get(domain.source) ?? []) : [];
  };
  const matchesSide = (
    selection: PathSelector | undefined,
    sideNames: string[],
    signal: string,
    domain: Analysis["domains"][number] | undefined,
    capturePins?: Set<string>,
  ) => {
    if (!selection) return true;
    if (selection.kind !== "clocks") {
      if (selection.kind === "cells")
        return (
          selection.values.includes(instanceOf(signal)) &&
          (selection.edge ? "conditional" : true)
        );
      if (selection.values.includes(signal))
        return selection.edge ? "conditional" : true;
      if (selection.kind === "pins") {
        if (capturePins) {
          for (const pin of selection.values)
            if (
              pin !== domain?.clock &&
              inputPins.has(pin) &&
              instanceOf(pin) === instanceOf(signal)
            )
              capturePins.add(pin);
          return (
            capturePins.size > 0 && (selection.edge ? "conditional" : true)
          );
        }
        if (
          domain &&
          inputPins.has(domain.clock) &&
          instanceOf(domain.clock) === instanceOf(signal) &&
          selection.values.includes(domain.clock)
        ) {
          if (!selection.edge) return true;
          return domain.edge === "rising" || domain.edge === "falling"
            ? domain.edge === selection.edge
            : "conditional";
        }
      }
      return false;
    }
    const sourceEdge = domain?.sourceEdge;
    const selectedClocks = sideNames.filter((name) =>
      matches([name], selection.values),
    );
    if (!selectedClocks.length) return false;
    const knownEdge = sourceEdge === "rising" || sourceEdge === "falling";
    if (selection.edge && knownEdge && selection.edge !== sourceEdge)
      return false;
    return selectedClocks.length !== sideNames.length ||
      (selection.edge && !knownEdge)
      ? "conditional"
      : true;
  };
  const effective: EffectivePath[] = [
    ...(constraints.effectiveFalsePaths ??
      constraints.falsePaths.map((rule, index) => ({
        ...rule,
        rule: index + 1,
        timing: timingFor(rule),
      }))),
    ...(constraints.effectiveTimingPaths ??
      (constraints.timingPaths ?? []).map((rule, index) => ({
        ...rule,
        rule: index + 1,
        timing: timingFor(rule),
      }))),
  ];
  const pathRules = effective.map((rule) => ({
    points: rule.through.map(({ kind, values }) => ({
      values: new Set(values),
      cell: kind === "cells",
    })),
    precedence: precedenceCandidate(
      rule,
      (rule.exception ? constraints.timingPaths : constraints.falsePaths)?.[
        rule.rule - 1
      ] ?? rule,
    ),
  }));
  let pathSearchLimited = false;
  let precedenceBudget = 100_000;
  const crossings = result.crossings.map((crossing) => {
    const from = namesForDomain(crossing.from);
    const to = namesForDomain(crossing.to);
    const relations = new Set<GroupRule["kind"]>();
    for (const rule of constraints.groupRules) {
      const groups = rule.groups;
      if (!from.length || !to.length) continue;
      const fromGroup = groups.map((group) => matches(from, group));
      const toGroup = groups.map((group) => matches(to, group));
      if (
        groups.length === 1
          ? fromGroup[0] !== toGroup[0]
          : fromGroup.some(
              (member, index) =>
                member &&
                toGroup.some((target, other) => target && other !== index),
            )
      )
        relations.add(rule.kind);
    }
    const falsePathRules = new Set<number>();
    const conditionalFalsePathRules = new Set<number>();
    type PathCoverage = {
      matching?: string[];
      unmatched?: string[];
      complete: boolean;
    };
    const falsePathPaths: ({
      rule: number;
    } & PathCoverage)[] = [];
    const timingExceptions: {
      rule: number;
      exception: TimingException;
      timing: TimingCheck[];
      conditional: boolean;
      paths?: PathCoverage;
    }[] = [];
    const candidates: ((typeof pathRules)[number] & {
      certain: boolean;
      capturePins: Set<string>;
    })[] = [];
    for (const [index, rule] of effective.entries()) {
      const start = matchesSide(
        rule.from,
        from,
        crossing.source,
        domains.get(crossing.from),
      );
      const capturePins = new Set<string>();
      const end = matchesSide(
        rule.to,
        to,
        crossing.destination,
        domains.get(crossing.to),
        capturePins,
      );
      if (!start || !end) continue;
      const { points } = pathRules[index];
      let pathConditional = false;
      let paths: PathCoverage | undefined;
      let hasPath = true;
      if (points.length || capturePins.size) {
        if (points.some((point) => point.values.size === 0)) continue;
        let matching: string[] | undefined;
        let unmatched: string[] | undefined;
        const complete = visitCrossingPaths(crossing, (path) => {
          if (matchesRoute(path, points, capturePins)) matching ??= path;
          else unmatched ??= path;
          return Boolean(matching && unmatched);
        });
        const coverage = { matching, unmatched, complete };
        hasPath = Boolean(matching);
        pathSearchLimited ||= !coverage.complete;
        pathConditional = !coverage.complete || Boolean(coverage.unmatched);
        if (!coverage.complete || (coverage.matching && coverage.unmatched)) {
          if (rule.exception) paths = coverage;
          else falsePathPaths.push({ rule: rule.rule, ...coverage });
        }
        if (!coverage.matching && coverage.complete) continue;
      }
      const certain =
        start === true &&
        end === true &&
        !rule.through.some(({ edge }) => edge);
      const conditional = pathConditional || !certain;
      candidates.push({ ...pathRules[index], certain, capturePins });
      if (rule.exception) {
        timingExceptions.push({
          rule: rule.rule,
          exception: rule.exception,
          timing: rule.timing,
          conditional: Boolean(conditional),
          ...(paths && { paths }),
        });
      } else if (hasPath) {
        (conditional || rule.timing.length !== timingChecks.length
          ? conditionalFalsePathRules
          : falsePathRules
        ).add(rule.rule);
      }
    }
    for (const rule of falsePathRules) conditionalFalsePathRules.delete(rule);
    type Outcome = {
      kind: ReturnType<typeof precedenceCandidate>["kind"] | "default";
      rule?: number;
      path: string[];
    };
    const precedence = timingChecks.flatMap((timing) => {
      const relevant = candidates.filter(({ precedence }) =>
        precedence.rule.timing.includes(timing),
      );
      if (
        new Set(
          relevant.map(
            ({ precedence: rule }) => rule.kind + ":" + rule.rule.rule,
          ),
        ).size < 2
      )
        return [];
      return [
        {
          ...timing,
          relevant,
          outcomes: new Map<string, Outcome>(),
          unresolved: false,
        },
      ];
    });
    const complete =
      !precedence.length ||
      visitCrossingPaths(crossing, (path) => {
        const matched = new Set(
          candidates.filter(({ points, capturePins }) =>
            matchesRoute(path, points, capturePins),
          ),
        );
        for (const row of precedence) {
          const applicable = row.relevant.filter((candidate) =>
            matched.has(candidate),
          );
          precedenceBudget -=
            applicable.length * applicable.length + row.relevant.length;
          if (precedenceBudget < 0) return true;
          const certain = applicable.filter((candidate) => candidate.certain);
          const winners = applicable.filter(
            (candidate) =>
              !certain.some(
                (other) =>
                  other !== candidate &&
                  comparePrecedence(other.precedence, candidate.precedence) > 0,
              ),
          );
          const possible = new Set<string>();
          for (const { precedence: candidate } of winners) {
            const key = candidate.kind + ":" + candidate.rule.rule;
            possible.add(key);
            if (!row.outcomes.has(key))
              row.outcomes.set(key, {
                kind: candidate.kind,
                rule: candidate.rule.rule,
                path,
              });
          }
          if (!certain.length) {
            possible.add("default");
            if (!row.outcomes.has("default"))
              row.outcomes.set("default", { kind: "default", path });
          }
          row.unresolved ||= possible.size > 1;
        }
        return false;
      });
    const precedenceComplete = complete && precedenceBudget >= 0;
    pathSearchLimited ||= !precedenceComplete && precedence.length > 0;
    const exceptionPrecedence = precedence.map(
      ({ check, transition, outcomes, unresolved }) => ({
        check,
        transition,
        outcomes: [...outcomes.values()],
        ...((unresolved || !precedenceComplete) && { unresolved: true }),
      }),
    );
    return {
      ...crossing,
      sdc: {
        from,
        to,
        relations: [...relations],
        falsePathRules: [...falsePathRules],
        ...(conditionalFalsePathRules.size && {
          conditionalFalsePathRules: [...conditionalFalsePathRules],
        }),
        ...(falsePathPaths.length && { falsePathPaths }),
        ...(timingExceptions.length && { timingExceptions }),
        ...(exceptionPrecedence.length && { exceptionPrecedence }),
      },
    };
  });
  if (pathSearchLimited)
    issues.push({
      command: "SDC path exceptions",
      reason: "Path search limit reached",
    });
  return {
    ...result,
    sourceGroups,
    crossings,
    constraints: { ...constraints, clocks: [...clocksByName.values()], issues },
    complete: result.complete && !issues.length,
  };
}
