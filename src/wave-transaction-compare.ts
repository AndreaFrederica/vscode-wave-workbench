// SPDX-License-Identifier: MPL-2.0

import type {
  DecoderInstance,
  DecoderTransaction,
  DecodeResult,
  Json,
} from "./decoder-runtime/types";
import { femtosecondsPerTick } from "./wave-compare";

type Selection = DecoderInstance & {
  waveform: string;
  start: string;
  end: string;
};
type Decoder = (
  selection: Selection,
  operation: AbortSignal,
) => Promise<{ result: DecodeResult; scale: string }>;

function readSelection(value: unknown): Selection {
  if (!value || typeof value !== "object")
    throw Error("Specify the reference and candidate decoder inputs.");
  const input = value as Selection;
  if (
    typeof input.waveform !== "string" ||
    typeof input.decoderId !== "string" ||
    typeof input.start !== "string" ||
    typeof input.end !== "string" ||
    !/^\d{1,20}$/.test(input.start) ||
    !/^\d{1,20}$/.test(input.end) ||
    BigInt(input.end) <= BigInt(input.start) ||
    !input.bindings ||
    Array.isArray(input.bindings) ||
    typeof input.bindings !== "object" ||
    Object.values(input.bindings).some((binding) => typeof binding !== "string")
  )
    throw Error(
      "Specify a waveform, decoder, signal bindings and half-open tick window for each run.",
    );
  return input;
}

type TransactionRecord = Omit<DecoderTransaction, "end"> & { end: string | null };

function field(transaction: TransactionRecord, name: string): Json {
  if (name === "label") return transaction.label;
  if (name === "kind") return transaction.kind ?? null;
  if (name === "severity") return transaction.severity ?? null;
  return transaction.fields?.[name] ?? null;
}

