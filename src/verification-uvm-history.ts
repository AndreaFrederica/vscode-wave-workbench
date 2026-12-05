// SPDX-License-Identifier: MPL-2.0

import type { VerificationEvent } from "./verification-events";
import { codeOnly } from "./rtl-selection";

export interface UvmHistoryStream {
  kind: "phase" | "objection" | "factory" | "component";
  subject: string;
  phaseId?: string;
}

export const uvmComponentCreationStream = "$trans_root.UVM.HIER_TRACE.SNPS_COMP_TRACE";
export const uvmComponentObjectIdStream = "$trans_root.UVM.HIER_TRACE.COMP_OBJID";

export const uvmSequenceMethods = [
  "start", "pre_start", "pre_body", "body", "start_item",
  "pre_do", "mid_do", "post_do", "post_body", "post_start",
] as const;

export interface UvmLiveSequence {
  path: string;
  identity: string;
  name: string;
  state: string;
  parent?: string;
  sequencer?: string;
  variablesReference: number;
  pause: number;
  thread?: number;
  runtimeId?: string;
}

export interface UvmSequenceThreadEvent {
  phase: "start" | "body" | "end";
  tick: string;
  scale: string;
  thread: number;
  object: string;
  name: string;
  pass: number;
}

export interface UvmLiveSequenceCatalog {
  sequences: UvmLiveSequence[];
  inspected: number;
  truncated: boolean;
  unavailable: number;
  arrayElements: number;
  associativeArrays: number;
  tick: string;
  scale: string;
}

export function vcsSequenceClass(identity: string) {
  return /^\\?(.+) @\d+$/.exec(identity)?.[1];
}

export const uvmSequenceStates = new Map([
  [1, "Created"], [2, "Pre-start"], [4, "Pre-body"], [8, "Body"], [16, "Post-body"],
  [32, "Post-start"], [64, "Ended"], [128, "Stopped"], [256, "Finished"],
]);

export interface RecordedUvmSequence {
  kind: "sequence" | "item";
  className: string;
  objectId: string;
  runtimeId: string;
  sequencer: string;
  sequencerId: string;
  phase?: string;
}

export function recordedUvmSequence(
  stream: string,
  attributes: NonNullable<VerificationEvent["attributes"]>,
): RecordedUvmSequence | undefined {
  const identity = (value: unknown) => typeof value === "string" ?
    /^\\?(.+?) @(\d+) \(@(\d+)\)$/.exec(value) : undefined;
  const object = identity(attributes.snps_object_id);
  const sequencer = identity(attributes.sequencer_type);
  if (!object || !sequencer || !stream.startsWith("$trans_root.")) return;
  const phase = attributes.starting_phase;
  if (typeof phase !== "string" && attributes.parent_sequence === undefined) return;
  return {
    kind: typeof phase === "string" ? "sequence" : "item",
    className: object[1],
    objectId: object[2],
    runtimeId: object[3],
    sequencer: stream.slice("$trans_root.".length),
    sequencerId: sequencer[2],
    ...(typeof phase === "string" && phase !== "N/A" && { phase }),
  };
}

export function recordedUvmSequenceRows(
  events: readonly VerificationEvent[],
  relations: readonly { master: string; slave: string; name: string }[],
  compare?: (left: VerificationEvent, right: VerificationEvent) => number,
) {
  const nodes = new Map(events.flatMap(event => event.uvmSequence && event.nativeTransaction && event.nativeTime
    ? [[event.nativeTransaction.id, event] as const] : []));
  const parents = new Map<string, Set<string>>();
  for (const { master, slave, name } of relations) {
    if (name !== "parent-child" || master === slave || !nodes.has(slave)) continue;
    const candidates = parents.get(slave) ?? new Set<string>();
    candidates.add(master);
    parents.set(slave, candidates);
  }
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  const ordered = [...nodes].sort(([, a], [, b]) => {
    const byAttribute = compare?.(a, b);
    if (byAttribute) return byAttribute;
    const delta = sequenceTime(a, "start")! - sequenceTime(b, "start")!;
    return delta < 0n ? -1 : delta > 0n ? 1 : a.record - b.record;
  });
  for (const [id] of ordered) {
    const candidates = parents.get(id);
    const parent = candidates?.size === 1 ? candidates.values().next().value : undefined;
    if (parent === undefined || nodes.get(parent)?.uvmSequence?.kind !== "sequence") {
      roots.push(id);
      continue;
    }
    const siblings = children.get(parent) ?? [];
    siblings.push(id);
    children.set(parent, siblings);
  }
  const seen = new Set<string>();
  const rows: { event: VerificationEvent; depth: number; parentUnavailable: boolean }[] = [];
  // Visit disconnected components too, including malformed cycles.
  for (const id of [...roots, ...ordered.map(([id]) => id)]) {
    const pending = [{ id, depth: 0 }];
    while (pending.length) {
      const row = pending.pop()!;
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const event = nodes.get(row.id)!;
      rows.push({ event, depth: row.depth, parentUnavailable: row.depth === 0 &&
        (parents.has(row.id) || event.attributes?.parent_sequence !== undefined) });
      const nested = children.get(row.id) ?? [];
      for (let index = nested.length - 1; index >= 0; index--)
        pending.push({ id: nested[index], depth: row.depth + 1 });
    }
  }
  return rows;
}

function sequenceTime(event: VerificationEvent, boundary: "start" | "end") {
  const time = event.nativeTime;
  const tick = time?.[boundary];
  if (time && tick !== undefined) return BigInt(tick) * BigInt(time.scaleFs);
}

export const uvmSequenceSortColumns = [
  "Name", "Object ID", "Begin Time", "End Time", "Phase", "Thread", "Sequencer", "Sequencer ID",
] as const;

export function compareUvmSequences(
  column: typeof uvmSequenceSortColumns[number],
  descending: boolean,
  bodyThreads?: ReadonlyMap<VerificationEvent, number>,
) {
  function value(event: VerificationEvent): string | bigint | undefined {
    const sequence = event.uvmSequence!;
    switch (column) {
      case "Name": return event.message;
      case "Object ID": return BigInt(sequence.objectId);
      case "Begin Time": return sequenceTime(event, "start");
      case "End Time": return sequenceTime(event, "end");
      case "Phase": return sequence.phase;
      case "Thread": {
        const thread = bodyThreads?.get(event);
        return thread === undefined ? undefined : BigInt(thread);
      }
      case "Sequencer": return sequence.sequencer;
      case "Sequencer ID": return BigInt(sequence.sequencerId);
    }
  }
  return (left: VerificationEvent, right: VerificationEvent) => {
    const a = value(left), b = value(right);
    if (a === undefined) return b === undefined ? 0 : 1;
    if (b === undefined) return -1;
    const comparison = typeof a === "bigint" && typeof b === "bigint"
      ? (a < b ? -1 : a > b ? 1 : 0)
      : String(a).localeCompare(String(b));
    return descending ? -comparison : comparison;
  };
}

