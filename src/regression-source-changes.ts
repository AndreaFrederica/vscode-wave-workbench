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

function sampledCallArguments(expression: string, start: number) {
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
    } else if (token === "," && stack.length === 1) {
      args.push(expression.slice(offset, index).trim());
      offset = index + 1;
    }
  }
}

function sampledCallKey(name: string, args: string[]): string | undefined {
  const past = name === "$past";
  if (args.length > (past ? 4 : name === "$sampled" ? 1 : 2)) return;
  let [sample] = args;
  if (!booleanPredicateKey(sample, false)) return;
  // Preserve the sampled value's operator tree and width while allowing redundant outer parentheses.
  while (sample.startsWith("(")) {
    const outer = sampledCallArguments(sample, 0);
    if (outer?.end !== sample.length || outer.args.length !== 1) break;
    [sample] = outer.args;
  }
  const depth = past ? args[1] ?? "1" : undefined;
  if (depth !== undefined && !/^[1-9]\d{0,8}$/.test(depth)) return;
  const gate = past && args[2] ? booleanPredicateKey(args[2], false) : undefined;
  if (past && args[2] && !gate) return;
  const event = args[past ? 3 : 1];
  const clock = event && /^@\s*\(\s*(posedge|negedge|edge)\s+([A-Za-z_][\w$]*)\s*\)$/.exec(event);
  if (event !== undefined && !clock) return;
  const sampleTokens = sample.replace(/\s+/g, " ");
  return name + JSON.stringify([sampleTokens, depth, gate, clock ? clock.slice(1) : undefined]);
}

