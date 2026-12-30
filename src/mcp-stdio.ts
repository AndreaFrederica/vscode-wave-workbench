// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { version as extensionVersion } from "../package.json";
import { checkMcpParameterNames, unknownTool } from "./wave-mcp-migration";

type Arguments = Record<string, unknown>;

export const clipProperties = {
  waveform: {
    type: "string",
    description:
      "Absolute path of an open waveform. Defaults to the active view.",
  },
  signals: {
    type: "array",
    items: { type: "string" },
    minItems: 1,
    maxItems: 64,
    description:
      "Full signal paths. Defaults to selected signal rows, or displayed rows if none are selected.",
  },
  range: {
    type: "string",
    enum: ["view", "cursors", "explicit"],
    description:
      "Visible time window, A/B cursor interval, or explicit tick bounds.",
  },
  start: {
    type: "string",
    description:
      "Start tick, as an integer string. Together with end, defaults to explicit range.",
  },
  end: { type: "string", description: "End tick, as an integer string." },
  eventMode: {
    type: "string",
    enum: ["stable", "ordered"],
    description: "Keep the final value at each tick, or preserve recorded same-tick changes. Ordered VCD uses cross-signal sequence numbers when available.",
  },
  limit: {
    type: "integer",
    minimum: 1,
    maximum: 5000,
    description:
      "Maximum events per signal before the total clip budget is applied.",
  },
};
export type InputProperty = {
  type?: string;
  default?: string | number | boolean | null;
  anyOf?: InputProperty[];
  minLength?: number;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: InputProperty;
  properties?: Record<string, InputProperty>;
  required?: string[];
  description?: string;
};

function validArgument(value: unknown, property: InputProperty): boolean {
  if (property.anyOf)
    return property.anyOf.some((variant) => validArgument(value, variant));
  if (property.type === "null") return value === null;
  if (property.type === "boolean") return typeof value === "boolean";
  if (property.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const properties = property.properties;
    return (
      (!property.required ||
        property.required.every((key) => Object.hasOwn(value, key))) &&
      (!properties ||
        Object.entries(value).every(
          ([key, item]) =>
            Object.hasOwn(properties, key) &&
            validArgument(item, properties[key]),
        ))
    );
  }
  if (property.type === "string")
    return (
      typeof value === "string" &&
      value.length >= (property.minLength ?? 1) &&
      (!property.enum || property.enum.includes(value))
    );
  if (property.type === "integer" || property.type === "number")
    return (
      typeof value === "number" &&
      (property.type === "integer" ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
      value >= (property.minimum ?? -Infinity) &&
      value <= (property.maximum ?? Infinity)
    );
  return (
    property.type === "array" &&
    Array.isArray(value) &&
    value.length >= (property.minItems ?? 0) &&
    value.length <= (property.maxItems ?? Infinity) &&
    value.every((item) => property.items && validArgument(item, property.items))
  );
}

export function tool(
  name: string,
  description: string,
  properties: Record<string, InputProperty>,
  required: string[],
) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
  };
}

export class McpArgumentError extends Error {
  constructor(readonly parameter: string) {
    super(`Invalid argument: ${parameter}`);
  }
  reply() {
    const predicate = ["predicate", "start_cond", "end_cond"].includes(this.parameter);
    return {
      status: "error", error_type: "invalid_argument", parameter: this.parameter, error: this.message,
      hint: predicate
        ? 'Use a predicate object such as {"k":"sig","name":"top.valid"}.'
        : "Check the argument name, type and limits with tools/list.",
    };
  }
}

/** Tool owns nested validation and reports parameter-specific examples. */
export const validateInHandler = Symbol("validateInHandler");
/** Independent reads can share a turn between two state changes on stdio. */
export const parallelQuery = Symbol("parallelQuery");

export function validateCall(
  definitions: readonly ReturnType<typeof tool>[],
  name: string,
  args: Arguments,
) {
  const definition = definitions.find((entry) => entry.name === name);
  if (!definition) throw unknownTool(name);
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw Error("Invalid Wave Workbench tool call");
  const { required, properties } = definition.inputSchema;
  if (!name.startsWith("wave_")) checkMcpParameterNames(name, args, properties);
  if (validateInHandler in definition) return;
  const invalid = required.find((key) => !Object.hasOwn(args, key)) ??
    Object.keys(args).find((key) => !Object.hasOwn(properties, key) || !validArgument(args[key], properties[key]));
  if (invalid !== undefined) {
    if (!name.startsWith("wave_")) throw new McpArgumentError(invalid);
    throw Error("Invalid Wave Workbench tool arguments");
  }
}

