// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import type * as vscode from "vscode";
import { fsdbContentHash } from "./rtl-execution";
import type { VerificationEvent } from "./verification-events";
import { parseWaveTick } from "./shared/wave-tick";
import { femtosecondsPerTick } from "./wave-time";
import { validTransactionId } from "./shared/fsdb-reference";
import { assertFsdbRecordingIdentity } from "./fsdb-recording";
import type {
  TransactionHierarchyMode, TransactionRowMode, TransactionScope, TransactionTrackColor, TransactionTrackConditions, TransactionTrackLayout,
  TransactionTrackRef, TransactionTrackText, TransactionOverviewMode,
  VirtualStreamDefinition,
} from "./wave-virtual-stream-project";
import { isHierarchyRowMode, isVerdiHierarchyMode, separatesTransactionMessages } from "./wave-virtual-stream-project";
import {
  readVerdiTransactionSession, verdiTransactionTime, writeVerdiTransactionSession,
} from "./wave-verdi-transaction-session";
import {
  bindTransactionReference,
  compileTransactionCondition,
  readTransactionColorList,
  readTransactionConditions,
  transactionQuickFilterFields,
  transactionNumericValue as numericValue,
  writeTransactionConditions,
  writeTransactionColorList,
  type TransactionCondition,
  type TransactionKey,
} from "./wave-transaction-conditions";
import {
  onTransactionSelected,
  selectTransaction,
  transactionRecording,
  type TransactionSelectionChannel,
} from "./wave-transaction-selection";
import {
  recordedRelationHighlights, transactionRelationHighlights, transactionStreamRelations, type TransactionRelationHighlight,
} from "./wave-transaction-relations";
import { displayRadices, formatTransactionAttribute, type DisplayRadix } from "./wave-transaction-attribute";
import {
  readVerdiTransactionColumns, verdiColumnIds, verdiTransactionColumns,
  visibleVerdiColumnGroups, writeVerdiTransactionColumns,
} from "./wave-verdi-transaction-columns";

export { formatTransactionAttribute } from "./wave-transaction-attribute";

type TimeRange = { start: string; end: string };
type TimelineTime = TimeRange & { cursor: string };
type TrackInterval = [start: string, end: string | null];
type TrackLabel = [...TrackInterval, lines: string[]];
type TrackCount = { start: string; end: string; count: number };
type TrackGeometry = { intervals: TrackInterval[]; bins?: TrackCount[] };
type TrackWindow = TrackGeometry & {
  status: string;
  highlights?: (TrackGeometry & { color: string })[];
  related?: TrackInterval[];
  labels?: TrackLabel[];
};
export type { TransactionOverviewMode } from "./wave-virtual-stream-project";
type TableSort = { column: string; descending: boolean };
const defaultColumns = [
  { key: "transaction", label: "Transaction" },
  { key: "stream", label: "Stream" },
  { key: "start", label: "Start" },
  { key: "end", label: "End" },
];
const verdiTableFields = new Map([
  ["$label", "transaction"], ["$stream", "stream"], ["$beginTime", "start"], ["$endTime", "end"],
]);
const verdiFieldNames = new Map([...verdiTableFields].map(([name, key]) => [key, name]));
const verdiBuiltinNames = new Set<string>(verdiTransactionColumns);
const attributePrefix = "attribute:";
const transactionTextBuiltins = ["$label", "$beginTime", "$endTime", "$type"];
const maxTransactionDetailFields = 10;
type ColumnLayout = {
  version: 1;
  columns: string[][];
  radices: Record<string, DisplayRadix>;
};

function columnLabel(key: string) {
  return defaultColumns.find(column => column.key === key)?.label ??
    key.slice(attributePrefix.length);
}

export function readTransactionColumnLayout(value: unknown): ColumnLayout {
  const layout = value as ColumnLayout;
  if (!layout || layout.version !== 1 || !Array.isArray(layout.columns) ||
      !layout.columns.every(group => Array.isArray(group) && group.length > 0 &&
        group.every(key => typeof key === "string" && (key.length > attributePrefix.length &&
          key.startsWith(attributePrefix) ||
          group.length === 1 && defaultColumns.some(column => column.key === key)))) ||
      !layout.radices || typeof layout.radices !== "object" || Array.isArray(layout.radices) ||
      !Object.entries(layout.radices).every(([key, radix]) =>
        key.length > attributePrefix.length && key.startsWith(attributePrefix) && displayRadices.includes(radix)))
    throw Error("Invalid transaction column layout.");
  const keys = layout.columns.flat();
  if (new Set(keys).size !== keys.length || !defaultColumns.every(column => keys.includes(column.key)))
    throw Error("The layout must include the standard columns and contain no duplicate columns.");
  return { version: 1, columns: layout.columns, radices: layout.radices };
}

function attribute(event: VerificationEvent, name: string) {
  return event.nativeTransaction?.attributes.find(item => item.name === name);
}

function attributeNumber(item: NonNullable<ReturnType<typeof attribute>>) {
  return numericValue(item.format, item.value);
}

function tableValue(event: VerificationEvent, column: string): string | bigint | undefined {
  if (column === "transaction") return event.nativeTransaction?.label;
  if (column === "stream") return event.nativeTransaction?.stream;
  if (column === "start") return parseWaveTick(event.tick);
  if (column === "end") return parseWaveTick(event.endTick);
  const item = attribute(event, column.slice(attributePrefix.length));
  if (!item || item.format === "unavailable") return;
  return attributeNumber(item) ?? (item.format === "tag" ? "Present" : item.value);
}

export function sortTransactionRecords<T>(
  rows: readonly T[],
  event: (row: T) => VerificationEvent,
  sort: TableSort,
) {
  return orderRecords(rows, row => tableValue(event(row), sort.column), sort.descending);
}

function orderRecords<T>(
  rows: readonly T[],
  key: (row: T) => string | bigint | undefined,
  descending: boolean,
) {
  const direction = descending ? -1 : 1;
  return rows.map(row => ({ row, value: key(row) }))
    .sort(({ value: left }, { value: right }) => {
      if (left === undefined) return right === undefined ? 0 : 1;
      if (right === undefined) return -1;
      if (typeof left === "bigint" && typeof right === "bigint")
        return direction * (left < right ? -1 : left > right ? 1 : 0);
      if (typeof left !== typeof right) return direction * (typeof left === "bigint" ? -1 : 1);
      return direction * String(left).localeCompare(String(right));
    }).map(({ row }) => row);
}
type TransactionOrderKeys = [id: string, value: TransactionKey | null][];
type TransactionKeys = {
  keys: TransactionOrderKeys;
  partial: boolean;
  scaleFs?: string;
};
function orderTransactionKeys(keys: TransactionOrderKeys, descending: boolean) {
  return orderRecords(keys, ([, value]) => value ?
    numericValue(...value) ?? (value[0] === "tag" ? "Present" : value[1]) : undefined,
  descending).map(([id]) => id);
}

export function unfinishedTransactionIds(keys: TransactionOrderKeys) {
  return keys.filter(([, value]) => value?.[0] === "integer" && value[1] === "1").map(([id]) => id);
}

export type TransactionTimelineOrdering = {
  keys(column: string, signal: AbortSignal): Promise<TransactionKeys>;
  details(ids: string[], signal: AbortSignal): Promise<VerificationEvent[]>;
};
const lookupModes = {
  transaction: "Transaction name",
  stream: "Stream name",
  unfinished: "Unfinished transaction",
  contains: "Attribute contains",
  equals: "Attribute equals",
  expression: "Attribute expression",
  id: "Recording ID",
  start: "Start time",
};
type LookupMode = keyof typeof lookupModes;
type LookupQuery = { mode: LookupMode; name: string; value: string; allTabs: boolean };
type SearchMode = Exclude<LookupMode, "id" | "start">;
type MatchQuery = { mode: SearchMode; name: string; value: string };
type TabMatches = { ids: string[]; partial: boolean };
type VirtualTransactionStream = { definition: VirtualStreamDefinition; ids: string[] };
export const virtualStreamScope = (name: string) => JSON.stringify(["virtual", name]);
export type TransactionTimelineTab = {
  filename: string;
  recording: string;
  scope: string;
  virtual?: string;
  restoreTracks?(layout: TransactionTrackLayout, signal: AbortSignal): Promise<boolean | undefined>;
  dispose(): void;
  reveal(): void;
  cancelSearch(): void;
  refresh?(): Promise<void>;
  match(query: MatchQuery, signal: AbortSignal): Promise<TabMatches>;
  selectMatch(id: string, query: LookupQuery, status: string, signal: AbortSignal): Promise<boolean>;
};
type TransactionTimelineTabs = {
  open: Set<TransactionTimelineTab>;
  recordingIdentity?: string;
  scope: string;
  stream?: string;
  column?: vscode.ViewColumn;
  nativeScope?: TransactionScope;
  markInitialSelection?: boolean;
  pickTracks(selected: TransactionTrackRef[], signal: AbortSignal): Promise<TransactionTrackRef[] | undefined>;
  countDisplayRows(ref: TransactionTrackRef, signal: AbortSignal, mode?: TransactionRowMode): Promise<number>;
  hierarchyLayout(ref: TransactionTrackRef, signal: AbortSignal, mode?: TransactionHierarchyMode):
    Promise<{ rowCount: number; verdiRowCount: number } | undefined>;
  hasMixedMessageRows(ref: TransactionTrackRef, signal: AbortSignal): Promise<boolean>;
  readRelationNames(signal: AbortSignal): Promise<string[]>;
  readRelatedTracks(id: string, roles: TransactionRelationHighlight[], signal: AbortSignal): Promise<{
    endpoints: VerificationEvent[];
    incomplete: boolean;
  }>;
  readTracks(refs: TransactionTrackRef[], signal: AbortSignal): Promise<TransactionTrackSource[]>;
  saveTracks(refs: TransactionTrackRef[], conditions?: TransactionTrackConditions[],
    collapsed?: TransactionTrackRef[], text?: TransactionTrackText | null,
    overviewMode?: TransactionOverviewMode): void;
  createVirtualStream(definition: VirtualStreamDefinition, column: vscode.ViewColumn | undefined, signal: AbortSignal): Promise<void>;
  reopenVirtualStreams(column: vscode.ViewColumn | undefined, signal: AbortSignal): Promise<void>;
  removeVirtualStream(name: string): void;
  pickStreams(title: string, signal: AbortSignal): Promise<string[] | undefined>;
  openStreams(column?: vscode.ViewColumn): Promise<void>;
};

function searchNumber(value: string) {
  if (!/^-?(?:\d+|0x[0-9a-f]+|0b[01]+)$/i.test(value)) return;
  return value.startsWith("-") ? -BigInt(value.slice(1)) : BigInt(value);
}

function nearestTransactionStart(keys: TransactionOrderKeys, target: bigint) {
  let nearest: bigint | undefined;
  let result: string | undefined;
  for (const [id, value] of keys) {
    const tick = value?.[0] === "integer" ? parseWaveTick(value[1]) : undefined;
    if (tick === undefined || tick > target || (nearest !== undefined && tick <= nearest))
      continue;
    nearest = tick;
    result = id;
  }
  return result;
}
export type TransactionTimelineClock = {
  bounds: TimeRange;
  scale: string;
  current(): TimelineTime;
  subscribe(change: () => void): { dispose(): void };
  apply(change: TimeRange | { cursor: string }): Promise<unknown>;
  readWindow?(range: TimeRange, signal: AbortSignal, overviewMode?: TransactionOverviewMode): Promise<{
    events: VerificationEvent[];
    partial: boolean;
    overview?: { counts: number[]; partial: boolean; semantics?: TransactionOverviewMode };
  }>;
  readPage?(range: TimeRange, offset: number, limit: number, signal: AbortSignal):
    Promise<{ events: VerificationEvent[]; more: boolean }>;
};

type TransactionMatchClock = TransactionTimelineClock & {
  transactionIds: ReadonlySet<string>;
  colorWindow(range: TimeRange, bins: number, claimed: Set<string>, included?: ReadonlySet<string>):
    TrackGeometry & { count: number; partial: boolean };
};

export type TransactionTrackSource = {
  transactionIds?: ReadonlySet<string>;
  ref: TransactionTrackRef;
  label: string;
  readWindow: NonNullable<TransactionTimelineClock["readWindow"]>;
  readPage?: TransactionTimelineClock["readPage"];
  filter?(expressions: string[], signal: AbortSignal): Promise<TransactionMatchClock>;
};

type TrackColorRule = TransactionTrackColor & { clock?: TransactionMatchClock };

type TransactionTrack = {
  id: number;
  label?: string;
  source?: TransactionTrackSource;
  window: TrackWindow;
  events: VerificationEvent[];
  readWindow?: TransactionTimelineClock["readWindow"];
  readPage?: TransactionTimelineClock["readPage"];
  filter?: { expression: string; clock: TransactionMatchClock };
  colors?: TrackColorRule[];
};

export function virtualStreamClock(
  clock: TransactionTimelineClock,
  ids: string[],
  starts: TransactionKeys,
  ends: TransactionKeys,
  details: TransactionTimelineOrdering["details"],
  partial: boolean,
): TransactionMatchClock {
  const sourceScale = parseWaveTick(starts.scaleFs);
  const targetScale = femtosecondsPerTick(clock.scale);
  if (!sourceScale || sourceScale !== parseWaveTick(ends.scaleFs))
    throw Error("The FSDB transaction time unit is unavailable or changed.");
  const startKeys = new Map(starts.keys);
  const endKeys = new Map(ends.keys);
  const convert = (key: TransactionKey | null | undefined) => {
    const tick = key?.[0] === "integer" ? parseWaveTick(key[1]) : undefined;
    if (tick === undefined) return;
    const fs = tick * sourceScale;
    return fs % targetScale === 0n ? fs / targetScale : undefined;
  };
  const intervals: { id: string; start: bigint; end?: bigint }[] = [];
  for (const id of ids) {
    const start = convert(startKeys.get(id));
    const endKey = endKeys.get(id);
    const end = convert(endKey);
    if (start !== undefined && (endKey === null || (end !== undefined && start <= end)))
      intervals.push({ id, start, end });
  }
  const partialTiming = partial || ends.partial || intervals.length !== ids.length;
  const transactionIds = new Set(ids);
  function visible(lower: bigint, upper: bigint) {
    return intervals.filter(({ start, end }) => start < upper &&
      (end === undefined || (start === end ? start >= lower : end > lower)));
  }
  return {
    ...clock,
    transactionIds,
    colorWindow(range, binCount, claimed, included) {
      const lower = BigInt(range.start);
      const upper = BigInt(range.end);
      const inView = visible(lower, upper).filter(({ id }) => {
        if (claimed.has(id) || (included && !included.has(id))) return false;
        claimed.add(id);
        return true;
      });
      const result = { count: inView.length, partial: partialTiming };
      if (!binCount) return {
        ...result,
        intervals: inView.map(({ start, end }) => [String(start), end === undefined ? null : String(end)]),
      };
      const span = upper - lower;
      const size = BigInt(binCount);
      const counts = Array<number>(binCount).fill(0);
      for (const { start } of inView) {
        const offset = start > lower ? start - lower : 0n;
        counts[Number(offset * size / span)]++;
      }
      return { ...result, ...trackBins(range, counts) };
    },
    async readWindow(range, signal, overviewMode = "transaction-start") {
      const lower = BigInt(range.start);
      const upper = BigInt(range.end);
      const inView = visible(lower, upper);
      if (inView.length > 512) {
        const span = upper - lower;
        const size = span < 128n ? span : 128n;
        const counts = Array<number>(Number(size)).fill(0);
        for (const { start, end: rawEnd } of inView) {
          const end = rawEnd === undefined ? upper : rawEnd;
          const first = start > lower ? start : lower;
          const firstBin = Number((first - lower) * size / span);
          if (overviewMode === "transaction-start") {
            counts[Math.min(firstBin, counts.length - 1)]++;
            continue;
          }
          const finish = end > upper ? upper : end;
          const lastBin = finish <= first ? firstBin :
            Number(((finish - 1n) - lower) * size / span);
          for (let bin = firstBin; bin <= Math.min(lastBin, counts.length - 1); bin++) counts[bin]++;
        }
        return { events: [], partial: partialTiming, overview: { counts, partial: partialTiming, semantics: overviewMode } };
      }
      const events = inView.length ? await details(inView.map(({ id }) => id), signal) : [];
      return { events, partial: partialTiming || events.length !== inView.length };
    },
    async readPage(range, offset, limit, signal) {
      const inView = visible(BigInt(range.start), BigInt(range.end));
      const page = inView.slice(offset, offset + limit);
      if (!page.length) return { events: [], more: false };
      const found = await details(page.map(({ id }) => id), signal);
      const byId = new Map(found.map(event => [event.nativeTransaction?.id, event]));
      return {
        events: page.flatMap(({ id }) => {
          const event = byId.get(id);
          return event ? [event] : [];
        }),
        more: offset + limit < inView.length,
      };
    },
  };
}

async function matchExpressions(
  expressions: string[], keys: TransactionTimelineOrdering["keys"],
  signal: AbortSignal, assertCurrent: () => void,
): Promise<TabMatches> {
  const conditions = expressions.map(compileTransactionCondition);
  const columns = new Map<string, Map<string, TransactionKey | null>>();
  let scaleFs: bigint | undefined;
  let candidates: string[] = [];
  let partial = false;
  for (const column of new Set(conditions.flatMap(condition => [...condition.keys]))) {
    const result = await keys(column, signal);
    signal.throwIfAborted();
    assertCurrent();
    const unit = parseWaveTick(result.scaleFs);
    if (!unit || (scaleFs !== undefined && scaleFs !== unit))
      throw Error("The FSDB transaction time unit is unavailable or changed.");
    if (scaleFs === undefined) candidates = result.keys.map(([id]) => id);
    scaleFs = unit;
    partial ||= result.partial;
    columns.set(column, new Map(result.keys));
  }
  if (!scaleFs) return { ids: [], partial };
  const unit = scaleFs;
  const ids = candidates.filter(id => conditions.every(condition =>
    condition.keys.every(column => columns.get(column)?.has(id)) &&
    condition.matches(column => columns.get(column)?.get(id), unit)));
  return { ids, partial };
}

export async function prepareVirtualStream(
  filename: string,
  definition: VirtualStreamDefinition,
  ordering: TransactionTimelineOrdering,
  clock: TransactionTimelineClock | undefined,
  assertCurrent: () => void,
  signal: AbortSignal,
  preview = true,
  allowedIds?: ReadonlySet<string>,
) {
  const selection = definition.selectedResults;
  if (selection && await fsdbContentHash(filename) !== selection.sha256)
    throw Error("The FSDB contents changed. Create a new virtual stream from the search results.");
  signal.throwIfAborted();
  assertCurrent();
  let keys = ordering.keys;
  if (definition.streams) {
    const streamKeys = await keys("stream", signal);
    const selected = new Set(definition.streams);
    const rows = streamKeys.keys.filter(([, value]) => value?.[0] === "text" && selected.has(value[1]));
    const ids = new Set(rows.map(([id]) => id));
    keys = async (column, signal) => {
      if (column === "stream") return { ...streamKeys, keys: rows };
      const result = await ordering.keys(column, signal);
      return { ...result, keys: result.keys.filter(([id]) => ids.has(id)),
        partial: result.partial || streamKeys.partial };
    };
  }
  const matches = definition.expressions.length ?
    await matchExpressions(definition.expressions, keys, signal, assertCurrent) :
    { ids: selection?.ids ?? [], partial: false };
  if (selection && definition.expressions.length) {
    const selectedIds = new Set(selection.ids);
    matches.ids = matches.ids.filter(id => selectedIds.has(id));
  }
  if (allowedIds) matches.ids = matches.ids.filter(id => allowedIds.has(id));
  const memberIds = new Set(matches.ids);
  const times = await keys("start", signal);
  const ids = orderTransactionKeys(times.keys.filter(([id]) => memberIds.has(id)), false);
  const timed = new Set(ids);
  const incomplete = matches.partial || selection?.partial === true || times.partial || ids.length !== memberIds.size;
  for (const id of matches.ids) if (!timed.has(id)) ids.push(id);
  const initial = preview ? ids.slice(0, 200) : [];
  const events = initial.length ? await ordering.details(initial, signal) : [];
  const streamClock = clock && virtualStreamClock(clock, ids, times,
    await keys("end", signal), ordering.details, incomplete);
  signal.throwIfAborted();
  assertCurrent();
  return { events, clock: streamClock, partial: incomplete || events.length !== initial.length,
    stream: { definition, ids } };
}

