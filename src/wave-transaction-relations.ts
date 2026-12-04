// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import { assertFsdbRecordingIdentity, inspectFsdbRecording } from "./fsdb-recording";
import { dirname, extname, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  readVerificationEvents,
  type VerificationBackend,
  type VerificationEvent,
} from "./verification-events";
import type { BackendProtocol } from "./shared/protocol";
import { displayRadices, formatTransactionAttribute, type DisplayRadix } from "./wave-transaction-attribute";
import { bindTransactionReference, compileTransactionCondition, transactionQuickFilterFields, type TransactionKey } from "./wave-transaction-conditions";
import {
  readVerdiTransactionColumns, verdiColumnIds, verdiTransactionColumns,
  visibleVerdiColumnGroups, writeVerdiTransactionColumns,
} from "./wave-verdi-transaction-columns";
import { femtosecondsPerTick } from "./wave-time";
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
  endpoint: "master" | "slave" | "both";
};
type Finding = { tab: number; id: string; path: Link[] };
type DisplayLayout = {
  version: 1;
  hiddenRelations: string[];
  relationOrder: string[];
  columns: string[];
  columnOrder: string[];
  columnRadices: [string, DisplayRadix][];
  columnPacks?: string[][];
  showOther: boolean;
};
type ViewOptions = {
  hiddenRelations: Set<string>;
  relationOrder: Map<string, number>;
  columns: Set<string>;
  columnOrder: string[];
  columnRadices: Map<string, DisplayRadix>;
  columnPacks: string[][];
  showOther: boolean;
  query: string;
  allTabs: boolean;
  findings: Finding[];
  findingPage: number;
  searchStatus?: string;
  expansionStatus?: string;
  selected?: string;
  selectedPath?: Link[];
  synchronize: boolean;
  showQuickFilter?: boolean;
  quickFilter?: { expression: string; matches: (event: Transaction) => boolean | undefined };
};

const relationKey = (link: Link) => link.role + " · " + link.relation;
const findingsPerPage = 100;

function readDisplayLayout(value: unknown): DisplayLayout {
  const layout = value as DisplayLayout;
  const names = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every(name => typeof name === "string" && name.length > 0) &&
    new Set(list).size === list.length;
  if (!layout || layout.version !== 1 || typeof layout.showOther !== "boolean" ||
      !names(layout.hiddenRelations) || !names(layout.relationOrder) ||
      !names(layout.columns) || !names(layout.columnOrder) ||
      (layout.columnPacks !== undefined && (!Array.isArray(layout.columnPacks) ||
        !layout.columnPacks.every(group => names(group) && group.length > 1) ||
        new Set(layout.columnPacks.flat()).size !== layout.columnPacks.flat().length)) ||
      !Array.isArray(layout.columnRadices) || !layout.columnRadices.every(entry =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" &&
        entry[0].length > 0 && displayRadices.includes(entry[1])) ||
      new Set(layout.columnRadices.map(([name]) => name)).size !== layout.columnRadices.length)
    throw Error("Invalid transaction relation display layout.");
  return layout;
}

function visibleLinks(edges: Map<string, Link[]>, id: string, options: ViewOptions) {
  const links = (edges.get(id) ?? []).filter(link => !options.hiddenRelations.has(relationKey(link)));
  const rank = (link: Link) => options.relationOrder.get(relationKey(link)) ?? options.relationOrder.size;
  return options.relationOrder.size ? links.sort((left, right) => rank(left) - rank(right)) : links;
}

function transactionColumn(event: Transaction, key: string, link?: Link) {
  const { stream, label, category, attributes } = event.nativeTransaction;
  switch (key) {
    case "$stream": return stream;
    case "$label": return label;
    case "$type": return category;
    case "$time":
    case "$beginTime": return event.tick;
    case "$endTime": return event.endTick;
    case "$Relationship": return link?.name;
    case "$tag": return attributes.filter(attr => attr.format === "tag").map(attr => attr.name).join(", ") || undefined;
  }
}

