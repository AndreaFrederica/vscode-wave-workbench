// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  link,
  mkdir,
  readFile,
  stat,
  writeFile,
  rename,
  rm,
} from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { Backend } from "./backend";
import {
  readSimulationFilelist,
  simulationInputFingerprint,
  type SimulationManifest,
} from "./vide-project-config";
import { convertMcpFst } from "./wave-convert-fst";
import {
  digest,
  fileVersion,
  fingerprint,
  type McpInputs,
} from "./wave-mcp-identity";
import { invalidArgument, McpFailure } from "./wave-mcp-request";

type Arguments = Record<string, unknown>;
export interface SessionHost {
  workspace: string;
  createBackend(file: string): Backend;
  verdiHome?(file: string): string | undefined;
  waveMcpPython?(): string | undefined;
}
export function userFile(base: string, name: string) {
  return path.resolve(base, name.replace(/^~(?=[\\/]|$)/, homedir()));
}
function strings(value: unknown, field: string) {
  if (value == null) return [];
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "string" || !item)
  )
    return invalidArgument(field, `Expected ${field} to be a list of strings.`);
  return value as string[];
}
function fieldPath(base: string, value: unknown) {
  return typeof value === "string" && value ? userFile(base, value) : undefined;
}
function compilation(base: string, args: Arguments) {
  return {
    top: String(args.top ?? ""),
    filelist: strings(args.filelist, "filelist").map((file) =>
      userFile(base, file),
    ),
    filelist_path: fieldPath(base, args.filelist_path),
    incdirs: strings(args.incdirs, "incdirs").map((file) =>
      userFile(base, file),
    ),
    defines: strings(args.defines, "defines"),
  };
}

export async function sessionRequest(
  workspace: string,
  tool: string,
  args: Arguments,
) {
  if (tool === "open_session") {
    const file = userFile(workspace, String(args.session_path));
    const directory = await stat(file).then(
      (info) => info.isDirectory(),
      () => false,
    );
    const filename = directory ? path.join(file, "session.json") : file;
    return { filename, signature: digest(tool, filename) };
  }
  const rtl = compilation(workspace, args);
  if (
    tool === "open_static_session" &&
    !rtl.filelist.length &&
    !rtl.filelist_path
  )
    invalidArgument(
      "filelist",
      "Static analysis needs RTL files or a simulator filelist.",
    );
  const source = fieldPath(workspace, args.wave_path);
  const selection = {
    scopes: strings(args.scopes, "scopes"),
    signals_file: fieldPath(workspace, args.signals_file),
  };
  if (
    (selection.scopes.length || selection.signals_file) &&
    !source?.toLowerCase().endsWith(".fsdb")
  )
    invalidArgument("scopes", "Signal filters require an FSDB input.");
  const out = fieldPath(workspace, args.out_dir);
  const signature = digest(
    tool,
    JSON.stringify({ source, ...rtl, ...selection, out, pack: args.pack }),
  );
  const root =
    process.env.WAVE_MCP_SESSION_ROOT ??
    path.join(homedir(), ".wave-workbench", "sessions");
  const filename = path.join(
    out ?? path.resolve(root, signature),
    "session.json",
  );
  return {
    filename,
    signature,
    prepare: {
      rtl,
      source,
      out,
      cache: path.resolve(out ?? root, ".wave-workbench"),
    },
  };
}

export async function convertWave(
  host: SessionHost,
  name: string,
  args: Arguments,
  operation: AbortSignal,
) {
  const key = name === "convert_vcd_to_fst" ? "vcd_path" : "fsdb_path";
  const file = userFile(host.workspace, String(args[key]));
  const paths: Arguments = { ...args, [key]: file };
  for (const field of ["signals_file", "out_path"]) {
    if (paths[field])
      paths[field] = userFile(host.workspace, String(paths[field]));
  }
  return (await convertMcpFst(
    host.workspace,
    name,
    paths,
    operation,
    host.createBackend,
    host.verdiHome?.(file),
    key === "fsdb_path" ? await waveMcpPython(host) : undefined,
  )) as Arguments;
}

async function loadManifest(filename: string, operation: AbortSignal) {
  const info = await stat(filename);
  if (!info.isFile() || info.size > 16 * 1024 * 1024)
    throw Error(`Expected a session manifest up to 16 MiB: ${filename}`);
  const raw = await readFile(filename, { encoding: "utf8", signal: operation });
  const content: Arguments = JSON.parse(raw);
  if (!content || typeof content !== "object" || Array.isArray(content))
    throw Error(`Invalid session manifest: ${filename}`);
  return { raw, content };
}

