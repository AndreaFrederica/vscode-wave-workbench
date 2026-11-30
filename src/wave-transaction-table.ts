// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import type { DecodeResult } from "./decoder-runtime/types";
import type { TransactionVerification } from "./verification-events";
import type { compareTransactions } from "./wave-transaction-compare";
import type { compareFsdbTransactions } from "./wave-fsdb-transaction-compare";
import { timeFs } from "./wave-time";

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]!,
  );

export function transactionTable(
  name: string,
  result: DecodeResult & { verification?: TransactionVerification },
) {
  const transactions = result.transactions.slice(0, 4000);
  const fields = [
    ...new Set(
      transactions.flatMap((entry) => Object.keys(entry.fields ?? {})),
    ),
  ];
  const labels = ["Start", "End", "Transaction", "Severity", ...fields];
  const verification = result.verification;
  const hasChannelEvents = transactions.some((entry) => entry.points?.length);
  if (verification) labels.push("Verification records");
  const byRow = new Map<number, string[]>();
  const records = new Map(
    verification?.events.map((event) => [event.record, event]) ?? [],
  );
  const unresolved = [];
  for (const link of verification?.links ?? []) {
    const event = records.get(link.record);
    if (!event) continue;
    const wording = [event.component, event.sequence, event.path]
      .filter(Boolean)
      .join(" · ");
    const button =
      '<button type="button" data-record="' +
      link.record +
      '">' +
      escape(wording) +
      "</button>";
    if (link.status !== "linked") {
      unresolved.push("<li>" + button + " " + escape(link.status) + "</li>");
      continue;
    }
    const row = link.candidates[0];
    const links = byRow.get(row) ?? [];
    links.push(button);
    byRow.set(row, links);
  }
  const columns = labels
    .map(
      (label, index) =>
        '<th><button type="button" data-sort="' +
        index +
        '">' +
        escape(label) +
        "</button></th>",
    )
    .join("");
  const rows = transactions
    .map((entry, index) => {
      const values = fields.map((field) => {
        const value = entry.fields?.[field];
        return value === undefined || value === null
          ? ""
          : typeof value === "string"
            ? value
            : JSON.stringify(value);
      });
      return (
        '<tr><td><button type="button" data-row="' +
        index +
        '">' +
        escape(entry.start) +
        "</button>" +
        (entry.points?.length
          ? ' <button type="button" data-events="' + index + '">Channels</button>'
          : "") +
        "</td>" +
        [entry.end, entry.label, entry.severity ?? "", ...values]
          .map((value) => "<td>" + escape(value) + "</td>")
          .join("") +
        (verification
          ? "<td>" + (byRow.get(index) ?? []).join(" ") + "</td>"
          : "") +
        "</tr>"
      );
    })
    .join("");
  const nonce = randomBytes(16).toString("hex");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { color:var(--vscode-foreground); padding:1rem; }
      .properties { overflow-x:auto; }
      table { border-collapse:collapse; width:100%; }
      th, td { padding:.4rem; border-bottom:1px solid var(--vscode-widget-border); text-align:left; }
      th { position:sticky; top:0; background:var(--vscode-editor-background); }
      button { color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); border:0; cursor:pointer; padding:.25rem .4rem; }
      td { font-family:var(--vscode-editor-font-family); }
    </style></head><body><h2>${escape(name)}</h2>
    <p>${transactions.length} transactions${result.truncated || result.transactions.length > transactions.length ? " · limited to available rows" : ""}</p>
    ${result.warnings.map((warning) => "<p>" + escape(warning) + "</p>").join("")}
    ${hasChannelEvents ? '<section id="events" aria-label="Channel events" hidden><h3>Channel events</h3><ul></ul></section>' : ""}
    <div class="properties"><table><thead><tr>${columns}</tr></thead><tbody>${rows}</tbody></table></div>
    ${unresolved.length ? "<h3>Unresolved verification records</h3><ul>" + unresolved.join("") + "</ul>" : ""}
    <script nonce="${nonce}">
      const host=acquireVsCodeApi(), body=document.querySelector("tbody");
      const events = document.querySelector("#events");
      let requested;
      function requestEvents(row) {
        requested = row;
        host.postMessage({channels:row});
      }
      window.addEventListener("message", ({data}) => {
        if (!events || data.row !== requested || !Array.isArray(data.points)) return;
        const list = events.querySelector("ul");
        list.replaceChildren();
        for (const [index, point] of data.points.entries()) {
          const item = document.createElement("li");
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.row = data.row;
          button.dataset.point = index;
          button.textContent = [point.channel, point.label, point.tick].filter(Boolean).join(" · ");
          item.append(button);
          list.append(item);
        }
        events.hidden = false;
      });
      let ascending=true, last=-1;
      document.addEventListener("click", event => {
        const button=event.target.closest("button");
        if (!button) return;
        if (button.dataset.events !== undefined) {
          requestEvents(Number(button.dataset.events));
          return;
        }
        if (button.dataset.record !== undefined) {
          host.postMessage({record:Number(button.dataset.record)});
          return;
        }
        if (button.dataset.row !== undefined) {
          host.postMessage({
            row:Number(button.dataset.row),
            ...(button.dataset.point === undefined ? {} : {point:Number(button.dataset.point)})
          });
          return;
        }
        const index=Number(button.dataset.sort);
        ascending=last === index ? !ascending : true;
        last=index;
        for (const th of document.querySelectorAll("th")) th.removeAttribute("aria-sort");
        button.parentElement.setAttribute("aria-sort", ascending ? "ascending" : "descending");
        const rows=Array.from(body.rows);
        rows.sort((a,b) => {
          const x=a.cells[index].textContent, y=b.cells[index].textContent;
          const cmp=index < 2 ? (BigInt(x)<BigInt(y) ? -1 : BigInt(x)>BigInt(y) ? 1 : 0)
            : x.localeCompare(y, undefined, {numeric:true});
          return ascending ? cmp : -cmp;
        });
        body.append(...rows);
      });
      if (events && body.rows.length === 1) requestEvents(0);
    </script></body></html>`;
}

type FsdbComparison = Awaited<ReturnType<typeof compareFsdbTransactions>>;

export function readTransactionComparisonOptions(
  configuration: Record<string, unknown>,
  data: Record<string, unknown>,
  referenceScale: string,
) {
  const input = (name: string) => typeof data[name] === "string" ? data[name].trim() : "";
  const window = (side: "reference" | "candidate") => {
    const start = input(side + "Start");
    const end = input(side + "End");
    const value = configuration[side] as FsdbComparison[typeof side];
    return {
      ...value,
      start: start || end ? start : undefined,
      end: start || end ? end : undefined,
      scale: value.scale,
    };
  };
  const mapping = new Map<string, string>();
  for (const line of input("attributeMap").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [reference, candidate, extra] = line.split("=").map(name => name.trim());
    if (!reference || !candidate || extra !== undefined || mapping.has(reference))
      throw Error("Enter one unique reference=candidate attribute mapping per line.");
    mapping.set(reference, candidate);
  }
  const tolerance = (name: string) => {
    const value = timeFs(input(name) || "0", BigInt(referenceScale.replace(/fs$/, "")));
    if (BigInt(value) < 0n) throw Error("Timing tolerance must be nonnegative.");
    return value;
  };
  const maxDifferences = input("maxDifferences");
  return {
    ...configuration,
    reference: window("reference"), candidate: window("candidate"),
    fields: data.allFields === "on" ? undefined :
      [...new Set(input("fields").split(/\r?\n/).map(name => name.trim()).filter(Boolean))],
    attributeMap: Object.fromEntries(mapping),
    compareStart: data.compareStart === "on",
    compareEnd: data.compareEnd === "on",
    startToleranceFs: tolerance("startTolerance"),
    endToleranceFs: tolerance("endTolerance"),
    caseSensitive: data.caseSensitive === "on",
    maxDifferences: maxDifferences ? Number(maxDifferences) : undefined,
    associationMode: input("associationMode") || configuration.associationMode,
    identity: data.identity === undefined ? configuration.identity : input("identity").split(",").map(name => name.trim()).filter(Boolean),
    stopMode: input("stopMode") || configuration.stopMode,
    timingMode: input("timingMode") || configuration.timingMode,
  };
}

export function transactionComparisonOptions(
  configuration: Record<string, unknown>,
  scales: Record<"reference" | "candidate", string>,
  canReturn: boolean,
) {
  const nonce = randomBytes(16).toString("hex");
  const checkbox = (name: string, text: string, checked: boolean) =>
    '<label class="check"><input type="checkbox" name="' + name + '"' +
    (checked ? " checked" : "") + "> " + text + "</label>";
  const textInput = (name: string, label: string, value: string) =>
    '<label>' + label + '<input name="' + name + '" value="' + escape(value) + '"></label>';
  const windows = (["reference", "candidate"] as const).map(side => {
    const { start, end, scale, path, stream } = configuration[side] as FsdbComparison[typeof side];
    const label = side === "reference" ? "Reference" : "Candidate";
    return "<fieldset><legend>" + label + "</legend><p>" + escape(path) + "<br>" +
      escape(stream) + " · " + escape(scale ?? scales[side]) + " per tick</p><div class='columns'>" +
      textInput(side + "Start", "Start tick", start ?? "") +
      textInput(side + "End", "End tick (exclusive)", end ?? "") + "</div></fieldset>";
  }).join("");
  const fields = configuration.fields as string[] | undefined;
  const mapping = Object.entries((configuration.attributeMap ?? {}) as Record<string, string>)
    .map(([from, to]) => from + "=" + to).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { max-width:55rem; padding:1rem 1.25rem; color:var(--vscode-foreground); }
      fieldset { margin:0 0 .85rem; border:1px solid var(--vscode-widget-border, var(--vscode-panel-border)); padding:.7rem 1rem .9rem; }
      p { margin:.25rem 0 .7rem; overflow-wrap:anywhere; }
      legend { font-weight:600; }
      label { display:grid; gap:.3rem; margin-bottom:.5rem; }
      .check { display:flex; align-items:center; }
      .columns { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr)); gap:0 1rem; }
      input:not([type="checkbox"]), textarea { padding:.4rem; font:inherit; color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border, var(--vscode-panel-border)); }
      textarea { min-height:3rem; resize:vertical; }
      button { padding:.35rem .8rem; font:inherit; cursor:pointer; color:var(--vscode-button-foreground); background:var(--vscode-button-background); border:1px solid transparent; }
      button:disabled { cursor:default; opacity:.55; }
      #status[data-error="true"] { color:var(--vscode-errorForeground); }
    </style></head><body>
    <h2>FSDB comparison options</h2>
    <form>
      <fieldset><legend>Attributes</legend>
        ${checkbox("allFields", "Compare all recorded attributes", fields === undefined)}
        <div class="columns">
          <label>Selected attributes (one per line)<textarea name="fields">${escape((fields ?? []).join("\n"))}</textarea></label>
          <label>Map attributes (reference=candidate)<textarea name="attributeMap" spellcheck="false">${escape(mapping)}</textarea></label>
        </div>
      </fieldset>
      <fieldset><legend>Timing</legend>
        <div class="columns">
          <div>${checkbox("compareStart", "Compare begin time", configuration.compareStart !== false)}
            ${textInput("startTolerance", "Begin tolerance", String(configuration.startToleranceFs ?? configuration.toleranceFs ?? "0") + " fs")}</div>
          <div>${checkbox("compareEnd", "Compare end time", configuration.compareEnd !== false)}
            ${textInput("endTolerance", "End tolerance", String(configuration.endToleranceFs ?? configuration.toleranceFs ?? "0") + " fs")}</div>
        </div>
        <p>Use an explicit unit for tolerances, such as 2 ns, or enter reference ticks.</p>
        <label>Timing comparison
          <select name="timingMode">
            <option value="verdi"${configuration.timingMode !== "tolerance" ? " selected" : ""}>Use tolerances to pair and report all time differences</option>
            <option value="tolerance"${configuration.timingMode === "tolerance" ? " selected" : ""}>Ignore time differences within tolerance</option>
          </select>
        </label>
      </fieldset>
      <fieldset><legend>Comparison behavior</legend>
        <label>Match transactions by
          <select name="associationMode">
            <option value="identity"${configuration.associationMode !== "recordingOrder" ? " selected" : ""}>Recorded identity</option>
            <option value="recordingOrder"${configuration.associationMode === "recordingOrder" ? " selected" : ""}>Recording order and begin time</option>
          </select>
        </label>
        ${textInput("identity", "Identity attributes (comma-separated)", ((configuration.identity ?? []) as string[]).join(", "))}
        ${checkbox("caseSensitive", "Match text case", configuration.caseSensitive !== false)}
        ${textInput("maxDifferences", "Difference limit", String(configuration.maxDifferences ?? ""))}
        <label>At the difference limit
          <select name="stopMode">
            <option value="verdi"${configuration.stopMode !== "strict" ? " selected" : ""}>Verdi stop behavior</option>
            <option value="strict"${configuration.stopMode === "strict" ? " selected" : ""}>Stop immediately</option>
          </select>
        </label>
        <p>Leave the difference limit blank to compare all rows.</p>
      </fieldset>
      <p>Leave both bounds of a stream empty to compare its full range.</p>
      ${windows}
      <button type="submit">Compare</button>
      <button type="button" id="back">${canReturn ? "Back to results" : "Cancel"}</button>
      <p id="status" role="status" aria-live="polite"></p>
    </form>
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const form = document.querySelector('form');
      const status = document.getElementById('status');
      function sync() {
        form.elements.fields.disabled = form.elements.allFields.checked;
        form.elements.startTolerance.disabled = !form.elements.compareStart.checked;
        form.elements.endTolerance.disabled = !form.elements.compareEnd.checked;
        form.elements.identity.disabled = form.elements.associationMode.value === 'recordingOrder';
        form.elements.identity.required = !form.elements.identity.disabled && ${!configuration.relationIdentity};
      }
      form.addEventListener('change', sync);
      form.addEventListener('submit', event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        for (const name of ['fields', 'startTolerance', 'endTolerance']) values[name] = form.elements[name].value;
        form.querySelector('button[type="submit"]').disabled = true;
        status.dataset.error = 'false';
        status.textContent = 'Comparing transaction streams…';
        host.postMessage({ action: 'compare', values });
      });
      document.getElementById('back').addEventListener('click', () => host.postMessage({ action: 'back' }));
      addEventListener('message', event => {
        if (event.data.action !== 'comparisonError') return;
        form.querySelector('button[type="submit"]').disabled = false;
        status.dataset.error = 'true';
        status.textContent = event.data.message;
      });
      sync();
    </script></body></html>`;
}

