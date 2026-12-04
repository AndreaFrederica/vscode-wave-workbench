// SPDX-License-Identifier: MPL-2.0

import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { splitHdlPath } from "./hdl-path";
import { assertionAttemptDetails, summarizeAssertionAttempts, type AssertionAttemptDetail } from "./verification-assertion-summary";
import { readVerificationEvents, type VerificationBackend } from "./verification-events";
import { isFsdb } from "./fsdb-recording";

const sides = ["reference", "candidate"] as const;
type Side = typeof sides[number];
type Attempt = AssertionAttemptDetail & { startFs: string; endFs?: string };
type AttemptPair = Record<Side, Attempt[]>;
type Difference = AttemptPair & {
  path: string;
  startFs: string;
  startDeltaFs?: string;
  kind: "changed" | "referenceOnly" | "candidateOnly" | "ambiguous" | "unverified";
};
type ScopePair = Record<Side, string>;

const validPath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 4096 && !/[\0\r\n]/.test(value);
const within = (path: string, scope: string) => path === scope ||
  path.startsWith(scope + ".") && (!scope.includes("\\") ||
    splitHdlPath(path, ".").slice(0, splitHdlPath(scope, ".").length).join(".") === scope);

function assertionScopePairs(value: unknown): ScopePair[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) throw Error("Specify up to 32 assertion scope pairs.");
  const pairs: ScopePair[] = [];
  for (const pair of value) {
    if (!validPath(pair?.reference) || !validPath(pair?.candidate))
      throw Error("Each assertion scope pair needs a reference and candidate path.");
    const scope = { reference: pair.reference, candidate: pair.candidate };
    if (pairs.some(existing => sides.some(side => within(scope[side], existing[side]) || within(existing[side], scope[side]))))
      throw Error("Assertion scope pairs must not overlap on either side.");
    pairs.push(scope);
  }
  return pairs;
}

// Search the two sorted lists in time order. A usable pair must be the only
// candidate in both directions, including other launches at the same tick.
function nearbyLaunches(source: Difference[], target: Difference[], tolerance: bigint) {
  let first = 0;
  let after = 0;
  return new Map(source.map(row => {
    const anchor = BigInt(row.startFs);
    while (first < target.length && BigInt(target[first].startFs) < anchor - tolerance) first++;
    after = Math.max(after, first);
    while (after < target.length && BigInt(target[after].startFs) <= anchor + tolerance) after++;
    return [row, { count: after - first, only: after - first === 1 ? target[first] : undefined }];
  }));
}

