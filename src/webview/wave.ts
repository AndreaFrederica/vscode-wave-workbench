// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isAxiDecoder } from "../shared/axi-decoder";
import { localize } from "../shared/localization";
import { managedWaveMarkers, managedWaveRows, type ManagedWavePatch } from "../shared/managed-wave-view";
import { getElement as $ } from "./dom";
import { protocolWorkspace, type ProtocolLayout } from "./protocol-workspace";
import { transactionView } from "./transaction-view";
import { renderClipImage } from "./clip-image";
import { measurementPanel } from "./measurements";
import { amplitudeCursors } from "./amplitude-cursors";
import type { Measurement } from "../shared/measurements";
import { interpolateReal, realLabel } from "../shared/analog";
import {
  drawAnalog,
  drawAnalogOverview,
  drawAnalogOverviewSamples,
  overviewRange,
  type AnalogRange,
} from "./analog-render";
import {
  validDecoderInstances,
  type DecoderInstance,
  type DecodeResult,
} from "../decoder-runtime/types";
import { drawBusLabel } from "./bus-label";
import { frequencyLabel, scaleHertz, scaleSeconds } from "../shared/time";
import { cursorRange, displayToWaveTick, displayWaveTick, parseWaveTick, waveTick, type WaveTick } from "../shared/wave-tick";
import { mergeUvmSequenceTracks, readUvmSequenceTracks, uvmSequenceTrackKey, type UvmSequenceTrack } from "../shared/uvm-sequence-track";
import { femtosecondsPerTick } from "../wave-time";
import { showUvmSequenceTracks } from "./uvm-sequence-tracks";
import { renderTags } from "./tags";
import {
  isTagColor,
  normalizeTagColors,
  tagStyle,
  type TagColors,
} from "../shared/tags";
import {
  decodeUart,
  uartBitTicks,
  type UartFrame,
  type UartOptions,
} from "../shared/uart";
import * as WaveSignal from "../shared/signals";
import type { SignalTraceMode, XTraceMode } from "../shared/protocol";
import {
  decodeWord,
  normalizeAnnotation,
  supportsProfile,
  validateProfile,
  uartFrameLabel,
  type DecoderCatalog,
  type DecoderGroup,
  type DecoderProfile,
  type Rule,
} from "../shared/decoders";
import {
  WAVE_ROW_HEIGHT,
  type Signal,
  type Metadata,
  type WaveState,
  type Block,
  type BusLabelMode,
  type Marker,
  type QueryResult,
  type OverviewBin,
} from "../shared/protocol";
/* global acquireVsCodeApi */
const vscode = acquireVsCodeApi<
  Partial<WaveState> & { toolbarRows?: 1 | 2; protocolLayout?: ProtocolLayout }
>();

const DEFAULT_ROW_HEIGHT = 32;
let colors: string[] = [],
  theme: Record<string, string> = {};
function readTheme() {
  const css = getComputedStyle(document.body),
    color = (name) => css.getPropertyValue(name).trim();
  colors = Array.from({ length: 5 }, (_, i) => color("--wave-" + i));
  theme = {
    background: color("--bg"),
    grid: color("--grid"),
    foreground: color("--muted"),
    error: color("--error"),
    warning: color("--warning"),
    cursorA: color("--cursor-a"),
    cursorB: color("--cursor-b"),
  };
}
readTheme();
interface WaveRead {
  start: number;
  end: number;
  block: Block;
}

let meta: Metadata & { live?: boolean; liveSignalList?: boolean },
  chosen: Signal[] = [],
  data: Record<string, WaveRead> = {},
  active = 0,
  start = 0,
  end = 1,
  plotOrigin = 0n,
  windowStart = 0n,
  windowEnd = 1n,
  cursorA: WaveTick = 0,
  cursorB: WaveTick | null = null,
  radix: import("../shared/protocol").Radix = "hex",
  markers: Marker[] = [],
  displayScale = null,
  displayFactor = 1;
let generation = 0,
  inflight: {
    request: number;
    start: number;
    end: number;
    refill: boolean;
  } | null = null,
  neededIds: string[] = [],
  prefetchIds: string[] = [],
  retainedIds = new Set<string>(),
  dragIndex = null,
  pan = null,
  searchRequest = 0,
  searchTimer;
let prefetchTime = false;
let panDirection = 0;
const saved = vscode.getState() || {};
let simulationBreakpoints: import("../shared/simulation-breakpoints").SimulationBreakpoint[] =
  saved.simulationBreakpoints || [];
let toolbarRows: 1 | 2 = saved.toolbarRows === 2 ? 2 : 1;
let decoderInstances = validDecoderInstances(saved.decoderInstances)
  ? saved.decoderInstances
  : [];
let uvmSequenceTracks = readUvmSequenceTracks(saved.uvmSequenceTracks);
let renderedUvmTracks: UvmSequenceTrack[] | undefined;
let renderedUvmWindow = "";
let selectedUvmExecution: { track: string; id: string } | undefined;
let decoderRequest = 0;
const measurements = measurementPanel(
  () => ({ meta, start: waveTick(windowStart), end: waveTick(windowEnd), cursorA, cursorB }),
  (message) => vscode.postMessage(message),
  action,
  () => chosen,
);
const amplitude = amplitudeCursors(
  () => chosen[active],
  draw,
  (message) => status(message, "warn"),
);
interface DecoderLane {
  filter?: string;
  cached?: {
    config: string;
    first: bigint;
    last: bigint;
    result: DecodeResult;
  };
  pending?: { config: string; first: bigint; last: bigint; exact: boolean };
  lane: HTMLElement;
  items: HTMLElement;
  status: HTMLElement;
  view: ReturnType<typeof transactionView>;
  key?: string;
  request?: number;
  timer?: ReturnType<typeof setTimeout>;
}
const protocols = protocolWorkspace(saved.protocolLayout, () => {
  if (meta) request();
});
let protocolReveal = 0;
const decoderLanes = new Map<string, DecoderLane>();

function cancelDecoder(id: string) {
  const lane = decoderLanes.get(id);
  if (!lane) return;
  clearTimeout(lane.timer);
  lane.request = undefined;
  lane.pending = undefined;
  vscode.postMessage({ type: "cancelWaveDecoder", instanceId: id });
}

function removeDecoderLane(id: string) {
  cancelDecoder(id);
  decoderLanes.get(id)?.view.dispose();
  decoderLanes.get(id)?.lane.remove();
  decoderLanes.delete(id);
}
function detachDecoder(id: string) {
  const rule = decoderInstances.find((i) => i.instanceId === id)?.signalRule;
  if (rule) {
    const s = chosen.find((s) => anchorSignal(s) === rule.signal);
    if (s) delete s.decoder;
  }
  removeDecoderLane(id);
  decoderInstances = decoderInstances.filter(
    (instance) => instance.instanceId !== id,
  );
  request();
  publishProjectState();
}

function mountDecoder(instance: DecoderInstance): DecoderLane {
  const id = instance.instanceId!;
  const lane = document.createElement("div");
  lane.className = "decoderTrack";
  const controls = document.createElement("div");
  controls.className = "decoderTrackControls";
  const label = document.createElement("strong");
  label.className = "decoderTrackName";
  label.textContent = instance.decoderId;
  const collapse = document.createElement("button");
  collapse.className = "protocolFold";
  collapse.setAttribute("aria-expanded", "true");
  collapse.title = localize("折叠事务轨道");
  collapse.setAttribute("aria-label", collapse.title);
  collapse.textContent = "▾";
  collapse.onclick = () => {
    const folded = lane.classList.toggle("folded");
    collapse.textContent = folded ? "▸" : "▾";
    collapse.setAttribute("aria-expanded", String(!folded));
    collapse.title = localize(folded ? "展开事务轨道" : "折叠事务轨道");
    collapse.setAttribute("aria-label", collapse.title);
    request();
  };
  const more = document.createElement("button"),
    menu = document.createElement("div");
  more.textContent = "⋯";
  more.title = localize("接口操作");
  more.setAttribute("aria-label", more.title);
  more.setAttribute("aria-expanded", "false");
  menu.popover = "auto";
  menu.className = "protocolActions";
  menu.id = "actions-" + id;
  more.popoverTargetElement = menu;
  menu.addEventListener("beforetoggle", (event: ToggleEvent) => {
    if (event.newState === "open") {
      const rect = more.getBoundingClientRect();
      menu.style.left =
        Math.max(4, Math.min(rect.left, window.innerWidth - 175)) + "px";
      menu.style.top =
        Math.max(4, Math.min(rect.bottom + 2, window.innerHeight - 185)) + "px";
    }
    more.setAttribute("aria-expanded", String(event.newState === "open"));
  });
  label.textContent = instance.signalRule
    ? instance.signalRule.profile.label + " · " + instance.bindings.data
    : instance.decoderId + " · " + id;
  label.title = label.textContent;
  controls.append(collapse, label, more, menu);
  for (const [title, action] of [
    [localize("事务列表"), () => view.toggle()],
    [localize("重载"), () => scheduleDecoder(id)],
    [
      localize("取消"),
      () => {
        cancelDecoder(id);
        decoderLanes.get(id)!.status.textContent = localize("已取消");
      },
    ],
    [
      localize("生成虚拟信号"),
      () => {
        const instance = decoderInstances.find(
          (item) => item.instanceId === id,
        );
        if (instance)
          vscode.postMessage({ type: "materializeDecoderSignal", instance });
      },
    ],
    [localize("移除"), () => detachDecoder(id)],
  ] as const) {
    const button = document.createElement("button");
    button.textContent = title;
    if (
      title === localize("生成虚拟信号") &&
      (isAxiDecoder(instance.decoderId) ||
        ["opentitan.tlul", "opentitan.tluh"].includes(instance.decoderId))
    )
      continue;
    button.onclick = () => {
      menu.hidePopover();
      action();
    };
    menu.append(button);
  }
  function layoutSelect(
    title: string,
    options: [string, string][] | (() => [string, string][]),
    change: (value: string) => void,
    current: () => string,
  ) {
    const label = document.createElement("label"),
      select = document.createElement("select");
    label.textContent = title;
    select.setAttribute("aria-label", title);
    menu.addEventListener("beforetoggle", (event: ToggleEvent) => {
      if (event.newState !== "open") return;
      select.replaceChildren();
      for (const [value, name] of typeof options === "function"
        ? options()
        : options)
        select.add(new Option(name, value));
      select.value = current();
    });
    select.onchange = () => {
      change(select.value);
      menu.hidePopover();
      request();
    };
    label.append(select);
    menu.append(label);
  }
  layoutSelect(
    localize("轨道位置"),
    () => [
      ["top", localize("顶部")],
      ...groupOrder.map(
        (g) =>
          [JSON.stringify(["group", g]), localize("组") + " · " + g] as [
            string,
            string,
          ],
      ),
      ...chosen.map(
        (s) =>
          [
            JSON.stringify(["signal", anchorSignal(s)]),
            s.scope + "." + WaveSignal.label(s),
          ] as [string, string],
      ),
    ],
    (value) => {
      if (value === "top") delete instance.anchor;
      else {
        const [kind, target] = JSON.parse(value);
        instance.anchor = { kind, target };
      }
    },
    () =>
      instance.anchor
        ? JSON.stringify([instance.anchor.kind, instance.anchor.target])
        : "top",
  );
  layoutSelect(
    localize("协议树位置"),
    [
      ["default", localize("跟随布局")],
      ["left", localize("左侧")],
      ["right", localize("右侧")],
      ["bottom", localize("底部")],
    ],
    (value) => {
      if (value === "default") delete instance.treeDock;
      else instance.treeDock = value as DecoderInstance["treeDock"];
      protocols.arrange();
    },
    () => instance.treeDock ?? "default",
  );
  const heightLabel = document.createElement("label"),
    heightInput = document.createElement("input");
  heightLabel.textContent = localize("解码行高（px）");
  heightInput.type = "number";
  heightInput.min = "24";
  heightInput.max = "320";
  heightInput.placeholder = "26";
  heightInput.value = instance.rowHeight?.toString() ?? "";
  heightInput.onchange = () => {
    if (heightInput.value && !heightInput.validity.valid) return;
    instance.rowHeight = heightInput.value
      ? normalizeRowHeight(heightInput.valueAsNumber)
      : undefined;
    view.viewport();
    request();
  };
  heightLabel.append(heightInput);
  menu.append(heightLabel);
  const plot = document.createElement("div");
  plot.className = "decoderTrackPlot";
  const items = document.createElement("div");
  items.className = "decoderTrackItems";
  const status = document.createElement("span");
  status.className = "decoderTrackStatus";
  status.setAttribute("role", "status");
  plot.append(items, status);
  lane.append(controls, plot);
  $("decoderTracks").append(lane);
  const view = transactionView(
    protocols,
    items,
    status,
    instance,
    () => [windowStart, windowEnd],
    timeLabel,
    (tick, channel) => {
      if (tick < BigInt(meta.start) || tick > BigInt(meta.end)) return;
      cursorA = waveTick(tick);
      const reveal = ++protocolReveal;
      if (tick < windowStart || tick > windowEnd) revealTick(tick);
      if (channel && instance.decoderId === "opentitan.tlul")
        vscode.postMessage({
          type: "revealTlulHandshake",
          instance,
          channel,
          reveal,
        });
      if (channel && isAxiDecoder(instance.decoderId))
        vscode.postMessage({
          type: "revealAxiHandshake",
          instance,
          channel,
          reveal,
        });
      if (
        !(
          isAxiDecoder(instance.decoderId) ||
          instance.decoderId === "opentitan.tlul"
        )
      ) {
        if (instance.signalRule) {
          const signal = chosen.find(
            (s) => anchorSignal(s) === instance.signalRule.signal,
          );
          if (signal)
            void uiAction("selectSignals", { signals: [signal], reveal: true });
        } else
          vscode.postMessage({
            type: "revealDecoderInputs",
            instance,
            reveal,
            channel,
          });
      }
      request();
    },
    setAbsoluteWindow,
    persist,
    (filter) => {
      const lane = decoderLanes.get(id);
      if (lane) {
        lane.filter = filter;
        scheduleDecoder(id);
      }
    },
    (key, start, end) => vscode.postMessage({ type: "protocolTransactionSelected", instanceId: id, key, start, end }),
  );
  const mounted = { lane, items, status, view };
  decoderLanes.set(id, mounted);
  return mounted;
}

function sliceDecoderWindow(
  result: DecodeResult,
  first: bigint,
  last: bigint,
): DecodeResult {
  return {
    ...result,
    transactions: result.transactions.filter(
      (tx) => BigInt(tx.start) < last && BigInt(tx.end) > first,
    ),
  };
}
function queueDecoder(
  lane: DecoderLane,
  instance: DecoderInstance,
  config: string,
  first: bigint,
  last: bigint,
  exact: boolean,
) {
  const request = (lane.request = ++decoderRequest);
  lane.pending = { config, first, last, exact };
  lane.status.textContent = localize("解码中…");
  lane.timer = setTimeout(
    () =>
      vscode.postMessage({
        type: "queryWaveDecoder",
        filter: lane.filter,
        instance,
        request,
        start: String(first),
        end: String(last),
      }),
    exact ? 0 : 45,
  );
}
function scheduleDecoder(refresh?: string) {
  if (!meta) return;
  const last = windowEnd === BigInt(meta.end) ? windowEnd + 1n : windowEnd;
  let pinnedLayoutChanged = false;
  for (const instance of decoderInstances) {
    const id = instance.instanceId!;
    const lane = decoderLanes.get(id) ?? mountDecoder(instance);
    const config = JSON.stringify([
      instance.decoderId,
      instance.signalRule,
      instance.engine,
      instance.bindings,
      instance.options,
      lane.filter,
    ]);
    const first = windowStart;
    const key = JSON.stringify([
      config,
      String(first),
      String(last),
      displayFactor,
      displayScale,
    ]);
    const reload = refresh === id;
    if (lane.key === key && !reload) continue;
    lane.key = key;
    if (reload) {
      lane.cached = undefined;
      cancelDecoder(id);
    }
    const pinned = instance.anchor && !protocols.layout.allTop;
    const previousHeight = lane.items.style.height;
    const cache = lane.cached;
    if (
      cache?.config === config &&
      cache.first <= first &&
      cache.last >= last &&
      (!cache.result.truncated ||
        (cache.first === first && cache.last === last))
    ) {
      if (lane.pending) cancelDecoder(id);
      lane.view.update(sliceDecoderWindow(cache.result, first, last));
      if (pinned && previousHeight !== lane.items.style.height)
        pinnedLayoutChanged = true;
      continue;
    }
    lane.view.viewport();
    if (pinned && previousHeight !== lane.items.style.height)
      pinnedLayoutChanged = true;
    if (
      lane.pending?.config === config &&
      lane.pending.first <= first &&
      lane.pending.last >= last
    )
      continue;
    cancelDecoder(id);
    // Bring in a half-screen on either side in the same ordered decoder run.
    const margin = (last - first) / 2n,
      low = BigInt(meta.start),
      high = BigInt(meta.end) + 1n;
    queueDecoder(
      lane,
      instance,
      config,
      first - margin < low ? low : first - margin,
      last + margin > high ? high : last + margin,
      false,
    );
  }
  if (pinnedLayoutChanged) rebuildRows();
}

$("configureWaveDecoder").onclick = () =>
  vscode.postMessage({ type: "configureWaveDecoder" });
$("manageWaveDecoders").onclick = () =>
  vscode.postMessage({ type: "manageWaveDecoders" });
const key = WaveSignal.rowKey;
let selectedKeys = new Set<string>(),
  selectionAnchor = 0,
  displayRows: {
    index?: number;
    group?: string;
    count?: number;
    depth?: number;
    decoder?: string;
  }[] = [],
  collapsedGroups = new Set(saved.collapsedGroups || []);
let groupParents = new Map<string, string>(saved.groupParents ?? []);
let groupOrder = [...new Set(saved.groupOrder || [])],
  activeGroup = saved.activeGroup || "";
let signalFilter = saved.signalFilter || "";
let expandedBuses = new Set(saved.expandedBuses || []);
let virtualDefinitions = saved.virtualDefinitions || [];
let markersVisible = saved.markersVisible !== false;
let transactionBoundaries: { tick: bigint; label: string; caption: string }[] = [];
let tooltipEnabled = saved.tooltipEnabled !== false;
let busLabelMode: BusLabelMode =
  saved.busLabelMode === "full" ? "full" : "auto";
const showInlineTags = $("showInlineTags");
const showDecodedValues = $("showDecodedValues");
const waveTagStyle = $("waveTagStyle");
let tagColors: TagColors = {};
function applyValueDisplay(state: Partial<WaveState>) {
  showInlineTags.checked = state.showInlineTags === true;
  showDecodedValues.checked = state.showDecodedValues !== false;
  waveTagStyle.value = tagStyle(state.tagStyle);
  tagColors = normalizeTagColors(state.tagColors);
}
applyValueDisplay(saved);
showInlineTags.onchange =
  showDecodedValues.onchange =
  waveTagStyle.onchange =
    () => {
      persist();
      if (meta) render();
    };
let clearWaveHover: () => void;
const rowHeightSlider = $("waveRowHeight") as HTMLInputElement;
rowHeightSlider.min = String(WAVE_ROW_HEIGHT.min);
rowHeightSlider.max = String(WAVE_ROW_HEIGHT.max);
let rowHeight = normalizeRowHeight(saved.rowHeight);
let namesFraction = normalizeNamesFraction(saved.namesFraction);
let valueFraction = normalizeValueFraction(saved.valueFraction);
let timelineHeight = DEFAULT_ROW_HEIGHT;

function normalizeRowHeight(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(
        Math.min(WAVE_ROW_HEIGHT.max, Math.max(WAVE_ROW_HEIGHT.min, value)),
      )
    : DEFAULT_ROW_HEIGHT;
}
function normalizeNamesFraction(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(0.75, Math.max(0.1, value))
    : undefined;
}
function normalizeValueFraction(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : undefined;
}
function applyTrackLayout() {
  const tracks = $("tracks");
  tracks.style.setProperty("--wave-row-height", rowHeight + "px");
  const namesWidth =
    namesFraction === undefined
      ? "var(--wave-default-names-width, 280px)"
      : namesFraction * 100 + "%";
  tracks.style.setProperty("--wave-names-width", namesWidth);
  $("decoderTracks").style.setProperty("--wave-names-width", namesWidth);
  $("uvmSequenceTracks").style.setProperty("--wave-names-width", namesWidth);
  rowHeightSlider.value = String(rowHeight);
  $("waveSplit").setAttribute(
    "aria-valuenow",
    String(Math.round(100 * (namesFraction ?? 0.3))),
  );
}
applyTrackLayout();
let persistTimer;
let sentRtlCursor: string;
function publishRtlCursor() {
  if (!meta) return;
  const stamp = JSON.stringify([cursorA, displayFactor, displayScale]);
  if (stamp === sentRtlCursor) return;
  sentRtlCursor = stamp;
  vscode.postMessage({
    type: "rtlCursor",
    tick: cursorA,
    displayFactor,
    displayScale,
  });
}
let projectSignature: string | undefined;
let projectDirty = false;
let projectTimer: number | undefined;
let liveEditRevision = 0;
const signatureOf = (view: WaveState) =>
  JSON.stringify({ ...view, scrollTop: undefined });
function publishProjectState(baseline = false, transient = false) {
  if (projectTimer !== undefined) clearTimeout(projectTimer);
  projectTimer = undefined;
  const view = snapshot();
  const signature = signatureOf(view);
  if (!baseline && signature === projectSignature) return;
  projectSignature = signature;
  if (!transient) {
    projectDirty = !baseline;
    if (meta?.live && !baseline) liveEditRevision++;
  }
  vscode.postMessage({
    type: "projectState", view, baseline, transient,
    editRevision: meta?.live ? liveEditRevision : undefined,
  });
}
let cursorValues = {},
  cursorFlight = null,
  cursorSequence = 0;
