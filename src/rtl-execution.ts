// SPDX-License-Identifier: MPL-2.0

import { createHash, type Hash } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFsdbRecordingIdentity, inspectFsdbRecording } from "./fsdb-recording";
import { traceCallbackOrdinal, type VideTrace } from "./rtl-trace";
import type { IndexedPartSelect } from "./shared/protocol";
import { maxVcsWatches } from "./shared/live-wave";
import {
  stableOperand,
  temporalTransitionKey,
  type buildTemporalTrace,
  type ObservedTraceWord,
  type RecordedCursorWrite,
  type RecordedModportComponent,
  type RecordedWriter,
  type RecordedWordAttribution,
  type RecordedWordWriter,
} from "./rtl-trace-candidates";
import type { readTraceObservations } from "./rtl-trace-observations";
import {
  caseEntryOperandIds,
  evaluateTraceValue,
  normalizeBits,
  resolvePackedPartSelection,
  sliceTraceBits,
  traceInteger,
  type TraceOperand,
} from "./rtl-trace-values";
import { createMermaidFlowchart } from "./trace-mermaid";
import {
  codeOnly,
  fixedPackedWriteMembers,
  packedExecutionIndexOperand,
  vcsCaseEntry,
  vcsCaseCaptureSite,
  vcsCaseSelectorOperands,
  vcsProcessEntry,
  vcsStandaloneWait,
  vcsWaitEntry,
  vcsWaitOperands,
  vcsGuardEntry,
  vscOperandExpression,
} from "./rtl-selection";
import { readReplayCache, writeReplayCache } from "./rtl-execution-cache";
import { executionSignalKey, ProbePrefix, probeReplayWindow } from "./rtl-execution-probes";
import {
  packedCoordinateRange,
  packedCoordinateSelectionWidth,
  packedCoordinatesAtOffset,
} from "./wave-compare-project";

const tickPattern = /^(?:0|[1-9]\d{0,19})$/;
const hashPattern = /^[a-f0-9]{64}$/;

function indexedTargetWidth(assignment: VideTrace["assignments"][number]) {
  const index = assignment.targetIndex;
  if (index?.op === "packedIndexedSelect" && index.args[2])
    return packedCoordinateSelectionWidth(index.args[2], index.args[1].length);
  if (index?.op === "packedPartSelect" && index.args[2])
    return index.args[4].width * packedCoordinateSelectionWidth(index.args[2], index.args[1].length + 1);
  return assignment.targetIndexedPart?.width ?? 1;
}

function modportProcessId(
  owner: string,
  sourceHash: string,
  position: { line: number; character: number },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        owner,
        sourceHash,
        position.line + 1,
        position.character + 1,
      ]),
    )
    .digest("hex");
}

export async function vcsExecutionStatements(
  trace: VideTrace,
  instance: string,
  signal: string,
  dirtyFiles: ReadonlySet<string>,
  captureOperands = false,
  captureGuards = false,
  captureGuardEntry = false,
  captureProcessEntries = false,
) {
  const target = /^([A-Za-z_$][\w$]*)(?:\[(-?(?:0|[1-9]\d*))\])?$/.exec(signal);
  if (!target)
    throw Error("Choose a direct VCS signal or a concrete array word.");
  const [, name, word] = target;
  if (
    word !== undefined &&
    (!validExecutionRange([Number(word), Number(word)]) ||
      String(Number(word)) !== word ||
      trace.signals.find(({ id }) => id === trace.root)?.selectedElement !==
        Number(word))
  )
    throw Error(
      "The VCS design does not bind this signal to the selected array word.",
    );
  const digest = (value: string | Buffer) =>
    createHash("sha256").update(value).digest("hex");
  const sources = new Map<
    string,
    Promise<{ hash: string; code: string; text: string; starts: number[] }>
  >();
  const signals = new Map(trace.signals.map((entry) => [entry.id, entry]));
  const statements = [];
  const modportSiteCounts = new Map<string, number>();
  for (const assignment of trace.assignments) {
    const { instance: owner, kind, location, process, targets } = assignment;
    const arrayIndex = assignment.targetElementIndex;
    const part =
      assignment.hierarchicalTargets?.length === 1
        ? assignment.hierarchicalTargets[0]
        : undefined;
    const value = assignment.value;
    const modport =
      word === undefined &&
      owner &&
      kind === "blocking" &&
      part?.signal === trace.root &&
      part.interfaceComponent &&
      part.interfacePath &&
      /^[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*$/.test(part.interfacePath) &&
      value?.op === "slice" &&
      value.args[0].op === "cast" &&
      !assignment.hasUnresolvedOperands
        ? {
            owner,
            lhs: part.interfacePath,
            component: part.interfaceComponent[0],
            width: value.args[0].args[0],
            rhsRange: [value.args[1], value.args[2]] as [number, number],
          }
        : undefined;
    if (
      (!modport && owner !== instance) ||
      !targets.includes(trace.root) ||
      !process ||
      process.uri !== location.uri ||
      !location.uri.startsWith("file:") ||
      (kind !== "blocking" && kind !== "nonblocking") ||
      (word !== undefined &&
        (kind !== "nonblocking" || !arrayIndex || assignment.targetIndex))
    )
      continue;
    const file = fileURLToPath(location.uri);
    if (dirtyFiles.has(file))
      throw Error("Save the RTL source before generating its execution map.");
    let sourceFile = sources.get(file);
    if (!sourceFile) {
      sourceFile = readFile(file).then((bytes) => {
        const text = bytes.toString("utf8");
        return {
          hash: digest(bytes),
          code: codeOnly(text),
          text,
          starts: [
            0,
            ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1),
          ],
        };
      });
      sources.set(file, sourceFile);
    }
    const { hash, code, text, starts } = await sourceFile;
    const { line, character } = location.range.start;
    const start = starts[line] + character;
    const macro = assignment.macroOperator;
    const rewrite = macro?.rewrite;
    if (modport) {
      const left =
        /^([A-Za-z_][\w$]*)\s*\.\s*([A-Za-z_][\w$]*)\s*(?==(?!=))/.exec(
          code.slice(start),
        );
      if (!left || left[1] + "." + left[2] !== modport.lhs) continue;
      const offset = start + left[0].length;
      const end = code.indexOf(";", offset + 1);
      if (
        end < 0 ||
        !/^\s*[A-Za-z_][\w$]*\s*$/.test(code.slice(offset + 1, end))
      )
        continue;
      const operatorLine =
        line + (code.slice(start, offset).match(/\n/g)?.length ?? 0);
      const source = {
        file,
        line: line + 1,
        column: character + 1,
        sha256: hash,
      };
      const operator = {
        file,
        line: operatorLine + 1,
        column: offset - starts[operatorLine] + 1,
      };
      const position = process.range.start;
      const statementId = digest(
        JSON.stringify([
          instance,
          signal,
          kind,
          hash,
          source.line,
          source.column,
          modport.component,
        ]),
      );
      modportSiteCounts.set(
        statementId,
        (modportSiteCounts.get(statementId) ?? 0) + 1,
      );
      statements.push({
        kind,
        source,
        operator,
        modport,
        targetRange: assignment.targetRange,
        processId: modportProcessId(modport.owner, hash, position),
        statementId,
      });
      continue;
    }
    const token = kind === "blocking" ? "=" : "<=";
    const assignmentText = rewrite ? rewrite.lhs + " " + token : code.slice(start);
    if (assignmentText.startsWith("{") && word === undefined && !macro &&
        targets.length === 1 && !assignment.hasUnresolvedOperands) {
      const slice = value?.op === "cast" && value.args[2] ? value.args[3] : value;
      if (slice?.op !== "slice" || slice.args[0].op !== "cast") continue;
      const [packed, left, right] = slice.args;
      const width = packed.args[0];
      if (!width || width > 4096 || left >= width || left < right || right < 0) continue;
      const offset = code.indexOf(token, start);
      const end = code.indexOf(";", start);
      if (offset < start || offset >= end || code[offset + token.length] === "=") continue;
      const members = fixedPackedWriteMembers(text.slice(start, offset));
      const range = assignment.targetRange;
      const component = members?.findIndex((part) => part.name === name &&
        part.range?.[0] === range?.[0] && part.range?.[1] === range?.[1]);
      if (component === undefined || component < 0) continue;
      const expression = vscOperandExpression(text.slice(offset + token.length, end));
      if (!expression) continue;
      const inputs = new Set(assignment.inputs.flatMap(input => {
        const operand = signals.get(input.signal);
        return input.kind === "data" && !input.hierarchical && operand?.instance === owner
          ? [operand.name] : [];
      }));
      if (!expression.names.every(operand => inputs.has(operand))) continue;
      const operatorLine = starts.findLastIndex(lineStart => lineStart <= offset);
      const source = { file, line: line + 1, column: character + 1, sha256: hash };
      statements.push({
        kind,
        source,
        operator: { file, line: operatorLine + 1, column: offset - starts[operatorLine] + 1 },
        targetRange: range,
        concatenation: { component, width, rhsRange: [left, right] },
        ...(captureOperands && expression.names.length && { sampleOperands: expression.names }),
        processId: modportProcessId(instance, hash, process.range.start),
        statementId: digest(JSON.stringify([
          instance, signal, kind, hash, source.line, source.column, component,
        ])),
      });
      continue;
    }
    if (!assignmentText.startsWith(name)) continue;
    let suffix = assignmentText.slice(name.length);
    let arrayElement: { selector: string } | undefined;
    let arraySelectionLength = 0;
    if (word !== undefined) {
      const selection = /^\s*\[\s*([A-Za-z_$][\w$]*|-?\d+)\s*\]/.exec(suffix);
      if (!selection) continue;
      const selector = selection[1];
      if (arrayIndex?.op === "signal") {
        if (signals.get(arrayIndex.args)?.name !== selector) continue;
      } else if (arrayIndex?.op === "literal") {
        const literal = evaluateTraceValue(
          arrayIndex,
          undefined,
          () => undefined,
        );
        if (
          selector !== word ||
          !literal ||
          traceInteger(literal.bits, literal.signed)?.toString() !== word
        )
          continue;
      } else continue;
      arrayElement = { selector };
      arraySelectionLength = selection[0].length;
      suffix = suffix.slice(arraySelectionLength);
    }
    const packedIndex = assignment.targetIndex?.op === "packedIndexedSelect" ||
      assignment.targetIndex?.op === "packedPartSelect"
      ? assignment.targetIndex : undefined;
    let packedTarget: { selectors: string[]; dimensions: [number, number][]; part?: IndexedPartSelect } | undefined;
    let packedLength = 0;
    if (packedIndex) {
      const [target, prefix, dimensions] = packedIndex.args;
      if (target !== trace.root || !dimensions ||
          packedCoordinateSelectionWidth(dimensions, 0) > 4096) continue;
      const part = packedIndex.op === "packedPartSelect" ? packedIndex.args[4] : undefined;
      const indices = packedIndex.op === "packedPartSelect" ? [...prefix, packedIndex.args[3]] : prefix;
      const selectors: string[] = [];
      for (const [axis, index] of indices.entries()) {
        const match = /^\s*\[\s*([A-Za-z_][\w$]*(?:\s*\[\s*-?\d+\s*(?::\s*-?\d+\s*)?\])?|-?\d+)\s*(?:([+-]):\s*(\d+)\s*)?\]/.exec(suffix.slice(packedLength));
        if (!match) break;
        const finalPart = axis === indices.length - 1 ? part : undefined;
        if (finalPart) {
          if (!match[2] || finalPart.width !== Number(match[3]) ||
              finalPart.ascendingIndices !== (match[2] === "+")) break;
        } else if (match[2]) break;
        const constant = evaluateTraceValue(index, undefined, () => undefined);
        const operand = index.op === "select" ? signals.get(index.args[0])?.name : undefined;
        const expected = index.op === "signal"
          ? signals.get(index.args)?.name
          : index.op === "select" && operand
            ? operand + "[" + index.args[1] +
              (index.args[1] === index.args[2] ? "" : ":" + index.args[2]) + "]"
            : constant && traceInteger(constant.bits, constant.signed)?.toString();
        const selector = match[1].replace(/\s/g, "");
        if (expected !== selector || (!packedExecutionIndexOperand(selector) &&
            !/^-?\d{1,10}$/.test(selector))) break;
        selectors.push(selector);
        packedLength += match[0].length;
      }
      if (selectors.length !== indices.length) continue;
      packedTarget = { selectors, dimensions, ...(part ? { part } : {}) };
    }
    const selection = !packedTarget && /^\s*\[\s*(-?\d+)\s*(?::\s*(-?\d+)\s*)?\]/.exec(suffix);
    const dynamic = assignment.targetIndex && !packedTarget
      ? /^\s*\[\s*([A-Za-z_$][\w$]*)\s*(?:([+-]):\s*(\d+)\s*)?\]/.exec(suffix)
      : undefined;
    const targetIndexedPart = dynamic?.[2]
      ? assignment.targetIndexedPart
      : undefined;
    if (
      dynamic?.[2] &&
      (!targetIndexedPart ||
        targetIndexedPart.width !== Number(dynamic[3]) ||
        targetIndexedPart.ascendingIndices !== (dynamic[2] === "+"))
    )
      continue;
    const targetRange: [number, number] | undefined = selection
      ? [Number(selection[1]), Number(selection[2] ?? selection[1])]
      : undefined;
    if (
      targetRange &&
      (!validExecutionRange(targetRange) ||
        assignment.targetRange?.[0] !== targetRange[0] ||
        assignment.targetRange?.[1] !== targetRange[1])
    )
      continue;
    const selectionLength = packedLength || ((selection || dynamic)?.[0].length ?? 0);
    const spaces = /^\s*/.exec(suffix.slice(selectionLength))[0];
    const offset =
      start +
      name.length +
      arraySelectionLength +
      selectionLength +
      spaces.length;
    if (!assignmentText.startsWith(token, offset - start) ||
        assignmentText[offset - start + token.length] === "=")
      continue;
    const indexedTags = kind === "nonblocking" &&
      (dynamic || packedTarget?.selectors.some(packedExecutionIndexOperand)) &&
      trace.frontier?.some(({ signal, reason, location: loop }) => {
        if (signal !== trace.root || reason !== "unresolvedProceduralLoop" ||
            loop?.uri !== location.uri || !loop.range.end) return false;
        const { start: first, end: last } = loop.range;
        return starts[first.line] + first.character <= start &&
          start < starts[last.line] + last.character;
      });
    if (rewrite) {
      if (kind !== "nonblocking" || word !== undefined || !macro.source.uri.startsWith("file:")) continue;
      const definitionFile = fileURLToPath(macro.source.uri);
      if (dirtyFiles.has(definitionFile))
        throw Error("Save the RTL macro definition before generating its execution map.");
      const end = location.range.end;
      if (!end || text[start] !== "`") continue;
      const invocationEnd = starts[end.line] + end.character;
      if (!Number.isSafeInteger(invocationEnd) || invocationEnd <= start ||
          text[invocationEnd - 1] !== ")") continue;
      const definition = {
        file: definitionFile,
        line: macro.source.range.start.line + 1,
        column: macro.source.range.start.character + 1,
        sha256: digest(await readFile(definitionFile)),
      };
      const wrapperDefinitions = await Promise.all(
        (macro.wrapperDefinitions ?? []).map(async (location) => {
          const wrapperFile = fileURLToPath(location.uri);
          if (dirtyFiles.has(wrapperFile))
            throw Error("Save the RTL macro definition before generating its execution map.");
          return {
            file: wrapperFile,
            line: location.range.start.line + 1,
            column: location.range.start.character + 1,
            sha256: wrapperFile === definition.file ? definition.sha256
              : wrapperFile === file ? hash : digest(await readFile(wrapperFile)),
          };
        }),
      );
      const source = { file, line: line + 1, column: character + 1, sha256: hash,
        macro: { name: macro.name, definition,
          ...(rewrite.site ? { statementOffset: rewrite.site.statement } : {}),
          ...(wrapperDefinitions.length ? { wrapperDefinitions } : {}) } };
      const expression = captureOperands && !dynamic && vscOperandExpression(rewrite.rhs);
      const inputs = new Set(assignment.inputs.flatMap(input => {
        const operand = signals.get(input.signal);
        return input.kind === "data" && !input.hierarchical && operand?.instance === owner
          ? [operand.name] : [];
      }));
      const sampleOperands = expression && expression.names.every(name => inputs.has(name))
        ? expression.names : undefined;
      statements.push({
        kind, source, operator: { file, line: source.line, column: source.column },
        macroRewrite: { ...rewrite, length: invocationEnd - start },
        ...(targetRange ? { targetRange } : {}),
        ...(dynamic ? { targetIndex: dynamic[1] } : {}),
        ...(targetIndexedPart ? { targetIndexedPart } : {}),
        ...(packedTarget ? { packedTarget } : {}),
        ...(indexedTags ? { indexedTags: true } : {}),
        ...(sampleOperands?.length ? { sampleOperands } : {}),
        processId: rewrite.site
          ? digest(JSON.stringify([instance, hash, source.line, source.column, rewrite.site.process]))
          : modportProcessId(instance, hash, process.range.start),
        statementId: digest(JSON.stringify([instance, signal, kind, hash, source.line,
          source.column, definition.sha256, definition.line, definition.column,
          ...(rewrite.site ? [rewrite.site.statement] : []),
          ...wrapperDefinitions.map(({ sha256 }) => sha256)])),
      });
      continue;
    }
    let sampleOperands: string[] | undefined;
    const packedSelectors = packedTarget?.selectors.flatMap(selector => {
      const operand = packedExecutionIndexOperand(selector);
      return operand ? [operand] : [];
    }) ?? [];
    const canCaptureGuards =
      (captureGuardEntry &&
        (!!assignment.caseEntries?.length ||
          !!assignment.waitEntries?.length ||
          !!assignment.standaloneWaitEntries?.length)) ||
      assignment.guards?.some(
        ({ expression }) =>
          captureGuardEntry ||
          (expression !== undefined && expression !== null),
      );
    const guardNames =
      canCaptureGuards && (captureGuards || captureGuardEntry)
        ? [
            ...new Set(
              assignment.inputs.flatMap(({ kind, signal, hierarchical }) => {
                const input = signals.get(signal);
                return kind === "control" &&
                  !hierarchical &&
                  input &&
                  input.instance === owner &&
                  !input.parameterValue &&
                  /^[A-Za-z_][\w$]{0,63}$/.test(input.name)
                  ? [input.name]
                  : [];
              }),
            ),
          ]
        : [];
    type Position = { line: number; column: number };
    type GuardEntry = {
      first: Position;
      last: Position;
      names: string[];
      takenWhenTrue?: false;
    };
    const guardEntries: (GuardEntry & {
      caseBody?: {
        first: Position; last: Position; defaultBranch: boolean;
        wrapBlock?: true; moduleRead?: true;
        localCaptureScope?: { first: Position; last: Position };
        localCaptureIfs?: GuardEntry[];
      };
      wait?: true | "standalone";
    })[] = [];
    if (captureGuardEntry && guardNames.length && guardNames.length <= 8) {
      for (const guard of assignment.guards ?? []) {
        const { start: first, end: last } = guard.location.range;
        if (!last || guard.location.uri !== location.uri) continue;
        const from = starts[first.line] + first.character;
        const to = starts[last.line] + last.character;
        if (!vcsGuardEntry(code, from, to, start, guard.takenWhenTrue))
          continue;
        const names = [
          ...new Set(
            assignment.inputs.flatMap((input) => {
              if (
                input.kind !== "control" ||
                input.hierarchical ||
                input.location.uri !== location.uri
              )
                return [];
              const { line, character } = input.location.range.start;
              const index = starts[line] + character;
              const name = signals.get(input.signal)?.name;
              return name &&
                guardNames.includes(name) &&
                index >= from &&
                index < to &&
                (
                  "g" +
                  (first.line + 1) +
                  "_" +
                  (first.character + 1) +
                  (guard.takenWhenTrue ? "_" : "f_") +
                  name
                ).length <= 64
                ? [name]
                : [];
            }),
          ),
        ].sort();
        if (names.length)
          guardEntries.push({
            first: { line: first.line + 1, column: first.character + 1 },
            last: { line: last.line + 1, column: last.character + 1 },
            names,
            ...(!guard.takenWhenTrue ? { takenWhenTrue: false as const } : {}),
          });
      }
      const position = ({
        line,
        character,
      }: {
        line: number;
        character: number;
      }) => ({ line: line + 1, column: character + 1 });
      const offsetAt = ({
        line,
        character,
      }: {
        line: number;
        character: number;
      }) => starts[line] + character;
      const waits = [
        ...(assignment.waitEntries ?? []).map((condition) => ({
          condition,
          standalone: false,
        })),
        ...(assignment.standaloneWaitEntries ?? []).map((condition) => ({
          condition,
          standalone: true,
        })),
      ];
      for (const { condition, standalone } of kind === "nonblocking"
        ? waits
        : []) {
        if (condition.uri !== location.uri || !condition.range.end) continue;
        const from = offsetAt(condition.range.start);
        const to = offsetAt(condition.range.end);
        const operands = vcsWaitOperands(text.slice(from, to));
        if (!operands) continue;
        const bound = new Set(
          assignment.inputs.flatMap((input) => {
            const signal = signals.get(input.signal);
            const at = offsetAt(input.location.range.start);
            return input.kind === "control" &&
              !input.hierarchical &&
              input.location.uri === condition.uri &&
              at >= from &&
              at < to &&
              signal?.instance === owner &&
              !signal.parameterValue &&
              code.slice(at, at + signal.name.length) === signal.name
              ? [signal.name]
              : [];
          }),
        );
        const first = position(condition.range.start);
        if (
          operands.names.some(
            (name) =>
              !bound.has(name) ||
              !guardNames.includes(name) ||
              ("w" + first.line + "_" + first.column + "_" + name).length > 64,
          ) ||
          !(standalone
            ? vcsStandaloneWait(code, from, to, start)
            : vcsWaitEntry(code, from, to, start))
        )
          continue;
        guardEntries.push({
          first,
          last: position(condition.range.end),
          names: operands.names,
          wait: standalone ? "standalone" : true,
        });
      }
      for (const {
        selector, body, defaultBranch, wrapBlock, moduleRead, localCaptureScope, localCaptureIfPredicates = [],
      } of (kind === "nonblocking"
        ? assignment.caseEntries
        : undefined) ?? []) {
        if (
          selector.uri !== location.uri ||
          body.uri !== location.uri ||
          !selector.range.end ||
          !body.range.end
        )
          continue;
        const from = offsetAt(selector.range.start);
        const to = offsetAt(selector.range.end);
        const scopeEnd = localCaptureScope?.range.end;
        const localIfs = localCaptureIfPredicates.flatMap(predicate => {
          const end = predicate.range.end;
          if (!end || predicate.uri !== location.uri) return [];
          const from = offsetAt(predicate.range.start);
          const to = offsetAt(end);
          const guard = assignment.guards?.find(guard => !guard.caseSelector && guard.expression &&
            guard.location.uri === predicate.uri && offsetAt(guard.location.range.start) === from);
          const operands = vcsWaitOperands(text.slice(from, to));
          if (!guard || !operands) return [];
          const first = position(predicate.range.start);
          const prefix = "g" + first.line + "_" + first.column + (guard.takenWhenTrue ? "_" : "f_");
          if (!operands.names.every(name => prefix.length + name.length <= 64 && guardNames.includes(name) &&
            assignment.inputs.some(input => input.kind === "control" && !input.hierarchical &&
              input.location.uri === predicate.uri && signals.get(input.signal)?.name === name &&
              offsetAt(input.location.range.start) >= from && offsetAt(input.location.range.start) < to))) return [];
          const entry: GuardEntry = {
            first, last: position(end), names: operands.names,
            ...(!guard.takenWhenTrue ? { takenWhenTrue: false } : {}),
          };
          return [{ from, to, entry }];
        });
        if (localIfs.length !== localCaptureIfPredicates.length) continue;
        if (localCaptureScope && (!scopeEnd || localCaptureScope.uri !== location.uri ||
            !vcsCaseCaptureSite(code, from, offsetAt(localCaptureScope.range.start), offsetAt(scopeEnd), start, localIfs)))
          continue;
        const selectorNames = vcsCaseSelectorOperands(text.slice(from, to));
        if (!selectorNames) continue;
        const selectorInputs = assignment.inputs.filter(input =>
          input.kind === "control" && !input.hierarchical &&
          input.location.uri === selector.uri &&
          offsetAt(input.location.range.start) >= from &&
          offsetAt(input.location.range.start) < to);
        const first = position(selector.range.start);
        const names = new Set(selectorNames);
        let validSelector = false;
        for (const guard of assignment.guards ?? []) {
          const caseSelector = guard.caseSelector;
          const expression = guard.expression;
          if (
            caseSelector?.uri !== selector.uri ||
            offsetAt(caseSelector.range.start) !== from ||
            expression?.op !== "value" ||
            expression.args.op !== "caseMatch"
          )
            continue;
          const [value, labels, [firstLabel, lastLabel]] = expression.args.args;
          const ids = caseEntryOperandIds(value, true);
          if (!ids || ids.length !== selectorNames.length ||
              !ids.every(id => {
                const signal = signals.get(id);
                return signal?.instance === owner && selectorNames.includes(signal.name) &&
                  selectorInputs.some(input => input.signal === id);
              })) continue;
          validSelector = true;
          for (const [label, end] of labels.slice(firstLabel, lastLabel)) {
            const labelIds = caseEntryOperandIds(label, !end) ?? [];
            const endIds = end ? caseEntryOperandIds(end) ?? [] : [];
            for (const id of [...labelIds, ...endIds]) {
              const signal = signals.get(id);
              if (signal?.instance === owner && assignment.inputs.some(input =>
                input.signal === id && input.kind === "control" &&
                !input.hierarchical && input.location.uri === selector.uri))
                names.add(signal.name);
            }
          }
        }
        const prefix = "c" + first.line + "_" + first.column + (defaultBranch ? "d_" : "_");
        if (
          !validSelector ||
          [...names].some(name => !guardNames.includes(name) || prefix.length + name.length > 64) ||
          !vcsCaseEntry(
            code,
            from,
            to,
            offsetAt(body.range.start),
            offsetAt(body.range.end),
            start,
            text,
            wrapBlock,
            moduleRead || !!localCaptureScope,
          )
        )
          continue;
        guardEntries.push({
          first,
          last: position(selector.range.end),
          names: [...names],
          caseBody: {
            first: position(body.range.start),
            last: position(body.range.end),
            defaultBranch,
            ...(wrapBlock ? { wrapBlock: true } : {}),
            ...(moduleRead ? { moduleRead: true } : {}),
            ...(localCaptureScope && scopeEnd ? {
              localCaptureScope: {
                first: position(localCaptureScope.range.start),
                last: position(scopeEnd),
              },
            } : {}),
            ...(localIfs.length ? { localCaptureIfs: localIfs.map(({ entry }) => entry) } : {}),
          },
        });
      }
    }
    if (
      captureOperands &&
      !arrayElement &&
      assignment.value &&
      (!assignment.hasUnresolvedOperands || assignment.unresolvedControlOnly)
    ) {
      const end = code.indexOf(";", offset + token.length);
      const expression =
        end >= 0
          ? vscOperandExpression(text.slice(offset + token.length, end))
          : undefined;
      if (expression?.names.length) {
        const inputs = assignment.inputs.filter(
          (input) => {
            if (input.kind !== "data" || (!dynamic && !packedTarget))
              return input.kind === "data";
            if (input.location?.uri !== location.uri) return false;
            const { line, character } = input.location.range.start;
            return starts[line] + character >= offset + token.length;
          },
        );
        const bound = new Set(
          inputs.flatMap((input) => {
            const operand = signals.get(input.signal);
            return !input.hierarchical &&
              operand?.instance === owner &&
              !operand.parameterValue
              ? [operand.name]
              : [];
          }),
        );
        if (
          inputs.every(input => !input.hierarchical && signals.get(input.signal)?.instance === owner) &&
          new Set(inputs.map(input => input.signal)).size === expression.names.length &&
          expression.names.every((name) => bound.has(name)) &&
          new Set([...expression.names, ...packedSelectors, ...(dynamic ? [dynamic[1]] : [])]).size <= 8
        )
          sampleOperands = expression.names;
      }
    }
    const guardsFit =
      guardNames.length > 0 &&
      new Set([
        ...(sampleOperands ?? []), ...guardNames, ...packedSelectors,
        ...(dynamic && sampleOperands ? [dynamic[1]] : []),
      ]).size <= 8;
    const operatorLine =
      line + (code.slice(start, offset).match(/\n/g)?.length ?? 0);
    const source = {
      file,
      line: line + 1,
      column: character + 1,
      sha256: hash,
    };
    const operator = {
      file,
      line: operatorLine + 1,
      column: offset - starts[operatorLine] + 1,
    };
    const position = process.range.start;
    let processBody: { begin: typeof source; first: typeof source; wrapEnd?: typeof source } | undefined;
    if (captureProcessEntries && process.uri === location.uri && process.range.end) {
      const processStart = starts[position.line] + position.character;
      const end = process.range.end;
      const body = code.slice(processStart, starts[end.line] + end.character);
      const qualified = assignment.triggerResolved === true &&
        assignment.inputs.some(input => input.triggerQualifier);
      const entry = vcsProcessEntry(body, qualified);
      if (entry) {
        const at = (offset: number) => {
          offset += processStart;
          const row = starts.findLastIndex(lineStart => lineStart <= offset);
          return { file, line: row + 1, column: offset - starts[row] + 1, sha256: hash };
        };
        processBody = { begin: at(entry.begin), first: at(entry.first),
          ...(entry.wrapEnd !== undefined && { wrapEnd: at(entry.wrapEnd) }) };
      }
    }
    statements.push({
      kind,
      source,
      operator,
      ...(processBody && { processBody }),
      ...(targetRange ? { targetRange } : {}),
      ...(arrayElement ? { arrayElement } : {}),
      ...(dynamic ? { targetIndex: dynamic[1] } : {}),
      ...(packedTarget ? { packedTarget } : {}),
      ...(indexedTags ? { indexedTags: true } : {}),
      ...(targetIndexedPart ? { targetIndexedPart } : {}),
      ...(sampleOperands ? { sampleOperands } : {}),
      ...(guardsFit ? { sampleGuards: guardNames } : {}),
      ...(guardsFit &&
      guardEntries.length &&
      guardEntries.reduce((count, entry) => count + entry.names.length +
        (entry.caseBody?.localCaptureIfs?.reduce((total, guard) => total + guard.names.length, 0) ?? 0), 0) <= 8
        ? { guardEntries }
        : {}),
      processId: digest(
        JSON.stringify([
          instance,
          hash,
          position.line + 1,
          position.character + 1,
        ]),
      ),
      statementId: digest(
        JSON.stringify([
          instance,
          signal,
          kind,
          hash,
          source.line,
          source.column,
        ]),
      ),
    });
  }
  return statements.map((statement) => {
    const { modport, statementId } = statement;
    return modport && modportSiteCounts.get(statementId)! > 1
      ? {
          ...statement,
          statementId: digest(JSON.stringify([statementId, modport.owner])),
        }
      : statement;
  });
}

export function recordedProcessEntries(
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  links: ReturnType<typeof linkExecutionAssignments>,
) {
  if (recording.waveformMatch !== "verified" || recording.coverage.status !== "complete" || recording.truncated)
    return;
  const linked = new Set(links.map(({ ordinal }) => ordinal));
  const processes = new Map<string, { tick: string; entry: number; previousEntry?: number }>();
  const activations = new Map<number, { tick: string; entry: number; previousEntry?: number }>();
  for (const { tick, kind, ordinal, processId } of recording.events) {
    if (!processId) continue;
    const current = processes.get(processId);
    if (kind === "process-trigger") {
      processes.set(processId, { tick, entry: ordinal,
        ...(current?.tick === tick && { previousEntry: current.entry }) });
    } else if (kind === "assignment-evaluated" && current && linked.has(ordinal)) {
      activations.set(ordinal, current);
    }
  }
  return activations.size ? (ordinal: number) => activations.get(ordinal) : undefined;
}
type EventKind =
  | "process-trigger"
  | "branch-taken"
  | "assignment-entered"
  | "assignment-evaluated"
  | "nba-tag-observed"
  | "assignment-committed"
  | "assignment-unobserved"
  | "assignment-no-target"
  | "assignment-superseded"
  | "external-observation"
  | "signal-forced"
  | "signal-released"
  | "force-entered"
  | "release-entered"
  | "contention-sampled"
  | "signal-value-changed";

