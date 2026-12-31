// SPDX-License-Identifier: MPL-2.0

import { setTimeout as delay } from "node:timers/promises";
import type * as vscode from "vscode";
import { staticGapLabels, temporalGapLabels } from "./rtl-trace";
import type { OpenGap } from "./rtl-trace-open-gaps";
import type { TraceReportPaths } from "./wave-signal-report";

type PathItem = vscode.QuickPickItem & { nodeId?: number; gapOffset?: number };
type PathChoice = vscode.QuickPickItem & {
  cursor?: string;
  endpointsOnly?: boolean;
  gapCounts?: Record<string, number>;
};

const gapLabelsZh: Record<string, string> = {
  unprovenInitialOrder: "初始求值顺序未知",
  unprovenTrigger: "缺少触发沿",
  noChangeInWindow: "窗口内无可用变化",
  unmapped: "无波形映射",
  staticBudget: "静态追踪达到上限",
  unresolvedProceduralLoop: "过程循环",
  unresolvedUpdateEvaluation: "自增或自减求值",
  unresolvedRuntimeInput: "运行时输入",
  unresolvedProceduralTiming: "过程时序",
  unresolvedVirtualInterfaceBinding: "虚接口绑定",
};

function gapItem(item: OpenGap, zh: boolean): PathItem {
  const time = "tick" in item ? ` @${item.tick}` : "";
  const line = item.location ? ` · L${item.location.range.start.line + 1}` : "";
  let detail = item.signal;
  if ("attachedSignal" in item && item.attachedSignal) {
    const anchor = item.attachment === "anchor";
    const role = zh ? (anchor ? "锚点" : "目标") : anchor ? "Anchor" : "Target";
    detail += ` · ${role} ${item.attachedSignal} @${item.attachedTick}`;
  }
  return {
    nodeId: item.nodeId,
    gapOffset: item.gapOffset,
    alwaysShow: true,
    label: item.signal.slice(item.signal.lastIndexOf(".") + 1) + time,
    description: `${item.detail}${line}`,
    detail,
  };
}

