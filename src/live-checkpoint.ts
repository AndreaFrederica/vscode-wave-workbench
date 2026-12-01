// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { waveformHash } from "./rtl-execution";
import type { TraceRuntimeInputs } from "./rtl-build-verification";
import type { ExchangeJournalReference } from "./live-exchange-journal";
import type { LiveSignalEdit, ScheduledLiveSignalEdit } from "./rtl-live-trace";

const digestPattern = /^[a-f0-9]{64}$/;
export const replayHistoryFilename = "replay.jsonl.gz";
const exchangeArchiveFilename = "external-exchanges.jsonl.gz";

const tickPattern = /^(?:0|[1-9]\d{0,19})$/;
const maxScheduledTick = 0xffffffffffffffffn;

export type ProjectTimeBreakpointCheckpoint = {
  binding: string;
  targetFs: string;
  remainingSkip: number;
  consumed: boolean;
  beforeSlot: boolean;
  firstPeriodAccepted?: boolean;
};

export type LiveCheckpointBreakpoints = {
  projectTimeBreakpoints?: ProjectTimeBreakpointCheckpoint[];
  breakpointCounts?: Record<string, number>;
};

export type LiveCheckpointTimeEntry = {
  tick: string;
  sampleSha256: string;
};

export type ReplayCheckpointIdentity = { tick: string; manifestSha256: string };

export function relocateLivePath(filename: string, original: string, destination: string) {
  const relative = path.relative(original, filename);
  return relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)
    ? filename : path.resolve(destination, relative);
}

function matchesRelocatedRuntime(saved: TraceRuntimeInputs, current: TraceRuntimeInputs) {
  if (!saved || typeof saved.workingDirectory !== "string" || !path.isAbsolute(saved.workingDirectory) ||
      !Array.isArray(saved.files) || !isDeepStrictEqual(saved.plusargs, current.plusargs)) return false;
  const files = new Map(current.files?.map(file => [file.path, file.sha256]));
  if (saved.files.length !== files.size) return false;
  for (const file of saved.files) {
    if (!file || typeof file.path !== "string" || !path.isAbsolute(file.path) || !file.sha256) return false;
    const rebound = relocateLivePath(file.path, saved.workingDirectory, current.workingDirectory);
    if (files.get(rebound) !== file.sha256) return false;
    files.delete(rebound);
  }
  return files.size === 0;
}

export type LiveCheckpointStatement = LiveCheckpointTimeEntry & {
  ordinal: number;
  deposits: (Extract<LiveSignalEdit, { mode: "deposit" }> & { statementOrdinal: number })[];
};

function validStatement(value: unknown, committedTick: string): value is LiveCheckpointStatement {
  if (!validTimeEntry(value, committedTick)) return false;
  const { ordinal, deposits } = value as LiveCheckpointStatement;
  return Number.isSafeInteger(ordinal) && ordinal >= 0 && Array.isArray(deposits) &&
    deposits.every((edit, index) => edit && edit.mode === "deposit" &&
      typeof edit.signal === "string" && typeof edit.value === "string" && /^[01]+$/.test(edit.value) &&
      (edit.select === undefined || typeof edit.select === "string") &&
      (edit.localRoutine === undefined || typeof edit.localRoutine === "string") &&
      Number.isSafeInteger(edit.statementOrdinal) && edit.statementOrdinal >= 0 && edit.statementOrdinal <= ordinal &&
      (index === 0 || edit.statementOrdinal >= deposits[index - 1].statementOrdinal));
}

function validTimeEntry(value: unknown, committedTick: string): value is LiveCheckpointTimeEntry {
  if (!value || typeof value !== "object") return false;
  const { tick, sampleSha256 } = value as Partial<LiveCheckpointTimeEntry>;
  return typeof tick === "string" && tickPattern.test(tick) &&
    BigInt(tick) > BigInt(committedTick) && BigInt(tick) <= maxScheduledTick &&
    typeof sampleSha256 === "string" && digestPattern.test(sampleSha256);
}

function validBreakpointCounts(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value).every(([binding, count]) =>
      digestPattern.test(binding) && Number.isSafeInteger(count) && count >= 0);
}

function validProjectTimeBreakpoints(value: unknown): value is ProjectTimeBreakpointCheckpoint[] {
  return Array.isArray(value) && value.every(entry => entry &&
    typeof entry.binding === "string" && digestPattern.test(entry.binding) &&
    typeof entry.targetFs === "string" && /^(?:0|[1-9]\d{0,39})$/.test(entry.targetFs) &&
    Number.isSafeInteger(entry.remainingSkip) && entry.remainingSkip >= 0 &&
    typeof entry.consumed === "boolean" && typeof entry.beforeSlot === "boolean" &&
    (entry.firstPeriodAccepted === undefined || typeof entry.firstPeriodAccepted === "boolean"));
}