let dockSelectionSignature = "";
function persist(transient = false) {
  publishRtlCursor();
  const selection = {
    active: chosen[active] ? key(chosen[active]) : undefined,
    keys: [...selectedKeys],
    scrollTop: $("tracks").scrollTop,
  };
  const signature = JSON.stringify(selection);
  if (signature !== dockSelectionSignature) {
    dockSelectionSignature = signature;
    vscode.postMessage({ type: "dockSelection", ...selection });
  }
  if (projectSignature !== undefined) {
    if (transient) publishProjectState(false, true);
    else if (!projectDirty || document.body.dataset.dock) publishProjectState();
    else projectTimer ??= window.setTimeout(publishProjectState, 100);
  }
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(
    () =>
      vscode.setState({
        decoderInstances,
        uvmSequenceTracks,
        simulationBreakpoints,
        chosen: chosen.map((s) => ({
          id: s.id,
          scope: s.scope,
          name: s.name,
          group: s.group,
          rowId: s.rowId,
          traceTick: s.traceTick,
          displayRadix: s.displayRadix,
          displayName: s.displayName,
          highlight: s.highlight,
          notation: s.notation,
          bitOffset: s.bitOffset,
          sourceWidth: s.sourceWidth,
          parentBus: s.parentBus,
          decoder: s.decoder,
          annotation: s.annotation,
          unit: s.unit,
          rowHeight: s.rowHeight,
          analogScale: s.analogScale,
        })),
        start: viewportTick(start),
        end: viewportTick(end),
        cursorA,
        cursorB,
        radix,
        markers,
        markersVisible,
        tooltipEnabled,
        toolbarRows,
        protocolLayout: protocols.layout,
        showInlineTags: showInlineTags.checked,
        tagStyle: tagStyle(waveTagStyle.value),
        tagColors,
        showDecodedValues: showDecodedValues.checked,
        busLabelMode,
        rowHeight,
        namesFraction,
        valueFraction,
        displayScale,
        displayFactor,
        collapsedGroups: [...collapsedGroups],
        groupOrder,
        groupParents: [...groupParents],
        activeGroup,
        signalFilter,
        virtualDefinitions,
        expandedBuses: [...expandedBuses],
        scrollTop: $("tracks").scrollTop,
        scope: window.waveWorkflow?.selectedScope() || "",
      }),
    100,
  );
}
function status(text, kind = "") {
  $("status").textContent = text;
  $("status").title = text;
  $("status").className = kind;
}
function valueAt(events, time) {
  let lo = 0,
    hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(events[mid][0]) <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
function format(raw, width, mode = radix) {
  if (raw == null) return "—";
  if (!/^[01xz]+$/i.test(raw)) return raw;
  let bits = raw.toLowerCase();
  bits = bits.padStart(width, /^[xz]/.test(bits) ? bits[0] : "0");
  if (mode === "bin") return bits;
  if (/[xz]/.test(bits)) return bits.includes("x") ? "X" : "Z";
  try {
    let n = BigInt("0b" + bits);
    if (mode === "signed" && bits[0] === "1") n -= 1n << BigInt(width);
    return mode === "oct"
      ? n.toString(8)
      : mode === "hex"
        ? n
            .toString(16)
            .toUpperCase()
            .padStart(Math.ceil(width / 4), "0")
        : n.toString();
  } catch {
    return raw;
  }
}
function formatSignal(raw, s) {
  if (s.text) return raw ?? "—";
  if (s.real) {
    const value = realLabel(raw);
    return s.unit && value !== "—" ? value + " " + s.unit : value;
  }
  const value = format(
    WaveSignal.project(raw, s),
    s.width,
    s.displayRadix || radix,
  );
  if (raw == null || s.notation !== "verilog") return value;
  const mode = s.displayRadix || radix;
  return (
    (value.startsWith("-") ? "-" : "") +
    s.width +
    "'" +
    ({ bin: "b", oct: "o", hex: "h", signed: "sd", unsigned: "d" }[mode] ||
      "h") +
    (value.startsWith("-") ? value.slice(1) : value)
  );
}
function timeLabel(t: WaveTick | bigint, delta = false) {
  const sweep = meta?.sweep;
  if (meta?.axis === "sweep" && sweep) {
    const value = (delta ? 0 : sweep.origin) + Number(t) * sweep.step;
    const label = Number(value.toPrecision(10)).toString();
    return sweep.unit ? label + " " + sweep.unit : label;
  }
  const frequency =
    meta?.axis === "frequency" ? scaleHertz(meta.scale) : undefined;
  if (frequency) return frequencyLabel(Number(t) * frequency);
  return `${displayWaveTick(t, displayFactor)} × ${displayScale || meta?.scale || "tick"}`;
}
const OVERSCAN = 4,
  MAX_SIGNALS = 100000;
let firstRow = 0,
  lastRow = 0,
  viewportHeight = 1,
  frame = 0;
// Signal identity survives backend ID changes when a saved project is reopened.
function anchorSignal(signal: Signal) {
  return JSON.stringify([signal.scope, signal.name, signal.bitOffset ?? null]);
}
function syncSignalRules() {
  const rules = new Map(
    decoderInstances
      .filter((i) => i.signalRule)
      .map((i) => [i.signalRule!.signal, i]),
  );
  for (const signal of chosen) {
    if (!signal.decoder) continue;
    const target = anchorSignal(signal),
      profile = signal.decoder;
    let instance = rules.get(target);
    if (!instance) {
      instance = {
        instanceId: Array.from(
          crypto.getRandomValues(new Uint8Array(16)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join(""),
        decoderId: profile.id,
        engine: "builtin",
        bindings: {
          data: signal.id.startsWith("@virtual:")
            ? signal.id
            : signal.scope + "." + signal.name,
        },
        signalRule: { signal: target, profile, bitOffset: signal.bitOffset },
        anchor: { kind: "signal", target },
      };
      decoderInstances.push(instance);
    } else {
      rules.delete(target);
      instance.signalRule.profile = profile;
      instance.decoderId = profile.id;
    }
  }
  for (const instance of rules.values())
    removeDecoderLane(instance.instanceId!);
  if (rules.size)
    decoderInstances = decoderInstances.filter(
      (i) => !i.signalRule || !rules.has(i.signalRule.signal),
    );
}
const pinnedPositions = new Map<string, number>();
function insertPinnedRows() {
  pinnedPositions.clear();
  if (protocols.layout.allTop || !protocols.layout.tracks) return;
  const pins = new Map<string, DecoderInstance[]>();
  for (const instance of decoderInstances)
    if (instance.anchor) {
      const anchor = instance.anchor.kind + ":" + instance.anchor.target;
      if (!pins.has(anchor)) pins.set(anchor, []);
      pins.get(anchor)!.push(instance);
    }
  if (!pins.size) return;
  const source = displayRows;
  displayRows = [];
  for (const row of source) {
    displayRows.push(row);
    const target =
      row.index !== undefined
        ? "signal:" + anchorSignal(chosen[row.index])
        : "group:" + row.group;
    if (row.group && collapsedGroups.has(row.group)) continue;
    for (const instance of pins.get(target) ?? []) {
      const id = instance.instanceId!,
        lane = decoderLanes.get(id);
      const height =
        lane && !lane.lane.classList.contains("folded")
          ? parseFloat(lane.items.style.height) || 26
          : 26;
      pinnedPositions.set(id, displayRows.length);
      for (let i = 0; i < Math.max(1, Math.ceil((height + 6) / rowHeight)); i++)
        displayRows.push({ decoder: id });
    }
  }
}
function placeDecoderLanes() {
  for (const instance of decoderInstances) {
    const id = instance.instanceId!,
      entry = decoderLanes.get(id);
    if (!entry) continue;
    const pinned = !!instance.anchor && !protocols.layout.allTop;
    const parent = pinned ? $("trackContent") : $("decoderTracks");
    if (entry.lane.parentElement !== parent) parent.append(entry.lane);
    entry.lane.classList.toggle("pinnedProtocol", pinned);
    const position = pinnedPositions.get(id);
    entry.lane.hidden =
      !protocols.layout.tracks || (pinned && position === undefined);
    entry.lane.style.top =
      pinned && position !== undefined
        ? timelineHeight + rowOffsets[position] + "px"
        : "";
  }
}
let rowOffsets: number[] = [0];
function rowAtPixel(pixel: number) {
  let low = 0,
    high = displayRows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rowOffsets[mid + 1] <= pixel) low = mid + 1;
    else high = mid;
  }
  return low;
}
const managedCatalog = $("managedCatalog");
managedCatalog.onclick = () => {
  const show = managedCatalog.getAttribute("aria-expanded") !== "true";
  managedCatalog.setAttribute("aria-expanded", String(show));
  if (show) $("catalogPanel").open = true;
};
function rebuildRows() {
  displayRows = [];
  const groups = new Map(groupOrder.map((name) => [name, []])),
    loose = [];
  let hasManagedRows = false;
  chosen.forEach((s, index) => {
    if ("managedPath" in s) hasManagedRows = true;
    if (s.group) {
      if (!groups.has(s.group)) {
        groups.set(s.group, []);
        groupOrder.push(s.group);
      }
      groups.get(s.group).push(index);
    } else loose.push(index);
  });
  document.body.classList.toggle("managed-wave", hasManagedRows);
  if (!hasManagedRows && managedCatalog.getAttribute("aria-expanded") === "true")
    managedCatalog.setAttribute("aria-expanded", "false");
  function flatten(indices) {
    const set = new Set(indices.map((i) => key(chosen[i]))),
      children = new Map();
    for (const i of indices) {
      const s = chosen[i];
      if (s.parentBus && set.has(s.parentBus)) {
        if (!children.has(s.parentBus)) children.set(s.parentBus, []);
        children.get(s.parentBus).push(i);
      }
    }
    const filter = signalFilter.trim().toLowerCase();
    const matches = (i) => {
      const s = chosen[i];
      if (filter.startsWith("tag:"))
        return s.annotation?.tags.some((tag) =>
          tag.toLowerCase().includes(filter.slice(4).trim()),
        );
      return [
        WaveSignal.label(s),
        `${s.scope}.${s.name}`,
        ...(s.annotation?.tags || []),
      ].some((text) => text.toLowerCase().includes(filter));
    };
    const rows = [];
    for (const i of indices) {
      const s = chosen[i];
      if (s.parentBus && set.has(s.parentBus)) continue;
      const kids = children.get(key(s)) || [];
      if (!matches(i) && !kids.some(matches)) continue;
      rows.push({ index: i });
      if (expandedBuses.has(key(s)) || signalFilter)
        for (const child of kids)
          if (matches(child)) rows.push({ index: child });
    }
    return rows;
  }
  const visited = new Set<string>(),
    descendants = new Map<string, string[]>();
  for (const group of groups.keys()) {
    const parent = groupParents.get(group);
    if (parent && groups.has(parent)) {
      if (!descendants.has(parent)) descendants.set(parent, []);
      descendants.get(parent)!.push(group);
    }
  }
  function appendGroup(group: string, depth: number, hidden: boolean) {
    if (visited.has(group)) return;
    visited.add(group);
    const indices = groups.get(group),
      rows = flatten(indices),
      kids = descendants.get(group) ?? [];
    if (!hidden && (!signalFilter || rows.length || kids.length)) {
      displayRows.push({ group, depth, count: indices.length });
      if (!collapsedGroups.has(group)) displayRows.push(...rows);
    }
    for (const child of kids)
      appendGroup(child, depth + 1, hidden || collapsedGroups.has(group));
  }
  for (const group of groups.keys())
    if (!groups.has(groupParents.get(group))) appendGroup(group, 0, false);
  for (const group of groups.keys())
    if (!visited.has(group)) appendGroup(group, 0, false);
  displayRows.push(...flatten(loose));
  syncSignalRules();
  insertPinnedRows();
  rowOffsets = [0];
  for (const row of displayRows)
    rowOffsets.push(
      rowOffsets.at(-1)! + (chosen[row.index]?.rowHeight ?? rowHeight),
    );
  window.waveWorkflow?.groupsChanged();
}
function expandBus(
  signals = selectedSignals(),
  bitLayouts?: Map<string, import("../shared/live-wave").LiveSignalBit[]>,
  refresh = true,
) {
  let remaining = MAX_SIGNALS - chosen.length;
  const fresh = [];
  const existing = new Set(chosen.map(key));
  const parents = new Set(chosen.flatMap(signal => signal.parentBus ? [signal.parentBus] : []));
  for (const s of signals) {
    if (s.width <= 1 || Number.isInteger(s.bitOffset) || s.supported === false)
      continue;
    const range = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(s.name);
    if (
      range &&
      Math.abs(Number(range[1]) - Number(range[2])) + 1 !== s.width
    ) {
      status(localize("暂不支持多维 packed Bus 位展开"), "warn");
      return;
    }
    if (s.width > MAX_SIGNALS) {
      status(localize("Bus 位数超过会话上限"), "warn");
      return;
    }
    const parent = key(s);
    if (parents.has(parent)) {
      expandedBuses.add(parent);
      continue;
    }
    const layout = bitLayouts?.get(parent);
    const projected = WaveSignal.bits(s);
    const bits = layout ? layout.flatMap(({ offset, radix }) => {
      const bit = projected[s.width - offset - 1];
      return bit ? [{ ...bit, displayRadix: radix ?? "bin" }] : [];
    }) : projected.filter(bit => !existing.has(key(bit)));
    if (bits.length > remaining) {
      status(localize("展开后超过会话信号上限，请减少所选 Bus"), "warn");
      return;
    }
    remaining -= bits.length;
    fresh.push(...bits);
    expandedBuses.add(parent);
  }
  chosen.push(...fresh);
  if (refresh) request();
}
function collapseBus(signals = selectedSignals()) {
  for (const s of signals) {
    expandedBuses.delete(s.parentBus || key(s));
    if (s.parentBus) {
      const parent = chosen.findIndex((v) => key(v) === s.parentBus);
      if (parent >= 0) {
        active = parent;
        selectedKeys = new Set([key(chosen[parent])]);
      }
    }
  }
  request();
}
function splitBus() {
  const parents = selectedSignals().filter((s) => s.width > 1);
  expandBus(parents);
  const keys = new Set(parents.map(key)),
    children = chosen.filter((s) => keys.has(s.parentBus));
  if (!children.length) return;
  for (const s of children) delete s.parentBus;
  chosen = chosen.filter((s) => !keys.has(key(s)));
  for (const k of keys) expandedBuses.delete(k);
  selectedKeys = new Set(children.map(key));
  active = Math.max(0, chosen.indexOf(children[0]));
  request();
}
function restoreSourceBus() {
  const selected = selectedSignals().filter((s) =>
      Number.isInteger(s.bitOffset),
    ),
    sources = new Map();
  for (const s of selected) sources.set(WaveSignal.rowBaseKey(s), s);
  if (!sources.size) return;
  const parents = [];
  for (const [base, s] of sources) {
    parents.push(
      chosen.find((v) => key(v) === base) || {
        ...s,
        width: s.sourceWidth,
        sourceWidth: undefined,
        bitOffset: undefined,
        parentBus: undefined,
        displayName: undefined,
        displayRadix: undefined,
      },
    );
    expandedBuses.delete(base);
  }
  chosen = chosen.filter((s) => !sources.has(WaveSignal.rowBaseKey(s)));
  chosen.push(...parents);
  active = chosen.length - parents.length;
  selectedKeys = new Set(parents.map(key));
  request();
}
function eventsForSignal(s) {
  const events = data[s.id]?.block.events || [];
  if (!Number.isInteger(s.bitOffset)) return events;
  let last;
  return events.filter((e) => {
    const value = WaveSignal.project(e[1], s);
    if (value === last) return false;
    last = value;
    return true;
  });
}
function assignGroup(name, signals = selectedSignals()) {
  if (name && !groupOrder.includes(name)) groupOrder.push(name);
  const keys = new Set(signals.map(key));
  for (const s of chosen)
    if (keys.has(key(s)) || keys.has(s.parentBus)) s.group = name || undefined;
  activeGroup = name;
  request();
}
function renameGroup(name, next) {
  if (!next || name === next) return;
  if (groupOrder.includes(next)) throw Error(localize("此分组名称已存在"));
  for (const s of chosen) if (s.group === name) s.group = next;
  groupOrder = groupOrder.map((g) => (g === name ? next : g));
  if (collapsedGroups.delete(name)) collapsedGroups.add(next);
  if (groupParents.has(name)) {
    groupParents.set(next, groupParents.get(name)!);
    groupParents.delete(name);
  }
  for (const [g, parent] of groupParents)
    if (parent === name) groupParents.set(g, next);
  for (const instance of decoderInstances)
    if (instance.anchor?.kind === "group" && instance.anchor.target === name)
      instance.anchor.target = next;
  activeGroup = next;
  request();
}
function selectedSignals() {
  const items = chosen.filter((s) => selectedKeys.has(key(s)));
  return items.length ? items : chosen[active] ? [chosen[active]] : [];
}
function displayedSignalKeys(signals: Signal[]) {
  const requested = new Set(signals.map(key));
  const exact = new Set<string>();
  const copies = new Map<string, string>();
  for (const row of chosen) {
    const rowKey = key(row);
    if (requested.has(rowKey)) exact.add(rowKey);
    if (!row.rowId) continue;
    const source = WaveSignal.key(row);
    if (requested.has(source) && !copies.has(source)) copies.set(source, rowKey);
  }
  for (const [source, copy] of copies)
    if (!exact.has(source)) exact.add(copy);
  return exact;
}
function selectRow(index: number, event: Partial<MouseEvent> = {}) {
  if (event.shiftKey) {
    if (!event.ctrlKey && !event.metaKey) selectedKeys.clear();
    for (
      let i = Math.min(selectionAnchor, index);
      i <= Math.max(selectionAnchor, index);
      i++
    )
      selectedKeys.add(key(chosen[i]));
  } else if (event.ctrlKey || event.metaKey) {
    const k = key(chosen[index]);
    if (selectedKeys.has(k)) selectedKeys.delete(k);
    else selectedKeys.add(k);
    selectionAnchor = index;
  } else {
    selectedKeys = new Set([key(chosen[index])]);
    selectionAnchor = index;
  }
  active = index;
  activeGroup = chosen[index]?.group || "";
  persist();
  render();
}
function visibleRange() {
  const height = Math.max(1, $("tracks").clientHeight - timelineHeight),
    top = $("tracks").scrollTop;
  return [
    Math.max(0, rowAtPixel(top) - OVERSCAN),
    Math.min(displayRows.length, rowAtPixel(top + height) + 1 + OVERSCAN),
  ];
}
function refreshNeeded() {
  const [a, b] = visibleRange();
  firstRow = a;
  lastRow = b;
  const idsInRange = (first: number, last: number) =>
    displayRows
      .slice(first, last)
      .flatMap(({ index }) => (index === undefined ? [] : [chosen[index].id]));
  neededIds = [...new Set(idsInRange(a, b))];
  prefetchTime = chosen.some((signal) => signal.id.startsWith("psfxl:"));
  const margin = Math.min(16, Math.ceil(viewportHeight / rowHeight / 2));
  retainedIds = new Set(neededIds);
  prefetchIds = [];
  for (const id of [
    ...idsInRange(b, b + margin),
    ...idsInRange(Math.max(0, a - margin), a),
  ]) {
    if (retainedIds.has(id)) continue;
    retainedIds.add(id);
    prefetchIds.push(id);
  }
  for (const id of Object.keys(data)) if (!retainedIds.has(id)) delete data[id];
  for (const id of viewportOverviews.keys())
    if (!retainedIds.has(id)) viewportOverviews.delete(id);
  for (const id of Object.keys(cursorValues))
    if (!retainedIds.has(id)) delete cursorValues[id];
  pump();
  pumpCursor();
  pumpUart();
  pumpOverview();
}
const uartReads = new Map<
  string,
  {
    through: number;
    block: Block;
    decoded: WeakMap<DecoderProfile, UartFrame[]>;
  }
>();
let uartFlight: { request: string; id: string; through: number } | undefined;
let uartSequence = 0;
function pumpUart() {
  if (!meta || !showDecodedValues.checked || uartFlight) return;
  const wanted = new Map<string, number>();
  for (const row of displayRows.slice(firstRow, lastRow)) {
    const signal = chosen[row.index];
    if (!signal?.decoder?.uart) continue;
    const ticks = uartBitTicks(signal.decoder.uart, meta.scale);
    if (!Number.isFinite(ticks) || ticks < 2) continue;
    const through = Math.min(
      plotTick(meta.end),
      Math.ceil(Math.max(end, plotTick(cursorA)) + 13 * ticks),
    );
    wanted.set(signal.id, Math.max(through, wanted.get(signal.id) || 0));
  }
  for (const id of uartReads.keys()) if (!wanted.has(id)) uartReads.delete(id);
  for (const [id, through] of wanted) {
    const read = uartReads.get(id);
    if (read && (read.through >= through || read.block.truncated)) continue;
    uartFlight = { request: "uart:" + ++uartSequence, id, through };
    vscode.postMessage({
      type: "query",
      request: uartFlight.request,
      signals: [id],
      start: waveTick(BigInt(meta.start)),
      end: viewportTick(through),
      limit: 100000,
    });
    return;
  }
}
function uartFrames(signal: Signal) {
  const profile = signal.decoder;
  const read = uartReads.get(signal.id);
  if (!showDecodedValues.checked || !profile?.uart || !read) return [];
  let frames = read.decoded.get(profile);
  if (!frames) {
    const { block } = read;
    const through = block.truncated
      ? Number(block.events.at(-1)?.[0])
      : read.through;
    frames = decodeUart(
      profile.uart,
      meta.scale,
      block.events,
      through,
      (raw) => WaveSignal.project(raw, signal),
    );
    read.decoded.set(profile, frames);
  }
  return frames;
}
function firstUartFrameEndingAfter(frames: UartFrame[], tick: number) {
  let low = 0,
    high = frames.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid].end <= tick) low = mid + 1;
    else high = mid;
  }
  return low;
}
function uartLabelAt(signal: Signal, tick: number) {
  const frames = uartFrames(signal);
  const frame = frames[firstUartFrameEndingAfter(frames, tick)];
  return frame && frame.start <= tick
    ? uartFrameLabel(signal.decoder, frame)
    : undefined;
}
function plotBlock(block: Block): Block {
  if (plotOrigin === 0n) return block;
  return { ...block, events: block.events.map(([tick, value]) => [String(BigInt(tick) - plotOrigin), value]) };
}

function plotOverview(bins: OverviewBin[]): OverviewBin[] {
  if (plotOrigin === 0n) return bins;
  const offset = (tick: string) => String(BigInt(tick) - plotOrigin);
  return bins.map(([first, last, min, max, samples]) => [
    offset(first), offset(last), min, max,
    samples?.map(([tick, value, segment]) => [offset(tick), value, segment]),
  ]);
}

function readEnd(read: WaveRead) {
  return read.block.truncated
    ? Number(read.block.events.at(-1)?.[0] ?? read.start)
    : read.end;
}

function coversTick(read: WaveRead | undefined, tick: number) {
  return read && tick >= read.start && tick <= readEnd(read);
}

function needsData(id: string) {
  const read = data[id];
  if (prefetchTime && read) {
    if (read.start > start || read.end < end) return true;
    return readEnd(read) < end && read.end - read.start > (end - start) * 4;
  }
  return (
    !read ||
    read.start > start ||
    read.end < end ||
    (read.start < start && readEnd(read) < end)
  );
}

type OverviewRequest = {
  signal: string;
  start: WaveTick;
  end: WaveTick;
  bins: number;
};
const overviews = new Map<string, OverviewBin[] | null>();
const viewportOverviews = new Map<
  string,
  { range: OverviewRequest; bins: OverviewBin[] }[]
>();
let overviewFlight:
  | { range: OverviewRequest; key: string; request: number }
  | undefined;
let overviewSequence = 0;
function overviewKey(query: OverviewRequest) {
  return JSON.stringify([query.signal, query.start, query.end, query.bins]);
}
function viewportOverview(
  signal: string,
  read = data[signal],
): OverviewRequest {
  // Match the summary created by the PSFXL reader for the padded query.
  const bins = signal.startsWith("psfxl:") ? 3072 : 768;
  const covered = prefetchTime && read && read.start <= start && read.end >= end;
  return {
    signal,
    start: covered ? viewportTick(read.start) : waveTick(windowStart),
    end: covered ? viewportTick(read.end) : waveTick(windowEnd),
    bins,
  };
}
function visibleOverview(id: string, read: WaveRead | undefined) {
  if (read && read.start <= start && readEnd(read) >= end) return;
  const current = overviews.get(overviewKey(viewportOverview(id, read)));
  if (!prefetchTime) return current;
  const candidates = viewportOverviews.get(id);
  const cached =
    candidates?.find(({ range }) => BigInt(range.start) <= windowStart && BigInt(range.end) >= windowEnd) ??
    candidates?.find(({ range }) => BigInt(range.start) < windowEnd && BigInt(range.end) > windowStart);
  const bins = id.startsWith("psfxl:")
    ? (current ?? cached?.bins)
    : (cached?.bins ?? current);
  // Keep neighboring points for interpolation where the plot clips the line.
  if (bins?.[0]?.[4]) return bins;
  return bins?.filter(
    ([first, last]) => Number(first) <= end && Number(last) >= start,
  );
}
function scaleOverview(s: Signal): OverviewRequest | undefined {
  const scale = s.analogScale;
  if (!meta) return;
  const range = scale?.mode === "window" ? [scale.start, scale.end]
    : scale?.mode === "cursors" && cursorB !== null ? cursorRange(cursorA, cursorB)
    : undefined;
  if (!range) return;
  const low = BigInt(meta.start);
  const high = BigInt(meta.end);
  const [first, last] = range.map(BigInt);
  const start = first < low ? low : first;
  const end = last > high ? high : last;
  if (start < end)
    return { signal: s.id, start: waveTick(start), end: waveTick(end), bins: 1 };
}
function pumpOverview() {
  if (!meta || overviewFlight || inflight || viewportReadTimer) return;
  for (const row of displayRows.slice(firstRow, lastRow)) {
    if (row.index === undefined) continue;
    const signal = chosen[row.index];
    const read = data[signal.id];
    const queries = [
      read && readEnd(read) < end && !needsData(signal.id)
        ? viewportOverview(signal.id)
        : undefined,
      scaleOverview(signal),
    ];
    for (const query of queries) {
      if (!query) continue;
      const key = overviewKey(query);
      if (overviews.has(key)) continue;
      overviewFlight = { range: query, key, request: ++overviewSequence };
      vscode.postMessage({
        type: "overview",
        request: overviewSequence,
        ...query,
      });
      return;
    }
  }
}

