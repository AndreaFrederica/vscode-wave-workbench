// SPDX-License-Identifier: MPL-2.0

import { setImmediate } from "node:timers/promises";
import {
  digitalValue,
  readSignalEvents,
  type CompareSource,
} from "./wave-compare";
import { stableValues } from "./wave-clock-queries";
import { fstTimelines } from "./wave-mcp-values";
import { compileWindowPredicate } from "./wave-window-predicate";
import { formatTime } from "./wave-mcp-time";
import {
  mapDefinition as definition,
  resolveMapNet as resolve,
  signalPath,
  stripMapSelection,
  type MapDriver,
  type MapModule,
  type MapNet as Net,
  type McpMaps,
} from "./wave-mcp-maps";
import { createDownstreamSampler } from "./wave-downstream";
import { findMcpSignal, signalOrigin } from "./wave-mcp-signal";

type Side = "fanin" | "loads";
type Context = { maps: McpMaps; source?: CompareSource };
type PointValue = string | undefined;

function entries<T>(table: Record<string, T>, key: string) {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function driversFor(module: MapModule, leaf: string) {
  return (
    entries(module.drivers, leaf) ??
    Object.entries(module.drivers)
      .filter(([key]) => key.startsWith(leaf + "."))
      .flatMap(([, rows]) => rows)
  );
}

function peerPorts(maps: McpMaps, net: Net, side?: Side) {
  const port = (direction: string | undefined) =>
    !side ||
    !direction ||
    direction === "inout" ||
    direction === (side === "loads" ? "input" : "output");
  const peers = [];
  for (const child of net.module.instances) {
    const childModule = entries(maps.modules, child.def);
    for (const [name, connection] of Object.entries(child.conns)) {
      const direction =
        (childModule && entries(childModule.ports, name)?.direction) ??
        (child.conn_dirs && entries(child.conn_dirs, name));
      if (connection === net.leaf && port(direction))
        peers.push(signalPath(signalPath(net.scope, child.name), name));
    }
  }
  return [...new Set(peers)].sort();
}

function parentLoads(maps: McpMaps, net: Net) {
  for (
    let boundary = net.scope.lastIndexOf(".");
    boundary > 0;
    boundary = net.scope.lastIndexOf(".", boundary - 1)
  ) {
    const scope = net.scope.slice(0, boundary);
    const moduleType = definition(maps, scope);
    const module = moduleType && entries(maps.modules, moduleType);
    const instance = net.scope.slice(boundary + 1).split(".", 1)[0];
    const loads =
      module && entries(module.loads, signalPath(instance, net.leaf));
    if (loads?.length) return loads.map((load) => signalPath(scope, load));
  }
  return [];
}

function parentConnection(maps: McpMaps, net: Net, side: Side) {
  const port = entries(net.module.ports, net.leaf);
  if (
    port?.direction !== (side === "loads" ? "output" : "input") &&
    port?.direction !== "inout"
  )
    return {};
  const boundary = net.scope.lastIndexOf(".");
  if (boundary < 1) return {};
  const parent = net.scope.slice(0, boundary);
  const type = definition(maps, parent);
  const module = type && entries(maps.modules, type);
  if (!module) return {};
  const child = module.instances.find(
    (instance) => instance.name === net.scope.slice(boundary + 1),
  );
  const signal = child && entries(child.conns, net.leaf);
  if (
    !signal ||
    (!entries(module.signals, signal) && !entries(module.ports, signal))
  )
    return {};
  return { port_connections: [signalPath(parent, signal)] };
}

function localPaths(net: Net, side: Side, transitiveLimit?: number) {
  function fetch(leaf: string) {
    const defined = entries(net.module[side], leaf);
    if (defined) return defined;
    // Partial maps can omit relationship entries while retaining assignments.
    if (side === "fanin")
      return driversFor(net.module, leaf).flatMap((row) =>
        row.port_ref
          ? [signalPath(row.port_ref.instance, row.port_ref.port)]
          : [...row.rhs, ...row.control],
      );
    return Object.entries(net.module.drivers).flatMap(([target, rows]) =>
      rows.some((row) => row.rhs.includes(leaf) || row.control.includes(leaf))
        ? [target]
        : [],
    );
  }
  const pending = [...fetch(net.leaf)];
  // A one-hop request returns every direct dependency in declaration order.
  // A cone uses a depth-first traversal, then sorts the bounded result.
  if (transitiveLimit === undefined)
    return pending.map((name) => signalPath(net.scope, name));
  const all = new Set<string>();
  while (pending.length && all.size < transitiveLimit) {
    const leaf = pending.pop()!;
    if (all.has(leaf)) continue;
    all.add(leaf);
    for (const child of fetch(leaf)) pending.push(child);
  }
  return [...all].sort().map((name) => signalPath(net.scope, name));
}

function cone(
  maps: McpMaps,
  net: Net,
  side: Side,
  depth: number,
  limit: number,
) {
  const seen = new Set<string>();
  function walk(current: Net, hops: number): string[] {
    const direct = localPaths(current, side, depth > 1 ? limit : undefined);
    if (direct.length) return direct;
    seen.add(current.full);
    const peers = peerPorts(maps, current, side).filter(
      (path) => !seen.has(path),
    );
    if (hops < 1) return peers;
    const reached = new Set(peers);
    for (const path of peers) {
      const peer = resolve(maps, path);
      if (!peer) continue;
      for (const node of walk(peer, hops - 1)) reached.add(node);
      if (reached.size >= limit) break;
    }
    return [...reached].sort().slice(0, limit);
  }
  return walk(net, depth - 1);
}

function valueReader(
  source: CompareSource,
  operation: AbortSignal,
  includeAggregates = false,
) {
  type Descriptor = Awaited<ReturnType<typeof findMcpSignal>>;
  const signals = new Map<string, Promise<Descriptor | undefined>>();
  const points = new Map<string, Promise<PointValue>>();
  const recent = new Map<string, Promise<bigint>>();
  function descriptor(path: string) {
    let pending = signals.get(path);
    if (!pending) {
      pending = findMcpSignal(source.backend, path).catch(() => {
        operation.throwIfAborted();
        return undefined;
      });
      signals.set(path, pending);
    }
    return pending;
  }
  function at(path: string, tick: bigint) {
    const key = `${tick}:${path}`;
    let pending = points.get(key);
    if (!pending) {
      pending = descriptor(path).then(async (row) => {
        // A reconstructed array has a value for signal_values, but the
        // trace cannot attribute it to a single recorded net.
        if (!row?.supported || (row.members && !includeAggregates)) return;
        if (tick < BigInt(source.meta.start) || tick > BigInt(source.meta.end))
          return "";
        let latest: PointValue;
        for await (const [at, raw] of readSignalEvents(
          source,
          row,
          tick,
          tick,
          operation,
          false,
          64,
        )) {
          if (at <= tick)
            latest = row.real || row.text ? raw : digitalValue(raw, row);
        }
        return latest;
      });
      points.set(key, pending);
    }
    return pending;
  }
  function recentlyChanged(path: string, tick: bigint) {
    const key = `${tick}:${path}`;
    let pending = recent.get(key);
    if (!pending) {
      pending = descriptor(path).then(async (row) => {
        if (!row?.supported || row.members) return -1n;
        const begin = tick - 100000n;
        const start =
          begin > BigInt(source.meta.start) ? begin : BigInt(source.meta.start);
        let last = -1n;
        const page = Math.max(
          4,
          Math.min(1024, Math.floor(1048576 / row.width)),
        );
        for await (const [at] of readSignalEvents(
          { ...source, includeInitial: false },
          row,
          start,
          tick,
          operation,
          false,
          page,
        )) {
          if (at >= start) last = at;
        }
        return last;
      });
      recent.set(key, pending);
    }
    return pending;
  }
  return { at, descriptor, recentlyChanged };
}

type Reader = ReturnType<typeof valueReader>;

function guardLimit(driver: MapDriver) {
  if (/\bdefault\s*:/.test(driver.snippet))
    return "The map omits case label exclusions. A match of the exported guard leaves this branch undecided.";
}

function compileGuard(driver: MapDriver) {
  const names = new Set<string>();
  const clauses = (driver.guard ?? []).map(({ cond, expect = 1 }) => {
    try {
      const predicate = compileWindowPredicate(cond, true, "guard");
      for (const name of predicate.signals) names.add(name);
      return { predicate, expect };
    } catch {
      // Unsupported elaborator expressions leave this clause undecidable.
      return undefined;
    }
  });
  return {
    names: [...names],
    evaluate(read: (name: string) => PointValue, mode: "active" | "fsm") {
      let unknown = false;
      for (const clause of clauses) {
        const value = clause?.predicate.evaluate(read);
        if (
          value === undefined ||
          !clause ||
          (clause.expect !== 0 && clause.expect !== 1)
        ) {
          // Active-driver selection stops at the first unknown. For FSM
          // reachability, a later false clause can still exclude this branch.
          if (mode === "active") return null;
          unknown = true;
        } else if (value !== Boolean(clause.expect)) return false;
      }
      return unknown ? null : true;
    },
  };
}

function evaluateGuards() {
  const compiled = new WeakMap<MapDriver, ReturnType<typeof compileGuard>>();
  return async function guardState(
    driver: MapDriver,
    read: (signal: string) => Promise<PointValue>,
  ) {
    let guard = compiled.get(driver);
    if (!guard) {
      guard = compileGuard(driver);
      compiled.set(driver, guard);
    }
    const values = new Map(
      await Promise.all(
        guard.names.map(async (name) => [name, await read(name)] as const),
      ),
    );
    return guard.evaluate((name) => values.get(name), "active");
  };
}

function sourceRow(maps: McpMaps, row: MapDriver) {
  return {
    kind: row.kind,
    file: row.file ? maps.resolveFile(row.file) : null,
    line: row.line,
    snippet: row.snippet,
  };
}

function selection(net: Net) {
  return net.select
    ? {
        select_of: stripMapSelection(net.select),
        select_note:
          "The trace samples the selected bits. Connectivity describes the whole vector.",
      }
    : {};
}

function empty(net: Net | undefined, side: Side, map: McpMaps) {
  if (!net)
    return {
      reason: "unresolved_path",
      hint: "The RTL map does not resolve this path to a module.",
    };
  const { module, scope, leaf } = net;
  const input = entries(module.ports, leaf);
  const signal = entries(module.signals, leaf);
  if (!input && !signal) {
    if (
      module.instances.some((row) => row.name === leaf) ||
      definition(map, net.full)
    )
      return {
        reason: "is_an_instance",
        hint: "Specify an instance port or signal.",
      };
    return {
      reason: "parameter_or_constant",
      hint: "The map has no signal declaration. This may be a constant or an omitted declaration.",
    };
  }
  if (side === "fanin" && input?.direction === "input")
    return { reason: "primary_input", hint: "The port is driven externally." };
  if (side === "fanin" && input?.direction === "inout")
    return {
      reason: "inout_port",
      hint: "The map may omit bidirectional drivers.",
    };
  if (side === "loads" && input?.direction === "input")
    return {
      reason: "unused_input",
      hint: "The map records no local loads for this input.",
    };
  if (side === "loads" && input?.direction === "output") {
    // Waveform-only wrapper scopes can help locate a module without proving
    // that the RTL netlist contains its parent or any external loads.
    const hasParent = Object.keys(map.instance_tree).some((key) =>
      scope.startsWith(key + "."),
    );
    return {
      reason: hasParent ? "submodule_output_port" : "dut_output_port",
      hint: "The map has no explicit consuming assignment for this output.",
    };
  }
  if (signal)
    return {
      reason: side === "loads" ? "unused_signal" : "undriven_signal",
      hint:
        side === "loads"
          ? "The map records no loads for this declaration."
          : "The map records no internal driver for this declaration.",
    };
  return {
    reason: "genuinely_empty",
    hint: "The map has no connectivity records for this port.",
  };
}

function firstLocalDriver(maps: McpMaps, net: Net) {
  const visited = new Set([net.full]);
  const queue = [net];
  for (const current of queue) {
    const drivers = driversFor(current.module, current.leaf);
    if (drivers.length) return { net: current, drivers };
    for (const path of peerPorts(maps, current, "fanin")) {
      if (visited.size >= 256 || visited.has(path)) continue;
      visited.add(path);
      const peer = resolve(maps, path);
      if (peer) queue.push(peer);
    }
  }
}

async function activeRows(
  maps: McpMaps,
  net: Net,
  drivers: MapDriver[],
  reader: Reader,
  tick: bigint,
  evaluate: ReturnType<typeof evaluateGuards>,
) {
  const read = (name: string) => reader.at(signalPath(net.scope, name), tick);
  const values = async (names: string[]) =>
    Object.fromEntries(
      await Promise.all(
        names.map(async (name) => [name, (await read(name)) ?? null]),
      ),
    );
  return Promise.all(
    drivers.map(async (row, index) => {
      const active = row.guard?.length ? await evaluate(row, read) : null;
      const limit = guardLimit(row);
      return {
        ...sourceRow(maps, row),
        driver_unique_id: `${net.module.name}.${net.leaf}#${index}`,
        rhs: row.rhs,
        control: row.control,
        rhs_values: await values(row.rhs),
        control_values: await values(row.control),
        guard_active: active,
        ...(row.port_ref && { driven_by_instance_port: row.port_ref }),
        ...(limit && {
          guard_limit: limit,
          guard_confirmed: active === false ? false : null,
        }),
      };
    }),
  );
}

async function activeIndex(
  net: Net,
  drivers: MapDriver[],
  rows: Awaited<ReturnType<typeof activeRows>>,
  reader: Reader,
  tick: bigint,
) {
  const matched = rows
    .map((row, index) => (row.guard_active === true ? index : -1))
    .filter((index) => index >= 0);
  if (rows.length === 1)
    return {
      likely_active_index: 0,
      selection_method: "single",
      guard_matches: matched,
    };
  if (matched.length === 1)
    return {
      likely_active_index: matched[0],
      selection_method: "guard",
      guard_matches: matched,
    };
  let best: number | null = null;
  let bestChange = -2n;
  let bestData = false;
  for (const [index, driver] of drivers.entries()) {
    const changes = await Promise.all(
      [...new Set([...driver.rhs, ...driver.control])].map((name) =>
        reader.recentlyChanged(signalPath(net.scope, name), tick),
      ),
    );
    const mostRecent = changes.reduce(
      (last, time) => (time > last ? time : last),
      -1n,
    );
    const hasRhs = driver.rhs.length !== 0;
    if (
      mostRecent > bestChange ||
      (mostRecent === bestChange && hasRhs && !bestData)
    ) {
      best = index;
      bestChange = mostRecent;
      bestData = hasRhs;
    }
  }
  const undecided = drivers.some(
    (driver, index) =>
      driver.guard?.length && rows[index].guard_active === null,
  );
  return {
    likely_active_index: best,
    selection_method: undecided ? "heuristic(guard-x)" : "heuristic",
    guard_matches: matched,
  };
}

type Tree = {
  signal: string;
  value: string | null;
  hex: string | null;
  select_of?: string;
  select_note?: string;
  aggregated_from?: number;
  truncated?: true;
  boundary?: string;
  driver?: ReturnType<typeof sourceRow> & {
    selection_method: string;
    evidence?: "single_structural_driver" | "incomplete_mapped_guard";
    guard_limit?: string;
  };
  contributors?: Tree[];
  driver_conflict?: {
    reason: string;
    active_driver_count: number;
    total_driver_count: number;
  };
  conflicting_drivers?: {
    driver: NonNullable<Tree["driver"]>;
    contributors?: Tree[];
  }[];
  crosses_into?: MapDriver["port_ref"];
  note?: string;
};

const hasUnknown = (value: string | null | undefined) =>
  !!value && /[xz]/i.test(value);

async function mapTree(
  path: string,
  tick: bigint,
  mode: "trace_value" | "trace_x",
  depthLimit: number,
  { maps, source }: Context & { source: CompareSource },
  operation: AbortSignal,
) {
  const reader = valueReader(source, operation);
  const { at, descriptor } = reader;
  const evaluate = evaluateGuards();
  const root = await at(path, tick);
  const time = formatTime(tick, source.meta.scale);
  const envelope = { available: true, signal: path, time };
  if (mode === "trace_x" && !hasUnknown(root))
    return root === undefined
      ? {
          ...envelope,
          result: "no-x",
          value: null,
          observed: false,
          note: "No recorded waveform value at this time.",
        }
      : {
          ...envelope,
          result: "no-x",
          value: root,
          note: "The signal has no X/Z at this time.",
        };

  const visited = new Set<string>();
  const summary = {
    max_depth: 0,
    total_nodes: 0,
    truncated_nodes: 0,
    modules_crossed: 0,
  };
  async function build(signal: string, depth: number): Promise<Tree> {
    operation.throwIfAborted();
    const net = resolve(maps, signal);
    const value = (await at(signal, tick)) ?? null;
    const recorded = depth === 0 ? await descriptor(signal) : undefined;
    const origin = recorded && signalOrigin(recorded);
    const row: Tree = {
      signal,
      value,
      hex:
        value && /^[01]+$/.test(value)
          ? BigInt("0b" + value).toString(16)
          : null,
      ...(origin && "aggregated_from" in origin && origin),
      ...(net && selection(net)),
    };
    summary.total_nodes++;
    summary.max_depth = Math.max(summary.max_depth, depth);
    if (depth >= depthLimit || visited.has(signal)) {
      row.truncated = true;
      summary.truncated_nodes++;
      return row;
    }
    visited.add(signal);
    if (!net) {
      row.boundary = "unresolved-module";
      return row;
    }
    const contributors = async (
      paths: string[],
      requireUnknown = mode === "trace_x",
    ) => {
      const result: Tree[] = [];
      for (const path of new Set(paths)) {
        if (summary.total_nodes >= 2048) {
          if (!row.truncated) summary.truncated_nodes++;
          row.truncated = true;
          break;
        }
        if (requireUnknown && !hasUnknown(await at(path, tick))) continue;
        result.push(await build(path, depth + 1));
      }
      return result;
    };
    const drivers = driversFor(net.module, net.leaf);
    if (!drivers.length) {
      row.boundary = "primary-input/port/constant";
      return row;
    }
    const annotations = await activeRows(
      maps,
      net,
      drivers,
      reader,
      tick,
      evaluate,
    );
    const selected = await activeIndex(net, drivers, annotations, reader, tick);
    const inputsOf = (driver: MapDriver) =>
      [...driver.rhs, ...driver.control].map((name) =>
        signalPath(net.scope, name),
      );
    const pathsOf = (driver: MapDriver) =>
      driver.kind === "instance_port" && driver.port_ref
        ? [
            signalPath(
              signalPath(net.scope, driver.port_ref.instance),
              driver.port_ref.port,
            ),
          ]
        : inputsOf(driver);
    const selectedIndex = selected.likely_active_index;
    if (selected.guard_matches.length > 1) {
      row.driver_conflict = {
        active_driver_count: selected.guard_matches.length,
        total_driver_count: drivers.length,
        reason: "multiple drivers active at this time (bus contention -> X)",
      };
      row.conflicting_drivers = [];
      for (const index of selected.guard_matches) {
        const driver = drivers[index];
        const dependencies = await contributors(inputsOf(driver), false);
        const limit = guardLimit(driver);
        row.conflicting_drivers.push({
          driver: {
            ...sourceRow(maps, driver),
            selection_method: "conflict",
            ...(limit && {
              guard_limit: limit,
              evidence: "incomplete_mapped_guard",
            }),
          },
          ...(dependencies.length && { contributors: dependencies }),
        });
      }
    } else if (selectedIndex !== null) {
      const driver = drivers[selectedIndex];
      const structural =
        drivers.length === 1 &&
        annotations[selectedIndex].guard_active === false;
      const limit = guardLimit(driver);
      row.driver = {
        ...sourceRow(maps, driver),
        selection_method: selected.selection_method,
        ...(limit && {
          guard_limit: limit,
          evidence: "incomplete_mapped_guard",
        }),
        ...(structural && { evidence: "single_structural_driver" }),
      };
      if (driver.kind === "instance_port" && driver.port_ref) {
        row.crosses_into = driver.port_ref;
        summary.modules_crossed++;
      }
      if (structural)
        row.note =
          "The map lists one driver. Its guard excludes the settled sample. A held value can come from an earlier write.";
      else if (limit) row.note = limit;
      else if (driver.kind === "nonblocking")
        row.note = "Sequential value. Guards use the requested settled sample.";
      const dependencies = await contributors(pathsOf(driver));
      if (dependencies.length) row.contributors = dependencies;
    } else {
      row.note =
        "The map and settled samples do not determine a unique driver.";
    }
    return row;
  }
  const tree = await build(path, 0);
  return {
    ...envelope,
    mode,
    tree,
    tree_summary: summary,
    ...(mode === "trace_x" && {
      note: "The tree follows X/Z-valued dependencies in the recorded sample.",
    }),
  };
}

export async function runMcpMapTrace(
  name: string,
  args: Record<string, unknown>,
  context: Context,
  operation: AbortSignal,
) {
  const { maps, source } = context;
  if (name === "driver_contributors") {
    const id = String(args.driver_unique_id ?? "");
    const key = /^([^.]+)\.(.*)#\s*([+-]?\d+)\s*$/.exec(id);
    const module = key && entries(maps.modules, key[1]);
    if (!module || !key)
      return { available: false, reason: `unknown driver id ${id}` };
    const index = Number(key[3]);
    const row = driversFor(module, key[2]).at(index);
    if (!row)
      return {
        available: false,
        reason: `driver index ${index} out of range for ${id}`,
      };
    return {
      available: true,
      driver_unique_id: id,
      rhs_signals: row.rhs,
      control_signals: row.control,
      ...sourceRow(maps, row),
    };
  }
  const path = String(args.path ?? "");
  const reply = { available: true, signal: path };
  const net = resolve(maps, path);
  const depth = Math.max(
    1,
    Math.min(
      name.startsWith("trace_") ? 50 : 8,
      Number(args.max_depth ?? (name.startsWith("trace_") ? 12 : 1)),
    ),
  );
  const limit = Math.min(4096, Number(args.limit ?? 500));
  const tick = typeof args.time === "string" ? BigInt(args.time) : undefined;
  if (name === "trace_value" || name === "trace_x") {
    if (!source || tick === undefined)
      return {
        ...reply,
        available: false,
        reason: "Specify an open waveform and time.",
      };
    return mapTree(path, tick, name, depth, { maps, source }, operation);
  }
  if (!net) {
    if (name === "active_drivers")
      return { available: false, reason: `cannot resolve module for ${path}` };
    const keys: Record<string, string> = {
      signal_connectivity: "connected",
      signal_drivers: "drivers",
      signal_loads: "loads",
      signal_fanin: "fan_in",
      signal_downstream: "fan_out",
    };
    return {
      ...reply,
      [keys[name] ?? "results"]: [],
      ...empty(net, "fanin", maps),
    };
  }
  const select = selection(net);
  switch (name) {
    case "signal_connectivity": {
      const paths = [
        ...localPaths(net, "fanin"),
        ...localPaths(net, "loads"),
        ...peerPorts(maps, net),
      ];
      const connected = [...new Set(paths)].sort();
      return {
        ...reply,
        connected,
        ...(connected.length ? select : empty(net, "loads", maps)),
      };
    }
    case "signal_fanin": {
      const fan_in = cone(maps, net, "fanin", depth, limit);
      return {
        ...reply,
        fan_in,
        ...(fan_in.length
          ? select
          : {
              ...empty(net, "fanin", maps),
              ...parentConnection(maps, net, "fanin"),
            }),
      };
    }
    case "signal_loads": {
      const local = localPaths(net, "loads");
      const upstream = local.length ? [] : parentLoads(maps, net);
      const loads = local.length
        ? local
        : upstream.length
          ? upstream
          : peerPorts(maps, net, "loads");
      return {
        ...reply,
        loads,
        ...(loads.length ? select : empty(net, "loads", maps)),
      };
    }
    case "signal_drivers": {
      const found = firstLocalDriver(maps, net);
      if (!found)
        return {
          ...reply,
          module: net.module.name,
          drivers: [],
          ...empty(net, "fanin", maps),
          ...parentConnection(maps, net, "fanin"),
        };
      const owner =
        found.net === net
          ? path.slice(0, path.lastIndexOf("."))
          : found.net.scope;
      return {
        ...reply,
        ...select,
        module: found.net.module.name,
        ...(net.full !== found.net.full && { resolved_via: found.net.full }),
        drivers: found.drivers.map((row, i) => ({
          ...sourceRow(maps, row),
          rhs: row.rhs.map((name) => signalPath(owner, name)),
          control: row.control.map((name) => signalPath(owner, name)),
          ...(row.guard?.length && { guard: row.guard }),
          ...(row.port_ref && { port_ref: row.port_ref }),
          driver_unique_id: `${found.net.module.name}.${found.net.leaf}#${i}`,
        })),
      };
    }
    case "active_drivers": {
      if (!source || tick === undefined)
        return {
          ...reply,
          available: false,
          reason: "Specify an open waveform and time.",
        };
      const drivers = driversFor(net.module, net.leaf);
      if (!drivers.length)
        return {
          ...reply,
          time: formatTime(tick, source.meta.scale),
          active_drivers: [],
          ...empty(net, "fanin", maps),
        };
      const reader = valueReader(source, operation);
      const rows = await activeRows(
        maps,
        net,
        drivers,
        reader,
        tick,
        evaluateGuards(),
      );
      const selected = await activeIndex(net, drivers, rows, reader, tick);
      return {
        ...reply,
        ...select,
        module: net.module.name,
        time: formatTime(tick, source.meta.scale),
        active_drivers: rows,
        ...selected,
        note: selected.selection_method.startsWith("heuristic")
          ? "Ranks candidates by recent input activity. This is approximate attribution."
          : "Selection describes the mapped driver and guards at the settled sample.",
      };
    }
    case "signal_downstream": {
      const fan_out = cone(maps, net, "loads", depth, limit);
      if (!fan_out.length)
        return {
          ...reply,
          fan_out,
          ...empty(net, "loads", maps),
          ...parentConnection(maps, net, "loads"),
        };
      if (tick === undefined || !source)
        return {
          ...reply,
          ...select,
          fan_out,
          ...(tick !== undefined &&
            !source && {
              timing_note:
                "This session has no waveform. The result contains RTL reachability.",
            }),
        };
      const sampler = createDownstreamSampler(
        {
          source,
          tick,
          end: BigInt(source.meta.end),
          maxEvents: 100_000,
          recordedOnly: true,
        },
        operation,
      );
      try {
        const downstream = [];
        for (const path of fan_out) {
          const sample = await sampler.firstChange(path, tick);
          downstream.push({
            path,
            in_waveform: sample.status !== "missingSignal",
            ...(sample.status !== "missingSignal" && {
              first_change_after:
                sample.status === "observed"
                  ? formatTime(sample.change.tick, source.meta.scale)
                  : null,
            }),
            timing_status: sample.status,
          });
        }
        return {
          ...reply,
          ...select,
          fan_out,
          after: formatTime(tick, source.meta.scale),
          downstream,
          note: "Reachability comes from the netlist. Waveform timing shows correlation.",
        };
      } finally {
        await sampler.close();
      }
    }
  }
  throw Error(`Unknown trace tool ${name}.`);
}

function expressionText(node: unknown, depth = 0): string {
  if (!node || typeof node !== "object" || depth > 256) return "?";
  const term = node as Record<string, unknown>;
  switch (term.k) {
    case "sig":
      return String(term.name);
    case "const":
      return String(term.lit);
    case "un":
      return `${String(term.op)}(${expressionText(term.a, depth + 1)})`;
    case "bin":
      return `(${expressionText(term.l, depth + 1)} ${String(term.op)} ${expressionText(term.r, depth + 1)})`;
    case "bitselect":
      return `${expressionText(term.base, depth + 1)}[${String(term.idx)}]`;
    case "cond":
      return `(${expressionText(term.cond, depth + 1)} ? ${expressionText(term.t, depth + 1)} : ${expressionText(term.f, depth + 1)})`;
    default:
      return String(term.k || "?");
  }
}

export async function annotateMcpMapFsmTransitions(
  path: string,
  ticks: BigUint64Array,
  { maps, source }: Context,
  operation: AbortSignal,
) {
  const target = resolve(maps, path);
  const found = target && firstLocalDriver(maps, target);
  if (!found || !source)
    return {
      branches_note:
        "No mapped RTL branches with waveform samples were available.",
    };
  const scope = path.slice(0, path.lastIndexOf("."));
  const paths = new Map<string, string>();
  const states = found.drivers.map((row) => {
    const guard =
      (row.guard ?? [])
        .map(({ cond, expect = 1 }) =>
          expect ? expressionText(cond) : `!(${expressionText(cond)})`,
        )
        .join(" && ") || "(unconditional)";
    const limit = guardLimit(row);
    const summary = {
      ...sourceRow(maps, row),
      guard,
      taken: false,
      count: 0,
      undecidable: 0,
      first_time: undefined as string | undefined,
    };
    const compiled = compileGuard(row);
    for (const name of compiled.names) paths.set(name, signalPath(scope, name));
    return { summary, limit, compiled };
  });

  // Use one scan for all guards and all transitions. A slow point-query
  // fallback is needed only for readers without a digital column projection.
  const start = BigInt(source.meta.start);
  const probe = (tick: bigint) => (tick > start ? tick - 1n : start);
  const batch =
    ticks.length && paths.size
      ? (
          await fstTimelines(
            source,
            [...paths.values()],
            probe(ticks[0]),
            probe(ticks[ticks.length - 1]),
            1,
            operation,
          )
        )?.batch
      : undefined;
  const held = batch && stableValues(batch);
  const points =
    !held && paths.size ? valueReader(source, operation, true) : undefined;
  let sampled = 0;
  for (const tick of ticks) {
    const before = probe(tick);
    if ((batch && before > batch.end) || (points && sampled >= 4096)) break;
    if (++sampled % 2048 === 0)
      await setImmediate(undefined, { signal: operation });
    const values =
      points &&
      new Map(
        await Promise.all(
          [...paths].map(
            async ([name, full]) =>
              [name, await points.at(full, before)] as const,
          ),
        ),
      );
    const read = (name: string) =>
      held ? held(paths.get(name)!, before) : values?.get(name);
    for (const { summary, limit, compiled } of states) {
      const verdict = compiled.evaluate(read, "fsm");
      if (verdict === true) {
        summary.count++;
        summary.taken = true;
        summary.first_time ??= formatTime(tick, source.meta.scale);
      }
      if (verdict === null || (verdict === true && limit))
        summary.undecidable++;
    }
  }
  const branches = states.map(({ summary, limit }) => ({
    ...summary,
    ...(summary.undecidable && {
      undecided_at: summary.undecidable,
      undecided_note:
        "Some transition instants lack sufficient guard evidence.",
    }),
    ...(limit && {
      guard_limit: limit,
      confirmed_count: 0,
      taken_confirmed: null,
    }),
  }));
  return {
    branches,
    ...(ticks.length > sampled && {
      branches_truncated: true,
      branches_sampled: sampled,
    }),
    branches_note:
      "Mapped guards use recorded values immediately before each sampled transition.",
  };
}
