// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import * as path from "node:path";
import { setImmediate } from "node:timers/promises";
import type { AnalysisView, TraceHost } from "./wave-analysis-types";
import type { AnalysisProjects, TraceRequestProject } from "./wave-analysis-projects";
import {
  declarationColumns,
  staticTraceCoverage,
  traceReport,
  traceSignalScope,
  TraceContextChanged,
  UnresolvedTraceSignal,
  type TraceDirection,
  type TraceOptions,
  type VideTrace,
  type VideTraceProject,
} from "./rtl-trace";
import {
  followStaticFrontier,
  type StaticWalk,
} from "./rtl-static-continuations";
import { continuationLimit, type TraceGraphs } from "./wave-analysis-graphs";
import { signalDrivers, signalLoads } from "./wave-signal-report";
import { tool } from "./mcp-stdio";
import {
  readSimulationFilelist,
  simulationFilelistsCurrent,
  simulationInputFingerprint,
  traceVideManifest,
} from "./vide-project-config";

import { VerilatorDesign, verilatorTreeFile } from "./verilator";
import {
  expandInstanceTrace,
  type TracePortQuery,
} from "./rtl-trace-instances";
import type { Location } from "./shared/protocol";
import {
  buildStaticDesign,
  writeStaticManifest,
  type StaticCompileSettings,
} from "./wave-static-build";

const sessionIdProperty = {
  type: "string",
  description: "ID returned by wave_static_open.",
};

const listProperties = {
  sessionId: sessionIdProperty,
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: 1024 },
};
const hierarchyPath = {
  type: "string",
  description: "Full elaborated RTL path.",
};
const nameContains = {
  type: "string",
  description: "Case-insensitive substring of the local name.",
};
const sourceList = { type: "array", items: { type: "string" } };
const dependencyProperties = {
  ...listProperties,
  path: hierarchyPath,
  depth: {
    type: "integer",
    minimum: 1,
    maximum: 8,
    description:
      "1 for direct peers, larger values also follow local dependencies across hierarchy boundaries.",
  },
};

