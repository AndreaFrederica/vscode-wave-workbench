// SPDX-License-Identifier: MPL-2.0

import type { WaveTick } from "./shared/wave-tick";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import type * as vscode from "vscode";
import { editWaveView } from "./wave-view-tools";
import { splitHdlPath } from "./hdl-path";
import {
  comparisonPlotRange,
  comparisonReportOutput,
  createComparisonRunner,
  comparisonSettingsFor,
  referenceWindowFor,
  type ComparisonResult,
} from "./wave-compare-run";
import {
  comparisonSelection,
  parseComparisonOptions,
  saveComparisonProject,
  type ComparisonProject,
} from "./wave-compare-project";
import { comparisonWaveSignal, comparisonWaveSignals, femtosecondsPerTick } from "./wave-compare";
import { compileNCompareRules } from "./wave-ncompare";
import { timeFs } from "./wave-time";
import { mappedChangeOrders } from "./wave-ordered-projection";
import { vhdlAggregateTraceMembers } from "./wave-aggregate-trace";
import { findVhdlComparisonAggregate } from "./wave-compare-array";
import { traceComparisonDivergence } from "./wave-divergence";
import type { Viewer } from "./viewer";
import type { createWaveFiles } from "./wave-files";
import type { createWaveSourceNavigation } from "./wave-source-navigation";
import type { createWaveTraceView } from "./wave-trace-view";
import type { ReportError } from "./wave-extension-types";

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );

function differenceTimes(result: ComparisonResult, item: ComparisonResult["differences"][number]) {
  const { alignment } = comparisonSettingsFor(result, item.pair);
  const offset = BigInt(alignment.candidateOffsetFs ?? "0");
  const candidateSample = item.candidateSampleFs ?? (alignment.mode === "cycle"
    ? String(BigInt(item.candidateTick) * femtosecondsPerTick(result.candidate.scale)) : undefined);
  const candidateStart = item.candidateStartFs ?? candidateSample ?? String(BigInt(item.startFs) - offset);
  const candidateEnd = item.candidateEndFsExclusive ?? (candidateSample === undefined
    ? String(BigInt(item.endFsExclusive) - offset) : candidateStart);
  return { candidateSample, candidateStart, candidateEnd };
}

function differenceProperties(result: ComparisonResult, item: ComparisonResult["differences"][number]) {
  const pair = result.pairs[item.pair];
  const settings = comparisonSettingsFor(result, item.pair);
  const { candidateSample, candidateStart, candidateEnd } = differenceTimes(result, item);
  const window = settings.windows?.find(({ index }) => index === item.window);
  const interval = (start: string, end: string) => start === end
    ? start + " fs" : start + " → " + end + " fs";
  const value = (side: "reference" | "candidate") => item.orderedChanges?.[side]?.join(" → ") ||
    (side === "reference" ? item.referenceValue : item.candidateValue);
  const entries = [
    ["基准波形", result.reference.path],
    ["待测波形", result.candidate.path],
    ["基准信号", pair.reference],
    ["待测信号", pair.candidate],
    ["基准差异时间", interval(item.startFs, item.endFsExclusive)],
    ["待测差异时间", interval(candidateStart, candidateEnd)],
    ["基准原始 tick", item.referenceTick],
    ["待测原始 tick", item.candidateTick],
    ["基准值", value("reference")],
    ["待测值", value("candidate")],
  ];
  if (item.referenceSampleFs !== undefined) entries.push(["基准采样", item.referenceSampleFs + " fs"]);
  if (candidateSample !== undefined) entries.push(["待测采样", candidateSample + " fs"]);
  if (item.cycle !== undefined) entries.push(["拍号（从 0 开始）", String(item.cycle)]);
  if (item.nativeCode !== undefined) entries.push(["nCompare 记录类型", String(item.nativeCode)]);
  const referenceRange = window?.reference ?? settings.range;
  const candidateRange = window ? window.candidate : settings.candidateRange;
  if (referenceRange) entries.push(["基准比较窗", interval(referenceRange.startFs, referenceRange.endFs)]);
  if (candidateRange) entries.push(["待测比较窗", interval(candidateRange.startFs, candidateRange.endFs)]);
  const yesNo = (value: boolean) => value ? "是" : "否";
  const { options } = settings;
  const native = result.nativeReport?.pairProperties?.[item.pair];
  const shift = settings.alignment.candidateOffsetFs;
  if (shift !== undefined) entries.push(["待测时间偏移", shift + " fs"]);
  if (options.edgeTolerance) entries.push(["边沿容差", options.edgeTolerance.earlyFs + " fs / " + options.edgeTolerance.lateFs + " fs"]);
  if (options.ignoreX !== undefined) entries.push(["忽略 X", yesNo(options.ignoreX)]);
  if (options.ignoreZ !== undefined) entries.push(["忽略 Z", yesNo(options.ignoreZ)]);
  if (native) {
    entries.push(["忽略毛刺", yesNo(settings.digitalSampling === "stable")]);
    if (native.compareStrength !== undefined) entries.push(["忽略驱动强度", yesNo(!native.compareStrength)]);
    if (native.maxErrors !== undefined) entries.push(["差异总数上限", native.maxErrors]);
    if (native.maxErrorsPerSignal !== undefined) entries.push(["单信号差异上限", native.maxErrorsPerSignal]);
    const language = (code: string) => code === "2" ? "Verilog" : "nCompare " + code;
    if (native.referenceLanguage !== undefined) entries.push(["基准规则语言", language(native.referenceLanguage)]);
    if (native.candidateLanguage !== undefined) entries.push(["待测规则语言", language(native.candidateLanguage)]);
  }
  const nativeSettings = result.nativeReport?.pairSettings?.[item.pair]?.filter(Boolean);
  return {
    entries,
    settings: JSON.stringify({ digitalSampling: settings.digitalSampling, alignment: settings.alignment,
      options: settings.options }, null, 2),
    nativeSettings: nativeSettings?.join("\n"),
  };
}

