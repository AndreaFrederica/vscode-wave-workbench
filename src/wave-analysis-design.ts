// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type * as vscode from "vscode";
import * as path from "node:path";
import { traceSchematic } from "./rtl-schematic";
import { kdbModuleSchematic, kdbSchematicRoots } from "./kdb-schematic";
import { type TraceProjectSelection } from "./project";
import { splitHdlPath } from "./hdl-path";
import { findSignal, readSignalsAt } from "./signal-lookup";
import { queryVhdlTrace, selectVhdlSameTickValue, type VhdlTracePosition } from "./wave-vhdl-trace";
import { digitalValue, readSignalEventRecords } from "./wave-compare";
import { femtosecondsPerTick } from "./wave-time";
import { VerilatorDesign } from "./verilator";
import { KdbSession, mapPrefix } from "./kdb";
import {
  boundHierarchyMappings,
  resolveBoundSource,
} from "./rtl-project-binding";
import { type TraceDirection, type VideTraceProject } from "./rtl-trace";
import type { Location } from "./shared/protocol";
import { analyzeClockDomains } from "./wave-clock-domains";
import { readClockLiberty } from "./wave-clock-liberty";
import { applyClockSdc, readClockSdc } from "./wave-clock-sdc";
import { discoverVcsRebuild } from "./vide-project-config";
import { bindModuleGenerateBranches } from "./rtl-trace-instances";
import {
  executionMermaidPages,
  executionReport,
  readExecutionEvidence,
  vcsExecutionStatements,
} from "./rtl-execution";
import { mermaidOutput } from "./trace-mermaid";
import { readAdjacentTraceBuildManifest } from "./rtl-build-verification";

import type {
  AnalysisView,
  SelectTraceProject,
  TraceHost,
} from "./wave-analysis-types";
import { type AnalysisProjects, traceProjectOverride } from "./wave-analysis-projects";
import type { AnalysisBindings } from "./wave-analysis-bindings";