export const staticTools = [
  tool(
    "wave_static_open",
    "Open an isolated VIDE RTL project without a waveform.",
    {
      filelist: {
        type: "string",
        description:
          "Simulator filelist, relative to the workspace or absolute. With sources, supplies compilation options for those sources.",
      },
      videManifest: {
        type: "string",
        description:
          "Existing vide.toml, relative to the workspace or absolute.",
      },
      designJson: {
        type: "string",
        description:
          "Verilator --json-only tree or metadata JSON. Enables file, instance and signal discovery.",
      },
      generateDesign: {
        type: "boolean",
        description:
          "Generate Verilator JSON from a filelist when opening. Source lists always generate it.",
      },
      sources: {
        ...sourceList,
        minItems: 1,
        maxItems: 4096,
        description:
          "Verilog or SystemVerilog source paths in compilation order.",
      },
      top: {
        type: "string",
        description: "Top module for generated Verilator JSON.",
      },
      includeDirs: {
        ...sourceList,
        maxItems: 1024,
        description: "Include directories added to the generated RTL project.",
      },
      defines: {
        ...sourceList,
        maxItems: 1024,
        description:
          "Macro definitions (NAME or NAME=VALUE) added to the generated RTL project.",
      },
      simulationDirectory: {
        type: "string",
        description:
          "Base directory of relative filelist entries. Defaults to the filelist directory.",
      },
    },
    [],
  ),
  tool(
    "wave_static_trace",
    "Trace RTL drivers or loads from a source location or elaborated signal path in a static VIDE project.",
    {
      sessionId: sessionIdProperty,
      path: {
        type: "string",
        description:
          "Elaborated signal path such as top.u.data, with designJson. Use instead of source coordinates.",
      },
      file: {
        type: "string",
        description:
          "RTL source path, relative to the returned workingDirectory or absolute.",
      },
      line: {
        type: "integer",
        minimum: 1,
        description: "One-based source line.",
      },
      column: {
        type: "integer",
        minimum: 1,
        description:
          "One-based UTF-16 source column. Omit when identifying a unique signal on the line.",
      },
      signal: {
        type: "string",
        description:
          "Local identifier to find on the specified line when column is omitted.",
      },
      direction: {
        type: "string",
        enum: ["drivers", "loads"],
        description: "Defaults to drivers.",
      },
      maxDepth: { type: "integer", minimum: 0, maximum: 256 },
      maxSignals: { type: "integer", minimum: 1, maximum: 4096 },
      maxAssignments: { type: "integer", minimum: 0, maximum: 4096 },
    },
    ["sessionId"],
  ),
  tool(
    "wave_static_instances",
    "List elaborated RTL instances and scopes in a static session.",
    {
      ...listProperties,
      module: {
        type: "string",
        description: "Find instances of this module definition.",
      },
      nameContains,
      filterNoise: {
        type: "boolean",
        description: "Omit unnamed Verilator procedural scopes.",
      },
      modulesOnly: {
        type: "boolean",
        description: "List module instances in path order.",
      },
      under: {
        type: "string",
        description: "Parent scope path. Defaults to the design roots.",
      },
      depth: {
        type: "integer",
        minimum: 1,
        maximum: 128,
        description: "Levels below the parent scope. Defaults to 1.",
      },
    },
    ["sessionId"],
  ),
  tool(
    "wave_static_files",
    "List RTL files with declared modules, interfaces and packages.",
    {
      ...listProperties,
      name: { type: "string", description: "Find by source basename." },
      exact: {
        type: "boolean",
        description: "Require an exact source basename.",
      },
      modulesOf: {
        type: "string",
        description: "Show module definitions declared in a source file.",
      },
    },
    ["sessionId"],
  ),
  tool(
    "wave_static_signals",
    "List signals of an elaborated static RTL instance.",
    {
      ...listProperties,
      instance: { type: "string", description: "Full instance or scope path." },
      nameContains,
      signalType: {
        type: "string",
        description:
          "Port, Input, Output, Inout, Internal, Internal-wire, Internal-register, or Parameter (case-insensitive).",
      },
      includeParameters: {
        type: "boolean",
        description: "Include parameters and localparams. Defaults to true.",
      },
      declarationOrder: {
        type: "boolean",
        description: "Sort ports and internal signals by source location.",
      },
    },
    ["sessionId", "instance"],
  ),
  tool(
    "wave_static_modules",
    "List module definitions in the elaborated RTL design.",
    {
      ...listProperties,
      nameContains,
    },
    ["sessionId"],
  ),
  tool(
    "wave_static_scope_info",
    "Read an RTL scope's definition and instantiation locations.",
    {
      sessionId: sessionIdProperty,
      path: hierarchyPath,
    },
    ["sessionId", "path"],
  ),
  tool(
    "wave_static_signal_info",
    "Read a signal's RTL declaration, width, direction and enum encodings.",
    {
      sessionId: sessionIdProperty,
      path: hierarchyPath,
      declarationOnly: {
        type: "boolean",
        description: "Look up the declaration of a bare signal name.",
      },
      includeParameters: {
        type: "boolean",
        description:
          "Include parameters in a bare declaration lookup. Defaults to true.",
      },
    },
    ["sessionId", "path"],
  ),
  tool(
    "wave_static_connectivity",
    "List directly connected RTL signals with fan-in and fan-out.",
    {
      ...listProperties,
      path: hierarchyPath,
    },
    ["sessionId", "path"],
  ),
  tool(
    "wave_static_fanin",
    "List signals which can affect the selected RTL signal.",
    dependencyProperties,
    ["sessionId", "path"],
  ),
  tool(
    "wave_static_fanout",
    "List signals which can be affected by the selected RTL signal.",
    dependencyProperties,
    ["sessionId", "path"],
  ),
  tool(
    "wave_static_close",
    "Close a static VIDE RTL project.",
    { sessionId: sessionIdProperty },
    ["sessionId"],
  ),
];

type Fingerprint = Awaited<ReturnType<typeof simulationInputFingerprint>>;
type StaticInstance = Location & { parent: string; depth: number };
type StaticSession = {
  workingDirectory: string;
  inputs: Fingerprint[];
  design?: VerilatorDesign;
  projectInfo?: VideTrace["simulationProject"];
  project?: Promise<VideTraceProject>;
  temporary?: string;
  compilationLimitations?: string[];
  instanceCatalog?: StaticInstance[];
  closed: boolean;
};

function matchesSignalType(
  row: NonNullable<ReturnType<VerilatorDesign["rtlSignal"]>>,
  wanted?: string,
) {
  return (
    !wanted ||
    [row.type, row.kind, row.direction].some(
      (field) => field?.toLowerCase() === wanted,
    )
  );
}

const inferredCompilation =
  "Verilator JSON does not record all preprocessing and elaboration options. Supply the original filelist or vide.toml for the trace build.";

function nameMatches(name: string, filter: unknown) {
  return (
    typeof filter !== "string" ||
    name.toLowerCase().includes(filter.toLowerCase())
  );
}