function transactionFilter(
  expression: string,
  scale: string,
  edges: Map<string, Link[]>,
  incomplete: Set<string>,
  reference?: Transaction,
) {
  const condition = compileTransactionCondition(bindTransactionReference(expression, reference));
  const usesRelations = condition.keys.some(key => key.startsWith("relation:"));
  const fallbackScale = BigInt(femtosecondsPerTick(scale));
  return (event: Transaction) => {
    const { id, stream, label, category, attributes } = event.nativeTransaction;
    if (usesRelations && incomplete.has(id)) return undefined;
    const time = event.nativeTime;
    const value = (key: string): TransactionKey | undefined => {
      switch (key) {
        case "transaction": return ["text", label];
        case "stream": return ["text", stream];
        case "type": return ["text", category ? category[0].toUpperCase() + category.slice(1) : "Unknown"];
        case "start": {
          const tick = time?.start ?? event.tick;
          return tick === undefined ? undefined : ["integer", tick];
        }
        case "end": {
          const tick = time ? time.end : event.endTick;
          return tick === undefined ? undefined : ["integer", tick];
        }
        case "unfinished": return (time ? time.end : event.endTick) === undefined ? ["integer", "1"] : undefined;
      }
      if (key.startsWith("relation:")) {
        const links = edges.get(id) ?? [];
        if (key === "relation:any") return links.length ? ["tag", ""] : undefined;
        const [, direction, name] = /^relation:([^:]+):(.*)$/.exec(key) ?? [];
        const found = links.some(link => link.name === name &&
          (direction === "both" || link.endpoint === "both" ||
            link.endpoint === (direction === "from" ? "slave" : "master")));
        return found ? ["tag", ""] : undefined;
      }
      if (key.startsWith("presence:")) {
        const [, kind, name] = /^presence:([^:]+)(?::(.*))?$/.exec(key) ?? [];
        const present = attributes.some(attr => (!name || attr.name === name) &&
          (kind === "attribute" || attr.format === "tag"));
        return present ? ["integer", "1"] : undefined;
      }
      const attr = attributes.find(item => item.name === key.slice("attribute:".length));
      if (attr && attr.format !== "unavailable") return [attr.format, attr.value];
    };
    return condition.matches(value, time ? BigInt(time.scaleFs) : fallbackScale);
  };
}

