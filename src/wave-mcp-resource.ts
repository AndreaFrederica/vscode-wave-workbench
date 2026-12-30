// SPDX-License-Identifier: MPL-2.0

import * as path from "node:path";
import { stat } from "node:fs/promises";
import { HeadlessWaveView } from "./headless-wave-view";
import { createWaveAnalysis, type TraceHost } from "./wave-analysis";
import { VerilatorDesign } from "./verilator";
import { createMcpHierarchy } from "./wave-mcp-hierarchy";
import { readMcpMaps, type McpMaps } from "./wave-mcp-maps";
import type { SessionHost, SessionManifest } from "./wave-mcp-manifest";
import type { McpTraceContext } from "./wave-mcp-trace";
import { scaleExponent, wireTick } from "./wave-mcp-time";
import type { WaveToolHandler } from "./wave-tools";

interface StaticDesign {
  sessionId: string;
  top: string;
  designJson: string;
  filelist?: string;
  videManifest?: string;
  limitations: string[];
}

async function netlistHealth(
  manifest: SessionManifest,
  maps: McpMaps | undefined,
  design: StaticDesign | undefined,
  call: WaveToolHandler,
  signal: AbortSignal,
) {
  const report = manifest.filelistReport;
  const dropped = Number(report.dropped_entries ?? 0);
  if (!maps && !design)
    return {
      available: false,
      status: "unavailable",
      trust: "none",
      modules: 0,
      instances: 0,
      reason: "netlist not built (elaboration failed or no sources)",
      hint: "Supply a filelist, incdirs and defines to prepare_session, or open an exported maps_path.",
      ...report,
    };
  if (maps) {
    const instances = Object.keys(maps.instance_tree);
    const roots = maps.roots ?? instances.filter((name) => !name.includes("."));
    const modules = Object.values(maps.modules);
    const skipped =
      maps.skipped_members_total ??
      maps.skipped_members ??
      modules.reduce((count, mod) => count + (mod.skipped_members ?? 0), 0);
    const summary = maps.diagnostics_summary;
    const diagnostics = maps.diagnostics ?? 0;
    const errors =
      summary?.errors ??
      maps.diagnostic_errors ??
      maps.parse_errors?.length ??
      0;
    const lints = summary?.lints ?? maps.diagnostic_lints ?? 0;
    const partial = Boolean(maps.partial || dropped);
    const reasons = [];
    if (errors)
      reasons.push(
        `${errors} elaboration error(s). Some connectivity/trace paths may be incomplete`,
      );
    else if (maps.partial) reasons.push("no top instance elaborated");
    if (dropped)
      reasons.push(
        `${dropped} filelist entries could not be resolved. Check the missing sources before interpreting driver or load results.`,
      );
    const codes = (list: Record<string, number>) =>
      Object.fromEntries(Object.entries(list).slice(0, 6));
    const auto = maps.auto_resolved;
    const library = maps.library;
    const size = (await stat(manifest.inputs.maps!)).size;
    return {
      ...report,
      available: true,
      trust: reasons.length ? "partial" : "full",
      partial,
      status: reasons.length || skipped ? "ok_with_warnings" : "ok",
      modules: modules.length,
      instances: instances.length,
      source_files: maps.sourceFiles.length,
      diagnostics,
      diagnostic_errors: errors,
      diagnostic_warnings:
        maps.diagnostic_warnings ?? Math.max(0, diagnostics - errors - lints),
      diagnostic_lints: lints,
      skipped_members: skipped,
      note: reasons.join(". ") || "clean elaboration",
      ...(summary?.actionable_hints?.length && {
        actionable_hints: summary.actionable_hints,
      }),
      ...(summary?.by_code &&
        Object.keys(summary.by_code).length && {
          top_diagnostic_codes: codes(summary.by_code),
        }),
      ...(summary?.error_by_code &&
        Object.keys(summary.error_by_code).length && {
          error_codes: codes(summary.error_by_code),
        }),
      ...(summary?.lint_by_code &&
        Object.keys(summary.lint_by_code).length && {
          lint_codes: codes(summary.lint_by_code),
        }),
      ...((auto?.added_files?.length ||
        auto?.added_incdirs?.length ||
        auto?.rounds ||
        auto?.uvm_incdirs?.length) && { auto_resolved: auto }),
      ...(library &&
        Object.keys(library).length && {
          library: {
            dirs: library.dirs?.length ?? 0,
            exts: library.exts ?? [],
            resolved_modules: library.files?.length ?? 0,
            unresolved: library.unresolved?.slice(0, 20) ?? [],
          },
        }),
      ...(maps.failed_tops?.length && { failed_tops: maps.failed_tops }),
      ...(maps.top_note && { top_note: maps.top_note }),
      maps_mb: Number((size / 1e6).toFixed(1)),
      roots: roots.length,
      ...(roots.length === 1 && { hierarchy: "tree", root: roots[0] }),
      ...(roots.length > 1 && {
        hierarchy: "forest",
        root_samples: roots.slice(0, 10),
        hierarchy_hint: `Found ${roots.length} uninstantiated modules. Pass top=<module> for one tree.`,
      }),
    };
  }
  const count = async (name: string) =>
    (
      (await call(
        name,
        {
          sessionId: design!.sessionId,
          limit: 1,
          ...(name === "wave_static_instances" && {
            depth: 128,
            modulesOnly: true,
          }),
        },
        signal,
      )) as { total: number }
    ).total;
  return {
    ...report,
    available: true,
    status: dropped ? "ok_with_warnings" : "ok",
    trust: dropped ? "partial" : "full",
    partial: !!dropped,
    source_files: manifest.inputs.files.length,
    modules: await count("wave_static_modules"),
    instances: await count("wave_static_instances"),
    provider: "verilator-vide",
    roots: 1,
    hierarchy: "tree",
    root: design!.top,
    limitations: design!.limitations,
  };
}

