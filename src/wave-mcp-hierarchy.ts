// SPDX-License-Identifier: MPL-2.0

import { open } from "node:fs/promises";
import * as nodePath from "node:path";
import {
  aggregateSignals,
  fstSignal,
  signalMetadata,
  signalCategoryOrder,
  type FstSignal,
} from "./wave-mcp-fst-signals";
import { FST_SV_ARRAY, type Location } from "./shared/protocol";
import type { CompareSource } from "./wave-compare";
import { resolveMapNet, type McpMaps } from "./wave-mcp-maps";
import { queryStaticRtl } from "./wave-mcp-static";
import type { WaveToolHandler } from "./wave-tools";

type Options = {
  maps?: McpMaps;
  scopeMap: Record<string, string>;
  files: string[];
  staticId?: string;
  call: WaveToolHandler;
};

const scopeKinds = [
  "module",
  "task",
  "function",
  "begin",
  "fork",
  "generate",
  "struct",
  "union",
  "class",
  "interface",
  "package",
  "program",
];
scopeKinds[FST_SV_ARRAY] = "sv_array";
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const basename = (name: string) => name.slice(name.lastIndexOf(".") + 1);
const parentPath = (name: string) =>
  name.slice(0, Math.max(0, name.lastIndexOf(".")));
const contains = (text: string, filter: unknown) =>
  typeof filter !== "string" ||
  text.toLowerCase().includes(filter.toLowerCase());
const level = (name: string) => (name ? name.split(".").length : 0);

type RtlInstance = Pick<
  Location,
  "fullname" | "module" | "definitionFile" | "definitionLine"
>;

async function generatedHierarchy(
  staticId: string,
  call: WaveToolHandler,
  operation: AbortSignal,
) {
  const instances = new Map<string, RtlInstance>();
  const roots = new Map<string, RtlInstance | undefined>();
  const bindings = new Map<string, RtlInstance>();
  for (let offset: number | null = 0; offset !== null; ) {
    operation.throwIfAborted();
    const page = (await call(
      "wave_static_instances",
      {
        sessionId: staticId,
        depth: 128,
        modulesOnly: true,
        offset,
        limit: 1024,
      },
      operation,
    )) as {
      rows: (RtlInstance & { parent: string })[];
      nextOffset: number | null;
    };
    operation.throwIfAborted();
    for (const row of page.rows) {
      instances.set(row.fullname, row);
      if (!row.parent)
        roots.set(row.module, roots.has(row.module) ? undefined : row);
    }
    if (
      page.nextOffset !== null &&
      (!page.rows.length || page.nextOffset <= offset)
    )
      throw Error("Static RTL instance listing returned an invalid page.");
    offset = page.nextOffset;
  }
  return {
    bindings,
    match(path: string, component: string) {
      // An ancestor already bound to the netlist confines all lookups below it.
      for (let parent = parentPath(path); parent; parent = parentPath(parent)) {
        const anchor = bindings.get(parent);
        if (anchor)
          return instances.get(anchor.fullname + path.slice(parent.length));
      }
      return (
        instances.get(path) ??
        (path.startsWith("TOP.") ? instances.get(path.slice(4)) : undefined) ??
        roots.get(component)
      );
    },
  };
}

function findFiles(files: string[], args: Record<string, unknown>) {
  const matches = files.filter((file) =>
    args.exact && args.name
      ? nodePath.basename(file) === args.name
      : contains(nodePath.basename(file), args.name),
  );
  return { count: matches.length, files: matches };
}

function locateSignal(maps: McpMaps | undefined, name: string) {
  if (!maps) return null;
  for (const module of Object.values(maps.modules)) {
    const location = module.loc[name];
    if (location?.line)
      return { file: maps.resolveFile(location.file), line: location.line };
  }
  return null;
}