export function transactionClassName(event: VerificationEvent) {
  const attribute = event.nativeTransaction?.attributes.find(({ name }) => name === "class_name");
  return attribute?.format === "text" ? attribute.value.trim() || undefined : undefined;
}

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
      endpoint: master === slave ? "both" : "master",
      hierarchical: ["parent-child", "belong-to", "annotate-to"].includes(relation) });
    if (master !== slave)
      add(slave, { id: master, name, relation, role: roles?.[1] ?? "Master", endpoint: "slave", hierarchical: false });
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
  openClass?: (event: VerificationEvent, className: string) => Promise<void>,
  expectedIdentity?: string,
) {
  const origin = Symbol();
  const snapshot = await inspectFsdbRecording(file);
  const identity = snapshot?.identity;
  if (expectedIdentity !== undefined && identity !== expectedIdentity)
    throw Error("The FSDB changed. Reopen the relationship navigator to read the new recording.");
  const recording = transactionRecording(file, snapshot?.segmented ? identity : undefined);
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
        recordingIdentity: identity,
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
      await assertFsdbRecordingIdentity(file, identity);
      operation.throwIfAborted();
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
    relationOrder: new Map(),
    columns: new Set(),
    columnOrder: [],
    columnRadices: new Map(),
    columnPacks: [],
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
  let expansion: AbortController | undefined;
  let pendingSelection: string | undefined;
  let nativeColumnIds = new Map<string, string>();
  const tabRoot = (index: number) => tabs[index].history[tabs[index].position];
  const visible = (id: string) => visibleLinks(edges, id, options);
  const hierarchy = (id: string) =>
    visible(id).filter((link) => link.hierarchical);

  function applyDisplayLayout(layout: DisplayLayout) {
    const { showOther, hiddenRelations, relationOrder, columns, columnOrder, columnRadices } = layout;
    const changedVisibility = showOther !== options.showOther ||
      hiddenRelations.length !== options.hiddenRelations.size ||
      hiddenRelations.some(name => !options.hiddenRelations.has(name));
    Object.assign(options, {
      showOther,
      hiddenRelations: new Set(hiddenRelations),
      relationOrder: new Map(relationOrder.map((name, index) => [name, index])),
      columns: new Set(columns),
      columnOrder,
      columnRadices: new Map(columnRadices),
      columnPacks: layout.columnPacks ?? [],
    });
    if (changedVisibility) {
      Object.assign(options, {
        query: "", findings: [], findingPage: 0, searchStatus: undefined,
        selected: undefined, selectedPath: undefined,
      });
    }
  }

  async function expandLevels(levels: number, operation: AbortSignal) {
    const current = tabs[active];
    const root = tabRoot(active);
    let frontier: string[] = [];
    const visited = new Set<string>();
    const children = (id: string) => hierarchy(id).map(link => link.id);
    const otherRoots = options.showOther ? visible(root).filter(link => !link.hierarchical).map(link => link.id) : [];
    const walkExpanded = (queue: string[]) => {
      frontier = [];
      for (const id of queue) {
        if (visited.has(id) || !records.has(id)) continue;
        visited.add(id);
        if (current.expanded.has(id)) queue.push(...children(id));
        else if (children(id).length) frontier.push(id);
      }
    };
    walkExpanded([root, ...otherRoots]);
    for (let level = 0; level < levels && frontier.length; level++) {
      operation.throwIfAborted();
      const next = frontier.flatMap(children);
      await load(next, operation);
      operation.throwIfAborted();
      for (const id of frontier) current.expanded.add(id);
      walkExpanded(next);
      if (frontier.length && level + 1 < levels) await setImmediate(undefined, { signal: operation });
    }
  }

  async function find(query: string, allTabs: boolean, operation: AbortSignal) {
    const match = query.trim().toLowerCase();
    const findings: Finding[] = [];
    let partial = false;
    if (!match) return { findings, partial };
    for (const tab of allTabs ? tabs.map((_, index) => index) : [active]) {
      const root = tabRoot(tab);
      const visited = new Set([root]);
      const matches = new Map<string, Finding>();
      const matchesRelation = new Set<string>();
      let layer = [{ id: root, path: [] as Link[] }];
      while (layer.length) {
        await load(layer.map(({ id }) => id), operation);
        operation.throwIfAborted();
        const next: typeof layer = [];
        for (const { id, path } of layer) {
          const record = records.get(id)?.nativeTransaction;
          partial ||= !record || incomplete.has(id);
          if (!record) continue;
          const values = [
            id,
            record.label,
            record.stream,
            ...record.attributes.flatMap((attr) => [attr.name, attr.value]),
          ];
          if (!matches.has(id) && values.some((value) => value.toLowerCase().includes(match)))
            matches.set(id, { tab, id, path });
          const links =
            id === root && options.showOther ? visible(id) : hierarchy(id);
          for (const link of links) {
            if (!matchesRelation.has(link.id) &&
                (relationKey(link).toLowerCase().includes(match) || link.name.toLowerCase().includes(match))) {
              // A shared endpoint may have another discovery path. Keep the
              // path containing the matching relationship for navigation.
              matchesRelation.add(link.id);
              matches.set(link.id, { tab, id: link.id, path: [...path, link] });
            }
            if (visited.has(link.id)) continue;
            visited.add(link.id);
            next.push({
              id: link.id,
              path: [...path, link],
            });
          }
        }
        layer = next;
      }
      for (const [id, finding] of matches) {
        const record = records.get(id);
        const filtered = record && options.quickFilter?.matches(record);
        if (record && options.quickFilter && filtered === undefined) partial = true;
        if (record && (id === root || !options.quickFilter || filtered))
          findings.push(finding);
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
      openClass !== undefined,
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
      Object.assign(options, { selected: id, selectedPath: undefined, query: "", findings: [] });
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
    if (message.action === "cancelExpansion") {
      expansion?.abort();
      return;
    }
    if (busy || controller.signal.aborted) return;
    const current = tabs[active];
    const { action, id, index } = message;
    busy = true;
    try {
      await assertFsdbRecordingIdentity(file, identity);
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
          Object.assign(options, { query, allTabs, findings, findingPage: 0, selected: undefined, selectedPath: undefined,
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
        const ancestors = tabs[active].expanded;
        if (finding.path.length) ancestors.add(tabRoot(active));
        for (const link of finding.path.slice(0, -1)) ancestors.add(link.id);
        options.selected = finding.id;
        options.selectedPath = finding.path;
        if (options.synchronize)
          selectTransaction(selections, recording, finding.id, origin);
      } else if (action === "visibility" || action === "saveDisplay" || action === "exportVerdiColumns") {
        const layout = readDisplayLayout({
          version: 1,
          hiddenRelations: message.hiddenRelations,
          relationOrder: message.relationOrder ?? [...options.relationOrder.keys()],
          columns: message.columns,
          columnOrder: message.columnOrder ?? options.columnOrder,
          columnRadices: message.columnRadices ?? [...options.columnRadices],
          columnPacks: options.columnPacks,
          showOther: message.showOther,
        });
        if (action !== "visibility") {
          const native = action === "exportVerdiColumns";
          const contents = native
            ? writeVerdiTransactionColumns(resolve(file), layout.columnOrder, new Set(layout.columns), nativeColumnIds, layout.columnPacks)
            : JSON.stringify(layout, null, 2) + "\n";
          const target = await code.window.showSaveDialog({
            defaultUri: code.Uri.file(join(dirname(file), native ? "transaction-columns.flt" : "transaction-relations.json")),
            filters: native ? { "Verdi transaction columns": ["flt"] } : { "Transaction relation layout": ["json"] },
            title: native ? "Export Verdi transaction columns" : "Save relation display options",
          });
          if (target && !controller.signal.aborted)
            await code.workspace.fs.writeFile(target, Buffer.from(contents));
          return;
        }
        applyDisplayLayout(layout);
      } else if (action === "restoreDisplay") {
        const [source] = await code.window.showOpenDialog({
          canSelectMany: false,
          filters: { "Transaction relation layouts": ["json", "flt"] },
          title: "Restore relation display options",
        }) ?? [];
        if (!source || controller.signal.aborted) return;
        const bytes = await code.workspace.fs.readFile(source);
        if (controller.signal.aborted) return;
        const text = Buffer.from(bytes).toString("utf8");
        if (extname(source.fsPath).toLowerCase() === ".flt") {
          const native = readVerdiTransactionColumns(text);
          const ids = await verdiColumnIds(native, source.fsPath, file);
          if (controller.signal.aborted) return;
          nativeColumnIds = ids;
          options.columnOrder = native.entries.map(entry => entry.name);
          options.columns = new Set(native.entries.filter(entry => entry.visible).map(entry => entry.name));
          options.columnPacks = visibleVerdiColumnGroups(native.entries).filter(group => group.length > 1);
        } else applyDisplayLayout(readDisplayLayout(JSON.parse(text)));
      } else if (action === "toggleQuickFilter") {
        options.showQuickFilter = !options.showQuickFilter;
      } else if (action === "clearQuickFilter" || (action === "applyQuickFilter" && typeof message.expression === "string")) {
        const expression = action === "clearQuickFilter" ? "" : message.expression.trim();
        const reference = options.selected && records.get(options.selected);
        options.quickFilter = expression
          ? { expression, matches: transactionFilter(expression, scale, edges, incomplete, reference || undefined) }
          : undefined;
        Object.assign(options, { query: "", findings: [], findingPage: 0, searchStatus: undefined });
      } else if (action === "expandLevel" ||
          (action === "expandLevels" && Number.isSafeInteger(message.levels) && message.levels > 0)) {
        const operation = expansion = new AbortController();
        options.expansionStatus = undefined;
        try {
          await expandLevels(action === "expandLevel" ? 1 : message.levels,
            AbortSignal.any([controller.signal, operation.signal]));
        } catch (error) {
          if (!operation.signal.aborted) throw error;
          options.expansionStatus = "Expansion canceled.";
        } finally {
          expansion = undefined;
        }
      } else if (action === "classDefinition" && openClass) {
        const event = records.get(id);
        const className = event && transactionClassName(event);
        if (event && className) await openClass(event, className);
        return;
      } else if (action === "switch" && Number.isInteger(index) && tabs[index])
        active = index;
      else if (action === "duplicateTab") {
        tabs.push({ history: [...current.history], position: current.position, expanded: new Set(current.expanded) });
        active = tabs.length - 1;
      } else if (action === "closeTab" && active > 0) {
        tabs.splice(active, 1);
        active = Math.min(active, tabs.length - 1);
      } else if (action === "back" && current.position > 0) current.position--;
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
          if (options.selected !== id) options.selectedPath = undefined;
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
        action === "duplicateTab" ||
        action === "closeTab" ||
        (action === "switch" && !options.allTabs)
      ) {
        options.findings = [];
        options.query = "";
        options.selected = undefined;
        options.selectedPath = undefined;
        options.searchStatus = undefined;
      }
      if (action === "switch") options.selectedPath = undefined;
      if (["root", "back", "forward", "tab", "switch", "duplicateTab", "closeTab", "collapse", "visibility", "restoreDisplay"].includes(action))
        options.expansionStatus = undefined;
      if (
        ["root", "tab", "switch", "duplicateTab", "closeTab", "back", "forward"].includes(action) &&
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
  canOpenClass: boolean,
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
  const displayLinks = (id: string) => visibleLinks(edges, id, options);
  const matching = new Set<string>();
  let partialFilter = false;
  if (options.quickFilter) {
    const queue = [root];
    const visited = new Set(queue);
    const parents = new Map<string, string[]>();
    const matched: string[] = [];
    for (const id of queue) {
      const event = records.get(id);
      const result = event && options.quickFilter.matches(event);
      if (result) matched.push(id);
      if (result === undefined) partialFilter = true;
      for (const link of displayLinks(id)) {
        if (link.hierarchical ? !expanded.has(id) : id !== root || !options.showOther) continue;
        if (!visited.has(link.id)) {
          visited.add(link.id);
          queue.push(link.id);
        }
        const incoming = parents.get(link.id) ?? [];
        incoming.push(id);
        parents.set(link.id, incoming);
      }
    }
    for (const id of matched) {
      if (matching.has(id)) continue;
      matching.add(id);
      matched.push(...(parents.get(id) ?? []));
    }
  }
  const visible = (id: string) => displayLinks(id).filter(link => !options.quickFilter || matching.has(link.id));
  const preferred = new Map<string, number>();
  const path = options.selectedPath;
  let visiblePath = !!path;
  if (path) {
    let parent = root;
    preferred.set(root, 0);
    for (const [index, link] of path.entries()) {
      const linkVisible = link.hierarchical ? expanded.has(parent) : index === 0 && options.showOther;
      if (!linkVisible || !visible(parent).includes(link)) {
        visiblePath = false;
        preferred.clear();
        break;
      }
      if (!preferred.has(link.id)) preferred.set(link.id, index + 1);
      parent = link.id;
    }
  }
  const recordedAttributes = new Set<string>();
  for (const { nativeTransaction } of records.values())
    for (const { name } of nativeTransaction.attributes) recordedAttributes.add(name);
  const attributeNames = [...new Set([...options.columnOrder, ...[...recordedAttributes].sort()])];
  const builtins = new Set<string>(verdiTransactionColumns);
  const relationNames = [
    ...new Set([...options.relationOrder.keys(), ...[...edges.values()].flatMap(links => links.map(relationKey))]),
  ];
  const columnNames = attributeNames.filter(name => options.columns.has(name));
  const packs = new Map(options.columnPacks.flatMap((group, index) =>
    group.map(name => [name, String(index + 1)] as const)));
  const displayColumns = visibleVerdiColumnGroups(columnNames.map(name =>
    ({ name, visible: true, pack: packs.get(name) })));
  const selectedRecord = options.selected === undefined ? undefined : records.get(options.selected);
  const filterFields = selectedRecord ? transactionQuickFilterFields(selectedRecord) : [];
  const firstFinding = options.findingPage * findingsPerPage;
  const lastFinding = Math.min(firstFinding + findingsPerPage, options.findings.length);
  function renderNode(id: string, link?: Link, pathDepth = -1): string {
    const event = records.get(id);
    const title = escape(label(id) + " · #" + id);
    const role = link
      ? `<span class="role">${escape(relationKey(link))}</span>`
      : "";
    if (!event)
      return `<li>${role} ${title} · ${unavailable.has(id) ? "Record unavailable" : "Expand its parent to load"}</li>`;
    const selected = options.selected === id && (!visiblePath || pathDepth === path?.length);
    const current = selected ? ' aria-current="true"' : "";
    const reserved = preferred.get(id);
    if (seen.has(id) || (reserved !== undefined && reserved !== pathDepth)) {
      if (selected)
        return `<li class="record"${current}><div class="record-title">${role} ${title}</div>
          ${button("root", id, "Set as root")}</li>`;
      return `<li>${role} ${title} · Already shown ${button("root", id, "Set as root")}</li>`;
    }
    seen.add(id);
    const { stream, attributes } = event.nativeTransaction;
    const className = canOpenClass ? transactionClassName(event) : undefined;
    const descendants = visible(id).filter((item) => item.hierarchical);
    const hasChildren = displayLinks(id).some(item => item.hierarchical);
    const isExpanded = expanded.has(id);
    return `<li class="record" data-transaction="${escape(id)}"${current}>
      <div class="record-title">${role} ${button("select", id, title)} <span>${escape(stream)}</span></div>
      ${
        displayColumns.length
          ? `<div class="columns">${displayColumns
              .map(group => {
                const values = group.map(name => {
                  if (builtins.has(name)) return transactionColumn(event, name, link) ?? "—";
                  const attr = attributes.find(attr => attr.name === name);
                  return attr?.format === "unavailable" ? "Unavailable" :
                    formatTransactionAttribute(attr, options.columnRadices.get(name));
                });
                return `<span><b>${escape(group.join(" / "))}</b><code>${escape(values.join(" / "))}</code></span>`;
              })
              .join("")}</div>`
          : ""
      }
      <div class="actions">${event.tick === undefined ? "" : button("start", id, "Start · " + escape(event.tick))}
        ${event.endTick === undefined ? "" : button("end", id, "End · " + escape(event.endTick))}
        ${className ? button("classDefinition", id, "Go to class definition") : ""}
        ${id === root ? "" : button("root", id, "Set as root") + button("tab", id, "Open in tab")}
        ${hasChildren ? button(isExpanded ? "fold" : "expand", id, isExpanded ? "Collapse children" : "Expand children") : ""}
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
      ${isExpanded && descendants.length ? "<ul>" + descendants.map(item =>
        renderNode(item.id, item, pathDepth >= 0 && path?.[pathDepth] === item ? pathDepth + 1 : -1)).join("") + "</ul>" : ""}
    </li>`;
  }
  const hierarchy = renderNode(root, undefined, 0);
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
  const orderedChecks = (group: string, names: string[], checked: (name: string) => boolean) =>
    `<ul class="display-order" data-order="${group}">${names.map((name, index) =>
      `<li>${check(group, name, checked(name), name)}
        ${group === "column" && !builtins.has(name) ? `<select data-radix="${escape(name)}" aria-label="Radix for ${escape(name)}">${displayRadices
          .map(radix => `<option${radix === (options.columnRadices.get(name) ?? "Raw") ? " selected" : ""}>${radix}</option>`)
          .join("")}</select>` : group === "column" ? "<span></span>" : ""}
        <button type="button" data-move="up" aria-label="Move ${escape(name)} up" ${index === 0 ? "disabled" : ""}>↑</button>
        <button type="button" data-move="down" aria-label="Move ${escape(name)} down" ${index === names.length - 1 ? "disabled" : ""}>↓</button>
      </li>`).join("")}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { padding:1rem; color:var(--vscode-foreground); }
      .actions, nav, #expand-levels { display:flex; align-items:center; flex-wrap:wrap; gap:.35rem; }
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
      .display-order { padding:0; margin:.25rem 0; }
      .display-order li { display:grid; grid-template-columns:minmax(0,1fr) auto auto; align-items:center; gap:.25rem; padding:.2rem .4rem; }
      .display-order[data-order=column] li { grid-template-columns:minmax(0,1fr) auto auto auto; }
      select { font:inherit; color:var(--vscode-dropdown-foreground); background:var(--vscode-dropdown-background); }
      input[type=search], input[type=number] { font:inherit; color:var(--vscode-input-foreground); background:var(--vscode-input-background); padding:.3rem; }
      input[type=number] { width:5em; }
      #find { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; margin:.75rem 0; }
      #quick-filter { display:grid; gap:.4rem; max-width:46rem; margin:1rem 0; }
      #quick-filter label { display:block; }
      #quick-filter textarea { font:inherit; min-height:3rem; color:var(--vscode-input-foreground); background:var(--vscode-input-background); }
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
      <button type="button" data-action="duplicateTab">Duplicate tab</button>
      <button type="button" data-action="closeTab" ${active === 0 ? "disabled" : ""}>Close tab</button>
      <button type="button" data-action="toggleQuickFilter" aria-pressed="${!!options.showQuickFilter}">Quick Filter</button>
    </nav>
    ${options.showQuickFilter ? `<form id="quick-filter">
      <fieldset><legend>Match selected transaction</legend>
        ${filterFields.length ? filterFields.map(({ label: name, description, clause }) =>
          `<label><input type="checkbox" data-clause="${escape(clause)}"> ${escape(name)} <code>${escape(description)}</code></label>`).join("") :
          "<p>Select a transaction to build a filter from its attributes.</p>"}
      </fieldset>
      <label for="quick-expression">Transaction expression</label>
      <textarea id="quick-expression" maxlength="4096">${escape(options.quickFilter?.expression ?? "")}</textarea>
      <div class="actions">
        <button type="submit">Filter transactions</button>
        <button type="button" id="clear-quick-filter">Clear filter</button>
      </div>
    </form>` : ""}
    ${options.quickFilter ? `<p role="status">Active filter <code>${escape(options.quickFilter.expression)}</code></p>` : ""}
    ${partialFilter ? '<p role="status">Some transactions lacked enough recorded evidence to evaluate this filter.</p>' : ""}
    <form id="expand-levels">
      <label for="levels">Levels</label>
      <input id="levels" name="levels" type="number" min="1" step="1" value="2" required>
      <button type="submit">Expand levels</button>
      <button type="button" id="cancelExpansion" hidden>Cancel expansion</button>
    </form>
    ${options.expansionStatus ? `<p role="status">${options.expansionStatus}</p>` : ""}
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
          ${orderedChecks("relation", relationNames, name => !options.hiddenRelations.has(name))}
        </fieldset>
        ${
          attributeNames.length
            ? `<fieldset><legend>Attribute columns</legend>
          ${orderedChecks("column", attributeNames, name => options.columns.has(name))}
        </fieldset>`
            : ""
        }
        <button type="submit">Apply display options</button>
        <button type="submit" value="saveDisplay">Save display options</button>
        <button type="submit" value="exportVerdiColumns">Export Verdi columns</button>
        <button type="button" data-action="restoreDisplay">Restore display options</button>
      </form>
    </details>
    <ul aria-label="Hierarchy">${hierarchy}</ul>
    ${
      other.length
        ? "<details open><summary>Other relations</summary><ul>" +
          other.map(link => renderNode(link.id, link, path?.[0] === link ? 1 : -1)).join("") +
          "</ul></details>"
        : ""
    }
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const cancelFind = document.getElementById('cancelFind');
      const cancelExpansion = document.getElementById('cancelExpansion');
      let busy = false;
      function send(message) {
        if (busy) return;
        busy = true;
        if (message.action === 'expandLevels' || message.action === 'expandLevel') {
          cancelExpansion.hidden = false;
          cancelExpansion.disabled = false;
        }
        host.postMessage(message);
      }
      document.addEventListener('click', event => {
        const button = event.target.closest('button[data-action]');
        if (button?.dataset.action === 'switch' && button.getAttribute('aria-pressed') === 'true') return;
        if (button) send({ action:button.dataset.action, id:button.dataset.id, index:Number(button.dataset.index) });
      });
      document.querySelector('nav[aria-label="Root transactions"]').addEventListener('dblclick', event => {
        if (event.target.closest('button[aria-pressed="true"]')) send({ action:'duplicateTab' });
      });
      document.querySelector('[name=synchronize]').addEventListener('change', event =>
        send({ action:'synchronize', enabled:event.target.checked }));
      const quickFilter = document.getElementById('quick-filter');
      if (quickFilter) {
        const expression = document.getElementById('quick-expression');
        quickFilter.addEventListener('change', event => {
          if (event.target.matches('[data-clause]'))
            expression.value = [...quickFilter.querySelectorAll('[data-clause]:checked')]
              .map(input => input.dataset.clause).join(' && ');
        });
        quickFilter.addEventListener('submit', event => {
          event.preventDefault();
          send({ action:'applyQuickFilter', expression:expression.value });
        });
        document.getElementById('clear-quick-filter').addEventListener('click', () => send({ action:'clearQuickFilter' }));
      }
      document.getElementById('expand-levels').addEventListener('submit', event => {
        event.preventDefault();
        send({ action:'expandLevels', levels:Number(new FormData(event.target).get('levels')) });
      });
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
      cancelExpansion.addEventListener('click', () => {
        cancelExpansion.disabled = true;
        host.postMessage({ action:'cancelExpansion' });
      });
      const displayForm = document.getElementById('visibility');
      displayForm.addEventListener('click', event => {
        const button = event.target.closest('button[data-move]');
        if (!button) return;
        const row = button.closest('li');
        const list = row.parentElement;
        if (button.dataset.move === 'up') list.insertBefore(row, row.previousElementSibling);
        else list.insertBefore(row.nextElementSibling, row);
        list.dataset.reordered = 'true';
        for (const item of list.children) {
          item.querySelector('[data-move=up]').disabled = !item.previousElementSibling;
          item.querySelector('[data-move=down]').disabled = !item.nextElementSibling;
        }
        (button.disabled ? row.querySelector('button:not(:disabled)') : button)?.focus();
      });
      displayForm.addEventListener('submit', event => {
        event.preventDefault();
        const data = new FormData(event.target);
        const hiddenRelations = [...event.target.querySelectorAll('[name=relation]:not(:checked)')].map(input => input.value);
        const order = group => [...event.target.querySelectorAll('[name=' + group + ']')].map(input => input.value);
        const reordered = event.target.querySelector('[data-order=relation][data-reordered]');
        const columnRadices = [...event.target.querySelectorAll('[data-radix]')]
          .filter(select => select.value !== 'Raw').map(select => [select.dataset.radix, select.value]);
        send({ action:event.submitter?.value || 'visibility',
          hiddenRelations, columns:data.getAll('column'), showOther:data.has('showOther'),
          columnOrder:order('column'), columnRadices, ...(reordered ? { relationOrder:order('relation') } : {}) });
      });
      document.querySelector('[aria-current=true]')?.scrollIntoView({ block:'nearest' });
      addEventListener('message', event => {
        if (event.data.ready) {
          busy = false;
          cancelFind.hidden = true;
          cancelExpansion.hidden = true;
        }
      });
    </script></body></html>`;
}
