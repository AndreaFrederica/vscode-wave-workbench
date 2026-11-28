// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";

type Group = {
  kind: string;
  args: string[];
  groups: Group[];
  attributes: Map<string, string>;
  members?: string[];
};

type Output = {
  pin: string;
  inputs: string[];
  relation: "alias" | "inverter" | "logic";
};
type Storage = {
  pin: string;
  clock: string;
  edge: "rising" | "falling" | "high" | "low";
  data: string[];
  direct?: string;
};
export type LibertyCell = {
  file: string;
  outputs: Output[];
  storage: Storage[];
  missing: string[];
  buses: { pin: string; range: [number, number] }[];
};

const tokens =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\])*"|[a-zA-Z_][\w.$+\-]*|-?\d+|[{}():;,]|[^\s]/g;
const attributes = new Set([
  "direction",
  "function",
  "three_state",
  "clocked_on",
  "clocked_on_also",
  "next_state",
  "enable",
  "data_in",
  "bus_type",
  "base_type",
  "data_type",
  "bit_from",
  "bit_to",
  "bit_width",
  "downto",
]);
const groups = new Set([
  "library",
  "cell",
  "pin",
  "ff",
  "latch",
  "ff_bank",
  "latch_bank",
  "bus",
  "type",
  "bundle",
  "statetable",
]);

function parse(source: string, file: string, operation: AbortSignal) {
  const root: Group = { kind: "", args: [], groups: [], attributes: new Map() };
  const stack: (Group | undefined)[] = [root];
  let statement: string[] = [];
  const record = (parent: Group | undefined, parts: string[]) => {
    const [name, colon, ...values] = parts;
    if (parent && colon === ":" && attributes.has(name))
      parent.attributes.set(name, values.join(" "));
    if (parent?.kind === "bundle" && name === "members" && colon === "(")
      parent.members = values.slice(0, -1).filter((value) => value !== ",");
  };
  for (const [raw] of source.matchAll(tokens)) {
    operation.throwIfAborted();
    if (raw.startsWith("/*") || raw.startsWith("//")) continue;
    const token = raw.startsWith('"')
      ? raw.slice(1, -1).replace(/\\\r?\n/g, "")
      : raw;
    const parent = stack.at(-1);
    if (raw === "{") {
      const [kind, paren, ...values] = statement;
      let child: Group | undefined;
      if (parent && paren === "(" && groups.has(kind)) {
        child = {
          kind,
          args: values.slice(0, -1).filter((arg) => arg !== ","),
          groups: [],
          attributes: new Map(),
        };
        parent.groups.push(child);
      }
      stack.push(child);
      if (stack.length > 128)
        throw Error("Liberty nesting limit reached in " + file);
      statement = [];
    } else if (raw === "}") {
      if (stack.length <= 1)
        throw Error("Unexpected closing brace in Liberty file " + file);
      record(parent, statement);
      stack.pop();
      statement = [];
    } else if (raw === ";") {
      record(parent, statement);
      statement = [];
    } else if (raw === ":" && statement[1] === ":" && statement.length > 3) {
      // Some Liberty libraries omit the separator after quoted attributes.
      const name = statement.pop()!;
      record(parent, statement);
      statement = [name, token];
    } else if (parent && statement.length < 256) {
      statement.push(token);
    }
  }
  const libraries = root.groups.filter(({ kind }) => kind === "library");
  if (stack.length !== 1 || !libraries.length)
    throw Error("Expected complete Liberty library groups in " + file);
  return libraries;
}

