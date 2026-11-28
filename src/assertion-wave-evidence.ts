// SPDX-License-Identifier: MPL-2.0

import { digitalValue, femtosecondsPerTick } from "./wave-compare";
import { comparisonSelection } from "./wave-compare-project";
import { findExactSignal } from "./signal-lookup";
import { evaluateTraceValue } from "./rtl-trace-values";
import { parseAssertionExpression } from "./assertion-expression";
import type { VerificationBackend } from "./verification-events";
import { sampledExpressionKey, type AssertionSample } from "./verification-assertion-samples";

export type AssertionClock = { signal: string; edge: "rising" | "falling" };

export function readAssertionClock(value: unknown): AssertionClock | undefined {
  if (value === undefined) return;
  const clock = value as Partial<AssertionClock> | null;
  if (!clock || typeof clock.signal !== "string" || !clock.signal ||
      clock.signal.length > 4096 || /[\0\r\n]/.test(clock.signal) ||
      (clock.edge !== "rising" && clock.edge !== "falling"))
    throw Error("Specify an assertion clock signal path and a rising or falling edge.");
  return { signal: clock.signal, edge: clock.edge };
}

const historyLimit = 32;

type WaveOperand = {
  path: string;
  width?: number;
  range?: readonly [number, number];
  before?: string;
  at?: string;
};

type SampledOperand = { expression: string };

