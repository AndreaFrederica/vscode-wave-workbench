// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { normalizeRtlTimescale } from "./shared/time";
import type { HdlSourceCompiler } from "./verification-uvm-history";

export interface SimulationManifest {
  schemaVersion: 1;
  filelist: string;
  workingDirectory: string;
  filelists: { path: string; fingerprint: string | null }[];
  sourceFingerprints: SimulationManifest["filelists"];
  libraryMaps?: string[];
  sources: { path: string; sha256?: string }[];
  compilationUnits?: string[][];
  compilationUnitOptions?: { defines?: string[]; include_dirs?: string[] }[];
  libraryFiles: { path: string; sha256?: string }[];
  sourceLibraries?: { path: string; name: string }[];
  resolvedLibraryFiles: string[];
  includeDirectories: string[];
  defines: string[];
  topModules: string[];
  parameterOverrides: string[];
  defaultTimescale?: string;
  vcsPli?: { table: string; library?: string; calls?: string[] }[];
  vcsTraceLibrary?: string;
  vcsMxVhdlOptions?: string;
  vcsMxVhdlWorkLibrary?: string;
  vcsMxVhdlEntity?: string;
  vcsMxVhdlElaborationOptions?: string;
  vcsMxVhdlElaborationFile?: string;
  vcsMxGmakeMakefile?: string;
  externalSystemCalls?: string[];
  unverifiedVcsParameterPaths?: string[];
  unsupported: string[];
}

