// SPDX-License-Identifier: MPL-2.0

import { setImmediate } from "node:timers/promises";
import { tool } from "./mcp-stdio";
import {
  queryProperties,
  uniformOrdinals,
  type AnalysisBatch,
} from "./wave-query-batch";
import { compileWindowPredicate } from "./wave-window-predicate";
import {
  binaryConditionProperties,
  compileConditions,
  conditionSignals,
} from "./wave-window-queries";

const edgeProperty = {
  type: "string",
  enum: ["rising", "falling", "both"],
  description: "Use clean digital clock edges. Defaults to rising.",
};
const clockProperty = {
  type: "string",
  description: "Full path of a one-bit clock signal.",
};
const fieldsProperty = {
  type: "array",
  items: { type: "string" },
  maxItems: 32,
};

export const clockQueryTools = [
  tool(
    "wave_sample_at_clock",
    "Read stable digital values at each matching clock edge, including stable data changes at that tick.",
    {
      ...queryProperties,
      clock: clockProperty,
      signals: { ...fieldsProperty, minItems: 1 },
      edge: edgeProperty,
      sampling: {
        type: "string",
        enum: ["prefix", "uniform"],
        description:
          "Keep the first edges (default), or evenly spaced edges across the window.",
      },
    },
    ["clock"],
  ),
  tool(
    "wave_fold_transactions",
    "Pair transaction start and completion conditions by FIFO or by digital ID. With a clock, evaluate both conditions on each selected edge.",
    {
      ...queryProperties,
      begin: {
        ...binaryConditionProperties,
        description: "All conditions must hold to open a transaction.",
      },
      finish: {
        ...binaryConditionProperties,
        description: "All conditions must hold to close a transaction.",
      },
      beginPredicate: {
        type: "object",
        description: "Nested wave_find_windows predicate in place of begin.",
      },
      finishPredicate: {
        type: "object",
        description: "Nested wave_find_windows predicate in place of finish.",
      },
      fields: {
        ...fieldsProperty,
        description:
          "Signals to capture at the start and end of a transaction.",
      },
      id: {
        type: "string",
        description:
          "ID signal used at both boundaries. Omit IDs for FIFO pairing.",
      },
      requestId: {
        type: "string",
        description: "Start ID, used together with responseId.",
      },
      responseId: {
        type: "string",
        description: "Completion ID, used together with requestId.",
      },
      clock: clockProperty,
      edge: edgeProperty,
    },
    [],
  ),
];

type QueryArguments = Record<string, unknown>;
type ClockEdge = "rising" | "falling";
type ReadValue = (name: string, tick: bigint) => string | undefined;
type Snapshot = Record<string, string | null>;
type Transaction = {
  startTick?: string;
  endTick?: string;
  durationTicks?: string;
  id?: string | null;
  unknownId?: true;
  fieldsAtStart?: Snapshot;
  fieldsAtEnd?: Snapshot;
  status: "complete" | "incomplete" | "unmatchedEnd";
};

function transactionIds({ id, requestId, responseId }: QueryArguments) {
  if (
    (id !== undefined &&
      (requestId !== undefined || responseId !== undefined)) ||
    (requestId === undefined) !== (responseId === undefined)
  )
    throw Error("Specify id or both requestId and responseId.");
  return [id ?? requestId, id ?? responseId] as [string?, string?];
}

function transactionConditions(args: QueryArguments) {
  return ["begin", "finish"].map((key) => {
    const predicate = args[key + "Predicate"];
    if ((predicate === undefined) === (args[key] === undefined))
      throw Error(`Specify either ${key} or ${key}Predicate.`);
    if (predicate !== undefined)
      return compileWindowPredicate(predicate, args.allowConstant === true);
    return { signals: conditionSignals(args[key]), conditions: args[key] };
  });
}

export function clockQuerySignals(
  name: string,
  args: QueryArguments,
): string[] {
  if (name === "wave_sample_at_clock")
    return [...new Set([args.clock as string, ...(args.signals as string[])])];
  if (args.edge !== undefined && args.clock === undefined)
    throw Error("Specify a clock to select its edges.");
  const ids = transactionIds(args).filter(
    (path): path is string => path !== undefined,
  );
  return [
    ...new Set([
      ...transactionConditions(args).flatMap((test) => test.signals),
      ...((args.fields ?? []) as string[]),
      ...ids,
      ...(args.clock === undefined ? [] : [args.clock as string]),
    ]),
  ];
}

// All consumers read monotonically. Retain one event position per signal.
export function stableValues(batch: AnalysisBatch): ReadValue {
  const positions = new Map<string, number>();
  return (name, tick) => {
    const events = batch.traces.get(name)?.events;
    if (!events) return undefined;
    let position = positions.get(name) ?? -1;
    while (position + 1 < events.length && events.at(position + 1)![0] <= tick)
      position++;
    positions.set(name, position);
    return position < 0 ? undefined : events.at(position)?.[1];
  };
}

