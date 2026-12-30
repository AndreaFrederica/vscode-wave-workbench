// SPDX-License-Identifier: MPL-2.0

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as files from "node:fs/promises";
import * as path from "node:path";

export interface WaveTask {
  label: string;
  filename?: string;
  started: number;
}

const labels: Record<string, string> = {
  wave_open: "打开波形",
  wave_close: "关闭波形",
  wave_search: "查找信号",
  wave_clip: "截取波形",
  wave_live_start: "启动在线仿真",
  wave_live_control: "控制在线仿真",
  wave_debug_request: "RTL 调试",
  wave_math: "波形数学",
  wave_tcl: "执行波形 Tcl",
  wave_schematic: "读取原理图",
  wave_save_project: "保存波形工程",
  wave_activity: "统计信号活动",
  wave_signal_values: "读取信号值",
  wave_convert_to_fst: "转换 FST 波形",
  wave_query_defaults_get: "读取查询默认值",
  wave_query_defaults_set: "设置查询默认值",
  wave_query_defaults_clear: "清除查询默认值",
  wave_find_windows: "查找条件窗口",
  wave_sample_at_clock: "逐拍采样",
  wave_fold_transactions: "配对事务",
  wave_diff: "比较多次仿真",
  wave_diff_clusters: "分组仿真差异",
  wave_static_open: "加载 RTL 工程",
  wave_static_instances: "查询 RTL 实例",
  wave_static_files: "查询 RTL 文件",
  wave_static_signals: "查询 RTL 信号",
  wave_static_trace: "追踪 RTL 连接",
  wave_static_close: "关闭 RTL 工程",
  wave_trace_active_drivers: "分析活跃驱动",
  wave_trace_signal: "追踪信号上下游与变化原因",
  wave_driver_contributors: "查询赋值依赖",
  wave_present_trace: "生成追踪原理图",
  wave_diff_trace: "追踪首处分歧",
  wave_trace_downstream: "追踪下游变化",
  open_session: "打开分析会话",
  close_session: "关闭分析会话",
  session_info: "读取分析会话",
  prepare_session: "准备波形与 RTL 会话",
  open_static_session: "准备静态 RTL 会话",
  query_defaults_set: "设置查询默认值",
  query_defaults_get: "读取查询默认值",
  query_defaults_clear: "清除查询默认值",
  convert_vcd_to_fst: "将 VCD 转为 FST",
  convert_fsdb_to_fst: "分析或转换 FSDB",
  find_instances: "查找实例",
  list_modules: "列出模块",
  scope_info: "读取实例层次",
  list_signals: "列出信号",
  signal_info: "读取信号声明",
  files: "查找 RTL 文件",
  signal_values: "读取信号值",
  signal_activity: "统计信号活动",
  find_time_windows: "查找条件窗口",
  signal_connectivity: "查询连接",
  signal_drivers: "查询驱动",
  signal_loads: "查询负载",
  signal_fanin: "追踪扇入",
  active_drivers: "分析活跃驱动",
  driver_contributors: "查询赋值依赖",
  trace_value: "追踪信号值",
  trace_x: "追踪未知值",
  sample_at_clock: "逐拍采样",
  fsm_transitions: "分析状态跳转",
  signal_downstream: "追踪下游变化",
  fold_transactions: "配对事务",
  diff_waveforms: "比较多次仿真",
  open_wave_view: "打开波形视图",
  update_wave_view: "更新波形视图",
  list_wave_views: "列出波形视图",
  get_view_state: "读取波形视图",
  close_wave_view: "关闭波形视图",
};

export function waveToolTask(
  workspace: string,
  name: string,
  args: Record<string, unknown>,
  selected?: string,
) {
  let filename: unknown;
  if (!name.startsWith("wave_")) {
    filename =
      args.wave_path ??
      args.fst_path ??
      args.fsdb_path ??
      args.vcd_path ??
      args.filelist_path ??
      args.session_path ??
      (Array.isArray(args.fst_paths) ? args.fst_paths[0] : undefined);
  } else if (name.startsWith("wave_static_")) {
    filename =
      args.filelist ?? args.videManifest ?? args.designJson ?? args.file;
  } else if (name.startsWith("wave_diff") && Array.isArray(args.paths)) {
    filename = args.paths[0];
  } else {
    filename =
      args.waveform ??
      args.program ??
      (name === "wave_open" || name === "wave_convert_to_fst"
        ? args.path
        : selected);
  }
  return {
    label:
      name === "wave_export"
        ? "导出波形 " + String(args.format ?? "").toUpperCase()
        : (labels[name] ?? name),
    filename:
      typeof filename === "string"
        ? path.resolve(workspace, filename)
        : undefined,
  };
}

const filenamePattern = /^task-(\d+)-[a-f0-9-]{36}\.json$/;

export function startBackgroundTask(directory: string, task: WaveTask) {
  const filename = path.join(
    directory,
    `task-${process.pid}-${randomUUID()}.json`,
  );
  try {
    fs.writeFileSync(filename, JSON.stringify(task), {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    // Task reporting must not prevent a waveform operation from running.
  }
  return () => {
    try {
      fs.rmSync(filename, { force: true });
    } catch {}
  };
}

export async function readBackgroundTasks(
  directory: string,
): Promise<WaveTask[]> {
  const entries = await files.readdir(directory, { withFileTypes: true });
  const tasks = await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isFile()) return;
      const match = filenamePattern.exec(entry.name);
      if (!match) return;
      const pid = Number(match[1]);
      if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) return;
      const file = path.join(directory, entry.name);
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH")
          await files.rm(file, { force: true }).catch(() => {});
        return;
      }
      try {
        if ((await files.stat(file)).size > 32 * 1024) return;
        const task = JSON.parse(await files.readFile(file, "utf8"));
        if (
          typeof task?.label === "string" &&
          typeof task.started === "number" &&
          Number.isFinite(task.started) &&
          (task.filename === undefined || typeof task.filename === "string")
        )
          return task as WaveTask;
      } catch {}
    }),
  );
  return tasks.filter((task): task is WaveTask => !!task);
}