function trackIntervals(events: VerificationEvent[]) {
  return events.flatMap<TrackInterval>(event => {
    const start = parseWaveTick(event.tick);
    const end = parseWaveTick(event.endTick);
    if (!event.nativeTransaction || start === undefined) return [];
    return [[String(start), end === undefined ? null : String(end)]];
  });
}

function trackLabels(
  events: VerificationEvent[], text: Pick<TransactionTrackText, "names" | "detail" | "limit">,
  selectedFields: string[] | undefined, radices: ColumnLayout["radices"],
) {
  const fields = selectedFields && new Set(selectedFields);
  const lineLimit = text.detail ? Math.min(text.limit || maxTransactionDetailFields, maxTransactionDetailFields) + 1 : Infinity;
  return events.flatMap<TrackLabel>(event => {
    const native = event.nativeTransaction;
    const start = parseWaveTick(event.tick);
    if (!native || start === undefined) return [];
    const end = parseWaveTick(event.endTick);
    const title = native.label || native.category;
    const lines: string[] = [];
    if (text.detail || fields) {
      const append = (name: string, value: string) => {
        if (text.detail || fields?.has(name)) lines.push(text.names ? name + " = " + value : value);
      };
      append("$label", title);
      if (!text.detail) {
        append("$beginTime", event.nativeTime?.start ?? String(start));
        const endTick = event.nativeTime?.end ?? event.endTick;
        if (endTick !== undefined) append("$endTime", endTick);
      }
      append("$type", native.category);
      for (const item of native.attributes) {
        if (lines.length >= lineLimit) break;
        if (!(text.detail || fields?.has(item.name)) || item.format === "unavailable") continue;
        const value = formatTransactionAttribute(item, radices[attributePrefix + item.name] ??
          (item.format === "binary" ? "Hex" : "Raw"));
        append(item.name, value);
      }
    }
    return [[String(start), end === undefined ? null : String(end), lines.length ? lines : [title]]];
  });
}

function trackBins(range: TimeRange, counts: number[]): TrackGeometry {
  const start = BigInt(range.start);
  const span = BigInt(range.end) - start;
  const size = BigInt(counts.length);
  const edge = (index: number) => String(start + (span * BigInt(index) + size - 1n) / size);
  return { intervals: [], bins: counts.map((count, index) => ({ start: edge(index), end: edge(index + 1), count })) };
}

function timelineTrackScript(time: TimelineTime, bounds: TimeRange, initial: [number, TrackWindow][]) {
  return `
    let time = ${JSON.stringify(time)};
    const [minimum, maximum] = ${JSON.stringify([bounds.start, bounds.end])}.map(BigInt);
    const toIntervals = items => items.map(([start, end]) =>
      [BigInt(start), end === null ? null : BigInt(end)]);
    const tracks = new Map(
      Array.from(document.querySelectorAll('canvas[data-transaction-track]'), canvas =>
        [Number(canvas.dataset.transactionTrack), {
          canvas, text: canvas.parentElement.querySelector('.transaction-track-text'),
          status: document.querySelector('[data-track-status="' + canvas.dataset.transactionTrack + '"]'),
        }]),
    );
    function applyWindow(track, window) {
      track.intervals = toIntervals(window.intervals);
      track.bins = window.bins ?? [];
      track.highlights = (window.highlights ?? []).map(highlight => ({
        ...highlight, intervals: toIntervals(highlight.intervals),
      }));
      track.related = toIntervals(window.related ?? []);
      track.labels = (window.labels ?? []).map(([start, end, lines]) =>
        [BigInt(start), end === null ? null : BigInt(end), lines]);
      track.labels.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      track.status.textContent = window.status;
    }
    for (const [id, window] of ${JSON.stringify(initial).replaceAll("<", "\\u003c")}) applyWindow(tracks.get(id), window);
    const range = document.querySelector('#time-range');
    const cursorForm = document.querySelector('#time-cursor');
    const status = document.querySelector('#time-status');
    function draw({canvas: track, text, intervals, bins, highlights, related, labels}) {
      const first = BigInt(time.start);
      const last = BigInt(time.end);
      const cursor = BigInt(time.cursor);
      const cssWidth = track.clientWidth;
      const leftAt = tick => Number(tick - first) / Number(last - first) * cssWidth;
      const labelElements = document.createDocumentFragment();
      let fieldRows = 0;
      for (let index = 0; index < labels.length; index++) {
        const [start, end, lines] = labels[index];
        const left = Math.max(0, leftAt(start));
        const right = Math.min(cssWidth, leftAt(end ?? last), labels[index + 1] ? leftAt(labels[index + 1][0]) : cssWidth);
        if (right - left < 44) continue;
        const label = document.createElement('div');
        label.className = 'transaction-label';
        label.style.left = (left + 2) + 'px';
        label.style.width = (right - left - 4) + 'px';
        for (const line of lines) {
          const span = document.createElement('span');
          span.textContent = line;
          label.append(span);
        }
        labelElements.append(label);
        fieldRows = Math.max(fieldRows, lines.length - 1);
      }
      text.replaceChildren(labelElements);
      track.parentElement.style.height = (34 + fieldRows * 16) + 'px';
      const ctx = track.getContext('2d');
      const width = Math.max(1, Math.round(cssWidth * devicePixelRatio));
      const height = Math.max(1, Math.round(track.clientHeight * devicePixelRatio));
      if (track.width !== width) track.width = width;
      if (track.height !== height) track.height = height;
      ctx.clearRect(0, 0, width, height);
      const x = tick => Number(tick - first) / Number(last - first) * width;
      ctx.fillStyle = getComputedStyle(track).color;
      const peak = Math.max(1, ...bins.map(bin => bin.count));
      for (const [index, bin] of bins.entries()) {
        if (!bin.count) continue;
        const left = x(BigInt(bin.start));
        const right = x(BigInt(bin.end));
        const bar = Math.max(2, height * Math.log1p(bin.count) / Math.log1p(peak));
        const barWidth = Math.max(1, right - left - 1);
        ctx.fillStyle = getComputedStyle(track).color;
        ctx.fillRect(left, height - bar, barWidth, bar);
        let bottom = height;
        let remaining = bin.count;
        for (const highlight of highlights) {
          const count = Math.min(remaining, highlight.bins?.[index]?.count ?? 0);
          if (!count) continue;
          remaining -= count;
          const top = height - bar * (bin.count - remaining) / bin.count;
          ctx.fillStyle = highlight.color;
          ctx.fillRect(left, top, barWidth, bottom - top);
          bottom = top;
        }
      }
      const relatedColor = getComputedStyle(track).getPropertyValue('--vscode-charts-purple') || '#b180d7';
      for (const layer of [{ intervals, color: getComputedStyle(track).color }, ...highlights,
        { intervals: related, color: relatedColor, outline: true }]) {
        ctx.fillStyle = layer.color;
        for (const [start, finish] of layer.intervals) {
          const end = finish ?? last;
          if (start >= last || (start === end ? end < first : end <= first)) continue;
          const left = Math.min(width - 1, Math.max(0, x(start)));
          ctx.globalAlpha = finish === null ? .5 : 1;
          const span = Math.max(layer.outline ? 2 : 1, Math.min(width, x(end)) - left);
          if (layer.outline) {
            ctx.strokeStyle = layer.color;
            ctx.strokeRect(left + .5, (15 + fieldRows * 16) * devicePixelRatio, span - 1, 14 * devicePixelRatio);
          } else {
            ctx.fillRect(left, (17 + fieldRows * 16) * devicePixelRatio, span, 10 * devicePixelRatio);
          }
        }
        ctx.globalAlpha = 1;
      }
      if (first <= cursor && cursor <= last) {
        ctx.fillStyle = getComputedStyle(track).getPropertyValue('--vscode-charts-yellow') || '#e5b95c';
        ctx.fillRect(Math.min(width - 2, x(cursor)), 0, 2, height);
      }
    }
    function showTime() {
      range.elements.start.value = time.start;
      range.elements.end.value = time.end;
      cursorForm.elements.cursor.value = time.cursor;
      tracks.forEach(draw);
    }
    function changeRange(first, last) {
      const span = last - first;
      const width = span < 1n ? 1n : span > maximum - minimum ? maximum - minimum : span;
      const start = first < minimum ? minimum : first > maximum - width ? maximum - width : first;
      host.postMessage({action:'time-range', start:String(start), end:String(start + width)});
    }
    range.addEventListener('submit', event => {
      event.preventDefault();
      host.postMessage({action:'time-range', start:range.elements.start.value, end:range.elements.end.value});
    });
    cursorForm.addEventListener('submit', event => {
      event.preventDefault();
      host.postMessage({action:'time-cursor', cursor:cursorForm.elements.cursor.value});
    });
    range.addEventListener('click', event => {
      const command = event.target.closest('button[data-time]')?.dataset.time;
      if (!command) return;
      const first = BigInt(time.start);
      const last = BigInt(time.end);
      const span = last - first;
      const half = span > 1n ? span / 2n : 1n;
      if (command === 'left') changeRange(first - half, last - half);
      if (command === 'right') changeRange(first + half, last + half);
      if (command === 'in') changeRange(first + span / 4n, first + span / 4n + half);
      if (command === 'out') changeRange(first - half, first - half + span * 2n);
      if (command === 'fit') changeRange(minimum, maximum);
    });
    function trackTick(event) {
      const box = event.currentTarget.getBoundingClientRect();
      const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      const start = BigInt(time.start);
      const offset = (BigInt(time.end) - start) * BigInt(Math.round(fraction * 1000000)) / 1000000n;
      return start + offset;
    }
    for (const [id, track] of tracks) {
      track.canvas.addEventListener('click', event => {
        host.postMessage({action:'time-cursor', cursor:String(trackTick(event))});
      });
      track.canvas.addEventListener('dblclick', event => {
        const tick = trackTick(event);
        const bin = track.bins.find(bin => BigInt(bin.start) <= tick && tick < BigInt(bin.end));
        if (bin && bin.count) {
          if (bin.start === time.start && bin.end === time.end)
            host.postMessage({action:'browse-dense-bin', track:id, start:bin.start, end:bin.end});
          else changeRange(BigInt(bin.start), BigInt(bin.end));
        } else if (!track.bins.length) {
          host.postMessage({action:'track-select', track:id, cursor:String(tick)});
        }
      });
    }
    for (const name of ['sync-range', 'sync-cursor']) {
      document.querySelector('[name=' + name + ']').addEventListener('change', event =>
        host.postMessage({action:name, enabled:event.target.checked}));
    }
    addEventListener('message', event => {
      if (event.data?.type === 'relationHighlightStatus') {
        const status = document.querySelector('#relation-highlight-status');
        if (status) status.textContent = event.data.status;
        return;
      }
      if (event.data?.type === 'timelineTrack') {
        const track = tracks.get(event.data.track);
        if (track) {
          applyWindow(track, event.data.window);
          draw(track);
        }
        return;
      }
      if (event.data?.type !== 'timelineTime') return;
      time = event.data.time;
      status.textContent = event.data.invalid ? 'Use whole ticks inside the waveform range.' : '';
      showTime();
    });
    const observer = new ResizeObserver(() => tracks.forEach(draw));
    for (const {canvas} of tracks.values()) observer.observe(canvas);
    showTime();`;
}

