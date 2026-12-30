// SPDX-License-Identifier: MPL-2.0

import type { TraceHost } from "./wave-analysis";
import { createManagedWaveViews, managedViewTools } from "./wave-managed-views";
import { diffMcpWaveforms } from "./wave-mcp-diff";
import { convertWave, userFile, type SessionHost } from "./wave-mcp-manifest";
import { McpFailure } from "./wave-mcp-request";
import { McpExecution } from "./wave-mcp-execution";
import { createMcpSessions } from "./wave-mcp-session";
import type { WaveToolHandler } from "./wave-tools";

export { isWaveMcpTool } from "./wave-mcp-schema";
interface Host extends SessionHost {
  traceHost: TraceHost;
  views: Parameters<typeof createManagedWaveViews>[0];
  runDiff(args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

// One owner per Workbench server. MCP and waveTool share the same session
// revisions, managed views, and driver ids. Private readers never select a tab.
export function createWaveMcp(host: Host) {
  const execution = new McpExecution();
  const sessions = createMcpSessions(host, execution);
  const views = createManagedWaveViews({
    ...host.views,
    open: (file, index, signal) =>
      host.views.open(userFile(host.workspace, file), index, signal),
  });
  const call: WaveToolHandler = async (name, input, operation) => {
    operation.throwIfAborted();
    const args = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value != null),
    );
    try {
      return await execution.run(operation, async (signal) => {
        if (managedViewTools.some((item) => item.name === name))
          return views.call(name, args, signal);
        if (name === "convert_vcd_to_fst" || name === "convert_fsdb_to_fst")
          return convertWave(host, name, args, signal);
        if (name === "diff_waveforms")
          return diffMcpWaveforms(host.workspace, args, signal, host.runDiff);
        return sessions.call(name, args, signal);
      });
    } catch (error) {
      operation.throwIfAborted();
      if (error instanceof McpFailure) return error.reply();
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: "error",
        error_type: "invalid_argument",
        error: message,
      };
    }
  };
  return {
    call,
    async dispose() {
      await execution.dispose();
      await Promise.all([sessions.dispose(), views.dispose()]);
    },
  };
}
