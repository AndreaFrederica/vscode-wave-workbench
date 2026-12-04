// SPDX-License-Identifier: MPL-2.0

import { resolve } from "node:path";
import { assertionAttemptDetails, summarizeAssertionAttempts, type AssertionAttemptDetail } from "./verification-assertion-summary";
import { readVerificationEvents, type VerificationBackend } from "./verification-events";

const sides = ["reference", "candidate"] as const;
type Side = typeof sides[number];
type Attempt = AssertionAttemptDetail & { startFs: string; endFs?: string };
type AttemptPair = Record<Side, Attempt[]>;
type Difference = AttemptPair & { path: string; startFs: string; kind: "changed" | "referenceOnly" | "candidateOnly" | "ambiguous" | "unverified" };

export async function compareAssertionRecordings(
  workspace: string, args: Record<string, unknown>, operation: AbortSignal, backend: VerificationBackend,
) {
  const inputPath = (side: Side) => {
    const value = args[side];
    if (typeof value !== "string" || !/\.fsdb$/i.test(value) || /[\0\r\n]/.test(value))
      throw Error("Select both FSDB assertion recordings.");
    return resolve(workspace, value);
  };
  const { property, candidateOffsetFs = "0", limit = 10000 } = args;
  if (property !== undefined && (typeof property !== "string" || !property || property.length > 4096 || /[\0\r\n]/.test(property)))
    throw Error("Choose a valid assertion property path.");
  if (typeof candidateOffsetFs !== "string" || !/^-?\d{1,30}$/.test(candidateOffsetFs))
    throw Error("Specify the signed candidate offset in femtoseconds.");
  const candidateShift = BigInt(candidateOffsetFs);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 10000)
    throw Error("Choose an assertion recording limit between 1 and 10000.");
  const [reference, candidate] = await Promise.all(sides.map(side =>
    readVerificationEvents(inputPath(side), { kind: "assertion", backend, limit }, operation)));
  const runs = { reference, candidate };
  const groups = new Map<string, AttemptPair & Pick<Difference, "path" | "startFs">>();
  function index(side: Side) {
    const recording = runs[side];
    const events = recording.events.filter(event => property === undefined || event.path === property);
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
      const key = JSON.stringify([event.path, alignedStart]);
      const group = groups.get(key) ?? { path: event.path, startFs: alignedStart, reference: [], candidate: [] };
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
  const complete = referenceInfo.complete && candidateInfo.complete;
  const differences: Difference[] = [];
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
    // Identical observations can cancel as a multiset. A changed observation
    // needs a unique attempt on each side of the launch time.
    const ambiguous = group.reference.length > 1 && group.candidate.length > 0 ||
      group.candidate.length > 1 && group.reference.length > 0;
    const kind = !complete || missingEnd ? "unverified" : ambiguous ? "ambiguous" :
      referenceOnly.length && candidateOnly.length ? "changed" : referenceOnly.length ? "referenceOnly" : "candidateOnly";
    differences.push({ path: group.path, startFs: group.startFs, kind,
      reference: ambiguous ? group.reference : referenceOnly, candidate: ambiguous ? group.candidate : candidateOnly });
  }
  differences.sort((a, b) => {
    const delta = BigInt(a.startFs) - BigInt(b.startFs);
    return delta < 0n ? -1 : delta > 0n ? 1 : a.path.localeCompare(b.path);
  });
  return { reference: referenceInfo, candidate: candidateInfo, candidateOffsetFs,
    complete, matched, firstDifference: differences[0] ?? null, differences };
}