function canonical(value: Json): Json {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

type Occurrence = {
  index: number;
  start: bigint;
  end: bigint | null;
  payload: string;
  phaseTiming?: string;
  phaseEvidence?: string;
};

function uniqueOccurrences(
  occurrences: Occurrence[],
  evidence: (occurrence: Occurrence) => string | undefined,
) {
  const positions = new Map<string, number | undefined>();
  for (const [index, occurrence] of occurrences.entries()) {
    const key = evidence(occurrence);
    if (key === undefined) continue;
    positions.set(key, positions.has(key) ? undefined : index);
  }
  return positions;
}

type MatchWindow = {
  startTolerance?: bigint;
  endTolerance?: bigint;
  accepts: (reference: Occurrence, candidate: Occurrence) => boolean;
};

function indexWindow(targets: Occurrence[], axis: "start" | "end", tolerance: bigint) {
  type Point = { index: number; time: bigint };
  const byPayload = new Map<string, Point[]>();
  const openByPayload = new Map<string, Point[]>();
  for (const [index, target] of targets.entries()) {
    const time = target[axis];
    const groups = time === null ? openByPayload : byPayload;
    const group = groups.get(target.payload) ?? [];
    group.push({ index, time: time ?? 0n });
    groups.set(target.payload, group);
  }
  if (axis === "end") {
    for (const group of byPayload.values())
      group.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  }
  const bound = (points: Point[], time: bigint, inclusive: boolean) => {
    let lower = 0, upper = points.length;
    while (lower < upper) {
      const mid = lower + Math.floor((upper - lower) / 2);
      const current = points[mid].time;
      if (current < time || (inclusive && current === time)) lower = mid + 1;
      else upper = mid;
    }
    return lower;
  };
  return (query: Occurrence) => {
    const time = query[axis];
    const points = (time === null ? openByPayload : byPayload).get(query.payload) ?? [];
    const first = time === null ? 0 : bound(points, time - tolerance, false);
    const end = time === null ? points.length : bound(points, time + tolerance, true);
    return { points, first, end };
  };
}

function windowLookup(targets: Occurrence[], window: MatchWindow, operation: AbortSignal) {
  const startIndex = window.startTolerance === undefined ? undefined
    : indexWindow(targets, "start", window.startTolerance);
  const endIndex = window.endTolerance === undefined ? undefined
    : indexWindow(targets, "end", window.endTolerance);
  return function* (query: Occurrence) {
    operation.throwIfAborted();
    const start = startIndex?.(query);
    const end = endIndex?.(query);
    // Filter on the smaller range and check both time constraints for each candidate.
    const range = start && end
      ? (start.end - start.first <= end.end - end.first ? start : end)
      : start ?? end;
    if (!range) return;
    for (let i = range.first; i < range.end; i++) {
      operation.throwIfAborted();
      const { index } = range.points[i];
      if (window.accepts(query, targets[index])) yield index;
    }
  };
}

function uniqueWindowMatch(matches: Iterable<number>) {
  let match: number | undefined;
  for (const index of matches) {
    if (match !== undefined) return;
    match = index;
  }
  return match;
}

const isolatedMatchLimit = 21;

function unequalEndWindowPairs(
  refs: Occurrence[],
  cands: Occurrence[],
  window: MatchWindow,
  tolerance: bigint,
): [number, number][] {
  const count = Math.min(refs.length, cands.length);
  const extraReference = refs.length > cands.length;
  const longer = extraReference ? refs : cands;
  if (count === 2 && longer.length === 4) {
    const shorter = extraReference ? cands : refs;
    const beginsWithin = (short: number, long: number) => {
      const difference = shorter[short].start - longer[long].start;
      return difference >= -tolerance && difference <= tolerance;
    };
    const firstThreeCoverBoth = [0, 1, 2].every(index => beginsWithin(0, index) && beginsWithin(1, index));
    // A later reference beyond the first begin-time window is considered
    // after the first three references if they cover both candidates.
    if (extraReference && refs[2].start - refs[0].start <= tolerance &&
        refs[3].start - refs[0].start > tolerance && firstThreeCoverBoth) {
      return unequalEndWindowPairs(refs.slice(0, 3), cands, window, tolerance);
    }
    const accepts = (short: number, long: number) => extraReference
      ? window.accepts(longer[long], shorter[short])
      : window.accepts(shorter[short], longer[long]);
    const sameBegin = (short: number, long: number) => shorter[short].start === longer[long].start;
    // If neither of the later records has a qualifying end, the earlier
    // pair of records can satisfy both transactions.
    if (!sameBegin(1, 3) && !accepts(1, 2) && !accepts(1, 3) &&
        accepts(0, 0) && accepts(1, 1)) {
      return [[0, 0], [1, 1]];
    }
    // Each pair first considers the later slot in its part of the window.
    // An exact begin can select an earlier slot if its end still qualifies.
    const first = [2, 1, 0].find(index => sameBegin(0, index) && accepts(0, index)) ??
      (sameBegin(0, 1) ? 1 : [1, 0].find(index => accepts(0, index))) ??
      (sameBegin(1, 2) && accepts(1, 2) ? (sameBegin(0, 0) ? 0 : 1)
        : accepts(0, 2) ? 2 : 1);
    const remaining = (first === 2 ? [3] : [3, 2]).filter(index =>
      beginsWithin(1, index) && (extraReference || beginsWithin(0, index)));
    // When the second candidate crosses the leading reference boundary,
    // retain the later reference after checking for an exact begin.
    const crossesLeadingBoundary = extraReference && !beginsWithin(1, 0) &&
      refs[2].start - refs[0].start <= tolerance && refs[3].start - refs[0].start > tolerance;
    const second = remaining.find(index => sameBegin(1, index) && accepts(1, index)) ??
      remaining.find(index => index === 3 && (sameBegin(1, index) || crossesLeadingBoundary)) ??
      remaining.find(index => accepts(1, index)) ?? remaining[0];
    if (second === undefined || !beginsWithin(0, first)) return [];
    return extraReference ? [[first, 0], [second, 1]] : [[0, first], [1, second]];
  }
  const firstReferenceWindow = count === 2 && extraReference && refs[1].start - refs[0].start <= tolerance &&
    refs[2].start - refs[0].start > tolerance;
  const alignments = count === 2 ? [[1, 2], [0, 1], [0, 2]]
    : [[1, 2, 3], [0, 1, 3], [0, 2, 3], [0, 1, 2]];
  const choices = alignments.map(alignment => {
    const pairs = alignment.map<[number, number]>((longIndex, shortIndex) =>
      extraReference ? [longIndex, shortIndex] : [shortIndex, longIndex]);
    const beginMatches = pairs.map(([from, to]) => refs[from].start === cands[to].start);
    const withinEnd = pairs.map(([from, to]) => window.accepts(refs[from], cands[to]));
    const exact = beginMatches.filter(Boolean).length;
    // An exact leading pair leaves the rejected third end available for
    // replacement by the following record in the longer stream.
    const replaceableTail = count === 3 && beginMatches[0] && beginMatches[2] &&
      alignment[2] === 2 && !withinEnd[2];
    // If the interior begin time is recorded twice, the later copy can
    // preserve the final two exact pairs without the rejected leading pair.
    const repeatedMiddle = count === 3 && longer[1].start === longer[2].start;
    const keepFromDuplicate = repeatedMiddle && alignment[0] === 1 &&
      beginMatches[1] && beginMatches[2] && withinEnd.every(Boolean);
    const repeatedOrder = repeatedMiddle && beginMatches[1] ? alignment[1] : 0;
    const keepExactEnds = count === 3 && beginMatches[2] &&
      ((beginMatches[0] && (withinEnd[0] || alignment[0] === 1 || alignment[2] === 2)) ||
        (beginMatches[1] && alignment[1] === 2));
    const keepEndDifference = count === 2
      ? alignment[1] === alignment[0] + 1 && beginMatches.some((matches, index) =>
        matches && (alignment[0] === 1 || withinEnd[index]))
      : !replaceableTail && (keepExactEnds || exact === count || beginMatches.some((matches, index) =>
        matches && withinEnd[index] && beginMatches[index + 1]));
    return {
      pairs,
      exact,
      rejectedEnds: withinEnd.filter(accepted => !accepted).length,
      keepEndDifference,
      keepFromDuplicate,
      repeatedOrder,
      firstWindow: firstReferenceWindow && alignment[1] === 1,
    };
  }).sort((a, b) => Number(b.keepFromDuplicate) - Number(a.keepFromDuplicate) ||
    b.exact - a.exact || Number(b.firstWindow) - Number(a.firstWindow) ||
    a.rejectedEnds - b.rejectedEnds || b.repeatedOrder - a.repeatedOrder);
  const preferred = choices[0];
  // tTableView can retain a run of begin-aligned records and report the
  // end difference on that alignment.
  if (preferred.firstWindow || preferred.keepEndDifference) return preferred.pairs;
  return (choices.find(choice => choice.rejectedEnds === 0) ?? preferred).pairs;
}

function competingWindowPairs(
  refs: Occurrence[],
  cands: Occurrence[],
  window: MatchWindow,
  tolerance: bigint,
): [number, number][] {
  if (refs.some(record => record.end === null) || cands.some(record => record.end === null)) return [];
  if (refs.length === 2 && cands.length === 2 && refs[1].start - refs[0].start > tolerance) {
    // The first reference finishes comparing its begin-time window before
    // the second reference can claim its remaining candidates.
    const first = refs[0];
    const beginsWithin = (reference: Occurrence, candidate: Occurrence) =>
      candidate.start >= reference.start - tolerance && candidate.start <= reference.start + tolerance;
    const available = [0, 1].filter(index => beginsWithin(first, cands[index]));
    const eligible = available.filter(index => window.accepts(first, cands[index]));
    const selected = eligible.findLast(index => cands[index].start === first.start) ??
      eligible.at(-1) ?? available.findLast(index => cands[index].start === first.start) ?? available.at(-1);
    if (selected === undefined) return [];
    return selected === 0 && !beginsWithin(first, cands[1]) && beginsWithin(refs[1], cands[1])
      ? [[0, 0], [1, 1]] : [[0, selected]];
  }
  const allBeginPairs = refs.at(-1)!.start - cands[0].start <= tolerance &&
    cands.at(-1)!.start - refs[0].start <= tolerance;
  const fullyOverlapping = allBeginPairs && refs.at(-1)!.start - refs[0].start <= tolerance;
  const count = Math.min(refs.length, cands.length);
  if (refs.length === cands.length) return fullyOverlapping
    ? Array.from({length: count}, (_, index) => [index, index]) : [];

  const extraReference = refs.length > cands.length;
  const longer = extraReference ? refs : cands;
  const shorter = extraReference ? cands : refs;
  if (longer.length > 4 || count > 3) return [];
  const inBeginTolerance = (ref: Occurrence, cand: Occurrence) =>
    cand.start >= ref.start - tolerance && cand.start <= ref.start + tolerance;
  if (refs.some(ref => cands.some(cand => inBeginTolerance(ref, cand) && !window.accepts(ref, cand)))) {
    return ((count === 2 && (allBeginPairs || (longer.length === 4 && refs[1].start - refs[0].start <= tolerance))) ||
      (fullyOverlapping && count === 3 && longer.length === 4))
      ? unequalEndWindowPairs(refs, cands, window, tolerance) : [];
  }
  if (count === 3 && !fullyOverlapping) return [];

  const firstWindow = extraReference
    ? longer.filter(ref => ref.start <= refs[0].start + tolerance)
    : longer.filter(cand => inBeginTolerance(refs[0], cand));
  const preferFirstWindow = firstWindow.length >= count && firstWindow.every(record => shorter.every(other =>
    extraReference ? window.accepts(record, other) : window.accepts(other, record)));
  const alignments = count === 3 ? [[1, 2, 3], [0, 1, 3], [0, 2, 3], [0, 1, 2]]
    : longer.length === 3 ? [[1, 2], [0, 1], [0, 2]]
    : [[1, 3], [0, 3], [1, 2], [0, 1], [2, 3], [0, 2]];
  const preferLaterDuplicates = count === 2 && longer.length === 4;
  let best: [number, number][] = [];
  let bestExact = -1;
  let latestExact = -1;
  let staysInFirstWindow = false;
  const firstWindowRecords = new Set(firstWindow);
  for (const alignment of alignments) {
    const pairs = alignment.map<[number, number]>((longIndex, shortIndex) =>
      extraReference ? [longIndex, shortIndex] : [shortIndex, longIndex]);
    if (pairs.some(([from, to]) => !window.accepts(refs[from], cands[to]))) continue;
    const exact = pairs.filter(([from, to]) => refs[from].start === cands[to].start);
    const recordingOrder = preferLaterDuplicates
      ? exact.reduce((sum, pair) => sum + pair[extraReference ? 0 : 1], 0)
      : 0;
    const fitsFirstWindow = preferFirstWindow && alignment.every(index => firstWindowRecords.has(longer[index]));
    if (exact.length < bestExact) continue;
    if (exact.length === bestExact) {
      if (recordingOrder < latestExact) continue;
      if (recordingOrder === latestExact && (!fitsFirstWindow || staysInFirstWindow)) continue;
    }
    best = pairs;
    bestExact = exact.length;
    latestExact = recordingOrder;
    staysInFirstWindow = fitsFirstWindow;
  }
  return best;
}

function nativeBeginWindowPairs(
  reference: Occurrence[],
  candidate: Occurrence[],
  window: MatchWindow,
  operation: AbortSignal,
) {
  const pairs: [number, number][] = [];
  const unmatched = { reference: new Set<number>(), candidate: new Set<number>() };
  const tolerance = window.startTolerance;
  if (tolerance === undefined || tolerance <= 0n ||
      window.endTolerance === undefined || window.endTolerance <= 0n) return { pairs, unmatched };
  const refIndex = indexWindow(reference, "start", tolerance);
  const candIndex = indexWindow(candidate, "start", tolerance);

  for (const [anchor, record] of reference.entries()) {
    operation.throwIfAborted();
    const { points: cands, first: firstCand, end: initialEnd } = candIndex(record);
    if (firstCand === initialEnd) continue;
    const { points: refs, first: firstRef } = refIndex(candidate[cands[firstCand].index]);
    if (refs[firstRef].index !== anchor) continue;

    // The interval endpoints expand together while a begin-time edge joins
    // another record to this component. Bound the search for dense streams.
    let endCand = initialEnd;
    let endRef = firstRef + 1;
    while (endCand - firstCand <= isolatedMatchLimit) {
      endRef = refIndex(candidate[cands[endCand - 1].index]).end;
      if (endRef - firstRef > isolatedMatchLimit) break;
      const nextEnd = candIndex(reference[refs[endRef - 1].index]).end;
      if (nextEnd === endCand) break;
      endCand = nextEnd;
    }
    if (endRef - firstRef < 2 || endCand - firstCand < 2 ||
        endRef - firstRef > isolatedMatchLimit || endCand - firstCand > isolatedMatchLimit ||
        refs[endRef - 1].index - anchor !== endRef - firstRef - 1 ||
        cands[endCand - 1].index - cands[firstCand].index !== endCand - firstCand - 1) continue;
    const startCand = cands[firstCand].index;
    const matches = competingWindowPairs(reference.slice(anchor, refs[endRef - 1].index + 1),
      candidate.slice(startCand, cands[endCand - 1].index + 1), window, tolerance);
    for (const [from, to] of matches) pairs.push([anchor + from, startCand + to]);
    if (matches.length === 1) {
      unmatched.reference.add(reference[anchor + 1].index);
      unmatched.candidate.add(candidate[startCand + 1 - matches[0][1]].index);
    }
  }

  for (const multipleReferences of [false, true]) {
    const targets = multipleReferences ? candidate : reference;
    const competing = multipleReferences ? reference : candidate;
    const targetIndex = multipleReferences ? candIndex : refIndex;
    const competingIndex = multipleReferences ? refIndex : candIndex;
    for (const [anchor, target] of targets.entries()) {
      operation.throwIfAborted();
      if (target.end === null) continue;
      const { points, first, end } = competingIndex(target);
      const size = end - first;
      if (size < 2 || size > isolatedMatchLimit ||
          points[end - 1].index - points[first].index !== size - 1) continue;
      const options = points.slice(first, end);
      // Confirm isolation in the begin-time window, including end-rejected records.
      if (options.some(point => {
        const record = competing[point.index];
        const reverse = targetIndex(record);
        return record.end === null || reverse.end - reverse.first !== 1;
      })) continue;
      const cluster = multipleReferences
        ? options.filter(point => point.time - options[0].time <= tolerance)
        : options;
      if (cluster.some(point => window.accepts(target, competing[point.index]))) continue;
      const exact = cluster.findLast(point => point.time === target.start);
      // With no acceptable end, tTableView keeps the selected begin-time
      // correspondence and reports the end difference on the paired row.
      const count = cluster.length;
      const ordinal = count > 16 ? 16 : count > 4 && count <= 8 ? 4 : count;
      const selected = (exact ?? cluster[ordinal - 1]).index;
      pairs.push(multipleReferences ? [selected, anchor] : [anchor, selected]);
    }
  }
  return { pairs, unmatched };
}

// tTableView ranks positions in the begin-time window before applying end tolerance.
// Keep those positions when a record fails the end check.
const isolatedMatchOrder = [
  20, 19, 18, 17, 16, 7, 6, 5, 4, 1, 0, 15, 14, 13, 12, 11, 10, 9, 8, 3, 2,
];

function isolatedMatch(
  records: Occurrence[],
  target: Occurrence,
  options: number[],
  degrees: Uint32Array,
  tolerance: bigint,
  multipleReferences: boolean,
) {
  const firstOption = Math.min(...options);
  const lastOption = Math.max(...options);
  const withinBeginWindow = (record: Occurrence) => record.payload === target.payload &&
    target.start - tolerance <= record.start && record.start <= target.start + tolerance;
  let first = firstOption;
  let last = lastOption;
  while (first > 0 && last - first < isolatedMatchLimit && withinBeginWindow(records[first - 1])) first--;
  while (last + 1 < records.length && last - first < isolatedMatchLimit && withinBeginWindow(records[last + 1])) last++;
  if (last - first >= isolatedMatchLimit) return;

  const eligible = new Set(options);
  for (let index = first; index <= last; index++) {
    const record = records[index];
    if (!withinBeginWindow(record) || record.end === null || (!eligible.has(index) && degrees[index] !== 0))
      return;
  }
  const exact = options.reduce((latest, index) =>
    records[index].start === target.start ? Math.max(latest, index) : latest, -1);
  if (exact >= 0) return exact;

  if (multipleReferences) {
    // The earliest reference starts the cluster. Further references await another candidate.
    while (records[last].start - records[first].start > tolerance) last--;
    if (last - first >= 6) return;
  }
  const position = isolatedMatchOrder.find(index => first + index <= last && eligible.has(first + index));
  return position === undefined ? undefined : first + position;
}

function orderedWindowMatches(
  reference: Occurrence[],
  candidate: Occurrence[],
  lookup: (query: Occurrence, index: number) => Iterable<number>,
  window: MatchWindow,
  operation: AbortSignal,
) {
  // Longest increasing subsequences of the candidate indices are maximum
  // ordered matchings. Visit each reference's edges in descending order
  // so a sequence cannot use the same reference twice.
  const extend = (tails: number[], candidate: number) => {
    let low = 0, high = tails.length;
    while (low < high) {
      const mid = low + Math.floor((high - low) / 2);
      if (tails[mid] < candidate) low = mid + 1;
      else high = mid;
    }
    tails[low] = candidate;
    return low;
  };
  const edgeLimit = 250_000;
  type Edge = { from: number; to: number; rank: number };
  const edges: Edge[] = [];
  const forward: number[] = [];
  const rankIsolatedMatches = window.startTolerance !== undefined && window.startTolerance > 0n &&
    window.endTolerance !== undefined && window.endTolerance > 0n;
  const referenceDegree = rankIsolatedMatches ? new Uint32Array(reference.length) : undefined;
  const candidateDegree = rankIsolatedMatches ? new Uint32Array(candidate.length) : undefined;
  for (const [from, record] of reference.entries()) {
    operation.throwIfAborted();
    const eligible: number[] = [];
    for (const to of lookup(record, from)) {
      if (edges.length + eligible.length >= edgeLimit) return;
      eligible.push(to);
    }
    eligible.sort((a, b) => b - a);
    if (referenceDegree) referenceDegree[from] = eligible.length;
    for (const to of eligible) {
      edges.push({ from, to, rank: extend(forward, to) });
      if (candidateDegree) candidateDegree[to]++;
    }
  }
  const backward: number[] = [];
  const byRank: (Edge | Edge[] | null | undefined)[] = [];
  for (let i = edges.length - 1; i >= 0; i--) {
    operation.throwIfAborted();
    const edge = edges[i];
    const remaining = extend(backward, -edge.to);
    if (edge.rank + remaining + 1 !== forward.length) continue;
    const previous = byRank[edge.rank];
    if (previous === undefined) {
      byRank[edge.rank] = edge;
    } else if (previous && rankIsolatedMatches) {
      if (!Array.isArray(previous)) byRank[edge.rank] = [previous, edge];
      else if (previous.length < isolatedMatchLimit) previous.push(edge);
      else byRank[edge.rank] = null;
    } else {
      byRank[edge.rank] = null;
    }
  }
  // Each maximum matching contains one eligible edge at every rank.
  // If exactly one edge can occupy a rank, all maximum matchings contain it.
  return byRank.flatMap<[number, number]>(entry => {
    if (!entry) return [];
    if (!Array.isArray(entry)) return [[entry.from, entry.to]];
    const first = entry[0];
    const multipleReferences = candidateDegree?.[first.to] === entry.length &&
      entry.every(edge => edge.to === first.to && referenceDegree?.[edge.from] === 1);
    const multipleCandidates = referenceDegree?.[first.from] === entry.length &&
      entry.every(edge => edge.from === first.from && candidateDegree?.[edge.to] === 1);
    const tolerance = window.startTolerance;
    if ((!multipleReferences && !multipleCandidates) || tolerance === undefined) return [];
    const target = multipleReferences ? candidate[first.to] : reference[first.from];
    if (target.end === null) return [];
    const records = multipleReferences ? reference : candidate;
    const degrees = multipleReferences ? referenceDegree : candidateDegree;
    if (!degrees) return [];
    const selected = isolatedMatch(records, target,
      entry.map(edge => multipleReferences ? edge.from : edge.to),
      degrees, tolerance, multipleReferences);
    if (selected === undefined) return [];
    return [multipleReferences ? [selected, first.to] : [first.from, selected]];
  });
}

// Split evidence into the smallest blocks that can be compared independently.
// A cut is valid when every candidate index before it precedes every one after it.
function* anchorBlocks(anchors: [number, number][]) {
  const suffixMinimum = Array<number>(anchors.length + 1);
  suffixMinimum[anchors.length] = Infinity;
  for (let i = anchors.length - 1; i >= 0; i--)
    suffixMinimum[i] = Math.min(anchors[i][1], suffixMinimum[i + 1]);
  let start = 0;
  let candidateEnd = -1;
  for (const [i, [, candidate]] of anchors.entries()) {
    candidateEnd = Math.max(candidateEnd, candidate);
    if (candidateEnd >= suffixMinimum[i + 1]) continue;
    yield {
      anchors: anchors.slice(start, i + 1),
      referenceStart: anchors[start][0],
      referenceEnd: anchors[i][0],
      candidateStart: suffixMinimum[start],
      candidateEnd,
    };
    start = i + 1;
    candidateEnd = -1;
  }
}

function associateOccurrences(
  reference: Occurrence[],
  candidate: Occurrence[],
  matches: Map<number, number>,
  ambiguous: { reference: Set<number>; candidate: Set<number> },
  operation: AbortSignal,
  window?: MatchWindow,
) {
  let remaining = [{ reference, candidate }];
  const unmatched = { reference: new Set<number>(), candidate: new Set<number>() };
  const phaseKey = (entry: Occurrence) => entry.phaseEvidence;
  const evidenceRules: {
    key?: (entry: Occurrence) => string | undefined;
    exact?: boolean;
    conflictsOnly?: boolean;
    checkPhase?: boolean;
  }[] = [
    ...(window ? [{}] : []),
    { key: entry => entry.phaseEvidence === undefined ? undefined
      : entry.start + ":" + entry.end + ":" + entry.phaseEvidence, exact: true },
    { key: entry => entry.start + ":" + entry.end + ":" + entry.payload, exact: true, checkPhase: true },
    { key: entry => entry.start + ":" + entry.payload, checkPhase: true },
    // Before timing-only anchors, retain a conflict when distinct payload evidence crosses.
    { key: entry => entry.payload, conflictsOnly: true },
    { key: entry => entry.start + ":" + entry.end, checkPhase: true },
    { key: entry => entry.payload },
    { key: phaseKey },
    { key: entry => String(entry.start) },
  ];
  for (const { key: evidence, exact, conflictsOnly, checkPhase } of evidenceRules) {
    const gaps = [];
    for (const interval of remaining) {
      operation.throwIfAborted();
      let anchors: [number, number][] = [];
      if (evidence) {
        const left = uniqueOccurrences(interval.reference, evidence);
        const right = uniqueOccurrences(interval.candidate, evidence);
        let phases: { left: Map<string, number | undefined>; right: Map<string, number | undefined> } | undefined;
        for (const [key, from] of left) {
          const to = right.get(key);
          if (from === undefined || to === undefined) continue;
          const a = interval.reference[from];
          const b = interval.candidate[to];
          if (checkPhase && a.phaseEvidence !== undefined && b.phaseEvidence !== undefined &&
              a.phaseEvidence !== b.phaseEvidence && (a.payload === b.payload || a.phaseTiming !== b.phaseTiming)) {
            phases ??= {
              left: uniqueOccurrences(interval.reference, phaseKey),
              right: uniqueOccurrences(interval.candidate, phaseKey),
            };
            // Defer to a unique phase match elsewhere in the block. An aligned
            // interval with unchanged phase timing can still report a payload change.
            if ((phases.left.get(a.phaseEvidence) === from && phases.right.get(a.phaseEvidence) !== undefined) ||
                (phases.right.get(b.phaseEvidence) === to && phases.left.get(b.phaseEvidence) !== undefined)) continue;
          }
          anchors.push([from, to]);
        }
      } else if (window) {
        const native = nativeBeginWindowPairs(interval.reference, interval.candidate, window, operation);
        for (const index of native.unmatched.reference) unmatched.reference.add(index);
        for (const index of native.unmatched.candidate) unmatched.candidate.add(index);
        const lookup = windowLookup(interval.candidate, window, operation);
        const reverseLookup = windowLookup(interval.reference, window, operation);
        const byReference = new Map(native.pairs);
        const byCandidate = new Map(native.pairs.map(([from, to]) => [to, from] as const));
        const unpaired = function* (options: Iterable<number>, side: "reference" | "candidate") {
          const reserved = side === "reference" ? byReference : byCandidate;
          for (const index of options) {
            if (!reserved.has(index) && !unmatched[side].has(interval[side][index].index)) yield index;
          }
        };
        const forwardLookup = (record: Occurrence, index: number) => {
          if (unmatched.reference.has(record.index)) return [];
          const to = byReference.get(index);
          if (to !== undefined) return [to];
          return byCandidate.size ? unpaired(lookup(record), "candidate") : lookup(record);
        };
        const forward = interval.reference.map((record, index) => uniqueWindowMatch(forwardLookup(record, index)));
        const backward = interval.candidate.map((record, index) => {
          if (unmatched.candidate.has(record.index)) return undefined;
          return byCandidate.get(index) ??
            uniqueWindowMatch(byReference.size ? unpaired(reverseLookup(record), "reference") : reverseLookup(record));
        });
        for (const [from, to] of forward.entries()) {
          if (to !== undefined && backward[to] === from) anchors.push([from, to]);
        }
        if (anchors.length < Math.min(interval.reference.length, interval.candidate.length)) {
          const ordered = orderedWindowMatches(interval.reference, interval.candidate, forwardLookup, window, operation);
          if (ordered !== undefined) anchors = ordered;
        }
      }
      let refStart = 0;
      let candStart = 0;
      for (const block of anchorBlocks(anchors)) {
        operation.throwIfAborted();
        if (conflictsOnly && block.anchors.length === 1) continue;
        gaps.push({
          reference: interval.reference.slice(refStart, block.referenceStart),
          candidate: interval.candidate.slice(candStart, block.candidateStart),
        });
        if (block.anchors.length === 1 || exact) {
          // Exact interval and payload can cross only among transactions with the same start.
          const pairedReference = new Set<number>();
          const pairedCandidate = new Set<number>();
          for (const [from, to] of block.anchors) {
            matches.set(interval.reference[from].index, interval.candidate[to].index);
            pairedReference.add(from);
            pairedCandidate.add(to);
          }
          if (block.anchors.length > 1) gaps.push({
            reference: interval.reference.slice(block.referenceStart, block.referenceEnd + 1)
              .filter((_, index) => !pairedReference.has(block.referenceStart + index)),
            candidate: interval.candidate.slice(block.candidateStart, block.candidateEnd + 1)
              .filter((_, index) => !pairedCandidate.has(block.candidateStart + index)),
          });
        } else {
          for (const entry of interval.reference.slice(block.referenceStart, block.referenceEnd + 1))
            ambiguous.reference.add(entry.index);
          for (const entry of interval.candidate.slice(block.candidateStart, block.candidateEnd + 1))
            ambiguous.candidate.add(entry.index);
        }
        refStart = block.referenceEnd + 1;
        candStart = block.candidateEnd + 1;
      }
      gaps.push({
        reference: interval.reference.slice(refStart),
        candidate: interval.candidate.slice(candStart),
      });
    }
    const unreserved = !evidence && unmatched.reference.size
      ? gaps.map(gap => ({
        reference: gap.reference.filter(record => !unmatched.reference.has(record.index)),
        candidate: gap.candidate.filter(record => !unmatched.candidate.has(record.index)),
      }))
      : gaps;
    remaining = unreserved.filter(
      ({ reference, candidate }) => reference.length && candidate.length,
    );
  }
  for (const { reference, candidate } of remaining) {
    operation.throwIfAborted();
    if (reference.length === candidate.length) {
      for (const [index, entry] of reference.entries())
        matches.set(entry.index, candidate[index].index);
    } else {
      for (const entry of reference) ambiguous.reference.add(entry.index);
      for (const entry of candidate) ambiguous.candidate.add(entry.index);
    }
  }
}

export async function compareTransactions(
  args: Record<string, unknown>,
  decode: Decoder,
  operation: AbortSignal,
) {
  const reference = readSelection(args.reference);
  const candidate = readSelection(args.candidate);
  const [left, right] = await Promise.all([
    decode(reference, operation),
    decode(candidate, operation),
  ]);
  return {
    reference,
    candidate,
    ...compareTransactionRecords(
      args,
      { ...left.result, scale: left.scale },
      { ...right.result, scale: right.scale },
      operation,
    ),
  };
}

export function compareTransactionRecords<T extends TransactionRecord>(
  args: Record<string, unknown>,
  left: { transactions: T[]; scale: string; warnings: string[]; truncated: boolean },
  right: { transactions: T[]; scale: string; warnings: string[]; truncated: boolean },
  operation: AbortSignal,
  readField: (transaction: T, name: string) => Json = field,
  preferPayloadWithinTolerance = false,
) {
  const keys = args.identity as string[] | undefined;
  if (!Array.isArray(keys) || !keys.length || keys.length > 16 ||
      keys.some(key => typeof key !== "string" || !key))
    throw Error(
      "Specify the protocol fields that identify the same transaction in each run.",
    );
  const checked = args.fields as string[] | undefined;
  if (checked !== undefined && (!Array.isArray(checked) || checked.some(name => typeof name !== "string")))
    throw Error("Comparison fields must be an array of names.");
  const startTolerance = BigInt(String(args.startToleranceFs ?? args.toleranceFs ?? "0"));
  const endTolerance = BigInt(String(args.endToleranceFs ?? args.toleranceFs ?? "0"));
  const offset = BigInt(String(args.candidateOffsetFs ?? "0"));
  if (startTolerance < 0n || endTolerance < 0n) throw Error("Timing tolerance must be nonnegative.");
  const compareStart = args.compareStart !== false;
  const compareEnd = args.compareEnd !== false;
  const within = (delta: bigint, tolerance: bigint) => -tolerance <= delta && delta <= tolerance;
  const matchWindow: MatchWindow | undefined = preferPayloadWithinTolerance &&
    ((compareStart && startTolerance > 0n) || (compareEnd && endTolerance > 0n))
    ? {
      startTolerance: compareStart ? startTolerance : undefined,
      endTolerance: compareEnd ? endTolerance : undefined,
      accepts: (reference, candidate) =>
        (!compareStart || within(candidate.start - reference.start, startTolerance)) &&
        (!compareEnd || (reference.end === null || candidate.end === null
          ? reference.end === candidate.end
          : within(candidate.end - reference.end, endTolerance))),
    }
    : undefined;
  const leftUnit = femtosecondsPerTick(left.scale),
    rightUnit = femtosecondsPerTick(right.scale);
  const groups = new Map<
    string,
    { reference: Occurrence[]; candidate: Occurrence[] }
  >();
  const rows = [];
  const gaps = [];
  const identify = (
    transaction: T,
    index: number,
    side: string,
  ) => {
    const parts = keys.map((key) => readField(transaction, key));
    if (parts.some((part) => part === null)) {
      gaps.push({ side, index, reason: "missingIdentityField" });
      return undefined;
    }
    return JSON.stringify(canonical(parts));
  };
  const sort = (transactions: T[]) =>
    [...transactions].sort((a, b) =>
      BigInt(a.start) < BigInt(b.start)
        ? -1
        : BigInt(a.start) > BigInt(b.start)
          ? 1
          : 0,
    );
  const a = sort(left.transactions),
    b = sort(right.transactions);
  const referenceKeys = new Map<number, string>();
  const candidateKeys = new Map<number, string>();
  for (const side of ["reference", "candidate"] as const) {
    const [transactions, identityKeys, scale, shift] =
      side === "reference"
        ? ([a, referenceKeys, leftUnit, 0n] as const)
        : ([b, candidateKeys, rightUnit, offset] as const);
    for (const [index, txn] of transactions.entries()) {
      operation.throwIfAborted();
      const key = identify(txn, index, side);
      if (!key) continue;
      identityKeys.set(index, key);
      const group = groups.get(key) ?? { reference: [], candidate: [] };
      const start = BigInt(txn.start) * scale;
      const payload = JSON.stringify(
        canonical(
          Object.fromEntries(
            (
              checked ?? [
                "label",
                "kind",
                "severity",
                ...Object.keys(txn.fields ?? {}),
              ]
            ).map((name) => [name, readField(txn, name)]),
          ),
        ),
      );
      const phases = txn.points && txn.points.length > 1 ? txn.points : undefined;
      const phaseTiming = phases && JSON.stringify(phases.map(point => [
        point.channel ?? null, point.label, String(BigInt(point.tick) * scale - start),
      ]));
      group[side].push({
        index,
        start: start + shift,
        end: txn.end === null ? null : BigInt(txn.end) * scale + shift,
        payload,
        phaseTiming,
        phaseEvidence: phases && JSON.stringify([payload, phaseTiming, phases.map(point => canonical(point.fields ?? {}))]),
      });
      groups.set(key, group);
    }
  }
  const matches = new Map<number, number>();
  const ambiguous = {
    reference: new Set<number>(),
    candidate: new Set<number>(),
  };
  for (const group of groups.values())
    if (group.reference.length && group.candidate.length)
      associateOccurrences(
        group.reference,
        group.candidate,
        matches,
        ambiguous,
        operation,
        matchWindow,
      );
  for (const side of ["reference", "candidate"] as const)
    for (const index of ambiguous[side])
      gaps.push({ side, index, reason: "ambiguousIdentity" });
  const matchedCandidates = new Set(matches.values());
  const occurrenceByKey = new Map<string, number>();
  const maxDifferences = typeof args.maxDifferences === "number" ? args.maxDifferences : Infinity;
  function* comparisonOrder() {
    const candidateOnly = Array.from(candidateKeys).filter(([index]) => !matchedCandidates.has(index));
    let next = 0;
    for (const [index, key] of referenceKeys) {
      if (Number.isFinite(maxDifferences)) {
        const referenceStart = BigInt(a[index].start) * leftUnit;
        while (next < candidateOnly.length) {
          const [candidateIndex, candidateKey] = candidateOnly[next];
          if (BigInt(b[candidateIndex].start) * rightUnit + offset >= referenceStart) break;
          yield { index: candidateIndex, key: candidateKey, side: "candidate" as const };
          next++;
        }
      }
      yield { index, key, side: "reference" as const };
    }
    for (; next < candidateOnly.length; next++) {
      const [index, key] = candidateOnly[next];
      yield { index, key, side: "candidate" as const };
    }
  }
  let differenceCount = 0;
  for (const { index, key, side } of comparisonOrder()) {
    operation.throwIfAborted();
    if (differenceCount >= maxDifferences) break;
    if (side === "candidate") {
      rows.push({
        key,
        candidate: b[index],
        differences: [ambiguous.candidate.has(index) ? "ambiguousIdentity" : "missingReference"],
      });
      differenceCount++;
      continue;
    }
    const txn = a[index];
    const occurrence = occurrenceByKey.get(key) ?? 0;
    occurrenceByKey.set(key, occurrence + 1);
    const counterpart = matches.get(index);
    if (counterpart === undefined) {
      rows.push({
        key,
        occurrence,
        reference: txn,
        differences: [
          ambiguous.reference.has(index)
            ? "ambiguousIdentity"
            : "missingCandidate",
        ],
      });
      differenceCount++;
      continue;
    }
    const match = b[counterpart];
    const start =
      BigInt(match.start) * rightUnit + offset - BigInt(txn.start) * leftUnit;
    const end = match.end === null || txn.end === null
      ? null
      : BigInt(match.end) * rightUnit + offset - BigInt(txn.end) * leftUnit;
    const differences = [];
    if (compareStart && !within(start, startTolerance))
      differences.push("start");
    if (compareEnd && (end === null ? match.end !== txn.end : !within(end, endTolerance)))
      differences.push("end");
    const fields = checked ?? [
      ...new Set([
        "label",
        "kind",
        "severity",
        ...Object.keys(txn.fields ?? {}),
        ...Object.keys(match.fields ?? {}),
      ]),
    ];
    for (const name of fields)
      if (
        JSON.stringify(canonical(readField(txn, name))) !==
        JSON.stringify(canonical(readField(match, name)))
      )
        differences.push(name);
    rows.push({
      key,
      occurrence,
      reference: txn,
      candidate: match,
      differences,
      startDeltaFs: String(start),
      endDeltaFs: end === null ? null : String(end),
    });
    if (differences.length) differenceCount++;
  }
  const comparableRows = referenceKeys.size + candidateKeys.size - matchedCandidates.size;
  const stoppedAfterDifferences = rows.length < comparableRows;
  return {
    identity: keys,
    association:
      "same identity, using aligned intervals, payload and relative channel events, with ambiguity for conflicting order",
    rows,
    gaps,
    ...(stoppedAfterDifferences && {
      differenceLimit: { maximum: maxDifferences, comparedRows: rows.length, comparableRows },
    }),
    warnings: {
      reference: left.warnings,
      candidate: right.warnings,
    },
    complete: !left.truncated && !right.truncated && !gaps.length && !stoppedAfterDifferences,
  };
}
