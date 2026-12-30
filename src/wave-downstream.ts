// SPDX-License-Identifier: MPL-2.0

import {
  staticTraceCoverage,
  traceSignalPath,
  type VideTrace,
} from "./rtl-trace";
import { findExactSignal } from "./signal-lookup";
import type { CompareSource } from "./wave-compare";
import {
  digitalValue,
  findComparisonSignal,
  readSignalEvents,
} from "./wave-compare";
import { unavailableTextSample } from "./shared/live-wave";

type Dependency = {
  from: number;
  to: number;
  role: VideTrace["assignments"][number]["inputs"][number]["kind"];
  assignment: number;
  location: VideTrace["assignments"][number]["location"];
};
type Change = { tick: string; previous: string; value: string };
type Sample =
  | { status: "observed"; change: Change }
  | {
      status:
        | "unchanged"
        | "missingSignal"
        | "unsupportedSignal"
        | "missingPriorSample"
        | "eventBudget"
        | "readError";
      issue?: string;
    };
type MissingSample = Exclude<Sample, { status: "observed" }>;
type Propagated =
  | {
      status: "observed";
      from: string;
      after: string;
      change: Change;
      sameTick?: true;
    }
  | { status: "noObservedPath" };

type DownstreamOptions = {
  maxDepth: number;
  limit: number;
  path: (signal: VideTrace["signals"][number]) => string;
  operation: AbortSignal;
  timing?: {
    source: CompareSource;
    tick: bigint;
    end: bigint;
    maxEvents: number;
    recordedOnly?: boolean;
  };
};

function dependencies(trace: VideTrace) {
  const outgoing = new Map<number, Dependency[]>();
  for (const [assignment, relation] of trace.assignments.entries()) {
    const seen = new Set<string>();
    for (const input of relation.inputs) {
      for (const target of relation.targets) {
        const key = `${input.signal}:${input.kind}:${target}`;
        if (seen.has(key) || input.signal === target) continue;
        seen.add(key);
        const edges = outgoing.get(input.signal) ?? [];
        edges.push({
          from: input.signal,
          to: target,
          role: input.kind,
          assignment,
          location: relation.location,
        });
        outgoing.set(input.signal, edges);
      }
    }
  }
  return outgoing;
}

export function createDownstreamSampler(
  {
    source,
    tick,
    end,
    maxEvents,
    recordedOnly,
  }: NonNullable<DownstreamOptions["timing"]>,
  operation: AbortSignal,
) {
  type History = {
    iterator: ReturnType<typeof readSignalEvents>;
    value: (raw: string) => string | undefined;
    previous?: string;
    changes: Change[];
    firstTick?: bigint;
    status?: MissingSample["status"];
    issue?: string;
    missingValue?: boolean;
  };
  const histories = new Map<string, History | MissingSample>();
  const start = tick > BigInt(source.meta.start) ? tick - 1n : tick;
  let scannedEvents = 0;
  async function firstChange(
    path: string,
    after: bigint,
    includeSameTick = false,
  ): Promise<Sample> {
    operation.throwIfAborted();
    let history = histories.get(path);
    if (!history) {
      try {
        // A reconstructed array has no event stream of its own. The public
        // signal_downstream contract only reports directly recorded names.
        const signal = recordedOnly
          ? await findExactSignal(source.backend, path)
          : await findComparisonSignal(source.backend, path);
        operation.throwIfAborted();
        if (!signal) {
          histories.set(path, { status: "missingSignal" });
          return { status: "missingSignal" };
        }
        history = signal.supported
          ? {
              iterator: readSignalEvents(
                source,
                signal,
                start,
                end,
                operation,
                false,
                256,
              ),
              value:
                signal.real || signal.text
                  ? (raw) => (raw === unavailableTextSample ? undefined : raw)
                  : (raw) => digitalValue(raw, signal),
              changes: [],
            }
          : { status: "unsupportedSignal" };
      } catch (error) {
        operation.throwIfAborted();
        const issue = String(error);
        history = issue.includes("Dumped signal not found:")
          ? { status: "missingSignal" }
          : { status: "readError", issue };
      }
      histories.set(path, history);
    }
    if (!("iterator" in history)) return history;
    const isAfter = ({ tick }: Change) =>
      includeSameTick ? BigInt(tick) >= after : BigInt(tick) > after;
    let lo = 0,
      hi = history.changes.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (isAfter(history.changes[mid])) hi = mid;
      else lo = mid + 1;
    }
    while (
      !history.changes[lo] &&
      !history.status &&
      scannedEvents < maxEvents
    ) {
      try {
        const next = await history.iterator.next();
        if (next.done) {
          history.status = "unchanged";
          break;
        }
        scannedEvents++;
        const [at, raw] = next.value;
        const value = history.value(raw);
        const previous = history.previous;
        history.previous = value;
        if (value === undefined) history.missingValue = true;
        else history.firstTick ??= at;
        if (
          value !== undefined &&
          (recordedOnly || (previous !== undefined && previous !== value))
        ) {
          const change = { tick: String(at), previous: previous ?? "", value };
          history.changes.push(change);
          if (!isAfter(change)) lo++;
        }
      } catch (error) {
        operation.throwIfAborted();
        history.status = "readError";
        history.issue = String(error);
      }
    }
    const change = history.changes[lo];
    if (change) return { status: "observed", change };
    const status = history.status ?? "eventBudget";
    return {
      status:
        status === "unchanged" &&
        (history.missingValue ||
          history.firstTick === undefined ||
          history.firstTick > after)
          ? "missingPriorSample"
          : status,
      issue: history.issue,
    };
  }
  return {
    firstChange,
    scannedEvents: () => scannedEvents,
    close: () =>
      Promise.allSettled(
        [...histories.values()].flatMap((history) =>
          "iterator" in history ? [history.iterator.return(undefined)] : [],
        ),
      ),
  };
}

