// SPDX-License-Identifier: MPL-2.0

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DivergenceSource } from "./wave-divergence";
import type { SimulationManifest } from "./vide-project-config";
import { compiledHdlIncludes, type HdlSourceCompiler } from "./verification-uvm-history";

type Side = DivergenceSource["side"];
type Files = Record<Side, string>;
type Span = { start: number; count: number };
type Hunk = Record<Side, Span>;
type FileChange = "added" | "deleted";
type FileHunk = { hunk: Hunk; fingerprint: string; fileChange?: FileChange };
export type SourceFilePair = Record<Side, string>;
export type AssertionSourcePair = Record<Side, { file: string; line: number }> & { path: string };
export type SourceRename = SourceFilePair & ({ similarity: number; configured?: never } | { configured: true });
type SourceMatch = FileHunk & { file: string; paths: Files; rename?: SourceRename; evidence: DivergenceSource[] };
type SourceFile = { file: string; paths: Files; locations: DivergenceSource[]; reference?: string; candidate?: string };
type SourceMappings = Record<string, string>;
const runGit = promisify(execFile);
const sourceFileLimit = 8 * 1024 * 1024;

export function sourceWithin(root: string, filename: string) {
  const name = relative(root, filename);
  return name &&
    name !== ".." &&
    !name.startsWith(".." + sep) &&
    !isAbsolute(name)
    ? name.split(sep).join("/")
    : undefined;
}

export async function sourceWithinResolved(root: string, filename: string) {
  const logical = sourceWithin(root, filename);
  if (logical !== undefined) return logical;
  const [physicalRoot, physicalFile] = await Promise.all([
    realpath(root).catch(() => undefined),
    realpath(filename).catch(() => undefined),
  ]);
  return physicalRoot && physicalFile ? sourceWithin(physicalRoot, physicalFile) : undefined;
}

export function mapRegressionSource(filename: string, mappings?: SourceMappings) {
  if (!mappings || !isAbsolute(filename)) return filename;
  let bestPrefix = "";
  let mapped = filename;
  for (const [prefix, destination] of Object.entries(mappings)) {
    if (prefix.length <= bestPrefix.length) continue;
    const suffix = filename === prefix ? "" : sourceWithin(prefix, filename);
    if (suffix === undefined) continue;
    bestPrefix = prefix;
    mapped = resolve(destination, suffix);
  }
  return mapped;
}

function diffLines(files: Files, signal: AbortSignal) {
  return new Promise<FileHunk[]>((accept, reject) => {
    execFile("git", [
      "--no-pager", "diff", "--no-index", "--no-ext-diff", "--no-textconv",
      "--no-color", "--text", "--unified=0", "--inter-hunk-context=0",
      "--", files.reference, files.candidate,
    ], { signal, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, output) => {
      if (error && error.code !== 1) return reject(error);
      const headers = [...output.matchAll(
        /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n/gm,
      )];
      const hunks = headers.map((header, index) => {
        const [, left, leftCount, right, rightCount] = header;
        const body = output.slice(header.index + header[0].length, headers[index + 1]?.index);
        return {
          hunk: {
            reference: { start: Number(left), count: Number(leftCount ?? 1) },
            candidate: { start: Number(right), count: Number(rightCount ?? 1) },
          },
          fingerprint: createHash("sha256").update(body).digest("hex"),
        };
      });
      accept(hunks);
    });
  });
}

function intersects(span: Span, location: DivergenceSource["location"]) {
  const { start, end } = location.range;
  const first = start.line + 1;
  const last = end
    ? Math.max(first, end.line + (end.character > 0 ? 1 : 0))
    : first;
  return span.count > 0 && first < span.start + span.count && last >= span.start;
}

async function resolveSourceFile(root: string, file: string) {
  try {
    return await realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // An absent path under an available checkout is a file change. A broken
    // symlink or unavailable checkout is a gap in the source evidence.
    for (let ancestor = file; ancestor !== root; ancestor = dirname(ancestor)) {
      const entry = await lstat(ancestor).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "ENOENT") throw cause;
      });
      if (entry) {
        if (!(await stat(ancestor)).isDirectory()) throw error;
        break;
      }
    }
    if (!(await stat(root)).isDirectory()) throw error;
  }
}

function sourceLineCount(content: Buffer) {
  if (!content.length) return 0;
  let count = content[content.length - 1] === 10 ? 0 : 1;
  for (const byte of content) if (byte === 10) count++;
  return count;
}

async function wholeFileChange(path: string, side: Side): Promise<FileHunk[]> {
  const content = await readFile(path);
  const count = sourceLineCount(content);
  if (!count) return [];
  const fileChange = side === "candidate" ? "added" : "deleted";
  const present = { start: 1, count };
  const absent = { start: 0, count: 0 };
  const hunk = side === "candidate"
    ? { reference: absent, candidate: present } : { reference: present, candidate: absent };
  return [{ hunk, fingerprint: createHash("sha256").update(fileChange).update(content).digest("hex"), fileChange }];
}

