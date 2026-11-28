// SPDX-License-Identifier: MPL-2.0

import { createReadStream } from "node:fs";
import { vcsDiagnosticHistory } from "./verification-vcs-failures";

export type LogCheckpoint = { record: number; offset: number };
export type LogWindow = LogCheckpoint & { records: number[] };

const checkpointInterval = 4096;

export async function indexLogLines(filename: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const checkpoints: LogCheckpoint[] = [{ record: 1, offset: 0 }];
  let offset = 0;
  let record = 1;
  let afterCr = false;
  for await (const chunk of createReadStream(filename, { signal })) {
    const bytes: Buffer = chunk;
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i];
      if (afterCr && byte === 10) {
        const last = checkpoints.at(-1)!;
        if (last.record === record) last.offset++;
      } else if (byte === 10 || byte === 13) {
        record++;
        if ((record - 1) % checkpointInterval === 0)
          checkpoints.push({ record, offset: offset + i + 1 });
      }
      afterCr = byte === 13;
    }
    offset += bytes.length;
  }
  return checkpoints;
}

export function logRecordWindows(checkpoints: LogCheckpoint[], records: Iterable<number>) {
  const windows: LogWindow[] = [];
  let checkpoint = 0;
  for (const record of Array.from(records).sort((a, b) => a - b)) {
    const context = record - vcsDiagnosticHistory;
    while (checkpoints[checkpoint + 1]?.record <= context) checkpoint++;
    const start = checkpoints[checkpoint];
    const previous = windows.at(-1);
    if (previous && start.record <= previous.records.at(-1)!)
      previous.records.push(record);
    else windows.push({ ...start, records: [record] });
  }
  return windows;
}