type WriteKind = "blocking" | "nonblocking" | "subroutineCall";

type ExternalStep = {
  statementId: string;
  operation: string;
  value?: string;
  captured?: { tick: string; ordinal: number };
};

export type RecordedContinuousDriver = {
  kind?: "primitive" | "port";
  port?: string;
  primitive?: string;
  net?: string;
  value: "0" | "1" | "z";
  strength: number;
  sourceStrength?: number;
  file: string;
  line: number;
};

const switchKinds = ["tran", "tranif0", "tranif1", "rtran", "rtranif0", "rtranif1"] as const;
export type RecordedSwitchHop = {
  from: string;
  to: string;
  name: string;
  kind: typeof switchKinds[number];
  control?: string;
  controlValue?: "x" | "z";
  controlRequires?: "0" | "1";
  file?: string;
  line?: number;
};

export type RecordedDefiniteContention = {
  drivers: RecordedContinuousDriver[];
  switchRoutes: RecordedSwitchHop[];
};

export function binarySwitchPathConflicts(
  drivers: readonly RecordedContinuousDriver[], routes: readonly RecordedSwitchHop[],
) {
  type Requirement = { signal: string; value: "0" | "1" };
  const exits = new Map<string, RecordedSwitchHop[]>();
  for (const hop of routes) {
    const parallel = exits.get(hop.from);
    if (parallel) parallel.push(hop);
    else exits.set(hop.from, [hop]);
  }
  const clauses = new Map<string, Requirement[]>();
  for (const [net, parallel] of exits) {
    // Delayed or legacy hops may conduct independently of the control at this instant.
    if (parallel.every(hop => hop.control !== undefined && hop.controlRequires !== undefined))
      clauses.set(net, parallel.map(hop => ({ signal: hop.control!, value: hop.controlRequires! })));
  }
  const blockedDrivers: number[] = [];
  const blockedPairs: [number, number][] = [];
  const feasible = { "0": [] as { index: number; stages: Requirement[][] }[],
    "1": [] as { index: number; stages: Requirement[][] }[] };
  const paths = new Map<string, { stages: Requirement[][]; possible: boolean }>();
  for (const [index, driver] of drivers.entries()) {
    if (!driver.net || driver.value === "z" || driver.strength === 1) continue;
    const source = driver.net;
    let path = paths.get(source);
    if (!path) {
      const stages: Requirement[][] = [];
      let net = source;
      for (let step = 0; step < exits.size; step++) {
        const parallel = exits.get(net);
        if (!parallel) break;
        const clause = clauses.get(net);
        if (clause) stages.push(clause);
        net = parallel[0].to;
      }
      path = { stages, possible: satisfies(stages, new Map()) };
      paths.set(source, path);
    }
    if (path.possible) feasible[driver.value].push({ index, stages: path.stages });
    else blockedDrivers.push(index);
  }
  for (const zero of feasible["0"]) {
    for (const one of feasible["1"]) {
      if (!zero.stages.length || !one.stages.length) continue;
      const joint = [...new Set([...zero.stages, ...one.stages])];
      if (!satisfies(joint, new Map())) blockedPairs.push([zero.index, one.index]);
    }
  }
  return { blockedDrivers, blockedPairs };

  function satisfies(stages: Requirement[][], assigned: Map<string, "0" | "1">): boolean {
    if (!stages.length) return true;
    const [stage, ...remaining] = stages;
    for (const { signal, value } of stage) {
      const previous = assigned.get(signal);
      if (previous !== undefined && previous !== value) continue;
      assigned.set(signal, value);
      const matched = satisfies(remaining, assigned);
      if (previous === undefined) assigned.delete(signal);
      if (matched) return true;
    }
    return false;
  }
}

export function recordedSwitchStrengths(drivers: readonly RecordedContinuousDriver[], routes: readonly RecordedSwitchHop[]) {
  const byNet = new Map(routes.map(hop => [hop.from, hop]));
  const used = new Set<string>();
  const fixedDrivers = new Set<RecordedContinuousDriver>();
  const definite = { "0": 1, "1": 1 };
  const possible = { "0": 1, "1": 1 };
  for (const driver of drivers) {
    if (driver.value === "z" || driver.strength === 1) continue;
    possible[driver.value] = Math.max(possible[driver.value], driver.strength);
    let net = driver.net;
    let crossesUncertain = false;
    for (let step = 0; net !== undefined && step < routes.length; step++) {
      const hop = byNet.get(net);
      if (!hop) break;
      if (hop.control !== undefined) {
        crossesUncertain = true;
        used.add(net);
      }
      net = hop.to;
    }
    if (!crossesUncertain) {
      fixedDrivers.add(driver);
      definite[driver.value] = Math.max(definite[driver.value], driver.strength);
    }
  }
  const mixed = definite["0"] === definite["1"] && definite["0"] > 1 &&
    (possible["0"] > definite["0"] || possible["1"] > definite["1"]);
  return { used, definite, possible, mixed, fixedDrivers };
}

export interface ExecutionEvent {
  tick: string;
  ordinal: number;
  instance: string;
  processId?: string;
  statementId?: string;
  statementSite?: { file: string; line: number; column?: number; ambiguous?: true };
  lhsUnavailable?: true;
  kind: EventKind;
  signal?: string;
  interfaceAccesses?: (ExecutionSignal & { direction: "read" | "write" })[];
  interfaceAccessesIncomplete?: true;
  interfaceBindings?: { handle: string; instance: string }[];
  externalWrite?: {
    api: "vpi_put_value";
    value: string;
    captured: { tick: string; ordinal: number };
  };
  targetRange?: [number, number];
  targetPackedRange?: [number, number];
  attemptedTargetRange?: [number, number];
  value?: string;
  continuousDrivers?: RecordedContinuousDriver[];
  switchRoutes?: RecordedSwitchHop[];
  definiteContention?: RecordedDefiniteContention;
  continuousDriverBits?: { offset: number; drivers: RecordedContinuousDriver[];
    switchRoutes?: RecordedSwitchHop[]; definiteContention?: RecordedDefiniteContention }[];
  rhsSample?: string;
  targetValueAtEntry?: string;
  statementSelection?: (
    | { wholeWidth: number; packedPrefix?: never }
    | (({ range: [number, number] } | { spanWidth: number } | { partOperands: [number, number] } |
      (StatementIndex & { width: number; direction?: "+:" | "-:"; projectedWidth?: number }))
      & { packedPrefix?: StatementIndex[] })
  );
  writeKind?: WriteKind;
  timing?: "end-of-slot" | "simulator-commit";
  evaluationOrdinal?: number;
  taggedEvaluationOrdinal?: number;
  valueChangeOrdinal?: number;
  replacementOrdinal?: number;
  externalSteps?: ExternalStep[];
  operandValues?: Record<string, string>;
  guardEntryValues?: Record<string, string>;
  guardEntryTicks?: Record<string, string>;
  guardEntryNextOrdinals?: Record<string, number>;
}

type StatementIndex = { indexBits: string; signed: boolean };

function validStatementIndex(value: unknown): value is StatementIndex {
  return !!value && typeof value === "object" && "indexBits" in value &&
    typeof value.indexBits === "string" && /^[01xz]{1,64}$/i.test(value.indexBits) &&
    "signed" in value && typeof value.signed === "boolean";
}

function validStatementSelection(selection: NonNullable<ExecutionEvent["statementSelection"]>) {
  if (!selection || typeof selection !== "object") return false;
  if ("wholeWidth" in selection)
    return Number.isInteger(selection.wholeWidth) && selection.wholeWidth > 0 &&
      selection.wholeWidth <= 4096 && Object.keys(selection).length === 1;
  if (selection.packedPrefix !== undefined &&
      (!Array.isArray(selection.packedPrefix) || !selection.packedPrefix.length ||
        selection.packedPrefix.length > 7 || !selection.packedPrefix.every(validStatementIndex))) return false;
  if ("spanWidth" in selection)
    return Number.isInteger(selection.spanWidth) && selection.spanWidth > 0 &&
      selection.spanWidth <= 4096 &&
      Object.keys(selection).every(key => key === "spanWidth" || key === "packedPrefix");
  if ("partOperands" in selection)
    return !!selection.packedPrefix && Array.isArray(selection.partOperands) &&
      selection.partOperands.length === 2 && selection.partOperands.every(index =>
        Number.isInteger(index) && index >= -0x80000000 && index <= 0x7fffffff) &&
      Object.keys(selection).every(key => key === "partOperands" || key === "packedPrefix");
  if ("range" in selection)
    return validExecutionRange(selection.range) && !Object.hasOwn(selection, "indexBits");
  return validStatementIndex(selection) && Number.isInteger(selection.width) &&
    selection.width > 0 && selection.width <= 4096 &&
    (selection.projectedWidth === undefined ||
      (selection.width === 1 && selection.direction === undefined && Number.isInteger(selection.projectedWidth) &&
        selection.projectedWidth > 1 && selection.projectedWidth <= 4096)) &&
    (selection.direction === undefined || selection.direction === "+:" || selection.direction === "-:");
}

function validExecutionRange(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(
      (index) =>
        Number.isInteger(index) && index >= -2147483648 && index <= 2147483647,
    ) &&
    Math.abs(value[0] - value[1]) < 4096
  );
}

function rangeWithin(
  range: readonly [number, number],
  layout: readonly [number, number],
) {
  const direction = layout[0] <= layout[1] ? 1 : -1;
  return (
    (range[0] - layout[0]) * direction >= 0 &&
    (range[1] - range[0]) * direction >= 0 &&
    (layout[1] - range[1]) * direction >= 0
  );
}

function isClippedCommit(event: ExecutionEvent) {
  const {
    attemptedTargetRange: attempted,
    targetPackedRange: layout,
    targetRange: written,
  } = event;
  if (
    event.kind !== "assignment-committed" ||
    event.timing !== "simulator-commit" ||
    !validExecutionRange(attempted) ||
    !layout ||
    !written ||
    event.value === undefined
  )
    return false;
  const clamp = (bit: number) =>
    Math.min(Math.max(bit, Math.min(...layout)), Math.max(...layout));
  return (
    (attempted[1] - attempted[0]) * (layout[0] <= layout[1] ? 1 : -1) > 0 &&
    Math.min(...attempted) <= Math.max(...layout) &&
    Math.max(...attempted) >= Math.min(...layout) &&
    attempted.some((bit, index) => bit !== written[index]) &&
    written.every((bit, index) => bit === clamp(attempted[index]))
  );
}

export function unobservedWriteMayAffect(
  range: ExecutionEvent["targetRange"],
  bit?: number,
) {
  return (
    bit === undefined ||
    !range ||
    (bit >= Math.min(...range) && bit <= Math.max(...range))
  );
}

interface SourcePosition {
  file: string;
  line: number;
  column: number;
  sha256?: string;
}

interface SourceStatement extends SourcePosition {
  localWidths?: Record<string, number>;
  localShapes?: Record<string, LocalOperandShape>;
  macro?: {
    name: string;
    definition: SourcePosition;
    statementOffset?: number;
    wrapperDefinitions?: SourcePosition[];
  };
}

export interface LocalOperandShape {
  signed: boolean;
  range?: [number, number];
  dimensions?: [number, number][];
  unpacked?: (
    { range: [number, number]; dimensions?: never } |
    { dimensions: [number, number][]; range?: never }
  ) & { twoState: boolean };
}

export function sampledUnpackedMember(name: string) {
  const match = /^(.+?)(\[(?:-?\d+)\](?:\[-?\d+\])*)$/.exec(name);
  if (!match) return;
  const indices = [...match[2].matchAll(/\[(-?\d+)\]/g)].map(([, index]) => Number(index));
  if (indices.every(Number.isSafeInteger)) return { name: match[1], indices };
}

export function isLocalOperandShapes(value: unknown, widths: Record<string, number> | undefined): value is Record<string, LocalOperandShape> {
  if (!widths || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const isRange = (range: unknown): range is [number, number] =>
    Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger);
  return Object.entries(value).every(([name, shape]) => {
    if (!Object.hasOwn(widths, name) || !shape || typeof shape !== "object" ||
        Array.isArray(shape) || typeof shape.signed !== "boolean") return false;
    if (shape.unpacked !== undefined) {
      const member = sampledUnpackedMember(name);
      const array = shape.unpacked;
      if (!member || !array || typeof array.twoState !== "boolean") return false;
      const dimensions = array.dimensions === undefined ? [array.range] : array.dimensions;
      if ((array.dimensions !== undefined && array.range !== undefined) ||
          !Array.isArray(dimensions) || dimensions.length > 8 || dimensions.length !== member.indices.length ||
          !dimensions.every((range, axis) => isRange(range) &&
            member.indices[axis] >= Math.min(...range) && member.indices[axis] <= Math.max(...range))) return false;
    }
    if (shape.dimensions !== undefined) {
      return shape.range === undefined && Array.isArray(shape.dimensions) &&
        shape.dimensions.length >= 2 && shape.dimensions.length <= 8 &&
        shape.dimensions.every(isRange) && shape.dimensions.reduce(
          (size: number, [left, right]: [number, number]) => size * (Math.abs(left - right) + 1), 1,
        ) === widths[name];
    }
    return shape.range === undefined ||
      (isRange(shape.range) && Math.abs(shape.range[0] - shape.range[1]) + 1 === widths[name]);
  });
}

type SourceIdentity = "matched" | "changed" | "missing" | "unverified";
type ResolvedSource = SourceStatement & { identity?: SourceIdentity };
export type ResolvedExternalStep = ExternalStep & { source: ResolvedSource };
type ResolvedEvent = ExecutionEvent & {
  source?: ResolvedSource;
  resolvedExternalSteps?: ResolvedExternalStep[];
  statementTarget?: {
    assignment: number;
    status: "selected" | "outOfRange" | "unknownIndex" | "candidateRanges";
    attemptedRange?: [number, number];
    writableRange?: [number, number];
    candidateRanges?: [number, number][];
    rangeSource?: NativeStatementWrite["rangeSource"];
  };
};

function sourcePaths(statement: SourceStatement, recording: string): SourceStatement {
  const directory = path.dirname(recording);
  const macro = statement.macro;
  const resolve = (position: SourcePosition): SourcePosition => ({
    ...position,
    file: path.resolve(directory, position.file),
  });
  return {
    ...resolve(statement),
    ...(macro ? {
      macro: {
        ...macro,
        definition: resolve(macro.definition),
        ...(macro.wrapperDefinitions ? { wrapperDefinitions: macro.wrapperDefinitions.map(resolve) } : {}),
      },
    } : {}),
  };
}

interface TaskTransferProbes {
  instance: string;
  signal: string;
  input: string;
  inputIndex: string;
  write: string;
  writeIndex: string;
  fileReads: string[];
}

export type RecordedTaskTransfer = {
  index: number;
  input: { tick: string; ordinal: number; source: ResolvedSource };
  write: { tick: string; ordinal: number; source: ResolvedSource };
  reads: (ResolvedExternalStep & { tick: string; ordinal: number })[];
};

