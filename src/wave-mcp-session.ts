// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import * as path from "node:path";
import type { TraceHost } from "./wave-analysis";
import {
  resolveManifest,
  sessionRequest,
  type SessionHost,
} from "./wave-mcp-manifest";
import {
  changeDefaults,
  defaultsInfo,
  invalidArgument,
  McpFailure,
  resolveMcpRequest,
  type McpDefaults,
} from "./wave-mcp-request";
import { createResourcePool, type McpResource } from "./wave-mcp-resource";
import { runMcpQueries, mcpQueryNames } from "./wave-mcp-queries";
import { runMcpTrace } from "./wave-mcp-trace";
import { McpExecution } from "./wave-mcp-execution";

type Args = Record<string, unknown>;
interface Session {
  id: string;
  file: string;
  signature: string;
  created: number;
  used: number;
  inFlight: number;
  defaults: McpDefaults;
  drivers: Map<string, string>;
  resource: McpResource;
  shared: boolean;
}
const hierarchyNames = new Set([
  "find_instances",
  "list_modules",
  "scope_info",
  "list_signals",
  "signal_info",
  "files",
]);
const now = () => Date.now() / 1000;

async function summary(session: Session) {
  const { dataset, summary, trace } = session.resource;
  const caches = await session.resource.cacheStatus();
  return {
    ...summary,
    session_id: session.id,
    resource_id: dataset.version,
    resource_shared: session.shared,
    ...(caches.length && { caches }),
    dataset: { identity: dataset.identity, version: dataset.version },
    query_defaults: defaultsInfo(session.defaults, trace.scale),
  };
}