export function nextScheduledSignalEditTick(edit: ScheduledLiveSignalEdit, after: bigint) {
  let tick = BigInt(edit.tick);
  if (tick <= after) {
    if (!edit.repeatTicks) return;
    const period = BigInt(edit.repeatTicks);
    tick += ((after - tick) / period + 1n) * period;
  }
  if (tick > maxScheduledTick || (edit.untilTick && tick >= BigInt(edit.untilTick)) ||
      (edit.cancelledAt && tick > BigInt(edit.cancelledAt))) return;
  return tick;
}

function validScheduledEdits(value: unknown, checkpoint: bigint): value is ScheduledLiveSignalEdit[] {
  return Array.isArray(value) && value.every(edit => edit &&
    typeof edit.tick === "string" && tickPattern.test(edit.tick) && BigInt(edit.tick) <= maxScheduledTick &&
    typeof edit.submittedAt === "string" && tickPattern.test(edit.submittedAt) &&
    BigInt(edit.submittedAt) <= checkpoint && BigInt(edit.submittedAt) < BigInt(edit.tick) &&
    typeof edit.signal === "string" && (edit.select === undefined || typeof edit.select === "string") &&
    edit.cancelledAt === undefined && edit.localRoutine === undefined &&
    (edit.planId === undefined || (typeof edit.planId === "string" &&
      /^[a-f0-9-]{36}$/.test(edit.planId))) &&
    (edit.planStart === undefined || (typeof edit.planStart === "string" && tickPattern.test(edit.planStart) &&
      BigInt(edit.planStart) > BigInt(edit.submittedAt) && BigInt(edit.planStart) <= BigInt(edit.tick))) &&
    (edit.repeatTicks === undefined || (edit.mode !== "release" && typeof edit.repeatTicks === "string" &&
      tickPattern.test(edit.repeatTicks) && BigInt(edit.repeatTicks) > 0n && BigInt(edit.repeatTicks) <= maxScheduledTick)) &&
    (edit.untilTick === undefined || (typeof edit.untilTick === "string" && tickPattern.test(edit.untilTick) &&
      BigInt(edit.untilTick) > BigInt(edit.tick) && BigInt(edit.untilTick) <= maxScheduledTick)) &&
    (edit.mode === "release" ? edit.value === undefined
      : (edit.mode === "force" || edit.mode === "deposit") && typeof edit.value === "string") &&
    nextScheduledSignalEditTick(edit, checkpoint) !== undefined);
}

