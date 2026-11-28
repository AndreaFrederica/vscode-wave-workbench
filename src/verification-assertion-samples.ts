// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";

export const assertionSamplePrefix = "WW_SVA_SAMPLE ";
export type AssertionSample =
  | { signal: string; expression?: never; bits: string; signed?: never }
  | { expression: string; signal?: never; bits: string; signed?: boolean };
type LogSample = AssertionSample & { path: string; startFs?: string; endFs: string };
const tick = (value: unknown): value is string => typeof value === "string" && /^\d{1,20}$/.test(value);
export const sampledFunctions = new Set(["$past", "$rose", "$fell", "$stable", "$changed", "$sampled"]);
const name = (value: unknown): value is string => typeof value === "string" && !!value && value.length <= 4096;
export const sampledExpressionKey = (value: string) => value.replace(/\s+/g, "");

export function readAssertionSample(line: string): LogSample {
  const sample = JSON.parse(line.slice(assertionSamplePrefix.length));
  if (!sample || !name(sample.path) || !(name(sample.signal) && sample.expression === undefined ||
      name(sample.expression) && sample.signal === undefined) ||
      (sample.signed !== undefined && (sample.expression === undefined || ![0, 1].includes(sample.signed))) ||
      typeof sample.bits !== "string" || !/^[01xz]{1,4096}$/i.test(sample.bits) ||
      !tick(sample.end) || !tick(sample.scaleFs) || BigInt(sample.scaleFs) === 0n ||
      (sample.start !== undefined && (!tick(sample.start) || BigInt(sample.start) > BigInt(sample.end))))
    throw Error("Invalid simulator assertion sample.");
  const scale = BigInt(sample.scaleFs);
  const bits = sample.bits.toLowerCase();
  const selected: AssertionSample = sample.signal !== undefined
    ? { signal: sample.signal, bits }
    : { expression: sample.expression, bits, signed: sample.signed === undefined ? undefined : sample.signed === 1 };
  return {
    ...selected, path: sample.path,
    endFs: String(BigInt(sample.end) * scale),
    startFs: sample.start === undefined ? undefined : String(BigInt(sample.start) * scale),
  };
}

export function associateAssertionSamples(events: VerificationEvent[], samples: LogSample[], fallbackScale?: bigint) {
  const failures = new Map<string, VerificationEvent | null>();
  const key = (path: string, endFs: string, startFs?: string) => JSON.stringify([path, endFs, startFs]);
  for (const event of events) {
    if (event.kind !== "assertion" || event.result !== "fail") continue;
    const time = event.nativeTime;
    const scale = time ? BigInt(time.scaleFs) : fallbackScale;
    const start = time?.start ?? event.tick;
    const end = time?.end ?? event.endTick;
    if (!scale || start === undefined || end === undefined) continue;
    const endFs = String(BigInt(end) * scale);
    const startFs = String(BigInt(start) * scale);
    for (const id of [key(event.path, endFs), key(event.path, endFs, startFs)])
      failures.set(id, failures.has(id) ? null : event);
  }

  let ambiguous = 0;
  let unmatched = 0;
  let conflicts = 0;
  const associated = new Map<VerificationEvent, Map<string, AssertionSample | null>>();
  for (const sample of samples) {
    const event = failures.get(key(sample.path, sample.endFs, sample.startFs));
    if (!event) {
      if (event === null) ambiguous++;
      else unmatched++;
      continue;
    }
    let signals = associated.get(event);
    if (!signals) associated.set(event, signals = new Map());
    const id = sample.signal === undefined
      ? "expression:" + sampledExpressionKey(sample.expression) : "signal:" + sample.signal;
    const previous = signals.get(id);
    if (previous === undefined) {
      const value: AssertionSample = sample.signal === undefined
        ? { expression: sample.expression, bits: sample.bits, signed: sample.signed } : { signal: sample.signal, bits: sample.bits };
      signals.set(id, value);
    } else if (previous?.bits !== sample.bits || previous?.signed !== sample.signed) signals.set(id, null);
  }
  for (const [event, signals] of associated) {
    const sampledValues: AssertionSample[] = [];
    for (const value of signals.values()) {
      if (value === null) conflicts++;
      else sampledValues.push(value);
    }
    if (sampledValues.length) event.sampledValues = sampledValues;
  }
  return { records: samples.length, ambiguous, unmatched, conflicts };
}
