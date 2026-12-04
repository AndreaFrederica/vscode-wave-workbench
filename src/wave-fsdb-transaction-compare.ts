// SPDX-License-Identifier: MPL-2.0

import { resolve } from "node:path";
import type { Json } from "./decoder-runtime/types";
import type { BackendProtocol } from "./shared/protocol";
import {
  readVerificationEvents,
  type VerificationBackend,
  type VerificationEvent,
} from "./verification-events";
import { compareTransactionRecords } from "./wave-transaction-compare";
import { femtosecondsPerTick } from "./wave-time";
import { assertFsdbRecordingIdentity, inspectFsdbRecording, isFsdb } from "./fsdb-recording";

type Selection = {
  path: string;
  stream: string;
  start?: string;
  end?: string;
  scale?: string;
};
type RelationIdentity = {
  name: string;
  direction: "master" | "slave";
  referenceStream: string;
  candidateStream: string;
  attributes: string[];
  candidateAttributes?: string[];
};
type NativeRecord = NonNullable<VerificationEvent["nativeTransaction"]>;
type Relation =
  BackendProtocol["fsdbTransactions"]["result"]["relations"][number];
type RelatedRecord = { relation: Relation; endpoint: NativeRecord };

function selection(workspace: string, value: unknown): Selection {
  const input = value as Partial<Selection> | undefined;
  if (
    typeof input?.path !== "string" ||
    !isFsdb(input.path) ||
    typeof input.stream !== "string" ||
    !input.stream
  )
    throw Error(
      "Select an FSDB file and an exact transaction stream for each side.",
    );
  if (input.start !== undefined || input.end !== undefined) {
    if (
      typeof input.start !== "string" ||
      typeof input.end !== "string" ||
      !/^\d{1,20}$/.test(input.start) ||
      !/^\d{1,20}$/.test(input.end) ||
      BigInt(input.start) >= BigInt(input.end)
    )
      throw Error(
        "Transaction windows require a start tick and a greater exclusive end tick.",
      );
  }
  if (input.scale !== undefined && typeof input.scale !== "string")
    throw Error("Transaction window scale must be a waveform timescale.");
  return {
    path: resolve(workspace, input.path),
    stream: input.stream,
    start: input.start,
    end: input.end,
    scale: input.scale,
  };
}

function relationIdentity(value: unknown): RelationIdentity | undefined {
  if (value === undefined) return undefined;
  const rule = value as Partial<RelationIdentity> | null;
  const validNames = (names: unknown): names is string[] =>
    Array.isArray(names) &&
    names.length > 0 &&
    names.length <= 16 &&
    names.every((name) => typeof name === "string" && name.length > 0);
  if (
    !rule ||
    typeof rule.name !== "string" ||
    !rule.name ||
    (rule.direction !== "master" && rule.direction !== "slave") ||
    typeof rule.referenceStream !== "string" ||
    !rule.referenceStream ||
    typeof rule.candidateStream !== "string" ||
    !rule.candidateStream ||
    !validNames(rule.attributes) ||
    (rule.candidateAttributes !== undefined &&
      (!validNames(rule.candidateAttributes) ||
        rule.candidateAttributes.length !== rule.attributes.length))
  )
    throw Error(
      "Specify a relation name, direction, target streams and paired target attribute names.",
    );
  return rule as RelationIdentity;
}

function attributes(record: NativeRecord): Record<string, Json> {
  // Repeated and unavailable attributes cannot establish an identity.
  const values = new Map<string, Json>();
  for (const { name, format, value } of record.attributes)
    values.set(
      name,
      format === "unavailable" || values.has(name) ? null : [format, value],
    );
  return Object.fromEntries(values);
}