export function createAnalysisDesign<V extends AnalysisView>(
  host: TraceHost,
  traceProjectSelection: SelectTraceProject<V>,
  projects: Pick<
    AnalysisProjects<V>,
    | "traceRtlPosition"
    | "openTraceBuildProject"
    | "openSimulationTrace"
    | "traceWaveSignal"
    | "dumpScope"
  >,
  bindings: Pick<
    AnalysisBindings<V>,
    "bindTraceObservations" | "focusWaveTrace"
  >,
) {
  const {
    traceRtlPosition,
    openTraceBuildProject,
    openSimulationTrace,
    traceWaveSignal,
    dumpScope,
  } = projects;
  const { bindTraceObservations, focusWaveTrace } = bindings;

  async function queryWaveSchematic(
    viewer: V,
    fullname: string,
    tick: string | undefined,
    direction: TraceDirection,
    token?: vscode.CancellationToken,
  ) {
    await viewer.ready;
    const backend = viewer.backend;
    const raw = await traceWaveSignal(
      viewer,
      direction,
      fullname,
      { maxSignals: 96, maxAssignments: 96 },
      token,
    );
    const result = await focusWaveTrace(viewer, raw, fullname, direction);
    if (
      token?.isCancellationRequested ||
      viewer.disposed ||
      viewer.backend !== backend
    )
      return;
    const model = traceSchematic(result.trace);
    const { bindings } = await bindTraceObservations(viewer, result);
    if (
      token?.isCancellationRequested ||
      viewer.disposed ||
      viewer.backend !== backend
    )
      return;
    const mapped = new Map(
      model.graph.nodes.flatMap((node) => {
        const signal = bindings.get(model.signalNodes.get(node.id)!);
        return signal?.supported ? [[node.id, signal] as const] : [];
      }),
    );
    for (const node of model.graph.nodes) node.wave = mapped.has(node.id);
    const targets = [...mapped];
    if (
      tick &&
      /^\d+$/.test(tick) &&
      Number.isSafeInteger(Number(tick)) &&
      BigInt(tick) >= BigInt(viewer.meta.start) &&
      BigInt(tick) <= BigInt(viewer.meta.end)
    ) {
      for (let index = 0; index < targets.length; index += 64) {
        const batch = targets.slice(index, index + 64);
        if (
          token?.isCancellationRequested ||
          viewer.disposed ||
          viewer.backend !== backend
        )
          return;
        const values = await readSignalsAt(
          backend,
          batch.map(([, signal]) => signal),
          Number(tick),
        ).catch(() => []);
        batch.forEach(([id], offset) => {
          const value = values[offset];
          const node = model.graph.nodes.find((node) => node.id === id)!;
          if (value !== undefined)
            node.detail = [node.detail, value].filter(Boolean).join(" · ");
        });
      }
    }
    return { ...model, mapped };
  }

  function moduleSchematicReader(
    design: VerilatorDesign | KdbSession,
    viewer?: V,
    waveformPath?: string,
    savedSelection?: TraceProjectSelection | null,
  ) {
    let logicProject:
      | Promise<{ session?: VideTraceProject; directory: string }>
      | undefined;
    const openLogicProject = async (kdb: KdbSession | VerilatorDesign) => {
      const selected = viewer ? traceProjectSelection(viewer) : savedSelection;
      const directory = path.dirname(kdb.path);
      if (selected) {
        const project = await openSimulationTrace(selected, viewer, kdb);
        return {
          session: project.session,
          directory: project.projectInfo.workingDirectory,
        };
      }
      if (selected !== null) {
        const manifest =
          waveformPath && (await readAdjacentTraceBuildManifest(waveformPath));
        if (
          manifest &&
          (manifest.roots.length || manifest.library_files?.length)
        )
          return {
            session: await openTraceBuildProject(manifest),
            directory: path.dirname(manifest.filename),
          };
        const rebuild =
          kdb instanceof KdbSession
            ? await discoverVcsRebuild(kdb.path)
            : undefined;
        if (rebuild) {
          const project = await openSimulationTrace(rebuild, viewer, kdb);
          return {
            session: project.session,
            directory: rebuild.workingDirectory,
          };
        }
      }
      return { directory };
    };
    const readLogic = async (
      scope: Location,
      token?: vscode.CancellationToken,
    ) => {
      if (!scope.definitionFile)
        scope = (await design.resolve(scope.fullname)) ?? scope;
      const definition = scope.definitionFile || scope.file;
      if (!definition) throw Error("Missing module source location.");
      if (!logicProject) {
        const pending = openLogicProject(design);
        logicProject = pending;
        void pending.catch(() => {
          if (logicProject === pending) logicProject = undefined;
        });
      }
      const { session, directory } = await logicProject;
      const mappings = host.workspace
        .getConfiguration("waveWorkbench", viewer?.uri)
        .get<Record<string, string>>("sourcePathMappings");
      const sourceUri = (file: string) =>
        host.file(
          resolveBoundSource(
            file,
            directory,
            viewer?.document?.rtlBinding,
            mappings,
          ),
        );
      const trace = await traceRtlPosition(
        "drivers",
        sourceUri(definition),
        host.position(0, 0),
        {
          module: scope.module,
          maxAssignments: 4096,
          maxSignals: 4096,
        },
        token,
        session,
      );
      if (trace.scope !== "module")
        throw Error("当前 VIDE 版本缺少模块逻辑查询");
      return bindModuleGenerateBranches(trace, scope.fullname, design, (file) =>
        sourceUri(file).toString(),
      );
    };
    const readModule = (instance?: string, token?: vscode.CancellationToken) =>
      design instanceof VerilatorDesign
        ? design.moduleSchematic(instance)
        : kdbModuleSchematic(design, instance!, (scope) =>
            readLogic(scope, token),
          );
    const closeLogicProject = () => {
      void logicProject?.then(
        ({ session }) => session?.dispose(),
        () => undefined,
      );
    };
    return { readModule, readLogic, closeLogicProject };
  }

  async function sourceLocation(
    viewer: V,
    fullname: string,
    target = "declaration",
    fromWaveform = true,
  ) {
    const design = viewer.kdb;
    if (!design) throw Error("Attach a design database first.");
    const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
    const binding = viewer.document?.rtlBinding;
    const mapped = fromWaveform
      ? mapPrefix(
          fullname,
          boundHierarchyMappings(binding, cfg.get("hierarchyMappings")),
        )
      : fullname;
    let record = await design.resolve(mapped);
    if (
      target === "instance" &&
      record?.instance &&
      record.instance !== record.fullname
    )
      record = await design.resolve(record.instance);
    const source =
      target === "definition" ? record?.definitionFile : record?.file;
    const line =
      target === "definition" ? record?.definitionLine : record?.line;
    if (!source || !Number.isInteger(line) || line < 1)
      throw new Error(`No ${target} source location for ${fullname}.`);
    const file = resolveBoundSource(
      source,
      path.dirname(design.path),
      binding,
      cfg.get("sourcePathMappings"),
    );
    const doc = await host.workspace.openTextDocument(host.file(file));
    if (line > doc.lineCount)
      throw new Error(
        `HDL line ${line} is outside ${file}; verify source snapshot/path mappings.`,
      );
    return { file, line, record };
  }

  async function vhdlSourceTrace(
    viewer: V,
    signals: string[],
    direction: TraceDirection,
    operation: AbortSignal,
    positions?: (VhdlTracePosition | undefined)[],
  ) {
    await viewer.ready;
    const design = viewer.kdb;
    if (!(design instanceof KdbSession) || !/fsdb/i.test(viewer.meta.backend)) return;
    const declarations = await Promise.all(signals.map(signal =>
      findSignal(viewer.backend, signal, ".").catch(error => {
        if (!String(error).includes("Dumped signal not found:")) throw error;
        return undefined;
      })));
    if (declarations.some(signal => !signal?.vhdlStdLogic)) return;
    const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
    const binding = viewer.document?.rtlBinding;
    const mappings = boundHierarchyMappings(binding, cfg.get("hierarchyMappings"));
    const targets = signals.map(signal => mapPrefix(signal, mappings));
    const requests = positions && await Promise.all(positions.map(async (position, index) => {
      if (!position) return;
      const cursorTick = position.tick;
      const unsupported = (issue: string) => ({ cursorTick, issue });
      if (!/^\d{1,20}$/.test(cursorTick)) return unsupported("Invalid VHDL trace tick.");
      const tick = BigInt(cursorTick);
      if (tick < BigInt(viewer.meta.start) || tick > BigInt(viewer.meta.end))
        return unsupported("The active trace tick is outside the waveform.");
      if (position.changeOrder !== undefined &&
          (!Number.isSafeInteger(position.changeOrder) || position.changeOrder < 1))
        return unsupported("The VHDL active trace change selector must be a positive ordinal.");
      const descriptor = declarations[index]!;
      const ordered = viewer.meta.supportsOrderedHistory === true;
      let last: { tick: bigint; value: string } | undefined;
      for await (const [observed, raw] of readSignalEventRecords(viewer, descriptor, tick, tick, operation, ordered)) {
        const value = digitalValue(raw, descriptor);
        if (value !== undefined) last = { tick: observed, value };
      }
      if (!last) return unsupported("The VHDL signal has no recorded value at the cursor.");
      let selectedValue = last.value;
      if (position.changeOrder !== undefined) {
        if (!ordered)
          return unsupported("The VHDL recording has no ordered same-tick history.");
        const values: string[] = [];
        let previous: string | undefined;
        for await (const [observed, raw] of readSignalEventRecords(
          viewer, descriptor, last.tick, last.tick, operation, true,
        )) {
          const value = digitalValue(raw, descriptor);
          if (observed !== last.tick || value === undefined || value === previous) continue;
          previous = value;
          values.push(value);
        }
        const selected = selectVhdlSameTickValue(values, position.changeOrder);
        if (selected === undefined)
          return unsupported("The selected VHDL same-tick change is unavailable.");
        selectedValue = selected;
      }
      return { cursorTick, waveformTick: String(last.tick), changeOrder: position.changeOrder, value: selectedValue,
        timeFs: String(tick * femtosecondsPerTick(viewer.meta.scale)) };
    }));
    const reports = await queryVhdlTrace(design.path, targets, direction,
      cfg.get<string>("verdiHome") || process.env.VERDI_HOME || process.env.NOVAS_HOME, operation,
      requests && { waveform: viewer.uri.fsPath, requests });
    const declarationsByScope = new Map<string, Promise<Location | undefined>>();
    const lookup = (scope: string) => {
      let entry = declarationsByScope.get(scope);
      if (!entry) {
        entry = design.resolve(scope).catch(() => undefined);
        declarationsByScope.set(scope, entry);
      }
      return entry;
    };
    const checked = new Map<string, Promise<number | undefined>>();
    return Promise.all(reports.map(async (report, index) => {
      const source = await lookup(targets[index]);
      const resolveSite = async <T extends { instance: string; reportedFile: string; line: number }>(site: T) => {
        operation.throwIfAborted();
        const owner = await lookup(site.instance);
        const sourceInstance = source?.instance || mapPrefix(declarations[index]!.scope, mappings);
        const anchors = [owner?.definitionFile, owner?.file,
          ...(site.instance === sourceInstance || site.instance.startsWith(sourceInstance + ".")
            ? [source?.definitionFile, source?.file] : [])];
        const matches = path.isAbsolute(site.reportedFile) ? [site.reportedFile] :
          anchors.filter((file): file is string => !!file &&
            (file === site.reportedFile || file.endsWith(path.sep + site.reportedFile)));
        const paths = [...new Set(matches.map(file => resolveBoundSource(file, path.dirname(design.path),
          binding, cfg.get("sourcePathMappings"))))];
        if (paths.length !== 1) return site;
        const [file] = paths;
        let length = checked.get(file);
        if (!length) {
          length = Promise.resolve(host.workspace.openTextDocument(host.file(file))).then(doc => doc.lineCount, () => undefined);
          checked.set(file, length);
        }
        const lineCount = await length;
        return lineCount !== undefined && site.line <= lineCount ? { ...site, file } : site;
      };
      const sites = await Promise.all(report.sites.map(resolveSite));
      const active = report.active;
      if (active?.source) active.source = await resolveSite(active.source);
      if (active?.behavior) {
        const rows = Object.values(active.behavior.groups).flat();
        const values = new Map<string, { signal: string; recordedTick?: string; cursorValue?: string }>();
        const markerScale = active.behavior.markerScale;
        let markerTimeUnitMatches = false;
        if (markerScale) {
          try {
            markerTimeUnitMatches = femtosecondsPerTick(markerScale) === femtosecondsPerTick(viewer.meta.scale);
          } catch { /* A separately reported marker unit may be unavailable. */ }
        }
        const markersByPath = new Map<string, NonNullable<(typeof rows)[number]["markers"]>>();
        for (const row of rows) {
          if (!row.markers) continue;
          const markers = markersByPath.get(row.reportedPath) ?? [];
          markers.push(...row.markers);
          markersByPath.set(row.reportedPath, markers);
        }
        const paths = [...new Set(rows.map(row => row.reportedPath))];
        for (let offset = 0; offset < paths.length; offset += 32) {
          operation.throwIfAborted();
          await Promise.all(paths.slice(offset, offset + 32).map(async reportedPath => {
            const parts = splitHdlPath(reportedPath, "/");
            const leaf = parts.pop();
            if (!leaf) return;
            const scope = dumpScope(viewer, parts.join("."));
            const name = [scope, leaf].filter(Boolean).join(".");
            const descriptor = await findSignal(viewer.backend, name, ".").catch(error => {
              if (!String(error).includes("Dumped signal not found:")) throw error;
              return undefined;
            });
            if (!descriptor) return;
            const signal = [descriptor.scope, descriptor.name].filter(Boolean).join(".");
            let recordedTick: string | undefined;
            let cursorValue: string | undefined;
            for await (const [tick, raw] of readSignalEventRecords(viewer, descriptor,
              BigInt(active.cursorTick), BigInt(active.cursorTick), operation, false)) {
              const value = digitalValue(raw, descriptor);
              if (value !== undefined) {
                recordedTick = String(tick);
                cursorValue = value;
              }
            }
            values.set(reportedPath, { signal, recordedTick, cursorValue });
            const markers = markersByPath.get(reportedPath);
            if (!markers) return;
            const byTick = new Map<string, typeof markers>();
            for (const marker of markers) {
              const existing = byTick.get(marker.tick) ?? [];
              existing.push(marker);
              byTick.set(marker.tick, existing);
            }
            for (const [markerTick, entries] of byTick) {
              operation.throwIfAborted();
              const tick = BigInt(markerTick);
              const evidence: (typeof entries)[number] = { tick: markerTick };
              if (!markerTimeUnitMatches) {
                evidence.status = "timeUnitMismatch";
              } else if (tick < BigInt(viewer.meta.start) || tick > BigInt(viewer.meta.end)) {
                evidence.status = "outsideRecording";
              } else {
                let previous: string | undefined;
                let changes = 0;
                for await (const [at, raw] of readSignalEventRecords(viewer, descriptor,
                  tick, tick, operation, viewer.meta.supportsOrderedHistory === true)) {
                  const value = digitalValue(raw, descriptor);
                  if (at === tick && value !== undefined && value !== previous) {
                    changes++;
                    evidence.value = value;
                  }
                  previous = value;
                }
                evidence.status = changes === 1 ? "verified" : changes > 1 ? "multipleChanges" : "notRecorded";
                if (changes !== 1) delete evidence.value;
              }
              for (const entry of entries) Object.assign(entry, evidence);
            }
          }));
        }
        for (const row of rows) Object.assign(row, values.get(row.reportedPath));
      }
      operation.throwIfAborted();
      if (viewer.disposed || viewer.kdb !== design || viewer.document?.rtlBinding !== binding)
        throw Error("The waveform design changed during source tracing.");
      return { ...report, signal: signals[index], sites };
    }));
  }

  async function readExecutionTrace(
    workspace: string,
    viewer: V | undefined,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    if (args.recordingOnly === true && args.waveform)
      throw Error("Recording-only playback cannot also select a waveform.");
    if (args.waveform && !viewer)
      throw Error("Open the selected waveform first.");
    const selected = args.recordingOnly === true ? undefined : viewer;
    await selected?.ready;
    const tick = String(args.tick);
    const execution = await readExecutionEvidence(
      path.resolve(workspace, String(args.executionLog)),
      selected?.uri.fsPath,
      selected?.meta.scale,
      String(args.instance),
      String(args.signal),
      String(args.historyStart ?? tick),
      tick,
      undefined,
      operation,
    );
    return {
      ...execution,
      ...(args.format === "mermaid"
        ? mermaidOutput("mermaid", executionMermaidPages(execution))
        : {}),
      ...(args.detail === "full" ? { report: executionReport(execution) } : {}),
    };
  }

  async function queryDesign(
    workspace: string,
    viewer: V,
    name: string,
    args: Record<string, unknown>,
    operation: AbortSignal,
  ) {
    if (name === "wave_source")
      return sourceLocation(
        viewer,
        String(args.signal),
        String(args.target ?? "declaration"),
      );
    if (name === "wave_clock_domains") {
      await viewer.ready;
      const design = viewer.kdb;
      if (!(design instanceof VerilatorDesign || design instanceof KdbSession))
        throw Error("Attach an elaborated Verilator JSON or VCS KDB first.");
      const reader = moduleSchematicReader(design, viewer, viewer.uri.fsPath);
      const cancellation = host.cancellation();
      const cancel = () => cancellation.cancel();
      operation.addEventListener("abort", cancel, { once: true });
      try {
        operation.throwIfAborted();
        const instance = args.instance as string | undefined;
        const constraints =
          typeof args.sdc === "string" && args.sdc
            ? await readClockSdc(
                path.resolve(workspace, args.sdc),
                design,
                (args.sdcInstance as string | undefined) ?? instance,
                operation,
              )
            : undefined;
        const configuredLibraries = host.workspace
          .getConfiguration("waveWorkbench", viewer.uri)
          .get<string[]>("clockLibertyFiles");
        const libraryFiles = (args.liberty as string[] | undefined) ?? configuredLibraries ?? [];
        const cells = await readClockLiberty(
          libraryFiles.map((file) => path.resolve(workspace, file)),
          operation,
        );
        const result = await analyzeClockDomains(
          design,
          instance,
          async (scope) => {
            const cell = cells.get(scope.module);
            const trace = await reader.readLogic(scope, cancellation.token).catch((error) => {
              if (!cell) throw error;
              operation.throwIfAborted();
              return undefined;
            });
            const liberty = trace?.assignments.length ? undefined : cell;
            operation.throwIfAborted();
            const ports = await design.scanPorts(scope.fullname);
            return {
              trace: liberty ? undefined : trace,
              liberty,
              ports: ports.links,
              inputPorts: ports.ports
                ?.filter(({ instance, direction }) => instance === scope.fullname && direction === "input")
                .map(({ instance, signal }) => instance + "." + signal),
              portGaps: ports.truncated || ports.portsIncomplete,
              packedPortGaps: "gaps" in ports ? ports.gaps : undefined,
              inputs: scope.fullname.includes(".")
                ? undefined
                : ports.ports
                    ?.filter(
                      (port) =>
                        port.direction === "input" &&
                        port.instance === scope.fullname,
                    )
                    .map((port) => port.instance + "." + port.signal),
              outputs:
                !scope.fullname.includes(".") ||
                scope.fullname === args.instance
                  ? ports.ports
                      ?.filter(
                        (port) =>
                          port.instance === scope.fullname &&
                          port.direction !== "input",
                      )
                      .map((port) => port.instance + "." + port.signal)
                  : undefined,
            };
          },
          operation,
          [
            ...new Set([
              ...((args.clockSources as string[] | undefined) ?? []),
              ...(constraints?.clocks.flatMap(({ targets }) => targets) ?? []),
            ]),
          ],
          args.synchronizerStages as number | undefined,
        );
        return applyClockSdc(result, constraints);
      } finally {
        operation.removeEventListener("abort", cancel);
        cancellation.dispose();
        reader.closeLogicProject();
      }
    }
    if (name === "wave_module_schematic") {
      const design = viewer.kdb;
      if (!(design instanceof VerilatorDesign || design instanceof KdbSession))
        throw Error("Attach an elaborated Verilator JSON or VCS KDB first.");
      let instance = args.instance as string | undefined;
      const cfg = host.workspace.getConfiguration("waveWorkbench", viewer.uri);
      if (args.signal !== undefined) {
        if (instance) throw Error("Specify either instance or signal.");
        const record = await design.resolve(
          mapPrefix(
            String(args.signal),
            boundHierarchyMappings(
              viewer.document?.rtlBinding,
              cfg.get("hierarchyMappings"),
            ),
          ),
        );
        if (!record?.instance)
          throw Error("No elaborated instance for " + args.signal);
        instance = record.instance;
      }
      if (!instance && design instanceof KdbSession) {
        const roots = await kdbSchematicRoots(design);
        if (roots.length !== 1)
          throw Error(
            "Choose a KDB root: " +
              roots.map(({ fullname }) => fullname).join(", "),
          );
        instance = roots[0].fullname;
      }
      const reader = moduleSchematicReader(design, viewer, viewer.uri.fsPath);
      const cancellation = host.cancellation();
      const cancel = () => cancellation.cancel();
      operation.addEventListener("abort", cancel, { once: true });
      try {
        operation.throwIfAborted();
        const graph = await reader.readModule(instance, cancellation.token);
        operation.throwIfAborted();
        return graph;
      } finally {
        operation.removeEventListener("abort", cancel);
        cancellation.dispose();
        reader.closeLogicProject();
      }
    }
    if (name === "wave_schematic") {
      const cancel = host.cancellation();
      const abort = () => cancel.cancel();
      operation.addEventListener("abort", abort, { once: true });
      if (operation.aborted) abort();
      try {
        const model = await queryWaveSchematic(
          viewer,
          String(args.signal),
          typeof args.tick === "string" ? args.tick : undefined,
          args.direction === "loads" ? "loads" : "drivers",
          cancel.token,
        );
        operation.throwIfAborted();
        if (!model)
          throw Error("The waveform changed during the schematic query.");
        return {
          ...model.graph,
          nodes: model.graph.nodes.map((node) => ({
            ...node,
            location: model.locations.get(node.id),
            signal: model.mapped.get(node.id),
          })),
        };
      } finally {
        operation.removeEventListener("abort", abort);
        cancel.dispose();
      }
    }
    if (name === "wave_execution_map") {
      await viewer.ready;
      const design = viewer.kdb;
      const instance = String(args.instance);
      const signal = String(args.signal);
      const captureOperands = args.captureOperands === true;
      const captureGuards = args.captureGuards === true;
      const captureGuardEntry = args.captureGuardEntry === true;
      const captureProcessEntries = args.captureProcessEntries === true;
      const captureNbaSchedule = args.captureNbaSchedule === true;
      const captureCalls = args.captureCalls === true;
      const captureLocals = args.captureLocals === true;
      const project = traceProjectOverride(workspace, args);
      if (args.filelist !== undefined && args.videManifest !== undefined)
        throw Error("Choose one simulation filelist or VIDE manifest for the probe map.");
      if (args.simulationDirectory !== undefined && !args.filelist)
        throw Error("simulationDirectory applies to filelist projects.");
      let callSites;
      let statements;
      if (design instanceof VerilatorDesign && !args.taggedNba && !captureNbaSchedule) {
        if (project)
          throw Error("Set taggedNba for a VIDE probe map from this simulation project.");
        if (captureProcessEntries)
          throw Error("Verilator execution maps already include eligible process entries.");
        if (captureOperands || captureGuards || captureGuardEntry)
          throw Error(
            "For operand and guard capture, set taggedNba for Xcelium or attach a VCS KDB.",
          );
        statements = await design.executionStatements(instance, signal, instance, captureLocals);
        if (captureCalls) callSites = await design.executionCallSites(instance, statements);
      } else if (design instanceof KdbSession || design instanceof VerilatorDesign) {
        if (captureCalls || captureLocals)
          throw Error("Call and local variable probes require a Verilator execution map.");
        const cancellation = host.cancellation();
        const cancel = () => cancellation.cancel();
        operation.throwIfAborted();
        operation.addEventListener("abort", cancel, { once: true });
        try {
          const result = await traceWaveSignal(
            viewer,
            "drivers",
            instance + "." + signal,
            { maxDepth: 1 },
            cancellation.token,
            project,
          );
          statements = await vcsExecutionStatements(
            result.trace,
            instance,
            signal,
            new Set(
              host.workspace.textDocuments
                .filter(
                  (document) =>
                    document.uri.scheme === "file" && document.isDirty,
                )
                .map((document) => document.uri.fsPath),
            ),
            captureOperands,
            captureGuards,
            captureGuardEntry,
            captureProcessEntries,
          );
        } finally {
          operation.removeEventListener("abort", cancel);
          cancellation.dispose();
        }
      } else {
        throw Error("Attach a Verilator elaboration tree or a VCS KDB first.");
      }
      operation.throwIfAborted();
      return {
        schemaVersion: 1,
        instance,
        signal,
        statements,
        ...(captureNbaSchedule && { captureNbaSchedule }),
        ...(callSites ? { callSites } : {}),
      };
    }
    throw Error("Unknown RTL analysis tool: " + name);
  }

  return {
    queryWaveSchematic,
    moduleSchematicReader,
    sourceLocation,
    vhdlSourceTrace,
    readExecutionTrace,
    queryDesign,
  };
}

export type AnalysisDesign<V extends AnalysisView> = ReturnType<
  typeof createAnalysisDesign<V>
>;