export async function gitSourceRenames(roots: Files, signal: AbortSignal): Promise<SourceRename[]> {
  const options = { signal, timeout: 5000, maxBuffer: 4 * 1024 * 1024 };
  const repo = async (root: string) => {
    const directory = await realpath(root);
    const { stdout } = await runGit("git", ["-C", directory, "rev-parse",
      "--path-format=absolute", "--show-toplevel", "--git-common-dir", "HEAD"], options);
    const [top, common, commit] = stdout.trimEnd().split(/\r?\n/);
    return { directory, top, common: await realpath(common), commit };
  };
  try {
    const [reference, candidate] = await Promise.all([repo(roots.reference), repo(roots.candidate)]);
    if (reference.common !== candidate.common || reference.commit === candidate.commit) return [];
    const { stdout } = await runGit("git", ["-C", reference.top, "--no-pager", "diff",
      "--no-ext-diff", "--no-textconv", "--no-relative", "--find-renames", "-l500",
      "--diff-filter=R", "--raw", "--no-abbrev", "-z", reference.commit, candidate.commit, "--"], options);
    const fields = stdout.split("\0");
    const renames: SourceRename[] = [];
    for (let i = 0; i + 2 < fields.length; i += 3) {
      const score = /^:100(?:644|755) 100(?:644|755) [a-f0-9]+ [a-f0-9]+ R(\d+)$/.exec(fields[i]);
      if (!score) continue;
      const from = sourceWithin(reference.directory, resolve(reference.top, fields[i + 1]));
      const to = sourceWithin(candidate.directory, resolve(candidate.top, fields[i + 2]));
      if (from && to && from !== to) renames.push({ reference: from, candidate: to, similarity: Number(score[1]) });
    }
    return renames;
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

async function sourceFiles(paths: Files) {
  const info = await Promise.all(Object.values(paths).map(path => stat(path)));
  return info.every(entry => entry.isFile() && entry.size <= sourceFileLimit);
}

function hdlSpacingKey(line: string) {
  // Preserve quoted text, escaped identifiers, and preprocessor lines verbatim.
  return /["\\`]/.test(line) ? line : line.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[ \t]+/g, " ");
}

const assertionHead = /^([ \t]*([a-zA-Z_][\w$]*)[ \t]*:[ \t]*assert[ \t]+property\b)/gm;
const assertionTrivia = /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/y;
const assertionToken = /"(?:[^"\\\r\n]|\\[^\r\n])*"|\\[^\s]+|[\w$]+|##|(?:(?!\/\/|\/\*)[!%&*+\-./:<=>?@^|~])+|[^\s]/y;
const delimiters = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const closingDelimiters = new Set(delimiters.values());
const simpleStatementStops = /^(?:begin|end|endmodule|endcase|endgenerate|endfunction|endtask|else|case[xz]?|randcase|fork|join(?:_any|_none)?|unique0?|priority|do|assert|assume|cover|expect|restrict)$/;
const forkEnd = /^(?:join|join_any|join_none)$/;
const caseStart = /^(?:case|casex|casez|randcase)$/;
const conditionalQualifier = /^(?:unique|unique0|priority)$/;

function assertionAt(source: string, head: RegExpExecArray) {
  let offset = head.index + head[0].length;
  let end = offset;
  const tokens = [head[2], ":", "assert", "property"];
  const peek = () => {
    assertionTrivia.lastIndex = offset;
    assertionTrivia.exec(source);
    assertionToken.lastIndex = assertionTrivia.lastIndex;
    return assertionToken.exec(source)?.[0];
  };
  const take = () => {
    const token = peek();
    if (token === undefined || token === "`" || token === '"' || token === "\\") return;
    end = offset = assertionToken.lastIndex;
    tokens.push(token);
    return token;
  };
  const accept = (token: string) => peek() === token && take() === token;
  const balanced = (opening: string) => {
    if (!accept(opening)) return false;
    const stack = [delimiters.get(opening)!];
    while (stack.length) {
      const token = take();
      if (token === undefined) return false;
      const close = delimiters.get(token);
      if (close) stack.push(close);
      else if (closingDelimiters.has(token) && stack.pop() !== token) return false;
    }
    return true;
  };
  const blockLabel = () => !accept(":") || /^[a-zA-Z_][\w$]*$/.test(take() ?? "");
  const caseLabel = () => {
    if (accept("default")) {
      accept(":");
      return true;
    }
    let conditionals = 0;
    for (;;) {
      const token = peek();
      if (!token || token === ";" || simpleStatementStops.test(token) || closingDelimiters.has(token)) return false;
      if (token === ":" && conditionals === 0) return accept(":");
      if (token === "?") conditionals++;
      else if (token === ":") conditionals--;
      if (delimiters.has(token) ? !balanced(token) : !take()) return false;
    }
  };
  const statement = (depth: number): boolean => {
    if (depth > 128) return false;
    if (conditionalQualifier.test(peek() ?? "")) {
      take();
      const conditional = peek();
      if (conditional !== "if" && !caseStart.test(conditional ?? "")) return false;
    }
    if (accept("begin")) {
      if (!blockLabel()) return false;
      while (!accept("end")) if (!statement(depth + 1)) return false;
      return blockLabel();
    }
    if (accept("fork")) {
      if (!blockLabel()) return false;
      while (!forkEnd.test(peek() ?? "")) if (!statement(depth + 1)) return false;
      return take() !== undefined && blockLabel();
    }
    const keyword = peek();
    if (caseStart.test(keyword ?? "")) {
      take();
      if (keyword !== "randcase" && !balanced("(")) return false;
      if (!accept("inside")) accept("matches");
      while (!accept("endcase")) if (!caseLabel() || !statement(depth + 1)) return false;
      return true;
    }
    if (accept("if")) {
      return balanced("(") && statement(depth + 1) &&
        (!accept("else") || statement(depth + 1));
    }
    if (accept("wait")) return accept("fork") ? accept(";") : balanced("(") && statement(depth + 1);
    if (accept("disable") && accept("fork")) return accept(";");
    if (/^(?:for|foreach|repeat|while)$/.test(peek() ?? "")) {
      take();
      return balanced("(") && statement(depth + 1);
    }
    if (accept("forever")) return statement(depth + 1);
    if (accept("do"))
      return statement(depth + 1) && accept("while") && balanced("(") && accept(";");
    while (!accept(";")) {
      const token = peek();
      if (!token || simpleStatementStops.test(token) || closingDelimiters.has(token)) return false;
      if (delimiters.has(token) ? !balanced(token) : !take()) return false;
    }
    return true;
  };
  if (!balanced("(")) return;
  const bare = peek() === ";";
  if (accept("else")) {
    if (!statement(0)) return;
  } else if (!statement(0) || (!bare && accept("else") && !statement(0))) return;
  return { name: head[2], text: tokens.join(" "), end };
}

function assertionsInSpan(lines: string[], span: Span) {
  const source = lines.join("\n");
  const assertions: { assertion: NonNullable<ReturnType<typeof assertionAt>>; span: Span }[] = [];
  let line = span.start;
  let offset = 0;
  for (const head of maskHdlTrivia(source).matchAll(assertionHead)) {
    if (head.index < offset) continue;
    line += source.slice(offset, head.index).split("\n").length - 1;
    offset = head.index;
    const assertion = assertionAt(source, head);
    if (!assertion) continue;
    const count = source.slice(offset, assertion.end).split("\n").length;
    assertions.push({ assertion, span: { start: line, count } });
    line += count - 1;
    offset = assertion.end;
  }
  return assertions;
}

function standaloneAssertion(lines: string[]) {
  const source = lines.join("\n");
  const clean = maskHdlTrivia(source);
  const head = clean.matchAll(assertionHead).next().value;
  if (!head || clean.slice(0, head.index).trim()) return;
  const assertion = assertionAt(source, head);
  if (assertion && !clean.slice(assertion.end).trim()) return assertion;
}

function parenthesizedArguments(expression: string, start: number, separator = ",") {
  const opening = /\s*\(/y;
  opening.lastIndex = start;
  if (!opening.exec(expression)) return;
  const args: string[] = [];
  const stack = [")"];
  let offset = opening.lastIndex;
  for (let index = offset; index < expression.length; index++) {
    const token = expression[index];
    const close = delimiters.get(token);
    if (close) { stack.push(close); continue; }
    if (closingDelimiters.has(token)) {
      if (stack.pop() !== token) return;
      if (!stack.length) {
        args.push(expression.slice(offset, index).trim());
        return { args, end: index + 1 };
      }
    } else if (token === separator && stack.length === 1) {
      args.push(expression.slice(offset, index).trim());
      offset = index + 1;
    }
  }
}

const assertionSignal = String.raw`[A-Za-z_][\w$]*(?:(?:\s*\.\s*[A-Za-z_][\w$]*)|(?:\s*\[\s*-?\s*\d+(?:\s*:\s*-?\s*\d+)?\s*\]))*`;
const clockSignal = new RegExp("^" + assertionSignal + "$");

function clockingEventAt(expression: string) {
  if (!expression.startsWith("@")) return;
  const event = parenthesizedArguments(expression, 1);
  if (!event || event.end > 1024) return;
  const alternatives = new Set<string>();
  const read = (term: string, nesting: number): boolean => {
    if (nesting > 32) return false;
    let depth = 0;
    let start = 0;
    for (const token of term.matchAll(/[()]|\bor\b/g)) {
      if (token[0] === "(") depth++;
      else if (token[0] === ")") depth--;
      else if (depth === 0) {
        if (!read(term.slice(start, token.index).trim(), nesting + 1)) return false;
        start = token.index + token[0].length;
      }
    }
    if (start > 0) return read(term.slice(start).trim(), nesting + 1);
    if (term.startsWith("(")) {
      const group = parenthesizedArguments(term, 0);
      if (group?.end === term.length) return group.args.every(arg => read(arg, nesting + 1));
    }
    const match = /^(?:(posedge|negedge|edge)\s+)?(.+?)(?:\s+iff\s+(.+))?$/.exec(term);
    if (!match) return false;
    const [, edge, signal, condition] = match;
    if (!clockSignal.test(signal)) return false;
    const gate = condition === undefined ? undefined : booleanPredicateKey(condition, false);
    if (condition !== undefined && !gate) return false;
    alternatives.add(JSON.stringify([edge, signal.replace(/\s/g, ""), gate]));
    return true;
  };
  if (!event.args.every(arg => read(arg, 0))) return;
  return { end: event.end, key: JSON.stringify([...alternatives].sort()) };
}

function sampledCallKey(name: string, args: string[]): string | undefined {
  const past = name === "$past";
  if (args.length > (past ? 4 : name === "$sampled" ? 1 : 2)) return;
  let [sample] = args;
  if (!booleanPredicateKey(sample, false)) return;
  // Preserve the sampled value's operator tree and width while allowing redundant outer parentheses.
  while (sample.startsWith("(")) {
    const outer = parenthesizedArguments(sample, 0);
    if (outer?.end !== sample.length || outer.args.length !== 1) break;
    [sample] = outer.args;
  }
  const depth = past ? args[1] ?? "1" : undefined;
  if (depth !== undefined && !/^[1-9]\d{0,8}$/.test(depth)) return;
  const gate = past && args[2] ? booleanPredicateKey(args[2], false) : undefined;
  if (past && args[2] && !gate) return;
  const event = args[past ? 3 : 1];
  const clock = event === undefined ? undefined : clockingEventAt(event);
  if (event !== undefined && clock?.end !== event.length) return;
  const sampleTokens = sample.replace(/\s+/g, " ");
  return name + JSON.stringify([sampleTokens, depth, gate, clock?.key]);
}

function booleanPredicateKey(expression: string, allowSampled = true): readonly [string[], string] | undefined {
  if (expression.length > 1024) return;
  const lexer = new RegExp(String.raw`\s*(\$past|\$(?:rose|fell|stable|changed|sampled)|${assertionSignal}|&&|\|\||[!()])`, "y");
  const tokens: string[] = [];
  let position = 0;
  while (lexer.lastIndex < expression.length) {
    const token = lexer.exec(expression);
    if (!token) return;
    const name = token[1];
    if (name.startsWith("$")) {
      if (!allowSampled) return;
      const call = parenthesizedArguments(expression, lexer.lastIndex);
      const key = call && sampledCallKey(name, call.args);
      if (!call || !key) return;
      tokens.push(key);
      lexer.lastIndex = call.end;
    } else {
      tokens.push(name.replace(/\s/g, ""));
    }
  }
  if (tokens.length > 128) return;
  const variables = new Map<string, number>();
  type Evaluation = (values: number[]) => number;
  const unary = (): Evaluation | undefined => {
    const token = tokens[position++];
    if (token === "!") {
      const term = unary();
      if (term) return values => 2 - term(values);
    } else if (token === "(") {
      const term = binary(0);
      if (tokens[position++] === ")") return term;
    } else if (token && /^[A-Za-z_$]/.test(token)) {
      let index = variables.get(token);
      if (index === undefined) {
        index = variables.size;
        variables.set(token, index);
      }
      const slot = index;
      return values => values[slot];
    }
  };
  const binary = (precedence: number): Evaluation | undefined => {
    let left = unary();
    while (left) {
      const operator = tokens[position];
      const level = operator === "&&" ? 2 : operator === "||" ? 1 : 0;
      if (level <= precedence) break;
      position++;
      const right = binary(level);
      if (!right) return;
      const previous = left;
      left = operator === "&&" ? values => Math.min(previous(values), right(values))
        : values => Math.max(previous(values), right(values));
    }
    return left;
  };
  const evaluate = binary(0);
  if (!evaluate || position !== tokens.length || variables.size > 6) return;
  const names = [...variables.keys()].sort();
  const slots = names.map(name => variables.get(name)!);
  // Logical operands have three truth states, with X and Z both unknown.
  const values = new Array<number>(names.length);
  let table = "";
  for (let row = 0; row < 3 ** names.length; row++) {
    let digits = row;
    for (const slot of slots) {
      values[slot] = digits % 3;
      digits = Math.floor(digits / 3);
    }
    table += evaluate(values);
  }
  return [names, table] as const;
}

type SequenceBounds = [minimum: number, maximum: number | "$"];
type SequenceSample = { delay: SequenceBounds; clock?: string } & (
  { predicate: NonNullable<ReturnType<typeof booleanPredicateKey>> | string;
    repeat: SequenceBounds; repeatKind: string; matchItems?: string[] } |
  { empty: true } |
  { sequence: SequenceKey }
);

function removeEmptySamples(sequence: SequenceSample[]) {
  if (sequence.some(sample => sample.clock || "sequence" in sample)) return;
  for (let index = sequence.length - 1; index >= 0; index--) {
    const sample = sequence[index];
    if (!("empty" in sample)) continue;
    const next = sequence[index + 1];
    const [incoming, upper] = sample.delay;
    if (index > 0 && incoming === 0) continue;
    if (!next) {
      if (index > 0 && incoming === 1 && upper === 1 && !("empty" in sequence[index - 1]))
        sequence.splice(index, 1);
      continue;
    }
    const [outgoing, limit] = next.delay;
    if (incoming === upper && outgoing === limit && outgoing > 0 && !("empty" in next)) {
      // An empty match ends one tick before its start.
      const delay = incoming + outgoing - 1;
      next.delay = [delay, delay];
      sequence.splice(index, 1);
    }
  }
}

function concatenatedSequenceKey(expression: string, allowLeadingDelay: boolean): SequenceSample[] | undefined {
  const tokens = expression.split(" ");
  if (tokens.length > 256) return;
  const sequence: SequenceSample[] = [];
  let start = 0;
  let delay: SequenceBounds = [0, 0];
  const readDelay = (index: number) => {
    const remainder = tokens.slice(index).join(" ");
    const fixed = /^(0|[1-9]\d{0,8}) /.exec(remainder);
    if (fixed) {
      const cycles = Number(fixed[1]);
      return { delay: [cycles, cycles] as SequenceBounds, end: index + 1 };
    }
    const shorthand = /^\[ (\*|\+) \] /.exec(remainder);
    if (shorthand) return { delay: [shorthand[1] === "*" ? 0 : 1, "$"] as SequenceBounds, end: index + 3 };
    const range = /^\[ (0|[1-9]\d{0,8}) : (0|[1-9]\d{0,8}|\$) \] /.exec(remainder);
    if (!range) return;
    const low = Number(range[1]);
    const high = range[2] === "$" ? "$" : Number(range[2]);
    if (high !== "$" && low > high) return;
    return { delay: [low, high] as SequenceBounds, end: index + 5 };
  };
  if (tokens[0] === "##") {
    if (!allowLeadingDelay) return;
    const leading = readDelay(1);
    if (!leading) return;
    ({ delay, end: start } = leading);
  }
  for (let index = start, depth = 0; index <= tokens.length; index++) {
    const token = tokens[index];
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (index < tokens.length && (token !== "##" || depth !== 0)) continue;
    const term = tokens.slice(start, index).join(" ");
    const event = clockingEventAt(term);
    const clock = event?.key;
    const sample = term.slice(event?.end ?? 0).trimStart();
    const repetition = / \[ (?:(\*|\+)|(\*|=|->) (0|[1-9]\d{0,8})(?: : (0|[1-9]\d{0,8}|\$))?) \]$/.exec(sample);
    const repeatKind = repetition?.[2] ?? "*";
    const minimum = repetition?.[1] === "*" ? 0 : Number(repetition?.[3] ?? 1);
    const maximum = repetition?.[1] || repetition?.[4] === "$" ? "$" : Number(repetition?.[4] ?? minimum);
    if (maximum !== "$" && minimum > maximum) return;
    if (minimum === 0 && repeatKind !== "*") return;
    const body = sample.slice(0, repetition?.index ?? sample.length);
    const group = body.startsWith("(") ? parenthesizedArguments(body, 0) : undefined;
    const [condition, ...matchItems] = group?.end === body.length && group.args.length > 1
      ? group.args : [body];
    // Preserve assignment expressions as tokens and execute no match item during comparison.
    if (matchItems.some(item => !/^__ww_sva_local_\d+ = .+$/.test(item))) return;
    const equality = /^(.+) (===|!==|==|!=) (.+)$/.exec(condition);
    const predicate = booleanPredicateKey(condition) ??
      (equality && clockSignal.test(equality[1]) && clockSignal.test(equality[3]) ? condition : undefined);
    const previous = sequence.at(-1);
    if (!predicate) {
      if (repetition || matchItems.length || !sample.startsWith("( ") || !sample.endsWith(" )")) return;
      const nested = sampledSequenceKey(sample.slice(2, -2), false);
      if (!nested) return;
      const terminal = Array.isArray(nested) && nested.length === 1 ? nested[0] : undefined;
      if (!clock && index === tokens.length && terminal?.clock && "predicate" in terminal) {
        // A terminal clocked sample has no subsequent term to scope.
        sequence.push({ ...terminal, delay });
      } else {
        sequence.push({ delay, clock, sequence: nested });
      }
    } else if (!clock && !matchItems.length && maximum === 0) {
      sequence.push({ delay, empty: true });
    } else if (!clock && !matchItems.length && previous && !previous.clock && "predicate" in previous &&
        !previous.matchItems && minimum > 0 &&
        repeatKind === "*" && previous.repeatKind === "*" &&
        minimum === maximum && previous.repeat[0] === previous.repeat[1] &&
        delay[0] === 1 && delay[1] === 1 &&
        JSON.stringify(previous.predicate) === JSON.stringify(predicate)) {
      const count = previous.repeat[0] + minimum;
      previous.repeat = [count, count];
    } else {
      sequence.push({ delay, clock, repeat: [minimum, maximum], predicate, repeatKind,
        matchItems: matchItems.length ? matchItems : undefined });
    }
    if (index === tokens.length) {
      removeEmptySamples(sequence);
      return sequence;
    }
    const next = readDelay(index + 1);
    if (!next) return;
    ({ delay, end: start } = next);
    index = start - 1;
  }
}

type SequenceBranchOperator = "or" | "and" | "intersect";
type SequenceKey = SequenceSample[] | {
  operator: SequenceBranchOperator;
  initialOffset: number;
  operands: [SequenceKey, SequenceKey];
};
const sequenceBranchPrecedence = new Map<string, number>([["or", 1], ["and", 2], ["intersect", 3]]);

function sequenceContains(key: SequenceKey, predicate: (sample: SequenceSample) => boolean): boolean {
  return Array.isArray(key) ? key.some(sample => predicate(sample) ||
    ("sequence" in sample && sequenceContains(sample.sequence, predicate))) :
    key.operands.some(operand => sequenceContains(operand, predicate));
}

const hasSequenceClock = (key: SequenceKey) => sequenceContains(key, sample => sample.clock !== undefined);
const sequenceHasOrderedTerms = (key: SequenceKey) => sequenceContains(key, sample =>
  sample.clock !== undefined || ("predicate" in sample && sample.matchItems !== undefined));

function sampledSequenceKey(expression: string, allowLeadingDelay: boolean): SequenceKey | undefined {
  const tokens = expression.split(" ");
  if (tokens.length > 256) return;
  // Keep parenthesized operands intact and split at the weakest top-level operator.
  let depth = 0;
  let split = -1;
  let precedence = Infinity;
  let firstClose = -1;
  for (const [index, token] of tokens.entries()) {
    if (token === "(") depth++;
    else if (token === ")") {
      if (--depth < 0) return;
      if (depth === 0 && firstClose < 0) firstClose = index;
    } else if (depth === 0) {
      const level = sequenceBranchPrecedence.get(token);
      if (level !== undefined && level <= precedence) {
        precedence = level;
        split = index;
      }
    }
  }
  if (depth !== 0) return;
  if (tokens[0] === "(" && firstClose === tokens.length - 1 &&
      parenthesizedArguments(expression, 0)?.args.length === 1)
    return sampledSequenceKey(tokens.slice(1, -1).join(" "), allowLeadingDelay);
  if (split < 0) return concatenatedSequenceKey(expression, allowLeadingDelay);
  const left = sampledSequenceKey(tokens.slice(0, split).join(" "), allowLeadingDelay);
  const right = sampledSequenceKey(tokens.slice(split + 1).join(" "), allowLeadingDelay);
  if (!left || !right) return;
  const swap = !sequenceHasOrderedTerms(left) && !sequenceHasOrderedTerms(right) && JSON.stringify(left) > JSON.stringify(right);
  const operands: [SequenceKey, SequenceKey] = swap ? [right, left] : [left, right];
  return { operator: tokens[split] as SequenceBranchOperator, initialOffset: 0, operands };
}

const assertionStatement = /^(\w[\w$]* : assert property \( )(.*?)( \) (?:;|else .+|begin .+))$/;

function assertionEventEnd(property: string) {
  return property.startsWith("@") ? parenthesizedArguments(property, 1)?.end ?? 0 : 0;
}

function assertionEquivalenceKey(statement: string, inheritedClock = false) {
  const match = assertionStatement.exec(statement);
  if (!match) return;
  const [, head, property, action] = match;
  const event = clockingEventAt(property);
  const clock = event?.key ?? "";
  if (!clock && !inheritedClock && /\$(?:past|rose|fell|stable|changed|sampled)\b/.test(property)) return;
  let expression = property.slice(event?.end ?? 0).trimStart();
  let disable: ReturnType<typeof booleanPredicateKey>;
  if (expression.startsWith("disable iff ( ")) {
    const guard = expression.slice("disable iff ( ".length).split(" ");
    let depth = 0;
    const end = guard.findIndex(token => {
      if (token === "(") depth++;
      if (token === ")") return depth-- === 0;
      return false;
    });
    if (end < 0) return;
    disable = booleanPredicateKey(guard.slice(0, end).join(" "));
    if (!disable) return;
    expression = guard.slice(end + 1).join(" ");
  }
  const implication = /^(.+?) (\|->|\|=>) (.+)$/.exec(expression);
  if (!implication) {
    const predicate = booleanPredicateKey(expression);
    if (predicate) return JSON.stringify([head, clock, disable, predicate, action]);
    const sequence = (clock || inheritedClock) && sampledSequenceKey(expression, false);
    if (sequence) return JSON.stringify([head, clock, disable, { sequence }, action]);
    return;
  }
  if (!clock && !inheritedClock) return;
  const [, antecedent, operator, consequent] = implication;
  const when = sampledSequenceKey(antecedent, false);
  const then = sampledSequenceKey(consequent, true);
  if (!when || !then) return;
  if (hasSequenceClock(when) || hasSequenceClock(then))
    return JSON.stringify([head, clock, disable, { when, operator, then }, action]);
  if (operator === "|=>") {
    if (Array.isArray(then)) {
      const [minimum, maximum] = then[0].delay;
      then[0].delay = [minimum + 1, maximum === "$" ? "$" : maximum + 1];
    } else {
      then.initialOffset = 1;
    }
  }
  return JSON.stringify([head, clock, disable, { when, then }, action]);
}

function assertionFingerprint(reference: string, candidate: string, referenceProperty?: string, candidateProperty?: string) {
  if (referenceProperty !== undefined || candidateProperty !== undefined) {
    const original = referenceProperty ?? assertionEquivalenceKey(reference) ?? reference;
    const changed = candidateProperty ?? assertionEquivalenceKey(candidate) ?? candidate;
    if (original === changed) return;
    return createHash("sha256").update(JSON.stringify([original, changed])).digest("hex");
  }
  if (reference === candidate) return;
  const original = assertionEquivalenceKey(reference);
  const changed = assertionEquivalenceKey(candidate);
  if (original !== undefined && original === changed) return;
  return createHash("sha256").update(JSON.stringify(
    original !== undefined && changed !== undefined ? [original, changed] : [reference, candidate],
  )).digest("hex");
}

function svaTokens(source: string) {
  const tokens: string[] = [];
  let offset = 0;
  while (offset < source.length) {
    assertionTrivia.lastIndex = offset;
    assertionTrivia.exec(source);
    offset = assertionTrivia.lastIndex;
    if (offset === source.length) break;
    assertionToken.lastIndex = offset;
    const token = assertionToken.exec(source)![0];
    tokens.push(token);
    offset = assertionToken.lastIndex;
  }
  return tokens.join(" ");
}

type SvaFormal = { name: string; type: string; defaultValue?: string };

function svaFormals(header: string): SvaFormal[] | undefined {
  if (!header) return [];
  const list = parenthesizedArguments(header, 0);
  if (!list || list.end !== header.length) return;
  if (list.args.length === 1 && !list.args[0]) return [];
  const formals: SvaFormal[] = [];
  let carriedType = "";
  const formalPattern = /^(?:(?<type>(?:bit|logic|reg|byte|shortint|int|longint|integer|untyped|sequence|property)(?: signed| unsigned)?(?: \[ \d+ : \d+ \])?) )?(?<name>[A-Za-z_][\w$]*)(?: = (?<defaultValue>.+))?$/;
  for (const part of list.args) {
    const fields = formalPattern.exec(part)?.groups;
    if (!fields || formals.some(formal => formal.name === fields.name)) return;
    carriedType = fields.type ?? carriedType;
    formals.push({ name: fields.name, type: carriedType, defaultValue: fields.defaultValue });
  }
  return formals;
}

function bindSvaActuals(formals: SvaFormal[], args: string[]) {
  const bound: (string | undefined)[] = new Array(formals.length);
  const named = args.some(arg => arg.startsWith(". "));
  if (args.length > formals.length) return;
  for (const [position, actual] of args.entries()) {
    if (!named) {
      bound[position] = actual;
      continue;
    }
    const head = /^\. ([A-Za-z_][\w$]*) /.exec(actual);
    if (!head) return;
    const index = formals.findIndex(formal => formal.name === head[1]);
    const value = parenthesizedArguments(actual, head[0].length);
    if (index < 0 || bound[index] !== undefined || value?.end !== actual.length || value.args.length !== 1) return;
    bound[index] = value.args[0];
  }
  return Array.from(bound, (value, index) => {
    if (value) return { value, defaulted: false };
    return { value: formals[index].defaultValue, defaulted: true };
  });
}

const svaLocalDeclaration = /^(bit|logic|reg|byte|shortint|int|longint|integer)(?: (signed|unsigned))?(?: (\[ \d+ : \d+ \]))? ([A-Za-z_][\w$]*) ; /;

function unwrapSvaProperty(expression: string) {
  while (expression.startsWith("(")) {
    const group = parenthesizedArguments(expression, 0);
    if (group?.end !== expression.length || group.args.length !== 1) break;
    expression = group.args[0];
  }
  return expression;
}

function namedPropertyKey(
  kind: string, raw: string, formals: SvaFormal[],
  resolveCalls: (expression: string) => string | undefined,
) {
  const locals = new Map(formals.map(({ name }, index) => [name, "__ww_sva_formal_" + index]));
  const types: string[] = [];
  let start = 0;
  let declaration: RegExpExecArray | null;
  while ((declaration = svaLocalDeclaration.exec(raw.slice(start)))) {
    const [, type, sign, range, name] = declaration;
    if (locals.has(name)) return raw;
    locals.set(name, "__ww_sva_local_" + locals.size);
    types.push(JSON.stringify([type, sign, range]));
    start += declaration[0].length;
  }
  if (/\b__ww_sva_/.test(raw) || /[\\\x60]/.test(raw) || !raw.endsWith(" ;")) return raw;
  const body = raw.slice(start, -2).split(" ").map((token, index, body) =>
    body[index - 1] === "." || body[index - 1] === "::" ? token : (locals.get(token) ?? token)).join(" ");
  const resolved = resolveCalls(kind === "property" ? unwrapSvaProperty(body) : body);
  if (resolved !== undefined) return JSON.stringify([types, resolved]);
  const key = kind === "property" ? assertionEquivalenceKey("property_body : assert property ( " + body + " ) ;", true) :
    sampledSequenceKey(body, true);
  return key ? JSON.stringify([types, key]) : raw;
}

type SvaImport = { line: number; packageName: string; member: string };
type SvaVisibility = {
  definitions: Map<string, SvaDefinition | null>;
  imports: Map<string, SvaImport[]>;
  unitImports?: SvaImport[];
};
type SvaContext = {
  scope: string[]; line: number; visibility: SvaVisibility; instancePath?: string[];
  constantShadowed?: (name: string, offset: number) => boolean;
};
type SvaDefinition = SvaContext & {
  kind: string; header: string; body: string; formals?: SvaFormal[]; dataType?: string;
  aggregate?: SvaPackedAggregate;
};
type SvaPackedAggregate = {
  kind: "struct" | "union";
  tagged?: boolean;
  signed: boolean;
  fields: ReadonlyMap<string, string | SvaPackedAggregate>;
};
type SvaPackage = { imports: SvaImport[]; exports: SvaImport[]; referenced: Set<string> };
type SvaIndexRange = [number, number];
type SvaRangeExpressions = [string, string][];
type SvaInstance = { type: string; signature: string; ranges: SvaRangeExpressions; overrides: string[]; bindingTargetType?: string };
type SvaGenerate = {
  signature: string;
  loop?: { variable: string; first: string; comparison: string; bound: string; increment: string; direction: number };
};
type SvaConstant = { name: string; expression: string };
type SvaModuleConstants = { parameters: SvaConstant[] | undefined; locals: SvaConstant[] };
type SvaDesign = {
  compiler?: HdlSourceCompiler;
  definitions: Map<string, SvaDefinition | null>;
  bindings: Map<string, SvaPackage>;
  instances: Map<string, SvaInstance | null>;
  boundInstances: Map<string, SvaInstance | null>;
  generates: Map<string, SvaGenerate | null>;
  localCheckers: Map<string, string[] | null>;
  constants: Map<string, SvaModuleConstants | null>;
  parameterOverrides: Map<string, Map<string, string>>;
  unresolvedOverrides: boolean;
  top?: string;
};
const packageScope = (name: string) => ["package " + name];
const svaDesign = (): SvaDesign => ({
  definitions: new Map(), bindings: new Map(), instances: new Map(), boundInstances: new Map(),
  generates: new Map(), localCheckers: new Map(), constants: new Map(),
  parameterOverrides: new Map(), unresolvedOverrides: false,
});
const svaReference = /"(?:[^"\\]|\\.)*"|\\\S+|' (?:[sS]?[bBoOdDhH] ?[\da-fA-F_xXzZ?]+|[01xXzZ])|(?<![\w$])(?:(?<packageName>[A-Za-z_][\w$]*) :: |(?<instancePath>(?:(?:\$root|[A-Za-z_][\w$]*(?: \[ (?:- )?\d{1,9} \])*) \. )+))?(?<member>[A-Za-z_][\w$]*)/g;

