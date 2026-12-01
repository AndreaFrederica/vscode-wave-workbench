// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { waveformHash } from "./rtl-execution";
import type { TraceRuntimeInputs } from "./rtl-build-verification";
import type { ExchangeJournalReference } from "./live-exchange-journal";
import type { ScheduledLiveSignalEdit } from "./rtl-live-trace";

const digestPattern = /^[a-f0-9]{64}$/;

const tickPattern = /^(?:0|[1-9]\d{0,19})$/;
const maxScheduledTick = 0xffffffffffffffffn;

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
) {
  const manifestPath = path.join(directory, "checkpoint.json");
  const info = await lstat(manifestPath);
  if (!info.isFile() || info.size > 1024 * 1024)
    throw Error("Invalid live checkpoint manifest.");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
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
      (manifest.nextEventOrdinal !== undefined &&
        (!Number.isSafeInteger(manifest.nextEventOrdinal) || manifest.nextEventOrdinal < 0)) ||
      (manifest.nextExternalOrdinal !== undefined &&
        (!Number.isSafeInteger(manifest.nextExternalOrdinal) || manifest.nextExternalOrdinal < 0)) ||
      (manifest.externalJournal !== undefined && (manifest.nextExternalOrdinal === undefined ||
        typeof manifest.externalJournal?.id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(manifest.externalJournal.id) ||
        typeof manifest.externalJournal.prefixSha256 !== "string" ||
        !digestPattern.test(manifest.externalJournal.prefixSha256))) ||
      (manifest.outputSha256 !== undefined &&
        (typeof manifest.outputSha256 !== "string" || !digestPattern.test(manifest.outputSha256))) ||
      typeof manifest.stateSha256 !== "string" || !digestPattern.test(manifest.stateSha256))
    throw Error("Invalid live checkpoint manifest.");
  if (!executableSha256 || manifest.executableSha256 !== executableSha256 ||
      runtime.files?.some(file => !file.sha256) || !isDeepStrictEqual(manifest.runtime, runtime))
    throw Error("The checkpoint needs the same executable, working directory, plusargs, and declared stimulus contents.");
  const statePath = path.join(directory, "state.bin");
  if (!(await lstat(statePath)).isFile() || await waveformHash(statePath) !== manifest.stateSha256)
    throw Error("The checkpoint state file is missing or differs from its manifest.");
  if (manifest.outputSha256 !== undefined) {
    const digest = await hashCheckpointOutput(directory, false).catch(() => undefined);
    if (digest !== manifest.outputSha256)
      throw Error("The checkpoint output chunks are missing or differ from the manifest.");
  }
  return { statePath, tick: String(manifest.tick), scale: String(manifest.scale),
    signalEditCount: (manifest.signalEditCount ?? manifest.depositCount) as number | undefined,
    forcedSignals: manifest.forcedSignals as string[] | undefined,
    forceMasks: manifest.forceMasks as Record<string, string> | undefined,
    scheduledEdits: manifest.scheduledEdits as ScheduledLiveSignalEdit[] | undefined,
    nextEventOrdinal: manifest.nextEventOrdinal as number | undefined,
    nextExternalOrdinal: manifest.nextExternalOrdinal as number | undefined,
    externalJournal: manifest.externalJournal as ExchangeJournalReference | undefined,
    chunkedOutput: manifest.outputSha256 !== undefined };
}

export async function saveLiveCheckpoint(
  directory: string,
  metadata: {
    executableSha256: string;
    runtime: TraceRuntimeInputs;
    tick: string;
    scale: string;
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
    const manifest = JSON.stringify({ schemaVersion: 1, ...metadata, stateSha256, outputSha256 }, null, 2);
    await writeFile(temporary, manifest + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, path.join(directory, "checkpoint.json"));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return { path: directory, tick: metadata.tick, scale: metadata.scale };
}
