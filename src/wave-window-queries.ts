// SPDX-License-Identifier: MPL-2.0

import { setImmediate } from "node:timers/promises";
import { tool } from "./mcp-stdio";
import { traceInteger } from "./rtl-trace-values";
import {
  queryProperties,
  queryTick,
  type AnalysisBatch,
} from "./wave-query-batch";
import { compileWindowPredicate } from "./wave-window-predicate";

const operators = [
  "matches",
  "notMatches",
  "equal",
  "notEqual",
  "less",
  "lessOrEqual",
  "greater",
  "greaterOrEqual",
] as const;

type Operator = (typeof operators)[number];
type Truth = boolean | undefined;
type ReadValue = (signal: string) => string | undefined;
type Predicate = (read: ReadValue) => Truth;

interface Condition {
  signal: string;
  value?: string;
  otherSignal?: string;
  operator?: Operator;
}

export const binaryConditionProperties = {
  type: "array",
  minItems: 1,
  maxItems: 16,
  items: {
    type: "object",
    properties: {
      signal: { type: "string", description: "Full digital signal path." },
      operator: {
        type: "string",
        enum: operators,
        description:
          "Defaults to matches. Numeric comparisons treat both operands as unsigned.",
      },
      value: {
        type: "string",
        description:
          "For pattern matching use a width-matched string of 0, 1, X, Z or ?. For numeric comparisons use an unsigned binary literal without a prefix.",
      },
      otherSignal: {
        type: "string",
        description:
          "Right-hand signal for a numeric comparison. Specify exactly one of value or otherSignal.",
      },
    },
    required: ["signal"],
  },
};

export const windowQueryTools = [
  tool(
    "wave_activity",
    "Measure stable digital signal changes and time-weighted X/Z and missing-sample ratios over [start, end).",
    {
      ...queryProperties,
      boundary: {
        type: "string",
        enum: ["halfOpen", "closed"],
        description:
          "Use closed to seed at start and count changes through end (wave-mcp). Default halfOpen counts changes at start but excludes end.",
      },
      signals: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: 64,
        description: "Full digital signal paths.",
      },
    },
    [],
  ),
  tool(
    "wave_find_windows",
    "Find half-open intervals satisfying flat digital conditions or a nested wave-mcp predicate. Unknown intervals are counted separately.",
    {
      ...queryProperties,
      conditions: binaryConditionProperties,
      predicate: {
        type: "object",
        description:
          'Nested wave-mcp expression instead of conditions and mode. Nodes: {k:"sig",name}, {k:"const",lit}, {k:"bin",op,l,r}, {k:"un",op,a}, {k:"bitselect",base,idx}, or {k:"cond",cond,t,f}.',
      },
      mode: {
        type: "string",
        enum: ["all", "any"],
        description: "Defaults to all.",
      },
      minDuration: {
        type: "string",
        description:
          "Minimum interval duration in ticks or a time such as 20ns.",
      },
    },
    [],
  ),
];

function readConditions(input: unknown): Condition[] {
  if (
    !Array.isArray(input) ||
    input.length < 1 ||
    input.length > binaryConditionProperties.maxItems
  )
    throw Error("Specify 1–16 digital conditions.");
  return input.map((condition: Condition) => {
    if (!condition || typeof condition.signal !== "string" || !condition.signal)
      throw Error("Specify the full signal path for each condition.");
    const { value, otherSignal, operator = "matches" } = condition;
    if (!operators.includes(operator))
      throw Error("Unsupported digital condition operator.");
    if (operator === "matches" || operator === "notMatches") {
      if (
        otherSignal !== undefined ||
        typeof value !== "string" ||
        !/^[01xz?]+$/i.test(value)
      )
        throw Error(
          "Pattern conditions require a value containing only 0, 1, X, Z or ?.",
        );
    } else if (
      value === undefined
        ? typeof otherSignal !== "string" || !otherSignal
        : otherSignal !== undefined ||
          typeof value !== "string" ||
          !/^[01]+$/.test(value)
    ) {
      throw Error(
        "A numeric condition requires either an unsigned binary value or a full signal path in otherSignal.",
      );
    }
    return { ...condition, operator };
  });
}

export function conditionSignals(input: unknown): string[] {
  const conditions = readConditions(input);
  return [
    ...new Set(
      conditions.flatMap(({ signal, otherSignal }) =>
        otherSignal === undefined ? [signal] : [signal, otherSignal],
      ),
    ),
  ];
}