export async function compareAssertionRecordings(
  workspace: string, args: Record<string, unknown>, operation: AbortSignal, backend: VerificationBackend,
  independentBackend?: VerificationBackend,
) {
  const requestedBackend = args.backend;
  let project: string | undefined;
  if (args.project !== undefined) {
    if (!validPath(args.project)) throw Error("Select an assertion comparison project.");
    project = resolve(workspace, args.project);
    const info = await stat(project);
    if (!info.isFile() || info.size > 1024 * 1024) throw Error("Invalid assertion comparison project file.");
    const saved = JSON.parse(await readFile(project, { encoding: "utf8", signal: operation }));
    if (saved?.format !== "wave-workbench-assertion-comparison" || saved.version !== 1)
      throw Error("Invalid assertion comparison project format.");
    args = saved;
    workspace = dirname(project);
  }
  const independent = (requestedBackend ?? args.backend) === "independent";
  if (independent && !independentBackend) throw Error("Configure the independent assertion backend.");
  const inputPath = (side: Side) => {
    const value = args[side];
    if (typeof value !== "string" || !isFsdb(value) || /[\0\r\n]/.test(value))
      throw Error("Select both FSDB assertion recordings.");
    return resolve(workspace, value);
  };
  const { property, candidateOffsetFs = "0", startToleranceFs = "0", startFs, endFs, limit = 10000 } = args;
  if (property !== undefined && !validPath(property))
    throw Error("Choose a valid assertion property path.");
  if (typeof candidateOffsetFs !== "string" || !/^-?\d{1,30}$/.test(candidateOffsetFs))
    throw Error("Specify the signed candidate offset in femtoseconds.");
  const candidateShift = BigInt(candidateOffsetFs);
  if (typeof startToleranceFs !== "string" || !/^\d{1,30}$/.test(startToleranceFs))
    throw Error("Specify the nonnegative assertion start tolerance in femtoseconds.");
  const tolerance = BigInt(startToleranceFs);
  const bound = (value: unknown) => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !/^-?\d{1,30}$/.test(value))
      throw Error("Specify assertion comparison bounds in femtoseconds.");
    return BigInt(value);
  };
  const first = bound(startFs);
  const last = bound(endFs);
  if (first !== undefined && last !== undefined && first > last)
    throw Error("Assertion comparison start follows its end.");
  const scopePairs = assertionScopePairs(args.scopePairs);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 10000)
    throw Error("Choose an assertion recording limit between 1 and 10000.");
  const [reference, candidate] = await Promise.all(sides.map(side => {
    const shift = side === "candidate" ? candidateShift : 0n;
    const mapping = side === "candidate" && typeof property === "string" &&
      scopePairs.find(pair => within(property, pair.reference));
    // Include the unchanged path to detect collisions with the mapped input.
    const paths = typeof property !== "string" ? undefined : [...new Set([
      property, ...(mapping ? [mapping.candidate + property.slice(mapping.reference.length)] : []),
    ])];
    const assertionWindow = paths || first !== undefined || last !== undefined ? {
      paths,
      firstStartFs: first === undefined ? undefined : String(first - shift),
      lastStartFs: last === undefined ? undefined : String(last - shift),
    } : undefined;
    return readVerificationEvents(inputPath(side), {
      kind: "assertion", backend: independent ? independentBackend : backend,
      independentAssertions: independent, limit, assertionWindow, captureFsdbRange: "segmented",
    }, operation);
  }));
  const runs = { reference, candidate };
  const groups = new Map<string, AttemptPair & Pick<Difference, "path" | "startFs">>();
  function index(side: Side) {
    const recording = runs[side];
    const paths = new Map<string, string>();
    const originals = new Map<string, string>();
    const events = recording.events.filter(event => {
      if (!paths.has(event.path)) {
        const mapping = side === "candidate" && scopePairs.find(pair => within(event.path, pair.candidate));
        const mapped = mapping ? mapping.reference + event.path.slice(mapping.candidate.length) : event.path;
        const existing = originals.get(mapped);
        if (existing !== undefined && existing !== event.path)
          throw Error("Several candidate assertions map to " + mapped + ".");
        paths.set(event.path, mapped);
        originals.set(mapped, event.path);
      }
      return property === undefined || paths.get(event.path) === property;
    });
    let untimed = 0;
    const shift = side === "candidate" ? candidateShift : 0n;
    for (const event of assertionAttemptDetails(events)) {
      operation.throwIfAborted();
      const time = event.nativeTime;
      if (!time) {
        untimed++;
        continue;
      }
      const startFs = String(BigInt(time.start) * BigInt(time.scaleFs));
      const endFs = time.end === undefined ? undefined : String(BigInt(time.end) * BigInt(time.scaleFs));
      const alignedStart = String(BigInt(startFs) + shift);
      const path = paths.get(event.path)!;
      const key = JSON.stringify([path, alignedStart]);
      const group = groups.get(key) ?? { path, startFs: alignedStart, reference: [], candidate: [] };
      group[side].push({ ...event, startFs, endFs });
      groups.set(key, group);
      if (endFs === undefined) untimed++;
    }
    return { filename: recording.filename, coverage: recording.coverage, summaries: summarizeAssertionAttempts(events),
      untimed, invalid: recording.invalid, truncated: recording.truncated,
      complete: recording.coverage?.complete === true && !recording.truncated && !recording.invalid && !untimed };
  }
  const referenceInfo = index("reference");
  const candidateInfo = index("candidate");
  const readingsComplete = referenceInfo.complete && candidateInfo.complete;
  const contains = (side: Side, start: bigint, end: bigint) => {
    const coverage = runs[side].coverage;
    const shift = side === "candidate" ? candidateShift : 0n;
    if (coverage && "assertionRanges" in coverage && coverage.assertionRanges)
      return coverage.assertionRanges.some(range =>
        start >= BigInt(range.startFs) + shift && end <= BigInt(range.endFs) + shift);
    if (!coverage || !("recordingRange" in coverage) || !coverage.recordingRange) return true;
    const range = coverage.recordingRange;
    return start >= BigInt(range.startFs) + shift && end <= BigInt(range.endFs) + shift;
  };
  let complete = readingsComplete && sides.every(side =>
    (first === undefined || contains(side, first, first)) && (last === undefined || contains(side, last, last)));
  const differences: Difference[] = [];
  const displaced = new Map<string, Record<Side, Difference[]>>();
  let matched = 0;
  function signature(attempt: Attempt, side: Side) {
    return JSON.stringify([attempt.result, attempt.nativeStatus, attempt.endFs === undefined ? undefined :
      String(BigInt(attempt.endFs) + (side === "candidate" ? candidateShift : 0n))]);
  }
  for (const group of groups.values()) {
    operation.throwIfAborted();
    const candidateBySignature = new Map<string, Attempt[]>();
    for (const attempt of group.candidate) {
      const key = signature(attempt, "candidate");
      const bucket = candidateBySignature.get(key);
      if (bucket) bucket.push(attempt);
      else candidateBySignature.set(key, [attempt]);
    }
    const referenceOnly = group.reference.filter(attempt => {
      if (!candidateBySignature.get(signature(attempt, "reference"))?.pop()) return true;
      matched++;
      return false;
    });
    const candidateOnly = [...candidateBySignature.values()].flat();
    if (!referenceOnly.length && !candidateOnly.length) continue;
    const missingEnd = [...referenceOnly, ...candidateOnly].some(attempt => attempt.endFs === undefined);
    const start = BigInt(group.startFs);
    const interval = (side: Side, attempts: Attempt[]) => attempts.every(attempt => {
      const end = attempt.endFs === undefined ? start : BigInt(attempt.endFs) + (side === "candidate" ? candidateShift : 0n);
      const peer = side === "candidate" ? "reference" : "candidate";
      return contains(side, start, end) && contains(peer, start - tolerance, end + tolerance);
    });
    const covered = interval("reference", referenceOnly) && interval("candidate", candidateOnly);
    if (!covered) complete = false;
    // Identical observations can cancel as a multiset. A changed observation
    // needs a unique attempt on each side of the launch time.
    const ambiguous = group.reference.length > 1 && group.candidate.length > 0 ||
      group.candidate.length > 1 && group.reference.length > 0;
    const kind = !readingsComplete || !covered || missingEnd ? "unverified" : ambiguous ? "ambiguous" :
      referenceOnly.length && candidateOnly.length ? "changed" : referenceOnly.length ? "referenceOnly" : "candidateOnly";
    const row: Difference = { path: group.path, startFs: group.startFs, kind,
      reference: ambiguous ? group.reference : referenceOnly, candidate: ambiguous ? group.candidate : candidateOnly };
    if (tolerance > 0n && (kind === "referenceOnly" || kind === "candidateOnly")) {
      const pending = displaced.get(group.path) ?? { reference: [], candidate: [] };
      pending[kind === "referenceOnly" ? "reference" : "candidate"].push(row);
      displaced.set(group.path, pending);
    } else differences.push(row);
  }
  const byStart = (a: Difference, b: Difference) => {
    const delta = BigInt(a.startFs) - BigInt(b.startFs);
    return delta < 0n ? -1 : delta > 0n ? 1 : a.path.localeCompare(b.path);
  };
  for (const pending of displaced.values()) {
    operation.throwIfAborted();
    pending.reference.sort(byStart);
    pending.candidate.sort(byStart);
    const referenceNearby = nearbyLaunches(pending.reference, pending.candidate, tolerance);
    const candidateNearby = nearbyLaunches(pending.candidate, pending.reference, tolerance);
    const paired = new Set<Difference>();
    for (const row of pending.reference) {
      const peer = referenceNearby.get(row)!.only;
      if (!peer || candidateNearby.get(peer)?.only !== row || row.reference.length !== 1 || peer.candidate.length !== 1) {
        differences.push(referenceNearby.get(row)!.count ? { ...row, kind: "ambiguous" } : row);
        continue;
      }
      paired.add(peer);
      differences.push({ ...row, kind: "changed", candidate: peer.candidate,
        startDeltaFs: String(BigInt(peer.startFs) - BigInt(row.startFs)) });
    }
    for (const row of pending.candidate)
      if (!paired.has(row)) differences.push(candidateNearby.get(row)!.count ? { ...row, kind: "ambiguous" } : row);
  }
  differences.sort(byStart);
  return { reference: referenceInfo, candidate: candidateInfo, project, candidateOffsetFs, startToleranceFs, scopePairs,
    window: first === undefined && last === undefined ? undefined : { startFs: first?.toString(), endFs: last?.toString() },
    complete, matched, firstDifference: differences[0] ?? null, differences };
}