async function readStream(
  selected: Selection,
  limit: number,
  backend: VerificationBackend,
  operation: AbortSignal,
  snapshot: Awaited<ReturnType<typeof inspectFsdbRecording>>,
  captureRange: boolean,
  target?: { stream: string; names: string[]; rule: RelationIdentity },
  rename: ReadonlyMap<string, string> = new Map(),
  compareRecordedEnd = false,
) {
  const { path, stream, start, end, scale } = selected;
  const identity = snapshot?.identity;
  const read = async (
    stream: string,
    window?: { start: string; end: string },
    captureFsdbRange = false,
  ) => {
    const result = await readVerificationEvents(
      path,
      {
        backend,
        limit,
        kind: "transaction",
        recordingIdentity: identity,
        captureFsdbRange,
        ...(window && { scale }),
        transactionQuery: { stream, ...window },
      },
      operation,
    );
    if (
      !result.coverage ||
      !("transactionStreams" in result) ||
      !result.transactionStreams?.includes(stream)
    )
      throw Error("FSDB transaction stream not found: " + stream);
    return result;
  };
  const primary = read(
    stream,
    start !== undefined && end !== undefined ? { start, end } : undefined,
    captureRange,
  );
  const [recording, related] = await Promise.all([
    primary,
    target &&
      (target.stream === stream && start === undefined
        ? primary
        : read(target.stream)),
  ]);
  const targets = new Map<string, NativeRecord>();
  for (const { nativeTransaction } of related?.events ?? [])
    if (nativeTransaction) targets.set(nativeTransaction.id, nativeTransaction);
  const links = new Map<string, Map<string, Relation>>();
  const failedLookup = new Set<string>();
  if (target) {
    const { name, direction } = target.rule;
    const other = direction === "master" ? "slave" : "master";
    const owners = new Set(
      recording.events.flatMap(({ nativeTransaction }) =>
        nativeTransaction?.category === "transaction"
          ? [nativeTransaction.id]
          : [],
      ),
    );
    for (const relation of recording.relations ?? []) {
      if (relation.name !== name || !owners.has(relation[direction])) continue;
      const owned = links.get(relation[direction]) ?? new Map();
      owned.set(relation[other], relation);
      links.set(relation[direction], owned);
    }
    if (
      related?.truncated ||
      related?.invalid ||
      related?.coverage?.finalized === false
    ) {
      const pending = [
        ...new Set([...links.values()].flatMap((owned) => [...owned.keys()])),
      ].filter((id) => !targets.has(id));
      let next = 0;
      const accept = (endpoint: NativeRecord) => {
        if (endpoint.stream === target.stream) targets.set(endpoint.id, endpoint);
      };
      const batchSize = 512;
      while (next < pending.length) {
        const ids = pending.slice(next, next + batchSize);
        operation.throwIfAborted();
        const result = await readVerificationEvents(
          path,
          { backend, kind: "transaction", limit: ids.length, recordingIdentity: identity, transactionQuery: { ids } },
          operation,
        );
        // Older backends ignore the list. Use the established individual lookup there.
        if (!("idBatchApplied" in result) || !result.idBatchApplied) break;
        for (const event of result.events)
          if (event.nativeTransaction && result.coverage?.finalized) accept(event.nativeTransaction);
        for (const id of result.coverage?.finalized ? result.missingTransactionIds ?? ids : ids)
          failedLookup.add(id);
        next += ids.length;
      }
      const lookup = async () => {
        while (next < pending.length) {
          const id = pending[next++];
          operation.throwIfAborted();
          try {
            const result = await readVerificationEvents(
              path,
              {
                backend,
                kind: "transaction",
                recordingIdentity: identity,
                transactionQuery: { id },
              },
              operation,
            );
            const endpoint = result.events[0]?.nativeTransaction;
            if (endpoint?.id === id && result.coverage?.finalized !== false) {
              accept(endpoint);
              continue;
            }
          } catch {
            operation.throwIfAborted();
          }
          failedLookup.add(id);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(pending.length - next, 4) }, lookup),
      );
    }
  }
  await assertFsdbRecordingIdentity(path, identity);
  const unresolved: { id: string; reason: string; endpointIds?: string[] }[] =
    [];
  const mappedNames = new Set(rename.values());
  // Preserve native record order for transactions that share a begin time.
  const transactions = [...recording.events].sort((a, b) => a.record - b.record).flatMap(
    ({ nativeTransaction: native, nativeTime: time }) => {
      operation.throwIfAborted();
      if (!native || !time || native.category !== "transaction") return [];
      const recorded = attributes(native);
      const fields: Record<string, Json> = Object.fromEntries([
        ...Object.entries(recorded).filter(([name]) => !mappedNames.has(name)),
        ...[...rename].flatMap(([from, to]) =>
          Object.hasOwn(recorded, from)
            ? ([[to, recorded[from]]] as const)
            : [],
        ),
      ]);
      let relatedIdentity: Json = null;
      let relatedRecords: RelatedRecord[] | undefined;
      if (target) {
        const endpoints = links.get(native.id);
        relatedRecords = [...(endpoints ?? [])].flatMap(([id, relation]) => {
          const endpoint = targets.get(id);
          return endpoint ? [{ relation, endpoint }] : [];
        });
        const tuples = relatedRecords.map(({ endpoint }) => {
          const values = attributes(endpoint);
          return target.names.map((name) =>
            Object.hasOwn(values, name) ? values[name] : null,
          );
        });
        const unreadable = [...(endpoints?.keys() ?? [])].filter((id) =>
          failedLookup.has(id),
        );
        const reason =
          recording.truncated || recording.coverage?.finalized === false
            ? "incompleteRelations"
            : unreadable.length
              ? "unreadableEndpoint"
              : !tuples.length
                ? "missingEndpoint"
                : tuples.some((tuple) => tuple.includes(null))
                  ? "missingAttribute"
                  : undefined;
        if (reason) {
          const endpointIds = [
            ...relatedRecords.map(({ endpoint }) => endpoint.id),
            ...unreadable,
          ];
          unresolved.push({
            id: native.id,
            reason,
            ...(endpointIds.length && { endpointIds }),
          });
        } else {
          relatedIdentity = tuples.length === 1 ? tuples[0] : tuples;
        }
      }
      return [
        {
          start: time.start,
          end: time.end ?? null,
          label: native.label,
          fields,
          native,
          relatedRecord:
            relatedRecords?.length === 1 ? relatedRecords[0] : undefined,
          relatedRecords:
            relatedRecords && relatedRecords.length > 1
              ? relatedRecords
              : undefined,
          relatedIdentity,
        },
      ];
    },
  );
  const warnings: string[] = [];
  if (recording.truncated)
    warnings.push(stream + " exceeded the transaction or relation limit.");
  if (recording.invalid)
    warnings.push(stream + " contains unreadable transaction records.");
  if (!recording.coverage?.finalized)
    warnings.push(stream + " is not finalized.");
  if (failedLookup.size)
    warnings.push(
      failedLookup.size + " related transaction IDs could not be read.",
    );
  const range = recording.coverage && "recordingRange" in recording.coverage ? recording.coverage.recordingRange : undefined;
  const transactionRanges = recording.coverage && "transactionRanges" in recording.coverage
    ? recording.coverage.transactionRanges : undefined;
  const ranges = transactionRanges ?? (range ? [range] : undefined);
  let recordingEndFs = range && compareRecordedEnd && recording.coverage?.finalized ? BigInt(range.endFs) : undefined;
  if (recordingEndFs === undefined && identity && compareRecordedEnd && recording.coverage?.finalized &&
      transactions.some(record => record.end === null)) {
    const reader = backend(path);
    const dispose = () => reader.dispose();
    operation.addEventListener("abort", dispose, { once: true });
    try {
      operation.throwIfAborted();
      const meta = await reader.request("open", { path });
      await assertFsdbRecordingIdentity(path, identity);
      recordingEndFs = BigInt(meta.end) * femtosecondsPerTick(meta.scale);
    } catch (error) {
      operation.throwIfAborted();
      warnings.push(stream + " could not read the recording end for unfinished transactions. " +
        (error instanceof Error ? error.message : String(error)));
    } finally {
      operation.removeEventListener("abort", dispose);
      dispose();
    }
  }
  return {
    transactions,
    unresolved,
    warnings,
    truncated: warnings.length > 0,
    scale: recording.coverage!.scaleFs + "fs",
    recordingEndFs,
    ranges,
    recordingIdentity: snapshot?.segmented ? identity : undefined,
  };
}