// Values at A must remain correct when A lies outside the displayed time window.
function pumpCursor() {
  if (!meta || cursorFlight || viewportReadTimer) return;
  const position = plotTick(cursorA);
  const outside = BigInt(cursorA) < windowStart || BigInt(cursorA) > windowEnd;
  const required = neededIds.filter(id =>
    cursorValues[id]?.time !== cursorA &&
    ((!Number.isSafeInteger(position) || !coversTick(data[id], position)) && (outside || !needsData(id))),
  );
  if (!required.length) return;
  const ids = required.slice(0, 64);
  cursorFlight = { request: "cursor:" + ++cursorSequence, time: cursorA, ids };
  vscode.postMessage({
    type: "query",
    signals: ids,
    start: cursorA,
    end: cursorA,
    request: cursorFlight.request,
  });
}
function sampleValue(events: Block["events"], tick: number, signal: Signal) {
  const index = valueAt(events, tick);
  const left = events[index],
    right = events[index + 1];
  if (
    left &&
    right &&
    signal.definition?.op === "samples" &&
    signal.definition.linear &&
    tick > Number(left[0])
  ) {
    const value = interpolateReal(
      left[1],
      right[1],
      (tick - Number(left[0])) / (Number(right[0]) - Number(left[0])),
    );
    if (value !== undefined) return String(value);
  }
  return left?.[1];
}
function cursorValue(signal: Signal) {
  const { id } = signal;
  const read = data[id];
  const tick = plotTick(cursorA);
  if (Number.isSafeInteger(tick) && coversTick(read, tick)) {
    const events = read.block.events;
    const value = sampleValue(events, tick, signal);
    cursorValues[id] = { time: cursorA, value };
    return value;
  }
  return cursorValues[id]?.time === cursorA ? cursorValues[id].value : null;
}
function activateSignalGroup(signal?: Signal) {
  if (!signal) return;
  activeGroup = signal.group || "";
  const seen = new Set<string>();
  for (let g = activeGroup; g && !seen.has(g); g = groupParents.get(g)) {
    seen.add(g);
    collapsedGroups.delete(g);
  }
}
function moveGroup(name: string, target: string, after: boolean) {
  if (!groupOrder.includes(name) || !groupOrder.includes(target))
    throw Error(localize("分组不存在"));
  if (name === target) return;
  const order = groupOrder.filter((group) => group !== name);
  order.splice(order.indexOf(target) + Number(after), 0, name);
  groupOrder = order;
  activeGroup = name;
  request();
}
function removeGroup(name: string) {
  for (const signal of chosen)
    if (signal.group === name) signal.group = undefined;
  const parent = groupParents.get(name);
  groupParents.delete(name);
  for (const [child, p] of groupParents)
    if (p === name) {
      if (parent) groupParents.set(child, parent);
      else groupParents.delete(child);
    }
  for (const instance of decoderInstances)
    if (instance.anchor?.kind === "group" && instance.anchor.target === name)
      delete instance.anchor;
  groupOrder = groupOrder.filter((group) => group !== name);
  collapsedGroups.delete(name);
  if (activeGroup === name) activeGroup = "";
  request();
}
function setTooltip(enabled: boolean) {
  tooltipEnabled = enabled;
  $("toggleTooltip").checked = enabled;
  if (!enabled) clearWaveHover?.();
  persist();
}
function add(signal) {
  if (chosen.some((s) => key(s) === key(signal))) return;
  if (chosen.length >= MAX_SIGNALS) {
    status(localize("已达到 100000 个已添加信号的会话上限"), "warn");
    return;
  }
  if (!signal.group && activeGroup) signal.group = activeGroup;
  chosen.push(signal);
  activateSignalGroup(signal);
  active = chosen.length - 1;
  selectedKeys = new Set([key(signal)]);
  request();
}
function request(transient = false) {
  rebuildRows();
  persist(transient);
  render();
}
const liveFollow = $("liveFollow") as HTMLInputElement;
const saveLiveSignalList = $("saveLiveSignalList") as HTMLButtonElement;
saveLiveSignalList.onclick = () => vscode.postMessage({ type: "saveLiveSignalList" });
const liveStateLabels: Record<string, string> = {
  running: "仿真运行中",
  stepping: "仿真单步中",
  paused: "仿真已暂停",
  exited: "仿真已结束",
  error: "实时波形读取失败",
};
function showLiveState(state?: string, timeSlotEntry?: string, signalChangeTick?: string) {
  saveLiveSignalList.hidden = !meta.liveSignalList;
  saveLiveSignalList.disabled = state !== "paused";
  $("liveEditorStatus").textContent = state
    ? signalChangeTick !== undefined
      ? `${localize("仿真暂停在信号变化处")} · ${signalChangeTick} × ${meta.scale}`
      : timeSlotEntry === undefined
        ? `${localize(liveStateLabels[state] ?? "")} · ${meta.end} × ${meta.scale}`
        : `${localize("仿真暂停在时间槽开始")} · ${timeSlotEntry} × ${meta.scale}`
    : "";
}
function followLiveEnd(previous: bigint) {
  if (!liveFollow.checked) return false;
  const latest = BigInt(meta.end);
  const first = BigInt(meta.start);
  const [oldStart, oldEnd, oldCursor] = [windowStart, windowEnd, cursorA];
  const width = windowEnd - windowStart;
  const wasFullRange = windowStart === first && windowEnd >= previous;
  cursorA = waveTick(latest);
  setAbsoluteWindow(wasFullRange ? first : latest - width, latest, false, false);
  publishRtlCursor();
  return oldStart !== windowStart || oldEnd !== windowEnd || oldCursor !== cursorA;
}
liveFollow.onchange = () => {
  if (!meta) return;
  if (projectTimer !== undefined) publishProjectState();
  if (followLiveEnd(BigInt(meta.end))) persist(true);
  render();
};
let viewportReadTimer = 0;
function needsTimeRefill(id: string) {
  if (!prefetchTime || !panDirection || needsData(id)) return false;
  const read = data[id];
  if (!read) return false;
  const margin = (end - start) / 4;
  return panDirection > 0
    ? read.end < plotTick(meta.end) && read.end - end < margin
    : read.start > plotTick(meta.start) && start - read.start < margin;
}
function pump() {
  if (!meta) return;
  const missing = neededIds.filter(needsData);
  if (!missing.length) settled();
  if (inflight || viewportReadTimer) return;
  const refill = !missing.length ? neededIds.filter(needsTimeRefill) : [];
  const ids = missing.length
    ? missing.slice(0, 64)
    : refill.length
      ? refill.slice(0, 64)
      : prefetchIds.filter(needsData).slice(0, 16);
  if (!ids.length) return;
  // A mixed waveform can also reuse the overview of the padded range when
  // the raw event budget is exhausted.
  const padding =
    !prefetchTime && ids.some((id) => data[id]?.block.truncated)
      ? 0
      : Math.ceil((end - start) / (prefetchTime ? 1 : 2));
  inflight = {
    request: ++generation,
    refill: !!refill.length,
    start: Math.max(plotTick(meta.start), start - padding),
    end: Math.min(Math.max(plotTick(meta.start) + 1, plotTick(meta.end)), end + padding),
  };
  if (missing.length)
    status(
      localize(
        "正在读取可见信号… {0} 个已添加 / {1} 个视口信号",
        chosen.length,
        neededIds.length,
      ),
    );

  vscode.postMessage({
    type: "query",
    signals: ids,
    start: viewportTick(inflight.start),
    end: viewportTick(inflight.end),
    request: inflight.request,
  });
}
function settled() {
  const clipped = neededIds.filter((id) => data[id] && readEnd(data[id]) < end);
  const summarized = clipped.filter(
    (id) => visibleOverview(id, data[id])?.length,
  );
  const pending = clipped.some(
    (id) => !overviews.has(overviewKey(viewportOverview(id))),
  );
  status(
    pending
      ? localize("正在生成可见时间窗的波形概览…")
      : clipped.length > summarized.length
        ? localize("部分信号的概览不可用，请缩小时间窗口。")
        : summarized.length
          ? localize(
              "波形概览 · {0} 条信号 · 放大查看采样细节",
              summarized.length,
            )
          : localize(
              "{0} 个信号 · 视口 {1}–{2} · {3}/tick",
              chosen.length,
              firstRow + 1,
              lastRow,
              meta?.scale || "",
            ),
    !pending && clipped.length > summarized.length ? "warn" : "",
  );
  for (const p of dataWaiters.splice(0)) p.resolve();
}
function scheduleViewport() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render();
  });
}
function ensureActive() {
  if (chosen[active]?.group) collapsedGroups.delete(chosen[active].group);
  if (chosen[active]?.parentBus) expandedBuses.add(chosen[active].parentBus);
  rebuildRows();
  const position = displayRows.findIndex((r) => r.index === active),
    tracks = $("tracks"),
    top = rowOffsets[Math.max(0, position)],
    bottom = rowOffsets[Math.max(0, position) + 1] ?? top;
  // Update the scroll range before jumping into a newly expanded group.
  if (bottom + timelineHeight > tracks.scrollHeight) render();
  if (top < tracks.scrollTop) tracks.scrollTop = top;
  else if (bottom > tracks.scrollTop + tracks.clientHeight - timelineHeight)
    tracks.scrollTop = bottom - (tracks.clientHeight - timelineHeight);
  render();
}
const CATALOG_ROW = 24,
  CATALOG_PAGE = 512,
  MAX_SCROLL_HEIGHT = 8000000;
let catalogFlat = false,
  catalogRows = [],
  catalogExpanded = new Set(),
  catalogInitialized = false;
let catalog = {
  query: "",
  total: 0,
  pages: new Map(),
  revision: 0,
  flight: null,
};
const treeSpace = document.createElement("div"),
  treeViewport = document.createElement("div");
treeSpace.id = "treeSpace";
treeViewport.id = "treeViewport";
$("tree").append(treeSpace, treeViewport);
function renderTree() {
  if (!meta) return;
  const root = { children: new Map(), signals: [], path: "" };
  for (const signal of meta.signals) {
    let node = root;
    for (const part of signal.scope.split(".").filter(Boolean)) {
      if (!node.children.has(part)) {
        const path = node.path ? node.path + "." + part : part;
        node.children.set(part, { children: new Map(), signals: [], path });
        if (!catalogInitialized && path.split(".").length <= 2)
          catalogExpanded.add(path);
      }
      node = node.children.get(part);
    }
    node.signals.push(signal);
  }
  catalogInitialized = true;
  catalogRows = [];
  function flatten(node, depth) {
    for (const [name, child] of node.children) {
      catalogRows.push({ kind: "scope", name, path: child.path, depth });
      if (catalogExpanded.has(child.path)) flatten(child, depth + 1);
    }
    for (const signal of node.signals)
      catalogRows.push({ kind: "signal", signal, depth });
  }
  flatten(root, 0);
  renderCatalog();
}
function catalogRequest(page) {
  if (catalog.flight) return;
  catalog.flight = { revision: catalog.revision, page };
  vscode.postMessage({
    type: "search",
    query: catalog.query,
    request: catalog.revision,
    offset: page * CATALOG_PAGE,
    limit: CATALOG_PAGE,
  });
}
function setCatalog(query, flat = true) {
  catalogFlat = flat;
  catalog.query = query;
  catalog.total = 0;
  catalog.pages.clear();
  catalog.revision = ++searchRequest;
  $("tree").scrollTop = 0;
  renderCatalog();
}
function renderCatalog() {
  if (!meta) return;
  const tree = $("tree"),
    height = Math.max(1, tree.clientHeight),
    total = catalogFlat ? catalog.total : catalogRows.length;
  const logicalHeight = Math.max(height, total * CATALOG_ROW),
    physicalHeight = Math.min(MAX_SCROLL_HEIGHT, logicalHeight);
  treeSpace.style.height = physicalHeight + "px";
  const ratio =
      logicalHeight > height
        ? (logicalHeight - height) / Math.max(1, physicalHeight - height)
        : 1,
    logicalTop = tree.scrollTop * ratio;
  const first = Math.max(0, Math.floor(logicalTop / CATALOG_ROW) - OVERSCAN),
    last = Math.min(
      total,
      Math.ceil((logicalTop + height) / CATALOG_ROW) + OVERSCAN,
    );
  treeViewport.style.top = tree.scrollTop + "px";
  treeViewport.style.height = height + "px";
  treeViewport.replaceChildren();
  let missing = null;
  for (let i = first; i < last; i++) {
    let entry = catalogRows[i];
    if (catalogFlat) {
      const page = Math.floor(i / CATALOG_PAGE),
        signals = catalog.pages.get(page);
      entry = signals?.[i % CATALOG_PAGE]
        ? { kind: "signal", signal: signals[i % CATALOG_PAGE], depth: 0 }
        : null;
      if (!entry && missing === null) missing = page;
    }
    const button = document.createElement("button");
    button.style.top = i * CATALOG_ROW - logicalTop + "px";
    button.style.paddingInlineStart = 8 + (entry?.depth || 0) * 16 + "px";
    if (entry) button.dataset.depth = String(entry.depth);
    if (!entry) {
      button.textContent = localize("读取信号目录…");
      button.disabled = true;
    } else if (entry.kind === "scope") {
      button.className = "scope";
      button.textContent =
        (catalogExpanded.has(entry.path) ? "▾ " : "▸ ") + entry.name;
      button.title = entry.path;
      button.setAttribute(
        "aria-expanded",
        String(catalogExpanded.has(entry.path)),
      );
      button.onclick = (e) => {
        if (e.offsetX < 8 + entry.depth * 16 + 18) {
          if (catalogExpanded.has(entry.path))
            catalogExpanded.delete(entry.path);
          else catalogExpanded.add(entry.path);
          renderTree();
        } else window.waveWorkflow?.scope(entry.path);
      };
      button.ondblclick = () =>
        vscode.postMessage({
          type: "kdbSource",
          scope: entry.path,
          target: "definition",
        });
    } else {
      const signal = entry.signal;
      button.className = "leaf";
      button.textContent = `+ ${catalogFlat ? signal.scope + "." + signal.name : signal.name}`;
      button.title = `${signal.scope}.${signal.name}`;
      button.disabled = !signal.supported;
      button.draggable = signal.supported;
      button.ondragstart = (e) =>
        e.dataTransfer.setData(
          "application/x-wave-signals",
          JSON.stringify([signal]),
        );
      button.ondblclick = () => add(signal);
      button.onkeydown = (e) => {
        if (e.key === "Enter") add(signal);
      };
    }
    treeViewport.append(button);
  }
  $("count").textContent = catalogFlat
    ? localize("{0} 个匹配信号 · 按需分页", total)
    : localize(
        "层次预览 {0} / {1} · 全部信号可滚动浏览",
        meta.signals.length,
        meta.total ?? meta.signals.length,
      );
  if (
    catalogFlat &&
    (missing !== null || (total === 0 && catalog.pages.size === 0))
  )
    catalogRequest(missing ?? 0);
}
$("tree").addEventListener(
  "scroll",
  () => requestAnimationFrame(renderCatalog),
  { passive: true },
);
$("tree").addEventListener(
  "wheel",
  (e) => {
    const h = $("tree").clientHeight,
      total = (catalogFlat ? catalog.total : catalogRows.length) * CATALOG_ROW;
    if (total > MAX_SCROLL_HEIGHT) {
      e.preventDefault();
      $("tree").scrollTop += (e.deltaY * (MAX_SCROLL_HEIGHT - h)) / (total - h);
    }
  },
  { passive: false },
);
$("catalogAll").onclick = () => setCatalog($("search").value, true);
$("catalogPreview").onclick = () => {
  $("search").value = "";
  setCatalog("", false);
};
function plotTick(tick: WaveTick | bigint) {
  return Number(BigInt(tick) - plotOrigin);
}

function absoluteTick(position: number) {
  if (position === start) return windowStart;
  if (position === end) return windowEnd;
  return plotOrigin + BigInt(Math.round(position));
}

function fittedWindow(first: bigint, last: bigint) {
  const low = BigInt(meta.start);
  const final = BigInt(meta.end);
  const high = final > low ? final : low + 1n;
  const length = last - first;
  const width = length < 1n ? 1n : length > high - low ? high - low : length;
  const left = first < low ? low : first > high - width ? high - width : first;
  return [left, left + width] as const;
}

function installWindow(first: bigint, last: bigint) {
  windowStart = first;
  windowEnd = last;
  // Preserve file-relative coordinates for ordinary traces. Rebase large
  // timestamps before converting them to canvas coordinates.
  const safe = BigInt(Number.MAX_SAFE_INTEGER);
  const origin = last <= safe ? 0n
    : plotOrigin !== 0n && first >= plotOrigin && last - plotOrigin <= safe
      ? plotOrigin : first;
  if (origin !== plotOrigin) {
    plotOrigin = origin;
    data = {};
    inflight = null;
    overviews.clear();
    viewportOverviews.clear();
    overviewFlight = undefined;
    uartReads.clear();
    uartFlight = undefined;
  }
  start = Number(first - origin);
  end = Number(last - origin);
}

function setWindow(a: number, b: number, defer = false, save = true) {
  setAbsoluteWindow(absoluteTick(a), absoluteTick(b), defer, save);
}

function setAbsoluteWindow(first: bigint, last: bigint, defer = false, save = true) {
  const [nextStart, nextEnd] = fittedWindow(first, last);
  if (nextStart === windowStart && nextEnd === windowEnd) return;
  panDirection = nextEnd - nextStart === windowEnd - windowStart
    ? Math.sign(Number(nextStart - windowStart)) : 0;
  installWindow(nextStart, nextEnd);
  clearTimeout(viewportReadTimer);
  viewportReadTimer = 0;
  if (
    defer &&
    prefetchTime &&
    neededIds.some((id) => needsData(id) || needsTimeRefill(id))
  ) {
    viewportReadTimer = window.setTimeout(() => {
      viewportReadTimer = 0;
      scheduleViewport();
    }, 85);
  }
  if (save) persist();
  if (defer) scheduleViewport();
  else render();
}
function revealTick(tick: bigint) {
  const width = windowEnd - windowStart;
  const first = tick - width / 2n;
  setAbsoluteWindow(first, first + width);
}

function zoomBetweenCursors() {
  if (cursorB === null || BigInt(cursorA) === BigInt(cursorB))
    throw Error(localize("请先设置两个不同位置的游标。"));
  const [first, last] = cursorRange(cursorA, cursorB);
  setAbsoluteWindow(BigInt(first), BigInt(last));
}

function zoom(factor: number, anchor = 0.5, defer = false) {
  const length = (end - start) * factor,
    point = start + (end - start) * anchor;
  setWindow(point - length * anchor, point + length * (1 - anchor), defer);
}
const timeUnitSelect = $("timeUnitSelect");
const nativeTimeUnit = timeUnitSelect.options[0];
const customTimeUnit = new Option();
timeUnitSelect.onchange = () => {
  const unit = timeUnitSelect.value;
  uiAction("timeUnit", {
    scale: unit || null,
    factor: unit
      ? Number((scaleSeconds(unit) / scaleSeconds(meta.scale)).toPrecision(15))
      : 1,
  });
};
function updateTimeUnit() {
  if (!meta) return;
  timeUnitSelect.disabled = meta.axis === "frequency" || meta.axis === "sweep";
  nativeTimeUnit.textContent = localize("原始 (") + meta.scale + ")";
  if (timeUnitSelect.value === (displayScale || "")) return;
  customTimeUnit.remove();
  if (
    displayScale &&
    ![...timeUnitSelect.options].some((option) => option.value === displayScale)
  ) {
    customTimeUnit.value = displayScale;
    customTimeUnit.textContent = displayScale;
    timeUnitSelect.append(customTimeUnit);
  }
  timeUnitSelect.value = displayScale || "";
}

const timeScroll = $("timeScroll");
const timeThumb = $("timeThumb");
function timeScrollGeometry() {
  const first = BigInt(meta.start);
  const total = BigInt(meta.end) - first;
  const duration = windowEnd - windowStart;
  const ratio = total ? Math.min(1, Number(duration) / Number(total)) : 1;
  const width = timeScroll.clientWidth;
  const thumbWidth = Math.min(width, Math.max(14, width * ratio));
  const maxOffset = total > duration ? total - duration : 0n;
  return {
    first,
    duration,
    ratio,
    thumbWidth,
    travel: width - thumbWidth,
    maxOffset,
  };
}

function updateTimeScroll() {
  const plot = $("plot");
  const bars = $("waveScrollbars");
  bars.style.setProperty("--wave-pan-offset", plot.offsetLeft + "px");
  bars.style.setProperty("--wave-pan-width", plot.clientWidth + "px");
  if (!meta) return;
  const { first, ratio, thumbWidth, travel, maxOffset } = timeScrollGeometry();
  const offset = windowStart - first;
  timeThumb.style.width = thumbWidth + "px";
  timeThumb.style.left = (maxOffset ? (Number(offset) / Number(maxOffset)) * travel : 0) + "px";
  timeScroll.setAttribute("aria-valuemin", String(first));
  timeScroll.setAttribute("aria-valuemax", String(first + maxOffset));
  timeScroll.setAttribute("aria-valuenow", String(first + offset));
  timeScroll.setAttribute("aria-disabled", String(maxOffset === 0n));
  const percentage = (ratio * 100).toLocaleString("zh-CN", {
    maximumSignificantDigits: 3,
  });
  const description = localize(
    "{0} → {1} · 全波形的 {2}%",
    timeLabel(windowStart),
    timeLabel(windowEnd),
    percentage,
  );
  timeScroll.setAttribute("aria-valuetext", description);
  timeScroll.title = description;
}

let thumbGrabOffset = 0;
function panByThumb(event: PointerEvent) {
  const { first, duration, travel, maxOffset } = timeScrollGeometry();
  if (travel <= 0 || maxOffset === 0n) return;
  const x =
    event.clientX - timeScroll.getBoundingClientRect().left - thumbGrabOffset;
  const fraction = Math.min(1, Math.max(0, x / travel));
  const offset = fraction === 1 ? maxOffset : BigInt(Math.round(fraction * Number(maxOffset)));
  const nextStart = first + offset;
  setAbsoluteWindow(nextStart, nextStart + duration, true);
}