function resultPage(results: ComparisonResult[], nonce: string) {
  const [result] = results;
  const multiple = results.length > 1;
  const failed = results.some(report => report.ruleDiagnostics?.length || report.nativeReport?.messages.some(item => item.code === "101"));
  const pathAttribute = (name: string) => escape(JSON.stringify(splitHdlPath(name, ".").map(part => part.trimEnd())));
  const rows = results.map((result, reportIndex) => result.differences
    .map((item, index) => {
      const pair = result.pairs[item.pair];
      const { candidateSample, candidateStart, candidateEnd } = differenceTimes(result, item);
      const referenceNegative = BigInt(item.endFsExclusive) < BigInt(item.startFs);
      const candidateNegative = BigInt(candidateEnd) < BigInt(candidateStart);
      const candidateTime = candidateStart === candidateEnd ? candidateStart : candidateStart + " → " + candidateEnd;
      const value = (side: "reference" | "candidate") => {
        const ordered = item.orderedChanges?.[side];
        const stable =
          side === "reference" ? item.referenceValue : item.candidateValue;
        const order = item.changeOrders?.[side];
        const evidence = item.nativeChangeEvidence?.[side];
        const later = item.nativeOutOfWindowValues?.find(value => value.side === side);
        return escape(ordered?.length ? ordered.join(" → ") : stable || "—") +
          (order !== undefined ? (order === 0 ? " · 槽前" : " · 变化 " + order) :
            evidence?.status === "ambiguous" ? " · 多个匹配变化" :
            evidence?.status === "valueNotRecorded" ? " · 波形中无此值" :
            evidence?.status === "unavailable" ? " · 变化序号不可用" : "") +
          (later ? '<span class="candidate-time">锚点值 ' + escape(later.anchorValue) +
            ' · <button data-action="recorded-' + side + '">定位选区外取值 ' + escape(later.recordedFs) + " fs</button></span>" : "");
      };
      return (
        '<tr data-index="' + index + '" data-report="' + reportIndex + '" data-pair="' + item.pair + '" data-start="' + escape(item.startFs) +
        '" data-end="' + escape(item.endFsExclusive) +
        '" data-reference="' + escape(pair.reference) + '" data-candidate="' + escape(pair.candidate) +
        '" data-reference-path="' + pathAttribute(pair.reference) + '" data-candidate-path="' + pathAttribute(pair.candidate) + '">' +
        '<td><button data-action="jump">' +
        (item.cycle === undefined
          ? item.startFs
          : item.startFs + " · 拍 " + item.cycle) +
        "</button>" + (item.nativeCode && item.nativeCode !== 510 ? " · " + item.nativeCode : "") + "</td>" +
        "<td>" +
        (item.orderedChanges && item.startFs === item.endFsExclusive
          ? "同一时刻"
          : item.cycle === undefined || item.endFsExclusive !== item.startFs
            ? item.endFsExclusive
            : "—") + (referenceNegative ? " · 负宽度" : "") +
        "</td>" +
        '<td title="' +
        escape(pair.reference) +
        '"><span class="signal">' +
        escape(pair.reference) +
        "</span>" +
        (multiple ? '<span class="candidate-time">波形对 ' + (reportIndex + 1) + '</span>' : "") + value("reference") +
        (item.referenceSampleFs !== undefined && item.referenceSampleFs !== item.startFs
          ? '<span class="candidate-time">取样 ' + escape(item.referenceSampleFs) + " fs</span>" : "") +
        "</td>" +
        '<td title="' +
        escape(pair.candidate) +
        '"><span class="signal">' +
        escape(pair.candidate) +
        "</span>" +
        value("candidate") +
        '<span class="candidate-time">' + escape(candidateTime + " fs") +
        (candidateNegative ? " · 负宽度" : "") + "</span>" +
        (candidateSample !== undefined && candidateSample !== candidateStart
          ? '<span class="candidate-time">取样 ' + escape(candidateSample) + " fs</span>" : "") +
        "</td></tr>"
      );
    })
    .join("")).join("");
  const pairSummary = (report: ComparisonResult) => escape(report.reference.project) + " ↔ " + escape(report.candidate.project);
  const recordingHistory = ({ orderedHistory }: ComparisonResult) => orderedHistory
    ? "基准录波 · " + (orderedHistory.reference ? "有序事件" : "槽末值") +
      "，待测录波 · " + (orderedHistory.candidate ? "有序事件" : "槽末值")
    : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
      body { color:var(--vscode-foreground); background:var(--vscode-editor-background); padding:1rem; }
      header p, #status { color:var(--vscode-descriptionForeground); overflow-wrap:anywhere; }
      .tools { display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; margin:.65rem 0; }
      [hidden] { display:none !important; }
      #actions.no-selection { visibility:hidden; }
      button,input,select { font:inherit; padding:.3rem .5rem; border:1px solid var(--vscode-widget-border); }
      #filter { color:var(--vscode-input-foreground); background:var(--vscode-input-background); width:100%; min-width:0; box-sizing:border-box; }
      form input,select { color:var(--vscode-input-foreground); background:var(--vscode-input-background); box-sizing:border-box; }
      dialog { color:var(--vscode-foreground); background:var(--vscode-editor-background); border:1px solid var(--vscode-widget-border); max-width:90%; }
      dialog::backdrop { background:rgb(0 0 0 / .4); }
      dialog h3 { margin-top:0; }
      dialog dl { display:grid; grid-template-columns:max-content minmax(0,1fr); gap:.35rem 1rem; }
      dialog dt { font-weight:bold; }
      dialog dd { margin:0; overflow-wrap:anywhere; }
      dialog pre { white-space:pre-wrap; overflow-wrap:anywhere; }
      #filter-form { display:grid; gap:.65rem; }
      #filter-form label { display:grid; gap:.2rem; }
      #filter-error { color:var(--vscode-errorForeground); }
      button { background:var(--vscode-button-secondaryBackground); color:var(--vscode-button-secondaryForeground); cursor:pointer; }
      button:hover { background:var(--vscode-button-secondaryHoverBackground); }
      th,td { text-align:left; padding:.4rem .6rem; border-bottom:1px solid var(--vscode-widget-border); }
      td { overflow-wrap:anywhere; font-family:var(--vscode-editor-font-family); }
      td:first-child button { white-space:nowrap; }
      .signal { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; direction:rtl; text-align:left; }
      .candidate-time { display:block; font-size:.9em; }
      table { width:100%; table-layout:fixed; border-collapse:collapse; }
      @media (max-width:460px) {
        th:nth-child(2),td:nth-child(2) { display:none; }
        th:first-child { width:37%; }
        th,td { padding:.35rem .25rem; }
      }
      tr.filter-match { background:var(--vscode-diffEditor-insertedTextBackground); }
      tr.selected { background:var(--vscode-list-activeSelectionBackground); color:var(--vscode-list-activeSelectionForeground); }
      .hierarchy-group th { background:var(--vscode-sideBarSectionHeader-background); font-weight:normal; }
      .hierarchy-group button { background:transparent; color:inherit; text-align:left; overflow-wrap:anywhere; }
    </style></head><body>
    <header><h2>波形比较</h2>${multiple
      ? "<ol>" + results.map(report => "<li>" + pairSummary(report) +
        (report.orderedHistory ? "<br>" + recordingHistory(report) : "") + "</li>").join("") + "</ol>"
      : "<p>基准 " + escape(result.reference.project) + "<br>待测 " + escape(result.candidate.project) + "</p>" +
        (result.orderedHistory ? "<p>" + recordingHistory(result) + "</p>" : "")}</header>
    <p>${failed ? "比较失败 · 比较信号 " + results.reduce((total, report) => total + (report.nativeReport?.comparedSignals ?? 0), 0) :
      result.reason === "noOverlap" ? "两次运行没有重叠时间窗" :
      results.reduce((total, report) => total + report.differences.length, 0) + " 处差异" +
      (results.some(report => report.truncated) ? "（结果已截断）" : "")}</p>
    ${result.windows && result.windows.length > 1 ? "<details><summary>" + result.windows.length +
      " 个已比较时间窗</summary><ul>" + result.windows.map(({ reference }) =>
        "<li>" + escape(reference.startFs + "–" + reference.endFs + " fs") + "</li>").join("") +
      "</ul></details>" : ""}
    ${result.nativeReport ? "<p>Verdi nCompare 报告 · 比较信号 " +
      results.reduce((total, report) => total + (report.nativeReport?.comparedSignals ?? 0), 0) +
      " · 差异记录 " + results.reduce((total, report) => total + (report.nativeReport?.mismatches ?? 0), 0) + "</p>" :
      result.groups ? "<p>使用各信号对的比较规则</p>" :
      result.alignment.mode === "time" ? "<p>数字信号比较 · " + (result.digitalSampling === "ordered" ? "含同刻有序变化" : "槽末稳定值") + "</p>" : ""}
    ${result.alignment.mode === "cycle" ? "<p>时钟边沿对齐 · 基准 " + result.alignment.referenceCycles + " 拍 · 待测 " + result.alignment.candidateCycles + " 拍" + (result.alignment.clockGap ? " · 比较覆盖不完整" : "") + "</p>" : ""}
    <div class="tools"><input id="filter" aria-label="按信号、实例、时间或值筛选" placeholder="按信号、实例、时间或值筛选">
    ${rows ? '<label>差异视图 <select id="view-order"><option value="time">按时间</option><option value="hierarchy">按层次</option></select></label>' +
      '<button id="expand-hierarchy" hidden>展开全部</button><button id="collapse-hierarchy" hidden>折叠全部</button>' : ""}
    ${rows ? '<button id="filter-open">高级筛选</button><button id="filter-reset" disabled>重置筛选</button><output id="filter-count" aria-live="polite" hidden></output>' : ""}
    <button id="first">首个差异</button><button id="previous">上一个差异</button>
    <button id="next">下一个差异</button><button id="last">末个差异</button>
    ${rows ? '<label><input type="checkbox" id="sync-waveform" checked> 同步波形视图</label><button id="all-errors">添加全部差异信号</button>' : ""}
    ${rows ? '<button data-action="trace-divergence">追踪上游分叉</button>' : ""}
    <button id="json">导出 JSON</button><button id="text">导出文本</button></div>
    <div class="tools no-selection" id="actions" ${rows ? "" : "hidden"}>
      <button data-action="jump">定位两边波形</button>
      <button data-action="properties">差异属性</button>
      <button data-action="source-reference">基准源码</button><button data-action="source-candidate">待测源码</button>
      <button data-action="trace-reference">追踪基准</button><button data-action="trace-candidate">追踪待测</button>
    </div><p id="status" role="status"></p>
    <dialog id="filter-dialog" aria-labelledby="filter-title">
      <h3 id="filter-title">差异筛选</h3>
      <form id="filter-form">
        ${multiple ? '<label>波形对<select name="waveformPair"><option value="">全部波形对</option>' +
          results.map((report, index) => '<option value="' + index + '">' + (index + 1) + " · " + pairSummary(report) + '</option>').join("") +
          '</select></label>' : ""}
        <label>查找侧<select name="side"><option value="both">任一侧</option><option value="reference">基准</option><option value="candidate">待测</option></select></label>
        <label>声明语言<select name="language"><option value="">全部语言</option><option value="verilog">Verilog / SystemVerilog</option><option value="vhdl">VHDL</option></select></label>
        <label>实例或信号路径<input name="scope" placeholder="例如 /top/dut"></label>
        <label>最大层数<input name="depth" type="number" min="0" step="1" placeholder="1 为本层，0 或留空为所有层"></label>
        <label>基准起点<input name="from" placeholder="例如 20 ns，默认 ns"></label>
        <label>基准终点<input name="to" placeholder="例如 30 ns，默认 ns"></label>
        <label>搜索范围<select name="search"><option value="all">全部差异</option><option value="previous">上次筛选结果</option></select></label>
        <label>显示模式<select name="display"><option value="filtered">仅显示匹配</option><option value="all">显示全部并高亮匹配</option></select></label>
        <div class="tools">
          <button type="submit">应用</button><button type="button" id="filter-cancel">取消</button>
        </div>
        <output id="filter-error" role="alert"></output>
      </form>
    </dialog>
    <dialog id="properties-dialog" aria-labelledby="properties-title">
      <h3 id="properties-title">差异属性</h3><dl id="properties-values"></dl>
      <details open><summary>比较选项</summary><pre id="properties-settings"></pre></details>
      <details id="properties-native" hidden><summary>nCompare 原始选项</summary><pre></pre></details>
      <form method="dialog"><button>关闭</button></form>
    </dialog>
    <table><thead><tr><th>基准开始 (fs)</th><th>基准结束，不含 (fs)</th><th>基准值</th><th>待测值和时间</th></tr></thead>
    <tbody id="differences">${rows}</tbody></table>
    ${results.some(report => report.stabilityViolations?.length)
      ? "<h3>稳定性违例</h3><ul>" + results.flatMap((result, reportIndex) => (result.stabilityViolations ?? []).map((item, index) =>
        '<li data-report="' + reportIndex + '"><button data-action="stability-jump" data-check="' + index + '">' +
        escape((item.changeFs ?? item.startFs) + " fs") + "</button> " +
        (multiple ? "波形对 " + (reportIndex + 1) + " · " : "") +
        escape((item.side === "reference" ? "基准" : "待测") + " · " + result.pairs[item.pair][item.side] +
          " · " + item.kind + " · " + item.startFs + "–" + item.endFs + " fs") + "</li>")).join("") + "</ul>" : ""}
    ${results.some(report => report.conditionExhaustions.length)
      ? "<h3>采样耗尽（533）</h3><ul>" + results.flatMap((result, reportIndex) => result.conditionExhaustions.map((item, index) =>
        '<li data-report="' + reportIndex + '"><button data-action="condition-jump" data-check="' + index + '">' +
        escape(item.startFs + " fs") + "</button> " +
        (multiple ? "波形对 " + (reportIndex + 1) + " · " : "") +
        escape((item.side === "reference" ? "基准" : "待测") + " · " + result.pairs[item.pair][item.side] +
          (item.window !== undefined && (comparisonSettingsFor(result, item.pair).windows?.length ?? 0) > 1
            ? " · 选区 " + (item.window + 1) : "") +
          " · " + item.startFs + "–" + item.endFs + " fs") + "</li>")).join("") + "</ul>" : ""}
    ${result.nativeReport?.messages.length ? "<h3>nCompare 消息</h3><ul>" + result.nativeReport.messages.map(item =>
      "<li>" + escape([item.code, item.line, item.text].filter(part => part !== undefined).join(" · ")) + "</li>").join("") +
      "</ul>" : ""}
    ${result.ruleDiagnostics?.length ? "<h3>比较规则错误</h3><ul>" + result.ruleDiagnostics.map(item =>
      "<li>" + escape([item.code, item.line === undefined ? undefined : "第 " + item.line + " 行",
        item.side === undefined ? undefined : item.side === "reference" ? "基准" : "待测",
        item.text].filter(part => part !== undefined).join(" · ")) +
      "</li>").join("") + "</ul>" : ""}
    ${
      result.mappingIssues.length
        ? "<h3>信号配对缺口</h3><ul>" +
          result.mappingIssues
            .map(
              (issue) =>
                "<li>" +
                escape(
                  [issue.rule + 1, issue.side, issue.signal, issue.reason]
                    .filter(Boolean)
                    .join(" · "),
                ) +
                "</li>",
            )
            .join("") +
          "</ul>" +
          (result.omittedMappingIssues
            ? "<p>其余配对缺口 " + result.omittedMappingIssues + "</p>"
            : "")
        : ""
    }
    ${
      result.issues.length
        ? "<h3>比较缺口</h3><ul>" +
          result.issues
            .map(
              (issue) =>
                "<li>" +
                escape(
                  result.pairs[issue.pair].reference +
                    " ↔ " +
                    result.pairs[issue.pair].candidate +
                    " · " +
                    (issue.side ? issue.side + " · " : "") +
                    issue.reason,
                ) +
                "</li>",
            )
            .join("") +
          "</ul>"
        : ""
    }
    <script nonce="${nonce}">
      const host = acquireVsCodeApi();
      const tableBody = document.getElementById("differences");
      const rows = Array.from(tableBody.rows);
      const order = document.getElementById("view-order");
      const expand = document.getElementById("expand-hierarchy");
      const collapse = document.getElementById("collapse-hierarchy");
      const actions = document.getElementById("actions");
      const sync = document.getElementById("sync-waveform");
      const navigation = ["first", "previous", "next", "last"].map(id => document.getElementById(id));
      const quickFilter = document.getElementById("filter");
      const filterDialog = document.getElementById("filter-dialog");
      const filterForm = document.getElementById("filter-form");
      const filterError = document.getElementById("filter-error");
      const filterOpen = document.getElementById("filter-open");
      const filterReset = document.getElementById("filter-reset");
      const filterCount = document.getElementById("filter-count");
      const propertiesDialog = document.getElementById("properties-dialog");
      const propertiesButton = actions.querySelector('[data-action="properties"]');
      const selection = new Set();
      let selected;
      let selectionAnchor;
      let visible = rows;
      let orderedRows = rows;
      const collapsed = new Set();
      const branches = new Map();
      const rowBranches = new Map();
      let advanced;
      let appliedFilter;
      let pendingFilter;
      let filterRequest = 0;
      function updateNavigation() {
        const current = visible.indexOf(selected);
        navigation[0].disabled = navigation[1].disabled = !visible.length || current === 0;
        navigation[2].disabled = navigation[3].disabled = !visible.length || current === visible.length - 1;
      }
      function markSelected(row, marked) {
        if (marked) selection.add(row);
        else selection.delete(row);
        row.classList.toggle("selected", marked);
        if (marked) row.setAttribute("aria-selected", "true");
        else row.removeAttribute("aria-selected");
      }
      function updateSelection() {
        actions.classList.toggle("no-selection", !selection.size);
        propertiesButton.disabled = selection.size !== 1;
        updateNavigation();
      }
      function rowAddress(row) {
        return { index:Number(row.dataset.index), reportIndex:Number(row.dataset.report) };
      }
      function select(row, action, scroll = false) {
        if (!row) return;
        for (const previous of selection) markSelected(previous, false);
        selected = selectionAnchor = row;
        markSelected(row, true);
        if (scroll) row.scrollIntoView({block:"nearest"});
        updateSelection();
        if (action) host.postMessage({action, ...rowAddress(row)});
      }
      function extendSelection(row, event) {
        if (event.shiftKey && selectionAnchor && !selectionAnchor.hidden) {
          const start = visible.indexOf(selectionAnchor);
          const end = visible.indexOf(row);
          for (const previous of selection) markSelected(previous, false);
          for (const entry of visible.slice(Math.min(start, end), Math.max(start, end) + 1))
            markSelected(entry, true);
          selected = row;
        } else {
          const alreadySelected = selection.has(row);
          markSelected(row, !alreadySelected);
          selected = alreadySelected ? [...selection].at(-1) : row;
          selectionAnchor = selected;
        }
        updateSelection();
      }
      function refreshFilter() {
        const filter = quickFilter.value.toLowerCase().trim();
        const filtering = Boolean(filter || advanced);
        let matches = 0;
        const displayRows = orderedRows.filter(row => {
          const textMatches = !filter || row.textContent.toLowerCase().includes(filter);
          const matched = textMatches && (!advanced || advanced.rows.has(row));
          if (matched) matches++;
          const display = textMatches && (advanced?.display !== "filtered" || matched);
          row.classList.toggle("filter-match", advanced?.display === "all" && matched);
          return display;
        });
        const displayed = new Set(displayRows);
        const byHierarchy = order?.value === "hierarchy";
        const counts = new Map();
        for (const row of displayRows) {
          for (const branch of rowBranches.get(row) ?? [])
            counts.set(branch, (counts.get(branch) ?? 0) + 1);
        }
        for (const [key, branch] of branches) {
          const count = counts.get(key) ?? 0;
          const expanded = !collapsed.has(key);
          branch.row.hidden = !byHierarchy || !count || branch.parents.some(parent => collapsed.has(parent));
          branch.button.setAttribute("aria-expanded", String(expanded));
          branch.button.textContent = (expanded ? "▾ " : "▸ ") + branch.label + " · " + count;
        }
        visible = orderedRows.filter(row => {
          row.hidden = !displayed.has(row) || (byHierarchy && rowBranches.get(row).some(branch => collapsed.has(branch)));
          return !row.hidden;
        });
        for (const entry of selection) if (entry.hidden) markSelected(entry, false);
        if (selected?.hidden) selected = [...selection].at(-1);
        if (selectionAnchor?.hidden) selectionAnchor = selected;
        if (filterCount) {
          filterCount.hidden = !filtering;
          filterCount.textContent = matches + " / " + rows.length + " 处差异匹配" +
            (advanced?.unknown ? " · " + advanced.unknown + " 处语言未知" : "");
          filterReset.disabled = !filtering;
        }
        for (const check of document.querySelectorAll("li[data-report]")) {
          check.hidden = advanced?.display === "filtered" && advanced.waveformPair !== "" &&
            check.dataset.report !== advanced.waveformPair;
        }
        updateSelection();
      }
      quickFilter.oninput = refreshFilter;
      const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
      const sortKeys = new Map(rows.map(row => [row, {
        report: Number(row.dataset.report), tick: BigInt(row.dataset.start),
        reference: JSON.parse(row.dataset.referencePath), candidate: JSON.parse(row.dataset.candidatePath),
      }]));
      function comparePath(left, right) {
        for (let index = 0; index < Math.min(left.length, right.length); index++) {
          const leftIsScope = index < left.length - 1;
          const rightIsScope = index < right.length - 1;
          if (leftIsScope !== rightIsScope) return leftIsScope ? 1 : -1;
          const difference = compare(left[index], right[index]);
          if (difference) return difference;
        }
        return compare(left.length, right.length);
      }
      const multipleReports = new Set(rows.map(row => row.dataset.report)).size > 1;
      function hierarchyRows(row, fragment) {
        const { report, reference } = sortKeys.get(row);
        const path = reference.length ? reference : [row.dataset.candidate];
        const levels = multipleReports ? ["波形对 " + (report + 1), ...path] : path;
        const keys = [];
        for (let depth = 0; depth < levels.length; depth++) {
          const key = JSON.stringify([report, levels.slice(0, depth + 1), depth === levels.length - 1]);
          if (!branches.has(key)) {
            const heading = document.createElement("tr");
            heading.className = "hierarchy-group";
            const cell = document.createElement("th");
            cell.colSpan = 4;
            const button = document.createElement("button");
            button.type = "button";
            button.style.marginInlineStart = Math.min(depth, 12) + "rem";
            button.onclick = () => {
              if (collapsed.has(key)) collapsed.delete(key);
              else collapsed.add(key);
              refreshFilter();
            };
            cell.append(button);
            heading.append(cell);
            branches.set(key, { row: heading, button, label: levels[depth], parents: [...keys] });
            fragment.append(heading);
          }
          keys.push(key);
        }
        rowBranches.set(row, keys);
      }
      function applyView() {
        const byHierarchy = order?.value === "hierarchy";
        orderedRows = [...rows].sort((left, right) => {
          const a = sortKeys.get(left);
          const b = sortKeys.get(right);
          const path = comparePath(a.reference, b.reference);
          const time = compare(a.tick, b.tick);
          return compare(a.report, b.report) || (byHierarchy ? path || time : time || path) ||
            comparePath(a.candidate, b.candidate);
        });
        branches.clear();
        rowBranches.clear();
        const fragment = document.createDocumentFragment();
        for (const row of orderedRows) {
          if (byHierarchy) hierarchyRows(row, fragment);
          fragment.append(row);
        }
        tableBody.replaceChildren(fragment);
        if (expand) expand.hidden = collapse.hidden = !byHierarchy;
        for (const branch of rowBranches.get(selected) ?? []) collapsed.delete(branch);
        refreshFilter();
      }
      if (order) {
        order.onchange = applyView;
        expand.onclick = () => { collapsed.clear(); refreshFilter(); };
        collapse.onclick = () => {
          for (const key of branches.keys()) collapsed.add(key);
          refreshFilter();
        };
      }
      function matchesScope(path, scope, depth) {
        return path.length >= scope.length && scope.every((name, index) => name === path[index]) &&
          (!depth || path.length - scope.length <= depth);
      }
      function overlaps(row, from, to) {
        if (from === undefined && to === undefined) return true;
        const start = BigInt(row.dataset.start);
        const end = BigInt(row.dataset.end);
        const low = start <= end ? start : end;
        const high = start <= end ? end : start;
        return (to === undefined || low <= to) &&
          (from === undefined || high > from || (high === low && low === from));
      }
      function openFilter() {
        pendingFilter = undefined;
        filterForm.reset();
        if (appliedFilter) {
          for (const [name, value] of appliedFilter) filterForm.elements.namedItem(name).value = value;
        }
        filterForm.elements.namedItem("search").querySelector('[value="previous"]').disabled = !advanced;
        filterError.textContent = "";
        filterDialog.showModal();
      }
      if (filterOpen) {
        filterOpen.onclick = openFilter;
        filterReset.onclick = () => {
          advanced = undefined;
          appliedFilter = undefined;
          quickFilter.value = "";
          refreshFilter();
        };
      }
      document.getElementById("filter-cancel").onclick = () => filterDialog.close();
      filterForm.onsubmit = event => {
        event.preventDefault();
        const values = new FormData(filterForm);
        const depthText = values.get("depth");
        const depth = depthText === "" ? undefined : Number(depthText);
        if (depth !== undefined && !Number.isSafeInteger(depth)) {
          filterError.textContent = "层数超出范围";
          return;
        }
        const index = ++filterRequest;
        pendingFilter = { index, values, depth };
        host.postMessage({ action: "filter-time", index, from: values.get("from").trim(), to: values.get("to").trim(),
          scope: values.get("scope").trim(), filterSide: values.get("side"), language: values.get("language"),
          reportIndex: values.get("waveformPair") ? Number(values.get("waveformPair")) : undefined });
      };
      function applyFilter({ index, from, to, scope, languages, error }) {
        if (!filterDialog.open || pendingFilter?.index !== index) return;
        const { values, depth } = pendingFilter;
        pendingFilter = undefined;
        if (error) {
          filterError.textContent = error;
          return;
        }
        const start = from === undefined ? undefined : BigInt(from);
        const end = to === undefined ? undefined : BigInt(to);
        const side = values.get("side");
        const language = values.get("language");
        const waveformPair = values.get("waveformPair") ?? "";
        const source = values.get("search") === "previous" && advanced ? [...advanced.rows] : rows;
        let unknown = 0;
        const matched = source.filter(row => {
          if ((waveformPair && row.dataset.report !== waveformPair) || !overlaps(row, start, end)) return false;
          const path = sortKeys.get(row);
          const matchingSides = ["reference", "candidate"].filter(name =>
            (side === "both" || side === name) && matchesScope(path[name], scope, depth));
          if (!language) return matchingSides.length > 0;
          const types = matchingSides.map(name => languages?.[path.report]?.[name]?.[row.dataset.pair]);
          if (types.includes(language)) return true;
          if (types.includes(undefined)) unknown++;
          return false;
        });
        advanced = { rows: new Set(matched), display: values.get("display"), waveformPair, unknown };
        appliedFilter = values;
        filterDialog.close();
        refreshFilter();
      }
      function move(position) {
        const current = visible.indexOf(selected);
        const index = position === "first" ? 0 : position === "last" ? visible.length - 1 :
          position === "previous" ? (current < 0 ? visible.length - 1 : current - 1) : current + 1;
        select(visible[index], sync?.checked ? "navigate" : undefined, true);
      }
      for (const button of navigation) button.onclick = () => move(button.id);
      document.addEventListener("keydown", event => {
        if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || filterDialog.open || propertiesDialog.open)
          return;
        if (event.key.toLowerCase() === "f" && filterOpen) {
          event.preventDefault();
          openFilter();
          return;
        }
        if (event.target.closest("input, textarea, [contenteditable]")) return;
        const position = {Home: "first", ArrowUp: "previous", ArrowDown: "next", End: "last"}[event.key];
        if (!position) return;
        event.preventDefault();
        move(position);
      });
      if (sync) document.getElementById("all-errors").onclick = () => {
        const pair = advanced?.waveformPair;
        host.postMessage({action:"all-errors", reportIndex:pair ? Number(pair) : undefined});
      };
      if (sync) sync.onchange = () => {
        if (!sync.checked) host.postMessage({action:"stop-navigation"});
      };
      applyView();
      for (const format of ["json", "text"])
        document.getElementById(format).onclick = () => host.postMessage({action:"export-" + format});
      document.onclick = (event) => {
        const button = event.target.closest("button[data-action]");
        const row = event.target.closest("tr[data-index]");
        if (button?.dataset.check !== undefined)
          host.postMessage({action: button.dataset.action, index: Number(button.dataset.check),
            reportIndex: Number(button.closest("li[data-report]").dataset.report)});
        else if (button) {
          if (!row && button.dataset.action === "jump" && selection.size > 1) {
            host.postMessage({action:"jump", ...rowAddress(selected), selection:[...selection].map(rowAddress)});
          } else select(row || selected || visible[0], button.dataset.action);
        } else if (row) {
          if (event.ctrlKey || event.metaKey || event.shiftKey) extendSelection(row, event);
          else select(row, sync?.checked ? "navigate" : undefined);
        }
      };
      document.ondblclick = (event) => {
        if (!sync?.checked && !event.target.closest("button"))
          select(event.target.closest("tr[data-index]"), "jump");
      };
      window.addEventListener("message", event => {
        const { properties, message, filterTime } = event.data;
        if (filterTime) applyFilter(filterTime);
        if (properties) {
          const values = document.getElementById("properties-values");
          values.replaceChildren();
          for (const [label, value] of properties.entries) {
            const term = document.createElement("dt");
            const detail = document.createElement("dd");
            term.textContent = label;
            detail.textContent = value;
            values.append(term, detail);
          }
          document.getElementById("properties-settings").textContent = properties.settings;
          const native = document.getElementById("properties-native");
          native.hidden = !properties.nativeSettings;
          native.querySelector("pre").textContent = properties.nativeSettings ?? "";
          if (!propertiesDialog.open) propertiesDialog.showModal();
        }
        if (message !== undefined) document.getElementById("status").textContent = message;
      });
    </script></body></html>`;
}

export function registerWaveComparison(
  code: typeof vscode,
  context: vscode.ExtensionContext,
  files: Pick<
    ReturnType<typeof createWaveFiles>,
    "openWaveform" | "openProject"
  >,
  source: Pick<ReturnType<typeof createWaveSourceNavigation>, "openKdbSource">,
  trace: Pick<ReturnType<typeof createWaveTraceView>, "showSignalTrace">,
  traceContext: (
    view: Viewer,
    args: Record<string, unknown>,
    operation: AbortSignal,
    attachedDesignOnly?: boolean,
  ) => Promise<unknown>,
  log: (message: string) => void,
  report: ReportError,
  traceVhdlSources?: import("./wave-divergence").VhdlSourceTrace<Viewer>,
) {
  const panels = new Map<string, vscode.WebviewPanel>();
  const linked = new Map<string, (viewer: Viewer, tick: WaveTick) => void>();
  const rebound = new Map<string, (viewer: Viewer) => void>();
  const windows = new Map<
    string,
    (viewer: Viewer, start: WaveTick, end: WaveTick) => void
  >();
  const runner = createComparisonRunner(
    context,
    (file) =>
      code.workspace.getConfiguration("waveWorkbench", code.Uri.file(file)),
    log,
  );
  const columns = [code.ViewColumn.One, code.ViewColumn.Two] as const;
  async function pickChange(
    entry: ComparisonResult["differences"][number],
    side: "reference" | "candidate",
  ) {
    const evidence = entry.nativeChangeEvidence?.[side];
    if (evidence?.status !== "ambiguous") return;
    const tick = side === "reference" ? entry.referenceTick : entry.candidateTick;
    const value = side === "reference" ? entry.referenceValue : entry.candidateValue;
    return code.window.showQuickPick(evidence.orders.map(order => ({
      label: order === 0 ? "槽前值" : "第 " + order + " 次变化",
      description: "tick " + tick + " · " + value,
      order,
    })), { title: (side === "reference" ? "基准" : "待测") + " · 选择要追踪的匹配变化" });
  }

  function show(filename: string, project?: ComparisonProject) {
    const existing = panels.get(filename);
    if (existing) {
      existing.reveal();
      return;
    }
    const panel = code.window.createWebviewPanel(
      "waveWorkbench.comparison",
      basename(filename),
      code.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    panels.set(filename, panel);
    const controller = new AbortController();
    let results: ComparisonResult[] = [];
    let result: ComparisonResult | undefined;
    let activePair: number | undefined;
    const sideViews: [Viewer?, Viewer?] = [];
    let jumping = false;
    let pendingNavigation: { index: number; reportIndex: number } | undefined;
    const programmatic = new WeakMap<Viewer, string>();
    const appliedWindow = new WeakMap<Viewer, string>();
    rebound.set(filename, (viewer) => {
      if (jumping || viewer.disposed) return;
      for (const side of [0, 1] as const) {
        const previous = sideViews[side];
        if (previous?.disposed && previous.uri.fsPath === viewer.uri.fsPath) {
          sideViews[side] = viewer;
          return;
        }
      }
    });
    async function setCursor(viewer: Viewer, tick: string) {
      if (viewer.rtlCursor && String(viewer.rtlCursor.tick) === tick) return;
      programmatic.set(viewer, tick);
      try {
        await editWaveView(
          viewer,
          { action: "cursor", tick, reveal: true },
          controller.signal,
        );
      } catch (error) {
        if (programmatic.get(viewer) === tick) programmatic.delete(viewer);
        throw error;
      }
    }
    linked.set(filename, (viewer, tick) => {
      if (programmatic.get(viewer) === String(tick)) {
        programmatic.delete(viewer);
        return;
      }
      const alignment = result && (activePair === undefined ? result.alignment :
        comparisonSettingsFor(result, activePair).alignment);
      if (
        !alignment ||
        jumping ||
        !sideViews.includes(viewer) ||
        alignment.mode === "cycle"
      )
        return;
      const side = Number(sideViews[1] === viewer);
      const other = sideViews[1 - side];
      if (!other || other === viewer || other.disposed || !other.panel.visible) return;
      const offset = BigInt(alignment.candidateOffsetFs ?? "0");
      const physical =
        BigInt(tick) * femtosecondsPerTick(viewer.meta.scale) +
        (side ? offset : 0n);
      const destination = physical - (side ? 0n : offset);
      if (destination < 0n) return;
      const mapped = destination / femtosecondsPerTick(other.meta.scale);
      if (mapped < BigInt(other.meta.start) || mapped > BigInt(other.meta.end))
        return;
      void setCursor(other, String(mapped)).catch((error) =>
        log(String(error)),
      );
    });
    windows.set(filename, (viewer, start, end) => {
      const stamp = start + ":" + end;
      if (appliedWindow.get(viewer) === stamp) return;
      appliedWindow.set(viewer, stamp);
      const alignment = result && (activePair === undefined ? result.alignment :
        comparisonSettingsFor(result, activePair).alignment);
      if (
        !alignment ||
        jumping ||
        !sideViews.includes(viewer) ||
        alignment.mode === "cycle" ||
        BigInt(end) <= BigInt(start)
      )
        return;
      const side = Number(sideViews[1] === viewer);
      const other = sideViews[1 - side];
      if (!other || other === viewer || other.disposed || !other.panel.visible) return;
      const scale = femtosecondsPerTick(viewer.meta.scale);
      const targetScale = femtosecondsPerTick(other.meta.scale);
      const offset =
        BigInt(alignment.candidateOffsetFs ?? "0") * (side ? 1n : -1n);
      const first = (BigInt(start) * scale + offset) / targetScale;
      const last =
        (BigInt(end) * scale + offset + targetScale - 1n) / targetScale;
      const targetStart = String(
        first < BigInt(other.meta.start) ? other.meta.start : first,
      );
      const targetEnd = String(
        last > BigInt(other.meta.end) ? other.meta.end : last,
      );
      if (BigInt(targetStart) >= BigInt(targetEnd)) return;
      const destination = targetStart + ":" + targetEnd;
      if (appliedWindow.get(other) === destination) return;
      appliedWindow.set(other, destination);
      void editWaveView(
        other,
        { action: "window", start: targetStart, end: targetEnd },
        controller.signal,
      ).catch((error) => log(String(error)));
    });
    async function openPairViewer(report: ComparisonResult, side: 0 | 1) {
      const existing = report === result ? sideViews[side] : undefined;
      if (existing && !existing.disposed) return existing;
      const file = (side === 0 ? report.reference : report.candidate).project;
      const viewer = await (/\.waveproj$/i.test(file)
        ? files.openProject(file, columns[side])
        : files.openWaveform(file, { column: columns[side] }));
      if (!viewer || viewer.disposed) return;
      if (report === result) sideViews[side] = viewer;
      return viewer;
    }
    async function addDifferenceSignals(targets: Iterable<readonly [ComparisonResult, ReadonlySet<number>]>) {
      let added = 0;
      for (const [report, mismatched] of targets) {
        if (!mismatched.size) continue;
        if (report.reference.path === report.candidate.path)
          throw Error("Opening both comparison sides requires two distinct waveform files.");
        const left = await openPairViewer(report, 0);
        const right = await openPairViewer(report, 1);
        if (!left || !right) continue;
        await Promise.all([left, right].map(async (view, side) => {
          const key = side === 0 ? "reference" : "candidate";
          const endpoints = [...new Set([...mismatched].map(pair => report.pairs[pair][key]))];
          const signals = new Set<string>();
          for (let start = 0; start < endpoints.length; start += 32) {
            controller.signal.throwIfAborted();
            const batch = await Promise.all(endpoints.slice(start, start + 32)
              .map(endpoint => comparisonWaveSignals(view.backend, endpoint)));
            for (const names of batch) for (const name of names) signals.add(name);
          }
          view.panel.reveal(columns[side], true);
          await editWaveView(view, { action: "add", signals: [...signals] }, controller.signal);
        }));
        added += mismatched.size;
      }
      return added;
    }
    const languageCache = new Map<ComparisonResult, Map<"reference" | "candidate",
      ReturnType<typeof runner.signalLanguages>>>();
    const messages = panel.webview.onDidReceiveMessage(
      async function handleMessage({ action, index, from, to, scope, reportIndex, filterSide, language, selection }: {
        action: string; index: number; from?: string; to?: string; scope?: string; reportIndex?: number;
        filterSide?: "both" | "reference" | "candidate"; language?: string;
        selection?: { index: number; reportIndex: number }[];
      }) {
        if (action === "stop-navigation") {
          pendingNavigation = undefined;
          return;
        }
        const requestedIndex = reportIndex ?? 0;
        const requested = Number.isSafeInteger(requestedIndex) ? results[requestedIndex] : undefined;
        if (action === "properties") {
          const item = Number.isSafeInteger(index) ? requested?.differences[index] : undefined;
          if (requested && item)
            await panel.webview.postMessage({ properties: differenceProperties(requested, item) });
          return;
        }
        if (action === "filter-time") {
          let filterTime: { index: number; from?: string; to?: string; scope?: string[]; error?: string };
          try {
            const start = from ? timeFs(from, 1000000n) : undefined;
            const end = to ? timeFs(to, 1000000n) : undefined;
            filterTime = start !== undefined && end !== undefined && BigInt(start) > BigInt(end)
              ? { index, error: "起点须早于或等于终点" }
              : { index, from: start, to: end, scope: splitHdlPath(scope ?? "", "./").map(part => part.trimEnd()) };
          } catch {
            filterTime = { index, error: "请输入可换算为整数飞秒的时间，例如 20 ns" };
          }
          if (!filterTime.error && (language === "verilog" || language === "vhdl")) {
            const byReport: Record<number, Partial<Record<"reference" | "candidate", Record<number, string>>>> = {};
            const reports = reportIndex === undefined ? results.entries() :
              (requested ? [[requestedIndex, requested] as const] : []);
            try {
              for (const [ordinal, report] of reports) {
                let cached = languageCache.get(report);
                if (!cached) {
                  cached = new Map();
                  languageCache.set(report, cached);
                }
                const languages = byReport[ordinal] = {};
                for (const side of ["reference", "candidate"] as const) {
                  if (filterSide && filterSide !== "both" && filterSide !== side) continue;
                  let read = cached.get(side);
                  if (!read) {
                    read = runner.signalLanguages(report, side, controller.signal);
                    cached.set(side, read);
                  }
                  languages[side] = await read;
                }
              }
            } catch (error) {
              if (controller.signal.aborted) return;
              log(String(error));
              filterTime = { index, error: "无法读取波形的 HDL 语言" };
            }
            await panel.webview.postMessage({ filterTime: { ...filterTime, languages: byReport } });
          } else {
            await panel.webview.postMessage({ filterTime });
          }
          return;
        }
        if (results.length && (action === "export-json" || action === "export-text")) {
          const json = action === "export-json";
          try {
            const destination = await code.window.showSaveDialog({
              filters: json ? { JSON: ["json"] } : { Text: ["txt"] },
              defaultUri: code.Uri.file(
                filename.replace(/\.(?:waveproj|nce)$/i, "") +
                  (json ? ".json" : ".txt"),
              ),
            });
            if (destination) {
              const output = comparisonReportOutput(filename, results, !json);
              const contents = json ? JSON.stringify(output, null, 2) + "\n" : String(output.text);
              await code.workspace.fs.writeFile(
                destination,
                Buffer.from(contents),
              );
            }
          } catch (error) {
            report(error);
          }
          return;
        }
        if (jumping && action === "navigate" && Number.isSafeInteger(index)) {
          if (requested) pendingNavigation = { index, reportIndex: requestedIndex };
          return;
        }
        const addAll = action === "all-errors";
        if (
          !requested ||
          (!addAll && !Number.isSafeInteger(index)) ||
          jumping ||
          ![
            "jump",
            "navigate",
            "all-errors",
            "stability-jump",
            "condition-jump",
            "recorded-reference",
            "recorded-candidate",
            "source-reference",
            "source-candidate",
            "trace-reference",
            "trace-candidate",
            "trace-divergence",
          ].includes(action)
        )
          return;
        const entry = requested.differences[index];
        const stability = action === "stability-jump" ? requested.stabilityViolations?.[index] : undefined;
        const condition = action === "condition-jump" ? requested.conditionExhaustions[index] : undefined;
        const check = stability ?? condition;
        const isCheck = action === "stability-jump" || action === "condition-jump";
        if (!addAll && (isCheck ? !check : !entry)) return;
        jumping = true;
        try {
          if (addAll) {
            const reports = reportIndex === undefined ? results : [requested];
            const added = await addDifferenceSignals(reports.map(report =>
              [report, new Set(report.differences.map(item => item.pair))] as const));
            panel.reveal(code.ViewColumn.Three, true);
            await panel.webview.postMessage({
              message: "已添加报告中的 " + added + " 对差异信号" +
                (reports.some(report => report.truncated) ? "（报告已截断）" : ""),
            });
            return;
          }
          if (result !== requested) {
            result = requested;
            sideViews.length = 0;
            activePair = undefined;
          }
          if (action === "jump" && Array.isArray(selection)) {
            const targets = new Map<ComparisonResult, Set<number>>();
            for (const address of selection) {
              if (!Number.isSafeInteger(address?.reportIndex) || !Number.isSafeInteger(address.index)) continue;
              const report = results[address.reportIndex];
              const item = report?.differences[address.index];
              if (!item) continue;
              let pairs = targets.get(report);
              if (!pairs) targets.set(report, pairs = new Set());
              if (report !== requested || item.pair !== entry.pair) pairs.add(item.pair);
            }
            await addDifferenceSignals(targets);
          }
          const open = (side: 0 | 1) => openPairViewer(requested, side);
          if (check || action.startsWith("recorded-") || action.startsWith("source-") ||
              action.startsWith("trace-") && action !== "trace-divergence") {
            const side = (check ? check.side === "candidate" : action.endsWith("candidate")) ? 1 : 0;
            const sideName = side ? "candidate" : "reference";
            const view = await open(side);
            if (!view) return;
            const later = entry?.nativeOutOfWindowValues?.find(value => value.side === sideName);
            if (check || action.startsWith("recorded-")) {
              if (!check && !later) return;
              activePair = check?.pair ?? entry.pair;
              const signals = await comparisonWaveSignals(view.backend, result.pairs[activePair][sideName]);
              view.panel.reveal(columns[side], true);
              await editWaveView(view, { action: "add", signals }, controller.signal);
              const tick = check ? stability?.changeTick ?? check.startTick :
                String(BigInt(later!.recordedFs) / femtosecondsPerTick(view.meta.scale));
              if (tick !== undefined) await setCursor(view, tick);
              return;
            }
            const path = await comparisonWaveSignal(view.backend, result.pairs[entry.pair][sideName]);
            const selection = comparisonSelection(path);
            if (action.startsWith("source")) {
              const aggregate = /fsdb/i.test(view.meta.backend) && await findVhdlComparisonAggregate(view.backend, path);
              if (aggregate) {
                const names = aggregate.members.map(member => member.scope + "." + member.name);
                const chosen = await code.window.showQuickPick(names, { title: "选择要查看源码的成员" });
                if (chosen) await source.openKdbSource(view, chosen);
              } else await source.openKdbSource(view, selection.bits ? selection.name : path);
              return;
            }
            if (later) throw Error("该侧报告值记录于选区外 " + later.recordedFs + " fs。可在差异列表中定位该取值。");
            let signal = path;
            let tick = side ? entry.candidateTick : entry.referenceTick;
            if (/fsdb/i.test(view.meta.backend) && await findVhdlComparisonAggregate(view.backend, path)) {
              const other = await open(side ? 0 : 1);
              if (!other) return;
              const changeOrders = { ...entry.changeOrders };
              for (const selectionSide of ["reference", "candidate"] as const) {
                if (entry.nativeChangeEvidence?.[selectionSide]?.status !== "ambiguous") continue;
                const choice = await pickChange(entry, selectionSide);
                if (!choice || controller.signal.aborted) return;
                changeOrders[selectionSide] = choice.order;
              }
              const seed = Object.keys(changeOrders).length ? { ...entry, changeOrders } : entry;
              const members = await vhdlAggregateTraceMembers(result, seed, {
                reference: side ? other : view, candidate: side ? view : other,
              }, controller.signal);
              const selected = await code.window.showQuickPick((members ?? []).map(member => ({
                label: member[sideName].signal,
                description: member[sideName].recorded,
                tick: member[sideName].tick,
                order: member[sideName].traceOrderAtTick,
                recordedOrder: member[sideName].orderAtTick,
              })), { title: "选择要追踪的差异成员" });
              if (!selected) return;
              if (!view.kdb && !(await view.attachKdb())) return;
              const tick = selected.order === 0 && BigInt(selected.tick) > BigInt(view.meta.start)
                ? String(BigInt(selected.tick) - 1n) : selected.tick;
              await trace.showSignalTrace(view, selected.label,
                selected.recordedOrder && selected.order === undefined ? "drivers" : "context",
                tick, undefined, selected.order || undefined);
              return;
            }
            let changeOrder = entry.changeOrders?.[sideName];
            const evidence = entry.nativeChangeEvidence?.[sideName];
            if (evidence?.status === "ambiguous") {
              const choice = await pickChange(entry, sideName);
              if (!choice) return;
              changeOrder = choice.order;
            } else if (evidence?.status === "valueNotRecorded" || evidence?.status === "unavailable") {
              throw Error(evidence.status === "unavailable" ? evidence.reason : "The original waveform does not contain the reported value at this tick.");
            }
            if (!view.kdb && !(await view.attachKdb())) return;
            if (selection.bits) {
              signal = selection.name;
              if (changeOrder) {
                const names = selection.bits.map(bit => selection.name + "[" + bit + "]");
                const orders = await mappedChangeOrders(view, path, names, tick, changeOrder, controller.signal);
                const choices = names.flatMap((label, index) => orders[index] ? [{ label, order: orders[index] }] : []);
                const choice = choices.length > 1 ? await code.window.showQuickPick(choices, { title: "选择毛刺追踪位" }) : choices[0];
                if (!choice) return;
                signal = choice.label;
                changeOrder = choice.order;
              }
            }
            if (changeOrder === 0 && BigInt(tick) > BigInt(view.meta.start))
              tick = String(BigInt(tick) - 1n);
            await trace.showSignalTrace(
              view,
              signal,
              "context",
              tick,
              undefined,
              changeOrder || undefined,
            );
            return;
          }
          if (result.reference.path === result.candidate.path)
            throw Error("Opening both comparison sides requires two distinct waveform files.");
          const left = await open(0);
          if (!left) return;
          const right = await open(1);
          if (!right) return;
          const views = [left, right] as const;
          let names = result.pairs[entry.pair];
          let focus = entry;
          if (action === "trace-divergence") {
            const [reference, candidate] = views;
            await panel.webview.postMessage({ message: "正在追踪两次运行的上游分叉…" });
            const traceInput = result.nativeReport ? (await runner.prepareNativeTrace(result, index, controller.signal, {
              chooseRule: async () => (await code.window.showOpenDialog({
                title: "选择原始 Verdi nCompare 规则",
                filters: { "Verdi nCompare": ["ncr"] },
                canSelectMany: false,
              }))?.[0]?.fsPath,
            })).result : result;
            const traceSeed = traceInput.differences[index];
            const choices: { referenceChangeOrder?: number; candidateChangeOrder?: number } = {};
            for (const side of ["reference", "candidate"] as const) {
              if (traceSeed.nativeChangeEvidence?.[side]?.status !== "ambiguous") continue;
              const choice = await pickChange(traceSeed, side);
              if (!choice || controller.signal.aborted) return;
              if (side === "reference") choices.referenceChangeOrder = choice.order;
              else choices.candidateChangeOrder = choice.order;
            }
            const divergence = await traceComparisonDivergence(
              traceInput,
              { reference, candidate },
              (side, args, signal, attachedDesignOnly) =>
                traceContext(
                  side === "reference" ? reference : candidate,
                  args,
                  signal,
                  attachedDesignOnly,
                ),
              controller.signal,
              { difference: index, ...choices },
              traceVhdlSources && ((side, signals, operation, positions) =>
                traceVhdlSources(side === "reference" ? reference : candidate, signals, operation, positions)),
            );
            const status = divergence.complete ? "" : " · 追踪覆盖有限";
            const reason = divergence.issues
              .map((issue) => issue.reason)
              .slice(0, 3)
              .join(" · ");
            const sample = traceSeed.candidateSampleFs !== undefined && traceSeed.candidateSampleFs !== entry.candidateStartFs
              ? " · 待测取样 " + traceSeed.candidateSampleFs + " fs"
              : "seedSampleSource" in divergence && divergence.seedSampleSource === "reportAnchor" ? " · 采样时刻待核验" : "";
            const unverified = "scope" in divergence ? divergence.scope?.unverifiedUpstreamSamples : undefined;
            const aggregateMembers = "aggregateMembers" in divergence ? divergence.aggregateMembers : undefined;
            const staticSites = "staticSourceTraces" in divergence
              ? divergence.staticSourceTraces?.flatMap(trace => {
                const active = trace.active?.source;
                const side = trace.side === "reference" ? "基准" : "待测";
                return [
                  ...(active?.file ? [{
                    label: active.reportedFile + ":" + active.line,
                    description: side + " · Active Driver · " + trace.signal,
                    detail: "tick " + trace.active?.cursorTick + " · " + trace.active?.value,
                    site: active,
                  }] : []),
                  ...trace.sites.flatMap(site => site.file ? [{
                    label: site.reportedFile + ":" + site.line,
                    description: side + " · " + trace.signal,
                    detail: site.statement,
                    site,
                  }] : []),
                ];
              }) ?? [] : [];
            const inputDifferences = "vhdlInputDifferences" in divergence ? divergence.vhdlInputDifferences ?? [] : [];
            await panel.webview.postMessage({
              message:
                (divergence.upstream.length
                  ? "上游分叉候选 " + divergence.upstream.length
                  : "未找到有采样证据的上游差异") +
                status +
                (aggregateMembers ? " · 已核验 " + aggregateMembers.length + " 个差异成员" : "") +
                (staticSites.length ? " · 驱动源码 " + staticSites.length + " 处" : "") +
                (inputDifferences.length ? " · 活动扇入取值差异 " + inputDifferences.length : "") +
                sample +
                (unverified ? " · " + unverified + " 条上游取样待核验" : "") +
                (reason ? " · " + reason : ""),
            });
            if (!divergence.upstream.length) {
              if (!aggregateMembers?.length && !staticSites.length && !inputDifferences.length) return;
              const choice = await code.window.showQuickPick([
                ...inputDifferences.flatMap(input => input.history ? [{
                  label: input.reference.signal,
                  description: (input.history.startsAtWindowBoundary ? "窗口起点已有差异 · " : "持续差异起点 · ") +
                    (input.history.sampling === "cycle" ? "拍 " + input.history.onset.cycle : input.history.onset.startFs + " fs"),
                  detail: input.history.onset.referenceValue + " ↔ " + input.history.onset.candidateValue,
                  input,
                  onset: input.history.onset,
                }] : []),
                ...inputDifferences.map(input => ({
                  label: input.reference.signal,
                  description: "活动扇入 · " + input.reference.cursorValue + " ↔ " + input.candidate.cursorValue,
                  detail: input.candidate.signal,
                  input,
                  onset: undefined,
                })),
                ...(aggregateMembers ?? []).map(item => ({
                  label: item.reference.signal,
                  description: item.reference.recorded + " ↔ " + item.candidate.recorded,
                  detail: item.candidate.signal,
                  item,
                })),
                ...staticSites,
              ], { title: staticSites.length ? "定位差异成员或驱动源码" : "定位已核验的差异成员" });
              if (!choice || controller.signal.aborted) return;
              if ("site" in choice) {
                const position = new code.Position(choice.site.line - 1, 0);
                await code.window.showTextDocument(code.Uri.file(choice.site.file!), { selection: new code.Range(position, position) });
                return;
              }
              if ("input" in choice) {
                const { reference, candidate } = choice.input;
                names = { reference: reference.signal, candidate: candidate.signal };
                focus = choice.onset ??
                  { ...traceSeed, referenceTick: reference.cursorTick, candidateTick: candidate.cursorTick };
              } else {
                const { reference, candidate } = choice.item;
                names = { reference: reference.signal, candidate: candidate.signal };
                focus = { ...traceSeed, referenceTick: reference.tick, candidateTick: candidate.tick };
              }
            } else {
              const choice = await code.window.showQuickPick(
                divergence.upstream.map((item, position) => ({
                  label: (position === 0 ? "最早 · " : "") + item.pair.reference,
                  description:
                    item.comparisonTimeFs +
                    " fs · " +
                    (item.difference.orderedChanges?.reference.join(" → ") ||
                      item.difference.referenceValue) +
                    " ↔ " +
                    (item.difference.orderedChanges?.candidate.join(" → ") ||
                      item.difference.candidateValue),
                  detail: (item.sampleSource === "verifiedSample" ? "已核验取样 " + item.difference.candidateSampleFs + " fs · " :
                    item.sampleSource === "nativeDifferenceStart" ? "由原生差异起点采样 · " :
                    item.sampleSource === "reportAnchor" ? "使用报告锚点 · " : "") +
                    item.evidence[0].path.join(" → "),
                  item,
                })),
                {
                  title: "上游分叉" + status,
                  matchOnDescription: true,
                  matchOnDetail: true,
                },
              );
              if (!choice || controller.signal.aborted) return;
              names = choice.item.pair;
              focus = choice.item.difference;
            }
          }
          const ticks = [focus.referenceTick, focus.candidateTick];
          const paths = await Promise.all([
            comparisonWaveSignals(views[0].backend, names.reference),
            comparisonWaveSignals(views[1].backend, names.candidate),
          ]);
          if (action === "jump" || action === "navigate" || action === "trace-divergence") {
            activePair = entry.pair;
            const { alignment } = comparisonSettingsFor(result, entry.pair);
            const anchor = BigInt(focus.startFs);
            const differenceEnd = BigInt(focus.endFsExclusive);
            const range = referenceWindowFor(result, entry);
            const window = range ? BigInt(range.endFs) - BigInt(range.startFs) : 0n;
            await Promise.all(
              views.map(async (view, side) => {
                view.panel.reveal(columns[side], true);
                await editWaveView(
                  view,
                  { action: "add", signals: paths[side] },
                  controller.signal,
                );
                const scale = femtosecondsPerTick(view.meta.scale);
                const offset = !side
                  ? 0n
                  : focus.cycle === undefined
                    ? BigInt(alignment.candidateOffsetFs ?? "0")
                    : anchor - BigInt(ticks[side]) * scale;
                const localStart = side && focus.candidateStartFs !== undefined ? BigInt(focus.candidateStartFs) : anchor - offset;
                const localEnd = side && focus.candidateEndFsExclusive !== undefined ? BigInt(focus.candidateEndFsExclusive) : differenceEnd - offset;
                const plot = comparisonPlotRange(localStart, localEnd, window);
                const start = plot.start / scale;
                const end = (plot.end + scale - 1n) / scale;
                const first =
                  start < BigInt(view.meta.start)
                    ? view.meta.start
                    : String(start);
                const last =
                  end > BigInt(view.meta.end) ? view.meta.end : String(end);
                if (BigInt(first) < BigInt(last))
                  await editWaveView(
                    view,
                    { action: "window", start: first, end: last },
                    controller.signal,
                  );
                await setCursor(view, ticks[side]);
              }),
            );
            if (!controller.signal.aborted)
              panel.reveal(code.ViewColumn.Three, true);
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            await panel.webview.postMessage({ message: String(error) });
            report(error);
          }
        } finally {
          jumping = false;
          const pending = pendingNavigation;
          pendingNavigation = undefined;
          if (pending && !controller.signal.aborted)
            void handleMessage({ action: "navigate", ...pending });
        }
      },
    );
    panel.onDidDispose(() => {
      controller.abort();
      messages.dispose();
      panels.delete(filename);
      linked.delete(filename);
      rebound.delete(filename);
      windows.delete(filename);
    });
    panel.webview.html = project || /\.ncr$/i.test(filename) ? "<p>正在比较波形…</p>" : "<p>正在读取 nCompare 报告…</p>";
    const load = project ? runner.run(project, controller.signal).then(report => [report]) :
      /\.ncr$/i.test(filename) ? runner.runRuleFile(filename, controller.signal) : runner.runNativeReports(filename, controller.signal);
    void load
      .then((data) => {
        if (controller.signal.aborted) return;
        results = data;
        [result] = data;
        panel.webview.html = resultPage(data, randomBytes(16).toString("hex"));
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        panel.webview.html = "<p>" + escape(String(error)) + "</p>";
        report(error);
      });
  }

  context.subscriptions.push(
    { dispose: () => panels.forEach((panel) => panel.dispose()) },
    code.commands.registerCommand("waveWorkbench.importNCompare", async (uri?: vscode.Uri) => {
      try {
        const input = uri ?? (await code.window.showOpenDialog({
          title: "选择 Verdi nCompare 规则",
          filters: { "Verdi nCompare": ["ncr"] },
          canSelectMany: false,
        }))?.[0];
        if (!input) return;
        const { sections } = await compileNCompareRules(input.fsPath);
        if (sections.length > 1 || sections[0].comparisonCount > 1) {
          show(input.fsPath);
          return;
        }
        const { project } = sections[0];
        const selection = await code.window.showSaveDialog({
          defaultUri: code.Uri.file(input.fsPath.replace(/\.ncr$/i, "") + ".waveproj"),
          filters: { "Wave Workbench": ["waveproj"] },
        });
        if (!selection) return;
        const filename = /\.waveproj$/i.test(selection.fsPath) ? selection.fsPath : selection.fsPath + ".waveproj";
        if ([project.reference, project.candidate, input.fsPath].includes(filename))
          throw Error("Save the comparison to a separate project file.");
        await saveComparisonProject(filename, project);
        show(filename, project);
      } catch (error) {
        report(error);
      }
    }),
    code.commands.registerCommand("waveWorkbench.newComparison", async () => {
      try {
        const choose = async (title: string) =>
          (
            await code.window.showOpenDialog({
              title,
              canSelectMany: false,
              filters: {
                "Waveform or project": [
                  "waveproj",
                  "fsdb",
                  "fst",
                  "vcd",
                  "dsn",
                ],
              },
            })
          )?.[0]?.fsPath;
        const reference = await choose("选择基准波形或工程");
        if (!reference) return;
        const candidate = await choose("选择待测波形或工程");
        if (!candidate) return;
        const input = await code.window.showInputBox({
          prompt:
            "输入信号路径，逗号分隔。使用 基准=待测 映射路径，使用 scope: 比较整个实例",
          placeHolder:
            "top.dut.ready,top.old.q=top.new.q,scope:top.old=top.new",
          ignoreFocusOut: true,
        });
        if (!input) return;
        const pairs = [];
        const pairRules = [];
        for (const entry of input.split(",")) {
          const expression = entry.trim();
          const scope = expression.startsWith("scope:");
          const [reference, candidate = reference] = (
            scope ? expression.slice(6) : expression
          )
            .split("=")
            .map((part) => part.trim());
          if (scope)
            pairRules.push({
              referenceScope: reference,
              candidateScope: candidate,
            });
          else pairs.push({ reference, candidate });
        }
        const options = parseComparisonOptions({ pairs, pairRules });
        const destination = (
          await code.window.showSaveDialog({
            filters: { "Wave Workbench": ["waveproj"] },
          })
        )?.fsPath;
        if (!destination) return;
        const filename = /\.waveproj$/i.test(destination)
          ? destination
          : destination + ".waveproj";
        if (filename === reference || filename === candidate)
          throw Error("Save the comparison project to a separate file.");
        const project = { ...options, reference, candidate };
        await saveComparisonProject(filename, project);
        show(filename, project);
      } catch (error) {
        report(error);
      }
    }),
  );
  return {
    show,
    rebindViewer(viewer: Viewer) {
      rebound.forEach((rebind) => rebind(viewer));
    },
    syncCursor(viewer: Viewer, tick: WaveTick) {
      linked.forEach((sync) => sync(viewer, tick));
    },
    syncWindow(viewer: Viewer, start: WaveTick, end: WaveTick) {
      windows.forEach((sync) => sync(viewer, start, end));
    },
  };
}
