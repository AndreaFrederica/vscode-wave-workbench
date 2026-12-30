// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  extname,
  join,
  resolve,
} from "node:path";
import { promisify } from "node:util";
import type { Backend } from "./backend";
import type { Metadata } from "./shared/protocol";
import { tool } from "./mcp-stdio";

const compressors = { fastlz: "-F", lz4: "-4", zlib: "-Z" };
export const convertFstTool = tool(
  "wave_convert_to_fst",
  "Convert VCD or FSDB to a new FST via vcd2fst. FSDB requires Verdi fsdb2vcd and space for a temporary VCD. Only data representable in VCD is carried over.",
  {
    path: { type: "string", description: "Source .vcd or .fsdb file." },
    output: {
      type: "string",
      description:
        "New .fst file. Defaults to the source path with its extension replaced.",
    },
    pack: { type: "string", enum: Object.keys(compressors) },
    scopes: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 256,
      description:
        "Absolute FSDB scopes or signals for fsdb2vcd -s, e.g. /tb/dut.",
    },
    timeout: {
      type: "integer",
      minimum: 1,
      maximum: 86400,
      description: "Time budget in seconds. Default 300.",
    },
  },
  ["path"],
);

export async function convertToFst(
  workspace: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  createBackend: (file: string) => Backend,
  verdiHome?: string,
) {
  operation.throwIfAborted();
  const source = resolve(workspace, String(args.path));
  const suffix = extname(source).toLowerCase();
  if (suffix !== ".vcd" && suffix !== ".fsdb")
    throw Error("Choose a .vcd or .fsdb source file.");
  const fsdb = suffix === ".fsdb";
  const scopes = args.scopes as string[] | undefined;
  if (scopes && (!fsdb || scopes.some((scope) => !scope.startsWith("/"))))
    throw Error("Scopes require FSDB and absolute HDL paths starting with /.");
  const output =
    args.output === undefined
      ? source.slice(0, -suffix.length) + ".fst"
      : resolve(workspace, String(args.output));
  if (extname(output).toLowerCase() !== ".fst")
    throw Error("Specify a .fst destination.");
  const info = await stat(source);
  if (!info.isFile()) throw Error("Choose a regular waveform file.");
  const existing = await lstat(output).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) throw Error("FST destination already exists: " + output);
  const pack = (args.pack ??
    (fsdb ? "lz4" : "fastlz")) as keyof typeof compressors;
  const start = performance.now();
  const signal = AbortSignal.any([
    operation,
    AbortSignal.timeout(Number(args.timeout ?? 300) * 1000),
  ]);
  const cwd = await mkdtemp(join(dirname(output), ".wave-fst-"));
  const staged = join(cwd, "output.fst");
  const run = async (binary: string, flags: string[]) => {
    signal.throwIfAborted();
    await promisify(execFile)(binary, flags, {
      cwd,
      signal,
      maxBuffer: 4 * 1024 * 1024,
    });
  };
  try {
    let input = source;
    if (fsdb) {
      input = join(cwd, "input.vcd");
      const home =
        verdiHome || process.env.VERDI_HOME || process.env.NOVAS_HOME;
      const converter = home
        ? join(resolve(home), "bin", "fsdb2vcd")
        : "fsdb2vcd";
      await run(converter, [
        source,
        ...(scopes ? ["-s", ...scopes] : []),
        "-o",
        input,
      ]);
    }
    await run("vcd2fst", [compressors[pack], input, staged]);
    signal.throwIfAborted();
    const backend = createBackend(staged);
    const cancel = () => backend.dispose();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const {
        start: first,
        end,
        scale,
        total,
      } = await backend.request("open", { path: staged });
      if (!total) throw Error("Converted FST contains no signals.");
      const bytes = (await stat(staged)).size;
      signal.throwIfAborted();
      // Publish only a verified file. A concurrent writer wins without being overwritten.
      await link(staged, output);
      return {
        source,
        output,
        pack,
        sourceBytes: info.size,
        bytes,
        start: first,
        end,
        scale,
        total,
        elapsedMs: Math.round(performance.now() - start),
        via: fsdb ? ["fsdb2vcd", "vcd2fst"] : ["vcd2fst"],
      };
    } finally {
      signal.removeEventListener("abort", cancel);
      backend.dispose();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

type Compression = keyof typeof compressors;
type BackendFactory = (file: string) => Backend;
type FstResult = Record<string, unknown>;

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code;
}

