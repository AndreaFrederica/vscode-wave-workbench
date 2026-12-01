// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import { stat } from "node:fs/promises";
import {
  readVerificationEvents,
  type VerificationBackend,
  type VerificationEvent,
} from "./verification-events";
import type { BackendProtocol } from "./shared/protocol";
import {
  onTransactionSelected,
  selectTransaction,
  transactionRecording,
  type TransactionSelectionChannel,
} from "./wave-transaction-selection";

type Relation =
  BackendProtocol["fsdbTransactions"]["result"]["relations"][number];
type Transaction = VerificationEvent & {
  nativeTransaction: NonNullable<VerificationEvent["nativeTransaction"]>;
};
type Link = {
  id: string;
  relation: string;
  name: string;
  role: string;
  hierarchical: boolean;
};
type Finding = { tab: number; id: string; parents: string[] };
type ViewOptions = {
  hiddenRelations: Set<string>;
  columns: Set<string>;
  showOther: boolean;
  query: string;
  allTabs: boolean;
  findings: Finding[];
  findingPage: number;
  searchStatus?: string;
  selected?: string;
  synchronize: boolean;
};

const relationKey = (link: Link) => link.role + " · " + link.relation;
const findingsPerPage = 100;

export const transactionStreamRelations = ["Parent", "Child", "Predecessor", "Successor"] as const;
export const transactionRelationHighlights = [
  ...transactionStreamRelations, "Siblings", "All ancestors", "All descendants",
] as const;
export type TransactionRelationHighlight = (typeof transactionRelationHighlights)[number] |
  `From ${string}` | `To ${string}`;

const relationRoles = new Map<string, [string, string]>([
  ["parent-child", ["Child", "Parent"]],
  ["belong-to", ["Member", "Owner"]],
  ["annotate-to", ["Annotation", "Annotator"]],
  ["succ-predecessor", ["Successor", "Predecessor"]],
]);

export function recordedRelationHighlights(names: string[]): TransactionRelationHighlight[] {
  return names.filter(name => !relationRoles.has(name.replaceAll("_", "-")))
    .flatMap(name => [`From ${name}` as const, `To ${name}` as const]);
}

export function transactionLinkIndex(relations: Relation[]) {
  const index = new Map<string, Link[]>();
  const add = (id: string, link: Link) => {
    const links = index.get(id);
    if (links) links.push(link);
    else index.set(id, [link]);
  };
  for (const { name, master, slave } of relations) {
    const relation = name.replaceAll("_", "-");
    const roles = relationRoles.get(relation);
    add(master, { id: slave, name, relation, role: roles?.[0] ?? "Slave",
      hierarchical: ["parent-child", "belong-to", "annotate-to"].includes(relation) });
    if (master !== slave)
      add(slave, { id: master, name, relation, role: roles?.[1] ?? "Master", hierarchical: false });
  }
  return index;
}