// Invoke the installed netlist builder only. The Workbench process owns the
// session, reader and all subsequent queries. Keep file lists off argv and
// exclude the workspace and PYTHONPATH from Python's module search path.
const prepareNetlist = `
import json, sys
from wave_mcp.pipeline import prepare_session, prepare_static_session
params = json.load(sys.stdin)
build = prepare_session if "wave_path" in params else prepare_static_session
print(json.dumps(build(**params)))
`;

// Dataset versions include nanoseconds. Node's utimes rounds them away, and a
// hard link would let an edit to an exported netlist change the builder cache.
const copyNetlist = `
import os, shutil, sys
with open(sys.argv[1], "rb") as src, open(sys.argv[2], "xb") as dest:
    stat = os.fstat(src.fileno())
    shutil.copyfileobj(src, dest)
os.utime(sys.argv[2], ns=(stat.st_atime_ns, stat.st_mtime_ns))
`;

// Only use the interpreter selected by the operator or a dedicated per-user
// installation. Never discover an executable from the opened RTL project.
async function waveMcpPython(host: SessionHost) {
  const configured =
    host.waveMcpPython?.()?.trim() ||
    process.env.WAVE_WORKBENCH_WAVE_MCP_PYTHON?.trim();
  if (configured) return configured === "native" ? undefined : configured;
  const binary =
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const python = path.join(homedir(), ".wave-workbench", "wave-mcp", binary);
  return await stat(python).then(
    (info) => (info.isFile() ? python : undefined),
    () => undefined,
  );
}

async function tencentNetlist(
  python: string,
  workspace: string,
  directory: string,
  rtl: ReturnType<typeof compilation>,
  fst: string | undefined,
  operation: AbortSignal,
) {
  const job = promisify(execFile)(python, ["-I", "-c", prepareNetlist], {
    cwd: workspace,
    signal: operation,
    timeout: 120000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, WAVE_MCP_SESSION_ROOT: directory },
  });
  // A startup failure (e.g. missing wave_mcp) can close stdin before the
  // write completes. Report the child process's diagnostic in that case.
  job.child.stdin
    ?.on("error", () => {})
    .end(JSON.stringify({ ...rtl, out_dir: null, wave_path: fst }));
  try {
    const { stdout } = await job;
    const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
    const { content } = await loadManifest(result.manifest, operation);
    return { content, steps: result.steps as Arguments[] };
  } catch (error) {
    operation.throwIfAborted();
    const message = String(error.stderr || error.message)
      .trim()
      .slice(-2000);
    throw new McpFailure("netlist_build_failed", message, {
      hint: "Check waveWorkbench.waveMcpPython or WAVE_WORKBENCH_WAVE_MCP_PYTHON, the installed wave-mcp package, and RTL inputs.",
    });
  }
}

function missingSession(file: string) {
  return new McpFailure(
    "not_found",
    `Session manifest or waveform not found: ${file}`,
    {
      parameter: "session_path",
      hint: "Pass a directory containing session.json or a manifest file. Use prepare_session or open_static_session to build one.",
    },
  );
}