const svaIntegralType = String.raw`(?:bit|logic|reg|byte|shortint|int|longint|integer|time)(?: signed| unsigned)?(?: \[ [^\]]+ \])*`;
const svaIntegralDeclaration = new RegExp(
  String.raw`^(?:(?:input|output|inout|ref|const|var|automatic|static) )*(?:(?<type>${svaIntegralType}) )?(?<declarators>[A-Za-z_].*)$`,
);
const svaNamedTypeDeclaration = /^(?!(?:class|interface|struct|union|enum|type) )(?<type>(?:[A-Za-z_][\w$]* :: )?[A-Za-z_][\w$]*(?: \[ [^\]]+ \])*) (?<declarators>[A-Za-z_].*)$/;
const svaDeclarator = /^(?<name>[A-Za-z_][\w$]*)(?<dimensions>(?: \[ [^\]]+ \])*)(?: = (?<initializer>.+))?$/;

function svaDeclarators(list: string) {
  const group = parenthesizedArguments("( " + list + " )", 0);
  if (!group || group.end !== list.length + 4) return;
  const items = group.args.map(part => svaDeclarator.exec(part)?.groups);
  if (items.every((item): item is Record<string, string> => item !== undefined)) return items;
}

function svaDataDeclaration(text: string) {
  for (const pattern of [svaIntegralDeclaration, svaNamedTypeDeclaration]) {
    const declaration = pattern.exec(text)?.groups;
    const items = declaration && svaDeclarators(declaration.declarators);
    if (items) return { type: declaration.type, items };
  }
}

function svaEnumTypedef(declaration: string) {
  const match = /^enum(?: (?<base>[^{}]+?))? \{ (?<members>.+) \} (?<alias>[A-Za-z_][\w$]*)$/.exec(declaration)?.groups;
  if (!match) return;
  const members = svaDeclarators(match.members);
  if (!members?.length) return;
  const values: { name: string; value: string }[] = [];
  const append = (name: string, initializer?: string) => {
    const previous = values.at(-1);
    const value = initializer ?? (!previous ? "0" :
      /^\d+$/.test(previous.value) ? String(BigInt(previous.value) + 1n) : previous.name + " + 1");
    values.push({ name, value });
  };
  for (const { name, initializer, dimensions } of members) {
    if (!dimensions) {
      append(name, initializer);
      continue;
    }
    const bounds = /^ \[ (\d[\d_]*)(?: : (\d[\d_]*))? \]$/.exec(dimensions);
    if (!bounds) return;
    const left = BigInt(bounds[1].replaceAll("_", ""));
    const first = bounds[2] === undefined ? 0n : left;
    const last = bounds[2] === undefined ? left - 1n : BigInt(bounds[2].replaceAll("_", ""));
    if (last < 0n) return;
    const step = first <= last ? 1n : -1n;
    const count = (last - first) * step + 1n;
    // The source index is built eagerly. Bound generated entries independently
    // of the number of characters needed to spell the range.
    if (count + BigInt(values.length) > 4096n) return;
    for (let index = first; index !== last + step; index += step)
      append(name + index, index === first ? initializer : undefined);
  }
  return { alias: match.alias, base: match.base ?? "int", values };
}

function svaDeclarationEnd(source: string, start: number) {
  const stack: string[] = [];
  for (let offset = start; offset < source.length; offset++) {
    const token = source[offset];
    if (token === ";" && !stack.length) return offset;
    const close = delimiters.get(token);
    if (close) stack.push(close);
    else if (closingDelimiters.has(token) && stack.pop() !== token) return;
  }
}

function svaPackedAggregate(declaration: string, depth = 0): {
  header: string; aggregate: SvaPackedAggregate; declarators: Record<string, string>[];
} | undefined {
  if (depth > 32) return;
  const match = /^(union tagged|struct|union) packed(?: (signed|unsigned))? \{ (.+) ; \} (.+)$/.exec(declaration);
  if (!match) return;
  const [, kind, sign, body, names] = match;
  const statements = parenthesizedArguments("( " + body + " )", 0, ";");
  const declarators = svaDeclarators(names);
  if (!statements || statements.end !== body.length + 4 || !declarators?.length) return;
  const fields = new Map<string, string | SvaPackedAggregate>();
  for (const statement of statements.args) {
    const voidMember = kind === "union tagged" && /^void ([A-Za-z_][\w$]*)$/.exec(statement);
    if (voidMember) {
      if (fields.has(voidMember[1])) return;
      fields.set(voidMember[1], "void");
      continue;
    }
    const nested = svaPackedAggregate(statement, depth + 1);
    const declaration = nested ? undefined : svaDataDeclaration(statement);
    const type = nested?.aggregate ?? declaration?.type;
    const items = nested?.declarators ?? declaration?.items;
    if (!type || !items?.length) return;
    for (const { name, dimensions, initializer } of items) {
      if (dimensions || initializer !== undefined || fields.has(name)) return;
      fields.set(name, type);
    }
  }
  return { header: kind + " packed " + (sign ?? "unsigned"),
    aggregate: { kind: kind === "struct" ? "struct" : "union",
      tagged: kind === "union tagged" || undefined, signed: sign === "signed", fields }, declarators };
}

function svaStructFieldValues(initializer: string, fields: SvaPackedAggregate["fields"],
  evaluateRepeat: (expression: string) => number | undefined,
  matchesType?: (key: string, field: string | SvaPackedAggregate) => boolean | undefined,
) {
  if (!initializer.startsWith("' { ") || !initializer.endsWith(" }")) return;
  const pattern = initializer.slice(4, -2);
  const repeated = /^([A-Za-z_0-9$ ()+*/%:-]+) \{ (.+) \}$/.exec(pattern);
  if (repeated) {
    const entries = parenthesizedArguments("( " + repeated[2] + " )", 0);
    const literal = /^\d[\d_]*$/.test(repeated[1]) ? Number(repeated[1].replaceAll("_", "")) : undefined;
    const count = literal ?? evaluateRepeat(repeated[1]);
    const items = entries?.args;
    if (!count || !items?.length || entries.end !== repeated[2].length + 4 || items.some(item => !item) ||
        count !== fields.size / items.length) return;
    return new Map([...fields.keys()].map((name, index) => [name, items[index % items.length]]));
  }
  const entries = parenthesizedArguments("( " + pattern + " )", 0);
  if (!entries || entries.end !== pattern.length + 4) return;
  const keyed = entries.args.map(entry => /^((?:[A-Za-z_][\w$]* :: )?[A-Za-z_][\w$]*) : (.+)$/.exec(entry));
  if (keyed.every(item => !item)) {
    if (entries.args.length !== fields.size || entries.args.some(entry => !entry)) return;
    return new Map([...fields.keys()].map((name, index) => [name, entries.args[index]]));
  }
  const values = new Map<string, string>();
  const typedDefaults = new Map<string, string>();
  for (const item of keyed) {
    if (!item) return;
    const [, name, value] = item;
    const assignments = name === "default" || fields.has(name) ? values : typedDefaults;
    if (assignments.has(name)) return;
    assignments.set(name, value);
  }
  const resolved = new Map<string, string | undefined>();
  for (const [name, field] of fields) {
    let value = values.get(name);
    if (value === undefined) {
      for (const [key, candidate] of typedDefaults) {
        const matches = matchesType?.(key, field);
        if (matches === undefined) return;
        if (matches) {
          value = candidate;
          break;
        }
      }
    }
    resolved.set(name, value ?? values.get("default"));
  }
  return resolved;
}

const svaLiteralDigitWidths: Partial<Record<string, number>> = { b: 1, o: 3, h: 4 };

function svaPackedVector(type: string, evaluateBound: (expression: string) => number | undefined) {
  const member = /^(bit|logic|reg)(?: (signed|unsigned))?((?: \[ [^\]]+ \])*)$/.exec(type);
  if (!member) return;
  const [, base, sign, dimensions] = member;
  let width = 1;
  let packed = "";
  const ranges: [number, number][] = [];
  for (const range of dimensions.matchAll(/ \[ ([^\]]+) \]/g)) {
    const bounds = range[1].split(" : ");
    if (bounds.length !== 2) return;
    const left = evaluateBound(bounds[0]);
    const right = evaluateBound(bounds[1]);
    if (left === undefined || right === undefined) return;
    width *= Math.abs(left - right) + 1;
    if (!Number.isSafeInteger(width) || width > 8192) return;
    ranges.push([left, right]);
    packed += " [ " + svaTokens(String(left)) + " : " + svaTokens(String(right)) + " ]";
  }
  return { base, width, ranges, signed: sign === "signed", type: base + (sign ? " " + sign : "") + packed };
}

function svaPackedSelection(bits: string, [left, right]: [number, number], select: string,
  stride: number, evaluate: (expression: string) => number | undefined, allowPart: boolean,
  verilatorInnerDimension: boolean,
) {
  const range = /^(.*?) (\+:|-:|:) (.+)$/.exec(select);
  if (range && !allowPart) return;
  const index = evaluate(range?.[1] ?? select);
  const bound = range && evaluate(range[3]);
  if (index === undefined || range && bound === undefined) return;
  const descending = left >= right;
  let first = index;
  let last = bound ?? index;
  if (range && range[2] !== ":") {
    if (!bound || bound < 0 || bound > 8192) return;
    const low = range[2] === "+:" ? index : index - bound + 1;
    const high = low + bound - 1;
    [first, last] = descending ? [high, low] : [low, high];
  }
  const step = descending ? -1 : 1;
  const width = (last - first) * step + 1;
  if (width < 1 || width * stride > 8192) return;
  const firstIndex = (first - left) * step;
  // Verilator 5.054 folds a partially out-of-range fixed inner slice with
  // zero padding after selecting the outer element.
  const overlaps = firstIndex < bits.length / stride && firstIndex + width > 0;
  const fill = verilatorInnerDimension && range?.[2] === ":" && overlaps ? "0" : "x";
  let selected = "";
  for (let offset = 0; offset < width; offset++) {
    const start = (firstIndex + offset) * stride;
    selected += start < 0 || start >= bits.length ? fill.repeat(stride) : bits.slice(start, start + stride);
  }
  return selected;
}

function svaSelectPackedLiteral(literal: string, layout: { width: number; ranges: [number, number][] },
  selects: string[], evaluate: (expression: string) => number | undefined, verilator: boolean,
) {
  if (!selects.length || selects.length > layout.ranges.length) return;
  let bits = literal.slice(-layout.width);
  let stride = layout.width;
  for (const [dimension, select] of selects.entries()) {
    const range = layout.ranges[dimension];
    stride /= Math.abs(range[0] - range[1]) + 1;
    const result = svaPackedSelection(bits, range, select, stride, evaluate,
      dimension === selects.length - 1, verilator && dimension > 0);
    if (!result) return;
    bits = result;
  }
  const ranges = layout.ranges.slice(selects.length);
  if (/ (?:\+:|-:|:) /.test(selects.at(-1)!)) ranges.unshift([bits.length / stride - 1, 0]);
  return { literal: bits.length + " ' b" + bits, ranges };
}

function svaPackedLiteral(value: string, member: { base: string; width: number; signed: boolean }, coerceTwoState: boolean) {
  const { width } = member;
  const unbased = /^' ([01xXzZ])$/.exec(value);
  const based = /^(\d[\d_]*) ' ([sS]?)([bBoOdDhH]) ?([0-9a-fA-F_xXzZ?]+)$/.exec(value);
  if (!unbased && !based) return;
  let bits: string;
  if (unbased) {
    bits = unbased[1].toLowerCase().repeat(width);
  } else {
    const [, size, signed, base, raw] = based!;
    const literalWidth = Number(size.replaceAll("_", ""));
    const digits = raw.toLowerCase().replaceAll("_", "").replaceAll("?", "z");
    const radix = base.toLowerCase();
    if (!literalWidth || literalWidth > 8192 || !digits || digits.length > 8192) return;
    const digitWidth = svaLiteralDigitWidths[radix];
    if (digitWidth) {
      const chunks = [];
      for (const digit of digits) {
        if (digit === "x" || digit === "z") chunks.push(digit.repeat(digitWidth));
        else {
          const number = Number.parseInt(digit, 1 << digitWidth);
          if (!Number.isInteger(number)) return;
          chunks.push(number.toString(2).padStart(digitWidth, "0"));
        }
      }
      bits = chunks.join("");
    } else if (/^\d+$/.test(digits)) {
      bits = BigInt(digits).toString(2);
    } else if (/^[xz]$/.test(digits)) {
      bits = digits;
    } else return;
    const padding = /^[xz]/.test(digits) ? digits[0] : "0";
    const literal = bits.slice(-literalWidth).padStart(literalWidth, padding);
    bits = literal.slice(-width).padStart(width, signed ? literal[0] : "0");
  }
  if (coerceTwoState && member.base === "bit") bits = bits.replace(/[xz]/g, "0");
  return width + " ' " + (member.signed ? "s" : "") + "b" + bits;
}

function svaFunctionConstantShadows(header: string, body: string) {
  type Block = {
    first: number; last: number; names: Set<string>; parent?: Block;
  };
  const portStart = header.indexOf("(");
  const ports = portStart < 0 ? [] : parenthesizedArguments(header, portStart)?.args;
  if (!ports || /[\\\x60]/.test(body)) return;
  const root: Block = { first: 0, last: body.length, names: new Set() };
  const blocks = [root];
  const addDeclaration = (text: string, block: Block) => {
    if (!text) return true;
    const list = svaIntegralDeclaration.exec(text.replace(/^(?:localparam|parameter) /, ""))?.groups?.declarators;
    const declarations = list && svaDeclarators(list);
    if (!declarations) return false;
    for (const { name } of declarations) block.names.add(name);
    return true;
  };
  if (!ports.every(port => addDeclaration(port, root))) return;
  const tokens = [...body.matchAll(/"(?:[^"\\]|\\.)*"|\S+/g)];
  let cursor = 0;
  const token = () => tokens[cursor]?.[0];
  const position = () => tokens[cursor]?.index ?? body.length;
  const consume = (keyword: string) => {
    if (token() !== keyword) return false;
    cursor++;
    return true;
  };
  const readThrough = (end: string) => {
    const first = position();
    const stack: string[] = [];
    let conditionals = 0;
    while (cursor < tokens.length) {
      const current = token()!;
      const offset = position();
      cursor++;
      if (!stack.length) {
        if (current === end && !conditionals) return body.slice(first, offset).trimEnd();
        if (end === ":") {
          if (current === "?") conditionals++;
          if (current === ":" && conditionals) conditionals--;
        }
      }
      const close = delimiters.get(current);
      if (close) stack.push(close);
      else if (closingDelimiters.has(current) && stack.pop() !== current) return;
    }
  };
  const childScope = (parent: Block) => {
    const child = { first: position(), last: body.length, parent, names: new Set<string>() };
    blocks.push(child);
    return child;
  };
  const readStatement = (scope: Block, depth: number, allowDeclaration: boolean): boolean => {
    if (depth > 128) return false;
    const readNested = (nested: Block, declare = false) => readStatement(nested, depth + 1, declare);
    if (consume("begin")) {
      const child = childScope(scope);
      const label = consume(":") ? token() : undefined;
      if (label) {
        child.names.add(label);
        cursor++;
      }
      while (cursor < tokens.length && token() !== "end") {
        if (!readNested(child, true)) return false;
      }
      if (!consume("end")) return false;
      if (consume(":") && (!label || !consume(label))) return false;
      child.last = position();
      return true;
    }
    if (/^(?:unique0?|priority)$/.test(token() ?? "")) {
      cursor++;
      if (!/^(?:if|case[xz]?)$/.test(token() ?? "")) return false;
    }
    if (/^case[xz]?$/.test(token() ?? "")) {
      const caseKind = token();
      cursor++;
      if (!consume("(") || !readThrough(")") || token() === "matches") return false;
      if (caseKind === "case") consume("inside");
      while (!consume("endcase")) {
        if (consume("default")) consume(":");
        else if (!readThrough(":")) return false;
        if (!readNested(scope)) return false;
      }
      return true;
    }
    if (consume("for")) {
      if (!consume("(")) return false;
      const loop = childScope(scope);
      const initializer = readThrough(";");
      if (initializer === undefined || readThrough(";") === undefined || readThrough(")") === undefined) return false;
      if (initializer) {
        const declaration = svaIntegralDeclaration.exec(initializer)?.groups;
        const declarators = declaration && svaDeclarators(declaration.declarators);
        if (!declarators?.every(item => item.initializer !== undefined)) return false;
        if (declaration.type) {
          for (const { name } of declarators) loop.names.add(name);
        }
      }
      if (!readNested(loop)) return false;
      loop.last = position();
      return true;
    }
    const conditional = consume("if");
    if (conditional || consume("while") || consume("repeat")) {
      if (!consume("(") || !readThrough(")") || !readNested(scope)) return false;
      return !conditional || !consume("else") || readNested(scope);
    }
    const statement = readThrough(";");
    return statement !== undefined && (!statement ||
      /^(?:return\b|break$|continue$|(?:\+\+|--) |[A-Za-z_][\w$]* (?:=|<=|\+\+|--|[+*/%&|^-]=)(?: |$))/.test(statement) ||
      allowDeclaration && addDeclaration(statement, scope));
  };
  // Unknown statements may introduce declarations with their own scope.
  while (cursor < tokens.length) if (!readStatement(root, 0, true)) return;
  return (name: string, offset: number) => {
    let current = blocks.findLast(entry => offset >= entry.first && offset < entry.last);
    while (current) {
      if (current.names.has(name)) return true;
      current = current.parent;
    }
    return false;
  };
}

const bindTargetPath = String.raw`(?:\$root|[A-Za-z_][\w$]*)(?:\s*\[\s*-?\d{1,9}\s*\])*(?:\s*\.\s*[A-Za-z_][\w$]*(?:\s*\[\s*-?\d{1,9}\s*\])*)*`;
const svaInstanceStart = new RegExp(
  String.raw`^[ \t]*(?:bind[ \t]+(?<selector>${bindTargetPath})(?:\s*:\s*(?<targets>${bindTargetPath}(?:\s*,\s*${bindTargetPath})*))?\s+)?(?<type>[A-Za-z_][\w$]*)[ \t]+(?=#|[A-Za-z_][\w$]*[ \t]*[(\[])`,
  "gm",
);

