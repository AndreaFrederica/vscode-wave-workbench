// SPDX-License-Identifier: MPL-2.0

import { findVhdlComparisonAggregate, vhdlAggregateShape, vhdlAggregateValue } from "./wave-compare-array";
import { femtosecondsPerTick, sameValue, type CompareSource, type ComparisonDifference } from "./wave-compare";
import { comparisonSettingsFor, nativeReportNeedsSample, type ComparisonResult } from "./wave-compare-run";

const sides = ["reference", "candidate"] as const;
type Side = (typeof sides)[number];

export async function vhdlAggregateTraceMembers(
  result: ComparisonResult,
  difference: ComparisonDifference,
  sources: Record<Side, CompareSource>,
  operation: AbortSignal,
) {
  const pair = result.pairs[difference.pair];
  operation.throwIfAborted();
  const [reference, candidate] = await Promise.all(sides.map(side => {
    const { backend, meta } = sources[side];
    return /fsdb/i.test(meta.backend) ? findVhdlComparisonAggregate(backend, pair[side], pair.noCase) : undefined;
  }));
  operation.throwIfAborted();
  if (!reference && !candidate) return;
  if (!reference || !candidate || vhdlAggregateShape(reference) !== vhdlAggregateShape(candidate))
    throw Error("The two recordings do not describe the same VHDL aggregate shape.");
  const settings = comparisonSettingsFor(result, difference.pair);
  if (settings.digitalSampling === "ordered" || difference.orderedChanges || difference.changeOrders ||
      difference.nativeChangeEvidence)
    throw Error("VHDL aggregate trace requires stable samples. Ordered member changes need individual event evidence.");
  if (difference.nativeOutOfWindowValues?.length ||
      nativeReportNeedsSample(result, difference.pair) &&
      (difference.referenceSampleFs === undefined || difference.candidateSampleFs === undefined))
    throw Error("The VHDL aggregate needs verified samples on both sides.");
  const aggregates = { reference, candidate };
  const recorded = await Promise.all(sides.map(async side => {
    const { backend, meta } = sources[side];
    const scale = femtosecondsPerTick(meta.scale);
    if (scale !== femtosecondsPerTick(result[side].scale))
      throw Error("The " + side + " waveform time scale differs from the comparison.");
    const sampled = side === "reference" ? difference.referenceSampleFs : difference.candidateSampleFs;
    const anchor = side === "reference" ? difference.referenceTick : difference.candidateTick;
    const tick = sampled === undefined ? BigInt(anchor) : BigInt(sampled) / scale;
    if (tick < BigInt(meta.start) || tick > BigInt(meta.end))
      throw Error("The " + side + " aggregate sample lies outside the recording.");
    const { members } = aggregates[side];
    const samples: { signal: string; tick: string; recorded: string; compared: string }[] = [];
    for (let offset = 0; offset < members.length; offset += 64) {
      operation.throwIfAborted();
      const batch = members.slice(offset, offset + 64);
      if (batch.some(member => !member.vhdlStdLogic))
        throw Error("VHDL aggregate trace requires recorded std_logic members.");
      const blocks = await backend.request("query", {
        signals: [...new Set(batch.map(member => member.id))],
        start: String(tick), end: String(tick), sampleOnly: true, rawLogic: true,
      });
      operation.throwIfAborted();
      for (const member of batch) {
        const signal = [member.scope, member.name].filter(Boolean).join(".");
        const block = blocks[member.id];
        const value = block?.events.at(-1)?.[1];
        if (block?.truncated || !value || value.length !== member.width || !/^[ux01zwlh-]+$/i.test(value))
          throw Error("No verified " + side + " aggregate member value at the sample for " + signal + ".");
        samples.push({ signal, tick: String(tick), recorded: value, compared: vhdlAggregateValue(value) });
      }
    }
    const reported = side === "reference" ? difference.referenceValue : difference.candidateValue;
    if (samples.map(sample => sample.compared).join("") !== reported.toLowerCase())
      throw Error("The " + side + " aggregate member values do not reconstruct the reported value.");
    return samples;
  }));
  const members = recorded[0].flatMap((reference, index) => {
    const candidate = recorded[1][index];
    return sameValue(reference.compared, candidate.compared, settings.options) ? [] : [{ reference, candidate }];
  });
  if (!members.length) throw Error("The comparison rules identify no differing VHDL aggregate members at the sample.");
  return members;
}