function unaryPin(expression?: string) {
  let text = expression?.trim();
  while (text?.startsWith("(") && text.endsWith(")"))
    text = text.slice(1, -1).trim();
  const match = text?.match(/^(!|~)?\s*([\w.$]+)(\s*')?$/);
  return (
    match && {
      pin: match[2],
      inverted: Boolean(match[1]) !== Boolean(match[3]),
    }
  );
}

function references(expression: string | undefined, inputs: Set<string>) {
  if (!expression || /[^\w.$\s!~'&+*|^()]/.test(expression)) return;
  const names = expression.match(/[\w.$]+/g) ?? [];
  if (names.some((name) => !inputs.has(name) && name !== "0" && name !== "1"))
    return;
  return [...new Set(names.filter((name) => inputs.has(name)))];
}

function busRange(type: Group | undefined): [number, number] | undefined {
  const spec = type?.attributes;
  if (spec?.get("base_type") !== "array" || spec.get("data_type") !== "bit") return;
  const from = Number(spec.get("bit_from") ?? 0);
  const to = Number(spec.get("bit_to") ?? 0);
  const width = Number(spec.get("bit_width") ?? 1);
  const direction = spec.get("downto");
  if (
    !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
    width !== Math.abs(from - to) + 1 || width > 4096 ||
    (direction !== undefined && direction !== "true" && direction !== "false")
  ) return;
  return direction === undefined
    ? [from, to]
    : direction === "true"
      ? [Math.max(from, to), Math.min(from, to)]
      : [Math.min(from, to), Math.max(from, to)];
}

function typeDefinitions(group: Group) {
  return group.groups.filter(({ kind }) => kind === "type")
    .map((type) => [type.args[0], type] as const);
}

function cellModel(
  cell: Group,
  file: string,
  libraryTypes: ReadonlyMap<string, Group>,
): LibertyCell {
  const pins = cell.groups.filter(
    ({ kind }) => kind === "pin" || kind === "bundle" || kind === "bus",
  );
  const types = new Map([...libraryTypes, ...typeDefinitions(cell)]);
  const buses: LibertyCell["buses"] = [];
  const busMembers = new Map<Group, string[]>();
  const missing: string[] = [];
  for (const pin of pins) {
    if (pin.kind !== "bus") continue;
    const range = busRange(types.get(pin.attributes.get("bus_type") ?? ""));
    const name = pin.args[0];
    if (!range || !name || pin.args.length !== 1 ||
        pin.groups.some(({ attributes }) =>
          attributes.has("function") || attributes.has("three_state") ||
          attributes.has("direction"))) {
      missing.push("bus " + pin.args.join(" "));
      continue;
    }
    buses.push({ pin: name, range });
    const [left, right] = range;
    const step = left <= right ? 1 : -1;
    busMembers.set(pin, Array.from(
      { length: Math.abs(left - right) + 1 },
      (_, index) => name + "[" + (left + step * index) + "]",
    ));
  }
  const names = (pin: Group) => {
    if (pin.kind === "bus") return busMembers.get(pin) ?? [];
    return pin.kind === "bundle" ? (pin.members ?? []) : pin.args;
  };
  const inputs = new Set(
    pins
      .filter(({ attributes }) => attributes.get("direction") === "input")
      .flatMap(names),
  );
  const pinGroups = new Map(
    pins
      .filter(({ kind }) => kind === "bundle" || kind === "bus")
      .map((pin) => [pin.args[0], names(pin)]),
  );
  const outputs: Output[] = [];
  const storage: Storage[] = [];
  const sequential = cell.groups.filter(({ kind }) =>
    ["ff", "latch", "ff_bank", "latch_bank"].includes(kind),
  );
  type State = Omit<Storage, "pin"> & {
    outputs: { pin: string; inverted: boolean }[];
  };
  const stateModels = new Set<State>();
  const variables = new Map<
    string,
    { states: State[]; inverted: boolean } | null
  >();
  for (const { args, kind, attributes } of sequential) {
    const latch = kind.startsWith("latch");
    const bank = kind.endsWith("_bank");
    const count = bank ? Number(args[2]) : 1;
    const clock = unaryPin(attributes.get(latch ? "enable" : "clocked_on"));
    const dataFunction = attributes.get(latch ? "data_in" : "next_state");
    const direct = unaryPin(dataFunction);
    const dataPins = bank && direct ? pinGroups.get(direct.pin) : undefined;
    const scalarData = bank ? undefined : references(dataFunction, inputs);
    if (
      !clock ||
      !inputs.has(clock.pin) ||
      attributes.has("clocked_on_also") ||
      !args[0] ||
      !args[1] ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 4096 ||
      (bank
        ? dataPins?.length !== count ||
          !dataPins.every((pin) => inputs.has(pin))
        : !scalarData)
    ) {
      missing.push("unresolved sequential state " + args[0]);
      continue;
    }
    const edge = latch
      ? clock.inverted
        ? "low"
        : "high"
      : clock.inverted
        ? "falling"
        : "rising";
    const states = Array.from(
      { length: count },
      (_, index): State => ({
        clock: clock.pin,
        edge,
        data: bank ? [dataPins[index]] : scalarData,
        direct:
          direct && !direct.inverted
            ? bank
              ? dataPins[index]
              : direct.pin
            : undefined,
        outputs: [],
      }),
    );
    for (const state of states) stateModels.add(state);
    for (const [variable, inverted] of [
      [args[0], false],
      [args[1], true],
    ] as const)
      variables.set(
        variable,
        variables.has(variable) ? null : { states, inverted },
      );
  }
  for (const pinGroup of pins) {
    const { attributes } = pinGroup;
    if (attributes.get("direction") !== "output") continue;
    const fn = attributes.get("function");
    const unary = unaryPin(fn);
    const deps = references(fn, inputs);
    const pinNames = names(pinGroup);
    const state = unary && variables.get(unary.pin);
    if (!pinNames.length && pinGroup.kind !== "bus") missing.push(pinGroup.args[0]);
    for (const [index, pin] of pinNames.entries()) {
      if (attributes.has("three_state")) missing.push(pin);
      else if (state && state.states.length === pinNames.length) {
        state.states[index].outputs.push({
          pin,
          inverted: unary.inverted !== state.inverted,
        });
      } else if (deps && pinGroup.kind === "pin") {
        outputs.push({
          pin,
          inputs: deps,
          relation:
            unary && inputs.has(unary.pin)
              ? unary.inverted
                ? "inverter"
                : "alias"
              : "logic",
        });
      } else {
        missing.push(pin);
      }
    }
  }
  for (const { outputs: stateOutputs, direct, ...state } of stateModels) {
    const output =
      stateOutputs.find(({ inverted }) => !inverted) ?? stateOutputs[0];
    if (!output) continue;
    storage.push({
      pin: output.pin,
      ...state,
      ...(direct && !output.inverted && { direct }),
    });
    for (const pin of stateOutputs)
      if (pin !== output)
        outputs.push({
          pin: pin.pin,
          inputs: [output.pin],
          relation: pin.inverted === output.inverted ? "alias" : "inverter",
        });
  }
  return { file, outputs, storage, missing, buses };
}

export async function readClockLiberty(
  files: string[],
  operation: AbortSignal,
) {
  const cells = new Map<string, LibertyCell>();
  for (const file of files) {
    operation.throwIfAborted();
    const handle = await open(file, "r");
    let source: string;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
        throw Error("Clock analysis accepts Liberty files up to 32 MiB");
      source = await handle.readFile({ encoding: "utf8", signal: operation });
    } finally {
      await handle.close();
    }
    for (const library of parse(source, file, operation)) {
      const types = new Map(typeDefinitions(library));
      for (const cell of library.groups) {
        const [name] = cell.args;
        if (cell.kind !== "cell" || !name) continue;
        const model = cellModel(cell, file, types);
        const previous = cells.get(name);
        if (
          previous &&
          JSON.stringify({ ...previous, file }) !== JSON.stringify(model)
        )
          throw Error("Conflicting Liberty cell definitions for " + name);
        cells.set(name, previous ?? model);
      }
    }
  }
  return cells;
}