function svaGenerate(header: string): SvaGenerate | undefined {
  const signature = svaTokens(header);
  if (!signature || signature.startsWith("if ( ")) return { signature };
  const loop = /^for \( (?:genvar )?([A-Za-z_][\w$]*) = (.+?) ; \1 (<|<=|>|>=) (.+?) ; (.+) \)$/.exec(signature);
  if (!loop) return;
  const [, variable, first, comparison, bound, update] = loop;
  const unit = /^(?:(\+\+|--) (\w[\w$]*)|(\w[\w$]*) (\+\+|--))$/.exec(update);
  if (unit && (unit[2] ?? unit[3]) === variable) {
    const direction = (unit[1] ?? unit[4]) === "++" ? 1 : -1;
    return { signature, loop: { variable, first, comparison, bound, increment: "1", direction } };
  }
  const compound = /^([A-Za-z_][\w$]*) ([+-])= (.+)$/.exec(update);
  const assignment = /^([A-Za-z_][\w$]*) = \1 ([+-]) (.+)$/.exec(update);
  const step = compound ?? assignment;
  if (!step || step[1] !== variable) return;
  // Preserve the precedence of the original assignment, including the leading genvar.
  const increment = assignment ? "0 " + step[2] + " " + step[3] : step[3];
  const direction = compound && step[2] === "-" ? -1 : 1;
  if (assignment && !/^(?:[A-Za-z_][\w$]*|\d+|\(.+\))$/.test(step[3])) return;
  return { signature, loop: { variable, first, comparison, bound, increment, direction } };
}

const svaSignedInteger = (value: number) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
const svaArithmeticPrecedence = new Map([["+", 1], ["-", 1], ["*", 2], ["/", 2], ["%", 2]]);

function svaInteger(expression: string, values: ReadonlyMap<string, number>): number | undefined {
  const tokens = expression.trim().split(" ");
  if (tokens.length > 128) return;
  let index = 0;
  const primary = (): number | undefined => {
    const token = tokens[index++];
    if (token === "(") {
      const value = binary(1);
      if (tokens[index++] === ")") return value;
    } else if (token === "+" || token === "-") {
      const operand = primary();
      if (operand !== undefined) {
        const value = token === "-" ? -operand : operand;
        if (svaSignedInteger(value)) return value;
      }
    } else {
      const value = /^\d{1,10}$/.test(token) ? Number(token) : values.get(token);
      if (value !== undefined && svaSignedInteger(value)) return value;
    }
  };
  const binary = (minimum: number): number | undefined => {
    let left = primary();
    while (left !== undefined) {
      const operator = tokens[index];
      const precedence = svaArithmeticPrecedence.get(operator) ?? 0;
      if (precedence < minimum) return left;
      index++;
      const right = binary(precedence + 1);
      if (right === undefined) return;
      switch (operator) {
        case "+": left += right; break;
        case "-": left -= right; break;
        case "*": left *= right; break;
        case "/": left = Math.trunc(left / right); break;
        case "%": left %= right; break;
      }
      if (!svaSignedInteger(left)) return;
    }
  };
  const value = binary(1);
  if (index === tokens.length) return value;
}

function svaGeneratedIndex(generate: SvaGenerate, indices: number[], values: ReadonlyMap<string, number>) {
  const { loop } = generate;
  if (!loop) return indices.length === 0 ? { ranges: [], signature: generate.signature } : undefined;
  if (indices.length !== 1) return;
  const first = svaInteger(loop.first, values);
  const bound = svaInteger(loop.bound, values);
  const increment = svaInteger(loop.increment, values);
  if (first === undefined || bound === undefined || increment === undefined) return;
  const step = increment * loop.direction;
  const ascending = loop.comparison.startsWith("<");
  if (!svaSignedInteger(step) || step === 0 || ascending !== (step > 0)) return;
  const direction = ascending ? 1 : -1;
  const exclusive = loop.comparison.length === 1;
  const distance = (bound - first) * direction - Number(exclusive);
  if (distance < 0) return;
  const last = first + Math.floor(distance / Math.abs(step)) * step;
  if (!svaSignedInteger(last + step)) return;
  const delta = indices[0] - first;
  if (delta * direction < 0 || (last - indices[0]) * direction < 0 || delta % step !== 0) return;
  return { ranges: [[first, last]] as SvaIndexRange[], signature: JSON.stringify([loop.variable, step]) };
}

function svaConstant(declaration: string, kind: "parameter" | "localparam"): SvaConstant | undefined {
  const pattern = /^(parameter|localparam) (?:int|integer)(?: signed)? ([A-Za-z_][\w$]*) = (.+)$/;
  const match = pattern.exec(declaration);
  if (match?.[1] === kind) return { name: match[2], expression: match[3] };
}

function svaModuleValues(
  constants: SvaModuleConstants | null | undefined,
  overrides: string[],
  parent: ReadonlyMap<string, number>,
  commandLine?: ReadonlyMap<string, string>,
) {
  const values = new Map<string, number>();
  if (!constants?.parameters) return values;
  const formals = constants.parameters.map(({ name }) => ({ name, type: "" }));
  const actuals = bindSvaActuals(formals, overrides);
  if (!actuals) return values;
  for (const [position, parameter] of constants.parameters.entries()) {
    const { value, defaulted } = actuals[position];
    const override = commandLine?.get(parameter.name);
    const evaluated = override !== undefined ? svaInteger(override, new Map()) :
      defaulted ? svaInteger(parameter.expression, values) : svaInteger(value!, parent);
    if (evaluated !== undefined) values.set(parameter.name, evaluated);
  }
  for (const { name, expression } of constants.locals) {
    const value = svaInteger(expression, values);
    if (value !== undefined) values.set(name, value);
  }
  return values;
}

function svaTargetRanges(
  ranges: SvaRangeExpressions, indices: number[], values: ReadonlyMap<string, number>,
): SvaIndexRange[] | undefined {
  if (ranges.length !== indices.length) return;
  const resolved: SvaIndexRange[] = [];
  for (const [index, [first, last]] of ranges.entries()) {
    const from = svaInteger(first, values);
    const to = svaInteger(last, values);
    if (from === undefined || to === undefined) return;
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    if (indices[index] < low || indices[index] > high) return;
    resolved.push([from, to]);
  }
  return resolved;
}

