// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import type { VideTraceProject } from "./rtl-trace";
import { compareSolverSamples, readSolverDistribution, sameSolverValue, solverHistogram, type readSolverRelations, type readTemporarySolverConstraints, type SolverPackedLayout, type SolverPackedMember, type SolverVariableLocation } from "./vcs-solver-distribution";
import type { VcsSolverObjectComparison } from "./vcs-ucli";
import { findIncludedSolverSource, findSolverExpressionSource, solverConstraintMacroRange } from "./vcs-solver-source";

type SolverRelations = ReturnType<typeof readSolverRelations> & {
  declaration?: SolverVariableLocation;
  packedMembers?: SolverPackedMember[];
};

type SolverRelationBranch = SolverRelations & {
  queryVariable: string;
  temporaryConstraints: ReturnType<typeof readTemporarySolverConstraints>;
  temporaryRelated: string[];
};
type OpenMacroProject = () => Promise<VideTraceProject | undefined>;

function macroProjectForPanel(panel: vscode.WebviewPanel, open: OpenMacroProject | undefined) {
  if (!open) return;
  let project: ReturnType<OpenMacroProject> | undefined;
  panel.onDidDispose(() => void project?.then(session => session?.dispose()));
  return () => project ??= open().catch(() => {
    project = undefined;
    return undefined;
  });
}

async function openVariableDeclaration(code: typeof vscode, location: SolverVariableLocation) {
  const document = await code.workspace.openTextDocument(code.Uri.file(location.file));
  const line = location.line - 1;
  if (line < 0 || line >= document.lineCount) throw Error("The VCS variable declaration is outside the source file.");
  await code.window.showTextDocument(document, {
    viewColumn: code.ViewColumn.Beside, selection: document.lineAt(line).range,
  });
}

async function openConstraintSource(
  code: typeof vscode, item: SolverRelations["blocks"][number], expression?: string, packedMembers?: SolverPackedMember[],
  openMacroProject?: OpenMacroProject,
) {
  if (!Number.isSafeInteger(item.line) || item.line < 1) return;
  const document = await code.workspace.openTextDocument(code.Uri.file(item.file));
  const line = Math.min(item.line - 1, document.lineCount - 1);
  const declaration = document.lineAt(line);
  const source = document.getText();
  const version = document.version;
  const bounds = [document.offsetAt(declaration.range.start), document.offsetAt(declaration.range.end)] as const;
  const macroRange = expression && solverConstraintMacroRange(source, item.name, ...bounds);
  if (expression && macroRange && "includes" in macroRange && !document.isDirty) {
    const project = await openMacroProject?.();
    const emitted = await project?.constraintTokens?.({
      textDocument: { uri: document.uri.toString() }, range: declaration.range, name: item.name,
    }).catch(() => undefined);
    const location = emitted && findIncludedSolverSource(emitted, expression, packedMembers);
    if (location && document.version === version && !document.isDirty) {
      const target = await code.workspace.openTextDocument(code.Uri.parse(location.uri));
      if (!target.isDirty && document.version === version && !document.isDirty) {
        const selection = target.validateRange(new code.Range(
          new code.Position(location.start.line, location.start.character),
          new code.Position(location.end.line, location.end.character),
        ));
        await code.window.showTextDocument(target, { viewColumn: code.ViewColumn.Beside, selection });
        return;
      }
    }
  }
  let expansions, inactive;
  if (macroRange && !document.isDirty) {
    const project = await openMacroProject?.();
    const request = {
      textDocument: { uri: document.uri.toString() },
      range: { start: document.positionAt(macroRange.start), end: document.positionAt(macroRange.end) },
    };
    [expansions, inactive] = await Promise.all([
      project?.macroExpansions?.(request).catch(() => undefined),
      macroRange.conditional ? project?.inactiveBranches?.(request).catch(() => undefined) : undefined,
    ]);
  }
  const offsets = (range: { start: { line: number; character: number }; end: { line: number; character: number } }) => ({
    start: document.offsetAt(new code.Position(range.start.line, range.start.character)),
    end: document.offsetAt(new code.Position(range.end.line, range.end.character)),
  });
  const match = expression && document.version === version && findSolverExpressionSource(
    source, item.name, ...bounds, expression, packedMembers,
    expansions?.map(({ range, text }) => ({ ...offsets(range), text })),
    inactive?.map(offsets),
  );
  const selection = match
    ? new code.Range(document.positionAt(match.start), document.positionAt(match.end))
    : new code.Range(line, 0, line, 0);
  await code.window.showTextDocument(document, {
    viewColumn: code.ViewColumn.Beside, selection,
  });
  if (expression && !match)
    void code.window.showInformationMessage("Opened the constraint block. This expression has no unique source match.");
}