export function recordedUvmClassDeclarations(source: string, qualifiedClass: string, enclosing: readonly string[] = []) {
  const scope = enclosing.map(name => ({ kind: "", name }));
  const offsets: number[] = [];
  for (const token of scanUvmClassSource(source, qualifiedClass, scope, new Map()))
    if (!("file" in token)) offsets.push(token.offset);
  return offsets;
}

type ClassScope = { kind: string; name: string };
type MacroParameter = { name: string; defaultValue?: string };
type MacroDefinition = { body: string; parameters?: MacroParameter[] };
type ClassMacro = Map<string, MacroDefinition>;
export type HdlSourceCompiler = "vcs" | "verilator";
type MacroLocation = { file?: string; firstLine: number; lastLine: number; compiler?: HdlSourceCompiler };
const classToken = /(?:^|\n)[ \t]*(`(?:ifdef|ifndef|elsif|else|endif|define|undef|undefineall|include|line)\b)(?:[^\\\r\n]|\\[^\r\n]|\\\r?\n)*|\b(?:typedef\s+class|virtual\s+interface)\b|\b(endclass|endpackage|endmodule|endinterface|endprogram)\b|\b(module|program|package|interface\s+class|interface|class)\s+(?:(?:automatic|static)\s+)?(`?[A-Za-z_$][\w$]*)|(`[A-Za-z_$][\w$]*)/g;

function macroArguments(source: string, start: number) {
  const open = /^[ \t]*\(/.exec(source.slice(start));
  if (!open) return;
  let offset = start + open[0].length;
  const arguments_: string[] = [];
  const closing = [")"];
  const tokens = /"(?:\\.|[^"\\])*"|[()[\]{},]/g;
  tokens.lastIndex = offset;
  for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
    const token = match[0];
    if (token === "(" || token === "[" || token === "{") {
      closing.push(token === "(" ? ")" : token === "[" ? "]" : "}");
    } else if (token === closing.at(-1)) {
      closing.pop();
      if (!closing.length) {
        const value = source.slice(offset, match.index).trim();
        if (value || arguments_.length) arguments_.push(value);
        return { arguments: arguments_, end: match.index + 1 };
      }
    } else if (token === "," && closing.length === 1) {
      arguments_.push(source.slice(offset, match.index).trim());
      offset = match.index + 1;
    }
  }
}

function expandClassMacro(value: string, macros: ClassMacro, expanded: ReadonlySet<string> = new Set()): string {
  value = value.trim();
  const name = /^`([A-Za-z_$][\w$]*)/.exec(value)?.[1];
  if (!name) return value;
  const macro = macros.get(name);
  if (expanded.has(name) || expanded.size >= 32 || !macro) return "";
  const chain = new Set(expanded).add(name);
  const start = name.length + 1;
  if (!macro.parameters) return value.length === start ? expandClassMacro(macro.body, macros, chain) : "";
  const invocation = macroArguments(value, start);
  if (!invocation || invocation.end !== value.length || invocation.arguments.length > macro.parameters.length) return "";
  const replacements = new Map<string, string>();
  for (const [index, parameter] of macro.parameters.entries()) {
    const argument = invocation.arguments[index] || parameter.defaultValue;
    if (argument === undefined) return "";
    replacements.set(parameter.name, expandClassMacro(argument, macros, chain));
  }
  const body = macro.body.replace(/[A-Za-z_$][\w$]*/g, word => replacements.get(word) ?? word)
    .replaceAll("``", "").replaceAll('`"', '"');
  return expandClassMacro(body, macros, chain);
}