function namedAssertionProperties(
  source: string, scopes: ReturnType<typeof assertionScopes>, design = svaDesign(),
  unitImports?: SvaImport[],
  indexInstances = false,
) {
  const visibility: SvaVisibility = { definitions: new Map(), imports: new Map(), unitImports };
  const defaultClocks = new Map<string, string | null>();
  const defaultDisables = new Map<string, string | null>();
  if (scopes && /\bdefault\s+clocking\b/.test(source)) {
    const clean = maskHdlTrivia(source);
    let offset = 0;
    let line = 1;
    const namedClocks = new Map<string, string | null>();
    const defaults = new Map<string, string | null>();
    for (const match of clean.matchAll(/^[ \t]*(default\s+)?clocking\s+([^;]+);/gm)) {
      line += clean.slice(offset, match.index).split("\n").length - 1;
      offset = match.index;
      const scope = scopes(line);
      if (!scope) continue;
      const key = JSON.stringify(scope);
      const declaration = svaTokens(match[2]);
      const event = /^(?:([A-Za-z_][\w$]*) )?(@ .+)$/.exec(declaration);
      if (event?.[1]) {
        const name = JSON.stringify([scope, event[1]]);
        namedClocks.set(name, namedClocks.has(name) ? null : event[2]);
      }
      if (match[1]) defaults.set(key, defaults.has(key) ? null : event?.[2] ?? declaration);
    }
    for (const [key, forward] of defaults) {
      const event = forward?.startsWith("@") ? forward : forward && namedClocks.get(JSON.stringify([JSON.parse(key), forward]));
      defaultClocks.set(key, event ?? null);
    }
  }
  if (scopes && /\bdefault\s+disable\s+iff\b/.test(source)) {
    const clean = maskHdlTrivia(source);
    let offset = 0;
    let line = 1;
    for (const match of clean.matchAll(/^[ \t]*default\s+disable\s+iff\s+([^;]+);/gm)) {
      line += clean.slice(offset, match.index).split("\n").length - 1;
      offset = match.index;
      const scope = scopes(line);
      if (!scope) continue;
      const key = JSON.stringify(scope);
      const end = offset + match[0].length - 1;
      const condition = svaTokens(source.slice(end - match[1].length, end));
      const group = parenthesizedArguments(condition, 0);
      const guard = group?.end === condition.length && group.args.length === 1 ? group.args[0] : condition;
      defaultDisables.set(key, defaultDisables.has(key) ? null : guard);
    }
  }
  const packageBindings = (scope: string[]) => {
    const name = scope[0]?.match(/^package (.+)$/)?.[1];
    if (name === undefined) return;
    let bindings = design.bindings.get(name);
    if (!bindings) {
      bindings = { imports: [], exports: [], referenced: new Set() };
      design.bindings.set(name, bindings);
    }
    return bindings;
  };
  if (scopes && /\b(?:endproperty|endsequence|endfunction|import|export|package)\b/.test(source)) {
    const clean = maskHdlTrivia(source);
    if (/\b(?:import|export)\b/.test(clean)) {
      let start = 0;
      let line = 1;
      for (const match of clean.matchAll(/\b(import|export)\s+([^;]+);/g)) {
        line += clean.slice(start, match.index).split("\n").length - 1;
        start = match.index;
        const scope = scopes(line) ?? (scopes.unitLine(line) ? [] : undefined);
        if (!scope) continue;
        const exported = match[1] === "export";
        const bindings = packageBindings(scope);
        if (exported && !bindings) continue;
        const items = match[2].split(",").map(item => /^\s*([A-Za-z_][\w$]*|\*)\s*::\s*([A-Za-z_][\w$]*|\*)\s*$/.exec(item));
        if (items.some(entry => !entry || entry[1] === "*" && (!exported || entry[2] !== "*"))) continue;
        const id = JSON.stringify(scope);
        const entries = visibility.imports.get(id) ?? [];
        const endLine = line + match[0].split("\n").length - 1;
        for (const entry of items) {
          const item = { line: endLine, packageName: entry![1], member: entry![2] };
          if (exported) {
            bindings!.exports.push(item);
          } else {
            entries.push(item);
            bindings?.imports.push(item);
            if (scope.length === 0) unitImports?.push(item);
          }
        }
        visibility.imports.set(id, entries);
      }
    }
    if (/\bpackage\b/.test(clean)) {
      let start = 0;
      let line = 1;
      let previousEnd = 0;
      for (const match of clean.matchAll(/^[ \t]*(localparam|parameter|typedef|const)\s+/gm)) {
        if (match.index < previousEnd) continue;
        line += clean.slice(start, match.index).split("\n").length - 1;
        start = match.index;
        const scope = scopes(line);
        if (!scope?.[0].startsWith("package ") || !scopes.packageItem(line)) continue;
        const declarationStart = start + match[0].length;
        const end = svaDeclarationEnd(clean, declarationStart);
        if (end === undefined) continue;
        previousEnd = end;
        const declaration = svaTokens(source.slice(declarationStart, end));
        const alias = match[1] === "typedef";
        const saveDefinition = (name: string, kind: "type" | "constant", header: string, body: string, dataType?: string,
          aggregate?: SvaPackedAggregate) => {
          const id = JSON.stringify([scope, name]);
          design.definitions.set(id, design.definitions.has(id) ? null : {
            kind, scope, line, visibility, header, body, dataType, aggregate, constantShadowed: () => false,
          });
        };
        if (alias && declaration.startsWith("enum ")) {
          const enumeration = svaEnumTypedef(declaration);
          if (!enumeration) continue;
          const { alias: type, base, values } = enumeration;
          const header = "enum " + type;
          saveDefinition(type, "type", header, "", base);
          for (const { name, value } of values) saveDefinition(name, "constant", header, value, base);
          continue;
        }
        if (/^(?:struct|union) /.test(declaration)) {
          const structure = svaPackedAggregate(declaration);
          if (!structure) continue;
          const layout = JSON.stringify(structure.aggregate, (_key, value) => value instanceof Map ? [...value] : value);
          if (alias) {
            const [declarator] = structure.declarators;
            if (structure.declarators.length === 1 && !declarator.dimensions && declarator.initializer === undefined)
              saveDefinition(declarator.name, "type", structure.header, layout, undefined, structure.aggregate);
          } else {
            for (const { name, dimensions, initializer } of structure.declarators) {
              if (!dimensions && initializer !== undefined)
                saveDefinition(name, "constant", [match[1], structure.header, layout].join(" "),
                  initializer, undefined, structure.aggregate);
            }
          }
          continue;
        }
        const data = svaDataDeclaration(declaration);
        if (!data) continue;
        const { type, items } = data;
        if (alias
          ? !type || items.length !== 1 || items[0].initializer !== undefined
          : !items.every(item => item.initializer !== undefined)) continue;
        for (const item of items) {
          saveDefinition(item.name, alias ? "type" : "constant",
            [match[1], item.dimensions].join(" ").trim(), item.initializer ?? "", type);
        }
      }
    }
    const declaration = /^[ \t]*(property|sequence)\s+([A-Za-z_][\w$]*)\s*(\([^;]*\))?\s*;([\s\S]*?)\bend\1\b/gm;
    let previous = 0;
    let line = 1;
    for (const match of clean.matchAll(declaration)) {
      line += clean.slice(previous, match.index).split("\n").length - 1;
      previous = match.index;
      const scope = scopes(line);
      const [, kind, name, ports, body] = match;
      if (!scope || /^\s*\x60/m.test(body)) continue;
      const id = JSON.stringify([scope, name]);
      const start = match.index + match[0].indexOf(";") + 1;
      const portStart = match.index + match[0].indexOf("(");
      const header = ports ? svaTokens(source.slice(portStart, portStart + ports.length)) : "";
      const bindings = packageBindings(scope);
      const definitions = bindings ? design.definitions : visibility.definitions;
      const definitionBody = svaTokens(source.slice(start, start + body.length));
      const formals = svaFormals(header);
      if (bindings && formals) {
        for (const reference of definitionBody.matchAll(svaReference)) {
          const { packageName, instancePath, member } = reference.groups!;
          if (packageName || instancePath || !member || formals.some(formal => formal.name === member)) continue;
          const index = reference.index!;
          if (/(?:\.|::) $/.test(definitionBody.slice(Math.max(0, index - 3), index))) continue;
          if (parenthesizedArguments(definitionBody, index + member.length)) bindings.referenced.add(member);
        }
      }
      const definition = {
        kind, scope, line, visibility, header,
        body: definitionBody, formals,
      };
      definitions.set(id, definitions.has(id) ? null : definition);
      if (!bindings && indexInstances)
        design.definitions.set(id, design.definitions.has(id) ? null : definition);
    }
    const functions = /^[ \t]*function\s+(?:(?:automatic|static)\s+)?(?:bit|logic|reg|byte|shortint|int|longint|integer)\b(?:\s+(?:signed|unsigned)\b)?(?:\s*\[[^\];]+\])*\s*([A-Za-z_][\w$]*)\s*(?:\([^;]*\))?\s*;([\s\S]*?)\bendfunction\b/gm;
    previous = 0;
    line = 1;
    for (const match of clean.matchAll(functions)) {
      line += clean.slice(previous, match.index).split("\n").length - 1;
      previous = match.index;
      const scope = scopes(line);
      if (!scope || /^\s*\x60/m.test(match[2])) continue;
      const id = JSON.stringify([scope, match[1]]);
      const start = match.index + match[0].indexOf(";") + 1;
      const header = svaTokens(source.slice(match.index, start));
      const body = svaTokens(source.slice(start, start + match[2].length));
      const definition: SvaDefinition = {
        kind: "function", scope, line, visibility, header, body,
        constantShadowed: scope[0].startsWith("package ") ? svaFunctionConstantShadows(header, body) : undefined,
      };
      const inPackage = scope[0].startsWith("package ");
      const definitions = inPackage ? design.definitions : visibility.definitions;
      definitions.set(id, definitions.has(id) ? null : definition);
      if (!inPackage && indexInstances)
        design.definitions.set(id, design.definitions.has(id) ? null : definition);
    }
  }
  if (indexInstances && scopes) {
    for (const [id, path] of scopes.localCheckers)
      design.localCheckers.set(id, design.localCheckers.has(id) ? null : path);
    for (const [id, header] of scopes.generates) {
      const generated = svaGenerate(header);
      if (generated) design.generates.set(id, design.generates.has(id) ? null : generated);
    }
    const clean = maskHdlTrivia(source);
    for (const module of clean.matchAll(/^[ \t]*(?:module|macromodule|interface(?!\s+class\b))\s+(?:(?:automatic|static)\s+)?([A-Za-z_][\w$]*)\s*(#)?/gm)) {
      const name = module[1];
      const parameters = module[2] && parenthesizedArguments(clean, module.index + module[0].length);
      const declarations = parameters && parameters.args.map(declaration => svaConstant(svaTokens(declaration), "parameter"));
      const valid = declarations && declarations.every(entry => entry !== undefined);
      design.constants.set(name, design.constants.has(name) ? null : {
        parameters: module[2] ? valid ? declarations : undefined : [],
        locals: [],
      });
    }
    for (const [index, line] of clean.split(/\r?\n/).entries()) {
      const declaration = /^\s*(localparam|parameter)\b[^;]*;/.
        exec(line)?.[0]?.trim().slice(0, -1);
      if (!declaration) continue;
      const scope = scopes(index + 1);
      if (scope?.length !== 1) continue;
      const module = design.constants.get(scope[0]);
      if (!module) continue;
      const local = svaConstant(svaTokens(declaration), "localparam");
      if (local) module.locals.push(local);
      else if (declaration.startsWith("parameter")) module.parameters = undefined;
    }
    let offset = 0;
    let line = 1;
    for (const match of clean.matchAll(svaInstanceStart)) {
      line += clean.slice(offset, match.index).split("\n").length - 1;
      offset = match.index;
      const scope = scopes(line);
      const { selector, targets, type } = match.groups!;
      if (simpleStatementStops.test(type) || (selector === undefined && !scope) || scope?.[0].startsWith("package ")) continue;
      let start = offset + match[0].length;
      const declarationStart = offset + match[0].lastIndexOf(type);
      let overrides: string[] = [];
      if (clean[start] === "#") {
        const parameters = parenthesizedArguments(clean, start + 1);
        if (!parameters) continue;
        overrides = parameters.args.length === 1 && !parameters.args[0] ? [] : parameters.args.map(svaTokens);
        start = parameters.end;
      }
      const instance = /^\s*([A-Za-z_][\w$]*)\s*((?:\[[^\[\];]+\]\s*)*)(?=\()/.exec(clean.slice(start));
      if (!instance) continue;
      const ranges: SvaRangeExpressions = [];
      for (const match of instance[2].matchAll(/\[([^:\]]+):([^:\]]+)\]/g)) ranges.push([svaTokens(match[1]), svaTokens(match[2])]);
      if (ranges.length !== [...instance[2].matchAll(/\[/g)].length) continue;
      const ports = parenthesizedArguments(clean, start + instance[0].length);
      if (!ports || !/^\s*;/.test(clean.slice(ports.end))) continue;
      const binding = {
        type, signature: svaTokens(source.slice(declarationStart, ports.end)), ranges, overrides,
        bindingTargetType: targets ? selector : undefined,
      };
      if (selector === undefined) {
        const id = JSON.stringify([scope, instance[1]]);
        design.instances.set(id, design.instances.has(id) ? null : binding);
        continue;
      }
      if (targets && !/^[A-Za-z_][\w$]*$/.test(selector)) continue;
      for (const targetText of (targets ?? selector).split(",")) {
        const writtenPath = targetText.replace(/\s/g, "");
        const byPath = targets !== undefined || writtenPath.includes(".");
        let target = writtenPath.replace(/^\$root\./, "");
        if (byPath && !writtenPath.startsWith("$root.") && design.top && !target.startsWith(design.top + ".")) {
          if (scope?.length !== 1 || scope[0] !== design.top) continue;
          target = design.top + "." + target;
        }
        const id = JSON.stringify([byPath ? "path" : "module", target, instance[1]]);
        design.boundInstances.set(id, design.boundInstances.has(id) ? null : binding);
      }
    }
  }
  const fromPackage = (packageName: string, member: string, visited: string[] = []): SvaDefinition | null | undefined => {
    const direct = design.definitions.get(JSON.stringify([packageScope(packageName), member]));
    if (direct !== undefined) return direct;
    const bindings = design.bindings.get(packageName);
    if (!bindings?.exports.length || visited.includes(packageName)) return;
    const explicit = bindings.imports.filter(entry => entry.member === member);
    const imported = explicit.length ? explicit : bindings.imports.filter(entry => entry.member === "*");
    const next = [...visited, packageName];
    const eligible = imported.filter(entry => bindings.exports.some(rule =>
      (rule.packageName === entry.packageName || rule.packageName === "*") &&
      (rule.member === member || rule.member === "*" &&
        (entry.member === member || bindings.referenced.has(member)))));
    const matches = new Set(eligible.map(entry => fromPackage(entry.packageName, member, next))
      .filter(match => match !== undefined));
    if (matches.size > 1) return null;
    return [...matches][0];
  };
  const find = (name: string, { scope, line, visibility }: SvaContext, wildcardKind?: "any" | "constant" | "type") => {
    for (let depth = scope.length; depth >= 0; depth--) {
      const parent = scope.slice(0, depth);
      const id = JSON.stringify([parent, name]);
      const definition = (parent[0]?.startsWith("package ") ? design.definitions : visibility.definitions).get(id);
      if (definition !== undefined) return definition ?? undefined;
      const imports = parent.length === 0 && visibility.unitImports
        ? visibility.unitImports : visibility.imports.get(JSON.stringify(parent))?.filter(entry => entry.line <= line);
      const explicit = new Set(imports?.filter(entry => entry.member === name).map(entry => entry.packageName));
      if (explicit.size) return explicit.size === 1 ? fromPackage([...explicit][0], name) ?? undefined : undefined;
      if (!wildcardKind) continue;
      const wildcard = new Set(imports?.filter(entry => entry.member === "*").map(entry => entry.packageName));
      const matches = [...wildcard].map(packageName => fromPackage(packageName, name))
        .filter(entry => entry !== undefined && (wildcardKind === "any" || !entry || entry.kind === wildcardKind));
      if (matches.length) return matches.length === 1 ? matches[0] ?? undefined : undefined;
    }
  };
  const runtimeHierarchy = (caller: string[]) => {
    type Part = [string, number[], SvaIndexRange[]];
    type Frame = { scope: string[]; path: string[]; values: ReadonlyMap<string, number>;
      components: Part[]; signatures: string[]; bindingSignatures: string[] };
    const empty = new Map<string, number>();
    const moduleValues = (type: string, current: string[], actuals: string[], parent: ReadonlyMap<string, number>) =>
      design.unresolvedOverrides ? empty :
        svaModuleValues(design.constants.get(type), actuals, parent, design.parameterOverrides.get(current.join(".")));
    const root: Frame = {
      scope: [caller[0]], path: [caller[0]], values: moduleValues(caller[0], [caller[0]], [], empty),
      components: [], signatures: [], bindingSignatures: [],
    };
    const step = (frame: Frame, component: string): Frame | null | undefined => {
      const part = /^([A-Za-z_][\w$]*)((?:\[-?\d{1,9}\])*)$/.exec(component);
      if (!part) return null;
      const [, name, subscripts] = part;
      const indices = [...subscripts.matchAll(/\[(-?\d{1,9})\]/g)].map(index => Number(index[1]));
      const ordinary = design.instances.get(JSON.stringify([frame.scope, name]));
      const byModule = frame.scope.length === 1 ?
        design.boundInstances.get(JSON.stringify(["module", frame.scope[0], name])) : undefined;
      const byPath = design.boundInstances.get(JSON.stringify(["path", frame.path.join("."), name]));
      const binding = byPath ?? byModule;
      if (byModule === null || byPath === null || (byModule && byPath) || (ordinary !== undefined && binding)) return null;
      if (binding?.bindingTargetType && (frame.scope.length !== 1 || frame.scope[0] !== binding.bindingTargetType)) return null;
      const child = ordinary === undefined ? binding : ordinary;
      let localChecker: string[] | null | undefined;
      if (child) {
        for (let depth = frame.scope.length; depth > 0 && localChecker === undefined; depth--)
          localChecker = design.localCheckers.get(JSON.stringify([...frame.scope.slice(0, depth), "checker " + child.type]));
      }
      if (localChecker === null) return null;
      const blockScope = [...frame.scope, name];
      const generated = design.generates.get(JSON.stringify(blockScope));
      if (child === undefined && generated === undefined) return;
      if (child === null || generated === null || child && generated) return null;
      const geometry = child ? { ranges: svaTargetRanges(child.ranges, indices, frame.values), signature: child.signature } :
        generated && svaGeneratedIndex(generated, indices, frame.values);
      if (!geometry?.ranges) return null;
      const nextPath = [...frame.path, name + indices.map(value => "[" + value + "]").join("")];
      return {
        scope: child ? localChecker ?? [child.type] : blockScope,
        path: nextPath,
        values: child ? moduleValues(child.type, nextPath, child.overrides, frame.values) : frame.values,
        components: [...frame.components, [name, indices, geometry.ranges]],
        signatures: [...frame.signatures, geometry.signature],
        bindingSignatures: child && (binding || localChecker) ? [...frame.bindingSignatures, child.signature] : frame.bindingSignatures,
      };
    };
    const frames = [root];
    for (const component of caller.slice(1)) {
      const frame = step(frames.at(-1)!, component);
      if (!frame) break;
      frames.push(frame);
    }
    return { root, frames, step };
  };
  const throughInstances = (path: string, member: string, scope: string[], caller?: string[]) => {
    const parts = path.slice(0, -3).split(" . ");
    if (caller?.length && caller[0] === design.top) {
      const { root, frames, step } = runtimeHierarchy(caller);
      if (frames.length === caller.length && JSON.stringify(frames.at(-1)!.scope) === JSON.stringify(scope)) {
        const names = parts.map(part => part.replace(/\s/g, ""));
        let frame: typeof root | null | undefined;
        if (names[0] === "$root") {
          if (names[1] === root.path[0]) {
            frame = root;
            names.splice(0, 2);
          }
        } else {
          const first = names.shift()!;
          for (let index = frames.length - 1; index >= 0; index--) {
            const ancestor = frames[index];
            frame = step(ancestor, first);
            if (frame !== undefined) break;
            if (ancestor.path.at(-1) === first || ancestor.scope.length === 1 && ancestor.scope[0] === first) {
              frame = ancestor;
              break;
            }
          }
        }
        for (const name of names) if (frame) frame = step(frame, name);
        if (!frame) return;
        const definition = design.definitions.get(JSON.stringify([frame.scope, member]));
        if (definition) return { definition, identity: [root.path[0], frame.components, frame.signatures], instancePath: frame.path };
        return;
      }
    }
    let target = scope;
    let absoluteRoot: string | undefined;
    const absolute = parts[0] === "$root";
    if (absolute) {
      parts.shift();
      const root = parts.shift();
      if (!root) return;
      target = [root];
      if (root !== design.top || scope.length !== 1 || scope[0] !== root) absoluteRoot = root;
    }
    const signatures: string[] = [];
    const components: [string, number[], SvaIndexRange[]][] = [];
    const empty = new Map<string, number>();
    let instance = absolute || scope.length === 1 && target[0] === design.top ? target[0] : undefined;
    let values = design.unresolvedOverrides || (!instance && design.parameterOverrides.size)
      ? empty : svaModuleValues(design.constants.get(target[0]), [], empty,
        instance ? design.parameterOverrides.get(instance) : undefined);
    for (const [offset, component] of parts.entries()) {
      const part = /^([A-Za-z_][\w$]*)((?: \[ (?:- )?\d{1,9} \])*)$/.exec(component);
      if (!part) return;
      const [, name, subscripts] = part;
      const indices = [...subscripts.matchAll(/\[ ((?:- )?\d{1,9}) \]/g)].map(index => Number(index[1].replace(" ", "")));
      let matched = false;
      const minimumDepth = offset === 0 && absoluteRoot === undefined ? 1 : target.length;
      for (let depth = target.length; depth >= minimumDepth; depth--) {
        const parent = target.slice(0, depth);
        const child = design.instances.get(JSON.stringify([parent, name]));
        const generated = design.generates.get(JSON.stringify([...parent, name]));
        if (child === undefined && generated === undefined) continue;
        const entry = child ?? generated;
        if (!entry || child === null || generated === null || (child && generated)) return;
        const geometry = child ? { ranges: svaTargetRanges(child.ranges, indices, values), signature: child.signature } :
          generated && svaGeneratedIndex(generated, indices, values);
        if (!geometry?.ranges) return;
        signatures.push(geometry.signature);
        target = child ? [child.type] : [...parent, name];
        if (instance) instance += "." + name + indices.map(index => "[" + index + "]").join("");
        if (child) values = design.unresolvedOverrides || (!instance && design.parameterOverrides.size)
          ? empty : svaModuleValues(design.constants.get(child.type), child.overrides, values,
            instance ? design.parameterOverrides.get(instance) : undefined);
        components.push([name, indices, geometry.ranges]);
        matched = true;
        break;
      }
      if (!matched) return;
    }
    const definition = design.definitions.get(JSON.stringify([target, member]));
    if (definition) return { definition, identity: [absoluteRoot, components, signatures], instancePath: undefined };
  };
  const dataTypeDefinition = (dataType: string, context: SvaContext) => {
    const alias = /^(?:([A-Za-z_][\w$]*) :: )?([A-Za-z_][\w$]*)$/.exec(dataType);
    if (!alias) return;
    const target = alias[1] ? fromPackage(alias[1], alias[2]) : find(alias[2], context, "type");
    if (target?.kind === "type") return target;
  };
  const resolveAggregate = (dataType: string | undefined, context: SvaContext) => {
    const visited = new Set<SvaDefinition>();
    while (dataType && visited.size < 16) {
      const target = dataTypeDefinition(dataType, context);
      if (!target || visited.has(target)) return;
      if (target.aggregate) return target;
      visited.add(target);
      dataType = target.dataType;
      context = target;
    }
  };
  const packedInteger = (expression: string, context: SvaContext, active = new Set<SvaDefinition>()): number | undefined => {
    if (active.size >= 16) return;
    const values = new Map<string, number>();
    let normalized = "";
    let start = 0;
    for (const reference of expression.matchAll(svaReference)) {
      const { packageName, instancePath, member } = reference.groups!;
      if (!member || instancePath) return;
      const definition = packageName ? fromPackage(packageName, member) : find(member, context, "constant");
      // A signed 32-bit declaration uses the same arithmetic bounds as svaInteger.
      if (definition?.kind !== "constant" || !/^(?:localparam|parameter)$/.test(definition.header) ||
          !/^(?:int|integer)(?: signed)?$/.test(definition.dataType ?? "") || active.has(definition)) return;
      active.add(definition);
      const value = packedInteger(definition.body, definition, active);
      active.delete(definition);
      if (value === undefined) return;
      const symbol = "count" + values.size;
      values.set(symbol, value);
      normalized += expression.slice(start, reference.index) + symbol;
      start = reference.index! + reference[0].length;
    }
    return svaInteger(normalized + expression.slice(start), values);
  };
  const packedVectorType = (type: string, context: SvaContext) => {
    const visited = new Set<SvaDefinition>();
    let base = type;
    while (visited.size < 16) {
      const alias = dataTypeDefinition(base, context);
      if (!alias?.dataType || visited.has(alias)) break;
      visited.add(alias);
      base = alias.dataType;
      context = alias;
    }
    return { base, layout: svaPackedVector(base, expression => packedInteger(expression, context)) };
  };
  const matchesPackedFieldType = (key: string, keyContext: SvaContext,
    field: string | SvaPackedAggregate, fieldContext: SvaContext,
  ) => {
    const defaultType = packedVectorType(key, keyContext).layout;
    const fieldType = typeof field === "string" ? packedVectorType(field, fieldContext).layout : undefined;
    if (!defaultType || !fieldType) return undefined;
    if ((fieldType.base === "bit") !== (defaultType.base === "bit")) return false;
    if (key === "bit" || key === "logic" || key === "reg") return true;
    return fieldType.signed === defaultType.signed && fieldType.ranges.length === defaultType.ranges.length &&
      fieldType.ranges.every(([left, right], index) => {
        const [defaultLeft, defaultRight] = defaultType.ranges[index];
        return Math.abs(left - right) === Math.abs(defaultLeft - defaultRight);
      });
  };
  const coerceTwoState = design.compiler !== "verilator";
  const packedInitializer = (expression: string, context: SvaContext,
    active = new Set<SvaDefinition>(), depth = 0,
  ): string | undefined => {
    if (depth >= 32) return;
    const reference = /^(?:([A-Za-z_][\w$]*) :: )?([A-Za-z_][\w$]*)((?: \[ [^\]]+ \])*)$/.exec(expression);
    if (!reference) {
      if (expression.startsWith("{ ") && expression.endsWith(" }")) {
        const body = expression.slice(2, -2);
        const replication = /^([A-Za-z_0-9$ ()+*/%:-]+) \{ (.+) \}$/.exec(body);
        const operands = replication ? replication[2] : body;
        const count = replication ? packedInteger(replication[1], context) : 1;
        if (count === undefined || count < 0) return;
        const group = parenthesizedArguments("( " + operands + " )", 0);
        if (group?.end !== operands.length + 4) return;
        const chunks: string[] = [];
        let length = 0;
        for (const item of group.args) {
          const operand = packedInitializer(item, context, active, depth + 1);
          if (operand === "0 ' b") continue;
          const size = operand && /^(\d[\d_]*) ' [sS]?[bBoOdDhH]/.exec(operand)?.[1];
          const width = size ? Number(size.replaceAll("_", "")) : 0;
          if (!operand || !width || width > 8192) return;
          const literal = svaPackedLiteral(operand, { base: "logic", width, signed: false }, false);
          if (!literal) return;
          chunks.push(literal.slice(-width));
          length += width;
          if (length > 8192 || length * count > 8192) return;
        }
        if (!length || !count) return "0 ' b";
        return (length * count) + " ' b" + chunks.join("").repeat(count);
      }
      const cast = /^(.+?) ' (?=\()/.exec(expression);
      if (!cast && !expression.startsWith("(")) return expression;
      const group = parenthesizedArguments(expression, cast?.[0].length ?? 0);
      if (group?.end !== expression.length || group.args.length !== 1) return;
      const operand = packedInitializer(group.args[0], context, active, depth + 1);
      if (!operand || !cast) return operand;
      const target = cast[1];
      const sizedOperand = /^(\d[\d_]*) ' ([sS]?)[bBoOdDhH]/.exec(operand);
      let layout: { base: string; width: number; signed: boolean } | undefined;
      if (target === "signed" || target === "unsigned") {
        const width = sizedOperand && Number(sizedOperand[1].replaceAll("_", ""));
        if (width && width <= 8192) layout = { base: "logic", width, signed: target === "signed" };
      } else {
        layout = packedVectorType(target, context).layout;
        if (!layout) {
          const width = packedInteger(target, context);
          if (width && width > 0 && width <= 8192)
            layout = { base: "logic", width, signed: Boolean(sizedOperand?.[2]) };
        }
      }
      if (layout) return svaPackedLiteral(operand, layout, coerceTwoState);
      return;
    }
    const definition = reference[1] ? fromPackage(reference[1], reference[2]) : find(reference[2], context, "constant");
    if (definition?.kind !== "constant" || !/^(?:parameter|localparam)$/.test(definition.header) ||
        !definition.dataType || active.size >= 16 || active.has(definition)) return;
    const { layout } = packedVectorType(definition.dataType, definition);
    if (!layout) return;
    active.add(definition);
    const initializer = packedInitializer(definition.body, definition, active, depth + 1);
    active.delete(definition);
    if (initializer === undefined) return;
    const literal = svaPackedLiteral(initializer, layout, coerceTwoState);
    if (!reference[3]) return literal;
    const selects = [...reference[3].matchAll(/ \[ ([^\]]+) \]/g)].map(select => select[1]);
    if (literal) return svaSelectPackedLiteral(literal, layout, selects,
      subscript => packedInteger(subscript, context), design.compiler === "verilator")?.literal;
  };
  type PackedLayout = { base: string; width: number; signed: boolean; key: unknown };
  type AggregateLayout = PackedLayout & {
    declaration: SvaPackedAggregate;
    context: SvaContext;
    members: ReadonlyMap<string, PackedLayout | AggregateLayout>;
  };
  const packedAggregateLayout = (type: string | SvaPackedAggregate | undefined, context: SvaContext, depth = 0):
    AggregateLayout | undefined => {
    if (!type || depth >= 16) return;
    const declaration = typeof type === "string" ? resolveAggregate(type, context) : undefined;
    const structure = typeof type === "string" ? declaration?.aggregate : type;
    if (!structure || structure.tagged) return;
    const fieldContext = declaration ?? context;
    const members = new Map<string, PackedLayout | AggregateLayout>();
    let width = 0;
    let base = "bit";
    for (const [name, field] of structure.fields) {
      const vector = typeof field === "string" ? packedVectorType(field, fieldContext).layout : undefined;
      const layout = vector ? { ...vector, key: vector.type } : packedAggregateLayout(field, fieldContext, depth + 1);
      if (!layout) return;
      if (structure.kind === "union") {
        if (width && width !== layout.width) return;
        width = layout.width;
      } else {
        width += layout.width;
      }
      if (width > 8192) return;
      if (layout.base !== "bit") base = "logic";
      members.set(name, layout);
    }
    if (!width) return;
    const key = [structure.kind, structure.signed, [...members].map(([name, layout]) => [name, layout.key])];
    return { width, base, signed: structure.signed, key, declaration: structure, context: fieldContext, members };
  };
  const packedAssignment = (layout: PackedLayout | AggregateLayout, value: string, constant: SvaDefinition,
    coerce: boolean, depth: number, active: ReadonlySet<SvaDefinition>,
  ): string | undefined => {
    if (depth >= 32) return;
    if ("declaration" in layout && layout.declaration.kind === "struct" && value.startsWith("' { ")) {
      const initializers = svaStructFieldValues(value, layout.declaration.fields,
        expression => packedInteger(expression, constant),
        (key, field) => matchesPackedFieldType(key, constant, field, layout.context));
      if (!initializers) return;
      const chunks = [];
      for (const [name, member] of layout.members) {
        const initializer = initializers.get(name);
        const literal = initializer === undefined ? undefined
          : packedAssignment(member, initializer, constant, coerce, depth + 1, active);
        if (literal === undefined) return;
        chunks.push(literal.slice(-member.width));
      }
      value = layout.width + " ' b" + chunks.join("");
    }
    const operand = packedAggregateOperand(value, constant, depth + 1, active);
    if (operand === undefined) return;
    const decimal = /^(?:- )?\d[\d_]{0,10}$/.test(operand) && Number(operand.replace(/[ _]/g, ""));
    const literal = typeof decimal === "number" && svaSignedInteger(decimal)
      ? "32 ' sd" + Number(BigInt.asUintN(32, BigInt(decimal))) : operand;
    return svaPackedLiteral(literal, layout, coerce);
  };
  const packedAggregateOperand = (expression: string, constant: SvaDefinition, depth: number,
    active: ReadonlySet<SvaDefinition>,
  ): string | undefined => {
    if (depth >= 32) return;
    const reference = /^(?:([A-Za-z_][\w$]*) :: )?([A-Za-z_][\w$]*)$/.exec(expression);
    if (reference) {
      const source = reference[1] ? fromPackage(reference[1], reference[2]) : find(reference[2], constant, "constant");
      if (source?.kind !== "constant" || active.has(source)) return;
      const layout = packedAggregateLayout(source.aggregate ?? source.dataType, source);
      if (layout) return packedAssignment(layout, source.body, source, coerceTwoState && layout.base === "bit",
        depth, new Set([...active, source]));
    }
    const cast = /^(.+?) ' (?=\()/.exec(expression);
    const type = cast && packedAggregateLayout(cast[1], constant);
    if (type || expression.startsWith("(")) {
      const group = parenthesizedArguments(expression, type ? cast![0].length : 0);
      if (group?.end !== expression.length || group.args.length !== 1) return;
      if (type) return packedAssignment(type, group.args[0], constant, coerceTwoState && type.base === "bit", depth, active);
      return packedAggregateOperand(group.args[0], constant, depth + 1, active);
    }
    return packedInitializer(expression, constant);
  };
  const packedAggregateKey = (constant: SvaDefinition, context: SvaContext) => {
    const declaration = resolveAggregate(constant.dataType, context);
    const tagged = declaration?.aggregate ?? constant.aggregate;
    if (tagged?.tagged) {
      const fieldContext = declaration ?? context;
      const members = [...tagged.fields].map(([name, field]) =>
        [name, field === "void" ? "void" : typeof field === "string" && packedVectorType(field, fieldContext).layout?.type]);
      if (members.some(([, type]) => !type)) return;
      const match = /^tagged ([A-Za-z_][\w$]*)(?: (.+))?$/.exec(constant.body);
      if (!match) return;
      const [, name, payload] = match;
      const field = tagged.fields.get(name);
      if (field === "void" && payload === undefined) return ["tagged", tagged.signed, members, name];
      const layout = typeof field === "string" && packedVectorType(field, fieldContext).layout;
      const literal = layout && payload !== undefined
        ? packedAssignment({ ...layout, key: layout.type }, payload, constant, false, 0, new Set([constant]))
        : undefined;
      if (literal !== undefined) return ["tagged", tagged.signed, members, name, literal];
      return;
    }
    const layout = packedAggregateLayout(constant.aggregate ?? constant.dataType, context);
    if (!layout) return;
    // A four-state aggregate retains the bits backing two-state members.
    const literal = packedAssignment(layout, constant.body, constant,
      coerceTwoState && layout.base === "bit", 0, new Set([constant]));
    if (literal !== undefined) return [layout.key, literal];
  };
  const projectStruct = (constant: SvaDefinition, fields: string[], expression: string,
    fieldStart: number, fieldEnd: number, reader: SvaContext,
  ) => {
    const rootType = constant.aggregate ?? constant.dataType;
    let type: string | SvaPackedAggregate | undefined = rootType;
    let context: SvaContext = constant;
    let value = constant.body;
    const active = new Set([constant]);
    for (const field of fields) {
      const declaration = typeof type === "string" ? resolveAggregate(type, context) : undefined;
      const aggregate = typeof type === "string" ? declaration?.aggregate : type;
      if (!aggregate) return;
      const memberType = aggregate.fields.get(field);
      if (!memberType) return;
      const memberContext = declaration ?? context;

      if (aggregate.kind === "struct" && value.startsWith("' { ")) {
        const initializer = svaStructFieldValues(value, aggregate.fields,
          expression => packedInteger(expression, constant),
          (key, member) => matchesPackedFieldType(key, constant, member, memberContext))?.get(field);
        if (initializer === undefined) return;
        value = initializer;
      } else {
        const layout = packedAggregateLayout(type, context);
        const member = layout?.members.get(field);
        if (!layout || !member) return;
        const packed = packedAssignment(layout, value, constant, false, 0, active);
        if (packed === undefined) return;
        let offset = 0;
        if (aggregate.kind === "struct") {
          for (const [name, other] of layout.members) {
            if (name === field) break;
            offset += other.width;
          }
        }
        const start = packed.length - layout.width + offset;
        value = member.width + " ' b" + packed.slice(start, start + member.width);
      }
      type = memberType;
      context = memberContext;
    }
    const aggregate = packedAggregateLayout(type, context);
    if (aggregate) {
      // VCS can compare the backing bits of a two-state substructure inside
      // a four-state parent, even when displaying that substructure coerces X/Z.
      const coerce = coerceTwoState && aggregate.base === "bit" &&
        packedAggregateLayout(rootType, constant)?.base === "bit";
      const literal = packedAssignment(aggregate, value, constant, coerce, 0, active);
      if (literal !== undefined) return { key: ["packed aggregate", aggregate.key, literal], end: fieldEnd };
    }
    if (typeof type !== "string") return;
    const { layout } = packedVectorType(type, context);
    const isUnknownCall = /(?<![\w$])\$isunknown((?: \()+) $/.exec(expression.slice(0, fieldStart));
    const closing = isUnknownCall && " )".repeat(isUnknownCall[1].length / 2);
    const coerce = coerceTwoState && layout?.base === "bit" &&
      packedAggregateLayout(rootType, constant)?.base === "bit";
    const literal = layout && packedAssignment({ ...layout, key: layout.type }, value, constant, coerce, 0, active);
    if (layout && literal !== undefined) {
      const valueAt = (bits: string, end: number) =>
        coerceTwoState && layout.base === "bit" && closing && expression.startsWith(closing, end)
          ? bits.replace(/[xz]/g, "0") : bits;
      const suffix = /^(?: \[ [^\[\]]+ \])+/.exec(expression.slice(fieldEnd))?.[0];
      if (suffix) {
        const selects = [...suffix.matchAll(/ \[ ([^\]]+) \]/g)].map(select => select[1]);
        const selected = svaSelectPackedLiteral(literal, layout, selects, subscript => {
          for (const reference of subscript.matchAll(svaReference)) {
            const { member, packageName } = reference.groups!;
            if (member && !packageName && reader.constantShadowed?.(member, fieldEnd) !== false) return;
          }
          return packedInteger(subscript, reader);
        }, design.compiler === "verilator");
        const end = fieldEnd + suffix.length;
        if (selected && !expression.startsWith(" [", end))
          return { key: ["packed selection", layout.base, selected.ranges, valueAt(selected.literal, end)], end };
      }
      return { type: layout.type, value: valueAt(literal, fieldEnd), structure: context, end: fieldEnd };
    }
    return { type, value, structure: context, end: fieldEnd };
  };
  const resolveInvocation = (expression: string, identifier: RegExpMatchArray, context: SvaContext, typeHead = false) => {
    const { packageName, instancePath, member: name } = identifier.groups!;
    const index = identifier.index!;
    if (!name || /(?:\.|::) $/.test(expression.slice(Math.max(0, index - 3), index))) return;
    const after = index + identifier[0].length;
    const call = parenthesizedArguments(expression, after);
    if (!call && !typeHead) {
      const parts = instancePath && /^(?:[A-Za-z_][\w$]* \. )+$/.test(instancePath)
        ? instancePath.slice(0, -3).split(" . ") : [];
      const [local, ...parents] = parts;
      const qualifiedFields = packageName && /^(?: \. [A-Za-z_][\w$]*)+/.exec(expression.slice(after))?.[0];
      const constant = qualifiedFields ? fromPackage(packageName!, name) :
        local && context.constantShadowed?.(local, index) === false ? find(local, context, "constant") : undefined;
      if (constant?.kind === "constant" && (constant.aggregate || resolveAggregate(constant.dataType, constant))) {
        const fields = qualifiedFields ? qualifiedFields.slice(3).split(" . ") : [...parents, name];
        const fieldEnd = after + (qualifiedFields?.length ?? 0);
        const projection = projectStruct(constant, fields, expression, index, fieldEnd, context);
        return {
          definition: constant, definitionContext: constant, args: [],
          end: projection?.end ?? fieldEnd,
          projection,
          identity: projection ? undefined : ["packed field", fields],
        };
      }
    }
    const bareConstant = !call && context.constantShadowed?.(name, index) === false;
    const wildcardKind = typeHead ? "type" : call ? "any" : bareConstant ? "constant" : undefined;
    const hierarchy = instancePath ? throughInstances(instancePath, name, context.scope, context.instancePath) : undefined;
    const definition = hierarchy ? hierarchy.definition : instancePath ? undefined :
      packageName ? fromPackage(packageName, name) : find(name, context, wildcardKind);
    if (!definition || (definition.kind === "function" && !call)) return;
    if (typeHead !== (definition.kind === "type")) return;
    if (definition.kind === "constant" && (call || (!packageName && !bareConstant))) return;
    const args = call?.args.length === 1 && !call.args[0] ? [] : call?.args ?? [];
    const definitionContext = hierarchy?.instancePath ? { ...definition, instancePath: hierarchy.instancePath } :
      !instancePath && !packageName && !definition.scope[0]?.startsWith("package ") && context.instancePath
        ? { ...definition, instancePath: context.instancePath } : definition;
    return { definition, definitionContext, args, end: call?.end ?? after, identity: hierarchy?.identity };
  };
  const hasExplicitDisable = (body: string, context: SvaContext) => {
    const visited = new Set<SvaDefinition>();
    while (visited.size <= 16) {
      const property = unwrapSvaProperty(body);
      const expression = unwrapSvaProperty(property.slice(assertionEventEnd(property)).trimStart());
      if (expression.startsWith("disable iff ")) return true;
      const head = expression.matchAll(svaReference).next().value;
      const invocation = head?.index === 0 ? resolveInvocation(expression, head, context) : undefined;
      if (invocation?.end !== expression.length || invocation.definition.kind !== "property" ||
          visited.has(invocation.definition)) return false;
      visited.add(invocation.definition);
      context = invocation.definitionContext;
      body = invocation.definition.body;
      for (let local = svaLocalDeclaration.exec(body); local; local = svaLocalDeclaration.exec(body))
        body = body.slice(local[0].length);
      if (!body.endsWith(" ;")) return false;
      body = body.slice(0, -2);
    }
    return false;
  };
  const resolveCalls = (expression: string, context: SvaContext, active: SvaDefinition[], dataType = false): string | undefined => {
    if (active.length > 16 || (!context.visibility.definitions.size && !design.definitions.size)) return;
    let start = 0;
    let result = "";
    for (const identifier of expression.matchAll(svaReference)) {
      const index = identifier.index!;
      if (index < start) continue;
      const invocation = resolveInvocation(expression, identifier, context, dataType && index === 0);
      if (!invocation || active.includes(invocation.definition)) continue;
      const { definition, definitionContext, args, end, identity } = invocation;
      const next = [...active, definition];
      const bindBody = (body: string) => resolveCalls(body, definitionContext, next);
      const shadowed = context.constantShadowed;
      const argumentContext = shadowed ? { ...context, constantShadowed: (name: string) => shadowed(name, index) } : context;
      let key: unknown;
      const formals = definition.formals;
      const actuals = formals && bindSvaActuals(formals, args);
      const structure = definition.kind === "constant" && !invocation.projection
        ? packedAggregateKey(definition, definitionContext)
        : undefined;
      const { projection } = invocation;
      if (projection?.key) {
        key = projection.key;
      } else if (projection) {
        const { type, value, structure } = projection;
        key = ["struct field", resolveCalls(type, structure, next, true) ?? type, bindBody(value) ?? value];
      } else if (structure) {
        key = ["packed aggregate", structure];
      } else if (formals && actuals?.every(actual => actual.value !== undefined)) {
        const bound = actuals.map(({ value, defaulted }) => {
          const binding = defaulted ? definitionContext : argumentContext;
          const content = resolveCalls(value!, binding, next) ?? value;
          if (defaulted && formals.some(formal => value!.split(" ").includes(formal.name)))
            return [definition.header, content];
          return defaulted && JSON.stringify(binding.scope) !== JSON.stringify(context.scope) ? [binding.scope, content] : content;
        });
        key = [formals.map(formal => formal.type), namedPropertyKey(definition.kind, definition.body, formals, bindBody), bound];
      } else {
        const isData = definition.kind === "constant" || definition.kind === "type";
        const header = isData ? bindBody(definition.header) ?? definition.header : definition.header;
        const type = definition.dataType && (resolveCalls(definition.dataType, definitionContext, next, true) ?? definition.dataType);
        const body = bindBody(definition.body) ?? definition.body;
        const actualKeys = args.map(arg => resolveCalls(arg, argumentContext, next) ?? arg);
        key = isData ? [header, type, body, actualKeys] : [header, body, actualKeys];
      }
      const digest = createHash("sha256").update(JSON.stringify([
        definition.kind, definition.scope, key, identity,
      ])).digest("hex");
      result += expression.slice(start, index) + "@sva:" + digest;
      start = end;
    }
    if (start > 0) return result + expression.slice(start);
  };
  const propertyFor = (text: string, scope: string[] | undefined, line: number, instancePath?: string[]) => {
    const match = assertionStatement.exec(text);
    if (!scope || !match) return;
    const [, head, originalBody, action] = match;
    let clock: string | null | undefined;
    let disable: string | null | undefined;
    for (let depth = scope.length; depth > 0 && (clock === undefined || disable === undefined); depth--) {
      const key = JSON.stringify(scope.slice(0, depth));
      if (clock === undefined) clock = defaultClocks.get(key);
      if (disable === undefined) disable = defaultDisables.get(key);
    }
    let body = clock && !originalBody.startsWith("@") ? clock + " " + originalBody : originalBody;
    const context = { scope, line, visibility, instancePath };
    if (disable && !hasExplicitDisable(body, context)) {
      const eventEnd = assertionEventEnd(body);
      const expression = body.slice(eventEnd).trimStart();
      const event = body.slice(0, eventEnd);
      body = (event ? event + " " : "") + "disable iff ( " + disable + " ) " + expression;
    }
    const effective = head + body + action;
    const resolved = resolveCalls(body, context, []);
    if (instancePath?.[0] === design.top && instancePath && (design.boundInstances.size || design.localCheckers.size)) {
      const { frames } = runtimeHierarchy(instancePath);
      const frame = frames.at(-1)!;
      if (frames.length === instancePath.length && frame.bindingSignatures.length &&
          JSON.stringify(frame.scope) === JSON.stringify(scope)) {
        const property = resolved === undefined ? assertionEquivalenceKey(effective) ?? effective : head + resolved + action;
        return JSON.stringify([property, frame.bindingSignatures]);
      }
    }
    if (resolved !== undefined) return head + resolved + action;
    if (clock || disable) return assertionEquivalenceKey(effective) ?? effective;
  };
  return Object.assign(propertyFor, {
    matchesScope(instancePath: string[], scope: string[]) {
      if (instancePath[0] !== design.top) return false;
      const { frames } = runtimeHierarchy(instancePath);
      return frames.length === instancePath.length && JSON.stringify(frames.at(-1)!.scope) === JSON.stringify(scope);
    },
  });
}

