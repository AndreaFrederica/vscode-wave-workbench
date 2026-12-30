// SPDX-License-Identifier: MPL-2.0

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as path from "node:path";

interface Location {
  file: string;
  line: number;
}
export interface MapDriver extends Location {
  kind: string;
  rhs: string[];
  control: string[];
  guard: { cond: Record<string, unknown>; expect: number }[];
  snippet: string;
  port_ref?: {
    instance: string;
    def?: string;
    port: string;
    direction?: string;
  };
}
export interface MapModule extends Location {
  name: string;
  skipped_members?: number;
  ports: Record<string, Location & { direction: string; width: number }>;
  signals: Record<string, Location & { kind: string; width: number }>;
  loc: Record<string, Location>;
  drivers: Record<string, MapDriver[]>;
  fanin: Record<string, string[]>;
  loads: Record<string, string[]>;
  instances: {
    name: string;
    def: string;
    conns: Record<string, string>;
    conn_dirs?: Record<string, string>;
    line: number;
  }[];
}
export interface McpMaps {
  top: string;
  modules: Record<string, MapModule>;
  instance_tree: Record<string, string>;
  waveformScopes?: Map<string, string>;
  instanceKey?: (scope: string) => string | undefined;
  resolveFile: (file: string) => string;
  sourceFiles: string[];
  diagnostics: number;
  diagnostic_errors?: number;
  diagnostic_warnings?: number;
  diagnostic_lints?: number;
  diagnostics_summary?: {
    errors?: number;
    lints?: number;
    by_code?: Record<string, number>;
    error_by_code?: Record<string, number>;
    lint_by_code?: Record<string, number>;
    actionable_hints?: string[];
  };
  skipped_members_total?: number;
  roots?: string[];
  partial?: boolean;
  auto_resolved?: {
    added_incdirs?: string[];
    added_files?: string[];
    rounds?: number;
    uvm_incdirs?: string[];
  };
  failed_tops?: string[];
  top_note?: string;
  library?: {
    dirs?: string[];
    exts?: string[];
    files?: string[];
    unresolved?: string[];
  };
  skipped_members?: number;
  parse_errors?: string[];
}

export interface MapNet {
  scope: string;
  module: MapModule;
  leaf: string;
  full: string;
  select?: string;
}

// Trace edges may name instances absent from the dump. Reuse the same
// suffix index for those edges and for physical waveform scopes.
function indexInstances(tree: McpMaps["instance_tree"]) {
  const byLeaf = new Map<string, string[]>();
  const basename = (name: string) => name.slice(name.lastIndexOf(".") + 1);
  for (const key of Object.keys(tree)) {
    const leaf = basename(key);
    const matches = byLeaf.get(leaf) ?? [];
    matches.push(key);
    byLeaf.set(leaf, matches);
  }
  return function bestKey(path: string) {
    if (Object.hasOwn(tree, path)) return path;
    const candidates = byLeaf.get(basename(path));
    if (!candidates || candidates.length === 1) return candidates?.[0];
    const parts = path.split(".");
    let longest = 0;
    let best = "";
    let tie = false;
    for (const key of candidates) {
      const suffix = key.split(".");
      let n = 1;
      while (
        n < parts.length &&
        n < suffix.length &&
        parts.at(-1 - n) === suffix.at(-1 - n)
      )
        n++;
      if (n > longest) {
        best = key;
        longest = n;
        tie = false;
      } else if (n === longest && tree[best] !== tree[key]) tie = true;
    }
    if (!tie) return best;
  };
}

export function mapDefinition(maps: McpMaps, scope: string) {
  const key = maps.instanceKey?.(scope) ?? scope;
  return Object.hasOwn(maps.instance_tree, key)
    ? maps.instance_tree[key]
    : maps.waveformScopes?.get(scope);
}

export function signalPath(scope: string, signal: string) {
  return signal.startsWith(scope + ".") ? signal : `${scope}.${signal}`;
}

export function stripMapSelection(name: string) {
  return name.replace(
    /(?:\s*\[\s*-?\d+\s*(?:(?:\+|-)?\s*:\s*-?\d+\s*)?\])+$/,
    "",
  );
}

function mapLeaf(module: MapModule, name: string) {
  if (
    !name.endsWith("]") ||
    Object.hasOwn(module.signals, name) ||
    Object.hasOwn(module.ports, name) ||
    Object.hasOwn(module.drivers, name) ||
    module.instances.some((instance) => instance.name === name)
  )
    return name;
  return stripMapSelection(name);
}

