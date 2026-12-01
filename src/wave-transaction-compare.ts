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
  canPair?: (reference: Occurrence, candidate: Occurrence) => boolean,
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
          if (canPair && !canPair(a, b)) continue;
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
        if (!canPair || canPair(entry, candidate[index]))
          matches.set(entry.index, candidate[index].index);
    } else {
      for (const entry of reference) ambiguous.reference.add(entry.index);
      for (const entry of candidate) ambiguous.candidate.add(entry.index);
    }
  }
}

function pairRepeatedIntervals(
  reference: Occurrence[],
  candidate: Occurrence[],
  tolerance: bigint,
  matches: Map<number, number>,
  duplicates: { reference: Set<number>; candidate: Set<number> },
  operation: AbortSignal,
) {
  let left = 0;
  let right = 0;
  const previousMatchCount = matches.size;
  const sameEvidence = (record: Occurrence, first: Occurrence) =>
    record.end === first.end && record.payload === first.payload && record.phaseEvidence === first.phaseEvidence;
  const outsideWindow = (records: Occurrence[], start: number, end: number, tick: bigint) =>
    (start === 0 || tick - records[start - 1].start > tolerance) &&
    (end === records.length || records[end].start - tick > tolerance);
  while (left < reference.length && right < candidate.length) {
    operation.throwIfAborted();
    const tick = reference[left].start;
    if (tick < candidate[right].start) {
      left++;
      continue;
    }
    if (tick > candidate[right].start) {
      right++;
      continue;
    }
    let leftEnd = left + 1;
    let rightEnd = right + 1;
    while (reference[leftEnd]?.start === tick) leftEnd++;
    while (candidate[rightEnd]?.start === tick) rightEnd++;
    const leftCount = leftEnd - left;
    const rightCount = rightEnd - right;
    if (leftCount !== rightCount && outsideWindow(reference, left, leftEnd, tick) &&
        outsideWindow(candidate, right, rightEnd, tick)) {
      const first = reference[left];
      const leftRecords = reference.slice(left, leftEnd);
      const rightRecords = candidate.slice(right, rightEnd);
      if (leftRecords.every(record => sameEvidence(record, first)) &&
          rightRecords.every(record => sameEvidence(record, first))) {
        const paired = Math.min(leftCount, rightCount);
        for (const record of leftRecords) duplicates.reference.add(record.index);
        for (const record of rightRecords) duplicates.candidate.add(record.index);
        // Unmatched copies precede the paired suffix of both recorded runs.
        for (let index = paired; index > 0; index--)
          matches.set(reference[leftEnd - index].index, candidate[rightEnd - index].index);
      }
    }
    left = leftEnd;
    right = rightEnd;
  }
  if (matches.size === previousMatchCount) return { reference, candidate };
  return {
    reference: reference.filter(record => !duplicates.reference.has(record.index)),
    candidate: candidate.filter(record => !duplicates.candidate.has(record.index)),
  };
}

function pairRecordedAttributes(
  reference: Occurrence[],
  candidate: Occurrence[],
  matches: Map<number, number>,
  insertions: Map<number, number>,
  removals: Map<number, number>,
  operation: AbortSignal,
) {
  const candidateByPayload = uniqueOccurrences(candidate, record => record.payload);
  const anchors: [number, number][] = [];
  for (const [payload, index] of uniqueOccurrences(reference, record => record.payload)) {
    operation.throwIfAborted();
    const other = candidateByPayload.get(payload);
    if (index !== undefined && other !== undefined) anchors.push([index, other]);
  }
  let left = 0;
  let right = 0;
  const pairUntil = (leftEnd: number, rightEnd: number) => {
    // Keep the unmatched prefix on the longer side and continue at the next exact pair.
    const pairs = Math.min(leftEnd - left, rightEnd - right);
    const next = reference[leftEnd - pairs];
    if (next && rightEnd - pairs > right)
      insertions.set(next.index, candidate[rightEnd - pairs - 1].index);
    if (next && leftEnd - pairs > left)
      removals.set(reference[leftEnd - pairs - 1].index, next.index);
    for (let index = pairs; index > 0; index--) {
      operation.throwIfAborted();
      matches.set(reference[leftEnd - index].index, candidate[rightEnd - index].index);
    }
    left = leftEnd;
    right = rightEnd;
  };
  for (const block of anchorBlocks(anchors)) {
    if (block.anchors.length !== 1) continue;
    const [leftAnchor, rightAnchor] = block.anchors[0];
    pairUntil(leftAnchor, rightAnchor);
    matches.set(reference[left++].index, candidate[right++].index);
  }
  pairUntil(reference.length, candidate.length);
}

function endsInRecordingOrder(records: Occurrence[]) {
  return records.every(({ end }, index) =>
    end !== null && (index === 0 || records[index - 1].end! <= end));
}

function recordedEndLookup(candidate: Occurrence[], tolerance: bigint, operation: AbortSignal) {
  const lookup = indexWindow(candidate, "end", tolerance);
  const query = (end: bigint | null) => lookup({ ...candidate[0], end });
  const closed = query(0n).points;
  const open = query(null).points;
  const positions = new Int32Array(candidate.length);
  const size = 2 ** Math.ceil(Math.log2(candidate.length));
  const minimum = new Int32Array(2 * size).fill(candidate.length);
  for (const [order, points] of [closed, open].entries()) {
    const offset = order === 0 ? 0 : closed.length;
    for (const [i, { index }] of points.entries()) {
      positions[index] = size + offset + i;
      minimum[positions[index]] = index;
    }
  }
  for (let i = size - 1; i > 0; i--)
    minimum[i] = Math.min(minimum[i * 2], minimum[i * 2 + 1]);

  let firstCandidate = 0;
  return (record: Occurrence, from: number) => {
    // Keep the first available recording index in each end-time range.
    for (; firstCandidate < from; firstCandidate++) {
      operation.throwIfAborted();
      let node = positions[firstCandidate];
      minimum[node] = candidate.length;
      while ((node = Math.floor(node / 2)) > 0)
        minimum[node] = Math.min(minimum[node * 2], minimum[node * 2 + 1]);
    }
    const { first, end } = lookup(record);
    const base = size + (record.end === null ? closed.length : 0);
    let match = candidate.length;
    for (let low = base + first, high = base + end; low < high;
      low = Math.floor(low / 2), high = Math.floor(high / 2)) {
      if (low % 2) match = Math.min(match, minimum[low++]);
      if (high % 2) match = Math.min(match, minimum[--high]);
    }
    return match;
  };
}

function pairRecordedEndTimes(
  reference: Occurrence[],
  candidate: Occurrence[],
  tolerance: bigint,
  orderedEnds: boolean,
  matches: Map<number, number>,
  equalEndSurplus: { reference: Set<number>; candidate: Set<number> },
  competingReferences: Set<number>,
  operation: AbortSignal,
) {
  let left = 0;
  let right = 0;
  const lookup = orderedEnds ? undefined : recordedEndLookup(candidate, tolerance, operation);
  const pair = () => matches.set(reference[left++].index, candidate[right++].index);
  const aligns = (a: bigint, b: bigint) => a - tolerance <= b && b <= a + tolerance;
  const sameEndRun = (records: Occurrence[], index: number) => {
    const end = records[index].end;
    let next = index + 1;
    while (next < records.length && records[next].end === end) {
      operation.throwIfAborted();
      next++;
    }
    return next;
  };
  while (left < reference.length && right < candidate.length) {
    operation.throwIfAborted();
    if (lookup) {
      const match = lookup(reference[left], right);
      if (match === candidate.length) {
        left++;
        continue;
      }
      right = match;
    } else {
      const end = reference[left].end!;
      const candidateEnd = candidate[right].end!;
      if (candidateEnd < end - tolerance) {
        right++;
        continue;
      }
      if (candidateEnd > end + tolerance) {
        left++;
        continue;
      }
    }
    if (reference[left].end === candidate[right].end &&
        (reference[left + 1]?.end === reference[left].end || candidate[right + 1]?.end === candidate[right].end)) {
      const leftEnd = sameEndRun(reference, left);
      const rightEnd = sameEndRun(candidate, right);
      const count = Math.min(leftEnd - left, rightEnd - right);
      // If the next window cannot pair, keep the leading exact ends on the
      // reference side. The remaining equal-end references enter that gap.
      if (orderedEnds && tolerance > 0n && leftEnd - left > rightEnd - right &&
          leftEnd < reference.length && rightEnd < candidate.length &&
          !aligns(reference[leftEnd].end!, candidate[rightEnd].end!)) {
        while (right < rightEnd) pair();
        continue;
      }
      while (left < leftEnd - count) equalEndSurplus.reference.add(reference[left++].index);
      while (right < rightEnd - count) equalEndSurplus.candidate.add(candidate[right++].index);
      while (left < leftEnd) pair();
    } else {
      if (orderedEnds) {
        const end = reference[left].end!;
        // A candidate can take the later reference when the next candidate
        // still has a partner after that reference.
        if (tolerance > 0n && left + 2 < reference.length && right + 1 < candidate.length) {
          const nextRefEnd = reference[left + 1].end!;
          const followingRefEnd = reference[left + 2].end!;
          const nextCandidateEnd = candidate[right + 1].end!;
          if (nextRefEnd <= candidate[right].end! + tolerance &&
              aligns(followingRefEnd, nextCandidateEnd)) {
            competingReferences.add(reference[left++].index);
            continue;
          }
        }
        // Reserve candidates whose end could also match the next reference.
        while (right + 1 < candidate.length && candidate[right + 1].end! <= end + tolerance &&
            (left + 1 === reference.length || candidate[right + 1].end! < reference[left + 1].end! - tolerance ||
              (tolerance > 0n && right + 2 < candidate.length &&
                aligns(reference[left + 1].end!, candidate[right + 2].end!)))) {
          operation.throwIfAborted();
          right++;
        }
      }
      pair();
    }
  }
}

