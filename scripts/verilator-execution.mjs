// SPDX-License-Identifier: MPL-2.0

import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { Backend } from "../dist/backend.js";
import { normalName } from "../dist/signal-lookup.js";
import { findFsdbPackedMembers } from "../dist/wave-compare-array.js";
import { prefetchEventPage } from "../dist/wave-query-batch.js";
import {
  comparisonSignalIssue, digitalValue, femtosecondsPerTick, findComparisonSignal, readSignalEvents,
} from "../dist/wave-compare.js";
import {
  codeOnly,
  fixedPackedWriteMembers,
  packedExecutionIndexOperand,
  synchronousCallEnd,
  simpleAssignmentMacro,
  vcsCaseEntry,
  vcsCaseCaptureSite,
  vcsCaseSelectorOperands,
  vcsProcessBlockEntry,
  vcsStandaloneWait,
  vcsGuardEntry,
  vcsWaitEntry,
  vcsWaitOperands,
  vscOperandExpression,
} from "../dist/rtl-selection.js";
import {
  isExecutionEvent,
  isObservationCoverage,
  isStatementScopes,
  readExecutionSourceMap,
  isLocalOperandShapes,
  isTaskTransferProbes,
  waveformHash,
} from "../dist/rtl-execution.js";
import { VerilatorDesign, verilatorTreeFile } from "../dist/verilator.js";
import { instrumentScheduler } from "./verilator-scheduler.mjs";

const identifier = /^[A-Za-z_$][\w$]*$/;
const instancePath =
  /^[A-Za-z_$][\w$]*(?:\[-?\d+\])?(?:\.[A-Za-z_$][\w$]*(?:\[-?\d+\])?)*$/;
const hash = /^[a-f0-9]{64}$/;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const nbaIndexTagCount = 8;

function packedWidth(dimensions, prefix = 0) {
  return dimensions.slice(prefix).reduce(
    (width, [left, right]) => width * (Math.abs(left - right) + 1), 1,
  );
}

function capturedPackedIndex(selector, operands) {
  const name = packedExecutionIndexOperand(selector);
  return name && operands.has(name) ? operands.get(name) + selector.slice(name.length) : selector;
}

function packedPartSuffix(part) {
  return part ? (part.ascendingIndices ? "+:" : "-:") + part.width : "";
}

function packedLeftHandSide(base, { selectors, part }, operands = new Map()) {
  return base + selectors.map((selector, axis) => "[" + capturedPackedIndex(selector, operands) +
    (axis === selectors.length - 1 ? packedPartSuffix(part) : "") + "]").join("");
}

function packedIndexDeclaration({ selectors, dimensions, part }, operands, name) {
  const indices = selectors.map(selector => capturedPackedIndex(selector, operands));
  const valid = [];
  const offsets = [];
  for (const [i, index] of indices.entries()) {
    const [left, right] = dimensions[i];
    // Widen before converting so every unsigned index remains nonnegative.
    const value = "$signed(($bits(" + index + ") + 1)'(" + index + "))";
    let delta = left >= right ? value + " - (" + right + ")" : right + " - " + value;
    valid.push(value + " >= " + Math.min(left, right), value + " <= " + Math.max(left, right));
    if (part && i === indices.length - 1 && (left >= right) !== part.ascendingIndices) {
      delta += " - " + (part.width - 1);
    }
    offsets.push("(" + delta + ") * " + packedWidth(dimensions, i + 1));
  }
  if (part) {
    // VCS may still modify storage when a part-select base is outside its axis.
    // Keep the original assignment without a tag when the layout is uncertain.
    return "automatic string " + name + " = (" + valid.join(" && ") +
      ") === 1'b1 ? $sformatf(\"%0d\", 64'(" + offsets.join(" + ") + ")) : \"?\";";
  }
  return "automatic logic signed [63:0] " + name + " = " +
    (valid.length ? "(" + valid.join(" && ") + ") ? (" + offsets.join(" + ") + ") : " +
      packedWidth(dimensions) : "(" + offsets.join(" + ") + ")") + ";";
}

function offset(lineStarts, position) {
  if (
    !Number.isSafeInteger(position?.line) ||
    position.line < 1 ||
    !Number.isSafeInteger(position.column) ||
    position.column < 1
  )
    throw Error("An execution map has an invalid source position.");
  const start = lineStarts[position.line - 1];
  const offset = start + position.column - 1;
  if (!Number.isSafeInteger(offset) || offset >= lineStarts[position.line])
    throw Error("An execution map position is outside its source line.");
  return offset;
}

