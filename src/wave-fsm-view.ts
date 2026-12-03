// SPDX-License-Identifier: MPL-2.0

import type { WaveTick } from "./shared/wave-tick";
import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import type { Viewer } from "./viewer";
import { analyzeFsm, detectFsmStateDelay, findFsmClockSignal, findFsmSample, findFsmSequence, findStateTransition, fsmClockAnnotation, inspectStateMachine, readFsmClock,
  readFsmSequences, resolveFsmSequence } from "./wave-fsm";
import { findExactSignal, findSignal } from "./signal-lookup";
import { inspectFsmRtl, type FsmRtlEvidence, type FsmRtlQuery } from "./wave-fsm-rtl";
import { accumulateFsmReports, type FsmAnalysisReport } from "./wave-fsm-report";
import { readFsmPartialViews, type FsmPartialView, type FsmView } from "./project";
import { orderedWaveEvents } from "./wave-find-event";
import { editWaveView } from "./wave-view-tools";
import type { ReportError } from "./wave-extension-types";

const fsmTransfers = new WeakMap<Viewer, { scope: string; copied?: { signal: string; states: string[] } }>();

export function showSavedPartialFsm(
  code: typeof vscode,
  viewer: Viewer,
  result: Awaited<ReturnType<typeof inspectStateMachine>>,
  saved: FsmPartialView,
  report: ReportError,
  queryRtl?: FsmRtlQuery,
) {
  const available = new Set([
    ...Object.keys(result.states), ...Object.keys(result.rtl?.states ?? {}),
    ...result.transitions.flatMap(edge => [edge.from.bits, edge.to.bits]),
    ...(result.current ? [result.current.bits] : []),
  ]);
  const subset = saved.states.filter(bits => available.has(bits));
  if (subset.length) showStateGraph(code, viewer, result, report, queryRtl, subset, saved.name);
  return subset.length;
}

