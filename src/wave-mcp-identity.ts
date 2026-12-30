// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { scaleExponent } from "./wave-mcp-time";

export function digest(...chunks: (string | Buffer)[]) {
  const hash = createHash("sha256");
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}

// Wire schema 0.3 hashes a sorted, ASCII-escaped JSON representation, with
// spaces after delimiters. Keep integer ticks as bigint until serialization.
function canonical(value: unknown): string {
  if (typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(", ")}]`;
  if (value && typeof value === "object") {
    const fields = value as Record<string, unknown>;
    const entries = Object.keys(fields)
      .sort()
      .filter((key) => fields[key] !== undefined);
    const pairs = entries.map(
      (key) => `${canonical(key)}: ${canonical(fields[key])}`,
    );
    return `{${pairs.join(", ")}}`;
  }
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function queryArguments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(queryArguments);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([, entry]) => entry !== null);
  return Object.fromEntries(
    entries.map(([key, entry]) => [key, queryArguments(entry)]),
  );
}

export function questionDigest(
  tool: string,
  args: Record<string, unknown>,
  mode?: string,
  scale?: string,
) {
  // The two outer nulls participate in the digest. Only argument nulls are omitted.
  const payload = {
    tool,
    schema: "0.3",
    timescale_exp: scale ? scaleExponent(scale) : null,
    mode: mode ?? null,
    args: queryArguments(args),
  };
  return digest(canonical(payload));
}

export async function fileVersion(file: string) {
  try {
    const handle = await open(file, "r");
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) return "";
      const buffer = Buffer.allocUnsafe(65536);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return digest(
        `${info.size}:${info.mtimeNs}:`,
        buffer.subarray(0, bytesRead),
      );
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export interface McpInputs {
  fst?: string;
  uhdm?: string;
  maps?: string;
  publishedMaps?: string;
  top: string;
  files: string[];
  scopeMap: Record<string, string>;
  declaredInputs?: unknown;
}
export interface McpFingerprint {
  identity: string;
  version: string;
  wave: string;
  netlist: string;
}

export async function fingerprint(
  raw: string,
  inputs: McpInputs,
  signal: AbortSignal,
  compilation: string,
) {
  const named = {
    fst: inputs.fst ?? null,
    uhdm: inputs.uhdm ?? null,
    maps: inputs.publishedMaps ?? inputs.maps ?? null,
  };
  const identity = digest(
    canonical({
      ...named,
      top: inputs.top,
      filelist: inputs.files,
      scope_map: Object.keys(inputs.scopeMap)
        .sort()
        .map((scope) => [scope, inputs.scopeMap[scope]]),
      declared_inputs: inputs.declaredInputs,
    }),
  );
  const parts = [`manifest:${digest(raw)}`];
  const versions = new Map<string, string>();
  for (const [key, file] of Object.entries(named)) {
    if (!file) continue;
    const version = await fileVersion(key === "maps" ? inputs.maps : file);
    parts.push(`${key}:${file}:${version}`);
    versions.set(key, version);
  }
  const sourceStart = parts.length;
  for (let offset = 0; offset < inputs.files.length; offset += 16) {
    signal.throwIfAborted();
    const group = inputs.files.slice(offset, offset + 16);
    parts.push(
      ...(await Promise.all(
        group.map(async (file) => `src:${file}:${await fileVersion(file)}`),
      )),
    );
  }
  const compilationVersion = digest(compilation, ...parts.slice(sourceStart));
  // Workbench reads an optional external hierarchy produced by fsdb2fst.
  // It must invalidate the loaded resource if it changes independently.
  const hierarchy = inputs.fst && (await fileVersion(inputs.fst + ".hier"));
  const dataset: McpFingerprint = {
    identity,
    version: digest(parts.join("|")),
    wave: versions.get("fst") ?? "",
    netlist: versions.get("maps") ?? "",
  };
  const resourceKey = digest(
    identity,
    dataset.version,
    hierarchy ?? "",
    compilationVersion,
  );
  return { dataset, compilationVersion, resourceKey };
}
