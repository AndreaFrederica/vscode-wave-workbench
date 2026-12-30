// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { tool } from "./mcp-stdio";
import { findSignal } from "./signal-lookup";
import { key } from "./shared/signals";
import { waveTick } from "./shared/wave-tick";
import {
  managedSignalPath,
  type ManagedSignal,
  type ManagedWavePatch,
} from "./shared/managed-wave-view";
import type { Marker, Radix, Signal, WaveState } from "./shared/protocol";
import type { editWaveView } from "./wave-view-tools";
import { femtosecondsPerTick } from "./wave-time";
import {
  createManagedBrowser,
  type ManagedBrowserLink,
} from "./wave-managed-browser";

import { isWaveform } from "./backend-selection";
import {
  colors,
  ids,
  units,
  managedFragment,
  managedOpenArgs,
  validateManagedTool,
  pointTime,
  nearestTick,
  ManagedViewInputError,
  initialViewerActual,
  viewerActualPatch,
  type Desired,
  type Point,
  type ManagedWaveAnnotation,
} from "./wave-managed-protocol";
export type { ManagedWaveAnnotation } from "./wave-managed-protocol";

const formats: Record<string, Radix> = {
  hex: "hex",
  bin: "bin",
  dec: "unsigned",
  signed: "signed",
  oct: "oct",
};
const string = { type: "string" };
const time = {
  anyOf: [string, { type: "integer", minimum: 0 }],
};
const unit = { ...string, enum: units };
const point = {
  type: "object",
  properties: { time, unit },
  required: ["time"],
};
const color = { ...string, enum: Object.keys(colors) };
const source = { ...string, enum: ids };
const properties = {
  signals: {
    type: "array",
    maxItems: 256,
    items: {
      type: "object",
      required: ["path"],
      properties: {
        path: string,
        color,
        group: string,
        format: { ...string, enum: [...Object.keys(formats), "ascii"] },
        source,
      },
    },
  },
  cursor: point,
  viewport: {
    type: "object",
    properties: { from: time, to: time, unit },
    required: ["from", "to"],
  },
  markers: {
    type: "array",
    maxItems: 128,
    items: {
      ...point,
      properties: { ...point.properties, label: string, color },
    },
  },
  annotation: {
    type: "object",
    required: ["markdown"],
    properties: {
      markdown: string,
      id: string,
      timestamp: string,
      confidence: { ...string, enum: ["high", "medium", "low"] },
      evidence: { type: "array", maxItems: 32, items: string },
    },
  },
};
const view_id = {
  ...string,
  description: "Identifier returned by open_wave_view.",
};
export const managedViewTools = [
  tool(
    "open_wave_view",
    "Open one waveform or a pair as a managed view group.",
    {
      fst_paths: {
        type: "array",
        minItems: 1,
        maxItems: 2,
        items: string,
        description:
          "Waveform paths. Supports all formats handled by Wave Workbench.",
      },
      ...properties,
      diff: {
        type: "object",
        properties: {
          source_a: source,
          source_b: source,
          first_divergence: {
            ...point,
            properties: { ...point.properties, time_units: time },
          },
        },
      },
      labels: {
        type: "array",
        maxItems: 2,
        items: { ...string, minLength: 0 },
      },
    },
    ["fst_paths"],
  ),
  tool(
    "update_wave_view",
    "Update managed waveform rows, physical time window, cursor, and markers. Append an analysis annotation.",
    { view_id, ...properties },
    ["view_id"],
  ),
  tool(
    "get_view_state",
    "Read the current state and most recent requested update of a managed view.",
    { view_id },
    ["view_id"],
  ),
  tool(
    "list_wave_views",
    "List waveform view groups in this Workbench session.",
    {},
    [],
  ),
  tool(
    "close_wave_view",
    "Close one view group or all managed view groups in this Workbench session.",
    {
      view_id,
      all_views: { type: "boolean", default: false },
    },
    [],
  ),
];