export async function resolveManifest(
  host: SessionHost,
  request: Awaited<ReturnType<typeof sessionRequest>>,
  args: Arguments,
  operation: AbortSignal,
) {
  const { filename, prepare } = request;
  const directory = path.dirname(filename);
  const steps: Arguments[] = [];
  const hints: string[] = [];
  let raw: string;
  let content: Arguments;
  let exportMaps: { file: string; python: string } | undefined;
  if (prepare) {
    const { source, rtl } = prepare;
    let fst = source;
    if (source && !source.toLowerCase().endsWith(".fst")) {
      const kind = path.extname(source).slice(1).toLowerCase();
      if (kind !== "vcd" && kind !== "fsdb")
        invalidArgument("wave_path", "Choose a .fst, .vcd or .fsdb file.");
      const start = performance.now();
      const converted = await convertWave(
        host,
        `convert_${kind}_to_fst`,
        { ...args, [`${kind}_path`]: source },
        operation,
      );
      if (typeof converted.fst_path !== "string")
        throw new McpFailure(
          String(converted.error_type ?? "conversion_failed"),
          String(converted.error ?? "FST conversion failed"),
          converted,
        );
      fst = converted.fst_path;
      steps.push({
        ...converted,
        step: `convert_${kind}_to_fst`,
        ok: true,
        elapsed_sec: (performance.now() - start) / 1000,
      });
      if (converted.notice) hints.push(String(converted.notice));
      const bytes = Number(converted[`${kind}_bytes`]);
      if (bytes >= 512 * 1024 * 1024) {
        hints.push(
          `${(bytes / 1048576).toFixed(1)} MiB ${kind.toUpperCase()} waveform. Reuse ${fst} for subsequent sessions.`,
        );
        if (
          kind === "fsdb" &&
          !args.signals_file &&
          !(args.scopes as string[] | undefined)?.length
        )
          hints.push(
            "Use scopes or signals_file to convert only the part of the design under investigation.",
          );
      }
    }
    const python =
      (rtl.filelist.length || rtl.filelist_path) && (await waveMcpPython(host));
    if (python) {
      // The builder keys maps by design inputs so multiple dumps can share
      // an elaboration. Only publish the public manifest after validation.
      const built = await tencentNetlist(
        python,
        host.workspace,
        prepare.cache,
        rtl,
        fst,
        operation,
      );
      content = { ...built.content, wave_workbench: 1 };
      if (prepare.out && typeof content.maps_path === "string") {
        exportMaps = { file: content.maps_path, python };
        content.maps_path = path.join(prepare.out, "netlist", "maps.json");
        content.wave_workbench_maps_version = await fileVersion(
          exportMaps.file,
        );
      }
      for (const step of built.steps)
        steps.push({ ...step, provider: "wave-mcp-pyslang" });
      if (exportMaps) {
        for (const step of steps)
          if (step.maps_path === exportMaps.file)
            step.maps_path = content.maps_path;
      }
    } else {
      content = {
        wave_workbench: 1,
        ...rtl,
        fst_path: fst ?? null,
        fst_version: fst ? await fileVersion(fst) : null,
      };
    }
    if (source && fst && source !== fst) {
      content.wave_path = source;
      content.caches = [
        { kind: "fst", path: fst, version: content.fst_version },
      ];
    }
    raw = JSON.stringify(content, null, 2) + "\n";
  } else {
    try {
      ({ raw, content } = await loadManifest(filename, operation));
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR")
        throw missingSession(filename);
      if (error instanceof SyntaxError)
        invalidArgument(
          "session_path",
          `Invalid session JSON: ${error.message}`,
        );
      throw error;
    }
  }
  const rtl = compilation(directory, content);
  const files = [...rtl.filelist];
  let filelistReport: Record<string, unknown> = {};
  const report = content.filelist_report;
  if (report && typeof report === "object" && !Array.isArray(report)) {
    const fields = [
      "declared_entries",
      "resolved_entries",
      "dropped_entries",
      "dropped_samples",
      "undefined_env_vars",
    ];
    filelistReport = Object.fromEntries(
      Object.entries(report).filter(([key]) => fields.includes(key)),
    );
  }
  let filelists: SimulationManifest["filelists"] = [];
  if (rtl.filelist_path && (!files.length || content.wave_workbench === 1)) {
    const parsed = await readSimulationFilelist(
      rtl.filelist_path,
      path.dirname(rtl.filelist_path),
    );
    filelists = parsed.filelists;
    if (!Object.keys(filelistReport).length) {
      const entries = [...filelists.slice(1), ...parsed.sourceFingerprints];
      const missing = entries.filter((item) => item.fingerprint == null);
      filelistReport = {
        declared_entries: entries.length,
        resolved_entries: entries.length - missing.length,
        dropped_entries: missing.length,
        ...(missing.length && {
          dropped_samples: missing.slice(0, 10).map((item) => item.path),
        }),
      };
    }
    if (!files.length)
      files.push(
        ...new Set(
          [...parsed.sources, ...parsed.libraryFiles].map((row) => row.path),
        ),
      );
    if (!files.length)
      invalidArgument(
        "filelist_path",
        `No RTL sources in ${rtl.filelist_path}`,
      );
  }
  const scopeMap = content.scope_map ?? {};
  if (
    typeof scopeMap !== "object" ||
    Array.isArray(scopeMap) ||
    Object.values(scopeMap).some((value) => typeof value !== "string")
  )
    invalidArgument(
      "scope_map",
      "Expected a map from instance path to module name.",
    );
  const inputs: McpInputs = {
    fst: fieldPath(directory, content.fst_path),
    uhdm: fieldPath(directory, content.uhdm_db),
    maps: exportMaps?.file ?? fieldPath(directory, content.maps_path),
    publishedMaps: exportMaps && fieldPath(directory, content.maps_path),
    top: rtl.top,
    files,
    scopeMap: scopeMap as Record<string, string>,
    declaredInputs: content.declared_inputs,
  };
  if (!inputs.fst && !files.length && !inputs.maps)
    throw Error("The session has neither waveform nor RTL design data.");
  const buildInputs = JSON.stringify({ rtl, filelists });
  const { dataset, compilationVersion, resourceKey } = await fingerprint(
    raw,
    inputs,
    operation,
    buildInputs,
  );
  const warnings: string[] = [];
  if (
    content.fst_version &&
    dataset.wave &&
    content.fst_version !== dataset.wave
  )
    warnings.push(
      "FST fingerprint mismatch: the waveform has changed since the session was built.",
    );
  if (inputs.maps && dataset.netlist && inputs.files.length) {
    const mapsTime = (await stat(inputs.maps)).mtimeMs;
    for (let offset = 0; offset < inputs.files.length; offset += 32) {
      operation.throwIfAborted();
      const group = inputs.files.slice(offset, offset + 32);
      if (
        (
          await Promise.all(
            group.map((file) =>
              stat(file).then(
                (info) => info.mtimeMs,
                () => 0,
              ),
            ),
          )
        ).some((time) => time > mapsTime)
      ) {
        warnings.push(
          "RTL source newer than netlist maps: rebuild the netlist before relying on trace results.",
        );
        break;
      }
    }
  }
  const caches = Array.isArray(content.caches)
    ? content.caches.filter((item) => item && typeof item.path === "string")
    : [];
  async function cacheStatus() {
    const rows = [];
    for (const cache of caches) {
      const version = await fileVersion(userFile(directory, cache.path)).catch(
        () => "",
      );
      rows.push({ ...cache, valid: !!version && version === cache.version });
    }
    return rows;
  }
  if (inputs.fst && !dataset.wave) {
    if (!prepare) throw missingSession(inputs.fst);
    throw new McpFailure("not_found", `Missing waveform: ${inputs.fst}`, {
      parameter: "wave_path",
    });
  }
  // A rebuild or new dump racing a slow design load must never be served
  // with the previous revision's identity, or enter the cache under its key.
  async function checkInputs() {
    const snapshot = prepare
      ? raw
      : (await loadManifest(filename, operation)).raw;
    const current = await fingerprint(snapshot, inputs, operation, buildInputs);
    const changed = () =>
      new McpFailure("input_changed", "Inputs changed during loading.", {
        hint: "Retry to load the new revision.",
      });
    if (current.resourceKey !== resourceKey) throw changed();
    for (const file of filelists) {
      operation.throwIfAborted();
      if (
        (await simulationInputFingerprint(file.path)).fingerprint !==
        file.fingerprint
      )
        throw changed();
    }
  }
  // Only publish after the reader and the requested static analysis are ready.
  // A session supplied by another tool can always be opened in place.
  async function publish() {
    if (!prepare) return;
    await mkdir(directory, { recursive: true });
    const previous = await loadManifest(filename, operation).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (previous && previous.content.wave_workbench !== 1)
      invalidArgument(
        "out_dir",
        `Another session manifest already exists at ${filename}. Use open_session or a different out_dir.`,
      );
    const maps = inputs.publishedMaps;
    const existing = maps && (await fileVersion(maps));
    const publishMaps = maps && existing !== dataset.netlist;
    if (previous?.raw === raw && !publishMaps) return;
    if (
      publishMaps &&
      existing &&
      previous?.content.wave_workbench_maps_version !== existing
    )
      invalidArgument(
        "out_dir",
        `An independently created or edited netlist exists at ${maps}. Choose a different out_dir.`,
      );
    const temporary = path.join(directory, `.${randomUUID()}.tmp`);
    const backup = temporary + ".old";
    const staged = temporary + ".maps";
    let installed = false;
    try {
      await writeFile(temporary, raw, {
        flag: "wx",
        mode: 0o600,
        signal: operation,
      });
      operation.throwIfAborted();
      if (publishMaps && exportMaps) {
        await mkdir(path.dirname(maps), { recursive: true });
        await promisify(execFile)(
          exportMaps.python,
          ["-I", "-c", copyNetlist, exportMaps.file, staged],
          { signal: operation, windowsHide: true },
        );
        if ((await fileVersion(staged)) !== dataset.netlist)
          throw new McpFailure(
            "input_changed",
            "Netlist changed during publication.",
          );
        if (existing) {
          await link(maps, backup);
          if ((await fileVersion(backup)) !== existing)
            throw new McpFailure(
              "input_changed",
              "Published netlist changed during publication.",
            );
          await rename(staged, maps);
        } else {
          await link(staged, maps);
        }
        installed = true;
      }
      operation.throwIfAborted();
      await rename(temporary, filename);
    } catch (error) {
      if (installed) {
        if (existing) await rename(backup, maps);
        else await rm(maps, { force: true });
      }
      throw error;
    } finally {
      await Promise.all(
        [temporary, backup, staged].map((file) => rm(file, { force: true })),
      );
    }
  }
  return {
    filename,
    inputs,
    dataset,
    rtl,
    steps,
    hints,
    filelistReport,
    warnings,
    cacheStatus,
    publish,
    checkInputs,
    compilationVersion,
    resourceKey,
  };
}
export type SessionManifest = Awaited<ReturnType<typeof resolveManifest>>;
