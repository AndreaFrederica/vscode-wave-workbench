// SPDX-License-Identifier: MPL-2.0
import { stat } from "node:fs/promises";
import { isMissingKdbDeclaration, type DesignSession } from "./kdb";
import { verifyVcsLibraryFile, type TraceBuildManifest } from "./rtl-build-verification";
import { traceSourceHash, waveformHash } from "./rtl-execution";
import { isParameterKind, type DesignPortLink, type Location } from "./shared/protocol";
import { vcsBuildIdentity, type VcsParameterSnapshot, type VcsVariableEntry } from "./vcs-build-identity";

function variableScopes(variables: Iterable<VcsVariableEntry>) {
  const witnesses = new Map<string, VcsVariableEntry>();
  const children = new Map<string, string[]>();
  for (const entry of variables) {
    const [name, , , , , depth] = entry;
    let scope = name.slice(0, name.lastIndexOf("."));
    for (let i = 0; i < depth; ++i) {
      const parent = scope.slice(0, scope.lastIndexOf("."));
      if (!witnesses.has(scope)) {
        witnesses.set(scope, entry);
        const items = children.get(parent) ?? [];
        items.push(scope);
        children.set(parent, items);
      }
      scope = parent;
    }
  }
  return { witnesses, children };
}

function indexSnapshot(snapshot: VcsParameterSnapshot) {
  const parameters = new Map(snapshot.entries.map(entry => [entry[0], entry]));
  const variables = new Map(snapshot.variables?.map(entry => [entry[0], entry]));
  const ports = new Map<string, { local: string; link: DesignPortLink }[]>();
  const endpoint = (name: string) => {
    const dot = name.lastIndexOf(".");
    return { instance: name.slice(0, dot), signal: name.slice(dot + 1) };
  };
  for (const [local, , , , , , , connections] of variables.values()) {
    if (!connections) continue;
    // An empty array proves a complete scan with no port connections.
    // Older captures and unsupported connection shapes have no such entry.
    if (!ports.has(local)) ports.set(local, []);
    for (const [formal, direction, file, line] of connections) {
      const [from, to] = direction === "input" ? [local, formal] : [formal, local];
      const link = { from: endpoint(from), to: endpoint(to), file, line };
      for (const name of [local, formal]) {
        const adjacent = ports.get(name) ?? [];
        adjacent.push({ local, link });
        ports.set(name, adjacent);
      }
    }
  }
  return { parameters, variables, ports, scopes: variableScopes(variables.values()) };
}

// Only immutable lookup tables can be shared across a walk. Each binding
// still checks its own run, source mappings and dirty editor documents.
const indexes = new WeakMap<VcsParameterSnapshot, ReturnType<typeof indexSnapshot>>();

export function vcsParameterIndex(snapshot: VcsParameterSnapshot) {
  let index = indexes.get(snapshot);
  if (!index) {
    index = indexSnapshot(snapshot);
    indexes.set(snapshot, index);
  }
  return index;
}