export function formatFsdbTransactionComparison(
  result: FsdbComparison,
  options: Record<string, unknown>,
  format: "text" | "json",
) {
  if (format === "json") return JSON.stringify({ ...result, options }, null, 2) + "\n";
  const lines = [
    "FSDB transaction comparison",
    "Reference\t" + JSON.stringify({ ...result.reference, nativeScale: result.referenceScale }),
    "Candidate\t" + JSON.stringify({ ...result.candidate, nativeScale: result.candidateScale }),
    "Complete\t" + result.complete,
    "Difference limit\t" + JSON.stringify(result.differenceLimit ?? null),
    "Options\t" + JSON.stringify(options),
    "Warnings\t" + JSON.stringify(result.warnings),
    "Identity gaps\t" + JSON.stringify(result.gaps),
    "Unresolved relations\t" + JSON.stringify(result.unresolvedRelations),
    "",
    (result.associationMode === "recordingOrder" ? "Row" : "Identity") + "\tReference record\tCandidate record\tDifferences",
  ];
  for (const [index, { key, reference, candidate, differences }] of result.rows.entries()) {
    if (!differences.length) continue;
    lines.push([result.associationMode === "recordingOrder" ? String(index + 1) : key,
      JSON.stringify(reference ?? null), JSON.stringify(candidate ?? null),
      JSON.stringify(differences)].join("\t"));
  }
  if (result.uncompared) {
    lines.push("", "Uncompared side\tRecorded transaction");
    for (const side of ["reference", "candidate"] as const)
      for (const record of result.uncompared[side]) lines.push(side + "\t" + JSON.stringify(record));
  }
  return lines.join("\n") + "\n";
}