function expandHdlMacro(
  source: string, start: number, name: string, macros: ClassMacro, active: ReadonlySet<string> = new Set(),
  budget = { remaining: 1024 * 1024 },
  locate?: (end: number) => MacroLocation,
): { text: string; end: number } | undefined {
  let end = start + name.length + 1;
  if (locate && (name === "__LINE__" || name === "__FILE__")) {
    const { file, firstLine, lastLine, compiler } = locate(end);
    if (name === "__FILE__") return file !== undefined ? { text: JSON.stringify(file), end } : undefined;
    if (firstLine === lastLine || compiler === "vcs") return { text: String(firstLine), end };
    if (compiler === "verilator") return { text: String(lastLine), end };
    return;
  }
  const macro = macros.get(name);
  if (!macro || active.has(name) || active.size >= 32) return;
  budget.remaining -= macro.body.length + name.length + 1;
  if (budget.remaining < 0) return;
  const chain = new Set(active).add(name);
  const invocation = macro.parameters && macroArguments(source, end);
  if (macro.parameters && (!invocation || invocation.arguments.length > macro.parameters.length)) return;
  if (invocation) end = invocation.end;
  const location = locate?.(end);
  const expand = (text: string) => {
    let end = 0;
    let result = "";
    for (const match of text.matchAll(/"(?:[^"\\\r\n]|\\[^\r\n])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|`([A-Za-z_$][\w$]*)/g)) {
      if (match.index < end || !match[1]) continue;
      const expanded = expandHdlMacro(text, match.index, match[1], macros, chain, budget, location && (() => location));
      if (!expanded) continue;
      result += text.slice(end, match.index) + expanded.text;
      end = expanded.end;
    }
    return result + text.slice(end);
  };
  let text = macro.body;
  if (macro.parameters && invocation) {
    const arguments_ = new Map<string, string>();
    for (const [index, parameter] of macro.parameters.entries()) {
      const argument = invocation.arguments[index] || parameter.defaultValue;
      if (argument === undefined) return;
      arguments_.set(parameter.name, expand(argument));
    }
    let macroQuote = false;
    text = text.replace(/`"|"(?:[^"\\\r\n]|\\[^\r\n])*"|[A-Za-z_$][\w$]*/g, token => {
      if (token === '`"') {
        macroQuote = !macroQuote;
        return '"';
      }
      if (token.startsWith('"') && !macroQuote) return token;
      return arguments_.get(token) ?? token;
    });
  }
  text = expand(text.replaceAll("``", ""));
  return { text, end };
}

function* scanUvmClassSource(
  source: string, qualifiedClass: string | undefined, scopes: ClassScope[], macros: ClassMacro, depth = 0,
  rewrite?: (start: number, end: number, expansion?: string) => void,
  locate?: (start: number, end: number) => MacroLocation,
  setLogicalLine?: (line: number, file: string) => void,
): Generator<{ file: string; offset: number } | { offset: number }> {
  const scope = qualifiedClass?.replace(/#\(-?\d+\)$/, "").split(/::|\./);
  if (scope && !scope.every(name => /^[A-Za-z_$][\w$]*$/.test(name))) return;
  const frames: { parent: boolean; taken: boolean }[] = [];
  let active = true;
  let consumed = 0;
  let previousDirectiveEnd = 0;
  // Keep line boundaries when masking a block comment.
  const lexical = codeOnly(source).replace(/[^\S\r\n]/g, (space, index) =>
    source[index] === "\n" || source[index] === "\r" ? source[index] : space);
  for (const token of lexical.matchAll(classToken)) {
    if (token.index < consumed) continue;
    const [, directive, end, kind, rawName, standalone] = token;
    if (directive) {
      if (rewrite) {
        const directiveEnd = token.index + token[0].length;
        rewrite(active ? token.index : previousDirectiveEnd, directiveEnd);
        previousDirectiveEnd = directiveEnd;
      }
      const raw = source.slice(token.index, token.index + token[0].length);
      const argument = raw.slice(raw.indexOf(directive) + directive.length).replace(/\\\r?\n/g, "\n").trim();
      const name = /^[A-Za-z_$][\w$]*/.exec(argument)?.[0] ?? "";
      const condition = macros.has(name);
      const frame = frames.at(-1);
      if (directive === "`ifdef" || directive === "`ifndef") {
        const chosen = directive === "`ifdef" ? condition : !condition;
        frames.push({ parent: active, taken: chosen });
        active = active && chosen;
      } else if (directive === "`elsif" || directive === "`else") {
        if (!frame) continue;
        const chosen = !frame.taken && (directive === "`else" || condition);
        active = frame.parent && chosen;
        frame.taken ||= chosen;
      } else if (directive === "`endif") {
        if (frame) active = frames.pop()!.parent;
      } else if (active && directive === "`define" && name) {
        const definition = argument.slice(name.length);
        if (!definition.startsWith("(")) macros.set(name, { body: definition.trim() });
        else {
          const formals = macroArguments(definition, 0);
          if (formals) {
            const parameters = formals.arguments.flatMap(argument => {
              const match = /^([A-Za-z_$][\w$]*)(?:\s*=\s*([\s\S]*))?$/.exec(argument);
              return match ? [{ name: match[1], defaultValue: match[2] }] : [];
            });
            if (parameters.length === formals.arguments.length)
              macros.set(name, { body: definition.slice(formals.end).trim(), parameters });
          }
        }
      } else if (active && directive === "`undef") {
        macros.delete(name);
      } else if (active && directive === "`undefineall") {
        macros.clear();
      } else if (active && directive === "`include") {
        const file = /^"([^"\r\n\0]+)"/.exec(expandClassMacro(argument, macros))?.[1];
        if (file) yield { file, offset: token.index + raw.indexOf(directive) };
      } else if (active && directive === "`line" && setLogicalLine) {
        const location = /^(\d{1,9})[ \t]+"((?:[^"\\\r\n\0]|\\\\)+)"[ \t]+[012](?:[ \t]|$)/.exec(argument);
        if (location && Number(location[1]) > 0) setLogicalLine(Number(location[1]), location[2]);
      }
      continue;
    }
    if (!active || (!scope && !rewrite)) continue;
    const macroName = standalone ?? (rawName?.startsWith("`") ? rawName : undefined);
    const tokenEnd = token.index + token[0].length;
    if (rewrite && macroName) {
      const start = tokenEnd - macroName.length;
      const expanded = expandHdlMacro(source, start, macroName.slice(1), macros, undefined, undefined,
        locate && (end => locate(start, end)));
      if (expanded) {
        rewrite(start, expanded.end, expanded.text);
        consumed = expanded.end;
      }
    }
    if (!scope) continue;
    const invocation = macroName && macros.get(macroName.slice(1))?.parameters
      ? macroArguments(source, tokenEnd) : undefined;
    const expanded = macroName ? expandClassMacro(macroName +
      (invocation ? source.slice(tokenEnd, invocation.end) : ""), macros) : undefined;
    if (invocation) consumed = invocation.end;
    if (standalone) {
      if (expanded && depth < 32) {
        for (const generated of scanUvmClassSource(expanded, qualifiedClass, scopes, macros, depth + 1))
          yield "file" in generated ? generated : { offset: token.index };
      }
      continue;
    }
    if (end) {
      if (scopes.at(-1)?.kind === end.slice(3)) scopes.pop();
      continue;
    }
    if (!kind || !rawName) continue;
    const name = expanded ?? rawName;
    const normalized = kind.endsWith("class") ? "class" : kind;
    if (normalized === "class" && [...scopes.map(scope => scope.name), name].join(".") === scope.join("."))
      yield { offset: token.index };
    scopes.push({ kind: normalized, name });
  }
  if (!active) rewrite?.(previousDirectiveEnd, source.length);
}

export type RecordedUvmCompilationUnit = {
  files: readonly string[];
  defines?: readonly string[];
  includeDirectories?: readonly string[];
};

function macrosFromDefines(defines: readonly string[]): ClassMacro {
  const macros: ClassMacro = new Map();
  for (const define of defines) {
    const equal = define.indexOf("=");
    macros.set(equal < 0 ? define : define.slice(0, equal), { body: equal < 0 ? "" : define.slice(equal + 1) });
  }
  return macros;
}

function separateExpandedAssertions(expansion: string) {
  if (!/\bassert\s+property\b/.test(expansion)) return expansion;
  const lexical = codeOnly(expansion).replace(/\\\S+/g, identifier => " ".repeat(identifier.length));
  let start = 0;
  const parts: string[] = [];
  for (const match of lexical.matchAll(/;[ \t]*(?=endmodule\b|[A-Za-z_][\w$]*[ \t]*:[ \t]*assert[ \t]+property\b)/g)) {
    const end = match.index + 1;
    parts.push(expansion.slice(start, end), "\n");
    start = end;
  }
  return parts.join("") + expansion.slice(start);
}