timeScroll.onpointerdown = (event) => {
  if (event.button !== 0 || timeScroll.getAttribute("aria-disabled") === "true")
    return;
  timeScroll.focus({ preventScroll: true });
  const thumb = timeThumb.getBoundingClientRect();
  const grabbedThumb = event.target === timeThumb;
  thumbGrabOffset = grabbedThumb ? event.clientX - thumb.left : thumb.width / 2;
  timeScroll.setPointerCapture(event.pointerId);
  if (!grabbedThumb) panByThumb(event);
};
timeScroll.onpointermove = (event) => {
  if (timeScroll.hasPointerCapture(event.pointerId)) panByThumb(event);
};
timeScroll.onpointerup = timeScroll.onpointermove;
timeScroll.onkeydown = (event) => {
  if (!meta) return;
  const { first, duration, maxOffset } = timeScrollGeometry();
  const step = duration < 10n ? 1n : (duration + 5n) / 10n;
  const destinations: Record<string, bigint> = {
    ArrowLeft: windowStart - step,
    ArrowRight: windowStart + step,
    PageUp: windowStart - duration,
    PageDown: windowStart + duration,
    Home: first,
    End: first + maxOffset,
  };
  if (!Object.hasOwn(destinations, event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const next = destinations[event.key];
  setAbsoluteWindow(next, next + duration);
};

const signalNames = $("names");
const valueSplit = $("valueSplit");
function updateValueSplit() {
  const width = signalNames.clientWidth;
  const minimum = 56;
  const maximum = Math.max(minimum, width - 76);
  const defaultWidth = document.body.classList.contains("managed-wave")
    ? Math.min(90, Math.round(width * 0.34))
    : 90;
  const requested =
    valueFraction === undefined ? defaultWidth : Math.round(width * valueFraction);
  const valueWidth = Math.min(maximum, Math.max(minimum, requested));
  signalNames.style.setProperty("--wave-value-width", valueWidth + "px");
  valueSplit.setAttribute("aria-valuemin", String(minimum));
  valueSplit.setAttribute("aria-valuemax", String(maximum));
  valueSplit.setAttribute("aria-valuenow", String(valueWidth));
  valueSplit.setAttribute(
    "aria-valuetext",
    localize("数值列 ") + valueWidth + localize(" 像素"),
  );
}
function setValueFraction(fraction?: number) {
  valueFraction = normalizeValueFraction(fraction);
  scheduleViewport();
  persist();
}
let valueDragOffset = 0;
valueSplit.onpointerdown = (event) => {
  if (event.button !== 0) return;
  const bar = valueSplit.getBoundingClientRect();
  valueDragOffset = event.clientX - (bar.left + bar.width / 2);
  valueSplit.setPointerCapture(event.pointerId);
  valueSplit.focus({ preventScroll: true });
  event.preventDefault();
};
valueSplit.onpointermove = (event) => {
  if (!valueSplit.hasPointerCapture(event.pointerId)) return;
  const bounds = signalNames.getBoundingClientRect();
  setValueFraction(
    (bounds.left +
      signalNames.clientWidth -
      8 -
      event.clientX +
      valueDragOffset) /
      signalNames.clientWidth,
  );
};
valueSplit.ondblclick = () => setValueFraction();
valueSplit.onkeydown = (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  event.stopPropagation();
  const width = Number(valueSplit.getAttribute("aria-valuenow"));
  const step = event.key === "ArrowLeft" ? 12 : -12;
  setValueFraction((width + step) / signalNames.clientWidth);
};
const nameScroll = $("nameScroll");
function applyNameScroll() {
  signalNames.style.setProperty("--name-scroll", -nameScroll.scrollLeft + "px");
}
nameScroll.addEventListener("scroll", applyNameScroll, { passive: true });
nameScroll.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation();
});
signalNames.addEventListener(
  "wheel",
  (e) => {
    if (nameScroll.hidden || e.ctrlKey || e.metaKey) return;
    if (!e.shiftKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    const delta = e.deltaX || e.deltaY;
    const unit =
      e.deltaMode === 1
        ? rowHeight
        : e.deltaMode === 2
          ? nameScroll.clientWidth
          : 1;
    nameScroll.scrollLeft += delta * unit;
  },
  { passive: false },
);
function updateNameScroll(rows: HTMLElement) {
  let overflow = 0;
  for (const content of rows.querySelectorAll<HTMLElement>(
    ".signalNameContent",
  )) {
    overflow = Math.max(
      overflow,
      content.scrollWidth - content.parentElement.clientWidth,
    );
  }
  nameScroll.style.width = signalNames.offsetWidth + "px";
  nameScroll.hidden = !overflow;
  (nameScroll.firstElementChild as HTMLElement).style.width =
    signalNames.offsetWidth + overflow + "px";
  applyNameScroll();
}
function applyLiveSignalLayout(layout: {
  groups: import("../shared/live-wave").LiveSignalLayout["groups"];
  rows: (Omit<import("../shared/live-wave").LiveSignalLayout["rows"][number], "path"> & { id: string })[];
  hidden?: string[];
}) {
  const selected = chosen[active] && key(chosen[active]);
  const ids = new Set(layout.rows.map(row => row.id));
  const base = new Map<string, Signal>(meta.signals.filter(signal => ids.has(signal.id)).map(signal => [signal.id, signal]));
  for (const signal of chosen)
    if (ids.has(signal.id) && signal.bitOffset === undefined && !signal.rowId) base.set(signal.id, signal);
  const counts = new Map<string, number>();
  const imported: Signal[] = [];
  const open: Signal[] = [];
  const bitLayouts = new Map<string, import("../shared/live-wave").LiveSignalBit[]>();
  for (const { id, group, radix, expanded, bits } of layout.rows) {
    const signal = base.get(id);
    if (!signal) continue;
    const occurrence = counts.get(id) ?? 0;
    counts.set(id, occurrence + 1);
    const row = { ...signal, group, displayRadix: radix,
      rowId: occurrence ? "live-signal-list:" + occurrence : undefined };
    imported.push(row);
    expandedBuses.delete(key(row));
    if (expanded) {
      open.push(row);
      if (bits) bitLayouts.set(key(row), bits);
    }
  }
  const importedBuses = new Map(imported.map(signal => [key(signal), signal]));
  const openKeys = new Set(open.map(key));
  const hidden = new Set(layout.hidden);
  const remainder = chosen.flatMap(signal => {
    if (hidden.has(signal.id)) return [];
    if (!base.has(signal.id)) return [signal];
    if (signal.bitOffset !== undefined) {
      const bus = signal.parentBus && importedBuses.get(signal.parentBus);
      return bus && !openKeys.has(key(bus)) ? [{ ...signal, group: bus.group }] : [];
    }
    return signal.rowId && !signal.rowId.startsWith("live-signal-list:") ? [signal] : [];
  });
  chosen = [...imported, ...remainder];
  const incomingGroups = new Set(layout.groups.map(group => group.id));
  const position = groupOrder.findIndex(id => incomingGroups.has(id));
  groupOrder = groupOrder.filter(id => !incomingGroups.has(id));
  groupOrder.splice(position < 0 ? groupOrder.length : position, 0, ...incomingGroups);
  for (const { id, parent, collapsed } of layout.groups) {
    if (parent) groupParents.set(id, parent);
    else groupParents.delete(id);
    if (collapsed) collapsedGroups.add(id);
    else collapsedGroups.delete(id);
  }
  active = Math.max(0, chosen.findIndex(signal => key(signal) === selected));
  if (open.length) expandBus(open, bitLayouts, false);
}

function render() {
  updateHeightInput();
  scheduleDecoder();
  renderUvmSequenceTracks();
  timelineHeight =
    markersVisible && markers.some((m) => m.name !== "B")
      ? 56
      : DEFAULT_ROW_HEIGHT;
  placeDecoderLanes();
  $("names").querySelector<HTMLElement>(".ruler").style.height =
    timelineHeight + "px";
  $("zoomBox")?.style.setProperty("top", timelineHeight + "px");
  viewportHeight = Math.max(1, $("tracks").clientHeight);
  $("trackContent").style.height =
    Math.max(viewportHeight, rowOffsets.at(-1)! + timelineHeight) + "px";
  $("plot").style.height = viewportHeight + "px";
  $("tracks").dataset.total = String(chosen.length);
  updateValueSplit();
  [firstRow, lastRow] = visibleRange();
  const rows = $("rows");
  rows.style.top = timelineHeight + rowOffsets[firstRow] + "px";
  rows.replaceChildren();
  for (let position = firstRow; position < lastRow; position++) {
    const item = displayRows[position];
    if (item.decoder) {
      const spacer = document.createElement("div");
      spacer.style.height = rowHeight + "px";
      rows.append(spacer);
      continue;
    }
    if (item.index === undefined) {
      const group = document.createElement("button");
      group.className =
        "groupRow" + (activeGroup === item.group ? " currentGroup" : "");
      group.textContent =
        (collapsedGroups.has(item.group) ? "▸ " : "▾ ") +
        item.group +
        " (" +
        item.count +
        ")";
      group.style.paddingInlineStart = 8 + (item.depth ?? 0) * 14 + "px";
      group.dataset.group = item.group;
      group.setAttribute(
        "aria-expanded",
        String(!collapsedGroups.has(item.group)),
      );
      group.title = localize("拖动排序 · 点击折叠/展开 · 双击重命名");
      group.draggable = true;
      const groupDragType = "application/x-wave-group";
      const dropAfter = (event: DragEvent) => {
        const bounds = group.getBoundingClientRect();
        return event.clientY >= bounds.top + bounds.height / 2;
      };
      const clearDropStyle = () =>
        group.classList.remove("dropTarget", "dropBefore", "dropAfter");
      group.ondragstart = (event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(groupDragType, item.group);
      };
      group.ondragend = () =>
        rows
          .querySelectorAll(".dropBefore,.dropAfter")
          .forEach((row) => row.classList.remove("dropBefore", "dropAfter"));
      group.onclick = () => {
        activeGroup = item.group;
        if (collapsedGroups.has(item.group)) collapsedGroups.delete(item.group);
        else collapsedGroups.add(item.group);
        request();
      };
      group.ondblclick = () => window.waveWorkflow?.editGroup(item.group);
      group.oncontextmenu = (e) => {
        e.preventDefault();
        activeGroup = item.group;
        window.waveWorkflow?.groupMenu(e.clientX, e.clientY, item.group);
      };
      group.ondragover = (e) => {
        const types = e.dataTransfer.types;
        if (
          !types.some((type) =>
            [
              groupDragType,
              "application/x-wave-reorder",
              "application/x-wave-signals",
            ].includes(type),
          )
        )
          return;
        e.preventDefault();
        clearDropStyle();
        if (types.includes(groupDragType)) {
          e.dataTransfer.dropEffect = "move";
          group.classList.add(dropAfter(e) ? "dropAfter" : "dropBefore");
        } else group.classList.add("dropTarget");
      };
      group.ondragleave = clearDropStyle;
      group.ondrop = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearDropStyle();
        if (e.dataTransfer.types.includes(groupDragType)) {
          moveGroup(
            e.dataTransfer.getData(groupDragType),
            item.group,
            dropAfter(e),
          );
        } else if (
          e.dataTransfer.types.includes("application/x-wave-reorder")
        ) {
          assignGroup(item.group);
          dragIndex = null;
        } else {
          try {
            const signals = JSON.parse(
              e.dataTransfer.getData("application/x-wave-signals"),
            );
            if (!Array.isArray(signals)) return;
            const keys = new Set(signals.map(key));
            assignGroup(
              item.group,
              chosen.filter((s) => keys.has(key(s))),
            );
            collapsedGroups.delete(item.group);
            await uiAction("addSignals", {
              signals: signals.map((s) => ({ ...s, group: item.group })),
            });
          } catch (err) {
            status(err.message, "error");
          }
        }
      };
      rows.append(group);
      continue;
    }
    const i = item.index,
      s = chosen[i];
    const row = document.createElement("div");
    row.className =
      "row" +
      (selectedKeys.has(key(s)) || (!selectedKeys.size && active === i)
        ? " active"
        : "");
    row.draggable = true;
    if (s.rowHeight) row.style.height = s.rowHeight + "px";
    const grip = document.createElement("span");
    grip.className = "signalHeightGrip";
    grip.title = localize("拖动调整此轨道高度");
    grip.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const origin = e.clientY,
        initial = s.rowHeight ?? rowHeight;
      const host = $("tracks");
      host.setPointerCapture(e.pointerId);
      function move(event: PointerEvent) {
        if (event.pointerId !== e.pointerId) return;
        s.rowHeight = normalizeRowHeight(initial + event.clientY - origin);
        request();
      }
      function release(event: PointerEvent) {
        if (event.pointerId !== e.pointerId) return;
        host.removeEventListener("pointermove", move);
        host.removeEventListener("lostpointercapture", release);
      }
      host.addEventListener("pointermove", move);
      host.addEventListener("lostpointercapture", release);
    };
    row.append(grip);
    row.dataset.index = String(i);
    row.title = `${s.scope}.${s.name}`;
    const grab = document.createElement("span");
    grab.className = "grab";
    grab.textContent = "⠿";
    const name = document.createElement("span");
    name.className = "name";
    const nameContent = document.createElement("span");
    nameContent.className = "signalNameContent";
    nameContent.textContent = WaveSignal.label(s);
    name.append(nameContent);
    if (markersVisible && s.traceTick !== undefined) {
      const tick = s.traceTick;
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "traceObservation";
      marker.textContent = "◆";
      marker.title = localize("跳到追踪观测时间 {0}", timeLabel(tick));
      marker.setAttribute("aria-label", marker.title);
      marker.onclick = (event) => {
        event.stopPropagation();
        selectRow(i);
        void uiAction("cursor", { time: tick, reveal: true });
      };
      marker.ondblclick = (event) => event.stopPropagation();
      name.append(marker);
    }
    if (s.annotation) {
      const tags = s.annotation.tags.map((tag) => "#" + tag).join(" ");
      const inline = showInlineTags.checked && tags;
      if (inline) {
        const label = document.createElement("span");
        label.className = "signalNameText";
        label.textContent = nameContent.textContent;
        const tagText = renderTags(
          s.annotation.tags,
          tagColors,
          tagStyle(waveTagStyle.value),
        );
        nameContent.classList.add("withInlineTags");
        nameContent.replaceChildren(label, tagText);
      }
      row.title += [tags, s.annotation.note]
        .filter(Boolean)
        .map((text) => "\n" + text)
        .join("");
    }
    row.classList.toggle("groupChild", !!s.group);
    row.classList.toggle("busBit", Number.isInteger(s.bitOffset));
    row.style.setProperty(
      "--signal-color",
      s.highlight || colors[i % colors.length],
    );
    const value = document.createElement("span");
    value.className = "value";
    const raw = cursorValue(s);
    const rawValue = formatSignal(raw, s);
    const decoded =
      uartLabelAt(s, plotTick(cursorA)) ||
      (showDecodedValues.checked &&
        s.decoder &&
        decodeWord(s.decoder, WaveSignal.project(raw, s), s.width));
    value.textContent = decoded || rawValue;
    if (decoded) value.title = decoded + " · " + rawValue;
    else if (s.decoder?.uart && showDecodedValues.checked) {
      if (uartBitTicks(s.decoder.uart, meta.scale) < 2)
        value.title = localize("波形时间精度不足以按此波特率解码");
      else if (uartReads.get(s.id)?.block.truncated)
        value.title = localize("UART 解码所需的历史事件被截断");
    }
    const toggle = document.createElement("button");
    toggle.className = "busToggle";
    toggle.textContent =
      !s.real && s.width > 1 ? (expandedBuses.has(key(s)) ? "▾" : "▸") : "";
    toggle.disabled = !!s.real || s.width <= 1;
    toggle.title = localize("展开/收回 Bus 位");
    toggle.onclick = (e) => {
      e.stopPropagation();
      if (expandedBuses.has(key(s))) collapseBus([s]);
      else expandBus([s]);
    };
    row.append(toggle);
    const group = document.createElement("span");
    group.className = "group";
    group.textContent = s.group || "";
    const annotation = document.createElement("button");
    annotation.type = "button";
    annotation.className = "signalAnnotation";
    annotation.classList.toggle("hasAnnotation", !!s.annotation);
    annotation.textContent = "✎";
    annotation.title =
      localize("编辑 ") + WaveSignal.label(s) + localize(" 的标签和注释");
    annotation.setAttribute("aria-label", annotation.title);
    annotation.onclick = (event) => {
      event.stopPropagation();
      window.waveWorkflow?.editAnnotation(s);
    };
    annotation.ondblclick = (event) => event.stopPropagation();
    row.append(grab, group, name, annotation, value);
    row.onclick = (e) => selectRow(i, e);
    row.oncontextmenu = (e) => {
      e.preventDefault();
      if (!selectedKeys.has(key(s))) selectRow(i);
      window.waveWorkflow?.menu(e.clientX, e.clientY);
    };
    row.ondblclick = () => source();
    row.ondragstart = (e) => {
      dragIndex = i;
      if (!selectedKeys.has(key(s))) selectedKeys = new Set([key(s)]);
      e.dataTransfer.setData("application/x-wave-reorder", "1");
    };
    row.ondragover = (e) => e.preventDefault();
    row.ondragend = () => {
      dragIndex = null;
    };
    row.ondrop = (e) => {
      if (!e.dataTransfer.types.includes("application/x-wave-reorder")) return;
      e.preventDefault();
      e.stopPropagation();
      if (dragIndex !== null && !selectedKeys.has(key(s))) {
        const selected = new Set(selectedSignals().map(key)),
          moving = chosen.filter(
            (v) => selected.has(key(v)) || selected.has(v.parentBus),
          ),
          keys = new Set(moving.map(key));
        chosen = chosen.filter((v) => !keys.has(key(v)));
        const target = chosen.indexOf(s);
        for (const v of moving) v.group = s.group;
        chosen.splice(target, 0, ...moving);
        active = target;
        activateSignalGroup(s);
        dragIndex = null;
        request();
      }
    };
    rows.append(row);
  }
  updateNameScroll(rows);
  updateTimeScroll();
  updateTimeUnit();
  const cursorTicks = cursorB === null ? null : cursorRange(cursorA, cursorB);
  const cursorDelta = cursorTicks ? BigInt(cursorTicks[1]) - BigInt(cursorTicks[0]) : 0n;
  const cursorOffscreen = BigInt(cursorA) < windowStart || BigInt(cursorA) > windowEnd;
  const cursorDetails = `A: ${timeLabel(cursorA)}${cursorB == null ? localize(" · Shift+单击设置 B") : `   B: ${timeLabel(cursorB)}   Δ: ${timeLabel(cursorDelta, true)}`}`;
  $("cursors").textContent =
    (cursorB == null
      ? ""
      : `Δ: ${timeLabel(cursorDelta, true)}`) +
    (cursorOffscreen ? localize(" · A 在视窗外") : "");
  $("cursors").classList.toggle("offscreen", cursorOffscreen);
  $("cursors").title = cursorDetails;
  if (document.activeElement !== $("cursorAInput"))
    $("cursorAInput").value = displayWaveTick(cursorA, displayFactor);
  if (document.activeElement !== $("cursorBInput"))
    $("cursorBInput").value =
      cursorB == null ? "" : displayWaveTick(cursorB, displayFactor);
  $("range").textContent =
    meta?.axis === "frequency" || meta?.axis === "sweep"
      ? timeLabel(windowStart) + " → " + timeLabel(windowEnd)
      : `${displayWaveTick(waveTick(windowStart), displayFactor)} → ${displayWaveTick(waveTick(windowEnd), displayFactor)} × ${displayScale || meta?.scale || "tick"}`;
  $("range").title = `${timeLabel(windowStart)} → ${timeLabel(windowEnd)}`;
  draw();
  refreshNeeded();
  window.waveHover?.refresh();
  measurements.refresh();
}