export type ManagedWavePane = Parameters<typeof editWaveView>[0] & {
  waveform: string;
  close?(): void | Promise<void>;
  canClose?(): boolean;
  isOpen?(): boolean;
  snapshot?(): WaveState | undefined;
};
interface Hooks {
  open(
    path: string,
    index: number,
    signal: AbortSignal,
  ): Promise<ManagedWavePane>;
  annotate?(
    id: string,
    title: string,
    annotations: ManagedWaveAnnotation[],
  ): void | Promise<void>;
}
type PaneSnapshot = Omit<WaveState, "chosen"> & { chosen: Signal[] };
interface PaneRecord {
  view: ManagedWavePane;
  label: string;
  markers: Marker[];
  revision: number;
  snapshot?: WaveState;
}
interface Group {
  id: string;
  created: number;
  revision: number;
  panes: PaneRecord[];
  warnings: string[];
  browser?: ManagedBrowserLink;
  desired: Desired;
  annotations: ManagedWaveAnnotation[];
  annotationSequence: number;
  browserActual: ReturnType<typeof initialViewerActual>;
}

function markersFor(desired: Desired) {
  const markers = [...(desired.markers ?? [])];
  const point = desired.diff?.first_divergence;
  if (
    point &&
    !markers.some(
      (marker) =>
        marker.label === "first divergence" &&
        marker.color === "red" &&
        pointTime(marker) === pointTime(point),
    )
  )
    markers.push({ ...point, label: "first divergence", color: "red" });
  return markers;
}

async function prepare(
  group: Group,
  pane: PaneRecord,
  index: number,
  fragment: Desired,
  signal: AbortSignal,
) {
  const { view } = pane;
  const patch: ManagedWavePatch = { owner: group.id };
  const warnings: string[] = [];
  const prefix = `${pane.label}: `;
  const physical = () => {
    if (view.meta.axis && view.meta.axis !== "time")
      throw Error("Physical view times require a time-axis waveform.");
    return femtosecondsPerTick(view.meta.scale);
  };
  const tick = (point: Point, category: string) => {
    const value = nearestTick(pointTime(point), physical());
    if (value < BigInt(view.meta.start) || value > BigInt(view.meta.end)) {
      warnings.push(prefix + category + " falls outside the waveform.");
      return undefined;
    }
    return waveTick(value);
  };
  if (fragment.signals !== undefined) {
    const resolved = new Map<string, ManagedSignal>();
    for (const request of fragment.signals) {
      signal.throwIfAborted();
      if (request.source && request.source !== ids[index]) continue;
      let row: Signal;
      try {
        row = await findSignal(view.backend, request.path, ".");
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.startsWith("Dumped signal not found:")
        )
          throw error;
        warnings.push(prefix + error.message);
        continue;
      }
      if (!row.supported) {
        warnings.push(prefix + "Unsupported signal: " + request.path);
        continue;
      }
      if (request.format === "ascii")
        warnings.push(
          prefix +
            "ASCII for " +
            request.path +
            " is displayed in the browser view.",
        );
      const identity = key(row);
      resolved.set(identity, {
        ...row,
        managedPath: request.path,
        rowId: group.id + ":" + Buffer.from(identity).toString("base64url"),
        group: request.group,
        highlight: request.color && colors[request.color],
        displayRadix: request.format ? formats[request.format] : undefined,
        ...(request.format === "ascii" && { browserFormat: "ascii" }),
      });
    }
    patch.rows = [...resolved.values()];
  }
  if (fragment.cursor) patch.cursor = tick(fragment.cursor, "Cursor");
  if (fragment.viewport) {
    const { from, to, unit } = fragment.viewport;
    const scale = physical();
    const lower = BigInt(view.meta.start);
    const upper = BigInt(view.meta.end);
    const start = nearestTick(pointTime({ time: from, unit }), scale);
    const end = nearestTick(pointTime({ time: to, unit }), scale);
    const first = start < lower ? lower : start;
    const last = end > upper ? upper : end;
    if (first < last) {
      patch.window = { start: waveTick(first), end: waveTick(last) };
      if (start !== first || end !== last)
        warnings.push(
          prefix + "The viewport was limited to the recorded time range.",
        );
    } else
      warnings.push(
        prefix + "The viewport has no span on the recorded time axis.",
      );
  }
  if (fragment.markers !== undefined || fragment.diff !== undefined) {
    patch.previousMarkers = pane.markers;
    patch.markers = markersFor({ ...group.desired, ...fragment }).flatMap(
      (marker, index) => {
        const name = marker.label?.trim() ?? `Marker ${index + 1}`;
        const time = tick(marker, name);
        return time === undefined
          ? []
          : [
              {
                name,
                time,
                ...(marker.color && { color: colors[marker.color] }),
              },
            ];
      },
    );
  }
  return { patch, warnings };
}