function filelistFingerprint(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

// Include dependencies are discovered by VIDE after indexing. Avoid caching
// a project if any of those files may have changed while it was loading.
export async function indexedInputFingerprint(filename: string, started: number) {
  const info = await stat(filename, { bigint: true });
  if (info.ctimeMs >= BigInt(started)) return;
  return { path: filename, fingerprint: filelistFingerprint(info) };
}

export async function simulationInputFingerprint(filename: string) {
  let fingerprint: string | null;
  try {
    const info = await stat(filename, { bigint: true });
    if (info.isDirectory() && path.basename(filename) === "kdb.elab++") {
      // Verdi creates and removes .lock on every read-only open. Directory
      // timestamps therefore change when another viewer opens the same KDB.
      // The continuation guard fingerprints the database entries themselves.
      const names = (await readdir(filename)).filter((name) => name !== ".lock").sort();
      fingerprint = `${info.dev}:${info.ino}:` + JSON.stringify(names);
    } else {
      fingerprint = filelistFingerprint(info);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    fingerprint = null;
  }
  return { path: filename, fingerprint };
}

export async function simulationFilelistsCurrent(
  entries: SimulationManifest["filelists"],
) {
  for (let offset = 0; offset < entries.length; offset += 64) {
    const current = await Promise.all(
      entries
        .slice(offset, offset + 64)
        .map(
          async (entry) =>
            (await simulationInputFingerprint(entry.path)).fingerprint ===
            entry.fingerprint,
        ),
    );
    if (!current.every(Boolean)) return false;
  }
  return true;
}

export function filelistArguments(
  text: string,
  onArgument?: (start: number, end: number) => void,
) {
  const argumentsList: string[] = [];
  let token = "";
  let quote = "";
  let start = 0;
  const finish = (end: number) => {
    if (token) {
      argumentsList.push(token);
      onArgument?.(start, end);
    }
    token = "";
  };
  for (let index = 0; index < text.length; index++) {
    const current = text[index];
    if (!token && !quote) start = index;
    if (quote) {
      if (current === quote) quote = "";
      else if (current === "\\" && text[index + 1] === quote)
        token += text[++index];
      else token += current;
    } else if (
      current === '"' ||
      (current === "'" &&
        !(
          /[\d=]$/.test(token) &&
          /^(?:s?[bohd][0-9a-fxz?_]|[01xz](?=\s|$))/i.test(
            text.slice(index + 1, index + 4),
          )
        ))
    ) {
      quote = current;
    } else if (/\s/.test(current)) {
      finish(index);
    } else if (!token && (current === "#" || text.startsWith("//", index))) {
      const end = text.indexOf("\n", index);
      if (end < 0) break;
      index = end;
    } else if (!token && text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) throw Error("Unterminated comment in simulation filelist.");
      index = end + 1;
    } else {
      token += current;
    }
  }
  if (quote) throw Error("Unterminated quote in simulation filelist.");
  finish(text.length);
  return argumentsList;
}

function vcsRebuildArguments(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  if (
    lines[0] !== "#!/bin/sh -e" ||
    lines.slice(1).some((line) => line && !line.startsWith("#") && !/^(?:vcs|g?make)\s+/.test(line))
  )
    return undefined;
  const command = [...lines].reverse().find(line => /^vcs\s+/.test(line));
  if (!command) return undefined;
  const commandText = command.replace(/^vcs\s+/, "").replace(/\s+2>&1$/, "");
  try {
    return filelistArguments(commandText);
  } catch {
    return undefined;
  }
}

async function readVcsMetadata(filename: string) {
  try {
    const attributes = await stat(filename, { bigint: true });
    return {
      text:
        attributes.isFile() && attributes.size <= 1024n * 1024n
          ? await readFile(filename, "utf8")
          : undefined,
      fingerprint: filelistFingerprint(attributes),
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { fingerprint: null };
    if (code === "ENOTDIR" || code === "EACCES") return undefined;
    throw error;
  }
}

function vcsPliCalls(text: string) {
  const calls = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const name = /^\s*(\$[A-Za-z_][\w$]*)\s/.exec(line)?.[1];
    if (name && /\bcall\s*=/.test(line)) calls.add(name);
    if (calls.size === 512) break;
  }
  return [...calls];
}

function vcsDesignMetadata(text: string) {
  const [header, ...lines] = text.split(/\r?\n/);
  if (header !== "rc file Version 1.0") return undefined;
  const design = lines.indexOf("[Design]");
  if (design === -1) return undefined;
  const attributes = new Map<string, string>();
  for (const line of lines.slice(design + 1)) {
    if (line.startsWith("[")) break;
    const field = /^(COMPILE_PATH|TOP)=(.*)$/.exec(line);
    if (!field) continue;
    if (attributes.has(field[1])) return undefined;
    attributes.set(field[1], field[2]);
  }
  const directory = attributes.get("COMPILE_PATH");
  const tops = attributes.get("TOP")?.trim().split(/\s+/);
  return {
    workingDirectory:
      directory && path.isAbsolute(directory) && !directory.includes("\0")
        ? path.resolve(directory)
        : undefined,
    topModules: tops?.every((name) => /^[A-Za-z_][\w$]*$/.test(name))
      ? tops
      : undefined,
  };
}

interface VcsRebuildInputs {
  args: string[];
  inputs: SimulationManifest["filelists"];
  topModules?: string[];
}

export async function discoverVcsRebuild(database: string) {
  database = await realpath(database).catch(() => path.resolve(database));
  if (!database.endsWith(".daidir")) return undefined;
  const rebuildName = (await stat(path.join(database, "vcs_rebuild")).catch(() => undefined))
    ? "vcs_rebuild" : "vcsmx_rebuild";
  const filelist = path.join(database, rebuildName);
  const metadataPath = path.join(database, "simv.kdb");
  const [command, metadata] = await Promise.all([
    readVcsMetadata(filelist),
    readVcsMetadata(metadataPath),
  ]);
  const args = command?.text && vcsRebuildArguments(command.text);
  if (!args) return undefined;
  const outputIndex = args.lastIndexOf("-o");
  const output = outputIndex === -1 ? "simv" : args[outputIndex + 1];
  if (!output || /^[+-]/.test(output)) return undefined;
  const expected = database.slice(0, -".daidir".length);
  const design = metadata?.text ? vcsDesignMetadata(metadata.text) : undefined;
  let directory = design?.workingDirectory;
  if (!directory || path.resolve(directory, output) !== expected) {
    if (path.isAbsolute(output)) return undefined;
    directory = path.dirname(database);
    while (path.resolve(directory, output) !== expected) {
      const parent = path.dirname(directory);
      if (directory === parent) return undefined;
      directory = parent;
    }
  }
  const rebuild: VcsRebuildInputs = {
    args,
    inputs: [{ path: filelist, fingerprint: command.fingerprint }],
    topModules: design?.topModules,
  };
  if (metadata)
    rebuild.inputs.push({
      path: metadataPath,
      fingerprint: metadata.fingerprint,
    });
  return { filelist, workingDirectory: directory, rebuild };
}

function vcsSourceInventoryLines(text: string) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).flatMap(raw => {
    let activeQuote = "";
    let escaped = false;
    let end = raw.length;
    for (let index = 0; index < raw.length; index++) {
      const character = raw[index];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (activeQuote && character === "\\") {
        escaped = true;
        continue;
      }
      if ((character === '"' || character === "'") &&
          (activeQuote || index === 0 || /\s/.test(raw[index - 1]))) {
        activeQuote = activeQuote === character ? "" : activeQuote || character;
        continue;
      }
      const comment = character === "#" || character === ";" ||
        (character === "/" && raw[index + 1] === "/");
      if (!activeQuote && comment && (index === 0 || /\s/.test(raw[index - 1]))) {
        end = index;
        break;
      }
    }
    const line = raw.slice(0, end).trim();
    if (!line || line.startsWith("#") || line.startsWith("//") || line.startsWith(";"))
      return [];
    const quote = line[0];
    if ((quote === '"' || quote === "'") && line.at(-1) === quote) {
      const value = line.slice(1, -1)
        .replaceAll("\\" + quote, quote)
        .replaceAll("\\\\", "\\");
      return value ? [value] : [];
    }
    return [line.replace(/\\([\\\s#;])/g, "$1")];
  });
}

function generatedCString(text: string | undefined, field: string) {
  if (!text) return undefined;
  const escapedField = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(
    `strcpy\\s*\\(\\s*s->${escapedField}\\s*,\\s*\"((?:\\\\.|[^\"\\\\])*)\"\\s*\\)`,
  ));
  return match?.[1].replaceAll("\\\\", "\\").replaceAll('\\"', '"');
}

function generatedGmakeMakefile(text: string | undefined) {
  if (!text) return undefined;
  return text.match(/(?:^|\n)\s*gmake\s+-f\s+(?:'([^']+)'|"([^"]+)"|(\S+))/)?.slice(1).find(Boolean);
}

function generatedOptionValue(text: string | undefined, option: string) {
  if (!text) return undefined;
  const escaped = option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(
    `(?:^|\\s)${escaped}\\s+(?:'([^']*)'|"((?:\\\\.|[^"\\\\])*)"|(\\S+))`,
  ));
  return match?.slice(1).find(Boolean)?.replaceAll("\\\\", "\\").replaceAll('\\"', '"');
}

function decodeVcsSourceInventory(raw: Buffer) {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe)
    return new TextDecoder("utf-16le", { fatal: true }).decode(raw.subarray(2));
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff)
    return new TextDecoder("utf-16be", { fatal: true }).decode(raw.subarray(2));
  return new TextDecoder("utf-8", { fatal: true }).decode(raw);
}