export async function compiledHdlIncludes(
  units: readonly RecordedUvmCompilationUnit[],
  read: (file: string) => Promise<string | undefined>,
  resolveInclude: (file: string, directories: readonly string[]) => Promise<{ path: string; spelling?: string } | undefined>,
  operation: AbortSignal,
  visitSource?: (projection: {
    source: string; sourceLines: readonly number[]; sourceFiles: readonly string[]; expandedLines: ReadonlyMap<number, number>;
    logicalLocations: ReadonlyMap<number, { file: string; line: number }>;
  }, unit: RecordedUvmCompilationUnit) => void,
  compiler?: HdlSourceCompiler,
  sourceSpellings?: ReadonlyMap<string, string | null>,
) {
  const includes: { parent: string; child: string; offset: number }[] = [];
  for (const unit of units) {
    const macros = macrosFromDefines(unit.defines ?? []);
    const ancestors = new Set<string>();
    type Projection = Parameters<NonNullable<typeof visitSource>>[0];
    const visit = async (parent: string, spelling?: string): Promise<boolean | Projection> => {
      operation.throwIfAborted();
      const source = await read(parent);
      if (source === undefined) return false;
      if (ancestors.has(parent)) return true;
      ancestors.add(parent);
      try {
        const activeParts: string[] = [];
        const expandedLines = new Map<number, number>();
        const sourceLines = [0, 1];
        const sourceFiles = ["", parent];
        const logicalLocations = new Map<number, { file: string; line: number }>();
        let logical: { file?: string; offset: number } | undefined;
        let cursor = 0;
        let sourceLine = 1;
        const appendLocation = (line: number) => {
          if (logical?.file) logicalLocations.set(sourceLines.length, { file: logical.file, line: line + logical.offset });
          sourceLines.push(line);
          sourceFiles.push(parent);
        };
        const appendOriginal = (text: string) => {
          activeParts.push(text);
          for (const _ of text.matchAll(/\n/g)) {
            appendLocation(++sourceLine);
          }
        };
        const rewrite = visitSource && ((start: number, end: number, expansion?: string) => {
          appendOriginal(source.slice(cursor, start));
          const original = source.slice(start, end);
          if (expansion === undefined) {
            appendOriginal(original.replace(/[^\r\n]/g, " "));
          } else {
            const text = separateExpandedAssertions(expansion);
            activeParts.push(text);
            const lastInvocationLine = sourceLine + (original.match(/\n/g)?.length ?? 0);
            expandedLines.set(sourceLines.length - 1, lastInvocationLine);
            for (const _ of text.matchAll(/\n/g)) {
              expandedLines.set(sourceLines.length, lastInvocationLine);
              appendLocation(sourceLine);
            }
            appendOriginal(original.replace(/[^\r\n]/g, ""));
          }
          cursor = end;
        });
        const locate = visitSource && ((start: number, end: number): MacroLocation => {
          const firstLine = sourceLine + (source.slice(cursor, start).match(/\n/g)?.length ?? 0);
          const lastLine = firstLine + (source.slice(start, end).match(/\n/g)?.length ?? 0);
          const offset = logical?.offset ?? 0;
          return { file: logical ? logical.file : spelling, firstLine: firstLine + offset, lastLine: lastLine + offset, compiler };
        });
        const setLogicalLine = visitSource && ((line: number, file: string) => {
          const filename = compiler === "verilator" ? file.replaceAll("\\\\", "\\")
            : compiler === "vcs" || !file.includes("\\") ? file : undefined;
          logical = { file: filename, offset: line - sourceLine - 1 };
        });
        for (const token of scanUvmClassSource(source, undefined, [], macros, 0, rewrite, locate, setLogicalLine)) {
          if (!("file" in token)) continue;
          const child = await resolveInclude(token.file, unit.includeDirectories ?? []);
          if (!child) return false;
          includes.push({ parent, child: child.path, offset: token.offset });
          const included = await visit(child.path, child.spelling);
          if (included === false) return false;
          if (included !== true) {
            activeParts.push("\n", included.source);
            for (let line = 1; line < included.sourceLines.length; line++) {
              const invocationEnd = included.expandedLines.get(line);
              if (invocationEnd !== undefined) expandedLines.set(sourceLines.length, invocationEnd);
              const logicalLocation = included.logicalLocations.get(line);
              if (logicalLocation) logicalLocations.set(sourceLines.length, logicalLocation);
              sourceLines.push(included.sourceLines[line]);
              sourceFiles.push(included.sourceFiles[line]);
            }
          }
        }
        if (visitSource) {
          appendOriginal(source.slice(cursor));
          return { source: activeParts.join(""), sourceLines, sourceFiles, expandedLines, logicalLocations };
        }
        return true;
      } finally {
        ancestors.delete(parent);
      }
    };
    for (const file of unit.files) {
      const projection = await visit(file, sourceSpellings?.get(file) ?? undefined);
      if (projection === false) return;
      if (projection !== true) visitSource?.(projection, unit);
    }
  }
  return includes;
}

export async function recordedUvmClassSourceLocations(
  files: readonly string[],
  qualifiedClass: string,
  read: (file: string) => Promise<string | undefined>,
  readInclude: (file: string, parent: string, includeDirectories: readonly string[]) => Promise<string | undefined>,
  operation: AbortSignal,
  defines: readonly string[] = [],
  units: readonly RecordedUvmCompilationUnit[] = [],
) {
  const locations = new Map<string, {
    file: string; offset: number; sourceFiles: string[]; unresolvedIncludes?: string[];
  }>();
  type SourceChain = { files: Set<string>; unresolved: Set<string> };
  const visit = async (
    file: string, scopes: ClassScope[], macros: ClassMacro, ancestors: Set<string>,
    includeDirectories: readonly string[], sourceChain: SourceChain,
  ) => {
    operation.throwIfAborted();
    if (ancestors.has(file)) return;
    const source = await read(file);
    if (source === undefined) return;
    ancestors.add(file);
    sourceChain.files.add(file);
    for (const token of scanUvmClassSource(source, qualifiedClass, scopes, macros)) {
      if (!("file" in token)) {
        const sourceFiles = [...sourceChain.files];
        const unresolvedIncludes = [...sourceChain.unresolved];
        locations.set(JSON.stringify([file, token.offset, sourceFiles, unresolvedIncludes]), {
          file, offset: token.offset, sourceFiles,
          ...(unresolvedIncludes.length ? { unresolvedIncludes } : {}),
        });
      }
      else {
        const child = await readInclude(token.file, file, includeDirectories);
        if (child) await visit(child, scopes, macros, ancestors, includeDirectories, sourceChain);
        else sourceChain.unresolved.add(token.file);
      }
    }
    ancestors.delete(file);
  };
  const roots = new Set(files);
  const selectedUnits = units.filter(unit => unit.files.some(file => roots.has(file)));
  for (const unit of selectedUnits) for (const file of unit.files) roots.delete(file);
  const work: RecordedUvmCompilationUnit[] = [...selectedUnits, ...[...roots].map(file => ({ files: [file] }))];
  for (const unit of work) {
    const macros = macrosFromDefines([...defines, ...(unit.defines ?? [])]);
    const sourceChain: SourceChain = { files: new Set(), unresolved: new Set() };
    for (const file of unit.files)
      await visit(file, [], macros, new Set(), unit.includeDirectories ?? [], sourceChain);
  };
  return [...locations.values()];
}

