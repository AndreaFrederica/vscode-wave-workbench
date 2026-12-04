// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { uvmFactoryCreationMethods, type UvmFactoryCreationEvent, type UvmFactorySourceLocation, type UvmLiveFactoryHistory } from "./verification-uvm-history";
import { femtosecondsPerTick } from "./wave-time";
import { mapRegressionSource } from "./regression-source-changes";
import { waveformHash } from "./rtl-execution";

const format = "wave-workbench-uvm-factory-creations";
const maxBytes = 64 * 1024 * 1024;
const digits = (value: unknown): value is string => typeof value === "string" && /^\d{1,40}$/.test(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length <= 16384 && !/[\r\n\0]/.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
type WaveformBinding = { path: string; sha256: string };

function isSource(location: UvmFactorySourceLocation | undefined) {
  return !!location && text(location.file) && isAbsolute(location.file) && count(location.line) && location.line > 0;
}

function factorySourceFiles(events: readonly UvmFactoryCreationEvent[]) {
  return new Set(events.flatMap(row => row.callSite ? [row.source.file, row.callSite.file] : [row.source.file]));
}

function isEvent(value: unknown): value is UvmFactoryCreationEvent {
  if (!value || typeof value !== "object") return false;
  const row = value as UvmFactoryCreationEvent;
  const result = row.outcome === "null"
    ? row.type === undefined && row.id === undefined &&
      (row.requestedType === undefined || text(row.requestedType)) &&
      (row.resolvedType === undefined || text(row.resolvedType))
    : (row.outcome === undefined || row.outcome === "created") && digits(row.id) && text(row.type) && !!row.type;
  return result && digits(row.tick) && typeof row.scale === "string" &&
    /^[1-9]\d{0,5}(?:fs|ps|ns|us|ms|s)$/.test(row.scale) &&
    typeof row.method === "string" && Object.hasOwn(uvmFactoryCreationMethods, row.method) &&
    text(row.instancePath) && count(row.pass) && row.pass > 0 &&
    (row.factory === undefined || text(row.factory)) &&
    isSource(row.source) && (row.callSite === undefined || isSource(row.callSite));
}

export async function saveUvmFactoryCreations(filename: string, history: UvmLiveFactoryHistory,
  recordings?: ReadonlyMap<number, string>, compiled?: ReadonlyMap<string, string>) {
  const { enabled, events, missed, dropped } = history;
  const sources: [string, string | null][] = [];
  const compiledSources: string[] = [];
  for (const source of factorySourceFiles(events)) {
    const digest = compiled?.get(source);
    if (digest) compiledSources.push(source);
    sources.push([source, digest ?? await waveformHash(source).catch(() => null)]);
  }
  const waveforms: [number, WaveformBinding][] = [];
  for (const [pass, fsdb] of recordings ?? []) {
    if (dirname(resolve(fsdb)) !== dirname(resolve(filename)))
      throw Error("Save the UVM factory history beside its FSDB.");
    waveforms.push([pass, { path: basename(fsdb), sha256: await waveformHash(fsdb) }]);
  }
  const data = JSON.stringify({ format, version: waveforms.length ? 3 : 2, recordingAtExport: enabled,
    events, missed, dropped, sources, ...(compiledSources.length && { compiledSources }),
    ...(waveforms.length && { waveforms }) }) + "\n";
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
    if (data?.format !== format || ![1, 2, 3].includes(data.version) || typeof data.recordingAtExport !== "boolean" ||
        !Array.isArray(data.events) || data.events.length > 4096 || !data.events.every(isEvent) ||
        !count(data.missed) || !count(data.dropped))
      throw Error("Invalid UVM factory creation history.");
    const events = data.events as UvmFactoryCreationEvent[];
    const knownSources = factorySourceFiles(events);
    const sources = new Map<string, string | null>();
    if (data.version >= 2) {
      if (!Array.isArray(data.sources) || data.sources.length !== knownSources.size)
        throw Error("Invalid UVM factory source fingerprints.");
      for (const entry of data.sources) {
        if (!Array.isArray(entry) || entry.length !== 2 || !knownSources.has(entry[0]) || sources.has(entry[0]) ||
            (entry[1] !== null && (typeof entry[1] !== "string" || !/^[a-f0-9]{64}$/.test(entry[1]))))
          throw Error("Invalid UVM factory source fingerprints.");
        sources.set(entry[0], entry[1]);
      }
    }
    const compiledSources = new Set<string>();
    if (data.compiledSources !== undefined) {
      if (!Array.isArray(data.compiledSources) || data.compiledSources.length > sources.size)
        throw Error("Invalid UVM factory compiled source list.");
      for (const file of data.compiledSources) {
        if (!text(file) || !sources.get(file) || compiledSources.has(file))
          throw Error("Invalid UVM factory compiled source.");
        compiledSources.add(file);
      }
    }
    const readBinding = (binding: WaveformBinding): WaveformBinding => {
      if (!binding || !text(binding.path) || !/^[^/\\:]+\.fsdb$/i.test(binding.path) ||
          typeof binding.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(binding.sha256))
        throw Error("Invalid UVM factory waveform binding.");
      return { path: resolve(dirname(filename), binding.path), sha256: binding.sha256 };
    };
    const waveform = data.version === 2 && data.waveform !== undefined ? readBinding(data.waveform) : undefined;
    const waveforms = new Map<number, WaveformBinding>();
    if (data.version === 3) {
      if (!Array.isArray(data.waveforms) || !data.waveforms.length)
        throw Error("Missing UVM factory waveform bindings.");
      for (const entry of data.waveforms) {
        if (!Array.isArray(entry) || entry.length !== 2 || !count(entry[0]) || !entry[0] || waveforms.has(entry[0]))
          throw Error("Invalid UVM factory waveform pass.");
        waveforms.set(entry[0], readBinding(entry[1]));
      }
    }
    return { events, missed: data.missed as number, dropped: data.dropped as number,
      recordingAtExport: data.recordingAtExport as boolean, sources, compiledSources, waveform, waveforms };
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

export async function verifyFactoryWaveform(binding: WaveformBinding, operation: AbortSignal, candidate = binding.path) {
  operation.throwIfAborted();
  const sha256 = await waveformHash(candidate).catch(() => undefined);
  operation.throwIfAborted();
  return { path: candidate, status: sha256 === undefined ? "unavailable" : sha256 === binding.sha256 ? "verified" : "changed" } as const;
}

export async function uvmFactoryHistoryTool(workspace: string, args: Record<string, unknown>, operation: AbortSignal) {
  const { path, instancePath, type, requestedType, resolvedType, factory, outcome, pass, startFs, endFs } = args;
  if (!text(path) || !path || (instancePath !== undefined && !text(instancePath)) ||
      (type !== undefined && !text(type)) || (requestedType !== undefined && !text(requestedType)) ||
      (resolvedType !== undefined && !text(resolvedType)) ||
      (factory !== undefined && !text(factory)) ||
      (outcome !== undefined && outcome !== "created" && outcome !== "null") ||
      (pass !== undefined && (!count(pass) || pass === 0)) ||
      (startFs !== undefined && !digits(startFs)) || (endFs !== undefined && !digits(endFs)))
    throw Error("Provide a UVM factory history path and valid creation filters.");
  const start = digits(startFs) ? BigInt(startFs) : undefined;
  const end = digits(endFs) ? BigInt(endFs) : undefined;
  if (start !== undefined && end !== undefined && start > end) throw Error("The history time window is reversed.");
  const filename = resolve(workspace, path);
  const { sources, compiledSources, waveform, waveforms, ...history } = await readUvmFactoryCreations(filename, operation);
  const events = history.events.filter(row => {
    if ((instancePath !== undefined && row.instancePath !== instancePath) ||
        (type !== undefined && row.type !== type) || (requestedType !== undefined && row.requestedType !== requestedType) ||
        (resolvedType !== undefined && row.resolvedType !== resolvedType) ||
        (factory !== undefined && (row.factory ?? "uvm_pkg::uvm_default_factory") !== factory) ||
        (outcome !== undefined && (row.outcome ?? "created") !== outcome) ||
        (pass !== undefined && row.pass !== pass)) return false;
    const physical = BigInt(row.tick) * femtosecondsPerTick(row.scale);
    return (start === undefined || physical >= start) && (end === undefined || physical <= end);
  });
  const mappings = uvmFactorySourceMappings(args.sourcePathMappings, workspace);
  const files = new Map<string, Awaited<ReturnType<typeof resolveUvmFactorySource>>>();
  for (const file of factorySourceFiles(events))
    files.set(file, await resolveUvmFactorySource(file, sources.get(file), mappings, operation));
  const selectedPasses = new Set(pass !== undefined ? [pass] : events.map(row => row.pass));
  const selected = [...waveforms].filter(([pass]) => selectedPasses.has(pass));
  const identities = new Set(selected.map(([, binding]) => JSON.stringify(binding)));
  if (args.waveform !== undefined && (!text(args.waveform) || !/\.fsdb$/i.test(args.waveform) ||
      (!waveform && identities.size !== 1)))
    throw Error("Select a single recorded FSDB, for example by filtering on its pass, to verify a replacement path.");
  const candidate = typeof args.waveform === "string" ? resolve(workspace, args.waveform) : undefined;
  const waveformStatuses: (Awaited<ReturnType<typeof verifyFactoryWaveform>> & { pass: number })[] = [];
  for (const [pass, binding] of selected)
    waveformStatuses.push({ pass, ...await verifyFactoryWaveform(binding, operation, candidate) });
  const waveformStatus = waveform ? await verifyFactoryWaveform(waveform, operation, candidate)
    : identities.size === 1 ? { path: waveformStatuses[0].path, status: waveformStatuses[0].status } : undefined;
  const locations = (paths: Iterable<string>) => [...new Set(paths)].map(recordedFile => ({
    recordedFile, ...files.get(recordedFile)!, ...(compiledSources.has(recordedFile) && { fingerprint: "compile" }),
  }));
  const callSiteLocations = locations(events.flatMap(row => row.callSite ? [row.callSite.file] : []));
  return { filename, ...history, total: history.events.length, events, ...(waveformStatus && { waveform: waveformStatus }),
    ...(waveforms.size && { waveforms: waveformStatuses }),
    sourceLocations: locations(events.map(row => row.source.file)), ...(callSiteLocations.length && { callSiteLocations }) };
}