export async function readVcsSourceInventory(
  rebuildFile: string,
  workingDirectory: string,
) {
  type InventoryEntry = { path: string; fingerprint: string | null; text?: string; invalidEncoding?: boolean; parsedVhdl?: string[] };
  const directory = path.join(path.dirname(rebuildFile), "debug_dump");
  const names = (await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT" || error.code === "EACCES") return [];
    throw error;
  }))
    .filter(entry => entry.isFile() && /^src_files_[A-Za-z0-9_]+$/.test(entry.name))
    .map(entry => entry.name)
    .sort();
  const metadata: InventoryEntry[] = await Promise.all(names.map(async name => {
    const filename = path.join(directory, name);
    const info = await readVcsMetadata(filename);
    if (info.text === undefined) return { path: filename, ...info };
    try {
      const raw = await readFile(filename);
      return { path: filename, ...info, text: decodeVcsSourceInventory(raw) };
    } catch (error) {
      if (error instanceof TypeError) {
        const raw = await readFile(filename);
        const decoder = new TextDecoder("utf-8", { fatal: true });
        const lines: string[] = [];
        let start = 0;
        for (let index = 0; index <= raw.length; index++) {
          if (index !== raw.length && raw[index] !== 10) continue;
          try {
            lines.push(decoder.decode(raw.subarray(start, index)));
          } catch {
            lines.push("");
          }
          start = index + 1;
        }
        return { path: filename, ...info, text: lines.join("\n"), invalidEncoding: true };
      }
      throw error;
    }
  }));
  const inputs = metadata.filter(entry => entry.fingerprint !== null);
  const inputPaths = new Set(inputs.map(entry => entry.path));
  const addGeneratedInput = async (filename: string) => {
    if (inputPaths.has(filename)) return undefined;
    const entry = await readVcsMetadata(filename);
    if (entry.fingerprint === null) return undefined;
    inputPaths.add(filename);
    inputs.push({ path: filename, ...entry });
    return entry.text;
  };
  if (path.basename(rebuildFile) === "vcsmx_rebuild" && !names.includes("src_files_vhdl")) {
    for (const logName of ["vhdlan.log", "sim.log"]) {
      const log = path.join(workingDirectory, logName);
      const logMetadata = await readVcsMetadata(log);
      const parsed = logMetadata.text === undefined ? [] :
        [...logMetadata.text.matchAll(/^Parsing design file ['"]([^'"]+)['"]\s*$/gm)]
          .map(match => match[1]).filter(source => /\.(?:vhd|vhdl)$/i.test(source));
      if (parsed.length && logMetadata.fingerprint !== null) {
        inputs.push({ path: log, ...logMetadata, parsedVhdl: parsed });
        break;
      }
    }
  }
  let vhdlOptions: string | undefined;
  let vhdlWorkLibrary: string | undefined;
  let vhdlEntity: string | undefined;
  let vhdlElaborationOptions: string | undefined;
  let vhdlElaborationFile: string | undefined;
  let gmakeMakefile: string | undefined;
  if (path.basename(rebuildFile) === "vcsmx_rebuild") {
    const source = path.join(workingDirectory, "csrc", "vh", "scscomm.c");
    const metadataEntry = await readVcsMetadata(source);
    if (metadataEntry.fingerprint !== null) {
      vhdlOptions = generatedCString(metadataEntry.text, "VhdlOptions");
      vhdlWorkLibrary = generatedCString(metadataEntry.text, "worklibPath");
      vhdlEntity = generatedCString(metadataEntry.text, "entityName");
      vhdlElaborationOptions = generatedCString(metadataEntry.text, "ElaborationOptions");
      const elaborationFile = generatedOptionValue(vhdlOptions, "-elaboration_options");
      if (elaborationFile) {
        const resolved = path.resolve(workingDirectory, elaborationFile);
        if (await readVcsMetadata(resolved).then(({ fingerprint }) => fingerprint !== null)) {
          vhdlElaborationFile = resolved;
          await addGeneratedInput(resolved);
        }
      }
      inputs.push({ path: source, ...metadataEntry });
      inputPaths.add(source);
    }
    const command = await addGeneratedInput(path.join(path.dirname(rebuildFile), ".elabcomCmd"));
    gmakeMakefile = generatedGmakeMakefile(command);
    if (gmakeMakefile) {
      await addGeneratedInput(path.resolve(workingDirectory, gmakeMakefile));
      if (!inputPaths.has(path.resolve(workingDirectory, gmakeMakefile)))
        await addGeneratedInput(path.join(path.dirname(rebuildFile), gmakeMakefile));
    }
    await addGeneratedInput(path.join(workingDirectory, "csrc", "vh", "sc_filelist"));
    await addGeneratedInput(path.join(workingDirectory, "csrc", "Makefile"));
    await addGeneratedInput(path.join(path.dirname(rebuildFile), "scsim.db.dir", "snps_setup.map"));
  }
  const invalidEncoding = inputs.filter(entry => ("invalidEncoding" in entry && entry.invalidEncoding) || entry.text?.includes("\uFFFD"))
    .map(entry => entry.path);
  const sources = inputs.filter(entry => entry.text !== undefined)
    .flatMap(entry => [...vcsSourceInventoryLines(entry.text!), ...(entry.parsedVhdl ?? [])]);
  return {
    input: inputs[0] && { path: inputs[0].path, fingerprint: inputs[0].fingerprint },
    inputs: inputs.map(({ path: filename, fingerprint }) => ({ path: filename, fingerprint })),
    invalidEncoding,
    vhdlOptions,
    vhdlWorkLibrary,
    vhdlEntity,
    vhdlElaborationOptions,
    vhdlElaborationFile,
    gmakeMakefile,
    files:
      sources.length &&
      sources.length <= 16384 &&
      sources.every(
        (source) => source.trim().length > 0 && !source.includes("\0"),
      )
        ? [...new Set(sources.map((source) => path.resolve(workingDirectory, source)))].sort()
        : [],
  };
}

