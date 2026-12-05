// SPDX-License-Identifier: MPL-2.0

import type { BackendProtocol } from "./shared/protocol";
import { femtosecondsPerTick } from "./wave-time";
import { validTransactionId } from "./shared/fsdb-reference";

type Query = NonNullable<BackendProtocol["fsdbTransactions"]["args"]["transactionQuery"]>;
type Result = BackendProtocol["fsdbTransactions"]["result"];
export type TransactionSegment = { index: number; path: string; catalog: Result };
const maxRows = 10000;

export async function readSegmentedTransactions(
  segments: TransactionSegment[], query: Query, requestedLimit: number | undefined,
  read: (path: string, query: Query, limit: number) => Promise<Result>,
): Promise<Result> {
  const unit = (scale: string) => femtosecondsPerTick(scale.replace(/^(\d+)\s*([mupnf])$/, "$1$2s"));
  const gcd = (a: bigint, b: bigint) => {
    while (b) [a, b] = [b, a % b];
    return a;
  };
  const scale = segments.reduce((scale, segment) => gcd(scale, unit(segment.catalog.scale)), 0n);
  const streams = [...new Set(segments.flatMap(segment => segment.catalog.streams))].sort();
  const result: Result = {
    scale: `${scale}fs`, streams, transactions: [], relations: [],
    visited: 0, unreadable: 0, truncated: false,
    finalized: segments.every(segment => segment.catalog.finalized),
  };
  if (query.stream !== undefined && !streams.includes(query.stream))
    throw Error("FSDB transaction stream not found: " + query.stream);
  if (query.streamsOnly) {
    result.relationNames = [...new Set(segments.flatMap(segment => segment.catalog.relationNames ?? []))].sort();
    return result;
  }
  if (query.overviewBins !== undefined)
    result.overviewSemantics = query.overviewMode ?? "transaction-start";

  const lookups = query.ids ?? (query.id === undefined ? undefined : [query.id]);
  const bySegment = new Map<number, string[]>();
  if (lookups) {
    if ((query.id !== undefined && query.ids !== undefined) || !lookups.length || lookups.length > 512 ||
        new Set(lookups).size !== lookups.length || query.stream !== undefined || query.start !== undefined ||
        query.end !== undefined || query.offset !== undefined || query.overviewBins !== undefined || query.orderKey !== undefined)
      throw Error("Specify 1 to 512 distinct transaction IDs without a window or stream filter.");
    for (const id of lookups) {
      if (!validTransactionId(id) || !id.includes(":"))
        throw Error("Use the recording's segment-qualified transaction ID, for example 2:0.");
      const [slot, native] = id.split(":");
      const index = Number(slot);
      const ids = bySegment.get(index) ?? [];
      ids.push(native);
      bySegment.set(index, ids);
    }
    result.idBatchApplied = query.ids !== undefined;
  }
  const limit = Math.max(1, Math.min(maxRows, requestedLimit ?? maxRows));
  let skip = query.offset ?? 0;
  if (!Number.isSafeInteger(skip) || skip < 0 || (query.offset !== undefined &&
      (query.start === undefined || query.end === undefined || query.overviewBins !== undefined || query.orderKey !== undefined)))
    throw Error("A transaction offset requires a detail window.");
  if (query.offset !== undefined) result.offset = query.offset;
  if (query.orderKey !== undefined) result.orderKeys = [];

  for (const segment of segments) {
    const nativeIds = bySegment.get(segment.index);
    if ((lookups && !nativeIds) || (query.stream && !segment.catalog.streams.includes(query.stream))) continue;
    const qualify = (id: string) => `${segment.index}:${id}`;
    const local: Query = { ...query, offset: undefined };
    if (query.start !== undefined || query.end !== undefined) local.scaleFs ??= String(scale);
    if (nativeIds) {
      local.id = query.id === undefined ? undefined : nativeIds[0];
      local.ids = query.ids === undefined ? undefined : nativeIds;
    }
    let offset = 0;
    for (;;) {
      // Count and skip native rows a page at a time, including across segment boundaries.
      const remaining = limit - (result.orderKeys?.length ?? result.transactions.length);
      const take = nativeIds ? nativeIds.length : Math.min(maxRows, Math.max(1, remaining + skip));
      if (query.offset !== undefined) local.offset = offset;
      const page = await read(segment.path, local, take);
      result.visited += page.visited;
      result.unreadable += page.unreadable;
      result.finalized &&= page.finalized;
      if (query.overviewBins !== undefined) {
        if (!page.overview?.length || (result.overview && page.overview.length !== result.overview.length))
          throw Error("The FSDB reader returned incompatible transaction overview bins.");
        result.overview ??= Array(page.overview.length).fill(0);
        page.overview.forEach((value, index) => { result.overview![index] += value; });
        result.truncated ||= page.truncated;
        break;
      }
      if (query.ids && !page.idBatchApplied) throw Error("This FSDB backend does not support segment-qualified batch lookup.");
      const ratio = unit(page.scale) / scale;
      const ticks = (value: string) => String(BigInt(value) * ratio);
      if (result.orderKeys) {
        if (!page.orderKeys) throw Error("The FSDB reader did not return transaction sort keys.");
        result.orderKeys.push(...page.orderKeys.slice(0, remaining).map(([id, value]): NonNullable<Result["orderKeys"]>[number] => {
          if (value && (query.orderKey === "start" || query.orderKey === "end")) value = [value[0], ticks(value[1])];
          if (value && query.orderKey === "parents" && value[1]) value = [value[0], value[1].split(",").map(qualify).join(",")];
          return [qualify(id), value];
        }));
        result.truncated ||= page.truncated || page.orderKeys.length > remaining;
        break;
      }
      const skipped = Math.min(skip, page.transactions.length);
      skip -= skipped;
      const selected = page.transactions.slice(skipped, skipped + remaining);
      result.transactions.push(...selected.map(row => ({ ...row, id: qualify(row.id),
        segment: { index: segment.index, path: segment.path, nativeId: row.id },
        start: ticks(row.start), end: row.end === null ? null : ticks(row.end),
      })));
      const ids = new Set(selected.map(row => row.id));
      result.relations.push(...page.relations.filter(link => ids.has(link.master) || ids.has(link.slave))
        .map(link => ({ ...link, master: qualify(link.master), slave: qualify(link.slave) })));
      if (query.offset !== undefined && page.truncated && (skip > 0 || result.transactions.length < limit)) {
        if (!page.transactions.length || page.offset !== offset)
          throw Error("The FSDB reader could not page the physical transaction segment.");
        offset += page.transactions.length;
        continue;
      }
      result.truncated ||= page.truncated || page.transactions.length > skipped + remaining;
      if (page.transactionDetailsComplete === false) result.transactionDetailsComplete = false;
      break;
    }
  }
  if (query.id !== undefined && !result.transactions.length)
    throw Error("FSDB transaction ID not found or unreadable: " + query.id);
  return result;
}