export function windowQuerySignals(
  name: string,
  args: Record<string, unknown>,
): string[] {
  if (name === "wave_find_windows") {
    if (args.predicate !== undefined) {
      if (args.conditions !== undefined || args.mode !== undefined)
        throw Error(
          "Choose either predicate or conditions with an optional mode.",
        );
      return compileWindowPredicate(args.predicate).signals;
    }
    return conditionSignals(args.conditions);
  }
  if (name !== "wave_activity") throw Error("Unsupported waveform query.");
  if (
    !Array.isArray(args.signals) ||
    args.signals.length < 1 ||
    args.signals.length > 64 ||
    args.signals.some((signal) => typeof signal !== "string" || !signal)
  )
    throw Error("Specify 1–64 full digital signal paths.");
  return [...new Set(args.signals as string[])];
}

function matchKnownBits(bits: string, pattern: string): Truth {
  let uncertain = false;
  for (let index = 0; index < pattern.length; index++) {
    const target = pattern[index];
    const actual = bits[index];
    if (target === "?" || target === actual) continue;
    if (
      (target === "0" || target === "1") &&
      (actual === "x" || actual === "z")
    )
      uncertain = true;
    else return false;
  }
  return uncertain ? undefined : true;
}

function cacheSample<T>(signal: string, compute: (bits: string) => T) {
  let previous: string | undefined;
  let result: T | undefined;
  return (read: ReadValue) => {
    const value = read(signal);
    if (value !== previous) {
      previous = value;
      result = value === undefined ? undefined : compute(value);
    }
    return result;
  };
}

export function compileConditions(
  input: unknown,
  traces: AnalysisBatch["traces"],
): Predicate[] {
  return readConditions(input).map(
    ({ signal, value, otherSignal, operator }) => {
      const width = traces.get(signal)?.width;
      if (width === undefined)
        throw Error("Missing waveform trace for " + signal + ".");
      if (operator === "matches" || operator === "notMatches") {
        if (value!.length !== width)
          throw Error(
            "Pattern must match the signal width for " + signal + ".",
          );
        const pattern = value!.toLowerCase();
        return cacheSample(signal, (bits) => {
          const match = matchKnownBits(bits, pattern);
          if (match === undefined) return undefined;
          return operator === "matches" ? match : !match;
        });
      }
      if (otherSignal !== undefined && !traces.has(otherSignal))
        throw Error("Missing waveform trace for " + otherSignal + ".");
      const asInt = (bits: string) => traceInteger(bits, false);
      const readLeft = cacheSample(signal, asInt);
      const literal = value === undefined ? undefined : asInt(value);
      const readRight =
        otherSignal === undefined
          ? () => literal
          : cacheSample(otherSignal, asInt);
      return (read) => {
        const left = readLeft(read);
        const right = readRight(read);
        if (left === undefined || right === undefined) return undefined;
        switch (operator) {
          case "equal":
            return left === right;
          case "notEqual":
            return left !== right;
          case "less":
            return left < right;
          case "lessOrEqual":
            return left <= right;
          case "greater":
            return left > right;
          case "greaterOrEqual":
            return left >= right;
        }
      };
    },
  );
}

function windowBounds(batch: AnalysisBatch) {
  return {
    start: String(batch.start),
    end: String(batch.end),
    timescale: batch.scale,
  };
}

async function activity(
  batch: AnalysisBatch,
  signals: string[],
  closed: boolean,
) {
  const { start, end, signal: operation, traces, limit } = batch;
  const ratio = (ticks: bigint) => {
    const duration = end - start;
    return duration > 0n
      ? Number((ticks * 1000000n + duration / 2n) / duration) / 1000000
      : 0;
  };
  let processed = 0;
  const rows = [];
  for (const signal of signals.slice(0, limit)) {
    const { width, events } = traces.get(signal)!;
    let value: string | undefined;
    let index = 0;
    while (index < events.length && events.at(index)![0] < start) {
      value = events.at(index)![1];
      index++;
    }

    let changes = 0;
    let rises = 0;
    let falls = 0;
    let firstChange: bigint | undefined;
    let lastChange: bigint | undefined;
    let knownTicks = 0n;
    let xTicks = 0n;
    let zTicks = 0n;
    let missingTicks = 0n;
    let stableStart = start;
    let longestStable: {
      start: string;
      end: string;
      duration: string;
      value: string;
    } | null = null;
    let longestDuration = 0n;
    const hold = (tick: bigint) => {
      const duration = tick - stableStart;
      if (value === undefined) {
        missingTicks += duration;
        return;
      }
      if (value.includes("x")) xTicks += duration;
      if (value.includes("z")) zTicks += duration;
      if (/^[01]+$/.test(value)) knownTicks += duration;
      if (duration > longestDuration) {
        longestDuration = duration;
        longestStable = {
          start: String(stableStart),
          end: String(tick),
          duration: String(duration),
          value,
        };
      }
    };
    const update = (tick: bigint, next: string) => {
      if (next === value) return;
      hold(tick);
      if (value !== undefined) {
        changes++;
        firstChange ??= tick;
        lastChange = tick;
        if (value === "0" && next === "1") rises++;
        if (value === "1" && next === "0") falls++;
      }
      stableStart = tick;
      value = next;
    };
    if (
      index < events.length &&
      events.at(index)![0] === start &&
      (closed || start < end)
    ) {
      if (closed) value = events.at(index)![1];
      else update(...events.at(index)!);
      index++;
    }
    const initialValue = value ?? null;
    const stop = closed ? end + 1n : end;
    for (; index < events.length && events.at(index)![0] < stop; index++) {
      if (++processed % 2048 === 0) {
        await setImmediate();
        operation.throwIfAborted();
      }
      update(...events.at(index)!);
    }
    hold(end);
    rows.push({
      signal,
      width,
      changes,
      rises,
      falls,
      firstChange: firstChange === undefined ? null : String(firstChange),
      lastChange: lastChange === undefined ? null : String(lastChange),
      initialValue,
      finalValue: value ?? null,
      constant:
        changes > 0
          ? false
          : value === undefined || missingTicks > 0n
            ? null
            : true,
      knownTicks: String(knownTicks),
      xTicks: String(xTicks),
      zTicks: String(zTicks),
      missingTicks: String(missingTicks),
      xRatio: ratio(xTicks),
      zRatio: ratio(zTicks),
      missingRatio: ratio(missingTicks),
      longestStable,
    });
  }
  return {
    ...windowBounds(batch),
    ...(closed && { boundary: "closed" }),
    signals: rows,
    truncated: rows.length < signals.length,
  };
}

