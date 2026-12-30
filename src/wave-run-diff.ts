// SPDX-License-Identifier: MPL-2.0

import { resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext, WorkspaceConfiguration } from "vscode";
import type { Backend } from "./backend";
import {
  backendFallback,
  backendPlan,
  backendSetting,
  type WaveBackend,
} from "./backend-selection";
import { tool } from "./mcp-stdio";
import { findMcpSignal } from "./wave-mcp-signal";
import { mcpTick } from "./wave-mcp-time";
import { normalName } from "./signal-lookup";
import type { Block, Signal } from "./shared/protocol";
import {
  comparisonSignalIssue,
  digitalValue,
  findComparisonSignal,
  type CompareSource,
} from "./wave-compare";
import { comparisonWaveform } from "./wave-compare-project";
import { femtosecondsPerTick } from "./wave-time";
import { queryTick } from "./wave-query-batch";
import { digitalColumn, FstTicks } from "./wave-fst-columns";

const batchSize = 16;
const cataloguePageSize = 512;
const queryByteBudget = 2 * 1024 * 1024;
const eventBudget = 4_000_000;

const properties = {
  paths: {
    type: "array",
    items: { type: "string" },
    minItems: 2,
    maxItems: 8,
    description:
      "Digital waveforms or single-run .waveproj files. The first run supplies the tick unit and optional sampling clock.",
  },
  signals: {
    type: "array",
    items: { type: "string" },
    minItems: 1,
    maxItems: 256,
    description:
      "Full paths to digital signals or packed slices present in every run. Defaults to matching waveforms by dumped name.",
  },
  scope: {
    type: "string",
    description:
      "Restrict automatic signal matching to this full instance path.",
  },
  start: {
    type: "string",
    description:
      "Inclusive start in first-run ticks or physical time. Defaults to the shared start.",
  },
  after: {
    type: "string",
    description:
      "Compare only changes recorded at or after this time (wave-mcp mode). Use start to include held values.",
  },
  end: {
    type: "string",
    description:
      "Inclusive end in first-run ticks or physical time. Defaults to the shared end.",
  },
  clock: {
    type: "string",
    description:
      "Sample after 0→1 edges of this clock in the first run, using the same physical times in every run.",
  },
  maxSignals: {
    type: "integer",
    minimum: 1,
    maximum: 8192,
    description:
      "Maximum catalogue entries read per run for automatic matching. Defaults to 1024.",
  },
  eventLimit: {
    type: "integer",
    minimum: 1,
    maximum: 20000,
    description:
      "Maximum events read per signal per run. Defaults to 4096 and may be reduced for very wide buses.",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 1000,
    description: "Maximum rows in each result list. Defaults to 100.",
  },
};

export const runDiffTools = [
  tool(
    "wave_diff",
    "Find the first stable value divergence for each digital signal across 2–8 waveform runs.",
    properties,
    ["paths"],
  ),
  tool(
    "wave_diff_clusters",
    "Compare 2–8 waveform runs and group signals by which runs agree at each signal's first observed difference.",
    properties,
    ["paths"],
  ),
];

type RunDiffOptions = {
  paths: string[];
  signals?: string[];
  scope?: string;
  start?: string;
  after?: string;
  end?: string;
  clock?: string;
  maxSignals?: number;
  eventLimit?: number;
  limit?: number;
};
type Run = CompareSource & {
  file: string;
  scaleFs: bigint;
  startFs: bigint;
  endFs: bigint;
};
type Descriptor = Awaited<ReturnType<typeof findComparisonSignal>>;
type Match = { path: string; signals: Descriptor[] };
type Catalogue = {
  signals: Map<string, Signal[]>;
  size: number;
  total: number;
};
type History = {
  events: { time: bigint; value?: string }[];
  endBefore?: bigint;
};
type Group = { value: string; runs: number[] };
type Difference = {
  path: string;
  timeFs: string;
  groups: Group[];
  complete: boolean;
};
type Issue = {
  path?: string;
  reason: string;
  runs?: number[];
  endBeforeFs?: string;
};

