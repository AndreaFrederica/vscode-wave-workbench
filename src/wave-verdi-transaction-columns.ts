// SPDX-License-Identifier: MPL-2.0

import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export const verdiTransactionColumns = [
  "$stream", "$time", "$tag", "$Relationship", "$label", "$beginTime", "$endTime", "$type",
] as const;

type VerdiTransactionColumn = { name: string; visible: boolean; id?: string; pack?: string };

export function readVerdiTransactionColumns(text: string) {
  const entries: VerdiTransactionColumn[] = [];
  const names = new Set<string>();
  let recording: string | undefined;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    if (line.startsWith("-file ") && recording === undefined) {
      recording = line.slice(6).trim();
      continue;
    }
    const column = /^-name\s+([^\s]+)\s+(?:-id\s+(\d+)\s+)?-(visible|invisible)(?:\s+-packIdx\s+([1-9]\d*))?$/.exec(line);
    if (!column)
      throw Error("Unsupported Verdi transaction column entry: " + line);
    const [, name, id, visibility, pack] = column;
    if (names.has(name)) throw Error("Duplicate Verdi transaction column: " + name);
    names.add(name);
    entries.push({ name, visible: visibility === "visible", id, pack });
  }
  if (!recording || !entries.length) throw Error("Select a Verdi transaction column layout (.flt).");
  return { recording, entries };
}

export async function verdiColumnIds(
  layout: ReturnType<typeof readVerdiTransactionColumns>,
  layoutFile: string,
  recordingFile: string,
): Promise<Map<string, string>> {
  const [source, current] = await Promise.all([
    stat(resolve(dirname(layoutFile), layout.recording), { bigint: true }).catch(() => undefined),
    stat(recordingFile, { bigint: true }).catch(() => undefined),
  ]);
  if (!source || !current || source.dev !== current.dev || source.ino !== current.ino ||
      source.mtimeNs !== current.mtimeNs || source.size !== current.size) return new Map();
  return new Map(layout.entries.flatMap(({ name, id }) => id === undefined ? [] : [[name, id]]));
}

export function visibleVerdiColumnGroups(entries: VerdiTransactionColumn[]) {
  const columns: string[][] = [];
  const packed = new Map<string, string[]>();
  for (const entry of entries) {
    if (!entry.visible) continue;
    const group = entry.pack === undefined ? undefined : packed.get(entry.pack);
    if (group) group.push(entry.name);
    else {
      const column = [entry.name];
      columns.push(column);
      if (entry.pack !== undefined) packed.set(entry.pack, column);
    }
  }
  return columns;
}

export function writeVerdiTransactionColumns(
  recording: string,
  order: string[],
  visible: ReadonlySet<string>,
  ids: ReadonlyMap<string, string>,
  groups: string[][] = [],
) {
  if (!recording.trim() || /[\r\n\0]/.test(recording))
    throw Error("The recording path cannot be written to a Verdi column layout.");
  const standard = new Set<string>(verdiTransactionColumns);
  const names = new Set([...order, ...verdiTransactionColumns, ...visible]);
  const packs = new Map(groups.filter(group => group.length > 1)
    .flatMap((group, index) => group.map(name => [name, index + 1] as const)));
  const entries = [...names].map(name => {
    if (!name || /[\s\0]/.test(name))
      throw Error("The column name cannot be written to a Verdi layout: " + name);
    const id = ids.get(name);
    if (!standard.has(name) && (!id || !/^\d+$/.test(id)))
      throw Error("Restore a Verdi column layout for this recording to obtain the attribute ID for " + name + ".");
    const pack = packs.get(name);
    return "-name " + name + (id ? " -id " + id : "") +
      (visible.has(name) ? " -visible" : " -invisible") + (pack ? " -packIdx " + pack : "");
  });
  return ["; Verdi transaction column layout", "-file " + recording, "", ...entries, ""].join("\n");
}
