// SPDX-License-Identifier: MPL-2.0

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import type * as vscode from "vscode";
import {
  backendFallback,
  backendPlan,
  backendSetting,
  type WaveBackend,
} from "./backend-selection";

export async function simulatorWaveSummary(
  context: Pick<vscode.ExtensionContext, "asAbsolutePath">,
  config: Pick<vscode.WorkspaceConfiguration, "get">,
  filename: string,
  operation: AbortSignal,
  log: (message: string) => void,
) {
  const preference = config.get<WaveBackend>(backendSetting(filename), "auto");
  const plan = backendPlan(context, config, filename, log, preference);
  const open = async (source: typeof plan) => {
    operation.throwIfAborted();
    const backend = source.createWave();
    const cancel = () => backend.dispose();
    operation.addEventListener("abort", cancel, { once: true });
    try {
      return await backend.request("open", {
        path: filename,
        cadenceShm: source.cadenceShm || undefined,
      });
    } finally {
      operation.removeEventListener("abort", cancel);
      backend.dispose();
    }
  };
  let metadata;
  try {
    metadata = await open(plan);
  } catch (error) {
    operation.throwIfAborted();
    const alternate = backendFallback(filename, plan.kind, preference);
    if (!alternate) throw error;
    metadata = await open(
      backendPlan(context, config, filename, log, alternate),
    );
  }
  return (
    metadata.start +
    "–" +
    metadata.end +
    " × " +
    metadata.scale +
    (metadata.supportsOrderedHistory
      ? " · recorded change order"
      : " · stable samples")
  );
}

export async function executionRecordingSummary(
  filename: string,
  operation: AbortSignal,
) {
  const units = ["s", "ms", "us", "ns", "ps", "fs"];
  const input = createReadStream(filename, {
    encoding: "utf8",
    signal: operation,
  });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let scale: string | undefined;
  let first: string | undefined;
  let last: string | undefined;
  let events = 0;
  const isTick = (value: unknown): value is string =>
    typeof value === "string" && /^\d{1,20}$/.test(value);
  try {
    for await (const line of lines) {
      operation.throwIfAborted();
      if (!line.trim()) continue;
      if (line.length > 16 * 1024 * 1024)
        throw Error("Execution recording line exceeds 16 MiB.");
      const record = JSON.parse(line);
      if (!record || typeof record !== "object") continue;
      if (
        record.format === "wave-workbench-execution" ||
        record.type === "vpi-capture"
      ) {
        if (typeof record.scale === "string") scale = record.scale;
        else if (
          Number.isInteger(record.timePrecision) &&
          record.timePrecision >= -15 &&
          record.timePrecision <= 0
        ) {
          const unit = Math.ceil(-record.timePrecision / 3);
          scale = String(10 ** (record.timePrecision + unit * 3)) + units[unit];
        }
        if (isTick(record.observationCoverage?.start))
          first = record.observationCoverage.start;
      }
      if (!isTick(record.tick)) continue;
      first ??= record.tick;
      last = record.tick;
      if (
        Number.isSafeInteger(record.ordinal) &&
        typeof record.kind === "string"
      )
        events++;
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return first === undefined || last === undefined
    ? "No recorded tick range"
    : first +
        "–" +
        last +
        (scale ? " × " + scale : " ticks") +
        " · " +
        events +
        " ordered execution records";
}