function highlightUvmExecution() {
  for (const lane of $("uvmSequenceTracks").querySelectorAll<HTMLElement>(".uvmSequenceTrack")) {
    for (const button of lane.querySelectorAll<HTMLButtonElement>(".decoderTransaction")) {
      const selected = selectedUvmExecution?.track === lane.dataset.track &&
        selectedUvmExecution?.id === button.dataset.executionId;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }
}

function renderUvmSequenceTracks() {
  if (!meta) return;
  const container = $("uvmSequenceTracks");
  if (!uvmSequenceTracks.length || meta.axis === "frequency" || meta.axis === "sweep") {
    if (container.childElementCount) container.replaceChildren();
    renderedUvmTracks = undefined;
    return;
  }
  const window = [windowStart, windowEnd, meta.end, meta.scale, displayScale, displayFactor].join("/");
  if (renderedUvmTracks === uvmSequenceTracks && renderedUvmWindow === window) return;
  renderedUvmTracks = uvmSequenceTracks;
  renderedUvmWindow = window;
  const scale = femtosecondsPerTick(meta.scale);
  showUvmSequenceTracks(container, uvmSequenceTracks, windowStart * scale, windowEnd * scale,
    BigInt(meta.end) * scale,
    fs => BigInt(fs) % scale === 0n ? timeLabel(BigInt(fs) / scale) : fs + " fs",
    track => {
      const key = uvmSequenceTrackKey(track);
      uvmSequenceTracks = uvmSequenceTracks.filter(item => uvmSequenceTrackKey(item) !== key);
      if (selectedUvmExecution?.track === key) {
        selectedUvmExecution = undefined;
        transactionBoundaries = [];
        draw();
      }
      publishProjectState();
      request();
    },
    (track, execution, open) => {
      vscode.postMessage({ type: "uvmSequenceTrackSelection", track: uvmSequenceTrackKey(track), id: execution.id, open });
    });
  highlightUvmExecution();
}
function draw() {
  const canvas = $("canvas"),
    plot = $("plot"),
    width = Math.max(80, plot.clientWidth),
    height = Math.max(1, viewportHeight);
  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * dpr),
    pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);
  ctx.font = "11px monospace";
  const x = (position: number) => (position - start) / (end - start) * width;
  const stepBase =
    10 **
    Math.floor(
      Math.log10(Math.max(1, (end - start) / Math.max(1, width / 110))),
    );
  const desired = (end - start) / Math.max(1, width / 110) / stepBase;
  const step =
    stepBase * (desired > 5 ? 10 : desired > 2 ? 5 : desired > 1 ? 2 : 1);
  ctx.strokeStyle = theme.grid;
  ctx.fillStyle = theme.foreground;
  const spacing = BigInt(step);
  const firstGrid = (windowStart + spacing - 1n) / spacing * spacing;
  const lastGrid = windowEnd;
  for (let t = firstGrid; t <= lastGrid; t += spacing) {
    const px = x(plotTick(t));
    ctx.beginPath();
    ctx.moveTo(px, DEFAULT_ROW_HEIGHT);
    ctx.lineTo(px, height);
    ctx.stroke();
    ctx.fillText(
      meta?.axis === "frequency" || meta?.axis === "sweep"
        ? timeLabel(t)
        : t <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number((Number(t) / displayFactor).toPrecision(6)).toString()
          : displayWaveTick(t, displayFactor),
      px + 4,
      20,
    );
  }
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.beginPath();
  ctx.rect(0, timelineHeight, width, Math.max(0, height - timelineHeight));
  ctx.clip();
  const top = $("tracks").scrollTop;
  const amplitudeTarget = amplitude.target(chosen);
  let amplitudeGeometry:
    | { range: AnalogRange; top: number; bottom: number }
    | undefined;
  for (let position = firstRow; position < lastRow; position++) {
    const item = displayRows[position];
    if (item.index === undefined) continue;
    const i = item.index,
      s = chosen[i];
    const rowHeight = rowOffsets[position + 1] - rowOffsets[position];
    const verticalScale = rowHeight / DEFAULT_ROW_HEIGHT;
    const waveHalfHeight = 9 * verticalScale;
    const valueFontSize = Math.round(
      Math.max(9, Math.min(18, 11 * verticalScale)),
    );
    ctx.font = valueFontSize + "px monospace";
    const y = timelineHeight + rowOffsets[position] - top,
      middle = y + rowHeight / 2,
      high = middle - waveHalfHeight,
      low = middle + waveHalfHeight,
      events = eventsForSignal(s);
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    ctx.moveTo(0, y + rowHeight);
    ctx.lineTo(width, y + rowHeight);
    ctx.stroke();
    const read = data[s.id];
    const traceStart = Math.max(start, read?.start ?? start);
    const traceEnd = Math.min(end, read ? readEnd(read) : start);
    const bins = visibleOverview(s.id, read);
    const hasOverview = !!bins?.length;
    if (s.real && read) {
      ctx.strokeStyle = s.highlight || colors[i % colors.length];
      const scale = s.analogScale;
      const custom = scaleOverview(s);
      const limits =
        scale?.mode === "manual"
          ? scale
          : custom
            ? overviewRange(overviews.get(overviewKey(custom)) ?? [])
            : undefined;
      const range = hasOverview
        ? bins[0][4]
          ? drawAnalogOverviewSamples(
              ctx,
              bins,
              start,
              end,
              x,
              high,
              low,
              limits,
            )
          : drawAnalogOverview(
              ctx,
              bins,
              (tick) => x(Math.max(start, Math.min(end, tick))),
              high,
              low,
              limits,
            )
        : drawAnalog(
            ctx,
            events,
            traceStart,
            traceEnd,
            x,
            high,
            low,
            s.id.startsWith("psfxl:") ||
              (s.definition?.op === "samples" && s.definition.linear),
            limits,
          );
      if (s === amplitudeTarget && low >= timelineHeight && high < height) {
        const axis = range ?? limits;
        if (axis) amplitudeGeometry = { range: axis, top: high, bottom: low };
      }
      if (range) {
        ctx.fillStyle = theme.foreground;
        const axisText = (value: number) =>
          Number(value.toPrecision(6)).toString();
        ctx.fillText(axisText(range.max), 4, high);
        if (range.min !== range.max) ctx.fillText(axisText(range.min), 4, low);
      }
    }
    if (!s.real && hasOverview) {
      ctx.strokeStyle = s.highlight || colors[i % colors.length];
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      for (const [first, last, min, max] of bins) {
        const left = x(Math.max(start, Number(first))),
          right = x(Math.min(end, Number(last)));
        const stable = min === max;
        if (!stable) {
          ctx.globalAlpha = 0.35;
          ctx.fillRect(left, high, Math.max(1, right - left), low - high);
          ctx.globalAlpha = 1;
        } else {
          const value = WaveSignal.project(min, s);
          const level = s.text ? middle : value === "1" ? high : value === "0" ? low : middle;
          ctx.moveTo(left, level);
          ctx.lineTo(right, level);
        }
      }
      ctx.stroke();
    }
    if (!s.real && !hasOverview) {
      let index = Math.max(0, valueAt(events, traceStart)),
        lastPixel = -2;
      for (; index < events.length; index++) {
        const [t, raw] = events[index];
        const v = WaveSignal.project(raw, s);
        if (Number(t) > traceEnd) break;
        const left = x(Math.max(traceStart, Number(t)));
        const right = x(
          Math.min(traceEnd, Number(events[index + 1]?.[0] ?? traceEnd)),
        );
        if (right < left) continue;
        const invalid = !s.text && /[xzuw-]/i.test(v),
          color = !s.text && /[xuw-]/i.test(v)
            ? theme.error
            : !s.text && /z/i.test(v)
              ? theme.warning
              : s.highlight || colors[i % colors.length];
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        if (right - left < 0.8 && Math.floor(left) === lastPixel) continue;
        lastPixel = Math.floor(left);
        ctx.beginPath();
        if (s.width === 1 && !s.text && !invalid) {
          const level = v === "1" || v === "H" ? high : low;
          ctx.moveTo(left, high);
          ctx.lineTo(left, low);
          ctx.moveTo(left, level);
          ctx.lineTo(right, level);
        } else {
          const bevel = Math.min(4, (right - left) / 2);
          ctx.moveTo(left, middle);
          ctx.lineTo(left + bevel, high);
          ctx.lineTo(right - bevel, high);
          ctx.lineTo(right, middle);
          ctx.lineTo(right - bevel, low);
          ctx.lineTo(left + bevel, low);
          ctx.closePath();
        }
        ctx.stroke();
        if ((s.text || s.width > 1 || /^[UWLH-]$/.test(v)) && right - left >= 10) {
          const decoded =
            showDecodedValues.checked &&
            s.decoder &&
            decodeWord(s.decoder, v, s.width);
          const value = decoded || formatSignal(raw, s),
            mode = s.displayRadix || radix;
          const compact = decoded
            ? decoded.split(" ", 1)[0]
            : (mode === "hex" || mode === "bin") &&
                s.notation !== "verilog" &&
                value.startsWith("0") &&
                /^[01]+$/.test(v)
              ? value.replace(/^0+(?=.)/, "")
              : undefined;
          drawBusLabel(
            ctx,
            value,
            left,
            right,
            middle,
            busLabelMode,
            compact,
            !!decoded,
          );
        }
      }
      if (s.decoder?.uart) {
        const frames = uartFrames(s);
        for (
          let index = firstUartFrameEndingAfter(frames, start);
          index < frames.length;
          index++
        ) {
          const frame = frames[index];
          if (frame.start >= end) break;
          const left = Math.max(0, x(frame.start)),
            right = Math.min(width, x(frame.end));
          ctx.fillStyle = frame.errors.length
            ? theme.error
            : s.highlight || colors[i % colors.length];
          drawBusLabel(
            ctx,
            uartFrameLabel(s.decoder, frame),
            left,
            right,
            middle,
            busLabelMode,
            undefined,
            true,
          );
        }
      }
    }
    if (
      !hasOverview &&
      read?.block.truncated &&
      read.start <= start &&
      readEnd(read) < end
    ) {
      const last = readEnd(read);
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = theme.warning;
      ctx.fillRect(
        Math.max(0, x(last)),
        y,
        width - Math.max(0, x(last)),
        rowHeight,
      );
      ctx.restore();
    }
    if (markersVisible && s.traceTick !== undefined) {
      const tick = BigInt(s.traceTick);
      if (tick >= windowStart && tick <= windowEnd) {
        const position = Math.max(1, Math.min(width - 1, x(plotTick(tick))));
        ctx.strokeStyle = ctx.fillStyle = s.highlight || theme.foreground;
        ctx.beginPath();
        ctx.moveTo(position, high);
        ctx.lineTo(position, low);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(position, high, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
  if (simulationBreakpoints.length && meta && meta.axis !== "frequency" && meta.axis !== "sweep") {
    const scale = Math.round(scaleSeconds(meta.scale) * 1e15);
    if (scale > 0) {
      const color = getComputedStyle(document.body)
        .getPropertyValue("--vscode-debugIcon-breakpointForeground").trim() || "#e05252";
      ctx.save();
      ctx.fillStyle = ctx.strokeStyle = color;
      for (const breakpoint of simulationBreakpoints) {
        if (!breakpoint.enabled || breakpoint.kind !== "absolute") continue;
        const tick = Number(breakpoint.timeFs) / scale;
        if (tick < start || tick > end) continue;
        const position = x(tick);
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(position, 11);
        ctx.lineTo(position, height);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(position, 8, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
  for (const [t, color, label] of [
    [cursorA, theme.cursorA, "A"],
    [cursorB, theme.cursorB, "B"],
  ] as const) {
    if (t == null || BigInt(t) < windowStart || BigInt(t) > windowEnd) continue;
    const position = x(plotTick(t));
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(position, 0);
    ctx.lineTo(position, height);
    ctx.stroke();
    ctx.fillText(label, position + 3, 30);
  }
  if (markersVisible) {
    for (const m of markers) {
      if (m.name === "B" || BigInt(m.time) < windowStart || BigInt(m.time) > windowEnd) continue;
      ctx.save();
      ctx.strokeStyle = m.color || colors[0];
      ctx.fillStyle = m.color || colors[0];
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x(plotTick(m.time)), 28);
      ctx.lineTo(x(plotTick(m.time)), height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x(plotTick(m.time)), 28, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  amplitude.update(amplitudeGeometry, timelineHeight);
  window.waveMarkers?.render();
  const bounds = $("transactionBoundaryLayer");
  if (transactionBoundaries.length || bounds.childElementCount) {
    bounds.replaceChildren(...transactionBoundaries.flatMap(({ tick, label, caption }, index) => {
      if (tick < windowStart || tick > windowEnd) return [];
      const position = Math.min(x(plotTick(tick)), width - 1);
      const guide = document.createElement("div");
      guide.className = "transactionBoundary";
      guide.dataset.tick = String(tick);
      guide.style.left = position + "px";
      const text = document.createElement("span");
      text.textContent = caption;
      text.setAttribute("aria-label", label + " · " + timeLabel(tick));
      text.classList.toggle("alignLeft", width - position < 46 || (index === 0 && position >= 46));
      if (index === 1 && width < 180) text.style.top = "15px";
      guide.append(text);
      return [guide];
    }));
  }
  if (!chosen.length) {
    ctx.fillStyle = theme.foreground;
    ctx.fillText(
      localize(
        "双击左侧信号添加波形 · 在 RTL 中右键 Add Selected Signal to Wave",
      ),
      20,
      65,
    );
  }
}
function source(target = "declaration") {
  const s = chosen[active];
  if (s)
    vscode.postMessage({
      type: "source",
      id: s.id,
      scope: s.scope,
      name: s.name,
      target,
    });
}
function postRtlTrace(
  signal: Signal | undefined,
  mode: SignalTraceMode | XTraceMode,
  followContinuations = false,
) {
  if (!signal || signal.definition)
    return status(localize("请选择一条 RTL 波形信号。"), "warn");
  vscode.postMessage({
    type: "rtlTrace",
    signal:
      signal.scope +
      "." +
      WaveSignal.label({ ...signal, displayName: undefined }),
    mode,
    ...(mode === "liveReport" || mode === "liveXCauses" || mode === "contentionRange" || mode === "vcsWatches"
      ? {} : { tick: String(cursorA) }),
    ...(followContinuations ? { followContinuations } : {}),
  });
}

const scaleDialog = $("analogScaleDialog");
const scaleMode = $("analogScaleMode");
let scaleTarget: Signal | undefined;
function updateScaleFields() {
  const manual = $("analogScaleManual"),
    window = $("analogScaleWindow");
  manual.hidden = manual.disabled = scaleMode.value !== "manual";
  window.hidden = window.disabled = scaleMode.value !== "window";
  $("analogScaleError").textContent = "";
}
function editAnalogScale() {
  const signal = chosen[active];
  if (!signal?.real) return status(localize("请选择一条实数波形。"), "warn");
  scaleTarget = signal;
  const scale = signal.analogScale;
  scaleMode.value = scale?.mode ?? "viewport";
  $("analogScaleTitle").textContent = localize(
    "模拟纵轴 · {0}",
    WaveSignal.label(signal),
  );
  $("analogScaleMin").value = scale?.mode === "manual" ? String(scale.min) : "";
  $("analogScaleMax").value = scale?.mode === "manual" ? String(scale.max) : "";
  $("analogScaleTimeUnit").textContent = localize(
    "时间窗（{0}）",
    displayScale || meta?.scale || "tick",
  );
  $("analogScaleStart").value = displayWaveTick(scale?.mode === "window" ? scale.start : windowStart, displayFactor);
  $("analogScaleEnd").value = displayWaveTick(scale?.mode === "window" ? scale.end : windowEnd, displayFactor);
  updateScaleFields();
  scaleDialog.showModal();
}
scaleMode.onchange = updateScaleFields;
$("analogScaleCancel").onclick = () => scaleDialog.close();
$("analogScaleForm").onsubmit = (event) => {
  event.preventDefault();
  const signal = scaleTarget;
  if (!signal || !chosen.includes(signal) || !meta) return scaleDialog.close();
  const error = $("analogScaleError");
  switch (scaleMode.value) {
    case "manual": {
      const min = $("analogScaleMin").valueAsNumber,
        max = $("analogScaleMax").valueAsNumber;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
        error.textContent = localize("请输入有限数值，且上限必须大于下限。");
        return;
      }
      signal.analogScale = { mode: "manual", min, max };
      break;
    }
    case "window": {
      const first = displayToWaveTick($("analogScaleStart").value.trim(), displayFactor);
      const last = displayToWaveTick($("analogScaleEnd").value.trim(), displayFactor);
      if (
        first === undefined ||
        last === undefined ||
        first >= last ||
        first < BigInt(meta.start) ||
        last > BigInt(meta.end)
      ) {
        error.textContent = localize("请选择波形范围内有效的起止时间。");
        return;
      }
      signal.analogScale = { mode: "window", start: waveTick(first), end: waveTick(last) };
      break;
    }
    case "cursors":
      if (cursorB === null || cursorA === cursorB) {
        error.textContent = localize("请先设置两个不同位置的游标。");
        return;
      }
      signal.analogScale = { mode: "cursors" };
      break;
    default:
      delete signal.analogScale;
  }
  scaleDialog.close();
  request();
};

function action(name) {
  if (
    [
      "openWaveform",
      "openRecent",
      "selectDecoder",
      "editDecoderConfig",
      "runScript",
      "saveProject",
      "openProject",
      "configureRtlBinding",
      "exportClip",
      "dockWave",
      "showTclConsole",
      "selectBackend",
      "undockWave",
    ].includes(name)
  ) {
    vscode.postMessage({ type: name });
    return;
  }
  if (name === "console") {
    $("console").open = true;
    $("commandInput").focus();
    return;
  }
  if (!meta) return;
  const len = end - start;
  if (name === "fit")
    setAbsoluteWindow(BigInt(meta.start), BigInt(meta.end));
  else if (name === "in") zoom(0.5);
  else if (name === "out") zoom(2);
  else if (name === "left") setWindow(start - len * 0.3, end - len * 0.3);
  else if (name === "right") setWindow(start + len * 0.3, end + len * 0.3);
  else if (name === "remove") {
    const keys = new Set(selectedSignals().map(key));
    chosen = chosen.filter((s) => !keys.has(key(s)) && !keys.has(s.parentBus));
    selectedKeys.clear();
    active = Math.min(active, Math.max(0, chosen.length - 1));
    request();
  } else if (name === "between") {
    if (cursorB !== null && cursorA !== cursorB)
      zoomBetweenCursors();
  } else if (name === "source") source();
  else if (name === "rtlTraceSchematic" || name === "rtlReportPath")
    vscode.postMessage({ type: name });
  else if (
    name === "rtlSchematic" ||
    name === "rtlSchematicLoads" ||
    name === "rtlSchematicModule" ||
    name === "rtlSchematicTop"
  ) {
    const signal = chosen[active];
    if (name === "rtlSchematicTop") {
      vscode.postMessage({ type: "rtlModuleSchematic" });
      return;
    }
    if (!signal || signal.definition)
      return status(localize("请选择一条 RTL 波形信号。"), "warn");
    const fullname = [
      signal.scope,
      WaveSignal.label({ ...signal, displayName: undefined }),
    ]
      .filter(Boolean)
      .join(".");
    if (name === "rtlSchematicModule")
      vscode.postMessage({ type: "rtlModuleSchematic", signal: fullname });
    else
      vscode.postMessage({
        type: "rtlSchematic",
        direction: name === "rtlSchematicLoads" ? "loads" : "drivers",
        signal: fullname,
        tick: String(cursorA),
      });
  } else if (name.startsWith("measure-")) {
    const operation = name.slice("measure-".length) as Measurement;
    const signals = selectedSignals();
    if (!signals.length)
      return status(localize("请先选择要测量的信号。"), "warn");
    const button = document.querySelector<HTMLButtonElement>(
      '#measurementMenu [data-action="' + name + '"]',
    );
    const message = measurements.add(
      operation,
      button?.textContent || localize("波形测量"),
      signals,
    );
    if (message) status(message, "warn");
  } else if (name.startsWith("math-")) {
    const selected = selectedSignals();
    if (!selected.length) return status(localize("请先选中输入波形。"), "warn");
    vscode.postMessage({
      type: "waveMath",
      operation: name.slice("math-".length),
      signals: selected.map(({ id, name, scope, bitOffset, unit }) => ({
        id,
        name,
        scope,
        bitOffset,
        unit,
      })),
      range:
        cursorB !== null && cursorA !== cursorB
          ? cursorRange(cursorA, cursorB).map(String)
          : undefined,
    });
  } else if (name === "analogScale") {
    editAnalogScale();
  } else if (name === "analogThreshold" || name === "analogUnit") {
    const signal = chosen[active];
    if (!signal?.real) return status(localize("请选择一条实数波形。"), "warn");
    vscode.postMessage({
      type: "analogOperation",
      id: signal.id,
      scope: signal.scope,
      name: signal.name,
      operation: name === "analogUnit" ? "unit" : "threshold",
      unit: signal.unit,
    });
  } else if (name === "traceSignalReport") {
    postRtlTrace(chosen[active], "report");
  } else if (name === "traceRecordedReport") {
    postRtlTrace(chosen[active], "recordedReport");
  } else if (name === "traceLiveReport") {
    postRtlTrace(chosen[active], "liveReport");
  } else if (name === "traceXCauses" || name === "traceLiveXCauses") {
    postRtlTrace(chosen[active], name === "traceXCauses" ? "xCauses" : "liveXCauses");
  } else if (name === "traceContentionByTimeRange") {
    postRtlTrace(chosen[active], "contentionRange");
  } else if (name === "exportSignalReport") {
    postRtlTrace(chosen[active], "exportReport");
  } else if (name === "exportReachableTrace") {
    postRtlTrace(chosen[active], "exportReachable");
  } else if (name === "exportVcsWatches") {
    postRtlTrace(chosen[active], "vcsWatches");
  } else if (
    name === "traceDrivers" ||
    name === "traceStaticContinuations" ||
    name === "traceLoads" ||
    name === "traceLoadContinuations" ||
    name === "traceContext" ||
    name === "traceContinuations" ||
    name === "traceRecordedContext" ||
    name === "traceExecution"
  ) {
    postRtlTrace(
      chosen[active],
      name === "traceLoads" || name === "traceLoadContinuations"
        ? "loads"
        : name === "traceContext" || name === "traceContinuations"
          ? "context"
          : name === "traceRecordedContext"
            ? "recordedContext"
            : name === "traceExecution"
              ? "execution"
              : "drivers",
      name === "traceContinuations" ||
        name === "traceStaticContinuations" ||
        name === "traceLoadContinuations",
    );
  } else if (name === "attachKdb") vscode.postMessage({ type: "attachKdb" });
  else if (name === "instance" || name === "definition") source(name);
  else if (name === "expandBus") {
    expandBus();
    return 1;
  }
  if (name === "collapseBus") {
    collapseBus();
    return 1;
  }
  if (name === "next" || name === "prev") {
    const events = chosen[active] ? eventsForSignal(chosen[active]) : [];
    const next =
      name === "next"
        ? events.find((e) => plotOrigin + BigInt(e[0]) > BigInt(cursorA))
        : events.findLast((e) => plotOrigin + BigInt(e[0]) < BigInt(cursorA));
    if (next && Number(next[0]) >= start && Number(next[0]) <= end) {
      cursorA = waveTick(plotOrigin + BigInt(next[0]));
      persist();
      render();
      return cursorA;
    } else {
      status(
        localize("当前已读取窗口内没有更多边沿；平移窗口或在截断时放大。"),
        "warn",
      );
      return null;
    }
  }
}
document
  .querySelectorAll<HTMLButtonElement>("[data-action]")
  .forEach((b) => (b.onclick = () => action(b.dataset.action)));
$("search").oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(
    () => setCatalog($("search").value, true),
    180,
  );
};
$("radix").onchange = (e) => {
  radix = (e.target as HTMLInputElement)
    .value as import("../shared/protocol").Radix;
  for (const s of selectedSignals())
    s.displayRadix = radix as import("../shared/protocol").Radix;
  persist();
  render();
};
const canvas = $("canvas");
canvas.onpointerdown = (e) => {
  canvas.focus();
  canvas.setPointerCapture(e.pointerId);
  const rect = canvas.getBoundingClientRect();
  if (e.button === 1 || e.button === 2) {
    pan = { x: e.clientX, start, end };
    e.preventDefault();
    return;
  }
  const t = Math.round(
    start + ((e.clientX - rect.left) / rect.width) * (end - start),
  );
  if (e.shiftKey) cursorB = viewportTick(t);
  else cursorA = viewportTick(t);
  persist();
  render();
};
canvas.onpointerup = (e) => {
  if (pan) {
    const shift =
      ((pan.x - e.clientX) / canvas.clientWidth) * (pan.end - pan.start);
    setWindow(pan.start + shift, pan.end + shift);
    pan = null;
  }
};
canvas.onpointercancel = () => {
  pan = null;
};
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.addEventListener(
  "wheel",
  (e) => {
    if (!meta) return;
    const factor =
        e.deltaMode === 1 ? rowHeight : e.deltaMode === 2 ? viewportHeight : 1,
      delta = e.deltaY * factor,
      dx = e.deltaX * factor;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoom(
        e.deltaY > 0 ? 1.4 : 1 / 1.4,
        (e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth,
        true,
      );
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      const shift =
        ((end - start) * (dx || delta)) / Math.max(1, canvas.clientWidth);
      setWindow(start + shift, end + shift, true);
    }
  },
  { passive: false },
);
document.addEventListener("keydown", (e) => {
  if (
    ["INPUT", "SELECT", "TEXTAREA"].includes(
      (e.target as HTMLElement).tagName,
    ) ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  const names = {
    f: "fit",
    F: "fit",
    "+": "in",
    "=": "in",
    "-": "out",
    "[": "prev",
    "]": "next",
    ArrowLeft: "left",
    ArrowRight: "right",
    Delete: "remove",
  };
  if (names[e.key]) {
    e.preventDefault();
    action(names[e.key]);
  }
});
let kdbScope = "",
  kdbRows = [];
const kdbSpace = document.createElement("div"),
  kdbViewport = document.createElement("div");
kdbSpace.id = "kdbSpace";
kdbViewport.id = "kdbViewport";
$("kdbTree").append(kdbSpace, kdbViewport);
function renderKdb() {
  const box = $("kdbTree"),
    height = Math.max(28, box.clientHeight);
  kdbSpace.style.height = Math.max(28, kdbRows.length * 28) + "px";
  kdbViewport.style.top = box.scrollTop + "px";
  kdbViewport.style.height = height + "px";
  kdbViewport.replaceChildren();
  for (
    let i = Math.max(0, Math.floor(box.scrollTop / 28) - OVERSCAN);
    i <
    Math.min(
      kdbRows.length,
      Math.ceil((box.scrollTop + height) / 28) + OVERSCAN,
    );
    i++
  ) {
    const item = kdbRows[i],
      button = document.createElement("button");
    button.style.top = i * 28 - box.scrollTop + "px";
    button.textContent = `▸ ${item.fullname.split(".").at(-1)} · ${item.module || item.kind}`;
    button.title = item.fullname;
    button.onclick = () =>
      vscode.postMessage({ type: "kdbChildren", scope: item.fullname });
    kdbViewport.append(button);
  }
  if (!kdbRows.length) kdbViewport.textContent = localize("当前实例没有子实例");
}
$("kdbTree").addEventListener(
  "scroll",
  () => requestAnimationFrame(renderKdb),
  { passive: true },
);
new ResizeObserver(() => requestAnimationFrame(renderKdb)).observe(
  $("kdbTree"),
);
$("kdbUp").onclick = () => {
  vscode.postMessage({ type: "kdbParent", scope: kdbScope });
};
$("kdbDefinition").onclick = () => {
  if (kdbScope)
    vscode.postMessage({
      type: "kdbSource",
      scope: kdbScope,
      target: "definition",
    });
};
$("tracks").addEventListener(
  "scroll",
  () => {
    persist();
    scheduleViewport();
  },
  { passive: true },
);
new ResizeObserver(scheduleViewport).observe($("tracks"));
function setRowHeight(height: number) {
  const tracks = $("tracks");
  const topRow = rowAtPixel(tracks.scrollTop);
  const fraction =
    (tracks.scrollTop - rowOffsets[topRow]) /
    (rowOffsets[topRow + 1] - rowOffsets[topRow] || 1);
  rowHeight = normalizeRowHeight(height);
  clearWaveHover?.();
  applyTrackLayout();
  if (meta) {
    rebuildRows();
    render();
    tracks.scrollTop =
      (rowOffsets[topRow] ?? 0) +
      fraction * (rowOffsets[topRow + 1] - rowOffsets[topRow] || 0);
  }
  persist();
}
const singleHeight = $("signalHeight") as HTMLInputElement;
function updateHeightInput() {
  const signal = chosen[active];
  singleHeight.disabled = !signal;
  if (document.activeElement !== singleHeight)
    singleHeight.value = signal?.rowHeight?.toString() ?? "";
}
singleHeight.onchange = () => {
  const signal = chosen[active];
  if (!signal || !singleHeight.validity.valid) return;
  signal.rowHeight = singleHeight.value
    ? normalizeRowHeight(singleHeight.valueAsNumber)
    : undefined;
  request();
};
rowHeightSlider.oninput = () => setRowHeight(rowHeightSlider.valueAsNumber);
function setBusLabelMode(value: unknown) {
  busLabelMode = value === "full" ? "full" : "auto";
  $("busLabelMode").value = busLabelMode;
}
$("busLabelMode").value = busLabelMode;
$("busLabelMode").onchange = () => updateBusLabels($("busLabelMode").value);
function updateBusLabels(value: unknown) {
  setBusLabelMode(value);
  persist();
  if (meta) draw();
}
const waveSplit = $("waveSplit");
function setNamesFraction(value: number | undefined) {
  namesFraction = normalizeNamesFraction(value);
  clearWaveHover?.();
  applyTrackLayout();
  scheduleViewport();
  persist();
}
waveSplit.onpointerdown = (event) => {
  if (event.button !== 0) return;
  waveSplit.setPointerCapture(event.pointerId);
  event.preventDefault();
};
waveSplit.onpointermove = (event) => {
  if (!waveSplit.hasPointerCapture(event.pointerId)) return;
  const bounds = $("trackContent").getBoundingClientRect();
  setNamesFraction((event.clientX - bounds.left) / bounds.width);
};
waveSplit.ondblclick = () => setNamesFraction(undefined);
waveSplit.onkeydown = (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const ratio = $("names").clientWidth / $("trackContent").clientWidth;
  setNamesFraction(ratio + (event.key === "ArrowRight" ? 0.025 : -0.025));
};
new ResizeObserver(() => renderCatalog()).observe($("tree"));
window.addEventListener("message", async (e) => {
  const msg = e.data;
  if (msg.type === "metadata") {
    overviews.clear();
    viewportOverviews.clear();
    overviewFlight = undefined;
    uartReads.clear();
    uartFlight = undefined;
    measurements.invalidate();
    meta = msg;
    $("liveEditorBar").hidden = !msg.live;
    showLiveState(msg.liveState);
    data = {};
    cursorValues = {};
    inflight = null;
    cursorFlight = null;
    $("file").textContent = msg.title;
    $("backend").textContent =
      `${msg.backendLabel || msg.backend} · Vide ${msg.vide || localize("未安装")}`;
    document.querySelector<HTMLButtonElement>(
      '[data-action="selectBackend"]',
    ).disabled = !msg.canSelectBackend;
    plotOrigin = 0n;
    installWindow(...fittedWindow(BigInt(saved.start ?? msg.start), BigInt(saved.end ?? msg.end)));
    cursorA = saved.cursorA ?? waveTick(BigInt(msg.start));
    cursorB = saved.cursorB ?? null;
    radix = saved.radix || "hex";
    $("radix").value = radix;
    markers = saved.markers || [];
    displayScale = saved.displayScale || null;
    displayFactor = saved.displayFactor || 1;
    chosen = [];
    if (saved.chosen?.length)
      vscode.postMessage({
        type: "restore",
        signals: saved.chosen.slice(0, MAX_SIGNALS),
        virtualDefinitions,
      });
    else if (msg.live) {
      chosen = msg.signals.filter((signal: Signal) => signal.supported);
      publishProjectState(true);
    } else publishProjectState(true);
    renderTree();
    request();
  } else if (msg.type === "liveSamples" && meta) {
    const previous = BigInt(meta.end);
    const latest = parseWaveTick(msg.end);
    if (latest === undefined || latest < previous) return;
    // Deliver pending user edits before applying simulation-driven view changes.
    if (projectTimer !== undefined) publishProjectState();
    meta = { ...meta, end: msg.end };
    if (msg.added?.length) {
      meta.total = msg.total;
      meta.signals = [...meta.signals, ...msg.added];
      catalog.pages.clear();
      catalog.flight = null;
      catalog.revision = ++searchRequest;
      catalog.total = catalog.query ? 0 : meta.total;
      renderTree();
      addSignals(msg.added);
    }
    if (msg.liveLayout) applyLiveSignalLayout(msg.liveLayout);
    if (msg.added?.length || msg.liveLayout) rebuildRows();
    showLiveState(msg.state, msg.timeSlotEntry, msg.signalChangeTick);
    if (msg.changed) {
      for (const [id, read] of Object.entries(data))
        if (absoluteTick(read.end) >= previous) delete data[id];
      inflight = cursorFlight = null;
      cursorValues = {};
      overviews.clear();
      viewportOverviews.clear();
      overviewFlight = undefined;
      uartReads.clear();
      uartFlight = undefined;
      measurements.invalidate();
      for (const [id, lane] of decoderLanes) {
        if (lane.pending && lane.pending.last > previous) {
          cancelDecoder(id);
          lane.key = undefined;
        }
        if (lane.cached && lane.cached.last > previous) {
          lane.cached = undefined;
          lane.key = undefined;
        }
      }
    }
    const followed = followLiveEnd(previous);
    if (followed || latest !== previous || msg.added?.length || msg.liveLayout) persist(true);
    render();
  } else if (msg.type === "dockVisibility") {
    document.body.classList.toggle("wave-docked", msg.docked);
    (document.getElementById("dockedNotice") as HTMLElement).hidden =
      !msg.docked;
  } else if (msg.type === "backendChanged" || msg.type === "dockState") {
    overviews.clear();
    viewportOverviews.clear();
    overviewFlight = undefined;
    uartReads.clear();
    uartFlight = undefined;
    measurements.invalidate();
    meta = msg;
    $("liveEditorBar").hidden = !msg.live;
    showLiveState(msg.liveState);
    $("file").textContent = msg.title;
    $("backend").textContent =
      `${msg.backendLabel || msg.backend} · Vide ${msg.vide || localize("未安装")}`;
    data = {};
    inflight = cursorFlight = null;
    cursorValues = {};
    catalog.pages.clear();
    catalog.flight = null;
    catalog.revision = ++searchRequest;
    catalog.total = catalog.query ? 0 : meta.total;
    renderTree();
    if (msg.type === "dockState") {
      kdbScope = msg.scope || "";
      $("kdbState").textContent = msg.kdb
        ? localize("已接入 · {0}", msg.kdb)
        : localize("未接入设计数据库");
      window.waveWorkflow?.scope(kdbScope);
    }
    if (msg.view)
      await uiAction(
        "restoreView",
        msg.type === "dockState"
          ? { ...msg.view, projectBaseline: true, dockSelection: msg.selection }
          : msg.view,
      );
    if (msg.live) {
      if (followLiveEnd(BigInt(meta.end))) persist(true);
      render();
    }
  } else if (msg.type === "ui") {
    try {
      const result = await uiAction(msg.action, msg.payload || {});
      vscode.postMessage({ type: "uiResult", id: msg.id, result });
    } catch (e) {
      vscode.postMessage({ type: "uiResult", id: msg.id, error: e.message });
    }
  } else if (msg.type === "sidebarVisibility") {
    document.body.classList.toggle("sidebar-connected", msg.visible);
    if (msg.visible && !document.body.dataset.sidebarLayout) {
      $("catalogPanel").open = false;
      document.body.dataset.sidebarLayout = "1";
    }
  } else if (msg.type === "waveMeasurement") {
    measurements.receive(msg);
  } else if (msg.type === "analogUnit") {
    const signal = WaveSignal.findRow(chosen, msg.signal);
    if (signal?.real) {
      signal.unit = msg.unit || undefined;
      request();
    }
  } else if (msg.type === "virtualCreated") {
    virtualDefinitions = msg.definitions;
    add(msg.signal);
  } else if (msg.type === "sidebarAdd") {
    if (msg.reveal !== undefined && msg.reveal !== protocolReveal) return;
    await uiAction("addSignals", { signals: msg.signals });
    if (msg.focusSignals?.length && msg.reveal === protocolReveal)
      await uiAction("selectSignals", {
        signals: msg.focusSignals,
        reveal: true,
      });
    if (msg.editAnnotation && msg.signals.length) {
      await uiAction("selectSignals", {
        signals: msg.signals.slice(0, 1),
        reveal: true,
      });
      window.waveWorkflow?.editAnnotation();
    }
  } else if (msg.type === "waveDecoderResult") {
    const lane = decoderLanes.get(msg.instanceId);
    if (lane && msg.request === lane.request) {
      const pending = lane.pending;
      if (!pending) return;
      lane.pending = undefined;
      const first = windowStart,
        last = windowEnd === BigInt(meta.end) ? windowEnd + 1n : windowEnd;
      if (
        (msg.error || msg.decoded.truncated) &&
        !pending.exact &&
        (pending.first !== first || pending.last !== last)
      ) {
        const instance = decoderInstances.find(
          (i) => i.instanceId === msg.instanceId,
        );
        if (instance)
          queueDecoder(lane, instance, pending.config, first, last, true);
      } else if (msg.error) lane.status.textContent = msg.error;
      else {
        lane.cached = { ...pending, result: msg.decoded };
        lane.view.update(sliceDecoderWindow(msg.decoded, first, last));
        if (decoderInstances.some((i) => i.anchor)) {
          rebuildRows();
          render();
        }
      }
    }
  } else if (msg.type === "scopeSelected") {
    window.waveWorkflow?.scope(msg.scope);
  } else if (msg.type === "commandLog") {
    appendLog(msg.text);
  } else if (msg.type === "kdbAttached") {
    $("kdbState").textContent = localize("已接入 · {0}", msg.path);
  } else if (msg.type === "kdbDetached") {
    $("kdbState").textContent = localize("未接入设计数据库");
    kdbScope = "";
    kdbRows = [];
    renderKdb();
  } else if (msg.type === "kdbHierarchy") {
    kdbScope = msg.scope;
    kdbRows = msg.children;
    $("kdbTree").scrollTop = 0;
    $("kdbState").textContent = kdbScope || localize("顶层实例");
    renderKdb();
  } else if (msg.type === "searchResult") {
    if (
      catalog.flight?.revision === msg.request &&
      catalog.flight.page * CATALOG_PAGE === (msg.offset || 0)
    )
      catalog.flight = null;
    if (msg.request === catalog.revision) {
      catalog.total = msg.total;
      catalog.pages.set(
        Math.floor((msg.offset || 0) / CATALOG_PAGE),
        msg.signals,
      );
      while (catalog.pages.size > 8)
        catalog.pages.delete(catalog.pages.keys().next().value);
    }
    renderCatalog();
  } else if (msg.type === "restore") {
    chosen = msg.signals.filter((s) => s.supported);
    publishProjectState(true);
    window.waveWorkflow?.scope(saved.scope || chosen[active]?.scope || "");
    request();
    $("tracks").scrollTop = saved.scrollTop || 0;
    scheduleViewport();
  } else if (msg.type === "projectSaved") {
    const current = signatureOf(snapshot());
    if (current === signatureOf(msg.view)) {
      publishProjectState(true);
    } else if (meta?.live && msg.editRevision === liveEditRevision && current === projectSignature) {
      // Only automatic updates have arrived since the saved snapshot.
      projectDirty = false;
    } else {
      projectSignature = signatureOf(msg.view);
      projectTimer ??= window.setTimeout(publishProjectState, 100);
    }
  } else if (msg.type === "overview") {
    if (!overviewFlight || msg.request !== overviewFlight.request) return;
    const bins = msg.error ? null : plotOverview(msg.result);
    overviews.set(overviewFlight.key, bins);
    const { range } = overviewFlight;
    if (
      prefetchTime &&
      range.bins > 1 &&
      bins?.length &&
      retainedIds.has(range.signal)
    ) {
      const recent = (viewportOverviews.get(range.signal) ?? []).filter(
        (entry) =>
          entry.range.start !== range.start || entry.range.end !== range.end,
      );
      viewportOverviews.set(range.signal, [
        { range, bins },
        ...recent.slice(0, 2),
      ]);
    }
    // Keep the current viewport and recent autoscale requests without
    // retaining a separate overview for every pan through the file.
    if (overviews.size > 160) overviews.delete(overviews.keys().next().value);
    overviewFlight = undefined;
    scheduleViewport();
  } else if (msg.type === "data") {
    if (uartFlight && msg.request === uartFlight.request) {
      const { id, through } = uartFlight;
      uartFlight = undefined;
      const block = msg.result[id] as Block;
      if (block) uartReads.set(id, { through, block: plotBlock(block), decoded: new WeakMap() });
      render();
      return;
    }
    if (cursorFlight && msg.request === cursorFlight.request) {
      const flight = cursorFlight;
      cursorFlight = null;
      if (flight.time === cursorA) {
        for (const [id, block] of Object.entries(msg.result as QueryResult))
          if (retainedIds.has(id))
            cursorValues[id] = {
              time: cursorA,
              value: block.truncated ? undefined : block.events.at(-1)?.[1],
            };
      }
      render();
      return;
    }
    if (!inflight || msg.request !== inflight.request) return;
    const range = inflight;
    if (range.start <= end && range.end >= start) {
      for (const [id, block] of Object.entries(msg.result as QueryResult)) {
        if (!retainedIds.has(id)) continue;
        const refill = range.refill && range.start <= start && range.end >= end;
        if (!refill && !needsData(id)) continue;
        data[id] = { start: range.start, end: range.end, block: plotBlock(block) };
      }
    }
    inflight = null;
    scheduleViewport();
  } else if (msg.type === "error") {
    if (uartFlight && msg.request === uartFlight.request) {
      const { id, through } = uartFlight;
      uartFlight = undefined;
      uartReads.set(id, {
        through,
        block: { events: [], truncated: true },
        decoded: new WeakMap(),
      });
    }
    if (String(msg.request).startsWith("hover:")) return;
    status(msg.message, "error");
    if (!msg.origin || msg.origin === "query" || msg.origin === "ready") {
      inflight = null;
      cursorFlight = null;
      for (const p of dataWaiters.splice(0)) p.reject(new Error(msg.message));
    }
  } else if (msg.type === "add") {
    window.waveWorkflow?.scope(msg.signal.scope);
    add(msg.signal);
  }
});
const dataWaiters = [];
function waitData() {
  return neededIds.some(needsData)
    ? new Promise((resolve, reject) => dataWaiters.push({ resolve, reject }))
    : Promise.resolve();
}
function appendLog(text) {
  const log = $("commandLog");
  log.textContent = (log.textContent + "\n" + text).slice(-20000);
  log.scrollTop = log.scrollHeight;
}
function viewportTick(value: number) {
  if (!meta) return value;
  const tick = absoluteTick(value);
  const first = BigInt(meta.start);
  const last = BigInt(meta.end);
  return waveTick(tick < first ? first : tick > last ? last : tick);
}

function addSignals(signals: Signal[], clear = false) {
  if (clear) {
    expandedBuses.clear();
    groupParents.clear();
    groupOrder = [];
    activeGroup = "";
    collapsedGroups.clear();
  }
  const next = clear ? [] : [...chosen];
  const keys = new Set(next.map(key));
  let lastAdded: number | undefined;
  for (const signal of signals) {
    const signalKey = key(signal);
    if (keys.has(signalKey)) continue;
    lastAdded = next.length;
    next.push({ ...signal, group: signal.group ?? (activeGroup || undefined) });
    keys.add(signalKey);
  }
  if (next.length > MAX_SIGNALS)
    throw new Error(localize("已达到 100000 个已添加信号的会话上限"));
  chosen = next;
  if (lastAdded !== undefined || clear) {
    active = lastAdded ?? 0;
    selectedKeys = new Set(chosen[active] ? [key(chosen[active])] : []);
    activateSignalGroup(chosen[active]);
  }
}

function snapshot(): WaveState & { chosen: Signal[] } {
  return {
    virtualDefinitions,
    signalFilter,
    expandedBuses: [...expandedBuses],
    groupOrder,
    groupParents: [...groupParents],
    protocolLayout: { ...protocols.layout },
    collapsedGroups: [...collapsedGroups],
    activeGroup,
    chosen,
    radix,
    start: viewportTick(start),
    end: viewportTick(end),
    cursorA,
    cursorB,
    markers,
    ...(simulationBreakpoints.length ? { simulationBreakpoints } : {}),
    markersVisible,
    tooltipEnabled,
    showInlineTags: showInlineTags.checked,
    tagStyle: tagStyle(waveTagStyle.value),
    tagColors,
    showDecodedValues: showDecodedValues.checked,
    ...(decoderInstances.length ? { decoderInstances } : {}),
    ...(uvmSequenceTracks.length ? { uvmSequenceTracks } : {}),
    busLabelMode,
    rowHeight,
    namesFraction,
    valueFraction,
    scrollTop: $("tracks").scrollTop,
    displayScale,
    displayFactor,
  };
}
async function uiAction(name, p) {
  if (name === "snapshot") return snapshot();
  if (name === "projectSnapshot") {
    if (projectTimer !== undefined) publishProjectState();
    return { view: snapshot(), editRevision: meta?.live ? liveEditRevision : undefined };
  }
  if (name === "addUvmSequenceTracks") {
    uvmSequenceTracks = mergeUvmSequenceTracks(uvmSequenceTracks, readUvmSequenceTracks(p.tracks));
    publishProjectState();
    request();
    return snapshot();
  }
  if (name === "selectUvmSequenceExecution") {
    const track = uvmSequenceTracks.find(track => uvmSequenceTrackKey(track) === p.track);
    const execution = track?.executions.find(event => event.id === p.id);
    if (!execution || !meta) return false;
    selectedUvmExecution = { track: p.track, id: p.id };
    highlightUvmExecution();
    if (p.position) {
      const scale = femtosecondsPerTick(meta.scale);
      const alignedTick = (fs: string | undefined) => {
        if (fs === undefined) return undefined;
        const physical = BigInt(fs);
        const tick = physical / scale;
        return physical % scale === 0n && tick >= BigInt(meta.start) && tick <= BigInt(meta.end)
          ? String(tick) : undefined;
      };
      const start = alignedTick(execution.startFs);
      await uiAction("markTransactionBoundaries", { start, end: alignedTick(execution.endFs) });
      if (start !== undefined) await uiAction("cursor", { time: start, reveal: true });
    }
    return true;
  }
  if (name === "markTransactionBoundaries") {
    const startTick = parseWaveTick(p.start);
    const endTick = parseWaveTick(p.end);
    transactionBoundaries = startTick === undefined ? [] : [{
      tick: startTick,
      label: localize(endTick === startTick ? "Transaction time" : "Transaction start"),
      caption: localize(endTick === startTick ? "Instant" : "Start"),
    }];
    if (endTick !== undefined && startTick !== undefined && endTick > startTick)
      transactionBoundaries.push({ tick: endTick, label: localize("Transaction end"), caption: localize("End") });
    draw();
    return true;
  }
  if (name === "setProtocolVerificationLink") {
    const instances = decoderInstances.map(instance =>
      instance.instanceId === p.instanceId ? { ...instance, verificationLink: p.link } : instance);
    if (!validDecoderInstances(instances)) throw Error("Invalid verification link.");
    decoderInstances = instances;
    publishProjectState();
    persist();
    return snapshot();
  }
  if (name === "selectProtocolTransaction") {
    const lane = decoderLanes.get(p.instanceId);
    if (!lane) return false;
    lane.view.selectLinked(p.key, BigInt(p.start), BigInt(p.end));
    return true;
  }
  if (name === "simulationBreakpoints") {
    simulationBreakpoints = p.items;
    publishProjectState();
    persist();
    draw();
    return 1;
  }
  if (name === "decoderAttach") {
    const instances = [...decoderInstances, p];
    if (!validDecoderInstances(instances))
      throw Error(localize("无效的解码实例。"));
    decoderInstances = instances;
    scheduleDecoder(p.instanceId);
    publishProjectState();
    return { instance: p };
  }
  if (name === "decoderDetach") {
    const id = p?.instanceId ?? decoderInstances.at(-1)?.instanceId;
    if (id) detachDecoder(id);
    return { detached: !!id };
  }
  if (name === "decoderReload") {
    const id = p?.instanceId ?? decoderInstances.at(-1)?.instanceId;
    if (id) scheduleDecoder(id);
    return { reloaded: !!id };
  }
  if (name === "decoderStatus")
    return {
      instances: decoderInstances.map((instance) => ({
        instance,
        status:
          decoderLanes.get(instance.instanceId!)?.status.textContent ?? "",
      })),
    };
  if (name === "decoderRefresh") {
    for (const { instanceId } of decoderInstances) scheduleDecoder(instanceId);
    return;
  }
  if (name === "tagAppearance") {
    if (p.style !== undefined) waveTagStyle.value = tagStyle(p.style);
    if (
      typeof p.tag === "string" &&
      isTagColor(p.color) &&
      chosen.some((signal) => signal.annotation?.tags.includes(p.tag))
    ) {
      tagColors = { ...tagColors, [p.tag]: p.color };
    }
    persist();
    if (meta) render();
    return 1;
  }
  if (name === "activeSignal") return chosen[active] || null;
  if (name === "setDecoder" || name === "annotateSignal") {
    const signal = WaveSignal.findRow(chosen, p.signal);
    if (!signal) throw Error(localize("信号还未添加到当前波形"));
    if (name === "setDecoder") {
      const profile = p.profile && validateProfile(p.profile);
      if (profile && (signal.real || !supportsProfile(profile, signal.width)))
        throw Error(localize("解码配置与信号位宽不符"));
      signal.decoder = profile;
    } else {
      signal.annotation = normalizeAnnotation(p.tags, p.note);
    }
    request();
    return 1;
  }
  if (name === "clipContext") {
    const explicit = chosen.filter((signal) => selectedKeys.has(key(signal)));
    const displayed = displayRows
      .filter((row) => row.index !== undefined)
      .map((row) => chosen[row.index]);
    const selected = explicit.length ? explicit : displayed;
    return { start: viewportTick(start), end: viewportTick(end), cursorA, cursorB, selected, displayed, markers };
  }
  if (name === "renderClipImage")
    return renderClipImage(p, busLabelMode, showDecodedValues.checked);
  if (name === "restoreView") {
    if (p.projectBaseline) projectSignature = undefined;
    for (const [id, lane] of decoderLanes) {
      cancelDecoder(id);
      lane.view.dispose();
      lane.lane.remove();
    }
    decoderLanes.clear();
    decoderInstances = validDecoderInstances(p.decoderInstances)
      ? p.decoderInstances
      : [];
    uvmSequenceTracks = readUvmSequenceTracks(p.uvmSequenceTracks);
    selectedUvmExecution = undefined;
    virtualDefinitions = p.virtualDefinitions || [];
    chosen = p.chosen;
    data = {};
    cursorValues = {};
    inflight = null;
    cursorFlight = null;
    expandedBuses = new Set(p.expandedBuses || []);
    groupOrder = p.groupOrder || [];
    groupParents = new Map(p.groupParents ?? []);
    protocols.restore(p.protocolLayout);
    collapsedGroups = new Set(p.collapsedGroups || []);
    activeGroup = p.activeGroup || "";
    signalFilter = p.signalFilter || "";
    cursorA = waveTick(BigInt(p.cursorA));
    cursorB = p.cursorB == null ? null : waveTick(BigInt(p.cursorB));
    radix = p.radix || "hex";
    displayScale = p.displayScale || null;
    displayFactor = p.displayFactor || 1;
    markers = p.markers || [];
    simulationBreakpoints = p.simulationBreakpoints || [];
    markersVisible = p.markersVisible !== false;
    applyValueDisplay(p);
    setTooltip(p.tooltipEnabled !== false);
    setBusLabelMode(p.busLabelMode);
    rowHeight = normalizeRowHeight(p.rowHeight);
    namesFraction = normalizeNamesFraction(p.namesFraction);
    valueFraction = normalizeValueFraction(p.valueFraction);
    applyTrackLayout();
    active = 0;
    selectedKeys.clear();
    if (p.dockSelection) {
      active = Math.max(
        0,
        chosen.findIndex((signal) => key(signal) === p.dockSelection.active),
      );
      selectedKeys = new Set(p.dockSelection.keys);
    }
    rebuildRows();
    setAbsoluteWindow(BigInt(p.start), BigInt(p.end));
    $("tracks").scrollTop = p.dockSelection?.scrollTop ?? p.scrollTop ?? 0;
    render();
    if (p.projectBaseline) publishProjectState(true);
    return 1;
  }

  if (name === "batchAdd") {
    const existing = new Set(chosen.map(key)),
      fresh = p.signals.filter((s) => !existing.has(key(s)));
    if (chosen.length + fresh.length > MAX_SIGNALS)
      throw Error(localize("批量添加超过 100000 个信号的会话上限"));
    const added = fresh.length;
    await uiAction("addSignals", { signals: p.signals });
    if (added) ensureActive();
    return { added, duplicates: p.signals.length - added };
  }
  if (name === "addTraceFanin") {
    const signals: Signal[] = p.signals;
    if (!signals.length) return 0;
    const usedGroups = new Set(groupOrder);
    let group: string = p.group;
    for (let copy = 2; usedGroups.has(group); copy++) group = p.group + " (" + copy + ")";
    const rows = new Map(signals.map(signal => [
      WaveSignal.key(signal), { ...signal, group, rowId: p.rowId },
    ]));
    if (chosen.length + rows.size > MAX_SIGNALS)
      throw Error(localize("已达到 100000 个已添加信号的会话上限"));
    active = chosen.length;
    chosen.push(...rows.values());
    groupOrder.push(group);
    activeGroup = group;
    selectionAnchor = active;
    selectedKeys = new Set([key(chosen[active])]);
    request();
    ensureActive();
    return 1;
  }
  if (name === "addSignals") {
    addSignals(p.signals, p.clear);
    request();
    return 1;
  }
  if (name === "managedView") {
    const patch: ManagedWavePatch = p;
    const rows = managedWaveRows(chosen, patch);
    if (rows.length > MAX_SIGNALS)
      throw Error(localize("已达到 100000 个已添加信号的会话上限"));
    // Send pending user edits first. A temporary analysis overlay may then be
    // added or released without changing the document's saved/dirty status.
    if (projectTimer !== undefined) publishProjectState();
    const current = chosen[active] && key(chosen[active]);
    const result = managedWaveMarkers(markers, patch);
    chosen = rows;
    markers = result.markers;
    active = Math.max(0, chosen.findIndex(row => key(row) === current));
    const keys = new Set(chosen.map(key));
    selectedKeys = new Set([...selectedKeys].filter(id => keys.has(id)));
    if (patch.cursor !== undefined) cursorA = patch.cursor;
    if (patch.window) setAbsoluteWindow(BigInt(patch.window.start), BigInt(patch.window.end), false, false);
    request(true);
    return { markers: result.applied, omitted: result.omitted };
  }
  if (name === "clear") {
    expandedBuses.clear();
    groupParents.clear();
    groupOrder = [];
    activeGroup = "";
    collapsedGroups.clear();
    chosen = [];
    selectedKeys.clear();
    markers = [];
    cursorB = null;
    active = 0;
    request();
    return 1;
  }
  if (name === "deleteSignals") {
    const old = chosen.length,
      keys = displayedSignalKeys(p.signals);
    chosen = chosen.filter((s) => !keys.has(key(s)) && !keys.has(s.parentBus));
    selectedKeys = new Set(
      chosen.filter((s) => selectedKeys.has(key(s))).map(key),
    );
    active = Math.min(active, Math.max(0, chosen.length - 1));
    request();
    return old - chosen.length;
  }
  if (name === "selectSignals") {
    const keys = displayedSignalKeys(p.signals),
      indices = chosen
        .map((s, i) => (keys.has(key(s)) ? i : -1))
        .filter((i) => i >= 0);
    if (keys.size !== new Set(p.signals.map(key)).size)
      throw new Error("Signal is not displayed");
    active = indices[0] ?? 0;
    selectedKeys = keys as Set<string>;
    activateSignalGroup(chosen[active]);
    if (p.reveal && signalFilter) {
      rebuildRows();
      if (!displayRows.some((row) => row.index === active)) {
        signalFilter = "";
        $("filterSignals").value = "";
      }
    }
    ensureActive();
    persist();
    return keys.size;
  }
  if (name === "groups") {
    if (p.operation === "list")
      return {
        activeGroup,
        order: [...groupOrder],
        collapsed: [...collapsedGroups],
      };
    if (p.operation === "target" || p.operation === "create") {
      if (p.operation === "create" && !p.group)
        throw Error(localize("分组名称为空"));
      if (p.operation === "create" && !groupOrder.includes(p.group))
        groupOrder.push(p.group);
      if (p.group && !groupOrder.includes(p.group))
        throw Error(localize("分组不存在"));
      activeGroup = p.group;
      request();
    } else {
      if (p.operation !== "assign" && !groupOrder.includes(p.group))
        throw Error(localize("分组不存在"));
      if (p.operation === "assign") {
        const keys = displayedSignalKeys(p.signals);
        if (keys.size !== new Set(p.signals.map(key)).size)
          throw Error(localize("信号尚未添加到波形"));
        assignGroup(p.group, chosen.filter(row => keys.has(key(row))));
      } else if (p.operation === "move") moveGroup(p.group, p.target, p.after);
      else if (p.operation === "rename") renameGroup(p.group, p.target);
      else if (p.operation === "remove") removeGroup(p.group);
      else if (p.operation === "collapse" || p.operation === "expand") {
        if (p.operation === "collapse") collapsedGroups.add(p.group);
        else collapsedGroups.delete(p.group);
        request();
      } else throw Error(localize("未知分组操作"));
    }
    return 1;
  }
  if (name === "trackLayout") {
    if (p.rowHeight !== undefined) setRowHeight(p.rowHeight);
    if (p.namesFraction !== undefined) setNamesFraction(p.namesFraction);
    return { rowHeight, namesFraction };
  }
  if (name === "tooltip") {
    if (p.enabled !== undefined) setTooltip(p.enabled);
    return Number(tooltipEnabled);
  }
  if (name === "busLabelMode") {
    if (p.mode !== undefined) updateBusLabels(p.mode);
    return busLabelMode;
  }
  if (name === "cursor") {
    const requested = parseWaveTick(p.time);
    if (requested === undefined || requested < BigInt(meta.start) || requested > BigInt(meta.end))
      throw Error(localize("游标时间超出波形范围。"));
    cursorA = waveTick(requested);
    if (p.reveal && (requested < windowStart || requested > windowEnd))
      revealTick(requested);
    persist();
    render();
    return 1;
  }
  if (name === "marker") {
    const requested = parseWaveTick(p.time);
    if (requested === undefined || requested < BigInt(meta.start) || requested > BigInt(meta.end))
      throw Error(localize("标记时间超出波形范围"));
    const time = waveTick(requested);
    const name = String(p.name || "B").trim();
    if (!name || name.length > 120)
      throw Error(localize("标记名称应为 1–120 个字符"));
    let item = markers.find((m) => m.name === (p.oldName || name));
    if (
      p.oldName &&
      p.oldName !== name &&
      markers.some((m) => m !== item && m.name === name)
    )
      throw Error(localize("标记名称已存在"));
    if (!item) {
      if (markers.length >= 2000)
        throw Error(localize("最多支持 2000 个时间标记"));
      item = { name, time };
      markers.push(item);
    }
    item.name = name;
    item.time = time;
    if (/^#[0-9a-f]{6}$/i.test(p.color || "")) item.color = p.color;
    if (!p.independent || name === "B") cursorB = time;
    if (!p.keepView && (requested < windowStart || requested > windowEnd)) {
      revealTick(requested);
    } else {
      persist();
      render();
    }
    return 1;
  }
  if (name === "deleteMarker") {
    markers = markers.filter((m) => m.name !== p.name);
    persist();
    render();
    return 1;
  }
  if (name === "window") {
    setAbsoluteWindow(BigInt(p.start), BigInt(p.end));
    return 1;
  }
  if (name === "between") {
    if (cursorB == null || cursorA === cursorB)
      throw new Error("Set distinct cursor and marker first");
    zoomBetweenCursors();
    return 1;
  }
  if (name === "timeUnit") {
    displayScale = p.scale;
    displayFactor = p.factor;
    persist();
    render();
    return 1;
  }
  if (name === "radix") {
    const keys = p.signals && displayedSignalKeys(p.signals);
    const targets = keys ? chosen.filter(s => keys.has(key(s))) : selectedSignals();
    if (!targets.length) throw new Error("Select or add a signal first");
    for (const s of targets) s.displayRadix = p.radix;
    persist();
    render();
    return 1;
  }
  if (name === "expandBus") {
    expandBus();
    return 1;
  }
  if (name === "collapseBus") {
    collapseBus();
    return 1;
  }
  if (name === "next" || name === "prev") {
    ensureActive();
    await waitData();
    return action(name);
  }
  action(name);
  return 1;
}
$("commandForm").onsubmit = (e) => {
  e.preventDefault();
  const script = $("commandInput").value.trim();
  if (script) {
    appendLog("> " + script);
    vscode.postMessage({ type: "executeTcl", script });
  }
};
$("commandInput").onkeydown = (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $("commandForm").requestSubmit();
  }
};
const themeObserver = new MutationObserver(() => {
  readTheme();
  scheduleViewport();
});
themeObserver.observe(document.head, {
  childList: true,
  subtree: true,
  characterData: true,
});
for (const node of [document.documentElement, document.body])
  themeObserver.observe(node, {
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "data-vscode-theme-id",
      "data-vscode-theme-kind",
    ],
  });
window.addEventListener("wave-rebuild", () => request());
vscode.postMessage({ type: "ready" });

/* global meta, $, vscode, chosen, key, rowHeight, active, start, end, cursorA, cursorB, displayFactor, selectedKeys, collapsedGroups, selectedSignals, uiAction, action, source, persist, render, setWindow, add */
(() => {
  const toolMenus = [
    ...document.querySelectorAll<HTMLDetailsElement>(".toolMenu"),
  ];
  function closeMenus() {
    for (const item of toolMenus) item.open = false;
  }
  function positionMenu(item: HTMLDetailsElement) {
    const box = item.querySelector("summary").getBoundingClientRect(),
      panel = item.querySelector<HTMLElement>(".menuPanel");
    panel.style.left =
      Math.max(4, Math.min(box.left, innerWidth - panel.offsetWidth - 4)) +
      "px";
    panel.style.top = box.bottom + 3 + "px";
  }
  for (const item of toolMenus) {
    item.addEventListener("toggle", () => {
      if (item.open) {
        for (const other of toolMenus) if (other !== item) other.open = false;
        positionMenu(item);
      }
    });
    item.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button")) item.open = false;
    });
  }
  function closeEditor() {
    for (const form of $("editPopover").querySelectorAll("form"))
      form.hidden = true;
    $("editPopover").hidden = true;
  }
  function openEditor(form) {
    closeMenus();
    closeEditor();
    $("editPopover").hidden = false;
    form.hidden = false;
  }
  document.addEventListener("pointerdown", (e) => {
    if (!(e.target as HTMLElement).closest(".toolMenu")) closeMenus();
    if (!$("editPopover").contains(e.target as Node)) closeEditor();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeMenus();
      closeEditor();
    }
  });
  window.addEventListener("resize", closeMenus);
  const toolbar = $("compactToolbar");
  const toggleToolbarRows = $("toggleToolbarRows");
  const renderToolbarRows = () => {
    toolbar.dataset.rows = String(toolbarRows);
    toggleToolbarRows.setAttribute("aria-pressed", String(toolbarRows === 2));
  };
  renderToolbarRows();
  toggleToolbarRows.onclick = () => {
    closeMenus();
    toolbarRows = toolbarRows === 1 ? 2 : 1;
    renderToolbarRows();
    persist();
  };
  toolbar.addEventListener("scroll", closeMenus, {
    capture: true,
    passive: true,
  });
  const pane = $("scopeSignals"),
    space = document.createElement("div"),
    viewport = document.createElement("div"),
    bar = document.createElement("div");
  bar.className = "scopeActions";
  const addButton = document.createElement("button");
  addButton.textContent = localize("添加选中 → 波形");
  const sourceButton = document.createElement("button");
  sourceButton.textContent = localize("打开声明");
  const driversButton = document.createElement("button");
  driversButton.textContent = localize("追踪驱动");
  driversButton.disabled = true;
  const loadsButton = document.createElement("button");
  loadsButton.textContent = localize("追踪负载");
  loadsButton.disabled = true;
  bar.append(addButton, sourceButton, driversButton, loadsButton);
  pane.before(bar);
  space.className = "scopeSpace";
  viewport.className = "scopeViewport";
  pane.append(space, viewport);
  let scope = "",
    revision = 0,
    total = 0,
    pages = new Map(),
    flight = null,
    selection = new Map(),
    anchor = 0;
  function pageRequest(page) {
    if (flight) return;
    flight = { page, revision };
    vscode.postMessage({
      type: "scopeSignals",
      scope,
      request: revision,
      offset: page * 512,
    });
  }
  function scopeRows() {
    driversButton.disabled = loadsButton.disabled = selection.size !== 1;
    const height = Math.max(24, pane.clientHeight),
      top = pane.scrollTop;
    space.style.height = Math.max(24, total * 24) + "px";
    viewport.style.top = top + "px";
    viewport.style.height = height + "px";
    viewport.replaceChildren();
    let missing = null;
    for (
      let i = Math.max(0, Math.floor(top / 24) - 4);
      i < Math.min(total, Math.ceil((top + height) / 24) + 4);
      i++
    ) {
      const page = Math.floor(i / 512),
        s = pages.get(page)?.[i % 512],
        b = document.createElement("button");
      b.style.top = i * 24 - top + "px";
      b.className =
        "scopeSignal" + (s && selection.has(key(s)) ? " selected" : "");
      b.textContent = s ? `${s.name} · ${s.width} bit` : localize("读取信号…");
      b.disabled = !s || !s.supported;
      if (!s) {
        missing ??= page;
      } else {
        b.title = `${s.scope}.${s.name}`;
        b.onclick = (e) => {
          if (e.shiftKey) {
            if (!e.ctrlKey && !e.metaKey) selection.clear();
            for (let j = Math.min(anchor, i); j <= Math.max(anchor, i); j++) {
              const v = pages.get(Math.floor(j / 512))?.[j % 512];
              if (v) selection.set(key(v), v);
            }
          } else if (e.ctrlKey || e.metaKey) {
            if (selection.has(key(s))) selection.delete(key(s));
            else selection.set(key(s), s);
            anchor = i;
          } else {
            selection = new Map([[key(s), s]]);
            anchor = i;
          }
          scopeRows();
        };
        b.ondblclick = () => add(s);
        b.draggable = true;
        b.ondragstart = (e) => {
          if (!selection.has(key(s))) selection = new Map([[key(s), s]]);
          e.dataTransfer.setData(
            "application/x-wave-signals",
            JSON.stringify([...selection.values()]),
          );
        };
      }
      viewport.append(b);
    }
    if (missing !== null) pageRequest(missing);
    if (!total && !flight)
      viewport.textContent = scope
        ? localize("此实例没有已 dump 的直属信号")
        : localize("选择实例查看直属信号");
  }
  function selectScope(value) {
    if (scope === value && pages.size) return;
    scope = value;
    revision++;
    total = 0;
    pages.clear();
    selection.clear();
    pane.scrollTop = 0;
    $("scopeTitle").textContent = "Signals · " + value;
    $("scopeTitle").title = value;
    pageRequest(0);
    scopeRows();
    persist();
  }
  addButton.onclick = () =>
    uiAction("addSignals", { signals: [...selection.values()] }).catch(
      (e) => ($("status").textContent = e.message),
    );
  sourceButton.onclick = () => {
    const s = selection.values().next().value;
    if (s)
      vscode.postMessage({
        type: "source",
        id: s.id,
        scope: s.scope,
        name: s.name,
        target: "declaration",
      });
  };
  driversButton.onclick = () =>
    postRtlTrace(selection.values().next().value, "drivers");
  loadsButton.onclick = () =>
    postRtlTrace(selection.values().next().value, "loads");
  pane.addEventListener("scroll", () => requestAnimationFrame(scopeRows), {
    passive: true,
  });
  new ResizeObserver(() => requestAnimationFrame(scopeRows)).observe(pane);
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "backendChanged") {
      flight = null;
      pages.clear();
      if (scope) selectScope(scope);
      return;
    }
    if (m.type !== "scopeSignals") return;
    if (flight?.revision === m.request) flight = null;
    if (m.request === revision && m.scope === scope) {
      total = m.total;
      pages.set(Math.floor(m.offset / 512), m.signals);
      while (pages.size > 8) pages.delete(pages.keys().next().value);
    }
    scopeRows();
    if (!flight && !pages.size && scope) pageRequest(0);
  });
  const menu = $("contextMenu");
  function showMenu(x, y) {
    menu.replaceChildren();
    const rect = canvas.getBoundingClientRect();
    const inPlot = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    const row = inPlot && y >= rect.top + timelineHeight
      ? displayRows[rowAtPixel(y - rect.top - timelineHeight + $("tracks").scrollTop)]
      : undefined;
    const signal = row?.index === undefined ? undefined : chosen[row.index];
    const breakpointTime = inPlot ? viewportTick(tick(x)) : cursorA;
    for (const [label, run] of [
      ...(meta?.axis === "frequency" || meta?.axis === "sweep" ? [] : [
        [localize("在此处设置仿真断点…"), () => vscode.postMessage({
          type: "simulationBreakpoint",
          tick: breakpointTime,
          signal,
        })],
        [localize("管理仿真断点…"), () => vscode.postMessage({ type: "manageSimulationBreakpoints" })],
        ...(simulationBreakpoints.some(point => point.enabled) ? [
          [localize("运行至工程仿真断点…"), () => vscode.postMessage({ type: "runProjectBreakpoints" })] as const,
        ] : []),
        [localize("从此处反向调试仿真…"), () => vscode.postMessage({
          type: "reverseFromWaveform", tick: breakpointTime, signal,
        })],
      ] as const),
      [localize("在 A 处添加时间标记…"), () => editMarker()],
      [localize("管理时间标记…"), () => manageMarkers()],
      [localize("拼接 / 逻辑虚拟信号…"), () => editVirtual()],
      [
        localize("查找信号 Ctrl+F"),
        () => {
          $("findSignal").focus();
        },
      ],
      [localize("显示过滤 Ctrl+Shift+F"), () => toggleFilter()],
      [localize("拆分为独立位"), () => splitBus()],
      [localize("同源位还原总线"), () => restoreSourceBus()],
      [localize("展开 Bus 位"), () => expandBus()],
      [localize("收回 Bus 位"), () => collapseBus()],
      [
        localize("设置 A 游标"),
        () => {
          $("cursorAInput").focus();
        },
      ],
      [
        localize("定位到 A 游标"),
        () => {
          revealTick(BigInt(cursorA));
        },
      ],
      [localize("上一边沿"), () => action("prev")],
      [localize("下一边沿"), () => action("next")],
      [
        localize("折叠到所属组"),
        () => {
          const s = chosen[active];
          if (s?.parentBus) collapseBus([s]);
          else if (s?.group) {
            collapsedGroups.add(s.group);
            requestRows();
          }
        },
      ],
      [localize("重命名显示名称"), () => editAlias()],
      ...(chosen[active]?.real
        ? [[localize("设置模拟纵轴…"), () => editAnalogScale()] as const]
        : []),
      [localize("选择解码配置…"), () => action("selectDecoder")],
      [localize("标签和注释…"), () => editAnnotation()],
      [localize("上移"), () => move(-1)],
      [localize("下移"), () => move(1)],
      [localize("复制完整路径"), () => copyPaths()],
      [localize("复制信号 Ctrl+C"), () => copySignals()],
      [
        localize("剪切信号 Ctrl+X"),
        () => {
          copySignals();
          action("remove");
        },
      ],
      [localize("粘贴信号 Ctrl+V"), () => pasteSignals()],
      [localize("高亮颜色…"), () => highlight()],
      [
        localize("取消高亮"),
        () => {
          for (const s of selectedSignals()) delete s.highlight;
          requestRows();
        },
      ],
      [localize("Verilog 数值表示"), () => notation("verilog")],
      [localize("普通数值表示"), () => notation("plain")],
      [
        localize("信号事件报告…"),
        () => eventReport().catch((e) => status(e.message, "error")),
      ],
      [localize("添加到分组…"), () => editGroup()],
      [localize("删除所选信号"), () => action("remove")],
      [localize("信号声明"), () => source()],
      [localize("实例位置"), () => source("instance")],
      [localize("模块定义"), () => source("definition")],
      ...[
        ["Hex", "hex"],
        ["Binary", "bin"],
        ["Octal", "oct"],
        ["Unsigned", "unsigned"],
        ["Signed", "signed"],
      ].map(
        ([label, radix]) =>
          [label, () => uiAction("radix", { radix })] as const,
      ),
      [
        localize("展开全部分组"),
        () => {
          collapsedGroups.clear();
          requestRows();
        },
      ],
      [
        localize("折叠全部分组"),
        () => {
          for (const name of groupOrder) collapsedGroups.add(name);
          requestRows();
        },
      ],
    ] as const) {
      const b = document.createElement("button");
      b.textContent = label;
      b.setAttribute("role", "menuitem");
      b.onclick = () => {
        menu.hidden = true;
        run();
      };
      menu.append(b);
    }
    menu.hidden = false;
    menu.style.left = Math.min(x, window.innerWidth - 220) + "px";
    menu.style.top =
      Math.max(0, Math.min(y, window.innerHeight - menu.offsetHeight)) + "px";
  }
  let subgroupParent = "";
  let renaming = null;
  function groupsChanged() {
    const select = $("groupTarget");
    const old = [...select.options].map((o) => o.value);
    if (old.join("\0") !== ["", ...groupOrder].join("\0")) {
      select.replaceChildren();
      for (const name of ["", ...groupOrder]) {
        const o = document.createElement("option");
        o.value = name;
        o.textContent = name || localize("未分组");
        select.append(o);
      }
    }
    select.value = activeGroup;
    ($("newSubgroup") as HTMLButtonElement).disabled = !activeGroup;
    $("renameGroup").disabled = !activeGroup;
  }
  function editGroup(name = null) {
    subgroupParent = "";
    renaming = name;
    openEditor($("groupForm"));
    let n = 1;
    while (groupOrder.includes("G" + n)) n++;
    $("groupName").value = name || "G" + n;
    $("groupName").focus();
    $("groupName").select();
  }
  $("newSubgroup").onclick = () => {
    if (activeGroup) {
      editGroup();
      subgroupParent = activeGroup;
    }
  };
  $("newGroup").onclick = () => editGroup();
  $("renameGroup").onclick = () => {
    if (activeGroup) editGroup(activeGroup);
  };
  $("cancelGroup").onclick = () => {
    closeEditor();
  };
  $("groupForm").onsubmit = (e) => {
    e.preventDefault();
    const name = $("groupName").value.trim();
    if (!name) return;
    try {
      if (renaming) renameGroup(renaming, name);
      else if (subgroupParent) {
        if (groupOrder.includes(name))
          throw Error(localize("此分组名称已存在"));
        groupOrder.push(name);
        groupParents.set(name, subgroupParent);
        collapsedGroups.delete(subgroupParent);
        activeGroup = name;
        request();
      } else assignGroup(name);
      closeEditor();
    } catch (err) {
      $("status").textContent = err.message;
    }
  };
  $("groupTarget").onchange = (e) => {
    activeGroup = (e.target as HTMLInputElement).value;
    persist();
    render();
    groupsChanged();
  };
  $("assignGroup").onclick = () => assignGroup(activeGroup);
  $("ungroupSignals").onclick = () => assignGroup("");
  $("expandGroups").onclick = () => {
    collapsedGroups.clear();
    requestRows();
  };
  $("collapseGroups").onclick = () => {
    for (const name of groupOrder) collapsedGroups.add(name);
    requestRows();
  };
  function groupMenu(x, y, name) {
    showMenu(x, y);
    menu.replaceChildren();
    for (const [label, run] of [
      [localize("重命名分组"), () => editGroup(name)],
      [localize("选中信号移入此组"), () => assignGroup(name)],
      [localize("移除分组（保留信号）"), () => removeGroup(name)],
    ] as const) {
      const button = document.createElement("button");
      button.textContent = label;
      button.setAttribute("role", "menuitem");
      button.onclick = () => {
        menu.hidden = true;
        run();
      };
      menu.append(button);
    }
  }
  let virtualInputs = [];
  function editVirtual() {
    const selected = selectedSignals(),
      keys = new Set(selected.map(key)),
      ordered = displayRows
        .filter((r) => r.index !== undefined && keys.has(key(chosen[r.index])))
        .map((r) => chosen[r.index]);
    for (const s of selected) if (!ordered.includes(s)) ordered.push(s);
    virtualInputs = ordered.map((s) => ({
      id: s.id,
      scope: s.scope,
      name: s.name,
      bitOffset: Number.isInteger(s.bitOffset) ? s.bitOffset : null,
    }));
    if (!virtualInputs.length) {
      status(localize("先选择输入信号"), "warn");
      return;
    }
    openEditor($("virtualForm"));
    $("virtualName").value = "";
    $("virtualName").focus();
  }
  $("createVirtual").onclick = editVirtual;
  $("cancelVirtual").onclick = () => {
    closeEditor();
  };
  $("virtualForm").onsubmit = (e) => {
    e.preventDefault();
    vscode.postMessage({
      type: "defineVirtual",
      name: $("virtualName").value.trim(),
      definition: { op: $("virtualOp").value, inputs: virtualInputs },
    });
    closeEditor();
  };
  let editedMarker = null,
    draggingMarker = false,
    lastMarkerLayer = "",
    lastMarkerList = "";
  function namedMarkers() {
    return markers
      .filter((m) => m.name !== "B")
      .sort((a, b) => Math.sign(Number(BigInt(a.time) - BigInt(b.time))) || a.name.localeCompare(b.name));
  }
  function editMarker(item = null) {
    editedMarker = item?.name || null;
    openEditor($("markerForm"));
    let n = 1;
    while (markers.some((m) => m.name === "M" + n)) n++;
    $("markerName").value = item?.name || "M" + n;
    $("markerTime").value = displayWaveTick(item?.time ?? cursorA, displayFactor);
    const swatch = document.createElement("canvas").getContext("2d");
    swatch.fillStyle = colors[0] || "#4ec9b0";
    $("markerColor").value =
      item?.color ||
      (/^#[0-9a-f]{6}$/i.test(String(swatch.fillStyle))
        ? String(swatch.fillStyle)
        : "#4ec9b0");
    $("markerError").textContent = "";
    $("markerName").focus();
    $("markerName").select();
  }
  $("addMarker").onclick = () => editMarker();
  $("cancelMarker").onclick = closeEditor;
  $("markerForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const name = $("markerName").value.trim(),
        text = $("markerTime").value.trim().replace(/[,_]/g, ""),
        time = displayToWaveTick(text, displayFactor);
      if (time === undefined)
        throw Error(localize("时间无法精确表示为波形 tick"));
      if (!text || !name || name === "A" || name === "B")
        throw Error(localize("请输入有效时间，名称请避开游标 A/B"));
      if (!editedMarker && markers.some((m) => m.name === name))
        throw Error(localize("标记名称已存在，请编辑现有标记或换一个名称"));
      await uiAction("marker", {
        time: waveTick(time),
        name,
        oldName: editedMarker,
        color: $("markerColor").value,
        keepView: true,
        independent: true,
      });
      closeEditor();
    } catch (err) {
      $("markerError").textContent = err.message;
    }
  };
  function goMarker(m) {
    cursorA = m.time;
    if (BigInt(m.time) < windowStart || BigInt(m.time) > windowEnd) {
      revealTick(BigInt(m.time));
    } else {
      persist();
      render();
    }
  }
  function stepMarker(direction) {
    const sorted = namedMarkers(),
      item =
        direction > 0
          ? sorted.find((m) => BigInt(m.time) > BigInt(cursorA))
          : sorted.findLast((m) => BigInt(m.time) < BigInt(cursorA));
    if (item) goMarker(item);
    else status(localize("这个方向没有更多时间标记"), "warn");
  }
  $("previousMarker").onclick = () => stepMarker(-1);
  $("nextMarker").onclick = () => stepMarker(1);
  $("toggleMarkers").onclick = () => {
    markersVisible = !markersVisible;
    persist();
    render();
  };
  function manageMarkers() {
    $("markerManager").hidden = false;
    lastMarkerList = "";
    renderMarkerList();
  }
  function renderMarkerList() {
    if ($("markerManager").hidden) return;
    const signature = JSON.stringify([markers, displayFactor, displayScale]);
    if (signature === lastMarkerList) return;
    lastMarkerList = signature;
    const list = $("markerList");
    list.replaceChildren();
    for (const m of namedMarkers()) {
      const row = document.createElement("div");
      row.className = "markerItem";
      const name = document.createElement("span");
      name.textContent = m.name;
      name.style.color = m.color || colors[0];
      name.title = m.name;
      const time = document.createElement("span");
      time.textContent = timeLabel(m.time);
      row.append(name, time);
      for (const [label, run] of [
        [localize("跳转"), () => goMarker(m)],
        [localize("编辑"), () => editMarker(m)],
        [localize("删除"), () => uiAction("deleteMarker", { name: m.name })],
      ] as const) {
        const button = document.createElement("button");
        button.textContent = label;
        button.onclick = run;
        row.append(button);
      }
      list.append(row);
    }
    if (!list.childNodes.length)
      list.textContent = localize("尚无命名时间标记。在 A 处按 M 添加。");
  }
  $("manageMarkers").onclick = manageMarkers;
  $("closeMarkerManager").onclick = () => {
    $("markerManager").hidden = true;
  };
  function renderMarkers() {
    if (draggingMarker) return;
    renderMarkerList();
    const signature = JSON.stringify([
      markers,
      markersVisible,
      String(windowStart),
      String(windowEnd),
      $("canvas").clientWidth,
      displayFactor,
      displayScale,
      colors[0],
    ]);
    if (signature === lastMarkerLayer) return;
    lastMarkerLayer = signature;
    const layer = $("markerLayer");
    layer.replaceChildren();
    layer.style.display = markersVisible ? "block" : "none";
    if (!markersVisible) {
      renderMarkerList();
      return;
    }
    const width = $("canvas").clientWidth,
      items = namedMarkers().filter((m) => BigInt(m.time) >= windowStart && BigInt(m.time) <= windowEnd),
      grouped = [];
    for (const m of items) {
      const group = grouped.at(-1);
      if (
        group &&
        Math.abs((Number(BigInt(m.time) - BigInt(group.time)) / (end - start)) * width) < 20
      )
        group.items.push(m);
      else grouped.push({ time: m.time, items: [m] });
    }
    grouped.forEach((group, i) => {
      const m = group.items[0],
        left = ((plotTick(m.time) - start) / (end - start)) * width,
        next = grouped[i + 1],
        available =
          (next ? ((plotTick(next.time) - start) / (end - start)) * width : width) -
          left -
          3;
      const button = document.createElement("button");
      button.className = "timeMarker";
      button.textContent =
        m.name +
        (group.items.length > 1 ? " +" + (group.items.length - 1) : "");
      button.title =
        group.items.map((m) => m.name + " · " + timeLabel(m.time)).join("\n") +
        "\n点击跳转 · 双击编辑 · 拖动调整时间";
      button.setAttribute("aria-label", localize("时间标记 ") + m.name);
      button.style.left = Math.min(left, Math.max(0, width - 16)) + "px";
      button.style.maxWidth = Math.max(16, Math.min(200, available)) + "px";
      button.style.color = m.color || colors[0];
      let origin = null;
      button.onpointerdown = (e) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        origin = e.clientX;
        button.setPointerCapture(e.pointerId);
        draggingMarker = true;
      };
      button.onpointermove = (e) => {
        if (origin === null) return;
        button.style.transform = "translateX(" + (e.clientX - origin) + "px)";
      };
      button.onpointerup = (e) => {
        e.stopPropagation();
        if (origin === null) return;
        const delta = e.clientX - origin;
        origin = null;
        draggingMarker = false;
        if (Math.abs(delta) > 3) {
          const time = viewportTick(plotTick(m.time) + delta / width * (end - start));
          uiAction("marker", { ...m, time, keepView: true, independent: true });
        } else {
          goMarker(m);
        }
      };
      button.onpointercancel = () => {
        origin = null;
        draggingMarker = false;
        render();
      };
      button.oncontextmenu = (e) => {
        e.preventDefault();
        editMarker(m);
      };
      button.ondblclick = (e) => {
        e.stopPropagation();
        editMarker(m);
      };
      button.onkeydown = (e) => {
        if (e.key === "Enter") goMarker(m);
      };
      layer.append(button);
    });
    renderMarkerList();
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") $("markerManager").hidden = true;
    if (
      e.key.toLowerCase() === "m" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(
        (e.target as HTMLElement).tagName,
      )
    ) {
      e.preventDefault();
      editMarker();
    }
  });
  window.waveMarkers = { render: renderMarkers };
  let copied = [],
    findIndex = -1;
  function find() {
    const text = $("findSignal").value.trim().toLowerCase();
    if (!text) return;
    for (let offset = 1; offset <= chosen.length; offset++) {
      const index = (findIndex + offset) % chosen.length,
        s = chosen[index];
      if (
        `${WaveSignal.label(s)} ${s.scope}.${s.name}`
          .toLowerCase()
          .includes(text)
      ) {
        findIndex = index;
        signalFilter = "";
        $("filterSignals").value = "";
        selectedKeys = new Set([key(s)]);
        active = index;
        ensureActive();
        persist();
        return;
      }
    }
    status(localize("没有匹配的已添加信号"), "warn");
  }
  function toggleFilter() {
    $("filterSignals").hidden = !$("filterSignals").hidden;
    if (!$("filterSignals").hidden) $("filterSignals").focus();
    else {
      signalFilter = "";
      $("filterSignals").value = "";
      requestRows();
    }
  }
  $("findNext").onclick = find;
  $("findSignal").onkeydown = (e) => {
    if (e.key === "Enter") find();
  };
  $("findSignal").oninput = () => {
    findIndex = -1;
  };
  $("toggleFilter").onclick = toggleFilter;
  $("filterSignals").value = signalFilter;
  $("filterSignals").hidden = !signalFilter;
  $("filterSignals").oninput = (e) => {
    signalFilter = (e.target as HTMLInputElement).value;
    requestRows();
  };
  function editAlias() {
    const s = chosen[active];
    if (!s) return;
    openEditor($("renameSignalForm"));
    $("signalAlias").value = WaveSignal.label(s);
    $("signalAlias").focus();
    $("signalAlias").select();
  }
  $("renameSignal").onclick = editAlias;
  let decoderTarget: Signal;
  let decoderEdit: { group: DecoderGroup; profile: DecoderProfile } | undefined;
  let decoderCatalog:
    | (DecoderCatalog & { workspaceAvailable: boolean })
    | undefined;
  let decoderSaveRequest = 0;
  let pendingDecoderSave = 0;
  const ruleFields = ["mask", "value", "label"] as const;
  const ruleLabels = {
    mask: localize("掩码"),
    value: localize("匹配值"),
    label: localize("显示文本"),
  };
  const decodeMenu = $("decoderMenu");
  function renderDecoderGroups(reset = false) {
    const signal = chosen[active];
    const activeId = signal?.decoder?.id;
    const listed = decoderCatalog?.groups.some((group) =>
      group.profiles.some((profile) => profile.id === activeId),
    );
    $("decoderSelection").textContent = signal
      ? `${WaveSignal.label(signal)} · ${activeId && !listed ? "✓ " : ""}${signal.decoder?.label || localize("原始值")}`
      : localize("先选中波形信号");
    $("editSignalDecoder").disabled = !signal;
    $("clearSignalDecoder").disabled = !signal?.decoder;
    const list = $("decoderGroups");
    const expanded = new Set(
      reset
        ? []
        : [...list.querySelectorAll<HTMLDetailsElement>("details[open]")].map(
            (node) => node.dataset.group,
          ),
    );
    list.replaceChildren();
    $("decoderWorkspace").disabled =
      decoderCatalog?.workspaceAvailable === false;
    if (!decoderCatalog) return;
    for (const group of decoderCatalog.groups) {
      const file = document.createElement("details");
      file.className = "decoderGroup";
      file.dataset.group = group.id;
      const current = group.profiles.some((profile) => profile.id === activeId);
      file.open = expanded.has(group.id) || current;
      const summary = document.createElement("summary");
      summary.textContent = (current ? "✓ " : "") + group.label;
      const origin = document.createElement("small");
      origin.textContent =
        (group.builtin ? localize("内置") : localize("工作区")) +
        " · " +
        group.filename;
      summary.append(origin);
      file.append(summary);
      for (const profile of group.profiles) {
        const row = document.createElement("div");
        row.className = "decoderProfile";
        const label = document.createElement("label");
        const choice = document.createElement("input");
        choice.type = "radio";
        choice.name = "decoderProfile";
        const compatible =
          !!signal && !signal.real && supportsProfile(profile, signal.width);
        choice.checked = profile.id === activeId;
        choice.disabled = !compatible;
        choice.onchange = async () => {
          await uiAction("setDecoder", { signal, profile });
          renderDecoderGroups();
        };
        const caption = document.createElement("span");
        caption.textContent = profile.label;
        label.append(choice, caption);
        const edit = document.createElement("button");
        edit.textContent = group.builtin
          ? localize("编辑副本…")
          : localize("编辑…");
        edit.setAttribute("aria-label", edit.textContent + " " + profile.label);
        edit.disabled = !compatible || !decoderCatalog.workspaceAvailable;
        edit.onclick = () => openDecoderEditor(signal, { group, profile });
        row.append(label, edit);
        file.append(row);
      }
      list.append(file);
    }
    for (const message of decoderCatalog.warnings) {
      const notice = document.createElement("small");
      notice.className = "decoderWarning";
      notice.textContent = message;
      list.append(notice);
    }
  }
  decodeMenu.addEventListener("toggle", (event) => {
    if (event.target !== decodeMenu || !decodeMenu.open) return;
    renderDecoderGroups(true);
    vscode.postMessage({ type: "decoderCatalog" });
  });
  window.addEventListener("message", async ({ data: message }) => {
    if (message.type === "decoderCatalog") {
      decoderCatalog = message;
      if (decodeMenu.open) renderDecoderGroups();
    } else if (
      message.type === "decoderProfileSaved" &&
      message.request === pendingDecoderSave
    ) {
      pendingDecoderSave = 0;
      $("applyDecoderRule").disabled = false;
      if (message.error) {
        $("decoderError").textContent = message.error;
        return;
      }
      if (chosen.some((signal) => key(signal) === key(decoderTarget)))
        await uiAction("setDecoder", {
          signal: decoderTarget,
          profile: message.profile,
        });
      if (!$("decoderForm").hidden) closeEditor();
      vscode.postMessage({ type: "decoderCatalog" });
    }
  });
  function appendDecoderRule(rule: Rule) {
    const rows = $("decoderRules");
    const row = rows.insertRow();
    for (const field of ruleFields) {
      const input = document.createElement("input");
      input.value = rule[field];
      input.maxLength = field === "label" ? 160 : 258;
      input.required = true;
      input.spellcheck = false;
      input.autocapitalize = "off";
      input.setAttribute("aria-label", ruleLabels[field]);
      row.insertCell().append(input);
    }
    const branches = document.createElement("details");
    branches.className = "ruleBranches";
    const summary = document.createElement("summary");
    summary.textContent = rule.branches?.length
      ? localize("条件分支 ({0})", rule.branches.length)
      : localize("条件分支");
    const branchEditor = document.createElement("textarea");
    branchEditor.setAttribute("aria-label", localize("条件分支 JSON"));
    branchEditor.rows = 5;
    branchEditor.spellcheck = false;
    branchEditor.placeholder =
      '[{"when":[{"mask":"0x1","value":"0x1"}],"label":"奇数"}]';
    branchEditor.value = rule.branches?.length
      ? JSON.stringify(rule.branches, null, 2)
      : "";
    branches.append(summary, branchEditor);
    row.cells[2].append(branches);
    const controls = row.insertCell();
    const up = document.createElement("button");
    up.type = "button";
    up.textContent = "↑";
    up.setAttribute("aria-label", localize("上移规则"));
    up.onclick = () => {
      const previous = row.previousElementSibling;
      if (previous) rows.insertBefore(row, previous);
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = localize("删除");
    remove.onclick = () => row.remove();
    controls.append(up, remove);
  }
  function addDefaultDecoderRule() {
    if ($("decoderRules").rows.length >= 256) {
      $("decoderError").textContent = localize("最多可添加 256 条解码规则");
      return;
    }
    const width = $("decoderUart").hidden
      ? decoderTarget.width
      : Number($("uartDataBits").value);
    const mask = "0x" + ((1n << BigInt(width)) - 1n).toString(16);
    appendDecoderRule({ mask, value: "0", label: "" });
  }
  function openDecoderEditor(signal: Signal, edit?: typeof decoderEdit) {
    if (pendingDecoderSave) return;
    decoderTarget = signal;
    decoderEdit = edit;
    if (!decoderTarget) return;
    const profile = edit?.profile ?? decoderTarget.decoder;
    if (
      !profile?.uart &&
      (decoderTarget.width < 2 || decoderTarget.width > 256)
    ) {
      status(localize("自定义规则适用于 2–256 位信号"), "warn");
      return;
    }
    $("decoderSignal").textContent = localize(
      "{0} · {1} 位",
      WaveSignal.label(decoderTarget),
      decoderTarget.width,
    );
    $("decoderLabel").value = edit?.group.builtin
      ? (profile.label + localize(" 副本")).slice(0, 120)
      : profile?.rules || profile?.uart || edit
        ? profile.label
        : localize("自定义解码");
    $("decoderEngine").hidden = !edit?.profile.builtin;
    $("decoderUart").hidden = $("decoderUart").disabled = !profile?.uart;
    if (profile?.uart) {
      $("uartBaud").value = String(profile.uart.baud);
      $("uartDataBits").value = String(profile.uart.dataBits);
      $("uartParity").value = profile.uart.parity;
      $("uartStopBits").value = String(profile.uart.stopBits);
      $("uartBitOrder").value = profile.uart.bitOrder;
      $("uartInverted").checked = profile.uart.inverted;
    }
    $("applyDecoderRule").textContent = edit
      ? edit.group.builtin
        ? localize("保存副本并应用")
        : localize("保存并应用")
      : localize("应用到信号");
    $("decoderError").textContent = "";
    $("decoderRules").replaceChildren();
    if (profile?.rules) profile.rules.forEach(appendDecoderRule);
    else if (!edit?.profile.builtin && !profile?.uart) addDefaultDecoderRule();
    openEditor($("decoderForm"));
    $("decoderLabel").focus();
  }
  $("editSignalDecoder").onclick = () => openDecoderEditor(chosen[active]);
  $("addDecoderRule").onclick = addDefaultDecoderRule;
  $("cancelSignalDecoder").onclick = closeEditor;
  $("clearSignalDecoder").onclick = async () => {
    const signal = chosen[active];
    if (signal) await uiAction("setDecoder", { signal });
  };
  $("decoderForm").onsubmit = async (event) => {
    event.preventDefault();
    try {
      const rules = Array.from($("decoderRules").rows, (row, index) => {
        const [mask, value, label] = Array.from(
          row.querySelectorAll("input"),
          (input) => input.value.trim(),
        );
        const branches = row.querySelector("textarea").value.trim();
        try {
          return {
            mask,
            value,
            label,
            ...(branches ? { branches: JSON.parse(branches) } : {}),
          };
        } catch {
          throw Error(
            localize("第 {0} 条规则的条件分支不是有效 JSON", index + 1),
          );
        }
      });
      const uart: UartOptions | undefined = $("decoderUart").hidden
        ? undefined
        : {
            baud: Number($("uartBaud").value),
            dataBits: Number($("uartDataBits").value),
            parity: $("uartParity").value as UartOptions["parity"],
            stopBits: Number(
              $("uartStopBits").value,
            ) as UartOptions["stopBits"],
            bitOrder: $("uartBitOrder").value as UartOptions["bitOrder"],
            inverted: $("uartInverted").checked,
          };
      const profile = validateProfile({
        id: decoderEdit?.profile.id || "signal-custom",
        label: $("decoderLabel").value.trim(),
        width: decoderEdit ? decoderEdit.profile.width : decoderTarget.width,
        builtin: decoderEdit?.profile.builtin,
        uart,
        rules,
      });
      if (decoderEdit) {
        pendingDecoderSave = ++decoderSaveRequest;
        $("applyDecoderRule").disabled = true;
        $("decoderError").textContent = "";
        vscode.postMessage({
          type: "saveDecoderProfile",
          request: pendingDecoderSave,
          group: decoderEdit.group.id,
          original: decoderEdit.profile,
          edited: profile,
        });
        return;
      }
      await uiAction("setDecoder", { signal: decoderTarget, profile });
      closeEditor();
    } catch (error) {
      $("decoderError").textContent = error.message;
    }
  };
  let annotationTarget: Signal;
  function editAnnotation(signal: Signal = chosen[active]) {
    if (!signal) return;
    annotationTarget = signal;
    $("annotationSignal").textContent = WaveSignal.label(annotationTarget);
    $("annotationTags").value =
      annotationTarget.annotation?.tags.join(", ") || "";
    $("annotationNote").value = annotationTarget.annotation?.note || "";
    $("annotationError").textContent = "";
    openEditor($("annotationForm"));
    $("annotationTags").focus();
  }
  $("editAnnotation").onclick = () => editAnnotation();
  $("cancelAnnotation").onclick = closeEditor;
  $("annotationForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await uiAction("annotateSignal", {
        signal: annotationTarget,
        tags: $("annotationTags").value.split(/[,，]/),
        note: $("annotationNote").value,
      });
      closeEditor();
    } catch (error) {
      $("annotationError").textContent = error.message;
    }
  };
  $("cancelSignalRename").onclick = () => {
    closeEditor();
  };
  $("renameSignalForm").onsubmit = (e) => {
    e.preventDefault();
    if (chosen[active])
      chosen[active].displayName = $("signalAlias").value.trim() || undefined;
    closeEditor();
    requestRows();
  };
  function move(direction) {
    const targets = new Set(selectedSignals().map(key)),
      keep = chosen[active];
    if (direction < 0) {
      for (let i = 1; i < chosen.length; i++)
        if (
          targets.has(key(chosen[i])) &&
          !targets.has(key(chosen[i - 1])) &&
          chosen[i].group === chosen[i - 1].group
        )
          [chosen[i - 1], chosen[i]] = [chosen[i], chosen[i - 1]];
    } else {
      for (let i = chosen.length - 2; i >= 0; i--)
        if (
          targets.has(key(chosen[i])) &&
          !targets.has(key(chosen[i + 1])) &&
          chosen[i].group === chosen[i + 1].group
        )
          [chosen[i], chosen[i + 1]] = [chosen[i + 1], chosen[i]];
    }
    active = Math.max(0, chosen.indexOf(keep));
    requestRows();
    ensureActive();
  }
  $("expandBus").onclick = () => expandBus();
  $("collapseBus").onclick = () => collapseBus();
  $("moveUp").onclick = () => move(-1);
  $("moveDown").onclick = () => move(1);
  function copyPaths() {
    vscode.postMessage({
      type: "copyPaths",
      text: selectedSignals()
        .map(
          (s) =>
            s.scope +
            "." +
            (Number.isInteger(s.bitOffset)
              ? WaveSignal.label({ ...s, displayName: undefined })
              : s.name),
        )
        .join("\n"),
    });
  }
  function copySignals() {
    const selected = new Set(selectedSignals().map(key));
    copied = chosen
      .filter((s) => selected.has(key(s)) || selected.has(s.parentBus))
      .map((s) => ({ ...s }));
    status(localize("已复制 ") + copied.length + localize(" 个信号"));
  }
  function pasteSignals() {
    uiAction("addSignals", {
      signals: copied.map((s) => ({ ...s, group: activeGroup || undefined })),
    }).catch((e) => status(e.message, "error"));
  }
  function notation(value) {
    for (const s of selectedSignals()) s.notation = value;
    requestRows();
  }
  function highlight() {
    const input = document.createElement("input");
    input.type = "color";
    input.value = chosen[active]?.highlight || "#4ec9b0";
    input.setAttribute("aria-label", localize("高亮颜色"));
    menu.replaceChildren(input);
    menu.hidden = false;
    input.oninput = () => {
      for (const s of selectedSignals()) s.highlight = input.value;
      requestRows();
    };
    input.click();
  }
  async function eventReport() {
    const selected = selectedSignals().map((s) => ({ ...s })),
      a = viewportTick(start),
      b = viewportTick(end);
    const rows = [
      ["Signal", "Time (" + (meta?.scale || "tick") + ")", "Value"].join("\t"),
    ];
    let truncated = false,
      count = 0;
    for (let i = 0; i < selected.length; i += 64) {
      const signals = selected.slice(i, i + 64);
      const blocks = await reportQuery(
        signals.map((s) => s.id),
        a,
        b,
      );
      for (const s of signals) {
        const block = blocks[s.id];
        truncated ||= !!block?.truncated;
        let lastBit;
        for (const [time, value] of block?.events || []) {
          if (Number.isInteger(s.bitOffset)) {
            const bit = WaveSignal.project(value, s);
            if (bit === lastBit) continue;
            lastBit = bit;
          }
          if (count >= 5000) {
            truncated = true;
            break;
          }
          rows.push(
            [
              s.scope +
                "." +
                WaveSignal.label({ ...s, displayName: undefined }),
              time,
              formatSignal(value, s),
            ].join("\t"),
          );
          count++;
        }
      }
      if (count >= 5000) break;
    }
    $("eventReport").hidden = false;
    $("eventReport").open = true;
    $("reportSummary").textContent =
      localize(
        "{0} → {1} · {2} 个信号 · {3} 条状态记录（含窗口起点值）",
        a,
        b,
        selected.length,
        count,
      ) + (truncated ? localize(" · 结果截断，请缩小窗口/选择范围") : "");
    $("reportBody").textContent = rows.join("\n");
  }
  const reports = new Map();
  let reportSequence = 0;
  function reportQuery(signals, a, b) {
    return new Promise((resolve, reject) => {
      const request = "report:" + ++reportSequence;
      const timer = window.setTimeout(() => {
        reports.delete(request);
        reject(Error(localize("事件报告读取超时")));
      }, 120000);
      reports.set(request, { resolve, reject, timer });
      vscode.postMessage({
        type: "query",
        signals,
        start: a,
        end: b,
        request,
        report: true,
        limit: Math.max(2, Math.floor(5000 / signals.length)),
      });
    });
  }
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "data" && reports.has(m.request)) {
      const p = reports.get(m.request);
      reports.delete(m.request);
      clearTimeout(p.timer);
      p.resolve(m.result);
    } else if (
      m.type === "error" &&
      m.origin === "query" &&
      (!m.request || reports.has(m.request))
    ) {
      for (const p of reports.values()) {
        clearTimeout(p.timer);
        p.reject(Error(m.message));
      }
      reports.clear();
    }
  });
  $("signalReport").onclick = () =>
    eventReport().catch((e) => status(e.message, "error"));
  $("closeReport").onclick = () => {
    $("eventReport").hidden = true;
  };
  document.addEventListener("keydown", (e) => {
    if (
      ["INPUT", "TEXTAREA", "SELECT"].includes(
        (e.target as HTMLElement).tagName,
      ) ||
      !(e.ctrlKey || e.metaKey)
    )
      return;
    const k = e.key.toLowerCase();
    if (k === "f") {
      e.preventDefault();
      if (e.shiftKey) toggleFilter();
      else $("findSignal").focus();
    } else if (["c", "x", "v"].includes(k)) {
      if (window.getSelection()?.toString()) return;
      e.preventDefault();
      if (k === "v") pasteSignals();
      else {
        copySignals();
        if (k === "x") action("remove");
      }
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      move(e.key === "ArrowUp" ? -1 : 1);
    }
  });
  function requestRows() {
    window.dispatchEvent(new CustomEvent("wave-rebuild"));
  }
  document.addEventListener("pointerdown", (e) => {
    if (!menu.contains(e.target as Node)) menu.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") menu.hidden = true;
  });
  $("tracks").addEventListener("dragover", (e) => {
    if (e.dataTransfer.types.includes("application/x-wave-signals"))
      e.preventDefault();
  });
  $("tracks").addEventListener("drop", (e) => {
    const raw = e.dataTransfer.getData("application/x-wave-signals");
    if (!raw) return;
    e.preventDefault();
    try {
      const signals = JSON.parse(raw);
      if (
        !Array.isArray(signals) ||
        signals.length > 100000 ||
        signals.some(
          (s) => typeof s.id !== "string" || typeof s.name !== "string",
        )
      )
        throw Error("Invalid signal drag");
      uiAction("addSignals", { signals }).catch(
        (e) => ($("status").textContent = e.message),
      );
    } catch (err) {
      $("status").textContent = err.message;
    }
  });
  for (const [id, isB] of [
    ["cursorAInput", false],
    ["cursorBInput", true],
  ] as const)
    $(id).onchange = () => {
      if (!meta) return;
      const input = $(id).value.replace(/[,_]/g, "").trim();
      const value = displayToWaveTick(input, displayFactor);
      if (value === undefined || value < BigInt(meta.start) || value > BigInt(meta.end)) {
        const cursor = isB ? cursorB : cursorA;
        $(id).value = cursor == null ? "" : displayWaveTick(cursor, displayFactor);
        return;
      }
      const tick = waveTick(value);
      $(id).value = displayWaveTick(tick, displayFactor);
      if (isB) cursorB = tick;
      else cursorA = tick;
      persist();
      render();
    };
  const canvas = $("canvas"),
    box = document.createElement("div");
  box.id = "zoomBox";
  box.hidden = true;
  $("plot").append(box);
  let pointer = null;
  const tick = (x) =>
    Math.round(
      start +
        (Math.max(
          0,
          Math.min(canvas.clientWidth, x - canvas.getBoundingClientRect().left),
        ) /
          canvas.clientWidth) *
          (end - start),
    );
  canvas.onpointerdown = (e) => {
    canvas.focus();
    canvas.setPointerCapture(e.pointerId);
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      vscode.postMessage({
        type: "navigateScope",
        direction: e.button === 3 ? "back" : "forward",
      });
      return;
    }
    pointer = { x: e.clientX, start, end, origin: plotOrigin, button: e.button, shift: e.shiftKey };
    if (e.button !== 0) e.preventDefault();
  };
  canvas.onpointermove = (e) => {
    if (!pointer) return;
    if (pointer.button === 1 || pointer.button === 2) {
      const dx = e.clientX - pointer.x;
      if (Math.abs(dx) > 5 || pointer.panning) {
        pointer.panning = true;
        const shift =
          (-dx / canvas.clientWidth) * (pointer.end - pointer.start);
        const ticks = BigInt(Math.round(shift));
        setAbsoluteWindow(pointer.origin + BigInt(pointer.start) + ticks,
          pointer.origin + BigInt(pointer.end) + ticks, true);
      }
      return;
    }
    if (pointer.button !== 0 || pointer.shift) return;
    const left = canvas.getBoundingClientRect().left,
      a = pointer.x - left,
      b = e.clientX - left;
    if (Math.abs(a - b) > 5) {
      box.hidden = false;
      box.style.left = Math.max(0, Math.min(a, b)) + "px";
      box.style.width = Math.abs(a - b) + "px";
    }
  };
  canvas.onpointerup = (e) => {
    if (!pointer) return;
    const p = pointer;
    pointer = null;
    box.hidden = true;
    const dx = e.clientX - p.x;
    if (p.button === 0) {
      if (Math.abs(dx) > 5 && !p.shift) {
        const a = tick(p.x),
          b = tick(e.clientX);
        if (a !== b) setWindow(Math.min(a, b), Math.max(a, b));
      } else {
        if (p.shift) cursorB = viewportTick(tick(e.clientX));
        else cursorA = viewportTick(tick(e.clientX));
        persist();
        render();
      }
    } else if (p.panning || Math.abs(dx) > 5) {
      const shift = (-dx / canvas.clientWidth) * (p.end - p.start);
      const ticks = BigInt(Math.round(shift));
      setAbsoluteWindow(p.origin + BigInt(p.start) + ticks, p.origin + BigInt(p.end) + ticks);
    } else if (p.button === 2) showMenu(e.clientX, e.clientY);
  };
  canvas.onpointercancel = () => {
    pointer = null;
    box.hidden = true;
  };
  canvas.oncontextmenu = (e) => e.preventDefault();
  // Hover uses loaded source blocks first. Point reads are debounced and never
  // populate the viewport cache or change either cursor.
  const tooltip = $("waveTooltip"),
    hoverLine = document.createElement("div"),
    hoverBand = document.createElement("div");
  hoverLine.id = "hoverLine";
  hoverBand.id = "hoverBand";
  hoverLine.hidden = true;
  hoverBand.hidden = true;
  $("plot").append(hoverBand, hoverLine);
  let hover = null,
    hoverTimer = 0,
    hoverFrame = 0,
    hoverFlight = null,
    hoverSequence = 0;
  const hoverCache = new Map();
  function hideHover() {
    hover = null;
    clearTimeout(hoverTimer);
    tooltip.hidden = true;
    hoverLine.hidden = true;
    hoverBand.hidden = true;
  }
  clearWaveHover = hideHover;
  const tooltipToggle = $("toggleTooltip");
  tooltipToggle.checked = tooltipEnabled;
  tooltipToggle.onchange = () => setTooltip(tooltipToggle.checked);
  function hoverHit(e) {
    if (!tooltipEnabled || !meta || e.buttons || pointer || draggingMarker)
      return null;
    const rect = canvas.getBoundingClientRect(),
      y = e.clientY - rect.top;
    if (y < timelineHeight || y >= canvas.clientHeight) return null;
    const position = rowAtPixel(y - timelineHeight + $("tracks").scrollTop),
      item = displayRows[position];
    if (item?.index === undefined) return null;
    const signal = chosen[item.index];
    if (!signal) return null;
    const time = Math.round(
      start +
        (Math.max(0, Math.min(rect.width, e.clientX - rect.left)) /
          rect.width) *
          (end - start),
    );
    return {
      signal,
      time,
      tick: viewportTick(time),
      x: e.clientX,
      y: e.clientY,
      plotX: e.clientX - rect.left,
      rowY: timelineHeight + rowOffsets[position] - $("tracks").scrollTop,
      window: windowStart + ":" + windowEnd,
    };
  }
  function hoverBlock(hit) {
    const read = data[hit.signal.id];
    if (coversTick(read, hit.time)) {
      const events = read.block.events;
      return { raw: sampleValue(events, hit.time, hit.signal) };
    }
    return hoverCache.get(hit.signal.id + ":" + hit.tick);
  }
  function showHover() {
    if (!hover) return;
    const hit = hover;
    if (hit.window !== windowStart + ":" + windowEnd) {
      hideHover();
      return;
    }
    const result = hoverBlock(hit),
      signal = hit.signal,
      raw = result?.raw,
      projected = WaveSignal.project(raw, signal),
      label = WaveSignal.label(signal),
      path =
        signal.scope +
        "." +
        WaveSignal.label({ ...signal, displayName: undefined });
    tooltip.replaceChildren();
    const title = document.createElement("strong");
    title.textContent = signal.text ? label : label + " · " + signal.width + " bit";
    const full = document.createElement("div");
    full.className = "hoverPath";
    full.textContent = path;
    const time = document.createElement("div");
    const axisName =
      meta?.axis === "frequency"
        ? localize("频率")
        : meta?.axis === "sweep"
          ? meta.sweep?.name || localize("扫描")
          : localize("时间");
    time.textContent =
      axisName +
      " " +
      timeLabel(hit.tick) +
      " · ΔA " +
      timeLabel(BigInt(hit.tick) - BigInt(cursorA), true);
    tooltip.append(title, full, time);
    if (signal.annotation) {
      const annotation = document.createElement("div");
      annotation.className = "hoverAnnotation";
      annotation.textContent = [
        signal.annotation.tags.map((tag) => "#" + tag).join(" "),
        signal.annotation.note,
      ]
        .filter(Boolean)
        .join("\n");
      tooltip.append(annotation);
    }
    if (result?.error) {
      const note = document.createElement("div");
      note.className = "hoverWarning";
      note.textContent = result.error;
      tooltip.append(note);
    } else if (!result) {
      const loading = document.createElement("div");
      loading.textContent = localize("读取此时刻的值…");
      tooltip.append(loading);
    } else if (raw == null) {
      const empty = document.createElement("div");
      empty.textContent = localize("此时刻没有已记录的值");
      tooltip.append(empty);
    } else {
      const decoded =
        uartLabelAt(signal, hit.time) ||
        (showDecodedValues.checked &&
          signal.decoder &&
          decodeWord(signal.decoder, projected, signal.width));
      for (const [name, value] of [
        ...(decoded ? [[localize("解码"), decoded]] : []),
        [localize("值"), formatSignal(raw, signal)],
        ...(signal.text ? [] : [
          ["Hex", format(projected, signal.width, "hex")],
          ["Binary", format(projected, signal.width, "bin")],
          ["Unsigned / Signed", format(projected, signal.width, "unsigned") +
            " / " + format(projected, signal.width, "signed")],
        ]),
      ]) {
        const row = document.createElement("div"),
          key = document.createElement("span"),
          text = document.createElement("code");
        key.textContent = name;
        row.className = "hoverValue";
        key.className = "hoverKey";
        text.textContent =
          value.length > 1024
            ? value.slice(0, 1024) + localize("…（值过长，已截断显示）")
            : value;
        row.append(key, text);
        tooltip.append(row);
      }
    }
    if (data[signal.id]?.block.truncated && readEnd(data[signal.id]) < end) {
      const warning = document.createElement("div");
      warning.className = "hoverWarning";
      warning.textContent = overviews.get(
        overviewKey(viewportOverview(signal.id)),
      )?.length
        ? localize("当前显示波形概览，悬停值按原始采样查询。")
        : localize("当前视图仅读取了部分原始事件，悬停值会单独查询。");
      tooltip.append(warning);
    }
    tooltip.hidden = false;
    const bounds = tooltip.getBoundingClientRect();
    tooltip.style.left =
      Math.max(6, Math.min(hit.x + 14, innerWidth - bounds.width - 6)) + "px";
    tooltip.style.top =
      Math.max(
        6,
        hit.y + bounds.height + 16 > innerHeight
          ? hit.y - bounds.height - 12
          : hit.y + 16,
      ) + "px";
    hoverLine.hidden = false;
    hoverLine.style.left = hit.plotX + "px";
    hoverLine.style.top = timelineHeight + "px";
    hoverBand.hidden = false;
    const bandTop = Math.max(timelineHeight, hit.rowY);
    const bandBottom = Math.min(
      canvas.clientHeight,
      hit.rowY + (hit.signal.rowHeight ?? rowHeight),
    );
    hoverBand.style.top = bandTop + "px";
    hoverBand.style.height = bandBottom - bandTop + "px";
  }
  function requestHover() {
    if (!hover || hoverFlight || hoverBlock(hover)) return;
    const hit = hover,
      request = "hover:" + ++hoverSequence;
    hoverFlight = { request, key: hit.signal.id + ":" + hit.tick };
    vscode.postMessage({
      type: "query",
      signals: [hit.signal.id],
      start: hit.tick,
      end: hit.tick,
      request,
    });
  }
  canvas.addEventListener("pointermove", (e) => {
    const next = hoverHit(e);
    if (!next) {
      hideHover();
      return;
    }
    const changed =
      !hover ||
      key(next.signal) !== key(hover.signal) ||
      next.time !== hover.time;
    hover = next;
    if (!hoverFrame)
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        showHover();
      });
    if (changed) {
      clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(requestHover, 180);
    }
  });
  canvas.addEventListener("pointerleave", hideHover);
  canvas.addEventListener("blur", hideHover);
  canvas.addEventListener("pointerdown", hideHover);
  canvas.addEventListener("wheel", hideHover, { passive: true });
  $("tracks").addEventListener("scroll", hideHover, { passive: true });
  window.addEventListener("resize", hideHover);
  document.addEventListener("visibilitychange", hideHover);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideHover();
  });
  document.addEventListener("pointerdown", (e) => {
    if (e.target !== canvas) hideHover();
  });
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "metadata" || m.type === "backendChanged") {
      hoverCache.clear();
      hoverFlight = null;
      hideHover();
    }
    if (m.type === "data" && hoverFlight?.request === m.request) {
      const flight = hoverFlight;
      hoverFlight = null;
      const block = Object.values(m.result as QueryResult)[0],
        value = block?.truncated
          ? { error: localize("该时刻事件被截断，无法确认精确值") }
          : { raw: block?.events.at(-1)?.[1] };
      hoverCache.set(flight.key, value);
      while (hoverCache.size > 128)
        hoverCache.delete(hoverCache.keys().next().value);
      if (hover) {
        showHover();
        clearTimeout(hoverTimer);
        hoverTimer = window.setTimeout(requestHover, 180);
      }
    } else if (
      m.type === "error" &&
      m.origin === "query" &&
      hoverFlight &&
      m.request === hoverFlight.request
    ) {
      const flight = hoverFlight;
      hoverFlight = null;
      hoverCache.set(flight.key, { error: m.message });
      while (hoverCache.size > 128)
        hoverCache.delete(hoverCache.keys().next().value);
      showHover();
    }
  });
  window.waveHover = {
    refresh: () => {
      if (hover) {
        const updated = hoverHit({
          clientX: hover.x,
          clientY: hover.y,
          buttons: 0,
        });
        if (updated && key(updated.signal) === key(hover.signal))
          hover = updated;
        else hideHover();
        showHover();
      }
    },
  };
  window.waveWorkflow = {
    scope: selectScope,
    selectedScope: () => scope,
    menu: showMenu,
    groupsChanged,
    editGroup,
    editAnnotation,
    groupMenu,
  };
  groupsChanged();
})();