function preferLaterReferenceEnds(
  reference: Occurrence[],
  candidate: Occurrence[],
  tolerance: bigint,
  matches: Map<number, number>,
  operation: AbortSignal,
) {
  const candidateIndices = [...matches.values()];
  const chosen = new Array<number>(candidateIndices.length);
  let left = reference.length - 1;
  for (let right = candidateIndices.length - 1; right >= 0; right--) {
    const end = candidate[candidateIndices[right]].end!;
    while (left >= 0 && reference[left].end! > end + tolerance) {
      operation.throwIfAborted();
      left--;
    }
    operation.throwIfAborted();
    // Keep the original association if a later choice cannot preserve every pair.
    if (left < 0 || reference[left].end! < end - tolerance) return;
    chosen[right] = reference[left--].index;
  }
  matches.clear();
  for (const [right, index] of chosen.entries()) matches.set(index, candidateIndices[right]);
}

type RecordedRun = { reference: Occurrence[]; candidate: Occurrence[] };

function pairRecordedOrder(
  reference: Occurrence[],
  candidate: Occurrence[],
  tolerance: bigint | undefined,
  matches: Map<number, number>,
  repeated: { reference: Set<number>; candidate: Set<number> },
  competingCandidates: Map<number, number> | undefined,
  competingSameTick: Map<number, RecordedRun> | undefined,
  endToleranceForPairing: bigint | undefined,
  outsideEndTolerance: Map<number, number>,
  attributeRuns: Map<number, RecordedRun> | undefined,
  operation: AbortSignal,
) {
  let left = 0;
  let right = 0;
  const endsWithinTolerance = (reference: Occurrence, candidate: Occurrence) => {
    if (endToleranceForPairing === undefined) return true;
    if (reference.end === null || candidate.end === null) return reference.end === candidate.end;
    const delta = candidate.end - reference.end;
    return -endToleranceForPairing <= delta && delta <= endToleranceForPairing;
  };
  while (left < reference.length && right < candidate.length) {
    operation.throwIfAborted();
    const start = reference[left].start;
    const candidateStart = candidate[right].start;
    if (tolerance !== undefined && candidateStart - start > tolerance) {
      left++;
      continue;
    }
    if (tolerance !== undefined && start - candidateStart > tolerance) {
      right++;
      continue;
    }
    let leftEnd = left + 1;
    let rightEnd = right + 1;
    const nextCandidate = candidate[rightEnd];
    const nextReference = reference[leftEnd];
    if (!endsWithinTolerance(reference[left], candidate[right])) {
      const nextCandidateFits = nextCandidate && tolerance !== undefined &&
        nextCandidate.start - start <= tolerance;
      const nextReferenceFits = nextReference && tolerance !== undefined &&
        nextReference.start - candidateStart <= tolerance;
      if (!nextCandidateFits && !nextReferenceFits) {
        outsideEndTolerance.set(reference[left].index, candidate[right].index);
        left++;
        right++;
      } else if (nextCandidateFits && (!nextReferenceFits || candidateStart < start)) {
        right++;
      } else {
        left++;
      }
      continue;
    }
    if (competingCandidates && tolerance !== undefined && candidateStart < start &&
        nextCandidate && start < nextCandidate.start && nextCandidate.start - start <= tolerance &&
        endsWithinTolerance(reference[left], nextCandidate) &&
        (!nextReference || nextReference.start - nextCandidate.start > tolerance) &&
        (!candidate[rightEnd + 1] || candidate[rightEnd + 1].start - start > tolerance)) {
      matches.set(reference[left].index, candidate[right].index);
      competingCandidates.set(reference[left].index, nextCandidate.index);
      left = leftEnd;
      right = rightEnd + 1;
      continue;
    }
    if ((tolerance !== undefined || attributeRuns) && start === candidateStart && endToleranceForPairing === undefined) {
      while (reference[leftEnd]?.start === start) leftEnd++;
      while (candidate[rightEnd]?.start === start) rightEnd++;
    }
    const referenceCount = leftEnd - left;
    const candidateCount = rightEnd - right;
    if (attributeRuns && Math.min(referenceCount, candidateCount) === 2 &&
        Math.max(referenceCount, candidateCount) === 3) {
      attributeRuns.set(reference[left].index, {
        reference: reference.slice(left, leftEnd),
        candidate: candidate.slice(right, rightEnd),
      });
    }
    if (competingSameTick && ((referenceCount === 2 && (candidateCount === 2 || candidateCount === 3)) ||
        (referenceCount === 3 && candidateCount === 4))) {
      const referenceRun = reference.slice(left, leftEnd);
      const candidateRun = candidate.slice(right, rightEnd);
      const first = referenceRun[0];
      if ([...referenceRun, ...candidateRun].some(record => record.payload !== first.payload || record.end !== first.end))
        competingSameTick.set(first.index, { reference: referenceRun, candidate: candidateRun });
    }
    const paired = Math.min(leftEnd - left, rightEnd - right);
    if (leftEnd - left > 1 || rightEnd - right > 1) {
      for (let index = left; index < leftEnd; index++) repeated.reference.add(reference[index].index);
      for (let index = right; index < rightEnd; index++) repeated.candidate.add(candidate[index].index);
    }
    for (let remaining = paired; remaining > 0; remaining--)
      matches.set(reference[leftEnd - remaining].index, candidate[rightEnd - remaining].index);
    left = leftEnd;
    right = rightEnd;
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
  left: { transactions: T[]; scale: string; warnings: string[]; truncated: boolean; recordingEndFs?: bigint },
  right: { transactions: T[]; scale: string; warnings: string[]; truncated: boolean; recordingEndFs?: bigint },
  operation: AbortSignal,
  readField: (transaction: T, name: string) => Json = field,
  preferPayloadWithinTolerance = false,
) {
  const recordedOrder = preferPayloadWithinTolerance && args.associationMode === "recordingOrder";
  const keys = recordedOrder ? [] : args.identity as string[] | undefined;
  if (!Array.isArray(keys) || (!recordedOrder && !keys.length) || keys.length > 16 ||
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
  const verdiTiming = args.timingMode === "verdi";
  const onlyTimes = verdiTiming && recordedOrder && checked?.length === 0;
  const onlyEndTime = onlyTimes && !compareStart && compareEnd;
  const onlyStartTime = onlyTimes && compareStart && !compareEnd;
  const endTime = (record: T, scale: bigint, recordingEndFs?: bigint) =>
    record.end === null ? (onlyEndTime ? recordingEndFs ?? null : null) : BigInt(record.end) * scale;
  const within = (delta: bigint, tolerance: bigint) => -tolerance <= delta && delta <= tolerance;
  const canPair = verdiTiming && compareStart
    ? (reference: Occurrence, candidate: Occurrence) => within(candidate.start - reference.start, startTolerance)
    : undefined;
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
    const [transactions, identityKeys, scale, shift, recordingEndFs] =
      side === "reference"
        ? ([a, referenceKeys, leftUnit, 0n, left.recordingEndFs] as const)
        : ([b, candidateKeys, rightUnit, offset, right.recordingEndFs] as const);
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
      const end = endTime(txn, scale, recordingEndFs);
      const phaseTiming = phases && JSON.stringify(phases.map(point => [
        point.channel ?? null, point.label, String(BigInt(point.tick) * scale - start),
      ]));
      group[side].push({
        index,
        start: start + shift,
        end: end === null ? null : end + shift,
        payload,
        phaseTiming,
        phaseEvidence: phases && JSON.stringify([payload, phaseTiming, phases.map(point => canonical(point.fields ?? {}))]),
      });
      groups.set(key, group);
    }
  }
  const matches = new Map<number, number>();
  const verdiStop = args.stopMode === "verdi";
  const maxDifferences = typeof args.maxDifferences === "number" ? args.maxDifferences : Infinity;
  const competingCandidates = new Map<number, number>();
  const competingSameTick = new Map<number, RecordedRun>();
  const attributeRuns = new Map<number, RecordedRun>();
  const outsideEndTolerance = new Map<number, number>();
  const equalEndSurplus = { reference: new Set<number>(), candidate: new Set<number>() };
  const competingEndReferences = new Set<number>();
  let orderedEndTimes = true;
  let fullReferenceEndScan = false;
  const attributesWithoutBeginTime = verdiTiming && recordedOrder && !compareStart && !onlyTimes;
  const endAttributeStop = attributesWithoutBeginTime && compareEnd && verdiStop;
  // The native end-and-attribute scan completes differences on both sides
  // and includes the boundary pair before stopping a continuous paired run.
  let stopAfterDifferences = endAttributeStop ? 2 * maxDifferences + 1 : maxDifferences;
  const attributeInsertions = new Map<number, number>();
  const attributeRemovals = new Map<number, number>();
  const ambiguous = {
    reference: new Set<number>(),
    candidate: new Set<number>(),
  };
  const duplicates = { reference: new Set<number>(), candidate: new Set<number>() };
  for (const group of groups.values()) {
    if (!group.reference.length || !group.candidate.length) continue;
    if (recordedOrder) {
      if (onlyEndTime) {
        orderedEndTimes = endsInRecordingOrder(group.reference) && endsInRecordingOrder(group.candidate);
        pairRecordedEndTimes(group.reference, group.candidate, endTolerance, orderedEndTimes, matches, equalEndSurplus,
          competingEndReferences, operation);
        const surplus = group.reference.length - group.candidate.length;
        fullReferenceEndScan = verdiStop && orderedEndTimes && endTolerance > 0n &&
          surplus > 0 && surplus <= maxDifferences && matches.size === group.candidate.length &&
          !equalEndSurplus.reference.size && !equalEndSurplus.candidate.size;
        const firstCandidate = matches.values().next().value;
        // A candidate discarded before the first pair does not spend the
        // budget for the following reference-side gaps.
        const candidatePrefix = firstCandidate === 1 && matches.size + 1 === group.candidate.length;
        if (fullReferenceEndScan ||
            (verdiStop && orderedEndTimes && endTolerance > 0n && surplus > 0 && candidatePrefix &&
              group.reference.length - matches.size <= maxDifferences &&
              !equalEndSurplus.reference.size && !equalEndSurplus.candidate.size))
          preferLaterReferenceEnds(group.reference, group.candidate, endTolerance, matches, operation);
        if (verdiStop && orderedEndTimes && endTolerance > 0n && surplus < 0 &&
            competingEndReferences.has(0) && matches.get(1) === 0 && matches.get(2) === 2 &&
            matches.size + 1 === group.reference.length &&
            !equalEndSurplus.reference.size && !equalEndSurplus.candidate.size) {
          // When the next window has a record on each side, start with the
          // earlier admissible reference and carry the later one into the gap.
          const pairs = [...matches].slice(1);
          matches.clear();
          matches.set(0, 0);
          for (const [reference, candidate] of pairs) matches.set(reference, candidate);
          competingEndReferences.delete(0);
        }
        continue;
      }
      const hasSameTick = (records: Occurrence[]) => records.some((record, index) =>
        index > 0 && record.start === records[index - 1].start);
      if (attributesWithoutBeginTime && group.reference.length !== group.candidate.length &&
          !hasSameTick(group.reference) && !hasSameTick(group.candidate)) {
        pairRecordedAttributes(group.reference, group.candidate, matches, attributeInsertions, attributeRemovals, operation);
        continue;
      }
      const pairingStartTolerance = compareStart ? onlyStartTime ? 0n : startTolerance : undefined;
      pairRecordedOrder(group.reference, group.candidate, pairingStartTolerance,
        matches, duplicates, verdiTiming && verdiStop ? competingCandidates : undefined,
        verdiTiming && verdiStop && !onlyStartTime && !attributesWithoutBeginTime ? competingSameTick : undefined,
        onlyTimes && compareStart && compareEnd ? endTolerance : undefined, outsideEndTolerance,
        attributesWithoutBeginTime ? attributeRuns : undefined, operation);
      continue;
    }
    const active = canPair
      ? pairRepeatedIntervals(group.reference, group.candidate, startTolerance, matches, duplicates, operation)
      : group;
    if (active.reference.length && active.candidate.length)
      associateOccurrences(
        active.reference,
        active.candidate,
        matches,
        ambiguous,
        operation,
        matchWindow,
        canPair,
      );
  }
  for (const side of ["reference", "candidate"] as const)
    for (const index of ambiguous[side])
      gaps.push({ side, index, reason: "ambiguousIdentity" });
  const matchedCandidates = new Set(matches.values());
  const reservedCandidates = new Set(competingCandidates.values());
  for (const index of outsideEndTolerance.values()) reservedCandidates.add(index);
  for (const run of competingSameTick.values())
    if (run.candidate.length > run.reference.length) reservedCandidates.add(run.candidate[0].index);
  if (verdiStop)
    for (const run of attributeRuns.values())
      if (run.candidate.length > run.reference.length) reservedCandidates.add(run.candidate[0].index);
  const occurrenceByKey = new Map<string, number>();
  let differenceCount = 0;
  let discardedPairs = 0;
  let comparedPastLimit = false;
  type ComparisonRow = {
    index: number;
    key: string;
    side: "reference" | "candidate";
    candidateIndex?: number | null;
    finishWindow?: boolean;
    countsTowardLimit?: boolean;
  };
  const equivalent = (a: Occurrence, b: Occurrence | undefined) =>
    b && a.payload === b.payload && (!compareEnd || a.end === b.end);
  function* compareAttributeRun(run: RecordedRun, key: string): Generator<ComparisonRow, number | undefined> {
    const { reference, candidate } = run;
    const extraCandidate = candidate.length > reference.length;
    const shorter = extraCandidate ? reference : candidate;
    const longer = extraCandidate ? candidate : reference;
    const limit = maxDifferences - differenceCount;
    const referenceOnly = (record: Occurrence): ComparisonRow =>
      ({ index: record.index, key, side: "reference", candidateIndex: null, finishWindow: true });
    const candidateOnly = (record: Occurrence): ComparisonRow =>
      ({ index: record.index, key, side: "candidate", finishWindow: true });
    const pair = (left: Occurrence, right: Occurrence, countsTowardLimit = true): ComparisonRow =>
      ({ index: left.index, key, side: "reference", candidateIndex: right.index,
        finishWindow: true, countsTowardLimit });
    const identical = [...shorter, ...longer].every(record => equivalent(shorter[0], record));
    const crossed = !equivalent(shorter[0], shorter[1]) &&
      equivalent(shorter[0], longer[2]) && equivalent(shorter[1], longer[0]) &&
      !equivalent(shorter[0], longer[1]) && !equivalent(shorter[1], longer[1]);

    const shorterRecords = extraCandidate ? a : b;
    const crossedFields = crossed && checked && (!compareEnd || checked.length > 1) && checked.every(name =>
      JSON.stringify(canonical(readField(shorterRecords[shorter[0].index], name))) !==
        JSON.stringify(canonical(readField(shorterRecords[shorter[1].index], name))));
    if (crossedFields && (limit <= 3 || !compareEnd)) {
      discardedPairs++;
      if (!extraCandidate) {
        yield candidateOnly(shorter[0]);
        yield pair(longer[0], shorter[1]);
        yield referenceOnly(longer[1]);
        yield referenceOnly(longer[2]);
      } else if (limit <= 3) {
        yield referenceOnly(shorter[0]);
        yield pair(shorter[1], longer[0]);
        yield candidateOnly(longer[1]);
        if (limit === 3) yield candidateOnly(longer[2]);
      } else {
        yield candidateOnly(longer[0]);
        yield candidateOnly(longer[1]);
        yield pair(shorter[0], longer[2]);
        yield referenceOnly(shorter[1]);
      }
      if (limit <= 3) return limit === 3 ? (extraCandidate ? 2 : 1) : 0;
      return;
    }

    // With one remaining error and a differing candidate run, the scan
    // consumes the two records it reached first and leaves the extra record.
    if (!identical && limit <= 1 && extraCandidate) {
      yield pair(shorter[0], longer[0]);
      yield pair(shorter[1], longer[1]);
      return 0;
    }
    const surplus = extraCandidate ? candidateOnly(longer[0]) : referenceOnly(longer[0]);
    yield { ...surplus, countsTowardLimit: false };
    for (let i = 0; i < shorter.length; i++) {
      const left = extraCandidate ? shorter[i] : longer[i + 1];
      const right = extraCandidate ? longer[i + 1] : shorter[i];
      yield pair(left, right, i === 0);
    }
    if (identical && limit <= 1) return extraCandidate ? 2 : 1;
    if (!identical && limit <= 1) return 0;
    if (!identical && !compareEnd && limit === 2) return extraCandidate ? 2 : 1;
  }
  function* compareSameTick(run: RecordedRun, key: string): Generator<ComparisonRow> {
    let left = 0;
    let right = 0;
    const { reference, candidate } = run;
    while (left < reference.length && right < candidate.length) {
      const a = reference[left];
      const b = candidate[right];
      if (!equivalent(a, b) && equivalent(b, reference[left + 1])) {
        discardedPairs++;
        left++;
        yield { index: a.index, key, side: "reference" as const, candidateIndex: null };
      } else if (!equivalent(a, b) && equivalent(a, candidate[right + 1])) {
        right++;
        yield { index: b.index, key, side: "candidate" as const };
      } else {
        left++;
        right++;
        yield { index: a.index, key, side: "reference" as const, candidateIndex: b.index };
      }
    }
    for (const record of reference.slice(left)) {
      discardedPairs++;
      yield { index: record.index, key, side: "reference" as const, candidateIndex: null };
    }
    for (const record of candidate.slice(right))
      yield { index: record.index, key, side: "candidate" as const };
  }
  function* endTimeOrder(stopBeforeFinalPair = false): Generator<ComparisonRow> {
    let left = 0;
    let right = 0;
    for (const [referenceIndex, candidateIndex] of matches) {
      // Emit the single-sided records between the previous and current matched ends.
      const hasMissingReferenceRecords = left < referenceIndex;
      // An isolated end mismatch in a nested stream counts as one window.
      // Report both sides and the pair that resynchronizes the streams.
      const isolatedMismatch = verdiStop && !orderedEndTimes &&
        referenceIndex - left === 1 && candidateIndex - right <= 1;
      const initialPairFollowsTwoUnmatched = verdiStop && left === 0 && right === 0 &&
        referenceIndex === 1 && candidateIndex === 1;
      const finishWindow = stopBeforeFinalPair || isolatedMismatch || initialPairFollowsTwoUnmatched;
      for (; right < candidateIndex; right++) {
        yield { index: right, key: candidateKeys.get(right)!, side: "candidate", finishWindow: stopBeforeFinalPair,
          countsTowardLimit: !verdiStop || (hasMissingReferenceRecords && !isolatedMismatch &&
            !equalEndSurplus.candidate.has(right)) };
      }
      for (; left < referenceIndex; left++)
        yield { index: left, key: referenceKeys.get(left)!, side: "reference",
          finishWindow,
          countsTowardLimit: !verdiStop || (!equalEndSurplus.reference.has(left) && !competingEndReferences.has(left)) };
      if (stopBeforeFinalPair && referenceIndex === a.length - 1) return;
      yield { index: left++, key: referenceKeys.get(referenceIndex)!, side: "reference",
        finishWindow };
      if (!stopBeforeFinalPair && finishWindow && differenceCount >= maxDifferences) return;
      right = candidateIndex + 1;
    }
    for (; right < b.length; right++)
      yield { index: right, key: candidateKeys.get(right)!, side: "candidate",
        countsTowardLimit: !verdiStop || left < a.length };
    for (; left < a.length; left++)
      yield { index: left, key: referenceKeys.get(left)!, side: "reference" };
  }
  function* exactEndTimeOrder(): Generator<ComparisonRow> {
    let left = 0;
    let right = 0;
    let allowance = maxDifferences;
    let lastMismatch: "reference" | "candidate" | undefined;
    const referenceOnly = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", candidateIndex: null, finishWindow: true });
    const candidateOnly = (index: number): ComparisonRow =>
      ({ index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true });
    const paired = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true });
    function* window(leftEnd: number, rightEnd: number, hasPair: boolean): Generator<ComparisonRow, boolean> {
      let leftCount = 0;
      let rightCount = 0;
      for (let i = left; i < leftEnd; i++) {
        operation.throwIfAborted();
        if (!equalEndSurplus.reference.has(i)) leftCount++;
      }
      for (let i = right; i < rightEnd; i++) {
        operation.throwIfAborted();
        if (!equalEndSurplus.candidate.has(i)) rightCount++;
      }
      // With enough budget Verdi presents the entire unmatched window by side.
      if (leftCount + rightCount <= allowance) {
        const mismatchCount = leftCount + rightCount;
        if (mismatchCount) {
          lastMismatch = leftCount === 0 ? "candidate" : rightCount === 0 ? "reference" : undefined;
          // A single-sided gap also checks the opposite side before the next window.
          allowance = Math.max(0, allowance - mismatchCount - Number(lastMismatch !== undefined));
        }
        while (right < rightEnd) yield candidateOnly(right++);
        while (left < leftEnd) yield referenceOnly(left++);
        return true;
      }
      if (allowance === 0) {
        if (lastMismatch === "reference" && right < rightEnd) yield candidateOnly(right++);
        return false;
      }
      if (leftCount === 0 || rightCount === 0) {
        if (leftCount === 0) {
          while (right < rightEnd && allowance > 0) {
            if (!equalEndSurplus.candidate.has(right)) allowance--;
            yield candidateOnly(right++);
          }
        } else if (hasPair) {
          // The candidate at the resynchronization point was probed before the reference gap stopped.
          yield candidateOnly(rightEnd);
          discardedPairs++;
        }
        return false;
      }
      // A partial two-sided scan alternates between the candidate and reference
      // until the active window closes or the comparison stops.
      const rounds = hasPair ? Math.ceil(allowance / 2) : Math.max(1, Math.floor(allowance / 2));
      for (let round = 0; round < rounds; round++) {
        if (right < rightEnd) yield candidateOnly(right++);
        if (left < leftEnd) yield referenceOnly(left++);
      }
      if (hasPair && left === leftEnd && rightEnd - right <= 1) {
        if (right < rightEnd) yield candidateOnly(right++);
        yield paired(left);
      }
      return false;
    }
    for (const [leftEnd, rightEnd] of matches) {
      if (!(yield* window(leftEnd, rightEnd, true))) return;
      yield paired(left++);
      right++;
    }
    yield* window(a.length, b.length, false);
  }
  function orderedToleranceGaps() {
    // Recovering through successive small gaps uses the active comparison
    // window, including any surplus candidate seen before the first gap.
    if (!verdiStop || endTolerance === 0n || !orderedEndTimes || !Number.isFinite(maxDifferences)) return;
    let left = 0;
    let right = 0;
    let prefix = 0;
    let size = 0;
    const gaps: { reference: number; candidate: number; leftCount: number; rightCount: number }[] = [];
    for (const [reference, candidate] of matches) {
      operation.throwIfAborted();
      const leftCount = reference - left;
      const rightCount = candidate - right;
      if (leftCount || rightCount) {
        if (!leftCount && rightCount === 1 && !prefix && !gaps.length &&
            !equalEndSurplus.candidate.has(right)) {
          prefix++;
        } else if (leftCount > 0 && leftCount <= 2 && rightCount > 0 && rightCount <= 2) {
          gaps.push({ reference, candidate, leftCount, rightCount });
        } else {
          return;
        }
        size += leftCount + rightCount;
      }
      left = reference + 1;
      right = candidate + 1;
    }
    if (left !== a.length || right !== b.length || gaps.length < 2 ||
        equalEndSurplus.reference.size || equalEndSurplus.candidate.size || competingEndReferences.size) return;
    return { gaps, prefix, size };
  }
  function* toleranceGapOrder(scan: NonNullable<ReturnType<typeof orderedToleranceGaps>>): Generator<ComparisonRow> {
    let left = 0;
    let right = 0;
    let gapIndex = 0;
    let allowance = maxDifferences;
    let previousGap: typeof scan.gaps[number] | undefined;
    const full = allowance >= scan.size;
    const referenceOnly = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true });
    const candidateOnly = (index: number): ComparisonRow =>
      ({ index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true });
    for (const [reference, candidate] of matches) {
      const gap = scan.gaps[gapIndex];
      if (!full && gap?.reference === reference) {
        const { leftCount, rightCount } = gap;
        const size = leftCount + rightCount;
        const previousExtraReference = previousGap?.leftCount === 2 && previousGap.rightCount === 1;
        const continueAtLimit = previousExtraReference && !scan.prefix;
        if (previousGap && allowance <= 0 && !continueAtLimit) return;
        const referenceFirst = scan.prefix > 0 && !previousExtraReference ||
          !scan.prefix && previousGap?.rightCount === 2 && previousGap.leftCount === 1;
        const required = leftCount > 1 ? 3 - scan.prefix
          : continueAtLimit ? size : previousGap ? 1 : 0;
        const canPair = maxDifferences >= required + scan.prefix && allowance >= required;
        if (referenceFirst) yield referenceOnly(left++);
        if (canPair || !referenceFirst) yield candidateOnly(right++);
        if (!canPair) {
          if (!referenceFirst && left < reference) yield referenceOnly(left++);
          return;
        }
        while (left < reference || right < candidate) {
          if (left < reference) yield referenceOnly(left++);
          if (right < candidate) yield candidateOnly(right++);
        }
        allowance -= size;
        previousGap = gap;
        gapIndex++;
      } else {
        for (; right < candidate; right++) {
          if (!full) allowance--;
          yield candidateOnly(right);
        }
        for (; left < reference; left++) yield referenceOnly(left);
      }
      yield referenceOnly(left++);
      right = candidate + 1;
      if (!full && gap?.reference === reference && allowance < 0) return;
    }
  }
  function leadingEndGap() {
    if (!verdiStop || !orderedEndTimes || !Number.isFinite(maxDifferences) ||
        !matches.size || equalEndSurplus.reference.size || equalEndSurplus.candidate.size ||
        competingEndReferences.size) return;
    const [referenceGap, candidateGap] = matches.entries().next().value!;
    const shorterGap = Math.min(referenceGap, candidateGap);
    const longerGap = Math.max(referenceGap, candidateGap);
    if (!(shorterGap === 2 && longerGap >= 3 || shorterGap === 3 && longerGap === 4)) return;
    let paired = 0;
    for (const [reference, candidate] of matches) {
      operation.throwIfAborted();
      if (reference !== referenceGap + paired || candidate !== candidateGap + paired) return;
      paired++;
    }
    const candidateLonger = candidateGap > referenceGap;
    if (a.length !== referenceGap + paired + Number(!candidateLonger) ||
        b.length !== candidateGap + paired + Number(candidateLonger)) return;
    return { referenceGap, candidateGap, candidateLonger, paired };
  }
  function* leadingEndGapOrder(gap: NonNullable<ReturnType<typeof leadingEndGap>>): Generator<ComparisonRow> {
    const { referenceGap, candidateGap, candidateLonger, paired } = gap;
    const referenceOnly = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", candidateIndex: null, finishWindow: true });
    const candidateOnly = (index: number): ComparisonRow =>
      ({ index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true });
    const full = maxDifferences >= referenceGap + candidateGap;
    const alternatingLargeGap = referenceGap === 3 && candidateGap === 4;
    const reverseLargeGap = referenceGap === 4 && candidateGap === 3;
    if (!full && reverseLargeGap) {
      const candidatePrefix = maxDifferences < referenceGap ? 1 : candidateGap - 1;
      for (let right = 0; right < candidatePrefix; right++) yield candidateOnly(right);
      if (maxDifferences < referenceGap + candidateGap - 1) return;
      yield referenceOnly(0);
      yield candidateOnly(candidateGap - 1);
      for (let left = 1; left < referenceGap; left++) yield referenceOnly(left);
    } else if (full || !candidateLonger && maxDifferences > referenceGap) {
      for (let right = 0; right < candidateGap; right++) yield candidateOnly(right);
      for (let left = 0; left < referenceGap; left++) yield referenceOnly(left);
    } else if (candidateLonger && maxDifferences >= candidateGap - Number(!alternatingLargeGap)) {
      // With insufficient budget for the full gap, scan the candidate prefix
      // before alternating the remaining unmatched records with the reference.
      let right = 0;
      while (right <= candidateGap - referenceGap) yield candidateOnly(right++);
      for (let left = 0; left < referenceGap; left++) {
        yield referenceOnly(left);
        if (right < candidateGap) yield candidateOnly(right++);
      }
    } else {
      yield candidateOnly(0);
      return;
    }
    const pairsToFinish = full || referenceGap === 2 && candidateGap >= 4 ? paired : 1;
    for (let left = referenceGap; left < referenceGap + pairsToFinish; left++)
      yield { index: left, key: referenceKeys.get(left)!, side: "reference", finishWindow: true };
    if (pairsToFinish === paired && (full || candidateLonger)) {
      if (candidateLonger) yield candidateOnly(b.length - 1);
      else yield referenceOnly(a.length - 1);
    }
  }
  function earlyEndRecovery() {
    if (!verdiStop || !orderedEndTimes || endTolerance === 0n || !Number.isFinite(maxDifferences) ||
        matches.size < 2 || equalEndSurplus.reference.size || equalEndSurplus.candidate.size ||
        competingEndReferences.size) return;
    const pairs = matches.entries();
    const [referenceGap, candidateGap] = pairs.next().value!;
    const referenceLeads = referenceGap === 1 && candidateGap === 0;
    if (!referenceLeads && (Math.min(referenceGap, candidateGap) !== 1 ||
        Math.max(referenceGap, candidateGap) > 3)) return;
    const referenceEnd = endTime(a[referenceGap], leftUnit, left.recordingEndFs)!;
    const candidateEnd = endTime(b[candidateGap], rightUnit, right.recordingEndFs)! + offset;
    if (referenceEnd === candidateEnd) return;
    const candidateLonger = referenceLeads || candidateGap > referenceGap;
    const [nextReference, nextCandidate] = pairs.next().value!;
    if (referenceLeads && (nextReference !== referenceGap + 1 || nextCandidate !== candidateGap + 3)) return;
    let reference = referenceGap + 1;
    let candidate = candidateGap + 1;
    const surplusReference = nextReference - reference;
    const surplusCandidate = nextCandidate - candidate;
    // After the first pair the scan may cross another gap before the
    // remaining pairs become contiguous.
    if (!referenceLeads && (surplusReference || surplusCandidate) &&
        (surplusReference !== Number(!candidateLonger) || surplusCandidate !== Number(candidateLonger))) return;
    reference = nextReference + 1;
    candidate = nextCandidate + 1;
    for (const [matchReference, matchCandidate] of pairs) {
      operation.throwIfAborted();
      if (matchReference !== reference++ || matchCandidate !== candidate++) return;
    }
    if (reference + Number(!candidateLonger) !== a.length ||
        candidate + Number(candidateLonger) !== b.length) return;
    return { referenceGap, candidateGap, candidateLonger, referenceLeads, nextReference,
      surplusReference, surplusCandidate };
  }
  function* earlyEndRecoveryOrder(scan: NonNullable<ReturnType<typeof earlyEndRecovery>>): Generator<ComparisonRow> {
    const { referenceGap, candidateGap, candidateLonger, referenceLeads, nextReference,
      surplusReference, surplusCandidate } = scan;
    const referenceOnly = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", candidateIndex: null, finishWindow: true });
    const candidateOnly = (index: number): ComparisonRow =>
      ({ index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true });
    const paired = (index: number): ComparisonRow =>
      ({ index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true });
    const firstGapSize = referenceGap + candidateGap;
    const canRecover = maxDifferences >= (candidateLonger ? candidateGap - 1 : referenceGap);
    if (!canRecover) {
      yield candidateOnly(0);
      return;
    }
    const candidatePrefix = Math.min(candidateGap, maxDifferences);
    for (let right = 0; right < candidatePrefix; right++) yield candidateOnly(right);
    for (let left = 0; left < referenceGap; left++) yield referenceOnly(left);
    for (let right = candidatePrefix; right < candidateGap; right++) yield candidateOnly(right);
    yield paired(referenceGap);
    const complete = maxDifferences >= firstGapSize + surplusReference + surplusCandidate;
    if (surplusReference && complete) yield referenceOnly(referenceGap + 1);
    if (maxDifferences >= firstGapSize)
      for (let count = 1; count <= surplusCandidate; count++) yield candidateOnly(candidateGap + count);
    if (complete) {
      const referenceEnd = a.length - Number(!candidateLonger);
      for (let index = nextReference; index < referenceEnd; index++) yield paired(index);
      if (candidateLonger) yield candidateOnly(b.length - 1);
      else yield referenceOnly(a.length - 1);
    } else if (referenceLeads || candidateLonger && (surplusCandidate && maxDifferences === firstGapSize ||
        !surplusCandidate && candidateGap === 3 && maxDifferences === candidateGap - 1)) {
      yield paired(nextReference);
    }
  }
  function referenceEndGap() {
    if (!verdiStop || !orderedEndTimes || endTolerance === 0n || !b.length || matches.size !== b.length ||
        equalEndSurplus.reference.size || equalEndSurplus.candidate.size) return;
    const unmatched = a.length - b.length;
    if (unmatched < maxDifferences) return;
    let displacement = 0;
    let recoveryCandidate = 0;
    let multipleGaps = false;
    for (const [reference, candidate] of matches) {
      operation.throwIfAborted();
      const nextDisplacement = reference - candidate;
      if (nextDisplacement === displacement) continue;
      if (nextDisplacement < displacement) return;
      if (displacement) multipleGaps = true;
      else recoveryCandidate = candidate;
      displacement = nextDisplacement;
    }
    if (!displacement) return;
    if (maxDifferences < displacement && (multipleGaps || competingEndReferences.size)) return;
    return { size: displacement, recoveryCandidate };
  }
  function limitedCandidateEndPrefix() {
    if (!verdiStop || !orderedEndTimes || endTolerance === 0n ||
        a.length < 2 || matches.size !== a.length || b.length <= a.length ||
        equalEndSurplus.reference.size || equalEndSurplus.candidate.size || competingEndReferences.size) return;
    let reference = 0;
    while (reference < a.length && matches.get(reference) === reference) {
      operation.throwIfAborted();
      reference++;
    }
    // A candidate-only gap follows the competing pair. The rest of the
    // reference stream has a contiguous match on the candidate side.
    if (reference + 1 >= a.length) return;
    const firstPair = matches.get(reference)!;
    const recoveryPair = matches.get(reference + 1)!;
    if (recoveryPair <= firstPair + 1 || maxDifferences >= recoveryPair - reference - 1) return;
    for (let index = reference + 2; index < a.length; index++) {
      operation.throwIfAborted();
      if (matches.get(index) !== recoveryPair + index - reference - 1) return;
    }
    const referenceEnd = endTime(a[reference], leftUnit, left.recordingEndFs)!;
    let first = firstPair;
    while (first > reference &&
        endTime(b[first - 1], rightUnit, right.recordingEndFs)! + offset >= referenceEnd - endTolerance) {
      operation.throwIfAborted();
      first--;
    }
    const choices = firstPair - first + 1;
    if (choices < 2) return;
    const prefix = first - reference;
    const candidate = prefix > 0 || maxDifferences > 2 ? first : first + 1;
    return { reference, candidate };
  }
  function limitedTerminalEndPair() {
    if (!verdiStop || !orderedEndTimes || endTolerance === 0n || a.length < 2 ||
        matches.size !== a.length || maxDifferences >= b.length - a.length ||
        equalEndSurplus.reference.size || equalEndSurplus.candidate.size || competingEndReferences.size) return;
    const reference = a.length - 1;
    const candidate = matches.get(reference)!;
    if (candidate <= reference + 1 || b.length - candidate < 3) return;
    for (let index = 0; index < reference; index++) {
      operation.throwIfAborted();
      if (matches.get(index) !== index) return;
    }
    const end = endTime(a[reference], leftUnit, left.recordingEndFs)!;
    const previous = endTime(b[candidate - 1], rightUnit, right.recordingEndFs)! + offset;
    if (previous < end - endTolerance) return;
    return { reference, candidate: candidate - 1 };
  }
  function crossesEndLimitBeforeFinalPair() {
    if (!verdiStop || !orderedEndTimes || endTolerance === 0n || a.length < 4 ||
        matches.get(0) !== 0 || matches.size + 1 !== a.length ||
        equalEndSurplus.reference.size || equalEndSurplus.candidate.size || competingEndReferences.size) return false;
    const finalCandidate = matches.get(a.length - 1);
    // A two-sided gap can spend the remaining candidate-side allowance
    // before the final match when a candidate tail is still pending.
    return finalCandidate !== undefined && finalCandidate === b.length - 2 &&
      matches.get(a.length - 2) === finalCandidate - 1 && maxDifferences === finalCandidate + 1 - matches.size;
  }
  function* comparisonOrder(): Generator<ComparisonRow> {
    if (onlyEndTime) {
      const candidateWindow = limitedCandidateEndPrefix() ?? limitedTerminalEndPair();
      if (candidateWindow) {
        const { reference, candidate } = candidateWindow;
        for (let index = 0; index < reference; index++)
          yield { index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true };
        for (let index = reference; index < candidate; index++)
          yield { index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true };
        yield { index: reference, key: referenceKeys.get(reference)!, side: "reference",
          candidateIndex: candidate, finishWindow: true };
        if (reference === a.length - 1)
          for (let index = candidate + 1; index < b.length; index++)
            yield { index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true };
        return;
      }
      // When all candidate transactions can pair and the budget covers all
      // surplus reference records, keep every pair found by the full scan.
      if (fullReferenceEndScan) {
        for (const [index, key] of referenceKeys)
          yield { index, key, side: "reference", finishWindow: true };
        return;
      }
      const referenceGap = referenceEndGap();
      if (referenceGap) {
        if (maxDifferences < referenceGap.size) {
          // The scan probes the candidate at the recovery point, then
          // stops before consuming any of the unmatched reference records.
          const recovery = referenceGap.recoveryCandidate;
          for (let index = 0; index < recovery; index++)
            yield { index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true };
          discardedPairs++;
          yield { index: recovery, key: candidateKeys.get(recovery)!, side: "candidate", finishWindow: true };
        }
        // With the budget exhausted at the end of the gap and an unmatched
        // reference tail remaining, Verdi leaves the comparison table empty.
        return;
      }
      const scan = orderedToleranceGaps();
      const leading = scan ? undefined : leadingEndGap();
      const recovered = scan || leading ? undefined : earlyEndRecovery();
      if (scan) yield* toleranceGapOrder(scan);
      else if (leading) yield* leadingEndGapOrder(leading);
      else if (recovered) yield* earlyEndRecoveryOrder(recovered);
      else yield* (verdiStop && endTolerance === 0n && Number.isFinite(maxDifferences)
        ? exactEndTimeOrder() : endTimeOrder(crossesEndLimitBeforeFinalPair()));
      return;
    }
    const candidateOnly = Array.from(candidateKeys).filter(([index]) =>
      !matchedCandidates.has(index) && !reservedCandidates.has(index));
    const startDifferences = referenceKeys.size + candidateKeys.size - 2 * matches.size;
    const fullStartComparison = onlyStartTime && verdiStop &&
      (maxDifferences > startDifferences || startTolerance === 0n && maxDifferences === startDifferences);
    if (onlyStartTime && verdiStop && startTolerance > 0n && !fullStartComparison &&
        maxDifferences >= 3 && !duplicates.reference.size && !duplicates.candidate.size && a.length && b.length) {
      let left = 0;
      let right = 0;
      let allowance = maxDifferences;
      const referenceStart = (index: number) => BigInt(a[index].start) * leftUnit;
      const candidateStart = (index: number) => BigInt(b[index].start) * rightUnit + offset;
      const referenceRow = (index: number): ComparisonRow =>
        ({ index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true });
      const candidateRow = (index: number): ComparisonRow =>
        ({ index, key: candidateKeys.get(index)!, side: "candidate", finishWindow: true });
      const startsWithinTolerance = () => left < a.length && right < b.length &&
        !matches.has(left) && !matchedCandidates.has(right) &&
        within(candidateStart(right) - referenceStart(left), startTolerance);
      const sharesCandidate = () => {
        const start = referenceStart(left);
        return candidateStart(right) > start && left + 1 < a.length && !matches.has(left + 1) &&
          referenceStart(left + 1) > candidateStart(right) && referenceStart(left + 1) <= start + startTolerance;
      };
      function* finishStartWindow(referenceFirst: boolean): Generator<ComparisonRow> {
        const end = referenceStart(left) + startTolerance;
        // When one candidate lies between two nearby reference starts,
        // the scan accounts for those two reference records together.
        if (sharesCandidate()) {
          yield candidateRow(right++);
          yield referenceRow(left++);
          yield referenceRow(left++);
          return;
        }
        if (!referenceFirst) yield candidateRow(right++);
        yield referenceRow(left++);
        while (right < b.length && !matchedCandidates.has(right) && candidateStart(right) <= end)
          yield candidateRow(right++);
      }
      while (left < a.length && right < b.length && allowance > 0) {
        operation.throwIfAborted();
        const delta = candidateStart(right) - referenceStart(left);
        if (matches.get(left) === right) {
          yield referenceRow(left++);
          right++;
          continue;
        }
        if (matches.has(left) || matchedCandidates.has(right) || !within(delta, startTolerance)) {
          if (delta < 0n) yield candidateRow(right++);
          else yield referenceRow(left++);
          allowance--;
          if (!allowance && delta < 0n && right < b.length) {
            if (matches.get(left) === right) yield referenceRow(left++);
            else if (startsWithinTolerance()) yield* finishStartWindow(false);
          }
          continue;
        }
        const end = referenceStart(left) + startTolerance;
        let next = right + 1;
        while (next < b.length && !matchedCandidates.has(next) && candidateStart(next) <= end) {
          operation.throwIfAborted();
          next++;
        }
        const shared = next === right + 1 && sharesCandidate();
        const windowSize = next - right + (shared ? 2 : 1);
        if (allowance > windowSize) {
          if (shared) yield* finishStartWindow(false);
          else {
            while (right < next) yield candidateRow(right++);
            yield referenceRow(left++);
          }
          allowance -= windowSize;
          continue;
        }
        const referenceFirst = allowance === 1;
        yield* finishStartWindow(referenceFirst);
        if (left < a.length && right < b.length && (matches.get(left) === right || startsWithinTolerance())) {
          if (matches.get(left) === right) yield referenceRow(left);
          else yield* finishStartWindow(referenceFirst);
        }
        return;
      }
      while (allowance > 0 && left < a.length) {
        yield referenceRow(left++);
        allowance--;
      }
      while (allowance > 0 && right < b.length) {
        yield candidateRow(right++);
        allowance--;
      }
      return;
    }
    if (onlyStartTime && verdiStop && !fullStartComparison && maxDifferences <= 2 &&
        startTolerance > 0n && !duplicates.reference.size && !duplicates.candidate.size) {
      const referenceStart = (index: number) => BigInt(a[index].start) * leftUnit;
      const candidateStart = (index: number) => BigInt(b[index].start) * rightUnit + offset;
      let first = 0;
      while (first < a.length && matches.get(first) === first) {
        operation.throwIfAborted();
        first++;
      }
      if (first < a.length && candidateOnly[0]?.[0] === first && !matches.has(first) &&
          within(candidateStart(first) - referenceStart(first), startTolerance)) {
        // Verdi finishes the initial begin-time window, including single-sided
        // records. The smaller limit starts the scan with the reference.
        const candidateRow = ([index, key]: [number, string]): ComparisonRow =>
          ({ index, key, side: "candidate", finishWindow: true });
        const referenceRow = (index: number): ComparisonRow =>
          ({ index, key: referenceKeys.get(index)!, side: "reference", finishWindow: true });
        for (let index = 0; index < first; index++) yield referenceRow(index);
        if (maxDifferences === 1) yield referenceRow(first);
        yield candidateRow(candidateOnly[0]);
        if (maxDifferences === 2) yield referenceRow(first);
        const second = first + 1;
        if (a.length > second && candidateOnly[1]?.[0] === second && !matches.has(second) &&
            within(candidateStart(second) - referenceStart(second), startTolerance)) {
          if (maxDifferences === 1) yield referenceRow(second);
          yield candidateRow(candidateOnly[1]);
          if (maxDifferences === 2) yield referenceRow(second);
          for (let next = 2; next < candidateOnly.length && candidateOnly[next][0] === first + next &&
              candidateStart(first + next) <= referenceStart(second) + startTolerance; next++)
            yield candidateRow(candidateOnly[next]);
        }
        return;
      }
    }
    let next = 0;
    let consumedReference: number | undefined;
    for (const [index, key] of referenceKeys) {
      if (consumedReference !== undefined && index <= consumedReference) continue;
      const afterRemoval = attributeRemovals.get(index);
      if (endAttributeStop && afterRemoval !== undefined && differenceCount >= maxDifferences) {
        // At a one-difference limit, a reference insertion can finish the
        // next displaced end-time pair before leaving the window.
        const paired = matches.get(afterRemoval);
        const referenceEnd = endTime(a[afterRemoval], leftUnit, left.recordingEndFs);
        const candidateEnd = paired === undefined ? null : endTime(b[paired], rightUnit, right.recordingEndFs);
        if (maxDifferences === 1 && endTolerance === 0n && differenceCount === 1 &&
            paired !== undefined && referenceEnd !== null && candidateEnd !== null &&
            referenceEnd !== candidateEnd + offset) {
          yield { index, key, side: "reference", finishWindow: true };
          yield { index: afterRemoval, key, side: "reference", finishWindow: true };
        }
        return;
      }
      if (recordedOrder || verdiTiming || Number.isFinite(maxDifferences)) {
        const referenceStart = BigInt(a[index].start) * leftUnit;
        // Verdi lists candidate differences from the begin-time window
        // before its unmatched reference. Exact-start pairs keep their place.
        const startBoundary = fullStartComparison && !matches.has(index)
          ? referenceStart + startTolerance : referenceStart;
        while (next < candidateOnly.length) {
          const [candidateIndex, candidateKey] = candidateOnly[next];
          const candidateStart = BigInt(b[candidateIndex].start) * rightUnit + offset;
          if (candidateStart > startBoundary ||
              (candidateStart === referenceStart && !duplicates.candidate.has(candidateIndex))) break;
          if (endAttributeStop && attributeInsertions.get(index) === candidateIndex && differenceCount >= maxDifferences) {
            const referenceEnd = endTime(a[index], leftUnit, left.recordingEndFs);
            const candidateEnd = endTime(b[candidateIndex], rightUnit, right.recordingEndFs);
            if (referenceEnd !== null && candidateEnd !== null &&
                within(candidateEnd + offset - referenceEnd, endTolerance)) {
              yield { index, key, side: "reference", candidateIndex, finishWindow: true };
            }
            return;
          }
          yield { index: candidateIndex, key: candidateKey, side: "candidate" as const };
          next++;
        }
      }
      const attributeRun = verdiStop ? attributeRuns.get(index) : undefined;
      if (attributeRun) {
        consumedReference = attributeRun.reference.at(-1)!.index;
        const follow = yield* compareAttributeRun(attributeRun, key);
        if (follow === undefined) continue;
        for (let i = 1; i <= follow && matches.has(consumedReference + i); i++)
          yield { index: consumedReference + i, key, side: "reference", finishWindow: true };
        return;
      }
      const sameTick = competingSameTick.get(index);
      if (sameTick) {
        const allowance = maxDifferences - differenceCount;
        const { reference, candidate } = sameTick;
        if (allowance <= 0) {
          const pair = !equivalent(reference[0], candidate[0]) && equivalent(reference[0], candidate[1]) ? 1 : 0;
          if (pair === 1) yield { index: candidate[0].index, key, side: "candidate", finishWindow: true };
          yield { index, key, side: "reference", candidateIndex: candidate[pair].index, finishWindow: true };
          for (const remaining of candidate.slice(pair + 1))
            yield { index: remaining.index, key, side: "candidate", finishWindow: true };
          discardedPairs += reference.length - 1;
          return;
        }
        const canKeepPrefix = reference.length === 2 && candidate.length === 3 &&
          (equivalent(reference[0], candidate[0]) || equivalent(reference[1], candidate[1]));
        if (reference.length === 2 && candidate.length === 3 && (allowance === 1 || canKeepPrefix)) {
          yield* compareSameTick(sameTick, key);
          consumedReference = reference[1].index;
          continue;
        }
        if (candidate.length > reference.length)
          yield { index: candidate[0].index, key, side: "candidate" };
      }
      const lateCandidate = competingCandidates.get(index);
      const unmatchedCandidate = outsideEndTolerance.get(index);
      const allowance = maxDifferences - differenceCount;
      if (unmatchedCandidate !== undefined) {
        const candidateFirst = BigInt(b[unmatchedCandidate].start) * rightUnit + offset <
          BigInt(a[index].start) * leftUnit;
        if (allowance <= 0 && verdiStop && !comparedPastLimit) {
          if (allowance === 0 && candidateFirst)
            yield { index: unmatchedCandidate, key, side: "candidate", finishWindow: true };
          yield { index, key, side: "reference", finishWindow: true };
          if (allowance !== 0 || !candidateFirst)
            yield { index: unmatchedCandidate, key, side: "candidate", finishWindow: true };
          return;
        }
        if (candidateFirst) yield { index: unmatchedCandidate, key, side: "candidate" };
        yield { index, key, side: "reference", finishWindow: candidateFirst && verdiStop && allowance > 0 };
        if (!candidateFirst) yield { index: unmatchedCandidate, key, side: "candidate" };
      } else if (lateCandidate === undefined) {
        yield { index, key, side: "reference" as const };
      } else if (allowance >= 2) {
        // Both the skipped candidate and the time shift in this pair count as differences.
        yield { index: matches.get(index)!, key, side: "candidate" as const };
        yield { index, key, side: "reference" as const, candidateIndex: lateCandidate };
      } else if (compareEnd) {
        yield { index, key, side: "reference" as const };
        yield { index: lateCandidate, key, side: "candidate" as const, finishWindow: true };
      } else if (allowance > 0 || !comparedPastLimit) {
        discardedPairs++;
        yield { index, key, side: "reference", candidateIndex: null, finishWindow: true };
        yield { index: matches.get(index)!, key, side: "candidate", finishWindow: true };
        yield { index: lateCandidate, key, side: "candidate", finishWindow: true };
        if (allowance <= 0) return;
      } else {
        return;
      }
    }
    for (; next < candidateOnly.length; next++) {
      const [index, key] = candidateOnly[next];
      yield { index, key, side: "candidate" as const };
    }
  }
  let duplicateLimitTick: bigint | undefined;
  let lastCandidateOnly: number | undefined;
  let nextPairAfterRemoval: number | undefined;
  let endAttributePairToFinish: number | undefined;
  const lastUnmatchedCandidate = [...candidateKeys.keys()].reverse().find(index => !matchedCandidates.has(index));
  for (const { index, key, side, candidateIndex, finishWindow, countsTowardLimit = true } of comparisonOrder()) {
    operation.throwIfAborted();
    let duplicateTick: bigint | undefined;
    if (duplicates[side].has(index))
      duplicateTick = side === "reference" ? BigInt(a[index].start) * leftUnit : BigInt(b[index].start) * rightUnit + offset;
    const finishingDuplicates = duplicateLimitTick !== undefined && duplicateTick === duplicateLimitTick;
    if (differenceCount >= stopAfterDifferences && countsTowardLimit && !finishingDuplicates && !finishWindow) {
      // A paired row can be finished when the limit was reached on the candidate side or in a pair.
      if (endAttributeStop) {
        const counterpart = side === "reference" ? matches.get(index) : undefined;
        // Complete an exact recovery pair before an unmatched candidate tail.
        if (counterpart === undefined || endTolerance !== 0n || !attributeInsertions.size ||
            lastUnmatchedCandidate === undefined || lastUnmatchedCandidate <= counterpart ||
            BigInt(a[index].start) * leftUnit !== BigInt(b[counterpart].start) * rightUnit + offset) break;
        const referenceEnd = endTime(a[index], leftUnit, left.recordingEndFs);
        const candidateEnd = endTime(b[counterpart], rightUnit, right.recordingEndFs);
        if (referenceEnd === null || candidateEnd === null || referenceEnd !== candidateEnd + offset ||
            !checked?.every(name => JSON.stringify(canonical(readField(a[index], name))) ===
              JSON.stringify(canonical(readField(b[counterpart], name))))) break;
      } else if (!verdiStop || comparedPastLimit || side !== "reference" || !matches.has(index)) break;
      // A candidate insertion can reach the limit before the pair in its comparison window.
      if (compareEnd || attributeInsertions.get(index) === undefined ||
          attributeInsertions.get(index) !== lastCandidateOnly)
        comparedPastLimit = true;
    }
    if (side === "candidate") {
      rows.push({
        key,
        candidate: b[index],
        differences: [ambiguous.candidate.has(index) ? "ambiguousIdentity" : "missingReference"],
      });
      if (countsTowardLimit) differenceCount++;
      lastCandidateOnly = index;
      if (verdiStop && differenceCount >= stopAfterDifferences) duplicateLimitTick ??= duplicateTick;
      continue;
    }
    const txn = a[index];
    const followsRemoval = nextPairAfterRemoval === index;
    const followsInsertion = lastCandidateOnly !== undefined && attributeInsertions.get(index) === lastCandidateOnly;
    const differenceAlreadyCounted = !compareEnd && (followsRemoval || followsInsertion);
    if (endAttributeStop && endTolerance === 0n && (followsInsertion || followsRemoval)) {
      const insertionEnd = followsInsertion ? endTime(b[lastCandidateOnly!], rightUnit, right.recordingEndFs) : null;
      const referenceEnd = endTime(txn, leftUnit, left.recordingEndFs);
      const matchingInsertionEnd = insertionEnd !== null && insertionEnd + offset === referenceEnd;
      if (maxDifferences > 2 || !matchingInsertionEnd) stopAfterDifferences = 2 * maxDifferences;
    }
    lastCandidateOnly = undefined;
    nextPairAfterRemoval = undefined;
    const occurrence = occurrenceByKey.get(key) ?? 0;
    occurrenceByKey.set(key, occurrence + 1);
    const counterpart = candidateIndex === null ? undefined : candidateIndex ?? matches.get(index);
    if (counterpart === undefined) {
      nextPairAfterRemoval = attributeRemovals.get(index);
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
      if (countsTowardLimit) differenceCount++;
      if (countsTowardLimit && differenceCount >= stopAfterDifferences) {
        if (!finishWindow && (!verdiStop ||
            (duplicateTick === undefined && (compareEnd || !attributeRemovals.has(index))))) break;
        duplicateLimitTick ??= duplicateTick;
      }
      continue;
    }
    const match = b[counterpart];
    const start =
      BigInt(match.start) * rightUnit + offset - BigInt(txn.start) * leftUnit;
    const referenceEnd = endTime(txn, leftUnit, left.recordingEndFs);
    const candidateEnd = endTime(match, rightUnit, right.recordingEndFs);
    const end = referenceEnd === null || candidateEnd === null ? null : candidateEnd + offset - referenceEnd;
    const differences = [];
    if (compareStart && !within(start, verdiTiming ? 0n : startTolerance))
      differences.push("start");
    const reportEndTolerance = verdiTiming && compareStart ? 0n : endTolerance;
    if (compareEnd && (end === null ? candidateEnd !== referenceEnd : !within(end, reportEndTolerance)))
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
    if (endAttributeStop && index === a.length - 1 && counterpart === b.length - 1 &&
        start !== 0n && differences[0] === "end" && differences.length > 1) {
      if (differenceCount >= maxDifferences && !(endTolerance === 0n && attributeRemovals.size)) break;
      rows.push(
        { key, candidate: match, differences: ["missingReference"] },
        { key, occurrence, reference: txn, differences: ["missingCandidate"] },
      );
      discardedPairs++;
      continue;
    }
    rows.push({
      key,
      occurrence,
      reference: txn,
      candidate: match,
      differences,
      startDeltaFs: String(start),
      endDeltaFs: end === null ? null : String(end),
    });
    if (differences.length && countsTowardLimit && !differenceAlreadyCounted) {
      differenceCount++;
      if (verdiStop && differenceCount >= stopAfterDifferences) duplicateLimitTick ??= duplicateTick;
    }
    if (index === endAttributePairToFinish) break;
    if (endAttributeStop && maxDifferences === 1 && (followsInsertion || followsRemoval)) {
      if (followsRemoval) break;
      endAttributePairToFinish = index + 1;
    }
  }
  const comparableRows = referenceKeys.size + candidateKeys.size - matchedCandidates.size + discardedPairs;
  const stoppedAfterDifferences = rows.length < comparableRows;
  const remaining = (records: T[], keys: Map<number, string>, side: "reference" | "candidate") => {
    const compared = new Set(rows.map(row => row[side]));
    return records.filter((record, index) => keys.has(index) && !compared.has(record));
  };
  return {
    identity: keys,
    association:
      "same identity, using aligned intervals, payload and relative channel events, with ambiguity for conflicting order",
    rows,
    gaps,
    ...(stoppedAfterDifferences && {
      differenceLimit: { maximum: maxDifferences, comparedRows: rows.length, comparableRows },
      ...(verdiStop && { uncompared: {
        reference: remaining(a, referenceKeys, "reference"),
        candidate: remaining(b, candidateKeys, "candidate"),
      } }),
    }),
    warnings: {
      reference: left.warnings,
      candidate: right.warnings,
    },
    complete: !left.truncated && !right.truncated && !gaps.length && !stoppedAfterDifferences,
  };
}