async function fileEntry(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

async function rejectOccupied(output: string) {
  for (const path of [output, output + ".hier"]) {
    if (await fileEntry(path))
      throw Object.assign(Error(`FST destination already exists: ${path}`), {
        code: "EEXIST",
      });
  }
}

function artifactVersion(info: Stats) {
  return [info.dev, info.ino, info.size, info.mtimeMs].join(":");
}

function fileVersion(info: Stats) {
  return `${artifactVersion(info)}:${info.ctimeMs}`;
}

async function fsdbConverter(
  python: string | undefined,
  home: string | undefined,
  signal: AbortSignal,
) {
  const configured = process.env.FSDB2FST_BIN;
  const candidates = configured
    ? [resolve(configured)]
    : (process.env.PATH || "")
        .split(delimiter)
        .map((dir) => resolve(dir, "fsdb2fst"));
  for (const file of candidates) {
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
      // Try the next PATH entry.
    }
  }
  if (configured) throw Error(`FSDB2FST_BIN is not executable: ${configured}`);
  if (!python || process.platform !== "linux") return;
  // The optional package knows its own converter sources and cache key for
  // the installed FsdbReader. Isolate this build from unrelated EDA headers.
  const env = { ...process.env };
  if (home) env.VERDI_HOME = home;
  for (const variable of [
    "CPATH",
    "CPLUS_INCLUDE_PATH",
    "C_INCLUDE_PATH",
    "LIBRARY_PATH",
  ])
    delete env[variable];
  try {
    const { stdout } = await promisify(execFile)(
      python,
      [
        "-I",
        "-c",
        `
import os
from wave_mcp.convert import resolve_fsdb2fst
# Some EDA installations prepend a private g++ with incomplete headers.
os.environ["PATH"] = os.defpath + os.pathsep + os.environ.get("PATH", "")
print(resolve_fsdb2fst() or "")
`,
      ],
      { signal, env, windowsHide: true },
    );
    const binary = stdout.trim().split("\n").at(-1);
    if (binary && (await stat(binary)).isFile()) {
      await access(binary, constants.X_OK);
      return binary;
    }
  } catch {
    signal.throwIfAborted();
    // Verdi's fsdb2vcd remains available without the optional converter.
  }
}

async function openConversionWave(
  file: string,
  signal: AbortSignal,
  backendFor: BackendFactory,
  read?: (backend: Backend, meta: Metadata) => Promise<void>,
) {
  signal.throwIfAborted();
  const backend = backendFor(file);
  const cancel = () => backend.dispose();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const meta = await backend.request("open", { path: file });
    signal.throwIfAborted();
    await read?.(backend, meta);
    return meta;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    backend.dispose();
  }
}