const differenceKinds = [
  { kind: "changed", label: "Changed", marker: "Δ" },
  { kind: "reference", label: "Reference only", marker: "R" },
  { kind: "candidate", label: "Candidate only", marker: "C" },
  { kind: "ambiguous", label: "Ambiguous", marker: "?" },
] as const;

function transactionDifferenceMap(rows: FsdbComparison["rows"]) {
  const step = Math.ceil(rows.length / 24);
  const groups = [];
  let difference = 0;
  for (let start = 0; start < rows.length; start += step) {
    const end = Math.min(start + step, rows.length);
    const counts = new Map<typeof differenceKinds[number]["kind"], { count: number; first: number }>();
    for (const row of rows.slice(start, end)) {
      if (!row.differences.length) continue;
      const kind = row.differences.some(value => value === "ambiguousIdentity" ||
        value === "unresolvedRelationIdentity") ? "ambiguous" :
        row.reference && row.candidate ? "changed" : row.reference ? "reference" : "candidate";
      const entry = counts.get(kind);
      if (entry) entry.count++;
      else counts.set(kind, { count: 1, first: difference });
      difference++;
    }
    groups.push(`<div class="difference-range" title="Compared rows ${start + 1}–${end}">${differenceKinds.map(({ kind, label, marker }) => {
      const entry = counts.get(kind);
      if (!entry) return "";
      const description = label + " · " + entry.count + " · rows " + (start + 1) + "–" + end;
      return `<button type="button" class="${kind}" data-map-index="${entry.first}" title="${description}" aria-label="${description}">${marker}</button>`;
    }).join("")}</div>`);
  }
  return difference ? `<section class="difference-map" aria-label="Difference map">
    <div class="map-legend"><strong>Difference map</strong>
    ${differenceKinds.map(({ kind, label, marker }) => `<span><b class="${kind}">${marker}</b> ${label}</span>`).join("")}
    </div><div class="map-ranges">${groups.join("")}</div>
  </section>` : "";
}