function mapStaticTools(maps: McpMaps, files: string[]): WaveToolHandler {
  const instances = Object.entries(maps.instance_tree)
    .map(([fullname, module]) => ({ fullname, module }))
    .sort((a, b) => compare(a.fullname, b.fullname));
  const declaration = (location: { file: string; line: number }) => ({
    file: location.file ? maps.resolveFile(location.file) : "",
    line: location.line,
    column: 0,
  });
  const signals = (instance: string) => {
    const module = maps.modules[maps.instance_tree[instance] ?? instance];
    if (!module) throw Error("Unknown RTL scope: " + instance);
    return [
      ...Object.entries(module.ports).map(([name, row]) => ({
        name,
        kind: "Port",
        type: "Port",
        direction: row.direction,
        width: row.width,
        declaration: declaration(row),
      })),
      ...Object.entries(module.signals)
        .filter(([name]) => !Object.hasOwn(module.ports, name))
        .map(([name, row]) => ({
          name,
          kind: row.kind === "net" ? "Internal-wire" : "Internal-register",
          type: "Internal",
          direction: undefined,
          width: row.width,
          declaration: declaration(row),
        })),
    ];
  };
  return async (name, args, operation) => {
    operation.throwIfAborted();
    const offset = Number(args.offset ?? 0);
    const limit = Number(args.limit ?? 1024);
    const page = <T>(rows: T[]) => ({
      rows: rows.slice(offset, offset + limit),
      total: rows.length,
      nextOffset: offset + limit < rows.length ? offset + limit : null,
    });
    switch (name) {
      case "wave_static_instances": {
        const under = String(args.under ?? "");
        const depth = Number(args.depth ?? 1);
        return page(
          instances.filter(
            ({ fullname, module }) =>
              contains(basename(fullname), args.nameContains) &&
              (args.module !== undefined
                ? module === args.module
                : (!under || fullname.startsWith(under + ".")) &&
                  level(fullname) - level(under) <= depth),
          ),
        );
      }
      case "wave_static_modules":
        return page(
          Object.keys(maps.modules)
            .filter((key) => contains(key, args.nameContains))
            .sort(),
        );
      case "wave_static_scope_info": {
        const path = String(args.path);
        const module =
          maps.instance_tree[path] ??
          (Object.hasOwn(maps.modules, path) ? path : undefined);
        if (!module || !maps.modules[module])
          throw Error("Unknown RTL scope: " + path);
        return { path, module, declaration: declaration(maps.modules[module]) };
      }
      case "wave_static_signals": {
        const wanted = args.signalType;
        return page(
          signals(String(args.instance)).filter(
            (row) =>
              contains(row.name, args.nameContains) &&
              (!wanted ||
                [row.kind, row.type, row.direction].some(
                  (value) => value?.toLowerCase() === wanted,
                )),
          ),
        );
      }
      case "wave_static_signal_info": {
        const path = String(args.path);
        if (args.declarationOnly)
          return { declaration: locateSignal(maps, path) };
        const row = signals(parentPath(path)).find(
          ({ name }) => name === basename(path),
        );
        if (!row) throw Error("Unknown elaborated RTL signal: " + path);
        return row;
      }
      case "wave_static_files":
        if (typeof args.modulesOf === "string")
          return page(
            Object.entries(maps.modules)
              .filter(
                ([, location]) =>
                  location.file &&
                  maps.resolveFile(location.file) ===
                    nodePath.resolve(String(args.modulesOf)),
              )
              .map(([module]) => module),
          );
        return page(
          files
            .filter((file) =>
              args.exact
                ? nodePath.basename(file) === args.name
                : contains(nodePath.basename(file), args.name),
            )
            .map((file) => ({ file })),
        );
      default:
        throw Error("Unknown static map query: " + name);
    }
  };
}

