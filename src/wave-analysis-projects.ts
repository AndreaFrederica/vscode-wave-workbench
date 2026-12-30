// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { type TraceProjectSelection } from "./project";
import { VerilatorDesign } from "./verilator";
import { KdbSession, mapPrefix } from "./kdb";
import {
  boundHierarchyMappings,
  resolveBoundSource,
} from "./rtl-project-binding";
import {
  TraceContextChanged,
  type TraceDirection,
  type TraceWalkProgress,
  type TraceOptions,
  type VideTrace,
  type VideTraceProject,
} from "./rtl-trace";
import {
  discoverVcsRebuild,
  fallbackVideManifest,
  indexedInputFingerprint,
  readSimulationFilelist,
  simulationFilelistsCurrent,
  simulationInputFingerprint,
  traceVideManifest,
  type ElaboratedLibrarySources,
} from "./vide-project-config";
import type { LiveTraceSession } from "./rtl-live-trace";
import {
  readAdjacentTraceBuildManifest,
  vcsPliExecutionGap,
  type TraceBuildManifest,
} from "./rtl-build-verification";

import type {
  AnalysisView,
  GetLiveTrace,
  SelectTraceProject,
  TraceHost,
} from "./wave-analysis-types";
import type { TrackTask } from "./wave-extension-types";
import type { SignalTracePreview } from "./wave-signal-report";
import type { SignalXPreview } from "./wave-x-report";
import {
  createStaticAnalysis,
  type ProjectTrace,
} from "./wave-analysis-static";

export type TraceRequestProject = {
  signalReportDeadline?: () => AbortSignal;
  signalWalk?: TraceWalkProgress;
  assertSignalContext?: () => Promise<void>;
  signalPreview?: SignalTracePreview;
  fullXReport?: () => SignalXPreview;
  compilation?: VideTrace["compilation"];
  keepSession?: (session: VideTraceProject) => Promise<boolean>;
  pending?: ReturnType<AnalysisProjects<AnalysisView>["openSimulationTrace"]>;
  build?: {
    manifest: TraceBuildManifest;
    adjacent: boolean;
    traces: Map<string, ProjectTrace>;
    pending: Promise<{
      session: VideTraceProject;
      inputs: Awaited<ReturnType<typeof simulationInputFingerprint>>[];
    }>;
  };
};

function addRunFiles(
  files: Set<string>,
  manifest: TraceBuildManifest | undefined,
  design: AnalysisView["kdb"],
) {
  if (manifest?.vcs_trace_library) files.add(manifest.vcs_trace_library.path);
  for (const file of manifest?.runtime?.files ?? []) files.add(file.path);
  const snapshot = manifest?.runtime?.vcsParameters;
  if (!snapshot || design?.kind !== "kdb" || !design.path.endsWith(".daidir")) return;
  files.add(design.path.slice(0, -".daidir".length));
  files.add(design.path);
  for (const [library] of snapshot.buildLibraries)
    files.add(path.join(design.path, library));
}

export function traceProjectOverride(
  workspace: string,
  args: Record<string, unknown>,
): TraceProjectSelection | undefined {
  if (typeof args.filelist === "string") {
    const filelist = path.resolve(workspace, args.filelist);
    return {
      filelist,
      workingDirectory:
        typeof args.simulationDirectory === "string"
          ? path.resolve(workspace, args.simulationDirectory)
          : path.dirname(filelist),
    };
  }
  if (typeof args.videManifest === "string")
    return { videManifest: path.resolve(workspace, args.videManifest) };
}