export async function readAssertionSourcePair(roots: Files, pair: AssertionSourcePair, signal: AbortSignal) {
  const files = { reference: resolve(roots.reference, pair.reference.file),
    candidate: resolve(roots.candidate, pair.candidate.file) };
  try {
    if (!await sourceFiles(files)) return;
    const read = async (side: Side) => {
      const content = await readFile(files[side], { signal, encoding: "utf8" });
      if (/\\\r?\n|\uFFFD/.test(content)) return;
      const label = pair.path.split(".").at(-1);
      const { line } = pair[side];
      const source = content.split(/\r?\n/);
      const start = source.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
      const text = source.join("\n");
      const heads = maskHdlTrivia(text).matchAll(assertionHead);
      for (const head of heads) {
        if (head.index < start) continue;
        if (head.index !== start) return;
        const assertion = assertionAt(text, head);
        if (assertion?.name === label) {
          const scopes = assertionScopes(text);
          const property = namedAssertionProperties(text, scopes)(assertion.text, scopes?.(line, label, true), line);
          return { ...assertion, property };
        }
        return;
      }
    };
    const [reference, candidate] = await Promise.all([read("reference"), read("candidate")]);
    if (reference && candidate)
      return { file: pair.reference.file, line: pair.reference.line,
        fingerprint: assertionFingerprint(reference.text, candidate.text, reference.property, candidate.property) };
  } catch {
    signal.throwIfAborted();
  }
}