export async function runWaveDiff(
  name: string,
  args: Record<string, unknown>,
  workspace: string,
  context: Pick<ExtensionContext, "asAbsolutePath">,
  configFor: (filename: string) => Pick<WorkspaceConfiguration, "get">,
  log: (message: string) => void,
  operation: AbortSignal,
  mcpCompatibility = false,
) {
  const options = args as RunDiffOptions;
  if (options.scope !== undefined && options.signals !== undefined)
    throw Error("Specify either a scope or explicit signals.");
  if (options.signals !== undefined && options.maxSignals !== undefined)
    throw Error("maxSignals applies to automatic signal matching.");
  operation.throwIfAborted();
  const files = await Promise.all(
    options.paths.map((filename) =>
      comparisonWaveform(resolve(workspace, filename)),
    ),
  );
  const backends = new Set<Backend>();
  const dispose = () => {
    for (const backend of backends) backend.dispose();
    backends.clear();
  };
  operation.addEventListener("abort", dispose, { once: true });
  try {
    const readers = new Map<string, Promise<Run>>();
    const opened = await Promise.allSettled(
      files.map((file) => {
        const reader = readers.get(file) ?? open(file);
        readers.set(file, reader);
        return reader;
      }),
    );
    operation.throwIfAborted();
    const runs = opened.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    });
    // Tencent compares raw FST ticks across runs and labels them with the
    // first trace's timescale. Keep each original scale in the metadata.
    if (mcpCompatibility) {
      const scale = runs[0].scaleFs;
      for (const run of new Set(runs)) {
        run.scaleFs = scale;
        run.startFs = BigInt(run.meta.start) * scale;
        run.endFs = BigInt(run.meta.end) * scale;
      }
    }
    return await diffRuns(
      runs,
      options,
      name === "wave_diff_clusters",
      operation,
      mcpCompatibility,
    );
  } finally {
    operation.removeEventListener("abort", dispose);
    dispose();
  }

  async function open(file: string): Promise<Run> {
    operation.throwIfAborted();
    const config = configFor(file);
    const preference = config.get<WaveBackend>(backendSetting(file)) ?? "auto";
    const plan = backendPlan(context, config, file, log, preference);
    let source: CompareSource;
    try {
      source = await load(plan);
    } catch (error) {
      operation.throwIfAborted();
      const fallback = backendFallback(file, plan.kind, preference);
      if (!fallback) throw error;
      source = await load(backendPlan(context, config, file, log, fallback));
    }
    if (source.meta.axis && source.meta.axis !== "time")
      throw Error("Waveform diff requires a time axis: " + file);
    const scaleFs = femtosecondsPerTick(source.meta.scale);
    return {
      ...source,
      file,
      scaleFs,
      startFs: BigInt(source.meta.start) * scaleFs,
      endFs: BigInt(source.meta.end) * scaleFs,
    };

    async function load(launch: typeof plan): Promise<CompareSource> {
      operation.throwIfAborted();
      const backend = launch.createWave();
      backends.add(backend);
      try {
        const meta = await backend.request("open", {
          path: file,
          cadenceShm: launch.cadenceShm || undefined,
        });
        return { backend, meta };
      } catch (error) {
        if (backends.delete(backend)) backend.dispose();
        throw error;
      }
    }
  }
}