export function createResourcePool(
  host: SessionHost & { traceHost: TraceHost },
) {
  const analysis = createWaveAnalysis<HeadlessWaveView>(
    host.traceHost,
    () => undefined,
    () => undefined,
    (_label, _filename, run) => run(),
  );
  const staticCall = analysis.tools(host.workspace, () => undefined);
  const designs = new Map<string, { design: StaticDesign; refs: number }>();
  const resources = new Map<string, Resource>();

  async function useDesign(manifest: SessionManifest, operation: AbortSignal) {
    const { rtl, steps } = manifest;
    const key = manifest.compilationVersion;
    let shared = designs.get(key);
    const start = performance.now();
    const reused = !!shared;
    if (!shared) {
      const design = (await staticCall(
        "wave_static_open",
        {
          ...(rtl.filelist_path && {
            filelist: rtl.filelist_path,
            generateDesign: true,
          }),
          ...(rtl.filelist.length && { sources: rtl.filelist }),
          ...(rtl.top && { top: rtl.top }),
          includeDirs: rtl.incdirs,
          defines: rtl.defines,
        },
        operation,
      )) as StaticDesign;
      shared = { design, refs: 0 };
      designs.set(key, shared);
    }
    shared.refs++;
    steps.push({
      step: "build_netlist",
      ok: true,
      reused,
      elapsed_sec: (performance.now() - start) / 1000,
      provider: "verilator-vide",
      incdirs: rtl.incdirs.length,
      defines: rtl.defines.length,
    });
    return shared.design;
  }

  async function releaseDesign(key: string) {
    const shared = designs.get(key);
    if (!shared || --shared.refs > 0) return;
    designs.delete(key);
    await staticCall(
      "wave_static_close",
      { sessionId: shared.design.sessionId },
      new AbortController().signal,
    );
  }

  async function load(manifest: SessionManifest, operation: AbortSignal) {
    const { inputs, dataset } = manifest;
    let view: HeadlessWaveView | undefined;
    let maps: McpMaps | undefined;
    let design: StaticDesign | undefined;
    const warnings = [...manifest.warnings];
    if (manifest.filelistReport.dropped_entries) {
      const report = manifest.filelistReport;
      const names = Array.isArray(report.undefined_env_vars)
        ? report.undefined_env_vars.map((name) => `$${name}`)
        : [];
      warnings.push(
        `filelist: ${report.dropped_entries} of ${report.declared_entries ?? "?"} entries were not resolved` +
          (names.length
            ? `. Undefined environment variables: ${names.join(", ")}`
            : ""),
      );
    }
    const backend = inputs.fst ? host.createBackend(inputs.fst) : undefined;
    const abort = () => backend?.dispose();
    async function dispose() {
      if (view) {
        view.disposed = true;
        analysis.dropTraceProject(view);
        view.kdb?.dispose();
      }
      backend?.dispose();
      if (design) await releaseDesign(manifest.compilationVersion);
    }
    operation.addEventListener("abort", abort, { once: true });
    try {
      operation.throwIfAborted();
      if (backend && inputs.fst) {
        const meta = await backend.request("open", { path: inputs.fst });
        view = new HeadlessWaveView(backend, meta, inputs.fst);
        if (meta.warnings) warnings.push(...meta.warnings);
      }
      if (inputs.maps) {
        try {
          maps = await readMcpMaps(
            inputs.maps,
            inputs.files,
            inputs.scopeMap,
            operation,
          );
        } catch (error) {
          if (!view && !inputs.files.length) throw error;
          warnings.push(String(error));
        }
      }
      if (!maps && inputs.files.length) {
        try {
          design = await useDesign(manifest, operation);
          if (view)
            view.kdb = await VerilatorDesign.open(
              design.designJson,
              view.meta.signals,
              [host.workspace, path.dirname(manifest.filename)],
            );
        } catch (error) {
          operation.throwIfAborted();
          if (!view) throw error;
          if (design) {
            await releaseDesign(manifest.compilationVersion);
            design = undefined;
          }
          warnings.push(String(error));
          manifest.steps.push({
            step: "build_netlist",
            ok: false,
            error: String(error),
          });
        }
      }
      operation.throwIfAborted();
      const call = analysis.tools(host.workspace, () => view);
      const hierarchy = await createMcpHierarchy(
        view,
        {
          maps,
          scopeMap: inputs.scopeMap,
          files: inputs.files,
          staticId: design?.sessionId,
          call,
        },
        operation,
      );
      const health = await netlistHealth(
        manifest,
        maps,
        design,
        call,
        operation,
      );
      const summary = {
        top: inputs.top || maps?.top || design?.top || "",
        mode: view ? "full" : "static",
        fst_path: inputs.fst ?? null,
        netlist_available: health.available,
        netlist_health: health,
        verible_available: false,
        warnings,
        ...(view && {
          timescale_exp: scaleExponent(view.meta.scale),
          start_time: wireTick(view.meta.start),
          end_time: wireTick(view.meta.end),
        }),
        ...(!view && {
          num_modules: health.modules,
          num_instances: health.instances,
          available_tools: [
            "signal_connectivity",
            "signal_drivers",
            "signal_loads",
            "signal_fanin",
            "driver_contributors",
            "list_modules",
            "find_instances",
            "files",
            "scope_info",
            "signal_info",
          ],
          unavailable_tools_hint:
            "Use prepare_session with a waveform for values, timing and dynamic trace queries.",
        }),
        ...hierarchy.summary,
      };
      const trace: Omit<McpTraceContext, "drivers"> = {
        call,
        waveform: inputs.fst,
        source: view && {
          backend: view.backend,
          meta: view.meta,
          includeInitial: true,
        },
        maps,
        staticId: design?.sessionId,
        filelist: design?.videManifest ? undefined : design?.filelist,
        videManifest: design?.videManifest,
        scale: view?.meta.scale,
        start: view?.meta.start,
      };
      operation.throwIfAborted();
      await manifest.checkInputs();
      return {
        key: manifest.resourceKey,
        dataset,
        summary,
        hierarchy,
        trace,
        cacheStatus: manifest.cacheStatus,
        dispose,
        refs: 0,
      };
    } catch (error) {
      await dispose();
      throw error;
    } finally {
      operation.removeEventListener("abort", abort);
    }
  }
  type Resource = Awaited<ReturnType<typeof load>>;
  return {
    async acquire(manifest: SessionManifest, signal: AbortSignal) {
      const key = manifest.resourceKey;
      const cached = resources.get(key);
      const resource = cached ?? (await load(manifest, signal));
      if (!cached) resources.set(key, resource);
      resource.refs++;
      return { resource, shared: !!cached };
    },
    async release(resource: Resource) {
      if (--resource.refs !== 0) return;
      resources.delete(resource.key);
      await resource.dispose();
    },
    get size() {
      return resources.size;
    },
    async dispose() {
      await Promise.allSettled(
        [...resources.values()].map((resource) => resource.dispose()),
      );
      resources.clear();
      analysis.dispose();
    },
  };
}
export type McpResource = Awaited<
  ReturnType<ReturnType<typeof createResourcePool>["acquire"]>
>["resource"];