// Scope the elaborated values to this trace. Two open waveforms can share a
// cached KDB session while referring to different simulation runs.
export async function bindVcsParameters(
  design: DesignSession,
  manifest: TraceBuildManifest,
  waveform: string,
  sourcePath: (file: string) => string,
  dirtyFiles: ReadonlySet<string>,
): Promise<DesignSession | undefined> {
  const snapshot = manifest.runtime?.vcsParameters;
  if (!snapshot || design.kind !== "kdb" || !design.path.endsWith(".daidir")) return design;
  if (await waveformHash(waveform) !== manifest.waveformSha256) return;
  if (!manifest.vcs_trace_library ||
      (await verifyVcsLibraryFile(manifest.vcs_trace_library)).identity !== "matched") return;
  const executable = design.path.slice(0, -".daidir".length);
  const build = await vcsBuildIdentity(executable).catch(() => undefined);
  if (!build || build.programHash !== manifest.harnessSha256 ||
      JSON.stringify(build.buildLibraries) !== JSON.stringify(snapshot.buildLibraries)) return;
  const { parameters, variables, ports, scopes } = vcsParameterIndex(snapshot);
  const sources = new Map(manifest.files.map(file => [file.path, file.sha256]));
  const checked = new Map<string, Promise<boolean>>();
  async function matches(file: string, digest: string) {
    const info = await stat(file, { bigint: true });
    return info.isFile() && info.size <= 16n * 1024n * 1024n && await traceSourceHash(file, info) === digest;
  }
  async function validSource(file: string) {
    const path = sourcePath(file);
    const digest = sources.get(file);
    if (!digest || dirtyFiles.has(path)) return false;
    const key = path + "\0" + digest;
    let valid = checked.get(key);
    if (!valid) {
      valid = matches(path, digest).catch(() => false);
      checked.set(key, valid);
    }
    return valid;
  }
  async function lookup(fullname: string) {
    return design.resolve(fullname).catch(error => {
      if (!isMissingKdbDeclaration(error)) throw error;
      return undefined;
    });
  }
  async function generated(fullname: string, entry: VcsVariableEntry): Promise<Location | undefined> {
    const [name, file, line, , , depth, kind] = entry;
    if (!depth) return;
    const owner = name.split(".").slice(0, -depth - 1).join(".");
    const module = await lookup(owner);
    if (module?.kind !== "npiModule" || module.fullname !== owner ||
        !module.definitionFile || sourcePath(module.definitionFile) !== sourcePath(file)) return;
    const instance = fullname.slice(0, fullname.lastIndexOf("."));
    const location = { fullname, file, line, instance, module: module.module,
      definitionFile: module.definitionFile, definitionLine: module.definitionLine };
    const kinds = { net: "npiNet", enum: "npiEnumVar", reg: "npiReg", struct: "npiStructVar" };
    return name === fullname
      ? { ...location, kind: kinds[kind] }
      : { ...location, kind: "npiGenScope", vcsScopeWitness: name };
  }
  async function resolve(fullname: string): Promise<Location | undefined> {
    const parameter = parameters.get(fullname);
    const variable = variables.get(fullname);
    const witness = scopes.witnesses.get(fullname);
    const entry = parameter ?? variable ?? witness;
    if (!entry) return design.resolve(fullname);
    const record = await lookup(fullname);
    const [, file, line] = entry;
    if (record && (record.fullname !== fullname || record.line !== line ||
        !record.file || sourcePath(record.file) !== sourcePath(file))) return record;
    if (!await validSource(file)) return record;
    if (parameter && record && isParameterKind(record.kind)) {
      const [, , , bits, signed] = parameter;
      const kdb = record.parameterValue;
      const conflict = kdb && (kdb.bits !== bits || kdb.signed !== signed);
      return { ...record, parameterValue: { bits, signed, source: "vcs-vpi", ...(conflict && { kdbValue: kdb }) } };
    }
    if (!variable) return record ?? (witness && generated(fullname, witness));
    const target = record ?? await generated(fullname, variable);
    const [, , , width, outerRange, , kind] = variable;
    const allowed = kind === "struct"
      ? ["npiStructVar", "npiStructNet"]
      : ["npiNet", "npiReg", "npiEnumVar", "npiEnumNet", "npiPackedArrayVar", "npiPackedArrayNet"];
    if (!target || !allowed.includes(target.kind)) return record;
    const range = outerRange && Math.abs(outerRange[0] - outerRange[1]) + 1 === width
      ? outerRange : undefined;
    const kdbRange = target.packedRange;
    const conflict = range && kdbRange && (range[0] !== kdbRange[0] || range[1] !== kdbRange[1]);
    return {
      ...target,
      ...(range && { packedRange: range }),
      vcsVariable: { width, kind, ...(outerRange && { outerRange }), ...(conflict && { kdbRange }) },
    };
  }
  async function children(parent?: string, all?: boolean) {
    const additional = parent && scopes.children.get(parent);
    if (!all || !additional?.length) return design.children(parent, all);
    const records = await design.children(parent, all).catch(error => {
      if (!isMissingKdbDeclaration(error)) throw error;
      return [];
    });
    const known = new Set(records.map(record => record.fullname));
    const combined = records.slice();
    for (const name of additional) {
      if (known.has(name)) continue;
      const object = await resolve(name);
      if (object?.kind === "npiGenScope") combined.push(object);
    }
    return combined;
  }
  async function parent(fullname: string) {
    // KDB may omit an elaborated block entirely. Its verified VPI variable
    // still identifies the immediately enclosing scope of that block.
    if (scopes.witnesses.has(fullname) || variables.has(fullname)) {
      const record = await resolve(fullname);
      if (record?.instance && (record.vcsScopeWitness || record.vcsVariable) &&
          fullname.startsWith(record.instance + ".")) return record.instance;
    }
    return design.parent(fullname);
  }
  async function portLinks(instance: string, signal: string) {
    const name = instance + "." + signal;
    const observed = ports.get(name);
    if (!observed) return design.portLinks!(instance, signal);
    let missing: unknown;
    try {
      const links = await design.portLinks!(instance, signal);
      if (links.length || !observed.length) return links;
    } catch (error) {
      if (!(error instanceof Error) ||
          (error.message !== "KDB module not found" && error.message !== "KDB scope not found: " + instance))
        throw error;
      missing = error;
    }
    // Keep the original gap on backend errors, stale declarations, or an
    // incomplete list. A missing formal still needs KDB's own declaration.
    if (missing && (!(await resolve(instance))?.vcsScopeWitness ||
        !(await resolve(name))?.vcsVariable)) throw missing;
    for (const { local, link } of observed) {
      if (!(await resolve(local))?.vcsVariable || !await validSource(link.file)) {
        if (missing) throw missing;
        return [];
      }
    }
    return observed.map(({ link }) => link);
  }
  return Object.assign(Object.create(design), { resolve, children, parent },
    design.portLinks && ports.size ? { portLinks } : {});
}
