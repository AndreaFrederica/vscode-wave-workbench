// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { uvmFactoryCreationMethods, type UvmFactoryCreationEvent, type UvmLiveFactoryHistory } from "./verification-uvm-history";
import { femtosecondsPerTick } from "./wave-time";
import { mapRegressionSource } from "./regression-source-changes";
import { waveformHash } from "./rtl-execution";

const format = "wave-workbench-uvm-factory-creations";
const maxBytes = 64 * 1024 * 1024;
const digits = (value: unknown): value is string => typeof value === "string" && /^\d{1,40}$/.test(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length <= 16384 && !/[\r\n\0]/.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isEvent(value: unknown): value is UvmFactoryCreationEvent {
  if (!value || typeof value !== "object") return false;
  const row = value as UvmFactoryCreationEvent;
  return digits(row.tick) && digits(row.id) && typeof row.scale === "string" &&
    /^[1-9]\d{0,5}(?:fs|ps|ns|us|ms|s)$/.test(row.scale) &&
    typeof row.method === "string" && Object.hasOwn(uvmFactoryCreationMethods, row.method) &&
    text(row.instancePath) && text(row.type) && !!row.type && count(row.pass) && row.pass > 0 &&
    !!row.source && text(row.source.file) && isAbsolute(row.source.file) && count(row.source.line) && row.source.line > 0;
}

export async function saveUvmFactoryCreations(filename: string, history: UvmLiveFactoryHistory) {
  const { enabled, events, missed, dropped } = history;
  const sources: [string, string | null][] = [];
  for (const source of new Set(events.map(row => row.source.file)))
    sources.push([source, await waveformHash(source).catch(() => null)]);
  const data = JSON.stringify({ format, version: 2, recordingAtExport: enabled, events, missed, dropped, sources }) + "\n";
  if (Buffer.byteLength(data) > maxBytes) throw Error("The UVM factory history exceeds 64 MiB.");
  const temporary = filename + "." + randomUUID() + ".tmp";
  await writeFile(temporary, data, { mode: 0o600, flag: "wx" });
  try {
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
  return filename;
}

export async function readUvmFactoryCreations(filename: string, operation: AbortSignal) {
  operation.throwIfAborted();
  const file = await open(filename, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes) throw Error("Invalid UVM factory history file size.");
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      operation.throwIfAborted();
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const updated = await file.stat();
    if (length !== info.size || updated.size !== info.size || updated.mtimeMs !== info.mtimeMs)
      throw Error("The UVM factory history changed while opening it.");
    operation.throwIfAborted();
    const data = JSON.parse(bytes.toString("utf8", 0, length));
    if (data?.format !== format || (data.version !== 1 && data.version !== 2) || typeof data.recordingAtExport !== "boolean" ||
        !Array.isArray(data.events) || data.events.length > 4096 || !data.events.every(isEvent) ||
        !count(data.missed) || !count(data.dropped))
      throw Error("Invalid UVM factory creation history.");
    const events = data.events as UvmFactoryCreationEvent[];
    const knownSources = new Set(events.map(row => row.source.file));
    const sources = new Map<string, string | null>();
    if (data.version === 2) {
      if (!Array.isArray(data.sources) || data.sources.length !== knownSources.size)
        throw Error("Invalid UVM factory source fingerprints.");
      for (const entry of data.sources) {
        if (!Array.isArray(entry) || entry.length !== 2 || !knownSources.has(entry[0]) || sources.has(entry[0]) ||
            (entry[1] !== null && (typeof entry[1] !== "string" || !/^[a-f0-9]{64}$/.test(entry[1]))))
          throw Error("Invalid UVM factory source fingerprints.");
        sources.set(entry[0], entry[1]);
      }
    }
    return { events, missed: data.missed as number, dropped: data.dropped as number,
      recordingAtExport: data.recordingAtExport as boolean, sources };
  } finally {
    await file.close();
  }
}

export function uvmFactorySourceMappings(value: unknown, workspace: string) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Provide sourcePathMappings as an object of recorded paths and local paths.");
  const mappings = new Map<string, string>();
  for (const [original, local] of Object.entries(value)) {
    if (!text(original) || !isAbsolute(original) || !text(local) || !local.trim())
      throw Error("Map absolute recorded source paths to valid local paths.");
    const prefix = resolve(original);
    if (mappings.has(prefix)) throw Error("A recorded source path is mapped twice.");
    mappings.set(prefix, resolve(workspace, local));
  }
  return Object.fromEntries(mappings);
}

export async function resolveUvmFactorySource(
  source: string, sha256: string | null | undefined, mappings: Record<string, string>, operation: AbortSignal,
) {
  operation.throwIfAborted();
  const file = mapRegressionSource(source, mappings);
  if (!sha256) return { file, status: file === source ? "unverified" : "missingFingerprint" } as const;
  const localHash = await waveformHash(file).catch(() => undefined);
  operation.throwIfAborted();
  return { file, status: localHash === undefined ? "unavailable" : localHash === sha256 ? "verified" : "changed" } as const;
}

export async function uvmFactoryHistoryTool(workspace: string, args: Record<string, unknown>, operation: AbortSignal) {
  const { path, instancePath, type, pass, startFs, endFs } = args;
  if (!text(path) || !path || (instancePath !== undefined && !text(instancePath)) ||
      (type !== undefined && !text(type)) || (pass !== undefined && (!count(pass) || pass === 0)) ||
      (startFs !== undefined && !digits(startFs)) || (endFs !== undefined && !digits(endFs)))
    throw Error("Provide a UVM factory history path and valid creation filters.");
  const start = digits(startFs) ? BigInt(startFs) : undefined;
  const end = digits(endFs) ? BigInt(endFs) : undefined;
  if (start !== undefined && end !== undefined && start > end) throw Error("The history time window is reversed.");
  const filename = resolve(workspace, path);
  const { sources, ...history } = await readUvmFactoryCreations(filename, operation);
  const events = history.events.filter(row => {
    if ((instancePath !== undefined && row.instancePath !== instancePath) ||
        (type !== undefined && row.type !== type) || (pass !== undefined && row.pass !== pass)) return false;
    const physical = BigInt(row.tick) * femtosecondsPerTick(row.scale);
    return (start === undefined || physical >= start) && (end === undefined || physical <= end);
  });
  const mappings = uvmFactorySourceMappings(args.sourcePathMappings, workspace);
  const files = new Map<string, Awaited<ReturnType<typeof resolveUvmFactorySource>>>();
  for (const file of new Set(events.map(row => row.source.file)))
    files.set(file, await resolveUvmFactorySource(file, sources.get(file), mappings, operation));
  return { filename, ...history, total: history.events.length, events,
    sourceLocations: [...files].map(([recordedFile, local]) => ({ recordedFile, ...local })) };
}