async function* clockEdges(batch: AnalysisBatch, name: string, edge: unknown) {
  const clock = batch.traces.get(name);
  if (clock?.width !== 1)
    throw Error("Clock must be a one-bit digital signal.");
  let previous: string | undefined;
  let scanned = 0;
  for (const [tick, value] of clock.events) {
    batch.signal.throwIfAborted();
    if (++scanned % 1024 === 0)
      await setImmediate(undefined, { signal: batch.signal });
    if (tick > batch.end) break;
    const direction: ClockEdge | undefined =
      previous === "0" && value === "1"
        ? "rising"
        : previous === "1" && value === "0"
          ? "falling"
          : undefined;
    previous = value;
    if (
      tick >= batch.start &&
      direction &&
      (edge === "both" || edge === direction)
    )
      yield { tick, edge: direction };
  }
}

function capture(paths: string[], valueAt: ReadValue, tick: bigint): Snapshot {
  return Object.fromEntries(
    paths.map((path) => [path, valueAt(path, tick) ?? null]),
  );
}

function detailLimit(
  batch: AnalysisBatch,
  paths: string[],
  snapshots: number,
  idWidth = 0,
) {
  // Held wide values can occur in many result rows while occupying only one
  // input event. Account for their serialized size as well as the row count.
  const snapshotBytes = paths.reduce(
    (bytes, path) =>
      bytes +
      Buffer.byteLength(JSON.stringify(path)) +
      Math.max(4, batch.traces.get(path)?.width ?? 0) +
      4,
    2,
  );
  const rowBytes =
    128 + String(batch.end).length * 3 + snapshots * snapshotBytes + idWidth;
  return Math.min(batch.limit, Math.floor((1024 * 1024) / rowBytes));
}

async function sampleAtClock(args: QueryArguments, batch: AnalysisBatch) {
  const clock = args.clock as string;
  const edge = (args.edge ?? "rising") as ClockEdge | "both";
  const requested = [...new Set(args.signals as string[])];
  const signals = requested.filter((name) => batch.traces.has(name));
  const unknownSignals = requested.filter((name) => !batch.traces.has(name));
  const rowLimit = detailLimit(batch, signals, 1);
  const valueAt = stableValues(batch);
  const cycles: { tick: string; edge: ClockEdge; values: Snapshot }[] = [];
  let selected: number[] | undefined;
  if (args.sampling === "uniform") {
    let count = 0;
    for await (const _ of clockEdges(batch, clock, edge)) count++;
    selected = uniformOrdinals(count, rowLimit);
  }
  let totalCount = 0;
  for await (const sample of clockEdges(batch, clock, edge)) {
    const ordinal = totalCount++;
    if (
      selected ? selected[cycles.length] === ordinal : cycles.length < rowLimit
    )
      cycles.push({
        tick: String(sample.tick),
        edge: sample.edge,
        values: capture(signals, valueAt, sample.tick),
      });
  }
  return {
    clock,
    edge,
    signals,
    ...(unknownSignals.length && { unknownSignals }),
    ...(selected && { sampled: cycles.length < totalCount }),
    cycles,
    count: cycles.length,
    rowLimit,
    totalCount,
    truncated: !selected && cycles.length < totalCount,
  };
}

async function* conditionTicks(names: string[], batch: AnalysisBatch) {
  const sources = [...new Set(names)].map((name) => ({
    events: batch.traces.get(name)?.events ?? [],
    index: 0,
  }));
  let tick: bigint | undefined = batch.start;
  let scanned = 0;
  while (tick !== undefined && tick <= batch.end) {
    batch.signal.throwIfAborted();
    if (++scanned % 1024 === 0)
      await setImmediate(undefined, { signal: batch.signal });
    yield { tick };
    let next: bigint | undefined;
    for (const source of sources) {
      const { events } = source;
      while (
        source.index < events.length &&
        events.at(source.index)![0] <= tick
      )
        source.index++;
      const following = events.at(source.index)?.[0];
      if (following !== undefined && (next === undefined || following < next))
        next = following;
    }
    tick = next;
  }
}