export const uvmCommonPhases = [
  "build", "connect", "end_of_elaboration", "start_of_simulation",
  "run", "extract", "check", "report", "final",
] as const;

const uvmRuntimePhases = [
  "pre_reset", "reset", "post_reset", "pre_configure", "configure", "post_configure",
  "pre_main", "main", "post_main", "pre_shutdown", "shutdown", "post_shutdown",
] as const;

export const uvmPhaseStates = new Map([
  [0, "Uninitialized"],
  [1, "Dormant"], [2, "Scheduled"], [4, "Syncing"], [8, "Started"],
  [16, "Executing"], [32, "Ready to end"], [64, "Ended"],
  [128, "Cleanup"], [256, "Done"], [512, "Jumping"],
]);

export interface UvmLivePhase {
  phase: string;
  state: string;
  id?: string;
  domain?: string;
  schedule?: string;
  schedulePath?: string[];
  objection?: { name: string; id: string; total?: number };
}

export function uvmHistoryStream(path: string): UvmHistoryStream | undefined {
  const phaseId = /^\$trans_root\.WaveWorkbench\.UVM\.OBJECTION\[(\d+)\]$/.exec(path)?.[1];
  if (phaseId) return { kind: "objection", subject: "Phase instance " + phaseId, phaseId };
  const match = /^\$trans_root\.UVM\.(PHASE_TRACE\.PH_TRC_|OBJ_TRACE\.OBJ_TRC_|FAC_TRACE\.Factory_)\[(.*)\]$/.exec(path);
  if (match) {
    const kind = match[1] === "PHASE_TRACE.PH_TRC_" ? "phase"
      : match[1] === "OBJ_TRACE.OBJ_TRC_" ? "objection" : "factory";
    return { kind, subject: match[2] };
  }
  if (path === uvmComponentCreationStream)
    return { kind: "component", subject: "Creation" };
  if (path === uvmComponentObjectIdStream)
    return { kind: "component", subject: "Object IDs" };
}

function uvmPhaseTarget(attributes: Record<string, unknown> | undefined) {
  const { domain, schedule, schedulePath, inst_id } = attributes ?? {};
  const recordedPath = inst_id !== undefined && typeof attributes?.phase === "string"
    ? attributes.phase.split(".") : undefined;
  const phase = recordedPath?.at(-1) ?? attributes?.phase;
  const ancestors: unknown[] = Array.isArray(schedulePath) ? schedulePath : [
    ...(typeof schedule === "string" && schedule ? schedule.split(".") : []),
    ...(recordedPath?.slice(0, -1) ?? []),
  ];
  if (typeof domain !== "string" || typeof phase !== "string" ||
      !ancestors.every(part => typeof part === "string")) return;
  return { domain, phase, ancestors };
}

export function uvmPhaseBreakpoint(attributes: Record<string, unknown> | undefined, liveId?: string) {
  const target = uvmPhaseTarget(attributes);
  if (!target) return;
  const { domain, phase, ancestors } = target;
  if (liveId !== undefined && !/^\d+$/.test(liveId)) return;
  const instanceCondition = liveId === undefined ? undefined : "phase.m_inst_id == " + liveId;
  if (domain === "common" && uvmCommonPhases.some(name => name === phase)) {
    const entry = phase === "run" ? "exec_task" : "exec_func";
    return { path: "uvm_pkg.\\uvm_" + phase + "_phase::" + entry + " ", condition: instanceCondition };
  }
  if (typeof domain === "string" && /^[\w$.-]{1,128}$/.test(domain) &&
      ancestors.length === 1 && ancestors[0] === "uvm_sched" && uvmRuntimePhases.some(name => name === phase)) {
    return {
      path: "uvm_pkg.\\uvm_" + phase + "_phase::exec_task ",
      condition: ['phase.m_parent.m_leaf_name == "uvm_sched"',
        'phase.m_parent.m_parent.m_leaf_name == "' + domain + '"', instanceCondition].filter(Boolean).join(" && "),
    };
  }
  const name = /^[\w$.-]{1,128}$/;
  if (typeof domain !== "string" || !name.test(domain) ||
      typeof phase !== "string" || !name.test(phase) || ancestors.length > 7 ||
      !ancestors.every(part => typeof part === "string" && name.test(part))) return;
  const conditions = ['this.m_phase_type == 1', 'this.m_leaf_name == "' + phase + '"'];
  if (liveId !== undefined) conditions.push("this.m_inst_id == " + liveId);
  for (const [index, part] of [...ancestors].reverse().entries()) {
    const parent = "this" + ".m_parent".repeat(index + 1);
    conditions.push(parent + '.m_phase_type == 3', parent + '.m_leaf_name == "' + part + '"');
  }
  const parent = "this" + ".m_parent".repeat(ancestors.length + 1);
  conditions.push(parent + '.m_phase_type == 4', parent + '.m_leaf_name == "' + domain + '"');
  return { path: "uvm_pkg.\\uvm_phase::execute_phase ", condition: conditions.join(" && ") };
}

export function uvmPhaseIdentity(attributes: Record<string, unknown> | undefined) {
  const target = uvmPhaseTarget(attributes);
  const instance = attributes?.inst_id ?? attributes?.phase_id;
  if (target && (typeof instance === "string" || typeof instance === "number") && /^\d+$/.test(String(instance)))
    return JSON.stringify([target.domain, target.ancestors, target.phase, String(instance)]);
}

export function uvmObjectionStreams(streams: readonly string[], attributes: Record<string, unknown> | undefined) {
  const target = uvmPhaseTarget(attributes);
  if (!target) return [];
  const instance = attributes?.inst_id;
  return streams.flatMap(stream => {
    const history = uvmHistoryStream(stream);
    if (history?.kind !== "objection") return [];
    if (history.phaseId !== undefined) {
      return history.phaseId === String(instance) ? [{ stream, exact: true }] : [];
    }
    return history.subject === target.phase || history.subject === target.phase + "_objection"
      ? [{ stream, exact: false }] : [];
  });
}

