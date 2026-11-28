// SPDX-License-Identifier: MPL-2.0

import { open, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { sourceWithin } from "./regression-source-changes";
import { filelistArguments } from "./vide-project-config";

export type DvsimVcsFilelist = { file: string; base?: string };
const filelistLimit = 128;
const topFilelistName = (index: number) => "sources-top-" + (index + 1) + ".f";
const rtlFile = /\.(?:sv|v|svh|vh|svi|vhd|vhdl)$/i;
const rtlPathOptions = new Set(["-I", "-v", "-y", "-libmap"]);
const coveragePathOptions = new Set(["-cm_constfile", "-cm_fsmcfg", "-cm_fsmresetfilter", "-cm_hier"]);
const nativeLibrary = /\.(?:a|o|so(?:\.\d+)*)$/i;

function relocateVpiLoad(value: string, relocate: (path: string) => string) {
  const separator = value.lastIndexOf(":");
  return separator > 0 ? relocate(value.slice(0, separator)) + value.slice(separator) : value;
}

function relocateCoverageInput(option: string, value: string, relocate: (path: string) => string) {
  return option === "-cm_hier" ? value.split("+").map(relocate).join("+") : relocate(value);
}

function relocateInputPath(name: string, base: string, cwd: string, sources?: string) {
  if (!name || isAbsolute(name) || /[$`]/.test(name)) return name;
  const path = resolve(base, name);
  return sources && (path === sources || sourceWithin(sources, path)) ? relative(cwd, path) : path;
}

async function fileInfo(file: string) {
  try {
    return await stat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Parse the expanded make recipe as argv. Shell expansions and operators are
// outside this format, including substitutions inside double quotes.
function compilerArguments(line: string) {
  const fragments = /[\w.\/+,:=%@-]+|'([^'\r\n]*)'|"([^"$\\\x60\r\n]*)"|[ \t]+/gy;
  const words: string[] = [];
  let current: string | undefined;
  let read = 0;
  for (const [fragment, single, double] of line.matchAll(fragments)) {
    read += fragment.length;
    if (/^[ \t]/.test(fragment)) {
      if (current !== undefined) words.push(current);
      current = undefined;
    } else current = (current ?? "") + (single ?? double ?? fragment);
  }
  if (current !== undefined) words.push(current);
  if (read === line.length && words.length && words.length <= 512) return words;
}

export async function readDvsimVcsInvocation(executable: string) {
  const directory = dirname(executable);
  const log = resolve(directory, "build.log");
  const info = await fileInfo(log);
  if (!info?.isFile() || info.size > 8 * 1024 * 1024) return;
  const file = await open(log, "r");
  let text: string;
  try {
    text = await file.readFile("utf8");
  } finally {
    await file.close();
  }
  const launches = Array.from(text.matchAll(/^cd ([\w./+-]+) && vcs ([^\r\n]{1,32768})\r?$/gm));
  if (launches.length !== 1) return;
  const [, cwd, line] = launches[0];
  if (!isAbsolute(cwd) || (cwd !== directory && !sourceWithin(directory, cwd))) return;
  const args = compilerArguments(line);
  if (!args) return;
  const output = args.indexOf("-o");
  if (output < 0 || !args[output + 1] || resolve(cwd, args[output + 1]) !== executable ||
      args.lastIndexOf("-o") !== output) return;
  return { cwd, log, modified: info.mtimeMs, args, output };
}

export async function readDvsimVcsBuild(invocation: NonNullable<Awaited<ReturnType<typeof readDvsimVcsInvocation>>>) {
  const { cwd, log, output } = invocation;
  const args = [...invocation.args];
  const filelists: DvsimVcsFilelist[] = [];
  const positions: number[] = [];
  const sourceDirectory = resolve(cwd, "src");
  const sources = (await fileInfo(sourceDirectory))?.isDirectory() ? sourceDirectory : undefined;
  const traceArguments: string[] = [];
  let commandLineInputs = false;
  const relocate = (value: string) => relocateInputPath(value, cwd, cwd, sources);
  const relocateVpiLibrary = (value: string) => {
    const input = relocate(value);
    return !isAbsolute(input) && !/[$`]/.test(input) ? "${output}/build/" + input : input;
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "-f" || arg === "-F") {
      const value = args[index + 1];
      if (!value || /^[-+]/.test(value) || filelists.length >= filelistLimit) return;
      const file = resolve(cwd, value);
      if (!(await fileInfo(file))?.isFile()) return;
      traceArguments.push("-f", topFilelistName(filelists.length));
      positions.push(index);
      filelists.push({ file, base: arg === "-F" ? dirname(file) : undefined });
      index++;
    } else if (rtlPathOptions.has(arg)) {
      const value = args[++index];
      if (!value || /^[-+]/.test(value)) return;
      args[index] = relocate(value);
      traceArguments.push(arg, args[index]);
      commandLineInputs = true;
    } else if (arg.startsWith("+incdir+") || (arg.startsWith("-I") && arg.length > 2 && arg !== "-ID")) {
      const prefix = arg.startsWith("+incdir+") ? "+incdir+" : "-I";
      args[index] = prefix + arg.slice(prefix.length).split("+").map(relocate).join("+");
      traceArguments.push(args[index]);
      commandLineInputs = true;
    } else if (arg === "-top" || arg === "-work" || arg === "-D") {
      if (!args[index + 1] || /^[-+]/.test(args[index + 1])) return;
      traceArguments.push(arg, args[++index]);
    } else if (/^(?:\+define\+|\+libext\+|-timescale=|-pvalue\+[^\s=]+=|-D[^\s])/.test(arg)) {
      traceArguments.push(arg);
    } else if (arg === "-load" || arg === "-P" || coveragePathOptions.has(arg)) {
      const value = args[++index];
      if (!value || /^[-+]/.test(value)) return;
      args[index] = arg === "-load" ? relocateVpiLoad(value, relocateVpiLibrary)
        : relocateCoverageInput(arg, value, relocate);
    } else if (["-o", "-l", "-Mdir", "-cm_dir", "-cm", "-cm_name", "-cc", "-cpp", "-CFLAGS", "-LDFLAGS"].includes(arg)) {
      index++;
    } else if (!/^[-+]/.test(arg) && nativeLibrary.test(arg)) {
      args[index] = relocate(arg);
    } else if (!/^[-+]/.test(arg) && rtlFile.test(arg)) {
      args[index] = relocate(arg);
      traceArguments.push(args[index]);
      commandLineInputs = true;
    }
  }
  if (!filelists.length && !commandLineInputs) return;
  const combined = filelists.length !== 1 || commandLineInputs;
  args[output + 1] = "${output}/build/simv";
  for (const [index, position] of positions.entries()) {
    args[position] = "-f";
    args[position + 1] = "${output}/build/" + (combined ? topFilelistName(index) : "sources.f");
  }
  const relocated = args.map(arg => arg.startsWith("-Mdir=") ? "-Mdir=${output}/build/csrc" : arg);
  for (const option of ["-l", "-cm_dir", "-Mdir"]) {
    const index = relocated.indexOf(option);
    if (index < 0) continue;
    if (!relocated[index + 1] || relocated[index + 1].startsWith("-") ||
        relocated.lastIndexOf(option) !== index) return;
    const basename = option === "-l" ? "vcs.log" : option === "-cm_dir" ? "simv.vdb" : "csrc";
    relocated[index + 1] = "${output}/build/" + basename;
  }
  const environment = resolve(dirname(log), "env_vars");
  const environmentInfo = await fileInfo(environment);
  if (environmentInfo?.isFile() && environmentInfo.size <= 1024 * 1024) {
    const records = await readFile(environment, "utf8");
    for (const [name, flag] of [["CC", "-cc"], ["CXX", "-cpp"]]) {
      const values = [...records.matchAll(new RegExp("^" + name + "=(/[\\w./+-]+)\\r?$", "gm"))];
      if (values.length === 1 && !relocated.includes(flag))
        relocated.push(flag, values[0][1]);
    }
  }
  const [firstList] = filelists;
  const listEvidence = !combined
    ? { filelist: firstList.file, filelistBase: firstList.base }
    : { filelists, ...(commandLineInputs && { traceArguments }) };
  return {
    build: { program: "vcs", args: relocated },
    dvsimBuild: { log, cwd, ...listEvidence, sources },
  };
}

