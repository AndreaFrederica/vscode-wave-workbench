// SPDX-License-Identifier: MPL-2.0

import { parseWaveTick } from "./shared/wave-tick";
import { isFsdb, validTransactionId } from "./shared/fsdb-reference";

export type TransactionScope = { stream?: string; start?: string; end?: string };

export type VirtualStreamDefinition = {
  name: string;
  recording?: string;
  expressions: string[];
  selectedResults?: { ids: string[]; sha256: string; partial?: boolean };
  scope?: TransactionScope;
  streams?: string[];
};

export function readVirtualStreams(input: unknown): VirtualStreamDefinition[] | undefined {
  if (input === undefined) return;
  if (!Array.isArray(input)) throw Error("Invalid FSDB virtual stream list.");
  const names = new Set<string>();
  return input.map(entry => {
    const scope = entry?.scope;
    const hasWindow = scope?.start !== undefined || scope?.end !== undefined;
    const start = parseWaveTick(scope?.start);
    const end = parseWaveTick(scope?.end);
    const streams = entry?.streams;
    const selected = entry?.selectedResults;
    if (typeof entry?.name !== "string" || !entry.name.trim() || entry.name.trim() !== entry.name ||
        entry.name.length > 120 || names.has(entry.name) ||
        (entry.recording !== undefined && (typeof entry.recording !== "string" || !isFsdb(entry.recording))) ||
        !Array.isArray(entry.expressions) || (!entry.expressions.length && selected === undefined) ||
        entry.expressions.some((text: unknown) => typeof text !== "string" || !text.trim() || text.length > 4096) ||
        (selected !== undefined && (!selected || typeof selected.sha256 !== "string" ||
          !/^[0-9a-f]{64}$/.test(selected.sha256) ||
          (selected.partial !== undefined && typeof selected.partial !== "boolean") ||
          !Array.isArray(selected.ids) || !selected.ids.length ||
          selected.ids.some((id: unknown) => !validTransactionId(id)) ||
          new Set(selected.ids).size !== selected.ids.length)) ||
        (scope !== undefined && (!scope || typeof scope !== "object" || Array.isArray(scope) ||
          (scope.stream !== undefined && (typeof scope.stream !== "string" || !scope.stream)) ||
          (hasWindow && (typeof scope.start !== "string" || typeof scope.end !== "string" ||
            start === undefined || end === undefined || start >= end)))) ||
        (streams !== undefined && (scope !== undefined || !Array.isArray(streams) || !streams.length ||
          streams.some((stream: unknown) => typeof stream !== "string" || !stream) ||
          streams.length !== new Set(streams).size)))
      throw Error("Invalid FSDB virtual stream definition.");
    names.add(entry.name);
    return {
      name: entry.name,
      ...(entry.recording !== undefined && { recording: entry.recording }),
      expressions: entry.expressions,
      ...(selected !== undefined && { selectedResults: selected }),
      ...(scope !== undefined && { scope: { stream: scope.stream, start: scope.start, end: scope.end } }),
      ...(streams !== undefined && { streams }),
    };
  });
}

export function mapVirtualStreamPaths(definitions: VirtualStreamDefinition[] | undefined, map: (file: string) => string) {
  return definitions?.map(definition => definition.recording ?
    { ...definition, recording: map(definition.recording) } : definition);
}

export type TransactionHierarchyMode = "hierarchy" | "hierarchy-messages" | "verdi-hierarchy" | "verdi-hierarchy-messages";
export type TransactionRowMode = "messages" | TransactionHierarchyMode;
export const isVerdiHierarchyMode = (mode: unknown): mode is "verdi-hierarchy" | "verdi-hierarchy-messages" =>
  mode === "verdi-hierarchy" || mode === "verdi-hierarchy-messages";
export const isHierarchyRowMode = (mode: unknown): mode is TransactionHierarchyMode =>
  mode === "hierarchy" || mode === "hierarchy-messages" || isVerdiHierarchyMode(mode);
export const separatesTransactionMessages = (mode?: TransactionRowMode) =>
  mode === "messages" || mode === "hierarchy-messages" || mode === "verdi-hierarchy-messages";
