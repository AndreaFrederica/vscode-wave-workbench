// SPDX-License-Identifier: MPL-2.0

import { parseWaveTick } from "./shared/wave-tick";
import type { TransactionKey } from "./wave-transaction-conditions";

class MinHeap<T> {
  private readonly entries: T[] = [];

  constructor(private readonly less: (a: T, b: T) => boolean) {}

  peek() { return this.entries[0]; }

  push(value: T) {
    const entries = this.entries;
    let index = entries.length;
    entries.push(value);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (!this.less(value, entries[parent])) break;
      entries[index] = entries[parent];
      index = parent;
    }
    entries[index] = value;
  }

  pop() {
    const entries = this.entries;
    const value = entries[0];
    const last = entries.pop();
    if (last === undefined || entries.length === 0) return value;
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= entries.length) break;
      if (child + 1 < entries.length && this.less(entries[child + 1], entries[child])) child++;
      if (!this.less(entries[child], last)) break;
      entries[index] = entries[child];
      index = child;
    }
    entries[index] = last;
    return value;
  }
}

function transactionIntervals(
  starts: readonly [string, TransactionKey | null][],
  ends: readonly [string, TransactionKey | null][],
) {
  const endKeys = new Map(ends);
  const tick = (key: TransactionKey | null | undefined) =>
    key?.[0] === "integer" ? parseWaveTick(key[1]) : undefined;
  const intervals = starts.map(([id, key]) => {
    const start = tick(key);
    const endKey = endKeys.get(id);
    const end = tick(endKey);
    if (start === undefined || (endKey !== null && (end === undefined || end < start)))
      throw Error("Cannot assign display rows with incomplete transaction timing.");
    return { id, start, end };
  });
  intervals.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  return intervals;
}

type Interval = ReturnType<typeof transactionIntervals>[number];

function releaseTick({ start, end }: Interval) {
  return end === start ? end + 1n : end;
}

function packDisplayRows(intervals: Interval[]) {
  const rows: Set<string>[] = [];
  const available = new MinHeap<number>((a, b) => a < b);
  const busy = new MinHeap<{ row: number; until: bigint }>((a, b) => a.until < b.until);
  for (const interval of intervals) {
    const { id, start } = interval;
    while (busy.peek() && busy.peek().until <= start) available.push(busy.pop().row);
    const row = available.pop() ?? rows.length;
    if (row === rows.length) rows.push(new Set());
    rows[row].add(id);
    const until = releaseTick(interval);
    if (until !== undefined) busy.push({ row, until });
  }
  return rows;
}

export function transactionDisplayRows(
  starts: readonly [string, TransactionKey | null][],
  ends: readonly [string, TransactionKey | null][],
  messageIds?: ReadonlySet<string>,
): Set<string>[] {
  const intervals = transactionIntervals(starts, ends);
  if (!messageIds?.size) return packDisplayRows(intervals);
  return [
    ...packDisplayRows(intervals.filter(({ id }) => !messageIds.has(id))),
    ...packDisplayRows(intervals.filter(({ id }) => messageIds.has(id))),
  ];
}