type ObjectionChange = { event: VerificationEvent; start: bigint; phaseId: string } & (
  { action: "cleared" } |
  { action: "raised" | "dropped"; object: string; delta: number; count: number }
);

function objectionChanges(events: readonly VerificationEvent[], cursorFs: bigint) {
  return events.flatMap<ObjectionChange>(event => {
    const attributes = event.attributes;
    const time = event.nativeTime;
    const phaseId = event.uvmHistory?.phaseId;
    if (!time || phaseId === undefined || phaseId !== String(attributes?.phase_id)) return [];
    const { source, target, source_id: sourceId, target_id: targetId, action, delta, count } = attributes ?? {};
    const start = BigInt(time.start) * BigInt(time.scaleFs);
    if (start > cursorFs) return [];
    if (action === "cleared" || action === "phase_ended") return [{ event, start, phaseId, action: "cleared" }];
    // Legacy exact records have names only. An empty name can identify the root
    // or an unnamed object, so use it only when the recording includes IDs.
    const object = typeof sourceId === "number" && sourceId >= 0 && sourceId === targetId
      ? String(sourceId)
      : sourceId === undefined && typeof source === "string" && source && source === target ? source : undefined;
    if (object === undefined || (action !== "raised" && action !== "dropped") ||
        typeof delta !== "number" || !Number.isSafeInteger(delta) || delta <= 0 ||
        typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return [];
    return [{ event, start, phaseId, object, action, delta, count }];
  }).sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : a.event.record - b.event.record);
}

export function activeUvmObjections(events: readonly VerificationEvent[], cursorFs: bigint) {
  type Raise = { event: VerificationEvent; remaining: number };
  const active = new Map<string, Map<string, Raise[]>>();
  for (const change of objectionChanges(events, cursorFs)) {
    const { event, phaseId, action } = change;
    if (action === "cleared") {
      active.delete(phaseId);
      continue;
    }
    const { object, delta, count } = change;
    const objects = active.get(phaseId) ?? new Map<string, Raise[]>();
    const entries = objects.get(object) ?? [];
    if (action === "raised") {
      entries.push({ event, remaining: delta });
      objects.set(object, entries);
      active.set(phaseId, objects);
      continue;
    }
    if (count === 0) {
      objects.delete(object);
      continue;
    }
    let remaining = delta;
    // A drop consumes the latest outstanding raises in this source object.
    while (remaining > 0 && entries.length) {
      const last = entries[entries.length - 1];
      const consumed = Math.min(last.remaining, remaining);
      last.remaining -= consumed;
      remaining -= consumed;
      if (last.remaining === 0) entries.pop();
    }
  }
  const remaining = new Map<VerificationEvent, number>();
  for (const objects of active.values())
    for (const entries of objects.values())
      for (const { event, remaining: count } of entries)
        remaining.set(event, count);
  return remaining;
}

export function hasOrderedUvmObjectionLifecycle(events: readonly VerificationEvent[]) {
  return events.length > 0 && events.every(event =>
    event.uvmHistory?.phaseId !== undefined && event.attributes?.lifecycle_ordered === 1);
}

function legacyUvmObjectionEnds(
  events: readonly VerificationEvent[], phases: readonly VerificationEvent[], cursorFs: bigint,
) {
  const identity = uvmPhaseIdentity(events[0]?.attributes);
  if (!identity) return [];
  const buckets = new Map<bigint, { phases: VerificationEvent[]; objections: VerificationEvent[] }>();
  const add = (event: VerificationEvent, kind: "phases" | "objections") => {
    const time = event.nativeTime;
    if (!time) return;
    const start = BigInt(time.start) * BigInt(time.scaleFs);
    if (start > cursorFs) return;
    const bucket = buckets.get(start) ?? { phases: [], objections: [] };
    bucket[kind].push(event);
    buckets.set(start, bucket);
  };
  for (const phase of phases)
    if (uvmPhaseIdentity(phase.attributes) === identity) add(phase, "phases");
  for (const event of events) add(event, "objections");

  const transactionId = (event: VerificationEvent) => {
    const id = event.nativeTransaction?.id;
    if (id && /^\d+$/.test(id)) return BigInt(id);
  };
  const increasing = (rows: readonly VerificationEvent[]) => {
    let previous = -1n;
    for (const row of rows) {
      const id = transactionId(row);
      if (id === undefined || id <= previous) return false;
      previous = id;
    }
    return true;
  };
  const ends: { time: bigint; id?: bigint }[] = [];
  for (const [time, bucket] of buckets) {
    const phaseRows = bucket.phases;
    const ids = new Set([...phaseRows, ...bucket.objections].map(transactionId));
    const ordered = ids.size === phaseRows.length + bucket.objections.length &&
      increasing(phaseRows) && increasing(bucket.objections);
    for (const [index, phase] of phaseRows.entries()) {
      if (!phase.message?.startsWith("DONE:")) continue;
      // VCS allocates IDs in begin order in the recorded streams verified here.
      // Use that evidence only when the phase stream also records re-entry.
      const restarted = phaseRows.slice(index + 1).some(row => row.message?.startsWith("STRT:"));
      ends.push({ time, id: ordered && restarted ? transactionId(phase) : undefined });
    }
  }
  return ends.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
}

export function verdiActiveUvmObjectionRows(
  events: readonly VerificationEvent[], cursorFs: bigint, phases: readonly VerificationEvent[],
) {
  const rows = new Set<VerificationEvent>();
  const latest = new Map<string, VerificationEvent>();
  const ends = hasOrderedUvmObjectionLifecycle(events) ? [] : legacyUvmObjectionEnds(events, phases, cursorFs);
  let boundary = 0;
  for (const change of objectionChanges(events, cursorFs)) {
    const transactionId = change.event.nativeTransaction?.id;
    while (boundary < ends.length) {
      const end = ends[boundary];
      if (end.time > change.start ||
          (end.time === change.start && (end.id === undefined || !transactionId || end.id >= BigInt(transactionId)))) break;
      rows.clear();
      latest.clear();
      boundary++;
    }
    if (change.action === "cleared") {
      rows.clear();
      latest.clear();
    } else if (change.action === "raised") {
      latest.set(change.object, change.event);
      rows.add(change.event);
    } else {
      const recent = latest.get(change.object);
      if (recent) rows.delete(recent);
      // Verdi keeps addressing the most recent raise, even after it is hidden.
    }
  }
  if (boundary < ends.length) rows.clear();
  return rows;
}