async function diffRuns(
  runs: Run[],
  options: RunDiffOptions,
  cluster: boolean,
  operation: AbortSignal,
  mcpCompatibility: boolean,
) {
  const anchor = runs[0];
  if (options.start !== undefined && options.after !== undefined)
    throw Error("Specify either start or after.");
  const tickBound = (name: "start" | "end", fallback: bigint) => {
    const raw =
      name === "start" ? (options.start ?? options.after) : options.end;
    if (raw === undefined) return fallback;
    const time = queryTick(raw, anchor.meta.scale) * anchor.scaleFs;
    if (time < anchor.startFs || time > anchor.endFs)
      throw Error("Waveform diff " + name + " is outside the first run.");
    return time;
  };
  const sharedStart = runs.reduce(
    (start, run) => (run.startFs > start ? run.startFs : start),
    anchor.startFs,
  );
  const sharedEnd = runs.reduce(
    (end, run) => (run.endFs < end ? run.endFs : end),
    anchor.endFs,
  );
  const requestedStart = mcpCompatibility
    ? mcpDiffStart(options.after, anchor)
    : tickBound("start", sharedStart);
  const requestedEnd = mcpCompatibility
    ? runs.reduce(
        (end, run) => (run.endFs > end ? run.endFs : end),
        anchor.endFs,
      )
    : tickBound("end", sharedEnd);
  const start =
    mcpCompatibility || requestedStart > sharedStart
      ? requestedStart
      : sharedStart;
  const end =
    mcpCompatibility || requestedEnd < sharedEnd ? requestedEnd : sharedEnd;
  if (start > end && !mcpCompatibility)
    throw Error("Waveform runs have no shared time within this request.");
  const limit = options.limit ?? 100;
  const perSignal = options.eventLimit ?? (mcpCompatibility ? 200_000 : 4096);
  const issues: Issue[] = [];
  const note = (issue: Issue) => {
    issues.push(issue);
  };
  if (start !== requestedStart || end !== requestedEnd)
    note({ reason: "outsideSharedRange" });
  const catalogues = options.signals
    ? undefined
    : await Promise.all(
        runs.map((run) =>
          readCatalogue(
            run,
            options.scope,
            options.maxSignals ?? 1024,
            operation,
          ),
        ),
      );
  for (const [index, catalogue] of (catalogues ?? []).entries())
    if (catalogue.size < catalogue.total)
      note({ runs: [index], reason: "catalogueLimit" });
  const paths = options.signals
    ? mcpCompatibility
      ? options.signals
      : [...new Set(options.signals)]
    : [
        ...new Set(
          (mcpCompatibility ? catalogues!.slice(0, 1) : catalogues!).flatMap(
            (catalogue) => [...catalogue.signals.keys()],
          ),
        ),
      ];
  const matches: Match[] = [];
  for (const [pathIndex, path] of paths.entries()) {
    if (pathIndex % cataloguePageSize === 0) await setImmediate();
    operation.throwIfAborted();
    const descriptors = catalogues
      ? catalogues.map((catalogue) => {
          const candidates = catalogue.signals.get(path);
          return candidates?.length === 1
            ? candidates[0]
            : candidates?.length
              ? "ambiguousSignal"
              : catalogue.size < catalogue.total
                ? "unscannedSignal"
                : "missingSignal";
        })
      : await Promise.all(
          runs.map((run) =>
            resolveDescriptor(run, path, operation, mcpCompatibility),
          ),
        );
    // A separately dumped array element in the first recording may be a
    // bit select on a single packed bus in another recording.
    if (catalogues && mcpCompatibility && /\[-?\d+\]$/.test(path)) {
      for (const [index, descriptor] of descriptors.entries()) {
        if (descriptor === "missingSignal")
          descriptors[index] = await resolveDescriptor(
            runs[index],
            path,
            operation,
            true,
          );
      }
    }
    const signals: Descriptor[] = [];
    descriptors.forEach((descriptor, index) => {
      if (typeof descriptor === "string")
        note({ path, runs: [index], reason: descriptor });
      else if (!supportedDigital(descriptor))
        note({ path, runs: [index], reason: "nonDigitalSignal" });
      else signals.push(descriptor);
    });
    if (signals.length !== runs.length) continue;
    const mismatches = signals.flatMap((descriptor, index) =>
      descriptor.width === signals[0].width ? [] : [index],
    );
    if (mismatches.length && !mcpCompatibility)
      note({ path, runs: mismatches, reason: "widthMismatch" });
    else matches.push({ path, signals });
  }
  if (!matches.length) note({ reason: "noComparableSignals" });
  if (mcpCompatibility && matches.length && options.clock) {
    const checks = await Promise.all(
      runs.map((run) =>
        resolveDescriptor(run, options.clock!, operation, true),
      ),
    );
    const missing = checks.flatMap((clock, index) =>
      typeof clock === "string" ? [index] : [],
    );
    if (missing.length)
      throw Object.assign(
        Error(`clock signal not in every waveform: ${options.clock}`),
        { missingRuns: missing },
      );
  }
  const clock =
    options.clock && (!mcpCompatibility || matches.length)
      ? await clockTimes(
          anchor,
          options.clock,
          start,
          mcpCompatibility ? anchor.endFs : end,
          perSignal,
          operation,
          mcpCompatibility,
        )
      : undefined;
  if (clock?.endBefore !== undefined)
    note({
      path: options.clock,
      runs: [0],
      reason: "clockEventLimit",
      endBeforeFs: String(clock.endBefore),
    });
  if (clock && !clock.edges.length)
    note({ path: options.clock, runs: [0], reason: "noRisingEdges" });

  let eventsRead = 0;
  let comparedSignals = 0;
  let matchingSignals = 0;
  let nextMatch = 0;
  const differences: Difference[] = [];
  while (
    start <= end &&
    nextMatch < matches.length &&
    (!clock || clock.edges.length)
  ) {
    operation.throwIfAborted();
    if (eventsRead >= eventBudget) {
      note({ reason: "totalEventLimit" });
      break;
    }
    const batch = matches.slice(nextMatch, nextMatch + batchSize);
    nextMatch += batch.length;
    const budget = mcpCompatibility
      ? Math.min(
          perSignal,
          Math.max(
            1,
            Math.floor(
              (eventBudget - eventsRead) / (batch.length * runs.length),
            ),
          ),
        )
      : perSignal;
    const histories = await Promise.all(
      runs.map(async (run, index) => {
        const signals = batch.map((match) => match.signals[index]);
        const to = mcpCompatibility ? run.endFs : end;
        if (start > to) return signals.map((): History => ({ events: [] }));
        const changesOnly = options.after !== undefined || mcpCompatibility;
        const result = await readHistories(
          run,
          signals,
          changesOnly && start - run.startFs >= run.scaleFs
            ? start - run.scaleFs
            : start,
          to,
          budget,
          operation,
          mcpCompatibility,
        );
        // Readers may synthesize a held sample at their left bound. Query
        // one tick earlier so a real change exactly at `after` survives.
        if (changesOnly) {
          for (const history of result.histories)
            history.events = history.events.filter(
              (event) => event.time >= start,
            );
        }
        eventsRead += result.eventsRead;
        return result.histories;
      }),
    );
    for (const [offset, { path }] of batch.entries()) {
      const series = histories.map((history) => history[offset]);
      let through = clock?.endBefore ?? end + 1n;
      let incomplete = clock?.endBefore !== undefined;
      for (const [index, { endBefore }] of series.entries()) {
        if (endBefore === undefined) continue;
        incomplete = true;
        if (endBefore < through) through = endBefore;
        note({
          path,
          runs: [index],
          reason: "eventLimit",
          endBeforeFs: String(endBefore),
        });
      }
      const result = await compareSeries(
        series,
        start,
        through,
        clock?.edges,
        operation,
        options.after !== undefined || mcpCompatibility,
        mcpCompatibility,
      );
      if (result.compared) comparedSignals++;
      if (result.missing.length) {
        incomplete = true;
        note({ path, runs: result.missing, reason: "missingSample" });
      }
      if (result.difference)
        differences.push({ path, ...result.difference, complete: !incomplete });
      else if (result.compared && !incomplete) matchingSignals++;
    }
    await setImmediate();
  }
  differences.sort((left, right) => {
    const delta = BigInt(left.timeFs) - BigInt(right.timeFs);
    return delta === 0n
      ? mcpCompatibility
        ? 0
        : left.path.localeCompare(right.path)
      : delta < 0n
        ? -1
        : 1;
  });
  const clusters = cluster ? differenceClusters(differences) : undefined;
  const complete = issues.length === 0;
  return {
    runs: runs.map((run, index) => ({
      index,
      path: run.file,
      timescale: run.meta.scale,
      startFs: String(run.startFs),
      endFs: String(run.endFs),
      backend: run.meta.backend,
      ...(catalogues && {
        catalogueScanned: catalogues[index].size,
        catalogueTotal: catalogues[index].total,
      }),
    })),
    startFs: String(start),
    endFs: String(end),
    sampling: clock ? "risingEdge" : "stableEvents",
    ...(options.after !== undefined && { changesOnly: true }),
    ...(clock && { clock: options.clock, clockEdges: clock.edges.length }),
    complete,
    compared: {
      eligible: matches.length,
      signals: comparedSignals,
      identical: mcpCompatibility
        ? matches.length - differences.length
        : matchingSignals,
      diverging: differences.length,
    },
    firstDifference: differences.length
      ? { ...differences[0], complete }
      : null,
    differences: differences.slice(0, limit),
    omittedDifferences: Math.max(0, differences.length - limit),
    issues: mcpCompatibility ? issues : issues.slice(0, limit),
    omittedIssues: mcpCompatibility ? 0 : Math.max(0, issues.length - limit),
    ...(clusters && {
      clusters: clusters.slice(0, limit),
      omittedClusters: Math.max(0, clusters.length - limit),
    }),
  };
}