type Compilation = {
  manifest: SimulationManifest;
  mappings?: SourceMappings;
  compiler?: HdlSourceCompiler;
  sourceSpellings?: ReadonlyMap<string, string | null>;
  includeSpellings?: ReadonlyMap<string, string | null>;
};

async function scanRegressionCompilation(
  { manifest, mappings, compiler, sourceSpellings, includeSpellings }: Compilation, signal: AbortSignal,
  visitSource?: Parameters<typeof compiledHdlIncludes>[4],
) {
  const units = (manifest.compilationUnits ?? [manifest.sources.map(({ path }) => path)]).map((files, index) => ({
    files: files.map(file => mapRegressionSource(file, mappings)),
    defines: [...manifest.defines, ...(manifest.compilationUnitOptions?.[index]?.defines ?? [])],
    includeDirectories: [manifest.workingDirectory, ...manifest.includeDirectories,
      ...(manifest.compilationUnitOptions?.[index]?.include_dirs ?? [])].map(file => mapRegressionSource(file, mappings)),
  }));
  const read = async (file: string) => {
    const information = await stat(file);
    if (information.isFile() && information.size <= sourceFileLimit)
      return readFile(file, { encoding: "utf8", signal });
  };
  const localWorkingDirectory = mapRegressionSource(manifest.workingDirectory, mappings);
  const localIncludeSpellings = new Map<string, string | null>();
  for (const [file, spelling] of includeSpellings ?? []) {
    const local = mapRegressionSource(file, mappings);
    const previous = localIncludeSpellings.get(local);
    localIncludeSpellings.set(local, previous === undefined || previous === spelling ? spelling : null);
  }
  const compilerSpelling = (name: string | null | undefined) => {
    if (!name) return;
    if (compiler === "vcs") return name;
    const normalized = name.replace(/^(?:\.\/)+/, "") || ".";
    if (compiler === "verilator" || normalized === name) return normalized;
  };
  const resolveInclude = async (argument: string, directories: readonly string[]) => {
    for (const directory of new Set(directories)) {
      signal.throwIfAborted();
      const target = mapRegressionSource(resolve(directory, argument), mappings);
      const information = await stat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        return undefined;
      });
      if (information?.isFile()) {
        const directorySpelling = localIncludeSpellings.get(directory);
        const spelling = compilerSpelling(isAbsolute(argument) || directory === localWorkingDirectory ? argument :
          directorySpelling && directorySpelling.replace(/\/+$/, "") + "/" + argument);
        return { path: await realpath(target), spelling };
      }
    }
  };
  if (units.some(unit => unit.files.length) && manifest.filelists.every(list => list.fingerprint !== null)) {
    const spellings = new Map<string, string | null>();
    for (const [file, spelling] of sourceSpellings ?? []) {
      const local = mapRegressionSource(file, mappings);
      const usable = compilerSpelling(spelling) ?? null;
      const previous = spellings.get(local);
      spellings.set(local, previous === undefined || previous === usable ? usable : null);
    }
    return compiledHdlIncludes(units, read, resolveInclude, signal, visitSource, compiler, spellings);
  }
}

export async function compiledRegressionAssertions(root: string, compilation: Compilation, operation: AbortSignal) {
  const signal = AbortSignal.any([operation, AbortSignal.timeout(5000)]);
  type Declaration = { file?: string; line: number; invocationEnd?: number; text: string; scope: string[];
    propertyFor: (instancePath: string[]) => string | undefined;
    matchesPath: (components: string[]) => boolean;
    generated: boolean; logical?: { file: string; line: number } };
  const assertions = new Map<string, Declaration[]>();
  const design = svaDesign();
  design.compiler = compilation.compiler;
  if (compilation.manifest.topModules.length === 1) design.top = compilation.manifest.topModules[0];
  design.unresolvedOverrides = compilation.manifest.unsupported.some(option => /^-(?:G|pvalue\+)/.test(option));
  for (const override of compilation.manifest.parameterOverrides) {
    const match = /^(?:((?:[A-Za-z_][\w$]*(?:\[-?\d+\])*\.)+))?([A-Za-z_][\w$]*)=(.+)$/.exec(override);
    if (!match) {
      design.unresolvedOverrides = true;
      continue;
    }
    const instance = match[1]?.slice(0, -1) ?? design.top;
    if (!instance) {
      design.unresolvedOverrides = true;
      continue;
    }
    const options = design.parameterOverrides.get(instance) ?? new Map<string, string>();
    options.set(match[2], svaTokens(match[3]));
    design.parameterOverrides.set(instance, options);
  }
  const importsByUnit = new Map<object, SvaImport[]>();
  const shareUnitImports = compilation.compiler !== undefined || compilation.manifest.compilationUnits !== undefined;
  try {
    const includes = await scanRegressionCompilation(compilation, signal,
      ({ source, sourceLines, sourceFiles, expandedLines, logicalLocations }, unit) => {
      const hasAssertions = /\bassert[ \t]+property\b/.test(source);
      if ((!hasAssertions && !/\b(?:module|interface|package|import|bind)\b/.test(source)) || source.includes("\uFFFD")) return;
      const scopes = assertionScopes(source);
      if (!scopes) return;
      let unitImports = importsByUnit.get(unit);
      if (!unitImports && shareUnitImports) {
        unitImports = [];
        importsByUnit.set(unit, unitImports);
      }
      const properties = namedAssertionProperties(source, scopes, design, unitImports, true);
      if (!hasAssertions) return;
      const lines = source.split(/\r?\n/);
      for (const { assertion, span } of assertionsInSpan(lines, { start: 1, count: lines.length })) {
        const scope = scopes(span.start, assertion.name, true);
        if (!scope) continue;
        const declarations = assertions.get(assertion.name) ?? [];
        let generated = false;
        for (let line = span.start; line < span.start + span.count && !generated; line++)
          generated = expandedLines.has(line);
        const logical = logicalLocations.get(span.start);
        const cache = new Map<string, string | undefined>();
        const entry: Declaration = { file: sourceWithin(root, sourceFiles[span.start]), line: sourceLines[span.start],
          invocationEnd: expandedLines.get(span.start),
          text: assertion.text, scope, generated: generated || logical !== undefined, logical,
          matchesPath(components) {
            return scope.some(part => part.startsWith("checker "))
              ? properties.matchesScope(components.slice(0, -1), scope)
              : assertionPathInScope(components, scope.slice(1));
          },
          propertyFor(instancePath) {
            const key = instancePath.join(".");
            if (!cache.has(key)) cache.set(key, properties(assertion.text, scope, span.start, instancePath));
            return cache.get(key);
          },
        };
        declarations.push(entry);
        assertions.set(assertion.name, declarations);
      }
    });
    if (!includes) return;
    return assertions;
  } catch {
    operation.throwIfAborted();
  }
}

export function findLogicalAssertionSource(
  declarations: Awaited<ReturnType<typeof compiledRegressionAssertions>>,
  file: string, line: number, path: string, workingDirectory: string, compiler?: HdlSourceCompiler,
) {
  const parts = path.split(".");
  const recorded = resolve(workingDirectory, file);
  const candidates = declarations?.get(parts.at(-1)!)?.filter(entry => {
    if (!entry.logical || !entry.matchesPath(parts)) return false;
    const offset = line - entry.logical.line;
    return offset >= 0 && offset <= (entry.invocationEnd ?? entry.line) - entry.line;
  });
  if (!candidates?.length) return;
  const exact = candidates.filter(entry => resolve(workingDirectory, entry.logical!.file) === recorded);
  const matches = exact.length || compiler !== "verilator" || basename(file) !== file ? exact :
    candidates.filter(entry => basename(entry.logical!.file) === file);
  if (matches.length === 1 && matches[0].file)
    return { file: matches[0].file, line: matches[0].line + line - matches[0].logical!.line };
}

export function findCompiledAssertionPair(
  reference: Awaited<ReturnType<typeof compiledRegressionAssertions>>,
  candidate: Awaited<ReturnType<typeof compiledRegressionAssertions>>,
  file: string, line: number, path: string,
) {
  const components = path.split(".");
  const label = components.at(-1)!;
  const candidates = candidate?.get(label);
  if (!candidates) return;
  const matches = candidates.filter(entry => entry.file === file &&
    line >= entry.line && line <= (entry.invocationEnd ?? entry.line));
  if (matches.length !== 1) return;
  const [moved] = matches;
  const scope = moved.scope.slice(1);
  if (!moved.matchesPath(components)) return;
  const scopeKey = JSON.stringify(moved.scope);
  const sameScope = (entry: typeof moved) => JSON.stringify(entry.scope) === scopeKey;
  if (candidates.filter(sameScope).length !== 1) return;
  const references = reference?.get(label)?.filter(sameScope);
  if (references?.length !== 1) return;
  const [original] = references;
  const localChecker = scope.some(part => part.startsWith("checker "));
  if (localChecker && !original.matchesPath(components)) return;
  const groupPath = localChecker ? undefined : normalizedAssertionGroupPath(components, scope);
  const caller = components.slice(0, -1);
  const originalProperty = original.propertyFor(caller);
  const movedProperty = moved.propertyFor(caller);
  if (original.file && (original.file !== file || original.generated || moved.generated ||
      originalProperty !== undefined || movedProperty !== undefined))
    return { file: original.file, line: original.line,
      fingerprint: assertionFingerprint(original.text, moved.text, originalProperty, movedProperty), groupPath };
}