export type RecordedUvmFactoryEvent = {
  action: "set" | "create";
  originalType: string;
  overrideType: string;
  instance: string;
};

export function recordedUvmFactoryTypeOrigin(type: string): "library" | "user" {
  return /^(?:uvm|ovm|vmm)_/i.test(type) ? "library" : "user";
}

export function recordedUvmFactorySourceOrigin(source: string): "library" | "user" {
  return /[\\/]((?:uvm|ovm|vmm)(?:[-_]\d[^\\/]*)?)[\\/]/i.test(source) ? "library" : "user";
}

export function recordedUvmFactory(label: string, attributes: Record<string, unknown>): RecordedUvmFactoryEvent | undefined {
  const action = label.startsWith("SET ") ? "set" : label.startsWith("CREATE ") ? "create" : undefined;
  const { original_type, override_type, instance } = attributes;
  if (action && typeof original_type === "string" && original_type &&
      typeof override_type === "string" && override_type && typeof instance === "string")
    return { action, originalType: original_type, overrideType: override_type, instance };
}

export type RecordedUvmFactoryRelation = {
  scope: "global" | "instance" | "glob" | "unsupported";
  order: "step" | "time";
};

type UvmInstanceToken =
  | { kind: "literal"; value: string }
  | { kind: "any" }
  | { kind: "star" }
  | { kind: "class"; negated: boolean; ranges: [number, number][]; names: string[] };

const uvmPosixClasses: Record<string, (code: number) => boolean> = {
  alnum: code => code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122,
  alpha: code => code >= 65 && code <= 90 || code >= 97 && code <= 122,
  ascii: code => code <= 127,
  blank: code => code === 9 || code === 32,
  cntrl: code => code < 32 || code === 127,
  digit: code => code >= 48 && code <= 57,
  graph: code => code >= 33 && code <= 126,
  lower: code => code >= 97 && code <= 122,
  print: code => code >= 32 && code <= 126,
  punct: code => "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~".includes(String.fromCharCode(code)),
  space: code => /\s/.test(String.fromCharCode(code)),
  upper: code => code >= 65 && code <= 90,
  word: code => code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95,
  xdigit: code => code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102,
};

function parseUvmInstancePattern(pattern: string): UvmInstanceToken[] | undefined {
  const tokens: UvmInstanceToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*") {
      tokens.push({ kind: "star" });
      continue;
    }
    if (character === "?") {
      tokens.push({ kind: "any" });
      continue;
    }
    if (character === "\\" && index + 1 < pattern.length) {
      tokens.push({ kind: "literal", value: pattern[++index] });
      continue;
    }
    if (character !== "[") {
      if (!/[\w./$ -]/.test(character)) return;
      tokens.push({ kind: "literal", value: character });
      continue;
    }
    let close = -1;
    for (let offset = index + 1; offset < pattern.length; offset++) {
      if (pattern[offset] === "[" && pattern[offset + 1] === ":") {
        const posixEnd = pattern.indexOf(":]", offset + 2);
        if (posixEnd < 0) return;
        offset = posixEnd + 1;
      } else if (pattern[offset] === "]") {
        close = offset;
        break;
      }
    }
    if (close < 0) return;
    let body = pattern.slice(index + 1, close);
    let negated = false;
    if (body.startsWith("!") || body.startsWith("^")) {
      negated = true;
      body = body.slice(1);
    }
    if (!body) return;
    const ranges: [number, number][] = [];
    const names: string[] = [];
    for (let offset = 0; offset < body.length;) {
      const posix = /^\[:([a-z]+):\]/.exec(body.slice(offset));
      if (posix) {
        if (!uvmPosixClasses[posix[1]]) return;
        names.push(posix[1]);
        offset += posix[0].length;
        continue;
      }
      const start = body.charCodeAt(offset++);
      if (body[offset] === "-" && offset + 1 < body.length && body[offset + 1] !== "]") {
        const end = body.charCodeAt(offset + 1);
        if (start > end) return;
        ranges.push([start, end]);
        offset += 2;
      } else {
        ranges.push([start, start]);
      }
    }
    tokens.push({ kind: "class", negated, ranges, names });
    index = close;
  }
  return tokens;
}

function uvmInstancePatternMatch(value: string, pattern: string) {
  const tokens = parseUvmInstancePattern(pattern);
  if (!tokens) return undefined;
  const characters = [...value].map(character => character.charCodeAt(0));
  const memo = new Map<string, boolean>();
  const matches = (text: number, token: number): boolean => {
    const key = text + ":" + token;
    const saved = memo.get(key);
    if (saved !== undefined) return saved;
    let result: boolean;
    if (token === tokens.length) result = text === characters.length;
    else {
      const current = tokens[token];
      if (current.kind === "star")
        result = matches(text, token + 1) || text < characters.length && matches(text + 1, token);
      else if (text === characters.length) result = false;
      else if (current.kind === "any") result = matches(text + 1, token + 1);
      else if (current.kind === "literal") result = characters[text] === current.value.charCodeAt(0) && matches(text + 1, token + 1);
      else {
        const code = characters[text];
        const found = current.ranges.some(([start, end]) => code >= start && code <= end) ||
          current.names.some(name => uvmPosixClasses[name](code));
        result = (current.negated ? !found : found) && matches(text + 1, token + 1);
      }
    }
    memo.set(key, result);
    return result;
  };
  return matches(0, 0);
}

