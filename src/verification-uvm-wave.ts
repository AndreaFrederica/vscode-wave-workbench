// SPDX-License-Identifier: MPL-2.0

import type { Backend } from "./backend";
import type { Metadata, Signal } from "./shared/protocol";
import type { VerificationEvent } from "./verification-events";
import { femtosecondsPerTick } from "./wave-time";

export async function recordedUvmObjectMembers(
  backend: Backend, metadata: Metadata, event: VerificationEvent, operation: AbortSignal,
) {
  const { uvmSequence: sequence, nativeTime: time } = event;
  if (!sequence || !time || !/^[\w$]+(?:::[\w$]+)*$/.test(sequence.className)) return;
  const classPath = sequence.className.replaceAll("::", ".");
  const instance = classPath.slice(classPath.lastIndexOf(".") + 1) + "@" + sequence.objectId;
  const prefix = `$object_root.${classPath}.${instance}.`;
  const scale = femtosecondsPerTick(metadata.scale);
  const sourceScale = BigInt(time.scaleFs);
  const first = (BigInt(time.start) * sourceScale + scale - 1n) / scale;
  const last = time.end === undefined ? BigInt(metadata.end) : BigInt(time.end) * sourceScale / scale;
  const start = first > BigInt(metadata.start) ? first : BigInt(metadata.start);
  const end = last < BigInt(metadata.end) ? last : BigInt(metadata.end);
  if (start > end) return;

  const members = new Map<string, Signal>();
  let offset = 0;
  for (;;) {
    operation.throwIfAborted();
    const { signals, total } = await backend.request("search", { query: prefix, startsWith: true, offset, limit: 512 });
    for (const signal of signals) {
      if (signal.supported && (signal.scope + ".").startsWith(prefix)) members.set(signal.id, signal);
    }
    offset += signals.length;
    if (!signals.length || offset >= total) break;
  }
  // Only the inherited uvm_object identity identifies the runtime object, not an arbitrary member with the same name.
  const identities = [...members.values()].filter(field => field.name === "m_inst_id" && !field.real && !field.text &&
    /^(?:super\.)*super$/.test(field.scope.slice(prefix.length)));
  if (identities.length !== 1) return;
  const [identity] = identities;
  operation.throwIfAborted();
  const evidence = (await backend.request("query", {
    signals: [identity.id], start: String(start), end: String(end), limit: 64, preserveSameTick: true,
  }))[identity.id];
  operation.throwIfAborted();
  if (!evidence?.events.length || evidence.truncated || evidence.events.some(([, value]) =>
    !/^[01]+$/.test(value) || BigInt("0b" + value) !== BigInt(sequence.runtimeId))) return;
  const signals = [...members.values()].map(signal => ({
    ...signal,
    group: sequence.className + " @" + sequence.objectId,
    displayName: (signal.scope + "." + signal.name).slice(prefix.length),
  }));
  return { signals, start: String(start) };
}