function findSignal(design: VerilatorDesign, fullname: string) {
  const delimiter = fullname.lastIndexOf(".");
  const signal =
    delimiter > 0 &&
    design.rtlSignal(
      fullname.slice(0, delimiter),
      fullname.slice(delimiter + 1),
    );
  if (!signal) throw Error("Unknown elaborated RTL signal: " + fullname);
  return signal;
}

function dependencyPaths(
  trace: VideTrace,
  direction: "drivers" | "loads",
  depth: number,
) {
  const signals = new Map(trace.signals.map((signal) => [signal.id, signal]));
  const edges = new Map<number, Set<number>>();
  for (const { inputs, targets } of trace.assignments) {
    for (const { signal: source } of inputs) {
      for (const target of targets) {
        const from = direction === "drivers" ? target : source;
        const to = direction === "drivers" ? source : target;
        const peers = edges.get(from) ?? new Set<number>();
        peers.add(to);
        edges.set(from, peers);
      }
    }
  }
  const results = new Set<string>();
  const distances = new Map<number, number>([[trace.root, 0]]);
  const pending = [{ id: trace.root, boundaries: 0 }];
  for (let i = 0; i < pending.length; i++) {
    const { id, boundaries } = pending[i];
    for (const peer of edges.get(id) ?? []) {
      const signal = signals.get(peer);
      if (!signal?.instance || peer === trace.root) continue;
      const next =
        boundaries + Number(signal.instance !== signals.get(id)?.instance);
      if (next > depth) continue;
      results.add(signal.instance + "." + signal.name);
      if (depth === 1 || (distances.get(peer) ?? Infinity) <= next) continue;
      distances.set(peer, next);
      pending.push({ id: peer, boundaries: next });
    }
  }
  return [...results].sort();
}