async function hashCheckpointOutput(directory: string, copy: boolean) {
  const output = path.join(directory, "output");
  if (!(await lstat(output)).isDirectory()) throw Error("Invalid checkpoint output directory.");
  const names = await readdir(output);
  const digest = createHash("sha256");
  for (let index = 0; index < names.length; ++index) {
    const file = path.join(output, index + ".bin");
    const info = await lstat(file);
    if (!info.isFile() || info.size !== 1024 * 1024)
      throw Error("Invalid checkpoint output chunk.");
    if (copy) {
      const independent = file + ".copy";
      await copyFile(file, independent, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      await rename(independent, file);
    }
    digest.update(await waveformHash(file), "hex");
  }
  return digest.digest("hex");
}

export async function openLiveCheckpoint(
  directory: string,
  executableSha256: string | undefined,
  runtime: TraceRuntimeInputs,
  expectedReplay?: ReplayCheckpointIdentity,
  relocate = false,
) {
  const manifestPath = path.join(directory, "checkpoint.json");
  const info = await lstat(manifestPath);
  if (!info.isFile() || info.size > 1024 * 1024)
    throw Error("Invalid live checkpoint manifest.");
  const bytes = await readFile(manifestPath);
  if (expectedReplay && createHash("sha256").update(bytes).digest("hex") !== expectedReplay.manifestSha256)
    throw Error("The archived replay checkpoint manifest differs from its history at tick " + expectedReplay.tick + ".");
  const manifest = JSON.parse(bytes.toString("utf8"));
  if (expectedReplay && manifest?.tick !== expectedReplay.tick)
    throw Error("The archived replay checkpoint has a different tick than its history.");
  if (manifest?.schemaVersion !== 1 ||
      typeof manifest.tick !== "string" || !/^(?:0|[1-9]\d{0,19})$/.test(manifest.tick) ||
      typeof manifest.scale !== "string" ||
      (manifest.depositCount !== undefined &&
        (!Number.isSafeInteger(manifest.depositCount) || manifest.depositCount < 0)) ||
      (manifest.signalEditCount !== undefined &&
        (!Number.isSafeInteger(manifest.signalEditCount) || manifest.signalEditCount < 0)) ||
      (manifest.forcedSignals !== undefined &&
        (!Array.isArray(manifest.forcedSignals) || new Set(manifest.forcedSignals).size !== manifest.forcedSignals.length ||
          manifest.forcedSignals.some((name: unknown) => typeof name !== "string"))) ||
      (manifest.forceMasks !== undefined &&
        (!manifest.forceMasks || typeof manifest.forceMasks !== "object" || Array.isArray(manifest.forceMasks) ||
          Object.values(manifest.forceMasks).some(value => typeof value !== "string" || !/^[01]+$/.test(value)))) ||
      (manifest.scheduledEdits !== undefined && !validScheduledEdits(manifest.scheduledEdits, BigInt(manifest.tick))) ||
      (manifest.projectTimeBreakpoints !== undefined && !validProjectTimeBreakpoints(manifest.projectTimeBreakpoints)) ||
      (manifest.breakpointCounts !== undefined && !validBreakpointCounts(manifest.breakpointCounts)) ||
      (manifest.timeSlotEntry !== undefined && !validTimeEntry(manifest.timeSlotEntry, manifest.tick)) ||
      (manifest.statement !== undefined && (manifest.timeSlotEntry !== undefined ||
        !validStatement(manifest.statement, manifest.tick) || !Number.isSafeInteger(manifest.nextEventOrdinal) ||
        manifest.statement.ordinal < manifest.nextEventOrdinal ||
        manifest.statement.deposits.some((edit: LiveCheckpointStatement["deposits"][number]) =>
          edit.statementOrdinal < manifest.nextEventOrdinal))) ||
      (manifest.nextEventOrdinal !== undefined &&
        (!Number.isSafeInteger(manifest.nextEventOrdinal) || manifest.nextEventOrdinal < 0)) ||
      (manifest.nextExternalOrdinal !== undefined &&
        (!Number.isSafeInteger(manifest.nextExternalOrdinal) || manifest.nextExternalOrdinal < 0)) ||
      (manifest.externalJournal !== undefined && (manifest.nextExternalOrdinal === undefined ||
        typeof manifest.externalJournal?.id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(manifest.externalJournal.id) ||
        typeof manifest.externalJournal.prefixSha256 !== "string" ||
        !digestPattern.test(manifest.externalJournal.prefixSha256))) ||
      (manifest.externalJournalArchive !== undefined &&
        (!manifest.externalJournalArchive || manifest.externalJournal === undefined ||
          !Number.isSafeInteger(manifest.externalJournalArchive.throughOrdinal) ||
          manifest.externalJournalArchive.throughOrdinal < manifest.nextExternalOrdinal ||
          typeof manifest.externalJournalArchive.prefixSha256 !== "string" ||
          !digestPattern.test(manifest.externalJournalArchive.prefixSha256))) ||
      (manifest.sourceWorkingDirectory !== undefined &&
        (typeof manifest.sourceWorkingDirectory !== "string" || !path.isAbsolute(manifest.sourceWorkingDirectory))) ||
      (manifest.outputSha256 !== undefined &&
        (typeof manifest.outputSha256 !== "string" || !digestPattern.test(manifest.outputSha256))) ||
      typeof manifest.stateSha256 !== "string" || !digestPattern.test(manifest.stateSha256))
    throw Error("Invalid live checkpoint manifest.");
  const sameRuntime = isDeepStrictEqual(manifest.runtime, runtime);
  if (!executableSha256 || manifest.executableSha256 !== executableSha256 ||
      runtime.files?.some(file => !file.sha256) ||
      (!sameRuntime && (!relocate || !matchesRelocatedRuntime(manifest.runtime, runtime))))
    throw Error("The checkpoint needs the same executable, working directory, plusargs, and declared stimulus contents.");
  const statePath = path.join(directory, "state.bin");
  if (!(await lstat(statePath)).isFile() || await waveformHash(statePath) !== manifest.stateSha256)
    throw Error("The checkpoint state file is missing or differs from its manifest.");
  if (manifest.outputSha256 !== undefined) {
    const digest = await hashCheckpointOutput(directory, false).catch(() => undefined);
    if (digest !== manifest.outputSha256)
      throw Error("The checkpoint output chunks are missing or differ from the manifest.");
  }
  let replayHistory: string | undefined;
  if (manifest.replaySha256 !== undefined || manifest.replayEncoding !== undefined) {
    if (typeof manifest.replaySha256 !== "string" || !digestPattern.test(manifest.replaySha256) ||
        (manifest.replayEncoding !== undefined && manifest.replayEncoding !== "gzip"))
      throw Error("Invalid live checkpoint replay digest.");
    replayHistory = manifest.replayEncoding === "gzip" ? replayHistoryFilename : "replay.jsonl";
    const replay = path.join(directory, replayHistory);
    if (!(await lstat(replay)).isFile() || await waveformHash(replay) !== manifest.replaySha256)
      throw Error("The checkpoint replay history differs from its manifest.");
  }
  return { statePath, tick: String(manifest.tick), scale: String(manifest.scale),
    sourceWorkingDirectory: (manifest.sourceWorkingDirectory ??
      (!sameRuntime ? manifest.runtime.workingDirectory : undefined)) as string | undefined,
    signalEditCount: (manifest.signalEditCount ?? manifest.depositCount) as number | undefined,
    forcedSignals: manifest.forcedSignals as string[] | undefined,
    forceMasks: manifest.forceMasks as Record<string, string> | undefined,
    scheduledEdits: manifest.scheduledEdits as ScheduledLiveSignalEdit[] | undefined,
    projectTimeBreakpoints: manifest.projectTimeBreakpoints as ProjectTimeBreakpointCheckpoint[] | undefined,
    breakpointCounts: manifest.breakpointCounts as Record<string, number> | undefined,
    timeSlotEntry: manifest.timeSlotEntry as LiveCheckpointTimeEntry | undefined,
    statement: manifest.statement as LiveCheckpointStatement | undefined,
    nextEventOrdinal: manifest.nextEventOrdinal as number | undefined,
    nextExternalOrdinal: manifest.nextExternalOrdinal as number | undefined,
    externalJournal: manifest.externalJournal as ExchangeJournalReference | undefined,
    externalJournalArchive: manifest.externalJournalArchive && {
      filename: path.join(directory, exchangeArchiveFilename),
      throughOrdinal: manifest.externalJournalArchive.throughOrdinal as number,
      prefixSha256: manifest.externalJournalArchive.prefixSha256 as string,
    },
    chunkedOutput: manifest.outputSha256 !== undefined,
    replayHistory };
}

export async function saveLiveCheckpoint(
  directory: string,
  metadata: LiveCheckpointBreakpoints & {
    executableSha256: string;
    runtime: TraceRuntimeInputs;
    sourceWorkingDirectory?: string;
    tick: string;
    scale: string;
    timeSlotEntry?: LiveCheckpointTimeEntry;
    statement?: LiveCheckpointStatement;
    signalEditCount?: number;
    forcedSignals?: string[];
    forceMasks?: Record<string, string>;
    scheduledEdits?: ScheduledLiveSignalEdit[];
    nextEventOrdinal?: number;
    nextExternalOrdinal?: number;
    externalJournal?: ExchangeJournalReference;
  },
  save: (statePath: string) => Promise<void>,
  output?: { share: boolean },
  replay?: (directory: string) => Promise<void>,
  archiveExchanges?: { throughOrdinal: number; prefixSha256: string; write(filename: string): Promise<void> },
) {
  await mkdir(directory, { mode: 0o700 });
  const statePath = path.join(directory, "state.bin");
  const temporary = path.join(directory, "checkpoint.json.tmp");
  try {
    await save(statePath);
    const state = await lstat(statePath);
    if (!state.isFile() || state.size === 0) throw Error("The harness wrote no checkpoint state.");
    const stateSha256 = await waveformHash(statePath);
    const outputSha256 = output && await hashCheckpointOutput(directory, !output.share);
    await replay?.(directory);
    await archiveExchanges?.write(path.join(directory, exchangeArchiveFilename));
    const replaySha256 = replay && await waveformHash(path.join(directory, replayHistoryFilename));
    const manifest = JSON.stringify({ schemaVersion: 1, ...metadata, stateSha256, outputSha256, replaySha256,
      ...(replay && { replayEncoding: "gzip" }),
      ...(archiveExchanges && { externalJournalArchive: {
        throughOrdinal: archiveExchanges.throughOrdinal, prefixSha256: archiveExchanges.prefixSha256,
      } }) }, null, 2);
    await writeFile(temporary, manifest + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, path.join(directory, "checkpoint.json"));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return { path: directory, tick: metadata.statement?.tick ?? metadata.timeSlotEntry?.tick ?? metadata.tick, scale: metadata.scale };
}