export function showStateGraph(
  code: typeof vscode,
  viewer: Viewer,
  result: Awaited<ReturnType<typeof inspectStateMachine>>,
  report: ReportError,
  queryRtl?: FsmRtlQuery,
  initialSubset?: string[],
  partialName?: string,
) {
  let transfer = fsmTransfers.get(viewer);
  if (!transfer) {
    transfer = { scope: randomBytes(16).toString("hex") };
    fsmTransfers.set(viewer, transfer);
  }
  const escape = (s: string) =>
    s.replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]!,
    );
  const names = new Map<string, string>(Object.entries(result.states));
  const state = ({
    bits,
    label,
    invalid,
  }: {
    bits: string;
    label?: string;
    invalid: boolean;
  }) => {
    if (invalid || !names.has(bits))
      names.set(bits, (label ?? bits) + (invalid ? " (invalid)" : ""));
    return (
      '<span data-state="' +
      escape(bits) +
      '">' +
      escape(names.get(bits)!) +
      "</span>"
    );
  };
  const recorded = result.recorded !== false;
  if (result.current) state(result.current);
  const edges = result.transitions
    .map(
      (edge) => {
        const occurrences = edge.occurrences ?? [edge.occurrence];
        const buttons = occurrences
          .map(
            (tick, index) =>
              '<button type="button" data-tick="' +
              tick +
              '" title="Transition occurrence at tick ' +
              tick +
              '">' +
              (index === 0 ? "→ " : "· ") +
              tick +
              "</button>",
          )
          .join(" ");
        return (
          '<li data-from="' + escape(edge.from.bits) + '" data-to="' + escape(edge.to.bits) + '">' +
          state(edge.from) +
          " " +
          buttons +
          " " +
          state(edge.to) +
          (edge.label
            ? ' <button type="button" class="transition-edit" data-transition="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition label">[' + escape(edge.label) + "]</button>"
            : ' <button type="button" class="transition-edit" data-transition="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition label">[edit]</button>') +
          (edge.condition
            ? ' <button type="button" class="transition-condition-edit" data-transition-condition="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition condition">{' + escape(edge.condition) + "}</button>"
            : ' <button type="button" class="transition-condition-edit" data-transition-condition="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition condition">{condition}</button>') +
          (edge.action
            ? ' <button type="button" class="transition-action-edit" data-transition-action="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition action">' + escape(edge.action) + "</button>"
            : ' <button type="button" class="transition-action-edit" data-transition-action="' +
              escape(edge.from.bits + ">" + edge.to.bits) +
              '" title="Edit transition action">{action}</button>') +
          (edge.occurrencesTruncated ? " <small>(more occurrences omitted)</small>" : "") +
          ' <button type="button" data-object-edge>Properties</button>' +
          "</li>"
        );
      },
    )
    .join("");
  for (const [bits, label] of Object.entries(result.rtl?.states ?? {})) {
    if (!names.has(bits)) names.set(bits, label);
  }
  const stateLabels = [...names.entries()]
    .map(
      ([bits, label]) =>
        '<li data-state-row="' + escape(bits) + '"><button type="button" draggable="true" class="state-edit" data-state-edit="' +
        escape(bits) +
        '" title="Rename state ' +
        escape(bits) +
        '">' +
        escape(label) +
        "</button> <code>" +
        escape(bits) +
        "</code>" +
        (result.stateActions?.[bits]
          ? ' <button type="button" class="state-action-edit" data-state-action="' + escape(bits) +
            '" title="Edit state action">' + escape(String(result.stateActions[bits])) + "</button>"
          : ' <button type="button" class="state-action-edit" data-state-action="' + escape(bits) +
            '" title="Edit state action">{action}</button>') +
        ' <button type="button" data-object-state>Properties</button></li>',
    )
    .join("");
  const sequenceResults = result.matches
    .map(
      (match) =>
        '<li><button type="button" data-tick="' +
        match.end +
        '">' +
        match.start +
        " → " +
        match.end +
        "</button></li>",
    )
    .join("");
  const diagramStates = [...names.keys()];
  const initialBits = result.clock ? result.clockSample?.bits : result.current?.bits;
  const initialCursor = {
    tick: result.tick,
    bits: initialBits,
    label: initialBits === undefined ? undefined : (names.get(initialBits) ?? initialBits),
    sampleTick: result.clockSample?.tick,
    transition: result.clock ? result.clockSample?.transition : result.activeTransition,
  };
  const statesPerPage = 256;
  const diagramIndices = new Map(diagramStates.map((bits, index) => [bits, index]));
  const diagram =
    diagramStates.length > 0
      ? {
          states: diagramStates.map((bits) => ({
            bits,
            label: names.get(bits)!,
          })),
          edges: result.transitions.map(({ from, to, occurrence }) => ({
            from: diagramIndices.get(from.bits)!,
            to: diagramIndices.get(to.bits)!,
            tick: occurrence,
          })),
        }
      : undefined;
  const panel = code.window.createWebviewPanel(
    "waveWorkbench.stateGraph",
    initialSubset ? "Partial FSM · " + (partialName ? partialName + " · " : "") + result.signal : result.signal,
    code.ViewColumn.Beside,
    {
      enableScripts: true,
    },
  );
  const rtlCondition = (conditions: FsmRtlEvidence["candidates"][number]["conditions"]) =>
    conditions.map(guard => guard.takenWhenTrue ? guard.text ?? "condition"
      : "!(" + (guard.text ?? "condition") + ")").join(" && ");
  const rtlPayload = (rtl: FsmRtlEvidence) => ({
    current: rtl.current.signal, next: rtl.next?.signal, triggers: rtl.triggers,
    controls: rtl.controls, unresolved: rtl.unresolved.length, states: rtl.states,
    actionsError: rtl.actionsError,
    portLinks: rtl.portLinks.map(({signal, direction, path}) => ({signal, direction, path: path.map(({ from, to }) => ({from, to}))})),
    stateActions: Object.entries(rtl.stateActions).map(([bits, actions]) => ({bits, actions, label: rtl.states[bits]})),
    candidates: rtl.candidates.map(edge => ({
      fromBits: edge.from,
      toBits: edge.to,
      from: rtl.states[edge.from],
      to: rtl.states[edge.to],
      storageDelayFs: edge.storageDelayFs,
      hold: edge.hold,
      condition: rtlCondition(edge.conditions),
      overrides: edge.overriddenBy?.map(({ conditions }) => rtlCondition(conditions)) ?? [],
      actions: edge.actions ?? [],
    })),
  });
  const nonce = randomBytes(16).toString("hex");
  panel.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { padding:1.2rem; color:var(--vscode-foreground); }
      ul { list-style:none; padding:0; }
      .fsm-network-scroll { overflow:auto; }
      .fsm-network { position:relative; display:flex; gap:2.5rem; width:max-content; padding:.5rem; }
      .fsm-network > div { width:17rem; }
      .fsm-network canvas { position:absolute; inset:0; pointer-events:none; }
      .fsm-machine { position:relative; background:var(--vscode-editor-background); }
      .fsm-machine { border:1px solid var(--vscode-widget-border); padding:.6rem; margin:.4rem 0; overflow-wrap:anywhere; }
      .fsm-machine [aria-current="true"] { outline:1px solid var(--vscode-focusBorder); color:var(--vscode-textLink-foreground); }
      li { padding:.35rem 0; }
      #fsm-analysis table { border-collapse:collapse; max-width:100%; }
      #fsm-analysis th, #fsm-analysis td { padding:.25rem .6rem; text-align:left; border-bottom:1px solid var(--vscode-widget-border); }
      span[data-state] { display:inline-block; background:var(--vscode-editorWidget-background); border:1px solid var(--vscode-widget-border); padding:.35rem .6rem; min-width:4rem; text-align:center; }
      span.active { color:var(--vscode-badge-foreground); background:var(--vscode-badge-background); }
      button { font:inherit; cursor:pointer; padding:.3rem .45rem; color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); border:0; }
      button.state-edit { color:var(--vscode-textLink-foreground); background:transparent; text-align:left; }
      button.transition-edit { color:var(--vscode-textLink-foreground); background:transparent; }
      button.transition-condition-edit { color:var(--vscode-descriptionForeground); background:transparent; font-family:var(--vscode-editor-font-family); }
      button.transition-action-edit { color:var(--vscode-symbolIcon-functionForeground); background:transparent; font-family:var(--vscode-editor-font-family); }
      button.state-action-edit { color:var(--vscode-symbolIcon-functionForeground); background:transparent; font-family:var(--vscode-editor-font-family); }
      body.hide-active-annotation #current { visibility:hidden; }
      body.large-nstate-font { font-size:1.2em; }
      span.found { outline:2px solid var(--vscode-focusBorder); }
      body.hide-transition-conditions .transition-condition-edit { visibility:hidden; }
      body.hide-transition-actions .transition-action-edit { visibility:hidden; }
      body.hide-state-actions .state-action-edit { visibility:hidden; }
      #diagram-scroll { max-width:100%; height:clamp(200px, 55vh, 720px); overflow:auto; overscroll-behavior:contain; }
      #diagram-scroll.drop-target { outline:2px solid var(--vscode-focusBorder); outline-offset:-2px; }
      canvas { display:block; height:auto; cursor:pointer; color:var(--vscode-foreground); }
    </style></head><body>
    <h2>${escape(result.signal)}</h2>
    <p><button type="button" id="toggle-annotation" aria-pressed="true">Hide active annotation</button> <button type="button" id="toggle-animation" aria-pressed="true">Disable state animation</button></p>
    <p><button type="button" id="toggle-large-font" aria-pressed="false">Large Font</button></p>
    <p id="current" aria-live="polite">Cursor A · ${result.tick} · ${escape(initialCursor.label ?? "unavailable")}</p>
    <p><label for="find-state">Find State</label> <input id="find-state" type="search" placeholder="state name or bits"><button type="button" id="find-state-button">Find</button></p>
    ${recorded ? `<p><button type="button" data-state-step="previous">Previous State</button> <button type="button" data-state-step="next">Next State</button></p>` : '<p>RTL state graph · state signal is not recorded</p>'}
    <p><button type="button" id="add-state-signal"${recorded ? "" : " disabled"}>Add Signal(s) to Waveform</button>
      <button type="button" id="state-clock"${recorded ? "" : " disabled"}>Clock and State Delay</button>
      <button type="button" id="detect-delay"${result.clock ? "" : " disabled"}>Detect State Delay</button>
      <span id="clock-description"></span></p>
    <p><label for="search-target">Search for</label> <select id="search-target"></select>
      <button type="button" data-search="previous">Search Backward</button>
      <button type="button" data-search="next">Search Forward</button>
      <button type="button" id="edit-sequences" aria-keyshortcuts="Control+S">Edit Search Sequences</button></p>
    <p id="search-status" role="status" hidden></p>
    <p><button type="button" id="toggle-conditions" aria-pressed="true">Hide transition conditions</button></p>
    <p><button type="button" id="toggle-transition-actions" aria-pressed="true">Hide transition actions</button></p>
    <p><button type="button" id="toggle-state-actions" aria-pressed="true">Hide state actions</button></p>
    ${diagram ? `<p id="diagram-tools" role="group" aria-label="Diagram controls">
      <button type="button" id="zoom-in" aria-keyshortcuts="Shift+Z">Zoom In</button>
      <button type="button" id="zoom-out" aria-keyshortcuts="Z">Zoom Out</button>
      <button type="button" id="zoom-all" aria-keyshortcuts="F">Zoom All</button>
      <button type="button" id="fit-select-set" aria-keyshortcuts="Control+F">Fit Select Set</button>
      <button type="button" id="fit-all-always" aria-pressed="false">Fit All Always</button>
      <button type="button" id="last-view" aria-keyshortcuts="L">Last View</button>
      <button type="button" id="toggle-junctions" aria-pressed="false">Junction</button>
      <button type="button" id="duplicate-fsm">Duplicate Window</button>
      <button type="button" id="saved-partial-views">Saved Partial FSMs</button>
      <button type="button" id="copy-fsm-states" aria-keyshortcuts="Control+C Meta+C" disabled>Copy States</button>
      ${initialSubset ? '<button type="button" id="paste-fsm-states" aria-keyshortcuts="Control+V Meta+V">Paste States</button>' : ""}
      ${initialSubset ? "" : '<button type="button" id="partial-fsm" disabled>Partial FSM</button>'}
    </p>
    <p id="fsm-transfer-status" role="status" hidden></p>
    ${initialSubset ? `<p role="group" aria-label="Partial FSM controls">
      <button type="button" id="save-partial-view">Save Partial FSM</button>
      <button type="button" id="add-partial-states">Add States</button>
      <button type="button" id="cut-partial-states" disabled>Cut Selected States</button>
      <button type="button" data-expand-states="next" disabled>Next States</button>
      <button type="button" data-expand-states="previous" disabled>Previous States</button>
      <button type="button" data-expand-states="both" disabled>All Adjacent States</button>
      <button type="button" id="undo-partial" disabled>Undo</button>
    </p><p id="partial-members" aria-live="polite"></p>` : ""}
    <p id="diagram-pages" role="group" aria-label="State diagram pages" hidden>
      <button type="button" id="previous-diagram-page">Previous Page</button>
      <span id="diagram-page-status" aria-live="polite"></span>
      <button type="button" id="next-diagram-page">Next Page</button>
    </p>
    <details id="diagram-boundaries" hidden>
      <summary>Cross-page transitions</summary>
      <ul></ul>
    </details>
    <div id="diagram-scroll" tabindex="0" role="region" aria-label="State diagram viewport"${initialSubset ? ' title="Drop states from another view of this FSM"' : ""}>
      <canvas id="diagram" draggable="true" width="760" height="480" aria-label="State transition diagram"></canvas>
    </div>` : ""}
    <section id="fsm-object-properties" aria-label="Object Properties" hidden></section>
    <h3>State labels</h3><ul id="state-labels">${stateLabels}</ul>
    <h3>State transitions</h3><ul id="state-transitions">${edges}</ul>
    ${queryRtl ? '<p><button type="button" id="load-rtl">Load RTL Conditions</button></p><section id="rtl-evidence" aria-label="RTL conditions"></section>' : ''}
    <p><button type="button" id="analyze-fsm">Analysis Report</button>
      <button type="button" id="import-fsm-analysis"${recorded ? "" : " disabled"}>Load Report Files</button>
      <button type="button" id="clear-fsm-analysis" hidden>Clear Prior Reports</button>
      <button type="button" id="save-fsm-analysis" hidden>Save Analysis Report</button></p>
    <p id="fsm-analysis-status" role="status" hidden></p>
    <section id="fsm-analysis" aria-label="FSM analysis report" hidden></section>
    ${sequenceResults ? "<h3>Sequence matches</h3><ul>" + sequenceResults + "</ul>" : ""}
    ${result.transitionTruncated ? "<p>Transition result limit reached.</p>" : ""}
    ${result.sequenceTruncated ? "<p>Sequence match limit reached.</p>" : ""}
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const objectProperties = document.getElementById("fsm-object-properties");
      const rtlEvidence = document.getElementById("rtl-evidence");
      document.getElementById("load-rtl")?.addEventListener("click", () => host.postMessage({loadRtl: true}));
      const analysis = document.getElementById("fsm-analysis");
      const analysisStatus = document.getElementById("fsm-analysis-status");
      const saveAnalysis = document.getElementById("save-fsm-analysis");
      const clearAnalysis = document.getElementById("clear-fsm-analysis");
      for (const [id, action] of [["analyze-fsm", "generate"], ["import-fsm-analysis", "import"],
          ["clear-fsm-analysis", "clear"], ["save-fsm-analysis", "save"]]) {
        document.getElementById(id).addEventListener("click", () => host.postMessage({fsmAnalysis: action}));
      }
      function renderAnalysis(data) {
        const heading = document.createElement("h3");
        heading.textContent = "Machine properties";
        const properties = document.createElement("dl");
        function property(name, value) {
          if (!value) return;
          const label = document.createElement("dt");
          const term = document.createElement("dd");
          label.textContent = name;
          term.textContent = value;
          properties.append(label, term);
        }
        const names = new Map(data.states.map(({bits, label}) => [bits, label]));
        property("Current state signal", data.signal);
        property("Next state signal", data.rtl?.next?.signal);
        property("RTL triggers", data.rtl?.triggers.map(trigger => trigger.edge + " " + trigger.signal).join(", "));
        property("Control inputs", data.rtl?.controls.join(", "));
        property("Action outputs", data.outputs.join(", "));
        property("Window", data.window.start + "–" + data.window.end + " ticks");
        property("Sampling", data.mode === "clock" ? data.clock.edge + " " + data.clock.signal +
          " + " + (data.clock.delay ?? "0") + " ticks" : data.mode === "changes" ? "Ordered state changes when available" : "RTL only");
        if (data.first) property("First recorded state in window", names.get(data.first.bits) + " at tick " + data.first.tick);
        if (data.beforeFirstClock) property("Window start before first clock sample",
          (names.get(data.beforeFirstClock.bits) ?? data.beforeFirstClock.bits) + " at tick " + data.beforeFirstClock.tick);
        if (data.missingSamples !== "0") property("Samples without recorded values", data.missingSamples);
        if (data.unknownSamples !== "0") property("Samples with X or Z state bits", data.unknownSamples);
        if (data.unlistedSamples !== "0") property("Samples with unlisted binary encodings", data.unlistedSamples);
        if (data.omittedStates !== "0" || data.omittedTransitions !== "0")
          property("Occurrences omitted by report limits", data.omittedStates + " state samples, " + data.omittedTransitions + " transitions");
        function table(caption, columns, rows) {
          const table = document.createElement("table");
          table.createCaption().textContent = caption;
          const headers = table.createTHead().insertRow();
          columns.forEach(name => {
            const header = document.createElement("th");
            header.scope = "col";
            header.textContent = name;
            headers.append(header);
          });
          const body = table.createTBody();
          rows.forEach(values => {
            const row = body.insertRow();
            values.forEach(value => row.insertCell().append(value));
          });
          return table;
        }
        function occurrence(tick) {
          if (tick === undefined) return "—";
          const button = document.createElement("button");
          button.textContent = tick;
          button.addEventListener("click", () => host.postMessage({analysisTick: tick}));
          return button;
        }
        const stateTable = table("State Report", ["State", "Encoding", "Count", "First tick", "Actions"],
          data.states.map(({bits, label, count, tick}) => [
            label, bits, count ?? "—", occurrence(tick), data.stateActions[bits]?.join(" · ") || "—",
          ]));
        const transitionTable = table("Transition Report", ["From", "To", "Count", "First tick", "RTL conditions and actions"],
          data.transitions.map(({from, to, count, tick, rtlCandidates}) => {
            const list = document.createElement("ul");
            for (const index of rtlCandidates) {
              const candidate = data.candidates[index];
              const row = document.createElement("li");
              row.append(candidate, " ");
              const button = document.createElement("button");
              button.textContent = "Open transition RTL";
              button.addEventListener("click", () => host.postMessage({rtlSource: index}));
              row.append(button);
              list.append(row);
            }
            return [names.get(from) ?? from, names.get(to) ?? to, count ?? "—", occurrence(tick),
              rtlCandidates.length ? list : "—"];
          }));
        analysis.replaceChildren(heading, properties, stateTable, transitionTable);
        const total = data.accumulated;
        if (total) {
          const title = document.createElement("h3");
          title.textContent = "Accumulated statistics";
          const summary = document.createElement("p");
          summary.textContent = total.runs + " reports including this window";
          if (total.verdiReports !== "0")
            summary.append(" · Verdi Trap State count " + total.trapCount +
              " · Same-state samples follow the data recorded in each report");
          if (total.verdiOther) summary.append(" · Verdi Others count " + total.verdiOther.count);
          analysis.append(title, summary,
            table("Accumulated State Report", ["State", "Encoding", "Count"],
              total.states.map(({label, bits, count}) => [label, bits, count])),
            table("Accumulated Transition Report", ["From", "To", "Count"],
              total.transitions.map(({from, to, count}) => [names.get(from) ?? from, names.get(to) ?? to, count])));
          if (total.verdiOther?.transitions.length) analysis.append(
            table("Verdi Others transitions", ["From", "To", "Count"],
              total.verdiOther.transitions.map(({from, to, count}) => [names.get(from) ?? from, names.get(to) ?? to, count])));
        }
        clearAnalysis.hidden = !total;
        saveAnalysis.hidden = false;
      }
      function actionRows(actions, identity) {
        const list = document.createElement("ul");
        actions.forEach((action, rtlAction) => {
          const row = document.createElement("li");
          row.textContent = action.text || action.signal;
          if (action.value !== undefined) row.append(" · RHS " + action.value);
          if (action.outputConnections.length) row.append(" · " + action.outputConnections.join(", "));
          for (const [label, mode] of [["Open action RTL", "source"], ["Add action signal to waveform", "waveform"]]) {
            const button = document.createElement("button");
            button.textContent = label;
            button.addEventListener("click", () => host.postMessage({...identity, rtlAction, mode}));
            row.append(" ", button);
          }
          list.append(row);
        });
        return list;
      }
      function transitionEvidence(edge, index) {
        const content = document.createDocumentFragment();
        const button = document.createElement("button");
        button.textContent = "Open RTL";
        button.addEventListener("click", () => host.postMessage({rtlSource: index}));
        content.append(button);
        if (edge.overrides.length) {
          const overrides = document.createElement("ul");
          edge.overrides.forEach((condition, override) => {
            const item = document.createElement("li");
            item.textContent = "Overridden when " + condition + " ";
            const button = document.createElement("button");
            button.textContent = "Open overriding write";
            button.addEventListener("click", () => host.postMessage({rtlSource: index, rtlOverride: override}));
            item.append(button);
            overrides.append(item);
          });
          content.append(overrides);
        }
        if (edge.actions.length) content.append(actionRows(edge.actions, {rtlSource: index}));
        return content;
      }
      function renderRtl(data) {
        const heading = document.createElement("h3");
        heading.textContent = "RTL transition candidates";
        const machine = document.createElement("p");
        machine.textContent = [data.current, data.next, ...data.triggers.map(trigger => trigger.edge + " " + trigger.signal)]
          .filter(Boolean).join(" · ");
        const inputs = document.createElement("ul");
        data.controls.forEach((name, index) => {
          const row = document.createElement("li");
          const button = document.createElement("button");
          button.textContent = "Add " + name + " to waveform";
          button.addEventListener("click", () => host.postMessage({rtlInput: index}));
          row.append(button);
          inputs.append(row);
        });
        const clauses = document.createElement("ul");
        data.candidates.forEach((edge, index) => {
          const row = document.createElement("li");
          row.textContent = edge.from + " → " + edge.to + (edge.condition ? " · " + edge.condition : "") +
            (edge.hold ? " · " + edge.hold + " hold" : "") +
            (edge.storageDelayFs === undefined ? "" : " · NBA delay " + edge.storageDelayFs + " fs") + " ";
          row.append(transitionEvidence(edge, index));
          clauses.append(row);
        });
        const status = document.createElement("p");
        status.textContent = data.candidates.length + " candidates · " + data.unresolved + " unresolved assignments";
        rtlEvidence.replaceChildren(heading, machine, inputs, status, clauses);
        if (data.portLinks.length) {
          const toggle = document.createElement("button");
          toggle.textContent = "Port Links";
          toggle.setAttribute("aria-expanded", "true");
          const links = document.createElement("ul");
          links.id = "rtl-port-links";
          toggle.setAttribute("aria-controls", links.id);
          toggle.addEventListener("click", () => {
            links.hidden = !links.hidden;
            toggle.setAttribute("aria-expanded", String(!links.hidden));
          });
          data.portLinks.forEach(({signal, direction, path}, rtlLink) => {
            const row = document.createElement("li");
            const route = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = signal;
            const hops = document.createElement("ol");
            path.forEach((hop, rtlHop) => {
              const item = document.createElement("li");
              const source = document.createElement("button");
              source.textContent = hop.from + " → " + hop.to;
              source.addEventListener("click", () => host.postMessage({rtlLink, rtlHop}));
              item.append(source);
              hops.append(item);
            });
            const open = document.createElement("button");
            open.textContent = "Open linked state graph";
            open.addEventListener("click", () => host.postMessage({rtlLink}));
            const label = document.createElement("span");
            label.textContent = direction === "upstream" ? "Upstream" : "Downstream";
            route.append(summary, label, hops);
            row.append(route, open);
            links.append(row);
          });
          const overview = document.createElement("button");
          overview.textContent = "Show connected FSMs";
          overview.addEventListener("click", () => host.postMessage({showFsmNetwork:true}));
          rtlEvidence.append(toggle, overview, links);
        }
        if (data.actionsError) {
          const error = document.createElement("p");
          error.textContent = data.actionsError;
          rtlEvidence.append(error);
        }
        if (data.stateActions.length) {
          const title = document.createElement("h3");
          title.textContent = "RTL state actions";
          const list = document.createElement("ul");
          for (const {bits, label, actions} of data.stateActions) {
            const row = document.createElement("li");
            row.textContent = label;
            row.append(actionRows(actions, {rtlState: bits}));
            list.append(row);
          }
          rtlEvidence.append(title, list);
        }
      }
      let objectRtl = ${JSON.stringify(result.rtl ? rtlPayload(result.rtl) : null).replace(/</g, "\\u003c")};
      if (objectRtl && rtlEvidence) renderRtl(objectRtl);
      const objectAnnotations = ${JSON.stringify({
        states: result.stateActions ?? {},
        edges: Object.fromEntries(result.transitions.map(edge => [edge.from.bits + ">" + edge.to.bits,
          {label: edge.label, condition: edge.condition, action: edge.action}])),
      }).replace(/</g, "\\u003c")};
      let currentObject;
      function renderObjectProperties() {
        if (!currentObject) return;
        const {from, to} = currentObject;
        const heading = document.createElement("h3");
        heading.textContent = to === undefined ? "State Properties" : "Transition Properties";
        const close = document.createElement("button");
        close.textContent = "Close Properties";
        close.addEventListener("click", () => {
          objectProperties.hidden = true;
          currentObject = undefined;
        });
        const properties = document.createElement("dl");
        function field(name, value) {
          if (!value) return;
          const label = document.createElement("dt");
          const text = document.createElement("dd");
          label.textContent = name;
          text.append(value);
          properties.append(label, text);
        }
        const label = bits => searchStates.get(bits) ?? bits;
        if (to === undefined) {
          field("Name", label(from));
          field("Encoding", from);
          field("Action annotation", objectAnnotations.states[from]);
          const actions = objectRtl?.stateActions.find(entry => entry.bits === from)?.actions;
          if (actions?.length) field("RTL actions", actionRows(actions, {rtlState:from}));
        } else {
          const notes = objectAnnotations.edges[from + ">" + to];
          field("Name", notes?.label ?? label(from) + " → " + label(to));
          field("From state", label(from) + " (" + from + ")");
          field("To state", label(to) + " (" + to + ")");
          field("Condition annotation", notes?.condition);
          field("Action annotation", notes?.action);
          const candidates = document.createElement("ul");
          objectRtl?.candidates.forEach((edge, index) => {
            if (edge.fromBits !== from || edge.toBits !== to) return;
            const row = document.createElement("li");
            row.append(edge.condition || (edge.hold ? edge.hold + " hold" : "Unconditional RTL candidate"), " ",
              transitionEvidence(edge, index));
            candidates.append(row);
          });
          if (candidates.childElementCount) field("RTL candidates", candidates);
        }
        objectProperties.replaceChildren(heading, close, properties);
        objectProperties.hidden = false;
      }
      function showObjectProperties(from, to) {
        currentObject = {from, to};
        renderObjectProperties();
        objectProperties.scrollIntoView({block:"nearest"});
      }
      const network = document.createElement("section");
      network.setAttribute("aria-label", "Connected state machines");
      network.hidden = true;
      rtlEvidence?.after(network);
      let networkResize;
      function drawFsmNetwork(data) {
        networkResize?.disconnect();
        network.hidden = false;
        const title = document.createElement("h3");
        title.textContent = "Connected state machines";
        const close = document.createElement("button");
        close.textContent = "Hide connected FSMs";
        close.addEventListener("click", () => {
          network.hidden = true;
          networkResize?.disconnect();
          host.postMessage({showFsmNetwork:false});
        });
        const graph = document.createElement("div");
        graph.className = "fsm-network";
        const lanes = new Map();
        const columns = [...new Set(data.machines.map(machine => machine.column))].sort((a,b) => a-b);
        const wires = document.createElement("canvas");
        wires.setAttribute("aria-hidden", "true");
        graph.append(wires);
        for (const column of columns) {
          const lane = document.createElement("div");
          lanes.set(column, lane);
          graph.append(lane);
        }
        const cards = data.machines.map(({signal, column, states, edges, error}, fsmMachine) => {
          const card = document.createElement("article");
          card.className = "fsm-machine";
          card.dataset.fsmMachine = String(fsmMachine);
          card.setAttribute("aria-label", signal);
          const name = document.createElement("button");
          name.textContent = signal;
          name.title = "Open linked state graph";
          name.addEventListener("click", () => host.postMessage({fsmOpen:fsmMachine}));
          card.append(name);
          const state = document.createElement("p");
          state.dataset.fsmValue = "";
          state.textContent = error ?? "Reading cursor…";
          card.append(state);
          const list = document.createElement("ul");
          for (const [bits, label] of Object.entries(states)) {
            const node = document.createElement("li");
            node.dataset.fsmBits = bits;
            node.textContent = label;
            list.append(node);
          }
          card.append(list);
          for (const [fsmEdge, edge] of edges.entries()) {
            const button = document.createElement("button");
            button.textContent = (states[edge.from] ?? edge.from) + " → " + (states[edge.to] ?? edge.to);
            button.disabled = !edge.tick;
            button.title = edge.tick ? "Jump to tick " + edge.tick : "RTL transition without a recorded occurrence";
            button.addEventListener("click", () => host.postMessage({fsmMachine, fsmEdge}));
            card.append(button, " ");
          }
          lanes.get(column).append(card);
          return card;
        });
        const scroll = document.createElement("div");
        scroll.className = "fsm-network-scroll";
        scroll.append(graph);
        const routes = document.createElement("ul");
        data.links.forEach(({from, to, path}, fsmConnection) => {
          const row = document.createElement("li");
          const details = document.createElement("details");
          const label = document.createElement("summary");
          label.textContent = data.machines[from].signal + " → " + data.machines[to].signal;
          const hops = document.createElement("ol");
          path.forEach((hop, fsmHop) => {
            const row = document.createElement("li");
            const button = document.createElement("button");
            button.textContent = hop.from + " → " + hop.to;
            button.addEventListener("click", () => host.postMessage({fsmConnection, fsmHop}));
            row.append(button);
            hops.append(row);
          });
          details.append(label, hops);
          row.append(details);
          routes.append(row);
        });
        network.replaceChildren(title, close, scroll, routes);
        if (data.incomplete) {
          const warning = document.createElement("p");
          warning.textContent = "Some connected state machines could not be traced.";
          network.append(warning);
        }
        const drawConnections = () => {
          const bounds = graph.getBoundingClientRect();
          wires.width = Math.ceil(bounds.width);
          wires.height = Math.ceil(bounds.height);
          const ctx = wires.getContext("2d");
          if (!ctx) return;
          ctx.strokeStyle = ctx.fillStyle = getComputedStyle(graph).getPropertyValue("--vscode-descriptionForeground").trim() || "#666";
          for (const {from, to} of data.links) {
            const a = cards[from].getBoundingClientRect(), b = cards[to].getBoundingClientRect();
            const rightward = b.left >= a.left;
            const x1 = (rightward ? a.right : a.left) - bounds.left;
            const x2 = (rightward ? b.left : b.right) - bounds.left;
            const y1 = a.top + a.height / 2 - bounds.top;
            const y2 = b.top + b.height / 2 - bounds.top;
            const bend = rightward ? 16 : -16;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.bezierCurveTo(x1 + bend, y1, x2 - bend, y2, x2, y2);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - bend / 2, y2 - 4);
            ctx.lineTo(x2 - bend / 2, y2 + 4);
            ctx.fill();
          }
        };
        networkResize = new ResizeObserver(drawConnections);
        networkResize.observe(graph);
      }
      function updateFsmNetwork(samples) {
        for (const {index, tick, bits, label, error} of samples) {
          const card = network.querySelector('[data-fsm-machine="' + index + '"]');
          if (!card) continue;
          card.querySelector("[data-fsm-value]").textContent = error ?? ("Cursor A · " + tick + " · " + (label ?? "unavailable"));
          for (const node of card.querySelectorAll("[data-fsm-bits]"))
            node.setAttribute("aria-current", String(node.dataset.fsmBits === bits));
        }
      }
      const current = document.getElementById("current");
      const canvas = document.getElementById("diagram");
      const toggleConditions = document.getElementById("toggle-conditions");
      const toggleTransitionActions = document.getElementById("toggle-transition-actions");
      const toggleStateActions = document.getElementById("toggle-state-actions");
      const findState = document.getElementById("find-state");
      const findStateButton = document.getElementById("find-state-button");
      const toggleAnnotation = document.getElementById("toggle-annotation");
      const toggleAnimation = document.getElementById("toggle-animation");
      const stateSteps = [...document.querySelectorAll("[data-state-step]")];
      const searchTarget = document.getElementById("search-target");
      const searchButtons = [...document.querySelectorAll("[data-search]")];
      const editSequences = document.getElementById("edit-sequences");
      const searchStatus = document.getElementById("search-status");
      const clockDescription = document.getElementById("clock-description");
      const detectDelay = document.getElementById("detect-delay");
      const searchStates = new Map(${JSON.stringify([...names]).replace(/</g, "\\u003c")});
      let savedSequences = ${JSON.stringify(result.sequences ?? []).replace(/</g, "\\u003c")};
      let clock = ${JSON.stringify(result.clock ?? null).replace(/</g, "\\u003c")};
      function updateSearchTargets(selected = searchTarget.value) {
        const group = (label, prefix, entries) => {
          const group = document.createElement("optgroup");
          group.label = label;
          for (const [key, name] of entries) group.append(new Option(name, prefix + key));
          return group;
        };
        searchTarget.replaceChildren(group("States", "state:", searchStates),
          group("Sequences", "sequence:", savedSequences.map(({name}) => [name, name])));
        if ([...searchTarget.options].some(option => option.value === selected)) searchTarget.value = selected;
        else searchTarget.selectedIndex = 0;
        clockDescription.textContent = clock ? clock.signal + " · " + clock.edge + " · delay " + (clock.delay ?? "0") + " ticks" : "";
        detectDelay.disabled = !clock;
      }
      updateSearchTargets();
      const toggleLargeFont = document.getElementById("toggle-large-font");
      const toggleJunctions = document.getElementById("toggle-junctions");
      const fitSelectSet = document.getElementById("fit-select-set");
      const zoomIn = document.getElementById("zoom-in");
      const zoomOut = document.getElementById("zoom-out");
      const zoomAll = document.getElementById("zoom-all");
      const diagram = ${JSON.stringify(diagram ?? null).replace(/</g, "\\u003c")};
      const fsmDragMime = "application/x-wave-fsm-states";
      const fsmDragPrefix = "wave-workbench-fsm:";
      const fsmDragSignal = ${JSON.stringify(result.signal).replace(/</g, "\\u003c")};
      const fsmDragScope = ${JSON.stringify(transfer.scope)};
      const viewport = document.getElementById("diagram-scroll");
      const fitAllAlways = document.getElementById("fit-all-always");
      const lastView = document.getElementById("last-view");
      const paths = [];
      const nodeWidth = 116, nodeHeight = 30;
      const selected = new Set();
      let members = ${initialSubset ? "new Set(" + JSON.stringify(initialSubset).replace(/</g, "\\u003c") + ")" : "undefined"};
      const history = [];
      const partialButton = document.getElementById("partial-fsm");
      const savePartialButton = document.getElementById("save-partial-view");
      const copyStatesButton = document.getElementById("copy-fsm-states");
      const pasteStatesButton = document.getElementById("paste-fsm-states");
      const transferStatus = document.getElementById("fsm-transfer-status");
      const cutButton = document.getElementById("cut-partial-states");
      const undoButton = document.getElementById("undo-partial");
      const expandButtons = [...document.querySelectorAll("[data-expand-states]")];
      const fullNodes = diagram?.states ?? [];
      const paging = document.getElementById("diagram-pages");
      const previousPage = document.getElementById("previous-diagram-page");
      const nextPage = document.getElementById("next-diagram-page");
      const pageStatus = document.getElementById("diagram-page-status");
      const boundaries = document.getElementById("diagram-boundaries");
      const statesPerPage = ${statesPerPage};
      let diagramPage = 0;
      const stateList = document.getElementById("state-labels");
      const transitionList = document.getElementById("state-transitions");
      const recordedEdges = diagram?.edges.slice() ?? [];
      const observedPairs = new Set([...transitionList.children].map(row => row.dataset.from + ">" + row.dataset.to));
      function addRtlTransitions(evidence) {
        for (const row of transitionList.querySelectorAll("[data-rtl-only]")) row.remove();
        for (const [bits, label] of Object.entries(evidence.states)) {
          if (searchStates.has(bits)) continue;
          searchStates.set(bits, label);
          const row = document.createElement("li");
          row.dataset.stateRow = bits;
          const name = document.createElement("button");
          name.type = "button";
          name.draggable = true;
          name.className = "state-edit";
          name.dataset.stateEdit = bits;
          name.title = "Rename state " + bits;
          name.textContent = label;
          const encoding = document.createElement("code");
          encoding.textContent = bits;
          const properties = document.createElement("button");
          properties.type = "button";
          properties.dataset.objectState = "";
          properties.textContent = "Properties";
          row.append(name, " ", encoding, " ", properties);
          stateList.append(row);
          fullNodes.push({bits, label});
        }
        const indices = new Map(fullNodes.map(({bits}, index) => [bits, index]));
        if (diagram) diagram.edges = recordedEdges.slice();
        const pairs = new Set(observedPairs);
        for (const [index, {fromBits, toBits}] of evidence.candidates.entries()) {
          const key = fromBits + ">" + toBits;
          if (pairs.has(key)) continue;
          pairs.add(key);
          const row = document.createElement("li");
          Object.assign(row.dataset, {from:fromBits, to:toBits, rtlOnly:""});
          const state = bits => {
            const span = document.createElement("span");
            span.dataset.state = bits;
            span.textContent = searchStates.get(bits) ?? bits;
            return span;
          };
          const open = document.createElement("button");
          open.type = "button";
          open.textContent = "Open transition RTL";
          open.addEventListener("click", () => host.postMessage({rtlSource:index}));
          const properties = document.createElement("button");
          properties.type = "button";
          properties.dataset.objectEdge = "";
          properties.textContent = "Properties";
          row.append(state(fromBits), " → ", state(toBits), " ", open, " ", properties);
          if (${recorded}) row.append(" · RTL only");
          transitionList.append(row);
          const from = indices.get(fromBits), to = indices.get(toBits);
          if (from !== undefined && to !== undefined) diagram.edges.push({from, to, rtlSource:index});
        }
        updateSearchTargets();
        if (members) refreshSubset();
        else {
          layoutNodes();
          draw();
        }
      }
      let nodes;
      function renderBoundaryTransitions(positions) {
        const list = boundaries.querySelector("ul");
        list.replaceChildren();
        if (!paging.hidden) {
          for (const edge of diagram.edges) {
            const from = fullNodes[edge.from], to = fullNodes[edge.to];
            if (members && (!members.has(from.bits) || !members.has(to.bits))) continue;
            const fromVisible = positions.has(from.bits), toVisible = positions.has(to.bits);
            if (fromVisible === toVisible) continue;
            const other = fromVisible ? to : from;
            const row = document.createElement("li");
            row.textContent = from.label + " → " + to.label + " ";
            const button = (label, action) => {
              const control = document.createElement("button");
              control.type = "button";
              control.textContent = label;
              control.addEventListener("click", action);
              row.append(control, " ");
            };
            button("Show " + other.label, () => revealDiagramState(other.bits));
            button("Open in Partial FSM", () => host.postMessage({openPartial:[from.bits, to.bits]}));
            if (edge.tick !== undefined)
              button("Jump to tick " + edge.tick, () => host.postMessage({tick:edge.tick}));
            else if (edge.rtlSource !== undefined)
              button("Open transition RTL", () => host.postMessage({rtlSource:edge.rtlSource}));
            list.append(row);
          }
        }
        const count = list.childElementCount;
        boundaries.hidden = count === 0;
        boundaries.querySelector("summary").textContent = "Cross-page transitions (" + count + ")";
      }
      function layoutNodes(focusBits, requestedPage = diagramPage) {
        const available = members ? fullNodes.filter(entry => members.has(entry.bits)) : fullNodes;
        const pageCount = Math.max(1, Math.ceil(available.length / statesPerPage));
        const focusIndex = focusBits === undefined ? -1 : available.findIndex(entry => entry.bits === focusBits);
        const next = focusIndex >= 0 ? Math.floor(focusIndex / statesPerPage) : Math.min(requestedPage, pageCount - 1);
        const pageChanged = diagramPage !== next;
        diagramPage = next;
        const start = diagramPage * statesPerPage;
        const visible = available.slice(start, start + statesPerPage);
        const positions = new Map(visible.map((entry, index) => [entry.bits, index]));
        const columns = Math.ceil(Math.sqrt(visible.length));
        if (canvas) {
          paging.hidden = pageCount < 2;
          previousPage.disabled = diagramPage === 0;
          nextPage.disabled = diagramPage === pageCount - 1;
          pageStatus.textContent = "Page " + (diagramPage + 1) + " of " + pageCount +
            " · states " + (start + 1) + "–" + (start + visible.length) + " of " + available.length;
          const width = visible.length > 24 ? Math.max(1100, columns * 135 + 160) : 760;
          const height = visible.length > 24 ? Math.max(700, Math.ceil(visible.length / columns) * 75 + 100) : 480;
          if (canvas.width !== width || canvas.height !== height || pageChanged) {
            canvas.width = width;
            canvas.height = height;
            previousView = undefined;
            lastView.disabled = true;
            fit();
          }
          renderBoundaryTransitions(positions);
        }
        nodes = fullNodes.map(entry => {
          const index = positions.get(entry.bits);
          if (index === undefined) return undefined;
          if (visible.length > 24) {
            return {...entry, x:80 + index % columns * 135, y:50 + Math.floor(index / columns) * 75};
          }
          const angle = 2 * Math.PI * index / visible.length - Math.PI / 2;
          if (visible.length === 1) return {...entry, x:380, y:240};
          return {...entry, x:380 + 278 * Math.cos(angle), y:240 + 198 * Math.sin(angle)};
        });
      }
      for (const [button, offset] of [[previousPage, -1], [nextPage, 1]]) {
        button?.addEventListener("click", () => {
          layoutNodes(undefined, diagramPage + offset);
          updateSelection();
        });
      }
      function refreshSubset() {
        for (const row of stateList.children) row.hidden = !members.has(row.dataset.stateRow);
        for (const row of transitionList.children)
          row.hidden = !members.has(row.dataset.from) || !members.has(row.dataset.to);
        document.getElementById("partial-members").textContent = members.size + " of " + fullNodes.length + " states";
        undoButton.disabled = history.length === 0;
        savePartialButton.disabled = members.size === 0;
        layoutNodes();
        updateSelection();
      }
      function changeSubset(next, highlight) {
        if (next.size !== members.size || [...next].some(bits => !members.has(bits))) {
          history.push({members, selected:new Set(selected)});
          members = next;
        }
        selected.clear();
        for (const bits of highlight) if (members.has(bits)) selected.add(bits);
        refreshSubset();
      }
      function expandSubset(direction, anchors = selected) {
        const adjacent = new Set(anchors);
        for (const {from, to} of diagram.edges) {
          const source = fullNodes[from].bits, target = fullNodes[to].bits;
          if (direction !== "previous" && anchors.has(source)) adjacent.add(target);
          if (direction !== "next" && anchors.has(target)) adjacent.add(source);
        }
        changeSubset(new Set([...members, ...adjacent]), adjacent);
      }
      partialButton?.addEventListener("click", () => host.postMessage({openPartial: [...selected]}));
      savePartialButton?.addEventListener("click", () => host.postMessage({savePartial:[...members]}));
      document.getElementById("saved-partial-views")?.addEventListener("click", () =>
        host.postMessage({managePartial:true}));
      copyStatesButton?.addEventListener("click", () => host.postMessage({copyFsmStates: [...selected]}));
      pasteStatesButton?.addEventListener("click", () => host.postMessage({pasteFsmStates: true}));
      document.getElementById("duplicate-fsm")?.addEventListener("click", () =>
        host.postMessage({duplicateFsm:true, ...(members && {openPartial:[...members]})}));
      document.getElementById("add-partial-states")?.addEventListener("click", () =>
        host.postMessage({pickPartialStates:[...members]}));
      cutButton?.addEventListener("click", () =>
        changeSubset(new Set([...members].filter(bits => !selected.has(bits))), []));
      undoButton?.addEventListener("click", () => {
        const previous = history.pop();
        if (!previous) return;
        members = previous.members;
        selected.clear();
        for (const bits of previous.selected) selected.add(bits);
        refreshSubset();
      });
      for (const button of expandButtons)
        button.addEventListener("click", () => expandSubset(button.dataset.expandStates));
      let diagramZoom = 1;
      let previousView;
      let fitting = false;
      const view = () => ({zoom:diagramZoom, left:viewport.scrollLeft, top:viewport.scrollTop});
      function restoreView({zoom, left, top}) {
        diagramZoom = zoom;
        canvas.style.width = Math.round(canvas.width * zoom) + "px";
        canvas.style.height = Math.round(canvas.height * zoom) + "px";
        viewport.scrollTo(left, top);
      }
      function showView(zoom, x, y) {
        restoreView({zoom, left:x * zoom - viewport.clientWidth / 2,
          top:y * zoom - viewport.clientHeight / 2});
      }
      function changeView(change) {
        if (!viewport || fitting) return false;
        const before = view();
        change();
        const after = view();
        if (before.zoom === after.zoom && before.left === after.left && before.top === after.top) return false;
        previousView = before;
        lastView.disabled = false;
        return true;
      }
      function zoomBy(factor) {
        changeView(() => showView(Math.max(.03, Math.min(4, diagramZoom * factor)),
          (viewport.scrollLeft + viewport.clientWidth / 2) / diagramZoom,
          (viewport.scrollTop + viewport.clientHeight / 2) / diagramZoom));
      }
      function fit(left = 0, top = 0, right = canvas.width, bottom = canvas.height) {
        const scale = Math.min(4, (viewport.clientWidth - 2) / (right - left),
          (viewport.clientHeight - 2) / (bottom - top));
        if (scale > 0) showView(scale, (left + right) / 2, (top + bottom) / 2);
      }
      zoomIn?.addEventListener("click", () => zoomBy(2));
      zoomOut?.addEventListener("click", () => zoomBy(.5));
      zoomAll?.addEventListener("click", () => changeView(() => fit()));
      lastView?.addEventListener("click", () => {
        if (previousView) changeView(() => restoreView(previousView));
      });
      fitSelectSet?.addEventListener("click", () => {
        const members = nodes.filter(node => node && selected.has(node.bits));
        if (!members.length) return;
        changeView(() => fit(
          Math.min(...members.map(node => node.x)) - nodeWidth / 2 - 12,
          Math.min(...members.map(node => node.y)) - nodeHeight / 2 - 12,
          Math.max(...members.map(node => node.x)) + nodeWidth / 2 + 12,
          Math.max(...members.map(node => node.y)) + nodeHeight / 2 + 12,
        ));
      });
      if (viewport) {
        lastView.disabled = fitSelectSet.disabled = true;
        fit();
        new ResizeObserver(() => { if (fitting) fit(); }).observe(viewport);
        fitAllAlways.addEventListener("click", () => {
          if (!fitting) changeView(() => fit());
          fitting = !fitting;
          fitAllAlways.setAttribute("aria-pressed", String(fitting));
          viewport.style.overflow = fitting ? "hidden" : "";
          for (const button of [zoomIn, zoomOut, zoomAll]) button.disabled = fitting;
          fitSelectSet.disabled = fitting || !nodes.some(node => node && selected.has(node.bits));
          lastView.disabled = fitting || !previousView;
        });
      }
      let conditionsVisible = true;
      function updateConditions() {
        document.body.classList.toggle("hide-transition-conditions", !conditionsVisible);
        toggleConditions.textContent = conditionsVisible ? "Hide transition conditions" : "Show transition conditions";
        toggleConditions.setAttribute("aria-pressed", String(conditionsVisible));
      }
      toggleConditions?.addEventListener("click", () => {
        conditionsVisible = !conditionsVisible;
        updateConditions();
      });
      updateConditions();
      function installToggle(button, className, visibleText, hiddenText) {
        let visible = true;
        const update = () => {
          document.body.classList.toggle(className, !visible);
          button.textContent = visible ? hiddenText : visibleText;
          button.setAttribute("aria-pressed", String(visible));
        };
        button?.addEventListener("click", () => {
          visible = !visible;
          update();
        });
        update();
      }
      installToggle(toggleTransitionActions, "hide-transition-actions", "Show transition actions", "Hide transition actions");
      installToggle(toggleStateActions, "hide-state-actions", "Show state actions", "Hide state actions");
      let cursor = ${JSON.stringify(initialCursor).replace(/</g, "\\u003c")};
      let annotationVisible = true;
      let animationEnabled = ${recorded};
      const updateAnnotation = () => {
        document.body.classList.toggle("hide-active-annotation", !annotationVisible);
        toggleAnnotation.textContent = annotationVisible ? "Hide active annotation" : "Show active annotation";
        toggleAnnotation.setAttribute("aria-pressed", String(annotationVisible));
      };
      const updateAnimation = () => {
        for (const button of stateSteps) button.disabled = !animationEnabled;
        for (const button of searchButtons) button.disabled = !animationEnabled || !searchTarget.value;
        toggleAnimation.disabled = !${recorded};
        toggleAnimation.textContent = animationEnabled ? "Disable state animation" : "Enable state animation";
        toggleAnimation.setAttribute("aria-pressed", String(animationEnabled));
      };
      updateAnimation();
      toggleAnnotation?.addEventListener("click", () => {
        annotationVisible = !annotationVisible;
        updateAnnotation();
        draw();
      });
      toggleAnimation?.addEventListener("click", () => {
        animationEnabled = !animationEnabled;
        updateAnimation();
      });
      updateAnnotation();
      updateAnimation();
      let largeFont = false;
      toggleLargeFont?.addEventListener("click", () => {
        largeFont = !largeFont;
        document.body.classList.toggle("large-nstate-font", largeFont);
        toggleLargeFont.setAttribute("aria-pressed", String(largeFont));
        draw();
      });
      let junctionsVisible = false;
      toggleJunctions?.addEventListener("click", () => {
        junctionsVisible = !junctionsVisible;
        toggleJunctions.setAttribute("aria-pressed", String(junctionsVisible));
        draw();
      });
      function revealDiagramState(bits) {
        layoutNodes(bits);
        selectState(bits, false);
        const node = nodes.find(node => node?.bits === bits);
        if (!node) return false;
        changeView(() => showView(diagramZoom, node.x, node.y));
        viewport.scrollIntoView({block:"nearest"});
        return true;
      }
      findStateButton?.addEventListener("click", () => {
        const query = findState.value.trim().toLowerCase();
        if (!query) return;
        const labels = [...document.querySelectorAll("[data-state-row]:not([hidden]) [data-state-edit]")];
        const target = labels.find(button => button.dataset.stateEdit === query)
          ?? labels.find(button => button.textContent.toLowerCase().includes(query));
        if (!target) return;
        if (!revealDiagramState(target.dataset.stateEdit)) {
          target.scrollIntoView({block:"center"});
          target.focus();
        }
      });
      findState?.addEventListener("keydown", event => {
        if (event.key === "Enter") findStateButton?.click();
      });
      document.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.isComposing ||
            event.target.closest("input,textarea,button,[contenteditable]")) return;
        const key = event.key.toLowerCase();
        let button;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && viewport?.contains(event.target) &&
            !window.getSelection()?.toString() && (key === "c" || key === "v"))
          button = key === "c" ? copyStatesButton : pasteStatesButton;
        else if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && key === "s")
          button = editSequences;
        else if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && key === "f")
          button = fitSelectSet;
        else if (!event.altKey && !event.metaKey && !event.shiftKey && viewport && !fitting &&
                 ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          const distance = event.ctrlKey ? 160 : 48;
          const x = event.key === "ArrowLeft" ? -distance : event.key === "ArrowRight" ? distance : 0;
          const y = event.key === "ArrowUp" ? -distance : event.key === "ArrowDown" ? distance : 0;
          event.preventDefault();
          changeView(() => viewport.scrollBy(x, y));
          return;
        } else if (event.ctrlKey || event.metaKey || event.altKey) return;
        else if (key === "z") button = event.shiftKey ? zoomIn : zoomOut;
        else if (!event.shiftKey) {
          if (key === "f") button = zoomAll;
          if (key === "l") button = lastView;
          if (key === "x") button = toggleAnnotation;
          if (key === "a") {
            event.preventDefault();
            findState.focus();
          }
        }
        if (button && !button.disabled) {
          event.preventDefault();
          button.click();
        }
      });
      function selectState(bits, extend) {
        if (!extend) selected.clear();
        if (selected.has(bits)) selected.delete(bits);
        else selected.add(bits);
        updateSelection();
      }
      function updateSelection() {
        if (fitSelectSet) fitSelectSet.disabled = fitting || !nodes.some(node => node && selected.has(node.bits));
        if (partialButton) partialButton.disabled = !selected.size;
        if (copyStatesButton) copyStatesButton.disabled = !selected.size;
        if (cutButton) cutButton.disabled = !selected.size;
        for (const button of expandButtons) button.disabled = !selected.size;
        draw();
      }
      function draw() {
        const active = annotationVisible ? cursor.bits : undefined;
        current.textContent = "Cursor A · " + cursor.tick + " · " + (cursor.label || "unavailable") +
          (cursor.sampleTick === undefined ? "" : " · sampled at " + cursor.sampleTick);
        for (const node of transitionList.querySelectorAll("[data-state]")) {
          node.classList.toggle("active", node.dataset.state === active);
          node.classList.toggle("found", selected.has(node.dataset.state));
        }
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        const palette = getComputedStyle(document.body);
        const fg = palette.getPropertyValue("--vscode-foreground").trim();
        const accent = palette.getPropertyValue("--vscode-focusBorder").trim();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.lineWidth = 1.4;
        paths.length = 0;
        const transition = annotationVisible ? cursor.transition : undefined;
        const edges = [...diagram.edges];
        const fromIndex = nodes.findIndex(node => node && node.bits === transition?.from);
        const toIndex = nodes.findIndex(node => node && node.bits === transition?.to);
        let activeEdge = edges.findIndex(edge => edge.from === fromIndex && edge.to === toIndex);
        if (cursor.sampleTick !== undefined && activeEdge < 0 && fromIndex >= 0 && toIndex >= 0) {
          activeEdge = edges.length;
          edges.push({from:fromIndex, to:toIndex});
        }
        edges.forEach((edge, edgeIndex) => {
          const from = nodes[edge.from], to = nodes[edge.to];
          if (!from || !to) return;
          ctx.strokeStyle = edgeIndex === activeEdge ? accent : fg;
          ctx.lineWidth = edgeIndex === activeEdge ? 3 : 1.4;
          ctx.setLineDash(edge.rtlSource !== undefined && ${recorded} ? [5, 4] : []);
          if (edge.from === edge.to) {
            const curve = new Path2D();
            const side = from.y < 75 ? 1 : -1;
            const y = from.y + side * nodeHeight / 2;
            curve.moveTo(from.x + nodeWidth * 0.28, y);
            curve.bezierCurveTo(
              from.x + nodeWidth * 0.72,
              y + side * 54,
              from.x - nodeWidth * 0.72,
              y + side * 54,
              from.x - nodeWidth * 0.28,
              y,
            );
            ctx.stroke(curve);
            const arrowX = from.x - nodeWidth * 0.28;
            ctx.beginPath();
            ctx.moveTo(arrowX + 9, y - 4);
            ctx.lineTo(arrowX, y);
            ctx.lineTo(arrowX + 9, y + 4);
            ctx.stroke();
            paths.push({curve, from:from.bits, to:to.bits, tick:edge.tick, rtlSource:edge.rtlSource});
            return;
          }
          const dx = to.x - from.x, dy = to.y - from.y;
          const length = Math.hypot(dx, dy);
          const inset = Math.min(nodeWidth / 2 / Math.abs(dx), nodeHeight / 2 / Math.abs(dy), .42);
          const x = to.x - dx * inset, y = to.y - dy * inset;
          const cx = (from.x + to.x) / 2 - 22 * dy / length;
          const cy = (from.y + to.y) / 2 + 22 * dx / length;
          const curve = new Path2D();
          const startX = from.x + dx * inset, startY = from.y + dy * inset;
          curve.moveTo(startX, startY);
          curve.quadraticCurveTo(cx, cy, x, y);
          ctx.stroke(curve);
          const angle = Math.atan2(y - cy, x - cx);
          ctx.beginPath();
          ctx.moveTo(x - 9 * Math.cos(angle - .45), y - 9 * Math.sin(angle - .45));
          ctx.lineTo(x, y);
          ctx.lineTo(x - 9 * Math.cos(angle + .45), y - 9 * Math.sin(angle + .45));
          ctx.stroke();
          paths.push({curve, from:from.bits, to:to.bits, tick:edge.tick, rtlSource:edge.rtlSource});
          if (junctionsVisible) {
            ctx.fillStyle = accent;
            ctx.beginPath();
            ctx.arc((startX + 2 * cx + x) / 4, (startY + 2 * cy + y) / 4, 4, 0, 2 * Math.PI);
            ctx.fill();
          }
        });
        ctx.setLineDash([]);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = (largeFont ? "17px " : "13px ") + palette.fontFamily;
        for (const node of nodes) {
          if (!node) continue;
          ctx.fillStyle = palette.getPropertyValue("--vscode-editor-background").trim();
          const highlighted = node.bits === active || (cursor.sampleTick !== undefined && node.bits === transition?.from)
            || selected.has(node.bits);
          ctx.strokeStyle = highlighted ? accent : fg;
          ctx.lineWidth = highlighted ? 3 : 1;
          ctx.beginPath();
          ctx.roundRect(node.x - nodeWidth / 2, node.y - nodeHeight / 2, nodeWidth, nodeHeight, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = fg;
          ctx.fillText(node.label, node.x, node.y, nodeWidth - 10);
        }
      }
      if (objectRtl) addRtlTransitions(objectRtl);
      else if (members) refreshSubset();
      else {
        layoutNodes();
        draw();
      }
      function diagramPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return [(event.clientX - rect.left) * canvas.width / rect.width,
          (event.clientY - rect.top) * canvas.height / rect.height];
      }
      function nodeAt(x, y) {
        return nodes.find(node => node &&
          Math.abs(node.x - x) <= nodeWidth / 2 && Math.abs(node.y - y) <= nodeHeight / 2);
      }
      function pathAt(x, y) {
        const ctx = canvas.getContext("2d");
        ctx.lineWidth = 13;
        return paths.find(({curve}) => ctx.isPointInStroke(curve, x, y));
      }
      canvas?.addEventListener("contextmenu", event => {
        const [x, y] = diagramPoint(event);
        const node = nodeAt(x, y);
        const path = node ? undefined : pathAt(x, y);
        if (!node && !path) return;
        event.preventDefault();
        if (node) showObjectProperties(node.bits);
        else showObjectProperties(path.from, path.to);
      });
      function dragStates(event, bits) {
        if (!bits || !event.dataTransfer || !fullNodes.some(node => node.bits === bits)) {
          event.preventDefault();
          return;
        }
        const states = selected.has(bits) ? [...selected] : [bits];
        event.dataTransfer.effectAllowed = "copy";
        const payload = JSON.stringify({scope:fsmDragScope, signal:fsmDragSignal, states});
        event.dataTransfer.setData(fsmDragMime, payload);
        event.dataTransfer.setData("text/plain", fsmDragPrefix + payload);
      }
      canvas?.addEventListener("dragstart", event => dragStates(event, nodeAt(...diagramPoint(event))?.bits));
      document.getElementById("state-labels").addEventListener("dragstart", event =>
        dragStates(event, event.target.closest("[data-state-edit]")?.dataset.stateEdit));
      function addPartialStates(states) {
        const incoming = new Set(states);
        const added = fullNodes.filter(node => incoming.has(node.bits)).map(node => node.bits);
        if (added.length) changeSubset(new Set([...members, ...added]), added);
      }
      if (members && viewport) {
        viewport.addEventListener("dragover", event => {
          const types = event.dataTransfer?.types ?? [];
          if (!types.includes(fsmDragMime) && !types.includes("text/plain")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          viewport.classList.add("drop-target");
        });
        viewport.addEventListener("dragleave", event => {
          if (!viewport.contains(event.relatedTarget)) viewport.classList.remove("drop-target");
        });
        viewport.addEventListener("drop", event => {
          viewport.classList.remove("drop-target");
          const plain = event.dataTransfer?.getData("text/plain");
          const raw = event.dataTransfer?.getData(fsmDragMime) ||
            (plain?.startsWith(fsmDragPrefix) ? plain.slice(fsmDragPrefix.length) : undefined);
          if (!raw) return;
          event.preventDefault();
          try {
            const data = JSON.parse(raw);
            if (data?.scope === fsmDragScope && data.signal === fsmDragSignal && Array.isArray(data.states))
              addPartialStates(data.states);
          } catch {
            // A drop may carry data from another application.
          }
        });
      }
      canvas?.addEventListener("dblclick", event => {
        if (!members) return;
        const node = nodeAt(...diagramPoint(event));
        if (node) expandSubset("both", new Set([node.bits]));
      });
      canvas?.addEventListener("click", event => {
        const [x, y] = diagramPoint(event);
        const node = nodeAt(x, y);
        if (node) {
          viewport.focus({preventScroll:true});
          selectState(node.bits, event.ctrlKey || event.metaKey);
          return;
        }
        const path = pathAt(x, y);
        if (path?.tick !== undefined) host.postMessage({tick:path.tick});
        else if (path?.rtlSource !== undefined) host.postMessage({rtlSource:path.rtlSource});
      });
      document.addEventListener("click", event => {
        if (event.target.closest("[data-object-state]")) {
          showObjectProperties(event.target.closest("[data-state-row]").dataset.stateRow);
          return;
        }
        if (event.target.closest("[data-object-edge]")) {
          const {from, to} = event.target.closest("[data-from][data-to]").dataset;
          showObjectProperties(from, to);
          return;
        }
        const rename = event.target.closest("[data-state-edit]")?.dataset.stateEdit;
        if (rename !== undefined) {
          host.postMessage({rename});
          return;
        }
        const transitionCondition = event.target.closest("[data-transition-condition]")?.dataset.transitionCondition;
        if (transitionCondition !== undefined) {
          host.postMessage({transitionCondition});
          return;
        }
        const transition = event.target.closest("[data-transition]")?.dataset.transition;
        if (transition !== undefined) {
          host.postMessage({transition});
          return;
        }
        const transitionAction = event.target.closest("[data-transition-action]")?.dataset.transitionAction;
        if (transitionAction !== undefined) {
          host.postMessage({transitionAction});
          return;
        }
        const stateAction = event.target.closest("[data-state-action]")?.dataset.stateAction;
        if (stateAction !== undefined) {
          host.postMessage({stateAction});
          return;
        }
        const stateStep = event.target.closest("[data-state-step]")?.dataset.stateStep;
        if (stateStep !== undefined) {
          host.postMessage({stateStep});
          return;
        }
        if (event.target.closest("#add-state-signal")) {
          host.postMessage({addStateSignal: true});
          return;
        }
        if (event.target.closest("#edit-sequences")) {
          host.postMessage({editSequences: true, target: searchTarget.value});
          return;
        }
        if (event.target.closest("#state-clock")) {
          host.postMessage({editClock: true});
          return;
        }
        if (event.target.closest("#detect-delay")) {
          host.postMessage({detectDelay: true});
          return;
        }
        const search = event.target.closest("[data-search]")?.dataset.search;
        if (search !== undefined) {
          host.postMessage({search, target: searchTarget.value});
          return;
        }
        const tick = event.target.closest("button")?.dataset.tick;
        if (tick !== undefined) host.postMessage({tick});
      });
      window.addEventListener("message", ({data}) => {
        if (typeof data.fsmTransferStatus === "string" && transferStatus) {
          transferStatus.textContent = data.fsmTransferStatus;
          transferStatus.hidden = !data.fsmTransferStatus;
          return;
        }
        if (members && data.addPartialStates) {
          addPartialStates(data.addPartialStates);
          return;
        }
        if (data.analysisReport || typeof data.analysisStatus === "string") {
          analysisStatus.textContent = data.analysisStatus ?? "";
          analysisStatus.hidden = !data.analysisStatus;
          if (data.analysisReport) {
            analysis.hidden = false;
            renderAnalysis(data.analysisReport);
          }
          return;
        }
        if (data.rtl && rtlEvidence) {
          objectRtl = data.rtl;
          renderRtl(objectRtl);
          addRtlTransitions(objectRtl);
          renderObjectProperties();
          return;
        }
        if (data.fsmNetworkStatus) {
          const status = document.createElement("p");
          status.textContent = data.fsmNetworkStatus;
          network.replaceChildren(status);
          network.hidden = false;
          return;
        }
        if (data.fsmNetwork) {
          drawFsmNetwork(data.fsmNetwork);
          return;
        }
        if (data.fsmNetworkSamples) {
          updateFsmNetwork(data.fsmNetworkSamples);
          return;
        }
        if (typeof data.rtlStatus === "string" && rtlEvidence) {
          rtlEvidence.textContent = data.rtlStatus;
          renderObjectProperties();
          return;
        }
        if (data.searchSettings) {
          savedSequences = data.searchSettings.sequences;
          clock = data.searchSettings.clock;
          updateSearchTargets(data.searchSettings.target);
          updateAnimation();
          return;
        }
        if (typeof data.searchStatus === "string") {
          searchStatus.textContent = data.searchStatus;
          searchStatus.hidden = !data.searchStatus;
          return;
        }
        if (data.rename) {
          searchStates.set(data.rename, data.label);
          updateSearchTargets();
          for (const node of transitionList.querySelectorAll("[data-state]"))
            if (node.dataset.state === data.rename) node.textContent = data.label;
          const editor = document.querySelector('[data-state-edit="' + data.rename + '"]');
          if (editor) editor.textContent = data.label;
          const entry = fullNodes.find(state => state.bits === data.rename);
          if (entry) {
            entry.label = data.label;
            layoutNodes();
          }
          if (cursor.bits === data.rename) cursor.label = data.label;
          draw();
          renderObjectProperties();
          return;
        }
        if (data.transition) {
          (objectAnnotations.edges[data.transition] ??= {}).label = data.label;
          const editor = document.querySelector('[data-transition="' + data.transition + '"]');
          if (editor) editor.textContent = data.label ? "[" + data.label + "]" : "[edit]";
          renderObjectProperties();
          return;
        }
        if (data.transitionCondition) {
          (objectAnnotations.edges[data.transitionCondition] ??= {}).condition = data.condition;
          const editor = document.querySelector('[data-transition-condition="' + data.transitionCondition + '"]');
          if (editor) editor.textContent = data.condition ? "{" + data.condition + "}" : "{condition}";
          renderObjectProperties();
          return;
        }
        if (data.transitionAction) {
          (objectAnnotations.edges[data.transitionAction] ??= {}).action = data.action;
          const editor = document.querySelector('[data-transition-action="' + data.transitionAction + '"]');
          if (editor) editor.textContent = data.action ? data.action : "{action}";
          renderObjectProperties();
          return;
        }
        if (data.stateAction) {
          objectAnnotations.states[data.stateAction] = data.action;
          const editor = document.querySelector('[data-state-action="' + data.stateAction + '"]');
          if (editor) editor.textContent = data.action ? data.action : "{action}";
          renderObjectProperties();
          return;
        }
        cursor = data;
        draw();
      });
    </script></body></html>`;
  const allowed = new Set([
    ...result.matches.map(({ end }) => end),
    ...result.transitions.flatMap(({ occurrence, occurrences }) => occurrences ?? [occurrence]),
  ]);
  const controller = new AbortController();
  let descriptor: Awaited<ReturnType<typeof findSignal>> | undefined;
  async function stateSignal() {
    return descriptor ??= await findSignal(viewer.backend, result.signal, ".");
  }
  let last: WaveTick | undefined = initialSubset ? undefined : result.tick;
  let stepping = false;
  let reading = false;
  let editing = false;
  let rtlLoading = false;
  let openingLink = false;
  let rtl = result.rtl;
  let clock = result.clock;
  let analysisReport: FsmAnalysisReport | undefined;
  let priorReports: string[] = [];
  let analysisLoad: AbortController | undefined;
  const analysisTicks = new Set<string>();
  type MachineEdge = { from: string; to: string; tick?: string };
  type NetworkMachine = {
    signal: string; column: number;
    states: Record<string, string>; edges: MachineEdge[]; error?: string;
    descriptor?: Awaited<ReturnType<typeof findSignal>>; clock?: typeof clock;
  };
  let networkMachines: NetworkMachine[] | undefined;
  type NetworkLink = { from: number; to: number; path: FsmRtlEvidence["portLinks"][number]["path"] };
  let networkLinks: NetworkLink[] = [];
  let networkLoad: AbortController | undefined;
  let sequences = result.sequences ?? [];
  const settings = () => viewer.document.fsmViews?.find(entry => entry.signal === result.signal);
  function saveSettings(change: Partial<FsmView>) {
    viewer.document.fsmViews = [
      ...(viewer.document.fsmViews ?? []).filter(entry => entry.signal !== result.signal),
      { signal: result.signal, states: result.states, sequence: [], ...settings(), ...change },
    ];
    viewer.document.dirty = true;
  }
  function showSearchSettings(target?: string) {
    return panel.webview.postMessage({ searchSettings: { sequences, clock, target } });
  }
  async function setClock(next: typeof clock) {
    clock = next;
    last = undefined;
    saveSettings({ clock });
    await showSearchSettings();
  }
  async function configureClock() {
    const signal = await code.window.showInputBox({
      title: "nState clock signal", value: clock?.signal,
      prompt: "Enter the full waveform signal path. Leave empty to use state changes for stepping.",
    });
    if (signal === undefined || controller.signal.aborted || viewer.disposed) return;
    let next: typeof clock;
    if (signal.trim()) {
      const edge = await code.window.showQuickPick(["rising", "falling"] as const, { title: "nState clock edge" });
      if (!edge) return;
      const delay = await code.window.showInputBox({
        title: "nState state delay", value: clock?.delay ?? "0",
        prompt: "Enter the delay from the clock edge in waveform ticks.",
        validateInput: value => /^\d{1,20}$/.test(value) ? undefined : "Enter a nonnegative number of ticks.",
      });
      if (delay === undefined || controller.signal.aborted || viewer.disposed) return;
      next = readFsmClock({ signal: signal.trim(), edge, delay });
      await findFsmClockSignal(viewer, next!);
    }
    if (controller.signal.aborted || viewer.disposed) return;
    await setClock(next);
  }
  async function detectDelay() {
    if (!clock) return;
    const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    await panel.webview.postMessage({ searchStatus: "Detecting state delay…" });
    const detection = await detectFsmStateDelay(viewer, await stateSignal(), clock, operation);
    if (controller.signal.aborted || viewer.disposed) return;
    if (detection.status === "detected") await setClock({ ...clock, delay: detection.delay });
    const status = detection.status === "detected"
      ? "Detected " + detection.delay + " ticks across " + detection.observations + " state changes."
      : detection.status === "ambiguous"
        ? "No consistent delay. Conflicting state change at tick " + detection.tick + "."
        : "Need state changes on at least two separate clock cycles to detect delay.";
    await panel.webview.postMessage({ searchStatus: status });
  }
  async function configureSequences(target: unknown) {
    const operations = ["New sequence", "Modify sequence", "Delete sequence", "Delete all sequences"] as const;
    const action = await code.window.showQuickPick(sequences.length ? operations : [operations[0]],
      { title: "Edit nState Search Sequences" });
    if (!action || controller.signal.aborted || viewer.disposed) return;
    if (action === "Delete all sequences") {
      sequences = [];
      saveSettings({ sequences });
      await showSearchSettings();
      return;
    }
    const existing = action === "New sequence" ? undefined : await code.window.showQuickPick(
      sequences.map(entry => ({ label: entry.name, picked: target === "sequence:" + entry.name, entry })),
      { title: action, matchOnDescription: false },
    );
    if ((action !== "New sequence" && !existing) || controller.signal.aborted || viewer.disposed) return;
    const other = sequences.filter(entry => entry !== existing?.entry);
    let selection: string | undefined;
    if (action !== "Delete sequence") {
      const name = await code.window.showInputBox({
        title: "nState sequence name", value: existing?.label,
        validateInput: value => !value.trim() || value.length > 160 || /[\x00-\x1f]/.test(value)
          || other.some(entry => entry.name === value.trim()) ? "Enter a unique sequence name." : undefined,
      });
      if (name === undefined) return;
      const signal = await stateSignal();
      const expression = await code.window.showInputBox({
        title: "nState sequence states", value: existing?.entry.states.join(", "),
        prompt: "Separate states with commas. Use :N for an exact loop count or :* for one or more samples.",
        validateInput: value => {
          try {
            const states = value.split(",").map(field => field.trim());
            readFsmSequences([{ name: name.trim(), states }]);
            resolveFsmSequence(states, signal.width, names);
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        },
      });
      if (expression === undefined || controller.signal.aborted || viewer.disposed) return;
      const stages = resolveFsmSequence(expression.split(",").map(field => field.trim()), signal.width, names);
      const states = stages.map(({ bits, count }) => bits + (count === 1 ? "" : count === Infinity ? ":*" : ":" + count));
      other.push({ name: name.trim(), states });
      selection = "sequence:" + name.trim();
    }
    sequences = readFsmSequences(other)!;
    saveSettings({ sequences });
    await showSearchSettings(selection);
  }
  function machineSummary(machine: typeof result, evidence = machine.rtl) {
    const states = { ...evidence?.states, ...machine.states };
    const edges = new Map<string, MachineEdge>();
    for (const {from, to} of evidence?.candidates ?? []) edges.set(from + ">" + to, {from, to});
    for (const {from, to, occurrence} of machine.transitions) {
      states[from.bits] ??= from.label ?? from.bits;
      states[to.bits] ??= to.label ?? to.bits;
      edges.set(from.bits + ">" + to.bits, {from: from.bits, to: to.bits, tick: occurrence});
    }
    if (machine.current) states[machine.current.bits] ??= machine.current.label ?? machine.current.bits;
    return { states, edges: [...edges.values()] };
  }
  async function updateNetworkSamples(machines: NetworkMachine[], tick: string, bits: string | undefined, operation: AbortSignal) {
    const samples = await Promise.all(machines.map(async (machine, index) => {
      if (index === 0) return { index, tick, bits, error: machine.error, label: bits === undefined ? undefined : (machine.states[bits] ?? bits) };
      if (!machine.descriptor) return { index, tick, error: machine.error };
      try {
        const value = machine.clock
          ? (await fsmClockAnnotation(viewer, machine.descriptor, tick, machine.clock, operation))?.bits
          : (await orderedWaveEvents(viewer, machine.descriptor, tick, operation, false)).stable;
        return { index, tick, bits: value, label: value === undefined ? undefined : (machine.states[value] ?? value) };
      } catch (error) {
        return { index, tick, error: error instanceof Error ? error.message : String(error) };
      }
    }));
    if (!operation.aborted && networkMachines === machines && String(viewer.rtlCursor?.tick ?? result.tick) === tick)
      await panel.webview.postMessage({ fsmNetworkSamples: samples });
  }
  const timer = setInterval(async () => {
    const cursor = viewer.rtlCursor?.tick;
    if (
      !panel.visible ||
      viewer.disposed ||
      cursor === undefined ||
      String(cursor) === String(last) ||
      reading
    )
      return;
    last = cursor;
    reading = true;
    const currentClock = clock;
    try {
      if (!recorded) {
        if (networkMachines) await updateNetworkSamples(networkMachines, String(cursor), undefined, controller.signal);
        return;
      }
      const signal = await stateSignal();
      const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
      let bits: string | undefined;
      let transition: Awaited<ReturnType<typeof findStateTransition>>;
      let sampleTick: string | undefined;
      if (currentClock) {
        const sample = await fsmClockAnnotation(viewer, signal, String(cursor), currentClock, operation);
        bits = sample?.bits;
        transition = sample?.transition;
        sampleTick = sample?.tick;
      } else {
        const [{ stable }, active] = await Promise.all([
          orderedWaveEvents(viewer, signal, String(cursor), operation, false),
          findStateTransition(viewer, signal, String(cursor), "active", operation),
        ]);
        bits = stable;
        transition = active?.to === stable ? active : undefined;
      }
      if (!operation.aborted && viewer.rtlCursor?.tick === cursor && currentClock === clock) {
        await panel.webview.postMessage({
          tick: cursor,
          bits,
          label: bits === undefined ? undefined : (names.get(bits) ?? bits),
          transition,
          sampleTick,
        });
        if (networkMachines) await updateNetworkSamples(networkMachines, String(cursor), bits, operation);
      }
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      reading = false;
    }
  }, 200);
  async function openRtlSource(location: FsmRtlEvidence["candidates"][number]["source"] | undefined) {
    if (!location?.uri.startsWith("file:")) return;
    const { line, character } = location.range.start;
    const position = new code.Position(line, character);
    await code.window.showTextDocument(code.Uri.parse(location.uri), {
      selection: new code.Range(position, position), viewColumn: code.ViewColumn.Beside,
    });
  }
  const subscription = panel.webview.onDidReceiveMessage(async ({ tick, rename, transition, transitionCondition, transitionAction, stateAction, stateStep, addStateSignal, editClock, editSequences, detectDelay: detect, search, target, loadRtl, rtlSource, rtlInput, rtlOverride, rtlState, rtlAction, mode, rtlLink, rtlHop, showFsmNetwork, fsmMachine, fsmEdge, fsmOpen, fsmConnection, fsmHop, fsmAnalysis, analysisTick, openPartial, duplicateFsm, pickPartialStates, copyFsmStates, pasteFsmStates, savePartial, managePartial }) => {
    if (initialSubset && Array.isArray(savePartial)) {
      if (controller.signal.aborted || viewer.disposed) return;
      try {
        const members = new Set(savePartial);
        const states = diagramStates.filter(bits => members.has(bits));
        if (!states.length) return;
        const input = await code.window.showInputBox({ title: "Save Partial FSM", prompt: "Enter a view name", value: partialName,
          validateInput: value => !value.trim() || value.trim().length > 160 || /[\x00-\x1f]/.test(value)
            ? "Enter a name of up to 160 characters." : undefined });
        if (input === undefined || controller.signal.aborted || viewer.disposed) return;
        const name = input.trim();
        const partialViews = readFsmPartialViews([
          ...(settings()?.partialViews ?? []).filter(entry => entry.name !== name),
          {name, states, ...(rtl && {rtl: true})},
        ]);
        saveSettings({partialViews});
        partialName = name;
        panel.title = "Partial FSM · " + name + " · " + result.signal;
        await panel.webview.postMessage({fsmTransferStatus: "Saved " + name + " in the waveform project"});
      } catch (error) { if (!controller.signal.aborted) report(error); }
      return;
    }
    if (managePartial === true && diagram && !viewer.disposed) {
      try {
        const entries = settings()?.partialViews ?? [];
        if (!entries.length) {
          await panel.webview.postMessage({fsmTransferStatus: "No saved Partial FSMs for this signal"});
          return;
        }
        const items = entries.map(entry => ({label: entry.name, description: entry.states.length + " states", entry}));
        const picked = await code.window.showQuickPick(
          [...items, {label: "Delete a saved view…", entry: undefined}], {title: "Saved Partial FSMs"},
        );
        if (!picked || controller.signal.aborted || viewer.disposed) return;
        if (!picked.entry) {
          const remove = await code.window.showQuickPick(items, {title: "Delete a saved Partial FSM"});
          if (remove && !controller.signal.aborted && !viewer.disposed) saveSettings({
            partialViews: settings()?.partialViews?.filter(entry => entry.name !== remove.entry.name),
          });
          return;
        }
        const {name, states, rtl: restoreRtl} = picked.entry;
        let evidence = rtl;
        let notice = restoreRtl && !evidence && !queryRtl ? "RTL evidence is unavailable for " + name : "";
        if (restoreRtl && !evidence && queryRtl) {
          const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
          try {
            const signal = recorded ? await stateSignal() : undefined;
            evidence = await inspectFsmRtl(queryRtl, signal?.width, settings()?.states ?? result.states, operation);
          } catch (error) {
            notice = "Could not reload RTL for " + name + " · " + (error instanceof Error ? error.message : String(error));
          }
        }
        if (controller.signal.aborted || viewer.disposed) return;
        const count = showSavedPartialFsm(code, viewer, { ...result, states: { ...result.states, ...settings()?.states },
          clock, sequences, rtl: evidence }, picked.entry, report, queryRtl);
        if (count !== states.length)
          notice += (notice ? " · " : "") + "Available states in " + name + " · " + count + " of " + states.length;
        await panel.webview.postMessage({fsmTransferStatus: notice});
      } catch (error) { if (!controller.signal.aborted) report(error); }
      return;
    }
    if (Array.isArray(copyFsmStates)) {
      if (!diagram || viewer.disposed) return;
      const selection = new Set(copyFsmStates);
      const states = diagramStates.filter(bits => selection.has(bits));
      if (!states.length) return;
      transfer.copied = { signal: result.signal, states };
      await panel.webview.postMessage({fsmTransferStatus: states.length === 1 ? "Copied 1 state" : "Copied " + states.length + " states"});
      return;
    }
    if (pasteFsmStates === true) {
      if (!initialSubset || viewer.disposed) return;
      const copied = transfer.copied;
      if (copied?.signal === result.signal && copied.states.some(bits => diagramStates.includes(bits))) {
        await panel.webview.postMessage({fsmTransferStatus: ""});
        await panel.webview.postMessage({addPartialStates: copied.states});
      } else await panel.webview.postMessage({fsmTransferStatus: "Copy states from another view of this FSM first"});
      return;
    }
    if (Array.isArray(openPartial) || duplicateFsm === true) {
      if (!diagram || viewer.disposed) return;
      const subset = Array.isArray(openPartial) ? [...new Set(openPartial.filter(
        (bits): bits is string => typeof bits === "string" && diagramStates.includes(bits),
      ))] : undefined;
      if (subset && !subset.length && duplicateFsm !== true) return;
      // Preserve the original diagram's encodings so the new panel can expand
      // or restore states outside its initial subset.
      showStateGraph(code, viewer, { ...result, states: { ...result.states, ...settings()?.states },
        clock, sequences, rtl }, report, queryRtl, subset);
      return;
    }
    if (initialSubset && Array.isArray(pickPartialStates) && !viewer.disposed) {
      const included = new Set(pickPartialStates);
      const candidates = diagramStates.filter(bits => !included.has(bits))
        .map(bits => ({label: names.get(bits)!, description: bits, bits}));
      if (!candidates.length) return;
      try {
        const added = await code.window.showQuickPick(candidates, { canPickMany: true, title: "Add states to Partial FSM" });
        if (added?.length && !controller.signal.aborted)
          await panel.webview.postMessage({addPartialStates: added.map(item => item.bits)});
      } catch (error) { if (!controller.signal.aborted) report(error); }
      return;
    }
    if (fsmAnalysis === "generate" || fsmAnalysis === "import" || fsmAnalysis === "clear") {
      if (viewer.disposed || (!recorded && fsmAnalysis !== "generate")) return;
      analysisLoad?.abort();
      const load = analysisLoad = new AbortController();
      try {
        let inputs = fsmAnalysis === "clear" ? [] : priorReports;
        if (fsmAnalysis === "import") {
          const files = await code.window.showOpenDialog({ title: "Load FSM Analysis Reports",
            canSelectMany: true, filters: { "FSM Analysis Reports": ["json", "rpt", "txt"] } });
          if (!files?.length || load.signal.aborted || controller.signal.aborted) return;
          inputs = await Promise.all(files.map(async file => Buffer.from(await code.workspace.fs.readFile(file)).toString("utf8")));
        }
        const operation = AbortSignal.any([load.signal, controller.signal, AbortSignal.timeout(30000)]);
        operation.throwIfAborted();
        const currentRtl = rtl;
        const currentClock = clock;
        await panel.webview.postMessage({analysisStatus: "Reading state samples…"});
        const descriptor = recorded ? await stateSignal() : undefined;
        const reportLabels = settings()?.states ?? result.states;
        const current = await analyzeFsm(viewer, result.signal, descriptor,
          result.window, reportLabels, operation, currentClock, currentRtl);
        operation.throwIfAborted();
        const report = accumulateFsmReports(current, inputs, descriptor?.width ?? currentRtl?.width ?? 0);
        priorReports = inputs;
        analysisReport = report;
        analysisTicks.clear();
        for (const { tick } of [...report.states, ...report.transitions]) if (tick !== undefined) analysisTicks.add(tick);
        const annotations = settings()?.stateActions ?? result.stateActions;
        const stateActions = Object.fromEntries(report.states.map(({bits}) => [bits, [
          ...(annotations?.[bits] ? [annotations[bits]] : []),
          ...(currentRtl?.stateActions[bits]?.map(action => action.text ?? action.signal) ?? []),
        ]]));
        const candidates = currentRtl?.candidates.map(candidate => [
          candidate.hold && candidate.hold + " hold", rtlCondition(candidate.conditions),
          ...(candidate.overriddenBy?.map(write => "Overridden when " + (rtlCondition(write.conditions) || "unconditional")) ?? []),
          ...(candidate.actions?.map(action => action.text ?? action.signal) ?? []),
        ].filter(Boolean).join(" · ") || "Unconditional RTL candidate") ?? [];
        const actions = [...Object.values(currentRtl?.stateActions ?? {}).flat(),
          ...(currentRtl?.candidates.flatMap(candidate => candidate.actions ?? []) ?? [])];
        const outputs = [...new Set(actions.flatMap(action => [action.signal, ...action.outputConnections]))];
        await panel.webview.postMessage({analysisReport: {
          ...report, rtl: currentRtl && { next: currentRtl.next, controls: currentRtl.controls, triggers: currentRtl.triggers },
          candidates, outputs, stateActions,
        }});
      } catch (error) {
        if (!controller.signal.aborted && !load.signal.aborted)
          await panel.webview.postMessage({analysisStatus: error instanceof Error ? error.message : String(error)});
      }
      return;
    }
    if (fsmAnalysis === "save") {
      const snapshot = analysisReport;
      if (!snapshot || viewer.disposed) return;
      try {
        const uri = await code.window.showSaveDialog({ title: "Save FSM Analysis Report", filters: { JSON: ["json"] } });
        if (uri) await code.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(snapshot, null, 2) + "\n"));
      } catch (error) { if (!controller.signal.aborted) report(error); }
      return;
    }
    if (typeof showFsmNetwork === "boolean") {
      networkLoad?.abort();
      networkMachines = undefined;
      networkLinks = [];
      if (!showFsmNetwork || !rtl?.portLinks.length || !queryRtl || viewer.disposed) return;
      const load = networkLoad = new AbortController();
      const operation = AbortSignal.any([controller.signal, load.signal, AbortSignal.timeout(30000)]);
      const anchor = String(viewer.rtlCursor?.tick ?? result.tick);
      const machines: NetworkMachine[] = [{signal: result.signal, column: 0, ...machineSummary(result, rtl),
        ...(!recorded && {error: "State signal is not recorded"})}];
      const linksByMachine = [rtl.portLinks];
      const indexes = new Map([[result.signal, 0]]);
      const connections = new Map<string, NetworkLink>();
      await panel.webview.postMessage({fsmNetworkStatus: "Tracing connected state machines…"});
      for (let index = 0; index < machines.length && !operation.aborted; index++) {
        for (const {signal, direction, path} of linksByMachine[index]) {
          if (operation.aborted) break;
          let other = indexes.get(signal);
          if (other === undefined) {
            other = machines.length;
            indexes.set(signal, other);
            const column = machines[index].column + (direction === "upstream" ? -1 : 1);
            const next: NetworkMachine = {signal, column, states: {}, edges: []};
            machines.push(next);
            linksByMachine.push([]);
            try {
              const saved = viewer.document.fsmViews?.find(entry => entry.signal === signal);
              const query: FsmRtlQuery = (abort, side) => queryRtl(abort, side, signal);
              const machine = await inspectStateMachine(viewer, { ...saved, signal, tick: anchor }, operation, query);
              Object.assign(next, machineSummary(machine), {clock: machine.clock});
              if (machine.recorded === false) next.error = "State signal is not recorded";
              else next.descriptor = await findExactSignal(viewer.backend, signal);
              linksByMachine[other] = machine.rtl?.portLinks ?? [];
            } catch (error) {
              next.error = error instanceof Error ? error.message : String(error);
            }
          }
          const [from, to] = direction === "upstream" ? [other, index] : [index, other];
          if (from !== to && !connections.has(from + ">" + to)) connections.set(from + ">" + to, {from, to, path});
        }
      }
      if (load.signal.aborted || controller.signal.aborted || viewer.disposed) return;
      networkMachines = machines;
      networkLinks = [...connections.values()];
      await panel.webview.postMessage({fsmNetwork: {
        machines: machines.map(({signal, column, states, edges, error}) => ({signal, column, states, edges, error})),
        links: networkLinks.map(({from, to, path}) => ({from, to, path: path.map(({from, to}) => ({from, to}))})),
        incomplete: operation.aborted || machines.some(machine => machine.error && Object.keys(machine.states).length === 0),
      }});
      last = undefined;
      return;
    }
    if (Number.isSafeInteger(fsmMachine) && Number.isSafeInteger(fsmEdge)) {
      const destination = networkMachines?.[fsmMachine]?.edges[fsmEdge]?.tick;
      if (destination && !viewer.disposed) {
        try { await editWaveView(viewer, { action: "cursor", tick: destination, reveal: true }, controller.signal); }
        catch (error) { if (!controller.signal.aborted) report(error); }
      }
      return;
    }
    if (loadRtl === true && queryRtl && !rtlLoading && !viewer.disposed) {
      rtlLoading = true;
      try {
        const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        await panel.webview.postMessage({ rtlStatus: "Reading RTL trace…" });
        const signal = recorded ? await stateSignal() : undefined;
        const labels = settings()?.states ?? result.states;
        rtl = await inspectFsmRtl(queryRtl, signal?.width, labels, operation);
        operation.throwIfAborted();
        for (const [bits, label] of Object.entries(rtl.states)) {
          if (names.has(bits)) continue;
          names.set(bits, label);
          diagramStates.push(bits);
        }
        await panel.webview.postMessage({ rtl: rtlPayload(rtl) });
      } catch (error) {
        if (!controller.signal.aborted) await panel.webview.postMessage({
          rtlStatus: error instanceof Error ? error.message : String(error),
        });
      } finally {
        rtlLoading = false;
      }
      return;
    }
    if (Number.isSafeInteger(fsmConnection) && Number.isSafeInteger(fsmHop)) {
      try { await openRtlSource(networkLinks[fsmConnection]?.path[fsmHop]?.source); }
      catch (error) { if (!controller.signal.aborted) report(error); }
      return;
    }
    if ((Number.isSafeInteger(rtlLink) || Number.isSafeInteger(fsmOpen)) && queryRtl && !viewer.disposed) {
      const link = rtl?.portLinks[rtlLink];
      if (Number.isSafeInteger(rtlHop)) {
        try { await openRtlSource(link?.path[rtlHop]?.source); }
        catch (error) { if (!controller.signal.aborted) report(error); }
        return;
      }
      const signal = link?.signal ?? networkMachines?.[fsmOpen]?.signal;
      if (!signal) return;
      if (openingLink) return;
      openingLink = true;
      try {
        const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        const saved = viewer.document.fsmViews?.find(entry => entry.signal === signal);
        const query: FsmRtlQuery = (request, direction, target = signal) => queryRtl(request, direction, target);
        const linked = await inspectStateMachine(viewer, { ...saved, signal,
          tick: String(viewer.rtlCursor?.tick ?? result.tick) }, operation, query);
        if (!viewer.disposed && !operation.aborted) showStateGraph(code, viewer, linked, report, query);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      } finally {
        openingLink = false;
      }
      return;
    }
    if (Number.isSafeInteger(rtlSource) || Number.isSafeInteger(rtlInput) || Number.isSafeInteger(rtlAction)) {
      if (viewer.disposed || !rtl) return;
      try {
        const candidate = rtl.candidates[rtlSource];
        const action = Number.isSafeInteger(rtlAction) ? (typeof rtlState === "string" && /^[01xz]+$/.test(rtlState)
          ? rtl.stateActions[rtlState]?.[rtlAction] : candidate?.actions?.[rtlAction]) : undefined;
        const location = Number.isSafeInteger(rtlAction) ? (mode === "source" ? action?.source : undefined)
          : rtlOverride === undefined ? candidate?.source
          : Number.isSafeInteger(rtlOverride) ? candidate?.overriddenBy?.[rtlOverride]?.source : undefined;
        await openRtlSource(location);
        const signal = Number.isSafeInteger(rtlAction) ? (mode === "waveform" ? action?.signal : undefined)
          : rtl.controls[rtlInput];
        if (signal) await editWaveView(viewer, { action: "add", signals: [signal] }, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      }
      return;
    }
    if (editClock === true || editSequences === true || detect === true) {
      if (viewer.disposed || editing || stepping) return;
      editing = true;
      try {
        if (editClock === true) await configureClock();
        else if (detect === true) await detectDelay();
        else await configureSequences(target);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      } finally {
        editing = false;
      }
      return;
    }
    if (typeof rename === "string") {
      if (!names.has(rename) || viewer.disposed) return;
      const current = names.get(rename)!;
      const label = await code.window.showInputBox({
        title: "Rename nState state",
        prompt: "Enter a label for state " + rename + ".",
        value: current,
        validateInput: (value) =>
          !value.trim() || value.length > 256 || /[\x00-\x1f]/.test(value)
            ? "Enter a non-empty label of at most 256 characters."
            : undefined,
      });
      if (label === undefined || viewer.disposed) return;
      const states = Object.fromEntries(names);
      states[rename] = label.trim();
      saveSettings({ states });
      names.set(rename, label.trim());
      await panel.webview.postMessage({ rename, label: label.trim() });
      return;
    }
    if (typeof transition === "string") {
      if (!/^[01xz]+>[01xz]+$/i.test(transition) || viewer.disposed) return;
      const existing = viewer.document.fsmViews?.find((entry) => entry.signal === result.signal);
      const current = existing?.transitionLabels?.[transition] ?? "";
      const label = await code.window.showInputBox({
        title: "Edit nState transition label",
        prompt: "Leave empty to clear the label for " + transition + ".",
        value: current,
        validateInput: (value) =>
          value.length > 256 || /[\x00-\x1f]/.test(value)
            ? "Enter at most 256 characters on one line."
            : undefined,
      });
      if (label === undefined || viewer.disposed) return;
      const transitionLabels = { ...(existing?.transitionLabels ?? {}) };
      if (label.trim()) transitionLabels[transition] = label.trim();
      else delete transitionLabels[transition];
      saveSettings({ transitionLabels });
      await panel.webview.postMessage({ transition, label: label.trim() });
      return;
    }
    if (typeof transitionCondition === "string") {
      if (!/^[01xz]+>[01xz]+$/i.test(transitionCondition) || viewer.disposed) return;
      const existing = viewer.document.fsmViews?.find((entry) => entry.signal === result.signal);
      const current = existing?.transitionConditions?.[transitionCondition] ?? "";
      const condition = await code.window.showInputBox({
        title: "Edit nState transition condition",
        prompt: "Leave empty to clear the condition for " + transitionCondition + ".",
        value: current,
        validateInput: (value) =>
          value.length > 4096 || /[\x00-\x1f]/.test(value)
            ? "Enter at most 4096 characters on one line."
            : undefined,
      });
      if (condition === undefined || viewer.disposed) return;
      const transitionConditions = { ...(existing?.transitionConditions ?? {}) };
      if (condition.trim()) transitionConditions[transitionCondition] = condition.trim();
      else delete transitionConditions[transitionCondition];
      saveSettings({ transitionConditions });
      await panel.webview.postMessage({ transitionCondition, condition: condition.trim() });
      return;
    }
    if (typeof transitionAction === "string") {
      if (!/^[01xz]+>[01xz]+$/i.test(transitionAction) || viewer.disposed) return;
      const existing = viewer.document.fsmViews?.find((entry) => entry.signal === result.signal);
      const current = existing?.transitionActions?.[transitionAction] ?? "";
      const action = await code.window.showInputBox({
        title: "Edit nState transition action",
        prompt: "Leave empty to clear the action for " + transitionAction + ".",
        value: current,
        validateInput: (value) =>
          value.length > 4096 || /[\x00-\x1f]/.test(value)
            ? "Enter at most 4096 characters on one line."
            : undefined,
      });
      if (action === undefined || viewer.disposed) return;
      const transitionActions = { ...(existing?.transitionActions ?? {}) };
      if (action.trim()) transitionActions[transitionAction] = action.trim();
      else delete transitionActions[transitionAction];
      saveSettings({ transitionActions });
      await panel.webview.postMessage({ transitionAction, action: action.trim() });
      return;
    }
    if (typeof stateAction === "string") {
      if (!/^[01xz]+$/i.test(stateAction) || viewer.disposed) return;
      const existing = viewer.document.fsmViews?.find((entry) => entry.signal === result.signal);
      const current = existing?.stateActions?.[stateAction] ?? "";
      const action = await code.window.showInputBox({
        title: "Edit nState state action",
        prompt: "Leave empty to clear the action for state " + stateAction + ".",
        value: current,
        validateInput: (value) =>
          value.length > 4096 || /[\x00-\x1f]/.test(value)
            ? "Enter at most 4096 characters on one line."
            : undefined,
      });
      if (action === undefined || viewer.disposed) return;
      const stateActions = { ...(existing?.stateActions ?? {}) };
      if (action.trim()) stateActions[stateAction] = action.trim();
      else delete stateActions[stateAction];
      saveSettings({ stateActions });
      await panel.webview.postMessage({ stateAction, action: action.trim() });
      return;
    }
    const direction = search ?? stateStep;
    if (direction === "previous" || direction === "next") {
      if (viewer.disposed || stepping || editing) return;
      const current = String(viewer.rtlCursor?.tick ?? result.tick);
      stepping = true;
      try {
        const operation = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
        const signal = await stateSignal();
        let destination: string | undefined;
        if (search !== undefined) {
          if (typeof target !== "string") return;
          const sequence = target.startsWith("sequence:") ? sequences.find(entry => entry.name === target.slice(9))?.states
            : target.startsWith("state:") && names.has(target.slice(6)) ? [target.slice(6)] : undefined;
          if (!sequence) return;
          const match = await findFsmSequence(viewer, signal, current, direction, sequence, names, operation, clock);
          destination = match?.end;
          if (!viewer.disposed && String(viewer.rtlCursor?.tick ?? result.tick) === current) {
            await panel.webview.postMessage({ searchStatus: match
              ? "Match at ticks " + match.start + "–" + match.end : "No match in this direction." });
          }
        } else {
          destination = clock ? await findFsmSample(viewer, signal, current, direction, clock, operation)
            : (await findStateTransition(viewer, signal, current, direction, operation))?.tick;
        }
        if (!destination || viewer.disposed || String(viewer.rtlCursor?.tick ?? result.tick) !== current) return;
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await editWaveView(viewer, { action: "cursor", tick: destination, reveal: true }, operation);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      } finally {
        stepping = false;
      }
      return;
    }
    if (addStateSignal === true) {
      if (viewer.disposed) return;
      try {
        const signals = [...new Set([result.signal, ...(clock ? [clock.signal] : [])])];
        await editWaveView(viewer, { action: "add", signals }, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      }
      return;
    }
    if (typeof analysisTick === "string") {
      if (!analysisTicks.has(analysisTick)) return;
      tick = analysisTick;
    } else if (!allowed.has(tick)) return;
    if (viewer.disposed) return;
    try {
      viewer.panel.reveal(viewer.panel.viewColumn, true);
      await editWaveView(
        viewer,
        { action: "cursor", tick, reveal: true },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    }
  });
  panel.onDidDispose(() => {
    controller.abort();
    clearInterval(timer);
    subscription.dispose();
  });
}