export function showSolverObjectComparison(code: typeof vscode,
  { object, failed, fields, originalPartitions }: VcsSolverObjectComparison,
  getRelations: (variable: string) => PromiseLike<SolverRelationBranch>, openMacroProject?: OpenMacroProject) {
  const panel = code.window.createWebviewPanel(
    "waveWorkbench.solverComparison", "VCS Single Re-randomization", code.ViewColumn.Beside, { enableScripts: true },
  );
  const getMacroProject = macroProjectForPanel(panel, openMacroProject);
  const nonce = randomBytes(16).toString("hex");
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  function resultCell(mode: string, before: string | null | undefined, after: string | null | undefined, exactMatch?: boolean) {
    let result: string;
    if (failed) result = "No solution";
    else if (before === undefined || after === undefined) result = "Unavailable";
    else if (before === after) result = "Equal";
    else if (before === null) result = "Added";
    else if (after === null) result = "Removed";
    else {
      const equal = exactMatch ?? sameSolverValue(before, after);
      result = equal === true ? "Equal" : equal === false || mode === "previous" ? "Changed" : "Unavailable";
    }
    const changed = result === "Changed" || result === "Added" || result === "Removed";
    return `<td data-column="${mode}" data-changed="${changed}">${result}</td>`;
  }
  const rows = fields.map(({ name, original, before, after, originalEqual }, index) => {
    const variable = failed ? `<code>${escape(name)}</code>`
      : `<button data-field="${index}" type="button" title="Show variable relations"><code>${escape(name)}</code></button>`;
    return `<tr><th scope="row">${variable}</th>
      <td data-column="original"><code>${escape(original ?? "—")}</code></td>
      <td data-column="previous"><code>${escape(before ?? "—")}</code></td>
      <td data-column="rerun"><code>${escape(after ?? "—")}</code></td>
      ${resultCell("compare", original, after, originalEqual)}${resultCell("previous", before, after)}</tr>`;
  }).join("");
  const partitions = (originalPartitions ?? []).map(({ id, variables }) =>
    `<li>Partition ${escape(id)} · <code>${escape(variables.join(", "))}</code></li>`).join("");
  panel.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  body { padding: 1.4rem; }
  table { border-collapse: collapse; max-width: 68rem; width: 100%; }
  caption { font-weight: 600; margin-block: 0 1rem; overflow-wrap: anywhere; text-align: left; }
  th, td { border-bottom: 1px solid var(--vscode-widget-border, transparent); overflow-wrap: anywhere;
    padding: .4rem .55rem; text-align: left; }
  [data-changed="true"] { color: var(--vscode-charts-orange, currentColor); }
  [role="alert"] { color: var(--vscode-errorForeground); }
  button { background: transparent; border: 0; color: var(--vscode-textLink-foreground); cursor: pointer;
    font: inherit; padding: 0; text-align: left; }
  button:hover { text-decoration: underline; }
  #relations { margin-block-start: 1.5rem; }
  #relations details { margin-block: .45rem; padding-inline-start: .72rem; }
  #relations summary { cursor: pointer; }
  #relations code { overflow-wrap: anywhere; }
  .description { color: var(--vscode-descriptionForeground); }
  label { display: block; margin-bottom: 1rem; }
  select { font: inherit; margin-inline-start: .4rem; background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); }
  body[data-view="original"] :is([data-column]:not([data-column="original"]), .temporary-constraints, .rerun-partition-note),
  body[data-view="rerun"] [data-column]:not([data-column="rerun"]),
  body[data-view="compare"] [data-column="previous"],
  body[data-view="previous"] :is([data-column="original"], [data-column="compare"]),
  body:not([data-view="original"]) [data-relation-value="original"],
  body:not([data-view="rerun"]) [data-relation-value="rerun"],
  body:not([data-view="compare"]) [data-relation-value="compare"],
  body:not([data-view="previous"]) [data-relation-value="previous"] { display: none; }