function mcpDiffStart(after: string | undefined, anchor: Run) {
  if (!after) return 0n;
  try {
    return mcpTick(after, anchor.meta.scale) * anchor.scaleFs;
  } catch (error) {
    throw Error("Invalid diff after: " + (error as Error).message);
  }
}

function supportedDigital(descriptor: Descriptor) {
  return (
    descriptor.supported &&
    !descriptor.real &&
    !descriptor.text &&
    !descriptor.objectReference &&
    !descriptor.members
  );
}

async function resolveDescriptor(
  run: Run,
  path: string,
  operation: AbortSignal,
  mcpCompatibility: boolean,
): Promise<Descriptor | string> {
  try {
    if (mcpCompatibility) return await findMcpSignal(run.backend, path, false);
    return await findComparisonSignal(run.backend, path);
  } catch (error) {
    operation.throwIfAborted();
    const reason = comparisonSignalIssue(error as Error);
    if (!reason) throw error;
    return reason;
  }
}

async function readCatalogue(
  run: Run,
  scope: string | undefined,
  max: number,
  operation: AbortSignal,
): Promise<Catalogue> {
  const signals = new Map<string, Signal[]>();
  const query = scope ? normalName(scope, ".") + "." : "";
  let size = 0;
  let total = 0;
  do {
    operation.throwIfAborted();
    const page = await run.backend.request("search", {
      query,
      startsWith: true,
      offset: size,
      limit: Math.min(cataloguePageSize, max - size),
    });
    for (const signal of page.signals) {
      const path = normalName(
        [signal.scope, signal.name].filter(Boolean).join("."),
        ".",
      ).trimEnd();
      const previous = signals.get(path);
      if (previous) previous.push(signal);
      else signals.set(path, [signal]);
    }
    total = page.total;
    size += page.signals.length;
    if (page.signals.length === 0) break;
  } while (size < total && size < max);
  return { signals, size, total };
}