async function foldTransactions(
  args: QueryArguments,
  batch: AnalysisBatch,
  selected?: number[],
) {
  const clock = args.clock as string | undefined;
  const edge = args.edge ?? "rising";
  const [requestId, responseId] = transactionIds(args);
  if (
    requestId &&
    batch.traces.get(requestId)?.width !== batch.traces.get(responseId)?.width
  )
    throw Error("Request and response ID signals must have the same width.");
  const fields = [...new Set((args.fields ?? []) as string[])];
  const idWidth = requestId ? batch.traces.get(requestId)?.width : 0;
  const rowLimit = detailLimit(batch, fields, 2, idWidth);
  const boundaries = transactionConditions(args);
  const tests = boundaries.map((test) =>
    "evaluate" in test
      ? [test.evaluate]
      : compileConditions(test.conditions, batch.traces),
  );
  const valueAt = stableValues(batch);
  const evaluate = (tick: bigint) =>
    tests.map((conditions) => {
      let unknown = false;
      for (const condition of conditions) {
        const state = condition((name) => valueAt(name, tick));
        if (state === false) return false;
        if (state === undefined) unknown = true;
      }
      return unknown ? undefined : true;
    });
  const idAt = (path: string | undefined, tick: bigint) =>
    path === undefined ? "" : (valueAt(path, tick) ?? null);
  const matchId = (value: string | null) =>
    value !== null && (args.matchFourStateId === true || /^[01]*$/.test(value));

  // Keep aggregate counts for all pending transactions. Only transactions that
  // fit the result limit need their original values stored for completion.
  const pending = new Map<
    string,
    { count: number; head: number; kept: Map<number, Transaction> }
  >();
  const transactions: Transaction[] = [];
  let totalCount = 0;
  const keepRow = () =>
    selected
      ? selected[transactions.length] === totalCount - 1
      : transactions.length < rowLimit;
  let matched = 0;
  let open = 0;
  let unmatchedEnds = 0;
  let unknownIds = 0;
  const undecidable = { begin: 0, finish: 0 };
  let previous: (boolean | undefined)[] | undefined;
  let lastTick = batch.start;
  let undecidableTicks = 0n;
  const moments = clock
    ? clockEdges(batch, clock, edge)
    : conditionTicks(
        boundaries.flatMap((test) => test.signals),
        batch,
      );
  for await (const { tick } of moments) {
    batch.signal.throwIfAborted();
    if (!clock && previous?.includes(undefined))
      undecidableTicks += tick - lastTick;
    lastTick = tick;
    const state = evaluate(tick);
    const [begin, finish] = state.map((value, index) => {
      const before = previous?.[index];
      if (value === undefined || (!clock && value && before === undefined))
        undecidable[index === 0 ? "begin" : "finish"]++;
      // Seed at the left bound. Only later 0→1 transitions count in event mode.
      return value === true && (clock !== undefined || before === false);
    });
    previous = state;

    // A completion at this tick belongs to a request already pending.
    if (finish) {
      const id = idAt(responseId, tick);
      const known = matchId(id);
      const queue = known ? pending.get(id) : undefined;
      if (!known) unknownIds++;
      if (queue) {
        matched++;
        open--;
        const txn = queue.kept.get(queue.head++);
        if (txn) {
          txn.status = "complete";
          txn.endTick = String(tick);
          txn.durationTicks = String(tick - BigInt(txn.startTick));
          if (fields.length) txn.fieldsAtEnd = capture(fields, valueAt, tick);
        }
        if (!--queue.count) pending.delete(id);
      } else {
        unmatchedEnds++;
        totalCount++;
        if (keepRow())
          transactions.push({
            status: "unmatchedEnd",
            endTick: String(tick),
            ...(responseId && { id }),
            ...(!known && { unknownId: true }),
            ...(fields.length && {
              fieldsAtEnd: capture(fields, valueAt, tick),
            }),
          });
      }
    }
    if (begin) {
      const id = idAt(requestId, tick);
      const known = matchId(id);
      open++;
      totalCount++;
      if (!known) unknownIds++;
      let txn: Transaction | undefined;
      if (keepRow()) {
        txn = {
          status: "incomplete",
          startTick: String(tick),
          ...(requestId && { id }),
          ...(!known && { unknownId: true }),
          ...(fields.length && {
            fieldsAtStart: capture(fields, valueAt, tick),
          }),
        };
        transactions.push(txn);
      }
      if (known) {
        const queue = pending.get(id) ?? {
          count: 0,
          head: 0,
          kept: new Map<number, Transaction>(),
        };
        if (txn) queue.kept.set(queue.head + queue.count, txn);
        queue.count++;
        pending.set(id, queue);
      }
    }
  }
  if (!clock && previous?.includes(undefined))
    undecidableTicks += batch.end - lastTick;
  return {
    pairing: requestId ? "id" : "fifo",
    ...(!clock && { undecidableTicks: String(undecidableTicks) }),
    ...(clock && { clock, edge }),
    transactions,
    count: transactions.length,
    rowLimit,
    totalCount,
    matched,
    open,
    unmatchedEnds,
    unknownIds,
    undecidable,
    truncated: transactions.length < totalCount,
  };
}

export async function runClockQuery(
  name: string,
  args: QueryArguments,
  batch: AnalysisBatch,
) {
  batch.signal.throwIfAborted();
  if (name === "wave_sample_at_clock") return sampleAtClock(args, batch);
  const result = await foldTransactions(args, batch);
  if (!result.truncated || args.sampling !== "uniform") return result;
  // Retain the requested ordinals while pairing against all events. Thinning
  // the request stream first would change the matching response for each ID.
  const selected = uniformOrdinals(result.totalCount, result.rowLimit);
  return {
    ...(await foldTransactions(args, batch, selected)),
    sampled: true,
    truncated: false,
  };
}