export async function pickTracePath(
  api: typeof vscode,
  report?: TraceReportPaths,
) {
  const zh = api.env.language.startsWith("zh");
  if (!report || !(report.timing || report.upstream || report.downstream)) {
    void api.window.showInformationMessage(
      zh
        ? "请先在「追踪」菜单生成信号追踪报告。"
        : "Create a signal trace report from the Trace menu first.",
    );
    return;
  }
  const title =
    report.tick === undefined
      ? report.signal
      : `${report.signal} @ ${report.tick}`;
  const choices: PathChoice[] = [
    {
      label: zh ? "时间因果 · 上游端点" : "Timing · upstream endpoints",
      cursor: report.timing,
      endpointsOnly: true,
    },
    {
      label: zh ? "时间因果 · 所有节点" : "Timing · all nodes",
      cursor: report.timing,
    },
    {
      label: zh ? "静态驱动 · 上游" : "Static drivers · upstream",
      cursor: report.upstream,
    },
    {
      label: zh ? "静态负载 · 下游" : "Static loads · downstream",
      cursor: report.downstream,
    },
  ].filter((choice) => choice.cursor);
  const directions = zh
    ? { timing: "时间因果", upstream: "静态驱动", downstream: "静态负载" }
    : {
        timing: "Timing",
        upstream: "Static drivers",
        downstream: "Static loads",
      };
  for (const key of ["timing", "upstream", "downstream"] as const) {
    const gapCounts = report.openGapCounts?.[key];
    if (!report[key] || !gapCounts) continue;
    const total = Object.values(gapCounts).reduce(
      (sum, count) => sum + count,
      0,
    );
    choices.push({
      label: `${directions[key]} · ${zh ? "证据缺口" : "Open gaps"}`,
      description: String(total),
      cursor: report[key],
      gapCounts,
    });
  }
  const choice =
    choices.length === 1
      ? choices[0]
      : await api.window.showQuickPick(choices, { title });
  if (!choice?.cursor) return;
  const cursor = choice.cursor;
  const timing = cursor === report.timing;
  let gapReason: string | undefined;
  if (choice.gapCounts) {
    const labels: Record<string, string> = timing
      ? temporalGapLabels
      : staticGapLabels;
    const reasons = Object.entries(choice.gapCounts).map(([reason, count]) => ({
      label: (zh && gapLabelsZh[reason]) || labels[reason] || reason,
      description: `${count} · ${reason}`,
      reason,
    }));
    gapReason = (
      await api.window.showQuickPick(reasons, {
        title: `${choice.label} · ${title}`,
        matchOnDescription: true,
      })
    )?.reason;
    if (!gapReason) return;
  }
  const picker = api.window.createQuickPick<PathItem>();
  const target = title.slice(report.signal.lastIndexOf(".") + 1);
  const previous = {
    iconPath: new api.ThemeIcon("chevron-left"),
    tooltip: zh ? "上一页" : "Previous page",
  };
  const next = {
    iconPath: new api.ThemeIcon("chevron-right"),
    tooltip: zh ? "下一页" : "Next page",
  };
  picker.placeholder = timing
    ? zh
      ? "搜索信号名，可在末尾加 @445000 指定 tick"
      : "Search a signal, optionally ending with @445000 for an exact tick"
    : zh
      ? "搜索实例或信号名"
      : "Search an instance or signal name";

  let pending: AbortController | undefined;
  let nextOffset: number | undefined;
  const history: number[] = [];
  async function load(offset: number, typing = false) {
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    picker.busy = true;
    picker.items = [];
    try {
      if (typing) await delay(120, undefined, { signal });
      const query = picker.value.trim();
      const at = timing ? /\s*@(\d+)$/.exec(query) : undefined;
      const page = await report.graphs.pathCandidates(
        cursor,
        {
          offset,
          limit: 64,
          section: gapReason ? "openGaps" : "pathCandidates",
          gapReason,
          endpointsOnly: choice.endpointsOnly,
          signalFilter: at ? query.slice(0, at.index) : query,
          tick: at?.[1],
        },
        signal,
      );
      if (signal.aborted) return;
      const end = offset + page.items.length;
      const range = end ? `${offset + 1}–${end} / ${page.total}` : "0";
      picker.title = `${choice.label} · ${target} · ${range}`;
      const rows: PathItem[] =
        page.section === "openGaps"
          ? page.items.map((item) => gapItem(item, zh))
          : page.items.map((item) => {
              const description = [`#${item.nodeId}`];
              if ("tick" in item) {
                description.push(`@ ${item.tick}`);
                if (item.value !== undefined)
                  description.push(`= ${item.value}`);
                if (item.callbackOrdinal !== undefined)
                  description.push(
                    `${zh ? "回调" : "Callback"} #${item.callbackOrdinal}`,
                  );
                if (item.hops !== undefined)
                  description.push(
                    zh ? `${item.hops} 跳` : `${item.hops} hops`,
                  );
              }
              return {
                nodeId: item.nodeId,
                alwaysShow: true,
                label: item.signal.slice(item.signal.lastIndexOf(".") + 1),
                description: description.join(" · "),
                detail: item.signal,
              };
            });
      nextOffset = page.nextOffset;
      picker.buttons = [
        ...(history.length ? [previous] : []),
        ...(nextOffset !== undefined ? [next] : []),
      ];
      picker.items = rows;
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      if (!signal.aborted) picker.busy = false;
    }
  }

  try {
    const selected = await new Promise<PathItem | undefined>(
      (resolve, reject) => {
        let offset = 0;
        picker.onDidHide(() => resolve(undefined));
        picker.onDidChangeValue(() => {
          history.length = 0;
          offset = 0;
          void load(0, true).catch(reject);
        });
        picker.onDidAccept(() => {
          const item = picker.selectedItems[0];
          if (item && !picker.busy) resolve(item);
        });
        picker.onDidTriggerButton((button) => {
          if (picker.busy) return;
          if (button === next && nextOffset !== undefined) {
            history.push(offset);
            offset = nextOffset;
          } else if (button === previous && history.length) {
            offset = history.pop()!;
          } else return;
          void load(offset).catch(reject);
        });
        picker.show();
        void load(0).catch(reject);
      },
    );
    if (!selected) return;
    if (selected.nodeId === undefined) {
      void api.window.showInformationMessage(
        zh
          ? "该缺口缺少可追踪的连接节点。"
          : "This gap has no attached trace node.",
      );
      return;
    }
    const result = report.graphs.previewPath(
      cursor,
      selected.nodeId,
      new AbortController().signal,
      selected.gapOffset,
    );
    if ("schematicOmitted" in result) {
      void api.window.showInformationMessage(result.schematicOmitted);
      return;
    }
    return result.schematic;
  } finally {
    pending?.abort();
    picker.dispose();
  }
}