export async function sampleAssertionExpressions(
  assertion: string,
  expressions: string[],
  endFs: string,
  waveform: string,
  createBackend: VerificationBackend,
  operation: AbortSignal,
  sampledValues: AssertionSample[] = [],
  history?: { startFs: string; clock: AssertionClock },
) {
  const backend = createBackend(waveform);
  const dispose = () => backend.dispose();
  operation.addEventListener("abort", dispose, { once: true });
  try {
    operation.throwIfAborted();
    const meta = await backend.request("open", { path: waveform });
    const factor = femtosecondsPerTick(meta.scale);
    const physical = BigInt(endFs);
    const tick = physical / factor;
    const scope = assertion.split(".").slice(0, -1).join(".");
    if (physical % factor !== 0n || tick < BigInt(meta.start) || tick > BigInt(meta.end))
      return { status: "outsideWaveform" as const, expressions, signals: [] };
    const descriptors = new Map<string, ReturnType<typeof findExactSignal>>();
    const signals = new Set<string>();
    const nativeSignals = new Map<string, string>();
    const nativeExpressions = new Map<string, { bits: string; signed?: boolean }>();
    for (const sample of sampledValues) {
      if (sample.signal !== undefined) nativeSignals.set(sample.signal, sample.bits);
      else nativeExpressions.set(sampledExpressionKey(sample.expression), sample);
    }
    const signalPath = (text: string) => text.startsWith("$root.") ? text.slice(6)
      : scope && !text.startsWith(scope + ".") ? scope + "." + text : text;
    function describe(path: string) {
      const existing = descriptors.get(path);
      if (existing) return existing;
      const pending = findExactSignal(backend, path);
      descriptors.set(path, pending);
      return pending;
    }
    async function readOperand(path: string, tick: bigint): Promise<WaveOperand> {
      operation.throwIfAborted();
      const descriptor = await describe(path);
      if (!descriptor?.supported || descriptor.real) return { path };
      const range = descriptor.packedRange ?? comparisonSelection(descriptor.name).range;
      const shape = { path, range, width: descriptor.width };
      const lower = tick > BigInt(meta.start) ? tick - 1n : tick;
      const block = (await backend.request("query", {
        signals: [descriptor.id], start: String(lower), end: String(tick), limit: 1024,
      }))[descriptor.id];
      const events = block?.events.filter(([key]) => BigInt(key) <= tick);
      if (!events?.length || block.truncated) return shape;
      const before = digitalValue(events.findLast(([key]) => BigInt(key) < tick)?.[1], descriptor);
      const at = digitalValue(events.at(-1)?.[1], descriptor);
      return { ...shape, before, at };
    }
    const parsedExpressions = expressions.map(expression => ({ expression, parsed: parseAssertionExpression(expression) }));
    async function sample(tick: bigint, includeNative = false) {
      const reads = new Map<string, ReturnType<typeof readOperand>>();
      const read = (text: string) => {
        const path = signalPath(text);
        const existing = reads.get(path);
        if (existing) return existing;
        const pending = readOperand(path, tick);
        reads.set(path, pending);
        return pending;
      };
      const rows = [];
      for (const { expression, parsed } of parsedExpressions) {
        if (!parsed) {
          rows.push({ expression, status: "unsupportedExpression" as const });
          continue;
        }
        const operands = await Promise.all(parsed.operands.map(
          (term): SampledOperand | Promise<WaveOperand> => parsed.sampledCalls.has(term) ? { expression: term } : read(term),
        ));
        for (const signal of operands)
          if ("path" in signal && signal.width !== undefined) signals.add(signal.path);
        for (const call of parsed.sampledCalls) {
          const argument = /^\$\w+\s*\(\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*[,)]/.exec(call)?.[1];
          if (argument) {
            const path = signalPath(argument);
            const descriptor = await describe(path);
            if (descriptor?.supported && !descriptor.real) signals.add(path);
          }
        }
        const evaluate = (phase: "before" | "at" | "sampled") => {
          const operations = new Map<typeof parsed.result, string | undefined>();
          const result = evaluateTraceValue(parsed.result, undefined, id => {
            const signal = operands[id];
            if (!signal) return;
            if ("expression" in signal) {
              if (phase !== "sampled") return;
              const value = nativeExpressions.get(sampledExpressionKey(signal.expression));
              if (value) {
                const logical = /^\$(?:rose|fell|stable|changed)\s*\(/.test(signal.expression);
                if (!logical || value.bits.length === 1)
                  return { bits: value.bits, width: value.bits.length, signed: logical ? false : value.signed };
              }
              return;
            }
            if (phase === "sampled") {
              const bits = nativeSignals.get(signal.path);
              if (!bits || (signal.width !== undefined && signal.width !== bits.length)) return;
              return { bits, width: bits.length, range: signal.range };
            }
            if (signal.width !== undefined)
              return { bits: signal[phase], width: signal.width, range: signal.range };
          }, (node, bits) => operations.set(node, bits));
          return { bits: result?.bits, operations };
        };
        const before = evaluate("before");
        const at = evaluate("at");
        const sampled = includeNative && sampledValues.length ? evaluate("sampled") : undefined;
        rows.push({
          expression,
          status: before.bits === undefined && at.bits === undefined && sampled?.bits === undefined ? "unavailable" as const : "observed" as const,
          beforeTick: before.bits,
          atTick: at.bits,
          sampled: sampled?.bits,
          indexInterpretation: parsed.usesUnsignedIndex ? "unsigned" as const : undefined,
          operands: operands.map(signal => {
            if ("expression" in signal)
              return { ...signal, sampled: includeNative ? nativeExpressions.get(sampledExpressionKey(signal.expression))?.bits : undefined };
            const { width, ...wave } = signal;
            return { ...wave, sampled: includeNative ? nativeSignals.get(signal.path) : undefined };
          }),
          subexpressions: parsed.operations.length > 1 ? parsed.operations.map(({ value, start, end }) => ({
            expression: expression.slice(start, end), start, end,
            beforeTick: before.operations.get(value), atTick: at.operations.get(value),
            sampled: sampled?.operations.get(value),
          })) : undefined,
        });
      }
      return rows;
    }
    const rows = await sample(tick, true);
    const clockHistory = history ? await collectHistory(history) : undefined;
    async function collectHistory({ startFs, clock }: NonNullable<typeof history>) {
      const first = BigInt(startFs);
      const start = first / factor;
      if (first % factor !== 0n || start < BigInt(meta.start) || start > tick)
        return { status: "outsideWaveform" as const, clock };
      const descriptor = await describe(clock.signal);
      if (!descriptor?.supported || descriptor.real || descriptor.width !== 1)
        return { status: "missingClock" as const, clock };
      signals.add(clock.signal);
      const initial = clock.edge === "rising" ? "0" : "1";
      const final = clock.edge === "rising" ? "1" : "0";
      const lower = start > BigInt(meta.start) ? start - 1n : start;
      const block = (await backend.request("query", {
        signals: [descriptor.id], start: lower.toString(), end: tick.toString(),
        limit: 8192, preserveSameTick: true,
      }))[descriptor.id];
      operation.throwIfAborted();
      if (!block) return { status: "missingClock" as const, clock };
      let previous: string | undefined;
      let uncertainTransitions = 0;
      let matchingEdges = 0;
      const edges = new Map<bigint, number>();
      // Leave room for both attempt boundaries even if the edge budget is reached.
      for (const [time, raw] of block.events) {
        const edgeTick = BigInt(time);
        const value = digitalValue(raw, descriptor);
        if (edgeTick >= start && edgeTick <= tick) {
          if (previous === initial && value === final) {
            matchingEdges++;
            if (edges.size < historyLimit || edges.has(edgeTick))
              edges.set(edgeTick, (edges.get(edgeTick) ?? 0) + 1);
          } else if (previous !== value && (previous === initial || value === final) &&
              (previous !== final && value !== initial)) {
            uncertainTransitions++;
          }
        }
        previous = value;
      }
      const points = new Set([start, ...edges.keys(), tick]);
      const observations = [];
      for (const point of points) {
        const expressions = point === tick ? rows : await sample(point);
        observations.push({
          tick: point.toString(), timeFs: (point * factor).toString(),
          attemptStart: point === start, attemptEnd: point === tick, edges: edges.get(point) ?? 0,
          expressions,
        });
      }
      const retainedEdges = [...edges.values()].reduce((total, count) => total + count, 0);
      const truncated = block.truncated || matchingEdges > retainedEdges;
      return {
        status: "read" as const, clock, matchingEdges, uncertainTransitions, truncated,
        boundariesOnClock: edges.has(start) && edges.has(tick),
        observations,
      };
    }
    operation.throwIfAborted();
    return { status: "read" as const, tick: tick.toString(), scale: meta.scale, expressions: rows, signals: [...signals], clockHistory };
  } finally {
    operation.removeEventListener("abort", dispose);
    dispose();
  }
}
