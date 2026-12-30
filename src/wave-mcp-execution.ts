// SPDX-License-Identifier: MPL-2.0

import { McpFailure } from "./wave-mcp-request";

function setting(name: string, fallback: number, seconds = false) {
  const text = process.env[`WAVE_MCP_${name}`]?.trim();
  if (!text) return fallback;
  const value = Number(text);
  if (
    !Number.isFinite(value) ||
    value < 0 ||
    (!value && name !== "SESSION_TTL")
  )
    return fallback;
  if (!seconds && !Number.isSafeInteger(value)) return fallback;
  return value;
}

function limits() {
  const workers = setting("WORKERS", 4);
  return {
    workers,
    per_owner_running: Math.min(workers, setting("PER_OWNER_RUNNING", 2)),
    per_owner_sessions: setting("PER_OWNER_SESSIONS", 16),
    queue_capacity: setting("QUEUE_CAPACITY", 32),
    queue_wait_timeout: setting("QUEUE_TIMEOUT", 30, true),
    idle_session_ttl_s: setting("SESSION_TTL", 1800, true),
  };
}

interface Ticket {
  grant(): void;
  refuse(reason: unknown): void;
}

// Each Workbench server owns its own sessions. Reserve the slot before
// waking a waiter so a newly arriving request cannot bypass the FIFO.
export class McpExecution {
  readonly limits = limits();
  private readonly queue = new Set<Ticket>();
  private readonly active = new Set<Promise<unknown>>();
  private readonly shutdown = new AbortController();
  private closing = false;
  private admitted = 0;
  private completed = 0;
  private running = 0;
  private busy = 0;
  private timeouts = 0;
  private waitMs = 0;
  private runMs = 0;

  stats() {
    const average = (ms: number, count: number) =>
      count ? Number((ms / count / 1000).toFixed(4)) : 0;
    return {
      limits: this.limits,
      running: this.running,
      waiting: this.queue.size,
      admitted: this.admitted,
      busy_refusals: this.busy,
      queue_timeouts: this.timeouts,
      avg_wait_s: average(this.waitMs, this.admitted),
      avg_run_s: average(this.runMs, this.completed),
    };
  }

  private wait(operation: AbortSignal) {
    if (this.queue.size >= this.limits.queue_capacity) {
      this.busy++;
      throw new McpFailure("server_busy", "Waveform query queue is full.", {
        waiting: this.queue.size,
        workers: this.limits.workers,
        hint: "Retry shortly or reduce concurrent calls.",
      });
    }
    return new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const cleanup = () => {
        operation.removeEventListener("abort", cancelled);
        clearTimeout(timer);
        this.queue.delete(ticket);
      };
      const ticket = {
        grant: () => {
          cleanup();
          resolve();
        },
        refuse: (reason: unknown) => {
          cleanup();
          reject(reason);
        },
      };
      const cancelled = () => ticket.refuse(operation.reason);
      const timer = setTimeout(
        () => {
          this.timeouts++;
          ticket.refuse(
            new McpFailure(
              "queue_timeout",
              "Timed out waiting for a waveform query slot.",
              {
                waited_s: Number(
                  ((performance.now() - start) / 1000).toFixed(2),
                ),
                hint: "Retry later or reduce concurrent calls.",
              },
            ),
          );
        },
        Math.min(2147483647, this.limits.queue_wait_timeout * 1000),
      );
      operation.addEventListener("abort", cancelled, { once: true });
      this.queue.add(ticket);
    });
  }

  private async execute<T>(
    operation: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
  ) {
    operation.throwIfAborted();
    if (this.closing)
      throw new McpFailure(
        "server_shutting_down",
        "Waveform server is closing.",
      );
    const start = performance.now();
    if (this.running >= this.limits.per_owner_running)
      await this.wait(operation);
    else this.running++;
    const entered = performance.now();
    this.waitMs += entered - start;
    this.admitted++;
    try {
      operation.throwIfAborted();
      return await work(AbortSignal.any([operation, this.shutdown.signal]));
    } finally {
      this.completed++;
      this.runMs += performance.now() - entered;
      const next = this.queue.values().next().value;
      if (next) next.grant();
      else this.running--;
    }
  }

  async run<T>(
    operation: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
  ) {
    const task = this.execute(operation, work);
    this.active.add(task);
    try {
      return await task;
    } finally {
      this.active.delete(task);
    }
  }

  async dispose() {
    this.closing = true;
    for (const ticket of this.queue)
      ticket.refuse(
        new McpFailure("server_shutting_down", "Waveform server is closing."),
      );
    const grace = setting("SHUTDOWN_GRACE", 30, true);
    const timer = setTimeout(
      () => this.shutdown.abort(),
      Math.min(2147483647, grace * 1000),
    );
    try {
      await Promise.allSettled(this.active);
    } finally {
      clearTimeout(timer);
    }
  }
}