async function declaredModules(files: string[], operation: AbortSignal) {
  const modules = new Set<string>();
  for (const file of files) {
    operation.throwIfAborted();
    const handle = await open(file).catch(() => undefined);
    if (!handle) continue;
    try {
      if ((await handle.stat()).size > 8 * 1024 * 1024) continue;
      const text = (
        await handle.readFile({ encoding: "utf8", signal: operation })
      ).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"/g, (part) =>
        part.replace(/[^\n]/g, " "),
      );
      const pattern =
        /^\s*(?:module|macromodule|interface)\s+(?!class\b)(?:automatic\s+|static\s+)?([A-Za-z_$][\w$]*)/gm;
      for (const [, name] of text.matchAll(pattern)) modules.add(name);
    } catch {
      operation.throwIfAborted();
    } finally {
      await handle.close();
    }
  }
  return modules;
}

function inferModule(
  name: string,
  known: Map<string, string>,
): [name: string, tier: string] | undefined {
  const base = name.toLowerCase();
  const strip = (name: string) => name.replace(/^(?:u|i|g|gen|inst|the)_/, "");
  const stripped = strip(base);
  const tail = base.split("__").at(-1)!;
  const exact =
    known.get(base) ??
    known.get(stripped) ??
    known.get(tail) ??
    known.get(strip(tail));
  if (exact) return [exact, "inferred"];
  if (/(?:_if|_vif|_intf|_bfm|_agent_interface)$/.test(base)) return;
  for (
    let index = stripped.lastIndexOf("_");
    index >= 3;
    index = stripped.lastIndexOf("_", index - 1)
  ) {
    const match = known.get(stripped.slice(0, index));
    if (match) return [match, "inferred_prefix"];
  }
}

// A dump can add a testbench prefix or name the DUT differently from the
// elaboration root. Match the most specific suffix first. Resolved children
// then identify renamed parents, including intermediate generate scopes.
function mapDefinitions(
  maps: McpMaps,
  scopes: Map<string, { component: string }>,
) {
  const tree = maps.instance_tree;
  const definitions = new Map<string, string>();
  const keys = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const [path, { component }] of scopes) {
    const key = maps.instanceKey?.(path);
    if (key) {
      definitions.set(path, tree[key]);
      keys.set(path, key);
    } else if (component && Object.hasOwn(maps.modules, component)) {
      definitions.set(path, component);
    }
    const parent = parentPath(path);
    if (!parent || definitions.has(parent)) continue;
    const siblings = children.get(parent) ?? [];
    siblings.push(path);
    children.set(parent, siblings);
  }
  for (let pass = 0; pass < 16 && children.size; pass++) {
    let added = 0;
    for (const [path, siblings] of children) {
      const votes = new Map<string, number>();
      for (const child of siblings) {
        const parent = parentPath(keys.get(child) ?? "");
        if (parent) votes.set(parent, (votes.get(parent) ?? 0) + 1);
      }
      const [winner, runnerUp] = [...votes].sort((a, b) => b[1] - a[1]);
      if (!winner || winner[1] === runnerUp?.[1] || !tree[winner[0]]) continue;
      keys.set(path, winner[0]);
      definitions.set(path, tree[winner[0]]);
      children.delete(path);
      added++;
    }
    if (!added) break;
  }
  return definitions;
}