export async function stageDvsimVcsFilelists(
  filelists: readonly DvsimVcsFilelist[],
  cwd: string,
  sources: string | undefined,
  destination: string,
  operation: AbortSignal,
  environment: NodeJS.ProcessEnv,
  traceArguments?: readonly string[],
) {
  const active = new Set<string>();
  let lists = 0;
  const combined = filelists.length !== 1 || traceArguments !== undefined;
  const maximumInputs = combined ? filelistLimit - 1 : filelistLimit;
  const output = dirname(destination);
  const pathOptions = new Set(["-I", "-y", "-v", "-P", "-libmap"]);
  const valueOptions = new Set(["-top", "-work", "-D", "-CFLAGS", "-LDFLAGS", "-cc", "-cpp", "-cm", "-cm_name"]);
  const expandPath = (name: string) => name.replace(
    /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g,
    (token, braced: string, bare: string) => {
      const value = environment[braced ?? bare];
      return typeof value === "string" ? value : token;
    },
  );
  const inputPath = (name: string, base: string) => {
    const expanded = expandPath(name);
    return !expanded || /[$`]/.test(expanded) ? name : relocateInputPath(expanded, base, cwd, sources);
  };
  const encodeArgument = (value: string) => {
    if (/["\r\n]/.test(value)) throw Error("Unsupported character in a VCS filelist path.");
    return /\s/.test(value) ? '"' + value + '"' : value;
  };
  async function stage(file: string, base: string, target: string) {
    operation.throwIfAborted();
    if (++lists > maximumInputs || active.has(file)) throw Error("Cyclic or oversized DVsim VCS filelist expansion.");
    const info = await stat(file);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw Error("Invalid DVsim VCS filelist: " + file);
    active.add(file);
    try {
      const text = await readFile(file, { encoding: "utf8", signal: operation });
      const spans: [number, number][] = [];
      const args = filelistArguments(text, (start, end) => spans.push([start, end]));
      const updated = [...args];
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === "-f" || arg === "-F") {
          const name = args[index + 1];
          if (!name || /^[-+]/.test(name)) throw Error("Missing nested VCS filelist in " + file);
          const expanded = expandPath(name);
          if (/[$`]/.test(expanded)) {
            index++;
            continue;
          }
          const nested = resolve(base, expanded);
          const staged = resolve(output, "sources-" + (lists + 1) + ".f");
          await stage(nested, arg === "-F" ? dirname(nested) : base, staged);
          updated[index++] = "-f";
          updated[index] = staged;
        } else if (arg.startsWith("+incdir+")) {
          updated[index] = "+incdir+" + arg.slice(8).split("+").map(path => inputPath(path, base)).join("+");
        } else if (arg.startsWith("-I") && arg.length > 2) {
          updated[index] = "-I" + inputPath(arg.slice(2), base);
        } else if (arg === "-load" || arg === "-cm_dir" || coveragePathOptions.has(arg)) {
          const value = args[++index];
          if (!value || /^[-+]/.test(value)) throw Error("Missing value for " + arg + " in " + file);
          if (arg === "-load") {
            updated[index] = relocateVpiLoad(value, name => {
              const input = inputPath(name, base);
              return /[$`]/.test(input) ? input : resolve(output, input);
            });
          } else if (arg === "-cm_dir") {
            updated[index] = resolve(output, "simv.vdb");
          } else {
            updated[index] = relocateCoverageInput(arg, value, name => inputPath(name, base));
          }
        } else if (pathOptions.has(arg) || valueOptions.has(arg)) {
          const value = args[++index];
          if (value && pathOptions.has(arg)) updated[index] = inputPath(value, base);
        } else if (!/^[-+]/.test(arg) && /\.(?:sv|v|svh|vh|svi|vhd|vhdl|c|cc|cpp|cxx|o|a|so(?:\.\d+)*)$/i.test(expandPath(arg))) {
          updated[index] = inputPath(arg, base);
        }
      }
      let rewritten = "";
      let position = 0;
      for (const [index, [start, end]] of spans.entries()) {
        if (updated[index] === args[index]) continue;
        rewritten += text.slice(position, start) + encodeArgument(updated[index]);
        position = end;
      }
      await writeFile(target, rewritten + text.slice(position), { flag: "wx", mode: 0o600, signal: operation });
    } finally {
      active.delete(file);
    }
  }
  if (!combined) {
    const [{ file, base }] = filelists;
    await stage(file, base ?? cwd, destination);
    return;
  }
  const staged = [];
  for (const [index, { file, base }] of filelists.entries()) {
    const target = resolve(output, topFilelistName(index));
    await stage(file, base ?? cwd, target);
    staged.push("-f " + encodeArgument(target));
  }
  const lines = traceArguments?.map(arg =>
    /["'\s]/.test(arg) ? '"' + arg.replaceAll('"', '\\"') + '"' : arg,
  ) ?? staged;
  await writeFile(destination, lines.join("\n") + "\n", { flag: "wx", mode: 0o600, signal: operation });
}