export function recordedUvmFactoryRelation(
  selected: VerificationEvent,
  candidate: VerificationEvent,
): RecordedUvmFactoryRelation | undefined {
  const left = selected.uvmFactory;
  const right = candidate.uvmFactory;
  const selectedSegment = selected.nativeTransaction?.segment;
  const candidateSegment = candidate.nativeTransaction?.segment;
  if (!left || !right || left.action === right.action || selected.path !== candidate.path ||
      left.originalType !== right.originalType || left.overrideType !== right.overrideType ||
      selectedSegment?.index !== candidateSegment?.index || selectedSegment?.path !== candidateSegment?.path ||
      !selected.nativeTime || !candidate.nativeTime) return;
  const set = left.action === "set" ? left : right;
  const creation = left.action === "create" ? left : right;
  const selectedFs = BigInt(selected.nativeTime.start) * BigInt(selected.nativeTime.scaleFs);
  const candidateFs = BigInt(candidate.nativeTime.start) * BigInt(candidate.nativeTime.scaleFs);
  if (left.action === "set" ? selectedFs > candidateFs : candidateFs > selectedFs) return;
  const setStep = set === left ? selected.attributes["#_begin_step_count"] : candidate.attributes["#_begin_step_count"];
  const createStep = creation === left ? selected.attributes["#_begin_step_count"] : candidate.attributes["#_begin_step_count"];
  const orderedByStep = typeof setStep === "number" && typeof createStep === "number";
  if (orderedByStep && setStep > createStep) return;
  // The VCS UVM glob syntax also accepts POSIX regex constructs. Keep these
  // records available in the stream without inferring a match in JavaScript.
  if (!set.instance) return { scope: "global", order: orderedByStep ? "step" : "time" };
  const match = uvmInstancePatternMatch(creation.instance, set.instance);
  if (match === undefined) return { scope: "unsupported", order: orderedByStep ? "step" : "time" };
  if (!match) return;
  return { scope: /[*?\[]/.test(set.instance) ? "glob" : "instance", order: orderedByStep ? "step" : "time" };
}

export function relatedRecordedUvmFactory(selected: VerificationEvent, candidate: VerificationEvent) {
  const relation = recordedUvmFactoryRelation(selected, candidate);
  return relation !== undefined && relation.scope !== "unsupported";
}

export function preferredRecordedUvmFactoryOverride(
  creation: VerificationEvent,
  candidates: readonly VerificationEvent[],
) {
  if (creation.uvmFactory?.action !== "create") return;
  const matches = candidates.flatMap(candidate => {
    const relation = recordedUvmFactoryRelation(creation, candidate);
    return relation && relation.scope !== "unsupported" && candidate.uvmFactory?.action === "set"
      ? [{ candidate, relation }] : [];
  });
  matches.sort((left, right) => {
    const instanceWeight = (scope: RecordedUvmFactoryRelation["scope"]) => scope === "global" ? 0 : 1;
    const scopeOrder = instanceWeight(right.relation.scope) - instanceWeight(left.relation.scope);
    return scopeOrder || left.candidate.record - right.candidate.record;
  });
  return matches[0];
}

export type RecordedUvmFactoryResolution = {
  related: number;
  scopes: RecordedUvmFactoryRelation["scope"][];
  orders: RecordedUvmFactoryRelation["order"][];
  preferred: boolean;
  unsupported: number;
};

/**
 * Summarize the recorded override candidates using the same time, instance,
 * and segment rules as the Factory View relation browser.
 */
export function recordedUvmFactoryResolution(
  selected: VerificationEvent,
  events: readonly VerificationEvent[],
): RecordedUvmFactoryResolution | undefined {
  if (!selected.uvmFactory) return;
  const candidates = events.filter(event => event.uvmFactory && event.path === selected.path);
  const related: { relation: RecordedUvmFactoryRelation; event: VerificationEvent }[] = [];
  let unsupported = 0;
  for (const candidate of candidates) {
    const relation = recordedUvmFactoryRelation(selected, candidate);
    if (!relation) continue;
    if (relation.scope === "unsupported") {
      unsupported++;
      continue;
    }
    related.push({ relation, event: candidate });
  }
  const scopes = [...new Set(related.map(({ relation }) => relation.scope))];
  const orders = [...new Set(related.map(({ relation }) => relation.order))];
  const preferred = selected.uvmFactory.action === "create"
    ? preferredRecordedUvmFactoryOverride(selected, candidates)?.candidate
    : undefined;
  const preferredFor = selected.uvmFactory.action === "set" && related.some(({ event }) =>
    event.uvmFactory?.action === "create" && preferredRecordedUvmFactoryOverride(event, candidates)?.candidate.record === selected.record);
  return {
    related: related.length,
    scopes,
    orders,
    preferred: selected.uvmFactory.action === "create" ? preferred !== undefined : preferredFor,
    unsupported,
  };
}

export interface UvmFactorySnapshot {
  registeredTypeCount?: number;
  namedTypes: string[];
  overrides: { originalType: string; overrideType: string; instance?: string }[];
}

export const uvmFactoryCreationMethods = {
  create_object_by_type: "Object creation by type",
  create_object_by_name: "Object creation by name",
  create_component_by_type: "Component creation by type",
  create_component_by_name: "Component creation by name",
} as const;

export interface UvmLiveFactorySnapshot extends UvmFactorySnapshot {
  tick: string;
  scale: string;
  creation?: {
    method: keyof typeof uvmFactoryCreationMethods;
    instancePath?: string;
    requestedType?: string;
    resolvedType?: string;
    result?: { type: string; id: string; source: { file: string; line: number } };
  };
}

export type UvmFactorySourceLocation = { file: string; line: number };

export type UvmFactoryCreationEvent = {
  tick: string;
  scale: string;
  method: keyof typeof uvmFactoryCreationMethods;
  instancePath: string;
  source: UvmFactorySourceLocation;
  callSite?: UvmFactorySourceLocation;
  factory?: string;
  pass: number;
} & (
  | { outcome?: "created"; type: string; id: string; requestedType?: never; resolvedType?: never }
  | { outcome: "null"; requestedType?: string; resolvedType?: string; type?: never; id?: never }
);

export interface UvmLiveFactoryHistory {
  enabled: boolean;
  missed: number;
  dropped: number;
  events: UvmFactoryCreationEvent[];
}

export function parseUvmFactorySnapshot(lines: readonly string[]): UvmFactorySnapshot | undefined {
  if (!lines.some(line => /^#### Factory Configuration(?: \(\*\))?$/.test(line.trim()))) return;
  const snapshot: UvmFactorySnapshot = { namedTypes: [], overrides: [] };
  let section: "instance" | "type" | "registered" | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "Instance Overrides:") section = "instance";
    else if (line === "Type Overrides:") section = "type";
    else if (/^No (instance|type) overrides are registered /.test(line)) section = undefined;
    else if (line.startsWith("All types registered with the factory:")) {
      const count = /: (\d+) total$/.exec(line)?.[1];
      if (count && Number.isSafeInteger(Number(count))) snapshot.registeredTypeCount = Number(count);
      section = "registered";
    } else if (line && /^\s{2}/.test(raw) &&
        !/^(?:Requested Type\b|Type Name$|[- ]+$)/.test(line)) {
      if (section === "registered") snapshot.namedTypes.push(line);
      else {
        const columns = line.split(/\s{2,}/);
        if (section === "instance" && columns.length === 3)
          snapshot.overrides.push({ originalType: columns[0], instance: columns[1], overrideType: columns[2] });
        else if (section === "type" && columns.length === 2)
          snapshot.overrides.push({ originalType: columns[0], overrideType: columns[1] });
      }
    }
  }
  return snapshot;
}