export async function createMcpHierarchy(
  source: CompareSource | undefined,
  options: Options,
  operation: AbortSignal,
) {
  const { maps, scopeMap, staticId, call } = options;
  const fileList = maps?.sourceFiles ?? options.files;
  if (!source) {
    const staticCall = staticId ? call : maps && mapStaticTools(maps, fileList);
    return {
      summary: maps
        ? {
            num_modules: Object.keys(maps.modules).length,
            num_instances: Object.keys(maps.instance_tree).length,
          }
        : {},
      query(name: string, args: Record<string, unknown>, signal: AbortSignal) {
        signal.throwIfAborted();
        if (name === "files" && !args.modules_of && fileList.length)
          return Promise.resolve(findFiles(fileList, args));
        if (staticCall)
          return queryStaticRtl(name, args, staticId ?? "", staticCall, signal);
        if (name === "files") return Promise.resolve(findFiles(fileList, args));
        return Promise.resolve({
          error: "query needs an RTL netlist or waveform",
          tool: name,
        });
      },
    };
  }
  const { backend, meta } = source;
  const generated =
    !maps && staticId && (await generatedHierarchy(staticId, call, operation));
  const known = new Map(
    [
      ...(await declaredModules(fileList, operation)),
      ...Object.keys(maps?.modules ?? {}),
    ].map((name) => [name.toLowerCase(), name]),
  );
  const scopes = new Map<
    string,
    {
      full_path: string;
      name: string;
      module_type: string;
      scope_kind: string;
      definition_name: string | null;
      definition_source: string | null;
      component: string;
    }
  >();
  const children = new Map<string, number>();
  const modules = new Map<string, Set<string>>();
  const definitionGroups = [[], [], [], []] as [string, string][][];
  function addInstance(module: string, path: string) {
    const paths = modules.get(module) ?? new Set<string>();
    paths.add(path);
    modules.set(module, paths);
  }
  const bySource: Record<string, number> = {};
  let moduleScopes = 0;
  let resolved = 0;
  for (let offset = 0; ; ) {
    operation.throwIfAborted();
    const page = await backend.request("fstScopes", { offset, limit: 1024 });
    operation.throwIfAborted();
    for (const { path, kind, component } of page.scopes) {
      const scope_kind = scopeKinds[kind] ?? String(kind);
      const name = basename(path);
      const parent = parentPath(path);
      const matched =
        kind === 0 && generated ? generated.match(path, component) : undefined;
      if (matched && generated) generated.bindings.set(path, matched);
      scopes.set(path, {
        full_path: path,
        name,
        module_type: component || scope_kind,
        scope_kind,
        definition_name: null,
        definition_source: null,
        component,
      });
      children.set(parent, (children.get(parent) ?? 0) + 1);
      if (component) addInstance(component, path);
    }
    offset += page.scopes.length;
    if (offset >= page.total || !page.scopes.length) break;
  }
  const resolvedMaps = maps && mapDefinitions(maps, scopes);
  for (const [path, row] of scopes) {
    const mapped =
      resolvedMaps?.get(path) ??
      (generated && generated.bindings.get(path)?.module);
    const heuristic =
      !mapped && !["begin", "fork", "clocking"].includes(row.scope_kind)
        ? inferModule(row.name, known)
        : undefined;
    const manual = Object.hasOwn(scopeMap, path) ? scopeMap[path] : undefined;
    row.definition_name = manual || mapped || heuristic?.[0] || null;
    row.definition_source = manual
      ? "manual"
      : mapped
        ? "netlist"
        : (heuristic?.[1] ?? null);
    if (row.definition_name) {
      row.module_type = row.definition_name;
      if (maps?.modules[row.module_type])
        maps.waveformScopes?.set(path, row.module_type);
    }
    if (mapped) definitionGroups[0].push([mapped, path]);
    if (heuristic)
      definitionGroups[heuristic[1] === "inferred" ? 1 : 2].push([
        heuristic[0],
        path,
      ]);
    if (manual) definitionGroups[3].push([manual, path]);
    if (row.scope_kind !== "module") continue;
    moduleScopes++;
    if (row.definition_source) {
      resolved++;
      bySource[row.definition_source] =
        (bySource[row.definition_source] ?? 0) + 1;
    }
  }
  for (const group of definitionGroups) {
    for (const [module, path] of group) addInstance(module, path);
  }

  // Budget the entire catalogue cache. A single testbench scope can have
  // thousands of memory words, even when the other scopes are small.
  const signalScopes = new Map<string, Map<string, FstSignal>>();
  const maxCachedSignals = 16_384;
  let cachedSignals = 0;
  const readSignals = async (scope: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const cached = signalScopes.get(scope);
    if (cached) {
      signalScopes.delete(scope);
      signalScopes.set(scope, cached);
      return cached;
    }
    const signals = new Map<string, FstSignal>();
    for (let offset = 0; ; ) {
      signal.throwIfAborted();
      const page = await backend.request("scopeSignals", {
        query: scope,
        offset,
        limit: 1024,
        declarations: true,
      });
      signal.throwIfAborted();
      page.signals.forEach((raw, index) => {
        const signal = fstSignal(raw, page.declarations?.[index]);
        signals.set(signal.row.full_path, signal);
      });
      offset += page.signals.length;
      if (offset >= page.total || !page.signals.length) break;
    }
    if (signals.size <= maxCachedSignals && !signalScopes.has(scope)) {
      while (
        signalScopes.size >= 16 ||
        cachedSignals + signals.size > maxCachedSignals
      ) {
        const oldest = signalScopes.keys().next().value!;
        cachedSignals -= signalScopes.get(oldest)!.size;
        signalScopes.delete(oldest);
      }
      signalScopes.set(scope, signals);
      cachedSignals += signals.size;
    }
    return signals;
  };

  function rtlWidth(path: string) {
    const net = maps && resolveMapNet(maps, path);
    if (net)
      return (
        net.module.ports[net.leaf]?.width ?? net.module.signals[net.leaf]?.width
      );
  }

  async function staticWidths(
    scope: string,
    rows: readonly FstSignal["row"][],
    underscore: boolean,
    operation: AbortSignal,
  ) {
    const widths = new Map<string, number>();
    const instance = generated && generated.bindings.get(scope);
    if (
      !staticId ||
      !instance ||
      scopes.get(scope)?.module_type !== instance.module ||
      !rows.some(
        ({ name }) =>
          /\[\d+\]\s*$/.test(name) || (underscore && /_\d+$/.test(name)),
      )
    )
      return widths;
    const result = await queryStaticRtl(
      "list_signals",
      { path: instance.fullname, limit: 10_000 },
      staticId,
      call,
      operation,
    );
    if ("signals" in result && result.signals) {
      for (const { name, width } of result.signals)
        if (typeof width === "number") widths.set(name, width);
    }
    operation.throwIfAborted();
    return widths;
  }

  async function query(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const path = typeof args.path === "string" ? args.path : "";
    const filter = args.name_contains;
    const limit = Math.min(10_000, Number(args.limit ?? 2000));
    switch (name) {
      case "find_instances": {
        if (args.module != null) {
          const module = String(args.module);
          const found =
            modules.get(module) ??
            [...scopes.values()]
              .filter(
                ({ name, component }) =>
                  name === module || component === module,
              )
              .map(({ full_path }) => full_path);
          const instances = [...found].filter((path) =>
            contains(basename(path), filter),
          );
          return { count: instances.length, instances };
        }
        if (args.under == null && filter == null)
          return {
            status: "error",
            error_type: "invalid_argument",
            error: "give module, under, or name_contains",
            parameter: "module",
            hint: 'pass under="" to list the top-level instances, or module="<name>" to find a module\'s instantiations',
          };
        const under = String(args.under ?? "");
        const depth =
          args.under == null
            ? 10
            : Math.max(1, Math.min(10, Number(args.max_depth ?? 1)));
        const instances = [...scopes.values()]
          .filter(
            ({ full_path, scope_kind }) =>
              (!under || full_path.startsWith(under + ".")) &&
              level(full_path) - level(under) <= depth &&
              (!args.filter_noise ||
                (scope_kind !== "begin" && scope_kind !== "fork")),
          )
          .slice(0, Math.max(1, limit))
          .filter(({ name }) => contains(name, filter))
          .map(({ component, ...row }) => row);
        return { count: instances.length, instances };
      }
      case "list_modules": {
        const names = [
          ...(modules.size
            ? modules.keys()
            : new Set(
                [...scopes.values()].map(({ scope_kind }) => scope_kind),
              )),
        ]
          .filter((name) => contains(name, filter))
          .sort();
        return { count: names.length, modules: names.slice(0, 3000) };
      }
      case "scope_info": {
        const scope = scopes.get(path);
        if (!scope) return { error: `scope not found: ${path}` };
        const { component, ...row } = scope;
        const definition = maps?.modules[row.module_type];
        let declaration: {
          file: string | null;
          line: number | null;
          module: string;
        } | null = definition
          ? {
              file: definition.file ? maps!.resolveFile(definition.file) : null,
              line: definition.line,
              module: row.module_type,
            }
          : null;
        const instance = generated && generated.bindings.get(path);
        if (
          !declaration &&
          instance &&
          instance.module === row.module_type &&
          instance.definitionFile
        ) {
          declaration = {
            file: instance.definitionFile,
            line: instance.definitionLine || null,
            module: instance.module,
          };
        }
        if (!declaration && staticId) {
          const info = await queryStaticRtl(
            "scope_info",
            { path: row.module_type },
            staticId,
            call,
            signal,
          );
          if ("declaration" in info)
            declaration = info.declaration as typeof declaration;
        }
        return {
          ...row,
          parent: parentPath(path),
          num_children: children.get(path) ?? 0,
          declaration,
        };
      }
      case "list_signals": {
        const wanted =
          typeof args.signal_type === "string"
            ? args.signal_type.trim().toLowerCase()
            : "";
        const rows = [...(await readSignals(path, signal)).values()]
          .map(({ row }) => row)
          .filter(
            (row) =>
              !wanted ||
              [row.type, row.var_type, row.direction].some(
                (value) => value.toLowerCase() === wanted,
              ),
          );
        const widths =
          args.aggregate_buses === false
            ? undefined
            : await staticWidths(
                path,
                rows,
                args.underscore_style === true,
                signal,
              );
        const visible = widths
          ? aggregateSignals(
              rows,
              args.underscore_style === true,
              (path) => rtlWidth(path) ?? widths.get(basename(path)),
            )
          : rows;
        const signals = visible
          .filter(({ name }) => contains(name, filter))
          .sort(
            (a, b) =>
              signalCategoryOrder[a.type] - signalCategoryOrder[b.type] ||
              compare(a.name, b.name),
          )
          .slice(0, limit);
        return { count: signals.length, signals };
      }
      case "signal_info": {
        const info = signalMetadata(
          await readSignals(parentPath(path), signal),
          path,
        );
        if (!info) return { error: `signal not found: ${path}` };
        const leaf = info.name.split("[", 1)[0];
        let declaration = locateSignal(maps, leaf);
        if (!declaration && staticId) {
          const result = await queryStaticRtl(
            "signal_info",
            { path: leaf },
            staticId,
            call,
            signal,
          );
          if ("declaration" in result)
            declaration = result.declaration as typeof declaration;
        }
        return { ...info, declaration };
      }
      case "files": {
        const modulesOf =
          typeof args.modules_of === "string" ? args.modules_of : "";
        if (modulesOf) {
          if (!maps && staticId)
            return queryStaticRtl(
              "files",
              { modules_of: modulesOf },
              staticId,
              call,
              signal,
            );
          const source = nodePath.resolve(modulesOf);
          const modules = Object.entries(maps?.modules ?? {})
            .filter(
              ([, { file }]) => file && maps!.resolveFile(file) === source,
            )
            .map(([name]) => name);
          return { source_file: modulesOf, count: modules.length, modules };
        }
        return findFiles(fileList, args);
      }
      default:
        throw Error("Unknown hierarchy query: " + name);
    }
  }
  return {
    summary: {
      num_scopes: scopes.size,
      num_signals: meta.total,
      num_signals_basis: "waveform declarations, including named aliases",
      definition_coverage: {
        module_scopes: moduleScopes,
        resolved,
        unresolved: moduleScopes - resolved,
        coverage_pct: moduleScopes
          ? Math.round((1000 * resolved) / moduleScopes) / 10
          : 0,
        by_source: bySource,
      },
    },
    query,
  };
}
