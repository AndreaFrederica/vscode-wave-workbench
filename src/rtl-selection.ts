// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Backend } from "./backend";
import type { Signal } from "./shared/protocol";
import * as W from "./shared/signals";

export function packedExecutionIndexOperand(selector: string) {
  return /^([A-Za-z_][\w$]*)(?:\[-?\d{1,10}(?::-?\d{1,10})?\])?$/.exec(selector)?.[1];
}
const KEYWORDS = new Set(
  "accept_on alias always always_comb always_ff always_latch and assert assign assume automatic before begin bind bins binsof bit break buf byte case casex casez cell chandle checker class clocking const constraint context continue cover covergroup coverpoint cross deassign default defparam disable dist do edge else end endcase endchecker endclass endclocking endfunction endgenerate endgroup endinterface endmodule endpackage endprimitive endprogram endproperty endsequence endspecify endtable endtask enum event eventually expect export extends extern final first_match for force foreach forever fork forkjoin function generate genvar global highz0 highz1 if iff ifnone ignore_bins illegal_bins implements implies import incdir include initial inout input inside int integer interconnect interface intersect join join_any join_none large let liblist library local localparam logic longint macromodule matches medium modport module nand negedge nettype new nexttime nmos nor not notif0 notif1 null or output package packed parameter pmos posedge primitive priority program property protected pull0 pull1 pulldown pullup pure rand randc randcase randsequence rcmos real realtime ref reg reject_on release repeat restrict return rnmos rpmos rtran rtranif0 rtranif1 s_always s_eventually s_nexttime s_until s_until_with scalared sequence shortint shortreal showcancelled signed small solve specify specparam static string strong strong0 strong1 struct super supply0 supply1 sync_accept_on sync_reject_on table tagged task this throughout time timeprecision timeunit tran tranif0 tranif1 tri tri0 tri1 triand trior trireg type typedef union unique unique0 unsigned until until_with untyped use uwire var vectored virtual void wait wait_order wand weak weak0 weak1 while wildcard wire with within wor xnor xor".split(
    /\s+/,
  ),
);
function codeOnly(text: string) {
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|\b\d[\d_]*(?:\.[\d_]+(?:[eE][+-]?[\d_]+)?|[eE][+-]?[\d_]+)\b|(?:\d[\d_]*)?'[sS]?[bBoOdDhH][0-9a-fA-F_xXzZ?]+|'[01xXzZ]/g,
    (s) => " ".repeat(s.length),
  );
}

export function synchronousCallEnd(
  lexical: string,
  start: number,
  call: number,
  callee: string,
  assignment: boolean,
) {
  if (!/^[A-Za-z_][\w$]*$/.test(callee) ||
      !lexical.startsWith(callee, call) ||
      (assignment
        ? !/^[A-Za-z_][\w$]*\s*(?:=|<=)\s*$/.test(lexical.slice(start, call))
        : start !== call))
    return undefined;
  // AST validation has already limited arguments to local variables and literals.
  const suffix = /^\s*\([\w$,\s]*\)\s*;/.exec(lexical.slice(call + callee.length));
  return suffix && call + callee.length + suffix[0].length;
}

