# 当前实现目标

优先完成 Wave Workbench × 修改版 VIDE 的单信号 RTL 追踪验收。以用户在波形上选中的实例、位段和 A 游标为起点，让界面、MCP 和 Tcl 能回答“谁在写、为什么在这个时刻变化、还会影响哪里”。[分阶段目标](RTL_TRACE_PLAN.md) · [验收记录](RTL_TRACE_AUDIT.md)

1. **自动追踪和图表**。用 `wave_trace_signal` 汇总驱动、负载和时间因果图。详细报告给出到达所选变化的路径、源码、控制条件、可比较的 RTL 驱动值和证据缺口。用 `wave_trace_job` 查看长任务进度、取消或读取结果。大图支持分页、按路径提取和续查。`wave_trace_resume` 可保存续查后的累计图。[使用方法](RTL_TRACE_QUICKSTART.md)
2. **精确执行和在线仿真**。对照原始波形、求值、实际提交与暂停现场。逐位核验重叠更新、同一时刻的多次写入和未发生值变化的写回。保留缺少调度证据的候选。
3. **大型工程和兼容性**。从仿真构建信息恢复 TB 和 RTL 的编译配置，复核全芯片静态索引、自动续查预算、真实 IDE 交互和跨平台 VSIX。[检查 TODO](CHECK_TODO.md#rtl-trace)

## 自动化调试与工具对照

1. **数字波形分析**。前台、后台 MCP 及 Tcl 已通过 Tencent/wave-mcp 1.1.1 的 37 个原名工具调用。原会话和腾讯生成的 RTL 映射覆盖层次过滤、位选、事务、状态迁移、追踪与成组视图。继续复核 Verilator 和修改版 VIDE 的复杂分支证据及大型设计，并用原版 nCompare 验收差异区间。[腾讯工具对照](CHECK_TODO.md#腾讯工具对照) · [调用示例](COMMANDS.md#腾讯-wave-mcp-接口)
2. **从分歧追踪到 RTL**。`wave_diff_trace` 按物理时间定位两侧波形并使用各自的 RTL 编译配置。`wave_trace_active_drivers` 结合修改版 VIDE 和波形观测筛选驱动，执行记录补充同值写回。无波形时通过 `wave_static_open` 从源码查询驱动与负载。[调用示例](COMMANDS.md#从首处分歧追踪到-rtl)
3. **复现调试现场**。`wave_present_trace` 提供游标、标记、源码位置和有节点上限的追踪原理图。下一步复核大型 KDB 与混合语言工程，扩展静态层次定位。[检查 TODO](CHECK_TODO.md#自动化波形分析)

## 其他在研功能

1. **模拟与混合信号**。读取和显示实数波形，支持 A/B 测量、滞回生成数字波形、导出及 LuaJIT 和 V8 混合信号解码。先以 VCD、FST 和可运行的 Verdi SDK 样本交付，独立 FSDB 已验收 VCS 的 `real` 和 `shortreal` 样本，继续核对 RNM 和 AMS/SPICE。 [模拟波形计划](ANALOG_WAVE_PLAN.md)
2. **RTL 模块原理图**。以 Verilator JSON 和 VCS KDB 为输入，从展开后的顶层逐级浏览子实例和端口连线，并跳到源码。Verilator 视图支持模块内的赋值与时序过程。局部信号图可切换上游或下游、显示 A 游标值，也可打开信号所属模块。后续扩展复杂接口连线、综合网表、时间因果标注和直接从 RTL 自动生成。 [现有 RTL Trace 计划](RTL_TRACE_PLAN.md)

检查项、实测结果和跨平台待验收内容见 [检查 TODO](CHECK_TODO.md)。多引擎解码器的接口扩展见 [解码器计划](DECODER_PLAN.md)。
