// SPDX-License-Identifier: MPL-2.0

import type { Marker, SavedSignal, Signal } from "./protocol";
import { label } from "./signals";
import type { WaveTick } from "./wave-tick";

export type ManagedSignal = Signal & {
  browserFormat?: "ascii";
  managedPath?: string;
};

// Keep the path supplied by the MCP client when the native declaration
// adds a bus width to the name used for display.
export function managedSignalPath(
  row: SavedSignal & Pick<ManagedSignal, "managedPath">,
) {
  return (
    row.managedPath ??
    [row.scope, label({ ...row, displayName: undefined })]
      .filter(Boolean)
      .join(".")
  );
}

export interface ManagedWavePatch {
  owner: string;
  rows?: ManagedSignal[];
  markers?: Marker[];
  previousMarkers?: Marker[];
  cursor?: WaveTick;
  window?: { start: WaveTick; end: WaveTick };
}

export function managedWaveRows(chosen: Signal[], patch: ManagedWavePatch) {
  if (patch.rows === undefined) return chosen;
  const prefix = patch.owner + ":";
  const managed = (row: Signal) => row.rowId?.startsWith(prefix);
  const insert = chosen.findIndex(managed);
  const retain = chosen.filter((row) => !managed(row));
  retain.splice(insert < 0 ? retain.length : insert, 0, ...patch.rows);
  return retain;
}

export function managedWaveMarkers(markers: Marker[], patch: ManagedWavePatch) {
  if (patch.markers === undefined)
    return { markers, applied: [] as Marker[], omitted: 0 };
  const previous = new Map(
    patch.previousMarkers?.map((marker) => [marker.name, marker]),
  );
  const retain = markers.filter((marker) => {
    const prior = previous.get(marker.name);
    return (
      !prior ||
      String(prior.time) !== String(marker.time) ||
      prior.color !== marker.color
    );
  });
  const names = new Set(retain.map((marker) => marker.name));
  names.add("B");
  const applied: Marker[] = [];
  for (const marker of patch.markers) {
    if (retain.length + applied.length >= 2000) break;
    let name = marker.name;
    for (let index = 2; names.has(name); index++) {
      const suffix = ` (${index})`;
      name = marker.name.slice(0, 120 - suffix.length).trimEnd() + suffix;
    }
    names.add(name);
    applied.push({ ...marker, name });
  }
  return {
    markers: [...retain, ...applied],
    applied,
    omitted: patch.markers.length - applied.length,
  };
}