export function simpleAssignmentMacro(
  lines: readonly string[],
  line: number,
  column: number,
) {
  const identifier = "[A-Za-z_$][\\w$]*";
  const code = lines
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) =>
      comment.replace(/[^\r\n]/g, " "),
    )
    .split("\n");
  const start = (code[line - 1] ?? "").slice(column - 1);
  const invocation = new RegExp(
    "^`(" +
      identifier +
      ")\\([ \\t]*(" +
      identifier +
      "(?:[ \\t]*,[ \\t]*" +
      identifier +
      ")*)[ \\t]*\\)",
  ).exec(start);
  if (!invocation) return;
  const [, name, argumentsText] = invocation;
  const candidates = code.slice(0, line - 1);
  if (
    candidates.some((text) =>
      /^\s*`(?:ifn?def|elsif|include|undef|undefineall)\b/.test(text),
    )
  )
    return;
  const escapedName = name.replace(/[$]/g, "\\$");
  const definition = new RegExp(
    "^([ \\t]*)`define[ \\t]+" +
      escapedName +
      "\\((" +
      identifier +
      "(?:[ \\t]*,[ \\t]*" +
      identifier +
      ")*)\\)[ \\t]+(" +
      identifier +
      ")[ \\t]*(<=|=)[ \\t]*(" +
      identifier +
      ")[ \\t]*;[ \\t]*(?://.*)?$",
  );
  const matches = candidates.flatMap((text, index) => {
    const match = definition.exec(text);
    return match ? [{ line: index + 1, match }] : [];
  });
  const defineName = new RegExp(
    "^[ \\t]*`define[ \\t]+" + escapedName + "(?=[ \\t(]|$)",
  );
  const definitions = candidates.filter((text) => defineName.test(text));
  if (matches.length !== 1 || definitions.length !== 1) return;
  const [{ line: definitionLine, match }] = matches;
  const [, indent, formals, lhs, operator, rhs] = match;
  const parameters = formals.split(",").map((value) => value.trim());
  const arguments_ = argumentsText.split(",").map((value) => value.trim());
  if (
    parameters.length !== arguments_.length ||
    new Set(parameters).size !== parameters.length
  )
    return;
  const values = new Map(
    parameters.map((name, index) => [name, arguments_[index]]),
  );
  return {
    name,
    lhs: values.get(lhs) ?? lhs,
    operator,
    rhs: values.get(rhs) ?? rhs,
    length: invocation[0].length,
    definition: { line: definitionLine, column: indent.length + 1 },
  };
}

// Keep source order even for repeated names and nested concatenations. The
// semantic index supplies widths and RHS offsets for the selected members.
export function fixedPackedWriteMembers(lhs: string) {
  const input = codeOnly(lhs).replace(/\s+/g, "");
  if (!input.startsWith("{") || !input.endsWith("}")) return;
  const members: { name: string; range?: [number, number] }[] = [];
  const identifier = /([A-Za-z_][\w$]*)(?:\[(-?\d+)(?::(-?\d+))?\])?/y;
  let depth = 0;
  let expectMember = true;
  for (let offset = 0; offset < input.length; offset++) {
    const token = input[offset];
    if (token === "{" && expectMember) {
      if (++depth > 32) return;
    } else if (token === "}" && !expectMember) {
      if (--depth === 0 && offset !== input.length - 1) return;
    } else if (token === "," && !expectMember) {
      expectMember = true;
    } else if (expectMember) {
      identifier.lastIndex = offset;
      const match = identifier.exec(input);
      if (!match || KEYWORDS.has(match[1]) || members.length >= 64) return;
      const [, name, left, right] = match;
      const range: [number, number] | undefined = left === undefined
        ? undefined : [Number(left), Number(right ?? left)];
      if (range?.some(index => !Number.isSafeInteger(index))) return;
      for (const previous of members) {
        if (name !== previous.name) continue;
        if (!range || !previous.range ||
            (Math.min(...range) <= Math.max(...previous.range) &&
             Math.min(...previous.range) <= Math.max(...range))) return;
      }
      members.push(range ? { name, range } : { name });
      offset = identifier.lastIndex - 1;
      expectMember = false;
    } else return;
  }
  return depth === 0 && !expectMember ? members : undefined;
}

