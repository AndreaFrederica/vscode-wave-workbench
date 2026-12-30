// SPDX-License-Identifier: MPL-2.0

import { resolve } from "node:path";
import type { VerilatorDesign } from "./verilator";
import type { WaveToolHandler } from "./wave-tools";

type Page<T> = { total: number; rows: T[]; nextOffset: number | null };
type Scope = NonNullable<ReturnType<VerilatorDesign["rtlScope"]>>;
type Signal = NonNullable<ReturnType<VerilatorDesign["rtlSignal"]>>;
type Instance = { fullname: string; module: string };
type Source = { file: string; line: number };

const staticMode = { mode: "static" };
const rootNote = "paths are netlist-rooted (no testbench prefix)";
const scopeHint =
  "static-mode paths are netlist-rooted (no testbench prefix); try find_instances";

const trimDots = (path: string) => path.replace(/^\.+|\.+$/g, "");
const leaf = (path: string) => path.slice(path.lastIndexOf(".") + 1);
const source = (location: Source) => ({
  file: location.file || null,
  line: location.line || null,
});

export async function queryStaticRtl(
  name: string,
  args: Record<string, unknown>,
  staticId: string,
  call: WaveToolHandler,
  operation: AbortSignal,
) {
  const request = async <T>(name: string, options: Record<string, unknown>) => {
    operation.throwIfAborted();
    const result = await call(
      name,
      { sessionId: staticId, ...options },
      operation,
    );
    operation.throwIfAborted();
    return result as T;
  };
  async function optional<T>(
    name: string,
    options: Record<string, unknown>,
    unknown: string,
  ) {
    try {
      return await request<T>(name, options);
    } catch (error) {
      operation.throwIfAborted();
      if (error instanceof Error && error.message.startsWith(unknown))
        return undefined;
      throw error;
    }
  }
  async function collect<T>(
    name: string,
    options: Record<string, unknown>,
    maximum = Infinity,
  ) {
    const rows: T[] = [];
    let total = 0;
    let offset: number | null = 0;
    while (offset !== null && rows.length < maximum) {
      const limit = Math.min(1024, maximum - rows.length);
      const page: Page<T> = await request(name, { ...options, offset, limit });
      total = page.total;
      rows.push(...page.rows);
      offset = page.nextOffset;
    }
    return { rows, total };
  }

  const text = (key: string) =>
    typeof args[key] === "string" ? (args[key] as string) : undefined;
  const path = text("path") ?? "";
  const nameContains = text("name_contains");
  const filters = nameContains === undefined ? {} : { nameContains };
  const limit = Math.min(10_000, Number(args.limit ?? 2000));

  const exactScope = (path: string) =>
    optional<Scope>("wave_static_scope_info", { path }, "Unknown RTL scope:");
  async function resolveScope(original: string) {
    const path = trimDots(original);
    if (!path) return;
    const scope = await exactScope(path);
    if (scope) return scope;
    const name = leaf(path);
    const scopes = await collect<Instance>("wave_static_instances", {
      modulesOnly: true,
      depth: 128,
      nameContains: name,
    });
    const matching = scopes.rows.filter(
      ({ fullname }) => leaf(fullname) === name,
    );
    const modules = new Set(matching.map(({ module }) => module));
    if (modules.size === 1) return exactScope(matching[0].fullname);
    const byModule = await collect<Instance>(
      "wave_static_instances",
      { module: path, modulesOnly: true },
      1,
    );
    if (byModule.rows.length) return exactScope(byModule.rows[0].fullname);
  }

  switch (name) {
    case "find_instances": {
      const module = text("module");
      const under = text("under");
      if (
        module === undefined &&
        under === undefined &&
        nameContains === undefined
      )
        return {
          status: "error",
          error_type: "invalid_argument",
          error: "give module, under, or name_contains",
          parameter: "module",
          hint: 'pass under="" to list the top-level instances, or module="<name>" to find a module\'s instantiations',
        };
      if (module !== undefined) {
        const { rows } = await collect<Instance>("wave_static_instances", {
          module,
          modulesOnly: true,
          ...filters,
        });
        return {
          count: rows.length,
          instances: rows.map(({ fullname }) => fullname),
          ...staticMode,
          note: rootNote,
        };
      }
      const depth =
        under === undefined
          ? 10
          : Math.max(1, Math.min(10, Number(args.max_depth ?? 1)));
      let rows: Instance[] = [];
      try {
        ({ rows } = await collect<Instance>(
          "wave_static_instances",
          { under: trimDots(under ?? ""), depth, modulesOnly: true },
          Math.max(1, limit),
        ));
      } catch (error) {
        operation.throwIfAborted();
        if (
          !(
            error instanceof Error &&
            error.message.startsWith("Unknown RTL scope:")
          )
        )
          throw error;
      }
      if (nameContains)
        rows = rows.filter(({ fullname }) =>
          leaf(fullname).toLowerCase().includes(nameContains.toLowerCase()),
        );
      return {
        count: rows.length,
        instances: rows.map(({ fullname, module }) => ({
          path: fullname,
          module_type: module,
          scope_kind: "module",
          source: "netlist",
        })),
        ...staticMode,
        note: rootNote,
      };
    }
    case "list_modules": {
      const { rows, total } = await collect<string>(
        "wave_static_modules",
        filters,
        3000,
      );
      return { count: total, modules: rows, ...staticMode };
    }
    case "scope_info": {
      const scope = await resolveScope(path);
      if (!scope)
        return {
          error: `scope not found in netlist: ${path}`,
          hint: scopeHint,
        };
      return {
        path,
        module_type: scope.module,
        ...staticMode,
        declaration: { ...source(scope.declaration), module: scope.module },
      };
    }
    case "list_signals": {
      const scope = await resolveScope(path);
      if (!scope)
        return {
          error: `instance not found in netlist: ${path}`,
          hint: scopeHint,
        };
      const signalType = text("signal_type")?.toLowerCase();
      const { rows } = await collect<Signal>(
        "wave_static_signals",
        {
          instance: scope.path,
          includeParameters: false,
          declarationOrder: true,
          ...(signalType && {
            signalType: signalType.startsWith("internal")
              ? "internal"
              : signalType,
          }),
          ...filters,
        },
        limit < 0 ? Infinity : limit,
      );
      const signals = (limit < 0 ? rows.slice(0, limit) : rows).map((row) => ({
        name: row.name,
        width: row.width ?? null,
        type: row.type,
        ...source(row.declaration),
        ...(row.direction
          ? { direction: row.direction }
          : { kind: row.kind === "Internal-wire" ? "net" : "variable" }),
      }));
      return {
        count: signals.length,
        signals,
        ...staticMode,
        module: scope.module,
        note: "from RTL netlist (declared signals); no runtime values",
      };
    }
    case "signal_info": {
      if (!path)
        return {
          status: "error",
          error_type: "invalid_argument",
          error: "path is required",
          parameter: "path",
          hint: "pass path, or set a one-signal default with query_defaults_set(paths=[...])",
        };
      const normalized = trimDots(path);
      const end = normalized.lastIndexOf(".");
      const scope =
        end > 0 ? await resolveScope(normalized.slice(0, end)) : undefined;
      const signalName = normalized.slice(end + 1);
      const row =
        scope &&
        (await optional<Signal>(
          "wave_static_signal_info",
          { path: scope.path + "." + signalName },
          "Unknown elaborated RTL signal:",
        ));
      if (row && row.type !== "Parameter")
        return {
          name: signalName,
          path,
          module: scope.module,
          width: row.width ?? null,
          direction: row.direction ?? null,
          type: row.type,
          ...staticMode,
          declaration: source(row.declaration),
        };
      const { declaration } = await request<{ declaration?: Source }>(
        "wave_static_signal_info",
        {
          path: leaf(path).split("[", 1)[0],
          declarationOnly: true,
          includeParameters: false,
        },
      );
      if (declaration)
        return {
          name: leaf(path),
          path,
          ...staticMode,
          declaration: source(declaration),
        };
      return { error: `signal not found in netlist: ${path}` };
    }
    case "files": {
      const modulesOf = text("modules_of");
      if (modulesOf) {
        const { rows } = await collect<string>("wave_static_files", {
          modulesOf: resolve(modulesOf),
        });
        return { source_file: modulesOf, count: rows.length, modules: rows };
      }
      const name = text("name");
      const { rows } = await collect<{ file: string }>(
        "wave_static_files",
        name ? { name, exact: args.exact === true } : {},
      );
      return { count: rows.length, files: rows.map(({ file }) => file) };
    }
    default:
      throw Error(`Unknown static RTL query: ${name}`);
  }
}