export async function traceDownstream(
  trace: VideTrace & {
    staticCoverage?: ReturnType<typeof staticTraceCoverage>;
  },
  { maxDepth, limit, path, operation, timing }: DownstreamOptions,
) {
  const declarations = new Map(
    trace.signals.map((signal) => [signal.id, signal]),
  );
  const pathOf = (id: number) => {
    const declaration = declarations.get(id);
    return declaration ? path(declaration) : `Signal ${id}`;
  };
  const outgoing = dependencies(trace);
  const depths = new Map([[trace.root, 0]]);
  const pending = [trace.root];
  const incoming = new Map<number, Dependency[]>();
  let limited = false;
  for (const from of pending) {
    operation.throwIfAborted();
    const depth = depths.get(from);
    if (depth >= maxDepth) continue;
    for (const edge of outgoing.get(from) ?? []) {
      if (edge.to === trace.root) continue;
      if (!depths.has(edge.to)) {
        if (pending.length > limit) {
          limited = true;
          continue;
        }
        depths.set(edge.to, depth + 1);
        pending.push(edge.to);
      }
      const links = incoming.get(edge.to) ?? [];
      links.push(edge);
      incoming.set(edge.to, links);
    }
  }

  const coverage = trace.staticCoverage ?? staticTraceCoverage(trace);
  const structuralGaps = coverage.stops.filter(
    (stop) =>
      stop.reason !== "depth" || (depths.get(stop.signal) ?? 0) < maxDepth,
  );
  const diagnostics = [
    ...(limited ? ["resultLimit"] : []),
    ...(structuralGaps.length ||
    coverage.unresolvedAssignments.length ||
    coverage.compilationGaps.length ||
    coverage.incompleteCompilation
      ? ["staticCoverage"]
      : []),
  ];
  const sampler = timing && createDownstreamSampler(timing, operation);
  const arrivals = new Map<
    number,
    Extract<Propagated, { status: "observed" }>
  >();
  const firstChanges = new Map<number, Sample>();
  try {
    if (timing && sampler) {
      // A row can have several parents. Keep the earliest observation found
      // within the hop budget, even when that path is not the shortest one.
      let frontier = new Map([[trace.root, timing.tick]]);
      for (let depth = 0; depth < maxDepth && frontier.size; depth++) {
        const next = new Map<number, bigint>();
        for (const [from, after] of frontier) {
          const targets = new Set(outgoing.get(from)?.map((edge) => edge.to));
          for (const to of targets) {
            if (to === trace.root || !depths.has(to)) continue;
            const sample = await sampler.firstChange(
              pathOf(to),
              after,
              depth !== 0,
            );
            if (sample.status !== "observed") {
              if (
                sample.status !== "unchanged" &&
                !diagnostics.includes(sample.status)
              )
                diagnostics.push(sample.status);
              continue;
            }
            const tick = BigInt(sample.change.tick);
            const prior = arrivals.get(to);
            if (prior && BigInt(prior.change.tick) <= tick) continue;
            arrivals.set(to, {
              status: "observed",
              from: pathOf(from),
              after: String(after),
              change: sample.change,
              ...(tick === after && { sameTick: true }),
            });
            next.set(to, tick);
          }
        }
        frontier = next;
      }
      for (const id of pending.slice(1)) {
        const sample = await sampler.firstChange(pathOf(id), timing.tick);
        firstChanges.set(id, sample);
        if (
          sample.status !== "observed" &&
          sample.status !== "unchanged" &&
          !diagnostics.includes(sample.status)
        )
          diagnostics.push(sample.status);
      }
    }
  } finally {
    await sampler?.close();
  }

  const downstream = pending.slice(1).map((id) => {
    const declaration = declarations.get(id);
    const sample = firstChanges.get(id);
    return {
      path: pathOf(id),
      rtlPath: declaration && traceSignalPath(declaration),
      depth: depths.get(id),
      via: incoming.get(id)?.map(({ from, role, assignment, location }) => ({
        path: pathOf(from),
        role,
        assignment,
        location,
      })),
      ...(sample && {
        firstChangeAfter: sample.status === "observed" ? sample.change : null,
        waveformStatus: sample.status,
        issue: "issue" in sample ? sample.issue : undefined,
        propagated:
          arrivals.get(id) ??
          ({ status: "noObservedPath" } satisfies Propagated),
      }),
    };
  });
  return {
    signal: pathOf(trace.root),
    maxDepth,
    downstream,
    ...(timing && {
      after: String(timing.tick),
      end: String(timing.end),
      timescale: timing.source.meta.scale,
      scannedEvents: sampler?.scannedEvents(),
      timingModel: "correlation",
      sampling: "settled",
      note: "Reachability is structural. Observed changes are correlated in time. Ordering within one tick is unavailable.",
    }),
    diagnostics,
    complete: diagnostics.length === 0,
  };
}