export function vscOperandExpression(text: string, packedIndex = false): { code: string; names: string[] } | undefined {
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) =>
    comment.replace(/[^\r\n]/g, " "),
  );
  const fixedSelection =
    /^\s*([A-Za-z_][\w$]{0,63})\s*\[\s*-?\d+\s*(?::\s*-?\d+\s*)?\]\s*$/.exec(
      code,
    );
  if (fixedSelection && !KEYWORDS.has(fixedSelection[1]))
    return { code, names: [fixedSelection[1]] };
  const packedSelection =
    /^\s*([A-Za-z_][\w$]{0,63})((?:\s*\[[^\[\]]+\]){2,8})\s*$/.exec(code);
  if (packedSelection) {
    const indices = [...packedSelection[2].matchAll(/\[([^\[\]]+)\]/g)].map(([, selector]) => selector);
    const base = packedSelection[1];
    if (KEYWORDS.has(base)) return;
    const names = new Set([base]);
    for (const [index, selector] of indices.entries()) {
      const part = /^(.+?)[+-]:\s*(.+)$/s.exec(selector);
      if (part && index !== indices.length - 1) return;
      const operands = vscOperandExpression(part ? part[1] : selector, true);
      if (!operands || part && vscOperandExpression(part[2], true)?.names.length !== 0) return;
      for (const name of operands.names) names.add(name);
      if (names.size > 8) return;
    }
    return { code, names: [...names] };
  }
  const tokens = code.match(
    /(?:\d[\d_]*)?'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]+|\d[\d_]*|<<<|>>>|<<|>>|&&|\|\||\+\+|--|~[&|^]|\^~|[A-Za-z_][\w$]*|[^\s]/g,
  );
  if (!tokens) return;
  const names = new Set<string>();
  const conditionalDepths: number[] = [];
  let expectOperand = true;
  let depth = 0;
  for (const token of tokens) {
    if (expectOperand) {
      if (token === "(") {
        depth++;
      } else if (packedIndex && /^(?:\d[\d_]*|(?:\d[\d_]*)?'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]+)$/.test(token)) {
        expectOperand = false;
      } else if (!/^(?:~[&|^]?|\^~|[&|^])$/.test(token) && !(packedIndex && /^[!+-]$/.test(token))) {
        if (
          !/^[A-Za-z_][\w$]{0,63}$/.test(token) ||
          KEYWORDS.has(token) ||
          (!names.has(token) && names.size === 8)
        )
          return;
        names.add(token);
        expectOperand = false;
      }
    } else if (token === ")" && depth && conditionalDepths.at(-1) !== depth) {
      depth--;
    } else if (token === "?") {
      conditionalDepths.push(depth);
      expectOperand = true;
    } else if (token === ":" && conditionalDepths.at(-1) === depth) {
      conditionalDepths.pop();
      expectOperand = true;
    } else if (/^(?:[&|^]|~\^|\^~|<<<|>>>|<<|>>)$/.test(token)) {
      expectOperand = true;
    } else {
      return;
    }
  }
  if (!depth && !conditionalDepths.length && !expectOperand)
    return { code, names: [...names] };
}

export function vcsGuardEntry(
  code: string,
  first: number,
  last: number,
  assignment: number,
  takenWhenTrue = true,
) {
  // The probe runs inside the chosen branch, after the original condition evaluates.
  if (
    first < 0 ||
    last <= first ||
    assignment <= last ||
    !/\bif\s*\(\s*$/.test(code.slice(Math.max(0, first - 256), first)) ||
    /[\x60#]/.test(code.slice(first, last))
  )
    return;
  const close = /^\s*\)\s*/.exec(code.slice(last, assignment));
  if (!close) return;
  let branch = last + close[0].length;
  const beginPattern = /^begin\b(?:\s*:\s*[A-Za-z_][\w$]*)?/;
  if (!takenWhenTrue) {
    const beforeElse = code.slice(branch, assignment);
    const block = beginPattern.exec(beforeElse);
    let ending: number | undefined;
    if (block) {
      let depth = 1;
      for (const token of beforeElse
        .slice(block[0].length)
        .matchAll(/\b(begin|end)\b/g)) {
        depth += token[1] === "begin" ? 1 : -1;
        if (depth === 0) {
          ending = block[0].length + token.index + token[0].length;
          break;
        }
      }
    } else {
      // A bare true assignment has no nested conditional that can own the else.
      const simple =
        /^[A-Za-z_][\w$]*(?:\s*\[[^;\]]+\])*\s*(?:<=|=(?!=))[^;]*;/.exec(
          beforeElse,
        );
      ending = simple?.[0].length;
    }
    if (ending === undefined) return;
    const next = /^(?:\s*:\s*[A-Za-z_][\w$]*)?\s*else\b\s*/.exec(
      beforeElse.slice(ending),
    );
    if (!next) return;
    branch += ending + next[0].length;
  }
  if (branch === assignment) return { at: assignment, bare: true };
  const begin = beginPattern.exec(code.slice(branch, assignment));
  if (!begin) return;
  const entry = branch + begin[0].length;
  if (insideBlock(code.slice(entry, assignment))) return { at: entry, bare: false };
}

