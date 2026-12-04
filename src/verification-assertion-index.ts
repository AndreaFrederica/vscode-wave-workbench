// SPDX-License-Identifier: MPL-2.0

import { stat } from "node:fs/promises";
import type { BackendProtocol } from "./shared/protocol";

type AssertionPage = BackendProtocol["fsdbAssertions"]["result"];
type IndexedWindow = NonNullable<BackendProtocol["fsdbAssertions"]["args"]["assertionWindow"]>;
export type AssertionWindow = Omit<IndexedWindow, "indexLimit">;
type IndexedAttempt = { record: number; start: bigint; attempt: AssertionPage["attempts"][number] };
type AssertionIndex = { scale: string; byStart: IndexedAttempt[] };

const maximumAttempts = 4096;
const maximumScopes = 8;
// A false entry records that the scope exceeds the native index limits.
const indexes = new WeakMap<object, Map<string, AssertionIndex | false>>();

async function identity(filename: string) {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(filename, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join(":");
  } catch {
    return undefined;
  }
}

function timeBound(attempts: IndexedAttempt[], start: bigint, inclusive: boolean) {
  let first = 0, last = attempts.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const time = attempts[middle].start;
    if (time < start || (inclusive && time === start)) first = middle + 1;
    else last = middle;
  }
  return first;
}

export async function readAssertionWindow(
  owner: object, filename: string, window: AssertionWindow, limit: number | undefined,
  scaleFor: (scale: string) => bigint, operation: AbortSignal,
  read: (query: IndexedWindow) => Promise<AssertionPage>,
): Promise<{ page: AssertionPage; indexUsed?: true }> {
  const direct = async () => ({ page: await read(window) });
  if (!window.paths?.length && window.firstStartFs === undefined && window.lastStartFs === undefined)
    return direct();
  const maximumTime = (1n << 127n) - 1n;
  const bounds = [window.firstStartFs, window.lastStartFs];
  if (bounds.some(value => value !== undefined && (!/^-?\d{1,39}$/.test(value) ||
      BigInt(value) < -maximumTime - 1n || BigInt(value) > maximumTime))) return direct();
  const [first, last] = bounds.map(value => value === undefined ? undefined : BigInt(value));
  const paths = window.paths ?? [];
  if ((first !== undefined && last !== undefined && first > last) || paths.length > 2 ||
      paths.some(path => !path || path.includes("\0") || Buffer.byteLength(path) > 4096)) return direct();

  const before = await identity(filename);
  operation.throwIfAborted();
  if (before === undefined) return direct();
  const key = JSON.stringify([filename, before, [...paths].sort()]);
  let cache = indexes.get(owner);
  if (!cache) indexes.set(owner, cache = new Map());
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
  }
  if (cached === false) return direct();
  if (cached) {
    const { scale, byStart } = cached;
    const low = first === undefined ? 0 : timeBound(byStart, first, false);
    const high = last === undefined ? byStart.length : timeBound(byStart, last, true);
    const rows = byStart.slice(low, high).sort((a, b) => a.record - b.record);
    const capped = Math.min(10_000, Math.max(1, limit ?? 10_000));
    const attempts = rows.slice(0, capped);
    return { indexUsed: true, page: {
      scale, finalized: true, unreadable: 0, windowApplied: true, visited: 0,
      truncated: rows.length > capped, attempts: attempts.map(row => row.attempt),
      recordNumbers: attempts.map(row => row.record),
    } };
  }

  const page = await read({ ...window, indexLimit: maximumAttempts });
  const rows = page.assertionIndex;
  if (!page.windowApplied || (!rows && !page.assertionIndexOverflow) || before !== await identity(filename))
    return { page };
  operation.throwIfAborted();
  if (rows) {
    if (!page.finalized || page.unreadable || rows.length > maximumAttempts || rows.some(([record, row], index) =>
      !Number.isSafeInteger(record) || record < 1 || (index > 0 && record <= rows[index - 1][0]) ||
      (paths.length && !paths.includes(row.path)) || !/^\d{1,20}$/.test(row.start))) return { page };
    const ticks = scaleFor(page.scale);
    const byStart = rows.map(([record, attempt]) => ({ record, attempt, start: BigInt(attempt.start) * ticks }));
    byStart.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.record - b.record);
    cache.set(key, { scale: page.scale, byStart });
  } else {
    cache.set(key, false);
  }
  if (cache.size > maximumScopes) cache.delete(cache.keys().next().value!);
  return { page };
}
