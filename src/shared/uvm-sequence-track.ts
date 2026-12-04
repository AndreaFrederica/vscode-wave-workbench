// SPDX-License-Identifier: MPL-2.0

import { isFsdb, validTransactionId } from "./fsdb-reference";

export type UvmSequenceExecution = {
  id: string;
  name: string;
  startFs: string;
  endFs?: string;
};

export type UvmSequenceTrack = {
  recording: string;
  sha256: string;
  stream: string;
  executions: UvmSequenceExecution[];
};

const maximumExecutions = 10000;
const decimal = (value: unknown) => typeof value === "string" && /^\d{1,32}$/.test(value);
const text = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 4096;

export function readUvmSequenceTracks(value: unknown): UvmSequenceTrack[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error("Invalid UVM sequence tracks.");
  let count = 0;
  for (const track of value) {
    if (!text(track?.recording) || !isFsdb(track.recording) || track.recording.includes("\0") ||
        typeof track.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(track.sha256) ||
        !text(track.stream) || !Array.isArray(track.executions) || !track.executions.length)
      throw Error("Invalid UVM sequence track.");
    count += track.executions.length;
    if (count > maximumExecutions) throw Error("Waveform sequence tracks can hold up to 10000 executions.");
    for (const event of track.executions) {
      if ((!decimal(event?.id) && !validTransactionId(event?.id)) || !text(event.name) || !decimal(event.startFs) ||
          (event.endFs !== undefined && (!decimal(event.endFs) || BigInt(event.endFs) < BigInt(event.startFs))))
        throw Error("Invalid execution in a UVM sequence track.");
    }
  }
  return value;
}

export function uvmSequenceTrackKey(track: UvmSequenceTrack) {
  return JSON.stringify([track.recording, track.sha256, track.stream]);
}

export function mergeUvmSequenceTracks(current: UvmSequenceTrack[], incoming: UvmSequenceTrack[]) {
  const tracks = new Map(current.map(track => [uvmSequenceTrackKey(track), track]));
  for (const track of incoming) {
    const key = uvmSequenceTrackKey(track);
    const executions = new Map(tracks.get(key)?.executions.map(event => [event.id, event]));
    for (const event of track.executions) executions.set(event.id, event);
    tracks.set(key, { ...track, executions: [...executions.values()] });
  }
  return readUvmSequenceTracks([...tracks.values()]);
}