function insideBlock(beforeAssignment: string) {
  let depth = 1;
  for (const token of beforeAssignment.matchAll(/\b(begin|end)\b/g)) {
    depth += token[1] === "begin" ? 1 : -1;
    if (!depth) return false;
  }
  return true;
}

const caseHeader = /^\s*(?:(?:unique0?|priority)\s+)?case[xz]?\s*\(/;

const processBlock = /^begin\b(?:\s*:\s*[A-Za-z_][\w$]*\b)?\s+/;
const processDeclaration = /^(?:(?:automatic|static|const|var)\s+)*(?:bit|logic|reg|byte|shortint|int|longint|integer|time)\b[^;]*;\s*/;
const processStatement = /^(?:(?:if|wait)\s*\(|(?:(?:unique0?|priority)\s+)?case[xz]?\s*\(|[A-Za-z_][\w$]*(?:\s*\[[^;]+?\])*\s*(?:<=|=(?!=)))/;

export function vcsProcessBlockEntry(code: string) {
  const block = processBlock.exec(code);
  if (!block) return;
  let first = block[0].length;
  for (let declaration = processDeclaration.exec(code.slice(first)); declaration;
      declaration = processDeclaration.exec(code.slice(first)))
    first += declaration[0].length;
  return first;
}

export function vcsProcessEntry(code: string, qualifiedEvent = false) {
  const header = /^(?:always|always_ff)\s*@\s*\(/.exec(code);
  if (!header) return;
  let depth = 1;
  let afterEvent = header[0].length;
  for (; afterEvent < code.length && depth; afterEvent++) {
    if (code[afterEvent] === "(") depth++;
    if (code[afterEvent] === ")") depth--;
  }
  const event = code.slice(header[0].length, afterEvent - 1).replace(/[()]/g, " ");
  if (depth || (qualifiedEvent
    ? !/^\s*(?:posedge|negedge|edge)\s+[A-Za-z_][\w$]*\b[^;@`]*\biff\b/.test(event)
    : !/^\s*(?:(?:posedge|negedge|edge)\s+[A-Za-z_][\w$]*\s*(?:or\b|,)\s*)*(?:posedge|negedge|edge)\s+[A-Za-z_][\w$]*\s*$/.test(event)))
    return;
  const begin = afterEvent + /^\s*/.exec(code.slice(afterEvent))![0].length;
  const body = code.slice(begin);
  if (/\b(?:fork|join_none|join_any)\b|`/.test(body)) return;
  const block = vcsProcessBlockEntry(body);
  const first = begin + (block ?? 0);
  if (!processStatement.test(code.slice(first))) return;
  if (block !== undefined) return { begin, first };
  if (/(?:;|\bend)\s*$/.test(body)) return { begin, first, wrapEnd: code.trimEnd().length };
}

export function vcsCaseCaptureSite(
  code: string, selector: number, scope: number, end: number, assignment: number,
  predicates: { from: number; to: number }[] = [],
) {
  if (scope < 0 || selector <= scope || assignment <= selector || assignment >= end) return;
  const begin = /^begin\b(?:\s*:\s*[A-Za-z_][\w$]*)?/.exec(code.slice(scope, selector));
  if (!begin) return;
  const declarations = scope + begin[0].length;
  const header = /\b(?:(?:unique0?|priority)\s+)?case[xz]?\s*\(\s*$/.exec(
    code.slice(declarations, selector),
  );
  if (!header) return;
  const caseStart = declarations + header.index;
  let previous = declarations;
  let statement = caseStart;
  for (const [index, { from, to }] of predicates.entries()) {
    if (from <= previous || to <= from || to >= caseStart || !/^\s*\)/.test(code.slice(to, caseStart))) return;
    const conditional = /\b(?:(?:unique0?|priority)\s+)?if\s*\(\s*$/.exec(code.slice(previous, from));
    if (!conditional) return;
    if (index === 0) statement = previous + conditional.index;
    previous = to;
  }
  return { declarations, statement };
}

function caseDepth(code: string) {
  if (!caseHeader.test(code)) return;
  let depth = 0;
  for (const match of code.matchAll(/\b(case[xz]?|endcase)\b/g)) {
    if (match[1] !== "endcase") depth++;
    else if (--depth === 0 && code.slice(match.index + match[0].length).trim()) return;
  }
  return depth;
}

export function vcsCaseEntry(
  code: string,
  first: number,
  last: number,
  body: number,
  end: number,
  assignment: number,
  source = code,
  wrapBlock = false,
  moduleRead = false,
) {
  if (
    first < 0 ||
    last <= first ||
    body <= last ||
    assignment < body ||
    assignment >= end ||
    !/\bcase[xz]?\s*\(\s*$/.test(code.slice(Math.max(0, first - 256), first)) ||
    !/^\s*\)/.test(code.slice(last, body))
  )
    return;
  if (wrapBlock) {
    const block = code.slice(body, end);
    if (!/^begin\b(?!\s*:)/.test(block) || !/\bend\s*$/.test(block)) return;
    // Keep declarations and their original block together. A shadowed
    // selector must be read before entering the block's scope.
    let depth = 0;
    for (const match of block.matchAll(/\b(begin|end)\b/g)) {
      if (match[1] === "begin") depth++;
      else if (--depth === 0) {
        if (!block.slice(match.index + match[0].length).trim() && assignment < body + match.index)
          return { at: body, bare: false, wrapEnd: end };
        return;
      }
    }
    return;
  }
  if (assignment === body) return { at: assignment, bare: true };

  const begin = /^begin\b(?:\s*:\s*[A-Za-z_][\w$]*)?/.exec(
    code.slice(body, assignment),
  );
  if (moduleRead) {
    if (!begin?.[0].includes(":")) return;
    const at = body + begin[0].length;
    let depth = 1;
    for (const match of code.slice(at, end).matchAll(/\b(begin|end)\b/g)) {
      if (match[1] === "begin") depth++;
      else if (--depth === 0) {
        const closing = code.slice(at + match.index + match[0].length, end);
        if (assignment < at + match.index && /^\s*(?::\s*[A-Za-z_][\w$]*)?\s*$/.test(closing))
          return { at, bare: false };
        return;
      }
    }
    return;
  }
  if (!begin) {
    const depth = caseDepth(code.slice(body, assignment));
    if (depth && caseDepth(code.slice(body, end)) === 0)
      return { at: body, bare: false, wrapEnd: end };
    return;
  }
  const at = body + begin[0].length;
  // Use the simulator timestamp saved at entry for standalone decimal
  // delays. codeOnly can mask numeric literals in the examined source.
  const prior = code.slice(at, assignment);
  const writes =
    /\s*(?:#\s*(?:\d[\d_]*(?:\.[\d_]+)?)?\s*|[A-Za-z_][\w$]*\s*(?:<=|=(?!=))[^;#@()`]*);/gy;
  let consumed = 0;
  while (writes.exec(prior)) consumed = writes.lastIndex;
  const remaining = prior.slice(consumed);
  const wait = /^\s*wait\s*\(([\s\S]*)\)\s*$/.exec(remaining);
  if (
    !remaining.trim() ||
    // Capture before the arm's first conditional, outside any nested
    // declarations that could shadow the selector.
    (/^\s*if\s*\(/.test(remaining) && insideBlock(remaining)) ||
    (caseDepth(remaining) ?? 0) > 0 ||
    (wait &&
      vcsWaitOperands(
        source.slice(
          at + consumed + remaining.indexOf("(") + 1,
          at + consumed + remaining.lastIndexOf(")"),
        ),
      ))
  )
    return { at, bare: false };
}

const waitInteger =
  /(?:[0-9][\d_]*)?'(?:s?[bBoOdDhH]\s*[0-9a-fA-F_xXzZ?]+)|'[01xXzZ]|[0-9][\d_]*/i;
const waitToken = new RegExp(
  waitInteger.source +
    String.raw`|===|!==|==|!=|<=|>=|&&|\|\||[A-Za-z_][\w$]*|\S`,
  "gi",
);

const caseSelectorToken = new RegExp("<<<|>>>|<<|>>|" + waitToken.source, "gi");

export function vcsCaseSelectorOperands(source: string) {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  const tokens = code.match(caseSelectorToken);
  if (!tokens || code.length > 4096) return;
  const names = new Set<string>();
  const closing: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === "(" || token === "{" || token === "[") {
      if (token === "(" && /^[A-Za-z_][\w$]*$/.test(tokens[index - 1] ?? ""))
        return; // A selector containing a call has no entry snapshot.
      closing.push(token === "(" ? ")" : token === "{" ? "}" : "]");
    } else if (token === ")" || token === "}" || token === "]") {
      if (closing.pop() !== token) return;
    } else if (/^[A-Za-z_][\w$]{0,63}$/.test(token) && !KEYWORDS.has(token)) {
      names.add(token);
      if (names.size > 8) return;
    } else if (
      !(/^[\d']/.test(token) && token.match(waitInteger)?.[0] === token) &&
      !/^(?:<<<|>>>|<<|>>|===?|!==?|<=?|>=?|&&|\|\||[~!&|^?:,+*/%\-])$/.test(token)
    ) return;
  }
  if (names.size && !closing.length) return [...names];
}

export function vcsWaitOperands(source: string) {
  if (source.length > 4096) return;
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  const tokens = code.match(waitToken);
  if (!tokens) return;
  const names = new Set<string>();
  let depth = 0;
  let expectOperand = true;
  for (const token of tokens) {
    if (expectOperand) {
      if (token === "(") depth++;
      else if (token !== "!" && token !== "~") {
        if (/^[\d']/.test(token) && token.match(waitInteger)?.[0] === token) {
          expectOperand = false;
          continue;
        }
        if (!/^[A-Za-z_][\w$]{0,63}$/.test(token) || KEYWORDS.has(token))
          return;
        names.add(token);
        if (names.size > 8) return;
        expectOperand = false;
      }
    } else if (token === ")" && depth) depth--;
    else if (/^(?:&&|\|\||[&|^]|===?|!==?|[<>]=?)$/.test(token))
      expectOperand = true;
    else return;
  }
  if (names.size && !depth && !expectOperand)
    return { names: [...names], compound: tokens.length > 1 };
}

export function vcsWaitEntry(
  code: string,
  first: number,
  last: number,
  assignment: number,
) {
  if (
    first >= 0 &&
    last > first &&
    assignment > last &&
    /\bwait\s*\(\s*$/.test(code.slice(Math.max(0, first - 256), first)) &&
    /^\s*\)\s*$/.test(code.slice(last, assignment))
  )
    return { at: assignment, bare: true };
}

export function vcsStandaloneWait(
  code: string,
  first: number,
  last: number,
  assignment: number,
) {
  if (first < 0 || last <= first || assignment <= last) return;
  const prefixStart = Math.max(0, first - 256);
  const header = /\bwait\s*\(\s*$/.exec(code.slice(prefixStart, first));
  const tail = code.slice(last, assignment);
  const end = /^\s*\)\s*;/.exec(tail);
  if (
    header &&
    end &&
    /^(?:\s*#\s*(?:\d[\d_]*(?:\.[\d_]+)?)?\s*;)*\s*$/.test(
      tail.slice(end[0].length),
    )
  )
    return {
      start: prefixStart + header.index,
      semicolon: last + end[0].length - 1,
    };
}

function identifiers(text: string) {
  if (text.length > 2 * 1024 * 1024) throw Error("选区超过 2 MiB，请分批添加");
  const clean = codeOnly(text);
  const id = "(?:\\\\[^\\s]+|[A-Za-z_$][\\w$]*)",
    index = "(?:\\s*\\[\\s*-?\\d+\\s*(?::\\s*-?\\d+\\s*)?\\])*";
  const pattern = new RegExp(
      id + index + "(?:\\s*\\.\\s*" + id + index + ")*",
      "g",
    ),
    out = [],
    seen = new Set();
  for (const m of clean.matchAll(pattern)) {
    let name = m[0].replace(/\s+/g, "").replace(/^\\/, "");
    const before = clean.slice(0, m.index).trimEnd().at(-1),
      after = clean.slice(m.index + m[0].length).trimStart();
    if (
      name.startsWith("$") ||
      KEYWORDS.has(name.replace(/\[.*$/, "")) ||
      before === "`" ||
      after.startsWith("(")
    )
      continue;
    // A packed part select currently adds the whole source Bus. Preserve unpacked indices.
    name = name.replace(/\[-?\d+:-?\d+\]$/, "");
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
    if (out.length > 10000) throw Error("选区标识符超过 10000 个，请分批添加");
  }
  return out;
}

function portConnection(
  text: string,
  code: string,
  start: number,
  end: number,
) {
  const statementStart = code.lastIndexOf(";", start - 1) + 1;
  const prefix = code.slice(statementStart, start);
  const portAtCursor = /\.\s*$/.test(prefix) && /^\s*\(/.test(code.slice(end));
  const openings: number[] = [];
  for (const match of prefix.matchAll(/[()]/g)) {
    if (match[0] === "(") openings.push(statementStart + match.index);
    else openings.pop();
  }

  const argument = portAtCursor ? code.indexOf("(", end) : openings.pop();
  const list = openings.pop();
  if (argument === undefined || list === undefined) return;
  const instance = /([a-zA-Z_$][\w$]*)\s*$/.exec(
    code.slice(statementStart, list),
  );
  if (!instance) return;
  const port = /(?:^\s*|,\s*)\.\s*([a-zA-Z_$][\w$]*)\s*$/.exec(
    code.slice(list + 1, argument),
  );
  if (!port) return;

  // Only a complete direct signal connection can stand in for the other endpoint.
  const direct = /^\s*([a-zA-Z_$][\w$]*(?:\s*\[\s*-?\d+\s*\])*)\s*\)/.exec(
    text.slice(argument + 1),
  );
  if (!portAtCursor && (!direct || end > argument + direct[0].length)) return;
  return {
    instance: instance[1],
    instanceOffset: statementStart + instance.index,
    port: port[1],
    actual: direct?.[1].replace(/\s/g, ""),
    portAtCursor,
  };
}
async function resolveSelection(backend: Backend, names: string[], scope = "") {
  const lookups = new Set(names);
  for (const name of names) {
    const bit = /^(.*)\[-?\d+\]$/.exec(name);
    if (bit) lookups.add(bit[1]);
  }
  const result = await backend.request("matchNames", {
    names: [...lookups],
    query: scope,
  });
  const signals = [],
    missing = [],
    ambiguous = [],
    unsupported: string[] = [],
    seen = new Set<string>();
  for (const name of names) {
    let matches = result.matches[name] || [];
    if (!matches.length) {
      const bit = /^(.*)\[(-?\d+)\]$/.exec(name);
      if (bit) {
        matches = (result.matches[bit[1]] || []).flatMap((s) => {
          const range = /\[\s*(-?\d+)\s*:\s*(-?\d+)\s*\]$/.exec(s.name),
            right = range ? Number(range[2]) : 0;
          const offset =
            (Number(bit[2]) - right) *
            (range && Number(range[1]) < right ? -1 : 1);
          return offset >= 0 && offset < s.width
            ? [{ ...s, width: 1, sourceWidth: s.width, bitOffset: offset }]
            : [];
        });
      }
    }
    matches = [...new Map(matches.map((s) => [W.key(s), s])).values()];
    matches = matches.filter((s) => {
      if (!s.supported) {
        unsupported.push(name);
        return false;
      }
      return true;
    });
    if (!matches.length) {
      missing.push(name);
      continue;
    }
    if (matches.length > 1) {
      ambiguous.push({ name, matches });
      continue;
    }
    const s = matches[0];
    if (!seen.has(W.key(s))) {
      seen.add(W.key(s));
      signals.push(s);
    }
  }
  return {
    signals,
    missing,
    ambiguous,
    unsupported,
    truncated: result.truncated,
  };
}
export { identifiers, resolveSelection, codeOnly, portConnection };