export type TransactionTrackRef = ["native" | "virtual", string, number?, TransactionRowMode?];
export type TransactionOverviewMode = "transaction-start" | "interval-occupancy";
export type TransactionTrackColor = { expression: string; color: string; name?: string; enabled?: boolean };
export type TransactionTrackConditions = {
  track?: TransactionTrackRef;
  filter?: string;
  colors?: TransactionTrackColor[];
};
export type TransactionTrackText = {
  names: boolean;
  detail: boolean;
  limit: number;
  useStreamFields?: true;
  streams: { stream: ["native" | "virtual", string]; fields: string[] }[];
};
export type VerdiTransactionRows = {
  stream: string;
  mode: "verdi-hierarchy" | "verdi-hierarchy-messages";
  waveformSha256: string;
  rows: string[][];
};
export type TransactionTrackLayout = {
  recording?: string;
  tracks: TransactionTrackRef[];
  overviewMode?: TransactionOverviewMode;
  conditions?: TransactionTrackConditions[];
  collapsed?: TransactionTrackRef[];
  text?: TransactionTrackText;
  verdiRows?: VerdiTransactionRows[];
};

export function readTrackLayouts(
  input: unknown,
  resolveRecording: (file: string) => string,
): TransactionTrackLayout[] | undefined {
  if (input === undefined) return;
  if (!Array.isArray(input)) throw Error("Invalid FSDB transaction track layouts.");
  const recordings = new Set<string | undefined>();
  return input.map(layout => {
    if (!layout || (layout.recording !== undefined &&
        (typeof layout.recording !== "string" || !isFsdb(layout.recording))) ||
        !Array.isArray(layout.tracks) ||
        (layout.conditions !== undefined && !Array.isArray(layout.conditions)) ||
        (layout.collapsed !== undefined && !Array.isArray(layout.collapsed)) ||
        (layout.verdiRows !== undefined && !Array.isArray(layout.verdiRows)) ||
        (layout.overviewMode !== undefined && layout.overviewMode !== "transaction-start" && layout.overviewMode !== "interval-occupancy") ||
        (!layout.tracks.length && !layout.conditions?.length && layout.text === undefined))
      throw Error("Invalid FSDB transaction track layout.");
    const recording = layout.recording === undefined ? undefined : resolveRecording(layout.recording);
    if (recordings.has(recording)) throw Error("Duplicate FSDB transaction track layout.");
    recordings.add(recording);
    const keys = new Set<string>();
    const tracks = layout.tracks.map((track: unknown): TransactionTrackRef => {
      if (!Array.isArray(track) || track.length < 2 || track.length > 4 ||
          (track[0] !== "native" && track[0] !== "virtual") ||
          typeof track[1] !== "string" || !track[1].trim() ||
          (track.length >= 3 && (!Number.isSafeInteger(track[2]) || track[2] < 0)) ||
          (track.length === 4 && track[3] !== "messages" && !(isHierarchyRowMode(track[3]) && track[0] === "native")))
        throw Error("Invalid FSDB transaction track.");
      const key = JSON.stringify(track);
      if (keys.has(key)) throw Error("Duplicate FSDB transaction track.");
      keys.add(key);
      if (track.length === 4) return [track[0], track[1], track[2], track[3]];
      return track.length === 3 ? [track[0], track[1], track[2]] : [track[0], track[1]];
    });
    const seen = new Set<string>();
    const conditions = layout.conditions?.map((entry: unknown): TransactionTrackConditions => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw Error("Invalid FSDB transaction track conditions.");
      const { track, filter, colors } = entry as Record<string, unknown>;
      const key = JSON.stringify(track) ?? "";
      const ref = tracks.find(item => JSON.stringify(item) === key);
      const expressionValid = (value: unknown): value is string =>
        typeof value === "string" && !!value.trim() && value.length <= 4096;
      if ((track !== undefined && !ref) || seen.has(key) ||
          (filter !== undefined && !expressionValid(filter)) ||
          (colors !== undefined && (!Array.isArray(colors) || !colors.length)) ||
          (filter === undefined && colors === undefined))
        throw Error("Invalid FSDB transaction track conditions.");
      const rules = (colors as unknown[] | undefined)?.map((rule): TransactionTrackColor => {
        if (!rule || typeof rule !== "object" || Array.isArray(rule))
          throw Error("Invalid FSDB transaction color rule.");
        const { expression, color, name, enabled } = rule as Record<string, unknown>;
        if (!expressionValid(expression) || typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color) ||
            (name !== undefined && (typeof name !== "string" || !name.trim() || name.includes("\0"))) ||
            (enabled !== undefined && typeof enabled !== "boolean"))
          throw Error("Invalid FSDB transaction color rule.");
        return { expression, color, ...(typeof name === "string" && { name }), ...(enabled === false && { enabled }) };
      });
      seen.add(key);
      return { track: ref, filter: filter as string | undefined, colors: rules };
    });
    const collapsedKeys = new Set<string>();
    const collapsed = layout.collapsed?.map((entry: unknown): TransactionTrackRef => {
      const key = JSON.stringify(entry);
      const track = tracks.find(item => item[2] === undefined && JSON.stringify(item) === key);
      if (!track || collapsedKeys.has(key)) throw Error("Invalid collapsed FSDB transaction stream.");
      collapsedKeys.add(key);
      return track;
    });
    const streamKeys = new Set(tracks.map(([kind, name]) => JSON.stringify([kind, name])));
    const textKeys = new Set<string>();
    let text: TransactionTrackText | undefined;
    if (layout.text !== undefined) {
      const value = layout.text as TransactionTrackText;
      if (!value || typeof value.names !== "boolean" || typeof value.detail !== "boolean" ||
          !Number.isSafeInteger(value.limit) || value.limit < 0 || !Array.isArray(value.streams) ||
          (value.useStreamFields !== undefined && value.useStreamFields !== true))
        throw Error("Invalid FSDB transaction track text.");
      const streams = value.streams.map(entry => {
        const key = JSON.stringify(entry?.stream);
        if (!streamKeys.has(key) || textKeys.has(key) ||
            !Array.isArray(entry.fields) || !entry.fields.length ||
            entry.fields.some(field => typeof field !== "string" || !field || field.includes("\0")) ||
            new Set(entry.fields).size !== entry.fields.length)
          throw Error("Invalid FSDB transaction track text fields.");
        textKeys.add(key);
        return { stream: entry.stream, fields: entry.fields };
      });
      text = { names: value.names, detail: value.detail, limit: value.limit, streams,
        ...(value.useStreamFields && { useStreamFields: true }) };
    }
    const nativeKeys = new Set<string>();
    const verdiRows: VerdiTransactionRows[] | undefined = layout.verdiRows?.map((entry: VerdiTransactionRows) => {
      if (!entry || typeof entry.stream !== "string" || !isVerdiHierarchyMode(entry.mode) ||
          typeof entry.waveformSha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.waveformSha256) ||
          !Array.isArray(entry.rows) || !entry.rows.length ||
          !entry.rows.every(row => Array.isArray(row) && row.length &&
            row.every(id => typeof id === "string" && /^-?\d{1,19}$/.test(id))))
        throw Error("Invalid Verdi transaction row layout.");
      const key = JSON.stringify([entry.stream, entry.mode]);
      const ids = entry.rows.flat();
      if (nativeKeys.has(key) || ids.length !== new Set(ids).size ||
          !tracks.some(ref => ref[0] === "native" && ref[1] === entry.stream && ref[3] === entry.mode))
        throw Error("Invalid Verdi transaction row membership.");
      nativeKeys.add(key);
      return { stream: entry.stream, mode: entry.mode, waveformSha256: entry.waveformSha256, rows: entry.rows };
    });
    return { recording, tracks, ...(layout.overviewMode && { overviewMode: layout.overviewMode }), ...(conditions?.length && { conditions }), ...(collapsed?.length && { collapsed }),
      ...(text && { text }), ...(verdiRows?.length && { verdiRows }) };
  });
}
