// SPDX-License-Identifier: MPL-2.0

import {
  digitalValue,
  findComparisonSignal,
  readSignalEvents,
  type CompareSource,
  type NativeChangeEvidence,
} from "./wave-compare";

import { readVhdlAggregateTick } from "./wave-aggregate-events";

export async function recordedChangeMatches(
  source: CompareSource,
  descriptor: Awaited<ReturnType<typeof findComparisonSignal>>,
  tick: bigint,
  value: string,
  operation: AbortSignal,
): Promise<NativeChangeEvidence> {
  const expected = value.toLowerCase();
  if (!descriptor.supported || descriptor.real || !/^[01xz]+$/.test(expected) || expected.length !== descriptor.width)
    return { status: "unavailable", reason: "The report value is not a full digital value for the waveform signal." };
  if (descriptor.vhdlAggregate && descriptor.members) {
    const samples = await readVhdlAggregateTick(source, descriptor.members, tick, operation, true);
    const orders = [];
    for (const sample of samples)
      if (sample.compared === expected) orders.push(sample.order);
    if (orders.length > 1) return { status: "ambiguous", orders };
    if (orders.length === 1) return { status: "matched", order: orders[0] };
    return { status: "valueNotRecorded" };
  }
  let previous: string | undefined;
  let order = 0;
  let seen = false;
  const matches: number[] = [];
  for await (const [eventTick, raw] of readSignalEvents(source, descriptor, tick, tick, operation, true)) {
    const observed = digitalValue(raw, descriptor);
    if (observed === undefined)
      return { status: "unavailable", reason: "The waveform has an unsupported value at the reported tick." };
    if (eventTick < tick) {
      previous = observed;
      continue;
    }
    if (!seen) {
      if (previous === undefined)
        return { status: "unavailable", reason: "The waveform has no recorded value before the reported tick." };
      if (previous === expected) matches.push(0);
      seen = true;
    }
    if (observed !== previous) {
      order++;
      if (observed === expected) matches.push(order);
    }
    previous = observed;
  }
  if (!seen && previous === expected) matches.push(0);
  if (previous === undefined)
    return { status: "unavailable", reason: "The waveform has no recorded value at the reported tick." };
  if (matches.length > 1) return { status: "ambiguous", orders: matches };
  if (matches.length === 1) return { status: "matched", order: matches[0] };
  return { status: "valueNotRecorded" };
}

export async function mappedChangeOrders(
  source: CompareSource,
  endpoint: string,
  signalNames: string[],
  tick: string,
  ordinal: number | undefined,
  operation: AbortSignal,
) {
  const endpointSignal = await findComparisonSignal(source.backend, endpoint);
  const signals = await Promise.all(signalNames.map(name => findComparisonSignal(source.backend, name)));
  operation.throwIfAborted();
  if (signals.some(signal => signal.id !== endpointSignal.id))
    throw Error("The projected signals do not share recorded history.");
  const orders = signals.map(() => 0);
  let previous: string | undefined;
  let previousBits: (string | undefined)[] = [];
  let groupOrder = 0;
  const time = BigInt(tick);
  for await (const [recorded, raw] of readSignalEvents(
    source, endpointSignal, time, time, operation, true,
  )) {
    const value = digitalValue(raw, endpointSignal);
    const bits = signals.map(signal => digitalValue(raw, signal));
    if (recorded === time) {
      if (previous === undefined || value === undefined)
        throw Error("The mapped change has no recorded value before the transition.");
      bits.forEach((bit, index) => {
        if (bit !== undefined && previousBits[index] !== undefined && previousBits[index] !== bit)
          orders[index]++;
      });
      if (value !== previous) {
        groupOrder++;
        if (ordinal === groupOrder) return orders;
      }
    }
    previous = value;
    previousBits = bits;
  }
  if (ordinal !== undefined)
    throw Error("The mapped comparison transition is missing from the recorded signal.");
  return orders;
}

export async function orderedPortSample(source: CompareSource, endpoint: string, tick: bigint,
  order: number | undefined, operation: AbortSignal) {
  if (!source.meta.supportsOrderedHistory) return { reason: "orderedPortHistoryUnavailable" } as const;
  if (tick < BigInt(source.meta.start) || tick > BigInt(source.meta.end))
    return { reason: "portSampleOutsideRecording" } as const;
  const descriptor = await findComparisonSignal(source.backend, endpoint);
  if (!descriptor.supported || descriptor.real || descriptor.text)
    return { reason: "unsupportedPortSample" } as const;
  let held: string | undefined;
  const values: string[] = [];
  for await (const [time, raw] of readSignalEvents(source, descriptor, tick, tick, operation, true)) {
    const value = digitalValue(raw, descriptor);
    if (value === undefined) return { reason: "missingPortSample" } as const;
    if (time < tick) {
      held = value;
      continue;
    }
    if (held === undefined && tick !== BigInt(source.meta.start)) return { reason: "missingPortSample" } as const;
    if (value !== (values.at(-1) ?? held)) values.push(value);
  }
  if (order !== undefined) {
    const value = order === 0 ? held : held === undefined ? undefined : values[order - 1];
    return value === undefined ? { reason: "portSampleOrderUnavailable" } as const : { value, order };
  }
  const possible = new Set(held === undefined ? values : [held, ...values]);
  if (possible.size > 1) return { reason: "ambiguousPortSampleOrder", values: [...possible] } as const;
  const value = possible.values().next().value;
  return value === undefined ? { reason: "missingPortSample" } as const : { value };
}