export function showTransactionTimeline(
  code: typeof vscode,
  file: string,
  events: VerificationEvent[],
  selections: TransactionSelectionChannel,
  openRelations: (id: string) => Promise<void>,
  readSelected: (
    id: string,
    signal: AbortSignal,
  ) => Promise<VerificationEvent | undefined>,
  report: (error: unknown) => void,
  mark: (event?: VerificationEvent) => void,
  initial?: string,
  partial = false,
  clock?: TransactionTimelineClock,
  sourceOrdering?: TransactionTimelineOrdering,
  tabs?: TransactionTimelineTabs,
  virtual?: VirtualTransactionStream,
  reload?: (signal: AbortSignal) => Promise<{ events: VerificationEvent[]; partial: boolean }>,
) {
  const members = virtual && new Set(virtual.ids);
  const ordering: TransactionTimelineOrdering | undefined = sourceOrdering && members ? {
    ...sourceOrdering,
    async keys(column, signal) {
      const result = await sourceOrdering.keys(column, signal);
      return { ...result, keys: result.keys.filter(([id]) => members.has(id)) };
    },
  } : sourceOrdering;
  const records = new Map(
    events.flatMap((event) =>
      event.nativeTransaction
        ? [[event.nativeTransaction.id, event] as const]
        : [],
    ),
  );
  let originalIds = virtual?.ids ?? orderRecords(
    [...records.values()].sort((left, right) => left.record - right.record),
    event => parseWaveTick(event.nativeTime?.start ?? event.tick),
    false,
  ).map(event => event.nativeTransaction!.id);
  let ids = originalIds;
  let indices = new Map(ids.map((id, index) => [id, index]));
  const attributeNames = new Set(events.flatMap(event =>
    event.nativeTransaction?.attributes.map(item => item.name) ?? []));
  let layout: ColumnLayout = {
    version: 1,
    columns: defaultColumns.map(({ key }) => [key]),
    radices: {},
  };
  let configureColumns = false;
  let sort: TableSort | undefined;
  let globalSort = false;
  let orderRequest: AbortController | undefined;
  let detailRequest: AbortController | undefined;
  let recordingOrder = Boolean(virtual);
  let currentPartial = partial;
  let sortedPartial = currentPartial;
  let sortedDetails = new Map<string, VerificationEvent>();
  let defaultRecordingOrder = virtual ? { ids: originalIds, partial: currentPartial } : undefined;
  let orderStatus = "";
  let lookup: LookupQuery = { mode: "transaction", name: "", value: "", allTabs: false };
  let lookupStatus = "";
  let lookupRequest: AbortController | undefined;
  const recordFor = (id: string) => records.get(id) ?? sortedDetails.get(id);
  function pageIds(pageNumber: number) {
    const windowIds = ids.slice(pageNumber * 200, (pageNumber + 1) * 200);
    const pageSort = sort;
    if (!pageSort || globalSort) return windowIds;
    return orderRecords(windowIds, id => {
      const event = recordFor(id);
      return event && tableValue(event, pageSort.column);
    }, pageSort.descending);
  }

  function clearRecordingOrder() {
    orderRequest?.abort();
    detailRequest?.abort();
    const selectedDetail = selected === undefined ? undefined : sortedDetails.get(selected);
    if (selectedDetail) {
      outside = selectedDetail;
      outsideMessage = "Selected outside timeline";
    }
    orderStatus = "";
    recordingOrder = false;
    sortedDetails = new Map();
  }
  async function receiveSortedPage(reveal = false) {
    if (!recordingOrder || !ordering) return;
    detailRequest?.abort();
    const operation = new AbortController();
    detailRequest = operation;
    const windowIds = ids.slice(page * 200, (page + 1) * 200);
    const missing = windowIds.filter(id => !recordFor(id));
    const previous = sortedDetails;
    sortedDetails = new Map(windowIds.flatMap(id => {
      const event = previous.get(id);
      return event ? [[id, event] as const] : [];
    }));
    if (!missing.length) return;
    try {
      await verifyRecording();
      const details = await ordering.details(missing, operation.signal);
      if (operation.signal.aborted) return;
      await verifyRecording();
      for (const event of details)
        if (event.nativeTransaction) sortedDetails.set(event.nativeTransaction.id, event);
      updateMarks();
      if (missing.some(id => !recordFor(id)))
        orderStatus = "Some sorted records could not be read.";
    } catch (error) {
      if (operation.signal.aborted) return;
      orderStatus = error instanceof Error ? error.message : String(error);
    }
    render(reveal);
  }
  async function sortRecording() {
    lookupRequest?.abort();
    if (lookupStatus === "Locating transaction…" || lookupStatus === "Searching transactions…" ||
        lookupStatus === "Creating virtual stream…")
      lookupStatus = "";
    clearRecordingOrder();
    resetOrder();
    if (!ordering || (!currentPartial && !virtual) || !globalSort || !sort) {
      await receiveSortedPage();
      return;
    }
    const currentSort = sort;
    const operation = new AbortController();
    orderRequest = operation;
    orderStatus = "Sorting recording…";
    render();
    try {
      await verifyRecording();
      const result = await ordering.keys(currentSort.column, operation.signal);
      if (operation.signal.aborted) return;
      await verifyRecording();
      applyRecordingOrder(orderTransactionKeys(result.keys, currentSort.descending), result.partial);
      orderStatus = ids.length + (result.partial ? " records sorted · partial coverage" : " records sorted");
      await receiveSortedPage();
    } catch (error) {
      if (operation.signal.aborted) return;
      orderStatus = error instanceof Error ? error.message : String(error);
    }
    if (!operation.signal.aborted) render();
  }
  function applyRecordingOrder(ordered: string[], incomplete: boolean) {
    ids = ordered;
    indices = new Map(ids.map((id, index) => [id, index]));
    recordingOrder = true;
    sortedPartial = incomplete;
    const index = selected === undefined ? undefined : indices.get(selected);
    page = index === undefined ? Math.min(page, Math.max(0, Math.ceil(ids.length / 200) - 1))
      : Math.floor(index / 200);
    if (index !== undefined && selected !== undefined && outside?.nativeTransaction?.id === selected) {
      if (!recordFor(selected)) sortedDetails.set(selected, outside);
      outside = undefined;
      outsideMessage = "";
    }
  }

  function resetOrder() {
    if (virtual) {
      applyRecordingOrder(originalIds, currentPartial);
      return;
    }
    if (defaultRecordingOrder && !(globalSort && sort)) {
      applyRecordingOrder(defaultRecordingOrder.ids, defaultRecordingOrder.partial);
      return;
    }
    ids = globalSort && sort
      ? sortTransactionRecords(originalIds, id => records.get(id)!, sort)
      : originalIds;
    indices = new Map(ids.map((id, index) => [id, index]));
    const index = selected !== undefined ? indices.get(selected) : undefined;
    if (index !== undefined) page = Math.floor(index / 200);
    else page = Math.min(page, Math.max(0, Math.ceil(ids.length / 200) - 1));
  }
  function applyColumnLayout(next: ColumnLayout) {
    layout = next;
    for (const key of layout.columns.flat())
      if (key.startsWith(attributePrefix)) attributeNames.add(columnLabel(key));
    if (sort && !layout.columns.some(group => group.length === 1 && group[0] === sort?.column)) {
      clearRecordingOrder();
      sort = undefined;
      resetOrder();
      void receiveSortedPage();
    }
  }
  let nativeColumns: Awaited<ReturnType<typeof verdiColumnIds>> = new Map();
  let nativeColumnLayout: ReturnType<typeof readVerdiTransactionColumns>["entries"] = [];
  async function changeColumnLayout(action: string, indexText: unknown, packed: unknown, radix: unknown) {
    configureColumns = true;
    if (action === "save-columns" || action === "load-columns" || action === "export-verdi-columns") {
      const filters = { "Transaction column layout": ["json"] };
      try {
        if (action === "export-verdi-columns") {
          const columns = layout.columns.map(group => group.map(key =>
            verdiFieldNames.get(key) ?? columnLabel(key)));
          const visible = new Set(columns.flat());
          for (const { name, visible: original } of nativeColumnLayout)
            if (original && verdiBuiltinNames.has(name) && !verdiTableFields.has(name)) visible.add(name);
          const order = [...columns.flat(), ...nativeColumnLayout.map(entry => entry.name), ...attributeNames];
          const contents = writeVerdiTransactionColumns(resolve(file), order, visible, nativeColumns, columns);
          const uri = await code.window.showSaveDialog({
            defaultUri: code.Uri.file(join(dirname(file), "transaction-columns.flt")),
            filters: { "Verdi transaction column layout": ["flt"] },
          });
          if (uri) await code.workspace.fs.writeFile(uri, Buffer.from(contents));
        } else if (action === "save-columns") {
          const uri = await code.window.showSaveDialog({
            defaultUri: code.Uri.file(join(dirname(file), "transaction-columns.json")), filters,
          });
          if (uri) await code.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(layout, null, 2) + "\n"));
        } else {
          const [uri] = await code.window.showOpenDialog({
            canSelectMany: false, filters: { "Transaction column layouts": ["json", "flt"] },
            title: "Restore transaction column layout",
          }) ?? [];
          if (uri) {
            const bytes = await code.workspace.fs.readFile(uri);
            const text = Buffer.from(bytes).toString("utf8");
            if (extname(uri.fsPath).toLowerCase() === ".flt") {
              const native = readVerdiTransactionColumns(text);
              const columns = visibleVerdiColumnGroups(native.entries).flatMap(names => {
                const attributes = names.filter(name => !verdiBuiltinNames.has(name));
                const builtins = names.flatMap(name => verdiTableFields.get(name) ?? []);
                return [...builtins.map(key => [key]),
                  ...(attributes.length ? [attributes.map(name => attributePrefix + name)] : [])];
              });
              const keys = new Set(columns.flat());
              for (const { key } of defaultColumns) if (!keys.has(key)) columns.push([key]);
              const ids = await verdiColumnIds(native, uri.fsPath, file);
              nativeColumns = ids;
              nativeColumnLayout = native.entries;
              applyColumnLayout({ ...layout, columns });
            } else applyColumnLayout(readTransactionColumnLayout(JSON.parse(text)));
          }
        }
      } catch (error) {
        report(error);
      }
      return;
    }
    const columns = layout.columns.slice();
    if (action === "layout-pack" && Array.isArray(packed)) {
      const positions = new Set(packed.filter(item => typeof item === "string" && /^\d+$/.test(item)).map(Number));
      const keys = columns.flatMap((group, index) => positions.has(index) &&
        group.length === 1 && group[0].startsWith(attributePrefix) ? group : []);
      if (keys.length < 2) return;
      const first = columns.findIndex(group => group.length === 1 && group[0] === keys[0]);
      applyColumnLayout({
        ...layout, columns: columns.flatMap((group, index) =>
          index === first ? [keys] : group.length === 1 && keys.includes(group[0]) ? [] : [group]),
      });
      return;
    }
    const index = typeof indexText === "string" && /^\d+$/.test(indexText) ? Number(indexText) : -1;
    const group = columns[index];
    if (!group) return;
    if (action === "layout-unpack" && group.length > 1) {
      columns.splice(index, 1, ...group.map(key => [key]));
      applyColumnLayout({ ...layout, columns });
    } else if (action === "layout-radix" && group.length === 1 && group[0].startsWith(attributePrefix) &&
        displayRadices.includes(radix as DisplayRadix)) {
      applyColumnLayout({ ...layout, radices: { ...layout.radices, [group[0]]: radix as DisplayRadix } });
    } else if (action === "layout-up" || action === "layout-down") {
      const target = index + (action === "layout-up" ? -1 : 1);
      if (!columns[target]) return;
      [columns[index], columns[target]] = [columns[target], columns[index]];
      applyColumnLayout({ ...layout, columns });
    }
  }
  const origin = Symbol();
  let statVersion = transactionRecording(file);
  let recording = transactionRecording(file, tabs?.recordingIdentity);
  const assertRecordingStat = () => {
    if (transactionRecording(file) !== statVersion) throw Error("The FSDB recording changed. Reopen the timeline.");
  };
  const verifyRecording = async () => {
    assertRecordingStat();
    await assertFsdbRecordingIdentity(file, tabs?.recordingIdentity);
  };
  const lifetime = new AbortController();
  const resource = code.Uri.file(file);
  let sessionFullStreamNames: boolean | undefined;
  const showFullStreamNames = () => sessionFullStreamNames ??
    code.workspace.getConfiguration("waveWorkbench", resource).get("transactionFullStreamNames", true);
  const title = virtual ? "FSDB virtual stream · " + virtual.definition.name :
    tabs?.stream ? "FSDB transaction timeline · " + tabs.stream : "FSDB transaction timeline";
  const panel = code.window.createWebviewPanel(
    "waveWorkbench.transactionTimeline",
    title,
    tabs?.column ?? code.ViewColumn.Beside,
    { enableScripts: true },
  );
  let selected = initial && records.has(initial) ? initial : undefined;
  let markedId: string | undefined;
  let page =
    selected === undefined ? 0 : Math.floor(indices.get(selected)! / 200);
  let synchronize = true;
  let markBoundaries = tabs?.markInitialSelection ?? false;
  let outside: VerificationEvent | undefined;
  let outsideMessage = "";
  let request: AbortController | undefined;
  let time = clock?.current();
  let overviewMode: TransactionOverviewMode = "transaction-start";
  let syncRange = false;
  let syncCursor = false;
  const mainTrack: TransactionTrack = {
    id: 0,
    window: { intervals: clock?.readWindow ? [] : trackIntervals(events), status: "" },
    events: clock?.readWindow ? [] : events,
    readWindow: clock?.readWindow,
    readPage: clock?.readPage,
  };
  const tracks = new Map([[mainTrack.id, mainTrack]]);
  const trackText = new Map<string, TransactionTrackText["streams"][number]>();
  const defaultText = { names: false, detail: false, limit: 0 };
  let textOptions: Omit<TransactionTrackText, "streams"> = { ...defaultText };
  const collapsedStreams = new Set<string>();
  const streamKey = (ref: TransactionTrackRef) => JSON.stringify([ref[0], ref[1]]);
  function trackIsVisible(track: TransactionTrack) {
    const ref = track.source?.ref;
    return !ref || ref[2] === undefined || !collapsedStreams.has(streamKey(ref));
  }
  const visibleTracks = () => [...tracks.values()].filter(trackIsVisible);
  const displayRowPageSize = 32;
  let nextTrackId = 1;
  let choosingTracks = false;
  let trackRequest: AbortController | undefined;
  let pageRequest: AbortController | undefined;
  let trackTimer: ReturnType<typeof setTimeout> | undefined;
  const highlightRoles = new Set<TransactionRelationHighlight>(["All ancestors", "All descendants"]);
  let highlightRequest: AbortController | undefined;
  let highlightedId: string | undefined;
  let highlightStatus = "";
  let recordedHighlights: TransactionRelationHighlight[] | undefined;
  const relatedEndpoints = new Map<string, VerificationEvent[]>();
  let relatedStatus = "";
  function displayWindow(track: TransactionTrack): TrackWindow {
    if (track.window.bins?.length) return track.window;
    const ref = track.source?.ref;
    const fields = ref && trackText.get(streamKey(ref))?.fields;
    const options = fields && textOptions.useStreamFields ? { ...textOptions, detail: false } : textOptions;
    return { ...track.window, labels: trackLabels(track.events, options, fields, layout.radices) };
  }
  function setTrack(track: TransactionTrack, window: TrackWindow) {
    const ref = track.source?.ref;
    const included = track.filter?.clock.transactionIds ?? track.source?.transactionIds;
    const related = ref?.[0] === "native"
      ? trackIntervals((relatedEndpoints.get(ref[1]) ?? []).filter(event =>
        !included || included.has(event.nativeTransaction!.id)))
      : undefined;
    track.window = { ...window, related };
    void panel.webview.postMessage({ type: "timelineTrack", track: track.id, window: displayWindow(track) });
  }
  async function refreshRelationHighlights() {
    if (!tabs || !time || lifetime.signal.aborted) return;
    highlightRequest?.abort();
    const id = selected;
    highlightedId = id;
    relatedEndpoints.clear();
    highlightStatus = "";
    for (const track of tracks.values()) if (track.window.related?.length) setTrack(track, track.window);
    if (id === undefined || !highlightRoles.size) return;
    const operation = new AbortController();
    highlightRequest = operation;
    try {
      const { endpoints, incomplete } = await tabs.readRelatedTracks(id, [...highlightRoles],
        AbortSignal.any([operation.signal, lifetime.signal]));
      if (operation.signal.aborted || lifetime.signal.aborted || selected !== id) return;
      for (const event of endpoints) {
        const stream = event.nativeTransaction!.stream;
        const members = relatedEndpoints.get(stream);
        if (members) members.push(event);
        else relatedEndpoints.set(stream, [event]);
      }
      for (const track of tracks.values()) setTrack(track, track.window);
      highlightStatus = endpoints.length + " related transactions for #" + id + "." +
        (incomplete ? " Partial relation coverage." : "");
    } catch (error) {
      if (operation.signal.aborted || lifetime.signal.aborted) return;
      highlightStatus = error instanceof Error ? error.message : String(error);
    }
    if (!lifetime.signal.aborted)
      void panel.webview.postMessage({ type: "relationHighlightStatus", status: highlightStatus });
  }
  function loadTrack(range: TimeRange) {
    pageRequest?.abort();
    clearTimeout(trackTimer);
    trackRequest?.abort();
    const operation = new AbortController();
    trackRequest = operation;
    const readers = visibleTracks().filter(track => track.filter?.clock.readWindow ?? track.readWindow ?? track.colors?.length);
    for (const track of readers) {
      track.events = [];
      setTrack(track, { intervals: [], status: "Loading transactions in view…" });
    }
    if (!readers.length) return;
    async function readTrack(track: TransactionTrack) {
      try {
        await verifyRecording();
        const read = track.filter?.clock.readWindow ?? track.readWindow;
        const result = read ? await read(range, operation.signal, overviewMode) : {
          events: events.filter(event => {
            const start = parseWaveTick(event.tick);
            const end = parseWaveTick(event.endTick);
            return start !== undefined && start < BigInt(range.end) &&
              (end === undefined || (end === start ? end >= BigInt(range.start) : end > BigInt(range.start)));
          }),
          partial,
          overview: undefined,
        };
        const counts = result.overview?.counts;
        const drawn = counts?.length ? trackBins(range, counts) : { intervals: trackIntervals(result.events) };
        const highlights: NonNullable<TrackWindow["highlights"]> = [];
        let colorStatus = "";
        if (operation.signal.aborted) return;
        if (track.colors?.length) {
          const claimed = new Set<string>();
          const included = track.filter?.clock.transactionIds;
          let incomplete = result.overview?.partial ?? result.partial;
          // Verdi gives a transaction the color of its last matching rule.
          for (const rule of [...track.colors].reverse()) {
            if (!rule.clock) continue;
            const { count, partial: rulePartial, ...geometry } =
              rule.clock.colorWindow(range, counts?.length ?? 0, claimed, included);
            incomplete ||= rulePartial;
            if (count) highlights.unshift({ ...geometry, color: rule.color });
          }
          colorStatus = " · " + claimed.size + " colored" + (incomplete ? " (partial coverage)" : "");
        }
        await verifyRecording();
        if (drawn.bins) {
          const total = drawn.bins.reduce((sum, bin) => sum + bin.count, 0);
          setTrack(track, {
            ...drawn, highlights,
            status: total + " transactions in view · " +
              (result.overview?.partial ? "partial overview coverage" :
                result.overview?.semantics === "interval-occupancy" ? "interval occupancy overview" : "density overview") + colorStatus,
          });
          return;
        }
        track.events = result.events;
        const { intervals } = drawn;
        setTrack(track, {
          ...drawn, highlights,
          status: (result.partial || intervals.length !== result.events.length
            ? intervals.length + " transactions shown · partial window coverage"
            : intervals.length === 0 ? "No transactions in view" : intervals.length + " transactions in view") + colorStatus,
        });
      } catch (error) {
        if (!operation.signal.aborted)
          setTrack(track, { intervals: [], status: error instanceof Error ? error.message : String(error) });
      }
    }
    trackTimer = setTimeout(() => {
      void (async () => {
        for (let offset = 0; offset < readers.length && !operation.signal.aborted; offset += 4)
          await Promise.all(readers.slice(offset, offset + 4).map(readTrack));
      })();
    }, 100);
  }
  let trackConfiguration: AbortController | undefined;
  let trackFilterRequest: AbortController | undefined;
  let trackFilterStatus = "";
  let sessionFileBusy = false;
  let colorFileBusy = false;
  let sessionFileStatus = "";
  const trackRefs = () => [...tracks.values()].flatMap(track => track.source ? [track.source.ref] : []);
  function trackConditions(track: TransactionTrack): Omit<TransactionTrackConditions, "track"> {
    return {
      filter: track.filter?.expression,
      colors: track.colors?.map(({ clock: _clock, ...rule }) => rule),
    };
  }

  function saveCurrentTracks() {
    if (!tabs) return;
    const conditions = !virtual && !tabs.nativeScope ? [...tracks.values()].flatMap(track => {
      const { filter, colors } = trackConditions(track);
      return filter || colors?.length ? [{ track: track.source?.ref, filter, colors }] : [];
    }) : undefined;
    const refs = trackRefs();
    const collapsed = conditions && refs.filter(ref => ref[2] === undefined && collapsedStreams.has(streamKey(ref)));
    const { names, detail, limit } = textOptions;
    const text = names || detail || limit || trackText.size ? { ...textOptions, streams: [...trackText.values()] } : null;
    tabs.saveTracks(refs, conditions, collapsed, conditions && text, overviewMode);
  }

  async function configureTrackText(id: string) {
    const track = tracks.get(Number(id));
    const ref = track?.source?.ref;
    if (!ref || !track || virtual || tabs?.nativeScope || choosingTracks || sessionFileBusy) return;
    const key = streamKey(ref);
    const previous = trackText.get(key);
    const fields = new Set([...transactionTextBuiltins, ...(previous?.fields ?? [])]);
    function addFields(event: VerificationEvent) {
      for (const item of event.nativeTransaction?.attributes ?? []) fields.add(item.name);
    }
    for (const sibling of tracks.values()) {
      if (sibling.source && streamKey(sibling.source.ref) === key) sibling.events.forEach(addFields);
    }
    if (ref[0] === "native") {
      for (const event of [...records.values(), ...sortedDetails.values()]) {
        if (event.nativeTransaction?.stream === ref[1]) addFields(event);
      }
      if (outside?.nativeTransaction?.stream === ref[1]) addFields(outside);
    }
    choosingTracks = true;
    try {
      const enabled = await code.window.showQuickPick([...fields].map(field => ({
        label: field, picked: previous?.fields.includes(field) ?? false,
      })), { title: "Transaction text · " + ref[1], canPickMany: true });
      if (!enabled || lifetime.signal.aborted || tracks.get(track.id) !== track) return;
      const selectedFields = enabled.map(item => item.label);
      if (!selectedFields.length) trackText.delete(key);
      else trackText.set(key, { stream: [ref[0], ref[1]], fields: selectedFields });
      saveCurrentTracks();
      render();
    } finally {
      choosingTracks = false;
    }
  }

  function assertTrackRecording(signal: AbortSignal) {
    signal.throwIfAborted();
    assertRecordingStat();
  }

  async function resolveTrackCondition(track: TransactionTrack, expression: string, signal: AbortSignal) {
    assertTrackRecording(signal);
    await verifyRecording();
    if (track.source) {
      if (!track.source.filter) throw Error("Stream timing is unavailable for " + track.source.label + ".");
      return track.source.filter([expression], signal);
    }
    if (!clock || !ordering) throw Error("FSDB transaction timing is unavailable.");
    const matches = await matchExpressions([expression], ordering.keys, signal, () => assertTrackRecording(signal));
    const starts = await ordering.keys("start", signal);
    const ends = await ordering.keys("end", signal);
    return virtualStreamClock(clock, matches.ids, starts, ends, ordering.details, matches.partial || starts.partial);
  }

  async function resolveColorRule(track: TransactionTrack, rule: TransactionTrackColor, signal: AbortSignal): Promise<TrackColorRule> {
    return { ...rule, clock: rule.enabled === false ? undefined : await resolveTrackCondition(track, rule.expression, signal) };
  }

  async function applyTracks(
    refs: TransactionTrackRef[], signal: AbortSignal, conditions?: TransactionTrackConditions[],
    collapsed?: TransactionTrackRef[], text?: TransactionTrackText | null,
    savedOverviewMode?: TransactionOverviewMode,
  ) {
    if (!tabs || !time) return;
    trackConfiguration?.abort();
    const operation = new AbortController();
    trackConfiguration = operation;
    const combined = AbortSignal.any([operation.signal, signal, lifetime.signal]);
    const existing = new Map([...tracks.values()].flatMap(track =>
      track.source ? [[JSON.stringify(track.source.ref), track] as const] : []));
    const next = new Map<number, TransactionTrack>();
    const overview = { ...mainTrack };
    next.set(overview.id, overview);
    try {
      const sources = refs.length ? await tabs.readTracks(refs, combined) : [];
      for (const source of sources) {
        const previous = existing.get(JSON.stringify(source.ref));
        const track = {
          ...(previous ?? { id: nextTrackId++, events: [], window: { intervals: [], status: "" } }),
          label: source.label, source, readWindow: source.readWindow, readPage: source.readPage,
        };
        next.set(track.id, track);
      }
      if (conditions) {
        const saved = new Map(conditions.map(entry => [JSON.stringify(entry.track), entry]));
        for (const track of next.values()) {
          const entry = saved.get(JSON.stringify(track.source?.ref));
          track.filter = undefined;
          track.colors = undefined;
          if (entry?.filter) track.filter = {
            expression: entry.filter, clock: await resolveTrackCondition(track, entry.filter, combined),
          };
          if (entry?.colors) {
            track.colors = [];
            for (const rule of entry.colors) track.colors.push(await resolveColorRule(track, rule, combined));
          }
        }
      }
      assertTrackRecording(combined);
    } catch (error) {
      if (combined.aborted) return;
      throw error;
    }
    if (combined.aborted) return;
    if (savedOverviewMode) overviewMode = savedOverviewMode;
    trackFilterRequest?.abort();
    trackFilterStatus = "";
    tracks.clear();
    mainTrack.filter = overview.filter;
    mainTrack.colors = overview.colors;
    if (!mainTrack.readWindow && !mainTrack.filter && !mainTrack.colors?.length) {
      mainTrack.events = events;
      mainTrack.window = { intervals: trackIntervals(events), status: "" };
    }
    tracks.set(mainTrack.id, mainTrack);
    for (const [id, track] of next) if (id !== mainTrack.id) tracks.set(id, track);
    if (text !== undefined) {
      trackText.clear();
      for (const entry of text?.streams ?? []) trackText.set(JSON.stringify(entry.stream), entry);
      textOptions = text ? { names: text.names, detail: text.detail,
        limit: Math.min(text.limit, maxTransactionDetailFields),
        ...(text.useStreamFields && { useStreamFields: true }) } : { ...defaultText };
    } else {
      const keys = new Set(refs.map(streamKey));
      for (const key of trackText.keys()) if (!keys.has(key)) trackText.delete(key);
    }
    if (collapsed) {
      collapsedStreams.clear();
      for (const ref of collapsed) collapsedStreams.add(streamKey(ref));
    } else {
      const parents = new Set(refs.filter(ref => ref[2] === undefined).map(streamKey));
      for (const key of collapsedStreams) if (!parents.has(key)) collapsedStreams.delete(key);
    }
    loadTrack(time);
    render();
    return true;
  }
  function refreshTrackConditions() {
    if (!mainTrack.readWindow && !mainTrack.filter && !mainTrack.colors?.length) {
      mainTrack.events = events;
      setTrack(mainTrack, { intervals: trackIntervals(events), status: "" });
    }
    trackFilterStatus = "";
    if (!virtual && !tabs?.nativeScope) saveCurrentTracks();
    if (time) loadTrack(time);
    render();
  }

  function clearTrackFilters() {
    if (choosingTracks || sessionFileBusy) return;
    trackFilterRequest?.abort();
    for (const track of tracks.values()) track.filter = undefined;
    refreshTrackConditions();
  }

  function clearTrackColors() {
    if (choosingTracks || sessionFileBusy || colorFileBusy) return;
    trackFilterRequest?.abort();
    for (const track of tracks.values()) track.colors = undefined;
    refreshTrackConditions();
  }

  async function changeTrackColor(id: unknown, index: unknown, remove: boolean) {
    if (choosingTracks || sessionFileBusy || colorFileBusy || typeof id !== "string" || typeof index !== "string" ||
        !/^(0|[1-9]\d*)$/.test(index)) return;
    const track = tracks.get(Number(id));
    const position = Number(index);
    const rule = track?.colors?.[position];
    if (!rule || !track) return;
    trackFilterRequest?.abort();
    const request = new AbortController();
    trackFilterRequest = request;
    const signal = AbortSignal.any([request.signal, lifetime.signal]);
    try {
      const replacement = remove ? undefined :
        await resolveColorRule(track, { ...rule, enabled: rule.enabled === false ? undefined : false }, signal);
      assertTrackRecording(signal);
      if (tracks.get(track.id) !== track || track.colors?.[position] !== rule) return;
      const colors = [...track.colors];
      colors.splice(position, 1, ...(replacement ? [replacement] : []));
      track.colors = colors.length ? colors : undefined;
      refreshTrackConditions();
    } catch (error) {
      if (!signal.aborted) {
        trackFilterStatus = error instanceof Error ? error.message : String(error);
        render();
      }
    }
  }

  async function applyTrackCondition(value: unknown, colorizing: boolean) {
    if (!clock || !time || !ordering || choosingTracks || sessionFileBusy || colorFileBusy || typeof value !== "string") return;
    trackFilterRequest?.abort();
    const operation = new AbortController();
    trackFilterRequest = operation;
    const signal = AbortSignal.any([operation.signal, lifetime.signal]);
    try {
      const expression = bindSelectedExpression(value);
      compileTransactionCondition(expression);
      const choices = visibleTracks().flatMap(track => {
        if (track === mainTrack || track.source?.filter) return [{
          label: track.label ?? "Transaction time overview", track, picked: !track.label,
        }];
        return [];
      });
      const selected = choices.length === 1 ? choices : await code.window.showQuickPick(choices, {
        canPickMany: true, title: colorizing ? "Choose tracks to colorize" : "Apply condition to transaction tracks",
      });
      if (!selected?.length || signal.aborted) return;
      let color: string | undefined;
      if (colorizing) {
        color = await code.window.showInputBox({
          title: "Transaction highlight color",
          prompt: "Enter a hexadecimal RGB color",
          value: "#F28C28",
          validateInput: value => /^#[\da-f]{6}$/i.test(value.trim()) ? undefined : "Use #RRGGBB.",
        });
        if (!color || signal.aborted) return;
        color = color.trim();
        if (!/^#[\da-f]{6}$/i.test(color)) return;
      }
      lookup = { ...lookup, mode: "expression", name: "", value: expression };
      trackFilterStatus = color ? "Colorizing transaction tracks…" : "Filtering transaction tracks…";
      render();
      const updates: {
        track: TransactionTrack;
        filter: TransactionTrack["filter"];
        colors: TransactionTrack["colors"];
      }[] = [];
      for (const { track } of selected) {
        if (color) {
          const colors = [...track.colors ?? []];
          const index = colors.map(rule => rule.expression).lastIndexOf(expression);
          if (index >= 0) {
            const rule = colors[index];
            colors[index] = rule.clock ? { ...rule, color } :
              await resolveColorRule(track, { ...rule, color, enabled: undefined }, signal);
          }
          else colors.push({ expression, color, clock: await resolveTrackCondition(track, expression, signal) });
          updates.push({ track, filter: track.filter, colors });
        } else {
          const filter = { expression, clock: await resolveTrackCondition(track, expression, signal) };
          updates.push({ track, filter, colors: track.colors });
        }
      }
      assertTrackRecording(signal);
      if (updates.some(({ track }) => tracks.get(track.id) !== track)) return;
      for (const { track, filter, colors } of updates) {
        track.filter = filter;
        track.colors = colors;
      }
      refreshTrackConditions();
      return;
    } catch (error) {
      if (!signal.aborted) trackFilterStatus = error instanceof Error ? error.message : String(error);
    }
    if (!signal.aborted) render();
  }
  async function transferTrackColors(action: string) {
    if (!clock || !time || !ordering || choosingTracks || sessionFileBusy || colorFileBusy) return;
    const appending = action === "append-track-colors";
    const importing = action === "import-track-colors" || appending;
    const filters = { "Verdi transaction color rules": ["lst"] };
    colorFileBusy = true;
    trackFilterRequest?.abort();
    const request = new AbortController();
    trackFilterRequest = request;
    const signal = AbortSignal.any([request.signal, lifetime.signal]);
    try {
      const choices = visibleTracks().filter(track => importing ?
        track === mainTrack || track.source?.filter : track.colors?.length).map(track => ({
        label: track.label ?? "Transaction time overview", track,
      }));
      if (!choices.length) return;
      const title = importing ? "Choose tracks to receive color rules" : "Choose a track with color rules";
      const selected = choices.length === 1 ? choices : importing ?
        await code.window.showQuickPick(choices, { title, canPickMany: true }) :
        [await code.window.showQuickPick(choices, { title })].flatMap(item => item ? [item] : []);
      if (!selected?.length || signal.aborted) return;
      const uri = importing ?
        (await code.window.showOpenDialog({ canSelectMany: false, filters,
          title: appending ? "Append transaction color rules" : "Import transaction color rules" }))?.[0] :
        await code.window.showSaveDialog({ title: "Export transaction color rules", filters,
          defaultUri: code.Uri.file(join(dirname(file), "transaction-colors.lst")) });
      if (!uri || signal.aborted) return;
      const incoming = importing ?
        readTransactionColorList(Buffer.from(await code.workspace.fs.readFile(uri)).toString("utf8")) : [];
      if (importing) {
        if (!incoming.length) throw Error("The transaction color rule list is empty.");
        const updates = [];
        for (const { track } of selected) {
          const rules = appending ? [...track.colors ?? []] : [];
          for (const rule of incoming) rules.push(await resolveColorRule(track, rule, signal));
          updates.push({ track, rules });
        }
        assertTrackRecording(signal);
        if (updates.some(({ track }) => tracks.get(track.id) !== track)) return;
        for (const { track, rules } of updates) track.colors = rules;
        refreshTrackConditions();
        trackFilterStatus = (appending ? "Appended " : "Imported ") + incoming.length + " color rules.";
      } else {
        const { track } = selected[0];
        if (tracks.get(track.id) !== track) return;
        const rules = trackConditions(track).colors ?? [];
        const { text, remappedColors } = writeTransactionColorList(rules);
        signal.throwIfAborted();
        await code.workspace.fs.writeFile(uri, Buffer.from(text));
        trackFilterStatus = "Exported color rules." +
          (remappedColors ? " Custom colors were mapped to the nearest Verdi palette colors." : "");
      }
    } catch (error) {
      if (!signal.aborted) trackFilterStatus = error instanceof Error ? error.message : String(error);
    } finally {
      colorFileBusy = false;
      if (!signal.aborted) render();
    }
  }
  async function unfoldNewTracks(refs: TransactionTrackRef[]) {
    const configuration = code.workspace.getConfiguration("waveWorkbench", code.Uri.file(file));
    if (!tabs || !configuration.get("unfoldTransactionStreams", true))
      return { refs, notices: [] as string[] };
    const previous = new Set(trackRefs().filter(ref => ref[2] === undefined).map(streamKey));
    const explicitRows = new Set(refs.filter(ref => ref[2] !== undefined).map(streamKey));
    const expanded: TransactionTrackRef[] = [];
    const notices: string[] = [];
    for (const ref of refs) {
      expanded.push(ref);
      if (ref[0] !== "native" || ref[2] !== undefined || previous.has(streamKey(ref)) || explicitRows.has(streamKey(ref)))
        continue;
      try {
        const mode = configuration.get("splitTransactionMessages", false) ? "hierarchy-messages" : "hierarchy";
        const count = (await tabs.hierarchyLayout(ref, lifetime.signal, mode))?.rowCount ?? 0;
        lifetime.signal.throwIfAborted();
        if (count < 2) continue;
        for (let row = 0; row < Math.min(count, displayRowPageSize); row++)
          expanded.push([ref[0], ref[1], row, mode]);
        if (count > displayRowPageSize)
          notices.push(ref[1] + " shows the first " + displayRowPageSize + " of " + count + " hierarchy rows.");
      } catch (error) {
        lifetime.signal.throwIfAborted();
        notices.push(ref[1] + " could not be expanded. " + (error instanceof Error ? error.message : String(error)));
      }
    }
    return { refs: expanded, notices };
  }
  async function chooseTracks() {
    if (!tabs || !time || choosingTracks || sessionFileBusy || colorFileBusy) return;
    choosingTracks = true;
    try {
      const selected = await tabs.pickTracks(trackRefs(), lifetime.signal);
      if (!selected || lifetime.signal.aborted) return;
      const { refs, notices } = await unfoldNewTracks(selected);
      if (await applyTracks(refs, lifetime.signal)) {
        saveCurrentTracks();
        if (notices.length) {
          trackFilterStatus = notices.join(" ");
          render();
        }
      }
    } catch (error) {
      if (!lifetime.signal.aborted) report(error);
    } finally {
      choosingTracks = false;
    }
  }
  async function addRelatedTracks() {
    if (!tabs || !time || selected === undefined || choosingTracks || sessionFileBusy || colorFileBusy) return;
    const id = selected;
    const source = (recordFor(id) ?? outside)?.nativeTransaction;
    if (source?.id !== id) return;
    choosingTracks = true;
    try {
      const choice = await code.window.showQuickPick(transactionStreamRelations.map(role => ({ label: role, role })), {
        title: "Add related streams for transaction #" + id,
      });
      if (!choice || lifetime.signal.aborted || selected !== id) return;
      const { role } = choice;
      const { endpoints, incomplete } = await tabs.readRelatedTracks(id, [role], lifetime.signal);
      if (lifetime.signal.aborted || selected !== id) return;
      const targets = new Set(endpoints.map(event => event.nativeTransaction!.stream));
      const refs = trackRefs();
      const present = new Set(refs.filter(ref => ref[0] === "native" && ref[2] === undefined).map(ref => ref[1]));
      const existing = [...targets].filter(stream => present.has(stream));
      if (existing.length) {
        const confirm = await code.window.showQuickPick([
          { label: "Place together", description: "Arrange the related streams after the selected stream" },
          { label: "Cancel" },
        ], { title: existing.length === 1 ? "A related stream is already on the timeline"
          : existing.length + " related streams are already on the timeline" });
        if (confirm?.label !== "Place together" || lifetime.signal.aborted || selected !== id) return;
      }
      const moved = new Set([...targets].filter(stream => stream !== source.stream || !present.has(stream)));
      const next = refs.filter(ref => ref[0] !== "native" || !moved.has(ref[1]));
      const related = [...moved].flatMap(stream => {
        const rows = refs.filter(ref => ref[0] === "native" && ref[1] === stream);
        if (!present.has(stream)) rows.unshift(["native", stream]);
        return rows;
      });
      const sourceRow = next.findLastIndex(ref => ref[0] === "native" && ref[1] === source.stream);
      next.splice(sourceRow < 0 ? next.length : sourceRow + 1, 0, ...related);
      if (JSON.stringify(next) !== JSON.stringify(refs)) {
        const unfolded = await unfoldNewTracks(next);
        if (selected !== id || lifetime.signal.aborted) return;
        if (!(await applyTracks(unfolded.refs, lifetime.signal))) return;
        saveCurrentTracks();
        trackFilterStatus = unfolded.notices.join(" ");
      }
      if (selected !== id || lifetime.signal.aborted) return;
      relatedStatus = targets.size
        ? role + " of #" + id + " · " + endpoints.length + " related across " + targets.size +
          (targets.size === 1 ? " stream." : " streams.")
        : "No readable " + role.toLowerCase() + " links for #" + id + ".";
      if (incomplete) relatedStatus += " Partial relation coverage.";
      if (targets.size && !highlightRoles.has(role)) {
        highlightRoles.add(role);
        void refreshRelationHighlights();
      }
    } catch (error) {
      if (!lifetime.signal.aborted) relatedStatus = error instanceof Error ? error.message : String(error);
    } finally {
      choosingTracks = false;
      if (!lifetime.signal.aborted) render();
    }
  }
  async function configureRelationHighlights() {
    if (!tabs || !time || choosingTracks || lifetime.signal.aborted) return;
    choosingTracks = true;
    try {
      recordedHighlights ??= recordedRelationHighlights(await tabs.readRelationNames(lifetime.signal));
      if (lifetime.signal.aborted) return;
      const roles = [...transactionRelationHighlights, ...recordedHighlights];
      const picked = await code.window.showQuickPick(roles.map(role => ({
        label: role, role, picked: highlightRoles.has(role),
      })), { title: "Highlight relations for the selected transaction", canPickMany: true });
      if (!picked || lifetime.signal.aborted) return;
      highlightRoles.clear();
      for (const { role } of picked) highlightRoles.add(role);
      void refreshRelationHighlights();
      render();
    } catch (error) {
      if (!lifetime.signal.aborted) {
        highlightStatus = error instanceof Error ? error.message : String(error);
        render();
      }
    } finally {
      choosingTracks = false;
    }
  }
  async function expandDisplayRows(id: unknown, mode?: TransactionRowMode) {
    if (!tabs || !time || choosingTracks || sessionFileBusy || colorFileBusy || typeof id !== "string") return;
    const track = tracks.get(Number(id));
    const parent = track?.source?.ref;
    if (!track || !parent || parent[2] !== undefined || (isHierarchyRowMode(mode) && parent[0] !== "native")) return;
    choosingTracks = true;
    try {
      if ((mode === "hierarchy" || mode === "verdi-hierarchy") && await tabs.hasMixedMessageRows(parent, lifetime.signal)) {
        const layout = await code.window.showQuickPick([
          { label: "Combined messages", mode },
          { label: "Separate messages", mode: isVerdiHierarchyMode(mode) ?
            "verdi-hierarchy-messages" as const : "hierarchy-messages" as const },
        ], { title: "Message layout for transaction hierarchy" });
        if (!layout || lifetime.signal.aborted) return;
        mode = layout.mode;
      }
      const count = await tabs.countDisplayRows(parent, lifetime.signal, mode);
      if (count < 2) {
        trackFilterStatus = "This stream has " + count + (count === 1 ? " display row." : " display rows.");
        return;
      }
      const refs = trackRefs();
      const key = streamKey(parent);
      const existingRows = new Set(refs.filter(ref => streamKey(ref) === key && ref[2] !== undefined && ref[3] === mode)
        .map(ref => ref[2]));
      const pageSize = displayRowPageSize;
      let first = 0;
      if (count > pageSize) {
        while (first < count && existingRows.has(first)) first++;
        const choice = await code.window.showInputBox({
          title: "Expand transaction display rows",
          prompt: "Enter the first row to show. Up to " + pageSize + " of " + count + " rows will be added.",
          value: String(first < count ? first + 1 : 1),
          validateInput: value => /^\d+$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= count ?
            undefined : "Enter a row number from 1 to " + count + ".",
        });
        if (choice === undefined) return;
        first = Number(choice) - 1;
      }
      if (lifetime.signal.aborted || tracks.get(track.id) !== track) return;
      const additional: TransactionTrackRef[] = [];
      for (let row = first; row < Math.min(count, first + pageSize); row++) {
        if (!existingRows.has(row))
          additional.push(mode ? [parent[0], parent[1], row, mode] : [parent[0], parent[1], row]);
      }
      const siblings = refs.filter(ref => streamKey(ref) === key && ref[2] !== undefined);
      const modes = [undefined, "messages", "hierarchy", "hierarchy-messages", "verdi-hierarchy", "verdi-hierarchy-messages"];
      const children = [...siblings, ...additional].sort((a, b) =>
        modes.indexOf(a[3]) - modes.indexOf(b[3]) || a[2]! - b[2]!);
      const next = refs.flatMap(ref => streamKey(ref) !== key ? [ref] : ref[2] === undefined ? [ref, ...children] : []);
      const collapsed = refs.filter(ref => ref[2] === undefined && streamKey(ref) !== key && collapsedStreams.has(streamKey(ref)));
      if (await applyTracks(next, lifetime.signal, undefined, collapsed)) {
        saveCurrentTracks();
        trackFilterStatus = "Showing " + (existingRows.size + additional.length) + " of " + count + " display rows.";
      }
    } catch (error) {
      if (!lifetime.signal.aborted) trackFilterStatus = error instanceof Error ? error.message : String(error);
    } finally {
      choosingTracks = false;
      if (!lifetime.signal.aborted) render();
    }
  }
  function toggleDisplayRows(id: unknown) {
    if (!time || choosingTracks || sessionFileBusy || colorFileBusy || typeof id !== "string") return;
    const parent = tracks.get(Number(id))?.source?.ref;
    if (!parent || parent[2] !== undefined) return;
    const key = streamKey(parent);
    if (!collapsedStreams.delete(key)) collapsedStreams.add(key);
    saveCurrentTracks();
    loadTrack(time);
    trackFilterStatus = "";
    render();
  }
  async function transferVerdiSession(importing: boolean) {
    if (!tabs || !clock || !time || choosingTracks || sessionFileBusy || colorFileBusy) return;
    const filters = { "Verdi transaction session": ["rc"] };
    sessionFileBusy = true;
    try {
      if (importing) {
        const [uri] = await code.window.showOpenDialog({ canSelectMany: false, filters,
          title: "Import Verdi transaction session" }) ?? [];
        if (!uri || lifetime.signal.aborted) return;
        const bytes = await code.workspace.fs.readFile(uri);
        const session = readVerdiTransactionSession(Buffer.from(bytes).toString("utf8"));
        const [expected, current] = await Promise.all([
          realpath(resolve(dirname(uri.fsPath), session.recording)).catch(() => undefined),
          realpath(file),
        ]);
        if (expected !== current) throw Error("This Verdi session names another FSDB: " + session.recording);
        const imported = verdiTransactionTime(session.fields, clock.scale, clock.bounds);
        const conditions: TransactionTrackConditions[] = [trackConditions(mainTrack)];
        let perTrack = session.perTrack;
        if (perTrack && (session.conditions.filter || session.conditions.colors?.length)) {
          const choice = await code.window.showQuickPick(["Display row conditions", "Common conditions"], {
            title: "Choose the conditions to restore from the Verdi session",
          });
          if (!choice || lifetime.signal.aborted) return;
          if (choice === "Common conditions") perTrack = undefined;
        }
        let refs = perTrack?.tracks ?? session.tracks;
        const skippedRows = new Set<string>();
        if (perTrack) {
          const hierarchy = new Map<string, { verdiRowCount: number; mixed: boolean; mode: TransactionHierarchyMode }>();
          const checked = new Set<string>();
          const rowZeroOnly = perTrack.conditions.length > 0 &&
            perTrack.conditions.every(entry => entry.track?.[2] === 0);
          let canBeFolded = false;
          let hasSeparateMessages = false;
          for (const ref of refs) {
            const key = streamKey(ref);
            if (ref[2] === undefined || checked.has(key)) continue;
            checked.add(key);
            const layout = ref[0] === "native" ? await tabs.hierarchyLayout(ref, lifetime.signal) : undefined;
            const mixed = await tabs.hasMixedMessageRows(ref, lifetime.signal);
            if (layout) hierarchy.set(key, { verdiRowCount: layout.verdiRowCount, mixed, mode: "hierarchy" });
            hasSeparateMessages ||= mixed;
            if (rowZeroOnly && !canBeFolded)
              canBeFolded = !!layout || mixed || await tabs.countDisplayRows(ref, lifetime.signal) > 1;
          }
          let folded = false;
          if (canBeFolded) {
            const mode = await code.window.showQuickPick([
              { label: "Expanded display rows", description: "Apply conditions to the first display row" },
              { label: "Folded streams", description: "Apply conditions to each whole stream" },
            ], { title: "Choose the row layout used to save the Verdi session" });
            if (!mode || lifetime.signal.aborted) return;
            folded = mode.label === "Folded streams";
          }
          let separateMessages = false;
          if (!folded && hasSeparateMessages) {
            const mode = await code.window.showQuickPick(["Combined display rows", "Separate messages"], {
              title: "Message layout used by the Verdi session",
              placeHolder: "Match the Split Message Type setting in Verdi",
            });
            if (!mode || lifetime.signal.aborted) return;
            separateMessages = mode === "Separate messages";
          }
          const hierarchyMode = separateMessages ? "hierarchy-messages" : "hierarchy";
          if (!folded) {
            const lastRuleRow = new Map<string, number>();
            for (const ref of refs) {
              if (ref[2] === undefined) continue;
              const key = streamKey(ref);
              lastRuleRow.set(key, Math.max(lastRuleRow.get(key) ?? -1, ref[2]));
            }
            for (const ref of session.tracks) {
              const key = streamKey(ref);
              const layout = hierarchy.get(key);
              if (!layout) continue;
              layout.mode = hierarchyMode;
              if (separateMessages && layout.mixed) {
                const split = await tabs.hierarchyLayout(ref, lifetime.signal, hierarchyMode);
                layout.verdiRowCount = split?.verdiRowCount ?? 0;
              }
              if ((lastRuleRow.get(key) ?? -1) < layout.verdiRowCount) continue;
              const mode = separateMessages && layout.mixed ? "verdi-hierarchy-messages" : "verdi-hierarchy";
              sessionFileStatus = "Reading native Verdi rows for " + ref[1] + "…";
              render();
              try {
                const native = await tabs.hierarchyLayout(ref, lifetime.signal, mode);
                if (native) {
                  layout.verdiRowCount = native.verdiRowCount;
                  layout.mode = mode;
                }
              } catch {
                lifetime.signal.throwIfAborted();
              }
            }
          }
          function applyMode(ref: TransactionTrackRef): TransactionTrackRef | undefined {
            if (ref[2] === undefined) return ref;
            if (folded) return [ref[0], ref[1]];
            const layout = hierarchy.get(streamKey(ref));
            if (layout) {
              if (ref[2] >= layout.verdiRowCount) {
                skippedRows.add(ref[1] + " · Row " + (ref[2] + 1));
                return;
              }
              return [ref[0], ref[1], ref[2], layout.mode];
            }
            return separateMessages ? [ref[0], ref[1], ref[2], "messages"] : ref;
          }
          const mapped = new Map<string, TransactionTrackRef>();
          for (const ref of refs) {
            const track = applyMode(ref);
            if (track) mapped.set(JSON.stringify(track), track);
            const layout = hierarchy.get(streamKey(ref));
            if (!folded && layout) {
              const base: TransactionTrackRef = [ref[0], ref[1]];
              mapped.set(JSON.stringify(base), base);
            }
          }
          refs = [...mapped.values()];
          for (const entry of perTrack.conditions) {
            const track = entry.track && applyMode(entry.track);
            if (track) conditions.push({ ...entry, track });
          }
        } else if (session.conditions.filter || session.conditions.colors?.length) {
          for (const track of session.tracks)
            conditions.push({ track, ...session.conditions });
        }
        overviewMode = session.overviewMode ?? "transaction-start";
        const importedText: TransactionTrackText = { ...session.text, limit: textOptions.limit,
          ...(session.text.detail && session.text.streams.length > 0 && { useStreamFields: true }) };
        if (!(await applyTracks(refs, lifetime.signal, conditions, [], importedText))) return;
        sessionFullStreamNames = session.fullStreamNames;
        saveCurrentTracks();
        if (imported) {
          updateTime({ ...time, ...imported.range, cursor: imported.cursor ?? time.cursor });
          if (syncRange && imported.range) await clock.apply(imported.range);
          if (syncCursor && imported.cursor !== undefined) await clock.apply({ cursor: imported.cursor });
        }
        sessionFileStatus = imported?.rangeOutsideRecording ?
          "Imported Verdi tracks. The saved time range is outside this waveform." :
          "Imported Verdi transaction session.";
        if (!session.overviewMode)
          sessionFileStatus += " Verdi did not save a Workbench overview mode, so transaction-start is active.";
        if (perTrack?.skipped.length)
          sessionFileStatus += " Conditions for unresolved Verdi columns were skipped: " +
            perTrack.skipped.join(", ") + ".";
        if (skippedRows.size)
          sessionFileStatus += " Hierarchy conditions need a verified display row mapping for " +
            [...skippedRows].join(", ") + ".";
      } else {
        const uri = await code.window.showSaveDialog({ filters, title: "Export Verdi transaction session",
          defaultUri: code.Uri.file(join(dirname(file), "transaction-session.rc")) });
        if (!uri || lifetime.signal.aborted) return;
        const refs = trackRefs();
        const sessionConditions = (track: TransactionTrack) => {
          const { filter, colors } = trackConditions(track);
          const active = colors?.filter(rule => rule.enabled !== false).map(({ expression, color }) => ({ expression, color }));
          return { filter, colors: active?.length ? active : undefined };
        };
        const sourceTracks = [...tracks.values()].filter(track => track.source);
        const exported = sourceTracks.map(sessionConditions);
        if (!refs.length && tabs.stream) refs.push(["native", tabs.stream]);
        if (!refs.length && virtual) refs.push(["virtual", virtual.definition.name]);
        const overview = sessionConditions(mainTrack);
        if (!exported.length && refs.length) exported.push(overview);
        const first = exported[0];
        const commonFilter = exported.every(entry => entry.filter === first?.filter);
        const commonColors = exported.every(entry => JSON.stringify(entry.colors) === JSON.stringify(first?.colors));
        let perTrack = !commonFilter || !commonColors || refs.some(ref => ref[2] !== undefined) ? exported.map((entry, index) => ({
          ...entry, track: refs[index],
        })) : undefined;
        const rowModes = new Set(perTrack?.filter(entry => entry.track?.[2] !== undefined &&
          (entry.filter || entry.colors?.length)).map(entry => separatesTransactionMessages(entry.track?.[3])));
        if (rowModes.size > 1)
          throw Error("The Verdi session requires one layout for all display row rules. Use the waveform project to keep multiple layouts.");
        let expandedConditions = false;
        let exportedHierarchy = false;
        if (perTrack) {
          const rowMode = rowModes.has(true) ? "messages" : undefined;
          const hierarchyMode = rowMode === "messages" ? "hierarchy-messages" : "hierarchy";
          const byTrack = new Map(perTrack.map(entry => [JSON.stringify(entry.track), entry]));
          for (const baseline of perTrack) {
            const ref = baseline.track;
            if (!ref || ref[2] !== undefined || (!baseline.filter && !baseline.colors?.length)) continue;
            const modes = new Set(perTrack.flatMap(entry => {
              const track = entry.track;
              return track?.[2] !== undefined && streamKey(track) === streamKey(ref) &&
                (entry.filter || entry.colors?.length) ? [track[3]] : [];
            }));
            const [explicitMode] = modes;
            const mappingMode = modes.size === 1 && isHierarchyRowMode(explicitMode) ? explicitMode : hierarchyMode;
            const layout = ref[0] === "native" ?
              await tabs.hierarchyLayout(ref, lifetime.signal, mappingMode) : undefined;
            if (layout && (layout.verdiRowCount !== layout.rowCount || modes.size > 1 ||
                (modes.size === 1 && explicitMode !== mappingMode)))
              throw Error("Save hierarchy row conditions in the waveform project. Verdi session row numbers depend on its hierarchy layout.");
            const count = layout?.rowCount ?? await tabs.countDisplayRows(ref, lifetime.signal, rowMode);
            if (!count) continue;
            const mode = layout ? mappingMode : rowMode;
            byTrack.delete(JSON.stringify(ref));
            for (let row = 0; row < count; row++) {
              const track: TransactionTrackRef = mode ? [ref[0], ref[1], row, mode] : [ref[0], ref[1], row];
              const key = JSON.stringify(track);
              const override = byTrack.get(key);
              byTrack.set(key, {
                track,
                filter: override?.filter ?? baseline.filter,
                colors: override?.colors ?? baseline.colors,
              });
            }
            expandedConditions ||= count > 1;
          }
          const hierarchy = new Map<string, number>();
          perTrack = [];
          for (const entry of byTrack.values()) {
            const track = entry.track;
            if (!track || !isHierarchyRowMode(track[3]) || (!entry.filter && !entry.colors?.length)) {
              perTrack.push(entry);
              continue;
            }
            const key = JSON.stringify([track[0], track[1], track[3]]);
            let verifiedCount = hierarchy.get(key);
            if (verifiedCount === undefined) {
              const layout = await tabs.hierarchyLayout(track, lifetime.signal, track[3]);
              verifiedCount = layout?.verdiRowCount ?? 0;
              hierarchy.set(key, verifiedCount);
            }
            if (track[2] === undefined || track[2] >= verifiedCount)
              throw Error("Save descendant row conditions in the waveform project. These rows need a verified Verdi mapping.");
            perTrack.push({ ...entry, track: [track[0], track[1], track[2]] });
            exportedHierarchy = true;
          }
        }
        lifetime.signal.throwIfAborted();
        const { text, remappedColors, perTrackNames, expandedStreamNames, skippedText } =
          writeVerdiTransactionSession(file, refs, time, clock.scale, first, perTrack, showFullStreamNames(),
            { names: textOptions.names, detail: textOptions.detail, streams: [...trackText.values()] }, overviewMode);
        await code.workspace.fs.writeFile(uri, Buffer.from(text));
        const notes = ["Exported Verdi transaction session."];
        if (perTrack) notes.push('In Verdi, turn off "Apply Filter/Colorization for All Streams" before restoring.');
        if (rowModes.has(true)) notes.push('In Verdi, enable "Split Message Type" before restoring.');
        if (exportedHierarchy) notes.push('In Verdi, enable "Unfold Mode" before restoring hierarchy rows.');
        if (expandedConditions) notes.push("Stream rules were applied to display rows without their own rules.");
        if (perTrackNames)
          notes.push(`In Verdi, ${perTrackNames === "full" ? "enable" : "disable"} "Full Stream Name" before restoring per-stream conditions.`);
        if (expandedStreamNames) notes.push("The session uses full paths to identify streams with the same name.");
        if ((overview.filter || overview.colors?.length) && (exported[0] !== overview))
          notes.push("The overview conditions are stored in the Wave Workbench project.");
        if ((refs.length && !sourceTracks.length ? [mainTrack] : sourceTracks).some(track =>
          track.colors?.some(rule => rule.enabled === false || rule.name !== undefined)))
          notes.push("Disabled rules and rule names are stored in the Wave Workbench project or a color rule list.");
        if (remappedColors) notes.push("Custom colors were mapped to the nearest Verdi palette colors.");
        if (textOptions.detail)
          notes.push("In Verdi Preferences, set Fields Count to " + textOptions.limit + " to match the waveform project.");
        if (skippedText) notes.push("Fields with names unsupported by the Verdi session format are stored in the waveform project.");
        sessionFileStatus = notes.join(" ");
      }
    } catch (error) {
      sessionFileStatus = error instanceof Error ? error.message : String(error);
    } finally {
      sessionFileBusy = false;
      if (!lifetime.signal.aborted) render();
    }
  }
  function moveTrack(id: string, direction: number) {
    if (!tabs || choosingTracks || sessionFileBusy) return;
    const rows = [...tracks.values()];
    const visible = visibleTracks();
    const at = visible.findIndex(track => track.id === Number(id));
    const neighbor = at + direction;
    if (at < 1 || neighbor < 1 || neighbor >= visible.length) return;
    const index = rows.indexOf(visible[at]);
    const next = rows.indexOf(visible[neighbor]);
    [rows[next], rows[index]] = [rows[index], rows[next]];
    tracks.clear();
    for (const track of rows) tracks.set(track.id, track);
    saveCurrentTracks();
    render();
  }
  function updateTime(next?: TimelineTime) {
    if (!next || (time?.start === next.start && time.end === next.end && time.cursor === next.cursor)) return;
    const rangeChanged = time?.start !== next.start || time.end !== next.end;
    time = next;
    void panel.webview.postMessage({ type: "timelineTime", time });
    if (rangeChanged) loadTrack({ start: next.start, end: next.end });
  }
  function followWave() {
    if (!clock || !time) return;
    const current = clock.current();
    updateTime({
      start: syncRange ? current.start : time.start,
      end: syncRange ? current.end : time.end,
      cursor: syncCursor ? current.cursor : time.cursor,
    });
  }
  const clockSubscription = clock?.subscribe(followWave);
  function revealTrackRecord(event: VerificationEvent) {
    const id = event.nativeTransaction?.id;
    if (id === undefined) return;
    request?.abort();
    selected = id;
    const index = indices.get(id);
    outside = index === undefined ? event : undefined;
    outsideMessage = outside ? "Selected outside timeline" : "";
    if (index !== undefined) {
      page = Math.floor(index / 200);
      if (recordingOrder && !records.has(id)) sortedDetails.set(id, event);
      void receiveSortedPage(true);
    }
    updateMarks();
    if (synchronize) selectTransaction(selections, recording, id, origin);
    render(true);
  }
  async function ensureRecordingOrder(signal: AbortSignal) {
    if (!ordering || !currentPartial || recordingOrder || (globalSort && sort)) return;
    const result = await ordering.keys("start", signal);
    signal.throwIfAborted();
    await verifyRecording();
    if (recordingOrder || (globalSort && sort)) return;
    defaultRecordingOrder = { ids: orderTransactionKeys(result.keys, false), partial: result.partial };
    applyRecordingOrder(defaultRecordingOrder.ids, defaultRecordingOrder.partial);
  }

  async function navigateTransaction(target: "first" | "last" | "marker") {
    lookupRequest?.abort();
    const operation = new AbortController();
    lookupRequest = operation;
    lookupStatus = "Locating transaction…";
    render();
    try {
      await verifyRecording();
      if (target !== "marker") await ensureRecordingOrder(operation.signal);
      operation.signal.throwIfAborted();
      const last = target === "last";
      const targetPage = last ? Math.max(0, Math.ceil(ids.length / 200) - 1) : 0;
      let id = target === "marker" ? markedId : ids[last ? ids.length - 1 : 0];
      if (target !== "marker" && sort && !globalSort && id !== undefined) {
        page = targetPage;
        await receiveSortedPage();
        if (operation.signal.aborted) return;
        id = pageIds(targetPage).at(last ? -1 : 0);
      }
      const event = id === undefined ? undefined :
        recordFor(id) ?? (outside?.nativeTransaction?.id === id ? outside : await readSelected(id, operation.signal));
      if (operation.signal.aborted) return;
      await verifyRecording();
      const incomplete = recordingOrder ? sortedPartial : currentPartial;
      lookupStatus = (event?.nativeTransaction ? "Selected #" + event.nativeTransaction.id :
        "No transaction available.") + (target !== "marker" && incomplete ? " · partial coverage" : "");
      if (event?.nativeTransaction) {
        revealTrackRecord(event);
        return;
      }
    } catch (error) {
      if (operation.signal.aborted) return;
      lookupStatus = error instanceof Error ? error.message : String(error);
    }
    render();
  }

  function cancelSearch() {
    lookupRequest?.abort();
    if (lookupStatus === "Searching transactions…" || lookupStatus === "Locating transaction…" ||
        lookupStatus === "Creating virtual stream…") {
      lookupStatus = "";
      render();
    }
  }

  async function matchTransactions(
    { mode, name, value }: MatchQuery,
    signal: AbortSignal,
    keys = ordering?.keys,
  ): Promise<TabMatches> {
    if (!keys || lifetime.signal.aborted) return { ids: [], partial: false };
    const operation = AbortSignal.any([signal, lifetime.signal]);
    try {
      const query = value.trim();
      let matches: string[];
      let incomplete = false;
      if (mode === "unfinished") {
        await verifyRecording();
        const result = await keys("unfinished", operation);
        operation.throwIfAborted();
        await verifyRecording();
        incomplete = result.partial;
        matches = unfinishedTransactionIds(result.keys);
      } else if (mode === "expression") {
        await verifyRecording();
        const result = await matchExpressions([query], keys, operation, assertRecordingStat);
        await verifyRecording();
        matches = result.ids;
        incomplete = result.partial;
      } else {
        const column = mode === "contains" || mode === "equals" ? attributePrefix + name.trim() : mode;
        const result = await keys(column, operation);
        operation.throwIfAborted();
        await verifyRecording();
        incomplete = result.partial;
        const needle = query.toLowerCase();
        const number = mode === "equals" ? searchNumber(query) : undefined;
        matches = result.keys.filter(([, key]) => {
          if (!key) return false;
          const [format, raw] = key;
          if (mode === "equals") {
            const native = numericValue(format, raw);
            if (native !== undefined) return native === number;
          }
          const display = format === "tag" ? "Present" : raw;
          return mode === "equals" ? display === query : display.toLowerCase().includes(needle);
        }).map(([id]) => id);
      }
      matches.sort((a, b) => (indices.get(a) ?? ids.length) - (indices.get(b) ?? ids.length));
      return { ids: matches, partial: incomplete };
    } catch (error) {
      if (lifetime.signal.aborted) return { ids: [], partial: false };
      throw error;
    }
  }
  async function inputStreamName(suggestedName?: string) {
    return (await code.window.showInputBox({
      title: "Create FSDB virtual stream",
      prompt: "Name the virtual stream",
      value: suggestedName,
      validateInput: input => input.trim().length > 120 ? "Use at most 120 characters" :
        input.trim().length === 0 ? "Enter a stream name" : undefined,
    }))?.trim();
  }

  function bindSelectedExpression(expression: string) {
    return bindTransactionReference(expression.trim(), selectedReference());
  }

  function selectedReference() {
    if (selected === undefined) return;
    const event = recordFor(selected) ?? outside;
    return event?.nativeTransaction?.id === selected ? event : undefined;
  }

  async function buildConditionFromSelection() {
    const id = selected;
    if (id === undefined) return;
    const event = recordFor(id) ?? outside;
    if (event?.nativeTransaction?.id !== id) return;
    const identity = event.nativeTransaction.label || "#" + id;
    try {
      const picked = await code.window.showQuickPick(transactionQuickFilterFields(event), {
        canPickMany: true,
        title: "Quick filter · " + identity,
        placeHolder: "Choose attributes to match",
      });
      if (!picked?.length || lifetime.signal.aborted) return;
      await verifyRecording();
      const value = picked.map(item => item.clause).join(" && ");
      compileTransactionCondition(value);
      cancelSearch();
      lookup = { ...lookup, mode: "expression", name: "", value };
      lookupStatus = "Condition from " + identity;
    } catch (error) {
      lookupStatus = error instanceof Error ? error.message : String(error);
    }
    if (!lifetime.signal.aborted) render();
  }

  async function createVirtualStream(expression: unknown, suggestedName?: string) {
    if (!tabs || !ordering || typeof expression !== "string") return;
    const operation = new AbortController();
    lookupRequest?.abort();
    lookupRequest = operation;
    const signal = AbortSignal.any([operation.signal, lifetime.signal]);
    try {
      const value = bindSelectedExpression(expression);
      compileTransactionCondition(value);
      const name = await inputStreamName(suggestedName);
      if (!name || signal.aborted) return;
      const scope = await code.window.showQuickPick(
        ["Current table", "Entire recording", "Selected streams"], { title: "Virtual stream search scope" },
      );
      if (!scope || signal.aborted) return;
      let definition: VirtualStreamDefinition = { name, expressions: [value] };
      if (scope === "Selected streams") {
        const streams = await tabs.pickStreams("Select FSDB streams for the virtual stream", signal);
        if (!streams?.length || signal.aborted) return;
        definition.streams = streams;
      } else if (scope === "Current table") {
        if (virtual) definition = {
          ...virtual.definition, name, expressions: [...virtual.definition.expressions, value],
        };
        else definition.scope = tabs.nativeScope;
      }
      lookup = { ...lookup, mode: "expression", name: "", value };
      lookupStatus = "Creating virtual stream…";
      render();
      await tabs.createVirtualStream(definition, panel.viewColumn, signal);
      lookupStatus = "Created " + name;
    } catch (error) {
      if (signal.aborted) return;
      lookupStatus = error instanceof Error ? error.message : String(error);
    }
    render();
  }

  async function selectMatch(id: string, query: LookupQuery, status: string, signal: AbortSignal): Promise<boolean> {
    const operation = AbortSignal.any([signal, lifetime.signal]);
    if (operation.aborted) return false;
    let event: VerificationEvent | undefined;
    try {
      if (query.allTabs && !indices.has(id)) await ensureRecordingOrder(operation);
      event = recordFor(id) ?? await readSelected(id, operation);
    } catch (error) {
      if (lifetime.signal.aborted) return false;
      throw error;
    }
    if (operation.aborted || !event?.nativeTransaction) return false;
    await verifyRecording();
    lookup = query;
    lookupStatus = status;
    revealTrackRecord(event);
    return true;
  }

  async function refresh() {
    if (!reload || lifetime.signal.aborted) return;
    const operation = new AbortController();
    lookupRequest?.abort();
    lookupRequest = operation;
    lookupStatus = "Refreshing transactions…";
    render();
    try {
      const result = await reload(AbortSignal.any([operation.signal, lifetime.signal]));
      if (operation.signal.aborted || lifetime.signal.aborted) return;
      statVersion = transactionRecording(file);
      recording = transactionRecording(file, tabs?.recordingIdentity);
      tab.recording = recording;
      records.clear();
      for (const event of result.events) {
        if (event.nativeTransaction) records.set(event.nativeTransaction.id, event);
      }
      originalIds = virtual?.ids ?? orderRecords(
        [...records.values()].sort((left, right) => left.record - right.record),
        event => parseWaveTick(event.nativeTime?.start ?? event.tick), false,
      ).map(event => event.nativeTransaction!.id);
      currentPartial = result.partial;
      sortedPartial = currentPartial;
      sortedDetails = new Map();
      defaultRecordingOrder = virtual ? { ids: originalIds, partial: currentPartial } : undefined;
      recordingOrder = Boolean(virtual);
      ids = originalIds;
      indices = new Map(ids.map((id, index) => [id, index]));
      page = 0;
      outside = undefined;
      outsideMessage = "";
      if (selected !== undefined && !records.has(selected)) selected = undefined;
      lookupStatus = "Transactions refreshed.";
      if (sort && globalSort) await sortRecording();
      else resetOrder();
      render();
      if (time) loadTrack(time);
    } catch (error) {
      if (operation.signal.aborted || lifetime.signal.aborted) return;
      lookupStatus = error instanceof Error ? error.message : String(error);
      render();
    }
  }

  const tab: TransactionTimelineTab = {
    filename: file, recording, scope: tabs?.scope ?? "", virtual: virtual?.definition.name,
    restoreTracks: !virtual && !tabs?.nativeScope && clock ?
      (layout, signal) => applyTracks(layout.tracks, signal, layout.conditions ?? [], layout.collapsed ?? [], layout.text ?? null, layout.overviewMode) : undefined,
    dispose() { panel.dispose(); },
    reveal() { if (!lifetime.signal.aborted) panel.reveal(); },
    cancelSearch, refresh, match: matchTransactions, selectMatch,
  };

  async function createFromSearchResults(mode: unknown, name: unknown, value: unknown, allTabs: boolean) {
    if (!tabs || !ordering || typeof mode !== "string" || !Object.hasOwn(lookupModes, mode) ||
        mode === "id" || mode === "start" || typeof name !== "string" || typeof value !== "string" ||
        name.length > 1024 || (mode !== "unfinished" && !value.trim()) || value.length > 4096) return;
    const search = { mode: mode as SearchMode, name, value };
    const operation = new AbortController();
    lookupRequest?.abort();
    lookupRequest = operation;
    const signal = AbortSignal.any([operation.signal, lifetime.signal]);
    const peers = allTabs ? [...tabs.open].filter(peer => peer.recording === recording) : [tab];
    lookup = { ...search, allTabs };
    lookupStatus = "Searching transactions…";
    render();
    try {
      if ((mode === "contains" || mode === "equals") && !name.trim())
        throw Error("Enter an attribute name.");
      if (search.mode === "expression") {
        search.value = bindSelectedExpression(value);
        lookup.value = search.value;
      }
      const matches = new Set<string>();
      let partial = false;
      for (const peer of peers) {
        const result = await peer.match(search, signal);
        signal.throwIfAborted();
        partial ||= result.partial;
        for (const id of result.ids) matches.add(id);
      }
      if (!matches.size) throw Error(partial ? "No matching transactions in the available data." : "No matching transactions.");
      const ids = [...matches];
      const selectedIds = new Set<string>();
      const pageSize = 200;
      let offset = 0;
      for (;;) {
        const page = ids.slice(offset, offset + pageSize);
        const details = await ordering.details(page, signal);
        signal.throwIfAborted();
        await verifyRecording();
        const byId = new Map(details.map(event => [event.nativeTransaction?.id, event]));
        const choices: (vscode.QuickPickItem & { id?: string; offset?: number })[] = [];
        if (offset > 0) choices.push({ label: "Previous page", offset: offset - pageSize });
        if (offset + pageSize < ids.length) choices.push({ label: "Next page", offset: offset + pageSize });
        for (const id of page) {
          const event = byId.get(id);
          if (event?.nativeTransaction) choices.push({
            id, label: (event.nativeTransaction.label || "Transaction") + " · #" + id,
            description: event.nativeTransaction.stream, picked: selectedIds.has(id),
          });
        }
        const picked = await code.window.showQuickPick(choices, {
          canPickMany: true,
          title: "Select search results for a virtual stream",
          placeHolder: (offset + 1) + "–" + (offset + page.length) + " of " + ids.length +
            " · Select Next page to continue or press Enter to finish" + (partial ? " · partial coverage" : ""),
        });
        if (signal.aborted) return;
        if (!picked) {
          lookupStatus = "";
          break;
        }
        for (const id of page) selectedIds.delete(id);
        for (const item of picked) if (item.id) selectedIds.add(item.id);
        const navigation = picked.find(item => item.offset !== undefined);
        if (navigation) {
          offset = navigation.offset!;
          continue;
        }
        if (!selectedIds.size) throw Error("Select one or more search results.");
        const name = await inputStreamName();
        if (signal.aborted) return;
        if (!name) {
          lookupStatus = "";
          break;
        }
        lookupStatus = "Creating virtual stream…";
        render();
        const sha256 = await fsdbContentHash(file);
        signal.throwIfAborted();
        await verifyRecording();
        await tabs.createVirtualStream({ name, expressions: [], selectedResults: { ids: [...selectedIds], sha256, partial } },
          panel.viewColumn, signal);
        lookupStatus = "Created " + name;
        break;
      }
    } catch (error) {
      if (signal.aborted) return;
      lookupStatus = error instanceof Error ? error.message : String(error);
    }
    render();
  }

  async function findTransaction(mode: unknown, name: unknown, value: unknown, previous: boolean, allTabs: boolean) {
    if (!ordering || typeof mode !== "string" || !Object.hasOwn(lookupModes, mode) ||
        typeof name !== "string" || typeof value !== "string" || name.length > 1024 || value.length > 4096)
      return;
    const search = { mode: mode as LookupMode, name, value, allTabs: allTabs && mode !== "id" && mode !== "start" };
    const query = value.trim();
    lookup = search;
    lookupRequest?.abort();
    const operation = new AbortController();
    lookupRequest = operation;
    lookupStatus = "Searching transactions…";
    const group = search.allTabs && tabs ? [...tabs.open].filter(peer => peer.recording === recording) : [tab];
    for (const peer of group) if (peer !== tab) peer.cancelSearch();
    render();
    try {
      if ((mode !== "unfinished" && !query) || ((mode === "contains" || mode === "equals") && !name.trim()))
        throw Error("Enter a search value and any required attribute name.");
      await verifyRecording();
      if (search.mode === "expression") search.value = bindSelectedExpression(value);
      let suffix = "";
      if (search.mode === "id" || search.mode === "start") {
        let id: string | undefined;
        if (search.mode === "id") {
          const candidate = /^\d{1,19}$/.test(query) ? String(BigInt(query)) : query;
          if (!validTransactionId(candidate)) throw Error("Enter a decimal or segment-qualified transaction ID.");
          id = candidate;
        } else {
          const tick = parseWaveTick(query);
          if (!clock || tick === undefined) throw Error("Enter a whole waveform tick.");
          const result = await ordering.keys("start", operation.signal);
          operation.signal.throwIfAborted();
          const sourceScale = parseWaveTick(result.scaleFs);
          if (!sourceScale) throw Error("The FSDB transaction time unit is unavailable.");
          if (result.partial) suffix = " · partial coverage";
          id = nearestTransactionStart(result.keys, tick * femtosecondsPerTick(clock.scale) / sourceScale);
        }
        if (id !== undefined && await selectMatch(id, search, "Selected #" + id + suffix, operation.signal)) return;
      } else {
        const startSelection = selected;
        const matches: { peer: TransactionTimelineTab; id: string }[] = [];
        let activeStart = 0;
        let activeEnd = 0;
        let current = -1;
        for (const peer of group) {
          const result = await peer.match({ mode: search.mode, name, value: search.value }, operation.signal);
          operation.signal.throwIfAborted();
          if (result.partial) suffix = " · partial coverage";
          if (peer === tab) {
            activeStart = matches.length;
            activeEnd = activeStart + result.ids.length;
            const local = result.ids.indexOf(startSelection ?? "");
            if (local >= 0) current = activeStart + local;
          }
          for (const id of result.ids) matches.push({ peer, id });
        }
        const direction = previous ? -1 : 1;
        let position = current < 0 ? (previous ? activeEnd - 1 : activeStart) : current + direction;
        if (matches.length && !search.allTabs)
          position = (position + matches.length) % matches.length;
        for (; position >= 0 && position < matches.length; position += direction) {
          const target = matches[position];
          const status = "Match " + (position + 1) + " of " + matches.length + suffix;
          if (!await target.peer.selectMatch(target.id, search, status, operation.signal)) {
            operation.signal.throwIfAborted();
            continue;
          }
          if (target.peer !== tab) {
            lookupStatus = status;
            render();
            target.peer.reveal();
          }
          return;
        }
        if (matches.length && search.allTabs) {
          lookupStatus = (previous ? "Reached the first tab." : "Reached the last tab.") + suffix;
          render();
          return;
        }
      }
      operation.signal.throwIfAborted();
      lookupStatus = (mode === "start" ? "No transaction starts at or before that time." :
        mode === "unfinished" ? "No unfinished transactions found." : "No matching transaction found.") + suffix;
    } catch (error) {
      if (operation.signal.aborted || lifetime.signal.aborted) return;
      lookupStatus = error instanceof Error ? error.message : String(error);
    }
    render();
  }
  let conditionFileBusy = false;
  let conditionHistory: TransactionCondition[] = [];
  let conditionHistoryOpen = false;

  function nextConditionName(conditions: TransactionCondition[]) {
    const names = new Set(conditions.map(condition => condition.name));
    let index = conditions.length + 1;
    while (names.has("exp" + index)) index++;
    return "exp" + index;
  }

  function useHistoryCondition(condition: TransactionCondition) {
    lookup = { ...lookup, mode: "expression", name: "", value: condition.expression };
    lookupStatus = "Loaded " + condition.name;
  }

  async function editConditionHistory(action: string, rawIndex: unknown, expression: unknown) {
    if (conditionFileBusy) return;
    conditionFileBusy = true;
    conditionHistoryOpen = true;
    try {
      if (action === "add-history-condition") {
        if (typeof expression !== "string") return;
        const trimmed = bindSelectedExpression(expression);
        compileTransactionCondition(trimmed);
        const condition = { name: nextConditionName(conditionHistory), expression: trimmed };
        conditionHistory.push(condition);
        useHistoryCondition(condition);
        lookupStatus = "Added " + condition.name + " to history.";
        return;
      }
      if (typeof rawIndex !== "string" || !/^(0|[1-9]\d*)$/.test(rawIndex)) return;
      const index = Number(rawIndex);
      const condition = conditionHistory[index];
      if (!condition) return;
      if (action === "use-history-condition") {
        useHistoryCondition(condition);
      } else if (action === "remove-history-condition") {
        conditionHistory.splice(index, 1);
        if (typeof expression === "string") lookup.value = expression;
        lookupStatus = "Removed " + condition.name + " from history.";
      } else {
        const reference = selectedReference();
        const name = await code.window.showInputBox({
          title: "Condition name", value: condition.name,
          validateInput: value => value.trim() && !value.includes("\0") ? undefined : "Enter a condition name.",
        });
        if (name === undefined || lifetime.signal.aborted) return;
        const edited = await code.window.showInputBox({
          title: "Condition expression", value: condition.expression,
          validateInput: value => {
            try {
              compileTransactionCondition(bindTransactionReference(value.trim(), reference));
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          },
        });
        if (edited === undefined || lifetime.signal.aborted) return;
        conditionHistory[index] = { name: name.trim(), expression: bindTransactionReference(edited.trim(), reference) };
        useHistoryCondition(conditionHistory[index]);
        lookupStatus = "Updated " + name.trim() + " in history.";
      }
    } catch (error) {
      lookupStatus = error instanceof Error ? error.message : String(error);
    } finally {
      conditionFileBusy = false;
      if (!lifetime.signal.aborted) render();
    }
  }

  async function changeConditionFile(action: string, expression: unknown) {
    if (conditionFileBusy) return;
    conditionFileBusy = true;
    const filters = { "Transaction expression list": ["lst"] };
    try {
      if (action === "append-condition-history" || action === "save-condition-history") {
        conditionHistoryOpen = true;
        const append = action === "append-condition-history";
        if (typeof expression === "string") lookup.value = expression;
        const uri = append ? (await code.window.showOpenDialog({
          canSelectMany: false, filters, title: "Append transaction condition history",
        }))?.[0] : await code.window.showSaveDialog({
          title: "Save transaction condition history", filters,
          defaultUri: code.Uri.file(join(dirname(file), "transaction-conditions.lst")),
        });
        if (!uri || lifetime.signal.aborted) return;
        if (append) {
          const bytes = await code.workspace.fs.readFile(uri);
          const incoming = readTransactionConditions(Buffer.from(bytes).toString("utf8"));
          if (lifetime.signal.aborted) return;
          conditionHistory = [...conditionHistory, ...incoming];
          lookupStatus = "Appended " + incoming.length + " conditions to history.";
        } else {
          await code.workspace.fs.writeFile(uri, Buffer.from(writeTransactionConditions(conditionHistory)));
          lookupStatus = "Saved " + conditionHistory.length + " history conditions.";
        }
      } else if (action === "load-condition" || action === "import-virtual-stream") {
        const importing = action === "import-virtual-stream";
        const [uri] = await code.window.showOpenDialog({
          canSelectMany: false, filters,
          title: importing ? "Import virtual stream expression list" : "Open transaction expression list",
        }) ?? [];
        if (!uri) return;
        const bytes = await code.workspace.fs.readFile(uri);
        const conditions = readTransactionConditions(Buffer.from(bytes).toString("utf8"));
        if (!conditions.length) throw Error("The transaction expression list is empty.");
        const chosen = await code.window.showQuickPick(conditions.map(condition => ({
          label: condition.name, description: condition.expression, condition,
        })), { title: importing ? "Choose an expression for the virtual stream" : "Load transaction expression" });
        if (!chosen || lifetime.signal.aborted) return;
        const { name, expression } = chosen.condition;
        if (importing) {
          await createVirtualStream(expression, name);
        } else {
          useHistoryCondition(chosen.condition);
        }
      } else if (action === "export-virtual-stream" && virtual) {
        if (virtual.definition.selectedResults)
          throw Error("Selected result IDs are stored in the waveform project. A Verdi expression list requires an expression.");
        const { name, expressions } = virtual.definition;
        const expression = expressions.length === 1 ? expressions[0] :
          expressions.map(value => "(" + value + ")").join(" && ");
        compileTransactionCondition(expression);
        const target = await code.window.showSaveDialog({
          title: "Export virtual stream expression",
          defaultUri: code.Uri.file(join(dirname(file), "virtual-stream.lst")), filters,
        });
        if (!target || lifetime.signal.aborted) return;
        await code.workspace.fs.writeFile(target, Buffer.from(writeTransactionConditions([{ name, expression }])));
        lookupStatus = "Exported " + name + " · select the source scope when importing.";
      } else {
        if (typeof expression !== "string") return;
        const bound = bindSelectedExpression(expression);
        compileTransactionCondition(bound);
        lookup = { ...lookup, mode: "expression", name: "", value: bound };
        const append = action === "append-condition";
        const uri = append ? (await code.window.showOpenDialog({
          canSelectMany: false, filters, title: "Append to transaction expression list",
        }))?.[0] : await code.window.showSaveDialog({
          defaultUri: code.Uri.file(join(dirname(file), "transaction-conditions.lst")), filters,
        });
        if (!uri) return;
        const conditions = append ? readTransactionConditions(Buffer.from(
          await code.workspace.fs.readFile(uri)).toString("utf8")) : [];
        conditions.push({ name: nextConditionName(conditions), expression: bound });
        await code.workspace.fs.writeFile(uri, Buffer.from(writeTransactionConditions(conditions)));
        lookupStatus = append ? "Condition appended" : "Condition saved";
      }
    } catch (error) {
      lookupStatus = error instanceof Error ? error.message : String(error);
    } finally {
      conditionFileBusy = false;
      render();
    }
  }
  async function browseDenseBin(track: TransactionTrack, bin: TrackCount) {
    const readPage = track.filter?.clock.readPage ?? track.readPage;
    if (!readPage) return;
    pageRequest?.abort();
    const operation = new AbortController();
    pageRequest = operation;
    const pageSize = 200;
    let offset = 0;
    try {
      while (!operation.signal.aborted) {
        await verifyRecording();
        const result = await readPage({ start: bin.start, end: bin.end }, offset, pageSize, operation.signal);
        if (operation.signal.aborted) return;
        await verifyRecording();
        const choices: (vscode.QuickPickItem & { offset?: number; event?: VerificationEvent; go?: true })[] = [
          { label: "Go to record number…", go: true },
        ];
        if (offset > 0) choices.push({ label: "Previous page", offset: Math.max(0, offset - pageSize) });
        if (result.more && offset + pageSize < bin.count)
          choices.push({ label: "Next page", offset: offset + pageSize });
        choices.push(...result.events.map(event => ({
          label: (event.nativeTransaction?.label || "Transaction") + " · #" + event.nativeTransaction?.id,
          description: event.nativeTransaction?.stream,
          event,
        })));
        const choice = await code.window.showQuickPick(choices, {
          title: "Transactions at tick " + bin.start + (track.label ? " · " + track.label : ""),
          placeHolder: (offset + 1) + "–" + (offset + result.events.length) + " of " + bin.count,
        });
        if (!choice || operation.signal.aborted) return;
        if (choice.event) {
          revealTrackRecord(choice.event);
          return;
        }
        if (choice.offset !== undefined) offset = choice.offset;
        else if (choice.go) {
          const record = await code.window.showInputBox({
            title: "Record number in this window",
            prompt: "Enter a number from 1 to " + bin.count,
            validateInput: value => {
              const index = Number(value);
              return /^\d+$/.test(value) && Number.isSafeInteger(index) && index >= 1 && index <= bin.count
                ? undefined : "Enter a record number in this window.";
            },
          });
          if (!record || operation.signal.aborted) return;
          offset = Math.floor((Number(record) - 1) / pageSize) * pageSize;
        }
      }
    } catch (error) {
      if (!operation.signal.aborted) report(error);
    }
  }
  function updateMarks() {
    const event = selected === undefined ? undefined : recordFor(selected) ?? outside;
    mark(markBoundaries ? event : undefined);
    if (highlightedId !== selected) {
      relatedStatus = "";
      void refreshRelationHighlights();
    }
  }
  function render(reveal = false) {
    const nonce = randomBytes(16).toString("hex");
    const shownTracks = visibleTracks();
    const fullStreamNames = showFullStreamNames();
    const childStreams = new Set(trackRefs().filter(ref => ref[2] !== undefined).map(streamKey));
    const expressions = virtual?.definition.expressions;
    const expression = expressions?.length === 1 ? expressions[0] :
      expressions?.map(value => "(" + value + ")").join("  ∧  ");
    const escape = (value: string) =>
      value.replace(
        /[&<>"']/g,
        (char) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[char]!,
      );
    for (const item of outside?.nativeTransaction?.attributes ?? []) attributeNames.add(item.name);
    for (const event of sortedDetails.values())
      for (const item of event.nativeTransaction?.attributes ?? []) attributeNames.add(item.name);
    const visibleAttributes = new Set(layout.columns.flat().filter(key => key.startsWith(attributePrefix)));
    const labelGroup = (group: string[]) => group.map(columnLabel).join(" / ");
    function row(event: VerificationEvent) {
      const native = event.nativeTransaction!;
      const { id } = native;
      const label = native.label || native.category;
      function cell(key: string) {
        if (key === "transaction")
          return `<button type="button" data-action="select" data-id="${escape(id)}">${escape(label + " · #" + id)}</button>`;
        if (key === "stream") return escape(native.stream);
        if (key === "start") return escape(event.tick ?? "—");
        if (key === "end") return escape(event.endTick ?? "—");
        return escape(formatTransactionAttribute(attribute(event, columnLabel(key)), layout.radices[key]));
      }
      return `<tr data-transaction="${escape(id)}"${selected === id ? ' aria-current="true"' : ""}${markedId === id ? ' data-marked="true"' : ""}>
        ${layout.columns.map(group => "<td>" + group.map(cell).join(" / ") + "</td>").join("")}
        <td><button type="button" data-action="relations" data-id="${escape(id)}">Relations</button></td>
      </tr>`;
    }
    const rows = pageIds(page)
      .map(id => {
        const event = recordFor(id);
        return event ? row(event) :
          `<tr><td colspan="${layout.columns.length + 1}">#${escape(id)} · Record details unavailable</td></tr>`;
      })
      .join("");
    const headings = "<thead><tr>" + layout.columns.map(group => {
      if (group.length > 1) return `<th scope="col">${escape(labelGroup(group))}</th>`;
      const [key] = group;
      const label = columnLabel(key);
      const direction = sort?.column === key
        ? sort.descending ? "descending" : "ascending"
        : undefined;
      return `<th scope="col"${direction ? ' aria-sort="' + direction + '"' : ""}><button type="button" data-action="sort-column" data-id="${escape(key)}">${escape(label)}${direction === "ascending" ? " ↑" : direction ? " ↓" : ""}</button></th>`;
    }).join("") + "<th></th></tr></thead>";
    panel.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
      <style nonce="${nonce}">
        body { padding:1rem; color:var(--vscode-foreground); }
        table { width:100%; border-collapse:collapse; }
        th,td { text-align:left; padding:.35rem; border-block-end:1px solid var(--vscode-panel-border); overflow-wrap:anywhere; }
        tr[aria-current=true] { background:var(--vscode-list-activeSelectionBackground); color:var(--vscode-list-activeSelectionForeground); }
        tr[data-marked=true] td:first-child { box-shadow:inset 3px 0 var(--vscode-charts-orange); }
        button { font:inherit; padding:.25rem .4rem; border:0; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); cursor:pointer; }
        button:disabled { opacity:.5; cursor:default; }
        nav { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; margin:.5rem 0; }
        th button { padding:.15rem .3rem; text-align:left; }
        .table-controls { display:flex; flex-wrap:wrap; gap:.65rem; margin:.65rem 0; }
        #transaction-lookup { display:flex; flex-wrap:wrap; align-items:center; gap:.45rem; }
        #transaction-lookup input, #transaction-lookup select { font:inherit; color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding:.2rem; }
        .table-columns { display:flex; flex-wrap:wrap; gap:.25rem .7rem; padding:.4rem 0; }
        .column-layout { display:grid; gap:.3rem; margin:.5rem 0; padding:0; }
        .column-layout li { display:flex; flex-wrap:wrap; align-items:center; gap:.35rem; }
        .column-layout li label:first-child { flex:1; }
        .time-controls { display:flex; flex-wrap:wrap; gap:.4rem .65rem; align-items:center; margin:.55rem 0; }
        .time-controls input[type=text] { width:10ch; color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border, var(--vscode-panel-border)); }
        .time-controls label { display:flex; align-items:center; gap:.25rem; }
        .track-heading { display:flex; align-items:center; gap:.25rem; }
        .transaction-track-viewport { position:relative; height:34px; overflow:hidden; border-bottom:1px solid var(--vscode-panel-border); }
        .transaction-track { display:block; width:100%; height:100%; cursor:crosshair; color:var(--vscode-charts-blue); background:var(--vscode-editor-background); }
        .transaction-track-text { position:absolute; inset:0; pointer-events:none; }
        .transaction-label { position:absolute; top:0; font-size:12px; line-height:16px; }
        .transaction-label span { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
      </style></head><body>
      <h2>FSDB transaction timeline</h2>
      ${virtual ? `<p aria-label="Virtual stream">${escape(virtual.definition.name)} · ${escape(expression || "Selected search results")}</p>` : ""}
      ${tabs?.stream ? `<p aria-label="Transaction stream">${escape(tabs.stream)}</p>` : ""}
      ${(recordingOrder ? sortedPartial : currentPartial) ? "<p>Partial recording coverage</p>" : ""}
      <label><input type="checkbox" name="synchronize" ${synchronize ? "checked" : ""}> Synchronize selection</label>
      <label><input type="checkbox" name="mark" ${markBoundaries ? "checked" : ""}> Mark transaction on waveform</label>
      ${clock && time ? `<div class="time-controls">
        <label><input type="checkbox" name="sync-range" ${syncRange ? "checked" : ""}> Sync view range</label>
        <label><input type="checkbox" name="sync-cursor" ${syncCursor ? "checked" : ""}> Sync cursor time</label>
      </div>
      ${clock && tabs && !virtual && !tabs.nativeScope ? `<form class="time-controls" id="transaction-text-options">
        <label><input type="checkbox" name="names"${textOptions.names ? " checked" : ""}> Show transaction field names</label>
        <label><input type="checkbox" name="detail"${textOptions.detail ? " checked" : ""}> Detailed transaction text</label>
        <label>Field limit <input type="number" name="field-limit" value="${textOptions.limit}"
          min="0" max="${maxTransactionDetailFields}" step="1" required
          title="The label is always shown. 0 uses the 10-field maximum."
          ${textOptions.detail ? "" : "disabled"}></label>
        <button type="submit">Apply text options</button>
      </form>` : ""}
      ${tabs ? '<button type="button" data-action="choose-tracks">Choose stream tracks</button>' : ""}
      ${clock ? `<button type="button" data-action="toggle-overview-mode" title="${overviewMode === "transaction-start" ? "Count transactions by their start time" : "Count transactions across every overlapping time bin"}">Overview: ${overviewMode === "transaction-start" ? "transaction start" : "interval occupancy"}</button>` : ""}
      ${tabs ? '<button type="button" data-action="import-verdi-session">Import Verdi session</button><button type="button" data-action="export-verdi-session">Export Verdi session</button>' : ""}
      <span id="verdi-session-status" role="status">${escape(sessionFileStatus)}</span>
      ${shownTracks.map((track, index) => {
        const ref = track.source?.ref;
        const label = track.label;
        const heading = !fullStreamNames && ref?.[0] === "native" && label?.startsWith(ref[1])
          ? label.slice(ref[1].lastIndexOf(".") + 1) : label;
        return `<div class="track-row" ${label ? `aria-label="${escape(label)}"` : ""}>
        ${label ? `<div class="track-heading"><span title="${escape(label)}">${escape(heading ?? label)}</span>
          ${ref && ref[2] === undefined && !virtual && !tabs?.nativeScope
            ? `<button type="button" data-action="configure-track-text" data-id="${track.id}">Transaction text</button>` : ""}
          ${track.source?.filter && track.source.ref[2] === undefined ? `
            <button type="button" data-action="expand-display-rows" data-id="${track.id}">Expand display rows</button>
            <button type="button" data-action="expand-separated-rows" data-id="${track.id}">Expand with separate messages</button>
            ${track.source.ref[0] === "native" ?
              `<button type="button" data-action="expand-hierarchy-rows" data-id="${track.id}">Expand transaction hierarchy</button>
              <button type="button" data-action="expand-verdi-rows" data-id="${track.id}">Expand using Verdi</button>` : ""}
            ${childStreams.has(streamKey(track.source.ref)) ? `<button type="button" data-action="toggle-display-rows"
              data-id="${track.id}" aria-expanded="${!collapsedStreams.has(streamKey(track.source.ref))}">
              ${collapsedStreams.has(streamKey(track.source.ref)) ? "Show added rows" : "Collapse display rows"}</button>` : ""}
          ` : ""}
          <button type="button" data-action="track-up" data-id="${track.id}" aria-label="Move ${escape(track.label)} up" ${index <= 1 ? "disabled" : ""}>↑</button>
          <button type="button" data-action="track-down" data-id="${track.id}" aria-label="Move ${escape(track.label)} down" ${index === shownTracks.length - 1 ? "disabled" : ""}>↓</button>
        </div>` : ""}
        ${track.filter ? `<span class="track-filter" title="${escape(track.filter.expression)}">Filtered</span>` : ""}
        ${track.colors?.map((rule, index) => `<span title="${escape(rule.expression)}">
          <span class="track-colorization">${rule.name ? escape(rule.name) + " · " : ""}Color ${escape(rule.color)}</span>
          <button type="button" data-action="toggle-track-color" data-id="${track.id}"
            data-expression="${index}" aria-label="${rule.enabled === false ? "Enable" : "Disable"} ${escape(rule.name ?? rule.expression)} color rule">${rule.enabled === false ? "Enable" : "Disable"}</button>
          <button type="button" data-action="remove-track-color" data-id="${track.id}"
            data-expression="${index}" aria-label="Remove ${escape(rule.name ?? rule.expression)} color rule from ${escape(track.label ?? "transaction overview")}">×</button>
        </span>`).join(" ") ?? ""}
        <div class="transaction-track-viewport">
          <canvas ${track.id === 0 ? 'id="time-track"' : ''} class="transaction-track" data-transaction-track="${track.id}"
            aria-label="${track.label ? escape(track.label) + ' time overview' : 'Transaction time overview'}"
            title="Double-click a transaction or density bar to inspect it"></canvas>
          <div class="transaction-track-text"></div>
        </div>
        <span ${track.id === 0 ? 'id="track-status"' : ''} data-track-status="${track.id}" role="status">${escape(track.window.status)}</span>
      </div>`;
      }).join("")}
      <form class="time-controls" id="time-range">
        <button type="button" data-time="left" aria-label="Pan left">←</button>
        <button type="button" data-time="right" aria-label="Pan right">→</button>
        <button type="button" data-time="in" aria-label="Zoom in">+</button>
        <button type="button" data-time="out" aria-label="Zoom out">−</button>
        <button type="button" data-time="fit">Fit</button>
        <label>From <input type="text" name="start" inputmode="numeric" maxlength="20"></label>
        <label>To <input type="text" name="end" inputmode="numeric" maxlength="20"></label>
        <button type="submit">Set range</button>
      </form>
      <form class="time-controls" id="time-cursor">
        <label>Cursor <input type="text" name="cursor" inputmode="numeric" maxlength="20"></label>
        <button type="submit">Set cursor</button>
        <span>${escape(clock.scale)} per tick</span>
      </form>
      <span id="time-status" role="status"></span>` : ""}
      ${outsideMessage ? `<p role="status">${escape(outsideMessage)}</p>` : ""}
      <div class="table-controls">
        ${virtual && tabs ? '<button type="button" data-action="remove-virtual-stream">Remove virtual stream</button><button type="button" data-action="export-virtual-stream">Export virtual stream expression</button>' : ""}
        ${tabs ? '<button type="button" data-action="open-stream-tabs">Open stream tabs</button><button type="button" data-action="open-virtual-streams">Open virtual streams</button><button type="button" data-action="import-virtual-stream">Import virtual stream expression</button>' : ""}
        <label><input type="checkbox" name="global-sort" ${globalSort ? "checked" : ""}> Sort entire recording</label>
        ${orderStatus ? `<span role="status">${escape(orderStatus)}</span>` : ""}
        <details id="configure-columns"${configureColumns ? " open" : ""}><summary>Attribute columns</summary>
          <form id="columns"><div class="table-columns">${[...attributeNames].sort().map(name =>
            `<label><input type="checkbox" name="column" value="${escape(name)}"${visibleAttributes.has(attributePrefix + name) ? " checked" : ""}> ${escape(name)}</label>`).join("")}
          </div><button type="submit">Apply columns</button></form>
          <form id="column-layout">
            <ol class="column-layout">${layout.columns.map((group, index) => {
              const key = group[0];
              const label = escape(labelGroup(group));
              const radix = layout.radices[key] ?? "Raw";
              return `<li data-column-index="${index}">
                <label><input type="checkbox" name="pack" value="${index}" ${group.length === 1 && key.startsWith(attributePrefix) ? "" : "disabled"}> ${label}</label>
                <button type="button" data-layout="up" title="Move up" aria-label="Move ${label} up" ${index === 0 ? "disabled" : ""}>↑</button>
                <button type="button" data-layout="down" title="Move down" aria-label="Move ${label} down" ${index === layout.columns.length - 1 ? "disabled" : ""}>↓</button>
                ${group.length > 1 ? '<button type="button" data-layout="unpack">Unpack</button>' :
                  key.startsWith(attributePrefix) ? `<select data-radix aria-label="Radix for ${label}">${displayRadices.map(value => `<option${value === radix ? " selected" : ""}>${value}</option>`).join("")}</select>` : ""}
              </li>`;
            }).join("")}</ol>
            <button type="button" data-layout="pack">Pack selected</button>
            <button type="button" data-action="save-columns">Save layout</button>
            <button type="button" data-action="load-columns">Restore layout</button>
            <button type="button" data-action="export-verdi-columns">Export Verdi columns</button>
          </form>
        </details>
      </div>
      ${ordering ? `<form id="transaction-lookup">
        <label>Find by <select name="mode">${Object.entries(lookupModes).filter(([key]) =>
          key !== "start" || clock).map(([key, label]) =>
          `<option value="${key}"${key === lookup.mode ? " selected" : ""}>${label}</option>`).join("")}</select></label>
        <label id="lookup-attribute" hidden>Attribute <input name="attribute" list="known-attributes" maxlength="1024" value="${escape(lookup.name)}"></label>
        <datalist id="known-attributes">${[...attributeNames].sort().map(name =>
          `<option value="${escape(name)}"></option>`).join("")}</datalist>
        <label><span id="lookup-label">Value</span> <input type="search" name="query" maxlength="4096" value="${escape(lookup.value)}" required></label>
        <button type="submit">Find next</button>
        <button type="submit" name="previous-match" hidden>Find previous</button>
        <button type="button" data-action="condition-from-selection" ${selected === undefined ? "disabled" : ""}>Build condition from selection</button>
        ${tabs ? '<button type="button" name="select-search-results">Select results for virtual stream</button>' : ""}
        ${tabs ? `<label id="lookup-scope"><input type="checkbox" name="all-tabs"${lookup.allTabs ? " checked" : ""}> All tabs</label>` : ""}
        <span id="expression-tools" hidden>
          <button type="button" data-condition="create-virtual-stream">Create virtual stream</button>
          ${clock ? '<button type="button" data-condition="apply-track-filter">Filter tracks</button>' : ""}
          ${clock ? '<button type="button" data-condition="colorize-tracks">Colorize tracks</button>' : ""}
          <button type="button" data-condition="save-condition">Save condition</button>
          <button type="button" data-condition="append-condition">Append expression to file</button>
          <button type="button" data-condition="load-condition">Load condition</button>
        </span>
        <span role="status" id="lookup-status">${escape(lookupStatus)}</span>
        <details id="condition-history"${conditionHistoryOpen ? " open" : ""}>
          <summary>Condition history</summary>
          <button type="button" data-condition="add-history-condition">Add current expression</button>
          <button type="button" data-condition="append-condition-history">Append history from file</button>
          <button type="button" data-condition="save-condition-history"${conditionHistory.length ? "" : " disabled"}>Save history</button>
          ${conditionHistory.length ? `<table aria-label="Condition history"><thead><tr>
            <th scope="col">Name</th><th scope="col">Expression</th><th scope="col">Actions</th>
          </tr></thead><tbody>${conditionHistory.map(({ name, expression }, index) => `<tr>
            <td><button type="button" data-condition="use-history-condition" data-index="${index}">${escape(name)}</button></td>
            <td>${escape(expression)}</td>
            <td><button type="button" data-condition="edit-history-condition" data-index="${index}" aria-label="Edit ${escape(name)}">Edit</button>
              <button type="button" data-condition="remove-history-condition" data-index="${index}" aria-label="Remove ${escape(name)}">Remove</button></td>
          </tr>`).join("")}</tbody></table>` : ""}
        </details>
      </form>` : ""}
      ${clock && ordering || [...tracks.values()].some(track => track.filter || track.colors?.length) || trackFilterStatus ?
        `<div>${[...tracks.values()].some(track => track.filter) ? '<button type="button" data-action="clear-track-filters">Clear track filters</button>' : ""}
        ${clock && ordering ? '<button type="button" data-action="import-track-colors">Import color rules</button>' : ""}
        ${[...tracks.values()].some(track => track.colors?.length) ?
          '<button type="button" data-action="export-track-colors">Export color rules</button><button type="button" data-action="append-track-colors">Append color rules</button><button type="button" data-action="clear-track-colors">Clear track colors</button>' : ""}
        <span id="track-filter-status" role="status">${escape(trackFilterStatus)}</span></div>` : ""}
      ${outside ? `<table aria-label="Selected outside timeline">${headings}<tbody>${row(outside)}</tbody></table>` : ""}
      <nav aria-label="Transaction navigation">
        ${reload ? '<button type="button" data-action="refresh">Refresh transactions</button>' : ""}
        <button type="button" data-action="first-transaction" ${orderStatus === "Sorting recording…" || !ids.length && !currentPartial ? "disabled" : ""}>First transaction</button>
        <button type="button" data-action="last-transaction" ${orderStatus === "Sorting recording…" || !ids.length && !currentPartial ? "disabled" : ""}>Last transaction</button>
        <button type="button" data-action="set-row-marker" ${selected === undefined ||
          !recordFor(selected) && outside?.nativeTransaction?.id !== selected ? "disabled" : ""}>${selected !== undefined && markedId === selected ? "Clear marker" : "Mark selected"}</button>
        <button type="button" data-action="marker-transaction" ${markedId === undefined ? "disabled" : ""}>Go to marker</button>
        ${markedId !== undefined ? `<span aria-label="Transaction marker">Marker #${escape(markedId)}</span>` : ""}
        ${tabs && clock ? `<button type="button" data-action="add-related-tracks" ${selected === undefined ||
          !recordFor(selected) && outside?.nativeTransaction?.id !== selected ? "disabled" : ""}>Add related streams</button>
        <button type="button" data-action="configure-relation-highlights">Highlight relations</button>
        ${highlightRoles.size ? '<button type="button" data-action="clear-related-tracks">Clear relation highlights</button>' : ""}
        <span id="track-relation-status" role="status">${escape(relatedStatus)}</span>
        <span id="relation-highlight-status" role="status">${escape(highlightStatus)}</span>` : ""}
      </nav>
      <nav aria-label="Pages"><button type="button" data-action="previous" ${page === 0 ? "disabled" : ""}>Previous</button>
        <span>${ids.length ? page * 200 + 1 : 0}–${Math.min(ids.length, (page + 1) * 200)} of ${ids.length}</span>
        <button type="button" data-action="next" ${(page + 1) * 200 >= ids.length ? "disabled" : ""}>Next</button></nav>
      <table aria-label="Transaction timeline">${headings}<tbody>${rows}</tbody></table>
      <script nonce="${nonce}">
        const host = acquireVsCodeApi();
        ${reveal ? "requestAnimationFrame(() => document.querySelector('tr[aria-current=true]')?.scrollIntoView({block:'nearest'}));" : ""}
        const lookup = document.querySelector('#transaction-lookup');
        if (lookup) {
          const mode = lookup.elements.namedItem('mode');
          const attribute = lookup.elements.namedItem('attribute');
          const updateLookup = () => {
            const attributeMode = ['contains', 'equals'].includes(mode.value);
            const unfinishedMode = mode.value === 'unfinished';
            document.querySelector('#lookup-attribute').hidden = !attributeMode;
            attribute.required = attributeMode;
            const queryInput = lookup.elements.namedItem('query');
            queryInput.disabled = unfinishedMode;
            queryInput.required = !unfinishedMode;
            queryInput.placeholder = unfinishedMode ? 'No value needed' : '';
            document.querySelector('#lookup-label').textContent =
              mode.value === 'start' ? 'Waveform tick' : mode.value === 'id' ? 'Native ID' :
              mode.value === 'expression' ? 'Expression' : unfinishedMode ? 'Filter' : 'Value';
            lookup.elements.namedItem('query').title = mode.value === 'expression'
              ? 'Use $R.$label or $R.$beginTime to insert a value from the selected transaction.' : '';
            const direct = ['id', 'start'].includes(mode.value);
            const scope = document.querySelector('#lookup-scope');
            if (scope) scope.hidden = direct;
            const results = lookup.elements.namedItem('select-search-results');
            if (results) results.hidden = direct;
            lookup.elements.namedItem('previous-match').hidden = direct ||
              (mode.value !== 'expression' && !lookup.elements.namedItem('all-tabs')?.checked);
            document.querySelector('#expression-tools').hidden = mode.value !== 'expression';
            lookup.querySelector('button').textContent = ['id', 'start'].includes(mode.value) ? 'Go to' : 'Find next';
          };
          mode.addEventListener('change', updateLookup);
          lookup.elements.namedItem('all-tabs')?.addEventListener('change', updateLookup);
          lookup.addEventListener('submit', event => {
            event.preventDefault();
            host.postMessage({action:'transaction-lookup', mode:mode.value, name:attribute.value,
              value:lookup.elements.namedItem('query').value, previous:event.submitter?.name === 'previous-match',
              allTabs:lookup.elements.namedItem('all-tabs')?.checked});
          });
          lookup.addEventListener('click', event => {
            if (event.target.closest('[name=select-search-results]')) {
              host.postMessage({action:'select-search-results', mode:mode.value, name:attribute.value,
                value:lookup.elements.namedItem('query').value, allTabs:lookup.elements.namedItem('all-tabs')?.checked});
              return;
            }
            const button = event.target.closest('button[data-condition]');
            if (button) host.postMessage({action:button.dataset.condition, id:button.dataset.index,
              value:lookup.elements.namedItem('query').value});
          });
          const history = document.querySelector('#condition-history');
          history.addEventListener('toggle', () => host.postMessage({action:'condition-history-toggle', enabled:history.open}));
          updateLookup();
        }
        document.addEventListener('click', event => {
          const button = event.target.closest('button[data-action]');
          if (button) host.postMessage({action:button.dataset.action,id:button.dataset.id,value:button.dataset.expression});
        });
        document.addEventListener('auxclick', event => {
          const row = event.target.closest('tr[data-transaction]');
          if (event.button !== 1 || !row) return;
          event.preventDefault();
          host.postMessage({action:'set-row-marker', id:row.dataset.transaction});
        });
        document.querySelector('[name=synchronize]').addEventListener('change', event =>
          host.postMessage({action:'synchronize',enabled:event.target.checked}));
        document.querySelector('[name=mark]').addEventListener('change', event =>
          host.postMessage({action:'mark',enabled:event.target.checked}));
        document.querySelector('[name=global-sort]').addEventListener('change', event =>
          host.postMessage({action:'sort-scope',enabled:event.target.checked}));
        const textOptions = document.querySelector('#transaction-text-options');
        textOptions?.elements.detail.addEventListener('change', event =>
          textOptions.elements['field-limit'].disabled = !event.target.checked);
        textOptions?.addEventListener('submit', event => {
          event.preventDefault();
          const { names, detail, 'field-limit': limit } = textOptions.elements;
          host.postMessage({action:'track-text-options', enabled:names.checked, mode:detail.checked, value:limit.valueAsNumber});
        });
        document.querySelector('#columns')?.addEventListener('submit', event => {
          event.preventDefault();
          host.postMessage({action:'show-columns',attributes:new FormData(event.target).getAll('column')});
        });
        const columns = document.querySelector('#column-layout');
        document.querySelector('#configure-columns').addEventListener('toggle', event =>
          host.postMessage({action:'columns-toggle',enabled:event.target.open}));
        columns.addEventListener('click', event => {
          const button = event.target.closest('button[data-layout]');
          if (!button) return;
          host.postMessage({action:'layout-' + button.dataset.layout,
            index:button.closest('[data-column-index]')?.dataset.columnIndex,
            packed:new FormData(columns).getAll('pack')});
        });
        columns.addEventListener('change', event => {
          if (!event.target.hasAttribute('data-radix')) return;
          host.postMessage({action:'layout-radix',
            index:event.target.closest('[data-column-index]').dataset.columnIndex,
            radix:event.target.value});
        });
        document.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
        ${clock && time ? timelineTrackScript(time, clock.bounds, shownTracks.map(track => [track.id, displayWindow(track)])) : ""}
      </script></body></html>`;
  }
  const sync = onTransactionSelected(
    selections.event,
    recording,
    origin,
    async (id) => {
      if (!synchronize || id === selected) return;
      try {
        await verifyRecording();
      } catch (error) {
        report(error);
        return;
      }
      request?.abort();
      outside = undefined;
      outsideMessage = "";
      const index = indices.get(id);
      selected = id;
      updateMarks();
      if (index !== undefined) {
        page = Math.floor(index / 200);
        await receiveSortedPage();
        render();
        return;
      }
      const controller = new AbortController();
      request = controller;
      outsideMessage = "Loading transaction #" + id + "…";
      render();
      try {
        await verifyRecording();
        const result = await readSelected(id, controller.signal);
        if (controller.signal.aborted) return;
        await verifyRecording();
        outside = result?.nativeTransaction?.id === id ? result : undefined;
        outsideMessage = outside
          ? "Selected outside timeline"
          : "Transaction #" + id + " is unavailable.";
      } catch (error) {
        if (controller.signal.aborted) return;
        outsideMessage =
          "Transaction #" +
          id +
          " could not be read. " +
          (error instanceof Error ? error.message : String(error));
      }
      updateMarks();
      render();
    },
  );
  const messages = panel.webview.onDidReceiveMessage(
    async ({ action, id, enabled, start, end, cursor, attributes, index, packed, radix, mode, name, value, previous, allTabs, track: trackId }) => {
      if (action === "transaction-lookup") {
        await findTransaction(mode, name, value, previous === true, allTabs === true);
        return;
      }
      if (action === "select-search-results") {
        await createFromSearchResults(mode, name, value, allTabs === true);
        return;
      }
      if (action === "open-virtual-streams" && tabs) {
        try {
          await tabs.reopenVirtualStreams(panel.viewColumn, lifetime.signal);
        } catch (error) {
          if (!lifetime.signal.aborted) report(error);
        }
        return;
      }
      if (action === "remove-virtual-stream" && virtual && tabs) {
        tabs.removeVirtualStream(virtual.definition.name);
        return;
      }
      if (action === "open-stream-tabs" && tabs) {
        try {
          await tabs.openStreams(panel.viewColumn);
        } catch (error) {
          if (!lifetime.signal.aborted) report(error);
        }
        return;
      }
      if (action === "save-condition" || action === "append-condition" || action === "load-condition" ||
          action === "append-condition-history" || action === "save-condition-history" ||
          action === "import-virtual-stream" || action === "export-virtual-stream") {
        await changeConditionFile(action, value);
        return;
      }
      if (action === "condition-history-toggle") {
        conditionHistoryOpen = enabled === true;
        return;
      }
      if (action === "add-history-condition" || action === "use-history-condition" ||
          action === "edit-history-condition" || action === "remove-history-condition") {
        await editConditionHistory(action, id, value);
        return;
      }
      if (action === "create-virtual-stream") {
        await createVirtualStream(value);
        return;
      }
      if (action === "condition-from-selection") {
        await buildConditionFromSelection();
        return;
      }
      if (action === "apply-track-filter" || action === "colorize-tracks") {
        await applyTrackCondition(value, action === "colorize-tracks");
        return;
      }
      if (action === "clear-track-filters") {
        clearTrackFilters();
        return;
      }
      if (action === "clear-track-colors") {
        clearTrackColors();
        return;
      }
      if (action === "remove-track-color" || action === "toggle-track-color") {
        await changeTrackColor(id, value, action === "remove-track-color");
        return;
      }
      if (action === "import-track-colors" || action === "export-track-colors" || action === "append-track-colors") {
        await transferTrackColors(action);
        return;
      }
      if (action === "first-transaction" || action === "last-transaction" || action === "marker-transaction") {
        await navigateTransaction(action === "first-transaction" ? "first" :
          action === "last-transaction" ? "last" : "marker");
        return;
      }
      if (action === "refresh") {
        await refresh();
        return;
      }
      if (action === "set-row-marker") {
        const candidate = id ?? selected;
        if (typeof candidate === "string" && (recordFor(candidate) || outside?.nativeTransaction?.id === candidate)) {
          markedId = markedId === candidate ? undefined : candidate;
          render();
        }
        return;
      }
      if (action === "columns-toggle") {
        configureColumns = enabled === true;
        return;
      }
      if ((action === "track-up" || action === "track-down") && typeof id === "string") {
        moveTrack(id, action === "track-up" ? -1 : 1);
        return;
      }
      if (action === "choose-tracks") {
        await chooseTracks();
        return;
      }
      if (action === "toggle-overview-mode" && clock && time && !choosingTracks && !sessionFileBusy) {
        overviewMode = overviewMode === "transaction-start" ? "interval-occupancy" : "transaction-start";
        saveCurrentTracks();
        loadTrack(time);
        render();
        return;
      }
      if (action === "configure-track-text" && typeof id === "string") {
        await configureTrackText(id);
        return;
      }
      if (action === "track-text-options" && tabs && time && !virtual && !tabs.nativeScope &&
          !choosingTracks && !sessionFileBusy && typeof value === "number" && Number.isSafeInteger(value) &&
          value >= 0 && value <= maxTransactionDetailFields) {
        textOptions = { names: enabled === true, detail: mode === true, limit: value };
        saveCurrentTracks();
        render();
        return;
      }
      if (action === "add-related-tracks") {
        await addRelatedTracks();
        return;
      }
      if (action === "configure-relation-highlights") {
        await configureRelationHighlights();
        return;
      }
      if (action === "clear-related-tracks") {
        if (!time || choosingTracks) return;
        highlightRoles.clear();
        relatedStatus = "";
        void refreshRelationHighlights();
        render();
        return;
      }
      if (action === "expand-display-rows" || action === "expand-separated-rows" ||
          action === "expand-hierarchy-rows" || action === "expand-verdi-rows") {
        const mode = action === "expand-hierarchy-rows" ? "hierarchy" :
          action === "expand-verdi-rows" ? "verdi-hierarchy" :
          action === "expand-separated-rows" ? "messages" : undefined;
        await expandDisplayRows(id, mode);
        return;
      }
      if (action === "toggle-display-rows") {
        toggleDisplayRows(id);
        return;
      }
      if (action === "import-verdi-session" || action === "export-verdi-session") {
        await transferVerdiSession(action === "import-verdi-session");
        return;
      }
      const clickedTrack = typeof trackId === "number" ? tracks.get(trackId) : undefined;
      if (action === "browse-dense-bin" && clickedTrack && start === time?.start && end === time?.end) {
        const bin = clickedTrack.window.bins?.find(bin => bin.count && bin.start === start && bin.end === end);
        if (bin) await browseDenseBin(clickedTrack, bin);
        return;
      }
      if (action === "track-select" && clickedTrack && time) {
        const tick = parseWaveTick(cursor);
        if (tick === undefined || tick < BigInt(time.start) || tick >= BigInt(time.end)) return;
        const candidates = clickedTrack.events.filter(event => {
          const start = parseWaveTick(event.tick);
          const end = parseWaveTick(event.endTick);
          return event.nativeTransaction && start !== undefined &&
            (end === start ? tick === start : start <= tick && (end === undefined || tick < end));
        });
        if (!candidates.length) return;
        const picked = candidates.length === 1 ? candidates[0] :
          (await code.window.showQuickPick(candidates.map(event => ({
            label: event.nativeTransaction!.label + " · #" + event.nativeTransaction!.id,
            description: event.nativeTransaction!.stream,
            detail: String(event.tick) + " → " + (event.endTick ?? "Open"),
            event,
          })), { title: "Transactions at this time" }))?.event;
        if (!picked?.nativeTransaction || !tracks.has(clickedTrack.id) || !clickedTrack.events.includes(picked)) return;
        revealTrackRecord(picked);
        return;
      }
      if (action === "sync-range" || action === "sync-cursor") {
        if (action === "sync-range") syncRange = enabled === true;
        else syncCursor = enabled === true;
        followWave();
        return;
      }
      if ((action === "time-range" || action === "time-cursor") && clock && time) {
        const low = BigInt(clock.bounds.start);
        const high = BigInt(clock.bounds.end);
        const update = action === "time-range"
          ? { start: parseWaveTick(start), end: parseWaveTick(end) }
          : { cursor: parseWaveTick(cursor) };
        let change: Parameters<TransactionTimelineClock["apply"]>[0] | undefined;
        if ("cursor" in update && update.cursor !== undefined && update.cursor >= low && update.cursor <= high)
          change = { cursor: String(update.cursor) };
        if ("start" in update && update.start !== undefined && update.end !== undefined &&
            low <= update.start && update.start < update.end && update.end <= high)
          change = { start: String(update.start), end: String(update.end) };
        if (!change) {
          void panel.webview.postMessage({ type: "timelineTime", time, invalid: true });
          return;
        }
        updateTime({ ...time, ...change });
        try {
          if ("cursor" in change ? syncCursor : syncRange) await clock.apply(change);
        } catch (error) {
          followWave();
          report(error);
        }
        return;
      }
      if (action === "previous" && page > 0) {
        page--;
        await receiveSortedPage();
      } else if (action === "next" && (page + 1) * 200 < ids.length) {
        page++;
        await receiveSortedPage();
      } else if (action === "sort-scope") {
        globalSort = enabled === true;
        await sortRecording();
      } else if (action === "sort-column" && layout.columns.some(group => group.length === 1 && group[0] === id)) {
        sort = { column: id, descending: sort?.column === id && !sort.descending };
        await sortRecording();
      } else if (action === "show-columns" && Array.isArray(attributes)) {
        const wanted = new Set<string>(attributes.filter(name =>
          typeof name === "string" && attributeNames.has(name)).map(name => attributePrefix + name));
        const columns = layout.columns.map(group => group.filter(key =>
          !key.startsWith(attributePrefix) || wanted.delete(key))).filter(group => group.length);
        applyColumnLayout({ ...layout, columns: [...columns, ...[...wanted].map(key => [key])] });
      } else if (typeof action === "string" &&
        (action.startsWith("layout-") || action === "save-columns" || action === "load-columns" || action === "export-verdi-columns")) {
        await changeColumnLayout(action, index, packed, radix);
      } else if (action === "synchronize") {
        synchronize = enabled === true;
        if (!synchronize && outsideMessage.startsWith("Loading")) {
          request?.abort();
          outsideMessage = "";
          selected = undefined;
        }
      } else if (action === "mark") {
        markBoundaries = enabled === true;
        updateMarks();
      } else if (
        (action === "select" || action === "relations") &&
        (recordFor(id) || outside?.nativeTransaction?.id === id)
      ) {
        try {
          await verifyRecording();
        } catch (error) {
          report(error);
          return;
        }
        request?.abort();
        selected = id;
        if (recordFor(id)) {
          outside = undefined;
          outsideMessage = "";
        }
        updateMarks();
        if (synchronize) selectTransaction(selections, recording, id, origin);
        render();
        if (action === "relations")
          try {
            await openRelations(id);
          } catch (error) {
            report(error);
          }
        return;
      } else return;
      render();
    },
  );
  let wasVisible = panel.visible;
  const viewState = panel.onDidChangeViewState(() => {
    const visible = panel.visible;
    if (visible && !wasVisible) render();
    wasVisible = visible;
  });
  const settings = code.workspace.onDidChangeConfiguration(event => {
    if (!event.affectsConfiguration("waveWorkbench.transactionFullStreamNames", resource)) return;
    sessionFullStreamNames = undefined;
    if (panel.visible) render();
  });
  tabs?.open.add(tab);
  panel.onDidDispose(() => {
    trackFilterRequest?.abort();
    viewState.dispose();
    settings.dispose();
    tabs?.open.delete(tab);
    lifetime.abort();
    request?.abort();
    lookupRequest?.abort();
    clearTimeout(trackTimer);
    trackRequest?.abort();
    pageRequest?.abort();
    clearRecordingOrder();
    messages.dispose();
    sync.dispose();
    clockSubscription?.dispose();
    mark();
  });
  render();
  if (selected !== undefined) updateMarks();
  if (time) loadTrack({ start: time.start, end: time.end });
  return tab;
}