export const fsdbComparisonPageSize = 200;

export function transactionComparisonTable(
  result: Awaited<ReturnType<typeof compareTransactions | typeof compareFsdbTransactions>>,
  differenceIndex?: number,
  sync?: { synchronize: boolean; selectedCells: Array<"reference" | "candidate">; matchingRow?: number;
    uncomparedPage?: number },
) {
  const native = "referenceScale" in result ? result : undefined;
  const recordedOrder = native?.associationMode === "recordingOrder";
  const title = native ? "FSDB transaction comparison" : "Protocol transaction comparison";
  const excluded = native
    ? native.unresolvedRelations.reference.length + native.unresolvedRelations.candidate.length
    : 0;
  const rows = result.rows.flatMap((entry, index) =>
    entry.differences.length ? [{ entry, index }] : [],
  );
  const rowLimit = native ? fsdbComparisonPageSize : 4000;
  const selected = differenceIndex ?? 0;
  const pageStart = native ? Math.floor(selected / rowLimit) * rowLimit : 0;
  const page = rows.slice(pageStart, pageStart + rowLimit);
  type Entry = (typeof result.rows)[number]["reference"];
  const nativeValue = (value: unknown): string => {
    if (!Array.isArray(value)) return value === null || value === undefined ? "—" : String(value);
    const [format, raw] = value;
    if (value.length !== 2 || typeof format !== "string" || typeof raw !== "string")
      return value.map(nativeValue).join(" · ");
    if (format === "binary" && /^[01]+$/.test(raw))
      return raw.length + "'h" + BigInt("0b" + raw).toString(16);
    return raw;
  };
  const cell = (entry: Entry, index: number, side: string) =>
    entry
      ? '<button type="button" data-row="' + index + '" data-side="' + side + '">' +
        escape(entry.start + " · " + entry.label) + "</button>" +
        ("native" in entry ? "<div>FSDB #" + escape(entry.native.id) + "</div>" +
          '<button type="button" data-row="' + index + '" data-side="' + side +
          '" data-transaction-action="select">Select</button>' +
          '<button type="button" data-row="' + index + '" data-side="' + side +
          '" data-transaction-action="relations">Relations</button>' +
          (entry.relatedRecords ?? (entry.relatedRecord ? [entry.relatedRecord] : []))
            .map(({ relation, endpoint }) => "<div>" + escape(relation.name) +
              " · #" + escape(endpoint.id) + "</div>").join("") : "")
      : "—";
  const detail = (entry: Entry, field: string) => {
    if (!entry) return "—";
    if (field === "start") return entry.start;
    if (field === "end") return entry.end ?? "Open";
    if (field === "$label") return entry.label;
    return nativeValue(entry.fields?.[field]);
  };
  const differences = (entry: (typeof result.rows)[number]) =>
    entry.differences.map(field => {
      const values = native && entry.reference && entry.candidate
        ? " · " + detail(entry.reference, field) + " → " + detail(entry.candidate, field)
        : "";
      return "<div>" + escape(field + values) + "</div>";
    }).join("");
  const matchingRow = sync?.matchingRow;
  const matching = matchingRow === undefined ? undefined : result.rows[matchingRow];
  const selectedCell = (side: "reference" | "candidate") =>
    sync?.selectedCells.includes(side) ? ' aria-selected="true"' : "";
  const nonce = randomBytes(16).toString("hex");
  const uncompared = native?.uncompared;
  const uncomparedPage = sync?.uncomparedPage;
  const uncomparedStart = (uncomparedPage ?? 0) * rowLimit;
  const uncomparedPageCount = uncompared && Math.ceil(Math.max(uncompared.reference.length,
    uncompared.candidate.length) / rowLimit);
  const uncomparedTable = uncompared && (["reference", "candidate"] as const).map(side => {
    const records = uncompared[side].slice(uncomparedStart, uncomparedStart + rowLimit);
    if (!records.length) return "";
    const label = side === "reference" ? "Reference" : "Candidate";
    return `<table aria-label="${label} uncompared transactions">
      <thead><tr><th>${label}</th><th>Native ID</th></tr></thead>
      <tbody>${records.map((record, index) => `<tr><td><button type="button" data-uncompared="${uncomparedStart + index}"
        data-side="${side}">${escape(record.start + " · " + record.label)}</button></td>
        <td>${escape(record.native.id)}</td></tr>`).join("")}</tbody></table>`;
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { color:var(--vscode-foreground); padding:1rem; }
      table { border-collapse:collapse; table-layout:fixed; width:100%; }
      th, td { padding:.45rem .3rem; border-bottom:1px solid var(--vscode-widget-border); text-align:left; overflow-wrap:anywhere; }
      button { font:inherit; cursor:pointer; border:0; padding:.35rem .5rem; background:var(--vscode-button-secondaryBackground); color:var(--vscode-button-secondaryForeground); }
      button:disabled { opacity:.5; cursor:default; }
      .controls { display:flex; align-items:center; flex-wrap:wrap; gap:.35rem; margin:.75rem 0; }
      .controls output { margin:0 .35rem; }
      tr[aria-current="true"] { background:var(--vscode-list-activeSelectionBackground); color:var(--vscode-list-activeSelectionForeground); }
      td[aria-selected=true] { outline:1px solid var(--vscode-focusBorder); outline-offset:-1px; }
      .difference-map { margin:.8rem 0; }
      .map-legend { display:flex; flex-wrap:wrap; align-items:center; gap:.45rem .75rem; margin-bottom:.4rem; }
      .map-ranges { display:flex; gap:2px; overflow:auto; }
      .difference-range { flex:1 0 1.45rem; display:grid; grid-auto-rows:1.5rem; min-height:1.5rem; background:var(--vscode-editorWidget-background); }
      .difference-range button { padding:0 .25rem; color:var(--map-color); border-block-end:1px solid currentColor; }
      .map-legend b { color:var(--map-color); }
      .changed { --map-color:var(--vscode-editorWarning-foreground); }
      .reference { --map-color:var(--vscode-charts-orange); }
      .candidate { --map-color:var(--vscode-charts-blue); }
      .ambiguous { --map-color:var(--vscode-charts-purple); }
    </style></head><body>
    <h2>${title}</h2>
    ${native ? "<p>" + escape(native.reference.stream) + " → " + escape(native.candidate.stream) + "</p>" : ""}
    <p>${rows.length} differences · ${escape([...result.identity, result.association].join(" · "))}</p>
    ${result.complete ? "" : "<p>Partial comparison · " + result.gaps.length + " identity gaps</p>"}
    ${native?.differenceLimit ? `<p>Reached difference limit of ${native.differenceLimit.maximum} · Compared
      ${native.differenceLimit.comparedRows} of ${native.differenceLimit.comparableRows} rows${recordedOrder ? "" : " with identity"}</p>` : ""}
    ${excluded ? "<p>" + excluded + " transactions with unresolved relation identity</p>" : ""}
    ${[...result.warnings.reference, ...result.warnings.candidate].map(message => "<p>" + escape(message) + "</p>").join("")}
    ${native ? `<div class="controls">
      <label><input type="checkbox" name="synchronize" ${sync?.synchronize === false ? "" : "checked"}> Synchronize selection</label>
      <button type="button" data-action="options">Options</button>
      <button type="button" data-action="export">Save report</button>
      ${rows.length ? `<button type="button" data-navigate="first">First</button>
        <button type="button" data-navigate="previous">Previous</button>
        <output id="position" aria-live="polite"></output>
        <button type="button" data-navigate="next">Next</button>
        <button type="button" data-navigate="last">Last</button>` : ""}</div>` :
      (rows.length > rowLimit ? "<p>Showing the first " + rowLimit.toLocaleString("en") + " differences.</p>" : "")}
    ${native ? transactionDifferenceMap(native.rows) : ""}
    ${matching && matchingRow !== undefined ? `<table aria-label="Selected matching transaction">
      <caption>Selected matching transaction</caption><thead><tr><th>Reference</th><th>Candidate</th></tr></thead>
      <tbody><tr><td${selectedCell("reference")}>${cell(matching.reference, matchingRow, "reference")}</td>
      <td${selectedCell("candidate")}>${cell(matching.candidate, matchingRow, "candidate")}</td></tr></tbody></table>` : ""}
    <table><thead><tr><th>${recordedOrder ? "Row" : "Identity"}</th><th>Reference</th><th>Candidate</th><th>Differences</th></tr></thead>
    <tbody>${page.map(({ entry, index }, offset) =>
      '<tr data-difference="' + (pageStart + offset) + '"><td title="' + escape(recordedOrder ? String(index + 1) : entry.key) + '">' +
        escape(recordedOrder ? String(index + 1) : native ? (JSON.parse(entry.key) as unknown[]).map(nativeValue).join(" · ") : entry.key) +
        "</td><td" + (pageStart + offset === selected && sync?.selectedCells.includes("reference") ? ' aria-selected="true"' : "") + ">" + cell(entry.reference, index, "reference") +
        "</td><td" + (pageStart + offset === selected && sync?.selectedCells.includes("candidate") ? ' aria-selected="true"' : "") + ">" + cell(entry.candidate, index, "candidate") + "</td><td>" +
        differences(entry) + "</td></tr>",
    ).join("")}</tbody></table>
    ${uncompared ? `<details${uncomparedPage !== undefined ? " open" : ""}>
      <summary>Uncompared transactions · ${uncompared.reference.length} reference · ${uncompared.candidate.length} candidate</summary>
      ${uncomparedPageCount && uncomparedPageCount > 1 ? `<div class="controls">
        <button type="button" data-uncompared-page="${(uncomparedPage ?? 0) - 1}"${uncomparedStart === 0 ? " disabled" : ""}>Previous uncompared page</button>
        <output>${(uncomparedPage ?? 0) + 1} / ${uncomparedPageCount}</output>
        <button type="button" data-uncompared-page="${(uncomparedPage ?? 0) + 1}"${uncomparedPage === uncomparedPageCount - 1 ? " disabled" : ""}>Next uncompared page</button>
      </div>` : ""}
      ${uncomparedTable}
    </details>` : ""}
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const total = ${rows.length};
      let selected = ${selected};
      const position = document.getElementById('position');
      function select(index, scroll) {
        const row = document.querySelector('[data-difference="' + index + '"]');
        if (!row) {
          host.postMessage({ action: 'navigate', index });
          return;
        }
        document.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
        row.setAttribute('aria-current', 'true');
        position.textContent = (index + 1) + ' / ' + total;
        selected = index;
        for (const button of document.querySelectorAll('[data-navigate]')) {
          const direction = button.dataset.navigate;
          button.disabled = direction === 'first' || direction === 'previous' ? index === 0 : index === total - 1;
        }
        if (scroll) row.scrollIntoView({ block: 'nearest' });
      }
      function navigate(index) {
        document.querySelector('[aria-label="Selected matching transaction"]')?.remove();
        document.querySelectorAll('td[aria-selected=true]').forEach(cell => cell.removeAttribute('aria-selected'));
        select(index, true);
      }
      if (position) select(selected, ${differenceIndex !== undefined});
      document.querySelector('[name=synchronize]')?.addEventListener('change', event =>
        host.postMessage({ action:'synchronize', values:event.target.checked }));
      document.addEventListener("click", event => {
        const marker = event.target.closest('button[data-map-index]');
        if (marker) {
          navigate(Number(marker.dataset.mapIndex));
          return;
        }
        const control = event.target.closest('button[data-action], button[data-navigate]');
        if (control?.dataset.action) {
          host.postMessage({ action: control.dataset.action, index: selected });
          return;
        }
        if (control?.dataset.navigate) {
          const destination = { first: 0, previous: selected - 1, next: selected + 1, last: total - 1 };
          navigate(destination[control.dataset.navigate]);
          return;
        }
        const page = event.target.closest('button[data-uncompared-page]');
        if (page) {
          host.postMessage({action:'uncomparedPage', index:Number(page.dataset.uncomparedPage)});
          return;
        }
        const uncompared = event.target.closest('button[data-uncompared]');
        if (uncompared) {
          host.postMessage({action:'openUncompared', row:Number(uncompared.dataset.uncompared), side:uncompared.dataset.side});
          return;
        }
        const button = event.target.closest("button[data-row]");
        if (button) host.postMessage({row:Number(button.dataset.row), side:button.dataset.side, action:button.dataset.transactionAction});
      });
    </script></body></html>`;
}