export function socketDirectory(workspace: string) {
  const id = createHash("sha256")
    .update(fs.realpathSync(workspace))
    .digest("hex")
    .slice(0, 20);
  const uid = process.getuid?.();
  const name =
    uid === undefined ? "wave-workbench-" + id : `wave-workbench-${uid}-${id}`;
  let directory = path.join(os.tmpdir(), name);
  if (
    process.platform !== "win32" &&
    Buffer.byteLength(path.join(directory, "00000000000.sock")) > 100
  )
    directory = path.join("/tmp", name);
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = fs.lstatSync(directory);
  if (
    !info.isDirectory() ||
    (uid !== undefined && (info.uid !== uid || info.mode & 0o077))
  )
    throw Error(
      "Wave Workbench socket directory must be private and owned by the current user",
    );
  return directory;
}

export interface McpService {
  serverName: string;
  definitions: readonly ReturnType<typeof tool>[];
  call: (
    name: string,
    args: Arguments,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

export const supportedVersions = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

export interface McpRequest {
  jsonrpc: string;
  id: string | number;
  method: string;
  params?: {
    name?: string;
    arguments?: Arguments;
    protocolVersion?: string;
    requestId?: string | number;
  };
}

/** Common wire replies for stdio and Streamable HTTP. */
export async function dispatchMcp(
  service: McpService,
  request: McpRequest,
  signal: AbortSignal,
) {
  const response: Arguments = { jsonrpc: "2.0", id: request.id };
  if (request.method === "initialize") {
    const version = request.params?.protocolVersion;
    response.result = {
      protocolVersion: supportedVersions.includes(version)
        ? version
        : supportedVersions[0],
      capabilities: { tools: {} },
      serverInfo: { name: service.serverName, version: extensionVersion },
    };
  } else if (request.method === "ping") response.result = {};
  else if (request.method === "tools/list")
    response.result = { tools: service.definitions };
  else if (request.method === "tools/call") {
    const name = request.params?.name;
    const args = request.params?.arguments ?? {};
    try {
      validateCall(service.definitions, name, args);
      const result = await service.call(name, args, signal);
      if (
        name === "wave_export" &&
        result &&
        typeof result === "object" &&
        "imagePng" in result &&
        typeof result.imagePng === "string"
      ) {
        const { imagePng, ...metadata } = result;
        response.result = {
          content: [
            { type: "text", text: JSON.stringify(metadata) },
            { type: "image", mimeType: "image/png", data: imagePng },
          ],
        };
      } else {
        response.result = {
          content: [{ type: "text", text: JSON.stringify(result) }],
          ...(!name.startsWith("wave_") && result && typeof result === "object" &&
            !Array.isArray(result) && { structuredContent: result }),
        };
      }
    } catch (error) {
      if (error instanceof McpArgumentError) {
        const structuredContent = error.reply();
        response.result = {
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
          structuredContent,
        };
      } else {
        response.result = {
          isError: true,
          content: [{ type: "text", text: String(error) }],
        };
      }
    }
  } else response.error = { code: -32601, message: "Method not found" };
  return response;
}

export async function serveMcpStdio(
  serverName: string,
  definitions: McpService["definitions"],
  call: McpService["call"],
) {
  const service = { serverName, definitions, call };
  const pending = new Map<string | number, AbortController>();
  const concurrent = new Set(
    definitions.filter((entry) => parallelQuery in entry).map((entry) => entry.name),
  );
  const reads = new Set<Promise<void>>();
  let tools = Promise.resolve();
  for await (const line of readline.createInterface({ input: process.stdin })) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Invalid JSON" },
        }) + "\n",
      );
      continue;
    }
    if (!request || typeof request !== "object") continue;
    if (
      request.method === "notifications/cancelled" &&
      !Object.hasOwn(request, "id")
    ) {
      pending.get(request.params?.requestId)?.abort();
      continue;
    }
    if (!Object.hasOwn(request, "id")) continue;
    if (request.method === "tools/call") {
      const id = request.id as string | number;
      if (pending.has(id)) continue;
      const operation = new AbortController();
      pending.set(id, operation);
      const run = async () => {
        try {
          if (operation.signal.aborted) return;
          const response = await dispatchMcp(service, request, operation.signal);
          if (!operation.signal.aborted)
            process.stdout.write(JSON.stringify(response) + "\n");
        } finally {
          pending.delete(id);
        }
      };
      if (concurrent.has(request.params?.name)) {
        const task = tools.then(run);
        reads.add(task);
        const done = () => reads.delete(task);
        void task.then(done, done);
      } else {
        // A close, a defaults revision or a Tcl command sees every previous
        // query completed. Later reads wait for this mutation to finish.
        tools = reads.size ? Promise.all([tools, ...reads]).then(run) : tools.then(run);
        reads.clear();
      }
      continue;
    }
    const response = await dispatchMcp(service, request, new AbortController().signal);
    process.stdout.write(JSON.stringify(response) + "\n");
  }
  await Promise.all([tools, ...reads]);
}