</style></head><body data-view="compare">
${failed ? '<p role="alert">VCS reported a solver error. See Debug Console for details.</p>' : ""}
<label>View <select id="solver-view">
  <option value="compare">Compare with original</option>
  <option value="original">Original</option>
  <option value="rerun">Re-run</option>
  <option value="previous">Compare with previous</option>
</select></label>
<table>
  <caption>Live object values · <code>${escape(object)}</code></caption>
  <thead><tr><th scope="col">Variable</th><th data-column="original" scope="col">Original</th>
    <th data-column="previous" scope="col">Before</th><th data-column="rerun" scope="col">Re-run</th>
    <th data-column="compare" scope="col">Result</th><th data-column="previous" scope="col">Result</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
${partitions ? `<details>
  <summary>Original solver partitions</summary>
  <ul>${partitions}</ul>
  <p class="description rerun-partition-note">VCS reports partitions for the original solve.</p>
</details>` : ""}
<section id="relations" hidden tabindex="-1" aria-labelledby="relation-title">
  <h2 id="relation-title">Variable relations</h2>
  <div id="relation-tree"></div>
</section>
<script nonce="${nonce}">
  document.getElementById("solver-view").addEventListener("change", event => {
    document.body.dataset.view = event.target.value;
  });
${failed ? "" : `
  const host = acquireVsCodeApi();
  const fields = ${JSON.stringify(fields).replace(/</g, "\\u003c")};
  const byName = new Map(fields.map(field => [field.name, field]));
  const section = document.getElementById("relations");
  const tree = document.getElementById("relation-tree");
  const pending = new Map();
  let sequence = 0;
  function node(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }
  function branch(name, ancestors, solvedTogether = false) {
    const field = byName.get(name);
    const label = node("code", name);
    const suffix = node("span", "");
    if (field) {
      const original = field.original ?? "—";
      const rerun = field.after ?? "—";
      for (const [mode, value] of Object.entries({
        original, rerun, compare: original + " → " + rerun, previous: (field.before ?? "—") + " → " + rerun,
      })) {
        const text = node("span", " · " + value);
        text.dataset.relationValue = mode;
        suffix.append(text);
      }
    }
    if (solvedTogether) suffix.append(" · Solved together");
    suffix.className = "description";
    if (ancestors.has(name)) {
      const repeated = document.createElement("p");
      repeated.append(label, suffix, node("span", " · Shown above"));
      return repeated;
    }
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.append(label, suffix);
    details.append(summary);
    details.addEventListener("toggle", () => {
      if (!details.open || details.dataset.loaded) return;
      details.dataset.loaded = "true";
      const status = node("p", "Reading VCS constraint relationships…");
      status.setAttribute("role", "status");
      details.append(status);
      const request = ++sequence;
      pending.set(request, ({ relations, error }) => {
        if (!details.isConnected) return;
        status.remove();
        if (error) {
          const message = node("p", error);
          message.setAttribute("role", "alert");
          details.append(message);
          return;
        }
        if (name !== relations.queryVariable)
          details.append(node("p", "VCS reports constraints under " + relations.queryVariable + "."));
        if (relations.declaration) {
          const declaration = node("button", "Open variable declaration");
          declaration.type = "button";
          declaration.addEventListener("click", () => host.postMessage({ action: "declaration", request }));
          const row = document.createElement("p");
          row.append(declaration);
          details.append(row);
        }
        if (!relations.blocks.length && !relations.variables.length && !relations.temporaryConstraints.length)
          details.append(node("p", "VCS returned no constraint relationships for this variable."));
        for (const [index, block] of relations.blocks.entries()) {
          const heading = node("h3", block.name + " · " + block.mode);
          const source = node("button", block.file.split(/[\\\\/]/).at(-1) + ":" + block.line);
          source.type = "button";
          source.addEventListener("click", () => host.postMessage({ action: "source", request, index }));
          const expressions = document.createElement("ul");
          for (const [expressionIndex, expression] of block.expressions.entries()) {
            const item = document.createElement("li");
            const link = node("button", "");
            link.type = "button";
            link.title = "Open constraint expression in source";
            link.append(node("code", expression));
            link.addEventListener("click", () =>
              host.postMessage({ action: "source", request, index, expressionIndex }));
            item.append(link);
            expressions.append(item);
          }
          details.append(heading, source, expressions);
        }
        if (relations.temporaryConstraints.length) {
          const container = document.createElement("div");
          container.className = "temporary-constraints";
          container.append(node("h3", "Temporary constraints referencing this variable"));
          const expressions = document.createElement("ul");
          for (const block of relations.temporaryConstraints) {
            for (const expression of block.expressions) {
              const item = document.createElement("li");
              item.append(node("code", expression.text));
              if (!expression.enabled) item.append(node("span", " · Disabled"));
              expressions.append(item);
            }
          }
          container.append(expressions);
          if (relations.temporaryRelated.length) {
            container.append(node("h3", "Variables in shared temporary constraints"));
            const path = new Set([...ancestors, name, relations.queryVariable]);
            for (const related of relations.temporaryRelated) container.append(branch(related, path));
          }
          details.append(container);
        }
        const path = new Set([...ancestors, name, relations.queryVariable]);
        if (relations.variables.length)
          details.append(node("h3", "Original solver relationships"));
        for (const related of relations.variables)
          details.append(branch(related.name, path, related.solvedTogether));
      });
      host.postMessage({ action: "relations", request, variable: name });
    });
    return details;
  }
  for (const button of document.querySelectorAll("button[data-field]")) {
    button.addEventListener("click", () => {
      pending.clear();
      const root = branch(fields[Number(button.dataset.field)].name, new Set());
      root.open = true;
      tree.replaceChildren(root);
      section.hidden = false;
      section.focus();
    });
  }
  window.addEventListener("message", ({ data: reply }) => {
    if (reply.action === "sourceError") {
      const error = node("p", reply.error);
      error.setAttribute("role", "alert");
      tree.append(error);
      return;
    }
    const handle = pending.get(reply.request);
    pending.delete(reply.request);
    handle?.(reply);
  });
`}</script></body></html>`;
  const branches = new Map<number, SolverRelationBranch>();
  panel.webview.onDidReceiveMessage(async ({ action, request, variable, index, expressionIndex }) => {
    if (failed || !Number.isSafeInteger(request)) return;
    try {
      if (action === "relations" && typeof variable === "string") {
        const relations = await getRelations(variable);
        branches.set(request, relations);
        void panel.webview.postMessage({ request, relations });
      } else if (action === "declaration") {
        const location = branches.get(request)?.declaration;
        if (location) await openVariableDeclaration(code, location);
      } else if (action === "source" && Number.isSafeInteger(index)) {
        const relations = branches.get(request);
        const item = relations?.blocks[index];
        if (!item) return;
        const expression = Number.isSafeInteger(expressionIndex) ? item.expressions[expressionIndex] : undefined;
        if (expressionIndex === undefined || expression !== undefined)
          await openConstraintSource(code, item, expression, relations.packedMembers, getMacroProject);
      }
    } catch (error) {
      void panel.webview.postMessage({
        action: action === "source" || action === "declaration" ? "sourceError" : action, request,
        error: String(error instanceof Error ? error.message : error),
      });
    }
  });
}

export function showSolverDistribution(code: typeof vscode, raw: string, original: string, requested: string,
  getRelations: (variable: string) => PromiseLike<SolverRelations>, openMacroProject?: OpenMacroProject,
  packedLayouts?: SolverPackedLayout[]) {
  const columns = readSolverDistribution(raw, packedLayouts);
  const panel = code.window.createWebviewPanel(
    "waveWorkbench.solverDistribution", "VCS Solver Distribution", code.ViewColumn.Beside,
    { enableScripts: true },
  );
  const getMacroProject = macroProjectForPanel(panel, openMacroProject);
  const nonce = randomBytes(16).toString("hex");
  const received = columns[0]?.values.length ?? 0;
  const fields = columns.map(({ name, type }) => ({ name, type }));
  const initial = columns.length ? solverHistogram(columns[0]) : null;
  const comparisons = compareSolverSamples(columns, original);
  panel.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
<style nonce="${nonce}">
  body { padding: 1.4rem; }
  h1 { font-size: 1.4rem; margin: 0 0 .6rem; }
  label { display: flex; flex-direction: column; gap: .28rem; }
  select, input, button { font: inherit; padding: .35rem .45rem; }
  input, select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); }
  input { min-width: 0; width: 100%; box-sizing: border-box; font-family: var(--vscode-editor-font-family); }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; cursor: pointer; }
  form { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); align-items: end; gap: .6rem; margin: 1rem 0; }
  form[hidden] { display: none; }
  table { width: 100%; max-width: 60rem; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; }
  th, td { padding: .35rem .55rem; border-bottom: 1px solid var(--vscode-widget-border, transparent); }
  td:first-child { font-family: var(--vscode-editor-font-family); overflow-wrap: anywhere; }
  td:last-child { width: 50%; }
  progress { width: 100%; accent-color: var(--vscode-charts-blue, var(--vscode-progressBar-background)); }
  #error { color: var(--vscode-errorForeground); }
  #original { font-family: var(--vscode-editor-font-family); }
  #differences[data-changed="true"] { color: var(--vscode-charts-orange, currentColor); }
  #relation { margin-top: 1.3rem; }
  #relation li { margin: .5rem 0; }
  #relation code { overflow-wrap: anywhere; }
  #relation pre { white-space: pre-wrap; }
</style></head><body>
<h1>VCS Solver Distribution</h1>
<p id="summary"></p>
${packedLayouts && !columns.some(column => column.queryVariable) ? "<p>No verified packed members for this object and sample set.</p>" : ""}
<section id="distribution" hidden>
  <label>Variable <select id="variable"></select></label>
  <p aria-live="polite"><span id="original"></span><span id="differences"></span></p>
  <form id="range" hidden>
    <label>Minimum <input id="min" type="text" required></label>
    <label>Maximum <input id="max" type="text" required></label>
    <label>Bin width <input id="width" type="text" required></label>
    <button type="submit">Apply range</button>
    <button type="button" id="reset">Reset range</button>
  </form>
  <p id="error" role="alert" hidden></p>
  <p id="outside" aria-live="polite" hidden></p>
  <table aria-label="Sample histogram">
    <thead><tr><th scope="col">Value or interval</th><th scope="col">Count</th><th scope="col">Distribution</th></tr></thead>
    <tbody id="bins"></tbody>
  </table>
  <section id="relation">
    <button type="button" id="show-relations">Show variable relations</button>
    <p id="relation-status" aria-live="polite" hidden></p>
    <div id="relation-data"></div>
  </section>
</section>
<script nonce="${nonce}">
  const host = acquireVsCodeApi();
  const data = ${JSON.stringify({ fields, requested, received, initial, comparisons }).replace(/</g, "\\u003c")};
  const summary = document.getElementById("summary");
  summary.textContent = data.received + " of " + data.requested + " requested samples received.";
  if (!data.received) summary.textContent += " VCS returned no solutions.";
  const variable = document.getElementById("variable");
  const form = document.getElementById("range");
  const error = document.getElementById("error");
  const outside = document.getElementById("outside");
  const bins = document.getElementById("bins");
  const relationStatus = document.getElementById("relation-status");
  const relationData = document.getElementById("relation-data");
  const fields = ["min", "max", "width"];
  const inputs = fields.map(name => document.getElementById(name));
  let sequence = 0;
  function render(histogram) {
    error.hidden = true;
    form.hidden = !histogram.range;
    if (histogram.range) inputs.forEach((input, index) => { input.value = histogram.range[fields[index]]; });
    outside.hidden = !histogram.outside;
    outside.textContent = histogram.outside + " samples outside the selected range.";
    const maximum = Math.max(1, ...histogram.bins.map(bin => bin.count));
    bins.replaceChildren(...histogram.bins.map(bin => {
      const row = document.createElement("tr");
      row.insertCell().textContent = bin.label;
      row.insertCell().textContent = bin.count;
      const bar = document.createElement("progress");
      bar.max = maximum;
      bar.value = bin.count;
      bar.setAttribute("aria-label", bin.label + ", " + bin.count + " samples");
      row.insertCell().append(bar);
      return row;
    }));
  }
  function update(range) {
    host.postMessage({ sequence: ++sequence, variable: Number(variable.value), range });
  }
  function showComparison() {
    const comparison = data.comparisons[Number(variable.value)];
    const original = document.getElementById("original");
    const differences = document.getElementById("differences");
    differences.textContent = "";
    differences.dataset.changed = "false";
    if (comparison.status === "unavailable") {
      original.textContent = "Original value unavailable";
    } else if (comparison.status === "unsolved") {
      original.textContent = "Original solve returned no value";
    } else {
      const decimal = comparison.decimal && comparison.decimal !== comparison.original ? " (" + comparison.decimal + ")" : "";
      original.textContent = "Original value " + comparison.original + decimal;
      differences.textContent = " · " + comparison.matches + " equal, " + comparison.differences + " different";
      differences.dataset.changed = String(comparison.differences > 0);
    }
  }
  function relationText(tag, value) {
    const element = document.createElement(tag);
    element.textContent = value;
    return element;
  }
  function renderRelations(relations) {
    relationStatus.hidden = true;
    relationData.replaceChildren();
    if (relations.declaration) {
      const declaration = relationText("button", "Open variable declaration");
      declaration.type = "button";
      declaration.addEventListener("click", () =>
        host.postMessage({ action: "declaration", variable: Number(variable.value) }));
      relationData.append(declaration);
    }
    if (relations.variables.length) {
      const neighbors = document.createElement("ul");
      for (const item of relations.variables) {
        const index = data.fields.findIndex(field => field.name === item.name);
        const label = item.name + (item.solvedTogether ? " · Solved together" : "");
        const row = document.createElement("li");
        if (index < 0) row.textContent = label;
        else {
          const button = relationText("button", label);
          button.addEventListener("click", () => {
            variable.value = index;
            variable.dispatchEvent(new Event("change"));
            document.getElementById("show-relations").click();
          });
          row.append(button);
        }
        neighbors.append(row);
      }
      relationData.append(relationText("h3", "Related variables"), neighbors);
    }
    for (const [index, block] of relations.blocks.entries()) {
      const heading = relationText("h3", block.name + " · " + block.mode);
      const source = relationText("button", block.file.split(/[\\\\/]/).at(-1) + ":" + block.line);
      source.addEventListener("click", () => host.postMessage({ action: "openConstraint", block: index, variable: Number(variable.value) }));
      const expressions = document.createElement("ul");
      for (const [expressionIndex, expression] of block.expressions.entries()) {
        const row = document.createElement("li");
        const link = relationText("button", "");
        link.type = "button";
        link.title = "Open constraint expression in source";
        link.append(relationText("code", expression));
        link.addEventListener("click", () => host.postMessage({
          action: "openConstraint", block: index, variable: Number(variable.value), expressionIndex,
        }));
        row.append(link);
        expressions.append(row);
      }
      relationData.append(heading, source, expressions);
    }
    const raw = Object.values(relations.raw).filter(Boolean).join("\\n\\n");
    if (raw) {
      const details = document.createElement("details");
      details.append(relationText("summary", "VCS report"), relationText("pre", raw));
      relationData.append(details);
    } else {
      relationData.append(relationText("p", "VCS returned no constraint relationships for this variable."));
    }
  }
  if (data.initial && data.received) {
    document.getElementById("distribution").hidden = false;
    data.fields.forEach(({ name, type }, index) => variable.add(new Option(name + " · " + type, index)));
    render(data.initial);
    showComparison();
    variable.addEventListener("change", () => {
      relationStatus.hidden = true;
      relationData.replaceChildren();
      showComparison();
      update();
    });
    document.getElementById("show-relations").addEventListener("click", () => {
      relationStatus.hidden = false;
      relationData.replaceChildren();
      relationStatus.textContent = "Reading VCS constraint relationships…";
      host.postMessage({ action: "relations", variable: Number(variable.value) });
    });
    document.getElementById("reset").addEventListener("click", () => update());
    form.addEventListener("submit", event => {
      event.preventDefault();
      update(Object.fromEntries(fields.map((name, index) => [name, inputs[index].value])));
    });
  }
  window.addEventListener("message", ({ data: message }) => {
    if (message.action === "relations") {
      if (message.variable !== Number(variable.value)) return;
      if (message.error) {
        relationStatus.textContent = message.error;
        relationStatus.hidden = false;
      } else renderRelations(message.relations);
      return;
    }
    if (message.sequence !== sequence) return;
    if (message.error) {
      error.textContent = message.error;
      error.hidden = false;
    } else render(message.histogram);
  });
</script></body></html>`;
  const relationCache = new Map<number, SolverRelations>();
  panel.webview.onDidReceiveMessage(async ({ action, sequence, variable, range, block, expressionIndex }) => {
    if (!Number.isSafeInteger(variable) || !columns[variable]) return;
    if (action === "relations" || action === "openConstraint" || action === "declaration") {
      try {
        if (action === "relations") {
          const relations = await getRelations(columns[variable].name);
          relationCache.set(variable, relations);
          void panel.webview.postMessage({ action: "relations", variable, relations });
        } else if (action === "declaration") {
          const location = relationCache.get(variable)?.declaration;
          if (location) await openVariableDeclaration(code, location);
        } else {
          const item = relationCache.get(variable)?.blocks[block];
          if (!item || !Number.isSafeInteger(block)) return;
          const expression = Number.isSafeInteger(expressionIndex) ? item.expressions[expressionIndex] : undefined;
          if (expressionIndex === undefined || expression !== undefined)
            await openConstraintSource(code, item, expression, relationCache.get(variable)?.packedMembers, getMacroProject);
        }
      } catch (error) {
        void panel.webview.postMessage({ action: "relations", variable, error: String(error instanceof Error ? error.message : error) });
      }
      return;
    }
    if (!Number.isSafeInteger(sequence)) return;
    try {
      const histogram = solverHistogram(columns[variable], range);
      void panel.webview.postMessage({ sequence, histogram });
    } catch (error) {
      void panel.webview.postMessage({ sequence, error: String(error instanceof Error ? error.message : error) });
    }
  });
}