async function readHistories(
  run: Run,
  signals: Descriptor[],
  start: bigint,
  end: bigint,
  eventLimit: number,
  operation: AbortSignal,
  page = false,
) {
  operation.throwIfAborted();
  const unique = [...new Set(signals.map((signal) => signal.id))];
  const bytesPerEvent = signals.reduce(
    (bytes, signal) =>
      bytes + (signal.slice?.width ?? signal.sourceWidth ?? signal.width) + 48,
    0,
  );
  const limit = Math.max(
    1,
    Math.min(eventLimit, Math.floor(queryByteBudget / bytesPerEvent)),
  );
  const blocks = await run.backend.request("query", {
    signals: unique,
    start: String(start / run.scaleFs),
    end: String(end / run.scaleFs),
    limit,
    rawLogic: true,
  });
  operation.throwIfAborted();
  if (page && limit < eventLimit) {
    const descriptors = new Map(signals.map((signal) => [signal.id, signal]));
    for (const id of unique) {
      const block = blocks[id];
      if (!block?.truncated) continue;
      const descriptor = descriptors.get(id)!;
      const oneLimit = Math.min(
        eventLimit,
        Math.floor(
          queryByteBudget / ((descriptor.sourceWidth ?? descriptor.width) + 48),
        ),
      );
      const events = [...block.events];
      let truncated = true;
      while (
        truncated &&
        events.length &&
        events.length < eventLimit &&
        oneLimit > 1
      ) {
        operation.throwIfAborted();
        const boundary = events.at(-1)![0];
        const remaining = eventLimit - events.length;
        const next = await run.backend.request("query", {
          signals: [id],
          start: boundary,
          end: String(end / run.scaleFs),
          limit: Math.min(oneLimit, remaining + 1),
          rawLogic: true,
        });
        const part = next[id];
        if (!part) break;
        const boundaryTick = BigInt(boundary);
        const fresh = part.events.filter(
          ([tick]) => BigInt(tick) > boundaryTick,
        );
        events.push(...fresh.slice(0, remaining));
        truncated = part.truncated || fresh.length > remaining;
        if (!fresh.length) break;
      }
      blocks[id] = { events, truncated };
    }
  }
  const histories = signals.map((signal) =>
    readHistory(run, signal, blocks[signal.id], start),
  );
  const eventsRead = unique.reduce(
    (count, id) => count + (blocks[id]?.events.length ?? 0),
    0,
  );
  return { histories, eventsRead };
}

