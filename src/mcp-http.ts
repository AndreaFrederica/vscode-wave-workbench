// SPDX-License-Identifier: MPL-2.0

import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  dispatchMcp,
  supportedVersions,
  type McpRequest,
  type McpService,
} from "./mcp-stdio";

const loopback = new Set(["127.0.0.1", "::1", "localhost"]);
const maxRequestBytes = 8 * 1024 * 1024;

// Transport IDs isolate request IDs and cancellation across clients. Wave
// sessions belong to the OS account running this server and outlive a POST.
interface Client {
  requests: Map<string | number, AbortController>;
  used: number;
}

export function httpOptions(host: string, port: string) {
  const raw = process.env.WAVE_MCP_TOKEN;
  const token = raw?.trim();
  if (raw && (!token || raw !== token || token.length < 16 || /\s/.test(token)))
    throw Error(
      "WAVE_MCP_TOKEN must contain at least 16 characters without whitespace.",
    );
  if (!loopback.has(host) && !token)
    throw Error(
      "Set WAVE_MCP_TOKEN before binding HTTP to a non-loopback address.",
    );
  if (!/^\d+$/.test(port) || Number(port) > 65535)
    throw Error("Expected an HTTP port from 0 to 65535.");
  return { host, port: Number(port), token: token && Buffer.from(token) };
}

function authorized(request: IncomingMessage, token?: Buffer) {
  if (!token) return true;
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? "");
  if (!match) return false;
  const actual = Buffer.from(match[1]);
  return actual.length === token.length && timingSafeEqual(actual, token);
}

function validOrigin(request: IncomingMessage, host: string) {
  const { origin, host: authority } = request.headers;
  if (!authority) return false;
  try {
    const target = new URL("http://" + authority);
    if (
      loopback.has(host) &&
      !loopback.has(target.hostname.replace(/^\[|\]$/g, ""))
    )
      return false;
    if (origin === undefined) return true;
    const source = new URL(origin);
    return (
      ["https:", "http:"].includes(source.protocol) &&
      source.host === target.host
    );
  } catch {
    return false;
  }
}

function reply(response: ServerResponse, status: number, body?: unknown) {
  if (response.destroyed || response.writableEnded) return;
  response.statusCode = status;
  if (body === undefined) return response.end();
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

function closeClient(client: Client) {
  for (const controller of client.requests.values()) controller.abort();
}

/** Streamable HTTP with one JSON response per request, and no server push. */
export async function serveMcpHttp(
  service: McpService,
  options: ReturnType<typeof httpOptions>,
) {
  const clients = new Map<string, Client>();
  const running = new Set<Promise<unknown>>();
  const server = createServer((request, response) => {
    const task = handle(request, response).catch(() =>
      reply(response, 500, { error: "MCP request failed." }),
    );
    running.add(task);
    void task.finally(() => running.delete(task));
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    if (!authorized(req, options.token)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      return reply(res, 401, {
        error: "Provide WAVE_MCP_TOKEN as the HTTP Bearer token.",
      });
    }
    if (!validOrigin(req, options.host)) return reply(res, 403);
    if (req.url?.split("?")[0] !== "/mcp") return reply(res, 404);
    const sessionId = req.headers["mcp-session-id"];
    if (typeof sessionId === "object") return reply(res, 400);
    let client = clients.get(sessionId);
    if (sessionId !== undefined && !client) return reply(res, 404);
    if (req.method === "DELETE" && client) {
      clients.delete(sessionId);
      closeClient(client);
      return reply(res, 204);
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, DELETE");
      return reply(res, 405);
    }
    if (
      req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
      "application/json"
    )
      return reply(res, 415);
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > maxRequestBytes) {
        req.resume();
        return reply(res, 413);
      }
      chunks.push(chunk);
    }
    let request: McpRequest;
    try {
      request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reply(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid JSON" },
      });
    }
    if (
      !request ||
      typeof request.method !== "string" ||
      request.jsonrpc !== "2.0" ||
      (request.id !== undefined &&
        typeof request.id !== "string" &&
        !Number.isFinite(request.id))
    )
      return reply(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid request" },
      });
    const version = req.headers["mcp-protocol-version"];
    if (request.method === "initialize") {
      if (client || request.id == null) return reply(res, 400);
      const now = Date.now();
      for (const [key, entry] of clients)
        if (!entry.requests.size && now - entry.used > 3600000)
          clients.delete(key);
      if (clients.size >= 256) return reply(res, 503);
      const key = randomUUID();
      client = { requests: new Map(), used: now };
      clients.set(key, client);
      res.setHeader("Mcp-Session-Id", key);
    } else {
      if (!client || clients.get(sessionId) !== client) return reply(res, 400);
      if (
        version !== undefined &&
        (typeof version !== "string" || !supportedVersions.includes(version))
      )
        return reply(res, 400);
    }
    client.used = Date.now();
    if (request.id === undefined) {
      if (request.method === "notifications/cancelled")
        client.requests.get(request.params?.requestId)?.abort();
      return reply(res, 202);
    }
    if (client.requests.has(request.id)) return reply(res, 400);
    const controller = new AbortController();
    client.requests.set(request.id, controller);
    res.once("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const result = await dispatchMcp(service, request, controller.signal);
      return reply(res, 200, result);
    } finally {
      client.requests.delete(request.id);
      client.used = Date.now();
    }
  }

  server.listen(options.port, options.host);
  await once(server, "listening");
  const address = server.address();
  if (address && typeof address !== "string") {
    const host =
      address.family === "IPv6" ? `[${address.address}]` : address.address;
    console.error(
      `Wave Workbench MCP listening on http://${host}:${address.port}/mcp`,
    );
  }
  const stop = () => {
    server.close();
    server.closeAllConnections();
    for (const client of clients.values()) closeClient(client);
    clients.clear();
  };
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  for (const signal of signals) process.once(signal, stop);
  try {
    await once(server, "close");
  } finally {
    for (const signal of signals) process.off(signal, stop);
    await Promise.allSettled(running);
  }
}
