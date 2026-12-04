// SPDX-License-Identifier: MPL-2.0

import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { Event, EventEmitter } from "vscode";
import type { DecodeResult, DecoderTransaction } from "./decoder-runtime/types";
import {
  linkVerificationTransactions,
  type readVerificationEvents,
  type TransactionVerification,
} from "./verification-events";
import { protocolTransactionKey } from "./shared/protocol-transaction-key";

export function protocolNativeSelectionPairs(
  transactions: DecoderTransaction[],
  verification: Pick<TransactionVerification, "events" | "links">,
) {
  const nativeIds = new Map(
    verification.events.flatMap((event) =>
      event.nativeTransaction
        ? [[event.record, event.nativeTransaction.id] as const]
        : [],
    ),
  );
  const candidates = new Map<number, Set<string>>();
  const keys = transactions.map(protocolTransactionKey);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  for (const link of verification.links) {
    const id = nativeIds.get(link.record);
    if (id === undefined) continue;
    for (const index of link.candidates) {
      const ids = candidates.get(index) ?? new Set<string>();
      ids.add(id);
      candidates.set(index, ids);
    }
  }
  return verification.links.flatMap((link) => {
    const id = nativeIds.get(link.record);
    const [index] = link.candidates;
    const key = keys[index];
    if (
      link.status !== "linked" ||
      id === undefined ||
      !key ||
      repeated.has(key) ||
      candidates.get(index)?.size !== 1
    )
      return [];
    return [{ id, key, transaction: transactions[index] }];
  });
}

export type ProtocolSelection = { key: string; start: string; end: string };

type TransactionRead = Awaited<ReturnType<typeof readVerificationEvents>>;
type TransactionQuery = { id: string } | { start: string; end: string };

export async function resolveProtocolSelection(
  selection: ProtocolSelection | { id: string },
  waveform: { start: bigint; end: bigint },
  fields: Record<string, string>,
  tolerance: bigint,
  decode: (start: string, end: string) => Promise<DecodeResult>,
  read: (query?: TransactionQuery) => Promise<TransactionRead>,
  operation: AbortSignal,
) {
  async function decodedBetween(start: bigint, end: bigint) {
    const first = start > waveform.start ? start : waveform.start;
    const last = end < waveform.end ? end : waveform.end;
    if (first >= last) return;
    const result = await decode(String(first), String(last));
    if (!result.truncated) return result.transactions;
  }
  async function nativeEvents(query?: TransactionQuery) {
    const result = await read(query);
    if (result.truncated || result.invalid || result.coverage?.finalized === false) return;
    const events = result.events.filter(event => event.nativeTransaction?.category === "transaction");
    if (events.every(event => event.tick !== undefined)) return events;
  }
  async function nativeCandidates(transaction: DecoderTransaction) {
    // A native end on the lower boundary can still match. The FSDB time
    // query excludes intervals ending exactly on its lower boundary.
    const lower = BigInt(transaction.start) - tolerance;
    const upper = BigInt(transaction.end) + tolerance;
    if (upper > 0xffffffffffffffffn) return nativeEvents();
    return nativeEvents({ start: String(lower > 0n ? lower - 1n : 0n), end: String(upper) });
  }
  const correlate = (
    events: TransactionRead["events"], transactions: DecoderTransaction[],
  ) => linkVerificationTransactions(events, transactions, fields, tolerance, operation);

  let event;
  let events;
  if ("id" in selection) {
    [event] = await nativeEvents({ id: selection.id }) ?? [];
  } else {
    const transactions = await decodedBetween(BigInt(selection.start) - 1n, BigInt(selection.end) + 1n);
    const matching = transactions?.filter(transaction => protocolTransactionKey(transaction) === selection.key);
    if (matching?.length !== 1) return;
    events = await nativeCandidates(matching[0]);
    if (!events) return;
    const links = correlate(events, matching).filter(link => link.status === "linked");
    if (links.length !== 1) return;
    event = events.find(candidate => candidate.record === links[0].record);
  }
  const native = event?.nativeTransaction;
  if (!event?.tick || !native) return;
  const transactions = await decodedBetween(
    BigInt(event.tick) - tolerance,
    BigInt(event.endTick ?? event.tick) + tolerance + 1n,
  );
  if (!transactions) return;
  const [link] = correlate([event], transactions);
  if (link?.status !== "linked") return;
  const transaction = transactions[link.candidates[0]];
  const key = protocolTransactionKey(transaction);
  if ("key" in selection && key !== selection.key) return;
  events ??= await nativeCandidates(transaction);
  if (!events) return;
  return protocolNativeSelectionPairs(transactions, {
    events,
    links: correlate(events, transactions),
  }).find(pair => pair.id === native.id && pair.key === key);
}

export type TransactionSelection = {
  recording: string;
  id: string;
  origin?: symbol;
};
export type TransactionSelectionChannel = EventEmitter<TransactionSelection>;

export function transactionRecording(file: string, identity?: string) {
  if (identity) return `virtual:${identity}`;
  const version = statSync(file, { bigint: true, throwIfNoEntry: false });
  return version && version.ino !== 0n
    ? [version.dev, version.ino, version.size, version.mtimeNs].join("/")
    : resolve(file);
}

export function selectTransaction(
  channel: TransactionSelectionChannel,
  recording: string,
  id: string,
  origin?: symbol,
) {
  channel.fire({ recording, id, origin });
}

export function onTransactionSelected(
  event: Event<TransactionSelection>,
  recording: string,
  origin: symbol,
  apply: (id: string) => void,
) {
  return event((selection) => {
    if (selection.recording === recording && selection.origin !== origin)
      apply(selection.id);
  });
}