// The nearest resolved instance owns the declaration. Keep struct members
// together, but allow a generate block to expose a name from that module.
export function resolveMapNet(maps: McpMaps, path: string): MapNet | undefined {
  const lastDot = path.lastIndexOf(".");
  for (let dot = lastDot; dot > 0; dot = path.lastIndexOf(".", dot - 1)) {
    const scope = path.slice(0, dot);
    const owner = mapDefinition(maps, scope);
    if (!owner || !Object.hasOwn(maps.modules, owner)) continue;
    const module = maps.modules[owner];
    let name = path.slice(lastDot + 1);
    let leaf = mapLeaf(module, name);
    if (
      dot < lastDot &&
      !Object.hasOwn(module.signals, leaf) &&
      !Object.hasOwn(module.ports, leaf)
    ) {
      name = path.slice(dot + 1);
      leaf = mapLeaf(module, name);
    }
    return {
      scope,
      module,
      leaf,
      full: signalPath(scope, leaf),
      ...(leaf !== name && { select: path }),
    };
  }
}

function resolveSources(
  files: string[],
  directory: string,
  buildRoot?: string,
) {
  const bases = buildRoot ? [buildRoot] : [];
  for (let level = 0; level <= 8; level++) {
    bases.push(directory);
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  const suffixes = new Map<string, string | null>();
  for (const file of files) {
    const parts = file.split(path.sep).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join(path.sep);
      const prior = suffixes.get(suffix);
      suffixes.set(suffix, prior === undefined || prior === file ? file : null);
    }
  }
  const cached = new Map<string, string>();
  return (file: string) => {
    if (!file) return "";
    const previous = cached.get(file);
    if (previous !== undefined) return previous;

    // Explicit source files can rebind a map recorded in another checkout.
    const parts = path.normalize(file).split(path.sep);
    const moved = parts
      .map((_, index) => suffixes.get(parts.slice(index).join(path.sep)))
      .find((match): match is string => !!match);
    const candidates = path.isAbsolute(file)
      ? [...(moved ? [moved] : []), file]
      : [
          ...bases.map((base) => path.resolve(base, file)),
          ...(moved ? [moved] : []),
          path.resolve(file),
        ];
    const found = candidates.find((candidate) => existsSync(candidate)) ?? file;
    cached.set(file, found);
    return found;
  };
}

export async function readMcpMaps(
  file: string,
  sources: string[],
  scopeMap: Record<string, string>,
  operation: AbortSignal,
) {
  const data: McpMaps & { build_root?: unknown; source_files?: unknown } =
    JSON.parse(await readFile(file, { encoding: "utf8", signal: operation }));
  if (
    !data?.modules ||
    !data.instance_tree ||
    typeof data.modules !== "object" ||
    typeof data.instance_tree !== "object"
  )
    throw Error(`Invalid RTL maps in ${file}`);
  data.resolveFile = resolveSources(
    sources,
    path.dirname(file),
    typeof data.build_root === "string" ? data.build_root : undefined,
  );
  const recorded = Array.isArray(data.source_files)
    ? data.source_files.filter(
        (entry): entry is string => typeof entry === "string" && !!entry,
      )
    : [];
  const inventory = recorded.length
    ? recorded
    : Object.values(data.modules)
        .map(({ file }) => file)
        .filter(Boolean);
  data.sourceFiles = sources.length
    ? sources.slice()
    : [...new Set(inventory.map(data.resolveFile))].sort();
  data.modules = Object.assign(Object.create(null), data.modules);
  data.instance_tree = Object.assign(Object.create(null), data.instance_tree);
  data.waveformScopes = new Map(Object.entries(scopeMap));
  data.instanceKey = indexInstances(data.instance_tree);
  for (const module of Object.values(data.modules)) {
    module.drivers ??= {};
    module.signals ??= {};
    module.loc ??= {};
    module.ports ??= {};
    module.loads ??= {};
    module.fanin ??= {};
    module.instances ??= [];
    for (const rows of Object.values(module.drivers)) {
      for (const row of rows) {
        if (!Array.isArray(row.rhs)) row.rhs = [];
        if (!Array.isArray(row.control)) row.control = [];
        if (!Array.isArray(row.guard))
          row.guard = [{ cond: { k: "unknown" }, expect: 1 }];
        row.snippet ??= "";
      }
    }
    for (const instance of module.instances) instance.conns ??= {};
  }
  return data;
}