export function createAnalysisProjects<V extends AnalysisView>(
  host: TraceHost,
  traceProjectSelection: SelectTraceProject<V>,
  getLive: GetLiveTrace,
  trackTask: TrackTask,
) {
  const { traceRtlPosition, traceWithProject, clearPortTraceCache } =
    createStaticAnalysis<V>(host);
  const traceProjects = new Map<V, ReturnType<typeof openSimulationTrace>>();
  // A comparison can use the same build for multiple runs. Only the idle
  // VIDE index can move between them. Each batch owns its observations.
  let idle:
    | {
        viewer: V;
        design: V["kdb"];
        manifest: string;
        inputs: Awaited<ReturnType<typeof simulationInputFingerprint>>[];
        files: Set<string>;
        session: VideTraceProject;
      }
    | undefined;
  let disposed = false;

  function clearIdle() {
    idle?.session.dispose();
    idle = undefined;
  }

  const dropTraceProject = (viewer: V) => {
    if (idle?.viewer === viewer) clearIdle();
    const project = traceProjects.get(viewer);
    traceProjects.delete(viewer);
    void project?.then(
      ({ session }) => session.dispose(),
      () => undefined,
    );
  };

  function dumpScope(viewer: V, scope: string) {
    const binding = viewer.document?.rtlBinding;
    const mappings =
      boundHierarchyMappings(
        binding,
        host.workspace
          .getConfiguration("waveWorkbench", viewer.uri)
          .get<Record<string, string>>("hierarchyMappings"),
      ) || {};
    const reverse = Object.fromEntries(
      Object.entries(mappings).map(([dump, design]) => [design, dump]),
    );
    if (binding?.waveformScope)
      reverse[binding.dutInstance] = binding.waveformScope;
    return mapPrefix(scope, reverse);
  }

  async function openVideTraceProject(
    config: Parameters<typeof traceVideManifest>[0],
    viewer?: V,
    batch?: TraceRequestProject,
  ) {
    const api = await host.getVide();
    if (!api?.openTraceProject)
      throw Error(
        "The active VIDE extension needs simulation project support.",
      );
    let manifest = traceVideManifest(config);
    if (viewer && batch) {
      const started = Date.now();
      const design = viewer.kdb;
      const backend = viewer.backend;
      const current = () =>
        !disposed &&
        !viewer.disposed &&
        viewer.kdb === design &&
        viewer.backend === backend;
      const clean = (files: Set<string>) =>
        !host.workspace.textDocuments.some(
          (doc) =>
            doc.isDirty &&
            doc.uri.scheme === "file" &&
            files.has(doc.uri.fsPath),
        );
      const key = manifest;
      batch.keepSession = async (session) => {
        const profile = batch.compilation;
        if (!profile?.complete || !current() || session.closed) return false;
        const files = [...profile.files, ...(profile.libraryMaps ?? [])].map(
          (uri) => fileURLToPath(uri),
        );
        // Include search order can change when a shadowing header is added.
        const dependencies = new Set([
          ...files,
          ...files.map((file) => path.dirname(file)),
          ...profile.includeDirs,
          ...(profile.compilationUnitOptions ?? []).flatMap(
            (unit) => unit.includeDirs,
          ),
        ]);
        const inputs = await Promise.all(
          [...dependencies].map((file) =>
            indexedInputFingerprint(file, started),
          ),
        );
        if (
          !current() ||
          !clean(dependencies) ||
          session.closed ||
          inputs.some((input) => !input)
        )
          return false;
        clearIdle();
        idle = {
          viewer,
          design,
          manifest: key,
          inputs,
          files: dependencies,
          session,
        };
        return true;
      };
      const sameDatabase =
        design?.kind === "kdb" &&
        design.path &&
        idle?.design?.kind === "kdb" &&
        idle.design.path === design.path;
      if (idle?.manifest === key && (idle.viewer === viewer || sameDatabase)) {
        const previous = idle;
        idle = undefined;
        if (
          (await simulationFilelistsCurrent(previous.inputs).catch(
            () => false,
          )) &&
          current() &&
          !previous.viewer.disposed &&
          previous.viewer.kdb === previous.design &&
          !previous.session.closed &&
          clean(previous.files)
        ) {
          clearPortTraceCache(previous.session);
          return previous.session;
        }
        previous.session.dispose();
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await api.openTraceProject(manifest);
      } catch (error) {
        const compatible = fallbackVideManifest(manifest, error);
        if (compatible === undefined) throw error;
        manifest = compatible;
      }
    }
    throw Error("VIDE rejected all compatible trace project manifests.");
  }

  function openTraceBuildProject(
    buildManifest: TraceBuildManifest,
    viewer?: V,
    batch?: TraceRequestProject,
  ) {
    return openVideTraceProject(
      {
        sources: buildManifest.roots.map((path) => ({ path })),
        compilationUnits: buildManifest.compilation_units,
        compilationUnitOptions: buildManifest.compilation_unit_options,
        sourceLibraries: buildManifest.source_libraries,
        libraryMaps: buildManifest.library_maps,
        libraryFiles: (buildManifest.library_files ?? []).map((path) => ({
          path,
        })),
        includeDirectories: buildManifest.include_dirs,
        defines: buildManifest.defines,
        topModules: buildManifest.top_modules,
        parameterOverrides: buildManifest.parameter_overrides ?? [],
        defaultTimescale: buildManifest.default_timescale,
        externalSystemCalls: [
          ...new Set(
            buildManifest.vcs_pli?.flatMap(({ calls }) => calls ?? []),
          ),
        ],
      },
      viewer,
      batch,
    );
  }

  type SimulationFilelistSelection =
    | Extract<TraceProjectSelection, { filelist: string }>
    | NonNullable<Awaited<ReturnType<typeof discoverVcsRebuild>>>;

  async function readSimulationTrace(
    selection: SimulationFilelistSelection,
    viewer?: V,
    design = viewer?.kdb,
  ) {
    const sourceMappings = host.workspace
      .getConfiguration("waveWorkbench", viewer?.uri)
      .get<Record<string, string>>("sourcePathMappings");
    let librarySources: ElaboratedLibrarySources | undefined;
    if (design instanceof VerilatorDesign || design instanceof KdbSession) {
      const files = () =>
        design instanceof VerilatorDesign
          ? design.librarySourceFiles
          : design.moduleSourceFiles();
      librarySources = {
        kind: design.kind,
        files: async () =>
          (await files()).map((file) =>
            resolveBoundSource(
              file,
              design.kind === "kdb"
                ? selection.workingDirectory
                : path.dirname(design.path),
              viewer?.document?.rtlBinding,
              sourceMappings,
            ),
          ),
      };
    }
    return readSimulationFilelist(
      selection.filelist,
      selection.workingDirectory,
      librarySources,
      "rebuild" in selection ? selection.rebuild : undefined,
    );
  }

  async function openSimulationTrace(
    selection:
      | Extract<TraceProjectSelection, { videManifest: string }>
      | SimulationFilelistSelection,
    viewer?: V,
    design = viewer?.kdb,
    batch?: TraceRequestProject,
  ) {
    if ("videManifest" in selection) {
      const api = await host.getVide();
      if (!api?.openTraceProjectFile)
        throw Error(
          "The active VIDE extension needs existing trace project support.",
        );
      return {
        session: await api.openTraceProjectFile(selection.videManifest),
        projectInfo: {
          ...selection,
          workingDirectory: path.dirname(selection.videManifest),
          limitations: [],
        },
        inputs: [],
        design,
      };
    }
    const manifest = await readSimulationTrace(selection, viewer, design);
    if (!manifest.sources.length && !manifest.libraryFiles.length)
      throw Error("The filelist contains no RTL sources.");
    if (
      "rebuild" in selection &&
      ![...manifest.sources, ...manifest.libraryFiles].some(
        ({ sha256 }) => sha256,
      )
    )
      throw Error("VCS rebuild metadata points to unavailable source files.");
    return {
      session: await openVideTraceProject(manifest, viewer, batch),
      projectInfo: {
        filelist: selection.filelist,
        workingDirectory: selection.workingDirectory,
        ...("rebuild" in selection ? { vcsRebuild: true } : {}),
        limitations: manifest.vcsPli?.length
          ? [...manifest.unsupported, vcsPliExecutionGap]
          : manifest.unsupported,
        ...(manifest.vcsPli?.length ? { vcsPli: manifest.vcsPli } : {}),
        unverifiedVcsParameterPaths: manifest.unverifiedVcsParameterPaths,
        ...(manifest.libraryMaps ? { libraryMaps: manifest.libraryMaps } : {}),
        ...(design &&
        design.kind !== "vendor-hdl" &&
        manifest.resolvedLibraryFiles.length
          ? {
              resolvedLibraryFiles: {
                design: design.path,
                kind: design.kind,
                files: manifest.resolvedLibraryFiles,
              },
            }
          : {}),
      },
      inputs: [...manifest.filelists, ...manifest.sourceFingerprints],
      design,
    };
  }

  async function traceWaveSignal(
    viewer: V,
    direction: TraceDirection,
    fullname: string,
    options: TraceOptions,
    token?: vscode.CancellationToken,
    override?: TraceProjectSelection,
    buildManifest?: TraceBuildManifest,
    requestProject?: TraceRequestProject,
  ) {
    return trackTask(
      direction === "drivers" ? "追踪驱动" : "追踪负载",
      viewer.uri.fsPath,
      () =>
        resolveTraceWaveSignal(
          viewer,
          direction,
          fullname,
          options,
          token,
          override,
          buildManifest,
          requestProject,
        ),
    );
  }

  async function resolveTraceWaveSignal(
    viewer: V,
    direction: TraceDirection,
    fullname: string,
    options: TraceOptions,
    token?: vscode.CancellationToken,
    override?: TraceProjectSelection,
    buildManifest?: TraceBuildManifest,
    requestProject?: TraceRequestProject,
  ) {
    await viewer.ready;
    if (token?.isCancellationRequested)
      throw Error("The RTL trace was cancelled.");
    const configuredSelection = traceProjectSelection(viewer);
    const binding = viewer.document?.rtlBinding;
    const configuredIdentity = JSON.stringify(configuredSelection);
    const design = viewer.kdb;
    const backend = viewer.backend;
    const selectionCurrent = () =>
      !viewer.disposed &&
      viewer.backend === backend &&
      viewer.kdb === design &&
      viewer.document?.rtlBinding === binding &&
      configuredIdentity === JSON.stringify(traceProjectSelection(viewer));
    let selection:
      | TraceProjectSelection
      | Awaited<ReturnType<typeof discoverVcsRebuild>>
      | null = override ?? configuredSelection;
    let adjacent: Awaited<ReturnType<typeof simulationInputFingerprint>> | undefined;
    if (selection === undefined) {
      // A large VPI inventory can accompany thousands of calls in one walk.
      // Fingerprint before the read and validate again on each cache hit.
      if (!buildManifest && requestProject) {
        const filename = viewer.uri.fsPath + ".wave-build.json";
        const prior = requestProject.build;
        if (prior?.adjacent && prior.manifest.filename === filename)
          buildManifest = prior.manifest;
        else
          adjacent = await simulationInputFingerprint(filename);
      }
      buildManifest ??= await readAdjacentTraceBuildManifest(viewer.uri.fsPath);
      if (!buildManifest && viewer.kdb?.kind === "kdb")
        selection = await discoverVcsRebuild(viewer.kdb.path);
    } else if (selection && !buildManifest) {
      // An explicit compilation project also provides a recovery path for an invalid sidecar.
      buildManifest = await readAdjacentTraceBuildManifest(
        viewer.uri.fsPath,
      ).catch(() => undefined);
    }
    if (!selection) {
      if (
        !buildManifest?.roots.length &&
        !buildManifest?.library_files?.length
      ) {
        const result = await traceWithProject(
          viewer,
          direction,
          fullname,
          options,
          token,
          undefined,
          buildManifest,
        );
        return { ...result, buildManifest };
      }
      let scoped = requestProject?.build;
      if (requestProject) {
        if (scoped && !isDeepStrictEqual(scoped.manifest, buildManifest))
          throw new TraceContextChanged(
            "The trace build manifest changed during continuation.",
          );
        scoped ??= requestProject.build = {
          manifest: buildManifest,
          adjacent: adjacent !== undefined,
          traces: new Map(),
          pending: (async () => {
            const manifest = buildManifest;
            const files = new Set([
              viewer.uri.fsPath,
              manifest.filename,
              ...manifest.roots,
              ...manifest.files.map(({ path }) => path),
              ...manifest.include_dirs,
              ...(manifest.library_files ?? []),
              ...(manifest.library_maps ?? []),
              ...(manifest.compilation_unit_options ?? []).flatMap(
                ({ include_dirs }) => include_dirs ?? [],
              ),
            ]);
            addRunFiles(files, manifest, design);
            const inputs = await Promise.all(
              [...files].map(file => adjacent?.path === file
                ? adjacent : simulationInputFingerprint(file)),
            );
            return {
              session: await openTraceBuildProject(
                manifest,
                viewer,
                requestProject,
              ),
              inputs,
            };
          })(),
        };
      }
      const batch = await scoped?.pending;
      const project =
        batch?.session ?? (await openTraceBuildProject(buildManifest));
      const validateBatch = async () => {
        if (
          batch &&
          (project.closed ||
            !selectionCurrent() ||
            !(await simulationFilelistsCurrent(batch.inputs)) ||
            !selectionCurrent())
        )
          throw new TraceContextChanged(
            "The trace build inputs changed during continuation.",
          );
      };
      try {
        await validateBatch();
        // The enclosing batch validates the same build and can revisit a
        // signal at several ticks. Only its RTL trace is shared across ticks.
        const key = JSON.stringify([direction, fullname, options]);
        let result = scoped?.traces.get(key);
        if (!result) {
          if (batch) clearPortTraceCache(project);
          result = await traceWithProject(
            viewer,
            direction,
            fullname,
            { ...options, includeCompilation: true },
            token,
            project,
            buildManifest,
          );
        }
        await validateBatch();
        if (token?.isCancellationRequested)
          throw Error("The RTL trace was cancelled.");
        // Different ticks can share a recent elaborated cone. Keeping every
        // cone until the end of a chip-wide walk retains the full syntax of
        // thousands of overlapping assignments alongside the result graph.
        if (scoped) {
          const cache = scoped.traces;
          cache.delete(key);
          cache.set(key, result);
          if (cache.size > 64) cache.delete(cache.keys().next().value!);
        }
        if (requestProject)
          requestProject.compilation = result.trace.compilation;
        return {
          ...result,
          buildManifest,
          trace: {
            ...result.trace,
            simulationProject: {
              buildManifest: buildManifest.filename,
              workingDirectory: path.dirname(buildManifest.filename),
              limitations: [
                ...(buildManifest.unsupported ?? []),
                ...(buildManifest.vcs_pli?.length ? [vcsPliExecutionGap] : []),
              ],
              ...(buildManifest.vcs_pli?.length
                ? {
                    vcsPli: buildManifest.vcs_pli.map(({ table, library }) => ({
                      table: table.path,
                      library: library?.path,
                    })),
                  }
                : {}),
            },
          },
        };
      } finally {
        if (!batch) project.dispose();
      }
    }
    if (!override && !selectionCurrent())
      throw Error(
        "The simulation filelist selection changed during the trace query.",
      );
    const rebuild = "rebuild" in selection ? selection.rebuild : undefined;
    // A recovered VCS filelist is also a complete per-request input. Keep
    // projects already in use by the interactive trace tree with their viewer.
    const scopedProject =
      "filelist" in selection &&
      (override || (rebuild && (requestProject?.pending || !traceProjects.has(viewer))))
        ? requestProject
        : undefined;
    const perRequest = !!(override || scopedProject);
    const reused = scopedProject?.pending;
    let pending = perRequest ? reused : traceProjects.get(viewer);
    if (!pending) {
      pending = openSimulationTrace(selection, viewer, design, scopedProject);
      if (scopedProject) scopedProject.pending = pending;
      else if (!override) traceProjects.set(viewer, pending);
    }
    try {
      let project: Awaited<ReturnType<typeof openSimulationTrace>>;
      for (;;) {
        try {
          project = await pending;
        } catch (error) {
          if (
            !rebuild ||
            !("filelist" in selection) ||
            token?.isCancellationRequested
          )
            throw error;
          if (
            !(await simulationFilelistsCurrent(rebuild.inputs)) ||
            !selectionCurrent()
          )
            throw Error(
              "The simulation inputs changed during the trace query.",
            );
          if (traceProjects.get(viewer) === pending) dropTraceProject(viewer);
          const result = await traceWithProject(
            viewer,
            direction,
            fullname,
            options,
            token,
          );
          if (
            !(await simulationFilelistsCurrent(rebuild.inputs)) ||
            !selectionCurrent()
          )
            throw Error(
              "The simulation inputs changed during the trace query.",
            );
          result.trace.simulationProject = {
            filelist: selection.filelist,
            workingDirectory: selection.workingDirectory,
            vcsRebuild: true,
            limitations: [
              error instanceof Error ? error.message : String(error),
            ],
          };
          return { ...result, buildManifest, simulationInputs: rebuild.inputs };
        }
        const info = project.projectInfo;
        const sameSelection =
          "filelist" in selection
            ? "filelist" in info &&
              info.filelist === selection.filelist &&
              info.workingDirectory === selection.workingDirectory
            : "videManifest" in info &&
              info.videManifest === selection.videManifest;
        if (perRequest) {
          if (scopedProject && pending === reused) {
            if (!sameSelection || !(await simulationFilelistsCurrent(project.inputs)))
              throw new TraceContextChanged(
                "The simulation filelist or RTL changed during continuation.",
              );
            if (project.session.closed) {
              pending = openSimulationTrace(
                selection,
                viewer,
                design,
                scopedProject,
              );
              scopedProject.pending = pending;
              continue;
            }
          }
          break;
        }
        if (token?.isCancellationRequested)
          throw Error("The RTL trace was cancelled.");
        const current = await simulationFilelistsCurrent(project.inputs);
        const latest = traceProjects.get(viewer);
        if (!latest || !selectionCurrent())
          throw Error(
            "The simulation filelist selection changed during the trace query.",
          );
        if (latest !== pending) {
          pending = latest;
          continue;
        }
        if (
          current &&
          !project.session.closed &&
          sameSelection &&
          project.design === viewer.kdb
        )
          break;
        if (rebuild) {
          if (
            !(await simulationFilelistsCurrent(rebuild.inputs)) ||
            !selectionCurrent()
          )
            throw Error(
              "The simulation inputs changed during the trace query.",
            );
          const refreshed = traceProjects.get(viewer);
          if (refreshed !== pending) {
            if (!refreshed)
              throw Error(
                "The simulation filelist selection changed during the trace query.",
              );
            pending = refreshed;
            continue;
          }
        }
        dropTraceProject(viewer);
        pending = openSimulationTrace(selection, viewer);
        traceProjects.set(viewer, pending);
      }
      if (project.design !== viewer.kdb)
        throw Error("The waveform design changed during the trace query.");
      // Keep port lookups local to each segment of an explicit filelist trace.
      if (override && scopedProject) clearPortTraceCache(project.session);
      const result = await traceWithProject(
        viewer,
        direction,
        fullname,
        { ...options, includeCompilation: true },
        token,
        project.session,
        buildManifest,
        "unverifiedVcsParameterPaths" in project.projectInfo &&
          Boolean(project.projectInfo.unverifiedVcsParameterPaths?.length),
      );
      if (
        !(await simulationFilelistsCurrent(project.inputs)) ||
        (!override && !selectionCurrent()) ||
        (!perRequest && traceProjects.get(viewer) !== pending) ||
        project.design !== viewer.kdb
      ) {
        const message = "The simulation inputs changed during the trace query.";
        if (scopedProject) throw new TraceContextChanged(message);
        throw Error(message);
      }
      result.trace.simulationProject = project.projectInfo;
      if (scopedProject) scopedProject.compilation = result.trace.compilation;
      return { ...result, buildManifest, simulationInputs: project.inputs };
    } catch (error) {
      if (
        !override &&
        !token?.isCancellationRequested &&
        traceProjects.get(viewer) === pending
      )
        dropTraceProject(viewer);
      throw error;
    } finally {
      if (override && !scopedProject)
        void pending.then(
          ({ session }) => session.dispose(),
          () => undefined,
        );
    }
  }

  async function createContinuationGuard(
    viewer: V,
    result: Awaited<ReturnType<typeof traceWaveSignal>>,
    live: LiveTraceSession | undefined,
    executionFile?: string,
    retainCheckpoint = false,
  ) {
    const backend = viewer.backend;
    const project = traceProjects.get(viewer);
    const selection = JSON.stringify(traceProjectSelection(viewer));
    const mappingIdentity = () => {
      const config = host.workspace.getConfiguration(
        "waveWorkbench",
        viewer.uri,
      );
      return JSON.stringify([
        config.get("hierarchyMappings"),
        config.get("sourcePathMappings"),
        viewer.document?.rtlBinding,
      ]);
    };
    const mappings = mappingIdentity();
    const inputs = new Map(
      "simulationInputs" in result
        ? result.simulationInputs.map((input) => [input.path, input] as const)
        : [],
    );
    const files = new Set([
      viewer.uri.fsPath,
      result.buildManifest?.filename ?? viewer.uri.fsPath + ".wave-build.json",
      ...(result.trace.compilation?.files
        .filter((uri) => uri.startsWith("file:"))
        .map((uri) => fileURLToPath(uri)) ?? []),
      ...(result.trace.compilation?.libraryMaps
        ?.filter((uri) => uri.startsWith("file:"))
        .map((uri) => fileURLToPath(uri)) ?? []),
      ...(result.buildManifest?.files.map(({ path }) => path) ?? []),
      ...(result.buildManifest?.vcs_pli?.flatMap(({ table, library }) =>
        library ? [table.path, library.path] : [table.path],
      ) ?? []),
    ]);
    addRunFiles(files, result.buildManifest, result.design);
    if (executionFile) files.add(executionFile);
    const projectInfo = result.trace.simulationProject;
    if (projectInfo && "videManifest" in projectInfo)
      files.add(projectInfo.videManifest);
    const design = result.design;
    if (design && !live) {
      files.add(design.path);
      if (design.kind === "verilator")
        files.add(design.path.replace(/\.json$/i, ".meta.json"));
      if (design.kind === "kdb") {
        const database = path.join(design.path, "kdb.elab++");
        files.add(path.join(design.path, "simv.kdb"));
        files.add(path.join(design.path, "vcs_rebuild"));
        files.add(database);
        const addDesignFiles = async (directory: string) => {
          const entries = await fs.promises.readdir(directory, {
            withFileTypes: true,
          });
          for (const entry of entries) {
            if (directory === database && entry.name === ".lock") continue;
            const filename = path.join(directory, entry.name);
            files.add(filename);
            if (retainCheckpoint && entry.isDirectory())
              await addDesignFiles(filename);
          }
        };
        if (fs.statSync(database, { throwIfNoEntry: false })?.isDirectory())
          await addDesignFiles(database);
      }
    }
    const openEdits = () =>
      JSON.stringify(
        host.workspace.textDocuments
          .filter(
            (document) =>
              document.isDirty &&
              document.uri.scheme === "file" &&
              (files.has(document.uri.fsPath) ||
                inputs.has(document.uri.fsPath)),
          )
          .map((document) => [document.uri.fsPath, document.version])
          .sort(),
      );
    const edits = openEdits();
    for (const input of await Promise.all(
      [...files]
        .filter((file) => !inputs.has(file))
        .map(simulationInputFingerprint),
    ))
      inputs.set(input.path, input);
    const fingerprints = [...inputs.values()];
    const current = () =>
      !viewer.disposed &&
      viewer.backend === backend &&
      viewer.kdb === result.design &&
      (!live || live === getLive()) &&
      project === traceProjects.get(viewer) &&
      selection === JSON.stringify(traceProjectSelection(viewer)) &&
      mappingIdentity() === mappings &&
      openEdits() === edits;
    const assertCurrent = async () => {
      if (
        !current() ||
        !(await simulationFilelistsCurrent(fingerprints)) ||
        !current()
      )
        throw new TraceContextChanged(
          "The waveform, RTL or simulation context changed during continuation.",
        );
    };
    const checkpoint =
      retainCheckpoint && !live && edits === "[]" && result.trace.compilation
        ? {
            inputs: fingerprints,
            identity: createHash("sha256")
              .update(
                JSON.stringify([
                  viewer.uri.fsPath,
                  viewer.backendKind,
                  design?.kind,
                  design?.path,
                  executionFile,
                  selection,
                  mappings,
                  fingerprints.sort((left, right) =>
                    left.path.localeCompare(right.path),
                  ),
                ]),
              )
              .digest("hex"),
          }
        : undefined;
    return { assertCurrent, checkpoint };
  }

  return {
    traceRtlPosition,
    openTraceBuildProject,
    readSimulationTrace,
    openSimulationTrace,
    traceWaveSignal,
    createContinuationGuard,
    dumpScope,
    dropTraceProject,
    dispose() {
      disposed = true;
      clearIdle();
      traceProjects.forEach((_, viewer) => dropTraceProject(viewer));
    },
  };
}

export type AnalysisProjects<V extends AnalysisView> = ReturnType<
  typeof createAnalysisProjects<V>
>;
export type WaveTraceResult = Awaited<
  ReturnType<AnalysisProjects<AnalysisView>["traceWaveSignal"]>
>;
