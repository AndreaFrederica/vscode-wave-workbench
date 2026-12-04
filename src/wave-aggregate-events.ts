// SPDX-License-Identifier: MPL-2.0

import { vhdlAggregateValue, type ComparisonArray } from "./wave-compare-array";
import { readSignalEventRecords, type CompareSource } from "./wave-compare";

type MemberEvent = { value: string; sequence?: number; traceOrder?: number };

function fourState(value: string) {
  return value.replace(/[ux01zwlh-]/gi, bit => "xx01zx01x"["ux01zwlh-".indexOf(bit.toLowerCase())]);
}

export async function readVhdlAggregateTick(
  source: CompareSource,
  members: ComparisonArray["members"],
  tick: bigint,
  operation: AbortSignal,
  recordedOrder: boolean,
) {
  if (!source.meta.supportsOrderedHistory)
    throw Error("The waveform reader has no ordered aggregate history.");
  const histories: { held?: string; events: MemberEvent[] }[] = [];
  let eventCount = 0;
  for (let offset = 0; offset < members.length; offset += 32) {
    histories.push(...await Promise.all(members.slice(offset, offset + 32).map(async member => {
      const events: MemberEvent[] = [];
      let held: string | undefined;
      let traceOrder = 0;
      for await (const [time, value, sequence] of readSignalEventRecords(
        source, member, tick, tick, operation, true, 4096, recordedOrder && source.meta.supportsEventSequence,
      )) {
        if (value.length !== member.width || !/^[ux01zwlh-]+$/i.test(value))
          throw Error("The aggregate member has an unsupported recorded logic value.");
        if (time < tick) {
          held = value;
        } else {
          const previous = events.at(-1)?.value ?? held;
          if (value.toLowerCase() === previous?.toLowerCase()) continue;
          if (++eventCount > 100000) throw Error("Too many aggregate changes at the reported tick.");
          const changesTraceValue = previous !== undefined && fourState(previous) !== fourState(value);
          events.push({
            value,
            sequence: typeof sequence === "number" ? sequence : undefined,
            traceOrder: changesTraceValue ? ++traceOrder : undefined,
          });
        }
      }
      if (held === undefined && (tick !== BigInt(source.meta.start) || !events.length))
        throw Error("The waveform has no recorded value entering the tick for " + member.scope + "." + member.name + ".");
      return { held, events };
    })));
  }
  const bySequence = histories.flatMap(({ events }, index) => events.map(
    ({ sequence }, position) => ({ sequence, index, position }),
  ));
  const changedMembers = histories.filter(({ events }) => events.length);
  if (recordedOrder && changedMembers.length > 1) {
    // FSDB sequence numbers order changes across signals within the same tick.
    const sequenceSet = new Set(bySequence.map(({ sequence }) => sequence));
    if (!source.meta.supportsEventSequence || sequenceSet.has(undefined) || sequenceSet.size !== bySequence.length ||
        changedMembers.some(({ events }) => events.some((event, index) =>
          index > 0 && event.sequence! <= events[index - 1].sequence!)))
      throw Error("The recording does not establish the order between changing aggregate members.");
    bySequence.sort((a, b) => a.sequence! - b.sequence!);
  }
  const rounds = Math.max(...histories.map(({ events }) => events.length), 0);
  const initialSample = histories.some(({ held }) => held === undefined);

  function* samples() {
    const values = histories.map(({ held }) => held);
    const orders = histories.map(() => 0);
    let previous: string | undefined;
    let order = 0;
    const last = recordedOrder ? bySequence.length : rounds;
    for (let index = 0; index <= last; index++) {
      if (index) {
        operation.throwIfAborted();
        if (recordedOrder) {
          const change = bySequence[index - 1];
          values[change.index] = histories[change.index].events[change.position].value;
          orders[change.index] = change.position + 1;
        } else {
          for (const [member, { events }] of histories.entries()) {
            const change = events[index - 1];
            if (change) {
              values[member] = change.value;
              orders[member] = index;
            }
          }
        }
      }
      if (values.some(value => value === undefined)) continue;
      const compared = vhdlAggregateValue(values.join(""));
      // Workbench comparison consumes distinct encoded values after pairing member ordinals.
      if (!recordedOrder && compared === previous) continue;
      previous = compared;
      yield {
        order: recordedOrder ? index : order++ + Number(initialSample),
        sequence: recordedOrder && index ? bySequence[index - 1].sequence : undefined,
        compared,
        memberValues: () => values.map((value, member) => ({
          value: value!,
          order: orders[member],
          traceOrder: orders[member] ? histories[member].events[orders[member] - 1].traceOrder : 0,
        })),
      };
    }
  }
  return samples();
}