function readHistory(
  run: Run,
  signal: Descriptor,
  block: Block | undefined,
  start: bigint,
): History {
  if (!block)
    throw Error(
      "Waveform reader omitted a requested history for " + signal.name + ".",
    );
  const events: History["events"] = [];
  for (const [tick, raw] of block.events) {
    const time = BigInt(tick) * run.scaleFs;
    const value = digitalValue(raw, signal);
    if (events.at(-1)?.time === time)
      events[events.length - 1] = { time, value };
    else events.push({ time, value });
  }
  const endBefore = block.truncated
    ? (events.at(-1)?.time ?? start)
    : undefined;
  return { events, endBefore };
}

async function clockTimes(
  run: Run,
  path: string,
  start: bigint,
  end: bigint,
  eventLimit: number,
  operation: AbortSignal,
  strictStart: boolean,
) {
  if (start > end) return { edges: [] as bigint[], endBefore: undefined };
  const descriptor = await resolveDescriptor(run, path, operation, strictStart);
  // The compatibility clock scanner only recognizes literal 0 to 1
  // transitions. A recorded vector supplies no such edges.
  if (
    strictStart &&
    typeof descriptor !== "string" &&
    (!supportedDigital(descriptor) || descriptor.width !== 1)
  )
    return { edges: [] as bigint[], endBefore: undefined };
  if (
    typeof descriptor === "string" ||
    !supportedDigital(descriptor) ||
    descriptor.width !== 1
  )
    throw Error(
      "Waveform diff clock must name a dumped 1-bit digital signal in the first run: " +
        path,
    );
  const clock = digitalColumn(descriptor);
  if (strictStart && run.meta.supportsFstAnalysis && clock) {
    operation.throwIfAborted();
    const result = await run.backend.request("fstAnalyze", {
      analysis: {
        kind: "edges",
        clock,
        columns: [],
        start: String(start / run.scaleFs),
        end: String(end / run.scaleFs),
      },
    });
    operation.throwIfAborted();
    if (result.kind !== "edges")
      throw Error("Incomplete FST clock edge response.");
    return {
      edges: new FstTicks(result.ticks, run.scaleFs),
      endBefore:
        result.truncatedAt === null
          ? undefined
          : BigInt(result.truncatedAt) * run.scaleFs,
    };
  }
  const from =
    start - run.startFs >= run.scaleFs ? start - run.scaleFs : run.startFs;
  const {
    histories: [{ events, endBefore }],
  } = await readHistories(
    run,
    [descriptor],
    from,
    end,
    eventLimit,
    operation,
    strictStart,
  );
  const edges: bigint[] = [];
  let previous: string | undefined;
  for (const { time, value } of events) {
    if (endBefore !== undefined && time >= endBefore) break;
    if (
      (strictStart ? time > start : time >= start) &&
      time <= end &&
      previous === "0" &&
      value === "1"
    )
      edges.push(time);
    previous = value;
  }
  return { edges, endBefore };
}

