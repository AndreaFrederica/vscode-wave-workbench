// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import { constants, mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { version } from "../package.json";
import { httpOptions, serveMcpHttp } from "./mcp-http";
import { serveMcpStdio, type McpService } from "./mcp-stdio";
import { waveMcpTools } from "./wave-mcp-schema";
import { toolDefinitions } from "./wave-tools";

export function waveServerOptions() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "wave-mcp-only": { type: "boolean" },
      transport: { type: "string" },
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "8000" },
      session: { type: "string" },
      version: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.version || values.help) {
    console.log(`wave-workbench ${version} (wave-mcp 1.1.1)`);
    if (values.help)
      console.log(
        "Usage: node <server.js> [workspace] [--wave-mcp-only] [--session <session.json>]\n" +
          "       [--transport stdio|http] [--host <address>] [--port <number>]",
      );
    return;
  }
  if (positionals.length > 1) throw Error("Expected one workspace directory.");
  if (values.transport && !["stdio", "http"].includes(values.transport))
    throw Error("Expected --transport stdio or --transport http.");
  const http =
    values.transport === "http"
      ? httpOptions(values.host, values.port)
      : undefined;
  // Tool subprocesses have no use for the HTTP listener's credential.
  delete process.env.WAVE_MCP_TOKEN;
  return {
    workspace: resolve(positionals[0] ?? process.cwd()),
    definitions:
      values["wave-mcp-only"] || values.transport
        ? waveMcpTools
        : toolDefinitions,
    session: values.session,
    http,
  };
}

async function openAuditLog(filename: string) {
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  const file = await open(
    filename,
    constants.O_APPEND |
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
    )
      throw Error(
        "WAVE_MCP_AUDIT_LOG requires a private file owned by this user (0600).",
      );
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

function auditFields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function auditCalls(
  file: FileHandle,
  call: McpService["call"],
): McpService["call"] {
  return async (tool, args, signal) => {
    const start = performance.now();
    let result: unknown;
    try {
      result = await call(tool, args, signal);
      return result;
    } finally {
      const fields = auditFields(result);
      const dataset = auditFields(
        auditFields(fields._fp).dataset ?? fields.dataset,
      );
      const failed =
        result === undefined || fields.status === "error" || fields.error_type;
      const entry = {
        ts: new Date().toISOString(),
        request_id: randomBytes(8).toString("hex"),
        tool,
        status: failed ? "error" : "ok",
        error_type: failed ? (fields.error_type ?? "error") : undefined,
        elapsed_s: (performance.now() - start) / 1000,
        dataset: dataset.identity && {
          identity: dataset.identity,
          version: dataset.version,
        },
      };
      await file.appendFile(JSON.stringify(entry) + "\n").catch((error) => {
        console.error("Cannot write Wave MCP audit log", error.code);
      });
    }
  };
}

export async function runMcpTransport(
  serverName: string,
  options: ReturnType<typeof waveServerOptions>,
  handler: McpService["call"],
) {
  const filename = process.env.WAVE_MCP_AUDIT_LOG;
  const audit = filename ? await openAuditLog(filename) : undefined;
  const call = audit ? auditCalls(audit, handler) : handler;
  try {
    if (options.session) {
      const opened = (await call(
        "open_session",
        { session_path: options.session },
        new AbortController().signal,
      )) as { session_id?: string; error?: string };
      if (!opened.session_id)
        throw Error(
          opened.error || "Could not open the requested wave session.",
        );
      console.error(`Opened wave-mcp session ${opened.session_id}`);
    }
    if (options.http)
      await serveMcpHttp(
        { serverName, definitions: options.definitions, call },
        options.http,
      );
    else await serveMcpStdio(serverName, options.definitions, call);
  } finally {
    await audit?.close();
  }
}