export async function findIncludedAssertionPair(
  roots: Files, file: string, line: number, path: string, signal: AbortSignal,
  compilation?: Compilation,
) {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const label = path.split(".").at(-1);
  const header = resolve(roots.candidate, file);
  const physicalHeader = await realpath(header).catch(() => header);
  const includePattern = /^[ \t]*`include[ \t]+"([^"\r\n]+)"[ \t]*$/gm;
  const read = async (candidate: string) => {
    const info = await stat(candidate);
    if (!info.isFile() || info.size > sourceFileLimit) return;
    return readFile(candidate, { encoding: "utf8", signal: budget });
  };
  async function* archivedIncludes() {
    const directories = [roots.candidate];
    for (const directory of directories) {
      budget.throwIfAborted();
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        budget.throwIfAborted();
        const candidate = resolve(directory, entry.name);
        if (entry.isDirectory() && entry.name !== ".git") {
          directories.push(candidate);
          continue;
        }
        if (!entry.isFile() || !/\.(?:svh?|vh?)$/i.test(entry.name) || candidate === header) continue;
        const content = await read(candidate);
        if (content === undefined) continue;
        const code = content.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\[^\r\n])*"/g,
          fragment => fragment.startsWith('"') ? fragment : fragment.replace(/[^\r\n]/g, " "));
        for (const match of code.matchAll(includePattern)) {
          if (resolve(directory, match[1]) === header)
            yield { parent: candidate, offset: match.index };
        }
      }
    }
  }
  try {
    let matches: AsyncIterable<{ parent: string; offset: number }> | { parent: string; offset: number }[];
    if (compilation) {
      const includes = await scanRegressionCompilation(compilation, budget);
      if (!includes) return;
      matches = includes.filter(include => include.child === physicalHeader);
    } else matches = archivedIncludes();
    let match: { parent: string; offset: number } | undefined;
    for await (const candidate of matches) {
      if (match) return;
      match = candidate;
    }
    if (!match || !label) return;
    const { parent: candidate, offset } = match;
    const parent = sourceWithin(roots.candidate, candidate);
    if (!parent) return;
    const reference = resolve(roots.reference, parent);
    const referenceText = await read(reference);
    const candidateText = await read(candidate);
    if (referenceText === undefined || candidateText === undefined) return;
    const before = referenceText.split(/\r?\n/);
    const includeLine = candidateText.slice(0, offset).split("\n").length;
    const changes = await diffLines({ reference, candidate }, budget);
    const replacement = changes.find(({ hunk }) => includeLine >= hunk.candidate.start &&
      includeLine < hunk.candidate.start + hunk.candidate.count);
    if (!replacement) return;
    const span = replacement.hunk.reference;
    const declarations = assertionsInSpan(before.slice(span.start - 1, span.start - 1 + span.count), span)
      .filter(({ assertion }) => assertion.name === label);
    if (declarations.length !== 1) return;
    const declaration = declarations[0];
    const scope = assertionScopes(referenceText)?.(declaration.span.start, label, true);
    const parentLines = candidateText.split(/\r?\n/);
    parentLines[includeLine - 1] = label + ": assert property (1);";
    const candidateScope = assertionScopes(parentLines.join("\n"))?.(includeLine, label, true);
    if (!scope || !candidateScope || JSON.stringify(scope) !== JSON.stringify(candidateScope) ||
      !assertionPathInScope(path.split("."), scope.slice(1))) return;
    return await readAssertionSourcePair(roots, {
      path, reference: { file: parent, line: declaration.span.start }, candidate: { file, line },
    }, budget);
  } catch {
    signal.throwIfAborted();
  }
}

function maskHdlTrivia(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\[^\r\n])*"|\\[^\s]+/g,
    fragment => fragment.replace(/[^\r\n]/g, " "));
}

function assertionScopes(text: string) {
  const source = maskHdlTrivia(text);
  type Scope = { path: string[]; labels: Map<string, number>; declarations: Map<string, number> };
  const lines: (Scope | undefined)[] = [undefined];
  const unitLines = new Set<number>();
  const packageItems = new Set<number>();
  const generates = new Map<string, string>();
  const localCheckers = new Map<string, string[]>();
  const scopeCounts = new Map<string, number>();
  const blocks: (Scope | undefined)[] = [];
  let module: Scope | undefined;
  let moduleEnd: string | undefined;
  let localChecker: Scope | undefined;
  let enclosingBlocks = 0;
  let packageDeclaration: Scope | undefined;
  let packageSubprogram = false;
  let otherDesign: string | undefined;
  let classDepth = 0;
  let generate = false;
  let procedure = false;
  let subprogram = false;
  const addScope = (path: string[]) => {
    const key = JSON.stringify(path);
    scopeCounts.set(key, (scopeCounts.get(key) ?? 0) + 1);
    return { path, labels: new Map<string, number>(), declarations: new Map<string, number>() };
  };
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:(?:virtual|interface)\s+)?class\b/.test(line)) classDepth++;
    if (classDepth) {
      lines.push(undefined);
      if (/\bendclass\b/.test(line)) classDepth--;
      continue;
    }
    const packageName = /^\s*package\s+(?:(?:automatic|static)\s+)?([A-Za-z_][\w$]*)/.exec(line)?.[1];
    if (packageName) {
      if (packageDeclaration || module) return;
      packageDeclaration = addScope(packageScope(packageName));
    }
    if (packageDeclaration) {
      if (!packageSubprogram) packageItems.add(lines.length);
      if (/^\s*(?:function|task)\b/.test(line)) packageSubprogram = true;
      if (/\bend(?:function|task)\b/.test(line)) packageSubprogram = false;
      lines.push(packageDeclaration);
      if (/\bendpackage\b/.test(line)) packageDeclaration = undefined;
      continue;
    }
    if (!module && !otherDesign) {
      const kind = /^\s*(program|primitive|config)\b/.exec(line)?.[1];
      if (kind) otherDesign = "end" + kind.split(" ").at(-1);
    }
    if (otherDesign) {
      lines.push(undefined);
      if (new RegExp("\\b" + otherDesign + "\\b").test(line)) otherDesign = undefined;
      continue;
    }
    const start = /^\s*(module|macromodule|interface|checker)\s+(?:(?:automatic|static)\s+)?([A-Za-z_][\w$]*)/.exec(line);
    const end = /^\s*(endmodule|endinterface|endchecker)\b/.exec(line);
    if (module && start?.[1] === "checker") {
      const parent = blocks.length ? blocks.at(-1) : module;
      if (!parent || localChecker || procedure || subprogram || moduleEnd === "endchecker") {
        otherDesign = "endchecker";
        lines.push(undefined);
      } else {
        localChecker = addScope([...parent.path, "checker " + start[2]]);
        localCheckers.set(JSON.stringify(localChecker.path), localChecker.path);
        enclosingBlocks = blocks.length;
        lines.push(localChecker);
      }
      continue;
    }
    if (localChecker && end?.[1] === "endchecker") {
      if (blocks.length !== enclosingBlocks) return;
      lines.push(localChecker);
      localChecker = undefined;
      continue;
    }
    if (start && start[2] !== "class") {
      if (module) return;
      module = addScope([start[2]]);
      moduleEnd = start[1] === "macromodule" ? "endmodule" : "end" + start[1];
    } else if (end) {
      if (!module || end[1] !== moduleEnd || generate || blocks.length) return;
      module = undefined;
    }
    if (!module && !end) unitLines.add(lines.length);
    if (/^\s*(?:initial|final|always(?:_comb|_ff|_latch)?)\b/.test(line))
      procedure = true;
    if (/^\s*(?:function|task)\b/.test(line)) subprogram = true;
    if (/^\s*(?:endfunction|endtask)\b/.test(line)) subprogram = false;
    const currentScope = () => localChecker && blocks.length === enclosingBlocks
      ? localChecker : blocks.length ? blocks.at(-1) : module;
    let scope = currentScope();
    const declaration = /^\s*([a-zA-Z_][\w$]*)\s*:\s*assert\s+property\b/.exec(line);
    const declarationScope = scope;
    for (const token of line.matchAll(/(?<![\w$`])(endgenerate|generate|join_none|join_any|join|fork|end|begin)(?![\w$])(?:\s*:\s*([a-zA-Z_][\w$]*))?/g)) {
      const [, keyword, name] = token;
      if (keyword === "generate") {
        if (!module || generate) return;
        generate = true;
      } else if (keyword === "endgenerate") {
        if (!generate || blocks.length) return;
        generate = false;
      } else if (module && keyword === "fork") {
        if (/\b(?:wait|disable)\s*$/.test(line.slice(0, token.index))) continue;
        blocks.push(undefined);
        scope = undefined;
        procedure = false;
      } else if (module && keyword === "begin") {
        const header = line.slice(0, token.index).trim().replace(/[ \t]+/g, " ");
        const conditional = /^(?:if|for)\s*\(.+\)$/.test(header);
        const generated = !procedure && !subprogram && (generate || conditional);
        // The simulator assigns genblkN. Match unnamed blocks by their unique
        // source header and verify the generated suffix in the diagnostic.
        const part = name ?? (conditional && !/[`\\]/.test(header) ? "@" + header : undefined);
        scope = scope && generated && part ? addScope([...scope.path, part]) : undefined;
        if (scope && name && scopeCounts.get(JSON.stringify(scope.path)) === 1)
          generates.set(JSON.stringify(scope.path), header);
        blocks.push(scope);
        procedure = false;
      } else if (module && (keyword === "end" || forkEnd.test(keyword))) {
        if (!blocks.length || localChecker && blocks.length <= enclosingBlocks) return;
        blocks.pop();
        scope = currentScope();
      }
    }
    if (procedure && /;\s*$/.test(line)) procedure = false;
    scope = declaration ? declarationScope : scope;
    if (scope) {
      for (const [, label] of line.matchAll(/\b([a-zA-Z_][\w$]*)\s*:(?!:)/g))
        scope.labels.set(label, (scope.labels.get(label) ?? 0) + 1);
      if (declaration) scope.declarations.set(declaration[1], lines.length);
    }
    lines.push(scope);
  }
  if (module || generate || packageDeclaration || localChecker || classDepth) return;
  const scopeAt = (line: number, name?: string, requireDeclaration = false) => {
    const scope = lines[line];
    if (scope && (name === undefined || ((!requireDeclaration || scope.declarations.get(name) === line) &&
      scope.labels.get(name) === 1)) && scope.path.every((_, index) =>
      scopeCounts.get(JSON.stringify(scope.path.slice(0, index + 1))) === 1))
      return scope.path;
  };
  for (const id of generates.keys()) if (scopeCounts.get(id) !== 1) generates.delete(id);
  for (const id of localCheckers.keys()) if (scopeCounts.get(id) !== 1) localCheckers.delete(id);
  return Object.assign(scopeAt, {
    unitLine: (line: number) => unitLines.has(line),
    packageItem: (line: number) => packageItems.has(line),
    generates, localCheckers,
  });
}

function assertionPathInScope(path: string[], scope: string[]) {
  return scope.every((part, index) => {
    const component = path.at(index - scope.length - 1);
    const name = component?.replace(/\[-?\d+\]$/, "");
    return part.startsWith("@") ? name !== undefined && /^genblk\d+$/.test(name) : name === part;
  });
}

function normalizedAssertionGroupPath(parts: string[], scope: string[]) {
  if (!scope.some(part => part.startsWith("@"))) return;
  const start = parts.length - scope.length - 1;
  return parts.map((part, index) => scope[index - start]?.startsWith("@")
    ? part.replace(/^genblk\d+/, "genblk") : part).join(".");
}

export async function mapRegressionSourceLines(paths: Files, signal: AbortSignal) {
  try {
    const [reference, candidate] = await Promise.all([realpath(paths.reference), realpath(paths.candidate)]);
    if (!await sourceFiles({ reference, candidate })) return;
    const [left, right] = await Promise.all([readFile(reference, { signal }), readFile(candidate, { signal })]);
    let changes = left.equals(right) ? [] : await diffLines({ reference, candidate }, signal);
    type AssertionMapping = { name: string; referenceStart: number; candidate: Span; fingerprint?: string; scope?: string[] };
    const assertions = new Map<Hunk, AssertionMapping[]>();
    const declarationMappings: AssertionMapping[] = [];
    const hdl = /\.(?:svh?|vh?)$/i;
    const referenceText = hdl.test(paths.reference) ? left.toString("utf8") : undefined;
    const candidateText = hdl.test(paths.candidate) ? right.toString("utf8") : undefined;
    let scopes: { reference: ReturnType<typeof assertionScopes>; candidate: ReturnType<typeof assertionScopes> } | undefined;
    const getScopes = () => {
      if (scopes) return scopes;
      if (referenceText === undefined || candidateText === undefined ||
        /\\\r?\n|\uFFFD/.test(referenceText) || /\\\r?\n|\uFFFD/.test(candidateText)) return;
      return scopes = {
        reference: assertionScopes(referenceText),
        candidate: assertionScopes(candidateText),
      };
    };
    if (changes.length && referenceText !== undefined && candidateText !== undefined) {
      // A continued string or macro can make spacing on the next line significant.
      if (!/\\\r?\n|\uFFFD/.test(referenceText) && !/\\\r?\n|\uFFFD/.test(candidateText)) {
        const referenceSource = referenceText.split(/\r?\n/);
        const candidateSource = candidateText.split(/\r?\n/);
        const spanInFile = (source: string[]) => ({ start: 1, count: source.length });
        if (/\bassert\s+property\b/.test(referenceText) && /\bassert\s+property\b/.test(candidateText)) {
          const referenceDeclarations = assertionsInSpan(referenceSource, spanInFile(referenceSource));
          const candidateDeclarations = assertionsInSpan(candidateSource, spanInFile(candidateSource));
          const pairScopes = getScopes();
          const referenceProperties = namedAssertionProperties(referenceText, pairScopes?.reference);
          const candidateProperties = namedAssertionProperties(candidateText, pairScopes?.candidate);
          const referenceByScope = new Map<string, (typeof referenceDeclarations)[number]>();
          for (const declaration of referenceDeclarations) {
            const { assertion, span } = declaration;
            const scope = pairScopes?.reference?.(span.start, assertion.name, true);
            if (scope) referenceByScope.set(JSON.stringify([scope, assertion.name]), declaration);
          }
          for (const { assertion, span } of candidateDeclarations) {
            const scope = pairScopes?.candidate?.(span.start, assertion.name, true);
            const original = scope && referenceByScope.get(JSON.stringify([scope, assertion.name]));
            if (!original || !scope) continue;
            const fingerprint = assertionFingerprint(original.assertion.text, assertion.text,
              referenceProperties(original.assertion.text, scope, original.span.start),
              candidateProperties(assertion.text, scope, span.start));
            declarationMappings.push({ name: assertion.name, referenceStart: original.span.start,
              candidate: span, fingerprint,
              scope: scope.slice(1) });
          }
        }
        type Assertion = NonNullable<ReturnType<typeof standaloneAssertion>>;
        const removed: { assertion: Assertion; span: Span }[] = [];
        const inserted: { assertion: Assertion; span: Span; hunk: Hunk }[] = [];
        const pair = (
          reference: Assertion, candidate: Assertion, hunk: Hunk, referenceStart: number,
          candidateSpan: Span, scope?: string[],
        ) => {
          const fingerprint = assertionFingerprint(reference.text, candidate.text);
          const entries = assertions.get(hunk) ?? [];
          entries.push({ name: candidate.name, referenceStart, candidate: candidateSpan, fingerprint, scope });
          assertions.set(hunk, entries);
        };
        changes = changes.flatMap(change => {
          const { hunk } = change;
          const normalize = (source: string[], span: Span) => span.count
            ? source.slice(span.start - 1, span.start - 1 + span.count).map(hdlSpacingKey)
            : [];
          const before = normalize(referenceSource, hunk.reference);
          const after = normalize(candidateSource, hunk.candidate);
          if (before.length === after.length && before.every((line, index) => line === after[index])) return [];
          const referenceAssertion = standaloneAssertion(before);
          const candidateAssertion = standaloneAssertion(after);
          if (referenceAssertion && candidateAssertion?.name === referenceAssertion.name)
            pair(referenceAssertion, candidateAssertion, hunk, hunk.reference.start, hunk.candidate);
          else if (hunk.candidate.count === 0)
            removed.push(...assertionsInSpan(before, hunk.reference));
          else if (hunk.reference.count === 0)
            inserted.push(...assertionsInSpan(after, hunk.candidate).map(entry => ({ ...entry, hunk })));
          const fingerprint = createHash("sha256").update(JSON.stringify([before, after])).digest("hex");
          return [{ ...change, fingerprint }];
        });
        if (removed.length && inserted.length) {
          const pairScopes = getScopes();
          const deletedByScope = new Map<string, (typeof removed)[number]>();
          for (const entry of removed) {
            const { name } = entry.assertion;
            const scope = pairScopes?.reference?.(entry.span.start, name, true);
            if (scope) deletedByScope.set(JSON.stringify([scope, name]), entry);
          }
          for (const added of inserted) {
            const { name } = added.assertion;
            const scope = pairScopes?.candidate?.(added.span.start, name, true);
            const deleted = scope && deletedByScope.get(JSON.stringify([scope, name]));
            if (deleted && scope)
              pair(deleted.assertion, added.assertion, added.hunk, deleted.span.start, added.span, scope.slice(1));
          }
        }
      }
    }
    const referenceLines = sourceLineCount(left);
    const candidateLines = sourceLineCount(right);
    const mapLine = (line: number, assertionPath?: string) => {
      if (line > candidateLines) return;
      const path = assertionPath?.split(".");
      const matches = ({ candidate, name, scope }: AssertionMapping) => path?.at(-1) === name &&
        line >= candidate.start && line < candidate.start + candidate.count && assertionPathInScope(path, scope ?? []);
      const position = ({ referenceStart, fingerprint }: AssertionMapping) =>
        fingerprint === undefined ? referenceStart : { referenceStart, offset: 0, fingerprint };
      const declaration = path && declarationMappings.find(matches);
      if (declaration) return position(declaration);
      let shift = 0;
      for (const { hunk, fingerprint } of changes) {
        const { start, count } = hunk.candidate;
        const first = count === 0 ? start + 1 : start;
        if (line < first) break;
        if (line < first + count) {
          const assertion = path && assertions.get(hunk)?.find(matches);
          if (assertion) return position(assertion);
          return { referenceStart: hunk.reference.start, offset: line - first, fingerprint };
        }
        shift += hunk.reference.count - count;
      }
      const mapped = line + shift;
      if (mapped > 0 && mapped <= referenceLines) return mapped;
    };
    function assertionGroupPath(line: number, referenceLine: number, path: string) {
      if (!/\.genblk\d+(?:\[-?\d+\])?\./.test(path)) return;
      const parts = path.split(".");
      const name = parts.at(-1)!;
      const pairScopes = getScopes();
      const candidate = pairScopes?.candidate?.(line, name, true);
      const reference = pairScopes?.reference?.(referenceLine, name, true);
      if (!candidate || !reference || JSON.stringify(candidate) !== JSON.stringify(reference)) return;
      const scope = candidate.slice(1);
      if (assertionPathInScope(parts, scope)) return normalizedAssertionGroupPath(parts, scope);
    }
    return Object.assign(mapLine, { assertionGroupPath });
  } catch {
    signal.throwIfAborted();
  }
}

export async function mapGitRenameSourceLines(roots: Files, rename: SourceFilePair, signal: AbortSignal) {
  try {
    // The working tree may have changed since the rename was committed.
    const [newInReference, oldInCandidate] = await Promise.all([
      resolveSourceFile(resolve(roots.reference), resolve(roots.reference, rename.candidate)),
      resolveSourceFile(resolve(roots.candidate), resolve(roots.candidate, rename.reference)),
    ]);
    if (newInReference || oldInCandidate) return;
    return await mapRegressionSourceLines({
      reference: resolve(roots.reference, rename.reference),
      candidate: resolve(roots.candidate, rename.candidate),
    }, signal);
  } catch {
    signal.throwIfAborted();
  }
}

export async function correlateRegressionChanges(
  roots: Files,
  sites: DivergenceSource[],
  operation: AbortSignal,
  mappings?: Partial<Record<Side, SourceMappings>>,
  sourceFilePairs?: readonly SourceFilePair[],
) {
  const byFile = new Map<string, DivergenceSource[]>();
  const relativePaths: Record<Side, Map<string, string | undefined>> = {
    reference: new Map(),
    candidate: new Map(),
  };
  let outsideRoots = 0;
  for (const site of sites) {
    operation.throwIfAborted();
    const uri = site.location.uri;
    const cache = relativePaths[site.side];
    if (!cache.has(uri)) {
      const relative = uri.startsWith("file:")
        ? await sourceWithinResolved(roots[site.side],
          mapRegressionSource(fileURLToPath(uri), mappings?.[site.side]))
        : undefined;
      cache.set(uri, relative);
    }
    const file = cache.get(uri);
    if (!file) {
      outsideRoots++;
      continue;
    }
    const list = byFile.get(file) ?? [];
    list.push(site);
    byFile.set(file, list);
  }
  const issues: { file: string; reason: string }[] = [];
  const matches: SourceMatch[] = [];
  const renames: (SourceRename & { changed: boolean; paths: Files })[] = [];
  const oneSided = new Map<string, SourceFile>();
  const collect = (hunks: FileHunk[], file: string, paths: Files, locations: DivergenceSource[],
    rename?: SourceRename) => {
    for (const change of hunks) {
      const evidence = locations.filter(({ side, location }) => intersects(change.hunk[side], location));
      if (evidence.length) matches.push({ file, paths, ...change, ...(rename && { rename }), evidence });
    }
  };
  let comparedFiles = 0;
  let sharedFiles = 0;
  const tracedFiles = byFile.size;
  const pairs = sourceFilePairs ?? [];
  const configured = new Set(pairs.map(pair => pair.reference));
  const configuredTargets = new Set(pairs.map(pair => pair.candidate));
  const entries = new Map([...byFile].slice(0, 64));
  for (const pair of pairs) {
    operation.throwIfAborted();
    const locations = (side: Side) => {
      const sites = entries.get(pair[side]) ?? [];
      const retained = sites.filter(site => site.side !== side);
      if (retained.length) entries.set(pair[side], retained);
      else entries.delete(pair[side]);
      return sites.filter(site => site.side === side);
    };
    const evidence = [...locations("reference"), ...locations("candidate")];
    if (!evidence.length) continue;
    const paths = { reference: resolve(roots.reference, pair.reference), candidate: resolve(roots.candidate, pair.candidate) };
    try {
      const [reference, candidate] = await Promise.all([
        resolveSourceFile(resolve(roots.reference), paths.reference),
        resolveSourceFile(resolve(roots.candidate), paths.candidate),
      ]);
      if (!reference || !candidate || !await sourceFiles({ reference, candidate })) {
        issues.push({ file: pair.candidate, reason: "configuredSourcePairUnavailable" });
        continue;
      }
      const rename = { ...pair, configured: true } as const;
      const hunks = reference === candidate ? [] : await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      renames.push({ ...rename, changed: hunks.length > 0, paths });
      collect(hunks, pair.candidate, paths, evidence, rename);
    } catch {
      operation.throwIfAborted();
      issues.push({ file: pair.candidate, reason: "configuredSourcePairUnavailable" });
    }
  }
  for (const [file, locations] of entries) {
    operation.throwIfAborted();
    const paths = { reference: resolve(roots.reference, file), candidate: resolve(roots.candidate, file) };
    try {
      const [reference, candidate] = await Promise.all([
        resolveSourceFile(resolve(roots.reference), paths.reference),
        resolveSourceFile(resolve(roots.candidate), paths.candidate),
      ]);
      if (!reference && !candidate) {
        issues.push({ file, reason: "sourceOrGitUnavailable" });
        continue;
      }
      if (reference === candidate) {
        sharedFiles++;
        continue;
      }
      if (!reference || !candidate) {
        oneSided.set(file, { file, paths, locations, reference, candidate });
        continue;
      }
      if (!await sourceFiles({ reference, candidate })) {
        issues.push({ file, reason: "unsupportedSourceFile" });
        continue;
      }
      const hunks = await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      collect(hunks, file, paths, locations);
    } catch (error) {
      operation.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      issues.push({ file, reason: code === "ENOENT" ? "sourceOrGitUnavailable" : "sourceDiffFailed" });
    }
  }
  for (const rename of oneSided.size ? await gitSourceRenames(roots, operation) : []) {
    operation.throwIfAborted();
    if (configured.has(rename.reference) || configuredTargets.has(rename.candidate)) continue;
    const left = oneSided.get(rename.reference);
    const right = oneSided.get(rename.candidate);
    if ((!left?.reference && !right?.candidate) || left?.candidate || right?.reference) continue;
    const paths = { reference: resolve(roots.reference, rename.reference),
      candidate: resolve(roots.candidate, rename.candidate) };
    try {
      const [reference, candidate, currentOldPath, previousNewPath] = await Promise.all([
        left?.reference ?? resolveSourceFile(resolve(roots.reference), paths.reference),
        right?.candidate ?? resolveSourceFile(resolve(roots.candidate), paths.candidate),
        left ? undefined : resolveSourceFile(resolve(roots.candidate), resolve(roots.candidate, rename.reference)),
        right ? undefined : resolveSourceFile(resolve(roots.reference), resolve(roots.reference, rename.candidate)),
      ]);
      if (!reference || !candidate || currentOldPath || previousNewPath ||
          !await sourceFiles({ reference, candidate })) continue;
      const hunks = await diffLines({ reference, candidate }, operation);
      comparedFiles++;
      renames.push({ ...rename, changed: hunks.length > 0, paths });
      const locations = [...(left?.locations ?? entries.get(rename.reference) ?? []).filter(site => site.side === "reference"),
        ...(right?.locations ?? entries.get(rename.candidate) ?? []).filter(site => site.side === "candidate")];
      collect(hunks, rename.candidate, paths, locations, rename);
      oneSided.delete(rename.reference);
      oneSided.delete(rename.candidate);
    } catch {
      operation.throwIfAborted();
    }
  }
  for (const { file, paths, locations, reference, candidate } of oneSided.values()) {
    operation.throwIfAborted();
    try {
      const path = (reference ?? candidate)!;
      const info = await stat(path);
      if (!info.isFile() || info.size > sourceFileLimit) {
        issues.push({ file, reason: "unsupportedSourceFile" });
        continue;
      }
      const hunks = await wholeFileChange(path, reference ? "reference" : "candidate");
      comparedFiles++;
      collect(hunks, file, paths, locations);
    } catch (error) {
      operation.throwIfAborted();
      const code = (error as NodeJS.ErrnoException).code;
      issues.push({ file, reason: code === "ENOENT" ? "sourceOrGitUnavailable" : "sourceDiffFailed" });
    }
  }
  return {
    roots,
    tracedSites: sites.length,
    outsideRoots,
    comparedFiles,
    sharedFiles,
    omittedFiles: Math.max(0, tracedFiles - 64),
    issues,
    matches,
    ...(renames.length && { renames }),
  };
}