async function generate(mapsFile, output, externalFile, { nbaSimulator, liveScale } = {}) {
  const taggedNba = !!nbaSimulator;
  const xcelium = nbaSimulator === "xcelium";
  const maps = JSON.parse(await readFile(mapsFile, "utf8"));
  if (!Array.isArray(maps) || !maps.length)
    throw Error("Supply an array of execution maps.");
  const files = new Map();
  const statements = {};
  const sites = [];
  const scheduleSites = new Set();
  const processSites = new Map();
  const seen = new Set();
  const externalAssignments = new Set();
  const fileReads = new Map();
  const registerFile = (filename, sha256) => {
    const file = files.get(filename) ?? {
      replacements: new Map(),
      processes: new Map(),
      modports: new Map(),
      calls: new Map(),
      sha256,
    };
    if (file.sha256 !== sha256) throw Error("Conflicting source hashes for " + filename);
    files.set(filename, file);
    return file;
  };
  if (externalFile) {
    const external = JSON.parse(await readFile(externalFile, "utf8"));
    if (
      !Array.isArray(external.assignments) ||
      !external.steps ||
      typeof external.steps !== "object" ||
      Array.isArray(external.steps)
    )
      throw Error(
        "External execution requires assignment IDs and source step mappings.",
      );
    for (const assignment of external.assignments)
      externalAssignments.add(assignment);
    for (const [id, source] of Object.entries(external.steps)) {
      if (
        !/^[\w.-]{1,128}$/.test(id) ||
        ["__proto__", "prototype", "constructor"].includes(id)
      )
        throw Error("Invalid external execution step ID.");
      const file = path.resolve(path.dirname(externalFile), source.file);
      const bytes = await readFile(file);
      const lines = bytes.toString("utf8").split(/\r?\n/);
      if (
        !Number.isInteger(source.line) ||
        source.line < 1 ||
        source.line > lines.length ||
        !Number.isInteger(source.column) ||
        source.column < 1 ||
        source.column > lines[source.line - 1].length + 1
      )
        throw Error("Invalid external execution source position for " + id);
      statements[id] = {
        file,
        line: source.line,
        column: source.column,
        sha256: digest(bytes),
      };
    }
    if (external.fileReads !== undefined) {
      if (
        !taggedNba ||
        !external.fileReads ||
        typeof external.fileReads !== "object" ||
        Array.isArray(external.fileReads)
      )
        throw Error(
          "Use generate-vcs-nba with a fileReads map of assignment IDs to source step IDs.",
        );
      for (const [assignment, step] of Object.entries(external.fileReads)) {
        if (typeof step !== "string" || !Object.hasOwn(statements, step))
          throw Error("Missing source step for file read " + assignment);
        externalAssignments.add(assignment);
        fileReads.set(assignment, step);
      }
    }
    if (taggedNba && [...externalAssignments].some((id) => !fileReads.has(id)))
      throw Error("VCS external captures currently require a fileReads entry.");
  }
  for (const map of maps) {
    const target = /^([A-Za-z_$][\w$]*)(?:\[(-?(?:0|[1-9]\d*))\])?$/.exec(
      map.signal ?? "",
    );
    const [, signal, word] = target ?? [];
    if (map.captureNbaSchedule && nbaSimulator !== "vcs")
      throw Error("Use generate-vcs-nba for VCS schedule tag capture.");
    if (
      map.schemaVersion !== 1 ||
      (map.captureNbaSchedule !== undefined && typeof map.captureNbaSchedule !== "boolean") ||
      !target ||
      !Array.isArray(map.statements) ||
      (word !== undefined &&
        (!taggedNba ||
          !map.statements.length ||
          String(Number(word)) !== word ||
          Number(word) < -2147483648 ||
          Number(word) > 2147483647)) ||
      !instancePath.test(map.instance ?? "")
    )
      throw Error("Invalid execution map.");
    for (const entry of map.statements) {
      const {
        statementId,
        processId,
        source,
        operator,
        kind,
        processBody,
        branches = [],
        frameLocals: mappedLocals,
        targetRange,
        targetIndex,
        targetIndexedPart,
        packedTarget,
        indexedTags,
        sampleOperands,
        sampleGuards,
        guardEntries,
        arrayElement,
        modport,
        concatenation,
        macro,
        macroRewrite,
      } = entry;
      const frameLocals = liveScale ? mappedLocals : undefined;
      if (frameLocals !== undefined && (
          !frameLocals || typeof frameLocals.routine !== "string" ||
          !/^[A-Za-z_$][\w$]{0,127}$/.test(frameLocals.routine) ||
          !Array.isArray(frameLocals.names) || !frameLocals.names.length || frameLocals.names.length > 64 ||
          new Set(frameLocals.names).size !== frameLocals.names.length ||
          !frameLocals.names.every(name => typeof name === "string" && /^[A-Za-z_][\w$]{0,127}$/.test(name)) ||
          (frameLocals.widths !== undefined &&
            (!frameLocals.widths || typeof frameLocals.widths !== "object" ||
              Array.isArray(frameLocals.widths) ||
              Object.keys(frameLocals.widths).length !== frameLocals.names.length ||
              !frameLocals.names.every(name => Object.hasOwn(frameLocals.widths, name) &&
                Number.isSafeInteger(frameLocals.widths[name]) &&
                frameLocals.widths[name] >= 1 && frameLocals.widths[name] <= 4096))) ||
          (frameLocals.shapes !== undefined && !isLocalOperandShapes(frameLocals.shapes, frameLocals.widths)) || macro))
        throw Error("Invalid Verilator local variable probe.");
      const arraySelector = arrayElement?.selector;
      if (indexedTags !== undefined && (indexedTags !== true || !taggedNba ||
          kind !== "nonblocking" || word !== undefined ||
          !(targetIndex || (Array.isArray(packedTarget?.selectors) &&
            packedTarget.selectors.some(packedExecutionIndexOperand)))))
        throw Error("Indexed NBA tags require a dynamic packed write.");
      if (packedTarget !== undefined) {
        const { selectors, dimensions, part } = packedTarget ?? {};
        if (!taggedNba || !["blocking", "nonblocking"].includes(kind) || targetIndex || targetRange ||
            arrayElement || !Array.isArray(selectors) || !Array.isArray(dimensions) ||
            dimensions.length < 2 || dimensions.length > 8 ||
            !selectors.length || selectors.length > dimensions.length ||
            !selectors.every(value => typeof value === "string" &&
              (packedExecutionIndexOperand(value) || /^-?\d{1,10}$/.test(value))) ||
            !dimensions.every(range => Array.isArray(range) && range.length === 2 &&
              range.every(bound => Number.isInteger(bound) && Math.abs(bound) <= 0x7fffffff)) ||
            packedWidth(dimensions) > 4096 ||
            (part !== undefined && (!part || typeof part.ascendingIndices !== "boolean" ||
              !Number.isSafeInteger(part.width) || part.width < 1 ||
              part.width * packedWidth(dimensions, selectors.length) > 4096)))
          throw Error("A packed VCS probe target requires a validated layout and simple coordinate indices.");
      }
      if (
        word === undefined
          ? arrayElement !== undefined
          : kind !== "nonblocking" ||
            targetIndex !== undefined ||
            sampleOperands !== undefined ||
            typeof arraySelector !== "string" ||
            !(identifier.test(arraySelector) || arraySelector === word)
      )
        throw Error(
          "Select a VCS array word write with a fixed packed range or a whole word.",
        );
      const packedSelectors = packedTarget?.selectors.map(packedExecutionIndexOperand).filter(Boolean) ?? [];
      if (
        sampleOperands !== undefined &&
        (!taggedNba ||
          (kind !== "nonblocking" && kind !== "blocking") ||
          !Array.isArray(sampleOperands) ||
          !sampleOperands.length ||
          sampleOperands.length > 8 ||
          new Set(sampleOperands).size !== sampleOperands.length ||
          new Set([...sampleOperands, ...packedSelectors, ...(targetIndex ? [targetIndex] : [])]).size > 8 ||
          !sampleOperands.every(
            (name) =>
              typeof name === "string" && /^[A-Za-z_][\w$]{0,63}$/.test(name),
          ))
      )
        throw Error(
          "VCS operand capture requires up to eight distinct local operands on a supported assignment.",
        );
      if (
        sampleGuards !== undefined &&
        (!taggedNba ||
          !Array.isArray(sampleGuards) ||
          !sampleGuards.length ||
          new Set(sampleGuards).size !== sampleGuards.length ||
          new Set([
            ...(sampleOperands ?? []), ...sampleGuards, ...packedSelectors,
            ...(targetIndex && sampleOperands ? [targetIndex] : []),
          ]).size > 8 ||
          !sampleGuards.every(
            (name) =>
              typeof name === "string" && /^[A-Za-z_][\w$]{0,63}$/.test(name),
          ))
      )
        throw Error(
          "VCS guard capture requires up to eight distinct local operands on a supported assignment.",
        );
      if (
        guardEntries !== undefined &&
        (!sampleGuards ||
          !Array.isArray(guardEntries) ||
          !guardEntries.length ||
          guardEntries.length > 8 ||
          guardEntries.some(
            (entry) =>
              !Array.isArray(entry?.names) ||
              !entry.names.length ||
              (kind === "blocking" &&
                (entry.wait !== undefined || entry.caseBody !== undefined)) ||
              (entry.takenWhenTrue !== undefined &&
                typeof entry.takenWhenTrue !== "boolean") ||
              (entry.caseBody !== undefined &&
                (typeof entry.caseBody?.defaultBranch !== "boolean" ||
                  (entry.caseBody.wrapBlock !== undefined && entry.caseBody.wrapBlock !== true) ||
                  (entry.caseBody.moduleRead !== undefined && entry.caseBody.moduleRead !== true) ||
                  (entry.caseBody.wrapBlock && entry.caseBody.moduleRead) ||
                  (entry.caseBody.localCaptureScope !== undefined &&
                    (!entry.caseBody.localCaptureScope?.first || !entry.caseBody.localCaptureScope?.last ||
                      entry.caseBody.wrapBlock || entry.caseBody.moduleRead)) ||
                  (entry.caseBody.localCaptureIfs !== undefined &&
                    (!entry.caseBody.localCaptureScope || !Array.isArray(entry.caseBody.localCaptureIfs) ||
                      !entry.caseBody.localCaptureIfs.length || entry.caseBody.localCaptureIfs.length > 8 ||
                      entry.caseBody.localCaptureIfs.some(guard =>
                        !guard?.first || !guard.last || !Array.isArray(guard.names) ||
                        !guard.names.length || guard.names.some(name => !sampleGuards.includes(name)) ||
                        (guard.takenWhenTrue !== undefined && guard.takenWhenTrue !== false)))) ||
                  entry.takenWhenTrue !== undefined)) ||
              (entry.wait !== undefined &&
                ((entry.wait !== true && entry.wait !== "standalone") ||
                  entry.caseBody !== undefined ||
                  entry.takenWhenTrue !== undefined)) ||
              new Set(entry.names).size !== entry.names.length ||
              entry.names.some((name) => !sampleGuards.includes(name)),
          ) ||
          guardEntries.reduce((count, entry) => count + entry.names.length +
            (entry.caseBody?.localCaptureIfs?.reduce((total, guard) => total + guard.names.length, 0) ?? 0), 0) >
            8)
      )
        throw Error("Invalid VCS guard entry capture.");
      if (
        !hash.test(statementId ?? "") ||
        !hash.test(processId ?? "") ||
        !hash.test(source?.sha256 ?? "") ||
        (kind !== "blocking" && kind !== "nonblocking") ||
        operator?.file !== source?.file
      )
        throw Error(
          "Select mapped procedural assignments with an original source operator.",
        );
      if (
        macro &&
        (taggedNba ||
          !identifier.test(macro.name ?? "") ||
          macro.definition?.file !== source.file ||
          macro.definition?.sha256 !== source.sha256)
      )
        throw Error("Invalid Verilator macro source mapping.");
      if (macroRewrite !== undefined && (
        !taggedNba || kind !== "nonblocking" || word !== undefined || modport ||
        !source.macro || !identifier.test(source.macro.name ?? "") ||
        !hash.test(source.macro.definition?.sha256 ?? "") ||
        !source.macro.definition?.file || !macroRewrite ||
        (macroRewrite.invocation !== undefined && !identifier.test(macroRewrite.invocation)) ||
        !Number.isInteger(macroRewrite.length) || macroRewrite.length < 2 ||
        typeof macroRewrite.lhs !== "string" ||
        typeof macroRewrite.prefix !== "string" ||
        !/^always(?:_ff)?\s+@\s*\(/.test(macroRewrite.prefix) ||
        typeof macroRewrite.rhs !== "string" || !macroRewrite.rhs.trim() ||
        typeof macroRewrite.suffix !== "string" ||
        (macroRewrite.site === undefined
          ? source.macro.statementOffset !== undefined
          : (!macroRewrite.site ||
            !Number.isSafeInteger(macroRewrite.site.process) || macroRewrite.site.process < 0 ||
            !Number.isSafeInteger(macroRewrite.site.statement) ||
            macroRewrite.site.statement <= macroRewrite.site.process ||
            source.macro.statementOffset !== macroRewrite.site.statement))
      )) throw Error("Invalid VCS macro source mapping.");
      if (
        targetRange !== undefined &&
        (!taggedNba ||
          !Array.isArray(targetRange) ||
          targetRange.length !== 2 ||
          !targetRange.every(
            (index) =>
              Number.isInteger(index) &&
              index >= -2147483648 &&
              index <= 2147483647,
          ) ||
          Math.abs(targetRange[0] - targetRange[1]) >= 4096)
      )
        throw Error(
          "Fixed packed slices require the VCS generator and a valid range.",
        );
      if (
        targetIndex !== undefined &&
        (!taggedNba ||
          (kind !== "nonblocking" && kind !== "blocking") ||
          targetRange !== undefined ||
          typeof targetIndex !== "string" ||
          !identifier.test(targetIndex))
      )
        throw Error("Dynamic packed targets require a simple VCS index.");
      if (
        targetIndexedPart !== undefined &&
        (!targetIndex ||
          !targetIndexedPart ||
          !Number.isInteger(targetIndexedPart.width) ||
          targetIndexedPart.width < 1 ||
          targetIndexedPart.width > 4096 ||
          typeof targetIndexedPart.ascendingIndices !== "boolean")
      )
        throw Error(
          "Indexed VCS targets require a constant positive width and direction.",
        );
      if (
        modport !== undefined &&
        (!taggedNba ||
          !modport ||
          kind !== "blocking" ||
          word !== undefined ||
          !instancePath.test(modport.owner ?? "") ||
          !/^[A-Za-z_][\w$]*\.[A-Za-z_][\w$]*$/.test(modport.lhs ?? "") ||
          !Number.isInteger(modport.component) ||
          modport.component < 0 ||
          modport.component >= 64 ||
          !Number.isInteger(modport.width) ||
          modport.width < 2 ||
          modport.width > 4096 ||
          !Array.isArray(modport.rhsRange) ||
          modport.rhsRange.length !== 2 ||
          !modport.rhsRange.every(
            (bit) => Number.isInteger(bit) && bit >= 0 && bit < modport.width,
          ) ||
          modport.rhsRange[0] - modport.rhsRange[1] !==
            (targetRange ? Math.abs(targetRange[0] - targetRange[1]) : 0) ||
          externalAssignments.has(statementId))
      )
        throw Error("Invalid VCS output modport component.");
      if (concatenation !== undefined) {
        const { component, width, rhsRange } = concatenation ?? {};
        if (!taggedNba || word !== undefined || modport || targetIndex || packedTarget ||
            macro || macroRewrite || guardEntries || sampleGuards || externalAssignments.has(statementId) ||
            !Number.isInteger(component) || component < 0 || component >= 64 ||
            !Number.isInteger(width) || width < 1 || width > 4096 ||
            !Array.isArray(rhsRange) || rhsRange.length !== 2 ||
            !rhsRange.every(bit => Number.isInteger(bit) && bit >= 0 && bit < width) ||
            rhsRange[0] < rhsRange[1] ||
            (targetRange && Math.abs(targetRange[0] - targetRange[1]) !== rhsRange[0] - rhsRange[1]))
          throw Error("Invalid packed concatenation component.");
      }
      if (seen.has(statementId))
        throw Error("Duplicate selected statement " + statementId);
      if (Object.hasOwn(statements, statementId))
        throw Error(
          "External step ID overlaps an RTL statement " + statementId,
        );
      seen.add(statementId);
      const filename = path.resolve(source.file);
      if (liveScale && /[\x00-\x1f]/.test(filename))
        throw Error("Live statement probes require source paths without control characters.");
      const file = registerFile(filename, source.sha256);
      if (modport) {
        const key = digest(
          JSON.stringify([source.sha256, source.line, source.column]),
        );
        const site = digest(JSON.stringify([key, modport.component]));
        const group = file.modports.get(key) ?? {
          source,
          operator,
          ...modport,
          calls: new Map(),
        };
        const existing = group.calls.get(site);
        if (
          group.lhs !== modport.lhs ||
          group.width !== modport.width ||
          group.operator.line !== operator.line ||
          group.operator.column !== operator.column ||
          (existing && existing.join(":") !== modport.rhsRange.join(":"))
        )
          throw Error(
            "Conflicting modport probe mappings at " +
              filename +
              ":" +
              source.line,
          );
        if (
          sites.some(
            (entry) => entry.site === site && entry.owner === modport.owner,
          )
        )
          throw Error("Duplicate modport component in " + modport.owner);
        group.calls.set(site, modport.rhsRange);
        file.modports.set(key, group);
        statements[statementId] = source;
        sites.push({
          site,
          instance: map.instance,
          owner: modport.owner,
          signal: map.signal,
          statementId,
          processId,
          kind,
          modportWidth: modport.width,
          ...(targetRange ? { targetRange } : {}),
        });
        continue;
      }
      const site = digest(
        JSON.stringify([source.sha256, source.line, source.column, map.signal,
          ...(concatenation ? ["component", concatenation.component] : []),
          ...(macroRewrite?.site ? [macroRewrite.site.statement] : [])]),
      );
      const previous = file.replacements.get(site);
      if (frameLocals && previous?.frameLocals &&
          (frameLocals.routine !== previous.frameLocals.routine ||
            JSON.stringify(frameLocals.names) !== JSON.stringify(previous.frameLocals.names)))
        throw Error("Conflicting local variable probes in " + filename + ":" + source.line);
      if (
        previous &&
        (JSON.stringify(previous.sampleOperands) !==
          JSON.stringify(sampleOperands) ||
          JSON.stringify(previous.sampleGuards) !==
            JSON.stringify(sampleGuards) ||
          JSON.stringify(previous.guardEntries) !==
            JSON.stringify(guardEntries) ||
          JSON.stringify(previous.packedTarget) !== JSON.stringify(packedTarget) ||
          JSON.stringify(previous.concatenation) !== JSON.stringify(concatenation) ||
          previous.indexedTags !== indexedTags ||
          JSON.stringify(previous.macroRewrite) !== JSON.stringify(macroRewrite))
      )
        throw Error(
          "Conflicting operand capture options for " +
            filename +
            ":" +
            source.line,
        );
      const fileRead = fileReads.get(statementId);
      if (word !== undefined && fileRead)
        throw Error("VCS file reads require direct blocking assignments.");
      if (previous?.fileRead && fileRead && previous.fileRead !== fileRead)
        throw Error(
          "Conflicting source steps for file read at " +
            filename +
            ":" +
            source.line,
        );
      if (map.captureNbaSchedule && kind === "nonblocking") scheduleSites.add(site);
      file.replacements.set(site, {
        site,
        signal,
        ...(arrayElement ? { word, arraySelector } : {}),
        source,
        operator,
        macro,
        macroRewrite,
        concatenation,
        kind,
        frameLocals: frameLocals ?? previous?.frameLocals,
        targetRange,
        targetIndex,
        targetIndexedPart,
        packedTarget,
        indexedTags,
        sampleOperands,
        sampleGuards,
        guardEntries,
        fileRead: fileRead ?? previous?.fileRead,
        recordExternal:
          externalAssignments.has(statementId) ||
          file.replacements.get(site)?.recordExternal,
      });
      statements[statementId] = macro
        ? { ...source, macro }
        : frameLocals?.widths ? {
          ...source,
          localWidths: frameLocals.widths,
          ...(frameLocals.shapes ? { localShapes: frameLocals.shapes } : {}),
        } : source;
      sites.push({
        site,
        instance: map.instance,
        signal: map.signal,
        statementId,
        processId,
        kind,
        ...(frameLocals ? { frameLocals } : {}),
        ...(concatenation ? { concatenation } : {}),
        ...(targetRange ? { targetRange } : {}),
        ...(targetIndex ? { targetIndex } : {}),
        ...(targetIndexedPart ? { targetIndexedPart } : {}),
        ...(packedTarget ? { packedTarget } : {}),
        ...(indexedTags ? { indexedTags } : {}),
        ...(sampleOperands ? { sampleOperands } : {}),
        ...(sampleGuards ? { sampleGuards } : {}),
        ...(guardEntries ? { guardEntries } : {}),
        ...(arrayElement ? { arrayElement } : {}),
      });
      for (const [body, kind] of [
        [processBody, "process"],
        ...branches.map((body) => [body, "branch"]),
      ]) {
        if (body?.begin.file !== source.file || body.first.file !== source.file)
          continue;
        const site = digest(JSON.stringify([kind, source.sha256, body.begin]));
        file.processes.set(site, { body, kind });
        const bySite = processSites.get(site) ?? new Map();
        bySite.set(map.instance, processId);
        processSites.set(site, bySite);
      }
    }
    if (!liveScale || map.callSites === undefined) continue;
    if (!Array.isArray(map.callSites)) throw Error("Expected an array of Verilator call sites.");
    for (const call of map.callSites) {
      if (typeof call?.file !== "string" || !call.file ||
          !hash.test(call.sha256 ?? "") || typeof call.assignment !== "boolean" ||
          typeof call.caller !== "string" || !call.caller || call.caller.length > 4096 ||
          /[\x00-\x1f]/.test(call.caller) || !identifier.test(call.callee ?? ""))
        throw Error("Invalid Verilator call site.");
      const filename = path.resolve(call.file);
      if (Buffer.byteLength(filename) > 4096 || /[\x00-\x1f]/.test(filename))
        throw Error("Verilator call probes require a valid source path.");
      const file = registerFile(filename, call.sha256);
      const key = JSON.stringify([call.startLine, call.startColumn]);
      const previous = file.calls.get(key);
      const location = { ...call, file: filename };
      if (previous && JSON.stringify(previous.location) !== JSON.stringify(location))
        throw Error("Conflicting Verilator call locations in " + filename);
      const instances = previous?.instances ?? new Set();
      instances.add(map.instance);
      file.calls.set(key, { location, instances });
    }
  }
  for (const assignment of externalAssignments)
    if (!seen.has(assignment))
      throw Error("Unknown external evaluation assignment " + assignment);
  if (!sites.length) throw Error("No assignments were selected.");
  const hasBlockingParts = sites.some(
    ({ kind, targetIndexedPart, packedTarget, concatenation, targetRange }) =>
      kind === "blocking" && (targetIndexedPart || packedTarget || (concatenation && targetRange)),
  );
  const imports = probeImports(sites, liveScale, taggedNba, hasBlockingParts, fileReads);
  const nbaTags = new Map();
  const scheduleTags = new Map();
  const vcsSources = [];
  const names = new Set([
    "wave_workbench_probe.sv",
    "wave_workbench_probes.h",
    "execution-probes.json",
    ...(liveScale ? ["execution-source.jsonl"] : []),
  ]);
  for (const [filename, file] of files) {
    const bytes = await readFile(filename);
    if (digest(bytes) !== file.sha256)
      throw Error("Source changed since mapping " + filename);
    const text = bytes.toString("utf8");
    const lexical = codeOnly(text);
    const lineStarts = [
      0,
      ...Array.from(text.matchAll(/\n/g), (match) => match.index + 1),
      text.length,
    ];
    const edits = [];
    const macroEdits = new Map();
    const nbaDeclarations = new Map();
    const nbaGroups = new Map();
    const arrayWrites = new Map();
    const compoundWrites = new Map();
    const guardLocals = new Map();
    const guardWraps = new Map();
    const guardReaders = new Map();
    const caseSnapshots = new Map();
    const calls = new Map();
    for (const { location, instances } of file.calls.values()) {
      const start = offset(lineStarts, { line: location.startLine, column: location.startColumn });
      const end = synchronousCallEnd(lexical, start, offset(lineStarts, location),
        location.callee, location.assignment);
      if (!end) throw Error("Source does not match the synchronous call at " + filename + ":" + location.line);
      const site = digest(JSON.stringify(location));
      const scope = '$sformatf("%m")';
      const enter = "wave_workbench_probe::wave_workbench_call_enter_scoped(" +
        [JSON.stringify(site), scope, ...[location.caller, location.callee, filename, location.line, location.column]
          .map(value => JSON.stringify(value))].join(", ") + ");";
      const leave = "wave_workbench_probe::wave_workbench_call_leave_scoped(" +
        [JSON.stringify(site), scope, JSON.stringify(location.callee)].join(", ") + ");";
      calls.set(start, { end, enter, leave });
      for (const instance of instances)
        sites.push({ site, instance, processId: "", statementId: "", signal: "", kind: "call" });
    }
    if (taggedNba) {
      for (const write of file.replacements.values()) {
        if (write.kind !== "nonblocking") continue;
        const start = offset(lineStarts, write.source);
        const headerEnd = moduleHeaderEnd(lexical, start, filename);
        const key = JSON.stringify([headerEnd, write.signal, write.word]);
        const group = nbaGroups.get(key) ?? { headerEnd, writes: [] };
        group.writes.push(write);
        nbaGroups.set(key, group);
      }
      for (const { headerEnd, writes } of nbaGroups.values()) {
        const declarations = nbaDeclarations.get(headerEnd) ?? new Map();
        for (const [tag, group] of groupVcsNbaTags(writes)) {
          if (lexical.includes(tag))
            throw Error("NBA probe variable already exists in " + filename);
          declarations.set(tag, group[0].indexedTags);
          for (const write of group) nbaTags.set(write.site, tag);
          // Independent per-site tags can still fire when VCS coalesces the
          // common destination tag. Keep that common tag for commit checks.
          if (group.length < 2 || !group.some(write => scheduleSites.has(write.site))) continue;
          for (const write of group) {
            if (write.word !== undefined || write.indexedTags || write.packedTarget ||
                write.macroRewrite || write.targetIndex || write.concatenation) continue;
            const scheduleTag = "wave_workbench_nba_schedule_" + write.site.slice(0, 16);
            if (lexical.includes(scheduleTag) || declarations.has(scheduleTag))
              throw Error("NBA schedule variable already exists in " + filename);
            declarations.set(scheduleTag, false);
            scheduleTags.set(write.site, scheduleTag);
          }
        }
        nbaDeclarations.set(headerEnd, declarations);
      }
    }
    for (const write of file.replacements.values()) {
      if (!write.concatenation) continue;
      const start = offset(lineStarts, write.source);
      const components = compoundWrites.get(start) ?? [];
      components.push(write);
      compoundWrites.set(start, components);
    }
    for (const [start, components] of compoundWrites)
      edits.push(packedConcatenationEdit(start, components, text, lexical, lineStarts, nbaTags, xcelium));
    for (const {
      site,
      signal,
      source,
      operator,
      concatenation,
      macro,
      macroRewrite,
      kind,
      frameLocals,
      targetRange,
      targetIndex,
      targetIndexedPart,
      packedTarget,
      indexedTags,
      sampleOperands,
      sampleGuards,
      guardEntries,
      recordExternal,
      fileRead,
      word,
      arraySelector,
    } of file.replacements.values()) {
      if (concatenation) continue;
      const start = offset(lineStarts, source);
      const op = offset(lineStarts, operator);
      const token = kind === "blocking" ? "=" : "<=";
      if (macroRewrite) {
        const { definition, wrapperDefinitions = [] } = source.macro;
        if (!Array.isArray(wrapperDefinitions))
          throw Error("Invalid VCS wrapper definition mapping.");
        for (const position of [definition, ...wrapperDefinitions]) {
          if (!position?.file || !hash.test(position.sha256 ?? ""))
            throw Error("Invalid VCS macro source mapping.");
          if (digest(await readFile(position.file)) !== position.sha256)
            throw Error("Macro definition changed since mapping " + position.file);
        }
        const invocation = text.slice(start, start + macroRewrite.length);
        const macroName = macroRewrite.invocation ?? source.macro.name;
        if (/^`([A-Za-z_$][\w$]*)\s*\(/.exec(invocation)?.[1] !== macroName || invocation.at(-1) !== ")")
          throw Error("Macro invocation changed since mapping " + filename);
      }
      const expanded = macroRewrite ??
        (
        macro &&
        simpleAssignmentMacro(text.split(/\r?\n/), source.line, source.column)
        );
      if (
        macro &&
        (!expanded ||
          expanded.name !== macro.name ||
          expanded.lhs !== signal ||
          expanded.operator !== token ||
          expanded.definition.line !== macro.definition.line ||
          expanded.definition.column !== macro.definition.column)
      )
        throw Error(
          "The selected macro no longer matches its definition at " +
            filename +
            ":" +
            source.line,
        );
      const end = expanded
        ? start + expanded.length - 1
        : lexical.indexOf(";", op + token.length);
      const left =
        (expanded?.lhs ?? lexical.slice(start, op)).replace(/\s+/g, "");
      const base =
        arraySelector === undefined
          ? signal
          : signal + "[" + arraySelector + "]";
      const selection =
        targetRange &&
        (targetRange[0] === targetRange[1]
          ? [
              base + "[" + targetRange[0] + "]",
              base + "[" + targetRange.join(":") + "]",
            ]
          : [base + "[" + targetRange.join(":") + "]"]);
      const indexedSuffix = targetIndexedPart
        ? (targetIndexedPart.ascendingIndices ? "+:" : "-:") +
          targetIndexedPart.width
        : "";
      if (
        !(
            selection ?? [
              packedTarget
                ? packedLeftHandSide(base, packedTarget)
                :
              targetIndex
                ? base + "[" + targetIndex + indexedSuffix + "]"
                : base,
            ]
          ).includes(left) ||
        (!expanded && (op <= start || !lexical.startsWith(token, op) || end < 0))
      )
        throw Error(
          "Source does not match a complete assignment at " +
            filename +
            ":" +
            source.line,
        );
      const originalRhs = expanded?.rhs ?? text.slice(op + token.length, end);
      const call = calls.get(start);
      if (call) {
        if (call.end !== end + 1) throw Error("Overlapping call and assignment in " + filename);
        calls.delete(start);
      }
      const lexicalRhs = macroRewrite ? codeOnly(originalRhs) : lexical.slice(op + token.length, end);
      let rhs = taggedNba ? originalRhs : originalRhs.trim();
      const descriptor =
        fileRead &&
        /^\s*\$fgetc\s*\(\s*([A-Za-z_][\w$]*)\s*\)\s*$/.exec(
          lexicalRhs,
        )?.[1];
      if (
        fileRead &&
        (kind !== "blocking" || !descriptor || targetRange || targetIndex || packedTarget)
      )
        throw Error(
          "File reads require a blocking whole-variable assignment from $fgetc with a simple descriptor.",
        );
      if (
        !rhs.trim() ||
        ((!expanded || macroRewrite) && /[`#]/.test(lexicalRhs))
      )
        throw Error(
          "Select an assignment without macros or intra-assignment delays.",
        );
      if (
        (targetIndex || packedTarget || arraySelector !== undefined) &&
        /(?:[\w$]\s*\(|\+\+|--|(?<![=!<>])=(?!=))/.test(lexicalRhs)
      )
        throw Error(
          "Select a dynamic or array word assignment with a side-effect-free RHS.",
        );
      const sample = "wave_probe_" + site.slice(0, 16);
      if (lexical.includes(sample))
        throw Error("Probe variable already exists in " + filename);
      const { bareCaptures, entryValues, standaloneWait } = vcsGuardCaptures(
        guardEntries,
        text,
        lexical,
        lineStarts,
        start,
        guardLocals,
        guardWraps,
        guardReaders,
        caseSnapshots,
        filename,
      );
      if (arraySelector !== undefined) {
        const existing = arrayWrites.get(start);
        const write = existing ?? {
          start,
          end: end + 1,
          signal,
          arraySelector,
          suffix: left.slice(base.length),
          rhs: originalRhs,
          precedingLines: text.slice(start, op).match(/\n/g)?.length ?? 0,
          variants: [],
        };
        if (
          write.end !== end + 1 ||
          write.arraySelector !== arraySelector ||
          write.suffix !== left.slice(base.length)
        )
          throw Error(
            "Conflicting array write selections for " +
              filename +
              ":" +
              source.line,
          );
        if (bareCaptures.size) {
          if (
            write.guardLocals &&
            JSON.stringify([...write.guardLocals]) !==
              JSON.stringify([...bareCaptures])
          )
            throw Error("Conflicting VCS guard entry operands.");
          write.guardLocals = bareCaptures;
        }
        if (
          existing &&
          JSON.stringify(write.standaloneWait) !==
            JSON.stringify(standaloneWait)
        )
          throw Error("Conflicting standalone wait mapping.");
        write.standaloneWait = standaloneWait;
        write.variants.push({
          word,
          site,
          tag: nbaTags.get(site),
          sampleGuards,
          entryValues,
        });
        arrayWrites.set(start, write);
        continue;
      }
      const operandLocals = new Map();
      const savedIndex = (targetIndex || packedTarget) && sample + "_index";
      if (sampleOperands) {
        const expression = vscOperandExpression(originalRhs);
        if (
          recordExternal ||
          !expression ||
          expression.names.length !== sampleOperands.length ||
          !expression.names.every((name) => sampleOperands.includes(name))
        )
          throw Error(
            "Operand capture requires a supported expression using the listed local signals.",
          );
        for (const [index, name] of expression.names.entries())
          operandLocals.set(name, name === targetIndex ? savedIndex : sample + "_operand_" + index);
        rhs = expression.code.replace(/(?:\d[\d_]*)?'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]+|[A-Za-z_][\w$]*/g, (token) =>
          operandLocals.get(token) ?? token,
        );
      }
      if (targetIndex && sampleOperands) operandLocals.set(targetIndex, savedIndex);
      for (const name of sampleGuards ?? [])
        if (!operandLocals.has(name))
          operandLocals.set(name, sample + "_operand_" + operandLocals.size);
      for (const selector of packedTarget?.selectors ?? []) {
        const name = packedExecutionIndexOperand(selector);
        if (name && !operandLocals.has(name))
          operandLocals.set(name, sample + "_operand_" + operandLocals.size);
      }
      const operandArguments = operandLocals.size
        ? ", $sformatf(" +
          JSON.stringify(
            [...operandLocals.keys()].map((name) => name + "=%b").join(","),
          ) +
          ", " +
          [...operandLocals.values()].join(", ") +
          ")"
        : "";
      const sampledBlockingEvaluation =
        "wave_workbench_probe::wave_workbench_blocking_evaluate_" +
        (entryValues.length ? "guarded(" : "sampled(") +
        JSON.stringify(site) +
        ', $sformatf("%b", ' +
        sample +
        ")" +
        operandArguments +
        vcsGuardArguments(entryValues) +
        ");";
      const probe = (value, committed) =>
        "wave_workbench_probe::wave_workbench_write" + (liveScale ? "_scoped(" : "(") +
        JSON.stringify(site) +
        (liveScale ? ', $sformatf("%m")' : "") +
        ', $sformatf("%b", ' +
        value +
        "), " +
        committed +
        ");";
      const sampledNbaIndex =
        kind === "nonblocking" && savedIndex && operandLocals.size;
      const guardArguments = vcsGuardArguments(entryValues);
      const savedTarget = packedTarget
        ? packedLeftHandSide(signal, packedTarget, operandLocals)
        : savedIndex
        ? signal + "[" + savedIndex + indexedSuffix + "]"
        : left;
      const indexedBlocking = kind === "blocking" && !!savedIndex;
      const blockingPart = targetIndexedPart || packedTarget;
      const indexText = packedTarget?.part ? savedIndex : '$sformatf("%0d", ' + savedIndex + ")";
      const packedLeft = packedTarget
        ? packedWidth(packedTarget.dimensions) - 1
        : "$left(" + signal + ")";
      const blockingPartProbe = (committed) =>
        "wave_workbench_probe::wave_workbench_blocking_write_part(" +
        [
          JSON.stringify(site),
          '$sformatf("%b", ' + sample + ")",
          indexText,
          packedLeft,
          packedTarget ? 0 : "$right(" + signal + ")",
          committed,
          committed ? '$sformatf("%b", ' + signal + ")" : '""',
        ].join(", ") +
        (committed
          ? ', "", ""'
          : (operandArguments || ', ""') + (guardArguments || ', ""')) +
        ");";
      const indexedProbe = (value, committed) =>
        "wave_workbench_probe::" +
        (!committed && guardArguments
          ? "wave_workbench_blocking_evaluate_index_guarded("
          : "wave_workbench_blocking_write_index(") +
        JSON.stringify(site) +
        ', $sformatf("%b", ' +
        value +
        ")" +
        ', $sformatf("%0d", ' +
        savedIndex +
        ")" +
        ", $low(" +
        signal +
        "), $high(" +
        signal +
        ")" +
        (!committed && guardArguments
          ? operandArguments + guardArguments
          : ", " +
            committed +
            (committed || !operandLocals.size ? ', ""' : operandArguments)) +
        ");";
      let write = savedTarget + " " + token + " " + sample + ";";
      let nbaToken;
      if (kind === "nonblocking" && taggedNba) {
        nbaToken = sample + "_ordinal";
        const tag = nbaTags.get(site) +
          (indexedTags ? "[" + nbaToken + " % " + nbaIndexTagCount + "]" : "");
        const scheduleTag = scheduleTags.get(site);
        const taggedWrite = scheduleTag
          ? taggedNbaWrite(savedTarget, sample, `${scheduleTag}, ${tag}`, `${nbaToken}, ${nbaToken}`, false)
          : taggedNbaWrite(savedTarget, sample, tag, nbaToken, xcelium);
        let observedWrite = taggedWrite;
        if (targetIndexedPart) {
          const base = "$signed(64'(" + savedIndex + "))";
          const delta = targetIndexedPart.width - 1;
          const first = targetIndexedPart.ascendingIndices ? base : base + " - " + delta;
          const last = targetIndexedPart.ascendingIndices ? base + " + " + delta : base;
          // VCS can drop an in-range write when a partially clipped vector is
          // part of the tag concatenation. Schedule the original write first.
          observedWrite = "begin if (" + first + " < $low(" + signal + ") || " +
            last + " > $high(" + signal + ")) begin " + write + " " +
            tag + " <= " + nbaToken + "; end else " + taggedWrite + " end";
        }
        write =
          "if (" +
          nbaToken +
          " != 0) " +
          observedWrite +
          " else " +
          write;
      }
      const localArguments = frameLocals ? ", " + JSON.stringify(frameLocals.routine) + ", $sformatf(" +
        JSON.stringify(frameLocals.names.map(name => name + "=%b").join(",")) + ", " +
        frameLocals.names.join(", ") + ")" : "";
      const replacement = [
        ...(liveScale ? [
          "begin",
          "wave_workbench_probe::" + (frameLocals
            ? "wave_workbench_statement_entry_locals("
            : "wave_workbench_statement_entry_scoped(") +
            JSON.stringify(site) + ', $sformatf("%m"), ' +
            [filename, source.line, source.column].map(value => JSON.stringify(value)).join(", ") +
            localArguments + ");",
        ] : []),
        "begin",
        ...vcsGuardDeclarations(bareCaptures),
        ...(targetIndex
          ? [
              "automatic type(" +
                targetIndex +
                ") " +
                savedIndex +
                " = " +
                targetIndex +
                ";",
            ]
          : []),
        ...Array.from(
          [...operandLocals].filter(([, local]) => local !== savedIndex),
          ([name, local]) =>
            "automatic type(" + name + ") " + local + " = " + name + ";",
        ),
        ...(packedTarget ? [packedIndexDeclaration(packedTarget, operandLocals, savedIndex)] : []),
        "automatic type(" +
          savedTarget +
          ") " +
          sample +
          (recordExternal || call ? ";" : " = " + rhs + ";"),
        ...(call ? [call.enter, sample + " = " + rhs + ";", call.leave] : []),
        ...(descriptor
          ? [
              "automatic int " + sample + "_offset;",
              "automatic int " + sample + "_byte;",
            ]
          : []),
        ...(recordExternal
          ? [
              "wave_workbench_probe::wave_workbench_begin_evaluation(" +
                JSON.stringify(site) +
                ");",
              ...(descriptor
                ? [
                    sample + "_offset = $ftell(" + descriptor + ");",
                    sample + "_byte = $fgetc(" + descriptor + ");",
                    "wave_workbench_probe::wave_workbench_file_read(" +
                      JSON.stringify(fileRead) +
                      ", " +
                      sample +
                      "_offset, " +
                      sample +
                      "_byte);",
                    sample + " = " + sample + "_byte;",
                  ]
                : [sample + " = " + rhs + ";"]),
            ]
          : []),
        ...(nbaToken
          ? [
              "automatic longint unsigned " +
                nbaToken +
                " = wave_workbench_probe::" +
                (savedIndex
                  ? sampledNbaIndex
                    ? "wave_workbench_nba_evaluate_index_sampled"
                    : "wave_workbench_nba_evaluate_index"
                  : entryValues.length
                    ? "wave_workbench_nba_evaluate_guarded"
                    : operandLocals.size
                      ? "wave_workbench_nba_evaluate_sampled"
                      : "wave_workbench_nba_evaluate") +
                "(" +
                JSON.stringify(site) +
                ', $sformatf("%b", ' +
                sample +
                ")" +
                (savedIndex ? ", " + indexText : "") +
                operandArguments +
                (guardArguments || (sampledNbaIndex ? ', ""' : "")) +
                ");",
            ]
          : [
              indexedBlocking
                ? blockingPart
                  ? blockingPartProbe(0)
                  : indexedProbe(sample, 0)
                : operandLocals.size
                  ? sampledBlockingEvaluation
                  : probe(sample, 0),
            ]),
        write,
        ...(kind === "blocking"
          ? [
              indexedBlocking
                ? blockingPart
                  ? blockingPartProbe(1)
                  : indexedProbe(savedTarget, 1)
                : probe(left, 1),
            ]
          : []),
        "end",
        ...(liveScale ? ["end"] : []),
      ].join(taggedNba ? " " : "\n");
      if (macroRewrite) {
        const before = macroRewrite.prefix + " ";
        const after = macroRewrite.suffix ? " " + macroRewrite.suffix : "";
        const original = macroRewrite.lhs + " <= " + originalRhs + " ;";
        const expansion = before + original + after;
        const invocation = macroEdits.get(start) ?? { end: end + 1, expansion, edits: [] };
        if (invocation.end !== end + 1 || invocation.expansion !== expansion)
          throw Error("Conflicting expansions for the selected macro in " + filename);
        invocation.edits.push({ start: before.length, end: before.length + original.length, replacement });
        macroEdits.set(start, invocation);
        continue;
      }
      edits.push(
        wrapStandaloneWait(
          text,
          {
            start,
            end: end + 1,
            // Preserve subsequent KDB line numbers when the generated path is mapped to the original RTL.
            replacement:
              replacement +
              (taggedNba
                ? "\n".repeat(
                    text.slice(start, fileRead ? end : op).match(/\n/g)
                      ?.length ?? 0,
                  )
                : ""),
          },
          standaloneWait,
        ),
      );
    }
    for (const [start, { end, enter, leave }] of calls)
      edits.push({ start, end, replacement: "begin " + enter + " " + text.slice(start, end) + " " + leave + " end" });
    for (const [start, invocation] of macroEdits) {
      const { end, expansion } = invocation;
      let replacement = expansion;
      let previous = expansion.length;
      for (const edit of invocation.edits.sort((a, b) => b.start - a.start)) {
        if (edit.end > previous)
          throw Error("Selected macro assignments overlap in " + filename);
        replacement = replacement.slice(0, edit.start) + edit.replacement + replacement.slice(edit.end);
        previous = edit.start;
      }
      // Keep source lines stable for modules and statements after the invocation.
      replacement += "\n".repeat(text.slice(start, end).match(/\n/g)?.length ?? 0);
      edits.push({ start, end, replacement });
    }
    for (const write of arrayWrites.values())
      edits.push(
        wrapStandaloneWait(text, vcsArrayNbaEdit(write, xcelium), write.standaloneWait),
      );
    for (const [key, group] of file.modports) {
      const start = offset(lineStarts, group.source);
      const operator = offset(lineStarts, group.operator);
      const end = lexical.indexOf(";", operator + 1);
      const left = lexical.slice(start, operator).replace(/\s+/g, "");
      if (
        start >= operator ||
        end < 0 ||
        left !== group.lhs ||
        lexical[operator] !== "=" ||
        !/^\s*[A-Za-z_][\w$]*\s*$/.test(lexical.slice(operator + 1, end))
      )
        throw Error(
          "Source does not match a simple modport assignment at " +
            filename +
            ":" +
            group.source.line,
        );
      const sample = "wave_probe_" + key.slice(0, 16);
      if (lexical.includes(sample))
        throw Error("Probe variable already exists in " + filename);
      const covered = new Set();
      for (const range of group.calls.values())
        for (let bit = range[1]; bit <= range[0]; bit++) {
          if (covered.has(bit))
            throw Error("Overlapping modport RHS probe ranges.");
          covered.add(bit);
        }
      const calls = (complete) =>
        [...group.calls].map(
          ([site, range]) =>
            "wave_workbench_probe::wave_workbench_write(" +
            JSON.stringify(site) +
            ', $sformatf("%b", ' +
            sample +
            "[" +
            range.join(":") +
            "]), " +
            complete +
            ");",
        );
      edits.push({
        start,
        end: end + 1,
        replacement:
          [
            "begin automatic logic [" +
              (group.width - 1) +
              ":0] " +
              sample +
              " = " +
              lexical.slice(operator + 1, end).trim() +
              ";",
            ...calls(0),
            group.lhs + " = " + sample + ";",
            ...calls(1),
            "end",
          ].join(" ") +
          "\n".repeat(text.slice(start, end).match(/\n/g)?.length ?? 0),
      });
    }
    for (const [position, captures] of guardLocals) {
      const wrapEnd = guardWraps.get(position);
      edits.push({
        start: position,
        end: position,
        replacement: (wrapEnd === undefined ? " " : "begin ") +
          vcsGuardDeclarations(captures, guardReaders).join(" ") + " ",
      });
      if (wrapEnd !== undefined)
        edits.push({ start: wrapEnd, end: wrapEnd, replacement: " end " });
    }
    const readersByModule = new Map();
    for (const { moduleEnd, name, operand } of guardReaders.values()) {
      if (moduleEnd === undefined) continue;
      const declarations = readersByModule.get(moduleEnd) ?? [];
      declarations.push(` function automatic string ${name}(); return $sformatf("%b", ${operand}); endfunction `);
      readersByModule.set(moduleEnd, declarations);
    }
    for (const [position, declarations] of readersByModule)
      edits.push({ start: position, end: position, replacement: declarations.join("") });
    const snapshotsByPosition = new Map();
    for (const { declarations, statement, operands } of caseSnapshots.values()) {
      const locals = snapshotsByPosition.get(declarations) ?? [];
      const samples = snapshotsByPosition.get(statement) ?? [];
      for (const [operand, name] of operands) {
        locals.push(` automatic string ${name}; `);
        samples.push(` ${name} = $sformatf("%b", ${operand}); `);
      }
      snapshotsByPosition.set(declarations, locals);
      snapshotsByPosition.set(statement, samples);
    }
    for (const [position, statements] of snapshotsByPosition)
      edits.push({ start: position, end: position, replacement: statements.join("") });
    for (const [offset, declarations] of nbaDeclarations)
      edits.push({
        start: offset,
        end: offset,
        replacement: [...declarations]
          .map(([tag, indexed]) => " bit [63:0] " + tag +
            (indexed ? " [0:" + (nbaIndexTagCount - 1) + "]" : "") + ";")
          .join(""),
      });
    for (const [site, { body, kind }] of file.processes) {
      if (
        !body.begin.line ||
        !body.first.line ||
        !body.begin.column ||
        !body.first.column
      )
        continue;
      const begin = offset(lineStarts, body.begin);
      const first = offset(lineStarts, body.first);
      const wraps = body.wrapEnd !== undefined;
      if (wraps) {
        if (!taggedNba || kind !== "process" || body.wrapEnd?.file !== body.first.file || begin !== first)
          throw Error("Invalid VCS process body in " + filename);
        const end = offset(lineStarts, body.wrapEnd);
        if (end <= first || !/(?:;|\bend)\s*$/.test(lexical.slice(first, end)))
          throw Error("Cannot wrap the VCS process body in " + filename);
        edits.push({ start: end, end, replacement: " end" });
      } else if (vcsProcessBlockEntry(lexical.slice(begin, first)) !== first - begin) continue;
      edits.push({
        start: first,
        end: first,
        replacement:
          (wraps ? "begin " : "") + "wave_workbench_probe::wave_workbench_" +
          kind +
          (liveScale ? "_scoped(" : "(") +
          JSON.stringify(site) +
          (liveScale ? ', $sformatf("%m")' : "") +
          ");\n",
      });
      for (const [instance, processId] of processSites.get(site)) {
        const statementId =
          kind === "branch" ? digest(JSON.stringify([instance, site])) : "";
        if (statementId)
          statements[statementId] = { ...body.begin, sha256: file.sha256 };
        sites.push({
          site,
          instance,
          processId,
          statementId,
          signal: "",
          kind,
        });
      }
    }
    if (xcelium) localizeProbeImports(edits, lexical, filename, imports);
    edits.sort((a, b) => b.start - a.start || b.end - a.end);
    let previous = text.length;
    let preservesLines = true;
    file.contents = text;
    for (const edit of edits) {
      if (edit.end > previous)
        throw Error("Selected assignments overlap in " + filename);
      // Two edits can cancel each other's line delta while shifting every
      // intervening declaration in KDB.
      if (edit.replacement.split("\n").length !== text.slice(edit.start, edit.end).split("\n").length)
        preservesLines = false;
      file.contents =
        file.contents.slice(0, edit.start) +
        edit.replacement +
        file.contents.slice(edit.end);
      previous = edit.start;
    }
    file.name = path.basename(filename);
    if (names.has(file.name))
      throw Error("Duplicate generated filename " + file.name);
    names.add(file.name);
    if (taggedNba && !xcelium && preservesLines)
      vcsSources.push({ path: filename, sha256: file.sha256, generatedSha256: digest(file.contents) });
  }
  if (maps.some(map => map.captureNbaSchedule) && !scheduleTags.size)
    throw Error("Schedule capture requires repeated fixed nonblocking writes to the same destination.");
  await mkdir(output);
  if (taggedNba)
    for (const site of sites) {
      if (nbaTags.has(site.site)) site.nbaTag = nbaTags.get(site.site);
      if (scheduleTags.has(site.site)) site.nbaScheduleTag = scheduleTags.get(site.site);
    }
  const hasModports = sites.some(({ owner }) => owner);
  const probePackage = [
    "/* verilator lint_off TIMESCALEMOD */",
    "package wave_workbench_probe;",
    ...imports,
    "endpackage",
    "/* verilator lint_on TIMESCALEMOD */",
    "",
  ].join("\n");
  const probeMap =
    JSON.stringify(
      {
        statements,
        sites,
        ...(vcsSources.length && vcsSources.length === files.size
          ? { vcsSources: { packageSha256: digest(probePackage), files: vcsSources } }
          : {}),
        ...(xcelium ? { xceliumNba: true } : taggedNba ? { vcsNba: true } : {}),
        ...(hasModports ? { vcsModportCallbacks: true } : {}),
      },
      null,
      2,
    ) + "\n";
  const vcsMetadata = taggedNba
    ? "#define WAVE_WORKBENCH_VCS_NBA_TAGS 1\n" +
      (scheduleTags.size
        ? "#define WAVE_WORKBENCH_NBA_SCHEDULE_TAGS { " +
          sites.map(site => site.nbaScheduleTag ? JSON.stringify(site.nbaScheduleTag) : "0").join(", ") + " }\n"
        : "") +
      (sites.some(({ indexedTags }) => indexedTags)
        ? "#define WAVE_WORKBENCH_NBA_INDEX_TAG_COUNT " + nbaIndexTagCount + "\n" : "") +
      "#define WAVE_WORKBENCH_VCS_PROBE_TARGETS { " +
      sites
        .map(({ nbaTag, targetRange, targetIndex, targetIndexedPart, packedTarget, indexedTags }) => {
          const tag = nbaTag ? JSON.stringify(nbaTag) : "0";
          const delta = targetIndexedPart
            ? (targetIndexedPart.width - 1) *
              (targetIndexedPart.ascendingIndices ? 1 : -1)
            : 0;
          return (
            "{ " +
            [
              tag,
              packedTarget ? 3 : targetIndex ? 2 : targetRange ? 1 : 0,
              ...(packedTarget
                ? [(packedTarget.part?.width ?? 1) * packedWidth(packedTarget.dimensions, packedTarget.selectors.length) - 1, packedWidth(packedTarget.dimensions)]
                : targetRange ?? [delta, 0]),
              indexedTags ? 1 : 0,
            ].join(", ") +
            " }"
          );
        })
        .join(", ") +
      " }\n" +
      (hasBlockingParts ? "#define WAVE_WORKBENCH_VCS_BLOCKING_PARTS 1\n" : "")
    : "";
  const probeOwners = hasModports
    ? "#define WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS 1\n#define WAVE_WORKBENCH_VCS_PROBE_OWNERS { " +
      sites
        .map(({ owner }) => (owner ? JSON.stringify(owner) : "0"))
        .join(", ") +
      " }\n#define WAVE_WORKBENCH_VCS_MODPORT_WIDTHS { " +
      sites.map(({ modportWidth }) => modportWidth ?? 0).join(", ") +
      " }\n"
    : "";
  await Promise.all([
    ...Array.from(files.values(), (file) =>
      writeFile(path.join(output, file.name), file.contents),
    ),
    writeFile(path.join(output, "execution-probes.json"), probeMap),
    ...(liveScale ? [writeFile(path.join(output, "execution-source.jsonl"), JSON.stringify({
      format: "wave-workbench-execution",
      schemaVersion: 1,
      buildId: digest(probeMap),
      waveformSha256: "0".repeat(64),
      scale: liveScale,
      statements,
    }) + "\n")] : []),
    !xcelium && writeFile(path.join(output, "wave_workbench_probe.sv"), probePackage),
    writeFile(
      path.join(output, "wave_workbench_probes.h"),
      '#define WAVE_WORKBENCH_PROBES_SHA256 "' +
        digest(probeMap) +
        '"\n' +
        vcsMetadata +
        probeOwners +
        (liveScale ? "#define WAVE_WORKBENCH_VERILATOR_LIVE_STATEMENTS 1\n" : "") +
        sites
          .map(
            (site) =>
              "{ " +
              [
                site.site,
                site.instance,
                site.signal,
                site.statementId,
                site.processId,
                site.kind,
              ]
                .map((field) => JSON.stringify(field))
                .join(", ") +
              " },",
          )
          .join("\n") +
        "\n",
    ),
  ]);
}

function probeImports(sites, liveScale, taggedNba, hasBlockingParts, fileReads) {
  return [
    '  import "DPI-C" context function void wave_workbench_write(input string site, input string value, input bit committed);',
    ...(liveScale ? [
      '  import "DPI-C" context function void wave_workbench_statement_entry_scoped(input string site, input string scope_name, input string file, input int line, input int column);',
      '  import "DPI-C" context function void wave_workbench_statement_entry_locals(input string site, input string scope_name, input string file, input int line, input int column, input string routine_name, input string values);',
      '  import "DPI-C" context function void wave_workbench_write_scoped(input string site, input string scope_name, input string value, input bit committed);',
      '  import "DPI-C" context function void wave_workbench_process_scoped(input string site, input string scope_name);',
      '  import "DPI-C" context function void wave_workbench_branch_scoped(input string site, input string scope_name);',
      '  import "DPI-C" function void wave_workbench_call_enter(input string caller, input string callee, input string file, input int line, input int column);',
      '  import "DPI-C" function void wave_workbench_call_leave(input string callee);',
      '  import "DPI-C" function void wave_workbench_call_enter_scoped(input string site, input string scope_name, input string caller, input string callee, input string file, input int line, input int column);',
      '  import "DPI-C" function void wave_workbench_call_leave_scoped(input string site, input string scope_name, input string callee);',
    ] : []),
    ...(taggedNba
      ? [
          '  import "DPI-C" context function longint unsigned wave_workbench_nba_evaluate(input string site, input string value);',
          '  import "DPI-C" context function longint unsigned wave_workbench_nba_evaluate_index(input string site, input string value, input string index_value);',
          ...(sites.some(
            ({ kind, targetIndex, sampleOperands, sampleGuards, packedTarget }) =>
              kind === "nonblocking" && (packedTarget || (targetIndex && (sampleOperands || sampleGuards))),
          )
            ? [
                '  import "DPI-C" context function longint unsigned wave_workbench_nba_evaluate_index_sampled(input string site, input string value, input string index_value, input string operands, input string guards);',
              ]
            : []),
          ...(sites.some(
            ({ kind, targetIndex }) => kind === "blocking" && targetIndex,
          )
            ? [
                '  import "DPI-C" context function void wave_workbench_blocking_write_index(input string site, input string value, input string index_value, input int low_index, input int high_index, input bit committed, input string operands);',
              ]
            : []),
          ...(hasBlockingParts
            ? [
                '  import "DPI-C" context function void wave_workbench_blocking_write_part(input string site, input string value, input string index_value, input int left, input int right, input bit committed, input string storage, input string operands, input string guards);',
              ]
            : []),
          ...(sites.some(
            ({ kind, targetIndex, guardEntries }) =>
              kind === "blocking" && targetIndex && guardEntries,
          )
            ? [
                '  import "DPI-C" context function void wave_workbench_blocking_evaluate_index_guarded(input string site, input string value, input string index_value, input int low_index, input int high_index, input string operands, input string guards);',
              ]
            : []),
          ...(sites.some(
            ({ sampleOperands, sampleGuards }) =>
              sampleOperands || sampleGuards,
          )
            ? [
                '  import "DPI-C" context function longint unsigned wave_workbench_nba_evaluate_sampled(input string site, input string value, input string operands);',
              ]
            : []),
          ...(sites.some(
            ({ kind, targetIndex, sampleOperands, sampleGuards }) =>
              kind === "blocking" &&
              !targetIndex &&
              (sampleOperands || sampleGuards),
          )
            ? [
                '  import "DPI-C" context function void wave_workbench_blocking_evaluate_sampled(input string site, input string value, input string operands);',
              ]
            : []),
          ...(sites.some(({ guardEntries }) => guardEntries)
            ? [
                '  import "DPI-C" context function longint unsigned wave_workbench_nba_evaluate_guarded(input string site, input string value, input string operands, input string guards);',
                '  import "DPI-C" context function longint unsigned wave_workbench_guard_tick();',
                '  import "DPI-C" context function longint unsigned wave_workbench_guard_next_ordinal();',
              ]
            : []),
          ...(sites.some(
            ({ kind, guardEntries }) => kind === "blocking" && guardEntries,
          )
            ? [
                '  import "DPI-C" context function void wave_workbench_blocking_evaluate_guarded(input string site, input string value, input string operands, input string guards);',
              ]
            : []),
        ]
      : []),
    '  import "DPI-C" context function void wave_workbench_begin_evaluation(input string site);',
    ...(fileReads.size
      ? [
          '  import "DPI-C" context function void wave_workbench_file_read(input string site, input int offset, input int value);',
        ]
      : []),
    '  import "DPI-C" context function void wave_workbench_process(input string site);',
    '  import "DPI-C" context function void wave_workbench_branch(input string site);',
  ];
}

// A package-level DPI import gives Xcelium the package scope. Import in the
// writing module so svGetScope() identifies the actual elaborated instance.
function localizeProbeImports(edits, lexical, filename, imports) {
  const modules = new Set();
  for (const edit of edits) {
    if (!edit.replacement.includes("wave_workbench_probe::")) continue;
    const calls = codeOnly(edit.replacement).matchAll(
      /\bwave_workbench_probe::(?=wave_workbench_\w+\()/g,
    );
    let end = 0;
    let text = "";
    for (const call of calls) {
      text += edit.replacement.slice(end, call.index);
      end = call.index + call[0].length;
    }
    if (!end) continue;
    edit.replacement = text + edit.replacement.slice(end);
    modules.add(moduleHeaderEnd(lexical, edit.start, filename));
  }
  for (const start of modules)
    edits.push({ start, end: start, replacement: imports.join(" ") });
}

function taggedNbaWrite(target, value, tag, ordinal, xcelium) {
  // The tag callback samples the target. Xcelium updates the right-hand
  // concatenation member first, VCS updates the left-hand member first.
  return xcelium
    ? `{ ${tag}, ${target} } <= { ${ordinal}, ${value} };`
    : `{ ${target}, ${tag} } <= { ${value}, ${ordinal} };`;
}

// All selected components share one RHS evaluation and one physical assignment.
// A trace may select just one member of a larger concatenation.
function packedConcatenationEdit(start, writes, text, lexical, lineStarts, nbaTags, xcelium) {
  writes.sort((a, b) => a.concatenation.component - b.concatenation.component);
  const first = writes[0];
  const { width } = first.concatenation;
  const nba = first.kind === "nonblocking";
  const operator = nba ? "<=" : "=";
  const op = offset(lineStarts, first.operator);
  const end = lexical.indexOf(";", op + operator.length);
  const members = fixedPackedWriteMembers(text.slice(start, op));
  const expression = vscOperandExpression(text.slice(op + operator.length, end));
  if (!members || !expression || end < 0 || !lexical.startsWith(operator, op))
    throw Error("Source does not match a fixed packed concatenation write.");
  const lhs = lexical.slice(start, op).replace(/\s+/g, "");
  const sample = "wave_probe_" + first.site.slice(0, 16);
  if (lexical.includes(sample)) throw Error("Concatenation probe variable already exists.");
  const rhs = expression.code.trim().replace(/\s+/g, " ");
  const declarations = [`automatic logic [${width - 1}:0] ${sample} = ${rhs};`];
  const before = [];
  const after = [];
  const tags = [];
  const tokens = [];
  let previousComponent = -1;
  let remaining = width;
  // A partial map can omit intervening destinations. Explicit ranges still
  // have known widths, and every unselected whole signal consumes at least one bit.
  function checkGap(component, gap) {
    const skipped = members.slice(previousComponent + 1, component);
    const minimum = skipped.reduce((total, { range }) =>
      total + (range ? Math.abs(range[0] - range[1]) + 1 : 1), 0);
    if (gap < minimum || (gap > minimum && skipped.every(member => member.range)))
      throw Error("Invalid packed concatenation RHS offsets.");
  }
  for (const write of writes) {
    const { component, rhsRange } = write.concatenation;
    const member = members[component];
    const range = write.targetRange;
    if (first.kind !== write.kind || offset(lineStarts, write.operator) !== op ||
        width !== write.concatenation.width || component <= previousComponent ||
        !member || member.name !== write.signal || member.range?.[0] !== range?.[0] ||
        member.range?.[1] !== range?.[1])
      throw Error("Conflicting packed concatenation probe mappings.");
    checkGap(component, remaining - rhsRange[0] - 1);
    previousComponent = component;
    remaining = rhsRange[1];
    const target = write.signal + (range ? `[${range.join(":")}]` : "");
    const part = sample + "_part_" + component;
    declarations.push(`automatic type(${target}) ${part} = ${sample}[${rhsRange.join(":")}];`);
    const operands = write.sampleOperands;
    if (operands && (operands.length !== expression.names.length ||
        !operands.every(name => expression.names.includes(name))))
      throw Error("Concatenation operands do not match the sampled RHS.");
    const values = operands
      ? `, $sformatf("${operands.map(name => name + "=%b").join(",")}", ${operands.join(", ")})`
      : "";
    const args = `${JSON.stringify(write.site)}, $sformatf("%b", ${part})`;
    const probe = "wave_workbench_probe::wave_workbench_";
    if (nba) {
      const token = part + "_ordinal";
      const evaluate = probe + "nba_evaluate" + (operands ? "_sampled" : "");
      declarations.push(`automatic longint unsigned ${token} = ${evaluate}(${args}${values});`);
      tokens.push(token);
      tags.push(nbaTags.get(write.site));
    } else {
      before.push(operands
        ? `${probe}blocking_evaluate_sampled(${args}${values});`
        : `${probe}write(${args}, 0);`);
      after.push(range
        ? `${probe}blocking_write_part(${args}, "${range[1]}", $left(${write.signal}), $right(${write.signal}), 1, $sformatf("%b", ${write.signal}), "", "");`
        : `${probe}write(${JSON.stringify(write.site)}, $sformatf("%b", ${target}), 1);`);
    }
  }
  checkGap(members.length, remaining);
  // Mirror the simulator's member update order for the post-write readbacks.
  // Correlation still checks the observed bus transitions against the probes.
  if (xcelium) after.reverse();
  const original = `${lhs} ${operator} ${sample};`;
  const tagged = nba && taggedNbaWrite(lhs, sample, tags.join(", "), tokens.join(", "), xcelium);
  const assignment = nba ? `if (|{${tokens.join(", ")}}) ${tagged} else ${original}` : original;
  return {
    start, end: end + 1,
    replacement: ["begin", ...declarations, ...before, assignment, ...after, "end"].join(" ") +
      "\n".repeat(text.slice(start, end).match(/\n/g)?.length ?? 0),
  };
}

function moduleHeaderEnd(lexical, start, filename) {
  let moduleStart;
  let inModule = false;
  for (const match of lexical.matchAll(
    /\b(?:module|macromodule|endmodule)\b/g,
  )) {
    if (match.index > start) {
      inModule = match[0] === "endmodule" && moduleStart !== undefined;
      break;
    }
    moduleStart = match[0] === "endmodule" ? undefined : match.index;
  }
  if (!inModule) throw Error("Select a VCS NBA inside a module in " + filename);
  let nesting = 0;
  for (let index = moduleStart; index < start; index++) {
    const character = lexical[index];
    if (character === ";" && nesting === 0) {
      let position = index + 1;
      // Timing declarations must precede other module items.
      for (
        let timing = /^\s*time(?:unit|precision)\b[^;]*;/.exec(
          lexical.slice(position, start),
        );
        timing;
        timing = /^\s*time(?:unit|precision)\b[^;]*;/.exec(
          lexical.slice(position, start),
        )
      ) {
        position += timing[0].length;
      }
      return position;
    }
    if (character === "(") nesting++;
    if (character === ")") nesting--;
  }
  throw Error("Cannot find the VCS module header end in " + filename);
}

function groupVcsNbaTags(writes) {
  const { signal, word } = writes[0];
  const encode = (index) =>
    Number(index) < 0 ? "m" + Math.abs(Number(index)) : String(index);
  const prefix =
    "wave_workbench_nba_tag_" +
    signal.length +
    "_" +
    signal +
    (word === undefined ? "" : "_word_" + encode(word));
  const groups = new Map();
  // VCS can commit distinct dynamic writes independently even when their
  // runtime targets coincide. Fixed lvalues can coalesce within a process.
  for (const write of writes) {
    let tag = prefix;
    const dynamic = write.targetIndex !== undefined ||
      write.packedTarget?.selectors.some(packedExecutionIndexOperand);
    if (dynamic || write.concatenation) {
      tag += "_statement_" + write.site.slice(0, 16);
    } else if (write.targetRange) {
      const low = Math.min(...write.targetRange);
      const high = Math.max(...write.targetRange);
      tag += "_" + encode(low) + "_" + encode(high);
    }
    if (!dynamic && write.macroRewrite?.site) {
      // A sibling process can commit this same selection in the same time slot.
      const site = [write.source.line, write.source.column, write.macroRewrite.site.process];
      tag += "_process_" + digest(JSON.stringify(site)).slice(0, 16);
    }
    const group = groups.get(tag) ?? [];
    group.push(write);
    groups.set(tag, group);
  }
  return groups;
}

function vcsGuardDeclarations(captures, readers) {
  return [...(captures ?? [])].flatMap(([name, local]) => {
    const reader = readers?.get(local);
    const value = reader ? reader.expression : name;
    const type = reader ? "string" : `type(${name})`;
    return [
      `automatic ${type} ${local} = ${value};`,
      `automatic longint unsigned ${local}_tick = wave_workbench_probe::wave_workbench_guard_tick();`,
      `automatic longint unsigned ${local}_ordinal = wave_workbench_probe::wave_workbench_guard_next_ordinal();`,
    ];
  });
}

function vcsGuardCaptures(
  entries,
  source,
  lexical,
  lineStarts,
  assignment,
  guardLocals,
  guardWraps,
  guardReaders,
  caseSnapshots,
  filename,
) {
  const bareCaptures = new Map();
  const entryValues = [];
  let standaloneWait;
  for (const entry of entries ?? []) {
    const first = offset(lineStarts, entry.first);
    const last = offset(lineStarts, entry.last);
    const takenWhenTrue = entry.takenWhenTrue !== false;
    const arm = entry.caseBody;
    const selectorNames = arm && vcsCaseSelectorOperands(source.slice(first, last));
    const waitOperands =
      entry.wait && vcsWaitOperands(source.slice(first, last));
    if (
      entry.wait &&
      (!waitOperands ||
        waitOperands.names.length !== entry.names.length ||
        waitOperands.names.some((name, index) => name !== entry.names[index]))
    )
      throw Error("VCS wait operands differ from its source map.");
    const standalone =
      entry.wait === "standalone" &&
      vcsStandaloneWait(lexical, first, last, assignment);
    const branch =
      entry.wait === "standalone"
        ? undefined
        : entry.wait
          ? vcsWaitEntry(lexical, first, last, assignment)
          : arm
            ? selectorNames?.every((name, index) => name === entry.names[index]) &&
              vcsCaseEntry(
                lexical,
                first,
                last,
                offset(lineStarts, arm.first),
                offset(lineStarts, arm.last),
                assignment,
                source,
                arm.wrapBlock,
                arm.moduleRead || !!arm.localCaptureScope,
              )
            : vcsGuardEntry(lexical, first, last, assignment, takenWhenTrue);
    if (!branch && !standalone)
      throw Error("VCS guard entry differs from its source map.");
    if (branch?.wrapEnd !== undefined) {
      const previousEnd = guardWraps.get(branch.at);
      if (previousEnd !== undefined && previousEnd !== branch.wrapEnd)
        throw Error("Conflicting VCS case arm ranges.");
      guardWraps.set(branch.at, branch.wrapEnd);
    }
    const captures = new Map(
      entry.names.map((name, index) => [
        name,
        "wave_guard_" +
          first +
          (entry.wait
            ? "_wait_"
            : arm
              ? arm.moduleRead || arm.localCaptureScope ? "_case_" + branch.at + "_" : "_case_"
              : takenWhenTrue
                ? "_"
                : "_else_") +
          index,
      ]),
    );
    if (arm?.moduleRead) {
      const terminator = /\b(module|macromodule|endmodule)\b/g;
      terminator.lastIndex = assignment;
      const next = terminator.exec(lexical);
      if (next?.[0] !== "endmodule")
        throw Error("Cannot find the VCS case operand's module in " + filename);
      for (const [operand, local] of captures) {
        const name = local + "_read";
        if (lexical.includes(name))
          throw Error("Case operand reader already exists in " + filename);
        guardReaders.set(local, { moduleEnd: next.index, name, operand, expression: name + "()" });
      }
    }
    if (arm?.localCaptureScope) {
      const predicates = (arm.localCaptureIfs ?? []).map(guard => {
        const from = offset(lineStarts, guard.first);
        const to = offset(lineStarts, guard.last);
        const operands = vcsWaitOperands(source.slice(from, to));
        if (!operands || operands.names.length !== guard.names.length ||
            operands.names.some((name, index) => name !== guard.names[index]))
          throw Error("VCS case predicate operands differ from its source map.");
        return { from, to, guard };
      });
      const site = vcsCaseCaptureSite(lexical, first,
        offset(lineStarts, arm.localCaptureScope.first),
        offset(lineStarts, arm.localCaptureScope.last), assignment, predicates);
      if (!site) throw Error("VCS case snapshot differs from its enclosing scope.");
      const snapshot = caseSnapshots.get(first) ?? { ...site, operands: new Map() };
      if (snapshot.declarations !== site.declarations || snapshot.statement !== site.statement)
        throw Error("Conflicting VCS case snapshot scope.");
      const snapshotOperand = operand => {
        const name = `wave_case_${first}_${operand}`;
        if (lexical.includes(name))
          throw Error("Case snapshot variable already exists in " + filename);
        snapshot.operands.set(operand, name);
        return name;
      };
      for (const [operand, local] of captures)
        guardReaders.set(local, { expression: snapshotOperand(operand) });
      // The original named arm supplies the entry coordinates for these samples.
      for (const { from, guard } of predicates) {
        const prefix = "g" + guard.first.line + "_" + guard.first.column +
          (guard.takenWhenTrue === false ? "f_" : "_");
        for (const [index, operand] of guard.names.entries()) {
          const key = prefix + operand;
          const local = `wave_guard_${first}_case_${branch.at}_if_${from}_${index}`;
          if (key.length > 64) throw Error("Guard entry capture name is too long.");
          captures.set(local, local);
          guardReaders.set(local, { expression: snapshotOperand(operand), sampleKey: key });
        }
      }
      caseSnapshots.set(first, snapshot);
    }
    if (standalone) {
      if (
        standaloneWait ||
        [...captures.values()].some((local) => lexical.includes(local))
      )
        throw Error("Conflicting standalone wait operands.");
      standaloneWait = { ...standalone, captures: [...captures] };
    }
    const previous = standalone
      ? undefined
      : branch.bare
        ? bareCaptures
        : guardLocals.get(branch.at);
    if (
      previous?.size &&
      JSON.stringify([...previous]) !== JSON.stringify([...captures])
    )
      throw Error("Conflicting VCS guard entry operands.");
    if (!standalone && !previous?.size) {
      if ([...captures.values()].some((local) => lexical.includes(local)))
        throw Error("Guard capture variable already exists in " + filename);
      if (branch.bare) {
        for (const [name, local] of captures) bareCaptures.set(name, local);
      } else guardLocals.set(branch.at, captures);
    }
    for (const [name, local] of captures) {
      const key = guardReaders.get(local)?.sampleKey ?? (
        (entry.wait ? (waitOperands.compound ? "p" : "w") : arm ? "c" : "g") +
        entry.first.line +
        "_" +
        entry.first.column +
        (arm ? (arm.defaultBranch ? "d_" : "_") : takenWhenTrue ? "_" : "f_") +
        name
      );
      if (key.length > 64) throw Error("Guard entry capture name is too long.");
      entryValues.push([key, local, arm?.moduleRead || arm?.localCaptureScope ? "%s" : "%b"]);
    }
  }
  return { bareCaptures, entryValues, standaloneWait };
}

function wrapStandaloneWait(text, edit, wait) {
  if (!wait) return edit;
  const declarations = wait.captures.map(
    ([name, local]) =>
      `automatic type(${name}) ${local}; automatic longint unsigned ${local}_tick, ${local}_ordinal;`,
  );
  const samples = wait.captures.map(
    ([name, local]) =>
      `${local} = ${name}; ${local}_tick = wave_workbench_probe::wave_workbench_guard_tick(); ${local}_ordinal = wave_workbench_probe::wave_workbench_guard_next_ordinal();`,
  );
  return {
    start: wait.start,
    end: edit.end,
    replacement: `begin ${declarations.join(" ")} ${text.slice(wait.start, wait.semicolon)} begin ${samples.join(" ")} end${text.slice(wait.semicolon + 1, edit.start)}${edit.replacement} end`,
  };
}

function vcsGuardArguments(entryValues) {
  return entryValues.length
    ? ", $sformatf(" +
        JSON.stringify(
          entryValues.map(([key, , format]) => key + "=" + format + "@%0d#%0d").join(","),
        ) +
        ", " +
        entryValues
          .flatMap(([, local]) => [local, local + "_tick", local + "_ordinal"])
          .join(", ") +
        ")"
    : "";
}

function vcsArrayNbaEdit({
  start,
  end,
  signal,
  arraySelector,
  suffix,
  rhs,
  precedingLines,
  variants,
  guardLocals,
}, xcelium) {
  const local = "wave_probe_" + variants[0].site.slice(0, 16);
  const index = local + "_word";
  const value = local + "_value";
  const ordinal = local + "_ordinal";
  const target = signal + "[" + index + "]" + suffix;
  const write = target + " <= " + value + ";";
  const replacement = [
    "begin",
    ...vcsGuardDeclarations(guardLocals),
    "automatic type(" +
      arraySelector +
      ") " +
      index +
      " = " +
      arraySelector +
      ";",
    "automatic type(" + target + ") " + value + " = " + rhs + ";",
    'case ($sformatf("%0d", ' + index + "))",
    ...variants.map(({ word, site, tag, sampleGuards, entryValues }) => {
      const evaluate = entryValues.length
        ? "wave_workbench_nba_evaluate_guarded"
        : sampleGuards
          ? "wave_workbench_nba_evaluate_sampled"
          : "wave_workbench_nba_evaluate";
      const operands = sampleGuards
        ? ", $sformatf(" +
          JSON.stringify(sampleGuards.map((name) => name + "=%b").join(",")) +
          ", " +
          sampleGuards.join(", ") +
          ")"
        : "";
      return (
        JSON.stringify(word) +
        ": begin automatic longint unsigned " +
        ordinal +
        " = wave_workbench_probe::" +
        evaluate +
        "(" +
        JSON.stringify(site) +
        ', $sformatf("%b", ' +
        value +
        ")" +
        operands +
        vcsGuardArguments(entryValues) +
        "); if (" +
        ordinal +
        " != 0) " +
        taggedNbaWrite(target, value, tag, ordinal, xcelium) +
        " else " +
        write +
        " end"
      );
    }),
    "default: " + write,
    "endcase end",
  ].join(" ");
  return { start, end, replacement: replacement + "\n".repeat(precedingLines) };
}

async function generateVcsPli(configFile, output) {
  const config = JSON.parse(await readFile(configFile, "utf8"));
  if (
    !Array.isArray(config.calls) ||
    !config.calls.length ||
    config.calls.length > 128
  )
    throw Error("Supply an array of VCS PLI call sites.");
  const base = path.dirname(path.resolve(configFile));
  async function source(location) {
    const file = path.resolve(base, location.file);
    const bytes = await readFile(file);
    const lines = bytes.toString("utf8").split(/\r?\n/);
    const { line, column } = location;
    if (
      !Number.isInteger(line) ||
      line < 1 ||
      line > lines.length ||
      !Number.isInteger(column) ||
      column < 1 ||
      column > lines[line - 1].length
    )
      throw Error("Invalid PLI source location in " + file);
    return {
      file,
      line,
      column,
      sha256: digest(bytes),
      text: lines[line - 1].slice(column - 1),
    };
  }
  const statements = Object.create(null);
  for (const [id, location] of Object.entries(config.steps ?? {})) {
    if (!/^[\w.-]{1,128}$/.test(id)) throw Error("Invalid PLI step ID.");
    const { text, ...position } = await source(location);
    statements[id] = position;
  }
  const sites = [];
  const seen = new Set();
  for (const {
    site,
    instance,
    signal,
    call,
    location,
    compiledFile,
    compiledLine,
  } of config.calls) {
    if (
      !/^[\w.-]{1,128}$/.test(site) ||
      !instancePath.test(instance ?? "") ||
      !identifier.test(signal ?? "") ||
      !/^\$[A-Za-z_][\w$]*$/.test(call ?? "")
    )
      throw Error("Invalid VCS PLI call or target.");
    const { text, ...position } = await source(location);
    if (text.match(/^\$[A-Za-z_][\w$]*/)?.[0] !== call)
      throw Error("Point the PLI probe at the original RTL call.");
    const file = compiledFile ?? position.file;
    const line = compiledLine ?? position.line;
    const key = JSON.stringify([site, instance, file, line]);
    if (
      typeof file !== "string" ||
      !file ||
      /[\x00-\x1f]/.test(file) ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      line > 2147483647 ||
      seen.has(key)
    )
      throw Error("Invalid or ambiguous compiled PLI call location.");
    seen.add(key);
    const statementId = digest(JSON.stringify([instance, signal, position]));
    const processId = digest(JSON.stringify([instance, position, call]));
    if (Object.hasOwn(statements, statementId))
      throw Error("Duplicate PLI statement ID.");
    statements[statementId] = position;
    sites.push({
      site,
      instance,
      signal,
      statementId,
      processId,
      kind: "subroutineCall",
      file,
      line,
    });
  }
  const probeMap = JSON.stringify({ statements, sites }, null, 2) + "\n";
  const cLiteral = (value) => JSON.stringify(value);
  const header = [
    "#define WAVE_WORKBENCH_PROBES_SHA256 " + cLiteral(digest(probeMap)),
    "#define WAVE_WORKBENCH_VCS_PLI_SITES { " +
      sites
        .map(({ file, line }) => "{ " + cLiteral(file) + ", " + line + " }")
        .join(", ") +
      " }",
    ...sites.map(
      ({ site, instance, signal, statementId, processId, kind }) =>
        "{ " +
        [site, instance, signal, statementId, processId, kind]
          .map(cLiteral)
          .join(", ") +
        " },",
    ),
    "",
  ].join("\n");
  await mkdir(output);
  await Promise.all([
    writeFile(path.join(output, "execution-probes.json"), probeMap),
    writeFile(path.join(output, "wave_workbench_probes.h"), header),
  ]);
}

function validateCoverage(coverage, sites) {
  if (
    !Array.isArray(coverage) ||
    coverage.length === 0 ||
    !Array.isArray(sites)
  )
    throw Error("Supply an array of execution coverage entries.");
  const targets = new Map();
  for (const site of sites) {
    if (!["blocking", "nonblocking", "subroutineCall"].includes(site.kind))
      continue;
    const target = site.instance + "\0" + site.signal;
    const writers = targets.get(target) ?? new Set();
    writers.add(site.processId);
    targets.set(target, writers);
  }
  const seen = new Set();
  for (const entry of coverage) {
    if (
      typeof entry?.start !== "string" ||
      !/^\d{1,20}$/.test(entry.start) ||
      typeof entry.instance !== "string" ||
      typeof entry.signal !== "string" ||
      !Array.isArray(entry.writers)
    )
      throw Error("Invalid execution coverage entry.");
    const target = entry.instance + "\0" + entry.signal;
    const writers = targets.get(target);
    if (
      !writers ||
      seen.has(target) ||
      entry.writers.length !== writers.size ||
      new Set(entry.writers).size !== writers.size ||
      !entry.writers.every((writer) => writers.has(writer))
    )
      throw Error(
        "Coverage must list the generated write processes for " +
          entry.instance +
          "." +
          entry.signal,
      );
    seen.add(target);
  }
}

async function seal(probesFile, waveform, scale, raw, output, coverageFile) {
  const probes = await readFile(probesFile);
  const { statements, sites } = JSON.parse(probes);
  const coverage =
    coverageFile && JSON.parse(await readFile(coverageFile, "utf8"));
  if (coverageFile) validateCoverage(coverage, sites);
  async function* events() {
    // Verilator writes a diagnostic to the harness stdout on $finish.
    // Preserve the original event sequence, including any gaps for replay.
    const capture = createReadStream(raw);
    const lines = createInterface({ input: capture, crlfDelay: Infinity });
    try {
      let buffer = "";
      for await (const line of lines) {
        if (!line.trim() || /^- .+:\d+: Verilog \$finish\s*$/.test(line)) continue;
        const event = JSON.parse(line);
        if (event?.type !== "end" && !isExecutionEvent(event))
          throw Error("Invalid Verilator execution event.");
        buffer += line + "\n";
        if (buffer.length >= 65536) {
          yield buffer;
          buffer = "";
        }
      }
      if (buffer) yield buffer;
    } finally {
      lines.close();
      capture.destroy();
    }
  }
  await sealRecording(waveform, scale, events(), output, probes, {
    statements,
    ...(coverage ? { coverage } : {}),
  });
}

async function sealVpi(
  waveform,
  raw,
  output,
  probesFile,
  coverageFile,
  taskTransferFile,
  referenceWave,
) {
  const probes = probesFile && (await readFile(probesFile));
  const { statements = {}, sites } = probes ? JSON.parse(probes) : {};
  const writerCoverage =
    coverageFile && JSON.parse(await readFile(coverageFile, "utf8"));
  if (coverageFile) validateCoverage(writerCoverage, sites);
  const taskTransferBytes =
    taskTransferFile && (await readFile(taskTransferFile));
  const taskTransferProbes = taskTransferBytes && JSON.parse(taskTransferBytes);
  if (
    taskTransferBytes &&
    (!isTaskTransferProbes(taskTransferProbes) ||
      ![
        taskTransferProbes.input,
        taskTransferProbes.inputIndex,
        taskTransferProbes.write,
        taskTransferProbes.writeIndex,
        ...taskTransferProbes.fileReads,
      ].every((id) => Object.hasOwn(statements, id)))
  )
    throw Error("Task transfer probes require a matching execution probe map.");
  const capture = createReadStream(raw);
  const lines = createInterface({ input: capture, crlfDelay: Infinity });
  try {
    const iterator = lines[Symbol.asyncIterator]();
    const first = await iterator.next();
    const header = first.done ? undefined : JSON.parse(first.value);
    const precision = header?.timePrecision;
    if (
      header?.type !== "vpi-capture" ||
      !Number.isInteger(precision) ||
      precision < -15 ||
      precision > 0
    )
      throw Error(
        "The VPI recording must declare a supported simulation time precision.",
      );
    const coverage = header.observationCoverage;
    if (coverage !== undefined && !isObservationCoverage(coverage))
      throw Error("The VPI recording declares invalid observation coverage.");
    const statementScopes = header.statementScopes;
    if (statementScopes !== undefined && (probes || !isStatementScopes(statementScopes)))
      throw Error("The VPI recording declares invalid native statement scopes.");
    if ((header.dpiExecutionEvents === true) !== Boolean(probes))
      throw Error("Supply the matching probe map for a VCS DPI recording.");
    if (probes && header.probeMapSha256 !== digest(probes))
      throw Error("The VCS capture and probe map SHA-256 differ.");
    if (referenceWave) {
      const targets = new Set(
        (sites ?? coverage?.signals ?? [])
          .filter(({ signal }) => signal)
          .map(({ instance, signal }) => instance + "." + signal),
      );
      if (!targets.size) throw Error("Reference validation needs recorded signal names.");
      // Older driver captures carry one mask character per registered bit.
      const widths = new Map(coverage?.signals.map(({ instance, signal, width, driverChangeMask }) =>
        [instance + "." + signal, width ?? driverChangeMask?.length]));
      await checkReferenceHistory(referenceWave, waveform, targets, widths);
    }
    const unit = Math.ceil(-precision / 3);
    const scale =
      10 ** (precision + 3 * unit) + ["s", "ms", "us", "ns", "ps", "fs"][unit];
    const events = (async function* () {
      for (
        let next = await iterator.next();
        !next.done;
        next = await iterator.next()
      )
        yield next.value + "\n";
    })();
    const identity = Buffer.concat([
      Buffer.from(first.value),
      ...(probes ? [probes] : []),
      ...(taskTransferBytes ? [taskTransferBytes] : []),
    ]);
    await sealRecording(waveform, scale, events, output, identity, {
      statements,
      ...(writerCoverage ? { coverage: writerCoverage } : {}),
      ...(coverage ? { observationCoverage: coverage } : {}),
      ...(statementScopes ? { statementScopes } : {}),
      ...(taskTransferProbes ? { taskTransferProbes } : {}),
    });
  } finally {
    lines.close();
    capture.destroy();
  }
}

async function directReferenceSignals(backend, signals) {
  // A full VPI watch list can contain thousands of declarations. Resolve
  // ordinary paths in one catalog pass, then use the comparison resolver
  // for slices, aliases, aggregates and ambiguous or missing names.
  const direct = new Map();
  const names = [...signals].filter(name => name.length <= 4096 && !/[\\{}:\s]/.test(name));
  if (names.length < 2 || names.length > 20000) return direct;
  const { matches, truncated } = await backend.request("matchNames", { names, query: "" });
  if (truncated) return direct;
  for (const name of names) {
    const candidates = matches[name];
    if (candidates?.length !== 1) continue;
    const [signal] = candidates;
    if (normalName(signal.scope + "." + signal.name, ".") === name)
      direct.set(name, signal);
  }
  return direct;
}

async function referenceMembers({ backend, meta, direct }, signal, width) {
  try {
    const descriptor = direct.get(signal) ?? await findComparisonSignal(backend, signal);
    if (width !== undefined && descriptor.width !== width)
      throw Error("VPI and dumped signal widths differ: " + signal);
    return new Map([["", descriptor]]);
  } catch (error) {
    if (!width || comparisonSignalIssue(error) !== "missingSignal" ||
        (meta.backend !== "native-fsdb" && meta.backend !== "rust-independent-fsdb"))
      throw error;
    return findFsdbPackedMembers(backend, signal, width);
  }
}

async function checkReferenceHistory(reference, waveform, signals, widths) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const packaged = fileURLToPath(new URL(`../bin/wave-backend-independent${suffix}`, import.meta.url));
  const binary = process.env.WAVE_WORKBENCH_BACKEND_PATH ?? process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND ??
    (existsSync(packaged) ? packaged :
      fileURLToPath(new URL(`../native/target/release/wave-backend${suffix}`, import.meta.url)));
  // The packaged reader selects its independent FSDB path at startup,
  // including in a Verdi-enabled installation.
  const options = path.resolve(binary) === packaged
    ? { args: ["--independent"], useVerdiLibraries: false }
    : undefined;
  const backends = [new Backend(binary, options), new Backend(binary, options)];
  try {
    const sources = await Promise.all([reference, waveform].map(async (filename, index) => {
      const backend = backends[index];
      const meta = await backend.request("open", { path: path.resolve(filename) });
      if (!meta.supportsOrderedHistory || (meta.axis && meta.axis !== "time"))
        throw Error("Reference validation requires ordered waveform history: " + filename);
      const direct = await directReferenceSignals(backend, signals);
      return { backend, meta, direct, scale: femtosecondsPerTick(meta.scale) };
    }));
    const [base, probe] = sources;
    for (const edge of ["start", "end"]) {
      if (BigInt(base.meta[edge]) * base.scale !== BigInt(probe.meta[edge]) * probe.scale)
        throw Error("Reference and recorded waveform time ranges differ.");
    }
    const operation = new AbortController().signal;
    async function compareHistory(signal, descriptors, pages) {
      const histories = pages.map((source, index) =>
        readSignalEvents(source, descriptors[index], BigInt(source.meta.start),
          BigInt(source.meta.end), operation, true),
      );
      let hasSamples = false;
      while (true) {
        const [left, right] = await Promise.all(histories.map(history => history.next()));
        if (left.done && right.done) break;
        const leftTime = left.done ? undefined : left.value[0] * base.scale;
        const rightTime = right.done ? undefined : right.value[0] * probe.scale;
        const leftValue = left.done ? undefined : digitalValue(left.value[1], descriptors[0]);
        const rightValue = right.done ? undefined : digitalValue(right.value[1], descriptors[1]);
        if (leftTime !== rightTime || leftValue === undefined || leftValue !== rightValue)
          throw Error("Reference waveform differs for " + signal +
            " (reference " + (leftTime ?? "end") + ", probe " + (rightTime ?? "end") + " fs).");
        hasSamples = true;
      }
      if (!hasSamples) throw Error("Reference validation found no values for " + signal);
    }
    const pending = [];
    async function compareBatch() {
      const pages = await Promise.all(sources.map((source, index) =>
        prefetchEventPage(source, pending.map(pair => pair.descriptors[index]),
          BigInt(source.meta.start), BigInt(source.meta.end), operation, true),
      ));
      for (const { signal, descriptors } of pending)
        await compareHistory(signal, descriptors, pages);
      pending.length = 0;
    }
    for (const signal of signals) {
      const [left, right] = await Promise.all(
        sources.map(source => referenceMembers(source, signal, widths.get(signal))),
      );
      if (left.size !== right.size)
        throw Error("Reference and recorded signal member counts differ: " + signal);
      for (const [suffix, descriptor] of left) {
        const match = right.get(suffix);
        if (!match) throw Error("Missing recorded signal member: " + signal + suffix);
        if (descriptor.real || match.real || descriptor.width !== match.width)
          throw Error("Reference and recorded digital signal shapes differ: " + signal + suffix);
        pending.push({ signal: signal + suffix, descriptors: [descriptor, match] });
        if (pending.length === 64) await compareBatch();
      }
    }
    if (pending.length) await compareBatch();
  } finally {
    for (const backend of backends) backend.dispose();
  }
}

async function sealRecording(
  waveform,
  scale,
  events,
  output,
  identity,
  metadata,
) {
  const waveformHash = createHash("sha256");
  for await (const chunk of createReadStream(waveform))
    waveformHash.update(chunk);
  const waveformSha256 = waveformHash.digest("hex");
  const header = {
    format: "wave-workbench-execution",
    schemaVersion: 1,
    scale,
    buildId: digest(Buffer.concat([identity, Buffer.from(waveformSha256)])),
    waveformSha256,
    ...metadata,
  };
  const recording = await open(output, "wx");
  try {
    await pipeline(
      Readable.from(
        (async function* () {
          yield JSON.stringify(header) + "\n";
          yield* events;
        })(),
      ),
      recording.createWriteStream(),
    );
  } catch (error) {
    await recording.close();
    await rm(output, { force: true });
    throw error;
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === "seal-live-build" && (args.length === 3 ||
    (args.length === 5 && args[3] === "--execution-log"))) {
  const [executable, declarationFile, output, , executionLog] = args;
  const tree = verilatorTreeFile(declarationFile);
  if (!tree) throw Error("Supply the Verilator .tree.json or .tree.meta.json.");
  const design = await VerilatorDesign.open(tree, [], [path.dirname(path.resolve(tree))]);
  try {
    const executionLogSha256 = executionLog === undefined ? undefined : await waveformHash(executionLog);
    if (executionLog !== undefined) await readExecutionSourceMap(executionLog, executionLogSha256);
    const manifest = {
      schemaVersion: 1,
      kind: "verilator-live-build",
      executableSha256: await waveformHash(executable),
      verilatorArtifacts: design.verilatorArtifacts,
      executionLogSha256,
    };
    await writeFile(output, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  } finally {
    design.dispose();
  }
} else if (command === "generate" && [2, 3].includes(args.length))
  await generate(...args);
else if (command === "generate-verilator-live" && args.length === 3 && /^(?:1|10|100)(?:fs|ps|ns|us|ms|s)$/.test(args[2]))
  await generate(args[0], args[1], undefined, { liveScale: args[2] });
else if (["generate-vcs-nba", "generate-xcelium-nba"].includes(command) && [2, 3].includes(args.length))
  await generate(args[0], args[1], args[2], {
    nbaSimulator: command === "generate-xcelium-nba" ? "xcelium" : "vcs",
  });
else if (command === "generate-vcs-pli" && args.length === 2)
  await generateVcsPli(...args);
else if (command === "scheduler" && args.length === 3)
  await instrumentScheduler(...args);
else if (command === "seal" && [5, 6].includes(args.length))
  await seal(...args);
else if (command === "seal-vpi") {
  const optionStart = args.findIndex((argument) => argument.startsWith("--"));
  const positionals = optionStart < 0 ? args : args.slice(0, optionStart);
  const flags = optionStart < 0 ? [] : args.slice(optionStart);
  const options = new Map();
  for (let index = 0; index < flags.length; index += 2) {
    const [option, value] = flags.slice(index, index + 2);
    if (!["--task-transfers", "--reference-wave"].includes(option) ||
        !value || value.startsWith("--") || options.has(option))
      throw Error("Invalid seal-vpi option: " + option);
    options.set(option, value);
  }
  if (positionals.length < 3 || positionals.length > 5 ||
      (options.has("--task-transfers") && positionals.length < 4))
    throw Error("Use seal-vpi WAVEFORM RAW_JSONL NEW_OUTPUT_JSONL [PROBES_JSON [COVERAGE_JSON]].");
  const [waveform, raw, output, probes, coverage] = positionals;
  await sealVpi(waveform, raw, output, probes, coverage,
    options.get("--task-transfers"), options.get("--reference-wave"));
}
else
  throw Error(
    "Usage: verilator-execution.mjs generate MAPS_JSON NEW_OUTPUT_DIRECTORY [EXTERNAL_JSON], generate-verilator-live MAPS_JSON NEW_OUTPUT_DIRECTORY SCALE, generate-vcs-nba MAPS_JSON NEW_OUTPUT_DIRECTORY [EXTERNAL_JSON], generate-xcelium-nba MAPS_JSON NEW_OUTPUT_DIRECTORY [EXTERNAL_JSON], generate-vcs-pli CALLS_JSON NEW_OUTPUT_DIRECTORY, scheduler PROBES_JSON MODEL_DIRECTORY NEW_MODEL_DIRECTORY, seal-live-build EXECUTABLE TREE_JSON NEW_MANIFEST_JSON [--execution-log SOURCE_JSONL], seal PROBES_JSON WAVEFORM SCALE RAW_JSONL NEW_OUTPUT_JSONL [COVERAGE_JSON], or seal-vpi WAVEFORM RAW_JSONL NEW_OUTPUT_JSONL [PROBES_JSON [COVERAGE_JSON]] [--task-transfers TASK_PROBES_JSON] [--reference-wave WAVEFORM]",
  );