export function isTaskTransferProbes(
  value: unknown,
): value is TaskTransferProbes {
  if (!value || typeof value !== "object") return false;
  const probes = value as TaskTransferProbes;
  const name = "[A-Za-z_$][\\w$]*(?:\\[-?\\d+\\])?";
  const instance = new RegExp("^" + name + "(?:\\." + name + ")*$");
  const ids = [
    probes.input,
    probes.inputIndex,
    probes.write,
    probes.writeIndex,
  ];
  return (
    typeof probes.instance === "string" &&
    instance.test(probes.instance) &&
    typeof probes.signal === "string" &&
    /^[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*$/.test(probes.signal) &&
    ids.every((id) => typeof id === "string" && hashPattern.test(id)) &&
    new Set(ids).size === ids.length &&
    Array.isArray(probes.fileReads) &&
    probes.fileReads.length > 0 &&
    probes.fileReads.length <= 16 &&
    probes.fileReads.every(
      (id) => typeof id === "string" && /^[\w.-]{1,128}$/.test(id),
    )
  );
}

interface ExecutionCoverage {
  start: string;
  instance: string;
  signal: string;
  writers: string[];
}

export interface ExecutionHeader {
  schemaVersion: 1;
  format: "wave-workbench-execution";
  buildId: string;
  waveformSha256: string;
  scale: string;
  statements: Record<string, SourceStatement>;
  coverage?: ExecutionCoverage | ExecutionCoverage[];
  observationCoverage?: { start: string; signals: ObservedExecutionSignal[]; overrideEvents?: boolean };
  statementScopes?: string[];
  taskTransferProbes?: TaskTransferProbes;
}

interface ReplayCheckpoint {
  offset: number;
  tick: bigint;
  ordinal: number;
  contiguous: boolean;
  signals: {
    latestCommit?: ResolvedEvent;
    lastUnobservedOrdinal?: number;
    unexpectedWriters: string[];
  }[];
}

export type ExecutionSignal = { instance: string; signal: string };
export type ObservedExecutionSignal = ExecutionSignal & {
  width?: number;
  driverChangeMask?: string;
  /** Registration value before the first callback, including X and Z. */
  initialValue?: string;
};

export type NativeStatementSite = { file: string; line: number; kind: WriteKind };
type ReplayTarget = ExecutionSignal & {
  statementSites?: readonly NativeStatementSite[];
  eventLimit?: number;
};

// One pass over a time window can supply multiple projections of the same
// declaration. A binding change reaches every target in both participating
// scopes, while a virtual interface access reaches only the accessed signal.
export function indexExecutionTargets<T extends { target: ExecutionSignal }>(
  entries: readonly T[],
  matchesStatement: (event: ExecutionEvent, entry: T) => boolean,
) {
  const byInstance = new Map<string, T[]>();
  const bySignal = new Map<string, Map<string, T[]>>();
  for (const entry of entries) {
    const { instance, signal } = entry.target;
    const scope = byInstance.get(instance) ?? [];
    scope.push(entry);
    byInstance.set(instance, scope);
    const names = bySignal.get(instance) ?? new Map<string, T[]>();
    const matches = names.get(signal) ?? [];
    matches.push(entry);
    names.set(signal, matches);
    bySignal.set(instance, names);
  }
  function forSignal({ instance, signal }: ExecutionSignal) {
    return bySignal.get(instance)?.get(signal);
  }
  function forEvent(event: ExecutionEvent) {
    let direct = event.signal === undefined
      ? byInstance.get(event.instance)
      : bySignal.get(event.instance)?.get(event.signal);
    if (event.signal === undefined && event.kind === "assignment-entered")
      direct = direct?.filter(entry => matchesStatement(event, entry));
    if (!event.interfaceAccesses?.length && !event.interfaceBindings?.length) return direct;
    const matches = new Set(direct);
    for (const access of event.interfaceAccesses ?? [])
      for (const entry of forSignal(access) ?? []) matches.add(entry);
    if (event.interfaceBindings?.length) {
      for (const entry of byInstance.get(event.instance) ?? []) matches.add(entry);
      for (const binding of event.interfaceBindings)
        for (const entry of byInstance.get(binding.instance) ?? []) matches.add(entry);
    }
    return [...matches];
  }
  return { forSignal, forEvent };
}

export function matchesNativeStatementSite(
  event: ExecutionEvent,
  sites: readonly NativeStatementSite[],
  sourceDirectory: string,
) {
  const site = event.statementSite;
  if (!event.lhsUnavailable || !site) return false;
  const file = path.resolve(sourceDirectory, site.file);
  return sites.some(entry => entry.file === file && entry.line === site.line && entry.kind === event.writeKind);
}

export class ExecutionRecordingIdentityError extends Error {}

type ReplaySignal = {
  target: ReplayTarget;
  coverage?: ExecutionCoverage;
  latestCommit?: ResolvedEvent;
  lastUnobservedOrdinal?: number;
  unobservedInWindow?: boolean;
  unexpectedWriters: Set<string>;
  cursorWriters: Set<string>;
  events: ResolvedEvent[];
  evaluations: Map<number, ExecutionEvent>;
  truncated: boolean;
};

interface ReplayIndexEntry {
  fingerprint: string;
  header: ExecutionHeader;
  checkpoints: ReplayCheckpoint[];
}

const replayIndex = new Map<string, ReplayIndexEntry>();

async function loadReplayIndex(
  key: string,
  fingerprint: string,
  size: bigint,
  targets: readonly ExecutionSignal[],
): Promise<ReplayIndexEntry | undefined> {
  const saved = (await readReplayCache(key)) as
    | (Omit<ReplayIndexEntry, "checkpoints"> & {
        checkpoints: (Omit<ReplayCheckpoint, "tick"> & { tick: string })[];
      })
    | undefined;
  if (
    saved?.fingerprint !== fingerprint ||
    !isHeader(saved.header) ||
    !Array.isArray(saved.checkpoints) ||
    saved.checkpoints.length > 128
  )
    return;
  const checkpoints: ReplayCheckpoint[] = [];
  for (const checkpoint of saved.checkpoints) {
    const previous = checkpoints.at(-1);
    if (
      !checkpoint ||
      typeof checkpoint.tick !== "string" ||
      !tickPattern.test(checkpoint.tick) ||
      !Number.isSafeInteger(checkpoint.offset) ||
      checkpoint.offset <= (previous?.offset ?? 0) ||
      BigInt(checkpoint.offset) > size ||
      !Number.isSafeInteger(checkpoint.ordinal) ||
      checkpoint.ordinal <= (previous?.ordinal ?? -1) ||
      typeof checkpoint.contiguous !== "boolean" ||
      !Array.isArray(checkpoint.signals) ||
      checkpoint.signals.length !== targets.length
    )
      return;
    const tick = BigInt(checkpoint.tick);
    if (previous && tick < previous.tick) return;
    if (
      !checkpoint.signals.every((signal, index) => {
        if (
          !signal ||
          !Array.isArray(signal.unexpectedWriters) ||
          !signal.unexpectedWriters.every(
            (writer) => typeof writer === "string",
          ) ||
          (signal.lastUnobservedOrdinal !== undefined &&
            (!Number.isSafeInteger(signal.lastUnobservedOrdinal) ||
              signal.lastUnobservedOrdinal < 0 ||
              signal.lastUnobservedOrdinal > checkpoint.ordinal))
        )
          return false;
        const commit = signal.latestCommit;
        return (
          !commit ||
          (isExecutionEvent(commit) &&
            commit.kind === "assignment-committed" &&
            commit.ordinal <= checkpoint.ordinal &&
            BigInt(commit.tick) <= tick &&
            commit.instance === targets[index].instance &&
            commit.signal === targets[index].signal)
        );
      })
    )
      return;
    checkpoints.push({ ...checkpoint, tick });
  }
  return { fingerprint, header: saved.header, checkpoints };
}

function rememberReplayIndex(key: string, entry: ReplayIndexEntry) {
  replayIndex.delete(key);
  replayIndex.set(key, entry);
  if (replayIndex.size > 16)
    replayIndex.delete(replayIndex.keys().next().value!);
}

const eventKinds = new Set<EventKind>([
  "process-trigger",
  "branch-taken",
  "assignment-entered",
  "assignment-evaluated",
  "nba-tag-observed",
  "assignment-committed",
  "assignment-unobserved",
  "assignment-no-target",
  "assignment-superseded",
  "external-observation",
  "signal-forced",
  "signal-released",
  "force-entered",
  "release-entered",
  "signal-value-changed",
  "contention-sampled",
]);

function isCoverage(value: unknown): value is ExecutionCoverage {
  const entry = value as ExecutionCoverage;
  return (
    !!entry &&
    typeof entry.start === "string" &&
    tickPattern.test(entry.start) &&
    typeof entry.instance === "string" &&
    !!entry.instance &&
    typeof entry.signal === "string" &&
    !!entry.signal &&
    Array.isArray(entry.writers) &&
    entry.writers.length > 0 &&
    entry.writers.every((writer) => typeof writer === "string" && !!writer)
  );
}

export function isDriverChangeMask(value: unknown): value is string {
  return typeof value === "string" && /^[01]{1,4096}$/.test(value);
}

// A force can be the first X on a resolved net, before any driver conflict.
// Keep the declaration history so each bit can be matched to its callback.
export function hasVectorDriverEvidence(event: ExecutionEvent) {
  return !!event.continuousDriverBits || event.kind === "signal-forced" && (event.value?.length ?? 0) > 1;
}

export function matchesDriverChangeMask(event: ExecutionEvent, mask: string) {
  if (mask.length !== event.value?.length) return false;
  if (event.kind !== "contention-sampled") return true;
  return event.continuousDrivers ? mask === "1" :
    !!event.continuousDriverBits?.length && event.continuousDriverBits.every(row => mask[row.offset] === "1");
}

export function isObservationCoverage(
  value: unknown,
): value is NonNullable<ExecutionHeader["observationCoverage"]> {
  const entry = value as ExecutionHeader["observationCoverage"];
  return (
    !!entry &&
    typeof entry.start === "string" &&
    tickPattern.test(entry.start) &&
    (entry.overrideEvents === undefined || typeof entry.overrideEvents === "boolean") &&
    Array.isArray(entry.signals) &&
    entry.signals.length > 0 &&
    entry.signals.length <= maxVcsWatches &&
    entry.signals.every(
      (signal) =>
        !!signal &&
        typeof signal.instance === "string" &&
        !!signal.instance &&
        typeof signal.signal === "string" &&
        !!signal.signal &&
        (signal.width === undefined ||
          Number.isInteger(signal.width) && signal.width >= 1 && signal.width <= 4096) &&
        (signal.initialValue === undefined ||
          (typeof signal.initialValue === "string" && signal.initialValue.length === signal.width &&
            /^[01xz]+$/i.test(signal.initialValue))) &&
        (signal.driverChangeMask === undefined || (isDriverChangeMask(signal.driverChangeMask) &&
          (signal.width === undefined || signal.driverChangeMask.length === signal.width))),
    ) &&
    new Set(entry.signals.map(executionSignalKey)).size === entry.signals.length
  );
}

export function isStatementScopes(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 16 &&
    new Set(value).size === value.length &&
    value.every((scope) => typeof scope === "string" && scope.length > 0 &&
      scope.length <= 4096 && !/[\x00-\x1f]/.test(scope));
}

export async function readExecutionSourceMap(filename: string, expectedSha256?: string) {
  const source = await realpath(filename);
  if (!(await stat(source)).isFile())
    throw Error("Execution source map must be a regular file.");
  const digest = expectedSha256 === undefined ? undefined : createHash("sha256");
  let statements: Map<string, SourceStatement> | undefined;
  for await (const { line } of executionLines(source, 0, undefined, digest)) {
    if (statements || !line.trim()) continue;
    const header: unknown = JSON.parse(line);
    if (!isHeader(header)) throw Error("Unsupported execution trace header.");
    statements = new Map(
      Object.entries(header.statements).map(
        ([id, statement]) =>
          [
            id,
            sourcePaths(statement, source),
          ] as const,
      ),
    );
    if (!digest) return statements;
  }
  if (digest && digest.digest("hex") !== expectedSha256)
    throw Error("The execution source map SHA-256 differs from the Verilator live build manifest.");
  if (!statements) throw Error("The execution recording has no header.");
  return statements;
}

function isHeader(value: unknown): value is ExecutionHeader {
  const header = value as ExecutionHeader;
  return (
    !!header &&
    header.format === "wave-workbench-execution" &&
    header.schemaVersion === 1 &&
    typeof header.buildId === "string" &&
    header.buildId.length > 0 &&
    typeof header.waveformSha256 === "string" &&
    hashPattern.test(header.waveformSha256) &&
    typeof header.scale === "string" &&
    !!header.statements &&
    !Array.isArray(header.statements) &&
    typeof header.statements === "object" &&
    Object.values(header.statements).every(
      (source) =>
        !!source &&
        typeof source.file === "string" &&
        source.file.length > 0 &&
        Number.isSafeInteger(source.line) &&
        source.line > 0 &&
        Number.isSafeInteger(source.column) &&
        source.column > 0 &&
        (source.sha256 === undefined ||
          (typeof source.sha256 === "string" &&
            hashPattern.test(source.sha256))) &&
        (source.localWidths === undefined ||
          (!!source.localWidths && typeof source.localWidths === "object" &&
            !Array.isArray(source.localWidths) &&
            Object.keys(source.localWidths).length <= 64 &&
            Object.entries(source.localWidths).every(([name, width]) =>
              /^[A-Za-z_][\w$]{0,127}$/.test(name) &&
              Number.isSafeInteger(width) && width >= 1 && width <= 4096))) &&
        (source.localShapes === undefined || isLocalOperandShapes(source.localShapes, source.localWidths)) &&
        (source.macro === undefined ||
          (!!source.macro &&
            typeof source.macro.name === "string" &&
            /^[A-Za-z_$][\w$]*$/.test(source.macro.name) &&
            !!source.macro.definition &&
            typeof source.macro.definition.file === "string" &&
            source.macro.definition.file.length > 0 &&
            typeof source.sha256 === "string" &&
            typeof source.macro.definition.sha256 === "string" &&
            hashPattern.test(source.macro.definition.sha256) &&
            Number.isSafeInteger(source.macro.definition.line) &&
            source.macro.definition.line > 0 &&
            Number.isSafeInteger(source.macro.definition.column) &&
            source.macro.definition.column > 0 &&
            (source.macro.statementOffset === undefined ||
              (Number.isSafeInteger(source.macro.statementOffset) && source.macro.statementOffset > 0)) &&
            (source.macro.wrapperDefinitions === undefined ||
              (Array.isArray(source.macro.wrapperDefinitions) &&
                source.macro.wrapperDefinitions.length <= 32 &&
                source.macro.wrapperDefinitions.every((wrapper) =>
                  !!wrapper && typeof wrapper.file === "string" && wrapper.file.length > 0 &&
                  typeof wrapper.sha256 === "string" && hashPattern.test(wrapper.sha256) &&
                  Number.isSafeInteger(wrapper.line) && wrapper.line > 0 &&
                  Number.isSafeInteger(wrapper.column) && wrapper.column > 0))))),
    ) &&
    (header.coverage === undefined ||
      (Array.isArray(header.coverage)
        ? header.coverage.every(isCoverage) &&
          new Set(
            header.coverage.map(({ instance, signal }) =>
              JSON.stringify([instance, signal]),
            ),
          ).size === header.coverage.length
        : isCoverage(header.coverage))) &&
    (header.observationCoverage === undefined ||
      isObservationCoverage(header.observationCoverage)) &&
    (header.statementScopes === undefined || isStatementScopes(header.statementScopes)) &&
    (header.taskTransferProbes === undefined ||
      isTaskTransferProbes(header.taskTransferProbes))
  );
}

function finishesEvaluation(event: ExecutionEvent) {
  return (
    event.kind === "assignment-committed" ||
    event.kind === "assignment-superseded" ||
    event.kind === "assignment-unobserved" ||
    event.kind === "assignment-no-target"
  );
}

function isExternalStep(
  value: unknown,
  evaluationTick: string,
): value is ExternalStep {
  const step = value as ExternalStep;
  return (
    !!step &&
    typeof step.statementId === "string" &&
    /^[\w.-]{1,128}$/.test(step.statementId) &&
    typeof step.operation === "string" &&
    /^[ -~]{1,128}$/.test(step.operation) &&
    (step.captured === undefined ||
      (!!step.captured &&
        typeof step.captured.tick === "string" &&
        tickPattern.test(step.captured.tick) &&
        BigInt(step.captured.tick) <= BigInt(evaluationTick) &&
        Number.isSafeInteger(step.captured.ordinal) &&
        step.captured.ordinal >= 0)) &&
    (step.value === undefined ||
      (typeof step.value === "string" && /^[01xz]{1,4096}$/i.test(step.value)))
  );
}

function isExternalWrite(
  value: unknown,
  eventTick: string,
): value is NonNullable<ExecutionEvent["externalWrite"]> {
  const write = value as NonNullable<ExecutionEvent["externalWrite"]>;
  return !!write && write.api === "vpi_put_value" &&
    typeof write.value === "string" && /^[01xz]{1,4096}$/i.test(write.value) &&
    !!write.captured && typeof write.captured.tick === "string" &&
    tickPattern.test(write.captured.tick) &&
    BigInt(write.captured.tick) <= BigInt(eventTick) &&
    Number.isSafeInteger(write.captured.ordinal) && write.captured.ordinal >= 0;
}

export function isExecutionEvent(value: unknown): value is ExecutionEvent {
  const event = value as ExecutionEvent;
  if (
    !(
      !!event &&
      typeof event.tick === "string" &&
      tickPattern.test(event.tick) &&
      Number.isSafeInteger(event.ordinal) &&
      event.ordinal >= 0 &&
      typeof event.instance === "string" &&
      event.instance.length > 0 &&
      !Object.hasOwn(event, "resolvedExternalSteps") &&
      !Object.hasOwn(event, "statementTarget") &&
      eventKinds.has(event.kind)
    )
  )
    return false;
  const validDrivers = (drivers: RecordedContinuousDriver[], minimum = 2) =>
    Array.isArray(drivers) && drivers.length >= minimum && drivers.length <= 32 &&
        drivers.every(driver => !!driver &&
          (driver.kind === "port"
            ? typeof driver.port === "string" && driver.port.length > 0 &&
              driver.port.length <= 4096 && !driver.port.includes("\0")
            : (driver.kind === undefined || driver.kind === "primitive") && driver.port === undefined) &&
          (driver.primitive === undefined || driver.kind === "primitive" &&
            typeof driver.primitive === "string" && driver.primitive.length > 0 &&
            driver.primitive.length <= 4096 && !driver.primitive.includes("\0")) &&
          (driver.net === undefined || typeof driver.net === "string" && driver.net.length > 0 &&
            driver.net.length <= 4096 && !driver.net.includes("\0")) &&
          (driver.value === "0" || driver.value === "1" || driver.value === "z") &&
          [1, 2, 4, 8, 16, 32, 64, 128].includes(driver.strength) &&
          (driver.sourceStrength === undefined ||
            ([8, 32, 64, 128].includes(driver.sourceStrength) && driver.sourceStrength > driver.strength)) &&
          (driver.value !== "z" || driver.strength === 1) &&
          typeof driver.file === "string" && driver.file.length > 0 && driver.file.length <= 4096 &&
          !driver.file.includes("\0") && Number.isSafeInteger(driver.line) && driver.line > 0);
  const validSwitchRoutes = (routes: RecordedSwitchHop[] | undefined, drivers: RecordedContinuousDriver[],
                             fixed?: RecordedDefiniteContention) => {
    if (routes === undefined) return true;
    const validText = (value: unknown) => typeof value === "string" && value.length > 0 &&
      value.length <= 512 && !value.includes("\0");
    if (!Array.isArray(routes) || !routes.length || routes.length > 15 ||
        !routes.every(hop => !!hop && validText(hop.from) && validText(hop.to) &&
          validText(hop.name) && switchKinds.includes(hop.kind) &&
          (hop.control === undefined && hop.controlValue === undefined ||
            hop.kind.includes("if") && validText(hop.control) &&
            (hop.controlValue === "x" || hop.controlValue === "z")) &&
          (hop.controlRequires === undefined || hop.control !== undefined &&
            hop.controlRequires === (hop.kind.endsWith("1") ? "1" : "0")) &&
          (hop.file === undefined && hop.line === undefined ||
            validText(hop.file) && typeof hop.line === "number" && Number.isSafeInteger(hop.line) && hop.line > 0)))
      return false;
    const byNet = new Map<string, string>();
    const representatives = new Map<string, RecordedSwitchHop>();
    const switches = new Set<string>();
    for (const hop of routes) {
      const edge = representatives.get(hop.from);
      if (switches.has(hop.name) || edge && (edge.to !== hop.to || !edge.control || !hop.control)) return false;
      switches.add(hop.name);
      representatives.set(hop.from, hop);
      byNet.set(hop.from, hop.to);
    }
    const roots = new Set(routes.map(hop => hop.to).filter(net => !byNet.has(net)));
    if (roots.size !== 1 ||
        !drivers.every(driver => !!driver.net && (roots.has(driver.net) || byNet.has(driver.net)))) return false;
    const uncertain = new Set(routes.filter(hop => hop.control !== undefined).map(hop => hop.from));
    if (uncertain.size) {
      const { used, definite, possible, mixed } = recordedSwitchStrengths(drivers, routes);
      if (used.size !== uncertain.size) return false;
      if (fixed) {
        const baseline = recordedSwitchStrengths(fixed.drivers, fixed.switchRoutes).definite;
        if (baseline["0"] <= 1 || baseline["0"] !== baseline["1"] ||
            possible["0"] < baseline["0"] || possible["1"] < baseline["1"] ||
            possible["0"] === baseline["0"] && possible["1"] === baseline["1"] ||
            !fixed.switchRoutes.some(hop => roots.has(hop.to))) return false;
      } else {
        if (event.kind === "contention-sampled" && !mixed ||
            definite["0"] === definite["1"] && definite["0"] > 1 && !mixed ||
            definite["0"] > definite["1"] && possible["1"] < definite["0"] ||
            definite["1"] > definite["0"] && possible["0"] < definite["1"]) return false;
      }
    }
    for (const { from } of routes) {
      let net = from;
      for (let step = 0; step < routes.length && byNet.has(net); step++) net = byNet.get(net)!;
      if (!roots.has(net)) return false;
    }
    return true;
  };
  const validDriverEvidence = (drivers: RecordedContinuousDriver[], routes?: RecordedSwitchHop[],
                               fixed?: RecordedDefiniteContention) =>
    validDrivers(drivers, 1) &&
    (fixed === undefined || !!fixed && Array.isArray(fixed.switchRoutes) && validDrivers(fixed.drivers) &&
      validSwitchRoutes(fixed.switchRoutes, fixed.drivers) && fixed.switchRoutes.every(hop => hop.control === undefined) &&
      Array.isArray(routes) && routes.some(hop => hop?.control !== undefined)) &&
    validSwitchRoutes(routes, drivers, fixed) &&
    (drivers.length >= 2 || routes?.some(hop => hop.control !== undefined));
  if ((event.switchRoutes !== undefined || event.definiteContention !== undefined) &&
      event.continuousDrivers === undefined) return false;
  if (event.kind === "contention-sampled" &&
      (event.continuousDrivers === undefined) === (event.continuousDriverBits === undefined)) return false;
  if (event.continuousDrivers !== undefined &&
      ((event.kind !== "signal-value-changed" && event.kind !== "contention-sampled") ||
        event.value !== "x" ||
        !validDriverEvidence(event.continuousDrivers, event.switchRoutes, event.definiteContention)))
    return false;
  if (event.continuousDriverBits !== undefined &&
      ((event.kind !== "signal-value-changed" && event.kind !== "contention-sampled") ||
        typeof event.value !== "string" || event.value.length <= 1 ||
        !Array.isArray(event.continuousDriverBits) || !event.continuousDriverBits.length ||
        event.continuousDriverBits.length > 16 ||
        !event.continuousDriverBits.every((sample, index, all) => !!sample &&
          Number.isSafeInteger(sample.offset) && sample.offset >= 0 && event.value?.[sample.offset] === "x" &&
          (index === 0 || all[index - 1].offset < sample.offset) &&
          validDriverEvidence(sample.drivers, sample.switchRoutes, sample.definiteContention))))
    return false;
  if (event.interfaceAccessesIncomplete !== undefined &&
      (event.kind !== "assignment-entered" || event.interfaceAccessesIncomplete !== true))
    return false;
  if (event.interfaceAccesses !== undefined) {
    const accesses = event.interfaceAccesses;
    if (
      event.kind !== "assignment-entered" ||
      !Array.isArray(accesses) ||
      !accesses.length ||
      accesses.length > 32 ||
      !accesses.every(
        (access) =>
          !!access &&
          (access.direction === "read" || access.direction === "write") &&
          typeof access.instance === "string" &&
          !!access.instance &&
          !access.instance.includes("\0") &&
          typeof access.signal === "string" &&
          !!access.signal &&
          !access.signal.includes("\0") &&
          access.instance.length + access.signal.length < 4096,
      ) ||
      new Set(accesses.map(({ direction, instance, signal }) =>
        `${direction}\0${instance}\0${signal}`)).size !==
        accesses.length
    )
      return false;
  }
  if (event.interfaceBindings !== undefined) {
    const bindings = event.interfaceBindings;
    if (
      event.kind !== "assignment-entered" ||
      !Array.isArray(bindings) ||
      !bindings.length ||
      bindings.length > 4 ||
      !bindings.every(
        (binding) =>
          !!binding &&
          typeof binding.handle === "string" &&
          !!binding.handle &&
          !binding.handle.includes("\0") &&
          typeof binding.instance === "string" &&
          !!binding.instance &&
          !binding.instance.includes("\0") &&
          binding.handle.length + binding.instance.length < 8192,
      )
    )
      return false;
  }
  if (event.externalWrite !== undefined && !isExternalWrite(event.externalWrite, event.tick))
    return false;
  if (event.kind === "nba-tag-observed") {
    if (!Number.isSafeInteger(event.taggedEvaluationOrdinal) ||
        event.taggedEvaluationOrdinal! < 0 || event.taggedEvaluationOrdinal! >= event.ordinal ||
        !event.signal || event.writeKind !== "nonblocking" || !event.value ||
        event.value.length > 4096 || event.evaluationOrdinal !== undefined)
      return false;
  } else if (event.taggedEvaluationOrdinal !== undefined) return false;
  if (event.targetRange !== undefined) {
    if (
      (!finishesEvaluation(event) && event.kind !== "assignment-evaluated" &&
        event.kind !== "nba-tag-observed") ||
      !validExecutionRange(event.targetRange) ||
      (event.value !== undefined &&
        (typeof event.value !== "string" ||
          event.value.length !==
            Math.abs(event.targetRange[0] - event.targetRange[1]) + 1))
    )
      return false;
  }
  if (
    event.targetPackedRange !== undefined &&
    (event.kind !== "assignment-committed" ||
      !event.targetRange ||
      !validExecutionRange(event.targetPackedRange) ||
      !rangeWithin(event.targetRange, event.targetPackedRange))
  )
    return false;
  if (event.attemptedTargetRange !== undefined && !isClippedCommit(event))
    return false;
  if (
    event.valueChangeOrdinal !== undefined &&
    (event.kind !== "assignment-committed" ||
      event.timing !== "simulator-commit" ||
      (event.writeKind !== "blocking" && event.writeKind !== "nonblocking") ||
      typeof event.value !== "string" ||
      !Number.isSafeInteger(event.valueChangeOrdinal) ||
      !Number.isSafeInteger(event.evaluationOrdinal) ||
      event.valueChangeOrdinal <= event.evaluationOrdinal! ||
      event.valueChangeOrdinal >= event.ordinal)
  )
    return false;
  for (const [field, values] of [
    ["operands", event.operandValues],
    ["guards", event.guardEntryValues],
  ] as const) {
    if (values === undefined) continue;
    if (
      event.kind !== "assignment-evaluated" ||
      !values ||
      typeof values !== "object" ||
      Array.isArray(values)
    )
      return false;
    const entries = Object.entries(values);
    if (
      !entries.length ||
      entries.length > 8 ||
      !entries.every(
        ([name, bits]) =>
          /^[A-Za-z_][\w$]{0,63}$/.test(name) &&
          (field !== "guards" ||
            /^(?:g[1-9]\d*_[1-9]\d*f?|c[1-9]\d*_[1-9]\d*d?|[wp][1-9]\d*_[1-9]\d*)_[A-Za-z_][\w$]*$/.test(
              name,
            )) &&
          typeof bits === "string" &&
          /^[01xz]{1,4096}$/i.test(bits),
      )
    )
      return false;
  }
  if (event.guardEntryTicks !== undefined) {
    if (
      !event.guardEntryValues ||
      !event.guardEntryTicks ||
      typeof event.guardEntryTicks !== "object" ||
      Array.isArray(event.guardEntryTicks)
    )
      return false;
    const entries = Object.entries(event.guardEntryTicks);
    if (
      entries.length !== Object.keys(event.guardEntryValues).length ||
      !entries.every(
        ([name, tick]) =>
          Object.hasOwn(event.guardEntryValues!, name) &&
          typeof tick === "string" &&
          tickPattern.test(tick) &&
          BigInt(tick) <= BigInt(event.tick),
      )
    )
      return false;
  }
  if (event.guardEntryNextOrdinals !== undefined) {
    const marks = event.guardEntryNextOrdinals;
    if (
      !event.guardEntryTicks ||
      !marks ||
      typeof marks !== "object" ||
      Array.isArray(marks)
    )
      return false;
    const entries = Object.entries(marks);
    if (
      entries.length !== Object.keys(event.guardEntryTicks).length ||
      !entries.every(
        ([key, next]) =>
          Object.hasOwn(event.guardEntryTicks!, key) &&
          Number.isSafeInteger(next) &&
          next >= 0 &&
          next <= event.ordinal,
      )
    )
      return false;
  }
  const overrideEntry = event.kind === "force-entered" || event.kind === "release-entered";
  const statementEntry = event.kind === "assignment-entered" || overrideEntry;
  if (event.lhsUnavailable !== undefined &&
      (event.lhsUnavailable !== true || event.kind !== "assignment-entered" ||
        event.signal !== undefined || event.statementSelection !== undefined)) return false;
  if (
    event.rhsSample !== undefined &&
    (!statementEntry || event.kind === "release-entered" ||
      typeof event.rhsSample !== "string" ||
      !/^[01xz]{1,4096}$/i.test(event.rhsSample) ||
      (!event.signal && !event.lhsUnavailable))
  )
    return false;
  if (event.targetValueAtEntry !== undefined &&
      (!statementEntry || !event.signal ||
        typeof event.targetValueAtEntry !== "string" || !/^[01xz]{1,4096}$/i.test(event.targetValueAtEntry)))
    return false;
  if (statementEntry) {
    const site = event.statementSite;
    const selection = event.statementSelection;
    if (selection !== undefined && (!event.signal || !validStatementSelection(selection))) return false;
    if (overrideEntry && !event.signal) return false;
    return (
      typeof event.statementId === "string" &&
      (/^(?:vcs|verilator)-\d+$/.test(event.statementId) || hashPattern.test(event.statementId)) &&
      !!site &&
      typeof site.file === "string" &&
      site.file.length > 0 &&
      site.file.length <= 4096 &&
      !site.file.includes("\0") &&
      Number.isSafeInteger(site.line) &&
      site.line > 0 &&
      (site.column === undefined || (Number.isSafeInteger(site.column) && site.column > 0)) &&
      (site.ambiguous === undefined || (event.lhsUnavailable && site.ambiguous === true)) &&
      (event.signal === undefined ||
        (typeof event.signal === "string" && !!event.signal)) &&
      (event.writeKind === "blocking" || event.writeKind === "nonblocking") &&
      event.processId === undefined &&
      event.value === undefined &&
      event.timing === undefined &&
      event.evaluationOrdinal === undefined &&
      event.replacementOrdinal === undefined &&
      event.externalSteps === undefined
    );
  }
  if (event.statementSite !== undefined || event.statementSelection !== undefined) return false;
  if (event.kind === "external-observation")
    return (
      typeof event.signal === "string" &&
      !!event.signal &&
      event.processId === undefined &&
      event.statementId === undefined &&
      event.value === undefined &&
      event.writeKind === undefined &&
      event.timing === undefined &&
      event.evaluationOrdinal === undefined &&
      event.replacementOrdinal === undefined &&
      (Array.isArray(event.externalSteps) &&
        event.externalSteps.length === 1 &&
        isExternalStep(event.externalSteps[0], event.tick) &&
        event.externalSteps[0].captured !== undefined ||
        isExternalWrite(event.externalWrite, event.tick))
    );
  if (event.kind === "signal-value-changed" || event.kind === "contention-sampled" || event.kind === "signal-forced" ||
      event.kind === "signal-released")
    return (
      typeof event.signal === "string" &&
      !!event.signal &&
      typeof event.value === "string" &&
      /^[01xz]+$/i.test(event.value) &&
      event.processId === undefined &&
      event.statementId === undefined &&
      event.writeKind === undefined &&
      event.timing === undefined &&
      event.evaluationOrdinal === undefined &&
      event.replacementOrdinal === undefined &&
      event.externalSteps === undefined
    );
  return (
    typeof event.processId === "string" &&
    event.processId.length > 0 &&
    (event.kind === "process-trigger" ||
      (typeof event.statementId === "string" &&
        event.statementId.length > 0)) &&
    (event.signal === undefined || typeof event.signal === "string") &&
    ((event.kind !== "assignment-evaluated" && !finishesEvaluation(event)) ||
      !!event.signal) &&
    (event.value === undefined ||
      (typeof event.value === "string" && /^[01xz]+$/i.test(event.value))) &&
    (event.externalSteps === undefined ||
      (event.kind === "assignment-evaluated" &&
        Array.isArray(event.externalSteps) &&
        event.externalSteps.length > 0 &&
        event.externalSteps.length <= 64 &&
        event.externalSteps.every((step) =>
          isExternalStep(step, event.tick),
        ))) &&
    (event.writeKind === undefined ||
      event.writeKind === "blocking" ||
      event.writeKind === "nonblocking" ||
      event.writeKind === "subroutineCall") &&
    (event.writeKind !== "subroutineCall" ||
      ((event.kind === "assignment-evaluated" ||
        event.kind === "assignment-committed" ||
        event.kind === "assignment-unobserved") &&
        event.timing === undefined &&
        event.targetRange === undefined)) &&
    (event.timing === undefined ||
      (event.kind === "assignment-committed" &&
        (event.timing === "end-of-slot" ||
          (event.timing === "simulator-commit" &&
            (event.writeKind === "nonblocking" ||
              event.writeKind === "blocking"))))) &&
    (event.kind === "assignment-superseded"
      ? event.writeKind === "nonblocking" &&
        event.value === undefined &&
        Number.isSafeInteger(event.replacementOrdinal) &&
        event.replacementOrdinal! > event.evaluationOrdinal! &&
        event.replacementOrdinal! < event.ordinal
      : event.replacementOrdinal === undefined) &&
    (event.kind !== "assignment-unobserved" ||
      ((event.writeKind === "blocking" ||
        event.writeKind === "nonblocking" ||
        event.writeKind === "subroutineCall") &&
        event.value === undefined)) &&
    (event.kind !== "assignment-no-target" ||
      ((event.writeKind === "nonblocking" || event.writeKind === "blocking") &&
        event.targetRange === undefined &&
        event.value === undefined)) &&
    (!finishesEvaluation(event) ||
      (Number.isSafeInteger(event.evaluationOrdinal) &&
        event.evaluationOrdinal! >= 0 &&
        event.evaluationOrdinal! < event.ordinal))
  );
}

type FileHash = { fingerprint: string; hash: Promise<string> };
const fileHashes = new Map<string, FileHash>();
// A large source inventory should never displace the waveform digest.
const sourceHashes = new Map<string, FileHash>();

function hashFingerprint(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

export async function waveformHash(file: string) {
  const filename = await realpath(file);
  const info = await stat(filename, { bigint: true });
  return checkedFileHash(filename, info, fileHashes, 32);
}

export function traceSourceHash(filename: string, info: BigIntStats) {
  return checkedFileHash(filename, info, sourceHashes, 4096);
}

async function checkedFileHash(
  filename: string,
  info: BigIntStats,
  hashes: Map<string, FileHash>,
  limit: number,
) {
  if (!info.isFile())
    throw Error("Expected a regular file for SHA-256 verification.");
  const fingerprint = hashFingerprint(info);
  const cached = hashes.get(filename);
  if (cached?.fingerprint === fingerprint) return cached.hash;
  const hash = (async () => {
    const handle = await open(filename);
    try {
      if (hashFingerprint(await handle.stat({ bigint: true })) !== fingerprint)
        throw Error("File changed before SHA-256 verification.");
      const digest = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false }))
        digest.update(chunk);
      if (
        hashFingerprint(await handle.stat({ bigint: true })) !== fingerprint ||
        hashFingerprint(await stat(filename, { bigint: true })) !== fingerprint
      )
        throw Error("File changed during SHA-256 verification.");
      return digest.digest("hex");
    } finally {
      await handle.close();
    }
  })();
  hashes.set(filename, { fingerprint, hash });
  if (hashes.size > limit) hashes.delete(hashes.keys().next().value!);
  try {
    return await hash;
  } catch (error) {
    if (hashes.get(filename)?.hash === hash) hashes.delete(filename);
    throw error;
  }
}

export async function fsdbContentHash(file: string) {
  const recording = await inspectFsdbRecording(file);
  if (!recording?.segmented) return waveformHash(file);
  const digest = createHash("sha256").update("virtual-fsdb-v1\0");
  for (const paths of [recording.manifests, recording.segments]) {
    digest.update(`${paths.length}:`);
    for (const member of paths) digest.update(await waveformHash(member));
  }
  await assertFsdbRecordingIdentity(file, recording.identity);
  return digest.digest("hex");
}

async function executionSourceIdentity(
  statement: SourceStatement,
): Promise<SourceIdentity> {
  if (!statement.sha256) return "unverified";
  try {
    if (!(await stat(statement.file)).isFile()) return "unverified";
    if ((await waveformHash(statement.file)) !== statement.sha256) return "changed";
    if (!statement.macro) return "matched";
    for (const definition of [statement.macro.definition, ...(statement.macro.wrapperDefinitions ?? [])]) {
      if (definition.file === statement.file && definition.sha256 === statement.sha256) continue;
      const identity = await executionSourceIdentity(definition);
      if (identity !== "matched") return identity;
    }
    return "matched";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "unverified";
  }
}

async function* executionLines(
  file: string,
  start: number,
  operation?: AbortSignal,
  digest?: Hash,
) {
  const stream = createReadStream(file, { start, signal: operation });
  const eventLimit = 4 * 1024 * 1024;
  // A header can carry 4096 wide startup values and driver masks. Retain
  // chunks until a line ends so a large header only needs one concatenation.
  const headerLimit = 64 * 1024 * 1024;
  let pending: Buffer[] = [];
  let length = 0;
  let offset = start;
  for await (const bytes of stream) {
    operation?.throwIfAborted();
    digest?.update(bytes);
    const block = bytes as Buffer;
    let from = 0;
    for (let end = block.indexOf(10); end >= 0; end = block.indexOf(10, from)) {
      length += end - from;
      if (length > (offset === 0 ? headerLimit : eventLimit))
        throw Error("Execution trace record is too large.");
      const line = pending.length
        ? Buffer.concat([...pending, block.subarray(from, end)], length).toString("utf8")
        : block.toString("utf8", from, end);
      offset += length + 1;
      yield { line, offset };
      if (pending.length) pending = [];
      length = 0;
      from = end + 1;
    }
    if (from < block.length) pending.push(block.subarray(from));
    length += block.length - from;
    if (length > (offset === 0 ? headerLimit : eventLimit))
      throw Error("Execution trace record is too large.");
  }
  if (length)
    yield { line: Buffer.concat(pending, length).toString("utf8"), offset: offset + length };
}

export function reconcileRecordedWordHistory(
  observation: Awaited<
    ReturnType<typeof readTraceObservations>
  >["observations"][number],
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  start: string,
  end: string,
  includeMatching = false,
) {
  if (
    recording.truncated ||
    recording.waveformMatch !== "verified" ||
    recording.observationCoverage?.status !== "complete"
  )
    return;
  return reconcileExecutionCallbacks(
    observation,
    recording.events,
    start,
    end,
    recording.start,
    includeMatching,
  );
}