function booleanPredicateKey(expression: string, allowSampled = true): readonly [string[], string] | undefined {
  if (expression.length > 1024) return;
  const lexer = /\s*(\$past|\$(?:rose|fell|stable|changed|sampled)|[A-Za-z_][\w$]*(?:(?:\s*\.\s*[A-Za-z_][\w$]*)|(?:\s*\[\s*-?\s*\d+(?:\s*:\s*-?\s*\d+)?\s*\]))*|&&|\|\||[!()])/y;
  const tokens: string[] = [];
  let position = 0;
  while (lexer.lastIndex < expression.length) {
    const token = lexer.exec(expression);
    if (!token) return;
    const name = token[1];
    if (name.startsWith("$")) {
      if (!allowSampled) return;
      const call = sampledCallArguments(expression, lexer.lastIndex);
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
type SequenceSample = { delay: SequenceBounds } & (
  { predicate: NonNullable<ReturnType<typeof booleanPredicateKey>>; repeat: SequenceBounds; repeatKind: string } |
  { sequence: SequenceKey }
);

function concatenatedSequenceKey(
  expression: string, initialOffset: number, allowLeadingDelay: boolean,
): SequenceSample[] | undefined {
  const tokens = expression.split(" ");
  if (tokens.length > 256) return;
  const sequence: SequenceSample[] = [];
  let start = 0;
  let delay: SequenceBounds = [initialOffset, initialOffset];
  const readDelay = (index: number, offset: number) => {
    const remainder = tokens.slice(index).join(" ");
    const fixed = /^(0|[1-9]\d{0,8}) /.exec(remainder);
    if (fixed) {
      const cycles = Number(fixed[1]) + offset;
      return { delay: [cycles, cycles] as SequenceBounds, end: index + 1 };
    }
    const range = /^\[ (0|[1-9]\d{0,8}) : (0|[1-9]\d{0,8}|\$) \] /.exec(remainder);
    if (!range) return;
    const low = Number(range[1]);
    const high = range[2] === "$" ? "$" : Number(range[2]);
    if (high !== "$" && low > high) return;
    return { delay: [low + offset, high === "$" ? "$" : high + offset] as SequenceBounds, end: index + 5 };
  };
  if (tokens[0] === "##") {
    if (!allowLeadingDelay) return;
    const leading = readDelay(1, initialOffset);
    if (!leading) return;
    ({ delay, end: start } = leading);
  }
  for (let index = start, depth = 0; index <= tokens.length; index++) {
    const token = tokens[index];
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (index < tokens.length && (token !== "##" || depth !== 0)) continue;
    const sample = tokens.slice(start, index).join(" ");
    const repetition = / \[ (\*|=|->) ([1-9]\d{0,8})(?: : ([1-9]\d{0,8}|\$))? \]$/.exec(sample);
    const repeatKind = repetition?.[1] ?? "*";
    const minimum = repetition ? Number(repetition[2]) : 1;
    const maximum = repetition?.[3] === "$" ? "$" : Number(repetition?.[3] ?? minimum);
    if (maximum !== "$" && minimum > maximum) return;
    const predicate = booleanPredicateKey(sample.slice(0, repetition?.index ?? sample.length));
    const previous = sequence.at(-1);
    if (!predicate) {
      if (repetition || !sample.startsWith("( ") || !sample.endsWith(" )")) return;
      const nested = sampledSequenceKey(sample.slice(2, -2), 0, false);
      if (!nested) return;
      sequence.push({ delay, sequence: nested });
    } else if (previous && "predicate" in previous && repeatKind === "*" && previous.repeatKind === "*" &&
        minimum === maximum && previous.repeat[0] === previous.repeat[1] &&
        delay[0] === 1 && delay[1] === 1 &&
        JSON.stringify(previous.predicate) === JSON.stringify(predicate)) {
      const count = previous.repeat[0] + minimum;
      previous.repeat = [count, count];
    } else {
      sequence.push({ delay, repeat: [minimum, maximum], predicate, repeatKind });
    }
    if (index === tokens.length) return sequence;
    const next = readDelay(index + 1, 0);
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

function sampledSequenceKey(expression: string, initialOffset: number, allowLeadingDelay: boolean): SequenceKey | undefined {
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
  if (tokens[0] === "(" && firstClose === tokens.length - 1)
    return sampledSequenceKey(tokens.slice(1, -1).join(" "), initialOffset, allowLeadingDelay);
  if (split < 0) return concatenatedSequenceKey(expression, initialOffset, allowLeadingDelay);
  const left = sampledSequenceKey(tokens.slice(0, split).join(" "), 0, allowLeadingDelay);
  const right = sampledSequenceKey(tokens.slice(split + 1).join(" "), 0, allowLeadingDelay);
  if (!left || !right) return;
  const operands: [SequenceKey, SequenceKey] = JSON.stringify(left) <= JSON.stringify(right) ? [left, right] : [right, left];
  return { operator: tokens[split] as SequenceBranchOperator, initialOffset, operands };
}

function assertionEquivalenceKey(statement: string) {
  const match = /^(\w[\w$]* : assert property \( )(.*?)( \) (?:;|else .+|begin .+))$/.exec(statement);
  if (!match) return;
  const [, head, property, action] = match;
  const clock = /^@ \( (?:posedge|negedge|edge) [A-Za-z_][\w$]* \) /.exec(property)?.[0] ?? "";
  if (!clock && /\$(?:past|rose|fell|stable|changed|sampled)\b/.test(property)) return;
  let expression = property.slice(clock.length);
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
    return;
  }
  if (!clock) return;
  const [, antecedent, operator, consequent] = implication;
  const when = sampledSequenceKey(antecedent, 0, false);
  const then = sampledSequenceKey(consequent, operator === "|=>" ? 1 : 0, true);
  if (when && then) return JSON.stringify([head, clock, disable, { when, then }, action]);
}

function assertionFingerprint(reference: string, candidate: string) {
  if (reference === candidate) return;
  const original = assertionEquivalenceKey(reference);
  const changed = assertionEquivalenceKey(candidate);
  if (original !== undefined && original === changed) return;
  return createHash("sha256").update(JSON.stringify(
    original !== undefined && changed !== undefined ? [original, changed] : [reference, candidate],
  )).digest("hex");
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
        if (assertion?.name === label) return assertion;
        return;
      }
    };
    const [reference, candidate] = await Promise.all([read("reference"), read("candidate")]);
    if (reference && candidate)
      return { file: pair.reference.file, line: pair.reference.line,
        fingerprint: assertionFingerprint(reference.text, candidate.text) };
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
    generated: boolean; logical?: { file: string; line: number } };
  const assertions = new Map<string, Declaration[]>();
  try {
    const includes = await scanRegressionCompilation(compilation, signal,
      ({ source, sourceLines, sourceFiles, expandedLines, logicalLocations }) => {
      if (!/\bassert[ \t]+property\b/.test(source) || source.includes("\uFFFD")) return;
      const scopes = assertionScopes(source);
      if (!scopes) return;
      const lines = source.split(/\r?\n/);
      for (const { assertion, span } of assertionsInSpan(lines, { start: 1, count: lines.length })) {
        const scope = scopes(span.start, assertion.name, true);
        if (!scope) continue;
        const declarations = assertions.get(assertion.name) ?? [];
        let generated = false;
        for (let line = span.start; line < span.start + span.count && !generated; line++)
          generated = expandedLines.has(line);
        const logical = logicalLocations.get(span.start);
        declarations.push({ file: sourceWithin(root, sourceFiles[span.start]), line: sourceLines[span.start],
          invocationEnd: expandedLines.get(span.start),
          text: assertion.text, scope, generated: generated || logical !== undefined, logical });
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
    if (!entry.logical || !assertionPathInScope(parts, entry.scope.slice(1))) return false;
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
  if (!assertionPathInScope(components, scope)) return;
  const scopeKey = JSON.stringify(moved.scope);
  const sameScope = (entry: typeof moved) => JSON.stringify(entry.scope) === scopeKey;
  if (candidates.filter(sameScope).length !== 1) return;
  const references = reference?.get(label)?.filter(sameScope);
  if (references?.length !== 1) return;
  const [original] = references;
  const groupPath = normalizedAssertionGroupPath(components, scope);
  if (original.file && (original.file !== file || original.generated || moved.generated))
    return { file: original.file, line: original.line, fingerprint: assertionFingerprint(original.text, moved.text), groupPath };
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
  const scopeCounts = new Map<string, number>();
  const blocks: (Scope | undefined)[] = [];
  let module: Scope | undefined;
  let generate = false;
  let procedure = false;
  let subprogram = false;
  const addScope = (path: string[]) => {
    const key = JSON.stringify(path);
    scopeCounts.set(key, (scopeCounts.get(key) ?? 0) + 1);
    return { path, labels: new Map<string, number>(), declarations: new Map<string, number>() };
  };
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:module|macromodule)\b/.test(line)) {
      const name = /^\s*(?:module|macromodule)\s+(?:(?:automatic|static)\s+)?([a-zA-Z_][\w$]*)/.exec(line)?.[1];
      if (!name || module) return;
      module = addScope([name]);
    } else if (/^\s*endmodule\b/.test(line)) {
      if (!module || generate || blocks.length) return;
      module = undefined;
    }
    if (/^\s*(?:initial|final|always(?:_comb|_ff|_latch)?)\b/.test(line))
      procedure = true;
    if (/^\s*(?:function|task)\b/.test(line)) subprogram = true;
    if (/^\s*(?:endfunction|endtask)\b/.test(line)) subprogram = false;
    let scope = blocks.length ? blocks.at(-1) : module;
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
        blocks.push(scope);
        procedure = false;
      } else if (module && (keyword === "end" || forkEnd.test(keyword))) {
        if (!blocks.length) return;
        blocks.pop();
        scope = blocks.length ? blocks.at(-1) : module;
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
  if (module || generate) return;
  return (line: number, name: string, requireDeclaration = false) => {
    const scope = lines[line];
    if (scope && (!requireDeclaration || scope.declarations.get(name) === line) &&
      scope.labels.get(name) === 1 && scope.path.every((_, index) =>
      scopeCounts.get(JSON.stringify(scope.path.slice(0, index + 1))) === 1))
      return scope.path;
  };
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
            declarationMappings.push({ name: assertion.name, referenceStart: original.span.start,
              candidate: span, fingerprint: assertionFingerprint(original.assertion.text, assertion.text),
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
