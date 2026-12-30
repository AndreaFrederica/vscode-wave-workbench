// SPDX-License-Identifier: MPL-2.0

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A paused trace visits the same time window for many different signals.
// Cache only sealed blocks, capped by both serialized bytes and record count.
const maxCachedBytes = 4 * 1024 * 1024;
const maxCachedBlocks = 64;

export class LiveExecutionHistory<T extends { event: { tick: string } }> {
  private directory?: string;
  private readonly blocks: { first: bigint; last: bigint }[] = [];
  private stored = 0;
  private pending: T[] = [];
  private pendingBytes = 0;
  private readonly cached = new Map<number, { records: T[]; bytes: number }>();
  private cachedBytes = 0;

  get length() {
    return this.stored + this.pending.length;
  }

  append(record: T) {
    this.pending.push(record);
    this.pendingBytes += Buffer.byteLength(JSON.stringify(record));
    if (this.pending.length < 256 && this.pendingBytes < 256 * 1024) return;
    this.directory ??= mkdtempSync(join(tmpdir(), "wave-live-execution-"));
    writeFileSync(join(this.directory, String(this.blocks.length)), JSON.stringify(this.pending), { mode: 0o600 });
    this.blocks.push({ first: BigInt(this.pending[0].event.tick), last: BigInt(record.event.tick) });
    this.stored += this.pending.length;
    this.pending = [];
    this.pendingBytes = 0;
  }

  private readBlock(index: number) {
    const hit = this.cached.get(index);
    if (hit) {
      this.cached.delete(index);
      this.cached.set(index, hit);
      return hit.records;
    }
    const text = readFileSync(join(this.directory!, String(index)), "utf8");
    const records = JSON.parse(text) as T[];
    const bytes = Buffer.byteLength(text);
    if (bytes > maxCachedBytes) return records;
    while (this.cached.size >= maxCachedBlocks || this.cachedBytes + bytes > maxCachedBytes) {
      const [oldest, block] = this.cached.entries().next().value!;
      this.cached.delete(oldest);
      this.cachedBytes -= block.bytes;
    }
    this.cached.set(index, { records, bytes });
    this.cachedBytes += bytes;
    return records;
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
      const block = this.blocks[index];
      const records = this.readBlock(index);
      if (!reverse && first <= block.first && block.last <= last) yield* records;
      else yield* selected(records);
    }
    if (!reverse) yield* selected(this.pending);
  }

  dispose() {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
    this.blocks.length = 0;
    this.stored = 0;
    this.pending = [];
    this.pendingBytes = 0;
    this.cached.clear();
    this.cachedBytes = 0;
  }
}
