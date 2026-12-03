// SPDX-License-Identifier: MPL-2.0

import type { WaveTick } from "./shared/wave-tick";
import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import type { Viewer } from "./viewer";
import type { inspectStateMachine } from "./wave-fsm";
import { orderedWaveEvents } from "./wave-find-event";
import { editWaveView } from "./wave-view-tools";
import type { ReportError } from "./wave-extension-types";

export function showStateGraph(
  code: typeof vscode,
  viewer: Viewer,
  result: Awaited<ReturnType<typeof inspectStateMachine>>,
  report: ReportError,
) {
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
          "<li>" +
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
          "</li>"
        );
      },
    )
    .join("");
  const stateLabels = [...names.entries()]
    .map(
      ([bits, label]) =>
        '<li><button type="button" class="state-edit" data-state-edit="' +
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
        "</li>",
    )
    .join("");
  const sequences = result.matches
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
  const diagramStateLimit = 256;
  const diagram =
    diagramStates.length > 1 && diagramStates.length <= diagramStateLimit
      ? {
          states: diagramStates.map((bits) => ({
            bits,
            label: names.get(bits)!,
          })),
          edges: result.transitions.map(({ from, to, occurrence }) => ({
            from: diagramStates.indexOf(from.bits),
            to: diagramStates.indexOf(to.bits),
            tick: occurrence,
          })),
        }
      : undefined;
  const grid = diagram !== undefined && diagram.states.length > 24;
  const columns = grid ? Math.ceil(Math.sqrt(diagram!.states.length)) : 1;
  const rows = grid ? Math.ceil(diagram!.states.length / columns) : 1;
  const diagramWidth = grid ? Math.max(1100, columns * 135 + 160) : 760;
  const diagramHeight = grid ? Math.max(700, rows * 75 + 100) : 480;
  const diagramOmitted = diagramStates.length > diagramStateLimit;
  const panel = code.window.createWebviewPanel(
    "waveWorkbench.stateGraph",
    result.signal,
    code.ViewColumn.Beside,
    {
      enableScripts: true,
    },
  );
  const nonce = randomBytes(16).toString("hex");
  panel.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { padding:1.2rem; color:var(--vscode-foreground); }
      ul { list-style:none; padding:0; }
      li { padding:.35rem 0; }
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
      body.large-nstate-font canvas { image-rendering:auto; }
      body.hide-transition-conditions .transition-condition-edit { visibility:hidden; }
      body.hide-transition-actions .transition-action-edit { visibility:hidden; }
      body.hide-state-actions .state-action-edit { visibility:hidden; }
      #diagram-scroll { max-width:100%; overflow:auto; }
      canvas { display:block; height:auto; cursor:pointer; color:var(--vscode-foreground); }
    </style></head><body>
    <h2>${escape(result.signal)}</h2>
    <p><button type="button" id="toggle-annotation" aria-pressed="true">Hide active annotation</button> <button type="button" id="toggle-animation" aria-pressed="true">Disable state animation</button></p>
    <p><button type="button" id="toggle-large-font" aria-pressed="false">Large Font</button></p>
    <p><button type="button" id="toggle-junctions" aria-pressed="false">Junction</button> <button type="button" id="fit-select-set">Fit Select Set</button></p>
    <p id="current" aria-live="polite">Cursor A · ${result.tick} · ${escape(result.current?.label ?? result.current?.bits ?? "unavailable")}</p>
    <p><label for="find-state">Find State</label> <input id="find-state" type="search" placeholder="state name or bits"><button type="button" id="find-state-button">Find</button></p>
    <p><button type="button" data-state-step="previous">Previous State</button> <button type="button" data-state-step="next">Next State</button></p>
    <p><button type="button" id="add-state-signal">Add State Signal to Waveform</button></p>
    <p><button type="button" id="toggle-conditions" aria-pressed="true">Hide transition conditions</button></p>
    <p><button type="button" id="toggle-transition-actions" aria-pressed="true">Hide transition actions</button></p>
    <p><button type="button" id="toggle-state-actions" aria-pressed="true">Hide state actions</button></p>
    <p id="diagram-tools">Diagram <button type="button" id="zoom-in">Zoom In</button> <button type="button" id="zoom-out">Zoom Out</button> <button type="button" id="zoom-all">Zoom All</button></p>
    ${diagram ? '<div id="diagram-scroll"><canvas id="diagram" width="' + diagramWidth + '" height="' + diagramHeight + '" aria-label="State transition diagram. The list below has the same transitions."></canvas></div>' : ""}
    ${diagramOmitted ? "<p>State graph omitted above 256 states. The transition list remains available.</p>" : ""}
    <h3>State labels</h3><ul id="state-labels">${stateLabels}</ul>
    <h3>State transitions</h3><ul>${edges}</ul>
    ${sequences ? "<h3>Sequence matches</h3><ul>" + sequences + "</ul>" : ""}
    ${result.transitionTruncated ? "<p>Transition result limit reached.</p>" : ""}
    ${result.sequenceTruncated ? "<p>Sequence match limit reached.</p>" : ""}
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const states = Array.from(document.querySelectorAll("[data-state]"));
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
      const toggleLargeFont = document.getElementById("toggle-large-font");
      const toggleJunctions = document.getElementById("toggle-junctions");
      const fitSelectSet = document.getElementById("fit-select-set");
      const zoomIn = document.getElementById("zoom-in");
      const zoomOut = document.getElementById("zoom-out");
      const zoomAll = document.getElementById("zoom-all");
      const diagram = ${JSON.stringify(diagram ?? null).replace(/</g, "\\u003c")};
      const paths = [];
      let diagramZoom = 1;
      function applyZoom() {
        if (!canvas) return;
        canvas.style.width = Math.round(canvas.width * diagramZoom) + "px";
        canvas.style.height = Math.round(canvas.height * diagramZoom) + "px";
      }
      zoomIn?.addEventListener("click", () => {
        diagramZoom = Math.min(4, diagramZoom * 2);
        applyZoom();
      });
      zoomOut?.addEventListener("click", () => {
        diagramZoom = Math.max(.25, diagramZoom / 2);
        applyZoom();
      });
      zoomAll?.addEventListener("click", () => {
        diagramZoom = 1;
        applyZoom();
      });
      applyZoom();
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
      let annotationVisible = true;
      let animationEnabled = true;
      const updateAnnotation = () => {
        document.body.classList.toggle("hide-active-annotation", !annotationVisible);
        toggleAnnotation.textContent = annotationVisible ? "Hide active annotation" : "Show active annotation";
        toggleAnnotation.setAttribute("aria-pressed", String(annotationVisible));
      };
      const updateAnimation = () => {
        for (const button of stateSteps) button.disabled = !animationEnabled;
        toggleAnimation.textContent = animationEnabled ? "Disable state animation" : "Enable state animation";
        toggleAnimation.setAttribute("aria-pressed", String(animationEnabled));
      };
      toggleAnnotation?.addEventListener("click", () => {
        annotationVisible = !annotationVisible;
        updateAnnotation();
        draw(annotationVisible ? ${JSON.stringify(result.current?.bits ?? null)} : null, ${JSON.stringify(result.tick)});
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
      });
      let junctionsVisible = false;
      toggleJunctions?.addEventListener("click", () => {
        junctionsVisible = !junctionsVisible;
        toggleJunctions.setAttribute("aria-pressed", String(junctionsVisible));
        draw(annotationVisible ? ${JSON.stringify(result.current?.bits ?? null)} : null, ${JSON.stringify(result.tick)});
      });
      fitSelectSet?.addEventListener("click", () => {
        document.querySelector("span.active")?.scrollIntoView({behavior: "smooth", block: "center", inline: "center"});
      });
      findStateButton?.addEventListener("click", () => {
        const query = findState.value.trim().toLowerCase();
        if (!query) return;
        const target = [...document.querySelectorAll("[data-state-edit]")].find(button =>
          button.textContent.toLowerCase().includes(query) || button.dataset.stateEdit.toLowerCase() === query);
        target?.scrollIntoView({behavior: "smooth", block: "center"});
        target?.focus();
      });
      findState?.addEventListener("keydown", event => {
        if (event.key === "Enter") findStateButton?.click();
      });
      function draw(active, atTick) {
        for (const node of states) node.classList.toggle("active", node.dataset.state === active);
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        const palette = getComputedStyle(document.body);
        const fg = palette.getPropertyValue("--vscode-foreground").trim();
        const accent = palette.getPropertyValue("--vscode-focusBorder").trim();
        const nodeWidth = 116, nodeHeight = 30;
        const grid = diagram.states.length > 24;
        const columns = Math.ceil(Math.sqrt(diagram.states.length));
        const nodes = diagram.states.map((entry, index) => {
          if (grid) {
            const column = index % columns;
            const row = Math.floor(index / columns);
            return {...entry, x:80 + column * 135, y:50 + row * 75};
          }
          const angle = 2 * Math.PI * index / diagram.states.length - Math.PI / 2;
          return {...entry, x:380 + 278 * Math.cos(angle), y:240 + 198 * Math.sin(angle)};
        });
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.lineWidth = 1.4;
        paths.length = 0;
        const activeEdge = atTick === undefined ? -1 : diagram.edges.reduce((best, edge, index) =>
          BigInt(edge.tick) <= BigInt(atTick) && (best < 0 || BigInt(edge.tick) > BigInt(diagram.edges[best].tick))
            ? index : best, -1);
        diagram.edges.forEach((edge, edgeIndex) => {
          const from = nodes[edge.from], to = nodes[edge.to];
          if (edge.from === edge.to) {
            const curve = new Path2D();
            const top = from.y - nodeHeight / 2;
            curve.moveTo(from.x + nodeWidth * 0.28, top);
            curve.bezierCurveTo(
              from.x + nodeWidth * 0.72,
              top - 54,
              from.x - nodeWidth * 0.72,
              top - 54,
              from.x - nodeWidth * 0.28,
              top,
            );
            ctx.strokeStyle = edgeIndex === activeEdge || from.bits === active ? accent : fg;
            ctx.stroke(curve);
            const arrowX = from.x - nodeWidth * 0.28;
            const arrowY = top;
            ctx.beginPath();
            ctx.moveTo(arrowX + 9, arrowY - 4);
            ctx.lineTo(arrowX, arrowY);
            ctx.lineTo(arrowX + 9, arrowY + 4);
            ctx.stroke();
            paths.push({ curve, tick: edge.tick });
            return;
          }
          const dx = to.x - from.x, dy = to.y - from.y;
          const length = Math.hypot(dx, dy);
          const inset = Math.min(nodeWidth / 2 / Math.abs(dx), nodeHeight / 2 / Math.abs(dy), .42);
          const x = to.x - dx * inset, y = to.y - dy * inset;
          const cx = (from.x + to.x) / 2 - 22 * dy / length;
          const cy = (from.y + to.y) / 2 + 22 * dx / length;
          const curve = new Path2D();
          curve.moveTo(from.x + dx * inset, from.y + dy * inset);
          curve.quadraticCurveTo(cx, cy, x, y);
          ctx.strokeStyle = edgeIndex === activeEdge || from.bits === active ? accent : fg;
          ctx.stroke(curve);
          const angle = Math.atan2(y - cy, x - cx);
          ctx.beginPath();
          ctx.moveTo(x - 9 * Math.cos(angle - .45), y - 9 * Math.sin(angle - .45));
          ctx.lineTo(x, y);
          ctx.lineTo(x - 9 * Math.cos(angle + .45), y - 9 * Math.sin(angle + .45));
          ctx.stroke();
          paths.push({curve, tick:edge.tick});
          if (junctionsVisible) {
            ctx.fillStyle = accent;
            ctx.beginPath();
            ctx.arc((from.x + to.x) / 2, (from.y + to.y) / 2, 4, 0, 2 * Math.PI);
            ctx.fill();
          }
        });
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "13px " + palette.fontFamily;
        for (const node of nodes) {
          ctx.fillStyle = palette.getPropertyValue("--vscode-editor-background").trim();
          ctx.strokeStyle = node.bits === active ? accent : fg;
          ctx.lineWidth = node.bits === active ? 3 : 1;
          ctx.beginPath();
          ctx.roundRect(node.x - nodeWidth / 2, node.y - nodeHeight / 2, nodeWidth, nodeHeight, 5);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = fg;
          ctx.fillText(node.label, node.x, node.y, nodeWidth - 10);
        }
      }
      draw(${JSON.stringify(result.current?.bits ?? null)}, ${JSON.stringify(result.tick)});
      canvas?.addEventListener("click", event => {
        const ctx = canvas.getContext("2d");
        const rect = canvas.getBoundingClientRect();
        const x = (event.clientX - rect.left) * canvas.width / rect.width;
        const y = (event.clientY - rect.top) * canvas.height / rect.height;
        ctx.lineWidth = 13;
        const path = paths.find(({curve}) => ctx.isPointInStroke(curve, x, y));
        if (path) host.postMessage({tick:path.tick});
      });
      document.addEventListener("click", event => {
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
        const tick = event.target.closest("button")?.dataset.tick;
        if (tick !== undefined) host.postMessage({tick});
      });
      window.addEventListener("message", ({data}) => {
        if (data.rename) {
          for (const node of states)
            if (node.dataset.state === data.rename) node.textContent = data.label;
          const editor = document.querySelector('[data-state-edit="' + data.rename + '"]');
          if (editor) editor.textContent = data.label;
          const entry = diagram?.states?.find(state => state.bits === data.rename);
          if (entry) entry.label = data.label;
          draw(data.bits, data.tick);
          return;
        }
        if (data.transition) {
          const editor = document.querySelector('[data-transition="' + data.transition + '"]');
          if (editor) editor.textContent = data.label ? "[" + data.label + "]" : "[edit]";
          return;
        }
        if (data.transitionCondition) {
          const editor = document.querySelector('[data-transition-condition="' + data.transitionCondition + '"]');
          if (editor) editor.textContent = data.condition ? "{" + data.condition + "}" : "{condition}";
          return;
        }
        if (data.transitionAction) {
          const editor = document.querySelector('[data-transition-action="' + data.transitionAction + '"]');
          if (editor) editor.textContent = data.action ? data.action : "{action}";
          return;
        }
        if (data.stateAction) {
          const editor = document.querySelector('[data-state-action="' + data.stateAction + '"]');
          if (editor) editor.textContent = data.action ? data.action : "{action}";
          return;
        }
        if (!annotationVisible) return;
        current.textContent = "Cursor A · " + data.tick + " · " + (data.label || "unavailable");
        draw(data.bits, data.tick);
      });
    </script></body></html>`;
  const allowed = new Set([
    ...result.matches.map(({ end }) => end),
    ...result.transitions.flatMap(({ occurrence, occurrences }) => occurrences ?? [occurrence]),
  ]);
  const controller = new AbortController();
  let last: WaveTick | undefined;
  let reading = false;
  const timer = setInterval(async () => {
    const cursor = viewer.rtlCursor?.tick;
    if (
      !panel.visible ||
      viewer.disposed ||
      cursor === undefined ||
      cursor === last ||
      reading
    )
      return;
    last = cursor;
    reading = true;
    try {
      const { stable } = await orderedWaveEvents(
        viewer,
        result.signal,
        String(cursor),
        controller.signal,
        false,
      );
      if (!controller.signal.aborted)
        await panel.webview.postMessage({
          tick: cursor,
          bits: stable,
          label:
            stable === undefined ? undefined : (names.get(stable) ?? stable),
        });
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      reading = false;
    }
  }, 200);
  const subscription = panel.webview.onDidReceiveMessage(async ({ tick, rename, transition, transitionCondition, transitionAction, stateAction, stateStep, addStateSignal }) => {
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
      const signal = result.signal;
      const existing = viewer.document.fsmViews?.find((entry) => entry.signal === signal);
      const states = Object.fromEntries(names);
      states[rename] = label.trim();
      viewer.document.fsmViews = [
        ...(viewer.document.fsmViews ?? []).filter((entry) => entry.signal !== signal),
        {
          signal,
          states,
          sequence: existing?.sequence ?? [],
          ...(existing?.transitionLabels && { transitionLabels: existing.transitionLabels }),
          ...(existing?.transitionConditions && { transitionConditions: existing.transitionConditions }),
          ...(existing?.transitionActions && { transitionActions: existing.transitionActions }),
          ...(existing?.stateActions && { stateActions: existing.stateActions }),
        },
      ];
      viewer.document.dirty = true;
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
      viewer.document.fsmViews = [
        ...(viewer.document.fsmViews ?? []).filter((entry) => entry.signal !== result.signal),
        {
          signal: result.signal,
          states: existing?.states ?? result.states,
          sequence: existing?.sequence ?? [],
          ...(Object.keys(transitionLabels).length && { transitionLabels }),
          ...(existing?.transitionConditions && { transitionConditions: existing.transitionConditions }),
          ...(existing?.transitionActions && { transitionActions: existing.transitionActions }),
          ...(existing?.stateActions && { stateActions: existing.stateActions }),
        },
      ];
      viewer.document.dirty = true;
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
      viewer.document.fsmViews = [
        ...(viewer.document.fsmViews ?? []).filter((entry) => entry.signal !== result.signal),
        {
          signal: result.signal,
          states: existing?.states ?? result.states,
          sequence: existing?.sequence ?? [],
          ...(existing?.transitionLabels && { transitionLabels: existing.transitionLabels }),
          ...(Object.keys(transitionConditions).length && { transitionConditions }),
          ...(existing?.transitionActions && { transitionActions: existing.transitionActions }),
          ...(existing?.stateActions && { stateActions: existing.stateActions }),
        },
      ];
      viewer.document.dirty = true;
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
      viewer.document.fsmViews = [
        ...(viewer.document.fsmViews ?? []).filter((entry) => entry.signal !== result.signal),
        {
          signal: result.signal,
          states: existing?.states ?? result.states,
          sequence: existing?.sequence ?? [],
          ...(existing?.transitionLabels && { transitionLabels: existing.transitionLabels }),
          ...(existing?.transitionConditions && { transitionConditions: existing.transitionConditions }),
          ...(Object.keys(transitionActions).length && { transitionActions }),
          ...(existing?.stateActions && { stateActions: existing.stateActions }),
        },
      ];
      viewer.document.dirty = true;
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
      viewer.document.fsmViews = [
        ...(viewer.document.fsmViews ?? []).filter((entry) => entry.signal !== result.signal),
        {
          signal: result.signal,
          states: existing?.states ?? result.states,
          sequence: existing?.sequence ?? [],
          ...(existing?.transitionLabels && { transitionLabels: existing.transitionLabels }),
          ...(existing?.transitionConditions && { transitionConditions: existing.transitionConditions }),
          ...(existing?.transitionActions && { transitionActions: existing.transitionActions }),
          ...(Object.keys(stateActions).length && { stateActions }),
        },
      ];
      viewer.document.dirty = true;
      await panel.webview.postMessage({ stateAction, action: action.trim() });
      return;
    }
    if (stateStep === "previous" || stateStep === "next") {
      if (viewer.disposed) return;
      const current = viewer.rtlCursor?.tick ?? result.tick;
      const ticks = result.transitions
        .flatMap(({ occurrence, occurrences }) => occurrences ?? [occurrence])
        .sort((left, right) => BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0);
      const target = stateStep === "previous"
        ? ticks.filter(value => BigInt(value) < BigInt(current)).at(-1)
        : ticks.find(value => BigInt(value) > BigInt(current));
      if (target === undefined) return;
      try {
        viewer.panel.reveal(viewer.panel.viewColumn, true);
        await editWaveView(viewer, { action: "cursor", tick: target, reveal: true }, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      }
      return;
    }
    if (addStateSignal === true) {
      if (viewer.disposed) return;
      try {
        await editWaveView(viewer, { action: "add", signals: [result.signal] }, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
      }
      return;
    }
    if (!allowed.has(tick) || viewer.disposed) return;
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