function libraryMapRules(
  text: string,
  filename: string,
  diagnostics: Set<string>,
) {
  const tokens =
    text
      .match(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|[,;]|[^\s",;]+/g)
      ?.filter((token) => !token.startsWith("//") && !token.startsWith("/*")) ??
    [];
  const rules: { name: string; pattern: string; priority: number }[] = [];
  for (let index = 0; index < tokens.length; ) {
    const declaration = tokens[index++];
    if (declaration === "config") {
      const end = tokens.indexOf("endconfig", index);
      if (end < 0)
        diagnostics.add("Unterminated configuration block in " + filename);
      index = end < 0 ? tokens.length : end + 1;
      continue;
    }
    const declarationEnd = tokens.indexOf(";", index);
    const operands = tokens.slice(
      index,
      declarationEnd < 0 ? undefined : declarationEnd,
    );
    index = declarationEnd < 0 ? tokens.length : declarationEnd + 1;
    const [name, ...paths] = operands;
    if (
      declaration !== "library" ||
      declarationEnd < 0 ||
      !/^[A-Za-z_][\w$]*$/.test(name ?? "") ||
      !paths.length ||
      paths.length % 2 === 0 ||
      !paths.every((token, i) =>
        i % 2 ? token === "," : token !== "," && !token.startsWith("-"),
      )
    ) {
      diagnostics.add(
        "Unsupported library map declaration " +
          declaration +
          " in " +
          filename,
      );
      continue;
    }
    for (const token of paths.filter((_, i) => i % 2 === 0)) {
      const spec = token.startsWith('"')
        ? token.slice(1, -1).replace(/\\"/g, '"')
        : token;
      const directory = spec.endsWith("/");
      const pattern = path.posix.normalize(spec).replace(/\/$/, "") || "/";
      rules.push({
        name,
        pattern,
        priority: directory
          ? 2
          : /[*?]/.test(path.posix.basename(pattern))
            ? 1
            : 0,
      });
    }
  }
  return rules;
}

function libraryPatternMatches(file: string, pattern: string) {
  let source = 0;
  let rule = 0;
  let star = -1;
  let retry = 0;
  while (source < file.length) {
    if (pattern[rule] === "*") {
      star = rule++;
      retry = source;
    } else if (pattern[rule] === "?" || pattern[rule] === file[source]) {
      rule++;
      source++;
    } else if (star >= 0) {
      rule = star + 1;
      source = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[rule] === "*") rule++;
  return rule === pattern.length;
}

export interface ElaboratedLibrarySources {
  kind: "verilator" | "kdb";
  files: () => readonly string[] | Promise<readonly string[]>;
}

export async function readSimulationFilelist(
  filename: string,
  workingDirectory: string,
  librarySources?: ElaboratedLibrarySources,
  rebuild?: VcsRebuildInputs,
  sourceSpellings?: Map<string, string | null>,
  includeSpellings?: Map<string, string | null>,
  sourceCompiler?: HdlSourceCompiler,
  sourceEnvironment?: Readonly<Record<string, string>>,
) {
  const manifest: SimulationManifest = {
    schemaVersion: 1,
    filelist: path.resolve(filename),
    workingDirectory: path.resolve(workingDirectory),
    filelists: [],
    sourceFingerprints: [],
    sources: [],
    libraryFiles: [],
    resolvedLibraryFiles: [],
    includeDirectories: [],
    defines: [],
    topModules: [],
    parameterOverrides: [],
    unsupported: [],
  };
  const vcsInventory = rebuild
    ? await readVcsSourceInventory(
        rebuild.inputs.find(({ path: input }) =>
          /(?:^|\/)(?:vcs_rebuild|vcsmx_rebuild)$/.test(input),
        )?.path ?? filename,
        workingDirectory,
      )
    : undefined;
  const inventoryHdlFiles = vcsInventory?.files.filter((source) =>
    /\.(?:sv|v|vhd|vhdl)$/i.test(source),
  ) ?? [];
  const active = new Set<string>();
  const sourceHashes = new Map<string, string | undefined>();
  const diagnostics = new Set<string>();
  if (vcsInventory?.vhdlOptions) manifest.vcsMxVhdlOptions = vcsInventory.vhdlOptions;
  if (vcsInventory?.vhdlWorkLibrary) manifest.vcsMxVhdlWorkLibrary = vcsInventory.vhdlWorkLibrary;
  if (vcsInventory?.vhdlEntity) manifest.vcsMxVhdlEntity = vcsInventory.vhdlEntity;
  if (vcsInventory?.vhdlElaborationOptions) manifest.vcsMxVhdlElaborationOptions = vcsInventory.vhdlElaborationOptions;
  if (vcsInventory?.vhdlElaborationFile) manifest.vcsMxVhdlElaborationFile = vcsInventory.vhdlElaborationFile;
  if (vcsInventory?.gmakeMakefile) manifest.vcsMxGmakeMakefile = vcsInventory.gmakeMakefile;
  for (const filename of vcsInventory?.invalidEncoding ?? [])
    diagnostics.add("Invalid UTF-8 VCS source inventory " + filename);
  const parameterOptions: { flag: "-G" | "-pvalue+"; value: string }[] = [];
  const listedUnits: {
    files: SimulationManifest["sources"];
    includeDirectories: string[];
    defines: string[];
  }[] = [];
  let filesRead = 0;
  let singleUnit = false;
  let usesLibrarySearch = false;
  const libraryDirectories: string[] = [];
  const libraryExtensions = new Set<string>();

  function expandInputPath(argument: string, filelist?: string) {
    let missing = false;
    const expanded = argument.replace(
      /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\}|\(([A-Za-z_]\w*)\))/g,
      (_match, bare, braced, parenthesized) => {
        const name = bare ?? braced ?? parenthesized;
        if (parenthesized && sourceCompiler === "vcs") {
          if (filelist) diagnostics.add("VCS filelist does not expand $(...) in " + filelist);
          missing = true;
          return "";
        }
        const environment = sourceEnvironment ?? process.env;
        const value = Object.hasOwn(environment, name) ? environment[name] : undefined;
        if (value) return value;
        if (filelist) diagnostics.add("Missing path variable " + name + " in " + filelist);
        missing = true;
        return "";
      },
    );
    return missing ? undefined : expanded;
  }
  function resolveInputPath(argument: string, base: string, filelist: string) {
    const expanded = expandInputPath(argument, filelist);
    return expanded === undefined ? undefined : path.resolve(base, expanded);
  }

  let sourceCount = 0;
  const spelledPath = (name: string, prefix: string | null) => {
    const expanded = name.includes("$") && !sourceCompiler ? undefined : expandInputPath(name);
    if (expanded === undefined || expanded.includes("$")) return null;
    if (path.isAbsolute(expanded) || prefix === "") return expanded;
    return prefix === null ? null : prefix + "/" + expanded;
  };
  const recordSpelling = (map: Map<string, string | null> | undefined, absolute: string, name: string, prefix: string | null) => {
    if (!map) return;
    const spelling = spelledPath(name, prefix);
    const previous = map.get(absolute);
    map.set(absolute, previous === undefined || previous === spelling ? spelling : null);
  };
  let workLibrary = "work";
  const sourceLibraries = new Map<string, string>();
  const libraryMaps = new Map<string, string>();
  async function addVcsUvm(option: string) {
    // KDB records the library used at build time. Prefer that path when
    // analysis runs with another VCS version on PATH.
    const packages = inventoryHdlFiles.filter(file => path.basename(file) === "uvm_pkg.sv");
    const matching = packages.filter(file =>
      option === "uvm" || path.basename(path.dirname(file)) === option);
    const directory = matching.length === 1 ? path.dirname(matching[0]) :
      !packages.length && process.env.VCS_HOME && option !== "uvm"
        ? path.resolve(process.env.VCS_HOME, "etc", option)
        : undefined;
    if (!directory) return false;
    const header = path.join(directory, "uvm_macros.svh");
    const source = path.join(directory, "uvm_pkg.sv");
    const inputs = await Promise.all([source, header].map(simulationInputFingerprint));
    manifest.filelists.push(...inputs);
    if (inputs.some(input => input.fingerprint === null)) return false;
    if (!manifest.includeDirectories.includes(directory))
      manifest.includeDirectories.push(directory);
    if (!manifest.sources.some(file => file.path === source))
      await addSource(source, manifest.sources);
    return true;
  }

  async function addSource(
    source: string,
    files: SimulationManifest["sources"],
    library = workLibrary,
  ) {
    if (++sourceCount > 16384)
      throw Error("Simulation filelist expands to more than 16384 sources.");
    if (!sourceHashes.has(source)) {
      let hash: string | undefined;
      let fingerprint: string | null = null;
      try {
        const attributes = await stat(source, { bigint: true });
        fingerprint = filelistFingerprint(attributes);
        if (attributes.isFile() && attributes.size <= 16n * 1024n * 1024n)
          hash = createHash("sha256")
            .update(await readFile(source))
            .digest("hex");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!hash) diagnostics.add("Unread or missing source " + source);
      sourceHashes.set(source, hash);
      manifest.sourceFingerprints.push({ path: source, fingerprint });
    }
    files.push({
      path: source,
      sha256: sourceHashes.get(source),
    });
    const previous = sourceLibraries.get(source);
    if (previous && previous !== library)
      throw Error("Source appears in multiple named libraries " + source);
    sourceLibraries.set(source, library);
  }

  async function readList(
    filename: string,
    base: string,
    unit?: (typeof listedUnits)[number],
    prefix: string | null = null,
  ) {
    if (++filesRead > 128)
      throw Error(
        "Simulation filelist nesting or expansion exceeds 128 reads.",
      );
    const identity = await realpath(filename).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" || !active.size) throw error;
        return undefined;
      },
    );
    if (!identity) {
      manifest.filelists.push({ path: filename, fingerprint: null });
      diagnostics.add("Missing nested simulation filelist " + filename);
      return;
    }
    if (active.has(identity))
      throw Error("Cyclic simulation filelist " + filename);
    const buildCommand = active.size === 0 ? rebuild : undefined;
    active.add(identity);
    try {
      let args: string[];
      if (buildCommand) {
        args = buildCommand.args;
        manifest.filelists.push(...buildCommand.inputs);
        if (vcsInventory) manifest.filelists.push(...vcsInventory.inputs);
      } else {
        const attributes = await stat(identity, { bigint: true });
        if (!attributes.isFile() || attributes.size > 2n * 1024n * 1024n)
          throw Error("Simulation filelist is too large " + filename);
        manifest.filelists.push({
          path: filename,
          fingerprint: filelistFingerprint(attributes),
        });
        args = filelistArguments(await readFile(identity, "utf8"));
      }
      const preprocess = unit ?? manifest;
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        const option = (flag: string) => {
          const value = args[++index];
          if (!value || value.startsWith("-") || value.startsWith("+")) {
            throw Error("Missing value for " + flag + " in " + filename);
          }
          return value;
        };
        if (buildCommand && ["-o", "-l", "-Mdir", "-j"].includes(arg)) {
          option(arg);
        } else if (!unit && arg === "-ntb_opts") {
          const value = option(arg);
          if (!/^uvm(?:-1\.[12]|-ieee(?:-2020)?)?$/.test(value) || !(await addVcsUvm(value)))
            diagnostics.add(`${arg} ${value}`);
        } else if (!unit && ["-CFLAGS", "-LDFLAGS", "-Xcflags"].includes(arg)) {
          // The compiler/linker argument can itself start with -I or -D.
          // Passing it into the RTL preprocessor changes include resolution.
          const value = args[++index];
          if (!value) throw Error("Missing value for " + arg + " in " + filename);
          diagnostics.add(`${arg} ${value}`);
        } else if (buildCommand && ["-assert", "-xlrm"].includes(arg)) {
          diagnostics.add(`${arg} ${option(arg)}`);
        } else if (
          buildCommand &&
          (["-full64", "-64bit", "-kdb", "-sverilog", "-genid_db", "-nogenid_db"].includes(arg) ||
            /^-debug_(?:access|region)(?:\+.*)?$/.test(arg))
        ) {
          continue;
        } else if (buildCommand && arg === "-load") {
          const registration = option(arg);
          const match = /^(.+\.so):wave_workbench_register_vpi$/.exec(
            registration,
          );
          const linked = args[index + 1];
          if (match && linked?.endsWith(".so") && !manifest.vcsTraceLibrary) {
            const library = resolveInputPath(match[1], base, filename);
            if (
              library &&
              library === resolveInputPath(linked, base, filename)
            ) {
              manifest.vcsTraceLibrary = library;
              manifest.filelists.push(
                await simulationInputFingerprint(library),
              );
              index++;
              continue;
            }
          }
          diagnostics.add(arg);
          diagnostics.add(registration);
        } else if (!unit && arg.startsWith("-timescale=")) {
          const timescale = normalizeRtlTimescale(
            arg.slice("-timescale=".length),
          );
          if (timescale) manifest.defaultTimescale = timescale;
          else diagnostics.add(arg);
        } else if (!unit && arg === "-P") {
          const table = resolveInputPath(option(arg), base, filename);
          const library = /\.(?:a|o|so(?:\.\d+)*|dll|lib|dylib)$/i.test(
            args[index + 1] ?? "",
          )
            ? resolveInputPath(args[++index], base, filename)
            : undefined;
          if (table) {
            const metadata = await readVcsMetadata(table);
            if (metadata)
              manifest.filelists.push({
                path: table,
                fingerprint: metadata.fingerprint,
              });
            const calls = metadata?.text ? vcsPliCalls(metadata.text) : [];
            (manifest.vcsPli ??= []).push({
              table,
              library,
              ...(calls.length ? { calls } : {}),
            });
          }
        } else if (!unit && (arg === "-f" || arg === "-F")) {
          const name = option(arg);
          const nested = resolveInputPath(name, base, filename);
          if (!nested) continue;
          if (arg === "-F") {
            const spelled = spelledPath(name, prefix);
            const directory = spelled === null ? null : path.dirname(spelled);
            await readList(nested, path.dirname(nested), undefined,
              sourceCompiler && directory === "." ? "" : sourceCompiler ? directory : null);
          } else if (sourceCompiler === "vcs") {
            await readList(nested, base, undefined, prefix);
          } else {
            await readList(nested, manifest.workingDirectory, undefined, "");
          }
        } else if (!unit && arg === "-C") {
          const name = resolveInputPath(option(arg), base, filename);
          if (!name) continue;
          const entry = { files: [], includeDirectories: [], defines: [] };
          await readList(name, path.dirname(name), entry);
          if (entry.files.length) listedUnits.push(entry);
        } else if (arg.startsWith("+incdir+")) {
          for (const name of arg.slice(8).split("+").filter(Boolean)) {
            const directory = resolveInputPath(name, base, filename);
            if (directory) {
              preprocess.includeDirectories.push(directory);
              recordSpelling(includeSpellings, directory, name, prefix);
            }
          }
        } else if (arg === "-I" || arg.startsWith("-I")) {
          const name = arg.length === 2 ? option(arg) : arg.slice(2);
          const directory = resolveInputPath(name, base, filename);
          if (directory) {
            preprocess.includeDirectories.push(directory);
            recordSpelling(includeSpellings, directory, name, prefix);
          }
        } else if (arg.startsWith("+define+")) {
          preprocess.defines.push(...arg.slice(8).split("+").filter(Boolean));
        } else if (arg === "-D" || arg.startsWith("-D")) {
          preprocess.defines.push(
            arg.length === 2 ? option(arg) : arg.slice(2),
          );
        } else if (unit && arg === "--include-directory") {
          const name = option(arg);
          const directory = resolveInputPath(name, base, filename);
          if (directory) {
            unit.includeDirectories.push(directory);
            recordSpelling(includeSpellings, directory, name, prefix);
          }
        } else if (unit && arg === "--define-macro") {
          unit.defines.push(option(arg));
        } else if (
          unit &&
          (arg === "--library" || arg === "-f" || arg === "-F" || arg === "-C")
        ) {
          diagnostics.add(arg + " " + option(arg) + " in " + filename);
        } else if (unit && /^[+-]/.test(arg)) {
          diagnostics.add(arg + " in " + filename);
        } else if (arg === "-top" || arg === "--top-module") {
          manifest.topModules.push(option(arg));
        } else if (buildCommand && /^[A-Za-z_][\w$]*$/.test(arg)) {
          // VCS-MX accepts elaborated top names as positional arguments in
          // the final vcs command. They are not source files or diagnostics.
          manifest.topModules.push(arg);
        } else if (arg === "-G" || arg.startsWith("-G")) {
          parameterOptions.push({
            flag: "-G",
            value: arg === "-G" ? option(arg) : arg.slice(2),
          });
        } else if (arg === "--single-unit") {
          singleUnit = true;
        } else if (arg === "-v") {
          const name = option(arg);
          const source = resolveInputPath(name, base, filename);
          if (source && /\.(?:sv|v)$/i.test(source))
            await addSource(source, manifest.libraryFiles);
          else if (source) diagnostics.add("-v " + name);
        } else if (arg === "-y") {
          const name = option(arg);
          const directory = resolveInputPath(name, base, filename);
          if (!directory) continue;
          if (librarySources) {
            usesLibrarySearch = true;
            libraryDirectories.push(directory);
            if (librarySources.kind === "verilator")
              manifest.includeDirectories.push(directory);
          } else diagnostics.add("-y " + name);
        } else if (arg.startsWith("+libext+") && librarySources) {
          usesLibrarySearch = true;
          for (const extension of arg.slice(8).split("+"))
            if (extension) libraryExtensions.add(extension);
        } else if (arg === "-work" || arg === "--work") {
          workLibrary = option(arg);
        } else if (arg === "-libmap" || arg === "--libmap") {
          const argument = option(arg);
          const file = resolveInputPath(
            argument,
            manifest.workingDirectory,
            filename,
          );
          if (file) libraryMaps.set(argument, file);
        } else if (arg.startsWith("-pvalue+")) {
          parameterOptions.push({
            flag: "-pvalue+",
            value: arg === "-pvalue+" ? option(arg) : arg.slice(8),
          });
        } else if (/^[+-]/.test(arg)) {
          diagnostics.add(arg);
        } else {
          const source = resolveInputPath(arg, base, filename);
          if (!source) continue;
          if (!/\.(?:sv|v|svh|vh|svi|svp)$/i.test(source)) {
            diagnostics.add(arg);
            continue;
          }
          recordSpelling(sourceSpellings, source, arg, prefix);
          await addSource(
            source,
            unit?.files ?? manifest.sources,
            unit ? "work" : workLibrary,
          );
        }
      }
    } finally {
      active.delete(identity);
    }
  }

  await readList(manifest.filelist, manifest.workingDirectory, undefined, "");
  for (const source of inventoryHdlFiles) {
    if (!manifest.sources.some(({ path: current }) => current === source))
      await addSource(source, manifest.sources);
  }
  if (manifest.vcsTraceLibrary) diagnostics.delete("+vpi");
  if (rebuild?.topModules && !manifest.topModules.length)
    manifest.topModules.push(...rebuild.topModules);
  const selectedTops = new Set(manifest.topModules);
  const vcsParameters = new Map<string, number>();
  const unverifiedPaths = new Map<string, string>();
  for (const { flag, value } of parameterOptions) {
    if (flag === "-G" && /^[A-Za-z_][\w$]*=.+$/.test(value)) {
      manifest.parameterOverrides.push(value);
      continue;
    }
    if (flag === "-pvalue+") {
      const match =
        /^([A-Za-z_][\w$]*)\.((?:[A-Za-z_][\w$]*(?:\[-?\d+\])?\.)*[A-Za-z_][\w$]*)=(.+)$/.exec(
          value,
        );
      if (match && selectedTops.has(match[1])) {
        const [, top, parameterPath, expression] = match;
        const canonicalPath = parameterPath.replace(
          /\[(-?)0*(\d+)\]/g,
          (_, sign: string, digits: string) =>
            "[" + (digits === "0" ? "" : sign) + digits + "]",
        );
        const target =
          selectedTops.size === 1 && !parameterPath.includes(".")
            ? parameterPath
            : top + "." + canonicalPath;
        // VCS applies the last assignment, while Slang keeps the first.
        const index =
          vcsParameters.get(target) ?? manifest.parameterOverrides.length;
        vcsParameters.set(target, index);
        manifest.parameterOverrides[index] = target + "=" + expression;
        // VCS simulation accepts noncanonical indices, but its KDB elaboration
        // can ignore the corresponding override.
        if (parameterPath !== canonicalPath)
          unverifiedPaths.set(target, top + "." + parameterPath);
        else unverifiedPaths.delete(target);
        continue;
      }
    }
    diagnostics.add(flag + (flag === "-G" ? " " : "") + value);
  }
  if (unverifiedPaths.size) {
    manifest.unverifiedVcsParameterPaths = [...unverifiedPaths.values()];
    for (const [canonicalPath, path] of unverifiedPaths)
      diagnostics.add(
        "VCS KDB may omit parameter override " +
          path +
          " (normalized to " +
          canonicalPath +
          ")",
      );
  }
  if (singleUnit || listedUnits.length) {
    const roots = manifest.sources.map(({ path }) => path);
    const groups =
      singleUnit && roots.length ? [roots] : roots.map((file) => [file]);
    manifest.compilationUnits = groups.concat(
      listedUnits.map((entry) => entry.files.map(({ path }) => path)),
    );
    if (listedUnits.length) {
      manifest.compilationUnitOptions = [
        ...groups.map(() => ({})),
        ...listedUnits.map((unit) => ({
          defines: unit.defines,
          include_dirs: unit.includeDirectories,
        })),
      ];
      manifest.sources.push(...listedUnits.flatMap((unit) => unit.files));
    }
  }
  if (libraryMaps.size) {
    if (filesRead + libraryMaps.size > 128)
      throw Error(
        "Simulation filelist and library map expansion exceeds 128 reads.",
      );
    const rules = [];
    const maps = [...libraryMaps.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    manifest.libraryMaps = [];
    for (const [, file] of maps) {
      try {
        const identity = await realpath(file);
        const info = await stat(identity, { bigint: true });
        if (!info.isFile() || info.size > 2n * 1024n * 1024n)
          throw Error("Invalid or oversized library map " + file);
        manifest.filelists.push({
          path: file,
          fingerprint: filelistFingerprint(info),
        });
        if (/\.map$/i.test(file)) manifest.libraryMaps.push(file);
        else
          diagnostics.add(
            "VIDE requires a .map file for library-map source " + file,
          );
        const base = await realpath(path.dirname(file));
        for (const rule of libraryMapRules(
          await readFile(identity, "utf8"),
          file,
          diagnostics,
        ))
          rules.push({ ...rule, base });
        if (rules.length > 4096)
          throw Error("Library maps exceed 4096 file patterns.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        manifest.filelists.push({ path: file, fingerprint: null });
        diagnostics.add("Missing library map " + file);
      }
    }
    rules.sort((left, right) => left.priority - right.priority);
    for (const { path: file } of manifest.sources) {
      if (sourceLibraries.get(file) !== "work") continue;
      const absolute = await realpath(file).catch(() => file);
      const match = rules.find((rule) => {
        const relative = path
          .relative(rule.base, absolute)
          .split(path.sep)
          .join("/");
        return libraryPatternMatches(
          rule.priority === 2 ? path.posix.dirname(relative) : relative,
          rule.pattern,
        );
      });
      if (match) sourceLibraries.set(file, match.name);
    }
  }
  if (usesLibrarySearch && librarySources) {
    let elaboratedFiles: readonly string[] = [];
    try {
      elaboratedFiles = await librarySources.files();
    } catch {
      diagnostics.add(
        "Library source locations are unavailable from " +
          (librarySources.kind === "kdb" ? "VCS KDB" : "Verilator elaboration"),
      );
    }
    const canonical = (file: string) => realpath(file).catch(() => file);
    const loaded = new Set(
      await Promise.all([...sourceHashes.keys()].map(canonical)),
    );
    const directories = new Set(
      await Promise.all(
        (librarySources.kind === "kdb"
          ? libraryDirectories
          : [manifest.workingDirectory, ...manifest.includeDirectories]
        ).map(canonical),
      ),
    );
    for (const file of elaboratedFiles) {
      const identity = await canonical(file);
      if (loaded.has(identity)) continue;
      if (
        !directories.has(path.dirname(identity)) ||
        !/\.(?:sv|v)$/i.test(identity) ||
        (librarySources.kind === "kdb" &&
          libraryExtensions.size &&
          !libraryExtensions.has(path.extname(file)))
      ) {
        if (librarySources.kind === "verilator")
          diagnostics.add("Unmapped Verilator library source " + file);
        continue;
      }
      await addSource(file, manifest.libraryFiles, "work");
      loaded.add(identity);
      manifest.resolvedLibraryFiles.push(file);
    }
  }
  if (
    !(await simulationFilelistsCurrent([
      ...manifest.filelists,
      ...manifest.sourceFingerprints,
    ]))
  )
    throw Error(
      "The simulation inputs changed while the filelist was being read.",
    );
  if ([...sourceLibraries.values()].some((name) => name !== "work")) {
    manifest.sourceLibraries = [...sourceLibraries]
      .filter(([, name]) => name !== "work")
      .map(([path, name]) => ({ path, name }));
  }
  if (
    manifest.compilationUnits?.some(
      (unit) =>
        new Set(unit.map((file) => sourceLibraries.get(file) ?? "work")).size >
        1,
    )
  )
    throw Error("A compilation unit spans multiple named source libraries.");
  manifest.unsupported = [...diagnostics];
  const externalSystemCalls = [
    ...new Set(manifest.vcsPli?.flatMap(({ calls }) => calls ?? [])),
  ];
  if (externalSystemCalls.length)
    manifest.externalSystemCalls = externalSystemCalls;
  return manifest;
}

function compilationUnitOptionsLine(
  options: SimulationManifest["compilationUnitOptions"],
) {
  if (!options) return [];
  const entries = options.map(
    (unit) =>
      "{ defines = " +
      JSON.stringify(unit.defines ?? []) +
      ", include_dirs = " +
      JSON.stringify(unit.include_dirs ?? []) +
      " }",
  );
  return ["compilation_unit_options = [" + entries.join(", ") + "]"];
}

function sourceLibrariesLine(libraries: SimulationManifest["sourceLibraries"]) {
  return libraries?.length
    ? [
        "source_libraries = [" +
          libraries
            .map(
              ({ path, name }) =>
                "{ path = " +
                JSON.stringify(path) +
                ", name = " +
                JSON.stringify(name) +
                " }",
            )
            .join(", ") +
          "]",
      ]
    : [];
}

export function previewVideManifest(manifest: SimulationManifest) {
  const comment = (value: string) => value.replace(/[\r\n]/g, " ");
  const notes = [
    "# Generated from " + comment(manifest.filelist),
    "# Simulator working directory " + comment(manifest.workingDirectory),
    ...manifest.unsupported.map((message) => "# Unmapped " + comment(message)),
    ...(manifest.vcsPli ?? []).map(
      ({ table, library }) =>
        "# VCS PLI " + comment([table, library].filter(Boolean).join(" · ")),
    ),
    ...(manifest.vcsMxVhdlOptions ? ["# VCS-MX generated VHDL options " + comment(manifest.vcsMxVhdlOptions)] : []),
    ...(manifest.vcsMxVhdlWorkLibrary ? ["# VCS-MX VHDL work library " + comment(manifest.vcsMxVhdlWorkLibrary)] : []),
    ...(manifest.vcsMxVhdlEntity ? ["# VCS-MX VHDL entity " + comment(manifest.vcsMxVhdlEntity)] : []),
    ...(manifest.vcsMxVhdlElaborationOptions ? ["# VCS-MX elaboration options " + comment(manifest.vcsMxVhdlElaborationOptions)] : []),
    ...(manifest.vcsMxVhdlElaborationFile ? ["# VCS-MX elaboration options file " + comment(manifest.vcsMxVhdlElaborationFile)] : []),
    ...(manifest.vcsMxGmakeMakefile ? ["# VCS-MX generated gmake dependency " + comment(manifest.vcsMxGmakeMakefile)] : []),
  ];
  return notes.join("\n") + "\n\n" + traceVideManifest(manifest);
}

export function traceVideManifest(
  manifest: Pick<
    SimulationManifest,
    | "sources"
    | "compilationUnits"
    | "compilationUnitOptions"
    | "libraryFiles"
    | "libraryMaps"
    | "sourceLibraries"
    | "includeDirectories"
    | "defines"
    | "topModules"
    | "parameterOverrides"
    | "defaultTimescale"
    | "externalSystemCalls"
  >,
) {
  const entries = {
    source_files: manifest.sources.map(({ path }) => path),
    ...(manifest.compilationUnits
      ? { compilation_units: manifest.compilationUnits }
      : {}),
    ...(manifest.libraryFiles.length
      ? { library_files: manifest.libraryFiles.map(({ path }) => path) }
      : {}),
    ...(manifest.libraryMaps?.length
      ? { library_maps: manifest.libraryMaps }
      : {}),
    include_dirs: manifest.includeDirectories,
    defines: manifest.defines,
    top_modules: manifest.topModules,
    parameter_overrides: manifest.parameterOverrides,
    ...(manifest.defaultTimescale
      ? { default_timescale: manifest.defaultTimescale }
      : {}),
    ...(manifest.externalSystemCalls?.length
      ? { external_system_calls: manifest.externalSystemCalls }
      : {}),
  };
  return (
    Object.entries(entries)
      .map(([key, value]) => key + " = " + JSON.stringify(value))
      .concat(
        compilationUnitOptionsLine(manifest.compilationUnitOptions),
        sourceLibrariesLine(manifest.sourceLibraries),
      )
      .join("\n") + "\n"
  );
}

export function fallbackVideManifest(manifest: string, error: unknown) {
  const message = String(error);
  const field = /unknown field [`'](external_system_calls|default_timescale)[`']/i.exec(message)?.[1];
  if (!field || !manifest.includes(field + " = "))
    return;
  return manifest.replace(new RegExp("^" + field + " = .*\\r?\\n", "mi"), "");
}
