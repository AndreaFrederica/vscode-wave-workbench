// SPDX-License-Identifier: MPL-2.0

import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { assertFsdbRecordingIdentity, inspectFsdbRecording } from "./fsdb-recording";
import { waveformHash } from "./rtl-execution";
import { femtosecondsPerTick } from "./wave-time";
import { readVerificationEvents, type VerificationEvent } from "./verification-events";
import type { UvmSequenceThreadEvent } from "./verification-uvm-history";

const format = "wave-workbench-uvm-sequence-threads";
const pathname = (fsdb: string) => fsdb + ".uvm-threads.json";

export async function saveUvmSequenceThreads(fsdb: string, events: readonly UvmSequenceThreadEvent[], dropped: number) {
  const sha256 = await waveformHash(fsdb);
  const path = pathname(fsdb);
  const temporary = path + ".tmp";
  await writeFile(temporary, JSON.stringify({ format, version: 1, sha256, dropped, events }) + "\n", { flag: "wx" });
  try {
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}

function isThreadEvent(row: unknown): row is UvmSequenceThreadEvent {
  if (!row || typeof row !== "object") return false;
  const event = row as UvmSequenceThreadEvent;
  return ["start", "body", "end"].includes(event.phase) && typeof event.tick === "string" &&
    /^\d{1,30}$/.test(event.tick) && typeof event.scale === "string" &&
    /^[1-9]\d{0,5}(?:fs|ps|ns|us|ms|s)$/.test(event.scale) && Number.isSafeInteger(event.thread) &&
    event.thread > 0 && typeof event.object === "string" && /^\d{1,30}$/.test(event.object) &&
    typeof event.name === "string" && event.name.length <= 4096 && event.pass === 1;
}

export async function readUvmSequenceThreads(fsdb: string) {
  const path = pathname(fsdb);
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return;
  if (!info.isFile() || info.size > 24 * 1024 * 1024) throw Error("Invalid UVM sequence thread file size.");
  const data = JSON.parse(await readFile(path, "utf8"));
  if (data?.format !== format || data.version !== 1 || !/^[a-f0-9]{64}$/.test(data.sha256) ||
      !Array.isArray(data.events) || data.events.length > 4096 || !data.events.every(isThreadEvent) ||
      !Number.isSafeInteger(data.dropped) || data.dropped < 0)
    throw Error("Invalid UVM sequence thread file.");
  if (data.sha256 !== await waveformHash(fsdb)) throw Error("The UVM sequence thread file has a different FSDB fingerprint.");
  return { events: data.events as UvmSequenceThreadEvent[], dropped: data.dropped as number };
}

const executionKey = (object: string, name: string, start: bigint, end: bigint) =>
  JSON.stringify([object, name, String(start), String(end)]);

function recordedExecutionKey(record: VerificationEvent) {
  const time = record.nativeTime;
  const sequence = record.uvmSequence;
  if (sequence?.kind !== "sequence" || time?.end === undefined || !record.message || !record.nativeTransaction) return;
  const unit = BigInt(time.scaleFs);
  return executionKey(sequence.runtimeId, record.message, BigInt(time.start) * unit, BigInt(time.end) * unit);
}

export function matchUvmSequenceThreads(
  records: readonly VerificationEvent[], events: readonly UvmSequenceThreadEvent[],
) {
  const pending = new Map<string, { start: UvmSequenceThreadEvent; body?: UvmSequenceThreadEvent } | undefined>();
  const completed = new Map<string, UvmSequenceThreadEvent[] | undefined>();
  const physicalTick = (event: UvmSequenceThreadEvent) =>
    BigInt(event.tick) * femtosecondsPerTick(event.scale);
  for (const event of events) {
    if (event.phase === "start") {
      pending.set(event.object, pending.has(event.object) ? undefined : { start: event });
      continue;
    }
    const current = pending.get(event.object);
    if (event.phase === "body") {
      if (current?.body) pending.set(event.object, undefined);
      else if (current) current.body = event;
      continue;
    }
    pending.delete(event.object);
    if (!current?.body) continue;
    const { start, body } = current;
    const endTime = physicalTick(event);
    const startTime = physicalTick(start);
    if (start.pass !== event.pass || body.pass !== event.pass || start.thread !== event.thread ||
        start.name !== body.name || start.name !== event.name ||
        startTime > physicalTick(body) || physicalTick(body) > endTime) continue;
    const id = executionKey(event.object, start.name, startTime, endTime);
    completed.set(id, completed.has(id) ? undefined : [start, body, event]);
  }
  const matches = new Map<string, VerificationEvent[]>();
  for (const record of records) {
    const id = recordedExecutionKey(record);
    if (id === undefined) continue;
    const rows = matches.get(id) ?? [];
    rows.push(record);
    matches.set(id, rows);
  }
  const bound = new Map<VerificationEvent, UvmSequenceThreadEvent[]>();
  for (const [id, rows] of matches) {
    const execution = completed.get(id);
    if (rows.length === 1 && execution) bound.set(rows[0], execution);
  }
  return bound;
}

type Recording = Awaited<ReturnType<typeof readVerificationEvents>>;
type Backend = NonNullable<Parameters<typeof readVerificationEvents>[1]["backend"]>;
export type UvmSequenceThreadMatches = ReturnType<typeof matchUvmSequenceThreads>;

export function uvmSequenceSegment(recording: Recording, event: VerificationEvent) {
  return event.nativeTransaction?.segment?.path ??
    ("transactionSource" in recording ? recording.transactionSource : undefined);
}

export async function matchRecordedUvmSequenceThreads(recording: Recording, operation: AbortSignal) {
  const matches: UvmSequenceThreadMatches = new Map();
  const notes: string[] = [];
  if (recording.truncated || recording.invalid || !recording.coverage?.finalized) return { matches, notes };
  const identity = "recordingIdentity" in recording.coverage ? recording.coverage.recordingIdentity : undefined;
  const groups = new Map<string, { path: string; label: string; events: VerificationEvent[] }>();
  for (const event of recording.events) {
    if (event.uvmSequence?.kind !== "sequence") continue;
    const segment = event.nativeTransaction?.segment;
    const path = uvmSequenceSegment(recording, event) ?? recording.filename;
    const key = JSON.stringify([segment?.index, path]);
    let group = groups.get(key);
    if (!group) {
      group = { path, label: segment ? `Segment ${segment.index} (${basename(path)})` : basename(path), events: [] };
      groups.set(key, group);
    }
    group.events.push(event);
  }
  for (const { path, label, events } of groups.values()) {
    operation.throwIfAborted();
    try {
      const history = await readUvmSequenceThreads(path);
      if (!history) continue;
      for (const [row, execution] of matchUvmSequenceThreads(events, history.events)) matches.set(row, execution);
      if (history.dropped) notes.push(`${label} · ${history.dropped} earlier thread events dropped`);
    } catch (error) {
      notes.push(label + " · " + (error instanceof Error ? error.message : String(error)));
    }
  }
  operation.throwIfAborted();
  await assertFsdbRecordingIdentity(recording.filename, identity);
  return { matches, notes };
}

export async function readRecordedUvmSequenceExecution(
  recording: Recording, selected: VerificationEvent, backend: Backend, operation: AbortSignal,
) {
  operation.throwIfAborted();
  const time = selected.nativeTime;
  const transaction = selected.nativeTransaction;
  const key = recordedExecutionKey(selected);
  if (key === undefined || !time || !transaction ||
      recording.truncated || recording.invalid || !recording.coverage?.finalized) return {};
  const path = uvmSequenceSegment(recording, selected) ?? recording.filename;
  const identity = "recordingIdentity" in recording.coverage ? recording.coverage.recordingIdentity : undefined;
  const sourceIdentity = (await inspectFsdbRecording(path))?.identity;
  const history = await readUvmSequenceThreads(path);
  if (!history) return {};
  // An ID lookup alone cannot prove that the same object and interval identify only one execution.
  const next = BigInt(time.start) + 1n;
  const peers = await readVerificationEvents(path, {
    backend, kind: "transaction", recordingIdentity: sourceIdentity,
    scale: `${time.scaleFs}fs`,
    transactionQuery: next < 2n ** 64n ? { start: time.start, end: String(next) } : {},
  }, operation);
  await assertFsdbRecordingIdentity(recording.filename, identity);
  if (peers.truncated || peers.invalid || !peers.coverage?.finalized)
    return { note: "Incomplete recording coverage for the sequence thread." };
  const nativeId = transaction.segment?.nativeId ?? transaction.id;
  const candidate = peers.events.find(row => row.nativeTransaction?.id === nativeId && recordedExecutionKey(row) === key);
  return {
    execution: candidate && matchUvmSequenceThreads(peers.events, history.events).get(candidate),
    note: history.dropped ? `${history.dropped} earlier thread events dropped` : undefined,
  };
}