async function compareSeries(
  series: History[],
  start: bigint,
  endBefore: bigint,
  edges: bigint[] | FstTicks | undefined,
  operation: AbortSignal,
  changesOnly: boolean,
  includePartialRuns: boolean,
) {
  const cursors = series.map(() => 0);
  const held: (string | undefined)[] = series.map(() => undefined);
  const missing = new Set<number>();
  let compared = false;
  let difference: Omit<Difference, "path" | "complete"> | undefined;
  let time = edges?.at(0) ?? start;
  let points = 0;
  while (time !== undefined && time < endBefore) {
    if (++points % 2048 === 0) {
      await setImmediate();
      operation.throwIfAborted();
    }
    let next: bigint | undefined;
    let knownRuns = 0;
    for (const [index, { events }] of series.entries()) {
      let cursor = cursors[index];
      while (cursor < events.length && events[cursor].time <= time)
        held[index] = events[cursor++].value;
      cursors[index] = cursor;
      const upcoming = events[cursor]?.time;
      if (upcoming !== undefined && (next === undefined || upcoming < next))
        next = upcoming;
      if (held[index] !== undefined) knownRuns++;
      else if (!changesOnly || !events.length) missing.add(index);
    }
    if (knownRuns >= (includePartialRuns ? 2 : series.length)) {
      compared = true;
      const reference = includePartialRuns
        ? held.find((value) => value !== undefined)
        : held[0];
      if (
        !difference &&
        held.some((value) => value !== undefined && value !== reference)
      ) {
        const groups = new Map<string, number[]>();
        for (const [index, value] of held.entries()) {
          if (value === undefined) continue;
          const group = groups.get(value);
          if (group) group.push(index);
          else groups.set(value, [index]);
        }
        difference = {
          timeFs: String(time),
          groups: [...groups].map(([value, runs]) => ({ value, runs })),
        };
      }
    }
    time = edges ? edges.at(points) : next;
  }
  return { difference, compared, missing: [...missing].sort((a, b) => a - b) };
}

function differenceClusters(differences: Difference[]) {
  const clusters = new Map<
    string,
    { groups: number[][]; signals: number; firstDifference: Difference }
  >();
  for (const difference of differences) {
    const groups = difference.groups.map((group) => group.runs);
    const key = JSON.stringify(groups);
    const previous = clusters.get(key);
    if (previous) previous.signals++;
    else clusters.set(key, { groups, signals: 1, firstDifference: difference });
  }
  return [...clusters.values()];
}