export async function showTransactionRelations(
  code: typeof vscode,
  file: string,
  root: string,
  scale: string,
  backend: VerificationBackend,
  jump: (event: VerificationEvent, boundary: "start" | "end") => Promise<void>,
  report: (error: unknown) => void,
  selections: TransactionSelectionChannel,
) {
  const origin = Symbol();
  const recording = transactionRecording(file);
  const snapshot = await stat(file, { bigint: true });
  const records = new Map<string, Transaction>();
  const edges = new Map<string, Link[]>();
  const unavailable = new Set<string>();
  const incomplete = new Set<string>();
  const controller = new AbortController();
  const read = (ids: string[], operation: AbortSignal) =>
    readVerificationEvents(
      file,
      {
        backend,
        scale,
        kind: "transaction",
        limit: ids.length,
        transactionQuery: ids.length === 1 ? { id: ids[0] } : { ids },
      },
      AbortSignal.any([operation, AbortSignal.timeout(30000)]),
    );

  async function load(ids: string[], operation = controller.signal) {
    const pending = [...new Set(ids)].filter(
      (id) => !records.has(id) && !unavailable.has(id),
    );
    for (let start = 0; start < pending.length; start += 512) {
      const batch = pending.slice(start, start + 512);
      const result = await read(batch, operation).catch(error => {
        operation.throwIfAborted();
        if (batch.length !== 1 || !(error instanceof Error) ||
            !error.message.startsWith("FSDB transaction ID not found or unreadable:")) throw error;
        unavailable.add(batch[0]);
      });
      if (!result) continue;
      operation.throwIfAborted();
      if (
        batch.length > 1 &&
        !("idBatchApplied" in result && result.idBatchApplied)
      ) {
        for (const id of batch) await load([id], operation);
        continue;
      }
      const latest = await stat(file, { bigint: true });
      if (
        latest.ino !== snapshot.ino ||
        latest.dev !== snapshot.dev ||
        latest.size !== snapshot.size ||
        latest.mtimeNs !== snapshot.mtimeNs ||
        latest.ctimeNs !== snapshot.ctimeNs
      )
        throw Error(
          "The FSDB changed. Reopen the relationship navigator to read the new recording.",
        );
      const links = transactionLinkIndex("relations" in result ? result.relations ?? [] : []);
      for (const event of result.events) {
        if (!event.nativeTransaction) continue;
        const id = event.nativeTransaction.id;
        records.set(id, {
          ...event,
          nativeTransaction: event.nativeTransaction,
        });
        edges.set(id, links.get(id) ?? []);
        if (
          result.truncated ||
          result.invalid ||
          result.coverage?.finalized === false
        )
          incomplete.add(id);
      }
      for (const id of batch) if (!records.has(id)) unavailable.add(id);
    }
  }

  async function expand(id: string) {
    await load([id]);
    await load((edges.get(id) ?? []).map((link) => link.id));
  }
  await expand(root);

  const panel = code.window.createWebviewPanel(
    "waveWorkbench.transactionRelations",
    "Transaction relations",
    code.ViewColumn.Beside,
    { enableScripts: true },
  );
  const tabs = [{ history: [root], position: 0, expanded: new Set([root]) }];
  const options: ViewOptions = {
    hiddenRelations: new Set(),
    columns: new Set(),
    showOther: true,
    query: "",
    allTabs: false,
    findings: [],
    findingPage: 0,
    synchronize: true,
  };
  let active = 0;
  let busy = false;
  let search: AbortController | undefined;
  let pendingSelection: string | undefined;
  const tabRoot = (index: number) => tabs[index].history[tabs[index].position];
  const visible = (id: string) =>
    (edges.get(id) ?? []).filter(
      (link) => !options.hiddenRelations.has(relationKey(link)),
    );
  const hierarchy = (id: string) =>
    visible(id).filter((link) => link.hierarchical);

  async function expandLevel() {
    const current = tabs[active];
    const frontier = new Set<string>();
    const visited = new Set<string>();
    const queue = [tabRoot(active)];
    for (const id of queue) {
      if (visited.has(id) || !records.has(id)) continue;
      visited.add(id);
      if (current.expanded.has(id))
        queue.push(...hierarchy(id).map((link) => link.id));
      else if (hierarchy(id).length) frontier.add(id);
    }
    await load(
      [...frontier].flatMap((id) => hierarchy(id).map((link) => link.id)),
    );
    for (const id of frontier) current.expanded.add(id);
  }

  async function find(query: string, allTabs: boolean, operation: AbortSignal) {
    const match = query.trim().toLowerCase();
    const findings: Finding[] = [];
    let partial = false;
    if (!match) return { findings, partial };
    for (const tab of allTabs ? tabs.map((_, index) => index) : [active]) {
      const root = tabRoot(tab);
      const visited = new Set([root]);
      let layer = [{ id: root, parents: [] as string[], relation: "" }];
      while (layer.length) {
        await load(layer.map(({ id }) => id), operation);
        operation.throwIfAborted();
        const next: typeof layer = [];
        for (const { id, parents, relation } of layer) {
          const record = records.get(id)?.nativeTransaction;
          partial ||= !record || incomplete.has(id);
          if (!record) continue;
          const values = [
            id,
            record.label,
            record.stream,
            relation,
            ...record.attributes.flatMap((attr) => [attr.name, attr.value]),
          ];
          if (values.some((value) => value.toLowerCase().includes(match)))
            findings.push({ tab, id, parents });
          const links =
            id === root && options.showOther ? visible(id) : hierarchy(id);
          for (const link of links) {
            if (visited.has(link.id)) continue;
            visited.add(link.id);
            next.push({
              id: link.id,
              parents: [...parents, id],
              relation: relationKey(link),
            });
          }
        }
        layer = next;
      }
    }
    return { findings, partial };
  }

  const render = () => {
    const current = tabs[active];
    const root = tabRoot(active);
    panel.webview.html = relationView(
      root,
      tabs.map((tab) => tab.history[tab.position]),
      active,
      current.position > 0,
      current.position + 1 < current.history.length,
      current.expanded,
      records,
      edges,
      unavailable,
      incomplete,
      options,
    );
  };
  render();

  async function followSelection() {
    if (
      busy ||
      !options.synchronize ||
      controller.signal.aborted ||
      pendingSelection === undefined
    )
      return;
    const id = pendingSelection;
    pendingSelection = undefined;
    busy = true;
    try {
      await expand(id);
      if (
        controller.signal.aborted ||
        pendingSelection !== undefined ||
        !records.has(id)
      )
        return;
      const existing = tabs.findIndex((_, index) => tabRoot(index) === id);
      if (existing >= 0) active = existing;
      else {
        const current = tabs[active];
        current.history.splice(current.position + 1, Infinity, id);
        current.position++;
      }
      tabs[active].expanded.add(id);
      Object.assign(options, { selected: id, query: "", findings: [] });
      render();
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      busy = false;
      void followSelection();
    }
  }

  const sync = onTransactionSelected(
    selections.event,
    recording,
    origin,
    (id) => {
      if (!options.synchronize) return;
      pendingSelection = id;
      void followSelection();
    },
  );
  const subscription = panel.webview.onDidReceiveMessage(async (message) => {
    if (message.action === "cancelFind") {
      search?.abort();
      return;
    }
    if (busy || controller.signal.aborted) return;
    const current = tabs[active];
    const { action, id, index } = message;
    busy = true;
    try {
      if (action === "synchronize") {
        options.synchronize = message.enabled === true;
        if (!options.synchronize) pendingSelection = undefined;
      } else if (action === "find" && typeof message.query === "string") {
        const query = message.query;
        const allTabs = message.allTabs === true;
        const operation = search = new AbortController();
        try {
          const { findings, partial } = await find(query, allTabs,
            AbortSignal.any([controller.signal, operation.signal]));
          Object.assign(options, { query, allTabs, findings, findingPage: 0, selected: undefined,
            searchStatus: partial ? "Some related records could not be searched." : undefined });
        } catch (error) {
          if (!operation.signal.aborted) throw error;
          options.searchStatus = "Search canceled.";
        } finally {
          search = undefined;
        }
      } else if (action === "findPage" && Number.isInteger(index) && index >= 0 &&
          index * findingsPerPage < options.findings.length) {
        options.findingPage = index;
      } else if (
        action === "finding" &&
        Number.isInteger(index) &&
        options.findings[index]
      ) {
        const finding = options.findings[index];
        active = finding.tab;
        for (const id of finding.parents) tabs[active].expanded.add(id);
        options.selected = finding.id;
        if (options.synchronize)
          selectTransaction(selections, recording, finding.id, origin);
      } else if (
        action === "visibility" &&
        Array.isArray(message.hiddenRelations) &&
        Array.isArray(message.columns)
      ) {
        options.hiddenRelations = new Set(
          message.hiddenRelations.filter(
            (entry: unknown) => typeof entry === "string",
          ),
        );
        options.columns = new Set(
          message.columns.filter((entry: unknown) => typeof entry === "string"),
        );
        options.showOther = message.showOther === true;
        options.query = "";
        options.findings = [];
        options.searchStatus = undefined;
        options.selected = undefined;
      } else if (action === "expandLevel") await expandLevel();
      else if (action === "switch" && Number.isInteger(index) && tabs[index])
        active = index;
      else if (action === "back" && current.position > 0) current.position--;
      else if (
        action === "forward" &&
        current.position + 1 < current.history.length
      )
        current.position++;
      else if (action === "collapse") current.expanded.clear();
      else if (
        ["select", "root", "tab", "expand", "fold", "start", "end"].includes(
          action,
        ) &&
        records.has(id)
      ) {
        if (["select", "start", "end"].includes(action)) {
          options.selected = id;
          if (options.synchronize)
            selectTransaction(selections, recording, id, origin);
        }
        if (action === "start" || action === "end") {
          render();
          await jump(records.get(id)!, action);
          return;
        }
        if (action === "select") {
          // Selection leaves the current hierarchy in place.
        } else if (action === "fold") current.expanded.delete(id);
        else {
          await expand(id);
          if (action === "tab") {
            const existing = tabs.findIndex(
              (tab) => tab.history[tab.position] === id,
            );
            active =
              existing === -1
                ? tabs.push({
                    history: [id],
                    position: 0,
                    expanded: new Set([id]),
                  }) - 1
                : existing;
          } else {
            if (action === "root" && current.history[current.position] !== id) {
              current.history.splice(current.position + 1, Infinity, id);
              current.position++;
            }
            current.expanded.add(id);
          }
        }
      } else return;
      if (
        action === "root" ||
        action === "back" ||
        action === "forward" ||
        action === "tab" ||
        (action === "switch" && !options.allTabs)
      ) {
        options.findings = [];
        options.query = "";
        options.selected = undefined;
        options.searchStatus = undefined;
      }
      if (
        ["root", "tab", "switch", "back", "forward"].includes(action) &&
        options.synchronize
      )
        selectTransaction(selections, recording, tabRoot(active), origin);
      if (!controller.signal.aborted) render();
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      busy = false;
      if (!controller.signal.aborted)
        void panel.webview.postMessage({ ready: true });
      void followSelection();
    }
  });
  panel.onDidDispose(() => {
    controller.abort();
    subscription.dispose();
    sync.dispose();
  });
}