export function reconcileExecutionCallbacks(
  observation: Awaited<
    ReturnType<typeof readTraceObservations>
  >["observations"][number],
  events: readonly ExecutionEvent[],
  start: string,
  end: string,
  captureStart = start,
  includeMatching = false,
) {
  if (observation.projected || observation.historyTruncated) return;
  const width = observation.width;
  const callbackSamples = events.flatMap((event) =>
    event.kind === "signal-value-changed" && BigInt(event.tick) <= BigInt(end)
      ? [
          {
            tick: event.tick,
            value: normalizeBits(event.value, width),
            ordinal: event.ordinal,
          },
        ]
      : [],
  );
  if (
    !callbackSamples.length ||
    callbackSamples.some(({ value }) => value === undefined)
  )
    return;
  const initial = callbackSamples.findLast(
    ({ tick }) => BigInt(tick) < BigInt(start),
  );
  const history = callbackSamples.filter(
    ({ tick }) => BigInt(tick) >= BigInt(start),
  );
  const firstWaveformSample = observation.history[0];
  const seed =
    !observation.initial &&
    firstWaveformSample?.tick === start &&
    history[0]?.tick !== start
      ? firstWaveformSample
      : undefined;
  const normalizedInitial = normalizeBits(
    observation.initial?.value ?? seed?.value,
    width,
  );
  if (
    (initial && initial.value !== normalizedInitial) ||
    (!initial && observation.initial && captureStart !== start)
  )
    return;
  const waveform = observation.history.map(({ tick, value }) => ({
    tick,
    value: normalizeBits(value, width),
  }));
  if (waveform.some(({ value }) => value === undefined)) return;

  function slotChanges<T extends { tick: string; value?: string }>(
    samples: T[],
  ) {
    const slots = new Map<string, T[]>();
    let prior = normalizedInitial;
    for (const sample of samples) {
      const { tick, value } = sample;
      if (value === prior) continue;
      const changes = slots.get(tick) ?? [];
      changes.push(sample);
      slots.set(tick, changes);
      prior = value;
    }
    return slots;
  }
  const recordedChanges = slotChanges(history);
  const dumpedChanges = slotChanges(waveform);
  const restoredTicks = new Set<string>();
  const ticks = [
    ...new Set([...recordedChanges.keys(), ...dumpedChanges.keys()]),
  ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  let prior = normalizedInitial;
  for (const tick of ticks) {
    const recorded = recordedChanges.get(tick) ?? [];
    const dumped = dumpedChanges.get(tick) ?? [];
    const finalValue = recorded.at(-1)?.value ?? prior;
    if (finalValue !== (dumped.at(-1)?.value ?? prior)) return;
    let index = 0;
    // Some readers keep a subset of a slot's changes. Each retained transition
    // must be present in the same order before adding any missing callbacks.
    for (const { value } of dumped) {
      const match = recorded.findIndex(
        (sample, offset) => offset >= index && sample.value === value,
      );
      if (match < 0) return;
      index = match + 1;
    }
    if (recorded.length > dumped.length) restoredTicks.add(tick);
    prior = finalValue;
  }
  if (!restoredTicks.size && !includeMatching) return;
  const changes = new Map(
    [...recordedChanges].map(([tick, samples]) => [
      tick,
      samples
        .filter(
          (sample) => sample !== history[0] || normalizedInitial !== undefined,
        )
        .map(({ ordinal, value }) => ({ ordinal, value: value! })),
    ]),
  );
  return {
    history: [
      ...(seed ? [seed] : []),
      ...history.map(({ tick, value }) => ({ tick, value })),
    ],
    // changes omits the first observation when it establishes the baseline.
    // Memory-image comparisons also need that first callback (often a fill).
    initialCallbacks: includeMatching && start === "0" && captureStart === "0" &&
      normalizedInitial === undefined
      ? recordedChanges.get("0")?.map(({ ordinal, value }) => ({ ordinal, value: value! }))
      : undefined,
    changes,
    restoredTicks,
    initialValue: normalizedInitial,
  };
}

function applyWholeCommit(
  { targetRange, value }: ExecutionEvent,
  width: number,
  layout?: readonly [number, number],
  previous?: string,
) {
  if (!targetRange) return normalizeBits(value, width);
  if (!layout || !previous || !value || !rangeWithin(targetRange, layout))
    return;
  const offset = Math.abs(targetRange[0] - layout[0]);
  return (
    previous.slice(0, offset) +
    value.toLowerCase() +
    previous.slice(offset + value.length)
  );
}

function committedHistoryMatches(
  observation: Awaited<
    ReturnType<typeof readTraceObservations>
  >["observations"][number],
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  refined: NonNullable<ReturnType<typeof reconcileRecordedWordHistory>>,
) {
  const outcomes = recording.events.filter(
    ({ tick, kind }) =>
      refined.restoredTicks.has(tick) &&
      (kind === "assignment-committed" || kind === "assignment-unobserved"),
  );
  if (!outcomes.some(({ kind }) => kind === "assignment-committed"))
    return true;
  if (!recording.coverage || !hasWriteEventCoverage(recording.coverage))
    return false;
  const sampled = new Map<string, string | undefined>();
  let previous = refined.initialValue;
  for (const { tick, value } of refined.history) {
    if (!sampled.has(tick)) sampled.set(tick, previous);
    previous = normalizeBits(value, observation.width);
  }
  const mixedTicks = new Set(
    outcomes
      .filter(({ kind }) => kind === "assignment-unobserved")
      .map(({ tick }) => tick),
  );
  const callbacks = new Map(
    recording.events
      .filter(({ kind }) => kind === "signal-value-changed")
      .map((event) => [event.ordinal, event]),
  );
  const anchored = new Set<number>();
  const observed = new Map<string, string[]>();
  for (const event of outcomes) {
    const mixed = mixedTicks.has(event.tick);
    if (mixed && event.kind === "assignment-unobserved") continue;
    if (mixed || event.valueChangeOrdinal !== undefined) {
      const changes = refined.changes.get(event.tick) ?? [];
      const callback = callbacks.get(event.valueChangeOrdinal!);
      const index = callback
        ? changes.findIndex(({ ordinal }) => ordinal === callback.ordinal)
        : -1;
      if (
        index < 0 ||
        !callback ||
        anchored.has(callback.ordinal) ||
        !callbackCommitMatches(
          event,
          callback,
          changes[index - 1]?.value ?? sampled.get(event.tick),
          observation.range,
        )
      )
        return false;
      anchored.add(callback.ordinal);
      if (mixed) continue;
    }
    if (
      event.kind !== "assignment-committed" ||
      (event.writeKind === "nonblocking" && event.timing !== "simulator-commit")
    )
      return false;
    const prior = sampled.get(event.tick);
    if (prior === undefined) return false;
    const value = applyWholeCommit(
      event,
      observation.width,
      observation.range,
      prior,
    );
    if (value === undefined) return false;
    sampled.set(event.tick, value);
    if (value === prior) continue;
    const values = observed.get(event.tick) ?? [];
    values.push(value);
    observed.set(event.tick, values);
  }
  return [...new Set(outcomes.map(({ tick }) => tick))].every((tick) => {
    if (mixedTicks.has(tick)) return true;
    const reconstructed = observed.get(tick) ?? [];
    const recorded = refined.changes.get(tick) ?? [];
    return (
      reconstructed.length === recorded.length &&
      recorded.every(({ value }, index) => value === reconstructed[index])
    );
  });
}

interface CallbackSlot {
  before: string;
  callbacks: { ordinal: number; value: string }[];
}

export function projectedCallbackChanges(
  slot: CallbackSlot,
  bit?: number,
  range?: readonly [number, number],
) {
  if (bit === undefined) return slot.callbacks;
  if (!range) return [];
  let prior = sliceTraceBits(slot.before, range, bit, bit);
  if (prior === undefined) return [];
  return slot.callbacks.flatMap(({ ordinal, value }) => {
    const next = sliceTraceBits(value, range, bit, bit);
    const changed = next !== undefined && next !== prior;
    prior = next;
    return changed ? [{ ordinal, value: next }] : [];
  });
}

export function restoreRecordedWordHistories(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  recordings: ReadonlyMap<number, Awaited<ReturnType<typeof readExecutionEvidence>>>,
) {
  return restoreWordHistories(evidence, whole => {
    const recording = recordings.get(whole.signal);
    return recording && reconcileRecordedWordHistory(
      whole, recording, evidence.historyStart, evidence.historyEnd, true,
    );
  });
}

export function restoreLiveWordHistories(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  streams: ReadonlyMap<number, readonly ExecutionEvent[]>,
) {
  return restoreWordHistories(evidence, whole => {
    const events = streams.get(whole.signal);
    return events && reconcileExecutionCallbacks(
      whole, events, evidence.historyStart, evidence.historyEnd, evidence.historyStart, true,
    );
  });
}

function restoreWordHistories(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  reconcile: (whole: typeof evidence.observations[number]) => ReturnType<typeof reconcileExecutionCallbacks>,
) {
  type History = NonNullable<ReturnType<typeof reconcileExecutionCallbacks>>;
  const changes = new Map<number, Map<string, CallbackSlot>>();
  const initialCallbacks = new Map<number, NonNullable<History["initialCallbacks"]>>();
  const restored = restoreSignalHistory(evidence, whole => {
    const refined = reconcile(whole);
    if (!refined) return;
    if (refined.initialCallbacks?.length)
      initialCallbacks.set(whole.signal, refined.initialCallbacks);
    let before = refined.initialValue ?? refined.history[0]?.value;
    const slots = new Map<string, CallbackSlot>();
    for (const [tick, callbacks] of refined.changes) {
      if (before !== undefined && callbacks.length)
        slots.set(tick, { before, callbacks });
      before = callbacks.at(-1)?.value ?? before;
    }
    if (slots.size) changes.set(whole.signal, slots);
    if (refined.restoredTicks.size) return refined;
  });
  return { restored, changes, initialCallbacks };
}

export function restoreRecordedSignalHistory(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  recordings: ReadonlyMap<
    number,
    Awaited<ReturnType<typeof readExecutionEvidence>>
  >,
) {
  return restoreSignalHistory(evidence, (whole) => {
    const recording = recordings.get(whole.signal);
    const refined =
      recording &&
      reconcileRecordedWordHistory(
        whole,
        recording,
        evidence.historyStart,
        evidence.historyEnd,
      );
    return recording &&
      refined &&
      committedHistoryMatches(whole, recording, refined)
      ? refined
      : undefined;
  });
}

export function restoreLiveSignalHistory(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  streams: ReadonlyMap<number, readonly ExecutionEvent[]>,
) {
  return restoreSignalHistory(evidence, (whole) => {
    const events = streams.get(whole.signal);
    return (
      events &&
      reconcileExecutionCallbacks(
        whole,
        events,
        evidence.historyStart,
        evidence.historyEnd,
      )
    );
  });
}

export function restoreLiveCommitHistory(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  histories: ReadonlyMap<number, LiveCommitHistory>,
) {
  return restoreSignalHistory(evidence, (whole) => histories.get(whole.signal));
}

function restoreSignalHistory(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  reconcile: (
    observation: Awaited<
      ReturnType<typeof readTraceObservations>
    >["observations"][number],
  ) => { history: LiveCommitHistory["history"] } | undefined,
) {
  let wholeRoot = evidence.wholeRoot;
  let restored = false;
  const observations = evidence.observations.map((item) => {
    const whole = item.projected ? wholeRoot : item;
    const bit = item.bit;
    if (
      !whole ||
      whole.signal !== item.signal ||
      item.status !== "observed" ||
      item.historyTruncated ||
      item.historyLimitedToTransition ||
      (item.projected && (bit === undefined || item.width !== 1))
    )
      return item;
    const refined = reconcile(whole);
    if (!refined) return item;
    function withHistory(
      observation: typeof item,
      history: typeof refined.history,
    ) {
      const cursor = observation.cursorSamples;
      return {
        ...observation,
        history,
        ...(cursor &&
          !cursor.truncated &&
          evidence.historyEnd === evidence.tick && {
            cursorSamples: {
              ...cursor,
              events: history.filter(({ tick }) => tick === evidence.tick),
            },
          }),
      };
    }
    if (!item.projected || bit === undefined) {
      restored = true;
      return withHistory(item, refined.history);
    }
    const projected = refined.history.map(({ tick, value }) => ({
      tick,
      value: value && sliceTraceBits(value, whole.range, bit, bit),
    }));
    if (projected.some(({ value }) => value === undefined)) return item;
    wholeRoot = withHistory(whole, refined.history);
    restored = true;
    return withHistory(item, projected);
  });
  return restored ? { ...evidence, observations, wholeRoot } : undefined;
}

export async function attachRecordedTaskTransfers(
  filename: string,
  waveform: string,
  scale: string,
  tick: string,
  trace: VideTrace,
  graph: ReturnType<typeof buildTemporalTrace>,
  dirtySources: ReadonlySet<string>,
  operation?: AbortSignal,
) {
  const file = await realpath(filename);
  const fingerprint = hashFingerprint(await stat(file, { bigint: true }));
  const end = BigInt(tick);
  let header: ExecutionHeader | undefined;
  let ordinal = 0;
  let lastTick = 0n;
  let complete = false;
  const events = new Map<number, ExecutionEvent>();
  const callbacks = new Map<string, ExecutionEvent[]>();
  const probes = new Set<string>();
  let callbackInstance = "";
  let callbackSignal = "";
  let retained = 0;
  for await (const { line } of executionLines(file, 0, operation)) {
    if (!line.trim()) continue;
    const data = JSON.parse(line);
    if (!header) {
      if (!isHeader(data)) throw Error("Unsupported execution trace header.");
      if (!data.taskTransferProbes) return;
      header = data;
      if (
        header.scale !== scale ||
        header.waveformSha256 !== (await waveformHash(waveform))
      )
        throw new ExecutionRecordingIdentityError(
          "Execution task recording does not match the waveform.",
        );
      const config = data.taskTransferProbes;
      for (const id of [
        config.input,
        config.inputIndex,
        config.write,
        config.writeIndex,
      ])
        probes.add(id);
      callbackInstance = config.instance + "." + config.signal.split(".")[0];
      callbackSignal = config.signal.split(".")[1];
      if (
        !header.observationCoverage?.signals.some(
          ({ instance, signal }) =>
            instance === callbackInstance && signal === callbackSignal,
        )
      )
        return;
      continue;
    }
    if (data?.type === "end") {
      complete =
        data.eventCount === ordinal &&
        typeof data.tick === "string" &&
        tickPattern.test(data.tick) &&
        BigInt(data.tick) >= lastTick &&
        BigInt(data.tick) >= end;
      break;
    }
    if (
      !isExecutionEvent(data) ||
      data.ordinal !== ordinal++ ||
      BigInt(data.tick) < lastTick
    )
      return;
    lastTick = BigInt(data.tick);
    if (lastTick > end) {
      complete = true;
      break;
    }
    const config = header.taskTransferProbes!;
    if (
      data.kind === "signal-value-changed" &&
      data.instance === callbackInstance &&
      data.signal === callbackSignal
    ) {
      const samples = callbacks.get(data.tick) ?? [];
      samples.push(data);
      callbacks.set(data.tick, samples);
      retained++;
    }
    if (
      data.instance === config.instance &&
      (probes.has(data.statementId ?? "") ||
        data.externalSteps?.some((step) =>
          config.fileReads.includes(step.statementId),
        ) ||
        (data.evaluationOrdinal !== undefined &&
          events.has(data.evaluationOrdinal)))
    ) {
      events.set(data.ordinal, data);
      retained++;
    }
    if (retained > 32768) return;
  }
  if (
    !header?.taskTransferProbes ||
    !complete ||
    fingerprint !== hashFingerprint(await stat(file, { bigint: true }))
  )
    return;
  const config = header.taskTransferProbes;
  const sources = new Map<string, Promise<ResolvedSource | undefined>>();
  function resolveSource(id: string) {
    let pending = sources.get(id);
    if (!pending) {
      pending = (async () => {
        const mapping = header!.statements[id];
        if (!mapping) return;
        const source = sourcePaths(mapping, file);
        if (
          !dirtySources.has(source.file) &&
          (await executionSourceIdentity(source)) === "matched"
        )
          return { ...source, identity: "matched" as const };
      })();
      sources.set(id, pending);
    }
    return pending;
  }
  const [
    inputSource,
    writeSource,
    inputIndexSource,
    writeIndexSource,
    ...readSources
  ] = await Promise.all(
    [
      config.input,
      config.write,
      config.inputIndex,
      config.writeIndex,
      ...config.fileReads,
    ].map(resolveSource),
  );
  if (
    !inputSource ||
    !writeSource ||
    !inputIndexSource ||
    !writeIndexSource ||
    readSources.some((source) => !source)
  )
    return;
  const field = graph.recordedFieldSignals?.find(
    ({ instance, name }) =>
      instance === config.instance && name === config.signal,
  );
  if (!field) return;
  function containsSource(
    location: VideTrace["assignments"][number]["location"],
    source: ResolvedSource,
  ) {
    const { start, end } = location.range;
    return (
      location.uri.startsWith("file:") &&
      fileURLToPath(location.uri) === source.file &&
      start.line === source.line - 1 &&
      start.character <= source.column - 1 &&
      (!end || end.line > start.line || end.character > source.column - 1)
    );
  }
  const writers = trace.assignments.filter(
    (assignment) =>
      assignment.instance === config.instance &&
      assignment.kind === "blocking" &&
      assignment.targetField?.signal === field.signal &&
      assignment.targetField.field === field.field &&
      assignment.fieldValue?.op === "signal" &&
      containsSource(assignment.location, writeSource),
  );
  const formal =
    writers.length === 1 && writers[0].fieldValue?.op === "signal"
      ? writers[0].fieldValue.args
      : undefined;
  if (
    formal === undefined ||
    !trace.assignments.some(
      (assignment) =>
        assignment.kind === "taskInput" &&
        assignment.instance === config.instance &&
        assignment.targets.includes(formal) &&
        containsSource(assignment.location, inputSource),
    )
  )
    return;

  function collect(statement: string, marker: string) {
    const transfers = new Map<
      number,
      { commit: ExecutionEvent; evaluation: ExecutionEvent } | null
    >();
    for (const commit of events.values()) {
      if (
        commit.statementId !== statement ||
        commit.kind !== "assignment-committed"
      )
        continue;
      const evaluation = events.get(commit.evaluationOrdinal ?? -1);
      const indexEvaluation = events.get(commit.ordinal + 1);
      const indexCommit = events.get(commit.ordinal + 2);
      if (
        evaluation?.kind !== "assignment-evaluated" ||
        evaluation.statementId !== statement ||
        evaluation.tick !== commit.tick ||
        !evaluation.value ||
        evaluation.value !== commit.value ||
        indexEvaluation?.kind !== "assignment-evaluated" ||
        indexEvaluation.statementId !== marker ||
        indexCommit?.kind !== "assignment-committed" ||
        indexCommit.statementId !== marker ||
        indexCommit.evaluationOrdinal !== indexEvaluation.ordinal ||
        indexEvaluation.tick !== commit.tick ||
        indexCommit.tick !== commit.tick ||
        !indexCommit.value ||
        indexEvaluation.value !== indexCommit.value ||
        !/^[01]{1,32}$/.test(indexCommit.value)
      )
        continue;
      const index = Number.parseInt(indexCommit.value, 2);
      transfers.set(
        index,
        transfers.has(index) ? null : { commit, evaluation },
      );
    }
    return transfers;
  }
  const inputs = collect(config.input, config.inputIndex);
  const writes = collect(config.write, config.writeIndex);
  const outcomes = new Map<number, ExecutionEvent | null>();
  for (const event of events.values()) {
    if (!finishesEvaluation(event) || event.evaluationOrdinal === undefined)
      continue;
    const evaluation = event.evaluationOrdinal;
    outcomes.set(evaluation, outcomes.has(evaluation) ? null : event);
  }
  const bytes = new Map<
    number,
    {
      step: RecordedTaskTransfer["reads"][number];
      commitOrdinal: number;
    } | null
  >();
  for (const event of events.values()) {
    if (event.kind !== "assignment-evaluated") continue;
    const commit = outcomes.get(event.ordinal);
    if (
      commit?.kind !== "assignment-committed" ||
      commit.statementId !== event.statementId ||
      commit.processId !== event.processId ||
      commit.signal !== event.signal ||
      commit.tick !== event.tick ||
      commit.value !== event.value
    )
      continue;
    for (const step of event.externalSteps ?? []) {
      const source = readSources[config.fileReads.indexOf(step.statementId)];
      if (!source || !step.value || !/^[01]{8}$/.test(step.value)) continue;
      const offset = Number(
        /^\$fgetc at byte (\d+)$/.exec(step.operation)?.[1],
      );
      if (Number.isSafeInteger(offset))
        bytes.set(
          offset,
          bytes.has(offset)
            ? null
            : {
                step: {
                  ...step,
                  tick: event.tick,
                  ordinal: event.ordinal,
                  source,
                },
                commitOrdinal: commit.ordinal,
              },
        );
    }
  }
  const transfersByCallback = new Map<number, RecordedTaskTransfer | null>();
  for (const [index, write] of writes) {
    const input = inputs.get(index);
    const value = input?.evaluation.value;
    if (
      !write ||
      !input ||
      !value ||
      value !== write.evaluation.value ||
      input.commit.ordinal >= write.evaluation.ordinal ||
      value.length % 8 ||
      index < value.length / 8
    )
      continue;
    const samples = callbacks.get(write.commit.tick);
    const callback = samples?.filter(
      ({ ordinal, value: observed }) =>
        ordinal > write.evaluation.ordinal &&
        ordinal < write.commit.ordinal &&
        normalizeBits(observed, value.length) === value,
    );
    if (callback?.length !== 1) continue;
    const byteWrites = Array.from({ length: value.length / 8 }, (_, lane) =>
      bytes.get(index - value.length / 8 + lane),
    );
    if (
      byteWrites.some(
        (read) => !read || read.commitOrdinal >= input.evaluation.ordinal,
      )
    )
      continue;
    const reads = byteWrites.flatMap((read) => (read ? [read.step] : []));
    if (
      [...reads]
        .reverse()
        .map((read) => read.value)
        .join("") !== value
    )
      continue;
    const callbackOrdinal = callback[0].ordinal;
    transfersByCallback.set(
      callbackOrdinal,
      transfersByCallback.has(callbackOrdinal)
        ? null
        : {
            index,
            input: {
              tick: input.commit.tick,
              ordinal: input.commit.ordinal,
              source: inputSource,
            },
            write: {
              tick: write.commit.tick,
              ordinal: write.commit.ordinal,
              source: writeSource,
            },
            reads,
          },
    );
  }
  for (const node of graph.nodes) {
    if (node.signal !== field.id || node.bit !== undefined || node.sampleOnly || node.unorderedMembers)
      continue;
    const samples = callbacks.get(node.tick);
    if (!samples || (node.orderAtTick === undefined && samples.length !== 1))
      continue;
    const callback = samples[(node.orderAtTick ?? 1) - 1];
    if (
      !callback?.value ||
      normalizeBits(node.value, callback.value.length) !== callback.value
    )
      continue;
    const transfer = transfersByCallback.get(callback.ordinal);
    if (transfer) node.recordedTaskTransfer = transfer;
  }
}

export async function readExecutionEvidence(
  filename: string,
  waveform: string | undefined,
  scale: string | undefined,
  instance: string,
  signal: string,
  start: string,
  end: string,
  limit = 256,
  operation?: AbortSignal,
) {
  const [evidence] = await readExecutionEvidenceBatch(
    filename,
    waveform,
    scale,
    [{ instance, signal }],
    start,
    end,
    limit,
    operation,
  );
  return evidence;
}

export type ExecutionSlotReader = {
  register(observed: ReadonlyMap<string, ObservedExecutionSignal>): void;
  change(instance: string, signal: string, tick: string, value: string): void;
};

export async function readExecutionEvidenceBatch(
  filename: string,
  waveform: string | undefined,
  scale: string | undefined,
  targets: readonly ReplayTarget[],
  start: string,
  end: string,
  limit = 256,
  operation?: AbortSignal,
  verifyOverridePrefix = false,
  slots?: ExecutionSlotReader,
) {
  operation?.throwIfAborted();
  if (
    !tickPattern.test(start) ||
    !tickPattern.test(end) ||
    BigInt(start) > BigInt(end)
  ) {
    throw Error("Invalid execution trace tick window.");
  }
  const source = await realpath(filename);
  const sourceDirectory = path.dirname(path.resolve(filename));
  const info = await stat(source, { bigint: true });
  if (!info.isFile()) throw Error("Execution trace must be a regular file.");
  const lower = BigInt(start);
  const upper = BigInt(end);
  const fingerprint = hashFingerprint(info);
  const indexKey = JSON.stringify([source, targets]);
  const remembered = replayIndex.get(indexKey);
  const stored =
    remembered?.fingerprint === fingerprint
      ? remembered
      : lower > 0n && info.size >= 256n * 1024n
        ? await loadReplayIndex(indexKey, fingerprint, info.size, targets)
        : undefined;
  if (stored) rememberReplayIndex(indexKey, stored);
  operation?.throwIfAborted();
  // A checkpoint summarizes committed writes, but cannot rule out an older
  // force on a net. Scan the prefix without materializing its value changes.
  const checkpoint =
    !verifyOverridePrefix && stored?.fingerprint === fingerprint
      ? stored.checkpoints.findLast((entry) => entry.tick < lower)
      : undefined;
  const cached = checkpoint ? undefined : probeReplayWindow(source, fingerprint, targets, upper);
  let prefix: ProbePrefix | undefined;
  const checkpoints: ReplayCheckpoint[] = [];
  let indexedOffset = checkpoint?.offset ?? 0;
  let header = checkpoint ? stored?.header : cached?.header;
  let lastTick = checkpoint?.tick ?? -1n;
  let lastOrdinal = checkpoint?.ordinal ?? -1;
  let checkedThrough = cached?.checkedThrough;
  let contiguous = checkpoint?.contiguous ?? true;
  let priorOverride = false;
  const signals: ReplaySignal[] = targets.map((target, index) => ({
    target,
    latestCommit: checkpoint?.signals[index]?.latestCommit,
    lastUnobservedOrdinal: checkpoint?.signals[index]?.lastUnobservedOrdinal,
    unexpectedWriters: new Set(checkpoint?.signals[index]?.unexpectedWriters),
    cursorWriters: new Set(),
    events: [],
    evaluations: new Map(),
    truncated: false,
  }));
  const index = indexExecutionTargets(signals, (event, { target }) =>
    !!(event.lhsUnavailable && header?.statementScopes?.includes(event.instance)) &&
    matchesNativeStatementSite(event, target.statementSites ?? [], sourceDirectory));
  let observedSignals = cached?.observedSignals;
  const verifyHeader = async (data: ExecutionHeader) => {
    observedSignals ??=
      data.observationCoverage &&
      new Map(data.observationCoverage.signals.map(signal => [executionSignalKey(signal), signal]));
    if (scale !== undefined && data.scale !== scale)
      throw new ExecutionRecordingIdentityError(
        "Execution trace uses a different waveform time unit.",
      );
    if (waveform && data.waveformSha256 !== (await waveformHash(waveform)))
      throw new ExecutionRecordingIdentityError(
        "Execution trace waveform hash mismatch.",
      );
    if (slots) {
      if (!waveform || data.observationCoverage?.start !== "0" || lower !== 0n)
        throw Error("Recorded observations require a matching waveform and VPI watches from tick 0.");
      slots.register(observedSignals!);
      return;
    }
    const entries = Array.isArray(data.coverage)
      ? data.coverage
      : data.coverage
        ? [data.coverage]
        : [];
    for (const entry of entries)
      for (const signal of index.forSignal(entry) ?? []) signal.coverage = entry;
  };
  if (header) await verifyHeader(header);
  const addCheckpoint = (offset: number) => {
    if (
      cached ||
      offset - indexedOffset < 256 * 1024 ||
      signals.some(({ evaluations }) => evaluations.size)
    )
      return;
    indexedOffset = offset;
    checkpoints.push({
      offset,
      tick: lastTick,
      ordinal: lastOrdinal,
      contiguous,
      signals: signals.map(
        ({ latestCommit, lastUnobservedOrdinal, unexpectedWriters }) => ({
          latestCommit,
          lastUnobservedOrdinal,
          unexpectedWriters: [...unexpectedWriters],
        }),
      ),
    });
    if (checkpoints.length > 128) checkpoints.shift();
  };
  for await (const { line, offset } of cached?.rows ?? executionLines(
    source,
    indexedOffset,
    operation,
  )) {
    if (!line.trim()) continue;
    const data: unknown = JSON.parse(line);
    if (!header) {
      if (!isHeader(data)) throw Error("Unsupported execution trace header.");
      header = data;
      await verifyHeader(data);
      if (observedSignals && !header.coverage)
        prefix = new ProbePrefix(header, observedSignals);
      continue;
    }
    if (
      data &&
      typeof data === "object" &&
      "type" in data &&
      data.type === "end"
    ) {
      if (
        !("tick" in data) ||
        typeof data.tick !== "string" ||
        !tickPattern.test(data.tick) ||
        !("eventCount" in data) ||
        typeof data.eventCount !== "number" ||
        !Number.isSafeInteger(data.eventCount) ||
        data.eventCount < lastOrdinal + 1 ||
        BigInt(data.tick) < lastTick
      )
        throw Error("Invalid execution trace completion record.");
      contiguous &&= data.eventCount === lastOrdinal + 1;
      checkedThrough = BigInt(data.tick);
      break;
    }
    if (!isExecutionEvent(data)) throw Error("Invalid execution event.");
    const tick = BigInt(data.tick);
    if ((data.kind === "signal-value-changed" || data.kind === "contention-sampled") && observedSignals) {
      const key = executionSignalKey({ instance: data.instance, signal: data.signal });
      const observed = observedSignals.get(key);
      if (!observed || tick < BigInt(header.observationCoverage.start))
        throw Error("Value-change callback is outside its declared observation coverage.");
      if (observed.width !== undefined && data.value?.length !== observed.width)
        throw Error("Value-change callback width differs from the registered signal.");
      if (observed.driverChangeMask && !matchesDriverChangeMask(data, observed.driverChangeMask))
        throw Error("Driver callback does not match the registered signal bits.");
    }
    if (tick < lastTick || data.ordinal <= lastOrdinal)
      throw Error("Execution events are out of order.");
    // A cached projection omits unrelated ordinals. Their continuity was
    // verified on the complete source prefix before it was published.
    if (!cached) contiguous &&= data.ordinal === lastOrdinal + 1;
    if (tick > upper) {
      checkedThrough = tick - 1n;
      break;
    }
    lastTick = tick;
    lastOrdinal = data.ordinal;
    if (prefix && !prefix.append(data, tick, line, offset)) prefix = undefined;
    if (slots) {
      // Slot projection consumes the validated prefix, independent of the
      // per-target event cap used for the subsequent attribution query.
      if (data.kind === "signal-value-changed")
        slots.change(data.instance, data.signal!, data.tick, data.value!);
      continue;
    }
    // Keep the root stream and the outcomes or callbacks for reachable signals.
    const relevant = index.forEvent(data)?.filter(
      (signal) =>
        signal === signals[0] ||
        data.kind === "signal-value-changed" ||
        data.kind === "signal-forced" ||
        data.kind === "signal-released" ||
        data.kind === "force-entered" ||
        data.kind === "release-entered" ||
        data.kind === "assignment-entered" ||
        data.kind === "external-observation" ||
        (signal.coverage &&
          (data.signal !== undefined ||
            signal.coverage.writers.includes(data.processId))),
    );
    if (!relevant?.length) {
      addCheckpoint(offset);
      continue;
    }
    const sources = header.statements;
    const resolveSource = (statementId: string): ResolvedSource => {
      if (!Object.hasOwn(sources, statementId))
        throw Error("Execution event has no statement source mapping.");
      const statement = sources[statementId];
      return sourcePaths(statement, source);
    };
    const recordedEvent: ResolvedEvent = {
      ...data,
      source:
        data.statementId && data.kind !== "assignment-entered" &&
          data.kind !== "force-entered" && data.kind !== "release-entered"
          ? resolveSource(data.statementId)
          : undefined,
      ...(data.externalSteps
        ? {
            resolvedExternalSteps: data.externalSteps.map((step) => ({
              ...step,
              source: resolveSource(step.statementId),
            })),
          }
        : {}),
    };
    for (const signal of relevant) {
      const {
        coverage,
        cursorWriters,
        events,
        evaluations,
        unexpectedWriters,
      } = signal;
      if (
        coverage &&
        tick >= BigInt(coverage.start) &&
        (data.kind === "assignment-evaluated" || finishesEvaluation(data)) &&
        !coverage.writers.includes(data.processId)
      )
        unexpectedWriters.add(data.processId);
      if (data.kind === "assignment-evaluated") {
        evaluations.set(data.ordinal, data);
        if (evaluations.size > 4096)
          throw Error("Too many pending execution evaluations for one signal.");
      } else if (finishesEvaluation(data)) {
        const evaluation = evaluations.get(data.evaluationOrdinal!);
        const expectedRange = data.attemptedTargetRange ?? data.targetRange;
        const expectedValue = evaluatedCommitValue(data, evaluation?.value);
        if (data.kind === "assignment-superseded") {
          const replacement = evaluations.get(data.replacementOrdinal!);
          if (
            (replacement &&
              (replacement.writeKind !== "nonblocking" ||
                replacement.signal !== data.signal ||
                replacement.tick !== data.tick)) ||
            (!replacement && contiguous)
          )
            throw Error(
              "Execution overwrite has no matching replacement evaluation.",
            );
        }
        if (
          evaluation &&
          (evaluation.statementId !== data.statementId ||
            evaluation.processId !== data.processId ||
            evaluation.signal !== data.signal ||
            evaluation.writeKind !== data.writeKind ||
            evaluation.targetRange?.[0] !== expectedRange?.[0] ||
            evaluation.targetRange?.[1] !== expectedRange?.[1] ||
            (data.attemptedTargetRange !== undefined &&
              (expectedValue === undefined || evaluation.tick !== data.tick)) ||
            ((data.writeKind === "blocking" ||
              data.writeKind === "subroutineCall" ||
              data.kind === "assignment-no-target") &&
              evaluation.tick !== data.tick) ||
            (data.value !== undefined &&
              expectedValue !== undefined &&
              data.value.toLowerCase() !== expectedValue.toLowerCase()))
        ) {
          throw Error("Execution outcome does not match its evaluation.");
        }
        if (!evaluation && contiguous)
          throw Error(
            "Execution outcome cannot be associated with its evaluation.",
          );
        evaluations.delete(data.evaluationOrdinal!);
        if (data.kind === "assignment-committed")
          signal.latestCommit = recordedEvent;
        if (
          data.kind === "assignment-unobserved" &&
          coverage &&
          tick >= BigInt(coverage.start)
        ) {
          signal.lastUnobservedOrdinal = data.ordinal;
          if (tick >= lower) signal.unobservedInWindow = true;
        }
      }
      if (tick === upper && data.kind === "process-trigger")
        cursorWriters.add(data.processId);
      if (tick < lower) {
        if (verifyOverridePrefix && signal === signals[0] &&
            (data.kind === "signal-forced" || data.kind === "signal-released"))
          priorOverride = true;
        continue;
      }
      if (events.length >= (signal.target.eventLimit ?? limit)) {
        signal.truncated = true;
        continue;
      }
      events.push(recordedEvent);
    }
    addCheckpoint(offset);
  }
  operation?.throwIfAborted();
  if (!header) throw Error("Execution trace is empty.");
  if (hashFingerprint(await stat(source, { bigint: true })) !== fingerprint)
    throw Error("Execution recording changed during playback.");
  operation?.throwIfAborted();
  if (prefix && contiguous && checkedThrough !== undefined && checkedThrough >= upper)
    prefix.remember(source, fingerprint, checkedThrough);
  if (slots) {
    if (!contiguous) throw Error("Incomplete VPI history: missing event ordinals.");
    if (checkedThrough === undefined || checkedThrough < upper)
      throw Error("Incomplete VPI history: recording ends before the requested tick.");
    return [];
  }
  if (checkpoints.length) {
    const current = replayIndex.get(indexKey);
    const merged = new Map(
      (current?.fingerprint === fingerprint ? current.checkpoints : []).map(
        (entry) => [entry.offset, entry],
      ),
    );
    for (const entry of checkpoints) merged.set(entry.offset, entry);
    const entry = {
      fingerprint,
      header,
      checkpoints: [...merged.values()]
        .sort((a, b) => a.offset - b.offset)
        .slice(-128),
    };
    rememberReplayIndex(indexKey, entry);
    await writeReplayCache(indexKey, {
      ...entry,
      checkpoints: entry.checkpoints.map((item) => ({
        ...item,
        tick: item.tick.toString(),
      })),
    });
  }
  const sourceIdentities = new Map<string, Promise<SourceIdentity>>();
  operation?.throwIfAborted();
  const buildId = header.buildId;
  const scaleOfRecording = header.scale;
  const results = await Promise.all(
    signals.map(async (signal) => {
      const {
        coverage,
        cursorWriters,
        events,
        evaluations,
        latestCommit,
        truncated,
        unexpectedWriters,
      } = signal;
      const gaps = [];
      if (!coverage) gaps.push("coverageUndeclared");
      if (coverage && BigInt(coverage.start) > upper)
        gaps.push("outsideCoverage");
      if (checkedThrough === undefined || checkedThrough < upper)
        gaps.push("recordingEndsBeforeCursor");
      if (!contiguous) gaps.push("missingEventOrdinals");
      if (unexpectedWriters.size) gaps.push("undeclaredWriter");
      if (evaluations.size) gaps.push("pendingEvaluation");
      if (
        signal.unobservedInWindow ||
        (signal.lastUnobservedOrdinal ?? -1) > (latestCommit?.ordinal ?? -1)
      )
        gaps.push("unobservedCommit");
      const completeForCursor = coverage && !gaps.length;
      const observedKey = executionSignalKey(signal.target);
      const observed = observedSignals?.get(observedKey);
      const driverChangeMask = observed?.driverChangeMask;
      const observationStart = observed ? header.observationCoverage.start : undefined;
      const observationGaps = gaps.filter(
        (gap) =>
          gap === "recordingEndsBeforeCursor" || gap === "missingEventOrdinals",
      );
      if (observationStart !== undefined && BigInt(observationStart) > lower)
        observationGaps.push("outsideCoverage");
      if (truncated) observationGaps.push("responseTruncated");
      const cursor =
        completeForCursor &&
        latestCommit &&
        BigInt(latestCommit.tick) >= BigInt(coverage.start)
          ? {
              status:
                latestCommit.tick === end
                  ? ("committed" as const)
                  : ("held" as const),
              latestCommit: {
                ...latestCommit,
                source: latestCommit.source && { ...latestCommit.source },
              },
              triggeredWriters: [...cursorWriters].filter((writer) =>
                coverage.writers.includes(writer),
              ),
            }
          : undefined;
      await Promise.all(
        [...events, ...(cursor ? [cursor.latestCommit] : [])]
          .flatMap(({ source, resolvedExternalSteps }) => [
            ...(source ? [source] : []),
            ...(resolvedExternalSteps?.map(({ source }) => source) ?? []),
          ])
          .map(async (source) => {
            const key = JSON.stringify([source.file, source.sha256, source.macro]);
            let identity = sourceIdentities.get(key);
            if (!identity) {
              identity = executionSourceIdentity(source);
              sourceIdentities.set(key, identity);
            }
            source.identity = await identity;
          }),
      );
      return {
        schemaVersion: 1 as const,
        buildId,
        scale: scaleOfRecording,
        waveformMatch: waveform
          ? ("verified" as const)
          : ("unverified" as const),
        start,
        end,
        events,
        truncated,
        scannedAfterOrdinal: checkpoint?.ordinal,
        cursor,
        ...(header.statementScopes?.includes(signal.target.instance) ? { statementScope: true as const } : {}),
        ...(observationStart === undefined
          ? {}
          : {
              observationCoverage: {
                status: observationGaps.length
                  ? ("partial" as const)
                  : ("complete" as const),
                start: observationStart,
                ...(header.observationCoverage.overrideEvents !== undefined &&
                  { overrideEvents: header.observationCoverage.overrideEvents }),
                ...(observed?.initialValue !== undefined && { initialValue: observed.initialValue }),
                ...(verifyOverridePrefix && signal === signals[0] && observationStart === "0" &&
                  !observationGaps.length && !priorOverride && { noPriorOverrides: true as const }),
                ...(driverChangeMask && { driverChangeMask }),
                checkedThrough: checkedThrough?.toString(),
                gaps: observationGaps,
              },
            }),
        coverage: {
          status: completeForCursor
            ? ("complete" as const)
            : ("partial" as const),
          declared: coverage,
          checkedThrough: checkedThrough?.toString(),
          gaps,
          unexpectedWriters: [...unexpectedWriters],
          pendingEvaluations: evaluations.size,
        },
      };
    }),
  );
  operation?.throwIfAborted();
  return results;
}

const clean = (value: string) =>
  value.replace(/[\\*_`#[\]<>|]/g, "\\$&").replace(/[\r\n]/g, " ");
function entryTargetText(event: ResolvedEvent) {
  const target = event.targetValueAtEntry;
  if (target === undefined) return;
  const selection = event.statementSelection;
  const whole = selection && "wholeWidth" in selection && selection.wholeWidth === target.length;
  const rhs = event.rhsSample;
  const comparison = whole && rhs?.length === target.length
    ? rhs.toLowerCase() === target.toLowerCase()
      ? " · RHS matches target at entry"
      : " · RHS differs from target at entry"
    : "";
  return "Target at entry " + target + comparison;
}

// A site tag may arrive before or after its destination's shared tag. Only
// associate it with the original same-slot evaluation, never with a commit.
export function observedNbaTags(events: readonly ExecutionEvent[]) {
  const tags = new Map<number, ExecutionEvent>();
  if (!events.some(event => event.kind === "nba-tag-observed")) return tags;
  const pending = new Map<number, ExecutionEvent>();
  for (const event of events) {
    if (event.kind === "assignment-evaluated" && event.writeKind === "nonblocking")
      pending.set(event.ordinal, event);
    if (event.kind !== "nba-tag-observed") continue;
    const id = event.taggedEvaluationOrdinal!;
    const evaluation = pending.get(id);
    pending.delete(id);
    if (evaluation && evaluation.tick === event.tick && evaluation.ordinal < event.ordinal &&
        evaluation.signal === event.signal && evaluation.instance === event.instance &&
        evaluation.statementId === event.statementId && evaluation.processId === event.processId &&
        evaluation.targetRange?.[0] === event.targetRange?.[0] &&
        evaluation.targetRange?.[1] === event.targetRange?.[1] &&
        evaluation.value?.length === event.value?.length)
      tags.set(id, event);
    else tags.delete(id);
  }
  return tags;
}

export function executionEventLines(events: readonly ResolvedEvent[]) {
  const tags = observedNbaTags(events);
  return events.flatMap((event) => {
    const source =
      event.source &&
      clean(event.source.file) +
        " L" +
        event.source.line +
        " C" +
        event.source.column +
        " · Source " +
        event.source.identity;
    const site = event.statementSite;
    const target = entryTargetText(event);
    return [
      "- Tick " +
        event.tick +
        " · Order " +
        event.ordinal +
        " · " +
        event.kind +
        " · " +
        clean(event.instance) +
        (event.signal ? "." + clean(event.signal) : "") +
        (event.processId ? " · " + clean(event.processId) : "") +
        (site ? " · " + clean(event.statementId) : "") +
        (event.writeKind ? " · " + event.writeKind : "") +
        (event.targetRange ? " · Target " + event.targetRange.join(":") : "") +
        (event.attemptedTargetRange
          ? " · Attempted target " + event.attemptedTargetRange.join(":")
          : "") +
        (event.timing ? " · " + event.timing : "") +
        (event.value === undefined ? "" : " · " + event.value) +
        (event.rhsSample === undefined ? "" : " · RHS at entry " + event.rhsSample) +
        (target === undefined ? "" : " · " + target) +
        (event.statementTarget?.attemptedRange
          ? " · Selection at entry [" + event.statementTarget.attemptedRange.join(":") + "]"
          : "") +
        (event.statementTarget?.writableRange
          ? " · In-range bits [" + event.statementTarget.writableRange.join(":") + "]"
          : event.statementTarget?.status === "unknownIndex" ? " · Unknown index"
          : event.statementTarget?.status === "outOfRange" ? " · Out of range" : "") +
        (event.statementTarget?.candidateRanges
          ? " · Possible ranges " + event.statementTarget.candidateRanges.map(range => "[" + range.join(":") + "]").join(", ")
          : "") +
        (event.statementTarget?.rangeSource === "rtl" ? " · Range from RTL" :
          event.statementTarget?.rangeSource === "waveform" ? " · Range from stable index operands" :
          event.statementTarget?.rangeSource === "waveform-candidates" ? " · Range candidates from index transitions" : "") +
        (event.evaluationOrdinal === undefined
          ? ""
          : " · Evaluation " + event.evaluationOrdinal) +
        (event.taggedEvaluationOrdinal === undefined
          ? ""
          : tags.get(event.taggedEvaluationOrdinal) === event
            ? " · NBA site tag for evaluation " + event.taggedEvaluationOrdinal + " · Target readback"
            : " · Unmatched NBA site tag") +
        (event.valueChangeOrdinal === undefined
          ? ""
          : " · Value-change callback " + event.valueChangeOrdinal) +
        (event.replacementOrdinal === undefined
          ? ""
          : " · Replacement " + event.replacementOrdinal) +
        (source
          ? " · " + source
          : site
            ? " · " + clean(site.file) + " L" + site.line
            : ""),
      ...(event.source?.macro
        ? [
            "  - Macro " +
              clean(event.source.macro.name) +
              " · Definition " + clean(event.source.macro.definition.file) + " L" +
              event.source.macro.definition.line +
              " C" +
              event.source.macro.definition.column,
          ]
        : []),
      ...(event.interfaceAccesses ?? []).map(
        ({ direction, instance, signal }) =>
          "  - Interface " + direction + " · " + clean(instance + "." + signal),
      ),
      ...(event.interfaceAccessesIncomplete ? ["  - Interface access capture incomplete"] : []),
      ...(event.interfaceBindings ?? []).map(
        ({ handle, instance }) =>
          "  - Virtual interface binding · " + clean(handle + " → " + instance),
      ),
      ...(event.externalWrite
        ? [
            "  - External VPI write · " +
            clean(event.externalWrite.api) +
            " = " + event.externalWrite.value +
            " · Captured at " + event.externalWrite.captured.tick +
            " · #" + event.externalWrite.captured.ordinal,
          ]
        : []),
      ...Object.entries(event.operandValues ?? {}).map(
        ([name, bits]) =>
          "  - Captured operand · " + clean(name) + " = " + bits,
      ),
      ...(event.externalSteps ?? []).map((step, index) => {
        const source = event.resolvedExternalSteps?.[index]?.source;
        return (
          "  - External execution · " +
          externalStepText(step) +
          (source
            ? " · " +
              clean(source.file) +
              " L" +
              source.line +
              " · Source " +
              source.identity
            : " · Statement " + step.statementId)
        );
      }),
    ];
  });
}

export function externalStepText(step: ExternalStep) {
  return (
    clean(step.operation) +
    (step.value === undefined ? "" : " = " + step.value) +
    (step.captured
      ? " · Captured at " + step.captured.tick + " · #" + step.captured.ordinal
      : "")
  );
}

export function executionReport(
  evidence: Awaited<ReturnType<typeof readExecutionEvidence>>,
) {
  const lines = [
    "",
    "## Recorded execution",
    "",
    (evidence.waveformMatch === "verified"
      ? "Waveform hash verified"
      : "Recording-only playback · Waveform identity unverified") +
      " · Build " +
      clean(evidence.buildId),
    "",
  ];
  if (evidence.cursor) {
    const { status, latestCommit } = evidence.cursor;
    if (status === "held")
      lines.push(
        "The recorded signal held through tick " +
          evidence.end +
          " · Last commit at tick " +
          latestCommit.tick,
        "",
      );
    else if (status === "committed")
      lines.push("Recorded commit at cursor tick " + evidence.end, "");
  }
  if (evidence.coverage.gaps.length)
    lines.push(
      "Execution coverage gaps · " + evidence.coverage.gaps.join(", "),
      "",
    );
  if (evidence.observationCoverage) {
    const coverage = evidence.observationCoverage;
    lines.push(
      "Value-change observation coverage · " +
        coverage.status +
        (coverage.checkedThrough
          ? " · Checked through tick " + coverage.checkedThrough
          : ""),
      ...(coverage.gaps.length
        ? ["Observation coverage gaps · " + coverage.gaps.join(", ")]
        : []),
      ...(coverage.driverChangeMask
        ? ["Driver change callbacks, leftmost bit first · `" + coverage.driverChangeMask + "`"] : []),
      "",
    );
    if (
      coverage.status === "complete" &&
      !evidence.events.some((event) => event.kind === "signal-value-changed")
    )
      lines.push("No value-change callbacks in the requested window.", "");
  }
  lines.push(...executionEventLines(evidence.events));
  if (evidence.truncated)
    lines.push("", "Execution events reached the report budget.");
  return lines.join("\n") + "\n";
}

function nativePackedPartTarget(
  assignment: VideTrace["assignments"][number],
  layout: readonly [number, number],
) {
  const { targetIndex, targetElementIndex, targetField, targets } = assignment;
  if (targets.length !== 1 || targetElementIndex || targetField || targetIndex?.op !== "packedPartSelect") return;
  const [, prefix, dimensions] = targetIndex.args;
  if (!dimensions || prefix.length >= dimensions.length ||
      layout[0] !== packedCoordinateSelectionWidth(dimensions, 0) - 1 || layout[1] !== 0) return;
  return targetIndex;
}

function nativePackedPartRange(
  targetIndex: NonNullable<ReturnType<typeof nativePackedPartTarget>>,
  readOperand: (id: number) => TraceOperand | undefined,
): [number, number] | undefined {
  const window = resolvePackedPartSelection(
    targetIndex, operand => evaluateTraceValue(operand, undefined, readOperand),
  );
  if (window && !window.empty && !window.before && !window.after && validExecutionRange(window.range))
    return window.range;
}

function nativePackedPartRanges(
  targetIndex: NonNullable<ReturnType<typeof nativePackedPartTarget>>,
  readOperand: (id: number) => readonly TraceOperand[] | undefined,
) {
  let usedOperand = false;
  const stableRange = nativePackedPartRange(targetIndex, id => {
    const samples = readOperand(id);
    if (samples?.length !== 1) return;
    usedOperand = true;
    return samples[0];
  });
  if (stableRange && usedOperand) return { ranges: [stableRange], changed: false };
  const [, prefix, , base] = targetIndex.args;
  const dependencies = [...prefix, base].map(operand => caseEntryOperandIds(operand, true));
  if (dependencies.some(ids => ids === undefined)) return;
  const ids = [...new Set(dependencies.flatMap(ids => ids!))];
  if (!ids.length) return;
  const sources = ids.map(readOperand);
  if (sources.some(values => !values?.length)) return;
  const combinations = sources.reduce((total, values) => total * values!.length, 1);
  if (combinations > 32) return;
  const ranges = new Map<string, [number, number]>();
  for (let index = 0; index < combinations; index++) {
    let remaining = index;
    const values = new Map(ids.map((id, offset) => {
      const options = sources[offset]!;
      const value = options[remaining % options.length];
      remaining = Math.floor(remaining / options.length);
      return [id, value] as const;
    }));
    const range = nativePackedPartRange(targetIndex, id => values.get(id));
    if (!range) return;
    ranges.set(range.join(":"), range);
  }
  return { ranges: [...ranges.values()], changed: combinations > 1 };
}

export function nativeStatementSites(
  trace: VideTrace,
  target: number,
  instance: string,
  layout: readonly [number, number] | undefined,
  dirtySources: ReadonlySet<string>,
): NativeStatementSite[] {
  if (!layout) return [];
  return trace.assignments.flatMap(assignment => {
    const { targets, location, kind } = assignment;
    if (assignment.instance !== instance || !targets.includes(target) || !location.uri.startsWith("file:") ||
        (kind !== "blocking" && kind !== "nonblocking") || !nativePackedPartTarget(assignment, layout)) return [];
    const file = fileURLToPath(location.uri);
    return dirtySources.has(file) ? [] : [{ file, line: location.range.start.line + 1, kind }];
  });
}

export function resolveStatementTargets(
  trace: VideTrace,
  events: readonly ResolvedEvent[],
  target: number,
  layout: readonly [number, number] | undefined,
  sourceDirectory: string,
  dirtySources: ReadonlySet<string>,
  readOperand?: (signal: number, tick: string) => readonly TraceOperand[] | undefined,
) {
  if (!layout) return;
  const byLocation = new Map<string, number[]>();
  for (const [id, assignment] of trace.assignments.entries()) {
    const { targets, location, kind, instance } = assignment;
    if (!instance || !targets.includes(target) || !location.uri.startsWith("file:") ||
        (kind !== "blocking" && kind !== "nonblocking")) continue;
    const file = fileURLToPath(location.uri);
    if (dirtySources.has(file)) continue;
    const key = JSON.stringify([instance, kind, file, location.range.start.line + 1]);
    const matches = byLocation.get(key) ?? [];
    matches.push(id);
    byLocation.set(key, matches);
  }
  for (const event of events) {
    const { statementSelection: selection, statementSite: site } = event;
    if ((!selection && !event.lhsUnavailable && !(event.signal && readOperand)) || !site || site.ambiguous) continue;
    const file = path.resolve(sourceDirectory, site.file);
    const ids = byLocation.get(JSON.stringify([event.instance, event.writeKind, file, site.line]));
    if (ids?.length !== 1) continue;
    const assignment = ids[0];
    if (!selection) {
      const partTarget = nativePackedPartTarget(trace.assignments[assignment], layout);
      if (!partTarget) continue;
      const rangeFromRtl = event.lhsUnavailable ? nativePackedPartRange(partTarget, () => undefined) : undefined;
      const possibilities = !rangeFromRtl && readOperand
        ? nativePackedPartRanges(partTarget, id => readOperand(id, event.tick)) : undefined;
      const rangeSource = rangeFromRtl ? "rtl" : possibilities?.changed ? "waveform-candidates" : "waveform";
      if (possibilities && possibilities.ranges.length > 1) {
        event.statementTarget = {
          assignment, status: "candidateRanges", candidateRanges: possibilities.ranges, rangeSource,
        };
      } else {
        const range = rangeFromRtl ?? possibilities?.ranges[0];
        if (range)
          event.statementTarget = {
            assignment, status: "selected", attemptedRange: range, writableRange: range,
            rangeSource,
          };
      }
      continue;
    }
    const { targets, value, targetField, targetIndex, targetIndexedPart, targetRange, targetElementIndex,
      targetCoordinates } = trace.assignments[assignment];
    if (targetElementIndex || targetCoordinates) continue;
    if ("wholeWidth" in selection) {
      if (targets.length !== 1 || !value || targetField || targetIndex || targetIndexedPart || targetRange ||
          selection.wholeWidth !== Math.abs(layout[0] - layout[1]) + 1) continue;
      const range: [number, number] = [layout[0], layout[1]];
      event.statementTarget = { assignment, status: "selected", attemptedRange: range, writableRange: range };
      continue;
    }
    if (targetIndex?.op === "packedIndexedSelect") {
      if ("spanWidth" in selection || "partOperands" in selection) continue;
      const [, selectors, dimensions] = targetIndex.args;
      const prefix = selection.packedPrefix ?? [];
      if (!dimensions || selectors.length !== prefix.length + 1 ||
          layout[0] !== packedCoordinateSelectionWidth(dimensions, 0) - 1 || layout[1] !== 0)
        continue;
      if ("range" in selection
        ? selection.range[0] !== selection.range[1]
        : selection.width !== 1 || selection.direction !== undefined ||
          (selection.projectedWidth !== undefined &&
            selection.projectedWidth !== packedCoordinateSelectionWidth(dimensions, selectors.length))) continue;
      const coordinates = [
        ...prefix.map(({ indexBits, signed }) => traceInteger(indexBits, signed)),
        "range" in selection ? BigInt(selection.range[0]) : traceInteger(selection.indexBits, selection.signed),
      ];
      if (coordinates.some(index => index === undefined)) {
        event.statementTarget = { assignment, status: "unknownIndex" };
        continue;
      }
      const range = packedCoordinateRange(dimensions, coordinates.map(Number));
      if (range)
        event.statementTarget = { assignment, status: "selected", attemptedRange: range, writableRange: range };
      continue;
    }
    if (targetIndex?.op === "packedPartSelect") {
      const [, prefix, dimensions, selector, part] = targetIndex.args;
      const samples = selection.packedPrefix ?? [];
      if (!dimensions ||
          layout[0] !== packedCoordinateSelectionWidth(dimensions, 0) - 1 || layout[1] !== 0)
        continue;
      let fixed = "range" in selection || "spanWidth" in selection;
      if (samples.length !== prefix.length && (samples.length || !fixed)) continue;
      const values = prefix.map((operand, index) => {
        const sample = samples[index];
        return sample ? { bits: sample.indexBits, signed: sample.signed }
          : evaluateTraceValue(operand, undefined, () => undefined);
      });
      if ("spanWidth" in selection) {
        const base = evaluateTraceValue(selector, undefined, () => undefined);
        if (!part.fixedBounds || !base ||
            selection.spanWidth !== part.width * packedCoordinateSelectionWidth(dimensions, prefix.length + 1))
          continue;
        values.push(base);
      } else if ("range" in selection) {
        const base = evaluateTraceValue(selector, undefined, () => undefined);
        if (!base || traceInteger(base.bits, base.signed) !== BigInt(selection.range[1]) ||
            selection.range[0] !== selection.range[1] + (part.width - 1) * (part.ascendingIndices ? 1 : -1))
          continue;
        values.push(base);
      } else if ("partOperands" in selection) {
        const [first, last] = selection.partOperands;
        const base = evaluateTraceValue(selector, undefined, () => undefined);
        if (!base) continue;
        const index = traceInteger(base.bits, base.signed);
        fixed = index === BigInt(last) &&
          first === last + (part.width - 1) * (part.ascendingIndices ? 1 : -1);
        const indexed = !part.fixedBounds && index === BigInt(first) && last === part.width;
        if (!fixed && !indexed) continue;
        values.push(base);
      } else {
        // VCS can expose an indexed selection on an outer axis as a
        // projection of one element. Its size corroborates the axis stride.
        const projected = selection.projectedWidth !== undefined;
        if ((projected
          ? selection.projectedWidth !== packedCoordinateSelectionWidth(dimensions, prefix.length + 1)
          : selection.width !== part.width) ||
            (selection.direction !== undefined && part.ascendingIndices !== (selection.direction === "+:")))
          continue;
        values.push({ bits: selection.indexBits, signed: selection.signed });
      }
      if (values.some(value => !value)) continue;
      const indices = values.map(value => traceInteger(value!.bits, value!.signed));
      if (indices.some((index) => index === undefined)) {
        event.statementTarget = { assignment, status: "unknownIndex" };
        continue;
      }
      // VCS flattens a valid starting coordinate, but out-of-axis starts can
      // affect unexpected bits. Leave those changes without an attribution.
      if (!packedCoordinateRange(dimensions, indices.map(Number))) continue;
      const operands = new Map([...prefix, selector].map((operand, index) =>
        [operand, { bits: values[index]!.bits.toLowerCase(), signed: values[index]!.signed }]));
      const window = resolvePackedPartSelection(targetIndex, (operand) => operands.get(operand), !fixed);
      if (!window || window.empty) continue;
      const attempted: [number, number] = [window.range[0] + window.before, window.range[1] - window.after];
      if (validExecutionRange(attempted))
        event.statementTarget = { assignment, status: "selected", attemptedRange: attempted, writableRange: window.range };
      continue;
    }
    if (selection.packedPrefix || "spanWidth" in selection || "partOperands" in selection) continue;
    let attempted: [number, number];
    if ("range" in selection) {
      if (targetIndex || !targetRange) continue;
      const dimensions = trace.signals[target]?.packedDimensions;
      if (selection.range[0] !== targetRange[0] || selection.range[1] !== targetRange[1]) {
        if (!dimensions || dimensions.length < 2 ||
            layout[0] !== packedCoordinateSelectionWidth(dimensions, 0) - 1 || layout[1] !== 0 ||
            targetRange[0] > layout[0] || targetRange[1] < 0 || targetRange[0] < targetRange[1]) continue;
        // VCS can collapse a constant outer selection. Compare the reported
        // leaf against the corresponding coordinates of the static flat range.
        const first = packedCoordinatesAtOffset(dimensions, targetRange[0]);
        const last = packedCoordinatesAtOffset(dimensions, targetRange[1]);
        if (!dimensions.some((_, axis) =>
          first[axis] === selection.range[0] && last[axis] === selection.range[1] &&
          packedCoordinateRange(dimensions, first.slice(0, axis + 1))?.[0] === targetRange[0] &&
          packedCoordinateRange(dimensions, last.slice(0, axis + 1))?.[1] === targetRange[1] &&
          first.slice(0, axis).every((coordinate, index) => coordinate === last[index]))) continue;
      }
      attempted = targetRange;
    } else {
      const width = targetIndexedPart?.width ?? 1;
      const ascending = targetIndexedPart?.ascendingIndices ?? true;
      if ((!targetIndex && (!targetRange || targetRange[0] !== targetRange[1])) ||
          width !== selection.width ||
          (selection.direction !== undefined && ascending !== (selection.direction === "+:")))
        continue;
      const index = traceInteger(selection.indexBits, selection.signed);
      if (index === undefined) {
        event.statementTarget = { assignment, status: "unknownIndex" };
        continue;
      }
      const delta = BigInt(width - 1);
      const low = ascending ? index : index - delta;
      const high = ascending ? index + delta : index;
      attempted = layout[0] <= layout[1] ? [Number(low), Number(high)] : [Number(high), Number(low)];
      if (!validExecutionRange(attempted) || (!targetIndex && attempted[0] !== targetRange?.[0]))
        continue;
    }
    const lower = Math.min(...layout);
    const upper = Math.max(...layout);
    const low = Math.max(Math.min(...attempted), lower);
    const high = Math.min(Math.max(...attempted), upper);
    event.statementTarget = low > high
      ? { assignment, status: "outOfRange", attemptedRange: attempted }
      : { assignment, status: "selected", attemptedRange: attempted,
          writableRange: layout[0] <= layout[1] ? [low, high] : [high, low] };
  }
}

export function linkExecutionAssignments(
  trace: VideTrace,
  evidence: Pick<Awaited<ReturnType<typeof readExecutionEvidence>>, "events" | "cursor">,
  dirtySources?: ReadonlySet<string>,
  target = trace.root,
  word?: ObservedTraceWord,
) {
  const assignments = new Map<string, number[]>();
  trace.assignments.forEach(
    ({ targets, location, instance, targetElementIndex }, index) => {
      if (
        !targets.includes(word?.array ?? target) ||
        !location.uri.startsWith("file:") ||
        (word && (instance !== word.instance || !targetElementIndex))
      )
        return;
      if (word && targetElementIndex?.op === "literal") {
        const literal = evaluateTraceValue(
          targetElementIndex,
          undefined,
          () => undefined,
        );
        if (
          !literal ||
          traceInteger(literal.bits, literal.signed)?.toString() !== word.index
        )
          return;
      }
      const { line, character } = location.range.start;
      const key = JSON.stringify([
        fileURLToPath(location.uri),
        line + 1,
        character + 1,
      ]);
      const matches = assignments.get(key) ?? [];
      matches.push(index);
      assignments.set(key, matches);
    },
  );
  const events = new Map(
    evidence.events.map((event) => [event.ordinal, event]),
  );
  const latest = evidence.cursor?.latestCommit;
  if (latest) events.set(latest.ordinal, latest);
  const claimedCallbacks = new Map<number, number>();
  for (const { valueChangeOrdinal: callback } of events.values())
    if (callback !== undefined)
      claimedCallbacks.set(callback, (claimedCallbacks.get(callback) ?? 0) + 1);
  const links = [];
  for (const event of events.values()) {
    const source = event.source;
    if (
      source?.identity !== "matched" ||
      dirtySources?.has(source.file) ||
      (source.macro && dirtySources?.has(source.macro.definition.file)) ||
      source.macro?.wrapperDefinitions?.some(({ file }) => dirtySources?.has(file)) ||
      (word &&
        (event.instance !== word.instance || event.signal !== word.name)) ||
      (event.kind !== "assignment-evaluated" && !finishesEvaluation(event))
    )
      continue;
    if (event.valueChangeOrdinal !== undefined) {
      const callback = events.get(event.valueChangeOrdinal);
      if (
        !callback ||
        claimedCallbacks.get(callback.ordinal) !== 1 ||
        !matchesCommitCallback(event, callback)
      )
        continue;
    }
    const key = JSON.stringify([source.file, source.line, source.column]);
    const targetRange = event.attemptedTargetRange ?? event.targetRange;
    const matches = assignments.get(key)?.filter((id) => {
      const assignment = trace.assignments[id];
      if (
        assignment.hierarchicalTargets?.[0]?.interfaceComponent &&
        source.sha256 &&
        event.processId &&
        assignment.instance &&
        assignment.process &&
        event.processId !==
          modportProcessId(
            assignment.instance,
            source.sha256,
            assignment.process.range.start,
          )
      )
        return false;
      return (
        matchesExpandedAssignment(source, assignment) &&
        (!event.writeKind || assignment.kind === event.writeKind) &&
        (!targetRange ||
          (assignment.targetIndex !== undefined &&
            Math.abs(targetRange[0] - targetRange[1]) + 1 ===
              indexedTargetWidth(assignment)) ||
          (assignment.targetRange?.[0] === targetRange[0] &&
            assignment.targetRange?.[1] === targetRange[1]))
      );
    });
    if (matches?.length === 1)
      links.push({
        assignment: matches[0],
        tick: event.tick,
        ordinal: event.ordinal,
        kind: event.kind,
      });
  }
  return links.sort((left, right) => left.ordinal - right.ordinal);
}

function matchesExpandedAssignment(source: SourceStatement, assignment: VideTrace["assignments"][number]) {
  const offset = source.macro?.statementOffset;
  if (offset === undefined) return true;
  const operator = assignment.macroOperator;
  const definition = source.macro!.definition;
  return operator?.rewrite?.site?.statement === offset &&
    operator.source.uri.startsWith("file:") &&
    fileURLToPath(operator.source.uri) === definition.file &&
    operator.source.range.start.line + 1 === definition.line &&
    operator.source.range.start.character + 1 === definition.column;
}

export function executionAssignmentReport(
  links: ReturnType<typeof linkExecutionAssignments>,
) {
  if (!links.length) return "";
  return [
    "",
    "## RTL assignments correlated with recorded execution",
    "",
    ...links.map(
      ({ assignment, tick, ordinal, kind }) =>
        "- Tick " +
        tick +
        " · Order " +
        ordinal +
        " · " +
        kind +
        " · RTL assignment " +
        (assignment + 1),
    ),
    "",
  ].join("\n");
}

export function correlateExecutionTransitions(
  root: number,
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  temporal: ReturnType<typeof buildTemporalTrace>,
  execution: Awaited<ReturnType<typeof readExecutionEvidence>>,
  assignments: ReturnType<typeof linkExecutionAssignments>,
  options: { compareCursor?: boolean; bit?: number; word?: boolean } = {},
) {
  let observation = evidence.observations.find(({ signal }) => signal === root);
  const wholeObservation = observation?.projected
    ? evidence.wholeRoot?.signal === root
      ? evidence.wholeRoot
      : undefined
    : observation;
  const bit = options.bit ?? observation?.bit;
  if (observation?.status === "unavailable") observation = undefined;
  if (observation && bit !== undefined && !observation.projected) {
    const { range, width } = observation;
    if (!range || Math.abs(range[0] - range[1]) + 1 !== width) return [];
    const project = (sample: { tick: string; value?: string }) => {
      const bits = normalizeBits(sample.value, width);
      return {
        tick: sample.tick,
        value: bits && sliceTraceBits(bits, range, bit, bit),
      };
    };
    observation = {
      ...observation,
      width: 1,
      bit,
      projected: true,
      initial: observation.initial && project(observation.initial),
      history: observation.history.map(project),
      cursorSamples: observation.cursorSamples && {
        ...observation.cursorSamples,
        initial:
          observation.cursorSamples.initial &&
          project(observation.cursorSamples.initial),
        events: observation.cursorSamples.events.map(project),
      },
    };
  }
  const nodesByTick = new Map<
    string,
    Array<{ id: number; orderAtTick?: number; value?: string }>
  >();
  const initialNodes = new Map<string, { id: number; value?: string }>();
  for (const [id, point] of temporal.nodes.entries()) {
    if (point.signal !== root || point.bit !== bit || point.sampleOnly || point.unorderedMembers)
      continue;
    if (point.initialSample) {
      initialNodes.set(point.tick, { id, value: point.value });
      continue;
    }
    const nodes = nodesByTick.get(point.tick) ?? [];
    if (!point.executionOnly)
      nodes.push({ id, orderAtTick: point.orderAtTick, value: point.value });
    nodesByTick.set(point.tick, nodes);
  }
  const ticks = new Set(nodesByTick.keys());
  for (const tick of initialNodes.keys()) ticks.add(tick);
  if (options.compareCursor !== false) ticks.add(evidence.tick);
  const assignmentsByOrdinal = new Map(
    assignments.map(({ ordinal, assignment }) => [ordinal, assignment]),
  );
  const evaluationsByTick = new Map<string, Map<number, ExecutionEvent>>();
  for (const event of execution.events) {
    if (event.kind !== "assignment-evaluated") continue;
    const evaluations = evaluationsByTick.get(event.tick) ?? new Map();
    evaluations.set(event.ordinal, event);
    evaluationsByTick.set(event.tick, evaluations);
  }
  const comparisons = [];
  const unobservedTicks = new Set(
    execution.events
      .filter(
        ({ kind, targetRange }) =>
          kind === "assignment-unobserved" &&
          unobservedWriteMayAffect(targetRange, bit),
      )
      .map(({ tick }) => tick),
  );
  for (const tick of unobservedTicks) ticks.add(tick);
  const commitWindowVerified = hasWriteEventCoverage(execution.coverage);
  for (const tick of ticks) {
    const nodes = nodesByTick.get(tick) ?? [];
    const commits = execution.events.filter(
      (event) => event.tick === tick && event.kind === "assignment-committed",
    );
    const anchoredCommits = commits.filter(
      ({ valueChangeOrdinal }) => valueChangeOrdinal !== undefined,
    );
    const hasObservedCommit = anchoredCommits.length > 0 || commits.some(
      (event) => event.writeKind === "blocking" && event.timing === "simulator-commit",
    );
    const useCallbacks =
      commits.length === 0 ||
      (!options.word && unobservedTicks.has(tick) && hasObservedCommit);
    const observationCoverage = execution.observationCoverage;
    const callbacks =
      useCallbacks || anchoredCommits.length || observationCoverage
        ? execution.events.filter(
            (event) =>
              event.tick === tick && event.kind === "signal-value-changed",
          )
        : [];
    const callbackMode =
      useCallbacks && (callbacks.length > 0 || !!observationCoverage);
    const sampled =
      tick === evidence.tick ? observation?.cursorSamples : undefined;
    const prior = sampled
      ? sampled.initial
      : (observation?.history.findLast(
          (event) => BigInt(event.tick) < BigInt(tick),
        ) ?? observation?.initial);
    const samples =
      sampled?.events ??
      observation?.history.filter((event) => event.tick === tick) ??
      [];
    const width = observation?.width ?? 0;
    const initial = normalizeBits(prior?.value, width);
    let observed = initial;
    const waveformValues: string[] = [];
    let unknownSample = initial === undefined;
    for (const sample of samples) {
      const value = normalizeBits(sample.value, width);
      if (value === undefined) unknownSample = true;
      else if (observed !== undefined && value !== observed)
        waveformValues.push(value);
      observed = value;
    }
    if (
      !waveformValues.length &&
      !commits.length &&
      !callbacks.length &&
      !nodes.length &&
      !unobservedTicks.has(tick) &&
      !(callbackMode && tick === evidence.tick)
    )
      continue;
    const base = {
      tick,
      waveformValues,
      commitOrdinals: commits.map(({ ordinal }) => ordinal),
    };
    const coverage = execution.coverage.declared;
    const startup = initialNodes.get(tick);
    if (
      startup &&
      tick === "0" &&
      !nodes.length &&
      !prior &&
      observation &&
      !(sampled ? sampled.truncated : observation.historyTruncated) &&
      samples.length &&
      observed !== undefined &&
      startup.value === observed &&
      samples.every(({ value }) => normalizeBits(value, width) === observed) &&
      execution.waveformMatch === "verified" &&
      !execution.truncated &&
      execution.start === "0" &&
      coverage?.start === "0" &&
      commitWindowVerified &&
      !unobservedTicks.has(tick)
    ) {
      const startupCallbacks = execution.events.filter(
        (event) => event.tick === tick && event.kind === "signal-value-changed",
      );
      const matchedStartupAssignment = (commit: ResolvedEvent) => {
        const assignment = assignmentsByOrdinal.get(commit.ordinal);
        if (
          assignment === undefined ||
          commit.valueChangeOrdinal !== undefined ||
          (commit.writeKind !== "blocking" &&
            !(
              commit.writeKind === "nonblocking" &&
              commit.timing === "simulator-commit"
            )) ||
          commit.evaluationOrdinal === undefined ||
          assignmentsByOrdinal.get(commit.evaluationOrdinal) !== assignment ||
          !execution.events.some(
            (event) =>
              event.kind === "assignment-evaluated" &&
              event.tick === tick &&
              event.ordinal === commit.evaluationOrdinal &&
              event.ordinal < commit.ordinal,
          )
        )
          return;
        return assignment;
      };
      const orderedStartupCallbacks =
        observationCoverage?.start === "0" &&
        observationCoverage.gaps.every((gap) => gap === "outsideCoverage");
      const commit =
        commits.length === 1 &&
        startupCallbacks.every(
          (event) => committedSelectionValue(event, observation) === observed,
        )
          ? commits[0]
          : bit !== undefined &&
              observation.projected &&
              orderedStartupCallbacks
            ? startupBitCommit(
                commits,
                startupCallbacks,
                observation,
                bit,
                observed,
              )
            : undefined;
      const assignment = commit && matchedStartupAssignment(commit);
      if (
        commit &&
        assignment !== undefined &&
        committedSelectionValue(commit, observation) === observed
      ) {
        comparisons.push({
          ...base,
          status: "initialSampleMatched" as const,
          links: [{ node: startup.id, ordinal: commit.ordinal, assignment }],
        });
        continue;
      }
      const layout = observation.range;
      if (
        orderedStartupCallbacks &&
        !observation.projected &&
        layout &&
        width === Math.abs(layout[0] - layout[1]) + 1 &&
        commits.some(({ targetRange }) => targetRange !== undefined)
      ) {
        const bitLinks = Array.from(observed).flatMap((value, offset) => {
          const bit = layout[0] + offset * (layout[0] <= layout[1] ? 1 : -1);
          const commit = startupBitCommit(
            commits,
            startupCallbacks,
            { range: layout, bit, projected: true, width: 1 },
            bit,
            value,
          );
          const assignment = commit && matchedStartupAssignment(commit);
          return commit && assignment !== undefined
            ? [{ offset, ordinal: commit.ordinal, assignment }]
            : [];
        });
        if (bitLinks.length) {
          comparisons.push({
            ...base,
            status: "initialPackedSampleMatched" as const,
            startupPacked: { node: startup.id, layout, bitLinks },
          });
          continue;
        }
      }
    }
    const callbackOrdinals = callbacks.map(({ ordinal }) => ordinal);
    const completeCallbacks = observationCoverage
      ? BigInt(tick) >= BigInt(observationCoverage.start) &&
        observationCoverage.gaps.every((gap) => gap === "outsideCoverage")
      : callbacks.length > 0 &&
        execution.coverage.gaps?.every((gap) => gap === "coverageUndeclared") &&
        execution.coverage.checkedThrough !== undefined &&
        BigInt(execution.coverage.checkedThrough) >= BigInt(tick);
    const layout = observation?.range;
    const partialWord =
      options.word &&
      bit === undefined &&
      layout &&
      Math.abs(layout[0] - layout[1]) + 1 === width &&
      completeCallbacks &&
      unobservedTicks.has(tick) &&
      commits.length > 0;
    if (
      !observation ||
      (sampled ? sampled.truncated : observation.historyTruncated) ||
      unknownSample ||
      execution.truncated ||
      execution.waveformMatch !== "verified" ||
      (callbackMode
        ? !completeCallbacks
        : !commitWindowVerified ||
          (unobservedTicks.has(tick) && !partialWord) ||
          !coverage ||
          BigInt(tick) < BigInt(coverage.start)) ||
      BigInt(tick) < BigInt(execution.start)
    ) {
      comparisons.push({
        ...base,
        ...(callbackMode ? { callbackOrdinals } : {}),
        status: "incomplete" as const,
      });
      continue;
    }
    // The packed layout translates recorded whole-signal values to the selected bit.
    const recordedValue = (
      event: ExecutionEvent,
      previous: string | undefined,
    ) => {
      if (event.targetRange) {
        if (observation.projected) {
          if (
            bit === undefined ||
            !event.value ||
            !previous ||
            !observation.range
          )
            return undefined;
          const projected = sliceTraceBits(
            event.value.toLowerCase(),
            event.targetRange,
            bit,
            bit,
          );
          return projected ?? previous;
        }
        return applyWholeCommit(event, width, observation.range, previous);
      }
      if (!observation.projected)
        return normalizeBits(event.value, observation.width);
      if (observation.bit === undefined || !observation.range) return undefined;
      const [left, right] = observation.range;
      const bits = normalizeBits(event.value, Math.abs(left - right) + 1);
      return (
        bits &&
        sliceTraceBits(
          bits,
          observation.range,
          observation.bit,
          observation.bit,
        )
      );
    };
    function changesFrom(events: readonly ResolvedEvent[]) {
      let previous = initial;
      const changes = [];
      let unknownValue = previous === undefined;
      for (const event of events) {
        const value = recordedValue(event, previous);
        if (value === undefined) unknownValue = true;
        if (value !== previous) changes.push({ event, value });
        previous = value;
      }
      return { changes, unknownValue };
    }
    const { changes, unknownValue } = changesFrom(
      callbackMode ? callbacks : commits,
    );
    if (partialWord) {
      const wordCallbacks = execution.events.filter(
        (event) => event.tick === tick && event.kind === "signal-value-changed",
      );
      const observedValues = wordCallbacks.map(({ value }) =>
        normalizeBits(value, width),
      );
      const end = nodes.find(
        (node) =>
          (node.orderAtTick ?? 1) === waveformValues.length &&
          normalizeBits(node.value, width) === observed,
      );
      if (
        !unknownValue &&
        initial !== undefined &&
        end &&
        observed !== undefined &&
        observedValues.at(-1) === observed &&
        observedValues.every((value) => value !== undefined) &&
        commits.every(
          (event) =>
            event.writeKind === "blocking" ||
            (event.writeKind === "nonblocking" &&
              event.timing === "simulator-commit"),
        )
      ) {
        const touched = execution.events.filter(
          (event) =>
            event.tick === tick && event.kind === "assignment-unobserved",
        );
        const commitValues = changes.map(({ value }) => value);
        const sequenceAt = (values: (string | undefined)[], offset: number) => {
          let prior = initial[offset];
          const sequence = [];
          for (const value of values) {
            const bitValue = value?.[offset];
            if (bitValue !== prior) sequence.push(bitValue);
            prior = bitValue!;
          }
          return sequence.join("");
        };
        const excluded = Array.from(observed).flatMap((_, offset) => {
          const index = layout[0] + offset * (layout[0] <= layout[1] ? 1 : -1);
          return touched.some(({ targetRange }) =>
            unobservedWriteMayAffect(targetRange, index),
          ) ||
            sequenceAt(commitValues, offset) !==
              sequenceAt(observedValues, offset)
            ? [offset]
            : [];
        });
        if (excluded.length < width) {
          comparisons.push({
            ...base,
            status: "partiallyMatched" as const,
            wordSnapshot: {
              node: end.id,
              ordinal: Math.max(
                commits.at(-1)!.ordinal,
                wordCallbacks.at(-1)!.ordinal,
              ),
              layout,
              excluded,
            },
          });
          continue;
        }
      }
      comparisons.push({ ...base, status: "incomplete" as const });
      continue;
    }
    const values = changes.map(({ value }) => value);
    const sequenceMatches =
      values.length === waveformValues.length &&
      values.every((value, index) => value === waveformValues[index]);
    const matchedNodes =
      sequenceMatches && !unknownValue
        ? changes.flatMap(({ event, value }, index) => {
            const node = nodes.find(
              (point) => (point.orderAtTick ?? 1) === index + 1,
            );
            return node && normalizeBits(node.value, width) === value
              ? [{ node: node.id, ordinal: event.ordinal }]
              : [];
          })
        : [];
    const callbackPrior = anchoredCommits.length
      ? (wholeObservation?.history.findLast(
          (event) => BigInt(event.tick) < BigInt(tick),
        ) ?? wholeObservation?.initial)
      : undefined;
    const observedCommits =
      anchoredCommits.length && completeCallbacks
        ? verifiedObservedCommits(
            anchoredCommits,
            callbacks,
            wholeObservation?.range,
            callbackPrior?.value,
          )
        : new Map<number, ResolvedEvent>();
    const unverifiedCommitCallbacks = new Set(
      anchoredCommits.flatMap((event) =>
        observedCommits.get(event.valueChangeOrdinal!) === event
          ? []
          : [event.ordinal],
      ),
    );
    if (callbackMode) {
      const links =
        matchedNodes.length &&
        observedCommits.size &&
        commitWindowVerified &&
        coverage &&
        BigInt(tick) >= BigInt(coverage.start)
          ? matchObservedCommits(
              observedCommits,
              matchedNodes,
              execution.events,
              assignmentsByOrdinal,
            )
          : [];
      comparisons.push({
        ...base,
        callbackOrdinals,
        ...(matchedNodes.length ? { callbackLinks: matchedNodes } : {}),
        ...(links.length ? { links } : {}),
        ...(unverifiedCommitCallbacks.size
          ? { unverifiedCommitCallbacks: [...unverifiedCommitCallbacks] }
          : {}),
        recordedChangeValues: values,
        status: unknownValue
          ? ("incomplete" as const)
          : sequenceMatches
            ? ("valueChangesMatch" as const)
            : ("valueChangesDiffer" as const),
      });
      continue;
    }
    const packedNode = bit === undefined && waveformValues.length === 1 &&
      nodes.find(({ value, orderAtTick }) => value === observed && (orderAtTick ?? 1) === 1);
    const evaluations = evaluationsByTick.get(tick);
    if (!sequenceMatches && !unknownValue && packedNode && initial && observed && layout &&
        evaluations && completeCallbacks && callbacks.length === 1) {
      const callback = callbacks[0];
      const packed = matchPackedWrites(
        initial, observed, layout, callback, commits, evaluations, assignmentsByOrdinal,
      );
      if (packed) {
        comparisons.push({
          ...base,
          status: "packedChangesMatched" as const,
          callbackOrdinals,
          callbackLinks: [{ node: packedNode.id, ordinal: callback.ordinal }],
          packedChanges: { node: packedNode.id, ...packed },
        });
        continue;
      }
    }
    if (unknownValue) {
      comparisons.push({ ...base, status: "incomplete" as const });
    } else if (!sequenceMatches) {
      comparisons.push({
        ...base,
        status: "sequenceDiffers" as const,
        recordedChangeValues: values,
        ...(unverifiedCommitCallbacks.size
          ? { unverifiedCommitCallbacks: [...unverifiedCommitCallbacks] }
          : {}),
      });
    } else if (
      commits.some(
        (event) =>
          event.writeKind === "nonblocking" &&
          event.timing !== "simulator-commit",
      )
    ) {
      comparisons.push({ ...base, status: "approximateCommitTiming" as const });
    } else {
      const callbackSequence = completeCallbacks
        ? changesFrom(callbacks)
        : undefined;
      const matchingCallbacks =
        callbackSequence &&
        !callbackSequence.unknownValue &&
        callbackSequence.changes.length === waveformValues.length &&
        callbackSequence.changes.every(
          ({ value }, index) => value === waveformValues[index],
        )
          ? callbackSequence.changes
          : undefined;
      const commitEvents = new Map(
        commits.map((event) => [event.ordinal, event]),
      );
      const callbackLinks = matchingCallbacks
        ? nodes.flatMap((node) => {
            const callback = matchingCallbacks[(node.orderAtTick ?? 1) - 1];
            return callback &&
              normalizeBits(node.value, width) === callback.value
              ? [{ node: node.id, ordinal: callback.event.ordinal }]
              : [];
          })
        : [];
      const links = matchedNodes.flatMap(({ node, ordinal }) => {
        const commit = commitEvents.get(ordinal)!;
        if (commit.valueChangeOrdinal !== undefined) {
          const order = temporal.nodes[node].orderAtTick ?? 1;
          const callback = matchingCallbacks?.[order - 1]?.event;
          const evaluatedAssignment = assignmentsByOrdinal.get(
            commit.evaluationOrdinal!,
          );
          if (!callback || observedCommits.get(callback.ordinal) !== commit) {
            unverifiedCommitCallbacks.add(ordinal);
            return [];
          }
          if (
            evaluatedAssignment === undefined ||
            evaluatedAssignment !== assignmentsByOrdinal.get(ordinal)
          )
            return [];
        }
        return [
          { node, ordinal, assignment: assignmentsByOrdinal.get(ordinal) },
        ];
      });
      comparisons.push({
        ...base,
        status: "matched" as const,
        links,
        ...(callbackLinks.length ? { callbackOrdinals, callbackLinks } : {}),
        ...(unverifiedCommitCallbacks.size
          ? { unverifiedCommitCallbacks: [...unverifiedCommitCallbacks] }
          : {}),
      });
    }
  }
  return comparisons;
}

export function annotateRecordedValueChanges(
  temporal: ReturnType<typeof buildTemporalTrace>,
  comparisons: readonly ExecutionTransitionComparison[],
) {
  for (const { callbackLinks, links, restoredFromCallbacks } of comparisons) {
    if (restoredFromCallbacks)
      for (const { node } of links ?? [])
        temporal.nodes[node].restoredFromCallbacks = true;
    for (const { node, ordinal } of callbackLinks ?? []) {
      temporal.nodes[node].valueChangeOrdinal = ordinal;
      if (restoredFromCallbacks)
        temporal.nodes[node].restoredFromCallbacks = true;
    }
  }
  for (const edge of temporal.edges) {
    // A net can have matched input and output callbacks without a procedural
    // write probe. A delayed drive links callbacks in different time slots.
    const callbacks = edge.continuousCause ?? edge.driveDelay?.callbacks;
    if (callbacks) {
      temporal.nodes[edge.source].valueChangeOrdinal ??= callbacks.sourceOrdinal;
      temporal.nodes[edge.target].valueChangeOrdinal ??= callbacks.targetOrdinal;
    }
    if (
      edge.waitResumeCause === "orderedCallbacks" &&
      edge.waitResumeCallbackOrdinal !== undefined
    )
      temporal.nodes[edge.source].valueChangeOrdinal ??=
        edge.waitResumeCallbackOrdinal;
  }
  for (const edge of temporal.edges) {
    if (edge.timing !== "sameTickUnordered") continue;
    const source = traceCallbackOrdinal(temporal.nodes[edge.source]);
    const target = traceCallbackOrdinal(temporal.nodes[edge.target]);
    if (source === undefined || target === undefined || source === target)
      continue;
    edge.callbackOrder =
      source < target ? "sourceBeforeTarget" : "sourceAfterTarget";
  }
}

type ExecutionTransitionComparison = ReturnType<
  typeof correlateExecutionTransitions
>[number] & {
  restoredFromCallbacks?: true;
};

export function preserveDumpedTransitionEvidence(
  replay: ReturnType<typeof correlateExecutionTransitions>,
  dumped: ReturnType<typeof correlateExecutionTransitions>,
): ExecutionTransitionComparison[] {
  const byTick = new Map(
    replay.map((comparison) => [comparison.tick, comparison]),
  );
  return dumped.map((comparison) => {
    const restored = byTick.get(comparison.tick);
    if (
      comparison.status === "sequenceDiffers" &&
      restored?.status === "matched"
    )
      return {
        ...restored,
        waveformValues: comparison.waveformValues,
        recordedChangeValues: restored.waveformValues,
        restoredFromCallbacks: true,
      };
    if (
      comparison.status !== "valueChangesDiffer" ||
      restored?.status !== "valueChangesMatch" ||
      !restored.callbackLinks?.length
    )
      return comparison;
    return {
      ...comparison,
      restoredFromCallbacks: true,
      callbackLinks: restored.callbackLinks,
      ...(restored.links?.length ? { links: restored.links } : {}),
    };
  });
}

// Every observed storage change needs its own evaluation. Evaluations for
// same-value writes can be left unused. An attribution is unique when removing
// its edge makes it impossible to explain the complete callback sequence.
function uniqueCallbackEvaluations(candidates: Map<number, number[]>) {
  function match(excluded?: readonly [number, number]) {
    const owners = new Map<number, number>();
    function assign(callback: number, visited: Set<number>): boolean {
      for (const evaluation of candidates.get(callback)!) {
        if (
          visited.has(evaluation) ||
          (excluded?.[0] === callback && excluded[1] === evaluation)
        )
          continue;
        visited.add(evaluation);
        const owner = owners.get(evaluation);
        if (owner === undefined || assign(owner, visited)) {
          owners.set(evaluation, callback);
          return true;
        }
      }
      return false;
    }
    for (const callback of candidates.keys())
      if (!assign(callback, new Set())) return;
    return owners;
  }
  const unique = new Map<number, number>();
  for (const [evaluation, callback] of match() ?? [])
    if (!match([callback, evaluation])) unique.set(callback, evaluation);
  return unique;
}

function modportWriteValue(
  previous: string,
  current: string,
  bus: readonly [number, number],
  range: [number, number],
) {
  if (
    previous === current ||
    !rangeWithin(range, bus) ||
    !sliceTraceBits(previous, bus, ...range)
  )
    return;
  const value = sliceTraceBits(current, bus, ...range);
  if (!value) return;
  const offset = Math.abs(range[0] - bus[0]);
  if (
    previous.slice(0, offset) +
      value +
      previous.slice(offset + value.length) ===
    current
  )
    return value;
}

function callbackCommitMatches(
  commit: ResolvedEvent,
  callback: ResolvedEvent,
  prior?: string,
  layout?: readonly [number, number],
) {
  const value = callback.value?.toLowerCase();
  const previous = prior?.toLowerCase();
  const packed = commit.targetPackedRange;
  if (
    !matchesCommitCallback(commit, callback) ||
    !value ||
    !previous ||
    previous === value ||
    previous.length !== value.length ||
    (packed && (!layout || packed[0] !== layout[0] || packed[1] !== layout[1]))
  )
    return false;
  if (!commit.targetRange) return true;
  return (
    layout &&
    value.length === Math.abs(layout[0] - layout[1]) + 1 &&
    modportWriteValue(previous, value, layout, commit.targetRange) !== undefined
  );
}

function matchesCommitCallback(commit: ResolvedEvent, callback: ResolvedEvent) {
  if (
    callback.kind !== "signal-value-changed" ||
    commit.instance !== callback.instance ||
    commit.signal !== callback.signal ||
    commit.tick !== callback.tick ||
    commit.valueChangeOrdinal !== callback.ordinal ||
    callback.ordinal <= (commit.evaluationOrdinal ?? Infinity) ||
    callback.ordinal >= commit.ordinal ||
    !callback.value ||
    !commit.value
  )
    return false;
  const value = callback.value.toLowerCase();
  const range = commit.targetRange;
  const layout = commit.targetPackedRange;
  const written = range
    ? layout && value.length === Math.abs(layout[0] - layout[1]) + 1
      ? sliceTraceBits(value, layout, ...range)
      : undefined
    : value;
  return written === commit.value.toLowerCase();
}

export type NativeStatementWrite = {
  assignment: number;
  entryOrdinal: number;
  range: [number, number];
  rhsSample: string;
  rangeSource?: "rtl" | "waveform" | "waveform-candidates";
};

type TraceObservation = Awaited<ReturnType<typeof readTraceObservations>>["observations"][number];

export function nativeOperandSamples(
  observation: TraceObservation | undefined,
  events: readonly ExecutionEvent[],
) {
  if (!observation || observation.status !== "observed" || observation.historyTruncated ||
      observation.historyLimitedToTransition) return;
  const range = nativeStatementLayout(observation);
  if (!range || observation.width !== Math.abs(range[0] - range[1]) + 1) return;
  const callbacks = events.filter(({ kind }) => kind === "signal-value-changed");
  function firstAtOrAfter(history: readonly { tick: string }[], cursor: bigint) {
    let lo = 0;
    let hi = history.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (BigInt(history[mid].tick) < cursor) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  return (tick: string): TraceOperand[] | undefined => {
    const cursor = BigInt(tick);
    const sampleIndex = firstAtOrAfter(observation.history, cursor);
    const callbackIndex = firstAtOrAfter(callbacks, cursor);
    const prior = sampleIndex ? observation.history[sampleIndex - 1] : observation.initial;
    const bits = normalizeBits(prior?.value, observation.width);
    const lastCallback = callbacks[callbackIndex - 1];
    if (!prior || BigInt(prior.tick) >= cursor || bits === undefined ||
        (lastCallback && normalizeBits(lastCallback.value, observation.width) !== bits)) return;
    const known = new Set([bits]);
    let sample = sampleIndex;
    let callback = callbackIndex;
    // Keep the entering value and every value observed in this slot. The
    // delivered callback order need not be the statement's evaluation order.
    while (observation.history[sample]?.tick === tick || callbacks[callback]?.tick === tick) {
      if (sample - sampleIndex >= 16 ||
          observation.history[sample]?.tick !== tick || callbacks[callback]?.tick !== tick) return;
      const value = normalizeBits(observation.history[sample++].value, observation.width);
      if (value === undefined || normalizeBits(callbacks[callback++].value, observation.width) !== value) return;
      known.add(value);
    }
    return [...known].map(bits => ({ bits, range, width: observation.width, signed: observation.signed }));
  };
}

export function nativeStatementLayout(observation: TraceObservation): readonly [number, number] | undefined {
  if (observation.real || observation.projected) return;
  return observation.range ?? (observation.width === 1 ? [0, 0] : undefined);
}

function nativeEntryPositions(slot: readonly ResolvedEvent[], values: readonly (string | undefined)[]) {
  const positions = new Map<number, number>();
  let delivered = 0;
  let earliest = 0;
  for (const event of slot) {
    if (event.kind === "signal-value-changed") {
      delivered++;
      continue;
    }
    earliest = Math.max(earliest, delivered);
    const sample = event.targetValueAtEntry;
    if (sample !== undefined) {
      const bits = sample.toLowerCase();
      // The sample may already see a change whose callback is delivered later.
      // Keep the earliest feasible position when the same value recurs.
      while (earliest < values.length && values[earliest] !== bits) earliest++;
      if (earliest === values.length) return;
    }
    positions.set(event.ordinal, earliest);
  }
  return positions;
}

export function matchNativeStatementWrites(
  events: readonly ResolvedEvent[],
  observation: TraceObservation | undefined,
) {
  const matches = new Map<number, NativeStatementWrite>();
  const changes = new Map<string, CallbackSlot>();
  const layout = observation && nativeStatementLayout(observation);
  if (!observation || !layout || observation.historyTruncated ||
      observation.width !== Math.abs(layout[0] - layout[1]) + 1)
    return { matches, changes };
  const slots = new Map<string, ResolvedEvent[]>();
  for (const event of events) {
    if (event.kind !== "assignment-entered" && event.kind !== "signal-value-changed") continue;
    const slot = slots.get(event.tick) ?? [];
    slot.push(event);
    slots.set(event.tick, slot);
  }
  let previous = observation.initial;
  let historyIndex = 0;
  for (const [tick, slot] of slots) {
    while (historyIndex < observation.history.length &&
        BigInt(observation.history[historyIndex].tick) < BigInt(tick)) {
      previous = observation.history[historyIndex++];
    }
    const prior = normalizeBits(previous?.value, observation.width);
    if (!previous || !prior || BigInt(previous.tick) >= BigInt(tick)) continue;
    const callbacks = slot.filter(({ kind }) => kind === "signal-value-changed");
    const entries = slot.filter(({ kind }) => kind === "assignment-entered");
    if (!callbacks.length || callbacks.length > 32) continue;
    // Validate the full vector even when the graph displays only one bit.
    const captured = callbacks.map(({ value }) => normalizeBits(value, observation.width));
    const dumped: (string | undefined)[] = [];
    for (let index = historyIndex; observation.history[index]?.tick === tick; index++)
      dumped.push(normalizeBits(observation.history[index].value, observation.width));
    if (captured.length !== dumped.length ||
        captured.some((value, index) => value === undefined || value !== dumped[index])) continue;
    changes.set(tick, {
      before: prior,
      callbacks: callbacks.map(({ ordinal }, index) => ({ ordinal, value: captured[index]! })),
    });
    if (entries.length > 128 || entries.some(({ statementTarget }) => !statementTarget)) continue;
    const entryPositions = nativeEntryPositions(slot, [prior, ...captured]);
    if (!entryPositions) continue;
    const candidates = new Map<number, number[]>();
    const matchingRanges = new Map<number, Map<number, [number, number][]>>();
    for (const [index, callback] of callbacks.entries()) {
      const before = index ? captured[index - 1] : prior;
      const after = captured[index];
      if (!before || !after) break;
      const options = new Map<number, [number, number][]>();
      for (const entry of entries) {
        // VCS can dispatch a blocking write's callback after later statement entries.
        if (entry.ordinal >= callback.ordinal || entryPositions.get(entry.ordinal)! > index) continue;
        const { attemptedRange, writableRange, candidateRanges } = entry.statementTarget!;
        const ranges = candidateRanges ?? (writableRange ? [writableRange] : []);
        const possible = ranges.filter(range => {
          const attempted = attemptedRange ?? range;
          const rhsWidth = Math.abs(attempted[0] - attempted[1]) + 1;
          const value = modportWriteValue(before, after, layout, range);
          if (value === undefined) return false;
          // A write with an unsampled RHS can still account for a change in its range.
          if (!entry.rhsSample || entry.rhsSample.length < rhsWidth) return true;
          const rhs = entry.rhsSample.slice(-rhsWidth).toLowerCase();
          const offset = entry.writeKind === "blocking"
            ? Math.abs(range[0] - attempted[0])
            : rhs.length - value.length;
          return value === rhs.slice(offset, offset + value.length);
        });
        if (possible.length) options.set(entry.ordinal, possible);
      }
      candidates.set(callback.ordinal, [...options.keys()]);
      matchingRanges.set(callback.ordinal, options);
    }
    if (candidates.size !== callbacks.length) continue;
    const byOrdinal = new Map(entries.map((entry) => [entry.ordinal, entry]));
    for (const [callback, ordinal] of uniqueCallbackEvaluations(candidates)) {
      const entry = byOrdinal.get(ordinal)!;
      const ranges = matchingRanges.get(callback)?.get(ordinal);
      if (ranges?.length !== 1) continue;
      const [range] = ranges;
      const attempted = entry.statementTarget?.attemptedRange ?? range;
      if (!entry.rhsSample ||
          entry.rhsSample.length < Math.abs(attempted[0] - attempted[1]) + 1) continue;
      matches.set(callback, {
        assignment: entry.statementTarget!.assignment,
        entryOrdinal: ordinal,
        range,
        rhsSample: entry.rhsSample!,
        ...(entry.statementTarget?.rangeSource ? { rangeSource: entry.statementTarget.rangeSource } : {}),
      });
    }
  }
  return { matches, changes };
}

function verifiedObservedCommits(
  commits: readonly ResolvedEvent[],
  callbacks: readonly ResolvedEvent[],
  layout?: readonly [number, number],
  initial?: string,
) {
  const anchored = new Map<number, ResolvedEvent | null>();
  for (const commit of commits) {
    const callback = commit.valueChangeOrdinal;
    if (callback !== undefined)
      anchored.set(callback, anchored.has(callback) ? null : commit);
  }
  const confirmed = new Map<number, ResolvedEvent>();
  for (const [index, callback] of callbacks.entries()) {
    const commit = anchored.get(callback.ordinal);
    if (
      commit &&
      callbackCommitMatches(
        commit,
        callback,
        callbacks[index - 1]?.value ?? initial,
        layout,
      )
    )
      confirmed.set(callback.ordinal, commit);
  }
  return confirmed;
}

function matchObservedCommits(
  commits: ReadonlyMap<number, ResolvedEvent>,
  nodes: readonly { node: number; ordinal: number }[],
  events: readonly ResolvedEvent[],
  assignments: ReadonlyMap<number, number>,
) {
  const byOrdinal = new Map(events.map((event) => [event.ordinal, event]));
  return nodes.flatMap(({ node, ordinal }) => {
    const commit = commits.get(ordinal);
    if (!commit) return [];
    const assignment = assignments.get(commit.ordinal);
    const evaluationOrdinal = commit.evaluationOrdinal;
    const evaluation = byOrdinal.get(evaluationOrdinal!);
    if (
      assignment === undefined ||
      assignments.get(evaluationOrdinal!) !== assignment ||
      evaluation?.kind !== "assignment-evaluated" ||
      evaluation.tick !== commit.tick
    )
      return [];
    return [{ node, ordinal: commit.ordinal, assignment }];
  });
}

export function matchRecordedModportComponents(
  trace: VideTrace,
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  temporal: ReturnType<typeof buildTemporalTrace>,
  comparisons: ReturnType<typeof correlateExecutionTransitions>,
  recordings: ReadonlyMap<
    number,
    Awaited<ReturnType<typeof readExecutionEvidence>>
  >,
  dirtySources: ReadonlySet<string>,
) {
  const matches = new Map<string, RecordedModportComponent>();
  const overlapping = new Set<number>();
  for (const { overlappingModportWrite, targets } of trace.assignments)
    if (overlappingModportWrite && targets.length === 1)
      overlapping.add(targets[0]);
  if (!overlapping.size) return matches;

  const components = new Map<number, number[]>();
  trace.assignments.forEach(({ targets }, id) => {
    for (const target of targets) {
      if (!overlapping.has(target)) continue;
      const entries = components.get(target) ?? [];
      entries.push(id);
      components.set(target, entries);
    }
  });

  const observations = new Map(
    evidence.observations.map((item) => [item.signal, item]),
  );
  if (evidence.wholeRoot) observations.set(trace.root, evidence.wholeRoot);
  const callbacks = new Map<number, ExecutionEvent[]>();
  const evaluations = new Map<number, Map<number, ResolvedEvent[]>>();
  function componentEvaluations(id: number) {
    if (!evaluations.has(id)) {
      const entries = new Map<number, ResolvedEvent[]>();
      const recording = recordings.get(id);
      if (
        recording?.events.some(({ kind }) => kind === "assignment-evaluated")
      ) {
        const events = new Map(
          recording.events.map((event) => [event.ordinal, event]),
        );
        for (const link of linkExecutionAssignments(
          trace,
          recording,
          dirtySources,
          id,
        )) {
          if (link.kind !== "assignment-evaluated") continue;
          const group = entries.get(link.assignment) ?? [];
          group.push(events.get(link.ordinal)!);
          entries.set(link.assignment, group);
        }
      }
      evaluations.set(id, entries);
    }
    return evaluations.get(id)!;
  }
  function windowSeed(id: number, firstCallbackTick?: string) {
    if (recordings.get(id)?.start !== evidence.historyStart) return;
    const observation = observations.get(id);
    if (
      observation?.initial &&
      (firstCallbackTick === undefined ||
        BigInt(observation.initial.tick) < BigInt(firstCallbackTick))
    )
      return observation.initial.value;
    if (firstCallbackTick === undefined || observation?.historyTruncated)
      return;
    // A dump can contain its initial sample exactly at the window boundary.
    return observation?.history?.findLast(
      ({ tick }) => BigInt(tick) < BigInt(firstCallbackTick),
    )?.value;
  }
  function changes(id: number) {
    if (callbacks.has(id)) return callbacks.get(id);
    const recording = recordings.get(id);
    if (
      recording?.waveformMatch !== "verified" ||
      recording.truncated ||
      recording.observationCoverage?.status !== "complete"
    )
      return;
    const events = recording.events.filter(
      ({ kind }) => kind === "signal-value-changed",
    );
    callbacks.set(id, events);
    return events;
  }

  const slots = new Map<string, Map<number, number>>();
  function pairedEvaluations(
    id: number,
    tick: string,
    assignments: number[],
    target: { width: number; range: readonly [number, number] },
    targetChanges: ExecutionEvent[],
    measured: Map<number, ResolvedEvent[]>,
  ) {
    const key = id + ":" + tick;
    const cached = slots.get(key);
    if (cached) return cached;
    const pairs = new Map<number, number>();
    slots.set(key, pairs);
    const recording = recordings.get(id)!;
    const evaluations = recording.events.filter(
      (event) => event.tick === tick && event.kind === "assignment-evaluated",
    );
    const callbacks = targetChanges
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.tick === tick);
    if (evaluations.length > 128 || callbacks.length > 32) return pairs;

    const linked = new Set(
      [...measured.values()].flatMap((events) =>
        events.map(({ ordinal }) => ordinal),
      ),
    );
    if (evaluations.some(({ ordinal }) => !linked.has(ordinal))) return pairs;
    const candidates = new Map<number, number[]>();
    for (const { event, index } of callbacks) {
      const previous = (
        targetChanges[index - 1]?.value ?? windowSeed(id, event.tick)
      )?.toLowerCase();
      const current = event.value?.toLowerCase();
      if (previous?.length !== target.width || current?.length !== target.width)
        return pairs;
      candidates.set(
        event.ordinal,
        assignments.flatMap((assignment) => {
          const range = trace.assignments[assignment].targetRange!;
          const value = modportWriteValue(
            previous,
            current,
            target.range,
            range,
          );
          return value === undefined
            ? []
            : measured
                .get(assignment)!
                .flatMap((evaluation) =>
                  evaluation.ordinal < event.ordinal &&
                  evaluation.value?.toLowerCase() === value
                    ? [evaluation.ordinal]
                    : [],
                );
        }),
      );
    }
    const unique = uniqueCallbackEvaluations(candidates);
    slots.set(key, unique);
    return unique;
  }

  for (const { status, callbackLinks } of comparisons) {
    if (status !== "valueChangesMatch" || !callbackLinks) continue;
    for (const { node, ordinal } of callbackLinks) {
      const point = temporal.nodes[node];
      const candidates = components.get(point.signal);
      const target = observations.get(point.signal);
      const bit = point.bit;
      if (!candidates || !target?.range) continue;
      const targetChanges = changes(point.signal);
      const index =
        targetChanges?.findIndex((event) => event.ordinal === ordinal) ?? -1;
      if (!targetChanges || index < 0) continue;
      const previous = (
        targetChanges[index - 1]?.value ??
        windowSeed(point.signal, targetChanges[index].tick)
      )?.toLowerCase();
      const current = targetChanges[index].value?.toLowerCase();
      if (
        !previous ||
        !current ||
        current.length !== target.width ||
        previous.length !== target.width
      )
        continue;

      // A callback observes storage. Compare the whole changed word against
      // each component without inferring the simulator's evaluation order.
      const group = candidates;
      if (group.length < 2) continue;
      if (
        group.some((assignment) => {
          const candidate = trace.assignments[assignment];
          const dataInputs = candidate.inputs.filter(
            ({ kind }) => kind === "data",
          );
          const { location } = candidate;
          return (
            candidate.kind !== "blocking" ||
            !candidate.overlappingModportWrite ||
            candidate.hasUnresolvedOperands ||
            candidate.targets.length !== 1 ||
            !location.uri.startsWith("file:") ||
            dirtySources.has(fileURLToPath(location.uri)) ||
            candidate.hierarchicalTargets?.length !== 1 ||
            !candidate.hierarchicalTargets[0].interfaceComponent ||
            dataInputs.length !== 1 ||
            dataInputs[0].hierarchical ||
            candidate.value?.op !== "slice" ||
            !candidate.targetRange
          );
        })
      )
        continue;
      const first = trace.assignments[group[0]];
      const site = first.location.range.start;
      const multipleWriters = group.some((id) => {
        const assignment = trace.assignments[id];
        return (
          assignment.instance !== first.instance ||
          assignment.location.uri !== first.location.uri ||
          assignment.location.range.start.line !== site.line ||
          assignment.location.range.start.character !== site.character
        );
      });
      const sourceEvaluations = componentEvaluations(point.signal);
      const measured = new Map(
        group.map((assignment) => [
          assignment,
          sourceEvaluations
            .get(assignment)
            ?.filter(
              ({ tick, value }) => tick === point.tick && value !== undefined,
            ) ?? [],
        ]),
      );
      const coverage = recordings.get(point.signal)?.coverage;
      const measuredGroup =
        coverage?.declared &&
        coverage.checkedThrough !== undefined &&
        BigInt(coverage.declared.start) <= BigInt(point.tick) &&
        BigInt(coverage.checkedThrough) >= BigInt(point.tick) &&
        coverage.gaps.every((gap) => gap === "unobservedCommit") &&
        [...measured.values()].every((events) => events.length > 0);
      if (multipleWriters && !measuredGroup) continue;
      const paired = measuredGroup
        ? pairedEvaluations(
            point.signal,
            point.tick,
            group,
            { width: target.width, range: target.range },
            targetChanges,
            measured,
          ).get(ordinal)
        : undefined;
      if (multipleWriters && paired === undefined) continue;
      let supported = true;
      const compatible: RecordedModportComponent[] = [];
      for (const assignment of group) {
        const candidate = trace.assignments[assignment];
        const range = candidate.targetRange!;
        if (bit !== undefined && !rangeWithin([bit, bit], range)) continue;
        const operand = candidate.inputs.find(({ kind }) => kind === "data")!;
        const next = modportWriteValue(previous, current, target.range, range);
        if (next === undefined) continue;
        const match = { assignment, ordinal, range };
        if (measuredGroup) {
          const matching = measured
            .get(assignment)!
            .filter(
              (event) =>
                event.ordinal < ordinal && event.value?.toLowerCase() === next,
            );
          if (matching.some((event) => event.ordinal === paired)) {
            compatible.push({ ...match, evaluationOrdinal: paired });
            break;
          }
          if (paired === undefined && matching.length) compatible.push(match);
          continue;
        }
        const value = candidate.value!;
        const layout = observations.get(operand.signal);
        const inputChanges = changes(operand.signal);
        const sameTick = inputChanges?.filter(
          ({ tick }) => tick === point.tick,
        );
        const before =
          inputChanges?.findLast(
            ({ tick }) => BigInt(tick) < BigInt(point.tick),
          )?.value ?? windowSeed(operand.signal);
        if (
          !layout ||
          layout.projected ||
          before === undefined ||
          !sameTick ||
          sameTick.length > 64
        ) {
          supported = false;
          break;
        }
        const samples = [before, ...sameTick.map(({ value }) => value)].map(
          (bits) => {
            if (bits?.length !== layout.width) return undefined;
            return evaluateTraceValue(value, next.length, (id) =>
              id === operand.signal
                ? {
                    bits,
                    width: layout.width,
                    signed: layout.signed,
                    range: layout.range,
                  }
                : undefined,
            )?.bits;
          },
        );
        if (samples.some((value) => value === undefined)) {
          supported = false;
          break;
        }
        if (samples.includes(next)) compatible.push(match);
      }
      if (supported && compatible.length === 1)
        matches.set(temporalTransitionKey(point), compatible[0]);
    }
  }
  return matches;
}

export function reachedWriteEvents(
  events: readonly ResolvedEvent[],
  comparisons: ReturnType<typeof correlateExecutionTransitions>,
  bit?: number,
) {
  const ticks = new Set(comparisons.map(({ tick }) => tick));
  const ordinals = new Set<number>();
  for (const event of events) {
    if (
      !ticks.has(event.tick) ||
      (event.kind !== "assignment-evaluated" && !finishesEvaluation(event))
    )
      continue;
    const range = event.targetRange;
    if (
      bit !== undefined &&
      range &&
      (bit < Math.min(...range) || bit > Math.max(...range))
    )
      continue;
    ordinals.add(event.ordinal);
    if (event.evaluationOrdinal !== undefined)
      ordinals.add(event.evaluationOrdinal);
    if (event.replacementOrdinal !== undefined)
      ordinals.add(event.replacementOrdinal);
  }
  return events.filter(({ ordinal }) => ordinals.has(ordinal));
}

export function executionTransitionReport(
  comparisons: readonly ExecutionTransitionComparison[],
  signal?: string,
) {
  if (!comparisons.length) return "";
  const messages = {
    matched: "Recorded commits match the waveform changes.",
    initialSampleMatched:
      "A recorded commit supplies the initial waveform sample.",
    initialPackedSampleMatched:
      "Recorded commits account for bits in the initial packed sample.",
    packedChangesMatched:
      "Several recorded commits account for the changed bits in one waveform transition.",
    partiallyMatched:
      "Recorded commits match the unaffected bits at the end of this time slot.",
    incomplete:
      "The available waveform or execution history leaves this tick unresolved.",
    sequenceDiffers:
      "The recorded commit changes differ from the waveform changes.",
    approximateCommitTiming:
      "The matching sequence includes writes sampled at the end of the time slot.",
    valueChangesMatch:
      "The simulator's value-change callbacks match the waveform changes.",
    valueChangesDiffer:
      "The simulator's value-change callbacks differ from the waveform changes.",
  };
  return [
    "",
    (comparisons.some(({ callbackOrdinals }) => callbackOrdinals !== undefined)
      ? "## Waveform and simulator value changes"
      : "## Waveform changes and recorded commits") +
      (signal === undefined ? "" : " for " + clean(signal)),
    "",
    ...comparisons.flatMap(
      ({
        tick,
        status,
        waveformValues,
        commitOrdinals,
        callbackOrdinals,
        callbackLinks,
        unverifiedCommitCallbacks,
        restoredFromCallbacks,
        recordedChangeValues,
        links,
        startupPacked,
        packedChanges,
      }) => [
        "- Tick " + tick + " · " + messages[status],
        ...(restoredFromCallbacks
          ? [
              "  - Time graph restored ordered changes from the verified callbacks.",
            ]
          : []),
        ...(waveformValues.length
          ? ["  - Waveform changes · " + waveformValues.join(" → ")]
          : []),
        ...(recordedChangeValues?.length
          ? ["  - Recorded changes · " + recordedChangeValues.join(" → ")]
          : []),
        ...(commitOrdinals.length
          ? ["  - Recorded commit ordinals · " + commitOrdinals.join(", ")]
          : []),
        ...(callbackOrdinals?.length
          ? [
              "  - Value-change callback ordinals · " +
                callbackOrdinals.join(", "),
            ]
          : []),
        ...(unverifiedCommitCallbacks?.length
          ? [
              "  - Commit callbacks could not be verified · " +
                unverifiedCommitCallbacks.join(", "),
            ]
          : []),
        ...(callbackLinks ?? []).map(
          ({ node, ordinal }) =>
            "  - Time graph node " +
            node +
            " · Value-change callback " +
            ordinal,
        ),
        ...(links ?? []).map(
          ({ node, ordinal, assignment }) =>
            "  - Time graph node " +
            node +
            " · Commit " +
            ordinal +
            (assignment === undefined
              ? ""
              : " · RTL assignment " + (assignment + 1)),
        ),
        ...(packedChanges
          ? ["  - Verified changed bits · " + packedChanges.bitLinks.length]
          : []),
        ...(startupPacked
          ? [
              "  - Verified bits · " +
                startupPacked.bitLinks.length +
                " / " +
                (Math.abs(startupPacked.layout[0] - startupPacked.layout[1]) +
                  1),
            ]
          : []),
      ],
    ),
    "",
  ].join("\n");
}

export function recordedWriters(
  temporal: ReturnType<typeof buildTemporalTrace>,
  comparisons: ReturnType<typeof correlateExecutionTransitions>,
  events: readonly ResolvedEvent[],
  dirtySources?: ReadonlySet<string>,
  assignments: ReturnType<typeof linkExecutionAssignments> = [],
  coverageStart?: string,
  rootWordId?: number,
) {
  const byOrdinal = new Map(events.map((event) => [event.ordinal, event]));
  const writers = new Map<string, RecordedWriter | RecordedWordAttribution>();
  const words = new Set(temporal.wordSignals?.map(({ id }) => id));
  if (rootWordId !== undefined) words.add(rootWordId);
  const byAssignment = new Map(
    assignments.map(({ ordinal, assignment }) => [ordinal, assignment]),
  );
  const outcomes = words.size
    ? events.filter(
        ({ kind, tick }) =>
          (kind === "assignment-committed" ||
            kind === "assignment-unobserved") &&
          (coverageStart === undefined ||
            BigInt(tick) >= BigInt(coverageStart)),
      )
    : [];
  const unobserved = new Map<string, ResolvedEvent[]>();
  for (const event of outcomes) {
    if (event.kind !== "assignment-unobserved") continue;
    const pending = unobserved.get(event.tick) ?? [];
    pending.push(event);
    unobserved.set(event.tick, pending);
  }
  for (const comparison of comparisons) {
    const packed = comparison.startupPacked ?? comparison.packedChanges;
    if (packed) {
      const { node, layout, bitLinks } = packed;
      const matched = new Set(bitLinks.map(({ offset }) => offset));
      const unmatched = comparison.startupPacked
        ? Array.from({ length: Math.abs(layout[0] - layout[1]) + 1 }, (_, offset) => offset)
            .filter(offset => !matched.has(offset))
        : [];
      writers.set(temporalTransitionKey(temporal.nodes[node]), {
        wordWriters: packedBitWriters(packed, byOrdinal, dirtySources),
        unresolved: packedOffsetRanges(layout, unmatched),
      });
      continue;
    }
    const snapshot = comparison.wordSnapshot;
    const links = snapshot
      ? [
          {
            node: snapshot.node,
            ordinal: snapshot.ordinal,
            assignment: undefined,
          },
        ]
      : (comparison.links ?? []);
    for (const { node, ordinal, assignment } of links) {
      if (assignment === undefined && !snapshot) continue;
      const commit = byOrdinal.get(ordinal);
      const evaluation =
        commit?.evaluationOrdinal === undefined
          ? undefined
          : byOrdinal.get(commit.evaluationOrdinal);
      const point = temporal.nodes[node];
      const key = temporalTransitionKey(point);
      const writer =
        assignment === undefined
          ? undefined
          : recordedWriter(
              assignment,
              ordinal,
              commit,
              evaluation,
              dirtySources,
            );
      const layout = snapshot?.layout ?? commit?.targetPackedRange;
      if (
        (snapshot || comparison.status === "matched") &&
        words.has(point.signal) &&
        point.bit === undefined &&
        layout &&
        point.value &&
        normalizeBits(point.value, Math.abs(layout[0] - layout[1]) + 1) ===
          point.value
      ) {
        const remaining = new Set(
          Array.from(point.value, (_, offset) => offset),
        );
        const unresolved = new Set<number>(snapshot?.excluded);
        for (const offset of unresolved) remaining.delete(offset);
        const wordWriters: RecordedWordWriter[] = [];
        let currentTick: string | undefined;
        const offsets = (range: [number, number] | undefined) => {
          if (!range || !rangeWithin(range, layout)) return [...remaining];
          const first = Math.abs(range[0] - layout[0]);
          const last = Math.abs(range[1] - layout[0]);
          return [...remaining].filter(
            (offset) => offset >= first && offset <= last,
          );
        };
        const direction = layout[0] <= layout[1] ? 1 : -1;
        const ranges = (selected: Iterable<number>) =>
          packedOffsetRanges(layout, selected);
        for (
          let index = outcomes.length - 1;
          index >= 0 && remaining.size;
          index--
        ) {
          const part = outcomes[index];
          if (part.ordinal > ordinal) continue;
          if (part.tick !== currentTick) {
            currentTick = part.tick;
            // Unobserved outcomes can follow commits from the same slot. They
            // hide only the bits those writes could have reached.
            const losses = unobserved.get(currentTick) ?? [];
            for (const offset of remaining) {
              const bit = layout[0] + offset * direction;
              if (
                losses.some(({ targetRange }) =>
                  unobservedWriteMayAffect(targetRange, bit),
                )
              ) {
                remaining.delete(offset);
                unresolved.add(offset);
              }
            }
          }
          if (part.kind !== "assignment-committed") continue;
          const selected = offsets(part.targetRange);
          if (!selected.length) continue;
          const mapped = byAssignment.get(part.ordinal);
          const evaluated =
            part.evaluationOrdinal === undefined
              ? undefined
              : byOrdinal.get(part.evaluationOrdinal);
          const range = part.targetRange ?? layout;
          const first = Math.abs(range[0] - layout[0]);
          const value = part.value?.toLowerCase();
          const confirmed =
            mapped !== undefined &&
            evaluated?.kind === "assignment-evaluated" &&
            evaluated.ordinal < part.ordinal &&
            byAssignment.get(evaluated.ordinal) === mapped &&
            (part.writeKind === "blocking" ||
              (part.writeKind === "nonblocking" &&
                part.timing === "simulator-commit")) &&
            (!part.targetPackedRange ||
              (part.targetPackedRange[0] === layout[0] &&
                part.targetPackedRange[1] === layout[1])) &&
            rangeWithin(range, layout) &&
            value?.length === Math.abs(range[0] - range[1]) + 1;
          const surviving = [];
          for (const offset of selected) {
            remaining.delete(offset);
            if (confirmed && point.value[offset] === value?.[offset - first])
              surviving.push(offset);
            else unresolved.add(offset);
          }
          if (mapped !== undefined && surviving.length) {
            const entry: RecordedWordWriter = recordedWriter(
              mapped,
              part.ordinal,
              part,
              evaluated,
              dirtySources,
            );
            if (surviving.length !== value?.length)
              entry.contributingRanges = ranges(surviving);
            wordWriters.push(entry);
          }
        }
        for (const offset of remaining) unresolved.add(offset);
        if (wordWriters.length || snapshot) {
          writers.set(key, {
            writer,
            wordWriters: wordWriters.reverse(),
            unresolved: ranges(unresolved),
          });
          continue;
        }
      }
      if (writer) writers.set(key, writer);
    }
  }
  return writers;
}

type PackedBitAttribution = {
  layout: readonly [number, number];
  bitLinks: { offset: number; ordinal: number; assignment: number }[];
};

// A single callback can cover several disjoint components. Without a
// callback, only a verified rewrite of every bit can explain a held word.
function matchPackedWrites(
  before: string,
  after: string,
  layout: readonly [number, number],
  callback: ExecutionEvent | undefined,
  commits: readonly ExecutionEvent[],
  evaluations: ReadonlyMap<number, ExecutionEvent>,
  assignments: ReadonlyMap<number, number>,
): PackedBitAttribution | undefined {
  const width = Math.abs(layout[0] - layout[1]) + 1;
  if (commits.length < 2 || commits.length !== evaluations.size ||
      commits.length > width || before.length !== width ||
      (callback ? normalizeBits(callback.value, width) !== after : before !== after)) return;
  const slot = callback ?? commits[0];
  const expected = [...before];
  const covered = new Set<number>();
  const bitLinks: PackedBitAttribution["bitLinks"] = [];
  const writers = new Set<number>();
  const finished = new Set<number>();
  for (const commit of commits) {
    const evaluation = evaluations.get(commit.evaluationOrdinal!);
    const assignment = assignments.get(commit.ordinal);
    const range = commit.targetRange;
    const packed = commit.targetPackedRange;
    if (commit.timing !== "simulator-commit" || commit.writeKind !== commits[0].writeKind ||
        !evaluation || !matchesLiveEvaluation(commit, evaluation) ||
        finished.has(evaluation.ordinal) || assignment === undefined || assignments.get(evaluation.ordinal) !== assignment ||
        slot.instance !== commit.instance || slot.signal !== commit.signal || slot.tick !== commit.tick ||
        (callback && (evaluation.ordinal >= callback.ordinal || callback.ordinal >= commit.ordinal)) ||
        (commit.valueChangeOrdinal !== undefined && commit.valueChangeOrdinal !== callback?.ordinal) ||
        !packed || packed[0] !== layout[0] || packed[1] !== layout[1] || !range || !rangeWithin(range, layout))
      return;
    finished.add(evaluation.ordinal);
    const start = Math.abs(range[0] - layout[0]);
    const bits = normalizeBits(commit.value, Math.abs(range[0] - range[1]) + 1);
    if (!bits) return;
    for (let index = 0; index < bits.length; index++) {
      const offset = start + index;
      if (covered.has(offset)) return;
      covered.add(offset);
      const value = bits[index];
      expected[offset] = value;
      if (callback && before[offset] === value) continue;
      writers.add(commit.ordinal);
      bitLinks.push({ offset, ordinal: commit.ordinal, assignment });
    }
  }
  if (writers.size > 1 && expected.join("") === after && (callback || covered.size === width))
    return { layout, bitLinks };
}

function packedCursorWrite(
  tick: string,
  value: string,
  packed: PackedBitAttribution,
  slot: readonly ResolvedEvent[],
  dirtySources?: ReadonlySet<string>,
): RecordedCursorWrite {
  const events = new Map(slot.map(event => [event.ordinal, event]));
  const wordWriters = packedBitWriters(packed, events, dirtySources);
  wordWriters.sort((a, b) => b.commitOrdinal - a.commitOrdinal);
  return { tick, value, writer: wordWriters[0], wordWriters };
}

function packedBitWriters(
  { layout, bitLinks }: PackedBitAttribution,
  events: ReadonlyMap<number, ResolvedEvent>,
  dirtySources?: ReadonlySet<string>,
): RecordedWordWriter[] {
  const byCommit = new Map<number, { assignment: number; offsets: number[] }>();
  for (const { offset, ordinal, assignment } of bitLinks) {
    const group = byCommit.get(ordinal) ?? { assignment, offsets: [] };
    group.offsets.push(offset);
    byCommit.set(ordinal, group);
  }
  return [...byCommit].map(([ordinal, { assignment, offsets }]) => {
    const commit = events.get(ordinal);
    return {
      ...recordedWriter(assignment, ordinal, commit, events.get(commit?.evaluationOrdinal ?? -1), dirtySources),
      contributingRanges: packedOffsetRanges(layout, offsets),
    };
  });
}

function packedOffsetRanges(
  layout: readonly [number, number],
  offsets: Iterable<number>,
) {
  const direction = layout[0] <= layout[1] ? 1 : -1;
  const ranges: [number, number][] = [];
  for (const offset of [...offsets].sort((left, right) => left - right)) {
    const bit = layout[0] + offset * direction;
    const previous = ranges.at(-1);
    if (previous && bit === previous[1] + direction) previous[1] = bit;
    else ranges.push([bit, bit]);
  }
  return ranges;
}

function recordedWriter(
  assignment: number,
  ordinal: number,
  commit?: ResolvedEvent,
  evaluation?: ResolvedEvent,
  dirtySources?: ReadonlySet<string>,
): RecordedWriter {
  const externalSteps = evaluation?.resolvedExternalSteps?.map((step) =>
    dirtySources?.has(step.source.file)
      ? {
          ...step,
          source: { ...step.source, identity: "changed" as const },
        }
      : step,
  );
  return {
    assignment,
    commitOrdinal: ordinal,
    ...(commit?.targetRange ? { targetRange: commit.targetRange } : {}),
    ...(commit?.attemptedTargetRange
      ? { attemptedTargetRange: commit.attemptedTargetRange }
      : {}),
    ...(evaluation
      ? {
          evaluation: {
            ordinal: evaluation.ordinal,
            tick: evaluation.tick,
            ...(evaluation.value !== undefined
              ? { value: evaluation.value }
              : {}),
            ...(evaluation.operandValues
              ? { operandValues: evaluation.operandValues }
              : {}),
            ...(evaluation.guardEntryValues
              ? { guardEntryValues: evaluation.guardEntryValues }
              : {}),
            ...(evaluation.guardEntryTicks
              ? { guardEntryTicks: evaluation.guardEntryTicks }
              : {}),
            ...(evaluation.guardEntryNextOrdinals
              ? { guardEntryNextOrdinals: evaluation.guardEntryNextOrdinals }
              : {}),
            ...(externalSteps ? { externalSteps } : {}),
          },
        }
      : {}),
  };
}

type LiveCommitHistory = {
  history: { tick: string; value: string | undefined }[];
};

export async function prepareLiveWriteTrace(
  trace: VideTrace,
  target: ExecutionSignal & { id: number },
  events: readonly ExecutionEvent[],
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  dirtyFiles: ReadonlySet<string>,
  sampled?: {
    probes: ReadonlySet<string>;
    statements: readonly LiveSourceStatement[];
  },
  vcsProbes?: ReadonlySet<string>,
) {
  const observation = evidence.observations.find(
    ({ signal }) => signal === target.id,
  );
  const whole = observation?.projected ? evidence.wholeRoot : observation;
  if (
    observation?.status !== "observed" ||
    whole?.signal !== target.id ||
    whole.historyTruncated ||
    !events.some(({ kind }) => kind === "assignment-committed") ||
    !/^[A-Za-z_$][\w$]*$/.test(target.signal)
  )
    return;

  const candidateAssignments = trace.assignments.filter(
    ({ location }) =>
      !location.uri.startsWith("file:") ||
      !dirtyFiles.has(fileURLToPath(location.uri)),
  );
  const statements =
    sampled?.statements ??
    (await vcsExecutionStatements(
      { ...trace, root: target.id, assignments: candidateAssignments },
      target.instance,
      target.signal,
      dirtyFiles,
    ));
  const sources = new Map(
    statements.map((statement) => [statement.statementId, statement] as const),
  );
  if (sampled && !coversLiveWriters(trace, target.id, sampled, dirtyFiles))
    return;
  const resolved = events.map((event): ResolvedEvent => {
    const statement = event.statementId && sources.get(event.statementId);
    return statement && event.processId === statement.processId
      ? { ...event, source: { ...statement.source, identity: "matched" } }
      : event;
  });
  const links = linkExecutionAssignments(
    trace,
    { events: resolved, cursor: undefined },
    dirtyFiles,
    target.id,
  );
  const assignments = new Map(
    links.map(({ ordinal, assignment }) => [ordinal, assignment]),
  );
  const slots = new Map<string, ExecutionEvent[]>();
  const evaluations = new Map<number, ExecutionEvent>();
  for (const event of events) {
    if (event.signal !== target.signal || event.instance !== target.instance)
      continue;
    if (event.kind === "assignment-evaluated")
      evaluations.set(event.ordinal, event);
    const slot = slots.get(event.tick) ?? [];
    slot.push(event);
    slots.set(event.tick, slot);
  }
  const transitions = new Map<
    string,
    {
      before: string;
      value: string;
      callback?: ExecutionEvent;
      writer?: { commit: ExecutionEvent; evaluation: ExecutionEvent };
    }[]
  >();
  const coalesced = new Map<string, { callback: ExecutionEvent; packed: PackedBitAttribution }>();
  const coversVcsRuntime = vcsProbes && coversLiveWriters(
    { ...trace, assignments: trace.assignments.filter(({ initializationAtStart }) => !initializationAtStart) },
    target.id, { probes: vcsProbes, statements }, dirtyFiles, true,
  );
  const selectedValue = (value: string) =>
    observation.bit === undefined
      ? value
      : sliceTraceBits(value, whole.range, observation.bit, observation.bit);
  const touchesSelection = (event: ExecutionEvent) =>
    unobservedWriteMayAffect(event.targetRange, observation.bit);
  let cursorWrite: RecordedCursorWrite | undefined;
  for (const [tick, slot] of slots) {
    if (
      slot.some(
        (event) =>
          (event.kind === "assignment-evaluated" ||
            event.kind === "assignment-unobserved" ||
            event.kind === "assignment-committed") &&
          touchesSelection(event),
      )
    )
      cursorWrite = undefined;
    const initial =
      whole.history.findLast((sample) => BigInt(sample.tick) < BigInt(tick)) ??
      whole.initial;
    let value = normalizeBits(initial?.value, whole.width);
    if (!value) continue;
    const changes = slot.filter(({ kind }) => kind === "signal-value-changed");
    const commits = slot.filter(({ kind }) => kind === "assignment-committed");
    const settled =
      whole.history.findLast((sample) => BigInt(sample.tick) <= BigInt(tick)) ??
      whole.initial;
    const losses = slot.filter(({ kind }) => kind === "assignment-unobserved");
    if (losses.length) {
      if (sampled) continue;
      const anchored = verifiedObservedCommits(commits, changes, whole.range, value);
      const projected = observation.bit !== undefined && !losses.some(touchesSelection)
        ? matchLiveBitCommits(
            commits.filter(touchesSelection), changes, evaluations, value, whole.range, observation.bit,
          )
        : undefined;
      const matched = [];
      let valid = true;
      for (const callback of changes) {
        const next = normalizeBits(callback.value, whole.width);
        if (!next) {
          valid = false;
          break;
        }
        const commit = anchored.get(callback.ordinal) ?? projected?.get(callback.ordinal);
        const evaluation = evaluations.get(commit?.evaluationOrdinal ?? -1);
        if (next !== value) {
          const writer = commit && evaluation && matchesLiveEvaluation(commit, evaluation)
            ? { commit, evaluation } : undefined;
          matched.push({ before: value, value: next, callback, writer });
        }
        value = next;
      }
      if (valid && matched.some(({ writer }) => writer) &&
          normalizeBits(settled?.value, whole.width) === value)
        transitions.set(tick, matched);
      continue;
    }
    if (!sampled && coversVcsRuntime && commits.length > 1 && changes.length <= 1) {
      const finalValue = normalizeBits(settled?.value, whole.width);
      const slotEvaluations = new Map(slot.filter(({ kind }) => kind === "assignment-evaluated")
        .map(event => [event.ordinal, event]));
      const packed = finalValue && whole.range &&
        verifiedLiveOperandOutcomes(slot, slotEvaluations, assignments) &&
        matchPackedWrites(
          value, finalValue, whole.range, changes[0], commits, slotEvaluations, assignments,
        );
      if (packed && changes.length) {
        coalesced.set(tick, { callback: changes[0], packed });
        continue;
      }
      if (packed && target.id === trace.root && observation.bit === undefined &&
          value === observation.value && stableOperand(whole, tick)?.bits === value) {
        cursorWrite = packedCursorWrite(tick, value, packed, slot, dirtyFiles);
        continue;
      }
    }
    if (sampled) {
      const finished = new Set(
        slot
          .filter(finishesEvaluation)
          .map(({ evaluationOrdinal }) => evaluationOrdinal),
      );
      if (
        slot.some(
          ({ kind, ordinal }) =>
            kind === "assignment-evaluated" && !finished.has(ordinal),
        )
      )
        continue;
    }
    const matched: NonNullable<ReturnType<typeof transitions.get>> = [];
    let after = -1;
    let valid = true;
    let selectedCommit:
      | { commit: ExecutionEvent; evaluation: ExecutionEvent }
      | undefined;
    for (const [index, commit] of commits.entries()) {
      const evaluation = evaluations.get(commit.evaluationOrdinal ?? -1);
      if (
        !evaluation ||
        !matchesLiveEvaluation(commit, evaluation) ||
        (sampled &&
          (!assignments.has(commit.ordinal) ||
            assignments.get(commit.ordinal) !==
              assignments.get(evaluation.ordinal)))
      ) {
        valid = false;
        break;
      }
      const written = applyWholeCommit(commit, whole.width, whole.range, value);
      if (!written) {
        valid = false;
        break;
      }
      if (touchesSelection(commit)) selectedCommit = { commit, evaluation };
      if (written !== value) {
        const callback = changes[matched.length];
        // VCS can deliver the watched value before or after its commit probe.
        // In either case a later commit would make the match ambiguous.
        const nextCommit = commits[index + 1];
        if (
          !sampled &&
          (!callback ||
            callback.ordinal <= Math.max(after, evaluation.ordinal) ||
            (nextCommit !== undefined &&
              callback.ordinal >= nextCommit.ordinal) ||
            (commit.valueChangeOrdinal !== undefined &&
              commit.valueChangeOrdinal !== callback.ordinal) ||
            normalizeBits(callback.value, whole.width) !== written)
        ) {
          valid = false;
          break;
        }
        matched.push({
          before: value,
          value: written,
          callback,
          writer: { commit, evaluation },
        });
      }
      value = written;
      after = commit.ordinal;
    }
    if (
      valid &&
      (sampled || matched.length === changes.length) &&
      normalizeBits(settled?.value, whole.width) === value
    ) {
      if (matched.length) transitions.set(tick, matched);
      if (
        target.id === trace.root &&
        selectedCommit &&
        !matched.some(
          ({ before, value }) => selectedValue(before) !== selectedValue(value),
        )
      ) {
        const { commit, evaluation } = selectedCommit;
        const assignment = assignments.get(commit.ordinal);
        const held = selectedValue(value);
        if (
          held !== undefined &&
          held === observation.value &&
          committedSelectionValue(commit, observation) === held &&
          assignment !== undefined &&
          assignment === assignments.get(evaluation.ordinal)
        )
          cursorWrite = {
            tick,
            value: held,
            writer: recordedWriter(
              assignment,
              commit.ordinal,
              commit,
              evaluation,
            ),
          };
      }
    }
  }

  const expandedTicks = new Set(
    [...transitions]
      .filter(([, writes]) => sampled && writes.length > 1)
      .map(([tick]) => tick),
  );
  let expansion: LiveCommitHistory | undefined;
  if (expandedTicks.size) {
    const history = whole.history.filter(
      ({ tick }) => !expandedTicks.has(tick),
    );
    for (const tick of expandedTicks)
      history.push(
        ...transitions.get(tick)!.map(({ value }) => ({ tick, value })),
      );
    history.sort((left, right) =>
      BigInt(left.tick) < BigInt(right.tick)
        ? -1
        : left.tick === right.tick
          ? 0
          : 1,
    );
    expansion = { history };
  }
  const covered = sampled?.probes ?? vcsProbes;
  const operandHistory =
    covered &&
    coversLiveWriters(
      trace,
      target.id,
      { probes: covered, statements },
      dirtyFiles,
      !!vcsProbes,
    ) &&
    verifiedLiveOperandOutcomes(resolved, evaluations, assignments)
      ? operandCommitHistory(resolved, links, evidence.historyStart, dirtyFiles, whole.range)
      : undefined;
  return {
    expansion,
    cursorWrite,
    operandHistory,
    resolved,
    match(temporal: ReturnType<typeof buildTemporalTrace>) {
      const writers = new Map<string, RecordedWriter | RecordedWordAttribution>();
      const callbacks = new Map<string, number>();
      const expanded = new Set<string>();
      const byOrdinal = new Map(resolved.map(event => [event.ordinal, event]));
      for (const point of temporal.nodes) {
        if (
          point.signal !== target.id ||
          point.initialSample ||
          point.unorderedMembers ||
          point.sampleOnly ||
          point.executionOnly
        )
          continue;
        const selection = (value: string) =>
          point.bit === undefined
            ? value
            : sliceTraceBits(value, whole.range, point.bit, point.bit);
        const packed = coalesced.get(point.tick);
        if (packed && (point.orderAtTick ?? 1) === 1 &&
            selection(packed.callback.value!) === point.value) {
          const key = temporalTransitionKey(point);
          if (point.bit === undefined) {
            writers.set(key, { wordWriters: packedBitWriters(packed.packed, byOrdinal), unresolved: [] });
            callbacks.set(key, packed.callback.ordinal);
            continue;
          }
          const offset = Math.abs(point.bit - packed.packed.layout[0]);
          const link = packed.packed.bitLinks.find(candidate => candidate.offset === offset);
          if (link) {
            const commit = byOrdinal.get(link.ordinal);
            writers.set(key, recordedWriter(link.assignment, link.ordinal, commit,
              byOrdinal.get(commit?.evaluationOrdinal ?? -1)));
            callbacks.set(key, packed.callback.ordinal);
          }
          continue;
        }
        const changes = transitions
          .get(point.tick)
          ?.filter(
            ({ before, value }) => selection(before) !== selection(value),
          );
        const change = changes?.[(point.orderAtTick ?? 1) - 1];
        if (!change || selection(change.value) !== point.value) continue;
        const key = temporalTransitionKey(point);
        if (change.callback) callbacks.set(key, change.callback.ordinal);
        if (expandedTicks.has(point.tick)) expanded.add(key);
        if (!change.writer) continue;
        const { commit, evaluation } = change.writer;
        const assignment = assignments.get(commit.ordinal);
        if (
          assignment !== undefined &&
          assignment === assignments.get(evaluation.ordinal)
        )
          writers.set(
            key,
            recordedWriter(
              assignment,
              commit.ordinal,
              commit,
              evaluation,
            ),
          );
      }
      return { writers, callbacks, expanded };
    },
  };
}

function matchLiveBitCommits(
  commits: readonly ExecutionEvent[],
  callbacks: readonly ExecutionEvent[],
  evaluations: ReadonlyMap<number, ExecutionEvent>,
  initial: string,
  layout: readonly [number, number] | undefined,
  bit: number,
) {
  const initialBit = sliceTraceBits(initial, layout, bit, bit);
  if (initialBit === undefined) return;
  let value = initialBit;
  const expected = [];
  let priorCommit = -1;
  for (const [index, commit] of commits.entries()) {
    const evaluation = evaluations.get(commit.evaluationOrdinal ?? -1);
    const next = committedSelectionValue(commit, {
      bit, projected: true, width: 1, range: layout,
    });
    const packed = commit.targetPackedRange;
    if (!evaluation || !matchesLiveEvaluation(commit, evaluation) || next === undefined ||
        (packed && (packed[0] !== layout?.[0] || packed[1] !== layout?.[1])))
      return;
    if (next !== value) expected.push({
      commit, value: next, after: Math.max(priorCommit, evaluation.ordinal),
      before: commits[index + 1]?.ordinal,
    });
    value = next;
    priorCommit = commit.ordinal;
  }
  value = initialBit;
  const matched = new Map<number, ExecutionEvent>();
  for (const callback of callbacks) {
    const next = callback.value && sliceTraceBits(callback.value, layout, bit, bit);
    if (!next) return;
    if (next === value) continue;
    const expectedChange = expected[matched.size];
    if (!expectedChange || next !== expectedChange.value ||
        callback.ordinal <= expectedChange.after ||
        (expectedChange.before !== undefined && callback.ordinal >= expectedChange.before) ||
        (expectedChange.commit.valueChangeOrdinal !== undefined &&
          expectedChange.commit.valueChangeOrdinal !== callback.ordinal)) return;
    matched.set(callback.ordinal, expectedChange.commit);
    value = next;
  }
  if (matched.size === expected.length) return matched;
}

type LiveSourceStatement = {
  statementId?: string;
  processId?: string;
  kind: string;
  source: SourceStatement;
  targetRange?: readonly [number, number];
};

function coversLiveWriters(
  trace: VideTrace,
  target: number,
  {
    probes,
    statements,
  }: {
    probes: ReadonlySet<string>;
    statements: readonly LiveSourceStatement[];
  },
  dirty: ReadonlySet<string>,
  vcs = false,
) {
  const drivers = trace.assignments.filter(({ targets }) =>
    targets.includes(target),
  );
  if (
    !drivers.length ||
    drivers.length !== statements.length ||
    probes.size !== statements.length ||
    // Vide retains procedural loop writes, but cannot infer all dynamic operands.
    trace.frontier.some(
      ({ signal, reason }) =>
        signal === target && !(vcs && reason === "unresolvedProceduralLoop"),
    )
  )
    return false;
  const matched = new Set<number>();
  for (const { statementId, processId, source, kind, targetRange } of statements) {
    if (
      !statementId ||
      !processId ||
      !source.sha256 ||
      !probes.has(statementId) ||
      dirty.has(source.file)
    )
      return false;
    const candidates = drivers.flatMap((driver, index) => {
      const { uri, range } = driver.location;
      // Components of a single packed assignment share the operator location.
      if (targetRange && (driver.targetRange?.[0] !== targetRange[0] ||
          driver.targetRange?.[1] !== targetRange[1])) return [];
      return driver.kind === kind &&
        uri.startsWith("file:") &&
        source.file === fileURLToPath(uri) &&
        source.line === range.start.line + 1 &&
        source.column === range.start.character + 1 &&
        matchesExpandedAssignment(source, driver)
        ? [index]
        : [];
    });
    if (candidates.length !== 1 || matched.has(candidates[0])) return false;
    matched.add(candidates[0]);
  }
  return true;
}

function verifiedLiveOperandOutcomes(
  events: readonly ResolvedEvent[],
  evaluations: ReadonlyMap<number, ExecutionEvent>,
  assignments: ReadonlyMap<number, number>,
) {
  const finished = new Set<number>();
  for (const event of events) {
    if (!finishesEvaluation(event)) continue;
    const ordinal = event.evaluationOrdinal!;
    const evaluation = evaluations.get(ordinal);
    if (
      !evaluation ||
      finished.has(ordinal) ||
      ordinal >= event.ordinal ||
      evaluation.statementId !== event.statementId ||
      evaluation.processId !== event.processId ||
      evaluation.signal !== event.signal ||
      evaluation.instance !== event.instance ||
      evaluation.writeKind !== event.writeKind ||
      !assignments.has(event.ordinal) ||
      assignments.get(event.ordinal) !== assignments.get(ordinal) ||
      (event.kind === "assignment-committed" &&
        !matchesLiveEvaluation(event, evaluation))
    )
      return false;
    finished.add(ordinal);
  }
  return finished.size === evaluations.size;
}

function evaluatedCommitValue(event: ExecutionEvent, value?: string) {
  if (!event.attemptedTargetRange || !event.targetRange || !event.value)
    return value;
  if (event.writeKind !== "blocking") return value?.slice(-event.value.length);
  const offset = Math.abs(event.attemptedTargetRange[0] - event.targetRange[0]);
  return value?.slice(offset, offset + event.value.length);
}

function matchesLiveEvaluation(
  commit: ExecutionEvent,
  evaluation: ExecutionEvent,
) {
  const attempted = commit.attemptedTargetRange ?? commit.targetRange;
  return (
    !!commit.value &&
    evaluation.ordinal < commit.ordinal &&
    evaluation.tick === commit.tick &&
    evaluation.statementId === commit.statementId &&
    evaluation.processId === commit.processId &&
    evaluation.writeKind === commit.writeKind &&
    (commit.writeKind === "blocking" ||
      (commit.writeKind === "nonblocking" &&
        commit.timing === "simulator-commit")) &&
    evaluation.targetRange?.[0] === attempted?.[0] &&
    evaluation.targetRange?.[1] === attempted?.[1] &&
    evaluatedCommitValue(commit, evaluation.value)?.toLowerCase() ===
      commit.value.toLowerCase()
  );
}

export function hasWriteEventCoverage(
  coverage: Awaited<ReturnType<typeof readExecutionEvidence>>["coverage"],
) {
  return (
    coverage.status === "complete" ||
    (coverage.gaps?.length === 1 && coverage.gaps[0] === "unobservedCommit")
  );
}

function startupBitCommit(
  commits: readonly ResolvedEvent[],
  callbacks: readonly ResolvedEvent[],
  observation: Parameters<typeof committedSelectionValue>[1],
  bit: number,
  observed: string,
) {
  const samples = callbacks.map((event) => ({
    ordinal: event.ordinal,
    value: committedSelectionValue(event, observation),
  }));
  if (samples.some(({ value }) => value === undefined)) return;
  const previous = samples.findLastIndex(({ value }) => value !== observed);
  const before = samples[previous];
  const after = samples[previous + 1];
  if (!before || !after) return;
  const writes = commits.filter(({ targetRange }) =>
    unobservedWriteMayAffect(targetRange, bit),
  );
  const prior = writes.findLast(({ ordinal }) => ordinal < before.ordinal);
  if (prior && committedSelectionValue(prior, observation) !== before.value)
    return;
  let source: ResolvedEvent | undefined;
  for (const write of writes) {
    if (write.ordinal <= before.ordinal) continue;
    // Blocking writes execute at their recorded probe. Later same-value writes
    // do not explain the transition between the simulator's two callbacks.
    if (write.writeKind !== "blocking") return;
    const value = committedSelectionValue(write, observation);
    if (value === observed) source ??= write;
    else if (source || value !== before.value || write.ordinal >= after.ordinal)
      return;
  }
  if (source && source.ordinal < after.ordinal) return source;
}

function committedSelectionValue(
  commit: ResolvedEvent,
  root: Pick<
    Awaited<ReturnType<typeof readTraceObservations>>["observations"][number],
    "bit" | "range" | "projected" | "width"
  >,
) {
  const target = commit.targetRange;
  const layout = root.range;
  if (root.projected) {
    if (root.bit === undefined || !layout) return;
    const range = target ?? layout;
    if (!rangeWithin(range, layout)) return;
    const bits = normalizeBits(commit.value, Math.abs(range[0] - range[1]) + 1);
    return bits && sliceTraceBits(bits, range, root.bit, root.bit);
  }
  if (
    target &&
    (layout
      ? target[0] !== layout[0] || target[1] !== layout[1]
      : root.width !== 1 || target[0] !== target[1])
  )
    return;
  return normalizeBits(commit.value, root.width);
}

// The last commit on a packed bus may have updated a different lane.
// Project a cursor only from commits that actually include the requested bit.
function lastSelectionCommit(
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  bit?: number,
) {
  const latest = recording.cursor?.latestCommit;
  if (!latest || unobservedWriteMayAffect(latest.targetRange, bit)) return latest;
  return recording.events.findLast(event =>
    event.kind === "assignment-committed" && unobservedWriteMayAffect(event.targetRange, bit));
}

export function recordedSelectionCommit(
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  root: Pick<TraceObservation, "bit" | "range" | "projected" | "width"> | undefined,
) {
  const commit = lastSelectionCommit(recording, root?.projected ? root.bit : undefined);
  if (!commit || !root?.projected) return commit;
  const value = committedSelectionValue(commit, root);
  if (value !== undefined) return { ...commit, value };
}

export function recordedCursorWrite(
  trace: VideTrace,
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  links: ReturnType<typeof linkExecutionAssignments>,
  dirtySources?: ReadonlySet<string>,
  includeMixedSlot = false,
): RecordedCursorWrite | undefined {
  const latest = recording.cursor?.latestCommit;
  if (
    recording.waveformMatch !== "verified" ||
    recording.coverage.status !== "complete" ||
    recording.truncated ||
    latest?.kind !== "assignment-committed"
  )
    return;
  const root = evidence.observations.find(
    ({ signal }) => signal === trace.root,
  );
  if (root?.status !== "observed" || !root.value) return;

  const bit = root.projected ? root.bit : undefined;
  const selected = lastSelectionCommit(recording, bit);
  if (!selected) return;
  const slot = recording.events.filter(({ tick }) => tick === selected.tick);
  const commits = slot.filter((event) =>
    event.kind === "assignment-committed" && unobservedWriteMayAffect(event.targetRange, bit),
  ).reverse();
  if (!commits.length) commits.push(selected);
  const selectedTick = BigInt(selected.tick);
  const callbacks = recording.events.filter(({ kind, tick }) =>
    kind === "signal-value-changed" && BigInt(tick) >= selectedTick,
  );
  if (includeMixedSlot && commits.length > 1 && callbacks.length &&
      callbacks.every(({ tick }) => tick === selected.tick) &&
      recording.observationCoverage?.status === "complete" &&
      BigInt(recording.observationCoverage.start) <= selectedTick &&
      selectedTick <= BigInt(evidence.historyEnd)) {
    const mixed = mixedCursorWrites(evidence, root, selected.tick, slot, links, dirtySources);
    if (mixed) return mixed;
  }
  const multiple = commits.length > 1;
  if (multiple || selected !== latest || callbacks.length) {
    const coverage = recording.observationCoverage;
    // A change to another bit in the same slot does not invalidate these writes.
    if (
      coverage?.status !== "complete" ||
      BigInt(coverage.start) > selectedTick ||
      (callbacks.length > 0 && !root.projected) ||
      callbacks.some((event) => committedSelectionValue(event, root) !== root.value)
    )
      return;
  }
  const assignments = new Map(
    links.map(({ ordinal, assignment }) => [ordinal, assignment]),
  );
  const evaluations = new Map(
    recording.events
      .filter(({ kind }) => kind === "assignment-evaluated")
      .map((event) => [event.ordinal, event]),
  );
  if (multiple && !root.projected && root.range && !callbacks.length &&
      commits.every(commit => commit.targetRange)) {
    const before = stableOperand(root, selected.tick)?.bits;
    if (before !== root.value || slot.some(event => event.kind === "assignment-unobserved"))
      return;
    const slotEvaluations = new Map(slot.filter(event => event.kind === "assignment-evaluated")
      .map(event => [event.ordinal, event]));
    const packed = matchPackedWrites(
      before, root.value, root.range, undefined, commits, slotEvaluations, assignments,
    );
    if (packed) return packedCursorWrite(selected.tick, root.value, packed, slot, dirtySources);
  }
  const writers: RecordedWriter[] = [];
  for (const commit of commits) {
    const nonblocking =
      commit.writeKind === "nonblocking" && commit.timing === "simulator-commit";
    const synchronous = commit.writeKind === "blocking" ||
      (!multiple && commit.writeKind === "subroutineCall");
    if (
      (!nonblocking && !synchronous) ||
      committedSelectionValue(commit, root) !== root.value
    )
      return;
    const assignment = assignments.get(commit.ordinal);
    const evaluation = evaluations.get(commit.evaluationOrdinal!);
    if (
      assignment === undefined ||
      !evaluation ||
      assignments.get(evaluation.ordinal) !== assignment
    )
      return;
    writers.push(recordedWriter(assignment, commit.ordinal, commit, evaluation, dirtySources));
  }
  const [writer, ...earlierWriters] = writers;
  return {
    tick: selected.tick,
    value: root.value,
    writer,
    ...(earlierWriters.length ? { earlierWriters } : {}),
  };
}

function mixedCursorWrites(
  evidence: Awaited<ReturnType<typeof readTraceObservations>>,
  root: (typeof evidence.observations)[number],
  tick: string,
  slot: readonly ResolvedEvent[],
  links: ReturnType<typeof linkExecutionAssignments>,
  dirtySources?: ReadonlySet<string>,
): RecordedCursorWrite | undefined {
  const whole = root.projected ? evidence.wholeRoot : root;
  if (!whole || whole.historyTruncated || root.historyTruncated || whole.real ||
      whole.signal !== root.signal || (root.projected && root.bit === undefined)) return;
  const prior = whole.history.findLast(sample => BigInt(sample.tick) < BigInt(tick)) ?? whole.initial;
  if (!prior || BigInt(prior.tick) >= BigInt(tick)) return;
  let previous = normalizeBits(prior.value, whole.width);
  if (!previous) return;

  const waveformValues: (string | undefined)[] = [];
  let settled = previous;
  for (const sample of whole.history) {
    if (sample.tick !== tick) continue;
    const value = normalizeBits(sample.value, whole.width);
    if (!value) return;
    if (value !== settled) waveformValues.push(value);
    settled = value;
  }
  const callbacks = slot.filter(({ kind }) => kind === "signal-value-changed");
  if (callbacks.length !== waveformValues.length ||
      callbacks.some((callback, index) => normalizeBits(callback.value, whole.width) !== waveformValues[index])) return;
  const evaluations = new Map(slot.filter(({ kind }) => kind === "assignment-evaluated").map(event => [event.ordinal, event]));
  const assignments = new Map(links.map(({ ordinal, assignment }) => [ordinal, assignment]));
  const commits = slot.filter(({ kind }) => kind === "assignment-committed");
  if (slot.some(({ kind }) => kind === "assignment-unobserved") ||
      !verifiedLiveOperandOutcomes(slot, evaluations, assignments)) return;

  const project = (value: string) => root.bit === undefined ? value :
    sliceTraceBits(value, whole.range, root.bit, root.bit);
  let callbackIndex = 0;
  let changeOrder = 0;
  const mixedWrites = [];
  for (const [index, commit] of commits.entries()) {
    const evaluation = evaluations.get(commit.evaluationOrdinal!);
    const assignment = assignments.get(commit.ordinal);
    if (!evaluation || assignment === undefined) return;
    const value = applyWholeCommit(commit, whole.width, whole.range, previous);
    if (!value) return;
    if (value !== previous) {
      const callback = callbacks[callbackIndex++];
      const priorCommit = commits[index - 1];
      const nextCommit = commits[index + 1];
      if (!callback || normalizeBits(callback.value, whole.width) !== value ||
          callback.ordinal <= Math.max(evaluation.ordinal, priorCommit?.ordinal ?? -1) ||
          (nextCommit && callback.ordinal >= nextCommit.ordinal) ||
          (commit.valueChangeOrdinal !== undefined && commit.valueChangeOrdinal !== callback.ordinal)) return;
    } else if (commit.valueChangeOrdinal !== undefined) return;
    const before = project(previous);
    const after = project(value);
    if (before === undefined || after === undefined) return;
    previous = value;
    if (!unobservedWriteMayAffect(commit.targetRange, root.bit)) continue;
    mixedWrites.push({ value: after, writer: recordedWriter(assignment, commit.ordinal, commit, evaluation, dirtySources),
      ...(after !== before && { changeOrder: ++changeOrder }) });
  }
  if (callbackIndex === callbacks.length && previous === settled && changeOrder > 0 && changeOrder < mixedWrites.length)
    return { tick, mixedWrites };
}

export function recordedOperandHistory(
  recording: Awaited<ReturnType<typeof readExecutionEvidence>>,
  links: ReturnType<typeof linkExecutionAssignments>,
  dirtySources?: ReadonlySet<string>,
  observedRange?: TraceObservation["range"],
) {
  const declared = recording.coverage.declared;
  if (
    recording.waveformMatch !== "verified" ||
    recording.truncated ||
    !hasWriteEventCoverage(recording.coverage) ||
    !declared
  )
    return;
  if (recording.coverage.status !== "complete" &&
      !recording.events.some(({ kind }) => kind === "assignment-unobserved"))
    return;
  return operandCommitHistory(recording.events, links, declared.start, dirtySources, observedRange);
}

function operandCommitHistory(
  events: readonly ResolvedEvent[],
  links: ReturnType<typeof linkExecutionAssignments>,
  start: string,
  dirtySources?: ReadonlySet<string>,
  observedRange?: TraceObservation["range"],
) {
  const commits = events.filter(
    (event) => event.kind === "assignment-committed",
  );
  const unobserved = events.filter(
    (event) => event.kind === "assignment-unobserved",
  );
  const recordedRange = commits.find(
    ({ targetPackedRange }) => targetPackedRange,
  )?.targetPackedRange;
  const width = recordedRange && Math.abs(recordedRange[0] - recordedRange[1]) + 1;
  if (
    commits.some(
      (event) =>
        !event.value ||
        !event.writeKind ||
        (event.writeKind === "nonblocking" &&
          event.timing !== "simulator-commit") ||
        (width !== undefined &&
          !event.targetRange &&
          event.value.length !== width) ||
        (event.targetRange &&
          (!recordedRange || !rangeWithin(event.targetRange, recordedRange))) ||
        (event.targetPackedRange &&
          (event.targetPackedRange[0] !== recordedRange?.[0] ||
            event.targetPackedRange[1] !== recordedRange?.[1])),
    )
  )
    return;
  const byOrdinal = new Map(
    events.map((event) => [event.ordinal, event]),
  );
  const assignments = new Map(
    links.map(({ ordinal, assignment }) => [ordinal, assignment]),
  );
  return (tick: string, ordinal: number, value: string, bit?: number) => {
    const time = BigInt(tick);
    // Whole-variable probes omit targetPackedRange. A projected read can
    // use the bound waveform's layout when every store has that full width.
    const layout = recordedRange ?? (bit !== undefined ? observedRange : undefined);
    if (
      time < BigInt(start) ||
      (layout && value.length !== Math.abs(layout[0] - layout[1]) + 1) ||
      (!recordedRange && layout && commits.some(event => event.value.length !== value.length)) ||
      (bit !== undefined && (!layout || !rangeWithin([bit, bit], layout)))
    )
      return;
    const earlier = commits.filter((event) => event.ordinal < ordinal);
    const possibleLosses = unobserved.filter(
      (event) =>
        BigInt(event.tick) <= time && event.evaluationOrdinal! < ordinal,
    );
    // An outcome callback can follow the operand read. A single pending
    // write of a different value is excluded by the captured operand.
    const pending = commits.filter(
      (event) =>
        event.tick === tick &&
        event.ordinal > ordinal &&
        event.evaluationOrdinal! < ordinal,
    );
    const recover = (captured: string, index?: number) => {
      const partValue = (event: ResolvedEvent) => {
        const bits = event.value!.toLowerCase();
        return index === undefined
          ? bits
          : sliceTraceBits(bits, event.targetRange ?? layout, index, index);
      };
      const commit = earlier.findLast(
        (event) => partValue(event) !== undefined,
      );
      if (
        !commit ||
        BigInt(commit.tick) > time ||
        // An earlier blocking probe confirms store order in the startup slot.
        // A callback alone or multiple writes cannot establish it here.
        (commit.tick === tick &&
          (tick !== "0" ||
            commit.writeKind !== "blocking" ||
            commits.some(
              (other) =>
                other !== commit &&
                other.tick === tick &&
                partValue(other) !== undefined,
            ))) ||
        BigInt(commit.tick) < BigInt(start) ||
        partValue(commit) !== captured
      )
        return;
      // A confirmed write in a later tick supersedes the uncertainty for its
      // own bits. Outcomes within one tick can be reported out of store order.
      if (
        possibleLosses.some(
          (loss) =>
            BigInt(loss.tick) >= BigInt(commit.tick) &&
            unobservedWriteMayAffect(loss.targetRange, index),
        )
      )
        return;
      const pendingValues = pending
        .map(partValue)
        .filter((part) => part !== undefined);
      if (pendingValues.length > 1 || pendingValues.includes(captured)) return;
      const assignment = assignments.get(commit.ordinal);
      const evaluation = byOrdinal.get(commit.evaluationOrdinal!);
      if (
        assignment === undefined ||
        evaluation?.kind !== "assignment-evaluated" ||
        assignments.get(evaluation.ordinal) !== assignment
      )
        return;
      return recordedWriter(
        assignment,
        commit.ordinal,
        commit,
        evaluation,
        dirtySources,
      );
    };
    if (!layout) {
      const writer = recover(value);
      return writer
        ? [{ tick: byOrdinal.get(writer.commitOrdinal)!.tick, value, writer }]
        : undefined;
    }
    const direction = layout[0] <= layout[1] ? 1 : -1;
    const bits =
      bit === undefined
        ? Array.from(
            { length: value.length },
            (_, offset) => layout[0] + offset * direction,
          )
        : [bit];
    const parts = bits.map((index) => {
      const captured = value[Math.abs(index - layout[0])];
      const writer = recover(captured, index);
      return {
        tick: writer ? byOrdinal.get(writer.commitOrdinal)!.tick : tick,
        bit: index,
        value: captured,
        writer,
      };
    });
    return parts.some(({ writer }) => writer) ? parts : undefined;
  };
}

export function executionMermaid(evidence: {
  events: readonly ResolvedEvent[];
}) {
  return executionMermaidPages(evidence)[0];
}

export function executionMermaidPages(evidence: {
  events: readonly ResolvedEvent[];
}) {
  const graph = createMermaidFlowchart();
  const tags = observedNbaTags(evidence.events);
  const processSteps = new Map<string, ExecutionEvent>();
  const visible = new Map(
    evidence.events.map((event) => [event.ordinal, event]),
  );
  const repeatedCallbacks = new Set<number>();
  const claimedCallbacks = new Set<number>();
  for (const { valueChangeOrdinal: callback } of evidence.events) {
    if (callback === undefined) continue;
    if (claimedCallbacks.has(callback)) repeatedCallbacks.add(callback);
    claimedCallbacks.add(callback);
  }
  let lastCommit: number | undefined;
  for (const event of evidence.events) {
    const site = event.source ?? event.statementSite;
    const label = [
      event.tick,
      event.ordinal,
      event.kind,
      event.timing,
      event.targetRange && "[" + event.targetRange.join(":") + "]",
      event.attemptedTargetRange &&
        "attempted [" + event.attemptedTargetRange.join(":") + "]",
      event.signal && event.instance + "." + event.signal,
      site ? `${path.basename(site.file)}:${site.line}` : event.statementId,
      event.kind === "nba-tag-observed" ? "target readback " + event.value : event.value,
      event.rhsSample && "RHS at entry " + event.rhsSample,
      entryTargetText(event),
    ]
      .filter((part) => part !== undefined)
      .join(" · ");
    graph.node("e" + event.ordinal, label);
  }
  const lastSignalChanges = new Map<string, number>();
  let lastCallback: { signal: string; ordinal: number } | undefined;
  let lastTag: ExecutionEvent | undefined;
  let previous: ResolvedEvent | undefined;
  for (const event of evidence.events) {
    const node = "e" + event.ordinal;
    if (
      previous &&
      ((previous.kind === "assignment-entered" &&
        event.kind === "signal-value-changed") ||
        (previous.kind === "signal-value-changed" &&
          event.kind === "assignment-entered") ||
        (previous.kind === "assignment-entered" &&
          event.kind === "assignment-entered"))
    )
      graph.edge(
        "e" + previous.ordinal,
        node,
        event.ordinal === previous.ordinal + 1
          ? "next recorded callback"
          : "later recorded callback",
        true,
      );
    previous = event;
    if (event.kind === "assignment-entered") continue;
    if (event.kind === "nba-tag-observed") {
      const evaluation = event.taggedEvaluationOrdinal!;
      if (tags.get(evaluation) === event)
        graph.edge("e" + evaluation, node, "NBA site tag", true);
      if (lastTag?.tick === event.tick)
        graph.edge("e" + lastTag.ordinal, node, "next tag callback", true);
      lastTag = event;
      continue;
    }
    if (event.kind === "signal-value-changed") {
      const signal = JSON.stringify([event.instance, event.signal]);
      const previous = lastSignalChanges.get(signal);
      if (previous !== undefined)
        graph.edge("e" + previous, node, "next value change", true);
      if (lastCallback && lastCallback.signal !== signal)
        graph.edge(
          "e" + lastCallback.ordinal,
          node,
          event.ordinal === lastCallback.ordinal + 1
            ? "next recorded callback"
            : "later recorded callback",
          true,
        );
      lastSignalChanges.set(signal, event.ordinal);
      lastCallback = { signal, ordinal: event.ordinal };
      continue;
    }
    let previousStep: string | undefined;
    for (const [index, step] of (event.externalSteps ?? []).entries()) {
      const stepNode = node + "_external" + index;
      const identity = event.resolvedExternalSteps?.[index]?.source.identity;
      graph.node(
        stepNode,
        externalStepText(step) +
          (identity === undefined ? "" : " · Source " + identity),
      );
      if (previousStep)
        graph.edge(previousStep, stepNode, "next recorded step");
      previousStep = stepNode;
    }
    if (previousStep) graph.edge(previousStep, node, "external execution");
    if (event.kind === "external-observation") continue;
    const process = JSON.stringify([
      event.instance,
      event.processId,
      event.tick,
    ]);
    const predecessor = finishesEvaluation(event)
      ? event.evaluationOrdinal
      : event.kind === "process-trigger"
        ? undefined
        : processSteps.get(process)?.ordinal;
    if (predecessor !== undefined && visible.has(predecessor)) {
      graph.edge(
        "e" + predecessor,
        node,
        event.kind === "assignment-unobserved"
          ? "outcome unobserved"
          : event.kind === "assignment-no-target"
            ? "no writable target bits"
            : undefined,
      );
    }
    if (
      event.replacementOrdinal !== undefined &&
      visible.has(event.replacementOrdinal)
    )
      graph.edge("e" + event.replacementOrdinal, node, "supersedes", true);
    const observed = visible.get(event.valueChangeOrdinal!);
    if (
      observed &&
      !repeatedCallbacks.has(observed.ordinal) &&
      matchesCommitCallback(event, observed)
    )
      graph.edge("e" + observed.ordinal, node, "observed commit", true);
    if (!finishesEvaluation(event)) processSteps.set(process, event);
    if (event.kind === "assignment-committed") {
      if (lastCommit !== undefined)
        graph.edge("e" + lastCommit, node, "next commit", true);
      lastCommit = event.ordinal;
    }
  }
  return graph.pages();
}
