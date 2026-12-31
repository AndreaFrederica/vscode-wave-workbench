// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { constants, PerformanceObserver } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import type { TrackTask } from "./wave-extension-types";
import type { TraceWalkProgress } from "./rtl-trace";

type Direction = "timing" | "upstream" | "downstream";
export const maxTraceJobBudgetMs = 86_400_000;

type Progress = {
  queried: number;
  remaining: number;
  stopReasons?: string[];
  queryFailures?: number;
};

export type TraceJobStatus = {
  jobId: string;
  signal: string;
  status: "running" | "cancelling" | "cancelled" | "completed" | "failed";
  phase: "preparing" | Direction | "report" | "export";
  progress: Partial<Record<Direction, Progress>>;
  elapsedMs: number;
  continuationBudgetMs: number;
  maxContinuations: number;
  maxStaticContinuations?: number;
  complete?: boolean;
  coverageComplete?: boolean;
  reportFiles?: { directory: string; index: string; summary: string; paths?: string; x?: string; vcsSignals?: string };
  error?: string;
};

type Job = {
  info: TraceJobStatus;
  controller: AbortController;
  started: number;
  result?: unknown;
};

export type TraceJobProgress = {
  continuationBudgetMs: number;
  begin(direction: Direction): TraceWalkProgress;
  finish(direction: Direction, part: unknown): void;
  exporting(): void;
};

function heapFraction() {
  const heap = getHeapStatistics();
  return heap.used_heap_size / heap.heap_size_limit;
}

function monitor(info: TraceJobStatus): TraceJobProgress & { dispose(): void } {
  // A new walk can still have several earlier reports in the heap. Only
  // allow a timing walk above half the heap after observing a major GC in
  // this phase. Never force a collection on the extension host.
  let majorObserved = false;
  let highAfterCollection = false;
  const types = "supportedEntryTypes" in PerformanceObserver && PerformanceObserver.supportedEntryTypes;
  const observer = Array.isArray(types) && types.includes("gc")
    ? new PerformanceObserver((entries) => {
        for (const entry of entries.getEntriesByType("gc")) {
          const detail = "detail" in entry ? entry.detail as { kind?: number } : undefined;
          if (detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
            majorObserved = true;
            highAfterCollection = heapFraction() > 0.5;
          }
        }
      })
    : undefined;
  observer?.observe({ entryTypes: ["gc"] });
  return {
    dispose: () => observer?.disconnect(),
    continuationBudgetMs: info.continuationBudgetMs,
    begin(direction) {
      info.phase = direction;
      majorObserved = false;
      highAfterCollection = false;
      // Merging the time graph and indexing its endpoints needs more
      // headroom than a static merge, even if GC notifications are delayed.
      const ceiling = direction === "timing" ? 0.6 : 2 / 3;
      return {
        limit: direction === "timing"
          ? info.maxContinuations
          : info.maxStaticContinuations ?? info.maxContinuations,
        update(queried, remaining) {
          info.progress[direction] = { queried, remaining };
          if (queried % 16 !== 0) return;
          const used = heapFraction();
          if (used <= 0.5) highAfterCollection = false;
          else if (!observer || highAfterCollection || used > ceiling ||
            (direction === "timing" && !majorObserved))
            return "memoryBudget";
        },
      };
    },
    finish(direction, part) {
      const { continuation, graphSnapshot } = part as {
        continuation?: Progress;
        graphSnapshot?: { sections: Record<string, number> };
      };
      if (continuation) {
        info.progress[direction] = {
          ...continuation,
          queryFailures: graphSnapshot?.sections.queryFailures ?? 0,
        };
      }
      info.phase = "report";
    },
    exporting() {
      info.phase = "export";
    },
  };
}

export function createTraceJobs(track: TrackTask, lifetime: AbortSignal) {
  const jobs = new Map<string, Job>();

  function start(
    args: Record<string, unknown>,
    run: (signal: AbortSignal, progress: TraceJobProgress) => Promise<unknown>,
  ) {
    lifetime.throwIfAborted();
    if (args.followContinuations !== undefined || args.followAllContinuations === false)
      throw Error("Background tracing follows the frontier automatically. Use maxContinuations to limit each direction.");
    const limit = Number(args.maxContinuations ?? 16384);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000)
      throw Error("maxContinuations must be an integer from 1 to 100000.");
    const staticLimit = args.maxStaticContinuations;
    if (staticLimit !== undefined && (typeof staticLimit !== "number" ||
        !Number.isInteger(staticLimit) || staticLimit < 0 || staticLimit > limit))
      throw Error(`maxStaticContinuations must be an integer from 0 to maxContinuations (${limit}).`);
    const budget = args.continuationBudgetMs ?? 3_600_000;
    if (typeof budget !== "number" || !Number.isInteger(budget) || budget < 1 || budget > maxTraceJobBudgetMs)
      throw Error(`continuationBudgetMs must be an integer from 1 to ${maxTraceJobBudgetMs}.`);
    for (const { info } of jobs.values())
      if (info.status === "running" || info.status === "cancelling")
        throw Error(`A trace is already running. Check wave_trace_job with jobId ${info.jobId}.`);
    while (jobs.size >= 4) jobs.delete(jobs.keys().next().value!);
    const info: TraceJobStatus = {
      jobId: process.pid + "." + randomUUID(),
      signal: String(args.signal),
      status: "running",
      phase: "preparing",
      elapsedMs: 0,
      continuationBudgetMs: budget,
      maxContinuations: limit,
      ...(typeof staticLimit === "number" && { maxStaticContinuations: staticLimit }),
      progress: {},
    };
    const job: Job = { info, controller: new AbortController(), started: performance.now() };
    jobs.set(info.jobId, job);
    // A foreground stdio client disconnects as soon as it receives the ID.
    // Only explicit cancellation or host disposal owns this longer operation.
    const signal = AbortSignal.any([job.controller.signal, lifetime]);
    const filename = typeof args.waveform === "string" ? args.waveform : undefined;
    const execute = async () => {
      const progress = monitor(info);
      try {
        const task = args.vcsWatch && args.mode === "static" ? "生成 VCS 采样清单" : "追踪全部可达分支";
        job.result = await track(
          `${task} · ${info.signal}`,
          filename,
          () => run(signal, progress),
          true,
        );
        const { complete, coverageComplete, reportFiles } = job.result as Pick<
          TraceJobStatus, "complete" | "coverageComplete" | "reportFiles"
        >;
        Object.assign(info, { status: "completed", complete, coverageComplete, reportFiles });
      } catch (error) {
        info.status = signal.aborted ? "cancelled" : "failed";
        if (!signal.aborted) info.error = error instanceof Error ? error.message : String(error);
      } finally {
        progress.dispose();
        info.elapsedMs = Math.round(performance.now() - job.started);
      }
    };
    void execute();
    return { ...info, progress: { ...info.progress } };
  }

  function query(args: Record<string, unknown>) {
    const job = jobs.get(String(args.jobId));
    if (!job) throw Error("This trace job is unavailable in the current host.");
    const { info } = job;
    if (args.action === "cancel" && info.status === "running") {
      info.status = "cancelling";
      job.controller.abort();
    }
    if (info.status === "running" || info.status === "cancelling")
      info.elapsedMs = Math.round(performance.now() - job.started);
    return {
      ...info,
      progress: { ...info.progress },
      ...(args.action === "result" && info.status === "completed" && { result: job.result }),
    };
  }

  return { start, query };
}