function relationView(
  root: string,
  tabs: string[],
  active: number,
  back: boolean,
  forward: boolean,
  expanded: Set<string>,
  records: Map<string, Transaction>,
  edges: Map<string, Link[]>,
  unavailable: Set<string>,
  incomplete: Set<string>,
  options: ViewOptions,
) {
  const nonce = randomBytes(16).toString("hex");
  const escape = (value: string) =>
    value.replace(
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
  const label = (id: string) =>
    records.get(id)?.nativeTransaction.label || "Transaction";
  const button = (action: string, id: string, title: string) =>
    `<button type="button" data-action="${action}" data-id="${escape(id)}">${title}</button>`;
  const seen = new Set<string>();
  const visible = (id: string) =>
    (edges.get(id) ?? []).filter(
      (link) => !options.hiddenRelations.has(relationKey(link)),
    );
  const attributeNames = [
    ...new Set(
      [...records.values()].flatMap(({ nativeTransaction }) =>
        nativeTransaction.attributes.map((attr) => attr.name),
      ),
    ),
  ].sort();
  const relationNames = [
    ...new Set([...edges.values()].flatMap((links) => links.map(relationKey))),
  ].sort();
  const columnNames = [...options.columns];
  const firstFinding = options.findingPage * findingsPerPage;
  const lastFinding = Math.min(firstFinding + findingsPerPage, options.findings.length);
  function renderNode(id: string, link?: Link): string {
    const event = records.get(id);
    const title = escape(label(id) + " · #" + id);
    const role = link
      ? `<span class="role">${escape(relationKey(link))}</span>`
      : "";
    if (!event)
      return `<li>${role} ${title} · ${unavailable.has(id) ? "Record unavailable" : "Expand its parent to load"}</li>`;
    if (seen.has(id))
      return `<li>${role} ${title} · Already shown ${button("root", id, "Set as root")}</li>`;
    seen.add(id);
    const { stream, attributes } = event.nativeTransaction;
    const descendants = visible(id).filter((item) => item.hierarchical);
    const isExpanded = expanded.has(id);
    const selected = options.selected === id;
    return `<li class="record" data-transaction="${escape(id)}"${selected ? ' aria-current="true"' : ""}>
      <div class="record-title">${role} ${button("select", id, title)} <span>${escape(stream)}</span></div>
      ${
        columnNames.length
          ? `<div class="columns">${columnNames
              .map((name) => {
                const attr = attributes.find((attr) => attr.name === name);
                const value = !attr
                  ? "—"
                  : attr.format === "unavailable"
                    ? "Unavailable"
                    : attr.value;
                return `<span><b>${escape(name)}</b><code>${escape(value)}</code></span>`;
              })
              .join("")}</div>`
          : ""
      }
      <div class="actions">${event.tick === undefined ? "" : button("start", id, "Start · " + escape(event.tick))}
        ${event.endTick === undefined ? "" : button("end", id, "End · " + escape(event.endTick))}
        ${id === root ? "" : button("root", id, "Set as root") + button("tab", id, "Open in tab")}
        ${descendants.length ? button(isExpanded ? "fold" : "expand", id, isExpanded ? "Collapse children" : "Expand children") : ""}
      </div>
      ${incomplete.has(id) ? "<p>Recorded relationship coverage is incomplete.</p>" : ""}
      ${
        attributes.length
          ? `<details><summary>Attributes</summary><dl>${attributes
              .map(
                (attr) =>
                  "<dt>" +
                  escape(attr.name) +
                  "</dt><dd>" +
                  escape(
                    attr.format === "unavailable" ? "Unavailable" : attr.value,
                  ) +
                  "</dd>",
              )
              .join("")}</dl></details>`
          : ""
      }
      ${isExpanded && descendants.length ? "<ul>" + descendants.map((item) => renderNode(item.id, item)).join("") + "</ul>" : ""}
    </li>`;
  }
  const hierarchy = renderNode(root);
  const other = options.showOther
    ? visible(root).filter((link) => !link.hierarchical)
    : [];
  const check = (
    name: string,
    value: string,
    checked: boolean,
    title: string,
  ) =>
    `<label><input type="checkbox" name="${name}" value="${escape(value)}" ${checked ? "checked" : ""}> ${escape(title)}</label>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { padding:1rem; color:var(--vscode-foreground); }
      .actions, nav { display:flex; align-items:center; flex-wrap:wrap; gap:.35rem; }
      nav { margin:.6rem 0; }
      button { font:inherit; padding:.25rem .45rem; color:var(--vscode-button-secondaryForeground);
        background:var(--vscode-button-secondaryBackground); border:1px solid transparent; cursor:pointer; }
      button:disabled { opacity:.5; cursor:default; }
      [aria-pressed=true] { border-color:var(--vscode-focusBorder); }
      ul { list-style:none; padding-inline-start:1rem; }
      body > ul { padding-inline-start:0; }
      li { padding:.5rem; border-inline-start:1px solid var(--vscode-panel-border); overflow-wrap:anywhere; }
      .record[aria-current] > .record-title { background:var(--vscode-list-activeSelectionBackground); color:var(--vscode-list-activeSelectionForeground); }
      .columns { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr)); gap:.35rem; }
      .columns span { padding:.25rem .4rem; border:1px solid var(--vscode-panel-border); }
      .columns code { display:block; margin-top:.25rem; }
      fieldset { border:1px solid var(--vscode-panel-border); margin:.35rem 0; }
      fieldset label { display:inline-block; margin:.25rem .6rem .25rem 0; }
      input[type=search] { font:inherit; color:var(--vscode-input-foreground); background:var(--vscode-input-background); padding:.3rem; }
      #find { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; margin:.75rem 0; }
      .findings { max-height:15rem; overflow:auto; }
      strong { margin-inline-end:.35rem; }
      .role, .record-title span { color:var(--vscode-descriptionForeground); }
      .actions { margin:.35rem 0; }
      dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:.3rem 1rem; margin:.4rem 0; }
      dd { margin:0; font-family:var(--vscode-editor-font-family); }
    </style></head><body>
    <h2>Transaction relations</h2>
    ${check("synchronize", "yes", options.synchronize, "Synchronize selection")}
    <nav aria-label="Root transactions">${tabs
      .map(
        (id, index) => `<button type="button" data-action="switch"
      data-index="${index}" aria-pressed="${active === index}">${escape(label(id) + " · #" + id)}</button>`,
      )
      .join("")}</nav>
    <nav aria-label="History">
      <button type="button" data-action="back" ${back ? "" : "disabled"}>Back</button>
      <button type="button" data-action="forward" ${forward ? "" : "disabled"}>Forward</button>
      <button type="button" data-action="expandLevel">Expand one level</button>
      <button type="button" data-action="collapse">Collapse all</button>
    </nav>
    <form id="find">
      <input name="query" type="search" aria-label="Find transaction or attribute" placeholder="Find transaction or attribute" value="${escape(options.query)}">
      ${check("allTabs", "yes", options.allTabs, "All tabs")}
      <button type="submit">Find</button>
      <button type="button" id="cancelFind" hidden>Cancel search</button>
    </form>
    ${options.searchStatus ? `<p role="status">${options.searchStatus}</p>` : ""}
    ${
      options.query.trim()
        ? `<section class="findings" aria-label="Search results">
      <p>${options.findings.length ? options.findings.length + " matches" : "No matches"}</p>
      ${options.findings.length > findingsPerPage ? `<nav aria-label="Search pages">
        <button type="button" data-action="findPage" data-index="${options.findingPage - 1}" ${firstFinding === 0 ? "disabled" : ""}>Previous matches</button>
        <span>${firstFinding + 1}–${lastFinding}</span>
        <button type="button" data-action="findPage" data-index="${options.findingPage + 1}" ${lastFinding === options.findings.length ? "disabled" : ""}>Next matches</button>
      </nav>` : ""}
      ${options.findings
        .slice(firstFinding, lastFinding)
        .map(
          ({ id, tab }, index) => `<button type="button" data-action="finding"
        data-index="${firstFinding + index}">${escape(label(id) + " · #" + id + " · " + label(tabs[tab]))}</button>`,
        )
        .join("")}
    </section>`
        : ""
    }
    <details id="display"><summary>Display options</summary>
      <form id="visibility">
        <fieldset><legend>Relationships</legend>
          ${check("showOther", "yes", options.showOther, "Show other relations")}
          ${relationNames.map((name) => check("relation", name, !options.hiddenRelations.has(name), name)).join("")}
        </fieldset>
        ${
          attributeNames.length
            ? `<fieldset><legend>Attribute columns</legend>
          ${attributeNames.map((name) => check("column", name, options.columns.has(name), name)).join("")}
        </fieldset>`
            : ""
        }
        <button type="submit">Apply display options</button>
      </form>
    </details>
    <ul aria-label="Hierarchy">${hierarchy}</ul>
    ${
      other.length
        ? "<details open><summary>Other relations</summary><ul>" +
          other.map((link) => renderNode(link.id, link)).join("") +
          "</ul></details>"
        : ""
    }
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const cancelFind = document.getElementById('cancelFind');
      let busy = false;
      function send(message) {
        if (busy) return;
        busy = true;
        host.postMessage(message);
      }
      document.addEventListener('click', event => {
        const button = event.target.closest('button[data-action]');
        if (button) send({ action:button.dataset.action, id:button.dataset.id, index:Number(button.dataset.index) });
      });
      document.querySelector('[name=synchronize]').addEventListener('change', event =>
        send({ action:'synchronize', enabled:event.target.checked }));
      document.getElementById('find').addEventListener('submit', event => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.target);
        cancelFind.hidden = false;
        cancelFind.disabled = false;
        send({ action:'find', query:data.get('query'), allTabs:data.has('allTabs') });
      });
      cancelFind.addEventListener('click', () => {
        cancelFind.disabled = true;
        host.postMessage({ action:'cancelFind' });
      });
      document.getElementById('visibility').addEventListener('submit', event => {
        event.preventDefault();
        const data = new FormData(event.target);
        const hiddenRelations = [...event.target.querySelectorAll('[name=relation]:not(:checked)')].map(input => input.value);
        send({ action:'visibility', hiddenRelations, columns:data.getAll('column'), showOther:data.has('showOther') });
      });
      document.querySelector('[aria-current=true]')?.scrollIntoView({ block:'nearest' });
      addEventListener('message', event => {
        if (event.data.ready) {
          busy = false;
          cancelFind.hidden = true;
        }
      });
    </script></body></html>`;
}