export function createMcpSessions(
  host: SessionHost & { traceHost: TraceHost },
  execution = new McpExecution(),
) {
  const pool = createResourcePool(host);
  const {
    per_owner_sessions: sessionLimit,
    idle_session_ttl_s: maxIdleSeconds,
  } = execution.limits;
  const sessions = new Map<string, Session>();
  let pending: Promise<unknown> = Promise.resolve();
  let stopped = false;
  let reaped = 0;
  function mutate<T>(work: () => Promise<T>) {
    const promise = pending.then(() => {
      if (stopped)
        throw new McpFailure("unavailable", "The session manager has closed.");
      return work();
    });
    pending = promise.catch(() => {});
    return promise;
  }
  function select(id: unknown): Session {
    if (id !== undefined) {
      const session = sessions.get(String(id));
      if (!session)
        throw new McpFailure("session_not_found", `Unknown session ${id}.`, {
          hint: "Call session_info(list_sessions=true).",
        });
      return session;
    }
    if (!sessions.size)
      throw new McpFailure("no_active_session", "No session is open.", {
        hint: "Call open_session or prepare_session first.",
      });
    if (sessions.size > 1)
      throw new McpFailure(
        "ambiguous_session",
        `${sessions.size} sessions are open. Specify session_id.`,
        { hint: "Call session_info(list_sessions=true)." },
      );
    return sessions.values().next().value!;
  }
  async function close(session: Session) {
    sessions.delete(session.id);
    await pool.release(session.resource);
  }
  async function expire() {
    if (!maxIdleSeconds) return;
    for (const session of sessions.values()) {
      if (session.inFlight || now() - session.used < maxIdleSeconds) continue;
      await close(session);
      reaped++;
    }
  }
  const timer = maxIdleSeconds
    ? setInterval(
        () => {
          if (!stopped) void mutate(expire).catch(() => {});
        },
        Math.max(1000, Math.min(60000, maxIdleSeconds * 250)),
      )
    : undefined;
  timer?.unref();

  function list() {
    const entries = Array.from(sessions.values(), (session) => ({
      session_id: session.id,
      session_path: session.file,
      mode: session.resource.summary.mode,
      resource_id: session.resource.dataset.version,
      created_at: session.created,
      last_used: session.used,
      in_flight: session.inFlight,
      query_defaults: {
        is_set: defaultsInfo(session.defaults).is_set,
        revision: session.defaults.revision,
      },
    }));
    return {
      status: "ok",
      count: entries.length,
      sessions: entries,
      server: {
        ...execution.stats(),
        sessions_open: entries.length,
        sessions_in_flight: entries.reduce(
          (count, entry) => count + entry.in_flight,
          0,
        ),
        sessions_reaped: reaped,
        resources_loaded: pool.size,
      },
    };
  }

  async function open(tool: string, args: Args, operation: AbortSignal) {
    await expire();
    const previous =
      args.session_id === undefined ? undefined : select(args.session_id);
    if (!previous && sessions.size >= sessionLimit)
      throw new McpFailure("resource_limit", "Open session limit reached.", {
        limit: sessionLimit,
        hint: "Use session_info(list_sessions=true), then close_session on an unused session.",
      });
    const request = await sessionRequest(host.workspace, tool, args);
    if (previous && previous.signature !== request.signature)
      throw new McpFailure(
        "session_input_mismatch",
        "This session was opened for different inputs.",
        { hint: "omit session_id for a fresh session." },
      );
    const manifest = await resolveManifest(host, request, args, operation);
    if (
      previous &&
      tool === "open_session" &&
      previous.resource.key !== manifest.resourceKey
    )
      throw new McpFailure(
        "input_changed",
        "The manifest or a referenced file changed.",
        { hint: "omit session_id to open a new session for the new revision." },
      );
    const { resource, shared } = await pool.acquire(manifest, operation);
    try {
      operation.throwIfAborted();
      await manifest.publish();
    } catch (error) {
      await pool.release(resource);
      throw error;
    }
    const session: Session = {
      id: previous?.id ?? randomBytes(8).toString("hex"),
      signature: request.signature,
      created: previous?.created ?? now(),
      used: now(),
      inFlight: 0,
      resource,
      shared: previous?.resource === resource ? previous.shared : shared,
      file: request.filename,
      defaults: previous?.defaults ?? { paths: [], revision: 0 },
      drivers: previous?.resource === resource ? previous.drivers : new Map(),
    };
    sessions.set(session.id, session);
    if (previous) await pool.release(previous.resource);
    return {
      status: request.prepare ? "ready" : "connected",
      ...(await summary(session)),
      ...(manifest.hints.length && { hints: manifest.hints }),
      ...(request.prepare && {
        steps: manifest.steps,
        session_path: path.dirname(request.filename),
      }),
    };
  }

  // Mutations serialize publication and revision updates. Reads keep a separate
  // reference so closing or refreshing a session cannot dispose an active reader.
  async function invoke(tool: string, args: Args, operation: AbortSignal) {
    operation.throwIfAborted();
    if (tool === "session_info" && args.list_sessions) {
      if (args.session_id !== undefined)
        invalidArgument("session_id", "Use list_sessions without session_id.");
      return list();
    }
    if (
      ["open_session", "prepare_session", "open_static_session"].includes(tool)
    )
      return mutate(() => open(tool, args, operation));
    if (
      tool === "close_session" ||
      tool === "query_defaults_set" ||
      tool === "query_defaults_clear"
    ) {
      return mutate(async () => {
        operation.throwIfAborted();
        if (
          tool === "close_session" &&
          args.session_id !== undefined &&
          !sessions.has(String(args.session_id))
        )
          return { status: "no-such-session" };
        const session = select(args.session_id);
        session.used = now();
        if (tool === "close_session") {
          await close(session);
          return { status: "disconnected" };
        }
        return changeDefaults(
          tool,
          args,
          session,
          session.resource.trace.source,
          operation,
        );
      });
    }
    await pending;
    operation.throwIfAborted();
    const session = select(args.session_id);
    session.used = now();
    const { resource, defaults } = session;
    if (tool === "session_info") return summary(session);
    if (tool === "query_defaults_get")
      return {
        status: "ok",
        query_defaults: defaultsInfo(defaults, resource.trace.scale),
      };
    const trace = { ...resource.trace, drivers: session.drivers };
    const request = resolveMcpRequest(
      tool,
      args,
      defaults,
      resource.dataset,
      trace.source?.meta,
    );
    if (request.noWave)
      return request.annotate({
        available: false,
        feature: tool,
        reason: "static-only session (no waveform opened)",
        hint: "Call prepare_session with a waveform and the same RTL sources.",
      });
    resource.refs++;
    session.inFlight++;
    try {
      let result: unknown;
      if (hierarchyNames.has(tool))
        result = await resource.hierarchy.query(tool, request.args, operation);
      else if (mcpQueryNames.has(tool))
        result = await runMcpQueries(
          tool,
          request.args,
          trace,
          operation,
          args,
        );
      else if (!resource.summary.netlist_available)
        result = {
          available: false,
          feature: tool,
          reason: "netlist not built",
          hint: "Supply maps_path or RTL sources to enable driver and trace queries.",
        };
      else result = await runMcpTrace(tool, request.args, trace, operation);
      operation.throwIfAborted();
      return request.annotate(result);
    } finally {
      session.used = now();
      session.inFlight--;
      await pool.release(resource);
    }
  }

  return {
    call: invoke,
    async dispose() {
      stopped = true;
      clearInterval(timer);
      await pending;
      sessions.clear();
      await pool.dispose();
    },
  };
}