async function findWindows(
  args: Record<string, unknown>,
  batch: AnalysisBatch,
  signals: string[],
) {
  const { start, end, limit, signal: operation, traces } = batch;
  const evaluate =
    args.predicate !== undefined
      ? compileWindowPredicate(args.predicate).evaluate
      : compileConditionGroup(args, traces);
  const minDuration = queryTick(args.minDuration ?? "0", batch.scale);

  const cursors = signals.map((name) => ({
    name,
    events: traces.get(name)!.events,
    index: 0,
  }));
  const values = new Map<string, string>();
  const read = (name: string) => values.get(name);
  const advance = (through: bigint) => {
    let next = end;
    for (const cursor of cursors) {
      let sample = cursor.events.at(cursor.index);
      if (sample !== undefined && sample[0] <= through) {
        do {
          values.set(cursor.name, sample[1]);
          cursor.index++;
          sample = cursor.events.at(cursor.index);
        } while (sample !== undefined && sample[0] <= through);
      }
      if (sample !== undefined && sample[0] < next) next = sample[0];
    }
    return next;
  };
  const windows: {
    start: string;
    end: string;
    duration: string;
    openEnded: boolean;
  }[] = [];
  let totalWindows = 0;
  let undecidableTicks = 0n;
  const record = (begin: bigint, stop: bigint, openEnded: boolean) => {
    const duration = stop - begin;
    if (duration <= 0n || duration < minDuration) return;
    totalWindows++;
    if (windows.length < limit)
      windows.push({
        start: String(begin),
        end: String(stop),
        duration: String(duration),
        openEnded,
      });
  };

  let tick = advance(start);
  let previousTick = start;
  let previous = evaluate(read);
  let openAt = previous === true ? start : undefined;
  let processed = 0;
  while (tick < end) {
    if (++processed % 2048 === 0) {
      await setImmediate();
      operation.throwIfAborted();
    }
    if (previous === undefined) undecidableTicks += tick - previousTick;
    const next = advance(tick);
    const current = evaluate(read);
    if (current !== previous) {
      if (openAt !== undefined) record(openAt, tick, false);
      openAt = current === true ? tick : undefined;
    }
    previous = current;
    previousTick = tick;
    tick = next;
  }
  if (previous === undefined) undecidableTicks += end - previousTick;
  if (openAt !== undefined) {
    advance(end);
    record(openAt, end, evaluate(read) === true);
  }
  return {
    ...windowBounds(batch),
    windows,
    totalWindows,
    undecidableTicks: String(undecidableTicks),
    truncated: totalWindows > windows.length,
  };
}

function compileConditionGroup(
  args: Record<string, unknown>,
  traces: AnalysisBatch["traces"],
): Predicate {
  const predicates = compileConditions(args.conditions, traces);
  const any = args.mode === "any";
  return (read) => {
    let uncertain = false;
    for (const predicate of predicates) {
      const result = predicate(read);
      if (result === any) return any;
      if (result === undefined) uncertain = true;
    }
    return uncertain ? undefined : !any;
  };
}

export async function runWindowQuery(
  name: string,
  args: Record<string, unknown>,
  batch: AnalysisBatch,
) {
  batch.signal.throwIfAborted();
  const signals = windowQuerySignals(name, args);
  return name === "wave_activity"
    ? activity(batch, signals, args.boundary === "closed")
    : findWindows(args, batch, signals);
}
