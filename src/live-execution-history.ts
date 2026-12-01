// SPDX-License-Identifier: MPL-2.0

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class LiveExecutionHistory<T extends { event: { tick: string } }> {
  private directory?: string;
  private readonly blocks: { first: bigint; last: bigint }[] = [];
  private pending: T[] = [];
  private pendingBytes = 0;
  private cached?: { index: number; records: T[] };

  append(record: T) {
    this.pending.push(record);
    this.pendingBytes += Buffer.byteLength(JSON.stringify(record));
    if (this.pending.length < 256 && this.pendingBytes < 256 * 1024) return;
    this.directory ??= mkdtempSync(join(tmpdir(), "wave-live-execution-"));
    writeFileSync(join(this.directory, String(this.blocks.length)), JSON.stringify(this.pending), { mode: 0o600 });
    this.blocks.push({ first: BigInt(this.pending[0].event.tick), last: BigInt(record.event.tick) });
    this.pending = [];
    this.pendingBytes = 0;
  }

  *range(first: bigint, last: bigint, reverse = false): IterableIterator<T> {
    let lo = 0;
    let hi = this.blocks.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.blocks[mid].last < first) lo = mid + 1;
      else hi = mid;
    }
    const start = lo;
    hi = this.blocks.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.blocks[mid].first <= last) lo = mid + 1;
      else hi = mid;
    }
    const end = lo;
    const selected = function* (records: T[]) {
      for (const record of reverse ? records.toReversed() : records) {
        const tick = BigInt(record.event.tick);
        if (tick >= first && tick <= last) yield record;
      }
    };
    if (reverse) yield* selected(this.pending);
    for (let index = reverse ? end - 1 : start; index >= start && index < end; index += reverse ? -1 : 1) {
      if (this.cached?.index !== index) {
        const records = JSON.parse(readFileSync(join(this.directory!, String(index)), "utf8")) as T[];
        this.cached = { index, records };
      }
      yield* selected(this.cached.records);
    }
    if (!reverse) yield* selected(this.pending);
  }

  dispose() {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
    this.blocks.length = 0;
    this.pending = [];
    this.pendingBytes = 0;
    this.cached = undefined;
  }
}