export function createStaticTools<V extends AnalysisView>(
  host: TraceHost,
  projects: AnalysisProjects<V>,
) {
  const sessions = new Map<string, StaticSession>();
  let disposed = false;

  async function close(state: StaticSession) {
    state.closed = true;
    state.design?.dispose();
    await state.project?.then(
      (project) => project.dispose(),
      () => undefined,
    );
    if (state.temporary)
      await rm(state.temporary, { recursive: true, force: true });
  }

  async function open(
    args: Record<string, unknown>,
    operation: AbortSignal,
    workspace: string,
  ) {
    const resolveInput = (value: unknown) =>
      typeof value === "string" ? path.resolve(workspace, value) : undefined;
    const filelist = resolveInput(args.filelist);
    let videManifest = resolveInput(args.videManifest);
    const json = resolveInput(args.designJson);
    let designJson = json && verilatorTreeFile(json);
    const sources = args.sources as string[] | undefined;
    const generate = !!sources || (args.generateDesign === true && !designJson);
    if (json && !designJson)
      throw Error(
        "Choose a Verilator .tree.json or .tree.meta.json design file.",
      );
    if (
      (videManifest && (filelist || sources)) ||
      (!filelist && !videManifest && !sources && !designJson)
    )
      throw Error(
        "Specify filelist, sources, videManifest or designJson. Use videManifest separately from filelist and sources.",
      );
    if (sources && designJson)
      throw Error(
        "Specify sources to build a design, or use filelist with existing designJson.",
      );
    if (generate && !sources && !filelist)
      throw Error("Design generation needs a source list or filelist.");
    if (
      !generate &&
      (args.includeDirs !== undefined || args.defines !== undefined)
    )
      throw Error(
        "Use includeDirs and defines when generating a Verilator design.",
      );
    if (args.top !== undefined && !generate)
      throw Error("top applies when generating a Verilator design.");
    if (!filelist && args.simulationDirectory !== undefined)
      throw Error("simulationDirectory applies to filelist projects.");
    const workingDirectory =
      resolveInput(args.simulationDirectory) ??
      (filelist
        ? path.dirname(filelist)
        : sources
          ? workspace
          : path.dirname(videManifest ?? designJson!));
    const state: StaticSession = {
      workingDirectory,
      inputs: [],
      closed: false,
    };
    const artifacts = [
      ...(designJson
        ? [designJson, designJson.replace(/\.tree\.json$/i, ".tree.meta.json")]
        : []),
      ...(videManifest ? [videManifest] : []),
    ];
    try {
      state.inputs = await Promise.all(
        artifacts.map(simulationInputFingerprint),
      );
      operation.throwIfAborted();
      if (generate) {
        const declared = filelist
          ? await readSimulationFilelist(filelist, workingDirectory, {
              kind: "verilator",
              files: () => [],
            })
          : undefined;
        const compilation: StaticCompileSettings = declared ?? {
          sources: [],
          libraryFiles: [],
          includeDirectories: [],
          defines: [],
          topModules: [],
          parameterOverrides: [],
        };
        if (declared) state.inputs.push(...declared.filelists);
        if (sources) {
          compilation.sources = sources.map((source) => ({
            path: path.resolve(workspace, source),
          }));
          compilation.compilationUnits = undefined;
          compilation.compilationUnitOptions = undefined;
          state.inputs.push(
            ...(await Promise.all(
              [...compilation.sources, ...compilation.libraryFiles].map(
                ({ path }) => simulationInputFingerprint(path),
              ),
            )),
          );
        } else if (declared) {
          state.inputs.push(...declared.sourceFingerprints);
        }
        if (!compilation.sources.length && !compilation.libraryFiles.length)
          throw Error(
            "Static analysis needs RTL sources. Supply sources or add RTL paths to the filelist.",
          );
        if (typeof args.top === "string" && args.top)
          compilation.topModules = [args.top];
        const includeDirs = (args.includeDirs ?? []) as string[];
        compilation.includeDirectories = [
          ...new Set([
            ...compilation.includeDirectories,
            ...includeDirs.map((dir) => path.resolve(workspace, dir)),
          ]),
        ];
        const defines = new Map(
          [...compilation.defines, ...((args.defines ?? []) as string[])].map(
            (macro) => [macro.split("=", 1)[0], macro],
          ),
        );
        compilation.defines = [...defines.values()];
        state.compilationLimitations = declared?.unsupported.slice();
        const instance = await buildStaticDesign(
          workingDirectory,
          compilation,
          host,
          operation,
        );
        state.temporary = instance.directory;
        state.design = instance.design;
        designJson = instance.design.path;
        const listed = new Set(
          [...compilation.sources, ...compilation.libraryFiles].map(
            ({ path }) => path,
          ),
        );
        for (const source of instance.design.librarySourceFiles) {
          if (!listed.has(source))
            compilation.libraryFiles.push({ path: source });
        }
        compilation.topModules = instance.design.rtlTopModules;
        videManifest = await writeStaticManifest(
          instance.directory,
          compilation,
        );
        state.inputs.push(await simulationInputFingerprint(videManifest));
      } else if (designJson) {
        state.design = await VerilatorDesign.open(
          designJson,
          [],
          [workingDirectory, path.dirname(designJson), workspace],
        );
      }
      if (state.design) {
        const files = state.design
          .rtlFiles()
          .map(({ file }) => path.resolve(workingDirectory, file));
        for (let offset = 0; offset < files.length; offset += 64) {
          operation.throwIfAborted();
          state.inputs.push(
            ...(await Promise.all(
              files.slice(offset, offset + 64).map(simulationInputFingerprint),
            )),
          );
        }
      }
      if (filelist || videManifest) {
        const selection = videManifest
          ? { videManifest }
          : { filelist: filelist!, workingDirectory };
        const analysis = await projects.openSimulationTrace(
          selection,
          undefined,
          state.design,
        );
        state.project = Promise.resolve(analysis.session);
        state.projectInfo = analysis.projectInfo;
        state.inputs.push(...analysis.inputs);
      }
      await assertCurrent(state, operation);
      if (disposed) throw Error("The static RTL analysis service was closed.");
      const sessionId = randomUUID();
      sessions.set(sessionId, state);
      return {
        sessionId,
        ...state.projectInfo,
        workingDirectory,
        ...(filelist && { filelist }),
        ...(videManifest && { videManifest }),
        ...(designJson
          ? {
              designJson,
              top: state.design!.rtlTopModule,
              topModules: state.design!.rtlTopModules,
            }
          : {}),
        limitations: [
          ...new Set([
            ...(state.projectInfo?.limitations ?? [inferredCompilation]),
            ...(state.compilationLimitations ?? []),
          ]),
        ],
      };
    } catch (error) {
      await close(state);
      throw error;
    }
  }

  async function assertCurrent(state: StaticSession, operation?: AbortSignal) {
    operation?.throwIfAborted();
    if (!(await simulationFilelistsCurrent(state.inputs)))
      throw new TraceContextChanged(
        "The RTL project inputs changed. Reopen the static RTL session.",
      );
    operation?.throwIfAborted();
    if (state.closed)
      throw new TraceContextChanged("The static RTL project was closed.");
  }

  function requireDesign(state: StaticSession) {
    if (!state.design)
      throw Error(
        "Open the static RTL project with designJson to query elaborated paths and hierarchy.",
      );
    return state.design;
  }

  function getProject(state: StaticSession) {
    if (state.project) return state.project;
    const design = requireDesign(state);
    const files = design.rtlFiles();
    const sources = files
      .filter(({ modules }) => modules.length)
      .map(({ file }) => ({
        path: path.resolve(state.workingDirectory, file),
      }));
    if (!sources.length)
      throw Error(
        "No RTL source files in the design JSON. Supply filelist or videManifest.",
      );
    const includeDirectories = [
      ...new Set(
        files.map(({ file }) =>
          path.dirname(path.resolve(state.workingDirectory, file)),
        ),
      ),
    ];
    const manifest = traceVideManifest({
      sources,
      includeDirectories,
      libraryFiles: [],
      topModules: design.rtlTopModules,
      defines: [],
      parameterOverrides: [],
    });
    state.project = (async () => {
      const api = await host.getVide();
      if (!api?.openTraceProject)
        throw Error(
          "The active VIDE extension needs simulation project support.",
        );
      return api.openTraceProject(manifest);
    })().catch((error) => {
      state.project = undefined;
      throw error;
    });
    return state.project;
  }

  async function request(
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
    workspace: string,
  ) {
    operation.throwIfAborted();
    if (disposed) throw Error("The static RTL analysis service was closed.");
    if (name === "wave_static_open") return open(args, operation, workspace);
    const sessionId = String(args.sessionId);
    const state = sessions.get(sessionId);
    if (!state) throw Error("Unknown static RTL session: " + sessionId);
    if (name === "wave_static_close") {
      sessions.delete(sessionId);
      await close(state);
      return { sessionId, closed: true };
    }
    await assertCurrent(state, operation);
    const offset = Number(args.offset ?? 0);
    const limit = Number(args.limit ?? 100);
    const page = <T>(rows: T[]) => ({
      sessionId,
      total: rows.length,
      offset,
      limit,
      nextOffset: offset + limit < rows.length ? offset + limit : null,
      rows: rows.slice(offset, offset + limit),
    });
    if (name === "wave_static_files") {
      const name = typeof args.name === "string" ? args.name : undefined;
      const files = requireDesign(state)
        .rtlFiles()
        .filter(({ file }) => {
          const basename = path.basename(file);
          return args.exact === true
            ? name === basename
            : nameMatches(basename, name);
        });
      if (typeof args.modulesOf === "string") {
        if (name !== undefined || args.exact !== undefined)
          throw Error("Choose modulesOf or a file name filter.");
        const source = path.resolve(state.workingDirectory, args.modulesOf);
        return {
          ...page(
            files.find(
              ({ file }) =>
                path.resolve(state.workingDirectory, file) === source,
            )?.modules ?? [],
          ),
          source,
        };
      }
      if (args.exact === true && name === undefined)
        throw Error("Specify name for an exact file search.");
      return page(files);
    }
    if (name === "wave_static_modules") {
      const modules = [
        ...new Set(
          requireDesign(state)
            .rtlFiles()
            .flatMap(({ modules }) => modules),
        ),
      ];
      return page(
        modules
          .filter((module) => nameMatches(module, args.nameContains))
          .sort(),
      );
    }
    if (name === "wave_static_scope_info") {
      const scope = requireDesign(state).rtlScope(String(args.path));
      if (!scope) throw Error("Unknown RTL scope: " + args.path);
      return { sessionId, ...scope };
    }
    if (name === "wave_static_signal_info") {
      const design = requireDesign(state);
      const signal = String(args.path);
      if (args.declarationOnly) {
        const declaration = design.rtlSignalDeclaration(
          signal,
          args.includeParameters !== false,
        );
        return { sessionId, declaration };
      }
      return {
        sessionId,
        ...findSignal(design, signal),
      };
    }
    if (name === "wave_static_signals") {
      const design = requireDesign(state);
      const instance = String(args.instance);
      if (!design.hasRtlScope(instance))
        throw Error("Unknown RTL scope: " + instance);
      const signals = design.rtlSignals(
        instance,
        args.includeParameters !== false,
      );
      const wanted =
        typeof args.signalType === "string"
          ? args.signalType.toLowerCase()
          : undefined;
      const rows = signals
        .filter((signal) => nameMatches(signal, args.nameContains))
        .flatMap((signal) => {
          const row = design.rtlSignal(instance, signal);
          return row && matchesSignalType(row, wanted) ? [row] : [];
        });
      const order = ["Port", "Internal-register", "Internal-wire", "Parameter"];
      if (args.declarationOrder)
        return page(
          rows.sort(
            (a, b) =>
              Number(b.kind === "Port") - Number(a.kind === "Port") ||
              a.file.localeCompare(b.file) ||
              a.line - b.line ||
              a.column - b.column,
          ),
        );
      return page(
        rows.sort(
          (a, b) =>
            order.indexOf(a.kind) - order.indexOf(b.kind) ||
            a.name.localeCompare(b.name),
        ),
      );
    }
    if (name === "wave_static_instances") {
      const design = requireDesign(state);
      const under = typeof args.under === "string" ? args.under : "";
      const moduleMatches = ({ kind }: Location) =>
        !args.modulesOnly || kind === "npiModule";
      const sortPath = (a: Location, b: Location) =>
        a.fullname < b.fullname ? -1 : a.fullname > b.fullname ? 1 : 0;
      if (
        typeof args.module === "string" &&
        !under &&
        args.depth === undefined
      ) {
        const matches = await design.instances(args.module);
        const instances = await Promise.all(
          matches
            .filter(moduleMatches)
            .filter(({ fullname }) =>
              nameMatches(fullname.split(".").at(-1)!, args.nameContains),
            )
            .map(async (row) => ({
              ...row,
              parent: await design.parent(row.fullname),
              depth: row.fullname.split(".").length,
            })),
        );
        return page(instances.sort(sortPath));
      }
      const depth = Number(args.depth ?? (args.nameContains ? 10 : 1));
      const catalog =
        args.modulesOnly === true &&
        depth === 128 &&
        !under &&
        args.module === undefined &&
        args.nameContains === undefined &&
        !args.filterNoise;
      if (catalog && state.instanceCatalog) return page(state.instanceCatalog);
      const rows: StaticInstance[] = [];
      const pending = [{ instance: under, depth: 1 }];
      if (under && !design.hasRtlScope(under))
        throw Error("Unknown RTL scope: " + under);
      for (let index = 0; index < pending.length; index++) {
        if (index % 256 === 255) await setImmediate();
        operation.throwIfAborted();
        if (state.closed) throw Error("The static RTL project was closed.");
        const scope = pending[index];
        for (const row of await design.children(scope.instance, true)) {
          const leaf = row.fullname.split(".").at(-1)!;
          const noise =
            row.kind === "npiNamedBegin" &&
            /^(?:unnamed|__|blk\d|fork\d)/i.test(leaf);
          if (
            (!args.filterNoise || !noise) &&
            moduleMatches(row) &&
            (args.module === undefined || args.module === row.module) &&
            nameMatches(leaf, args.nameContains)
          )
            rows.push({ ...row, depth: scope.depth, parent: scope.instance });
          if (scope.depth < depth)
            pending.push({ instance: row.fullname, depth: scope.depth + 1 });
        }
      }
      operation.throwIfAborted();
      if (args.modulesOnly) rows.sort(sortPath);
      if (catalog) state.instanceCatalog = rows;
      return page(rows);
    }
    if (
      name === "wave_static_connectivity" ||
      name === "wave_static_fanin" ||
      name === "wave_static_fanout"
    ) {
      const depth = Number(args.depth ?? 1);
      const directions =
        name === "wave_static_connectivity"
          ? ["drivers", "loads"]
          : name === "wave_static_fanin"
            ? ["drivers"]
            : ["loads"];
      const reports = await Promise.all(
        directions.map(async (direction) => {
          const { trace, coverage } = await traceRequest(
            state,
            {
              path: args.path,
              direction,
              maxDepth: depth < 2 ? 1 : 256,
              maxSignals: 4096,
              maxAssignments: 4096,
            },
            operation,
          );
          return {
            direction,
            paths: dependencyPaths(
              trace,
              direction as "drivers" | "loads",
              depth,
            ),
            coverage,
          };
        }),
      );
      const rows = [
        ...new Set(reports.flatMap((report) => report.paths)),
      ].sort();
      const drivers = reports.find(
        (report) => report.direction === "drivers",
      )?.paths;
      const loads = reports.find(
        (report) => report.direction === "loads",
      )?.paths;
      return {
        ...page(rows),
        path: args.path,
        ...(name === "wave_static_connectivity"
          ? {
              fanIn: drivers?.slice(offset, offset + limit),
              fanOut: loads?.slice(offset, offset + limit),
            }
          : {}),
        coverage: reports.map(({ direction, coverage }) => ({
          direction,
          ...coverage,
        })),
      };
    }
    if (name !== "wave_static_trace")
      throw Error("Unknown static RTL tool: " + name);
    const trace = await traceRequest(state, args, operation);
    return { sessionId, ...trace };
  }

  async function traceRequest(
    state: StaticSession,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    const signalPath = typeof args.path === "string" ? args.path : undefined;
    if (
      signalPath &&
      [args.file, args.line, args.column, args.signal].some(
        (value) => value !== undefined,
      )
    )
      throw Error("Specify either path or a source file, line and identifier.");
    const design = signalPath ? requireDesign(state) : undefined;
    const signal = signalPath ? findSignal(design!, signalPath) : undefined;
    if (signal && (!signal.file || !signal.line))
      throw Error("The design JSON has no source location for " + signalPath);
    if (
      !signal &&
      (typeof args.file !== "string" || typeof args.line !== "number")
    )
      throw Error("Specify path or a source file and one-based line.");
    const file = path.resolve(
      state.workingDirectory,
      signal?.file ?? String(args.file),
    );
    const line = signal?.line ?? Number(args.line);
    const uri = host.file(file);
    const document = await host.workspace.openTextDocument(uri);
    if (!Number.isSafeInteger(line) || line < 1 || line > document.lineCount)
      throw Error("Line is outside the source file.");
    if (document.isDirty)
      throw Error(
        "Save the RTL source before tracing the isolated static project.",
      );
    const text = document.lineAt(line - 1).text;
    if (args.column !== undefined && args.signal !== undefined)
      throw Error("Specify either column or signal.");
    const column = signal
      ? designColumn(text, signal.name, signal.column)
      : typeof args.signal === "string"
        ? designColumn(text, args.signal)
        : Number(args.column);
    if (!Number.isInteger(column) || column < 1 || column > text.length)
      throw Error("Specify a column on the RTL identifier.");

    const direction = args.direction === "loads" ? "loads" : "drivers";
    const options: TraceOptions = { includeCompilation: true };
    for (const key of ["maxDepth", "maxSignals", "maxAssignments"] as const)
      if (typeof args[key] === "number") options[key] = args[key];
    const cancellation = host.cancellation();
    const abort = () => cancellation.cancel();
    operation.addEventListener("abort", abort, { once: true });
    try {
      operation.throwIfAborted();
      const session = await getProject(state);
      await assertCurrent(state, operation);
      let trace = await projects.traceRtlPosition(
        direction,
        uri,
        host.position(line - 1, column - 1),
        options,
        cancellation.token,
        session,
      );
      if (signal && design) {
        const root = trace.signals.find(({ id }) => id === trace.root);
        if (root?.name !== signal.name)
          throw Error("The RTL declaration no longer matches " + signalPath);
        const sourceUri = (source: string) =>
          host.file(path.resolve(state.workingDirectory, source)).toString();
        const query: TracePortQuery = async (
          port,
          maxDepth,
          nextDirection = direction,
          site,
        ) => {
          operation.throwIfAborted();
          const target = site ?? design.rtlSignal(port.instance, port.signal);
          if (!target?.file || !target.line) return;
          const next = await host.workspace.openTextDocument(
            host.file(path.resolve(state.workingDirectory, target.file)),
          );
          if (target.line > next.lineCount || next.isDirty) return;
          const targetText = next.lineAt(target.line - 1).text;
          const accessColumn = "column" in target ? target.column : 0;
          const interfacePath =
            site && "interfacePath" in site ? site.interfacePath : undefined;
          const [formal, member] = interfacePath?.split(".") ?? [];
          const element = formal?.match(/\[-?\d+\]$/)?.[0];
          const backing = element ? formal.slice(0, -element.length) : formal;
          const nextColumn =
            site && accessColumn > 0
              ? byteColumn(targetText, accessColumn)
              : designColumn(targetText, backing ?? port.signal, accessColumn);
          if (!nextColumn) return;
          try {
            const reply = await projects.traceRtlPosition(
              nextDirection,
              next.uri,
              host.position(target.line - 1, nextColumn - 1),
              {
                ...options,
                maxDepth,
                ...(member && {
                  interfaceMember: element ? element + "." + member : member,
                  interfaceBacking: port.signal,
                }),
              },
              cancellation.token,
              session,
            );
            if (
              reply.signals.find(({ id }) => id === reply.root)?.name ===
              port.signal
            )
              return reply;
          } catch (error) {
            if (!(error instanceof UnresolvedTraceSignal)) throw error;
          }
        };
        trace = await expandInstanceTrace(
          trace,
          signal.instance,
          design,
          direction,
          options,
          sourceUri,
          query,
        );
      }
      await assertCurrent(state, operation);
      if (session.closed) throw Error("The static RTL project was closed.");
      if (state.projectInfo) trace.simulationProject = state.projectInfo;
      const coverage = staticTraceCoverage(trace);
      if (!state.projectInfo) {
        coverage.status = "partial";
        coverage.compilationGaps.push(inferredCompilation);
      }
      if (state.compilationLimitations?.length) {
        coverage.status = "partial";
        coverage.compilationGaps = [
          ...new Set([
            ...coverage.compilationGaps,
            ...state.compilationLimitations,
          ]),
        ];
      }
      return {
        direction,
        file,
        line,
        column,
        ...(signalPath && { path: signalPath }),
        trace,
        coverage,
      };
    } finally {
      operation.removeEventListener("abort", abort);
      cancellation.dispose();
    }
  }

  async function traceGraph(
    args: Record<string, unknown>,
    direction: TraceDirection,
    graphs: TraceGraphs,
    operation: AbortSignal,
    deadline: () => AbortSignal,
    requestProject?: TraceRequestProject,
  ) {
    const sessionId = String(args.sessionId);
    const state = sessions.get(sessionId);
    if (!state) throw Error("Unknown static RTL session: " + sessionId);
    const root = String(args.signal);
    const expand = args.expandReachable === true;
    const limit = continuationLimit(args, undefined, requestProject?.signalWalk?.limit);
    const options = {
      direction,
      maxDepth: args.maxDepth ?? (expand ? 256 : undefined),
      maxSignals: args.maxSignals ?? (expand ? 4096 : undefined),
      maxAssignments: args.maxAssignments ?? (expand ? 4096 : undefined),
    };
    const query = async (path: string, abort: AbortSignal) => {
      const { trace, coverage } = await traceRequest(
        state,
        { ...options, path },
        abort,
      );
      // Elaboration paths are authoritative here. No dump lookup is needed.
      const names = new Map(trace.signals.map((signal) => [signal.id, signal]));
      return {
        ...trace,
        ...(coverage.compilationGaps.length && {
          simulationProject: {
            ...trace.simulationProject,
            limitations: coverage.compilationGaps,
          },
        }),
        frontier: trace.frontier.map((item) => {
          const node = names.get(item.signal);
          return node?.instance && item.continuation === undefined
            ? {
                ...item,
                continuation: {
                  signal: traceSignalScope(node) + "." + node.name,
                },
              }
            : item;
        }),
      };
    };
    await assertCurrent(state, operation);
    const initial = await query(root, operation);
    const check = () => assertCurrent(state);
    const run = (
      count: number,
      abort: AbortSignal,
      timeout: AbortSignal,
      previous?: StaticWalk["segments"],
      project?: TraceRequestProject,
      selected?: readonly string[],
    ) =>
      followStaticFrontier(
        root,
        initial,
        count,
        abort,
        timeout,
        async (path, signal) => {
          const next = await query(path, signal);
          if (next.revision !== initial.revision)
            throw new TraceContextChanged(
              "The elaborated RTL project changed during continuation.",
            );
          return next;
        },
        check,
        previous,
        selected,
        project?.signalWalk,
      );
    const walk =
      limit === undefined ? undefined : await run(limit, operation, deadline(), undefined, requestProject);
    await assertCurrent(state, operation);
    const instance = root.slice(0, root.lastIndexOf("."));
    return {
      output: "paged",
      direction,
      signal: root,
      instance,
      summary:
        direction === "drivers" ? signalDrivers(initial) : signalLoads(initial),
      graphSnapshot: graphs.pagedStatic(
        initial,
        direction,
        root,
        link => traceReport(initial, direction, root, undefined, undefined, link),
        args,
        walk,
      ),
      ...(walk && {
        continuation: {
          queried: walk.segments.length,
          remaining: walk.remaining.length,
          stopReasons: walk.stopReasons,
        },
        continuationCursor: graphs.retain({
          kind: "static",
          root,
          initial,
          walk,
          direction,
          instance,
          sessionId,
          run,
          assertCurrent: check,
        }),
      }),
    };
  }

  return {
    request,
    traceGraph,
    dispose() {
      disposed = true;
      for (const state of sessions.values())
        void close(state).catch(() => undefined);
      sessions.clear();
    },
  };
}

function byteColumn(text: string, column: number) {
  return (
    Buffer.from(text)
      .subarray(0, column - 1)
      .toString("utf8").length + 1
  );
}

function designColumn(text: string, name: string, column = 0) {
  const matches = declarationColumns(text, name).map((index) => index + 1);
  if (matches.length === 1) return matches[0];
  const character = column > 0 ? byteColumn(text, column) : 0;
  return matches.includes(character) ? character : 0;
}