export async function compareFsdbTransactions(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  backend: VerificationBackend,
) {
  const reference = selection(workspace, args.reference);
  const candidate = selection(workspace, args.candidate);
  const { associationMode, caseSensitive, maxDifferences, stopMode, timingMode } = args;
  if (associationMode !== undefined && associationMode !== "identity" && associationMode !== "recordingOrder")
    throw Error("The association mode must be identity or recordingOrder.");
  const related = associationMode === "recordingOrder" ? undefined : relationIdentity(args.relationIdentity);
  if (caseSensitive !== undefined && typeof caseSensitive !== "boolean")
    throw Error("Case sensitivity must be true or false.");
  if (stopMode !== undefined && stopMode !== "strict" && stopMode !== "verdi")
    throw Error("The difference stop mode must be strict or verdi.");
  if (timingMode !== undefined && timingMode !== "tolerance" && timingMode !== "verdi")
    throw Error("The timing mode must be tolerance or verdi.");
  if (
    maxDifferences !== undefined &&
    (typeof maxDifferences !== "number" ||
      !Number.isSafeInteger(maxDifferences) ||
      maxDifferences < 1)
  )
    throw Error("The difference limit must be a positive integer.");
  const limit = args.limit ?? 10000;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100000
  )
    throw Error(
      "The FSDB transaction limit must be an integer between 1 and 100000.",
    );
  const map = args.attributeMap ?? {};
  if (typeof map !== "object" || Array.isArray(map))
    throw Error("Map reference attributes to candidate attributes by name.");
  const rename = new Map<string, string>();
  for (const [referenceName, candidateName] of Object.entries(map)) {
    if (
      !referenceName ||
      typeof candidateName !== "string" ||
      !candidateName ||
      rename.has(candidateName)
    )
      throw Error(
        "Map each candidate attribute to at most one reference attribute.",
      );
    rename.set(candidateName, referenceName);
  }
  const identity = args.identity ?? [];
  if (
    !Array.isArray(identity) ||
    identity.some(
      (name) => typeof name !== "string" || !name || name === "$related",
    )
  )
    throw Error("Specify transaction identity attribute names.");
  const compareRecordedEnd = associationMode === "recordingOrder" && timingMode === "verdi" &&
    args.compareStart === false && args.compareEnd !== false && Array.isArray(args.fields) && args.fields.length === 0;
  const [referenceSnapshot, candidateSnapshot] = await Promise.all([
    inspectFsdbRecording(reference.path), inspectFsdbRecording(candidate.path),
  ]);
  const captureRange = Boolean(referenceSnapshot?.segmented || candidateSnapshot?.segmented);
  const [left, right] = await Promise.all([
    readStream(
      reference,
      limit,
      backend,
      operation,
      referenceSnapshot,
      captureRange,
      related && {
        stream: related.referenceStream,
        names: related.attributes,
        rule: related,
      },
      undefined,
      compareRecordedEnd,
    ),
    readStream(
      candidate,
      limit,
      backend,
      operation,
      candidateSnapshot,
      captureRange,
      related && {
        stream: related.candidateStream,
        names: related.candidateAttributes ?? related.attributes,
        rule: related,
      },
      rename,
      compareRecordedEnd,
    ),
  ]);
  const offset = BigInt(String(args.candidateOffsetFs ?? "0"));
  const covers = (side: typeof left, start: bigint, end: bigint) =>
    !side.ranges || side.ranges.some(range => start >= BigInt(range.startFs) && end <= BigInt(range.endFs));
  const retained = (side: typeof left, peer: typeof left, shift: bigint) => {
    if (!peer.ranges) return { side, outside: [] };
    const tickFs = femtosecondsPerTick(side.scale);
    const transactions: typeof side.transactions = [], outside: typeof side.transactions = [];
    for (const record of side.transactions) {
      const start = BigInt(record.start) * tickFs;
      const end = record.end === null ? start : BigInt(record.end) * tickFs;
      (covers(peer, start - shift, end - shift) ? transactions : outside).push(record);
    }
    return { side: { ...side, transactions }, outside };
  };
  const referenceRetained = retained(left, right, offset);
  const candidateRetained = retained(right, left, -offset);
  const mappedNames = new Set(rename.values());
  const fields = args.fields ?? [
    ...new Set([
      "$label",
      ...left.transactions.flatMap((record) => Object.keys(record.fields)),
      ...right.transactions.flatMap((record) =>
        Object.keys(record.fields).filter(
          (name) => !rename.has(name) || mappedNames.has(name),
        ),
      ),
    ]),
  ];
  const comparableAttribute = (value: Json): Json =>
    caseSensitive === false &&
    Array.isArray(value) &&
    value[0] === "text" &&
    typeof value[1] === "string"
      ? [value[0], value[1].toLowerCase()]
      : value;
  const compareField = (
    record: (typeof left.transactions)[number],
    name: string,
  ): Json => {
    if (name === "$label")
      return caseSensitive === false
        ? record.label.toLowerCase()
        : record.label;
    if (name === "$related") {
      const values = record.relatedIdentity;
      if (!Array.isArray(values)) return null;
      if (!record.relatedRecords) return values.map(comparableAttribute);
      return values
        .map((tuple) => (tuple as Json[]).map(comparableAttribute))
        .map((tuple) => JSON.stringify(tuple))
        .sort()
        .map((tuple) => JSON.parse(tuple) as Json);
    }
    return Object.hasOwn(record.fields, name)
      ? comparableAttribute(record.fields[name])
      : null;
  };
  const comparison = compareTransactionRecords(
    {
      ...args,
      fields,
      identity: related ? [...identity, "$related"] : identity,
    },
    referenceRetained.side,
    candidateRetained.side,
    operation,
    compareField,
    true,
  );
  if (related && (left.unresolved.length || right.unresolved.length)) {
    const unresolvedKeys = (side: typeof left) =>
      new Set(
        side.transactions
          .filter((record) => record.relatedIdentity === null)
          .map((record) =>
            JSON.stringify(identity.map((name) => compareField(record, name))),
          ),
      );
    const leftKeys = unresolvedKeys(left);
    const rightKeys = unresolvedKeys(right);
    for (const row of comparison.rows) {
      if (row.reference && row.candidate) continue;
      const record = row.reference ?? row.candidate;
      if (!record || row.differences[0] === "ambiguousIdentity") continue;
      const key = JSON.stringify(
        identity.map((name) => compareField(record, name)),
      );
      if ((row.reference ? rightKeys : leftKeys).has(key))
        row.differences[0] = "unresolvedRelationIdentity";
    }
  }
  const outside = referenceRetained.outside.length > 0 || candidateRetained.outside.length > 0;
  const explicitOutside = (selected: Selection, side: typeof left) => {
    if (!side.ranges || selected.start === undefined || selected.end === undefined) return false;
    const tickFs = femtosecondsPerTick(selected.scale ?? side.scale);
    return !covers(side, BigInt(selected.start) * tickFs, (BigInt(selected.end) - 1n) * tickFs);
  };
  const referenceOutside = explicitOutside(reference, left) || referenceRetained.outside.length > 0;
  const candidateOutside = explicitOutside(candidate, right) || candidateRetained.outside.length > 0;
  return {
    ...comparison,
    reference,
    candidate,
    referenceScale: left.scale,
    candidateScale: right.scale,
    ...(left.recordingIdentity || right.recordingIdentity ? {
      recordingIdentities: { reference: left.recordingIdentity, candidate: right.recordingIdentity },
    } : {}),
    ...(outside && { uncompared: {
      reference: [...(comparison.uncompared?.reference ?? []), ...referenceRetained.outside],
      candidate: [...(comparison.uncompared?.candidate ?? []), ...candidateRetained.outside],
    } }),
    ...(referenceOutside || candidateOutside ? {
      complete: false,
      warnings: {
        reference: [...comparison.warnings.reference, ...(referenceOutside ? ["Reference transactions or requested times extend beyond the retained recording range."] : [])],
        candidate: [...comparison.warnings.candidate, ...(candidateOutside ? ["Candidate transactions or requested times extend beyond the retained recording range."] : [])],
      },
    } : {}),
    relationIdentity: related,
    caseSensitive: caseSensitive !== false,
    ...(associationMode !== undefined && { associationMode }),
    ...(timingMode !== undefined && { timingMode }),
    association: associationMode === "recordingOrder"
      ? compareRecordedEnd ? "recording order and aligned end times"
        : args.compareStart !== false ? "recording order and aligned begin times" : "recording order"
      : related
      ? "recorded attributes and cross-stream relation endpoints"
      : "recorded attributes and aligned intervals",
    unresolvedRelations: {
      reference: left.unresolved,
      candidate: right.unresolved,
    },
  };
}