export function createManagedWaveViews(hooks: Hooks) {
  const views = new Map<string, Group>();
  const leases = new Map<
    ManagedWavePane["backend"],
    { uses: number; close?: ManagedWavePane["close"] }
  >();
  const maxRaw = process.env.WAVE_MCP_MAX_VIEWS?.trim();
  const configuredMaxViews =
    maxRaw && /^-?\d+$/.test(maxRaw) ? Number(maxRaw) : 8;
  const maxViews = Number.isSafeInteger(configuredMaxViews)
    ? configuredMaxViews
    : 8;
  const browser = createManagedBrowser();
  let serial: Promise<unknown> = Promise.resolve();
  let stopped = false;

  function enqueue<T>(action: () => Promise<T>) {
    const scheduled = serial.then(action);
    serial = scheduled.catch(() => {});
    return scheduled;
  }

  function isOpen(pane: PaneRecord) {
    return pane.view.isOpen?.() ?? !pane.view.backend.closed;
  }

  function summary(group: Group) {
    const paths = group.panes.map((pane) => pane.view.waveform);
    const alive = group.panes.every(isOpen);
    return {
      view_id: group.id,
      title: group.panes.map((pane) => pane.label).join(" ↔ "),
      fst_paths: paths,
      renderer: "wave-workbench",
      native_hint: `In VS Code, choose Open With… > Wave Workbench for ${paths.join(" and ")}`,
      labels: group.panes.map((pane) => pane.label),
      revision: group.revision,
      created_at: group.created / 1000,
      owner: "local",
      ...group.browser,
      mode: group.panes.length === 1 ? "single" : "comparison",
      alive,
      surver_alive: alive,
    };
  }

  function protocolSnapshot(group: Group) {
    const { signals, cursor, viewport, diff } = group.desired;
    return {
      version: 1,
      revision: group.revision,
      renderer: "wave-workbench",
      desired: {
        waveform: {
          sources: group.panes.map((pane, index) => {
            const end = BigInt(pane.view.meta.end);
            return {
              id: ids[index],
              path: pane.view.waveform,
              label: pane.label,
              end_time:
                end > BigInt(Number.MAX_SAFE_INTEGER)
                  ? String(end)
                  : Number(end),
            };
          }),
        },
        signals: signals ?? [],
        cursor: cursor ?? null,
        viewport: viewport ?? null,
        markers: markersFor(group.desired),
        diff: diff ?? null,
        annotations: group.annotations,
        startup_commands_cache: [],
      },
      actual: group.browserActual,
      warnings: group.warnings,
    };
  }

  async function update(
    group: Group,
    args: Record<string, unknown>,
    signal: AbortSignal,
    fromHttp = false,
  ) {
    const { fragment, annotations } = managedFragment(
      args,
      group.panes.length,
      fromHttp,
    );
    const staged = await Promise.all(
      group.panes.map((pane, index) =>
        isOpen(pane)
          ? prepare(group, pane, index, fragment, signal)
          : undefined,
      ),
    );
    signal.throwIfAborted();
    const revision = group.revision + 1;
    const warnings: string[] = [];
    const applied: {
      pane: PaneRecord;
      patch: ManagedWavePatch;
      before: PaneSnapshot;
      markers: Marker[];
    }[] = [];
    const successful: PaneRecord[] = [];
    try {
      for (const [index, pane] of group.panes.entries()) {
        const plan = staged[index];
        if (!plan || !isOpen(pane)) {
          warnings.push(`${pane.label}: waveform is closed.`);
          continue;
        }
        warnings.push(...plan.warnings);
        try {
          signal.throwIfAborted();
          if (Object.keys(plan.patch).length !== 1) {
            const before = (await pane.view.ui("snapshot")) as PaneSnapshot;
            signal.throwIfAborted();
            const result = (await pane.view.ui("managedView", plan.patch)) as {
              markers: Marker[];
              omitted: number;
            };
            applied.push({
              pane,
              patch: plan.patch,
              before,
              markers: result.markers,
            });
            if (result.omitted)
              warnings.push(
                `${pane.label}: ${result.omitted} markers exceeded the waveform limit.`,
              );
          }
          successful.push(pane);
        } catch (error) {
          signal.throwIfAborted();
          warnings.push(
            `${pane.label}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      signal.throwIfAborted();
    } catch (error) {
      // Keep a cancelled request from leaving half of a comparison applied.
      await Promise.allSettled(
        applied.map(async ({ pane, patch, before, markers }) => {
          if (!isOpen(pane)) return;
          const rollback: ManagedWavePatch = { owner: group.id };
          if (patch.rows)
            rollback.rows = before.chosen.filter((row) =>
              row.rowId?.startsWith(group.id + ":"),
            );
          if (patch.markers) {
            rollback.markers = pane.markers;
            rollback.previousMarkers = markers;
          }
          if (patch.cursor !== undefined || patch.window) {
            const current = (await pane.view.ui("snapshot")) as PaneSnapshot;
            if (
              patch.cursor !== undefined &&
              String(current.cursorA) === String(patch.cursor)
            )
              rollback.cursor = before.cursorA;
            if (
              patch.window &&
              String(current.start) === String(patch.window.start) &&
              String(current.end) === String(patch.window.end)
            )
              rollback.window = { start: before.start, end: before.end };
          }
          await pane.view.ui("managedView", rollback);
        }),
      );
      throw error;
    }
    for (const pane of successful) pane.revision = revision;
    for (const { pane, patch, markers } of applied)
      if (patch.markers) pane.markers = markers;
    group.revision = revision;
    group.desired = { ...group.desired, ...fragment };
    for (const pane of successful) {
      if (pane.view.snapshot?.() !== undefined) continue;
      try {
        pane.snapshot = (await pane.view.ui("snapshot")) as WaveState;
      } catch {
        // An independently closed pane will report unavailable to its browser tab.
      }
    }
    if (annotations.length) {
      const known = new Set(group.annotations.map((item) => item.id));
      const appended: ManagedWaveAnnotation[] = [];
      for (const annotation of annotations) {
        let id = annotation.id;
        if (!id) {
          do {
            id = `a${++group.annotationSequence}`;
          } while (known.has(id));
        }
        if (known.has(id)) continue;
        if (group.annotations.length + appended.length >= 512) {
          warnings.push(
            "The view annotation limit of 512 entries was reached.",
          );
          break;
        }
        known.add(id);
        appended.push({
          ...annotation,
          id,
          timestamp: annotation.timestamp ?? new Date().toISOString(),
        });
      }
      group.annotations.push(...appended);
      try {
        if (appended.length && hooks.annotate)
          await hooks.annotate(group.id, summary(group).title, [
            ...group.annotations,
          ]);
      } catch (error) {
        warnings.push("Annotation display: " + String(error));
      }
    }
    group.warnings = warnings;
    browser.notify(group.id);
    return { available: true, ...summary(group), warnings };
  }

  function retain(view: ManagedWavePane) {
    const backend = view.backend;
    const lease = leases.get(backend) ?? {
      uses: 0,
      close: view.close?.bind(view),
    };
    lease.uses++;
    leases.set(backend, lease);
  }

  async function close(group: Group) {
    views.delete(group.id);
    browser.unpublish(group.id);
    const warnings: string[] = [];
    let stopped = false;
    for (const pane of [...group.panes].reverse()) {
      const lease = leases.get(pane.view.backend);
      if (!lease) continue;
      const release = --lease.uses === 0;
      if (release) leases.delete(pane.view.backend);
      if (!isOpen(pane)) continue;
      try {
        if (release && lease.close && pane.view.canClose?.() !== false) {
          await lease.close();
          stopped = true;
        } else {
          await pane.view.ui("managedView", {
            owner: group.id,
            rows: [],
            markers: [],
            previousMarkers: pane.markers,
          } satisfies ManagedWavePatch);
        }
      } catch (error) {
        warnings.push(
          `${pane.label}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { warnings, stopped };
  }

  async function read(group: Group) {
    const panes = await Promise.all(
      group.panes.map(async (pane, index) => {
        const common = {
          id: ids[index],
          path: pane.view.waveform,
          label: pane.label,
          scale: pane.view.meta.scale,
          applied_revision: pane.revision,
        };
        if (!isOpen(pane))
          return {
            ...common,
            page_ready: false,
            page_error: "Waveform is closed.",
          };
        try {
          const state = (await pane.view.ui("snapshot")) as PaneSnapshot;
          const signals = state.chosen
            .filter((row) => row.rowId?.startsWith(group.id + ":"))
            .map((row) => ({
              path: managedSignalPath(row),
              group: row.group,
              color: row.highlight,
              format: row.displayRadix,
            }));
          const markers = state.markers.filter((marker) =>
            pane.markers.some((owned) => owned.name === marker.name),
          );
          return {
            ...common,
            page_ready: true,
            page_error: null,
            signals,
            markers,
            cursor: { time: String(state.cursorA), unit: "tick" },
            viewport: {
              from: String(state.start),
              to: String(state.end),
              unit: "tick",
            },
          };
        } catch (error) {
          return { ...common, page_ready: false, page_error: String(error) };
        }
      }),
    );
    return {
      available: true,
      ...summary(group),
      desired_summary: {
        signals: group.desired.signals?.map((row) => row.path) ?? [],
        cursor: group.desired.cursor ?? null,
        viewport: group.desired.viewport ?? null,
        markers: markersFor(group.desired).length,
        annotations: group.annotations.length,
      },
      actual: {
        ...initialViewerActual(),
        page_ready: panes.every((pane) => pane.page_ready),
        page_error: panes.find((pane) => pane.page_error)?.page_error ?? null,
        applied_revision: Math.min(
          ...panes.map((pane) => pane.applied_revision),
        ),
        ...(group.browserActual.updated_at ? group.browserActual : {}),
        panes,
      },
      annotations: group.annotations,
      warnings: group.warnings,
    };
  }

  async function invoke(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ) {
    if (stopped) throw Error("Managed waveform views are closed.");
    signal.throwIfAborted();
    if (name === "open_wave_view") {
      const { paths, labels } = managedOpenArgs(args);
      managedFragment(args, paths.length);
      const unsupported = paths.find((path) => !isWaveform(path));
      if (unsupported)
        return {
          status: "error",
          error_type: "unsupported_format",
          error: `Unsupported waveform format: ${unsupported}`,
        };
      const group: Group = {
        id: randomUUID(),
        created: Date.now(),
        revision: 0,
        panes: [],
        desired: {},
        annotations: [],
        annotationSequence: 0,
        browserActual: initialViewerActual(),
        warnings: [],
      };
      let openingPath: string | undefined;
      try {
        for (const [index, path] of paths.entries()) {
          openingPath = path;

          const view = await hooks.open(path, index, signal);
          if (group.panes.some((pane) => pane.view.backend === view.backend))
            throw new ManagedViewInputError(
              "fst_paths",
              "A comparison view requires two distinct waveform panes.",
            );
          retain(view);
          group.panes.push({
            view,
            label: labels?.[index] || basename(view.waveform),
            markers: [],
            revision: 0,
          });
          signal.throwIfAborted();
        }
        openingPath = undefined;
        group.browser = await browser.publish(
          group.id,
          () => ({
            title: group.panes.map((pane) => pane.label).join(" ↔ "),
            revision: group.revision,
            annotations: group.annotations,
            managedOnly: group.desired.signals !== undefined,
            panes: group.panes.map((pane) => ({
              label: pane.label,
              alive: isOpen(pane),
              backend: pane.view.backend,
              meta: pane.view.meta,
              state: pane.view.snapshot?.() ?? pane.snapshot,
            })),
          }),
          {
            state: () => protocolSnapshot(group),
            update: (body, operation) =>
              enqueue(async () => {
                operation.throwIfAborted();
                if (!views.has(group.id))
                  throw Error("This waveform view is closed.");
                const result = await update(group, body, operation, true);
                return result.revision;
              }),
            actual: (body) => {
              const actual = viewerActualPatch(body, group.revision);
              if (
                actual.applied_revision !== undefined &&
                actual.applied_revision < group.browserActual.applied_revision
              )
                return;
              group.browserActual = { ...group.browserActual, ...actual };
            },
          },
        );
        const result = await update(group, args, signal);
        views.set(group.id, group);
        const oldest =
          maxViews > 0 && views.size > maxViews
            ? views.values().next().value
            : undefined;
        if (!oldest) return result;
        return {
          ...result,
          evicted_view_id: oldest.id,
          warnings: [...result.warnings, ...(await close(oldest)).warnings],
        };
      } catch (error) {
        await close(group);
        signal.throwIfAborted();
        if (error instanceof ManagedViewInputError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (openingPath) {
          const missing =
            /ENOENT|not found|Expected an accessible|missing waveform/i.test(
              message,
            );
          return {
            status: "error",
            error_type: missing ? "file_not_found" : "surver_error",
            error: message,
            ...(missing
              ? { hint: "Check the waveform path." }
              : { available: false }),
          };
        }
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
          return {
            status: "error",
            error_type: "viewer_unavailable",
            available: false,
            error: "Wave Workbench browser resources are unavailable.",
          };
        throw error;
      }
    }
    if (name === "list_wave_views")
      return {
        available: true,
        count: views.size,
        max_views: maxViews,
        views: [...views.values()].reverse().map(summary),
      };
    if (name === "close_wave_view" && args.all_views === true) {
      const groups = [...views.values()];
      const warnings: string[] = [];
      for (const group of groups)
        warnings.push(...(await close(group)).warnings);
      return {
        available: true,
        closed: groups.map((group) => group.id),
        count: groups.length,
        remaining: views.size,
        warnings,
      };
    }
    const group = views.get(String(args.view_id));
    if (!group)
      return {
        status: "error",
        error_type: "unknown_view",
        error: `Unknown view_id ${args.view_id}.`,
        known_views: [...views.keys()],
      };
    if (name === "get_view_state") return read(group);
    if (name === "update_wave_view") return update(group, args, signal);
    if (name === "close_wave_view") {
      const result = await close(group);
      return {
        available: true,
        closed: group.id,
        remaining: views.size,
        surver_stopped: result.stopped,
        warnings: result.warnings,
      };
    }
    throw Error("Unknown managed waveform tool: " + name);
  }

  return {
    call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
      return enqueue(async () => {
        signal.throwIfAborted();
        try {
          validateManagedTool(name, args);
          return await invoke(name, args, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof ManagedViewInputError) return error.reply();
          return {
            status: "error",
            error_type: "internal_error",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      });
    },
    dispose() {
      stopped = true;
      return enqueue(async () => {
        for (const group of [...views.values()]) await close(group);
      });
    },
  };
}