export function transactionHierarchyRows(
  starts: readonly [string, TransactionKey | null][],
  ends: readonly [string, TransactionKey | null][],
  parents: readonly [string, TransactionKey | null][],
  messageIds?: ReadonlySet<string>,
): { rows: Set<string>[]; rootCount: number; verdiRowCount: number } {
  if (messageIds?.size) {
    const hierarchy = transactionHierarchyRows(starts.filter(([id]) => !messageIds.has(id)), ends, parents);
    const messages = transactionDisplayRows(starts.filter(([id]) => messageIds.has(id)), ends);
    const includeMessageRow = messageIds.size === 1 && hierarchy.verdiRowCount === hierarchy.rows.length &&
      !parents.some(([id, key]) => key?.[1] &&
        (messageIds.has(id) || key[1].split(",").some(parent => messageIds.has(parent))));
    return { rows: [...hierarchy.rows, ...messages], rootCount: hierarchy.rootCount,
      verdiRowCount: hierarchy.verdiRowCount + (includeMessageRow ? messages.length : 0) };
  }
  const intervals = transactionIntervals(starts, ends);
  const byId = new Map(intervals.map((interval, index) => [interval.id, index]));
  const parentKeys = new Map(parents);
  const children = intervals.map(() => [] as number[]);
  let singleChain = true;
  const pending = intervals.map(({ id }, index) => {
    const entry = parentKeys.get(id);
    if (entry?.[0] !== "text" || !/^(?:-?\d+(?:,-?\d+)*)?$/.test(entry[1]))
      throw Error("Cannot assign hierarchy rows with incomplete parent transaction IDs.");
    const indices = new Set(entry[1].split(",").flatMap(parent => {
      const found = byId.get(parent);
      return found === undefined ? [] : [found];
    }));
    for (const parent of indices) children[parent].push(index);
    if (indices.size > 1) singleChain = false;
    return indices.size;
  });
  let chainRoot = false;
  for (const [index, descendants] of children.entries()) {
    if (descendants.length === 0) continue;
    if (!pending[index]) {
      if (chainRoot) singleChain = false;
      chainRoot = true;
    }
    const childIndex = descendants[0];
    const parent = intervals[index];
    const child = intervals[childIndex];
    if (descendants.length !== 1 || childIndex <= index || parent.end === undefined ||
        child.end === undefined || child.end === child.start)
      singleChain = false;
  }
  const rows = packDisplayRows(intervals.filter((_, index) => !pending[index]));
  const roots = rows.length;
  const ready = new MinHeap<number>((a, b) => a < b);
  const minimumRow = intervals.map(() => roots);
  function releaseChildren(index: number, row: number) {
    for (const child of children[index]) {
      minimumRow[child] = Math.max(minimumRow[child], row + 1);
      if (--pending[child] === 0) ready.push(child);
    }
  }
  let placed = 0;
  for (const [row, ids] of rows.entries()) {
    placed += ids.size;
    for (const id of ids) releaseChildren(byId.get(id)!, row);
  }

  // Store the earliest release tick in each row range. Leaf transactions can
  // reuse a row until that row has held a transaction with children.
  const size = 2 ** Math.ceil(Math.log2(Math.max(1, intervals.length)));
  const anyRelease = new Array<bigint | undefined>(size * 2);
  const leafRelease = new Array<bigint | undefined>(size * 2);
  const hasParent = new Set<number>();
  function updateRelease(tree: (bigint | undefined)[], row: number, value: bigint | undefined) {
    let node = size + row;
    tree[node] = value;
    while (node > 1) {
      node = Math.floor(node / 2);
      const left = tree[node * 2];
      const right = tree[node * 2 + 1];
      tree[node] = left === undefined || (right !== undefined && right < left) ? right : left;
    }
  }
  function firstAvailable(
    tree: (bigint | undefined)[], first: number, tick: bigint, node: number, start: number, end: number,
  ): number | undefined {
    const release = tree[node];
    if (end <= first || release === undefined || release > tick) return;
    if (end - start === 1) return start;
    const middle = (start + end) / 2;
    return firstAvailable(tree, first, tick, node * 2, start, middle) ??
      firstAvailable(tree, first, tick, node * 2 + 1, middle, end);
  }
  while (ready.peek() !== undefined) {
    const index = ready.pop()!;
    const interval = intervals[index];
    const parent = children[index].length > 0;
    const tree = parent ? anyRelease : leafRelease;
    const row = firstAvailable(tree, minimumRow[index], interval.start, 1, 0, size) ?? rows.length;
    if (row === rows.length) rows.push(new Set());
    rows[row].add(interval.id);
    placed++;
    if (parent) hasParent.add(row);
    const until = releaseTick(interval);
    updateRelease(anyRelease, row, until);
    updateRelease(leafRelease, row, hasParent.has(row) ? undefined : until);
    releaseChildren(index, row);
  }
  if (placed !== intervals.length) throw Error("Cannot assign hierarchy rows for cyclic parent transactions.");
  // The native samples for a single chain use one row per descendant in
  // recorded order. Branching hierarchies can use a different order in Verdi.
  return { rows, rootCount: roots, verdiRowCount: singleChain && chainRoot ? rows.length : roots };
}
