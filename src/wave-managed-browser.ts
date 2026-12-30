// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Backend } from "./backend";
import {
  managedSignalPath,
  type ManagedSignal,
} from "./shared/managed-wave-view";
import type { Metadata, SavedSignal, WaveState } from "./shared/protocol";
import { label, project } from "./shared/signals";
import {
  ManagedViewInputError,
  type ManagedWaveAnnotation,
} from "./wave-managed-protocol";

const address = "127.0.0.1";
const maxRows = 128;
const eventBytes = 1024 * 1024;
const shell = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wave Workbench</title><link rel="stylesheet" href="./viewer.css"><script src="./viewer.js" defer></script></head>
<body><header><div><span>Wave Workbench</span><h1></h1></div><button type="button" id="reset">Follow session</button></header>
<main><p id="status" role="status">Loading waveform…</p><div id="panes"></div>
<details id="notes" open hidden><summary>Annotations <span id="unread" aria-live="polite" hidden></span></summary></details>
</main></body></html>`;
const stylesheet = `
:root{color-scheme:dark;font:15px system-ui,sans-serif;background:#10151b;color:#e4edf5}
*{box-sizing:border-box}body{margin:0}header{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1rem 1.4rem;background:#171f29;border-bottom:1px solid #303d4b}
header span{color:#a9bacc;font-size:.85rem}h1{font-size:1.35rem;margin:.25rem 0 0;overflow-wrap:anywhere}h2{font-size:1.05rem;margin:0 0 .65rem}
button{font:inherit;color:#e4edf5;background:#253747;border:1px solid #476079;border-radius:.4rem;padding:.45rem .7rem;cursor:pointer;white-space:nowrap}button:focus-visible,canvas:focus-visible{outline:2px solid #7fc7fa;outline-offset:2px}
main{padding:0 1.4rem 1.4rem}#status{color:#a9bacc;min-height:1.25rem;font-size:.85rem}#panes{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(36rem,100%),1fr));gap:1rem}
section{min-width:0;background:#171f29;border:1px solid #303d4b;border-radius:.55rem;padding:.85rem}.range{font:.84rem ui-monospace,monospace;color:#b0c4d8;margin:0 0 .6rem}
.tracks{overflow:auto;max-height:70vh;border-radius:.3rem;background:#111923}.tracks canvas{display:block;width:100%;cursor:grab;touch-action:pan-y}.tracks canvas:active{cursor:grabbing}.notice{font-size:.86rem;color:#f0c674;min-height:1rem;margin-bottom:0}
#notes{margin-top:1rem;background:#171f29;border:1px solid #303d4b;border-radius:.55rem;padding:0 .85rem}
summary{cursor:pointer;font-weight:600;font-size:1.05rem;padding:.85rem 0}summary:focus-visible{outline:2px solid #7fc7fa}
#unread{margin-left:.4rem;padding:.15rem .5rem;border-radius:1rem;color:#10151b;background:#8bd1ff;font-size:.8rem}
article{white-space:pre-wrap;padding:.75rem 0;border-top:1px solid #303d4b;overflow-wrap:anywhere}article small{display:block;color:#a9bacc;margin-bottom:.3rem}
article h3{font-size:1.04rem;margin:.35rem 0}article ul{padding-left:1.3rem;margin:.35rem 0}article code{color:#a6d9fe;background:#10151b;padding:.08rem .25rem;border-radius:.18rem}article pre{overflow:auto;background:#10151b;padding:.6rem;margin:.4rem 0}
#panes section:only-child h2{display:none}.evidence{margin-top:.55rem;padding-left:.55rem;border-left:2px solid #567795;color:#b0c4d8;font:.85rem ui-monospace,monospace;white-space:pre-wrap}
@media(max-width:520px){header{padding:.65rem .8rem;gap:.5rem}h1{font-size:1.1rem}main{padding:0 .8rem .8rem}section{padding:.5rem}.range{overflow-wrap:anywhere}}`;

export interface ManagedBrowserPane {
  label: string;
  backend: Backend;
  meta: Metadata;
  state?: WaveState;
  alive: boolean;
}
export interface ManagedBrowserSource {
  title: string;
  revision: number;
  annotations: ManagedWaveAnnotation[];
  panes: ManagedBrowserPane[];
  managedOnly: boolean;
}
export interface ManagedBrowserLink {
  url: string;
  ssh_hint: string;
  renderer: "wave-workbench";
}
export interface BrowserSignal {
  name: string;
  path: string;
  group?: string;
  color?: string;
  format?: SavedSignal["displayRadix"] | ManagedSignal["browserFormat"];
  width: number;
  real?: boolean;
}
export type BrowserEvent = [tick: string, value: string];

interface BrowserContract {
  state(): Record<string, unknown> & { revision: number };
  update(body: Record<string, unknown>, signal: AbortSignal): Promise<number>;
  actual(body: Record<string, unknown>): void;
}
interface Route {
  group: string;
  token: string;
  read: () => ManagedBrowserSource;
  contract: BrowserContract;
  abort: AbortController;
  waiters: Set<() => void>;
  reading: boolean;
  port: number;
  server: Server;
}

function signalRows(
  source: ManagedBrowserSource,
  pane: ManagedBrowserPane,
  group: string,
) {
  const prefix = group + ":";
  return (
    pane.state?.chosen.filter(
      (row) => !source.managedOnly || row.rowId?.startsWith(prefix),
    ) ?? []
  );
}

function browserSignal(row: SavedSignal): BrowserSignal {
  return {
    name: label(row),
    path: managedSignalPath(row),
    group: row.group,
    color: row.highlight,
    format:
      (row as SavedSignal & Pick<ManagedSignal, "browserFormat">)
        .browserFormat ?? row.displayRadix,
    width: row.width ?? 1,
    real: row.real,
  };
}

function wireSnapshot(route: Route, source: ManagedBrowserSource) {
  return {
    title: source.title,
    revision: source.revision,
    annotations: source.annotations,
    panes: source.panes.map((pane, index) => {
      const rows = signalRows(source, pane, route.group);
      const state = pane.state;
      return {
        index,
        label: pane.label,
        available: pane.alive,
        scale: pane.meta.scale,
        axis: pane.meta.axis ?? "time",
        minimum: pane.meta.start,
        maximum: pane.meta.end,
        start: String(state?.start ?? pane.meta.start),
        end: String(state?.end ?? pane.meta.end),
        cursor: state ? String(state.cursorA) : null,
        cursorB: state?.cursorB == null ? null : String(state.cursorB),
        markers:
          state?.markers.map((marker) => ({
            ...marker,
            time: String(marker.time),
          })) ?? [],
        rows: rows.slice(0, maxRows).map(browserSignal),
        totalRows: rows.length,
      };
    }),
  };
}

async function traces(
  route: Route,
  source: ManagedBrowserSource,
  params: URLSearchParams,
  signal: AbortSignal,
) {
  const rawPane = params.get("pane");
  const low = params.get("start");
  const high = params.get("end");
  const allowed = new Set(["pane", "start", "end"]);
  if (
    [...params].length !== allowed.size ||
    [...params.keys()].some((key) => !allowed.has(key)) ||
    !rawPane ||
    !/^[01]$/.test(rawPane) ||
    !low ||
    !high ||
    !/^\d{1,39}$/.test(low) ||
    !/^\d{1,39}$/.test(high)
  )
    return {
      status: 400,
      body: { error: "Specify pane, start and end ticks." },
    };
  const pane = source.panes[Number(rawPane)];
  if (!pane?.alive)
    return { status: 404, body: { error: "Waveform is unavailable." } };
  const start = BigInt(low);
  const end = BigInt(high);
  if (
    start > end ||
    start < BigInt(pane.meta.start) ||
    end > BigInt(pane.meta.end)
  )
    return {
      status: 400,
      body: { error: "Requested window is outside the waveform." },
    };
  const allRows = signalRows(source, pane, route.group);
  const rows = allRows.slice(0, maxRows);
  const widths = new Map<string, number>();
  for (const row of rows)
    widths.set(
      row.id,
      Math.max(widths.get(row.id) ?? 0, row.sourceWidth ?? row.width ?? 1),
    );
  const ids = [...widths.keys()];
  const maxChars = ids.reduce((sum, id) => sum + widths.get(id)! + 56, 0);
  const limit = Math.min(
    2500,
    Math.max(1, Math.floor(eventBytes / Math.max(1, maxChars))),
  );
  const blocks: Record<string, { events: BrowserEvent[]; truncated: boolean }> =
    Object.create(null);
  for (let offset = 0; offset < ids.length; offset += 12) {
    signal.throwIfAborted();
    const part = await pane.backend.request("query", {
      signals: ids.slice(offset, offset + 12),
      start: String(start),
      end: String(end),
      limit,
    });
    Object.assign(blocks, part);
  }
  signal.throwIfAborted();
  return {
    status: 200,
    body: {
      revision: source.revision,
      totalRows: allRows.length,
      traces: rows.map((row) => {
        const block = blocks[row.id];
        const bits = row.bitOffset;
        const events = block?.events ?? [];
        return {
          ...browserSignal(row),
          truncated: block?.truncated ?? false,
          events:
            bits === undefined
              ? events
              : events.map(([tick, value]) => [
                  tick,
                  project(value, {
                    ...row,
                    width: row.width ?? 1,
                    supported: true,
                  }) ?? "x",
                ]),
        };
      }),
    },
  };
}

function response(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  contentType: string,
  extra: Record<string, string> = {},
) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    ...extra,
  });
  res.end(body);
}

function json(res: ServerResponse, status: number, body: unknown) {
  response(
    res,
    status,
    JSON.stringify(body),
    "application/json; charset=utf-8",
  );
}

function waitChange(route: Route, since: number, signal: AbortSignal) {
  if (route.contract.state().revision > since) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const cleanup = () => {
      clearTimeout(timeout);
      route.waiters.delete(check);
      signal.removeEventListener("abort", cleanup);
      resolve();
    };
    const check = () => {
      if (route.contract.state().revision > since) cleanup();
    };
    const timeout = setTimeout(cleanup, 25_000);
    timeout.unref();
    route.waiters.add(check);
    signal.addEventListener("abort", cleanup, { once: true });
    if (signal.aborted) cleanup();
  });
}

const maxPayloadBytes = 512 * 1024;

async function requestBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  if (
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new ManagedViewInputError("arguments", "Use a JSON request body.");
  if (Number(req.headers["content-length"] ?? 0) > maxPayloadBytes)
    throw new ManagedViewInputError(
      "arguments",
      "The JSON request exceeds 512 KiB.",
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxPayloadBytes) {
      req.resume();
      throw new ManagedViewInputError(
        "arguments",
        "The JSON request exceeds 512 KiB.",
      );
    }
    chunks.push(chunk);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new ManagedViewInputError("arguments", "Invalid JSON request body.");
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload))
    throw new ManagedViewInputError(
      "arguments",
      "The JSON request body must be an object.",
    );
  return payload as Record<string, unknown>;
}

async function serve(
  route: Route,
  script: Buffer,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const { port, token, contract } = route;
  const host = req.headers.host ?? "";
  if (![`${address}:${port}`, `localhost:${port}`].includes(host))
    return json(res, 403, {
      error: "Local waveform viewer requires a loopback host.",
    });
  const target = req.url ?? "";
  if (!target.startsWith("/") || target.startsWith("//"))
    return json(res, 404, { error: "This waveform view is unavailable." });
  const question = target.indexOf("?");
  const requestPath = question < 0 ? target : target.slice(0, question);
  const params = new URLSearchParams(
    question < 0 ? undefined : target.slice(question + 1),
  );
  const mount = /^\/view\/([A-Za-z0-9_-]{32})(\/.*)$/.exec(requestPath);
  const cookieName = `ww_view_${port}`;
  const cookie = req.headers.cookie
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  const queryToken = params.get("token");
  if (queryToken !== null) params.delete("token");
  const bearer = req.headers.authorization?.match(
    /^Bearer ([A-Za-z0-9_-]{32})$/i,
  )?.[1];
  const auth = mount?.[1] ?? queryToken ?? bearer ?? cookie;
  if (auth !== token || (queryToken !== null && queryToken !== token))
    return json(res, 404, { error: "This waveform view is unavailable." });
  const path = mount?.[2] ?? requestPath;
  const method = req.method;
  const read = method === "GET" || method === "HEAD";
  if (!read && req.headers.origin && req.headers.origin !== `http://${host}`)
    return json(res, 403, {
      error: "Waveform view changes require the same origin.",
    });
  const client = new AbortController();
  res.once("close", () => client.abort());
  const signal = AbortSignal.any([route.abort.signal, client.signal]);
  try {
    if (read && ["/", "/view.html", "/index.html"].includes(path))
      return response(res, 200, shell, "text/html; charset=utf-8", {
        "Set-Cookie": `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict`,
      });
    if (read && path === "/viewer.js")
      return response(res, 200, script, "text/javascript; charset=utf-8");
    if (read && path === "/viewer.css")
      return response(res, 200, stylesheet, "text/css; charset=utf-8");
    if (read && path === "/state")
      return json(res, 200, wireSnapshot(route, route.read()));
    if (read && path === "/traces") {
      if (route.reading)
        return json(res, 429, { error: "A waveform request is in progress." });
      route.reading = true;
      const revoke = () => res.destroy();
      route.abort.signal.addEventListener("abort", revoke, { once: true });
      try {
        const result = await traces(route, route.read(), params, signal);
        return json(res, result.status, result.body);
      } finally {
        route.abort.signal.removeEventListener("abort", revoke);
        route.reading = false;
      }
    }
    if (read && path === "/api/view-state") {
      const raw = params.get("since");
      if (raw !== null) {
        if (!/^\d{1,16}$/.test(raw) || !Number.isSafeInteger(Number(raw)))
          throw new ManagedViewInputError(
            "since",
            "since must be a nonnegative integer revision.",
          );
        if (method === "GET") await waitChange(route, Number(raw), signal);
      }
      signal.throwIfAborted();
      return json(res, 200, { ...contract.state(), token });
    }
    if (method === "PUT" && path === "/api/view-state") {
      const body = await requestBody(req);
      signal.throwIfAborted();
      return json(res, 200, {
        ok: true,
        revision: await contract.update(body, signal),
      });
    }
    if (method === "POST" && path === "/api/view-state/actual") {
      const body = await requestBody(req);
      signal.throwIfAborted();
      contract.actual(body);
      return json(res, 200, { ok: true });
    }
    if (path.startsWith("/surver/"))
      return json(res, 501, {
        error: "Wave Workbench serves waveforms with its own renderer.",
      });
    if (!read)
      return json(res, 405, {
        error: "This waveform view endpoint does not accept that method.",
      });
    return json(res, 404, {
      error: "This waveform view resource is unavailable.",
    });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof ManagedViewInputError)
      return json(res, 400, { ok: false, ...error.reply() });
    return json(res, 503, {
      error: "The waveform view could not complete the request.",
    });
  }
}

async function bindViewer(server: Server) {
  const raw = process.env.WAVE_MCP_VIEWER_PORT_BASE?.trim();
  const base = raw && /^\+?\d+$/.test(raw) ? Number(raw) : 0;
  const ports =
    base >= 1024 && base <= 65535 - 64
      ? [...Array.from({ length: 64 }, (_, index) => base + index), 0]
      : [0];
  for (const port of ports) {
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => {
          server.removeListener("listening", listening);
          reject(error);
        };
        const listening = () => {
          server.removeListener("error", fail);
          resolve();
        };
        server.once("error", fail);
        server.once("listening", listening);
        server.listen(port, address);
      });
      return;
    } catch (error) {
      if (
        !port ||
        !["EADDRINUSE", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
    }
  }
}

export function createManagedBrowser() {
  const routes = new Map<string, Route>();
  let script: Buffer | undefined;
  return {
    async publish(
      group: string,
      read: () => ManagedBrowserSource,
      contract: BrowserContract,
    ): Promise<ManagedBrowserLink> {
      script ??= await readFile(
        join(__dirname, "webview", "wave-managed-browser.js"),
      );
      const server = createServer((req, res) => {
        void serve(route, script!, req, res).catch(() =>
          json(res, 503, {
            error: "The waveform view could not complete the request.",
          }),
        );
      });
      const token = randomBytes(24).toString("base64url");
      const route: Route = {
        group,
        token,
        read,
        contract,
        abort: new AbortController(),
        waiters: new Set(),
        reading: false,
        server,
        port: 0,
      };
      server.maxConnections = 48;
      server.requestTimeout = 30_000;
      server.headersTimeout = 5000;
      server.keepAliveTimeout = 2000;
      await bindViewer(server);
      const info = server.address();
      if (!info || typeof info === "string") {
        server.close();
        throw Error("Local waveform browser could not allocate a port.");
      }
      server.on("error", () => {});
      server.unref();
      route.port = info.port;
      routes.set(group, route);
      const url = `http://${address}:${route.port}/view/${token}/?token=${token}`;
      return {
        url,
        ssh_hint: `ssh -N -L ${route.port}:${address}:${route.port} <remote-host>  # then open ${url}`,
        renderer: "wave-workbench",
      };
    },
    notify(group: string) {
      for (const wake of routes.get(group)?.waiters ?? []) wake();
    },
    unpublish(group: string) {
      const route = routes.get(group);
      if (!route) return;
      routes.delete(group);
      route.abort.abort();
      route.server.close();
      route.server.closeAllConnections();
    },
  };
}