function parseFsdbStats(report: string) {
  const stats: Record<string, number | string> = {};
  const collect = (pattern: RegExp, ...keys: string[]) => {
    const match = pattern.exec(report);
    if (match)
      keys.forEach((key, index) => {
        stats[key] = Number(match[index + 1]);
      });
  };
  collect(
    /signals:\s*(\d+)\s*\((\d+) real, (\d+) strength-skipped, (\d+) unsupported-type\)/,
    "signals",
    "real",
    "strength_skipped",
    "unsupported_type",
  );
  collect(
    /census:\s*(\d+) total-vars, (\d+) unique-paths, (\d+) convertible/,
    "total_vars",
    "unique_paths",
    "convertible",
  );
  collect(/selected:\s*(\d+) signals/, "selected");
  collect(/(\d+) vars, (\d+) transitions/, "vars_written", "transitions");
  const scale = /scale:\s*(\S+)\s*\(/.exec(report)?.[1];
  if (scale) stats.scale = scale;
  return stats;
}

async function runConverter(
  command: string[],
  cwd: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
) {
  signal.throwIfAborted();
  const [binary, ...flags] = command;
  try {
    const { stderr, stdout } = await promisify(execFile)(binary, flags, {
      cwd,
      env,
      signal,
      maxBuffer: 4 * 1024 * 1024,
      killSignal: "SIGKILL",
    });
    return [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
  } catch (error) {
    signal.throwIfAborted();
    const detail = error as Error & { stderr?: string; stdout?: string };
    throw Error(
      `${basename(binary)}: ${detail.stderr?.trim() || detail.stdout?.trim() || detail.message}`,
    );
  }
}

async function publishFst(staged: string, output: string, sidecar: boolean) {
  await rejectOccupied(output);
  if (sidecar) await link(staged + ".hier", output + ".hier");
  try {
    // The data file is the commit point. Readers never see it arrive before its hierarchy.
    await link(staged, output);
  } catch (error) {
    if (sidecar) {
      const companion = await fileEntry(output + ".hier");
      const ours = await stat(staged + ".hier");
      if (companion && companion.dev === ours.dev && companion.ino === ours.ino)
        await rm(output + ".hier", { force: true });
    }
    throw error;
  }
}

async function fallbackFsdbPaths(
  source: string,
  scopes: string[],
  list: Buffer | undefined,
  signal: AbortSignal,
  backendFor: BackendFactory,
) {
  if (!scopes.length && !list) return [];
  const exact = new Set(
    list
      ?.toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#")),
  );
  const selected = new Set<string>();
  await openConversionWave(
    source,
    signal,
    backendFor,
    async (backend, meta) => {
      let bytes = 0;
      for (let offset = 0; offset < meta.total; ) {
        signal.throwIfAborted();
        const items =
          offset === 0
            ? meta.signals
            : (
                await backend.request("search", {
                  query: "",
                  offset,
                  limit: 1500,
                })
              ).signals;
        if (!items.length) break;
        for (const item of items) {
          const path = item.scope ? `${item.scope}.${item.name}` : item.name;
          const bare = path.replace(/\[\d+:\d+\]$/, "");
          if (scopes.length && !scopes.some((scope) => path.includes(scope)))
            continue;
          if (exact.size && !exact.has(path) && !exact.has(bare)) continue;
          const slash = "/" + bare.replaceAll(".", "/");
          if (selected.has(slash)) continue;
          selected.add(slash);
          bytes += Buffer.byteLength(slash) + 1;
          if (bytes > 64 * 1024)
            throw Error(
              "This FSDB selection is too large for fsdb2vcd arguments. Configure FSDB2FST_BIN for direct conversion.",
            );
        }
        offset += items.length;
      }
    },
  );
  if (!selected.size)
    throw Error("No FSDB signals match the requested filters.");
  return ["-s", ...selected];
}

export async function convertMcpFst(
  workspace: string,
  name: string,
  args: Record<string, unknown>,
  operation: AbortSignal,
  createBackend: BackendFactory,
  verdiHome?: string,
  python?: string,
) {
  operation.throwIfAborted();
  let started = performance.now();
  let timeout: number | undefined;
  try {
    const fsdb = name === "convert_fsdb_to_fst";
    const kind = fsdb ? "fsdb" : "vcd";
    const input = args[`${kind}_path`];
    if (typeof input !== "string" || !input)
      throw Error(`Provide a ${kind.toUpperCase()} source path.`);
    const source = resolve(workspace, input);
    if (extname(source).toLowerCase() !== "." + kind)
      throw Error(`Choose a .${kind} source file.`);
    const info = await stat(source);
    if (!info.isFile()) throw Error(`Source must be a regular file: ${source}`);
    const inspect = fsdb && args.info_only === true;
    const defaultPack = fsdb ? "lz4" : "fastlz";
    const pack = (args.pack ?? defaultPack) as Compression;
    if (!Object.hasOwn(compressors, pack))
      throw Error(`Unknown compressor: ${pack}`);
    const scopes =
      fsdb && Array.isArray(args.scopes) ? (args.scopes as string[]) : [];
    if (
      scopes.some(
        (scope) => typeof scope !== "string" || !scope || scope.includes(","),
      )
    )
      throw Error(
        "FSDB scope substrings must be nonempty and cannot contain commas.",
      );
    const sourceList =
      !inspect && fsdb && args.signals_file
        ? resolve(workspace, String(args.signals_file))
        : undefined;
    const list = sourceList ? await readFile(sourceList) : undefined;
    const seconds = Number(
      args.timeout ??
        (inspect
          ? 600
          : Math.min(
              14400,
              Math.max(
                300,
                Math.ceil((info.size / (fsdb ? 5 : 25) / 1024 ** 2) * 3),
              ),
            )),
    );
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86400)
      throw Error("timeout must be positive and at most 86400 seconds.");
    timeout = seconds;
    const budget = AbortSignal.timeout(Math.ceil(timeout * 1000));
    const signal = AbortSignal.any([operation, budget]);
    const home = verdiHome || process.env.VERDI_HOME || process.env.NOVAS_HOME;
    const direct = fsdb ? await fsdbConverter(python, home, signal) : undefined;
    const configuredVcd = process.env.VCD2FST_BIN;
    const vcdConverter = configuredVcd ? resolve(configuredVcd) : "vcd2fst";
    const viaVcd = home ? join(resolve(home), "bin", "fsdb2vcd") : "fsdb2vcd";
    const env = home
      ? {
          ...process.env,
          LD_LIBRARY_PATH: [
            join(resolve(home), "share", "FsdbReader", "linux64"),
            process.env.LD_LIBRARY_PATH,
          ]
            .filter(Boolean)
            .join(delimiter),
        }
      : process.env;
    const sourceFields = {
      [`${kind}_path`]: source,
      [`${kind}_bytes`]: info.size,
    };
    if (inspect) {
      if (direct) {
        const cwd = await mkdtemp(join(tmpdir(), "wave-fsdb-info-"));
        try {
          const report = await runConverter(
            [direct, "--info", source],
            cwd,
            signal,
            env,
          );
          return {
            status: "ok",
            ...sourceFields,
            info_only: true,
            binary: direct,
            stats: parseFsdbStats(report),
            report,
          };
        } finally {
          await rm(cwd, { recursive: true, force: true });
        }
      }
      const meta = await openConversionWave(source, signal, createBackend);
      return {
        status: "ok",
        ...sourceFields,
        info_only: true,
        binary: meta.backend,
        stats: { signals: meta.total, scale: meta.scale },
        report: `Waveform reader census via ${meta.backend}. Configure FSDB2FST_BIN for the full converter census.`,
      };
    }

    const explicit = args.out_path
      ? resolve(workspace, String(args.out_path))
      : undefined;
    if (explicit && extname(explicit).toLowerCase() !== ".fst")
      throw Error("Specify a .fst destination.");
    const beside = source.slice(0, -(kind.length + 1)) + ".fst";
    const version = fileVersion(info);
    const cacheRoot = resolve(
      process.env.WAVE_MCP_CACHE_ROOT ||
        join(
          process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
          "wave-workbench",
        ),
      "fst",
    );
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          source,
          version,
          direct || viaVcd,
          direct ? "" : vcdConverter,
          pack,
          [...new Set(scopes)].sort(),
          list && createHash("sha256").update(list).digest("hex"),
        ]),
      )
      .digest("hex");
    const cacheDir = join(cacheRoot, key);
    const cachedPath = join(cacheDir, basename(beside));
    const hasFilters = scopes.length > 0 || list !== undefined;
    const fields = {
      ...sourceFields,
      pack,
      ...(fsdb
        ? { binary: direct || viaVcd, scopes, signals_file: sourceList ?? null }
        : { parallel: false, streaming: false, pid: null }),
    };
    const detail = (
      path: string,
      size: number,
      mtime: Stats,
      hasSidecar: boolean,
      additional: FstResult = {},
    ) => ({
      ...fields,
      ...additional,
      status: "ok",
      fst_path: path,
      fst_bytes: size,
      cached: false,
      ...(hasSidecar ? { hier_path: path + ".hier" } : {}),
      ...(fsdb
        ? {}
        : { compression_ratio: Math.round((info.size / size) * 10) / 10 }),
      elapsed_sec: Math.round(performance.now() - started) / 1000,
      artifact_version: artifactVersion(mtime),
      conversion_key: key,
    });
    const reuse = async (
      path: string,
      record: string,
      allowExternal = false,
    ) => {
      const data = await fileEntry(path);
      if (!data?.isFile()) return;
      const saved = await readFile(record, "utf8")
        .then((text) => JSON.parse(text) as FstResult)
        .catch(() => undefined);
      const previous =
        saved?.artifact_version === artifactVersion(data) ? saved : undefined;
      if (
        previous
          ? previous.conversion_key !== key
          : !allowExternal ||
            pack !== defaultPack ||
            data.mtimeMs < info.mtimeMs
      )
        return;
      const companion = (await fileEntry(path + ".hier"))?.isFile() ?? false;
      if (direct && !companion) return;
      try {
        const meta = await openConversionWave(path, signal, createBackend);
        if (!meta.total || fileVersion(await stat(source)) !== version) return;
        return {
          ...detail(
            path,
            data.size,
            data,
            companion,
            previous ?? {
              stats: { signals: meta.total, scale: meta.scale },
            },
          ),
          cached: true,
        };
      } catch {
        signal.throwIfAborted();
      }
    };
    const besideRecord = join(
      cacheRoot,
      `beside-${createHash("sha256").update(beside).digest("hex")}.json`,
    );
    const inCache = async (reason: string) => {
      const existing = await reuse(cachedPath, join(cacheDir, "result.json"));
      const notice = `${reason} FST cache: ${cachedPath}`;
      if (existing)
        return { ...existing, placement: "cache", notice, cache_dir: cacheDir };
      await mkdir(cacheRoot, { recursive: true });
      const destDir = (await fileEntry(cacheDir))
        ? await mkdtemp(join(cacheRoot, `${key}-`))
        : cacheDir;
      if (destDir !== cacheDir) await rm(destDir, { recursive: true });
      const dest = join(destDir, basename(beside));
      return {
        ...(await generate(dest, destDir)),
        placement: "cache",
        notice: `${reason} FST cache: ${dest}`,
        cache_dir: destDir,
      };
    };
    const generate = async (output: string, publishDir?: string) => {
      const cwd = await mkdtemp(
        join(publishDir ? cacheRoot : dirname(output), ".wave-fst-"),
      );
      const payload = join(cwd, "payload");
      const staged = join(payload, basename(output));
      try {
        await mkdir(payload);
        started = performance.now();
        let command: string[];
        let converterStats: FstResult = {};
        if (direct) {
          let stageList: string | undefined;
          if (list) {
            stageList = join(cwd, "selected.txt");
            await writeFile(stageList, list);
          }
          command = [
            direct,
            "-v",
            ...(pack === "lz4" ? [] : ["-p", pack]),
            ...(scopes.length ? ["-l", scopes.join(",")] : []),
            ...(stageList ? ["-L", stageList] : []),
            source,
            staged,
          ];
          converterStats = parseFsdbStats(
            await runConverter(command, cwd, signal, env),
          );
          if (!(await fileEntry(staged + ".hier"))?.isFile())
            throw Error("fsdb2fst did not produce a hierarchy sidecar.");
        } else {
          let vcd = source;
          if (fsdb) {
            vcd = join(cwd, "intermediate.vcd");
            const filters = await fallbackFsdbPaths(
              source,
              scopes,
              list,
              signal,
              createBackend,
            );
            await runConverter(
              [viaVcd, source, ...filters, "-o", vcd],
              cwd,
              signal,
              env,
            );
          }
          const flags = ["-v", vcd, "-f", staged];
          command = [vcdConverter, compressors[pack], "-p", ...flags];
          try {
            await runConverter(command, cwd, signal, env);
          } catch (error) {
            signal.throwIfAborted();
            // Some vcd2fst builds accept -p but lack the parallel FST writer.
            // Only retry a capability failure, never an input or I/O failure.
            if (
              !/FST_WRITER_PARALLEL not enabled|(?:invalid|unknown|unrecognized) option[^\n]*['"`-]p\b/i.test(
                String(error),
              )
            )
              throw error;
            await rm(staged, { force: true });
            command = [vcdConverter, compressors[pack], ...flags];
            await runConverter(command, cwd, signal, env);
          }
        }
        const meta = await openConversionWave(staged, signal, createBackend);
        if (!meta.total) throw Error("Converted FST contains no signals.");
        const data = await stat(staged);
        if (fileVersion(await stat(source)) !== version)
          throw Error(
            "Source changed while it was being converted. Retry after the waveform is complete.",
          );
        const saved = detail(output, data.size, data, !!direct, {
          ...(!fsdb && { parallel: command.includes("-p") }),
          command: command
            .map((arg) =>
              arg === staged
                ? output
                : arg === join(cwd, "selected.txt")
                  ? sourceList
                  : arg,
            )
            .join(" "),
          stats: { signals: meta.total, scale: meta.scale, ...converterStats },
          ...(fsdb && !direct ? { via: ["fsdb2vcd", "vcd2fst"] } : {}),
        });
        signal.throwIfAborted();
        if (publishDir) {
          await writeFile(join(payload, "result.json"), JSON.stringify(saved));
          signal.throwIfAborted();
          try {
            await rename(payload, publishDir);
          } catch (error) {
            if (!["EEXIST", "ENOTEMPTY"].includes(errorCode(error) ?? ""))
              throw error;
            const winner = await reuse(output, join(publishDir, "result.json"));
            if (!winner) throw error;
            return winner;
          }
        } else {
          await publishFst(staged, output, !!direct);
        }
        return saved;
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    };
    const expose = ({
      artifact_version,
      conversion_key,
      ...result
    }: FstResult) => result;
    if (explicit) {
      await rejectOccupied(explicit);
      await mkdir(dirname(explicit), { recursive: true });
      return expose(await generate(explicit));
    }
    if (hasFilters) return expose(await inCache("Partial filter selected."));
    const existing = await reuse(beside, besideRecord, true);
    if (existing) return expose({ ...existing, placement: "beside" });
    if ((await fileEntry(beside)) || (await fileEntry(beside + ".hier")))
      return expose(
        await inCache("The existing adjacent destination was preserved."),
      );
    try {
      const result = await generate(beside);
      await mkdir(cacheRoot, { recursive: true })
        .then(() => writeFile(besideRecord, JSON.stringify(result)))
        .catch(() => {});
      return expose({ ...result, placement: "beside" });
    } catch (error) {
      if (errorCode(error) === "EEXIST") {
        const winner = await reuse(beside, besideRecord, true);
        if (winner) return expose({ ...winner, placement: "beside" });
      }
      if (
        !["EACCES", "EPERM", "EROFS", "EEXIST"].includes(errorCode(error) ?? "")
      )
        throw error;
      return expose(await inCache("The adjacent destination was unavailable."));
    }
  } catch (error) {
    operation.throwIfAborted();
    const detail = error instanceof Error ? error.message : String(error);
    return {
      status: "error",
      error:
        (error as Error)?.name === "TimeoutError"
          ? `Waveform conversion exceeded its ${timeout}-second time budget.`
          : detail,
    };
  }
}
