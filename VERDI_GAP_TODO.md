# 对照 Verdi 手册的调试、追踪与波形 TODO

Wave Workbench 基线为 `71e508c`，Vide 基线为 `8d505201`。商业端以本机 Verdi T-2022.06-SP2 随附手册为准，公开资料用于补充 RDA 和仿真器集成范围。页码使用手册印刷页码。工程验收优先使用 OpenTitan/Nova 已有的 VCS、Verilator、双 hart 和 AXI/TileLink 用例。

| 手册里确认的能力 | Wave Workbench 当前基线及主要差距 |
| --- | --- |
| **nCompare** 可配置名称映射、时间范围、时移、容差、时钟或条件触发、四态及同刻变化规则。批处理与 GUI 共用比较规则，结果可按时间和层次过滤并跳到 nWave。 | 已支持双运行工程、物理时间对齐、名称和实例映射、四态规则、差异列表、时间和层次过滤，以及从差异回到两侧波形和 RTL trace。已在 VS Code 桌面验证大于 2^53 的精确游标和双侧视窗联动。剩余范围包括更多复杂门控规则组合的原版逐条对照。见 **比较**。来源 `verdi.pdf` pp. 782–806、附录 D pp. 1960–2005。 |
| **nWave / nState** 有值、转换和通配查询、同刻变化显示、多窗联动、状态转移图和状态序列搜索。显示能力依赖 dump 中保存的数据。 | 已支持全窗口条件和转换查找、同 tick 有序变化、稳定值提示、状态转移图、状态序列搜索、decoder 自动标签和重复转移定位。剩余边界是复杂 nState 自动布局、通配状态规则和大状态图性能。见 **波形**。来源 `verdi.pdf` pp. 504–505、553–555、669–671，`tcl.pdf` pp. 485–486、633–638。 |
| **OneTrace / Temporal Flow View** 有静态 Driver/Load、按当前值回溯、按拍和按变化时刻展开、活动输入和触发 X 的路径。交互模式下还可用 TB 调用帧。 | 已有跨实例、跨 DUT/TB 的静态和时间追踪，支持按拍、按变化、分支、求值、提交和回调记录，并保留 X 来源和证据缺口。剩余边界是更复杂的 Behavior Trace 原版逐路径对照、跨窗口统一定位及带帧的动态 TB 证据。见 **追踪**。来源 `verdi.pdf` pp. 142–153、749–753、775–781，`Verdi_SVTB_Interactive_Debug.pdf` pp. 170–184。 |
| **交互仿真** 有按实例和语句列定位的条件断点、调用栈和线程、局部变量、运行中加采、检查点、状态恢复和反向单步。部分能力依赖仿真器和编译选项。 | 已验证标准 launch.json 启动 VCS、源码和条件断点、按拍单步、动态加采、线程与调用栈、检查点恢复、反向执行及 RTL/TB 目标切换。能力随 VCS、Verilator harness、编译选项和许可证变化，VCS 语句列、外部 I/O 和部分槽内回退仍保留边界。见 **调试**。来源 `Verdi_SVTB_Interactive_Debug.pdf` pp. 10–20、41–49、76–93、97–111、138–167。 |
| **断言、日志和事务** 有 SVA attempt 及时间轴、日志定位、UVM phase/factory/sequence、事务属性、关系、事务表和事务比较。 | 已有结构化、VPI、Verdi FSDB assertion 入口、property 汇总和筛选、VCS UVM phase/objection/factory/sequence 录制、调用帧和源码跳转，以及 AXI/TileLink 事务关联与比较。剩余范围是原生 FSDB 未暴露的 property 表达式、子序列和局部变量，以及未插桩会话的在线 factory 全量枚举和对象生命周期。见 **验证事件**。来源 `verdi.pdf` pp. 1118–1141，`UVMDebugUserGuide.pdf` pp. 55–73，`Verdi_Transaction_and_Protocol_Debug.pdf` pp. 70–100、115–158，`RDA_UserGuide.pdf` pp. 18–23。 |

## P0 · 两次仿真的首个差异

- [x] **比较 1｜双运行工程。** 在 `.waveproj` 保存基准/待测波形各自的 KDB 或 Verilator 树、编译配置、信号对应关系和时间窗。用同名模块位于两个不同源码目录的用例验收。重开工程后，两边信号和源码跳转各自对应原构建。
- [x] **比较 2｜四态比较引擎。** 先做精确物理时间、显式路径映射和固定时移。复用原生窗口查询，结果提供首个差异、连续差异区间以及缺信号或时间窗不重叠的原因。用混合时间单位、X/Z、窗口起点已有值、截断和超长 tick 验收。UI、前台 MCP 与后台 MCP 返回同一个首差异。
- [x] **比较 3｜差异联动。** 两组波形使用同步时间尺和 A 游标。结果可按时间、信号和实例筛选，可跳前/后差异。点击一条差异后，两侧各定位原始 tick 和源码，并可对任一侧发起 A 游标追踪。用同一个 OpenTitan 仲裁用例的通过版和改动版验收从首个异常握手跳到 RTL。
- [x] **波形 1｜大波形基准。** 使用已有约 1.3 GB、118 万信号声明的 FSDB，再加入高事件密度和长时间窗样本。记录首个可交互画面、信号搜索、A 游标取值、连续平移缩放 p50/p95 及后端和宿主峰值内存。记录热/冷状态、后端和行数，对照同机同文件同操作下的 Verdi。复用 [现有浏览回归](VALIDATION.md)。

## P1 · 日常 RTL 调试

- [x] **比较 4｜按拍和条件对齐。** 支持双方各自的时钟边沿或 reset 释放后开始比较，提供明确的时间容差与 X/Z 匹配选项。用存在固定延迟、边沿数不同、握手跨拍的两个运行验收。报告保留物理 tick、对齐后的拍号和所用规则。
- [x] **比较 5｜批量复用和导出。** 保存可审阅的比较配置，从 MCP 或命令行重跑，导出 JSON 与文本差异报告。验收正常、首差异、输入缺失和取消四种结果，验证同一配置在 GUI 与批处理一致。
- [x] **波形 2｜全窗口事件查询。** 支持选中信号的下一处值、指定转换和多信号组合条件，在当前 viewport 之外也能继续向前/向后查找。用四态掩码、窄脉冲、跨读取批次和无结果的用例验收。
- [x] **波形 3｜同一时刻的多次变化。** 数据含有序事件时显示同 tick 的变化序列，点击具体变化可带序号发起 trace。分别用保留 glitch 的 dump 和只保留槽末值的样本验收显示与可用性提示。
- [x] **追踪 1｜源文件、实例、波形、时间图联动。** 点击图中的赋值、输入或时钟边时，四处使用一致的运行、实例和 tick。加入显式的稳定值按拍视图和有序事件视图。用两例同名实例以及后到回调的 VCS 用例验收选中目标和证据来源。
- [x] **调试 1｜常用条件断点。** 先实现对已采样四态信号的表达式、命中次数、logpoint 和按仿真时刻暂停。条件在声明的采样阶段求值，断点面板显示命中位置和阶段。用错实例、X 条件、未采样信号和不停机 logpoint 验收。
- [x] **调试 2｜运行中动态加采。** 先验证 VCS 可用的接口和数据边界，再允许在暂停时从实例树追加信号。记录每条信号的起采时间，已有波形保持可见。用 3 ns 开始加采、4 ns 首次变化的用例验收，并检查 3 ns 前的未知历史。
- [x] **调试 3｜实时与离线证据一致。** 在同一工程中关联实时采样、模拟器波形和执行记录，并展示各自的时间范围与精度。用同一次仿真的断点、单步和离线重开验收。对 VCD、FSDB 与实时采样分别核实时间槽内证据可见范围。

## P2 · 复杂因果和验证事件

- [x] **追踪 2｜触发 X 的源头。** 从第一次进入 X 的事件回溯数据、控制、冲突驱动和未初始化状态，保留可能多源和首次观测信息。用明确单源 X、两个独立来源、Z 参与解析和未 dump 的四个用例验收。
- [x] **追踪 3｜扩大真实设计覆盖。** 按现有 [RTL Trace 验收清单](CHECK_TODO.md#rtl-trace) 补验生成层次、interface/modport、动态数组、并发驱动、合并 NBA 和跨时钟路径。固定节点数、查询时间及中断恢复的测量方式，记录可验证路径与未观测提交。
- [x] **验证事件 1｜SVA 和日志时间轴。** 从可用记录导入断言的路径、attempt、开始/结束 tick 和结果，以及日志的时间、严重级别、发出处。点击失败同步源码、游标和相关信号，可转入 trace。用同一时刻结束的两个 attempt、一次 vacuous 成功和一个未带时间戳的日志验收。
- [x] **验证事件 2｜事务表、关联及比较。** 在当前 AXI/TileLink 事务行基础上加入可排序的属性表、跨流关系、原始信号定位和两次运行的事务差异。先用现有桥接用例，再用多 outstanding、乱序响应、重试及错误响应验收。保留事务 ID 及关联规则。
- [x] **验证事件 3｜UVM/VIP 记录导入。** 先支持可获得的日志或结构化事务导出，保留 component、sequence、事务属性及记录来源。用一个最小 UVM sequence 到 AXI/TL 事务的联动验收。运行时对象和约束求解待调试适配层验证。
- [x] **波形 4｜状态机与状态序列。** 支持从已有枚举或显式状态表建立可点击的状态转移图，随 A 游标更新状态。用复位、合法跳变、非法状态及重复状态序列验收。
- [x] **波形 5｜大库与实数比较。** 扩展到持续高事件密度的 FSDB/FST、长采样会话及数字与实数同屏。为实数比较定义采样对齐、插值、单位及容差规则，用同一 SPICE/AMS 输出的已知偏差和缺样片段验收。参见 [模拟波形计划](ANALOG_WAVE_PLAN.md)。

## P3 · 模拟器集成

- [x] **调试 4｜语句、线程和调用栈。** 先验证 VCS / Verilator 能提供的实例、语句列、线程、调用帧、变量和 step 行为。以 backend capability 控制入口。用同一行两条语句、并发进程及嵌套 task 分别核对事件位置和可用的局部变量。
- [x] **调试 5｜检查点与反向单步。** 先证明所用仿真器能恢复时间、RTL/TB 变量、随机状态及待执行事件，再接入可支持的反向命令。以固定种子在同一检查点重跑，对照信号、输出及事件顺序。记录 DPI、外部文件和不可恢复输入的约束。
- [x] **调试 6｜UVM 对象和约束。** 评估受支持的对象访问、phase/sequence 断点、factory 覆盖和 solver 数据。用分阶段的 capability 验收，只对可读取的对象和状态提供检查入口。
- [x] **验证事件 4｜回归失败定位。** 从失败日志、断言或事务差异选择可复现的基准/待测运行，保留构建、种子、输入和差异。用多条具有同一原因的失败日志和一条独立 DUT 失败验收分组及证据链接。

## 文档来源与完成记录

本机手册位于 `$VERDI_HOME/doc`。上面的章节对应本机版本。公开资料补充回退、断言和回归工作流。 [Synopsys Verdi 产品手册](https://www.synopsys.com/content/dam/synopsys/verification/datasheets/verdi-ds.pdf) · [Synopsys Verdi RDA 手册](https://www.synopsys.com/content/dam/synopsys/verification/datasheets/synopsys-verdi-rda-datasheet.pdf) · [Synopsys WaveUtils 性能案例](https://www.synopsys.com/blogs/chip-design/verdi-waveform-utilities.html)

每项完成后在该条补上提交、可复现用例及结果。验收数据有版本依赖时记录仿真器、波形后端及采集选项。需要编辑器联动的任务用实际 VS Code 桌面完成一轮验证。

### 实现与验收记录

| 项目 | 当前证据 | 待核对 |
| --- | --- | --- |
| 比较 1–3 | VCS T-2022.06-SP2 使用同一个 OpenTitan `rv32a_atomic_adapter_tb`、同一随机种子和两份独立源码及 KDB 编译。待测版仅改变轮询起点。基准通过，待测触发 `RoundRobinPointerWins_A`。前台和后台 MCP 均定位 `atomic_req_ready_o` 在 370 ns 首次出现 `10 ↔ 01`。实际 VS Code 桌面点击差异后，两侧 A 均为 `370000` ps，源码分别返回各自的 `rv32a_atomic_adapter.sv:133`。后台 Vide 对待测独立 filelist 的追踪包含 `selected_hart`。本地证据在 `/tmp/ww-compare-vcs.jT6m9s`。四态、窗口起点、混合单位、截断、缺失信号和超过 2^53 的比较有单元用例。 | 批次 315–317 已在真实 VCS FSDB 和 VS Code 桌面验证 64 位 tick 的精确跳转、双侧游标和时间窗联动，以及工程重开。 |
| 波形 1 | `doc/rv32a_atomic_cases_ul/add/waves.fsdb` 为 1,370,121,193 字节，1,184,736 条声明。Playwright 用 `native-fsdb`、12 行、3 次新启动后端和 24 组加载后交互。首屏 p50/p95 为 5.110/5.180 s，搜索 33.31/33.74 ms，游标 935.93/983.42 ms，平移 1064.62/1883.19 ms，缩放 66.65/72.09 ms。后端峰值 743,524 KiB，Playwright 宿主峰值 481,880 KiB。同机 Verdi 对同一文件和行、时间范围，以一轮 Tcl 试验测得初次打开并加入行 1.062 s，8 次运行的游标、平移、缩放 p50/p95 为 8/37、1/14、1/2 ms。Verdi Tcl 在应用已经启动后计时，并刷新窗口，搜索限于 `/tb`，WorkBench 的搜索使用全目录，渲染计时包含两帧。系统文件缓存由操作系统管理。密集样本使用 12 路、120 万时间点的同一数据分别导出 FST 和 FSDB，两组基准均通过。 | 同机桌面复跑使用相同的 12 条信号、`/tb` 中的 `*clk*`、1 ps 时间位置和 24 次操作。VS Code 首屏 p50/p95 为 6021/6123 ms，作用域搜索 221/603 ms，A 游标和 12 路取值 3853/4092 ms，平移 13.07/16.18 ms，缩放 7.55/12.60 ms。扩展宿主峰值 198904–201268 KiB，读者峰值 808580–810492 KiB。Verdi 相同操作为 884/895、0/1、10/217、1/1、1/2 ms，nWave 进程峰值 472144–476176 KiB。VS Code 使用 Tcl 桥、WebView 确认和单独的 FSDB 进程。Verdi 在应用启动后直接计时。前者平移与缩放的画面渲染另由 Playwright 两帧计时给出。三次均重开应用或后端，系统文件缓存保留。独立 Rust FSDB 读者对该大文件报告未支持的窗口标志，本轮桌面使用已通过的 Verdi FSDB Reader。原始数据见 `/tmp/ww-verdi-fsdb-desktop.89LaFj` 与 `/tmp/ww-verdi-native-bench`。 |
| 比较 4–5 | 按双方时钟和可选 reset 状态对齐，按参考运行的物理时间取窗，报告同时保存拍号和双方 tick。基准 3 拍、待测 2 拍，具有 10 ns 相位差和跨拍握手的用例通过。仅按 reset 对齐时，报告时移为 −10 ns，1 ns 的瞬时差异受持续时间容差过滤。四态通配独立验证。JSON 与文本批处理覆盖无差异、首差异、缺信号和取消。真实 VS Code 导出 OpenTitan 比较的 JSON、文本，并取消中间一次保存，两份导出均与前台 MCP 一致。 | — |
| 波形 2–3 | `wave_find_event` 和 VS Code 命令使用原生窗口分页。9000 tick 历史中，带 `?Z` 条件的单 tick 脉冲跨越两个查询页，前后向均找到 tick 8196，无匹配条件返回空。真实 VS Code 桌面从 0–35 的视窗跳到该脉冲，A 游标为 8196。真实 VCS 生成有序 VCD，VS Code 在 tick 2 显示 `X → 1`，选择 Change 1 后报告保留该变化序号。独立读者打开带采样标记的槽末 VCD 时，桌面提供稳定值追踪并显示可用性说明。原始报告和截图在 `/tmp/ww-verdi-ordered-desktop.ZEBdcE`。 | — |
| 追踪 1 | 时间图的变化或赋值入口同步源码、设计树实例、显示信号和该次运行的 A 游标。追踪树显示 **Stable values at A** 与事件历史。实际 VCS 同名实例场景的独立静默 MCP 测试验证两边分别绑定独立 scope，连续赋值测试排除同 tick 晚到的 VPI 输入回调。Verilator FST 扩展宿主测试验证稳定值及赋值跳转。 | VCS 复验用 `/tmp/ww-xmr-same-file.GxRqX7` 与 `/tmp/ww-continuous-callback.RDUfMm`，桌面视图见 `/tmp/ww-verdi-ordered-desktop.ZEBdcE/trace-tree.png`。 |
| 调试 1 | DAP 接受四态掩码、命中次数、logpoint、按 tick 暂停。真实 VCS `vpi_dap_conditions_tb.sv` 测试通过，同一行两实例只命中指定实例。tick 3 的 logpoint 报告 X 且继续运行，按时刻断点停在 tick 3，下一次条件断点在 tick 5 绑定到右侧实例。未采样路径拒绝绑定。真实 VS Code 使用标准 `launch.json` 和原生断点 API 验收，槽末采样阶段在 DAP 停止事件中显示。详见 `/tmp/ww-verdi-dap-conditions-ui.9lfH5E/ready.json`。 | — |
| 调试 2–3 | VS Code 标准 `launch.json` 启动真实 VCS。暂停后从 KDB 选中的 `clock_tb` 实例通过 VPI 枚举候选，在 3 ns 加采 `d=0101`，4 ns 改为 `1010`，已有 `clk` 行保留。3 ns 之前没有该通道的样本。另一轮由标准 DAP 函数断点 `$tick == 3` 暂停，继续按时钟步进并保存、重开同次运行的工程。证据菜单显示 0–8 ns 槽末样本、稳定值 FSDB 与有序执行记录。普通 VCD 读者显示文件记录中的同刻序列，导出的采样 VCD 保留槽末采样标记。证据见 `/tmp/ww-evidence-breakpoint.CKNJMi/evidence-ready.json` 与 `hit.json`。 | — |
| 追踪 2 | `wave_trace_x` 与编辑器的 **Trace First Observed X** 从第一次进入 X 开始。VCS 的 `vcs_trace_x_tb.sv` 经 Vide 和独立读者验证单源、两源 X/Z、控制、冲突及未 dump。2 ns 的冲突保留 `d0=1`、`d1=0` 两个可能驱动，4 ns 从 XOR 追到 `d0=X` 和 `d1=Z`，未 dump 的驱动显示 `unmapped`。另有 VCD 同 tick 内 `0 → Z → X → 0` 测试。 | 实际 VS Code 从 4 ns 执行 **Trace First Observed X** 后跳到 2 ns，报告保留两路可能驱动。采样后端仅能从其最早可见的 X 开始，无法重建未采样的毛刺或驱动输入。证据在 `/tmp/ww-verdi-ordered-desktop.ZEBdcE/first-x.md`。 |
| 追踪 3 | 实际 VCS 复跑匿名 generate 的 FSDB/VCD、双实例、interface/modport、动态数组和合并 NBA。跨时钟样本的路径从 `sampled @ 3 ns` 经 `launch @ 2 ns` 回到 `data_i @ 1 ns`，并分别保留两侧时钟边。使用同一已加载 MCP 进程和固定根、tick、历史范围，连续三次得到 7 节点、6 边和 2 个初始事件顺序缺口，用时 148–188 ms。将节点预算设为 3 后，向续查请求发出取消，原快照仍为 3 个节点，重试同一游标扩展到 7 个节点，用时 142 ms。 | Nova FPnew 双标签 VCS 验证 75 ns 返回 tag 1、235 ns 返回 tag 0，源码落在原工程 `cvfpu_fpnew_top.sv` 与 `cvfpu_rr_arb_tree.sv`。该 VCD 仅记录 TB 外部信号，内部源在时间图中保留为 `unmapped`。证据见 `/tmp/ww-verdi-cross-clock.Q5uKY9`、`/tmp/ww-verdi-nova.qOrdYW`、`/tmp/ww-verdi-batch12.log`。 |
| 验证事件 1、3 | 时间轴导入结构化 attempt、UVM 文本及 VCS 带源码位置的日志。断言并发、vacuous 成功、无时间戳消息均有用例。实际 VCS UVM 1.2 用例 `vcs_uvm_transactions_tb.sv` 从 `request_sequence` 经 driver 发出 TL-UL。原始波形 A 握手为 5 ns，D 为 7 ns。同次导出的结构化记录按 source ID 3、地址 `0x40002000` 和时间匹配。MCP 及 Chromium 事务表验证记录链接和波形定位入口。 | 真实 VCS 夹具输出在 1 和 3 ns 开始、同在 5 ns 结束的两个失败 attempt。用 cover 监视器记录 1 ns 的空真及一条无时间戳的用户日志。VS Code 选择 short-check 后在源码第 26 行定位，添加 response 行并把 A 置于 5 ns，随后进入 RTL 追踪。纯 VCS 文本按可得记录解析，空真与关联信号来自显式结构化记录。证据见 `/tmp/ww-verdi-verification.cOTgMm/ready.json`。 |
| 验证事件 2 | 可排序事务表及 `wave_decoder_compare` 保留协议字段和按指定标识、同标识出现次序配对的规则。两次真实 VCS `vcs_tlul_compare_tb.sv` 运行有两笔 outstanding，source 7 在 source 3 之前响应。待测侧报告 source 7 的 `d_error` 差异及第 19 ns 的追加重试，保留原始 A/D tick。OpenTitan/CoralNPU 桥接样本同时解码出 AXI4、TL-UH、TL-UL。 | 真实 VS Code 事务对照显示 `d_error` 的变化及 source 7 的重试，点击重试把待测侧 A 置于 19 ns 并加入原始总线行。桥接样本的 AXI4/TL-UH 复合事务在 Channel events 下列出各接口握手。其关联依据是串行所有权、方向和地址，独立 TL-UL 记录保留 source ID。证据见 `/tmp/ww-verdi-transactions-desktop.KCK1v1`。 |
| 波形 4–5 | `wave_fsm` 和编辑器入口按显式状态表展示转移和序列。实数比较按飞秒采样网格、线性插值或保持值、单位和绝对容差计算。真实 ngspice RC 瞬态样本用 20 ps 网格比较已知 25 mV 偏差，20 mV 容差报差，30 mV 容差通过。另有 VCD 缺少末端线性采样点的回归。 | 状态图接受保存的枚举解码规则和显式状态表。实际桌面复位为 RESET，5 ns 显示非法编码 11，点击 RESET → IDLE 的图边把 A 置于首次转移的 1 ns。三段 IDLE → BUSY 匹配为 1–2、3–4、7–8 ns。证据在 `/tmp/ww-verdi-fsm-ui.Yrg75p/ready.json`。同机密集 FSDB/FST 试验读取连续 120 万时间点，真实 VCS 在线会话保留 0–16092 ns 的早、晚样本并导出槽末 VCD。真实 ngspice 瞬态经 VCD 转出后，VS Code 在同页显示数字化源输入和实数输出，于 2000 ps 读取 `1` 和 `0.6092188876 V`。数字输入由 0.5 V 阈值定义。见 `/tmp/ww-verdi-cross-clock.Q5uKY9/long-live.log` 和 `/tmp/ww-verdi-mixed-ui.Iszzli/ready.json`。 |
| 调试 4–6 | VCS UCLI 适配已验证真实线程、嵌套调用栈、局部变量和 UVM 对象字段。VCS 的 `save`/`restore` 和双进程可逆构建分别验证回到 3 ns 后再运行到 5 ns。普通 UCLI 报告反向执行不可用，可逆调试用 `-debug_access+reverse` 编译，配合 `-ucli2Proc` 和 VCS Elite 运行许可。 | Linux VCS T-2022.06-SP2 的实际 UVM 1.2 用例在 `run_phase` 与 sequence `body` 分别暂停。factory 确认使用 `override_payload`，原生读取基类可见的字段，solver 在 `randomize()` 的第 45 行显示 1 个约束和 1 个随机变量。当前版本不能从该基类引用读出子类专有字段。VCS 返回真实并发线程与 `outer → inner` 帧，两条同一行语句只返回一处行位置，单步后局部值从 10 变成 22，确认该模式按行推进。Verilator 在线适配器可验证两个 instance filter 和槽末语句断点，其 DAP 仅报告当前仿真上下文帧。证据见 `/tmp/ww-verdi-native-debug.zWxYnI/adapter-2.log` 和 `/tmp/ww-verdi-verilator-live-current.log`。 |
| 验证事件 4 | `wave_regression_triage` 读取基准、失败工程、种子、输入和记录，识别两条同类失败与一条独立失败。 | 真实 VCS 使用原始种子和 seed 42 分别运行改动后的 OpenTitan 仲裁器。两组共 258 个失败 attempt 同属 `RoundRobinPointerWins_A`，响应 DUT 夹具作为独立失败组。VS Code 从分组选择 seed 42 后打开原始日志的第 5 行，页面可继续打开候选、基准工程及已保存的波形对照。证据见 `/tmp/ww-verdi-verification.cOTgMm/ready.json`。 |

- Wave Workbench 集中回归通过 Node 171 项、Chromium 38 项、Linux 原生读者 13 项，分别跳过 105、8、1 项。类型检查、构建与 `git diff --check` 通过。日志为 `/tmp/ww-verdi-batch12.log`、`/tmp/ww-verdi-playwright-final2.log`、`/tmp/ww-verdi-native-final.log`。追踪验收使用 Vide `8d505201` 的当前 Release 构建。当前工作树的实际 VS Code 重开测试证据见 `/tmp/ww-compare-vcs.jT6m9s/desktop/ready-new.json`。
- OpenTitan 的基准和待测比较在实际 VS Code 中复验了时间尺和 A 游标双向同步。比较面板保留在波形旁，点击待测追踪生成 370000 ps tick 的报告，沿候选工程 `candidate/sources.f` 回到 `selected_hart`。证据见 `/tmp/ww-compare-vcs.jT6m9s/desktop/clicked-trace.md`。本轮使用当前 Vide 的 Release 构建，Debug 构建在该工程触发 Vide 的 60 秒查询时限。
- Verdi 同机同文件的 Tcl 试验补测了三次新进程，首屏操作为 861–895 ms，nWave 进程 VmHWM 为 472,144–476,176 KiB。计时点仍从应用启动后开始。
- 实际 VCS 延迟采样通过 Rust 实时读者复验，原时钟轨道保留，后台新增通道首个值在 tick 3，tick 4 更新。原有波形与离线导出未补写历史。覆盖新增通道的原生查询断言只返回 `3:0101`、`4:1010`。
- 真实 Trace 回归复用了 VCS 动态索引 NBA、modport 的立即与延后回调、多个驱动候选和合并 NBA 的原始波形及封存记录，26 项通过。未匹配的提交仍按证据缺口保留。数据路径和限额测量沿用 [RTL Trace 核查](RTL_TRACE_AUDIT.md)。
- OpenTitan/CoralNPU 程序桥接样本中的 AXI4、TL-UH 和 TL-UL 各解码出一笔地址为 `0x40002000` 的访问，AXI4 ID 为 0。对同一时间窗的事务复跑按 `id,address` 匹配，无差异。
- VCS 可逆会话通过 `vcs_checkpoint_tb.sv` 核对固定 seed 113。3 ns 创建检查点，回退后重复 5、6、7 ns 探查，两次随机值及延迟 NBA、后续观察输出逐项一致。UCLI 的时间目标点可能先于该时刻的槽末提交，验收将 5 ns 的待提交值与 6 ns 已提交值分别核对。

## 波形断点与下次运行

- [x] **时间断点**支持绝对时间和从启动或附加起算的延时。波形右键获取实际点击时间，命令面板入口使用 A 游标。时间以飞秒存入波形工程，调试适配器按本次仿真的时间精度换算。Verdi 的时间断点见本机 `Verdi_SVTB_Interactive_Debug.pdf` 第 44 页。
- [x] **信号断点**支持任意变化和 SystemVerilog 四态上升沿、下降沿。数字总线支持任意变化，选择总线位后可监测边沿。当前 VCS VPI 为启动时的 watch 提供有序变化回调，在命中槽末暂停。采样型读者以连续槽末值识别变化。Verdi 的信号断点见同一手册第 45 页。
- [x] **保存与复用**支持启用、禁用和移除。标准 VS Code `launch.json` 通过 `breakpointProject` 加载 `.waveproj` 中的条目。断点管理菜单支持与 Verdi `.bp` 互导绝对时间、一次性和周期延时、整信号变化、位边沿和源代码行断点。Verdi 的保存、加载与重启机制见同一手册第 47、93 页，详细验收及余项见批次 439–442。

使用 VCS T-2022.06-SP2 与当前 VPI 验证。单元夹具在原本无活动的 17 ns 和 25 ns 精确暂停。40 ns 的 `0 → 1 → 0` 于同一个槽内发生，槽末值保持 0，仍能命中上升沿。总线变更与最高位下降沿分别在 50 ns 和 60 ns 命中。禁用的 16 ns 断点保持关闭。Playwright 验证了从曲线上取得点击时刻及信号，且 A 游标保持位置，保存状态可恢复。

实际 VS Code 桌面分别从两份旧波形选点并保存工程，再使用标准 `launch.json` 启动新仿真。OpenTitan 按原有测试参数 `+rv32a_random_delay=3` 与 seed 1 停在 370000 ps，`atomic_req_ready_o=01`。Nova FPnew 双标签用例停在 75000 ps，当时槽末 `out_valid=0`，与旧波形一致。证据在 `/tmp/ww-wave-breakpoints.1wgJab/replay/desktop-ready.json`。集中回归通过 Node 164 项、浏览器 39 项，另有 113、8 项条件用例跳过。类型检查与构建通过。

## 其余手册功能核查

| 能力及本机手册 | 当前实现及差距 |
| --- | --- |
| nWave 大库与 nCompare 映射规则，`verdi.pdf` 第 782–783 页及附录 D | 双运行支持显式路径、固定时移、按拍对齐和首差异定位。已支持按实例相对路径配对、前缀或后缀映射、方向性四态位规则。类型变量捕获和索引表达式见批次 87。仍需核查多维数组映射及大库容量。独立 FSDB 读者对窗口标志和有序记录的兼容性、查看器超大 tick 精确定位仍有差距。 |
| Temporal Flow、Trace X 和 Clock Analyzer，`verdi.pdf` 第 733–734、749–753、775–781、1046 页 | Workbench 有按拍、按变化的证据图、首次 X、多信号 X 汇总、按 elaboration 展开时钟域和结构跨域候选。时钟域支持直连、反相、寄存器派生时钟、显式时钟源、简单门控、显式锁存器及直接单比特同步器结构。SDC 已支持绑定命名和派生时钟、标注时钟组及路径例外。双运行支持从选中差异沿有采样证据的扇入回溯。原生 Behavior Trace 逐路径对照、复杂 SDC、通用门控和同步器模板、X 悲观传播识别仍待补。 |
| 语句列、回退与约束调试，`Verdi_SVTB_Interactive_Debug.pdf` 第 42–43、97–111、130–153 页 | VCS UCLI 可查看线程、栈、局部变量，支持受构建和许可证约束的回退及求解统计。VS Code 同一调试会话已能按时刻、信号事件、源码行和检查点回退。指定对象创建点的回退见批次 329–332。 |
| SVA、UVM、事务关系，`verdi.pdf` 的 Assertion Tab 和第 1675–1677 页，`UVMDebugUserGuide.pdf` 第 55–76 页，`Verdi_Transaction_and_Protocol_Debug.pdf` 第 12–13、146–147 页 | 已能导入结构化 attempt、原生 FSDB 断言结果、VCS VPI 断言回调、UVM phase/objection/factory/sequence 及日志。原生 FSDB 支持读取事务流、属性和显式关系，可跨流导航并按属性关联 AXI/TileLink。原生 FSDB 当前接口未提供 property 子序列和局部变量，在线 factory 全量注册表及对象生命周期依赖 VCS UCLI 与仿真插桩。 |
| SmartLog、回归归类和 DUT 根因，`RDA_UserGuide.pdf` 第 18–23、44–52 页及第 70 页起 | 已可归组并打开失败记录和双运行工程。带比较工程的失败可以自动选择差异并回溯扇入证据和相关源码改动。可批量收集所选失败组的代表运行，并按配方保存和恢复 VCS 检查点。原版 RDA 逐组对照、elaboration 比较和 DUT/TB 归因的剩余范围见后续记录。 |

### 2026-11-24 复核

| 功能 | 实测结果 | 待核查或实现项 |
| --- | --- | --- |
| nCompare 和同 tick 变化 | 重跑真实 OpenTitan 两版，在 370 ns 检出仲裁信号 `10 → 01` 的双运行差异，差异区间持续到 375 ns。另用两个 VCD 复现一侧在 5 ns 有 `0 → 1 → 0`、另一侧保持 0。事件查询返回两个有序变化，波形比较返回 `complete: true` 且无差异。 | 波形对照需要明确显示比较的采样语义。有序变化对照应在双方提供事件顺序时核对毛刺。当前结果完整度仅适用于所用比较语义。 |
| Temporal Flow、X 与时钟域 | VCS 样本分别复现数据 X、Z 输入、控制 X 和两路竞争驱动。缺 dump 的输入保留证据缺口。跨时钟轨迹在 3 ns、2 ns 分别找到目的时钟和源时钟边，取消后原快照保留 3 个节点，从同一游标重试得到 7 个节点。 | 全设计时钟域识别、多个 X 症状合并和 X 悲观传播分类仍待补。 |
| SVA 与 UVM | 真实 VCS 导出保留一次空真、两次同时在 5 ns 结束的失败，以及一条无时间戳日志。UVM 1.2 的 sequence 事务与 TL-UL 请求、响应记录联动测试通过。 | 当前入口依赖日志和结构化导出。原生 attempt 数据及事务关系数据库仍待接入。 |
| 事务对照 | 真实 VCS TL-UL 乱序响应、错误位、末尾重试和插入同 ID 重试均已通过。比较器使用起止区间、字段、通道事件、跨流关系和稳定身份逐层配对，证据不足时保留 `ambiguousIdentity` 或单侧新增事务。 | 无唯一字段且缺少稳定关系的重复区段仍可能保持歧义。 |
| 回归归类 | 两份真实 OpenTitan 日志的同类断言失败按工作树内相对路径归入一组。源码移动、别名工作树、编译目录相对路径和 Git 改名均有回归覆盖，原始日志与源码位置仍可独立打开。 | 未提交且无法由 Git 识别的改名仍需显式配对，目录外源码继续保留独立记录。 |
| 回退 | 真实 VCS UCLI 从检查点重跑核对随机状态和待提交 NBA，测试通过。 | 当前为独立 UCLI 会话。VS Code DAP 会话内仍缺按波形事件回退。 |

类型检查、构建和聚焦 Node 回归通过。聚焦回归共通过 17 项，38 项按可用夹具跳过。另单独通过真实 VCS 检查点用例。原始证据见 `/tmp/ww-verdi-audit-24.4nxSJQ` 的 `real-recheck.json`、`bounded-repros.json`、`cancel-resume.json`、`focused-node.log` 和 `checkpoint.log`。毛刺、重试插入和跨工作树路径三项采用控制变量复现。Verdi 的产品能力边界参见 [Verdi 数据手册](https://www.synopsys.com/content/dam/synopsys/verification/datasheets/verdi-ds.pdf) 和 [Verdi RDA 手册](https://www.synopsys.com/content/dam/synopsys/verification/datasheets/synopsys-verdi-rda-datasheet.pdf)。

### 长期对齐批次 1

- [x] **同 tick 毛刺。** VCD 和 Verdi SDK 读者支持有序数字比较。用 VCS `+fsdb+delta` 生成原生 FSDB，Workbench 和 nCompare `-glitch T` 均在 5 ns 检出毛刺。Workbench 同时显示保持 0 的基准侧和待测侧的 `1 → 0`，稳定值模式复跑为相同。经 `vcd2fsdb -seq_num` 转换的控制样本只看到槽末值，需保留原始 VCD 或原生带顺序记录的 FSDB。独立 FSDB 读者的打开失败和有序读取缺口已在批次 460 修复。
- [x] **同 ID 插入重试。** 10 和 30 ns 的请求可各自配对，中间 20 ns 的请求单独列出。证据不足且数量不同的区段显式显示配对歧义。真实 VCS TL-UL 测试仍能分辨乱序响应、同起点请求的 `d_error` 变化和新增重试。
- [x] **跨工作树归组。** 以工作树内的相对路径归组，支持为归档运行声明 `sourceRoot`。不同子目录中的同名文件分别归组，每次运行的原始日志与源码位置可独立打开。OpenTitan 原有两个运行的 258 次同类失败仍归入一组。
- [x] **配对和四态规则。** 比较工程和新建命令支持实例路径映射。回归覆盖后缀改名、对子实例的递归匹配、冲突报告和方向性四态规则。当前规则支持固定前缀和后缀。
- [x] **多信号 X 汇总。** `wave_trace_x_summary` 按实例、信号、tick、值和可用序号归并上游候选。 VS Code 命令 **Trace Shared X Sources** 接受波形中选定的信号，结合当前 VIDE 的仿真工程接口列出候选与证据缺口。真实 VCS 用例中 `one` 和 `two` 在 4 ns 共用数据来源 `d0`，控制 X 独立列出，未转储信号及其证据缺口保留。复核见 `/tmp/ww-verdi-audit-24.4nxSJQ/x-summary.jsonl` 与 `desktop-x/x-picker.png`。桌面截图覆盖结果选择器，选中候选后继续追踪待专项验收。
- [ ] **继续验收与补齐。** 按上表推进全设计时钟域、X 根因聚合、在线反向调试、原生验证数据库、事务关系和回归根因定位。nCompare 名称变量与索引表达式、独立 FSDB 有序读盘、大波形精确定位继续跟踪。

集中验证记录在 `/tmp/ww-verdi-audit-24.4nxSJQ`。OpenTitan 的 nCompare 报告 `oracle-titan/arbiter.nce` 与 Workbench 同样在 370 ns 报告 `10 → 01`，持续 5 ns。原生 VCS 毛刺对照见 `oracle-vcs/glitch.nce`、`oracle-vcs/workbench.jsonl` 和 `wave-compare-vendor.log`。Node 综合回归通过 161 项，按夹具跳过 120 项。已启用真实 VCS 检查点、TL-UL、UVM、X 汇总和 Verilator 生成块用例。独立 Rust 测试通过 13 项，浏览器回归通过 38 项、跳过 9 项。

### 长期对齐批次 2

- [x] **设计级时钟域与跨域候选。** `wave_clock_domains` 与 **Inspect Clock Domains** 遍历 VCS KDB 或 Verilator JSON 实例树，按源和边沿合并直通时钟，保留反相边沿与寄存器派生源。可沿组合逻辑和跨层端口找出结构跨域候选。VIDE 单独返回时序触发解析状态，数据表达式的证据缺口仍在原分析项中保留。
- [x] **原生工具对照。** 同一分层 RTL 经 VCS 和 Verilator 5.054 实际运行。使用相同的显式时钟源，Workbench 与 Verdi nAnalyzer T-2022.06-SP2 都得到四组及相同的寄存器数量。两次 Workbench 回归覆盖反相、分频、复位排除、同源直连和三条跨域候选。结果在 `/tmp/ww-verdi-clock-domains.2E5NCg` 的 `vcs/clock-summary.txt`、`vcs-final.jsonl` 和 `verilator/with-groups.jsonl`。
- [x] **实际设计复核。** OpenTitan 原子适配器子树读取 9 个模块，提取 1 个源组及 16 条寄存器信号，报告 4 项证据缺口。Nova FPnew 双标签设计读取 58 个模块，提取 10 个源组，报告 229 条结构候选和 49 项证据缺口。证据为 `opentitan-v2.jsonl` 和 `nova-v2.jsonl`。Node 集中回归通过 163 项，按夹具跳过 120 项。
- [x] **桌面入口。** 在隔离的 VS Code 桌面打开 VCS 波形工程，确认时钟源与边沿分组可见，选择组中的跨域项后跳到 RTL 第 9 行的采样赋值。证据为 `desktop-clock-picker.png` 和 `desktop-ready.txt`。
- [ ] **Clock Analyzer 剩余验收。** SDC 和通用门控、同步器模板需要补齐，工程级分析需要继续核对源码绑定和证据缺口。后续证据见批次 3。

### 长期对齐批次 3

- [x] **门控与锁存器。** VIDE 给显式 `always_latch` 的赋值附加进程类型。Workbench 根据赋值共同受控的单比特条件识别透明电平，按 nAnalyzer 的口径归入组计数。与门、或门的单比特门控保留实际输出时钟及父时钟，可以区分直接门控和锁存器保持使能。两个输入都有时钟证据时报告多个候选。
- [x] **两级同步器候选。** 支持按 2–8 级查找同一目的时钟上的直接采样链。实际测试中的 `sync_first → sync_q` 符合规则，`tap_first` 的旁路扇出仍列为跨域候选。选择三级要求时两级链仍列为普通候选。
- [x] **原生工具对照。** 相同 RTL 经 VCS 和 Verilator 5.054 实际运行。Verdi nAnalyzer T-2022.06-SP2 与 Workbench 都得到六个时钟组及相同存储信号数，包括三个锁存器。Verdi 的 Crossing Paths 界面显示参考寄存器到目的时钟的两个寄存器对。Verdi Tcl 文本转储早期尝试返回空文件，逐条报告与同步器模板的完整对照继续跟踪。
- [x] **复跑。** Node 回归通过 165 项，夹具跳过 120 项。OpenTitan 原子适配器子树报告 1 个时钟组和 4 项缺口，Nova FPnew 双标签样本报告 10 个组、229 条结构候选和 49 项缺口。
- [ ] **剩余范围。** 传统组合进程中的单比特使能锁存器见批次 1133。复合条件、按位写入、库门控单元、多级时钟选择、SDC 约束和通用同步器模板继续按各自的后续批次核查。

本批证据位于 `/tmp/ww-verdi-clock-gating.dmVFUZ`。Verdi 计数见 `vcs/clock-summary.txt`，跨域界面见 `vcs/crossing-screen.png`，两种仿真器的 Workbench 结果见 `vcs/full.jsonl` 和 `verilator/full.jsonl`，实际工程与回归结果见 `opentitan.jsonl`、`nova.jsonl` 和 `node.log`。

隔离的 VS Code 桌面使用更新后的 VIDE 展示了三条锁存器信号与派生时钟。打开时钟组的跨域条目后跳到夹具 RTL 第 29 行。证据见 `desktop-clock-picker.png` 和 `desktop-ready.txt`。

### 长期对齐批次 4

- [x] **SDC 时钟与路径约束。** 桌面和 MCP 支持绑定 `create_clock`、`create_generated_clock`、`set_clock_groups` 和 `set_false_path`。报告保留时钟名、周期、波形、派生关系和命中规则。异步组和 false path 显示在对应结构候选上。未绑定对象和脚本失败保留为导入缺口。
- [x] **VCS、Verilator 与 Verdi 计数对照。** VCS 与 Verilator 的同一分层实例都识别出二分频派生关系。仅目标跨域路径标记了异步和 false path。同一份 DUT 相对端口 SDC 由 Verdi nAnalyzer 和 Workbench 读取，四组时钟及各组存储信号数一致。Verdi 的异步组、false path 与结构路径逐条对照仍待核验。
- [x] **桌面和实际工程。** 隔离的 VS Code 桌面验证命名时钟和异步、false path 标记。用各仓库的实际 OpenTitan SDC 测试相对路径绑定，OpenTitan 原子适配器与 Nova FPnew 均绑定到各自的 `clk_i`，读出周期数值 8。两份脚本继续执行时都报告综合环境提供的 `DRIVING_CELL` 变量缺失。
- [ ] **继续核对。** 通配设计对象、边沿限定路径例外、多级时序约束及常见外部综合脚本仍待补。对比结果保留尚未覆盖的时序及同步器规则。

本批通过 168 项 Node 回归，因夹具跳过 120 项。证据位于 `/tmp/ww-verdi-clock-sdc.N7bKwt`。Verdi 对照见 `vcs/ports-summary.txt`，Workbench 对照见 `vcs/ports-workbench.jsonl`。两种仿真器的 SDC 路径标记见各自的 `workbench.jsonl`，桌面见 `desktop-domains-picker.png`、`desktop-paths-picker.png`，实际工程见 `opentitan.jsonl` 和 `nova.jsonl`。

### 长期对齐批次 5

- [x] **双运行的上游分叉。** 比较页和 `wave_trace_divergence` 从选中的差异分别追踪两次运行的采样扇入。MCP 可限定回溯窗口、深度和信号数。结果按时间排序，保留两侧值、各自的波形 tick、采样路径和覆盖缺口。桌面选中候选后，把上游信号加入两侧波形并移动 A 游标。
- [x] **真实仿真器和 Verdi 对照。** 同一两级流水线经 VCS T-2022.06-SP2 和 Verilator 5.054 运行。6 ns 的 `q` 分叉经 2 ns 的 `stage` 追到 1 ns 的 `data_i`。限制下界为 3 ns 时，结果从窗口内的 `stage` 分叉开始。按时钟边沿比较时，从第 1 拍的 `q` 追到第 0 拍的 `stage`。Verdi T-2022.06-SP2 的 Behavior Trace 从 `q@6ns` 的 `stage` 输入起追，nWave 列出 `stage` 和 `data_i` 两条差异。nCompare 分别确认三个信号的起始时刻为 6、2、1 ns。
- [x] **桌面及真实工程。** 隔离的 VS Code 桌面点击比较页按钮并选中 `dut.data_i`，两侧游标均落在 1000 ps。OpenTitan 原子适配器从 370 ns 的 `atomic_req_ready_o` 差异追到同刻的 `selected_hart[0:0]`。Nova FPnew 两版只调整 ADD 的一个操作数，两次均完成双标签测试。从 65 ns 的 `result_o` 差异追到同刻的 `arbiter_output`，有序记录定位到该总线的第 3 次同刻变化。两个真实工程均报告部分时序覆盖。
- [ ] **继续对照。** 检查两次构建的扇入结构不同时的路径见证、缺 dump 时的替代候选及 Verdi 的 25%、50%、100% clock-delay 采样选项，并扩展协议路径的逐段核验。当前结果取决于双方转储与追踪器能绑定的采样和值。报告保留启发式路径和可能的上游分叉。

类型检查和构建通过。Node 回归通过 171 项，因夹具跳过 119 项。证据位于 `/tmp/ww-verdi-divergence.gZWICv`。Verdi 见 `vcs/behavior-stage.png` 和 `vcs/{q,stage,data_i}.nce`，桌面见 `desktop-ready.json`，实际工程见 `opentitan-final.jsonl` 和 `nova/full-final.jsonl`，Node 回归见 `node-final.log`。

### 长期对齐批次 6

- [x] **同一 VS Code 调试会话反向执行。** 标准 `launch.json` 中的 `vcs-ucli` 后端检测 VCS 反向许可，启用反向单步和反向继续。在同一会话内按绝对时刻、前一次信号变化或边沿、源码行及检查点回退。波形查看器使用 VCS 报告的命中时间更新 A 游标。Linux 实测持续运行可由 DAP 暂停，随后仍可再次反向执行。
- [x] **检查点与 Verdi 对照。** 在 3 ns 建检查点，从 7 ns 回到 5 ns 的 `scheduled` 信号事件并读出 `1010`。Verdi T-2022.06-SP2 连接同一带 KDB 的设计，在交互控制台重现 5 ns 信号回退及 3 ns 检查点恢复。VCS DAP 回归分别核对 5 ns 绝对时刻仍待执行的 NBA 和同一时刻信号事件的值。恢复后重复读出的两次随机值及 NBA 一致。退至第 11 行命中 4 ns，再反向单步至第 10 行的 2 ns。
- [x] **桌面及工程实测。** 隔离的 VS Code 桌面从标准 `launch.json` 启动，选择归档波形的 `scheduled` 变化，仿真和游标均回到 5 ns。OpenTitan 仲裁器在 370 ns 命中 `atomic_req_ready_o=01`，恢复 360 ns 后重跑一致。Nova FPnew 在 65 ns 命中 `out_valid_o=1`，恢复 60 ns 后重跑一致。
- [ ] **剩余的反向能力。** 核对对象创建、消息、函数和任务调用的反向定位、同一行多列及同 tick 多次变化的事件选择。VCS 原生后端当前使用仿真器原生暂停位置和变量，实时样本和执行记录仍由 VPI 后端提供。Verilator 的模型保存与驱动输入回放、VCS 进程外 I/O 和跨会话状态恢复仍需独立验收。

类型检查和构建通过。Node 回归通过 172 项，因夹具跳过 119 项。证据位于 `/tmp/ww-verdi-dap-reverse.Eh64cw`，包括 `desktop-ready.json`、`pause-final.log`、`opentitan/result.jsonl`、`nova/result.jsonl`、`verdi/verdiLog/novas_sim_node01_1710540.log` 和 `node-final.log`。

### 长期对齐批次 7

- [x] **原生断言结果。** Verification Timeline、`wave_events` 和回归归类可直接读取 Verdi SDK 支持的断言 FSDB。保留每个 attempt 区间、原始状态和数据时标，能区分失败、空真与 cover no-match。VCS VPI 记录器也可原样输出断言结束回调及可用的源码位置。缺少回调、文件未收尾、查询截断及时间无法精确对齐时，结果保留覆盖提示。
- [x] **本机 Verdi 和 VCS 对照。** 小型夹具的原生 VCS FSDB、VPI 回调以及 Verdi `assertEval` 生成的 FSDB 都报告两次在 5 ns 结束的失败，开始时刻分别为 1 ns 和 3 ns。启用空真与 no-match 的 Verdi 结果共 12 条，包含 7 条空真、2 条 cover no-match。VS Code 桌面打开该 FSDB 后选择 3–5 ns 的失败项，匹配波形的 A 游标跳到 5 ns。
- [x] **真实 OpenTitan。** 带修改的仲裁器在同一次 VCS 运行产生了原生断言 FSDB、VPI 记录和文本报告。三个入口均检出 129 次 `RoundRobinPointerWins_A` 失败。FSDB 首次失败时刻为 375 ns。
- [ ] **继续对照。** 当前 FSDB 完整度按读出的结果与文件收尾状态计算，覆盖取决于转储设置。VCS T-2022.06-SP2 在本机拒绝 VPI 的空真及禁用求值专用回调。原生 FSDB 结果的源码回查、子序列步骤和局部变量，以及 UVM 原生事务与关系仍需实施和验收。

类型检查与 TypeScript、Verdi SDK 构建通过。Node 回归通过 173 项，因夹具跳过 119 项。证据位于 `/tmp/ww-verdi-sva.34a5tN`，包括 `desktop-ready.json`、`native.fsdb.query.log`、`evaluate_result.fsdb.query.log`、`verdi/statistics.txt`、`opentitan-fsdb/mcp.jsonl` 和 `node-final.log`。

### 长期对齐批次 8

- [x] **原生 FSDB 事务与跨流关系。** Verification Timeline 和 `wave_events` 读取事务、消息、动作和组的原生 ID、时间、流名、属性及关系。UI 支持从关系两端查看属性和跳波形。保留宽位向量原值和未加载的关系端点。读不到的属性、查询截断和无法对齐的时间会反映在覆盖报告中。
- [x] **真实 VCS UVM 与 TL-UL。** 在同次仿真记录 sequence、请求和响应。FSDB 中的 `source_id=3`、`address=0x40002000` 映射到 OpenTitan TL-UL 解码字段，匹配 5 ns A 握手和 7 ns D 握手。VS Code 桌面由请求经过后继打开响应，再定位到 7 ns。开启 VCS 的 Verdi UVM 自动记录后，另外读出 sequence 和 item 两条记录，保留父子关系及对象标识。限读两笔事务时保留已读请求的后继边，并报告响应端点未加载。
- [x] **Verdi 关系方向。** 本机 Verdi 的 Relation Navigator 可打开同一 FSDB 的请求记录。对照发现本机 VCS 的 `succ_pred` 写入参数次序与 NPI 读出的 master/slave 角色相反。Workbench 的导航标签按数据库保存的关系角色显示，验收夹具显式记录请求为前驱。
- [ ] **剩余范围。** UVM 在线 phase 全域枚举、历史 objection 的实例归属、非标准 phase 断点、未插桩会话的实时 factory 注册类型，以及自动对象生命周期。UVM 历史、停点状态、factory 录制报告和对象创建回退见批次 321–330，事务调用栈及窗口读取见批次 318–320。原生 FSDB 读取使用配置的 Verdi SDK 后端。

类型检查、TypeScript 和 Verdi SDK 构建通过。Node 回归通过 174 项，因夹具跳过 119 项。证据位于 `/tmp/ww-verdi-native-trans.AY39X2`，包括 `desktop-ready.json`、`requests.png`、`responses.png`、`verdi-final.log`、`uvm-auto/native-final.log` 和 `node-final.log`。

### 长期对齐批次 9

- [x] **事务目录、流选择和波形窗口。** Verdi SDK 目录查询只读取流名。事务查询按完整流名限制 SDK 载入范围，并在结果上限前检查时间交集。MCP 和 VS Code 桌面入口均支持半开窗口、跨窗长事务、零时长事件和未结束事务。原始区间保留，时间换算支持不同的波形与 FSDB 精度。
- [x] **VCS T-2022.06-SP2 边界用例。** 对两流共 5,008 条记录查询 `tb.bus` 的 3–6 ns。实际检查 6 条，返回 4 条。包括从 0 ns 起的长事务、3 ns 的零时长事务及未结束事务，排除 6 ns 的零时长事务。跨流关系保留一条未加载的端点。桌面选择该流中的零时长事务后，波形游标跳到 3 ns。
- [x] **索引和大库性能。** 本机 SDK 的按时刻 seek 会跳过仍与窗口相交的早期长事务。批次 319 建立 80 万条录制的基线，批次 320 用分块覆盖范围和原生 ID 加速重复的窗口查询，保留这些早期长事务、同 tick 记录和未结束事务。

类型检查、TypeScript 和 Verdi SDK 构建通过。Node 回归通过 175 项，因夹具跳过 119 项。证据位于 `/tmp/ww-verdi-transaction-window.gxhLdj`，包括 `seek.log`、`catalog.log`、`window-query.log`、`desktop-ready.json` 和 `node-final.log`。

### 长期对齐批次 10

- [x] **回归失败关联双运行追踪。** VS Code Regression Triage 和 MCP 都能从失败记录自动选择候选运行中不晚于失败时刻的差异。优先选择记录列出的候选信号，随后沿两侧采样到的扇入回溯。报告保留失败时间、配对路径、对齐方式、波形覆盖及候选差异。普通记录要求清单提供精度，原生记录沿用其精度。按拍对齐使用候选侧的边沿时间。无差异、无失败时间、配置的比较工程与清单不符等情况各有状态。
- [x] **真实工程验收。** OpenTitan VCS 仲裁器回归第 6 条记录的 `RoundRobinPointerWins_A` 在 375 ns 失败。桌面与 MCP 都找到 370 ns 的 `atomic_req_ready_o` 差异（基准 `10`，候选 `01`），并回溯到同一时刻的 `selected_hart[0:0]`。上游证据标为可能路径，追踪覆盖标为部分。VCS 与 Verilator 流水线夹具均验证了失败前无差异、同刻差异、按拍回溯、无时间记录和错误工程配对。
- [ ] **RDA DUT/TB 归因。** 本机 RDA 手册第 70–72 页描述了失败分析、波形传播与设计变更定位的联合工作流。当前已接起失败和波形传播证据。还需实现与 RTL 变更交叉定位、跨失败聚合和自动收集重跑，并与原生 DUTRCA 对照。

类型检查、构建和 Node 回归通过。177 项通过，119 项因当前夹具配置跳过。证据位于 `/tmp/ww-verdi-regression-diag.yddu0w`，包括 `desktop-ready.json`、`desktop.png`、`opentitan-response.jsonl` 和 `node-verified.log`。

### 长期对齐批次 11

- [x] **双运行波形证据与 RTL 变更联动。** 在 Regression Triage 的失败报告中，沿两侧的时序图查找驱动和控制条件，把相关源码位置与配对源码的 Git 差异相交。未采样操作数可保留其直接静态驱动，记录覆盖边界和证据来源。支持离线归档的独立源码根目录。缺失文件、共用源码和超出范围的文件按覆盖记录保留。
- [x] **OpenTitan VCS 仲裁器。** `RoundRobinPointerWins_A` 在 375 ns 失败。波形证据回溯到 370 ns 的 `selected_hart[0:0]`，静态依赖进一步指向未采样的 `idx`。报告匹配两份 RTL 第 408 行的扫描偏移变化，按可能路径保留该行证据。VS Code 桌面从同一失败记录打开双侧差异并定位到第 408 行。
- [ ] **原生 DUTRCA 对照。** 已准备同一真实 OpenTitan 运行的双 FSDB、KDB 和失败日志。Verdi T-2022.06-SP2 的 `autorca` 在校验配置时需要 `VERDI-APEX-RT`，本机未能签出许可证。仍待核对其原生归因结果和变化排名。Workbench 尚需跨失败聚合、DUT/TB 归因及 elaboration 级变更比较。

类型检查和构建通过。Node 回归 178 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-source-changes.kQzMvV`，包括 `opentitan-response.jsonl`、`desktop-ready.json`、`desktop-diff.png`、`node-verified.log` 和 `oracle.log`。

### 长期对齐批次 12

- [x] **跨运行汇总同源改动。** 桌面 Regression Triage 和 MCP 可追踪失败组内每个运行最早的定时记录，并汇总命中的 RTL 改动。配对身份包含基准相对文件、源行与补丁内容。报告保留运行、种子、失败记录、各自的基准工程和覆盖缺口。配置 `dutScope` 后记录匹配改动的赋值实例位置。
- [x] **OpenTitan 双种子 VCS 验收。** 258 条 `RoundRobinPointerWins_A` 失败记录归为同一组。种子 1 和 42 分别在 375 ns 和 275 ns 首次失败，各自与同种子通过版比较，两次都将相同的 DUT 改动定位到 `rv32a_atomic_adapter.sv` 第 408 行。MCP 同时验证了限制运行数时保留未追踪清单。桌面入口完成同一组交叉验证。
- [ ] **回归工作流余项。** 仍需回归产物自动收集及重跑、失败前可恢复检查点、DUT 端口边界上的输入与内部传播分析，以及 Verdi 原生 DUTRCA 结果对照。

类型检查和构建通过。Node 回归 179 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-group-rca.seNiCK`，包括双侧种子 42 的 VCS 波形与日志、`desktop-ready.json` 和 `node-verified.log`。

### 长期对齐批次 13

- [x] **回归重跑和产物收集。** 同一清单中的候选运行可配置构建及仿真命令、种子参数和产物路径。VS Code 和 MCP 入口为每次尝试创建独立目录，记录参数、退出状态和日志，并发布可直接重开的波形工程、比较工程和回归清单。聚焦测试覆盖并行重试、失败构建、取消和带非零退出码的有效失败产物。
- [x] **真实仿真器重放。** OpenTitan VCS 种子 42 重跑后，生成的回归清单重新归出 129 条目标断言失败，首条仍在 275 ns，比较工程定位到 270 ns 的第一处差异。Verilator 流水线固定种子重跑后，生成的工程重新定位到 6 ns 的差异。
- [ ] **调试准备余项。** 当前支持清单中明确配置的运行和重建命令。失败前可恢复检查点、自动按失败分组挑选并重跑、与外部回归管理器的自动接入仍待对齐。

类型检查、构建和 VS Code 桌面重跑验收通过。Node 回归 180 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-rerun.FjGhfs`，包括 `desktop-ready.json`、`verilator-response.jsonl`、`replay-response.jsonl` 和 `node-verified.log`。

### 长期对齐批次 14

- [x] **失败前 VCS 持久检查点。** 根据指定失败记录的物理时间和提前量发起重跑，在到达指定时刻后保存状态，继续收集完整波形。结果记录保存时刻、触发记录和恢复配置。使用独立 VCS UCLI 进程恢复，原回归波形与重新继续仿真的输出位于各自目录。
- [x] **真实 VCS 恢复。** OpenTitan 种子 42 保存于 270 ns。独立启动后在 270 ns 暂停，继续到 280 ns 时重现 275 ns 的断言失败，原 VCD 的字节内容在恢复后相同。独立 VCS 夹具也对比了恢复前后的随机状态和延迟 NBA。
- [ ] **能力边界。** 持久状态支持范围依赖 VCS 版本、构建及外部资源。当前恢复配置使用正向调试。Verilator 持久状态、外部 DPI 与异步输入的可重放性、原生跨平台恢复及从持久状态恢复反向历史仍待核对。

类型检查、构建、独立进程恢复及 VS Code 桌面调试验收通过。Node 回归 181 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-rerun-checkpoint.z6dizp`，包括 `desktop-ready.json`、`independent-replay.log`、`opentitan-response.jsonl` 和 `node-verified.log`。

### 长期对齐批次 15

- [x] **失败组选代表用例重跑。** VS Code 支持选定组，MCP 支持选定组或全部组。共享运行只执行一次。批次结果记录原始分组、代表用例和记录、复现次数及证据缺口，并生成可直接载入的合并清单。启用批次检查点时使用所选组最早的可定位失败。
- [x] **OpenTitan VCS 验收。** 全批次包含断言失败组和致命日志组。一次种子 1 重跑复现 129 次目标断言及一次致命日志，并生成失败前的 370 ns 检查点。桌面单组选代表运行验证同一断言组的 129 条失败。
- [ ] **外部回归管理器接入。** RDA 手册第 44 页的组代表重跑流程已有清单入口。仍待核对外部回归平台自动生成配方和批次导入，以及按约束错误、空对象访问等类型自动打开特定调试视图。

类型检查、构建及 VS Code 桌面单组重跑验收通过。Node 回归 182 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-rerun-groups.gTEQCV`，包括 `desktop-ready.json`、`batch-response.jsonl` 和 `node-verified.log`。

### 长期对齐批次 16

- [x] **DUT 边界波形证据。** 失败追踪和双运行差异追踪可按已配置的 DUT 实例读取 VCS KDB 或 Verilator 的端口方向。报告比较同名同方向端口，标注输入、输出和双向端口的差异，并核对输入差异是否位于已观测扇入。端口或采样缺失会限制输入覆盖的判断。
- [x] **VCS、Verilator、OpenTitan 和 Nova 对照。** 两种仿真器的流水线夹具均从 6 ns 的 `q` 回溯到 1 ns 的 `data_i`。Nova 的 DUT 在 60 ns 出现 `operands_i` 差异，65 ns 出现 `result_o` 差异，当前扇入未关联该输入。OpenTitan 的内部 `selected_hart` 与输出 `atomic_req_ready_o` 在 370 ns 分叉，由于 VCD 缺少 `atomic_req_i`，报告保留输入覆盖不足。
- [ ] **原生和端口映射余项。** 两侧 DUT 实例改名、端口重命名及拆分总线的边界配对仍待扩展。原生 DUTRCA 端口分析仍待可用许可证对照。

类型检查、构建及 VS Code 桌面验收通过。Node 回归 182 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-dut-boundary.f9qoWW`，包括 `responses.jsonl`、`desktop-ready.json` 和 `node-verified.log`。

### 长期对齐批次 17

- [x] **跨版本 DUT 端口配对。** 支持配置两侧实例路径。边界报告复用比较工程中的显式端口及 packed 切片配对，并对剩余同名端口采用相对路径。检查拆分配对覆盖、方向不符及重叠映射。追踪可将已采样的向量范围投影到显式配对切片。
- [x] **VCS 和 Verilator 跨版本验证。** 基准侧 `old_dut.data_i[3:0]` 在候选侧拆为 `new_dut.upper_i` 和 `new_dut.lower_i`。两种仿真器都从改名的 6 ns 输出差异回溯到 1 ns 的低位输入差异。省略高位配对时，低位追踪仍可用，输入覆盖判为不完整。
- [ ] **映射余项。** 跨维度和任意位重排仍待实现和验收。原生 DUTRCA 对照仍依赖可用许可证。

类型检查、构建及 VS Code 桌面验收通过。Node 回归 184 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-boundary-map.LvEbUE`，包括两侧 VCS 与 Verilator 波形、`desktop-ready.json` 和 `node-final.log`。

### 长期对齐批次 18

- [x] **显式 packed 位重排。** 比较工程支持端点位列表，可同时在两侧选择和重排 HDL 位。波形值、边界覆盖和时序扇入按映射位置核对。重复及越界位号保留为具体比较缺口。
- [x] **VCS、Verilator 和桌面验证。** 跨版本拆分输入用例中，低位总线按 `{0,1}` 的顺序观察为 `00 → 10`，两种仿真器都能将其关联到 6 ns 的输出差异。省略高位映射后报告仍保留低位证据，并标明输入覆盖不足。验证了以位列表作起点时的逐位追踪。
- [ ] **映射余项。** 多维 HDL 坐标展开、跨记录维度映射、位列表起点的同 tick 事件序号和原生 DUTRCA 对照仍待完成。当前双运行追踪每侧最多展开 32 位。

类型检查、构建及 VS Code 桌面验收通过。Node 回归 186 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-boundary-map.LvEbUE`，包括 `desktop-permutation.json`、`permutation-responses.jsonl`、`verilator/permutation-responses.jsonl` 和 `node-permutation.log`。

### 长期对齐批次 19

- [x] **位列表的同 tick 追踪锚点。** 从原始有序历史将向量差异的序号映射到每个选定位自身的变化序号。保留在本时槽内未变化的位以及先前已经变化的位，并以各自的序号建立追踪。映射到上游位列表时使用采样信号自己的序号校对证据。
- [x] **原生 VCS FSDB 和 Verdi nCompare 对照。** VCS `+fsdb+delta` 记录了 5 ns 的基准序列 `01 → 00` 和候选序列 `01 → 11 → 00`。向量层第 2 次变化对应候选 `q[0]` 第 1 次变化及基准 `q[0]` 保持。nCompare `-glitch T` 在同一时刻报告 `00` 对 `11`。
- [ ] **后续余项。** 多维 HDL 坐标展开和跨记录维度映射仍待实现。逐位展开保持每侧 32 位上限。

类型检查、构建及 VS Code 桌面验收通过。Node 回归 187 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-projected-order.gp7tJG`，包括 `desktop-ready.json`、`responses.jsonl`、`delta.nce` 和 `node-verified.log`。

### 长期对齐批次 20

- [x] **多维 packed 坐标与跨记录配对。** 比较工程接受显式 HDL 维度和坐标列表，可对接另一组多维坐标或一维位列表。按对应位置展开为单比特比较，解析原生 FSDB 的拆分记录和 VCD 的展平向量。已转储的 unpacked 数组元素也可作为端点。显示保留坐标，跳转与追踪使用实际记录的信号和位号。
- [x] **VCS、Verilator 和 Verdi 对照。** VCS 原生 FSDB 与 Verilator VCD 的二维 packed 坐标和 unpacked 元素用例验证了 6 个单比特配对。唯一差异是 5 ns 时 `packed_bus[0][3]` 对 `flat_bus[0]` 的 `1 对 0`。Verdi nCompare 在对应的原生 FSDB 两侧得到相同位置和时刻。校验还覆盖越界坐标、声明与原生记录方向不一致和缺失记录。
- [ ] **多维余项。** 当前维度由比较工程明确给出。仍需从可用 elaboration 自动推导维度、做多维端口的完整覆盖归因，以及核查附录 D 的变量捕获和索引表达式。

类型检查、构建及 VS Code 桌面验收通过。Node 回归 188 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-multi-dim.jHTgO6`，包括 `cross.waveproj`、`desktop-ready.json`、`coordinates.nce` 和 `node-verified.log`。

### 长期对齐批次 21

- [x] **自动读取多维 packed 声明。** 使用 `bus@{(1,0),(0,3)}` 时，比较从绑定的 VCS KDB 或 Verilator JSON 读取 packed 声明。对已选定的 unpacked 数组元素也可读取剩余的 packed 维度。若设计记录不可用，报告分别标出受影响端点。
- [x] **真实设计库验收。** 同一组 VCS 原生 FSDB 与 Verilator VCD 对照，在省略维度的情况下解析出 `[1:0][0:3]`。6 组配对以及 5 ns 的唯一差异与批次 20 的显式配置一致。VS Code 桌面和 MCP 均验证了推导结果。
- [ ] **多维余项。** 多维端口的覆盖归因见批次 22。Verilator 设计树缺少类型元数据时的可用范围、nCompare 附录 D 的变量捕获和索引表达式仍待核查。

类型检查、Verdi SDK 后端构建和 VS Code 桌面验收通过。Node 回归 188 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-multi-dim.jHTgO6`，包括 `auto.waveproj`、`auto-responses.jsonl`、`auto-desktop-ready.json` 和 `node-auto.log`。

### 长期对齐批次 22

- [x] **多维 DUT 端口覆盖。** 按声明坐标统计不同转储记录上的覆盖位，报告每侧已覆盖位数、总位数、缺失偏移区间与重叠映射。完整配对为 8/8，遗漏 `(0,3)` 为 7/8，重复配对仍为 8/8 并标记重叠。不可用记录和互相冲突的维度声明会使输入覆盖判为不完整。
- [x] **真实波形和 Verdi 对照。** VCS FSDB 对 FSDB、VCS FSDB 对 Verilator VCD 均报告 `data_i[1][0]` 在 1 ns 不同，`q` 在 6 ns 不同。Verdi T-2022.06-SP2 nCompare 的同一对 FSDB 得到相同的两处差异。
- [x] **多维时序扇入。** 常量坐标的跨格式扇入已接通，见批次 23。原生 DUTRCA 对照继续受许可证限制。

类型检查、构建和 VS Code 桌面回归分诊通过。桌面验收在用户配置中指定了包含多维 KDB 查询的 SDK 后端。Node 回归 189 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-coordinate-boundary.Q07AUC`，包括 `responses.jsonl`、`trace-context.jsonl`、`desktop.json`、`node.log` 和 Verdi `ports.nce`。

### 长期对齐批次 23

- [x] **多维常量坐标时序扇入。** Vide 按 HDL 声明顺序解析常量坐标和坐标前缀。Workbench 可从拆分的 VCS FSDB 记录或展平的 Verilator VCD 读取对应的位。多个片段同 tick 变化时保留片段内事件顺序，整向量的中间顺序保持未知。
- [x] **实际扇入路径。** 两种格式的对照都把 `q` 在 6 ns 的差异追到 `stage` 在 2 ns 的差异，并关联到 `data_i[1][0]` 在 1 ns 的输入差异。DUT 边界归类为 `tracedInputDifference`。Verdi nCompare 的基准证据仍为上一批相同两条 FSDB 上的信号差异。
- [ ] **多维追踪余项。** 拆分记录的坐标起点见批次 24，部分转储见批次 25，参数化声明的常量坐标见批次 26，稳定采样下标的读写见批次 27、28，部分转储的动态读取见批次 29。匹配 VCS 执行记录的同 tick 读取和非阻塞写入见批次 30、31。同 tick 单比特和整行写入的在线断点与离线回放见批次 31–33。VCS 和 Verilator 在线坐标查询见批次 34、36，真实工程验收仍待覆盖。当前离线扇入绑定最多处理 4096 位，每端口支持展平记录或按最内层维度拆开的记录。

类型检查、Workbench 和 Vide 构建、Vide 常量坐标单测与 VS Code 桌面分诊均通过。Node 回归 190 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-coordinate-boundary.Q07AUC`，包括 `coordinate-trace.jsonl`、`desktop-trace.json`、`vide-build.log`、`vide-test.log` 和 `node-coordinate-trace.log`。

### 长期对齐批次 24

- [x] **多维坐标作为离线追踪起点。** VCS FSDB 上的物理位 `data_i[1][0]` 现在映射为逻辑位 7。Verilator VCD 的 `data_i[7]` 和显式坐标 `data_i@{(1,0)}` 使用同一个声明和逻辑位。另一个坐标 `(0,0)` 映射为位 3，本用例确认为无负载。
- [x] **双运行分诊。** 从 1 ns 的 DUT 输入差异直接起追，定位到测试台的同一坐标和端口传播路径。真实 VCS FSDB、Verilator VCD、MCP 和 VS Code 桌面分诊验收通过。

类型检查和构建通过。Node 回归 191 项通过，119 项按夹具配置跳过。复现与验收证据位于 `/tmp/ww-verdi-coordinate-boundary.Q07AUC`，包括原始错位报告 `root-before.jsonl`、修复后的 `packed-root-responses.jsonl`、`desktop-packed-root.json` 和 `node-packed-root.log`。

### 长期对齐批次 25

- [x] **部分转储保留坐标证据。** 用 Verdi `fsdbextract` 从真实 VCS FSDB 提取包含 `data_i[1][0:3]` 的记录，双运行报告保留两侧各 4/8 位，明确列出缺失的 4 个坐标。单次时序追踪继续显示已捕获的 `(1,0)`，并为 RTL 实际读取的 `(0,0)` 生成缺位证据。
- [x] **部分转储对照。** Workbench 仍把已捕获的输入差异关联到输出，且标明输入覆盖不完整。Verdi nCompare 在同一对提取后的 FSDB 上定位到 `data_i[1][0]` 在 1 ns 和 `q` 在 6 ns 的差异。

类型检查、构建和 VS Code 桌面分诊通过。Node 回归 192 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-coordinate-boundary.Q07AUC/partial-records/mixed`，包括 `verified.jsonl`、`partial.nce`、`desktop-partial.json` 和 `node.log`。仓库夹具 `coordinate_dut_boundary_tb.sv` 的 `PROBE_UNDUMPED_COORDINATE` 宏启用对缺失坐标的读取。

### 长期对齐批次 26

- [x] **按实例解析参数化 packed 坐标。** Vide 保留常量坐标及写入位置，Workbench 按源码声明和实例的 VCS KDB 或 Verilator JSON 记录解析位号。同一条 `lanes[1][0]` 在 3 列实例为位 5，在 5 列实例为位 9。两种实例均验证驱动位置、时序扇入和双运行分诊。
- [x] **真实波形对照。** VCS FSDB 对 FSDB、VCS FSDB 对 Verilator VCD 均追到 1 ns 的 `lanes[1][0]` 差异及 6 ns 的 `q` 差异。Verdi nCompare 在同一对 FSDB 上定位到两个实例的这四处差异。

Workbench 类型检查与构建、Vide 构建以及 VS Code 桌面分诊通过。Node 回归 193 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-parameter-coordinates.VmDYTr`，包括 `observed.jsonl`、`parameter.nce`、`desktop-parameter.json` 和 `node.log`。

### 长期对齐批次 27

- [x] **动态 packed 读取。** Vide 保留各维度的下标表达式。Workbench 用实例维度和采样点可判定的下标值定位扇入，分别记录数据位和下标信号。参数化声明中的 `lanes[row][col]` 和 `lanes[row]` 均通过 VCS FSDB 和 Verilator VCD 验收。
- [x] **正向坐标、越界与 Verdi 对照。** 两种格式的有效坐标均从 2 ns 的 `(1,0)` 切到 6 ns 的 `(1,1)`。VCS 越界时输出 X，图中保留下标信号。Verilator 的无效下标样本按两态波形解释。Verdi nCompare 对同一对 VCS FSDB 加验了 `lanes[1][0]` 在 1 ns 和 `q` 在 2 ns 的差异。

Workbench 类型检查与构建、Vide 构建及 VS Code 桌面分诊通过。Node 回归 194 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-dynamic-coordinates.VRmRw4`，包括 `observed.jsonl`、`dynamic.nce`、`desktop-dynamic.json` 和 `node.log`。

### 长期对齐批次 28

- [x] **动态 packed 写入。** Vide 保留赋值左侧的多维下标表达式。Workbench 使用实例维度和可判定的采样下标选择写入范围，保留下标与写入数据的依赖。VCS FSDB 和 Verilator VCD 均验证单个位写入与整行写入，并验证写入其他位和下标越界时的候选排除。
- [x] **实际波形与 Verdi 对照。** 单个位在 2 ns、6 ns 和 10 ns 分别写入 `(1,0)`、`(1,1)` 和 `(0,2)`，整行在 2 ns、10 ns 分别写入逻辑位 `[5:3]` 和 `[2:0]`。Verdi nCompare 在同一对 VCS FSDB 上确认了五个所选坐标的差异时刻。

Workbench 类型检查与构建、Vide 构建及 VS Code 桌面分诊通过。Node 回归 195 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-packed-writes.1TYboy`，包括 `observed.jsonl`、`writes.nce`、`desktop-writes.json` 和 `node.log`。

### 长期对齐批次 29

- [x] **部分转储的动态读取。** 从真实 VCS FSDB 提取 `lanes[1][0:2]` 后，2 ns 的动态读取仍追到已捕获的 `(1,0)`，并验证读取值与输出一致。6 ns 下标选中 `(0,0)` 时，追踪图列出这个缺失坐标。整行读取后从输出位反查也得到相同结果。
- [x] **真实波形对照。** 完整 VCS FSDB 可追到两个坐标，Verdi nCompare 在部分转储上确认 1 ns 输入及 2 ns 输出差异。VS Code 桌面分诊验证了已转储坐标的路径。

类型检查、构建和 VS Code 桌面分诊通过。Node 回归 196 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-partial-dynamic.bo3IOg`，包括 `before.jsonl`、`verified.jsonl`、`partial-dynamic.nce`、`desktop-partial-dynamic.json` 和 `node.log`。

### 长期对齐批次 30

- [x] **同 tick 读取下标。** 对 `q <= lanes[row][col]`，使用 VCS 采集操作数并回放同一运行的执行记录。5 ns 的求值记录中 `col=00`，随后同一 tick 的波形变为 `01`。追踪选择实际读取的 `(1,0)`，并将下标边关联到赋值求值记录。
- [x] **波形顺序缺口。** 两个候选坐标都能产生相同的输出值。仅加载 VCD 时，报告在 5 ns 保留下标顺序缺口。实际 VCS 运行验收覆盖了映射生成、探针生成、记录封存和离线 MCP 回放。

类型检查和构建通过。Node 回归 197 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-same-tick-coordinates.gtLjTo`，包括 `maps.json`、`probe/raw.jsonl`、`probe/sealed.jsonl`、`trace-verified.jsonl` 和 `node.log`。

### 长期对齐批次 31

- [x] **同 tick 多维非阻塞写入。** VCS 执行探针在求值时捕获各维度下标，同时保留原 SystemVerilog 左值形状。真实用例在 5 ns 捕获 `row=1` 和 `col=00`。随后 `col` 变成 `01`，提交记录仍关联逻辑位 5，回放以 `col=00` 作为下标证据。
- [x] **同 tick 整行提交。** 第二个 VCS 用例在 5 ns 执行 `lanes[row] <= 3'b101` 后把 `row` 改为 0。执行回放保留求值时的 `row=1` 和提交范围 `[5:3]`。
- [ ] **执行探针余项。** 自动生成支持简单局部变量或十进制常量下标。同一源码位置合并多份执行映射时要求相同的维度。阻塞赋值见批次 33，真实设计上的多维写入组仍待验收。

类型检查、构建及真实 VCS 探针编译与离线回放通过。Node 回归 198 项通过，119 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-same-tick-write.Rc7XC2`，包括 `maps.json`、`probe/raw.jsonl`、`probe/sealed.jsonl`、`verified.jsonl`、`row-probe/verified.jsonl` 和 `node.log`。

### 长期对齐批次 32

- [x] **同 tick 多维写入的在线提交断点。** 使用 VCS T-2022.06-SP2 和批次 31 的两个探针构建。通过 MCP 设置 `assignment-committed` 断点，单比特和整行两例都在 5 ns 的槽末暂停，命中记录标记 `simulator-commit`。提交事件序号均为 3，引用同一 tick 的求值事件 0。两例分别记录展平范围 `[5:5]` 和 `[5:3]`。
- [x] **在线追踪与封存记录比对。** 暂停时查询展平位 `lanes[5]`，在 RTL、波形归档和仿真程序校验通过后关联提交和求值。单比特写入保留 `row=1, col=00`，整行写入保留 `row=1`，均早于槽末下标变化。单独改写封存记录的一个下标后，两例均报告 `eventSequenceDiffers`，并省略该记录中的写入者归因。查询期间保持暂停，清除断点后运行至退出。
- [ ] **会话内归因余项。** 在线坐标入口见批次 34，VCS 有序回调和 Verilator 单次槽末变化的会话内归因见批次 35、37，Verilator 由完整提交序列还原槽内变化见批次 38。VCS 多维阻塞和 Verilator 非阻塞的同值写入见批次 39。真实 OpenTitan 双 hart 主路径和 455 ns 的求值顺序验收见批次 40、41。Nova FPnew 双标签的在线仲裁路径见批次 42。更多 Verilator NBA 提交形态和 Nova 算术内核的精确归因仍待覆盖。

两例均完成真实 VCS 启动、断点命中、在线追踪、篡改记录校验和恢复运行。证据位于 `/tmp/ww-verdi-live-write.C7hYuD`，包括 `verify-live.py`、`bit/responses.jsonl` 和 `row/responses.jsonl`。

### 长期对齐批次 33

- [x] **同 tick 多维阻塞写入。** VCS 探针捕获赋值求值时的各维下标，通过真实左值执行写入，再读取整个打包变量确认提交值。5 ns 的单比特和整行用例分别记录范围 `[5:5]` 和 `[5:3]`。两例都按求值 0、存储变化 1、提交 2、下标变化 3 的顺序记录。离线回放将下标边关联到求值 0。
- [x] **仅含阻塞赋值的探针构建。** VCS 现在通告阻塞部分写入的提交事件能力。实测 MCP 可在两种构建中设置 `simulator-commit` 断点，均在 5 ns 的槽末暂停。追踪还原赋值时的下标，拒绝使用下标被改写的封存记录。清除断点后两例均运行至退出。
- [x] **宽下标和四态下标。** VCS 验证 90 位无符号索引的有效值、高位导致的越界和 X。有效值写入位 5，越界和 X 均记录 `assignment-no-target`。原始与插入探针的 VCD 值变化一致。

类型检查、构建和真实 VCS 编译通过。按本批夹具配置运行 Node 回归，169 项通过，150 项跳过。证据位于 `/tmp/ww-verdi-blocking-write.JaUZuz`，包括 `build-probes.sh`、`node-verified.log`、`live-verified.log`、`bit-live/responses.jsonl`、`row-live/responses.jsonl` 和 `wide/probe/raw.jsonl`。

### 长期对齐批次 34

- [x] **在线按声明坐标追踪。** `wave_live_trace` 接受单个多维坐标。缺少 KDB 多维形状时，从已匹配的 RTL 声明解析常量维度。真实 VCS 在 5 ns 暂停后，用 `lanes@{(1,0)}` 查询展平 VCD 中的位 5，捕获单比特和整行两种阻塞提交的下标与范围。改写下标的执行记录均被拒绝。
- [x] **在线采样与离线分片映射。** VCS 在 2 ns 暂停时，`data_i@{(1,0)}` 和 FSDB 物理位 `data_i[1][0]` 都从完整在线向量取到位 7 的值 1。`data_i@{(0,0)}` 取到位 3 的值 0。追踪返回原始坐标和对应的 FSDB 跳转路径，错误维度和越界坐标均被拒绝。

类型检查、构建和真实 VCS 在线验收通过。按本批夹具配置运行 Node 回归，176 项通过，144 项跳过。证据位于 `/tmp/ww-verdi-live-coordinate.6jOgLs`，包括 `flat.log`、`bit-live/responses.jsonl`、`row-live/responses.jsonl`、`split/responses.jsonl` 和 `node-verified.log`。

### 长期对齐批次 35

- [x] **VCS 会话内写入者归因。** `wave_live_trace` 可用当前会话的求值、提交及有序变化回调定位到 RTL 赋值。该路径校验参考构建和运行程序，按当前源码重建探针 ID，以回调值和槽末样本核对提交顺序。真实 VCS 的多维单比特和整行阻塞、非阻塞写入共四例均通过，归因保留求值下标、提交范围和回调序号。查询无需封存执行日志。
- [x] **同 tick 脉冲和探针缺口。** 真实 VCS 在 5 ns 记录同一位从 0 到 1 再回到 0，两个变化可通过 `changeOrder` 分别选择，分别关联提交序号 2 和 5。仅生成第一条赋值的探针时仍能恢复两次变化，归因计数为 0。单测还覆盖了编辑器脏文件与磁盘源码变更。

类型检查、构建和真实 VCS 在线验收通过。Node 回归 177 项通过，144 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-live-writers.runKSB`，包括 `glitch-live/responses.jsonl`、`partial-live/responses.jsonl`、`bit-live/responses.jsonl`、`row-live/responses.jsonl`、`nba/verified.log` 和 `node-verified.log`。

### 长期对齐批次 36

- [x] **Verilator 在线多维坐标和作用域匹配。** Verilator 5.054 的在线采样使用 `TOP.coordinate_tb.dut`，参考 VCD 使用 `coordinate_tb.dut`。按已绑定的 elaborated 顶层解析在线路径后，2 ns 的 `data_i@{(1,0)}` 与 `data_i[7]` 均返回 1，`data_i@{(0,0)}` 返回位 3 的 0。6 ns 的 `q` 追到 2 ns 的 `stage` 和 1 ns 的输入位 7，保留 RTL 坐标和 VCD 跳转路径。
- [ ] **Verilator 会话内写入归因。** 实际双级流水线探针在 tick 3 返回求值 7 和 `simulator-commit` 提交 8，并给出槽末值。该运行程序未通告独立变化回调。批次 37、38 分别验证了单次槽末变化及从完整提交序列还原的同槽多次变化。

类型检查、构建和真实 Verilator 在线验收通过。Node 回归 178 项通过，144 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-verilator-coordinate.QOuVY4`，包括 `before.jsonl`、`responses.jsonl`、`pipeline-execution.jsonl` 和 `node.log`。

### 长期对齐批次 37

- [x] **Verilator 单次槽末变化的会话内归因。** 在线运行程序按客户端能力请求公布编译进模型的写入探针。归因要求构建校验通过、探针目录覆盖静态写入位置，并且同一槽内求值与提交成对、唯一的值变化和槽末样本相符。真实 Verilator 5.054 双级流水线通过无封存日志验收。3 ps 的 `second_q` 关联提交 8 和求值 7，上游 1 ps 的 `first_q` 关联提交 4 和求值 1。
- [x] **归因缺口校验。** 单测覆盖探针目录缺项、求值未结束和提交结果与槽末值不符。上述情形省略写入者归因。批次 38 增加了同槽多次变化的还原。

类型检查、构建和真实 Verilator 在线验收通过。Node 回归 179 项通过，143 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-verilator-writers.9bBw6t`，包括 `start.jsonl`、`responses.jsonl`、`verified.log` 和 `node.log`。

### 长期对齐批次 38

- [x] **Verilator 同槽多次变化。** 在线追踪用完整探针目录、源代码和程序校验及槽末值核对提交序列，还原同一时槽的中间值。Verilator 5.054 的真实阻塞赋值用例在 1 ps 经历 `0→1→0`，参考 VCD 只保留槽末值。两次变化可通过 `changeOrder` 分别选择，并对应提交序号 2 和 4，求值序号 1 和 3。追踪图将这两次变化标为从仿真器提交还原。
- [x] **编译探针覆盖对照。** 同一 RTL 仅为第一条赋值生成探针后，两个变化查询均报告所选变化不可用。单测还覆盖提交推导结果与槽末值不一致以及求值未结束的情况。

类型检查、构建、真实 Verilator 在线正反对照通过。Node 回归 179 项通过，143 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-verilator-pulse.VZc1oK`，包括 `responses.jsonl`、`partial-responses.jsonl` 和 `node.log`。

### 长期对齐批次 39

- [x] **在线同值写入归因。** 波形值保持稳定时，追踪光标可以定位到最近一次已校验的同值提交，并展示该提交对应的 RTL 赋值。VCS 多维阻塞用例在 5 ns 对 `lanes[1][0]` 再写入 1，关联提交 5。另一个位在 9 ns 改变后，从 15 ns 查询原位仍定位到 5 ns。Verilator 双级流水线中，`first_q` 在 5 ps 和 7 ps 对同一个 0 重复提交，分别关联提交 14 和 19。
- [x] **事件查询和覆盖边界。** 同值写入显示为执行事件。对同一 tick 使用 `changeOrder` 查找波形跳变时，VCS 和 Verilator 均报告所选变化不可用。单测覆盖更晚的未完成求值或未观测写入阻断旧归因，以及实际槽内脉冲保留变化归因。

类型检查、构建和真实 VCS、Verilator 在线验收通过。Node 回归 179 项通过，143 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-live-held.UskvTj`，包括 `vcs/responses.jsonl`、`verilator/responses.jsonl`、`verified.log` 和 `node.log`。

### 长期对齐批次 40

- [x] **OpenTitan 双 hart 在线提交归因。** 用真实 RV32A 原子适配器和 VCS T-2022.06-SP2 的探针构建，按种子 1 和原测试延迟参数运行。375 ns 的 `hart_q=1` 和 465 ns 的 `hart_q=0` 分别匹配提交 200 和 274。VCS 在两次提交后发出变化回调，匹配逻辑现接受提交前后的回调，并检查该信号下一次提交的边界。
- [x] **在线组合传播对照。** 两次查询都用会话内回调追到 `atomic_req_ready_o` 对应 hart 的位，分别关联 ready 提交 194 和 259。工作台从有序回调得到 `195→196` 和 `260→269` 两条 ready 到 `capture_atomic` 的因果边，与同运行的封存执行记录一致。
- [x] **更深的同槽读取归因。** 第二条路径在 455 ns 读取 `selected_valid` 时，会话内查询和封存执行记录都可回到 380 ns 的提交 213。见批次 41。

类型检查、构建、真实 VCS 在线与封存记录对比通过。Node 回归 180 项通过，142 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-opentitan-live.Zil0Kt`，包括 `before/responses.jsonl`、`verified/responses.jsonl`、`verified/raw.jsonl` 和 `node.log`。

### 长期对齐批次 41

- [x] **以求值次序定位上游写入。** VCS 探针在会话开始时通告编译进模型的写入位置。在线追踪核对探针目录、静态写入位置、事件配对和捕获的操作数，再从当前会话关联上游提交。覆盖缺项和未完成求值时保留求值样本，省略对应的上游写入归因。
- [x] **真实 OpenTitan 第二条 hart 路径。** 重编后，用种子 1 比较同一会话的直接追踪与封存回放。455 ns 的 ready 求值 258 读取 `selected_valid=1`，两种入口均回到 380 ns 的提交 213，并保留后续 455 ns 求值次序。450 ns 后的 ready 到 `capture_atomic` 因果边仍匹配回调 260→269，465 ns 的 `hart_q` 仍匹配提交 274。

类型检查、构建和真实 VCS 在线对照通过。Node 回归 180 项通过，142 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-rv32a-live-operands.fr0Fb5`，包括 `fresh/build.log`、`verified/responses.jsonl`、`verified/raw.jsonl` 和 `node.log`。

### 长期对齐批次 42

- [x] **Nova FPnew 双标签在线追踪。** VCS VPI 支持直接监视 packed struct 和 packed array。Vide 保留具名 generate 声明的作用域，Workbench 将 `data_nodes` 绑定到 `i_arbiter.gen_arbiter` 的实际在线变量，能从结果和标签追到顶层仲裁器内部，再关联 `opgrp_outputs`。工作台保留 38 位仲裁输出在两个时槽内各三次有序变化。
- [x] **真实 VCS 核对。** 65 ns 的槽末是 ADD 结果 `0x40800000`、tag 1、仲裁输入索引 0。225 ns 的槽末是 DIV 结果 `0x3eaaaaab`、tag 0、索引 1。两次均核对了所选输入字段、`data_nodes[0]`、仲裁器输出和 FPnew 输出。完整仿真在 75 ns 和 235 ns 分别接收两笔结果，并通过双标签检查。
- [ ] **算术内核归因。** ADD 和 DIV 内部的首批写入与操作数证据见批次 43。FMA 多级 packed 下标已在批次 44 自动选位。DIV 余数、商和余数符号寄存器的写入见批次 45。宏展开寄存器和迭代组合路径的完整归因仍待验收。

Workbench 类型检查、构建、Vide Release 构建及真实 VCS 复跑通过。Node 回归 180 项通过，142 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-nova-live.crv42J`，包括 `diagnose/live.log`、`verified/responses.jsonl`、`verified/raw.jsonl`、`full-run/run.log` 和 `node.log`。

### 长期对齐批次 43

- [x] **同 tick 触发边过滤。** 有精确写入求值事件时，使用与完整波形变化逐项匹配的同槽回调，去掉发生在求值之后的触发候选。求值前的多条候选仍保留。回调缺失或与波形不匹配时保留原有候选。
- [x] **Nova FMA 的两次操作数写入。** 真实 VCS 在线追踪将 60 ns 的 `operand_b` 两次变化 `0x40400000`、`0x40000000` 归到 `cvfpu_fpnew_fma_multi.sv:237`。扩展监视列表后，求值、提交、回调序号分别为 62→63→64、67→68→69。按 `src_fmt_q=0` 和操作数索引 1 从已观察的符号、指数、尾数中分别重建了两次 32 位值。`result_d` 在该槽末稳定到 `0x40800000`。当前图上 packed 读取仍为候选，精确位段来自独立的回调核对。
- [x] **Nova DIV 的两次结果打包。** 215 ns 的 `ex4_result` 两次变化 `0x3ec00000`、`0x3eaaaaab` 均归到 `cvfpu_pa_fdsu_pack_single.v:259`。四态求值操作数记录为两次写入分别选中 `ex4_rst_norm` 对应值。第一次求值 122 只保留回调 120 的触发候选。第二次求值 126 保留此前的回调 120 和 125，其中回调 125 的值匹配 RHS。完整仿真在 75 ns 和 235 ns 接收 ADD 和 DIV，双标签检查通过。

Workbench 类型检查、构建、同槽触发回归测试和真实 VCS 对照通过。Node 回归 171 项通过，152 项按夹具配置跳过。证据位于 `/tmp/ww-nova-arithmetic.gd4MMa`，包括 `probed/compile.log`、`packed-before/responses.jsonl`、`verified/responses.jsonl`、`verified/raw.jsonl`、`offline/run.log` 和 `node.log`。

### 长期对齐批次 44

- [x] **按求值次序选定 packed 位段。** 追踪优先使用求值探针记录的下标。下标在同一时槽变化时，也可使用与完整波形逐项匹配的回调来读取求值前的值。数据边采用求值前最近一次可验证变化，RHS 组合核对应用同一时序边界。缺少已验证的次序时保留候选及证据缺口。
- [x] **真实 Nova FMA 自动选位。** 刷新本地独立后端后，VCS KDB 提供 `fmt_sign`、`fmt_exponent` 和 `fmt_mantissa` 的完整维度。Workbench 在 60 ns 的两次求值均自动解析 `src_fmt_q=0`、操作数索引 1，追到展平的符号位 1、指数位 15–8、尾数位 45–23。每条位只取一个样本，自动重建 `0x40400000` 和 `0x40000000`。DIV 同槽触发边对照亦通过。

Workbench 类型检查、构建及独立后端构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。证据位于 `/tmp/ww-nova-arithmetic.gd4MMa`，包括 `rebuilt-shape-before/responses.jsonl`、`ordered-verified/responses.jsonl`、`ordered-verified/validation.txt` 和 `node-44.log`。

### 长期对齐批次 45

- [x] **稳定值的前次提交归因。** 波形窗口无跳变时，若已验证的执行记录给出窗口内更早的同值写入，且各位和窗口内稳定值一致，追踪沿该写入展开。离线回放对根信号的自引用读取复用已验证的根信号执行记录。
- [x] **真实 Nova DIV 迭代寄存器。** VCS 在线和封存回放在七个查询点匹配相同的源码、求值和提交。55 ns 的余数初值 `0x04000000` 归到第 426 行，65 ns 的迭代写入 `0xf8000000` 归到第 428 行。75 ns 同值重写也定位到第 428 行。205 ns 商 `0x0aaaaaab` 和余数符号 `1` 分别归到第 625 行和第 389 行。215 ns 的余数保持写入第 430 行，其全部 32 位在两种入口均回溯到 205 ns 的提交 297。完整仿真通过双标签响应检查。
- [ ] **宏展开写入。** `held_result_q` 和 `out_pipe_result_q` 的宏写入仍无法从执行映射生成探针。后续需保留可定位的宏调用和展开语句位置，并验证有实际 backpressure 的保持路径。

Workbench 类型检查和构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。VCS 对照证据位于 `/tmp/ww-nova-srt-validation`，包括 `probed/compile.log`、`before/responses.jsonl`、`after/responses.jsonl`、`offline/final.jsonl`、`offline/run.log`、`validation.txt` 和 `node-final.log`。

### 长期对齐批次 46

- [x] **宏展开时钟事件。** Vide 将 `posedge (clk_i)` 识别为已解析的单信号触发，对复杂表达式和带 `iff` 的事件仍保留原有证据边界。真实 Nova 的保持寄存器静态追踪位于 `cvfpu_fpnew_divsqrt_th_32.sv` 第 416 行宏调用，225 ns 的波形触发边指向 `clk_i`。
- [x] **真实 VCS 反压。** 验收台保留 ADD 的一级输出流水线，将 DIV 配置为零级输出流水线以直接观察内部保持寄存器。100 ns 开始反压，215 ns `hold_result` 有效，225 ns `held_result_q` 变为 `0x3eaaaaab` 并进入保持状态。260 ns 解除反压，265 ns 完成 DIV 握手，双标签响应检查通过。
- [x] **保持寄存器的宏定义和执行源映射。** 批次 47 接通宏体操作符位置，批次 48 接通宏调用的精确写入探针。

Vide Release 构建及 Workbench 类型检查、构建通过。反压证据位于 `/tmp/ww-nova-macro.ksAPuK`，包括 `run.log`、`backpressure.txt`、`responses.jsonl` 和 `verified.jsonl`。Node 回归 172 项通过，152 项按夹具配置跳过。

### 长期对齐批次 47

- [x] **宏体操作符定位。** Vide 使用展开后赋值操作符的 token 身份取得宏体源码范围。Workbench 的结构化结果和文本报告同时保留赋值的调用位置与操作符的定义位置。源码范围须与载入文件里的操作符匹配。
- [x] **真实 Nova 保持寄存器。** 反压波形在 225 ns 观测到 `held_result_q=0x3eaaaaab`。追踪将赋值定位到 `cvfpu_fpnew_divsqrt_th_32.sv` 第 416 行的 `CVFPU_FFLNR` 调用，并将 `<=` 定位到 `cvfpu_registers.svh` 第 222 行第 9 列。
- [x] **Nova 保持寄存器的宏展开执行探针。** 同一宏的两处直接调用已能独立记录求值和提交，验收见批次 48。

Vide Release 构建、宏操作符测试及 Workbench 类型检查、构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。验收证据位于 `/tmp/ww-nova-macro.ksAPuK`，包括 `verified-47-final.jsonl`、`operator-validation.txt`、`vide-test-47-final.log` 和 `node-47.log`。

### 长期对齐批次 48

- [x] **以调用点生成 VCS NBA 探针。** 使用 Vide 的展开 token 重建调用点的时钟过程，仅替换目标非阻塞赋值。映射保留调用和宏体赋值位置，两处使用各自的文件哈希。在临时头文件副本追加换行后，生成器拒绝使用旧映射。
- [x] **真实 Nova 反压执行证据。** 在线追踪与封存回放均将 225 ns 的 `held_result_q=0x3eaaaaab` 匹配到宏调用第 416 行的求值 142、变化回调 143 和提交 144。当时 `hold_result=1`。双探针复跑中，第 416、417 行分别提交结果 `0x3eaaaaab` 和状态 `0x01`，保留各自的语句 ID。DIV 在 265 ns 完成握手且双标签检查通过。
- [x] **宏执行映射。** 批次 49 已补跨行调用，批次 50 已验证独立头文件里的包装宏，批次 51 已验证多层转发宏，批次 52–53 已验证动态位段写入及同槽重叠。单次宏调用包含多个并列过程见批次 54。

Vide Release 构建、宏源码专项测试及 Workbench 类型检查、构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。证据位于 `/tmp/ww-nova-macro.ksAPuK`，包括 `validation-48.txt`、`live-check-48/responses.jsonl`、`offline-check-48/responses.jsonl`、`pair-offline-48/raw.jsonl`、`tampered-48.log` 和 `node-48.log`。

### 长期对齐批次 49

- [x] **跨行调用保留源码坐标。** 按实际调用的起止位置替换并保留行数。单层包装宏须展开成同一个完整过程，且包装定义位于已校验哈希的调用文件或操作符文件。映射分别保留外层调用名称和宏体操作符来源。
- [x] **真实 Nova 双探针复跑。** 在临时 RTL 副本把结果和状态宏调用改成跨行，其中状态使用一层包装。225 ns 在线追踪和封存回放均将 `held_result_q=0x3eaaaaab` 归到第 417 行及提交 192，将 `held_status_q=0x01` 归到第 421 行及提交 194。生成文件保持 487 行，两段调用之后的 RTL 逐行一致。双标签响应检查通过。

Vide Release 构建及 Workbench 类型检查、构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。验收证据位于 `/tmp/ww-nova-multiline.b5M8UX`，包括 `validation.txt`、`live-check/responses.jsonl`、`offline-check/responses.jsonl`、`offline/run.log` 和 `node.log`。

### 长期对齐批次 50

- [x] **独立头文件中的包装宏。** Vide 将包装宏的定义位置一并交给 Workbench。执行映射记录调用文件、宏体文件及包装头文件，生成与封存回放校验各自的文件哈希。使用改动后的临时包装头文件，生成器拒绝旧映射，离线回放保留波形并撤下对应的精确写入归因。
- [x] **真实 Nova 复跑。** 将包装宏移入临时 `ww_wrapper.svh`。225 ns 的在线与离线追踪均把 `held_status_q=0x01` 连到第 421 行和提交 194，`held_result_q=0x3eaaaaab` 仍对应提交 192。双标签响应检查通过。

Vide Release 构建及 Workbench 类型检查、构建通过。Node 回归 172 项通过，152 项按夹具配置跳过。证据位于 `/tmp/ww-nova-macro-chain.kYUNA7`，包括 `combined-map.json`、`live-check/responses.jsonl`、`offline-check/responses.jsonl`、`changed-generator.log`、`changed-check/responses.jsonl` 和 `node.log`。

### 长期对齐批次 51

- [x] **多层转发宏。** Vide 记录预处理器展开事件的父调用，使没有直接输出 token 的转发层也能绑定原定义。本批验证单个完整时钟过程，含并列过程的调用见批次 54。
- [x] **真实 Nova 复跑。** 在临时 RTL 副本中，保持状态的写入经 `ww_wrapper.svh`、`ww_forward.svh` 和 `cvfpu_registers.svh` 展开。225 ns 的在线和离线追踪均定位到第 421 行及提交 194。替换中间层头文件副本后，生成器拒绝旧映射，离线回放保留波形并撤下该次写入归因。双标签响应检查通过。

Vide Release 构建通过。更新了多维 packed 写入测试的旧预期，赋值追踪测试 45 项通过。Node 回归 172 项通过，152 项按夹具配置跳过。证据位于 `/tmp/ww-nova-deep-macro.sxkXjh`，包括 `combined-map.json`、`live-check/responses.jsonl`、`offline-check/responses.jsonl`、`changed-generator.log`、`changed-check/responses.jsonl`、`vide-assignment-final.log` 和 `node.log`。

### 长期对齐批次 52

- [x] **宏展开的动态部分写入。** Vide 保留左值里的选择式，Workbench 用与直接赋值相同的目标位段解析和 NBA 探针。探针校验展开后的左值，对动态写入的右值应用原有的副作用限制。
- [x] **VCS 同槽与越界验收。** 独立用例在 5 ns 同时写入互不重叠的 `q[2:1]` 和 `q[7:6]`。在线追踪与封存回放分别归因到宏调用第 8 行的提交 6 和普通赋值第 9 行的提交 8。15 ns 运行时下标变化后，宏写入 `q[5:4]`，两种入口均匹配提交 16。25 ns 越界被记录为无目标，后续检查的 `q` 保持 `0x96`。原始与加探针仿真均通过，Nova 整信号和多层宏映射复查通过。

Vide Release 构建及 Workbench 类型检查、构建通过。启用有条件动态写入夹具后，Node 回归 174 项通过，150 项按夹具配置跳过。验收证据位于 `/tmp/ww-vcs-macro-part.ma2RuK`，包括 `map.json`、`probed/raw.jsonl`、`live-check/responses.jsonl`、`offline-check/responses.jsonl` 和 `node.log`。

### 长期对齐批次 53

- [x] **跨宏过程的同槽重叠写入。** 两个独立宏过程使用同一动态下标变量时，复用了同一个 VCS NBA 探针标记，首笔写入在执行记录中成为 `assignment-unobserved`。生成器为各宏调用分配独立标记。实测原始和修复后 `q` 的 VCD 变化序列逐项一致。
- [x] **VCS 在线及离线按位归因。** 两个不同下标和同一表达式下标的用例覆盖部分重叠和完全重叠。使用同一表达式下标时，5 ns 的 `q[1]` 两次变化分别追到第 8 行提交 7 与第 9 行提交 9。15 ns 的 `q[2]` 两次变化分别追到提交 18 与 20。单比特与整向量游标均能定位具体变化的写入。

Node 回归 175 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-vcs-macro-overlap.JlRF0E` 和 `/tmp/ww-vcs-macro-same-index.TQo9F3`，包括修复前后的执行记录、VCD 对照及在线和离线响应。

### 长期对齐批次 54

- [x] **单次宏调用展开多个并列过程。** Vide 对完整的 `always` 或 `always_ff` 展开记录过程和语句在宏调用中的 token 位置，并追溯参与展开的定义。Workbench 在一次源码替换内合并选中的赋值探针，保留其余过程和后续源码行号。即使两个赋值来自同一个宏体操作符和物理调用位置，回放也可以按展开位置区分。
- [x] **VCS 同槽归因及波形对照。** 一次跨行宏调用通过两种内层宏生成三个过程。两笔写入在 5 ns 同时更新 `q[2:1]`，分别对应提交 8 和 10，15 ns 同时更新 `q[3:2]`，分别对应提交 22 和 24。第三个过程的 `r` 对应提交 12 和 26。在线和封存回放匹配这些提交。分别跟踪 `q` 及 `q` 与 `r` 时，两者的 VCD 变化序列与原始仿真逐项一致。修改未选中过程所在头文件后，生成器拒绝旧的 `q` 映射。
- [ ] **宏执行映射余项。** 单一过程内多条赋值写同一信号见批次 55。宏输出跨越完整过程边界、包含其他类型的并列语法项或无法追溯 token 来源时，仍只提供可解析的静态归因。

Vide Release 构建及赋值追踪 45 项通过。Workbench 类型检查、构建与 Node 回归通过，176 项通过，150 项按夹具配置跳过。Nova 225 ns 的封存回放仍分别匹配结果与状态的提交 192 和 194。证据位于 `/tmp/ww-vcs-macro-siblings.MKAu3z`，包括 `map.json`、`live-check/responses.jsonl`、`offline-check/responses.jsonl`、两个 `vcd-comparison.json`、`stale-generator.log`、`nova-offline.log` 和 `node.log`。

### 长期对齐批次 55

- [x] **同一宏过程内的多条 NBA。** Vide 保留各条展开后赋值的 token 位置。Workbench 为同一过程中写同一信号的语句生成各自的语句 ID，并继续使用同一过程 ID 和同一目标探针标记。跨行宏、条件分支及同过程的独立信号通过真实 VCS 验收。
- [x] **合并写入的波形归因。** 5 ns 时 VCS 合并两笔 `q` 整信号写入。首笔求值 4 的提交未观测，第二笔求值 5 的提交 9 与值变化回调 7 关联。`q` 和 `q[2]` 的在线追踪和封存回放均定位到第二条语句。15 ns 条件分支跳过时匹配第一条语句的提交 20。25 ns 两笔均求值，最后一次提交的值与原值相同，执行记录保留提交 32，波形无额外变化。`q`、`r` 的 VCD 变化序列与原始仿真逐项一致。
- [ ] **VCS 证据边界。** 同一过程内合并的整信号写入，只有满足标记回调前仅有一次目标值变化、值匹配且更早的求值结果可区分时，才绑定该变化。部分写入见批次 56。相同 RHS 或缺少回调时的合并写入仍需要额外的仿真器证据。

Vide Release 构建及赋值追踪 46 项通过。Workbench 类型检查、构建通过，Node 回归 176 项通过，150 项按夹具配置跳过。批次 54 的并列过程与 Nova 225 ns 保持寄存器的离线回放复查通过。证据位于 `/tmp/ww-vcs-macro-multiwrite.ozihIE`，包括 `anchored/vcd-comparison.json`、`anchored/raw.jsonl`、`live-check/responses.jsonl`、`offline-check/responses.jsonl`、`vide-test.log` 和 `node.log`。

### 长期对齐批次 56

- [x] **固定切片被 VCS 合并时的归因。** 5 ns 的 `q[2:1]` 两笔写入只有一个值变化回调。在线和封存回放将 `q` 和 `q[1]` 归到提交 11 与回调 9，首笔提交仍为未观测。归因核对整条总线，目标切片之外的位发生变化时拒绝建立关联。
- [x] **动态切片的同槽变化。** VCS 保留了两笔 `r[idx +: 2]` 更新，共用标记时首笔提交不可见。宏展开中各动态切片语句使用独立标记，5 ns 的两次变化各对应提交 13、15，35 ns 的两次变化各对应提交 53、55。在总线或单比特上按变化序号追踪，在线和离线均能定位到具体赋值。`q`、`r` 的 VCD 变化序列与原始仿真逐项一致。
- [ ] **仍有歧义的合并写入。** 固定切片在 25 ns 两次求值都得到 `11`，仅有一次变化，波形追踪保留归因歧义。35 ns 两笔固定切片写入合并，最终值等于原值，仅有求值和提交记录。普通 RTL 的同表达式动态切片和多维 packed 动态切片见批次 57。同一语句在循环中反复执行时的标记行为仍待核对。

Workbench 类型检查和构建通过。Node 回归 176 项通过，150 项按夹具配置跳过。批次 54 和 55 的历史执行记录回放通过。证据位于 `/tmp/ww-vcs-nba-coalesced-part.hVpUdS`，包括修复前后的执行记录、`anchored/vcd-comparison.json`、`live-check/responses.jsonl`、`offline-check/responses.jsonl` 和 `node.log`。

### 长期对齐批次 57

- [x] **按赋值位置观测动态切片写入。** 普通 RTL 中兼有条件分支的 `q[idx +: 2]` 和 `r[row][col]` 在同一槽写同一位置时，VCS 在 VCD 中留下两次变化。共用标记会使第一笔提交成为未观测。探针生成器为每处动态赋值分配独立标记，支持普通位段及单个或多个运行时 packed 坐标索引。
- [x] **VCS 普通位段和多维坐标验收。** 5 ns 的 `q[2:1]` 变化匹配源码第 10、11 行及提交 13、15。`r` 的 `(0,2)` 变化匹配第 14、15 行及提交 17、19。15 ns 动态坐标改为 `(1,3)` 且第二条赋值被条件跳过，匹配提交 33。25 ns 的 `(1,1)` 两次赋值同值，首笔提交 49 对应唯一的回调。35 ns 的 `(1,1)` 变化分别匹配提交 64、66。在线与封存回放共 26 项检查通过。加探针前后的 `q`、`r` VCD 变化逐项一致。二维查询使用 packed 坐标 `@{(row,col)}`。
- [ ] **同一源码语句的重复求值。** 循环写入实测、单比特在线修复及实验探针见批次 58。

Workbench 类型检查、构建通过。Node 回归 177 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-vcs-nba-direct-packed.EQWT6j`，包括修复前后的执行记录、`anchored/vcd-comparison.json`、`live-check/responses.jsonl`、`offline-check/responses.jsonl` 和 `node.log`。

### 长期对齐批次 58

- [x] **循环内同一赋值的 VCS 行为。** 原始 VCD 在 5 ns 重复写 `q[2:1]` 和 15 ns 分别写 `[1:0]`、`[3:2]`、`[5:4]` 时，每个时刻均只有一次总线变化。现有探针捕获全部求值及最后一个提交，其他两次提交标为未观测。在线与离线在 5 ns 归因到提交 9。
- [x] **在线保留可验证的单比特归因。** 15 ns 时，在线追踪原先因同槽存在未观测提交，丢弃 `q[4]` 和 `q[5]` 的提交 19。按所选位核对提交顺序、求值和回调后，两位均与离线回放一致。未观测写入可能触达的位仍保留未解析状态。专项测试覆盖目标范围重叠时撤下归因。
- [ ] **每次循环求值的探针生成和合并回调。** 临时实验按三次循环迭代分别发出标记，在 15 ns 确认三个位段的提交 17、18、19，离线单比特追踪归因通过。三种构建的 VCD 变化完全一致。5 ns 的同位段覆盖仍仅确认最后一次提交。一次总线回调中的多提交展示见批次 59，自动分配标记仍待实施。证据见 `/tmp/ww-vcs-nba-repeat-site.IqpweX` 的 `vcd-comparison.json`、`experiment/raw.jsonl`、`offline-multi-probe.log`、`offline-before.log`、`live-before.log` 和 `live-projected.log`。

Workbench 类型检查与构建通过，Node 回归 178 项通过，150 项按夹具配置跳过。回归日志位于同一目录的 `node.log`。

### 长期对齐批次 59

- [x] **一次总线变化展示多个已确认提交。** 在线追踪和封存回放会校验每笔非阻塞赋值的求值、提交、位段及回调顺序。位段互不重叠且组合后的值与记录一致时，整总线列出各笔提交及实际变化的位。单比特查询返回该位对应的提交。位段重叠时保留归因歧义。
- [x] **真实 VCS 验收。** 使用批次 58 的实验探针，15 ns 的 `q=8'hb9` 只有回调 16。整总线显示提交 17、18、19，分别覆盖 `[1:0]`、`[3:2]`、`[5:4]`。按位追踪一致，原始与实验探针的 VCD 变化逐项一致。证据位于 `/tmp/ww-vcs-nba-repeat-site.IqpweX` 的 `live-multi-final-59/responses.jsonl` 和 `offline-multi-final-59/responses.jsonl`。
- [x] **自动循环探针。** 批次 60 接入按运行时位段位置自动分配的 VCS 标记。整总线归因要求记录能确认每笔提交并与一次总线回调关联。

Workbench 类型检查、构建通过。Node 回归 179 项通过，150 项按夹具配置跳过。回归证据位于上述目录的 `node-59.log`。

### 长期对齐批次 60

- [x] **VCS 循环动态位段自动探针。** 从 Vide 的过程循环范围识别循环内的动态非阻塞赋值。自动生成八个标记，按目标有效位段相对 packed 总线起始端的偏移分配。VPI 按标记处理各自的求值，原有执行记录继续使用原始事件序号。
- [x] **同一条赋值的在线及封存回放。** 真实 VCS 在 5 ns 重复写 `[2:1]`，确认最后一次提交 9。在 15 ns 一次总线变化内确认三笔提交，17 对应 `[5:4]`，18 对应 `[3:2]`，19 对应 `[1:0]`。整总线与单比特追踪一致，VCD 变化序列与原始仿真逐项一致。
- [x] **复现不同位段共用标记。** 在 16 位总线中验证 `[1:0]` 和 `[9:8]` 共用一个标记时，执行记录漏掉 `[1:0]` 的提交。批次 61 修复。

Workbench 类型检查、构建通过。Node 回归 179 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-vcs-nba-repeat-site.IqpweX` 和 `/tmp/ww-vcs-nba-tag-collision.foIy6D`，包括自动映射、VCD 对照、执行记录及 `live-auto-final-60/responses.jsonl`、`offline-auto-final-60/responses.jsonl`。

### 长期对齐批次 61

- [x] **按待提交位段分配和复用标记。** 循环写入按有效起始偏移和宽度匹配当前使用的标记。不同位段占用不同的空闲标记，完成后的标记可以复用。16 位实例在 15 ns 的一次总线变化确认 `[1:0]`、`[9:8]`、`[5:4]` 的提交 17、18、19。在线追踪和封存回放均显示三笔提交。
- [x] **标记用满时保留 RTL 写入与观测边界。** 32 位实例在同一时刻写十个位段。前八个位段保留提交，后两个位段保留求值、目标范围和未观测状态。15 ns 的单比特追踪只归因已确认的写入，25 ns 再次确认同位段写入的提交 45。16 位和 32 位实例中，`q`、`clk`、`split`、`idx` 和 `data` 的 VCD 变化与未插桩仿真逐项一致。
- [ ] **仍需验证。** 当前每处循环动态写入最多同时观测八个不同的有效位段。被 VCS 覆盖的同位段写入仍依赖仿真器回调。更多位段及重叠写入的合并状态仍需补验。

Workbench 类型检查和构建通过。Node 回归 179 项通过，150 项按夹具配置跳过。VCS 探针编译同时复查旧生成头文件。证据位于 `/tmp/ww-vcs-nba-tag-collision.foIy6D` 和 `/tmp/ww-vcs-nba-tag-pool.Qul3i3`，包括 `pool-vcd-comparison.json`、`pool/raw.jsonl`、在线及离线响应和 `node-61.log`。

### 长期对齐批次 62

- [x] **导入 OpenTitan DVsim 回归。** 参考本机 RDA 手册第 55–59 页的外部回归证据入口，VS Code 的 `Import DVsim Regression` 和 MCP 的 `wave_regression_import_dvsim` 可从一个 DVsim 配置目录导入最新和归档运行。保留日志、随机种子及可读状态，按实际波形时间范围生成 `.waveproj`。只有日志的历史运行仍能参与失败分组，并保留波形证据缺口。
- [x] **真实工程、原生 FSDB 及 VS Code 桌面验收。** 导入 OpenTitan pre-bus 的 `chip_sw_fpu_trace` 全芯片目录，共四次运行。三个日志归档与一条最新通过的 FSDB 都纳入同一回归清单。MCP 得到 22 个失败组，重新打开导入的 `fpu_soc.fsdb`，由原生 FSDB 后端读取 620,128 条信号声明。VS Code 桌面从导入入口选择 `Final_Val`，打开归档 `run.log` 第 263 行。
- [ ] **外部回归余项。** DVsim 的现成 VCS 构建与日志重跑见批次 63，FSDB 收集见批次 64，参考运行配对见批次 65，重放 VCS 编译命令见批次 66。原生 RDA 执行管理接口仍待对照，约束冲突和空对象访问入口见批次 68。

Workbench 类型检查和构建通过。Node 回归 180 项通过，150 项按夹具配置跳过。证据在 `/tmp/ww-verdi-dvsim.at1TDq` 的 `validation.json`、导入与分组响应、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 63

- [x] **从 DVsim 导入 VCS 重跑配方。** 用保存的仿真启动参数、种子和 `env_vars` 中的仿真脚本配置生成配方。将归档中的 VMEM、ELF、软件日志和只读数据文件复制到每次重跑的独立目录。没有波形输出的运行也能发布新日志和回归清单，供失败组选代表重跑、计数和比较。配方记录被复用的可执行文件是否比原日志更新。
- [x] **OpenTitan VCS 快速验收。** 通过 OpenTitan `sim.mk` 运行真实仲裁器并导入其结果。种子 1 的组代表在后台 MCP 和 VS Code 桌面均复现 `RoundRobinPointerWins_A` 的 129 条失败。日志重跑测试也验证了未复现的组保留为未观测，日志仍可参与归类。
- [x] **OpenTitan 全芯片归档重跑。** `chip_sw_fpu_trace` 的历史归档以种子 1 重新运行，20 份输入的暂存副本均通过哈希比对。VCS 在 3727.531701 µs 退出，状态码为 0，新日志归组得到零个失败。原失败归档可用的 `simv` 比原日志新，重跑结果明确记录了构建差异。证据见同一目录的 `real-replay-validation.json` 和 `real-replay-triage.jsonl`。
- [ ] **配方覆盖边界。** 从 DVsim 自动提取使用现成 VCS 构建的批处理配方。FSDB 收集见批次 64，重放 VCS 编译命令见批次 66。归档构建已被替换时记录差异，同一构建的历史精确复现仍依赖归档保留相应仿真器产物。

Workbench 类型检查和构建通过。Node 回归 181 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-dvsim-replay.W2Zd5F`，包括 `arbiter-import.json`、`arbiter-rerun.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 64

- [x] **DVsim 重跑生成 FSDB。** 导入保留记录中的波形配置，也可以用 VS Code 的 `Capture FSDB on reruns` 或 MCP 的 `rerunWaves: "fsdb"` 显式启用。重跑沿用 OpenTitan 的 VCS `sim.tcl` 和 `waves.tcl`，在独立目录收集 `waves.fsdb` 和日志。根据本次波形的时间范围创建 `.waveproj`，同次 VCS 构建有 KDB 时一并关联。原归档只有日志也可生成新波形工程。
- [x] **真实 OpenTitan VCS 验收。** 仲裁器种子 1 从导入的失败组选代表重跑，MCP 和 VS Code 桌面均复现 129 条 `RoundRobinPointerWins_A`。生成的 FSDB 由原生后端打开，包含 775 条信号声明，时间范围为 0 至 23855000 ps。从工程打开后，KDB 将 `atomic_req_ready_o` 定位到 `rv32a_atomic_adapter.sv` 第 133 行。
- [ ] **回归工作流余项。** FSDB 采集依赖 VCS 构建可使用 Verdi 转储命令。匹配参考运行见批次 65，重建见批次 66。原生 RDA 接入仍待继续。

Workbench 类型检查和构建通过，Node 回归 181 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-dvsim-fsdb.BzPn9b` 的 `group-rerun.json`、`group-wave.json`、`kdb-source.jsonl`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 65

- [x] **DVsim 失败与参考运行配对。** VS Code 的 `Pair with a DVsim reference` 和 MCP 的 `referenceDirectory` 按测试名和种子查找唯一的通过运行，允许两侧采用不同的 DVsim 部署序号。回归清单保留参考运行名，并报告缺少参考、重复匹配和波形不可读。种子有冲突的运行排除在匹配之外。
- [x] **从日志重跑到双侧比较及源码追踪。** 提供比较规则后，两侧已有波形时立即生成比较工程。只有候选日志时，在收集重跑波形后生成。导入时可为两侧指定独立 RTL 文件列表，重跑后的候选工程继承其绑定。按文件列表所在目录解析相对路径。MCP 中可用 `sourceRoot` 和 `referenceSourceRoot` 显式指定源码改动比较的根目录。
- [x] **真实 OpenTitan VCS 与 VS Code 桌面验收。** 候选 `0.arbiter/latest` 与参考 `4.arbiter/latest` 同为种子 1。参考通过，重跑复现 129 次 `RoundRobinPointerWins_A`。所选 `atomic_req_ready_o` 的共有时间窗口内有 130 段差异，首个差异在 270 ns，首条断言失败在 275 ns。双侧 RTL 追踪检查 37 个信号，关联到 `rv32a_atomic_adapter.sv` 第 408 行的改动。VS Code 桌面可从重跑清单的失败入口打开比较工程。
- [ ] **归因与重建余项。** 本次双侧追踪依赖显式编译文件列表，源文件与构建同一性仍待校验。静态遍历预算和缺失的波形观测使传播链只有部分证据。原生 RDA Debug Facilitator 脚本协议和 DVsim 原 VCS 命令重建见批次 66。

Workbench 类型检查、构建通过。Node 回归 181 项通过，150 项按夹具配置跳过。验收证据位于 `/tmp/ww-dvsim-reference.s8wdlh/verified`，包括 `import.json`、`rerun.json`、`compare.json`、`diagnose.json`、`validation.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 66

- [x] **重放 DVsim 记录的 VCS 编译。** 通过 VS Code 的 `Rebuild from DVsim compile log` 或 MCP 的 `rebuildVcs: true` 选择重建。读取 `build.log` 中实际执行的 VCS 参数，使用独立目录暂存文件列表和 FuseSoC 的 `src`，保留构建记录中的绝对 C/C++ 编译器路径。重跑使用新生成的 `simv`，收集实际生成的 KDB 和波形。不完整的构建记录保留为证据缺口。
- [x] **OpenTitan 仲裁器和桌面验收。** 将原 `simv` 移出测试配置后，由 OpenTitan `sim.mk` 产生的编译记录重建成功。MCP 和 VS Code 桌面各自复现种子 1 的 129 条 `RoundRobinPointerWins_A`，并打开新 FSDB。原生后端读取 775 条信号声明，新 KDB 将 `atomic_req_ready_o` 解析到 RTL 第 133 行。
- [x] **OpenTitan 全芯片归档重建。** 从实际 `build.log` 编译全芯片和 UVM DPI。使用原记录的系统 C/C++ 编译器及其目录解决当前环境中的 GCC 与链接器混用。种子 1 的 20 份软件输入暂存后均与原件哈希一致。使用新 `simv` 重跑至 3727.531701 µs，构建和仿真均以状态码 0 退出，归组得到零条失败。VCS 的 `cfs_ident_exec` 辅助进程仍出现原构建中已有的崩溃提示，VCS 生成了 KDB 并完成链接。
- [x] **核对 RDA 原生脚本协议。** 以本机 T-2022.06-SP2 的 RDA 手册第 57–62 页及 `autorca` 生成的脚本模板为准。用同一真实仲裁器手动调用重建和重跑适配脚本，校验输入参数、`SNPS_RCA_COMP_OPT`、`SNPS_RCA_RUN_OPT`、输出路径及 129 条失败。原生配置检查通过。
- [ ] **RDA 原生执行与重建边界。** `autorca` 在原生归类阶段无法签出 Verdi Apex/Ultra。Workbench 运行兼容脚本的验收见批次 67。DVsim 重建使用现有文件列表和源码产物。重新生成 FuseSoC 工程、重建嵌入式软件，以及校验历史源码快照仍需单独处理。

Workbench 类型检查、构建通过。Node 回归 182 项通过，150 项按夹具配置跳过。证据目录为 `/tmp/ww-dvsim-rebuild.ocrZXl`，回归日志为 `node-final.log`。仲裁器证据位于 `arbiter/validation.json`、`arbiter/source.json` 和 `arbiter/desktop.png`，全芯片证据位于 `fullchip/validation.json` 和 `fullchip/rerun.json`。RDA 脚本及原生许可日志位于 `rda-native/hooks.jsonl`、`rda-native/manual-build.txt`、`rda-native/manual-run.txt` 和 `rda-native/workflow.log`。

### 长期对齐批次 67

- [x] **运行 RDA Debug Facilitator 脚本。** VS Code 回归菜单和 MCP 的 `wave_regression_rerun` 读取 `rerun.rda`，按本机 RDA 手册第 59–62、63–67 页的参数和标准输出协议启动重建与重跑脚本。支持分阶段编译、`NO_SIMV` 合并编译及 `FAIL`。按失败组生成日志列表，亦可使用已有的分组文件。两段脚本的标准错误分别保存。
- [x] **真实 VCS 验收。** 同一 OpenTitan 仲裁器种子 1 通过 MCP 和 VS Code 桌面的失败组入口调用脚本，复现 129 条 `RoundRobinPointerWins_A`。原生 FSDB 后端读取 775 条信号声明，新 KDB 定位到 RTL 第 133 行。与参考相比，首个波形差异仍为 270 ns。桌面从新清单打开了比较工程。专项测试验证合并编译、分组成员去重，以及原生模板中带空尾行的 `FAIL`。
- [ ] **待对照项。** 已验证 Workbench 驱动 RDA 脚本。由 `autorca` 驱动的归类、回调及原生 RCA 流程仍需可用的 Apex/Ultra 许可证。交互式 RDA 反向调试和原生分组报告导入仍待对照。

Workbench 类型检查和构建通过。Node 回归 183 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-rda-facilitator.tiE58w` 的 `validation.json`、`hooks.jsonl`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 68

- [x] **VCS 约束和空对象失败入口。** 对照 RDA 手册第 44–47 页，解析 `CNST-*` 和 `NOA` 的原生多行日志，保留调用序号、分区、约束声明、空对象解引用深度及栈。VS Code 与 MCP 可从失败记录启动配置的 VCS 会话。约束冲突按 `randomize` 序号停入求解器，读取冲突约束和变量。空对象访问在源码断点暂停，并核对原日志的可用仿真结束时刻。
- [x] **真实 VCS 在线和桌面验收。** 约束用例在 10 ns 命中调用 1、分区 1，读取两个冲突约束与一个随机变量，VS Code 桌面展示同一结果。空对象用例保留空句柄与调用栈。第二个空对象用例在同一语句先于 5 ns 正常访问，在 10 ns 失败。入口跨过先前访问，在 10 ns 停住，并用可逆构建回退到调用者第 13 行。
- [ ] **专项调试余项。** 约束临时修改和重新求解仍待验证。本机 VCS 在试验中接受禁用命令，但当前求解器查询仍显示原约束启用。空对象日志缺少精确事件顺序时，同一 tick 多次命中同一源码行还需更多证据。SVA 专项启动见批次 69，原生 Verdi 交互与 Apex/Ultra 流程仍待对照。

Workbench 类型检查和构建通过。Node 回归 184 项通过，150 项按夹具配置跳过。证据位于 `/tmp/ww-rda-special.Cnz3Up` 的 `mcp-triage.json`、`mcp-validation.json`、`desktop-ready.json`、`desktop.png`、`toggle.log` 和 `node.log`。

### 长期对齐批次 69

- [x] **SVA 失败在线启动。** 对照 RDA 手册第 46–47 页，从失败记录启动 VCS 并使用指定断言的失败断点。原生日志保留独立于清单时标的断言起止时刻。入口核对请求的失败时刻，展示断言报告。原日志同一断言在同 tick 报告多次失败时，保留歧义。
- [x] **重跑和原生 FSDB 尝试定位。** 直接 VCS 配方可通过 `vcsSvaScope` 自动启用波形及断言转储，同时支持 DVsim 或 RDA 已生成的 FSDB。按断言完整路径、失败结果和起止时刻匹配原生尝试。重复结果、无匹配以及记录不完整均有单独状态。VS Code 打开收集的波形工程，并对唯一匹配同步失败游标。
- [x] **真实验收。** VCS 中两个断言分别在 1 ns 和 3 ns 启动，并于 5 ns 同时失败。各自的在线启动停在对应的失败断点，重跑后两条记录分别匹配正确的 FSDB 尝试。VS Code 桌面用当前 Verdi SDK 后端打开短断言的重跑波形和报告。OpenTitan 仲裁器的 `RoundRobinPointerWins_A` 也从原日志匹配到重跑 FSDB 中 275 ns 的失败记录。
- [ ] **证据边界。** 在线 VCS 断点依据断言路径和失败时刻，完整的起止区间匹配来自重跑 FSDB。本地较早构建的后端缺少原生断言查询，此次桌面验证显式配置当前 Release 后端。原生 Verdi Assertion Analyzer 中的属性子表达式与 Apex/Ultra 流程仍待对照。

Workbench 类型检查和构建通过。Node 回归 186 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-rda-sva.Inroa1` 的 `mcp-validation.json`、`opentitan.json`、`desktop-ready.json`、`desktop.png` 和 `node-final.log`。

### 长期对齐批次 70

- [x] **失败子表达式和波形观察点。** 参考 Verdi 手册第 1131 页，Workbench 将 VCS 日志中紧随断言失败的 `Offending` 诊断归到对应尝试。重跑匹配唯一 FSDB 尝试后，优先使用新日志中的诊断。报告提供信号、固定或动态位选在失败 tick 前及该 tick 稳定后的波形值。VS Code 添加相关信号并定位失败游标。
- [x] **真实 VCS 和 OpenTitan 验收。** 两条同 tick 失败各自保留对应诊断。OpenTitan 仲裁器在 275 ns 解析 `atomic_req_ready_o[rr_q]`。总线从 `01` 变为 `00`，`rr_q` 保持 `1`，两处选位均为 `0`。另一个真实 VCS 用例在 5 ns 产生非阻塞更新，原生 `$sampled(data)` 日志为 `0`，Workbench 报告 tick 前为 `0`、稳定后为 `1`。VS Code 桌面验证了重跑报告和操作数波形。
- [ ] **表达式和采样余项。** 复合子表达式见批次 71。简单动态下标仍按无符号解释。原生 VPI 实测支持失败尝试回调，当前版本的失败表达式句柄未返回内容，专用步骤回调没有产出。模拟器采样区证据、属性各阶段及 Verdi 原生 Analyzer 的操作级轨迹仍待补齐。

Workbench 类型检查和构建通过。Node 回归 187 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-assertion-wave.axxRzv` 的 `timeline.json`、`opentitan.json`、`nba.json`、`nba/source.log`、`desktop.png` 和 `node.log`。

### 长期对齐批次 71

- [x] **复合诊断的四态求值。** 解析 VCS 输出中的括号、四态整数字面量、位选、逻辑、比较、位运算、基本算术和移位。用 RTL Trace 四态求值器读取两组 FSDB 波形值。子表达式记录原文位置和父表达式求值时使用的位宽。无法解析或缺少数据的表达式保留缺口。
- [x] **真实 VCS、OpenTitan 和桌面验收。** VCS 失败记录包含 `((data == 2'b10) || (ready && (!unknown)))`。5 ns 的 `$sampled` 日志给出 `data=01`、`ready=0`、`unknown=x`。失败 tick 前整式值为 `0`，稳定后为 `1`。子式 `!unknown` 保留 `x`，`ready && !unknown` 由 `0` 变为 `x`。VS Code 从失败组重跑并展示操作数。OpenTitan 的动态位选及 NBA 用例复查通过。专项测试覆盖两位加法在三位比较中的结果。
- [ ] **剩余边界。** 失败 action 的原生采样见批次 72。时序操作符、完整属性阶段以及原生 Analyzer 输出仍待对照。波形未提供声明符号信息时，对依赖该信息的运算保留缺口，简单的信号下标沿用显式标注的无符号解释。

Workbench 类型检查和构建通过。Node 回归 188 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-compound.lMYCUL` 的 `source.log`、`compound-verified.json`、`opentitan-verified.json`、`nba-verified.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 72

- [x] **原生采样值与失败尝试关联。** 失败 action 输出 `$sampled` 记录。使用断言完整路径、物理结束时刻和可用的开始时刻关联唯一失败。重跑日志与 FSDB 均可确认同一尝试时，报告显示模拟器采样值及据此计算的四态结果，同时保留两个波形观察点。多条尝试、采样冲突与无对应尝试进入关联统计。
- [x] **真实 VCS 与 VS Code 桌面验收。** 两条断言同在 5 ns 失败，各自的样本绑定到相应 FSDB 记录。复合条件的采样数据为 `01`、`0`、`x`，结果为 `0`。同 tick 稳定后数据变为 `10`，波形求值为 `1`。原生采样的否定子式保留 `x`。桌面从失败组重跑并展示原生采样和波形。专项测试覆盖同路径同结束时刻、使用起始时刻消歧、冲突和截断。
- [ ] **覆盖边界。** 采样来自已记录的断言 failure action。自动捕获任意属性阶段、采样函数历史和相同起止时刻的并发尝试仍待处理。

Workbench 类型检查和构建通过。Node 回归 189 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-sampled.PHjknU` 的 `source.log`、`composite_check.json`、`another_check.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 73

- [x] **断言尝试的波形范围。** 对照 Verdi 手册第 263、478、1131 页的尝试范围与波形观察点。VS Code 在读取已有原生证据或重跑得到唯一匹配后，按当前波形时标换算起止时刻，标记起点并把 A 游标移动到结束点。重跑配置可指定断言时钟和边沿，报告保留开始、结束及范围内确认的时钟边沿。
- [x] **真实 VCS FSDB 与 VS Code 桌面验收。** 两个断言同在 5 ns 失败。长尝试显示 1、3、5 ns 三个观察点，短尝试显示 3、5 ns。桌面重跑长尝试后，起点标记及 B 游标为 1 ns，A 游标为 5 ns，波形包含配置的时钟。测试核对失败 action 的原生采样值只出现在报告对应的失败观察点。
- [ ] **覆盖边界。** 中间观察点来自转储的时钟和操作数，尚未还原属性内部阶段。报告保留未知时钟跳变与截断状态，并将同 tick 多次边沿汇入同一观察点。失败 action 提供的采样函数结果见批次 74。命名 sequence 的运算路径与模拟器自动采样历史仍待对照。

类型检查和构建通过。Node 回归 190 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-clock.UNDqAM`，包括 `long_check.json`、`short_check.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 74

- [x] **采样函数的原生结果。** 失败 action 可记录 `$past`、`$rose`、`$fell`、`$stable`、`$changed` 和 `$sampled` 的结果。Workbench 在匹配原生失败尝试后，以完整调用文本和所记录的符号属性求值。专项测试核对了空白差异、不同延迟参数、缺失记录和子表达式位宽。
- [x] **真实 VCS 和 VS Code 桌面验收。** 5 ns 的 `past_check` 保存 `$past(data)=1` 和 `$rose(data)=0`，整式采样求值为 `0`。报告保留 `$past(data)` 的原始一位值，以及和未定宽十进制 `0` 比较时使用的 32 位值。桌面展示报告并打开时钟与数据波形。
- [ ] **覆盖边界。** 采样函数值由编写断言的一方在相同采样上下文通过 failure action 提供。自动捕获属性内部阶段和隐式采样历史仍待验证。

类型检查和构建通过。Node 回归 191 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-past.nJ2mYF` 的 `source-final.log`、`report.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 75

- [x] **命名 sequence 的阶段记录。** 使用 `WW_SVA_STAGE` 在 sequence match item 记录阶段，按断言完整路径和物理起始时刻关联到唯一的 FSDB 尝试。重跑报告保留匹配时刻及日志行号。同 tick 多条记录按日志顺序显示。专项测试覆盖重叠尝试、其他实例、同起点的通过尝试、越界阶段及无效记录。
- [x] **真实 VCS 和 VS Code 桌面验收。** `top.stage_check` 的两次尝试分别从 1 ns 和 3 ns 开始，在 5 ns 和 7 ns 失败。第一条记录 `request=1 ns`、`wait=3 ns`，第二条记录 `request=3 ns`、`wait=5 ns`。VS Code 从回归失败组重跑第一条，报告显示两阶段，波形 A 和 B 分别为 5 ns 和 1 ns，并加入 `ack` 与 `clk`。
- [ ] **覆盖边界。** 宏记录来自显式 match item。同起点尝试的原生标识仍待取得。手册第 1131 页的原生 Analyzer 操作级结果与跳转见批次 76。

类型检查和构建通过。Node 回归 192 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-sequence.m8GcEf` 的 `source-final.log`、`report-1.json`、`report-3.json`、`desktop-ready.json`、`desktop.png` 和 `node.log`。

### 长期对齐批次 76

- [x] **本机 Verdi Analyzer 操作级对照。** 根据主手册第 1131 页和 Tcl 手册第 324 页，使用相同 KDB 和 FSDB 打开原生 Analyzer。1–5 ns 的尝试展开 `p_transaction` 与 `s_transaction`，`ack` 在 5 ns 为 `0`。双击该值在 nTrace 选中 `top.ack`，nWave 的游标为 5 ns，断言行显示 failure。
- [x] **从失败重跑收集原生注释。** 重跑配置可显式启用 `verdiAssertionAnalyzer`。仅对路径和起止区间唯一的 FSDB 尝试运行批量 Analyzer，检查返回的断言名、FSDB 路径和尝试时间。报告提供原生属性及 sequence 的注释文本、时标和日志。用真实 Verdi 无界面运行验证两次重叠尝试的输出分别为 `ack=0 @ 5 ns` 与 `ack=0 @ 7 ns`。无宏的 100 ps 精度用例也导出了失败 tick 5 的注释。VS Code 从失败组重跑，报告返回注释文件且保留 A/B 波形游标。专项测试覆盖错误区间的拒绝。
- [ ] **覆盖边界。** 原生注释导出依赖 VCS KDB 和本机 Verdi 的导出命令。Workbench 的注释选择和源码波形联动见批次 77。同起止区间的多个原生结果仍需可供 Analyzer 精确选择的标识。

类型检查和构建通过。Node 回归 193 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-sequence.m8GcEf` 的 `native-analyzer/operation/analyzer-wave-jump.png`、`integrated-report-1.json`、`integrated-report-3.json`、`precision/integrated-report.json`、`desktop-verdi-ready.json`、`desktop-verdi.png` 和 `node-verdi.log`。

### 长期对齐批次 77

- [x] **Workbench 原生注释导航。** 重跑的 `result.json` 可按属性或 sequence 浏览原生值及注释时刻。选中唯一匹配的转储信号时，在波形选中信号并在相邻编辑组打开 RTL 声明。原生注释时间按 FSDB 时标精确换算。缺少绑定时可查看原始注释。属性局部变量与形参不当作波形信号。
- [x] **真实 VCS、Verdi 和 VS Code 验收。** 重开 1–5 ns 尝试的旧报告，选择 `clk` 与 `ack`，游标依次落在 1 ns 和 5 ns，RTL 分别选中对应声明。另一个复合断言的原生导出只在时钟项显示 tick，`unknown=x` 按单 tick 尝试的 5000 ps 定位到波形和 RTL。专项测试覆盖原生四态值、缺失和越界时间、局部变量以及字符串中类似注释的文本。
- [ ] **覆盖边界。** 可直接导航的条目来自 Verdi 导出的带注释名称。完整操作树、复合操作的精确 RTL 位置和同起止区间尝试标识仍待对照。多 tick 尝试中缺少原生时刻的条目保留波形游标。

类型检查和构建通过。Node 回归 194 项通过，149 项按夹具配置跳过。桌面证据位于 `/tmp/ww-sva-sequence.m8GcEf` 的 `operations-desktop-ready.json`、`operations-picker.png` 和 `operations-jump.png`。复合断言的原生注释与回归日志位于 `/tmp/ww-verdi-operations.ITtagR` 的 `compound-native.json` 和 `node-final.log`。

### 长期对齐批次 78

- [x] **大规模断言记录中的失败重跑。** FSDB 按目标断言路径和物理起始时刻查询，保留该起点的候选。重跑文本日志按路径和结束时刻保留诊断记录，同结束时刻的候选用于检测采样歧义。旧后端忽略原生筛选时，匹配继续依据其返回的覆盖和截断状态。
- [x] **真实 VCS、Verdi 和 VS Code 验收。** FSDB 和回放日志包含 12,505 条背景失败。全量 FSDB 列表在 10,000 条截断，定向重跑确认 `top.target` 在 25,001 ns 开始、25,003 ns 失败。回放报告取得 VCS 的 `Offending 'ack'`，并收集本机 Verdi Analyzer 注释。桌面重跑确认波形 A/B 分别在 25,003 ns 和 25,001 ns。该批从原始 VCS 日志提取目标失败作为重跑入口，完整输入的分页和重跑见批次 79。
- [ ] **同起止时刻的尝试身份。** 核对主手册第 1125、1141 页的 Index Info。真实 VCS 用例中两个内部 sequence 分支均执行，FSDB 对该属性只返回一次失败。该 FSDB 的 NPI `npiFsdbFileHasSeqNum` 返回 0。当前保留同区间的多个原生结果并报告歧义，仍需找到可在原生 Analyzer 中分别选择的实测用例。

类型检查、Workbench 构建与 Verdi SDK 后端构建通过。Node 回归 195 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-sva-same-interval.hWnjSe` 的 `run.log`、`sequence-probe/probe.log`、`long/native-query.json`、`long/report.json`、`long/desktop-verdi-ready.json`、`long/desktop-verdi.png` 和 `long/node.log`。

### 长期对齐批次 79

- [x] **完整回归输入与分页。** 从文本日志保留全部失败和原始行号。FSDB 后端通过偏移继续读取断言，合并时校验页边界、时标和文件快照。VS Code 组内每页 100 条，可前后翻页或直接输入记录号。MCP 支持分组摘要及单组失败分页。
- [x] **真实 VCS、Verdi 和 VS Code 验收。** 完整 VCS 日志和 FSDB 均归出 12,505 条 `top.noise` 和一条 `top.target`。两种来源分别从记录 25022 和 12506 重跑，均取得 25,001–25,003 ns 的原生 Analyzer 注释。VS Code 从完整日志翻页并跳到背景失败的第 25024 行，再从目标组完成重跑。
- [ ] **覆盖边界。** 回归归类仍在内存保留失败。FSDB 连续分页和更大录制的实测见批次 80。同区间原生尝试区分继续沿用批次 78 的证据状态。

类型检查、Workbench 构建与 Verdi SDK 后端构建通过。Node 回归 196 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-paged.qphblM` 的 `text-proof.json`、`fsdb-proof.json`、`failure-record.png`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 80

- [x] **FSDB 连续分页。** 原生后端在同一进程保留断言游标，并核对下一页的文件路径及偏移。旧后端继续使用偏移查询。回归保留现有记录编号与文件快照校验，退出扫描时释放游标。
- [x] **大录制性能与功能验收。** 真实 VCS 生成 200,006 条断言结果，分 21 页读取。相同文件及页大小下，遍历计数从 2,300,026 降到 200,026，单次分页扫描耗时从 6.02 秒降到 1.12 秒。完整文本与 FSDB 均归出 200,005 条背景失败和一条目标失败。两种来源的重跑均取得原生 Verdi 注释。VS Code 从 FSDB 第 200006 条结果重跑，在 400,001–400,003 ns 定位断言。
- [ ] **覆盖边界。** 回归归类仍需在内存保留分组和失败明细。本次完整文本与 FSDB 的两路归类、分页和重跑验收脚本峰值 RSS 约 803 MiB，百万级录制的独立归类和桌面重跑见批次 81。

类型检查、Workbench 构建与 Verdi SDK 后端构建通过。Node 回归 196 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-large.qhA1g6` 的 `before.json`、`after.json`、`text-proof.json`、`fsdb-proof.json`、`desktop-verdi-ready.json`、`verify.time` 和 `node.log`。

### 长期对齐批次 81

- [x] **逐页处理原生断言结果。** 读取每页后直接生成要保留的事件，释放该页原始数据。跳过非失败记录前先更新原始序号和覆盖统计。归类查重只为可能与断言结果重复的日志诊断保留匹配键。
- [x] **百万级录制与重跑验收。** 真实 VCS 生成 1,000,006 条失败。使用同一文件、后端和分组摘要命令对照修改前后。FSDB 的 Node 峰值 RSS 从 752,752 KiB 降到 664,252 KiB，耗时从 7.17 秒降到 6.18 秒。文本的峰值 RSS 从 1,085,444 KiB 降到 1,002,948 KiB，耗时从 9.28 秒降到 7.22 秒。两种来源都归出 1,000,005 条背景失败和一条 `top.target`。VS Code 从 FSDB 原始记录 1000006 重跑，在 2,000,001–2,000,003 ns 定位失败，保留 VCS 回放诊断及原生 Verdi Analyzer 注释。
- [ ] **覆盖边界。** 归类仍在内存保留失败明细，读取更大数据集时内存随失败数增长。

类型检查和 Workbench 构建通过。Node 回归 196 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-million.Gzmyxa`，包括 `before-fsdb.json`、`after-fsdb.json`、`before-text.json`、`after-text.json`、`desktop-verdi-ready.json` 和 `node.log`。

### 长期对齐批次 82

- [x] **按原始记录启动断言重跑。** 从选中的回归运行直接读取原始记录。文本路径保留 VCS 后续诊断行，FSDB 路径请求单条记录并校验后端返回的原始偏移。无偏移确认时按支持的分页读取。专项测试覆盖旧后端返回首条记录以及原始诊断连续行。
- [x] **百万级录制端到端重跑。** 同一真实 VCS 录制中，FSDB 原始记录 1000006 的重跑耗时从 26.30 秒降到 20.34 秒，Node 峰值 RSS 从 695,232 KiB 降到 127,704 KiB。文本原始记录 2000022 的耗时从 28.15 秒降到 20.65 秒，峰值从 1,633,936 KiB 降到 184,484 KiB。两种来源均保留回放诊断及原生 Verdi 注释。VS Code 桌面从完整 FSDB 归类进入重跑，定位 2,000,001–2,000,003 ns。
- [ ] **覆盖边界。** 首次浏览分组的流式摘要见批次 83。FSDB 单条原始记录查询仍需由后端遍历前面的记录，文本路径也需扫描前置日志行。

类型检查、Workbench 构建和 Verdi SDK 后端构建通过。Node 回归 197 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-direct.hfWjJB`，包括 `before-fsdb.json`、`after-fsdb.json`、`before-text.json`、`after-text.json`、`desktop-verdi-ready.json` 和 `node.log`。

### 长期对齐批次 83

- [x] **流式分组摘要。** VS Code 的首次分组浏览和 MCP 的摘要页逐批读取失败，记录分组计数和原始顺序。含 VCS 重复诊断候选的日志再次扫描断言结果，以按原有规则处理成对诊断。测试覆盖错误行在断言前后、同一断言的无关诊断和空对象多行诊断。选中分组后重读明细，仅将该组纳入结果。
- [x] **真实 VCS FSDB、文本日志和 VS Code 验收。** 使用同一份包含 1,000,006 条失败的录制对照。FSDB 摘要的 Node 峰值 RSS 从 653,436 KiB 降到 197,772 KiB，用时从 6.31 秒降到 5.96 秒。文本摘要峰值从 1,001,392 KiB 降到 179,100 KiB，用时从 7.60 秒降到 6.02 秒。两种路径均归出 1,000,005 条背景失败和一条 `top.target`。VS Code 从摘要选中目标组并重跑原始记录 1000006，定位 2,000,001–2,000,003 ns，取得 Verdi Analyzer 注释。
- [ ] **覆盖边界。** 摘要内存随分组和待核对的重复诊断键增长。组内明细索引见批次 84。

类型检查与 Workbench 构建通过。Node 回归 198 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-stream.WL0Puu`，包括 `before-fsdb.json`、`after-fsdb.json`、`before-text.json`、`after-text.json`、`desktop-verdi-ready.json` 和 `node.log`。

### 长期对齐批次 84

- [x] **组内明细索引与末页。** VS Code 和 MCP 使用同一组内索引，按原时间和记录号顺序定位后再读取请求页。VS Code 增加直接跳到末页，并通过索引定位原始记录。索引使用文件元数据校验证据是否已变化。专项测试覆盖跨运行分页、同一时刻排序、重复记录号、断言采样值和输入变更。
- [x] **百万级末端分页对照。** 真实 VCS 的 1,000,005 条背景失败中，取末端连续 100 条，FSDB 与文本的结果各自与原实现逐条一致。FSDB 的 Node 峰值 RSS 从 651,076 KiB 降到 345,396 KiB，首次请求从 6.23 秒增至 11.17 秒。文本峰值从 1,008,956 KiB 降到 245,840 KiB，首次请求从 7.56 秒增至 11.93 秒。VS Code 桌面从末页打开 `top.noise` 原始记录 1000005，波形定位到 2,000,009 ns。
- [ ] **覆盖边界。** 索引在当前会话保留。FSDB 的指定记录批量读取见批次 85。文本页间需要重读输入，带断言采样值的日志用完整扫描完成样本关联。组级诊断和批量重跑仍读取整组明细。

类型检查与 Workbench 构建通过。Node 回归 199 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-group-page.wPr3Tl`，包括 `before-fsdb.json`、`after-fsdb.json`、`before-text.json`、`after-text.json`、`last-page.png`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 85

- [x] **FSDB 按原始记录号批量读取页内证据。** 后端一次遍历只返回索引选中的记录，并在最后一个请求记录处停止。Workbench 校验返回编号并恢复页内顺序。支持旧后端的顺序分页路径。索引排序后只保留记录号。
- [x] **百万级明细与桌面验收。** 同一录制的末端 100 条 FSDB 记录逐条一致，首次请求从 11.17 秒降到 6.53 秒，Node 峰值 RSS 从 345,396 KiB 降到 325,020 KiB。另直接核对了不连续编号 1、123456、1000006。VS Code 从末页打开原始记录 1000005，波形定位到 2,000,009 ns。文本末端 100 条内容也一致。
- [ ] **覆盖边界。** 原生读取仍需遍历到请求的最大记录号。文本日志的定点读取见批次 86。

类型检查、Workbench 构建与 Verdi SDK 后端构建通过。Node 回归 200 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-page-native.56a0o5`，包括 `after-fsdb.json`、`after-text.json`、`native-sparse.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 86

- [x] **按日志文件位置读取失败明细。** 建立组内索引时，每隔 4096 个原始行记录文件偏移。分页和按记录号查找从相关位置读起，保留 VCS 约束报告、空对象调用栈、诊断时刻和断言表达式。测试覆盖跨读取块的 CRLF、混合换行、UTF-8、多行诊断和原始行号。
- [x] **百万级文本末页对照。** 同一真实 VCS 录制的末端 100 条失败逐条一致，原始行号为 1,999,828 至 2,000,028。首次取页从 11.69 秒降到 6.72 秒，单次测得的 Node 峰值 RSS 从 294,212 KiB 增至 346,864 KiB。
- [x] **VS Code 桌面重跑。** 从完整 VCS 文本日志选中 `top.target`，重跑收集到 VCS 表达式诊断和本机 Verdi Analyzer 注释，波形 A/B 分别定位到 2,000,003 ns 和 2,000,001 ns。
- [ ] **覆盖边界。** 初次建索引仍需扫描输入。包含断言采样记录的日志继续完整读取以核对跨尝试关联，VPI 断言录制继续按顺序读取以校验头部和原始时标。

类型检查与 Workbench 构建通过。Node 回归 201 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-regression-page-text.liGpUS`，包括 `after-text.json`、`desktop-verdi-ready.json`、`desktop-verdi.png` 和 `node.log`。

### 长期对齐批次 87

- [x] **比较工程的类型变量和索引计算。** 对照本机手册第 1982–1984、1993–1994 页。实例规则支持整数、字符、字符串、层级捕获，以及定长、排除字符、排除数字和可空的自定义变量。目标模式可引用指定次序的捕获和计算整数下标。保存、重开和波形比较共用规则，显式配对优先。
- [x] **真实仿真和 nCompare 对照。** VCS 的 FSDB 和 Verilator 5.054 的 VCD 均自动配对反向编号的生成块，在 2 ns 找到 `lane[1].done` 与 `bank[2].valid` 的唯一差异。Verdi nCompare 对同一 FSDB 使用显式配对得到相同信号、时刻及值。扁平样本中 nCompare 的 `cmpSetNameMap` 和 Workbench 的类型变量规则均配到 5 对信号，并在 2 ns 找到 `addr1` 与 `r_addr2` 的唯一差异。
- [x] **桌面联动与无 KDB 构建。** 真实 VS Code 点击差异后，两侧波形均在 2000 ps 打开对应信号。发现 VCS 即使未生成设计库也会写出带 `KDB=FALSE` 的 `simv.kdb`。前台与后台使用相同的识别规则，绕过这类自动附加。用未启用 `-kdb` 重新构建的两份 FSDB 验证桌面联动。
- [ ] **覆盖边界。** 本机 nCompare 的生成块模式试验只匹配到直属信号，分层生成块使用显式配对核对。Workbench 规则写在比较工程 JSON 中。大小写规则见批次 88。规则文件导入和多维数组的模式展开仍待覆盖。

类型检查与 Workbench 构建通过。Node 回归 202 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-verdi-name-map.6uNm90`，包括 `mapped-workbench.json`、`vl-workbench.json`、`flat.nce`、`direct-pair.nce`、`desktop-ready.json`、`desktop-no-kdb-ready.json` 和 `node.log`。

### 长期对齐批次 88

- [x] **大小写无关的名称配对。** 对照手册第 1983–1984 页。在单条名称映射中启用 `noCase` 后，模式可以匹配不同大小写，捕获保留波形原始拼写。在实例规则启用此项，可忽略实例路径和同名配对的大小写。报告和波形定位使用实际信号名称。
- [x] **仿真和桌面验收。** VCS FSDB、Verilator 5.054 VCD 和本机 nCompare 对照均配对五个信号，并在 2 ns 找到 `Addr1` 对 `R_ADDR2` 的唯一差异。仅启用 nCompare 全局选项的样本验证了跨大小写的实例及同名信号配对。VS Code 双侧游标均跳到 2 ns。
- [ ] **重名和剩余语义。** 目标拼写完全一致时，nCompare 和 Workbench 选择同一信号。仅忽略大小写后出现多个候选时，实测 nCompare 选择其一，Workbench 报告歧义。显式信号对和原生规则文件导入见批次 89。对齐触发器的大小写匹配仍待覆盖。

类型检查与 Workbench 构建通过。Node 回归 203 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncompare-import.ssMWFn`，包括 `vcs.nce`、`vcs-workbench.json`、`vl-workbench.json`、`same-global.nce`、`no-exact-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 89

- [x] **导入并重放 nCompare 规则。** 对照附录 D 第 1969–1970、1975–1978、1982–1984、1986–1988 及 1990–1994 页。VS Code 和 MCP 可以直接读取 `.ncr`。导入命令可以保存为比较工程。已覆盖显式路径、实例范围、带类型变量的映射、四态选项、单一时间窗、统一时移和有序毛刺。显式路径可以使用 nCompare 的 `-nocase`，比较结果保留波形中的实际拼写。
- [x] **原生 Verdi、VCS 和 OpenTitan 对照。** 使用同一份规则文件，Verdi 和 Workbench 都在 2 ns 找到映射后的唯一差异，在 5 ns 找到原生 VCS FSDB 的同 tick 毛刺，并在 OpenTitan 仲裁波形的 360–380 ns 时间窗中找到 370–375 ns 的 `10 → 01` 差异。保存后重开逐项核对。VS Code 桌面直接打开原文件、另存比较工程、点击结果，并验证两边都跳到 2 ns。
- [ ] **覆盖边界。** 多时间窗见批次 90。逐对选项、范围深度大于一层的有限递归、比较触发器、名称模式直接选信号及多维数组映射仍待覆盖。未覆盖的命令和选项返回诊断。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-replay.zBwcDy`，包括 `vcs.nce`、`glitch-workbench.json`、`titan-window.nce`、`titan-window-workbench.json`、`desktop-imported.waveproj`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 90

- [x] **多个比较时间窗。** 对照本机手册第 1977 页。导入 `-time` 的多个区间及开放边界，保存为 `timeWindows`。重叠和乱序窗口给出诊断，共享端点的窗口分别报告结果。窗末的瞬时差异和同 tick 毛刺保留，回归覆盖及上游分叉使用对应窗口。
- [x] **真实 Verdi、OpenTitan 和 VCS 验收。** 两端使用同一份规则。OpenTitan 在三个窗口内报告 370–372 ns、374–375 ns、457–461 ns 的差异，九份规则的差异时间和长度逐条核对。覆盖共享端点、窗末瞬时差异、重复 `-time` 覆盖前值和 5 ns 的原生 VCS 毛刺。VS Code 点击第三个窗口的差异后，两侧游标均定位 457 ns。以同一比较结果核对了窗口间隙的回归覆盖标记。
- [ ] **覆盖边界。** Workbench 将请求窗口裁到两次录制的共同范围。本机 nCompare 对超出基准录制的起点返回规则错误。逐对时间窗见批次 91，比较触发器仍待实现。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-windows.8YsWW2`，包括 `split.nce`、`split-workbench.json`、`split-report.txt`、`glitch-end-workbench.json`、`desktop-ready.json`、`regression-coverage.json` 和 `node.log`。

### 长期对齐批次 91

- [x] **逐对比较选项。** 按附录 D 第 1975–1978、1986–1987 页保存每条信号对命令生效的时间窗、时移、四态和毛刺选项。同一信号对可以重复比较。报告保留各组的设置和覆盖范围，波形联动、上游分叉和回归归因读取所选信号对的设置。
- [x] **Verdi、VCS、OpenTitan 与桌面验收。** 同一规则在两端得到一致的信号对、差异起点和区间长度。用真实 VCS 波形检查正负时移并复核同一信号对的稳定值与毛刺设置。OpenTitan 的同一仲裁信号按两个窗口比较。所有规则均保存并重开。实际 VS Code 依次定位到基准和待测的 2/3 ns、4/2 ns，第二次跳转后移动基准游标至 4.5 ns，待测随之移动至 2.5 ns。
- [ ] **覆盖边界。** `cmpSetCmpTrigger` 的点采样见批次 92。稳定性窗口、逻辑条件和逐边沿容差仍待实现。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-pair-settings.r7dLjj`，包括 `pair.nce`、`shift-workbench.json`、`mixed-workbench.json`、`titan-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 92

- [x] **比较触发器的点采样。** 依据手册第 1978–1981 页，支持时钟上升沿、下降沿、双边沿、带符号的采样偏移和周期采样。规则可按两侧分别设置，时钟可由另一侧波形提供。按采样顺序配对，报告保留各侧原始采样时刻、用于跳转的波形 tick 及未配对次数。
- [x] **Verdi、VCS、Verilator、OpenTitan 和 VS Code 验收。** 同一份 VCS FSDB 对照 12 组规则，差异的两侧原始 tick 一致，保存重开一致。同一 RTL 用 Verilator 重新录制后复核 5 组。用不等触发次数的样本核对了 17/19 ns 差异和待测侧多出的一个触发。OpenTitan 仲裁波形在 360–380 ns 仅于时钟上升沿后 1 ns 取样，两端的比较均无差异。VS Code 从 VCS 采样偏移报告跳到基准 36 ns 与待测 38 ns。
- [ ] **覆盖边界。** 非零稳定性窗口见批次 93。`-when` 逻辑条件和逐边沿容差仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-trigger.IaaNta`，包括 `sample.nce`、`sample-workbench.json`、`different-workbench.json`、`setup.nce`、`vl-sample-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 93

- [x] **触发器稳定性窗口。** 按本机手册第 1978–1981 页实现 setup、hold 和周期宽度，包括原生默认窗口。比较时间窗分别筛选两侧的触发点。同一采样对存在稳定性违例时保留具体侧、检查区间和变化时刻。桌面可从违例直接定位波形。
- [x] **真实工具和工程验收。** VCS FSDB 的 15 组规则逐条核对了 Verdi 的 `510`、`530`、`531`、`532` 结果。Verilator 重录波形复核了其中 5 组。OpenTitan 仲裁波形在指定窗口有两条违例，与 Verdi 一致。VS Code 桌面从待测侧的 hold 违例跳到实际变化的 20 ns。
- [ ] **覆盖边界。** 独立 `-when` 见批次 94。同 tick 有序毛刺在稳定性窗口中的规则见批次 95。逐边沿容差仍待覆盖。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-stability.9vyaO0`，包括 `default-ps.nce`、`fall-hold-workbench.json`、`filtered-workbench.json`、`titan-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 94

- [x] **独立条件比较。** 对照本机手册第 1979–1981 页。导入独立 `-when`、波形侧选择、逻辑表达式及整个表达式的正负偏移。比较采用两侧条件同时为真的区间。条件曾启用且始终无交集时报告覆盖缺口。
- [x] **真实工具及桌面验收。** 7 组 VCS 规则的值差异区间与 Verdi 一致，Verilator 重录波形复核 6 组。OpenTitan 仲裁的所选时间窗在时钟为高期间比较，两端均无值差异。VS Code 点击独立条件的第一项差异，两侧游标均跳到 17 ns。
- [ ] **覆盖边界。** 逐边沿容差见批次 96、97。独立条件的 `533` 区间见批次 98。时钟或周期与条件组合、表达式内部的独立偏移仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-when.kW6Ewv`，包括 `solo.nce`、`or-workbench.json`、`neg-delay-workbench.json`、`split.nce`、`titan-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 95

- [x] **稳定性窗口内的有序毛刺。** 波形提供有序事件时，稳定性检查读取同 tick 的全部变化。触发时刻的多次变化均按窗口边界处理。
- [x] **原生 Verdi、VCS 和桌面验收。** 真实 VCS FSDB 在 5 ns 出现同 tick 的 `0 → 1 → 0`。Verdi 与 Workbench 在 `-glitch F` 和 `-glitch T` 下均报告 4–6 ns 的待测侧周期稳定性违例。将触发时刻改为 5 ns 后两端均无违例。VS Code 点击违例跳到 5 ns。重跑批次 93 的 VCS 与 OpenTitan 样本，结果保持一致。
- [ ] **组合触发实测。** 本机 Verdi 对下降沿加 `-when` 的样本报告 19–27 ns 的值差异和 `533`。将 setup/hold 从零改为 2 ns，值差异缩到 17–19 ns。周期宽度为零、两侧条件相同的样本在 0–9 ns 的十个周期相位偏移下均无差异。原生执行见批次 105，独立计算的区间和 `533` 语义仍待对齐。逐边沿容差见批次 96。

类型检查与 Workbench 构建通过。Node 回归 204 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-when-sampled.uLDDDm`，包括 `stab-stable.nce`、`stab-order-workbench.json`、`stab-edge-workbench.json`、`gated.nce`、`gated-wide.nce`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 96

- [x] **逐边沿容差。** 导入 nCompare 的 `-tolerance`，保存提前和延后两项上限。依次比较两个波形的待处理边沿，匹配同时检查时间和值。报告、差异跳转和回归定位保留待测侧的原始时刻。
- [x] **本机 Verdi 和真实 VCS 对照。** 38 组转换波形规则及一组原生 VCS FSDB 逐条核对两侧的差异起止时刻和值，保存重开结果一致。覆盖正负容差、缺失或额外脉冲、插入边沿、错误总线值和时间窗口边界。真实 VS Code 从插入边沿的差异定位到基准 10 ns、待测 9 ns。
- [x] **同 tick 有序事件。** 逐边沿容差与 `-glitch T` 组合的窗口边界和值差异见批次 97。

类型检查与 Workbench 构建通过。Node 回归 205 项通过，149 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-edge-tolerance.qIcMej`，包括 `insert/sym.nce`、`insert/sym-workbench.json`、`real/native.nce`、`real/native-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 97

- [x] **有序毛刺与逐边沿容差。** 对照本机命令手册第 1976–1977 页和 nCompare `510` 行。两侧以比较窗口起点的有序变化建立初值。窗口内可按容差配对时间错开的边沿，窗口起点只配对同一时刻的边沿。零宽度差异保留瞬态值，未恢复的差异截至波形或窗口末端。导入 `-glitch T` 时使用明确或默认的零容差，两种规则均可保存并重开。
- [x] **真实工具与桌面验收。** 43 条原生 VCS FSDB 规则、3 条 Verilator VCD 规则和 1 条 OpenTitan 仲裁规则与 Verdi 逐项匹配差异的两侧起止时刻及数值，保存重开一致。另复跑批次 96 的 39 条规则。VS Code 点击窗口起点的 `00 ↔ 01` 毛刺后，两侧游标均到达 5 ns。Verilator 5.054 的 VCD 在本次 `0 → 1 → 0` 样本中只记录槽末值，两端均未扫描到毛刺。Verdi 读取 VCD 转换的 FSDB，Workbench 直接读取 VCD。
- [x] **有序追踪。** 容差比较差异的同 tick 事件序号、总线位投影和上游追踪见批次 101。

类型检查与 Workbench 构建通过。Node 回归 194 项通过，160 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-ordered-tolerance.dGGhp5`，包括 `oracle.log`、`bound-start.nce`、`start-glitch-pair-2ns.nce`、`vl-pulse-vcd-workbench.json`、`titan-workbench.json`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 98

- [x] **独立 `-when` 的 `533` 报告与跳转。** 根据附录 D 第 2000 页及本机 nCompare 对照，比较两侧在时间窗内的条件启用段数。启用段较少的一侧从最后一次启用时刻报告至窗口末端。全窗未启用时使用该侧在窗口内的首个可用时刻。保存该侧原始时间和 tick，输出到桌面报告、MCP、JSON 和文本。到达首条 `533` 后结束该信号对的后续窗口比较。
- [x] **真实工具与桌面验收。** 81 条 VCS、Verilator 和 OpenTitan 规则的 `533` 行数、归属侧及两端时间与 Verdi 一致，保存重开一致。其中 38 条产生 `533`。另有 4 条纯常量条件被原生规则拒绝。实际 OpenTitan 仲裁波形报告待测侧 370–380 ns。VS Code 从另一条待测侧报告跳到 11 ns。复跑批次 94 的独立条件以及批次 97 的 47 条毛刺容差规则。
- [ ] **剩余触发选项。** 条件表达式内的独立偏移见批次 99。条件与时钟边沿或周期窗口组合时的值比较、稳定性检查与 `533` 配对语义仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 195 项通过，160 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-533.Mc139l`，包括 `oracle.log`、`opentitan/rule.nce`、`opentitan/rule-workbench.txt`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 99

- [x] **独立条件偏移。** 按附录 D 第 1980–1981 页导入信号和括号组上的 `#`。支持嵌套、同一信号的多个采样偏移、正负时移及 `G:` / `S:` 选择。保留规则指定的时间单位。实测无显式单位时按波形刻度解释，不足一个 tick 的偏移向下取整。报表在条件重新启用且差异值相同的样本中合并值差异区间。
- [x] **真实工具与桌面验收。** 65 条规则的值差异和 `533` 记录与 Verdi 一致，覆盖 VCS FSDB、Verilator VCD、OpenTitan 实际仲裁波形及用于边界探测的转换波形。保存重开一致。OpenTitan 样本的差异为 371–375 ns。VS Code 从原生 VCS 样本的第一条偏移差异定位到两侧的 18 ns。复跑批次 98 的 81 条 `533` 对照，结果一致。
- [ ] **复合条件事件配对。** `repeated/rule.ncr` 同时使用两个不同偏移的 `en` 和一个移位时钟。Verdi 报告 17–20 ns 及 27–29 ns 的值差异。Workbench 报告第一段，并额外给出待测侧 11–60 ns 的 `533`。额外拆分了 8 条规则，确认单独比较两个偏移的 `en`，原生报告仍含 27–29 ns。改写为嵌套偏移后，原生 `533` 截至 57 ns。复合条件中两侧启用段合并与配对仍待对齐，详见 `compound-oracle.log`。

类型检查与 Workbench 构建通过。Node 回归 196 项通过，160 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-operand.x0avlZ`，包括 `oracle.log`、`repeated/rule.nce`、`repeated/rule-workbench.json`、`titan/rule.nce`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 100

- [x] **原生 nCompare 报告。** 按附录 D 第 1996–2000 页从 VS Code 的打开工程入口或 `wave_compare` 读取 `.nce`。保留 `510–513` 两侧的时间与值、`530–533` 的归属侧及起止时刻、`540` 截断和原生诊断。可导出 JSON 和文本。报告仅有单侧信号时保留该侧，可从该行跳到对应波形。
- [x] **报告和桌面验收。** 338 份原生 Verdi 报告的值差异、稳定性和条件记录数与导入结果逐份一致，样本含真实 VCS、Verilator 和 OpenTitan 波形。VS Code 打开带 5 ns 时移的报告后，点击同一行跳到基准 11 ns、待测 6 ns。回归夹具覆盖两侧不同刻度、`511`、`531`、`533` 和带空格的路径。
- [ ] **独立计算余项。** 同一 `en` 的两个不同偏移分别放在同一层括号或平铺时，Verdi 分别报告 13–31 ns 和 13–26 ns。不同相位的时钟与 `en` 组合时，完整窗口报告 18–23 ns，将比较窗口裁到 18–23 ns 后则报告 20–21 ns。两项都保留原生 `.nce` 证据。Workbench 的独立条件计算仍需对齐这些分组和时间窗行为。

类型检查与 Workbench 构建通过。Node 回归 197 项通过，160 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-compound.qv1RQj`，包括 `parse.log`、`shifted.nce`、`a-double/rule.nce`、`a-double-flat/rule.nce`、`inner-trim/rule.nce`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 101

- [x] **有序差异的追踪锚点。** 逐边沿容差比较在两侧保留同 tick 变化序号。零表示对应信号进入该 tick 时持有的值。JSON、文本和桌面显示这些证据。位列表比较使用各位自己的变化序号，零宽度差异可沿同 tick 的上游观察继续追踪。
- [x] **VCS、Verdi 与 VS Code 验收。** 原生 VCS FSDB 的 `q` 在 5 ns 产生零宽度 `0 ↔ 1` 差异，与 Verdi `510` 一致。两次运行的序号为 `0/1`。后台追踪在 5 ns 找到待测 `intermediate` 和 `drive` 的第 1 次变化。实际 VS Code 从比较报告打开待测追踪，报告记录 `Selected change 1 @ 5000 · 1`。另用真实 VCS 总线位重排复核两侧端点均为第 2 次变化，投影后的各位顺序为 `0、2、1、1`。
- [x] **证据边界。** 变化顺序来自波形记录。已折叠为槽末值的 Verilator 转储缺少这类毛刺所需的有序样本。原生 `.nce` 的事件定位见批次 102。本批 VCS 样本的上游追踪在测试台输入处标记覆盖有限。

类型检查与 Workbench 构建通过。Node 回归 199 项通过，159 项按夹具配置跳过。另复跑批次 96 的 39 条及批次 97 的 47 条原生规则。证据位于 `/tmp/ww-ncr-event-order.N08i59`，包括 `fanin.nce`、`fanin.jsonl`、`projected.jsonl`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 102

- [x] **从原生报告定位有序事件。** 对启用毛刺比较的 `510` 行，用双方原始 tick、信号和值查询有序波形。唯一匹配时补充事件序号，多个匹配时在单侧追踪入口列出候选。导出同时保留原生值和事件定位证据。波形缺失、缺少有序历史或找不到对应值时保留原生报告，并显示该侧的证据缺口。
- [x] **VCS、OpenTitan 与桌面验收。** 从 49 份 Verdi 报告读取了 84 个单侧事件定位结果。76 个唯一匹配，4 个存在多个候选，4 个来自缺少有序历史的转换波形。OpenTitan 的仲裁差异两侧均匹配到第 1 次变化。VS Code 从 VCS `fanin.nce` 打开待测追踪，在 5 ns 选中第 1 次变化，并显示上游 `intermediate`。
- [x] **双运行入口。** 从原生报告发起双运行上游比较见批次 103。Verilator 转储及转换文件能够提供的事件序号受实际记录和读者能力约束。

类型检查与 Workbench 构建通过。Node 回归 200 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-nce-event-order.DBtDN4`，包括 `oracle.log`、`native-mcp.jsonl`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 103

- [x] **原生报告的双运行上游追踪。** VS Code 和 MCP 可从 `.nce` 的 `510` 差异启动。按报告来源或显式路径读取原始 `.ncr`，校验两侧波形、信号对、窗口、时移、容差及触发类型，再使用该条原生差异的时刻、值和可确认的事件序号。MCP 可绑定两份单运行工程来载入各自的 RTL 与 KDB。完整总线名与省略位宽后缀的规则通过实际波形记录核对。
- [x] **真实 VCS、Verdi、OpenTitan 与桌面验收。** VCS 的原生 `510` 毛刺行从 5 ns 找到上游 `intermediate` 和 `drive`，结果与 Workbench 同规则的上游比较一致。VS Code 从 `.nce` 选中 `intermediate` 后，两侧波形游标均到 5 ns。OpenTitan 仲裁报告使用两份实际 RTL 与 KDB 绑定，从 370 ns 的 `atomic_req_ready_o` 差异找到 `selected_hart[0:0]`，时序追踪覆盖仍标为部分。回归覆盖选中后续原生差异、选错波形以及窗口规则不一致。
- [ ] **剩余边界。** 歧义槽内事件的双运行选择见批次 104。报告需要可读取的来源规则。组合时钟和条件的原生比较语义仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 200 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-nce-divergence.99NqTC`，包括 `results.jsonl`、`titan-trace.jsonl`、`desktop-ready.json`、`upstream.png` 和 `node.log`。

### 长期对齐批次 104

- [x] **双运行追踪的同 tick 候选选择。** VS Code 在报告值对应多个事件时显示归属侧、原始 tick、值及候选变化序号。MCP 支持 `referenceChangeOrder` 和 `candidateChangeOrder`。零表示选用进入该 tick 时的值。显式选择需匹配波形证据，并随结果保留。MCP 在省略选择时继续追踪可确认的一侧，标出歧义。
- [x] **VCS、Verdi 与桌面验收。** 原生报告在 5 ns 的基准值 `0` 同时对应槽前值和第 2 次变化。后台选槽前值时不含基准侧的同 tick 回落证据。选第 2 次变化时，`intermediate` 和 `drive` 各有一条对应的基准侧回落证据。第 1 次变化的值为 `1`，作为 `0` 的候选会被拒绝。VS Code 从双运行追踪入口选中第 2 次变化，显示两级上游并把双方游标定位到 5 ns。

类型检查与 Workbench 构建通过。Node 回归 200 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-nce-event-choice.TUjcTu`，包括 `pulse.nce`、`results.jsonl`、`second-change-selected.png`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 105

- [x] **原生执行组合触发。** 按附录 D 第 1978–1981 页导入同一侧的 `-clock` 或 `-cycle` 与 `-when`，以及两侧使用不同触发类型的规则。比较工程保留规则路径和两侧波形绑定。VS Code 与 MCP 调用配置的 Verdi nCompare，读取原生值差异、稳定性和 `533` 报告，并提供波形跳转。
- [x] **工具与桌面验收。** 34 条时钟、周期、条件和错相对照规则在保存重开后得到与直接运行 Verdi 相同的记录。额外复跑 OpenTitan 仲裁 `360–390 ns` 的带条件时钟规则，两端均无差异。VS Code 打开 VCS 的组合规则，显示 19–27 ns 的值差异及 49–60 ns 的待测侧 `533`。点击值差异后，双方游标均到 19 ns。
- [ ] **独立计算。** 同步 strobe 的独立计算见批次 110 和 111。非同步门控、部分周期边界、错相、稳定性和 `533` 仍待对齐。双运行上游比较见批次 106。

类型检查与 Workbench 构建通过。Node 回归 201 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-ncr-gated.82MFB7`，包括 `oracle-summary.txt`、`verify.log`、`titan.nce`、`titan-workbench.jsonl`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 106

- [x] **组合触发的双运行上游比较。** 从 `.ncr`、已保存的比较工程或原生 `.nce` 启动。与选中差异核对来源规则的原生选项和差异记录，然后给每个上游信号对独立重放相同的触发设置与时间窗口。报告保留两侧原始差异区间。早于区间但在起点仍生效的上游变化，需要波形最后一次变化确认。
- [x] **VCS、Verdi 与 VS Code 验收。** 真实 VCS 和 KDB 样本中，`q`、`intermediate` 和 `drive` 分别独立比较均得到 19–27 ns 的原生差异。上游报告复核到基准 17 ns 的 `0` 与待测 8 ns 的 `1` 一直持有到 19 ns。把两个信号对放在同一原生规则会出现零宽度差异，并且换序会切换信号。VS Code 从原生报告选择上游信号后，两侧游标均在 19 ns。
- [ ] **余项。** 此入口仍使用 Verdi 计算上游差异。OpenTitan 和 Nova 的上游验收见批次 107。独立引擎的组合触发语义仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 202 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-fanin.hKQVdv`，包括 `gated.nce`、`upstream.nce`、`drive.nce`、`upstream-two.nce`、`desktop-ready.json` 和 `node.log`。

### 长期对齐批次 107

- [x] **OpenTitan 组合触发验收。** 对实际 VCS 仲裁波形和两份 RTL/KDB，复核 8 条原生 Verdi 规则。3 条存在差异，分别覆盖 370–375 ns、371–374 ns 和 371–375 ns。三条均从 `atomic_req_ready_o` 追到 `selected_hart[0:0]`。延时周期和时钟 setup 两个用例均验证待测侧在 370 ns 发生的变化持续到 371 ns。
- [x] **Nova 组合触发验收。** 用 Nova FPnew RTL、VCS 双标签测试和 KDB，Verdi 对原生 FSDB 和同工况的 VCD 转换 FSDB 都得到 65–69 ns、71–75 ns 和 70–73 ns 三个输出差异区间。转换后的波形含两层 38 位仲裁向量，Workbench 从 `result_o` 追到 `arbiter_output` 和 `i_arbiter.data_o`。晚于 65 ns 的两个观察区间均验证双方的仲裁值从 65 ns 持续到区间起点。
- [x] **原生 FSDB 结构体字段。** 保留 SDK 提供的结构体层级，按完整路径识别两个仲裁层各自的 `result` 和嵌套的 `status.NV`。从 Nova 原生 FSDB 读取两层的 `result`，均与 65 ns 处基准的 `40400000` 及待测的 `40800000` 一致。
- [ ] **原生 FSDB 结构体上游追踪。** 已观测字段的时序追踪及报告起点采样见批次 108。完整 packed 向量的转储历史见批次 109。对本版 nCompare 试了 5 种带位宽的成员路径，均得到无法找到信号的警告。

类型检查、Workbench 构建和 Verdi SDK 后端构建通过。Node 回归 205 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-titan-nova.VoGsKe`，包括 OpenTitan 各规则的 `rule.nce` 和 `trace.jsonl`，以及 `nova/converted-trace.jsonl`、`nova/sdk-tree.log`、`nova/scoped.jsonl`、`nova/field-probe` 和 `node-native.log`。

### 长期对齐批次 108

- [x] **原生 FSDB 字段的 RTL 时序追踪。** 从 VCS KDB 读取 elaboration 后的 packed struct 成员顺序和位宽，支持本批 Nova 的嵌套结构体和类型参数。将实际转储的成员和已绑定 RTL 声明核对后接入时序图。沿无转换端口连接验证成员布局一致后，可跨实例继续追踪。Nova 的 `result_o` 依次追到 `arbiter_output.result` 和 `i_arbiter.data_o.result`，图中保留同 tick 的顺序不确定性。
- [x] **原生报告的字段采样。** 本版 nCompare 无法解析上游成员时，在原生 `510` 报告两侧区间起点读取字段值，核对两侧 RTL 追踪事件和字段保持时间。Nova 的三个组合触发用例分别在 65、70 和 71 ns 验证两层字段的值差异，后二者均回溯至 65 ns 的事件。结果标记为起点采样，保留 nCompare 警告和原生输出区间。真实 VS Code 扩展宿主复核了 65 ns 用例。
- [ ] **余项。** 同 tick 结构体聚合向量的转储顺序见批次 109。原生字段的完整比较区间和独立引擎的组合触发语义仍待对齐。

类型检查、Workbench 构建和 Verdi SDK 后端构建通过。Node 回归 206 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-titan-nova.VoGsKe/nova`，包括 `layout.jsonl`、`struct.jsonl`、`struct-comp.jsonl`、`desktop-ready.json` 和 `struct-regression.log`。

### 长期对齐批次 109

- [x] **原生 FSDB packed struct 向量。** 在时序追踪中用已核对的 KDB 布局把 FSDB 成员放到声明对应的位段。读取器按需提供同 tick 的 SDK 序号。只有成员记录具有唯一序号且与各自的记录顺序一致时，才合并为有序变化。缺失成员按位段标记覆盖缺口，缺少可核对序号的多成员变化保留槽末值并把中间顺序标为未知。
- [x] **Nova 原生 VCS 与 Verdi 导出验收。** 两次运行的两个仲裁层都是 38 位。65 ns 各恢复 13 条成员变化形成的向量记录，与 Verdi `fsdb2vcd -sv -seq` 导出的成员顺序逐条一致。关闭 delta 转储后，两层均正确恢复槽末向量，跨成员顺序标为未知。
- [ ] **余项。** 恢复出的中间向量表示 FSDB 成员写入顺序。还需独立的仿真器证据定位 HDL 的整结构赋值边界。完整差异区间的组合触发计算仍待对齐。

类型检查、Workbench 构建、Verdi SDK 后端构建及无 SDK 的 Cargo 检查通过。Node 回归 207 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-fsdb-struct-order.WvZbPK`，包括 `native.log`、`export-check.log`、`nova-aggregate.jsonl`、`candidate-aggregate.jsonl`、`slot-aggregate.jsonl` 和 `node.log`。

### 长期对齐批次 110

- [x] **同步组合触发的独立计算。** 当两侧周期或时钟 strobe 对齐且条件在所选窗口内持续为真时，Workbench 按各窗口内的数据变化计算差异。周期相位从所选窗口起点建立。时钟 strobe 使用 setup 和 hold 区间，零宽区间不输出值差异。支持跨 strobe 合并持续到比较末尾的差异，并按实测处理数据发生过变化的纯 setup 窗口。MCP 的 `wave_compare` 可使用 `engine: "workbench"` 执行原始规则。
- [x] **真实波形对照。** 65 条 Verdi 对照中，独立引擎执行的 47 条对照逐项匹配值差异区间和两侧值。其中包含 OpenTitan 的三条仲裁正例以及 Nova FPnew 的三条正例。另用原始 VCS VCD 和独立波形读取器复核六条正例，均得到与对应 `.nce` 一致的区间和值。
- [ ] **余项。** 对照中有 18 条涉及条件切换或错相，用原生 nCompare 执行。独立引擎仍需覆盖这些规则、混合触发、带时移和毛刺的规则，以及组合触发下的稳定性和 `533`。

类型检查与 Workbench 构建通过。Node 回归 208 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-independent.hATUuh`，包括 `verify.log`、`vcd.log`、`compare.jsonl` 和 `node.log`。

### 长期对齐批次 111

- [x] **相同条件历史下的同步组合触发。** 独立引擎允许两侧条件同时切换。时钟规则要求采样点处条件有效，并按该段条件裁剪 setup 和 hold。周期规则直接取周期窗与条件区间的交集。纯 setup 用例跟踪条件有效期间匹配状态的改变，以及后续使能区间的采样边界。
- [x] **对照验收。** 259 组规则中，独立引擎执行的 235 组与 Verdi 的差异区间、两侧值及稳定性和耗尽记录数一致。另将同一个条件切换测试台分别跑在 VCS 和 Verilator 5.054，使用 VCS 原生 FSDB 与 Verilator VCD，各四组规则均匹配 VCS FSDB 的 Verdi 报告。
- [ ] **余项。** 24 组超出当前独立计算范围。多次使能伴随数据变化的周期规则可复现原生提前报告起点及 `533`，即使两侧条件历史相同。独立引擎会给出覆盖问题。错相、非同步条件及其原生诊断仍需对齐。

类型检查与 Workbench 构建通过。Node 回归 209 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-toggle.jJyp05`，包括 `pulses.log`、`edge.log`、`verify-final.log`、`vcd.log`、`simulator/vcs-compared.log`、`simulator/verilator-compared.log` 和 `node.log`。

### 长期对齐批次 112

- [x] **首次使能内收敛的周期比较。** 当输入都在首次使能结束前完成变化、并在此后保持匹配时，独立引擎继续计算多个使能区间的周期规则。测试覆盖多次数据变化、首次使能内跨多个 strobe，以及基准和待测互换。
- [x] **负宽度原生报告。** Verdi 可输出起点晚于终点的 `510`。比较页标明负宽度并保留原始时间，跳转按两个端点的包络计算可视区间。真实 VS Code 打开 `gap-t42/rule.nce` 的 41 ns 起点和 −12 ns 宽度记录，双方游标均在 41 ns，视窗均覆盖 15–55 ns。
- [ ] **周期边界与 533。** 比较了 285 组规则，独立引擎执行的 172 组与 Verdi 记录一致。其余 113 组继续保留覆盖缺口。附加探针确认相同条件波形也可产生单侧 `533`，例如数据在第一个使能下降沿 18 ns 收敛时，报告可将耗尽起点列在后续使能的 31 ns。改变两侧角色时，相关单侧记录也可能变化，仍需核对完整算法。

类型检查与 Workbench 构建通过。Node 回归 211 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-cycle-boundary.TmXnPF`，包括 `first.log`、`mult.log`、`probe.log`、`exhausted.log`、`verify.log`、`desktop/desktop-ready.json` 和 `node.log`。

### 长期对齐批次 113

- [x] **条件错相但有效 strobe 相同。** 独立引擎分别计算两侧条件有效区间，并核对两侧实际参与比较的采样点与时间窗。条件波形的边沿可以不同，例如两次 strobe 之间增加一段关闭区间。数据变化用例仍能恢复原生差异区间。
- [x] **单侧无有效采样的 533。** 对时序同步的周期或时钟规则，捕获整段没有有效采样的一侧。周期规则使用该侧最后一次使能的起点，条件始终未使能时使用比较起点。时钟规则使用窗口内最后一个时钟采样点。保留归属侧、原波形 tick 和比较结束时间。
- [x] **Verdi、VCS 与 Verilator 对照。** 新增矩阵 210 组，独立执行的 162 组与 Verdi 的差异区间、值和 `533` 归属及时间一致。另用 VCS 原生 FSDB 和 Verilator VCD 分别比较四条时钟或周期规则，基准、待测两侧的 `533` 均与原生报告一致。
- [ ] **余项。** 两侧都存在有效采样但参与比较的 strobe 不同、周期在对侧最后有效 strobe 之后才使能，以及此前发现的单侧数据变化导致的 `533` 和负宽度，仍需对齐。新增矩阵保留 48 组覆盖缺口。

类型检查与 Workbench 构建通过。Node 回归 212 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-phase.rQkMhb`，包括 `corrected.log`、`exhaust.log`、`dynamic.log`、`verify.log`、`simulator/vcs-compared.log`、`simulator/verilator-compared.log` 和 `node.log`。

### 长期对齐批次 114

- [x] **数据保持稳定时的部分 strobe 和耗尽。** 在两侧时序同步、各有一个有效条件区间的用例中，独立引擎支持共享起始 strobe 并提前耗尽的规则，以及部分错开的区间。保留 Verdi 报告的正、零和负宽度，并按采样数量判断 `533` 归属。两侧值相同时仍报告可确认的 `533`。
- [x] **对照验收。** 新矩阵 220 组，独立执行的 166 组与 Verdi 差异区间、值和 `533` 一致。批次 113 的矩阵复跑后，匹配数从 162 增至 194。VCS 原生 FSDB 和 Verilator VCD 各复核六组，包括同值耗尽及 47 ns 起点、−18 ns 宽度的 `510`。
- [ ] **余项。** 新矩阵仍有 54 组覆盖缺口。数据变化时两侧 strobe 不同、周期窗结束与使能起点重合、部分错相周期规则及多段使能的归属仍待对齐。

类型检查与 Workbench 构建通过。Node 回归 213 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-partial.dUWGxE`，包括 `verify.log`、`previous.log`、`simulator/native.log`、`simulator/vcs-compared.log`、`simulator/verilator-compared.log` 和 `node.log`。

### 长期对齐批次 115

- [x] **稳定数据下的单段使能错相。** 独立引擎支持一侧较晚进入有效 strobe、且双方有效采样数量不同的更多周期规则。基准和待测的采样顺序决定差异是合并还是分段，并可产生原生带符号的终点。等量采样错开一个 strobe 的已验证规则也保留分段和负宽度记录。双方的采样数量不同时，仍按对应原波形时间输出 `533`。
- [x] **对照验收。** 新矩阵 248 组，独立执行的 216 组与 Verdi 一致。历史两个矩阵复跑后，220 组中的匹配从 166 增至 204，210 组中的匹配从 194 增至 202。真实 VCS 原生 FSDB 和 Verilator VCD 各复核 12 条规则。交换运行方向后，周期用例从 27–39 ns 改为 27–29 ns，并交换 `533` 归属。
- [ ] **余项。** 多个前置 strobe 错开、周期窗口末端与使能边沿相碰、多条件区间和错相时的数据变化仍有覆盖缺口。新矩阵保留 32 组。

类型检查与 Workbench 构建通过。Node 回归 214 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-suffix.j8fAQg`，包括 `verify.log`、`previous.log`、`phase.log`、`always.log`、`simulator/vcs-compared.log`、`simulator/verilator-compared.log` 和 `node.log`。

### 长期对齐批次 116

- [x] **两侧有效采样等量时的多 strobe 错相。** 稳定数据、单段使能与相同物理 strobe 下，支持两侧错开 1–3 个 strobe 的更多比较形态。保留 Verdi 的方向性分段、同起点的有符号区间及零宽采样规则。有效 strobe 数量相同时，报告不增加 `533`。
- [x] **对照验收。** Verdi T-2022.06-SP2 的 72 条等量错相规则和 96 条使能边沿变化规则全部一致。实际 VCS FSDB 与 Verilator 5.054 VCD 各 36 条规则，逐条对齐 VCS FSDB 的原生 nCompare 报告。三个历史矩阵分别复核为 230/248、204/220 和 202/210，其余用例仍由覆盖诊断标明。
- [ ] **余项。** 更大的 strobe 位移、周期窗末端恰遇使能开启、错相时的数据变化和多段使能仍待补齐。当前验收覆盖夹具及三个现有矩阵，OpenTitan/Nova 的更多错相场景待补验。

类型检查与构建通过。Node 回归 215 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-gated-offset-count.5WtbIp`，包括 `verify.log`、`gate-edges/verify.log`、`simulator/vcs-compared.log`、`simulator/verilator-compared.log` 和 `node.log`。

### 长期对齐批次 117

- [x] **周期窗末端与使能边沿重合。** 对齐手册附录 D 的组合周期与条件触发，补齐单段使能、稳定数据、同步周期窗且错开最多三个 strobe 的零宽边界。使能在周期窗末端开启时，原生迭代器仍会计入该采样。同一批比较也核对了使能在后续周期窗起点关闭的零宽采样。独立引擎保留 `510` 的方向性分段、零宽与负宽记录，并按实际耗尽一侧生成 `533`。
- [x] **对照验收。** 163 条基础规则和 112 条窄窗口及更长使能规则与 Verdi T-2022.06-SP2 一致。实际 VCS FSDB 和 Verilator 5.054 VCD 各通过 18 条规则的原生报告对照。复用实际 OpenTitan 仲裁和 Nova 双标签测试的 FSDB，将周期窗末端放在复位释放前 1 ns、同刻和后 1 ns，六条规则均一致。边界对照中的差异为 OpenTitan 372–375 ns 和 Nova 67–70 ns。两者均拒绝 10 ns 周期内使用 8 ns 延迟加 3 ns 宽度的规则，原生返回 `101`。
- [ ] **余项。** 保留错相时的数据变化、多段使能、仅在下降沿擦过周期窗的独立路径以及更大错相。历史 248、220 和 210 组分别匹配 232、206 和 202 组，其余场景继续保留诊断。

类型检查与构建通过。集中 Node 回归 216 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-touch.OBItX2`，包括 `main-final.log`、`more-final.log`、`vcs.log`、`verilator.log`、`soc/verify.log`、`soc/overrun` 和 `node.log`。

### 长期对齐批次 118

- [x] **使能下降沿恰逢周期窗起点。** 独立引擎处理只有下降沿零宽采样的情况，并在共用周期窗时按原生报告保留差异终点。数据的下一次变化即使在比较时间窗外，也能决定是否延伸差异。错相的稳定数据保留基准与待测各自的有符号区间和 `533` 归属。
- [x] **对照验收。** 151 条稳定数据规则全部一致。116 条带数据变化的规则中，52 条一致，64 条在关闭时或之后仍有变化，独立引擎给出明确的覆盖诊断。实际 VCS FSDB 和 Verilator VCD 各 22 条规则一致。真实 OpenTitan/Nova 波形的两个精确关闭边界均一致，分别报告 370–372 ns 和 65–67 ns。
- [ ] **余项。** 关闭时和关闭后仍在比较窗内的数据变化可能改变 `533` 归属和已打开的 `510`。附加的 36 条 Verdi 探针覆盖一侧在关闭前变化、另一侧在关闭后变化和两侧互换，原生在这些用例中只报告第一个正宽周期窗内的差异。多段使能、错相时的数据变化和更大错相也待补齐。真实工程的六条边沿附近规则中有一条 OpenTitan 的非重合规则仍有差异，Verdi 报 370–371 ns，Workbench 报 370–375 ns。

类型检查与构建通过。集中 Node 回归 217 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-fall.RpTtbN`，包括各矩阵的 `checked.log`、`changing/mixed/probes.log`、`soc/final.log` 和 `node-final.log`。

### 长期对齐批次 119

- [x] **关闭采样期间的数据变化与耗尽。** 周期窗对齐且使能在同一个采样起点关闭时，独立引擎根据双方待处理数据变化决定何时结束比较。保留原生报告中的 `510` 区间和 `533` 归属，包括变化恰逢关闭、双方关闭后仍有变化，以及变化超过所选比较窗时的边界行为。
- [x] **对照验收。** 批次 118 的 116 条动态规则和附加 36 条规则全部一致，151 条稳定数据规则复跑通过。另有 204 条关闭与比较窗边界规则全部一致。实际 VCS FSDB 和 Verilator VCD 各 12 条规则一致，延长真实 OpenTitan/Nova 比较窗并交换两侧的八条规则均一致。
- [ ] **余项。** 继续核对不在采样边界关闭的条件、多段使能、两侧错相时的数据变化和更大的采样错位。OpenTitan 相邻用例的差异仍为原生 370–371 ns、Workbench 370–375 ns。

类型检查与构建通过。集中 Node 回归 217 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-exhaustion.ZUSsWa`，包括 `final.log`、`single-final.log`、`pairs-final.log`、`mixed-final.log`、`vcs.log`、`verilator.log`、`soc-extended.log`、`soc-final.log` 和 `node.log`。

### 长期对齐批次 120

- [x] **使能关闭与周期起点错开。** 对于共享的单段使能和对齐的周期窗，独立引擎按关闭后的待处理变化确定 `510` 的终点和 `533` 的归属。覆盖差异在首个有效窗内开始、变化落在比较窗之后以及末尾周期窗被使能下降沿裁剪的用例。
- [x] **对照验收。** 192 条关闭边界规则和 120 条周期窗内首次变化规则全部与 Verdi 一致。VCS FSDB 和 Verilator VCD 各通过 12 条规则，批次 119 的 204 条零宽关闭规则复跑通过。OpenTitan 原先多报 4 ns 的用例现与 Verdi 同为 370–371 ns，OpenTitan 和 Nova 的六条相邻对照全部一致。
- [ ] **余项。** 多段使能、两侧错相时的数据变化和更大的采样错位仍待补齐。

类型检查与构建通过。集中 Node 回归 217 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-interior.JiAHgY`，包括 `final.log`、`interior-final.log`、`closing-final.log`、`soc-final.log`、`vcs.log`、`verilator.log` 和 `node.log`。

### 长期对齐批次 121

- [x] **共享多段使能中的间隙变化。** 对齐两侧共用周期采样和使能历史、仅一侧在关闭间隙内发生一次变化的常见比较。覆盖差异在间隙中消失或出现、基准与待测互换，以及使能在周期窗末端重新开启时的零宽和负宽记录。
- [x] **对照验收。** 三组矩阵共 309 条规则通过。附加的 132 条短时间窗和裁剪规则中，独立引擎支持的 36 条全部通过。VCS FSDB 和 Verilator VCD 分别通过 20 条规则。历史 285 条规则中的匹配数从 172 条提高到 214 条。
- [ ] **余项。** 八条实际 OpenTitan/Nova 规则在选定比较窗外还有数据变化，且 Verdi 会改变 `533` 归属，当前独立引擎标明这项缺口。附加矩阵另有 96 条多次变化或窗外变化规则仍需原生引擎。不同步的使能和采样也待补齐。

类型检查与构建通过。集中 Node 回归 218 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-multi.hlv5O3`，包括 `matrix-last.log`、`grid-retained-last.log`、`onset-retained-last.log`、`history-final-last.log`、`soc-retained.log`、`clipped-last.log`、`short-check-last.log` 和 `node-last.log`。

### 长期对齐批次 122

- [x] **比较窗外的转储变化与 `533`。** 对于共享多段使能，若所选数据在窗内保持稳定的一侧在窗外且使能再次开启前有原始转储变化，独立引擎复现原生报告的耗尽归属和起点。位切片比较保留所属总线记录的变化证据。实际 OpenTitan 和 Nova 的八条规则全部一致。导出全程及截取局部后重新生成 FSDB 的 16 条对照也全部一致。
- [x] **对照验收。** 新增三组矩阵共 232 条规则，独立引擎覆盖的 138 条全部一致。VCS FSDB 与 Verilator VCD 各跑 12 条，分别匹配 10 条。既有的 144 条间隙矩阵和 72 条变化起点矩阵全部复跑通过。
- [ ] **余项。** 94 条矩阵规则仍需原生引擎，包含窗外数据变化到达前已重新开启使能、以及窗内存在多次可见变化的情形。VCS 与 Verilator 各余两条，均在重新使能后才出现窗外数据变化。

类型检查与构建通过。集中 Node 回归 218 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-window-tail.qV3p9R`，包括 `soc-last.log`、`projected-last.log`、`matrix-last.log`、`edge-last.log`、`gate-last.log`、`vcs.log`、`verilator.log` 和 `node.log`。

### 长期对齐批次 123

- [x] **窗外重新使能与窗内重新收敛。** 独立引擎按窗外数据变化时的使能状态选择 `533` 归属，并在重开的使能段保留原生负宽记录。两侧在关闭间隙先后变化并收敛时，按重新使能边界和周期相位确定是否保留差异。
- [x] **对照验收。** 批次 122 的 232 条规则全部一致。另有 49 条窗外重新使能规则和 60 条跨周期重收敛规则全部一致。VCS FSDB 和 Verilator VCD 各通过 22 条，OpenTitan 和 Nova 的八条规则再次通过。
- [ ] **余项。** 本批覆盖共享的多段使能和对齐采样。任意多次窗内变化、不同步使能和更大的采样错位仍需核对。

类型检查与构建通过。集中 Node 回归 219 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-resume.7aDbm6`，包括 `matrix-final.log`、`edge-final.log`、`gate-final.log`、`resume-final.log`、`wide-final.log`、`soc-final.log`、VCS 和 Verilator 对照日志以及 `node-final.log`。

### 长期对齐批次 124

- [x] **使能间隙中的单侧脉冲。** 条件历史和周期采样对齐时，支持一侧在关闭间隙变化并在稍后返回初值的场景，另一侧保持稳定。通过实际返回时刻的使能状态和比较窗边界决定保留哪些 `510` 区间。交换基准和待测后保留相应的负宽差异和 `533` 归属。
- [x] **对照验收。** 正向和反向的两个裁剪矩阵各 108 条，各有 81 条与 Verdi 一致。附加的 22 条脉冲返回时序和 24 条短窗口规则全部一致。VCS FSDB 和 Verilator VCD 各通过 14 条，OpenTitan 和 Nova 的八条窗外变化规则再次通过。
- [ ] **余项。** 两个裁剪矩阵各剩 27 条待对齐，涉及脉冲在使能段内开始，以及先消除差异后在使能段内恢复差异。更多次的有效转换和两侧不同步使能也待核对。

类型检查与构建通过。集中 Node 回归 220 项通过，159 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-pulse.KsaHgp`，包括 `truncated-checked.log`、`reverse-checked.log`、`forward-checked.log`、`short-checked.log`、`soc-checked.log`、VCS 和 Verilator 对照日志以及 `node-final.log`。

### 长期对齐批次 125

- [x] **使能重新打开后的单侧跳变。** 两侧条件与周期采样对齐且另一侧保持稳定时，支持信号在第二个使能段内跳变并保持新值，或再跳变回初值。按跳变与采样窗口的相对位置保留或合并差异，并根据范围外返回事件更新 `533`。初始不一致且在间隙中短暂变为一致时，恢复不一致后的报告也按基准侧和待测侧各自的采样推进规则处理。
- [x] **复验原有规则。** 批次 124 的两个 108 条裁剪矩阵全部与 Verdi 一致。另有 252 条间隙内暂时一致的用例覆盖恢复点在使能起点、采样窗口内和选定范围外的情况，全部一致。VCS 原生 FSDB 和 Verilator VCD 各通过 20 条。
- [x] **扩展对照。** 三种周期、相位和宽度组合的 1,924 条用例与原生 nCompare 一致，覆盖两侧互换、采样起点和终点、使能关闭后返回，以及裁剪范围之外的返回。真实 OpenTitan 和 Nova 波形的同步触发与仲裁差异回归通过。
- [ ] **剩余范围。** 单侧三次以上转换、多个已打开使能段中的跳变、两侧都变化或使能不同步时的周期采样仍需核对。

类型检查与构建通过。集中 Node 回归 208 项通过，172 项按夹具配置跳过。使用本机 Verdi SDK 读者运行原生 FSDB 对照。证据位于 `/tmp/ww-cycle-active.A4jw3T`，包括 `native-matrix.log`、`matrix-final.log`、`gap-restore/final.log`、`truncated-final2.log`、`reverse-final2.log`、`vcs-final2.log`、`verilator-final2.log` 和 `node-final.log`。

### 长期对齐批次 126

- [x] **同一使能段内的多次单侧跳变。** 两侧共用使能和周期采样，另一侧保持稳定时，支持重新使能后在两个值之间连续转换。按每次差异开始、结束和采样点的位置报告区间。一次未覆盖到采样点的脉冲可能推进原生比较，再遇到选定范围外的跳变时，仍会留下后续采样区间或 `533`。
- [x] **原生对照。** 两段使能矩阵的 372 条用例与本机 nCompare 一致，另有 84 条涉及更早的使能段或使能间隙，仍需处理。追加的 42 条未采样脉冲与范围外跳变用例全部一致。重新编译生成的 VCS FSDB 和 Verilator VCD 各通过 32 条。
- [ ] **跨使能段比较。** 三段使能矩阵共 300 条，68 条一致，216 条仍需原生引擎，16 条存在差异。已复现的问题集中在比较范围截止于第二个使能段、首次数据变化落在窗外间隙或第三个使能段时，涉及窗外使能打开处的负宽差异和 `533` 归属。两侧都变化及使能不同步的周期采样规则继续跟踪。

批次 125 的 1,924 条周期比较和 252 条差异恢复规则复验通过。OpenTitan 和 Nova 的真实波形回归通过。类型检查与构建通过，集中 Node 回归 209 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-multiedge.nP6p4i`，包含输入和原始 nCompare 报告、`two-phase-final.log`、`pending/verify-final.log`、`three-final.log`、批次 125 复验日志、VCS 和 Verilator 对照日志及 `node-final.log`。

### 长期对齐批次 127

- [x] **比较结束后的使能重开。** 两侧在选定范围内保持稳定且使能同步时，检查单侧在范围外的首次跳变。跳变落在范围外重新打开的使能段内时，保留原生报告使用的旧采样端点和负宽区间。跳变落在关闭期间时，按初始值是否一致确定 `533` 归属，保留对应侧仍有证据的采样区间。
- [x] **原生对照。** 批次 126 的 16 条已知差异全部修复。四种使能和相位组合的 976 条补充规则全部与本机 nCompare 一致，覆盖第一次使能结束恰逢采样起点、范围结束处的零宽采样及调换基准侧。重新编译生成的 VCS FSDB 与 Verilator VCD 各通过 16 条。
- [ ] **跨使能段比较。** 前次 300 条三段使能规则中，仍有 216 条单侧变化用例需要原生引擎。两侧都变化及使能不同步的规则仍需独立核对。

批次 125 和 126 中已对齐的 2,590 条周期比较规则复验通过。真实 OpenTitan 和 Nova 波形复验通过。类型检查与构建通过，集中 Node 回归 210 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-reopen.kTKTlG`，包含原始 nCompare 报告、`matrix-final.log`、`prior-three-final.log`、VCS 和 Verilator 对照及 Node 回归日志。

### 长期对齐批次 128

- [x] **最后一段使能内的单侧变化。** 两侧共享周期采样和使能，且第一次跳变发生在至少第三个使能段内时，按既有采样保留负宽区间、后续差异和 `533`。使能恰好在采样窗口结束处开启时，分别按基准侧与待测侧推进采样。选定末端发生的跳变按实际使能状态处理。
- [x] **原生对照。** 三段及四段使能的 496 条补充规则与本机 nCompare 一致。VCS FSDB 和 Verilator VCD 各通过 24 条。前次 300 条三段使能矩阵增加 32 条匹配，共 116 条匹配。
- [ ] **跨使能段比较。** 同一矩阵仍有 184 条需要原生引擎。继续核对从较早的使能段或使能间隙进入后续使能段的变化，以及双侧变化与使能不同步。

批次 125 至 127 的三份矩阵共 3,272 条已对齐规则复验通过。OpenTitan 和 Nova 的真实波形回归通过。类型检查与构建通过，集中 Node 回归 211 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-finalgate.ceTXCH`，包括原始 nCompare 报告、`matrix-final.log`、`prior-final.log`、VCS、Verilator 及 Node 回归日志。

### 长期对齐批次 129

- [x] **单侧变化跨使能段的周期比较。** 两侧共享周期采样与使能，首次跳变在中间使能段时，支持跨越后续关闭与重开的差异，保留原生报告使用的前一段端点、负宽区间及 `533`。同时覆盖选定范围外的后续跳变对既有比较区间的影响。
- [x] **原生对照。** 三段与四段使能的 1,132 条规则全部与本机 nCompare 一致。VCS FSDB 与 Verilator VCD 各通过 24 条。原三段使能矩阵新增 88 条匹配，合计 204 条匹配。
- [ ] **其余触发条件。** 原三段使能矩阵中仍有 96 条依赖原生引擎。关闭期间发生的数据跳变、双侧变化和使能不同步仍需核对。

批次 127 与 128 共 1,472 条规则复验通过。真实 OpenTitan 和 Nova 波形回归通过。类型检查与构建通过，集中 Node 回归 212 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-cross.XekbpZ`，包含输入、原始 nCompare 报告、`matrix-checked.log`、`prior-checked.log`、VCS、Verilator 和集中 Node 回归日志。

### 长期对齐批次 130

- [x] **最后一个使能间隙内的单侧变化。** 数据先在打开的使能段内变化，再在最后一个关闭间隙内跳变时，按基准侧与待测侧各自的推进规则报告使能重开后的差异。覆盖负宽区间、不同的终点裁剪及 `533`。
- [x] **原生对照。** 原三段使能矩阵新增 32 条匹配，累计 236 条匹配，另有 64 条仍依赖原生引擎。补充矩阵共 536 条，530 条与本机 nCompare 一致。VCS FSDB 与 Verilator VCD 各通过 20 条。
- [ ] **其余边界。** 补充矩阵中有 6 条差异，均在所选时间窗结束后才发生最后一个使能间隙内的跳变。首次变化位于关闭间隙、多次跨间隙变化、双侧变化及使能不同步继续核对。

批次 129 的 1,132 条规则和真实 OpenTitan/Nova 波形复验通过。类型检查与构建通过，集中 Node 回归 213 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-gap.Ew9C1Q`，包含输入、原始 nCompare 报告、`matrix-final.log`、`prior-final.log`、VCS、Verilator 和集中 Node 回归日志。

### 长期对齐批次 131

- [x] **跨越比较窗末端的单侧跳变。** 首次变化位于选定末端、末端没有下一采样点或恰好遇到采样点时，结合实际使能状态报告差异区间和 `533`。首次变化在窗外且仍位于当前使能段时，初始不一致区间按各段采样端点分别保留。
- [x] **原生对照。** 修复第 130 批补充矩阵中的 6 条差异，536 条全部与本机 nCompare 一致。三种使能和相位组合的 688 条新增边界用例全部一致。VCS FSDB 和 Verilator VCD 各通过 16 条。
- [ ] **其余边界。** 原三段使能矩阵仍有 64 条需要原生引擎，涉及首次变化出现在关闭间隙或多次跨间隙变化。双侧变化及使能不同步继续核对。

批次 125 和 127 的 2,900 条规则及真实 OpenTitan/Nova 波形复验通过。类型检查与构建通过，集中 Node 回归 214 项通过，172 项按夹具配置跳过。证据位于 `/tmp/ww-cycle-cutoff.QbEMcZ`，包括原始 nCompare 报告、`matrix-final.log`、`prior-final.log`、VCS、Verilator 和集中 Node 回归日志。

### 长期对齐批次 132

- [x] **首次变化位于最后一个关闭间隙。** 三段及以上同步使能中，首次变化发生在最后一个关闭间隙且后续还有多次跳变时，按原生比较保留更早采样的端点和 `533`。基准侧按各自采样点上的失配状态前进，待测侧保留使能刚打开时对应的早期端点。保留对照中出现的负宽区间。
- [x] **原生对照。** 两种三段使能和相位组合共 376 条用例全部一致。VCS FSDB 和 Verilator VCD 各通过 20 条。原三段矩阵新增 16 条匹配，累计 252 条。
- [ ] **早期间隙与双侧变化。** 原三段矩阵仍有 48 条依赖原生引擎。另已生成 96 条两段使能的首次间隙跳变原生规则，待对齐其端点推进。双侧变化及使能不同步继续核对。

批次 130 和 131 的 1,224 条规则及真实 OpenTitan/Nova 波形复验通过。类型检查与构建通过，集中 Node 回归 215 项通过，172 项按配置跳过。证据位于 `/tmp/ww-cycle-initial-gap.pg6doF`，包含原始 nCompare 报告、`matrix-next.log`、`prior-next.log`、VCS、Verilator 和集中 Node 回归日志。

### 长期对齐批次 133

- [x] **两段使能中的首次间隙跳变。** 首次变化发生在关闭间隙、随后又多次变化时，基准侧按采样点上的失配推进，待测侧保留使能开端与后续区间。使能恰在采样窗口结束时重开会保留零宽区间及其采样位置。
- [x] **原生对照。** 第 132 批留下的 96 条两段使能用例及三种使能与相位组合下的 400 条新增用例均与本机 nCompare 一致。VCS FSDB 和 Verilator VCD 各通过 20 条。
- [ ] **其余边界。** 原三段使能矩阵中有 12 条选定窗口只包含两段使能的用例也通过，累计 264 条。余下 36 条仍依赖原生引擎，涉及在较早关闭间隙首次变化后继续跨段。双侧变化及使能不同步继续核对。

批次 131 和 132 的 1,064 条规则及真实 OpenTitan/Nova 波形复验通过。类型检查与构建通过，集中 Node 回归 216 项通过，172 项按配置跳过。证据位于 `/tmp/ww-cycle-first-gap.Hdvroy`，包含原始 nCompare 报告、`matrix-check.log`、`prior-check.log`、`three-final.log`、VCS、Verilator 和集中 Node 回归日志。

### 长期对齐批次 134

- [x] **首次关闭间隙后的三段同步使能。** 双方使用相同的按拍触发及使能，且一侧数据稳定时，基准侧跨后续使能段继续推进采样。待测侧保留使能开启边界、前一段采样端点、后续有效区间和 `533` 的位置。
- [x] **原生对照。** 先前三段使能矩阵剩余的 36 条通过，累计 300 条。两种使能和相位组合下新增 468 条全部与本机 nCompare 一致。真实 VCS FSDB 和 Verilator VCD 各通过 20 条。批次 132、133 的 872 条用例复验通过。
- [ ] **更多使能段、双侧变化及使能不同步。** 四段使能的 64 条新用例继续使用原生引擎。原生结果可在后两段关闭间隙处分出多个失配区间，代表样例为 `four-19_28_38-i0-e100-c`。另核对了 552 条两侧数据均跳变的规则，56 条一致，440 条依赖原生引擎，56 条独立引擎的结果与原生不同。已复现双方跳变均在所选时间窗外时漏报 `533` 或误报区间，代表样例为 `three-49-i0--three-55-i0-e45` 和 `three-52-i0--three-58-i1-e45`。

真实 OpenTitan/Nova 的比较和上游追踪复验通过。集中 Node 回归 217 项通过、172 项按配置跳过。另单独通过四段使能的原生入口测试。类型检查及构建通过。证据位于 `/tmp/ww-cycle-earlier-gap.L65RAF`，包含 nCompare 原始报告、`matrix-final.log`、`prior-final.log`、`sim` 中的仿真日志、`four/check-final.log`、`both/check-final.log` 和 `node-final.log`。

### 长期对齐批次 135

- [x] **两侧首次跳变都在时间窗末端或窗外。** 对同步使能的按拍规则，追到两侧下一条记录并分别查询当时的使能。对照 nCompare 保留 `533` 的侧别和起点、从窗外使能开始的反序端点，以及变化恰在所选窗口结束时的分段结果。
- [x] **原生对照。** 批次 134 的 56 条结果差异均已对齐，原 552 条矩阵中 112 条由 Workbench 独立计算且与原生一致。新增三种使能时序的 391 条规则、52 条多次窗外跳变规则和 40 条窗口末端分段规则全部一致。真实 VCS FSDB 和 Verilator VCD 各通过 20 条。
- [ ] **两侧在窗口内变化。** 原矩阵还剩 440 条需要原生引擎，其中 428 条两侧均在窗口内跳变，12 条只有一侧在窗口内跳变。四段早期间隙和不同步使能仍待对齐。

此前 1,640 条单侧变化规则及真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 219 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-both-future.CalulJ`，包含 `both-final.log`、`final.log`、`repeats/final.log`、`split/final.log`、原生 `.nce`、VCS 和 Verilator 波形及 `node-final.log`。

### 长期对齐批次 136

- [x] **同步使能下两侧各跳变一次。** 对同一使能段内或同一关闭间隙的跳变，按 nCompare 记录可见的失配脉冲、跳变前后的失配值，以及后续使能段引用的早期采样端点。两侧在使能开启后、首个采样前先后跳变时保留开启到采样之间的区间。
- [x] **原生对照。** 新增 426 条同刻跳变用例全部一致。328 条有时差的用例中 304 条由 Workbench 独立计算且与原生一致。批次 134 的 552 条矩阵中，独立匹配由 112 条增至 416 条。真实 VCS FSDB 和 Verilator VCD 各通过 24 条。此前 391 条双侧窗外和 468 条单侧早期间隙规则复验通过。
- [ ] **跨使能边界。** 原矩阵还有 136 条依赖原生引擎。新增时差矩阵中有 24 条涉及跳变跨越关闭边界，也仍依赖原生。已生成 192 条跨段原生规则供后续核对，位于 `/tmp/ww-cycle-paired-transition.8FOO3w/across`。多次跳变和不同步使能继续核对。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 220 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-paired-transition.8FOO3w`，包含原生 `.nce`、`simultaneous-final.log`、`skew/final.log`、`baseline-final.log`、`sim` 下的波形和匹配结果以及 `node-final.log`。

### 长期对齐批次 137

- [x] **两侧各跳变一次并跨过同步使能边界。** 分别对齐先在关闭间隙跳变、另一侧在使能期间跳变的情况，两侧跨越使能关闭边界的情况，以及后一侧恰在窗口末端跳变的情况。报告保留 `533` 的侧别、失配的初值或末值，以及早期采样端点。
- [x] **原生对照。** 原 552 条双侧跳变规则全部由 Workbench 独立计算且与本机 nCompare 一致。另通过 192 条跨段规则、328 条时差规则、426 条同刻规则和 391 条窗末及窗外规则。真实 VCS FSDB 和 Verilator VCD 各通过 28 条。
- [ ] **其余组合。** 四段及以上、多次跳变和使能不同步仍需逐项对照。使用同一周期、相位和采样宽度，改变两侧使能的开启时刻或段数，生成了 480 条不同步规则。独立引擎已匹配 64 条，64 条返回需用原生引擎的诊断，352 条因采样窗口不同退出独立比较。规则和结果位于 `/tmp/ww-cycle-paired-crossing.DSZ7Gu/async`。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 221 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-paired-crossing.DSZ7Gu`，包括 `baseline-final.log`、`across-final.log`、`node-final.log`、其他比较日志及 `sim` 中的原始波形和 `.nce`。

### 长期对齐批次 138

- [x] **同一周期网格上的不同步使能。** 配对两侧共同的采样时刻，裁剪到两侧均使能的区间。保留原生报告中以零宽使能边界分段的失配，以及一侧尾部使能段耗尽时的 `533`。支持两侧保持稳定、两侧记录同刻同值变化，以及首个共同采样附近的单侧跳变。
- [x] **原生对照。** 原 480 条不同步规则中 190 条独立匹配，较上一批新增 126 条。新增 144 条稳定数据规则中 84 条独立匹配。真实 VCS FSDB 和 Verilator VCD 各通过 32 条，先前 552 条同步跳变规则复验通过。
- [ ] **异步缺采样与变化顺序。** 480 条原规则仍有 290 条依赖原生引擎，其中 208 条两侧各跳变一次、44 条单侧跳变、38 条两侧多次跳变。新增规则还有 60 条稳定数据用例包含整拍缺失或使能段无法按顺序配对，需继续核对。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 222 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-asynchronous.l7shIC`，包括 `baseline-final.log`、`held-final.log`、两种仿真波形和 nCompare 报告、`sync-final.log` 以及 `node-final.log`。

### 长期对齐批次 139

- [x] **稳定数据的缺拍和缺段。** 同一周期网格上，一侧缺少整拍或跳过整段使能时，保留由失配开始前的采样、恢复后的端点和 `533` 侧别。对齐恢复时出现的零宽及反序区间。
- [x] **原生对照。** 批次 138 的 144 条稳定数据规则全部独立匹配，本批新增匹配 60 条。新增 192 条稳定数据规则中 176 条独立匹配，VCS FSDB 和 Verilator VCD 各通过 32 条。此前 552 条同步跳变用例全部通过。原 480 条不同步跳变矩阵复验为 190 条独立匹配、290 条仍需原生引擎。
- [ ] **多个使能段连续缺拍。** 新矩阵仍有 16 条依赖原生引擎。另生成 96 条多段缺拍规则，其中 4 条独立匹配，92 条需原生引擎，见 `multiple/workbench.log`。跨多段缺拍时的端点推进、有数据跳变时的比较和四段及以上仍需覆盖。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 223 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-missing-strobes.CTix9z`，包括 `prior-next.log`、`new-next.log`、`sync-final.log`、`async-final.log`、`node-final.log`、VCS 与 Verilator 波形和原生 `.nce`。

### 长期对齐批次 140

- [x] **稳定数据在连续使能段缺拍。** 保留较早采样的失配端点，并在后续使能恢复时按两侧的推进方式报告失配。若耗尽侧的下一段使能恰在比较窗口末端打开，`533` 定位到该开启点。
- [x] **原生对照。** 批次 139 两组矩阵的 192 条和 96 条稳定数据规则全部独立匹配。新增另一套采样相位及宽度的 112 条也全部匹配。VCS FSDB 和 Verilator VCD 各通过 32 条。此前 144 条稳定数据规则和 552 条同步跳变规则复验通过。
- [ ] **四段及不同步跳变。** 已核对 80 条四段使能的稳定数据规则，其中 32 条独立匹配，48 条需原生引擎，见 `four/workbench.log`。原 480 条不同步矩阵仍有 290 条跳变用例依赖原生引擎。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 224 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-repeated-loss.14BBGY`，包括 `prior-next.log`、`multiple-next.log`、`phase-next.log`、VCS 和 Verilator 波形、原生 `.nce` 及 `node-final.log`。

### 长期对齐批次 141

- [x] **稳定数据在第四段使能恢复。** 在同一周期网格上延续参考侧的隔拍推进，能在第四段保留来自早先使能段的失配终点及相应的 `533`。覆盖第二段无共同采样和第四段只有一个共同采样的情形。
- [x] **原生对照。** 原 80 条四段使能规则全部独立匹配，补齐 48 条。另一套周期、相位及宽度下的 96 条也全部独立匹配。VCS FSDB 和 Verilator VCD 各通过 32 条。此前的多段缺拍矩阵与 552 条同步跳变规则复验通过。
- [ ] **其他使能段数及跳变。** 五段稳定数据的 48 条规则中，4 条独立匹配，44 条依赖原生引擎，见 `five/workbench.log`。两侧使能不同步且数据跳变、四段及以上的单侧重复跳变仍需逐项核对。原 480 条不同步矩阵仍有 290 条跳变用例依赖原生引擎。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 225 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-four-enables.aAXSd9`，包括 `prior-next.log`、`phase-next.log`、VCS 和 Verilator 波形及原生 `.nce`、`node-final.log`。

### 长期对齐批次 142

- [x] **稳定数据在第五段使能恢复。** 同一周期网格下，保留前段的失配端点及缺拍侧的 `533`。覆盖第四段只剩一拍、第三段无共同采样和第五段恰在选择范围末端开启。
- [x] **原生对照。** 原 48 条五段使能规则全部独立匹配，补齐 44 条。另一套周期、相位及宽度的 96 条也全部独立匹配。VCS FSDB 和 Verilator VCD 各通过 32 条。两套四段使能矩阵和 552 条同步跳变规则复验通过。
- [ ] **更多使能段及跳变。** 六段稳定数据的 48 条规则中，16 条独立匹配，32 条依赖原生引擎，见 `six/workbench.log`。原 480 条不同步矩阵中仍有 290 条跳变用例依赖原生引擎。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 226 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-fifth-enable.r3jiUR`，包括 `five-prior-final.log`、`five-phase-final.log`、VCS 和 Verilator 波形、原生 `.nce` 及 `node-final.log`。

### 长期对齐批次 143

- [x] **稳定数据在第六段使能恢复。** 保留对应前段采样端点，并按缺拍侧及采样顺序选择恢复后的第一拍或第二拍。参考侧在选择范围末端恰逢采样起点且两侧均使能时，可以保留该起点。
- [x] **原生对照。** 原 48 条六段规则全部独立匹配，补齐 32 条。另一套周期、相位及宽度的 64 条也全部独立匹配。VCS FSDB 和 Verilator VCD 各通过 32 条。两套四段和五段使能矩阵与 552 条同步跳变规则复验通过。
- [ ] **七段及以上和不同步跳变。** 七段及八段的 80 条规则中，16 条独立匹配，64 条依赖原生引擎，见 `longer/workbench.log`。原 480 条不同步矩阵仍有 290 条跳变用例依赖原生引擎。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 227 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-sixth-enable.rOitsx`，包括 `prior-next.log`、`phase-next.log`、VCS 和 Verilator 波形、原生 `.nce` 及 `node-final.log`。

### 长期对齐批次 144

- [x] **稳定数据在第七、八段使能恢复。** 在已覆盖的同周期网格上，按缺拍侧及采样顺序延续前段的失配端点。选择范围在 198 ns 截断最后一拍的样本保留待测侧 190–198 ns 的 `533`，省去原生报告中未出现的第七条失配。
- [x] **原生对照。** 两套周期、相位及宽度不同的七段和八段样本各 80 条，失配起止、两侧值和 `533` 全部与本机 Verdi T-2022.06-SP2 一致。VCS FSDB 通过 33 条，包含截断采样的专项用例。Verilator VCD 通过 32 条，使用同一测试台的 VCS FSDB 原生报告作对照。原六段两套矩阵的 112 条及同步数据跳变的 552 条复验通过。
- [ ] **九段、十段和不同步跳变。** 新增 80 条九段、十段规则。独立引擎匹配 4 条，其余 76 条依赖原生引擎。曾试验将第七、八段的规则直接延长，其中 24 条报告与 Verdi 不同。例 `base-steady-i0--offset-steady-i1-e274` 在 220 ns 恢复时复用上一条失配的结束时刻 139 ns，251 ns 的使能只产生 `533`。全部 80 条经 Workbench 调用原生引擎复验通过，见 `more/native-replay.log` 和 `more/native-retry.log`。原 480 条不同步矩阵有 190 条独立匹配，其余 290 条跳变规则依赖原生引擎。

真实 OpenTitan/Nova 波形比较和上游追踪复验通过。集中 Node 回归 228 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-later-enables.kdPHLl`，包括 `prior-verified.log`、`phase-verified.log`、`vcs-verified.log`、`verilator-verified.log`、`node-verified.log` 及 `more/endpoints.log`。

### 长期对齐批次 145

- [x] **首段缺采样后的双侧跳变。** 一侧首段开启恰逢采样窗末端、两侧之后的使能区间相同，且两侧各跳变一次时，支持原值相等、跳变后重新相等的比较。失配按两侧共同采样窗裁剪。覆盖在首段关闭后的间隙产生差异，以及第二段已开启但还没有有效采样时两侧重新相等。
- [x] **第九段开启恰逢比较范围末端。** 新相位下，独立路径在四条规则中漏报范围末端开启的失配，例如 222 ns 开始且结束端点为 199 ns 的 `510`。当前将共享开启计入段数，这些规则保留原生引擎路径。
- [ ] **其他不同步数据变化及长序列。** 原 480 条不同步矩阵新增 16 条独立匹配，累计 206 条，余 274 条依赖原生引擎。两组新相位短序列共 288 条，独立匹配 94 条，其余 194 条保留原生路径。新增相位的 80 条九段、十段规则中，4 条独立匹配，76 条保留原生路径。采样端点跨段推进仍待补齐。

VCS FSDB 与同测试台的 Verilator VCD 各核对 24 条与 Verdi 的比较规则，其中各 22 条独立匹配，各 2 条保留原生路径。552 条同步跳变和 80 条上一批短序列复验一致。四条第九段边界规则经 Workbench 调用原生引擎复验一致。真实 OpenTitan/Nova 的波形比较及上游追踪通过。集中 Node 回归 230 项通过、172 项按配置跳过。类型检查及构建通过。证据位于 `/tmp/ww-cycle-long-recovery.BpzGFM`，包括 `async-release.log`、`leading-release.log`、`gap-release.log`、`long-boundary-native.log` 及 `node-release.log`。

### 长期对齐批次 146

- [x] **组合表达式的 X 悲观传播候选。** 单信号追踪和多信号汇总可报告观测值、对采样输入做二值补全后保持一致的输出位、补全次数及赋值位置。表达式重复读取的同一输入位在每次补全中使用同一个值。VS Code 的共享 X 来源列表展示该证据。
- [x] **真实仿真和原生 Trace X。** VCS T-2022.06-SP2 的 VCD 验证异或抵消、互补与或、条件选择和向量逐位结果。两次 VCS 二值重跑验证抵消结果，FSDB 再现对应采样。Verdi 的 `tfgTrX` 与 Workbench 均追溯到 4 ns 的 `x_pessimism_tb.a`。Verilator 5.054 的相同模型验证了二态输出，波形内无 X 或 Z。
- [x] **VS Code 桌面。** 使用从当前 VIDE 源码构建的扩展及 Release 服务器，实际选择三个波形信号后打开共享 X 来源，列表在 4 ns 分别显示 `X → 0`、`X → 1` 和 `XX → 0X`。证据见 `desktop/ready.json` 与 `desktop/shared-x.png`。
- [ ] **覆盖边界。** 当前候选限于有 elaboration、单一无延迟连续赋值、同一时刻采样且至多八个输入 X 位的受支持表达式。多驱动、缺转储、含 Z、跨赋值逻辑锥及过程赋值的悲观传播仍需独立证据。

集中 Node 回归 234 项通过，169 项按配置跳过。VCS 和 Verilator 的时钟域夹具、OpenTitan/Nova 的真实波形比较及上游追踪通过。类型检查及构建通过。证据位于 `/tmp/ww-x-pessimism.06XSIG`，包括 `comparison.txt`、`fsdb.jsonl`、`oracle-x.rst`、`native-visible.log` 和 `node.log`。

### 长期对齐批次 147

- [x] **跨连续赋值的 X 悲观传播候选。** 同一时刻的两条复汇合支路可沿有波形证据的连续赋值回溯。两条支路读到同一个采样事件时共享二值补全。每一级的四态求值须与观测值一致，报告列出用于补全的输入及经过的赋值位置。该结果以所选采样值为前提，同 tick 的事件先后仍取决于转储证据。
- [x] **VCS、Verdi 与 Verilator 对照。** VCS VCD 在 4 ns 的两级复汇合样本显示 `X → 1` 及 `X → 0`，包含独立输入的向量仅收敛为 `XX → 1X`。两次 VCS 二值重跑验证了收敛位和仍会变化的位。缺支路的 VCD 无候选，包含该支路的 FSDB 得到 `X → 1`。Verdi 的 `tfgTrX` 与 Workbench 均追溯到 4 ns 的 `a`。Verilator 5.054 的同一模型验证了二态结果。
- [x] **桌面入口。** 在隔离的 VS Code 中使用当前 VIDE 扩展和 Release 服务器，共享 X 来源列表显示复汇合标量、部分收敛向量及独立输入信号的 4 ns 观测。证据见 `desktop/ready.json` 和 `desktop/shared-x.png`。
- [ ] **剩余边界。** 对可用图内的整信号、无延迟单驱动连续赋值展开分析，仍以最多八个不同的输入 X 位做二值补全。过程赋值、含 Z、多驱动和跨时刻关联需要各自的采样或执行证据。

集中 Node 回归 235 项通过，169 项按配置跳过。VCS 和 Verilator 的时钟域用例，以及 OpenTitan/Nova 的真实波形比较与上游追踪复验通过。类型检查和构建通过。证据位于 `/tmp/ww-x-reconvergence.Xyvhy9`，包括 `comparison.txt`、`after.jsonl`、`fsdb.jsonl`、`oracle-x.rst`、`focused.log` 和 `node.log`。

### 长期对齐批次 148

- [x] **过程赋值的 X 悲观传播候选。** 使用已关联到波形变化的求值和提交，按记录的操作数做二值补全。VCS 探针对同一个局部信号的重复读取共用一份采样。报告保留求值时刻、求值序号和提交序号。在 5 ns，非阻塞赋值 `q <= a ^ a` 得到 `X → 0`，阻塞赋值 `blocking_result = a | ~a` 得到 `X → 1`。结果会随补全变化的 `a ^ b` 保留普通的 X 追踪结果。
- [x] **初始 X。** 时刻零的首次观测按初始采样追踪。实际发生的后续变化继续携带同 tick 序号。
- [x] **原生对照。** VCS 原始与插桩波形的三个输出按 tick 一致。两次二值重跑验证了收敛输出以及仍可变化的输出。Verdi 原生 Trace X 和 Workbench 均追溯到 4 ns 的 `a`。Verilator 5.054 验证了同一模型的二态输出。
- [ ] **过程范围。** 当前覆盖有唯一写入归因和已捕获操作数的整信号赋值。分支、等待、切片和跨进程相关性仍需相应的执行证据与专项验收。

集中 Node 回归 236 项通过，169 项按配置跳过。VCS 与 Verilator 的时钟域用例、OpenTitan/Nova 的真实波形比较和上游追踪、类型检查及构建通过。证据位于 `/tmp/ww-x-recorded.83QJDB`，包括 `probe-current/sealed.jsonl`、`trace-after.jsonl`、`binary-completions.txt`、`oracle-x.rst`、`focused-final.log` 与 `node-final.log`。

### 长期对齐批次 149

- [x] **带 if/else 的过程赋值。** 根据记录的分支入口操作数和事件序号重新计算条件。所有二值补全都保持实际分支时，才给出该赋值的 X 悲观传播候选。报告保留入口位置、时刻、序号和验证次数。
- [x] **原生对照。** VCS 的原始与插桩波形在目标信号上按 tick 一致。实际 5 ns 的 X 样本中，已知条件及 `select & ~select` 的 else 路径均得到 `X → 0`。直接以 X 的 `select` 为条件时，两次二值重跑分别走不同分支并得到 0 和 1。Verdi 原生 Trace X 对复合条件样本报告 4 ns 的 `a` 和 `select`。Verilator 5.054 验证了同一测试台的二态输出。
- [ ] **剩余边界。** 当前覆盖同一 tick 的有记录 if/else 入口，按各入口的采样分别验证分支稳定性。跨 tick、等待、case、部分写入及无入口记录的条件仍需补齐。

集中 Node 回归 237 项通过，169 项按配置跳过。VCS 和 Verilator 的时钟域用例、OpenTitan/Nova 的波形比较和上游追踪复验通过。类型检查和构建通过。证据位于 `/tmp/ww-x-guarded.Qx53R6`，包括 `probe-current/sealed.jsonl`、`trace-after.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 150

- [x] **有恢复记录的 wait。** X 追踪将所选赋值的恢复谓词与 RHS 求值分开验证。仅当所有二值补全都使已记录恢复点的谓词为真时，才在该赋值上报告 X 悲观传播候选。带延迟的独立 wait 保留恢复时刻及序号，并另列实际 RHS 求值及提交。
- [x] **仿真对照。** VCS 直接等待在 4 ns 恢复及求值，输出补全为 0。延迟样本在 4 ns 恢复，6 ns 求值，输出补全为 1。依赖 `select === 1'bx` 的样本在两次二值重跑中均保持等待，Workbench 保留普通 X 结果。插桩与原始运行的三条输出按 tick 一致，Verilator 5.054 的二态结果与重跑一致。Verdi 原生 Trace X 在 4 ns 报告直接输出为黑盒来源，本样本的恢复谓词及求值因果由 VCS 执行记录核对。
- [ ] **剩余边界。** 结果以记录中的恢复事件为前提。改变输入可能影响更早的恢复时间，仍需沿等待历史核对。跨时刻分支、case、部分写入和缺少入口或恢复记录的条件继续保留证据缺口。

集中 Node 回归 240 项通过，167 项按配置跳过。既有独立 wait、复合 wait 的回归通过，OpenTitan/Nova 的真实波形比较及上游追踪复验通过。类型检查和构建通过。证据位于 `/tmp/ww-x-wait.Twz74F`，包括 `v2/probe-current/sealed.jsonl`、`v2/trace-after.jsonl`、`v2/binary-completions.txt`、`v2/oracle-x.rst` 和 `node.log`。

### 长期对齐批次 151

- [x] **有入口记录的 case、casez 和 casex。** Vide 为选项守卫标注所属选择器。Workbench 使用同一入口采样验证实际匹配项和所有优先于它的匹配项。对默认分支则验证所有显式项均未匹配。每种二值补全都保持该分支时，报告读取的赋值结果、选择器及分支位置和入口序号。
- [x] **仿真对照。** VCS 普通匹配、默认分支和 `casez` 通配样本在 5 ns 观测为 X，二值重跑分别稳定为 0、0 和 1。受优先级影响的 `casex` 在补全为 `10` 与 `11` 时结果分别是 0 和 1，保留普通 X 追踪。插桩与原始运行的四条输出按 tick 一致，Verilator 5.054 的二态结果与重跑一致。Verdi 原生 Trace X 对默认分支样本报告 4 ns 的 `a` 与 `select[1:0]`。
- [ ] **剩余边界。** 当前验证有同 tick 入口记录的直接选择器及常量匹配项。动态匹配项、`case inside` 的范围、选择器含 Z、跨 tick 的分支和部分写入仍需验收。此项依赖新版 Vide 提供匹配项所属选择器的位置。

集中 Node 回归 241 项通过，167 项按配置跳过。OpenTitan/Nova 的真实波形比较及上游追踪复验通过。Workbench 类型检查和构建通过，Vide Release 构建使用本机 GCC 14 的兼容库完成链接。证据位于 `/tmp/ww-x-case.dVqS5w`，包括 `probe-current/sealed.jsonl`、`trace-after.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 152

- [x] **选择器含 Z 的分支比较。** 用实测四态选择器重现 `case` 系列的匹配与优先级，然后逐位对 X 和 Z 做二值补全。只有各组合都保留同一分支时，才对该分支的 RHS 报告 X 悲观传播候选。
- [x] **仿真对照。** VCS 在 5 ns 记录选择器 `1ZX`。覆盖四种选择器补全与两种 RHS 补全的八次重跑确认，`casez` 通配分支稳定为 0，普通 `case` 的默认分支稳定为 1。`casez` 优先级样本两次分组分别为 0 和 1。原始与插桩波形按 tick 一致，Verilator 5.054 二态对照通过。Verdi 原生 Trace X 追溯到 4 ns 的 `a` 和 `select[2:0]`。
- [ ] **剩余边界。** 本次把 Z 补全限定在有入口记录的分支选择器。信号 Z 的驱动解析、动态匹配项、`case inside`、跨 tick 入口及部分写入仍待补齐。

集中 Node 回归 242 项通过，167 项按配置跳过。OpenTitan/Nova 的真实波形比较及上游追踪复验通过。类型检查和构建通过。证据位于 `/tmp/ww-x-casez.TNjSM8`，包括 `probe-current/sealed.jsonl`、`trace-after.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 153

- [x] **case inside 的常量范围。** Workbench 使用已记录的选择器重现实际分支，并对每种补全复算范围和通配项。保留原匹配优先级，默认分支须在各次补全中都跳过全部显式项。
- [x] **仿真对照。** VCS 的四次二值重跑分别核对两种选择器补全和两种 RHS 补全。带符号范围、默认分支及通配项在 5 ns 的输出稳定为 0、1 和 1。优先级对照在选择器为 `100` 时先命中范围并输出 1，为 `110` 时命中后续项并输出 0。原始与插桩波形按 tick 一致。Verilator 5.054 的二态结果与对应重跑一致，Verdi 原生 Trace X 追溯到 4 ns 的 `a` 和 `select[2:0]`。
- [ ] **剩余边界。** 支持有入口记录的直接选择器和二进制常量范围边界。动态边界与匹配项、跨 tick 入口及部分写入仍待补齐。

集中 Node 回归 243 项通过，167 项按配置跳过。OpenTitan 与 Nova 的波形比较及上游追踪复验通过。类型检查和构建通过。证据位于 `/tmp/ww-x-case-inside.OwoTuK`，包括 `trace-after.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 154

- [x] **动态 case 匹配项和范围端点。** VCS 探针在分支入口一并记录直接选择器、局部匹配信号和范围两端。Workbench 以同一组样本复算命中项、在先未命中的项及默认分支。Vide 保留同一项内多个匹配表达式的源码范围，使追踪图把后续匹配项也连到入口样本。用例中 `tag` 在进入分支时为 `100`，在赋值求值时变成 `000`，追踪图及分支复算使用入口的 `100`。
- [x] **仿真对照。** VCS 原始与插桩运行的六条输出逐 tick 一致。八组二值重跑与 Verilator 5.054 的输出一致。动态匹配项、稳定默认分支、动态范围和稳定优先级用例的补全结果分别为 0、1、0、1。另两个用例的匹配项补全会改变实际分支，Workbench 保留普通 X 追踪。Verdi T-2022.06-SP2 原生 Trace X 在稳定优先级用例追到 4 ns 的 `a`，在会换分支的范围用例对 5 ns 输出给出时序类归因。范围优先级及各次补全的结果由 VCS 执行记录与重跑直接核对。
- [ ] **剩余边界。** 跨 tick 分支入口、部分写入及包含复杂表达式的匹配项待补齐。当前验证覆盖固定目标的非阻塞赋值、直接选择器和同 tick 的局部整型信号采样。已用 VCS 复现跨 tick 缺口。分支在 5 ns 进入，赋值在 7 ns 求值，执行日志保留了两处时间及各自的样本，当前 X 追踪仍省略该分支的补全结果。复现位于 `/tmp/ww-x-case-delayed.7DcrNY`。

集中 Node 回归 244 项通过，167 项按配置跳过。OpenTitan 与 Nova 的波形比较及上游追踪复验通过。Workbench 类型检查和构建通过，Vide Release 构建通过。证据位于 `/tmp/ww-x-case-dynamic.mdzCe7`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 155

- [x] **跨 tick 的 case 入口与求值。** Workbench 允许为同一次已记录的写入使用早于求值的 `case` 入口快照，仍要求选择器及相关匹配项的入口时间和序号一致。VCS 在 5 ns 记录入口，在 7 ns 记录求值和提交。选择器和匹配项在 6 ns 改变，追踪图仍把分支与 5 ns 的 `tag=100` 关联，并把 RHS 与 7 ns 求值时记录的 `a=X` 关联。
- [x] **仿真对照。** VCS 原始和插桩运行的输出逐 tick 一致。四组二值重跑与 Verilator 5.054 逐 tick 一致。匹配分支和默认分支分别稳定为 0、1。范围优先级对照在下界补全为 4 或 5 时分别输出 1 或 0，Workbench 保留普通 X 追踪。Verdi T-2022.06-SP2 的原生 Trace X 在匹配分支样本中追到 4 ns 的 `excluded_tag`。分支判定和补全结果由 VCS 执行日志及重跑核验。
- [ ] **剩余边界。** 固定部分写入已复现。VCS 记录 `[2:1]` 的求值及完整 RHS 样本，波形为 `1xx1`，其中一位可由 RHS 补全证明，Workbench 当前省略部分写入的补全结果。复现位于 `/tmp/ww-x-case-partial.NbLcOJ`。复杂动态匹配表达式仍待补齐。

集中 Node 回归 247 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较和上游追踪复验通过。Workbench 类型检查和构建通过。证据位于 `/tmp/ww-x-case-cross-tick.BL2Ajt`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 156

- [x] **固定 packed 切片写入的 X 复算。** 写入提交和源码范围一致时，Workbench 按切片宽度复算 RHS，再将结果放回整字的对应位置。降序 `[2:1]` 的 `1XX1` 收敛为 `10X1`，升序 `[0:1]` 的 `XX00` 收敛为 `0000`。下游组合表达式也沿用已复算的切片，证据包含原写入范围及提交序号。降序样本同时保留 5 ns 的分支入口和 7 ns 的求值。
- [x] **仿真对照。** VCS 原始与插桩运行的三条输出逐 tick 一致，八组二值重跑与 Verilator 5.054 逐 tick 一致。降序输出和下游输出在两组 `b[0]` 补全下分别为 `1001` 和 `1011`。Verdi T-2022.06-SP2 原生 Trace X 追到 4 ns 的 `a`、`b` 和 `excluded_tag`。
- [ ] **剩余边界。** 本次覆盖单次可归因的固定范围写入。仅有整字合并快照且包含多个写入时，仍需根据已证实的提交与贡献范围逐位复算。保留原始有序 VCD、压平的 VCD 与 Verdi FSDB 三组对照于 `/tmp/ww-x-packed-coalesced.APjKvs`。FSDB 的中间状态可从执行回调恢复，压平后的 VCD 会显示顺序证据不匹配。动态写入范围与复杂动态匹配表达式仍待补齐。

集中 Node 回归 248 项通过，165 项按配置跳过。OpenTitan 与 Nova 的波形比较和上游追踪复验通过。Workbench 类型检查和构建通过。证据位于 `/tmp/ww-x-partial-write.s3IpCk`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 157

- [x] **多个提交的整字 X 复算。** 使用已归因的写入逐笔复算 RHS，并按该提交的贡献范围放回整字。复算记录附带各笔提交和贡献范围。回归覆盖较早写入的低位被覆盖、无归因位保留 X，以及重叠的贡献证据被拒绝。
- [x] **仿真与合并快照对照。** 原始 VCS 记录在 7 ns 先后输出 `XX00` 和 `XX0X`。从这次记录构造的单回调对照保留两个实际提交及其 RHS，Workbench 将 `XX0X` 复算为 `000X`，记录的贡献范围为 `[3:2]` 和 `[0:0]`。八组二值重跑中 VCS 和 Verilator 5.054 逐 tick 一致，最终输出分别为 `0000` 或 `0001`。Verdi T-2022.06-SP2 原生 Trace X 对实际波形追到 4 ns 的 `a` 和 `b`。
- [ ] **剩余边界。** 合并快照的逐位复算以执行追踪已经证明的贡献范围为准。原始 VCS 样本有两个回调，单回调路径使用派生对照验证。动态写入范围和复杂动态匹配表达式仍待补齐。

集中 Node 回归 249 项通过，165 项按配置跳过。OpenTitan 与 Nova 的波形比较和上游追踪复验通过。类型检查和构建通过，最终提交归因的 14 项定向用例通过。证据位于 `/tmp/ww-x-word-writes.svfae2`，包括 `joint-raw.jsonl`、`joint-trace-final.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node.log`。

### 长期对齐批次 158

- [x] **动态 packed 写入的 X 复算。** VCS 探针为右值采样保存求值时的索引。Workbench 用该索引验证目标范围，按实际提交范围更新整字。VCS 在同一 tick 内改写索引后，降序、升序和单 bit 写入仍对应 `[4:3]`、`[2:3]` 和 `[1]`。阻塞写入尝试 `[0:-1]` 时，端点裁剪至 `[0]`，Workbench 将 `10000X` 复算为 `100000`。
- [x] **仿真对照。** VCS 原始和插桩运行逐 tick 一致。四组二值重跑中，三个完全在范围内的写入与 Verilator 5.054 逐 tick 一致。越界阻塞样本在 VCS 写入 bit 0，在 Verilator 5.054 保持 `100001`。Workbench 对该样本报告的是已验证的 VCS 提交。Verdi T-2022.06-SP2 原生 Trace X 在降序样本追到 4 ns 的 `a[1]`。
- [x] **补充定向复验。** VCS 对 `[0:-1]` 的非阻塞版本也证实提交 bit 0，Workbench 复算为 `100000`。混合升降维度 `[1:0][0:2]` 的动态单 bit 版本捕获了两个坐标，提交范围为展平后的 `[1]`，`1000X1` 复算为 `100001`。两组证据分别位于 `/tmp/ww-x-indexed-nba-clipped.VDY79v` 和 `/tmp/ww-x-indexed-matrix.qazrbD`。
- [ ] **剩余边界。** 复杂索引表达式、其他跨维写入形式以及复杂动态 case 匹配表达式待补齐。VCS 已复现括号内异或匹配项可正常执行但 Vide 入口元数据缺失，证据位于 `/tmp/ww-x-case-expr.NzoZ2I`。

最终集中 Node 回归 250 项通过，165 项按配置跳过。OpenTitan 和 Nova 波形比较与上游追踪复验通过。类型检查、构建和 16 项定向用例通过。证据位于 `/tmp/ww-x-indexed-write.OiNLbp`，包括 `trace-after.jsonl`、`graph-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-x.rst` 和 `node-final.log`。

### 长期对齐批次 159

- [x] **case 匹配项与范围端点表达式。** Vide 为可采样的匹配项提供分支入口元数据。Workbench 在入口采集相关局部信号，复算匹配项和范围端点。后续分支的表达式提供比较宽度和符号信息。VCS 样本中 `(tag ^ 3'b000)` 使用入口的 `tag=100`，该信号在赋值求值时已变为 `000`。
- [x] **仿真对照。** VCS 原始和插桩波形逐 tick 一致。VCS 和 Verilator 5.054 的八组二值重跑逐 tick 一致，确认四个输出稳定，两个输出随优先级变化。范围端点用例包含拼接、固定切片和按位运算。Verdi T-2022.06-SP2 原生 Trace X 在稳定优先级样本追到 4 ns 的 `a`。
- [ ] **剩余边界。** 当前支持直接信号选择器以及已建模的局部匹配项表达式。VCS 已复现选择器改为括号内按位表达式后分支仍执行，追踪缺少入口样本及复算结果。复现位于 `/tmp/ww-x-case-selector.rK0fi4`。

集中 Node 回归 251 项通过，165 项按配置跳过。OpenTitan 和 Nova 波形比较与上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建与 16 项定向用例均通过。证据位于 `/tmp/ww-x-case-expression.oc9lMe`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 160

- [x] **case 选择器表达式的入口采样。** Vide 提供可采样选择器的完整源码范围，Workbench 采集表达式所需的局部信号。分支证明使用同一入口快照，追踪图也保留各操作数的入口值。VCS 样本中 `select & selector_mask` 使用入口值 `111`，掩码在执行赋值前被清为 `000`。
- [x] **仿真对照。** VCS 原始与插桩运行逐 tick 一致，八组二值重跑与 Verilator 5.054 逐 tick 一致。拼接、固定切片和按位选择器均有覆盖。选择器中的未知位会改变首个命中项时，结果保留普通 X 追踪。Verdi T-2022.06-SP2 在稳定优先级样本追到 4 ns 的 `a`。
- [ ] **剩余边界。** 需要继续验证算术选择器和匹配项。VCS 已验证使用加法的选择器会正常命中，当前缺少入口证据和补全结果。复现位于 `/tmp/ww-x-case-arithmetic.HwTrDP`。

集中 Node 回归 252 项通过，165 项按配置跳过。OpenTitan 和 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 20 项定向用例通过。证据位于 `/tmp/ww-x-case-selector-expr.C5pSKf`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 161

- [x] **算术 case 选择器和匹配项。** Vide 与 Workbench 为加、减、乘、除、取模和一元取负采集入口操作数，并按比较宽度、符号和匹配顺序复算。3 位有符号的 `3+1` 在 4 位比较上下文中命中 `4`。另一个样本在保留符号扩展后命中 `−3`。加法选择器的掩码在入口为 `000`，赋值求值时为 `111`，复算使用入口值。
- [x] **仿真对照。** VCS 原始与插桩波形逐 tick 一致。八组二值重跑与 Verilator 5.054 逐 tick 一致，确认六个输出稳定和两个会因补全改变优先级的用例。Verdi T-2022.06-SP2 原生 Trace X 在比较宽度样本追到 4 ns 的 `a`。
- [ ] **剩余边界。** 动态读取的选择器、移位和比较表达式仍需验证。VCS 已复现动态位选择拼接后仍能命中，但当前入口快照缺失。复现位于 `/tmp/ww-x-case-dynamic-select.YiGAka`。

集中 Node 回归 253 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 21 项定向用例通过。证据位于 `/tmp/ww-x-case-arithmetic-expr.nFX1zY`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 162

- [x] **case 动态读取的入口采样。** 单 bit、`+:`、`-:` 和多维 packed 坐标使用同一快照中的索引和源向量。VCS 在 5 ns 先读取 `bit_index=10`，进入分支后把索引清为 `00`，Workbench 仍使用入口值。索引含 X 时，也保留可供补全后读取的完整源向量。
- [x] **仿真对照。** VCS 原始与插桩波形逐 tick 一致。VCS 和 Verilator 5.054 的四组二值重跑验证四个稳定输出。在混合数据阵列中，列索引补全改变匹配项，输出分别为 1 和 0，Workbench 保留普通 X 追踪。Verdi T-2022.06-SP2 原生 Trace X 在稳定阵列用例追到 4 ns 的 `a` 和 `column`。
- [ ] **剩余边界。** 需要继续验证包含移位与关系或相等比较的选择器和匹配项。VCS 已复现移位后比较的选择器正常命中，当前缺少入口快照和复算结果。复现位于 `/tmp/ww-x-case-shift-test.9X0fck`。

集中 Node 回归 254 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 22 项定向用例通过。证据位于 `/tmp/ww-x-case-indexed-read.IEKNwg`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 163

- [x] **case 移位与比较。** 选择器和匹配项可以使用逻辑移位、有符号右移、相等和关系比较。VCS 同一分支内把移位量从 `10` 改为 `00`，Workbench 仍用入口量 `10` 复算右移后的相等比较。入口采样也覆盖有符号右移及作为匹配项的关系比较。
- [x] **仿真对照。** VCS 原始与插桩波形逐 tick 一致。VCS 和 Verilator 5.054 的四组二值重跑验证四个稳定输出。左移量的补全会改变不等比较的匹配项，对照用例的输出分别为 1 和 0。Verdi T-2022.06-SP2 的原生 Trace X 在稳定用例追到 4 ns 的 `a` 和 `column`。
- [ ] **剩余边界。** VCS 已复现嵌套 case 中的赋值缺少外层入口证据。Vide 已识别两层分支，现有源代码插桩仅捕获内层入口，Workbench 省略复算。复现位于 `/tmp/ww-x-case-nested.Fqg34z`。

集中 Node 回归 255 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 23 项定向用例通过。证据位于 `/tmp/ww-x-case-shift-comparison.hpi7jp`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 164

- [x] **嵌套 case 的分支入口。** VCS 探针分别捕获外层和内层的入口。支持外层用 `begin/end` 包含内层，以及外层匹配项直接使用内层 `case` 语句。VCS 实测外层在 6 ns 进入，内层在 7 ns 进入。外层选择器在两次采样之间从 1 改为 0，追踪图与复算仍引用外层入口值 1。
- [x] **仿真对照。** VCS 原始与插桩波形逐 tick 一致。VCS 和 Verilator 5.054 四组二值重跑逐 tick 一致，两个稳定分支分别输出 0 和 1。外层优先项随补全变化时，Workbench 保留普通 X 追踪。Verdi T-2022.06-SP2 原生 Trace X 追到 4 ns 的 `a`。
- [ ] **剩余边界。** 带局部声明的外层块仍需在声明作用域之外采样。VCS 已复现分支内同名局部声明遮蔽选择器时，外层入口元数据及复算结果缺失。复现位于 `/tmp/ww-x-case-shadowed.rdwFAV`。

集中 Node 回归 256 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查、构建和 24 项定向用例通过。证据位于 `/tmp/ww-x-case-nested-entry.MXytSs`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 165

- [x] **带局部声明的无名 case 分支块。** Vide 标记含声明的分支块，Workbench 在进入原块前记录入口样本。VCS 实测外层 `outer=1` 控制分支，原块内的同名变量读取为 `0`。追踪图引用 6 ns 的外层样本，7 ns 的内层赋值复算为 0。
- [x] **仿真对照。** VCS 的原始和插桩波形逐 tick 一致，VCS 与 Verilator 5.054 四组二值重跑逐 tick 一致，包括反映块内同名变量值的 `local_copy`。Verdi T-2022.06-SP2 原生 Trace X 追到 4 ns 的 `a`。
- [ ] **剩余边界。** 含声明的命名分支块需要保留其 HDL 层次路径。VCS 原始用例可访问 `named_scope_tb.selected.selector`。外包采样块的对照触发 `XMRE`，当前把该形式留待处理。可复现输入和编译记录位于 `/tmp/ww-x-case-named-scope.C10ndv`。

集中 Node 回归 257 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 25 项定向用例通过。证据位于 `/tmp/ww-x-case-scope.r92n0U`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst` 和 `node.log`。

### 长期对齐批次 166

- [x] **含局部声明的命名 case 分支。** Vide 确认入口操作数来自模块作用域时，Workbench 生成模块内的只读采样函数，在原命名块入口保存信号的四态位串和执行坐标。VCS 原始及插桩运行均能访问 `x_case_named_entry_tb.selected.outer`。6 ns 的入口读取模块变量 `outer=1`，块内同名变量读到 0，7 ns 的赋值复算为 0。
- [x] **仿真对照。** 原始与插桩 VCS 运行逐 tick 一致。四组 VCS 与 Verilator 5.054 二值重跑逐 tick 一致。Verdi T-2022.06-SP2 原生 Trace X 追到 4 ns 的 `a`。独立 VCS 验证了模块采样函数能从两个实例读取各自的输入，以及同一选择语句的多个命名匹配项分别记录其动态标签。多个命名匹配项的实测位于 `/tmp/ww-x-case-named-arms.XR1wNG`。
- [ ] **剩余边界。** 命名块的选择器或匹配项引用外层过程局部变量时，需要在该过程作用域内保存样本，模块内采样函数无法访问这些变量。

集中 Node 回归 258 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建和 26 项定向用例通过。分支读取函数命名调整后，3 项相关回归复验通过。证据位于 `/tmp/ww-x-case-named-entry.XQbHdS`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst`、`scope-run.log` 和 `node.log`。

### 长期对齐批次 167

- [x] **命名 case 块的过程局部操作数。** 选择语句直接位于顺序块内时，Vide 标出该块的源码范围。Workbench 在该过程作用域中保存四态样本，命名分支入口关联样本与执行时间。VCS 实测 6 ns 的外层局部变量为 1，块内同名变量为 0，7 ns 的赋值复算为 0。即使局部变量没有波形，追踪边也给出入口时间和顺序。
- [x] **仿真对照。** 原始与插桩 VCS 运行逐 tick 一致，原有层次引用 `drive.selected.outer` 可解析。四组 VCS 与 Verilator 5.054 二值重跑逐 tick 一致。额外 VCS 样本验证两次执行分别使用局部值 0 和 1，证据位于 `/tmp/ww-x-case-local-invocations.UTKCzA`。Verdi T-2022.06-SP2 原生 Trace X 在该样本的 7 ns 输出报告无 X 扇入。
- [x] **直接位于 if 分支的 case。** 原始复现位于 `/tmp/ww-x-case-local-if.qKQ5QV`，修复和验收见批次 168。

最终集中 Node 回归 259 项通过，165 项按配置跳过。OpenTitan 与 Nova 波形比较及上游追踪复验通过。Workbench 类型检查和构建、Vide Release 构建及 27 项定向用例通过。证据位于 `/tmp/ww-x-case-procedural-local.NiKjf2`，包括 `trace-after.jsonl`、`probe-current/sealed.jsonl`、`binary-completions.txt`、`oracle-stable.rst`、`focused-final.log` 和 `node-final.log`。

### 长期对齐批次 168

- [x] **直接位于 if 或 else if 分支的命名 case 块。** Vide 标出外层顺序块及无副作用的条件。Workbench 在外层 `if` 前读取过程局部操作数，在实际命中的命名块关联入口 tick 和执行序号。VCS 实测在 6 ns 捕获外层局部变量 1，原命名块中同名变量为 0，7 ns 的 RHS 复算为 0。多级 `else if` 验证了两条条件的分支方向，也验证了条件变量在 6 ns 入口后被改写时仍使用入口值。
- [x] **仿真器及 Verdi 对照。** 两组样本的原始和插桩 VCS 波形在输出上逐 tick 一致，均可访问原有层次路径 `drive.selected.outer`。每组四种二值补全在 VCS 和 Verilator 5.054 的输出上逐 tick 一致。Verdi T-2022.06-SP2 原生 Trace X 在两个样本的 7 ns 输出均报告无 X 扇入。证据位于 `/tmp/ww-x-case-local-if.qKQ5QV` 和 `/tmp/ww-x-case-local-else.90FKcu`，包括 `trace-after.jsonl`、`binary-completions.txt` 和 `oracle-stable.rst`。
- [ ] **入口采样边界。** 当前支持顺序块内的直接 case 和直接嵌套的纯条件分支。带副作用的条件、case 前的等待及延迟控制需要另行确定采样位置。
- [ ] **Verilator 检查点能力复核。** 本机 5.054 拒绝同时使用 `--timing` 与 `--savable`。使用 `--no-timing --savable` 构建的计数器在两个独立进程间恢复了模型、仿真时间及显式保存的驱动位置，恢复后的 4 拍逐拍吻合。证据为 `/tmp/ww-x-case-local-if.qKQ5QV/verilator/savable-timing.log` 和同目录下 `savable-check/{first-run,restored-run}.txt`。Workbench 调试适配、真实设计及外部输入回放仍待验收。

Workbench 类型检查和构建通过。集中 Node 回归 261 项通过，165 项按夹具配置跳过。OpenTitan 仲裁器差异、Nova 两个仲裁层及 Nova 原生 FSDB RTL 追踪复验通过。Vide Release 构建和 46 项赋值追踪用例通过。回归证据为 `/tmp/ww-x-case-local-if.qKQ5QV/node.log` 与 `vide-tests-final.log`。

### 长期对齐批次 169

- [x] **Verilator 持久检查点。** 支持检查点的 C++ harness 可在暂停时保存 Verilator 模型、仿真上下文和驱动字段。标准 `launch.json` 使用 `checkpointPath` 在新进程恢复。Workbench 检查可执行文件、工作目录、plusargs、声明的输入文件和状态文件哈希。恢复后的实时波形从检查点起采。桌面命令和 harness 接口见 [在线调试工作流](WORKFLOW.md#在-vs-code-中调试在线-rtl)。
- [x] **桌面与实际 RTL 验收。** 在独立 VS Code 桌面从两个标准启动配置运行 OpenTitan 的 `prim_arbiter_ppc`。首次运行在 5 ns 命中函数断点，使用命令面板保存。新会话恢复到 5 ns，单步到 11 ns。两个 Verilator 进程的采样一致，5–11 ns 的时钟、请求和授权逐时间槽与 VCS T-2022.06-SP2 仿真及其 FSDB 在 Verdi nWave 中的读数一致。变更输入和破坏状态文件均被拒绝。
- [ ] **反向调试剩余范围。** 本机 Verilator 5.054 的持久检查点路径覆盖由 C++ 驱动且使用 `--no-timing --savable` 的模型。仍需验证随机源和 DPI 的显式状态保存、异步外部输入的确定性回放，以及从检查点回放到指定波形事件的反向单步。Nova 已做波形比较及追踪回归，其检查点恢复待专项验收。

Workbench 类型检查和构建通过。集中 Node 回归 262 项通过、165 项按夹具配置跳过。单独复验的 Verilator 保存恢复和 VCS 原生反向 DAP 两项均通过。证据位于 `/tmp/ww-verilator-checkpoint.yULhXx`，包括 `desktop-ui/ready.json`、`save-dialog.png` 和 `restored.png`（在 `desktop-ui` 中）、`simulator-comparison.txt`、`vcs/oracle.log`、`node.log` 和 `debug-checkpoints.log`。

### 长期对齐批次 170

- [x] **Verilator 槽末反向调试。** `reverseReplay` 从会话起点的检查点重跑，逐槽核对时间和值，验证通过后切换到恢复进程。支持反向单步、反向继续到仍启用的断点上一次实际命中的位置、波形时刻、信号变化及位边沿。指定时钟后按上一次已采样的 0→1 边沿反向单步。断点计数和实时波形随回放位置更新。
- [x] **OpenTitan 桌面对照。** 从标准 `launch.json` 调试 `prim_arbiter_ppc`，在同一 VS Code 调试会话中经历 11 → 10 → 9 → 5 → 6 ns，实时编辑器 A 游标最终为 6 ns。五处的时钟、请求和授权值均与 VCS 运行及 Verdi nWave 的 FSDB 读数一致。测试同时覆盖输入文件改动、逐槽回放出现差异时保留原进程、反向后重算断点命中计数和跨磁盘历史块定位。
- [ ] **反向调试剩余范围。** Verilator 反向定位精度为独立 tick 的槽末采样，当前从启动检查点重跑。同 tick 调度事件、反向源码语句、长会话检查点、随机与 DPI 外部状态、异步输入及 Nova 恢复仍待专项验收。

集中 Node 回归 264 项通过、163 项按夹具配置跳过。OpenTitan、Nova 的波形比较和 Nova 原生 FSDB 追踪复验通过。最终构建和 Verilator 反向、VCS 原生反向、磁盘历史三项定向测试通过。证据位于 `/tmp/ww-verilator-reverse.iA0aZT`，包括 `desktop/ready-final.json`、`desktop/replayed.png`、`simulator-comparison.txt`、`node.log` 和 `dap-final.log`。

### 长期对齐批次 171

- [x] **长会话中间检查点。** 支持在 Verilator 的槽末采样间隔自动保存检查点，默认间隔 1024 槽，保留启动点及最近八个中间点。回放可使用目标槽或更早的检查点，核对后保留目标位置及之前的波形和断点记录。OpenTitan 仲裁器实测运行至 1510 槽，从 1408 槽恢复，仅重跑 91 槽到达 1499。回归核对全部 1500 个保留采样、清理过期检查点后的启动点恢复，以及恢复后继续运行的值。独立 VS Code 桌面从 8 ns 检查点回到 9 ns 的授权变化，后续回退并单步至 6 ns，实时编辑器 A 游标为 6 ns。
- [x] **Nova FPnew 双标签对照。** 本机 Verilator 5.054 使用 VCS 原始夹具的输入时间序列驱动相同 RTL。运行到 260 ns 后，从 200 ns 和 40 ns 的检查点恢复，回到 230、225、70 和 65 ns，再前进到 70 ns。槽末时钟、握手、忙状态及有效响应的标签、结果和异常标志均与重新编译运行的 VCS T-2022.06-SP2 和 Verdi nWave 读数一致。
- [ ] **反向重放边界。** 有序执行事件的 harness 仍从启动检查点重跑以重建完整事件记录。中间检查点的事件关联、同 tick 调度、源码语句级回退、随机和 DPI 外部状态及异步输入仍需验收。

Workbench 类型检查和构建通过。集中 Node 回归 264 项通过、163 项按夹具配置跳过，VCS 原生反向、OpenTitan 与 Nova 波形比较、Nova 原生 FSDB RTL 追踪均通过。证据位于 `/tmp/ww-replay-checkpoints.ULGTQC`，包括 `node.log`、`desktop/ready-final.json`、`nova/restore-fresh.log` 和 `nova/simulator-comparison.txt`。

### 长期对齐批次 172

- [x] **Verilator 反向源码定位。** 有序执行记录和匹配的 `executionLog` 可把目标定位到上一次执行的赋值，保留语句序号、实例和源码列。Workbench 核对源码摘要并比对整个目标槽的事件序列。连续操作可依序查看同一个槽内的更早赋值。仿真时间、变量和波形显示槽末状态，DAP 返回 `pauseTiming: end-of-slot`。回归检查了改动源码以及保持槽末值相同但改变 DPI 记录顺序的情况。
- [x] **VS Code 和两种仿真器对照。** 标准 `launch.json` 在 10 ns 暂停，从源码菜单回到 9 ns 的第 25 列和第 5 列，再回到 7 ns 的第 25 列，正向单步到 8 ns。桌面 DAP 采样与 VCS T-2022.06-SP2 波形及 Verdi nWave 读数逐点一致。证据在 `/tmp/ww-reverse-source.08K2I3` 的 `desktop/ready.json`、`desktop/first-column.png` 和 `simulator-comparison.txt`。Nova FPnew 双标签检查点复验见 `nova-replay.log`。
- [ ] **源码停机粒度。** Verilator 当前支持按已记录的语句顺序定位并恢复对应槽末。槽内真实挂起、有序事件的中间检查点、随机和 DPI 外部状态以及异步输入回放仍待验收。

Workbench 类型检查和构建通过。集中 Node 回归 265 项通过，163 项按夹具配置跳过。VCS 原生反向调试、OpenTitan 仲裁器差异和 Nova 原生 FSDB 追踪均通过。日志为 `/tmp/ww-reverse-source.08K2I3/node.log` 和 `focused.log`。

### 长期对齐批次 173

- [x] **有序执行事件的中间检查点。** `nextEventOrdinal` 随槽末快照记录到检查点。恢复时核对序号，保留原有事件前缀，逐槽比较新生成的事件和波形。原生 Verilator 探针提供执行和外部事件序号的保存与恢复接口。回归覆盖同值乱序、遗漏事件、序号重置及断点暂停与自动保存的先后顺序。
- [x] **桌面和仿真器对照。** VS Code 从 8 ns 和 6 ns 的检查点恢复，分别回到 9 ns 和 7 ns 的赋值。9 ns 同槽内从第 25 列移到第 5 列，仍能继续回退和正向单步。原生探针独立进程恢复在 8 ns 报告下一序号 16，9 ns 依序发出 16–19，匹配首次运行。槽末信号值与 VCS 和 Verdi nWave 一致，Nova FPnew 双标签检查点复验通过。
- [ ] **剩余回放边界。** Verilator 仿真暂停在槽末。槽内真实挂起、随机状态、DPI 外部资源和异步输入回放仍待验收。

证据位于 `/tmp/ww-ordered-replay.R3pNot`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`native-probe/native-results.json`、`native-probe/separate-process.log` 和 `nova-replay.log`。

Workbench 类型检查和构建通过。集中 Node 回归 265 项通过，163 项按夹具配置跳过。VCS 原生反向调试、OpenTitan 仲裁器和 Nova 原生 FSDB 追踪复验通过。最终日志为 `node-final.log` 和 `focused-final.log`。

### 长期对齐批次 174

- [x] **单线程 Verilator 随机状态。** `VerilatorThreadRandomState` 可作为检查点字段保存和恢复当前求值线程的随机状态。测试把 C++ 驱动的 `std::mt19937` 也显式写入检查点。新进程在 8 ns 恢复后，9–15 ns 的驱动值、`$urandom` 和 `$urandom_range` 逐槽一致。仅恢复模型、上下文和 C++ 生成器的对照在 9 ns 得到不同的 RTL 随机值。
- [x] **桌面与仿真器验收。** VS Code 先在 15 ns 暂停，从 12 ns 的自动检查点重跑到 13 ns，再次继续到 15 ns 得到同样的随机值和驱动输入。Verdi nWave 验证 Verilator 恢复前后的 FSDB。VCS 用相同的驱动输入在其原生检查点前后复现自身的序列，nWave 读数也与 VCS 正向运行一致。两种仿真器各自的随机序列见逐槽对照。
- [ ] **剩余随机与外部状态范围。** 本次范围为 Verilator 5.054 的单线程求值及显式保存的 C++ 生成器。类与进程局部随机流、并行线程、DPI 外部资源和异步输入仍待验收。

集中 Node 回归 266 项通过、163 项按夹具配置跳过。最终版本的随机检查点定向测试、VCS 原生随机状态恢复及 Nova FPnew 双标签检查点复验均通过。证据位于 `/tmp/ww-random-replay.RLCf6T`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`model-only.json`、`vcs/checkpoint.log`、`node.log` 和 `focused-final.log`。

### 长期对齐批次 175

- [x] **DPI 文件游标与待消费回复。** `CheckpointInputFile` 保存只读二进制输入的字节偏移，驱动同步保存待消费的字节与有效状态。Verilator 新进程分别从 4 ns 的待消费字节和 13 ns 的 EOF 回复恢复。续跑覆盖 `0x00`、`0xff`、CR、LF、跳过请求及连续 EOF。把输入改为长度相同、内容不同的文件时，Workbench 拒绝回放并保留原来的 17 ns 暂停进程。
- [x] **VS Code 与模拟器验收。** 标准 `launch.json` 从 8 ns 的检查点回放到 9 ns，再继续到 17 ns，DPI 结果、文件偏移和回复有效状态与首次运行一致。4–17 ns 的 RTL 时钟和结果与 VCS 编译运行的同一 RTL 和 C DPI 参考逐槽一致，Verdi nWave 核对了三份 FSDB。
- [ ] **外部状态剩余范围。** 本次验证以固定内容的二进制输入和由驱动保存的待消费回复为范围。异步接收、宿主挂起任务、可写文件和其他进程外状态仍待验收。

证据位于 `/tmp/ww-dpi-checkpoint.5AUWZC`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`oracle.log`、`vcs/run.log`、`focused.log` 和 `nova-replay.log`。

集中 Node 回归 267 项通过、163 项按夹具配置跳过。OpenTitan 仲裁器及 Nova 原生 FSDB 追踪复验通过。日志见 `node.log`。

### 长期对齐批次 176

- [x] **已记录异步输入回放。** `RecordedInputReplay` 按仿真交付 tick 和捕获序号读取输入，检查点保存下一条输入的位置。测试夹具使用宿主线程生成固定输入，在仿真交付边界写出记录。9 ns 的三条输入按原值 255、0、13 和序号 3、4、5 恢复。调换记录中的两条输入会使文件摘要校验失败，原仿真保持暂停。
- [x] **桌面与模拟器验收。** VS Code 从 8 ns 检查点回放到 9 ns，再到 19 ns，累计接收数、顺序敏感的校验值和有序事件均与首次运行一致。8–19 ns 的槽末值与按同一输入记录运行的 VCS 以及 Verdi nWave 对照一致。
- [ ] **外部状态剩余范围。** 本次覆盖已完成记录的仿真输入和槽末交付。恢复尚在运行的宿主任务、活动连接、可写文件以及槽内真实挂起仍待验收。

证据位于 `/tmp/ww-async-input-replay.boVzge`，包括 `inputs.log`、`desktop/ready.json`、`simulator-comparison.txt`、`samples.json` 和 `nova-replay.log`。

集中 Node 回归 268 项通过、163 项按夹具配置跳过。日志见 `node.log`。

### 长期对齐批次 177

- [x] **DPI 二进制输出回放。** `CheckpointOutputBuffer` 保存单路追加输出的原始字节和检查点前缀。候选进程在自己的缓冲区重跑。暂停后可通过 VS Code 的 **Export Buffered Simulation Output** 显式导出到新文件。测试注入只影响输出字节的偏差，夹具采样的滚动输出签名识别首个不一致的槽，原暂停进程及已导出的结果可继续使用。回归也检查了同名文件拒绝覆盖及临时文件清理。
- [x] **桌面和仿真器验收。** 标准 `launch.json` 运行至 19 ns 后从 8 ns 检查点恢复到 9 ns。命令面板导出原始 20 字节，回退后导出 10 字节前缀，续跑产物与初次导出及 VCS DPI 参考逐字节一致。Verdi nWave 读出的三份 FSDB 在 8–19 ns 的时钟和写入计数一致。另测 VCS T-2022.06-SP2 的原生 UCLI 回退，仿真停在 8 ns 待求值边界时，`fopen`、`fputc`、`fflush` 写出的普通文件由 18 字节恢复至 8 字节，续跑又得到相同的 18 字节。本机 VCS 构建的辅助索引进程 `cfs_ident_exec` 报告崩溃，该次构建生成的 `simv` 完成了原生回退验收。
- [ ] **外部状态剩余范围。** Workbench 本次覆盖显式接入的单路内存输出和新文件导出。大输出的增量存储、任意宿主进程 I/O、活动连接和槽内真实挂起仍待核对。

Workbench 类型检查和构建通过。集中 Node 回归通过 269 项，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-output-replay.lBnYqY`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`vcs-reverse/checkpoint.log`、`nova-replay.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 178

- [x] **大输出增量检查点。** `CheckpointOutputFile` 每 1 MiB 封存一块。自动检查点复用封存块，每个状态文件只新增未满块和模型状态。手动检查点保存独立块文件及有序 SHA-256 摘要，可在新进程恢复。定向回归覆盖同大小块被修改时拒绝恢复，以及手动检查点的块被修改后已恢复进程仍能导出原始内容。
- [x] **存储和重复回放验收。** 五个自动检查点逻辑引用 14 MiB 块数据，文件 inode 去重后为 6 MiB，结束会话后清理了测试的检查点和输出临时目录。单独验证分块追加和导出 512 MiB 文件，逐块内容一致，原生探针的最大常驻内存为 4,336 KiB。标准 `launch.json` 两次从同一 8 ns 检查点回到 9 ns，均导出相同的 3,932,170 字节。续跑后的 7,864,340 字节与首次运行及 VCS DPI 参考一致。Verdi nWave 对照三份 FSDB 的 8–19 ns 槽末信号一致。
- [ ] **活动连接与槽内挂起。** VCS T-2022.06-SP2 的原生反向模式通过 DPI 向独立 Unix 域套接字接收端发送数据。接收端在正向 19 ns 收到 18 字节，回退时从新连接再收到 8 字节，续跑又收到 10 字节，完整记录重复一次。辅助索引进程 `cfs_ident_exec` 在构建时报告崩溃，生成的 `simv` 完成了原生回退试验。Workbench 活动连接的录制、重连与已发送消息的去重，以及槽内真实挂起仍待实现或核查。大输出的检查点会重新校验已有块，恢复延迟随已写入量增加。

Workbench 类型检查和构建通过。集中 Node 回归 270 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。Linux 不同文件系统间保存手动检查点并在新进程恢复也通过。证据位于 `/tmp/ww-chunked-output.nOuYvv`，包括 `desktop-final/ready.json`、`simulator-comparison.txt`、`storage/results.json`、`storage/cross-device.log`、`large/time.log`、`large/verify.log`、`vcs-socket/traffic.log`、`node-final.log`、`focused-final.log` 和 `nova-replay.log`。

### 长期对齐批次 179

- [x] **活动连接的同步请求回放。** Verilator 驱动通过 `ExternalExchange` 把 Unix 域套接字交给 VS Code 调试宿主管理。候选回放逐笔核对 tick、序号和原始请求。定向测试核对同一槽的两笔请求，覆盖内容变化和遗漏时拒绝替换原进程。首次运行和再次经过旧槽共用已记录回复。服务端空闲断开后，第一笔新请求在新连接只发送一次。若服务已收到请求但在回复前断开，仿真报告结果未知，接收端只看到该序号一次。
- [x] **桌面与仿真器验收。** 标准 `launch.json` 在 19 ns 收到 11 笔请求后，从 8 ns 检查点回到 9 ns。9 ns 依序复用编号 4 和 5 的回复，续跑到 19 ns 服务端仍只收到 11 笔请求。断开原连接后继续到 21 ns，服务端在新连接收到编号 11。VCS T-2022.06-SP2 用同一 RTL 与独立 C 回复参考比较。三份 FSDB 在 Verdi nWave 的 8–19 ns 读数一致，VS Code 在 9、19、21 ns 的结果与 VCS 一致。
- [ ] **活动连接剩余范围。** 当前覆盖单一显式绑定的 Unix 域套接字和串行请求回复。记录使用宿主内存，关联同一个反向调试会话。延迟第 5 号回复时，9 ns 的 DPI 调用停在等待状态，Workbench 仍显示 8 ns 已提交采样。收到回复后才发布 9 ns 采样。跨会话持久记录、服务端幂等标识、异步推送、并发与在途请求，以及可交互的槽内挂起仍待核查。任意外部进程的状态恢复仍待独立验收。

Workbench 类型检查和构建通过。集中 Node 回归通过 271 项，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪和 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-external-exchange.vpSc7T`，包括 `desktop-final/ready.json`、`requests.json`、`simulator-comparison.txt`、`oracle.log`、`protocol-final.log`、`framing.log`、`slot-boundary.log`、`node-final.log` 和 `nova-replay.log`。

### 长期对齐批次 180

- [x] **跨会话交换日志。** `externalExchangeJournal` 按序号持久化同步请求和回复。手动检查点绑定日志 UUID 与对应的前缀 SHA-256，原进程在保存点之后写入的回复也可供新进程使用。恢复会拒绝不匹配的套接字、日志和改动的记录。服务端收到的新增请求带有 `journalId` 和 `ordinal`。
- [x] **新会话和故障验收。** 两个独立 VS Code 扩展宿主从标准 `launch.json` 运行。首个在 8 ns 保存、19 ns 关闭。第二个从 8 ns 恢复到 19 ns，再从 8 ns 的反向检查点回到 9 ns，两段重跑均沿用首次运行的 11 笔记录。在 21 ns 只有编号 11 经新连接发送。VCS 与 Verdi nWave 对照通过。两次并发恢复竞争同一新序号时，服务只收到一笔。另实测服务收到第 4 笔编号后对调试宿主执行 `SIGKILL`，新宿主恢复时沿用前四笔回复，到编号 4 报告结果未知，服务端仍只收到编号 0–4 各一次。
- [ ] **外部服务剩余范围。** 结果未知的占位记录会停止该序号的再次发送。服务端根据幂等标识查证并恢复回复、异步推送、同一仿真中的并发与在途请求，以及槽内交互暂停仍待核查。当前恢复要求原套接字和原交换日志，验收使用本地 Linux 文件系统。

Workbench 类型检查和构建通过。集中 Node 回归 272 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪和 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-exchange-journal.wtVpiA`，包括 `desk/Original.json`、`desk/Restored.json`、`simulator-comparison.txt`、`crash/result.json`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 181

- [x] **结果未知后的服务端查证。** `externalExchangeLookup` 允许按日志 UUID 和请求序号查询服务端已完成的操作。查询只发标识。匹配原 tick 和原请求后，原子落盘回复再推进仿真。定向测试覆盖未知、UUID 不匹配、tick 不匹配和请求内容不匹配。此前版本的已完成交换记录可直接恢复。
- [x] **故障、桌面与仿真器验收。** 服务端执行编号 4 后断开，独立 VS Code 进程从 8 ns 恢复，只查询一次编号 4。第 4、5 号回复共同生成 9 ns 的结果 `0x3d04c205`，续跑到 19 ns 并再次回退时使用本地记录。服务端看到原操作编号 0–10 各一次。另以 `SIGKILL` 在服务收到编号 4 后终止宿主，新宿主取回原回复并在 9 ns 得到同一值。VCS 和两份 Verilator FSDB 在 Verdi nWave 上的 8–19 ns 槽末读数一致。
- [ ] **外部状态剩余范围。** 查证依赖服务提供按标识索引的已完成回复。仍需覆盖服务端未完成或不能查证的恢复流程、异步推送、同一仿真中的并发与在途请求，以及槽内交互暂停。

Workbench 类型检查和构建通过。集中 Node 回归 273 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪和 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-journal-lookup.LJ6MIt`，包括 `desk/Restored.json`、`simulator-comparison.txt`、`crash/result.json`、`legacy.log`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 182

- [x] **服务端异步推送。** Workbench 宿主按连接顺序收集推送，并在驱动指定的仿真 tick 以服务端确认界定批次。9 ns 确认前的三条消息按 `ff`、空消息、`000d` 依序交付。紧跟确认的 `7f` 归入 11 ns。空消息与空批次在日志中分别编码。实测超限和半帧断开会保留错误并拒绝后续收集。
- [x] **回退和跨进程验收。** VS Code 从 8 ns 的检查点回到 9 ns，再续跑到 19 ns，收集请求总数仍为 10。原来在暂停时收到的待处理消息在 21 ns 的首个新收集交付。另一独立宿主进程在服务已关闭后恢复到 19 ns，波形采样与原运行逐槽一致。VCS 使用同一 RTL 和独立输入参考，三份 FSDB 的 8–19 ns 槽末读数在 Verdi nWave 一致。
- [ ] **外部状态剩余范围。** 未确认的推送暂存在宿主内存，跨进程恢复覆盖已经确认并持久化的批次。带在途数据的断线恢复、并发请求和槽内交互暂停仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 274 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。丢失收集确认后，另用兼容服务验证一次只读查询可恢复原批次。证据位于 `/tmp/ww-external-push.8TaJB9`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`archive/reopen.log`、`boundary.log`、`collection-lookup.log`、`release-tests.log` 和 `nova-replay.log`。

### 长期对齐批次 183

- [x] **带在途推送的断线恢复。** `externalPushResume` 使用服务端消息序号和持久化游标从原收集边界重发。收集前的空闲断线和收集中途的半帧断线都通过。11 ns 的请求以同一个日志 UUID、序号 5 和游标 3 重试一次。仿真在原 11 ns 只交付一次编号 4 的消息。已完成的带序号批次可以离线恢复。
- [x] **独立进程与仿真器验收。** 服务发出 9 ns 第一条消息后强制终止宿主，随后新进程从 8 ns 检查点恢复。重试与原收集请求完全相同，9 ns 结果为 `0x16b152f2`。VS Code 桌面覆盖 11 ns 重连、从 8 ns 检查点回到 9 ns、再次续跑到 21 ns。VCS 参考和三份 FSDB 的 Verdi nWave 对照通过。
- [ ] **恢复剩余范围。** 此模式要求服务保留编号推送，并对同一收集标识返回原批次。当前收集遇到传输断线会自动重连一次。同步请求之间的并发和在途状态，以及槽内交互暂停仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 275 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-push-resume.POnD7X`，包括 `desktop/ready.json`、`simulator-comparison.txt`、`crash/result.json`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 184

- [x] **Verilator 正向槽内暂停。** DPI 探针可在带标记的赋值前挂起原求值线程。DAP 在该位置评估源码断点条件，并将当前信号值和源码位置显示给 VS Code。Step Into 可以移到同 tick 的下一处探针，Step Over 可以提交该时间槽。实时波形仅记录提交后的采样。测试覆盖槽中保存检查点拒绝、由条件命中第二条赋值和槽末反向时间定位。
- [x] **桌面与仿真器验收。** VS Code 和 VCS UCLI 都在 1 ns 的第 15 行停在 `(first_q,second_q)=(0,0)`，再单步到第 19 行读到 `(1,0)`。VS Code 单步提交后读到 `(1,1)`。VCS 与 Verilator 的 0–5 ns 槽末采样在 Verdi nWave 一致。
- [ ] **槽内调试剩余范围。** 当前验收使用显式插入的 DPI 赋值入口。任意语句探针的自动生成、直接反向恢复到槽内、仿真器内部线程栈和调度区展示仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-statement-entry.EgspgL`，包括 `desktop/ready.json`、`desktop/second.png`、`vcs/ucli.log`、`simulator-comparison.txt`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 185

- [x] **反向恢复到赋值入口。** 从目标槽之前的检查点启动候选进程。校验已提交采样、目标槽的事件前缀和赋值入口探针值，随后在指定入口切换进程。从当前暂停点可以继续向前单步，也可以回到同一 tick 更早的入口。篡改候选的探针采样会拒绝切换。定向测试覆盖从 2 ns 的中间检查点回到 3 ns 的两个入口，以及恢复后提交同一槽。
- [x] **桌面与仿真器验收。** VS Code 从 1 ns 槽末回到第 19 行的 `(1,0)`，再回到第 15 行的 `(0,0)`。VCS UCLI 原生反向到源码得到相同值。VS Code 恢复正向后再次经过 `(1,0)`，最终提交为 `(1,1)`。两份 FSDB 的 0–5 ns 槽末采样在 Verdi nWave 一致。VCS 构建的辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序完成了原生反向对照。
- [ ] **槽内调试剩余范围。** 当前反向入口依赖保留的有序探针事件和与源码一致的摘要。任意语句的自动探针、反向逐语句快捷入口、仿真器内部线程栈和调度区展示仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-reverse-statement-entry.Psan5S`，包括 `desktop/ready.json`、`desktop/rewound.png`、`vcs/reverse.log`、`simulator-comparison.txt`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 186

- [x] **VS Code 反向逐语句单步。** 在支持槽内暂停且提供匹配源码映射的 Verilator 会话中，Step Back 按探针序号选择前一处赋值入口。支持同 tick、跳过无探针的槽，以及从最早入口回到先前已提交的采样。显式配置时钟时，Step Back 仍按已采样的上升沿定位。
- [x] **桌面与仿真器验收。** VS Code 从 3 ns 槽末依次回到 3 ns 第 19 行、第 15 行、1 ns 第 19 行、第 15 行，最后回到 0 ns 槽末。此后正向单步再次进入 1 ns 第 15 行。VCS UCLI 的原生 `step -reverse` 核对 1 ns 第 19 行的 `(1,0)` 回到第 15 行的 `(0,0)`。Verdi nWave 复核两份 FSDB 的 0–5 ns 槽末采样。VCS 构建辅助索引进程报告崩溃，生成的仿真程序完成了反向单步试验。
- [ ] **槽内调试剩余范围。** 自动生成任意语句探针、仿真器内部线程栈与调度区展示仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-reverse-step.05P07j`，包括 `desktop/ready.json`、`vcs/reverse.log`、`simulator-comparison.txt`、`focused.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 187

- [x] **生成 Verilator 赋值入口探针。** 新增 `generate-verilator-live`，复用执行映射验证和独立生成目录。保留原源码文件和列号，生成槽内 DPI 探针与可直接配置为 `executionLog` 的源码映射。实测无手工插桩的同一行两条阻塞赋值分别停在第 5、25 列，采样依次为 `(0,0)` 和 `(1,0)`。
- [x] **真实 OpenTitan 设计。** 补齐 Verilator 执行映射对具名 generate 块内赋值的查找。VS Code 对 `prim_arbiter_ppc` 的 `mask` 非阻塞赋值在 5 ns、第 94 行暂停。赋值前为 `0000`，槽末为 `1110`。Step Back 从 4 ns 检查点重新停到同一入口。1–5 ns 的 `mask` 和授权与 VCS、Verdi nWave 对照一致。
- [ ] **槽内调试剩余范围。** 当前生成入口限于已验证的过程赋值和选定的执行映射。仅能取得外层模块 scope 时，对有歧义或带索引的 generate 作用域报错。其他语句族、仿真器内部线程栈、调度区展示仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。Nova FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-auto-entries.rXJ8U3`，包括 `smoke-native.log`、`arb/desktop.json`、`arb/integration-final.log`、`arb/simulator-comparison.txt`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 188

- [x] **索引 generate 的自动语句探针。** 生成的过程、分支、赋值入口、求值和提交探针通过词法位置识别具体的 generate 实例。同一行赋值选择 `lane[0]` 和 `lane[2]` 时，日志保持两个独立的实例和事件序号。第 1 路仍执行 RTL 赋值，其源码位置未列入探针映射。
- [x] **桌面与仿真器验收。** VS Code 在 1 ns 的同一行依次停在 `lane[0]` 和 `lane[2]`，按 lane 0–2 读到 `000`、`110`，槽末提交为 `111`。显式反向定位到 `lane[2]`，再使用 Step Back 回到 `lane[0]`，正向单步复现中间值。VCS 和 Verdi nWave 核对 0–5 ns 的提交波形。以新探针对 OpenTitan 仲裁器的具名静态 generate 块重新生成并编译，确认 5 ns 的反向暂停仍正常。
- [ ] **槽内调试剩余范围。** 探针生成仍以执行映射能验证的赋值为范围。其他语句族、内部线程栈和调度区展示仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。OpenTitan 仲裁器、Nova 两级仲裁、Nova 原生 FSDB RTL 追踪及 FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-indexed-entry.wKDAg1`，包括 `desktop.json`、`entries.json`、`simulator-comparison.txt`、`arb/integration.log`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 189

- [x] **任务和函数内的赋值入口与同步调用栈。** Verilator 生成器支持给 task 或 function 内选定的赋值生成入口探针。显式 DPI 调用标记记录同步调用链和各级调用位置。VS Code 在暂停时显示当前语句及各级调用点，反向恢复会同时校验调用链与探针值。
- [x] **桌面和波形验收。** VS Code 在 1 ns 停到 `leaf` 第 4 行，调用点为 `outer` 第 11 行及 `posedge clk` 第 20 行。栈分页返回指定调用帧，提交槽后调用链收起，Step Back 恢复相同的三个帧和列号。VCS 和 Verilator 的 0–5 ns 槽末采样在 Verdi nWave 一致。VCS UCLI 的源码断点命中 1 ns，`where` 返回空结果，`stop -in` 对本例模块内函数报错并提示仅支持 program 等 testbench 构造中的任务和函数。
- [ ] **调用调试剩余范围。** 自动插入调用点标记、带时序控制或并发线程的调用栈、局部变量和内部调度区仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过。Nova FPnew 双标签检查点复验通过。证据位于 `/tmp/ww-verilator-call-stack.EJANAp`，包括 `desktop.json`、`native.log`、`vcs/ucli-source-result.log`、`vcs/ucli-task.log`、`simulator-comparison.txt`、`node.log` 和 `nova-replay.log`。

### 长期对齐批次 190

- [x] **自动插入同步调用探针。** 对照本机 Verdi SVTB 手册第 78 页的活动调用栈。在 `wave_execution_map` 启用 `captureCalls` 后，利用 Verilator elaboration 解析通向所选赋值的模块内直接调用。支持独立 task 调用，以及简单赋值右侧的直接 function 调用。调用点若同时选作赋值断点，先暂停于赋值入口，再在实际求值时进入函数帧。独立夹具确认带延时的任务及其上层调用留在原 RTL 中，同步调用点继续生成探针。
- [x] **桌面及仿真器验收。** 无需手写调用标记，VS Code 在 1 ns 停到第 8 行的外层赋值，显示两层。Step Into 进入第 4 行时显示三层，调用点分别在第 8、17 行。Step Back 逐次恢复两种栈，帧和列号一致。VCS 与 Verilator 的 0–5 ns 两个信号槽末采样一致，由 Verdi nWave 从两份 FSDB 复核。OpenTitan `prim_arbiter_ppc` 复验从 4 ns 检查点回到 5 ns 原始赋值入口。
- [ ] **调用调试剩余范围。** 本批覆盖可验证的同步调用点。嵌套表达式调用、跨模块调用、带时序控制或并发线程的栈、局部变量和内部调度区仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 276 项通过，163 项按夹具配置跳过，本批新增的 MCP 定向回归另行通过。证据位于 `/tmp/ww-auto-call-stack.km0Gz1`，包括 `desktop.json`、`mcp-map.log`、`timed/validation.log`、`simulator-comparison.txt`、`opentitan-replay.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 191

- [x] **活动调用帧的局部变量。** 对照本机 Verdi SVTB 手册第 24–25 页。Verilator 的 `wave_execution_map` 可启用 `captureLocals`，识别可见的 packed 整数型参数和局部变量。VS Code 在当前赋值入口显示 Locals，保留位宽和同名声明遮蔽。局部值独立于波形采样。
- [x] **桌面及仿真器验收。** 1 ns 时外层 task 的 `state=0111`，函数内的 `state=1011`，内层块的 `shadow=0011`。VS Code 正反向单步复现两处取值。只改动回放候选的 `shadow` 会拒绝切换并保留原暂停状态。VCS 在对应源码位置打印相同局部值，原生 UCLI 的模块内断点只返回 `clk`。两侧 0–5 ns 槽末采样在 Verdi nWave 一致。OpenTitan 仲裁器从 4 ns 检查点恢复到 5 ns 赋值入口的复验通过。
- [ ] **变量与调试剩余范围。** 非活动帧取值、对象与 unpacked 数组展开、局部量条件断点、变量写回和内部线程调度区仍待核查。

Workbench 类型检查和构建通过。集中 Node 回归 277 项通过，163 项按夹具配置跳过。证据位于 `/tmp/ww-frame-locals.KjFqRj`，包括 `desktop.json`、`mcp-map.log`、`rejected-replay.log`、`simulator-comparison.txt`、`vcs/ucli.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 192

- [x] **源码断点使用当前帧的局部值。** 对照 Verdi SVTB 手册第 44 页的 Condition 字段。生成器在执行映射记录位宽。断点条件和日志占位符可使用局部量，支持与采样信号组合。生成于同一源码位置的两个参数化实例分别绑定 3 位和 5 位局部量，复用同一处插桩。旧映射仍可生成局部量查看探针。
- [x] **反向继续恢复槽内命中。** VS Code 在 1 ns 依次命中第 15 行和第 9 行。反向继续从第 9 行回到同 tick 的第 15 行，槽提交后可回到第 9 行。局部条件在 3 ns 为假。日志断点在 1 ns 和 5 ns 打印局部值，要求两次命中的条件断点在 5 ns 暂停。
- [x] **仿真器对照。** VS Code 的局部值与 VCS 源码采样一致。VCS 原生 UCLI 对同一个模块内函数的恒真条件在 1 ns 命中，将条件改成函数局部量 `state` 后未暂停。Verdi nWave 读出的两份 0–5 ns 槽末波形一致。OpenTitan 仲裁器的反向复验通过。
- [ ] **条件与调用调试剩余范围。** 当前表达式支持四态掩码的相等或不等比较及合取。任意 SystemVerilog 表达式、非活动帧取值、对象和 unpacked 数组展开、局部量写回与内部调度区仍待核查。

Workbench 类型检查和构建通过。集中 Node 回归 277 项通过，163 项按夹具配置跳过，新增的同槽反向断点定向回归另行通过。证据位于 `/tmp/ww-local-breakpoint.MQYohv`，包括 `desktop.json`、`simulator-comparison.txt`、`parameterized/validation.log`、`legacy-map.log`、`vcs-native/condition.log`、`opentitan-replay.log`、`node-final.log` 和 `focused.log`。

### 长期对齐批次 193

- [x] **同一行的列断点。** 对照 Verdi SVTB 手册第 42–43 页。VS Code 通过 DAP 查询已编译的断点位置，支持列范围过滤，并可对同一行的各赋值使用独立条件。真实桌面第 4 行返回第 5、25 列，拒绝第 6 列。在源编辑器注册第 25 列内联断点，1 ns 停下时两信号为 `(1,0)`。槽末反向继续恢复该列及同一采样。
- [x] **同槽与仿真器验收。** 两个列断点在 3 ns 分别读取 `(1,1)`、`(0,1)`。反向继续从第 25 列回到同 tick 的第 5 列。VCS T-2022.06-SP2 UCLI 拒绝 `stop -column`，使用 `stop -line` 在 1 ns 命中。Verilator 与 VCS 的 0–5 ns 槽末采样在 Verdi nWave 一致。OpenTitan 仲裁器的源码反向暂停复验通过。
- [ ] **剩余范围。** 当前 Verilator 内联断点定位到记录的赋值入口。任意语句族和 VCS 原生列断点仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 278 项通过，163 项按夹具配置跳过，新增列断点定向回归另行通过。证据位于 `/tmp/ww-column-breakpoint.Uv3UPn`，包括 `desktop.json`、`vcs/ucli-column.log`、`simulator-comparison.txt`、`opentitan-replay.log`、`node.log` 和 `focused.log`。

### 长期对齐批次 194

- [x] **SystemVerilog 整数条件。** 源码和采样断点可通过 `sv:` 使用括号、带位宽字面量、四态比较、逻辑、基本整数算术、位运算与移位。VS Code 桌面验收覆盖局部量和波形信号的组合表达式、同槽反向继续以及仅在条件为真时累加命中次数。原有四态掩码语法通过回归。
- [x] **仿真器对照。** 同一 RTL 中的 VCS 源码表达式在 1、5 ns 为真，在 3 ns 为假，与 Verilator 调试器命中一致。真实 VCS VPI 在 2 ns 以 `=== 1'bx` 命中，`== 1'b1` 越过中间的 X 槽，在 6 ns 命中。VCS 与 Verilator 的 0–5 ns 槽末波形在 Verdi nWave 一致。OpenTitan 仲裁器的反向暂停复验通过。
- [ ] **表达式余项。** 当前采样向量按无符号处理，位选需要绑定真实的 HDL 声明范围。完整 SystemVerilog 表达式、原生调用与运行时对象取值仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 281 项通过，162 项按夹具配置跳过。VCS 四态定向回归通过。证据位于 `/tmp/ww-sv-breakpoint.tSMpzs`，包括 `desktop.json`、`simulator-comparison.txt`、`vcs/run.log`、`opentitan-replay.log`、`node.log` 和 `focused.log`。

### 长期对齐批次 195

- [x] **局部量的 HDL 声明范围与符号。** Verilator 执行映射记录局部量的一维 packed 范围和符号。源码断点支持 `ascending[4]`、`descending[12]`、有符号变量下标 `delta[index]`、带符号比较和越界 X。
- [x] **桌面及仿真器验收。** VCS 源码求值在 1、5 ns 满足同一条件，在 3 ns 为假。VS Code 在 1、5 ns 命中，并从 1 ns 槽末恢复到同一赋值入口。Verilator 与 VCS 两份 FSDB 的 0–5 ns 槽末采样经 Verdi nWave 核对一致。OpenTitan 仲裁器的反向暂停复验通过。
- [ ] **声明与表达式余项。** 波形信号声明范围、多维 packed 和 unpacked 索引、部分选择及运行时对象取值仍待对齐。

Workbench 类型检查和构建通过。集中 Node 回归 281 项通过，162 项按夹具配置跳过，新增局部下标定向回归另行通过。证据位于 `/tmp/ww-local-index.ODiDP8`，包括 `desktop.json`、`simulator-comparison.txt`、`vcs/run.log`、`opentitan-replay.log`、`node.log` 和 `focused.log`。

### 长期对齐批次 196

- [x] **VCS 采样信号的声明范围与符号。** VPI 在启动和动态加采时传送声明信息，`sv:` 断点条件据此解析升序、降序及负下标。没有一维声明范围的 packed 数据仍可作为完整向量参与条件，按 HDL 下标取位时会给出提示。
- [x] **桌面及仿真器验收。** VS Code 在 1 ns 停下并加采声明为 `[15:12]` 的总线，组合条件在 5 ns 再次命中。两份 FSDB 的五路信号在 Verdi nWave 的全部 0–7 ns 采样一致。VCS 和 Verilator 对范围内位选和带符号比较的原生结果一致。越界的 `delta[8] === 1'bx` 在 VCS 为真，在本次 Verilator 构建中为假。OpenTitan 仲裁器的反向暂停复验通过。
- [ ] **余项。** Verilator 波形信号的声明范围、多维 packed 与 unpacked 下标、部分选择及运行时对象取值继续对齐。

Workbench 类型检查和构建通过。集中 Node 回归 221 项通过，224 项按本轮启用的夹具配置跳过。修正了首次扩展回归的旧检查点程序及 Verdi 读者路径，其五项失败均在重跑中通过。OpenTitan 组合触发、Nova 两级仲裁和 Nova 原生 FSDB RTL 追踪复验通过。VS Code 桌面、VCS VPI 与 Verdi nWave 记录位于 `/tmp/ww-vcs-sampled-shapes.cv1CrV`，包括 `desktop.json`、`native.log`、`simulator-comparison.txt`、`opentitan-replay.log`、`focused-final.log` 和 `node-verified.log`。

### 长期对齐批次 197

- [x] **Verilator 采样声明进入断点条件。** 启动或附加配置接受同一次构建的 `verilatorTree`。适配器用完整路径和采样位宽匹配声明，支持 `TOP` 路径、带顶层模块名的路径和生成块常量索引。有歧义的路径或位宽不符的采样跳过声明绑定。
- [x] **桌面及仿真器验收。** VS Code 以升序位选、生成块信号的负下标和带符号比较在 1、5 ns 停止。反向继续回到 1 ns，随后源码断点在 5 ns 停止。VCS 的源码条件在同一工况命中。两份 FSDB 经 Verdi 导出后，四路信号在 0–5 ns 的采样一致。OpenTitan 源码反向复验和 Nova 原生 FSDB RTL 追踪复验通过。
- [ ] **余项。** 多维 packed 和 unpacked 下标、部分选择、运行时对象及 elaboration 与仿真程序的构建身份校验继续对齐。

Workbench 类型检查和构建通过。集中 Node 回归 214 项通过，231 项按夹具配置跳过，新增路径与位宽定向测试另行通过。证据位于 `/tmp/ww-verilator-sampled-ranges.fMh0WJ`，包括 `desktop.json`、`simulator-comparison.txt`、`node.log`、`focused.log` 和 `opentitan-replay.log`。

### 长期对齐批次 198

- [x] **一维 packed 部分选择。** `sv:` 断点条件支持固定范围和 `+:`、`-:` 索引部分选择。支持有符号的动态下标，以及可求值的常量上下界和宽度表达式。与声明方向相反的固定范围、动态宽度和零宽度会在设置断点时被拒绝。
- [x] **桌面及仿真器验收。** VS Code 用组合条件在 1、5 ns 命中，反向继续返回 1 ns，固定范围源码断点再次在 5 ns 命中。VCS 源码逐项核对升序、降序、部分越界和完全越界。两份 FSDB 经 Verdi 导出后，四路信号在 0–5 ns 逐项一致。VCS 动态加采和 OpenTitan 源码反向复验通过。
- [ ] **余项。** 多维 packed 和 unpacked 下标、运行时对象以及构建身份核验继续对齐。

Workbench 类型检查和构建通过。集中 Node 回归 215 项通过，231 项按夹具配置跳过。VCS 定向回归、OpenTitan 组合触发和 Nova 原生 FSDB 追踪复验通过。证据位于 `/tmp/ww-part-select-breakpoints.r0o4nt`，包括 `desktop.json`、`simulator-comparison.txt`、`vcs/run.log`、`focused-final.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 199

- [x] **Verilator 多维 packed 断点条件。** 同一次构建的 elaboration 树和新生成的局部探针映射保留各维声明方向。按声明顺序支持动态下标、负下标和逐层位选。只给出外层下标时返回对应子向量，越界或含 X/Z 的下标返回等位宽的 X。信号绑定要求路径无歧义、采样位宽匹配，最多八维。
- [x] **桌面及仿真器验收。** VS Code 用组合条件在 1、5 ns 命中，反向继续返回 1 ns，函数局部量条件随后在 5 ns 的语句入口命中。超出维数的断点条件在设置时被拒绝。VCS 源码条件核对了负下标、子向量和 X 语义。Verdi T-2022.06-SP2 导出的两份 FSDB 在 0–5 ns 的五路槽末采样一致。OpenTitan 仲裁器的源码反向回放及 Nova 原生 FSDB RTL 追踪复验通过。
- [ ] **余项。** VCS 在线采样仍只有一维声明范围。继续对齐多维 packed 的链式部分选择、unpacked 下标、运行时对象及构建身份核验。

Workbench 类型检查和构建通过。集中 Node 回归 215 项通过，231 项按夹具配置跳过。新增声明维度和位宽校验的定向回归通过。证据位于 `/tmp/ww-packed-breakpoints.8FwD5x`，包括 `desktop.json`、`simulator-comparison.txt`、`vcs/run.log`、`opentitan-replay.log`、`node.log` 和 `focused.log`。

### 长期对齐批次 200

- [x] **多维 packed 的条件部分选择。** 末尾下标可使用固定范围、`+:` 或 `-:`。外层切片保留所选元素的全部内层位，越界元素按整个元素宽度填 X。结果保留声明顺序且为无符号。拒绝反向固定范围、非常量或零宽度、超过 4096 位的切片以及部分选择之后的下标。
- [x] **实际调试与仿真器对照。** 依据本机《Verdi SVTB Interactive Simulation Debug User Guide》第 42–44 页的源码与条件断点工作流验收。真实 VS Code 使用标准启动配置，在 1、5 ns 命中，反向继续回到 1 ns，局部数组切片在 5 ns 的语句入口命中。以 VCS 原生计算为基准，Workbench 在 Verilator 的六个采样槽求值的九种切片逐项一致。另有 VCS 的三维切片定向用例及 Verdi 导出的两份 FSDB 五路波形对照。
- [ ] **VCS 在线条件差距。** VPI 采样仍只提供一维范围。原生 UCLI 实测可用层级信号的多维固定切片命中 1 ns，`+:`、`-:` 被该版本的 `stop -cond` 拒绝。测试中的局部名条件可登记，运行至结束没有命中。Workbench 的原生 UCLI 适配器仍只登记无条件源码断点。
- [ ] **余项。** Unpacked 下标、运行时对象和仿真构建身份校验继续对齐。

类型检查和构建通过。首次集中回归使用旧 Verdi 读者，两个 Nova FSDB 用例未通过。切换到当前工作树的 `native/target/release/wave-backend` 后，集中回归 207 项通过，240 项按本轮夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪均通过。证据位于 `/tmp/ww-packed-slices.96LKsH`，包括 `desktop.json`、`slice-comparison.txt`、`simulator-comparison.txt`、`oracle.log`、`vcs/scope-global-slice.log`、`opentitan-replay.log` 和 `node-verified.log`。

### 长期对齐批次 201

- [x] **VCS 原生源码条件断点。** 按《Verdi SVTB Interactive Simulation Debug User Guide》第 44 页的字段映射，VS Code 将源码条件传给 VCS `stop -cond`。VCS 解析错误只标记相应断点，其余断点照常登记。MCP 的 `atSource` 和 `atTask` 使用同一转发方式。
- [x] **桌面与仿真器对照。** VS Code 用标准启动配置在 1、3 ns 命中层级信号的多维固定切片。反向继续从 4 ns 返回 3 ns 的赋值行，VCS 只输出源码位置，DAP 记录为暂停。替换条件后在 6 ns 命中，移除后运行到 7 ns。另行用 `program` testbench 验证任务条件在 3 ns 命中。两份 FSDB 经 Verdi 导出后，VCS 和 Verilator 的三路槽末值在 0–8 ns 一致。
- [ ] **原生断点余项。** T-2022.06-SP2 的 `stop -cond` 实测拒绝 `+:` 和 `-:`，原生 `stop -in` 拒绝了定义在普通 module 内的 task。命中次数、日志断点、运行时对象条件和 VPI 多维采样继续对齐。

类型检查和构建通过。首次集中回归引用了早期的 VCS 可执行文件，两个检查点用例无法读取当前夹具的信号。按当前源码重建该夹具后，集中回归 209 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-native-condition.oDh1xe`，包括 `desktop.json`、`mcp-task.log`、`simulator-comparison.txt`、`opentitan-replay.log` 和 `node-verified.log`。

### 长期对齐批次 202

- [x] **VCS 原生命中次数。** 按《Verdi SVTB Interactive Simulation Debug User Guide》第 44 页，以 `-skip` 和 `-once` 实现 VS Code 的 `N`、`== N` 与 `>= N`，用 VCS 断点回调重设跳过次数以支持 `% N`。有条件时由 VCS 只计条件为真的命中。MCP 的源码与任务断点接受同样的输入。重新发送未改动的断点会保留 ID 和计数，已消耗的一次性断点可以正常移除。
- [x] **正向与反向对照。** VS Code 标准 `launch.json` 实测，条件在 1、3、5、7 ns 为真。`2` 只在 3 ns 暂停，`>= 2` 在 3、5、7 ns 暂停，`% 2` 在 3、7 ns 暂停。以 Verdi 导出的 VCS 和 Verilator 两份波形核对符合条件的 tick，MCP 的任务断点也按次数命中。
- [ ] **反向计数与原生余项。** VCS 反向运行到 1 ns 后，一次性断点仍处于已移除状态。周期断点反向运行还会遇到当前计数状态，实测从 7 ns 反向时停在 5 ns。确定性的反向计数、日志断点、运行时对象条件与 VPI 多维采样继续对齐。

类型检查和构建通过。集中回归 209 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-hit-count.5pAWFe`，包括 `desktop.json`、`waveform-check.log`、`mcp-task.log`、`once-reverse.log`、`periodic-fixed.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 203

- [x] **VCS 原生日志断点。** 依据 Verdi 手册的继续和静默选项，使用 VCS 原生回调输出消息并继续仿真。VS Code 和 MCP 可组合使用条件和次数。消息可读取当前 tick、HDL 作用域和原生四态值，缺失值保留占位符。
- [x] **桌面及仿真器对照。** VS Code 日志断点以 `% 2` 在 3、7 ns 输出，仿真到 8 ns 才暂停。日志中的多维信号与经 Verdi 导出的 VCS、Verilator 波形一致，另含本次赋值前的值。MCP 用原生 VCS 验证 X/Z。日志正文中的方括号文本按字面输出，类似 VCS 暂停消息的文本不会被当成暂停事件。
- [ ] **反向及对象余项。** 本机 VCS 反向经过日志断点时没有执行回调，随后正向再次经过时输出。可复现的反向计数、运行时对象条件以及 VPI 多维采样继续对齐。

类型检查和构建通过。集中回归 209 项通过，238 项按夹具配置跳过，日志断点定向回归另行通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-logpoints.kLmbME`，包括 `desktop.json`、`waveform-check.log`、`mcp-fourstate.log`、`contexts.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 204

- [x] **VCS 对象条件断点。** 按《Verdi SVTB Interactive Simulation Debug User Guide》第 44 页的 `-object` 选项，VS Code 源码条件可用 `$object == object_tb.right && value == 7`，由 VCS 按类句柄过滤，再按方法参数求值。MCP 的源码和任务断点可传入 `objectPath`。
- [x] **双对象对照。** VS Code 用标准启动配置验证，句柄为 null 时显示 VCS 诊断，构造后可绑定。条件跳过左侧对象在 3 ns 的相同参数调用，在 4 ns 命中右侧对象的赋值行。MCP 的任务断点也在 4 ns 命中，VCS 报告 `this.id=2`。Verdi 导出的 VCS 与 Verilator 波形在 0–4 ns 的观测值一致。
- [ ] **对象与反向余项。** 本机 VCS 的 `show -object_id` 在该夹具只返回字段值。Verdi Local 窗格的对象 ID 展示、按 ID 选择的桌面验收、确定性反向计数及 VPI 多维采样继续对齐。

类型检查和构建通过。集中回归 209 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-object-breakpoints.w2ug1q`，包括 `desktop.json`、`mcp-object-final.log`、`simulator-comparison.txt`、`probe1.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 205

- [x] **VCS 在线多维 packed 声明。** VPI 原生枚举返回外维到内维的声明上下界，包含混合方向、负下标和单元素维度。启动及动态加采可将匹配样本位宽的声明传给 `sv:` 断点，支持逐维取位和末尾切片。已有一维协议格式继续适用。
- [x] **桌面及仿真器对照。** VS Code 启动采样 packed 变量，在 1 ns 加采混合方向的 packed net，5 ns 用多维位选、动态及固定切片命中。Verdi 导出的 VCS 和 Verilator 波形在 0–7 ns 的七条信号一致，原生范围内的位选和切片逐项一致。
- [ ] **原生越界语义及余项。** 本机 VCS 在 `matrix[3][index-1+:2]` 用例返回 `xx`，等效固定范围返回 `x0`。同用例 Verilator 原生动态切片返回 `00`，Workbench 从采样值保留范围内的位，返回 `x0`。继续核查其他动态越界样式，以及 unpacked 索引、构建身份和反向计数。

类型检查、构建和 VPI 定向回归通过。集中回归 209 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vpi-packed.MWbaIX`，包括 `probe.log`、`desktop.json`、`simulator-comparison.txt`、`focused.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 206

- [x] **VCS 单维静态 unpacked 数组。** VPI 从已采样元素的父对象取得声明范围，按元素保留 packed 元数据。常量下标可绑定单个已采样元素。动态下标在全部元素已采样且声明一致后绑定，支持其后的 packed 位选和切片。
- [x] **桌面与仿真器对照。** VS Code 在 1 ns 命中负常量下标，补采最后一个元素后在 5 ns 命中动态读取的 `1xz1`，在 7 ns 命中越界返回的 `xxxx`。纯确定值夹具经 Verdi 导出，VCS、Verilator 的三个范围内读取一致，越界分别为 `xxxx` 和 `0000`。本机 Verilator 5.054 拒绝在同一夹具中给 unpacked 元素赋含 Z 的值，四态读取由 VCS 原生记录对照。
- [ ] **数组余项。** 多维 unpacked、动态容器、Verilator 在线声明与采样绑定继续对齐。

类型检查、构建和集中回归通过，209 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vpi-unpacked.HA1n1h`，包括 `probe.log`、`desktop.json`、`fixture/oracle.log`、`simulator-comparison.txt`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 207

- [x] **Verilator 在线单维静态 unpacked 数组。** harness 按 HDL 元素名采样，调试器从配套 elaboration 树绑定静态范围及元素的 packed 形状。路径歧义、下标越界或位宽不符的采样跳过声明绑定。动态下标按完整采样集合求值，后续可继续执行 packed 位选和切片。
- [x] **桌面与仿真器对照。** 真实 VS Code 在 1、5 ns 命中数组动态下标及 packed 切片组合，反向继续回到 1 ns。在 7 ns 命中越界检查，Workbench 对 `logic` 和 `bit` 分别返回 X 和 0，与 VCS 源码参考一致。Verdi 导出的 VCS 与 Verilator 采样在 0–7 ns 的七路波形一致。越界值是调试器按 HDL 声明求值。
- [ ] **余项。** 多维 unpacked、动态容器与 elaboration 和仿真程序的构建身份核验继续对齐。

类型检查和构建通过。集中回归 209 项通过，238 项按夹具配置跳过，声明绑定定向回归通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-verilator-unpacked.cBOPsr`，包括 `desktop.json`、`vcs/oracle.log`、`simulator-comparison.txt`、`opentitan-replay.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 208

- [x] **多维静态 unpacked 数组。** VCS VPI 从父数组枚举全部声明范围，Verilator 从配套 elaboration 树按顺序绑定 HDL 元素坐标。断点可混合使用常量和动态下标，采样只需覆盖条件可能选到的元素。指定全部 unpacked 下标后仍可按 packed 声明取位和切片。一维声明继续使用原有格式。
- [x] **桌面和仿真器对照。** 两种后端都在 1、3、5 ns 按预期暂停。VCS 验证了固定行只需采齐该行、双动态下标补采前拒绝绑定，以及越界项返回 X。Verilator 反向继续从 3 ns 回到 1 ns。Verdi 导出的两份 FSDB 在 0–7 ns 的七路波形一致，所选元素及后续 packed 切片与 VCS 原生结果逐槽一致。
- [ ] **余项。** 动态 unpacked 容器、静态子数组作为表达式值、构建身份核验及确定性反向计数继续对齐。

类型检查和构建通过。最终集中回归 209 项通过，238 项按夹具配置跳过。声明绑定定向回归、OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-multi-unpacked.Qad7IT`，包括 `ranges.log`、`desktop.json`、`reference/oracle.log`、`simulator-comparison.txt`、`opentitan-replay.log`、`focused.log` 和 `node-final.log`。

### 长期对齐批次 209

- [x] **Verilator 在线构建校验。** 新增构建流程命令 `seal-live-build`，记录可执行文件、声明树和伴随元数据的 SHA-256。可在启动或附加配置中通过 `verilatorBuildManifest` 启用校验。启动前核对当前文件，启动后核对会话记录的可执行文件摘要。附加时核对正在运行的 harness 摘要。
- [x] **实机对照。** 同名同位宽但数组声明方向不同的树、单独修改的元数据，以及另一个真实 harness 均在启动前被拒绝。附加错配时保留正在运行的会话。匹配的标准 VS Code 启动配置成功绑定数组条件，在 1、3 ns 命中并反向继续回到 1 ns，另在 5 ns 命中越界条件。重新采集的样本与上一批经 Verdi 核对的 VCS/Verilator 对照样本逐字节一致。
- [ ] **余项。** 清单校验由启动或附加配置启用，构建流程负责在链接后配对并记录产物。源执行映射与构建清单的联动，以及动态容器、静态子数组值、确定性反向计数继续对齐。

类型检查和构建通过。集中回归 209 项通过，238 项按夹具配置跳过，新增构建校验定向用例另行通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-verilator-build-identity.wApIM9`，包括 `live-build.json`、`identity.log`、`desktop.json`、`focused.log`、`compare/recheck.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 210

- [x] **Verilator 源执行映射构建校验。** 构建流程可在 `seal-live-build` 中通过 `--execution-log` 记录执行映射摘要。在同时指定 `verilatorBuildManifest` 和 `executionLog` 的启动与附加配置中，解析器从同一读流获取源码位置并校验完整文件的 SHA-256，确认匹配后才交给断点绑定。
- [x] **实机对照。** 修改源码行号、在头记录后追加空行，以及配置映射但使用只有声明摘要的清单，均在启动前被拒绝。失败附加保持 harness 暂停，换回正确映射后可附加并绑定源码断点。标准 VS Code 启动配置在 1、5 ns 命中采样断点，反向继续回到 1 ns，再在 5 ns 命中源码第 8 行的赋值入口，局部变量为 `00111010`。重新采集的样本与经 Verdi 核对的 VCS/Verilator 对照样本逐字节一致。
- [ ] **余项。** 清单由构建流程负责配对产物，校验需通过启动或附加配置启用。动态容器、静态子数组值及 VCS 确定性反向计数继续对齐。

类型检查和构建通过。集中回归 210 项通过，238 项按夹具配置跳过，追加空行与旧清单的定向回归另行通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-verilator-source-identity.j0eT2E`，包括 `build-manifest.json`、`identity.log`、`desktop.json`、`focused.log`、`capture/recheck.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 211

- [x] **VCS 按实际命中反向继续。** 启用带命中次数的源码断点后，Workbench 使用 VCS 检查点保存最近 16 次受管理断点的实际暂停。反向继续优先恢复仍启用的断点命中并报告对应的 DAP 断点 ID。已失效的检查点会被清理，用户的检查点列表只显示通常的检查点。
- [x] **真机验收。** VS Code 用标准启动配置验证一次性条件断点可两次从 6 ns 回到 3 ns，`% 2` 从 7 ns 回到已命中的 3 ns。两种条件均恢复源码第 7 行和赋值前的值 2。VCS 原生检查点对照和 Verdi 导出的 VCS、Verilator 波形核对了 3 ns 提交值为 3。移除断点后恢复原生反向导航，真实 VCS 检查点定向回归通过。
- [ ] **反向余项。** 检查点可用范围之外仍由 VCS 原生反向继续处理。反向恢复后的正向命中计数、同 tick 任意语句位置与已有命中记录的关联继续对齐。

类型检查和构建通过。集中回归 210 项通过，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-reverse-hit.jj3KFm`，包括 `desktop.json`、`join.log`、`waveform-check.log`、`focused.log`、`opentitan-replay.log` 和 `node.log`。

### 长期对齐批次 212

- [x] **VCS 周期断点计数随检查点恢复。** 在原生 VCS T-2022.06-SP2 中，保存 6 ns 的检查点并在 7 ns 暂停后，恢复到 6 ns 会沿用后续的跳过计数。Workbench 在同一源码位置累计符合表达式条件的事件，在保存检查点时记录计数，恢复后重新启用原生周期断点并应用对应的跳过次数。
- [x] **桌面对照。** 标准 VS Code 启动配置下，`% 2` 在 3 ns 首次暂停，在 6 ns 建立手动检查点后于 7 ns 再次暂停。恢复 6 ns 检查点和反向继续返回 3 ns 断点检查点后，再次正向运行都在 7 ns 暂停。移除断点后继续到 8 ns。Verdi 的 VCS 和 Verilator 波形导出均在 1、3、5、7 ns 满足表达式条件。OpenTitan 源码反向回放通过。
- [ ] **反向余项。** `N`、`== N`、`>= N` 的正向重放计数、任意原生反向位置的计数，以及同 tick 不同语句位置的区分继续对齐。

类型检查和构建通过。集中回归 210 项通过，238 项按夹具配置跳过。证据位于 `/tmp/ww-vcs-replay-count.RFTJ9q`，包括 `mid.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 213

参照本机《Verdi SystemVerilog Testbench Interactive Debug》手册第 103 页的检查点恢复工作流。该节描述恢复仿真及移除后续检查点。断点计数的行为使用本机 VCS 单独核查。

- [x] **VCS 一次性与阈值断点的检查点重放。** 原生 `stop -once` 命中后删除断点，恢复到此前的检查点也无法再次命中。Workbench 在支持反向检查点的 VS Code 会话中保留同一个原生断点 ID。一次性断点命中时禁用，检查点恢复后按保存的计数决定是否重新启用。`>= N` 与 `% N` 用同一份检查点计数重设下一次暂停。
- [x] **实机验收。** 在 VNC 桌面用 VS Code 标准启动配置测试了 `1`、`3`、`== 3`、`>= 3` 和 `% 2`。一次性断点在恢复到命中前后分别重现和保持已消耗状态，恢复到断点本身后继续也只命中一次。`>= 3` 从阈值前重放仍在 5、7 ns 暂停，从阈值后恢复则在 7 ns 暂停。Verdi 的 VCS 与 Verilator 波形导出在 0–8 ns 的三路采样一致。定向回归覆盖一次性断点恢复前后，OpenTitan 源码反向回放通过。
- [ ] **反向余项。** 新计数仅随已记录该断点的 Workbench 会话检查点恢复。检查点建立后新增或改写的断点、任意原生反向位置的计数，以及同 tick 不同语句位置的区分继续对齐。原生 UCLI 从 6 ns 反向到 2 ns 时，Tcl 命中计数保留为 3，随后重放到 6 ns 累加到 5。

类型检查和构建通过。集中回归 210 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-exact-replay.6C1U6h`，包括 `native/native-exact.log`、`native/reverse-observer.log`、`desktop.json`、`waveform-check.log`、`focused.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 214

- [x] **VCS 按时间反向定位和命中计数恢复。** 原生 `run -reverse -absolute` 在启用了阈值源码断点时可能提前停在 5 ns。VS Code 的按时间回退改用临时时间断点定向到目标。Workbench 在 UCLI 记录每次符合条件的命中时刻，到达目标槽入口后按严格早于该槽的记录重建计数及原生跳过状态。
- [x] **实机验收。** 在 VNC 桌面用标准 `launch.json` 分别回到 2 ns 与 3 ns，一次性 `3` 重放到 5 ns，`>= 3` 重放到 5 和 7 ns，`% 2` 重放到 3 和 7 ns。原生探测确认回到 3 ns 的槽入口后，3 ns 的条件命中会再次执行。在 7 ns 按源代码行回退触发了同槽计数提示，随后按时间回到 3 ns 并重现 5 和 7 ns 的阈值暂停。Verdi 导出的 VCS 与 Verilator 波形逐槽一致。OpenTitan 源码反向回放通过。
- [ ] **反向余项。** 在目标时间槽内反向到具体语句时，VCS 的时间和源码位置不足以区分同槽内命中顺序，Workbench 保留此前可确认的命中记录并提示。检查点建立后新增或修改的断点，以及槽内精确计数继续对齐。

类型检查和构建通过。集中回归 210 项通过，0 项失败，238 项按夹具配置跳过。VCS DAP 按时间重放定向回归、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-reverse-timeline.xdtcqu`，包括 `native/threshold-reverse.log`、`native/target-point.log`、`native/odd.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 215

- [x] **同一 tick 的已保存源码断点。** VCS 的三个任务调用在 5 ns 停在同一文件、行、列和作用域。原生检查点可恢复各次调用并取得不同的 `marker` 值。Workbench 在手动检查点中保留当前命中位置及其相对顺序，反向继续可以在同一 tick 内恢复前一次命中。当前线程的顶层栈帧使用 VCS `senv` 的实际语句行，避免停在任务体却显示模块声明行。
- [x] **实机验收。** 在 VNC 桌面用标准 `launch.json` 正向命中三次，`marker` 分别为 0、1、2。恢复第三次命中之后的手动检查点，反向继续回到第三次命中。恢复第二次命中的手动检查点，反向继续回到第一次，并可正向重放到第二次。独立 DAP 回归重复了这一过程。Verdi 导出的 VCS 与 Verilator 波形在 0、5、6 ns 的槽末采样一致。OpenTitan 源码反向回放通过。
- [ ] **反向余项。** 任意原生反向单步或按源码、信号定位，如果没有对应的执行顺序，仍可能无法区分同一 tick 内的相同位置。检查点建立后新增或修改的断点仍待对齐。

类型检查和构建通过。集中回归 211 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-same-tick.F8MMJ2`，包括 `native.log`、`desktop.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 216

- [x] **恢复早于断点定义的检查点。** 已复现原生 VCS 在检查点之后新增的一次性断点命中后仍保持禁用。Workbench 保存每个检查点已有的断点定义和命中计数，包括尚未绑定任何断点时建立的检查点。恢复时保留当前定义。保存后新增或编辑的定义从零开始统计，保存时已绑定且计数已知的定义恢复原计数。
- [x] **实机验收。** VNC 桌面的标准 `launch.json` 验证新增和编辑的一次性断点原先命中 7 ns，恢复 2 ns 的旧检查点后命中 5 ns，断点 ID 在恢复前后保持一致。一次性日志断点也从 7 ns 重新定位到 5 ns。定向用例补验同一 tick 编辑后回到零时刻再命中第一次调用。经 Verdi 导出的 VCS 与 Verilator 波形逐槽一致，OpenTitan 源码反向回放通过。
- [ ] **反向余项。** 断点计数与定义的快照随 Workbench 在当前会话中创建的检查点保存。任意原生位置的槽内命中顺序，以及缺少快照或槽内计数有歧义的检查点继续对齐。

类型检查和构建通过。集中回归 211 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-edited-checkpoint.f6Kxbi`，包括 `native.log`、`desktop.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 217

- [x] **VCS 原生检查点的断点计数。** 原生 UCLI 从 6 ns 恢复到启动检查点时，HDL 回到 0 ns，Tcl 累计值仍为 3，重跑到 6 ns 后变为 6。Workbench 在会话启动时为原生零时刻检查点记录空快照。对其余时间不晚于当前暂停点的原生检查点，在已有命中记录能判定时恢复计数。
- [x] **实机验收。** 在 VNC 上用标准 `launch.json` 启动 VCS。恢复 VCS 自己在 4 ns 生成的停点检查点后，`3` 在 5 ns 暂停，`% 2` 在 7 ns 暂停。恢复到 VCS 的启动检查点后，`3` 再次在 5 ns 暂停，`% 2` 再次在 3 和 7 ns 暂停。经 Verdi 导出的 VCS 与 Verilator 波形逐槽一致。OpenTitan 源码反向回放通过。
- [ ] **反向余项。** 同槽命中顺序有歧义时仍显示诊断。无可用快照的前向恢复及其他未验证的检查点来源继续核查。

类型检查和构建通过。集中回归 211 项通过，0 项失败，238 项按夹具配置跳过。VCS DAP 启动检查点、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-native-checkpoint.Cdcz2o`，包括 `origin.log`、`stop.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 218

- [x] **原生内存检查点的生命周期。** VCS T-2022.06-SP2 从 6 ns 回退到 2 ns 会删除 4 ns 的原生停点检查点。再正向到 4 ns 后生成新 ID。同槽回到 4 ns 时原检查点仍存在。Workbench 在移动前查验原生列表，拒绝失效 ID 并保留当前命中位置和计数。
- [x] **前向恢复能力。** 原生 VCS 关闭虚拟检查点后，可通过 `checkpoint -session -save_add` 将检查点存盘。回退到 2 ns 后重新载入该文件，再 `checkpoint -join` 可前向恢复到 4 ns。实测缺少真实基准时，存盘单个虚拟检查点被 VCS 拒绝。
- [x] **桌面与回归验收。** VNC 在 2 ns 恢复旧 ID 时收到诊断，暂停位置未变化。重跑生成的新检查点可恢复，恢复后的 `3` 与 `% 2` 分别在 5 ns 和 7 ns 暂停。DAP 回归确认，同 tick 选择失效检查点后，反向继续仍能回到前一次命中。OpenTitan 源码反向回放和 Verdi 的 VCS、Verilator 波形对照通过。
- [ ] **余项。** Workbench 的跨分支存盘及载入仍待实现，包括断点计数和同一 tick 内命中顺序。

类型检查和构建通过。集中回归 211 项通过，0 项失败，238 项按夹具配置跳过。证据位于 `/tmp/ww-vcs-forward-checkpoint.Td7Vq4`，包括 `forward.log`、`rebuild.log`、`same-tick.log`、`persist.log`、`persistent-real.log`、`desktop.json`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 219

- [x] **VCS 会话内保留后续检查点。** 核实本机 UCLI 的 `config keepfuture on` 能在回退后保留原始检查点。新增 `vcsKeepFuture` 启动选项，使用原检查点面板前向恢复。Workbench 保存的检查点还会恢复命中计数、条件命中的时刻和已记录的断点顺序。
- [x] **桌面对照。** VNC 中从 8 ns 回退到 2 ns，前向恢复 4 ns 的检查点后一次性断点 `3` 在 5 ns 暂停。前向恢复 6 ns 检查点后，`% 2` 在 7 ns 暂停。重复回退到 4 ns 再运行，周期断点仍在 7 ns 暂停。原生 VCS 在重遇原暂停位置时可能先报告 `Reached active point`。
- [ ] **余项。** VCS 磁盘会话载入会替换原生断点和配置。跨会话载入、无 Workbench 快照的前向检查点和任意原生槽内位置仍待对齐。

类型检查和构建通过。集中回归 212 项通过，0 项失败，238 项按夹具配置跳过。VCS DAP 同槽前向恢复、OpenTitan 源码反向回放、OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-retained-checkpoint.Mb1e0H`，包括 `keepfuture.log`、`native.log`、`active-point.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 220

- [x] **VCS 原生停点检查点的前向计数恢复。** 启用 `vcsKeepFuture` 后，Workbench 比较正向运行前后的原生检查点列表，将新检查点与实际的停点 ID 和暂停时刻对应。唯一匹配时保存计数、命中时刻与可用的命中顺序。前向恢复遇到缺少证据的检查点时，控制台提示计数缺口。
- [x] **桌面对照。** VNC 基线中，从 2 ns 前向恢复 VCS 在 4 ns 自动生成的检查点后，一次性断点 `3` 延迟到 7 ns 才暂停。修复后两次前向恢复均在 5 ns 暂停，`% 2` 均在 7 ns 暂停。OpenTitan 源码反向回放通过，经 Verdi 导出的 VCS 与 Verilator 波形逐槽一致。
- [ ] **余项。** 跨会话存盘与载入、无法和实际暂停关联的原生检查点，以及任意原生槽内位置仍待对齐。

类型检查和构建通过。集中回归 212 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-keepfuture-native.L7kQpj`，包括 `baseline-failure.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 221

- [x] **VCS 跨会话检查点。** 通过现有的保存仿真检查点命令生成 VCS 原生存档及 Workbench 清单。在另一 VS Code 会话中用 `checkpointPath` 载入。核对 `simv` 摘要和恢复位置，为首次运行前重新绑定的相同源码断点恢复保存时的计数。
- [x] **实机验收。** VNC 标准启动配置在 6 ns 保存并结束会话，另一会话回到 6 ns，周期断点 `% 2` 在 7 ns 暂停。真实 VCS DAP 定向回归重新打开 5 ns 第二次调用的存档，继续后停在第三次调用。OpenTitan 源码反向回放通过，经 Verdi 导出的 VCS 和 Verilator 波形逐槽一致。
- [ ] **余项。** 跨会话存档保存一个暂停点与已知计数。完整的早期检查点链、命中时刻日志、不同 VCS 构建和任意同槽位置继续对齐。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-durable.VzVb58`，包括 `import.log`、`desktop.json`、`focused-final.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 222

- [x] **VCS 跨会话保存断点命中时刻。** 存档为有完整记录的断点保存有序的命中时刻，包括同一 tick 内的重复命中。重新绑定相同源码断点时恢复时刻和计数。旧存档仍可恢复其保存的计数。
- [x] **实机验收。** 在 VNC 通过 `launch.json` 打开 6 ns 存档，`% 2` 在 7 ns 暂停。从 8 ns 按时间回退到 6 ns 后继续，`% 2` 再次在 7 ns 暂停。定向回归验证存档保存了两条 5 ns 命中，重开后能继续到第三次调用并从 7 ns 回退到 6 ns。OpenTitan 源码反向回放通过，经 Verdi 导出的 VCS 与 Verilator 波形逐槽一致。
- [ ] **余项。** 完整的早期仿真检查点链、不同 VCS 构建间的恢复及任意同槽位置仍待对齐。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-durable-hits.ZGU4Sz`，包括 `desktop.json`、`saved.wwvcscheckpoint/manifest.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 223

- [x] **VCS 跨会话保留较早的仿真检查点。** VCS 的完整会话保存命令保留可归档的旧检查点，并为当前暂停点分配新 ID。Workbench 识别新的当前点，并为已记录的旧检查点保存当前断点定义对应的计数。在新会话中，按原 ID 恢复旧检查点时使用相应计数。单点旧存档仍可读。
- [x] **实机验收。** 原生 VCS 跨进程载入后依次恢复 6、4、2 ns。VNC 标准启动配置重开 6 ns 存档，继续到 7 ns，随后恢复 2 ns 的旧检查点并重现 3、7 ns 的周期命中。VCS DAP 定向测试也覆盖了重开后恢复较早检查点。OpenTitan 源码反向回放通过，Verdi 的 VCS 与 Verilator 波形导出逐槽一致。
- [ ] **余项。** 跨会话的自动反向继续仍需重建已命中断点的顺序。多个前向分支的独立命中时刻、不同 VCS 构建间的恢复及任意同槽位置继续对齐。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-chain.91HgAe`，包括 `replay.log`、`desktop.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 224

- [x] **VCS 跨会话反向继续。** 存档保留仍可用的断点检查点、各分支已记录的命中顺序和保存时的位置。重新打开后，按完全相同的源码断点定义关联新会话的断点 ID。反向继续使用存档中的顺序区分同一 tick 内的多次命中。
- [x] **实机验收。** VNC 标准启动配置和独立 DAP 回归均验证了 5 ns 同一行的三次调用。重开第三次调用的存档，反向继续回到第二次调用，随后正向运行重新命中第三次。OpenTitan 源码反向回放通过。
- [ ] **余项。** 跨会话的各前向分支仍需恢复各自完整的条件命中时刻。不同 VCS 构建间的恢复和任意原生槽内位置继续对齐。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-archive-reverse.N0UMcK`，包括 `desktop.json`、`saved.wwvcscheckpoint/manifest.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 225

- [x] **VCS 分支存档的条件命中时刻。** Workbench 在存档中按检查点 ID 保存分支的命中时刻，并在重新绑定相同断点时恢复。每条日志按对应检查点的计数校验。旧存档仍可读取已有的计数及命中记录。
- [x] **实机验收。** 原生 VCS 跨进程载入后可从 2 ns 恢复到保留的 6 ns 检查点。VNC 标准启动配置验证了 2 ns 的存档包含 1 ns 的命中，6 ns 分支检查点包含 1、3、5 ns 的命中。新进程从 2 ns 前向恢复到 6 ns，再回退至 4 ns 后，`% 2` 仍在 7 ns 暂停。OpenTitan 源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。
- [ ] **余项。** 不同 VCS 构建间的恢复、VCS 原生未记录的检查点以及任意同槽位置继续核查。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发及 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-archive-branches.hbXzPr`，包括 `reopen.log`、`desktop.json`、`saved.wwvcscheckpoint/manifest.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 226

- [x] **VCS 存档构建识别。** 新存档记录 `simv` 及相邻 `.daidir` 中共享库的摘要。恢复前核对路径和内容。存盘前核对构建与启动时一致。已有存档仍可按其记录的摘要验证。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 接受了同一 RTL 独立编译的程序。载入行为不同的程序时，仿真恢复后仍产生旧构建的值 7，行为不同的程序独立运行则得到 107。VNC 标准启动配置分别验证了拒绝重新编译的 `simv`、拒绝 `simv` 相同但生成库来自另一构建的混合目录，以及原构建恢复到 6 ns 后在 7 ns 命中断点。OpenTitan 源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。
- [ ] **余项。** 存档校验覆盖可执行文件及标准构建目录内的共享库。其他 VCS 版本及外部运行依赖的兼容性、VCS 原生未记录的检查点和任意同槽位置继续核查。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-build-identity.YD9UzL`，包括 `rebuilt/cross.log`、`altered/cross.log`、`altered/control.log`、`digest.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 227

- [x] **VCS 检查点的运行依赖。** VCS 存档记录 `plusargs` 和 `stimulusFiles` 中登记的文件摘要。外部 DPI/PLI 共享库和仿真输入均可登记。保存前校验文件自启动以来的变化，恢复前校验依赖与参数。旧存档按其已有记录校验。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在原 DPI 库替换后接受旧存档，恢复后仍返回旧结果 7。新库独立运行返回 107。VNC 验证了文件变更时拒绝存盘和恢复、参数不一致时拒绝恢复，以及匹配配置从 4 ns 恢复到 7 ns 并返回 7。OpenTitan 源码反向回放和 Verdi 导出的 VCS 与 Verilator 波形对照通过。
- [ ] **余项。** 目前的外部文件校验依据 `stimulusFiles` 声明。自动发现外部运行依赖、其他 VCS 版本的兼容性、原生未记录检查点和任意同槽位置仍待核查。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan/Nova 组合触发和 Nova 原生 FSDB 追踪通过。证据位于 `/tmp/ww-vcs-runtime-deps.XO2m9j`，包括 `run/resume-changed.log`、`run/control.log`、`desktop.json`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 228

- [x] **自动核对 VCS 进程加载的共享库。** Linux 上从 VCS 原生仿真进程的映射表识别可执行的 `.so` 和数字版本后缀，存档记录原路径和 SHA-256 摘要。存盘时拒绝已移除的映射及可确认的内容变更，恢复前核对原路径上的文件。早期存档按其已有记录校验。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在 0 ns 和 4 ns 均可读到外部 DPI 库的可执行映射。VNC 使用标准 `launch.json` 且未配置 `stimulusFiles`。运行期间替换库会拒绝存盘。启动新的原库会话后成功在 4 ns 存盘，随后拒绝用替换后的库或不同的 `plusargs` 恢复。使用原库和原参数恢复到 4 ns 后运行到 7 ns，DPI 返回 7。自动识别和恢复拒绝也有定向回归。
- [ ] **可见范围。** 自动核对依赖 Linux 进程映射及原始文件路径，覆盖存盘时仍映射的库。其他输入和已卸载的库可通过 `stimulusFiles` 登记。加载器换路径、其他 VCS 版本的兼容性、原生未记录的检查点和任意同槽位置仍待核查。

类型检查、构建和定向 VCS 检查点回归通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪，以及经 Verdi 导出的 VCS 与 Verilator 波形逐槽对照均通过。证据位于 `/tmp/ww-vcs-mapped-deps.7psMJ1`，包括 `observe.log`、`desktop.json`、`saved.wwvcscheckpoint/manifest.json`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 229

- [x] **VCS 启动库换路径与存档再次保存。** 本机《Verdi SVTB Interactive Simulation Debug User Guide》第 109–111 页描述跨会话恢复仿真状态。原生 VCS T-2022.06-SP2 启动时可加载另一目录的 DPI 库，导入旧存档后仍运行原库的代码，且恢复后的进程映射已经没有原库路径。Workbench 在导入前核对启动库的实际路径和 SHA-256，重新存盘时保留来源存档的库依赖。
- [x] **实机验收。** VNC 标准 `launch.json` 保持原库文件完好，验证改用另一条路径时拒绝恢复，包括库摘要相同的情况。原配置恢复到 4 ns 后再次保存，从第二份存档恢复后运行到 7 ns，读取值 7。另用上批未保存启动库列表的真实存档验证读取兼容和再次保存。
- [ ] **剩余范围。** 自动识别依赖 Linux 上可读取的进程映射。启动后才加载又在采集前消失的共享库及外部输入仍通过 `stimulusFiles` 登记。跨 VCS 版本恢复和任意同槽位置仍待核查。

- [ ] **FSDB 收尾与接续。** 手册第 109 页还描述恢复后继续转储 FSDB。原生 VCS 从 4 ns 的检查点恢复后，Verdi 导出同一份 FSDB 的 0–8 ns 样本。Workbench DAP 同样可从 4 ns 恢复并继续转储，但 `terminate` 返回后立即复制 FSDB 时，Verdi 判定快照仍在写入。需要让显式停止等待 VCS 完成文件收尾，再核对归档携带波形的行为。

类型检查和构建通过。集中回归 213 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪，以及经 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-loader-path.1qncSX`，包括 `native-at-save/alternate.log`、`native/alternate-fresh.log`、`desktop.json`、`legacy.log`、`fsdb-probe/corrected/resume.log`、`fsdb-probe/dap/before-export.log` 和 `node-final.log`。

### 长期对齐批次 230

- [x] **VCS 停止与 FSDB 收尾。** 显式 `terminate`、`disconnect` 和 UCLI close 先请求 VCS 正常退出。等待子进程及其输出结束后才确认成功。VCS 在 30 秒内未退出时，Workbench 发出终止信号并报告输出可能不完整。
- [x] **FSDB 接续验收。** VNC 用标准 `launch.json` 在 4 ns 保存，收到 Stop 的 DAP 响应后立即复制 FSDB。Verdi 读取到样本 0–3。新会话恢复到 4 ns，运行到 8 ns 并再次停止，Verdi 读取到样本 0–7。定向 DAP 回归移走原输出后恢复，VCS 从存档重建并接续了相同的早期样本。独立原生 UCLI 也在原 FSDB 移走后恢复到 4 ns，Verdi 在重建的 FSDB 中读取到 0–8 ns 的递增样本。
- [ ] **剩余范围。** 已验收同一工作目录和单个由 VCS 控制的 FSDB。跨目录恢复、多转储文件和原生 VCS 超时退出仍待实机验收。

类型检查和构建通过。集中回归 214 项通过，0 项失败，238 项按夹具配置跳过。移走原 FSDB 的定向回归另行通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和经 Verdi 导出的 VCS 与 Verilator 波形逐槽对照通过。本机 VCS 构建的辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的 `simv` 完成上述验收。证据位于 `/tmp/ww-vcs-stop-fsdb.tKypW9`，包括 `desktop.json`、`before.vcd`、`after.vcd`、`focused-recreate.log`、`missing-wave/resumed.vcd`、`fixture/compile.log` 和 `node-final.log`。

### 长期对齐批次 231

- [x] **多 FSDB 跨目录恢复。** VCS T-2022.06-SP2 与 Workbench 均验证了从 4 ns 存档在另一个 `cwd` 重建两份相对路径 FSDB，保留各自的转储范围并接续样本。VNC 标准 `launch.json` 在停机响应后立即复制两份 FSDB 并用 Verdi 导出样本，续跑期间原目录中两份文件的字节一致。定向 DAP 回归还移走了其中一个原始文件。
- [x] **停机超时实测。** 暂停本轮夹具的原生仿真子进程使其无法响应 UCLI 退出。Workbench 在 30 秒后报告仿真输出可能不完整，操作返回时该 VCS 进程已退出。
- [ ] **绝对路径和跨版本的范围。** 原生 VCS 保存相对及绝对转储路径。切换 `cwd` 时，绝对路径的 FSDB 仍写往保存时的原位置。原生实验中，原目录的相对路径 FSDB 摘要一致，绝对路径文件内容增加了续跑样本。已在工作流中记录用相对路径和独立 `cwd` 保存两份运行输出的方法。跨 VCS 构建、任意同槽位置仍待核查。

类型检查和构建通过。集中回归 214 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪以及经 Verdi 导出的 VCS 与 Verilator 波形对照通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的 `simv` 完成波形和退出验收。证据位于 `/tmp/ww-vcs-fsdb-relocate.PmFPVW`，包括 `native-values.txt`、`desktop.json`、`focused.log`、`timeout-run/probe.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 232

- [x] **VCS 仿真控制撤销和重做。** 本机《Verdi SVTB Interactive Simulation Debug User Guide》第 139、149–150 页描述最近仿真控制命令的撤销和重做。VCS T-2022.06-SP2 UCLI 未列出独立的 undo/redo 命令。原生 `checkpoint -join` 在两个 5 ns 的任务调用间往返，分别读出 `marker=0` 和 `1`。Workbench 的 `vcsUndoHistory` 在同一调试会话保留最近八次移动及关联断点状态，通过 VS Code 命令面板或调试适配器操作。
- [x] **实机验收。** VNC 标准 `launch.json` 的条件断点在 5 ns 命中两次。通过命令面板撤销和重做，分别读到 `marker=1` 和 `2`，断点 ID 一致。从撤销位置单步后，旧重做路径不可用。定向 DAP 回归还验证了多次撤销到 0 ns，再重做到正确的 5 ns 调用。
- [ ] **剩余边界。** 撤销重做覆盖本会话已保存的位置。VCS 保留后续检查点时，正向运行可能先停在原生 active point，并报告普通暂停。VHDL、约束求解、断言专用暂停和任意未记录的同槽位置仍待独立核查。命令撤销历史的跨会话恢复尚未接入。

类型检查和构建通过。集中回归 215 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放及 Nova 原生 FSDB 追踪通过。经 Verdi 导出的 VCS 与 Verilator 波形逐槽一致。证据位于 `/tmp/ww-vcs-same-tick-reverse.NjmYIT`，包括 `exact.log`、`desktop.json`、`focused-final.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-verified.log`。

### 长期对齐批次 233

- [x] **跨会话保留仿真撤销与重做历史。** VCS 存档保留命令位置的有序检查点 ID 和存盘时的索引。恢复配置启用 `vcsUndoHistory` 后，在导入原生会话后查验 VCS 仍提供的检查点，恢复当前点两侧的连续记录。旧存档仍可读取。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在第一个 5 ns 调用存盘，重开后可前向恢复第二次调用。VNC 使用标准 `launch.json` 打开 Workbench 在撤销后保存的存档，在同一 5 ns 的两个暂停点间撤销和重做，变量分别为 1 和 2。再次存盘并重开后，同样的历史仍可用。定向 DAP 回归还验证重开后撤销至 0 ns，再重做到两个同槽命中，并在新单步后清除旧重做路径。
- [ ] **剩余边界。** 可导航范围取决于 VCS 导入后仍保有的检查点。VHDL、约束求解和断言专用暂停及任意未记录的同槽位置继续核查。

类型检查和构建通过。集中回归 215 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。另行验证存档中越界索引、未知检查点及重复 ID 在原生导入前被拒绝。证据位于 `/tmp/ww-vcs-persistent-undo.YF3lLd`，包括 `restore.log`、`desktop.json`、`validation.log`、`focused.log`、`waveform-check.log`、`opentitan-replay.log` 和 `node-final.log`。

### 长期对齐批次 234

- [x] **断言失败暂停的撤销和重做。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 149–150 页。标准 `launch.json` 可声明 `vcsAssertionBreakpoints`，按断言层次路径在失败时暂停。Workbench 保留每次命中的断言路径和当时的原生报告。撤销、重做和跨会话恢复显示带标记的原始报告，并按路径关联当前会话中重新绑定的断点。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在 5 ns 先停于 `short_check`，后停于 `long_check`。从后者的检查点切回前者后，VCS 的 `long_check` 累计报告仍显示一次失败。VNC 实测撤销后存盘、调换配置顺序再重开，同槽两次失败始终显示各自的路径和报告，并关联到新的断点 ID。定向 DAP 回归另验证继续撤销到 4 ns。 用真实 OpenTitan 仲裁器 RTL 重建反向仿真，VCS 在 275 ns 停于 `RoundRobinPointerWins_A`，撤销后存档并重开，重做回到 275 ns 并显示同一份命中报告。
- [ ] **剩余范围。** 恢复显示的是命中时保存的报告。原生累计断言计数的槽内回滚仍受 VCS 限制。约束求解器、VHDL 及缺少检查点的任意同槽位置继续核查。

类型检查和构建通过。集中回归 216 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的两个 `simv` 均完成断言验收。证据位于 `/tmp/ww-vcs-assertion-undo.1v8VO3`，包括 `joins.log`、`desktop.json`、`focused-final.log`、`opentitan/desktop-dap.log`、`waveform-check.log` 和 `node-verified.log`。

### 长期对齐批次 235

- [x] **求解器断点与历史诊断。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 112、149–150 页。标准 `launch.json` 的 `vcsSolverBreakpoints` 按随机化调用序号绑定 VCS 原生断点。Workbench 命中后进入求解器并保存调用位置、统计、冲突约束和变量。撤销、重做和重开存档按调用序号恢复诊断和当前会话的断点 ID。
- [x] **实机验收。** VNC 标准启动配置在 10 ns 停入 `randomize #1`，定位 `lower_limit`、`upper_limit` 及 `value`。撤销到 9 ns 并重做后报告一致。从 9 ns 保存并重开，再重做回到 10 ns，诊断逐字一致。定向 DAP 回归覆盖同一流程。
- [ ] **原生范围。** VCS T-2022.06-SP2 能恢复求解调用检查点并报告 `RandomizeCall` 域。保留后续检查点时，VCS 在历史位置以 `UCLI-REV-RO` 拒绝实时约束查询。原生实验中关闭保留模式会退出求解域。实时修改和重新求解、分布调试、VHDL 及未记录的同槽位置继续核查。

类型检查和构建通过。集中回归 217 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的 `simv` 完成求解器验收。证据位于 `/tmp/ww-vcs-solver-checkpoint.cfoEyu`，包括 `probe2.log`、`restore-solver.log`、`desktop.json`、`focused.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 236

- [x] **实时约束修改和重新求解。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 120–121、132–134 页。Workbench 在 VS Code 命令面板接入 VCS 原生表达式启用、禁用和 `step -solver -re_randomize -dist_num`。每次可请求 1–1000 个样本，VCS 的诊断及采样值显示在调试控制台。
- [x] **原生和桌面验收。** VCS T-2022.06-SP2 在 10 ns 停入求解器。两个原始约束冲突，采样为空。禁用 `upper_limit` 表达式 1 后得到 8 个满足 `value > 10` 的值，再启用后恢复冲突。原生 UCLI 和 VS Code 图形桌面的三组结果一致。定向回归确认诊断仍可随检查点恢复。恢复后的历史位置限制实时采样。
- [ ] **剩余范围。** 当前呈现原生采样文本。Verdi 手册中的分布图、求解变量关系和差异标注、临时添加表达式仍待对齐。

类型检查和构建通过。集中回归 217 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-rerandom.J9j77B`，包括 `reverse/control.log`、`reverse/after.txt`、`desktop.json`、`focused.log`、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 237

- [x] **重新随机化分布视图。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 134–135 页。Workbench 读取 VCS 原生分布表，在 VS Code 中按变量展示样本计数。整数支持设置最小值、最大值和箱宽，可重置并查看范围外样本数。分箱使用整数精度。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在 2 ns 的求解器导出 8 个样本。VS Code 标准 `launch.json` 启动后，从命令面板重新随机化，结果与原生导出一致。桌面实测切换了有符号整数与 64 位变量，自定义区间显示 4 个范围外样本，重置恢复默认。64 位相邻样本保留各自的精确计数。
- [ ] **剩余范围。** 视图覆盖 VCS 分布表实际返回的变量列。变量到约束的关系、原始求解与重求解差异标注、添加表达式和更多复合变量格式继续核查。

类型检查和构建通过。集中回归 219 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-distribution.LnivWJ`，包括 `samples.csv`、`desktop.json`、`distribution-range.png`、`distribution-wide.png`、`focused.log`、`node-final.log` 和 `waveform-check.log`。

### 长期对齐批次 238

- [x] **求解变量与约束关系。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 127–129、134 页。分布视图可按选中变量查询 VCS 原生约束表达式、相关变量及一起求解的变量，打开原生报告，并跳到约束块声明。仿真移动、编辑约束或重新采样后，旧分布的查询会提示状态已变更。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 在 2 ns 将 `offset` 和 `peer` 报告为一起求解。VS Code 桌面展示 `peer == offset + 2` 和对应关系。从 `offset` 跟到 `peer` 后可反向关联 `offset`，点击位置跳到 `related.sv` 第 9 行。新采样后旧关系请求被拒绝。
- [ ] **剩余范围。** 当前源码位置是 VCS 报告的约束块声明行。跨多层传递关系、原始求解与重求解差异标注、添加表达式和更多复合变量格式仍待对齐。

类型检查和构建通过。集中回归 220 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-relations.JQpUJv`，包括 `related.log`、`desktop.json`、`relation-offset.png`、`relation-peer.png`、`relation-source.png`、`focused.log` 和 `node-final.log`。

### 长期对齐批次 239

- [x] **原求解值和重求解差异。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 132–133 页。Workbench 使用 VCS 原始变量报告为分布视图标注原值，并统计与原值相同和不同的样本数。对十进制、带位宽的整数和枚举数值使用精确比较。原解缺失、出现同名歧义或原求解无值时显示对应状态。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 的原值 `64'h20000000000003` 等于十进制 `9007199254740995`。VS Code 桌面重求解 8 次，图中显示 3 个值相同、5 个不同，与原生分布逐项一致。
- [x] **采样下界修正。** 本机 VCS 拒绝分布命令中的 1 次采样，且单次重新求解命令不产生分布表。Workbench 的分布采样范围改为 2–1000，原生 2 次和 8 次采样均实测可导出。
- [ ] **剩余范围。** 当前差异标注针对有原值和样本的变量。单次重求解的独立结果树、变量间多层关系、临时添加表达式及更多复合变量格式继续核查。

类型检查和构建通过。集中回归 221 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。真实 VCS 冲突用例在修改约束后导出两个样本，原求解仍报告无值。证据位于 `/tmp/ww-vcs-solver-baseline.gm9r0P`，包括 `native.log`、`single.log`、`repeated.log`、`desktop.json`、`comparison-wide.png`、`conflict/check.log`、`focused.log` 和 `node-verified.log`。

### 长期对齐批次 240

- [x] **添加和移除临时约束。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 114–116 页。VS Code 的 **VCS Constraint Solver** 菜单可为指定类对象添加一个含一条或多条表达式的运行时约束块，并从当前会话的列表中移除。Workbench 使用 VCS 原生 `constraints add` 和 `constraints delete`，修改后重新采样即可比较结果。
- [x] **实机验收。** 原生 VCS T-2022.06-SP2 与 VS Code 图形桌面均验证，加入临时约束后 8 个样本均为 `offset=-2`、`peer=0`。移除后逐项恢复到原先的分布。定向回归另验证带嵌套集合的表达式及移除后恢复历史求解诊断。
- [x] **保存修正。** 原生 VCS 在保存约束编辑自动产生的部分内部检查点时留下不完整的文件。Workbench 在编辑过临时约束的会话中保存前移除这类原生内部检查点，并保留 Workbench 已登记的检查点。实测仍可重开存档并恢复 10 ns 的求解器诊断。
- [ ] **剩余范围。** 临时约束列表按实时调试会话管理。未移除的运行时约束在跨会话情况下的行为、单次重求解的独立结果树及多层变量关系继续核查。

类型检查和构建通过。集中回归 221 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-runtime-constraint.ORXqNJ`，包括 `native.log`、`desktop.json`、`save-after-edit.log`、`save-without-aux/save.log`、`focused-final.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-verified.log`。

### 长期对齐批次 241

- [x] **临时约束跨会话恢复。** 从可写求解器位置存盘时，Workbench 使用原生约束变更报告核对仍生效的临时块，并在清单保存其对象、表达式和原 ID。重开时使用 VCS 恢复的约束状态，菜单可继续识别原来的临时块。
- [x] **实机验收。** VCS T-2022.06-SP2 从 2 ns 恢复后保留 `offset=-2`、`peer=0`。VS Code 桌面重开检查点，8 个样本与保存前逐项一致。移除临时块后，结果逐项恢复到添加前。定向回归还验证了保留后续检查点的只读恢复可以查看约束列表，并拒绝重新采样。
- [ ] **剩余范围。** 归档覆盖在实时求解器位置经 VCS 核验的临时约束。任意历史位置的编辑、单次重求解独立结果视图及多层变量关系继续核查。

类型检查和构建通过。集中回归 222 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪和 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-constraint-archive.4sUUrd`，包括 `writable.log`、`changes-probe.log`、`dap.log`、`desktop.json`、`focused.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 242

- [x] **实时单次重求解和差异表。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 120–121、132–133 页。Workbench 从同一层次对象读取实际的前后值，逐字段标出变化。实验确认原生 `constraints show -variables` 在单次重求解后仍指向原解。VCS 发出 `CNST-CIF` 时，Workbench 显示本次无解并保留原始诊断。
- [x] **真实 VCS 和 VS Code 桌面验收。** 使用标准 `launch.json` 在 2 ns 进入求解器。加入临时约束后，原生 UCLI 与 Workbench 均读到 `offset` 从 1 变为 -2，`peer` 从 3 变为 0，直接读取的 64 位字段、枚举和标志位一致。冲突夹具验证了无解处理和连续执行的比较基准。
- [x] **避免重求解挤掉撤销历史。** 单次和分布重求解完成后释放本次新建的 VCS 内部求解检查点。接近原生容量时临时留出一个位置，操作完成后恢复配置。满容量对照验证已有的检查点仍在，包含名称恰好与内部检查点相同的手动检查点。常规容量下，连续重求解后仍可撤销到 9 ns、重做到 10 ns，并归档重开。
- [ ] **剩余范围。** 单次对照表覆盖用户指定对象上可直接读取的顶层随机字段。原始解长期标注、复合变量展开，以及 `Relation_R` 的关系树仍待核查。原生检查点已满时，直接从求解器回退也可能生成内部检查点并淘汰目标。本机在省略重求解的对照中同样复现，需单独修复回退路径。

类型检查和构建通过。集中回归 222 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪，以及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-single-solve.pnE8Qz`，包括 `values.log`、`conflict.log`、`desktop.json`、`comparison.png`、`dap-checkpoints-full.log`、`dap-checkpoints-full-control.log`、`focused-final.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-verified.log`。

### 长期对齐批次 243

- [x] **满容量时从求解器回退。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 100–104 页及 VCS 的 `config checkpointdepth` 帮助。VCS T-2022.06-SP2 默认保存 10 个用户检查点。求解器退出时自动生成的检查点会淘汰时间更早的撤销点或手动恢复目标。Workbench 在执行推进、反向定位及恢复检查点时为原生求解器预留空间，完成后按 ID 清理本次生成的内部检查点并恢复容量配置。
- [x] **满容量时存盘及重开。** 原生存盘同样会增加一个检查点。Workbench 将临时锚点写入归档后释放它占用的实时位置。本机 VCS 和 VS Code 桌面从标准 `launch.json` 验证了存盘前后的手动检查点列表一致，从 10 ns 撤销到 9 ns、重做回 10 ns，且重开归档后可重复操作。实测覆盖同名手动检查点、VCS active point 和记录的求解诊断。
- [ ] **剩余范围。** 本机 `checkpointdepth` 接受 2–50。原生设置为 50 且所有槽位均已占用时，VCS 仍可能淘汰最早的检查点。直接添加用户检查点和记录新的仿真历史也受原生容量限制。用户可配置容量、复合求解变量和重求解关系树仍待核查。

类型检查和构建通过。集中回归 223 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪，以及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-rewind.5QsW5w`，包括 `checkpoint-control.log`、`checkpoint-fixed.log`、`time-fixed.log`、`archive-capacity.log`、`desktop.json`、`redo.png`、`depth-limit.log`、`hard-cap-forward.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final-exact.log`。

### 长期对齐批次 244

- [x] **配置 VCS 用户检查点容量。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 100 页，标准 `launch.json` 支持在 `vcs-ucli` 后端设置 `vcsCheckpointDepth`。本机 VCS T-2022.06-SP2 接受 2–50，新会话默认容量为 10。
- [x] **归档容量恢复。** 原生 VCS 恢复会覆盖启动时设置的容量，并可能恢复为存盘时临时使用的容量。Workbench 记录存盘前容量，在原生恢复完成后应用，显式的恢复配置优先。原生 VCS 和 VS Code 桌面验证了容量为 3 时，5 个新检查点中保留最后 3 个。重开后继承容量 3，显式指定 2 后保留最后 2 个新点。
- [ ] **剩余范围。** VCS 可以同时列出归档中的历史点和恢复后新保留的检查点。50 个实时位置满载时原生淘汰仍适用。复合求解变量和重求解关系树继续核查。

类型检查和构建通过。集中回归 224 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪，以及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。旧归档的撤销和重做通过。证据位于 `/tmp/ww-vcs-checkpoint-depth.obGcG3`，包括 `restore-depth.log`、`restore-new-slots.log`、`desktop.json`、`depth-override.png`、`focused.log`、`compatibility.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

复合变量的原生探针已验证固定数组、动态数组、队列元素和 packed struct 成员可按路径读取，VCS 将动态数组和队列的 `.size()` 作为单独的求解报告行，直接 `get` 该路径返回未知对象。证据见同目录的 `compound/probe.log` 和 `compound/size.log`。

### 长期对齐批次 245

- [x] **单次重求解的复合变量对照。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 120–121、132–133 页。Workbench 显示固定数组的已报告元素、动态数组和队列的实时长度及元素、packed struct 的具名成员。重求解前后分别读取原生对象，按实际长度标记新增和移除。VCS 的变量报告仍保留原求解的索引和长度，实时长度来自 `get` 返回的完整数组或队列值。
- [x] **真实 VCS 和 VS Code 桌面验收。** 标准 `launch.json` 在 2 ns 停进求解器。加约束后，动态数组从 2 个元素变为空，队列从 1 个元素增至 3 个，`fixed_values[1]` 从 `8'h34` 变为 `8'h35`，`packet.payload` 从 `12'habc` 变为 `12'habf`。定向用例也验证移除约束后元素恢复，以及普通字段和无解结果。
- [ ] **剩余范围。** 关联数组、嵌套容器和 `Relation_R` 仍待核查。本机 VCS 的运行时约束输入拒绝直接调用 `.size()`，实测用 HDL 中的已有约束和可修改的随机变量改变容器长度。

类型检查和构建通过。集中回归 225 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-compound.kkZwJk`，包括 `native-shapes.log`、`desktop.json`、`comparison.png`、`focused.log`、`relation.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。关系探针确认 `fixed_values[1]`、`queued_values[2]` 和 `packet` 可单独查询。VCS 将 `packet.payload` 的约束关系记在 `packet` 名下。

### 长期对齐批次 246

- [x] **从单次重求解逐层追踪约束关系。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 127–129、132–133 页。单次差异表可从变量打开关系树，逐层展开相关变量，查看约束表达式并跳到声明。回边标出已显示的节点。节点值使用已捕获的单次求解前后值，packed struct 成员显示原生查找使用的结构体名。
- [x] **真实 VCS 和 VS Code 桌面验收。** 在 2 ns 的求解器位置，从 `packet.payload` 展开 `switch_shape`、`queued_values.size()` 和新增的 `queued_values[2]`。显示长度 1→3，并跳到 `compound.sv` 第 12 行。定向测试验证修改约束后拒绝从旧结果继续查询。
- [ ] **剩余范围。** 本机 VCS 的 `constraints show -vars` 和 `-var_stats` 仍以原求解报告为依据。临时约束及重求解后的分区关系未出现在这些报告中。源位置当前定位到约束块声明。Verdi 的原始与重求解双视图、过滤及变量声明和逐表达式定位继续核查。

类型检查和构建通过。集中回归 225 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-rerand-relations.fYUgbI`，包括 `native.log`、`desktop.json`、`relation-tree.png`、`relation-source.png`、`focused.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 247

- [x] **在单次重求解关系树查看临时约束。** 本机 VCS 的 `constraints savechange` 报告给出临时块、原生规范化表达式和表达式的禁用状态。Workbench 在成功重求解后读取报告，将同一对象的临时表达式按变量引用显示在相应节点。
- [x] **真实 VCS 验收。** `switch_shape` 和 `packet.payload` 可分别看到同一临时块中引用自己的表达式，`packet.tag` 不显示仅引用 `packet.payload` 的表达式。禁用和删除操作会使旧结果失效。再次求解后，禁用的表达式带有状态标记，删除的块不再出现。
- [ ] **剩余范围。** 临时约束的关联来自报告中的直接路径引用。复杂动态索引和间接引用仍待核查。重求解后的原生分区关系、原始与重求解双视图及逐表达式定位继续核查。

类型检查和构建通过。VS Code 桌面实测了 `packet.payload` 上临时约束从启用到禁用的显示。集中回归 225 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-relation-constraints.56fRcg`，包括 `native.log`、`after-disable-solve.txt`、`after-enable.txt`、`desktop.json`、`temporary-enabled.png`、`temporary-disabled.png`、`focused.log`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 248

- [x] **从约束表达式定位源码。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 128 页。VCS T-2022.06-SP2 的详细关系报告只提供块的文件和行号。Workbench 从已报告的约束块中定位唯一匹配的语句并选中它。单条 `if` 语句支持对应 VCS 的蕴含报告。重求解和分布视图使用同一打开入口。
- [x] **真实 VCS 和 VS Code 桌面验收。** 在 2 ns 的求解器位置点击队列关系树中的表达式，编辑器选中 `compound.sv` 第 22 行第 5 列的完整 `if` 语句。定向测试覆盖注释、跨行、同一行多语句和重复约束。
- [ ] **剩余范围。** VCS 将 packed struct 成员改写为位选时，源码定位可能回到约束块。宏展开、复杂条件与循环、变量声明定位和原始与重求解双视图继续核查。

类型检查和构建通过。集中回归 226 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。分布视图也在桌面选中了同一条 HDL 语句。证据位于 `/tmp/ww-vcs-constraint-source.E3KHIu`，包括 `native.log`、`focused.log`、`desktop.json`、`expression-source.png`、`desktop-distribution.json`、`distribution-source.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 249

- [x] **从关系面板定位变量声明。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 128 页。单次重求解使用 VCS 的对象位置查询定位具体成员，分布视图、容器长度和原生详细报告中仍有记录的元素可使用 `constraints show -variables -verbosity high` 中的声明位置。返回的位置存在歧义时不提供跳转。
- [x] **真实 VCS 定向验收。** `packet.payload` 定位到成员声明。队列长度和元素定位到同一队列声明，分布视图也能取得该位置。
- [ ] **剩余范围。** 没有唯一原生声明位置的变量、原始与重求解双视图，以及宏展开和复杂约束表达式的源码定位继续核查。

类型检查和构建通过。集中回归 226 项通过，0 项失败，238 项按夹具配置跳过。VS Code 桌面在单次重求解中选中了 `compound.sv` 第 4 行的 `payload`，在分布视图中选中了第 9 行的队列声明。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-variable-source.Jx9UQU`，包括 `native.log`、`tcl-list.log`、`focused.log`、`desktop.json`、`desktop-distribution.json`、`member-declaration.png`、`queue-declaration.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 250

- [x] **原始解、重求解与对照视图。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 132–133 页。单次重求解表可显示原始解、当前重求解结果、原始解对照和上一次结果对照。关系节点随视图切换值。原始解使用 VCS 的原始求解报告，容器元素是否存在按其报告长度判断。
- [x] **VCS 连续重求解定向验收。** 原始队列长度为 1，重求解后变为 3。第二次重求解前后长度都是 3，与原始解对照仍标为变化。重求解新增的元素在原始值中标为空位。
- [ ] **剩余范围。** packed struct 成员的原始值可能只有整体原生值可用。不同视图中的新分区关系及复杂约束源码定位继续核查。

类型检查和构建通过。集中回归 226 项通过，0 项失败，238 项按夹具配置跳过。VS Code 桌面实测了四种视图及两种比较结果。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-original.Qtrwwd`，包括 `native.log`、`focused.log`、`desktop.json`、`original-comparison.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 251

- [x] **原始 packed struct 成员值。** 用 VCS 原生类型确认 packed struct，按二进制对象返回的成员顺序和位宽拆分原始求解的整体值。比较基于位值，保留 VCS 对当前成员的显示格式。
- [x] **真实 VCS 验收。** 50 位嵌套结构体的有符号计数器从 -3 变为 -1。枚举、标志、多维 packed 字段和未变化的成员逐项通过。普通结构体用例中，`packet.tag` 相同，`packet.payload` 从 `12'habc` 变为 `12'habf`。
- [ ] **剩余范围。** 原始值缺失、布局无法完整核对或聚合类型未获得 VCS 确认时，成员原始值可能为空。嵌套结构体中间节点的聚合值、重求解后的分区关系和复杂约束定位继续核查。

类型检查和构建通过。集中回归 227 项通过，0 项失败，238 项按夹具配置跳过。VS Code 桌面验证了 `packet.tag` 标为相等、`packet.payload` 标为变化。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-packed-original.PB6eC6`，包括 `native.log`、`mixed.log`、`focused.log`、`desktop.json`、`packed-comparison.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 252

- [x] **嵌套 packed struct 的整体原始位值。** 根据 VCS 二进制布局为嵌套结构体保留其成员覆盖的连续位段。重求解前后按同一成员顺序与位宽核对布局。中间节点显示原始整体位值，并与当前求解结果逐位比较。
- [x] **真实 VCS 验收。** 在 50 位结构体中，嵌套节点 `p.n` 的原始位值为 `8'b11100111`。改动子字段后，中间节点和子字段均标为变化。移除临时约束后重新求解，中间节点恢复为相等。定向测试覆盖不完整布局和重复成员。
- [ ] **剩余范围。** 不完整或无法确认的布局仍限制原始值展开。重求解后的分区关系、复杂约束源码定位继续核查。

类型检查和构建通过。集中回归 227 项通过，0 项失败，238 项按夹具配置跳过。VS Code 桌面验证了中间节点和子字段的原始值及变化标记。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-packed-groups.iz3NJO`，包括 `mixed.log`、`focused.log`、`desktop.json`、`nested-comparison.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 253

- [x] **原始分区和临时约束引用。** 单次重求解面板可浏览原生 VCS 的原始分区。关系树支持沿同一条启用的临时约束表达式逐层浏览相关变量。禁用表达式后，重求解结果中的相应链接消失。
- [x] **真实 VCS 和 VS Code 桌面验收。** 三个独立分区分别包含 `a`、`b`、`c`。添加 `a == b` 和 `b == c` 后，原生 VCS 的三个实时值相等。桌面从 `a` 沿临时约束追到 `b`、`c`。切换到原始解时只显示原始求解关系。
- [ ] **剩余范围。** 本机 VCS T-2022.06-SP2 在单次和分布重求解后，统计、变量关系和分区导出仍以原始解为依据。重求解后的原生分区仍缺少可用的查询结果。复杂约束源码定位继续核查。

类型检查和构建通过。集中回归 228 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-partitions.yJpDJa`，包括 `native.log`、`verify.log`、`extract.log`、`focused.log`、`desktop.json`、`partition-relations.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 254

- [x] **展开约束的源码定位。** 匹配 VCS 报告中的常量下标和分支条件，将单索引 `foreach` 展开项定位到循环中的源语句。VCS 若拒绝按展开元素查询，Workbench 从完整约束报告中选出显式引用该元素的表达式。
- [x] **真实 VCS 和 VS Code 桌面验收。** 本机 VCS 的 15 条约束记录均匹配到对应源码。桌面从 `values[2]` 跳到内层 `else`，从 `values[1]` 跳到外层 `else`，并验证循环之后的普通约束可独立定位。
- [ ] **剩余范围。** 多索引循环、宏展开及改写为位选的 packed struct 成员仍待核查。歧义时使用约束块声明作为跳转位置。

类型检查和构建通过。集中回归 229 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-complex-source.8fPcTC`，包括 `native.log`、`filtered.log`、`native-matches.log`、`desktop.json`、`inner-else-source.png`、`outer-else-source.png`、`following-source.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-verified.log`。

### 长期对齐批次 255

- [x] **多维数组约束的源码跳转。** 按数组和维度绑定 `foreach` 迭代变量，处理负下标、嵌套循环和省略维度。同一个迭代变量在一条表达式中必须对应同一个具体下标，源码写明的常量下标继续参与匹配。
- [x] **真实 VCS 和 VS Code 桌面验收。** VCS 的 9 条原生记录均定位到对应表达式。桌面从 `matrix[-1][2]` 和 `other[1][0]` 分别跳到第 8 行和第 12 行的循环体，并验证循环后的普通约束仍可跳到第 13 行。
- [ ] **宏和位段改写。** 宏样本的三条原生记录均只给出约束块行号，表达式为展开文本。packed struct 样本将具名成员改写为 `p[49:18]` 一类的位选，部分带 `signed'` 转换，另含 VCS 生成的枚举取值范围。VCS 接受按 `p` 查询，拒绝 `p.n.a` 等成员名。精确跳转需要宏调用位置或经核对的成员位段。原生探针见 `/tmp/ww-vcs-solver-macro.MUb7IC/native.log` 和 `/tmp/ww-vcs-solver-packed-source.gUqipO` 下的 `native.log`、`related.log`。

类型检查和构建通过。集中回归 230 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-foreach-dimensions.PmTEr4`，包括 `native-matches.log`、`desktop.json`、`negative-index.png`、`nested-foreach.png`、`following-source.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 256

- [x] **packed struct 成员的约束关系和源码跳转。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 116、124 页的约束语句跳转。用单次重求解前后经核对的成员宽度和顺序，将 VCS 报告中的整字段位选还原为具名成员。选择字段时按成员筛选约束，界面保留原生表达式。点击表达式匹配源码中的具名字段，匹配不唯一时打开约束块声明。
- [x] **真实 VCS 和 VS Code 桌面验收。** 50 位结构体样本中的 7 条用户约束都跳到对应的 HDL 语句。桌面验证带符号字段 `p.n.a`、枚举字段 `p.n.e` 和 packed array 字段 `p.lanes` 的跳转，并检查 `p.n.a` 的关系列表中没有兄弟字段的独立约束。VCS 生成的枚举取值范围位于独立的内部约束块。
- [ ] **剩余范围。** 单次重求解可提供成员布局。分布批量样本、未确认布局和仅覆盖部分成员的位选继续核查。
- [ ] **宏调用定位。** 本机 Vide 的悬停响应已验证能返回对象宏和函数宏的展开文本、调用区间。Workbench 的约束跳转尚未接入，后续需要按仿真工程的预处理配置核对展开身份。证据位于 `/tmp/ww-vcs-solver-macro.MUb7IC/vide-hover.log`。

类型检查和构建通过。集中回归 231 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。本机证据位于 `/tmp/ww-vcs-solver-packed-source.gUqipO`，包括 `native-matches.log`、`related.log`、`desktop.json`、`signed-member.png`、`enum-member.png`、`packed-array-member.png`、`opentitan-replay.log`、`waveform-check.log` 和 `node-final.log`。

### 长期对齐批次 257

- [x] **宏展开后的约束源码跳转。** 复用 Vide 的 Slang 预处理记录，用结构化查询返回展开文本和调用区间。Workbench 用 VCS 原始表达式匹配展开后的约束，将选区映射回 HDL。对象宏用于条件右侧时选中完整语句，函数宏生成整条语句时选中宏调用。宏展开缺失、冲突或匹配有歧义时定位到约束块声明。
- [x] **双工作区和两种视图验收。** 单次重求解从真实 VCS 的重建记录加载编译源。批量分布视图从 `breakpointProject` 指定的 `.waveproj` 打开 TB 分析工程。编辑器分析工程将 `REQUIRED` 定义为 9，TB 与实际 VCS 使用 3。两种视图都从真实 VCS 报告跳到三条对应源码。
- [ ] **剩余范围。** 含条件编译指令的约束块、整个约束块由宏生成、跨源码位置存在等价约束，以及批量分布中的 packed struct 成员位段映射继续核查。
- [ ] **批量 packed struct 原生探针。** VCS 分布 CSV 在样本中为结构体 `p` 提供一个 50 位整体列。求解位置报告的对象是 `this`。UCLI 用 `p` 或 `this.p` 读取类型和二进制值均返回未知对象，用实例路径 `tb.obj.p` 可以读取。证据见 `/tmp/ww-vcs-solver-packed-source.gUqipO` 中的 `native-distribution.log`、`native-relative.log` 和 `packed-samples.csv`。

Wave Workbench 类型检查和构建通过。集中回归 232 项通过，0 项失败，238 项按夹具配置跳过。Vide 服务端 Release 构建和扩展的 57 项测试通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪、以及用本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-solver-macro.MUb7IC` 和 `/tmp/ww-vcs-bound-solver-macro.8buGyc`，包括 `vide-expansions.log`、两次 `desktop.json` 和截图、VCS 原生报告、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 258

- [x] **分布视图中的 packed struct 成员。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 134–135 页的分布、原始值和约束关系。使用对象全路径核对 VCS 报告的原始声明、整体列宽度及重求解前后的布局。用精确整数拆分每条样本，按已识别的原生有符号整数类型显示负值。成员可查看直方图、原值与匹配数、约束关系及源码。
- [x] **真实 VCS 和 VS Code 桌面验收。** 50 位结构体的 8 条原生整体样本拆出 `p.n.a` 的 `-2/-1/0/1`，频数分别为 2、1、1、4，原值为 -1。标志位的 0 和 1 分别出现 5 次与 3 次，原值为 0。两项都验证了约束位选到具名源码的跳转。
- [x] **反复采样及宽样本。** 第二轮仍从首次求解值生成成员原值。对象不存在时保留整体采样。真实 VCS 验证了 50 位 signed 结构体的负十进制列及 signed、unsigned 80 位结构体的定宽十六进制列。72 位成员逐样本对照原始位段，未经过浮点转换。
- [ ] **剩余范围。** VCS 分布 CSV 中未验证的四态成员数据、枚举符号名称和部分位选匹配继续核查。在 80 位样本中 VCS 将 `p.upper[71:4]` 报告成 `p[79:12]`。另一夹具覆盖升序、降序和多维字段，VCS 分别将 `data.alpha[5:6]`、`data.beta[10:9]`、`data.lanes[1][2:1]` 展平成 `data[12:11]`、`data[8:7]`、`data[2:1]`。宏生成的完整约束块与条件编译继续核查。原生证据见 `/tmp/ww-vcs-packed-distribution.19JF2M/slices-native.log`。

类型检查和构建通过。集中回归 233 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 重新导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-packed-distribution.19JF2M`，包括 `desktop.json`、`wide-verified.log`、`repeated.log`、`node-verified.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 259

- [x] **packed struct 成员的常量位段和单比特选择。** 单次与批量重求解读取 VCS 成员类型，核对各维范围的乘积与成员位宽。按声明方向将整体坐标还原为成员和维度下标，用于关系筛选及约束跳转。无法唯一映射的位段保留原生表达式。
- [x] **真实 VCS 与 VS Code 桌面。** 单次重求解和批量分布均验证了 5 条约束。`data[12:11]`、`data[10]` 对应升序字段。`data[8:7]`、`data[6]` 对应降序字段。`data[2:1]` 对应 `data.lanes[1][2:1]`。选择 `data.alpha` 时没有混入 `data.beta` 的约束。
- [ ] **剩余范围。** 真实 VCS 将常量 `+: / -:` 改写成相同的固定范围，将 `data.lanes[ix][2:1]` 改写成带类型转换的移位和掩码。对应源码匹配、跨字段的位段、四态和枚举样本仍待核查。证据见 `/tmp/ww-vcs-packed-slices.Id1GEd/indexed/native.log`。

类型检查和构建通过。集中回归 234 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-packed-slices.Id1GEd`，包括 `desktop.json`、`batch/desktop.json`、`slices-native.log`、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 260

- [x] **成员的索引位选。** 按声明方向将常量 `+:` 和 `-:` 与 VCS 的固定范围对照。动态成员位选用成员的偏移、每维步长及选择位宽核对 VCS 的移位、宽度转换和掩码。源码有两个等价候选时使用约束块定位。
- [x] **真实 VCS 和 VS Code 桌面。** 单次重求解验证了 5 条动态约束，覆盖单比特、动态 `+:`、动态 `-:`、动态外层加固定内层、两维均为动态下标。批量分布另验证了两条常量索引位选和一条动态多维约束。
- [ ] **VCS T-2022.06-SP2 的升序整行差异。** 声明 `bit [0:1][2:0] lanes`、两行值为 `101` 和 `010`、`row=0` 时，VCS 求解器用 `3 * row` 取位。约束要求 `lanes[row]==101` 会报冲突，要求 `010` 会通过，而仿真中的 `lanes[row]` 读取值为 `101`。源码跳转保留约束块定位。证据见 `/tmp/ww-vcs-indexed-members.nP6AKh/row-order/native.log` 和 `/tmp/ww-vcs-indexed-members.nP6AKh/row-order/flipped-native.log`。
- [ ] **剩余范围。** 更一般的动态下标表达式、整个 packed 对象上的动态位移与具体字段的关系归属、跨字段位选、四态和枚举样本、完整宏约束块和条件编译继续核查。

类型检查和构建通过。集中回归 235 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-indexed-members.nP6AKh`，包括 `desktop.json`、`batch/desktop.json`、`native.log`、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 261

- [x] **跨成员位段和动态位选的关系归属。** 固定范围按物理位段相交列入相关成员。对整个对象的动态移位，Workbench 先核对约束块内的唯一源码语句，再按其表达式和分支条件识别成员。源码缺失、匹配歧义或包含本次分析无法展开的宏时，关系保留原生报告的对象或位段粒度。
- [x] **真实 VCS 和 VS Code 桌面。** 单次重求解和批量分布均验证 `data[11:8]` 在 `alpha` 和 `beta` 下可见，两条展开为整个对象移位的动态表达式只出现在 `lanes` 下，五条原有源码跳转仍可使用。
- [ ] **剩余范围。** 源码无法唯一核对时的具体字段关系仍受 VCS 报告限制。继续核查一般化动态下标、四态和枚举样本，以及完整宏约束块和条件编译。本机枚举探针确认，`state_t` 的有符号 `NEG=-3` 在 VCS 类型报告中以编码 `13` 出现，分布 CSV 只有整体编码。强制求解 `data.payload === 4'bx0z1` 的探针被 VCS 编译器拒绝，日志报非法四态常量及约束运算符。证据见 `/tmp/ww-vcs-packed-relations.54T8Ob/sample-types` 中的 `native.log`、`types.csv` 和 `four-state-compile.log`。

类型检查和构建通过。集中回归 236 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-packed-relations.54T8Ob`，包括 `desktop.json`、`batch/desktop.json`、`native.log`、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 262

- [x] **packed struct 枚举成员的批量分布。** 按成员位宽解读 VCS 类型报告中的枚举编码。分布分类和首次求解值同时展示符号与位值，未声明的编码仍可按位值统计。
- [x] **真实 VCS 和 VS Code 桌面。** 8 个样本分为 `NEG (4'b1101)` 3 个和 `POS (4'b0010)` 5 个。首次值为 `NEG`，面板显示 3 个相同、5 个不同，并从约束关系跳转到 HDL 中的枚举集合。
- [ ] **VCS 枚举类型报告的位宽限制。** 32 位 `32'h81234567` 和 33 位 `33'h181234567` 得到相同的原生类型报告值 `-2128394905`。72 位用例也复现类型报告只保留低 32 位。Workbench 使用完整分布样本，对 33 位、72 位枚举显示精确数值。完整宽度的符号映射、四态样本及宏约束块仍待核查。边界证据见 `/tmp/ww-vcs-enum-distribution.NnC1iT/verified-widths.log`。

类型检查和构建通过。集中回归 237 项通过，0 项失败，238 项按夹具配置跳过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪及本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-enum-distribution.NnC1iT`，包括 `desktop.json`、`enum-distribution.png`、`native.log`、`verified-widths.log`、`node-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 263

- [x] **由宏生成的完整约束块。** 本机 VCS 报告指向调用文件和调用行。Workbench 通过 Vide 获取展开文本，核对约束块名称和表达式后选中原始调用。定向测试覆盖多行调用、不同块名和冲突展开。
- [x] **条件编译的源码跳转。** Vide 仅在相关仿真编译上下文对未编译区间达成一致时提供这些区间。Workbench 按这些区间识别实际编译分支，并检查分支之后的普通语句。定向测试覆盖未编译分支的未配对花括号。
- [x] **本机 VCS、Vide 和 VS Code 桌面验收。** 开启 `PICK_LIVE` 的单次重求解跳到第 8 行。关闭它后，批量分布从两条相同的源码表达式中跳到第 10 行。两种配置都定位到第 5 行的完整宏调用和第 12 行的普通约束。共享头文件在两个编译单元中的条件定义冲突时，Vide 查询返回空结果，一致时返回未编译行的区间。
- [ ] **剩余范围。** 编译上下文有歧义时保留 VCS 报告位置。仍需核查包含文件的源码位置差异、宽枚举符号映射和四态分布样本。

Workbench 类型检查和构建通过，集中回归 239 项通过，0 项失败，238 项按夹具配置跳过。Vide Release 构建和扩展 57 项测试通过。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪以及用本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-macro-constraints.Ssn6LF`，包括 `desktop.json`、`else/desktop.json`、`vide-macro.log`、`vide-branches.log`、`conflict/conflict.log`、`agree/agreement.log`、`node-final.log` 和 `vide-extension-test.log`。

### 长期对齐批次 264

- [x] **包含文件约束的源码跳转。** 本机 VCS 把约束块内的表达式统一报告到父文件的块声明。Workbench 按块名、文件和声明行获取 Vide 的预处理词元及原始位置，匹配后打开实际包含的源文件。范围横跨两个文件或有多个匹配时，保留声明定位。
- [x] **真实 VCS、Vide 和 VS Code 桌面验收。** 两层头文件均从 VCS 的包含路径和定义恢复；两个搜索目录中有同名头文件。桌面核对父文件包含前后的两个表达式、实际选中的 `outer.svh` 以及 `inner.svh` 的活动分支。
- [ ] **剩余范围。** 语句横跨文件时仍使用声明定位。无法映射的预处理词元保留报告锚点。宽枚举符号映射和四态批量样本继续核查。

Workbench 类型检查和构建通过，集中回归 240 项通过，0 项失败，238 项按夹具配置跳过。Vide Release 构建和扩展 57 项测试通过。单次重求解与批量分布均完成四条语句的桌面验收，缺失嵌套头文件时 Vide 返回空结果。OpenTitan 源码反向回放、OpenTitan/Nova 组合触发、Nova 原生 FSDB 追踪以及本机 Verdi 导出的 VCS 与 Verilator 波形对照通过。证据位于 `/tmp/ww-vcs-include-constraints.CfeyTd`，包括 `desktop.json`、`batch/desktop.json`、`token-locations.log`、`missing/unresolved-include.log`、`node-final.log` 和 `vide-extension-test.log`。

### 长期对齐批次 265

- [x] **SDC 通配对象绑定。** 按 elaboration 解析 `get_ports` 的本层端口、`get_pins` 的分层引脚和 `get_nets` 的 RTL 信号。每段路径支持 `*` 和 `?`，缺失匹配记录为导入问题。VCS KDB 和 Verilator 样本验证派生时钟的源和目标，以及两个按序 `-through` 对象约束的 false path。原生 NPI 和独立 Rust KDB 均能枚举信号声明。
- [x] **本机 Verdi T-2022.06-SP2 对照。** 依照 `nAnalyzer.pdf` 的 SDC 导入和时钟域提取流程复跑。Verdi 与 Workbench 的四组存储信号数分别为 3、1、1、1。Verdi 在精确端口样本把时钟源标为用户指定。在通配样本及只保留基本时钟的控制样本，Verdi 均返回导入成功并把两个时钟源标为反馈环。Workbench 在通配样本绑定两个命名时钟。
- [x] **桌面和实际工程。** 隔离 VS Code 扩展宿主显示派生时钟 `sys_div`、异步关系和 SDC false path。OpenTitan 原子适配器与 Nova FPnew 均将 `get_ports clk_?` 绑定到当前实例的 `clk_i`，与精确匹配的周期数值 8 一致。原工程 SDC 后续命令依赖综合环境提供的 `DRIVING_CELL`。
- [ ] **剩余范围。** 继续核查 SDC 集合过滤、递归层次选择、复杂派生时钟边沿以及 Verdi 路径例外的逐条对照。

通配验收与工具证据位于 `/tmp/ww-clock-sdc-patterns.wLwKYG`，包括 `targeted-both.log`、`targeted-independent.log`、`compare-domains.log`、`verdi-explicit/ports-summary.txt`、`verdi/ports-summary.txt`、`verdi-port-only/ports-summary.txt`、`desktop-domains-picker.png`、`desktop-paths-picker.png` 和 `real-designs.log`。

Workbench 类型检查、构建、原生 SDK 和独立后端构建通过。首次集中回归 245 项通过，234 项跳过，1 项超时。单条复现定位到 VCS 原生会话存档超过测试的 10 秒请求期限，撤销本身已成功。该用例仅将存档请求的期限调至 30 秒，单独复跑通过，覆盖同 tick 撤销、存档、重启、重做和分支后续历史。OpenTitan 源码反向回放和本机 Verdi 导出的 VCS、Verilator 波形对照通过。记录见 `node-final.log`、`same-tick-diagnosis.log`、`same-tick-final.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 266

- [x] **SDC 派生时钟波形。** `create_generated_clock` 可用 `-edges` 和有符号的 `-edge_shift` 指定错相和多脉冲时钟。支持重复源边沿、显式选择主时钟、多级派生、`-preinvert` 和倍频的 `-duty_cycle`。MCP 返回推导的周期、边沿和主时钟名。周期内边沿重叠或主时钟歧义时报告导入问题，保留结构分析。VS Code 时钟域列表显示计算后的周期和边沿。
- [x] **本机工具对照。** 依据 `nAnalyzer.pdf` 的 SDC 导入和时钟域提取流程，Verdi T-2022.06-SP2 读取带错相的约束并报告四个结构时钟域。Verdi 短报表展示寄存器归属与计数。PrimeTime X-2025.06 的 clock 属性与 Workbench 在 VCS KDB 和 Verilator 两种设计输入上的九组周期及边沿值一致。PrimeTime 多级样本返回时钟属性，同时报告人为构造的主时钟路径缺失，完成的是约束数值对照。
- [x] **桌面与实际工程。** 隔离 VS Code 扩展宿主显示 `sys_div` 的周期 8、边沿 1.5 和 4.75，以及异步和 false path 标记。OpenTitan 和 Nova 两个已有设计的精确及通配时钟绑定复验通过。OpenTitan 源码反向回放和 Verdi 导出的 VCS、Verilator 波形对照通过。
- [ ] **剩余范围。** 继续核查 SDC 集合过滤、递归层次选择、物理派生时钟传播和路径例外的逐条对照。时钟域报告中的 SDC 周期和边沿源自约束计算，实测波形和结构证据保留各自的来源。

证据位于 `/tmp/ww-sdc-generated-edges.54ECFN`，包括 `targeted-final.log`、`compare-generated.log`、`attributes.log`、`chain-add.log`、`verdi/ports-summary.txt`、`desktop-domains-picker.png`、`desktop-paths-picker.png`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查和构建通过。集中回归 248 项通过，0 项失败，234 项按夹具配置跳过。上一批超时的 VCS 同 tick 撤销、存档及重做用例在本次集中回归通过，见 `node-final.log`。下一项路径例外核查可用 `false-path-help.log` 区分时钟对象的源边沿和数据对象的路径转换方向。

### 长期对齐批次 267

- [x] **SDC 路径例外。** `set_false_path` 支持限定源时钟发起和捕获边沿，以及 `-rise_through`、`-fall_through`、`-setup`、`-hold`、`-rise` 和 `-fall`。时钟对象根据时钟路径中的反相换算源边沿，数据转换方向和单项时序检查作为条件保留。MCP 和 VS Code 对匹配了结构、仍受这些条件限制的规则标为条件 false path。混合 `-through` 选项按原命令次序匹配。
- [x] **PrimeTime 与仿真设计对照。** PrimeTime X-2025.06 的门级模型中，反相支路只命中发起上升沿和源时钟捕获下降沿的组合。setup-only 保留 hold，rise-only 保留下降转换。依序经过两个引脚只豁免匹配的上升转换，互换引脚后路径保留。VCS 和 Verilator 的 RTL 夹具覆盖相同的结构判定。反相识别通过 Vide 的 RTL 证据验证。
- [x] **本机 Verdi 与真实工程。** Verdi T-2022.06-SP2 的 SDC 导入、提取和四组结构时钟域报告通过。逐项时序例外使用 PrimeTime 的路径查询对照。VS Code 隔离桌面显示完整和带条件的 false path 标签。OpenTitan、Nova 时钟绑定、OpenTitan 源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形复验通过。
- [ ] **剩余范围。** 时钟域报告按已找到的 RTL 路径匹配。并行路径、单元和时序引脚绑定、`reset_path`、场景过滤，以及 Verdi 路径逐条对照仍待核查。

证据位于 `/tmp/ww-sdc-path-edges.QMQH5P`，包括 `targeted-final.log`、`primetime-isolated.log`、`primetime-order.log`、`verdi/native.log`、`verdi/ports-summary.txt`、`desktop-paths-picker.png`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查和构建通过。集中回归 250 项通过，0 项失败，234 项按夹具配置跳过。见 `node-final.log`。

### 长期对齐批次 268

- [x] **并行数据路径的 SDC 例外。** 同一对寄存器的报告保留代表路径，并沿 RTL 连接分别查找经过和绕过 `-through` 点的路径。MCP 返回两条具体路径及其规则编号。VS Code 报告仅覆盖部分路径的 false path。搜索达到上限时标出覆盖缺口。
- [x] **跨工具验收。** VCS 和 Verilator 的复汇合夹具覆盖短支路、长支路、公共路径点和反序路径点。PrimeTime 门级查询确认长支路条件只豁免长支路，两条路径经过的公共点可豁免两侧。Verdi T-2022.06-SP2 导入同一设计的约束并报告两个各含一个寄存器的结构时钟域。隔离的 VS Code 实例显示条件 false path，其 MCP 返回两条完整路径。
- [ ] **剩余范围。** 规则覆盖以已解析的 RTL 结构为准。门级逻辑可敏化性、时序单元引脚映射、`reset_path` 和 Verdi 的路径逐条对照仍待核查。

Workbench 类型检查、构建和 10 项 SDC 定向测试通过。集中回归 251 项通过，234 项跳过。OpenTitan 仲裁器组合触发在集中运行达到 120 秒期限，单独复跑用时 114 秒并通过。OpenTitan、Nova 时钟绑定、OpenTitan 源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。

证据位于 `/tmp/ww-sdc-parallel-paths.ZWAs6n`，包括 `targeted-verified.log`、`primetime.log`、`verdi/ports-summary.txt`、`desktop-selected-row.png`、`desktop-mcp.json`、`node-final.log` 和 `opentitan-retry.log`。

### 长期对齐批次 269

- [x] **按脚本顺序撤销 false path。** SDC 导入支持 `reset_path` 和 `set_false_path -reset_path`。MCP 保留原始规则编号与生效范围。选择器按类型和边沿选项匹配，有序路径点可匹配子序列。集合只移除交集，setup、hold 以及端点上升、下降转换可分别撤销。后续声明可重新添加例外。
- [x] **本机 PrimeTime、VCS、Verilator 和 VS Code 对照。** 原始规则只有两端时，追加一个 `-through` 的重置保留原例外。集合内只撤销长支路时，短支路继续标为 false path。反序选择器保留原例外。定向回归和桌面 MCP 确认例外有效的支路及检查范围。
- [x] **本机 Verdi 与实际工程。** Verdi T-2022.06-SP2 导入带重置的 SDC 并报告两个结构时钟域。逐路径 reset 语义使用 PrimeTime 路径查询对照。OpenTitan 和 Nova 时钟绑定、OpenTitan 反向回放及 Verdi 导出的 VCS 与 Verilator 波形复验通过。
- [ ] **剩余范围。** 目前撤销已导入的 false path。多周期、最大和最小延时等例外的撤销，门级时序引脚绑定和 Verdi 的逐路径对照还需核查。

证据位于 `/tmp/ww-sdc-reset.kHGja4`，包括 `targeted.log`、`primetime.log`、`cases.log`、`alignments.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/ports-summary.txt`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查、构建和 12 项 SDC 定向测试通过。集中回归 254 项通过，0 项失败，234 项按夹具配置跳过。上一批超时的 OpenTitan 仲裁器组合触发也在本轮通过。见 `node-final.log`。

### 长期对齐批次 270

- [x] **时序例外导入与撤销。** `set_multicycle_path`、`set_max_delay` 和 `set_min_delay` 接入时钟域报告。MCP 保留周期倍数、起点或终点时钟参考、延时数值、检查类型及支路覆盖。没有指定检查类型的多周期命令记录给定的 setup 倍数和默认 hold 倍数 0。作用于相同选择器的 `reset_path` 可以分开撤销 setup、hold 及上升、下降转换。VS Code 跨域列表显示相应时序例外。
- [x] **本机 PrimeTime 和仿真对照。** 门级 `report_exceptions` 确认撤销后，短支路保留 3 周期 setup，长支路保留最大延时 9.5。添加带重置的 hold false path 后，长支路最小时序例外被撤销，最大延时仍有效。VCS 和 Verilator 的 RTL 夹具检查上述规则及路径、有符号延时、时钟参考和默认 hold。隔离 VS Code 的 MCP 和跨域界面验证两条支路的例外。
- [x] **本机 Verdi 和实际工程。** Verdi T-2022.06-SP2 导入带多周期、最大延时和重置的 SDC，并报告两个结构时钟域。OpenTitan 与 Nova 的时钟绑定复验通过。
- [ ] **剩余范围。** Workbench 报告结构匹配的时序约束及撤销后的范围。重叠声明的 STA 优先级、门级引脚绑定、实际时钟传播和 slack 计算，以及 Verdi 逐路径时序对照仍待核查。

集中回归 256 项通过，0 项失败，234 项按夹具配置跳过。依据 PrimeTime 的默认 hold 查询补齐默认值后，重跑了类型检查、构建和全部 14 项 SDC 定向测试，均通过。证据位于 `/tmp/ww-sdc-timing.ceb96A`，包括 `node-final.log`、`targeted-final.log`、`exceptions.log`、`modifiers.log`、`defaults.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/ports-summary.txt` 和 `real-designs.log`。

### 长期对齐批次 271

- [x] **重叠例外的路径优先级。** 按每条 RTL 支路、setup 或 hold 检查和端点数据边沿判断例外。False path 优先于延时，延时优先于多周期。对已有对照证据的同类规则处理选择器具体程度、时钟延时选项、同一选择器后来声明的值，以及同等具体程度的延时约束。MCP 带回各结果的路径，VS Code 显示相应检查的优先规则。
- [x] **本机工具对照。** PrimeTime 门级报告在短支路选择 setup false path，长支路选择最大延时 9.5。另核对相同选择器的覆盖、`-ignore_clock_latency`、时钟端点与 `-through` 的优先级、数据边沿和相同路径的多周期覆盖。VCS 和 Verilator 的 RTL 夹具验证同类结论，同时覆盖数据边沿缺少证据时保留候选。VS Code 桌面和 MCP 验证分支结果。Verdi T-2022.06-SP2 导入并提取两个结构时钟域。
- [ ] **剩余范围。** 组合逻辑极性和多时钟选择有歧义时保留可能结果。门级引脚绑定、完整 STA 各类选择器的优先级、物理时钟传播、slack 和 Verdi 逐路径对照仍待核查。

证据位于 `/tmp/ww-sdc-precedence.p77UPN`，包括 `targeted.log`、`primetime.log`、`specificity.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/ports-summary.txt`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查、构建和 16 项 SDC 定向测试通过。集中回归 258 项通过，0 项失败，234 项按夹具配置跳过。OpenTitan 与 Nova 的时钟绑定、OpenTitan 源码反向回放和 Verdi 导出的 VCS、Verilator 波形复验通过。集中日志见 `node-final.log`。

### 长期对齐批次 272

- [x] **时序单元与引脚绑定。** SDC 支持按绝对或相对层次绑定 `get_cells`，并展开 `*` 和 `?`。端点单元匹配其中的寄存器，`-through` 单元匹配经过它的结构路径。对已展开的寄存器单元，`-from` 时钟输入引脚按寄存器的本地触发边沿判定，`-to` 数据输入引脚按实际数据路径判定。单元和引脚选择器保留各自的类型供例外重置使用。
- [x] **实际门级拓扑对照。** PrimeTime 使用本机 LSI 时序库，VCS 和 Verilator 使用同名行为模型仿真相同的复汇合单元拓扑。跨工具确认 `launch/CP` 发起上升沿、`capture/D` 捕获端点和 `branch` 的有条件例外。发起下降沿、发起端的 D 引脚及捕获端的 CP 引脚在该用例无命中。隔离 VS Code 的 MCP 验证命中路径经过 `branch.Z`，并进入 `capture.D`。Verdi T-2022.06-SP2 导入 SDC 并报告两个结构时钟域。
- [ ] **剩余范围。** 当前路径绑定依赖可展开的单元和信号证据。无行为模型的库单元、含多个时序元件的单元、完整 STA 引脚规则、物理时钟传播和 Verdi 逐路径对照仍待核查。

证据位于 `/tmp/ww-sdc-gate-pins.SyL48j`，包括 `targeted.log`、`primetime.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/ports-summary.txt`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查、构建和 18 项 SDC 定向测试通过。集中回归 260 项通过，0 项失败，234 项按夹具配置跳过。OpenTitan 与 Nova 的时钟绑定、OpenTitan 源码反向回放和 Verdi 导出的 VCS、Verilator 波形复验通过。集中日志见 `node-final.log`。

### 长期对齐批次 273

- [x] **空壳库单元的结构证据。** 时钟域分析可通过 MCP 的 `liberty` 参数或 VS Code 的 `waveWorkbench.clockLibertyFiles` 读取 Liberty。缺少 Verilog 赋值的单元可从库中恢复单状态寄存器与锁存器、时钟边沿、数据输入和组合依赖。MCP 记录所用单元实例和库文件。现有 Verilog 赋值继续作为分析依据。
- [x] **VCS、Verilator、VS Code 和 Verdi 对照。** 用空壳 Verilog 分别生成 VCS KDB 和 Verilator elaboration，波形采用同一拓扑的行为模型仿真。未加载库时缺少寄存器域。加载同一份 LSI 库后，Workbench 在两种后端都识别出两个时钟域，各有一个寄存器，并恢复 `branch.Z` 到 `capture.D` 的 SDC 匹配。在 Verdi T-2022.06-SP2 中，空壳设计需要先按 nAnalyzer 手册用 `syn2SymDB` 生成并加载符号库。加载后原生报告同样得到两个时钟域和每域一个寄存器。VS Code 使用工作区设置绑定五个单元，桌面 MCP 验证支路。
- [ ] **剩余范围。** 多状态、bank、三态和复杂顺序函数的模型覆盖待扩展。Liberty 延迟表、物理传播、完整 STA 和 Verdi 逐路径例外仍待核查。

证据位于 `/tmp/ww-clock-liberty.OUbJ4U`，包括 `targeted-final.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/native-stub.log`、`verdi/native-symbol.log`、`verdi/symbol-convert.log`、`verdi/ports-summary.txt`、`real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

Workbench 类型检查、构建和 20 项定向测试通过。集中回归 261 项通过，234 项按夹具配置跳过，OpenTitan 仲裁器组合触发达到 120 秒上限。原断言在 180 秒诊断期限下单独复验通过，用时 116 秒。OpenTitan 与 Nova 的时钟绑定、OpenTitan 源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形复验通过。见 `node-final.log` 和 `opentitan-180s.log`。

### 长期对齐批次 274

- [x] **Liberty 多状态和 bank。** 时钟域分析可将同一库单元的多个独立 `ff` 和 `latch` 绑定到各自的时钟、数据与输出。接受用有序 bundle 声明端口的 `ff_bank` 和 `latch_bank`。按位展开数据路径，并识别互补输出为同一状态的反相路径。
- [x] **本机工具对照。** VCS KDB 与 Verilator elaboration 分别读取空壳单元。加载库后，三条源时钟分别关联 3 个上升沿寄存器、4 个高电平锁存器和 1 个下降沿寄存器。实际 VS Code 扩展宿主验证四条跨域路径逐位对应。相同行为模型在 VCS 和 Verilator 中独立仿真，输出总线在 9–23 ns 的 15 个整数采样点逐点一致。Verdi T-2022.06-SP2 展开行为模型时也报告 4 个锁存器。加载 `LD1X4` 符号库时，该域则报告 1 个单元。
- [ ] **剩余范围。** 本批以 LSI 的真实 `latch_bank` 和人工双触发器库单元验收。独立的 `ff_bank` 对照、索引形式与 `bus` 端口、三态和更复杂的状态表达式仍待覆盖。

夹具保存在 `test/fixtures/trace/clock_liberty_bank_tb.sv` 和 `clock_liberty_pair.lib`。证据位于 `/tmp/ww-liberty-bank.id9VFl`，包括 `targeted-final.log`、`bank-fixture-retest.log`、`desktop-mcp.json`、`desktop-paths.png`、`bank-q-check.log`、`verdi/ports-summary.txt` 和 `verdi-behavior/ports-summary.txt`。OpenTitan 和 Nova 的时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 和 Verilator 波形均已复验，见 `real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

类型检查、构建和 22 项定向测试通过。集中回归 264 项通过，0 项失败，234 项按夹具配置跳过，见 `node-final.log`。OpenTitan 仲裁器组合触发的测试进程时限由 120 秒调整为 180 秒，沿用原断言，本次集中回归通过。

### 长期对齐批次 275

- [x] **Liberty 总线与寄存器 bank。** 从库级或单元级 `type` 恢复 `bus` 成员及顺序。Workbench 按 Liberty 的位序绑定 bank 内部状态，并按 elaboration 的位序贯通等宽直连和定宽端口选择。空壳向量 `output reg` 的 VCS KDB 声明恢复实际位范围，独立读者和 NPI 读者均返回 `Q[5:3]`。库输入范围与 RTL 不相符时报告绑定缺口。
- [x] **逐位实测。** VCS KDB 和 Verilator elaboration 使用同一个空壳三位 `ff_bank`。两种后端和实际 VS Code 扩展宿主均识别出两个时钟域和三条跨域路径。其中一路为 `launch.Q[5] → launch.QN[5] → transfer[9] → capture.D[0] → capture.Q[5]`。VCS 与 Verilator 独立仿真行为模型，六个总线在 3–26 ns 的 24 个槽末采样点逐点一致。同版本 Verdi nAnalyzer 展开行为模型时报告每域 3 个触发器。使用 `syn2SymDB` 转出的符号库分析空壳模型时报告每域 1 个 bank 单元。
- [ ] **剩余范围。** 逐位函数覆盖、跨任意 RTL 组合逻辑的 bank 逐位路径、变宽或动态端口连接、三态和复杂顺序表达式仍待实施或验收。

夹具保存在 `test/fixtures/trace/clock_liberty_bus.lib` 和 `clock_liberty_bus_tb.sv`。证据位于 `/tmp/ww-liberty-bus.5W1XcD`，包括 `sdk-resolve-final.log`、`desktop-mcp.json`、`desktop-paths.png`、`sliced/focused-independent-final.log`、`sliced/focused-sdk-final.log`、`sliced/stable-wave.log`、`sliced/verdi/ports-summary.txt` 和 `verdi-symbol/ports-summary.txt`。 [Synopsys Liberty 参考手册](https://zao111222333.github.io/liberty-db/2020.09/reference_manual.html)

类型检查、构建和 26 项定向测试通过。集中回归 252 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。桌面与集中回归采用整总线连接，定向复验另覆盖 `transfer[9:7]` 切片与位范围不匹配。另复验 OpenTitan 与 Nova 的时钟绑定、OpenTitan 仲裁器源码反向回放，以及 Verdi 导出的 VCS 与 Verilator 波形，见 `real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 276

- [x] **跨 RTL 组合逻辑的逐位追踪。** 时钟域图从已绑定的 Liberty bank 位继续经过 RTL 切片、拼接、位重排和位运算。结构分析保留动态三元选择的两路数据和选择信号，并按目标位记录路径。无法解析的连接保留逐位覆盖缺口。原有按波形求值的表达式追踪仍采用实际分支值。
- [x] **原生与桌面对照。** VCS KDB、Verilator elaboration 和 VS Code 实际扩展宿主均取得 5 条数据路径与 3 条选择控制路径。Workbench 与 Verdi T-2022.06-SP2 对同一结构均得到两个时钟域，计数为 4 和 3。原生 `schCrossingPath` 与 `schShowCrossingPath` 文本报告将路径合为两个寄存器对，分别经过反相、重排、异或与 Mux，或从选择寄存器直接经过 Mux。按本机 Tcl 手册第 916–917、942–945 页复验。VCS 与 Verilator 对 7 个信号在 3–26 ns 的 24 个整数时间点逐点一致，并覆盖两种选择值。
- [ ] **剩余范围。** 动态取位与移位、变宽端口、更多组合表达式和状态函数、三态路径仍待覆盖。Verdi 的逐位寄存器对输出及按时刻分支敏化需专项验收。

夹具为 `test/fixtures/trace/clock_liberty_rtl_tb.sv`。证据位于 `/tmp/ww-liberty-rtl.zlob9w`。跨工具证据包括 `vcs/mcp-final.jsonl`、`verilator/mcp-final.jsonl`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/ports-summary.txt`、`native-crossing-dump/crossing.txt` 和 `stable-wave.log`。

类型检查、构建和 28 项定向测试通过。集中回归 254 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。OpenTitan 与 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过，见 `real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 277

- [x] **动态读取与移位的逐位 CDC。** 对一维 packed 数据，按下标或移位量的位宽及已知符号属性计算可达数据位，保留控制操作数。覆盖动态单比特读取、`+:` 和 `-:` 定宽切片、逻辑左移和算术右移。用升序向量切片和有符号数据的符号填充核对位序。超出展开预算时报告覆盖缺口。
- [x] **两个后端与桌面对照。** VCS KDB、Verilator elaboration 和 VS Code 扩展宿主均报告 30 条逐位结构路径，含 19 条数据路径和 11 条控制路径。Verdi T-2022.06-SP2 报告相同的两个时钟域计数，为 4 和 12。双方归并到寄存器组后共享 7 对。Workbench 另保留 `select_q → capture_descending`。在 14 ns 保持发起寄存器数据为 `100` 并切换选择值，VCS 中该路径的组合结果由 `000` 变为 `00x`，15 ns 被捕获。Verdi 原生寄存器对报告中未出现该选择控制路径。
- [x] **波形语义对照。** 在 3–26 ns 的 24 个时间点核对 11 个信号，共 230 个信号样本相同。另有 34 个部分越界切片及其捕获样本，VCS 保留有效位和 `X`，本次 Verilator 运行将该切片整体置零。原有 VCS X trace 按 case 入口值追踪动态取位和移位的两项对照均通过。
- [ ] **剩余范围。** 多维动态选择、动态写入、变宽与动态端口连接、三态和按指定波形时刻的逐位敏化仍待覆盖。

夹具为 `test/fixtures/trace/clock_liberty_dynamic_tb.sv`。证据位于 `/tmp/ww-liberty-dynamic.5xYg6Z`，包括 `targeted.log`、`x-trace-controls.log`、`vcs/mcp.jsonl`、`verilator/mcp.jsonl`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/domains.txt`、`verdi/crossing.txt`、`native-pairs.log` 和 `stable-wave.log`。

类型检查、构建和 30 项定向测试通过。集中回归 256 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。OpenTitan 和 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放，以及 Verdi 导出的 VCS 与 Verilator 波形对照通过，见 `real-designs.log`、`opentitan-replay.log` 和 `waveform-check.log`。

### 长期对齐批次 278

- [x] **动态写入的逐位 CDC。** 对一维 packed 组合赋值，按下标的可表示范围把目标位映射到可能写入该位的 RHS 位，保留下标控制路径。支持动态单比特写入、升序 `+:` 和降序 `-:` 写入。部分越界时只保留仍可能写入的目标位，常量初始化覆盖的其他位不会被误报为跨域。
- [x] **原生与桌面对照。** VCS KDB、Verilator elaboration 和实际 VS Code 扩展宿主均报告 16 条逐位结构路径，其中 9 条来自数据，7 条来自下标控制。Workbench 与 Verdi T-2022.06-SP2 的时钟域计数均为 4 和 9，归并后得到相同的 6 个寄存器组对。VCS 波形中部分越界的 `descending_write[choose_q -: 2]` 写入了有效的第 0 位，本次 Verilator 运行跳过了整次写入。3–26 ns 的 8 个信号共 158 个样本一致，34 个样本因该写入及后续捕获而不同。
- [ ] **剩余范围。** 多维动态读写、时序块内动态写入的逐位 CDC、变宽与动态端口连接、三态及按波形时刻确定实际生效的跨域路径仍待覆盖。

夹具为 `test/fixtures/trace/clock_liberty_write_tb.sv`。证据位于 `/tmp/ww-liberty-write.ujr745`，包括 `vcs/mcp.jsonl`、`verilator/mcp.jsonl`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/domains.txt`、`verdi/crossing.txt`、`native-pairs.log`、`stable-wave.log` 和 `x-trace-controls.log`。

类型检查、构建和 32 项定向测试通过。集中回归 258 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。另把同一设计的下标改为一位有符号值，VCS KDB 和 Verilator elaboration 均确认下标只能取 −1 或 0 时存在相同的 9 条结构路径，见 `signed/lanes.log`。OpenTitan 与 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。

### 长期对齐批次 279

- [x] **变宽端口的逐位 CDC。** 一维 packed 直连按最低有效位对齐，截断时保留低位，零扩展的高位保持常量，符号扩展的高位追到源符号位。VCS KDB 的独立和 NPI 读者都提供声明符号属性。Verilator 的 elaboration 区分 `EXTEND` 与 `EXTENDS`，即使显式全宽切片已被优化成引用，仍沿用表达式的扩展规则。缺少符号属性时保留可证实的低位路径并报告高位覆盖缺口。
- [x] **原生与桌面对照。** VCS KDB、Verilator elaboration 与 VS Code 扩展宿主均得到 13 条逐位路径，并验证了输入及输出的变宽方向。Workbench 与 Verdi T-2022.06-SP2 的两个时钟域计数均为 6 和 15，原生跨域报告与 Workbench 归并后共享 5 个寄存器组对。VCS 与 Verilator 的 8 个信号在 3–26 ns 的 192 个样本全部匹配。
- [ ] **剩余范围。** 多维变宽、含动态选择或复杂表达式的端口连接、三态和按波形时刻确定实际生效的路径仍待覆盖。

夹具为 `test/fixtures/trace/clock_liberty_port_width_tb.sv`。证据位于 `/tmp/ww-liberty-port-width.GDEs3p`，包括 `targeted.log`、`sdk-resolve.log`、`resolve.jsonl`、`desktop-mcp.json`、`desktop-paths.png`、`native-pairs.log`、`verdi/domains.txt`、`verdi/crossing.txt`、`stable-wave.log` 和 `value-conversion.log`。

类型检查、构建和 34 项定向测试通过。集中回归 260 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。OpenTitan 与 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。

### 长期对齐批次 280

- [x] **动态端口连接的逐位 CDC。** 从 elaboration 提供的端口选择表达式计算可达数据位和下标位。VCS KDB 和 Verilator 均覆盖输入端口的动态单比特选位及 `+:` 切片，保留扩展后的高位常量。KDB 补齐单比特寄存器的符号属性，避免将无符号下标按负值展开。端口图缺失的相关连接会出现在覆盖报告中。
- [x] **原生与桌面对照。** VCS KDB、Verilator 和 VS Code 扩展宿主均确认 6 条输入端口数据路径及 3 条下标控制路径。Workbench 与 Verdi T-2022.06-SP2 都得到 4 和 6 个寄存器的两个时钟域。原生跨域报告列出两个数据寄存器组对。Workbench 保留选择寄存器到两个捕获组的路径。VCS 与 Verilator 仿真的 4 个信号在 3–26 ns 的 96 个样本全部一致。
- [x] **动态输出补测。** Verilator elaboration 为输出端口的动态 `+:` 切片提供目标下标，Workbench 验证得到 10 条结构路径。VCS KDB 在同一夹具中把输出连接列入缺口，独立读者和 NPI 流程均在报告中明确标出未解析端口。已有 Verilator 动态输出的波形追踪用例复验通过。
- [ ] **剩余范围。** VCS KDB 动态输出连接的恢复、更多动态端口表达式、多维及三态端口和按指定波形时刻的实际路径仍待验证。

夹具为 `test/fixtures/trace/clock_liberty_port_select_tb.sv`。证据位于 `/tmp/ww-liberty-port-select.G3HMgK`，包括 `targeted-final.log`、`vcs/mcp.jsonl`、`verilator/mcp.jsonl`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/domains.txt`、`verdi/crossing.txt`、`stable-wave.log`、`output/vcs/mcp-sdk-final.jsonl`、`output/verilator/mcp.jsonl` 和 `legacy-output.log`。

类型检查与构建通过。集中回归 262 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。补上端口缺口诊断后，36 项定向测试再次通过，见 `targeted-final.log`。OpenTitan 与 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。

### 长期对齐批次 281

- [x] **VCS KDB 动态输出切片。** 独立读者保留输出的动态目标下标与切片形状。NPI 读者用同一 KDB 解码结果补回两端都报告缺口的连接。有缺口的方向继续保留诊断。
- [x] **跨工具实测。** VCS KDB 的两条读取路径、Verilator elaboration 与 VS Code 桌面均得到 6 条数据路径和 4 条下标控制路径。Verdi T-2022.06-SP2 给出相同的两组寄存器计数 4 和 6，并列出两个数据寄存器组对。
- [x] **仿真边界。** VCS T-2022.06-SP2 为动态输出实参生成了 KDB，运行编译报告 `IPC-E`。VCS 参考模型把输出接到固定宽度信号，再通过显式组合赋值写入动态切片。对照 Verilator 直接运行，共 228 个逐位样本一致，另有 36 个 VCS 参考样本为高阻 `Z`，Verilator 记录了二值。
- [ ] **剩余范围。** 复杂或多维输出表达式、三态传播和按波形时刻确定实际路径仍待覆盖。

夹具为 `test/fixtures/trace/clock_liberty_port_select_tb.sv` 的 `DYNAMIC_OUTPUT` 分支。证据位于 `/tmp/ww-liberty-kdb-output.i0pUrV`，包括 `native/build.log`、`sdk-ports.log`、`desktop-mcp.json`、`desktop-paths.png`、`verdi/domains.txt`、`verdi/crossing.txt`、`stable-wave.log` 和 `targeted-fixed.log`。

Rust 两种读取后端、类型检查与构建通过。38 项定向测试通过。集中回归 264 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final-fixed.log`。OpenTitan 与 Nova 时钟绑定、OpenTitan 仲裁器源码反向回放及 Verdi 导出的 VCS 与 Verilator 波形对照通过。

### 长期对齐批次 282

- [x] **带运算的动态输出下标。** 独立 KDB 读者保存输出实参的下标表达式、操作数及切片范围。CDC 对合计最多 4 位的下标操作数枚举四态组合，按 HDL 位宽计算可写位置。对于更宽或无法求值的表达式，按可推导的位宽范围给出候选路径。
- [x] **逐位对照。** 对 `launch_data[(choose_q + 2'd1) +: 3]`，独立 KDB、Verilator、VS Code 桌面和 Verdi NPI 均得到 6 条数据路径与 4 条下标控制路径。下标只能从位 1 或位 2 开始，因此接收端接到 `launch_data[0]` 的寄存器位没有跨域路径。Verdi T-2022.06-SP2 导出相同的时钟域寄存器计数 4 和 6，并列出相同的两个发送和接收数据寄存器组对。
- [x] **波形对照。** VCS T-2022.06-SP2 为直接动态输出生成 KDB，运行编译仍报 `IPC-E`。VCS 参考实现用显式组合赋值驱动动态切片。参考波形与 Verilator 5.054 直接仿真的 204 个逐位样本一致，另有 84 个参考样本为 `Z`，Verilator 以二值记录。
- [ ] **剩余覆盖。** Verdi NPI 计算出同样的 10 条路径，仍对 `capture_bit.D` 和 `launch_data` 报端口覆盖不足。更宽的运算下标、三态传播和按实际采样时刻筛选路径仍待核查。

夹具为 `test/fixtures/trace/clock_liberty_port_select_tb.sv` 的 `OFFSET_OUTPUT` 分支。证据位于 `/tmp/ww-liberty-offset.KR6mrU`，包括 `stable-wave.log`、`sdk.jsonl`、`sdk-fsdb-process.log`、`desktop-paths.png`、`verdi/domains.txt` 和 `verdi/crossing.txt`。

Rust 后端构建、类型检查及扩展构建通过。集中回归 266 项通过，0 项失败，248 项按夹具配置跳过，见 `node-all.log`。OpenTitan 和 Nova 时钟绑定及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 283

- [x] **恢复 NPI 遗漏的变宽端口连接。** 批次 282 的两条告警来自 `launch_data[1:0]` 接入 3 位 `capture_bit.D`。NPI 在子模块与父模块查询时都报告两个端点的覆盖缺口。独立 KDB 扫描确认切片坐标、位宽和方向后，NPI 现在可在各查询范围内恢复该连接。
- [x] **保留其他覆盖诊断。** 在同一父模块加入读取同一总线的除法输入后，变宽切片仍可恢复。未能解析的除法表达式仍报告源信号的 load 缺口和接收端的 driver 缺口。
- [x] **对照实际工具。** 强制使用 Verdi NPI 读取 VCS KDB 与转换后的 FSDB。动态输出夹具仍得到 10 条逐位跨域路径，原有的两条端口告警已消除。只有静态变宽连接的夹具得到 13 条跨域路径，覆盖报告无告警。Verdi T-2022.06-SP2 导出的两组动态输出寄存器计数为 4 和 6。VS Code 桌面通过 NPI 工程复核时钟域和路径入口。
- [ ] **宽下标的已复现差距。** 把同一夹具的下标改为 5 位 `choose_q` 加 `6'd1`，Verilator 样本报告仍给出经过 `launch_data[0]` 的结构候选。下标的最小值为 1，所以该位不可达。复现数据在 `wide/report.jsonl`。三态传播及按实测采样时刻筛选跨域路径也仍待核查。

证据位于 `/tmp/ww-liberty-npi.eyxaAd`，包括 `focused.log`、`offset-mcp.jsonl`、`width-mcp.jsonl`、`offset-process.log`、`desktop-paths.png` 和 `verdi/crossing.txt`。两种 Rust 后端、类型检查和扩展构建通过。集中回归 269 项通过，0 项失败，248 项按夹具配置跳过，见 `node-all.log`。OpenTitan 和 Nova 时钟绑定以及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 284

- [x] **宽下标加减和转换。** 结构分析按 HDL 表达式的运算位宽与符号计算下标范围。结果回绕时保留分开的可达范围。对 5 位选择寄存器加 1 的输出切片，排除了批次 283 复现的位 0 误报。单元测试逐值对照了加减、符号扩展、截断和回绕的打包读写。
- [x] **恢复向量下标的控制路径。** 已知时序赋值覆盖整个向量时，跨域路径保留读到的选择位，并追溯到该向量寄存器。独立 KDB、Verdi NPI、Verilator 和 VS Code 桌面得到相同的 7 条数据路径和 4 条控制路径。
- [x] **对照 VCS 与 Verilator 波形。** VCS T-2022.06-SP2 为直接连接生成了 KDB，仿真编译报 `IPC-E`。用等价的显式组合赋值生成 VCS 参考波形，与 Verilator 5.054 的直接输出对照。288 个逐位样本一致，另有 816 个 VCS 高阻样本在 Verilator 中记录为二值。
- [ ] **存储计数与观测时刻。** Verdi 手册第 1047 页定义按触发器和锁存器计数。真实 Verdi 导出的两组计数为 6 和 8。Workbench 把 5 位 `choose_q` 计为一个存储信号，报告 6 和 4。逐位存储计数、四态三态传播及按实际采样时刻筛选路径仍待对齐。

证据位于 `/tmp/ww-liberty-wide.nAzbcD`，包括 `targeted.log`、`vcs-final.jsonl`、`verilator-final.jsonl`、`sdk-final.jsonl`、`stable-wave.log`、`desktop-paths.png`、`verdi/domains.txt` 和 `verdi/crossing.txt`。类型检查与扩展构建通过。集中回归 273 项通过，0 项失败，248 项按夹具配置跳过，见 `node-all.log`。OpenTitan 和 Nova 时钟绑定及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 285

- [x] **时钟域逐位存储计数。** MCP 增加 `flipFlopCount`、`latchBitCount` 和 `storageCountComplete`，VS Code 时钟域列表展示触发器与锁存位数。按时钟源组对同一信号的写入区间取并集，去除重复写入的位。Liberty 的存储成员按已绑定的单个位计数。
- [x] **真机计数对照。** 批次 284 的 5 位 `choose_q` 用例得到 8 和 6 个触发器，与 Verdi 一致。新夹具 `test/fixtures/trace/clock_storage_tb.sv` 同时含整向量赋值、重叠的部分写入、同一向量的不同位由两个时钟驱动，以及升序向量的部分锁存。独立 KDB、Verdi NPI 与 Verilator 均得出 `clk_a` 有 8 个触发器和 3 个锁存位，`clk_b` 有 2 个触发器。Verdi 导出的域总数为 11 和 2。
- [ ] **动态写入的计数。** 新增 `dyn_q[d[2:0]]` 时，Verdi 把该向量的 8 个可写位计入时钟域，导出 `clk_b` 总数 10。Workbench 目前报告 2 个已确认的触发器，并标记计数不完整。证据在 `dynamic/report.jsonl` 与 `dynamic/verdi/domains.txt`。

证据位于 `/tmp/ww-clock-storage.gUjZxv`，包括 `targeted.log`、`gating.log`、`sdk.jsonl`、`verilator.jsonl`、`desktop-clk-a.png` 和 `verdi/domains.txt`。类型检查与扩展构建通过。集中回归 276 项通过，0 项失败，248 项按夹具配置跳过，见 `node-all.log`。OpenTitan 和 Nova 时钟绑定及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 286

- [x] **动态位选和位段计数。** 对可以确定取值范围的一维打包下标，按表达式位宽、符号和回绕计算下标区间。按 `+:` 或 `-:` 扩展到所写位段，再裁剪到声明范围。不同动态及固定写入重叠时只计一次。
- [x] **三种后端与 Verdi 对照。** 批次 285 的全范围位选用例得到 10 个触发器。新用例里，`dyn_q[d[1:0]]` 和两个固定写入覆盖 5 个不同的位，`clk_b` 合计 7 个触发器，两项均与 Verdi 一致。
- [x] **带偏移的位段扫值。** `part_q[(d[2:0] + 4'd1) +: 2]` 使 `clk_a` 总数为 20，Verdi 报告 21。VCS 扫完 8 个下标输入，实际写入 `part_q[1:9]`，位 0 始终为 X。独立 KDB、Verdi NPI、Verilator 和 VS Code 桌面均报告 8 个触发器和 12 个锁存位。
- [ ] **其余动态表达式。** 已声明有符号变量的 `-:` 裁剪通过真实 VCS 夹具。直接调用 `$signed` 的目标切片在当前 VIDE 返回缺少下标的赋值记录。Workbench 现在保留已确认的计数并标记不完整。多维动态目标以及无法精确推导的下标仍待核查。

证据位于 `/tmp/ww-clock-dynamic-storage.nKaRIe`，包括 `targeted-final.log`、`full-range.jsonl`、`verdi/domains.txt`、`sweep/coverage.txt`、`signed-typed/report.jsonl`、`signed/final-report.jsonl` 和 `desktop-clk-a.png`。类型检查和扩展构建通过。集中回归 280 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。OpenTitan 和 Nova 时钟绑定及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 287

- [x] **VIDE 符号转换。** `$signed(expr)` 和 `$unsigned(expr)` 复用已有的符号转换节点，保留操作数位宽和四态值。目标位选、目标切片和数据表达式均可传递转换。追踪保留参数中的信号依赖，识别到的系统函数名无需作为 RTL 符号解析。
- [x] **端到端动态写入。** 重新构建 VIDE 后，VCS 独立 KDB、Verdi NPI、Verilator 和 VS Code 桌面均报告 `clk_a` 有 8 个触发器和 7 个锁存位，`clk_b` 有 7 个触发器。DUT 范围无未解析操作数诊断。VCS 扫完 8 个输入编码，确认 `$signed(d[2:0]) -: 2` 仅写入 `part_q[0:3]`，其余位保持 X。真实 Verdi T-2022.06-SP2 的域总数为 21 和 10，Workbench 按实际可写范围给出 15 和 7。
- [ ] **多维动态目标。** `matrix_q[d[0]][d[2:1]]` 的夹具复现 Verdi 的 `clk_b` 总数 10，VCS 扫值覆盖了矩阵的全部 8 位。Workbench 报告 2 个已确认的触发器，计数标记不完整。证据见 `matrix/report.jsonl`、`matrix/verdi/domains.txt` 和 `matrix/sweep/coverage.txt`。

证据位于 `/tmp/ww-vide-sign-casts.WTUr1S`，包括 `vide-tests-final.log`、`targeted-final.log`、`vcs-final.jsonl`、`sdk-final.jsonl`、`verilator-final.jsonl`、`desktop-clk-a.png`、`sweep/coverage.txt` 和 `verdi/domains.txt`。VIDE 追踪测试 47 项通过，发布构建通过。Workbench 类型检查、扩展构建及 14 项定向测试通过。集中回归 283 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。OpenTitan 和 Nova 时钟绑定及 OpenTitan 仲裁器按源码语句反向回放复核通过。

### 长期对齐批次 288

- [x] **打包矩阵动态写入计数。** 按各维声明方向和剩余维度的位宽把动态坐标转换为线性存储区间。各下标读取不同的输入位时，可合并连续区间。多个下标读取同一位时，联合求值保留下标相关性。
- [x] **矩阵用例与真实 Verdi 一致。** `matrix_q[d[0]][d[2:1]]` 覆盖 8 个可写位。独立 KDB、Verdi NPI、Verilator 与 VS Code 桌面得到 `clk_b` 共 10 个触发器，与 Verdi T-2022.06-SP2 一致。
- [x] **共用下标的波形对照。** 对二维各 2 位的矩阵，`matrix_q[d[0]][d[0]]` 在 VCS 中只写入线性位 0 和 3，位 1 和 2 保持 X。Workbench 报告该域共 4 个触发器，Verdi 报告 6 个。升序与降序维度、整行选择、越界裁剪和超预算情形已做定向测试。
- [ ] **剩余范围。** 联合四态枚举支持最多 4 个不同的输入位。超出范围且无法证明各下标独立时，计数标记为不完整。用 `matrix_q[d[0]][d[2:1] +: 2]` 复现多维变量位段的差距。Workbench 已确认 2 个触发器并标记不完整，Verdi 报告 10 个，见 `indexed-part/report.jsonl` 和 `indexed-part/verdi/domains.txt`。

证据位于 `/tmp/ww-clock-matrix.fejD2h`，包括 `targeted.log`、`vcs.jsonl`、`sdk.jsonl`、`verilator.jsonl`、`desktop-mcp.json`、`verdi/domains.txt` 和 `correlated/coverage.txt`。类型检查、扩展构建、18 项定向测试、OpenTitan/Nova 时钟绑定以及 OpenTitan 源码语句反向回放通过。集中回归 287 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 289

- [x] **多维索引位段。** VIDE 保留打包数组的前缀下标、声明形状、末级位段宽度及方向。Workbench 用有界联合求值处理共用输入的下标，按声明裁剪并合并可写位。波形时序追踪可用已采到的操作数定位完整位段。
- [x] **真实工具对照。** `matrix_q[d[0]][d[2:1] +: 2]` 在独立 VCS KDB、Verdi NPI、Verilator 和 VS Code 桌面中均得到 `clk_b` 共 10 个触发器，与 Verdi T-2022.06-SP2 一致。相关下标的 `matrix_q[d[0]][d[0] -: 2]` 只覆盖线性位 0、4、5，真实 VCS 波形与 Workbench 的 5 个触发器计数吻合。
- [ ] **跨行越界的模拟器行为。** 对降序矩阵的 `matrix_q[0][3 +: 2]` 写入 `2'b10`，变量下标的真实 VCS 与 Verilator 仿真都更新了线性位 4，跨过了所选行。3 ns 的样本分别为 `xxx10xxx` 和 `00010000`，见 `clip/coverage.txt`。当前结构计数按声明维度裁剪，时序追踪对部分越界保留未解析状态。后续需把跨行行为与仿真器和采样证据绑定。复杂相关下标仍受联合枚举预算限制。

证据位于 `/tmp/ww-clock-matrix-part.apmDdb`，包括 `vide-tests.log`、`targeted.log`、`temporal.log`、`vcs.jsonl`、`sdk.jsonl`、`verilator.jsonl`、`desktop-mcp.json`、`minus/coverage.txt` 和 `verdi/domains.txt`。VIDE 追踪测试 48 项通过，发布构建通过。Workbench 类型检查、扩展构建、OpenTitan/Nova 时钟绑定以及 OpenTitan 源码语句反向回放通过。集中回归 291 项通过，0 项失败，248 项按夹具配置跳过，见 `node-recheck.log`。

### 长期对齐批次 290

- [x] **从波形识别跨行写入。** 只有稳定下标、跨行位的实际变化及右值比对都支持该写入时，时序候选才采用线性位段。追踪报告注明来自波形。仅覆盖行内时，按声明裁剪并保留右值的原始位位置。相互矛盾的变化仍标为未解析。
- [x] **真实波形复核。** `matrix_q[d[0]][d[2:1] +: 2]` 在 3 ns 的实测跨行写入，在独立 VCS KDB 加 VCD、Verdi NPI 加 FSDB、Verilator 加 VCD 三种入口均定位为 `[4:3]`。预期和采样右值都为 `10`。VS Code 桌面打开 FSDB，在游标 A 发起追踪并验证了报告的跨行证据标记。
- [ ] **剩余范围。** 结构计数仍按各维声明处理。缺少跨行变化证据的时刻，以及需要以执行日志确认的写入归属，还需分别核对。

证据位于 `/tmp/ww-clock-matrix-spill.ho8YZP`，包括 `targeted-final.log`、`vcs.jsonl`、`sdk.jsonl`、`verilator.jsonl`、`projected.jsonl`、`desktop-trace.json`、`desktop-trace.png` 和 `verdi/domains.txt`。类型检查、扩展构建、19 项定向测试、OpenTitan/Nova 时钟绑定以及 OpenTitan 的源码语句反向回放通过。集中回归 294 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 291

- [x] **以 VCS 执行日志确认跨行写入。** 探针保留原语句的 packed 选位形式，记录求值阶段的下标操作数、右值和提交位段。支持直接信号和带固定选位或切片的下标。追踪使用已验证的提交范围关联源语句、求值顺序和下标值。
- [x] **真实跨行和同值提交。** VCS T-2022.06-SP2 在 3 ns 将右值 `10` 写入 `[4:3]`，封存日志记录 `d=00000110`、求值序号 4、值变化序号 5 和提交序号 6。15 ns 对 `[2:1]` 的同值写入保留独立提交序号 16。探针启用前后的 `matrix_q` 波形完全一致。Headless 和 VS Code 桌面的 MCP 均验证了两次提交归属。
- [ ] **剩余范围。** 更复杂的下标表达式、跨出整个 packed 对象的边界裁剪及 Verilator 的执行级归属仍待核查。本批对 `+:` 语句完成真实 VCS 验收。

证据位于 `/tmp/ww-matrix-commit.18Bquj`，包括 `probed-linked/raw.jsonl`、`sealed.jsonl`、`replay.jsonl`、`wave-parity.txt`、`desktop-trace.json`、`targeted.log` 和 `native-targeted.log`。类型检查、扩展构建、6 项定向测试、OpenTitan/Nova 时钟绑定与 OpenTitan 源码语句反向回放通过。集中回归 295 项通过，0 项失败，248 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 292

- [x] **保持 VCS 标量部分越界写入的仿真行为。** 拼接标签的 NBA 在 `scalar_q[-1 +: 3]` 实测吞掉了对 `[1:0]` 的写入。部分越界时先调度独立的原 RTL 写入，再调度标签，并从目标存储核对提交。5 ns 和 7 ns 的实际提交值分别为 `10` 和 `11`，执行回放保留尝试范围 `[1:-1]`、实际范围 `[1:0]` 和右值依赖。
- [x] **核对多维 packed 对象两端的裁剪。** 起点在各维声明内时，3 ns 的 `+:` 从 `[9:7]` 裁剪到 `[7:7]`。11 ns 的 `-:` 从 `[0:-2]` 裁剪到 `[0:0]`。同一右值 `001` 下，真实 VCS 的阻塞写入对应 `d[2]`，非阻塞写入对应 `d[0]`。封存日志与时序追踪均保留该区别。
- [x] **标记多维下标越界或未知时无法确认的提交。** VCS T-2022.06-SP2 在夹具中执行 `down_q[0][-1 -: 3]` 时，7 ns 仍更新了整个对象的位 7。此类下标保留 RHS、求值记录和波形回调，执行结果标为 `assignment-unobserved`。
- [ ] **剩余范围。** 多维异常坐标的物理归属、部分越界的多进程同 tick 竞争、更复杂的下标表达式和 Verilator 的执行级归属仍待核查。Verilator 5.054 在该夹具的越界访问观测到不同的位变化。本轮裁剪和 RHS 归属结论适用于实测的 VCS 版本及形状。

夹具为 `test/fixtures/trace/vcs_packed_edge_tb.sv`。证据位于 `/tmp/ww-packed-edge.pIGmTm`，包括 `fixed-probe/raw.jsonl`、`sealed.jsonl`、`replay-final.jsonl`、`fixed-wave-parity.txt`、`synopsys-value/values.txt`、`vlt/run.log` 和 `real-designs.log`。四个目标的 VCS VCD 时间线在探针启用前后完全一致，Verdi 的 `fsdbreport` 复核了转存 FSDB 的值。类型检查、扩展构建、8 项定向测试、重新编译的四种标量裁剪方向回放及 OpenTitan/Nova 时钟绑定通过。集中回归 233 项通过，0 项失败，311 项按本轮夹具配置跳过，见 `node-fixed.log`。

### 长期对齐批次 293

- [x] **验证部分越界的同 tick 竞争。** 真实 VCS T-2022.06-SP2 覆盖固定片段与裁剪片段重叠、两个裁剪片段重叠、分离片段，以及交换独立进程的触发次序。启用探针前后的 VCD 时间线一致。2 ns 和 4 ns 的回放保留了中间值、变化回调序号和各自的提交语句。
- [x] **呈现同一个 bit 的多笔同值写入。** 6 ns 的两笔 NBA 都写入保持值 `1`。封存回放现在按提交记录分别展示两笔写入及其右值来源。该路径要求完整的写入和回调覆盖，并验证这一时刻的回调在所选位上维持相同值。Headless 和 VS Code 桌面的 MCP 都验证了两笔写入。在线与封存回放共用部分越界右值的校验规则。
- [ ] **剩余范围。** 无法确认的提交、混合阻塞与非阻塞的同值竞争，以及 Verilator 的执行级归属仍待核查。Verilator 5.054 运行同一 RTL 时产生不同的越界结果，本批的提交结论以 VCS VPI 为依据。

夹具为 `test/fixtures/trace/vcs_clipped_race_tb.sv`。证据位于 `/tmp/ww-clipped-race.gq1unG`，包括 `before-ordered.txt`、`before/raw.jsonl`、`before/sealed.jsonl`、`trace-summary.txt`、`desktop-trace.json`、`verdi-values.txt`、`verilator/trace.vcd` 和 `real-designs.log`。Verdi 的 `fsdbreport` 本轮复核时刻末的稳定值，VCS VPI 和 VCD 提供时刻内的变化。类型检查、扩展构建、11 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 235 项通过，0 项失败，310 项按本轮夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 294

- [x] **混合赋值的同值回放。** 在 VCS 探针与原始波形逐次变化一致的用例中，4 ns 与 8 ns 的阻塞和非阻塞提交都写入 `q[0]=1`。追踪分别保留两条 RTL 语句、提交序号、裁剪范围和来源 `bv[2]`、`av[0]`。游标移动到 10 ns 后，只有 `q[7]` 更新，追踪仍显示位 0 的两条 8 ns 提交。6 ns 实际有毛刺时，两次变化仍按原顺序显示。
- [x] **封存时可核对原始波形。** `seal-vpi` 支持 `--reference-wave BASELINE.vcd`。对比覆盖探针目标的四态历史、同 tick 顺序、物理时间及波形时间范围。复现用例中，先调度 NBA 再发生阻塞写入时，探针给 6 ns 增加了一个原始波形没有的跳变。打开检查后，命令指出信号及差异时刻，且没有生成封存日志。
- [ ] **剩余范围。** 先调度 NBA 的竞争仍需消除探针对执行结果的影响。分离监测进程的实验保持了原始 VCD，但 2 ns 的标签先于目标变化，提交无法验证。在线混合竞争与 Verilator 的执行级归属仍待核查。Verilator 5.054 在同一夹具上产生了不同的越界结果。

夹具为 `test/fixtures/trace/vcs_mixed_store_tb.sv`，用 `NBA_FIRST_RACE` 切换到复现波形差异的调度次序。证据位于 `/tmp/ww-mixed-store.B2FmDE`，包括 `wave-parity.txt`、`rejected.log`、`split-monitor/raw.jsonl`、`positive/wave-parity.txt`、`positive/replay-final.jsonl`、`positive/verdi-values.txt`、`positive/verilator/trace.vcd` 和 `real-designs.log`。类型检查、扩展构建、12 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 236 项通过，0 项失败，310 项按本轮夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 295

- [x] **在原始 VCS 进程上记录语句证据。** `+wave_statement_scope` 的 VPI 回调现在把单层 packed 位选和位段关联到监看的向量。对直接读取的网线、寄存器、整数和适用常量保留四态 RHS 样本。封存回放及执行报告显示语句位置、进入顺序和进入时的 RHS。
- [x] **复核先调度 NBA 的竞争。** 原始 RTL 配合 VCS T-2022.06-SP2 原生语句回调的 VCD 通过 `--reference-wave`，与无回调基线的变化顺序一致。2 ns 和 4 ns 均采到两类赋值。6 ns 只采到阻塞赋值入口和 `q=0xxxxx00` 的变化，原生路径将证据保留为语句入口与波形回调。
- [ ] **剩余范围。** 原生 VPI 在此用例把动态索引位段报告为普通 part-select，端点接口返回下标与位宽，但没有给出位段方向。还需结合已验证的 RTL 和回调顺序建立实际提交归属。同值提交、不能直接采样的复杂 RHS 和在线混合竞争仍需验收。改写 RTL 的 DPI 路径在批次 294 的调度下仍有已复现的波形差异。

证据位于 `/tmp/ww-vcs-native-store.E4hlAX`，包括 `final/raw.jsonl`、`final/sealed.jsonl`、`replay.jsonl`、`ranges/run.log`、`targeted.log` 和 `real-designs.log`。类型检查、扩展构建、13 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 237 项通过，0 项失败，310 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 296

- [x] **记录语句进入时的目标下标。** VCS 原生 VPI 记录直接可读的四态下标、符号、位宽和固定切片范围。VCS T-2022.06-SP2 在该夹具把动态位段报告为普通 part-select，回放通过构建清单校验源码，再按实例、源码位置和赋值类型匹配到唯一的 RTL 语句，从 RTL 取 `+:` 或 `-:` 的方向。
- [x] **显示尝试范围和声明内位段。** 真机用例验证了降序向量的 `[1:-1]` 与 `[1:0]`，升序向量的 `[6:8]` 与 `[6:7]`，以及完全越界的 `[-1:-3]`。含 X/Z 的下标标记为未知。缺少已校验源码时，回放保留原始下标记录。启用原生回调前后的 VCD 通过 `--reference-wave`。
- [ ] **剩余范围。** 当前结果描述语句进入时选择的范围。真实提交归属仍需配对有序变化回调。多维目标、复杂下标表达式和在线混合竞争仍待验收。

夹具为 `test/fixtures/trace/vcs_native_range_tb.sv`。证据位于 `/tmp/ww-native-range.zxdZvW`，包括 `native/raw.jsonl`、`native/sealed.jsonl`、`replay.jsonl`、`discover/run.log`、`targeted.log` 和 `real-designs.log`。类型检查、扩展构建、14 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 238 项通过，0 项失败，310 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 297

- [x] **将有序波形变化配对到原生语句入口。** 原生 VPI 日志声明监看的语句作用域。封存回放要求源码通过校验，且完整向量的回调序列与波形一致。配对同时检查时刻内的回调顺序、位段和四态 RHS。只有在完整序列的所有有效配对中都指向同一入口时，时序节点才展示该入口及其位段和 RHS。
- [x] **复核混合竞争。** 原始 VCS RTL 的 VCD 通过参考波形校验。2 ns 的三个回调分别匹配阻塞位段、非阻塞位段和固定 bit 写入。6 ns 的位 0 变化匹配阻塞语句入口 8。8 ns 的位 0 变化有两个相容的入口，回放保留回调并将语句归属留空。4 ns 的同值写入保留语句进入记录。
- [ ] **剩余范围。** 原生语句配对提供变化归属。仿真器提交时刻、原生同值写入的提交证据、多维目标和在线混合竞争仍需独立验收。

证据位于 `/tmp/ww-native-writes.cCTe4N`，包括 `fixed/raw.jsonl`、`fixed/sealed.jsonl`、`replay-fixed.jsonl`、`targeted.log` 和 `real-designs.log`。类型检查、扩展构建、15 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 239 项通过，0 项失败，310 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 298

- [x] **将原生语句配对用于在线追踪。** VCS 会话回报实际注册的语句作用域。在线追踪校验构建和源码，检查事件序号、保留窗口和完整向量变化，再用与封存回放相同的规则配对语句。用户可以直接查询暂停时刻，无需提供封存日志。
- [x] **真实 VCS 在线验收。** 在 2 ns 暂停时，三次波形变化分别匹配三个语句入口。6 ns 的位 0 变化匹配阻塞写入。4 ns 保留两条同值写入的语句入口。8 ns 的位 0 变化仍有两个相容来源，显示回调序号并将归属留空。缺少构建校验的对照查询未产生语句配对。
- [ ] **剩余范围。** 在线路径验证了时刻结束暂停时的变化归属。原生同值写入的提交证明、多维目标及接入 VS Code DAP 后的操作级验收仍待核查。

证据位于 `/tmp/ww-live-native.yKldy0`，包括 `live.jsonl`、`live-input.jsonl`、`run/raw.jsonl`、`targeted.log` 和 `real-designs.log`。类型检查、扩展构建、16 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 240 项通过，0 项失败，310 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 299

- [x] **修复 VCS 原生源码断点的行号匹配。** VS Code 从编辑器发送的断点带列号。当 VCS 语句入口只报告源文件和行号时，调试适配器将该回调与同一行的断点匹配。Verilator 的同一行多个赋值仍按列绑定，真实夹具通过定向回归。
- [x] **验收 VNC 上的标准启动流程。** 在用户的 `:25` 桌面从 `.vscode/launch.json` 启动 VCS T-2022.06-SP2，打开完整实时波形编辑器，在源码第 12 行于 2、4、6、8 ns 停下。暂停点的在线追踪与前一批的命令行验收一致。移除断点后执行单步到 10 ns，再继续到 11 ns 正常结束。运行输出的 VCD 与参考轨迹仅有日期字段差异。
- [ ] **剩余范围。** VCS 原生回调只报告行号时，同一行的多个语句仍共用行级断点。多维目标和无跳变写入的提交证据仍待核查。

证据位于 `/tmp/ww-vnc-native-launch.uwNI5T`，包括 `.vscode/launch.json`、`dap-before-fix.jsonl`、`dap.jsonl`、`verified.json`、`breakpoint.png`、`vcd-diff.txt` 和 `real-designs.log`。类型检查、扩展构建、4 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 242 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 300

- [x] **采集 VCS 原生多维 packed 索引位选的外层坐标。** 沿 VPI 左值的父对象找到监看的完整向量，采集各维四态索引和 RHS。回放及在线追踪核对已验证的 RTL 声明和实际向量宽度。只在起点落入声明坐标，且完整向量变化与 VPI 回调一致时，将可唯一匹配的变化归到语句入口。
- [x] **复核向量边缘和越界。** 3 ns 的 `+:` 尝试写平坦位段 `[9:7]`，归因范围为 `[7:7]`。11 ns 的 `-:` 尝试写 `[0:-2]`，VCS 的阻塞和非阻塞赋值分别写入 bit 0 的 `0` 和 `1`。7 ns 和 17 ns 的越界起点实际改变了最高位，保留变化和回调序号，语句归属留空。19 ns 的 X 下标显示为未知。VCS 原生采集 VCD 与无插件基准仅日期字段不同，Verdi T-2022.06-SP2 的 FSDB 导出复核了完整向量。Verilator 同一夹具的越界行为不同。
- [ ] **剩余范围。** 多维动态 bit select、固定切片和无跳变写入仍需分别核查。VCS 越界起点的实际写入规则需要独立证据。

证据位于 `/tmp/ww-native-packed-target.pWxBqo`，包括 `native/packed-raw.jsonl`、`native/packed-sealed.jsonl`、`case-replies.jsonl`、`live-final.jsonl`、`verdi-values.txt`、`verilator/run.log` 和 `real-designs.log`。类型检查、扩展构建、5 项定向测试及 OpenTitan/Nova 时钟绑定通过。集中回归 243 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 301

- [x] **归因多维动态 bit select、动态整行和固定切片。** VCS 原生采集结构保留动态下标、固定切片边界及独立存储上的常量 RHS 选段。Vide 将多维字面量切片降为带坐标和方向的位段。VCS 折叠常量外层坐标时，追踪从已校验的 RTL 恢复坐标，继续核对完整向量变化和语句顺序。
- [x] **核对混合声明方向和四态。** 在 `[0:1][3:0]` 上，3 ns 和 7 ns 的动态 bit 分别归到平坦 bit 6、bit 1，阻塞固定切片分别归到 `[6:5]`、`[2:1]`，动态整行分别归到 `[7:4]`、`[3:0]`。两个轴的越界下标和 X 下标均未被归为有效写入。VCS 在线暂停和封存回放均匹配语句入口。原生采集与无插件基准 VCD 除日期外逐字节相同。Verdi T-2022.06-SP2 的 FSDB 导出和 Verilator 5.054 在八组范围内选段的值一致。
- [ ] **剩余范围。** VCS 本例中的全外层切片 `outer_q[0:1]` 回调缺少可用左值，仍只有波形变化证据。非字面量固定切片边界和无跳变写入的提交证据仍待核查。

夹具为 `test/fixtures/trace/vcs_packed_select_tb.sv`。证据位于 `/tmp/ww-native-packed-select.BU4og8`，包括 `discover/run.log`、`native/raw.jsonl`、`case-replies.jsonl`、`live-replies.jsonl`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。类型检查、扩展构建、Vide 源码追踪的 48 项测试及 OpenTitan/Nova 时钟绑定通过。集中回归 244 项通过，0 项失败，309 项按夹具配置跳过，其中 6 项 VCS 原生定向用例通过，见 `node-verified.log`。

### 长期对齐批次 302

- [x] **归因 VCS 原生整值赋值并修正回调顺序假设。** 原生记录标出完整左值的宽度，在线与封存回放用已校验的 RTL 和波形范围绑定标量及 packed 向量。6 ns 时阻塞、非阻塞两条 `q` 语句入口均早于同一值变化回调，两条 RHS 都是 `1`。归因保留回调序号，语句归属留空。同一时刻的 `packed_q[0:2]` 值 `101` 可唯一归到整值非阻塞入口。
- [x] **实测无跳变证据边界。** 3 ns 的同值赋值仅有语句入口。6 ns 越界的 `pair[2]` 记录越界，受 force 屏蔽的赋值保留入口和 RHS。8 ns 条件关闭时没有对应赋值入口。VCS T-2022.06-SP2 拒绝在上述对象上注册 `cbAssign`。给 `cbNBASynch` 传语句对象仍得到无对象的时隙回调，无法绑定单次赋值。原生路径在无跳变时保留入口证据，提交仍待独立验证。
- [ ] **剩余范围。** 无跳变提交的原生证明、全外层 packed 切片以及非字面量固定切片边界仍待核查。

夹具为 `test/fixtures/trace/vcs_native_hold_tb.sv`。证据位于 `/tmp/ww-native-no-transition.QEGbOl`，包括 `probe/run.log`、`final/raw.jsonl`、`final/sealed.jsonl`、`targeted.log`、`verdi-values.txt` 和 `cross-check.log`。VCS 采集和基准 VCD 仅日期不同。Verdi 的 FSDB 导出复核了四个向量或标量，Verilator 5.054 的 `q` 与 `packed_q` 在 1、6、11、14 ns 匹配。类型检查、扩展构建、7 项原生 VCS 定向用例和 OpenTitan/Nova 时钟绑定通过。集中回归 245 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 303

- [x] **解析多维固定切片的参数边界。** Vide 保留边界表达式。Wave Workbench 按实例从展开设计中解析参数，计算固定边界及切片方向，覆盖入口写入和作为赋值右值的读取。原生采集保留 VCS 左值的实际位宽和外层下标。追踪将位宽与展开后的声明核对，再用完整波形变化匹配入口。较宽的 RHS 按赋值位宽截取低位用于匹配，证据仍保留原始 RHS。
- [x] **对照不同参数覆盖和声明方向。** 同一模块的两个实例分别使用 3 位和 2 位切片。3 ns 和 7 ns 共八组写入在封存回放中匹配，在线暂停复核了两个实例。VCS 原生采集的 VCD 与基准除日期外一致。Verdi FSDB 导出复核了读取结果，Verilator 5.054 的八组有效写入和四组读取样本与 VCS 一致。
- [ ] **剩余范围。** 全外层 packed 切片、组合表达式内部的嵌套参数切片、无跳变写入的原生提交证据仍待核查。

夹具为 `test/fixtures/trace/vcs_packed_bounds_tb.sv`。证据位于 `/tmp/ww-native-parameter-slices.mYrVvb`，包括 `inspect/run.log`、`native/parameter-raw.jsonl`、`native/sealed.jsonl`、`case-replies.jsonl`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。类型检查、扩展构建、8 项 VCS 原生定向用例、48 项 Vide 源码追踪测试及 OpenTitan/Nova 时钟绑定通过。集中回归 246 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 304

- [x] **在 VCS 左值缺失时恢复固定外层 packed 切片。** VCS T-2022.06-SP2 对全外层、部分外层和三维内层行切片的语句回调均可能缺少左值句柄。在线和封存回放用同一展开实例中唯一的语句位置关联已验证 RTL，计算扁平位段，再核对完整回调序列和 RHS。报告和 Trace Explorer 标明位段来自 RTL。
- [x] **核对匹配和歧义。** 3 ns 的三个切片归属范围分别为 `[7:0]`、`[11:4]`、`[11:4]`。5 ns 的竞争用例将两次不同值变化分别匹配到阻塞和非阻塞语句。7 ns 两条相容写入以及同一行的两个候选保留回调序号，归属留空。缺少构建校验的对照查询也保留回调并将归属留空。无法采样 RHS 的语句仍参与候选约束。
- [ ] **剩余范围。** 左值缺失时的动态外层坐标、组合表达式中的嵌套参数切片和原生无跳变提交仍待独立验证。

夹具为 `test/fixtures/trace/vcs_native_outer_slice_tb.sv`。证据位于 `/tmp/ww-native-outer-slice.SSxIEM`，包括 `relation/run.log`、`final/raw.jsonl`、`final/sealed.jsonl`、`targeted.log`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。原生采集 VCD 与基准除日期外相同。Verdi FSDB 导出复核了四个目标的槽末值，Verilator 5.054 对照的 20 个选段样本与 VCS 一致。类型检查、扩展构建、9 项 VCS 定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 247 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 305

- [x] **按实例解析嵌套的固定参数切片。** 追踪遍历拼接、条件表达式、位运算、赋值目标和控制谓词，在同一展开实例内解析参数，并保留表达式结构。VCS 夹具的两个实例分别使用 3 位和 2 位切片，两侧条件分支与单维掩码均解析出各自的边界。
- [x] **复核求值和执行顺序限制。** 六次寄存器采样的计算值与实际波形一致，稳定输入下的两个控制谓词得到明确结果。组合输入与输出同刻变化时，缺少可确定的求值顺序，候选保留为可能来源。VCS 经 Verdi 导出的 FSDB 与 Verilator 5.054 在八个时刻的六个信号共 48 个样本一致。
- [ ] **剩余范围。** 左值缺失时的动态外层坐标和原生无跳变提交仍待独立验证。

夹具为 `test/fixtures/trace/vcs_nested_bounds_tb.sv`。证据位于 `/tmp/ww-nested-parameter-slices.PwpHV4`，包括 `before.jsonl`、`after.jsonl`、`final-replies.jsonl`、`verdi-final.txt`、`cross-check.log` 和 `real-designs.log`。类型检查、扩展构建、10 项定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 248 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 306

- [x] **保留 VCS 动态外层切片的原生坐标。** 三维左值的外层 `vpiVarSelect` 现在能关联到完整向量。VCS 把二维左值降为单行对象时，追踪用该对象的 4 位宽验证轴步长，并从已校验的 RTL 取两行宽度。两种形式都使用语句入口的原生下标和完整值变化核对归因。
- [x] **复核同刻变化、毛刺和跨行。** 5 ns 下标更新，7 ns 下标先变为 1 又回到 2，两次写入都按入口下标 2 归到 `[15:8]`。9 ns 的 X 下标标为未知。11 ns 二维目标裁剪为 `[15:12]`，三维阻塞写入跨行覆盖 `[19:12]`。封存回放核对八组写入，在线暂停核对两个 7 ns 写入。Verdi FSDB 复核 VCS 槽末值，Verilator 在 3、5、7 ns 的已知位一致，11 ns 的序列受此前 X 下标处理差异影响。
- [ ] **剩余范围。** VCS 对动态外层行加固定内层切片仍可能给出零宽、无固定切片标志的句柄。完全缺失或无法采样的动态坐标，以及原生无跳变提交仍待独立验证。

夹具为 `test/fixtures/trace/vcs_dynamic_outer_tb.sv`。证据位于 `/tmp/ww-dynamic-outer-slice.9E7L0B`，包括 `probe/run.log`、`extra-probe/run.log`、`native/projected-raw.jsonl`、`native/sealed.jsonl`、`case-replies-final.jsonl`、`verdi-final.txt` 和 `cross-check.log`。采集与基准 VCD 除日期外一致。类型检查、扩展构建、11 项定向用例和 OpenTitan/Nova 时钟绑定通过。集中回归 249 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 307

- [x] **恢复 VCS 零宽句柄的切片证据。** 回调保留两个字面量操作数和原生外层坐标。追踪用已校验的 RTL 核对固定边界或索引基址与宽度，再匹配完整波形变化。实测的升序固定切片 `[1:2]` 和索引切片 `[1 +: 2]` 回调都返回 `[1,2]`，追踪分别按各自的 RTL 声明求值。
- [x] **验证动态行和异常下标。** 四种目标在 3 ns 归到 `[27:20]`，在 5 ns 和 7 ns 归到 `[11:4]`，共核对十二组封存回放。7 ns 行下标有同刻毛刺，四种目标的在线暂停均按入口下标 1 归因。9 ns 的未知行和 11 ns 的越界行均无波形写入归因。Verdi FSDB 复核了 VCS 槽末值，Verilator 5.054 在 3、5、7 ns 的已知位一致。
- [ ] **剩余范围。** 原生回调无法提供动态坐标时的归因，以及无跳变写入的独立提交证据仍待核查。

夹具为 `test/fixtures/trace/vcs_zero_width_part_tb.sv`。证据位于 `/tmp/ww-zero-width-vpi.Kgyj3D`，包括 `probe/run.log`、`native/raw.jsonl`、`native/sealed.jsonl`、`case-replies-final.jsonl`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。采集与基准 VCD 除日期外一致。类型检查、扩展构建、12 项定向用例和 OpenTitan/Nova 时钟绑定通过。集中回归 250 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 308

- [x] **采集可验证的动态下标表达式。** 原生回调先检查整个 VPI 操作数树，仅采样由支持的整数算术、位运算和普通变量组成的表达式。VCS 未给出运算符的符号属性时，按这组运算符的操作数规则确定符号。含函数调用的下标保留语句与波形证据，动态坐标未采样。
- [x] **验证符号、四态和函数副作用。** `row ^ flip` 的写入分别归到 `[6:5]` 和 `[2:1]`，有符号加法基址为 `-1` 时匹配裁剪后的 bit 0。X 基址显示为未知。5 ns 在线暂停复核这两条归因。含函数调用的异或表达式在线和封存回放均保留回调且归属留空。函数共执行五次，与无采集基准一致，VCD 除日期外逐字节相同。
- [ ] **剩余范围。** VPI 缺少下标对象、运算类型或符号证据时，仍需独立来源验证动态坐标。原生无跳变提交也待核查。

夹具为 `test/fixtures/trace/vcs_expression_index_tb.sv`。证据位于 `/tmp/ww-expression-coordinates.uJiN1x`，包括 `typed/run.log`、`final/raw.jsonl`、`final/sealed.jsonl`、`final-replies.jsonl`、`verdi-final.txt`、`cross-check.log` 和 `real-designs.log`。Verdi FSDB 复核 VCS 槽末值。Verilator 5.054 的两组矩阵已知位和函数计数一致，标量切片在 5 ns 的负基址和 9 ns 的 X 基址出现差异。类型检查、扩展构建、13 项定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 251 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 309

- [x] **从稳定操作数恢复动态 packed 切片。** VCS 回调已识别目标信号但未采到下标时，追踪从已校验 RTL 求值。波形与完整的监看回调都要支持操作数在该时刻保持稳定，已有前序回调的值还需与波形一致。追踪随后用完整目标向量的变化和 RHS 核对归属，并标明位段来自稳定下标。
- [x] **验收在线暂停和封存回放。** `address >> shift` 在 3 ns 和 9 ns 分别归到 `[6:5]` 和 `[2:1]`。5 ns 下标改变时、7 ns 下标发生毛刺时，以及未监看下标的对照记录均保留回调序号并将归属留空。Verdi 的 FSDB 导出复核 VCS 槽末值，Verilator 在五个时刻的 15 个信号样本中已知位均一致。
- [ ] **剩余范围。** 整个动态左值句柄缺失、同刻变化且缺少入口下标的归因，以及无跳变写入的独立提交证据仍待核查。

夹具为 `test/fixtures/trace/vcs_stable_index_tb.sv`。证据位于 `/tmp/ww-stable-index-evidence.qStVos`，包括 `native/raw.jsonl`、`native/sealed.jsonl`、`native/unwatched.jsonl`、`targeted-final.log`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。采集与基准 VCD 除日期外一致。类型检查、扩展构建和 OpenTitan/Nova 时钟绑定通过。集中回归 252 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 310

- [x] **恢复缺少整个左值句柄的动态 packed 切片。** 在线和封存追踪按已校验的实例及语句位置接收原生入口，用稳定下标操作数计算实际位段，再核对完整目标向量与 RHS。下标不稳定时，入口和回调仍留在结果中。
- [x] **对照真实 VCS 与句柄缺失场景。** VCS T-2022.06-SP2 的五种探测写入中，固定行切片原生返回空句柄，动态写入仍返回句柄。另用测试版采集器仅屏蔽动态夹具第 9 行的左值句柄。该用例在线和封存回放均把 3 ns、9 ns 分别归到 `[6:5]`、`[2:1]`，5 ns 的下标变化与 7 ns 的毛刺均保留回调，归属留空。实际 VCS 波形除日期外与无采集基准相同。Verdi FSDB 导出与上一批同一 RTL 的 Verilator 对照数据在 15 个样本上的已知位一致。
- [ ] **剩余范围。** 原生空句柄的动态夹具、同刻变化且缺少入口下标的归因，以及无跳变写入的独立提交证据仍待核查。

复用 `test/fixtures/trace/vcs_stable_index_tb.sv`。证据位于 `/tmp/ww-dynamic-lhs-sites.E6Z8nH`，包括 `native/raw.jsonl`、`withheld-lhs.c`、`withheld/raw.jsonl`、`withheld/sealed.jsonl`、`replies.jsonl`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。类型检查、扩展构建、15 项定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 253 项通过，0 项失败，309 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 311

- [x] **归因同刻下标变化的 packed 切片。** 追踪核对操作数的时刻前值以及本时刻 VPI 回调与波形中的有序变化。将这些值代入已校验的 RTL，保留可能位段。只有目标变化、RHS 和同刻其他写入共同确定唯一语句及位段时，才建立归因。
- [x] **核对唯一和重叠候选。** 原生采集与屏蔽左值句柄的测试版均在在线和封存追踪中将 5 ns 和 7 ns 的写入归到 `[2:1]`。重叠夹具的 `[1:0]` 与 `[2:1]` 都能解释同一次变化，两种入口均保留回调序号，归属留空。Verdi FSDB 和 Verilator 对照的 5 ns 槽末值为 `00000111`，采集 VCD 与基准除日期外一致。
- [ ] **剩余范围。** 操作数波形与回调序列不一致或存在多个相容位段时，求值顺序仍缺证据。原生无跳变提交和 VCS 原生动态空句柄还需独立验证。

重叠夹具为 `test/fixtures/trace/vcs_overlapping_index_tb.sv`。证据位于 `/tmp/ww-index-transition-evidence.nQw81C`，包括 `disjoint-replay.jsonl`、`overlapping-replay.jsonl`、`native/raw.jsonl`、`verdi-values.txt`、`verilator/trace.vcd` 和 `real-designs.log`。类型检查、扩展构建、16 项定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 254 项通过，0 项失败，309 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 312

- [x] **在 VCS 语句入口采集目标值。** 原生回调读取监看的完整 packed 向量。在线与封存报告展示目标和 RHS 的入口样本。等宽整值赋值显示两个样本是否相等。已有位段写入保留完整目标样本和切片范围。
- [x] **验证同值、竞争和 force。** 3 ns 的两个 `q` 入口均为目标 `0`、RHS `0`。6 ns 阻塞入口的目标为 `0`，随后非阻塞入口的目标为 `1`，这两条 RHS 都为 `1`。受 force 屏蔽的目标仍为 `0`，RHS 为 `1`。UCLI 的 `drivers` 输出提供驱动语句位置，尚未提供逐笔提交事件。采集和基准的 VCD 除日期外一致。Verdi FSDB 导出的槽末值与同一 RTL 的 Verilator 对照数据一致。
- [ ] **剩余范围。** 原生无跳变写入仍缺少独立提交证据，动态空左值的原生触发条件仍待核查。

复用 `test/fixtures/trace/vcs_native_hold_tb.sv`。证据位于 `/tmp/ww-vcs-entry-value.4Z9KPj`，包括 `drivers/run.log`、`final/raw.jsonl`、`final/sealed.jsonl`、`targeted-new.log`、`verdi-values.txt`、`cross-check.log` 和 `real-designs.log`。类型检查、扩展构建和 OpenTitan/Nova 时钟绑定通过。集中回归 255 项通过，0 项失败，309 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 313

- [x] **用语句入口采样归因延后送达的变化。** 追踪核对同 tick 的完整波形和 VPI 值变化序列，再用各入口的目标采样确定该语句执行前至少已经发生的变化。值重复出现时取最早可能的位置，剩余候选仍按位段、RHS 和其他写入判定唯一归属。
- [x] **验收在线与封存追踪。** VCS T-2022.06-SP2 在 6 ns 依次上报阻塞入口 14、非阻塞入口 15 和值变化回调 19。两个 RHS 都是 `1`，非阻塞入口已经读到 `1`。在线和回放均将 `0 → 1` 归到阻塞入口的 `[0:0]`。原有未采到入口值的记录保持歧义。将入口采样改成与波形冲突的 `X` 后，回放保留回调 19，归属留空。
- [ ] **剩余范围。** 原生无跳变提交仍缺独立证据，VCS 原生动态空左值的触发条件仍待验证。

复用 `test/fixtures/trace/vcs_native_hold_tb.sv` 和批次 312 的 VCS 原始采集、Verdi FSDB 导出及 Verilator 槽末对照。采集 VCD 与基准除日期外一致。类型检查、扩展构建、2 项定向用例及 OpenTitan/Nova 时钟绑定通过。集中回归 255 项通过，0 项失败，309 项按夹具配置跳过。证据位于 `/tmp/ww-entry-order-evidence.rNkzMx` 的 `targeted-final.log`、`node-final.log` 和 `real-designs.log`。

### 长期对齐批次 314

- [x] **复现超过安全整数范围的精度差异。** VCS T-2022.06-SP2 的原生 VCD、Verdi 的 FSDB 导出及 Verilator 5.054 的 VCD 都在 tick `9007199254740991` 到 `9007199254740994` 依次保存 `1,0,1,0`。Workbench 独立读者按原始 tick 查询得到相同结果。Verdi T-2022.06-SP2 在 VNC 上通过 nWave Tcl 按时间取值时，`9007199254740993` 返回 `0`。
- [x] **核对原生 nCompare 和 Workbench 的精确对照。** 两份 VCS 输出仅在 `9007199254740993 ps` 的 `q` 上相差 `1 ↔ 0`，持续 `1 ps`。原生 nCompare、Workbench 原生 FSDB 读者和独立 VCD 读者报告相同的起点和值。两份 VCD 都记录了最后的独立结束信号，以覆盖差异所在的完整时间窗。
- [x] **明确报告查看器的范围限制。** 查看器在 A/B 输入及对照跳转请求超过 `2^53−1` 时报告原始时间和精度限制。Chromium 用真实 VCS 波形确认最大安全 tick 可定位，之后的请求保留已有游标并显示原因。
- [x] **实现精确的大 tick 查看。** 批次 315–317 完成波形视窗、A/B 游标、标记和比较双侧同步，并验收相邻 tick 取值、跳转、保存重开及从差异进入时序追踪。

证据位于 `/tmp/ww-u64-tick.VCyDvT`，包括 `u64_tick_tb.sv`、`trace.vcd`、`verdi.vcd`、`verilator/trace.vcd`、`verdi-cursor-vnc.log`、`compare/compare.nce`、`compare/workbench.log`、`compare/workbench-fsdb.log`、`reproduce-final.log`、`fixed.log`。类型检查和构建通过。Node 集中回归 255 项通过、309 项按夹具配置跳过，浏览器回归 38 项通过、9 项按夹具配置跳过。两组均无失败。

### 长期对齐批次 315

- [x] **保持 A/B 游标和命名标记的精确 tick。** 现有安全整数沿用 JSON 数字，更大的 tick 以十进制字符串通过 WebView、宿主、读取器和工程状态。逐 tick 取值、游标差、标记、追踪请求和按游标截取均使用精确时间。
- [x] **验收原生波形与工程恢复。** Chromium 分别使用真实 VCS VCD、Verdi SDK 读取的 VCS FSDB 和 Verilator VCD，核对 `9007199254740992` 到 `9007199254740994` 上的 `0,1,0`。恢复序列化工程状态后，游标、标记及信号值一致。游标间截取保留相邻 tick 的两个值。
- [x] **恢复大 tick 文件的后台分析。** 后台 MCP 允许打开该 FSDB，精确保留相邻 tick 的视窗边界、游标、标记和截取结果。挂接同次 VCS 的 KDB 后，`q` 的时序图在 `9007199254740993` 返回 `1`。
- [x] **完成桌面精确视窗及比较跳转。** 批次 316–317 已验收高位视窗缩放、画布逐 tick 定位、比较双侧联动及桌面保存重开。

证据位于 `/tmp/ww-exact-cursors.YA4SCq`，包括 `headless-build-final.log`、`trace-final.jsonl`、`headless-view-final.jsonl`、`vcs.log`、`native-fsdb.log`、`verilator.log` 和 `real-designs.log`。类型检查、构建和 OpenTitan/Nova 时钟绑定通过。集中回归通过 Node 255 项、Chromium 39 项，分别有 309、9 项按夹具配置跳过，两组均无失败。

### 长期对齐批次 316

- [x] **在桌面缩放并选择大 tick。** 移除打开波形时的安全整数上限。视窗边界和跨组件消息保留原始 tick，画布用相对原点的坐标绘制。Chromium 使用真实 VCS FSDB、VCS VCD 和 Verilator VCD 验证了相邻 tick 的点击取值、A/B 缩放及视窗恢复。
- [x] **在 VS Code 桌面验证差异跳转和双侧同步。** 用真实 VCS 的两份 FSDB 点击 `9007199254740993 ps` 的差异。两侧游标到达同一原始 tick，精确同步到 `9007199254740992..9007199254740994`。基准截取返回 `0 → 1 → 0`，待测侧保持 `0`，与 Verdi nCompare 的 1 ps 差异一致。挂接 VCS KDB 后，基准 RTL 时序追踪在该 tick 返回 `q=1`。
- [x] **保存大 tick 工程并在新的 VS Code 会话重开。** 视窗边界、游标和信号行恢复。浏览器的视图恢复用例也通过。
- [x] **复核同一比较会话内关闭单侧后重开。** 批次 317 复现保存后仍被 VS Code 视为未保存的情况，并验证保存、恢复及重新联动。自定义模拟纵轴的精确时间窗也在批次 317 验收。

证据位于 `/tmp/ww-exact-window.6eExAD`，包括 `desktop-trace.json`、`desktop-reopened.json`、`desktop-linked.png`、`saved-reference.waveproj`、`build-verified.log`、`node-final.log` 和 `browser-final.log`。OpenTitan/Nova 时钟绑定复验通过。Node 通过 255 项，Chromium 通过 39 项，均无失败。分别有 309 和 9 项按夹具配置跳过。

### 长期对齐批次 317

- [x] **修复比较会话中保存和重开的状态衔接。** 未聚焦的一侧通过前台工具保存时，现由 VS Code 为目标编辑器完成保存。重开保存的工程后，比较面板重新关联该侧的查看器。实际 VS Code 中保持原比较面板，关闭并重开基准侧，恢复视窗 `9007199254740992..9007199254740994` 和游标 `9007199254740993`。两侧重新并排显示后，待测侧的游标更新同步到基准侧，基准侧的缩放同步到待测侧。
- [x] **保持自定义模拟纵轴时间窗的精确 tick。** 用真实 VCS VCD 取样。在当前视窗为 `0..2` 时，自定义纵轴使用 `9007199254740992..9007199254740993`，读取的极值为 `0.125..0.9`。工程序列化及恢复后，输入框仍显示这两个相邻 tick。安全整数时间窗回归通过。

证据位于 `/tmp/ww-comparison-reopen.TsNh0T`，包括 `desktop-verified.json`、`desktop-relinked.png`、`saved-reference.waveproj`、`analog/analog.vcd`、`analog-browser.log`、`build.log`、`node.log`、`browser.log` 和 `real-designs.log`。类型检查、构建和 OpenTitan/Nova 时钟绑定复验通过。Node 通过 255 项，Chromium 通过 40 项，均无失败。另有 309 和 9 项按夹具配置跳过。

### 长期对齐批次 318

- [x] **浏览已录制的事务调用栈并定位源码。** 对照本机 Verdi Transaction and Protocol Debug User Guide 第 205–206 页。原生 FSDB 读者按 Verdi SDK 顺序读取起始和结束帧。VS Code 的原生事务详情列出各帧，选择后定位到该文件和行。相对源码路径从录制文件目录解析。事务边界跳转及按视窗查询接受精确的大 tick。
- [x] **用真实 VCS T-2022.06-SP2 与 UVM 1.2 验收。** 显式 TL-UL 请求记录返回 5 个起始帧，UVM 自动记录的 `transfer` 返回 15 个起始帧。显式 sequence group 返回 2 个结束帧。VS Code 桌面从 TL-UL 请求和 sequence group 分别跳到夹具第 61 和 118 行。相同 UVM 夹具省略 `+fsdb+trans_begin_callstack` 和 `+fsdb+trans_end_callstack` 后，SDK 仍返回相同的帧数。
- [x] **保留 SDK 的录制边界和兼容性。** 每个边界最多读取 128 帧，超出时返回截断标记。可选 SDK API 缺失、对应边界无帧或事务未结束时，照常返回可用的事务数据，只列出实际读到的帧。帧覆盖取决于录制方式和 SDK。
- [x] **在 Verdi 图形界面交叉验证。** 同一份 FSDB 在 Verdi T-2022.06-SP2 的 Transaction and Protocol Analyzer 中显示 TL-UL 请求的 5 帧（61、123、123、122、93）和 sequence group 的 2 帧（118、93），与 Workbench 的帧顺序一致。两个界面从首帧跳到同一文件的第 61 和 118 行。组的结束边界是 SDK 的分类，这份录制的首帧指向组的 `$fsdbTrans_begin` 语句。

证据位于 `/tmp/ww-fsdb-transaction-stack.aLkYNl`，包括 `uvm/novas.fsdb`、`uvm-control.jsonl`、`desktop.json`、`request-frames.png`、`sequence-frames.png`、`verdi-wide.png`、`verdi-request-last-frame.png`、`verdi-group-source.png`、`build-final.log`、`node.log`、`browser.log` 和 `real-designs.log`。原生 SDK 构建、类型检查和 OpenTitan/Nova 时钟绑定复验通过。Node 通过 258 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 319

- [x] **按 FSDB 原生 ID 打开关联事务。** 原生读者定位单条记录，保留其流、时间、属性、关系及录制调用栈。支持通过 MCP 的 `wave_events` 提供十进制字符串 `transactionId`。实际 VS Code 桌面仅加载 TL-UL 请求流，从窗口内的请求选择父事务，打开窗口列表之外的 sequence group，再从录制帧跳到夹具第 118 行。缺少按 ID 查询 API 的 SDK 仍可以浏览已经加载的关联事务。
- [x] **测量真实大库窗口扫描。** VCS T-2022.06-SP2 在两个流录制共 800,002 条事务。窗口 `[399997,400000)` 中，单流扫描访问 400,001 条，用时 1.72 秒，峰值 RSS 约 275 MiB。全流窗口访问 800,000 条，用时 2.04 秒，峰值约 280 MiB。窗口保留早期开始的长事务和未结束事务。按 ID 读取其中一条晚期记录访问 1 条，用时 0.65 秒，峰值约 93 MiB。测量包括启动 MCP 和 SDK 后端。
- [x] **验证 SDK 可用于分块定位。** SDK 原型把 400,002 条单流记录分成 782 块，在新进程按原生 ID 重开命中的块，访问 640 条即返回原窗口的相同 5 条记录，包括长事务和未结束事务。原型建索引 1.39 秒，重开查询 0.26 秒。Workbench 的时间窗入口在批次 320 完成验收。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk`，包括 `dense.sv`、`novas.fsdb`、`bench.jsonl`、`bench.time`、`late-by-id.jsonl`、`direct.time`、`index-reopen.cc`、`index-reopen.time`、`index-reopen.log`、`desktop.json`、`resolved-parent.png`、`resolved-source.png` 和 `browser.log`。原生 SDK 构建、类型检查通过。Node 通过 259 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 320

- [x] **缩短已索引范围的重复 FSDB 窗口查询。** 首次扫描为已收尾录制保存分块覆盖范围及原生事务 ID。后续窗口只遍历可能相交的块，仍从 SDK 读出实际记录、属性、关系和调用栈。索引受 FSDB 文件身份、SDK 和已扫描上界约束。超出覆盖范围、录制替换及索引不可用时，走普通扫描。每个缓存最多保存 8192 块。
- [x] **用 80 万条真实 VCS 录制测量。** 两流窗口从扫描 800,000 条降到 766 条，耗时从 2.06 秒降到 0.64 秒，峰值 RSS 从约 281 MiB 降到 96 MiB。两次都返回相同的 8 条记录。单流窗口从 400,001 条降到 640 条，耗时从 1.72 秒降到 0.58 秒。耗时和峰值包含启动 MCP 和 SDK 后端。
- [x] **验收同 tick、长事务及替换录制。** VCS 夹具在一个 tick 上生成两流共 6 条记录，其中同一流跨越分块边界。首次和重复查询返回相同的 6 条记录，同时保留横跨窗的长事务和未结束事务。验收结果上限、超出缓存前缀的扩大窗口以及原路径替换 FSDB 后的重新扫描。实际 VS Code 前后两次从同一窗口打开 `boundary`，读得相同的原生记录和属性 `serial=8701`。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk`，包括 `index-all.time`、`index-all-cold.jsonl`、`index-all-warm.jsonl`、`index-verified.log`、`index-desktop/desktop-index.json`、`index-node.log` 和 `indexed-browser.log`。类型检查及构建通过，OpenTitan/Nova 时钟绑定复验见 `/tmp/ww-fsdb-transaction-stack.aLkYNl/indexed-real-designs.log`。Node 通过 260 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 321

- [x] **打开真实录制的 UVM 历史。** 对照本机 Verdi UVM Debug User Guide 第 55–65 页。在 VS Code 使用 `Browse Recorded UVM History`，按录制流浏览 phase、objection、factory 和组件记录。保留 FSDB 的时间、ID、属性和调用栈。选择录制帧可跳到源码。MCP `wave_events` 在识别到的记录上返回 `uvmHistory`。
- [x] **验收 VCS 录制和 VS Code 源码跳转。** VCS T-2022.06-SP2 配合 UVM 1.2，用 `+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE +UVM_PHASE_TRACE +UVM_OBJECTION_TRACE` 录出 `common.run` 的排队、开始和完成，ID 均为 202。实际 VS Code 查看了 0 ns 的开始和 1 ns 的 objection drop，factory override 从录制帧跳到测试台第 58 行。自动创建的 `request` 以 `payload → override_payload` 的类型映射出现，其录制帧指向第 44 行。
- [x] **对照真实 Verdi 在线界面。** 对同一 VCS 夹具，Phase View 在 1 ns 的最终状态显示 `run` 完成，并把 0 ns 的 raise 和 1 ns 的 drop 显示在选中 phase 下。Factory View 显示 `payload → override_payload` 及对应创建行。实时界面创建时的初次停止和完成后刷新已分别观察。
- [ ] **对齐尚余的 UVM 浏览和控制。** 还需核查 objection 的 phase 实例归属、在线活动状态、自定义 phase 的断点、从在线仿真器加载 factory 注册类型，以及对象创建和销毁的覆盖。UVM common phase 入口断点见批次 322，同一 phase 实例的记录及其同名 objection 流见批次 323。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history`，包括 `sim.log`、`novas.fsdb`、`all.jsonl`、`desktop.json`、`factory-source.png`、`live/verdi-phase-final.png`、`live/verdi-factory-payload.png`、`test.log` 和 `browser.log`。类型检查和构建通过。Node 通过 261 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 322

- [x] **从录制历史设置 VCS 的 UVM phase 入口断点。** 在活动的 `vcs-ucli` 会话中，从已录制的 UVM common phase 记录设置一次性断点。断点绑定 UVM phase 分派方法的入口，停止事件保留 VCS 线程和断点 ID。原生 UCLI 支持完整的 class-qualified routine 名称。
- [x] **验收真实在线仿真。** VCS T-2022.06-SP2 的九个 UVM 1.2 common phase 分派方法都按预期命中。DAP 用可逆构建实测依次命中 `build` 和 `run`。VS Code 桌面使用标准 `launch.json` 停在入口，从 FSDB 中选择 `common.run`，继续后在 0 ns 的 `uvm_run_phase::exec_task` 暂停，栈指向 `uvm_common_phases.svh` 第 269 行。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/phase-ucli`，包括 `all-common-final.log`、`dap-final.log`、`reverse/vcs.log`、`extension/.vscode/launch.json`、`extension/desktop.json`、`extension/phase-breakpoint.png`、`node.log` 和 `browser.log`。类型检查、构建通过。Node 通过 262 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 323

- [x] **在同一 phase 实例的录制状态之间跳转。** 依据 FSDB phase 记录的 domain、schedule、名称和实例 ID 列出同一实例的其他状态。在 VS Code 从 `common.run` 的开始记录切换到同一实例的完成记录。
- [x] **从 phase 打开同名 objection 流。** 在同一份 FSDB 的 phase 详情中打开已录制的 objection 流，进入任意记录的时间、属性和源码帧。实际 VS Code 从 `common.run` 找到 1 ns 的 `uvm_test_top` drop，归零后的 total 为 0，调用栈包含测试台第 69 行。
- [x] **核对多个 domain 的同名 phase。** VCS T-2022.06-SP2 的 `alpha.main` 和 `beta.main` 分别使用实例 ID 473 和 573，0 ns 开始，在 3 ns 和 5 ns 完成。两者的 objection 同录在 `OBJ_TRC_[main_objection]`，记录包含 source、count、total、action 和 description。该样本的 objection 没有 phase 实例字段和指向 phase 的原生关系。Workbench 支持打开带 `_objection` 后缀的流，展示完整同名流。桌面从 `alpha.main` 的完成记录打开此流并选中 3 ns 的 `alpha_worker` drop。在线获取明确的 domain 与实例关联仍在待核查范围。

桌面证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/linked`，包括 `desktop.json`、`completed-phase.png` 和 `phase-objections.png`。多域夹具及对照位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/multidomain`，包括 `domains.sv`、`novas.fsdb`、`records.jsonl`、`desktop.json`、`node.log` 和 `browser.log`。类型检查和构建通过。Node 通过 262 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 324

- [x] **查看停点处的 UVM common phase 状态。** VCS DAP 通过 UCLI 读取 UVM 包中的 common phase 句柄，返回模拟时刻、phase 状态和实例 ID。VS Code 用 `Show Live UVM Common Phases` 打开同一份数据。真实 VCS T-2022.06-SP2 UVM 1.2 在 0 ns 的入口暂停时，`run` 为 Dormant。停在 `run` 分派入口后，`build` 为 Done，`run` 为 Executing，后续 `extract` 为 Dormant，`run` 的实例 ID 始终是 202。
- [ ] **补齐在线枚举范围。** 本机 UVM 1.2 通过包级句柄返回八个 common phase 的状态。批次 325 支持读取停点处可见的 phase 参数。全域枚举和没有包级句柄的 `final` 仍需验收。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/live-factory`，包括 `phase-state.log`、`phase-dap.log`、`phase-regression.log`、`node.log` 和 `browser.log`。实际 VS Code 桌面证据位于 `/tmp/ww-fsdb-scale.jCzoQk/phase-ucli/extension`，包括 `state-desktop.json` 和 `live-phase-states.png`。类型检查和构建通过。Node 通过 262 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 325

- [x] **读取当前 UVM 回调的 phase 实例。** VCS 暂停后检查当前可见的 `phase` 参数类型，从真实 `uvm_phase` 对象读取状态和实例 ID，并沿父节点识别 schedule 和 domain。实际 VS Code 和独立 DAP 均在 0 ns 先后停于两个同名回调，区分 `beta.uvm_sched.main`（566）和 `alpha.uvm_sched.main`（466）。实例 ID 来自该次在线运行。
- [ ] **补齐自定义域枚举和 objection 归属。** 当停点没有可读取的 `uvm_phase` 参数时，在线查询仍使用已验证的 common phase 入口。需要另外验收全域枚举，以及将 objection 与特定在线 phase 实例绑定。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/live-factory`，包括 `callback.log`、`callback-dap.log`、`callback-regression.log`、`callback-node.log` 和 `callback-browser.log`。实际 VS Code 桌面证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/multidomain/callback-desktop`，包括 `desktop.json` 和 `live-callback.png`。类型检查和构建通过。Node 通过 263 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 326

- [x] **为命名 domain 中的标准 UVM 运行期 phase 设置断点。** 在录制历史选择 `uvm_sched` 下的标准运行期 phase 后，Workbench 将一次性断点绑定到该 phase 的 UVM 分派入口，并由 VCS 原生按 schedule 和 domain 判定。实际两个 domain 都在 0 ns 进入同名 `main`。DAP 确认两个停止事件命中各自的断点 ID。VS Code 从录制的 `alpha.main` 单独设置断点，继续后直接停在在线的 `alpha.uvm_sched.main`，源位置为 UVM 运行期分派函数第 374 行。
- [x] **读取当前在线 phase 的 objection 对象身份。** VCS 从同一次仿真的不同回调读取 `beta.main` 的 phase 566、objection 567，以及 `alpha.main` 的 phase 466、objection 467。两个 objection 都叫 `main_objection`。在线视图显示实际对象 ID。历史 FSDB 的同名流仍只有批次 323 记录的属性。
- [ ] **核实其他调度结构的断点。** 当前分派映射覆盖 UVM 1.2 common phase 及 `uvm_sched` 下的标准运行期 phase。自定义调度结构和非标准 phase 的分派地址仍需独立验证。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/live-factory`，包括 `conditional-domain.log`、`objection-live.log`、`domain-breakpoint-regression.log`、`domain-breakpoint-node.log` 和 `domain-breakpoint-browser.log`。实际 VS Code 桌面证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/multidomain/callback-desktop`，包括 `domain-breakpoint-desktop.json`、`phase-breakpoint.png` 和 `desktop.json`。类型检查和构建通过。Node 通过 263 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 327

- [x] **浏览 factory override 与相同类型组合的实例创建。** 录制详情按 FSDB 的原始类型和 override 类型关联同流记录。真实 VCS 夹具用全局 `payload → general_payload` 和实例 `uvm_test_top.exact → exact_payload` 生成三条创建记录。VS Code 从全局设置看到 1 ns 和 3 ns 的两条同类型创建，按条件选择其中一条后跳到其源码第 30 行。2 ns 的实例 override 使用另一类型组合。
- [ ] **继续验证 factory 在线注册表。** VCS UCLI 在默认 factory 的创建方法帧内能查询已知字符串键和表的大小。在普通回调停点，factory 句柄只公开 `uvm_factory` 基类字段。直接展开关联数组只得到值，未获得完整的键列表。标准 UVM `factory.print(2)` 已在真实运行中生成注册类型和 override 报告，可用作独立来源。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/factory-history`，包括 `records.jsonl`、`sim.log`、`general-overrides.png`、`creation-source.png`、`desktop.json`、`node.log` 和 `browser.log`。UCLI 查询证据见 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/live-factory/registry-keys.log` 和 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/live-factory/casts.log`。类型检查和构建通过。Node 通过 263 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 328

- [x] **读取 UVM factory 的注册和 override 快照。** Workbench 从已有仿真日志中识别完整的 `UVM/FACTORY/PRINT` 报告，保留时刻、打印的类型名称、类型 override 及实例 override。原生报告中的注册总数单独保留。真实 VCS 夹具在 3 ns 报告 63 个注册类型，实际打印 54 个名称和两条 override。MCP 与 VS Code 从同一日志读出一致的数据。
- [ ] **实时获取 factory 快照。** 当前入口依赖仿真中执行标准 UVM factory 报告。批次 327 验证了本机 UCLI 的关联数组和基类引用限制，未插桩会话的在线枚举仍待实施。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/factory-history`，包括 `sim.log`、`snapshot-desktop.json`、`snapshot-details.png`、`snapshot-node.log` 和 `snapshot-browser.log`。类型检查和构建通过。Node 通过 264 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 329

- [x] **回退到指定对象的创建。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 152–153 页。在可逆 VCS 会话中指定当前非空类变量的路径及构造函数全名。Workbench 用 VCS 原生对象 ID 绑定临时构造函数断点。回退前保留原位置，目标未命中时恢复原位置。
- [x] **验收同一类的不同对象。** 真实 VCS T-2022.06-SP2 DAP 用例从 10 ns 分别回到同类对象 `first` 的 2 ns 和 `second` 的 5 ns。错误的构造函数请求后仍在 10 ns。实际 VS Code 通过 `launch.json` 启动，使用 `Reverse VCS Simulation to Object Creation` 从 10 ns 回到 `first` 的创建点，停在夹具第 7 行。
- [ ] **补齐对象浏览和销毁历史。** 类变量路径和完整原生对象 ID 均可作为目标，见批次 330。自动构造函数解析和局部变量右键入口见批次 332–333。类、对象及成员浏览还需验收。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/object-creation`，包括 `enabled.log`、`first.log`、`keepfuture.log`、`test-final.log`、`desktop/desktop.json`、`desktop/constructor.png`、`node.log` 和 `browser.log`。类型检查和构建通过。集中 Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。最后调整后重新运行了对象创建回退用例并通过。

### 长期对齐批次 330

- [x] **句柄清空后凭 VCS 对象 ID 回退到创建。** 在 8 ns 将 `first` 的最后一个夹具句柄清空，从 10 ns 用完整的原生对象 ID `\\objects_tb::payload @1` 仍可回到 2 ns 的构造函数。VCS 拒绝仅提供数字或 `@1` 的形式。DAP 和实际 VS Code 都通过相同的入口验收，现有用例也复验了非空类变量路径和目标未匹配时的原位置。
- [ ] **核对对象销毁的独立证据。** 夹具确认变量赋空和历史对象的回退。仿真器实际回收对象的事件仍需独立证据。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/object-creation`，包括 `explicit-id.log`、`null-handle/released.log`、`desktop/id-desktop.json`、`id-test.log`、`id-node.log` 和 `id-browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 331

- [x] **按工程源码路径映射打开验证记录。** FSDB 事务调用帧与文本验证事件共用工程的源码解析逻辑。VS Code 桌面用真实 VCS FSDB 验证，把记录中的原工作树路径映射到另一个源码目录后，事务的起始帧和结束帧分别跳到第 61 和 118 行。同一映射也让 VCS/UVM 日志的 factory 事件定位到映射目录中的第 47 行。
- [x] **回填精确时间查看的历史验收状态。** 批次 314–315 的待办已关联至批次 316–317 的桌面验收证据。

证据位于 `/tmp/ww-fsdb-scale.jCzoQk/uvm-history/object-creation/mapped`，包括 `desktop.json`、`log-desktop.json`、`node.log` 和 `browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 332

- [x] **从对象身份自动定位构造函数。** 在可逆 VCS 会话中，运行 `Reverse VCS Simulation to Object Creation` 并将构造函数留空。对非空类变量，VCS 的对象绑定返回实际类型和对象 ID。真实 VCS 停在 10 ns 时选择声明为基类的 `objects_tb.polymorphic`，回到 6 ns 的派生类构造函数。包内派生类通过变量路径和完整原生 ID 均回到 4 ns 的构造函数。也可输入完整构造函数名。
- [ ] **扩展自动解析的类型。** 模块和包内的普通类及单整数参数的特化见批次 332–334。其他参数类型和复杂的转义名称仍需真实夹具。

证据位于 `/tmp/ww-object-constructor.dxwknT`，包括 `derived.log`、`derived-dap.log`、`node-object.log`、`desktop/desktop.json` 和 `desktop/constructor.png`。实际 VS Code 桌面使用标准 `launch.json`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 333

- [x] **从调试变量右键回到对象创建。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 152–153 页。在 VS Code 的 Variables → Locals 中，具有可解析路径的非空类对象提供 `Go to Object Creation`。真实 VCS 会话在 10 ns 右键选择基类句柄 `polymorphic`，直接回到 6 ns 的派生类构造函数。对已经清空的 `first` 和整数 `stamp` 核验了菜单不出现。
- [x] **修复 VCS 时间断点后局部变量读取。** 本机 VCS T-2022.06-SP2 在活动栈帧拒绝 `show -frame 0`。查询每个线程最内层帧时，Workbench 使用该线程的活动作用域读取变量。DAP 与 VS Code 桌面均在 10 ns 拿到正确的变量和值。
- [ ] **扩展对象选择的覆盖。** 批次 334 覆盖真实自动任务中的局部句柄，批次 335 覆盖 Watch。类和对象浏览、对象回收历史仍需验收。

证据位于 `/tmp/ww-object-constructor.dxwknT`，包括 `node-menu.log`、`frames.log`、`menu/desktop.json`、`menu/context-menu.png`、`menu/constructor.png`、`menu-node-all.log` 和 `menu-browser.log`。VS Code 1.147.0 从标准 `launch.json` 启动真实 VCS。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 334

- [x] **回到指定类特化的构造函数。** 本机 VCS T-2022.06-SP2 对 `token#(7)` 和 `token#(11)` 各发放一个 `@1`。Workbench 用完整的特化对象 ID 绑定，并检查 VCS 返回的带作用域构造函数。DAP 分别回到 11 ns 与 12 ns。独立 UCLI 夹具验证包内特化的原生断点和栈名称。
- [x] **从自动任务的局部句柄回到对象创建。** 标准 `launch.json` 启动后，VS Code 先用源码断点在 15 ns 选中 `inspect` 的活动调用，再从 `local_token` 右键回到 12 ns，定位夹具第 44 行。独立时间暂停可能落在其他活动作用域，此时 VCS 判定动态句柄为空。空句柄和普通变量的菜单覆盖依旧适用。
- [ ] **继续核查类对象的历史记录。** UCLI 对空句柄执行 `dump -dynamic` 返回 `UCLI-DUMP-OBJECT-NULL`。在 4 ns 选中已创建对象时，`dump -opened` 可列出已打开的 FSDB。`dump -dynamic` 返回 `UCLI-DUMP-FILE-NOT-OPENED`，有无 `-fid` 的结果相同。用静态信号 `stamp` 预先录制的对照 FSDB 可通过 `fsdb2vcd` 读出 `stamp`。在该试验中调用 `fsdbDumpClassObject` 后，转换结果仍只有 `stamp`。尚未得到对象回收的独立事件。

证据位于 `/tmp/ww-object-constructor.dxwknT`，包括 `parameterized/binding.log`、`parameterized/reverse.log`、`node-generic.log`、`menu/generic/desktop.json`、`menu/generic/context-menu.png`、`fixture-generic/dynamic-active.log`、`fixture-generic/dynamic-context.log`、`fixture-generic/class-context.vcd`、`generic-node-all.log` 和 `generic-browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 335

- [x] **从 Watch 回到对象创建。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 152–153 页。VS Code 根据 VCS 停点处的表达式类型，在可回退的类对象上显示 `Go to Object Creation`。DAP 保存该次 Watch 求值的原生线程与句柄路径，模拟位置变更后清空。真实 VS Code 从标准 `launch.json` 启动 VCS 后，在 15 ns 监视自动任务里的 `local_token`，右键回到 12 ns 的 `token#(11)::new` 第 44 行。整数与空句柄无此菜单。DAP 拒绝再次使用上一停点的 Watch 对象。
- [ ] **核查对象成员与声明。** VCS UCLI 的 `show -where` 可返回类变量与构造函数的声明位置。基类句柄 `polymorphic` 的成员枚举只返回 `data`，派生类句柄 `extended` 的枚举同时返回 `data` 与 `detail`。已知成员名时，`polymorphic.detail` 可单独读取。已验证的 Watch 入口覆盖最内层帧中可用的句柄。成员展开及回退见批次 336。

证据位于 `/tmp/ww-object-constructor.dxwknT/watch`，包括 `desktop/desktop.json`、`desktop/context-menu.png`、`native.log`、`members.log`、`node.log`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 336

- [x] **展开调试对象成员并回到成员对象的创建。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 68、152–153 页。VS Code 的 Variables 和 Watch 通过 VCS 按需展开成员。真实桌面从标准 `launch.json` 启动，在 10 ns 展开 Watch 中的 `objects_tb.holder`，再展开 `child`，读取 `child.data = 23`。从 `child` 右键回到 5 ns 的 `payload::new` 第 7 行。
- [x] **检查嵌套空句柄和调试位置变更。** 本机 VCS 将空的 `holder.empty` 显示为 `(data => )`，并在尝试读取其成员值时拒绝访问。Workbench 用这次解引用结果决定是否提供展开和回退。桌面分别验证成员行和直接 Watch 表达式的空句柄。DAP 验证含空格的字符串成员保持完整，移动后拒绝使用上个停点的成员引用。
- [ ] **继续对齐类和对象浏览。** 成员声明跳转、派生类字段枚举和类继承分组见批次 337–339。全局类实例枚举和回收历史仍需验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/watch`，包括 `member-desktop/desktop.json`、`member-desktop/context-menu.png`、`nested.log`、`nested-null.log` 和 `local-members.log`。本机 VCS 要求用完整层次名展开自动任务局部对象，短名可用于求值和查询完整路径。最终版本复验了 Watch 顶层对象和嵌套成员。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。最终回归见 `qualified-node.log` 和 `qualified-browser.log`。

### 长期对齐批次 337

- [x] **跳转到类句柄和成员声明。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 67–68 页。Variables 和 Watch 的 `Go to Declaration` 根据 VCS `show -where` 定位，支持展开后的标量成员、空成员句柄和顶层类句柄。真实 VS Code 通过标准 `launch.json` 在 10 ns 暂停，跳到映射工作树中 `data` 的第 5 行、空成员句柄 `empty` 的第 65 行和 `holder` 的第 73 行。三个跳转均在 10 ns 完成。DAP 另外验证了派生类字段第 19 行和自动任务局部句柄第 57 行。
- [x] **核对动态成员的检索方式。** 本机 VCS 可在派生类构造函数作用域查询 `this` 的成员元数据。通过基类句柄已知路径查询动态成员时，`show -value -type` 与 `show -where` 可用，组合加上 `-fullname` 返回未知对象。对象树接入见批次 338。

证据位于 `/tmp/ww-object-constructor.dxwknT/declaration`，包括 `native.log`、`dynamic-detail.log`、`desktop/desktop.json`、`node.log`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 338

- [x] **从基类句柄展开实际派生类字段。** Workbench 通过 VCS 的原生对象绑定得到动态类，读取对应构造函数的 `this` 成员元数据，对照当前句柄补充 VCS 能读取的字段。已有成员保留，临时断点在解析后删除。真实夹具在 8 ns 清除派生类的直接句柄，10 ns 从唯一剩余的基类句柄 `polymorphic` 展开，得到继承的 `data = 33` 及派生类的 `detail = 33`。桌面右键 `detail` 跳到映射后的第 19 行，仿真保持在 10 ns。
- [ ] **继续核查类和对象列表。** 动态成员依赖 VCS 可提供的原生对象 ID 及类元数据，缺失时显示声明类型可见的成员。`super` 分组见批次 339。按设计层级浏览对象和已浏览引用见批次 342。全局类实例列表仍待对齐。`search` 的本机帮助未列出类类型筛选。

证据位于 `/tmp/ww-object-constructor.dxwknT/declaration`，包括 `dynamic-rows.log`、`inventory.log`、`dynamic-desktop/desktop.json`、`dynamic-desktop/menu-19.png`、`dynamic-node.log`、`dynamic-node-all.log` 和 `dynamic-browser.log`。类型检查和构建通过。Node 通过 265 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 339

- [x] **分组显示继承成员并切换视图。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 72–74 页。VS Code 的 Variables 和 Watch 默认平铺。标准 `launch.json` 可用 `vcsGroupInheritedMembers` 启用 `super` 分组，也可在暂停时使用 **Toggle Inherited Member Grouping** 切换。真实 VCS T-2022.06-SP2 在 4 ns 从基类句柄展开三层，分别显示 `shadow = 31`、`21` 和 `11`。桌面复验分组、平铺、再分组，三次均停在 4 ns。
- [x] **定位基类定义。** 合成的 `super` 节点显示基类类型和空值，排在当前层的成员之前，提供 `Go to Declaration`。本机 VCS 返回基类构造函数位置后，VS Code 从对应源码找到类定义，实际跳到夹具第 10 行的 `class middle`。菜单检查确认 `super` 节点没有对象创建回退动作。
- [ ] **扩大分组的类范围。** 同包三层继承及同名成员遮蔽见本批。显式包限定继承和外部定义的构造函数见批次 340。由导入或宏解析的基类名、复杂类名、全局对象枚举与回收历史仍需验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/inheritance`，包括 `path.log`、`source.log`、`desktop/desktop.json`、`desktop/expanded.png`、`desktop/flat.png`、`desktop/regrouped.png`、`toggle-node-all.log` 和 `toggle-browser.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 340

- [x] **展开显式包限定的基类。** VCS 只在 `super` 元数据中给出短类名。Workbench 从 VCS 报告的类声明读取显式的 `extends package::class`，再核对原生类型和成员声明位置。真实 VCS 夹具在两个包各定义同名、同字段布局的 `root`，从 `cross_tb.watched` 展开两级 `super` 后读到 `original::root` 的 `root_value = 11`。
- [x] **构造函数在独立文件时跳到正确的类定义。** VS Code 用标准 `launch.json` 在 4 ns 暂停，右键第二层 `super`，直接跳到 `cross.sv` 第 3 行。VCS 的构造函数位置指向 `constructor.svh`。声明跳转保留 4 ns 停点。
- [x] **处理 UCLI 命令续行提示。** 深层分组查询可复现完成标记前的 `> ` 提示，旧逻辑会等待超时。适配器现在能识别带该前缀的当前请求标记，分组查询通过真实 VCS 复验。
- [ ] **继续核查基类名解析。** 显式指定包名的继承见本批，import、别名和宏展开见批次 341。缺少可用成员声明位置时仍需其他原生依据。

证据位于 `/tmp/ww-object-constructor.dxwknT/cross-inheritance`，包括 `class.log`、`inspect.log`、`desktop/desktop.json`、`desktop/menu.png`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 341

- [x] **解析通过 import、别名和宏展开的基类。** VCS 对只经通配导入的同名类型查询可返回另一个包的类，实际 `super` 的成员声明位置仍指向编译选中的基类。Workbench 用该声明文件的包作用域确定候选，并复核原生类型和字段声明位置。真实 VCS 验证了显式导入、通配导入竞争时的显式选择、`typedef` 和宏四种情况。每个派生类保留自己的字段值，`super` 均读到正确的基类值 11，声明跳转由原生类位置确认。
- [x] **保证长对象查询往返完整。** 可复现交互 UCLI 执行长 Tcl 查询时漏掉动态成员。适配器分段传递并还原查询，复验了四种继承写法的派生字段和基类字段。标准 VS Code `launch.json` 在有同名包的夹具中展开 `super` 并跳到 `imported.sv` 第 3 行，仿真保持在 4 ns。
- [ ] **继续核查无成员见证的基类。** 当前候选需要原生类型及成员位置支持。没有可用成员声明位置的基类、与包声明分处不同包含文件的基类仍需验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/imported-inheritance`，包括 `probe.log`、`inspect-final.log`、`desktop/desktop.json`、`node-verified.log`、`node-complete.log` 和 `browser-final.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 342

- [x] **在 VS Code 按层级浏览 VCS 对象。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 67–71 页。暂停时运行 **Browse VCS Objects**，从设计根进入模块或打开指定的包，再展开对象的成员句柄。列表保留声明类型、空句柄与 VCS 返回的动态对象 ID。额外的真实仿真验证了普通子模块、generate 中的模块实例和手动打开的包作用域。
- [x] **从对象列表查看引用、跳到声明或回到创建点。** 同一暂停状态下，已浏览的 `holder.child` 和 `second` 都绑定到 `\\objects_tb::payload @2`。VS Code 中从成员引用跳到映射工作树中 `second` 的声明。再从 `polymorphic` 回退时，VCS 在 6 ns 停于 `extended_payload::new`。真实 DAP 验证了空句柄、声明与动态类型不同的句柄，以及模拟位置变化后拒绝使用旧对象引用。
- [ ] **补齐全局引用扫描和对象历史。** 对象引用扫描见批次 343。VCS 可以返回 generate 内的变量及模块实例，独立查询生成块 `top_level.engines[1]` 返回未知对象。所有包自动枚举、创建线程及对象回收历史仍需验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/object-browser`，包括 `desktop/aliases.png`、`desktop/desktop.json`、`hierarchy.log`、`hierarchy-leaves.log`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 343

- [x] **在当前停点扫描对象的引用。** 在 **Browse VCS Objects** 选中有原生 ID 的句柄，再选择 **Find Object References**。扫描从设计根遍历 VCS 可枚举的模块和对象成员，并纳入从对象 ID 得到的类作用域和手动打开的包。引用按完整原生 ID 比较。对象成员按 ID 和句柄声明类型去重，以便处理循环引用，并保留基类与派生类视图的不同成员。
- [x] **跨作用域验证并跳到声明。** 实际 VS Code 从 `objects_tb.second` 发现尚未浏览的 `holder.child` 和 generate 中的 `independent_scope.another_reference`，选择后跳到映射工作树第 78 行，仿真停在 10 ns。额外的真实 VCS 夹具验证跨模块引用、包级句柄和双向成员引用。扫描结束后仍停在 4 ns。手动加入另一个包后找到第五条引用。
- [ ] **继续扩大引用覆盖。** 当前每次扫描最多检查 512 个作用域与对象视图，并报告达到上限或不可查询的情况。与已发现的对象类型无关的包仍需手动加入。活动自动任务的局部句柄见批次 344。所有包、非活动动态调用以及自动创建和回收历史仍待独立验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/object-references`，包括 `desktop/references.png`、`desktop/desktop.json`、`package-cycle/scan.log`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 344

- [x] **在对象引用扫描中查找活动调用的参数和局部句柄。** 以 VCS 的活动线程和作用域为准，记录每条动态引用的线程。真实 VCS 在 2 ns 先停于线程 3 的自动任务，`arg` 和 `local_alias` 都引用 `@1`。继续后仍在 2 ns 停于线程 4，相同变量路径引用 `@2`。每次扫描都验证另一对象的结果中没有这两条局部引用。真实 VS Code 显示线程 3 并打开 `local_alias` 的第 10 行声明，仿真保持在 2 ns。
- [x] **修正参数化类名的对象浏览和引用解析。** Tcl 列表解析会将原生 `CLASS \\token#(11)` 的前缀解释成转义。直接解析 VCS 类型字段后，DAP 在 15 ns 找到了 `long_token` 的局部引用，并跳到 `local_token` 的第 57 行声明。
- [ ] **继续核查其他动态调用。** 本机 VCS 的 `thread -attach` 可以切换栈视图，但在同一停点从线程 3 附加到线程 4 后，`show` 和 `get` 仍返回线程 3 的局部值。已验收的引用扫描覆盖真正活动的调用。非活动调用需要可区分实际帧的原生查询。

证据位于 `/tmp/ww-object-constructor.dxwknT/local-references`，包括 `both.log`、`scan-final.log`、`token-final.log`、`desktop/desktop.json`、`desktop/active-refs.png`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 266 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 345

- [x] **修复切换调用栈时串读自动任务局部变量。** DAP 根据 VCS 报告的活动线程、帧编号和作用域确定能读取局部变量的帧。Variables 和 Watch 在非活动动态帧中提示局部值不可用，源码悬停也拒绝该帧的局部值。经 VCS 确认为静态层级的完整路径仍可求值，模块调用帧也可查看其静态变量。
- [x] **在 2 ns 的两个连续断点上验证。** 从标准 `launch.json` 启动真实 VS Code 与 VCS T-2022.06-SP2。线程 3 活动时 `local_alias.data` 为 4，选中线程 4 的栈帧后 Variables 和 Watch 提示不可用。继续到同一时刻的线程 4 断点后，值为 9。DAP 回归另外覆盖完整层级路径的动态变量、静态对象成员、源码悬停和切回活动帧。
- [ ] **读取非活动自动调用的局部值。** 本机 VCS 的 `thread -attach` 可切换栈记录，`show` 和 `get` 在同名自动任务上仍返回活动调用的值。实测 `show -frame` 返回 `unknown command` 或非法参数组合，`show -frameID` 未给出可用帧 ID。`get -tool` 与 `get -cbug` 在本用例中也取到同一个活动值。独立读取其他调用及扫描其对象引用仍待对照验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope`，包括 `probe.log`、`inspect.log`、`desktop/desktop.json`、`desktop/inactive.png`、`desktop/second-active.png`、`node-all.log` 和 `browser.log`。类型检查和构建通过。Node 通过 267 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。新增夹具 `test/fixtures/trace/vcs_dynamic_frame_tb.sv` 用 `vcs -full64 -sverilog -debug_access+all+reverse -top vcs_dynamic_frame_tb` 编译，测试用 `WAVE_TEST_VCS_DYNAMIC_FRAME` 指向生成的 `simv` 所在目录。

### 长期对齐批次 346

- [x] **从调用栈单步进入选中的 VCS 线程。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 78–80 页。在 VS Code 的 Call Stack 中右键点击暂停线程，选择 **Step into VCS Thread**。标准 **Step Into** 和 **Step Over** 也把选中线程传给原生 VCS。调试器按 VCS 报告的实际活动线程和停点刷新栈帧与变量。过期线程 ID 会在仿真运行前被拒绝，同一 tick 换线程会更新断点历史游标。
- [x] **完成同一夹具的 VS Code、VCS 和 Verdi 控制台对照。** VS Code 通过标准 `launch.json` 启动 VCS。从 2 ns 的线程 3 断点进入线程 4，时间保持 2 ns，`local_alias.data` 从 4 变为 9。右键命令和标准 **Step Over** 在独立桌面会话中均通过。DAP 还确认进入后的对象引用扫描归于线程 4。真实 Verdi T-2022.06-SP2 的控制台执行 `step -thread 4` 后也报告线程 4、2 ns 和值 9。在该夹具上操作 Verdi 的 **Step into Thread** 菜单后，控制台查询仍报告原活动线程 3，菜单效果仍待单独验收。
- [ ] **继续核查无需推进仿真的非活动帧读值和线程控制。** `stack -up/down` 可更改浏览层级，同名自动任务取值仍可能串到活动调用。实测的 `-frameID` 参数组合返回 `UCLI-ERR-FRAME-ID`。当前选线程单步按 VCS 原生调度执行，仍需验收直接读取非活动调用、线程进入和退出断点、反向按线程单步，以及跨到其他 tick 的调度行为。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope`。`thread-desktop/desktop.json`、`thread-desktop/step-thread-menu.png` 和 `next-desktop/desktop.json` 记录两种 VS Code 操作。`verdi-thread/gui-clean/selected-result.png`、`verdi-thread/gui-clean/console-step-result.png` 和 `verdi-thread/gui-clean/verdiLog/sim.log` 记录 Verdi 菜单与控制台的实测差异。类型检查和构建通过。Node 通过 267 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 347

- [x] **设置和删除 VCS 线程进入与退出断点。** 暂停后在 VS Code 的 Call Stack 右键点击线程，选择 **VCS Thread Breakpoints**。两个事件可以分别设置和删除。命令面板可删除线程退出后仍登记的断点。重复设置同一事件会返回已有断点，登记新断点时会核对线程仍存在。
- [x] **同 tick 区分线程进入与退出，并从退出反向回到进入。** 真实 VS Code 从 `launch.json` 启动 VCS。线程 4 的进入和退出断点都停在 2 ns，两个事件的原生断点 ID 分别为 2 和 3。Reverse Continue 回到 ID 2，并重新读到 `local_alias.data = 9`。同一夹具在 Verdi T-2022.06-SP2 用 **Set Thread Breakpoints → Both** 登记一个原生 ID，也分别报告了进入和退出两次停点。
- [x] **按选中线程反向单步。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 163 页。实际 DAP 与原生 UCLI 都验证了从线程 4 的 2 ns 停点回到选中的父线程，停在 1 ns 的构造函数第 9 行。若 VCS 在其他线程停下，插件按真实停点报告，并在无断点命中时显示普通暂停。在恢复线程进入检查点后的对照中，VCS 曾回到 1 ns 却仍报告线程 4。
- [ ] **补齐 Verdi 线程断点扩展选项。** Verdi 在同一界面提供 Both、条件、单次命中和跳过次数。本批分别登记进入和退出，支持会话内检查点复访。扩展选项、跨会话重绑与不推进仿真的非活动帧读值仍待验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/thread-breakpoints`。`desktop/desktop.json`、`desktop/entry-revisited.png`、`verdi-gui/thread-breakpoint-created.png` 和 `verdi-gui/verdiLog/sim.log` 记录真实桌面对照。`back-peer.log` 和 `node-final-focus.log` 记录反向单步验证。类型检查和构建通过。Node 通过 268 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 348

- [x] **线程断点支持 Both、条件、单次命中和跳过次数。** VS Code 的 **VCS Thread Breakpoints** 可直接设置进入、退出或同时监听两个事件，也可通过 **Configure a thread breakpoint** 设置 VCS 条件、Once 或 Repeat 和跳过次数。Both 绑定一个 VCS 断点 ID，命中时按原生事件区分进入与退出。反向回到会话内检查点时保留事件类型，并恢复单次断点的启用状态及剩余跳过次数。
- [x] **完成 VS Code 与 Verdi T-2022.06-SP2 实际对照。** 在线程 4 设置 Both、条件 `vcs_dynamic_frame_tb.observation >= 4`、Once、跳过 1 次。两个界面均跳过 2 ns 的进入事件并在同一时刻的退出事件停下。VS Code 恢复命中前的检查点后再次命中同一个 ID。DAP 还覆盖 Both 重复命中并从退出反向回到进入、零跳过的一次性断点、恒假条件和删除。独立 UCLI 对照用 `observation == 4` 只命中进入、`== 9` 只命中退出、`== 99` 跳过两个事件。
- [ ] **继续核查跨会话恢复和动态调用。** 线程断点配置及其原生活动 ID 当前只在当前调试会话内有效。跨会话重绑、不推进仿真的非活动帧取值，以及多个重叠线程断点在相同事件上的原生合并和报告行为仍待验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/thread-options`。`desktop/desktop.json`、`desktop/skip-count.png`、`desktop/exit-stop.png`、`verdi-gui/advanced-created.png` 和 `verdi-gui/verdiLog/sim.log` 记录桌面对照。`probe.log` 及 `value-4.log`、`value-9.log`、`value-99.log` 记录独立原生验证。类型检查和构建通过。Node 通过 269 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 349

- [x] **从 VCS 检查点归档恢复线程断点。** 归档保存事件、条件、单次命中、跳过次数、计数和进入／退出命中记录。重新打开同一个原生仿真归档时重新绑定断点，并把历史命中映射到新 ID。真实 VS Code 恢复线程 4 在 2 ns 的退出停点时，断点 ID 从 3 变为 6。单次断点在恢复后的退出停点保持已消费。回到更早的检查点后，它再次跳过进入事件并在退出时命中。DAP 还验证了 Both 断点从归档的退出停点反向回到同一 tick 的进入停点。
- [x] **核对重叠线程断点的实际报告顺序。** VCS T-2022.06-SP2 对同一个线程同时登记 Both、进入和退出时，在本夹具的 2 ns 依次停在单独进入、Both 进入、单独退出、Both 退出。DAP 逐次验证了原生 ID 和事件类型，并能从第四次停点反向回到第三和第二次停点。
- [ ] **继续核查动态调用。** 线程 ID 的重绑使用同一个 VCS 检查点归档。重新仿真时按任务和调用实例重新识别线程，以及不推进仿真的非活动帧取值仍待验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/thread-archive`，包括 `desktop/desktop.json`、`desktop/reopened-exit.png`、`restore.log`、`overlap/top.log` 和 `overlap-dap.log`。同 tick 源码断点的归档与撤销重做专项也通过，见 `source-archive.log`。类型检查和构建通过。集中回归 Node 通过 269 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 350

- [x] **用调用位置跨仿真启动定位同名任务。** 在标准 `launch.json` 的 `vcsInvocationBreakpoints` 写入 `routine`、`file` 和 `line`。插件用 VCS 的活动调用栈核对例程和直接调用方。真实 VS Code 两次启动同一仿真，第二次增加两个前置线程。目标线程从 4 变为 6，停点分别为 1 ns 和 2 ns，两次都命中第 37 行发起的调用，参数均为 9。专项回归还验证了工作区相对路径、限时运行和独立源码断点。
- [x] **反向回到已记录的指定调用。** 对照本机 Verdi SVTB Interactive Simulation Debug User Guide 第 151–152 页。两轮 VS Code 会话从 4 ns 执行 Reverse Continue，分别回到线程 4 的 1 ns 和线程 6 的 2 ns，并报告原命中的调用断点 ID。
- [ ] **扩大调用定位的覆盖。** 当前用直接调用方的文件和行号区分调用位置。循环、递归以及同一行上的多次调用还需要额外区分。本机 VCS 对纯模块任务夹具拒绝 `stop -in` 并返回 `UCLI-STOP-VLOG-UNSUPP-STOP-IN`。这类任务的入口定位、Verdi 调用菜单专项对照和非活动帧读值仍待验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/invocation`，包括 `desktop/desktop.json`、`desktop/invocation-1ns.png`、`desktop/invocation-2ns.png`、`native-object-original.log`、`native-object-extra.log` 和 `focus-final.log`。新增夹具 `test/fixtures/trace/vcs_invocation_tb.sv` 用 `vcs -full64 -sverilog -debug_access+all+reverse -top vcs_invocation_tb` 编译，`WAVE_TEST_VCS_INVOCATION` 指向 `simv` 所在目录。类型检查和构建通过。集中回归 Node 通过 270 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 351

- [x] **用可执行源码入口定位模块任务调用。** 当 VCS 拒绝对模块任务使用 `stop -in` 时，可在 `launch.json` 的 `vcsInvocationBreakpoints` 中加 `entry`，填写例程体内可设断点的文件和行号。插件把入口断点与直接调用方核对。本机 VCS 在纯模块夹具中将 `senv activeFrame` 留空，普通 `stack` 也为空。活动线程及调用方通过 `thread -all` 的 `CURRENT` 记录取得，编辑器停点行使用活动源码位置。
- [x] **验证同 tick 选择和反向回退。** 真实 VS Code 跳过第 16 行参数为 4 的调用，只在第 17 行发起的线程 4 调用停住。停点为 1 ns 的例程第 9 行，Watch 读取参数 9。DAP 同时验证了赋值执行前 `local_value = 0`。执行 Reverse Continue 后返回同一线程、源码位置和断点 ID。
- [ ] **继续核查其他例程和动态栈。** 本批验收的是含局部初始化的纯模块自动任务，入口由用户配置。自动发现可执行入口、普通模块函数、重复调用的进一步区分和 Verdi 菜单专项对照仍待验收。独立 UCLI 在本模块夹具中可切换到另一个自动任务调用并读取参数，类对象测试台中的非活动调用仍有不同的原生行为，需要按仿真器所报告的域与帧进一步验证。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/invocation/module-entry`，包括 `entry.log`、`all.log`、`attach.log`、`desktop/desktop.json` 和 `desktop/invocation-1ns.png`。新增夹具 `test/fixtures/trace/vcs_module_invocation_tb.sv` 用 `vcs -full64 -sverilog -debug_access+all+reverse -top vcs_module_invocation_tb` 编译，`WAVE_TEST_VCS_MODULE_INVOCATION` 指向 `simv` 所在目录。类型检查和构建通过。Node 通过 271 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 352

- [x] **暂停时读取非活动模块任务调用。** 在实测的 VCS T-2022.06-SP2 纯模块源码入口停点，VS Code 的 Variables、Watch 和悬停可读取同一个自动任务的另一条线程的顶层栈帧。插件在读取前核对 VCS 报告的线程、帧号和作用域，读取结束或失败后恢复活动线程。
- [x] **验证同 tick 的独立参数、局部量和原停点。** 在真实 VS Code 中选中线程 3，Watch 读取参数 4，Variables 读取 `local_value = 4`。切回线程 4 后 Watch 读取参数 9，DAP 验证该线程的 `local_value = 0`。仿真保持 1 ns。访问无效表达式后，DAP 仍从原活动线程读到 9。Reverse Continue 回到相同断点、线程和时间后可重复检查。
- [ ] **继续核查其他动态帧。** 当前非活动帧读取覆盖经过验证的纯 Verilog 域、无 SVTB 的模块入口停点，以及同一例程的顶层线程帧。纯模块的其他暂停类型、嵌套帧和此前实测会串值的类对象 SVTB 会话仍待进一步验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/invocation/module-entry/inactive`，包括 `frame-probe.log`、`focused.log`、`desktop/desktop.json`、`desktop/inactive-frame.png` 和 `desktop/active-frame.png`。类型检查和构建通过。Node 通过 271 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 353

- [x] **在普通源码断点上读取模块任务的嵌套栈帧。** 在纯 Verilog、无 SVTB 的会话中，插件可从 `thread -all` 补全普通源码断点的活动线程。选择任一线程的嵌套帧时，用原生 `stack -up` 选择该层，并核对线程、帧号和作用域。读取结束后恢复正式停点的活动帧。
- [x] **验证两个线程的嵌套调用。** 真实 VS Code 在 `inner` 的普通源码断点上连续停两次，时间均为 1 ns。选中线程 3 的 `outer` 帧读到 `seed = 4`、`outer_local = 8`，线程 4 则为 9 和 18。DAP 还验证了两条线程的内层参数 9 和 19，切换帧后仍能从正式停点读取活动线程 4 的内层参数。
- [ ] **继续核查混合 SVTB 和其他暂停类型。** 类对象会话仍保留非活动帧保护。需分别验收断言、求解器与其他未提供可靠原生栈记录的暂停类型。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/invocation/module-entry/nested`，包括 `probe.log`、`focused.log`、`desktop/desktop.json`、`desktop/inactive-outer.png` 和 `desktop/active-outer.png`。新增夹具 `test/fixtures/trace/vcs_module_frames_tb.sv` 用 `vcs -full64 -sverilog -debug_access+all+reverse -top vcs_module_frames_tb` 编译，`WAVE_TEST_VCS_MODULE_FRAMES` 指向 `simv` 所在目录。类型检查和构建通过。Node 通过 272 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 354

- [x] **修复混合 SVTB 会话中不同线程的同名局部量串值。** 本机 VCS 在 `thread -attach` 后执行 `stack` 会把读取上下文切回活动线程。插件用 `thread <id> -all` 查询栈，读取前用 `senv` 核对线程、帧号和作用域，读取成功或失败后恢复正式停点的上下文。对已经退出的原生线程返回空栈，避免显示另一条活动线程的栈。
- [x] **用真实 VS Code 和 VCS 验证局部变量与 Watch。** 两个线程在 1 ns 命中同一个普通源码断点。选中非活动线程的内层帧，Watch 读到对象成员 9。活动线程的内层成员为 19，其外层帧的 `outer_local` 为 18。DAP 还验证了活动外层的参数和别名成员，以及表达式读取失败后的上下文恢复。
- [ ] **继续核查混合 SVTB 的非活动父帧、对象展开和其他暂停类型。** 本机 VCS 的 `stack -up` 会在混合 SVTB 会话中从非活动线程切回活动线程，插件将该父帧的动态值显示为不可用。此次通过验收的是非活动顶层帧和活动父帧的局部量、表达式及对象成员读值。这些帧上的结构化对象展开、反向定位对象创建、断言与求解器暂停仍待专项验收。

证据位于 `/tmp/ww-object-constructor.dxwknT/frame-scope/mixed-frame`，包括 `variations.log`、`reverse-nested.log`、`desktop/desktop.json`、`desktop/inactive-inner.png` 和 `desktop/active-parent.png`。夹具 `test/fixtures/trace/vcs_svtb_frames_tb.sv` 用 VCS T-2022.06-SP2 编译，`WAVE_TEST_VCS_SVTB_FRAMES` 指向 `simv` 所在目录。类型检查和构建通过。
Node 通过 273 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 355

- [x] **在选中的测试台栈帧展开对象成员。** 依据本机 `Verdi_SVTB_Interactive_Debug.pdf` 的 Stack and Thread View 及动态对象浏览工作流，补齐 VS Code Watch 和 Variables 的嵌套对象展开。每次展开都会重新核对帧。VCS 对非活动自动任务中的全层级路径会返回活动线程的对象，因此从相对句柄的类型取成员列表，再逐个读取相对路径。子对象继续沿用所选帧，空句柄显示为 `null`。
- [x] **用真实 VS Code 和 VCS 验证同 tick 切换。** 在 1 ns 的同一源码断点，展开非活动线程的 Watch 读到 9 和 10，展开活动线程父帧的 Variables 读到 19 和 20。DAP 也验证了非活动帧的 Locals 展开、空子句柄、成员源码声明以及拒绝错误的反向定位后仍能读取原停点。
- [ ] **继续核查对象 ID 和非活动父帧。** 在该夹具中，`stop -in item::new -object obj` 对成员值分别为 9 和 19 的两个活句柄返回同一个原生对象 ID。该路径上的反向定位、Object Browser 和引用扫描仍保留活动帧限制，动态帧成员按平面列表展开。非活动父帧探测中，`stack -up` 切回活动线程，`scope` 和 `show -frame` 也未能从非活动父帧读到独立值。Verdi 桌面上的相关对象操作、断言与求解器暂停仍待专项验收。

证据位于 `/tmp/ww-svtb-expand.UjQFMP`。原生记录为 `native-nested.log`、`native-id.log`、`native-parent.log` 和 `native-null.log`，桌面记录为 `desktop/desktop.json` 及两张展开截图。类型检查和构建通过。Node 通过 273 项，Chromium 通过 40 项，均无失败，另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 356

- [x] **展开 VCS 栈帧里的非打包数组和队列。** Watch、Locals 和对象成员可展开固定维度的数组、动态数组和队列。固定维度按声明的方向排列，动态数组和队列从下标 0 开始。多维数组逐层展开，调试适配器按客户端请求分页，并在读取前恢复对应线程和帧。
- [x] **使用同一夹具做 Verdi 与 VS Code 桌面对照。** 以本机《Verdi SVTB Interactive Simulation Debug User Guide》第 25–26 页为准，两端都在第 20 行的同一断点连停两次，时间均为 1 ns。Verdi 的 Thread Mode 选中线程 3 后展开 Local，`arr[2][1] = 30`，`arr[2][0] = 40`，和 VS Code 逐下标一致。Verdi 在此界面按下标升序显示，VS Code 保留了 SystemVerilog 声明方向。VS Code Watch 在活动和非活动线程分别展开 `obj.data` 得到 10、11 和 5、6。DAP 验证了动态数组、队列及指定索引分页。
- [ ] **继续核查关联数组键、复合数组元素和非活动对象 ID。** 本机 UCLI 能按已知键读取关联数组，也能报告元素数。实测的聚合查询和通配查询均未列出真实键，关联数组目前保留聚合值。数组内的对象元素仍以值显示。对混合 SystemVerilog 线程里的局部类对象，给构造器绑定探针添加 `-thread 3`、`-thread 4` 或 `-scope` 仍返回活动线程对象的 ID `@3`，即使非活动线程读取的成员值为 9、活动线程为 19。

证据位于 `/tmp/ww-svtb-id.hQyPpw`。Workbench 桌面记录为 `desktop/desktop.json` 和 `desktop/array-frames.png`，Verdi 记录为 `verdi-compare/values.png` 和 `verdi-compare/verdiLog/sim.log`，原生探测为 `binding-matrix.log`、`indexed.log` 和 `keys.log`。夹具 `test/fixtures/trace/vcs_svtb_arrays_tb.sv` 使用 VCS T-2022.06-SP2 编译，`WAVE_TEST_VCS_SVTB_ARRAYS` 指向 `simv` 所在目录。类型检查和构建通过。Node 通过 274 项，Chromium 通过 40 项，均无失败，另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 357

- [x] **展开数组里的类对象。** VCS 调试适配器从数组读取元素和值，依据原生类型识别有效类句柄。Watch 和 Locals 可从 `handles[0]` 继续展开内部数组，直接监视 `handles[0]` 也可展开。空句柄显示为 `null`。非活动帧的元素和成员使用相对路径，原生全层级路径在同一停点会读到活动线程的值。
- [x] **对照同一源码断点上的两个桌面。** 在第 21 行的 1 ns 停点，Verdi 和 VS Code 都从非活动线程 3 展开对象元素并读到 `handles[0].data[2] = 5`、`handles[0].data[1] = 6`。VS Code 在活动线程 4 读到 10 和 11。DAP 用数组元素的引用回到线程 4 的构造器并读到参数 9。非活动元素的反向操作仍受 VCS 原生对象绑定限制。
- [ ] **继续核查关联数组键枚举。** Verdi 能展开同一对象的关联数组，显示两项值 11 和 12。VCS UCLI 的 `get -radix symbolic` 和 `show -type -value` 仍只返回值与元素数，`get -pretty` 在本机返回错误。Workbench 保留聚合值，关联数组键仍待实现。

证据位于 `/tmp/ww-svtb-array-objects.ypsY9q`。桌面证据为 `desktop/desktop.json`、`desktop/array-objects.png`、`verdi/class-array.png` 和 `verdi/data-values-scrolled.png`。原生探测见 `native.log`、`members.log`、`assoc.log`，活动元素反向验收见 `reverse-active.log`。类型检查和构建通过。Node 通过 274 项，Chromium 通过 40 项，均无失败，另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 358

- [x] **在 Watch 中按已知键读取关联数组。** VCS 调试适配器接受整数下标和双引号字符串键，读取自动任务局部成员时沿用选中的栈帧。专项测试覆盖负整数 `-19`、大整数 `2000000000`、字符串内的空格、右方括号及 Tcl 特殊字符。缺失键显示为不可用，切换后仍可从原停点读取活动线程。
- [x] **在相同夹具上做 Verdi 与 VS Code 桌面对照。** 两端都在第 17 行的 1 ns 断点连停两次。切换线程后，两端的 `obj.slots["alpha key"]` 在线程 3 为 50，在线程 4 为 99。Verdi 的 Local 树还显示了其余字符串键及对应值，DAP 按已知键读到线程 3 的 51 和 52。
- [ ] **自动枚举关联数组键仍待实现。** VCS T-2022.06-SP2 的公开 UCLI 查询能取聚合值、元素数和已知键值。实测 `sexpr` 不支持数组键迭代方法，且同一非活动帧中 `sexpr` 和 `get` 对同一键读到了不同线程的值。试验性的 VPI 共享库能从静态数组迭代元素，但对自动任务的类成员使用全层级路径会先解析到活动线程，随后造成 VCS 崩溃。Workbench 继续使用按帧选择的 `get` 路径。包含转义引号和反斜杠的键仍待分别验收。

证据位于 `/tmp/ww-svtb-assoc.PIKUkt`。桌面对照见 `desktop/desktop.json`、`verdi/inactive-values.png` 和 `verdi/active-values.png`。原生探测见 `string.log`、`sexpr.log`、`enumerate.log`。新增夹具 `test/fixtures/trace/vcs_svtb_assoc_tb.sv` 使用真实 VCS 编译，`WAVE_TEST_VCS_SVTB_ASSOC` 指向 `simv` 所在目录。类型检查和构建通过。

Node 通过 275 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 359

- [x] **从断言失败停点定位断言声明。** 本机 VCS 在短断言失败时返回第 32 行和空调用栈，`show -where` 报告声明位于第 26 行。断言停点缺少原生栈帧时，Workbench 用断言路径和声明位置提供可导航的调用栈项。该停点可监视断言作用域里的静态信号。
- [x] **验证同 tick 的两个失败与恢复。** 真实 VS Code 在 5 ns 先定位短断言第 26 行，再定位长断言第 22 行，撤销后回到第 26 行。DAP 还验证了归档重新加载后的声明位置与原生诊断。用同一夹具运行 Verdi，原生仿真日志也记录了 5 ns 的断言失败及回调报告的第 32 行。
- [x] **在求解器停点检查并发测试台线程。** VCS 进入 `RandomizeCall` 域后仍提供原线程与自动任务帧。Workbench 在读取其他线程或活动线程的父帧时先核对帧身份，之后恢复求解器原线程。真实 VS Code 在线程 4 和线程 3 分别显示 `local_value = 18` 和 `8`，切换后原 `randomize #1` 仍能采样。DAP 还验证父帧参数、活动对象读取、原有求解器诊断及归档恢复。
- [ ] **继续核查其他断言和求解器场景。** 本批核对了模块内两条并发断言在原生调用栈为空时的定位，以及一个保留测试台栈的求解器域。缺少有效线程或帧信息的求解器停点、非活动线程父帧和 Verdi 求解器的桌面操作仍待专项验收。

证据位于 `/tmp/ww-event-frames.eJvhQj`。桌面记录见 `desktop/desktop.json`、`solver-desktop/desktop.json`，Verdi 记录见 `verdi/verdiLog/sim.log`，原生探测见 `assert/native.log` 和 `mixed/native.log`。新增夹具 `test/fixtures/trace/vcs_solver_frames_tb.sv` 经真实 VCS 编译，`WAVE_TEST_VCS_SOLVER_FRAMES` 指向所生成的 `simv`。类型检查和构建通过。

Node 通过 281 项，Chromium 通过 40 项，均无失败。另有 302 和 9 项按夹具配置跳过。

### 长期对齐批次 360

- [x] **从当前 VS Code 调试会话进入 VCS 求解器。** 新增 `Wave Workbench: Step into VCS Constraint Solver`，执行当前模拟会话的原生 `step -solver`。在普通语句上执行单步，到达 `randomize()` 后进入求解器，采集原生调用编号和诊断。已有按编号设置的求解器断点继续使用同一诊断采集逻辑。
- [x] **用同一并发夹具核对 Verdi 和 VS Code。** 对照本机《Verdi SVTB Interactive Simulation Debug User Guide》第 118–120 页，Verdi 在 1 ns 的第 16 行进入 `Randomize Call:1` 并显示分区。真实 VS Code 通过扩展宿主调用新命令，从普通源码断点先走到第 16 行，再进入同一个调用。Watch 在两个线程分别读到 18 和 8，随后仍可在 1 ns 对原调用采样。
- [ ] **继续核查求解器进入后的历史定位。** 已有求解器断点的撤销及归档诊断通过专项回归。直接从源码进入求解器后的历史诊断、缺少有效线程或帧的停点、命令面板交互仍待分别验收。

证据位于 `/tmp/ww-verdi-solver-frames.OfSv6z`。原生记录见 `step-probe.log`，Verdi 记录见 `verdi/solver.png` 和 `verdi/verdiLog/sim.log`，VS Code 记录见 `desktop/desktop.json` 和 `desktop/solver-threads.png`。类型检查和构建通过。Node 通过 276 项，Chromium 通过 40 项，均无失败，另有 307 和 9 项按夹具配置跳过。单独启用求解器归档夹具后，两项专项测试通过。

### 长期对齐批次 361

- [x] **保留手动进入求解器的诊断。** Workbench 按原生检查点 ID 和 tick 保存调用编号与诊断。回到进入前的源码位置时只显示源码停点，重做返回求解器时恢复原诊断。同一 tick 的两个位置可以区分。保存并重启调试会话后，从归档锚点也能显示原诊断。
- [x] **验证原生能力边界。** VCS T-2022.06-SP2 在该夹具中对历史求解器位置的约束查询和重新采样返回 `UCLI-REV-RO`。Workbench 在这些位置显示已记录的报告。真实 VS Code 验证了手动进入、撤销、重做和重启后重新打开归档，均在 1 ns。DAP 逐字核对了原诊断与恢复诊断。
- [ ] **继续核查跨会话保留的历史范围。** 本机 VCS 从求解器位置保存归档时未保留夹具中全部原生历史检查点，原会话的存续检查点可用于撤销和重做，归档锚点的手动求解器诊断已验收。命令面板交互与其他求解器暂停类型仍待分别验收。

证据位于 `/tmp/ww-manual-solver-history.FhYlrv`。原生记录见 `native.log`，VS Code 记录见 `desktop/desktop.json`、`restored/desktop.json`，归档清单见 `desktop/history.wwvcscheckpoint/manifest.json`。类型检查和构建通过。求解器专项两项通过。

Node 通过 276 项，Chromium 通过 40 项，均无失败。另有 307 和 9 项按夹具配置跳过。

### 长期对齐批次 362

- [x] **修复同 ID 重试占用原起点的事务错配。** 新复现中，基准请求为 11–18 ns，插入的重试为 11–16 ns，待测原请求延后到 19–26 ns。比较先使用对齐后的起止区间与事务字段建立匹配，再使用单独的起点。VCS T-2022.06-SP2 和 Verilator 5.054 的 TL-UL 波形经 MCP 解码得到相同结果。原请求正确配对，重试单独列为待测侧新增。已有乱序响应及 `d_error` 的 VCS 用例仍能定位真实响应差异。
- [x] **复核优先缺陷的原有回归。** 当前 Workbench 的原生有序 FSDB 比较和 Verdi nCompare 都定位到 5 ns 的同 tick 毛刺，稳定值模式的结果一致。跨工作树失败归组回归仍将同一工程相对路径归为一组，并保留每次运行的证据路径。
- [ ] **继续核查多种证据都不足的重复事务。** 对齐起止时间和有效字段无法唯一标识同 ID 事务时，仍需验证更多交错和等长重复区段，尤其是两侧事件顺序不同的用例。

证据位于 `/tmp/ww-priority-recheck.E9MZpm`，包括最小失败 `repro.log`、VCS 和 Verilator 的 `real/result.json`、`verilator/result.json`、Verdi 的 `oracle/glitch.nce`、定向 `focused-final.log` 和原 TL-UL `tlul-original.log`。类型检查和构建通过，定向比较与回归 47 项通过，另两项按夹具配置跳过。

集中 Node 回归通过 278 项，305 项按夹具配置跳过，0 项失败。

### 长期对齐批次 363

- [x] **保留同 ID 事务的交错歧义。** 当同一 ID 中唯一的事务字段匹配发生交叉时，比较器保留前后独立的匹配，并把交叉区段的候选列为 `ambiguousIdentity`。证据相同且完整的区间和字段仍可配对，同一 tick 中仅列表顺序不同的用例通过。
- [x] **核对真实波形和桌面结果。** 同一 TL-UL 夹具经 VCS 和 Verilator 生成波形。Workbench 在两端都配对了 3→5 ns 和 27→29 ns 的请求，并对中间两侧各两笔事务报告歧义。真实 VS Code 的比较面板显示 4 个 identity gaps。原有同 ID 重试、乱序响应和错误位的回归通过。
- [ ] **继续核查无唯一字段的重复区段。** 区段没有冲突锚点且两侧等长时，仍按各自的事务顺序配对。跨流关系和解码器提供的稳定身份能否进一步消除这类歧义，仍待验收。

证据位于 `/tmp/ww-tlul-crossing.IIXOTI`，包括 `repro.log`、`real/result.json`、`verilator/result.json`、`desktop/comparison.png`、`focused-final.log` 和 `node-final.log`。类型检查和构建通过。集中 Node 回归通过 278 项，Chromium 通过 40 项，均无失败。另有 305 和 9 项按夹具配置跳过。

### 长期对齐批次 364

- [x] **使用通道事件消除部分同 ID、同数据事务歧义。** 对照本机 Verdi Transaction and Protocol Debug User Guide 第 133–135 页的事务比较流程。Workbench 在对齐区间和字段不足以配对时，使用解码器记录的通道事件、相对事务起点的物理时间和事件字段作为额外证据。VCS T-2022.06-SP2 和 Verilator 5.054 的 TL-UL 波形均将基准 3–10 ns、13–22 ns 的事务分别与待测 7–14 ns、25–34 ns 配对，并将待测 17–22 ns 的重试标为基准侧缺失。真实 VS Code 比较面板显示了两条时间差异和一条新增事务。
- [ ] **继续核查跨流关系与稳定身份。** 通道事件序列相同且两侧长度不一致时，缺少其他唯一证据的区段仍显示歧义。时序变化可能使通道事件无法提供匹配证据。原生事务身份及跨流关系的两次运行对照仍待验收。

证据位于 `/tmp/ww-tlul-phase-pair.fLOcB5`，包括 `repro.log`、`real/result.json`、`verilator/result.json`、`desktop/comparison.png`、`focused.log`、`node-final.log` 和 `browser.log`。类型检查和构建通过。定向 Node 47 项通过，集中 Node 278 项通过，Chromium 40 项通过，均无失败。另有 2、305 和 9 项按夹具配置跳过。桌面脚本对差异条数和基准侧缺失执行了截图断言，并目视核对了三行的起点。

### 长期对齐批次 365

- [x] **比较两个原生 FSDB 事务流。** 对照本机 Verdi Transaction and Protocol Debug User Guide 第 133–140 页。新增 VS Code 命令 **Compare FSDB Transaction Streams** 和 MCP 工具 `wave_fsdb_transaction_compare`，可选同一录制或不同录制的流。MCP 支持为两侧指定各自的时间窗口、属性名称映射和起止时间容差。结果保留原生事务 ID、关联端点和属性原值，并可从表格跳到对应波形。
- [x] **验证跨流关系能为同 ID 重试提供稳定的配对依据。** 两次 VCS T-2022.06-SP2 录制中，基准的原生 ID 0、4 对应待测 ID 2、10。按 `parent-child` 指向的 `tag_key` 配对后，识别出在 10 ns 插入的重试，并保留第二笔原事务的 `data` 变化 0x55 → 0x56。实际 VS Code 开发宿主中点击重试后，待测录制的游标 A 跳到 10 ns。时间窗口外的关系端点也能参与配对。
- [ ] **继续对齐 tTableView 的完整工作流。** 桌面端的属性名称映射、独立容差和时间范围设置，以及差异导航和结果导出待补。当前关系规则要求指定流中只有一个符合条件的端点。多个端点、缺属性或读取范围受限时会报告需要核查的记录。本批的原生关系列表用 VCS 录制和 Verdi SDK 验证，Verdi GUI 中这对录制的比较结果仍待直接核对。

证据位于 `/tmp/ww-native-trans-compare.izbEMm`，包括原生记录 `native-ids.jsonl`、MCP 对照 `base.json`、`window.json`、`tolerance.json`、桌面截图 `desktop/comparison.png` 和 `desktop/wave-jump.png`。类型检查和构建通过。Node 229 项、Chromium 40 项通过，另有 355 项和 9 项按夹具配置跳过。

### 长期对齐批次 366

- [x] **在桌面编辑 FSDB 比较选项。** 可选择比较属性，配置基准与待测的属性映射、各自的时间窗和独立的起止容差。可单独启用起点和终点比较。复用同一个候选属性做配对和映射时，配对仍能读取该属性。VS Code 开发宿主验证了不完整时间窗提示、两侧不同时间窗、起止容差分别为 2 ns 和 1 ns，以及在关闭终点比较后只保留映射后的属性差异。
- [x] **导航和导出差异。** 结果表支持首条、上一条、下一条和末条，跨页继续浏览。VS Code 开发宿主用 5,001 条实际 FSDB 差异验证末条、跨页上一条以及完整 JSON 导出。小录制同时验证了文本和 JSON 导出，报告带有两侧录制、比较设置、覆盖状态及原始记录。
- [x] **直接核对 Verdi tTableView。** 在本机 Verdi T-2022.06-SP2 加载同一对 VCS 录制。零起止容差下，Verdi 将 3 ns 和 8 ns 两笔基准事务标为仅基准侧，将 5 ns、10 ns 和 15 ns 三笔事务标为仅待测侧。Workbench 指定跨流关系业务键时可保留两笔原事务的配对。两种配对设置的结果已分别保留。
- [ ] **继续核对事务比较的剩余选项。** 待实现差异分布图、字符串大小写选项和差异数停止条件。多端点关系以及 Verdi 在其他容差和跨流场景下的配对行为仍需逐项验证。

证据位于 `/tmp/ww-fsdb-desktop-options.KBRPij`，包括桌面 `options.png`、`mapped-comparison.png`、`transaction-report.txt` 和 `transaction-report.json`，分页记录 `paging.json` 和 `paging-export.json`，以及 Verdi `verdi/result-crop.png`。类型检查和构建通过。Node 229 项通过，355 项按夹具配置跳过。最终 Chromium 回归 40 项通过，9 项跳过。

### 长期对齐批次 367

- [x] **配置字符串大小写和差异数停止条件。** 对照 Verdi Transaction and Protocol Debug User Guide 第 139–140 页。新建桌面比较默认忽略文本大小写，在 500 条差异时停止。可启用大小写比较或清空阈值，工具调用可独立设置。忽略大小写时对录制标签、文本属性和用于配对的文本身份应用同一规则，报告保留两侧原值。达到阈值后仍有可比较事务时，桌面和导出均标记结果不完整。阈值按事务差异行计数，已读取的原生记录和用于配对的关系索引仍可覆盖全窗口。
- [x] **显示可点击的差异分布。** 分布按已比较的行排列，标出属性或时间变化、单侧存在和配对歧义。可直接跳到相应区段的第一条该类差异。VS Code 开发宿主对实际 FSDB 选中了第 3 条、10 ns 的待测独有重试，并核对阈值为 1 时报告仅含 1 条差异且覆盖不完整。
- [x] **直接核对 Verdi tTableView 的文本比较。** 同一对 VCS T-2022.06-SP2 录制中的 `Ready` 和 `READY` 在 Verdi 中选取状态属性并关闭起止时间比较后，忽略大小写时显示为相同，启用时分别列为两侧独有。阈值设为 1 时 Verdi 提示达到停止条件。Workbench 的实际 FSDB 夹具也通过了大小写切换、原始文本保留和停止条件验收。
- [ ] **继续核查多端点身份。** 相同关系下有多个已录制端点时，仍需确定可跨运行稳定匹配的字段组合及未读取端点的处理。

证据位于 `/tmp/ww-fsdb-difference-controls.vxjTss`，包括 `pairs.jsonl`、`difference-map-crop.png`、`limited.json`、`case-insensitive.png`，以及 Verdi 的 `verdi/folded-crop.png`、`verdi/sensitive-crop.png` 和 `verdi/threshold.png`。类型检查和构建通过。Node 230 项通过，355 项按夹具配置跳过。Chromium 40 项通过，9 项跳过。

### 长期对齐批次 368

- [x] **用同一关系的多个端点配对事务。** 按端点的业务属性组合匹配。允许两侧录制顺序不同，并保留不同原生 ID 上的相同属性值及其出现次数。VCS T-2022.06-SP2 夹具在两次运行中交换了第二笔请求的端点顺序。Workbench 仍配对了 8 ns 和 15 ns 的事务，并单列 10 ns 插入的重试。真实 VS Code 比较表显示了两侧端点 ID，导出保留了每个端点的属性。
- [x] **补读实际需要的端点并区分覆盖不足。** 目标流读到上限时，按 FSDB 原生 ID 补读关联边上的端点，再按流筛选。上限设为 2 时，验证了两侧窗口外的端点仍可配对。发现端点缺少指定属性时，相关行显示为身份未确认，导出包含原生 ID 和原因。源流的关系读取若被截断，比较保留不完整状态。
- [x] **核对 Verdi Transaction Relation Navigator。** 本机 Verdi T-2022.06-SP2 打开同一基准录制，在 3 ns 请求下显示三条 child 关系。Workbench 比较可指定目标流，该夹具中只用 `tb.tags` 的两条关系建立身份。一次补读使用单条 ID 查询，大量缺失端点的性能仍待实测。

证据位于 `/tmp/ww-fsdb-multi-endpoint.J9CBZ8`，包括 `captured.jsonl`、`comparison.json`、`paired.png`、`unresolved.png` 和 `verdi/relation-crop.png`。类型检查和构建通过。Node 231 项通过，355 项按夹具配置跳过。Chromium 40 项通过，9 项跳过。

### 长期对齐批次 369

- [x] **批量补读 FSDB 关系端点。** 使用本机 Verdi SDK 按事务 ID 读取，每批最多 512 个 ID，并在一次打开文件后完成这一批。批量结果明确标出所请求但未返回的 ID。旧版后端会继续使用原有单条查询。VCS T-2022.06-SP2 夹具验证了调用栈、关系边、缺失 ID 和达到读取上限的诊断。
- [x] **测量实际录制并核对报告。** 在同机对同一对录制进行端到端比较。96 笔请求从 11.60 秒降到 0.54 秒，224 笔从 22.55 秒降到 0.65 秒。新旧版本的两组导出逐字节一致，96 笔用例的新界面搭配旧后端时也产生相同结果。240 笔用例跨过单批边界，0.82 秒完成并配对全部请求。VS Code 开发宿主显示了 96 笔完整结果。

证据位于 `/tmp/ww-fsdb-batch-id.XHzKO7`，包括 `before.log`、`after.log`、`legacy.log`、`large/`、`over-batch/` 和 `desktop-comparison.png`。Verdi SDK 后端使用本机 GCC Toolset 14 构建，类型检查和扩展构建通过。Node 232 项、Chromium 40 项通过，分别有 355 项和 9 项按夹具配置跳过。

### 长期对齐批次 370

- [x] **在桌面逐层浏览 FSDB 事务关系。** 对照本机 Verdi Transaction and Protocol Debug User Guide 第 143–149 页。可从事务详情或 FSDB 比较行打开关系面板，查看原生 ID、流和属性，逐层展开层级关系，并查看根事务的其他关系。面板支持将端点设为根、打开独立标签及在同一标签前进和后退。跨层重复事务只展开一次。
- [x] **用同一份录制对照 Verdi 与 VS Code。** VCS T-2022.06-SP2 录制的 `Request → Execute → Commit` 跨三个流，`Response` 是 `Request` 的 successor。Verdi 和 VS Code 均显示两层 child 及单独的 successor。VS Code 实测展开第二层、检查 `amount=42`、创建和切换标签、前进和后退，并将波形 A 游标跳到 `Commit` 的 6 ns。
- [ ] **继续对齐关系面板的搜索和同步。** 按关系筛选、跨标签搜索、属性列配置、按层批量展开及跨窗口选中同步仍待实现。

证据位于 `/tmp/ww-fsdb-relation-navigator.uikZLq`，包括 `records.jsonl`、`desktop.json`、`hierarchy.png`、`cursor.png` 和 `verdi/expanded-crop.png`。类型检查和构建通过。Node 232 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 371

- [x] **搜索和显示设置。** 对照 Verdi Transaction and Protocol Debug User Guide 第 149–150 页。关系面板可搜索当前或全部标签中的事务与属性，按关系类型筛选，选择属性列，并批量展开下一层或折叠全部。搜索会沿可见的关系读取折叠分支，点击结果可切换标签并展开对应路径。
- [x] **同一录制桌面对照。** VS Code 对实际 VCS 录制展开 `Request → Execute → Commit`，按 `amount` 的录制值在两个标签中找到 `Commit`，并切换到基准标签中的命中位置。选择 `amount` 列后仍可单独隐藏 `Response` 的 successor。Verdi T-2022.06-SP2 对同一录制应用 successor 筛选，保留 child。
- [x] **后续验收。** 比较表、事务时间轴和关系面板的选中联动见批次 372。大规模关系搜索见批次 903。

证据位于 `/tmp/ww-fsdb-relation-search.B7aIEK`，包括 `desktop.json`、`search.png`、`filtered-columns.png` 和 `verdi/filtered-crop.png`。类型检查和构建通过。Node 232 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 372

- [x] **同步 FSDB 事务选中。** 新增可持续打开的 FSDB 事务时间轴。时间轴、原生事务比较表及关系面板按录制绝对路径和原生事务 ID 联动，各面板可关闭同步。比较表定位当前显示范围中的差异行及对应一侧。关系面板接收外部选中时切换根事务，并记录在前进和后退历史中。
- [x] **验证同 ID 的不同录制。** VS Code 实测由时间轴选择 `Response #6` 后，关系面板和比较表均定位基准侧的记录。待测文件中相同 ID 的选择独立处理。关系面板回退到 `Request #0` 后，时间轴更新选中。关闭时间轴同步后，它保留独立选中。
- [x] **核对本机 Verdi。** 对照 Verdi Transaction and Protocol Debug User Guide 第 147–148 页。在同一 VCS 录制上启用 **Sync. All Signal Selection** 后，从 Verdi 事务表选中 8 ns 的 `Response`，Relation Navigator 从 `Request` 切换到 `Response`，并显示 `Request` 为前驱。
- [ ] **继续核对更广的同步范围。** 时间轴联动限于已读记录，比较表联动限于差异行。处理录制路径别名、对相同结果和未加载时间轴范围进行跨窗定位，以及图形协议分析视图的选中联动仍待核查。

证据位于 `/tmp/ww-fsdb-selection-sync.2Vjz5k`，包括 `desktop.json`、`relation-from-timeline.png`、`timeline-from-relations.png`、`comparison-reference.png` 和 `verdi/synced-crop.png`。类型检查和构建通过。Node 232 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 373

- [x] **跨路径定位同一录制。** 事务联动使用文件系统的文件身份、文件版本和原生事务 ID。VS Code 实测从符号链接和原路径打开同一份 VCS 录制时，选择可在两个路径之间传递。不同录制中相同 ID 仍区分。
- [x] **定位相同结果和时间轴之外的记录。** 比较表可单独显示同步选中的无差异事务。实际 VS Code 在零差异报告中定位了两侧的 `Request #0`。从关系面板选择 `Commit #2` 后，时间轴按原生 ID 补读该记录，原 `tb.traffic` 流的两笔记录仍用原有分页显示。
- [ ] **继续核对图形协议分析视图。** 本批的同步验收覆盖原生事务的表格、关系面板和时间轴。图形协议视图及其事务身份映射仍待核查。

证据位于 `/tmp/ww-fsdb-selection-boundaries.y7EnRY`，包括 `desktop.json`、`matched-through-alias.png`、`outside-timeline.png`、`node.log` 和 `browser.log`。类型检查和构建通过。Node 232 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 374

- [x] **图形协议事务和原生 FSDB 的双向选中。** 对照本机 Verdi Transaction and Protocol Debug User Guide 第 147–148 页。打开关联事务表并配置属性映射后，该解码实例的图形事务可与原生 FSDB 事务联动。关联要求记录与解码事务在两个方向上均唯一，并使用事务字段、边界和握手记录避免混淆同一时刻的重复事务。映射有歧义或录制被截断时保留独立浏览。
- [x] **VCS 与 VS Code 桌面验收。** 在同一次 VCS T-2022.06-SP2 仿真的原生 FSDB 和 TL-UL VCD 上，按 `source_id → source`、`address → address` 关联。时间轴选中 `TL-UL request #4` 后，图形协议行选中 `Get`。在波形上再次点击 `Get` 后，时间轴选回原生请求。独立回归覆盖多候选和无法区分的重复解码记录。
- [x] **工程复用和跨窗口配对。** 工程保存与恢复见批次 375，窗口外动态配对见批次 376。

证据位于 `/tmp/ww-protocol-fsdb-selection.NuPgYQ`，包括 `desktop.json`、`native-to-waveform.png`、`waveform-to-native.png`、`node.log` 和 `browser.log`。类型检查和构建通过。Node 233 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 375

- [x] **保存和恢复协议事务关联。** `.waveproj` 按解码实例保存 FSDB 相对路径、属性映射、时间窗、容差和时间单位。重新打开工程时，扩展按保存的窗口重建关联。关联的运行时生命周期随波形和解码实例管理。
- [x] **验收工程迁移。** 在 VS Code 桌面配置 TL-UL 与原生 FSDB 的关联并保存，然后关闭编辑器，将工程、VCD 和 FSDB 复制到新目录。重新打开迁移后的工程后，原生 `TL-UL request #4` 和图形 `Get` 仍能双向选中。验收期间关联事务表保持关闭。
- [x] **在保存窗口之外查找配对。** 配置窗口之外按选中对象重新核对候选，见批次 376。

证据位于 `/tmp/ww-protocol-fsdb-project.4Jl7ZO`，包括 `relocated/linked.waveproj`、`desktop.json`、`native-to-waveform.png` 和 `waveform-to-native.png`。类型检查和构建通过。Node 233 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 376

- [x] **在保存窗口之外双向定位协议事务。** 从时间轴选择原生事务时按 FSDB ID 查询，再解码对应时段并查找可能关联到同一波形事务的原生记录。反向选择波形事务时，在其起止时间内重新确认事务，并按原生候选的完整时段检查有无其他匹配。双向唯一才联动。录制或解码截断、录制未结束、事务时间无法按波形刻度表示时保留独立浏览。
- [x] **真实 VCS 桌面验收。** 两个独立工程的关联窗口均为 `0–4 ns`。从同一次 VCS T-2022.06-SP2 录制的原生 FSDB 选中 `TL-UL request #4`，波形跳到原显示范围外并选中 `Get`。另一工程从波形先选中 `Get`，时间轴选回原生 `#4`。回归测试还覆盖原生记录边界相接、窗外出现第二个解码候选，以及原生查询截断。
- [x] **扩充真实录制验收。** 前两种协议的桌面证据见批次 376、377，大录制双向定位见批次 378。

桌面工程、测试脚本、截图和日志位于 `/tmp/ww-protocol-fsdb-cross-window.ZHMBrf`。类型检查和构建通过。Node 234 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 377

- [x] **用事务方向和起始握手区分同时在途的 AXI4 事务。** 关联字段可配置 `"$label":"$kind"` 来匹配原生 FSDB 标签与解码类型，也可配置 `"$start":"$start"` 以波形刻度匹配准确的起始时间。VCS 用例同时包含读写同 ID、同地址、同起点，以及同 ID、同地址的两笔重叠读。用例验证省略任一选择器时对应结果有歧义，并验证配置两者后的双向唯一性。
- [x] **同一份 VCS T-2022.06-SP2 录制对照 Verdi 与 VS Code。** Verdi 的事务表显示 ID 1 的写在 5–11 ns，三笔读分别是 ID 1 的 5–15 ns、ID 2 的 7–13 ns、ID 1 的 9–17 ns。波形解码复现这四个响应时间，解码区间以响应 tick 的下一 tick 为排他终点。VS Code 两个独立工程在保存的 0–4 ns 关联窗口外逐笔完成双向选中，ID 2 的读先于较早发起的 ID 1 完成，并显示 `SLVERR`。
- [x] **真实工程的 RV32A 适配器原生事务联动。** OpenTitan pre-bus 和 Nova 下游 TL-UL 的验收分别见批次 379 和 380。

定向用例为 `test/fixtures/trace/vcs_axi_outstanding_tb.sv`。证据位于 `/tmp/ww-axi-outstanding.OyJhhx`，其中 `desktop.json` 和八张方向截图记录 VS Code 联动，`verdi/clean/read-rows.png`、`verdi/clean/write-rows.png` 记录 Verdi 表格。VCS 编译阶段辅助索引进程 `cfs_ident_exec` 报错，`simv` 正常完成并生成可读取的 VCD 和 FSDB。类型检查和构建通过，Node 235 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 378

- [x] **大型 AXI4 录制共享波形回放。** 同一波形和解码配置的视图与选中查询共享事务索引及已解码的总线状态。并发查询等待当前回放交回索引，取消后可从最后一批已完成的数据继续。回归覆盖并发查询只启动一次回放、独立取消等待，以及继续使用已完成的数据。首次跳到较晚窗口仍要读取前面的总线状态，向前回看已淘汰的事务仍会重建索引。
- [x] **真实 VCS 大录制双向定位。** 定向用例生成 12,004 笔原生 AXI4 事务与约 117 万个 VCD 时间点。桌面从波形选中 72,009 ns 的读，FSDB 时间轴在首批 10,000 笔之外按 ID 加载 `#24003`。反向通过按波形窗口浏览 FSDB 列表，选中同一笔原生事务后定位解码行。实测首次显示晚窗约 4.27 秒，两个方向分别约 0.63 和 1.14 秒。仪器化复测中，视图和事务查询共用一次前缀回放，读取止于 72,019 tick，随后同窗查询新增波形读取 0 次。
- [x] **核对现有 OpenTitan 录制并补采事务流。** 双核堆竞争、spinlock 和 AMO add 的现有 FSDB 均无原生事务流。目录查询结果保存在 `opentitan-catalog.json`。补采后的 RV32A 适配器实测见批次 379。

证据位于 `/tmp/ww-axi-large-replay.x6VmSs`，包括 `desktop.json`、两张桌面截图、`replay.json` 和 VCS 日志。类型检查和构建通过，Node 236 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 379

- [x] **支持按 TL-UL 实际 A 握手关联 FSDB。** 在原生录制开始于握手的情况下，保存 `{"source_id":"source","address":"address","$start":"$accept"}`。该选择器使用已有通道事件作为匹配时间，波形继续显示背压等待区间。
- [x] **以真实 OpenTitan pre-bus RTL 验收。** 为 `rv32a_atomic_adapter_tb` 绑定只观测下游内存 TL-UL 的 recorder，复用真实 DUT 与既有自检。VCS T-2022.06-SP2 运行通过。基于波形区间起点匹配成功 974 笔，改用 A 握手后 976 笔全部双向唯一。针对 `0x11c` 的背压读写，Verdi 事务表分别显示 23975–24005 ns 与 24065–24095 ns，VS Code 从 FSDB 事务 `#1128`、`#1130` 双向定位，并显示各自额外的 50 ns 等待。
- [x] **追查 Verilator B-2 并补 Nova 验收。** Verilator 5.054 在 3300 ns 的 B-2 三方争用自检失败，原始现象及同一监视器时序下的对照见批次 380。

采集模块为 `test/fixtures/trace/vcs_opentitan_atomic_tlul_recorder.sv`。定向回归从 `WAVE_TEST_OPENTITAN_ATOMIC_TLUL` 指向的目录读取同一次 VCS 运行的 VCD 与 FSDB。证据位于 `/tmp/ww-opentitan-native-tlul.47WAYN`，包括 `build/run.log`、`paired-final.json`、`desktop.json`、Verdi 的 `verdi/exact/scrolled.png` 和 `verilator/run.log`。类型检查和构建通过。Node 237 项、Chromium 40 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 380

- [x] **Nova 原生 FSDB 同时提供波形和事务。** 用 Nova `0b0189a8b0` 的 RV32A 适配器和既有自检重新运行 VCS，记录 976 笔下游 TL-UL 事务。VCD 和原生 FSDB 的 976 笔解码记录逐项一致。两个 VS Code 工程都直接打开原生 FSDB，其中同时包含总线信号和事务流。背压读 `#1128`、写 `#1130` 均通过双向定位，A/D 握手时刻与 Verdi 事务表一致。新增受 `WAVE_TEST_NOVA_ATOMIC_TLUL` 控制的原生 FSDB 回归。
- [x] **定位 Verilator B-2 监视器调度竞争。** 未改动的 Nova testbench 在 Verilator 5.054 上复现 3300 ns 的三方争用自检失败。临时副本将 B-2 两轮之间重新启用监视器的等待点移到下降沿，让上升沿监视器能采到关闭状态。VCS T-2022.06-SP2 和 Verilator 5.054 用同一临时副本均通过已有自检，976 笔事务的字段、起止时间和通道事件逐项一致。与原始 VCS 录制相比，两笔背压事务均后移 10 ns。修改在独立验证目录，可用 `monitor-edge.patch` 复核。

证据位于 `/tmp/ww-nova-native-tlul.hH6Ay1`。包括 `desktop.json`、Verdi 的 `verdi/nova-transaction-table.png`、`simulator-comparison.json` 和三个仿真日志。Node 238 项通过，0 项失败，355 项按夹具配置跳过。

### 长期对齐批次 381

- [x] **在波形上标出所选原生事务的边界。** 对照本机 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 96–98 页。FSDB 事务时间轴新增可选的 **Mark transaction on waveform**。它从原始记录读取起止 tick，零时长事务显示单一标记，开放事务显示已知起点。关闭开关或时间轴时清除临时标记。命名标记和游标仍按各自入口操作。
- [x] **Nova 原生 FSDB 桌面验收。** 读 `#1128` 标出 23975–24005 ns，写 `#1130` 标出 24065–24095 ns，与批次 380 的 Verdi 事务表一致。桌面验收还覆盖切换选中、关闭开关、关闭时间轴以及保留手动标记。Chromium 另外覆盖窗口裁剪、零时长和开放事务。
- [x] **同步视口与游标。** 独立的双向开关和 Nova 桌面验收见批次 382。

证据位于 `/tmp/ww-fsdb-transaction-marks.Mmqr6v`，包括 `desktop.json` 以及两张桌面截图。类型检查和构建通过。Node 238 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 382

- [x] **FSDB 时间轴与波形双向同步范围和游标。** 对照本机 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 98–99 页。时间轴提供独立的 **Sync view range** 和 **Sync cursor time**，并支持精确 tick 输入、平移、缩放、适配全范围和在时间轨上设置游标。启用开关时以当前波形为起点。事务选中和边界标记各有开关。
- [x] **Nova 原生 FSDB 桌面验收。** 验证了波形缩放传到时间轴，以及时间轴设置范围、缩放和平移传回波形。游标两个方向均通过。关闭范围同步后，两个窗口可保留不同范围，游标仍可同步。截图记录波形和时间轴的共同范围 24030–24095 ns，以及共同游标 24065 ns。
- [x] **扩大时间轨的录制覆盖。** 大录制和按窗口打开的时间轨按需查询事务，显示当前窗口的覆盖情况，见批次 383。

证据位于 `/tmp/ww-fsdb-time-sync.Uj0LJM`，包括 `desktop.json` 和 `nova-timeline-wave-sync.png`。类型检查和构建通过。Node 238 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 383

- [x] **按视口加载 FSDB 时间轨。** 当事务表只加载部分录制，或从指定时间范围打开时间轴时，时间轨按当前窗口查询原生记录。通过流打开时保留流选择。快速调整视口会取消已过时的查询。时间轨分别显示读取中、结果条数、空窗口和部分覆盖。
- [x] **VCS 大录制桌面验收。** 在 12,004 笔 AXI4 录制上，72,000–72,020 ns 的后段窗口自动绘制 5 笔，缩小到 72,004–72,020 ns 后绘制 4 笔。空窗清除旧时间轨，全范围显示 10,000 笔并提示覆盖不全。开启波形范围同步可恢复后段窗口。在仅选写流的时间轴上，后段读取 1 笔，前段读取 0 笔，连续改窗口后以最后一次输入为准。
- [x] **部分覆盖时的全范围概览。** 原生分桶统计和时间轨直接定位见批次 384。

证据位于 `/tmp/ww-fsdb-on-demand.LtUscC`，包括 `desktop.json`、`scoped.json`、桌面录制脚本和截图。类型检查与构建通过。Node 238 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 384

- [x] **高密度窗口用原生扫描统计所有匹配事务。** 超过明细上限时显示最多 128 个密度桶。每笔与窗口相交的事务计入一个桶，跨越窗口起点的事务计入首桶。统计遵守原生时间和流筛选，覆盖不全时显示提示。双击密度柱缩放，双击明细时间轨定位原生事务，有多个候选时可选择具体记录。
- [x] **真实 VCS 大录制及桌面验收。** 12,004 笔 AXI4 事务全量计入概览。原生回归把明细上限设为 1，仍验证了 12,004 的总数、窄窗分桶和单流筛选。VS Code 桌面从密度柱下钻，并在 72,004–72,020 ns 的明细窗口选中 `#24003`。原生表格和关联的波形协议行都选中了该笔事务。

证据位于 `/tmp/ww-fsdb-density.IEeAqz`，包括 `native.json`、`desktop.json` 和两张截图。原生 Verdi SDK 后端、扩展类型检查与构建通过。Node 239 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 385

- [x] **在单个 tick 内分页定位 FSDB 事务。** 密度柱缩至一个 tick 后，双击可打开每页 200 条的原生记录列表。列表可按页翻看或按当前窗口内的记录序号跳页。分页按原生流遍历顺序计算偏移，并保留流筛选。选中记录后沿用时间轴的标记和联动入口。
- [x] **真实 VCS 同 tick 录制验收。** 定向夹具在 5 ns 的两个流内记录 10,051 笔事务。桌面从概览缩到 5–6 ns，再跳到记录 10,001–10,051 所在页，选中 `Packet 10049 · #20098`。原生回归覆盖相邻页、末页以及流筛选后的偏移。

证据位于 `/tmp/ww-fsdb-dense-same-tick.xGUxsT`，包括 `desktop.json`、两张截图和 VCS 日志。原生 Verdi SDK 后端、扩展类型检查与构建通过。Node 240 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 386

- [x] **FSDB 事务时间轴支持属性列和两种排序范围。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 127–129 页。可显示或隐藏原生属性，点击列标题切换升序和降序，可在当前页或全部已加载记录上排序。时间戳、整数及确定的二进制属性按精确整数比较。同值保留录制顺序，缺值排在末尾。
- [x] **在 VCS 同 tick 录制上验收。** VS Code 桌面选中 `serial` 后，当前页降序首条为 199，全部已加载行降序首条为 9999，第二页首条为 9799。反转排序及隐藏该列后，原生事务 `#19598` 保持选中。在同一录制的 Verdi 中核对了 Configure Columns 和 Global Sort 菜单。Verdi 的十六进制列降序截图显示 0xfff 开头，Workbench 对该列使用录制的整数值。
- [x] **全录制排序。** 列配置见批次 387，超出主表初次读取范围的排序见批次 388。

证据位于 `/tmp/ww-fsdb-table-columns.xlK0Vi`，包括 `desktop.json`、Workbench 排序截图和 Verdi 的列配置与排序截图。类型检查和构建通过。Node 241 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 387

- [x] **完善原生事务表的列配置。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 127–128 页。FSDB 事务时间轴支持上下调整列顺序、多选属性后合并、拆分合并列，以及为单个属性选择原始值、二进制、十进制或十六进制。整数和确定的向量使用精确转换，含 X 或 Z 的向量保留原样。布局可另存为 JSON，在新打开的事务时间轴中恢复。
- [x] **Nova 原生录制桌面验收。** 在同一份 VCS FSDB 上移动 `address`，将其与 `source_id` 合并并保存。拆分后关闭时间轴，重新打开并加载配置，列顺序、合并关系和十六进制显示均恢复。回归另验证了宽整数及重复列和无效进制的输入校验。

证据位于 `/tmp/ww-fsdb-column-layout.WJudbQ`，包括 `desktop.json`、`saved-layout.json`、`packed-columns.png` 和 `restored-columns.png`。类型检查和构建通过。Node 242 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 388

- [x] **原生事务表为全部匹配的原生记录排序。** 初次读取达到明细上限时，Verdi SDK 后端扫描当前流和时间筛选范围内的原生 ID 及选定排序键。扩展按精确数值和稳定顺序排序，再按页补读原生明细。文件版本变化或切换排序时取消过时查询。原生扫描未完成时显示覆盖提示。
- [x] **同 tick 大录制桌面验收。** VCS 录制的 10,051 笔原生记录全部进入全局排序。按 `serial` 降序后，首条是初始读取范围之外的 `Packet 10049 · #20098`，第二页首条是 `9849`。翻页选中记录后，反转排序仍能定位所选事务。原生回归在明细读取上限为 1 时仍取得全部 10,051 个排序键，并保留缺值。

证据位于 `/tmp/ww-fsdb-global-sort.X2Umbk`，包括 `desktop.json`、`page-sort.png` 和 `global-sort.png`。原生 Verdi SDK 后端、扩展类型检查及构建通过。Node 242 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 389

- [x] **搜索和定位原生 FSDB 事务。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 129 页。事务表支持按事务名、流名及单属性查找，并可循环查看匹配项。属性等值支持十进制、十六进制和二进制整数，使用精确数值比较。查找覆盖当前流和时间筛选范围内的录制，原生 ID 跳转按整个录制定位。查找后保留现有排序，自动定位已进入排序的记录，初始表以外的记录可单独显示。
- [x] **按开始时间跳转。** 输入波形 tick 后，选中开始时间小于或等于输入值的最近事务。使用 FSDB 和波形各自的时间单位，按精确整数换算。多个事务在同一 tick 开始时采用原生扫描顺序。
- [x] **VCS 原生录制和 Verdi 桌面对照。** 同 tick 的 10,051 笔事务中，名称搜索和 `serial = 0x2741` 均找到初始范围外的 `Packet 10049 · #20098`。全局升序时，按属性和录制 ID 跳转均选中最后一页的该笔记录。AXI 录制中，在 Workbench 和 Verdi 的 `Go To Time` 输入 72010 ns，均选中 72009–72017 ns 的读事务。将对应 VCD 换算成 1 ps/tick 后，Workbench 输入 72010000，仍选中开始于 72009000 ps 的同一笔事务。
- [x] **事务表首条、末条及标记跳转。** 见批次 390。
- [x] **事务表组合属性搜索和条件文件。** 见批次 391。
- [x] **事务表跨标签页搜索。** 见批次 392。
- [x] **事务表关系及存在性谓词。** 见批次 393。Verdi 对内置关系名的方向后缀仍待对照。
- [ ] **事务表其余表达式。** 核对并实现当前选中事务引用，以及手册中的其余运算符与内置字段。

桌面结果和截图位于 `/tmp/ww-fsdb-table-goto.86Uhx3`。Verdi 对照截图为 `verdi/goto-72010-table.png`，Workbench 的结构化记录为 `desktop.json`。类型检查和构建通过。Node 242 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 390

- [x] **按事务表顺序跳到首条或末条。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 117、128–129 页。默认按原生开始时间升序，同一 tick 采用原生读取顺序。首次跳转时，如果明细已达到初始读取上限，后台按当前流和时间范围读取完整的原生 ID 与开始时间，再补读目标页明细。已有全局排序时沿用该顺序，单页排序应用于目标端的页。
- [x] **标记和跳回事务。** 每个打开的事务表可按原生 ID 标记一条事务。支持中键点击或从选中行设置和清除，且标记随事务跨页和重新排序。跳转切换到目标页，并将选中行滚动到可见范围。
- [x] **VCS 原生录制和 Verdi 对照。** 同一 AXI FSDB 在 Verdi 和 Workbench 中按开始时间降序时，首条开始于 72009 ns，末条开始于 5 ns，标记跳回 17 ns。Workbench 的全流表覆盖 12,004 笔，Verdi 对照使用其中的 12,003 笔读事务。10,051 笔同 tick 的录制也能跳到最后一页的 `Side · #20100`，切换排序范围后仍保留该选中项。

Workbench 结果位于 `/tmp/ww-fsdb-table-navigation.pD5Lqr/desktop.json`，Verdi 首条、末条和标记截图位于同目录的 `verdi/paired`，上一批的查找和时间跳转在 `lookup-retest/desktop.json` 通过复验。类型检查和构建通过。Node 242 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 391

- [x] **在事务表内执行组合条件。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 82–84、129、166 页。支持比较运算、括号、逻辑与或非、命名的属性和标签存在性检查、字符串、精确整数和物理时间。使用当前表的流和时间范围查询原生字段，以原生 ID 合并结果，按当前表顺序向前或向后定位匹配项。
- [x] **保存、追加和载入条件。** 本机 Verdi 保存的 `.lst` 使用 `[EV_EXPR_LIST]` 和百分号编码。Workbench 首次保存得到相同字节，可读入 Verdi 文件，也可追加第二项后按名称重新载入。
- [x] **同一 VCS 录制桌面对照。** 双方用 `$beginTime==5ns && $label=="Packet 10049"` 选中第 10,050 条事务，Workbench 的原生 ID 为 `20098`，超出初始加载范围。Workbench 追加的组合条件还验证了在 `20096` 和 `20098` 之间双向跳转。

验收在 `/tmp/ww-fsdb-search-conditions.kry22a`，含 `desktop.json`、条件文件和两端截图。类型检查和构建通过。Node 243 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 392

- [x] **跨流标签页搜索。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 117、129 页。在事务表选择原生流，可在同一 VS Code 编辑器组打开各流标签页。普通搜索和组合条件均可启用 All tabs，在同一波形会话、同一录制的已打开标签页中按各页范围查找。命中后激活目标页并保留搜索条件，搜索到首尾标签页时停止。存在重叠范围的标签页可各自显示同一事务。
- [x] **同一份 VCS 录制桌面对照。** Verdi 和 Workbench 对 `$label=="Side" || $label=="Packet 10049"` 均能在 `side` 和 `burst` 间向前、向后跳转。Workbench 还验证了普通搜索从 `burst` 跳到 `Side · #20100`，组合条件能自动打开 `burst` 最后一页并选中 `Packet 10049 · #20098`，以及关闭目标标签页后该页退出搜索范围。

验收在 `/tmp/ww-fsdb-cross-tab.PV9I1i`，含 `desktop.json`、Workbench 截图和 `verdi` 中的对照截图。类型检查和构建通过。Node 243 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 393

- [x] **在事务表表达式中查询关系、标签和属性。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 82–83、129 页。`has_relation()` 匹配具有任意关系的事务，命名关系可匹配双方，`_fr` 和 `_to` 分别匹配从端和主端。`has_tag()` 和 `has_attribute()` 支持有参和无参。原生后端按行返回存在性，保留流和时间过滤，可判断指向其他流的关系。
- [x] **VCS FSDB 原生查询与桌面验收。** 内置父子关系中，`parent-child_to` 命中主端 `#0` 和 `#8`，`parent-child_fr` 与 `tag_key` 联合命中四笔从端。另用 VCS 新录制区分仅有 `GREEN` 标签、带普通属性和无属性的事务。Verdi 在原录制上验证了无参关系查询与命名属性组合，在新录制上验证了 `has_tag() && has_tag("GREEN")`。
- [ ] **对照 Verdi 的内置父子关系方向名称。** 本机 Verdi 表达式中试验 `parent-child_fr` 和 `parent_child_fr` 均未命中。Workbench 使用 SDK 返回的 `parent-child` 名称，方向已与 SDK 原生端点核对。自定义关系的方向后缀已在批次 394 完成对照。

验收在 `/tmp/ww-fsdb-relation-condition.RCFubJ`，包括 `desktop.json`、`native-predicates.json` 和双方截图。Verdi SDK Release 构建、扩展类型检查和构建均通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 394

- [x] **补齐事务表达式的 `$type`、`$time` 和 `is_unfinish()`。** 对照 Verdi T-2022.06-SP2 事务表的 Search by Attributes。两端以 `$type == "Transaction" && $time == 3ns` 命中 3 ns 开始、同 tick 结束的 `Other`，确认 `$time` 按开始时间判断。两端在同一 VCS 窗口录制中均用 `is_unfinish()` 命中 4 ns 开始的 `Open`。Workbench 的 `$endTime >= 0ns` 不会匹配这笔没有结束时间的事务。
- [x] **核对自定义关系方向。** 新增 VCS 录制含两组 `ud1` 关系。Verdi 和 Workbench 均用 `has_relation("ud1_to")` 定位到源流的主端，用 `has_relation("ud1_fr")` 定位到目标流的从端。内置父子关系名称的差异仍见批次 393。
- [ ] **继续核实 `$R` 的表达式语法。** Verdi 的搜索对话框在连续搜索期间持续显示初始选中事务的位置。试验的 `$beginTime > $R` 和 `payload == $R.payload` 均提示无效标识符。

验收在 `/tmp/ww-fsdb-selected-expression.nmqArQ`，含 `desktop.json`、新 VCS 录制以及 `veri`、`veri-window` 下的对照截图。Verdi SDK Release 构建、扩展类型检查和构建均通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 395

- [x] **事务属性表达式支持整数按位运算。** 支持 `&`、`|`、`^`、括号和比较，并允许比较两个字段，例如 `$endTime > $beginTime`。整数以任意精度计算。缺失或带 X/Z 的字段不会命中按位比较。回归覆盖第 53 位、括号、时间缩放和未知位。
- [x] **同一 VCS FSDB 的桌面对照。** Workbench 与 Verdi 运行同样的三个带属性掩码和标签的表达式，按位与命中 `Other`，按位或命中 `Linked B`，按位异或命中 `Linked A`。
- [ ] **继续核实索引和 `$R`。** 本机 Verdi 用 `payload[3:2] == 2'b10` 和 `payload[0] == 1'b1` 未命中。试验 `payload == $R["payload"]` 报无效标识符。

验收在 `/tmp/ww-fsdb-condition-operators.ZxYfhV`，含 Workbench 的 `desktop.json` 和 `veri-paired` 下的 Verdi 截图及操作记录。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 396

- [x] **事务条件支持按位取反。** `~` 保留 FSDB 确定位向量和定宽常量的位宽。Workbench 和 Verdi 在同一 VCS 录制上分别用取反后的低位掩码、32 位十六进制和有符号十进制命中 `Other`、`Linked B` 和 `Linked A`。回归覆盖 4、8、64 位和含 X 的输入。
- [x] **核实事务表的 `has_error()`。** VCS 原生期望值标记的查询见批次 397。
- [ ] **核实 Transaction and Protocol Analyzer 的 VIP 错误消息。** 手册将 `has_errors()` 用于期望字段不匹配和错误消息。本机 Verdi 的事务表拒绝了复数拼写，VIP 错误消息仍需独立录制对照。

验收在 `/tmp/ww-fsdb-condition-unary.d9stSz`，含 `desktop.json` 和双方截图。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 397

- [x] **事务表支持 `has_error()` 查询 VCS 录制的期望值标记。** 对照 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》的事务属性录制及事务表章节。新的 VCS FSDB 使用 `$fsdbTrans_add_attribute` 的 `+expect` 选项录制五笔事务。Verdi 和 Workbench 均用 `has_error()` 命中四笔带期望值的事务，覆盖实际值相等、不同和含 X 的情况。`!has_error()` 命中唯一一笔没有期望值的事务。
- [x] **按原生标记查询。** Workbench 复用 FSDB 标签查询读取 `__have_expect_val`。原生读者在明细上限设为 1 时仍能找到四个匹配的事务 ID。

验收在 `/tmp/ww-fsdb-expected-field.LijaBX`，含 `expected.sv`、`desktop.json`、`native.json` 和两端截图。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 398

- [x] **FSDB 事务条件支持时间差和整数算术。** 时间加减使用 FSDB 时基和精确的物理时间换算。整数支持 `+`、`-`、`/` 和 `%`，保持任意精度。除数为零时表达式没有可比较的结果。回归覆盖缺失结束时间、混合时间单位和超过 JavaScript 安全整数范围的输入。
- [x] **同一 VCS FSDB 的桌面对照。** Workbench 和 Verdi 均将 `$endTime - $beginTime == 3ns` 定位到 `First`，并在整数加减、除法和取余中命中对应的 `First`、`Second` 事务。本机 Verdi 在测试 `payload + 2 * 3 == 17` 时提示 `*` 不受支持。

验收在 `/tmp/ww-fsdb-condition-arithmetic.vozUTN`，含 Workbench 的 `desktop.json`、`veri` 和 `veri-confirmed` 下的 Verdi 截图与操作记录。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 399

- [x] **事务条件支持逻辑移位。** `<<` 和 `>>` 保留左操作数位宽，移出位丢弃，空位补零。移位量达到位宽时结果为零。回归覆盖 64 位操作数和超大移位量。
- [x] **同一 VCS FSDB 的桌面对照。** 两端都命中了 `payload << 2 == 28`、`payload >> 1 == 5`、32 位字段左移 32 位后为零，以及 `-8 >> 1 == 2147483644`。
- [ ] **继续核实位索引和切片。** 使用带标签限定的 `payload[2] == 1` 和 `payload[3:2] == 2` 在本机 Verdi 事务表均未命中。

验收在 `/tmp/ww-fsdb-condition-shift.XGbyMR`，含 `desktop.json`、Verdi 截图和操作记录。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 400

- [x] **事务表达式支持按位归约。** 支持一元 `&`、`|`、`^`、`~&`、`~|`、`~^` 和 `^~`。运算使用录制位宽，结果宽度为 1。含 X/Z 的向量中，已知的 0 可以确定归约与，已知的 1 可以确定归约或。无法确定的结果不参与数值比较。
- [x] **同一 VCS FSDB 的桌面对照。** Workbench 和 Verdi 对确定位向量使用全部七种写法时命中相同的事务。两端也验证了含 X 的向量中归约或可得 1、归约与可得 0，以及归约异或未命中数值比较。
- [ ] **继续核实位索引和切片。** 本批用字符串右值 `payload[2] == "1"` 和 `payload[3:2] == "10"` 重试，两项在本机 Verdi 事务表均未命中。手册中 `$R` 的描述出现在 Create Virtual Stream 一节，仍需用该入口核对。

验收在 `/tmp/ww-fsdb-relation-filter.hQXSk1`，含 `desktop.json`、Workbench 截图和 `veri`、`veri-negated`、`unknown/veri` 下的 Verdi 证据。类型检查和构建通过。Node 244 项、Chromium 41 项通过，分别有 355 和 9 项按夹具配置跳过。

### 长期对齐批次 401

- [x] **用事务条件创建具名虚拟流。** 在 FSDB 事务表的 Attribute expression 模式中选择 Create virtual stream。可以从当前表或整个录制筛选，结果在独立的事务表标签页中打开，保留原事务 ID。页内查找使用虚拟流的成员范围。
- [x] **在本机 Verdi T-2022.06-SP2 和 Workbench 中对照创建结果。** 对同一份五笔事务的 VCS FSDB 使用条件 `$label == "Linked B"` 创建 `VirtualStream1`。两端均显示一笔结果，Workbench 对应原事务 `Linked B · #7`。
- [x] **真实桌面大录制分页。** 在 10,051 笔 VCS 事务中匹配 250 笔，第二页显示第 201–250 笔，包含原事务 `Packet 10049 · #20098`。检查了回到第一页及在虚拟流内排除源录制中的 `Side`。
- [ ] **继续核对虚拟流选项。** 待验证 Verdi Create Virtual Stream 对选中事务引用 `$R` 的字段写法与缺失值行为。待实现任意多流选取、虚拟流图形轨道和项目保存恢复。

验收在 `/tmp/ww-fsdb-virtual-reference.cm87LD`，含两次 Workbench 桌面运行的 `desktop.json` 与 `dense/desktop.json`，以及 `veri-verified` 下的 Verdi 截图和操作记录。类型检查和构建通过。启用 VCS FSDB 夹具的最终 Node 回归通过 233 项，跳过 366 项。Chromium 完整复跑通过 41 项，跳过 9 项。前一轮有一项波形交互测试遇到 Tcl 解释器提前退出，完整复跑通过该项。

### 长期对齐批次 402

- [x] **从任意已选原生 FSDB 流创建虚拟流。** Create virtual stream 新增 Selected streams 范围，可从整个录制的流目录多选。表达式、起始时间排序和分页都使用所选源流的原始事务 ID。取消选择时不创建虚拟流。
- [x] **VCS FSDB 桌面对照。** 对同一份录制和同一条条件，Workbench 分别选择 `source`、`target`、两者时得到 2、3、5 笔事务。Verdi T-2022.06-SP2 使用 Selected Streams 选中 `source`，同样得到 `First` 和 `Second`。桌面同时复验了原有的 Open stream tabs。
- [ ] **核实手册所述的 `$R` 操作数。** 在 Verdi 图形轨道确认选中原事务 `First`（`objId 0`）后，从 Stream 菜单打开 Create Virtual Stream。本机版本把 `$label == $R.$label`、`payload == $R(payload)` 和独立操作数 `$R == 0` 中的 `$R` 都报为无效标识符。手册语义和发行版实际接受的入口或写法仍待确认。
- [ ] **虚拟流图形轨道与项目保存恢复。**

验收在 `/tmp/ww-fsdb-virtual-scope.m4HvCL`。Workbench 的 `desktop.json` 记录了成员 ID、取消和打开原生流标签页的验证。Verdi 截图和命令记录在 `verdi-scope`、`verdi-anchor`、`verdi-bare-attr` 和 `verdi-bare-only`。类型检查、构建及 `git diff --check` 通过。启用 VCS FSDB 夹具的 Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 403

- [x] **为虚拟流显示独立的事务时间轴。** 复用事务表的时间轴、范围、光标和选择联动。时间轴按虚拟流成员 ID 读取 FSDB 起止时间，包含跨过视窗起点的事务，并在对齐不到波形刻度时报告部分覆盖。
- [x] **密集窗口按虚拟流成员计数。** 支持通过密度条缩放或分页进入同 tick 的事务。用 10,051 笔的 VCS FSDB 测得筛选后在 tick 5 保留 700 笔，能从末页选中 `Packet 10049 · #20098`，源录制中的 `Side` 无法在虚拟流密度页中找到。
- [x] **在真实桌面验证图表联动。** 与批次 402 的 Verdi 截图对照，同一份录制中源流的虚拟轨道包含 `First` 和 `Second`。Workbench 在 `[2, 3)` 只显示跨过左边界的 `First`，双击可选中该事务。分别验证了事务时间轴与波形查看器的范围和光标双向同步。
- [ ] **继续补齐虚拟流工作区体验。** 当前每个虚拟流使用独立事务标签页。项目保存恢复和同一分析器并排显示多条流轨道仍待实现。选中事务引用 `$R` 仍需查证。

验收在 `/tmp/ww-fsdb-virtual-track.pd0H6H`，含 `small/desktop.json`、`dense/desktop.json` 和对应的桌面截图。Verdi 对照图位于 `/tmp/ww-fsdb-virtual-scope.m4HvCL/verdi-scope/result.png`。类型检查与构建通过。启用 VCS FSDB 夹具的 Node 回归通过 233 项，跳过 366 项。 Chromium 完整复跑通过 41 项，跳过 9 项。首轮有一项双行工具栏测试超时，该项单测和完整复跑均通过。

### 长期对齐批次 404

- [x] **将 FSDB 虚拟流保存到 `.waveproj` 并自动重建。** 保存名称、筛选表达式、源流或时间范围，附加 FSDB 按工程目录保存相对路径。重新打开工程时按当前录制求值并重建事务表和时间轴。保存的嵌套流保留全部上游条件，删除原标签对应的定义后仍可按这些条件恢复。
- [x] **保存、关闭、恢复与移动验证。** 在真实 VS Code 桌面使用 VCS FSDB 创建 `Sources` 和嵌套的 `Child`。重新打开工程后分别恢复原事务 ID `0, 6` 和 `0`，恢复的时间轴显示对应成员。删除 `Sources` 后把项目和两份录制复制到新目录，新 VS Code 实例从相对路径加载 `alternate.fsdb`，自动恢复 `Child` 中的 `First · #0`。
- [x] **修复隐藏标签页的时间轴恢复。** 桌面复现了 Webview 隐藏期间错过时间轴刷新消息的问题。切回事务标签时现在使用扩展端最新状态渲染，已验证包含命中事务的轨道。
- [ ] **继续核查 Verdi 原生流保存与多轨工作流。** Verdi T-2022.06-SP2 手册 Save Streams 一节说明 `.rc` 会记录路径、缩放、范围和流列表，虚拟流表达式通过 Create Virtual Stream 对话框的 Save 或 Append 写入列表文件。本批交付 Workbench 工程内保存与恢复。Verdi 列表互操作、单分析器内多轨以及 `$R` 仍需继续对照。

验收在 `/tmp/ww-fsdb-virtual-project.DZt6iZ`，含 `desktop.json`、`restored.png`、`relocated/desktop.json` 和 `relocated/relocated.png`。类型检查、构建及 `git diff --check` 通过。启用 VCS FSDB 夹具的 Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 405

- [x] **虚拟流表达式支持 Verdi `.lst` 互操作。** 事务表可以从列表选择一条具名表达式，确认名称和来源范围后创建虚拟流。虚拟流标签可导出当前流的名称和表达式。嵌套条件用带括号的逻辑与保留求值顺序。Verdi 列表格式保存名称和表达式，录制与来源范围在导入时选择。
- [x] **同一 VCS FSDB 的双向桌面对照。** 本机 Verdi 通过 Create Virtual Stream 的 Save 导出 `exp1`。Workbench 读入该文件，选中 `First · #0`，并重导出逐字节相同的文件。Verdi 通过 Append 读入 Workbench 导出的 `Nested Result`，在历史列表双击应用后创建虚拟流。两边的嵌套条件均只命中 `First`。
- [ ] **继续核查同一分析器多轨和 `$R`。**

验收在 `/tmp/ww-fsdb-virtual-list.rzK3m4`，含 `desktop.json`、`workbench.png`、`vendor-export/native.lst`、`round-trip.lst`、`nested.lst`，以及 `vendor-run/result.png` 和 Verdi 命令记录。类型检查、构建及 `git diff --check` 通过。Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 406

- [x] **同一事务时间轴显示多条 FSDB 流。** Choose stream tracks 可添加或移除当前录制的原生流和具名虚拟流。各轨道共享缩放范围和光标，双击从对应轨道选中表中的原事务。密度条按所属轨道计数、缩放和分页。
- [x] **同一份 VCS FSDB 对照。** Verdi T-2022.06-SP2 和 Workbench 都在同一个分析器显示两条原生流和一条只含 `First` 的虚拟流，成员数分别为 2、3、1。Workbench 桌面验证从不同轨道选中原事务 ID `1`、`0`、`6`，以及调整共享范围和移除轨道。
- [x] **验证密集轨道隔离和分页。** 同 tick 录制中，原生事务轨道显示 10,050 笔，虚拟轨道显示 700 笔，旁路轨道显示 1 笔。从虚拟轨道的密度条缩放到 tick 5，随后从末页选中 `Packet 10049 · #20098`。
- [ ] **多轨显示配置的工程保存、轨道顺序和 `$R` 用法继续核对。**

验收位于 `/tmp/ww-fsdb-multi-track.x0g2WT`，含 `small/shared-timeline.png`、`dense/dense-tracks.png`、两份 `desktop.json`，以及 `vendor/result.png` 和 Verdi 操作记录。类型检查、构建及 `git diff --check` 通过。Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 407

- [x] **保存和恢复事务轨道顺序。** 分析器用上下按钮调整原生流和虚拟流的顺序。按录制保存轨道引用和顺序到 `.waveproj`，项目打开时恢复对应的分析器。附加 FSDB 路径随工程按相对路径保存。
- [x] **真实 VCS FSDB 桌面验收。** 将 `Only First` 移到两条原生流之前，保存并关闭全部编辑器。重开工程后，三轨顺序一致，虚拟轨道与目标流分别显示 1 笔和 3 笔。取消目标流并再次保存、重开后，布局只保留前两轨。
- [x] **核实本机 Verdi Save Streams 的实际结果。** Verdi T-2022.06-SP2 生成的 `.rc` 包含两条原生流的顺序和虚拟流的名称引用。新 Verdi 进程从 `.rc` 恢复了两条原生流。虚拟流表达式可从上一批验证过的 `.lst` 重新载入。
- [ ] **继续核查 Verdi 原生 `.rc` 互操作和 `$R` 语义。**

验收位于 `/tmp/ww-fsdb-track-layout.kEGffN`，含 `desktop.json`、`restored-layout.png`、`vendor-rc/tracked.rc` 以及 `vendor-restore/restored.png` 和 Verdi 操作命令。类型检查、构建及 `git diff --check` 通过。Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 408

- [x] **Verdi 事务会话 `.rc` 双向互操作。** FSDB 事务分析器支持导入与导出 `[pabWin]` 会话。导入核对当前 FSDB，恢复原生流顺序、虚拟流名称引用、范围和光标。时间按波形刻度取整并裁剪到有效范围。虚拟流定义沿用 `.lst` 互操作。当前验收使用 `timeMultiplier = 1`。
- [x] **真实桌面验证导入。** Workbench 从 Verdi 文件依次恢复 `source`、`target` 和已定义的 `VirtualStream1`，虚拟轨道显示 1 笔事务。独立验证读入 Verdi 密集录制产生的续行与分层流路径，以及超过 JavaScript 安全整数范围的时间往返。
- [x] **真实 Verdi 进程验证导出。** Workbench 导出 `target`、`source`、虚拟流名称，范围设为 2–6 ns，光标为 4 ns。新 Verdi 进程恢复两条原生流的顺序和 4 ns 光标，重新保存时范围为 1.993886–5.996002 ns。此差异来自 Verdi 恢复时的视图坐标取整。
- [ ] **继续核对 Verdi 的其他时间倍率及虚拟流筛选中的 `$R`。**

验收位于 `/tmp/ww-fsdb-track-rc.MK6Uh2`，含 `small/desktop.json`、`small/exported.rc`、`vendor-final/restored.png`、`vendor-final/resaved.rc` 和 `codec.log`。类型检查、构建及 `git diff --check` 通过。Node 回归通过 233 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 409

- [x] **导入 Verdi 事务会话的时间倍率。** 按会话的时间单位和正十进制倍率换算范围与光标，再按当前波形刻度取整。计算保留整数精度，覆盖超过 JavaScript 安全整数范围的 tick。
- [x] **使用本机 Verdi 实际保存的会话验收。** 同一份 VCS FSDB 分别设置为 2 ns、0.5 ns 和 125 ps。Verdi 文件中的光标数值分别为 2、8 和 32。Workbench 桌面导入三份文件后都恢复到 4 ns 光标，按 1 ns 波形刻度显示 1–6 ns 范围。
- [x] **处理 Verdi 保存的越界视窗。** 125 µs 样本写出的范围落在这份 8 ns 录制之外。新 Verdi 进程重开时重置了视窗起点。Workbench 保留已有视窗，导入有效光标和轨道，并给出具体状态。
- [ ] **继续核查虚拟流表达式中选中事务引用 `$R` 的用法。**

验收位于 `/tmp/ww-fsdb-track-units.S4GGRT`，含各时间单位下由 Verdi 保存的 `resaved.rc`、`restore-us-fit/restored.png` 及 `desktop/desktop.json` 和截图。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 410

- [x] **从选中的搜索结果创建 FSDB 虚拟流。** 查找支持多选与跨页保留勾选。工程保存选中的原始事务 ID 和录制的 SHA-256。重新打开工程时校验录制内容，再恢复事务表和时间轴。
- [x] **同一份 VCS FSDB 桌面对照。** 本机 Verdi 通过 Search results 的右键菜单创建包含 `First` 和 `Second` 的虚拟流。Workbench 在相同录制中勾选并保存原事务 ID `0` 和 `6`，排除了同一表达式命中的 `Other · #3`，重开工程后仍显示这两笔。
- [x] **跨页选择和录制替换。** 在真实 VCS 密集录制的 250 笔命中中，从两页分别勾选 `#19600` 和 `#20098`。重开工程后仍只保留这两笔。用另一份 FSDB 替换工程引用路径处的录制，Workbench 拒绝将原事务 ID 应用到新文件。
- [ ] **继续核实 `$R`。** 在 Verdi 的 Search results 中选中 `First` 后，通过 Stream 菜单打开 Create Virtual Stream，`$label == $R` 仍报无效标识符。表达式语义仍待核实。

验收位于 `/tmp/ww-fsdb-virtual-results.bmeBGu`，含 `desktop`、`dense` 和 `replaced` 的验收结果，以及 `vendor-both/created.png`、`vendor-reference/result.png` 和 Verdi 操作命令。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 411

- [x] **从选中事务生成 Quick Filter 条件。** Workbench 支持多选流名、标签、起止时间、类型和可比较属性，把条件填入事务表的表达式栏。用户可编辑条件，再使用现有查找或 Create virtual stream 操作。
- [x] **同一份 VCS FSDB 的桌面对照。** 在本机 Verdi 选中 `First`，勾选 `$stream` 和 `$label`，将 Quick Filter 生成的表达式导入 Create Virtual Stream。Workbench 从同一事务和字段生成等价条件，两边均只纳入 `First`。
- [x] **验证 Verdi 流路径拼法。** 在表达式比较中接受 Verdi 的斜线流路径和 FSDB 读者的点分流路径。其他字符串属性按原值比较。另检查了含引号的标签、超过 JavaScript 安全整数的时间、已知及四态向量和标签存在条件。
- [ ] **待核查 Quick Filter 的原位图形筛选和 `$R`。** 本批完成从选中事务生成表达式并进入搜索或虚拟流的操作。

验收位于 `/tmp/ww-fsdb-quick-filter.x1xOxR`，含 `desktop/desktop.json`、`condition-checks.log`、`vendor-condition/generated.png` 和 `vendor-final` 下的 Verdi 命令及截图。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 412

- [x] **在已有事务轨道上应用 Quick Filter。** 表达式模式的 Filter tracks 将当前条件应用到选中的原生流、虚拟流或事务总览轨道。活动筛选显示在对应轨道上，Clear track filters 恢复轨道内容。
- [x] **同一份 VCS FSDB 的桌面对照。** Verdi 使用 Quick Filter 在 `source` 轨道筛出 `First`，清除后恢复两笔事务。Workbench 对 `source` 和 `Source pair` 同时应用相同条件，两个轨道均从 2 笔变为 1 笔，清除后恢复到 2 笔。未选中的 `target` 在此过程中始终显示 3 笔。
- [x] **密集录制中的筛选与定位。** 从同 tick 的 10,050 笔事务筛出 700 笔，密度条按筛选结果计数。双击可缩放到 tick 5，从末页选中 `Packet 10049 · #20098`。清除后恢复 10,050 笔。
- [ ] **继续核查 Verdi Filter/Colorize 的原位着色及 `$R` 表达式。**

验收位于 `/tmp/ww-fsdb-track-filter.51lduv`，含 `small/desktop.json`、`dense/desktop.json`、对应的 VS Code 截图以及 `vendor-fit` 的 Verdi 操作记录和截图。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 413

- [x] **在已有 FSDB 事务轨道上按条件着色。** 表达式模式的 Colorize tracks 可选择目标轨道和 RGB 颜色。匹配事务显示高亮，全部可见事务继续参与点击定位和密度分页。Clear track colors 恢复默认颜色。筛选生效时，着色显示两种条件的交集。
- [x] **同一份 VCS FSDB 的桌面对照。** Verdi Filter/Colorize 和 Workbench 都只为 `First` 着色，`Second` 仍显示。Workbench 对比画布像素，验证颜色不同，并从同一轨道双击选中两笔原事务。另验证筛选交集及清除筛选后恢复着色。
- [x] **密集轨道验收。** 同 tick 轨道的 10,050 笔事务中着色 700 笔，保留完整计数。双击密度条后可从分页列表选中未着色的 `Packet 0 · #0`。
- [ ] **继续核查多规则着色和 `$R`。** 本批实现每轨一条着色规则，后续需核对多条规则重叠时的优先级和着色规则的保存。

验收位于 `/tmp/ww-fsdb-track-color.zdNmoe`，含两份桌面 `desktop.json`、VS Code 截图，以及 `vendor-final` 的 Verdi 操作记录、着色和清除截图。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 414

- [x] **每轨应用多条着色规则。** 当多条规则命中同一事务，最后一条匹配规则决定颜色，状态按事务 ID 去重。重新应用已有表达式可更新颜色并保留顺序。轨道筛选限制可见集合，清除筛选后恢复全部规则覆盖。
- [x] **同一份 VCS FSDB 的桌面对照。** Verdi T-2022.06-SP2 第一条规则命中 `First`，第二条命中 `First` 和 `Second`。交换两条规则的颜色后，两个事务的像素颜色均随末条规则变化。Workbench 验证了相同优先级，两个事务仍能按原 ID `0`、`6` 定位。
- [x] **密度桶展示多色。** 同 tick 的 10,050 笔录制中，两条规则分别命中 700 笔及其中的 400 笔。画布同一桶显示两种着色，状态计为 700 笔，缩放后仍可分页定位未着色的 `Packet 0 · #0`。
- [x] **核查 Verdi 原生会话的共用着色规则。** `colored.rc` 保存了按索引配对的 `commonFilterColorExprN` 与 `commonFilterColorCodesN`。用新 Verdi 进程恢复后，两条规则及其顺序保留，`First` 和 `Second` 的着色像素都与保存前一致。
- [ ] **实现规则保存和管理。** Workbench 当前规则存于面板。待接入工程和 Verdi 会话，核对条件文件，以及验证单条规则移除和 `$R`。

验收位于 `/tmp/ww-fsdb-track-multicolor.k4aod4`，含 Verdi 命令、画布截图和 `verdi-colors.txt`，以及小型与密集录制的 VS Code `desktop.json`。桌面使用当前构建的本地 FSDB 后端，开发目录里的旧 `bin/wave-backend` 对事务查询返回 `Unknown method`。类型检查、构建及 `git diff --check` 通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 415

- [x] **在波形工程中保存事务轨道条件。** 每份 FSDB 的主时间轴保存总览、原生流和虚拟流轨道的筛选与有序着色规则。现有只包含轨道清单的工程仍可读取。恢复时重新对关联录制计算成员，全部解析成功后再应用布局。
- [x] **单条规则移除与重开。** 在同一 VCS FSDB 的 VS Code 桌面中保存 `source` 的筛选和两条着色规则。重开后核对颜色和规则顺序，逐条移除，并验证保留的筛选可再次恢复。清除筛选和规则后重开，轨道恢复默认呈现。
- [x] **单独保存总览条件。** 无附加轨道时可保存和恢复总览的着色，清除后工程移除空的布局记录。
- [ ] **继续核对 Verdi 会话交换。** 已验证 Verdi 恢复共用着色规则。Workbench 已实现工程持久化。待验证原生逐轨字段、颜色代码映射和条件文件，并据此实现会话互导。独立打开的原生或虚拟流面板仍使用当前面板的条件。

验收位于 `/tmp/ww-fsdb-track-multicolor.k4aod4/persist-final` 和 `/tmp/ww-fsdb-track-multicolor.k4aod4/persist-overview`。类型检查和构建通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 416

- [x] **互导 Verdi 会话的共用筛选和着色规则。** Workbench 按原索引导入着色条件，并将共用条件应用到会话中的每条轨道。导出各轨共用的筛选和有序着色规则。自定义 RGB 导出到最近的 Verdi 调色板颜色，同时提示发生了映射。
- [x] **同一份 VCS FSDB 的桌面双向验证。** Workbench 导入 Verdi 保存的两条着色规则，`First` 和 `Second` 的画布像素均为 RGB 165/91/91。Workbench 导出的 `.rc` 在新 Verdi 进程中恢复，颜色与优先级一致，重存后颜色代码仍为 `12`、`10`。另验证从真实 Verdi 录制导入共用筛选，`source` 剩一笔，`target` 无匹配。
- [x] **核查本机逐轨会话样本。** 将 `Apply Filter/Colorization for All Streams` 设为关闭，分别用 GUI 和 Tcl 保存含两条轨道的样本，输出仍使用 `commonFilterExpression` 和 `commonFilterColorExprN` 字段。Workbench 导出保留共用条件，并提示逐轨差异继续由 `.waveproj` 保存。
- [ ] **继续核对 Verdi 条件列表的着色属性和 `$R`。** 当前会话互导支持已实测的共用条件格式。逐轨的原生会话表示仍待核实。

验收位于 `/tmp/ww-fsdb-track-multicolor.k4aod4`，含 `rc-desktop/desktop.json`、`vendor-workbench-export/restored.rc` 和截图、`vendor-per-gui/per-gui.rc` 以及 `vendor-all-colors/colors.tsv`。类型检查、构建与空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。桌面使用当前本地构建的 FSDB 后端。

### 长期对齐批次 417

- [x] **互操作 Verdi 着色条件列表。** 本机 Colorize 的 Save 生成 `[EV_EXPR_COLOR_LIST]`，每条记录包含启用状态、名称、表达式与符号颜色。Workbench 可对选中的轨道导入或追加规则，从指定轨道导出列表，并保存每条规则的启用状态和顺序。自定义颜色导出时使用最近的 Verdi 调色板颜色，并在界面提示。
- [x] **用真实 VCS FSDB 和保存列表做双向验证。** Verdi 输出一条禁用红色规则与一条启用青色规则。Workbench 在 `source` 轨道导入后以青色着色 `First` 和 `Second`，导出与原文件逐字节一致。Verdi 在已有规则后追加这份导出，重存后名称、颜色、状态与顺序仍保留。两边验证了 Append 从文件追加到当前列表的语义。
- [x] **独立切换和工程恢复。** 启用红色规则后，最后匹配的青色规则仍优先。再禁用青色规则，画布只为 `First` 显示红色。保存并重开工程后保持该状态。
- [ ] **继续核对普通表达式列表的历史管理和选中事务引用 `$R`。** 普通条件与着色条件使用不同的 Verdi 文件段。逐轨的原生会话格式仍待核实。

验收位于 `/tmp/ww-verdi-color-list.tcAqar`，含 Verdi 原生 `native-palette/mixed.lst`、`native-append-confirm/history.lst` 及 Workbench 的 `desktop/desktop.json`、导出文件和截图。类型检查、构建及空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 418

- [x] **普通条件历史。** 事务面板可将当前表达式加入历史，从文件追加条件，按行载入表达式、编辑名称与表达式、删除条目，并把整份历史保存为 Verdi `[EV_EXPR_LIST]`。单个条件可继续独立写入或读取文件。
- [x] **核查追加方向与顺序。** 同一两条规则文件在 Verdi 与 Workbench 各追加两次，得到相同的四条规则，保留重复名称和原顺序。Workbench 从历史载入 `Second` 并通过查找定位原事务 `#6`。
- [x] **用本机 Verdi 复读 Workbench 导出。** 在 Workbench 新增一条规则，修改名称及表达式并删除一条同名历史记录。新启动的 Verdi 载入导出文件后重新保存，结果逐字节一致。
- [ ] **继续核对选中事务引用 `$R` 和逐轨原生会话格式。** 当前普通条件历史保存在面板中，关闭面板前可保存为可复用的 `.lst` 文件。

验收位于 `/tmp/ww-verdi-expr-history.I3Gjnu`，含 `native/appended.lst`、`desktop/exact.lst`、`desktop/edited.lst`、`native-roundtrip/restored.lst`、桌面截图及日志。类型检查、构建及空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 419

- [x] **用选中事务的值构造 Workbench 条件。** `$R.<字段>` 支持事务标签、流名、起止时间、类型和可比较属性。执行时将引用展开为字面量，连续查找保留原参考值，筛选、着色、虚拟流和条件文件可复用同一具体表达式。引用缺失字段或未选择事务时给出明确反馈。
- [x] **在同一份真实 VCS FSDB 上验证搜索和保存。** 以 `First · #0` 为参考，按 1 ns 的开始时间定位 `Second · #6`，再次查找仍追踪同一条件。按参考标签创建虚拟流，保存并重开后只含 `First`。另核查轨道筛选、着色和条件列表导出，以及任意精度时间、引号、负数和四态属性的展开。
- [x] **用本机 Verdi 核对展开后的表达式。** Verdi 在同一录制中显示参考为 `source, 1ns`，用展开后的标签和开始时间条件也选中 `Second`。
- [ ] **继续核对 Verdi 的原生 `$R` 语法。** Verdi 表格搜索有参考位置提示。试过的直接比较、括号字段及点分字段引用报无效标识符。图形轨道选中 `#0` 后打开 Create Virtual Stream，该对话框只显示时间单位。Workbench 的字段展开已验收，Verdi 原生表达式仍待确认。

验收位于 `/tmp/ww-verdi-selected-ref.tOVUlh`，含 `table/result.png`、`native-positive/verified.png`、`desktop/desktop.json` 和 `desktop-conditions/desktop.json`。类型检查、构建及空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 420

- [x] **确认 Verdi 原生逐轨会话字段。** 在当前 Verdi 窗口通过 `pabSetPreference -applyFilterColorization off` 显式关闭共用条件后，`.rc` 包含 `filterExpr_*`、`filterColorExpr_*` 和受影响的列清单。新进程在打开该选项时重存未保留逐轨条件，在关闭后恢复并重存则保留。另生成启用 Full Stream Name 的嵌套流样本。
- [x] **逐轨条件双向交换。** Workbench 导入 `source` 和 `target` 的不同过滤器和着色规则，并重新导出为 Verdi 原生逐轨字段。新 Verdi 进程显式关闭共用条件后载入和重存，两个过滤器、两条有序 `source` 颜色和一条 `target` 颜色均保持。Workbench 重导入也恢复两个轨道。
- [x] **核对含空格的虚拟流名。** 本机 Verdi 拒绝创建名为 `My Stream` 的虚拟流。Workbench 工程仍可保存这种名称，逐轨 `.rc` 导出遇到此类列名时会给出具体提示。
- [ ] **核对更多逐轨会话细节。** 对包含多条显示子行条件的列或无法唯一映射的列，导入会保留轨道布局、跳过这些条件并显示提示。后续需补齐拆分子行的映射。禁用规则和规则名称仍可用 Workbench 工程或着色规则列表保存。

验收位于 `/tmp/ww-verdi-per-track-session.rvFzMP`，含 Verdi 原生 `native-multi/tracked.rc`、`native-full-name/tracked.rc`、Workbench `desktop/exported.rc` 及 Verdi 重存的 `vendor-workbench-restore/restored.rc`。类型检查、构建与空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 421

- [x] **恢复重叠事务的 Verdi 显示子行。** 新录制含 8 笔事务，Verdi 将它们分到四行。Workbench 依据完整流的时间先分行，再执行逐行筛选和着色。普通事务结束时释放该行，零时长事务占用发生的 tick。同一 tick 的 10,050 笔零时长事务分配也通过了算法检查。
- [x] **验证原生会话和工程往返。** Workbench 载入第一、第二、第四显示行的独立颜色，并在第四行只保留 `E`。第一、第二行分别显示 3 笔与 2 笔。重新打开工程保留子行和规则。Verdi 载入 Workbench 导出的 `.rc` 后保留三个颜色和第四行筛选，重存内容按显示行分组一致。
- [ ] **扩展事务子行操作。** 导入多子行时，Workbench 单独显示有条件的子行，并用整流总览保留其余事务。仍需提供主动展开全部显示子行的操作，并核对消息类型分行、父子流展开及整流条件与单行条件并存的导出语义。

验收位于 `/tmp/ww-verdi-display-rows.ErsrFg`，含 VCS 录制 `rows.fsdb`、Verdi 原生 `native-conditions/conditions.rc`、Workbench `desktop-final/desktop.json` 与 `native-roundtrip/restored.rc`、双方截图。VCS 仿真完成，编译后处理工具 `cfs_ident_exec` 在该环境下报段错误。类型检查、构建和空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 422

- [x] **主动展开和折叠事务子行。** Workbench 原生和虚拟事务轨道都可展开子行并保留整流总览。每条子行仍可独立筛选、着色和定位事务。折叠保留已添加的行和规则，保存工程后可恢复折叠状态。
- [x] **同一 VCS 录制的桌面验收。** Workbench 展开 `flow` 得到 Verdi 已核对的四行，事务数分别为 3、2、1、2。给第 3 行加筛选和着色后双击定位到 `C · #2`。重开折叠的工程并显示已添加的行后，原规则仍生效。单独验证了含 `A`、`B`、`C` 的虚拟流可展开三行，第 2 行可定位到 `B · #1`。
- [x] **验证密集录制的子行访问。** 同一 tick 的 10,050 笔事务可按起始行分批展开，每次最多添加 32 行。录制中从第 10,040 行展开到第 10,050 行，并从最后一行定位到 `Packet 10049 · #20098`。折叠后整流总览仍显示 10,050 笔。
- [ ] **继续核对 Verdi 按消息类型分行和父子流展开。** 整流条件与逐子行条件并存时的会话导出语义仍待核对。

验收位于 `/tmp/ww-verdi-expand-rows.XToygC`，含 `desktop/desktop.json`、`virtual/desktop.json`、`dense/desktop.json`、两份 VCS FSDB 及桌面截图。类型检查、构建与空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 423

- [x] **按 Verdi 的消息设置展开事务行。** VCS 录制表明，开启 `Split Message Type` 后，Transaction 和 Group 使用上方显示行，Message 和 Action 共用下方的显示行。同 tick 的消息和动作分别占用各自的一行。Workbench 提供独立的消息分行入口，并在工程中保存行的分配方式和相应规则。
- [x] **桌面与原生会话双向验证。** 在含 10 笔记录的 VCS FSDB 中，两端得到 6 行，每行依次包含 3、1、1、3、1、1 笔。Workbench 导入 Verdi 的第 4 行筛选和第 4、5 行颜色，重开工程后恢复。Verdi 开启消息分行后读取 Workbench 的导出并重存，保留相同的列索引与规则。
- [x] **核实会话的消息布局来源。** 一份可分别以两种布局呈现的测试录制在 Verdi 中保存得到相同的 `.rc`。Workbench 在导入含混合类型逐行规则的会话时请用户选定原布局，导出分行规则时提示对应 Verdi 设置。
- [ ] **继续核对父子流展开和组合导出。** 两种布局的子行规则可同时保存在 Workbench 工程。Verdi `.rc` 的子行索引依赖当前统一的布局设置。

验收位于 `/tmp/ww-verdi-message-rows.K9knGn`，含 `cluster/rows.fsdb`、Verdi 的 `cluster/split/view.png` 与 `cluster/roundtrip/restored.rc`、Workbench 的 `desktop/desktop.json` 及截图。类型检查、构建与空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 424

- [x] **按事务关系添加整条流。** Workbench 时间轴新增 Add related streams，可按选中事务添加直接父流、子流、前驱流或后继流。已存在的轨道可直接高亮，新轨道放在当前事务所属流之后。新增轨道随波形工程保存，高亮可从面板清除。
- [x] **用同一份 VCS FSDB 对照 Verdi。** 本机 Verdi 默认 Unfold Mode 下从层次树加入 `traffic` 时，面板只显示 `traffic`。显式添加 `Request #2` 的子流后，`stages` 同时显示有关的 `Execute #3` 与无关的 `Unrelated #0`，只有直接端点 `Execute #3` 获得关系高亮。选中 `Execute #3` 添加父流时，Verdi 把 `traffic` 放在 `stages` 下方，Workbench 按该顺序插入。Verdi 中还验证了 `Request #2` 与同流 `Response #8` 的前驱和后继方向。
- [x] **验证 Workbench 桌面操作和工程重开。** 像素检查只在 `Execute #3` 的边界发现子关系高亮变化。选中 `Execute #3` 后再添加子流可载入 `logs` 中的 `Commit #4`。桌面覆盖了父、子、前驱、后继、无匹配、清除高亮、已有流复用及轨道顺序保存。
- [ ] **继续核对层次展开和高亮选项。** 需用含录制层次的事务验证 Unfold Mode 的自动展开，并核对 Verdi 的已有流重排确认和多种关系高亮并存。Workbench 当前保留已有轨道的位置，一次展示所选的一种关系。整流与显示子行条件并存的原生会话导出也仍待核对。

验收位于 `/tmp/ww-verdi-child-streams.uICq1B`，含 `navigator.fsdb`、Verdi 的 `native/children.png`、`native-parent/parent.png` 及前驱和后继截图，以及 Workbench 的 `desktop/desktop.json`、`desktop/child.png` 和保存后的 `desktop/compare.waveproj`。类型检查、构建与空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 425

- [x] **已有关系流的重排确认。** 本机 Verdi 从 `stages, logs, traffic` 出发，选中 `traffic` 的 Request 并添加已有子流。取消保留原顺序，确认得到 `logs, traffic, stages`。Workbench 复现相同的取消和确认结果，并在工程重开后保留轨道顺序。
- [x] **按当前事务高亮多种关系。** Workbench 支持选择直接父、子、前驱、后继、兄弟、所有祖先及所有后代。加载已有的三层录制后，选择 Request 可同时高亮 Execute 和再下一层的 Commit。添加后继关系后还可高亮 Response。切换到 Execute 后，画面更新为该事务的祖先和后代。直接添加关系流后的高亮选项可在当前面板组合，也可一键清除。
- [x] **录制并验证兄弟关系与多层祖先。** 新 VCS FSDB 让 Execute 和 Observe 共用 Request 作为父事务。Verdi 选择 Siblings 后只高亮 Observe。Workbench 将高亮选项设为 Siblings 后也只高亮 Observe，另验证了 Commit 的两级祖先及 Request 的跨流后代。像素检查覆盖普通事务和零时长事务的端点。
- [ ] **继续核对 Verdi 的关系类别和层次展开。** Verdi 本机从 Siblings 切到 All Ancestors，再切到 All Descendants 时，上一个显式选项会取消。Workbench 用一个多选入口，可设置单类或组合。Verdi 的用户自定义关系、前驱和后继链的高亮范围、录制内事务层次的 Unfold Mode，以及整流与显示子行条件并存的会话导出仍待核对。

验收位于 `/tmp/ww-verdi-relation-highlights.9bqc04`，含 Verdi 的 `native/cancelled.png`、`native/moved.png` 和 `sibling/native/sibling-highlight.png`，Workbench 的 `desktop/desktop.json` 和 `sibling/desktop/desktop.json`，以及新 VCS 录制 `sibling/navigator.fsdb`。类型检查、构建及空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 426

- [x] **自定义关系按名称和方向高亮。** 新 VCS FSDB 录制 `custom_flow` 和 `aux_match`。本机 Verdi 的 `custom_flow_fr` 从 Gamma 高亮直接来源 Alpha，`custom_flow_to` 从 Gamma 高亮直接去向 Delta。Workbench 提供 From 和 To 选项，按原始关系名匹配，并支持同时选择两个方向。桌面切到 `From aux_match` 时高亮来源 Beta。
- [x] **从录制目录读取关系名。** Native FSDB 的流目录查询同时返回文件级关系名。实测查询返回两个自定义名称，访问事务数为 0。时间轴打开高亮选择器时即可列出关系名，无需先选中带该关系的事务。
- [x] **核对前驱后继的直接与递归范围。** Verdi 对 `Alpha → Beta → Gamma` 的显式 Successors 高亮只到 Beta。Gamma 的显式 Predecessor 高亮也只到 Beta。启用 All Descendants 后，从 Alpha 高亮 Beta 与 Gamma。Workbench 将时间关系纳入祖先和后代遍历，保留显式前驱和后继的直接范围。桌面还验证了多级祖先、自定义关系双向组合和切换事务后的更新。
- [ ] **继续核对混合关系遍历和层次展开。** 仍需对照一条同时经过父子与时间关系的路径，以及 Group 成员和注释边在祖先与后代模式下的规则。录制内事务层次的 Unfold Mode 和整流与显示子行条件并存的会话导出仍待核对。

验收位于 `/tmp/ww-verdi-custom-relations.ag1Boq`，含 VCS 录制 `navigator.fsdb`、Verdi 的 `native/compare` 与 `native/recursive` 截图和 Tcl 命令日志，以及 Workbench 的 `desktop/desktop.json`、`desktop/to-gamma.png` 和 `desktop/from-alpha.png`。类型检查、扩展与 Verdi SDK 原生构建及空白检查通过。Node 通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 427

- [x] **修正混合关系高亮越界。** 在 VCS 录制的 `Outer → Inner → Follow` 链中，第一条是父子关系，第二条是时间关系。选中 Outer 或 Follow 时，两端都只高亮 Inner。选中 Inner 时，两端同时高亮 Outer 和 Follow。Workbench 分别沿父子链和时间链递归，再汇总端点，避免跨关系继续遍历。
- [x] **核对 Group 成员和注释边。** 同一录制包含 Group `Gather` 的 Message 与 Action 成员，以及 Message `Note` 到 `Follow` 的注释关系。Verdi 和 Workbench 的祖先与后代高亮均跳过这些边。FSDB 读取结果保留全部五条关系，Workbench 桌面像素检查覆盖六个选中事务。
- [x] **复现 Verdi 的同流层次展开。** 第二份 VCS 录制含同流的 Parent、Child、Grandchild，另有与它们重叠的 Independent。新 Verdi 进程默认展开后，自上而下显示 Parent、Independent、Child、Grandchild。显式设置 `pabSetPreference -unfold off` 后，另一个新进程只显示一行。两个会话的 `selectedStreamRows` 分别为 `0:1:2:3` 和 `0`。
- [ ] **实现并验收 Workbench 的同流层次分行。** 现有分行依据时间重叠。需用多根、同层重叠和不同成员时长的录制确认 Verdi 行分配规则，并核对自动展开、折叠和会话导出。

验收位于 `/tmp/ww-verdi-mixed-relations.zT7nd2`，含混合关系录制 `navigator.fsdb`、Verdi 的 `native/outer.png` 与 `native/follow.png`、Workbench 的 `desktop/desktop.json`，以及同流层次录制 `unfold/navigator.fsdb` 与展开、折叠截图。类型检查、构建及空白检查通过。Node 回归通过 235 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。两份 VCS 仿真均完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 428

- [x] **录制并核对多根、重叠和跨层复用。** 四份 VCS FSDB 在本机 Verdi 默认 Unfold 模式中打开。逐层增加短事务时，原有记录会换行。简单样本也复现了同一行分别容纳不同层级的 Nested 和 Later。
- [x] **补齐原生父事务 ID 查询。** 时间轴后端新增 `orderKey: "parents"`，以事务 ID 返回直接父 ID，支持按流查询。该路径只读父子关系，无需读取事务属性、调用栈或完整记录。验证覆盖单根、多根、多个父事务以及混合关系四种情况。详情上限设为 1 的测试仍返回所选流的全部父 ID 列，跨流父 ID 可见，其他关系类型保持独立。
- [ ] **实现同流层次分行与工程恢复。** 固定按树深度分行，以及仅按开始时间和空行复用的方案，都与至少一个 Verdi 样本冲突。需要继续验证行分配中的子树放置和复用次序，再将父 ID 查询接入展开操作，并核对 `.rc` 的显示行映射。

下表从上到下记录 Verdi 实际显示的行。同一对括号内的记录共用一行。

| FSDB 样本 | Verdi 分行 |
| --- | --- |
| 多根 | (Alpha, Gamma) / (Beta) / (Independent) / (A0, G0) / (A1) / (A10, A11) / (B0) |
| A0 增加子事务 A00 | (Alpha, Gamma) / (Beta) / (Independent) / (A0) / (A1) / (A10, A11, G0) / (A00) / (B0) |
| A10 增加子事务 A100 | (Alpha, Gamma) / (Beta) / (Independent) / (A0) / (A1) / (B0) / (A10) / (A00) / (A100, A11, G0) |
| 单根跨层复用 | (Root) / (Earlier) / (Nested, Later) |

验收位于 `/tmp/ww-verdi-hierarchy-rows.G9zSz8`，含各样本的 FSDB、Verdi 截图及会话文件，后端断言记录见 `parents.json` 和 `multiparent/parents.json`。原生 SDK 构建、扩展类型检查、构建和空白检查通过。Node 回归通过 236 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 429

- [x] **在 Workbench 时间轴展开同流事务层次。** 新入口从 FSDB 读取流内直接父事务，先排根事务，再将子事务排在所有流内父事务的下方。支持同一行的时间复用、批量展开、折叠，以及保存和恢复工程。
- [x] **对照同父事务的行复用并验收桌面操作。** 四组新 VCS 样本覆盖两个子事务分别带后代、仅较早或较晚的子事务带后代、两个子事务均为叶节点。四组样本和上一批的两组多根样本逐行一致。桌面在 11 笔事务的 FSDB 中核对了 8 行、跨间隔复用、双击定位、折叠和重开工程后的行恢复。
- [x] **验证密集分行和会话保护。** 同 tick 的 10,000 笔零时长子事务均获得独立行。Workbench waveform project 可保存层次行规则。含层次行规则的 Verdi `.rc` 导出显示行编号映射提示，避免条件应用到其他事务。
- [ ] **继续核对复杂分支的精确行序和会话互导。** 12 笔事务样本中两端均显示 9 行。Verdi 将 B0 放在 A10 之前，并让 A100、A11 与 G0 共行。Workbench 将 A10 放在 B0 之前，并让 A00、A11 与 G0 共行。该样本保留为后续对照。自动展开与 Verdi 会话行号映射仍待验收。

验收位于 `/tmp/ww-verdi-unfold-placement.8Is5LU`，含四组 VCS FSDB、Verdi 截图和会话、`row-comparison.json`、`desktop/desktop.json` 和 `dense.json`。类型检查、构建及空白检查通过。Node 通过 237 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 430

- [x] **新加入的原生流自动展开。** `waveWorkbench.unfoldTransactionStreams` 默认开启。通过选轨或按关系添加流时，Workbench 检测流内父子关系并展开首批层次行。仅有跨流边的流显示为整流轨道。关闭设置后，新轨道仍可手动展开。
- [x] **桌面验收自动和手动状态恢复。** 11 笔事务的流通过选轨自动展开 8 行，折叠并保存后重开工程仍保持折叠。关闭设置后从新工程添加该流保持单行。另用含跨流父事务的新 VCS 录波验证，添加仅有跨流边的 Source 时保留单行，并能通过 Source 的 Child 操作加入目标流及其 8 条层次行。
- [x] **隔离复杂分支对录制顺序的依赖。** 在 12 笔事务的对照样本中，B0 固定于 10 ns。A100 于 9 ns 开始或于 10 ns 先录制时，Verdi 将 B0 放在第 9 行。A100 于 10 ns 后录制或于 11 ns 开始时，B0 在第 6 行。四组中 A11 与 G0 均复用 A100 所在行。
- [ ] **继续核对复杂分支的精确行序和互导。** 自动展开已接入 Workbench 的层次分行。复杂分支仍有 Verdi 行序差异，层次行条件通过波形工程保存，Verdi `.rc` 的对应行号仍待验证。

验收位于 `/tmp/ww-verdi-unfold-automatic.4rBmPa`，含三组时序变体、`timing-comparison.json`、跨流录制 `link/navigator.fsdb` 及 Workbench 的 `desktop/desktop.json` 和截图。类型检查、构建和空白检查通过。Node 通过 237 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。四组 VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 431

- [x] **核对共用条件和逐行覆盖。** 本机 Verdi 从共用模式切到逐行模式后，将共用筛选与着色复制到全部四行。改变第 4 行的筛选时，该行原颜色保留。随后改变第 4 行的着色时，该行保存新的着色规则列表。另将两套字段放在同一份 `.rc` 中，分别在两种 Verdi 设置下恢复并重存，确认每次只读取当前模式对应的字段。
- [x] **实现整流与单行规则的会话互导。** Workbench 导出时根据该流的显示行数写入整流默认值，再分别应用单行的筛选和着色覆盖。8 笔事务样本的 4 行中，前 3 行使用整流条件，第 4 行使用自己的筛选和着色。Workbench 重导入并显示所有规则。本机 Verdi 以逐行模式加载后重存，条件字段与在 Verdi 内直接操作得到的文件一致。
- [x] **处理同时含两套条件的会话文件。** Workbench 导入这种文件时可选择共用或逐行条件。桌面验收中，共用模式显示并着色 7 笔事务，逐行模式只在第 4 行筛选并着色 1 笔事务。
- [ ] **继续核对层次行会话。** 已验证普通重叠行布局的整流和单行条件。本机 Verdi 的复杂层次行编号仍待对齐，相应条件保存在 Workbench 波形工程。

验收位于 `/tmp/ww-verdi-combined-conditions.6eAkB0`，含 Verdi 各模式的会话、`desktop/exported.rc`、`desktop/desktop.json`、`workbench-restore/restored.rc` 和 `native-comparison.json`。类型检查、构建及空白检查通过。Node 通过 237 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 432

- [x] **区分折叠流与展开后的第一行。** 同一 FSDB 在本机 Verdi 中折叠、展开后分别保存，逐行条件字段完全一致，均为索引 0。Workbench 遇到存在多行布局可能的文件时提供折叠整流和展开行两种导入选项。桌面验收中，同一表达式在折叠整流命中并着色 2 笔，在展开首行命中并着色 1 笔。
- [x] **互导层次流的根事务行。** Workbench 使用已对照的根事务行布局恢复筛选和着色。导出的首行条件在 Verdi 开启 Unfold Mode 后载入并重存，规则字段与 Verdi 直接保存的一致。复杂录波中根事务与第 6 行后代条件同时存在时，桌面恢复根事务行，并在状态中点明第 6 行仍需验证映射。
- [x] **核对消息与层次同时展开。** 新 VCS 录波加入一条 Message。关闭消息分行时，Verdi 依次显示 Parent、Independent、Note、Child、Grandchild。开启后 Note 移到最后一行。两次保存的布局文件字节一致。
- [ ] **实现混合消息层次分行及精确后代互导。** 混合类别的层次行条件和复杂后代行号仍需验证对应关系。

验收位于 `/tmp/ww-verdi-folded-session.W19P1H`，含折叠与展开 `.rc`、Workbench `desktop/desktop.json`、原生往返对照 `native-comparison.json` 和混合录波的双方 Verdi 设置截图。类型检查、构建及空白检查通过。Node 通过 237 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。新增 VCS 混合录波仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 433

- [x] **组合层次展开与消息分行。** Workbench 将 Transaction 与 Group 按父子层次排布，并把 Message 和 Action 共用的显示行放在层次行之后。自动展开可用 `waveWorkbench.splitTransactionMessages` 设定，手动展开含混合类型的流时也可选择布局。工程保存此行模式。
- [x] **验证混合录波的显示与会话互导。** 同一 VCS FSDB 的 Verdi 两种原生布局均为五行。Workbench 自动展开分离布局后，在第 5 行双击定位到 Note。以展开并分离消息的布局恢复根事务的筛选和颜色后，重新导出并由本机 Verdi 在对应模式重存，六项条件字段与直接在 Verdi 保存得到的字段一致。
- [ ] **继续核对后代和消息行的原生编号。** 分离消息时，消息行位于整个事务层次之后，其原生行号依赖完整事务层次的行数。复杂后代仍存在布局差异。Workbench 工程可保存全套条件，原生层次会话目前验收到根事务行。

验收沿用 `/tmp/ww-verdi-folded-session.W19P1H`。新增桌面记录见 `desktop/desktop-final.json` 和 `desktop/mixed-separated.png`，原生文件见 `mixed/split-filter/filtered.rc` 与 `mixed/workbench-restore/restored.rc`，对照汇总见 `native-comparison.json`。类型检查、构建和空白检查通过。Node 通过 237 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。

### 长期对齐批次 434

- [x] **缩小复杂后代换行的条件。** 十组 VCS 样本使用 `R → A → B → C` 和竞争事务 Y。Y 属于另一个根事务或直接属于 R 时，Y 若先于 C 录制，Verdi 可把 Y 放在早已开始的 B 上方。C 已录制时，B 与 C 排在 Y 上方。删除 C 或让 Y 与 B 共用直接父事务后，B 在这些样本中保持在 Y 上方。
- [x] **复核 Workbench 差异。** 原生文件逐行核对后，Workbench 与 Verdi 在十组中的六组一致。四组差异均为 Verdi 调整 Y 与 B 的行序。保留这些样本作为验证后代分组与分配顺序的对照。
- [ ] **补齐后代精确分行及原生会话。** 同一 tick 的录制顺序、竞争事务的直接父节点和更深层子事务的出现时刻均会影响 Verdi 布局。当前会话对未确定对应关系的后代行保留状态提示。

验收位于 `/tmp/ww-verdi-descendant-placement.OpSVtD`，含原生 FSDB、Verdi 截图、会话文件和 `row-comparison.json`。显式对照中的同 tick 录制顺序和父关系均已从 FSDB 复读。

### 长期对齐批次 435

- [x] **实现事务时间轴的完整流名选项。** 对照本机 `Verdi_Transaction_and_Protocol_Debug.pdf` 第 68 页。设置 `waveWorkbench.transactionFullStreamNames` 可立即切换轨道标题，默认继续显示完整路径。短名下悬停仍可辨认完整路径，层次行序号保留。同名的 `tb.left.requests` 与 `tb.right.requests` 在桌面分别显示，双击右侧流命中该流的事务。
- [x] **互导流名显示和同名流的条件键。** 原生 Verdi 通过 `pabFullStreamName` 恢复显示，文件缺少此项时恢复短名。Workbench 导入后在当前时间轴应用同样的行为，导出有同名流的逐流条件时写完整列路径。Verdi 使用载入前的流名设置解释逐流条件，导出提示给出所需设置。启用原生 Full Stream Name 后载入并重存，筛选仅记录于 `tb.right.requests`。关闭该设置再载入时，原生显示恢复完整路径，逐流筛选丢失。
- [x] **修复会话往返丢失字符串内空格。** Verdi 直接保存时保留字符串内空格，载入会话时会移除字面空格。Workbench 导出时在引号内使用八进制转义 `\040`，重导入还原为空格，并保留原本的反斜杠。真实 VCS 样本同时录制 `Right ace 7`、`Rightace7` 和 `Right040ace0407`。本机 Verdi 的共用与逐流筛选均精确命中第一笔，着色模式也仅改变第一笔。四种重存文件均由 Workbench 读回并核对表达式。
- [ ] **继续核对复杂层次行号。** 复杂后代精确分行保留批次 434 的差异记录。
- [x] **在事务区间上显示属性文字。** 按流选择字段、切换属性名与数值、限制显示字段数量，见批次 436。

证据位于 `/tmp/ww-verdi-stream-headings.f8CdC1`。最终桌面测试见 `desktop-final/desktop.json` 与 `desktop-final/workbench.rc`，同名流筛选往返见 `no-space/restore/restored.rc`，字符串精确筛选和着色见 `exact/native/summary.png`、`exact/native/verified.json`。Node 通过 239 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。类型检查、构建和空白检查通过。三组 VCS 仿真均完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 436

- [x] **录制事务标签与属性显示。** 对照本机 `Verdi_Transaction_and_Protocol_Debug.pdf` 第 68–71 页。时间轴默认显示事务标签，可以按流选择字段并在该流的所有事务及层次行上复用。支持隐藏字段名、详细模式及按录制顺序限制字段数，数值显示沿用当前属性列进制。实际 VS Code 中核对了父、子和同级事务，双击子事务定位回原记录。工程保存并恢复模式、字段名开关、上限以及逐流字段。
- [x] **验收密集区间。** 680 笔 VCS 录制事务通过筛选轨道进入密度概览。缩放到 24–32 ns 后，四笔可见事务恢复详细文字，各显示三项字段。
- [x] **互导 Verdi 会话文字配置。** 本机 Verdi 将逐流字段保存为完整流路径和冒号分隔的名称，并通过 `pabDetailTransactionInfo` 与 `pabDisplayAttrName` 保存两个开关。恢复混合会话时，有显式字段的流先应用逐流设置，其余流显示详细文字。Workbench 复现实测的优先顺序，显式应用显示选项后可刷新为全局详细模式。Verdi 恢复并重存两种 Workbench 生成的会话，逐流属性和开关均保留。
- [x] **核对 Fields Count 的单位和保存位置。** 在原生首笔事务上，设 1、2、3 分别显示标签外的类型、类型和金额、类型和金额及地址。设 0 时原生提示采用 10 个字段的上限。Workbench 同样在标签之外计数。原生四个事务会话文件字节一致，字段数位于 Verdi 偏好文件 `[paBrowser]` 下的 `fieldHeight`。Workbench 将此数值保存在波形工程中，并在导出详细模式时显示对应的 Verdi 设置值。
- [ ] **余项。** 发生轨道重叠或可见区间不足时，Workbench 根据空间裁剪标签。复杂后代分行继续沿用批次 434 的对照样本。

证据位于 `/tmp/ww-verdi-track-text.8Gc5kj`。原生显示见 `native/attributes.png`、`native/detail.png` 和 `field-count/summary.png`。桌面见 `desktop/desktop.json`、`verified.waveproj`、`dense/desktop.json` 和 `desktop-session.json`。会话往返见 `native-roundtrip/selected-restored.rc`、`native-roundtrip/detailed-restored.rc`。VS Code 导出的 `desktop-exported-final.rc` 由 Verdi 恢复并重存于 `desktop-native/restored.rc`，逐流字段与两个开关逐项一致。类型检查、构建和空白检查通过。Node 通过 240 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。两组 VCS 仿真完成，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 437

- [x] **互导单链事务的逐行条件。** 五个 VCS 样本覆盖单个子事务、三层后代、晚到的独立根、同 tick 录制和不重叠的父子区间。五个样本的 Workbench 和 Verdi 行序逐行一致。实际 VS Code 导入 Verdi 会话后，第 4 行的筛选命中 B，第 5 行的着色命中 C。重新导出并在本机 Verdi 重存后，相同行号和表达式得到保留。
- [x] **覆盖整流筛选继承与分离消息。** 当一条单链的全部行号都可映射时，导出将整流筛选复制给第 1、2、3、5 行，同时保留第 4 行的筛选覆盖和第 5 行的着色。另一个真实 VCS 录波中的 Grandchild 与独立 Message 在分离消息布局下分别恢复第 4 行筛选和第 5 行着色，两项规则已在 Verdi 往返验收。
- [x] **核对分支例外。** 新增 12 个分支时序变体。竞争事务 Y 早于 A 时，Native Verdi 的 C 可排在其父 B 上方。加入 D 后，即使 Y 晚于 C 也会影响 B 的位置。Y 在 C 开始前已结束的样本仍能改变行序和行数。VS Code 导入反向行序的样本时，恢复根行筛选，并指出第 5 行的着色需要验证映射。
- [x] **取得复杂分支的原生行映射。** 见批次 438。17 个新样本中，Workbench 自有分行的 10 个样本全部行号一致。存在分支竞争的会话可以通过 Verdi 批处理取得精确行号。

证据位于 `/tmp/ww-verdi-branch-activation.lfhU5j`。逐样本行序见 `matrix.json`。桌面见 `desktop/desktop.json`、`desktop/baseline.json`、`desktop/mixed.json`、`desktop/ambiguous.json`。Verdi 重存结果位于 `chain/restored/restored.rc`、`chain/baseline-restored/restored.rc` 和 `mixed/restored/restored.rc`。类型检查、构建和空白检查通过。Node 通过 241 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。新增 17 个 VCS 夹具均生成录波，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 438

- [x] **读取复杂层次的原生行号。** 通过 Verdi 的逐行事务导航取得 ID，按 FSDB 流核对每笔事务的成员关系。无桌面环境的 `verdi -batch` 与 18 份原生桌面记录逐笔一致，其中复杂样本第 9 行同时包含 A100、A11 和 G0。独立消息样本的合并和分离模式均通过，主动少传一个已录制 ID 时整份映射被拒绝。
- [x] **在扩展中使用原生行号。** 时间轴提供 `Expand using Verdi`，桌面显示 R、S、Y、A、C、B 的原生顺序。导入含待确认行号的 `.rc` 时会自动尝试批处理。此前会跳过的第 5 行着色现命中 C，双击定位到 FSDB ID 5。Workbench 导出后由 Verdi 重存，根行筛选和第 5 行颜色均恢复。
- [x] **持久化精确行映射。** 波形工程保存流、布局模式、事务 ID 和 FSDB 的 SHA-256。重新打开时核对录波摘要及事务覆盖。实际 VS Code 在批处理执行文件被替换为失败夹具时仍通过已保存映射恢复筛选、着色和 C，过程中没有调用失败夹具。用同一失败夹具首次导入 `.rc` 时，根行筛选保留，并提示第 5 行需要验证映射。
- [x] **验证录波变更和耗时读取。** 在测试工程中换成另一份 FSDB 后，旧摘要对应的行映射未被应用。1,300 笔 VCS 事务在一条原生行中读取成功，耗时约 44.1 秒，每 32 笔更新进度。30 秒无进度才结束枚举。命令行和 VS Code 通知的取消操作均通过验收，取消后未添加原生行。
- [ ] **剩余验证边界。** 首次读取复杂布局依赖本机 Verdi Transaction Debug。无原生布局时的复杂默认分行算法，以及更大规模、多行密集原生录波的性能仍待对照。

证据位于 `/tmp/ww-verdi-branch-activation.lfhU5j`。完整 ID 比较见 `verified-native-rows.json`、`headless-verified-rows-final.json` 和 `mixed/headless-rows.json`。最终桌面导入见 `desktop/latest-native.json`，工程重开与失效检查见 `desktop/portable-reopen.json` 和 `desktop/stale.json`，工程见 `portable.waveproj`，Verdi 重存见 `y-before-a/restored/restored.rc`。耗时和取消见 `long-native/verified.json` 及 `desktop/native-cancel.json`。最终类型检查、构建及空白检查通过。Node 通过 241 项，跳过 366 项。Chromium 通过 41 项，跳过 9 项。密集 VCS 仿真生成完整录波，编译后处理程序 `cfs_ident_exec` 报段错误。

### 长期对齐批次 439

- [x] **互导 Verdi 波形断点。** 对照本机 `Verdi_SVTB_Interactive_Debug.pdf` 第 44–47、93 页及 `tcl.pdf` 第 1004–1006、1010、1013 页。`Manage Simulation Breakpoints` 提供 `.bp` 导入导出。可保存绝对时间、一次性延时、整信号变化和边沿、禁用状态、指定总线位。总线位按真实录波声明在 HDL 位索引与内部位偏移之间转换。导入合并工程已有记录，重复导入不会新增相同条目。未支持的记录可在通知中查看行号和原因。
- [x] **使用标准 VS Code 启动配置验收。** VS Code 桌面从真实 FSDB 导入 7 条，提示第 3 行周期断点和第 9 行源代码断点被跳过。第二次导入增加 0 条。保存到 `.waveproj` 后用 `launch.json` 的 `breakpointProject` 启动真实 VCS，在 1、2、3、6、7、9、10 ns 停住，禁用的下降沿保持关闭。Verdi T-2022.06-SP2 恢复并逐字节重存 7 条导出记录，独立运行的不同停点时刻一致。
- [x] **继续对齐剩余 `.bp` 触发。** 周期触发见批次 440，同槽总线与位边沿见批次 441，源码行及其条件见批次 442，时间与信号条件见批次 443。Verilator 精确时间调度和其他仿真器能力边界继续由后续批次跟踪。

证据位于 `/tmp/ww-verdi-bp.FDUbN6`。桌面启动见 `desktop/verified.json`、`desktop/imported.waveproj` 和 `desktop/.vscode/launch.json`。原生往返见 `desktop/exported.bp` 与 `from-workbench/restored.bp`，逐时刻停止见 `from-workbench/verdiLog/sim.log`，带周期断点的样本见 `native-stops-valid/verdiLog/sim.log`。专门的解析测试覆盖升序和降序总线、负位索引、数组元素及飞秒精度。全量 Node 测试通过 239 项，跳过 369 项。类型检查、构建和空白检查通过。VCS 编译后处理程序 `cfs_ident_exec` 报段错误，仿真及录波均完成。

### 长期对齐批次 440

- [x] **周期断点的编辑和 `.bp` 互导。** 添加波形断点时可选择周期延时。项目按物理时间保存周期和启用状态。导出沿用 VCS 原生的 `-disable -repeat` 顺序，Verdi 载入后重存逐字节一致。一次性及周期延时可以在同一个工程使用。
- [x] **使用 VCS 精确时间调度命中周期。** `vcs` 适配器在每次周期到达时登记下一次时间，即使该时刻原本没有 RTL 事件也能停住。`vcs-ucli` 适配器绑定原生周期断点。真实 VS Code 的标准 `launch.json`、直接 VCS UCLI 适配器和 Verdi 三者均在 5、7、10、15、20 ns 命中。7 ns 的一次性延时和周期使用不同 ID。禁用的 4 ns 周期未触发。
- [ ] **剩余能力限制。** 周期断点要求暂停中的 VCS 会话支持精确时间调度。无法整除仿真刻度的周期在启动时报告。实时 Verilator harness 尚未提供精确周期调度。

证据位于 `/tmp/ww-verdi-bp.FDUbN6`。桌面见 `periodic-final/verified.json` 和 `periodic-final/.vscode/launch.json`，原生回存及时间对照见 `periodic-native/restored.bp` 和 `periodic-native/verdiLog/sim.log`，直接适配器见 `periodic-ucli/verified.json`。回归夹具另外在 31、62、93 ns 三个空闲时刻命中同一个周期 ID。实际 Verilator harness 可正常启动且报告 `exactTimeBreakpoints: false`，载入含启用周期的工程时返回明确的调度能力提示，见 `periodic-verilator/verified.json`。Node 通过 240 项，跳过 368 项。类型检查、构建及空白检查通过。

### 长期对齐批次 441

- [x] **报告同槽同时命中的波形工程断点。** VCS VPI 在一个时间槽内可以收到多个有序变化回调，调试适配器在槽末把所有匹配的波形断点 ID 放进同一个 DAP `stopped` 事件。原先的第一个命中 ID 仍排在首位。
- [x] **核对总线和位边沿同时命中。** 从 `.bp` 导入 `data` 变化和 `data[3]` 上升沿后，VS Code 用标准 `launch.json` 启动 VCS，在 9 ns 的停止事件中同时报告 ID 3 和 4。回归夹具在 60 ns 验证了总线变化和位下降沿同时命中。
- [x] **同槽逐次暂停。** Verdi 原生会在 9 ns 为两个断点分别暂停。VCS VPI 可选择逐次暂停，见批次 451。槽末模式汇总同槽命中。

证据见 `/tmp/ww-verdi-bp.FDUbN6/combined-desktop/verified.json`。Node 通过 240 项，跳过 368 项。类型检查、构建及空白检查通过。

### 长期对齐批次 442

- [x] **互导源代码行断点。** 对照本机 `tcl.pdf` 第 1004–1006、1010、1013 页。保存并恢复文件、行号、实例、SystemVerilog 条件、启用状态及 `-skip`、`-once`。保留 Verdi 中的文件路径写法，调试时按仿真运行目录或显式 `sourceDirectory` 解析。兼容原生输出的 `-condition` 和输入别名 `-cond`。Verdi 对导出的四条记录逐字节重存。
- [x] **验收源码停点及正常结束。** 使用真实 VS Code 和两套标准 `launch.json` 配置启动 VCS VPI、VCS UCLI。两者和 Verdi 均在 3 ns 的第 9 行通过条件命中、6 ns 的第 5 行在跳过两次后命中。条件为假的第 10 行及禁用记录未命中。修复 UCLI 在 `$finish` 把退出码 0 当作错误的问题。桌面 DAP 记录显示继续请求成功，随后收到退出码 0 和终止事件。
- [ ] **其余源码与条件记录。** 时间与信号断点条件见批次 443，源码列范围、宏和对象选择见批次 448。VPI/Verilator 源码停点依赖录制的赋值事件，VPI 源码条件使用槽末样本。本批验证通过的源码条件只读取在命中槽内稳定的时钟。UCLI 使用 VCS 原生语句停点上下文。受保护源码偏移与 UCLI 跨会话反向归档需进一步验收。

证据见 `/tmp/ww-verdi-bp.FDUbN6/source-desktop/verified.json`、`source-desktop/motion-UCLI.json`、`source-desktop/imported.waveproj`、`source-roundtrip/restored.bp` 和 `source-roundtrip/verdiLog/sim.log`。Node 通过 240 项，跳过 368 项。类型检查、构建和空白检查通过。

### 长期对齐批次 443

- [x] **互导与编辑时间及信号断点条件。** 断点管理器支持编辑 SystemVerilog 条件。`.bp` 导入和导出保留绝对时间、一次性和周期延时条件，以及信号断点的条件、跳过次数和一次性触发。实测本机 Verdi T-2022.06-SP2 直接加载文件时执行时间条件，原生重存会遗漏该条件。Workbench 保留原条件。
- [x] **验证时间条件的触发阶段。** 原生时钟样本在 6 ns 上升、12 ns 下降。条件 `clk == 0` 绑定到两处绝对时间后只在 6 ns 停止。VCS VPI 使用槽前值，与原生和 UCLI 一致。周期条件首次为假后整条周期断点失效。首次为真后周期继续触发，三个入口在 3、6、9、12、15、18 ns 停止。VPI 撤销首次为假的后续调度。
- [x] **验证信号条件与命中次数。** VCS VPI 依据有序变化更新条件值，同 tick 的 `0 → 1 → 0` 毛刺在条件为 1 时命中上升沿，槽末保持 0。VPI 与 UCLI 都在 14 ns 命中满足条件、跳过一次后的第一次上升沿。真实 VS Code 使用标准 `launch.json` 导入六条混合记录，VPI、UCLI 与 Verdi 均只在 5、6 ns 停止。
- [ ] **剩余能力差距。** Verilator 采样型读取器的信号条件按槽末值评估，精确时间条件需要 VCS 时间调度。UCLI 总线位绑定见批次 444，源码定位见批次 448，时间计数和结束槽对照见批次 449。

证据位于 `/tmp/ww-verdi-bp.FDUbN6`。桌面见 `condition-desktop/verified.json` 和 `condition-desktop/exported.bp`，编辑和清空条件的工程保存见 `condition-edit/verified.json`。原生文件见 `condition-native/restored.bp`。独立的四组对照见 `condition-matrix/verified.json` 以及 `condition-time-phase`、`condition-period-zero`、`condition-period-one` 和 `condition-count` 的 `verdiLog/sim.log`。Node 通过 240 项，跳过 368 项。类型检查、构建和空白检查通过。

### 长期对齐批次 444

- [x] **VCS UCLI 支持波形工程的总线位断点。** 从当前 VCS 可执行文件查询实际 packed 声明，再把工程位偏移转换为 HDL 位索引。覆盖升序负索引、降序非零起点、多个 packed 维度和 unpacked 数组元素内部的位。越界时给出对应信号名。
- [x] **逐个对照原生停点。** 真实 VCS 的直接 UCLI 与调试适配器均在 2、4、6、8 ns 停止，分别命中 `up[-1]`、`down[4]`、`multi[1][2]`、`memory[0][6]`。第二项附带有效条件。离线单维 packed 位和数组元素位的 `.bp` 编解码逐字节一致。多维 packed 项通过工程位偏移核对。
- [x] **多维 packed 索引的 `.bp` 互导。** 批次 445 使用已绑定设计的声明维度解析拆分和扁平录波。

证据见 `/tmp/ww-verdi-bp.FDUbN6/packed-declarations/verified.json`、`probe.log` 和 `breakpoints.waveproj`。Node 通过 240 项，跳过 368 项。类型检查、构建和空白检查通过。

### 长期对齐批次 445

- [x] **把多维位断点从真实录波往返到仿真。** 同一 VCS 设计在 FSDB 把 `multi` 拆成两个子向量，在 VCD 记录为扁平 `[3:0]`。匹配的 KDB 声明为 `[1:0][3:2]`。两个录波在实际 VS Code 中导入原生 `.bp` 后均把 `multi[1][2]` 保存为完整信号及偏移 2。两次导出逐字节复现原生选择。Verdi 加载 FSDB 版本导出后重存逐字节一致。
- [x] **比较实际停点。** 标准 VS Code `launch.json` 从 FSDB 工程经 VCS VPI 在 6 ns 命中 `multi[1][2]`，8 ns 命中 `memory[0][6]`，与原生 Verdi 一致。VCD 工程经 VCS UCLI 在 6 ns 命中同一 packed 位。Verilator 5.054 VCD 结合其编译树往返两条记录，实际采样 harness 也在 6、8 ns 停止。
- [ ] **剩余录波能力边界。** 扁平录波中的 HDL 多维坐标依赖匹配的 KDB 或 Verilator 声明。FSDB 若直接记录子向量，也可通过其单维范围互导可见的位。整个 packed 子向量的变化断点见批次 446。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/packed-recording`。桌面见 `desktop/verified.json`、`split.waveproj`、`flat.waveproj` 及两份导出，原生见 `native-roundtrip/restored.bp` 和 `verdiLog/sim.log`，Verilator 见 `verilator/verified-live.json`。回归另覆盖缺少声明、越界坐标和越界偏移。Node 通过 241 项，跳过 368 项。类型检查、构建和空白检查通过。

### 长期对齐批次 446

- [x] **互导整个 packed 子向量的变化断点。** 扁平录波通过匹配的设计声明将 `stop -change {pack_tb.multi[1]}` 保存为偏移 2、宽度 2，并可逐字节导出。VPI 和采样适配器按所选位段判断变化。UCLI 用实际声明重新绑定对应的 HDL 子向量。
- [x] **排除相邻子向量的变化。** 新夹具中 `multi[0]` 在 5、7 ns 变化，目标 `multi[1]` 在 6、10 ns 变化。原生 Verdi、VCS VPI 与 VCS UCLI 均只在 6、10 ns 暂停。单元回归覆盖扁平及拆分录波的导出、未对齐偏移和多位边沿选择。
- [x] **对齐多位对象的边沿语义。** Verdi 使用所选对象的最低有效位。三个实际调试入口对整个 `multi` 的上升沿只在 5 ns 暂停，对 `multi[1]` 的上升沿只在 6 ns 暂停。10 ns 变化只影响高位。波形断点菜单提供总线边沿选项并标明最低有效位。
- [x] **固定 HDL 位段。** `multi[1][3:2]` 的互导及停点验收见批次 447。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/packed-recording/subvector-case`。包括 `verified.json`、`imported.waveproj`、`exported.bp`、`verified-edges.json`，以及 `native`、`edge-root`、`edge-slice`、`range`、`range-bit` 的 `verdiLog/sim.log`。Node 通过 241 项，跳过 368 项。类型检查、构建和空白检查通过。

### 长期对齐批次 447

- [x] **互导最内层 packed 维度的固定 HDL 位段。** 扁平 VCD 通过 KDB 绑定 `multi[1][3:2]`。直接记录子向量的 FSDB 也可通过其范围解析。工程保留位段模式，导出恢复 `[3:2]`。单索引位段按 Verdi 原生重存结果化为单索引。方向错误或跨越 packed 维度的位段会给出具体原因。
- [x] **在真实仿真中对照位段变化和边沿。** 通过同一导入工程启动 VCS VPI 和 UCLI，两者与原生 Verdi 的位段变化断点均在 6、10 ns 暂停，位段上升沿只在 6 ns 暂停。导出与原生记录逐字节一致。
- [x] **核查原生选择边界。** 本机 Verdi 的 VCS 后端对 `multi[1:0]` 跨多项外层 packed 元素和反向内层 `multi[1][2:3]` 返回 unknown object。动态索引及变址位段的实验见批次 448。

证据见 `/tmp/ww-verdi-bp.FDUbN6/packed-recording/subvector-case/verified-ranges.json`，以及 `range`、`range-bit`、`outer`、`outer-one`、`inner-one`、`invalid` 的原生日志。Node 通过 241 项，跳过 368 项。类型检查、构建及空白检查通过。

### 长期对齐批次 448

- [x] **核查动态波形选择的原生行为。** 本机 Verdi 直连 VCS 时，对 `bus[index]`、`bus[index+:2]` 和 `bus[index-:2]` 的变化断点均返回 `UCLI-CMD-UNKNOWN-OBJ`。三次仿真都运行至 18 ns 结束，期间无断点。工作台的固定选择机制保持原来的行为。
- [x] **互导源码列和宏展开位置。** 支持 `-start_col/-end_col` 与 `-mindex/-moffset`。真实 VS Code 通过标准 `launch.json` 在 2 ns 连续命中第 7、8 行，宏停点为第 22 列，与原生 Verdi 一致。VCS 将夹具中普通语句的列范围归一化为 `0–0`。Verilator 的语句映射记录可保留精确列，实测导入 25–26 列的断点后在第二条同一行语句执行前暂停。宏坐标绑定使用 UCLI。
- [x] **互导对象源码断点。** 保留 Verdi 原生保存的对象路径和限定对象 ID。真实 UCLI 从冷启动及从 1 ns 的原生检查点恢复后，都只在右侧对象的方法调用于 2、4 ns 暂停。Verdi 在冷启动加载相同文件后命中相同时刻，重存时只保留对象 ID。路径单独使用时依赖对象句柄已初始化。
- [x] **保存和恢复对象断点命中次数。** 从导入的对象断点设置跳过一次，在 3 ns 保存 UCLI 归档。归档记录一笔已跳过的调用。原会话和新进程载入归档后都在 4 ns 命中同一对象的源码行。
- [x] **工程回归。** 从 `.bp` 各导入两个同刻的时间断点，条件一真一假。使用已有真实 OpenTitan 和 Nova VCS 构建，均只报告条件为真断点。OpenTitan 370 ns 的 `atomic_req_ready_o=01` 和 Nova 75 ns 的 `out_valid=0` 与先前的实际桌面记录一致。
- [ ] **剩余源码定位。** 宏位置的跨会话反向定位见批次 449。受保护源码偏移和不同编译设置下的普通语句列定位需继续对照。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/packed-recording`。动态选择见 `dynamic-break/{bit,plus,minus}/verdiLog/sim.log`。源码见 `source-options/desktop/verified.json`、`source-options/column-native/restored.bp` 与 `source-options/verilator-columns/verified.json`。对象见 `source-options/object/adapter/verified.json`、`source-options/object/native-object/saved.bp` 和 `source-options/object/native-cold/restored.bp`，对象计数归档见 `source-options/object/archive/verified.json`。两套工程见 `source-options/projects/verified.json`。Node 通过 242 项，跳过 367 项。类型检查、构建和空白检查通过。

### 长期对齐批次 449

- [x] **互导并执行时间断点的计数选项。** 文件及工程保留 `-skip` 和 `-once`，拒绝原生 VCS 报错的 `-repeat -once` 组合。2 ns 周期跳过一次后从 4 ns 起每 2 ns 暂停，跳过两次从 6 ns 起暂停。3 ns 周期叠加条件时，首次条件为假会取消该周期。首次条件为真且跳过一次时，从 6 ns 开始暂停。在一次性时间点上，跳过一次会消耗唯一触发机会。
- [x] **对照两个 VCS 调试适配器与原生 Verdi。** 独立使用两个周期计数、两种首次条件和一次性选项共五组实测，除终止槽外，VPI 和 UCLI 的暂停时刻与 Verdi 一致。周期存在到 21 ns 时，原生 Verdi 和 UCLI 能在同刻的 `$finish` 执行前暂停，VPI 槽末通道直接收到仿真结束。
- [x] **接通 VPI 槽前暂停。** 独立 VCS T-2022.06-SP2 夹具验证 `cbAtStartOfSimTime` 能在 10 ns 的同槽赋值和 `$finish` 前等待命令。扩展实现及验收见批次 450。
- [x] **恢复同一时隙内的宏断点历史。** UCLI 含宏源码断点的工程保存真实停点。实测归档包含三个停点。新进程载入 6 ns 的归档后，反向继续依次回到 2 ns 第 8 行第 22 列和同一时刻第 7 行，再继续回到宏位置。DAP 报告恢复后会话的断点 ID，测试使用未经修改的原生 Verdi `.bp`。
- [ ] **复核受保护源码偏移。** 本地生成受保护夹具并启用厂商支持的调试访问后，UCLI 可单步进入受保护区域并显示 `secret.vp:4`，也能设置普通行断点。测试的 `-poffset` 组合均未获得有效断点。该结果只说明当前生成方式及 VCS 配置下的行为，正向夹具仍待确认。

证据位于 `/tmp/ww-verdi-bp.FDUbN6`。时间计数见 `time-policy/adapter/verified.json` 和五组 `verdiLog/sim.log`，结束槽见 `time-policy/adapter/finish-boundary.json`、`time-policy/vpi-timing-probe/held.json`。宏反向见 `packed-recording/source-options/macro-archive/result.json`，受保护源码见 `packed-recording/source-options/protected/loc.log` 和 `matrix.log`。Node 通过 242 项，跳过 367 项。类型检查、构建和空白检查通过。

### 长期对齐批次 450

- [x] **VCS VPI 精确时间断点在槽首暂停。** 新探针通过 `cbAtStartOfSimTime` 增加槽首时间断点能力。真实 VS Code 使用标准 `launch.json`，先在没有 HDL 活动的 4 ns 暂停，再在 10 ns 的赋值和 `$finish` 执行前暂停。两个同时命中的时间断点都出现在 DAP 事件中。槽首 `mark=0`，继续后同一槽 `mark=1` 并正常退出。已提交波形和证据导出以槽末录制为准，实时编辑器单独显示槽首暂停时间。
- [x] **重新对照时间计数和终止槽。** 用当前探针重编 VCS 后，周期计数五组均与实际原生 Verdi 及 UCLI 的暂停序列一致。此前在 VPI 中消失的 21 ns 命中可暂停在 `$finish` 之前。槽首回调后保持有序信号变化的槽末断点能力，回归覆盖同 tick 脉冲、位断点和多个命中 ID。
- [x] **重编 OpenTitan 和 Nova 夹具。** 同一编译的 VPI 槽首读数与原生 UCLI 一致，OpenTitan 370 ns 的 `atomic_req_ready_o=00`，Nova 75 ns 的 `out_valid=1`。此前槽末测试分别为 `01` 和 `0`，记录保留实际采样阶段。旧 VPI 探针的回归也通过。
- [ ] **剩余时间边界。** 槽首时间调度要求加载新编译的 VPI 探针和未来的整数模拟刻度。关于 0 ps 的启动时间和信号变化，见批次 451。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy`。桌面见 `vpi-timing-probe/integrated/desktop/verified.json`，调试器和已提交采样见 `vpi-timing-probe/integrated/verified.json`，计数对照见 `adapter/verified-slot-entry.json`。工程见 `vpi-timing-probe/project-entry-verified.json` 和 `native-projects/{opentitan,nova}/native.log`。Node 通过 242 项，跳过 367 项。Chromium 通过 41 项，跳过 9 项。类型检查、构建及空白检查通过。VCS 构建后处理 `cfs_ident_exec` 在本机报告段错误，仿真可执行文件均完成构建和运行。

### 长期对齐批次 451

- [x] **核对原生逐次信号暂停。** 本机 `Verdi_SVTB_Interactive_Debug.pdf` 的 Value Change 工作流说明在变量变化时触发。本机 Verdi T-2022.06-SP2 导入两个 `stop -change` 后，在 0 ps 的初始化变化暂停，并在 5 ns 按顺序暂停四次。四次对应 `mark=0`、`mark=1`、`other=1`、`mark=0`。扩展的 `vcs-ucli` 后端也按相同顺序报告五次命中，读取的信号值与 Verdi 一致。
- [x] **VCS VPI 支持逐次信号暂停。** 使用重编的 VPI 探针，在标准 `launch.json` 配置 `backend: "vcs"` 和 `vcsSignalBreakpointPause: "value-change"` 后，工作台在初始 HDL 语句执行前绑定工程断点，只对断点涉及的信号等待判定。VS Code 的实时波形状态、变量值和 DAP 断点 ID 与 Verdi 的五次停点对应。信号条件读取回调期间的采样。定向回归覆盖槽首时间断点、同一变化命中多个 ID，以及暂停期间只导出已提交的槽末波形。默认模式为槽末暂停。
- [x] **核对真实 RTL。** 使用同一个 VCS 探针对照原生 UCLI。OpenTitan 原子总线适配器的 `atomic_req_ready_o` 前 12 次变化，以及 Nova `out_valid` 的 5 次变化，停点时间和值逐项一致。
- [x] **核对同一调度区的多信号回调。** 阻塞拼接赋值、交换拼接顺序和 NBA 写入的原生比较与条件断点修复见批次 456。信号断点反向历史见批次 452，绝对时间 0 的行为见批次 453。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/ordered`。原生 Verdi 见 `verdi/verdiLog/sim.log`，启动时间 0 见 `native/zero.log`，标准 `launch.json` 桌面验收见 `desktop/verified.json`，`vcs-ucli` 对照见 `ucli-adapter/verified.json`，工程对照见 `project-signals.json`。类型检查及构建通过。Node 通过 242 项，跳过 368 项。Chromium 通过 41 项，跳过 9 项。旧 VPI 探针槽末模式的定向回归通过。

### 长期对齐批次 452

- [x] **保存波形信号断点的反向历史。** 按本机《Verdi SVTB Interactive Simulation Debug User Guide》第 144 页的反向继续工作流验收。修复前，VCS UCLI 适配器能回到对应值，但报告普通暂停，工程中无命中次数限制的信号断点也未写进归档。现在复用原生检查点记录这些命中，按单次变化还原停点，并绑定到恢复会话中的断点 ID。
- [x] **桌面与原生对照。** 从真实 VS Code 的标准 `launch.json` 启动，正向命中五次后保存会话。新进程载入归档，反向的 `(mark, other)` 依次为 5 ns 的 `(1,1)`、`(1,0)`、`(0,0)` 和 0 ps 的 `(1,0)`。四次时间与本机 Verdi 相同，值与原生 UCLI 相同，DAP 四次均报告断点。定向回归继续验证从 0 ps 正向再次命中 5 ns。
- [x] **补充绝对时间 0 的原生证据。** 本机 Verdi 导入并原样重存了 0 ns 和 5 ns 两个绝对时间断点。冷启动只在 5 ns 报告时间断点，之后运行到 9 ns 结束。工作台的修复见批次 453。
- [ ] **其余反向覆盖。** 上述工作流使用 `vcs-ucli` 和支持反向调试的 VCS 构建，历史可用范围取决于原生检查点保留容量。VPI 逐次暂停模式仍只有前向控制。绝对时间断点已验收归档反向继续，周期与相对时间断点的归档历史仍待核对。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/ordered/reverse-order`。修复前后见 `before.json` 和 `after.json`，三方对照见 `comparison.json`，桌面及原生日志见 `desktop/verified.json`、`native-all.log` 和 `verdi-verification/verdiLog/sim.log`，绝对时间 0 见 `verdi-zero/verdiLog/sim.log`。类型检查、构建和定向回归通过。Node 回归 246 项通过、364 项跳过、1 项计数断点归档用例超过 30 秒。该用例放宽超时单独重跑，在 30.75 秒通过，见 `counted-extended.log`。

### 长期对齐批次 453

- [x] **对齐 VCS 时间断点绑定边界。** VPI 在绑定时只调度晚于当前位置的项目时间断点，对齐 VCS 的启动与前向语义。绝对时间 0 可正常保存和交换。导入的 0 ns 和 5 ns 断点在两种 VPI 暂停模式及 UCLI 均于 5 ns 首次命中，与本机 Verdi 一致。逐次信号模式的 0 ps 信号回调另有回归。原生 UCLI 拒绝相对延迟 0，Verdi 断点文件的导入与导出按同一约束处理。
- [x] **保存绝对时间断点的反向历史。** VCS UCLI 归档保留了 2 ns 与 5 ns 的绝对时间命中。新进程从 5 ns 载入后反向继续回到 2 ns，并报告恢复会话中的断点 ID。随后正向回到 5 ns 时 VCS 报告回到活动点，继续后按原截止时间在 7 ns 命中。
- [x] **复验带 0 ns 断点的实机启动。** 真实 VS Code 用标准 `launch.json` 启动，只有 5 ns 槽首命中，随后正常退出。OpenTitan 和 Nova 在各自工程加入 0 ns 断点后，首次分别在 370 ns 和 75 ns 命中，读取 `atomic_req_ready_o=00` 和 `out_valid=1`。
- [x] **核对跨进程周期相位。** 同一 VCS 进程从 5 ns 直接继续会在 6 ns 命中 2 ns 周期。新进程通过原生 UCLI `checkpoint -session -restore` 恢复同一归档后，第一次命中移到 7 ns。工作台在这组跨进程测试也在 7 ns 命中。周期及一次性断点的归档状态见批次 454。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/time-zero`。启动差异和修复见 `before.json` 和 `after.json`，桌面见 `desktop/verified.json`，绝对时间归档见 `archive-detail.json`，工程复测见 `project-entry-verified.json`。周期恢复边界见 `periodic/native-save.log`、`periodic/native-restore.log` 和 `periodic/evidence.json`。类型检查和构建通过。Node 回归 245 项通过，368 项跳过。

### 长期对齐批次 454

- [x] **保留相对时间断点的原生归档状态。** 新进程复用仍匹配波形工程定义的 VCS 原生断点。2 ns 周期断点已消耗一次跳过，且首次条件在 2 ns 为真。保存于 5 ns 后从新进程继续，先后在 7、8、9 ns 命中。7 和 9 ns 是周期命中，标记信号已变为 0。8 ns 是原先尚未到期的一次性断点。序列与原生 UCLI 恢复一致。
- [x] **保存相对时间断点的历史命中。** 真实 VS Code 用标准 `launch.json` 运行导入的断点，首次在 3、4 ns 命中。从 5 ns 归档恢复后，反向继续回到记录中的 4、3 ns，并分别报告周期和已消耗的一次性断点 ID。旧归档使用工程定义重绑，新归档保存原生断点标识。
- [x] **核对 Verdi 直接反向运行的条件和计数。** 同一夹具从 5 ns 在 Verdi 中直接执行两次反向继续，依次停在 3、1 ns。工作台的归档反向继续按已记录的前向命中返回 4、3 ns。原生工作流与桌面验收见批次 455。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/time-zero/periodic/policy`。桌面见 `desktop/verified.json`，原生归档前后见 `native-save.log` 和 `native-restore.log`，Verdi 直接反向运行见 `verdi/verdiLog/sim.log`。类型检查、构建和空白检查通过。Node 回归 246 项通过，368 项跳过。

### 长期对齐批次 455

- [x] **从 VS Code 执行 VCS 原生反向继续。** 使用 `backend: "vcs-ucli"` 并设置 `vcsReverseContinueMode: "native"` 后，标准 Reverse Continue 调用 VCS 的 `run -reverse`。默认模式 `recorded` 用已保存的命中回查停点。
- [x] **三方核对原生停点。** 同一夹具包含带跳过次数和条件的周期断点、带条件的一次性断点，以及尚未到期的一次性断点。从 5 ns 反向继续，Verdi、独立 UCLI 和真实 VS Code 的原生模式均依次停在 3、1 ns。这两次原生返回只有源码位置，DAP 显示普通暂停。已有归档回查用例继续验证 4、3 ns 的前向命中历史及断点 ID。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/time-zero/periodic/policy/direct`。三方序列见 `comparison.json`，桌面见 `desktop/verified.json`，原生 UCLI 见 `keepfuture.log`。类型检查、构建和空白检查通过。Node 回归 246 项通过，368 项跳过。

### 长期对齐批次 456

- [x] **修复同时写入时的条件断点漏报。** 两个信号同时更新且断点条件读取对方时，VCS 在第一个变化回调中已经能读到两个新值。此前槽末模式按收到的回调逐笔重建条件上下文，只报告后一个断点。新 VPI 探针在项目条件断点的回调中采样实际值，由适配器在槽末按回调顺序汇总命中。
- [x] **验证阻塞赋值和 NBA。** Verdi 与原生 UCLI 在 2、4、6 ns 分别按 `a,b`、`b,a`、`a,b` 报告六次命中。VPI 逐次暂停的顺序一致。真实 VS Code 的槽末模式在三个时刻各暂停一次，每次含两个断点 ID，组内次序与原生一致。定向回归分别通过 `-debug_access+all` 和 `-debug_access+r` 构建。
- [x] **附加到现有 VCS 仿真。** 新探针可在暂停时为已监视的信号启用条件采样。真实 VS Code 先独立启动 VCS，再从标准 `launch.json` 附加波形工程。三个停点各报告两个断点 ID，顺序与 Verdi 一致。`-debug_access+all` 和 `-debug_access+r` 的附加回归均通过。
- [x] **为后加入的波形信号绑定变化断点。** 已采样信号绑定工程断点时，新 VPI 探针可按需注册变化回调。真实 VS Code 先启动 VCS，再添加第二路信号并附加工程。三个停点各包含两个断点 ID。另从 2 ns 开始绑定，验证 3、4、5、6 ns 的回调，并且执行证据不会把 2 ns 所在槽标记为完整覆盖。
- [ ] **其余回调覆盖。** 旧探针沿用回调重建。其他 VCS 构建配置的回调覆盖需按实际访问能力继续核对。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/simultaneous`。原生与修复前后命中序列见 `comparison.json`，桌面见 `desktop/verified.json`、`desktop-attach/verified.json`、`desktop-dynamic/verified.json`，精简访问构建见 `dynamic-read-access/targeted.log`，2 ns 后注册见 `dynamic-fixture/late-arm.log`，旧探针和动态声明兼容复测见 `dynamic-compat-final.log`。类型检查、构建和空白检查通过。Node 回归 247 项通过，368 项跳过。

### 长期对齐批次 457

- [x] **在附加配置中启用逐次信号暂停。** VS Code 可在 `request: "attach"` 配置中指定 `vcsSignalBreakpointPause: "value-change"` 或 `"end-of-slot"`。当前 VPI 探针在暂停期间更新回调，后加入波形的信号也可使用。实际桌面分别在 2、4、6 ns 两次暂停，六次顺序与原生 Verdi 及 UCLI 一致。定向回归同时覆盖两种模式从 2 ns 开始绑定，执行证据只在注册时刻之后报告完整的回调覆盖。
- [x] **后加入信号的项目验收。** OpenTitan 和 Nova 启动时只监视各自的时钟，在 5 ns 加入原子总线适配器的 `atomic_req_ready_o` 和双 tag 夹具的 `out_valid`，再附加波形工程并启用逐次暂停。OpenTitan 的 11 次和 Nova 的 4 次停点，其时刻和值与原生 UCLI 逐项一致。
- [x] **暂停在回调中时切换模式。** 真实 VS Code 在 2 ns 第一个变化处断开调试器，保持仿真暂停。以槽末模式重新附加后，在 4 和 6 ns 分别汇总两个命中，无需重新启动 VCS。
- [ ] **原生回调限制。** 运行中切换逐次暂停依赖重编的 VCS VPI 探针和相应对象的有序回调。逐次暂停的状态归档与反向控制仍走 `vcs-ucli`。

证据位于 `/tmp/ww-verdi-bp.FDUbN6/time-policy/vpi-timing-probe/simultaneous`。桌面见 `desktop-exact/verified.json` 和 `desktop-switch/verified.json`，真实工程见 `project-dynamic-verified.json`，Node 回归见 `regression-final-all.log`。类型检查、构建和空白检查通过。Node 回归 251 项通过，366 项跳过。

### 长期对齐批次 458

- [x] **兼容有无事务树根前缀的流路径。** 使用无前缀的 `tb.dense_tree` 复现 Verdi 批处理停在事务树根，未加入目标流。原生行号读取现在按 `$trans_root` 补齐逻辑路径。在另一个复杂分支样本中，两种写法均精确得到同一组 6 行。
- [x] **验收密集多行 FSDB。** 实际 VCS 录波包含 180 笔父事务，每笔带 8 个同时活动的子事务，共 1,620 笔。工作台通过 Verdi 枚举出 9 行，每行 180 个事务 ID，全部与 FSDB 中的 ID 核对。命令行约 59 秒，实际 VS Code 的 Expand using Verdi 约 67 秒显示全部 9 行。
- [ ] **无 Verdi 时的复杂分支行序。** 批次 438 的分支差异仍待用本地算法对齐。原生精确映射仍依赖安装可用的 Verdi Transaction Debug。

证据位于 `/tmp/ww-verdi-branch-activation.lfhU5j/dense-multi/fixed`。流名兼容见 `stream-paths.json`，密集录波逐笔结果见 `verified.json`，实际 VS Code 见 `desktop/native-expand.json`。类型检查、构建和空白检查通过。比较与事务会话定向回归 41 项通过，9 项跳过。

### 长期对齐批次 459

- [x] **防止混合行布局覆盖事务条件。** 同一流的本地层次行和 Verdi 层次行可同时显示。导出时按各自的布局核对可映射行数。两个来源映射到同一个 Verdi 列与行时，相同规则只写一次，单独的筛选和着色可同时保存，冲突规则会显示具体流和行号，避免生成重复键覆盖筛选或颜色。
- [x] **通过真实编辑器核对冲突。** 在复杂分支的同一根事务行，为本地和 Verdi 两种布局设置不同筛选。VS Code 的导出状态显示冲突位置，目标 `.rc` 未创建。定向回归也覆盖同一行的相同筛选合并和着色冲突。

证据位于 `/tmp/ww-verdi-branch-activation.lfhU5j/dense-multi/fixed`。桌面状态见 `desktop-conflict/export-state.png`，比较与事务会话回归见 `regression-final.log`，42 项通过，9 项跳过。类型检查、构建和空白检查通过。

### 长期对齐批次 460

- [x] **独立读者读取 VCS `+fsdb+delta`。** 支持初始空声明快照及带事件序号的变化记录。已验收标量、packed 向量和 real 记录。区间查询保留左边界的全部同刻事件及前值，截断时数值与序号对应。槽末查询在同一 tick 内取最后一笔。
- [x] **和 Verdi 核对同 tick 毛刺。** 原生 nCompare 报告在 5 ns 给出 `510`。实际 VS Code 通过独立读者打开原比较工程，显示基准值 0，待测序列 `1 → 0`。切换为槽末比较后显示零处差异。两个压力样本的每条波形均与 Verdi SDK 逐笔核对时间、值和序号，覆盖 1、2、4 字节序号，最大值为 67,500。未启用 `+fsdb+delta` 的录波继续报告稳定值能力。
- [ ] **独立读者的覆盖边界。** 有序历史依赖信号自身的索引记录。本机 VCS 在启用毛刺、序号或调度区录制时关闭连接优化，录波选项对照见批次 466。其他录波来源的有序连接图仍需实样验证。1.37 GB OpenTitan 录波见批次 461。

证据位于 `/tmp/ww-independent-delta`。桌面见 `desktop/verified.json` 和 `desktop/comparison.png`，SDK 逐笔核对见 `vs-native.json`，原生 nCompare 见 `/tmp/ww-verdi-audit-24.4nxSJQ/oracle-vcs/glitch.nce`。独立 Rust 测试 9 项通过。两种 FSDB 后端均启用后，Node 回归 244 项通过、375 项跳过，见 `node-final.log`。类型检查、构建和空白检查通过。

### 长期对齐批次 461

- [x] **在独立读者打开 1.37 GB OpenTitan FSDB。** 支持该文件的多窗口目录、分块时间字典、跨页声明及长时钟重复计数。397 个文件窗口共包含 1,184,736 条声明。断言声明可在元数据中保留名称、ID 和两位宽度，记录级断言读取仍依赖 Verdi SDK。
- [x] **核对 32 位 tick 边界前后。** 用此前桌面基准的 12 路信号，分别查询录波开始、跨越第 `2^32` tick、5,100,000,000 tick 附近和末尾。独立读者与 Verdi SDK 的 48 次查询均一致，包含 722 个时间和值。覆盖时钟别名、长交替时钟记录以及恒 X 和恒 Z。

- [x] **在实际 VS Code 中操作已打开的录波。** 独立读者加载 12 路信号，完成按作用域搜索、跨越 32 位 tick 边界的游标查询、平移和缩放。两轮首屏约 9.7–10.0 秒，12 路游标取值约 14 秒。
- [x] **全程概览一次解码。** 独立 FSDB 的概览直接扫描稳定值。在该录波上，`passive_clk` 和 `i2s_audio_clk_dv` 的全程 128 桶结果与修改前逐桶一致。一次并行对照中的耗时分别为 19.2→4.3 秒和 17.2→9.9 秒，含进程竞争和文件缓存差异。
- [ ] **大库交互性能。** 游标单点读取和窄视窗历史见批次 462、464。稀疏连接和不同读者的全量桌面性能继续核对。

证据位于 `/tmp/ww-independent-delta`。逐笔记录见 `large-release.json`，汇总见 `large-verified.json`，桌面见 `large-desktop/benchmark-window.json` 和 `large-desktop/large.png`，概览复测见 `overview-verified.json`。独立 Rust 测试 10 项通过，见 `rust-final.log`。同时启用 VCS 逐次断点和两种 FSDB 读者后，Node 回归 247 项通过、372 项按夹具配置跳过，见 `node-final-vcs.log`。

### 长期对齐批次 462

- [x] **游标按 tick 求稳定值。** VS Code 波形读值和 Tcl `wvGetSigValueByTime` 请求单点样本。独立 FSDB 对连接图只读取目标 tick 各驱动的稳定值，再按连接表达式求值。有序和区间查询仍提供事件历史。VCS 组合连接夹具的 23 路信号在 7 次查询中共 161 个值与原历史查询一致，覆盖四态常量、动态选位和两态转换。
- [x] **限定精确路径查找。** 精确路径读取用名称前缀筛选候选，保留大小写、数组位选及转义层次名的核对。OpenTitan 的 12 路查找由 5.8 秒降至约 1.1 秒，两次分别核对的单点读值由 12.4 秒和 7.9 秒降至 0.41 秒和 0.03 秒。两次前后 24 个值一致。
- [x] **在 1.37 GB 原始录波上复验桌面。** 相同的 12 路信号、视窗和 Tcl 操作在实际 VS Code 中通过，两次游标和取值从约 14 秒降至约 9 秒。窄视窗读取和重绘仍计入桌面时间，需要分别测量。

证据位于 `/tmp/ww-independent-delta`。分项计时见 `cursor-before.jsonl` 和 `cursor-after.jsonl`，VCS 对照见 `cursor-expression/verified.json`，VS Code 见 `cursor-desktop/benchmark-cursor-final.json`。类型检查、构建和空白检查通过。Node 回归 248 项通过、371 项按夹具配置跳过，见 `cursor-final-node.log`。独立 Rust 测试 10 项通过。

### 长期对齐批次 463

- [x] **Tcl 精确保留大 tick。** 波形 Tcl 的时间换算使用十进制有理数。游标、标记、缩放和单点查询向查看器传递原始 tick，事件列表按当前时间单位精确输出。普通数字解码和模拟量查询也使用该时间窗。
- [x] **在实际 VS Code 中核对相邻 tick。** 分别打开 VCS FSDB、VCS VCD 和 Verilator VCD。Tcl 对 `9007199254740992..9007199254740994` ps 均返回 `0 1 0`，事件列表保留三个精确时刻。以 ns 输入 `9007199254740.993` 定位同一处变化，游标和值分别为 tick `9007199254740993` 和 `1`，相邻标记为 tick `9007199254740994`。浏览器回归也核对同一尺度下的相邻模拟量值。
- [x] **Tcl UART 的大时间窗。** 精确解码与桌面验收见批次 465。

证据位于 `/tmp/ww-independent-delta/tcl-u64`。真实三种录波的桌面结果见 `verified.json`，浏览器定向测试见 `browser-final.log`，5 项通过。类型检查、构建、空白检查及普通 Node 回归通过。

### 长期对齐批次 464

- [x] **缩小连接图历史重建范围。** 从窗口前一段时间同时读取各驱动的稳定值，在共同边界求值，然后逐 tick 计算后续变化。如果左边界的值仍来自这次求值，继续向前查找原始变化时刻。超过回溯次数时使用全程历史。
- [x] **核对真实 FSDB 的区间和单点历史。** VCS 组合连接夹具的 23 路信号覆盖 55 个时间窗。1.37 GB OpenTitan 录波覆盖 7 个区间或单点、11 个不同信号 ID。两组总计 3,012 个返回事件，时间、值和截断标记均与修改前一致。OpenTitan 跨越 `2^32` tick 的 11 路窄窗曾耗时 7.76 秒，复测约 46 毫秒。
- [x] **在 VS Code 验收交互。** 相同 12 路信号和同一组桌面操作的两次游标取值由约 9 秒降到约 1.1–1.2 秒。录波较早的首个区间仍包含冷读。记录中长期保持不变的连接可能需要全程回溯。

证据位于 `/tmp/ww-independent-delta/range`，逐窗对照见 `verified.json`，桌面见 `desktop/benchmark-range.json`，Node 248 项通过、371 项跳过，Rust 11 项通过。空白检查通过。

### 长期对齐批次 465

- [x] **UART 采样和帧界使用精确时间。** Tcl 与后台内置解码器按整数 tick 和有理数位周期判断采样点。Tcl 可输出带小数的帧终点，事务索引向上取整到 tick。定向回归覆盖超过 `2^53` 的 3 Mbaud 分数帧末及录波结束边界。
- [x] **用实际 VCS 波形核对端点和错误。** VS Code Tcl 和后台解码都读出 `0x53`、`0x52`，第二帧报校验错误。两个相邻帧的共有边界精确保留为 `9007199254752993` ns。浏览器对相同两帧的普通 tick 和大 tick 测试同时核对波形行的解码标签。

证据位于 `/tmp/ww-independent-delta/uart-u64`，真实 VCS 录波见 `serial.vcd`，Tcl 与后台结果见 `verified.json`。浏览器定向测试 4 项通过，类型检查、构建和空白检查通过。

### 长期对齐批次 466

- [x] **分开识别 FSDB 序号和毛刺录制。** 独立读者读取单独启用 `+fsdb+sequential`、`+fsdb+glitch=0`、`+fsdb+glitch=2` 或 `+fsdb+region` 的录波，继续兼容 `+fsdb+delta`、两项组合及普通录波。仅录制毛刺时提供单信号同 tick 顺序，跨信号序号仍缺失。Verdi SDK 后端也根据已验证版本的录波标志启用毛刺读取。
- [x] **对照原生 VCS 和 nCompare。** 两种后端对 16 份 VCS 录波的 270 路信号、1,046 个事件逐项一致，覆盖四态向量和 real。仅启用毛刺录制的比较中，nCompare 在 5 ns 报告 `510`，实际 VS Code 使用任一后端都显示 `1 → 0`，稳定值模式均无差异。
- [x] **核对录波优化边界。** 本机 T-2022.06-SP2 的 `linking_dumping.pdf` 区分毛刺、序号与调度区选项。实际 VCS 日志显示分别启用这些选项会关闭 FSDB_GATE 和 FSDB_RTL。普通录波含连接图，三类有序录波均直接记录索引信号。

证据位于 `/tmp/ww-independent-delta/connection-ordered`。逐笔数据见 `scan.json`，原生差异见 `pulse/glitch.nce`，两个后端的桌面结果见 `desktop/verified.json` 与 `desktop-sdk/verified.json`。Node 251 项通过、371 项跳过，Rust 11 项通过，空白检查通过。

### 长期对齐批次 467

- [x] **核对周期与条件共享的正负时移。** 对同一对 VCS FSDB 分别应用 0、+4、−4 ns，Verdi T-2022.06-SP2 报告 3、1、4 段值差异。+4 ns 的差异为基准侧 9–11 ns、待测侧 5–7 ns，并在待测侧 22–41 ns 报告 `533`。三个结果说明时移还会改变启用区间的配对和耗尽。
- [x] **显示原生比较启动错误。** 无头服务启动环境缺少许可证变量。nCompare 退出码为 1，许可证错误只写到标准输出，原来的错误消息仅包含进程命令。现在保留 nCompare 输出的错误行，并有标准输出独占错误测试。
- [ ] **独立计算带时移的组合触发。** 原生执行及报告读取均支持上述三条规则。独立引擎的时移支持和实测缺口见批次 468。组合触发的同 tick 毛刺计算也待核查。

证据位于 `/tmp/ww-combined-shift.pFjVvn`。在有许可证的无头服务中执行三条 `.ncr`，差异和耗尽记录均与直接导入原生 `.nce` 一致。按当前 MCP 启动环境复跑，新建服务返回原生许可证错误。逐项结果见 `verified.json`。默认 Node 回归 244 项通过、379 项按夹具配置跳过，类型检查、构建和空白检查通过。

### 长期对齐批次 468

- [x] **独立比较器对齐组合触发的时间轴。** 将两侧时钟、条件、记录变化和窗外查询定位到同一个时间轴。输出分别还原为两份录波的原始时间和 tick。周期采样点一致时，支持使能裁剪后的窗口交集。对位于比较窗前的有效使能起点回查波形，`533` 可保留原始起点。
- [x] **核对真实录波。** 75 条 VCS FSDB 对照包含 1 条零偏移基线、正负偏移、共享时钟、独立时钟、周期裁剪、保持窗、数据脉冲以及两侧的 `533`。其中 41 条与 Verdi 的区间、值及耗尽逐项一致。40 条匹配的移位规则在新生成的 Verilator VCD 上也全部复验一致。集中回归同时复验了 OpenTitan 和 Nova 现有组合触发规则。
- [x] **验证 VS Code 定位。** 用独立 FSDB 后端打开保存的 −4 ns 比较工程。差异行将两侧游标定位到基准 13 ns、待测 17 ns。`533` 将待测游标定位到比较窗之前的 8 ns，基准游标保持 13 ns。
- [ ] **完成剩余时移与毛刺。** 其余 34 条仍需原生比较，覆盖对齐后错相的时钟、两侧使能错位时的变化数据以及批次 467 的两个移位多段使能样本。原生比较可在错相的建立窗报告负宽区间，该行为已有实样。组合触发有序毛刺的进展见批次 469。

证据位于 `/tmp/ww-shift-strobe.Z3NDgn`。逐条对照见 `verified.json` 和 `check-final.log`，Verilator 复验见 `verilator/check.log`，VS Code 定位见 `desktop/verified.json`。新增回归覆盖正负时移、两侧不同时间刻度和窗前 `533` 起点。集中 Node 回归 256 项通过、368 项按夹具配置跳过。类型检查、构建和空白检查通过。

### 长期对齐批次 469

- [x] **比较有效窗口内的同 tick 数据毛刺。** nCompare 的建立窗、保持窗和正宽周期窗包含起点并排除终点。独立引擎比较窗口内的中间值，保留两侧变化序号。同一 tick 的零宽 `510` 和持续差异均可保留。用真实数据核对了零宽采样、四态 X 选项、窗口外变化和周期关闭处触发的 `533`。
- [x] **核对同 tick 的时钟与使能变化。** 短时钟脉冲可建立有效采样。同 tick 的单操作数使能在采样时短暂关闭会抑制该次比较。36 条控制信号用例在两个 FSDB 后端均与 Verdi 一致。
- [x] **有序比较支持单侧关闭的周期窗口。** 按移位后的共同起点生成周期窗。两侧的正宽采样点按顺序配对。末尾只有一侧保留正宽窗口时，窗口内的事件不产生虚假的 `533`。到达该侧使能关闭时按本侧原始启用时刻定位 `533`。批次开始时的 40 条移位余项全部通过，另加 50 条持续变化和交换两侧的对照。
- [x] **验证真实录波和 VS Code。** 独立 FSDB 后端与 Verdi SDK 后端各核对 204 条规则，全部与 nCompare 一致。VS Code 的同一条波形在 13 ns 同时展示持续差异和 `1 → 0 → 1` 毛刺。对同一逻辑运行 Verilator 5.054 的 `--trace --timing --sched-zero-delay`，有无该脉冲的 VCD 文件逐字节一致。该录制方式只保存此用例的时间槽末值。
- [ ] **后续边界。** 周期条件和多操作数条件的同 tick 进展见批次 470。多使能窗口配对仍待对齐。

证据位于 `/tmp/ww-gated-glitch.L2TGAp`。两个后端的逐条结果见 `verified.json` 和 `verified-sdk.json`，VS Code 验收见 `desktop/verified.json`，Verilator 录波见 `verilator/base.vcd` 和 `verilator/pulse.vcd`。本批集中 Node 回归 257 项通过、368 项按夹具配置跳过，覆盖 OpenTitan 与 Nova 的组合触发。末尾周期窗口修复后的定向与 Node 回归通过，其中 Node 252 项通过、373 项按夹具配置跳过。类型检查、构建和空白检查通过。

### 长期对齐批次 470

- [x] **周期比较处理孤立的零宽使能。** 使能从关闭状态在同一 tick 打开后关闭时，独立引擎保留原始时刻用于周期采样配对。该事件可对应一个相交的采样窗，遇到超出的采样记录时可生成本侧的 `533`。两个 FSDB 后端分别通过 128 条 VCS FSDB 规则，覆盖两侧互换、选择窗口裁剪、端点和零宽周期采样。VS Code 复验 `533` 定位到待测侧 12 ns。
- [x] **复合条件参与时钟采样。** 仅一个操作数变化时逐笔计算条件。两个操作数在同一 tick 交接使能时，比较器从交接点裁剪时钟的建立窗。两个后端分别匹配全部 24 条时钟规则及 12 条周期规则。两种转储顺序下的 `a || b` 交接均有 VCS 实样。
- [ ] **持续使能内的关闭与重开。** 本机 nCompare 在 15 条单操作数周期规则中进入比较后持续运行，12 秒内均未生成报告。三条裁剪用例以及关闭毛刺比较的 18 条对照均结束。Node 用同一条原生规则复现，取消后收到 `SIGTERM` 退出。复合条件的 10 条已生成报告规则已在批次 471 对齐，两条原生超时仍未取得报告。

证据位于 `/tmp/ww-period-en.s6xGGB`。孤立使能结果见 `verified.json` 与 `verified-sdk.json`，复合条件见 `verified-compound.json` 与 `verified-compound-sdk.json`。原生超时见 `matrix-timeout.log` 与 `compound/oracle.log`，取消复验见 `abort-native.log`。桌面游标见 `desktop/verified.json`。批次 469 的 204 条规则全部复验通过。集中 Node 回归 257 项通过、368 项按夹具配置跳过，覆盖 OpenTitan 与 Nova 的组合触发。类型检查、构建和空白检查通过。

### 长期对齐批次 471

- [x] **处理周期使能的同 tick 重开。** 两侧共同或先后重开时，独立比较器按重开点与周期窗的关系、基准与待测的数据变化和槽末值确定后续采样和本侧 `533` 起点。VCS 样本覆盖毛刺、持续变化和两者混合。两次共同重开的用例保留原生报告的负宽区间，报告达到每信号 100 条的原生上限时标记为截断。
- [x] **原生和桌面复验。** 批次 470 中待对齐的 10 条规则全部匹配。新生成的 572 条 VCS FSDB 规则中有 529 条取得原生报告，独立 FSDB 与 Verdi SDK 的差异和耗尽均逐项一致。其余 43 条原生运行超过采集期限。VS Code 验证了 12 ns 和 13 ns 的 `533` 跳转以及 100 条负宽记录的截断状态。
- [x] **区分录波能力和原生比较超时。** 两条代表规则在本机 Verdi T-2022.06-SP2 中分别运行约 120 秒，消耗约 116 秒 CPU，均无原生报告。Workbench 默认在 120 秒结束该原生进程并显示超时。对同一类样本运行 Verilator 5.054 的 `--trace --timing --sched-zero-delay`，VCD 保存了 8 ns 的正常使能上升，但没有记录此用例同 tick 的关闭与重开或数据脉冲。
- [ ] **扩大重开覆盖。** 重开次数、两侧都有多次持续变化，以及多次错开重开的更复杂序列仍待核对。已复现的原生超时样本仍缺少报告。

证据位于 `/tmp/ww-period-reopen.1wrJ4w`。两组逐条对照见 `verified.json` 和 `verified-sdk.json`，桌面结果见 `desktop/verified.json`、`desktop-staggered/verified.json` 和 `desktop-repeated/verified.json`。原生超时见 `runtime-check/`，Verilator 录波对照见 `verilator/comparison.log`。本批集中 Node 回归 257 项通过、368 项按夹具配置跳过，覆盖 OpenTitan 和 Nova。批次 469 的 204 条规则和批次 470 的 128 条孤立使能规则及 46 条有效复合条件规则全部复验通过。类型检查、构建和空白检查通过。

### 长期对齐批次 472

- [x] **导入 nCompare 的总错误数和每信号错误数上限。** 实现本机 Verdi 手册第 1976 页的 `-maxerror` 和 `-maxerrorpersignal`。默认分别为 1000 和 100，显式 0 解析为 200000。保存并重新打开比较工程时保留上限。多组规则使用 `cmpCompare` 时的总上限，各组分别保留对应信号对的上限。达到上限时在导入报告和 Workbench 比较结果中显示截断。
- [x] **核对值差异、时序违规和条件耗尽的配额。** 原生样本覆盖达到上限时的截断、只出现总错误数警告、多信号共享总上限、负宽重复差异、建立和保持违规、周期违规及 `533`。值差异和时序违规按报告时刻参与配额。已验证的条件耗尽样本在本信号窗的待处理差异之后消耗配额。
- [x] **保留周期采样值差异的宽度。** 无使能条件的周期比较分别记录两侧采样窗的差异起点和结束点，按各自所选区间裁剪。VCS 对照覆盖两侧宽度相同、一侧零宽、两侧宽度不同及所选区间末尾裁剪。
- [x] **修复 OpenTitan 原始 VCS FSDB 的作用域读取。** 两份录波各含 10 个编码为 `0x04` 的 VCS 自动生成作用域。独立 FSDB 读者现在按原有作用域结构解析该编码，记录未知编码和偏移量。原先读取失败的 6 条 OpenTitan 比较现已通过。独立 FSDB 和 Verdi SDK 两个后端均匹配全部 74 条规则。
- [ ] **扩大报告上限核查。** 手册记录原生比较在部分情况下会超报总上限，复杂混合规则的原生出报告顺序仍待扩大验证。

证据位于 `/tmp/ww-period-reopen.1wrJ4w/limits`。原生记录见 `group/oracle.log`、`extra-oracle.log`、`mixed-oracle.log` 和 `width-oracle.log`，引擎逐条对照见 `final-independent-scope.log` 和 `final-sdk.log`。批次 471 的 529 条规则在两种 FSDB 后端再次全部通过。VNC 上的 VS Code 显示 3 条负宽差异与截断状态，见 `desktop/verified.json` 和 `desktop/comparison.png`。带 OpenTitan 与 Nova 夹具的集中 Node 回归 257 项通过、0 项失败、368 项按配置跳过，见 `node-all-final.log`。作用域修复后的 Rust 定向回归 6 项通过。类型检查、构建和空白检查通过。

### 长期对齐批次 473

- [x] **保留每条信号规则登记时的错误数上限。** 原生 `010` 记录确认，`cmpSetSignalPair` 取当时总上限与每信号上限中的较小值。后续调高总上限可恢复随后登记信号的每信号上限。已有信号保留登记时的上限，`cmpCompare` 使用最后设置的全局上限。两个 FSDB 后端均匹配 8 条多信号原生规则。
- [x] **校准独立周期采样的时移和窗口宽度。** 比较引擎按时移方向改变两侧采样起点，保留各自的采样延迟和原始 tick，按本侧选择边界裁剪周期违规宽度。正负方向、超过一整个周期的时移、两侧不同的原始延迟和交换录波方向均有实测。40 条规则通过独立 FSDB、Verdi SDK 和 Verilator 5.054 VCD 对照。真实 VS Code 点击最后一条差异后，基准和待测游标分别为 39 ns 和 37 ns。
- [x] **独立保留时钟和周期触发设置。** 原生允许分两条指令设置，周期启用时优先比较周期。清除一个触发器后将另一个保留，无参数时清除全部。两个 FSDB 后端均匹配其中 7 条可直接重跑的原生规则。另有两条在同一条命令内给定两种触发器的规则，原生与编译器均报错。
- [ ] **补齐混合触发和跨信号报告调度。** 一侧清除周期并回到时钟、另一侧保留周期的样本中，原生在待测侧 24 ns 报告 `533`，独立重放目前未生成该记录。包含零宽开启与另一侧重开的组合样本仍需要扩展。用 144 条多信号时移规则核对同刻记录与总上限，18 条原生记录数超过总上限，部分同刻组合选择了与 Workbench 不同的保留信号。完整报表中的同刻顺序、低上限时的保留记录，以及周期和条件混合组的合并调度仍待对齐。

证据位于 `/tmp/ww-ncompare-quota.8P9BRv`。原生样本见 `phase.jsonl`、`stack.log`、`ties.jsonl`、`mixed.jsonl` 和 `timing.jsonl`。独立后端、Verdi SDK 和 Verilator 的对照分别见 `initial-phase-check.log`、`phase-sdk.log` 和 `verilator/check.log`。桌面见 `desktop/verified.json` 和 `desktop/comparison.png`。批次 471 的 529 条和批次 472 的 74 条规则在两个 FSDB 后端全部复验通过。带 OpenTitan 与 Nova 夹具的 Node 集中回归 257 项通过、0 项失败、368 项按配置跳过，见 `node-all.log`。类型检查和构建通过。

### 长期对齐批次 474

- [x] **比较两侧不同类型的时间触发。** 时钟触发和周期触发各自从选区内取样并按顺序配对。值差异分别保留本侧保持窗或周期窗的宽度。末次配对存在值差异或时序违规时，已耗尽的一侧在最后一个匹配采样点报告 `533`。两个 FSDB 后端均匹配 128 条 VCS 规则，覆盖两侧互换、上升沿、下降沿、双边沿、时移和选区裁剪。
- [x] **保留周期侧叠加的时钟设置。** 一侧单用时钟、另一侧同时启用时钟和周期时，周期窗筛选本侧时钟沿。周期窗结束点可以参与配对。参与的周期窗继续检查原始范围内的稳定性，值差异从时钟沿开始。独立比较在周期侧最后有效的时钟位置报告耗尽。两侧都没有配对事件的样本保留完整状态。428 条叠加规则与原生一致，覆盖零宽周期、部分时钟沿满足周期条件、不同相位和时移。原先漏报的规则在 VNC 上显示待测侧 24 ns 的 `533`，点击后 A 游标到达待测侧 24000 ps。
- [x] **核对录波能力边界。** 同一 RTL 样本的 Verilator 5.054 VCD 通过 340 条规则中的 322 条。余下 18 条均比较 `q`，VCS FSDB 记录的同 tick 数据脉冲在 Verilator 此次 VCD 中只有稳定值 0。
- [ ] **扩大触发组合覆盖。** 额外时钟过滤叠加逻辑使能时仍通过原生 nCompare。两侧各自叠加多种触发器、复杂使能重开以及跨信号同刻调度的剩余行为仍需核查。

原生报告、两个 FSDB 后端逐条结果和 VS Code 验收位于 `/tmp/ww-ncompare-mixed-trigger.s11YQ9`。见 `match-independent.log`、`match-sdk.log`、`compare-verilator.log` 和 `desktop/verified.json`。批次 471 的 529 条和批次 472 的 74 条规则在两种 FSDB 后端全部复验通过。包含 OpenTitan 和 Nova 夹具的集中回归 258 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。类型检查、构建、定向回归和空白检查通过。

### 长期对齐批次 475

- [x] **独立比较时钟筛选的周期触发及逻辑使能。** 一侧叠加时钟和周期、两侧叠加逻辑使能时，先筛选时钟沿，再用使能裁剪建立与保持窗。无共同采样时依原生结果报告 `533`。被筛掉的较早窗口若仍有待处理数据变化，保留耗尽记录，并抑制依赖该数据的后续窗口。按有序 FSDB 读取同 tick 数据脉冲。
- [x] **处理分离的使能窗。** 两路条件分别保留一个互不重叠的时钟窗时，独立比较保留稳定值间的负宽差异，包含一侧只有同 tick 开启脉冲的用例。两种 FSDB 后端分别匹配全部 360 条 Verdi T-2022.06-SP2 原生规则。VNC 上的 VS Code 通过保存的独立比较工程显示 `tb.b` 在 22–27 ns 的值差异和待测侧 24 ns 的 `533`，点击后 A 游标到达 24000 ps。
- [x] **区分录波能力。** 同一 RTL 的 Verilator 5.054 VCD 匹配 328 条。其余 32 条来自此录制模式没有保存的 `tb.en` 同 tick 使能变化或 `tb.q` 同 tick 数据脉冲。
- [ ] **扩大异步窗口覆盖。** 正负时移造成两侧时钟点在统一时间轴上不重合时，32 条对照仍需原生 nCompare。部分重叠且启用时刻不同的使能窗也仍走原生。对应原生规则和结果已归档。

证据位于 `/tmp/ww-ncompare-stacked-gate.zGifld`。两个后端的逐条结果见 `verified-new-independent.json` 和 `verified-sdk.json`，桌面见 `desktop/verified.json`，Verilator 见 `verilator-final.log`。批次 474 的 556 条规则在两个 FSDB 后端全部复验通过。包含 OpenTitan 和 Nova 夹具的集中回归 258 项通过、0 项失败、368 项按配置跳过，见 `node-after-ordered.log`。类型检查、扩展构建和定向回归通过。

### 长期对齐批次 476

- [x] **支持叠加逻辑使能的时钟筛选比较在时移后配对。** 按原始时钟沿次序配对，先判断筛选侧是否保留该沿，再用两侧的使能与时钟区间计算差异。报告保留两侧各自的本地时间坐标。
- [x] **复现前一拍差异对下一拍的影响。** 较早窗口被筛掉，且仍有待处理变化时，按相关时钟沿的先后报告 `533`，并核对下一可配对窗中保持的值。持续差异在同一使能区间跨窗口时可保持为一个区段。两种 FSDB 后端分别匹配全部 225 条原生规则，包括批次 475 的 32 条余项、192 条数据扩展和一条保持值对照。
- [x] **复验桌面与录波能力。** VNC 上的 VS Code 显示 `tb.b` 在基准 24–27 ns 的差异。对应待测区间是 22–25 ns，待测侧 `533` 点击后 A 游标到达 24 ns。Verilator 5.054 的 VCD 对照匹配 224 条中的 204 条，余下 20 条均比较此次 VCD 未保存的同 tick `tb.q` 脉冲。
- [ ] **扩大异步使能覆盖。** 对两侧部分重叠的使能条件另外执行了 96 条原生对照，已有 28 条匹配，68 条待对齐，见 `overlap-check.log` 和 `overlap-oracle.jsonl`。时钟沿数量不同或正宽时钟窗不相交的情况仍待扩大核查。

证据位于 `/tmp/ww-ncompare-shift-pair.jVO68T`。见 `final-independent.log`、`final-sdk.log`、`hold-independent.log`、`hold-sdk.log`、`verilator.log` 和 `desktop/verified.json`。批次 474 的 556 条和批次 475 的 360 条规则在两种 FSDB 后端全部复验通过。包含 OpenTitan 和 Nova 夹具的集中回归 258 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。类型检查和扩展构建通过。

### 长期对齐批次 477

- [x] **配对部分重叠使能条件下的时钟窗。** 每个时钟沿分别检查两侧使能和本侧周期筛选，按可用窗口决定 `533` 所属侧。正负时移时报告保留两侧本地时刻。原先的 96 条部分重叠规则在两种 FSDB 后端全部匹配，包含基准侧和待测侧分别耗尽。
- [x] **保留提前关闭后的差异和耗尽。** 两侧各保留一个互不相交的时钟窗时可报告负宽差异。最后一个配对窗关闭时仍有待处理变化且对侧有未配对时钟时，保留 `533`。新增 144 条提前关闭和时移对照在两个 FSDB 后端全部匹配。
- [x] **复验录波和 VS Code。** Verilator 5.054 VCD 匹配本批全部 240 条规则。VNC 实测为基准侧 24 ns 的 `533`，并验证了一条基准区间从 24 ns 至 13 ns 的负宽报告。点击负宽报告后，两侧游标分别定位 24 ns 和 22 ns。
- [ ] **扩大交替启用和时钟数不同的覆盖。** 两侧反复交替启用、时钟沿数量不同，以及同一对正宽时钟窗因较大时移而分离的情况仍待扩大对照。

证据位于 `/tmp/ww-ncompare-asymmetric-clock.fpbdVc`。两个 FSDB 后端见 `overlap-final-independent.log`、`overlap-final-sdk.log`、`extra-final-independent.log`、`extra-final-sdk.log`。Verilator 见 `verilator.log`，VNC 见 `desktop/verified.json` 和 `desktop-signed/verified.json`。批次 475 的 360 条和批次 476 的 224 条规则在两种 FSDB 后端复验通过。包含 OpenTitan 和 Nova 夹具的集中回归 258 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。类型检查、扩展构建和定向回归通过。

### 长期对齐批次 478

- [x] **处理共同使能下较短的一路时钟。** 两边共有的时钟沿和采样窗一致，且周期筛选保留本侧全部时钟沿时，比较共有采样窗。只有所选区间内出现额外时钟沿时才报告较短一侧的 `533`。报告优先定位到最后一个配对窗结束时或之后的首次录波值变化。没有后续变化时，定位到较短侧最后一个时钟沿。
- [x] **核对普通变化、常量和同 tick 脉冲。** Verdi T-2022.06-SP2 对 VCS FSDB 的 140 条相关规则在两种 FSDB 后端分别全部匹配，覆盖两侧互换、周期筛选放在任一侧、区间结束点变化及毛刺开关。关闭毛刺比较时，已录下的同 tick 变化仍可成为 `533` 的定位点。前一批 240 条规则在两种后端全部复验通过。
- [x] **复验 VNC 和 Verilator 录波限制。** VS Code 打开 `.waveproj` 后显示 `tb.a` 的 10–15 ns、20–21 ns 两段差异，点击待测侧 `533` 将游标定位至 39 ns。Verilator 5.054 VCD 匹配 140 条中的 112 条，其余 28 条均涉及该次 VCD 未记录的同 tick `tb.q` 脉冲。
- [ ] **继续核查交替使能、周期跳沿与时移。** 扩展矩阵共 416 条，两个 FSDB 后端均匹配 214 条，其余 202 条包括反复交替使能、周期筛选有跳沿以及零宽周期窗与时钟沿错开。较大时移下两侧正宽窗分离，以及时钟序列中途缺沿，仍需单独构造对照。

证据位于 `/tmp/ww-ncompare-uneven-clocks.K1Qyki`。原生输入及报告见 `oracle.jsonl`、`oracle-tail.jsonl` 与各规则目录。双后端结果见 `final-independent.log` 和 `final-sdk.log`，逐条记录见 `verified-new-independent.json` 和 `verified-sdk.json`。VNC 见 `desktop/verified.json`，VCD 见 `verilator/verilator.log`。类型检查和扩展构建通过。包含 OpenTitan 和 Nova 夹具的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 479

- [x] **处理周期窗筛掉全部时钟沿的情况。** 时钟数不等时也能继续比较。对侧有符合使能的时钟沿时，筛选侧报告 `533`，以本侧最后一个原始时钟沿的本地时刻定位。本侧在所选区间内无原始时钟沿时，采用本侧区间起点。两侧均无有效采样时，差异和耗尽报告均为空。
- [x] **复验 VCS FSDB、Verilator VCD 和 VS Code。** 零宽或正宽的周期窗与全部时钟沿错开的 592 条规则，在两个 FSDB 后端和 Verilator 5.054 VCD 分别全部匹配。覆盖双方互换、一路在整个录波中停钟、正负时移、使能关闭或晚开，以及时钟沿落在选区终点。VNC 打开 `.waveproj` 得到空差异表和待测侧的 `533`，点击后游标定位到 22 ns。
- [ ] **继续核查周期窗只保留部分时钟沿时的配对。** 复跑批次 478 的 416 条规则，匹配数从 214 增至 262，剩余 154 条。另执行 784 条规则的扩展矩阵，两个 FSDB 后端分别匹配 716 条，其余 68 条均为周期筛选保留部分时钟沿的情况。比如 `short/b_0_0_2_2_21_R_0_gate-gate_20` 的 `533` 两边均为 12 ns，Verdi 的持续差异是 1–15 ns，Workbench 当前止于 5 ns。反复交替使能且仍有保留沿、较大时移使正宽窗分离、时钟序列中途缺沿仍待核查。

证据位于 `/tmp/ww-ncompare-cycle-holes.FChDtm`。原生样本与报告见 `oracle.jsonl`、`oracle-early.jsonl`、`oracle-stopped.jsonl` 和一次原生超时复跑的 `oracle-retry.jsonl`。扩展矩阵双后端结果见 `final-independent.log`、`final-sdk.log` 及 `remaining/` 下的末批结果。上一批回放见 `previous/replay-independent.log` 和 `previous/replay-sdk.log`。VCD 见 `vcd/verilator-final.log` 和 `vcd/verilator-retry.log`，VNC 见 `desktop/verified.json`。类型检查和扩展构建通过。包含 OpenTitan 和 Nova 夹具的回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 480

- [x] **处理有共同使能时的周期跳沿。** 两侧逐一比较首个重合采样窗。当周期筛选侧仅保留这一个窗且仍有持续差异，若所选范围内已无待处理变化，差异可保留至对侧下一时钟窗结束。存在待处理变化时，首个报告止于原配对窗。两侧有效时钟数不等时，`533` 记录有效时钟较少侧的最后一个原始时钟沿。
- [x] **保留稳定差异的区间和方向。** 覆盖 20 ns、30 ns 周期筛选与 10 ns 原始时钟叠加后的持续差异，包括筛选从第一或第二个原始沿开始、两侧时钟数不同，以及基准侧筛选发生的有符号差异。两种 FSDB 后端和 Verilator VCD 各匹配本批的 504 条原生规则。VNC 显示 1–15 ns 以及起点为 40 ns、终点为 35 ns 的两条差异，点击第二条后，两侧游标均定位到 40 ns。
- [ ] **继续核查多窗内的同 tick 变化和不同使能。** 批次 479 的 784 条规则中，匹配数从 716 增至 768，两种 FSDB 后端均剩 16 条涉及同 tick 脉冲和多个配对窗的规则。批次 478 复跑匹配 270 条，余 146 条。反复交替使能、较大时移使正宽窗分离和时钟序列中途缺沿仍待核查。

证据位于 `/tmp/ww-ncompare-sparse-clocks.rXZkLI`。原生结果见 `oracle.jsonl`、`oracle-single.jsonl` 和 `oracle-moving.jsonl`，FSDB 双后端结果见 `final-independent.log`、`final-sdk.log` 和 `previous478/`、`previous479/` 中的回放记录。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 夹具的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 481

- [x] **保留周期筛选下多个配对窗的同 tick 毛刺。** 两侧持续使能，首个保留沿对齐且周期筛选保留本侧末沿时，对回到原值的同 tick 变化按基准侧采样窗配对。基准侧保留原始时钟时，后续黄金窗内的基准毛刺保留同一时刻和事件顺序。基准侧被周期筛选时，后续黄金窗检查开窗时刻。部分开窗边界的差异按原生结果保持到窗尾。关闭毛刺比较时仍保留相应的 `533`。
- [x] **双 FSDB 后端复验前两批。** 批次 479 原先剩余的 16 条规则全部通过，完整矩阵 784 条匹配。批次 480 的 504 条规则全部通过。VNC 实测显示 `tb.q` 在 11 ns 和 23 ns 的同 tick 差异，点击 `533` 后游标定位到 42 ns。
- [ ] **扩展到周期相位、较早关闭和不等长序列。** 新增 144 条多信号原生规则，独立 FSDB 后端匹配 49 条，SDK 匹配 46 条，双方共同匹配 46 条。剩余差异包括首个保留沿未对齐、末个原始沿被筛掉以及待测侧周期筛选后基准侧先耗尽。实测 Verilator 5.054 VCD 中 `q`、`p1` 和 `p10` 只有初值记录，录波未保留对应的同 tick 脉冲。VCD 在这组矩阵中匹配 26 条，均为关闭毛刺比较的规则。

批次 478 的 416 条规则在两个 FSDB 后端回放均匹配 278 条，剩余 138 条，见 `prior478/`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 夹具的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

证据位于 `/tmp/ww-ncompare-sparse-pulses.t5vjBL`。新增原生规则与报告见 `oracle.jsonl` 和 `oracle/`，双后端见 `confirmed-independent.log` 和 `confirmed-sdk.log`。批次 479 见 `prior/` 与 SDK 在 Tcl 解释器退出后的重跑记录 `prior-retry/sdk.log`，批次 480 见 `prior480/`。VCD 见 `vcd/verilator-final.log`，VNC 见 `desktop/verified.json`。

### 长期对齐批次 482

- [x] **处理首沿错位与末沿被筛掉时的同 tick 毛刺。** 覆盖首个保留沿从对侧第二个沿开始的情况。后续窗在基准侧筛选时使用对侧时钟窗的结束位置，因此可保留有符号区间，例如从 60 ns 到 35 ns。基准侧未筛选时，仍可在基准时钟窗内报告基准侧的同 tick 变化。
- [x] **复现同组信号对顺序对 `533` 锚点的影响。** 持续使能的多窗比较中，筛选侧先耗尽且最后一个原始沿被筛掉时，同组第一对以最后一个原始沿定位，后续信号对以最后一个保留沿定位。新增的 336 条单对规则和 32 条信号顺序置换规则在两个 FSDB 后端全部匹配。VNC 显示 82 ns、62 ns、62 ns 三个锚点，点击 62 ns 后游标到达该时刻。
- [ ] **继续核查单保留沿时的组内定位与基准侧提前耗尽。** 批次 481 的 144 条多信号矩阵在两个 FSDB 后端均匹配 84 条，剩余 60 条。Verilator 5.054 VCD 在本批新增的 368 条规则中匹配 300 条。其余 68 条的 `533` 一致，VCD 缺少 Verdi 报告所用的同 tick 脉冲。

证据位于 `/tmp/ww-ncompare-strobe-phase.XggJbl`。原生报告见 `oracle.jsonl` 和 `late.jsonl`，双后端见 `final-independent.log` 和 `final-sdk.log`，上批矩阵见 `matrix/`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 夹具的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 483

- [x] **处理单个保留沿的组内锚点。** 首沿对齐时，同组第一对的 `533` 保留最后一个原始沿。后续信号对以筛选侧首次录波变化定位，恒定信号采用选区起点。原生位置可以晚于选区终点。首沿错位时，后续信号对采用保留沿，开窗处的毛刺可保持至窗尾。
- [x] **处理基准侧先耗尽时的毛刺和锚点。** 在基准侧最后可用的时钟窗内比较毛刺，按仍待处理的录波变化定位 `533`。关闭毛刺比较时也保留原生耗尽位置。原来 144 条多信号规则和新增 240 条原生规则在两个 FSDB 后端均全部匹配。VNC 实测同组锚点为 4 ns、22 ns、33 ns，点击后游标到达比较选区 31 ns 之外的 33 ns。
- [ ] **核查其它时钟和使能组合。** 继续复现反复交替使能、时移后两侧正宽窗分离和中间缺沿。Verilator 5.054 的 VCD 对新增 240 条规则匹配 106 条，其余 134 条的差异涉及录波未保留的同 tick 变化，包括关闭毛刺显示时依赖原始事件的 `533` 定位。

证据位于 `/tmp/ww-ncompare-group-tail.trLVai`。原生输入和报告见 `oracle.jsonl` 与 `oracle/`，双后端见 `completed-independent.log` 和 `completed-sdk.log`，上批 144 条矩阵见 `matrix/`。批次 482 的 368 条规则在两个 FSDB 后端复验全部通过，见 `prior482/`。VCD 见 `vcd/final-verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 夹具的最终回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 484

- [x] **比较互补使能下交替出现的采样窗。** 两侧条件覆盖整个选区，且时钟窗依次交替时，按两侧有效窗数决定 `533`。保留 Verdi 报告的普通区间和起点晚于终点的有符号区间。首次采样值相同时，检查第二对窗所对应的保持值。同组后续信号对的耗尽位置采用耗尽侧的最后有效沿。
- [x] **使用 VCS FSDB 和 Verilator VCD 核对可见结果。** 两个 FSDB 后端和 Verilator 5.054 VCD 均匹配本批 416 条 Verdi 原生规则。覆盖两侧互换、录波时钟数量不同、使能在时钟窗外或窗内切换、多个区间结束点和不同的数据变化时刻。VNC 显示 `tb.b` 的 10–18 ns 差异，点击 `533` 后游标定位到 22 ns。
- [ ] **扩大到非互补使能与缺沿。** 批次 478 的 416 条规则在独立 FSDB 后端复跑匹配 306 条，余 110 条，包含使能部分重叠、交替时又滤掉周期沿的组合。较大时移导致的正宽窗分离和时钟中间缺沿仍待核查。

证据位于 `/tmp/ww-ncompare-alternating.XdI7pK`。原生结果见 `oracle.jsonl` 和 `steps.jsonl`，双后端见 `final-independent.log` 和 `final-sdk.log`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。批次 477 的 240 条规则在独立 FSDB 后端复验通过，见 `prior477/independent.log`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 485

- [x] **比较正时移后分离或相接的正宽时钟窗。** 在两侧持续使能、待测侧周期筛选保留全部原始沿的场景下，保留分离采样窗的普通区间和起点晚于终点的有符号区间。仅在端点相接时可单独报告 `533`。待测侧时钟沿位于比较选区末端时，可用该采样窗关闭前一个保持差异。
- [x] **复验两侧本地坐标。** 两种 FSDB 后端和 Verilator VCD 均通过本批修复的 52 条 Verdi 原生规则。VNC 显示基准侧起点 30 ns、终点 29 ns 的差异，点击后基准和待测游标分别定位到 30 ns 和 26 ns。
- [ ] **继续核对负时移与部分重叠。** 本批 528 条原生规则在两种 FSDB 后端均匹配 319 条，剩余 209 条。待核查场景包括负时移、正时移后仍有小幅重叠、不同使能，以及采样窗末端出现数据变化时的 `533`。

证据位于 `/tmp/ww-ncompare-disjoint-shift.iijNBG`。原生输入和报告见 `oracle.jsonl`、`edge.jsonl` 及对应规则目录，两个 FSDB 后端见 `confirmed-independent.log` 和 `confirmed-sdk.log`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 486

- [x] **处理两侧持续使能、周期筛选保留全部原始沿时的窄重叠。** 按时钟沿顺序配对，逐窗输出差异。滞后侧保持开窗值，领先侧继续处理窗内变化。基准时钟领先时，首次对齐后以基准侧采样窗比较后续值。有效沿数不同时，`533` 使用较短侧的最后原始沿。
- [x] **复验正负时移及同 tick 开窗行为。** 上批 528 条规则在两个 FSDB 后端均从 319 条增至 397 条匹配。新增 100 条边界与数据规则全部匹配，另有 20 条多信号脉冲规则匹配 19 条。VNC 显示两段差异 3–5 ns 与 10–15 ns，点击第二段后基准游标到达 10 ns，待测游标到达对应的 17 ns。
- [ ] **扩大窗尾数据相关的 `533` 覆盖。** 新增多信号矩阵剩余一条待对齐。差异行一致，原生将最后一个基准窗内的部分 `533` 定位到毛刺时刻。旧矩阵仍有 131 条待对齐，包括较大重叠、分离的负时移窗和不同使能组合。Verilator VCD 对窄重叠的 212 条规则匹配 177 条，其余 35 条涉及同 tick 脉冲规则。

证据位于 `/tmp/ww-ncompare-shifted-overlap.Jc7osV`。新增原生对照见 `oracle.jsonl` 和 `pulse-oracle.jsonl`，双后端见 `confirmed-independent.log` 和 `confirmed-sdk.log`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 487

- [x] **处理两侧持续使能时的较大重叠与时钟耗尽。** 正负时移后的重叠窗按时钟沿配对。基准时钟领先时，首次之后从基准侧开窗位置继续比较。一路少一个时钟沿时，最后一个仍在持续的差异可以保持到较晚的配对窗尾。若耗尽侧在最后一对窗附近出现变化，则以实际变化决定 `533` 锚点和最后差异的关闭位置。
- [x] **复验窗尾同 tick 脉冲。** 上批剩余的多信号规则通过，20 条脉冲规则均与 Verdi 匹配。旧 528 条矩阵在两个 FSDB 后端从 397 条增至 479 条匹配，100 条边界与数据扩展继续通过。VNC 显示最后一段差异为 40–43 ns，点击 `533` 后游标到达 40 ns。
- [ ] **继续核对剩余的时移和使能组合。** 旧矩阵剩余 49 条，包括负时移使两个正宽窗分离，以及时移和不同使能叠加。其中 `a_0_0_2_2_55_R_-9_gate-gate` 的最后差异在 Verdi 中为 30–34 ns，Workbench 当前为 30–33 ns，两边均将待测侧 `533` 定位到 39 ns。Verilator VCD 对较大重叠的 144 条规则匹配 111 条，其余包括上述一条区间差异及 32 条涉及 VCD 未记录同 tick 脉冲的规则。

证据位于 `/tmp/ww-ncompare-overlap-tail.hlg2YO`。FSDB 对照见 `verified-independent.log` 和 `verified-sdk.log`，逐规则结果见 `verified-new-independent.json` 和 `verified-sdk.json`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、扩展构建和定向回归通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 488

- [x] **对齐两侧持续使能、基准周期筛选下的负时移分离窗。** 仅剩一个待测时钟沿时，两侧保持第一次待测开窗处的值，并在待测窗尾结束比较。存在后续待测时钟沿时，首段比较延伸至下一基准窗尾。基准侧在自己的窗再次打开前保持首段初值，之后恢复有序变化。待测侧在每个比较窗分别取开窗值，`533` 保留待测侧本地时刻。
- [x] **原生波形与桌面验收。** 两种 FSDB 后端均通过原有 32 条负时移规则、新增 60 条选区和数据组合、16 条开窗间隙探针，以及前批 120 条扩展规则。原有 528 条矩阵从 479 条增至 511 条匹配。VNC 中，`tb.b` 的基准差异为 6–15 ns，点击 `533` 跳到待测波形 22 ns。Verilator VCD 重放 92 条规则，其中 81 条匹配，另外 11 条涉及 VCD 未记录的同 tick 脉冲。
- [ ] **继续对齐剩余时移用例。** 原有矩阵剩余 16 条不同使能与时移组合，以及 `-9 ns` 规则的一条窗尾偏差。已用原生 nCompare 额外核对 48 条不同使能和选区组合，记录了候选耗尽点和末段关闭时刻随选区变化的结果。

证据位于 `/tmp/ww-ncompare-negative-shift.9ElWjQ`。FSDB 对照见 `confirmed-independent.log` 和 `confirmed-sdk.log`，原生探针见 `gap-oracle.jsonl` 和 `gated-oracle.jsonl`。VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 489

- [x] **对齐负时移重叠窗的末段关闭与耗尽定位。** 待测数据在最后一对采样窗之前或之内变化时，分别计算差异区间的结束时间和待测侧本地 `533` 锚点。候选侧启用周期筛选且变化在候选采样窗打开时已生效，末段可以保持到周期窗尾。VNC 实测原有 `-9 ns` 用例的末段为 30–34 ns，点击 `533` 跳到待测侧 39 ns。
- [x] **对齐正时移后双方交替使能的采样。** 已使能的候选窗与随后的基准窗重叠时，在重叠起点取两侧的值并保持到该段窗尾。各段分别报告，采样窗仅相接时没有差异区间。原有矩阵通过 516/528 条，两种 FSDB 后端均通过 150 条新增交替使能规则和 24 条末段变化位置探针。Verilator VCD 重放的 150 条交替使能规则和 12 条 `-9 ns` 规则均与原生报告一致。
- [ ] **继续对齐三种未覆盖的使能与时移组合。** 原有矩阵剩 12 条，分别为 `+6 ns` 时基准持续使能、`-6 ns` 时基准持续使能、`-6 ns` 时双方交替使能。另有 192 条扩展时移规则中的 2 条 `+8 ns` 选区边界待对齐，以及 70 条 setup、hold、周期窗宽探针中的 11 条待对齐。已补采 54 条使能与数据变化组合和 24 条正时移选区末点对照。

证据位于 `/tmp/ww-ncompare-mixed-gates.eSIwZr`。FSDB 对照见 `verified-independent.log` 和 `verified-sdk.log`，VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。补采的原生报告索引见 `asymmetric/oracle.jsonl` 和 `positive/oracle.jsonl`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 490

- [x] **对齐负时移下候选侧间歇使能的采样与耗尽。** 首个候选使能窗和领先的基准窗配对。候选起始使能时，后续从候选使能打开处取值并保持到该段结束，基准侧交替使能时仍读取窗内的有序变化。候选起始关闭时，后续打开的使能可以推进候选数据，差异结束仍由基准侧已排队的窗决定。选区末点恰有使能的候选沿时，将其纳入计数。待配对的基准沿更多时，`533` 定位到候选侧最后一个选区内时钟沿。
- [x] **双后端、VCD 和桌面验收。** 原有 528 条波形比较规则从 516 条增至 524 条匹配。两种 FSDB 后端均匹配 248 条负时移扩展规则，覆盖选区、使能相位、长录波、同 tick 毛刺和重开时的数据变化。Verilator VCD 重放 128 条，123 条匹配，另 5 条对应 VCD 未记录的同 tick 脉冲。VNC 显示交替使能用例的差异为 4–5 ns 和 22–25 ns，点击 `533` 跳到候选波形 42 ns。
- [ ] **继续核对正时移候选侧间歇使能。** 原有矩阵余下 4 条同为 `+6 ns`、基准持续使能、候选侧间歇使能。还需核对批次 489 记录的 13 条扩展窗边界。已补采 90 条正时移相位和选区末点原生对照，见 `leading/oracle.jsonl`。

证据位于 `/tmp/ww-ncompare-asymmetric-shift.Tz7fV1`。两种 FSDB 后端见 `verified-independent.log` 和 `verified-sdk.log`，VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 491

- [x] **对齐正时移下基准持续使能、候选间歇使能。** 首次按两侧有效采样窗的交集比较。候选重新使能后从开窗值比较，持续差异可由后续基准窗关闭。选区边界和候选时钟推进决定关闭时间及候选侧 `533` 锚点。较长录波也覆盖了候选新开窗落在基准已排队窗尾之后的报告行为。
- [x] **原有 528 条比较规则全部匹配。** 独立 FSDB 和 Verdi SDK 的逐条输出一致。90 条选区与相位探针、120 条长录波规则、54 条使能和数据变化组合均匹配。Verilator VCD 对本批正时移抽取的 124 条规则全部匹配。VNC 实测两段差异为 10–11 ns 和 24–35 ns，点击 `533` 到达候选波形 42 ns。
- [ ] **继续核对选区外数据推进与窗边界。** 新增 30 条数据变化探针中有 1 条差异。基准信号到 75 ns 才变化，选区于 55 ns 结束，Verdi 报告 44–45 ns 差异，Workbench 对 42 ns 的候选 `533` 定位一致。批次 489 的 13 条扩展窗边界仍待对齐。补跑的 24 条正时移选区末点探针中 18 条匹配，余下 6 条为同一组选区边界问题的不同末点，其中一条已在批次 489 的矩阵中出现。

证据位于 `/tmp/ww-ncompare-leading-shift.IYBSHV`。双 FSDB 后端见 `verified-independent.log` 和 `verified-sdk.log`，扩展窗边界见 `boundaries.log`，VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 492

- [x] **对齐周期窗较宽时的首段关闭。** 负时移且基准侧按周期筛选时，首个重叠窗可以延长到该周期窗的关闭时刻，最长保持 setup 与 hold 的总宽度。窗内的数据变化仍可提前结束差异。较宽周期窗的桌面用例显示首段 1–6 ns、末段 30–33 ns，点击 `533` 跳到候选波形 39 ns。
- [x] **对齐正时移的末点采样和末段取值。** 基准时钟沿恰好落在选区末点时仍可配对，比较裁剪在选区末点，末段只读开窗值。原生对照还确认，在候选沿与最后一个基准窗开口重合、先前报告过差异、倒数第二窗没有持续差异时，Verdi 可用选区外的候选待处理变化比较末段。
- [x] **双后端复验。** 原有 528 条全部匹配。两种 FSDB 后端均通过 192 条时移扩展、24 条正时移选区末点规则和 268 条新增的周期宽度、待处理变化与末点时钟探针。Verilator VCD 重放 144 条，其中 120 条匹配，其余 24 条涉及该 VCD 未记录的同 tick 脉冲。
- [ ] **继续核对时钟间距与窗宽的边界。** 批次 489 的 13 条剩余规则已对齐 7 条。70 条窗宽探针仍有 6 条待对齐，均为 `-8 ns`，且配对沿的间距为采样窗宽度的一半。批次 491 中另有 1 条基准侧选区外变化导致提前报告的规则待核对。

证据位于 `/tmp/ww-ncompare-aperture-boundaries.kJ8XYy`。原有矩阵见 `verified-independent.log` 和 `verified-sdk.log`，扩展矩阵见 `verified-boundaries-final.log` 和 `verified-boundaries-sdk.log`，VCD 见 `vcd/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 493

- [x] **对齐已复现的半窗宽采样边界。** 配对沿间距为采样窗宽度一半时，hold 大于该间距的用例继续处理窗内变化，hold 等于该间距的用例在基准开窗时取候选值并保持。70 条原有窗宽规则全部匹配。VNC 显示首段 2–5 ns、中段 11–13 ns、末段 31–34 ns，点击 `533` 到达候选波形 39 ns。
- [x] **对齐候选重开时读取基准待处理变化的用例。** 候选流保持且选区内没有基准变化时，复现的 Verdi 规则可用选区外首个基准变化报告候选重开窗的差异。96 条新增正时移选区对照和前批 30 条变化探针全部匹配。Verilator 5.054 生成的 VCD 复验 72 条无同 tick 脉冲的规则，全部匹配。
- [x] **扩大后的半窗宽参数范围。** 160 条 setup、hold、时移方向及选区组合已在批次 494 全部对齐，批次 597 使用当前两种 FSDB 后端复验通过。

证据位于 `/tmp/ww-ncompare-half-width.xjdzQ8`。原有矩阵见 `verified-independent.log` 和 `verified-sdk.log`，扩展对照见 `extended-independent.log`、`extended-sdk.log` 以及逐条结果 `extended-new-independent.json`。VCD 见 `verilator/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 494

- [x] **对齐半窗宽边界的时移方向、周期筛选侧和选区长度。** 在同时使能且配对沿间距为 setup 与 hold 总宽度一半的用例中，根据 hold 与沿间距的关系选择连续读取窗内变化或逐窗取值。按筛选侧计算开窗和关闭时刻，并覆盖选区内两侧沿数相等、相差一沿的用例。
- [x] **对齐正时移的末段耗尽。** 基准侧先耗尽时，将基准窗开口前已待处理的变化计入末段。差异关闭从该段实际取值时刻计算 hold，`533` 跳转沿用同一基准时刻。VNC 显示末段 40–43 ns，点击 `533` 到达基准波形 40 ns。
- [x] **复验此前 81 条差异。** 160 条半窗宽探针现全部与 Verdi 一致，此前返回不支持的 24 条也通过。独立 FSDB 与 Verdi SDK 的原有 528 条比较规则及前两批重跑的 190 条扩展规则均匹配。Verilator 5.054 生成的 VCD 复验其中 120 条无需同 tick 脉冲的半窗宽规则，全部匹配。

证据位于 `/tmp/ww-ncompare-half-width-sweep.7GKlHM`。原有矩阵见 `verified-independent.log` 和 `verified-sdk.log`，扩展矩阵见 `verified-extended-independent.log` 和 `verified-extended-sdk.log`。VCD 见 `verilator/verilator.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 259 项通过、0 项失败、368 项按配置跳过，见 `node-verified.log`。

### 长期对齐批次 495

- [x] **导入 `cmpSetSignalPair` 的信号模式并配对二维数组元素。** 源模式可分别捕获两个下标，目标模式可重新计算两个坐标。实测 `%d` 只捕获数字，匹配负坐标时在模式里写出负号。两条模式可在同一比较里分别选择正负坐标，并保存到 `.waveproj`。
- [x] **原生报告与桌面复验。** 七条规则分别用 VCS 生成的 FSDB 和 Verilator 5.054 生成的 VCD 复跑，并与 Verdi T-2022.06-SP2 的配对数、区间和值核对。独立 FSDB 和 Verdi SDK 结果一致。组合规则配对 6 个元素，仅在 2–5 ns 报告 `matrix_a[-1][1]` 对 `matrix_b[5][0]` 的 `0100` 对 `0101`。VS Code 重开保存的工程后点击结果，两边 A 游标均到 2000 ps。
- [ ] **继续核对整数组和打包子向量聚合。** 原生宽泛总线模式可按声明聚合数组，Workbench 的两个 FSDB 读者在实测夹具中提供元素记录。要求在元素后继续捕获声明位宽的两条规则现显示 `unsupportedArrayDeclaration` 诊断。数组聚合的报告单位和不同录波布局的配对仍待核查。

证据位于 `/tmp/ww-ncompare-multidim.FhlzUm`。原生对照见 `native-comparison.log`，原始规则和报告在 `rules`，VNC 见 `desktop/verified.json`。原有 528 条比较规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 260 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 496

- [x] **比较已录下的整数组、单行和打包子向量。** 裸名和明确声明范围可选择聚合。名称主体固定且捕获完整范围的模式也可选择聚合。比较按录波目录中的声明顺序验证元素遍历，按时刻合并各成员的稳定值，并以原生声明范围为差异单位。实测包含负起点升序与正起点降序的二维数组。点击桌面差异后，两侧展开实际波形成员并跳到差异时刻。
- [x] **原生对照。** VCS FSDB 的 7 条有效规则在独立 FSDB 与 Verdi SDK 均与原生报告一致。另有 3 条原生报告匹配不到整组信号并给出警告的规则，Workbench 同样报告配对或信号缺口。各 5 条规则使用 Verilator VCD 对 VCD、VCS FSDB 对 Verilator VCD 重放，区间和值均匹配。桌面将 `matrix_a[-1:1]` 与 `matrix_b[5:3]` 的 24 位差异报告为 2–5 ns，点击后两侧游标均到 2000 ps。
- [ ] **继续核对原生的聚合枚举和录波布局。** 跨对象的通配模式仍需核对 Verdi 在整组与内层声明间的枚举优先级。当前聚合比较使用可验证连续顺序的录波成员与稳定时刻值。裁剪录波造成的缺失维度、扁平打包向量的原始维度绑定及跨成员有序事件仍待覆盖。

证据位于 `/tmp/ww-ncompare-array-aggregate.mYIldR`。对照见 `verified.log`，原生规则和报告在 `rules`，桌面见 `desktop/verified.json`。原有 528 条比较规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 260 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 497

- [x] **对齐通配模式下的聚合声明选择。** 裸名通配与声明范围模式可以匹配整组。实测 `[%d:%d]` 范围通配在最外层声明含负下标时继续枚举非负下标的子组。已选聚合的录波叶子不再重复配对。逐元素坐标规则继续匹配独立元素。
- [x] **原生与桌面验收。** 8 条有效规则在独立 FSDB、Verdi SDK 和 Verilator VCD 上均通过配对数、区间与值的对照，3 条原生零匹配规则保留诊断。VS Code 重开通配规则的工程得到同样 5 条差异，点击 `matrix_b[5:3]` 后两边游标均到 2000 ps。
- [x] **核对聚合同 tick 报告值。** VCS `+fsdb+delta` 下两个 FSDB 后端返回相同的跨成员序号。实测聚合值在 5 ns 为 `00 → 10 → 11 → 01 → 00`。原生 `-glitch T` 报告一条零宽 `00 → 11`，`-glitch F` 无差异。不同中间值和双侧变化的对照结果见批次 498。

证据位于 `/tmp/ww-ncompare-array-wildcard.WdDDgU`。通配对照见 `verified.log`，桌面见 `desktop/verified.json`，聚合毛刺及序号见 `ordered/`。原有 528 条比较规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 260 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 498

- [x] **整数组同 tick 毛刺比较。** 在无条件时间窗中按各成员在同一 tick 内的第几次变化组装比较值，已无后续变化的成员沿用末值。两个成员各脉冲一次会组成 `11`，即使它们在实际录波中的高电平从未重叠。打包向量按自身录下的值比较。`-glitch F` 按 tick 的最终值比较。
- [x] **对照两种 VCS FSDB 录波模式。** 24 对信号包含单成员与多成员毛刺、双侧成员写入顺序不同、重复脉冲数不同及稳定值有差异。独立 FSDB 与 Verdi SDK 均复现原生 `-glitch T` 的 26 条报告和 `-glitch F` 的 2 条报告。仅录各信号有序变化的 `+fsdb+glitch=0` 也通过。比较窗从毛刺 tick 开始时结果一致。整数组和打包向量互配的 24 对信号开启毛刺时有 29 条报告，关闭时有 2 条报告，两个后端均匹配原生。VNC 点击整数组 `00` 对 `11` 的差异后，两边 A 游标均到 5000 ps。
- [ ] **继续核对聚合与原始声明绑定。** 条件窗、触发采样、按时钟对齐及聚合毛刺与 RTL 根因追踪的关联尚待对照。裁剪录波与扁平布局中被省略的维度信息见批次 496。Verilator 的槽末 VCD 仅提供每个 tick 的最终值，同 tick 毛刺的 VCD 回归使用含完整变化的测试录波。

证据位于 `/tmp/ww-ncompare-array-ordered.fDnfKz`。原生与两后端对照见 `verified-*.log`、`glitch-only/`、`boundary/` 和 `mixed/`，VNC 见 `desktop/verified.json`。原有 528 条规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 261 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 499

- [x] **同步条件窗内比较整数组毛刺。** Workbench 按两侧实际录下的条件开关确定比较范围。条件在毛刺所在 tick 打开时也能比较该 tick 的变化。持续差异沿用首次不匹配的值，并在条件关闭时结束。关闭毛刺比较时仍按稳定值读取。
- [x] **整数组周期采样和稳定性检查。** 零宽周期取采样 tick 的最终值。非零周期宽度报告窗内变化，包括最终恢复原值的脉冲；本次 `-glitch T` 和 `-glitch F` 均和原生的 34 条 `532` 报告匹配。同步条件与时钟的组合规则关闭毛刺后也通过本次对照。
- [x] **原生和桌面复验。** VCS FSDB 的 9 条规则各配对 24 对信号，独立 FSDB 与 Verdi SDK 均匹配 Verdi T-2022.06-SP2 的配对数、差异区间和值、稳定性报告的侧别及区间。VNC 重开保存的条件比较工程，点击零宽的 `00` 对 `11` 差异后，两侧游标均到 5000 ps。
- [x] **Verilator 录波复验。** Verilator 5.054 的 VCD 回放 5 条稳定比较规则，整数组和打包向量的报告均匹配 VCS FSDB 上的原生对照。Verdi 的 `vcd2fsdb` 转换保留了此次打包向量比较，原生对转换后文件的裸名规则只配对了打包向量。Verilator 的槽末 VCD 用于稳定值复验。
- [ ] **对齐两侧独立条件窗与边沿采样。** 两侧条件打开时间不同的毛刺探针表明，原生报告还会反映各侧独立建立的初始状态。纯时钟的默认单位与采样边界实现见批次 500。开启毛刺的时钟加条件规则仍待核对。

证据位于 `/tmp/ww-ncompare-array-sampling.4HguYf`。原生对照见 `verified-*.log`，未对齐探针见 `independent-gate-T/`、`clock-T/`、`setuphold-T/` 和 `combined-T/`，VCD 见 `verilator/verified-vs-vcs.log`，VNC 见 `desktop/verified.json`。原有 528 条规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 261 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 500

- [x] **对齐时钟触发的默认 setup/hold 单位。** 省略的 setup 和 hold 各取基准波形的 20 tick，`cmpSetTimeUnit` 可覆盖该单位，显式零宽保留。Workbench 在保存的比较工程中保留省略项的语义，从基准录波解析单位。实测 1 ps、10 ps，以及两种精度互换。
- [x] **支持整数组的纯时钟边沿比较。** 单次采样 tick 变化直接取末值。开启毛刺后，采样 tick 内的多次变化可产生 `530`。恢复原值的脉冲需要采样边界两侧都有非零窗口。setup 与 hold 的窗内脉冲在两种毛刺选项下均触发稳定性检查。采样差异沿用 hold 宽度，在比较范围末尾截断。
- [x] **原生、VCD 和桌面复验。** 两个 FSDB 后端各验证 20 条规则，同精度和混合精度的 `510` 差异均匹配。同精度的 16 条规则中，`530` 和 `531` 的侧别、区间和数量也全部匹配。Verilator VCD 的 3 条稳定规则与 VCS FSDB 的原生对照匹配。VNC 点击待测整数组 `tb.c[1:0]` 的 4.98–5 ns setup 违例后，游标到达实际变化时刻 5 ns。
- [x] **核对混合精度原生单侧报告。** 两条混合精度毛刺规则中的待测侧 `530` 记录使用待测侧 tick 数和基准侧单位后缀。导入修复和四种记录的交叉验证见批次 501。
- [ ] **核对组合触发。** 纯时钟的同 tick 边沿见批次 502。开启毛刺的时钟加条件窗口仍待核查。

证据位于 `/tmp/ww-ncompare-clock-boundary.00x7Hx`。原生对照见 `verified-*.log`，Verilator 回放见 `verilator/verified.log`，VNC 见 `desktop/verified.json`。原有 528 条规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 262 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 501

- [x] **修复混合精度 .nce 单侧记录的显示和跳转。** 原生 Verdi T-2022.06-SP2 的混合精度警告出现时，按报告侧的 tick 解释带基准单位后缀的 `530`、`531`、`532` 和 `533` 字段。导入的起止时间、本地 tick 和窗口归属随之对应到实际波形。
- [x] **原生与桌面复验。** 32 份 VCS 录波上的原生报告共 240 条单侧记录。覆盖 1 ps 与 10 ps 同精度、混合精度互换和两侧交换驱动，导入的物理区间与同精度原生对照一致。VNC 打开混合精度的原生报告，待测侧 hold 违例显示为 5–7 ns，点击跳到待测波形的 500 tick，也就是 5 ns。

证据位于 `/tmp/ww-ncompare-mixed-reports.IgMTau`。原生对照见 `audit.log`，桌面见 `desktop/verified.json`。批次 500 的两条混合精度毛刺规则，各 34 条稳定性记录，在独立 FSDB 与 Verdi SDK 均与修正后的报告一致，见 `prior-mixed.log`。原有 528 条规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和报告定向测试通过。包含 OpenTitan 和 Nova 的集中回归 263 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 502

- [x] **纯时钟触发保留同 tick 的多个边沿。** `-glitch T` 逐次匹配上升沿、下降沿或双边沿。`-glitch F` 检查 tick 内的最后一次记录变化。实测 X、Z 不直接触发采样，后续二值变化沿用最近一次二值来判定边沿。5 ns 的五次二值翻转在双边沿模式生成五对同 tick 采样。
- [x] **边沿数不同时报告耗尽。** 实测两侧按边沿顺序配对，末次配对仍有差异时在较早耗尽的一侧报告 `533`。VNC 打开规则并点击待测侧耗尽，游标到达 8000 ps。
- [x] **原生、VCD 和集中回归。** 24 条 VCS `+fsdb+delta` 规则和 18 条 `+fsdb+glitch=0` 规则在独立 FSDB 与 Verdi SDK 后端均匹配 Verdi T-2022.06-SP2。含 5 条 `533` 记录的侧别、时间范围和配对值通过复验。另有 16 条既有 setup/hold 规则和 3 条 Verilator 稳定值规则复跑通过。槽末录波能用于稳定值复验，同 tick 边沿需要录波保留变化。
- [ ] **继续核对时钟与条件的组合行为。** 单个同步窗口、非零 setup/hold 与条件在采样 tick 上打开的实测结果见批次 503。多时钟窗口、条件在同一 tick 内反复切换以及两侧条件时刻不同的聚合规则仍待验证。

证据位于 `/tmp/ww-ncompare-clock-pulses.hix4E9`。原生对照见 `verified-*.log` 和 `glitch-only/verified-*.log`，GUI 见 `desktop/verified.json`。既有 528 条规则通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 503

- [x] **按变化次序比较单个同步时钟条件窗。** 整数组和打包向量均在有效窗口内逐次比较。条件在采样 tick 打开时可以捕获同 tick 毛刺，窗口关闭时刻的变化排除在该窗口外。相等状态结束当前差异，若同 tick 毛刺后仍保持不匹配，则持续区间保留首次不匹配的值。零宽的组合窗口无差异。
- [x] **原生、VCD 和桌面复验。** 独立 FSDB 和 Verdi SDK 各对照 36 条原生规则，每条配对 24 对信号。覆盖两种毛刺设置、条件在采样前或采样时打开、不同 setup/hold 及采样偏移。两后端的报告区间和取值均一致。Verilator VCD 回放 4 条稳定比较探针，与原生 VCS FSDB 上相应信号一致。VNC 显示 `tb.i[1:0]` 的 `00` 对 `11` 持续区间 5–7 ns，点击后两侧游标到 5000 ps。

证据位于 `/tmp/ww-combined-array-glitches.N5W9JV`。原生对照见 `verified-*.log` 及 `boundary/`，VCD 见 `verilator/verified.log`，桌面见 `desktop/verified.json`。原有 528 条规则在独立 FSDB 后端复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 504

- [x] **多个同步时钟条件窗。** 两侧具有相同采样时刻和条件窗时，整数组和打包向量可在每个有效窗口内逐次比较。窗口关闭时结束当前差异。窗口再次打开时读取当时的值，间隔中的变化参与建立该值。实测包含连续使能、分段使能、在每个采样 tick 打开，以及差异值保持经过关闭区间。
- [x] **原生与桌面复验。** 两个 FSDB 后端各对照 46 条原生规则，每条比较 24 对信号，差异时刻、区间和值均匹配。VNC 重开工程后，`tb.i[1:0]` 显示 5–7 ns 和 10–12 ns 两条差异，点击第二条后两边游标均到 10000 ps。
- [ ] **继续核对非同步条件。** 相同采样边沿上的单个部分重叠条件窗见批次 505。无时钟的独立条件窗、多个非同步窗及同一 tick 内的条件反复切换仍待核对。

证据位于 `/tmp/ww-combined-array-multiple.64jWxP`。原生对照见 `verified-*.log` 及 `held/rules/`，VNC 见 `desktop/verified.json`。原有 528 条规则复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 505

- [x] **比较开启时刻不同的单个时钟条件窗。** 同一启用采样点和相同 setup/hold 下，两侧各自裁剪条件窗，再在共同开放的区间比较。开启毛刺时保留 tick 内变化，关闭毛刺时在比较事件流中保留末值，兼容 Verdi SDK 返回多个同 tick 数据变化的录波。
- [x] **原生和桌面复验。** 8 条 VCS FSDB 规则分别在独立 FSDB 和 Verdi SDK 后端匹配原生，包含先后使能互换、选择范围在条件边界结束或延续、两种毛刺设置，每条配对 24 对信号。VNC 显示 `tb.i[1:0]` 的 5–6 ns 差异，点击后两侧 A 游标均到 5000 ps。
- [ ] **无时钟的独立条件窗另有有序起点语义。** 同一组录波在时钟组合模式下一条规则报告 26 条差异。对应的无时钟规则分别报告 29 条与 26 条，交换两侧条件会改变部分同 tick 记录值。仍需确定每侧条件打开时的初始值与变化配对规则。

证据位于 `/tmp/ww-ncompare-independent-array-gates.VVXWJP`。双后端对照见 `verified-*.log`，无时钟原生探针见 `plain-*/`，桌面见 `desktop/verified.json`。既有 528 条规则和批次 504 的 42 条窗口基础规则复跑通过，见 `prior/independent.log` 与 `prior-clock.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 506

- [x] **无时钟的单个独立条件窗。** 两侧各有一个启用区间且区间相交时，比较器从共同开放时刻开始，使用此前已建立的信号值。共同开放时刻只有一侧数据变化时，按该侧的 tick 内次序比较。整数组和原生规则中的打包向量复用这一路径。
- [x] **原生与桌面复验。** 两个 FSDB 后端各通过 18 条 VCS 原生规则，包括 16 条全信号规则和 2 条只选择共同开放时刻至多一侧变化的信号规则。条件在数据变化前、同时或之后开启的组合均有覆盖。VNC 重开工程后，`tb.i[1:0]` 的 5–9 ns 区间保留首次不匹配值 `11`，两侧游标均到 5000 ps。
- [x] **核对共同开启时两侧同时变化。** 交换条件后，同一组整数组和打包向量产生不同的零宽报告。这两组规则的修复和原生对照见批次 507。

证据位于 `/tmp/ww-ncompare-condition-opening.qa4AL8`。两后端对照见 `verified-*.log`，同 tick 两侧变化探针见 `before_tick-on_tick-T/` 和 `on_tick-before_tick-T/`，VNC 见 `desktop/verified.json`。既有 528 条规则复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 507

- [x] **独立条件共同打开时的双侧有序变化。** 先比较两侧在该 tick 的第一笔变化，再让条件较早开启的一侧在该 tick 内额外前进一步，然后恢复逐笔配对。差异持续时仍保留首次不匹配值，恢复相等时关闭差异。
- [x] **原生与桌面复验。** VCS 打包向量的 144 对变化序列分别用同步条件、基准较晚开启和待测较晚开启回放，每个后端核对 536 条报告。批次 506 的两条混合整数组与打包向量规则也通过，分别有 29 条和 26 条报告。VNC 显示 `tb.g[1:0]` 在 5 ns 的基准第 2 次变化 `00` 与待测第 1 次变化 `11`，另一次持续差异的双侧游标定位到 5000 ps。
- [ ] **继续核对多个独立条件窗。** 两侧重新开启和交替使能见批次 508。单个不相交窗口、空侧及一对多条件窗见批次 509。按次序交错的多个不相交窗口见批次 510。混有重叠和分离区间的规则仍待对齐。

证据位于 `/tmp/ww-ncompare-opening-pairs.o4mzsZ`。双后端对照见 `verified-*.log`，原生矩阵见 `sync/`、`lateRef/` 和 `lateCand/`，桌面见 `desktop/verified.json`。既有 528 条规则复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 508

- [x] **对齐无时钟的多个独立条件窗。** 每个相交窗口独立开始和关闭差异。两侧先后开启的顺序可以在下一窗口交换。共同开启时的双侧同 tick 变化沿用各窗口自己的先后配对规则。关闭毛刺时按各窗口的稳定值报告。
- [x] **对齐仅在最后窗口重叠的耗尽。** 一侧只有一个条件窗，且与另一侧最后一个条件窗重叠并同刻结束时，`-glitch T` 保留共同开启 tick 的首笔变化并报告 `533`。`-glitch F` 使用末值。`533` 定位到较短侧最后开启的 tick。
- [x] **原生与桌面复验。** 14 条规则各配对 144 对信号，两个 FSDB 后端各核对 2832 条 `510` 与 576 条 `533`。VNC 打开比较工程，点击待测侧 `tb.q142` 的 `533` 后游标到达 10000 ps。

证据位于 `/tmp/ww-ncompare-condition-reopen.Bw0Sfg`。原生复验见 `verified-*.log`，桌面见 `desktop/verified.json`。原有 528 条比较规则复跑通过，见 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 509

- [x] **对齐单个不相交条件窗。** 两侧各有一个窗口时，在较晚开启时刻取值，差异结束点沿用较早窗口的关闭时刻。区间分离可以产生原生 `510` 负宽度，边界相碰时实测无差异。开启毛刺时取晚窗口开启 tick 的第一笔数据变化，关闭毛刺时取末值。
- [x] **对齐从未使能的一侧和已复现的一对多条件。** 一侧在选择范围内从未开启时，`533` 定位到选择范围起点。一侧的单窗落在对方两个窗口之间时，实测按短侧窗口报告开启取值和耗尽。有序模式下仅在较长侧的最后窗口重叠且同刻关闭时，原生使用共同开启时的首笔样本，窗口内的后续毛刺未出现在报告里。
- [x] **原生与桌面复验。** 56 条 VCS FSDB 规则在独立 FSDB 和 Verdi SDK 各复验 88 条 `510` 和 160 条 `533`，覆盖交换两侧、窗口相碰、开启 tick 毛刺及非零选择起点。VNC 显示 `tb.q[1:0]` 的 9 ns 至 4 ns 负宽度记录，点击后两侧游标到 9000 ps。

证据位于 `/tmp/ww-ncompare-condition-disjoint.lWJOVd`。两后端原生对照见 `verified-*.log`，桌面见 `desktop/verified.json`。原有 528 条比较规则复跑通过，见 `prior/independent.log`。类型检查和构建通过。包含 OpenTitan 和 Nova 的集中回归 264 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。随后新增的负宽度用例与整数组定向测试均通过，见 `test-focused.log`。

### 长期对齐批次 510

- [x] **按次序交错的不相交条件窗。** 各组在较晚窗口打开时采样。两侧均有下一个窗口时，实测差异可延伸到较早一侧下一个窗口的关闭时刻，并跳过该信号的下一组比较。末组仍可报告负宽度。覆盖两侧互换、窗口边界相碰及窗数不等时的 `533`。
- [x] **原生和桌面复验。** 50 条 VCS 规则在独立 FSDB 与 Verdi SDK 各匹配 116 条 `510` 和 100 条 `533`。VNC 显示 `tb.q[1:0]` 从 8 ns 至 7 ns 的负宽度记录，点击后两侧游标到 8000 ps。
- [x] **核对重叠与分离混排。** 12 条探针的修复与复验见批次 511。

证据位于 `/tmp/ww-ncompare-multiple-disjoint.k2RutJ`。两后端对照见 `verified-*.log`，混排探针见 `exploratory.log`，VNC 见 `desktop/verified.json`。前批 56 条规则和原有 528 条规则复跑通过，见 `prior-disjoint.log` 与 `prior/independent.log`。类型检查、构建和定向测试通过。包含 OpenTitan 和 Nova 的集中回归 265 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 511

- [x] **对齐两组重叠与分离窗口混排。** 先重叠时，延续保持原值的差异；在间隙变为另一组值时，前一条在原关闭点结束，后续各自报告。先分离时，在后一个重叠窗口的起点继续判断此前的差异，恢复相等即关闭。同步或独立的有序非连续窗口也保留实测的持续差异。
- [x] **原生与桌面复验。** 两个 FSDB 后端各通过 26 条 VCS 规则及 132 条差异记录，包含批次 510 的全部 12 条剩余探针。VNC 中 `tb.q[1:0]` 的 3 ns 零宽毛刺与 12 ns 至 10 ns 负宽度分别显示，点击后者，两侧游标均到 12000 ps。
- [x] **扩展混排覆盖。** 三组混排和跨组相交见批次 512。连续分离后重叠、重叠后连续分离，以及末尾额外条件窗见批次 513。

证据位于 `/tmp/ww-ncompare-condition-mixed.KIJJ7b`。两后端对照见 `verified-*.log`，VNC 见 `desktop/verified.json`。原有 528 条规则与批次 508 的 14 条条件重开和耗尽规则复跑通过，见 `prior/independent-final.log` 与 `prior-reopen.log`。类型检查、构建通过。包含 OpenTitan 和 Nova 的集中回归 265 项通过、0 项失败、368 项按配置跳过，见 `node-current.log`。随后新增的混排用例通过定向测试，见 `test-focused.log`。

### 长期对齐批次 512

- [x] **三组条件窗混排。** Workbench 顺序处理对应的条件窗。分离窗口采到的差异可进入下一重叠窗口。此前重叠窗口的差异可在值持续时延伸到下一组的关闭点。关闭边界或间隙里的变化会结束这类延续，即使信号在下一窗口开启时恢复原差异值。
- [x] **跨组相交对照。** 覆盖一侧窗口跨过对侧下一次开启、交换基准与待测，以及两种毛刺设置。两个 FSDB 后端各匹配 24 条原生规则与 196 条 `510` 记录。VNC 显示 `tb.q[1:0]` 的 5–9 ns 差异和 19 ns 至 18 ns 的负宽度记录，点击后者，两侧游标均到 19000 ps。

证据位于 `/tmp/ww-ncompare-condition-three.Nomx3n`。双后端对照见 `verified-*.log`，VNC 见 `desktop/verified.json`。前批 32 条条件窗规则与既有 528 条规则复跑通过，见 `prior-condition.log` 和 `prior/independent.log`。类型检查、构建及三窗定向测试通过。包含 OpenTitan 和 Nova 的集中回归 266 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 513

- [x] **连续分离与重叠条件窗混排。** 分离窗口采到差异时，按该信号延伸到较早侧下一个分离窗口的关闭时刻，并跳过该信号的下一组。首组采样相等的信号仍进入第二组。覆盖重叠在连续分离之前和之后的情况。
- [x] **附加末尾窗口与耗尽。** 末尾多窗时从少窗侧最后一次开启报告 `533`。对照中，最后一组的持续差异可延伸到少窗侧关闭点，共同窗口关闭后才出现的毛刺不产生新记录。
- [x] **双后端和桌面验收。** Verdi T-2022.06-SP2 nCompare 对同一批 VCS FSDB 的 24 条规则输出，在独立 FSDB 与 Verdi SDK 后端各匹配 208 条 `510` 和 64 条 `533`。VNC 显示 `tb.q[1:0]` 的 5–10 ns 差异和 17 ns 零宽毛刺，点击第一条后两侧游标均到 5000 ps。

证据位于 `/tmp/ww-ncompare-condition-chain.PTR9qd`。双后端日志为 `verified-new-independent.log` 与 `verified-sdk.log`。桌面结果为 `desktop/verified.json`。前批 56 条条件窗规则与既有 528 条规则复跑通过，见 `prior-condition.log` 和 `prior/independent-final.log`。类型检查、构建和 VCD 定向回归均通过。包含 OpenTitan 和 Nova 的集中回归 267 项通过、0 项失败、368 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 514

- [x] **重复 X 来源的合并、展开和跳转。** 对照本机 `verdi.pdf` 第 775、778–780 页。VS Code 的 **Trace Recurring X Sources** 从波形起点查到 A 游标，按来源信号和原因合并，选中一组可展开具体时刻并打开对应追踪。桌面每信号默认处理至多 8 次 X 进入事件。`wave_trace_x_summary` 用 `maxOnsetsPerSignal` 显式启用重复查询，范围为 1–32，可用 `from` 限定起点。探测到额外事件时标记截断，保留已经读到的事件和逐事件证据。
- [x] **原生追踪和桌面对照。** VCS T-2022.06-SP2 的同一 FSDB 上，原生 Verdi `tfgTrX` 的 5 个症状—来源—时刻记录在独立 FSDB 与 Verdi SDK 后端全部匹配。`one` 与 `two` 均追到 4 ns、8 ns 的 `data_i`，`two` 在 12 ns 另追到 `enable`。VNC 展开 `data_i` 的两条记录后选择 8 ns，波形和 RTL 追踪报告定位到该事件。原生报告的具体原因是初始块赋值，Workbench 记录的是扇入数据证据。
- [x] **Verilator 录波能力边界。** Verilator 5.054 运行同一夹具时，`one` 和 `two` 的 VCD 只有二值记录。重复 X 汇总返回空结果，见 `verilator/trace.vcd` 与 `verilator/summary.jsonl`。
- [ ] **后续的 X 结果操作。** 结果另存及扇入添加见批次 515，重复事件的逐批续查见批次 516。原生原因分类及同一次事件追踪中按原因数量继续展开仍待对照。

证据位于 `/tmp/ww-x-repeated.huKF9q`。原生结果见 `native/*.rst` 和 `native-comparison.log`，两后端查询见 `verdi.jsonl` 和 `independent.jsonl`，桌面结果见 `desktop/verified.json` 和 `desktop/trace.md`。类型检查和构建通过。集中回归包括 OpenTitan 和 Nova 的 TL-UL 用例，通过 269 项，失败 0 项，按配置跳过 367 项，见 `node-final.log`。

### 长期对齐批次 515

- [x] **从 X 结果添加扇入并另存。** 对照本机 `verdi.pdf` 第 778–779 页。X 结果中的单次事件可添加活动或全部扇入，并把 A 游标移到该事件。活动模式沿当前事件的时间追踪图取可定位的波形信号，显示可能的依赖和覆盖缺口。全部模式沿静态依赖取可定位的信号。两种模式均可通过 `wave_trace_x_fanin` 批量查询。结果列表可以另存 JSON，保留时标、搜索范围、原始事件与证据。
- [x] **VCS 双后端和桌面验证。** 选择 `culprit@4 ns` 后，活动模式加入 `choose_a`、`prepared`、`a`、`mask`，全部模式额外加入未选支路 `b`。独立 FSDB 和 Verdi SDK 返回同一组信号和证据状态。VNC 中两种添加都将游标定位到 4 ns，另存的 JSON 保留 `culprit` 的 4 ns 和 8 ns 记录。
- [ ] **原生扇入的层级和结果样式。** 原生 Temporal Flow 文件夹的 `tfgFolderDisplayFaninSignalsOnNWave` 在同一 VCS FSDB 上验证了一级分支行为。全部模式列出 `prepared`、`choose_a` 和 `b`，活动模式列出 `prepared` 与 `choose_a`，两者也添加根信号。Workbench 当前添加多级扇入。Trace X 结果菜单的原生范围、标记和分组样式仍需直接对照。

证据位于 `/tmp/ww-x-fanin.fXplhz`。SDK 与独立读者结果见 `fanin.out` 和 `indie/fanin.out`。原生一级对照见 `native-folder/_nWave2.rc` 和 `native-folder-active/_nWave2.rc`。桌面结果见 `desktop/verified.json`，导出见 `x-trace-results.json`。类型检查、构建及集中回归通过。集中回归含 OpenTitan 和 Nova TL-UL 用例，270 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 516

- [x] **重复 X 事件逐批续查。** `wave_trace_x_summary` 每批返回各信号下一次未处理的精确 tick 和可用事件序号，传回 `resumeFrom` 即可接续。已耗尽的信号不再处理。VS Code 的 **Load more X onsets** 追加已查到的事件和证据，保留此前的结果供浏览和 JSON 导出。
- [x] **验证同 tick 接续及录波后端差异。** 同一 VCS FSDB 中，独立 FSDB 后端在 4 ns 报告第 1 和第 3 次变化，常规 Verdi SDK 读取在该时刻返回一次 X 进入。两后端分页结果分别与各自的一次性查询逐事件一致。原生 Verdi Trace X 的 6 个抽查结果在两边均能找到相同的来源和时刻。有序 VCD 回归另外验证了同 tick 的续查位置。
- [x] **VNC 续查、导出和跳转。** 初始 8 次事件可续查到 12 次，另一个信号的单次事件仍保留。导出包括 4 ns 的两次变化，选择末项后 A 游标定位到 26 ns。
- [x] **区分两种续查。** 同一事件内按原因数量追加的工作流见批次 517，重复 X 进入事件的续查见本批。

证据位于 `/tmp/ww-x-resume.doNmHN`。分页及原生位置对照见 `paged.log` 和 `native/*.rst`。桌面结果见 `desktop/verified.json`，完整导出见 `x-trace-results.json`。类型检查、构建和定向测试通过，含 OpenTitan 和 Nova 的集中回归 271 项通过、0 项失败、367 项按配置跳过。

### 长期对齐批次 517

- [x] **单次 X 事件的原因分页。** 对照本机 `verdi.pdf` 第 778 页。VS Code 的 **Trace X Causes at Cursor** 逐项追加原因，可跳转到任一已显示原因的时刻。MCP 的 `wave_trace_x_causes` 可选择每批 1–32 条，并使用续查游标读取同一份计算结果。
- [x] **核对仍处于 X 的组合输入。** 对有可核对槽末采样的单比特连续赋值，按表达式实际读取的分支回查当前 X 输入，因此在中间网已是 X 后进入 X 的输入仍可列出。原生使用 Tcl 实际注册的 `tfgTrXTrNextNCauses`，依次追加 `c@4 ns`、`b@3 ns`、`a@2 ns`，耗尽后返回 0。独立 FSDB 和 Verdi SDK 均逐批匹配。VNC 续查到第三项后选中 `b`，游标到 3 ns。
- [ ] **继续核对原因搜索过程和分类。** Workbench 在首批返回前计算当前证据可解析的原因，再分页读取。向量组合路径见批次 518。原生按数量中断上游搜索的工作量，以及过程赋值和复杂同 tick 路径的原生分类，仍需要逐项对照。证据不足的路径保留候选和缺口。

证据位于 `/tmp/ww-x-cause-pages.VB4Xgz`。原生各批见 `native-next/*.rst`，双后端对照见 `verify.log`，VNC 见 `desktop/verified.json`。类型检查、构建和 VCS 定向测试通过。包含 OpenTitan 和 Nova 的集中回归 271 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 518

- [x] **向量连续赋值的逐位 X 来源。** Trace X Causes 保留输出位与源位的对应，涵盖掩码、分支选择、连续赋值链、拼接、升序声明和移位。表达式求值已确认对应子表达式的位为已知值时停止沿该支路追踪。
- [x] **VCS 双后端和桌面验收。** 同一份 FSDB 中，独立 FSDB 和 Verdi SDK 在 10 ns 对 `q[3:0]` 返回 `a[3]@2`、`a[2]@9`、`b[1]@3`、`b[0]@10`，对应输出位 3、2、1、0。VNC 查看四条原因后选择 `a[3]`，A 游标到 2 ns。
- [ ] **原生总线时间和结果汇总方式。** 原生 Verdi 的四个单输出位探针与 Workbench 匹配源位。原生对 `q[3]` 与 `q[1]` 分别报告 4 ns 与 5 ns，恰为其总线的其他位变化时刻。对 `q[2]` 与 `q[0]` 则同样报告 9 ns 和 10 ns。整条总线输出中，原生还会合并多个来源位。Workbench 显示来源位实际进入 X 的时刻，原生的总线聚合与时间选取需继续核对。

证据位于 `/tmp/ww-x-vector-causes.ci4LJa`。原生报告见 `oracle/*.rst`，Workbench 结果见 `current.out` 和 `independent.out`，VNC 见 `desktop/verified.json`。类型检查、构建及向量与单比特定向回归通过。包含 OpenTitan 和 Nova 的集中回归 273 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 519

- [x] **显示来源总线的变化时间。** MCP 的 `wave_trace_x_causes` 增加 `presentation: "declaration"`。VS Code 可用 **Trace X Causes by Declaration at Cursor**，按来源声明汇总已解析的来源位。汇总行显示总线最近一次变化的时刻，可展开到具体位并跳转到该位进入 X 的时刻。
- [x] **位和总线时间对照。** 两个 FSDB 后端各在 12 个探针中逐条匹配原生 Verdi 的信号与报告时间。覆盖总线的其他位从已知值变为另一个已知值。VNC 在 `a[3:0]` 的汇总行显示 9 ns，展开选择 `a[3]` 后游标跳到 2 ns。
- [x] **限制切片追踪的输出位。** `q[3:2]` 只检查所选两位的来源。实测仅保留 `a[3]` 和 `a[2]`。
- [ ] **原生表达式相关的分组和范围。** 直连、切片、拼接和移位的报告范围见批次 520。原生在混合掩码的部分切片中仍可能报告没有逐位因果证据的范围，其规则和原因分类继续核对。

证据位于 `/tmp/ww-x-bus-reports.hOxat4`。双后端与原生对照见 `compare.log`，相邻已知位变化的原生结果见 `mixed/oracle/*.rst`。VNC 见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 273 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 520

- [x] **按表达式确定来源报告范围。** 声明视图保留显式选取的范围，合并相邻来源范围，并分别报告不连续的范围。对直接向量操作数的移位，即使选中单个输出位，也按操作数声明范围报告。每行保留可跳转的来源位及其 X 进入时刻。
- [x] **原生范围和桌面对照。** VCS FSDB 上的 13 个探针涵盖直连、切片、按位拼接、按范围拼接、左右移及掩码。独立 FSDB 和 Verdi SDK 各匹配原生 Verdi 的报告信号、范围和时间。VNC 对拼接显示 `a[0]` 与 `a[3:2]` 两行，展开后选中 `a[3]`，游标跳到 2 ns。
- [ ] **剩余的报告范围。** 位位置保持一致的混合掩码切片见批次 521。算术、动态选择和嵌套移位的分组语义继续核对。

证据位于 `/tmp/ww-x-native-ranges.Uq8FvN`。双后端对照见 `compare.log`，原生报告见 `native-*/*.rst`，桌面记录见 `desktop/verified.json`。类型检查和构建通过。含 OpenTitan 和 Nova 的集中回归 274 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 521

- [x] **混合掩码的声明范围。** 对位位置保持一致的多位表达式，声明视图保留所选范围，即使部分位在观测时为已知值。若掩码后的另一输入在该范围内仍含 X，声明视图也列出这一范围。仅有范围证据的行可定位到声明变化时刻。逐位追踪仍由实际波形和选中的表达式支路确定。
- [x] **双后端和桌面验收。** 独立 FSDB 与 Verdi SDK 各匹配 12 个 VCS 探针的原生信号范围和报告时间。覆盖全零掩码、单比特、已知输入、未选中的条件支路、嵌套组合，以及输入恢复已知值。VNC 验证 `b[3:0]` 行标为 **Declaration range only**，点击定位到 4 ns。

证据位于 `/tmp/ww-x-mask-reports.iBrvF3`。原生报告见 `oracle-*/*.rst`，双后端对照见 `compare.log`，桌面记录见 `desktop/verified.json`。类型检查、构建和 3 项定向回归通过。含 OpenTitan 和 Nova 的集中回归 275 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 522

- [x] **动态位选和部分选择。** 有效索引会定位实际数据位及其进入 X 的时刻，支持升序声明和 `+:`、`-:`。索引为 X 时，单信号索引可定位到具体的 X 位。越界位记录索引范围缺口。声明视图保留原生报告的数据总线范围和时间。
- [x] **原生与桌面对照。** 独立 FSDB 和 Verdi SDK 各匹配原生 Verdi 的 10 个 VCS 探针，覆盖运行中索引切换、索引为 X、完全和部分越界。VNC 中总线报告时间为 7 ns，点击后跳到实际选中数据位进入 X 的 3 ns。
- [ ] **继续核对复杂索引。** 带掩码、加法和已知条件的复合索引见批次 523，未知条件合并见批次 524，同 tick 事件选择见批次 525。其他算术和嵌套移位的报告语义仍待对照。

证据位于 `/tmp/ww-x-dynamic-causes.MaLckt`。双后端对照见 `compare.log`，原生报告见 `oracle-*/*.rst`，桌面记录见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 276 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 523

- [x] **复合动态索引的未知来源。** 在位选及部分选择中，逐位追踪可以沿掩码、位运算、加减法和可判定分支定位导致索引为 X 的实际输入位。声明视图记录原生报告中的操作数总线及最近变化时间。只有声明范围证据的行保留标记。
- [x] **双后端与桌面验收。** 独立 FSDB 和 Verdi SDK 各匹配 8 条原生 VCS 探针，覆盖掩码消除 X、多个未知输入、算术索引、条件切换和索引恢复。VNC 实测算术索引的 `b[3:0]` 报告时间为 6 ns，选中后跳到实际来源 `b[0]` 进入 X 的 4 ns。

证据位于 `/tmp/ww-x-index-expression.Ovlfzx`。原生报告见 `oracle-*/*.rst`，双后端对照见 `compare.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 277 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 524

- [x] **三元索引中的未知条件。** 当条件为 X 或 Z 时，按对应位核对两支的取值。分支值不同且至少一支已知时，逐位结果能定位控制条件。两支该位都未知时，保留分支上的来源。两支给出相同的已知索引时，追踪选中的数据位。
- [x] **原生范围与桌面验收。** 独立 FSDB 和 Verdi SDK 各匹配 8 条原生 VCS 探针的信号范围及时间。对照覆盖双支未知、单支未知、合并为已知索引、X 和 Z 条件，以及动态部分选择。原生声明报告可把条件 X 列为范围证据。在本次 Z 条件探针中，逐位结果可定位条件进入 Z 的时刻，声明报告呈现原生列出的行。VNC 实测选中控制条件后跳到 3 ns。

证据位于 `/tmp/ww-x-index-merge.qovRnb`。双后端对照见 `compare.log`，原生报告见 `oracle-*/*.rst`，桌面结果见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 278 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 525

- [x] **同 tick 动态索引追踪。** 选中确切的输出变化后，使用可验证的全局 FSDB 事件序号，恢复该变化发生时各输入的值。逐位报告只使用所选变化之前或同时的波形记录。若缺少跨信号顺序证据，保留时间追踪候选和证据缺口。
- [x] **双后端与桌面验收。** VCS 的同一份有序 FSDB 中，5 ns 的输出第 1、3、5 次变化分别追到 `data_i[1]@1 ns`、`data_i[2]@2 ns`、`idx[1]@5 ns`。第 2、4、6 次变化均为已知值。独立 FSDB 与支持全局事件序号的 Verdi SDK 后端一致。VS Code 在同 tick 有多次变化时可选择序号。VNC 选择第 3 次变化并跳到 2 ns。
- [ ] **原生 Trace X 同 tick 界面。** 本机 Tcl `tfgTrX -time 5000` 对该录波未生成 X 结果，时间槽末所选输出为 0。双后端核对的是 FSDB 记录和逐次结果，原生 GUI 按具体变化选取的行为仍待验证。

证据位于 `/tmp/ww-x-same-tick-index.RzoKwA`。双后端逐次结果见 `compare.log`，SDK 核对使用支持 `eventSequence` 的显式读者，原生 Tcl 输出见 `oracle/native.log`，VNC 见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 279 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 526

- [x] **直接算术表达式的 X 来源。** 逐位追踪乘法、除法和取余的有效操作数，覆盖单个位输出、两侧同时未知和被掩码消除的未知位。声明视图保留原生报告列出的总线最近变化，未定位到参与运算的位时标为声明范围证据。有效操作数已知且除数为零时，分别显示除零或对零取余。
- [x] **原生与桌面复验。** VCS 的七个 X 探针和一个已知值对照分别用独立 FSDB 和 Verdi SDK 读取。两个后端均匹配原生总线范围和时间，逐位结果追到 `a[2]@2 ns` 和 `b[0]@3 ns`。VNC 核对 5 ns 的除零诊断，并在 4 ns 的除法报告中通过继续展开选中 `b[3:0]`，游标跳到 3 ns。
- [x] **核对算术宽度和嵌套表达式。** 混合位宽扩展、嵌套移位和嵌套除零见批次 527。

证据位于 `/tmp/ww-x-arithmetic-causes.Ss2xts`。原生报告见 `oracle-*/*.rst`，双后端核对见 `compare.log`，桌面证据见 `desktop/verified.json`。类型检查、构建和定向回归通过。含 OpenTitan 和 Nova 的集中回归 280 项通过、0 项失败、367 项按配置跳过，见 `node-final.log`。

### 长期对齐批次 527

- [x] **扩位、移位与索引的 X 来源。** 按仿真使用的上下文位宽和符号性回溯算术操作数。移位量进入 X 时，追踪其未知位。复验覆盖同一有符号输入的扩位左移和有符号、无符号算术右移，以及嵌在动态索引内的移位和乘法。`a[1]@1 ns` 和 `shift[0]@2 ns` 均可定位。
- [x] **嵌套除零与独立 FSDB。** 有效操作数为已知值的嵌套除零会标出运算原因。若同一表达式还有其他 X 输入，继续报告该输入。原生 Verdi 在仅有除零的探针上报告 `No fanin that is X`。独立 FSDB 读取器补齐实测录波使用的无符号算术右移、乘法和除法。
- [x] **双后端与桌面复验。** 11 条 VCS 探针的来源声明范围和时间与原生 Verdi 报告一致，覆盖无 X 和无未知扇入情形。VNC 验证 1 ns 的符号位来源，从 4 ns 的报告点点击移位量后游标到达 2 ns。逐位时间与声明最近变化均保留。

证据位于 `/tmp/ww-x-arithmetic-width.d23cue`。原生报告见 `oracle-*/*.rst`，双后端对照见 `compare.log`，桌面记录见 `desktop/verified.json`。类型检查、Workbench 构建及独立 FSDB 构建通过。Rust 库测试 11 项通过、0 项失败、1 项按配置忽略，见 `rust-all.log`。含 OpenTitan 和 Nova 的 Node 回归 275 项通过、0 项失败、373 项按夹具配置跳过，见 `node-retry.log`。

### 长期对齐批次 528

- [x] **Trace X 原因分类。** 对照本机 `verdi.pdf` 的 Trace Triggering X Results 和 VCS 原生录波。结果列表在证据允许时区分无驱动、未初始化整数、未初始化存储元件、初始块写入及总线争用。已核对的总线争用为标量和默认强度的常量驱动。同时补齐独立 KDB 对本次标量 `tri` 声明编码的读取。
- [x] **归位采样数据的 X 入口。** 时钟路径确认为保持的采样值时，回查它进入当前 X 区间的时刻，并保留路径本身的候选状态和证据缺口。双后端和原生 Verdi 都把 5 ns 采样的 X 定位到 `clock_data@4 ns`。VNC 显示初始块分类，点击后将 A 游标移到 4 ns。
- [ ] **继续核对未覆盖分类。** 批次 529 补齐可从录波确认的未初始化数组元素、过程分支常量 X 和单一来源强制 X。复杂强制赋值、总线强度、过程组合和时序违例仍待复验。

证据位于 `/tmp/ww-x-cause-class.UnlYZB`。双后端匹配 7 条原因报告和 2 条无 X 对照，3 条原生分类差异也保留在 `compare.log`。原生结果见 `oracle-*/*.rst`，VNC 见 `desktop/verified.json`。类型检查、构建及定向回归通过。含 OpenTitan 和 Nova 的 Node 回归 276 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 529

- [x] **未初始化数组元素与常量 X。** 常量地址读取使用实录数组元素核对初始 X，保留原生报告采用的元素或输出别名。结果支持连续常量赋值及简单 `always @*`、`always_comb` 三元分支。分支条件仍须有 X 入口时的录波依据。
- [x] **强制 X 与释放。** 单一可解释的标量字面量 `force` 能报告实际进入 X 的时刻。总线释放后恢复已知值以及未执行的条件 force 均无 X 报告。
- [ ] **区分强制写入、释放与同值普通写入。** 原生 Verdi 在 7 ns 强制、8 ns 释放、9 ns 普通写入 X 的夹具中，在 9 ns 仍产生强制 X 分类。当前两个 FSDB 后端均保留 7 ns 的实际 X 入口，并显示缺少确认 force 执行的证据。
- [x] **双后端与桌面复验。** 新夹具中 6 条原因报告、3 条无 X 对照与原生一致，旧夹具补齐的 3 条分类也全部匹配。VNC 显示 7 ns 的强制 X，选中未初始化的 `mem[0]` 后，游标跳到 0 ns。

证据位于 `/tmp/ww-x-cause-evidence.HU7hBM`。原生报告见 `oracle-*/final/*.rst`，双后端对照见 `compare.log`，桌面结果见 `desktop/verified.json`。类型检查、构建及两项定向测试通过。含 OpenTitan 和 Nova 的集中回归 277 项通过、0 项失败、373 项按夹具配置跳过，见 `node-verified.log`。

### 长期对齐批次 530

- [x] **Trace X 使用实际的强制和释放回调。** 使用 VCS VPI 录制监视信号的 force 和 release，随执行日志校验波形身份。对于已录到相符值变化的标量 X 入口，报告对应的强制来源及截至游标的最近一次 override 回调。VS Code 命令可选择该次仿真的执行日志。
- [x] **双后端和桌面复验。** VCS 记录 7 ns 强制和 8 ns 释放。两个 FSDB 后端在 9 ns 查询均返回 7 ns 的 X 入口及 8 ns 的释放。VNC 显示该释放记录，点击后游标跳回 7 ns。总线释放恢复为 0 和跳过的条件 force 均通过对照。使用错误波形身份的日志会提示哈希不符。
- [ ] **同值普通赋值及同 tick 分类。** 9 ns 同值写入的语句入口见批次 531。同 tick 多次 override 的精确归因仍待核对。

证据位于 `/tmp/ww-x-force-events.HjOtEZ`。VPI 记录见 `raw.jsonl`，原生 Verdi 报告见 `oracle/force-*.rst`，两个后端结果见 `verdi.out` 和 `independent.out`，桌面结果见 `desktop/verified.json`。类型检查、构建和 VCS 定向测试通过。含 OpenTitan 和 Nova 的集中回归 278 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 531

- [x] **强制释放后的标量同值赋值入口。** VCS 在 9 ns 记录一个覆盖整个标量的阻塞赋值入口，右值和目标进入语句时的值均为 X。Trace X 显示该入口的时间、回调序号及源码位置，并保留 7 ns 的 X 入口与 8 ns 的释放。回调记录证明语句进入。
- [x] **双后端与桌面复验。** 独立 FSDB 和 Verdi SDK 对 7、8、9 ns 的报告一致。VNC 在 9 ns 显示同值赋值和第 38 行，点击结果后跳到 7 ns。原生 Verdi 对同一 FSDB 在 9 ns 报告强制 X，VCS 语句回调确认为普通阻塞赋值。
- [ ] **后续归因。** 同一 tick 内多次标量 force/release 的回调关联见批次 532。延迟赋值提交和向量部分赋值仍待验证。

证据位于 `/tmp/ww-x-same-value-write.vTO5Yp`。录制回调见 `raw.jsonl`，双后端和原生报告对照见 `compare.log`，桌面结果见 `desktop/verified.json`。类型检查、构建和定向测试通过。含 OpenTitan 和 Nova 的集中回归 279 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 532

- [x] **同一 tick 选择具体 X 变化。** 当标量目标的完整 FSDB 变化序列与同次运行的 VPI 值回调一致时，Trace X 结合所选变化顺序、强制回调与普通驱动采样区分强制和扇入传播。采集使用 VCS `+fsdb+sequential +fsdb+delta` 和已校验的 force/release 执行日志。
- [x] **双后端和 VNC 复验。** 5 ns 的第 1、3、7 次 X 匹配 force 回调序号 1、5、13。第 5 次 X 追到 `data` 的第 1 次变化，第 2、4、6 次均为已知值。槽末结果与第 7 次变化一致，原生 Verdi 槽末报告也给出 5 ns 的强制 X 分类。VNC 复验第 3 次强制和第 5 次数据传播。
- [ ] **待核对的范围。** 整向量与投影位结果见批次 533。原生 Verdi GUI 按单次变化的选择、多驱动和回调证据不完整时的归因仍待复验。

证据位于 `/tmp/ww-x-ordered-force.QgZRf6`。VCS 回调见 `final-raw.jsonl`，原生槽末报告见 `oracle/force-5.rst`，双后端对照见 `compare.log`，VNC 结果见 `desktop/verified.json`。类型检查、构建和定向测试通过。含 OpenTitan 和 Nova 的集中回归 280 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 533

- [x] **向量 force 与逐位变化。** 比对完整的向量值回调和有序 FSDB 变化，核对每个 X 位在该次变化前的值及普通驱动值。选择投影位时，跳过该位保持不变的向量记录，并使用原向量位置对齐回调。
- [x] **实录对照与桌面复验。** 在 5 ns，升序声明 `q[1:3]` 的首次变化报告 `q[1]` 和 `q[3]` 强制 X，第三次追到 `data[1]`，第五次报告 `q[2]` 强制 X。单独选择 `q[2]` 的首次变化也对应总线第五次变化。两个 FSDB 后端一致，VNC 验证强制位的分页和数据来源跳转。原生 Verdi 的槽末报告按声明显示 `q[1:3]` 为强制 X，Workbench 的逐位结果给出 `q[2]`。
- [ ] **继续核对结果呈现和部分强制。** 声明范围及重叠的部分位 force 见批次 534。多个普通驱动、同一位持续 X 期间的再次 force 仍待复验。

证据位于 `/tmp/ww-x-vector-force.VFWcmI`。VCS 回调见 `raw.jsonl`，两后端结果见 `compare.log`，原生报告见 `oracle/force-5.rst`，VNC 结果见 `desktop/verified.json`。类型检查、构建和两项定向测试通过。含 OpenTitan 和 Nova 的集中回归 281 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 534

- [x] **强制 X 声明范围及逐位入口。** 声明视图按被查询的范围呈现强制 X，并保留各位的入口时间、回调序号和跳转。重叠的部分位 force 通过匹配 FSDB 历史与同次运行的 VPI 回调恢复分开的入口，同时核对普通驱动在入口前后的取值。
- [x] **部分释放和桌面验证。** 两个 FSDB 后端各匹配 5 条原生范围、时间和原因记录及 1 条已知值对照。6 ns 的声明报告包含 `q[4]@6 ns` 和 `q[1]@5 ns`，7 ns 释放 `q[1]` 后保留 `q[4]@6 ns`，8 ns 全部恢复已知值。VNC 从 6 ns 的声明展开并选择 `q[1]`，游标到达 5 ns。
- [ ] **继续核对的范围。** 投影位跨 tick 的强制历史和同值回调行为见批次 535。同值 force 的固定目标范围见批次 536，多驱动归因仍待核对。

证据位于 `/tmp/ww-x-force-range.eTXkJR`。回调见 `raw.jsonl`，原生报告见 `oracle/*.rst`，双后端对照见 `compare.log`，桌面见 `desktop/verified.json`。类型检查、构建和三项定向测试通过。含 OpenTitan 和 Nova 的集中回归 282 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 535

- [x] **投影位跨 tick 的历史。** 对单个位的历史查询回查完整总线，核对力值回调和波形变化后，保留该位的 X 入口及其变化序号。7 ns 的 `q[4]` 声明行按原生报告显示 7 ns，点选该行跳到该位的 6 ns 入口。6 ns 的 `q[1]` 声明行保留 5 ns 的来源，释放后按录波返回已知值。
- [x] **同值 force 取证。** VCS 在 6 ns 先记录向量值变化和关联的强制回调，再记录一次向量值相同的强制回调。逐位监听在无变化的位上也收到 force/release 通知。此类重复回调缺少可用于判定目标位的录波变化，保留已核对的 X 入口。未产生波形变化的 force 要确认目标位，仍需额外的精确语句证据。
- [x] **原生、双后端及桌面复验。** 两个 FSDB 后端各匹配四条原生声明范围、时间和原因记录，以及释放后无 X 的对照。VNC 验证从 7 ns 的 `q[4]` 报告跳到 6 ns。

证据位于 `/tmp/ww-x-projected-history.nFpQer`。总线回调见 `parent-raw.jsonl`，逐位监听见 `lane-watches.jsonl`，原生报告见 `oracle/*.rst`，双后端核查见 `compare.log`，VNC 见 `desktop/verified.json`。类型检查、构建和三项定向测试通过。含 OpenTitan 和 Nova 的集中回归 283 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 536

- [x] **记录 force/release 语句的范围。** 当同一次 VCS 仿真启用 `+wave_record_overrides` 和 `+wave_statement_scope=<instance>` 时，记录已监视目标的语句入口、源码位置及 VPI 可读取的目标选择。Trace X 关联同 tick 相邻的语句入口和强制回调，利用入口处与回调时的相同总线值确认同值 force，并按已知固定范围关联到具体位。
- [x] **双后端与 VNC 复验。** 6 ns 第 13 行的同值 force 关联至 `q[4]`，`q[1]` 继续保留 5 ns 的入口。7 ns 的 `q[4]` 声明记录同时显示 6 ns 的同值 force 及源码行，点击跳到 6 ns 的入口。总线视图中，各位的语句证据随成员显示。
- [ ] **继续核对的范围。** 动态下标的编译限制和同一 tick 按变化区分同值 force 见批次 537。嵌套打包选择和多个普通驱动仍待验证。精确位关联使用同时包含目标和匹配回调的日志。

证据位于 `/tmp/ww-x-force-statement.xZnTpe`。VCS 回调见 `final-raw.jsonl`，双后端对照见 `compare.log`，原生报告见 `oracle/*.rst`，VNC 见 `desktop/verified.json`。类型检查、构建和两项定向测试通过。含 OpenTitan 和 Nova 的集中回归 284 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 537

- [x] **同一 tick 内按变化归属同值 force。** VCS 在 5 ns 将 `q[4]` 置 X、释放、再次置 X。选择第 1、2、3 次变化时，Trace X 分别显示第 10 行的同值 force、无 X、第 13 行的同值 force。同值语句须位于选定变化对应的强制回调之后、总线下一次变化之前，且与相邻强制回调一致。两个 FSDB 后端均核对了整总线、投影位和时刻末查询，VNC 核对了整总线的三个可选变化。
- [x] **本机 VCS 动态下标限制。** 对升序打包 net `q[1:4]` 执行 `force q[idx] = 1'bx` 时，VCS 在编译阶段报 `IFRLHS-SELNONCONST`，要求常量位选或部分选择。本用例无可录制的执行结果，诊断见 `/tmp/ww-x-dynamic-force.7tDuqD/vcs-build.log`。
- [ ] **原生 Verdi 逐次选择。** 原生 Tcl 核对时刻末的位和总线报告均为强制 X，释放后的 6 ns 无 X 报告。原生 GUI 对同一 tick 指定第几次变化的行为仍待独立核对。

复现和验收位于 `/tmp/ww-x-ordered-force-statement.0sgpbR`。修复前失败记录见 `before.log`，录波对应的 VPI 回调见 `raw.jsonl`，双后端见 `sdk.log` 和 `independent.log`，原生报告见 `oracle/*.rst`，VNC 截图和验证见 `desktop/`。类型检查和构建通过。含 OpenTitan 和 Nova 的集中回归 285 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 538

- [x] **采集嵌套打包位的完整目标。** 本机 VCS 两维打包 net 的位选句柄通过 `vpiParent` 直接指向整条总线。对于固定常量位选，当完整层级名与监视信号路径及已采样的内层下标一致时，从该句柄补录外层下标。VCS 实录核对 `q[2][5]` 和 `q[3][5]` 的五条 force/release 入口，并核对负下标 `q[-2][5]` 和 `q[-1][5]` 的有符号编码。一维夹具用新采集器回放通过。
- [x] **用完整目标坐标关联分片 FSDB。** 原生 Verdi 在 5 ns 报告 `q[2][5]` 的强制 X 起点为 3 ns，`q[3][5]` 的起点为 4 ns。6 ns 第一位已释放，第二位仍维持 4 ns 的强制 X。Trace X 按打包布局匹配分片变化的结果见批次 539。

证据位于 `/tmp/ww-x-nested-force.xmTQFY`。原生报告见 `oracle/*.rst`，回放缺口见 `sdk.out` 和 `independent.out`，VPI 句柄核对见 `vpi-probe/run.log`。修复后的日志及定向测试见 `fixed/raw.jsonl` 和 `fixed/focused.log`，负下标见 `signed/raw.jsonl`，一维回放见 `one-dimensional/focused.log`。含 OpenTitan 和 Nova 的集中回归 286 项通过、0 项失败、373 项按夹具配置跳过，见 `fixed/node-final.log`。

### 长期对齐批次 539

- [x] **按打包布局匹配强制 X。** 将整总线 VPI 变化投影到实际录波片段，验证顺序和采样值，再用完整位坐标关联 force/release 入口及其回调。位查询支持按变化选择和跨 tick 查询。同值入口保留自己的时间和源码行。两个 FSDB 后端分别匹配了 3 ns 与 4 ns 的 X 起点、错开释放和同值 force 归属。
- [x] **原生与 VNC 对照。** 5 ns 的 `q[2][5]`、`q[3][5]` 从报告分别跳到 3 ns、4 ns。第 11 行的同值 force 归于第二位。6 ns 查询第一位无 X，第二位仍跳到 4 ns。原生单个位报告见批次 538。
- [ ] **继续核对的范围。** 当前针对分片中选定的单个位。整片声明、嵌套部分选择及无完整目标坐标时的结果仍需对照。另一个 VCS 夹具复现了多个普通驱动同时存在时的标量强制 X 漏报。3 ns 有可验证的 force 回调，6 ns 的 X 紧随普通驱动由 1 变 0，7 ns 才有同值 force。原生 Verdi 将第一个 X 区间归为 3 ns 的 force，也将第二个 X 区间标记为 6 ns 的 force。第二个标签与 VPI 的具体语句执行时序存在差别。原生报告与实录分别见 `/tmp/ww-x-multiple-drivers.tNdfc0/oracle/` 和 `/tmp/ww-x-multiple-drivers.tNdfc0/raw.jsonl`。

修复前失败、双后端、构建与类型检查日志位于 `/tmp/ww-x-packed-force-trace.uXlp4z`。VNC 证据见 `/tmp/ww-x-nested-force.xmTQFY/fixed/desktop-539/verified.json` 和该目录的四张截图。含 OpenTitan 和 Nova 的集中回归 287 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 540

- [x] **多个连续驱动共存时定位标量强制 X。** 已确认的整标量 force 入口、VPI 值变化与 force 回调相互匹配时，可用录波和执行记录定位原始 X 变化。夹具在 3 ns 进入强制 X，4 ns 仍可跳到 3 ns，5 ns 释放后恢复已知值。
- [x] **同值 force 保留总线争用起点。** 对完整录波和执行日志中可求值的无延迟、默认强度标量连续驱动，6 ns 两个驱动取值 1 和 0，报告总线争用。7 ns 同值 force 和 8 ns 同值 release 随报告显示，跳转仍到 6 ns。原生 Verdi 对 6 ns 报强制 X，单独启动 Verdi 只查询 6 ns 仍复现该标签。VCS 回调确认 6 ns 是值变化，force 语句到 7 ns 才执行。
- [ ] **继续核对的范围。** 采样驱动的争用归因已核对时刻末场景。带强度、延迟、同一 tick 中的驱动次序及一般向量网的解析仍需独立验证。分片声明级查询已在批次 541 核对。

证据位于 `/tmp/ww-x-multiple-drivers.tNdfc0`。原生报告见 `oracle/` 与 `oracle-conflict-only/`，VCS 回调见 `raw.jsonl`，双后端测试见 `focused.log` 和 `independent.log`，VNC 验证见 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 288 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 541

- [x] **多维打包分片的声明级 Trace X。** FSDB 物理分片和子范围使用 HDL 中的范围名，按已确认的打包布局解析完整总线回调。声明报告显示分片的最近一次变化，成员保留各自的 X 起点和同值 force。两个位同时维持 X 时，`q[3][7:4]` 与子范围 `q[3][6:5]` 均匹配原生 Verdi 的 9 ns 声明报告。第一位释放后，整片报告锚定 11 ns，剩余成员仍可跳到 9 ns。
- [x] **桌面成员跳转。** 10 ns 的整片报告可展开到 `q[3][5]` 的 8 ns 和 `q[3][6]` 的 9 ns，后者同时显示 10 ns 的第 17 行同值 force。11 ns 的整片报告只保留第二位。

回归日志位于 `/tmp/ww-x-packed-fragment-declaration.WWk2BH`。重叠成员使用 `/tmp/ww-x-packed-fragment-overlap.D8iB5p/revised` 的 VCS 录波，原生 Verdi 见 `oracle/*.rst`，VNC 截图与验证见 `desktop/`。含 OpenTitan 和 Nova 的集中回归 290 项通过、0 项失败、373 项按夹具配置跳过。

### 长期对齐批次 542

- [x] **固定嵌套部分选择的 force/release。** VCS 的句柄父级跳过外层坐标，但完整层级名保留外层常量和末端范围。只有层级名与监视信号路径、末端范围均相符时才补录外层坐标。Trace X 按位映射范围和 RHS，对照 VCS 的两个独立外层分片、同值 force 和错开释放。两个 FSDB 后端也验证了外层负下标和内层升序范围。
- [x] **原生与 VNC 对照。** `q[2][6:5]` 报告 3 ns，`q[3][6:5]` 报告 4 ns。VNC 从第二片展开两个受影响位，两者均跳到 4 ns 并显示 5 ns 的第 11 行同值 force。
- [ ] **剩余边界。** 缺少外层坐标的历史日志仍不能建立这类精确归因。常量 indexed part-select 的空左值句柄和补录见批次 543。其他多维分片布局仍待核对。

证据位于 `/tmp/ww-x-nested-part-force.lI7rIM`。旧采集结果见 `raw.jsonl` 和 `legacy-before.log`，新采集见 `fixed/raw.jsonl`，原生和桌面证据分别见 `fixed/oracle/` 与 `fixed/desktop/`。负下标及升序结果见 `signed/sdk.out` 和 `signed/independent.out`。构建、类型检查和双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 291 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 543

- [x] **常量 indexed part-select 的强制和释放。** VCS 对 `q[2][5 +: 2]` 和 `q[3][6 -: 2]` 返回空的左值句柄，语句的 `vpiDecompile` 保留完整目标。采集器只接受已监视的同实例信号和常量坐标、起点、方向及宽度。Trace X 使用声明范围、波形变化及相应回调核对归因。第一片的两个位跳到 3 ns，第二片跳到 4 ns，并保留 5 ns 的同值 force 和错开的释放。含负外层下标与升序内层的变体也通过双后端。
- [ ] **剩余边界。** 缺少可关联的常量目标或波形回调时仍缺少精确归因。显式强度争用见批次 544。

证据位于 `/tmp/ww-x-packed-indexed-force.GPRUR7`。反编译探针见 `stmt-probe/run.log`，恢复后的采集见 `recovered/raw.jsonl`，原生报告及 VNC 分别见 `recovered/oracle/` 和 `recovered/desktop/`。双后端定向测试通过，含 OpenTitan 和 Nova 的集中回归 292 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 544

- [x] **带显式驱动强度的标量争用。** 对可确认的无延迟标量 `wire` 或 `tri` 连续赋值，在 X 起点按驱动值选择对应的强度。同强度的最强 0 和 1 驱动归为争用。VCS 的两个 weak 驱动在 3 ns 冲突，原生 Verdi 和两个 FSDB 后端均报告 3 ns。strong 对 weak 的控制网保持已知值，6 ns 相反驱动恢复一致后也无 X。VNC 从 5 ns 的争用报告跳到 3 ns。
- [ ] **剩余边界。** 延迟标量和同一 tick 的采样顺序见批次 545–546。缺少模拟器驱动采样时的多行声明解析和非标量网仍待验证。本次桌面复验使用与独立后端定向测试相同的 release 读者。早期 debug 读者的 KDB 诊断另行保留。

证据位于 `/tmp/ww-x-strength-contention.FqFLs0`。修复前见 `sdk-before.out`，原生报告见 `oracle/equal.rst`，执行回调见 `raw.jsonl`，桌面复验见 `desktop/verified.json`。类型检查、构建及双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 293 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 545

- [x] **延迟连续驱动的实际生效值。** VCS 的 `+wave_record_drivers` 在被监视的标量 wire/tri 进入 X 时采集全部受支持的连续驱动值、强度和源码位置，同时启用 force/release 回调。Trace X 使用解析后的波形变化和同次录波的驱动证据。4 ns 的短脉冲被过滤。8 ns 的输入变化在 10 ns 形成争用，11 ns 的输入恢复在 13 ns 生效。双后端在 10 ns 与 12 ns 查询均定位到两路驱动在 10 ns 的冲突。VNC 从 12 ns 跳到 10 ns，显示第 5、6 行的有效驱动值。
- [ ] **原生游标语义差异。** Verdi 的 `tfgTrX` 在 10 ns 同样报告争用。分别启动 Verdi 复查，传入 9 ns 返回 10 ns 的结果，传入 12 ns 无报告。FSDB 与 VCS 回调显示 `q` 在 9 ns 为 1，在 10–13 ns 间为 X。本次按游标实际波形归因，原生 GUI 的选择行为仍待独立核对。

证据位于 `/tmp/ww-x-continuous-delay.ZqGUUj`。实录见 `fixed/raw.jsonl`，原生报告和单独复现见 `fixed/oracle*`，VNC 见 `fixed/desktop/verified.json`。含 OpenTitan 和 Nova 的集中回归 294 项通过、0 项失败、373 项按夹具配置跳过。

### 长期对齐批次 546

- [x] **同一 tick 的连续驱动争用。** 按 FSDB 顺序验证 VPI 回调，再查询各次 X 变化时采集的驱动值。3 ns 的第 1 次变化为 `1/0` 争用，第 3 次为 `0/1` 争用。第 3 次随后发生的同值 force 和 release 随该次结果显示。第 2、4 次和时间槽末均无 X。两种 FSDB 后端及 VNC 均复验。
- [ ] **剩余边界。** 原生 Tcl 的时间槽末结果无 X。原生 GUI 的逐次选择和混合类型驱动仍待核对。向量网逐位驱动快照见批次 547。

证据位于 `/tmp/ww-x-continuous-same-tick.OEC2FS`。逐次回调见 `raw.jsonl`，双后端见 `sdk.log` 和 `independent.log`，原生与桌面见 `oracle/` 和 `desktop/`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 295 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 547

- [x] **一维向量连续驱动的逐位争用。** 监视整条向量时，VCS 采集器通过每一位的句柄读取实际生效的连续驱动及强度。Trace X 对齐整条向量的 FSDB 变化和 VPI 回调，使用对应位进入 X 时的驱动快照。升序 `q[1:3]` 的声明在 5 ns 与 8 ns 都与原生 Verdi 报告一致。两位同时维持 X 时，整条声明仍能分别跳到 `q[2]` 的 5 ns 和 `q[1]` 的 8 ns；界面同时显示两个驱动的源行和值。降序含负下标的 `q[0:-2]` 经双后端回放也保持正确位号。
- [ ] **证据边界。** VCS 采集每次变化最多 16 个有可用样本的 X 位，每位最多 32 个驱动。连续赋值与标量原语输出混合的用例见批次 548。其他向量布局和覆盖同一位的 override 仍待验证。原生 Tcl 对 9 ns 的两个投影位均无报告，Wave Workbench 依据当时仍为 X 的 FSDB 投影值保留两条起点。

证据位于 `/tmp/ww-x-vector-contention.jc9IRD`。向量实录见 `fixed/raw.jsonl`，原生报告见 `fixed/oracle/`，桌面结果见 `fixed/desktop/verified.json`。负下标结果见 `descending/sdk.out` 和 `descending/independent.out`。构建、类型检查与双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 296 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 548

- [x] **连续赋值和原语输出的混合争用。** VCS 在 X 回调处给出 `assign` 的 1 与 `bufif1` 输出的 0。采集器保存两者的强度和源码位置，并标记原语输出。Trace X 使用完整驱动快照，即便 RTL 静态命令只返回连续赋值。原生 Verdi 与两个 FSDB 后端均报告 5 ns 的争用，4 ns 尚未开启原语及 8 ns 关闭后均无 X。VNC 从 6 ns 跳到 5 ns 并显示两条源行。
- [ ] **剩余边界。** 跨实例的直接标量输出见批次 549。原语输入为 X、双向开关及其他驱动类型仍待核对。

证据位于 `/tmp/ww-x-mixed-drive-contention.qN4jP9`。修复前见 `before.out`，驱动探针见 `run.log`。修复后实录、原生报告及桌面证据分别见 `fixed/raw.jsonl`、`fixed/oracle/`、`fixed/desktop/verified.json`。构建、类型检查与双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 297 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 549

- [x] **跨实例标量输出的争用。** VCS 的 `vpiDriver` 在该夹具只枚举一个输出。采集器核对父网与直接子实例端口的连接，并验证原迭代给出的端口也在结果中。5 ns 采集 `a_driver.drive=1` 与 `b_driver.drive=0`，同时保留实例路径、强度和端口声明位置。Verdi 与两个 FSDB 后端均报告 5 ns 争用。VNC 从 6 ns 跳到 5 ns，并显示两个实例。额外加入 weak 连续驱动的变体在两个后端均保留三路样本和原争用结论。
- [ ] **剩余边界。** 已验证父网直连子实例的标量输出。部分选择、双向端口、折叠网及生成层次的端口连接仍待核对。双向开关的独立追踪见批次 550。

证据位于 `/tmp/ww-x-port-drive.ROSSWE`。VCS 迭代和连接探针见 `ports-probe/run.log`，修复后实录见 `fixed/raw.jsonl`，原生和桌面见 `fixed/oracle/` 及 `fixed/desktop/verified.json`。附加 weak 驱动的结果见 `mixed/sdk.out` 与 `mixed/independent.out`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 298 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 550

- [x] **无延迟非电阻型双向开关争用。** 采集器通过原语端口解析已知导通的路径，记录两侧标量网的原始驱动及强度。夹具的 `q` 与 `remote` 在 5 ns 同时进入 X，两种 FSDB 后端均把争用追到 `q=1` 与 `remote=0` 的连续赋值。VNC 从 6 ns 跳到 5 ns。关闭前与断开后均无 X。
- [ ] **剩余边界。** 原生 Verdi Tcl 在导通期间返回非空追踪结果，但该用例未产出可逐条核对的文本报告。另一个实录在 5 ns 使能带 `#2` 的开关，7 ns 出现 X，采集器依据可见的延迟句柄保留归因缺口。电阻型、远端 supply 和多级拓扑见批次 551。带延迟及未知使能仍待核对。

证据位于 `/tmp/ww-x-tran-drive.ptPz2S`。原语端口探针见 `terminal-probe/run.log`，延迟对照见 `delay-control/run.log` 和 `delayed/raw.jsonl`，已归因的实录见 `fixed/raw.jsonl`。原生 Tcl 结果与 VNC 分别见 `fixed/oracle/verdi.out` 和 `fixed/desktop/verified.json`。构建、类型检查与双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 299 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 551

- [x] **双向开关的实际驱动强度。** 已知导通且无延迟的标量网按路径应用 IEEE 1800-2017 第 28.13–28.14 节的强度转换。每个驱动使用到达查询侧时最强的导通路径。VCS 在单级电阻路径连接后于 5 ns 记录 pull 对 pull 的争用，存在两级路径时保留更强的单级贡献。切回两级路径后恢复已知值；两级路径接到本地 weak 驱动的变体也在 5 ns 产生争用。非电阻开关的远端 supply 在 6 ns 以 strong 到达查询网。VPI 探针验证两次 X 的实际解析强度。VNC 显示强度变化和两条源行，并分别跳转到 5 ns 和 6 ns。[IEEE 1800-2017 第 28.13–28.14 节](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [ ] **原生原因区别和剩余边界。** Verdi Tcl 同样在 5 ns 和 6 ns 有报告，原因列均为 `No fanin that is X`。本项目根据当时的 VPI 解析强度和已知驱动值归为争用。带延迟用例中，探针已从 `vpiDelay` 读取到整数 2，但原语读取仍返回网的解析值。使能端先变化，网在 2 ns 后响应，后续归因仍需有效导通时序。见 `/tmp/ww-x-switch-delay-expr.kNfDcJ/run.log` 与 `/tmp/ww-x-switch-delay-expr.kNfDcJ/state-probe/run.log`。未知使能和非标量开关网仍待验证。

证据位于 `/tmp/ww-x-resistive-drive.UEhdv8`。原生报告、VNC 和解析强度分别见 `fixed/oracle/`、`fixed/desktop/verified.json` 与 `strength-probe/run.log`。两级路径变体见 `chained/sdk.out` 和 `chained/independent.out`。构建、类型检查与双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 300 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 552

- [x] **固定整数延迟的双向开关。** VCS 读取一个常量，或通过操作数读取两个常量作为导通与断开延迟。采集器把原语时间单位换算为仿真 tick，并要求有使能采样。到达切换时刻时，只接受与实际 X 解析强度相符，且能排除另一种导通状态的驱动证据。4 ns 的短使能脉冲被过滤，8 ns 的使能在 10 ns 造成争用，11 ns 撤销使能后在 14 ns 恢复。两种 FSDB 后端报告 10 ns 的两侧驱动，VNC 从 12 ns 跳到 10 ns。1 ps 精度变体仍在物理时间 10 ns 记录相同驱动。[IEEE 1800-2017 第 28.8 节](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [ ] **证据边界。** 未监视的使能、无法证明的待生效区段、同时到达边界的独立开关和非整数延迟仍留有归因缺口。原生 Tcl 对该夹具在 9 ns 和 10 ns 返回追踪结果，12 ns 返回空结果。回调与 FSDB 显示 9 ns 已知，12 ns 仍为 X。原生逐条结果仍待独立核对。

证据位于 `/tmp/ww-x-switch-delay-expr.kNfDcJ`。延迟句柄见 `delay-operands/run.log`，脉冲实录与桌面结果见 `pulse/raw.jsonl` 和 `pulse/desktop/verified.json`，原生调用见 `pulse/oracle/verdi.out`。缺少使能监视的对照见 `no-control/raw.jsonl`，1 ps 精度实录与双后端回放见 `finer/`。构建、类型检查与双后端定向测试通过。含 OpenTitan 和 Nova 的集中回归 301 项通过、0 项失败、373 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 553

- [x] **双向开关位选争用与录波起点的有序变化。** VCS 将双向开关的静态位选公开为 `vpiNetBit`。采集器按每个图节点的实际类型枚举驱动，支持降序向量 `q[7:4]`、升序向量 `remote[2:5]` 和标量中间网混接。回放比对保留录波起点同 tick 的后续变化。两种 FSDB 后端均确认 `q[7]` 与 `remote[2]`、`q[5]` 经 `link` 与 `remote[4]` 在 5 ns 出现争用，9 ns 恢复。未连接的相邻位在 6 ns 仍为已知。VNC 从 6 ns 展开声明的两个位，选中 `q[7]` 后跳回 5 ns，并显示两条赋值的源行。额外的延迟电阻开关变体在 7 ns 报告两路 pull 争用，远端原始强度为 strong，12 ns 恢复。[IEEE 1800-2017 第 28.8 节](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [ ] **原生原因差异及仿真器限制。** 本机 Verdi T-2022.06-SP2 的 Tcl Trace X 对两侧向量及其位选返回空结果，对 `link` 的 5 ns 结果写为 `X from FSDB (net without driver)`。Workbench 的争用原因由同一 FSDB 和 VCS 驱动采样核对。原生 nWave 的 Bus Contention 独立入口仍待逐位核对。Verilator 5.054 对该夹具的 `tranif1` 和 `tran` 原语报不支持。

证据位于 `/tmp/ww-x-switch-bits.Z1Ch76`。旧版录波回调和 VPI 探针见 `original.jsonl` 与 `probe/run.log`，修复实录、定向回归和 VNC 结果见 `fixed/raw.jsonl`、`sdk.out`、`independent.out` 与 `fixed/desktop/verified.json`。原生结果见 `fixed/oracle/` 和 `fixed/oracle-declaration/`。延迟电阻变体见 `delayed-resistive/confirmed-verified.log`，Verilator 见 `fixed/verilator-5.054.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 302 项通过、0 项失败、373 项跳过，见 `node-final.log`。

### 长期对齐批次 554

- [x] **按时间范围查找争用。** 对照本机 `verdi.pdf` 手册页码 598–599。波形选中信号后可运行 **Find Bus Contention by Time Range…**，以双游标或当前窗口为默认范围，可附加执行录制。MCP 使用 `wave_trace_contention_range` 和 `nextOnset` 分页。范围两端均纳入扫描，每位独立判断进入 X 的时刻。已确认的争用列出驱动源行和当时的值，其他缺少证据的 X 单列。VNC 从同一份报告跳转到 `q[2]@5 ns` 和 `q[1]@8 ns`。
- [x] **同 tick 与逐位顺序。** 两种 FSDB 后端都将标量在 3 ns 的第 1、3 次变化识别为两次争用，分页可在两次变化之间续查。向量用例同在 3 ns 依次产生 `q[2]`、`q[1]` 和 `q[3]` 的争用，直接查询后两个位时均按所选位的第 1 次变化定位。缺少执行录制的同 tick 标量用例保留两个待定事件。
- [ ] **范围与原生对照剩余项。** 当前报告按范围内的 X 入口定位。已在范围开始前进入并持续到范围内的争用、同一 X 期间发生变化的驱动及原生 nSchema 活动门高亮待补。本机 `tcl.pdf` 手册页码 408–409 的 `schBusContentionByTimeRange` 对当前向量、双向开关和标量强度夹具均返回 0。向量夹具另确认 nWave 已选中目标后仍返回 0，原生 GUI 报告仍待核实。

证据位于 `/tmp/ww-contention-range.3Jk6vk`。VCS 向量同 tick 录制见 `same-tick-vector/raw.jsonl`，双后端见 `sdk.log` 与 `independent.log`，VNC 见 `desktop/verified.json`。原生 Tcl 调用见 `native-selected/verdi.out`、`native-scalar/verdi.out` 与 `verdi-switch.out`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 305 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 555

- [x] **范围起点仍为 X 的争用。** 在查询起点前后检查所选网的逐位值，用已有 Trace X 证据回找起因。报告保留起因 tick 和当时的驱动，并以 `carriedIntoRangeAt` 标明进入范围时该位仍为 X。复验 VCS 的双后端时，查询 6–8 ns 包含 `q[2]@5 ns` 和 `q[1]@8 ns`。从 11 ns 恢复那一刻开始查询，结果为空。续查页不重复报告范围起点。同 tick 先恢复再进入 X 的对照保留各自的变化序号。VNC 的 6–10 ns 报告可分别跳到 5 ns 和 8 ns。
- [x] **原生报告窗已复现。** 在 Verdi T-2022.06-SP2 的 nWave 选中 `q[1:3]` 并打开 **Contention by Time Range**。在激活该 nWave 窗口后用同一入口的 Tcl 命令查询 6–10 ns，返回 0 的同时打开原生报告。该夹具的 `q[1]`、`q[2]`、`q[3]` 各显示多驱动提示，选中一行后 **Go To** 和 **nSchema** 仍不可用。原生结果和 Workbench 的逐位根因记录分别保留。
- [ ] **仍待验收。** 报告中的驱动值来自争用起因时刻。同一 X 期间的驱动变化，以及能产出具体时刻并启用活动门高亮的原生用例待核对。

证据位于 `/tmp/ww-held-contention.kIyinh`。双后端见 `sdk.log` 与 `independent.log`，VNC 见 `desktop/verified.json`。原生入口、范围和完整提示分别见 `native-gui/schematic-menu.png`、`native-gui/timing.tcl`、`native-gui/scripted-6-10.png` 与 `native-gui/native-selected-row.png`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 305 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 556

- [x] **从争用结果打开驱动原理图。** 对带实际驱动快照的范围报告行提供 **Open contention schematic**。打开时波形游标移到原始争用事件。原理图保留源实例或网络（录制提供时）、源码行、有效值和强度，突出导致争用的最强驱动。用 VCS 录制独立使能的三态驱动，两个 FSDB 后端均在 3 ns、7 ns 报告 strong 1、strong 0 和 weak 0。VNC 选择 7 ns 的原理图入口，确认只高亮前两路，且可从驱动节点打开第 5 行。
- [ ] **原生对照与连接范围。** 同一 FSDB 载入 Verdi T-2022.06-SP2 的 nWave，选中 `tristate_tb.q` 后查询 2–9 ns，报告显示 `No bus contention`。含单路 `bufif1` 的对照显示多驱动提示，两者均未列出时间结果。Workbench 原理图连接代表录制时实际到达目标的驱动贡献，逐级开关及门引脚路径、持有 X 期间的驱动变化仍待补。

证据位于 `/tmp/ww-contention-schematic.Hl11IU`。三态夹具与两种后端复验见 `tristate/tb.sv` 和 `tristate/confirmed.txt`。原生查询见 `native-direct.log`、`native-direct.png` 和 `native-mixed.png`。VNC 见 `desktop/contention-schematic.png` 与 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 305 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 557

- [x] **争用原理图显示逐级双向开关。** VCS 执行记录保存争用采样时可确认的开关实例、类型、端点和源码位置。每个远端驱动采用电阻衰减次数最少的路径，同一衰减次数优先采用跳数更少的路径。支持标量和向量位选。两种 FSDB 后端均可还原 `remote[4] → remote_lane → link → local_lane → q[5]`。VNC 从 7 ns 打开这条争用路径后回到 5 ns，选中 `remote_lane` 打开第 11 行。
- [x] **强度与延迟对照。** 并联电阻路径用例在 5 ns 采用 `shortcut`，远端有效强度为 pull。两级电阻变体采用 `second → first`，远端有效强度为 weak。固定延迟变体在 10 ns 记录实际导通的 `sw`。旧录制可继续打开驱动原理图。
- [ ] **剩余原生与采样边界。** 同一 FSDB 的 Verdi nWave 范围报告在 `q[7]` 和 `q[5]` 给出多驱动提示，另外两位显示无争用。原生该报告未列出具体时刻或路径。录制当前保留每个驱动的一条有效路径，X 未恢复期间的路径与驱动变化、等效并联的完整展示和门引脚级核对仍待验证。

证据位于 `/tmp/ww-contention-routes.BZRDJE`。位选录波见 `bits/raw.jsonl`，强度和延迟对照见 `switch-verified.txt`，桌面见 `desktop/two-switch-route.png` 和 `desktop/verified.json`，原生见 `native-switches.png`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 306 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 558

- [x] **X 持续期间的直接连续驱动变化。** 使用 VCS 的 `+wave_record_driver_changes` 订阅标量 wire/tri 的连续驱动回调。在时间槽末复核解析出的 X 和驱动强度，并避免与同 tick 的网值变化重复计数。VCS 记录 `q` 在 3 ns 进入 X，5 ns 新驱动加入，6 ns 原驱动退出，9 ns 恢复。两个 FSDB 后端确认 5 ns 和 6 ns 的网值保持 X，MCP 分页可分别定位两次驱动变化。VNC 选择 6 ns 后显示第 5 行为 Z，突出第 6、7 行的相反驱动，并跳到相应的 RTL。
- [x] **原生争用报告给出时间。** 同一 FSDB 在 Verdi T-2022.06-SP2 的 nWave 查询 2–9 ns 返回成功，报告列出 `q` 在 3 ns 的争用。该报告只出现一次争用时间。选中该行后，自动化点击未观察到原生波形游标移动或 nSchema 打开。
- [ ] **采样范围。** 当前附加回调覆盖全部驱动均为连续赋值的标量网，提供时间槽末的有效驱动。向量位选、原语、跨实例端口和开关网络在持续 X 时的变化，以及时间槽内的短暂更替仍待验收。

证据位于 `/tmp/ww-held-driver-transfer.1SSLzu`。VPI 回调探针见 `run.log`，正式采样见 `fixed/raw.jsonl`，MCP 分页与独立后端见 `fixed/responses.jsonl` 和 `independent.log`。VNC 见 `desktop/verified.json`，原生见 `native-report.png` 与 `native-navigation.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 307 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 559

- [x] **连续驱动向量按位报告持有 X。** VCS 对向量位的连续驱动回调按声明位序采集，在同一时间槽内逐位记录已发生的网值变化。只有保持 X 的位才进入驱动变更采样。两种 FSDB 后端均确认 `q[2]` 在 5、6 ns 的驱动变化和 `q[4]` 在 7 ns 的驱动变化。6 ns 同时出现 `q[4]` 的新争用，按页查询可先取该次值变化，再取 `q[2]` 的槽末驱动快照。单独选中一位时只显示该位的记录。
- [x] **桌面和原生对照。** VNC 在同一 6 ns 查询结果中显示两类事件。打开 `q[2]` 的驱动图后确认第 5 行为 Z，第 6、7 行高亮，并跳至第 6 行。原生 Verdi 的同一向量报告对三个位均显示多驱动提示，未显示对应时刻。标量夹具用本批次 VPI 重新录制后通过定向回归。
- [ ] **剩余采样边界。** 当前针对可订阅的直接连续驱动，在槽末最多记录 16 个向量位。混合原语、端口、开关路径变化和同一时间槽内的瞬态驱动更替仍待补。

证据位于 `/tmp/ww-held-vector.81w6ty`。VPI 探针见 `probe.log`，录波和分页回放见 `fixed/raw.jsonl` 与 `fixed/responses.jsonl`，双后端验收见集中回归和 `independent.log`。VNC 见 `desktop/verified.json`，原生结果见 `native-report.png`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 308 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 560

- [x] **原语与连续赋值混合驱动保持 X。** VCS 订阅原语输出端的实际驱动变化，按时间槽末的有效值和强度复核。带延迟的 `bufif1` 在 5 ns 使能、6 ns 加入争用，在 9 ns 撤销使能、11 ns 回到 Z。整个争用段从 3 ns 持续到 12 ns。两种 FSDB 后端在 6、7、8、11 ns 返回驱动变化，降序向量 `q[4:3]` 的 `q[3]` 变体也复现相同时刻。
- [x] **原语实例定位与原生对照。** VNC 从 7 ns 的驱动变化打开原理图，高亮 `delayed_gate` 和相反的连续驱动，并跳到原语源码第 6 行。原生 Verdi 对同一标量录波返回 3 ns 的争用起点。
- [ ] **剩余采样边界。** 跨实例输出端口、双向开关路径在持续 X 时的变化和槽内短暂更替仍待补。

证据位于 `/tmp/ww-held-primitive.D384m0`。VPI 探针见 `probe.log`，正式录波见 `fixed/raw.jsonl`，逐位变体见 `vector/confirmed.log`，桌面验证见 `desktop/verified.json`，原生范围报告见 `native-report.png`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 309 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 561

- [x] **共享标量网上的子实例输出接替。** VCS 对示例父网的驱动迭代只列出一个子实例输出。采集器核对直接子实例的端口连接，订阅两个子实例各自的输出，并在槽末用端口驱动强度复核。父网在 3 ns 进入 X，第二路在 5 ns 加入，第一路在 6 ns 退出，9 ns 恢复。两种 FSDB 后端都按完整实例路径区分两个同名端口。全部驱动均来自子实例端口的变体也记录了 5 ns 和 6 ns。
- [x] **端口定位和原生对照。** VNC 在 6 ns 显示 `first_driver.drive` 为 Z，高亮 `second_driver.drive` 及相反的连续驱动，并可打开端口声明第 2 行。原生 Verdi 对同一录波列出 3 ns 的争用起点。
- [ ] **剩余采样边界。** 当前验证了直连父网的标量输出端口。在位选或连接表达式上的输出端口、折叠网、跨实例路径延迟、持续 X 时的双向开关状态和槽内短暂更替仍待核对。

证据位于 `/tmp/ww-held-port.zHQGm1`。VPI 探针见 `probe.log`，驱动采样见 `fixed/raw.jsonl` 和 `all-ports/confirmed.log`，桌面验证见 `desktop/verified.json`，原生范围结果见 `native-report.png`，独立后端见 `independent.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 310 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 562

- [x] **持续 X 时的无延迟双向开关路径切换。** VCS 订阅可能导通的支路上的驱动和开关控制，槽末用实际导通状态和解析强度核对。两个 FSDB 后端均确认父网 `q` 在 3–9 ns 保持 X，5 ns 备用路加入，6 ns 原路径退出。已退出支路在 7、8 ns 翻转时，导通贡献和路径保持一致，报告仍只列出 5 ns 和 6 ns。VNC 打开 6 ns 的结果可沿 `alternate → link_path → middle → second_path → q` 查看，并跳到 `link_path` 的第 11 行。
- [ ] **原生结果与后续范围。** 同一 FSDB 的原生 Verdi nWave 只给出多驱动提示。当前持续 X 的路径追踪支持无延迟的已知控制。带延迟或未知控制的路径更替及时间槽内的短暂状态仍待验证。路径的等效并联边界沿用批次 557。

证据位于 `/tmp/ww-held-switch.JrS6s7`。VPI 零延迟探针见 `probe.log`，沿路径采样见 `fixed/raw.jsonl`，VNC 见 `desktop/verified.json` 和 `desktop/two-switch-route.png`，原生见 `native-report.png`，独立后端见 `independent.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 311 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 563

- [x] **持续 X 时带固定整数延迟的路径切换。** VCS 插件为可订阅的开关控制记录待生效状态，在导通或断开时刻安排槽末核对，提前撤销的请求取消采样。两种 FSDB 后端均验证 `q` 在 4–18 ns 争用。5–6 ns 的短脉冲未导通。10 ns 使能的备用路在 12 ns 接入，13 ns 撤销使能的原路径在 16 ns 断开。两个远端网的 VCS 变化分别验证了这两个生效时刻。显式监视开关控制信号与仅监视目标和远端网的录制结果一致。
- [x] **桌面与原生对照。** VNC 从 16 ns 的记录打开新路径并跳到 `second_path` 的第 9 行。原生 Verdi 对同一 FSDB 的 3–18 ns 查询显示多驱动提示。
- [ ] **剩余边界。** 当前支持固定整数导通和断开延迟的已知控制。未知控制、恰好在待生效 tick 再改变控制、非整数延迟及时间槽内的短暂路径仍待逐项核对。

证据位于 `/tmp/ww-held-delayed-switch.b7wpgu`。录波见 `revised/raw.jsonl` 和 `verified/raw.jsonl`，独立后端见 `independent.log`，桌面见 `desktop/verified.json`，原生结果见 `native-report.png`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 312 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 564

- [x] **持续 X 时带小数的固定开关延迟。** 采集器读取 VCS VPI 提供的实数值，按原语所在模块的 `timeprecision` 舍入，再换算到全局录波 tick。实数和显式时间字面量分别覆盖，原有整数延迟也通过回归。被测模块的精度为 100 ps，FSDB tick 为 1 ps。FSDB 验证目标网在 4–18 ns 保持 X，5–6 ns 的短脉冲被滤掉。备用路在 12.3 ns 导通，原路径在 16.2 ns 断开。另一组 `3.149` 和 `2.251ns` 验证舍入分界两侧，报告分别在 16.1 ns 和 12.3 ns 更新。[IEEE 1800-2017 §3.14.1](https://fpga.mit.edu/6205/_static/F23/documentation/1800-2017.pdf)
- [x] **双后端和桌面对照。** 两种 FSDB 后端均报告两次有效的驱动切换。VNC 从 16.2 ns 跳到 `second_path` 的第 17 行。原生 Verdi T-2022.06-SP2 对同一 FSDB 的范围查询显示多驱动提示，nWave 游标位于 16200 tick。
- [ ] **剩余范围与仿真器限制。** VCS 对 `localparam realtime` 引用和加法延迟分别返回 `vpiParameter` 和 `vpiOperation`，此次探针没有录到对应的持续 X 争用驱动变化。参数和运算、未知控制、控制恰好在开关生效时改变以及槽内短暂路径仍待核查。Verilator 5.054 启用 `--timing` 后在编译阶段拒绝 `tranif1`。

证据位于 `/tmp/ww-held-fractional-switch.LwQBTY`。FSDB 实际切换时刻见 `final/timing-check.log`，舍入分界变体见 `asymmetric/raw.jsonl`，独立后端见 `independent.log`，VNC 见 `desktop/verified.json`，原生结果见 `native-report.png`。仿真器边界见 `expression-probe/run.log` 和 `verilator-timing.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 313 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 565

- [x] **实例参数与常量运算延迟。** VCS VPI 提供实例覆盖后的值，并按 SystemVerilog 语义求值。采集器读取实数、确认整型值的四态位均已知，并保留整数精度及符号。FSDB 实测覆盖参数覆盖和实数加法的 12.3、16.2 ns 交接，以及 64 位参数和整除表达式的 12、16 ns 交接。使用 VCS 编译选项 `+mindelays` 与 `+maxdelays` 的变体，各自按仿真器选中的 min 或 max 值记录；常规编译后给同一个仿真二进制传这两个运行参数，实测仍采用 typ。
- [x] **标量输出端口的争用起点。** `output tri` 的 4 ns 起点原先在已有录波证据时仍被归为未解析。源码声明识别允许显式标量线网端口，独立 KDB 解析按端口对象的双向引用和方向字段验证该类声明。显式选择独立 FSDB 和 KDB 的回归与 Verdi 后端均报告此起点及 12.3、16.2 ns 的交接。VNC 用独立后端验证范围报告和 16.2 ns 到原语第 20 行的跳转。原生 Verdi 对同一轨迹返回多驱动提示。
- [ ] **运行时延迟与同 tick 控制。** VCS 实测在控制边沿前把运算中的变量从 0.25 调到 1.25，会把导通从 12.3 ns 推迟到 13.3 ns。在控制边沿后、待生效前改变变量时，已排定的导通仍在 12.3 ns。录制器当前仅为固定表达式建立切换定时证据。另一用例在待导通的 12.3 ns 撤销使能，FSDB 仍记录该 tick 导通及 15.6 ns 断开。运行时延迟、同 tick 的区域顺序、未知控制与槽内短暂路径仍待处理。Verilator 5.054 仍在编译阶段拒绝此用例的 `tranif1`。

证据位于 `/tmp/ww-held-expression-switch.LDzQ8x`。实际时刻见 `timing-check.log`，运行时边界分别见 `nonconstant-final/raw.jsonl`、`mutate-pending/raw.jsonl` 和 `mute-before-settle/raw.jsonl`。双后端结果见 `verdi-targeted.log` 和 `independent-kdb-final.log`，VNC 见 `desktop-verified/verified.json`，原生结果见 `native-report.png`。Rust release 测试 17 项通过、0 项失败、1 项忽略，见 `rust-test.log`。

构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 315 项通过、0 项失败、373 项跳过，见 `node-all.log`。

### 长期对齐批次 566

- [x] **运行时开关延迟。** VCS 采集器订阅可安全读取的延迟操作数变化，在控制边沿使用上一次观察值排定切换。边沿前改变导通和断开延迟，FSDB 分别在 13.3 ns 和 15.2 ns 切换。边沿后改变延迟，已排定的 12.3 ns 和 16.2 ns 事件仍按原时刻发生。显式选择独立 FSDB 和 KDB 与 Verdi 后端得到相同的争用时刻。
- [x] **同 tick 的延迟赋值顺序与争用起点。** 同一过程在 10 ns 先改延迟、后改变使能时，VCS 在 13.3 ns 导通。反向顺序仍在 12.3 ns 导通。直接读取控制回调时的表达式曾把后者错报为 13.3 ns。按延迟变化回调保留值后，两组回放均与 FSDB 一致。在切换生效 tick，采集器比较开关切换前后各自预测的驱动强度，只有观察值能区分两者时才归因。
- [x] **VNC 和原生范围对照。** VNC 上 4 ns 的争用起点和 15.2 ns 的驱动变化均可见，后者可跳到 `second_path` 第 19 行。原生 Verdi 对同一 FSDB 的范围查询返回多驱动提示。
- [ ] **剩余边界。** 仍需核查控制边沿恰好落在上一次切换生效 tick、未知控制和时间槽内短暂路径。延迟操作数读不到已知值时，采集器停止对该开关的定时归因。不同调度区或更复杂的同 tick 赋值组合待核查。Verilator 5.054 编译阶段拒绝这两个 `tranif1` 原语。

证据位于 `/tmp/ww-held-runtime-switch.q6qa6L`。四组 FSDB 对照见 `verified-timing.log`，Verdi 后端回归见 `verified-targeted.log`，用最终 VPI 采集器重新录制的固定延迟回归见 `fixed-targeted.log`，桌面跳转见 `desktop-verified/verified.json`，原生 Verdi 结果见 `native-verified.png`。

构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 319 项通过、0 项失败、373 项跳过，见 `node-verified.log`。

### 长期对齐批次 567

- [x] **控制边沿撞上切换生效 tick。** VCS 计时回调在全部探针中先于控制变化回调。实际开关在 12.3 ns 有两种结果。当前过程中的阻塞和非阻塞撤销均允许导通，并在 15.6 ns 断开。另一过程提前安排到 12.3 ns 的撤销取消导通。采集器在时间槽末比较开关两端的实际逻辑值和驱动强度，只有一种候选状态得到验证时才归因。[IEEE 1800-2017 §4.4](https://rfsoc.mit.edu/6S965/_static/F25/documentation/1800-2017.pdf)
- [x] **反向切换与显示。** 在到期断开时重新使能的用例，FSDB 在 13.2 ns 断开并在 15.4 ns 重新导通，保留了不同的导通和断开延迟。四组录波均通过 Verdi 和显式选择独立 FSDB/KDB 的波形核对。VNC 从 15.6 ns 的驱动变化打开仍导通的 `first_path` 第 16 行。原生 Verdi 的同一范围查询给出多驱动提示。
- [ ] **剩余边界。** 开关两端读数无法区分两条路径时，该槽的导通状态仍未解析。多次同槽反转、未知控制和仅在槽内存在的路径仍待处理。Verilator 5.054 编译阶段拒绝此用例的 `tranif1`。

证据位于 `/tmp/ww-switch-deadline.Ggnhaj`。VPI 回调顺序见 `blocking/run.log`、`nba/run.log` 和 `separate/run.log`，FSDB 切换时刻见 `timing-check.log`，Verdi 后端回归见 `verdi-targeted.log`，VNC 跳转见 `desktop-final/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、373 项跳过，见 `node-verified.log`。用当前采集器重新录制的运行时延迟用例也通过，见 `runtime-targeted.log`。

### 长期对齐批次 568

- [x] **延迟开关的 X/Z 控制。** 采集器追踪确定关断、确定导通和不确定导通三个仿真状态。在控制改为 X 后、不确定状态生效前，仍按原路径核对争用。进入不确定状态采用导通与断开延迟的较小值，恢复到已知控制时采用目标状态的延迟。[IEEE 1800-2017 §28.8](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [x] **VCS 和双后端对照。** X 和 Z 两组录波中，单驱动隔离网在 12.3 ns 进入 X，报告保留为未解析。备用路径在 16.3 ns 恢复确定导通，原路径在 18.2 ns 断开。延迟较小的一项换为断开延迟后，隔离网仍在 12.3 ns 进入 X，恢复导通推迟到 17.3 ns。另一组在控制已是 X 的 11 ns 产生争用，两个后端均确认原两条路径在该时刻仍导通。VNC 从 18.2 ns 的记录跳到 `second_path` 第 10 行。
- [ ] **剩余边界。** 仍需为不确定导通本身给出具体 X 因果和路径证据。多次同槽反转、槽内短暂路径和不同开关网络的不确定驱动传播待核查。Verilator 5.054 在编译阶段拒绝此用例中的 `tranif1`。

证据位于 `/tmp/ww-switch-xz.VekbUc`。VCS 强度探针见 `run.log`，双后端时刻见 `timing-check.log` 和 `targeted.log`，反向延迟变体见 `smaller-off/raw.jsonl`，VNC 见 `desktop/verified.json`，原生范围结果见 `native-report.png`。

构建和类型检查通过。本次集中回归启用了 OpenTitan、Nova 和开关相关录波，279 项通过、0 项失败、420 项跳过，见 `node-verified.log`。另用当前采集器重新录制上一批的同 tick 截止用例并通过回归，见 `deadline-targeted.log`。

### 长期对齐批次 569

- [x] **不确定导通造成的 X 起点。** 采集器比较候选双向开关的两种状态。开路时目标标量网浮空，导通时唯一驱动极性和预测强度与 VCS 实测的不对称 X 强度一致，才能确认开关控制导致的 X。X、Z 和已导通后变 X 三组 VCS 录波在 12.3 ns 都定位到 `isolated_path` 和控制 `second_en`。驱动值换成 0 的独立变体验证了相反的强度编码。[IEEE 1800-2017 §28.8](https://rfsoc.mit.edu/6S965/_static/F25/documentation/1800-2017.pdf)
- [x] **双后端及桌面。** X 根因查询和范围查询均返回开关证据，FSDB 和独立 FSDB/KDB 后端通过核对。VNC 在 12.3 ns 的记录上显示驱动、开关和控制波形入口，并跳到 `isolated_path` 第 11 行。原生 Verdi 同一网的总线争用范围查询显示无总线争用。
- [ ] **剩余边界。** 当前覆盖一个不确定开关使标量网变为 X 的情况。多个不确定开关、向量、多极性驱动、多次同槽反转和槽内短暂路径仍待核查。

证据位于 `/tmp/ww-switch-uncertain.FaoyZM`。Verdi 后端用例见 `targeted.log`，独立后端见 `independent-summary.log`，相反极性见 `opposite/raw.jsonl`，VNC 跳转见 `desktop/verified.json`，原生范围结果见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和开关录波的集中回归 279 项通过、0 项失败、420 项跳过，见 `node-verified.log`。

### 长期对齐批次 570

- [x] **向量位上的不确定开关归因。** VCS 逐位记录开关、控制值和驱动强度。降序 `[5:3]` 的第 5 位和升序 `[1:3]` 的第 1 位在 12.3 ns 归因到控制 X；两组的第 3 位在 13.3 ns 归因到控制 Z。两组的中间位持续为 1。回归验证整向量、单个位和范围起点之前已进入 X 的情况。
- [x] **双后端和桌面对照。** 独立 KDB 识别 VCS 的 packed `tri` 声明并沿用现有的位宽和方向解析。两个后端对整向量、单个位、X 根因和范围查询的 14 组结果一致。VNC 从 `descending[5]` 的 12.3 ns 起点查看 `high_en` 波形入口，并跳到 `descending_high` 第 11 行。原生 Verdi 显示该位的 Z→X，同时在总线争用查询中显示无争用。
- [ ] **剩余边界。** 多个不确定开关位于同一个连接网络、不同驱动极性、同槽重复反转和槽内短暂路径仍待核查。Verilator 5.054 编译阶段拒绝该用例的 `tranif1`。

证据位于 `/tmp/ww-switch-uncertain-vector.RXk4Vq`。VCS 录波见 `verified/raw.jsonl` 与 `verified/fsdb.vcd`，双后端结果见 `parity.log`，VNC 见 `desktop-verified/verified.json`，原生 Verdi 见 `native-final.png`。构建和类型检查通过。集中回归含 OpenTitan 和 Nova，280 项通过、0 项失败、420 项跳过，见 `node-verified.log`。Rust release 测试 17 项通过、0 项失败、1 项忽略，见 `rust-test.log`。

### 长期对齐批次 571

- [x] **同一网络中的多个不确定开关。** 在所有候选开路时验证目标浮空，在所有候选导通时核对唯一驱动极性与 VCS 实测强度，并验证每个候选开关在记录的驱动路径上。12.3 ns 的串联用例保留 `near_path` 的控制 X 和 `far_path` 的控制 Z。两个独立同极性源并联的用例也保留两条支路与各自控制。相反驱动极性与共用源的重合并联支路在范围查询中均保持未解析。[IEEE 1800-2017 §28.8](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [x] **双后端和桌面。** 两个后端的 8 项范围与 X 根因查询结果一致。VNC 显示串联路径的源、中间网、两个开关及各自的控制波形入口，并跳到 `near_path` 第 10 行。原生 Verdi 的总线争用查询显示无争用。
- [ ] **剩余边界。** 重合并联支路、相反极性、同槽多次反转和槽内短暂路径仍待核查。Verilator 5.054 编译阶段拒绝该用例的 `tranif1`。

证据位于 `/tmp/ww-switch-uncertain-network.1o5ZKD`。VCS 录波见 `verified/raw.jsonl` 与 `verified/fsdb.vcd`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和开关录波的集中回归 281 项通过、0 项失败、420 项跳过，见 `node-verified.log`。用当前采集器重新录制的单开关用例通过，见 `single-targeted.log`。

### 长期对齐批次 572

- [x] **共用源的等效并联支路。** 两个不确定开关在同一对网之间具有相同的强度传递特性时，保留两条支路和各自的控制，驱动源只计一次。VCS 录波在 12.3 ns 从 Z 进入 X。报告列出 `shared_left` 的控制 X 和 `shared_right` 的控制 Z。确定旁路用例在控制变化期间保持 1。普通与电阻型并联支路以及相反极性用例仍保留未解析。[IEEE 1800-2017 §28.13–28.14](https://rfsoc.mit.edu/6S965/_static/F24/documentation/1800-2017.pdf)
- [x] **双后端和桌面对照。** 两个后端对 12 项范围和 X 根因查询给出一致结果。VNC 原理图显示共用驱动源、两个开关和各自的控制信号，并跳到 `shared_left` 第 18 行。原生 Verdi 的总线争用查询显示多驱动提示。
- [ ] **剩余边界。** 混合强度传递、相反极性、同槽重复反转和槽内短暂路径仍待核查。Verilator 5.054 在编译阶段拒绝此用例的双向开关原语。

证据位于 `/tmp/ww-switch-shared-branch.2C7rqy`。VCS 录波见 `verified-final/raw.jsonl` 与 `verified-final/fsdb.vcd`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生 Verdi 见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和开关录波的集中回归 281 项通过、0 项失败、420 项跳过，见 `node-verified.log`。

### 长期对齐批次 573

- [x] **普通和电阻型不确定开关并联。** 采集器使用最强的可达驱动核对实际 X 强度，保留两条候选线路的开关类型和控制。VCS 在 12.3 ns 的三组探针中，普通支路单独生效和两条支路均不确定时，最强驱动为 strong。仅电阻型支路不确定时，源为 strong，传递到目标的驱动为 pull。[IEEE 1800-2017 §28.13–28.14](https://rfsoc.mit.edu/6S965/_static/F24/documentation/1800-2017.pdf)
- [x] **双后端及桌面。** 两个后端在三组录波上的 18 项范围和 X 根因查询结果一致。VNC 原理图同时显示两条支路，标记电阻型支路的强度衰减，并跳到 `unequal_right` 第 23 行。原生 Verdi 同一范围查询显示多驱动提示。
- [ ] **剩余边界。** 相反极性、同槽重复反转和槽内短暂路径仍待核查。Verilator 5.054 编译阶段拒绝此用例的双向开关原语。

证据位于 `/tmp/ww-switch-mixed-strength.hIIynF`。实际强度见 `probe/run.log`、`probe/ordinary_only.log` 和 `probe/resistive_only.log`。双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和开关录波的集中回归 281 项通过、0 项失败、420 项跳过，见 `node-retry.log`。相反极性用例的 VCS 探针在 12.3 ns 测得 `s0=s1=64`，见 `mixed-polarity-probe/run.log`。

### 长期对齐批次 574

- [x] **不确定开关传递相反极性。** 当候选开关全部开路时目标网浮空，采集器在导通模型中分别核对两种极性的最强可达驱动。12.3 ns 的 VCS 探针覆盖 `strong 0 / strong 1` 以及 `pull 0 / strong 1`。两条控制均不确定时，报告记录两个候选驱动和控制。逐条隔离的录波只列出对应的驱动。[IEEE 1800-2017 §28.12](https://fpga.mit.edu/6205/_static/F25/documentation/1800-2017.pdf)
- [x] **双后端和桌面对照。** 三组录波的 18 项范围和 X 根因查询一致。VNC 在 12.3 ns 的原理图中高亮两个极性各自的最强驱动，并从 pull 分支跳到 `pull_path` 第 28 行。原生 Verdi 对同一范围显示多驱动提示。
- [ ] **剩余边界。** 候选开路后仍有确定驱动时的归因、同槽重复反转和槽内短暂路径仍待核查。Verilator 5.054 编译阶段拒绝此用例的双向开关原语。

证据位于 `/tmp/ww-switch-opposite-polarity.2W4JjL`。异强度的 VCS 探针见 `probe/run.log`，上批等强度探针见 `/tmp/ww-switch-mixed-strength.hIIynF/mixed-polarity-probe/run.log`。双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和开关录波的集中回归 281 项通过、0 项失败、420 项跳过，见 `node-retry.log`。

### 长期对齐批次 575

- [x] **目标网保留确定驱动时的 X 归因。** VCS 实测在 12.3 ns 出现四处 X，覆盖本地同强度反向驱动、两种极性的 `pull` 确定驱动与 `strong` 候选驱动，以及经无条件 `tran` 接入的确定驱动。VPI 分别计算候选开关全部断开及全部导通时的可达驱动，核对实测的 X 强度。全部断开后已有等强反向争用的情形仍保留为待核实。反向候选较弱和同极性候选的两项对照均保持 0。
- [x] **双后端和桌面对照。** 范围与 X 根因的 12 项查询结果在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 界面在 12.3 ns 展示确定驱动及 `near_en=X` 的候选路径，可从 `fixed_remote_path` 跳到第 39 行。按本机 Verdi Tcl 手册的 `schBusContentionByTimeRange` 查询同一信号，原生对话框显示多驱动提示。
- [ ] **剩余边界。** 同槽重复反转和槽内短暂路径待核查。Verilator 5.054 和 4.228 都在编译时拒绝此用例的双向开关原语。

证据位于 `/tmp/ww-switch-fixed-drive.EMJwGI`。实测强度见 `isolated/run.log`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 开关录波的集中回归 281 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 576

- [x] **候选开关断开后仍成立的确定争用。** VCS 在 14 ns 测得 `contention_net` 为 X，两种极性均为 strong。VPI 核对候选开关导通范围和全部断开后的确定驱动，确认这组确定驱动足以解释实测的两个强度。范围报告记录 14 ns 的争用和 16 ns 持续 X 期间新增的确定驱动。21.3 ns 的较弱候选断开未产生重复报告。
- [x] **候选支路改变实测强度的对照。** `mixed_contention_net` 在 14 ns 为 X，VCS 读出 `s0=32, s1=64`。该时刻的混合归因仍保留为未解析。21.3 ns 候选支路断开后实测 `s0=s1=32`，范围报告确认 pull 强度的确定争用。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 后端的 8 项范围与时间点查询结果一致。VNC 显示 14 ns 及 16 ns 两项，从确定导通的 `contention_link` 跳到第 51 行。按本机 Verdi Tcl 手册对同一网运行范围查询，原生对话框显示多驱动提示。
- [ ] **同一时间槽内重复反转与短暂导通。** 在 12.3 ns 的开关生效边界，VCS 探针分别录到控制 `0→1` 和 `0→1→0`，两组均观测到 `second` 变为 X。当前读回遗漏该时刻 `q` 持续为 X 期间的驱动变化，待实现。Verilator 5.054 编译时拒绝该用例使用的双向开关原语。

证据位于 `/tmp/ww-switch-definite-contention.bdmF8X`。原始强度与旧版查询见 `baseline/run.log` 和 `baseline-mcp.jsonl`。新录波查询见 `parity.log`，VNC 见 `desktop/onset.json` 和 `desktop/verified.json`，原生对照见 `native-report.png`，重复反转探针见 `same-tick-probe.log`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 开关录波的集中回归 282 项通过、0 项失败、420 项跳过，见 `node-verified.log`。

### 长期对齐批次 577

- [x] **开关延迟生效时同槽重复反转。** 保留该时间槽的待核对状态，使用两端实际值与强度裁决导通，并保留最后一个控制边沿对应的延迟。VCS 中两组变体都记录了 12.3 ns 的新增支路。最终为 0 的变体在 15.6 ns 断开第二条支路，最终为 1 的变体在 16.2 ns 第一条支路断开时仍有第二条支路。阻塞赋值、NBA、提前取消与关断后重开四项原有对照均已重录通过。
- [x] **相邻用例重录。** 对已导通的开关施加延迟 X 时，`q` 在 12.3 ns 仍可由第一条支路解释，16.3 ns 第二条支路重新确定导通。更新回归断言以核对两次驱动证据变化。X/Z、串并联及确定争用合计 11 项 VCS 定向回归通过。
- [x] **双后端和桌面对照。** 两组录波的 16 项范围及时间点查询在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 从 12.3 ns 的记录打开原理图并跳到 `second_path` 第 17 行。原生 Verdi 对 `q` 的范围查询显示多驱动提示。
- [ ] **仍待核查。** 槽内短暂导通、多个同槽到期的开关端点观测互相依赖，以及强候选支路改变已有确定争用的实测强度。VCS 探针在 10 ns 录到端点 `second` 的 `1→X→1` 和 X 当时的两条驱动路径，范围报告仍将该次 X 标为未解析，见 `pulse-causal/observed.log` 和 `pulse-causal/mcp.jsonl`。Verilator 5.054 编译阶段拒绝本用例的 `tranif1`。

证据位于 `/tmp/ww-switch-repeated-reversal.OLHxai`。实录见 `corrected/repeat_closed/raw.jsonl` 与 `corrected/repeat_open/raw.jsonl`，双后端见 `parity.log`，定向回归见 `targeted-verified.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和重新采集的 VCS 开关录波的集中回归 284 项通过、0 项失败、420 项跳过，见 `node-verified.log`。

### 长期对齐批次 578

- [x] **短暂开关路径造成的同槽 X。** 旧版使用声明前缀识别标量解析网，漏掉同行前序声明带初始化器的情况。经波形绑定和变更顺序验证的 VPI 驱动证据现在直接用于归因，并检查路径终点。VCS 在 10 ns 测得 `second` 的变化 1 和 3 都进入 X，范围和定位查询均返回两条实际驱动路径。变化 2 和 4 均恢复为 1。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 2 项范围及 4 项按变化序号的查询一致。VNC 从变化 3 的记录跳到 `second_path` 第 7 行。原生 Verdi 对同一网显示多驱动提示。工作树中较早的本机后端报告的 `ordered=false`，无法读取短脉冲。暂存扩展使用支持有序历史的当前后端后，VNC 默认配置也通过。
- [ ] **仍待核查。** `q` 在同一时间槽一直为 X 时，短时接入又离开的驱动尚未独立记录。多个同槽开关状态互相依赖、较强候选改变确定争用实测强度仍有待核查。Verilator 5.054 编译阶段拒绝本用例的 `tran` 和 `tranif1`。

证据位于 `/tmp/ww-switch-delta-path.p88vks`。VCS 变化见 `verified/observed.log`，双后端见 `parity.log`，桌面默认配置见 `desktop-default/verified.json`，旧后端见 `verified/bundled-mcp.jsonl`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 短脉冲录波的集中回归 285 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 579

- [x] **持续 X 期间的同槽驱动变化。** VPI 在无延迟开关的对端变化回调核对解析值和强度，并用槽末采样复核最后一个状态。VCS 在 10 ns 的 `q` 上重新采集到四条记录。第 1、3 次加入 `second_path`，第 2、4 次移除该支路，`q` 的四态值一直为 X。范围报告保留四条记录的顺序，分页时同一槽的记录一起返回。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 6 项查询一致。VNC 显示四条驱动变化，第 3 条可以打开原理图并跳到 `second_path` 第 7 行。原生 Verdi 对 `q` 的范围查询显示多驱动提示。
- [ ] **仍待核查。** 槽内记录依赖可观察到的对端变化，每位每槽最多缓冲 16 次。对端无变化、含延迟开关或槽末无法核对的情况仍需补足。Verilator 5.054 拒绝本用例的 `tran` 和 `tranif1`。

证据位于 `/tmp/ww-held-x-delta.OMk1Us`。重录见 `recaptured/raw.jsonl`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

含 OpenTitan、Nova 和 VCS 录波的集中回归 286 项通过、0 项失败、420 项跳过，见 `node.log`。最终构建和类型检查通过，两项短脉冲回归使用最终采集器重新录波通过，见 `targeted-final.log`。旧后端缺少有序历史时报告证据缺口，见 `recaptured/older-reader.jsonl`。

### 长期对齐批次 580

- [x] **对端仅有驱动强度变化时的同槽记录。** VCS 在 10 ns 观测到两个对端保持 X，强度均为 `WeX→StX→WeX`。已核实原有无延迟路径可用该回调，采集器也接受网络中已稳定的延迟支路。范围报告在两个目标网上都确认一次接入和一次断开，保留两个弱驱动和两个强驱动。提前反转的 VCS 对照只记录控制变化。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 4 项范围查询一致。VNC 在 `delayed_q` 的第 1 条驱动观测中显示两条路径，并从 `delayed_path` 跳到第 15 行。原生 Verdi 对 `delayed_q` 显示多驱动提示。
- [ ] **剩余边界。** 对端逻辑值与强度均相同的等强探针在 10 ns 没有对端回调。仍待核查发生变化的开关本身带延迟、多个同槽到期互相影响的情形。Verilator 5.054 拒绝此用例的 `tranif1`。

证据位于 `/tmp/ww-strength-only-switch.6BtwyU`。VCS 实测和提前反转对照见 `observe.log`，等强探针见 `equal_strength/observe.log`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 287 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 581

- [x] **延迟开关在同槽导通后立即关断。** 对端回调在到期边界同时核对开路和导通模型。只有一个模型能解释实测值和强度时，才用该状态核对目标网。VCS 在 12 ns 录到 `second_path` 导通并在同一槽内关断，范围报告记录了 `q` 保持 X 时的两次驱动变化。提前撤销的对照只有控制变化。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 4 项范围结果一致。VNC 在 12 ns 显示两条记录，并从第一条记录跳到 `second_path` 第 8 行。原生 Verdi 对 `q` 显示多驱动提示。
- [ ] **多个相关的同槽到期事件。** 两个带延迟的开关同时生效和关断的探针在双方对端均录到 `WeX→StX→WeX`，当前仍无法确认 `q` 的槽内驱动变化。Verilator 5.054 编译时拒绝此用例的 `tran` 和 `tranif1`。

证据位于 `/tmp/ww-asymmetric-switch-delta.GnzLec`。VCS 实测见 `observe.log`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`，同槽到期探针见 `coincident/observe.log`。

类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 288 项通过、0 项失败、420 项跳过，见 `node.log`。带新采集器重录的 7 项延迟开关定向回归通过，见 `recaptured.log`。

### 长期对齐批次 582

- [x] **同槽到期的多只延迟开关。** 采集器联合核对候选开关两端的解析值和驱动强度，只有唯一吻合的开关组合才用于记录。VCS 在 12 ns 的同一槽内依次观测到 `path0`、两条路径、`path1`、两条路径均断开，`q` 持续为 X。提前撤销第二条路径的对照只记录第一条路径的接入和退出。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 6 项范围查询一致。VNC 从第二条驱动记录跳至 `path1` 第 9 行。原生 Verdi 对 `q` 显示多驱动提示。
- [ ] **剩余边界。** 一次联合核对最多枚举 6 只同时到期的开关。端点无法区分多个组合时仍缺确证。Verilator 5.054 编译阶段拒绝本用例的 `tranif1`。

证据位于 `/tmp/ww-coincident-switches.92RO43`。VCS 实测见 `observe.log`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 289 项通过、0 项失败、420 项跳过，见 `node.log`。用当前采集器重录的 7 项延迟开关定向回归通过，见 `recaptured.log`。

### 长期对齐批次 583

- [x] **超过六只开关同槽到期。** 根据未确定支路全部开路和全部导通时的驱动强度，排除无法解释端点实测值的组合。VCS 在 12 ns 对七条支路录到 14 次驱动变化，`q` 持续为 X。保留六只上限的对照没有记录这 14 次变化。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 3 项范围查询一致。VNC 从七条支路全部导通的第 7 条记录跳到 `path6` 第 16 行。原生 Verdi 对 `q` 显示多驱动提示。
- [ ] **剩余边界。** 每次联合核对最多 15 只候选、512 个搜索节点，且仍要求端点证据能唯一确定组合。Verilator 5.054 编译时拒绝本用例的 `tranif1`。

证据位于 `/tmp/ww-wide-coincident-switches.8DDZ04`。上限对照见 `observations.log`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 290 项通过、0 项失败、420 项跳过，见 `node.log`。用当前采集器重录的两项同槽开关定向回归通过，见 `recaptured.log`。

### 长期对齐批次 584

- [x] **确定争用叠加强不确定驱动。** VCS 在 14 ns 观测到 `mixed_contention_net` 为 X，确定驱动为 `pull 0` 与 `pull 1`，候选支路增加了 `strong 0`。报告保留两类证据，并在 21.3 ns 候选开路后记录确定争用。反向用例 `held_mixed_net` 在 7 ns 进入 X，12.3 ns 增加 `strong 1` 候选，21.3 ns 恢复两路 pull 强度，期间四态值持续为 X。
- [x] **双后端和桌面对照。** 12 项范围和时间点查询在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 从 14 ns 打开原理图，高亮两路确定驱动与候选路径，跳到 `mixed_contention_optional` 第 57 行。原生 Verdi 对同一网显示多驱动提示。
- [ ] **剩余边界。** 记录的路径树须能表达候选开路时仍存在的两路等强驱动。需要另一条确定路径才能重建该争用的拓扑仍待核查。Verilator 5.054 编译时拒绝本用例的 `tranif1`。

证据位于 `/tmp/ww-mixed-contention.iBQRw2`。原始 VCS 录波见 `verified/raw.jsonl`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 290 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 585

- [x] **候选开路后经另一条路径仍存在的确定争用。** VCS 在 14 ns 录到远端 `0` 可经不确定的 `tranif1` 以 strong 强度到达。候选开路模型中，同一远端信号经确定的 `rtran` 以 pull 强度到达，与本地 pull 1 争用。录波记录两组驱动和各自的路径，21.3 ns 的实际开路再次证实了较弱的争用。持续 X 用例也记录了 12.3 ns 的候选接入。
- [x] **双后端和桌面对照。** 8 项范围和时间点查询在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 同时显示确定与候选路径，可从 `fixed_path` 跳到 RTL 第 6 行。原生 Verdi 对同一网显示多驱动提示。
- [ ] **剩余边界。** 当前证据比较候选全部开路的确定驱动和全部导通时的最大可达强度。混合拓扑内需要部分候选组合才能解释端点的情况仍待核查。Verilator 5.054 编译时拒绝本用例的 `rtran` 和 `tranif1`。

证据位于 `/tmp/ww-alternate-contention.cYHCEv`。旧版和新版录波见 `baseline/raw.jsonl` 和 `final/onset/raw.jsonl`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 291 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 586

- [x] **无延迟开关的 X/Z 控制。** VCS 在 10 ns 观测到高有效开关的 X 控制和低有效电阻开关的 Z 控制。驱动记录保留了两类控制值，低有效支路记录了从 strong 到 pull 的衰减。另一条已知断开的支路保持排除。持续为 X 的网络记录了 10 ns 候选驱动接入和 15 ns 退出。
- [x] **双后端和桌面对照。** 12 项范围与时间点查询在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 从低有效支路的原理图跳到 `low_path` 第 10 行。原生 Verdi 对同一网显示多驱动提示。
- [x] **相关控制的证据边界。** 两只相反极性的串联开关共用同一控制。VCS 的两个二态对照均保持高阻，控制为 X 时却显示 `StH`。记录中的两段路径解释了仿真器的四态传播。批次 587 补上二态路径冲突标记。Verilator 5.054 拒绝本用例的 `tranif1` 和 `rtranif0`。

证据位于 `/tmp/ww-undelayed-unknown.rOI0yx`。修复前后见 `baseline/raw.jsonl` 和 `verified/raw.jsonl`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`，相关控制探针见 `correlated/run.log`。

类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 292 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 587

- [x] **共用控制造成的二态路径冲突。** VCS 在 10 ns 录到串联用例 `series_net` 的 `StH`。控制为 0 和 1 时该网均保持高阻。范围和时间点报告保留四态驱动证据，并标记同一个控制在串联两级分别需要 1 和 0。并联对照有两级低有效路径，在控制为 0 时可导通，报告未标记二态冲突。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 12 项范围与时间点查询一致。VNC 显示两级开关的导通条件，并可从 `series_low` 跳到 RTL 第 6 行。原生 Verdi 在该网的范围查询显示 `No bus contention`。
- [x] **后续验收。** 多条驱动路径的联合二态约束和中间节点的 10 ns 归因分别见批次 588 和 589。瞬时二态要求适用于控制值直接决定导通的无延迟开关。Verilator 5.054 编译时拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-correlated-switch.doiyce`。VCS 对照见 `verified/run.log` 和 `verified/raw.jsonl`，双后端见 `parity.log`，VNC 见 `desktop/verified.json`，原生对照见 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 293 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 588

- [x] **对立驱动路径的联合二态条件。** VCS 在 10 ns 对 `distinct_net` 和 `together_net` 均录到 `StX`。`distinct_net` 的二态对照在同一控制为 0 时只有 `strong 0`，为 1 时只有 `strong 1`。范围和时间点报告保留四态证据，同时标记该对驱动无法共同导通。`together_net` 的两条路径在 `pair_en=1` 时同时接入，报告没有冲突标记。
- [x] **双后端和桌面对照。** 12 项范围和时间点查询在 Verdi NPI 和独立 FSDB/KDB 后端一致。VNC 显示两条对立驱动路径各自的导通条件，可从 `distinct_low` 跳到第 16 行。
- [ ] **剩余边界。** 联合检查针对录波中保留的每对对立驱动及其路径。延迟开关和旧录波缺少可验证的瞬时导通条件时，保留开放约束。中间节点归因的修复见批次 589。Verilator 5.054 编译时拒绝用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-joint-switch-controls.KKWjql`。四态和二态对照见 `verified/run.log`，双后端结果见 `parity.log`，桌面对照见 `desktop/verified.json` 与 `native-report.png`。

构建和类型检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 293 项通过、0 项失败、420 项跳过，见 `node.log`。原生 Verdi 对 `distinct_net` 的同一范围显示多驱动提示。

### 长期对齐批次 589

- [x] **中间节点的 X 驱动。** VCS 在 10 ns 录到 `middle` 和 `bypass` 进入 X。录制器现在剔除没有驱动的树形末端支路，范围和时间点报告分别保留经过 `series_low` 和 `shared_low` 的有效证据。前后两份事件文件只有这两个事件新增了驱动路径。以串联、并联网络末端为目标时，从驱动到目标的路径仍包含其控制条件。
- [x] **双后端和桌面对照。** Verdi NPI 和独立 FSDB/KDB 的 24 项查询一致。VNC 在 tick 100 亮显 `one → series_low → middle` 和控制 `en`，可从开关跳到 RTL 第 6 行。原生 Verdi 对 `middle` 的同一区间显示多驱动提示。
- [ ] **剩余边界。** 连接候选替代路径的环路端点继续参与证据检查。显式高阻末端的原始探针见 `highz-probe/run.log` 和 `highz-probe/raw.jsonl`，修复见批次 590。Verilator 5.054 在编译阶段拒绝本用例中的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-floating-switch.31aZQP`。录波事件差异见 `raw-diff.log`，双后端见 `parity.log`，VNC 结果和原生报告见 `desktop/verified.json` 与 `native-report.png`。VPI 严格编译和 TypeScript 类型检查通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 293 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 590

- [x] **显式高阻支路的 X 归因。** VCS 在 10 ns 录到 `highz_middle` 为 `StH`。远端当时为 Z，报告保留经 `highz_low` 的 1。远端于 13 ns 改为驱动 0，14 ns 的 `StX` 报告包含两个支路，并标明这对驱动的二态导通条件互斥。同一 VCS 用例的修复前后原始记录只在 10 ns 新增驱动证据。
- [x] **双后端与相邻用例。** Verdi NPI 和独立 FSDB/KDB 的 28 项查询一致。使用新 VPI 库重录向量、无延迟和混合开关网络，6 项定向回归通过。VNC 在 10 ns 和 14 ns 分别高亮一路和两路驱动，从两只开关可跳到 RTL 第 33 行和第 32 行。原生 Verdi 的同一区间报告提示多驱动。
- [x] **持续 X 段里的标量强度变化。** 保持控制为 X，远端于 13 ns 从 Z 改为驱动 0。VCS VPI 在目标值保持 X 时录到一次从 `StH` 到 `StX` 的驱动变化。范围和时间点的修复见批次 591。Verilator 5.054 在编译阶段拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-highz-switch.uUHe1C`。修复前后差异见 `raw-diff.log`，双后端见 `parity.log`，重录回归见 `recaptured-tests.log`。桌面和原生 Verdi 见 `desktop/verified.json`、`desktop-driving/verified.json` 和 `native-report.png`。持续 X 变体见 `held-probe/run.log`、`held-probe/raw.jsonl` 和 `held-probe/reports.jsonl`。VPI 严格编译和 TypeScript 类型检查通过。

含 OpenTitan、Nova 和新录 VCS 样本的集中回归 294 项通过、0 项失败、420 项跳过，见 `node-retry.log`。

### 长期对齐批次 591

- [x] **标量持续 X 段里的驱动更新。** VCS 在 10、13 和 15 ns 依次录到 `StH → StX → StH`，目标在 16 ns 恢复。范围报告保留 10 ns 的首次 X，并在 13 和 15 ns 分别列出两路和一路驱动。14 和 15.5 ns 的时间点查询返回各自最近的驱动证据。分页从 13 ns 继续。原录波中的值回调已包含驱动证据，可以直接读取。
- [x] **后端和桌面验收。** Verdi NPI 与独立 FSDB/KDB 的 10 项范围、分页和时间点结果一致。VNC 在 13 ns 显示驱动变化及二态互斥说明，可跳到 `highz_high` 的 RTL 第 32 行。原生 Verdi 对相同区间提示多驱动。
- [ ] **剩余边界。** 该路径要求有序录波能验证目标在整个时间槽内保持 X。关闭有序录制的实测只保留首次归因。同 tick 内多次强度变化的复现见批次 592。向量位在不同 tick 的驱动更新已在批次 592 修复。Verilator 5.054 拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-held-switch-strength.PPcJmN`。VCS 强度和原始事件见 `verified/run.log` 与 `verified/raw.jsonl`。双后端见 `parity.log`，VNC 和原生 Verdi 见 `desktop/verified.json` 和 `native-report.png`。无有序录制与向量变体见 `stable-only/report.jsonl` 和 `vector-probe/report.jsonl`。构建和类型检查通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 295 项通过、0 项失败、420 项跳过，见 `node.log`。批次 590 录波的直接重放见 `old-capture-replay.jsonl`。

### 长期对齐批次 592

- [x] **向量位持续 X 时的驱动更新。** VCS 的升序 `held_up[1]` 和降序 `held_down[5]` 在 10 ns 进入 X，13 ns 增加一路驱动，15 ns 回到一路。整条总线、单独选位、分页恢复及范围从 13.5 ns 开始的查询均与该记录一致。相邻位于 11 ns 和 14 ns 翻转时，驱动路径未变化，这两个时刻不产生驱动更新。14 ns 的光标查询仍返回 13 ns 的证据。
- [x] **双后端和桌面对照。** Verdi NPI 与独立 FSDB/KDB 的 42 项查询一致。VNC 可从 `held_down[5]` 在 13 ns 的驱动更新跳到 `held_down_high` 的 RTL 第 45 行。原生 Verdi 对该位在同一区间提示多驱动。
- [ ] **同一 tick 内的强度往返。** 通过阻塞赋值和 NBA 在 13 ns 让远端驱动从 Z 改成 0 再回到 Z。VCS 在标量和向量位上均录到两次回调，对应 `StH → StX → StH`。当前向量范围报告只检查最后的驱动快照，因驱动集合恢复原状而漏掉两次更新。Verilator 5.054 编译时拒绝该用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-held-vector-strength.nB9237`。VCS 录波见 `verified/run.log` 和 `verified/raw.jsonl`，双后端结果见 `parity.log`，桌面和原生 Verdi 见 `desktop/verified.json` 和 `native-report.png`。同 tick 变体见 `same-tick-nba/run.log`、`same-tick-nba/raw.jsonl`、`same-tick-nba/report.jsonl`。构建、类型检查和定向回归通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 296 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 593

- [x] **同 tick 内的驱动顺序。** VCS 的标量、升序向量位和降序向量位均在 13 ns 录到 `StH → StX → StH`。范围报告按回调顺序列出第 1 次的两路驱动和第 2 次的一路驱动，分页恢复保留两条。13 ns 的时间点查询返回槽末的一路驱动。相邻位同 tick 进入 X 的探针也保留了两次驱动更新，并单独列出相邻位的 X。
- [x] **双后端和桌面对照。** Verdi NPI 与独立 FSDB/KDB 的 52 项查询一致。VNC 逐条打开同 tick 的两次观察，分别显示对应的驱动图，并可跳到 RTL 第 45 和 46 行。原生 Verdi 对同一区间提示多驱动。关闭 FSDB 有序录制后，该录波只确认首次 X 归因。
- [ ] **首次 X 与后续驱动变化共用一个 tick。** 在 10 ns 令控制进入 X，再通过 NBA 驱动远端，VCS 在同一 tick 录到首次 `StH` 和随后的 `StX`。当前范围报告把首次 X 列为未解析。Verilator 5.054 拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-same-tick-strength.uPoxrw`。原始 VCS 记录见 `verified/run.log` 与 `verified/raw.jsonl`。两种后端见 `parity.log` 和 `vector-parity/parity.log`。桌面与原生 Verdi 见 `desktop/verified.json`、`desktop-final/verified.json` 和 `native-report.png`。首次 X 变体见 `same-bit-onset/report.jsonl`，相邻位变体见 `sibling-onset/report.jsonl`。构建、类型检查和定向回归通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 297 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 594

- [x] **同 tick 的首次 X 和驱动变化。** 标量与升序、降序向量位在 10 ns 首先以一路驱动进入 `StH`，随后在同一 tick 增加一路成为 `StX`。范围报告依序显示首次 X 和后续驱动变化。带变化序号的查询返回首次的一路驱动，普通光标查询返回槽末的两路驱动。分页可从同一 tick 的驱动观察继续。
- [x] **双后端和桌面对照。** Verdi NPI 与独立 FSDB/KDB 的 49 项查询一致。VNC 验证首次 X 排在驱动更新之前，并可从更新跳到 RTL 第 45 行。原生 Verdi 对同一位的 9–11 ns 查询提示多驱动。批次 593 的原始复现录波可以直接重放。
- [x] **同一 tick 内的多段 X。** VCS 探针依次录到 `StH → StX → St0 → StX → StH`。批次 595 补齐两段 X 内的驱动更新和槽末光标归因。Verilator 5.054 在编译阶段拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-onset-and-strength.nDGBIS`。VCS 录波见 `verified/run.log` 和 `verified/raw.jsonl`，双后端见 `parity.log` 和 `scalar/parity.log`。桌面与原生 Verdi 见 `desktop/verified.json` 和 `native-report.png`。多段 X 探针见 `repeated-onset/run.log` 和 `repeated-onset/report.jsonl`。构建、类型检查和定向回归通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 298 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 595

- [x] **同 tick 内各段 X 的驱动更新。** VCS 在 10 ns 对标量、升序和降序向量位录到 `StH → StX → St0 → StX → StH`。范围报告按逻辑变化 1、驱动观察 1、逻辑变化 3、驱动观察 2 显示。两个有序光标查询分别定位进入 X 时的一路和两路驱动，普通光标查询返回槽末的一路驱动。分页从第二次进入 X 和同 tick 的两条驱动更新继续。
- [x] **双后端和桌面对照。** Verdi NPI 与独立 FSDB/KDB 的 62 项查询一致。VNC 确认四条记录的排列，以及两条驱动更新分别跳到 RTL 第 45 和 46 行。原生 Verdi 对该位的 9–11 ns 查询提示多驱动。旧 VCS 复现录波可直接重放。
- [x] **在上一 tick 已进入 X 的首段。** VCS 变体于 9 ns 进入 `StH`，在 10 ns 的首次逻辑变化前录到 `StX`。批次 596 补齐退出第一段 X 之前的驱动更新。Verilator 5.054 在编译阶段拒绝本用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-repeated-x-onset.SpWbCt`。VCS 回调见 `verified/run.log` 和 `verified/raw.jsonl`，双后端见 `parity.log`，桌面和原生 Verdi 见 `desktop/rows.json`、`desktop/verified.json`、`desktop-final/verified.json` 和 `native-report.png`。旧录波见 `old-replay.jsonl`，上一 tick 已为 X 的变体见 `held-prefix/run.log` 和 `held-prefix/report.jsonl`。构建、类型检查和定向回归通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 299 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 596

- [x] **跨 tick 已为 X 的首段驱动更新。** 标量和升序、降序向量位于 9 ns 进入 `StH`，10 ns 首次逻辑变化前增至两路驱动，之后为 `St0 → StX → StH`。范围按顺序保留退出之前的更新、再次进入 X 和随后回到一路的更新。范围从 10 ns 截取或从该 tick 恢复分页时也能返回两次更新。只有退出而无再次进入的 VCS 变体仍能返回退出前的更新，槽末光标处为确定值。
- [x] **双后端和桌面对照。** Verdi NPI 与独立 FSDB/KDB 的 62 项查询一致。VNC 在分三页加载时按时间槽内位置重新排列已有结果，退出前的驱动更新打开对应驱动图，并能跳到 RTL 第 45 行。原生 Verdi 在同一区间提示多驱动。
- [ ] **证据边界。** 首段更新需要有序波形与回调的逻辑变化对得上，并需要进入该槽前的驱动证据。Verilator 5.054 在编译阶段拒绝该用例的 `tranif0` 和 `tranif1`。

证据位于 `/tmp/ww-held-prefix-strength.9vUQJW`。VCS 回调见 `verified/run.log` 和 `verified/raw.jsonl`，双后端见 `parity.log`，分页桌面、原生 Verdi 和只有退出的探针见 `desktop-pages/verified.json`、`native-report.png` 和 `exit-only/report.jsonl`。构建、类型检查和定向回归通过。

含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 597

- [x] **等值信号的时钟条件耗尽。** 时钟沿对齐且没有时移时，两侧不同的使能窗口可使一侧提前耗尽。即使配对窗口内的数据完全相同，报告也保留原生 nCompare 对应侧的 `533`。6 条稳定值规则在两种 FSDB 后端及 Verilator VCD 均匹配。VNC 验证差异表为空，点击待测侧耗尽记录可跳到 42 ns。
- [x] **复跑旧规则与新探针。** 350 条时移与窗口边界规则在两种 FSDB 后端全部匹配。60 条新录单脉冲规则在两种后端均从 13 条匹配增至 37 条。覆盖使能两侧交换和 10、20 ns 周期筛选。
- [ ] **窗口重开后的取样及非对称时钟。** 旧的 416 条矩阵仍有 110 条差异。新单脉冲矩阵余 23 条。原生对照中待测使能在 18、38 ns 重开时，原生可分别报告起点为 18、38 ns 的差异，而当前比较可在原始时钟窗内部报告变化。多信号规则还有逐对耗尽位置的差别，见 `pulse-probe/explicit`。

证据位于 `/tmp/ww-compare-current.ogiEVf`。旧规则与半窗宽复跑见 `patched/`、`patched-sdk/`、`indep/half-width/patched.log` 和 `sdk/half-width/patched.log`。新录 VCS 规则、原生报告及双后端结果见 `pulse-probe/`。Verilator VCD 对照见 `pulse-probe/stable-vcd.log`，桌面见 `desktop/verified.json`。

构建和类型检查通过。集中回归中除波形比较文件外有 249 项通过、410 项跳过。波形比较文件首次因测试变量重名无法加载，修正后单独复跑有 51 项通过、0 项失败、10 项跳过。合计 300 项通过、420 项跳过，见 `node.log` 和 `compare-suite.log`。

### 长期对齐批次 598

- [x] **使能窗重开时的单 tick 脉冲。** 对时钟沿对齐、一侧持续使能、另一侧交替保留时钟沿的对照，使用与原生一致的重开取样点及配对窗关闭点。支持重新开启点早于、等于或晚于原始 setup 窗起点，并保留原生报告的负宽度。包含多信号规则中先按原始时钟、后按有效时钟定位的 `533`。
- [x] **真实录波及桌面复验。** 两种 FSDB 后端均匹配 16 条新录多信号规则，共覆盖 864 个信号对。原有 60 条单脉冲规则从 37 条增至 58 条。旧 416 条矩阵从 306 条增至 316 条，350 条时移与边界规则全部复验通过。VNC 实测显示 38 ns 至 35 ns 的区间及槽内变化序号，点击待测侧的 `533` 到达 42 ns。
- [ ] **部分周期筛选和录波边界。** 周期筛选同时丢弃部分对侧有效时钟沿的单脉冲组仍有 2 条差异，旧 416 条矩阵仍有 100 条差异。Verilator 5.054 的本次 VCD 上，全部 54 个脉冲信号只录下初值，16 条规则的 `533` 均匹配。

证据位于 `/tmp/ww-reopen-strobe.QLzdCh`。VCS 与原生规则见 `probe/multi/`，两种 FSDB 后端见 `probe/final-*.log` 与 `single/final-*.log`。旧矩阵见 `matrix-independent/` 和 `matrix-sdk/`。Verilator VCD 对照见 `verilator/replay/parity.log`，桌面见 `desktop/verified.json`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 599

- [x] **候选周期筛选跳过基准侧有效沿时的开窗取样。** 候选保留 2、22、42 ns 的时钟，基准使能保留 12、32 ns 的时钟时，原生在 10、30 ns 的基准窗口开口取样。单信号规则报告 10–25 ns 与 30–38 ns，后续信号的第二段可在 35 ns 关闭。裁剪至 35 ns 时该对照不报告 `533`。VNC 实测单独比较 `pulse30` 得到 30–38 ns，点击基准侧 `533` 到 42 ns。
- [x] **原生双后端与集中回归。** 原有 60 条单脉冲规则在 Verdi NPI、独立 FSDB/KDB 后端均全部匹配。新录 VCS 的 14 条多信号规则从 1 条增至 12 条匹配，78 条单信号规则从 40 条增至 66 条。旧 416 条矩阵仍匹配 316 条，350 条边界和时移用例全部复验通过。
- [x] **使能窗跨过候选保留沿。** 使能于 22 ns 关闭的探针已匹配，挪到 23 ns 之后原生会把 `533` 转到候选侧，并改变第一段脉冲的关闭点和后续窗的比较。批次 600 补齐 23–25 ns 和前后两次开窗宽度不同时的已复现边界。批次 599 的 Verilator 5.054 录波里，两份 VCD 均只记录 54 个脉冲信号的初值，14 条多信号规则中有 12 条的 `533` 匹配。

证据位于 `/tmp/ww-reopen-cycle-skip.OhmsO5`。旧规则见 `single/`，新规则及双后端报告见 `probe/`，22–23 ns 交界探针见 `boundary/parity.log` 与 `boundary/verified-new-independent.json`。桌面见 `desktop/verified.json`，Verilator 见 `verilator/replay/parity.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 600

- [x] **基准使能窗跨过待测侧保留沿。** 时钟沿对齐，待测侧周期筛选保留 2、22、42 ns 的沿。基准使能原先于 22 ns 关闭，挪到 23 ns 后，原生把第一段脉冲的结束点从 25 ns 提前到 20 ns，并逐 tick 比较 20–22 ns 的同刻变化。两次使能窗均跨越保留沿时，`533` 转到待测侧的 42 ns。只有一次跨越时，对照中的两份规则均无 `533`。
- [x] **VCS、FSDB 双后端和桌面实测。** 新录的 11 条多信号规则共 594 个信号对，在 Verdi NPI 和独立 FSDB/KDB 后端均与原生 nCompare 一致。上一批的 14 条多信号规则、78 条单信号规则和更早的 60 条单脉冲规则也全部匹配。VNC 验证差异表显示 10–20 ns，点击待测侧 `533` 后游标到 42 ns。
- [ ] **双侧不连续条件及后续验证。** 旧 416 条矩阵仍有 100 条差异。72 条在配对阶段因窗口组合暂不支持而中止，4 条在信号比较阶段报告未支持，24 条只在值差异区间上与原生不同。包含基准和待测各自以不同条件开关且只有一侧执行周期筛选的组合。复验的 350 条时移和窗口边界规则全部匹配。Verilator 5.054 的 11 条规则均匹配 `533`。本次两份 VCD 各自的 54 个脉冲信号都只录到初值，同刻脉冲区间由 VCS FSDB 对照验收。

证据位于 `/tmp/ww-reopen-overlap.ny8dVK`。新规则的 VCS 录波、Verdi 原生报告与 Workbench 输出见 `probe/`，旧规则见 `prior-*/`、`single-*/` 和 `matrix-*/`。Verilator 录波检查见 `verilator/replay/evidence.log`，桌面证据见 `desktop/verified.json`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 601

- [x] **互补使能与周期筛选。** 两侧时钟沿按共同前缀对齐、使能窗口互补时，若周期筛选保留全部已使能沿，复用交替窗口配对。若筛选丢弃全部已使能沿，则无值差异，`533` 定位到该侧最后一个原始时钟沿。对应本机 `verdi.pdf` 第 1979–1980 页的 `cmpSetCmpTrigger`，具体配对和耗尽时刻由原生报告实测。
- [x] **组内后续信号的关闭点。** 短侧只剩一个使能窗、长侧还有下一窗时，后续信号的差异按短侧唯一使能窗关闭。首个信号仍按原始迭代位置比较。两种 FSDB 后端对照的 32 条、每条五对信号的规则，差异区间、值和 `533` 均一致。其中 16 条只在同一时刻的差异行排序上有区别。另用 10 条规则改变组内信号顺序，确认首对与后续对的边界。VNC 实测 `tb.a` 的差异为 10–18 ns，`tb.b` 为 10–15 ns，点击后者的待测侧 `533` 跳到 12 ns。
- [x] **独立引擎复验。** 旧 416 条矩阵从匹配 316 条增至 340 条，350 条时移和窗口边界用例、批次 599 的单信号和多信号规则、批次 600 的重叠用例均通过。新对照的 192 条 10 ns 与 20 ns 单信号规则在两个 FSDB 后端均匹配，覆盖两侧互换、周期起点 2 ns 或 12 ns、等长或短时钟、15/25/35/55 ns 的选区。Verilator 5.054 VCD 上复验了其中全部 144 条 `tb.a` 持续值变化规则。
- [ ] **部分保留和旧矩阵剩余组合。** 旧矩阵仍有 76 条差异，其中 48 条在窗口配对阶段中止，4 条报告信号比较未支持，24 条的差异区间与原生不同。新探针的 32 条 30 ns 单信号规则仍有 28 条差异。以 VCS `+fsdb+delta` 重录后，32 条多信号规则的原生报告包含 28 条同刻脉冲差异和 54 条负宽差异，两类统计有重叠。独立引擎复跑匹配 4 条，26 条在窗口配对阶段中止，2 条报告内容有差异。

证据位于 `/tmp/ww-bilateral-strobes.Lp1T2s`。双后端对照见 `matrix-*/`、`phase-*/` 与 `order-*/`，Verilator 对照见 `verilator/parity.log`，桌面见 `desktop-group/verified.json`。额外 VCS 录波、原生结果和规则见 `next30/with-delta/`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 602

- [x] **交替使能下只保留一个已使能时钟沿。** 对齐时钟的周期筛选跨过奇数拍时，从保留沿和对侧使能窗确定取样点及结束点。保留原生报告的负宽差异。原生在首个信号对上使用最后一个原始时钟沿定位 `533`，后续信号对用保留沿定位。对侧没有可用于继续配对的额外使能窗时，已复现的单窗组合不报 `533`。
- [x] **开窗处的同 tick 值及证据。** 有序比较使用开窗处的第一笔变化值，槽末模式使用最后值。新录 VCS 双侧向量用例覆盖首次值与最终值结论不同的情况，例如同一信号在两种模式分别为 `11 → 01`、`11 → 10`。两种 FSDB 后端与原生结果的值、区间和 `533` 一致。报告在同刻差异排序和打包向量范围后缀显示上有区别。
- [x] **真实录波和桌面复验。** 批次 601 的 32 条 30 ns 单信号规则、32 条多信号规则均匹配。新增的 48 条首对取样规则及 64 条选区裁剪、setup/hold 缩短和开关毛刺的规则，均经两种 FSDB 后端复验。Verilator 5.054 VCD 的 160 条持续值变化规则匹配。同刻变化用 VCS `+fsdb+delta` 验收。VNC 实测 10→8 ns 和 10→5 ns 负宽差异，点击基准侧后续信号的 `533` 跳到 2 ns。
- [ ] **旧 416 条矩阵仍有 76 条差异。** 已生成 64 条一侧持续使能、另一侧交替使能的原生多信号规则，覆盖时钟长短互换、基准和待测各自筛选及开窗相位。独立 FSDB 引擎复跑时，8 条报告内容一致，32 条因窗口组合暂不支持而中止，24 条仍有报告差异。互补使能且保留多个已使能沿的奇数拍筛选仍需核对。

证据位于 `/tmp/ww-partial-clock.OqqT0I`。原生和 Workbench 报告见 `new-independent/final-new-independent.json`、`sdk/final-sdk.json`，打包范围名称归一化复验见 `mixed-names.log`。桌面、Verilator 和非互补启用探针见 `desktop-final/verified.json`、`verilator/final.log` 、`asymmetric-oracle.jsonl` 和 `asymmetric-workbench.log`。

构建、类型检查及空白检查通过。最终集中回归包含 OpenTitan、Nova 和 VCS 录波，300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 603

- [x] **一侧持续使能，另一侧在第二个时钟窗开始交替使能。** 支持两侧时钟等长或在共同前缀后有一侧提前结束。比较按后相位使能窗的开口取样，兼顾周期筛选保留全部原始沿、丢弃全部已使能沿，以及持续使能侧只保留交替沿的情况。差异保留对应的关闭点和原生负宽区间。首个信号对和后续信号对分别按原始沿和有效沿报告 `533`。
- [x] **真实录波与桌面对照。** 32 条多信号规则的差异值、区间和 `533` 在两种 FSDB 后端均与原生一致。28 条的同刻差异行排序不同。新增 96 条单信号规则在两种后端全部匹配。Verilator 5.054 VCD 的 64 条持续值规则也匹配。VNC 实测显示 `pulse10` 的 10–15 ns 差异和待测侧 12、22 ns 两个 `533`，点击 12 ns 记录后游标到达该时刻。
- [x] **旧矩阵复验。** 匹配数从 340/416 增至 372/416，新匹配 32 条。350 条时移和窗口边界用例及批次 599–602 的专项录波复验通过。
- [ ] **剩余组合。** 44 条差异中，36 条涉及从首个时钟窗起交替使能，8 条涉及双方持续使能但一侧做周期筛选。前者包含首次窗内差异延伸、重开时的已保持值以及短时钟一侧的耗尽定位。 本批另生成了 160 条首窗启用的单信号原生报告，覆盖首次窗内差异延伸及 18、20、38、40 ns 的重开脉冲。

证据位于 `/tmp/ww-one-sided-strobes.mnaGrc`。FSDB 对照见 `new-independent/`、`sdk/` 和 `matrix-*/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。首窗启用的后续对照见 `early-native.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 604

- [x] **一侧从首个时钟窗开始交替使能。** 首窗仍逐事件比较，包含同 tick 脉冲。持续的值差异可延伸至对侧下一时钟窗的关闭点。后续使能窗按实际开口取样，可保留负宽区间。对齐后只有两对有效时钟窗且一侧提前结束时，`533` 优先定位到最后窗口之后仍待比较的信号变化。无待比较变化时使用最后一个配对沿。
- [x] **双后端与实录复验。** 两种 FSDB 后端的 160 条首窗启用单信号规则均与原生匹配。64 条多信号规则的差异值、区间和 `533` 相同，其中 56 条仅有同刻差异行顺序区别。Verilator 5.054 VCD 的 32 条持续值变化规则匹配。VNC 实测显示 20–21 ns 的差异，待测侧 `533` 从列表定位到 39 ns。
- [x] **旧矩阵复验。** 匹配数从 372/416 增至 408/416，上一批匹配项全部仍匹配。350 条时移和窗口边界用例及批次 599–603 的专项录波通过。
- [x] **双方持续使能且一侧周期筛选。** 旧矩阵剩余 8 条均涉及持续数据变化。原生报告可能在筛掉的周期上给出 10–15 ns 的区间，也可能把 20 ns 左右开始的差异保持到 21 ns 或 25 ns。批次 605 已补齐这些组合。

证据位于 `/tmp/ww-first-enabled.tMGW8K`。双后端对照见 `new-independent/`、`sdk/` 和 `matrix-*/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。双方持续使能的 64 条原生规则和复跑分别见 `continuous-native.log` 与 `continuous-workbench.log`，目前有 28 条差异。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 605

- [x] **两侧持续使能时的周期筛选与数据变化。** 保留首个共同窗中的有序比较。筛选基准侧时按保留窗开口取样。筛选待测侧时在基准窗中继续比较基准侧变化，待测侧保持该窗的开口值。基准侧从稳定值变化一次后，使用有效窗内首次可见的时间与对应的保持结束点。覆盖筛选相位 2 ns 和 12 ns，两侧时钟等长及长短互换。
- [x] **旧矩阵与实录对照。** 旧 416 条规则在两种 FSDB 后端全部匹配。此前的 64 条持续使能探针和新录的 32 组每组 44 对信号的 VCS 规则，差异值、区间和 `533` 均与原生一致。同刻结果的排序仍有差别。350 条时移和窗口边界规则及批次 599–604 的专项录波复验通过。Verilator 5.054 VCD 的 32 条持续值规则通过。VNC 实测显示 20–25 ns 的差异并跳到基准侧 42 ns 的 `533`。
- [ ] **互补使能下保留多个已使能沿。** 新录 VCS `+fsdb+delta` 对照延长到 95 ns，覆盖长短时钟、两侧互换和筛选相位。独立 FSDB 引擎复跑 32 条多信号规则，18 条报告内容一致，14 条仍有差异。

证据位于 `/tmp/ww-filtered-data.hAL4NI`。双后端对照见 `matrix-*/`、`continuous-*/` 和 `variations-*/`，桌面及 Verilator 见 `desktop/verified.json` 和 `verilator/parity.log`。互补使能的加长录波及结果见 `repeated/`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 606

- [x] **互补使能下保留多个已使能沿。** 首对窗口从两侧都已开窗时起比较，后续保留沿各推进一个对侧关闭窗。报告差异后跳过紧接的一个配对窗，因此第三个保留沿仍可报告差异。保留同刻取样和负宽区间。首个信号对以原始时钟末沿定位 `533`，后续信号对以最后一个保留沿定位。
- [x] **实录及既有规则复验。** 95 ns 录波的 32 条规则已全部与原生报告内容一致。两种 FSDB 后端也通过 16 条裁剪规则、24 条单信号规则和 12 条延长至 155 ns 的多信号规则，同刻差异行仍存在排序区别。旧 416 条规则和 350 条时移及窗口边界规则全部通过。VNC 实测显示 10–35 ns 与 120→75 ns，点击基准侧 `533` 到达 122 ns。
- [x] **Verilator 对照。** Verilator 5.054 的加长 VCD 中，155 个脉冲信号只保留初值。12 条规则的稳定值差异与 `533` 均与 VCS FSDB 上的原生报告一致。同刻脉冲由 VCS `+fsdb+delta` 验收。
- [ ] **对侧有效窗先耗尽。** 新录 15 拍对 5 拍的 12 条规则仍有 7 条差异。原生有时沿用最后的对侧关闭点，也可能把 `533` 转到对侧。原生 60→35 ns 与 58→35 ns 的报告已归档。

证据位于 `/tmp/ww-multiple-retained.iXAK62`。双后端对照见 `new-independent/final.log` 和 `sdk/final.log`，桌面和 Verilator 见 `desktop/verified.json` 和 `verilator/replay/stable.log`。对侧先耗尽的探针见 `shorter/`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 607

- [x] **对侧有效窗先耗尽。** 互补使能下，偶数或奇数相位的保留沿继续使用对侧最后一个关闭点。可配对窗数取两侧有效窗数的较小值。数量相等时两侧均无 `533`。一侧先耗尽时，该侧的首个信号对报告原始末沿，后续信号对报告最后一个有效沿。缺少有效窗但仍有原始沿时，报告该侧原始末沿。
- [x] **双后端、实录和桌面对照。** 15 拍对 5 拍的 12 条规则已全部与原生报告内容一致。双方时钟从 1 拍到 15 拍的 52 条扩展规则也通过双 FSDB 后端复验，同刻差异排序仍有区别。筛选待测侧时，后续窗使用实际使能开口取样。VNC 实测显示 60→35 ns 的负宽差异，点击待测侧 `533` 到达 32 ns。旧 416 条矩阵全部通过。
- [x] **Verilator 对照。** 44 条规则的稳定值差异和 `533` 与 VCS FSDB 上的原生报告一致。本次 Verilator 5.054 的每份 VCD 中，155 个同刻脉冲信号均只保留初值，有序差异由 VCS `+fsdb+delta` 验收。
- [x] **非零比较选区起点。** 批次 608 已修复并复验 24 条原有规则，包含起点、延迟和时移叠加时的坐标。附加纯周期录波边界见批次 620。

证据位于 `/tmp/ww-peer-exhaustion.4QZoTA`。双后端见 `new-independent/final.log` 与 `sdk/final.log`，桌面和 Verilator 见 `desktop/verified.json` 与 `verilator/stable.log`，非零起点规则及结果见 `selection/` 与 `selection-workbench.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 608

- [x] **周期筛选随选区起点调整。** 组合触发对每个选区独立计算周期相位。相同的 30 ns 周期规则从 8 ns 起比较后，最后一个保留沿从 122 ns 改为 102 ns。选区从 17 ns 起时，已对照的 2 ns 和 12 ns 延迟规则均没有可用筛选沿，对应侧保留原生 `533`。
- [x] **互补使能叠加时移。** 按两份波形各自的录制时间识别互补条件和共同时钟，再用比较时间轴上的开口和关闭点生成区间。24 条原有非零选区规则全部匹配。另对照 24 条扩展规则，20 条报告内容一致，其中互补使能的 18 条覆盖两种周期延迟及正负时移。VNC 实测同一选区的负宽差异从 40→35 ns 变为 40→37 ns，点击基准侧 `533` 到达 102 ns。
- [x] **双后端与录波边界。** 旧 416 条矩阵及 350 条时移和窗口边界规则在 Verdi NPI 和独立 FSDB 后端均通过。Verilator 5.054 VCD 对原 24 条规则和 18 条互补使能扩展规则的稳定值差异及 `533` 均匹配。同刻脉冲由 VCS `+fsdb+delta` 验收。
- [x] **持续使能、非零起点与时移叠加。** 本批复现的 4 条持续使能差异已在批次 611 修复并复验。移除使能条件的 12 条非零起点规则由批次 609 修复。

证据位于 `/tmp/ww-selection-phase.0BKyUw`。双后端对照见 `new-independent/final.log`、`sdk/final.log`、`shift-*/parity.log`、`matrix-*/` 和 `half-width-*/`。桌面证据见 `desktop/verified.json` 与 `desktop-shift/verified.json`，Verilator 见 `verilator/stable.log` 与 `verilator-shift/stable.log`。 无条件触发的对照见 `unconditional-check/parity.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 609

- [x] **无条件的单侧周期筛选按选区起点开窗。** 基准或待测侧的周期窗用该侧本地坐标筛选历史时钟沿，端点上的沿可参与配对。以 8 ns 开始、延迟和宽度均为 2 ns 的 30 ns 周期规则保留 12、42、72、102、132 ns。以 17 ns 开始的对照规则无有效配对，所有信号对均在耗尽侧的原始末沿报告 `533`。已有有效配对且末拍存在差异时，首个信号对使用原始末沿，后续信号对使用末个保留沿。
- [x] **使用双 FSDB 后端、Verilator 和桌面复验。** 原 12 份有差异的报告全部匹配。扩展到 48 份报告，涵盖 24 种起点、延迟和正负时移配置，全部匹配差异值、时间坐标和 `533`。其中 32 份与原生的同刻差异行顺序不同。另有 12 份单选区规则覆盖筛选侧互换，两种 FSDB 后端的报告内容均匹配。48 份主对照在 Verilator 5.054 VCD 上也匹配。VNC 显示首拍 12 ns 和基准侧 132、142 ns 两条 `533`，点击 132 ns 记录后游标到达 132 ns。
- [x] **复跑既有矩阵。** 416 条既有规则以及 350 条时移和窗口边界规则均通过两种 FSDB 后端。
- [x] **同一规则内的连续选区和双侧周期筛选。** 批次 610 已修复已知规则。批次 620 双后端复跑 36 条方位规则及 6 条命令次序规则，报告内容全部匹配。新增不等长录波的筛选组合继续跟踪。

证据位于 `/tmp/ww-unconditional-phase.6lzNwx`。双后端主对照见 `probe/parity.log` 和 `probe/parity-sdk.log`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。筛选侧互换、多选区和命令次序的原生对照见 `orientations/` 和 `ordering/`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 610

- [x] **保留双侧周期触发的时钟配置。** 规则导入同时保留每侧的时钟和周期设置，支持共享时钟、单侧时钟和两侧各自筛选。非零选区按本地坐标计算周期相位。单侧筛选在当前信号对报告 `533` 后结束该信号对的取样。未报告耗尽的比较可以推进到后续选区。
- [x] **纯周期触发的选区和耗尽。** 每个选区独立起算周期。待测侧在选区内没有可用采样时，可以给出完整的空比较。基准侧的首个预定采样仍在实录内、但晚于选区终点时，原生可与选区内的第一个待测采样配对，报告保留有符号区间。短实录中验证了基准侧从 4 ns 到 3 ns 的差异，以及待测侧相同条件下的空报告。
- [x] **实录、桌面及既有矩阵。** 原有 42 条和新增 42 条规则在独立 FSDB、Verdi NPI 及 Verilator 5.054 VCD 上均匹配报告内容。39 条仍有同刻差异行排序区别。另用 VCS 和 Verilator 5.054 各生成一对短录波，40 条有效规则在两个 FSDB 后端和 VCD 上均匹配。VNC 的双选区项目在首段报告 12 ns 的差异和 12、32 ns 两条 `533`，点击前一条后游标到达 12 ns。既有 416 条及 350 条矩阵通过双后端复验。
- [x] **持续使能叠加时移以及无效时钟诊断。** 36 条持续使能规则已在批次 611 修复并在批次 620 双后端复验。缺失时钟的规则行诊断见批次 612–613。

证据位于 `/tmp/ww-filtered-windows.KT7KEc`。双 FSDB 后端见 `matrix/parity-complete*.log`、`probes/parity-complete*.log` 和 `short/parity-complete*.log`。Verilator 见 `verilator/parity-complete.log` 和 `short/vcd/parity.log`，桌面见 `desktop/verified.json`，持续使能探针见 `continuous/parity.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 300 项通过、0 项失败、420 项跳过，见 `node-complete.log`。

### 长期对齐批次 611

- [x] **持续使能叠加时移及周期跳沿。** 两侧持续使能、原始时钟在各自录制坐标中对齐时，按筛选侧的保留沿与对侧关闭顺序配对。基准侧筛选可报告起点晚于终点的区间，待测侧筛选则可以在基准窗内比较基准变化，同时保持待测开口值。原生正时移样本中，选区终点后的待处理事件也可参与已开出的基准侧保留窗。首个信号对在原始末沿报告 `533`，后续信号对在最后一个保留沿报告。
- [x] **原生、双 FSDB 后端、Verilator 和桌面对照。** 批次 608 的 24 条规则及批次 610 的 36 条持续使能规则均匹配原生报告内容，其中 26 条仍有同刻差异行顺序区别。Verilator 5.054 VCD 的 36 条规则均匹配稳定值差异和 `533`。11 条规则中的同刻脉冲由 VCS FSDB `+fsdb+delta` 对照。VNC 显示 `tb.b` 的 70→47 ns 差异，点击基准侧 `533` 后定位到 132 ns。既有 416 条和 350 条规则在两种 FSDB 后端通过。
- [x] **对侧时钟早于保留序列耗尽。** 本批在 24 条扩展规则中复现 2 条差异，在待测侧录到 3–7 拍的 20 条探针中复现 10 条差异。批次 612 已修复并复验。缺失时钟信号的失败报告见批次 612。

证据位于 `/tmp/ww-constant-shift.bh7F80`。原生对照见 `streaming.log`、`streaming-sdk.log` 和 `original/streaming*.log`，Verilator 见 `verilator/stable-final.log`，桌面见 `desktop/verified.json`，较短待测录波见 `extension/expanded*.log` 和 `short-peer/parity*.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 300 项通过、0 项失败、420 项跳过，见 `node-streaming.log`。

### 长期对齐批次 612

- [x] **时移和周期筛选下的短时钟配对。** 比较基准侧保留沿数量与待测侧可用沿数量。待测侧先耗尽时，使用其末沿报告 `533`，剩余可配对的差异可使用最后一个待测关闭点。两侧可用拍数相等时无 `533`。待测侧仅保留首沿时，稳定值差异止于首窗关闭点，后续信号对可用窗后待处理数据变化定位 `533`。
- [x] **实录和桌面复验。** 原先 20 条短时钟探针和 24 条扩展规则在两种 FSDB 后端全部匹配。另外复验先前 60 条持续使能与时移规则，以及既有 416 条和 350 条矩阵。Verilator 5.054 VCD 的 20 条短时钟探针在稳定值与非脉冲信号的耗尽位置上均匹配。VCS `+fsdb+delta` 验证同刻脉冲及其驱动的 `533`。VNC 显示 `tb.b` 的 70→47 ns 差异，点击待测侧耗尽记录后游标到达该波形的 42 ns。
- [x] **缺失时钟生成失败报告。** 本批 8 条原生探针和扩展用例已在批次 613 修复并复验。

证据位于 `/tmp/ww-short-clock-shift.htFUvE`。短时钟对照见 `parity.log`、`parity-sdk.log` 和 `extension/`，Verilator 见 `verilator/stable.log`，桌面见 `desktop/verified.json`，时钟诊断见 `clock-diagnostics/native.log`。

构建、类型检查及空白检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 300 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 613

- [x] **缺失时钟的规则诊断。** 导入保存全部时钟声明、声明当时的大小写选项、所属波形和原始行号。比较在配对前检查时钟，按首个无效声明产生 `101`，比较信号数为 0。覆盖无效声明随后被覆盖、声明位于最后一个配对之后、`G:` 与 `S:` 跨侧引用，以及 Tcl 续行、条件块、过程调用、默认作用域和斜杠路径。导入后的 `.waveproj` 保留源行位置。
- [x] **结果入口与实录。** 18 条失败用例在独立 FSDB、Verdi NPI 和 Verilator 5.054 VCD 上与原生的失败状态、规则行号与消息匹配。原生子进程非零退出且已写完 `.nce` 时，保留其中的诊断，并映射到原始规则行。VNC 打开已保存的项目后显示 `101`、第 4 行、待测侧和 0 条比较信号。JSON 和文本报告均保留错误。既有 416 条、350 条以及另 104 条短时钟和时移规则在双后端匹配。
- [x] **时钟参数的缺省与继承。** 6 条正向探针的差异在批次 614 修复并复验。该批区分了仅指定时钟名和同时指定时钟参数时的缺省值。

证据位于 `/tmp/ww-clock-diagnostics.hzqLB3`。双 FSDB 后端见 `verified-new-independent.json` 和 `verified-sdk.json`，Verilator 见 `verilator/new-independent.log`，MCP 见 `entry-points.json` 和 `source-line.json`，桌面见 `desktop/verified.json`。

构建与类型检查通过。含 OpenTitan、Nova 和 VCS 录波的最终集中回归 301 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 614

- [x] **时钟参数的缺省与继承。** 第一次只声明时钟名时采用 20 ns 的 setup/hold。第一次带时钟选项时，省略的 setup/hold 使用规则时间单位或基准波形的 20 tick。重设时钟或清除后重新声明会保留同侧未更新的 setup、hold、边沿和采样偏移。两侧的设置独立，并随导入的比较项目保存。
- [x] **时钟参数诊断与空选区。** 未声明时钟名却使用时钟参数时报告规则原始行上的 `101`。执行比较前按参数所属波形的记录跨度检查 setup、hold 和采样偏移，跨侧时钟源仍使用其触发器所属侧的记录跨度。未参与比较并已被覆盖的越界参数不报错。合法时钟在选区内没有配对采样时，比较可正常完成并返回空差异。VNC 打开已保存项目后显示基准侧第 6 行 setup 越界，比较信号数为 0。
- [x] **双 FSDB 后端和 Verilator 回放。** 118 条原生规则在两个 FSDB 后端各匹配 108 条，其中包括上一批的 6 条正向探针。Verilator 5.054 VCD 回放 60 条同精度长录波规则全部匹配。批次 500 的 20 条原生和 3 条 VCD 规则复验保留原有差异区间和稳定性记录，核对时统一了整数组范围后缀和同刻差异行排序。既有 416 条、350 条和另 104 条时移及短时钟规则通过双后端复验。
- [x] **不等长纯时钟录波的采样与稳定性。** 10 条差异在批次 615 修复并复验，覆盖 12 ns 采样偏移导致的 `533`、较宽 setup 导致的额外违例、同侧和跨侧时钟源。

证据位于 `/tmp/ww-clock-inheritance.zx8hfP`。双 FSDB 后端见 `new-independent.log`、`sdk.log` 和 `verified-*.json`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`，不等长录波见 `bounds-asymmetric/native-final.log`。

构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 301 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 615

- [x] **不等长纯时钟录波的比较边界。** 隐式窗口按较短录波确定终点。显式窗口可以让基准侧继续采样到待测录波结束之后，待测侧仍按自己的录波范围取样。时钟提前或延后采样时同时检查采样点和原始边沿。单侧在选区内无可用采样时，按波形偏移方向处理窗口起点上的 `533`。
- [x] **原生和桌面对照。** 批次 614 的 118 条规则全部通过双 FSDB 后端对照。新增 123 条规则中，122 条在双后端匹配，剩余 1 条为显式时间范围诊断。Verilator 5.054 VCD 的 88 条规则全部匹配。VNC 显示基准侧 `tb.clk` 从 0 到 10 ns 的 `533`，点击条目后游标定位至 0 fs。
- [x] **既有矩阵复验。** 两个 FSDB 后端复验 416 条和 350 条矩阵。另 104 条时移和短时钟规则在统一同刻差异行排序后匹配。批次 500 的 20 条规则在统一同刻差异行排序和整数组范围后缀后匹配。
- [x] **显式比较时间范围越界诊断。** 批次 616 已修复。使用 10 ns 的基准录波和 `cmpSetCmpOption -time (0ns,15ns)` 时，双方均在规则第 2 行发出 `101 <(0ns,15ns)> out of range.`，比较信号数为 0。

证据位于 `/tmp/ww-clock-offset-pairs.sJSn6J`。双 FSDB 后端见 `baseline/`、`probes/`、`apertures/` 和 `long-window/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 301 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 616

- [x] **显式时间范围诊断和导入。** 按本机 `verdi.pdf` 第 1977 页和原生实测检查基准侧时间范围。包括负起点、超过基准终点、反向、重叠和非法时间。无单位时使用规则设置或基准录波的时间精度，零结束时间按省略处理。保存的比较项目保留声明和规则行号，旧项目中的时钟检查仍能读取。
- [x] **诊断顺序。** 每条 `-time` 声明均参与检查，包括被后续命令覆盖、重置或位于最后一对信号之后的声明。与缺失时钟按规则执行顺序报告，setup 等参数在 `cmpCompare` 阶段检查。缩短待测录波或为信号对应用 shift 不改变基准范围是否合法。
- [x] **双 FSDB 后端、VCD 和桌面。** 既有 241 条录波规则在双后端全部匹配，复验包括本批修复的原始越界用例。新增 116 条探针中，两后端各 111 条精确匹配，2 条仅同刻排序不同，71 条失败诊断全部匹配。Verilator 5.054 VCD 复验 61 条失败规则全部匹配。VNC 从保存的项目显示第 2 行 `101` 和 0 条比较信号。
- [x] **合法窗口的执行边界。** 空窗口完成状态和无时钟显式窗口的待测末值延续已在批次 617 修复。开放终点的时钟窗口后接内嵌窗口时多报的 `533` 已在批次 618 修复。
- [x] **不等长录波的无时钟窗口。** 批次 617 已修复 81 条矩阵中的 22 条差异，并完成 21 条边界探针的双后端复验。

证据位于 `/tmp/ww-ncompare-window.OFxhZW`。原生探针见 `native.log`、`extra.log`、`extra2.log` 和 `tail-probes.log`，双后端见 `verified-*.json` 和 `clock-regression/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。MCP 导入 `.ncr`、`.nce` 和保存的 `.waveproj` 得到相同诊断，见 `entry-points.json`。

构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 301 项通过、0 项失败、420 项跳过，见 `node-verified.log`。

### 长期对齐批次 617

- [x] **显式比较窗口越过待测录波终点。** 无时钟比较在零 shift、有限结束时间时可用待测的末值比较到基准侧窗口终点。默认窗口、开放终点和非零 shift 仍以实际交集结束。隐式窗口恰在终点开启的差异以零长度报告。合法窗口落在录波首样本之前时正常结束，结果为空。
- [x] **完全位于待测末尾之后的窗口。** 零 shift 的有限窗口可从待测侧已读的事件继续比较，复现 Verdi 报告窗口起点之前的历史差异。覆盖首窗口、后续窗口、待测末值为 0/1、待测侧较晚起录，以及后端需要在待测录波范围内查询末值的情况。
- [x] **双后端和桌面。** 上批 81 条无时钟规则和 21 条边界探针全部匹配。新增 182 条原生探针在独立 FSDB 和 Verdi NPI 后端全部匹配。Verilator 5.054 VCD 的 102 条回放一致。VNC 打开保存项目后显示 1–2、9–14 和 16–17 ns 三条差异，点击末条后基准游标到达 16 ns。241 条原时钟规则和另外 104 条规则通过双后端复验，后者包含同刻差异行排序的规范化。
- [x] **开放终点与后续时钟窗口。** 批次 618 修复原先 16 条差异。开放和有限终点、内嵌与间隔选区及延后采样的原有 36 条规则全部通过双后端复验。新扩展差距见批次 618。

证据位于 `/tmp/ww-static-wave-tail.9vc6Jc`。新增探针见 `native.log`、`multi.log`、`independent-final.log` 和 `sdk-final.log`，原有窗口复验见 `existing/`，Verilator 见 `verilator/parity-final.log`，桌面见 `desktop/verified.json`。

构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 302 项通过、0 项失败、420 项跳过，见 `node-final.log`。

### 长期对齐批次 618

- [x] **纯时钟比较的跨选区采样。** 两侧在空选区均无可用采样时，按较早的原始边沿推进相应一侧。后续内嵌选区沿用前一选区的采样位置。首个选区起点上的延后采样边沿也可用于识别对侧耗尽。报告 `533` 后结束当前信号对的比较。
- [x] **原生与桌面对照。** 原有 36 条规则在独立 FSDB、Verdi NPI 和 Verilator 5.054 VCD 上全部匹配。批次 616 的 `range-17-clock` 同样通过。VNC 中保存的比较项目只显示待测侧 `tb.clk` 的 6–8 ns 耗尽，点击后游标定位至 6 ns。
- [x] **不同节拍下的跨窗口配对。** 批次 619 修复剩余 13 条差异，128 条控制探针和 72 条交换录波侧的边界探针现已全部匹配。

证据位于 `/tmp/ww-clock-window-cursors.VFypOM`。原有 36 条规则见 `existing/`，128 条控制探针见 `raw-trial.log` 和 `sdk-final.log`，72 条边界探针见 `probes/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 241、416 和 350 条矩阵在双 FSDB 后端全部匹配。另 104 条时移和短时钟规则，以及 116 条窗口诊断和录波规则，在统一同刻差异的行排序后匹配。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 619

- [x] **保留跨选区的时钟采样。** 相邻窗口可复用共享边界处已配对的延后采样。后续窗口可以在裁剪前配对起点上的原始边沿，保留晚于窗口末尾的采样以及其负宽区间。内嵌窗口也可保留前一窗口中已配对的同刻采样。
- [x] **修正连续空选区的耗尽位置。** 提前采样可推进原始边沿的游标。延后到空选区之外的边沿也会影响下一选区起点的配对，避免提前报出 `533`。
- [x] **原生录波与桌面。** 两个 FSDB 后端复验 36 条原始规则、128 条控制规则和 72 条交换录波侧的规则，全部匹配。用同一 SystemVerilog 夹具重新生成 VCS T-2022.06-SP2 `+fsdb+delta` 和 Verilator 5.054 VCD，双方各重放 128 条规则，均与原生 nCompare 的 FSDB 报告匹配。VNC 显示待测侧取样 11 ns、区间结束 9 ns 对应的负宽记录，点击后基准游标到达 8 ns。

证据位于 `/tmp/ww-clock-retained.aRsHCw`。双 FSDB 后端见 `original/`、`control/`、`boundary/` 和 `vcs/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 241、416 和 350 条矩阵在双后端全部匹配。另 104 条时移和短时钟规则及 116 条窗口诊断规则，在统一同刻差异的行排序后匹配。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 620

- [x] **复跑旧周期筛选和持续使能规则。** 203 条已保存的原生规则在两个 FSDB 后端全部匹配报告内容，其中 71 条的同刻差异排序与原生有别。覆盖两侧周期筛选、命令顺序、多个选区、持续使能和正负时移。
- [x] **纯周期触发的不等长录波。** 默认和开放选区按原生规则裁剪双方的本地结束时间。待测侧最后的周期窗口被截短时按原生规则抑制 `533`。对于越过录波末尾的首个待测预定采样，读取录波的末值、保留预定时间和有符号差异区间，定位仍使用实际可读的末尾 tick。
- [x] **双后端、Verilator 和桌面。** 42 条纯周期组合以及 48 条录波末尾规则，在 VCS 实录上与 nCompare 全部匹配，双 FSDB 后端结论一致。用同一夹具的 Verilator 5.054 VCD 复跑 90 条同样全部匹配。VNC 中可看到基准 9→8 ns、待测 12→10 ns 的负宽差异，点击后基准游标到达 9 ns。
- [ ] **不等长录波的时钟与周期组合。** 原 66 条单侧或双侧时钟筛选规则有 40 条差异。批次 621 修复其中 35 条，剩余 5 条涉及开放选区后接内嵌选区。

证据位于 `/tmp/ww-period-window-audit.YLb3X1`。新规则见 `verified-*.json` 和 `edge/`，旧规则复验分别见 `short/`、`matrix/`、`probes/`、`continuous/`、`ordering/` 和 `orientations/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 416 条和 350 条矩阵均在两个 FSDB 后端通过。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 621

- [x] **周期筛选后的差异区间。** 参与比较的时钟沿仍由周期窗口筛选，差异宽度由时钟 hold 与周期窗口剩余宽度共同限制。60 条原生探针覆盖两种筛选模式、五种 hold 宽度、默认和显式选区及正负时移，全部通过双 FSDB 后端复验。
- [x] **不等长录波中的筛选边界。** 默认及单个开放选区按时移后的实际交集裁剪。待测侧负移后更早结束时，有限选区也对齐到其实际结束位置。无可用采样时从有效起点报告 `533`。例 `period-1-0-0-1` 现在只比较 2 ns 的样本，基准侧在 8–10 ns 报耗尽。
- [x] **双后端、Verilator 和桌面。** 原 108 条矩阵在两个 FSDB 后端各匹配 103 条，其中包含 42 条纯周期规则。使用同一夹具的 Verilator 5.054 VCD 回放本批 222 条规则，194 条精确匹配，1 条仅同刻排序不同，27 条重现双 FSDB 后端的已知差异。VNC 点击基准侧 `533` 后游标定位到 8 ns。
- [x] **开放选区后接内嵌选区。** 原矩阵中的 5 条和扩展矩阵中的 22 条已在批次 622 修复。新增时移和相位用例继续跟踪。

证据位于 `/tmp/ww-filtered-period-edge.X0ZWXA`。原矩阵见 `verified-*.json`，宽度探针见 `probe/`，内嵌窗口见 `open/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 203 条周期规则的报告内容通过复验，同刻行排序按已有规则处理。416 条和 350 条矩阵均在两个 FSDB 后端通过。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 622

- [x] **内嵌选区的时钟周期配对。** 保留开放选区中的已配对采样及时间坐标。后续选区可复用这些采样并按其结束时间裁剪，即使生成负宽差异。待测侧仅有周期触发时，若上一选区已越过两次采样之间的间隔，按此次计划采样点报告 `533`。双侧筛选时，报告可使用保留的采样点或选区起点。
- [x] **双后端和桌面。** 原 108 条规则在独立 FSDB 与 Verdi NPI 后端全部精确匹配。54 条内嵌窗口用例中，50 条精确匹配，4 条仅相同基准时刻的差异行排序不同。Verilator 5.054 VCD 在合计 222 条用例上复现双后端结果。VNC 显示内嵌选区中待测 8→7 ns 的负宽区间，点击后基准游标定位到 8 ns。
- [x] **正时移下的其他周期相位。** 批次 623 已修复余下 4 条。60 条探针在双后端的报告内容均匹配，1 条同刻差异行的顺序与原生有别。

证据位于 `/tmp/ww-filtered-period-nested.a7IWQO`。原矩阵、内嵌窗口和新探针见对应的 `verified-*.json`、`nested/` 和 `probe/`。Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 203 条周期规则及 48 条录波末尾规则通过复验。416 条和 350 条矩阵均在双后端通过。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 623

- [x] **正时移下保留多个已配对的时钟沿。** 当待测侧录波较短，且内嵌选区从已经配对的基准采样之间开始时，可用较早的待测采样和基准末沿配对。待测侧末采样落在耗尽的周期时，使用基准末沿报告 `533`。首段只有一对时，后续周期必须在当前选区内开启才能复用。
- [x] **双后端、Verilator 和桌面。** 既有 222 条规则与新增的 36 条窗口规则在双 FSDB 后端及 Verilator 5.054 VCD 上结果一致。247 条精确匹配，11 条仅同一基准时刻的差异行排序不同。VNC 中显示两条基准时刻同为 8 ns 的差异和一条基准侧 8–9 ns 的 `533`，点击后游标定位到 8 ns。
- [ ] **内嵌选区的同刻行顺序。** 目前在相同信号对和基准时刻下以选区序号排列。原生报告可先列出内嵌选区中更早的待测样本，或在两个待测起点相同的负宽差异中先列较早结束的记录。11 条证据见 `nested/`、`probe/` 和 `expand/` 的对照 JSON。

证据位于 `/tmp/ww-filtered-period-shift.Nf1umA`。双后端对照见 `verified-*.json`，新增探针见 `expand/`，Verilator 见 `verilator/parity.log`，桌面见 `desktop/verified.json`。

既有 203 条周期规则及 48 条录波末尾规则通过复验。416 条和 350 条矩阵均在双后端通过。构建、类型检查和空白检查通过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项跳过，见 `node.log`。

### 长期对齐批次 624

- [x] **内嵌选区复用较长待测录波的已保留样本。** 双侧都用时钟筛选周期时，后续区间可重新配对前一区间保留的待测样本。选区起点已越过对应基准采样时，在选区起点报告基准侧 `533`。新增 480 条原生规则中有 18 条由内容不一致变为逐行匹配，其他规则的结果与修改前一致。
- [x] **差异表显示待测本地时间。** 原生报告与独立比较都在待测值下显示采样点或区间，按该时间可筛选差异。负宽度标在实际发生的一侧。VNC 验证了基准 8 ns、待测 5 ns 的双游标定位，原生报告的待测 8 → 7 ns 负宽度，以及保存工程重开后复现的两条待测 8 ns 记录。
- [x] **核对行序与限额选择之间的关系。** 44 条规则覆盖重复运行、总上限及每信号上限 1 至 4。两种 FSDB 后端均有 21 条逐行匹配，另 23 条仅同刻行序不同。原生不截断时可先列内嵌区间的记录，限为两条时可以只保留外层区间在同刻产生的记录。
- [ ] **多选区配对和同刻排序。** 480 条新规则中有 390 条逐行匹配，27 条仅同刻行序不同，63 条仍有采样、宽度或 `533` 内容差异。63 条里有 45 条只在基准侧叠加时钟过滤；余下 18 条双侧均过滤。按待测起点及终点统一排序会改变已匹配的规则，原生同刻展示及跨信号限额选择仍待对齐。

原生工具为本机 Verdi T-2022.06-SP2 `nCompare`。480 条规则在 VCS FSDB 的独立读取器和 Verdi SDK 后端，以及 Verilator 5.054 VCD 上逐条一致。既有 312 条规则复验结果与修改前一致。证据位于 `/tmp/ww-period-row-order.yKguK7`。见 `nested-matrix/verified-*.json`、`nested-matrix/baseline/baseline.log`、`vcd/final.log` 和 `desktop/verified.json`。

构建、类型与空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 625

- [x] **只有基准侧用时钟筛选时，重叠选区重新配对。** 保持原周期相位的内嵌选区从前一选区保留的基准采样开始重新配对。重新定相的选区若从前一选区的首个基准采样开始，仍可用该采样与重新定相后的待测周期配对。新增测试覆盖完整配对及后续待测侧 `533`。
- [x] **待测周期起点越过选区结束。** 选区内有效基准边沿可与待测录波中的首个计划采样配对，待测结束按选区边界裁剪。100 条单选区原生规则中 99 条逐行匹配，两种 FSDB 后端一致。VNC 重开独立比较工程，展示待测 7 → 6 ns 的负宽记录，点击后双侧游标分别到达 8 ns 和 7 ns。
- [ ] **剩余配对及出报告顺序。** 上批 480 条矩阵中有 26 条内容差异被修复。406 条逐行匹配，37 条仅同一基准时刻行序不同，37 条仍有内容差异。其中 19 条只在基准侧用时钟筛选，18 条双侧均启用筛选。另有一条单选区规则的待测计划起点 11 ns 越过了 10 ns 的录波终点，原生读取末值并报告负宽，独立比较仍报告 `533`。

480 条矩阵在 VCS FSDB 的独立读取器和 Verdi SDK 后端，以及 Verilator 5.054 VCD 上逐条一致。既有 312 条规则复验通过。40 条选区拆分与顺序变体逐行匹配。证据位于 `/tmp/ww-nested-reference-filter.N3m6RA`，见 `matrix/verified-*.json`、`broaden/verified-*.json`、`isolated-trial3.log` 和 `desktop/verified.json`。

构建、类型及空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。 含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 626

- [x] **待测计划采样越过录波终点。** 单选区只在基准侧用时钟筛选时，可用待测选区末端的值配对。报告保留待测计划时刻并按选区末端裁剪宽度。选区末端正好到达录波终点时，可读到录波最后一次变化。原有 100 条单选区规则全部逐行匹配。VNC 重开工程显示 11 → 10 ns，点击该行后基准和待测游标分别到达 8 ns 和 10 ns。
- [x] **周期参数诊断。** 周期超出本侧录波时长或延迟与宽度之和超出周期时，独立比较在 `cmpCompare` 行给出原生 `101`。负值参数的语法错误保留声明行号。工程保存后重开仍保留诊断。12 条声明覆盖、清除、跨组和非法参数规则中 11 条逐行匹配，1 条仅同刻行序有别。
- [ ] **重叠选区耗尽和零周期。** 新增 103 条规则通过独立 FSDB、Verdi SDK 和 Verilator 5.054 VCD 复验，逐条结果一致。75 条逐行匹配，11 条仅同刻行序有别，17 条仍有报告内容差异，主要涉及重叠选区的待测游标和 `533`。另有 14 条周期边界探针，其中 12 条匹配。原生接受周期、宽度、延迟同时为 0 的声明，独立引擎仍报告参数越界。纯周期和叠加时钟的原生记录见 `validation/zero.log`。

复验了此前的 480 条多选区和 312 条既有规则。构建、类型及空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。证据位于 `/tmp/ww-filtered-recording-tail.B9DEyV`，见 `verified-*.json`、`vcd/final.log`、`validation/` 和 `desktop/verified.json`。

### 长期对齐批次 627

- [x] **独立比较支持零周期声明。** 周期、延迟和宽度均为 0 时，纯周期侧按选区取一次样，并检查到选区末端的稳定性。叠加时钟时按本侧时钟沿取样。负时移下的开放选区使用平移后的两份录波交集。规则可保存并重开，原有参数越界诊断保留。
- [x] **双后端和桌面对照。** 18 条定向规则全部逐行匹配。94 条扩展规则涵盖双侧录波互换、时移、重叠选区及把变化中的时钟当作待比较信号。90 条逐行匹配，1 条仅同刻行序有别，3 条仍有区间宽度差异。VCS FSDB 两种读取后端和 Verilator 5.054 VCD 的结果一致。VNC 重开零周期工程后显示待测 8 → 10 ns。点击差异后，双侧游标分别到达 7 ns 和 8 ns。
- [ ] **剩余零周期边界。** 一侧零周期叠加时钟、另一侧为纯周期时，比较时钟信号自身可能触发原生负宽差异。14 条周期边界规则中 13 条匹配，剩余 1 条涉及待测计划采样越过录波尾部。单侧纯零周期与逻辑条件的组合由 Verdi 执行，独立重放仍待实现。

证据位于 `/tmp/ww-ncompare-zero-cycle.GuSBkH`。参见 `extended/verified-*.json`、`vcd/final.log`、`boundary/final.log` 和 `desktop/verified.json`。构建、类型及空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。 复验 480 条重叠选区规则和 103 条录波尾部规则。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 628

- [x] **零周期叠加时钟的带符号差异宽度。** 在时钟采样时刻实际发生值变化的信号可把选区起点保留为报告终点。适用两侧时移后的同刻变化。稳定信号仍使用已配置的保持窗。待测计划采样越过录波终点时，可保留报告时刻并读到录波末值。基准无损保存原采样位置。原有零周期规则的 4 条内容差异全部消除。
- [x] **无配对时钟时的耗尽报告。** 已有单侧零周期采样、另一侧零周期叠加时钟但选区内未命中时，报告时钟侧 `533`，结果可完整结束。新录 VCS FSDB 的 103 条规则覆盖两侧互换、取样时变化的普通信号、时移和保持窗。4 条逐行匹配，99 条仅同刻行序有别。独立 FSDB、Verdi SDK 和新录 Verilator 5.054 VCD 结果逐条一致。
- [ ] **剩余边界。** 仍需对齐同刻差异的原生行序、限额相关保留顺序，以及单侧纯零周期与逻辑条件的组合。原有 94 条零周期规则中 90 条逐行匹配、4 条仅同刻行序有别。14 条周期边界规则中 13 条逐行匹配、1 条仅同刻行序有别。

VNC 验证了保存工程中同为基准 8 ns 的两条差异，只有变化的信号显示基准 8 → 7 ns 的负宽度。点击后游标分别到达 8 ns 和 9 ns。证据位于 `/tmp/ww-zero-cycle-width.35y24c`，见 `verified-*.json`、`vcd/final.log`、`extended/final.log`、`boundary/final.log` 和 `desktop/verified.json`。构建、类型及空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。 复验 480 条多选区规则。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 629

- [x] **单选区混合零周期的同刻行序。** 时钟侧使用零周期，另一侧使用纯周期时，按原来的比较顺序执行限额，再按反向信号对顺序显示同一基准时刻的差异。多个此类规则组的待测时间不同且基准时刻相同时，先显示待测时间较晚的记录。原有 103 条同刻规则、94 条零周期规则及 14 条周期边界规则全部逐行匹配。
- [x] **限额与桌面首条定位。** 60 条声明顺序和限额变体中有 37 条逐行匹配，比修改前增加 29 条。VCS FSDB 两种读取后端与 Verilator 5.054 VCD 的结果一致。VNC 重开工程时，完整报告先显示 `tb.clk`，限一条时保留 `tb.data`，并显示截断。点击完整报告首条后，基准和待测游标分别到达 8 ns 和 9 ns。
- [ ] **声明顺序影响稳定性以及跨组限额。** 60 条变体中还有 23 条内容差异。调换声明顺序后，第一条变化信号的负宽记录可变为 `532`，也可使后续稳定信号的宽度变为负。原生还有一条设总上限为 1 却保留两条的样本。24 条分组规则中有 6 条逐行匹配，18 条仍有内容差异。纯零周期与逻辑条件的独立重放仍待实现。

证据位于 `/tmp/ww-native-report-order.wEikdn`，见 `verified-*.json`、`baseline-all.json`、`grouped/verified-*.json`、`vcd/final.log` 和 `desktop/verified.json`。构建、类型和空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。 复验 480 条重叠选区规则。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 630

- [x] **单组混合零周期的首对信号。** 单选区只有一次配对采样时，如果首对的时钟侧信号在选区内部的采样点变化，保留覆盖选区的 `532` 和可跳转的实际变化时刻。后续信号对沿用已推进的选区起点作为时钟侧报告终点，包含值稳定的信号。变化恰好发生在任一选区边界时保留对应的值差异。
- [x] **声明顺序、限额和桌面对照。** 64 条新增规则全部逐行匹配，覆盖首对只含一个信号、调换首对及选区两端。VCS FSDB 和 Verilator 5.054 VCD 的比较结果一致，首批 32 条另通过 Verdi SDK 后端复验。此前 60 条限额规则中 59 条逐行匹配，比上一批增加 22 条。103 条同刻规则、94 条零周期规则和 14 条周期边界规则全部复验通过。VNC 显示 `tb.clk` 的 7–9 ns 稳定性记录，点击后游标到达 8 ns。后续的 `tb.data` 保留基准 8 → 7 ns 的负宽度。
- [ ] **跨组初始化和超额记录。** 24 条跨组规则仍有 18 条内容差异。不同组共享首对的初始化状态，原生探针显示待测采样 7 ns 的组先于 8 ns 的组初始化，声明顺序交换后该样本的初始化归属保持一致。另有一条单组变体在原生总上限为 1 时输出 2 条，独立重放保留 1 条。纯零周期与逻辑条件仍待对齐。

证据位于 `/tmp/ww-zero-stability-order.Oqd8Xz`，见 `verified-*.json`、`edges/final.log`、`previous/final.log`、`grouped/final.log`、`vcd/final.log` 和 `desktop/verified.json`。构建、类型和空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 631

- [x] **跨组混合零周期的初始化。** 共享基准选区和采样点、各组均只有一次配对采样时，按待测采样时刻决定哪组初始化。首组可产生 `532`，后续组沿用已推进的时钟侧选区起点。总限额按比较次序保留记录，报告继续按原生行序展示。
- [x] **双组、三组和桌面对照。** 原有 24 条跨组规则全部逐行匹配，比上一批增加 18 条。新增 36 条三组规则覆盖声明顺序的全部排列和多个总限额，全部逐行匹配。VCS FSDB 的独立读取器、Verdi SDK 和 Verilator 5.054 VCD 逐条结果一致。VNC 重开限两条的工程只保留 `tb.drop9` 的 7–9 ns 稳定性记录和 `tb.drop10` 的负宽差异。点击稳定性记录后游标定位到 8 ns。
- [ ] **跨组边界。** 基准采样不同或每组多次采样的组合、原生总限额为 1 却输出两条的单组规则，以及纯零周期与逻辑条件的独立重放仍待对齐。

证据位于 `/tmp/ww-zero-cross-group.S2TbVM`，见 `verified-*.json`、`expanded/verified-*.json`、`vcd/final.log`、`expanded-vcd/final.log` 和 `desktop/verified.json`。构建、类型检查、空白检查和分组定向测试通过。复验 480 条重叠选区规则。含 OpenTitan、Nova 和 VCS 录波的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 632

- [x] **不同采样点与多次配对的混合零周期比较。** 不同基准选区分别初始化，已验证的组合按选区及首采样推进总限额。首对时钟信号在多个采样沿发生变化时保留各自的 `532` 记录和实际变化时刻。后续信号对保留以有效选区起点为终点的负宽度。
- [x] **原生、双后端和桌面对照。** 56 条新增规则中 50 条逐行匹配，2 条仅同刻行序有别，4 条仍有内容差异。VCS FSDB 的两个读取后端与 Verilator 5.054 VCD 逐条结果一致。此前 60 条跨组规则和 103 条同刻规则全部复验通过。VNC 验证同一 0–9 ns 选区中的两条稳定性记录分别关联 2 ns 和 8 ns，点击第二条后游标跳到 8 ns。
- [ ] **仍需对齐的边界。** 两组的采样时刻相同、选区结束不同且总限额很低时，原生的保留记录仍可能不同。部分错开选区的同刻行序以及纯零周期与逻辑条件的独立重放仍待核对。另一个含重复信号对的独立原生探针超出 30 秒且未生成报告，未计入 56 条对照。

证据位于 `/tmp/ww-native-group-samples.cJyvbZ`，见 `verified-*.json`、`baseline.json`、`vcd/final.log` 和 `desktop/verified.json`。构建、类型、空白检查和定向回归通过。集中回归首次运行通过 302 项、跳过 420 项，OpenTitan 组合触发用例在 180 秒超时。同一后端和夹具单独复跑约 80 秒通过，见 `node.log` 和 `opentitan-exact.log`。

### 长期对齐批次 633

- [x] **错开选区的同刻报告和有效起点。** 比较先裁掉落在待测有效范围之前的基准时钟沿。多个规则组在同一基准时刻报告差异时，按各组选区开始和首采样进度排列。此前 56 条规则中有 54 条逐行匹配，剩余两条都是总限额设为 1 的超额记录。
- [x] **同刻开启、结束不同的窗口。** 合并限额时按报告时刻保留记录，同刻稳定性记录先于值差异，同刻的值差异优先保留较短窗口。51 条新规则中 40 条逐行匹配，3 条仅行序有别，8 条有内容差异。独立 FSDB、Verdi SDK 和 Verilator 5.054 VCD 结果一致。VNC 重开限三条工程，保留两条基准稳定性记录和较短窗口的 `tb.clk` 值差异，点击第二条稳定性记录后游标到达 8 ns。
- [ ] **总限额超额和错开窗口间的取舍。** 原生样本仍可在总限额为 1 时保留两条、在总限额为 4 时保留五条。部分错开窗口的跨组取舍、三条仅同刻行序不同的采样变体、以及纯零周期与逻辑条件的组合仍待对齐。

证据位于 `/tmp/ww-group-report-cursor.cnkdm7`，见 `verified-*.json`、`baseline.json`、`earlier/final.log`、`vcd/final.log` 和 `desktop/verified.json`。构建、类型与空白检查通过。波形比较定向回归 52 项通过、0 项失败、12 项按夹具配置跳过。包含 OpenTitan 和 Nova 夹具的集中回归 303 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 634

- [x] **错开窗口的多采样限额。** 当各组开始时刻不同、共享首个基准采样且均有后续有效配对时，总限额先计较早基准采样的记录。同一后续采样内，各组每轮各推进一个值差异，待测采样相同则优先保留较晚开始的组。新增 48 条规则均与本机 Verdi 逐行匹配，修改前为 30 条。前三档选区终点分别是 8、9、10 ns。
- [x] **双读取后端和 VNC 复验。** 新增 48 条规则和上批 51 条规则的独立 FSDB、Verdi SDK、Verilator VCD 重放结果一致。上批 51 条中 44 条逐行匹配，3 条仅同刻行序有别，4 条有内容差异。VNC 重开限六条工程后，保留四条值差异和两条稳定性记录，点击最后一条 `tb.data` 差异将波形游标定位到 8 ns。
- [ ] **剩余差异。** Verdi 在两类低限额边界各多留一条记录。三个时移变体中的同刻值差异行序、纯零周期与逻辑条件的独立重放仍待对齐。

证据位于 `/tmp/ww-staggered-sample-limits.OIjeM7`，见 `original/`、`limits/` 和 `desktop/verified.json`。较早 56 条规则维持 54 条逐行匹配，103 条同刻规则全部复验匹配。构建、类型和空白检查通过。波形比较定向回归 52 项通过、12 项按夹具配置跳过。含 OpenTitan 和 Nova 夹具的集中回归 303 项通过、420 项按夹具配置跳过，两轮均为 0 项失败。

### 长期对齐批次 635

- [x] **窗口在已有窗口的最后一拍加入时的报告行序。** 两个信号对在同一采样点取值，后加入的单采样组按规则声明顺序呈现。每信号限一条时仍使用原先的同刻行序。修正了选区结束为 8、9、10 ns 的三个变体。
- [x] **达到总限额时已开始的比较。** 错开窗口在较晚组的首对达到总限额时，保留已经推进的一条值差异。这条记录可以出现在下一采样点。两组从录波中间同一时刻开启、总限额为 1 时，保留首拍的稳定性记录和另一组已经产生的零宽值差异，结果仍标记为截断。
- [x] **本机原生和桌面复验。** 单组与双组限额矩阵 90 条、错开窗口低限额矩阵 36 条、同起点限一条矩阵 56 条全部逐行匹配。加上 258 条已有规则，总计 440 条逐行匹配。VNC 从保存工程打开限一条的结果，保留一条稳定性违例和一条值差异。点击后两边波形游标分别跳到 2 ns 和 3 ns。
- [ ] **仍需对齐的边界。** 纯零周期和逻辑条件的组合仍需由 Verdi nCompare 执行，Workbench 独立重放待实现。本机原生已复现 54 条规则，其中 36 条在独立引擎的混合触发配置阶段被拒绝，另外 18 条在零周期与条件的组合检查处被拒绝。复验另一个早期单组矩阵时，60 条中有 59 条匹配。剩余一条原生同时保留基准 8 ns 的 `tb.drop11` 和 `tb.rise9`，Workbench 只保留 `tb.rise9`。证据位于 `/tmp/ww-zero-conditional.zuHyhI` 和其 `legacy/` 子目录。

证据位于 `/tmp/ww-staggered-sample-limits.OIjeM7/overrun`，见 `order/`、`overflow/`、`cap-one/replay/` 和 `cap-one/desktop/verified.json`。最终新增的限一条矩阵在独立 FSDB、Verdi SDK 与 Verilator VCD 重放中均匹配。构建、类型和空白检查通过。波形比较定向回归 52 项通过、12 项按夹具配置跳过。含 OpenTitan 和 Nova 夹具的集中回归 303 项通过、420 项按夹具配置跳过，两轮均为 0 项失败。

### 长期对齐批次 636

- [x] **来自零周期侧的共享逻辑条件。** 按本机 Verdi T-2022.06-SP2 手册附录 D 第 1979–1980 页的触发器和波形来源定义，以及原生报告行为，单边声明的条件保留原波形归属。零周期侧按条件开启取样，对侧使用零宽周期序列。报告保留独立时刻、有符号宽度、同刻行序及条件耗尽。首对匹配时，后续信号对沿用已停留的条件采样。
- [x] **工程、桌面和双后端。** 该组合可导入并保存。VCD 规则和工程可直接独立执行。FSDB 的规则默认走原生，也可显式用 Workbench 执行。原有 54 条组合规则已有 12 条逐行匹配，另外三组 54、36、12 条对照全部匹配。独立 FSDB、Verdi SDK 和 Verilator VCD 逐条结果一致。重放上批 440 条规则全部逐行匹配。VNC 打开 VCD 规则，确认 4 条差异和负宽度，点击末条差异后双侧游标分别到达 8 ns 和 7 ns。
- [x] **条件表达式诊断。** 仅含常量的 `-when` 现在在声明行返回原生 `101`。60 条附加规则中有 56 条逐行匹配，其中 24 条为该诊断。独立 FSDB、Verdi SDK 和 Verilator VCD 重放逐条一致。
- [ ] **仍需对齐。** 原有矩阵中还有 42 条需原生执行，涉及条件来自非零周期侧、两侧独立条件及两侧皆为零周期。补充的 54 条周期侧条件规则已从 Verdi 取得原生报告。60 条表达式规则中还有 4 条会少报 `533` 条件耗尽，涉及选区开始时条件已开启、条件反相和时移表达式。非零宽度和有序毛刺组合也待对照。

证据位于 `/tmp/ww-zero-conditional.zuHyhI`，见 `gated-side/`、`pair-order/`、`order/`、`expressions/`、`periodic-gate/`、`prior/` 与 `desktop/verified.json`。构建、类型和空白检查通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的最终集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 637

- [x] **条件耗尽及移相后的选区边界。** 已开启的条件延续到选区末端时，首信号对的耗尽记录保留选区之前的实际开启时刻。延迟表达式在录波覆盖开始时初始化周期相位，多余的开启或周期采样按配对边界产生 `533`。上批 60 条表达式规则中的四条差异全部消除。新加 72 条规则逐行匹配。
- [x] **来自非零周期侧的共享条件。** Workbench 支持周期采样落在条件开闭区间内的规则，以及零周期侧的窗内稳定性和 `533`。原生报告保留条件开启时刻，查看器游标定位到实际取值的周期采样点。周期侧 54 条既有规则和 48 条反相、延迟、数据条件规则全部逐行匹配。原始 54 条规则中已有 24 条逐行匹配。独立 FSDB、Verdi SDK 和 Verilator VCD 重放逐条一致。
- [x] **保存工程和桌面。** VNC 直接打开 VCD 规则，差异行显示待测侧条件在 5 ns 开启。点击该行后，基准游标跳到 3 ns，待测游标跳到实际采样的 6 ns。保存工程的导入与重开由定向回归覆盖。
- [ ] **仍需对齐。** 原始矩阵剩余 30 条需原生执行，涵盖两侧独立条件或两侧皆为零周期。两侧皆为零周期已补充 72 条原生基线。48 条在独立引擎的混合触发配置阶段被拒绝，24 条在零周期与条件的组合检查处被拒绝。非零宽度和有序毛刺组合待对照。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h`，见 `replay/`、`longer-gates/`、`both-zero/`、`vcd/` 和 `desktop/verified.json`。此前的 440 条零周期及限额规则重放全部匹配，见 `regression/`。构建、类型和空白检查通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的最终集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 638

- [x] **双零周期下的共享条件。** 条件侧在开启时取样，对侧保留选区起点的样本并检查稳定性。跟踪首个声明信号对的结果，以确定是否保留后续 `533`。共有 48 条基线与 72 条信号声明顺序变体和本机 Verdi 逐行匹配。
- [x] **双零周期下的独立条件。** 两侧在第一个共同取值时刻配对，保留末端释放、不足的触发区间和后续到来的条件边界。24 条基线与 36 条信号声明顺序变体逐行匹配。两个读取后端与 Verilator VCD 在上述 180 条规则中逐条一致。VNC 打开独立条件规则，显示三条 `533` 和一条差异。点击差异后，双侧游标均到达 8 ns。保存工程重开已由定向回归覆盖。
- [ ] **仍需对齐。** 原始矩阵剩余 12 条需要原生执行，均为一侧零周期、另一侧非零周期且条件独立的规则。补充核对了 54 条独立表达式规则。其中双零周期的 18 条有 12 条匹配，另外 6 条涉及反相条件在选区末端的取样或耗尽。36 条不同时钟周期的独立表达式规则仍需原生执行。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `pair-order/`、`independent-expressions/`、`vcd/`、`regression/` 和 `desktop/verified.json`。此前的 680 条匹配规则保持逐行匹配。构建、类型和空白检查通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 639

- [x] **双零周期独立条件的末端配对。** 选区末端有未配对的条件开启时，按原生报告保留差异区间和 `533`。在末端的零宽度区间和共同起点后的条件重开处，保留原生对取样与耗尽记录的处理。原先 6 条差异已全部修复，18 条双零周期表达式规则与 63 条扩展窗口和时移规则逐行匹配。
- [x] **多后端和桌面复验。** 原有 180 条双零周期规则继续逐行匹配。独立 FSDB、Verdi SDK 和 Verilator VCD 的结果逐条一致。VNC 打开反相条件规则后显示两条差异与三条 `533`。点击数据差异后，两侧到达 2 ns，区间在 8 ns 截止。
- [ ] **仍需对齐。** 一侧零周期、另一侧非零周期且条件独立的原始 12 条规则仍需原生执行。另有 36 条独立表达式规则和 96 条改变周期与相位的原生对照，独立引擎仍将它们报告为需 Verdi 执行。非零宽度与有序毛刺组合待对照。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `terminal-neighbors/`、`independent-expressions/`、`independent-mixed-period/`、`desktop-639/verified.json` 与 `node-639.log`。构建、类型和空白检查通过。定向回归 53 项通过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过。

### 长期对齐批次 640

- [x] **周期不同、条件独立的零宽度规则。** 非零周期侧按周期计入其独立条件窗口中的有效采样，零周期侧按独立条件的开启取样。保留原生在条件重开、同刻关闭和末端未配对时的差异区间及 `533`。没有符合条件的周期采样时，按信号对输出耗尽记录。
- [x] **原生对照和工程重开。** 原始 54 条规则全部逐行匹配，其中剩余 12 条由 Workbench 独立执行。54 条表达式规则和 96 条周期及相位变体全部匹配。独立 FSDB、Verdi SDK 和 Verilator VCD 重放逐条一致。此前的 180 条双零周期规则和 63 条临近末端规则复验通过。保存工程重开由定向回归覆盖。
- [x] **VNC。** VCD 的混合周期规则显示一条数据差异和三条 `533`。点击差异后基准和待测游标分别到达 7 ns 和 6 ns。
- [ ] **仍需对齐。** 非零脉冲宽度与有序毛刺组合仍需原生执行。已生成并核对 `mixed-width/` 中 144 条原生基线，覆盖有序零宽度、稳定非零宽度和有序非零宽度。当前独立引擎仍将这些规则报告为需 Verdi 执行。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `regression/initial/`、`independent-expressions/`、`independent-mixed-period/`、`mixed-width/` 和 `desktop-640/verified.json`。构建、类型和空白检查通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-640.log`。

### 长期对齐批次 641

- [x] **独立条件和非零采样宽度的稳定比较。** 将周期侧的采样窗口与该侧的条件有效区间相交。修复延迟条件开启、采样窗闭合、选区末端补采样和待测侧条件耗尽，保留 `510` 两侧时间范围和 `533` 锚点。以本机 Verdi T-2022.06-SP2 的 `verdi.pdf` 附录 D 第 1979、2000 页及实际 nCompare 报告为依据。
- [x] **原生、双读者和桌面验收。** 原始和扩展录波共 96 条稳定规则逐条匹配，覆盖 1 ns 与 2 ns。独立 FSDB、Verdi SDK 和 Verilator VCD 结果一致。原有 447 条零宽度规则复验通过。另用只有待测侧出现毛刺的 VCS 有序 FSDB 复验 72 条稳定规则，全部匹配。VNC 重开规则显示一条差异和三条 `533`。点击差异后基准与待测游标分别到达 7 ns 与 6 ns。
- [ ] **有序毛刺、共享条件和稳定性诊断。** 原有 144 条有序规则仍需原生执行。新增有序 FSDB 中，72 条 `-glitch T` 规则也仍需原生执行，其中 42 条与各自的 `-glitch F` 配对报告不同。示例 `ordered-width/unconditional/0-1-9-0-1-T-1` 在 8 ns 的基准取样下报告待测毛刺。三组对照均未触发 `532`，需单独构造触发该诊断的录波。共享条件加非零宽度仍待独立实现。Verilator 的 VCD 对照用于稳定值路径，同 tick 有序证据来自 VCS 的 `+fsdb+delta` FSDB。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `mixed-width/`、`width-events/`、`ordered-width/native-summary.json` 和 `desktop-641/verified.json`。构建、类型和空白检查通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-641-final.log`。

### 长期对齐批次 642

- [x] **独立条件、混合周期的有序取样。** 周期与零周期组合可直接重放明确启用的有序比较规则。选中的样本保留同一 tick 下的变化和值序号。后续触发窗口会补查有序变化，第一对信号在重开窗口可定位到两侧的第二笔变化。定向回归覆盖工程重开、稳定模式对照和第二笔变化。
- [x] **原生和桌面复验。** 三组共 384 条规则在独立 FSDB 和 Verdi SDK 上逐条匹配，其中 216 条启用有序比较。已有 Verilator VCD 重放用例复验通过，真实同 tick 顺序使用 VCS `+fsdb+delta` 录波核对。VNC 点击 `tb.pulse` 差异后，两侧游标分别到达 9 ns 和 8 ns。表格显示基准为槽前值、待测为变化 1，并保留两侧负宽度。
- [ ] **带时移的末端重复行。** 双侧多笔变化和配对顺序扩展组共 96 条规则。将原生全信号向量后缀 `[1:0]` 与 Workbench 信号名对应后，90 条匹配，剩余 6 条在末端多报告一行或两行。包含 2 条稳定规则和 4 条有序规则。共享条件或双零周期的有序组仍待独立执行。
- [ ] **稳定性诊断和持续条件。** 新增 54 条原生规则。纯周期组的 18 条规则均产生 `532`，Workbench 与原生逐条匹配。其余 36 条带持续条件的混合周期规则由原生报告值差异或条件耗尽，其中 2 条与 Workbench 匹配，34 条仍有差距。该组包含选区内的分数时间脉冲。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `mixed-width/`、`width-events/delta-replay/`、`ordered-width/`、`ordered-multivalue/remaining-642.json`、`cycle-instability/` 和 `desktop-642/verified.json`。构建、类型和空白检查通过。此前 447 条零宽度原生规则复验通过。波形比较定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-642-accepted.log`。

### 长期对齐批次 643

- [x] **带时移的末端差异。** 同一信号已经在开窗时报告失配后，选区末端保留其原区间。末端首次失配的其他信号继续出行。第一对信号在周期采样窗关闭点使用闭合边界。上批 6 条差异已修复。多笔变化与配对顺序组的 96 条规则全部匹配，包括 48 条稳定规则和 48 条有序规则。
- [x] **双读者和桌面复验。** 独立 FSDB 与 Verdi SDK 结果一致。384 条宽度及毛刺规则、447 条既有零宽度规则和 Verilator VCD 重放继续匹配。在 VNC 打开带时移的有序规则，五条差异中 `tb.data` 和 `tb.seq` 各只出现一次。选择新出现的 `tb.opposite[1:0]` 后，基准和待测游标分别到达 9 ns 和 8 ns。
- [ ] **持续条件下的采样窗内比较。** 新增 72 条周期和正负时移规则，以及 56 条信号对顺序和单独执行规则。两组分别有 72 条和 44 条差距。原生在 6–9 ns 的同一规则中，`tb.q` 位于第一对或单独执行时均报告 6.2 ns 和 7.2 ns 的两段脉冲。将它移到后续信号对后，这两段差异从原生报告消失。`tb.data` 作为第一对时，原生保留 6–9 ns 的持续差异。应继续区分首对的选窗行为和后续信号对的保留采样。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `ordered-multivalue/normalized-summary-643.json`、`desktop-643/verified.json`、`continuous-conditions/` 和 `continuous-pair-order/`。构建、类型和空白检查通过。定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-643-final.log`。

### 长期对齐批次 644

- [x] **持续启用条件下的采样窗口。** 在一侧周期为零、另一侧具有非零采样宽度的比较中，条件覆盖整个选区时由首个信号对扫描首个采样窗口。后续信号对使用延迟后的保留值。恢复分数时间脉冲、同 tick 变化序号，以及有后续周期窗口时的 `533`。首对的耗尽诊断使用原始条件开启时间，后续信号对使用选区起点。
- [x] **原生和桌面验收。** 54 条周期及条件规则、72 条周期和时移规则、56 条配对顺序规则在独立 FSDB 和 Verdi SDK 上全部匹配。Verilator VCD 的 82 条混合周期稳定规则全部匹配。另有 7 条纯周期 Verilator 对照少一条 `tb.pulse` 的 `532`，该 VCD 将槽内两笔变化合为槽末值。VCS `+fsdb+delta` 录波保留了变化，两个读者均报告原生违例。VNC 显示两段 `tb.q` 差异和四条条件耗尽，第一段为 6.2–6.6 ns，点击后两个游标到达 6.2 ns。
- [ ] **变化的共享条件。** 已新增 48 条原生规则，覆盖不同录波提供共享条件、时移、条件开闭和两种毛刺模式。当前独立引擎仍要求 Verdi 执行这些规则。双零周期的有序比较仍待独立实现。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `cycle-instability/`、`continuous-conditions/`、`continuous-pair-order/`、`shared-width-changing/` 和 `desktop-644/verified.json`。构建、类型和空白检查通过。定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-644.log`。

### 长期对齐批次 645

- [x] **共享条件在采样窗口内开闭。** 周期窗口与来自指定录波的条件窗口相交。首个信号对扫描首个和重开的采样区间，后续信号对保留首次采样并核对重开处的同 tick 变化。没有可用窗口时按周期侧报告 `533`。首对在条件关闭点恢复匹配且下一周期重开时，诊断保留首对与后续信号对各自的时间锚点。
- [x] **双读者、VCD 和桌面复验。** 原有 48 条有宽度规则和新增 72 条信号对重排规则全部匹配原生报告。独立 FSDB 和 Verdi SDK 结果一致。60 条稳定模式规则在 Verilator VCD 上全部匹配。有序模式使用 VCS `+fsdb+delta` 录波。VNC 点击重开毛刺后，两侧分别定位到 9 ns 和 8 ns。将 `tb.clk` 置于首对后，VNC 显示两条差异和四条条件耗尽，点击时钟差异后，两侧均定位到 5 ns。
- [ ] **双零周期。** 新增 48 条原生对照。24 条有序规则当前仍要求 Verdi 执行。24 条稳定规则中有 13 条在时移、条件开闭或同一录波提供共享条件的组合下仍有差距。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `shared-width-changing/`、`shared-width-reordered/`、`desktop-645/verified.json`、`desktop-645-clock/verified.json` 和 `both-zero-ordered/`。构建、类型和空白检查通过。定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-645-final.log`。

### 长期对齐批次 646

- [x] **双零周期的独立条件与双侧声明。** 双侧可分别使用独立条件，或分别声明同一个共享条件。独立取样保留选择区间末端的 `533` 和共同边界的有序变化。共享条件的首对扫描有效窗口，后续信号对使用开启时的样本。工程保存和重开保留共享条件的双侧声明信息。
- [x] **原生和桌面验收。** 批次 645 的 48 条规则和新增 64 条信号对重排规则在独立 FSDB、Verdi SDK 上全部逐条匹配。24 条稳定规则通过 Verilator VCD 重放。此前 447 条零宽度相关规则复验通过。VNC 从共享条件的有序毛刺跳到基准 8 ns 与待测 7 ns，并显示待测侧变化 1。
- [ ] **单侧声明并继承的双零周期。** 新增 48 条原生对照。其中 9 条匹配，15 条稳定规则仍有差异，24 条有序规则仍需 Verdi 执行。原生在该路径可同时报告条件耗尽与 `532`。早期导入的工程如缺少双侧声明字段，会继续按当时的共享条件规则执行。重新导入原始 NCR 可恢复声明信息。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `both-zero-ordered/`、`both-zero-reordered/`、`both-zero-inherited/` 和 `desktop-646/verified.json`。构建、类型和空白检查通过。定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-646-accepted.log`。

### 长期对齐批次 647

- [x] **双零周期继承条件。** 区分条件声明侧和信号所属录波。取样方向由声明侧决定，条件值由源选择器指定。保存工程保留这个信息。稳定和有序模式均可执行此路径，保留 `510`、`532` 和 `533` 同时出现时的记录。首对采样值相同时，仍依据录波内的变化判断后续信号对的条件是否耗尽。
- [x] **原生和桌面验收。** 显式与省略源选择器各 48 条规则，均在独立 FSDB 和 Verdi SDK 上匹配。此前的双侧声明和独立条件规则复验通过。VNC 重开工程后同时显示一条值差异、一条稳定性违例和两条耗尽。点击基准 `tb.clk` 的稳定性违例后跳到实际变化 2 ns。
- [x] **录波能力对照。** Verilator VCD 与原生 FSDB 的 48 条稳定模式报告中，28 条完整匹配。其余 20 条的差异均涉及 `tb.pulse`。该 VCD 合并同 tick 的两笔变化，因此少了相应的 `532`，其中 4 条也少了该信号的 `533`。值差异逐条匹配。

证据位于 `/tmp/ww-zero-conditional-exhaustion.uMOH4h/both-zero`，见 `both-zero-inherited/`、`both-zero-inherited-implicit/` 和 `desktop-647/verified.json`。构建、类型和空白检查通过。定向回归 53 项通过、0 项失败、12 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 304 项通过、0 项失败、420 项按夹具配置跳过，见 `node-647-accepted.log`。

### 长期对齐批次 648

- [x] **跨会话恢复调用断点。** VCS 检查点归档保留例程名、调用方文件和行号，以及使用源码入口时的入口位置。恢复配置省略 `vcsInvocationBreakpoints` 时，重新绑定归档中的调用断点，并将历史命中关联到新断点 ID。配置显式提供列表时使用该列表，空列表也有效。旧归档可继续通过启动配置重绑。
- [x] **VCS 和桌面复现。** 修复前，从 3 ns 归档恢复后反向继续停在 0 ns。修复后，VS Code 的第二份标准 `launch.json` 配置省略调用断点，反向继续仍回到 1 ns 的线程 4。新断点 ID 从 1 变为 3，调用栈定位例程第 9 行和调用方第 17 行，Watch 读到参数 9。独立 VCS T-2022.06-SP2 使用同一归档恢复检查点，也读到 1 ns、线程 4、参数 9。依据本机《Verdi SVTB Interactive Simulation Debug User Guide》第 155–156 页的跨会话反向调试工作流。
- [x] **原生例程断点的桌面恢复。** 使用包含额外线程的 SVTB 夹具，从 3 ns 归档恢复后回到 2 ns 的线程 6。恢复的断点 ID 为 3，调用栈定位例程第 17 行与调用方第 37 行，Watch 读到 `arg.data = 9`。

证据位于 `/tmp/ww-invocation-archive.BfUTyy`，见 `before.log`、`after.log`、`desktop/verified.json`、`desktop-class/verified.json`、`native/restore.log` 和 `override.log`。构建、类型和空白检查通过。含 OpenTitan 和 Nova 的集中回归 306 项通过、0 项失败、418 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 649

- [x] **跨会话恢复断言和约束求解断点。** VCS 检查点归档保存断言层次路径和求解器 `randomize()` 调用编号。恢复配置省略对应列表时，从归档重绑断点并将历史停点关联到新 ID。显式配置的列表优先，包括空列表。早期归档可以继续通过启动配置重绑。两条定向回归在修复前均复现恢复停点缺少断点 ID，修复后通过。
- [x] **VS Code 标准启动配置验收。** VNC 中第二份 `launch.json` 配置指定检查点归档并省略对应的断点选项。从 5 ns 的断言归档恢复后，重做命中 `long_check`，反向继续命中同为 5 ns 的 `short_check`。两个停点分别关联新 ID 5 和 4，并显示录下的失败诊断。从 9 ns 的求解器归档恢复后重做到 10 ns，命中 `randomize #1`，关联新 ID 3，保留 `lower_limit` 和 `upper_limit` 的诊断。
- [x] **本机手册和原生 VCS 对照。** 对照《Verdi SVTB Interactive Simulation Debug User Guide》第 155–156 页的跨会话反向调试流程。VCS T-2022.06-SP2 UCLI 独立加载桌面生成的两个会话。两个断言检查点均在 5 ns。原生 `assertion report` 在直接加入 `long_check` 历史检查点后显示 0 次失败，断点初次命中时录下的报告显示 1 次，Workbench 重放采用录下的报告。求解器原生恢复位置为 9 ns，加入 10 ns 的检查点可查询到调用编号 1。

证据位于 `/tmp/ww-verification-breakpoint-archive.5UzKr3`，见 `before.log`、`after.log`、`desktop-assertion/verified.json`、`desktop-solver/verified.json`、`native-assertion/restore.log` 和 `native-solver/restore.log`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 311 项通过、0 项失败、413 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 650

- [x] **普通源码断点的跨会话反向调试。** 修复前，编辑器和波形工程的普通行断点可以正向命中，归档却缺少四次同 tick 的命中记录。现在对已登记且实际命中的断点使用同一套检查点记录。载入归档时，按当前编辑器和工程断点重新绑定 ID。在已绑断点的历史停点上恢复时，初始暂停也会报告该 ID。
- [x] **VS Code、Verdi 和原生 VCS 对照。** 本机手册《Verdi SVTB Interactive Simulation Debug User Guide》第 144、155–156 页描述了反向继续及跨会话恢复。Verdi T-2022.06-SP2 正向在 5 ns 依次停在第 7、7、7、17 行，反向三次回到同一时间的第 7 行。VNC 用标准 `launch.json` 保存后重开，工程第 17 行的 ID 从 1 变为 4，编辑器第 7 行的 ID 从 2 变为 5。反向三次读出 `marker=2,1,0`。独立 VCS UCLI 载入同一归档并加入对应检查点，读值顺序相同。
- [x] **历史保留边界。** 逐次回查沿用工作台的 16 条断点历史上限，同时受底层 VCS 可用检查点限制。跨会话恢复的绑定依据当前编辑器的源码断点和启动时载入的波形工程。

证据位于 `/tmp/ww-source-breakpoint-archive.5U6lvK`，见 `before.log`、`focused.log`、`desktop/verified.json`、`desktop/restored.png`、`native/restore.log` 和 `verdi/verdiLog/sim.log`。构建、类型检查和 6 项定向回归通过，其中 3 项覆盖信号、绝对时间和相对时间断点的旧归档路径，见 `project-history.log`。含 OpenTitan 和 Nova 的集中回归 319 项通过、0 项失败、406 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 651

- [x] **按编译目录解析日志里的相对源码。** 版本 1 回归清单每个运行可设置 `sourceWorkingDirectory`。工具先解析日志路径，再按 `sourceRoot` 或解析后文件所在的 Git 工作树生成归组路径。分组摘要、分页、源码跳转和 VCS 源码停点共享这一路径处理。原始日志路径、行号和记录号保留。定向回归覆盖同名源码位于不同目录和省略 `sourceRoot` 的运行。
- [x] **真实回归及桌面证据。** VCS T-2022.06-SP2 从两个目录编译同一 RTL，分别报告绝对路径和 `../../rtl/source_tb.sv`。断言与 UVM 格式错误原先共拆成四组，修复后为两组，每组两条。加入 Verilator 5.054 从相对路径编译所得的日志后，UVM 格式错误组有三条。VNC 的 **Regression Triage** 从该组选择相对路径运行，打开对应工作树的源码第 6 行。
- [ ] **原生 RDA 分组对照。** 按本机《Regression Debug Automation User Guide》第 16–19 页，以同一对 VCS 原始日志执行 `autorca`。原生分组阶段未能签出 Verdi Apex/Ultra，输出报告为空。

证据位于 `/tmp/ww-regression-source-paths.LDWYwE`，见 `before.json`、`after.json`、`verilator-comparison.json`、`desktop/verified.json` 和 `rda/compare.log`。构建、类型检查、同 ID 重试及跨工作树归组的三项定向测试通过。含 OpenTitan 和 Nova 的集中回归 312 项通过、0 项失败、414 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 652

- [x] **同 ID 重试占据原区间时保留握手证据。** 复现中基准与重试的起止时间和响应值相同。比较器原先将重试配成原请求。现在对照相对通道事件的物理时间和字段。当其他事务的握手与字段提供唯一配对时，让出发生冲突的时间匹配。原区间的握手时序相同时，仍可在该区间报告响应数据差异。
- [x] **VCS、Verilator 和桌面对照。** 同一 TL-UL 夹具分别用 VCS T-2022.06-SP2 和 Verilator 5.054 录波。基准占用 3–10 ns，重试也占用 3–10 ns，原请求延至 13–20 ns。两种录波都把 13–20 ns 与基准配对，重试单列为新增，比较全部字段和仅比较 `d_data` 的结果相同。另一组保留 3–10 ns 的握手时序并修改响应值，两种录波都在该区间报告 `d_data` 差异。VNC 的 **Compare Protocol Transactions** 显示了延后配对和新增重试两行。
- [x] **本机 Verdi 资料与读盘对照。** 核对《Verdi Transaction and Protocol Debug User Guide》第 133–137 页的事务比较和字段选择。使用 Verdi `vcd2fsdb` 转换上述 VCS 录波，经 Verdi SDK 读盘后，Workbench 比较得到相同结果。此用例的配对规则由 Workbench 执行，原生 tTableView 的配对结果待用含事务流的录制进一步核对。

证据位于 `/tmp/ww-tlul-phase-priority.mlMwoU`，包括 `before.log`、`focused.log`、`vcs/all-fields.json`、`verilator/all-fields.json`、`verdi/results.json` 和 `desktop/verified.json`。构建、类型检查和定向回归通过。含 OpenTitan 和 Nova 的集中回归 312 项通过、0 项失败、414 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 653

- [x] **原生 tTableView 的 TL-UL 重试对照。** 用 VCS T-2022.06-SP2 录制原生请求流和 A 握手关系。FSDB 的结束时间为 D 握手当刻，分别是 9 ns 和 19 ns。按本机《Verdi Transaction and Protocol Debug User Guide》的事务比较和时间容差设置实测。零容差下，Verdi 配对同在 3–9 ns 的两笔请求，选中 `accept_delay` 时显示 2 ns 与 4 ns 的差异。起止容差均设为 10 ns 后，Verdi 把基准 3–9 ns 配到字段相同的 13–19 ns，并将 3–9 ns 的重试列为仅待测侧存在。
- [x] **FSDB 比较在容差内优先匹配字段相同的唯一事务。** 修复前 Workbench 在 10 ns 容差下仍配到旧区间。修复后命中容差边界时配到 13–19 ns，保留起止偏移量，并单列插入的重试。任一启用的容差比该偏移量小 1 fs 时，定向回归确认仍在原区间报告字段变化。使用跨流握手关系的独立匹配和原区间响应数据变化也已复验。VNC 修改两项容差后，比较面板只剩 3 ns 的新增重试。
- [ ] **继续对照多个字段完全相同的候选。** 已验收字段能唯一识别的情况。多个候选都满足同一容差且字段相同的配对顺序仍待用原生 tTableView 核对。

证据位于 `/tmp/ww-tlul-native-phase-table.t8Ijs4`，见 `before-tolerance.json`、`timing-tolerance.json`、`linked-tolerance.json`、`native-attributes/attributes-wide.png`、`tolerance10/result-small.png` 和 `desktop/verified.json`。构建、类型检查和 4 项定向回归通过。含 OpenTitan 和 Nova 的集中回归 317 项通过、0 项失败、410 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 654

- [x] **用两项时间容差识别重复字段下的唯一配对。** 比较器在同身份、同字段值的候选中核查启用的起止时间约束。若两条记录互为唯一候选，就用该配对。定向回归覆盖只启用结束时间、任一方向有多个候选以及不同记录刻度。
- [x] **原生 FSDB 和 VNC 对照。** 使用 VCS T-2022.06-SP2 录制的 6 笔基准和 13 笔待测事务，在 Verdi tTableView 中将起止容差均设为 10 ns，并选中 `accept_delay`。六组配对均与修复后的 Workbench 相符。修复前六笔基准均报告身份歧义。VNC 的 FSDB 比较面板只显示待测侧独有的七笔。
- [ ] **同一窗口内仍有多个候选时的原生规则。** 两组额外的原生录制显示候选选择还与相邻事务有关。在基准起点 200、204 ns，待测起点 193、201 ns 的样本中，Verdi 为较早的基准选择 193 ns，保留两笔配对；在另一个样本中，它为 240 ns 选择 242 ns，跳过更近的 241 ns。竞争窗口及同分候选的规则仍待核对。

证据位于 `/tmp/ww-native-tolerance-order.xzawfr`，见 `isolated/before.json`、`isolated/after.json`、`isolated/native/result.png`、`native/result.png`、`distance/native/result.png` 和 `desktop/verified.json`。构建、类型检查和定向回归通过。含 OpenTitan 和 Nova 的集中回归 318 项通过、0 项失败、410 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 655

- [x] **从竞争窗口恢复有序配对。** 同身份、同字段值且满足启用的起止容差时，计算能保留最多事务的有序配对。只有在每种最大配对中都出现的对应关系才作为该步骤的匹配依据。原生 Verdi T-2022.06-SP2 在 10 ns 容差下，把 60、64 ns 的基准事务分别配到 52、60 ns。修复前 Workbench 仅将 60 ns 与同刻候选配对，修复后与原生一致。
- [x] **原生 FSDB 和 VNC 验收。** VCS 录制的矩阵含 11 笔基准、13 笔待测。四个能由全段顺序唯一确定的区段共八笔，修复后与 Verdi 逐笔对应。仍有多个最大配对的两个区段在 VNC 显示八条身份歧义记录。定向测试覆盖只启用结束时间和竞争区段旁可确定的配对。另将 65,536 个四对四关系矩阵逐个与穷举结果对照。
- [ ] **原生择优余项。** 两个未消歧的区段中，Verdi 分别选择了 100→101、104→106 ns，以及 220→228 ns。Workbench 仍显示这些候选的歧义。每组有序搜索最多处理 25 万条候选对应，超过时使用互为唯一候选的规则。

证据位于 `/tmp/ww-fsdb-forced-order.pRYiVG`，见 `before.json`、`after.json`、`native/result.png`、`desktop/verified.json`、`ordered-exhaustive.log` 和 `dense.log`。构建、类型检查和定向回归通过。含 OpenTitan 和 Nova 的集中回归 318 项通过、0 项失败、410 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 656

- [x] **缩短密集事务的容差查找。** 比较器对启用的起止时间约束分别定位候选范围，扫描较小的范围并检查另一项约束。每侧一万条同起点、不同终点的合成记录全部配对，单次比较耗时从 6.44 秒降为 0.28 秒。每侧十万条在 1.70 秒内全部配对。32,768 次查询与线性扫描逐项一致，覆盖开放区间和单侧时间约束。批次 655 的原生 FSDB 矩阵重跑报告逐字节一致。
- [ ] **继续核对 Verdi 择优规则。** VCS T-2022.06-SP2 录制的原生矩阵在两个候选均晚于基准时选择较晚者，四个等间距候选时选择第二笔，五个时选择最后一笔。单独测试中，基准 100 ns 与候选 105、108 ns 比较时，Verdi 选择 108 ns。向被比较流的容差窗口外补前后事务，或在另一个流内先录制一至四笔，都观察到同一选择。候选排名还需更多证据，Workbench 保留目前的歧义结果。

证据位于 `/tmp/ww-fsdb-native-order-probes.Hp9rHm`，见 `rank/native/result.png`、`only/native/result.png`、`id-shift/4/native/result.png`、`dense-before.log`、`dense-after.log`、`dense-large.log`、`window-check.log` 和 `existing-forced.json`。构建、类型检查和空白检查通过。含 OpenTitan 和 Nova 的集中回归 318 项通过、0 项失败、410 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 657

- [x] **识别源码工作树的符号链接别名。** 显式配置的源码根目录若使用链接路径，归组和 RTL 变更关联都会在需要时解析实际路径。未指定根目录时，对现存的绝对源码路径或从编译目录解析的路径，优先查找实际文件所在的 Git 工作树。失败详情保留日志的路径和行号。定向测试覆盖显式别名、通过子目录别名推断 Git 根目录以及真正位于根目录外的记录。
- [x] **真实 VCS 和 VNC 验收。** 两份 VCS 日志从四个单条失败组恢复为两个各含两条的组。OpenTitan 仲裁器在 375 ns 的失败原先将 3,786 个源码位置全判为根目录外。修复后四个文件参与 RTL 比较，找到第 408 行的改动。VNC 使用带仿真工程支持的 VIDE，直接打开两个源码根目录别名对应的文件，并跳到第 408 行。种子 1、42 的共因汇总复验通过。
- [ ] **原生 DUTRCA 对照。** 按本机《Regression Debug Automation User Guide》的 DUTRCA 流程重跑同一 OpenTitan 失败。Verdi T-2022.06-SP2 在校验配置时未能签出 `VERDI-APEX-RT`。

证据位于 `/tmp/ww-regression-source-alias.sNpUk0`，见 `before.json`、`after.json`、`desktop/verified.json`、`desktop/diff.png` 和 `native-rda/oracle.log`。构建、类型检查和三项归组定向回归通过。含 OpenTitan 和 Nova 的集中回归 321 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 658

- [x] **迁移的源码归档参与失败归组和源码跳转。** 回归清单可把旧构建路径映射到本地归档路径。工具按目录边界选择最长匹配前缀，保留日志中的原路径与行号。VCS T-2022.06-SP2 新录制的两份日志在移走原源码后产生四个单条失败组。配置映射后恢复为两个各含两条的组。VNC 中打开 `[BUS] DUT timeout` 的候选失败，编辑器跳到迁移后的 `source_tb.sv` 第 6 行。
- [x] **双运行 RTL 归因支持基准和候选的独立映射。** OpenTitan 的 VCS 波形追踪把两侧证据对应到归档快照中的 `rv32a_atomic_adapter.sv` 第 408 行，证据仍保留原构建的文件 URI。重新发布的回归清单保留映射。VCS 原生源码停点使用编译路径。

证据位于 `/tmp/ww-regression-relocated.l0pGb3`，见 `before.jsonl`、`after.jsonl`、`desktop/verified.json` 和 `opentitan-report.jsonl`。构建、类型检查和四项归组定向回归通过。含 OpenTitan 和 Nova 的集中回归 322 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 659

- [x] **DVsim 导入保留 VCS 编译工作目录。** 按本机 RDA 手册第 16–19 页的分组和定位流程对照。导入读取同一可执行文件的编译命令，核对运行种子和记录时间，再用编译目录解析日志中的相对源码。证据保留原路径拼写。晚于运行日志的 VCS 编译记录或可执行文件不会自动用于该次运行。
- [x] **真实 VCS 和 VNC 验收。** 同一份源码分别通过绝对路径和相对路径编译。两份日志各含断言和 UVM 风格失败，导入后由四个单条失败组恢复为两个各含两条的组。两个组的代表重跑均复现失败。VNC 分别从导入清单和单次重跑清单打开失败，都跳到 `source_tb.sv` 第 6 行。真实 OpenTitan DVsim 仲裁器归档从已无原可执行文件的构建记录提取编译目录，重建 VCS 后收集到失败日志，发布的清单保留编译目录。

证据位于 `/tmp/ww-dvsim-source-directory.vyUqqT`，见 `before.json`、`after.json`、`desktop/verified.json` 和 `opentitan.json`。构建和类型检查通过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 660

- [x] **从带相对路径的 DVsim 编译列表重建。** 实际 VCS T-2022.06-SP2 重建原先因隔离目录无法打开 `../../rtl/source_tb.sv` 而失败。暂存时按原目录解析外部源文件、include 和库文件。嵌套 `-F` 以该列表所在目录为基准，嵌套 `-f` 继承当前基准。隔离目录继续使用暂存的 FuseSoC `src`。原始文件列表和原始日志可继续用于对照。
- [x] **源文件和失败身份验收。** 普通相对文件列表和含两层嵌套的 VCS 文件列表均重建成功，断言和 UVM 风格失败各自保留原有组键。RTL 文件列表解析也读到了相同的源码和 include。VNC 从原运行和重建后的清单均打开 `source_tb.sv` 第 7 行。真实 OpenTitan DVsim 仲裁器重建复现 `RoundRobinPointerWins_A` 的 129 条失败。
- [ ] **编译配方余项。** 本轮覆盖顶层 `-f` 和嵌套 `-f/-F` 的常用路径。顶层 `-F`、依赖动态变量的相对路径和特殊编译器参数仍待对照。外部源文件需要保留。

证据位于 `/tmp/ww-dvsim-rebuild-relative.QtBho8`，见 `before.json`、`after.json`、`nested-after.json`、`trace-filelist.json`、`desktop/verified.json` 和 `opentitan.json`。原生 VCS 库文件和库目录对照见 `library-check/stage/v.log` 和 `library-check/stage/y.log`。构建、类型检查、三项 DVsim 定向回归和十项文件列表回归通过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 661

- [x] **重建顶层 `-F` 并展开文件列表路径变量。** VCS T-2022.06-SP2 原生探针确认顶层 `-F` 从文件列表所在目录解析，`$VAR` 和 `${VAR}` 可指向相对源码、include 和嵌套列表。修复前，顶层 `-F` 无重建配方，含相对变量的顶层 `-f` 在重建时找不到嵌套列表。修复后两条配方均完成隔离重建和重跑，断言与 UVM 风格失败各自匹配原分组，暂存后的列表可用于 RTL 追踪。
- [x] **源码跳转与真实项目验收。** VNC 从原版和重跑清单均打开 `source_tb.sv` 第 7 行。Verilator 5.054 使用同一份暂存列表编译，在同一文件第 7 行输出 1 ns 的 `[BUS] DUT timeout`。真实 OpenTitan DVsim 仲裁器重建复现了 `RoundRobinPointerWins_A` 的 129 条失败。
- [ ] **保留的边界。** 当前从重建进程环境或配方显式环境读取变量。原生 VCS 探针在环境变量缺失、或使用 `$(VAR)` 时报告源文件无法打开。多个顶层文件列表及特殊编译器参数仍待核对。

证据位于 `/tmp/ww-dvsim-filelist-origin.v8BCWq`，见 `before-top-F.log`、`before-expand.json`、`after-top-F.json`、`after-expand.json`、`trace-top-F.json`、`trace-expand.json`、`desktop/verified.json`、`verilator-run.log`、`opentitan.json` 和 `probe/compile/`。构建、类型检查和三项 DVsim 定向回归通过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 662

- [x] **重建多个顶层 VCS 文件列表。** 原生 VCS T-2022.06-SP2 按 `-f`、`-F`、`-f` 的顺序编译相互依赖的包和测试平台。修复前导入无法生成该次运行的重建配方。现分别暂存每份列表，在原参数位置引用，按各自的目录基准解析。生成的 `sources.f` 按同样的列表顺序供 RTL 追踪使用，原单列表配方仍可重跑。
- [x] **实际重建、分组与源码跳转。** 隔离重跑的断言与日志失败各自匹配原分组。RTL 文件列表解析确认三份源文件顺序一致。VNC 从原清单和重跑清单均打开 `source_tb.sv` 第 7 行。Verilator 5.054 使用同一份 `sources.f`，在 1 ns 和第 7 行复现 `[BUS] DUT timeout`。真实 OpenTitan 仲裁器重建复现 129 条目标断言失败。
- [ ] **编译配方余项。** 独立命令行输入及特殊 VCS 参数的路径迁移和追踪覆盖仍待对照。

证据位于 `/tmp/ww-dvsim-top-lists.68iAIn`，见 `before.log`、`after.json`、`trace.json`、`desktop/verified.json`、`verilator-run.log` 和 `opentitan.json`。构建、类型检查和三项 DVsim 定向回归通过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 663

- [x] **重建直接写在 VCS 命令行上的 HDL 输入。** 原生 VCS T-2022.06-SP2 夹具将相互依赖的 package 和 testbench 直接传入编译命令，混合嵌套 `-F`、`+incdir+` 和 `-v`。修复前隔离构建找不到相对源码。现在按原编译目录解析命令行输入，保留它们和文件列表的相对顺序。仅用命令行源码的编译也能重建。生成的 `sources.f` 保留相同的源文件顺序、include、库和预处理设置。
- [x] **实际重建与源码定位。** VCS 混合配方和纯命令行配方均重新编译并复现原有两个失败组。VNC 从原清单和重跑清单均打开 `source_tb.sv` 第 8 行。Verilator 5.054 使用相同的源文件和库，转换 VCS 的顶层及时间单位选项后，在 1 ns 的同一源码行复现 `[BUS] DUT timeout`。真实 OpenTitan 仲裁器重建复现 129 条目标断言失败。
- [x] **用实际重录的 FSDB 追踪。** MCP 重跑发布了包含新 KDB 和暂存文件列表的波形工程。使用支持 `default_timescale` 的本地 Vide 后，能从 `source_tb.lib_value` 追到命令行 `-v` 指定的 `probe_lib.v`。默认拾取的较早 Vide 服务器会拒绝该配置字段。
- [ ] **编译配方余项。** VPI、覆盖率配置等其他工具专用参数的路径迁移仍待覆盖。

证据位于 `/tmp/ww-dvsim-command-inputs.z5yB41`，见 `before.json`、`after.json`、`source-only.json`、`trace.json`、`desktop/verified.json`、`verilator-run.log`、`opentitan.json`、`wave-verified.json` 和 `wave-trace-verified.json`。构建和类型检查通过，定向回归 28 项通过、0 项失败、1 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `final-node.log`。

### 长期对齐批次 664

- [x] **重建带 VPI 和覆盖率路径的 VCS 配方。** 本机 VCS T-2022.06-SP2 夹具原先在隔离构建中找不到相对路径的共享库。现解析 `-load`、链接输入和覆盖率配置路径，保留 VPI 注册符号及原参数的位置。命令行与嵌套文件列表中的 `-cm_hier` 分别以各自的编译基准解析。重建和重跑中的显式 `-cm_dir` 指向同一个隔离数据库。
- [x] **原生回调、覆盖率和失败分组验收。** 命令行 `-load` 原始运行及隔离重跑均执行了 VPI 回调，两种配方都复现两个原失败组。重跑归档的 line 和 toggle 覆盖率数据及编译模型位于同一 `simv.vdb`。原归档数据库的文件大小和修改时间一致。原生 URG 从隔离库读到一条测试，报告 100% 行覆盖和 25% 翻转覆盖。真实 OpenTitan 仲裁器重建复现 129 条目标断言失败。
- [ ] **原生边界。** 本机 VCS 在夹具的 `-f` 文件内读取 `-load` 时，原始运行和隔离重跑均未执行该 VPI 回调。仅复用旧可执行文件时的覆盖率隔离，以及其他工具专用编译参数仍待核对。

VNC 从原清单和重建清单均打开 `source_tb.sv` 第 8 行。证据位于 `/tmp/ww-dvsim-vpi-coverage.nWryyg`，见 `before.json`、`after.json`、`list-after.json`、`coverage-verified.json`、`urg-report/dashboard.txt`、`desktop/verified.json` 和 `opentitan.json`。构建、类型检查通过，定向回归 28 项通过、0 项失败、1 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 323 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 665

- [x] **复用 VCS 可执行文件时隔离覆盖率。** 在复制的原归档上复现旧流程改写历史 `siminfo.xml`。现在在重跑目录复制可用的编译模型，排除历史 `testdata`，将运行时的 `-cm_dir` 指向独立库。定向回归覆盖带模型路径的新清单，以及显式指定绝对覆盖率库的旧清单。
- [x] **原生 VCS 和 URG 验收。** 真实 VCS T-2022.06-SP2 使用归档的显式库和编译默认库各重跑一次，两份新库均由原生 URG 读出一条测试。显式库的原归档在修复后的重跑前后哈希一致。默认库用例保留原运行的 `-cm line+tgl` 并补充 `-cm_dir`。同一编译在运行时缺少 `-cm` 时，VCS 载入模型但报告没有监控代码覆盖率。
- [x] **归档模型缺失的诊断。** 真实 VCS 重跑在缺少可复制模型时继续收集日志，报告 `model: unavailable`。需要可独立分析的覆盖率时，仍依赖对应编译的模型。

证据位于 `/tmp/ww-dvsim-prebuilt-coverage.RPvQ1F`，见 `original-baseline.diff`、`fixed-before.sha`、`fixed-after.sha`、`after.json`、`implicit.json`、`urg-report/dashboard.txt`、`implicit-urg/dashboard.txt`、`implicit-no-runtime-metrics.log` 和 `unavailable.json`。构建、类型检查和 29 项定向回归通过，1 项按夹具配置跳过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 666

- [x] **核对一笔基准和两笔独立候选。** 本机 `Verdi Transaction and Protocol Debug User Guide` 第 139 页定义起止容差。用 VCS T-2022.06-SP2 的原生 FSDB 在 tTableView 中实测。两个同字段值的候选分别位于基准之前、之后或两侧时，原生选择较晚的起点。若一笔和基准同起点，则优先该笔，包括其终点和基准不同时的用例。
- [x] **验收可独立选择的候选。** 两侧容差均启用且为正值时，Workbench 对一笔基准的两个相邻候选应用该选择，要求两个候选都满足起止容差且无其他基准可与它们配对。68 个录制样本中有 67 个起点可区分的配对与 Verdi 一致。VNC 中的 10 组样本只显示各组未配对的候选。
- [ ] **其他候选排列。** 仍待核对三个或更多候选、两个候选起点相同，以及多个基准竞争候选时的完整选择顺序。本轮两候选同起点的样本在 Workbench 继续显示为歧义。

证据位于 `/tmp/ww-fsdb-transaction-native-ranking.bpFZeD`，原生截图见各样本的 `native/tolerance-wide.png`，实录复验见 `verified-pairs.json`，桌面证据见 `desktop/verified.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 667

- [x] **同起点双候选与三笔独立候选。** 使用 VCS T-2022.06-SP2 录波，在原生 tTableView 中将起止容差都设为 10 ns。两笔同起点时选择录制顺序中的第二笔，交换结束时刻后仍按录制顺序选择。一笔基准有三笔起点各异的独立候选时，优先唯一同起点项，否则选中间项。Workbench 保留原始 FSDB 记录顺序，并在候选相邻且无其他基准争用时应用选择。
- [x] **实录和 VNC 验收。** 同起点矩阵从 1/12 匹配提高到 12/12，三候选矩阵从 3/10 提高到 10/10，另 8 组同终点用例保持匹配。上一批的 68 组录制样本复验全部匹配。VNC 中同起点矩阵显示 12 个未配对候选，均为各组第一笔的 FSDB ID。
- [ ] **争用及更多候选。** 两笔基准竞争一笔候选的 10 组原生对照中，8 组仍有差异。基准为 490、508 ns、候选为 500 ns 时，Verdi 选择了 490 ns。四笔以上候选和混合同起点的三候选还需进一步对照。

证据位于 `/tmp/ww-fsdb-transaction-tie-ranking.iMp3uH`，见各矩阵的 `native/tolerance-wide.png`、`before-summary.json`、`after-summary.json`、`repeat/verified-pairs.json` 和 `desktop/verified.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 668

- [x] **两笔独立基准争用一笔候选。** VCS T-2022.06-SP2 实录和 Verdi tTableView 对照显示，同起点的基准优先。其余情况以两笔基准的起点间距为准。超过起点容差时选择较早的一笔，等于或小于容差时选择较晚的一笔。过往的 490 ns 与 508 ns 用例在 10 ns 容差下因此选中 490 ns。终点容差继续约束候选资格。
- [x] **原生矩阵与桌面验收。** 69 组新增样本覆盖容差边界、起止容差不同和事务长度不同，结合上一批 10 组反向样本，79 组的配对和未配对记录全部一致。VNC 比较面板显示的 10 个未配对基准均与原生结果一致。
- [ ] **复杂争用。** 仍待核对多个候选同时参与或基准同起点的情况。当前规则适用于两笔相邻基准都只与同一笔候选相连且起止容差均启用的情况。

证据位于 `/tmp/ww-fsdb-reference-competition.KnHj1e`，见各矩阵的 `native/tolerance-wide.png`，其中 `upper` 和 `inner` 使用 `native-retry/tolerance-wide.png`。实录对照见 `verified.json`，桌面见 `desktop/verified.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 669

- [x] **同起点的两笔基准争用一笔候选。** 使用 VCS T-2022.06-SP2 录制真实 FSDB，在 Verdi tTableView 将起止容差均设为 10 ns。30 组用例覆盖候选早到、同起点和晚到，以及两笔基准的长度互换。终点可区分的 27 组均配对第二笔基准，另外三组确认了一笔配对、一笔未配对。用仅用于显示的 `d_data` 标记重录 10 组，原生结果仍配对第二笔，包括两笔基准起止时间完全相同的情形。
- [x] **Workbench 验收。** 两笔相邻基准均仅与同一候选相连，且起止容差均启用时，起点相同则按 FSDB 录制顺序选择第二笔。通过实际 FSDB 接口验证 30 组时间矩阵和 10 组标记矩阵。上一批 79 组复验通过。VNC 比较面板确认 10 组未配对基准的 FSDB ID 均对应第一笔。
- [ ] **更多基准或候选。** 三笔及以上基准争用同一候选、多个候选参与争用，以及四笔以上候选或含同起点的三候选组合仍需原生对照。

证据位于 `/tmp/ww-fsdb-reference-same-start.vY336B`。见 `same/retry/tolerance-wide.png`、`early/native-final/tolerance-wide.png`、`late/native-final/tolerance-wide.png`、`marker/native/tolerance-wide.png`、`verified.json`、`marker/check/verified.json`、`recheck/verified.json` 和 `desktop/verified.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 670

- [x] **单侧多笔事务参与配对。** 本机 `Verdi Transaction and Protocol Debug User Guide` 第 139 页定义起止容差。用 VCS T-2022.06-SP2 录制真实 FSDB，并在 tTableView 将两项容差均设为 10 ns。相邻记录全部符合容差且只与同一笔对侧事务配对时，原生优先同起点的最后一笔。同起点不存在时，测试中有 2–4 笔候选选第二笔，5–8 笔选最后一笔，9–16 笔选第八笔，17–21 笔选最后一笔。多笔基准争用单候选时，同起点同样优先。其余测试以最早基准起点加起点容差界定参与选择的基准，实测到六笔。
- [x] **Workbench 和 VNC 验收。** 真实 FSDB 对照中，111 组单侧争用的配对及未配对记录全部一致，其中基准侧 51 组、候选侧 60 组。此前两批的 109 组重新通过。实际 VS Code 比较面板核实四候选矩阵留下的 27 笔候选均与 Verdi 一致。
- [ ] **终点容差淘汰记录和双侧争用。** 终点不满足容差且夹在其他条目中的矩阵还有 4/7 组差异，两侧均有多笔事务时还有 3/9 组差异。例如基准起点相对为 −2、+9 ns，候选为 −9、+2 ns，Verdi 配对 −2 与 +2，只得到一对。Workbench 配对 −2 与 −9、+9 与 +2，得到两对。更大的单侧组还需扩充原生样本。

证据位于 `/tmp/ww-fsdb-multi-competition.pZjctd`，各矩阵的 `native/tolerance-wide.png` 保存原生结果，`native-pairs.json` 记录人工转录的原生配对，`current/comparison.json` 记录实际 FSDB 接口结果，`desktop/verified.json` 记录 VNC 结果。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 671

- [x] **终点容差淘汰记录后的单侧配对。** 使用 VCS T-2022.06-SP2 录制真实 FSDB，在原生 tTableView 将起止容差均设为 10 ns。Verdi 按起点窗口中的录制位置选配对。终点超差的记录占据原有位置，但合格配对的搜索会跳过它。Workbench 保留这些位置，并对起点相同的合格记录优先选择其中最后一笔。
- [x] **实录与 VNC 验收。** 上批终点容差矩阵从 3/7 提升到 7/7，111 组单侧争用重新通过。新增矩阵中，原生选中符合起止容差的记录时，89 组单基准和 24 组单候选的配对与未配对结果全部一致。VNC 核实四候选矩阵的 27 笔未配对记录。
- [ ] **超差配对与双侧争用。** 新矩阵有 18 组原生选中超差记录，其中 16 组仍与 Workbench 不同。单候选场景中，最早基准所在起点窗口的结束时刻全部超差时，Verdi 能选中该窗口内的超差基准，即使更晚的基准满足两项容差。双侧争用仍有 3/9 组不同。追加的 60 组原生超差配对记录了不同组大小和同起点重复的实际选择，见 `fallback-observations.json`。出现同起点时，原生仍优先该起点录制顺序中的最后一笔，并在表中显示结束时间差。

证据位于 `/tmp/ww-fsdb-end-tolerance.uAvnsn`，见各矩阵的 `native/tolerance-wide.png`、`native-details.json`、`current/comparison.json`、`replay670/comparison.json` 和 `desktop/verified.json`。构建、类型检查和两项定向回归通过。最终版本的集中回归包含 OpenTitan 和 Nova，324 项通过、0 项失败、408 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 672

- [x] **无合格终点时保留配对。** Verdi T-2022.06-SP2 的 tTableView 起止容差均为 10 ns。对起点窗口内只有单侧出现多笔的同身份、同属性事务，即使没有合格终点，原生仍保留所选配对并显示结束时间差。Workbench 现按实测顺序选择，优先录制顺序中最后一笔同起点事务。多笔基准争用一笔候选时，以最早基准起点加容差界定优先考虑的基准。早侧窗口均超差时，实测仍能选择该窗口内记录。
- [x] **实录与桌面验收。** 191 组真实 VCS FSDB 的配对、剩余记录以及差异字段全部一致。78 组包含超差配对的用例从 11/78 提升到 78/78，113 组合格配对重新通过。VNC 对应矩阵显示 5 笔配对的 `end` 差异和 19 笔未配对候选。
- [ ] **双侧争用。** 追加 36 组原生双侧录波，当前 12 组一致。两笔基准的起点间距超过起点容差时，原生可先为第一笔选择第二个候选，再留下第二笔基准。两侧各有多笔且候选终点超差时，原生也会配对并标注超差。原生数据及未对齐的具体身份已记录。

证据位于 `/tmp/ww-fsdb-end-fallback.YGaqrr`，见 `before/comparison.json`、`after/comparison.json`、`desktop/verified.json`、`multi/results/comparison.json` 以及各新增矩阵的 `native/tolerance-wide.png`。原生超差录波文件和截图沿用 `/tmp/ww-fsdb-end-tolerance.uAvnsn`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 673

- [x] **双侧争用的起点窗口。** 用 VCS T-2022.06-SP2 实录并在 Verdi tTableView 将起止容差设为 10 ns。两笔基准的起点间距超过起点容差时，原生先处理第一笔的候选窗口，窗口中剩余的候选可以被留为未配对。两侧同样多且每笔都落入对侧起点窗口时，按录制顺序配对，超差的终点仍在同一行标出。Workbench 实施这些规则，并支持两侧记录数相差一笔且起止窗口完全重叠的小组，优先保留同起点对应关系。
- [x] **FSDB 与 VNC 验收。** 上批 36 组双侧争用从 12 组一致提升至 34 组一致。新增 40 组实录有 33 组一致。上批另有 191 组单侧配对、未配对记录和差异字段复验通过。VNC 核对 8 组分开的基准窗口中留下的 12 笔未配对记录。另 6 组双侧等长的超差用例各标出一笔 `end` 差异。
- [ ] **其余窗口排列。** 两批共 76 组双侧实录仍有 9 组不同，涉及起点窗口部分重叠、数量相差两笔的 2 对 4 窗口，以及不等长窗口含终点超差记录。原生截图和具体配对已记录。

证据位于 `/tmp/ww-fsdb-both-competition.i1cbGx`，见 `after/comparison.json`、`after/verified.json`、`replay672/comparison.json`、`desktop/verified.json` 和 `cases-native.png`。批次 670 的 127 组补充复验全部通过，包括先前记录的 9 组双侧争用，见 `replay670/comparison.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 674

- [x] **部分重叠与 2 对 4 的起点窗口。** 使用 VCS T-2022.06-SP2 录制 FSDB，Verdi tTableView 的起止容差均设为 10 ns。Workbench 现处理两笔事务分别对应三笔或四笔的有序配对，优先保留同起点对应关系。四笔侧出现相同起点时，实测会选用录制顺序中较晚且仍能维持两笔配对的记录。基准或候选的较早子窗口在容差条件满足时可以优先消耗。
- [x] **原生和桌面验收。** 上批 76 组双侧争用从 67 组一致提升至 75 组。新增 36 组起点窗口实录全部一致。较早的 191 组及 127 组实录复验通过。VNC 核实 8 组 2 对 4 窗口留下的 16 笔未配对候选。
- [ ] **不等长窗口中的终点超差。** 原有矩阵剩 1 处差异。新增 24 组头部、中部和尾部超差录波，17 组一致。两笔基准对应三笔候选时，原生可保留第三笔候选的同起点超差配对，也可在第一笔基准有同起点对应关系时跳过该候选。保留了原生截图和具体配对，供进一步核对。

证据位于 `/tmp/ww-fsdb-partial-window.RCUufe`，见 `after/comparison.json`、`end-probes/comparison.json`、`windows.png`、`end-positions.png`、`desktop/verified.json`、`replay672/comparison.json` 和 `replay670/comparison.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 675

- [x] **2 对 3 窗口的起止容差配对。** 使用 VCS T-2022.06-SP2 实录并在 Verdi tTableView 将起止容差均设为 10 ns。两侧起点窗口完全重叠时，原生可保留包含同起点对应关系的相邻记录，并在配对行标出结束时刻超差。交换基准和候选后，较早的基准窗口也可优先配对。Workbench 实现了这些选择。
- [x] **原生对照与桌面验收。** 上一批复现的 8 组差异全部对齐。新增 80 组实录覆盖早终点、晚终点、交换基准和候选、重复起点和多笔超差。两批合计 216 组的配对、未配对记录均一致，逐条核实了 49 笔 `end` 差异。VNC 核实 3 笔同起点的 `end` 差异及 8 笔未配对候选。此前的 191 组和 127 组实录复验通过。
- [ ] **3 对 4 超差窗口。** 新录 24 组涉及候选首笔、中间和末笔的终点超差。原生和 Workbench 有 14 组一致，另 10 组仍有配对差异。

证据位于 `/tmp/ww-fsdb-unequal-end.iaczUi`。配对和未配对记录见 `after/comparison.json`，起止差异核对见 `difference-check.json`，VNC 见 `desktop/verified.json`。3 对 4 的原生截图和具体差异见 `three-by-four.png` 与 `larger/comparison.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 676

- [x] **3 对 4 的终点超差配对。** 在本机 Verdi T-2022.06-SP2 tTableView 中，以 10 ns 起止容差比较 VCS 录制的 FSDB。同起点记录形成连续配对时，原生可以保留一笔超差的终点。如果前三笔起点均精确对应，而第三笔终点超差且后续仍有合格记录，原生在实测样本中用后续记录替换该笔。Workbench 补齐了这些选择。
- [x] **实录与桌面验收。** 上批 24 组从 14 组一致提升至 24 组一致。交换基准和候选及改为早终点超差的新增 48 组全部一致。逐条核实了 30 笔 `end` 差异，VNC 核实其中 3 笔及 6 笔未配对候选。前批 216 组实录复验通过。
- [ ] **跨位同起点和重复起点。** 追加的 24 组扩展样本覆盖首尾精确对应但中间没有精确起点，以及四笔侧重复起点，当前有 14 组一致。保留原生结果及未对齐的具体身份。

证据位于 `/tmp/ww-fsdb-3x4-end.FURXLU`。见 `after/comparison.json`、`difference-check.json`、`replay675/comparison.json`、`desktop/verified.json`、`further.png` 和 `further/comparison.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 677

- [x] **3 对 4 窗口的首尾同起点与中间重复记录。** 使用 VCS T-2022.06-SP2 录制 FSDB，并在 Verdi tTableView 中将起止容差都设为 10 ns。实测原生可保留在同一窗口中跨位对应的起点。中间起点重复时，结束时间都合格的重复记录按较晚的录制顺序配对。遇到较早配对超差时，原生也能跳过该配对，保留后两笔同起点记录。
- [x] **实录和桌面验收。** 上批扩展矩阵从 14/24 提升到 24/24。交换基准和候选及提前结束的新增 48 组全部一致。逐条核实这 72 组中的 30 笔 `end` 差异。VNC 核实其中 5 笔及 6 笔未配对候选。此前 72 组和 216 组实录复验通过。
- [ ] **2 对 4 的终点超差。** 新录 24 组涉及不同位置的结束时间越界，当前 11 组与 Verdi 一致，另 13 组的差异已记录。

证据位于 `/tmp/ww-fsdb-3x4-repeat.YoKHVC`。配对、未配对记录和差异字段见 `after/comparison.json` 和 `difference-check.json`，原生截图见 `early.png` 和 `reverse.png`，桌面见 `desktop/verified.json`。2 对 4 的原生截图和对照见 `two-by-four.png` 和 `two-by-four/comparison.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 678

- [x] **2 对 4 的终点超差。** 在 Verdi T-2022.06-SP2 tTableView 中，以 10 ns 起止容差比较真实 VCS FSDB。原生会用仍满足终点容差的记录替换缺少合格终点的候选，也可将某些同起点超差事务保留在配对行。交换基准和候选后，如果第四笔基准超出首个基准起点窗口，原生可以先处理前三笔。Workbench 的 FSDB 比较入口现覆盖这些情况。
- [x] **原生、实录和桌面复验。** 上批 24 组从 11 组一致提升到全部一致。新增 48 组覆盖提前结束及交换基准和候选，另新增 36 组覆盖四笔中任意两笔的终点同时超差，均与原生配对一致。逐条核实了 31 笔结束时间差。VNC 核实 4 笔 `end` 差异及 12 笔未配对候选。此前的 72 组 3 对 4 实录复验通过。
- [ ] **后续覆盖。** 另录 24 组起点窗口部分重叠且有终点超差的用例，当前 8 组一致，16 组的配对差异已记录。更大窗口同时有多笔终点超差时仍需原生对照。

证据位于 `/tmp/ww-fsdb-2x4-end.4YECqn`，见 `after/comparison.json`、`multiple/comparison.json`、`difference-check.json`、`multiple/difference-check.json`、`desktop-final/verified.json` 及 `multiple.png`。部分重叠用例见 `partial.png` 和 `partial/comparison.json`。构建、类型检查和两项定向回归通过。最终版本的集中回归覆盖 OpenTitan 和 Nova，324 项通过、0 项失败、408 项按夹具配置跳过，见 `node-final.log`。

### 长期对齐批次 679

- [x] **部分重叠的两笔对四笔超差配对。** 本机 Verdi T-2022.06-SP2 实测表明，当两笔基准位于同一起点窗口，超出第一笔基准起点容差的末笔候选会留在配对之外。交换方向后，当前三个基准均能覆盖两笔候选且末笔基准超出首个窗口时，先用前三笔比较。当第二笔候选跨出第一笔基准的起点容差时，实测也能保留较晚的基准并显示终点超差。Workbench 覆盖了这些选择。
- [x] **实录和桌面复验。** 部分重叠矩阵从 8/24 提升到 24/24。上一批 108 组两笔对四笔及此前 72 组三笔对四笔实录复验通过。新增配对中有一笔终点超差，VNC 核实了它和同一矩阵的 12 笔未配对基准。
- [ ] **余项。** 更长或多段相交的起点窗口仍需原生覆盖，尤其是两侧事务数量增大且多个终点同时超差的情况。

证据位于 `/tmp/ww-fsdb-2x4-partial.UWsh3G`，见 `after/comparison.json`、`difference-check.json`、`replay678/comparison.json`、`replay-multiple/comparison.json`、`replay677/comparison.json` 和 `desktop/verified.json`。构建、类型检查和两项定向回归通过。含 OpenTitan 和 Nova 的集中回归 324 项通过、0 项失败、408 项按夹具配置跳过，见 `node.log`。

### 长期对齐批次 680

- [x] **UVM 在线 phase 和嵌套调度入口。** 对照本机《Verdi UVM Debug User Guide》第 60–65 页的 Phase View。Workbench 增加了活动 phase 筛选、在线实例级一次性断点以及自定义 phase 的调度入口断点。入口暂停可读取 VCS 上下文中的 `this`，回调暂停可读取 `phase`。两者都保留域、完整调度路径、实例状态和可用的 objection ID。
- [x] **UVM 1.2 全域枚举。** 编译并安装 `examples/wave_workbench_uvm_phases.sv` 后，通过标准 phase 回调索引实际节点。真实 VCS T-2022.06-SP2 在 `common`、`uvm`、`alpha` 和 `beta` 域中读取 47 个节点，包括 `common.final`。VNC 通过标准 `launch.json` 筛选活动实例并选中 `alpha.outer.inner.capture`。断点命中该实例并返回 objection ID。枚举上限为 1024 个节点，超出时界面标注为部分目录。
- [x] **录波到新运行。** 真实 Verdi-aware FSDB 将嵌套 phase 录为 `schedule=outer` 和 `phase=inner.capture`。Workbench 通过 MCP 读取后按完整路径匹配新运行。旧录波的实例 ID 为 613，新运行命中 alpha 的实例 577。
- [ ] **剩余核查。** 无辅助包的构建继续从 common phase 句柄和当前上下文获取信息。自定义域在这种构建里的完整枚举、运行中动态修改图以后尚未触发回调的快照，以及其他 UVM 版本仍需实测。

证据位于 `/tmp/ww-uvm-phase-alignment.Lqeolu`，包括 `explore.log`、`desktop/verified.json`、`recorded/verified.json` 和 `node.log`。本批完成在线功能后集中回归一次，含 OpenTitan、Nova 及三项 VCS UVM DAP 验收，327 项通过、0 项失败、406 项按夹具配置跳过。发现 FSDB 嵌套名称格式后调整历史入口，用真实录波到新运行及定向回归复验。

### 长期对齐批次 681

- [x] **按 phase 实例记录 objection。** 对照《Verdi UVM Debug User Guide》第 61–65 页的 Phase History 和 Objection History，通过 UVM 1.2 回调记录 raise、drop、all_dropped 及 phase 实例、源对象和目标对象。真实 VCS FSDB 中，`alpha.outer.inner.capture` 与 `beta.outer.inner.capture` 各有 9 条记录。两边均在 0 ns raise、1 ns drop，按录制的 phase ID 614 和 628 正确归属。历史菜单提供双向跳转。
- [x] **暂停时观察 objection 总数。** VCS T-2022.06-SP2 在 2 ns 报告 alpha 和 beta 的 `main` 总数均为 1。到 5 ns，alpha 为 Done、总数 0，beta 仍为 Executing、总数 1。
- [ ] **录波边界。** 老版本 Verdi-aware FSDB 可把两个域的同名 objection 写入同一流，记录缺少 owner ID。Workbench 将该流标为共享。UVM 中多个 phase 共享同一个 objection 对象时，辅助包也保留未知归属。VNC 历史跳转验收见批次 682。

证据位于 `/tmp/ww-uvm-objection-attribution.liRZlD`，见 `recorded-verified.json`、`live-verified.json` 和 `node.log`。构建、类型检查通过。集中回归覆盖 OpenTitan、Nova 及真实 VCS UVM 录波和 DAP，328 项通过、0 项失败、406 项按夹具配置跳过。

### 长期对齐批次 682

- [x] **历史属性筛选。** 对照《Verdi UVM Debug User Guide》第 63–66 页及本机 Verdi T-2022.06-SP2 的 Phase View。在同一 VCS 测试台原生启用 `State=DONE`，Phase History 仅显示 DONE。Workbench 的 phase 和 objection 历史均支持按录制字段取值筛选，多个条件同时生效。VNC 分别在 alpha 和 beta 核实了 `State=DONE`、清除筛选，以及用 `action=raised` 和本域的 `target` 缩小到唯一记录。
- [x] **实例往返和源码。** 真实 VCS COMPWAVE 录波中，`alpha.outer.inner.capture` 和 `beta.outer.inner.capture` 的 phase ID 为 620 和 634。VNC 中两个域均可从 phase 跳到各自的 9 条 objection 记录并返回所属 phase。共享流中的 8 条记录混有两个域，菜单只在包含 owner 的录波记录上提供返回所属 phase。VNC 从 alpha 的 raise 打开测试台第 26 行。
- [x] **录制的源组件和对象。** VNC 从 objection 分别打开 `domains_tb.worker@1` 和 `domains_tb.worker@2` 的类和对象 ID 确认身份，并从 beta 打开 `uvm_test_top.beta_worker` 的创建记录。关联依据同一 FSDB 中的源组件全名。
- [ ] **余项。** 通用在线对象成员及类声明导航、跨录波属性筛选仍待核查。对象 ID 和组件创建入口取决于 COMPWAVE 录制覆盖。活动 objection 和录制时间筛选见批次 683。

证据位于 `/tmp/ww-uvm-objection-attribution.liRZlD`，见 `desktop/filter-verified.json`、`desktop/objection-call-site.png`、`desktop/recorded-component-beta.png` 和 `verdi-final/native-state-done.png`。构建和类型检查通过。集中回归中 327 项通过、406 项跳过。唯一未启动的 common phase DAP 用例配置了错误的夹具目录，改用本批带反向调试的 VCS 夹具后定向通过。见 `node-682.log` 和 `node-682-common-final.log`。

### 长期对齐批次 683

- [x] **按光标回放活动 objection。** 使用 VCS UVM 1.2 录制源对象和传播目标的实例 ID。Workbench 在读取完整的实例流时，依序回放光标前的直接 raise 和 drop。对同一源对象，部分 drop 先扣除最近的 raise。同步传播和 drain 完成事件仍可在完整历史中打开。VNC 从 `common.run` 实测 6 ns 有两条 raise，剩余次数分别为 1 和 2。到 8 ns 只剩最早一条，剩余次数为 1。到 10 ns 源对象计数归零。
- [x] **录制时间筛选。** Phase 历史增加 `Time`，objection 历史增加 `Begin Time` 和 `End Time`。按原始 FSDB 的时间换算为整数飞秒。VNC 以 `Begin Time=3000000 fs` 找到 3 ns 的直接 raise 和传播记录。在 10 ns 的粗粒度显示时基下，定向回归仍保留原始 FSDB 的 7 ns 和 9 ns 边界。
- [ ] **原生活动列表的边界。** 本机 Verdi T-2022.06-SP2 的 `Active Objection Only` 在 6 ns 和 8 ns 与 Workbench 一致。单次 raise 在 7 ns drop 后，原生 8 ns 列表为空。在双 raise 样本中，原生于 10 和 12 ns 仍保留最早一条，直到 13 ns phase 结束。Workbench 显示原始 FSDB 记录的源对象计数，双 raise 样本在 9 ns 最终 drop 已归零。无实例归属的共享流保留完整历史。需要进一步核对原生配对、提前结束和跨 run 过滤。

原生和 VNC 证据见 `/tmp/ww-uvm-active-2tEVxM` 的 `native-gui/at8-active.png`、`multi/native-gui/at6.png`、`multi/native-gui/at8.png`、`multi/native-gui/at10-refresh.png`、`desktop/verified.json` 和 `desktop/time-filter.png`。VCS 实录见 `final/record/novas.fsdb`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 329 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 684

- [x] **跳转与显式清零。** VCS UVM 1.2 在 phase 清理时可清空 objection 而没有普通 drop 回调。辅助包通过 phase 状态回调记录清理，并从 `OBJTN_CLEAR` 报告的实际 objection 对象识别显式 clear。实录中 `alpha.main` 跳到 shutdown，`beta.main` 显式 clear。两者都在 2 ns 各生成一条携带不同原因的 `cleared` 记录。回放按 phase 实例清零。
- [x] **在线、桌面和原生复核。** VCS DAP 在 2 ns 的时槽前沿读取两个实例总数均为 1，处理完该槽后在 3 ns 均为 Done、总数 0。VNC 在波形光标 1 ns 分别读到两边各一条活动 raise，在 2 ns 的槽末两边均归零，可打开各自的清零原因。Verdi-aware 原生 FSDB 在共享 `main_objection` 流中确实写了两条 2 ns 的 CLR，字段仅有报告来源、计数和动作。Workbench 辅助记录携带各自的 phase 实例 ID。
- [ ] **覆盖边界。** 独立显式 clear 的识别依赖仿真器发出并路由 `OBJTN_CLEAR`。旧 FSDB 的共享 CLR 缺少 phase 实例归属。Verdi 原生 Phase View 在本次多域样本为 alpha 显示空的活动列表，即便停在 2 ns 槽前，两条 raise 和后续 CLR 均可从原生 FSDB 读出。批次 683 的双 raise drain 界面差异仍需进一步对照。

证据位于 `/tmp/ww-uvm-clear.uSB91p`，包括 `jump/verified.json`、`jump/novas.fsdb`、`desktop/verified.json`、`desktop/clear-alpha.png`、`desktop/clear-beta.png`、`live/live-verified.json` 及 `native-gui/alpha-before-clear.png`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 330 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 685

- [x] **对照重复 raise 的活动行。** 同一个 VCS 测试台对照了 drain 为零、不同 drop 数量、描述匹配和额外对象保持 phase 活动等用例。在 Verdi T-2022.06-SP2，后续 drop 仍隐藏该源对象最近一次 raise，即使那一行此前已经隐藏。三次 raise 用例在 8、10 和 14 ns 继续保留测试顶层在 0 和 3 ns 的两条较早记录，另外显示一个仍有 objection 的子组件。零 drain 样本也重现该行为。
- [x] **按光标显示 Verdi 行。** Workbench 从已归属的 objection 历史重放该选择，可在同一光标位置切换到按实际剩余次数的视图。VNC 在 14 ns 的 Verdi 视图保留三行，计数视图只保留子组件的一行。在录波记录的 20 ns phase 完成处，两边均清空。两种视图同时保留行的时间和源码导航。
- [ ] **边界。** Verdi 行视图依赖可读取的实例 objection 流及所属 phase 的历史。同 tick 内 phase 完成并重新进入同一实例的边界顺序仍待原生对照。没有实例归属的原生共享流继续提供历史和属性筛选。

原生和 VNC 证据位于 `/tmp/ww-uvm-verdi-active.gmXoU7`，见 `steady-zero/at14-refreshed.png`、`steady-partial/at8.png`、`third/final/at10.png`、`third/final/at14-refreshed.png`、`desktop/verified.json` 和 `final/record/novas.fsdb`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 331 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 686

- [x] **同 tick 结束并重新进入。** VCS UVM 1.2 的 `alpha.post_main` 在 4 ns 跳回 `alpha.main`。原生 FSDB 在该 tick 用同一个 phase 实例 ID 记录了 DONE 和 STRT。复现确认旧回放把独立 phase 流的 DONE 放在 4 ns 的所有 objection 后处理，导致新一轮 raise 在 4 和 5 ns 都消失。
- [x] **同流记录结束边界。** 辅助包对已录制 objection 的 phase 在清理时写入 `phase_ended` 或 `cleared`，让回放按同一流的原始顺序处理边界。VNC 验证 3 ns 显示第一轮的 raise，4 和 5 ns 显示第二轮的 raise，7 ns 清空。两种活动视图均通过。缺少同流生命周期的旧录波继续读取独立的 phase 流。
- [ ] **原生多域活动表。** Verdi T-2022.06-SP2 在 5 ns 能显示 `alpha.main` 的两轮状态及同 tick 的回跳，原生活动 objection 表仍为空。该样本的 VCS objection 实录可区分两轮，FINISH 前的原生列表归属仍需核查。

证据位于 `/tmp/ww-uvm-phase-repeat.bs8jF4`，见 `baseline/record/verified.json`、`final/record/verified.json`、`desktop/verified.json`、`desktop/verdi-4.png` 和 `native/alpha-active.png`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归复跑 332 项通过、0 项失败、406 项跳过，见 `node.log`。首次运行被信号终止，保留 `node-interrupted.log`。

### 长期对齐批次 687

- [x] **旧 VCS FSDB 的同 tick 回跳。** 在批次 686 的旧录波中，4 ns 的 objection drop、phase DONE、phase STRT 和新 raise 的事务 ID 分别是 245、258、262 和 264。所有对应的 `#_begin_step_count` 均为 0。Workbench 仅在同一 phase 实例有明确的 DONE 后重启、两条流在该 tick 的 ID 各自递增且全局互异时，以 ID 推断结束相对于 objection 的顺序。
- [x] **兼容性验收。** 读取原有 FSDB 即可修复，不需要重录。VNC 在旧录波的 4 和 5 ns 显示第二轮 raise，7 ns 清空。新录波继续按同流生命周期记录回放。定向测试覆盖两种录波，以及事务 ID 不可用时的旧槽末处理。
- [ ] **证据边界。** 已验证 VCS T-2022.06-SP2 这一录制组合的事务 ID 顺序。Verdi SDK 接口提供 ID，通用跨流顺序仍未确认。无法验证 ID 顺序的旧录波使用 phase 的槽末结束边界。

证据见 `/tmp/ww-uvm-legacy-order.UR0cdw` 的 `desktop/verified.json` 和 `focused.log`，以及原录波 `/tmp/ww-uvm-phase-repeat.bs8jF4/baseline/record/novas.fsdb`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 333 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 688

- [x] **从 objection 打开在线组件和动态类。** 对照本机《Verdi UVM Debug User Guide》第 63 页的对象与类浏览入口。Workbench 在暂停的 VCS 会话中按录制的组件全名逐级查询 UVM 层级。使用 VCS 报告的动态类打开声明，即使存储句柄的声明类型是 `uvm_component`。
- [x] **在线值与 VNC 验收。** 在 2 ns 的 VCS 停点，`alpha_worker` 和 `beta_worker` 是两个独立对象，派生成员 `hold` 分别为 3 和 5。VNC 从 FSDB 记录打开 alpha 的成员和值并跳到第 7 行，从 beta 跳到第 6 行的 `worker` 声明。启动使用标准 `launch.json`。
- [ ] **余项。** 当前关联覆盖 VCS UVM 1.2 可解析的组件全名。非组件 objection 来源、跨两次运行发生的组件重命名仍待核查。离线类声明见批次 689。

证据位于 `/tmp/ww-uvm-object-source.la9v60`，见 `dap-verified.json`、`desktop/verified.json` 和 `desktop/alpha-members.png`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 333 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 689

- [x] **离线定位已录制的动态类。** 对照本机《Verdi UVM Debug User Guide》第 63 页。Workbench 用同一 FSDB 中的组件全名查 COMPWAVE 动态类，从关联的创建和 objection 调用栈定位已有源文件，并核对类的完整作用域。解析器覆盖模块和包内类、嵌套类、同名类及常见 VCS 参数化类名。
- [x] **真实 FSDB 与桌面验收。** VNC 没有启动调试会话。从 alpha 的 objection 和 beta 的对象 ID 记录均跳到 `domains_tb.worker` 第 6 行。原生 COMPWAVE 的组件创建记录只给出 `uvm_component`，对象 ID 流分别提供 `domains_tb.worker@1`、`domains_tb.worker@2` 与动态类全名。
- [ ] **覆盖边界。** 源码由录制栈与工程路径映射定位。缺少可用栈帧时可选源码文件。需要预处理才能确定类作用域的 include 和宏，以及缺少 COMPWAVE 动态类型的旧录波，仍待核查。

证据位于 `/tmp/ww-uvm-class-offline.KepMye`，见 `raw.jsonl`、`desktop/verified.json`、`desktop/alpha-declaration.png` 和 `desktop/beta-declaration.png`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 334 项通过、0 项失败、406 项跳过，见 `node.log`。其后只调整离线导航对源流读取诊断的处理，并以真实 FSDB 在 VNC 复验。

### 长期对齐批次 690

- [x] **保留 include 的所属作用域。** 离线类声明查找沿字面路径 include 传递外层包、模块或类作用域，定位到实际头文件的声明。工程指定仿真 filelist 或 Vide 构建清单时，可利用配置中的源文件和 include 目录。定向测试覆盖嵌套 include、循环引用和不同包的同名类。
- [x] **真实录波与 VNC。** VCS T-2022.06-SP2 的 COMPWAVE 分别记录 `alpha_pkg.worker@1` 和 `beta_pkg.worker@1`。离线从 alpha objection 跳到 `workers/alpha_worker.svh` 第 1 行，从 beta 对象 ID 跳到 `workers/beta_worker.svh` 第 2 行。
- [ ] **剩余边界。** 宏构造的 include 路径、条件编译分支和编译单元专用 include 选项仍需预处理对照。头文件跨边界打开或关闭作用域的写法也待核查。

证据位于 `/tmp/ww-uvm-class-include.lHGITx`，见 `domains.sv`、`recorded-classes.jsonl`、`record/novas.fsdb` 和 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 335 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 691

- [x] **按编译宏选择类声明。** 从仿真 filelist 或 Vide 构建清单读取编译宏，处理条件编译和源码中的 `define`、`undef`。沿 include 同步传递宏和作用域。对象式宏可用于 include 路径和类名，定位保留原文件偏移。
- [x] **真实 VCS 与 VNC 对照。** 使用同一个带 `+define+USE_RECORDED_ALPHA` 的 filelist 编译 VCS 并绑定 `.waveproj`。Alpha 包的 `elsif` 选中宏指定的头文件，记录中的 `alpha_pkg.worker` 跳到该头文件第 2 行的 `class \`WORKER_NAME`。Beta 仍跳到独立头文件的同名类。定向回归同时检查无编译宏时选中另一分支。
- [ ] **剩余边界。** 带参数宏、完整宏生成的类体、编译单元专用选项和不同编译单元之间的宏继承仍需对照。

证据位于 `/tmp/ww-uvm-class-conditional.gCNqtt`，见 `testbench.f`、`src/domains.sv`、`record/novas.fsdb` 和 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 336 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 692

- [x] **编译单元选项。** 从 filelist 或 Vide 清单加载每个编译单元的文件顺序、宏和 include 目录。同一单元保留此前源文件定义的宏，切换单元时采用各自的选项。定向回归使用两个同名头文件核对目录和宏的隔离。
- [x] **带参数的类名宏。** 支持简单的参数替换和 token 拼接，源码导航仍定位到原始宏调用行。真实 VCS UVM FSDB 中的两个 `worker` 经 VNC 分别跳到 `alpha-inc/worker.svh` 第 1 行和 `beta-inc/worker.svh` 第 2 行。
- [ ] **验收边界。** 两个包的独立 VCS 分析成功。FSDB 使用等效头文件路径的一步式编译生成，Workbench 桌面用各单元的 include 配置读取。带默认参数、嵌套实参和生成完整类体的宏仍需对照。

证据位于 `/tmp/ww-uvm-class-units.LRmyYC`，见 `alpha.log`、`beta.log`、`testbench.f`、`record/novas.fsdb` 和 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 337 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 693

- [x] **默认参数、嵌套实参和宏生成的类。** 类导航读取宏的默认参数，按配对括号和字符串分隔实参，并跟踪跨行宏展开。宏生成完整类时，源码位置指向原调用点。定向回归覆盖嵌套拼接、带逗号的聚合实参及调用位置。
- [x] **VCS、Verilator 和 VNC 对照。** 真实 VCS UVM FSDB 离线导航将 alpha 类定位到第 37 行的 `MAKE_WORKER()`，将 beta 类定位到第 2 行的嵌套类名宏。两边源码来自不同头文件。Verilator `-E` 将两个包的声明均展开为 `class worker extends uvm_component`。
- [ ] **剩余边界。** 通用预处理器的复杂语法、宏产生多层条件声明，以及目标源码版本与录波不一致时的定位策略仍待进一步对照。

证据位于 `/tmp/ww-uvm-class-macros.QHvlLk`，见 `record/novas.fsdb`、`verilator-preprocessed.sv` 和 `desktop/verified.json`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 338 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 694

- [x] **录波构建的源码指纹。** 从波形项目显式选择或 FSDB 相邻位置读取构建清单，核对录波的 SHA-256 后才使用源文件指纹。类声明查找也遍历匹配清单中的归档源码根。候选文件可通过工程路径映射定位。
- [x] **归档和修改版的桌面验收。** 使用真实 VCS UVM FSDB，在 VNC 同时放入归档和加了一行注释的映射副本。两条类导航均打开 SHA-256 匹配的归档头文件。只提供修改版时，候选项标明源码与录波构建不同，选中后按当前源文件行号定位。
- [ ] **覆盖边界。** 指纹校验针对声明所在文件。宏定义和 include 路径中各源文件的完整版本链仍需覆盖。没有匹配构建清单的旧录波继续按类作用域和可用源码定位。

证据位于 `/tmp/ww-uvm-class-provenance.psaCm6`，见 `record/novas.fsdb.wave-build.json`、`desktop/verified.json`、`desktop/relocated-verified.json` 和 `desktop/alpha-changed.png`。构建和类型检查通过。含 OpenTitan、Nova 和真实 VCS UVM 的集中回归 338 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 695

- [x] **校验类声明的源码链。** 保留读到声明时已经访问的编译单元文件和 include 链，包含可提供宏定义的前置源文件。对匹配录波的构建清单逐文件核对 SHA-256。路径和偏移相同的多个候选优先采用校验结果更完整的读取路径。
- [x] **父文件修改的 VNC 验收。** 使用真实 VCS FSDB，保持 alpha、beta 的声明头文件字节一致，只修改两条父级 `.sv`。归档齐全时导航选择匹配的源链。只有映射副本时，候选项分别标出 `alpha.sv` 和 `beta.sv` 与录波构建不同，选中仍可跳转到正确声明。
- [ ] **覆盖边界。** 校验针对导航解析过程中读取的文件。无匹配清单或缺少源码指纹时仍依赖现有路径定位。完整编译预处理及工具生成文件的来源还需对照。

证据位于 `/tmp/ww-uvm-class-source-chain.vvCWw0`，见 `desktop/verified.json`、`desktop/relocated-verified.json` 和 `desktop/alpha-changed.png`。构建、类型检查和集中回归通过。回归包含 OpenTitan、Nova 和真实 VCS UVM，338 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 696

- [x] **录制的 Sequence View。** 对照本机《Verdi UVM Debug User Guide》第 67–75 页，增加 VCS 自动记录的序列及 item 浏览、精确起止时间和属性筛选。可读取当前波形窗口，或在已读取的记录中按光标 A 筛选。执行层级使用 FSDB 的事务 ID 和 `parent-child` 边。手工协议事务和 `ce_link` 的辅助记录仍可在原生事务时间轴查看。
- [x] **同一对象的两轮执行。** VCS T-2022.06-SP2 的原生 FSDB 中，父序列在 9–13 ns 和 13–17 ns 执行，子序列对应 10–12 ns 和 14–16 ns。原生 Verdi 的在线 Sequence View 显示两轮父子关系。Workbench 定向回归确认两个父记录共用对象 ID，各自关联对应的子序列事务。
- [x] **VNC 工作流。** 筛选 item 后复原全表，在 14 ns 光标只显示第二轮。由子序列的事务 36 跳到父序列的事务 34，再从带编译宏的录波清单定位到父类第 47 行。在事务时间轴选中事务 36 后，波形显示 14 ns 和 16 ns 两条边界。
- [ ] **在线能力和其余边界。** VCS UCLI 的 `stop -in` 加 `-object_id` 已实测在 13 ns 命中特定序列对象的第二次 `start`。Workbench 的在线序列对象映射、方法级断点、Thread 列和运行时引用路径仍待接入。离线命令依赖 VCS UVM 录制的序列属性和可读取的事务范围。

证据位于 `/tmp/ww-uvm-sequence-alignment.avKWer`，见 `record/transactions.fsdb`、`native-live/sequence.png`、`desktop/verified.json` 和 `breakpoint/restart/probe.log`。构建和类型检查通过。集中回归包含真实 VCS、Verilator、OpenTitan 和 Nova 夹具，339 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 697

- [x] **从录波导航到活序列对象。** 对照《Verdi UVM Debug User Guide》第 70–73 页。录波行可进入当前暂停的 VCS 会话，用完整句柄配对类和序列名，读取当前对象 ID、状态、父序列和 sequencer。当前暂停在序列方法内时，可从 `this` 读取 VCS 线程和运行时引用。引用扫描支持 VCS 将 `initial` 块列为 `named_block` 的情况。
- [x] **对象级方法断点。** Workbench 在同一暂停中重新绑定句柄和对象 ID，然后交给 VCS 绑定方法并设置一次性断点。用真实 VCS UVM 父子序列验证继承的 `pre_do`、`start`、`pre_start` 及重写的 `body`，并验证暂停位置变更后旧选择过期。原生 UCLI 在父序列中命中另外五个方法，在请求序列中于 2 ns 命中 `start_item`，覆盖手册所列十个方法。
- [x] **VNC 验收。** 从标准 `launch.json` 启动 VCS，在 10 ns 暂停，打开旧 FSDB 的第二次父序列执行，选中当前活对象后设置 `body` 断点。继续执行时在 13 ns 命中，DAP 返回线程 21。从 `this` 查到 testbench 的 `nested` 句柄及子序列的 `m_parent_sequence` 引用。
- [ ] **能力边界。** 活序列当前通过完整句柄或当前序列方法的 `this` 读取。方法断点依赖 VCS 可解析的完整句柄。Sequence View 全局枚举、自动定位新一轮运行的同名对象、原生 Watch 集成、完整线程历史和其他 UVM 版本仍需实测。

证据位于 `/tmp/ww-uvm-sequence-live.co1FiG`，见 `desktop/verified.json`、`desktop/references.json`、`hit/hit.log`、`start-item/probe.log` 和 `dap-final.log`。构建和类型检查通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归 340 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 698

- [x] **当前暂停点的活序列列表。** 从当前接收者及 VCS 可遍历的设计作用域和对象引用读取序列。列表按当前会话的对象身份合并别名，保留独立同名对象，显示状态、sequencer、句柄及可确认的当前线程，并支持只看活动序列。
- [x] **从旧 FSDB 查找新运行中的候选。** 按序列名和动态类筛选，根据 sequencer 名称排序。可直接选中候选设置方法断点，也可输入具体句柄。真实 Verdi 在 11 ns 的 Sequence View 中同时显示两个同名父序列。Workbench 在 VNC 从旧 FSDB 得到两个候选，选中 `other_sequencer` 上的对象 `@2` 后，越过 `@1` 在 13 ns 执行的 `body`，并于 14 ns 在 `@2` 的 `body` 停住。
- [ ] **能力边界。** 本机 VCS 使用可达句柄枚举，单次扫描最多访问 128 个作用域或对象并报告可见的限制。数组或未暴露的句柄、完整运行历史、每个活动对象的执行线程以及原生 Watch 集成仍待对照。

证据位于 `/tmp/ww-uvm-sequence-catalog.wWSMA5`，见 `native-live/sequence.png`、`desktop/verified.json`、`record/transactions.fsdb` 和 `dap.log`。构建和类型检查通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归 341 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 699

- [x] **序列和 sequencer 加入 Watch。** 对照《Verdi UVM Debug User Guide》第 70–71 页。在当前会话重新核对所选句柄和对象 ID，将完整表达式加入 VS Code 原生 Watch。sequencer 通过序列的 `m_sequencer` 在每个暂停点重新读取。
- [x] **对象展开。** VCS 可确认的完整对象路径在局部栈帧不可读时仍可展开。DAP 复测覆盖运行至时间点和停在序列方法两种情形，并验证推进后旧对象选择过期。
- [x] **VNC 验收。** 从旧 FSDB 的同名候选选中 `other_sequencer` 的序列，分别加入序列和 sequencer。在 11 ns 和 14 ns 展开两个 Watch，均确认各自的 `m_leaf_name`。
- [ ] **能力边界。** Watch 依赖可在当前暂停位置读取的完整句柄。序列数组句柄的枚举及完整线程历史仍待对照。

证据位于 `/tmp/ww-uvm-sequence-watch.Las42E`，见 `desktop/verified.json`、`desktop/watch14-sequencer.png` 和 `dap.log`。构建和类型检查通过。集中回归 341 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 700

- [x] **数组里的活序列。** 从 VCS 的类型数据读取定长、动态数组和队列的下标，复用对象身份合并别名。真实夹具枚举 `fixed_seq[-1]`、`dynamic_seq[1]` 和 `queued_seq[1]`。各序列都可在现有列表中查看，并沿句柄设置断点和读取 Watch。
- [x] **显式关联键。** VCS UCLI 可从关联数组读取数量和对象值，集合读取结果中未观测到键。Workbench 显示需要显式键的数组数量。定向 DAP 回归读取 `named_seq["primary lane"]` 和 `sparse_seq[-17]`，还核对了字符串键 `alias` 与定长数组元素的对象身份一致。
- [x] **原生 Verdi 和 VNC 验收。** Verdi 的 Sequence View 于 13 ns 显示定长数组、动态数组及队列触发的序列。Workbench 在 VNC 从 FSDB 选择动态数组所录制的序列，将其匹配到当前 `dynamic_seq[1]`，于 11 ns 命中该对象的 `body`。DAP 另在 13 ns 命中显式字符串键对象，并验证两个目标的 Watch 展开。
- [ ] **覆盖边界。** 单次扫描最多读取 256 个数组元素及 128 个作用域或对象。关联键的自动枚举和完整线程历史仍需继续核查。

证据位于 `/tmp/ww-uvm-sequence-arrays.WTIQwN`，见 `record/transactions.fsdb`、`probe/arrays.log`、`probe/alternatives.log`、`native-live/sequence.png` 和 `desktop/verified.json`。构建和类型检查通过。首次集中回归发现较长的 UCLI 查询影响旧用例，复用同一会话内的查询脚本后，三项真实 VCS UVM 定向测试及集中回归均通过。集中回归 342 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 701

- [x] **VCS UVM 序列线程记录。** 对照《Verdi UVM Debug User Guide》第 68–69 页的 Thread 列，在 VCS UVM 1.2 的 `start` 入口、`body` 调度和 `start` 返回读取实际线程 ID 与当时的 `m_inst_id`。原生 UCLI 探针确认两个 9 ns 启动的同名对象各自有独立的线程。13 ns 同一个父对象的返回与再次启动依照回调顺序记录。
- [x] **原生 Verdi 和 VNC 对照。** Verdi 在线 Sequence View 在 18 ns 显示 Thread 列，部分历史行有线程号。同一夹具的原生 FSDB 经公开 NPI 事务读接口可读取序列属性和调用栈，所查行未返回 Thread 属性。Workbench 在 VNC 从 13 ns 历史记录选择父序列的 `body` 调度，把波形光标移到 13 ns。仿真仍在 18 ns。
- [x] **检查点和停点。** 回到 11 ns 检查点再正向运行时保留先前观测，新增事件显示第二个 Pass。记录探针主动继续，常规时间定位仍返回定位停点。用户设置的对象断点在 14 ns 返回实际断点 ID。
- [ ] **覆盖边界。** 记录依赖 VCS 能解析当前 UVM 库的 `start` 实现和 `body` 调度行。观察范围是当前会话的正向执行，最多保留最近 4096 条。回退后再前进归入新的 Pass。旧 FSDB 的线程数据读取、独立会话间的对象关联及跳过基类 `start` 的自定义实现仍待对齐。

证据位于 `/tmp/ww-uvm-sequence-thread.PIIBHZ`，见 `native-live/sequence-thread-column.png`、`native-recorded-thread.jsonl`、`dispatch/probe.log`、`desktop/verified.json` 和 `dap-final.log`。构建、类型检查和集中回归通过。集中回归含 VCS、Verilator、OpenTitan 和 Nova 夹具，343 项通过、0 项失败、406 项跳过，见 `node.log`。

### 长期对齐批次 702

- [x] **录波与序列线程一起归档。** VCS 从标准 `launch.json` 写出同次运行的 FSDB 和带录波 SHA-256 的线程文件。按运行时对象 ID、序列名和精确起止时间绑定唯一执行。实际录波中，对象 630 在 9–13 ns 和 13–17 ns 分别用线程 21 和 25 调度 body。两笔执行各有独立事务 ID。重复边界有歧义时保留原事务行。
- [x] **离线筛选和跳转。** VNC 从标准启动配置录波，仿真结束后按 Thread 筛选，依次可查看 start、body、end 的线程。第二次 body 将光标跳到 13 ns。线程文件误放到另一份 FSDB 旁时，界面提示指纹不匹配，仍可浏览原序列事务。
- [x] **仿真器对照。** 同一 FSDB 和 KDB 可在 Verdi T-2022.06-SP2 的 nWave 打开。此离线会话的 Sequence View 菜单项不可用，实时 Sequence View 的 Thread 列见批次 701。DAP 实测在 11 ns 正常断开后归档此前已观测的回调。仿真中恢复检查点再运行至结束，保留在线 Pass，跳过线程文件的发布。
- [ ] **剩余边界。** 附加文件依赖同次正向运行和当前可插探针的 UVM 1.2 实现。线程尚未扩展到跳过基类 start 的自定义序列及 item。原生 Sequence View 的属性排序与序列直接加入波形轨道继续核对。

证据位于 `/tmp/ww-uvm-sequence-offline.5nPljX`，见 `raw.jsonl`、`desktop/verified.json`、`desktop/sequences.png`、`desktop/cursor.png`、`edge.log`、`native-offline/dropdown.png` 和 `focused.log`。桌面机器设置指向本次验证的 Verdi SDK 后端。类型检查和构建通过。包含真实 VCS、OpenTitan 和 Nova 录波及回归样本的集中测试通过 344 项，失败 0 项，跳过 406 项，见 `node.log`。

另用 Verilator 5.054 的时钟域录波运行反相时钟和 SDC 两项回归。默认的已安装 Vide 1.3.0 将反相时钟识别为独立上升沿域，见 `verilator.log`。显式使用本机修改版 Vide 后，两项均通过，反相分支归到源时钟下降沿，见 `verilator-local-vide.log`。

### 长期对齐批次 703

- [x] **序列排序。** 对照《Verdi UVM Debug User Guide》第 68–69 页。在 VCS 运行至 18 ns 后，原生 Sequence View 以 Begin Time 降序将 14 ns、13 ns、9 ns 的父序列排在前面，并保留子序列关系。Workbench 对相同 VCS 夹具复现顺序，可对八项序列属性升序或降序排序。
- [x] **录制执行加入波形。** 可添加单次执行或筛选结果，按 FSDB 流绘制当前窗口内的区间。同一对象的两次执行保留独立事务 ID。VNC 先加入 13–17 ns 的事务 53，再按 sequencer 添加六条，去重后总数仍为六。单击标记 13 和 17 ns，双击打开事务 53。保存和重开 `.waveproj` 后可再次打开同一事务，也可移除轨道并保存。
- [ ] **在线类对象波形。** 对照手册第 74–75 页，在原生 Sequence View 选择 13–17 ns 的执行，Add to Wave 触发 `fsdbDumpClassObject` 并在 nWave 添加 `parent_sequence@1` 类对象。当前 SDK 波形读者可列出对应类的字段，包括 `m_inst_id` 和 `m_sequence_state`，本次查询两字段均返回空事件列表。仍需核实如何区分同类实例及读取每个对象的历史。Workbench 本批的轨道覆盖录制执行区间。

证据位于 `/tmp/ww-uvm-sequence-tracks.VvoWHs`，见 `native/descending.png`、`native/object-track.png`、`native/ucli.key`、`native/search.jsonl`、`native/field-history.jsonl`、`desktop/verified.json`、`desktop/tracks.png` 和 `focused.log`。类型检查、构建及集中回归通过。回归使用本机修改版 Vide 和真实 VCS、Verilator、OpenTitan 与 Nova 样本，349 项通过、0 项失败、401 项跳过，见 `node.log`。

### 长期对齐批次 704

- [x] **VCS 在线序列字段波形。** 暂停后从选定活序列按运行时对象身份开始采集数字字段。两个同类、同名的父序列分别于 10 ns 和 11 ns 加入。13 ns，第一个对象产生七次状态变化，第二个对象产生四次。探针持续运行，DAP 时间定位仍返回正常停点。恢复到 12 ns 后，原采集结束并保留已观察的正向历史。
- [x] **原生录波核对。** VCS T-2022.06-SP2 用两次 `fsdbDumpClassObject` 按对象序号录制。在 SDK 目录里两套 `m_inst_id` 与 `m_sequence_state` 对应不同 ID code，但查询这些 ID code 均得到空事件。Workbench 对已验证可读的数字字段使用 VCS 变化回调，逐条传给完整波形查看器。
- [x] **桌面验收。** VNC 从标准 `launch.json` 启动 VCS，通过录波中的序列执行找到两个活对象。分别加入两个字段，推进至 19 ns 后查看器显示四条波形。将光标移到 13 ns 并查看第一条状态通道，显示 `64 → 16 → 32 → 256 → 2 → 4 → 8` 的七次有序变化。
- [ ] **覆盖边界。** 在线采集需要完整对象句柄，范围是添加之后的正向运行。类引用、字符串、动态聚合值、与设计信号混合保存及原生 FSDB 对象历史仍待对齐。

证据位于 `/tmp/ww-uvm-class-wave.xrt0fm`，见 `verified.json`、`pass/fields.jsonl`、`callback/probe.log`、`desktop/verified.json` 和 `desktop/ordered.png`。类型检查及构建通过。使用本机修改版 Vide 的集中回归通过 350 项，失败 0 项，跳过 401 项。包含真实 VCS、Verilator、OpenTitan 和 Nova 样本，见 `node.log`。

### 长期对齐批次 705

- [x] **RTL 信号和序列字段共用时间轴。** VCS 在同一运行中为数字设计信号和序列字段安装变化回调。VNC 录制两个父序列的状态、对象 ID 及接口时钟，共五条通道。各通道从添加时开始采样，记录保留回调顺序和每条通道的起采时间。
- [x] **保存与离线重开。** 从标准 `launch.json` 启动后保存 `.waveproj` 和配套 VCD。关闭调试会话再重开，13 ns 的状态变化仍为 `64 → 16 → 32 → 256 → 2 → 4 → 8`，时钟也在同一时间轴。归档标识其采集方式为有序 VCS 变化。
- [x] **Verdi 工具对照。** 归档 VCD 的时钟与原生 VCS FSDB 在 13–18 ns 逐点一致。Verdi T-2022.06-SP2 的 `vcd2fsdb -seq_num` 可转换该归档，SDK 读取转换结果时在 13 ns 返回沿用的旧值，原始 VCD 保留全部七条回调。
- [ ] **覆盖边界。** 归档覆盖当前正向采集的数字信号和字段。原生 FSDB 类对象历史、字符串和对象引用的录制，以及跨回退的混合历史仍待核查。

证据位于 `/tmp/ww-vcs-mixed-wave.ivEGnD`，见 `desktop/verified.json`、`desktop/offline-ordered.png`、`desktop/workspace/mixed.waveproj`、`desktop/workspace/mixed.samples.vcd`、`verdi/verified.json` 和 `focused.log`。类型检查及构建通过。含真实 VCS、Verilator、OpenTitan 和 Nova 样本的集中回归通过 350 项，失败 0 项，跳过 401 项，见 `node.log`。

### 长期对齐批次 706

- [x] **回退后接续混合采集。** 时间回退或恢复检查点后，VCS 在恢复的位置重新绑定 RTL 信号与身份一致的 UVM 对象字段，开启独立的波形 Pass。真实 VCS 回到 12 ns 后恢复五条通道，重新运行仍记录到 13 ns 的七次有序状态变化。恢复到对象尚未创建的 0 ns 检查点时，新一段只采集可读的时钟，并报告缺少的通道。另验证了保留未来记录的配置。
- [x] **桌面切换和分别保存。** VNC 从标准 `launch.json` 启动，恢复 11 ns 检查点后可切换两段历史，分别导出 10–19 ns 和 11–18 ns 的 `.waveproj` 及配套 VCD。使用 Workbench 波形后端重开两份归档，两段的 Pass 编号独立，13 ns 都保留两个序列的七次和四次变化以及同一时钟边沿。
- [ ] **覆盖边界。** 自动重新绑定基于恢复点可以读取的对象身份。随后正向运行才创建的对象需重新选择。原生 FSDB 类实例历史和非数字字段的采集仍待对照。

证据位于 `/tmp/ww-vcs-wave-passes.4vvMUj`，见 `desktop/passes.png`、`archives-verified.json`、`keepfuture.json` 和 `focused.log`。类型检查及构建通过。使用本机修改版 Vide 和真实 VCS、Verilator、OpenTitan、Nova 样本的集中回归通过 350 项，失败 0 项，跳过 401 项，见 `node.log`。

### 长期对齐批次 707

- [x] **在线 UVM 字符串和对象引用波形。** 对照《Verdi UVM Debug User Guide》第 74–75 页的 Add Sequence to Waveform。本机 VCS T-2022.06-SP2 的变化回调记录字符串及可读 `m_inst_id` 的 UVM 引用，与 RTL 时钟共用时间轴。定向测试验证了类似二进制字面量的字符串、大小写、空白、空字符串和 `null`。12 ns 两次写入的字符串和两个不同的引用均保留顺序。恢复到 10 ns 检查点重跑后，两段归档分别可读回相同变化。
- [x] **VNC 保存和重开。** 从标准 `launch.json` 启动 VCS，采集 `wave_label`、`wave_peer` 和接口时钟。12 ns 的两条字符串变化可从在线查看器及重开的 `.waveproj` 查看。文本通过带标记的 UTF-8 十六进制 VCD 扩展归档。
- [ ] **原生历史与覆盖边界。** 对批次 704 的类对象 FSDB 运行 Verdi T-2022.06-SP2 的 `fsdb2vcd -sv -seq`，输出只有头部和空的初始化区。原生 FSDB 类实例历史、任意类引用、动态聚合值以及文本信号的波形比较仍待核查。

证据位于 `/tmp/ww-vcs-class-members.XQv8py`，见 `focused.log`、`desktop/verified.json`、`desktop/live-ordered.png`、`desktop/offline-ordered.png` 和 `objects.vcd`。类型检查及构建通过。包含真实 VCS、OpenTitan 和 Nova 夹具的集中回归通过 334 项，失败 0 项，跳过 418 项，见 `node.log`。另用修改版 Vide 和 Verilator 录波通过反相时钟域及 SDC 两项对照，见 `verilator.log`。

### 长期对齐批次 708

- [x] **比较字符串和 UVM 引用波形。** 两次真实 VCS 运行的归档均含字符串、引用和 RTL 时钟。同刻有序比较在 12 ns 定位到字符串大小写差异和一次缺失的引用切换。槽末值比较与时钟对齐比较在 15 ns 报告空字符串与 `done` 的差异。四态通配仅作用于数字信号，无法读取的文本样本报告为 `missingSample`。
- [x] **保存工程、报告和桌面定位。** MCP 从保存的比较工程生成 JSON 和文本报告。VNC 打开相同工程，点击 12 ns 的差异行，两侧波形光标均定位到 12 ns。
- [ ] **Verdi 对照与覆盖边界。** 本机 `vcd2fsdb -seq_num` 转换这两份归档时保留时钟事件，转换的文本通道没有可遍历的事件。原生 nCompare 的 `.nce` 明确报告跳过两个文本信号对。Workbench 引用比较基于各自归档内的 UVM ID 和 `null`，原生类历史和跨运行的对象身份重映射仍待核查。

证据位于 `/tmp/ww-text-wave-compare.fQbCbj`，见 `reports.json`、`report.tsv`、`desktop/verified.json`、`desktop/cursor-jump.png`、`text.nce` 和 `focused-final.log`。类型检查及构建通过。含 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 340 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 709

- [x] **原生 FSDB 类实例成员。** 对照《Verdi and Siloti Command Reference Manual》第 1296、1298 页的动态对象转储和 Add to Waveform。VCS 在 1 ns 为两个同类对象执行 `fsdbDumpClassObject`。Workbench 的 Verdi SDK 后端通过 NPI 枚举类实例并按完整路径读取数字和字符串成员。两个实例的值与 Verdi Tcl NPI 对照一致。启用 `+fsdb+delta` 后，第一个实例在 3 ns 保留 `17 → 18` 两次写入，稳定值读取为 18。
- [x] **UVM 继承成员与桌面查看。** 在真实 UVM 录波中，用 Verdi NPI 成员遍历定位两层 `super` 下的 `m_sequence_state`。13 ns 两个 `parent_sequence` 实例分别保留七次与四次状态变化。VNC 重开原生 FSDB 工程，分别看到最小夹具的两个对象、字符串和 RTL 信号，并在 3 ns 用变化列表看到两个值。MCP 直接按实例路径比较原生 FSDB 数字及字符串成员。
- [ ] **覆盖边界。** 本批读取依赖 Verdi SDK 和录波中的类对象实例。Verdi NPI 在 UVM 样本中将引用标为字符串，读取到 `null` 和带类名的对象序号。Workbench 当前按文本显示这些原始值。引用类型的区分、跨运行实例身份匹配和独立 FSDB 读者仍待核查。录波只含稳定值时按稳定值读取。

证据位于 `/tmp/ww-native-fsdb-objects.VxsOHR`，见 `npi-children.log`、`npi-strings.log`、`npi-delta.log`、`uvm-ref-props.log`、`focused-objects.log`、`uvm-verified.json`、`compare-instances.json` 和 `desktop/ordered.png`。类型检查及 SDK 构建通过。首次集中回归与构建清理 `dist` 重叠，重跑通过 341 项，失败 0 项，跳过 413 项，覆盖真实 VCS、Verilator、OpenTitan 和 Nova 夹具，见 `node-final.log`。两项类实例定向验收分别通过，见 `focused-objects.log`。

### 长期对齐批次 710

- [x] **区分原生对象引用和字符串。** Verdi NPI 的两种读取格式都把引用和普通字符串返回为字符串，FFR 声明在实际录波中提供不同的类成员标记。Workbench 合并这两处信息，在原生实例成员上标记对象引用。引用保留类名、实例序号和 `null`，普通字符串保留文本表示。
- [x] **跨运行实例配对。** Workbench 比较工程可在某一信号对配置 `textValuePairs`。真实 VCS 对照中，提前分配一个对象将两个子序列从 `@1、@2` 移到 `@2、@3`。显式配对后时间比较和时钟对齐比较均通过。再移除 12 ns 的一次引用写入，有序比较仍报告这次差异，报告保留两侧原始实例编号。VNC 打开这两份比较工程复现了结果。
- [ ] **Verdi 对照与覆盖边界。** 本机 nCompare 在此次规则中比较了时钟，报告找不到按 NPI 路径指定的类引用信号。Workbench 的跨运行比较使用工程中配置的一对一映射。自动身份匹配、独立 FSDB 读者和原生 nCompare 规则的引用匹配仍待核查。

证据位于 `/tmp/ww-fsdb-reference.uVckho`，见 `format-values.log`、`ffr-probe.log`、`native-refs.json`、`reports.json`、`clocked.json`、`reference.nce` 和 `desktop/verified.json`。类型检查及 SDK 构建通过。包含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 342 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 711

- [x] **从稳定的对象引用自动读出跨运行编号。** 比较工程用 `objectReferenceAnchors` 配置两侧记录的所有权路径。Workbench 在每侧读取参考成员的历史，建立一对一映射，并将路径与实际采用的编号配对一同写入报告。真实 VCS 样本中，从两个父序列的 `child` 成员读出 `@1 → @2` 和 `@2 → @3`，时间比较和时钟对齐比较都通过。Verdi Tcl NPI 对照读取到相同编号。
- [x] **保留真实差异并报告缺失证据。** VNC 打开的对照工程对单纯编号偏移显示 0 处差异，对缺失一次引用写入的工程在 12 ns 保留有序差异。MCP 对同一引用指向多个对象、映射冲突、用待比较通道作为自身证据和只覆盖部分对象分别报告问题。缺失身份的引用在报告中保留原始值和侧别。
- [ ] **覆盖边界。** 自动匹配需要工程指定对应的、已记录的稳定引用路径，使用录波提供的变化证据。无路径配置的身份发现与独立 FSDB 后端仍待核查。

证据位于 `/tmp/ww-fsdb-auto-match.k8bEtF`，见 `reports.json`、`verdi-anchors.log`、`desktop/verified.json` 和 `desktop/real-difference.png`。类型检查及构建通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 343 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 712

- [x] **独立 FSDB 后端读取类实例历史。** 对照《Verdi UVM Debug User Guide》第 74–75 页的 Add Sequence to Waveform。独立后端读取 `fsdbDumpClassObject` 保存的实例、继承、数字、字符串和对象引用。同一份 VCS 录波中，Verdi SDK 两个父序列在 13 ns 的七次和四次同刻变化与独立后端逐项一致。另核对同一 tick 的 300 次写入、跨时间窗口取值、无 `+fsdb+delta` 的稳定值和字符串转义。
- [x] **类成员轨道和引用比较。** VNC 用独立后端重开 Verdi SDK 保存的 FSDB 波形工程，显示两个实例的数字和字符串成员以及 RTL 信号，并在 3 ns 显示有序的两次写入。MCP 使用独立后端复现跨运行对象编号配对，支持时间和时钟对齐。VNC 比较工程对单纯编号偏移显示 0 处差异，对另一次运行定位到 12 ns 缺失的引用变化。
- [x] **录制的聚合成员。** 本机 VCS 夹具中的 packed struct 字段和定长 unpacked 数组元素有独立的值记录。两个后端的五个类成员路径、位宽、时间、值和事件序号一致。
- [ ] **覆盖边界。** 同一夹具的动态数组、队列和关联数组未出现在本机 VCS 的类对象录波目录中。当前独立后端已验证所录的定长聚合成员。另一个夹具中独立后端可读取 real 成员，当前 Verdi SDK 后端的类成员目录未列出该通道。

证据位于 `/tmp/ww-fsdb-independent-objects.iNjAb4`，见 `sdk-compare.log`、`desktop/ordered.png`、`compare-vnc/desktop/verified.json`、`comparisons/reports.json` 和 `collections/arrays.fsdb`。类型检查、独立后端构建、7 项 Rust 测试及 7 项真实录波定向测试通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 346 项，失败 0 项，跳过 413 项。随后用含定长聚合成员读取的最终构建复跑后端与比较测试，通过 70 项，失败 0 项，跳过 25 项。见 `rust-tests.log`、`focused-final.log`、`node.log` 和 `backend-compare.log`。

### 长期对齐批次 713

- [x] **原生类成员实数历史。** 补齐 SDK 后端的 `real` 和 `shortreal` 枚举和读取。真实 VCS 类录波在 3 ns 将 `gain` 写为 `1.2345678901234567` 和 `-1.2345678901234567`。SDK 与独立后端逐点得到相同的实数值和事件序号，稳定查询取同一 tick 的最后值。VNC 波形工程显示两个实数成员，并从 **Show Changes at Cursor A** 读到 3 ns 的两次原始写入。
- [x] **识别 UCLI 实数采样限制。** 本机 VCS UCLI 的默认值和十进制、symbolic 及 `-tool`、`-cbug` 路径只显示六位小数。直播采集识别实数类型并提示从原生 FSDB 读取完整精度。定向 DAP 测试覆盖两个实数类型及随后正常采集的数字通道。
- [x] **确认 VCS 的动态集合录制边界。** 《Verdi SVTB Interactive Simulation Debug User Guide》附录 D 将动态数组、关联数组和队列列为交互转储限制。对真实夹具组合 `fsdbDumpvars +all +mda` 与 `fsdbDumpClassObject`，两种后端都只列出已录制的 packed struct 和定长数组等成员。VCS 允许暂停时读取动态数组下标、队列下标和关联数组字符串键。对这三类元素安装 `stop -change` 返回 `UCLI-STOP-UNSUPP-DCBT`，同夹具的定长数组元素回调正常命中。
- [ ] **待对齐。** 在加载了试验 VPI 库的 VCS 构建中，直接为实数类成员注册 VPI `cbValueChange` 返回空句柄。UCLI 的 `stop -change` 可以在每次命中时用 `call` 调用 VPI 系统任务，读取原始实数。探针完整读出 3 ns 的两次写入。将这个路径接入 Workbench 在线采集和波形归档仍待实施。动态集合的连续波形仍需可用的变化事件来源。

证据位于 `/tmp/ww-fsdb-class-real.1008`，见 `values.log`、`desktop/ordered.png`、`collection-probes/collection.log`、`collection-probes/directory.log`、`ucli/precision.log` 和 `vpi/mixed.log`。类型检查、构建与 3 项定向测试通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 350 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 714

- [x] **VCS 在线实数采集。** 已链接 Workbench VPI 回调库的 VCS 通过 UCLI 变化停点精确采集 `real` 和 `shortreal`，并与 RTL 数字信号共用波形。DAP 定向测试从 1 ns 启动采集，3 ns 的两次实数写入保持原精度和顺序。恢复 1 ns 检查点后，新的采集记录保留相同变化。两个 VCD 归档分别读回一致。另用 UVM 1.2 的实际父序列同时采集文本与实数，12 ns 的两次实数写入完整保留。
- [x] **标准启动配置与桌面验收。** VNC 从标准 `launch.json` 启动 VCS，先加入 RTL 信号，再向已打开的查看器加入两个实数成员。保存并重开 `.waveproj` 后，**Show Changes at Cursor A** 仍能列出 3 ns 的两次变化。
- [ ] **覆盖边界。** 实时完整精度依赖仿真构建注册 VPI 读取任务及成员拥有可读的 VPI 句柄。普通构建仍可使用原生 FSDB。对动态数组、队列和关联数组的试验可取得 VPI 句柄，给容器或显式元素注册 `cbValueChange` 都返回空句柄。继续核查其他变化事件来源，见 `collection-vpi/run.log`。

证据位于 `/tmp/ww-live-real.mpBpV9`，见 `focused.log`、`uvm/run/resolved.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。独立后端、SDK 后端、VPI 回调库及 VCS 夹具均已构建。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 351 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 715

- [x] **按写后源码位置采集标量集合元素。** VCS 真实夹具中，3 ns 的动态数组元素依次由不可用变为 0、7。队首由 `first` 变为 `second`。关联键 `first` 删除后变为不可用，`second` 插入后读到 8。扩容和随后赋值在同一 tick 通过两个源码位置独立观测。回到 1 ns 检查点后，新采集记录复现同一顺序。
- [x] **桌面操作与证据归档。** VNC 从标准 `launch.json` 启动，在命令面板输入四个显式元素和五个源码行。保存并重开工程后，变化列表仍显示动态数组元素的两次赋值。工程保留各通道的源码观测位置，可在 Simulation Evidence 中核对。
- [x] **修订 VCS 断点能力记录。** 分两步执行 `stop -change ... -continue` 和 `stop -command ... <id>` 可注册集合断点。集合断点运行于写入前，回调能够读取当时的旧状态。试验中的回调内嵌套 `step` 会额外推进设计，因此本批使用独立的写后源码观测。参见 `variants.log`、`samples.log` 和 `step.log`。
- [ ] **覆盖边界。** 支持显式标量索引或键，波形记录来自指定源码位置。没有经过这些位置的写入以及容器里的复合元素仍需补齐。

证据位于 `/tmp/ww-collection-wave.fDXT7J`，见 `dap/proof.log`、`focused.log`、`desktop/verified.json`、`desktop/offline-ordered.png` 和 `desktop/workspace/collection-values.waveproj`。类型检查、构建和真实 VCS 定向回归通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 352 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 716

- [x] **按源码位置采集复合元素及其指定成员。** VCS 夹具同时显示动态数组的 packed struct 元素、`code` 字段、队列中的 unpacked struct 的 `title`，以及关联数组对象的 `count`。完整元素保存 VCS 的值记录，位字段保留四态字面量。3 ns 的两次 packed struct 观测保存了全 X 再写为 `0x53` 的顺序，同时保留另一位的 Z。
- [x] **对象成员路径及失效处理。** 用含点号的关联键 `Lane.A` 采集 `count`，依次读取到 17、18、不可用以及 5 ns 重新插入后的 40。波形工程保存编码后的键路径和源码观测行。VNC 从标准 `launch.json` 采集四条轨道，重开归档并复核 3 ns 的两条 packed struct 值记录。
- [ ] **覆盖边界。** 同一源码观测之间的写入仍需其他可用的事件来源。复合元素整体保留后端原始值记录，成员可以显式加入独立轨道。UCLI 类型探针可枚举已存在的结构体和类实例成员。删除关联键后，类实例的成员列表为空。自动发现和整个集合的结构化波形展示仍待实现，见 `enumerate.log`。

同一夹具用本机 VCS `fsdbDumpvars +all +mda` 转储，Verdi SDK 在 FSDB 中只枚举到 RTL `marker`。显式 `fsdbDumpMDA collection_struct_tb.words` 返回参数无效。源位置采集的复合元素与 VCS 暂停时的 UCLI 读值逐项核对。

证据位于 `/tmp/ww-collection-member.RYvx0V`，见 `probe.log`、`focused.log`、`native-fsdb/verdi-read.log`、`desktop/verified.json`、`desktop/offline-ordered.png` 和 `desktop/workspace/collection-values.waveproj`。类型检查、构建和 2 项真实 VCS 定向回归通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 353 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 717

- [x] **从集合路径发现索引、键和成员。** 动态数组及队列使用 VCS 的当前元素数。关联数组通过 Workbench VPI 库迭代实际元素句柄。从 VCS 类型信息展开 struct、packed struct 和类成员。真实夹具在 4 ns 显示已删除的关联键从目录消失，队列列出新增索引。6 ns 再次发现重新插入的同名键。
- [x] **从浏览器选择轨道并重开归档。** VNC 从标准 `launch.json` 启动 VCS，从 `slots` 发现 `Lane.A`，选择 `count` 并填写写后观测行。3 ns 的两条记录依次为 18、不可用。保存并重开工程后，顺序及观测位置一致。
- [ ] **覆盖边界。** 普通 VCS 构建支持动态数组、队列及已知关联键的成员发现。列举未知关联键需要编译时链接 VPI 库。发现范围是当前暂停位置，最多读 32 个元素和 128 条轨道。实测含点号或空格的字符串键可读。VPI 可列出含引号或反斜杠的键，本机 UCLI 对探针中的这两类键未返回成员值，见 `escaped/read.log`。轨道的历史仍取决于指定的源码观测位置。

证据位于 `/tmp/ww-collection-discovery.huTE53`，见 `keys.log`、`plain/fallback.log`、`focused.log`、`desktop/verified.json` 及 `desktop/offline-ordered.png`。类型检查、构建和 2 项真实 VCS 定向回归通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 353 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 718

- [x] **用元素句柄发现和读取含引号或反斜杠的关联键成员。** VCS UCLI 的路径读取失败时，本批通过 VPI 枚举得到的完整元素路径定位元素句柄，再用相对路径读取成员。真实 VCS 定向回归从目录选择两个键。3 ns 的数字成员记录为 8、9、不可用，5 ns 重新插入后读到 25。带反斜杠的另一键读出字符串更新。
- [x] **桌面选取、保存和重开。** VNC 从标准 `launch.json` 进入集合浏览，选择含引号的键的 `count`。3 ns 的 8、9、不可用保持顺序，重新打开归档后同样可见。
- [ ] **覆盖边界。** 该路径需要重新链接含集合读取任务的 Workbench VPI 库，并按仿真器目录给出的拼写定位键。已验收数字和字符串成员。试验中的 VPI 可以枚举嵌套结构体字段并以完整精度读到嵌套实数，接入其波形采集待实施，见 `nested/run.log`。连续历史仍取决于配置的源码观测行。

证据位于 `/tmp/ww-vpi-assoc-read.pMY8En`，见 `detail.log`、`read-member.log`、`focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。类型检查、构建和真实 VCS 定向回归通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 354 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 719

- [x] **特殊关联键的嵌套实数轨道。** VPI 递归枚举类和结构体成员，保留成员路径和实数类型。真实 VCS 夹具从含引号的关联键选择 `sample.gain` 和 `sample.fraction`。3 ns 的两次 `gain` 写入保留全部精度，`shortreal` 字段采到 0.625，删除键后两个实数轨道均记录缺口。5 ns 重插同名键后继续采集。回退到检查点后，新一段历史和重开的 VCD 均复现实测顺序。
- [x] **桌面运行与归档。** VNC 从标准 `launch.json` 运行 VCS，从集合浏览器选中嵌套 `gain`，在线和重开工程的变化列表都显示 3 ns 的正值、负值和缺口。
- [ ] **覆盖边界。** 实数轨道在加入时通过可读样本确定类型。已有实时采集目标在恢复检查点时保留该类型。若加入时尚无该成员，已出现的实数数值可保存在文本轨道中。采集覆盖配置的源码观测行。特殊键的整体对象或结构体仍需结构化波形展示。

证据位于 `/tmp/ww-vpi-assoc-real.Z5Sndo`，见 `focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。类型检查、构建和 2 项真实 VCS 定向回归通过。含真实 VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归通过 355 项，失败 0 项，跳过 413 项，见 `node.log`。

### 长期对齐批次 720

- [x] **特殊关联键的对象与结构体轨道。** 集合浏览器列出整个类对象、嵌套结构体及其字段。选中整体轨道时，VPI 逐字段读取并保持结构层次。实数以全精度十进制保存，四态向量保留 X/Z，字符串保留引号及反斜杠。真实 VCS 定向测试同时采集对象、结构体和独立实数轨道。3 ns 的三次字段更新和键删除按顺序记录，5 ns 复建同名键后继续采集。检查点重跑及两份离线 VCD 与采样记录一致。
- [x] **桌面运行与归档。** VNC 从标准 `launch.json` 启动 VCS，在集合浏览器选中 `sample` 整体轨道。3 ns 的有序事件列表依次显示三份结构体快照和键删除产生的缺口。保存并重开 `.waveproj` 后，四项与在线列表逐条一致。见 `final-desktop/verified.json` 和 `final-desktop/offline-ordered.png`。
- [x] **继承与引用状态。** VCS 夹具中的类快照包含继承字段。赋值为 `null` 的引用、指向已展开祖先的自引用，以及删除关联键产生的缺口各有独立表示。自引用记录指向快照中的对应祖先路径。3 ns 先记录自引用、随后记录空引用，5 ns 删除键时才显示不可用。见 `reference-identity/run.log` 和 `final-focused.log`。
- [x] **原生接口边界。** Verdi《SVTB Interactive Simulation Debug User Guide》第 192 页列出交互转储的关联数组限制及类对象成员展开限制。VCS VPI 探针读取类句柄得到模拟器引用值，该值不描述字段。对非 packed 结构体请求原生值报错。逐成员读取可得到同一对象当时的结构与值，见 `/tmp/ww-vpi-assoc-real.Z5Sndo/compound-probe/run.log`。
- [ ] **覆盖边界。** 整体轨道记录已配置的源码观测位置，并依赖 VCS 链接更新后的 Workbench VPI 库。单条记录最多遍历 128 个成员、8 层，编码上限 16 KiB，截断会标记。整个容器的持续写入和各类复合成员的展开仍待核对。动态数组探针在 3 ns 的语句入口能分别读取 1、7，随后打印 9。同一位置登记的零延迟、读写同步、只读同步、槽末四类 VPI 回调都只读到 9，见 `callbacks/source-stop.log`。
- [ ] **自动语句观测。** VCS 的 `cbStmt` 探针在 3 ns 先后观察到动态数组元素的 1、7、9。两个 `fork` 分支的末条阻塞写入在下一条分支及 `join` 后读到。全局登记 `cbEndOfThread` 返回空句柄。同一元素的两条 NBA 各触发两次语句回调，第二轮依次读到 9 和中间值 11，槽末读到 14。第一次 `cbNBASynch` 仍读到 9。模块内类的构造器和方法可通过 `vpiClassDefn`、`vpiMethods` 取得可登记回调的语句。方法内两次阻塞写入也可逐条观测。自动采集需结合语句和采样阶段，继续验证包内类、不同实例与无后继语句的线程。见 `statements/run.log`、`statement-threads/run.log`、`statement-multi-nba/run.log` 和 `statement-methods/run.log`。

证据位于 `/tmp/ww-vpi-aggregate.zWWL4B`。类型检查、插件构建、VCS 构建和三项真实 VCS 定向回归通过，见 `final-typecheck.log`、`final-ts-build.log`、`final-aggregate/build.log`、`final-references/build.log` 和 `final-focused.log`。

含真实 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具的集中回归首轮通过 350 项，跳过 413 项。六项失败在修正输入后分别复跑通过。其中 Verilator 的五项使用新生成的设计树及本机改版 Vide `target/release/vide`，VCS 的一项使用重新链接 Workbench VPI 库的仿真构建。合计验证 356 项通过。默认自动找到的 VS Code 扩展内较早的 Vide server 在提交基线和当前版本均无法恢复该用例的反相源边沿。见 `final-node.log`、`clock-vide-release.log`、`collection-retry.log` 和 `baseline/baseline-clock.log`。

### 长期对齐批次 721

- [x] **VCS 集合自动采样。** 在暂停的仿真中选择集合成员或快照轨道，由 Workbench 在所属模块内登记 VPI 语句回调并补采时间槽末值。真实 VCS 夹具保留同一 tick 的实数赋值、结构体更新和键删除。5 ns 键重新出现后继续记录。恢复检查点重新绑定采集，重跑产生同样顺序，VCD 归档保留对应观测模块。
- [x] **模块内类方法与非阻塞写入。** 类中的动态数组在 3 ns 经两条阻塞写入从 1 更新为 7、9，随后两条 NBA 更新为 11、14。队列插入再删除队首，分别读取 `second`、`first`。定向测试核对同 tick 的完整观测顺序。
- [x] **桌面与归档。** VNC 从标准 `launch.json` 启动 VCS，在集合浏览器选择 `sample` 和 **Automatic statement sampling**。保存并重开工程后，3 ns 的三次写入和删除缺口与在线波形一致。清单记录观测模块名。见 `/tmp/ww-collection-auto.F0Uq2N/desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **覆盖边界。** 原生监视范围是目标所属模块及其生成块、模块内例程和类方法。自动采样需要可登记的语句或槽末观测才能捕获变化。跨模块写入、包内方法、DPI 写入和更多调度顺序仍需验证。当前上限为 16 个模块，每模块 4096 个语句回调。手工源码观测可用于已知的写后位置。

证据位于 `/tmp/ww-collection-auto.F0Uq2N`。类型检查、构建和五项真实 VCS 定向测试通过，见 `focused.log`。包内类能力探针通过 `vpiPackage` 和 `vpiMethods` 注册语句回调，在方法内读到了同 tick 的中间值 7。另一个探针从类变量的 `vpiTypespec` 取得类定义，从类定义的 `vpiScope` 取得所属包。接入时仍需处理同一类方法被多个实例调用及对象类型变化。见 `package-probe/run.log` 和 `package-identity/run.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 358 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 722

- [x] **包内类方法及继承。** 自动集合采样通过被监视对象的声明类型和实际类型找到相关类定义，登记方法及基类方法的语句回调。用 VCS 验证两个实例执行同一方法时分别记录各自的动态数组更新。数组化子模块 `child[0]` 绑定到具体模块实例，归档中保留该范围。
- [x] **子类替换及检查点。** 基类句柄换绑到派生对象后，波形在同一个 5 ns tick 记录 20、21、2、3、22，覆盖对象替换、虚方法及继承方法。恢复检查点再运行得到相同历史。VNC 从标准 `launch.json` 打开集合浏览器，自动采样、归档及重开工程后，五条记录顺序一致。
- [x] **跨模块调用的观测边界。** 独立 VCS 夹具从外部模块调用已绑定的包内方法，自动记录 4 ns 的 2、3。另一条外部进程在 6 ns 直接通过层次路径写入 31、32，本次自动采样没有收到这两次写入。外部赋值可以从 VPI 的语句文本还原，`vpiLhs` 返回空句柄。见 `crossing/through-writes.log` 和 `crossing-lhs/probe.log`。
- [ ] **覆盖边界。** 新运行时类型在采样范围内下一条可观测语句处绑定。对象赋给选定句柄之前的构造过程、多条变化之间缺少 VPI 观测点的写入、包级自由函数和 DPI 内部更新仍需核查。每个模块范围最多登记 64 个类定义，语句回调总上限沿用批次 721。

证据位于 `/tmp/ww-package-collection.S1yVqs`，见 `probe.log`、`focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 723

- [x] **跨模块层次写入。** 自动采样在 VCS 已展开的层次中定位指向选定集合的直接赋值，并在相关写入点登记观察。VCS 对动态索引的左值句柄重复了目标模块前缀，语句反编译则保留正确路径。VPI 未列出夹具中的自动 task，但从实际调用可取得它的语句体。见 `trace/detail.log` 和 `trace/task-rels.log`。
- [x] **同 tick 顺序、实例隔离与回放。** 真实 VCS 中外部 task 在 6 ns 对顶层对象写入 31、32，对 `child[0]` 提交两次 NBA，依次为 41、42。`child[1]` 无额外变化。检查点重跑得到相同序列。VNC 从标准 `launch.json` 自动采样，归档重开后逐条对照 31 和 32。
- [ ] **覆盖边界。** 跨模块识别覆盖可还原为完整层次路径的过程赋值、模块例程和可解析的 task 调用。真实 VCS 探针可沿赋值右侧表达式取得函数定义及其语句体，该入口及动态别名和 DPI 写入仍待接入。扫描以 100000 个层次和语句节点、16384 个候选写入点和 4096 个例程为上限，达到上限时会报告部分覆盖。见 `function-probe/probe.log`。

证据位于 `/tmp/ww-external-collection.3kQ79S`，见 `focused.log`、`cc-check.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 724

- [x] **沿表达式追踪外部函数写入。** 自动集合采样沿 VPI 操作数、调用参数和条件关系定位函数体。真实 VCS 在 7 ns 保留赋值右侧嵌套 `$signed` 调用产生的 71、72，在 8 ns 保留 task 实参中的函数对 `child[0]` 写入的 81、82，在 9 ns 保留 `if` 条件调用产生的 91、92。`child[1]` 未产生额外变化。
- [x] **检查点与归档。** 还原检查点后，测试逐条核对三个 tick 的写入顺序。VNC 从标准 `launch.json` 采集，重开归档后逐条对照 7 ns 的 71 和 72。见 `focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **覆盖边界。** 当前覆盖赋值右侧、函数及 task 参数和 VPI 可解析的条件表达式。选择器夹具中，VCS 将 `lookup[write_selector()]` 表示为变量，在 `vpiIndex` 关系上提供函数调用。选择器关系和动态别名仍待接入。DPI 探针用 `vpi_put_value` 写入 111、112，仿真读回 112，集合和元素的 `cbValueChange` 注册均返回空句柄。这种 C 函数内部写入仍需要独立观测入口。例程、语句及表达式遍历受现有扫描上限约束。见 `selector-probe/index.log` 和 `dpi-probe/probe.log`。

证据位于 `/tmp/ww-collection-expressions.Rpdsdm`。VPI 本地构建在 `-Wall -Wextra` 下无警告。见 `cc-check.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 725

- [x] **多维选择器及位切片。** 自动集合采样遍历 VPI 提供的多维 `vpiIndex` 迭代器，检查赋值两侧，并沿位切片的父对象、边界或基址查找调用。真实 VCS 在 10 ns 保留两个维度各自的函数写入，在 11 ns 保留左侧索引函数的写入，在 12 ns 保留位切片基址函数的写入。检查点重跑逐条匹配，未选中的同型子模块保持其原有事件序列。
- [x] **VCS 句柄与归档。** 两个数组下标函数由 `vpiIndex` 迭代器返回，单独查询 `vpiIndex` 得到空句柄。VCS 在此夹具用 `vpiPartSelect` 表示带 `+:` 的切片，并通过 `vpiLeftRange` 提供基址函数。VNC 以标准 `launch.json` 采集，重开归档逐条对照 12 ns 的 131、132。见 `probe/slice.log`、`focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **动态别名和 DPI。** 实参直接绑定集合元素的 `ref` 探针可写入同一 task 的两个调用点。VCS 未在 `vpiArgument` 中返回集合实参，但调用反编译文本保留了两个实际路径。写入语句运行时，`vpiLhs` 仍指向形参，`vpiActual` 返回空句柄。同 tick 中间值仍待接入。DPI 内部写入保留批次 724 记录的回调限制。见 `ref-probe/probe.log`。

证据位于 `/tmp/ww-collection-selectors.VKV8ep`。VPI 本地构建在 `-Wall -Wextra` 下无警告，见 `cc-check.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 726

- [x] **跨模块 `ref` 实参。** 自动集合采样从 VCS 的调用反编译文本读取层次路径，按 VPI 形参顺序识别可写入参数，并在例程的语句回调处采样。真实 VCS 对使用位置实参的 task 保留 13 ns 的 141、142，对同一 task 使用反序命名实参时在 `child[0]` 保留 14 ns 的 151、152。赋值表达式内的 `ref` 函数在 15 ns 保留 161、162。其他集合没有多余事件。
- [x] **检查点与桌面归档。** 检查点重跑逐条匹配上述事件。VNC 通过标准 `launch.json` 采集，重开归档后逐条对照 13 ns 的 141、142。见 `focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **传递绑定和 DPI。** 直接绑定依赖 VCS 可读取的调用文本。真实 VCS 探针把 `ref` 形参再传给内层 task 后，当前只采到槽末的 142 和 152，中间值仍待接入。DPI 内部写入保留批次 724 的回调限制。见 `probe/probe.log` 和 `forwarding-probe/capture.log`。

证据位于 `/tmp/ww-collection-ref.znc1Ts`。VPI 本地构建在 `-Wall -Wextra` 下无警告，见 `cc-check.log`。

VCS 将本例中的 `ref` 和 `inout` 都通过 `vpiInout` 报告。采样时读取实际集合元素。把夹具的 task 改为 `inout` 后，轨道只记录返回时复制回集合的 142、152。见 `inout-probe/capture.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 727

- [x] **跨例程转传 `ref`。** 自动集合采样按例程及形参追踪转传关系并在内层语句处采样，波形仍读取原集合路径。真实 VCS 覆盖两级 task 转传、形参改名、命名实参与位置实参混用，以及函数调用转传。13、14、15 ns 的每组两次写入都在检查点重跑后逐条一致。其他集合维持各自的事件序列。递归转传的独立 VCS 探针也保留了中间值。见 `focused.log` 和 `recursive-probe/capture.log`。
- [x] **桌面归档。** VNC 通过标准 `launch.json` 采集，重开归档后逐条对照经内层 task 写入的 13 ns 的 141、142。见 `desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **覆盖边界。** 转传跟踪依赖 VCS 能定位被调用例程并给出以形参为根的实参路径。无法解析的动态别名仍待核查。DPI 内部通过 VPI 写集合元素时，回调限制见批次 724。

证据位于 `/tmp/ww-collection-forwarding.tMng7X`。VPI 本地构建在 `-Wall -Wextra` 下无警告，见 `cc-check.log`。

DPI 导出的 HDL task 探针写入 111、112，VCS 在 HDL 侧读回 112。自动采样未发现该例程，`vpiTask` 迭代没有列出它。按完整路径查找则可取得 task 和语句句柄并登记回调，第二次进入语句时能读到 111。例程发现和采样接入仍待实现。见 `dpi-export-probe/capture.log`、`dpi-export-probe/native.log` 和 `dpi-export-probe/introspection/probe.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 359 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 728

- [x] **发现 DPI 导出的 HDL 例程。** VCS 的 `vpiTaskFunc` 迭代器同时提供普通和导出的 task、函数。本例的 `vpiTask` 与 `vpiFunction` 迭代器均为空。Workbench 使用组合关系发现所属模块例程，也把跨模块写入纳入现有扫描范围。见 `mixed/discover.log`。
- [x] **同 tick 写入与检查点。** 真实 VCS 夹具在 2 ns 两次调用导出的 task，跨模块集合按序收到 111、112。3 ns 两次调用导出的函数，例程所在模块的集合按序收到 211、212。两个轨道在检查点重跑后逐条一致。VNC 从标准 `launch.json` 采集并重开归档，2 ns 的两个事件均可见。见 `focused.log`、`desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **覆盖边界。** 单条跨模块赋值的导出 task 在本机 VCS 反向调试构建中只收到第一次语句回调，两次调用的最终值可在槽末观察。直接在 task 句柄上登记 `cbStmt` 返回空句柄。带独立检查语句的版本可收到两次赋值回调。C 代码直接写集合仍受批次 724 记录的限制。见 `cross-probe/task-callback.log`、`diagnostic/assignment-only.log` 和 `inspect.log`。

证据位于 `/tmp/ww-collection-dpi.YZNS0a`。VPI 本地构建在 `-Wall -Wextra` 下无警告，见 `cc-check.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 360 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 729

- [x] **C 侧立即写入采样。** VCS PLI 探针允许在 C 写入实际提交后采集当前启用的集合轨道。真实 VCS 夹具在同一 DPI 调用内对动态数组元素连续执行两次 `vpi_put_value(..., vpiNoDelay)`，4 ns 记录 121、122。检查点重跑逐条一致，导出的 HDL task 和函数仍保留各自的事件。见 `focused.log`。
- [x] **桌面归档。** VNC 通过标准 `launch.json` 采集，重开归档后逐条核对 4 ns 的 121、122。见 `desktop/verified.json` 和 `desktop/offline-ordered.png`。
- [ ] **覆盖边界。** 直接写入需要 C 侧在每次提交后调用探针。移除探针调用的对照夹具仍通过 HDL 末值校验，在线轨道在原始运行和检查点重跑均没有 4 ns 的事件。动态数组元素探针使用 `vpiInertialDelay`、`vpiTransportDelay` 和 `vpiPureTransportDelay` 时，本机 VCS 均返回错误，HDL 值未更新。其他延时提交入口及无法改动的 C 写入方仍待核查。见 `control.log` 和 `delayed-probe/modes.log`。

证据位于 `/tmp/ww-collection-c-write.VXcXuI`。VPI 本地构建在 `-Wall -Wextra` 下无警告，见 `cc-check.log`。

另一个 VCS 探针通过 `cbAfterDelay` 安排 C 回调，在回调内执行两次立即写入并逐次采样。原始运行和检查点重跑在 5 ns 都保留了 121、122，回调排入队列后的检查点也得到同样结果。见 `callback.log` 和 `callback-pending.log`。

集中回归使用本机改版 Vide 和真实 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 360 项，失败 0 项，跳过 413 项。见 `node.log` 和 `node.exit`。

### 长期对齐批次 730

- [x] **链接期捕获 C 侧立即写入。** 可选的 VCS 链接封装将 `vpi_put_value` 交给模拟器，并在成功的立即写入后采样当前启用的集合轨道。独立编译的静态归档只引用 VCS API。接入封装后，真实 VCS 检查点重跑逐条保留 4 ns 的 121、122。VNC 从标准 `launch.json` 采集，重开归档后也读到两个事件。见 `wrapped/archive-symbols.log` 和 `desktop/verified.json`。
- [x] **原写入失败诊断。** 对照探针尝试写入只读参数，原生及封装调用方都收到相同严重级别和空返回句柄。见 `diagnostics/baseline/native.log` 和 `diagnostics/wrapped/native.log`。
- [ ] **覆盖边界。** 该封装适用于由本次链接器重定向的调用。预先链接的 `.so` 对照夹具仍能写入，在线波形没有 4 ns 的事件。延时写入仍需可观测的实际提交点。见 `shared-control.log` 和 [GNU ld 的 `--wrap` 说明](https://sourceware.org/binutils/docs/ld/Options.html#index-_002d_002dwrap_003dsymbol)。

证据位于 `/tmp/ww-collection-link-wrap.4Zaiwm`。

集中回归通过 361 项，失败 0 项，跳过 413 项。原有 C 侧探针和链接封装的两条回放测试均通过。见 `node.log` 和 `node.exit`。

### 长期对齐批次 731

- [x] **预先链接的 Linux 共享库。** 可将 `native/vcs_vpi_write_export.c` 加入 VCS 的 `simv` 链接输入。测试共享库保留未定义的 `vpi_put_value` 动态符号，调用转至 `simv` 中的可选封装，由 VCS API 完成原写入。原始运行和检查点重跑在 4 ns 都按序捕获 121、122。VNC 用标准 `launch.json` 验证实时波形和重开的归档。见 `shared/writer-symbols.log`、`focused.log` 与 `desktop/verified.json`。
- [x] **原生错误与动态加载。** 写入只读参数的探针收到与原生对照一致的错误级别 3 和空句柄。仿真运行中通过 `dlopen` 加载的独立夹具，其写入符号也绑定到 `simv`。HDL 末值校验通过，原始运行和检查点重跑均捕获 4 ns 的 121、122。见 `diagnostics/native.log`、`late/bindings.log`、`late/native.log` 和 `late/focused.log`。
- [x] **单条赋值的 DPI 导出 task 增加调用帧采样。** VCS 探针在同一 tick 的第二次进入调用时读到第一次写入的 111。原生帧结束回调虽登记成功，在该夹具中没有交付，最终值由后续语句或槽末采样读取。打开帧采样后，实际采样日志表明 111 由第二次帧入口取得。对照构建在本次 UCLI 场景中也可经重复语句回调取得该值，批次 728 的独立语句回调探针仍记录了漏报。采用只有一条赋值的 task，原始与检查点重跑在 2 ns 都保留 111、112。VNC 重开归档验证相同序列。见 `single/native.log`、`callback-proof/raw.log`、`frame-control/raw.log`、`frame-fixed/focused.log` 与 `frame-desktop/desktop/verified.json`。
- [ ] **覆盖边界。** 共享库入口只观测动态解析到 `simv` 封装的立即写入。通过专用库句柄调用以及延时提交仍各需可观测的提交点。帧入口和槽末之间的多次写入仍取决于中间回调。

证据位于 `/tmp/ww-collection-shared.xa8cON`。本机 VCS T-2022.06-SP2 的标识符索引辅助进程在原生对照和可选封装的编译中均有崩溃记录，两个构建都生成了可执行的 `simv`。见 `shared/build.log` 及批次 730 的 `diagnostics/baseline/build.log`。

提交 `88044ba` 的集中回归使用本机改版 Vide 和 Verdi、VCS、Verilator、OpenTitan、Nova 夹具，通过 362 项，失败 0 项，跳过 413 项。加入帧入口采样后，重建受影响的 VCS 夹具，定向回归通过 9 项，失败 0 项，跳过 1 项。见 `node.log`、`node.exit`、`frame-matrix/focused.log` 和 `frame-fixed/cc-check.log`。

### 长期对齐批次 732

- [x] **失败追踪中按波形差异程度排名。** 对照本机 RDA 手册第 75 页。单条失败和分组报告的 `waveformRanking` 对已有传播证据的上游信号排序。物理时间模式统计到失败时刻为止的差异持续时间，同刻有序差异单独计数。普通按拍模式统计到选中差异为止的配对采样。报告包含两侧范围、分母和缺样信号。
- [x] **真实模拟器和原生波形对照。** 同一流水线的 VCS、Verilator 两次运行在 0–6 ns 范围内均得到 `data_i` 差异 5 ns、`stage` 差异 4 ns。按拍配对的两次采样中 `stage` 均有差异。Verdi T-2022.06-SP2 的 nCompare 在同一 VCS 录波和时间窗中报告相同的两段差异持续时间。
- [x] **OpenTitan 分组和桌面。** VS Code 在 VNC 上打开 258 条失败的仲裁器分组，显示两个 VCS 种子的排名。`selected_hart[0:0]` 两次均排在最前，各有 5 ns 差异，源变更仍关联到第 408 行。桌面需要带仿真工程接口的 VIDE。
- [ ] **原生排名及其它采样方式。** 本机 `autorca` 校验相同 OpenTitan DUTRCA 配置时仍无法签出 `VERDI-APEX-RT`，原生排名待对照。触发采样、条件门控和模拟采样的有效样本分母仍需实现。读取截断、时钟缺口和信号缺样均会在排名报告中显示。

证据位于 `/tmp/ww-rda-similarity.Os53NM`，见 `vcs/reports.jsonl`、`verilator/reports.jsonl`、`data_i.nce`、`stage.nce`、`desktop/desktop-ready.json`、`desktop/desktop.png` 和 `oracle.log`。

集中回归启用真实 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，使用重建后的 VCS 集合采样库，通过 366 项，失败 0 项，跳过 409 项。构建、类型检查和空白检查通过。见 `node.log` 和 `node.exit`。

### 长期对齐批次 733

- [x] **门控和采样分母。** 回归失败报告使用两侧同时使能的时段计算门控排名。分子在同一使能范围内累计，可排除比较差异区间中跨过的禁用间隔。普通按拍和单独配置的触发比较按实际通过稳定性检查且双方有值的样本数排名。模拟比较按配置的插值、采样网格和容差统计，分开报告有效样本和缺样。
- [x] **真实录波和桌面对照。** VCS 和 Verilator 的同一流水线在 0–6 ns 之内得出门控下 `stage` 差异 2 ns、时钟触发下 2 次有效样本均有差异。VNC 从失败分组入口显示两种排名。Verdi T-2022.06-SP2 的 nCompare 在 2、6 ns 报告相同的两个时钟触发差异，条件模式将 2–6 ns 输出为一个差异区间。Workbench 的门控排名统计同时使能的 2 ns。将 `data_i` 的建立时间设为 2 ns 后，排名报告列出 1 次有效差异和 1 次不稳定样本。真实 VCS 实数录波的独立采样测试比较 6 个网格样本，4 个超出容差，另外 5 个缺少线性插值端点。
- [x] **实数传播与失败报告。** 另一份真实 VCS 录波从 2 ns 的 `sampled` 差异追到 `drive`。后台和 VNC 桌面回归报告在 0–6 ns 内按保持插值比较 7 个样本，6 个超出容差。
- [ ] **覆盖边界。** 组合触发与条件、以及模拟信号的条件门控仍需测量有效样本。原生 DUTRCA 排名依赖批次 732 记录的许可证。

证据位于 `/tmp/ww-rda-checked-samples.B6foWk`，见 `vcs/reports.jsonl`、`verilator/reports.jsonl`、`native/gated.nce`、`native/triggered.nce`、`stability.json`、`analog/score.json`、`analog-flow/reports.jsonl`、`desktop/report.json` 和 `desktop/desktop.png`。

集中回归启用真实 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，通过 367 项，失败 0 项，跳过 409 项。构建、类型检查和空白检查通过。见 `node.log` 和 `node.exit`。实数桌面证据见 `desktop/analog-report.json` 和 `desktop/analog-desktop.png`。

### 长期对齐批次 734

- [x] **组合触发与条件的有效时间。** 排名从已有比较路径采集两侧均有值的实际比较时段。VCS 和 Verilator 的流水线录波用 1 ns 保持窗口与条件联合比较，`stage` 在两个有效窗口内均有差异，分母为 2 ns。VNC 从回归分组复现。Verdi T-2022.06-SP2 的 nCompare 将两次差异合并为 2–7 ns 报告区间，Workbench 排名使用实际窗口。相同夹具将建立和保持窗口都设为零时，原生报告无差异。
- [x] **条件门控的实数传播。** 比较工程支持把数字条件应用到实数采样网格。真实 VCS 从 2 ns 输出差异追到 1 ns 写入、门开启时仍保持的 `drive` 值。后台和 VNC 都在 0–6 ns 内比较了三个使能样本，三个均超出容差。定向测试另外覆盖禁用期间的缺样、线性插值、以及选区结束时的单点差异。
- [ ] **覆盖边界。** 依赖特殊重开、跨侧保持或补报的原生触发规则仍有未测量的比较路径。排名报告保留对应的未排名原因。原生 DUTRCA 排名对照仍依赖 `VERDI-APEX-RT`。

证据位于 `/tmp/ww-rda-combined-measures.OAxwSs`，见 `vcs/reports.jsonl`、`verilator/reports.jsonl`、`analog-flow/reports.jsonl`、`native/hold-1.nce`、`native/hold-0.nce`、`desktop/vcs.json`、`desktop/analog-flow.json` 和对应截图。

集中回归使用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，通过 367 项，失败 0 项，跳过 409 项。补齐工程读取和实数选区结束点后，重跑完整波形比较测试，通过 60 项，失败 0 项，跳过 14 项。构建、类型检查和空白检查通过。见 `node.log`、`node.exit` 和 `compare-final.log`。

### 长期对齐批次 735

- [x] **零周期条件排名。** 对实际执行的条件采样统计配对样本、差异、缺样和不稳定样本。首个带宽度的周期窗口按实际比较持续时间计分。排名复用上游比较的信号对顺序，保留读者的条件耗尽记录。定向测试覆盖从三对信号中选择一个排名项，以及读取原生风格的耗尽位置。
- [x] **真实录波、传播与桌面。** 同一新夹具用 VCS T-2022.06-SP2 和 Verilator 5.054 录波。零周期独立条件在 3 ns 选择差异并追到 1 ns 写入的 `drive`，实际有效采样一笔，值有差异。零周期和 1 ns 宽度的周期触发组合累计 2 ns 有效差异。VNC 的失败分组报告复现两条结果。
- [ ] **原生报告边界。** 同一 VCS 录波通过 Verdi nCompare 对照。独立条件在 3 ns 报告两条信号差异。混合周期规则的原生报告包含 6 ns 的参考侧锚点、3 ns 的候选侧锚点和两条 `533`，仍需对齐其跨侧取样和边界。原生 DUTRCA 排名对照继续受 `VERDI-APEX-RT` 许可证限制。

证据位于 `/tmp/ww-rda-zero-strobe.R2VGxf`，见 `fresh-vcs/reports-final.jsonl`、`fresh-verilator/reports-final.jsonl`、`fresh-vcs/independent.nce`、`fresh-vcs/aperture.nce`、`desktop/fresh-vcs.json` 和 `desktop/fresh-vcs.png`。

集中回归使用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具。固定构建复跑通过 367 项，失败 0 项，跳过 409 项。首轮在重建期间有一项 MCP 测试读到缺失模块，该项单独复验和集中复跑均通过。波形比较专项通过 60 项，失败 0 项，跳过 14 项。见 `node-final.log`、`mcp-retry.log` 和 `compare-final.log`。

### 长期对齐批次 736

- [x] **按实际候选取样筛选失败证据。** 零周期与周期条件联合规则的差异记录保留两侧区间和实际取样时间。回归失败诊断按候选实际取样时间设置边界，并按候选侧时间选择最早的差异。排名保留完整的触发配对上下文，只把截止时间内的候选采样纳入统计。
- [x] **真实跨侧取样与界面。** VCS T-2022.06-SP2 和 Verilator 5.054 均复现候选侧 3 ns 条件锚点、4 ns 实际取样。3 ns 失败没有可选差异。4 ns 和 6 ns 失败均选中同一条差异，并追到 1 ns 的上游驱动，计入一笔有效采样。VNC 的比较表同时显示 3 ns 锚点与 4 ns 取样。
- [ ] **原生报告边界。** 同一规则在 Verdi nCompare 中输出参考侧 0–8 ns、候选侧 3 ns 的差异，以及参考侧 0–8 ns 的 `533`。现有 `.nce` 只给出本例的报告锚点。独立执行时可从实际触发计划取得 4 ns 的瞬间。批次 735 的另一组跨侧保持规则仍待对齐，原生 DUTRCA 排名仍需许可证。

证据位于 `/tmp/ww-rda-sample-cutoff.cmA3Ya`，见 `fresh-vcs/reports.jsonl`、`fresh-verilator/reports.jsonl`、两侧的 `comparison.jsonl`、`native/cross-side.nce`、`desktop/row.txt` 和 `desktop/comparison.png`。

集中回归使用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，通过 367 项，失败 0 项，跳过 409 项。波形比较专项通过 60 项，失败 0 项，跳过 14 项。构建、类型检查和空白检查通过。见 `node.log`、`node.exit` 和 `compare-final.log`。

### 长期对齐批次 737

- [x] **混合周期规则的原生差异追踪。** Verdi T-2022.06-SP2 nCompare 对零周期条件与带宽度的周期触发组合可产生依赖信号对顺序的 `510` 记录。独立重放某一声明无法复现原始记录时，Workbench 保留前序信号对重放。上游对已在同一原生报告中以相同设置比较过时，复用原始结果，避免重复注册该对引入额外记录。追踪保留原生两侧的锚点、原生区间端和各信号对的 `533` 条件耗尽时段。
- [x] **真实 VCS 波形的原生重放。** 使用 VCS T-2022.06-SP2 的录波和 KDB 对照二对及三对规则、单比特及四比特信号。`sampled` 的参考侧锚点为 6 ns，候选侧为 3 ns。Workbench 追到候选侧 1 ns 写入、在 3 ns 保持的 `drive`，并保留参考侧 6–8 ns 的 `533`。原生行的覆盖结论仍受两侧时序证据的完整性约束。
- [x] **桌面追踪。** 在 VNC 用绑定两个 VCS 工程的比较文件打开同一原生规则。从 `sampled` 的差异行启动追踪，候选列表显示 `drive → sampled`、两侧原生时刻以及时序覆盖有限的状态。
- [ ] **独立执行对齐。** 将时间窗口、正周期长度、宽度和信号对顺序组成 48 条原生规则。以两侧物理起止位置和 `533` 记录作联合判据，独立比较引擎在该矩阵中匹配 0 条。另检查双方各自持有零周期和门控的八条组合。对本夹具，门控在正周期侧时 nCompare 报告零周期侧从选区开始耗尽。交换参考侧和候选侧会改变原生差异条数。跨侧保持、先后信号对及耗尽处理仍需补齐。

证据位于 `/tmp/ww-rda-aperture.nwaHYZ`，见 `matrix-before.log`、`matrix-summary.txt`、`side-sweep/summary.txt`、`native-trace-before.jsonl`、`native-source-final.jsonl`、`packed/rule.nce`、`triple/gate-sampled-drive/rule.nce` 和 `desktop/trace.png`。

集中回归启用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，通过 368 项，失败 0 项，跳过 409 项。新增的五条原生追踪对照均通过。构建、类型检查和空白检查通过。见 `node.log` 和 `node.exit`。

### 长期对齐批次 738

- [x] **正周期一侧独自声明门控。** `.ncr` 导入和工程回存保留门控的声明侧及表达式波形来源。零周期侧保持选区起点的值。正周期侧在首个周期窗口与有效门控的交集处取样，报告以门控开启为锚点，宽度取交集持续时间。两侧各自检查稳定性；后续有效窗口会为判定存在差异或稳定性违例的信号对记录零周期侧 `533`。
- [x] **录波和原生报告对照。** 52 条门控与信号变化矩阵、20 条更宽的周期窗口规则、48 条真实 VCS 与 Verilator 录波规则均匹配 Verdi T-2022.06-SP2 nCompare 的两侧差异区间和值、稳定性记录和 `533`。真实录波规则覆盖两侧互换、两种选区起点和 −1、0、+1 ns 时移。VNC 直接打开 `.ncr`，对 `sampled` 同时显示候选侧 3 ns 门控锚点及 4 ns 实际取样。
- [ ] **零周期一侧持有门控。** 批次 737 的 48 条规则仍需对齐跨侧锚点和前后信号对的耗尽行为。该组使用零周期一侧声明门控，其中的实际取样机制与本批不同。

- [x] **有序模式基础对照。** 28 条启用 `-glitch T` 的规则在同源 VCD 和转录 FSDB 上匹配。该矩阵每个信号在同一 tick 至多变化一次。正周期侧门控的同 tick 多次变化需用保留事件顺序的原生 FSDB 补验。

证据位于 `/tmp/ww-periodic-side-738`，见 `compare-preview.log`、`extra/compare-preview.log`、`real/compare-preview.log`、`ordered/ordered-vcd.log`、`desktop/row.txt` 和 `desktop/comparison.png`。

集中回归覆盖首个周期窗口的取样和耗尽修正，启用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，369 项通过，0 项失败，409 项跳过。补齐正周期侧窗口内稳定性检查后，重跑波形比较专项和全部新规则矩阵。构建、类型检查和空白检查通过。见 `node.log`、`node.exit` 和 `unit-final.log`。

### 长期对齐批次 739

- [x] **门控在零周期一侧的跨侧取样。** 零周期侧的门控开启与正周期侧的周期窗口按各自出现次序配对，即使它们在物理时间上没有重叠。差异行保留每侧自己的取样时刻及区间。首个信号对保留实际门控关闭时刻，后续对沿用原生带符号区间。周期窗口内的变化会生成 `532` 并跳过该样本。末个已配对窗口有差异或稳定性违例，且还存在未配对窗口时，生成 `533`。
- [x] **真实录波和桌面。** 批次 737 的 48 条 VCS 规则及同样 48 条 Verilator 波形规则匹配 Verdi T-2022.06-SP2 nCompare 的值差异、`532` 和 `533` 记录内容。VCS 的全部值差异行顺序也一致。Workbench 对同一时刻的 `533` 按信号对声明顺序显示，原生报告在 28 条规则中使用反序。VNC 打开 VCS VCD 的 `.ncr` 后显示参考侧 6 ns、候选侧 4 ns 的差异、参考侧的负宽度和两条 6 ns 耗尽记录。
- [x] **选区内持续开启。** 对照 16 条规则，覆盖选区起点变化、开启早于选区和选区终点变化。首对信号会检查完整的零周期门控区间，有效记录均匹配原生结果。
- [ ] **跨波形门控和原生有序数据。** 52 条扩展规则匹配 50 条。两条以对侧波形驱动门控且把门控信号本身纳入比较的规则仍缺零周期侧 `532`，其中一条还多报首个值差异。VCS `+fsdb+delta` 和 `+fsdb+sequential` 的 32 条原生对照匹配 20 条。剩余差异包括周期开启处短脉冲误报、零周期侧稳定性及后续窗口的持续值报告边界。

证据位于 `/tmp/ww-zero-side-739`，见 `base/compare-final.log`、`base/order.log`、`verilator/compare-final.log`、`held-edge/compare-final.log`、`compare-final.log`、`ordered-positions/compare.log` 和 `desktop/comparison.png`。

集中回归启用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，369 项通过，0 项失败，409 项跳过。波形比较专项 61 项通过。正周期侧门控的 48 条真实录波规则复跑全部匹配。构建、类型检查和空白检查通过。见 `node.log`、`node.exit`、`unit-final.log` 和 `periodic-side-recheck.log`。

### 长期对齐批次 740

- [x] **原生有序混合周期比较。** 窗口起点的配对取样使用同刻最后记录的值，并在有序报告中保留对应变化序号。正周期窗口内部的有序脉冲仍生成稳定性违例。零周期一侧声明门控时，首个信号对在门控开启时回到原值的同刻脉冲按照 `532` 报告。前序窗口没有差异证据时，后续信号对可以沿用仍由同一变化保持的原差异。
- [x] **真实录波和两种读取路径。** 两种门控归属各 32 条规则，以及最小短脉冲的两条规则，均匹配 Verdi T-2022.06-SP2 的值差异、稳定性和耗尽记录内容。夹具由 VCS 以 `+fsdb+delta` 与 `+fsdb+sequential` 录制。Verdi SDK 和独立 FSDB 读者分别复跑通过。批次 739 的 48 条 VCS、48 条 Verilator 和 16 条连续开启规则均复跑匹配。
- [x] **桌面。** VNC 上的独立比较用原始 VCS FSDB 显示持续值差异和发生在 6 ns 的零周期门控脉冲稳定性违例。
- [x] **跨波形门控及报告顺序。** 首个信号对在零周期门控窗口内的变化按对应门控窗口检查，`532` 保留原生选区范围。补齐后，52 条扩展规则和重新组合信号顺序的 24 条规则全部匹配。单个比较组内同一时刻的 `533` 按原生反序显示。原先 48 条 VCS 规则按记录排列逐条对照也全部匹配。

证据位于 `/tmp/ww-order740`，见 `zero-done.log`、`periodic-done.log`、`pulse-done.log`、`cross-done.log`、`extended-done.log`、`order-final.log`、`independent-ordered-positions-done.log`、`independent-periodic-owner-done.log`、`independent-pulses-done.log` 和 `desktop/comparison.png`。

有序取样修正之后的集中回归包含 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，369 项通过，0 项失败，409 项跳过。进一步修复跨侧稳定性和 `533` 顺序后，复跑规则矩阵及波形比较专项，专项 61 项通过，0 项失败。构建、类型检查和空白检查通过。见 `node.log`、`node.exit` 和 `unit-final.log`。

### 长期对齐批次 741

- [x] **回归诊断接入 Verdi 规则和报告。** 清单中的 `comparison` 接受 `.ncr` 和 `.nce`。原生文件中的两份波形必须与对应运行一致。组合触发的实际取样从原生重放及 Workbench 重放共同验证，匹配要求覆盖信号对、两侧时间和值以及原生设置。有重复记录、原规则缺失或核验结果不一致时，报告保留取样覆盖缺口。
- [x] **按取样时刻选择差异。** 同一份 VCS FSDB 上，`.ncr` 与 `.nce` 均保留 3 ns 候选锚点，以核验过的 4 ns 取样选择失败证据，并追到 1 ns 写入的 `drive`。VNC 的分组诊断复现两个入口。Verilator 录波上的原规则在 3 ns 失败前没有差异，在 4 ns 失败处找到同一证据并计入一笔有效采样。普通 VCS 双侧 `.nce` 从 6 ns 的 `q` 追至 `data_i`，保留可测的物理时间排名。
- [ ] **原生组合触发的排名。** 原生报告组合触发的排名仍缺少已核验的完整采样分母，报告显示 `nativeSamplingPlanUnavailable`。本机 Verdi DUTRCA 排名的许可证边界沿用批次 732。

证据位于 `/tmp/ww-rda-native-741`，见 `before.jsonl`、`focus.log`、`additional/results.jsonl`、`additional/plain-result.jsonl`、`changed-result.jsonl`、`desktop/report.json` 和 `desktop/report.png`。

集中回归启用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，370 项通过，0 项失败，409 项跳过。新增回归覆盖两种原生入口、缺失原始规则及波形绑定错误。构建、类型检查和空白检查通过。见 `node.log` 和 `node.exit`。

### 长期对齐批次 742

- [x] **核验组合触发的上游排名。** 单组选区内，独立比较保留原生重放所用规则和信号对顺序。只有目标信号对的值差异、稳定性和条件耗尽记录均与原生重放一致，才使用测得的分母。统计按参考侧起点和候选侧失败时间截取，触发配对仍使用完整选区。
- [x] **真实 VCS 和桌面。** 三种信号对顺序分别从 `.ncr` 和 `.nce` 进入失败分组诊断。6 ns 截止时六组结果都报告 `drive` 的两笔配对样本中有一笔差异。VNC 上两个入口在 4 ns 截止时均报告一笔配对样本和一笔差异。
- [ ] **排名覆盖边界。** 多窗口规则的上游信号保留 `nativeSamplingPlanUnavailable`。原生 Verdi DUTRCA 排名对照仍受 `VERDI-APEX-RT` 许可限制。

证据位于 `/tmp/ww-rank-742`，见 `paired.jsonl`、`unsupported.jsonl`、`desktop/report.json`、`desktop/report.png`、`focus.log`、`build-final.log` 和 `typecheck-final.log`。

集中回归启用 Verdi、VCS、Verilator、OpenTitan 和 Nova 夹具，370 项通过，0 项失败，409 项跳过。见同目录的 `node.log` 和 `node.exit`。

### 长期对齐批次 743

- [x] **跨时间窗口的上游排名。** 按本机《Verdi and Siloti Command Reference Manual》第 1977 页的 `cmpSetCmpOption -time` 保留多个选区。独立重放保持原生规则及信号对声明顺序，按信号对汇总已核验的有效取样，并在 `waveformRanking.coverage.windows` 显示两侧窗口。多组设置沿用各自的信号对索引。回归诊断用核验过的取样记录归属差异窗口。
- [x] **Verdi、VCS 和 Verilator 对照。** 真实 VCS FSDB 与 Verilator VCD 转出的 FSDB 各验证 20 次诊断，覆盖两种输入、两个失败截止时间、相邻窗口、有间隔窗口和分组设置。第二个窗口有有效样本时，`drive` 从 4 ns 截止的 1/1 变为 6 ns 截止的 2/2。第二个窗口条件耗尽时维持 1/1。另一份需要保留前序声明的 VCS 规则从 `.ncr` 和 `.nce` 均给出 1/2。
- [x] **VS Code 桌面。** 在 VNC 上用 Wave Workbench 和 VIDE 打开同一失败组。`.ncr` 和 `.nce` 两个入口均定位到 4 ns 的实际取样，排名记录两个窗口以及 `drive` 的 1/1。
- [ ] **剩余排名边界。** 单个信号对同时产生有效点样本和有效持续时间时，报告 `mixedNativeSampleMeasures`，等待定义两种计量的排名关系。存在多条同名配对而无法唯一绑定目标时，保留重放证据缺口。原生 Verdi DUTRCA 排名仍依赖 `VERDI-APEX-RT`。

证据位于 `/tmp/ww-rank-743`，见两个模拟器目录的 `results.jsonl`、`prefix/results.jsonl`、原生规则及 `.nce` 报告、`desktop/report.json` 和 `desktop/report.png`。两个排名定向测试通过，波形比较专项 61 项通过、14 项按夹具跳过。构建、类型检查和空白检查通过。

### 长期对齐批次 744

- [x] **按比较组绑定重复信号对。** 本机《Verdi and Siloti Command Reference Manual》第 1986–1987 页规定 `cmpSetSignalPair` 使用声明时的比较选项及触发器。Workbench 保留声明所属的比较组，在完整规则中重放触发顺序，再用选中组的信号索引和原生记录校验排名。原规则已经比较过的上游对与追踪期间追加的上游对都能确定所属组。
- [x] **原生录波和桌面。** VCS FSDB 和 Verilator VCD 转出的 FSDB 分别验证三种同名信号对规则。复用原规则、追加信号对和另一组设置时移的情形，从 `.ncr` 和 `.nce` 入口均报告 `drive` 有 2 笔有效采样，其中 1 笔差异。VNC 中的失败组报告也复现两个入口。
- [x] **失败取样绑定。** VCS 规则在普通比较和零周期条件比较中，对 `sampled` 产生两条区间和值完全相同的原生差异。重放按触发类型限制候选，两个入口均恢复 3 ns 的已核验取样。OpenTitan 和 Nova 的同类试验也产生两条同区间差异，其非零宽度窗口的独立报告仍缺少实际取样字段，分组诊断各保留一条未核验记录。
- [ ] **重复声明与混合计量边界。** 同一设置下的重复声明可生成无法归属到单次声明的相同原生记录。本批对照保留 `nativeSamplingReplayMismatch`。混合点样本和持续时间，以及原生 DUTRCA 排名许可证边界仍待核查。

证据位于 `/tmp/ww-rank-744`，见 `vcs/before.jsonl` 的前两条、`vcs/results.jsonl`、`verilator/results.jsonl`、`desktop/report.json`、`desktop/report.png`、`seed/before.jsonl`、`seed/after.jsonl` 和 `soc/` 下的对照。构建、类型检查和空白检查通过。

集中回归覆盖分组排名、多窗口、OpenTitan 和 Nova 夹具，363 项通过、0 项失败、418 项跳过。随后加入取样绑定修正，新增定向回归通过，发布构建通过。见 `node.log`、`node.exit`、`seed/focus.log` 和 `build-release.log`。

### 长期对齐批次 745

- [x] **带宽度触发窗口的取样证据。** 参照本机《Verdi and Siloti Command Reference Manual》第 1979–1980 页，比较窗口内第一次实际观察到差异时保留两侧各自的物理时间。有序同刻差异也保留取样时间。仅为复现原生区间而补出的报告行保留取样缺口。
- [x] **整条总线的原生绑定。** `.nce` 可以用完整位范围报告规则中未显式切片的信号。Workbench 检查两侧录波中的位宽和切片范围，再把报告与独立重放的实际取样关联。OpenTitan 在 370 ns 追到 `selected_hart`，Nova 在 65 ns 追到 `arbiter_output`。单组规则和附带同名普通比较的规则均验证了 `.ncr` 和 `.nce` 入口。VNC 复现 OpenTitan 的两个入口。
- [x] **时移和录波对照。** 待测侧时移 1 ns 时，OpenTitan 保留参考侧 370 ns 和候选侧 369 ns，Nova 保留参考侧 65 ns 和候选侧 64 ns。单使能规则在 VCS 和 Verilator 录波上均由两个入口核验了 3 ns 的取样。
- [ ] **持续时间排名与后续窗口。** 本批补齐时间证据，持续时间排名仍需完整分母。OpenTitan 时移规则另有一条 390 ns 原生差异，独立重放缺这条记录，因此诊断保留一条未核验取样。VCS 和 Verilator 的另一条跨两段使能、数据发生变化的规则仍需要原生比较。

证据位于 `/tmp/ww-rank-745`，见 `single/`、`soc/`、`shifted/`、`one-enable/`、`recordings/` 以及 `desktop/report.json` 和 `desktop/report.png`。波形比较专项 61 项通过、14 项按夹具跳过，OpenTitan 与 Nova 的带宽度取样定向回归通过。构建、类型检查和空白检查通过。

集中回归覆盖原生比较、跨窗口分组排名及 OpenTitan 和 Nova 夹具，367 项通过、0 项失败、416 项按夹具跳过。见 `node.log` 和 `node.exit`。

### 长期对齐批次 746

- [x] **复现跨选区的原生值。** OpenTitan 23 条原生规则覆盖不同时移和选区终点。另以两份最小录波对照 48 条未来变化规则和 39 条周期相位规则。原规则的差异以参考侧 390 ns、候选侧 389 ns 为锚点，候选侧录波在锚点持有 `00`，到选区外的 455 ns 才变为报告中的 `10`。删去候选侧这次变化，正时移的 390 ns 记录消失。负时移的对照则可在参考侧观察到同类现象。
- [x] **保留报告和录波两类时间。** 回归诊断在 `coverage.nativeOutOfWindowValues` 显示报告锚点、彼时的波形值、选区终点和下一次实际变化。直接选中该原生差异追踪时，受影响的一侧显示证据缺口。369 ns 的已核验差异仍用于定位 OpenTitan 失败。
- [ ] **独立比较的原生提前取值。** 不同相位和两侧变化次序会改变原生记录。独立比较尚未复现这类提前取值，诊断保留该行及其未核验状态。持续时间排名仍需完整分母。

证据位于 `/tmp/ww-rank-746`，见 `before.jsonl`、`reduced/report.log`、`phase/report.log`、`evidence.jsonl` 和原生 `.nce` 报告。OpenTitan 定向回归通过。VNC 的 `.ncr` 和 `.nce` 分组报告均保留了选区外证据，见 `desktop/report.json` 和 `desktop/report.png`。构建、类型检查和空白检查通过，波形比较专项 61 项通过、14 项按夹具跳过。

### 长期对齐批次 747

- [x] **核验持续时间分母。** 重放原生周期条件规则，合计候选侧失败时刻以前实际比较的时间。各相关选区都必须有完整的比较时段记录。差异行核对两侧锚点、值和截止时刻以前的区间，稳定性与耗尽记录也逐条核对。
- [x] **真实录波与桌面。** OpenTitan `.ncr` 和 `.nce` 在 373 ns 截止均给出 `selected_hart` 共比较 8 ns、其中 3 ns 有差异，VNC 分组报告复现。Nova 在 68 ns 截止，两条上游总线各比较 3 ns、各有 3 ns 差异。把 Nova 候选侧时移 1 ns 后，两条总线各比较 4 ns、各有 4 ns 差异。
- [ ] **覆盖边界。** OpenTitan 时移对照中 `selected_valid` 可核验 1 ns 差异及 20 ns 分母。两条请求有效总线的重放记录仍不一致，保留 `nativeSamplingReplayMismatch`。特殊重开、缺少比较时段记录和原生 DUTRCA 排名仍需核查。

证据位于 `/tmp/ww-rank-747`，见 `clipped/`、`controls/`、`opentitan-upstream/`、`desktop/report.json` 和 `desktop/report.png`。原生排名定向回归通过，波形比较专项 61 项通过、14 项按夹具跳过。构建、类型检查和空白检查通过。

### 长期对齐批次 748

- [x] **按实际窗口核验差异尾部。** OpenTitan 候选侧时移 1 ns 时，两条请求有效总线在候选侧 379 ns 报告相同取值。Workbench 区间止于 394 ns 的最后一个有效窗口，Verdi 区间延伸到 399 ns。持续时间排名保留差异起点和值，并以已记录的比较窗口核验区间终点。
- [x] **真实录波对照。** 在候选侧 398 ns 截止，两条请求有效总线均比较 20 ns，其中 11 ns 有差异。`selected_valid` 比较 20 ns，其中 1 ns 有差异。`.ncr` 和 `.nce` 入口一致。Nova 时移对照的两条总线各比较 4 ns，均保留 4 ns 差异。
- [ ] **提前取值的独立重放。** OpenTitan 比较输出信号自身的 389 ns 候选锚点仍对应一条选区外的取值，保留未核验状态，详见批次 746。

证据位于 `/tmp/ww-rank-748`，见 `before.jsonl`、两条请求有效总线的原生 `.nce` 和 `controls/`。VNC 分组报告复现两个入口，见 `desktop/report.json` 和 `desktop/report.png`。新旧排名定向回归共 3 项通过。构建、类型检查和空白检查通过。波形比较专项 61 项通过，14 项按夹具跳过。

### 长期对齐批次 749

- [x] **独立重放原生提前取值。** 对齐持续使能、等周期和正宽度的稳定值比较。两侧各有至多一次返回原值的脉冲时，验证先后变化、后续周期和选区外下一次变化后，生成带录波来源的差异。Workbench 与 Verdi T-2022.06-SP2 的 110 条规则逐行匹配两侧物理起止时间和值，其中包括真实 OpenTitan 录波上的 23 条规则，以及对照脉冲、正负时移和相位的 87 条规则。
- [x] **诊断和查看器保留实际录波时间。** OpenTitan 正时移差异的候选侧报告锚点为 389 ns，锚点值为 `00`，报告值 `10` 的实际变化时刻为 455 ns。负时移用例将参考侧 390 ns 的锚点与 455 ns 的变化分开保存。差异表和文本导出均显示证据，回归仍使用已核验的 369 ns 差异。
- [ ] **范围。** 已验证的提前取值分支覆盖连续使能和单次返回脉冲。多段使能、同刻有序变化和非对称周期的提前取值仍待对照。

证据位于 `/tmp/ww-rank-749`，见 `check.log`、`release.jsonl`、`focus.log`、`text-result.jsonl`、`desktop/row.txt` 和 `desktop/report.png`。OpenTitan 定向测试和 61 项波形比较测试通过。构建、类型检查和空白检查通过。

### 长期对齐批次 750

- [x] **原生有序录波的提前取值。** 真实 VCS 使用 `+fsdb+delta` 和 `+fsdb+sequential` 录波。有效窗口内仍比较同刻有序变化。对于同一 tick 内各阶段持续不等的值，Verdi 以持续区间覆盖该差异。提前取值用选区外录波的槽末值，原始锚点与记录时间分开保存。
- [x] **正负时移和无时移对照。** 45 条原生有序规则覆盖双方均有脉冲、一侧保持、没有后续变化、选区内同刻变化和选区外同刻变化。Workbench 对照 45 条全部匹配。VNC 比较表显示候选侧 389 ns 的锚点和 455 ns 的实际变化。
- [ ] **不等周期。** 27 条规则和 11 组周期组合显示，不等周期时原生 `533` 会随较短周期所在侧切换，但值差异的窗口、锚点和终点也随两侧周期改变。独立实现仍待对齐。

证据位于 `/tmp/ww-rank-750`，见 `vcs/` 的真实录波、`ordered-vcs/check-before.log`、`ordered-vcs/check-final.log`、`focus.log` 和 `desktop/report.png`。批次 749 的 110 条稳定值规则复跑全部匹配，见 `check-stable.log`。新增定向回归通过，构建、类型检查和空白检查通过。波形比较专项 61 项通过，14 项按夹具跳过。

### 长期对齐批次 751

- [x] **不等周期的独立比较。** 本机《Verdi and Siloti Command Reference Manual》第 1979–1980 页允许两侧分别声明触发器。持续使能、零延迟、正宽度时，按参考侧窗口配对，跳过已结束的候选侧窗口。两侧周期采样次数不同时，`533` 归属次数较少的一侧，从该侧实际门控开启时刻记到该侧选区终点。多选区对照确认首条耗尽记录终止当前信号对的比较。
- [x] **短脉冲与提前取值。** 两侧各有至多一次返回原值的脉冲时，支持稳定值窗口比较。在已核验的周期与终点关系下复现提前取值，并分开保存报告锚点和录波变化时间。等周期且持续使能的稳定值比较，在公共选区终点恰为两侧采样点时，持续差异延伸到该采样点。
- [x] **真实录波与桌面。** VCS 原生 FSDB 18 条规则、Verilator VCD 转换 FSDB 18 条规则逐条匹配 Verdi，包括误差时间、值和 `533`。VNC 比较表显示候选侧 389 ns 的锚点和 455 ns 的实际变化。上批 45 条 VCS 有序规则及 110 条稳定值规则复跑匹配。
- [ ] **剩余边界。** 不等周期的延迟、反复或持续变化、多段使能、有序变化和部分提前取值尾部仍需对齐。原生可报告负区间，实测 12 ns 对 10 ns、选区止于 396–399 ns 时，396 ns 的原生差异宽度为 −1 ns。OpenTitan、Nova 和交换信号对顺序的对照还显示，多条信号对共用触发设置时，启用区间的起点和 `533` 侧别受比较顺序影响。独立比较保留已核验的值差异，并将共用触发设置的耗尽记录标为待核验。OpenTitan 和 Nova 的原有持续时间排名通过两种报告入口复测。

694 条合成规则中，377 条完整匹配原生报告，236 条返回部分结果并标明差距，81 条仍需原生引擎。在 Workbench 返回报告的 613 条规则中，所有 `533` 的有无、侧别和区间均匹配。

证据位于 `/tmp/ww-rank-751`，见 `native.jsonl`、`extra/results.jsonl`、`check-finalized.log`、`real/check-finalized.log`、`check-stable.log`、`check-ordered.log`、`soc/shared.jsonl`、`soc-focus.log`、`self-gate/probe.log`、`desktop/report.png` 和 `unit-shared.log`。构建、类型检查和空白检查通过，波形比较专项 62 项通过，14 项按夹具跳过。

### 长期对齐批次 752

- [x] **多信号对共用不等周期条件。** 按原生顺序优先处理时移较大的比较组，报告仍保留规则声明中的信号对编号。后续信号对沿用已耗尽的条件时，`533` 锚定到该侧的选区起点。前一个信号对用到选区外待取值时，同一时移设置中的后续对可能无需另报 `533`，其他时移设置可保留参考侧的耗尽记录。按原生规则排列相同时间的 `533`。
- [x] **门控在选区外关闭。** 对照两侧均关闭、仅一侧关闭和门控位于录波中途开启。在已核验的条件下，双方关闭保留选区内值差异，仅一侧关闭则在该侧报告耗尽。真实 OpenTitan 有两侧在选区外关闭的复现，Nova 有保留开启记录和跨时移设置的复现。
- [ ] **剩余边界。** 选区与门控实际开启重合时，部分原生差异带负区间。双侧选区外重新开启、部分持续变化和更短候选周期下的提前取值仍需独立重放。遇到这些形态时，报告保留缺口及可以核验的记录。

506 条规则对照中，471 条逐行匹配，35 条有明确的未对齐诊断。VCS 和 Verilator 各 18 条全部匹配，OpenTitan 10/18，Nova 15/18。上批的 694 条比较对照核验结果一致，110 条稳定值规则和 45 条有序规则全部复跑匹配。OpenTitan 和 Nova 持续时间排名定向测试通过。构建和类型检查通过，波形比较专项 62 项通过，14 项按夹具跳过。

证据位于 `/tmp/ww-rank-752`，见 `check-release.log`、`check-prior.log`、`unit-release.log`、`mcp-release.log`，以及各原生规则目录中的 `.ncr`、`.nce` 报告。

### 长期对齐批次 753

- [x] **候选侧周期较短时的提前取值。** 对齐候选采样窗口已经结束、下一次候选窗口开启、参考侧继续采样和一次恢复窗口等情况。报告保留原生有符号的时间区间，包括 Nova 中 96 ns 到 95 ns 的差异，并保留选区外值的录波时刻。下一次参考采样越过已关闭的候选窗口时，后续信号对仍可报告 `533`。
- [x] **持续差异。** 在核验过的脉冲与保持态组合中，复现 OpenTitan 差异经过两个采样窗口后的收尾。保持值与选区外提前取值分别保留对应证据。对这些延伸区间继续使用原生报告的取样核验要求。
- [ ] **剩余边界。** 脉冲返回时刻错开、只有一侧在选区外变化、双方均无后续数据变化、门控重新开启及原始开启边界的部分负区间仍待对齐。

真实 Nova 180 条终点扫描和 OpenTitan 60 条终点扫描全部匹配。144 条合成规则中 72 条匹配，72 条保留未对齐诊断。上一批 506 条规则复跑中，真实 OpenTitan 和 Nova 各 18 条全部匹配。更早的 694 条对照中新增 28 条完整匹配，原有匹配均保留。构建和类型检查通过，波形比较专项 62 项通过，14 项按夹具跳过。

证据位于 `/tmp/ww-rank-753`，见 `check-final.log`、`check-final-prior.log`、`check-751.log`、`unit-final.log` 和 `cases/` 下的原生报告。

### 长期对齐批次 754

- [x] **错开的变化。** 持续差异的脉冲返回和另一侧值变化可以分开发生。根据原生结果，时移的一侧是否达到第二次采样开启，会改变最后一个差异区间的终点。下一对信号在同一选区沿用该比较状态。
- [x] **缺少后续变化。** 只有单侧在选区外变化或两侧保持到录波末尾时，支持持续差异经过候选窗口关闭、再进入后续参考窗口的情况。保留原生有符号区间以及波形中可核验的取样时间。
- [ ] **剩余边界。** 本次 `10 ns / 8 ns` 的保持态扫描、门控重新开启和选区原始开启边界仍需对齐，不完整报告保留对应诊断。

864 条原生规则中，648 条与 Workbench 逐行匹配。其余 216 条均为 `10 ns / 8 ns` 用例。批次 753 的 384 条规则复跑全部匹配，其中包含 180 条 Nova 和 60 条 OpenTitan。批次 752 的 506 条规则复跑保留原结果，VCS、Verilator、OpenTitan 和 Nova 各 18 条通过。构建和类型检查通过，波形比较专项 62 项通过。

对照证据位于 `/tmp/ww-rank-754`，见 `check-final.log`、`check-prior.log`、`check-shared.log`、`unit-final.log` 及 `cases/` 下的原生报告。

### 长期对齐批次 755

- [x] **保持态跨越候选侧采样空隙。** 初次恢复落入候选侧有效窗口时，持续差异可继续按参考侧和候选侧各两个采样窗口推进。保留后续窗口的有符号区间和实际取样时刻，根据候选侧是否已经推进决定是否为下一对信号补报 `533`。上一批的 `10 ns / 8 ns` 差距全部消除，新增扫查也覆盖 `10 ns / 9 ns`。
- [ ] **剩余边界。** 当候选侧第二个窗口在参考侧第二个窗口开启之前就已经关闭，保持态仍需对齐。本次 `10 ns / 7 ns` 和 `12 ns / 8 ns` 的对应规则保留不完整诊断。门控重新开启和选区与原始开启重合的差距仍见批次 754。

1968 条新对照中，984 条逐行匹配，其余 984 条来自两组尚待核查的周期组合。批次 754 的 864 条全部匹配，批次 753 的 384 条全部匹配，批次 752 的 506 条复跑保留原结果。VCS、Verilator、OpenTitan 和 Nova 各 18 条共享触发器对照全部匹配。构建、类型检查和波形比较专项 62 项通过。

对照证据位于 `/tmp/ww-rank-755`，见 `check-final.log`、`check-remainder.log`、`check-final-prior.log`、`check-soc.log`、`check-shared.log` 和 `unit-final.log`。

### 长期对齐批次 756

- [x] 候选侧第二个窗口提前关闭时，持续差异可在后续窗口恢复。返回过晚时跳过该参考窗口。恢复后的差异保留原生有符号区间及实际取样时刻。
- [x] 选区结束于恢复之前时，受到相同触发条件约束的信号对保留原始开启时刻及原生 `533` 次序。恢复后按候选侧的采样进度判断是否为下一对信号补报。
- [ ] 门控在选区外重新开启以及选区起点与门控开启重合时，部分负区间及耗尽次序仍需对齐。

批次 755 的 1968 条规则全部逐行匹配，其中修复了 `10 ns / 7 ns` 和 `12 ns / 8 ns` 的 984 条。批次 753 的 384 条全部匹配，其中有 Nova 180 条、OpenTitan 60 条。批次 752 的 506 条复跑结果一致，VCS、Verilator、OpenTitan 和 Nova 各 18 条通过。构建、类型检查及波形比较专项 62 项通过。

对照证据位于 `/tmp/ww-rank-756`，见 `check-final.log`、`check-soc.log`、`check-shared.log` 和 `unit-final.log`。

### 长期对齐批次 757

- [x] **选区外门控重开。** 对齐周期为 10 ns 和 12 ns、两侧宽度为 5 ns 的 `nCompare`。支持双方重开时刻错开、关门恰好落在选区终点、数据在关门前或间隙内变化，以及重开时或之后才出现待取值。共享触发条件时保留后续信号对的 `533` 次序、侧别和该侧的本地时间。
- [x] **原生报告导入。** 选区外的有符号差异根据两侧终点关联唯一选区，负宽度的 `533` 根据耗尽终点关联选区。独立重放和原生报告导入均保存锚点实际值、选区结束时间和录波变化时刻。若变化恰在锚点，锚点值取该时刻的实际值。
- [ ] **剩余边界。** 其他周期比和窗口宽度的选区外重开仍待验证。对选区恰逢门控首次开启的场景，新增 392 条对照，扫描两种开启时间、两种周期方向、七个选区终点及不同信号对次序和时移。52 条完整匹配，231 条返回不完整诊断，84 条返回触发窗口错误，25 条产生与 Verdi 不同的记录。原生报告会随门控的初始状态及首次开启时刻改变，有符号区间和耗尽次序待对齐。见 `/tmp/ww-rank-758/native.jsonl` 和 `baseline-check.log`。

新增 424 条 Verdi 原生对照全部匹配，含此前 23 条差异和 6 条重放错误。原生 `.nce` 与独立 `.ncr` 重放的 16 条选区外取值证据全部匹配。批次 756 的 1968 条和批次 753 的 384 条复跑全部匹配，包括 Nova 180 条和 OpenTitan 60 条。批次 752 的 506 条中，494 条匹配，含 VCS、Verilator、OpenTitan 和 Nova 各 18 条，其余 12 条属于门控首次开启边界。构建、类型检查和波形比较专项 62 项通过，14 项按夹具跳过。

对照证据位于 `/tmp/ww-rank-757`，见 `reopen-release-check.log`、`provenance-release-check.log`、`unit-release.log` 和各规则目录中的原生报告。真实 FSDB 的选区外取值回归诊断与追踪通过，见 `mcp-future-release.log`。既有规则的复跑结果见批次 752、753、756 各自的 `reopen-final-check.log`。

### 长期对齐批次 758

- [x] **选区从门控首次开启开始。** 按两侧门控实际开启时刻处理时移，保留 Verdi 的有符号差异区间和 `533` 的侧别、顺序及本地时间。共享触发器的信号对沿用已经推进的采样位置。正时移取到选区外值时，报告同时保留锚点实际值和录波变化时刻。
- [x] **多选区。** 初始选区已耗尽时，当前信号对停止比较。12 条多选区规则全部匹配。
- [ ] **短选区。** 48 条短选区规则中 32 条匹配。其余 16 条为带时移且两侧名义采样次数相同的情形，独立重放保留诊断。还需核对实际采样窗口的消耗和选区外取值。其他周期比和窗口宽度的选区外重开仍按批次 757 跟踪。

前一批 392 条首次开启基线全部匹配。新增的 132 条单信号规则也全部匹配，包含 `24 ns / 20 ns` 周期和多种脉冲位置。对照按插件导入报告的时间顺序检查差异，`533` 按原生行序检查。两条原生文本按信号输出的差异在插件中显示为时间顺序。

批次 752、753、756 和 757 的 3282 条既有规则复跑全部匹配，覆盖 VCS、Verilator、OpenTitan 和 Nova 录波。批次 756 并行复跑遇到的 95 条 Tcl 解释器退出在单独重试后全部通过。类型检查、构建和波形比较专项的 62 条可执行测试通过，14 条按夹具跳过。

首次开启和短选区证据见 `/tmp/ww-rank-758/opening-verified-check.log`、`/tmp/ww-opening-759/opening-verified-check.log`、`short-replay/short-release-check.log` 和 `gate-first-unit.log`。既有规则复跑见批次 752、753、757 下的 `opening-verified-check.log` 和批次 756 下的 `opening-merged-check.log`。

### 长期对齐批次 759

- [x] **门控首次开启后的短选区。** 在选区内两侧保持相同值且沿用同一时移时，按已消耗的采样窗口处理后续信号对。补齐两侧名义周期数相等时的 `533`，保留正确的侧别和本地时间，也支持有限周期内仅首对报告耗尽的情况。
- [x] **选区外取值。** 门控在录波中段首次开启且候选波形正时移时，短选区可以报告选区外的首个候选变化。报告保留窗口起止、锚点实际值及原始变化时刻。
- [ ] **等采样次数下的变化和混合时移。** 短选区中出现实际数据变化，或信号对使用不同的时移时，独立重放仍需核对共享触发器的游标。96 条混合时移基线中，4 条匹配，88 条返回诊断，4 条的报告与 Verdi 有差异。原生报告和基线见 `/tmp/ww-opening-761`。其他周期比、门控种类和选区外重开的覆盖范围沿用前批记录。

原有 60 条短选区与多选区规则全部匹配，含前批 16 条未完成规则。新增 504 条原生对照全部匹配，覆盖 6–40 ns 选区、正负 1 ns 和 2 ns 时移、单双信号对及声明顺序。值差异按信号、两侧时间和数值核对，同刻差异在插件中按配对顺序显示。耗尽记录按 Verdi 行序核对。另有 1838 条既有规则复跑通过，覆盖 VCS、Verilator、OpenTitan 和 Nova 录波。类型检查、构建和波形比较专项 62 项通过，14 项按夹具跳过。

新增原生报告、对照结果和专项测试见 `/tmp/ww-opening-760` 的 `cases/`、`short-resolved-check.log` 和 `unit-final.log`。既有规则复跑见批次 752、753、757、758 及 `/tmp/ww-opening-759` 下的 `short-resolved-check.log`。

### 长期对齐批次 760

- [x] **首次开启时的短选区与混合时移。** 选区内两侧数据保持相同时，按共享触发器已经推进的周期处理后续信号对。在录波起点开启时核对正时移引起的参考侧耗尽及报告顺序。门控在录波中段开启时保留候选侧选区外取值的证据。较短的候选周期提前闭合时，可在第四个参考窗口报告负宽度差异。
- [ ] **剩余边界。** 扩展的 384 条对照中，286 条匹配，28 条返回诊断，70 条报告与 Verdi 有差异。残留集中在两侧周期数不等的选区终点，涉及后续信号对耗尽和选区外取值区间。选区内数据变化的等周期数规则仍需对照。

前批 96 条混合时移基线全部匹配，含差异值、两侧时间区间及按 Verdi 行序核对的 `533`。另有 2210 条既有规则复跑全部匹配，覆盖 VCS、Verilator、OpenTitan 和 Nova 录波。类型检查、构建及波形比较专项 62 项通过，14 项按夹具跳过。

报告和重放对照见 `/tmp/ww-opening-761` 与 `/tmp/ww-opening-762` 的 `cases/` 和 `mixed-release-check.log`。专项测试见 `/tmp/ww-opening-761/unit-mixed-release.log`。

### 长期对齐批次 761

- [x] **两侧周期数不等时的混合时移。** 选区内两侧保持同值时，恢复覆盖到不同周期序号的共享触发器。处理选区起点恰好是录波起点或录波中段的实际门控开启时刻。保留 `533` 的侧别、顺序和本地起止时间，并在较短周期先关窗时记录候选侧的选区外取值及后续参考窗口。
- [ ] **选区内变化。** 短选区内已经发生数据变化时，仍需独立核对各信号对消耗的采样窗口。其他周期比、门控种类和选区外重开的范围继续按前批跟踪。

前批扩展的 384 条规则全部匹配，解决此前的 28 条诊断和 70 条报告差异。新增 39–67 ns 的 232 条密集扫描规则全部匹配。前批的 96 条混合时移基线和另外 2210 条既有规则复跑通过，涵盖 VCS、Verilator、OpenTitan 和 Nova 录波。类型检查、构建及波形比较专项 62 项通过，14 项按夹具跳过。

原生报告与重放结果见 `/tmp/ww-opening-762` 和 `/tmp/ww-opening-763` 的 `cases/` 与 `unequal-release-check.log`。波形专项结果见 `/tmp/ww-opening-763/unit-release.log`。

### 长期对齐批次 762

- [x] **短选区内的数据变化。** 在 10 ns 和 12 ns 周期、5 ns 采样宽度的混合时移对照中，覆盖两侧初始窗口之后各仅开启一次的情况。按采样窗口查找首次有效失配，后续仍失配时保留首次报告值，恢复相等时结束区间。后续信号对的采样窗口可被前一个正时移截短，报告保留有符号区间。
- [ ] **后续窗口。** 25 ns 和 37 ns 的 336 条规则中，56 条完整匹配，280 条返回独立重放诊断。需核对多次开启后的窗口推进及选区外取值。

12 ns 选区的 168 条初始对照全部匹配。覆盖 12、13、14、17 和 19 ns 终点的另 720 条对照全部匹配。包括连续失配值变化、恢复相等、窄脉冲及门控在录波起点或中段开启。既有 2418 条规则复跑匹配，覆盖 VCS、Verilator、OpenTitan 和 Nova 录波。类型检查、构建及波形专项 62 项通过，14 项按夹具跳过。

原生报告及重放见 `/tmp/ww-opening-764` 和 `/tmp/ww-opening-765` 的 `cases/` 和 `retained-final-check.log`。波形专项结果见 `/tmp/ww-opening-764/unit-final.log`。

### 长期对齐批次 763

- [x] **第二和第三个采样窗口。** 在 10 ns 和 12 ns 周期、5 ns 采样宽度的混合时移规则中，支持每侧一次持久变化或一次返回原值的脉冲。后续窗口可沿用首个失配值、重新采样或取选区外的下一个变化。报告保留 `533` 的侧别和顺序，以及必要的有符号区间。
- [x] **选区外取值证据。** 参考侧和候选侧都记录报告锚点的实际值、报告值和对应的原始变化时刻。定向测试覆盖参考侧在 61 ns 仍为 `10`、Verdi 报告值 `01` 实际到 127 ns 才出现的情况。
- [ ] **覆盖边界。** 选区内出现多次脉冲、两侧周期序号不等时的数据变化，以及第四个及后续窗口的数据变化仍需对照。本批未扩充其他门控种类和周期比例的选区外重开覆盖。

前批 25 ns 和 37 ns 的 336 条规则全部匹配，关闭 280 条独立重放诊断。同一矩阵中的 168 条首窗规则和另 720 条首窗边沿扫描复跑全部匹配。批次 752、753、757、761 对应的 1930 条既有规则复跑通过，覆盖 VCS、Verilator、OpenTitan 和 Nova 录波。类型检查、构建及波形专项 62 项通过，14 项按夹具跳过。

报告与重放见 `/tmp/ww-opening-764` 和 `/tmp/ww-opening-765` 的 `cases/` 与 `later-first-check.log`。定向测试结果见 `/tmp/ww-opening-764/unit-later-release.log`。

### 长期对齐批次 764

- [x] **归档报告的选区外取值。** 导入 `.nce` 时直接从两侧录波核对稳定值、双侧周期门控的 `510` 差异。覆盖锚点在选区内、重开后锚点在选区外以及混合规则中零时移的信号对。回归诊断保留锚点值、报告值、选区终点和实际变化时间。原始规则可用时，已验证的两侧采样时刻用于症状选择。
- [x] **报告导航和 Trace。** 比较面板可从差异行跳到报告值实际出现的位置，双侧定位仍使用报告时间。单侧 RTL Trace 提示该值的录波位置。双侧分叉 Trace 的上游探针复用相同的报告核验，避免把选区外的变化计入选区内的根因候选。
- [ ] **剩余覆盖。** 原规则缺失时，门控比较的实际采样时刻和完整上游重放仍无法验证。本批覆盖稳定值的周期门控，有序变化、时钟叠加门控及批次 763 的后续窗口余项继续核对。

导入 1224 份 Verdi 原生边界报告，242 条选区外取值证据与独立重放逐条一致。另核对 VCS、Verilator、OpenTitan 和 Nova 录波的 312 份报告，144 条取值证据一致。真实 OpenTitan FSDB 的归档回归确认候选锚点 389 ns 处为 `00`，报告中的 `10` 在 455 ns 才出现。VS Code 桌面验证从归档报告点击可定位到 455 ns。原始规则和 Trace 的真实 FSDB 专项通过，波形比较专项 62 项通过，14 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-native-report-766` 的 `baseline.jsonl`、`final.jsonl`、`matrix-check.log`、`design-check.log`、`headless.log`、`unit.log` 和 `desktop/result.json`。

### 长期对齐批次 765

- [x] **部分重放的回归取样。** 当整个比较规则无法完整重放时，回归诊断仍可使用可独立核验的信号对。该信号对所在的分组需完整，或仅有其他信号对缺失端点。对照核验该信号对的差异、稳定性违例及耗尽记录。归档报告还需与原规则重新生成的 Verdi 记录一致。回归诊断保留独立重放的缺失端点、映射和时钟覆盖信息。
- [x] **保留可核验的上游证据。** 上游采样排名沿用同一信号对核验，继续使用已有的时间和采样限制。OpenTitan 的同组缺失端点和跨组缺失端点均保留候选侧 369 ns 的已验证首个差异。修改同一信号对在归档中的另一条区间后，该对的采样保持未解析。
- [ ] **剩余范围。** 独立重放截断、规则级错误和同组存在其他采样问题时，实际采样时刻仍待核验。本批依赖原规则与有效的两侧录波。

本机 Verdi 原生 `.ncr` 与归档 `.nce` 的回归诊断通过，包含同组缺失、跨组缺失和旧报告区间改动的控制用例。OpenTitan 的同组缺失用例仍产生三条经原生比较重放核验的上游排名。另在 VCS、Verilator、OpenTitan 和 Nova 的实际录波各加入一个无法映射的独立作用域，四个用例共五个采样点与各自完整规则一致。类型检查和构建通过。波形比较及回归专项 81 项通过、15 项按夹具跳过。

证据见 `/tmp/ww-partial-replay-767` 的 `baseline.jsonl`、`missing-same-ncr.jsonl`、`headless-final.log`、`design-check.log` 和 `unit-final.log`。

### 长期对齐批次 766

- [x] **从差异报告直接追踪。** `.ncr`、`.nce` 和比较工程的双运行 Trace 与回归诊断共用采样核验。Trace 从核验过的实际取样位置展开，同时保留 Verdi 的报告区间和锚点。VS Code 比较面板显示与锚点不同的待测取样时间，并依据追踪时刻选择同 tick 事件。
- [x] **未核验时的覆盖。** 仍可按报告锚点查看上游线索，Trace 标明取样来源和覆盖有限。选区外取值沿用批次 764 的证据提示。
- [ ] **采样核验余项。** 暂无法独立重放的组合触发器仍依赖原生报告锚点。上游原生差异记录与种子取样点分别保留各自的时间证据。

本机 Verdi 的跨侧触发 VCS FSDB 在 `.ncr`、`.nce` 和 VS Code 比较工程上都从候选侧 4 ns 取样追到 `zero_rank_tb.drive`，报告锚点仍为 3 ns。Verilator 对应用例取样和上游结果一致。真实 OpenTitan 仲裁和 Nova packed 仲裁的组合触发追踪通过，选区外取值和部分重放的回归专项通过。波形及回归专项 81 项通过、15 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-direct-trace-768` 的 `baseline.jsonl`、`final.jsonl`、`verilator.jsonl`、`headless-final.log`、`compatibility.log`、`unit.log` 和 `desktop/trace.txt`。

### 长期对齐批次 767

- [x] **上游差异取样核验。** 先核对每个上游信号对的原生差异、稳定性违例与耗尽记录，再将独立重放核验的实际采样时刻关联到唯一的原生记录。双运行 Trace 在实际取样 tick 验证值和保持来源，仍保留原生报告锚点。种子和上游均有取样证据时，晚于任一侧种子采样的上游差异不计入该次分叉。比较面板标明上游取样来源。
- [x] **复用回归测量。** 存在回归截止时间时，上游取样核验与候选排名复用一次独立重放。持续时间排名仍按核验过的采样窗口计算。
- [ ] **剩余覆盖。** 无法核验的上游原生记录按报告锚点提供线索，并标注来源。更多组合触发和无法独立重放的规则仍待验收。

本机 Verdi 跨侧触发的 VCS FSDB 中，`drive` 于 1 ns 变化，报告候选锚点为 3 ns。从 `.ncr` 和 `.nce` 直接追踪均核验了 4 ns 的实际取样和保持值。OpenTitan、Nova 组合触发追踪及两项原生回归专项通过。Verilator 对应用例复跑完成。波形和回归专项 81 项通过、15 项按夹具跳过，类型检查和构建通过。

证据见 `/tmp/ww-fanin-sample-769` 的 `direct.jsonl`、`direct-test.log`、`regression.log`、`soc.log`、`verilator.jsonl` 和 `unit.log`。

### 长期对齐批次 768

- [x] **按对齐后的取样时间选择最早分叉。** 两侧实际取样均有证据时，将候选侧时移换算到基准时间轴，取两侧均已取样的最早时刻。同一信号对有多条记录时，也按这一时刻选取上游证据。比较面板显示排序所用的时间，原生锚点仍随差异记录保留。
- [x] **采样覆盖随回归传递。** Trace 范围结束时间包含实际取样时刻。回归组诊断保留 Trace 范围、取样来源和待核验的上游条数。存在依赖报告锚点的上游记录时，标记追踪覆盖有限。
- [ ] **剩余覆盖。** 无法独立重放的组合触发仍以原生报告锚点提供上游线索。原生 DUTRCA 排名的对照依赖批次 732 记录的许可证。

定向测试覆盖了不同信号对与同一信号对内的锚点顺序反转、正时移、晚于种子的取样及锚点回退。真实 VCS Verdi `.ncr` 和 `.nce` 的候选采样、上游排序时刻和 Trace 结束均核对到 4 ns，原生锚点为 3 ns。Verilator 对应用例得到相同排序时刻。OpenTitan、Nova 组合触发追踪通过。波形和回归专项 82 项通过、15 项按夹具跳过，类型检查和构建通过。

证据见 `/tmp/ww-trace-order-770` 的 `direct-final.log`、`headless.log`、`verilator.jsonl` 和 `unit-final.log`。

### 长期对齐批次 769

- [x] **DUT 边界分析使用实际取样范围。** 端口比较使用种子所属信号对的设置和对齐后的 Trace 终点。已关联的输入差异保留端口连续差异区间及上游核验过的两侧取样时刻。原生种子取样待核验或时间范围被录波裁剪时，输入覆盖标为有限。
- [ ] **剩余覆盖。** 端口的因果关联仍依赖观测到的扇入路径与端口差异。更多组合触发下两侧在不同时间取样、但连续端口值未出现差异的情形待核查。原生 DUTRCA 对照受 `VERDI-APEX-RT` 许可证限制。

VCS 实际录波和 Verdi 原生 `.ncr`、`.nce` 均通过。该例基准锚点为 0 ns，候选报告锚点为 3 ns，候选实际取样为 4 ns。DUT 边界扫描到 4 ns 后找到 1 ns 的 `drive` 输入差异，归为 `tracedInputDifference`。VCS、Verilator 的常规和重命名端口及 packed 坐标专项共 5 项通过。OpenTitan 真实失败报告仍明确标注输入覆盖有限，Nova 真实录波报告观测到输入差异。波形和回归专项 82 项通过、15 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-dut-sample-771` 的 `boundary.nce`、`baseline.jsonl`、`final.jsonl`、`sampled-test.log`、`compatibility-final.log`、`design.jsonl` 和 `unit.log`。

### 长期对齐批次 770

- [x] **DUT 异时取样证据。** 稳定值比较有两侧已核验的采样时刻，且两时刻在对齐后仍不同时，按各自录波时刻读取端口。报告保留连续比较和离散采样的差异、方向及覆盖。离散差异需有对应端口的上游路径及相同的两侧实际取样时刻，才标为已关联。
- [ ] **剩余覆盖。** 有序同 tick 的端口取样需要各端口独立的变化序号。原生 DUTRCA 对照仍受批次 732 记录的许可证限制。

实际 VCS FSDB 上，Verdi 连续比较发现输出差异，两个输入 `drive` 和 `launch` 的连续波形相同。组合触发在两侧分别取样 0 ns 和 4 ns 时，两输入的采样值均为 `0 ↔ 1`，报告归为 `sampledInputDifferenceObserved`。VCS、Verilator 端口兼容专项 5 项通过，OpenTitan 和 Nova 真实边界证据已复核。波形和回归专项 82 项通过、15 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-dut-skew-772` 的 `continuous.nce`、`boundary.nce`、`baseline.jsonl`、`final.jsonl`、`headless.log`、`compatibility.log`、`design.jsonl` 和 `unit.log`。

### 长期对齐批次 771

- [x] **有序端口取样。** DUT 边界按每个端口自身的有序录波重建槽前值和同 tick 变化。种子端口和有匹配上游路径的端口可使用各自核验过的变化序号。整个时槽值一致的端口直接取值。独立端口出现多个可能值时，报告候选值和采样覆盖缺口。
- [ ] **剩余覆盖。** 跨信号的全局仿真调度序号仍依赖录波或执行记录提供。缺少有序历史或局部序号时，存在多值的端口仍待核验。

真实 VCS `+fsdb+delta` 录波及 Verdi `.nce` 在 5 ns 确认输出 `sampled` 和已关联的 `drive` 分别使用基准序号 0、候选序号 1。`steady` 在整个时槽分别为 `0` 和 `1`，`spare` 的候选值保留 `0`、`1` 两种可能。VCS 和 Verilator 端口兼容专项 5 项通过。波形和回归专项 82 项通过、15 项按夹具跳过，类型检查和构建通过。

证据见 `/tmp/ww-dut-ordered-773` 的 `boundary.nce`、`final.jsonl`、`headless-final.log`、`compatibility.log` 和 `unit-final.log`。

### 长期对齐批次 772

- [x] **跨运行 DUT 边界归因。** 回归组汇总每次运行的边界判断、端口覆盖及待诊断运行。输入和双向端口保留连续差异与离散采样的逐运行证据，统计观测和已关联扇入的运行数与种子数。只有组内运行均已诊断、输入覆盖完整且边界判断一致时，报告才给出共同判断。
- [ ] **剩余覆盖。** 同一端口在多个运行中被关联时，仍需对照原生 DUTRCA 归因和排名。本机许可证限制沿用批次 732。

真实 VCS 和 Verdi `.nce` 双种子回归中，`drive` 两次均有差异，其中一次有扇入关联。限制为单运行时报告保留第二次待诊断状态。OpenTitan 两个实际种子的共同 RTL 改动保持可见，DUT 输入覆盖缺口也保留。两项原生定向测试通过，波形和回归专项 82 项通过、15 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-regression-dut-774` 的 `vcs.jsonl`、`headless-final.log` 和 `unit-final.log`。

### 长期对齐批次 773

- [x] **保留首条失败与后续诊断。** 同一运行的首条失败早于可用差异、落在比较选区外或缺少已核验采样时，回归组可沿同一比较结果检查后续失败。报告保留首条失败的记录号、时间和覆盖，并标出用于追踪和源码关联的实际记录。后续边界证据可汇入端口报告，此时共同 DUT 判断保持待核验。
- [ ] **剩余覆盖。** 当前每次运行最多检查后续八条记录，超限在报告中标明。原生 DUTRCA 对照仍受批次 732 的许可证限制。

真实 VCS 跨侧取样用例在 Verdi `.ncr` 和 `.nce` 两种入口均保留 3 ns 的首条失败，并从 4 ns 的第二条失败追到 `zero_rank_tb.drive`。OpenTitan 双种子共同 RTL 改动回归通过。波形和回归专项 82 项通过、15 项按夹具跳过。类型检查和构建通过。

证据见 `/tmp/ww-regression-later-775` 的 `vcs.jsonl`、`headless.log`、`opentitan.log` 和 `unit.log`。

### 长期对齐批次 774

- [x] **按波形证据查找后续失败。** 每次运行只索引一次比较结果，保存整体和各候选信号最早的可用差异。回归组从达到取样时刻的记录开始追踪，取消批次 773 的八条检查上限。原始失败和用于追踪的记录继续随报告保留。
- [ ] **原生对照限制。** DUTRCA 排名仍待具备批次 732 所述许可证的环境复核。

将 1001 条合成失败记录绑定到真实 VCS FSDB 和 Verdi `.nce`。前 1000 条早于实际取样，第 1001 条在 4 ns。回归保留 3 ns 的首条失败，仅对第 1001 条启动追踪，并找到 `zero_rank_tb.drive`。原始双入口用例和 OpenTitan 双种子对照通过。波形和回归专项 82 项通过、15 项按夹具跳过。类型检查、构建通过。

证据见 `/tmp/ww-regression-index-776` 的 `headless.log` 和 `unit.log`。

### 长期对齐批次 775

- [x] **向量部分未知时继续追踪新进入 X 的位。** 真实 VCS FSDB 中，`q` 在 8 ns 进入部分未知，随后分别在 9 ns 和 10 ns 有新位进入 X。逐位汇总返回各次新进入的位和相应源位，支持升序声明。MCP 通过 `onsetMode: "bits"` 启用，桌面的重复 X 追踪采用这一模式。
- [x] **有序事件和续页。** 同一扫描记录整线续页序号和每位的变化序号，按实际值变化计数。首个 tick 的初值及同 tick 的重复采样均不占用变化序号。桌面可以展开到单个位，查看上游证据并从该位发起追踪。
- [ ] **剩余覆盖。** 按位汇总要求一维 packed 声明范围可用。无同 tick 历史的录波只能追踪可观察到的状态。多维 packed 声明的续页和局部变化序号仍待验收。

真实 VCS FSDB 上，Verdi SDK 和独立 FSDB 后端的汇总及续页结果一致。Verdi T-2022.06-SP2 的六份原生 Trace X 报告与 Workbench 定位到相同的六个源位。原生对照中 `a[3]` 和 `b[1]` 分别报告 4 ns 和 5 ns 的声明变化，Workbench 逐位证据同时保留源位实际进入 X 的 2 ns 和 3 ns。VCD 定向回归覆盖首个 tick、重复采样和同 tick 续页。Verilator 5.054 的二态对照没有可观察的 X 进入事件。

VNC 上从汇总展开 9 ns 的事件，确认 `q[2]` 的源为同一时刻的 `a[2]`。选择该位后，波形游标跳到 9 ns 并打开 `q[2]` 的 RTL Trace。类型检查和构建通过，七项 X 追踪专项通过。集中 Node 回归 291 项通过、508 项按夹具配置跳过，含 OpenTitan 和 Nova 实际录波的组合触发与 RTL 追踪。

证据见 `/tmp/ww-x-vector-onsets-777` 的 `oracle/*.rst`、`sdk-final.jsonl`、`independent-final.jsonl`、`verilator-final.jsonl`、`desktop/verified.json`、`x-final-tests.log` 和 `node-final.log`。

### 长期对齐批次 776

- [x] **多维 packed 声明的逐位 X 汇总。** 从 elaboration 读取声明范围，接受整条声明名，支持波形中的单条扁平向量和按最内维保存的片段。报告用声明坐标引用具体位，并同时保留整线续页序号和逐位 Trace 序号。
- [x] **跨片段有序事件与退化。** 使用已核验的 FSDB 全局事件顺序合并片段。缺少跨片段顺序时，同一 tick 的事件合并到一项，每一位仍保留录波可证明的进入 X 次数和局部序号。续页使用可验证的时间和整线序号。无 delta 录波保留槽末可观察的 X 状态。
- [x] **源位跳转序号。** 重新读取源位历史时按该位实际的值变化计数。曾被源片段另一位的变化推成序号 2 的 `q[2][6]` 现可用序号 1 定位。
- [ ] **剩余覆盖。** 缺失或尺寸不匹配的片段仍报告覆盖缺口。混合粒度的片段拼接另需对照。Verdi 原生 Trace X 只导出三个目标的报告，输出采用省略外层下标的名称。对 `q[3][5]` 的原生 Trace X 未生成报告。该位的两次进入 X 由 VCS FSDB 和 Verdi `fsdb2vcd -seq` 的事件逐条核对。

真实 VCS 用例 `test/fixtures/trace/x_nested_onset_tb.sv` 使用 `logic [2:3][7:4]`。Verdi SDK 与独立后端在 `+fsdb+delta` 及附加 `+fsdb+sequential` 的两组录波中均得到 4 ns 的整线序号 1、2、4、5，以及 6 ns 的序号 1。4 ns 的 `q[3][5]` 两次进入 X 分别是该位的序号 1 和 3。Verdi 导出的分片 VCD 保留两次进入事件，Workbench 标记跨片段顺序缺失。由同一导出记录生成的扁平 VCD 重现全部五次有序事件。二态 Verilator 5.054 的已有对照仍无可观察的 X 进入事件。类型检查、构建和九项 X 追踪专项通过。

VNC 上从片段 `q[3][7:4]` 展开两次同 tick 事件，选择第 3 次变化后打开 `q[3][5]` 的 RTL Trace，游标跳到 4 ns。集中 Node 回归 295 项通过、506 项按夹具配置跳过，涵盖 OpenTitan 和 Nova 实际录波的组合触发及 RTL 追踪。

证据见 `/tmp/ww-x-packed-onsets-778` 的 `compare.log`、`native-order.log`、`oracle/`、`vcd/`、`flat/`、`verilator.jsonl`、`desktop/verified.json`、`x-tests-final.log` 和 `node-final.log`。

### 长期对齐批次 777

- [x] **混合粒度的 packed 波形。** 从 elaboration 声明查找整条向量、子向量和独立录制的标量位。直接选择 `q[3][5]` 或使用声明坐标，均定位到全声明位偏移 1，并选择 4 ns 的局部变化序号 3。聚合 X 汇总在位缺失时保留其他位的观测，用 `?` 显示缺失位，并报告实际覆盖及缺失偏移。
- [x] **Verdi 转换的 FSDB 单位声明。** 独立后端读取 `vcd2fsdb` 写出的单下标名称，并核对它与录波中的同值左右边界一致。同一文件用 Verdi SDK 及修复后独立后端得到一致的 X 汇总。该转换保留槽末状态。
- [ ] **剩余覆盖。** 同一个 packed 位同时出现在宽记录和独立记录、且两份录波值或顺序不同的情况仍待核对。

将真实 VCS 录波中 `q[3]` 的行记录按位拆分，保留两个同 tick 的 X 进入事件。混合粒度 VCD 的 8 位全部可读，移除 `q[3][4]` 后其余 7 位仍可追踪。独立的 Verdi 转换及回导核对了四个槽末 X 位。类型检查及构建通过，集中 Node 回归 298 项通过、504 项按夹具配置跳过，含 OpenTitan 和 Nova 的真实录波；Rust 回归 18 项通过、1 项忽略。

证据见 `/tmp/ww-x-packed-mixed-779` 的 `mixed/`、`partial/`、`fsdb/`、`focused-with-vide.log`、`node-final.log` 和 `native-test.log`。

### 长期对齐批次 778

- [x] **识别重叠录波冲突。** 整条声明和规范坐标统一使用覆盖该位的最宽兼容记录。直接选择独立录制的位仍读取其自身记录。在查询窗口内比较重叠的记录，区分槽末值冲突及同 tick 逐位变化序列冲突。值和序列一致的冗余记录正常参与追踪。
- [x] **冲突覆盖及续页。** 汇总保留两份录波路径和首个冲突的逐位值序列。冲突位仍显示基准记录中的 X 事件，冲突位的源归因标为待核实。其他位继续追踪。续页沿用原查询窗口的冲突判断。
- [ ] **剩余覆盖。** 无有序历史的录波可核对槽末值。跨片段的全局先后仍需要录波本身提供事件序号。本批以逐位值序列为对照。

用 VCS 导出的 packed 行录波构造等价、同 tick 少两次变化、槽末值不一致三组对照。改动前汇总遗漏冲突。改动后，4 ns 的序列冲突报告 `0 → X → 0 → X` 与 `0 → X`，槽末值冲突报告 `X` 和 `1`。Verdi 转换成 FSDB 后保留槽末值，两种后端对同一冲突给出一致记录。VNC 确认整条声明和具体位均可看到冲突提示。类型检查和构建通过。集中 Node 回归 299 项通过、504 项按夹具配置跳过，覆盖 OpenTitan 和 Nova 的真实录波。

证据见 `/tmp/ww-x-packed-overlaps-780` 的 `equal/`、`order/`、`value/`、`native/`、`desktop/verified.json`、`conflict-test.log` 和 `node-final.log`。

### 长期对齐批次 779

- [x] **按冲突时段判定 X 归因。** 同一个位在冲突前可正常归因。冲突开始后，两份记录需回到相同的已知值，后续的新 X 才重新归因。槽末同为 X 的记录仍可能来自不同变化，继续保留冲突覆盖。查询起点落在未解决的冲突内时，报告保留真实发生时刻。续页延用同样的判断。
- [x] **保留录波事件序号。** 录波提供可核验的同 tick 序号时，冲突记录附上两份记录各自可用的序号。对比以各记录的逐位值变化为依据。VCS 原生 FSDB 保持转义标识符的独立身份。
- [ ] **剩余覆盖。** 本批核验了逐位变化及其录波序号。跨多个重叠记录进行调度级因果对齐仍需各记录共享可验证的时序证据。

真实 VCS `+fsdb+delta +fsdb+sequential` 录波通过 Verdi 回导为 VCD，导出默认去掉转义标识符的斜杠，构成重叠对照。Workbench 归因到 2 ns 的 X，标记 4 ns 同一位的两次冲突事件，并在共同已知值之后恢复 6 ns 的 X 归因。用原生 FSDB 的真实事件做受控对照，仅在测试中将独立标识符映射为重叠记录。Verdi SDK 与独立后端均得到 4 ns 的变更序号 3、7、9。

类型检查和构建通过。集中 Node 回归 299 项通过、504 项按夹具配置跳过，涵盖 OpenTitan 和 Nova 的真实录波。

证据见 `/tmp/ww-x-packed-conflict-window-781` 的 `vcd/result-final.jsonl`、`native/sequence-audit.log`、`conflict-test.log` 和 `node-final.log`。

### 长期对齐批次 780

- [x] **保留精确录波绑定。** RTL Trace 的波形观测保留记录 ID、物理名称及位投影。Trace X 使用相同的记录读取进入 X 的历史和同 tick 顺序。规范坐标保留 packed 行投影，直接选择独立记录时读取该记录。
- [x] **同 tick 的局部变化序号和导航。** 在所选事件处按该位实际发生的变化截取上游历史。报告按录波声明显示位号及位范围，规范坐标随来源保留，供桌面的来源跳转使用。
- [ ] **剩余覆盖。** 由多个记录重建的聚合观测仍需证明各片段的时序关系。本批核验了直接观测、packed 行和独立位的绑定。

用 Verdi 转换的重叠 FSDB 核对。4 ns 时，packed 行的 `q[3][5]` 为 X，独立录制的同名位为 1。修复前，规范坐标的 RTL Trace 已读到 X，Trace X 随后遗漏来源。修复后，Verdi SDK 与独立后端均报告 packed 行的 X 来源和 `[7:4]` 范围，直接选择独立位时均报告该点未观察到 X。VCD 定向用例另核对 4 ns 的局部变化序号 3 和规范坐标。

类型检查和构建通过。集中 Node 回归 299 项通过、504 项按夹具配置跳过，包含 OpenTitan 和 Nova 的真实录波。规范坐标的来源跳转参数已经核对，桌面端到端复验仍待补。

证据见 `/tmp/ww-x-packed-binding-782` 的 `baseline.jsonl`、`sdk-final.jsonl`、`independent-final.jsonl`、`alias-final.log` 和 `node-recheck.log`。

### 长期对齐批次 781

- [x] **桌面 X 来源跳转保留录波投影。** 从 packed 行展开来源时，跳转使用父记录上的单比特部分选择。VS Code 继续显示 HDL 位名，Trace 使用父记录的实际投影和该位的局部变化序号。重复 X 汇总的来源跳转和扇入同样沿用该选择。
- [x] **单比特部分选择。** `q[3][5:5]` 读取 `q[3][7:4]` 的第 5 位。直接选择独立录制的 `q[3][5]` 时仍读取其自身。VCD 对照核对了父记录、位偏移 1，以及该位在 4 ns 的变化序号 3。

VNC 使用 Verdi 转换的重叠 FSDB 复现并验收。从 `q[3][7:4]` 的 4 ns X 来源点击 `q[3][5]` 后，修复前 Trace 显示 1。修复后 Verdi SDK 和独立后端均打开该行里的第 5 位并显示 X。类型检查、构建和九项 packed X 追踪专项通过。集中 Node 回归 299 项通过、504 项按夹具配置跳过，包含 OpenTitan 和 Nova 的真实录波。

证据见 `/tmp/ww-x-packed-navigation-783` 的 `baseline-verdi/trace.md`、`final/trace.md`、`final-independent/trace.md`、`selection-test.log` 和 `node-final.log`。

### 长期对齐批次 782

- [x] **多片段 packed 输入按所选 FSDB 事件取样。** 合成变化保留对应物理片段的记录 ID 和事件序号。Trace X 校验序号后，按所选输出事件截取输入历史。单比特常量选择继续追溯到实际的录波片段，报告物理位名、部分选择和当时的片段值。
- [ ] **采样边界。** 缺少可核验跨记录顺序的 VCD 场景仍保留候选及覆盖说明。片段缺失时仍依赖已有的部分观测能力。

真实 VCS 使用 `+fsdb+delta +fsdb+sequential`。4 ns 的输出依次为 X、0、X。Verdi SDK 和独立后端均将第 1、3 次输出变化对应到 `data[3][5]` 的第 1、3 次变化，源行分别为 `00x0` 和 `00x1`。Verdi T-2022.06-SP2 原生 Trace X 报告该声明的扁平位 `data[1]` 在 4 ns 来自 initial block。事件号对应关系通过 Verdi 有序导出与 FSDB 回读核对。VNC 实测选择第 3 次输出变化后可打开实际源位。类型检查、构建和十项 packed X 专项通过。

集中 Node 回归 300 项通过、504 项按夹具配置跳过，包含 OpenTitan 和 Nova 的真实录波。

证据见 `/tmp/ww-x-packed-aggregate-784` 的 `baseline-vide.jsonl`、`final-verdi.jsonl`、`final-independent.jsonl`、`final-vcd.jsonl`、`oracle/out4.rst`、`desktop/trace.md`、`focused.log` 和 `node-final.log`。

### 长期对齐批次 783

- [x] **部分转储中的 Trace X。** 用 `fsdbextract -sigOnly -seq` 从上一批真实 VCS FSDB 分别提取 `out` 与 `data[3][7:4]` 或 `data[2][7:4]`。保留源行时，两种 FSDB 后端在 4 ns 选定变化及 5 ns 保持期间都定位到 `data[3][5]` 在 4 ns 进入 X，源行值为 `00x1`。仅保留另一行时，报告确切的缺录坐标 `(3,5)`。VNC 验证了源位跳转和缺录提示。
- [x] **跨信号事件顺序。** VCD 回放在 5 ns 用源片段还原相同的结果。选择 4 ns 的具体输出变化时，VCD 缺少可核验的跨信号事件序号，界面显示候选及证据缺口。
- [x] **裁剪 FSDB 的能力边界。** 默认 `fsdbextract` 保留了两条记录和槽末值，4 ns 原有的三次输出变化缩为一次。VCS 的 `$fsdbDumpvars` 对 packed 部分选择会改为转储整条声明。含完整同 tick 变化的部分转储验收见批次 785。

证据见 `/tmp/ww-x-packed-partial-785` 的 `recorded/baseline-verdi.jsonl`、两个变体下的 `final-verdi.jsonl` 与 `final-vcd.jsonl`、`direct/run.log`、`oracle/recorded/native.log`、`oracle/missing/native.log`、`desktop/trace.md` 和 `desktop-missing/verified.json`。类型检查、构建及两项定向回归通过。

### 长期对齐批次 784

- [x] **独立后端读取裁剪 FSDB。** 支持空的首个声明快照和后续声明快照，按文件内变量页地址解析层次记录，保留端口和 packed 数组成员。两份 Trace X 裁剪文件及另六份现有 DUT 边界裁剪文件均与同机 Verdi SDK 逐条对照，信号路径、宽度、事件及序号一致。独立后端能直接重做批次 783 的源位和缺录检查，VNC 实测可打开实际源位。

集中 Node 回归包含 OpenTitan 和 Nova 的真实录波，301 项通过、0 项失败、504 项按夹具配置跳过。最终三项定向回归通过，其中新增的裁剪录波双后端逐条对照单独运行。Rust 单元回归 12 项通过、1 项忽略。

证据见 `/tmp/ww-x-packed-partial-785` 的 `snapshot.log`、`compare-backends.log`、`focused-both-backends.log`、`native-test.log`、`node-both-backends.log`、`desktop-independent/trace.md` 及两个变体的 `final-independent.jsonl`。

### 长期对齐批次 785

- [x] **保留同 tick 历史的部分转储。** 本机 Verdi FSDB Writer 手册给出了 `FSDB_ENV_MAX_GLITCH_NUM=0`。将它用于 `fsdbextract -sigOnly -seq` 可从真实 VCS FSDB 提取输出及任一 packed 行，同时保留 4 ns 的 `X → 0 → X`。两种 FSDB 后端分别定位第 1、3 次输出变化，读取源行 `00x0` 和 `00x1`。第 2 次变化为 0，缺录源行的两个 X 事件均报告缺失坐标。Verdi 原生 Trace X 可载入两个裁剪文件并生成时序流图，因果命令均返回 0。
- [x] **从槽末值定位最后一次进入 X。** 标量在目标 tick 进入当前的 X 状态时，使用已核验的跨信号事件顺序在该变化处取样。在 VNC 选择 4 ns 的槽末值并打开源因，独立后端实际跳到 `data[3][5]` 的第 3 次变化。
- [x] **排除输出进入 X 后才变化的输入。** 真实 VCS 用例 `out = left & right` 在 4 ns 依次记录 `left → X`、`out → X`、`right → X`。两种后端的具体变化选择和槽末追踪都定位至 `left`。
- [x] **对齐 Verdi 的按时刻报告。** 原生 Trace X 在 4 ns 报告 `left` 与 `right`。控制实验增加 `right` 在同 tick 恢复为 1 的变化，原生报告只列出 `left`。两份录波的输出 X 起点相同，结果差异与槽末输入值一致。实现和对照见批次 786。

类型检查、构建和四项定向测试通过。集中 Node 回归包含 OpenTitan 和 Nova 的真实录波，304 项通过、0 项失败、504 项按夹具配置跳过。

证据见 `/tmp/ww-x-packed-ordered-partial-786` 的 `env.vcd`、`recorded/end-slot-before.jsonl`、两个变体的 `end-slot-verdi.jsonl` 和 `end-slot-independent.jsonl`、`desktop/trace.md`、`late-source/exported.vcd`、`late-source/before.jsonl`、`oracle/late-source/out4.rst`、`oracle/late-source-return/out4.rst`、`focused-final.log` 和 `node-final.log`。

### 长期对齐批次 786

- [x] **按槽末值查询 Trace X。** VS Code 的 **Trace End-of-Tick X Causes at Cursor** 可直接使用光标时刻。普通追踪在同 tick 多次变化时可选择槽末值、最终 X 的进入事件或具体变化。MCP 的 `wave_trace_x_causes` 接受 `sampling: "endOfTick"`，结果可分页并保留各源位进入 X 的位置。默认按变化取样，槽末查询只使用 tick。
- [x] **原版 Verdi 按时刻对照。** 两份 VCS FSDB 上，Workbench 两种后端的槽末结果分别列出 `left` 和 `right`、仅 `left`，时间均为 4 ns。两个信号的初始块分类与 Verdi T-2022.06-SP2 一致。静态分类允许同一变量另有只写入已知值的语句，要求可能触发该 X 的语句均能归入 initial block。两份 FSDB 的变化取样均只定位 `left`。
- [x] **部分录波和 VNC。** 槽末查询在缺少跨信号顺序的 VCD 仍可使用各记录的末值。两种 FSDB 后端和 VCD 都明确报告未录到的必需位。VNC 对比了按变化与槽末结果，并通过下一页查看 `right`。

类型检查、构建和五项定向测试通过。集中 Node 回归包含 OpenTitan 和 Nova 的真实录波，305 项通过、0 项失败、504 项按夹具配置跳过。

证据见 `/tmp/ww-x-packed-ordered-partial-786` 的 `oracle/late-source/out4.rst`、`oracle/late-source-return/out4.rst`、两个变体下的 `tick-verdi.jsonl` 和 `tick-independent.jsonl`、`desktop-end-of-tick-final/verified.json`、`desktop-packed-end-of-tick/trace.md`、`end-of-tick-focused-final.log` 和 `end-of-tick-node-final.log`。

### 长期对齐批次 787

- [x] **向量按各位进入 X 的事件取样。** VCS 同一录波上，4 ns 查询 `out[3:1]` 分别定位 `left[3]@4`、`right[2]@4`、`left[1]@3`。各位关联到自己的输出位，源总线快照分别为 `x1x`、`xx1`、`11x`。两种 FSDB 后端的结果一致。VNC 从向量的最终 X 进入事件选择跳到 `left[3]`。
- [x] **原生 Verdi 的向量声明报告。** 槽末声明视图在 4 ns 报告 `left[3:1]` 与 `right[3:1]`，初始块分类与 Verdi T-2022.06-SP2 一致。已知目标范围内的常量位写入参与 X 来源分类，其他位的静态写入从该位的来源中排除。
- [x] **回溯范围。** 逐位事件取样依赖可核验的 FSDB 跨信号序号。多片段向量跨 tick 回溯及没有向量变化的 tick 验收见批次 788。

类型检查、构建和七项定向用例通过。集中 Node 回归包含 OpenTitan 和 Nova 的真实录波，306 项通过、0 项失败、504 项按夹具配置跳过。已有掩码、拼接和移位用例复核了结果顺序和默认声明分组。

证据见 `/tmp/ww-x-vector-lane-787` 的 `before.jsonl`、`exported.vcd`、`final-verdi.jsonl`、`final-independent.jsonl`、`oracle/out4.rst`、`desktop/trace.md`、`focused-sorted.log` 和 `node-sorted.log`。

### 长期对齐批次 788

- [x] **稳定区间回溯各位进入 X 的事件。** 两种 FSDB 后端在 5 ns 查询直接录制的 `out[3:1]` 时仍定位 4 ns 的 `left[3]`、`right[2]` 及 3 ns 的 `left[1]`。槽末查询可同时显示 4 ns 稍晚变为 X 的另外两个输入位。
- [x] **按完整 packed 声明查询分片录波。** 真实 VCS 将二维 `out` 分成两行，按编译后的声明布局组装。两个后端在 4 ns 和 5 ns 查询均定位至 `left[1][1]@4`、`right[1][0]@4`、`left[0][0]@3`。跨 tick 回溯重新确认物理记录和该槽事件顺序，结果保留源位跳转所需的部分选择。VNC 前台 MCP 查询验证了完整声明，并打开 3 ns 的物理源位。
- [ ] **原版逐位对照。** 原版 Verdi T-2022.06-SP2 在本用例的 5 ns 查询中将完整 `out` 报告为 4 ns 的黑盒输出。部分片段的完整声明查询见批次 789。

类型检查、构建及八项定向用例通过。集中 Node 回归 306 项通过、0 项失败、505 项跳过，覆盖 OpenTitan 和 Nova 真实录波。

证据见 `/tmp/ww-x-vector-history-788` 的 `direct-verdi.jsonl`、`direct-independent.jsonl`、`packed-verdi.jsonl`、`packed-independent.jsonl`、`packed/exported.vcd`、`oracle/out5.rst`、`desktop/verified.json`、`focused.log` 和 `node.log`。

### 长期对齐批次 789

- [x] **部分录制的 packed 输出可按完整声明执行 Trace X。** 从真实 VCS FSDB 分别提取 `out` 的上行或下行，并保留输入记录和跨信号顺序。只录上行时，查询定位 `left[1][1]@4` 和 `right[1][0]@4`，提示缺少 `(0,1)`、`(0,0)`。只录下行时，查询 5 ns 仍能追到 `left[0][0]@3`，提示缺少 `(1,1)`、`(1,0)`。
- [x] **指定变化和槽末取样。** 两种后端的变化序号只计入录到的位。已知位恢复后仍提示缺录坐标。通用 RTL 波形观测将该完整值保留为不可用，Trace X 用录到的位独立归因。
- [x] **桌面与原版对照。** VNC 前台 MCP 查询返回下行 X 根因和上行缺录坐标，并验证了 3 ns 的物理源位跳转。Verdi 原生工具可打开裁剪录波，5 ns 的完整 `out` 查询未生成 Trace X 报告。

类型检查、构建和九项定向用例通过。集中 Node 回归 307 项通过、0 项失败、505 项跳过，覆盖 OpenTitan 和 Nova 真实录波。

证据见 `/tmp/ww-x-vector-partial-789` 的两种裁剪下的 `exported.vcd`、`verdi.jsonl` 和 `independent.jsonl`，以及 `oracle/native.log`、`desktop/verified.json`、`focused.log` 和 `node.log`。

### 长期对齐批次 790

- [x] **输入和输出同时缺录时按位归因。** 在同一份真实 VCS 录波上只保留 `out`、`left`、`right` 的上行。两种 FSDB 后端在 4 ns 和 5 ns 均定位 `left[1][1]@4` 和 `right[1][0]@4`，并报告输出下行缺录。表达式必须能确定目标位所需的全部读取，且所需位均有录波证据，才能继续归因。
- [x] **缺失必需输入时保留精确坐标。** 将 `right` 的上行替换成下行，两种后端均报告缺少 `right(1,1)` 和 `right(1,0)`，并单独列出输出覆盖缺口。VNC 验证正例返回的物理源位可以跳到 4 ns 的第 1 次进入 X。Verdi 原生工具能打开正例裁剪录波，完整声明的 5 ns Trace X 查询未生成报告。

类型检查、构建和十项定向用例通过。集中 Node 回归 309 项通过、0 项失败、504 项跳过，覆盖 OpenTitan 和 Nova 真实录波。

证据见 `/tmp/ww-x-partial-operands-790` 各变体的 `before.jsonl`、`final-verdi.jsonl`、`final-independent.jsonl` 和 `exported.vcd`，以及 `desktop/verified.json`、`oracle/native.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 791

- [x] **多维 packed 动态选择的 Trace X。** 使用真实 VCS FSDB 核对单个位、动态行及 indexed part-select。在 4 ns，下标已知，归因到 `data[1][0]`。在 7 ns，下标位实际进入 X，三个选择均归因到 `sel[1][0]`。在 10 ns，数值下标越界，单个位和 part-select 均给出越界诊断。完整录波和仅保留所需行的裁剪录波在两个 FSDB 后端上一致。
- [x] **缺失下标位的覆盖说明。** 将裁剪录波的选择器行换成另一行后，三个查询均报告缺录坐标 `sel(1,0)`。VNC 验证了从输出跳到 7 ns 的选择器位。
- [ ] **原版逐位对照。** 本机 Verdi T-2022.06-SP2 在 4 ns 报告 `data[3:0]` 来自 initial block。在 7 ns 查询标量和 packed 行时，原生 Trace X 命令未给出报告。源位归因使用 VCS 有序录波独立核对。

类型检查、构建和三项定向用例通过。集中 Node 回归 313 项通过、0 项失败、501 项跳过，覆盖 OpenTitan 和 Nova 真实录波。

证据见 `/tmp/ww-x-dynamic-partial-791` 的 `full/exported.vcd`、三种录波下的 `before.jsonl`、裁剪录波的 `final-verdi.jsonl`、`oracle/native.log`、`oracle/out4.rst`、`desktop/verified.json`、`focused.log` 和 `node.log`。

### 长期对齐批次 792

- [x] **FSDB 事务比较以对齐后的开始时间应用差异上限。** VCS T-2022.06-SP2 夹具在 2 ns 录制同一笔事务，待测侧在 10 ns 多录一笔重试，双方在 30 ns 录制属性不同的事务。修复前，上限为 1 时先返回 30 ns 的差异。修复后，MCP 按时间处理前两行，在 10 ns 的 `missingReference` 停止并标记不完整。上限为 2 时处理完三行。给待测侧施加 21 ns 时移并关闭起止时间字段比较后，30 ns 的属性差异先达到上限。
- [x] **桌面比较和导出。** 在 VNC 的 VS Code 开发宿主中把上限改为 1，点击差异图进入 10 ns 的候选重试。报告和 JSON 导出均记录已比较 2 行、可比较 3 行，导出保留 2 ns 的匹配行和 10 ns 的新增行。
- [x] **对照原版停止提示和差异导航。** 对照本机事务手册第 139–140 页，在 Verdi T-2022.06-SP2 的 tTableView 中加载同一对 FSDB。上限为 1 和 2 均弹出对应的停止提示，表格均列出两条差异。两种设置下，`eaCmpJumpToDiff -first` 都选中 10 ns 的候选重试，`-next` 都选中 30 ns 的属性差异。
- [x] **原版停止后的结果范围。** 长录波导出和桌面实现见批次 793。

集中 Node 回归 316 项通过、0 项失败、499 项按夹具配置跳过，包含 OpenTitan 和 Nova 的现有真实录波。新用例可通过 `WAVE_TEST_VCS_TRANSACTION_STOP_ORDER` 指向含 `ref/compare.fsdb` 和 `cand/compare.fsdb` 的目录运行。

证据见 `/tmp/ww-transaction-stop-order-792` 的 `before.jsonl`、`after.jsonl`、`desktop/verified.json`、`desktop/limited.json`、`native/uncovered1.png`、`native/uncovered2.png`、`native/nav1-first.png`、`native/nav1-next.png`、`focused.log` 和 `node.log`。

### 长期对齐批次 793

- [x] **验证原版差异阈值的处理边界。** Verdi T-2022.06-SP2 对长夹具的上限设为 1、2、15 和 16 时，分别导出 2,400、2,398、1,298、1,203 行。上限为 1 时，确认比较的前缀为匹配、匹配、候选侧新增、匹配。剩余基准 1,197 笔和候选 1,199 笔按原始记录导出。补充矩阵包含连续三条候选侧新增、连续两条属性变化和一条基准侧独有事务。两组共 11 个阈值的输出，逐行核对了顺序、起止时刻、身份和属性值。
- [x] **桌面支持 Verdi 停止行为与严格停止。** 桌面默认采用 Verdi 行为，在阈值位置符合条件时再完成紧随的一个配对行。已比较部分保留差异导航。剩余记录按两侧查看，可以翻页和打开波形。JSON 与文本报告携带剩余记录，单独标明未比较。MCP 默认严格停止，使用 `stopMode: "verdi"` 可获取同样的结果范围。
- [ ] **更多停止边界。** 容差窗口的时间差与阈值见批次 794。同 tick 多笔记录和模糊身份的原版配对仍有差异。

新夹具 `test/fixtures/trace/vcs_transaction_verdi_stop_tb.sv` 以 `vcs -full64 -sverilog -debug_access+all -top tb` 编译。分别运行基准和带 `+candidate` 的版本。短矩阵的两次运行额外带 `+matrix`。`WAVE_TEST_VCS_TRANSACTION_VERDI_STOP` 指向包含 `ref/compare.fsdb`、`cand/compare.fsdb` 和 `matrix/` 的目录。

VNC 桌面确认候选侧第二页首笔事务打开后游标 A 落在 612 ns，并验证了切换严格停止。类型检查、构建和五项定向测试通过。集中 Node 回归 320 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-stop-order-793` 的各阈值 `.flt`、`crosscheck.log`、`focused.log`、`node.log`、`desktop/verified.json`、`desktop/cursor.png`、`desktop/final-report.json` 和 `desktop/final-report.txt`。

### 长期对齐批次 794

- [x] **将配对容差和时间差显示分别核对。** 本机 Verdi T-2022.06-SP2 的 `tTableView` 在候选起点早或晚 2 ns 时使用 2 ns 起点容差配对，仍将起止时间差展示并计入停止上限。起点容差置零后，同一业务身份的异时记录按基准侧和候选侧分别出现。原版导出和 Workbench 对照矩阵从 8/64 增至 36/64 逐行一致。边界流的四种起止容差组合各四个阈值均一致。
- [x] **桌面和 MCP 支持时间比较方式。** 桌面默认采用 Verdi 的时间差报告方式，仍可切换为屏蔽容差内时间差。MCP 通过 `timingMode: "verdi"` 使用原版时间规则。VNC 中同一份 FSDB、2 ns 容差和上限 1，原版时间方式在第一对事务显示起点 10 → 8 ns、终点 12 → 10 ns。切换到屏蔽容差内时间差后，第一条差异为 21 ns 的候选侧新增。
- [ ] **多笔事务与身份规则。** 同 tick 不可区分的重复事务见批次 795，录制顺序模式和剩余阈值边界见批次 796。

新夹具 `test/fixtures/trace/vcs_transaction_verdi_timing_tb.sv` 以 `vcs -full64 -sverilog -debug_access+all -top tb` 编译，运行第二侧时加 `+candidate`。`WAVE_TEST_VCS_TRANSACTION_VERDI_TIMING` 指向包含两侧 FSDB 的目录。

最小夹具重新录制后，16 份原版导出的表格内容与扩展矩阵一致。类型检查、构建和 6 项定向测试通过。集中 Node 回归 321 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-tolerance-794` 的 `native/`、`reverse/`、`before.jsonl`、`crosscheck.log`、`after.log`、`fixture/native/repro.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 795

- [x] **同 tick 不可区分的事务按录制笔数比较。** 业务身份、开始和结束时间、比较属性及可用通道证据一致，且与同业务身份的相邻事务相隔超过起点容差时，两侧按各自录制顺序配对后缀。多录的前缀逐笔列为单侧新增或缺失。在 Verdi 停止方式下，差异达到阈值时完成这一组，再按已有规则处理紧随的配对行。严格停止仍在达到阈值时结束。MCP 验证了两侧多录、同一业务 ID 在后续 tick 变化、以及同 tick 同 ID 的不同属性。
- [x] **实录对照。** 批次 794 矩阵从 36/64 提升至 44/64。新矩阵以 VCS T-2022.06-SP2 录制，覆盖 1 对 3、2 对 3、2 对 4、等量及交换两侧，起止容差为 0 或 2 ns。56 项原版导出的起止时间、配对状态和行顺序有 48 项逐行一致。
- [ ] **大量同 tick 差异和业务身份冲突。** 当同 tick 组有两笔差异且阈值为 1 时，原版在候选侧多录的样本中把配对行排在前面，在基准侧多录的样本中从导出中省略整个同 tick 组。Workbench 保留原始事务及多录记录。该边界有 8 项未对齐。不同属性、不同业务身份的顺序配对继续跟踪批次 794。

新夹具 `test/fixtures/trace/vcs_transaction_same_tick_multiplicity_tb.sv` 以 `vcs -full64 -sverilog -debug_access+all -top tb` 编译。在 `ref2`、`ref3`、`cand2`、`cand3`、`cand4` 目录运行，`+count=N` 指定同 tick 笔数，候选侧加 `+candidate`。`cand-distinct` 使用 `+candidate +count=3 +distinguish`。`WAVE_TEST_VCS_TRANSACTION_MULTIPLICITY` 指向这些目录的上一级。

VNC 桌面验收上限为 1 时，差异图可从 10 ns 的候选侧新增跳到 20 ns 的属性差异，30 和 40 ns 的记录在两侧均保留为未比较。类型检查、构建和 7 项定向测试通过。集中 Node 回归 322 项通过、0 项失败、496 项按夹具配置跳过，涵盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-duplicates-795` 的 `native/`、`after.log`、`after.jsonl`、`focused.log`、`node.log` 和 `desktop/verified.json`，及 `/tmp/ww-transaction-tolerance-794/final-oracle.log`。

### 长期对齐批次 796

- [x] **FSDB 事务比较支持按录制顺序和开始时间配对。** 桌面新建比较与 Options 均可选择该模式，MCP 使用 `associationMode: "recordingOrder"`。业务 ID 可作为普通比较字段，其变化会出现在差异行。同起点记录笔数不同时，按各侧录制顺序配对后缀，多出的前缀单独显示。按业务身份和关系配对仍可选。VNC 验证了从业务身份切换至录制顺序、浏览新增和配对差异，再切回原业务身份配置。
- [x] **原版配对与阈值对照。** 使用 VCS T-2022.06-SP2 的同 tick 混合业务 ID、相同业务 ID 不同属性以及交换两侧录制的样本。Verdi T-2022.06-SP2 的 104 份结果有 92 份按行顺序、起止时间、配对状态和属性值一致。原 64 份中有 52 份一致，交换两侧后，同 tick 及独立容差窗口的 40 份结果均一致。
- [x] **原矩阵的剩余结果。** 8 份非零容差结果见批次 797，4 份同 tick 结果见批次 798。

VCS 夹具沿用批次 794 的 `vcs_transaction_verdi_timing_tb.sv`，新增 `tb.same` 流。最小夹具重新录制后，24 份原版导出的表格内容与扩展矩阵一致。类型检查、构建和 8 项定向测试通过。集中回归 323 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-recording-order-796` 的 `native.log`、`window-reverse/compare.log`、`workbench.jsonl`、`focused.log`、`node.log`、`fixture/native/repro.log` 和 `desktop/verified.json`。

### 长期对齐批次 797

- [x] **按剩余差异额度处理非零容差窗口中的配对。** 同一录制顺序窗口有一笔基准、两笔候选，候选分别早于和晚于基准，且只与这笔基准竞争。实测 Verdi 在剩余差异额度小于 2 时配对较早候选并显示较晚独有记录，额度充足时先显示较早独有记录，再配对较晚候选。Workbench 在录制顺序、Verdi 时间与停止方式同时启用时采用此规则，区分已比较前缀和未比较记录。
- [x] **原版矩阵和实际录波。** 批次 796 剩余的 8 份非零容差结果全部对齐。在 2、4 和 5 ns 容差下，扩充阈值 1–8 和 100，27 份 Verdi T-2022.06-SP2 导出在行顺序、边界时间、同一窗口的配对状态与属性值上均与 Workbench 一致。
- [ ] **继续核对其他配对规则。** 关闭结束时间比较和仅比较起止时间的实测见批次 800。两侧都有多笔可配对和其余字段组合仍需核查。

VCS 夹具继续使用批次 794 的 `vcs_transaction_verdi_timing_tb.sv`，增加 `tb.window` 流。用新夹具录制后，27 份原版导出的表格内容与扩展矩阵一致。VNC 验证了将阈值从 1 改为 3 时，20 ns 的基准从与 18 ns 候选配对切换为与 21 ns 候选配对。类型检查、构建和 9 项定向测试通过。集中回归 324 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-window-budget-797` 的 `native/`、`fixture/native/repro.log`、`crosscheck.log`、`expanded.log`、`workbench.jsonl`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 798

- [x] **同 tick 混合属性在剩余一条差异额度时保留相邻精确配对。** 在录制顺序、Verdi 时间和停止模式下，同一 tick 有两笔基准和三笔候选且记录存在差异时，按原版实测顺序检查相邻的时间和属性。先列出单侧记录并保留紧接的精确配对，完成该 tick 后继续已验证的停止规则。原 4 个样本已逐行一致。VNC 验证了阈值从 1 改为 2 时，配对方式发生变化，后续 30 和 40 ns 的两侧记录仍可查阅。
- [x] **独立扩展样本。** 以 VCS T-2022.06-SP2 录制同 tick 交错、精确匹配在首笔或中间、无精确匹配、等量和三笔对四笔等八种组合，分别带或不带更早的属性差异。五个阈值下，原版 Verdi 导出与 Workbench 的逐行一致数从 41/80 提升到 51/80。
- [x] **扩展矩阵余项。** 进入同 tick 组前额度已耗尽和额度充足时的配对见批次 799。

原有回归使用批次 794 的 `vcs_transaction_verdi_timing_tb.sv` 中的 `tb.same`。原 104 项矩阵复验逐行一致，含交换两侧后的额外容差结果。类型检查、构建和 9 项定向测试通过。集中回归 324 项通过、0 项失败、496 项按夹具配置跳过，涵盖现有 OpenTitan、Nova 和 Verilator 录波。

扩展矩阵的录制生成脚本和原版导出保存在 `/tmp/ww-transaction-same-tick-limit-798`。见 `generate.py`、`native/`、`crosscheck.log`、`after.log`、`prior-matrix.log`、`reverse.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 799

- [x] **额度耗尽前后的同 tick 配对。** 当更早的差异已经用尽额度，实测 Verdi 仍会完成同 tick 组中的一笔配对并输出同 tick 的候选侧记录。未继续比较的基准和后续候选保留为原始记录。额度充足时，若同 tick 的两笔基准和三笔候选存在已确认的前部对应关系，则优先保留该对应关系。当前规则在按录制顺序比较且同时启用 Verdi 时间与停止方式时生效。
- [x] **原版录波与桌面验收。** 批次 798 的扩展矩阵从 51/80 提升至 80/80，按行核对时间、配对状态、业务身份和属性。前期正反向矩阵中的 88 项复验一致。最小夹具重新录制后，20 份原版导出与扩展矩阵中的对应结果一致。VNC 验证了 4 ns 用尽差异额度后仍可看到 10 ns 配对与候选侧记录，并可展开同 tick 尚未继续比较的基准事务。
- [ ] **尚未覆盖的组合。** 更大同 tick 组、结束时间字段关闭及仅比较时间字段时的完整阈值行为，仍需单独验收。批次 795 记录的多录两笔且阈值为 1 的原版省略行为仍待核查。

新夹具 `test/fixtures/trace/vcs_transaction_same_tick_anchors_tb.sv` 以 `vcs -full64 -sverilog -debug_access+all -top tb` 编译。候选侧用 `+candidate`，带更早属性差异的版本额外用 `+prior`。`WAVE_TEST_VCS_TRANSACTION_SAME_TICK_ANCHORS` 指向含 `ref/`、`cand/` 和 `prior/` 三份 FSDB 的目录。

类型检查、构建和 10 项定向测试通过。集中回归最终通过 325 项，0 项失败，496 项按夹具配置跳过，涵盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-same-tick-limit-799` 的 `expanded.log`、`prior-matrix.log`、`fixture/native/repro.log`、`focused-final.log`、`node-final.log` 和 `desktop/verified.json`。

### 长期对齐批次 800

- [x] **仅比较起止时间时，按结束时间容差决定是否配对。** 在录制顺序和 Verdi 时间规则下，VCS 录波的 30–35 ns 基准和 29–30 ns 候选虽然起点在容差内，结束时间超差时仍分列两侧。达到差异阈值前后的记录顺序也与原版一致。Verdi T-2022.06-SP2 对照从 9/12 提升到 12/12。
- [x] **关闭结束时间比较后，属性仍可参与录制顺序比较。** 容差窗口有两笔候选争用同一基准时，阈值用尽附近可将窗口内记录分别显示为单侧。额度充足时可配对较晚候选。12 份原版结果逐行一致，修改前为 4/12。VNC 中用同一对 FSDB 从仅比较起止时间切换到比较起点及属性，确认 30 ns 与 29 ns 改为同一配对行。
- [ ] **其余字段组合。** 仅比较属性和结束时间加属性的进展见批次 801。仅比较起点时，实测原版按精确起点配对，非零容差下单侧记录的输出顺序仍有差异。仅比较结束时间以及多笔同起点的纯时间配对仍待核查。

VCS 录波沿用批次 797 的 `tb.window`。前期两组原版矩阵复验分别为 88/88 和 80/80。类型检查、构建和 11 项定向测试通过。集中回归 326 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-time-fields-800` 的 `native/`、`before.log`、`final.log`、`prior-matrix.log`、`expanded.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 801

- [x] **仅比较属性时，在单侧新增记录后重新配对。** 两侧起点各自可区分且笔数不等时，按唯一的属性匹配和录制顺序重新对齐。相邻的单侧新增和同窗口的属性变化按原版实测方式使用差异额度。原矩阵 12/12、交换两侧后 12/12、独立边界流 12/12 与 Verdi T-2022.06-SP2 逐行一致。
- [x] **结束时间与属性一起比较时应用结束容差。** 关闭起点比较后，结束时间在容差内的配对行保留原始结束时间，差异列表只报告实际超差或属性变化。原矩阵的此组结果从 1/12 提升到 4/12，独立边界流有 8/12 一致。
- [ ] **其他停止和配对组合。** 仅比较结束时间的进展见批次 802。结束时间与属性一起比较时的阈值停止、同 tick 的属性配对仍待核对。

独立末尾多录流的 24 项全部与原版一致。合并运行原版批处理时曾在该流终止，单独重跑得到全部 24 份导出。VNC 验证了阈值从 1 调到 2 后，18 ns 的候选侧新增和 20/21 ns 的属性差异仍被正确识别，未比较区随扫描完成而消失。类型检查、构建及 12 项定向测试通过。集中回归 327 项通过、0 项失败、496 项按夹具配置跳过，覆盖现有 OpenTitan、Nova 和 Verilator 录波。

证据见 `/tmp/ww-transaction-time-fields-800/final801.log` 及 `/tmp/ww-transaction-attribute-pairing-801` 的 `native/`、`reverse/`、`final.log`、`past-final.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 802

- [x] **仅比较结束时间时按结束容差配对。** 两侧结束时间按录制顺序递增且结束时间可用时，按照结束时间窗口配对，保留单侧原始记录以及已配对事务的实际时间差。原版 Verdi 模式对配对窗口内仅有候选侧新增的情况继续扫描。严格模式对单侧差异按普通差异计数。
- [x] **原版矩阵和桌面验收。** 原仅结束时间矩阵由 0/12 提升至 9/12，84 项字段组合累计 65 项逐行一致。VNC 使用同一 VCS 录波切换 2 ns 和 5 ns，确认 29/30 ns 和 50/55 ns 的记录由分列变为容差内配对，18 ns 的单侧记录继续显示。
- [ ] **扩展矩阵及仿真录制边界。** Verdi T-2022.06-SP2 扩展矩阵包含交换两侧、相同结束时间和不同阈值。214 份非空导出中 90 份逐行一致。正反两个 Verdi 批处理均在同 tick 流终止，后续流未纳入该矩阵。结束时间缺失、录制顺序与结束顺序相反，以及多笔相同结束时间下的选择仍待核对。低阈值和较大缺口的原版停止顺序仍有差异。

类型检查、构建及 13 项事务定向测试通过。集中回归 299 项通过、0 项失败、525 项按本批夹具配置跳过，包含 OpenTitan 和 Nova 仲裁录波及 Verilator 输出矩阵。

证据见 `/tmp/ww-transaction-time-fields-800/final802.log` 及 `/tmp/ww-transaction-end-time-802` 的 `native/`、`reverse/`、`final.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。

### 长期对齐批次 803

- [x] **按录制顺序比较嵌套事务的结束时间。** 结束时间逆序时，仍按基准侧录制顺序寻找候选侧容差内的下一笔。交换两侧能够改变竞争记录的配对。遇到单笔结束时间失配，Verdi 停止模式保留两侧的单侧记录和恢复配对的下一行。时间窗口和差异阈值选项见本机 `Verdi_Transaction_and_Protocol_Debug.pdf` 第 138–140 页。具体配对规则以本版实测为依据。
- [x] **相同结束时间的多笔记录按组末尾对齐。** 两侧有 2 笔和 3 笔时，保留笔数较多一侧的第一笔为单侧记录，再依序配对余下两笔。0、1、2 ns 容差和 1、2、100 的阈值在正反两侧均一致。严格停止模式在达到差异上限时结束。
- [x] **用 FSDB 录波终点比较未完成事务。** 原版以 50 ns 和 60 ns 两份录波各自的终点参加容差比较。未完成记录也能和 49 ns 已结束的记录在 1 ns 容差内配对。Workbench 保留事务的未完成状态，并返回实际用于比较的时间差。未定稿的 FSDB 继续报告录波未完成。
- [x] **结束时间精确比较的低阈值停止。** 本批 108 项逐行一致数由 18 提升到 101，扩展录波的 18 项有 16 项一致。剩余 9 项的差异集中在零容差、阈值 1 或 2 下的连续失配。后续批次 804 复跑 126 项全部逐行一致。

本批用 VCS T-2022.06-SP2 实际录制六个事务流。重新生成测试夹具时，将 `vcs_transaction_end_boundaries_tb.sv` 编译后的模拟器分别在 `ref`、`cand`、`long`、`mixed` 中运行。分别使用无参数、`+candidate`、`+candidate +long_capture`、`+candidate +close_near_end`。用 `WAVE_TEST_VCS_TRANSACTION_END_BOUNDARIES` 指向四个目录的共同父目录。

类型检查、构建和 11 项事务定向测试通过，1 项缺少夹具而跳过。集中回归 300 项通过、0 项失败、525 项跳过，包含 OpenTitan 和 Nova 仲裁录波及 Verilator 输出矩阵。批次 802 的 84 项字段组合复跑保持 65 项逐行一致。VNC 桌面验证了同一份嵌套事务流的 1 ns 和 2 ns 容差，以及终点分别为 50 ns 和 60 ns 的未完成记录在 1 ns 和 10 ns 下的配对变化。

证据见 `/tmp/ww-transaction-end-boundaries-803` 的 `native/`、`reverse/`、`open-duration/`、`mixed-end/`、`before.log`、`final-capture.log`、`extra.log`、`focused.log`、`final-node.log`、`desktop/verified.json` 和 `index-scale.log`，以及 `/tmp/ww-transaction-time-fields-800/rerun803.log`。

### 长期对齐批次 804

- [x] **仅比较结束时间且容差为零时的阈值停止。** 扫描完整缺口时按侧列出单侧记录。差异额度不足时，保留两侧交替扫描的记录，以及在当前窗口已经恢复配对的记录。Workbench 将余下事务保留在未比较区。Verdi 桌面实测会显示达到差异阈值的提示，导出仍以两侧的颜色标记和文本前缀列出余下记录。
- [x] **原版导出与桌面验收。** Verdi T-2022.06-SP2 新矩阵 238 项逐行一致，覆盖起始及中间缺口、单侧与双侧缺口、找不到下一配对和交换两侧。批次 803 的 126 项复跑全部一致。VNC 中把上限从 2 改到 3，未比较记录从每侧 3 笔降至每侧 1 笔。上限为 4 时比较完整。严格停止模式也在同一真实 VCS 夹具下复验。
- [ ] **非零结束容差与连续缺口。** 批次 802 的 84 项字段组合复跑保持 65 项一致。该组仅比较结束时间的剩余 3 项均使用 2 ns 容差。批次 802 的另一组 214 项扩展结果从 90 项提升到 167 项逐行一致。余下包括 5 项零容差的多笔连续缺口、42 项非零容差窗口。结束时间加属性、仅起点等未完成组合仍见批次 800–802。

新回归使用 `vcs_transaction_end_boundaries_tb.sv` 的 `tb.stopgap`。原版在批量切换到没有匹配结束时间的流时发生异常退出，分进程复跑已补齐该流及后续流的导出。原版探针、录波生成脚本、扫描停止截图，以及 Workbench 桌面和定向测试记录见 `/tmp/ww-transaction-exact-stop-804` 的 `setup.py`、`native/`、`reverse/`、`verify-native/`、`final.log`、`focused.log` 和 `desktop/verified.json`。批次 803 复跑见 `/tmp/ww-transaction-end-boundaries-803` 的 `final804.log` 与 `ext804.log`，批次 802 扩展复跑见 `/tmp/ww-transaction-end-time-802/stop804.log`。

类型检查、构建及 13 项定向测试通过。集中回归 301 项通过、0 项失败、525 项按夹具配置跳过，包含真实 OpenTitan 和 Nova 仲裁录波及 Verilator 输出矩阵。集中回归日志为同目录的 `node.log`。

### 长期对齐批次 805

- [x] **非零结束容差下的多笔配对选择。** 仅比较结束时间且两侧结束时间单调时，如果下一对仍可在容差内匹配，允许当前记录与窗口内较晚的一笔配对。若基准侧有多笔相同结束时间，且这组记录后紧接着失配窗口，保留较早的精确配对，把组内剩余记录带入下一窗口。严格模式沿用同一配对，在达到阈值时停止。
- [x] **真实录波和桌面验收。** VCS T-2022.06-SP2 录制 30 个事务流。按 1、2、4、5、6 ns 比较并交换双侧，300 项 Verdi 导出全部逐行一致。原版批量切换流出现异常退出，使用分进程重跑补齐 86 份导出。VNC 在交换双侧后把结束容差由 4 ns 调至 5 ns，确认原本单列的 21 ns 基准事务改为与 20 ns 候选配对。5 ns 时只剩 18 ns 基准侧的单侧记录，阈值为 1 时也完成扫描。
- [ ] **连续失配窗口的低阈值输出。** 批次 802 的 214 项扩展矩阵从 167 项提升到 173 项逐行一致。重新独立跑两个流及正反两侧，168 项中 126 项逐行一致，其中 5 项原版只导出表头。剩余的有效导出涉及连续失配的交替扫描、阈值判断及是否展示恢复配对的事务。批次 803 的 126 项与批次 804 的 238 项复验全部一致。

原版探针、分进程重跑日志和 VNC 证据见 `/tmp/ww-transaction-end-tolerance-805` 的 `compete/setup.py`、`compete/native/`、`compete/reverse/`、`compete/replay-all.log`、`final805.log`、`focused.log` 与 `desktop/verified.json`。扩展复跑见 `/tmp/ww-transaction-end-time-802/final805.log`。

类型检查、构建和 13 项定向测试通过。集中回归 301 项通过、0 项失败、525 项按夹具配置跳过，包含 OpenTitan、Nova 仲裁录波及 Verilator 输出矩阵。同目录下的 `node.log` 保存了回归结果。

### 长期对齐批次 806

- [x] **非零结束容差下的连续缺口与阈值。** 对有序结束时间、两边各有至多两笔失配的连续比较窗口，按差异额度切换整组输出或交错扫描。在阈值内保留可恢复的配对，并把余下记录留在未比较区。包含窗口开头额外出现一笔候选事务、交换双侧及最后一对事务的情况。
- [x] **真实 VCS 录波与 Verdi 对照。** 12 个独立事务流按 1、2 ns 容差和 1、2、3、4、5、6、100 的差异阈值试验，交换双侧后 336 项导出全部逐行一致。含有 3 个以上单侧缺失记录或末尾仍有失配的情况继续使用现有扫描规则。VNC 对同一对 FSDB 在 2 ns 容差下把阈值从 1 调为 4，未比较记录从每侧 2 笔降到 0。
- [ ] **更长的连续缺口及字段组合。** 批次 802 的 214 项复跑从 173 提升到 197，余下 17 项均在另一个有较大缺口或尾部失配的事务流，含 4 项原版只导出表头。84 项字段组合从 65 提升到 68，单选结束时间的 12 项全部一致。单选起点和结束时间加属性各有 8 项仍待对齐。

类型检查、构建和 13 项 FSDB 定向测试通过。录波脚本、原版导出和桌面验收见 `/tmp/ww-transaction-gap-order-806` 的 `setup.py`、`native/`、`reverse/`、`replay806.log`、`focused.log`、`desktop/verified.json`。旧矩阵复跑见 `/tmp/ww-transaction-end-time-802/replay806.log` 和 `/tmp/ww-transaction-time-fields-800/replay806.log`。

集中回归 301 项通过、0 项失败、525 项按夹具配置跳过，包含 OpenTitan、Nova 仲裁录波及 Verilator 输出矩阵。回归日志见同目录的 `node.log`。

### 长期对齐批次 807

- [x] **只比较起点时的容差与差异排序。** Verdi T-2022.06-SP2 要求起点相等才配对。在差异额度充足时，容差用于确定单侧候选是否属于当前基准窗口。非零容差下，阈值为 1 或 2 时，开头的失配窗口会继续列出两侧已扫描记录。严格停止模式在阈值处停止。
- [x] **真实 VCS 录波对照。** 对 `tb.window`、`tb.boundary`、`tb.same` 正反比较，覆盖 0、1、2、3、5 ns 容差和 1、2、3、4、5、100 的差异阈值。180 项逐行一致数从 100 提升到 138。同 tick 多笔事务的 60 项全部一致。VNC 确认 2 ns 容差时，阈值从 1 调至 100 后，未比较区从每侧 4 笔降到 0，21 ns 候选排在 20 ns 基准之前。
- [x] **多窗口停止。** 本批余下的 42 项均出现在阈值为 3、4 或 5 时，批次 808 已复跑对齐。84 项字段组合由 68 提升到 74，单选起点由 4 提升到 10。结束时间加属性仍有 8 项差异。

类型检查、构建及 14 项 FSDB 定向测试通过。证据见 `/tmp/ww-transaction-start-only-807` 的 `native/`、`reverse/`、`before.log`、`final.log`、`focused.log` 和 `desktop/verified.json`。84 项字段组合复跑见 `/tmp/ww-transaction-time-fields-800/final807.log`。

集中回归 302 项通过、0 项失败、525 项按夹具配置跳过，包含 OpenTitan、Nova 仲裁录波及 Verilator 输出矩阵。回归日志为同目录的 `node.log`。

### 长期对齐批次 808

- [x] **仅比较起点时的连续窗口停止。** 先处理容差内的连续窗口，再按剩余差异额度决定停止前显示的记录。包含较早的单侧候选、夹在两笔基准起点之间的候选，以及达到阈值后能够恢复的下一对精确匹配。严格停止仍使用通用比较路径。
- [x] **两组 Verdi 对照。** 批次 807 的 180 项全部一致。8 个新增 VCS 事务流覆盖起点偏移、候选插入、基准插入、前置匹配、途中匹配和尾部记录，交换比较两侧并遍历容差与阈值后 512 项全部一致。原版批量切换流时发生异常退出，将余下流分别重跑后取得完整导出。VNC 验证 2 ns 容差下切换阈值 3 和 5，首批失配窗口的显示顺序随阈值改变，余下记录仍可在未比较区查看。
- [x] **原有字段组合。** 旧 84 项矩阵由 74 提升到 76，其中单选起点 12 项全部一致。余下 8 项是同时比较结束时间及属性时的差异阈值行为，批次 809 已复验对齐。

通过类型检查、构建和 14 项 FSDB 定向测试。集中回归 302 项通过、0 项失败、525 项按夹具配置跳过，覆盖 OpenTitan、Nova 和 Verilator。证据见 `/tmp/ww-transaction-start-stops-808` 的 `setup.py`、`native/`、`reverse/`、`final.log`、`focused.log`、`node.log`、`desktop/verified.json`，以及 `/tmp/ww-transaction-start-only-807/final808.log` 和 `/tmp/ww-transaction-time-fields-800/final808.log`。

### 长期对齐批次 809

- [x] **结束时间和属性一起比较时的阈值。** 按录制顺序比较且关闭起点比较时，Verdi 模式保留达到差异阈值前后已经扫描的配对。若在差异额度用尽时遇到候选侧插入，使用结束容差判断能否完成当前配对。末笔同时出现结束时间和属性差异时，可按两侧单独列出。严格停止在设定的差异行数处停止。
- [x] **真实 VCS 录波与 Verdi 对照。** 原始字段组合矩阵由 76/84 提升到 84/84。新增 7 个录波流覆盖仅属性变化、仅结束时间变化、交替变化、完全匹配段和中间插入。遍历 0、1、2 ns 容差、6 档差异阈值及双向比较，252 项从 163 项提升到 250 项逐行一致。原版批量切换流异常退出后，单独复跑补齐了导出。VNC 验证在 0 ns 容差及阈值 1 下，20 ns 基准与 18 ns 候选配对。在 2 ns 容差及阈值 2 下，18 ns 候选单独列出，20 ns 基准改与 21 ns 候选配对。
- [ ] **同 tick 属性配对和末笔展示。** 新矩阵余下两项都是基准侧插入后，零容差、阈值 4 或 5 时，末笔在原版扫描表与 Workbench 未比较区的展示顺序差异。批次 801 的 131 项扩展矩阵复跑有 60 项一致。重复属性与同 tick 的配对、正反两侧各一个非重复边界仍待对齐。

类型检查、构建和 15 项 FSDB 定向测试通过。集中回归 303 项通过、0 项失败、525 项按夹具配置跳过，覆盖 OpenTitan、Nova 和 Verilator。证据见 `/tmp/ww-transaction-end-attrs-809` 的 `setup.py`、`native/`、`reverse/`、`before.log`、`second.log`、`focused.log`、`node.log`、`desktop/verified.json`，以及 `/tmp/ww-transaction-time-fields-800/second809.log` 和 `/tmp/ww-transaction-attribute-pairing-801/second809.log`。

### 长期对齐批次 810

- [x] **关闭起点比较时，同 tick 事务仍以组为单位对齐。** 处理两侧分别为 2 笔和 3 笔的同 tick 组，覆盖相同属性、同一 ID 下不同属性、以及属性匹配顺序交叉。只比较属性和同时比较结束时间时分别按照原版实测输出，在离开同 tick 组后继续按正确的事务配对。
- [x] **双向录波对照。** 三组 VCS FSDB 使用 `user_id` 和 `payload`，覆盖两种字段组合、三档容差和四档阈值，144 项 Verdi 导出全部逐行一致。批次 801 的 131 项矩阵由 60 项提升到 129 项。前一批的 84 项基本矩阵和 252 项结束时间加属性矩阵复跑分别为 84/84、250/252。VNC 确认关闭结束时间字段后，10 ns 组中原本以差异配对的行改为单侧显示，20 ns 的配对仍正确。
- [ ] **较大同 tick 组和选择字段的边界。** 当前核查覆盖 2 对 3 笔及其反向，单选属性仅做了原版探针。非重复流的两个低阈值边界和两处末笔展示顺序仍见批次 809。

类型检查、构建和 16 项定向测试通过。集中回归 304 项通过、0 项失败、525 项按夹具配置跳过，覆盖 OpenTitan、Nova 和 Verilator。证据见 `/tmp/ww-transaction-same-tick-attrs-810` 的 `native/`、`reverse/`、`selection/`、`verified.log`、`focused.log`、`node.log` 和 `desktop/verified.json`。批次 801 的复验见 `/tmp/ww-transaction-attribute-pairing-801/verified810.log`。

### 长期对齐批次 811

- [x] **从 Trace X 结果添加直接扇入。** 桌面和 `wave_trace_x_fanin` 现可按活动或静态依赖添加根信号和一级输入。多级展开仍可选。用同一 VCS FSDB 和 KDB 在 Verdi T-2022.06-SP2 执行 Temporal Flow 文件夹的原生扇入命令。活动模式的信号集合为 `culprit`、`prepared` 和 `choose_a`，全部模式多一个 `b`。Workbench 的 Verdi SDK 和独立 FSDB 读者均得到相同集合。VNC 中两种添加均把 A 游标定位到 4 ns。Workbench 仍显示活动边的采样证据状态。
- [x] **从断言注解精确跳到大 tick。** 断言操作选择器使用查看器已有的整数 tick 路径。用模拟的注解报告和真实 VCS FSDB、KDB，在 VNC 选择 `q` 后，波形添加 `q` 并从 `9007199254740992` 精确移动到 `9007199254740993` ps。此项验证覆盖报告到波形的跳转。原生 Verdi 生成这一时间规模的断言报告仍待验收。
- [ ] **原生扇入显示余项。** Verdi 导出中还有独立信号组、颜色和标记。直接模式已核对信号集合，原生 Trace X 菜单入口和分组标记仍待核对。

类型检查、构建、定向测试通过。集中回归 305 项通过、0 项失败、524 项按夹具配置跳过，覆盖 OpenTitan、Nova 和 Verilator。原版导出、双后端结果和桌面证据见 `/tmp/ww-trace-direct-811` 的 `native/_nWave2.rc`、`native-active/_nWave2.rc`、`fanin.jsonl`、`independent.jsonl`、`desktop/verified.json` 和 `node.log`。

### 长期对齐批次 812

- [x] **在波形中分组显示 Trace X 的直接扇入和观测时间。** 波形组按追踪模式、根信号和事件命名，并区分已确认、可能活动和仅有静态依赖的信号。时间标记使用已记录的观测时间，保留 B 游标。VCS 同一份 FSDB 和 KDB 的原版导出显示，活动组标记在 0、4 ns，全部组另含 `b` 的 2 ns 记录。VNC 验证 Workbench 两种操作得到对应的信号和时间标记，A 定位在 4 ns，B 保留在 8 ns。
- [x] **核查多组显示和行内标记差距。** 原版导出可在活动和全部两组各保留一份信号并在每行定位。该批 Workbench 使用全局时间标记并将重叠信号移入最新组。多行显示、行内标记和原版菜单实测见批次 813。

类型检查、构建和 VCS 定向测试通过。原版导出、Workbench MCP 输出及 VNC 验收见 `/tmp/ww-trace-groups-812` 的 `native/_nWave2.rc`、`direct.jsonl`、`focused.log` 和 `desktop/verified.json`。

### 长期对齐批次 813

- [x] **每次直接扇入独立分组并保留行内观测。** 活动和全部组可以同时保留同一物理信号，并共用后端的波形读取。再次执行同一操作会新增编号组。点击行上的观测标记可把 A 光标移到对应时间并保留 B。波形工程和 Workbench Tcl 可保存、重开这些行及标记。
- [x] **核对原版结果菜单及重复分组。** 本机 Verdi 手册的印刷页 779 列出两种添加动作。在真实 VCS 夹具中，从原生 Trace Active X Results 选择初始块根因 `x_fanin_tb.a@4` 后分别执行两个菜单动作，nWave 保留两行 `a`。另从 Temporal Flow 对 `culprit@4` 依次执行活动、全部、活动，原版生成三个组，两个活动组的时间为 0 和 4 ns。全部组在只添加活动和全部两组时还记录 `b@2`，再次添加活动组后的原版导出保留 `b` 行但其标记消失。Workbench 保留原有组的观测标记。
- [ ] **对照原版菜单对非终止根因的可用范围。** 原版结果菜单实测覆盖初始块根因。多输入扇入对照来自同一录波的 Temporal Flow 文件夹。继续核对带可展开路径的原生 Trace X 结果菜单。

类型检查、构建和 12 项浏览器测试通过。集中 Node 回归 305 项通过、0 项失败、524 项按可用夹具跳过，覆盖 OpenTitan、Nova 和 Verilator。VNC 用真实 FSDB 保存并重开三个组共十个行内标记，点击 `choose_a` 标记后 A 为 0 ns，B 为 8 ns。原版重复分组、原生结果菜单和 Workbench 证据见 `/tmp/ww-trace-rows-813` 的 `native/_nWave2.rc`、`menu/tested.png`、`menu/after-both.png`、`desktop/verified.json`、`ui-final.log` 和 `node.log`。

### 长期对齐批次 814

- [x] **从单信号 Trace X 的根因行添加直接扇入。** 波形动作使用所选根因的实际录波位、时刻和变化序号。按声明合并的根因先选择具体位。若追踪指定了执行录制，扇入也使用该录制并保留已录历史。
- [x] **用同一 VCS 波形核对 X 进入和保持期间。** 在 4 ns 和 5 ns 从 `one` 查出 `a@4 ns`。VNC 在单信号结果选中 `a` 后，活动和全部模式分别生成只有 `a` 的组，行内记录为 4 ns，A 定位到 4 ns，B 留在 8 ns。原版 Trace Active X 在 5 ns 使用 `-traceNonTrigX` 也报告初始块根因 `a@4 ns`。同一根因在 4 ns 的两个原版菜单动作见批次 813。
- [ ] **原版可展开根因的扇入菜单。** 对同一夹具限制到 `-maxLev 1` 时，原版停在时序流图，未生成可选根因报告。仍需要能产生可展开根因行的样本。

类型检查、构建和 VNC 验收通过。集中回归初跑 304 项通过、1 项失败、524 项跳过。唯一失败来自启动时提前创建菜单图标，已移到命令打开时创建。修复后侧栏、VCS 扇入和槽末 Trace X 定向复跑均通过。证据见 `/tmp/ww-x-result-actions-814` 的 `native/held.rst`、`native/limit.log`、`desktop/verified-held.json`、`verify-final.log` 和 `node.log`。

### 长期对齐批次 815

- [x] **裁剪和导出保留重复追踪行。** 同一物理信号在多个组中按所选行分别导出，共用一次录波查询。JSON、CSV 和 PNG 保留选区内的观测位置，VCD 以注释保留原始 tick 和组名。恢复交互分组仍使用波形工程。VNC 打开真实 VCS 工程后导出三份分别分组的 `culprit`、共十个行内观测，并检查 PNG 文件。浏览器另校验了两组独立标记的像素。
- [x] **VCD 默认保留有序录波的同 tick 变化。** 对真实 VCS FSDB，Verdi SDK、独立读者和原版 `fsdb2vcd -seq` 在 4 ns 的七次跨信号变化逐项一致。Workbench 从 4 ns 开始裁剪时先输出之前的值，再保留边界的七次变化，原版 `-bt 4ns` 从该 tick 的最终值初始化。重开裁剪的 VCD 并查询，两个信号各自的变化仍完整。大 tick 以整数计算相对时间戳，验证相隔一 tick 的变化保留。
- [x] **录波格式及读者边界。** 跨信号排序使用已录序号，缺少序号时报告各信号自身的顺序。只有槽末值的录波报告稳定值。本批本地旧二进制曾拒绝多声明快照的裁剪录波，默认独立读者已于批次 816 更新复验。

类型检查、构建、定向 Node 与浏览器测试通过。集中回归 305 项通过、0 项失败、525 项按夹具配置跳过，包含 OpenTitan、Nova 和 Verilator。记录见 `/tmp/ww-wave-clip-815` 的 `original/comparison.log`、`native-start4.vcd`、`reopen.log`、`desktop/verified.json`、`desktop/clip.png`、`focused-final.log`、`ui-final.log` 和 `node.log`。

### 长期对齐批次 816

- [x] **更新默认独立读者并验收裁剪 FSDB。** 本地默认二进制仍使用单快照实现，当前 Rust 源码已包含多快照解析。用锁定依赖的 release 构建更新本地默认入口。两个裁剪和两个保留完整声明的 VCS 变体，信号及宽度、采样变化和事件序号均与 Verdi SDK 一致。扩展原有 VCD 专项，让两种后端对裁剪样本都验证跨信号顺序。
- [x] **实际从独立读者执行 Trace X 和裁剪。** VNC 直接打开有序裁剪 FSDB，以槽末模式在 4 ns 找到 `data[3][5]` 的第 3 次变化，片段值为 `00x1`。从同一窗口读取裁剪结果，保留该 tick 的变化和序号。

集中回归 310 项通过、0 项失败、520 项按夹具配置跳过，覆盖 OpenTitan、Nova 和 Verilator。Rust 测试 18 项通过、1 项忽略。记录见 `/tmp/ww-fsdb-refresh-816` 的 `build.log`、`*-trace-{verdi,built}.json`、`focused-installed.log`、`node.log`、`native-test-final.log` 和 `desktop/verified.json`。本地二进制是构建产物，由现有打包流程生成。

### 长期对齐批次 817

- [x] **从旧录波工程运行至已保存的仿真断点。** 波形右键菜单和命令面板可选择当前工作区的标准 `launch.json` 配置。保存并核对工程断点后，将工程路径传给本次启动，并直接运行到断点。在多根工作区按工作区名称区分同名配置，变量替换沿用所选配置的文件夹。
- [x] **实际 VCS 和新录波验收。** VNC 单根和双根工作区均在 3 ns 命中旧工程的绝对时间断点，命中后打开新会话的完整实时波形编辑器。双根工作区从独立的仿真目录启动，校验旧 FSDB 摘要。停止后 Verdi `fsdb2vcd -seq` 可读取该次仿真新写的 FSDB。原版工程断点的互导和停点对照见批次 439。
- [x] **新入口的其余验收。** 实际 Verilator harness、VCS UCLI 与检查点启动见批次 818。精确时间和槽内暂停沿用所选仿真后端的能力。

类型检查、构建、3 项浏览器测试和 4 项定向 Node 测试通过。集中回归 310 项通过、0 项失败、520 项按夹具配置跳过。记录见 `/tmp/ww-wave-launch-817` 的 `verified.json`、`verified-single.json`、`live.png`、`rerun.vcd`、`browser.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 818

- [x] **恢复检查点后跳过已过期的绝对时间断点。** OpenTitan 仲裁器的 Verilator harness 从 5 ns 恢复，旧工程保存了 3 ns 和 7 ns 两个断点。修复前 3 ns 断点在 5 ns 误触发，修复后直接命中 7 ns。定向 DAP 回归还核对恢复后的仲裁值与原始仿真相同。
- [x] **四条桌面启动路径通过。** VNC 从旧录波工程选标准 `launch.json`。VCS UCLI 冷启动在 3 ns 停住，从 4 ns 检查点恢复后在 6 ns 停住。OpenTitan Verilator 冷启动在 3 ns 停住，从 5 ns 检查点恢复后在 7 ns 停住。恢复运行生成的 VCS FSDB 由 Verdi 读取到计数 0–5。Verilator 断点按 harness 的采样时刻判定。

类型检查、构建与 OpenTitan 仲裁器 DAP 定向测试通过。VCS UCLI 的绝对及相对时间断点归档测试均通过。集中回归 311 项通过、0 项失败、519 项按夹具配置跳过。记录见 `/tmp/ww-checkpoint-launch-818` 的 `before.log`、`focused.log`、`ucli-history.log`、`node.log`、`vnc/verified.json` 和 `restored-native.vcd`。

### 长期对齐批次 819

- [x] **VCS UCLI 启动时打开完整实时波形。** 标准 `launch.json` 选择 `waveformView: "editor"` 或 `"docked"` 时，从启动或恢复位置采集 `signals` 列表。复用 VCS 的值变化监视，无法读取的信号逐条报告。VNC 冷启动在 3 ns 停住时编辑器显示 `count=2`，检查点恢复后在 6 ns 停住时底部波形显示 `count=5`。
- [x] **反向移动后开启新一轮波形。** VNC 从 6 ns 反向到 5 ns，打开第二轮波形并存成可重开的证据工程，首个样本为 `count=4`。每轮以各自开始采集的时间为准。真实 VCS DAP 测试还确认启动和跨目录恢复的实时采样，以及 Verdi 可读取原生续写的两份 FSDB。
- [x] **紧凑面板接入。** VCS UCLI 自动采集覆盖完整编辑器、底部波形及紧凑面板。紧凑面板的验收见批次 820。实时采集从当前运行位置开始，完整历史由原生 FSDB 提供。

类型检查、构建和 VCS DAP 定向回归通过。集中回归 311 项通过、0 项失败、519 项按夹具配置跳过。记录见 `/tmp/ww-ucli-live-wave-819` 的 `vnc/verified.json`、`vnc/reverse-wave.waveproj`、`vnc/reverse-wave.samples.vcd`、`focused.log` 和 `node.log`。

### 长期对齐批次 820

- [x] **紧凑实时面板跟随 VCS UCLI。** 使用默认视图或指定 `waveformView: "panel"` 时，面板显示 `signals` 的当前采集。VNC 通过标准 `launch.json` 从旧工程启动，冷启动停在 3 ns 并看到 0–3 ns，检查点恢复后停在 6 ns 并看到 4–6 ns。
- [x] **从面板切换到同一份完整波形。** 从 6 ns 反向到 5 ns 后面板切到第二轮采集。点击“打开完整波形”打开相同的第二轮。在同一桌面随后运行 OpenTitan 的 Verilator 夹具，面板和完整编辑器切到新的仿真会话。
- [x] **保留同刻变化。** 紧凑面板按 tick 显示最终采样并延续已有信号的值。完整采集和导出保留已录制的同 tick 变化。测试另核对了后加入的信号在其首个样本之前没有值。

类型检查、构建和 3 项定向测试通过。集中回归 311 项通过、0 项失败、519 项按夹具配置跳过。新增的紧凑面板用例在定向测试中运行。记录见 `/tmp/ww-ucli-compact-820` 的 `vnc/verified.json`、`vnc/switch.log`、`focused.log` 和 `node.log`。

### 长期对齐批次 821

- [x] **在紧凑实时面板动态加采。** 标准 `launch.json` 的 VCS UCLI 会话可以无预设信号启动。在暂停时输入完整 HDL 路径即可添加并显示信号。VCS VPI 会话复用原有的加采及实例信号查询能力。VNC 验证 VCS UCLI 在 3 ns 加采 `count`、5 ns 加采 `aux_count`，旧信号仍在同一面板。VCS VPI 紧凑面板通过同一按键添加了 `clock_tb.d`。
- [x] **保留各轮的采集区间。** VCS DAP 验证第一轮中的 `aux_count` 在 4 ns 没有样本，5 ns 从 108 开始，7 ns 为 112。反向到 4 ns 后，新一轮从 106 开始，旧一轮保留至 7 ns。VNC 点击“打开完整波形”进入含两个信号的第二轮。
- [x] **与 Verdi 动态录波对照。** 本机《Verdi SVTB Interactive Simulation Debug User Guide》印刷页 84–85 说明动态录波从当前仿真时间开始。关闭夹具自动录波后，原版 Verdi 在 5 ns 暂停时读到 108，通过仿真控制台加采 `aux_count`。导出的原生 FSDB 从 5 ns 开始，记录的是同一时刻继续执行后的 110。Workbench 在添加时立即记录暂停值 108，继续后可保留已观测的同 tick 变化。紧凑面板显示每 tick 的最后一个采样值。
- [x] **补充选择入口。** 手册覆盖 HDL 源码、实例端口和层次浏览器。Workbench 对应入口和原生录制对照见批次 822。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖实际 OpenTitan、Nova、VCS 与 Verilator。原版 Verdi 对照和 VS Code VNC 证据见 `/tmp/ww-live-add-821` 的 `native/oracle/inter.vcd`、`native/oracle/verdiLog`、`desktop/verified.json`、`desktop/vcs-add.png`、`desktop/vpi-add.png` 和 `node.log`。

### 长期对齐批次 822

- [x] **从真实仿真层次选信号和端口。** 暂停的 VCS UCLI 会话按层列出已展开的设计实例、直属信号和端口。点击或拖放信号即可开始采样，拖放实例可一次加采端口。目录直接读取仿真器的设计信息，支持调试工程未录制的信号。
- [x] **从 HDL 源码选择并绑定具体实例。** VS Code 源码命令使用选中的 HDL 名称，通过运行中的层次选择具体实例。同一模块存在两个实例时，本例分别绑定 `left.hidden` 和 `right.hidden`。VNC 在 3 ns 拖放右侧实例的三个端口，5 ns 拖放左侧内部信号，7 ns 通过源码命令加采右侧内部信号。完整波形包含两侧信号，DAP 另核对了左侧内部信号在 5 ns 之前未采集。
- [x] **Verdi 原生录制对照。** 本机 Verdi T-2022.06-SP2 连接同一份 VCS 构建，在 3、5、7 ns 通过仿真控制台分别加采右侧端口、左侧内部信号、右侧内部信号。原生 FSDB 导出逐信号确认首个 tick 一致。暂停初值与继续执行后的同 tick 值受采样阶段影响，边界见批次 821。
- [x] **层次范围。** 本批的批量入口覆盖单个实例的直属端口。递归加采与源码编辑器直接拖放的复核见批次 823。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-pick-822` 的 `desktop/steps.json`、`desktop/ports.png`、`desktop/source.png`、`dap.log`、`native/inter.vcd` 和 `node.log`。

### 长期对齐批次 823

- [x] **按深度递归加采。** 在 VCS UCLI 的实时面板选中实例或 `generate` 层次，通过“按层次添加信号”输入深度。1 层采直属信号，2 层含直属子实例，0 表示所有层。拖放该操作也可选择深度。VCS UCLI 把夹具的 `bank[0]` 对象列在父实例下面，Workbench 按完整路径恢复它的独立层次。
- [x] **逐信号核对原生 FSDB。** 同一份 VCS 构建在 3 ns 分别按深度 1、2、3、0 动态录制，有 3、7、11、14 个信号路径，与 Workbench DAP 返回一致。本机 Verdi T-2022.06-SP2 的交互控制台另录了深度 0，导出的层次和声明与 VCS UCLI 一致。Workbench 保留各信号开始采样前的空白，回到 2 ns 开启的新一轮恢复已选通道。
- [x] **实测桌面与容量边界。** VNC 在 3 ns 加采顶层及下一层，在 5 ns 从 `bank[0]` 递归加采并切换到完整波形。另用 130 条可读信号触发当前 128 通道上限，原有时钟采集保持可用，仿真可继续到 5 ns。
- [ ] **源码拖放与数据类别。** VNC 用实际 VS Code 编辑区的选中文本跨面板拖放，实时面板未收到 `drop` 事件。已验收的源码右键命令仍可绑定实际实例。原生 FSDB 的数组、对象和类型过滤选项仍需单独核对。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-depth-823` 的 `dap.log`、`native-verdi/inter.vcd`、`desktop/steps.json`、`desktop/hierarchy-depth.png`、`desktop/source-drag.json`、`wide/limit.log` 和 `node.log`。

### 长期对齐批次 824

- [x] **按数据类别加采。** VCS UCLI 层次加采默认选择普通信号。可另外选择 packed 多维数组、固定大小的 memory 和 unpacked 数组、结构体与联合体成员。与原版 `+mda` 一致，选择 memory 和 unpacked 数组也包含 packed 多维数组。采集使用 HDL 下标及成员路径，负下标和嵌套联合体成员有独立通道。
- [x] **对照原版录制。** 同一 VCS 构建的默认、`+packedmda`、`+struct`、`+mda`、`+all` 分别录到 3、5、10、11、18 个信号路径。Workbench 与 Verdi 工具导出的路径及 4、5、6 ns 的值逐条一致。原版 Verdi 交互控制台的 `+all` 录波也确认了 18 个声明。Workbench VCD 导出的路径和采样起点通过核对，声明中的 packed 范围仍沿用实时 VCD 的位宽表示。
- [x] **桌面验收。** VNC 在 3 ns 选择数组类别并显示 11 条信号，在 5 ns 追加结构体和联合体成员至 18 条，随后进入同一轮完整波形。批次 823 的实例及 `generate` 深度对照也复验。
- [ ] **其余原生类别。** 类对象的句柄及成员采集见批次 828–830。固定对象 ID 的其余生命周期边界见批次 830。packed 声明范围、固定聚合数组及动态容器分别见批次 825、826、827。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-types-824` 的 `dap-final.log`、`native-verdi/inter.vcd`、`desktop/steps.json`、`desktop/categories.png` 和 `node-final.log`。深度复验证据见 `/tmp/ww-live-depth-823/dap-824-final.log`。

### 长期对齐批次 825

- [x] **保留仿真器报告的一维 packed 声明范围。** VCS UCLI 和 VPI 的完整实时编辑器与 VCD 导出使用实际 HDL 左右边界。UCLI 在叶切片的局部声明缺少范围时，从父 packed 数组保留最后一维，并核对其宽度。VCS 两个入口均导出了升序 `[4:7]`、负下标 `[-2:1]` 和降序 `[15:12]`。
- [x] **对照 Verdi 与重开工程。** 批次 824 的原生 FSDB 转换结果中，普通向量、两条 packed 子向量、两条 memory 元素、结构体和联合体成员共九个范围与 Workbench 导出一致。DAP 复验反向后新一轮采集。VNC 在完整波形展开 `vector_value[4:1]` 得到位 4、3、2、1，追加 `memory_value[-1][3:0]` 并按实际下标展开。保存及重开 `.waveproj` 后仍关联原有三个通道及采样起点。
- [ ] **范围边界。** 单通道表示整个多维 packed 值时仍使用平坦位宽。UCLI 未报告 enum 底层范围时也使用已观测位宽。类及动态容器的完整声明形状仍待核查。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。用当前 VPI 探针重建夹具后，两个 VPI 定向测试通过。验证记录见 `/tmp/ww-live-range-825` 的 `dap.log`、`directions.log`、`vpi-rebuilt.log`、`desktop/steps.json`、`desktop/proof.waveproj`、`desktop/proof.samples.vcd` 和 `node.log`。

### 长期对齐批次 826

- [x] **采集固定数组中的结构体和联合体成员。** 使用实际元素声明解析 UCLI 简化的数组类型，再展开嵌套成员、成员数组与 packed 子向量。保留数组下标及向量方向。多维 packed 子向量可从最近具有声明范围的祖先查到负下标，即使外面还有 unpacked 数组。
- [x] **核对六种原生录波配置。** 默认、`+packedmda`、`+struct`、`+mda`、`+packedmda+struct`、`+all` 分别匹配 1、1、1、5、5、29 条路径。原生与 Workbench 逐条比较 4、5、6 ns 值。Workbench 导出路径也逐条核对，反向后的新一轮保留已选信号的实测声明范围。
- [x] **桌面及原版 Verdi。** VS Code VNC 通过正式的层次加采入口在 3 ns 采到 29 条，完整波形显示 `data[4:7]` 等成员。Verdi 交互控制台以 `+all` 录制同一构建，导出声明与 VCS UCLI 的原生录制逐条相同。Verdi 窗口在采集结束后由测试超时退出，导出的 FSDB 和 VCD 可读取。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、543 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-aggregate-826` 的 `dap-final.log`、`native-verdi/inter.vcd`、`native-verdi/declarations.diff`、`desktop/steps.json`、`desktop/verified.log` 和 `node.log`。

### 长期对齐批次 827

- [x] **从设计层次加采动态容器元素。** 暂停的 VCS UCLI 会话列出模块内的动态数组、队列和关联数组。选择当前可见的下标或键后，通过现有 VPI 语句观察加入同一轮实时波形。VNC 从层次分别选择三类元素并与 RTL 时钟同屏，随后在完整波形查看。
- [x] **删除、重插与反向恢复。** DAP 在 1 ns 选中三个元素，3 ns 删除后均显示不可用，5 ns 重新插入后读到 5、14、23。4 ns 重新浏览关联数组时只列出仍存在的 `other` 键。恢复 1 ns 检查点后逐条重放一致，导出的三个元素保留采样起点和语句观察来源。
- [x] **实测原版控制台能力。** Verdi T-2022.06-SP2 的 `fsdbDumpvars 1 collections_tb +all` 在同一 VCS 构建中只录到时钟。原版仿真控制台对三个显式下标或键均报告参数无效。Verdi 对象界面的容器录制属于待验收路径。
- [ ] **剩余边界。** 已选下标或键会继续被观察，运行中出现的新键需要再次浏览和选择。本夹具的同一源码行有多个写入，当前语句观察只记录了该行结束后的删除状态。类对象、自动新增通道及语句粒度仍待继续核查。

类型检查、构建和两项 VCS 语句观察定向测试通过。集中 Node 回归 291 项通过、0 项失败、541 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-collections-827` 的 `dap.log`、`focused.log`、`desktop/steps.json`、`desktop/collections.png`、`native-verdi/inter.vcd`、`native-verdi/verdiLog` 和 `node.log`。

### 长期对齐批次 828

- [x] **从设计层次加采类对象。** 模块类句柄可打开对象快照及成员选择，包括嵌套对象成员。VPI 语句观察在同一轮采集中保留对象状态、成员变化与 RTL 信号。需要用当前 Workbench VPI 探针链接 VCS 模型。
- [x] **同 tick 写入、置空与重新绑定。** `item.value` 在 3 ns 依次记录 5、6。5 ns 句柄为 `null` 且成员不可用，7 ns 对象快照随句柄切换到新对象，成员读到 9 和 10。检查点恢复后逐条重放一致，旧暂停位置的选择会失效。VNC 验证对象、成员、时钟同屏并打开完整波形。
- [x] **对照原版对象 ID 录制。** Verdi T-2022.06-SP2 对同一构建设置 `fsdbDumpClassObject`。FSDB 中第一个对象在 5 ns 仍可经别名继续变化到 8，第二个对象从 7 ns 的 9 开始。Workbench 这一入口跟随所选句柄的当前对象。原版样本的 3 ns 值为 6，Workbench 的语句观察另保留了此前的 5。
- [ ] **剩余范围。** 固定对象 ID 的实时采集见批次 829。Variables 和 Watch 加采见批次 834。同值对象替换和一维 packed 声明范围分别见批次 835、836。

类型检查和构建通过。集中回归 291 项通过、0 项失败、541 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-objects-828` 的 `dap-final.log`、`desktop/steps.json`、`desktop/objects.png`、`native-verdi/events.jsonl` 和 `node-final.log`。

### 长期对齐批次 829

- [x] **固定当前对象 ID 实时加采。** 从设计层次选择对象或成员后，可以绑定当前 VCS 对象 ID。新录制通道带 `@ID`，和跟随句柄的通道有各自的历史。加采需链接当前 Workbench VPI 探针。检查点恢复时重新校验对象 ID，并可用可见别名重新绑定。
- [x] **验证同模块的别名写入与反向恢复。** 固定 `item@1` 后，3 ns 依次记录 5、6，5 ns 原句柄置空，仍记录别名写入的 8。7 ns 原句柄的新对象保持独立。DAP 从 6 ns 检查点通过仍存在的别名恢复固定采集，并以 1 ns 检查点复验全部采样序列。VNC 通过设计层次完成同一操作，完整波形保留固定通道。
- [x] **用批次 828 的原版 FSDB 对照。** 同一源码的 Verdi 记录按对象 ID 保存，第一个对象在 5 ns 为 8，第二个对象在 7 ns 为 9。Workbench 的固定通道保留第一个对象的状态，并保留 3 ns 语句观察中的中间值 5。
- [x] **跨模块补充验收。** 批次 830 核对了已有别名、加采后建立的别名，以及检查点恢复时的可见句柄边界。

类型检查和构建通过。集中回归 291 项通过、0 项失败、541 项按夹具配置跳过，覆盖 OpenTitan、Nova、VCS 与 Verilator。证据见 `/tmp/ww-live-fixed-object-829` 的 `dap-final.log`、`desktop/steps.json`、`desktop/objects.png` 和 `node.log`。原版对象记录见 `/tmp/ww-live-objects-828/native-verdi/events.jsonl`。

### 长期对齐批次 830

- [x] **捕获跨模块别名写入。** 固定对象的 VPI 语句观察覆盖持有别名的模块，并预先注册声明类型兼容的模块句柄。加采后才建立的同类型别名也能触发采样。修复前，4 ns 的两次写入只在 5 ns 暂停时读到最终值，6 ns 写入漏报。修复后，固定成员和对象快照均在 4 ns 依次记录 7、8，并在 6 ns 记录 10。已覆盖存在于加采前以及加采后建立的两种别名。
- [x] **恢复与原生录制对照。** 从 5 ns 检查点通过跨模块别名重新绑定原对象，重放得到 5 ns 的初始值 8 和 6 ns 的写入值 10。Verdi SDK 读取同一设计的原生对象 FSDB，得到 1、4、6 ns 的 3、8、10。VNC 通过正常层次入口加采，完整波形可查看该固定对象的成员。
- [ ] **剩余覆盖。** 全部可见别名释放后的检查点显示见批次 831。容器与活动任务局部变量的覆盖见批次 832。释放所有 HDL 引用后的长期运行行为仍待核查。

类型检查和构建通过。集中回归 292 项通过、0 项失败、541 项按夹具配置跳过，新增长期回归覆盖加采后建立的跨模块别名。证据见 `/tmp/ww-fixed-cross-830` 的 `before.log`、`after.log`、`late.log`、`no-alias.log`、`native/events.jsonl`、`desktop/steps.json` 和 `node.log`。

### 长期对齐批次 831

- [x] **恢复后保留不可用的固定对象通道。** 恢复到跨模块别名均已释放的 9 ns 检查点时，新一轮仍保留固定对象及成员通道，采样从 9 ns 开始并保持不可用。旧一轮保留原始样本。DAP 验证导出及继续运行后的状态，VNC 验证紧凑面板状态并打开同一轮的完整波形。
- [x] **恢复更早的检查点后继续录制原对象。** 恢复到 5 ns 检查点时通过跨模块别名重新绑定原对象。DAP 重放得到 5 ns 的 8 和 6 ns 的 10，VNC 同样读到 10。夹具中原句柄指向的替代对象与固定通道保持独立。
- [ ] **按 ID 访问已失去可见引用的对象。** 在 9 ns 暂停时，原生 VCS UCLI 的 `get` 和 `show -value` 均将试用的对象 ID 路径报告为未知对象。另试的 `stop -object_id` 命令报告方法作用域不匹配。无可见句柄时按 ID 重绑定仍待核查。

类型检查、构建和实际 VCS 定向测试通过。集中回归 292 项通过、0 项失败、541 项按夹具配置跳过。证据见 `/tmp/ww-fixed-rebind-831` 的 `focused.log`、`desktop/steps.json`、`desktop/unavailable.png`、`native/lookup.log` 和 `node.log`。

### 长期对齐批次 832

- [x] **捕获经容器和任务局部别名写入的固定对象。** 固定对象的 VPI 语句观察按声明类型查找兼容的容器和模块任务句柄，覆盖加采后才建立的别名。真实 VCS 先经队列、再经字符串键关联数组、最后经另一模块的自动任务写入同一实例。固定成员和对象快照分别在 4、6、10 ns 保留 7→8、10→11、12→13。
- [x] **从仅剩单类别名的检查点重绑。** DAP 依次恢复到 10 ns 任务源码断点、7 ns 关联数组和 5 ns 队列检查点，重新校验同一对象 ID，并逐条核对新一轮重放。关联数组夹具的键包含点号和竖线，固定通道名称沿用最初选中的对象。VNC 从标准 `launch.json` 复验三类检查点，并通过实时面板按钮在完整波形看到 7 ns 的固定成员值 11。
- [x] **原版录制对照。** 本机手册第 71 页以对象 ID 查同一对象的引用，第 192 页列出交互转储的动态容器及部分自动变量限制。VCS 同一构建用原版 `fsdbDumpClassObject` 记录固定对象，Verdi SDK 读到 1、4、6、10 ns 的 3、8、11、13，分别与 Workbench 在各时刻的末值相符。
- [ ] **剩余范围。** 自动局部重绑已覆盖检查点处活动源码帧。静态关联数组的对象浏览和非活动帧的原生绑定限制见批次 833。

类型检查、构建和 VCS 定向测试通过。集中回归 293 项通过、0 项失败、541 项按夹具配置跳过，覆盖 VCS、Verilator、OpenTitan 和 Nova。证据见 `/tmp/ww-fixed-container-832` 的 `before/before.log`、`focused-local.log`、`native-local/events.jsonl`、`desktop-button/steps.json`、`desktop-button/full.png` 和 `node-final.log`。

### 长期对齐批次 833

- [x] **自动列出关联数组的对象引用。** 按本机 Verdi SVTB 手册第 71 页的引用查询流程，Object Browser 从已链接 Workbench VPI 的 VCS 读取静态关联数组的现存键。可以从数组元素发起对象 ID 引用查询并跳到声明。真实 VS Code 在 3 ns 从字符串键找到整数键、队列元素和原始句柄，选择整数键后停在其声明行。不同 ID 与空句柄在浏览器中独立显示。VCS 将夹具的有符号键 `-17` 报告为 `04294967279`，浏览器沿用这条可以重新解析的原生路径。
- [x] **复验实时波形和原版记录。** 同一 VCS 构建的队列、关联数组和活动任务检查点继续按对象 ID 重绑。Verdi FSDB 记录 1、4、6、10 ns 的值 3、8、11、13。未链接键枚举探针的既有 UVM 夹具继续支持通过显式键查找序列。
- [ ] **非活动帧仍缺少可靠的对象绑定。** 并发自动任务夹具在 9 ns 的两个帧分别读到 11 和 9。原生 UCLI 附加到线程 4 后，`senv` 的线程字段和相对局部值跟随线程 4，但使用该局部句柄安装的构造器断点仍绑定活动线程 5 的 `@2`。VPI 全层级固定探针在两个线程中也都读到 9。DAP 恢复同一检查点时将目标 `@1` 显示为不可用，恢复到 10 ns 的活动任务停点时重新绑定它并读到 11、重放到 13。自动任务局部关联数组的键枚举仍受帧上下文限制。

类型检查、构建、VCS 定向测试和 VNC 通过。集中回归 294 项通过、0 项失败、540 项按夹具配置跳过，覆盖 VCS、Verilator、OpenTitan 和 Nova。证据见 `/tmp/ww-object-references-833` 的 `keys-fixed.log`、`desktop/desktop.json`、`desktop/references.png`、`native/scopes.log`、`native/pin.log`、`native/audit.log`、`verdi/events.jsonl` 和 `node.log`。

### 长期对齐批次 834

- [x] **从 Variables、Watch 和对象浏览器直接加采。** 对照本机 Verdi SVTB 手册第 88–89 页，在 VS Code 调试视图使用 **Add to Live Waveform…**。选择对象时可以挑选快照或成员，选择已展开的成员时直接加采该通道。静态句柄可以跟随句柄或固定对象 ID。活动任务的自动局部对象固定当前对象 ID，暂停位置变化后的旧选择会失效。DAP 另复验了从静态关联数组元素加采以及键名编码。
- [x] **实测活动帧和完整波形。** VNC 从标准启动配置在 10 ns 停到任务语句，从 Variables 加采成员，再从 Watch 加入对象快照，两条通道即时显示。继续到 13 ns 后值均为 13，并可切到完整波形。VCS 定向测试逐条核对了初值 11 及 10 ns 内的 12、13。原版 Verdi FSDB 的 10 ns 末值同为 13。
- [ ] **剩余差距。** 指针值通道和同值替换见批次 835。设计层次拖放和原生 Variables、Watch 的拖放边界见批次 839。非活动自动帧的对象绑定限制仍待处理。

类型检查和构建通过。集中回归 294 项通过、0 项失败、540 项按夹具配置跳过。最终构建的 VCS 定向测试 2 项通过，Chromium 43 项通过、9 项按夹具配置跳过，VNC 复验通过。证据见 `/tmp/ww-debug-object-wave-834` 的 `node.log`、`focused-final.log`、`playwright.log`、`native/pin.log`、`desktop/steps.json` 和 `desktop/full.png`。原版录制见 `/tmp/ww-object-references-833/verdi/events.jsonl`。

### 长期对齐批次 835

- [x] **采集对象引用波形。** 对照本机 Verdi SVTB 手册第 88–89 页，在对象加采列表选择 **Object reference**。VCS 探针读取对象句柄的原生指针值，实时面板、完整波形及 VCD 导出保留十六进制值和 `null`。顶层句柄和嵌套类成员均可采集。跟随模式记录句柄赋值，固定模式使用所选对象作为根。
- [x] **同值替换、同 tick 和检查点。** 两个对象的成员始终为 3。DAP 对顶层及嵌套句柄逐条核对 2 ns 的另一对象、`null`、原对象，4 ns 的 `null` 和 6 ns 的另一对象。固定对象的引用保持原值。分别恢复非空和空句柄检查点，按每一轮实际 VCS 指针值检查重放。VNC 通过对象选择器加采并在完整波形确认替换后的值。
- [x] **原生对照和语义边界。** VCS UCLI 确认两个对象是 `@1` 和 `@2`，别名读取相同的 VPI 指针。该版本的 VPI `vpiObjId` 查询返回错误。原版 `fsdbDumpClassObject` 将两个对象分别列出，其成员均为 3。此次 UCLI 的 `fsdbDumpvars +all` 未生成对应句柄通道，Verdi GUI 通过拖放录制指针的逐条对照仍待验收。Workbench 的十六进制值应按当前仿真运行解读。

类型检查、构建、VCS 定向测试和 VNC 通过。集中回归 295 项通过、0 项失败、540 项按夹具配置跳过，覆盖 VCS、Verilator、OpenTitan 和 Nova。证据见 `/tmp/ww-object-pointer-835` 的 `probe/native.log`、`focused.log`、`verdi/events.jsonl`、`desktop/steps.json`、`desktop/full.png` 和 `node.log`。

### 长期对齐批次 836

- [x] **一维 packed 类成员以数字通道录制。** VCS VPI 在发现阶段报告左右位号。常规对象选择器和直接加采成员使用这些位号。真实 VCS 验证了升序 `[4:7]`、含负位号的 `[-2:1]` 和降序 `[15:12]`。DAP 验证了跟随句柄、固定对象和恢复空句柄检查点。数字通道在空句柄期间以全 X 表示，重新绑定后恢复四态采样。
- [x] **核对原版 FSDB、VCD 和桌面工程。** 同一夹具原版 FSDB 的声明与 Workbench 导出一致，初值分别为 `0011`、`1x0z`、`1010`。VNC 从实时面板加采三路成员，保存工程后在完整波形按实际 HDL 位号展开所有 12 位。
- [x] **后续复验。** 多维 packed 切片、枚举和 packed 聚合的叶成员见批次 837。直接打开实时完整波形后的逐位交互见批次 838。

类型检查、构建和 VCS 定向测试通过。集中回归 295 项通过、0 项失败、540 项按夹具配置跳过。证据见 `/tmp/ww-object-ranges-836` 的 `fixture/ranges.log`、`focused.log`、`verdi/events.jsonl`、`desktop/steps.json`、`desktop/full.png`、`desktop/packed.samples.vcd` 和 `node.log`。

### 长期对齐批次 837

- [x] **按 HDL 坐标加采多维 packed 类成员。** 对象选择器根据 VCS VPI 的逐维边界提供最内维切片。夹具的 `logic [-1:0][4:7]` 提供 `matrix[-1][4:7]` 与 `matrix[0][4:7]` 两条数字通道。DAP 逐条核对跟随句柄、固定对象及检查点重放。
- [x] **采集枚举和 packed 聚合的叶成员。** 实测枚举底层声明为 `[6:3]`，VCS VPI 可读到宽度，未提供该范围，原版 FSDB 将其记为 `[3:0]`。Workbench 在此情况下采用同样的位号。packed union 的原始向量、嵌套 packed struct 的标志和计数均保留原位号与四态值。
- [x] **原版 FSDB 与桌面对照。** 用同一 VCS 构建和 Verdi FSDB 对照 Workbench VCD，六条通道的声明及 1 ns 初值逐项一致。VNC 从实时对象选择器加采，保存并打开波形工程，展开多维切片、枚举、union 原始向量和 struct 标志；VCD 核对其余两条通道的声明。

类型检查、构建、VCS 定向测试和 VNC 通过。集中回归 295 项通过、0 项失败、540 项按夹具配置跳过。证据见 `/tmp/ww-object-shapes-837` 的 `focused.log`、`comparison.json`、`verdi/events-final.jsonl`、`desktop/full.png`、`desktop/steps.json`、`desktop/shapes.samples.vcd` 和 `node.log`。

### 长期对齐批次 838

- [x] **复现暂停后的实时波形编辑器切换。** VCS 在 7 ns 暂停后，从实时面板打开完整查看器。修复前，VS Code 先激活波形标签，约 250 ms 后又在同一组激活 HDL 源码。此时波形 Webview 仍能找到声明标签，但总线展开按钮无法点击。
- [x] **并排显示实时波形与源码。** 打开完整实时查看器时，首次在旁边的编辑器组打开波形。重复打开及检查点恢复后的新一轮复用已有波形组。VNC 实测 VCS 源码仍可见，完整实时波形可直接展开 packed 切片、枚举、union 和 struct 成员，无需保存工程。恢复检查点后的第 2 轮出现在原波形组。
- [x] **复验 OpenTitan 的 Verilator 实时流程。** 从标准启动配置打开仲裁器的源码和完整实时波形，单步到 1 ns，源码与波形各自显示在所属编辑器组，波形包含 `clk_i`、`req_i` 和 `gnt_o`。

类型检查和构建通过，VCS 与 Verilator 定向测试 2 项通过，Chromium 回归 43 项通过、9 项按夹具配置跳过。证据见 `/tmp/ww-live-editor-838` 的 `baseline/tab-events.json`、`fixed/steps.json`、`fixed/full.png`、`verilator/steps.json`、`verilator/wave.png`、`focused.log` 和 `playwright.log`。

### 长期对齐批次 839

- [x] **从实时设计层次拖放类和集合。** 对照本机 Verdi SVTB 手册第 88 页，暂停时可将 VCS 类对象、队列、动态数组或关联数组拖到实时面板的时间线，打开对应的采集选择器。拖放数据携带目标类型与波形会话 ID。VNC 用标准启动配置验证了队列成员 `queue[0].value` 和类指针通道的实际采集。
- [ ] **原生调试视图和跨 Webview 的交付边界。** 在本机 VS Code，Variables 的对象行无拖放，Watch 的表达式行发起文本拖放，但波形 Webview 未收到事件。使用 VNC 鼠标与 Playwright 试验从实时面板拖到另一编辑器的完整波形，目标也未收到拖放事件。Variables 和 Watch 的右键加采仍可使用。

类型检查和构建通过，Chromium 回归 43 项通过、9 项按夹具配置跳过。证据见 `/tmp/ww-live-drop-839` 的 `final/steps.json`、`final/drag.png`、`watch/steps.json`、`drag/cross-events.json` 和 `playwright.log`。

### 长期对齐批次 840

- [x] **批量恢复实时录波信号。** 对照本机 Verdi SVTB 手册第 90 页。暂停 VCS 后，在实时波形的设计层次菜单加载 nWave 保存的 `.rc`，按清单顺序加采。支持生成实例、带整数下标的元素、packed 整段和局部切片，以及 nWave 的 `-holdScope`。同一路径只加采一次，实际 VCS 验证了 128 路和超限报错。若有效语法的路径或范围无法在当前设计解析，本批加采回滚。
- [x] **在新会话重用清单，并与原版 nWave 互通。** VNC 用标准 `launch.json` 启动 VCS，在 4 ns 加载本机 Verdi 生成的五路清单，继续到 8 ns 后保存，再启动新 VCS 进程加载并打开完整波形。完整查看器和 VCD 每个切片只显示一组范围。定向测试另覆盖反向位序和检查点重放。
- [x] **验证原版 Verdi 交互批量转储。** 在原版 Verdi GUI 的交互仿真中用 `wvRestoreSignal` 加载 Workbench 保存的同一文件。原版从 4 ns 转储四个物理信号，再保存时保留五个波形行。原版 FSDB 同时转储了数组的其余元素，局部切片按整段的 HDL 位号取值。两边在 4–6 ns 的五路值逐项一致。
- [ ] **清单的剩余范围。** nWave 分组和常用数字进制见批次 841。对象 ID、按语句或源码位置采样的通道仍需从实时场景选择。虚拟信号和通配符仍待对照恢复。Verilator 的启动采样由 harness 支持的通道决定，批量 `.rc` 入口目前用于 VCS。

类型检查、构建和三项优先缺陷的定向回归通过。集中回归覆盖 VCS、Verilator、OpenTitan 和 Nova，289 项通过、0 项失败、548 项按夹具配置跳过。Chromium 回归 43 项通过、9 项按夹具配置跳过。证据见 `/tmp/ww-live-batch-840` 的 `desktop/steps.json`、`desktop/full.png`、`interactive-restore/verdiLog/sim.log`、`interactive-restore/restored.rc`、`reference/interactive-compared.json`、`wide/final.log`、`priority.log`、`node-final.log` 和 `playwright-final.log`。

### 长期对齐批次 841

- [x] **在完整实时波形恢复 nWave 分组和进制。** 对照本机 Verdi Command Reference 附录 B 第 1922 页和原版重存的 `.rc`。读取主组、子组、折叠状态以及二进制、八进制、十六进制、无符号十进制和二补码十进制。一个 HDL 信号可保留多个显示行，实时采样按信号去重。VS Code 完整波形已打开时，重新载入清单可以更新组顺序和进制。反向检查点切换保留已导入布局。
- [x] **验证原版 Verdi 往返。** VNC 用标准 `launch.json` 启动 VCS，导入含两级分组和重复行的原版清单，以同一布局保存后在新进程打开。原版 Verdi 读入 Workbench 导出的文件再保存，五路采样对应的六个显示行、三组及其进制和折叠状态逐项一致。
- [ ] **显示与保存的剩余范围。** 分组和进制目前在完整实时查看器呈现。手动布局编辑的保存见批次 842。nWave 的局部进制、ASCII、枚举和浮点格式，以及虚拟信号和通配符仍待对照。

类型检查和构建通过。集中回归 285 项通过、0 项失败、553 项按夹具配置跳过，含实际 VCS 与 Verilator OpenTitan 仲裁器。OpenTitan 和 Nova 的周期触发定向对照通过。Chromium 回归 43 项通过、9 项按夹具配置跳过。证据见 `/tmp/ww-live-layout-841` 的 `desktop/steps.json`、`desktop/full.png`、`verdi/layout-compared.json`、`node-final.log`、`soc-final.log` 和 `playwright-final.log`。

### 长期对齐批次 842

- [x] **保存完整实时查看器中编辑后的信号清单。** 对照本机 Verdi Tcl Reference 第 518 页的 `wvSaveSignal`。从完整实时查看器的「保存信号清单」导出当前 VCS 波形行和布局，包含主组、子组、顺序、折叠状态、进制及重复显示行。已移除的波形行从导出清单省略。VNC 用标准 `launch.json` 验证了打开完整查看器后动态加采、重命名子组、改进制、移除一条波形，以及在新的 VCS 进程恢复编辑后的清单。
- [x] **保留 packed 总线展开状态。** 原版 nWave 写入 `-expanded` 与逐位显示行。Workbench 使用相同格式保存，并从总线样本恢复连续的默认位行。VNC 验证 `[4:1]` 展开后的四位、重复总线行和二进制值 `0010`。原版 Verdi 重存同一份清单后，四路采样、五条主显示行、三组与展开状态一致。Verdi 将重复总线的进制统一为最后一行的无符号十进制，并省略标量时钟的二进制标记。
- [ ] **清单边界。** 独立位行、部分展开与逐位数字进制见批次 843。虚拟信号仍待对照。当前波形清单保存可复用的 HDL 采样路径，运行期对象与源码绑定通道继续使用实时选择。

类型检查和构建通过。集中回归 286 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。Verilator 的 OpenTitan 仲裁器检查点与 OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-save-842` 的 `desktop/steps.json`、`desktop/restored.png`、`verdi/layout-compared.json`、`node.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 843

- [x] **保留总线部分展开、逐位进制和独立位行。** 对照本机 Verdi Tcl Reference 的 `wvExpandBus -range` 和原版生成的 `.rc`。总线下的位行复用总线样本。独立位行按 HDL 坐标生成采样路径，另可与附属位在查看器中同时显示。VNC 用标准 `launch.json` 验证了折叠后重开、保存和新 VCS 进程恢复。原版展开 `[4:1]` 的 `[3]` 和 `[2]`，Workbench 还原相同的两位，附属 `[2]` 的有符号值为 `-1`。
- [x] **核对原生行为和反向回放。** 原版 Verdi 重存 Workbench 导出的文件时保留子位、独立位和分组，省略了两个单比特行的有符号进制标记。Workbench 往返保留这些标记。VCS 定向测试验证独立向量位与数组元素位在 4 ns 到 8 ns 的值变化，并跨检查点重放。
- [ ] **剩余显示范围。** 自定义逐位颜色等非进制属性和虚拟信号继续保留在待核查范围。静态 HDL 信号通配符见批次 844。

类型检查和构建通过。集中回归 286 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。Verilator 的 OpenTitan 仲裁器检查点与 OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-bit-843` 的 `desktop/steps.json`、`desktop/restored.png`、`verdi/layout-compared.json`、`node.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 844

- [x] **按实际 VCS 层次展开清单通配符。** 支持精确实例下的信号名 `*`、`?`、`-holdScope`、带整数下标的生成实例和静态数组元素 `[*]`。保存时写入解析后的实际信号。没有匹配的规则会给出提示，同一清单中匹配成功的通道可继续加采。VNC 用标准 `launch.json` 验证了四路加采、原分组和导出。VCS 定向测试另覆盖静态数组的负下标、大小写和不存在的实例。
- [x] **核对原版 nWave。** 原版从同一夹具的已录 FSDB 恢复同一清单，四路匹配与顺序和 Workbench 一致。原版在尚无信号录制的交互 FSDB 上把通配符传给 VCS `fsdbDumpvars`，本机版本报告参数无效。Workbench 在安装采样前用已展开的设计层次解析路径。
- [ ] **剩余通配符范围。** 带 packed 范围的向量和数组元素规则见批次 845。已录 FSDB 的聚合行仍待对照。目录截断时报告无法完成匹配。加采总上限沿用 128 路。

类型检查和构建通过。集中回归 286 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-wild-844` 的 `compared.json`、`desktop/steps.json`、`desktop/wildcards.png`、`interactive/verdiLog/sim.log`、`focused-final.log`、`node.log` 和 `playwright.log`。

### 长期对齐批次 845

- [x] **合并同一 packed 向量的完整范围采样。** 裸路径和与原声明完全相同的范围共用现有探针。局部切片和反向位序各自保留。VNC 在已经打开的完整实时查看器中，先按裸路径采集 `vector_value`，再导入两组引用 `[4:1]` 的行。两行共用一份采样并继续更新到 8 ns，局部 `[3:2]` 保留独立值。VCS 定向测试覆盖先加入完整范围的顺序、检查点重放和只导出一次完整 VCD 声明。
- [x] **解析带 packed 范围的 nWave 规则。** 原版 T-2022.06-SP2 实测 `vector*[4:1]` 匹配声明，`vector*[3:2]` 无匹配，精确名 `vector_value[3:2]` 可选择切片。数组元素规则 `memory_value[*][2:1]` 返回两个元素的实际 `[3:0]` 声明，`packed_mda[*][3:0]` 按元素坐标排序。Workbench 复现这些结果。组合清单的五条显示行与原版逐项一致。
- [ ] **剩余范围。** 原版允许宽泛范围通配在已录 FSDB 中列出部分聚合行或多维元素。VCS 实时匹配目前使用可直接采集的向量与已枚举的元素，聚合和更宽泛的多维规则仍待对照。

类型检查和构建通过。集中回归 286 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-packed-845` 的 `compared.json`、`desktop/steps.json`、`desktop/packed.png`、`expanded.log`、`node-final.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 846

- [x] **通过启动配置恢复实时采样和布局。** 标准 `launch.json` 的 `vcsWaveSignalList` 接受 nWave `.rc`，相对路径从 VS Code 工作区解析。显式的 `signals` 可以补充清单。初次运行和每次重新启动都在仿真前恢复组、重复显示行和切片。VNC 连续启动两个 VCS 进程，两次在 0 ns 自动打开完整查看器并显示相同六行。定向测试验证 `stopOnEntry: false` 的记录仍包含 0 ns 初值和 1 ns 的第一次变化。
- [x] **核对本机 Verdi 初始录波。** 对照本机 Verdi SVTB 手册第 90、93 页。原版 Verdi 交互会话在 0 ns 加载匹配的具体信号清单，FSDB 的起始向量为 `0000`，在 1 ns 更新为 `0001`。Workbench 的启动清单实测相同值。手动导入和启动导入共用 VCS 的清单解析、匹配和采样流程。
- [ ] **重启的其余状态。** 临时 HDL 波形选择见批次 847。HDL force 恢复仍待核对。

类型检查和构建通过。集中回归 287 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 周期触发定向对照通过。桌面第二次仿真结束时 VS Code 尝试刷新调用栈，收到 VCS 会话已关闭的提示，两个启动和采样验证均通过。证据见 `/tmp/ww-live-startup-846` 的 `desktop/steps.json`、`desktop/startup.png`、`desktop/run.log`、`verdi/inter.vcd`、`focused.log`、`node.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 847

- [x] **在标准 VS Code Restart 中保留临时 HDL 加采。** 对照本机 Verdi SVTB 手册第 93 页。Restart 在同一 VS Code 调试会话内将 HDL 采样路径和导入的布局交给新 VCS 进程，发布独立的波形轮次。VNC 用没有 `vcsWaveSignalList` 的标准 `launch.json` 启动，在 4 ns 导入组与切片并单独加入 `types_tb.packet.valid`。Restart 后在 0 ns 恢复相同七行，再运行到 4 ns，两个完整范围行均更新到 `2`。定向测试也确认旧轮次保留原来的 4 ns 样本。
- [ ] **剩余重启范围。** 完整查看器手动编辑后的布局见批次 848。HDL force 恢复和原版菜单 Restart 见批次 849。绑定运行期对象的通道需要在新运行中重新选择。

类型检查和构建通过。集中回归 288 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-restart-847` 的 `desktop/steps.json`、`desktop/restart.png`、`verdi/verdiLog/sim.log`、`node-final.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 848

- [x] **Restart 恢复手动编辑后的实时布局。** 标准 VS Code Restart 在结束旧 VCS 进程前读取该轮完整波形的当前布局。新进程恢复组顺序、名称、折叠状态、重复显示行、进制和总线展开。移除的显示行仍在后台录波，重启后可从波形目录重新加入。VNC 在 4 ns 手动改组名和进制、展开总线、折叠数组组并移除一行，再通过 Restart 确认新一轮在 0 ns 恢复编辑结果，继续到 4 ns 后总线以二进制显示 `0010`。
- [ ] **原版波形行对照。** 本机 Verdi 的交互会话恢复向量录波，`/types_tb/packet/valid` 未在原版 FSDB 单独解析为波形行。完整编辑布局的原版对照待补。原版菜单 Restart 的 force 对照见批次 849。

类型检查和构建通过。集中回归 288 项通过、0 项失败、553 项按夹具配置跳过。隐藏行的定向断言通过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 周期触发定向对照通过。证据见 `/tmp/ww-live-restart-layout-848` 的 `desktop/steps.json`、`desktop/restart.png`、`verdi/menu-before.png`、`node.log`、`focused.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 849

- [x] **暂停时修改 VCS HDL 信号。** 对照本机 Verdi SVTB 手册第 36–40、93 页。VS Code 命令面板和 HDL 源码右键可执行 Freeze、Deposit、Release。支持立即操作、指定绝对时间和定时释放。立即修改会更新实时波形中的总线及其切片。
- [x] **Restart 按原仿真时刻重放。** 标准 Restart 在新 VCS 进程启动时重新登记本会话的 HDL 信号操作。`vcsReplayHdlForces` 默认开启。定向测试覆盖未开启录波、0 ns 强制、禁用重放、定时 Deposit、定时释放和检查点回退。VNC 用标准 `launch.json` 在 4 ns 将向量冻结为 `1010`，6 ns 从源码操作释放。Restart 后 0 ns 为 `0000`，5 ns 为 `1010`，8 ns 为 `1011`。
- [x] **核对原版菜单 Restart。** 原版 Verdi T-2022.06-SP2 将源码菜单在 4 ns 的 Freeze 和 6 ns 的 Release 重建为绝对时刻的 `force` 和 `-cancel` 命令。启动脚本下发的 force 在新进程未重放。同一向量在两边以值 `0` 执行 Freeze，再在 6 ns 释放。两边重启后 3、5、8 ns 逐项相同，分别为 `0001`、`0000`、`0001`。
- [ ] **剩余强制调试范围。** 多段与周期性时钟 force、活动 force 查询见批次 850。运行期对象以及 Verilator 修改信号的能力仍待核查。已验证绝对 tick 调度，同 tick 内的语句或 delta 顺序仍待对照。

类型检查和构建通过。集中 Node 回归 289 项通过、0 项失败、553 项按夹具配置跳过。旧关联数组 simv 缺少当前测试要求的 `by_number`，使用当前 RTL 重编后该用例通过。Chromium 43 项通过、9 项按夹具配置跳过。Verilator OpenTitan 仲裁器检查点和 OpenTitan/Nova 周期触发对照通过。证据见 `/tmp/ww-live-force-849` 的 `desktop/steps.json`、`desktop/restart.png`、`native-release/native-restarted-values.log`、`native-release/native-after-8ns.png`、`compared.json`、`node-rebuilt.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 850

- [x] **多段赋值与周期时钟。** 对照本机 Verdi SVTB 手册第 38–39 页。在 HDL 信号修改入口配置多个绝对时间点、Freeze 或 Deposit、可选重复周期与释放时间。时钟支持周期或频率、初始值和占空比。原版 Verdi 的 Clock 表单确认可对向量生成高低电平序列，Workbench 使用相同的 VCS 原生调度语义。定向测试覆盖重复周期校验、检查点恢复和 Restart 重放。
- [x] **查询仿真器当前活动 force。** 对照本机手册第 16–19 页。用标准 `launch.json` 的 `vcsForceList` 启用 VCS 运行时开关，从命令面板或 HDL 源码右键按 scope 和层次深度查询。输出原生 `find_forces` 结果，包括路径、当前值、模式和来源。VNC 用 250 MHz、25% 占空比的时钟与双值循环向量验证 5 ns 两个 force 均活动，Restart 后复现，14 ns 释放完毕。真实 VCS UCLI 和 Workbench 重启后在 0、4、6、8、10、14 ns 的时钟、总线值及活动 force 数一致。
- [ ] **剩余行为。** 相对时间、活动 force 列表和 HDL 来源核对见批次 851。动态对象与 Verilator 信号修改仍待核查。

类型检查和构建通过。集中 Node 回归 290 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。Verilator OpenTitan 仲裁器检查点和 OpenTitan/Nova 周期触发对照通过。证据见 `/tmp/ww-live-force-850` 的 `verdi/clock-applied.png`、`desktop/active.png`、`desktop/restart.png`、`desktop/steps.json`、`compare/compared.json`、`node-final.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 851

- [x] **相对当前暂停时刻修改 HDL 信号。** 简单操作、多段波形和周期时钟的启动及释放时间支持 `+` 延时，例如 `+1 ns`。多段的每个时间点独立选择绝对时间或延时，重复周期仍为持续时间。适配器在接受操作时解析所有延时，Restart 使用已解析的绝对时间。定向测试覆盖混合输入、相对释放及重启。VNC 在 3 ns 输入 `+1 ns, +10 ns`，重启后 3 ns 只有 HDL force，5 ns 外部 force 已生效。
- [x] **活动 force 列表、筛选和导出。** 对照本机 Verdi SVTB 手册第 16–19 页。列表按作用域和层次深度查询，显示路径、值、模式及 HDL 设计或外部来源，支持区分大小写筛选、保存当前筛选结果和每次暂停自动刷新。同一夹具在原版 Verdi 和 VS Code 桌面于 5 ns 返回两种来源，10 ns 仅保留外部 force，14 ns 为空。VNC 导出校验确认筛选后的报告只含 `source_tb.clk`。
- [x] **确认周期翻转与检查点的原生行为。** 在本机 VCS T-2022.06-SP2 的 UCLI 中，于 5 ns 翻转 tick 直接执行 `checkpoint -add`。原生读值为 `0`，运行至 14 ns 再 `checkpoint -join` 回到 5 ns 后变为 `1`，继续至 6 ns 又为 `0`。Workbench 显示模拟器返回的电平。检查点 API 提供时刻与原生状态，同 tick 的语句级顺序仍待对照。
- [ ] **剩余范围。** 活动列表确认 `Design` 来源。原生报告的源码定位、Verilator 信号修改和更细的 delta 顺序继续核查。运行期对象的 Deposit 见批次 852。

类型检查和构建通过。集中 Node 回归 290 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。Verilator OpenTitan 仲裁器检查点和 OpenTitan/Nova 周期触发对照通过。证据见 `/tmp/ww-live-force-851` 的 `desktop/steps.json`、`desktop/sources.png`、`desktop/refreshed.png`、`origin/active-forces.txt`、`verdi/report.log`、`native/checkpoint-join.log`、`node.log`、`soc.log` 和 `playwright.log`。

### 长期对齐批次 852

- [x] **给暂停中的 VCS 测试台变量赋值。** 对照本机 Verdi SVTB 手册第 36–40 页。添加 Variables 和 Watch 的 Deposit 入口，按选中的栈帧、对象变量或监视表达式写入整型值。支持十进制数与带 `X/Z` 的字面量。提交时核对暂停位置。仿真器下一次赋值可覆盖 Deposit，临时改值随原进程结束。
- [x] **原版与调试端对照。** 原版 Verdi 和 Workbench 在同一类成员夹具上均读到 `0011 → 1001 → x01z`。VNC 从普通 Watch 右键修改通过。展开对象成员的同一命令通过 VS Code 扩展命令入口验证。真实 VCS DAP 定向测试覆盖类成员、关联到同一对象的队列别名、旧暂停校验和测试台覆盖。自动任务的源码断点处，DAP 将局部变量由 `0011` 改为 `0101`。
- [ ] **剩余范围。** Variables 右键与非整型成员的核查见批次 853。原版 VCS T-2022.06-SP2 对已测类成员的 Freeze、Release 返回 `UCLI-FORCE-ERR-SVTB-CONSTRUCT`。Verilator 信号修改继续核查。

类型检查和构建通过。集中 Node 回归 291 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-852` 的 `desktop/steps.json`、`desktop/deposited.png`、`verdi/results.log`、`native/object.log`、`local-stop.log`、`node-final.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 853

- [x] **验收 Variables 右键改值。** 标准 `launch.json` 启动原有自动任务夹具。VNC 在源码断点处通过 Variables 的真实鼠标菜单将 `local_value` 从 `0011` 改为 `0101`，并用同一会话的 Watch 求值回读。桌面复验使用 X11 输入，避免测试工具合成事件只聚焦菜单项的情况。
- [x] **扩展类成员 Deposit 的数据类型。** 在展开成员的原有入口支持字符串、实数和已声明的枚举名。根据 VCS 提供的声明选用读写格式。实数以 17 位有效数字回读，查询完恢复当前 UCLI 配置。原版 Verdi 与 Workbench 在同一夹具中的字符串、实数和枚举位值一致。字符串用例覆盖换行、反斜杠、引号及 Tcl 特殊字符的字面传递。
- [ ] **剩余验收。** 展开 Watch 成员的桌面菜单验证见批次 854。字符串输入覆盖常用引号、反斜杠、换行、回车和制表符转义。其他转义和跨工具字符集边界仍待对照。

类型检查和构建通过。集中 Node 回归 291 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-853` 的 `vars-native.log`、`types/final.log`、`verdi/results.log`、`node.log`、`playwright.log` 和 `soc.log`，以及 `/tmp/ww-live-force-852/desktop/vars-steps.json`。

### 长期对齐批次 854

- [x] **验收展开 Watch 成员的菜单操作。** VS Code 桌面用右键打开展开成员的菜单，通过 Enter 激活 Deposit，将类成员从 `1001` 改为 `x01z` 并回读。用最终构建复验通过。桌面试验中鼠标单击菜单项未稳定触发操作，证据记录了实际使用的输入序列。
- [x] **提交改值时核对变量绑定。** 输入框打开时记录目标路径、线程和栈帧。若同一次暂停内 Watch 的解析目标已变，提交返回重新选择提示。定向测试校验绑定不匹配时原值保留，正确绑定可写入。
- [ ] **Verilator 写值能力。** 本机 Verilator 4.228 的 `--vpi --public-flat-rw` 夹具确认 `vpiNoDelay` 写入 `9` 后被下一次 RTL 赋值改为 `5`。以 `vpiForceFlag` 写入 `11` 后也被 RTL 赋值改为 `7`。该版本的实现忽略 flag。Workbench 的 Verilator Deposit 与重放见批次 855。5.040 与 5.054 的 Force/Release 见批次 856。

类型检查和构建通过。集中 Node 回归 291 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-854` 的 `final-steps.json`、`deposited.png`、`events.json`、`verilator/run-final.log`、`node.log`、`playwright.log` 和 `soc-final.log`。

### 长期对齐批次 855

- [x] **在 Verilator 槽末暂停时执行二态 Deposit。** 由 harness 声明可写的采样路径，调试适配器校验会话、暂停时刻和位宽，收到同一 tick 的仿真器回读后更新实时波形。标准 VS Code 启动配置的 VNC 验证显示 `TOP.req_i` 在 tick 0 写为 `1001`，下一槽回到驱动值，反向返回 tick 0 时恢复 `1001`。
- [x] **按顺序重放 Deposit。** 用 Verilator 5.054 实际编译 OpenTitan 仲裁器，验证同 tick 连续写入 `1001` 和 `0110`，从第一次写入前、两次写入之间和第二次写入后的检查点均能回到最终值。原版 Verdi/VCS 在同一仲裁器上确认两次即时回读及后续驱动值 `1111`。
- [ ] **剩余范围。** Verilator 写入目前需 harness 声明路径并处于槽末暂停。持续 Force/Release 见批次 856，语句停点内写入仍待对照。

类型检查和构建通过。集中 Node 回归 291 项通过、0 项失败、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-855` 的 `focused.log`、`desktop/steps.json`、`desktop/deposit.png`、`verdi/run/oracle.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 856

- [x] **Verilator 持续 Force、改强制值和 Release。** 命令面板与 Variables 菜单使用 harness 声明的槽末采样路径。信号为强制状态时显示 Release 和改值选项。适配器核对会话、暂停位置、编辑序号及二态位宽，再用仿真器同 tick 的有效值更新实时波形。
- [x] **验证真正的 HDL 强制与释放。** 用原始 OpenTitan 仲裁器的 `req_i` 生成 Verilator forceable 控制。5.040、5.054 与本机 Verdi/VCS T-2022.06-SP2 对同一输入网的五次回读一致，依次为 `1000 → 1000 → 0100 → 0100 → 1111`。强制覆盖后续驱动，释放立即回到驱动值。VNC 用标准 `launch.json` 验证强制后下游 grant 改变、跨驱动更新保持、释放和反向恢复。
- [x] **保持活动强制及同 tick 的编辑顺序。** 5.040 用 `--no-timing --savable` 保存带活动强制的模型，新进程恢复后仍保持强制。反向回放从强制前、同 tick 两次操作之间、释放后检查点恢复正确值，覆盖 Force、Release 与 Deposit 混合序列。旧版 Deposit 检查点仍可读。
- [ ] **版本与操作范围。** 5.054 可在线强制和释放。该版本生成的 `VlForceVec` 缺少检查点序列化运算符，同一 forceable 模型加 `--savable` 的 C++ 编译失败。部分位和静态切片见批次 857。动态路径、定时强制、语句停点写入与其他 Verilator 版本留待对照。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-856` 的 `desktop/steps.json`、`desktop/active-force.png`、`focused.log`、`workbench-oracle.log`、`verdi/final-gui/oracle.log`、`verdi/final-vcs/oracle.log`、`model/model-5040.log`、`model/build-5054-savable.log`、`node-final.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 857

- [x] **按 HDL 坐标 Force 和 Release 总线位与静态切片。** 对照 Verdi SVTB 交互调试手册的 Force Values 功能和本机 Verdi/VCS。harness 可声明 packed 边界与逐位掩码。调试端校验位序、边界和位宽，逐位验证仿真器回读，旧 harness 继续提供整信号操作。
- [x] **重叠强制、部分释放和实际驱动。** 同一 OpenTitan 仲裁器上，5.040、5.054 与本机 Verdi/VCS T-2022.06-SP2 六次回读相同，依次为 `1000 → 1011 → 1001 → 1101 → 1111 → 1111`。其中两次 `1111` 的强制掩码分别为 `1000` 和 `0000`。VNC 用标准 `launch.json` 验证了切片输入、覆盖、单个位释放与反向恢复。
- [x] **核对部分强制的检查点。** 5.040 恢复独立进程中的部分掩码。工作台从同 tick 较早检查点重放后续切片编辑，并核对最终实际值和掩码。升序、降序和负下标通过坐标映射检查，原始 OpenTitan RTL 的真实模型为降序正下标。
- [ ] **剩余范围。** 部分 Deposit 见批次 858。定时编辑见批次 859。变量下标和槽内停点仍待对照。本机 Verdi/VCS 的输入网位 Deposit 在下一次同值驱动后仍保留，本批驱动示例的 Deposit 在下一槽会被驱动赋值覆盖。5.054 检查点编译限制见批次 856。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-force-857` 的 `compared.log`、`verdi/final-verdi/oracle.log`、`verdi/final-vcs/oracle.log`、`desktop/steps.json`、`desktop/release-bit.png`、`focused.log`、`legacy.log`、`bounds.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 858

- [x] **Verilator 总线位与静态切片 Deposit。** 支持 harness 声明的左右边界、选中位宽校验和槽末回读。若部分信号正在被 Force，仍可 Deposit 到未强制的位。VNC 在标准 `launch.json` 中写入 `TOP.req_i[2:1]` 并反向回到该写入仍生效的时刻。
- [x] **核对输入网及过程变量覆盖时机。** 同一 OpenTitan 仲裁器上，原版 Verdi/VCS 与 Verilator 5.040、5.054 在部分写入、同值驱动和向量改变后三次回读一致，依次为 `1001 → 1001 → 1011`。Verdi/VCS 的过程变量夹具在下一次同值赋值时覆盖 Deposit。5.054 的独立 RTL 夹具验证了写入经 `eval()` 传播，未执行赋值时保持，执行同值非阻塞赋值时覆盖。
- [x] **在检查点和反向分支重放部分写入。** 测试覆盖从切片写入前、两次同 tick 写入之间恢复，以及选中位与活动 Force 互不重叠。5.054 的 Deposit-only 模型和 5.040 的 Force/Deposit 模型均通过持久检查点测试，旧 harness 通过整信号兼容测试。
- [ ] **剩余范围。** 定时操作见批次 859。变量下标、槽内停点和多驱动网仍待对照。5.054 的 forceable 模型配合 `--savable` 仍受批次 856 所述的编译限制。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-deposit-858` 的 `compared.log`、`verdi/oracle.log`、`vcs/oracle.log`、`variable/probe.log`、`desktop/steps.json`、`focused.log`、`legacy.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 859

- [x] **定时执行 Verilator Force、Deposit 和 Release。** 按本机 Verdi SVTB 手册第 37–38 页的时间及自动释放选项，支持绝对时间、相对延时和一次 Force 的自动 Release。时间必须落在仿真 tick 上。同 tick 的操作按提交顺序交给已声明目标 tick 的 harness。
- [x] **核对同槽驱动覆盖和下游结果。** 在原始 OpenTitan 仲裁器上，3 ns 强制 `req_i[3]`，4 ns Deposit `req_i[2:1]`，5 ns 自动释放。Verilator 5.040、5.054 与原版 Verdi/VCS 的三个关键槽末值均为 `0111 → 0011 → 1010`，相应 grant 均为 `0010 → 0010 → 1000`。4 ns 的 Deposit 确认写入后被同槽驱动覆盖。
- [x] **保存和恢复待执行任务。** 检查点重启保留待执行编辑，反向分支保留回到的时刻已提交的任务。VNC 用标准 `launch.json` 验证绝对、相对时间输入，反向回到活动 Force 后自动 Release 再次生效。定向测试覆盖检查点创建前后以及丢弃未来提交的任务。
- [ ] **剩余范围。** 周期时钟和多段循环见批次 860。独立的待执行任务管理、槽内停点和变量下标仍待对照。定时执行需 harness 提供精确的下一槽 tick。5.054 的 forceable 模型持久检查点编译限制见批次 856。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-timed-859` 的 `compared.log`、`verdi/oracle.log`、`vcs/oracle.log`、`desktop/steps.json`、`desktop/force-time.png`、`focused.log`、`legacy.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 860

- [x] **配置 Verilator 周期时钟和多段信号编辑。** 对照本机 Verdi SVTB 手册第 38–39 页。时钟接受周期或频率、占空比、初始电平和自动释放。多段 Force 或 Deposit 接受绝对时间与相对延时混排、重复周期和可选停止时间。检查点保存计划的原始相位。定向测试覆盖停止 tick 与计划边沿相同、从活动周期恢复、反向回到活动相位以及自动释放。
- [x] **核对独立运行的两类计划。** 用 VCS 以 1 ps 精度重新编译同一 OpenTitan 仲裁器。周期 Force 单独运行和多段 Deposit 单独运行时，Verilator 5.040、5.054 与本机原版 Verdi/VCS 的请求和 grant 各 9 个槽末采样逐项一致。VNC 用标准 `launch.json` 验证 250 MHz、25% 占空比、自动释放、反向恢复以及带重复周期的多段 Deposit。
- [ ] **组合语义与入口边界。** 在同一输入网的两个不相交切片同时运行周期 Force 和周期 Deposit 时，Workbench 逐位应用两套计划。原版在部分槽末返回不同值，例如 3.5 ns 的输入为 `1111`，Workbench 对应槽末为 `1001`。单独运行各自一致，组合的原生语义仍待对照。Workbench 时钟留空起始时间时采用下一槽，原版表单默认当前时刻。任务管理见批次 861。槽内停点和变量下标仍待实现或核查。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-cycle-860` 的 `compared.log`、`precise/gui-clock/oracle.log`、`precise/gui-wave/oracle.log`、`precise/verdi/oracle.log`、`desktop/steps.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 861

- [x] **查看和取消 Verilator 待执行信号编辑。** 计划列表按下一次执行时刻排序，显示目标路径、切片、计划值、周期及停止时刻。可停止选中计划的未来操作，或同时立即释放该切片的活动 Force。VNC 使用标准 `launch.json` 验证了两种取消方式。
- [x] **保存计划标识及取消历史。** 检查点恢复保留待执行计划的标识。反向回到取消前恢复原计划相位，回放取消后的时间仍核对活动掩码及即时 Release。定向测试覆盖取消前后同 tick 的两个检查点、暂停过期和同一信号不同切片的独立计划。
- [x] **核对原版活动 Force 的释放。** 在 OpenTitan 仲裁器的同一输入位上，原版 Verdi/VCS 的原生 Release 停止后续周期强制。Workbench 的取消并释放在 Verilator 5.040、5.054 上与原版两次即时回读和七个后续请求及 grant 样本逐项一致。
- [ ] **管理范围。** UI 可取消而后重新安排计划。旧检查点中的早期计划没有分组标识，恢复后按待执行点显示。组合信号语义仍见批次 860。暂停采样变量下标见批次 862。语句停点 Deposit 见批次 863。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-manage-861` 的 `compared.log`、`verdi/oracle.log`、`vcs/oracle.log`、`desktop/steps.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 862

- [x] **以暂停采样表达式定位总线位和固定宽度切片。** 支持整型下标算术、`[base +: width]` 与 `[base -: width]`。适配器按 HDL 声明方向归一化位号，拒绝缺失采样、未知结果和越界坐标。VNC 用标准 `launch.json` 验证索引切片 Deposit、定时 Force、Release 和反向恢复。
- [x] **核对原版动态路径和冻结时机。** 本机 Verdi/VCS 直接接收 `tb.dut.req_i[tb.cycle]`、算术下标时返回目标不存在。读取 `tb.cycle=2` 后提交固定 `req_i[2]`，原版与 Verilator 5.040、5.054 在 3–6 ns 的请求和 grant 逐项一致。下标信号变化后，计划仍针对原位，检查点恢复同一位号。
- [ ] **范围。** 下标取自槽末暂停快照，采样位串按无符号读取。槽内语句停点 Deposit 见批次 863。源码局部索引和带符号采样类型见批次 865。执行时重新绑定仍待核查。

类型检查和构建通过。集中 Node 回归 291 项通过、553 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-index-862` 的 `resolved-verdi/oracle.log`、`resolved-vcs/oracle.log`、`compared.log`、`desktop/steps.json`、`desktop/resolved-slice.png`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 863

- [x] **Verilator 槽内语句停点 Deposit。** 支持具备写入能力的 DPI 探针，在同 tick 的两个赋值入口分别写入允许的 HDL 信号并立即回读。恢复执行后，原来的 RTL 继续消费调整后的值。适配器用语句序号拒绝从同 tick 另一停点留下的输入。实时波形在槽末提交。
- [x] **核对同 tick 反向恢复和原版读值。** 5.054 的 `--savable` Verilator 夹具从槽末检查点回放到编辑过的语句，核对写入前的采样并恢复同一条语句的 Deposit。VNC 用标准 `launch.json` 验证命令入口和反向恢复。Verilator 与原版 Verdi/VCS 的五次二位回读均为 `00 → 10 → 00 → 01 → 01`。旧 harness 的语句单步与反向兼容测试通过。
- [ ] **槽内剩余范围。** 当前验收覆盖显式暴露的二态信号与即时 Deposit。局部变量写入见批次 864。通用自动探针写入、Force/Release、定时编辑和直接保存槽内检查点仍待对照。

类型检查和构建通过。集中 Node 回归 292 项通过、552 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。最终构建复验语句序号校验及 VNC。证据见 `/tmp/ww-live-statement-edit-863` 的 `compared.log`、`verdi/oracle.log`、`vcs/run/oracle.log`、`desktop/steps.json`、`focused.log`、`legacy.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 864

- [x] **Verilator 自动任务局部变量 Deposit。** 在探针开放的活动帧中写入二态局部变量，按语句事件序号、任务和位宽校验目标，更新 Variables 和求值结果。源码继续执行时使用新值。反向回到原语句恢复写入，下次调用重新初始化局部值。
- [x] **桌面与适配器验收。** VNC 用标准 `launch.json` 验证 `local_value` 从 `0000` 写成 `0101`，恢复执行影响下游信号。反向同一语句读到 `0101`，下一次自动任务调用读到 `0000`。DAP 定向测试覆盖同 tick 误选语句、错误任务和位宽。
- [ ] **原版能力边界。** 本机 Verdi/VCS T-2022.06-SP2 对同一四位 `bit` 自动任务局部变量，在附着活动帧后可读到 `0000`，`force -deposit` 返回 `UCLI-FORCE-ERR-CAP`。其他 VCS 局部类型与探针自动生成仍按各自能力验证。

类型检查和构建通过。集中 Node 回归 292 项通过、552 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。最终构建复验局部变量定向用例。证据见 `/tmp/ww-live-locals-edit-864` 的 `desktop/steps.json`、`desktop/local-deposit.png`、`verdi/oracle.log`、`vcs/run/oracle.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 865

- [x] **按声明解释有符号下标，并读取当前任务的局部下标。** 复用调试端的 HDL 操作数类型校验。槽末定时计划可从有符号采样值绑定目标位。槽内 Deposit 可从活动任务的局部变量选择目标位或定宽切片，并按语句序号重放解析后的目标。
- [x] **原版与桌面验收。** 自动任务停点上，四位有符号下标 `1111` 表示 `-1`，表达式 `local_index + 2` 选中位 `[1]`。标准 `launch.json` 的 VNC 操作和本机 Verdi/VCS 回读一致，总线从 `0000` 变为 `0010`，继续执行得到相同下游值。反向回到该语句恢复 `0010`。OpenTitan 定时 Force 的有符号下标和此前固定坐标对照在 3–6 ns 逐点一致。
- [ ] **范围。** 缺少声明的采样位串按无符号整数读取。多维 packed 坐标见批次 866。执行时重新绑定和跨帧局部仍待核查。

类型检查和构建通过。集中 Node 回归 292 项通过、552 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-signed-index-865` 的 `compared.log`、`timed-compared.log`、`verdi/oracle.log`、`vcs/run/oracle.log`、`desktop/steps.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 866

- [x] **使用多维 HDL 坐标编辑 packed 信号。** 声明各维边界后支持选择外层元素、内层位和切片，处理升降序、负下标以及从采样信号或局部变量计算的下标。反向回放保留解析后的路径。定向测试核对超界、逆序、在表达式中读取多维 packed 位和回放。
- [x] **对照真实仿真器和桌面。** 原版 Verdi/VCS 与 Verilator 5.054 对 `[1:0][-1:0]` 夹具执行同一组 Deposit，回读均为 `0000 → 1000 → 1100 → 1101 → 1001`，槽末下游值相同。VNC 以标准 `launch.json` 执行四次写入，并验证反向回到原语句仍为 `1001`。
- [ ] **剩余验收。** 本批真实仿真器对照覆盖槽内 Deposit。多维 Force/Release 的对照见批次 867，VCS unpacked 数组元素编辑见批次 868。执行时重新绑定仍待验收。

类型检查和构建通过。集中 Node 回归 292 项通过、552 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-mda-edit-866` 的 `compared.log`、`verdi/oracle.log`、`vcs/run/oracle.log`、`desktop/steps.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 867

- [x] **多维 packed Force/Release 仿真器对照。** 用声明为 `[1:0][-1:0]` 的端口驱动原始 OpenTitan 仲裁器。Verilator 5.040、5.054 和原版 Verdi/VCS T-2022.06-SP2 的八组请求与 grant 回读一致。对照覆盖外层元素、由有符号采样下标选中的内层位、跨槽保持、单个位释放及整行释放。原版在 Release 后推进 1 ps 再采样下游 grant，给组合逻辑留出重新求值时间。
- [x] **定向验证部分强制和反向恢复。** DAP 测试覆盖未强制位的 Deposit、定时 Release，以及 Verilator 5.040 在活动强制下的检查点恢复和反向回放。5.054 的在线夹具通过，持久检查点受批次 856 所述编译限制。
- [x] **标准启动配置桌面复验。** VNC 验证选择外层元素、解析负的有符号下标、部分释放时 grant 由 `0001` 变为 `1000`，以及反向回到活动 Force 后恢复请求值 `0001`。

类型检查和构建通过。集中 Node 回归 292 项通过、552 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-packed-force-867` 的 `compared.log`、`verdi/oracle.log`、`vcs/run/oracle.log`、`focused.log`、`desktop/steps.json`、`desktop/partial-release.png`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 868

- [x] **VCS unpacked 数组元素 Deposit。** VCS 变量树将可读的整型叶元素标记为可编辑。适配器验证所选父数组、元素下标、暂停位置和栈帧绑定，执行原生 Deposit 并回读。在 Watch 的一维数组里复用当前表达式绑定，在多维数组里复用展开行的引用。拒绝越界、跨行、数组中间节点和过期选择。
- [x] **核对原版叶元素修改。** Verdi/VCS T-2022.06-SP2 中，`words[-1][3]` 由 `00010010` 变为 `00010111`，邻元素仍为 `01000111`。Workbench 的 DAP 定向测试及标准 `launch.json` 桌面命令调用复现该值和下游结果。更晚的时钟边沿覆盖 Deposit。原版也支持叶元素 Force、packed 位 Force 和部分 Release。过程变量在释放后保持末值，至下次 RTL 赋值更新。原版 UCLI 对中间行 `words[-1]` 返回对象不可用。
- [x] **验证 Verilator 原生二维数组写入。** 5.054 通过生成模型的元素值和强制掩码执行相同步骤，三个下游输出的七组结果与 VCS 一致。夹具在释放过程变量的对应位时保留其末值。5.040 为该模型生成依赖 `VlUnpacked` 按位运算的 C++，编译失败。
- [ ] **剩余验收。** VNC 自动化显示 Watch 菜单项，点击未触发扩展命令。使用同一 Watch 叶元素的参数通过命令调用后，输入框、写入和回读均通过。命令面板入口已在批次 870 验证，Watch 菜单派发仍待复验。Verilator 在线和检查点结果见批次 869。

类型检查和构建通过。最终 Node 回归 294 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-unpacked-868` 的 `fixture-oracle/vcs/oracle.log`、`fixture-oracle/verdi/oracle.log`、`focused-final.log`、`desktop/desktop.json`、`desktop/deposited.png`、`5040/compile.log`、`5054/oracle.log`、`node-final.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 869

- [x] **Verilator 定长 unpacked 数组的元素编辑。** 可在暂停后选择数组和逐维下标，再选取元素内的 packed 位或切片。Workbench 读取有符号采样值，校验数组和元素的声明边界，并将对应的 HDL 叶路径交给仿真器。定时编辑保存提交时解析的叶路径，后续下标信号的变化不会改变目标。
- [x] **对照原版语义并验证桌面。** 二维数组 `[-1:0][3:2]` 的三个输出，在 Workbench 和原版 Verdi/VCS 的七组读值一致。标准 `launch.json` 验证了动态行选择、位段 Deposit、元素 Force、部分 Release 和下一次 RTL 写入覆盖。过程变量在释放时保留被释放位的末值。
- [x] **保存并回放数组 Deposit。** Verilator 5.054 的可保存夹具在新进程中恢复检查点，按原始数组坐标执行定时 Deposit。VNC 反向回到定时写入处，读到相同值。定向测试还覆盖漏填维度、整数越界及试图对 unpacked 维做切片。
- [ ] **仿真器限制与剩余范围。** 5.054 的原生 forceable 数组可在线 Force 和 Release，`--savable` 所生成的 C++ 缺少 `VlForceVec` 的读写运算符。已验证的持久检查点为 Deposit 模型。原版对执行时绑定的探测见批次 870，槽内定长数组 Deposit 见批次 871。动态容器仍待核查。

类型检查和构建通过。集中 Node 回归 295 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。最终构建额外复验了越界整数和原版读值。证据见 `/tmp/ww-live-unpacked-869` 的 `compared.log`、`focused-final.log`、`desktop/steps.json`、`desktop/run-key.log`、`force-savable/build.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 870

- [x] **编辑目标的下标可读取采样数组。** Verilator 编辑复用断点条件的 unpacked 叶元素读取和声明校验。例如 `[TOP.row][2 + TOP.words[TOP.row][3][1]][2:0]` 从暂停快照算出元素和位段。真实模型覆盖立即 Deposit、定时编辑、越界读取产生 X 时拒绝写入，以及从检查点回放。VNC 验证了命令输入和回放读值。
- [x] **核对定时操作的目标绑定。** 本机 Verdi/VCS T-2022.06-SP2 的 `force` 拒绝动态 unpacked 下标、带算术的 unpacked 下标和动态 packed 下标，均返回 `UCLI-FORCE-OBJ-NOT-FOUND`。用当时的采样值解析固定叶路径后，原版和 Workbench 都编辑提交时选定的 `words[-1][3]`。下标在执行前变动时，4、5、7 ns 的两个输出仍逐项一致。原版对照分别通过 Verdi GUI 的 `-play` 和 VCS UCLI 执行。
- [x] **从命令面板 Deposit VCS 数组元素。** 暂停会话后输入完整 HDL 叶路径，Workbench 先读取该元素再显示字面量输入。标准 `launch.json` 的 VNC 验证修改 `words[-1][3]` 至 `00010111`，邻元素仍为 `01000111`。
- [ ] **剩余验收。** VCS Watch 右键菜单在桌面自动化中仍未发出扩展请求。定时操作的原版探测覆盖本机版本、整数数据和定长数组。槽内定长数组 Deposit 见批次 871。动态容器仍待核查。

类型检查和构建通过。集中 Node 回归 295 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-edit-870` 的 `compared.log`、`vcs/evidence.log`、`verdi/evidence.log`、`focused-final.log`、`vcs-desktop/desktop.json`、`verilator-desktop/steps.json`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 871

- [x] **Verilator 槽内定长数组 Deposit。** 二维数组 `[-1:0][3:2]` 的叶元素通过 DPI 探针开放写入。第一个语句使用当前任务的有符号 `local_index` 写入元素，第二个语句读取该元素的一位来计算下一次写入位置。VNC 使用标准 `launch.json` 完成三次写入，再反向回到同一 tick 的两个语句停点。
- [x] **原版对照和反向绑定校验。** Verdi GUI、VCS UCLI 和 Workbench 的五组数组元素和下游读值逐项相同。反向回到第一个语句时两个元素为 `1010 / 0000`，回到第二个语句时为 `1011 / 0101`。回放在重放 Deposit 前核对元素目录、packed 位序和采样声明。定向测试模拟读取值相同但声明位序变化的候选进程，Workbench 拒绝其写入并保留原会话。
- [x] **防止 VCS 跨线程写错对象。** 本机 Verdi/VCS T-2022.06-SP2 附着到线程 3 后，读取返回线程 3 的类成员，原生 Deposit 却把同名动态数组、队列和关联数组元素写入活动线程 4。该构建的 `-frame_id` 被命令行拒绝，按相对对象路径发起的对象身份探测在两个线程都返回同一活动对象。Workbench 拒绝非活动帧的 Deposit，定向测试确认被拒绝的请求未改动活动线程。活动帧的动态数组、队列和关联数组元素可正常写入和回读。
- [ ] **剩余范围。** 槽内数组 Force/Release、Verilator 动态容器、自动探针写入、VCS 非活动帧的精确写入和直接保存槽内检查点仍待核查。当前使用槽末检查点回放到指定语句。

类型检查和构建通过。槽内批次集中 Node 回归 295 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。加入 VCS 的帧保护后复验了 4 项定向测试。证据见 `/tmp/ww-live-statement-array-871` 的 `desktop/steps.json`、`desktop/array-deposit.png`、`vcs/run/oracle.log`、`verdi/oracle.log`、`focused-both.log`、`dynamic-probe/inactive.log`、`dynamic-probe/verdi/inactive.log`、`dynamic-probe/frames.log` 和 `dynamic-probe/binding.log`。

### 长期对齐批次 872

- [x] **Verilator 动态数组和队列的元素 Deposit。** harness 提供已采集的元素路径、packed 位序和容器长度。Workbench 在编辑时校验当前下标，容器缩短或删除后撤下对应入口，扩展后重新开放。标准 `launch.json` 的 VNC 验证创建、写入、缩短、扩展、删除和反向恢复。Verdi GUI、VCS UCLI 和 Workbench 的六组元素及下游结果一致。
- [x] **定时编辑和检查点恢复。** 计划保存固定下标。在开始执行该时间槽前有该下标时应用 Deposit。缺席时跳过该次操作，后续计划照常执行。4 ns 缺席、6 ns 重新出现，以及与容器更新同 tick 的两组矩阵分别与 VCS 一致。VNC 验证了定时执行与反向回放。定向测试在元素缺席时保存检查点，新进程能恢复仍待执行的计划。
- [ ] **版本边界。** Verilator 5.054 的 `--savable` 生成代码缺少 `VlQueue` 序列化，本批用夹具专用实现保存并恢复两种容器。VCS T-2022.06-SP2 接受这些元素的定时 Deposit，试探动态数组元素持续 Force 时报告 `UCLI-FORCE-ERR-CAP`。关联数组见批次 873。槽内动态容器和原生持续 Force 仍待核查。

即时编辑的集中 Node 回归 296 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。定时编辑追加了类型检查、构建、定向测试和桌面对照。证据见 `/tmp/ww-live-collection-872` 的 `desktop/steps.json`、`desktop/timed.json`、`vcs/oracle.log`、`verdi/oracle.log`、`compared-timed.log`、`focused-timed.log` 和 `model/native-savable.log`。

### 长期对齐批次 873

- [x] **Verilator 关联数组整数键和字符串键 Deposit。** harness 在 `depositAssociative` 中登记已采集的元素及各自的存在位。Workbench 支持整数表达式或带引号的字符串键，并可选择元素内的 packed 位段。读值对照覆盖负键 `-3` 和包含点号、空格、方括号的字符串键 `"a.b x]"`。
- [x] **键删除、重建和反向回放。** VNC 使用标准 `launch.json` 验证即时写入、定时写入和反向恢复。键缺席时跳过该次定时 Deposit，重建后仍可执行之后的计划。定向测试从键缺席时保存的检查点恢复计划。Workbench、VCS UCLI 与 Verdi GUI 的五组键值一致。VCS 对本夹具字符串键的 packed 位段形式返回 `UCLI-FORCE-OBJ-NOT-FOUND`，原版对照使用等价的整元素 Deposit。
- [ ] **剩余范围。** 已验证槽末、已登记的键、整元素与 packed 位段 Deposit。用关联读值作为断点表达式操作数见批次 874。Verilator 的运行中按需登记新键、槽内动态容器与持续 Force 仍待核查。

集中 Node 回归 296 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。最终构建通过类型检查并复验关联键。证据见 `/tmp/ww-live-assoc-873` 的 `desktop/steps.json`、`desktop/associative.png`、`vcs/oracle.log`、`verdi/oracle.log`、`focused-final.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 874

- [x] **Verilator 关联数组断点表达式。** `sv:` 条件可读取带引号的字符串键、采样整数表达式计算的键以及元素的 packed 位段。未登记的常量键无法绑定。动态下标指向未登记的键时返回 X。已登记但当时缺席的键，可由 harness 提供符合 HDL 声明的默认值。
- [x] **原版对照和反向继续。** VCS 的 HDL 读取在 1、3、5 ns 分别得到 `129 / 66`、`0 / 0` 和 `25 / 40`。Workbench 在标准 `launch.json` 会话中用同一断点命中这三个时间点，反向继续从 5 ns 回到 3 ns。Verdi GUI 和 VCS UCLI 的直接 `stop -condition` 对本夹具两个关联路径均返回对象未找到。
- [ ] **剩余范围。** 字符串变量键见批次 875，槽末新键在线发现见批次 876。槽内动态容器仍待核查。

类型检查和构建通过。集中 Node 回归 297 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-assoc-break-874` 的 `desktop/steps.json`、`desktop/breakpoint.png`、`vcs/sampled/simulation.log`、`vcs/oracle.log`、`verdi/oracle.log`、`focused-final.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 875

- [x] **字符串变量键和 Watch 表达式。** Verilator harness 从实际 HDL `string` 变量取得键，随槽末采样发送。Workbench 的条件断点和 Watch 共用 `sv:` 求值。真实 Verilator 声明树与 harness 提供的采样类型同时加载时，条件也能读到用负索引访问的整数关联数组。VNC 上从标准 `launch.json` 启动，1、3、5 ns 读值 `0x42`、`0x37`、`0x28`，与 VCS UCLI 和 Verdi 附加会话内执行的 HDL 读值一致。反向继续从 5 ns 回到 3 ns，恢复键 `alt` 和对应值。
- [x] **按变量键 Deposit 和回放。** VNC 在 3 ns 用 `[TOP.name_key][3:0]` 编辑 `alt` 的低位并回读 `0x3c`。Verilator 测试在 3 ns 用同一个变量键安排 6 ns 的 Deposit，5 ns 变量改为另一个键，6 ns 仍写入提交时选中的 `alt`。从包含待执行计划的检查点回放得到相同结果。
- [ ] **运行中登记和槽内观测。** 静态目录中，7 ns 的 `untracked` 超出 harness 的登记范围，Workbench 显示 `X`，VCS 直接执行 HDL 读取得到该缺席元素的默认值 `0`。槽末完整目录见批次 876，语句停点及原始 HDL 字节串分别见批次 877 和 881。

类型检查和构建通过。集中 Node 回归 297 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。同 tick 毛刺、同 ID 插入重试和跨工作树归组的三项优先回归均通过。证据见 `/tmp/ww-live-string-key-875` 的 `desktop/steps.json`、`desktop/breakpoint.png`、`vcs/simulation.log`、`vcs/oracle.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 876

- [x] **槽末发现新关联键。** Verilator 5.054 harness 从实际整数和字符串关联数组枚举当前键。两数组从空开始，启动时已绑定到尚未出现的常量键及变量键。7 ns 首次发现 `"found. [7]"` 与 `-2`，值为 `0x5a` 与 `0x51`。9 ns 删除后 Watch 和断点读取 HDL 默认值 0。键的波形轨道从 7 ns 开始，删除后采为 X，可在完整实时查看器浏览，也可随波形导出。
- [x] **编辑和反向回放。** 标准 `launch.json` 的 VNC 会话验证新键自动出现在完整波形中，并用变量键 Deposit 将字符串元素改为 `0x5c`。从 9 ns 反向继续可恢复 7 ns 的编辑。定向测试还核对了 8 ns 定时 Deposit、从删除后的检查点恢复待执行计划、10 ns 因键缺席跳过计划、回到发现之前再运行时重新发现键。
- [x] **VCS 与 Verdi 对照。** VCS UCLI 和 Verdi T-2022.06-SP2 附加会话内执行的同一段 HDL，在 7 ns 读到两个新键且存在位均为 1，在 9 ns 读到两个缺席元素的默认值 0 且存在位均为 0。两者的原生 `stop -condition` 都以 `UCLI-STOP-EXPR-PARSE` 拒绝字符串变量下标。
- [ ] **剩余范围。** 完整目录要求 harness 逐槽枚举并随检查点保留已观察键的登记。语句停点新键观测见批次 877，原始字节键见批次 881，部分目录的临时读取见批次 882。持续 Force 仍待核查。

类型检查和构建通过。集中 Node 回归 298 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-online-assoc-876` 的 `desktop/steps.json`、`desktop/online.png`、`vcs/ucli.log`、`verdi-final/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 877

- [x] **槽内动态容器的观察与编辑。** Verilator 5.054 的 DPI 探针在同一个 1 ns 时间槽提供三个语句快照。条件断点和 Watch 依次读取字符串键 `"hot. [0]"` 插入后的 5、删除后的默认值 0 和重建后的 7。停点可用字符串变量选择关联数组元素，用任务局部整数表达式选择动态数组的 packed 位段，也可修改队列元素。元素消失后拒绝编辑，旧停点提交的请求按语句序号拒绝。
- [x] **原版对照和反向恢复。** VCS UCLI、Verdi T-2022.06-SP2 附加会话和 Workbench 均在首个语句停点写入 `0xc`、`0x3`、`0x4`，后续语句的派生值为 11，槽末为 8。标准 `launch.json` 的 VNC 会话通过三次反向单步回到首次停点并恢复三项编辑。回放核对语句序号、集合目录、长度、键存在位及编辑前后的值。
- [ ] **剩余范围。** 验证覆盖显式探针上的即时 Deposit。槽内持久检查点、持续 Force/Release、自动探针和未采集的类对象或任务局部集合仍待核查。实时波形的时间槽样本在槽末提交，各语句状态可在调试停点查看。

类型检查和构建通过。集中 Node 回归 299 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-statement-collections-877` 的 `comparison.log`、`desktop/steps.json`、`desktop/deposit.png`、`vcs/edit.log`、`verdi-edit/edit.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 878

- [x] **动态数组和队列的长度及元素读值。** Verilator harness 的实际 `.size()` 和元素采样可用于 `sv:` Watch 和断点，包括按当前长度计算最后一个元素和选择 packed 位段。VCS 的两态和四态控制样本确认负数、越界及未知下标分别返回 0 和 X。Workbench 按元素声明执行对应规则。波形轨道在缺席处显示探针记录的 X。
- [x] **真实仿真与桌面对照。** VNC 通过标准 `launch.json` 验证 1、3、5、7 ns 的增长、缩短和清空，以及从 5 ns 反向回到 3 ns。VCS 与 Verdi 附加会话的 HDL 读取逐行一致。5 ns 的队列长度为 4，夹具记录索引 0 至 2。Workbench 将索引 3 标为 X，原版 HDL 读取为 `0xe1`。索引 4 越界，两边均为 0。VCS UCLI 对当前夹具的数组长度条件返回 `UCLIEXPR_NYI_CBK`，对队列叶条件返回 `UNKNOWN_UI_DESIGN_OBJECT`。
- [ ] **剩余范围。** 队列 `[$]` 和关联数组读方法见批次 879。未采集元素的临时读取、持续 Force/Release 和槽内持久检查点仍待对齐。

类型检查和构建通过。集中 Node 回归 300 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。最终 6 项 Verilator 定向测试包含从有 4 个元素的队列检查点恢复。证据见 `/tmp/ww-live-collection-read-878` 的 `desktop/steps.json`、`vcs/sim.log`、`vcs/fixture/simulation.log`、`vcs/fixture/expressions.log`、`verdi/verdiLog/novas_sim.log`、`focused-final.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 879

- [x] **队列末尾下标。** Verilator Watch、断点及 Deposit 支持 `[$]` 和 `[$-1]`，也能在语句探针停点使用。在 1 ns 对队列末尾安排 6 ns 写入，恢复包含待执行计划的检查点后，Deposit 写入提交时的索引 1，增长后位于索引 2 的元素仍为 `0x91`。
- [x] **关联数组计数与存在性。** 完整目录支持 `.num()`、`.size()` 和 `.exists(key)` 的 32 位 `int` 结果，覆盖已登记后删除的键、尚未出现的键、字符串变量及整数表达式。VCS 控制样本的未知整数键返回 0。VNC 以标准 `launch.json` 验证 1、3、5、7、9 ns 的正向命中及 9 ns 反向到 7 ns，七项 Watch 在所有停点都与 VCS 和 Verdi 附加会话的 HDL 对照一致。
- [ ] **剩余范围。** 动态数组和队列的未采集元素读取见批次 880。队列切片、关联数组的 `first/next` 等带输出参数的遍历方法仍待对齐。

类型检查和构建通过。集中 Node 回归 300 项通过、551 项按夹具配置跳过。首轮 Chromium 与构建并行时读到暂缺的 `dist/webview/wave.js`。在构建结束后完整复跑，43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-collection-methods-879` 的 `desktop/steps.json`、`vcs/methods.log`、`vcs/fixture/simulation.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright-rerun.log` 和 `soc.log`。

### 长期对齐批次 880

- [x] **暂停时临时读取未采集的集合元素。** Verilator 5.054 在 5 ns 实时读取未采集的队列末项 `0xe1` 和动态数组元素 `3`。Watch 可把读出的数组元素用于同一表达式里的队列下标并提取高四位。并发 Watch 按停点进行查询。Workbench 校验 tick、语句序号、元素路径和位宽。语句探针测试在 1 ns 的同 tick 停点读到未采集队列末项 `0xe`。
- [x] **真实模拟器对照和反向复验。** VCS 与 Verdi 附加会话的四路 HDL 读值一致。VNC 用标准 `launch.json` 验证了 5 ns 的实时读值、7 ns 清空后的默认值，以及反向回到 5 ns 重新查询。查询结果只用于 Watch，测试核对了波形历史、首次采样位置和断点采样。
- [ ] **剩余范围。** 查询依赖 harness 开启 `collectionReads`。批次覆盖长度已采集的一维动态数组和队列的 integral 叶元素。复合元素、槽内持久检查点和运行期间断点按需查询仍待对齐。

类型检查和构建通过。集中 Node 回归 301 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-collection-query-880` 的 `desktop/steps.json`、`vcs/simulation.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 881

- [x] **关联数组原始字节键。** Verilator harness 以字节模式登记 `ff 2e` 和 `c3 bf 2e` 两个不同的字符串键。Workbench 按原字节采样、绑定与显示。Watch、断点和 Deposit 支持字符串变量、八进制字节转义和普通 UTF-8 文本。
- [x] **删除、重建和检查点恢复。** VNC 用标准 `launch.json` 验证 1、3、5 ns 的断点和反向回到 3 ns，键和值与 VCS、Verdi 附加会话的 HDL 读取一致。定向测试验证立即 Deposit 只改 `ff 2e` 键。定时 Deposit 经删除、重建和检查点恢复后仍指向这个键，另一键保持 `0x18`。
- [ ] **剩余范围。** 验证使用 Verilator 完整关联目录的字节模式，槽内专用字节夹具和两种编码之间的跨工具项目交换仍待核查。

类型检查和构建通过。集中 Node 回归 302 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-byte-keys-881` 的 `desktop/steps.json`、`vcs/simulation.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 882

- [x] **关联数组部分目录的临时读取。** Verilator 暂停态 Watch 可读取未登记的整数键和原始字节键，并对它们调用 `.exists()`。键存在时返回实际值。仿真器确认缺席时返回 HDL 默认值和存在性 0。仿真器无法确认时结果为 X。完整目录的计数和存在性用例继续通过。
- [x] **原版与桌面对照。** VNC 通过标准 `launch.json` 在 1、3、5 ns 观察目录外的 `ff 2e` 与 `-3`，检查删除、重建、变量键以及反向回到 3 ns。六路 Watch 与 VCS 和 Verdi 附加会话中的 HDL 读取一致。定向测试核对了临时读值的作用域，波形和自动断点仍使用采集样本。
- [ ] **剩余范围。** 槽末函数断点主动查询见批次 883，语句停点部分关联目录见批次 884。复合元素和持续 Force 仍待对齐。

类型检查和构建通过。集中 Node 回归 303 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-assoc-query-882` 的 `desktop/steps.json`、`vcs/simulation.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 883

- [x] **槽末函数断点主动查询。** 使用 `breakpointCollectionReads` 启动 Verilator harness 后，`sv:` 函数断点可查询未采集的关联键和队列元素，同时支持附加条件与命中计数。测试涵盖原始字节键、负整数键、缺席默认值和队列末项。
- [x] **在反向继续时核对未采集的断点操作数。** 从命中之前的检查点重放，使用原命中时的读取坐标核对结果。VNC 正向停在 1、3、5 ns，与 VCS 和 Verdi 附加会话中的同一 HDL 条件一致。反向从 5 ns 回到 3 ns，再继续命中 5 ns。定向测试注入查询结果偏差，确认拒绝切换会话并保留 5 ns 的原停点。
- [ ] **剩余范围。** 本批覆盖开启配置的 Verilator 槽末函数断点。源码条件、波形项目条件和复合元素的主动查询仍待对齐。

类型检查和构建通过。集中 Node 回归 304 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。证据见 `/tmp/ww-live-breakpoint-query-883` 的 `desktop/steps.json`、`vcs/simulation.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 884

- [x] **语句入口源码条件断点主动查询。** Verilator 探针在同一 1 ns 时间槽的事件序号 2、3、4 分别读到未录波关联键 `0xb`、缺席默认值 `0`、重建后的 `0xd`，并在序号 2 查询未录波的队列末项 `0xe`。使用标准 `launch.json` 和 VS Code 源码行断点验收。
- [x] **同 tick 反向继续保持语句顺序。** VNC 正向从序号 2 到 3 再到 4，反向从 4 回到 3 再到 2。定向测试注入序号 3 的查询结果偏差，验证拒绝替换当前仿真，保留序号 4 的停点。回放核对断点触发时的读值，然后恢复用户在该语句的编辑。
- [ ] **剩余范围。** 波形项目的信号和一次性时间断点见批次 885。复合元素和 Force 的主动查询仍待对齐。

类型检查和构建通过。集中 Node 回归 305 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。VCS 和 Verdi 附加会话中的 HDL 条件输出均为 1 ns 的序号 2、3、4。VCS 的辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的 `simv` 和 KDB 可用于本次对照。证据见 `/tmp/ww-live-source-query-884` 的 `desktop/steps.json`、`vcs/simulation.log`、`vcs/compile.log`、`verdi-final/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 885

- [x] **波形项目的信号及时间条件主动查询。** 标准 `launch.json` 加载保存的 `.waveproj`，以时钟上升沿、绝对时间和相对时间触发槽末查询。用夹具验证未录波的关联数组键、缺席默认值及队列末项。4 ns 条件为假，随后为真时未补触发。
- [x] **恢复同槽同时命中的断点组。** VNC 正向在 1、3、5、7 ns 停下，命中组与 VCS 和 Verdi 附加会话中的 HDL 条件一致。反向回到 5 ns 时恢复两个断点的命中标识，继续反向回到 3 ns，再正向命中 5 ns。定向测试注入查询差异，确认会话和停点保留。
- [ ] **剩余范围。** 槽末采样的周期定时见批次 886。槽前求值和信号变化事件主动查询仍待对齐。

类型检查和构建通过。集中 Node 回归 306 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。VCS 辅助索引进程报告崩溃，生成的仿真程序和 KDB 完成了本次原版对照。证据见 `/tmp/ww-live-project-query-885` 的 `desktop/steps.json`、`vcs/simulation.log`、`vcs/compile.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 886

- [x] **周期定时断点的首周期条件、相位和跳过计数。** Verilator 可从 `.waveproj` 绑定槽末周期断点。两个 3 ns 周期分别在首周期判真和判假。判真者消耗一次跳过后在 6、9 ns 命中，判假者此后不触发。独立的 4 ns 周期在 4、8 ns 命中。VCS UCLI、Verdi 脚本与标准 `launch.json` 的 VNC 会话正向命中序列一致。
- [x] **反向恢复首周期查询。** VNC 从 9 ns 依次反向回到 8、6、4、1 ns，再正向命中 4、6 ns。测试改变了 3 ns 首周期的实时回复，验证回放到后续命中时仍会检查该证据，并在偏差时保留原会话。
- [ ] **剩余范围。** Verilator 在没有普通采样的 tick 主动唤醒见批次 887。槽入口求值见批次 888，跨进程持久化断点状态仍待对齐。

类型检查和构建通过。集中 Node 回归 307 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照通过。VCS 辅助索引进程报告崩溃，生成的仿真程序和 KDB 完成了对照。证据见 `/tmp/ww-live-periodic-project-886` 的 `desktop/steps.json`、`vcs/simulation.log`、`vcs/compile.log`、`verdi/verdiLog/novas_sim.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 887

- [x] **在没有普通采样的 tick 精确停住。** 支持 `timeBreakpoints` 的 Verilator harness 提供下一常规事件的 tick，并可在事件之前按项目断点推进。1 ns 绝对条件断点命中，3 ns 首周期条件读取未采集的键并消耗一次跳过，9 ns 周期断点命中。VCS UCLI 和 Verdi T-2022.06-SP2 附加仿真用等价 HDL 条件对照。两边和标准 `launch.json` 的 VNC 会话均在 1、4、6、8、9 ns 停下，断点 ID 顺序均为 4、3、1、3、1。
- [x] **反向复现空闲时间槽和普通事件。** VNC 从 9 ns 依次反向停在 8、6、4、1 ns，再正向命中 4、6、8、9 ns。定向测试核对实际样本 tick，在 6 ns 常规槽执行已安排的 Deposit，并验证回到提交前的时刻再运行时恢复原 HDL 结果。篡改 3 ns 空闲槽首次条件查询后，反向继续报告分歧并保留 9 ns 的原会话。
- [ ] **剩余范围。** 槽入口能力见批次 888。只支持 `advance-to` 的驱动在槽末求值。时间槽中间停点和跨进程持久化断点状态仍待对齐。

类型检查和构建通过。集中 Node 回归 308 项通过、551 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。VCS 的辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的 `simv` 和 KDB 完成了原版对照。证据见 `/tmp/ww-live-exact-project-887` 的 `desktop/steps.json`、`desktop/exact-project.png`、`comparison.log`、`vcs/compile.log`、`verdi/verdiLog/`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 888

- [x] **在 HDL 和定时编辑之前判断时间条件。** 支持 `timeSlotEntryBreakpoints` 的 Verilator 驱动能停在常规槽和空闲槽的入口。2 ns 槽入口的队列为空，继续后队列已有两个元素。6 ns 入口还能查询稍后会被删除的键，定向测试验证定时 Deposit 在槽入口之后执行，槽末读到修改值。VCS UCLI 与 Verdi T-2022.06-SP2 附加会话的等价条件均为真，后续 HDL 执行后转假。
- [x] **区分并回放同 tick 的停点。** VNC 以标准 `launch.json` 在 2 ns 和 6 ns 分别观察槽入口时间断点与槽末信号断点，并验证正向、反向、再次正向的停点顺序。定向测试篡改在 3 ns 槽入口取得的首周期条件读值，验证拒绝替换会话。普通反向单步可以从空闲槽入口回到前一个已完成槽。
- [ ] **剩余差距。** 6 ns 同时到期的两个定时断点在原版中逐次暂停，Workbench 当前一次暂停并报告两个 ID。直接检查点保存需要完成当前槽。已完成槽的定时断点状态跨进程恢复见批次 889。

类型检查和构建通过。集中 Node 回归 310 项通过、550 项按夹具配置跳过，包含 VCS 波形项目时间和边沿断点。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了原版对照。证据见 `/tmp/ww-live-time-entry-888` 的 `desktop/steps.json`、`desktop/slot-entry.png`、`comparison.log`、`vcs/compile.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 889

- [x] **跨进程恢复定时断点。** 在 4 ns 保存，重启两个标准 `launch.json` 会话之间的 Verilator 进程。已结算的 1 ns 相对断点保持结算，待执行的相对断点仍在 5 ns 命中。周期断点保留首周期条件与剩余跳过次数。原版 Verdi 附加会话和 VCS UCLI 各自保存并由新进程恢复，观测到 5、8、9、12 ns 的相同停点时间。12 ns Workbench 同时列出两个命中。原版日志记录了该 tick 首个停止点。
- [x] **恢复分支、改动定义与旧档案。** 定向测试从恢复后的 9 ns 回到 8 ns，重跑再保存，第二次重启仍保持原相位。改过的相对定义从恢复点起算。旧版 manifest 沿用原有加载规则，格式错误的断点记录会被拒绝。VNC 覆盖 4 ns 保存、新会话恢复、5 至 12 ns 的正向停点以及从 12 ns 反向回到 9 ns。
- [ ] **剩余差距。** 槽末检查点恢复信号及源码断点计数见批次 890。槽入口检查点和保存点之前的反向历史仍待对齐。本机原版要求保存、恢复采用相同运行模式，UCLI 档案直接交给 Verdi 附加会话恢复时报告模式变化。

类型检查和构建通过。集中 Node 回归 311 项通过、550 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-time-checkpoint-889` 的 `desktop/steps.json`、`desktop/restored.png`、`vcs/restore.log`、`verdi/restore/verdiLog/`、`comparison.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 890

- [x] **跨进程恢复源码、信号沿和函数断点计数。** 在 2 ns 槽末保存并启动新进程，1 ns 已触发的项目源码一次性断点保持结算。项目上升沿断点在 3 ns 命中，VS Code 源码断点在 5 ns 的第三次匹配暂停。槽末函数断点每三次匹配触发，恢复后在 5、11 ns 暂停。VCS UCLI 与 Verdi 附加会话从各自原生检查点重开，在 3、5 ns 命中等价的信号沿及源码断点。原版用 HDL 计数复核函数条件的 5、11 ns 时刻。
- [x] **从恢复后的同 tick 暂停点回放。** VNC 使用标准 `launch.json` 和 VS Code 编辑器断点，在 5 ns 从槽末函数断点反向回到同 tick 的源码语句入口，再回到 3 ns。正向重跑在相同位置停住，11 ns 的函数断点仍按原计数触发。定向测试还覆盖再次存盘恢复、修改命中条件后重新计数和拒绝无效计数档案。
- [ ] **剩余差距。** 计数恢复覆盖在恢复点重新绑定同定义的断点。槽入口跨进程恢复见批次 891，槽内语句停点及保存点之前的反向历史仍待对齐。函数断点原版对照通过 HDL 计数验证触发时刻。

类型检查和构建通过。集中 Node 回归 312 项通过、550 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了原版对照。证据见 `/tmp/ww-live-hit-checkpoint-890` 的 `desktop/steps.json`、`desktop/restored-counts.png`、`comparison.log`、`vcs/compile.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 891

- [x] **在槽入口保存和跨进程恢复。** Verilator 驱动可保存上一已完成槽的状态及入口位置。Workbench 重开后核对入口采样，保留待执行的定时 Deposit。VNC 用标准 `launch.json` 从 6 ns 槽入口保存并重启，读取队列头 `0x56`。继续后槽末为 `0xa6`。从槽末反向单步回同 tick 入口并重跑，两处读值均复现。定向测试覆盖 9 ns 空闲槽、断点相位延续和入口采样校验失败。
- [x] **原版 VCS UCLI 和 Verdi 独立进程对照。** 两种原版会话在 6 ns 保存前均读到 `present=1`。重启恢复过程中均执行了该槽的 HDL，首次读取为 `present=0`。三种流程从恢复点继续后均在 8、9 ns 命中后续断点。Workbench 的入口恢复可继续观察 HDL 执行前的状态。
- [ ] **剩余差距。** 槽入口存盘需要驱动明确支持。活动语句停点见批次 892，保存点之前的反向历史仍待对齐。

类型检查和构建通过。集中 Node 回归 313 项通过、550 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-entry-checkpoint-891` 的 `desktop/steps.json`、`desktop/restored-entry.png`、`comparison.log`、`vcs/restore.log`、`verdi/restore/verdiLog/`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 892

- [x] **跨进程恢复活动语句。** VNC 使用标准 `launch.json` 从 1 ns 的第二条语句保存并重启，恢复后调用栈定位到同一源码位置，`first_q=1`、`second_q=0`。单步到第三条语句后读到 `second_q=1`，反向单步和反向继续均可回到保存的语句入口。定向测试验证槽内局部变量和信号切片 Deposit 依序重放，再次保存可恢复相同编辑，采样校验失败会拒绝启动。
- [x] **原版对照。** VCS UCLI 与 Verdi T-2022.06-SP2 在启用 Interactive Rewind 的会话档案中均恢复了同一组槽内读值，继续后读到 `second_q=1`。普通 `save` 在源码断点停点报告 `UCLI-123`。VCS 的辅助索引进程报错，生成的仿真程序和 KDB 完成了对照。
- [ ] **剩余差距。** 保存活动语句依赖可重放的 Verilator 驱动和有序语句记录。保存点之前的反向历史见批次 893。

集中 Node 回归 314 项通过、550 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-statement-checkpoint-892` 的 `desktop/steps.json`、`desktop/restored-statement.png`、`comparison.log`、`vcs/reverse/`、`verdi/reverse-restore/verdiLog/`、`final-focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 893

- [x] **跨进程保留反向历史。** Verilator 启用 `persistReplayHistory` 后，档案包含回放起点快照、波形、语句采样、仿真编辑和断点记录。VNC 使用标准 `launch.json` 在 5 ns 保存并重启。反向从槽末回到同一 tick 的源码入口，再到 3、2、1 ns。再次正向执行时，信号、源码和函数断点按原顺序命中。
- [x] **保留定时断点历史及其证据。** 定向测试从 9 ns 的档案跨进程回到槽入口和更早的 8、5、4、1 ns。改变 3 ns 首周期条件查询的回读会拒绝回放。还验证了重新归档以及拒绝内容摘要不符的档案。
- [x] **原版会话档案对照。** VCS UCLI 和 Verdi T-2022.06-SP2 从各自的 5 ns 档案恢复后均能回到已归档的 3 和 1 ns。原版读到的计数为 1 和 0，重新推进至 5 ns 时计数为 2。Workbench 的定向验收同时覆盖已记录的中间断点及同 tick 槽内位置。
- [ ] **剩余验收。** 长时记录和持久外部服务日志见批次 894。超出运行时事件缓冲的语句归档见批次 896。

集中 Node 回归 314 项通过、550 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。最终类型检查、构建及三项定向测试通过。证据见 `/tmp/ww-live-replay-archive-893` 的 `desktop/steps.json`、`desktop/restored-history.png`、`comparison.log`、`final-focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 894

- [x] **长时档案压缩及兼容。** 流式 gzip 写入波形档案，继续支持早期纯 JSONL 档案。定向测试覆盖摘要错误与具有匹配摘要的截断压缩流。OpenTitan 仲裁器 40,001 个采样点的历史文件由 7,389,463 字节降至 712,127 字节，减少 90.4%。本机单次复测的保存耗时约 0.20 秒，恢复约 0.30 秒。250,001 个采样点的压缩历史约 4.45 MB，保存约 1.35 秒，恢复约 1.26 秒，从 250,000 ns 回到 8,192 ns 约 0.52 秒。
- [x] **跨进程复用外部服务响应。** VNC 用标准 `launch.json` 运行真实 Verilator Unix socket 夹具，在 19 ns 保存并重启，退到 9 ns 再运行到 19 ns。原有 11 条服务请求只发送一次。到 21 ns 时才发送序号 11 的新请求。VCS 生成的原版样本及 Verdi nWave 的 FSDB 读值均与 Workbench 在 9、19、21 ns 的结果一致。
- [x] **后续归档覆盖。** 归档中间检查点见批次 895，超出运行时事件缓冲的语句归档见批次 896，持久化服务日志的离线恢复见批次 898。

集中 Node 回归 320 项通过、545 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。最后的解压错误处理经类型检查、构建及 3 项定向测试通过。证据见 `/tmp/ww-live-replay-scale-894` 的 `bench/plain.log`、`bench/gzip-final.log`、`bench/gzip-final-long.log`、`desktop/steps.json`、`desktop/external-history.png`、`comparison.log`、`final-focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 895

- [x] **跨进程从中间检查点回放。** 档案包含当前保留的最多八个中间检查点。回放前验证所选检查点的清单摘要、仿真 tick 和状态摘要。VNC 使用标准 `launch.json` 从 19 ns 档案重启后回退到 9 ns，适配器报告从 8 ns 开始重放。继续到 19 ns 复用已有服务响应，到 21 ns 才追加请求。
- [x] **分支和档案校验。** 定向测试篡改 8 ns 清单，验证回放失败后保留当前 19 ns 会话。恢复原清单后反向并另存，新档案保留当前分支的 4、8 ns 检查点，原档案仍可读取 12、16 ns 检查点。原版 VCS UCLI 与 Verdi 重新载入会话档案，验证其中的 3、1 ns 检查点仍可直接定位。
- [x] **长档案实测。** 同一 OpenTitan 仲裁器 250,001 个样本档案，反向到 246,000 ns 时，原来从 0 ns 重放耗时约 12.98 秒。新档案从 245,760 ns 开始，重放 240 槽，本机单次测量约 0.12 秒。归档按现有检查点间隔和保留数量工作，更早的目标仍可从档案起点回放。

类型检查、构建及三项定向测试通过。集中 Node 回归 320 项通过、545 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-replay-checkpoints-895` 的 `bench/before.log`、`bench/after.log`、`desktop/steps.json`、`desktop/archived-intermediate.png`、`comparison.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 896

- [x] **保留超出运行缓冲的语句。** Verilator 夹具在 1,100 ns 产生 2,750 条执行记录。压缩档案保留 2,048 条近期事件和 702 条早期磁盘记录。定向测试先从 1,000 ns 检查点反向单步到 1,099 ns，再反向继续回到已移出缓冲的 1 ns 源码断点，核对语句序号并恢复局部变量 Deposit。注入早期采样差异时拒绝回放并保留当前会话。
- [x] **桌面和原版对照。** VNC 用标准 `launch.json` 在一个 VS Code 进程保存，在新的 VS Code 进程完成回放。VCS UCLI 和 Verdi 从 1,100 ns 的原生档案回到 1 ns 语句入口，早期的 `first_q=1`、`second_q=0` 与 Workbench 一致。
- [x] **同窗口连续启动。** 批次 897 修复了实时波形自动更新触发 VS Code 启动前保存的问题。在同一窗口以标准 `launch.json` 恢复 1,100 ns 检查点并完成反向回放。
- [x] **外部服务归档。** 已完成的交换随新检查点保存，见批次 898。旧档案原先缺失的事件继续按原覆盖范围处理。

类型检查、构建通过。集中 Node 回归 321 项通过、545 项按夹具配置跳过。Chromium 43 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-execution-history-896` 的 `desktop/steps.json`、`desktop/early-statement.png`、`comparison.log`、`long.log`、`node.log`、`playwright.log` 和 `soc.log`。

### 长期对齐批次 897

- [x] **同窗口恢复。** VNC 复现首次会话正常断开，第二次启动在收到 DAP 消息前超时。仅在测试工作区关闭启动前保存时，原版可完成恢复。修复后恢复默认设置，实时波形页签保持干净，第二次启动通过标准 `launch.json` 恢复到 1,100 ns，从 1,000 ns 中间检查点反向单步到 1,099 ns，再回到 1 ns 源码断点。现场读值 `TOP.first_q=1`、`TOP.second_q=0` 与批次 896 的 Verdi 和 VCS UCLI 对照一致。
- [x] **实时视图与工程保存。** 自动更新信号、分组、展开位和跟随游标时，工作区继续收到当前视图。VNC 验证手动修改进制会标记工程待保存。Chromium 定向测试覆盖实时样本到达前尚在等待发送的布局编辑，以及保存期间只有实时采样继续推进的情况。

类型检查和构建通过。集中 Node 回归 321 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过，最后的跟随状态修正在更新后的构建上通过 Chromium 定向测试和 VNC 复测。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-same-window-restart-897` 的 `desktop/before-dap-events.log`、`control/progress.log`、`verified/dap-events.log`、`verified/steps.json`、`verified/manual-edit.png`、`node.log`、`playwright.log`、`final-playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 898

- [x] **外部服务归档与离线恢复。** 保存 Verilator 检查点时，将已完成的同步交换和推送批次写入 `external-exchanges.jsonl.gz`。恢复核对记录顺序、完整归档摘要和检查点游标对应的前缀摘要。反向后另存分支可继续回放保存时已知的后续交换。定向测试覆盖内容篡改、压缩流截断、分支另存、带序号推送及在线继续。
- [x] **VNC 和原版对照。** 用标准 `launch.json` 将 19 ns 检查点移到另一个 VS Code 工作区后关闭服务、移走原日志并离线恢复。回到 9 ns，再正向运行至 19 ns，外部服务记录维持 11 笔。Workbench 的 `TOP.result` 在 9 ns 为 `3d04c205`，19 ns 为 `0000f30a`，与 VCS T-2022.06-SP2 的仿真及同版 Verdi nWave 读值一致。
- [ ] **能力边界。** 归档之外的新请求需要原服务和可写日志。旧档案需要配置原交换日志。迁移仿真工作目录见批次 899。

类型检查和构建通过。集中 Node 回归 321 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。最终构建通过 4 项外部服务定向测试。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-exchange-archive-898` 的 `desktop/steps.json`、`desktop/external-history.png`、`comparison.log`、`vcs/run.log`、`verdi/read.log`、`focused-final.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 899

- [x] **迁移仿真工作目录。** 标准 `launch.json` 的 `relocateCheckpoint` 允许 Verilator 检查点使用新 `cwd` 和相同内容的可执行文件。归档内的中间检查点和原始断点计数据此重新绑定。声明的相对输入路径、内容摘要和参数均经校验。定向用例覆盖缺少迁移选项、DPI 输入或参数变化、RTL 摘要不匹配、迁移后另存重开和外部服务离线归档。
- [x] **VNC 和原版对照。** 从原工作区保存 1,100 ns 检查点，移走旧目录后在新工作区恢复，使用 1,000 ns 中间检查点反向单步到 1,099 ns，再退至 1 ns。调用栈打开新目录的 RTL 文件。VCS UCLI 和 Verdi T-2022.06-SP2 用原生检查点核对 1 ns 读值 `first_q=1`、`second_q=0`。
- [ ] **能力边界。** 此迁移选项适用于按相对路径重新打开依赖的 Verilator 驱动。原目录外的输入仍按原绝对路径校验。驱动自行保存的绝对路径由驱动处理。VCS 检查点迁移见批次 900。

类型检查和构建通过。集中 Node 回归 322 项通过、544 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照和三项优先缺陷回归通过。证据见 `/tmp/ww-live-checkpoint-relocation-899` 的 `desktop/steps.json`、`desktop/relocated-source.png`、`native-vcs/restore.log`、`native-verdi/verdiLog/sim.log`、`focused-final.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 900

- [x] **VCS 工程迁移。** `vcs-ucli` 支持用 `relocateCheckpoint` 恢复新位置的 Workbench 归档。恢复校验 `simv`、`.daidir` 共享库、plusargs 及 `stimulusFiles`。归档记录原 `cwd` 和构建库目录，以校验迁移后的相对位置。修改声明输入会在启动前被拒绝。
- [x] **VNC 和原版对照。** 用标准 `launch.json` 在 4 ns 保存后关闭会话，移动整个工程目录，在新 VS Code 工作区恢复并继续到 8 ns。两个信号在恢复时为 3、106，继续后为 7、114。Verdi nWave 读取迁移后两份 FSDB，按 0–7 ns 的变化核对了两条完整序列。原版 UCLI 也从已迁移的 `simv` 和原生会话恢复 1,100 ns 存档，并回到 1 ns 检查点。
- [ ] **能力边界。** 位于 `.daidir` 外的已映射共享库和位于 `cwd` 外的声明输入继续按原绝对路径校验。迁移验收使用同一个 VCS T-2022.06-SP2 版本。源码路径对应见批次 901。

类型检查和构建通过。集中 Node 回归 329 项通过、537 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。VCS 的辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序完成了原版和插件测试。证据见 `/tmp/ww-vcs-checkpoint-relocation-900` 的 `desktop/steps.json`、`desktop/relocated-vcs.png`、`native/run/fresh-restore.log`、`verdi/read.log`、`comparison.log`、`focused-final.log`、`node-verified.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 901

- [x] **VCS 源码路径与断点计数。** Workbench 归档记录编译和编辑器使用的源码目录。设定 `relocateCheckpoint` 后，调用栈显示迁移后的源码，断点和反向定位仍使用原编译位置。着陆处的断点计数及同 tick 命中顺序继续使用归档记录。
- [x] **VNC、UCLI 和 Verdi 对照。** 用标准 `launch.json` 打开含两个同刻停点的 VCS 设计。保存并移走原目录后，在新工作区绑定第 7 行。5 ns 的 `marker` 由保存位置的 2 反向回到 1，再正向回到 2，`observed` 为 42。两处调用栈显示新源码路径。原版 UCLI 和 Verdi 在原路径已经移走的情况下按编译记录绑定同一行，读值一致。Verdi 在默认配置下报告找不到原源码路径。
- [ ] **能力边界。** 多个源码根的路径对应见批次 902。目录外的编译路径仍交给 VCS。源码内容校验使用声明的 `stimulusFiles`。VCS 编辑器 DAP 断点使用行号。

类型检查和构建通过。集中 Node 回归 329 项通过、537 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 在编译时崩溃，生成的仿真程序完成了验收。证据见 `/tmp/ww-vcs-relocated-source-901` 的 `desktop/steps.json`、`desktop/relocated-source.png`、`native/run/final-source.log`、`verdi-kdb/verdiLog/novas_sim.log`、`comparison.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 902

- [x] **多个源码目录。** VCS UCLI 启动配置的 `sourcePathMappings` 支持不同源码根独立迁移。正向定位和反向断点绑定使用最具体的目录。已声明输入用映射后的路径及原内容摘要校验，归档继续保存编译身份及断点计数。定向测试覆盖嵌套前缀及重复目标拒绝。
- [x] **VNC、VCS UCLI 和 Verdi 对照。** RTL 和 TB 从原树分别迁移到 `hdl` 和 `bench`。用标准 `launch.json` 恢复后，在 5 ns 反向回到 `marker=1`，继续到 RTL 及 TB 的 `marker=2` 停点。两处停点分别打开新目录中的文件。两个原版工具在对应停点报告相同的 `marker`，`observed` 均为 42。
- [ ] **能力边界。** 本夹具在 RTL 停点的可见栈为活动帧，TB 路径通过单独的 TB 断点验收。编译目录没有匹配映射时，沿用 VCS 的源码报告。

类型检查和构建通过。集中 Node 回归 329 项通过、537 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-source-mappings-902` 的 `desktop/steps.json`、`desktop/relocated-source.png`、`desktop/relocated-bench.png`、`native/run.log`、`verdi/verdiLog/novas_sim.log`、`comparison.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 903

- [x] **事务关系索引和大结果导航。** 每批 FSDB 读取构建一次双向关系索引，关系面板和时间轨道复用。搜索可取消，已确认缺失的端点会显示覆盖提示。结果每页呈现 100 条，点击结果可展开对应父链并同步选中。
- [x] **真实 VCS 录制和 VNC 验收。** 录制含 1 个根、30 个分支及 1,800 个叶事务。取消一次搜索后重新查询，共找到 1,800 个匹配。本机最终单次重试从点击到显示结果耗时 984 ms，含读取和桌面渲染。第二页首条为 `leaf-0100`，选择后打开对应分支。
- [x] **本机 Verdi 对照。** Verdi T-2022.06-SP2 打开同一录制后显示 1,831 笔事务。以同一根生成关系导航器时，原版显示 `Hierarchy depth exceeds limit(50)`。该提示只记录为本机该样本的行为。

类型检查、构建和空白检查通过。集中 Node 回归 322 项通过、544 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-transaction-relation-scale-903` 的 `desktop/results.json`、`desktop/selected-branch.png`、`verdi-checked/relation.png`、`tree/run.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 904

- [x] **单侧声明的有序零宽条件采样。** 共享条件同时约束零周期侧和有周期侧时，独立比较器支持单侧声明的零宽采样并按槽内最终值比较。对照 Verdi T-2022.06-SP2 nCompare 的 102 条零宽规则，69 条完整匹配。FSDB 独立读取和 SDK 读取的规范化结果一致。54 条原始规则另用 Verilator VCD 回放，45 条匹配，9 条标为不完整。
- [x] **VNC 验收。** 在 VS Code 中打开同一比较工程并使用 FSDB 独立读取，`tb.data` 显示 8 ns 处的差异和终点为 6 ns 的负宽度区间。同一时刻的 `tb.pulse` 槽内毛刺按零宽采样规则过滤。
- [ ] **能力边界。** 条件晚于第一笔周期采样开启、且在第二笔或更晚的周期采样处再次开启时，Verdi 的区间和耗尽记录仍待对齐，17 条规则标为不完整。双侧声明的同类共享混合周期条件共有 16 条规则，仍需要原版 nCompare。

类型检查、构建和空白检查通过。集中 Node 回归 322 项通过、544 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-904` 的 `unconditional/`、`verified-647-new-independent.json`、`verified-647-sdk.json`、`desktop/verified.json`、`desktop/comparison.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 905

- [x] **本侧条件晚开启和游标耗尽。** 首个信号对已推进条件游标时，后续信号继续配对周期采样点。只有一次开启且恰好落在第二个周期采样点时，首对值相等后，后续产生差异的信号仍可报告该开启处的 `533`。待测录制提前结束、且基准侧下一周期点落在显式选择区间内时，未消解的末次差异保留到选择终点。上一批 102 条零宽规则中，完整匹配从 69 条增至 80 条。两种 FSDB 后端的规范化结果一致，54 条 Verilator VCD 回放全部匹配。
- [x] **VNC 与 Verdi nCompare 对照。** 以 VCS FSDB 录制验证两条规则。基准侧晚开启例中，`tb.data` 和 `tb.clk` 都报告 8–9 ns 的 `533`。待测录制于 10 ns 结束的例中，`tb.data` 报告 8–13 ns 的 `533`，在末次配对已相等的 `tb.clk` 无耗尽记录。桌面显示与本机 Verdi T-2022.06-SP2 的原生报告一致。
- [ ] **剩余差距。** 上一批矩阵中仍有 6 条晚开启规则标为不完整，16 条双侧声明规则需要原版 nCompare。使用起止时间、偏移和信号对顺序扩展的 256 条规则全部取得原版报告，其中 111 条完整匹配，57 条标为不完整，64 条需要原版比较，24 条独立结果与原版有差异。后 24 条在批次 904 的实现中也能复现，涉及零周期侧读共享条件、首信号保留游标及条件窗口末尾的区间和耗尽记录。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-905` 的 `probe/`、`matrix-independent.json`、`matrix-sdk.json`、`vcd-new-independent.json`、`expanded-new-independent.json`、`desktop/verified.json`、`desktop/candidate-tail.png`、`desktop/retained-opening.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 906

- [x] **基准侧零周期条件的后续配对。** 首对值相等后，后续信号保留原显示边界，并继续处理已经配对的重新开启和移位后的关闭边沿。在无偏移的显式比较区间内，基准条件可继续推进到待测录制末尾之后，周期侧沿用末值。基准侧条件的耗尽记录取决于末次有效配对是否仍有差异。
- [x] **Verdi、VNC 和 Verilator 对照。** 扩展矩阵原有 24 条错误结果已全部修复，完整匹配由 111 条增至 136 条。独立和 SDK 两种 FSDB 后端的规范化报告一致。扩展矩阵里单侧声明的 192 条规则使用 Verilator VCD 重放，136 条完整匹配，56 条标为不完整。原有 54 条 VCD 规则全部匹配。本机重新生成三条代表规则的原版报告，VNC 核对了 12 ns 基准配对、8–10 ns 的 `533` 和移位后 9 ns 的负宽度差异。
- [ ] **剩余差距。** 256 条扩展规则中仍有 56 条标为不完整，64 条双侧声明规则需要原版比较。原有 102 条零宽矩阵有 80 条完整匹配、6 条标为不完整、16 条需要原版比较。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-906` 的 `matrix-independent.json`、`matrix-sdk.json`、`vcd-new-independent.json`、`fresh/`、`desktop/verified.json`、`desktop/extended.png`、`desktop/exhausted.png`、`desktop/shifted.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 907

- [x] **双侧声明的共享零宽条件。** NCR 导入与项目保存保留双侧声明。比较器按共享条件选取周期采样点，包含关闭边沿。按信号对顺序保留开启区间、同 tick 中间值及 `533` 耗尽位置。原有 102 条零宽规则中完整匹配由 80 条增至 96 条，扩展矩阵由 136 条增至 200 条。两个矩阵的双侧声明规则分别为 16/16 和 64/64，与 Verdi T-2022.06-SP2 nCompare 一致。FSDB 独立和 SDK 后端报告一致。
- [x] **桌面和转储对照。** VNC 核对了 `tb.pulse` 在 8 ns 的槽内中间值、终点为 6 ns 的负宽度差异，以及移位规则下四条 8 ns 零宽 `533`。三条代表规则重新运行了原版 nCompare。用 Verilator VCD 重放两组共 80 条双侧声明规则，38 条完整匹配，42 条差异均限于 `tb.pulse`。该 Verilator VCD 只记录了 `tb.pulse` 的初始化值，VCS FSDB 另记录了同 tick 变化。定向 VCD 测试保留两笔变化并验证了毛刺结果。
- [ ] **剩余差距。** 两组矩阵分别还有 6 条和 56 条单侧声明规则标为不完整。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-907` 的 `matrix-independent.json`、`matrix-sdk.json`、`vcd-new-independent.json`、`fresh/`、`desktop/verified.json`、`desktop/pulse.png`、`desktop/exhausted.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 908

- [x] **单侧声明的晚开启配对。** 首对值相等时，后续信号可继续处理多个周期采样点，同时保留选择起点作为显示边界。基准侧引用待测条件且存在时间偏移时，已配对的晚开启可在后续周期无可用开启时产生 `533`。原有 102 条有序零宽规则的完整匹配由 96 条增至 101 条，扩展矩阵由 200 条增至 244 条。FSDB 独立和 SDK 后端报告一致。
- [x] **VNC、Verdi 和 Verilator 对照。** 重新运行三条代表规则的原版 nCompare。VNC 核对 `tb.data` 在 5 ns 和 8 ns 的差异均保留 4 ns 的显示终点，以及移位后 6–8 ns 的 `533`。扩展矩阵中的 192 条单侧声明规则经 Verilator VCD 重放后，180 条完整匹配，12 条标为不完整。另有 54 条原始 VCD 规则全部匹配。
- [ ] **剩余差距。** 原矩阵保留一条引用基准条件的待测侧移位规则，原版对首信号同时记录周期不稳定与耗尽。扩展矩阵保留 12 条基准侧引用待测条件的规则，涉及未配对周期附近的条件信号值和录制末尾边界。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-908` 的 `matrix-independent.json`、`matrix-sdk.json`、`vcd-new-independent.json`、`fresh/`、`desktop/verified.json`、`desktop/inherited.png`、`desktop/shifted.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 909

- [x] **单侧声明条件的剩余矩阵。** 第二个周期点也早于首次条件开启时，首个配对值相等的信号在该处结束比较，持续不等的信号继续配对。待测侧零周期晚开启与移位条件下，首个信号可同时报告周期不稳定和 `533` 耗尽。原有 102 条零宽规则及扩展的 256 条零宽规则均与 Verdi T-2022.06-SP2 nCompare 完整匹配。独立和 SDK 两种 FSDB 后端的规范化报告一致。
- [x] **VNC 独立比较和 Verilator 对照。** 为 VNC 使用直接保存触发配置的 `.waveproj`，核实结果页由独立比较器生成。`tb.q` 在 7.2 ns 变化，报告 3–8 ns 的周期不稳定及 7–8 ns 的 `533`。另一条规则只对 `tb.data` 报告两处差异。重新生成三条原版报告并全部对上。Verilator VCD 重放的 192 条单侧扩展规则和 54 条原始规则全部匹配。
- [ ] **验证边界。** 已验收两组零宽矩阵。其他移位与待测侧晚开启组合仍可能要求原版 nCompare，双侧声明的槽内毛刺覆盖仍取决于转储是否保留变化序列。其余 nCompare 和手册工作流继续按清单跟踪。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-zero-ordered-shared-909` 的 `trial.json`、`matrix-sdk.json`、`vcd-new-independent.json`、`fresh/`、`desktop/portable-verified.log`、`desktop/verified.json`、`desktop/unstable.png`、`desktop/retained.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 910

- [x] **VCS Watch 的 Set Value。** `vcs-ucli` 启动后向 VS Code 公布 DAP 写入能力。Watch 展开后的可编辑叶节点经 `setVariable` 写入，已求值的整数 Watch 表达式经 `setExpression` 写入。两条路径复用 VCS Deposit 的定位、校验和回读，拒绝过期数组引用、越界下标、数组中间节点和无法确认绑定的相对路径。Watch 右键的旧自定义 Deposit 项交由 VS Code 的 Set Value 接替。
- [x] **标准 `launch.json` 的桌面验收。** 在 VNC 用实际鼠标点击 Watch 的 Set Value。展开二维数组后把 `words[-1][3]` 从 `00010010` 写成 `00010111`，与保存的 Verdi/VCS T-2022.06-SP2 对照一致。邻元素保持 `01000111`。在顶层 Watch 表达式再次写入 `00011001`，推进 1 ps 后下游输出回读同值。桌面 DAP 记录分别确认 `setVariable` 和 `setExpression`。
- [ ] **验收范围。** 本批 VNC 覆盖 VCS 定长数组的整型叶节点。相对路径写入需要活动帧，明确的静态路径可从有效的栈帧写入。Verilator 的 Watch 编辑沿其已有入口处理。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过，最终帧校验修改后定向 VCS 与 VNC 复验通过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-watch-deposit-910` 的 `desktop.json`、`deposited.png`、`verified-static-vnc.log`、`focused-final.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 911

- [x] **Verilator 接入标准 DAP 写入。** Watch 的 Set Value 和 Variables 的行内编辑复用现有的 Verilator Deposit 请求及反向回放记录。写入使用当前停点的作用域引用，Watch 写入要求当前停点已对目标求值。定向用例覆盖同 tick 切换语句后的旧引用、无效帧和位宽校验。
- [x] **VNC 标准启动与反向复验。** 在 1 ns 语句入口，从 Watch 将 `local_value` 由 `0000` 改为 `0101`，再从 Variables 将 `TOP.second_q` 由 `0` 改为 `1`。DAP 分别记录 `setExpression` 和 `setVariable`。单步后两个输出为 `11`。反向回到该语句时局部值仍为 `0101`，下一次任务调用初始化为 `0000`。
- [ ] **仿真器边界。** 本次写入使用 Verilator 驱动开放的二态信号和活动帧局部变量。相同局部变量的原版 Verdi/VCS T-2022.06-SP2 可读，原生 Deposit 返回 `UCLI-FORCE-ERR-CAP`，见批次 864。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-verilator-watch-deposit-911` 的 `steps.json`、`local-deposit.png`、`signal-deposit.png`、`desktop-final.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 912

- [x] **Verilator Watch 写入绑定到当前停点。** 回放到同一 tick、同一语句并刷新 Watch 后，原实现还会接受旧活动帧的 `setExpression`。修复后每次暂停分配新帧编号，旧帧查询和写入在进入驱动前被拒绝。局部变量写入要求当前活动帧，旧读取客户端仍可用帧编号 1 读取当前局部值。
- [x] **标准 `launch.json` 和 VNC 验收。** 在帧 4 用 Watch 将 `local_value` 改为 `0101`，步进后反向回到原语句得到帧 6。刷新 Watch 后，用帧 4 发送 `0111` 的编辑被拒绝，帧 6 回读仍为 `0101`。定向回归覆盖旧作用域、无帧局部写入和当前帧正常写入。
- [ ] **验证边界。** 本批覆盖 Verilator 活动调用帧与可编辑信号。探针及原版同类自动任务的写入能力见批次 864、911。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-verilator-watch-frame-912` 的 `before.log`、`focused.log`、`steps.json`、`desktop.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 913

- [x] **VCS 帧与局部作用域引用的生命周期。** 前进到下一次暂停并刷新 Watch 后，旧帧编号原先可能重新指向当前栈帧。VCS 适配器现在跨暂停递增分配帧编号，旧帧的 Watch 写入、求值和作用域查询会被拒绝。局部作用域引用随帧编号更新。
- [x] **真实 VCS 与 VNC 验收。** 定向测试先复现旧帧写入被接受，再验证修复后同一写入被拒绝。VNC 用标准 `launch.json` 在 2 ns 从 Watch 将 `words[-1][3]` 写为 `00011001`。推进 1 ps 并刷新 Watch 后，帧编号从 2 变为 6，帧 2 的延迟写入被拒绝。数组元素及下游输出均读回 `00011001`。原版 Verdi/VCS 的同夹具 Deposit 对照见批次 910。
- [ ] **验收范围。** 本批 VNC 使用两个正向停点。真实反向会话中的旧帧交互尚待单独复验。

类型检查、构建和空白检查通过。集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-watch-frame-913` 的 `before.log`、`focused.log`、`desktop.json`、`desktop.log`、`deposited.png`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 914

- [x] **VCS 反向会话的旧帧验证。** 使用 `-debug_access+all+reverse` 构建的二维数组夹具，从 5 ns 反向回到 2 ns。标准 `launch.json` 的 VNC 会话由帧 2、6 返回新帧 9。刷新 Watch 后旧帧的写入和作用域查询被拒绝，恢复值仍为 `00010010`。在新帧使用 Set Value 写入 `01001001`，推进 1 ps 后下游输出相同。定向回归加入真实反向用例。
- [x] **原版 Verdi 和 VCS UCLI 对照。** 两个原版工具在同一夹具核对数组元素和输出。初始值、5 ns 写入后的值、恢复值和分支写入后的值依次为 `00010010`、`00011001`、`00010010`、`00010111`，与 Workbench 的定向对照脚本一致。
- [x] **保留后续执行的能力边界。** `vcsKeepFuture` 开启时仍拒绝旧帧写入。当前帧写入由原生 VCS 返回 `UCLI-REV-RO`，回到 5.001 ns 时保留原来的 `00011001`。关闭该选项可在恢复位置写入并继续新的分支。

集中 Node 回归 320 项通过、546 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照、三项优先缺陷回归及空白检查通过。VCS 编译的 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-watch-reverse-914` 的 `desktop/desktop.json`、`desktop/branched.png`、`branch.log`、`keep-future.log`、`oracle/results.txt`、`verdi-full/results.txt`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 915

- [x] **VCS 同一停点的 Watch 帧绑定。** 两个 SVTB 线程各有一个 `obj.data`，交错求值曾使后一次读取覆盖前一次绑定。标准 DAP `setExpression` 现在使用本次暂停中对应帧的求值绑定。真实 VCS 定向测试覆盖活动帧写入、非活动帧相对路径写入被拒绝，以及两帧分别回读。
- [x] **原版工具和 VNC 对照。** 原版 Verdi T-2022.06-SP2 和 VCS UCLI 均在 1 ns 读到活动线程为 19、另一线程为 9。活动帧 Deposit 后分别读到 21 和 9。Workbench 使用标准 `launch.json`，交错读取两帧后通过 VS Code Watch 的 Set Value 得到相同结果。
- [ ] **验收范围。** 本批覆盖标准 DAP 已求值的整数对象成员。VCS 相对路径写入沿用活动帧限制。

类型检查、构建及空白检查通过。集中 Node 回归 321 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。VCS 编译的 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-watch-frame-binding-915` 的 `before.log`、`focused.log`、`desktop/desktop.json`、`desktop/edited.png`、`oracle/results.txt`、`verdi/results.txt`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 916

- [x] **VCS Watch 的实数、字符串和枚举编辑。** 对照《Verdi SVTB Interactive Simulation Debug User Guide》第 36 页的 Change Value。Workbench 使用 VCS 原生类型读取和显示 Watch 标量，以实数精度显示 `real`，为字符串保留引号，并允许用声明的枚举名写入。Watch 的 Set Value 和 Variables 中可编辑的成员复用已有 Deposit 与回读逻辑。定向测试覆盖模块变量和类成员、非法值及下游取样。
- [x] **非活动帧中的静态路径。** Watch 已在该帧求值且路径经 VCS 确认为完整静态引用时，可直接写入。SVTB 并发定向测试从非活动帧将模块变量写为 42，活动帧读回 42。线程局部相对路径写入仍要求活动帧。
- [x] **VNC 与原版对照。** 标准 `launch.json` 在 VS Code 桌面启动 VCS，通过 Watch 的 Set Value 将 `0.125` 改为 `0.375`、`"initial"` 改为 `"phase B"`、`IDLE` 改为 `BUSY`。继续执行后下游取样为 50。原版 Verdi T-2022.06-SP2 交互会话和 VCS UCLI 的六个标量与下游读值逐项一致。
- [ ] **验收范围。** 本轮使用 Deposit。冻结和释放沿用 HDL Force 的现有工作流，更多自动任务局部类型及其原生写入能力继续核对。

类型检查、构建及空白检查通过。集中 Node 回归 322 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。VCS 编译的 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-watch-typed-916` 的 `desktop/desktop.json`、`desktop/edited.png`、`native-final/results.txt`、`verdi-final/results.txt`、`focused-final.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 917

- [x] **从 Watch 和 Variables 冻结及释放 HDL 目标。** 新的 **Force or Release HDL Value** 右键入口复用现有 HDL Force 表单、定时参数及重启重放记录。所选信号必须解析到静态设计作用域内的标量，提交操作时复核暂停编号。VCS 定向测试覆盖模块 `real`、枚举名、二维 unpacked 数组叶元素和过期引用。
- [x] **VNC、原版 Verdi、VCS UCLI 与 Verilator 对照。** 标准 `launch.json` 在 2 ns 从 Watch 将 `words[-1][3]` 冻结为 `8'ha5`，在 5 ns 从 Variables 释放同一元素。释放后立即回读仍为 `8'ha5`，下一次 RTL 写入后为 `8'h56`。三个下游输出的四组样本与原版 Verdi、VCS UCLI 和 Verilator 5.054 一致。
- [ ] **能力边界。** 本机 VCS T-2022.06-SP2 对所测类成员的 Freeze 返回 `UCLI-FORCE-ERR-CAP`，模块级 `string` 返回 `VPI-FNSOS`。这些目标仍可走标准 Set Value 的 Deposit 路径。展开 Watch 数组节点后的右键、局部相对 Watch 路径以及更多静态聚合成员继续跟踪。

真实 VCS 定向测试 2 项通过。集中 Node 回归 322 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照、三项优先缺陷回归、类型检查、构建和空白检查通过。证据见 `/tmp/ww-vcs-selected-force-917` 的 `desktop/desktop.json`、`desktop/held.png`、`native/results.txt`、`verdi/results.txt`、`verilator.log`、`probe/probe.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 918

- [x] **展开数组后的 Watch 右键。** 二维数组展开到标量后，可从叶元素执行 Force 或 Release。适配器核对暂停、父数组和下标，拒绝跨行选择及过期引用。
- [x] **模块帧内的相对 Watch 路径。** 在模块语句断点输入 `words[-1][3]` 时，Watch 可按该帧的静态作用域查值及定位。打开 Force 表单时绑定完整路径。定向测试覆盖停点切换后拒绝旧选择。
- [x] **VNC 和原版对照。** 标准 `launch.json` 从展开的 Watch 叶元素冻结 `8'ha5`，释放及后续 RTL 覆盖的四组读值与 Verdi、VCS UCLI 和 Verilator 5.054 的周期对照一致。实际模块语句断点以相对 Watch 路径将 `8'h12` 冻结为 `8'h33`，原版 Verdi 和 VCS UCLI 同一语句断点回读一致。
- [ ] **验收范围。** 相对路径本批覆盖可静态解析的模块帧。SVTB 自动对象的持续强制及更多静态聚合成员继续跟踪。

类型检查、构建和空白检查通过。集中 Node 回归 322 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-watch-force-918` 的 `desktop/desktop.json`、`desktop/relative.png`、`desktop/held.png`、`native/results.txt`、`verdi/results.txt`、`verilator.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 919

- [x] **VCS Watch 的静态聚合成员 Force 和 Release。** 通过 VCS 的完整路径及类型查询确认存储位置。VNC 使用标准 `launch.json`，从 Watch 对 packed union 内的标量、unpacked struct 内的嵌套标量及固定数组中的 struct 标量执行冻结和释放。初值为 `18/19/20`，冻结和刚释放时为 `97/98/99`，下一次 HDL 更新后回到 `18/19/20`。原版 Verdi 和 VCS UCLI 逐项一致。
- [x] **区分动态集合。** 在本机 VCS T-2022.06-SP2，动态数组、队列和关联数组的所测元素成员均可读，Freeze 均返回 `VPI-FNSOW`。Watch 现在在解析目标时报告这项限制。类成员沿用原生能力限制。
- [ ] **Verilator 对照差异和剩余范围。** 同一份 HDL `force` 和 `release` 夹具在 VCS 得到与交互结果相同的值。Verilator 5.054 在冻结期间的 unpacked struct 嵌套成员读到 `163`，其余两项冻结样本及释放和覆盖后的样本一致。整个 packed 聚合值的编辑及聚合树中直接选择成员继续跟踪。

类型检查、构建和空白检查通过。集中 Node 回归 323 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-aggregate-force-919` 的 `desktop/desktop.json`、`desktop/held.png`、`native/results.txt`、`verdi/results.txt`、`probe/aggregate.log`、`vcs-hdl/run.log`、`verilator/run.log`、`focused.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 920

- [x] **VCS 聚合变量树。** Watch 可按 VCS 报告的成员顺序展开 `struct`、`union` 和含聚合元素的数组。叶成员保留四态值和完整路径，可通过标准 Set Value 执行 Deposit，也可对原生支持的 HDL 成员执行 Force 或 Release。定向测试覆盖同名成员的不同父节点、跨父节点选择和旧暂停引用。
- [x] **VNC 和原版对照。** 标准 `launch.json` 中直接从三棵展开的树冻结和释放成员，三个值依次经过 `18/19/20`、`97/98/99`、`97/98/99`、`18/19/20`。再把 union 的 `fields.data` Deposit 为 21，`raw` 读回 43。原版 Verdi 和 VCS UCLI 的五组样本一致。
- [ ] **剩余范围。** 整个 packed 聚合值的编辑待实现。VNC 会话推进到新停点后需重新展开内层成员。Verilator 5.054 的同夹具嵌套成员冻结差异见批次 919。

类型检查、构建和空白检查通过。集中 Node 回归 323 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-aggregate-watch-920` 的 `desktop/desktop.json`、`desktop/edited.png`、`native/results.txt`、`verdi/results.txt`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 921

- [x] **编辑整个 packed struct 和 union。** Workbench 按 VCS 报告的声明顺序拼接 packed struct 的成员位，并在 union 各视图的位值一致时使用共有位串。可从 Watch 使用标准 Set Value 编辑整值，数组中的 packed struct 可从展开节点编辑。整值保留成员树，并可通过原生 HDL Force 和 Release 操作。
- [x] **VNC、Verdi 与 VCS UCLI。** 标准 `launch.json` 中把九位 union 写成 `10xz10111`，两个别名回读一致。把固定数组中的 packed struct 写成十进制 21，读回 `000010101`。冻结完整嵌套 struct 后读到 `110001010`，释放且发生下一次 RTL 更新后读到 `000100111`。原版 Verdi 与 VCS UCLI 的四组读值一致。
- [ ] **能力边界。** 读回整值要求当前 VCS 类型报告和各层成员的位串足以确认布局。当前查询最多递归八层，每层最多 512 个字段。整块 unpacked struct 在实测原生 Deposit 时返回 `UCLI-FORCE-ERR-CAP`。Verilator 5.054 的二态 HDL 对照确认 union 和数组项的位序，嵌套 struct 的冻结采样仍出现仿真器差异，VCS 读到 `110001010`，Verilator 读到 `101000111`，释放后读值一致。

类型检查、构建和空白检查通过。集中 Node 回归 323 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 定向对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-packed-watch-921` 的 `desktop/desktop.json`、`desktop/held.png`、`native/results.txt`、`verdi/results.txt`、`probe.log`、`verilator/run.log`、`node.log`、`playwright.log`、`soc.log` 和 `priority-regressions.log`。

### 长期对齐批次 922

- [x] **packed 聚合数组的声明顺序。** VCS 在此用例的整数组摘要中倒序列出成员。Workbench 读取原生类型的各维边界，按 HDL 声明顺序查询完整坐标并拼接位值。Watch 可展开 `[-1:0][1:0]`，同时对整组执行 Set Value。包含该数组的 struct 和 union 可读回并修改整值。
- [x] **VNC 和仿真器对照。** VNC 的标准 `launch.json` 会话中，四个元素按 `011`、`101`、`100`、`010` 排列，在展开的数组行写入含 X/Z 的 12 位值后，union 原始视图读到 `110x0z110xz001101010`。原版 Verdi 与 VCS UCLI 的逐坐标和原始位串结果一致。Verilator 5.054 的二态 HDL 对照验证相同位序及整包冻结值 `20'h699f1`。
- [ ] **能力边界。** 此路径读取每个 packed 数组至多 512 个完整坐标，并沿用现有聚合递归深度。混合类型 union 的整值仍要求各视图读回一致。

类型检查、构建和空白检查通过。集中 Node 回归 324 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。VCS 辅助索引进程 `cfs_ident_exec` 报告崩溃，生成的仿真程序和 KDB 完成了验收。证据见 `/tmp/ww-vcs-packed-array-watch-922` 的 `desktop/desktop.json`、`desktop/expanded.png`、`native/results.txt`、`verdi/results.txt`、`verilator/run.log`、`probe.log`、`focused-final.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 923

- [x] **混合二态和四态视图的 packed union。** 聚合读值逐位合并声明视图。对 VCS 标为 `bit` 的位和只报告枚举成员的视图，接受读回的零作为另一视图实际报告 X/Z 的二态投影。位宽不一致、已知位冲突或 X/Z 相互冲突时，保留成员树供检查。定向测试覆盖整值 Deposit、Freeze、Release 和成员回读。
- [x] **VNC、原版 Verdi 和 VCS UCLI 对照。** 标准 `launch.json` 在 Watch 显示 `1xz001zx`，通过 Set Value 改写为 `zx100xz1`，`bit` 和枚举视图均读到 `00100001`，混合结构体视图读到 `00100xz1`。同一夹具的原版交互脚本和 UCLI 的初值、写入、跨 HDL 更新冻结及释放结果逐项一致。Verilator 5.054 用相同二态投影核对各字段的位序。
- [ ] **验收范围。** X/Z 取自原生视图实际返回的位。只有二态投影视图可读时，无法从零值区分原始存储中可能丢失的 X/Z。

类型检查、构建和空白检查通过。最终构建集中 Node 回归 325 项通过、545 项按夹具配置跳过。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。证据见 `/tmp/ww-vcs-union-views-923` 的 `desktop/desktop.json`、`desktop/views.png`、`native/results.txt`、`verdi/results.txt`、`verilator/run.log`、`focused-final.log`、`node-final.log`、`playwright-final.log` 和 `soc-priority.log`。

### 长期对齐批次 924

- [x] **结束时间和属性同时比较时的停止边界。** 在 Verdi 停止模式下，低阈值遇到基准侧插入时保留已扫描的失配配对，达到停止边界且后续有待测侧单独记录时保留已经恢复的精确配对。连续扫描到两侧末笔失配时，按原版顺序列出待测侧再列出基准侧。阈值停止位置使用对齐后的物理时刻核对。
- [x] **原版重新导出与集中回放。** Verdi T-2022.06-SP2 对真实 VCS FSDB 重新导出四项边界，逐行与既有原版记录一致。Workbench 在批次 809 的 252 项及批次 801 的 131 项矩阵全部匹配，先前各有两项差异。另复跑批次 800 的 84 项与批次 810 的 144 项，全部匹配。
- [x] **VNC 事务比较。** 阈值为 2 时，桌面显示已比较 5/6 行，并保留一笔未比较的待测记录。另一组在阈值 4 下完成八行扫描，最后显示 60 ns 待测事务，随后显示 59 ns 基准事务。
- [ ] **验收范围。** 本批四处修复针对零结束容差及同时启用属性比较的原版停止行为。仅结束时间的更长连续缺口及尚未覆盖的重复事务组继续按清单核对。

类型检查、构建和空白检查通过。集中 Node 回归 334 项通过、536 项按夹具配置跳过，包含真实 VCS FSDB 和 Verilator 会话回归。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。证据见 `/tmp/ww-transaction-attribute-tail-924` 的 `desktop/verified.json`、`desktop/verified.png`、`native/`、`verified-801.log`、`verified-809.log`、`replay-800.log`、`replay-810.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 925

- [x] **起始连续缺口的结束时间比较。** 两侧各自按结束时间排序、开头连续失配且随后恢复连续配对时，Verdi 停止模式按阈值选择单侧探测、交错扫描或按侧列出整段缺口。桌面在阈值 2 时验证了交错顺序及第一笔恢复配对，结果为已比较 6/8 行。阈值升至 5 后完整扫描，并显示 60 ns 的待测侧单独事务。
- [x] **原版矩阵复验。** 批次 802 的矩阵由 197/214 提升到 210/214。13 个有事务行的差异均对齐，余下四个只含原版表头，本批独立重跑复现了其中两个。批次 806 的 336 项保持逐行一致。VCS 新录八个流，正反比较所得 224 项 Verdi 导出中有 185 项一致。
- [ ] **剩余范围。** 新矩阵的 39 项差异涉及更长的失配窗口以及非零容差下较早恢复配对的情况。原版只导出表头时的停止状态仍待核对。

类型检查、构建和空白检查通过。集中 Node 回归 335 项通过、536 项按夹具配置跳过，包括真实 VCS FSDB 和 Verilator 会话。Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。证据见 `/tmp/ww-transaction-end-gap-925` 的 `desktop/verified.json`、`desktop/verified.png`、`native/`、`reverse/`、`old-controls/`、`trial-802.log`、`trial-new.log`、`replay-806.log`、`focused.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 926

- [x] **扩展仅比较结束时间时的停止扫描。** 覆盖更长的起始连续缺口，以及非零容差下先恢复一笔配对、随后再遇缺口的情形。使用真实 VCS FSDB 与批次 925 的 Verdi 导出逐行比较，匹配由 185/224 提升到 222/224。批次 802 仍为 210/214，批次 806 仍为 336/336。
- [ ] **剩余验收。** 正向比较中，首笔容差配对后遇到两笔待测侧缺口的用例，在阈值 1 和 2 时仍有差异。批次 802 的四项原版表头行为仍待核对。此版本已通过类型检查和构建，集中回归及桌面复验待补。

证据见 `/tmp/ww-transaction-end-gap-926` 的 `trial.log`、`trial-802.log` 和 `trial-806.log`。

### 长期对齐批次 927

- [x] **容差配对后的停止位置。** 基准首笔单独出现、随后容差配对、待测侧紧接两笔单独事务时，阈值 1 和 2 都保留第二次恢复的配对，余下事务按侧列为未比较。阈值 3 完成扫描。真实 VS Code 桌面显示阈值 1 时已比较 5/7 行，升至 3 后显示末尾 61 ns 的待测侧事务。
- [x] **原版与历史矩阵。** Verdi T-2022.06-SP2 分进程重新导出七个代表用例，与既有原版记录逐行一致。批次 925 的 224 项全部对齐，批次 806 的 336 项全部通过。新定向用例同时覆盖正反向长缺口。使用 `vcs_transaction_end_recovery_tb.sv` 生成夹具，分别在 `ref` 和 `cand` 下运行，待测侧加 `+candidate`。将 `WAVE_TEST_VCS_TRANSACTION_END_RECOVERY` 指向共同父目录。
- [x] **差异上限到达时的空比较表。** 在所测连续基准缺口中，阈值足以跨过缺口，但尾部还有超过剩余预算的单独基准事务时，Verdi 显示空表。批次 802 的四项空表在独立进程全部复现，另外 210 项有行输出保持逐行一致。对 2 ns 容差，阈值 1 的首个差异导航返回 0，阈值 2 返回 1。Workbench 的四项比较均显示已比较 0/6 行，同时保留两侧原始记录。VNC 确认阈值升为 2 后两笔差异和导航恢复。移除尾部单独事务后，阈值刚耗尽时两款工具均完成相同扫描。
- [x] **较低阈值的探测顺序。** 阈值不足以跨过连续基准缺口时，保留此前已配对的行，列出恢复位置的待测事务，再分别列明两侧未比较的记录。首组新录波的 24 项对照全部通过，含八项空表。第二组覆盖 2 至 4 笔缺口、起始位置和尾部数量，20 项中 19 项符合原版。
- [ ] **容差内有多个可配事务时的选择。** 第二组余下一项在阈值 4 时完整扫描，原版将结束于 12 ns 的待测事务配给结束于 14 ns 的基准事务，Workbench 选了 10 ns。需对照允许扫描完整缺口时的择优规则。
- [ ] **原生 DUTRCA 验收。** 使用同一 OpenTitan 原生配置重跑，本机 `autorca` 仍在校验配置时无法签出 `VERDI-APEX-RT`。工具退出码为 0，日志报告失败，未生成原生排名。

类型检查、构建和空白检查通过。空表改动的集中 Node 回归 339 项通过、534 项按夹具配置跳过，包括真实 VCS 录波及 Verilator 会话。Chromium 回归 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷回归通过。补齐低阈值的探测顺序后，五项定向测试和三组历史矩阵复跑通过。证据见 `/tmp/ww-transaction-end-gap-927` 的 `matrix-925-latest.log`、`matrix-802-latest.log`、`matrix-802-empty-latest.log`、`matrix-806-latest.log`、`header-probe/canonical-latest.log`、`partial-probe/canonical-latest.log`、`native/`、`desktop/verified.json`、`desktop-empty/verified.json`、`focused-latest.log`、`node-final-all.log`、`playwright-final.log`、`soc-priority-final.log` 和 `dutrca/oracle.log`。

### 长期对齐批次 928

- [x] **有序结束时间的容差内择优。** 在仅比较结束时间的 Verdi 模式下，两侧结束时间各自有序，且全部待测事务都能有序配对时，足以覆盖基准侧额外记录的阈值允许选择更靠后的基准事务。实现从末尾回查，保留所有待测侧配对及其顺序。测试覆盖较晚记录偏差更大、较早记录完全同刻、连续两个待测事务竞争基准记录，以及阈值正好覆盖缺口的无尾部用例。阈值只够跨过基准侧内部缺口时，所测原版和 Workbench 均报告空表，未比较记录仍可取回。
- [x] **原版、历史矩阵与桌面。** 批次 927 的 24 项和 20 项矩阵全部对齐，批次 925 的 224 项、批次 806 的 336 项保持逐行一致。批次 802 的 210 项含行输出及四项空表均通过。真实 VS Code 桌面在阈值 3 显示已比较 0/8 行，升至 4 后列出 9 ns 的基准侧单独事务，对应基准 14 ns 结束的事务被选中配对。
- [ ] **新增原版矩阵的剩余范围。** 本批录制 16 个流，正反向 108 项中有 97 项对齐，包含全部 14 项空表。两侧都有缺口且首对结束时间存在竞争时，六项仍有差异。待测侧有连续缺口或多个可配尾部记录时，五项低阈值结果仍有差异。另独立录制 31 项反向比较，其中 11 项当前一致。该组覆盖 2 至 5 笔可配候选、容差外前缀、候选间隔、较大阈值和交叉缺口。

类型检查、构建及六项定向测试通过。集中 Node 回归通过 340 项，534 项按夹具配置跳过。Chromium 通过 44 项，9 项按夹具配置跳过。OpenTitan/Nova 及三项优先缺陷复验通过。证据见 `/tmp/ww-fsdb-end-competition-928` 的 `setup.py`、`native/`、`reverse/`、`forward-refined.log`、`final-927a.log`、`final-927b.log`、`final-802.log`、`final-802-empty.log`、`final-925.log`、`final-806.log`、`limits/baseline.log`、`desktop/verified.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 929

- [x] **交叉缺口的配对与停止。** 结束时间容差内有竞争且下一组两侧都有缺口时，保留此前的配对，并按原版顺序列出单侧记录。反向扫描到最后一笔恢复配对前，阈值耗尽时保留已扫描前缀和两侧未比较记录。真实 VS Code 桌面在阈值 3 显示已比较 8/10 行、未比较两侧各 1 和 2 笔，升至 4 后完成扫描。
- [x] **较低阈值下的候选事务。** 当有序候选流中出现连续缺口，低阈值下选中的前缀配对可能与完整扫描不同。新录波覆盖二至五笔容差内候选、容差外前缀、同结束时间、流中间的配对子段和尾部竞争。保留已配对行、原版探测过的行和未比较记录。
- [x] **原版矩阵。** 批次 928 的 108 项主矩阵和 31 项定向矩阵全部对齐。新录波的 38 项逐行一致。历史矩阵 925 的 224 项、806 的 336 项、927 的 44 项、802 的 210 项有行输出和四项空表均通过。

类型检查、构建、六项定向测试及空白检查通过。集中回归通过 340 项 Node 和 44 项 Chromium，分别有 534 和 9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷复验通过。证据见 `/tmp/ww-fsdb-end-limited-929` 的 `main.log`、`limits.log`、`probe.log`、`matrix-*.log`、`desktop/verified.json`、`focused.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 930

- [x] **从波形光标检查跨时钟域路径。** VS Code 命令 **Inspect Clock Crossing at Cursor** 以 A 游标检查选中的跨域寄存器对。MCP 的 `wave_clock_domains` 接受 `observation`，指定目标寄存器、录波 tick 和可选的源寄存器。沿目标的时序图回溯数据和控制证据，在第一个上游存储点停止。保留结构路径、录波见证、证据状态和覆盖缺口。
- [x] **VCS、Verilator、原版与桌面对照。** VCS T-2022.06-SP2 FSDB 与 Verilator 5.054 VCD 均在 15 ns 找到左路，在 25 ns 找到右路。5 ns 复位时无跨域数据见证。16 ns 的保持值回溯到 15 ns 的实际变化。原版 nAnalyzer 列出两条结构路径，Temporal Flow 的活动扇入在 5、15、25 ns 分别导出复位、左路、右路。原版给左、右源的标记为 14 ns 和 22 ns，Workbench 的 VCS 见证使用各源录到的最后一次值变化 6 ns 和 2 ns。VNC 实测在 15 ns 显示左路见证并打开目标赋值的源码。
- [ ] **覆盖边界。** 本轮按录波里可见的目标变化定位。未产生目标值变化的每次采样、精确的原生中间时间标记和三态端口路径仍待对照。已有反相时钟定向回归需要带 `delayFreeContinuous` 证据的 VIDE，配置本地 Release 构建后两种 elaboration 后端均通过。

类型检查、构建和空白检查通过。集中 Node 回归 342 项通过、534 项按夹具配置跳过，Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 和三项优先缺陷复验通过。证据见 `/tmp/ww-cdc-observed-930` 的 `vcs/crossings.txt`、`vcs/active/{5,15,25}/signals.rc`、两种仿真器的 `report.jsonl`、`desktop/verified.json`、`focused-vide.log`、`node.log`、`playwright.log` 和 `soc-priority.log`。

### 长期对齐批次 931

- [x] **跨域同值采样。** 目标寄存器保持原值时，光标命中其结构域的有效边沿，且波形能唯一确定非阻塞赋值及与目标一致的右值时，报告该拍的可能输入路径。45 ns 的目标值维持 1，同时数据支路从右切到左。VCS FSDB、Verilator VCD 和 VS Code 桌面均定位到左路。Verdi Temporal Flow 的活动扇入在 35 ns、45 ns 分别列出右路和左路。
- [x] **保留真实同值提交的证据。** VCS 执行探针在 45 ns 记录求值 16 和提交 17。封存日志与波形校验通过后，MCP 在 45 ns 和 46 ns 均显示 45 ns 的同值提交及左路证据。原版录波和插入探针后的录波在目标、左右支路、采样时钟和选择器五路上的事件序列一致。
- [ ] **边界。** 纯波形的同值推断目前覆盖可唯一判断的标量边沿触发写入。在 46 ns 查询纯波形时，Workbench 回溯到 35 ns 的可见变化，原版在精确 46 ns 没有导出活动扇入。原版 45 ns 给左路的标记为 42 ns，Workbench 见证保留左路实际值变化的 6 ns。向量、三态端口及更多竞争写入待验收。

类型检查、构建和空白检查通过。五项跨域定向测试、OpenTitan/Nova 对照及三项优先缺陷复验通过。集中 Node 回归 343 项通过、534 项按夹具配置跳过，Chromium 44 项通过、9 项按夹具配置跳过。证据见 `/tmp/ww-cdc-same-value-931` 的 `vcs/final.jsonl`、`verilator/final.jsonl`、`vcs/active/{35,45,46}/signals.rc`、`probes/recording/report.jsonl`、`waveform-equivalence.log`、`desktop/verified.json`、`focused.log`、`node.log` 和 `playwright.log`。

### 长期对齐批次 932

- [x] **向量和部分写入的跨域同值采样。** MCP 的 `wave_clock_domains` 接受 `observation.bit`。VS Code 在选中向量目标后可输入声明位号。VCS T-2022.06-SP2 FSDB 和 Verilator 5.054 VCD 的 45 ns 查询均将 `capture_q[6:4]` 逐位追到 `left_q[2:0]`，高位 `capture_q[7]` 的实际变化单独追到 `upper_q`。35 ns 的升序源 `right_q[2]` 正确映射到 `capture_q[5]`。整向量赋值的同值采样支持 `full_q[7:4]` 到 `left_q[3:0]` 的见证。
- [x] **保留未写位的历史证据。** 55 ns 的高位写入关闭，两种录波均在当前边沿标记保持，并保留 45 ns 的前次实际变化。VNC 分别确认 45 ns 的位索引输入及同值查看、55 ns 的高位保持。Verdi Temporal Flow 的对应查询列出 45 ns 的左路位和高位来源、35 ns 的升序右路位以及整向量左路。55 ns 的活动扇入未列出数据源。
- [ ] **覆盖边界。** 整向量同值查询要求唯一的候选赋值覆盖整个目标。多个互不重叠的部分写入可逐位查询。三态端口跨域和原版的中间时间标记仍待对照。

类型检查、构建、定向回归和空白检查通过。集中 Node 回归 345 项通过、534 项按夹具配置跳过，Chromium 44 项通过、9 项按夹具配置跳过。OpenTitan/Nova 对照及三项优先缺陷复验通过。证据见 `/tmp/ww-cdc-vector-932` 的 `vcs/final.jsonl`、`verilator/final.jsonl`、`vcs/active/`、`vcs/active-bus/`、`desktop/verified.json`、`held-desktop/verified.json`、`focused.log`、`node.log` 和 `playwright.log`。

### 长期对齐批次 933

- [x] **按目标采样时刻追踪三态跨域路径。** 对录波确认共用网线的双向端口，计算每个无延迟三态赋值的当前驱动值。命令 **Inspect Clock Crossing at Cursor** 和 MCP `wave_clock_domains` 支持标量、整向量和声明位。VCS FSDB 在 15 ns 仅保留右路，25 ns 总线释放时清空两路数据见证，35 ns 两路驱动 0/1 时保留两个可能来源，45 ns 两路同值时列出两路。55 ns 标量保持 1，仅剩左路，向量第 7 位正确对应左侧升序向量的第 0 位，第 6 位为高阻。65 ns 的采样槽内同时切换驱动，保留已有时序图证据和时间标记。
- [x] **核对原版结构与实际录波。** Verdi nAnalyzer T-2022.06-SP2 将标量和向量的四条路径均识别为经过三态缓冲。原版 `fsdbreport` 的 24 项目标值、总线值及驱动输入对照全部一致。Verdi Temporal Flow 的采样寄存器活动扇入导出到 `bridge`，例如 55 ns 的总线标记为 54 ns。VNC 的 VS Code 命令在 25 ns 显示两路均释放，在 55 ns 显示单路同值采样及源码入口。
- [x] **保留仿真器可见性差异。** Verilator 5.054 的这份 VCD 在 25 ns 记录 `0`、35 ns 记录 `1`，对应 VCS 的 `z`、`x`。MCP 和桌面保留录波值并标注其与四态驱动解析的差异。向量数据寄存器里的 `z` 在该 Verilator VCD 同样记录为 `0`。
- [ ] **剩余覆盖。** 当前按稳定采样值估计驱动，支持直接双向网线及启用时驱动寄存器值的无延迟条件赋值。带延迟或强度的驱动、开关网络、同 tick 的求值次序，以及原版中间时间标记的对齐仍需核查。VIDE 测试确认显式延迟、显式强度和 wired-AND 排除在无延迟普通网线的标记之外。

夹具为 `test/fixtures/trace/clock_tristate_observation_tb.sv`。VCS 使用 `-debug_access+all -kdb` 编译并用 `+fsdb+delta` 运行，Verilator 使用 `--timing --trace`，升序向量用 `-Wno-ASCRANGE` 保留原声明。分别将 `WAVE_TEST_VCS_CLOCK_TRISTATE_OBSERVATION` 和 `WAVE_TEST_VERILATOR_CLOCK_TRISTATE_OBSERVATION` 指向包含 `run.waveproj` 的录波目录。证据见 `/tmp/ww-cdc-tristate-933` 的 `vcs2/native/crossings.txt`、`vcs2/native.csv`、`vcs2/active/`、`native-compare.log`、两种仿真器的 `first.jsonl`、`desktop/25.json`、`desktop/55.json` 和 `vide-test-gcc14.log`。

类型检查、构建和空白检查通过。集中回归通过 357 项 Node 和 44 项 Chromium，分别有 524 和 9 项按夹具配置跳过。35 项定向测试通过，覆盖 OpenTitan/Nova 和同 tick 毛刺、同 ID 重试、跨工作树归组三项优先缺陷。日志在同目录的 `node.log`、`playwright.log` 和 `focused.log`。

### 长期对齐批次 934

- [x] **三态跨域的驱动强度。** VIDE 按字面量的逻辑值后缀读取强度对，例如 `(weak1, strong0)` 对应 0 的 strong 和 1 的 weak。对无延迟的普通 `wire` 和 `tri` 网络，Workbench 逐位计算驱动强度，在 **Inspect Clock Crossing at Cursor** 和 MCP 保留驱动值、强度以及被遮蔽的来源。
- [x] **原版和四态录波对照。** VCS T-2022.06-SP2 在 5 ns 的两位均由右侧决定，15 ns 的高位由左侧决定、低位由右侧决定，35 ns 的 `supply1` 遮蔽了左侧的 `x`，45 ns 两侧均释放。对原版 `fsdbreport` 校验了 15 项整向量和逐位结果。Verdi nAnalyzer 确认两条跨域路径均经过三态缓冲。Temporal Flow 在 15 ns 分别导出两位桥接信号，时间标记均为 14 ns。VNC 确认 VS Code 显示两路强度、被遮蔽的左路和右路见证，并跳到接收赋值。
- [x] **Verilator 能力边界。** Verilator 5.054 在 5 ns 和 15 ns 分别记录 `11` 和 `01`，VCS 分别记录 `10` 和 `00`。Workbench 保留 VCD 值和 RTL 按强度推断的结果。35 ns 两种结果均为 `11`，Verilator 工程仍显示两路可能来源。
- [ ] **剩余覆盖。** 带延迟的驱动、带衰减的开关网络、同 tick 求值顺序以及原版中间时间标记仍待对齐。

带延迟驱动的 VCS 预检已复现 `#(2, 3, 4)` 的释放延迟和被滤掉的短脉冲。两侧使能在 15 ns 和 35 ns 均已关闭，桥接网仍分别保持 1 和 0，直到 17 ns 和 37 ns 才释放。Workbench 的基线返回历史路径候选。预检源码、原生录波导出和基线在 `/tmp/ww-cdc-delay-935`。

夹具为 `test/fixtures/trace/clock_strength_observation_tb.sv`。分别将 `WAVE_TEST_VCS_CLOCK_STRENGTH_OBSERVATION` 和 `WAVE_TEST_VERILATOR_CLOCK_STRENGTH_OBSERVATION` 指向包含各自 `run.waveproj` 的目录。证据见 `/tmp/ww-cdc-strength-934` 的 `vcs/native.csv`、`vcs/native/crossings.txt`、`vcs/active-bit/`、`native-compare.log`、两种仿真器的 `final.jsonl`、`desktop/5.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归通过 360 项 Node、44 项 Chromium 和 256 项 VIDE IDE 测试，分别有 523、9 和 6 项跳过。38 项定向测试通过，覆盖既有 Trace X 强度分析、OpenTitan/Nova 和三项优先缺陷。完整日志为 `node.log`、`playwright.log` 和 `vide-ide-suite.log`。

### 长期对齐批次 935

- [x] **带延迟的三态跨域追踪。** VIDE 提供按模块时间精度换算的常量上升、下降和释放延迟。Workbench 用录波重建生效驱动和待生效事件，保留惯性延迟滤掉的短脉冲行为。在 VCS `#(2, 3, 4)` 夹具中，15 ns 左路仍驱动 1 并等待 17 ns 释放，35 ns 右路仍驱动 0 并等待 37 ns 释放，40–41 ns 的短使能脉冲不会影响 45 ns 的采样。VS Code 和 MCP 显示驱动生效时间及待释放事件。
- [x] **真实 VCS、Verdi 和桌面验收。** 原生 `fsdbreport` 的 10 项核对通过，覆盖两种时间精度。模块改用 100 ps 精度后，`1.24ns` 和 `1.27` 按实际量化为 1.2 ns 和 1.3 ns。释放和采样发生在同一 tick 的两项保留原时序图候选。Verdi nAnalyzer 确认两条跨域结构路径，Temporal Flow 在 15 ns、35 ns 的总线标记为 17 ns 和 37 ns。VNC 确认 15 ns 的待释放事件及源码跳转。
- [ ] **仿真器及证据边界。** Verilator 5.054 `--timing` 对此三态 `inout` 报错，并报告忽略第三个释放延迟。当前动态延迟表达式、混合零延迟及同 tick 求值次序仍待对齐。

夹具为 `test/fixtures/trace/clock_delay_observation_tb.sv`，定向测试使用 `WAVE_TEST_VCS_CLOCK_DELAY_OBSERVATION` 指向录波工程。证据见 `/tmp/ww-cdc-delay-935` 的 `native-compare.log`、`vcs2/final.jsonl`、`vcs2/native/`、`vcs2/active/`、`fractional/final.jsonl`、`desktop/15.json` 和 `verilator/lint-delays.log`。

集中回归通过 361 项 Node、44 项 Chromium 和 256 项 VIDE 测试，分别有 523、9 和 6 项跳过。修正分数延迟用例的初始 X 回放后，重新通过类型检查、构建和 39 项定向测试，覆盖跨域追踪、Trace X、OpenTitan/Nova 和三项优先缺陷。日志为 `node.log`、`playwright.log`、`vide-test.log` 和 `focused-final.log`。

### 长期对齐批次 936

- [x] **含零延迟的三态驱动。** 对 VCS `#(0, 0, 3)` 录波，Workbench 保留即时驱动、延迟释放、重叠驱动和对应的源寄存器。33 ns 记录两路冲突，右路在 35 ns 释放，左路继续驱动。
- [x] **同 tick 的采样证据。** 15 ns 采到释放后的 `z`，49 ns 采到即时驱动的 `1`。当采样值只与一种驱动组合相符时，给出该组合和对应时刻。59 ns 的 `1` 同时符合右路为 `z` 和为 `1` 的两种组合，保留两路可能来源。分数延迟录波的 15 ns 和 35 ns 同刻释放也已核对。VNC 确认了 49 ns 的采样推断及 59 ns 的多个候选，并能跳到源文件。
- [x] **原版对照。** 13 个采样点的值与原生 `fsdbreport` 一致。Verdi nAnalyzer 显示两条三态跨域路径。Temporal Flow 在采样时刻 15、33、49 ns 的桥接网时间标记分别为 15、32、46 ns。Workbench 同时保留自己的驱动生效时间。
- [ ] **剩余覆盖。** Verilator 5.054 仍拒绝含延迟的三态 `inout`，并报告忽略第三个释放延迟。整向量在多个位同 tick 变化、多个操作数的求值次序以及动态延迟仍待对照。

夹具为 `test/fixtures/trace/clock_zero_observation_tb.sv`。将 `WAVE_TEST_VCS_CLOCK_ZERO_OBSERVATION` 指向包含 `run.waveproj` 的录波目录。证据见 `/tmp/ww-cdc-zero-936` 的 `native-compare.log`、`vcs3/final.jsonl`、`vcs2/native/crossings.txt`、`vcs2/active/`、`desktop/49.json`、`desktop/59.json` 和 `verilator/lint.log`。

集中回归通过 362 项 Node 和 44 项 Chromium，分别有 523 和 9 项按夹具配置跳过。补充多种驱动状态的显示后，类型检查、构建和 40 项定向复验通过，包含 OpenTitan/Nova、Trace X 和三项优先缺陷。日志为 `node.log`、`playwright.log` 和 `verified-focused.log`。

### 长期对齐批次 937

- [x] **整向量延迟事件。** 延迟连续赋值按完整目标向量调度和取消，逐位查询从同一个事件取值。VCS 在 15 ns 仍采到 `01`，Workbench 显示等待生效的 `10@16 ns`。17 ns 回溯到 13 ns 的源向量 `10`。26 ns 的两位同刻释放由采样到的 `zz` 约束。整向量及逐位合计 12 项与原生录波一致。
- [x] **模拟器规则对照。** VCS T-2022.06-SP2 两组直接赋值探针的 34 次调度均符合按目标向量最低位选择延迟的行为。Workbench 在 FSDB 与 KDB 配对工程使用该回放规则并返回模型来源，其他设计采用 IEEE 向量规则。Verilator 5.054 的普通向量网线对照可运行，例如 `11→10` 在 30 ns 发起、32 ns 生效，VCS 同一探针在 33 ns 生效。Verilator 仍拒绝三态 `inout` 延迟夹具。
- [x] **原版和桌面。** Verdi nAnalyzer 确认经过三态缓冲的结构路径。Temporal Flow 在 15、17、26 ns 查询中分别标记桥接网第 1 位的 16、16、26 ns。VS Code VNC 显示 15 ns 的整向量持有值和 16 ns 待生效值，并能跳转到接收赋值。
- [ ] **剩余覆盖。** 多个操作数在同一 tick 改变时的求值顺序、动态延迟以及多个向量驱动同时竞争的原版验证仍待补。

夹具为 `test/fixtures/trace/clock_vector_delay_tb.sv`，定向测试使用 `WAVE_TEST_VCS_CLOCK_VECTOR_DELAY`。证据位于 `/tmp/ww-cdc-vector-937`，含 `native-compare.log`、`vcs3/final.jsonl`、`vcs3/native/`、`vcs3/active/`、`desktop/15.json`、`verilator/lint.log` 和 `verilator-control/trace.vcd`。

类型检查、构建和空白检查通过。集中回归通过 363 项 Node 和 44 项 Chromium，分别有 523 和 9 项按夹具配置跳过。41 项定向测试通过，含 OpenTitan/Nova、Trace X 和三项优先缺陷。日志为 `node.log`、`playwright.log` 和 `focused.log`。

### 长期对齐批次 938

- [x] **同 tick 多操作数变化。** 当所有可能的操作数更新顺序都产生相同的驱动转换时，Workbench 可继续回放延迟和跨域来源。VCS 用例中，两路选择信号同在 10 ns 接通，桥接网立即驱动 1。两路选择信号同在 16 ns 关闭，17 ns 仍采到 1，19 ns 释放。对于同在 10 ns 更新的数据和使能，可能出现额外的中间驱动值，Workbench 保留时序图中的可能来源。
- [x] **录波及桌面对照。** 8 个采样点与原生 `fsdbreport` 一致。Verdi nAnalyzer 确认两条跨域路径。Temporal Flow 对 11 ns 和 17 ns 查询分别标记桥接网的 10 ns 和 19 ns。VNC 在 17 ns 显示 19 ns 待释放并跳到 RTL。Verilator 5.054 用 `-Wno-RISEFALLDLY` 运行同一模块后，在 16 ns 就将桥接网记为 0，17 ns 寄存器也采到 0。该版本明确报告忽略第三个延迟。
- [ ] **剩余覆盖。** 当前四态回放可核对同一 tick 内最多六个各改变一次的操作数。需要区分具体求值顺序的历史事件、同一操作数的重复更新和动态延迟继续跟踪。

夹具为 `test/fixtures/trace/clock_slot_observation_tb.sv`，用 `WAVE_TEST_VCS_CLOCK_OPERAND_SLOT` 设置录波工程目录。类型检查、构建和 42 项定向测试通过，含 OpenTitan/Nova、Trace X 和三项优先缺陷。证据见 `/tmp/ww-cdc-slot-938` 的 `native-compare.log`、`vcs2/report.jsonl`、`vcs2/native/`、`vcs2/active/`、`desktop/17.json`、`verilator/trace.vcd` 和 `focused.log`。

### 长期对齐批次 939

- [x] **同一操作数重复变化。** VCS 原生 FSDB 在 10 ns 保留 `data_q` 的 `0→1→0`。当所有可能的中间右值都需要正延迟、且时隙结束时右值回到已生效的值，Workbench 保留原驱动及来源。在 11 ns，正延迟接通的路径仍为 `z`，延迟释放的路径仍由 1 ns 开始驱动的 `high_q` 提供 `1`。
- [x] **零延迟对照。** 同一脉冲使零延迟接通的桥接网在 10 ns 变为 `1`，并在 14 ns 释放。Workbench 保留 11 ns 的实际值和可能来源。Verilator 5.054 加 `-Wno-RISEFALLDLY` 后也采到 11 ns 的 `1`，其 VCD 在 13 ns 把网记录为 `0`，并且没有保存 `data_q` 的这两次变化。
- [x] **原版和桌面对照。** 9 个采样点与原生 `fsdbreport` 一致。Verdi nAnalyzer 给出三条三态路径上的六组寄存器对。Temporal Flow 对 11 ns 查询给两条滤波路径标记 10 ns，给可见脉冲标记 14 ns。VNC 验证保持路径的历史来源和源码跳转。
- [ ] **剩余覆盖。** 同刻顺序可能决定零延迟中间值时，仍需把运行事件或更强的录波顺序接入驱动回放。动态延迟继续跟踪。

夹具为 `test/fixtures/trace/clock_repeat_observation_tb.sv`，回归使用 `WAVE_TEST_VCS_CLOCK_REPEATED_OPERAND`。类型检查、构建和 43 项定向测试通过，含 OpenTitan/Nova、Trace X 和三项优先缺陷。证据见 `/tmp/ww-cdc-repeat-939` 的 `vcs3/report.jsonl`、`vcs3/native.csv`、`vcs3/active/`、`native-compare.log`、`desktop/11.json` 和 `focused.log`。

### 长期对齐批次 940

- [x] **用 FSDB 网线事件核对零延迟脉冲。** 单驱动标量三态网的同一操作数在 10 ns 记录 `0→1→0`。Workbench 用有序网线变化排除与录波不一致的求值组合。11 ns 的采样保留 1 ns 的数据来源、10 ns 的生效时间和 14 ns 的待释放事件。17 ns 查询显示已在 14 ns 释放。VNC 确认 11 ns 的脉冲和时间显示，并跳到接收寄存器的 RTL。
- [x] **关闭 delta 录制的对照。** 重跑同一 VCS 二进制后，FSDB 仍保留网线脉冲和 11 ns 的采样值，操作数仅有槽末值。Workbench 标出回放与录波不一致，保留结构候选。
- [ ] **剩余覆盖。** 两路以上驱动或多个操作数改变时，需要更强的运行时证据来确定求值顺序。动态延迟继续跟踪。

类型检查、构建和 44 项定向复验通过，含 OpenTitan/Nova、Trace X 和三项优先缺陷。带 delta 的原生录波及 Verdi 对照见批次 939。新增证据在 `/tmp/ww-cdc-pulse-940` 的 `report.jsonl`、`no-delta/native.csv`、`desktop/11.json` 和 `verified-focused.log`。

### 长期对齐批次 941

- [x] **变量延迟按调度时刻取值。** VIDE 将普通网线连续赋值的积分延迟信号和模块时间单位提供给 Workbench。VCS 实测 10 ns 接通时延迟为 4 ns，事件在 14 ns 生效。19 ns 关闭时延迟为 8 ns，事件在 27 ns 释放。11 ns 与 20 ns 更新延迟信号后，原事件仍按调度时的取值生效。Workbench 的 5 个采样点及待生效时间与原生 `fsdbreport` 一致。
- [x] **原版和桌面。** Verdi nAnalyzer 确认一条经过三态缓冲的路径。Temporal Flow 在 12 ns、15 ns 和 24 ns 给桥接网标记 14 ns、14 ns 和 27 ns。VNC 确认 24 ns 的待释放时间及 RTL 跳转。Verilator 5.054 用 `--sched-zero-delay` 录得相同的接通及释放时间，其 VCD 将高阻记为 0。
- [ ] **剩余覆盖。** Workbench 当期回放覆盖带明确模块时标的 VCS 单信号积分延迟。动态表达式、多项动态延迟、延迟值与调度同 tick 改变，以及 Verilator 回放仍待验证。

夹具为 `test/fixtures/trace/clock_dynamic_observation_tb.sv`，回归使用 `WAVE_TEST_VCS_CLOCK_VARIABLE_DELAY`。类型检查、构建及 45 项定向测试通过，含 OpenTitan/Nova、Trace X 和三项优先缺陷。VIDE IDE 测试通过 256 项，另有 6 项跳过。证据见 `/tmp/ww-cdc-dynamic-941` 的 `native-compare.log`、`vcs2/report.jsonl`、`vcs2/active/`、`verilator/trace.vcd`、`desktop/24.json`、`focused.log` 和 `vide-test.log`。

### 长期对齐批次 942

- [x] **同 tick 更新延迟值和驱动输入。** 所有候选正延迟都在采样之后到期且中间没有其他右值事件时，Workbench 保留当前驱动并列出候选生效时间。VCS 录波中，10 ns 接通取旧延迟 4 ns，20 ns 关闭取新延迟 2 ns。12 ns 和 21 ns 的观察分别显示 14 或 18 ns、22 或 28 ns。15 ns 和 24 ns 的观察根据单驱动标量网的有序 FSDB 事件确认实际生效时间为 14 和 22 ns。
- [x] **Verdi 和桌面对照。** Verdi T-2022.06-SP2 nAnalyzer 确认经过三态缓冲的寄存器路径。Temporal Flow 对四个采样点的桥接网标记为 14、14、22、22 ns。四个采样值均与原生 `fsdbreport` 一致。VNC 验证 12 ns 的候选时间、15 ns 的录波确认及 RTL 跳转。
- [x] **Verilator 变量延迟回放。** 5.054 的 VCD 和 elaboration JSON 支持分开更新延迟和驱动时的 14 ns 接通与 27 ns 释放。释放采样同时保留 VCD 中的 0 和四态模型中的 z，路径标为可能。对同 tick 夹具，Verilator 实测也在 14 ns 接通并在 22 ns 释放。Workbench 可在首次接通前列出候选时间，后续采样保留结构路径，等待能证明槽内取值的录波证据。
- [ ] **剩余覆盖。** 同 tick 的录波确认要求单驱动标量网、正延迟及先于后续右值变化和采样的网线事件。零延迟候选、竞争驱动、同 tick 到期与采样重合、多项动态延迟及动态表达式仍待核对。

新增夹具为 `test/fixtures/trace/clock_dynamic_slot_tb.sv`。新增回归使用 `WAVE_TEST_VCS_CLOCK_VARIABLE_DELAY_SLOT` 和 `WAVE_TEST_VERILATOR_CLOCK_VARIABLE_DELAY`。类型检查、构建和 47 项定向复验通过，含 OpenTitan/Nova、Trace X、双仿真器的向量和时钟域追踪以及三项优先缺陷。证据见 `/tmp/ww-cdc-dynamic-slot-942` 的 `native-compare.log`、`vcs/active/`、`vcs/native/crossings.txt`、`verilator/report.jsonl`、`verilator-slot/trace.vcd`、`verilator-slot/report.jsonl`、`desktop/{12,15}.json`、`verified-focused.log` 和 `vector-domain-focused.log`。

### 长期对齐批次 943

- [x] **Verilator 同 tick 变量延迟。** 单驱动标量网的可区分 VCD 跳变确认 14 ns 的接通和 22 ns 的释放。Workbench 保留录波值 0 与四态驱动 Z，并标记时间证据来自网线跳变。VNC 复验 24 ns 的观察和 RTL 跳转。
- [x] **零延迟与正延迟竞争。** 新夹具在 10 ns 产生 0 和 3 ns 两个候选，在 20 ns 产生 0 和 4 ns 两个候选。VCS FSDB 和 Verilator VCD 均录得 13 ns 接通、20 ns 释放，Workbench 均确认这两个生效时间。VCS 在 12 ns 的有序历史排除未发生的立即接通，保留待生效的 13 ns。Verdi Temporal Flow 对 12、15、22、26 ns 的桥接网分别标记 13、13、20、20 ns。
- [x] **VCD 高阻与低电平的混叠对照。** 第二条网线在 20 ns 提出释放。VCS 在 24 ns 录到从 0 到 Z 的变化并确认释放时间。Verilator 的同名网线始终记录为 0。Workbench 在 22 ns 保留 24 或 28 ns 的候选，26 ns 保留结构路径及已记录的 0。
- [ ] **剩余覆盖。** 本批确认要求网线在后续右值变化和采样以前出现可区分的跳变。到期与采样同 tick 的顺序、竞争驱动、多项动态延迟和动态延迟表达式仍待核对。

新增夹具为 `test/fixtures/trace/clock_dynamic_zero_slot_tb.sv`。类型检查、构建和 50 项定向测试通过，无跳过，涵盖 OpenTitan/Nova、Trace X、双仿真器跨域追踪及三项优先缺陷。证据见 `/tmp/ww-cdc-dynamic-943` 的 `vcs/native.csv`、`vcs/active/`、`verilator/trace.vcd`、`verilator-final.jsonl`、`case-0.jsonl`、`case-2.jsonl`、`desktop/24.json` 和 `focused.log`。

### 长期对齐批次 944

- [x] **可变延迟到期与采样同 tick。** Workbench 接受采样 tick 的可区分网线跳变来确定单驱动生效时间，再用接收寄存器的录波值判断其采到的驱动状态。VCS 和 Verilator 在 14 ns 均采到接通后的 1。22 ns 的释放在 VCS 采到 Z，在 Verilator 中记为 0。Verdi Temporal Flow 的桥接网标记分别为 14 和 22 ns。
- [x] **零延迟同 tick 前后采样。** VCS 在 16 ns 的两个边沿分别采到更新前的 Z 和更新后的 1。Workbench 分别报告释放和接通，并在晚采样显示 16 ns 的生效证据。VNC 验证该结果和 RTL 跳转。相同的 Verilator 5.054 录波中，两处 16 ns 采样均为 0，网线在 21 ns 才更新，Workbench 保留录波值和结构路径。Verdi 对两个 16 ns 查询的网线标记均为 1 ns，具体采样值取自 VCS 原生 FSDB。
- [ ] **剩余覆盖。** 多驱动竞争、同 tick 右值重调度与已有待生效事件碰撞、多项动态延迟和动态延迟表达式仍待核对。

新增夹具为 `test/fixtures/trace/clock_dynamic_edge_tb.sv`。类型检查、构建和 52 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-dynamic-edge-944` 的 `vcs/native.csv`、`vcs/report.jsonl`、`vcs/active/`、`verilator/trace.vcd`、`verilator/report.jsonl`、`desktop/16.json` 和 `focused.log`。

### 长期对齐批次 945

- [x] **旧驱动到期与新请求重合。** Workbench 比较先提交和先取消两种可能，并用单驱动标量网的 FSDB 事件或可区分的 VCD 槽末值选择可证实的结果。VCS 和 Verilator 实测在 14 ns 提交旧驱动，随后把新请求排到 18 ns 释放。14 ns 采样为 1，16 ns 仍在驱动 1，20 ns 在 FSDB 中采到 Z、在 VCD 中记为 0。
- [x] **界面和原版对照。** VNC 验证 16 ns 显示 14 ns 提交、等待 18 ns 释放，并可跳转到 RTL。Verdi Temporal Flow 在 14、16、20 ns 查询的桥接网标记分别为 10、18、18 ns。Workbench 的生效时间对照原生录波。
- [x] **取消分支的受控回放。** 用同一 VCD 的受控变体使网线始终保持 0，确认 Workbench 选择取消并保持原有的 Z 驱动模型。实际 VCS 和 Verilator 录波均复现了提交，取消分支的原生仿真验收仍待补充。
- [ ] **剩余覆盖。** 同槽内先提交再发生立即替换且有两个可见跳变时，采样点的中间状态仍待验收。混叠的 VCD 槽末值、多驱动竞争和未能唯一确定的变量延迟继续保留候选路径。

新增夹具为 `test/fixtures/trace/clock_delay_collision_tb.sv`。类型检查、构建和 55 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-delay-collision-945` 的 `vcs/native.csv`、`vcs/report.jsonl`、`vcs/active/`、`verilator/trace.vcd`、`verilator/report.jsonl`、`desktop/16.json` 和 `focused.log`。

### 长期对齐批次 946

- [x] **旧驱动提交后立即替换。** VCS 有序 FSDB 在 14 ns 记录单驱动标量网的 Z→1→Z。Workbench 保留槽内 1，追到 1 ns 的源寄存器变化、10 ns 的驱动求值和 14 ns 的提交。另一个寄存器同 tick 采到 Z，前后两个释放状态都与其采样值一致。17 ns 查询确认最终释放在 14 ns 生效。
- [x] **原版和桌面对照。** Verdi Temporal Flow 对两个 14 ns 查询均在桥接网标记 10 ns。Workbench 区分该求值时刻和原生 FSDB 确认的 14 ns 生效时刻。VNC 验证脉冲、同 tick 采样状态和 RTL 跳转。
- [x] **Verilator 对照。** 5.054 用 `-Wno-RISEFALLDLY` 运行相同 RTL，14 ns 两个寄存器均采到 1，17 ns 再次采到 1，桥接网在 18 ns 才记为 0。Workbench 保留各采样值和结构路径。该版本的本地文档记录了第三个连续赋值延迟的限制。
- [ ] **剩余覆盖。** 多驱动的槽内中间值、取消分支的原生仿真复现，以及按仿真器延迟模型回放多项延迟仍待验收。

新增夹具为 `test/fixtures/trace/clock_delay_collision_pulse_tb.sv`。类型检查、构建和 57 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-delay-pulse-946` 的 `vcs/native.csv`、`vcs/report.jsonl`、`vcs/active/`、`verilator/trace.vcd`、`verilator/report.jsonl`、`desktop/14.json` 和 `focused.log`。

### 长期对齐批次 947

- [x] **按编译树回放 Verilator 连续赋值延迟。** Workbench 按实例、文件和赋值位置匹配 Verilator JSON 中的延迟项。三项延迟 `#(2, 5, 9)` 在 5.054 的编译树中保留前两项，回放对全零的二态驱动使用下降延迟。实测 VCS 和 Verilator 均在 12 ns 接通、21 ns 下降。30 ns 关闭后，VCS 在 39 ns 释放，Verilator 在 35 ns 将网线记为 0。Workbench 分别显示对应的生效时间。Verdi Temporal Flow 给出 VCS 的 21 ns 和 39 ns 标记。 [Verilator RISEFALLDLY 文档](https://verilator.org/guide/latest/warnings.html#cmdoption-arg-RISEFALLDLY)
- [x] **回归上批的同 tick 脉冲。** Verilator 在 14 ns 提交后将释放排到 18 ns。Workbench 在 14 和 17 ns 显示此待释放事件。VCS 仍根据有序 FSDB 追踪 14 ns 的槽内脉冲。VNC 验证新夹具的 33 ns 查询显示待释放于 35 ns 并跳转到 RTL。
- [ ] **剩余覆盖。** 旧版 Verilator 单延迟编译树分支、更多生成块和向量组合、多项动态延迟及多驱动竞争仍待原生验收。

新增夹具为 `test/fixtures/trace/clock_verilator_delay_tb.sv`。类型检查、构建和 59 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-verilator-delay-947` 的 `vcs/native.csv`、`vcs/active/`、`verilator/trace.vcd`、`case-{0,1,2}.jsonl`、`desktop/33.json` 和 `focused.log`。

### 长期对齐批次 948

- [x] **生成实例的 packed 延迟。** 同一连续赋值在两个生成实例中分别接收 `10` 和 `01`。VCS 实测分别于 21 ns 和 18 ns 生效。Verilator 5.054 对两个非零向量均使用上升延迟，于 18 ns 生效。随后两边都在 30 ns 驱动全零，释放时间分别为 49 ns 和 45 ns。Workbench 的生成实例和向量驱动证据通过原生 FSDB、VCD 及编译树回归。
- [x] **向量变化与采样同 tick。** 单驱动的 Verilator 向量网在编译树延迟和可区分录波值都匹配时，可用接收值选择采样状态。18 ns 分别采到 `10` 和 `01`，45 ns 的接收值为 `00`，四态回放显示释放为 `zz`。只查看在邻位变化时仍稳定的位，可保留该位的驱动值与历史时间，跨域路径结论保持为可能。
- [ ] **验收边界。** Verdi Temporal Flow 的 Tcl 查询已生成，但针对 `lane[0]` 和 `lane[1]` 的活动扇入导出未成功。本批时间使用原生 FSDB 和 VCD 对照。VCD 中从初始值至采样始终无单独变化的位仍可能回溯到 tick 0。竞争驱动和多项动态延迟仍待核对。

新增夹具为 `test/fixtures/trace/clock_generated_delay_tb.sv`。类型检查、构建和 61 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-delay-948` 的 `vcs/native.csv`、`vcs/active/`、`vcs/scoped/`、`{vcs,verilator}/verified.jsonl`、`verilator/trace.vcd`、`verilator/bit-context.jsonl` 和 `focused.log`。

### 长期对齐批次 949

- [x] **逐位同值采样。** 唯一的整向量非阻塞复制在接收边沿写入时，Workbench 可用右值在同一 tick 的录波候选核对选中位。Verilator 的 `lane[0].edge_q[0]` 在 18 ns 和 45 ns 保持为 0，两次查询均定位到当前边沿。18 ns 追到在 16 ns 改变的源寄存器位，45 ns 显示网线释放的四态值 Z 和 VCD 记录的 0。VCS 的 45 ns 对照仍显示 1 和 49 ns 待释放。
- [x] **桌面和回归。** VNC 通过 VS Code 的位号输入复验 18 ns 的同值推断、逐位见证和 RTL 跳转。类型检查、构建及 61 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-bit-949` 的 `vcs.jsonl`、`verilator.jsonl`、`desktop/verified.json` 和 `focused.log`。
- [ ] **验收边界。** 同值推断要求唯一候选写入、已观测的匹配边沿和相容的逐位值。多个竞争写入及 Verdi 生成实例的活动扇入导出仍待核对。

### 长期对齐批次 950

- [x] **运行时整数延迟表达式。** Vide 将 `#(base + offset)` 的表达式、操作数和模块时间单位提供给 Workbench。回放用右值事件所在 tick 的录波计算候选延迟。VCS 在 10 ns 以 `3 + 1` 调度接通，14 ns 生效。11 ns 更新 `base` 后，原事件保持 14 ns。20 ns 同 tick 更新 `offset` 和关闭驱动时，Workbench 在 24 ns 列出 26 或 27 ns，随后由 FSDB 确认 27 ns 释放。
- [x] **原版和桌面对照。** Verdi Temporal Flow 针对 12、15、24、29 ns 的网线标记分别为 14、14、27、27 ns。VNC 验证 24 ns 的两个候选时间与 RTL 跳转。
- [x] **Verilator 对照。** 5.054 同样在 14 ns 接通，但原生 VCD 在 24 ns 已记录网线和接收值为 0。该释放时间与当前表达式回放的候选均不相容。Workbench 保留实际采样值和结构路径，Verilator 的该槽调度仍待定位。
- [ ] **验收边界。** 当前覆盖可通过 RTL 值求值器解析的单项整数延迟。多项动态延迟、无法可靠换算到录波 tick 的表达式及多驱动竞争仍待核对。

新增夹具为 `test/fixtures/trace/clock_delay_expression_tb.sv`。Workbench 类型检查、构建和 63 项定向测试通过，无跳过。Vide IDE 通过 256 项，另有 6 项按原配置跳过。证据见 `/tmp/ww-cdc-delay-expression-950` 的 `vcs/native.csv`、`vcs/active/`、`{vcs,verilator}/report.jsonl`、`verilator/trace.vcd`、`desktop/24.json`、`verified-focused.log` 和 `vide-test.log`。

### 长期对齐批次 951

- [x] **定位 Verilator 的 24 ns 释放。** 对 5.054 的生成 C++ 加临时调度日志，数据分量在 20 ns 以 `5 + 2` 调度，使能分量在 21 ns 以 `1 + 2` 调度。后者控制 24 ns 的可见释放。诊断二进制的 VCD 与未插桩 VCD 逐字节一致。VCS 的原生 FSDB 和 Verdi 标记仍对应 27 ns。
- [x] **显示模型范围之外的原生录波证据。** 单驱动标量网的 VCD 在下一个右值事件之前记录了可区分的释放跳变时，Workbench 显示实际生效 tick 和 RTL 请求 tick。对本例，24 ns 和 29 ns 查询均保留 24 ns 的生效证据、20 ns 的请求和四态回放的 Z。调度求值 tick 仍需运行时记录。VNC 验证了 24 ns 的界面和 RTL 跳转。
- [ ] **验收边界。** 普通 VCD 无法还原分别调度的数据与使能事件。网值混叠、多驱动及多项动态延迟仍待核对。

类型检查、构建和 63 项定向测试通过，无跳过。证据见 `/tmp/ww-cdc-delay-expression-951` 的 `verilator/schedule.log`、`report.jsonl`、`desktop/24.json` 和 `focused.log`。

### 长期对齐批次 952

- [x] **两项和三项运行时延迟。** Vide 提取各项整数表达式。Workbench 根据实际驱动转换选择对应表达式，并保留调度时取值。VCS 和 Verilator 均在 12 ns 接通、21 ns 下降、28 ns 再接通。随后更新延迟信号的操作没有更改已经调度的事件。
- [x] **释放时间对照。** 三项延迟的 VCS 录波在 40 ns 释放，Verdi Temporal Flow 给出相同标记。两项延迟的 VCS 录波取当时较短的 3 ns，在 34 ns 释放。Verilator 5.054 的编译树保留上升和下降两项，两条网线均在 35 ns 被录为 0。VNC 验证 34 ns 的观察显示待释放于 35 ns，并可跳转到 RTL。
- [ ] **验收边界。** 运行时延迟项遇到未知值的选择、更多 packed 组合、竞争驱动和缺失录波的路径仍待核对。

新增夹具为 `test/fixtures/trace/clock_delay_tuple_tb.sv`。Workbench 类型检查、构建及 65 项定向测试通过，无跳过。Vide IDE 通过 256 项，按原配置跳过 6 项。证据见 `/tmp/ww-cdc-delay-tuple-952` 的 `vcs/native.csv`、`vcs/active/`、`{vcs,verilator}/final.jsonl`、`verilator/trace.vcd`、`desktop/34.json`、`focused.log` 和 `vide-test.log`。

### 长期对齐批次 953

- [x] **动态延迟向未知驱动值转换。** VCS T-2022.06-SP2 对标量网从 1、0、Z 转为 X 都采用运行时延迟项中的最短值。实测生效分别在 18、37、56 ns，Workbench 回放和 Verdi Temporal Flow 标记一致。
- [x] **直接延迟信号含未知位。** VCS 对夹具中观测到的 `10x1` 上升延迟采用零延迟，在 70 ns 接通。Verilator 5.054 将该值记录为二态 `1001`，用 9 ns 延迟在 79 ns 接通。Workbench 显示两种实测时间，VNC 验证 VCS 查询的零延迟证据和 RTL 跳转。
- [ ] **验收边界。** 当前未知延迟值处理要求录波中有直接积分延迟信号。表达式结果含未知位、packed 的未知转换和多驱动竞争仍待核对。

新增夹具为 `test/fixtures/trace/clock_delay_x_tb.sv`。类型检查、构建和 67 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-delay-x-953` 的 `vcs/native.csv`、`vcs/active/`、`{vcs,verilator}/report.jsonl`、`verilator/trace.vcd`、`desktop/72.json` 和 `focused.log`。

### 长期对齐批次 954

- [x] **向量驱动含 X 时的延迟选择。** VCS 对最低位为 X 的 `1x`、`0x` 使用释放延迟，整向量分别于 29 和 48 ns 生效。最低位为 0 的 `x0` 使用下降延迟，在 64 ns 生效。Workbench 逐位查询分别显示有效的 1 和未知的低位。Verdi Temporal Flow 的低位标记与原生 FSDB 一致。
- [x] **整数延迟表达式求值为 X。** 在所需操作数均有录波值时，Workbench 用 VCS 实测的零延迟语义回放 `rise_delay + 0`，向量在 69 ns 生效。Verilator VCD 将操作数记录为二态 9，在 78 ns 生效。VNC 验证位号选择、零延迟说明以及 RTL 跳转。
- [ ] **剩余覆盖。** 同 tick 多驱动竞争和缺失录波下的归因仍待核对。

新增夹具为 `test/fixtures/trace/clock_packed_delay_x_tb.sv`。类型检查、构建和 69 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-x-954` 的 `vcs/native.csv`、`vcs/active/bit-*/signals.rc`、`{vcs,verilator}/report.jsonl`、`verilator/trace.vcd`、`desktop/verified.json` 和 `focused.log`。

### 长期对齐批次 955

- [x] **多驱动同 tick 的有序证据。** 只要标量网每次驱动更新都对应一条可区分的原生 FSDB 变化，Workbench 用完整的网值序列排除不相容的驱动组合。14 ns 录波为 `0→Z→1→X`，早采样的 0 只与 A 驱动相容，晚采样的 1 只与 B 驱动相容。历史中录到 X 或 Z 的完成寄存器按其四态值比较。
- [x] **缺失 delta 的对照。** 同一 VCS 二进制未启用 delta 时，仅录到网线最终的 X，两个接收值还是 0 和 1。Workbench 保留额外候选。Verilator VCD 把两个采样均记为 0，Workbench 保留可能路径。
- [x] **原版和桌面。** Verdi Temporal Flow 为两个 14 ns 采样均标记 1 ns。Workbench 依据实际网线变化区分 A、B。VNC 验证早采样的排序证据、源寄存器和 RTL 跳转。
- [ ] **剩余覆盖。** 某一驱动被遮蔽而未产生单独网线事件、单驱动多次变化和 packed 网线的联合顺序仍待核对。

新增夹具为 `test/fixtures/trace/clock_ordered_drivers_tb.sv`。类型检查、构建和 72 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-driver-order-955` 的 `vcs/native.csv`、`vcs/active/`、`no-delta/native.csv`、`{vcs,no-delta,verilator}/report.jsonl`、`desktop/14.json` 和 `focused.log`。

### 长期对齐批次 956

- [x] **多驱动切换时的强度遮蔽。** VCS 在 14 ns 仍录到 `0→Z→1→X`，第四路弱驱动的切换发生在强驱动 1 之后，网线没有单独变化。Workbench 保留弱驱动为 Z 或 0 的两种采样可能，同时确认这两种状态都由 B 的强驱动决定晚采样的 1。
- [x] **原版、桌面与缺失录波对照。** Verdi Temporal Flow 给出 1 ns 标记，VNC 验证晚采样的 B 路、弱驱动候选和 RTL 跳转。VCS 关闭 delta 后保留额外可能来源。Verilator VCD 的两个 14 ns 采样均为 0，保留结构候选。
- [ ] **剩余覆盖。** 单路同 tick 多次驱动变化和 packed 网线的联合变化仍待核对。

新增夹具为 `test/fixtures/trace/clock_masked_driver_order_tb.sv`。类型检查、构建和 75 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-masked-order-956` 的 `vcs/native.csv`、`vcs/active/late_q/signals.rc`、`no-delta/native.csv`、`{vcs,no-delta,verilator}/report.jsonl`、`desktop/14.json` 和 `focused.log`。

### 长期对齐批次 957

- [x] **向量网线的同 tick 驱动竞争。** Workbench 用整条网线的有序 FSDB 值匹配驱动更新。VCS 在 14 ns 录到 `00→ZZ→11→X1`。整向量的早采样 `00` 相容于 A，晚采样 `11` 相容于 B。早采样的第 1 位也能利用整网序列排除 C 和弱驱动。
- [x] **逐位及录波对照。** VNC 验证第 1 位追到 A 的来源位以及 RTL 跳转。Verdi Temporal Flow 第 1 位标记在 1 ns。只查看晚采样的低位时，B 和 C 都可能贡献同一位值。关闭 VCS delta 或使用 Verilator VCD 时，Workbench 保留较宽的候选范围。
- [ ] **剩余覆盖。** 同一驱动在槽内多次变化、逐位查询联用接收寄存器的其他位，以及更多无法观察到独立驱动事件的情况仍待核对。

新增夹具为 `test/fixtures/trace/clock_packed_driver_order_tb.sv`。类型检查、构建和 78 项定向测试通过，无跳过，包含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-order-957` 的 `vcs/native.csv`、`vcs/active/early_q/signals.rc`、`no-delta/native.csv`、`{vcs,no-delta,verilator}/report.jsonl`、`desktop/verified.json` 和 `focused.log`。

### 长期对齐批次 958

- [x] **逐位查询联用接收向量。** VCS FSDB 记录的同一次向量变化可以与整条网线的有序事件共同约束来源。要求完整向量在该 tick 有唯一可见变化、四态值有录波依据且只有一条完整寄存器写入。14 ns 晚采样低位为 1，整向量 `11` 排除了只在 `X1` 阶段参与解析的 C。Workbench 保留 B 的低位来源和弱驱动的不确定状态。
- [x] **对照和桌面。** 关闭 VCS delta 时，低位仍保留 B 和 C。Verilator VCD 保留结构候选。Verdi Temporal Flow 的晚采样低位标记在 1 ns。VNC 验证录得的接收向量提示、B 的低位来源和 RTL 跳转。
- [ ] **剩余覆盖。** 同一寄存器有多个写入或存在多个向量变化时，当前保留候选。单个驱动在同一槽内多次提交仍待核对。

类型检查、构建和 78 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-sample-958` 的 `vcs-final.jsonl`、`no-delta.jsonl`、`verilator.jsonl`、`verdi/signals.rc`、`desktop/verified.json` 和 `verified-focused.log`。

### 长期对齐批次 959–960

- [x] **按变化序号追踪同一 tick 的接收向量。** VCS delta FSDB 在 14 ns 将接收寄存器依次录为 `11` 和 `X1`。低位只变化一次，选择第 1 次变化时可关联到 `11`，并把来源收敛到 B 路。高位的第 2 次变化关联到 `X1`，保留 B、C 两路争用证据。低位未指定序号时保留两路候选。
- [x] **VS Code 桌面入口。** 当光标处有多条有序录波事件且能取得前值时，跨时钟域检查可选择自动采样或指定所选位的变化序号。VNC 验证了低位第 1 次、高位第 2 次，以及两条结果的 RTL 跳转。
- [x] **仿真器与原版对照。** 关闭 VCS delta 后，14 ns 仅录到向量最终值 `X1`。Verilator 5.054 的 VCD 在同一夹具中将接收寄存器保持为 `00`，该 tick 没有可供选择的变化。Verdi Temporal Flow 在 14 ns 展开了低位活动扇入并标记 1 ns。本次 Verdi 导出只核对到 tick 和标记，逐变化序号由原生 VCS FSDB 和 Workbench 复验。
- [ ] **剩余覆盖。** 单个驱动在同一槽内多次提交、多条接收写入的归因、录波起始 tick 内的桌面序号选择仍待核对。

夹具为 `test/fixtures/trace/clock_packed_capture_order_tb.sv`。类型检查、构建和 81 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-ordinal-959` 的 `{vcs,no-delta}/native.csv`、`verilator/trace.vcd`、`{vcs,no-delta,verilator}/report.jsonl`、`verdi/signals.rc`、`desktop/verified-bit-{0,1}.json` 和 `focused.log`。

### 长期对齐批次 961

- [x] **单路驱动在同一 tick 多次提交。** VCS delta FSDB 在 14 ns 将源寄存器、桥接网和接收寄存器均依次录为 `11→10→01`。对只有一个连续赋值的普通解析网，Workbench 用完整网值序列验证驱动回放。整向量第 1、2、3 次采样分别保留对应源值和源端变化序号。
- [x] **重复逐位值和界面。** 低位第 1、3 次变化均为 1，按序号选择时用各自的完整接收向量区分源端第 1、3 次变化。自动查询仍显示两个可能状态。VNC 验证低位第 3 次的源端序号和 RTL 跳转。
- [x] **仿真器与原版对照。** 关闭 VCS delta 后，三条信号均只保留 14 ns 的 `01`。Verilator 5.054 的 VCD 也只记录该 tick 最终值。Workbench 在这两种录波上只报告实际接收值。Verdi Temporal Flow 展开了 14 ns 的低位活动扇入并给出 1 ns 网线标记。该导出仅验证 tick 和标记，驱动的槽内顺序以原生 VCS FSDB 为准。
- [ ] **剩余覆盖。** 当前顺序回放要求能验证单路连续驱动的完整网值序列。多路驱动竞争时某一路反复提交、同一 RHS 的多个操作数反复变化，以及多个接收写入的归因仍待核对。

夹具为 `test/fixtures/trace/clock_repeated_capture_tb.sv`。类型检查、构建和 84 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-repeated-capture-961` 的 `{vcs,no-delta}/native.csv`、`verilator/trace.vcd`、`vcs/verified.jsonl`、`verdi/signals.rc`、`desktop/verified-bit-0.json` 和 `focused.log`。

### 长期对齐批次 962

- [x] **多路竞争中的重复驱动。** VCS delta FSDB 在 14 ns 录到 A 路多次提交，已解析网线和接收寄存器依次为 `11→X1→XX→01`。Workbench 匹配完整网值序列，允许中间请求合并及无网值变化的驱动提交。A 路的来源序号随采样依次为 1、1、2、3。B 路从第二次采样起参与解析。
- [x] **按位识别被遮蔽的弱驱动。** 弱驱动可处于 Z 或 0。两种可能状态下，它都低于实际决定 1 或造成 X 的强驱动。Workbench 保留弱驱动的可能状态，并从已观察的来源中排除它。VNC 验证低位第 3 次变化、A 路源端序号和 RTL 跳转。
- [x] **仿真器与原版对照。** VCS 关闭 delta 后仅保留最终接收值 `01`。Verilator 5.054 的该夹具只录到接收值 `11`，后续等待至测试结束。Workbench 在这两种录波上保留实际值，缺少槽内序列时不确认驱动顺序。Verdi Temporal Flow 展开了 14 ns 的低位扇入并给出 1 ns 网线标记。
- [ ] **剩余覆盖。** 当前多路顺序匹配要求反复提交的驱动使用固定零延迟、由一个操作数反复变化触发并产生互异的驱动向量。重复全向量值、多操作数或等待提交的延迟事件，以及多个接收写入仍待核对。

夹具为 `test/fixtures/trace/clock_repeated_competing_tb.sv`。类型检查、构建和 87 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-repeated-competing-962` 的 `{vcs,no-delta}/native.csv`、`verilator/trace.vcd`、`vcs/verified.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 963

- [x] **重复全向量的来源顺序。** VCS delta FSDB 在 14 ns 将源寄存器、桥接网和上升沿接收寄存器依次录为 `11→10→11→00`。Workbench 用完整接收历史和网线历史匹配两次 `11`，分别追到源端第 1、3 次变化。下降沿接收寄存器只录到 `10→11→00`，其中的 `11` 也追到源端第 3 次变化。
- [x] **保留有效驱动来源。** 候选调度中，合并后的请求若与有效驱动同值，来源仍指向产生有效值的提交。未指定逐位采样序号时保留候选。VNC 验证低位第 3 次变化、按采样顺序匹配的提示和 RTL 跳转。
- [x] **仿真器与原版对照。** VCS 关闭 delta 后只录到 14 ns 的最终值 `00`。Verilator 5.054 的本例接收值从 tick 0 保持为 `00`。Verdi Temporal Flow 在 14 ns 展开低位活动扇入并给出 1 ns 网线标记。原生 VCS FSDB 用于核对各次变化。
- [ ] **剩余覆盖。** 当前按完整接收历史对照网线顺序时要求唯一的完整接收写入。多个接收写入、多个驱动操作数反复更新和待提交延迟事件仍待核对。

夹具为 `test/fixtures/trace/clock_repeated_vector_tb.sv`。类型检查、构建和 90 项定向测试通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-repeated-vector-963` 的 `{vcs,no-delta}/native.csv`、`verilator/trace.vcd`、`vcs/verified.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 964

- [x] **同一接收寄存器的双边沿写入。** VCS delta FSDB 在 14 ns 将接收寄存器录为 `11→10→11→00`。两个完整非阻塞写入从同一桥接网采样，Workbench 用完整接收历史匹配源端第 1、2、3、4 次变化。接收变化数与同一时钟的有序边沿数完全一致，两次 `11` 均归到上升沿，`10` 和 `00` 归到下降沿。
- [x] **桌面边沿选择与跳转。** 时钟域列表标出上升沿和下降沿，跨域记录沿用选中的源域与目的域。VNC 验证低位第 2 次变化显示下降沿第 2 次并跳到第 15 行下降沿写入。夹具的另一寄存器在下降沿写常量，Workbench 对其保留写入和路径候选。
- [x] **仿真器与原版对照。** VCS 关闭 delta 后只保留 14 ns 的最终接收值 `00`。Verilator 5.054 的 VCD 对此接收值只保留 tick 0 的 `00`，原生编译以 `-Wno-MULTIDRIVEN` 运行。Verdi Temporal Flow 的 `sampled_q#14.000` 活动扇入组列了接收低位和捕获时钟，低位标记为 0 ns。各次写入与边沿顺序由 VCS delta FSDB 复验。
- [ ] **剩余覆盖。** 边沿归因要求同一时钟的两个写入均复制同一网线，且有序边沿数与完整接收变化数一致。多个时钟、写回同值、带条件或不同右值的竞争写入仍需补充证据。

夹具为 `test/fixtures/trace/clock_multiple_capture_writers_tb.sv`。类型检查、构建和 93 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-multiple-writers-964` 的 `{vcs,no-delta}/native.csv`、`verilator/trace.vcd`、`vcs/verified.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 965

- [x] **同值写回下的可见变化。** VCS 在 14 ns 记录六个捕获边沿，寄存器只记录 `11→10→11→00` 四次变化。Workbench 结合完整接收历史和 FSDB 全局事件序号，确认第 1 次可见写入对应第 1 个上升沿，序号为 `8→10`。第 2 次对应第 2 个下降沿，序号为 `20→22`。后两次保留多个可能边沿。
- [x] **原生读取与桌面验证。** Verdi SDK 与独立 FSDB 读者返回相同的 14 ns 事件序号。只开毛刺录制时，两个读者均保留每路变化并缺少全局序号，Workbench 保留各边沿候选。VNC 验证了第 2 次低位变化的 FSDB 序号提示和下降沿 RTL 跳转。
- [x] **其他对照。** 无 delta 的 VCS 录波最后可见写入在 4 ns，Verilator 5.054 的 VCD 接收值从 tick 0 保持为 `00`。Verdi Temporal Flow 对 14 ns 的查询生成活动扇入组，并将接收位标记在 5 ns。槽内关联以原生 FSDB 序号为证据。
- [ ] **剩余覆盖。** 全局序号仅在录得足够的边沿和提交事件且对应关系唯一时确认边沿。具体同值写回、跨多个捕获时钟及条件写入仍需更多执行证据。

夹具为 `test/fixtures/trace/clock_same_value_edges_tb.sv`。类型检查、构建和 97 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-same-value-edge-965` 的 `native-sequence.log`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 966

- [x] **多个捕获时钟写入同一寄存器。** VCS 在 14 ns 录到两个时钟交错产生五个有效上升沿，接收寄存器有四次可见变化 `11→10→11→00`。Workbench 用全局事件序号将前两次分别关联到 `capture_a` 的 `8→10` 和 `capture_b` 的 `21→23`，并区分相应跨域路径。之后的同值写回使后两次仍有多个可能时钟。
- [x] **原生读取和桌面对照。** Verdi SDK 与独立读者返回相同的 18 条槽内事件和全局序号。只开毛刺录制时，两种读者均保留单路顺序并缺少全局序号，Workbench 保留两个时钟候选。VNC 验证第 2 次低位变化提示 `capture_b` 和 FSDB 序号，并跳到第 15 行写入语句。
- [x] **仿真器与原版对照。** 无 delta 的 VCS 录波最后可见写入在 4 ns，Verilator 5.054 的 VCD 接收值从 tick 0 保持为 `00`。Verdi Temporal Flow 对 14 ns 的活动扇入列出两个捕获时钟，接收低位标记在 4 ns。各次变化的时钟归因由原生 FSDB 验证。
- [ ] **剩余覆盖。** 目前要求每个时钟边沿对应一条无条件的完整写入，且各写入复制同一网线。条件写入、不同右值及同值写回本身的提交记录仍需执行证据。

夹具为 `test/fixtures/trace/clock_interleaved_capture_tb.sv`。类型检查、构建和 101 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-cross-clock-writers-966` 的 `native-sequence.log`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 967

- [x] **带稳定条件的捕获写入。** VCS 在 14 ns 录到 `capture_skip` 上升沿，而其写入条件在整个 tick 为假。Workbench 从接收历史匹配中排除该常量写入。其余两个写入的条件稳定为真，第 1、2 次变化分别追到 `capture_a`、`capture_b`，全局事件序号分别为 `10→12`、`25→27`。
- [x] **条件变化和缺少序号的对照。** 另一接收寄存器的条件在 14 ns 有两次变化。Workbench 保留源向量匹配和多个时钟候选。只开毛刺录制时也保留两个时钟候选。VNC 验证低位第 2 次变化、FSDB 序号和第 16 行条件写入跳转。
- [x] **仿真器与原版对照。** 无 delta 的 VCS 录波最后可见接收写入在 4 ns，Verilator 5.054 的 VCD 接收值从 tick 0 保持为 `00`。Verdi Temporal Flow 对 14 ns 的活动扇入列出三个捕获时钟，接收位标记在 4 ns。单次写入的归因由原生 VCS FSDB 验证。
- [ ] **剩余覆盖。** 同 tick 变化的条件、多个启用写入取不同右值以及同值写回的确切提交仍需执行证据。

夹具为 `test/fixtures/trace/clock_guarded_capture_writers_tb.sv`。类型检查、构建和 105 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-guarded-writers-967` 的 `{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 968

- [x] **同一 tick 内变化的写入条件。** VCS 原生录波在 14 ns 记录 `allow_skip` 先降为 0，随后 `capture_skip` 产生上升沿。条件从该边沿到时间槽结束一直为假。Workbench 用全局事件序号排除该边沿，前两次可见写入分别匹配 `capture_a` 和 `capture_b`，序号为 `11→13` 和 `26→28`。
- [x] **保留其他可能来源。** 另一条件在同 tick 先降后升，其首个写入仍可由之前的唯一候选边沿确认，后段保留多个时钟候选。只开毛刺录制时，两种条件都保留各时钟候选。VNC 验证了第 2 次低位变化的 FSDB 序号和第 16 行 RTL 写入跳转。
- [x] **仿真器与原版对照。** 无 delta 的 VCS 录波最后可见接收写入在 4 ns，Verilator 5.054 的本例 VCD 从 tick 0 保持接收值 `00`。Verdi Temporal Flow 针对 14 ns 的活动扇入列出三个捕获时钟，并在 4 ns 标记接收位。槽内归因由原生 FSDB 序号验证。
- [ ] **剩余覆盖。** 边沿之后仍会变化的条件保留为候选。不同启用写入的右值和同值写回本身的提交记录仍需进一步验收。

夹具为 `test/fixtures/trace/clock_changing_capture_guards_tb.sv`。类型检查、构建和 109 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-changing-guards-968` 的 `{vcs,no-sequence,no-delta}/native.csv`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 969

- [x] **不同右值的多时钟写入。** VCS 原生 FSDB 在 14 ns 录到 `11→10→01`，三次变化分别匹配 `capture_a`、`capture_b` 和 `capture_constant`。前两次只追踪实际写入语句所读取的桥接网及源寄存器。常量写入有独立的捕获证据和源码位置，结果中没有上游寄存器路径。逐位查询复验了第 2、3 次变化。
- [x] **桌面与录波对照。** VNC 验证低位第 3 次变化，显示捕获时钟及 FSDB 序号 `19→21`，并跳到第 16 行的常量写入。仅保留毛刺时，各时钟仍是候选。无 delta 的 VCS FSDB 与 Verilator 5.054 的 VCD 均只录到 14 ns 的最终接收值 `01`。
- [x] **原版对照。** Verdi Temporal Flow 的 14 ns 活动扇入列出了三个捕获时钟，接收位标记在 4 ns。各次变化及右值来源用原生 VCS FSDB 序号和 RTL 写入位置核对。
- [ ] **剩余覆盖。** 同值写回本身、部分向量写入，以及无法唯一配对的多写入仍需执行证据。

夹具为 `test/fixtures/trace/clock_distinct_capture_rhs_tb.sv`。类型检查、构建和 113 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-different-rhs-969` 的 `{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 970

- [x] **固定切片和位选写入。** VCS 在 14 ns 将升序声明的 `sampled_q[0:3]` 依次录为 `1100→1111→0111→1111`。Workbench 通过逐位历史和写入范围，将第 0 位的三次变化分别关联到 `capture_a`、`capture_b` 和 `capture_constant`。第 2 位的唯一变化关联到 `capture_neighbor`。写入常量的变化显示 RTL 位置，来源列表为空。
- [x] **桌面和录波对照。** VNC 验证第 0 位的第 2 次变化显示 FSDB 序号 `19→21`，并跳到第 14 行写入。仅开毛刺录制时保留候选。无 delta 的 VCS FSDB 与 Verilator 5.054 的 VCD 在 14 ns 均只保留最终接收值 `1111`。
- [x] **原版对照。** Verdi Temporal Flow 的 14 ns 活动扇入列出覆盖第 0 位的捕获时钟，并标记 `a_q[1]`。单次写入的关联用原生 VCS FSDB 序号和 RTL 位置验证。
- [ ] **剩余覆盖。** 整向量查询仍保留局部写入候选。动态位选、多维 packed 目标和同值写回本身的提交仍需验收。

夹具为 `test/fixtures/trace/clock_partial_capture_writes_tb.sv`。类型检查、构建和 117 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-partial-vector-writes-970` 的 `vcs/native.csv`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 971

- [x] **稳定下标的动态部分写入。** 14 ns 的 VCS FSDB 中，`write_bit=0`、`write_pair=2` 在整个 tick 内稳定。Workbench 用 RTL 目标范围求值器计算 `sampled_q[write_bit]` 和 `sampled_q[write_pair +: 2]` 的实际覆盖位。第 0 位第 2 次变化追到 `capture_b`，第 2 位第 1 次变化追到 `capture_neighbor`。VNC 验证第 0 位的 FSDB 序号 `19→21` 和第 15 行动态位选写入。
- [x] **同一 tick 内下标变化。** 20 ns 的原生录波中 `write_bit` 依次变为 1、0，接收第 0 位变为 0。Workbench 保留写入候选。仅开毛刺录制时，14 ns 的逐位查询也保留候选。无 delta 的 VCS 和 Verilator 5.054 在 14 ns 保留 `1111`，20 ns 保留 `0111`。
- [x] **Verdi 对照。** 14 ns 的 Temporal Flow 活动扇入列出 `capture_a`、`capture_b`、`capture_neighbor` 和 `capture_constant`，接收低位标记在 4 ns。各次写入的逐位关联由原生 VCS FSDB 验证。
- [ ] **剩余覆盖。** 当前动态归因要求目标下标在所查 tick 内可确定。变化中的下标、多维 packed 写入及同值写回的实际提交仍待验收。

夹具为 `test/fixtures/trace/clock_dynamic_capture_writes_tb.sv`。类型检查、构建和 121 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-dynamic-target-971` 的 `vcs/native.csv`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 972

- [x] **同一 tick 内变化的目标下标。** VCS 原生 FSDB 在 20 ns 记录 `write_extra` 先改为 2，`capture_extra` 随后只可能写第 2 位。Workbench 对第 0 位查询排除该边沿，并将可见变化关联到 `capture_b`，全局序号为 `7→9`。只有一次逐位变化时，自动和显式序号查询均可确认写入。VNC 验证结果跳到第 15 行动态位选。
- [x] **保留不确定的写入。** 24 ns 的 `write_extra` 在 `capture_extra` 边沿后变化，无法从录波唯一排除该边沿，Workbench 保留候选。仅开毛刺录制时，20 ns 的查询也保留候选。无 delta 的 VCS 和 Verilator 5.054 均将 20 ns 的接收向量记为 `0111`，24 ns 记为 `1111`。
- [x] **Verdi 对照。** Verdi Temporal Flow 的 `sampled_q#20.000` 活动扇入在 20 ns 标记第 0 位，并列出候选捕获时钟。单次写入的下标及触发顺序用原生 VCS FSDB 验证。
- [ ] **剩余覆盖。** 同 tick 的下标读数或写入条件仍不确定时保留可能来源。多维 packed 写入、同值写回的实际提交仍待验收。

夹具为 `test/fixtures/trace/clock_ordered_capture_targets_tb.sv`。类型检查、构建和 125 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-ordered-target-972` 的 `vcs/native.csv`、`vcs/verified.jsonl`、`{no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 973

- [x] **多维 packed 写入。** VS Code 可输入外层到内层的 HDL 坐标，MCP 支持 `observation.coordinates`。VCS 原生 FSDB 将 `sampled_q[0:1][3:2]` 录为两条行记录。Workbench 用目标坐标和原生事件序号，将 `[0][3]` 的三次变化分别追到整行写入、动态位写入和常量位写入。`[1][3]` 则追到相邻行自己的写入。
- [x] **桌面和仿真器对照。** VNC 验证输入 `0,3` 并选择第 2 次变化后，显示 FSDB 序号 `21→23` 并跳到第 15 行。仅开毛刺录制时保留写入候选。VCS 关闭 delta 后和 Verilator 5.054 在 14 ns 均只保留该位的最终值。
- [x] **Verdi 对照。** Verdi Temporal Flow 的 14 ns 活动扇入列出覆盖该位的三个捕获时钟，接收位标记在 4 ns。各次写入以原生 VCS FSDB 的事件序号复验。
- [ ] **剩余覆盖。** 结果标题显示 HDL 坐标，路径末端仍显示扁平位号。跨记录的同值提交和动态多维切片仍待进一步验收。

夹具为 `test/fixtures/trace/clock_packed_capture_rows_tb.sv`。类型检查、构建和 129 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-packed-target-973` 的 `vcs/native.csv`、`{vcs,no-sequence,no-delta,verilator}/report.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 974

- [x] **桌面查看同值写回。** 新增使用执行记录检查游标处跨时钟域路径的命令。VNC 打开与 VCS FSDB 匹配的执行记录，在 45 ns 显示求值序号 16 和提交序号 17，并跳到第 20 行的 `capture_q <= left_q`。MCP 对 45 ns 和 46 ns 查询返回同一提交及源码位置。
- [x] **多维 packed 坐标显示。** MCP 路径节点保留 HDL 坐标。VNC 验证第 2 次写入的描述和路径末端均显示 `sampled_q[0][3]`，并可跳到动态位写入。
- [x] **原版对照。** Verdi Temporal Flow 查询 45 ns 后保存的波形游标在 35 ns，该次 Tcl 导出未展开活动扇入。45 ns 的同值写入由与 FSDB 匹配的 VCS 执行记录确认。
- [ ] **剩余覆盖。** 同 tick 内多个同值提交的交互选择及其他执行记录布局仍待核对。

类型检查、构建和 129 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-recorded-write-974` 的 `verified.jsonl`、`desktop/verified-bit-0.json`、`packed/verified-bit-0.json`、`verdi/oracle.log`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 975

- [x] **选择同 tick 内的同值提交。** `wave_clock_domains` 的 `observation.recordedWrites` 按执行序号列出可选提交，重查时传入 `observation.commitOrdinal` 和匹配的执行记录。自动查询沿用最后一次提交。14 ns 的两次写回均为 1。提交 6 追到 `capture_a` 和 `left_q`，提交 8 追到 `capture_b` 和 `right_q`。15 ns 仍可选择 14 ns 的提交。错误序号、超出该观察点的提交，以及同时指定录波变化序号的请求均报错。
- [x] **VS Code 和仿真器对照。** VNC 实测两条提交分别跳到第 12、13 行。VCS 原始和插探针的 FSDB 在六条 RTL 信号上有相同的逐信号值历史，接收值最后一次变化在 4 ns。Verilator 5.054 的 VCD 同样在 4 ns 录得后续保持的值。Verdi Temporal Flow 的 14 ns 活动扇入同时列出两个捕获时钟和两个数据源，导出的接收游标在 4 ns。14 ns 的逐次提交以 VCS 执行探针为证据。
- [ ] **剩余覆盖。** 多条赋值落在同一 NBA 调度阶段的对照中，探针记录两次求值、一次未观测赋值和一次确认提交。当前选择器只列出有提交证据的写入。同 tick 内可见变化与同值提交混合的选择，以及带多个触发输入的写入时钟归因仍待验收。

夹具为 `test/fixtures/trace/clock_recorded_writes_tb.sv`。用其原始 KDB 对 `capture_q` 生成带操作数的执行映射，使用 `generate-vcs-nba` 构建探针并覆盖两个写入进程。封存执行记录后，将 `WAVE_TEST_VCS_CLOCK_RECORDED_WRITES` 指向含 `run.waveproj` 和 `sealed.jsonl` 的录制目录。类型检查、构建和 130 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-recorded-writes-975-NSR2kl` 的 `recording/verified.jsonl`、`recording/raw.jsonl`、`coalesced/recording/raw.jsonl`、`waveform-equivalence.log`、`desktop/verified.json`、`verilator/responses.jsonl`、`verdi/signals.rc` 和 `focused.log`。

### 长期对齐批次 976

- [x] **同一 tick 内选择可见变化和同值写回。** MCP 和 VS Code 在执行记录与波形一致时，把两类提交按执行序号列在同一处。14 ns 的提交 9 写出可见的 0，提交 11 保持 0。24 ns 的提交 14 保持 0，提交 17 写出可见的 1。自动查询选最后一次提交，显式变化序号仍可直接查录波中的变化。15 ns 和 25 ns 查询也能选择上一 tick 的写入。
- [x] **桌面对照。** VNC 在 14 ns 和 24 ns 分别选择了两类提交，两次左路写入跳到第 13 行，两次右路写入跳到第 14 行。VCS 原始与插探针的 FSDB 在六条相关 RTL 信号上的值历史一致。Verilator 5.054 VCD 在 4、14、24 ns 记录相同的接收值变化。Verdi Temporal Flow 在 14、24 ns 的活动扇入均列出两个捕获时钟和两个数据源。逐次提交以匹配的 VCS 执行记录验证。
- [ ] **剩余覆盖。** 混合提交当前要求完整的目标写入及回调记录，并需要可读的槽前值和一致的槽内历史。带多个触发输入的写入时钟归因、记录缺失时的回放以及不同打包布局仍需核对。

夹具为 `test/fixtures/trace/clock_mixed_recorded_writes_tb.sv`，使用批次 975 的探针生成方法覆盖两个 `capture_q` 写入进程。将 `WAVE_TEST_VCS_CLOCK_MIXED_RECORDED_WRITES` 指向含 `run.waveproj` 和 `sealed.jsonl` 的录制目录。类型检查、构建和 131 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。证据见 `/tmp/ww-cdc-mixed-writes-976-2XibVe` 的 `recording/responses.jsonl`、`waveform-equivalence.log`、`desktop/verified.json`、`desktop-24/verified.json`、`verdi/signals-{14,24}.rc`、`verilator/compare-responses.jsonl` 和 `focused.log`。

### 长期对齐批次 977

- [x] **带异步复位的捕获归因。** MCP 和 VS Code 使用与波形匹配的触发回调及赋值求值序号。14 ns 的提交 10 追到捕获时钟上升沿回调 7。24 ns 的提交 18 在求值 16 之后才出现复位下降沿回调 17，因此归到捕获时钟上升沿回调 15。44 ns 的提交 36 唯一匹配复位下降沿回调 33，结果显示复位触发并保留复位赋值的源码位置。
- [x] **保留无法唯一归因的边沿。** 34 ns 的时钟与复位边沿均先于同一次求值，输出保留两个有序候选。移除回调采集后的独立 VCS 录制仍返回波形候选。VNC 在 24 ns 验证了回调 15 和后续复位写入的候选提示，分别跳到第 15、14 行。
- [x] **两种仿真器及 Verdi 对照。** VCS 原始与插探针的 FSDB 在七条相关 RTL 信号上的单路值历史一致，接收值在 4 ns 后保持为 1。Verilator 5.054 VCD 也记录该保持值。Verdi Temporal Flow 的 24、34、44 ns 活动扇入均列出两个捕获时钟和复位信号。逐次触发的顺序以 VCS 执行回调验证。
- [ ] **剩余覆盖。** 当同一进程在同一 tick 内重复执行时，现有逻辑保留求值前所有符合的边沿。按单次进程激活进一步缩小范围，以及带等待和更复杂触发条件的归因仍待核对。

夹具为 `test/fixtures/trace/clock_recorded_triggers_tb.sv`，探针覆盖三个赋值点所属的两个写入进程。完整录制监视目标、左右源、两个捕获时钟和复位，另用相同二进制录制仅监视目标和数据源的对照。将 `WAVE_TEST_VCS_CLOCK_RECORDED_TRIGGERS` 指向同时包含 `recording` 和 `no-trigger-log` 的目录。证据见 `/tmp/ww-cdc-triggers-977-FFLeKf` 的 `recording/responses.jsonl`、`no-trigger-log/responses.jsonl`、`desktop/verified.json`、`waveform-equivalence.log`、`verdi/signals-{24,34,44}.rc` 和 `verilator/responses.jsonl`。

类型检查、构建和 132 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-triggers-977-FFLeKf/focused.log`。

### 长期对齐批次 978

- [x] **按进程入口区分同 tick 的重复激活。** VCS 执行映射的 `captureProcessEntries` 为可识别的边沿过程块生成入口探针。CDC 查询用同一进程的相邻入口限定触发回调。24 ns 的提交 22 对应时钟回调 18 和入口 19，提交 25 对应复位回调 21 和入口 23。25 ns 查询也能选中此前的复位写入。14 ns 的两个独立进程各保留自己的回调和入口。
- [x] **同一次激活中的竞争边沿。** 34 ns 的时钟回调 28 和复位回调 29 都先于同一入口 30。Workbench 保留两条候选。VNC 在 24 ns 验证了两条精确触发提示、进程入口序号和对应的 RTL 跳转。
- [x] **原版和仿真器对照。** VCS 原始与插探针 FSDB 在七条相关 RTL 信号上的逐信号历史一致，接收值从 4 ns 保持为 1。Verilator 5.054 VCD 也记录该保持值。Verdi Temporal Flow 在 24、34 ns 的活动扇入列出捕获时钟和复位。进程入口及其前后的触发顺序由 VCS 探针和信号回调共同验证。
- [ ] **剩余覆盖。** 入口探针目前覆盖以普通 `begin` 块包围的简单边沿过程，且块首语句可安全插入探针。单语句过程、并行分支、复杂触发和跨等待的激活归因仍待验收。

夹具为 `test/fixtures/trace/clock_recorded_process_tb.sv`。生成执行映射时启用 `captureProcessEntries`，其余步骤同批次 977 的完整录制。将 `WAVE_TEST_VCS_CLOCK_RECORDED_PROCESSES` 指向同时包含 `base` 和 `recording` 的目录。证据见 `/tmp/ww-cdc-process-978-ojY7HR` 的 `base/maps.json`、`recording/raw.jsonl`、`recording/responses.jsonl`、`desktop/verified.json`、`waveform-equivalence.log`、`verdi/signals-{24,34}.rc` 和 `verilator/responses.jsonl`。

类型检查、构建和 133 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-process-978-ojY7HR/focused.log`。

### 长期对齐批次 979

- [x] **追踪跨 tick 的等待。** 20 ns 的提交 17 来自 12 ns 的 `capture_a` 上升沿回调 9 和进程入口 10，并由 20 ns 的 `ready` 回调 14 恢复。15 ns 的额外时钟和复位边沿发生在等待期间。20 ns 的提交 20 属于另一捕获进程，并有独立的入口和时钟回调。4 ns 的可见写入也能查看入口，且当时无需等待条件变化。21 ns 查询仍可查看此前的提交 17。
- [x] **桌面与仿真器对照。** VNC 核对两条提交、等待恢复提示及第 17、21 行的源码跳转。VCS 原始和探针 FSDB 在八条相关信号上的逐信号值历史一致。Verilator 5.054 VCD 在本例同样于 4 ns 写入 1 并保持。原版 Verdi Temporal Flow 对 12、20 ns 的导出游标在 4 ns，活动扇入未展开。跨 tick 调度结论由 VCS 回调与入口实录核对。
- [ ] **剩余覆盖。** 跨 tick 的启动边沿需要可核验的进程入口、触发信号历史及对应的等待记录。并行分支、非 `wait` 式暂停和更复杂的事件控制仍待核对。

夹具为 `test/fixtures/trace/clock_recorded_wait_tb.sv`。生成探针时同时启用 `captureProcessEntries`、`captureGuardEntry` 和 `captureOperands`，并监视 `ready` 及两个捕获时钟。将 `WAVE_TEST_VCS_CLOCK_RECORDED_WAIT` 指向含 `run.waveproj` 和 `sealed.jsonl` 的录制目录。证据见 `/tmp/ww-cdc-wait-979-DNDT2r` 的 `recording/raw.jsonl`、`recording/responses.jsonl`、`desktop/verified.json`、`waveform-equivalence.log`、`verilator/responses.jsonl` 和 `verdi/oracle.log`。

类型检查、构建和 138 项定向回归通过，无跳过，含已有 VCS 等待用例、OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-wait-979-DNDT2r/focused.log`。

### 长期对齐批次 980

- [x] **单语句边沿过程入口。** VCS 的 `captureProcessEntries` 可在 `always @(...) q <= d;` 及以 `if/else` 为过程体的 RTL 上生成入口探针。生成器按原始过程范围包住完整语句，保留 `else` 归属和原始赋值位置。14 ns 的直接赋值记录入口 13，24 ns 的时钟与复位写回分别记录入口 19、23。34 ns 的两条边沿仍归在同一次入口之前。
- [x] **带标签且首条语句为等待的块。** 原有 `standalone_wait_tb` 加探针后在 5 ns 记录入口并于 10 ns 写入。原始与插探针的 VCD 在 `clk`、`ready`、`d`、`q` 上逐信号历史一致。
- [x] **桌面与原版对照。** VNC 确认提交 22、25 分别跳到原始 RTL 第 15、14 行。插探针的 VCS FSDB 与批次 977 的原始 FSDB 在七条相关信号上的值历史一致，因此本次原版 Verdi 与 Verilator 对照沿用同一原始夹具的录波。逐次入口和回调由本轮 VCS 实录验证。
- [ ] **剩余覆盖。** 入口生成仍要求可识别的简单边沿过程和安全插入位置。块首局部声明、并行分支及复杂事件控制待核对。

`WAVE_TEST_VCS_SINGLE_CLOCK_PROCESS` 指向同时包含 `base` 和 `recording` 的目录。证据见 `/tmp/ww-cdc-single-process-980-k0jOL8` 的 `base/maps.json`、`recording/raw.jsonl`、`recording/responses.jsonl`、`labeled/raw.jsonl`、`desktop/verified.json` 和 `waveform-equivalence.log`。原版与 Verilator 对照见 `/tmp/ww-cdc-triggers-977-FFLeKf` 的 `verdi/signals-{24,34,44}.rc` 和 `verilator/responses.jsonl`。

类型检查、构建和脚本语法检查通过。集中回归 138 项通过，新用例首次读取 `wave_open` 响应时发生测试代码错误。修正后单独复跑通过，共 139 项获得通过结果。证据见 `/tmp/ww-cdc-single-process-980-k0jOL8/focused.log` 和 `/tmp/ww-cdc-single-process-980-k0jOL8/recheck.log`。

### 长期对齐批次 981

- [x] **局部声明和下标赋值。** VCS 入口探针放在命名块的两条自动局部声明之后和首条下标赋值之前。块外的单条 `capture_q[0]` 赋值也可生成入口探针。VNC 验证目标第 0 位的提交 25 和 28 分别跳到第 21、20 行。
- [x] **组合事件和双边沿。** 带括号组合的时钟加异步复位由原始 KDB 映射到各自的触发端。14 ns 与 15 ns 的 `edge (capture_b)` 过程分别显示上升沿回调 11 和下降沿回调 17，并保留相同的双边沿时钟域。24 ns 的时钟和复位各有独立入口。34 ns 的两个边沿仍是同一入口的候选。
- [x] **仿真器对照。** 原始与探针版 VCS FSDB 对照包含局部初始化驱动的 `debug_q`。Verilator 5.054 拒绝事件列表外层的额外分组括号。移去该分组的对照副本可以运行。Verdi Temporal Flow 的 15、24、34 ns 对照导出游标在 4 ns，活动扇入未展开。具体边沿与入口序号由 VCS 实录确定。
- [ ] **剩余覆盖。** 块首声明目前覆盖内建整型及打包类型。用户自定义类型声明、带 `iff` 的事件与并行分支的归因仍待核查。

夹具为 `test/fixtures/trace/clock_declared_process_tb.sv`。`WAVE_TEST_VCS_DECLARED_CLOCK_PROCESS` 指向同时包含 `base` 与 `recording` 的目录。证据见 `/tmp/ww-cdc-declared-process-981-qqWmdy` 的 `base/maps.json`、`recording/responses.jsonl`、`desktop/verified.json`、`waveform-equivalence.log`、`verilator/{compile.log,trace.vcd}` 和 `verdi/oracle.log`。

类型检查、构建和 140 项定向回归通过，无跳过，含已有 VCS 等待用例、OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-declared-process-981-qqWmdy/focused.log`。

### 长期对齐批次 982

- [x] **按触发边沿求值 `iff`。** VIDE 将可解析的 `iff` 条件绑定到各自的边沿。Workbench 用与波形匹配的回调在边沿处求值 `enable && !hold`，并保留独立的异步复位边沿。24 ns 的提交 22 来自使能的时钟回调 18。34 ns 的 `hold` 回调 28 先于时钟回调 29，提交 34 因此唯一匹配复位回调 30。
- [x] **桌面和仿真对照。** VNC 核对 34 ns 的复位和另一个捕获时钟各自的提交与 RTL 跳转。VCS 原始与插探针 FSDB 的九条相关信号历史一致。Verilator 5.054 可运行同一夹具，接收值在 4 ns 后保持。Verdi Temporal Flow 成功导出 24、34 ns 的活动扇入，逐次 `iff` 求值与入口匹配以 VCS 回调验证。
- [ ] **剩余覆盖。** 条件需要 VIDE 能解析表达式，并且执行记录覆盖所需的条件信号。无法匹配时沿用波形候选或保留未确认。更复杂的事件表达式、外部函数和并行调度仍待核查。

`WAVE_TEST_VCS_QUALIFIED_CLOCK_PROCESS` 指向同时包含 `base`、`recording` 的目录。证据见 `/tmp/ww-cdc-iff-982-hIY6EJ` 的 `base/map-responses.jsonl`、`recording/raw.jsonl`、`recording/responses.jsonl`、`desktop/verified.json`、`waveform-equivalence.log` 和 `verdi/signals-{24,34}.rc`。

VIDE Release 构建、Workbench 类型检查和构建通过。141 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-iff-982-hIY6EJ/focused.log`。

### 长期对齐批次 983

- [x] **条件信号缺少执行回调时的归因。** Workbench 先将执行回调与完整的逐时钟 FSDB 变化匹配，再用可核验的全局变化序号读取 `iff` 条件。24 ns 的序号 2 显示时钟使能。34 ns 的序号 3 显示时钟被屏蔽，此次写入唯一匹配复位下降沿。VNC 核对了屏蔽提示和 RTL 跳转。
- [x] **没有全局序号的对照。** 只录毛刺的 FSDB 与有序 FSDB 来自同一 VCS 二进制，执行记录均未监视两个条件信号。34 ns 条件在槽内变化，缺少全局序号时保留时钟与复位两个波形候选。夹具的 Verdi 和 Verilator 对照沿用批次 982 的同一原始 RTL。
- [ ] **剩余覆盖。** 当前回退仍需要执行记录中的时钟及写入回调，才能确认逐次提交。信号历史截断、序号冲突或条件无法求值时仍保留不确定性。仅凭波形将多次捕获与写回逐一匹配需进一步验收。

`WAVE_TEST_VCS_QUALIFIED_CLOCK_WAVEFORM` 指向包含 `sequence`、`no-sequence` 的目录。证据见 `/tmp/ww-cdc-iff-fsdb-983-0wnh4c` 的两份 `sim.log`、两份 `responses.jsonl` 和 `desktop/verified.json`。原版与 Verilator 对照见 `/tmp/ww-cdc-iff-982-hIY6EJ` 的 `verdi/signals-{24,34}.rc` 与 `verilator/trace.vcd`。

类型检查、构建和 142 项定向回归通过，无跳过，涵盖 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-iff-fsdb-983-0wnh4c/focused.log`。

### 长期对齐批次 984

- [x] **只用 FSDB 归因可见写回。** 14 ns 的两次写回依次为 `11` 和 `10`，全局序号分别为 `5→7` 和 `9→11`，对应 `capture_a` 和 `capture_b`。第三个时钟在序号 3 到达时 `iff` 为假。条件随后恢复为真，仍可根据序号排除已经被屏蔽的边沿。VNC 核对了第二次写回及源码跳转。
- [x] **原版及仿真器对照。** 只录毛刺的 VCS FSDB 同样保留两个接收值，归因仍有多个候选。Verdi Temporal Flow 在 14 ns 的活动扇入列出三个时钟和数据源。Verilator 对照夹具用相邻 tick 替代 VCS 的槽内调度，同 tick 的精确归因依据 VCS FSDB。
- [ ] **剩余覆盖。** 仅凭录波的确认适用于能唯一匹配的可见写回，同值写回仍依赖执行记录。带多个边沿的同一过程及复杂调度还需补齐。

`WAVE_TEST_VCS_CLOCK_QUALIFIED_WAVE_ONLY` 指向含 `sequence` 和 `no-sequence` 的目录。证据见 `/tmp/ww-cdc-iff-wave-only-984-hrIJ1H` 的两份 `responses.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals.rc` 与 `verilator/trace.vcd`。

类型检查和构建通过。集中回归中有 32 项遇到构建重写 `dist` 时的模块缺失，构建结束后复跑全部通过。本批 143 项均有通过结果，含 OpenTitan/Nova 和三项优先缺陷。见 `/tmp/ww-cdc-iff-wave-only-984-hrIJ1H/focused.log` 与 `/tmp/ww-cdc-iff-wave-only-984-hrIJ1H/recheck.log`。

### 长期对齐批次 985

- [x] **同一过程的时钟与异步复位归因。** 从有序 FSDB 恢复 14 ns 同一 tick 的 `11 → 01 → 10` 三次可见写回。`capture_a` 上升沿、`reset_n` 下降沿和 `capture_b` 上升沿分别匹配序号 `2→4`、`6→8`、`10→12`。VNC 选择第二次变化，显示复位边沿与 FSDB 序号，并跳到复位赋值第 13 行。
- [x] **录波对照。** 24 ns 的时钟和复位在一次可见写回前到达，保留归因不确定性。同一 VCS 二进制只录毛刺的 FSDB 保留全部可见写回，缺少全局序号时不确认具体边沿。Verdi T-2022.06-SP2 成功导出两个时点的 Temporal Flow 活动扇入，含涉及时钟与复位。逐次写回的序号来自 VCS。Verilator 5.054 在 14、15、16 ns 三个相邻 tick 录得相同的值序列。
- [ ] **剩余覆盖。** 仅凭录波确认归因要求完整的有序历史和唯一匹配。更复杂的分支、同槽竞争和同值写回仍需要额外执行证据。

夹具为 `test/fixtures/trace/clock_async_waveform_tb.sv`。`WAVE_TEST_VCS_CLOCK_ASYNC_WAVE_ONLY` 指向含 `sequence` 和 `no-sequence` 的目录。MCP 响应、VNC、Verdi 和 Verilator 证据见 `/tmp/ww-cdc-async-wave-only-985-nMJowj` 的 `{sequence,no-sequence}/responses.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals-{14,24}.rc` 与 `verilator/trace.vcd`。

类型检查、构建和 144 项定向回归通过，无跳过，涵盖 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-async-wave-only-985-nMJowj/focused.log`。

### 长期对齐批次 986

- [x] **四态边沿与同 tick 写回。** CDC 归因复用 RTL Trace 的四态边沿判定。VCS 在 14 ns 记录五次 `sampled_q` 写回，依次追到 `capture_a` 的 `0→X`、`Z→1`，`reset_n` 的 `1→X`、`X→0`，以及 `capture_b` 的 `0→1`。`X→Z` 未产生额外捕获。双边沿过程还将 `1→Z` 匹配到下降沿写回。
- [x] **异步复位分支。** 静态 CDC 识别与一位常量比较的复位条件，保留数据时钟域。本例 `reset_n === 1'b0` 在 `1→X` 的复位边沿走数据分支，在 `X→0` 时走复位赋值。VNC 选中第四次变化，显示 FSDB 序号 `29→31` 并跳到 RTL 第 15 行。
- [x] **原版及仿真器对照。** 本机 Verdi Command Reference 的 Temporal Flow View → Trace Glitch 章节给出槽内毛刺的采集选项。使用同一 VCS FSDB 在 Verdi 导出 14 ns 活动扇入，包含两个捕获时钟和复位。逐次写回序号由 VCS FSDB 验证。去掉全局序号时，多信号归因保留不确定性，单一双边沿时钟仍可按各自完整变化计数匹配。Verilator 5.054 运行同一夹具时在 14 ns 的首次 `0→X` 等待处结束，VCD 未记录该边沿。
- [ ] **剩余覆盖。** 多条可触发边沿与同一次可见写回无法唯一配对时仍需执行证据。复杂事件表达式和同值写回沿用既有能力限制。

夹具为 `test/fixtures/trace/clock_four_state_waveform_tb.sv`。`WAVE_TEST_VCS_CLOCK_FOUR_STATE_WAVE` 指向含 `sequence` 和 `no-sequence` 的目录。证据见 `/tmp/ww-cdc-four-state-986-LuIqXs` 的 `{sequence,no-sequence}/responses.jsonl`、`sequence/sim.log`、`desktop/verified-bit-0.json`、`verdi/signals-14.rc` 和 `verilator/{sim.log,trace.vcd}`。

类型检查、构建和 145 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。集中回归见 `/tmp/ww-cdc-four-state-986-LuIqXs/focused.log`。

### 长期对齐批次 987

- [x] **前次归因不唯一时定位后续写回。** 对同一过程中互斥的直接非阻塞赋值，用 FSDB 序号、分支条件和可确定的整向量右值建立边沿与写回的候选关系。一条边沿最多分配给一次可见写回。选中的写回只有在所有可行分配中都指向同一个边沿和赋值时才显示确认结果。
- [x] **VCS 与桌面对照。** 14 ns 的三个可见值为 `01 → 10 → 11`。第一次的时钟与复位边沿均在写回前到达。旧版三次均保留候选。本轮第二次匹配 `capture_b` 上升沿，FSDB 序号 `7→9`，连接到 `right_q`。整向量与第 0 位查询一致，VNC 跳到 RTL 第 15 行。第一次和第三次仍保留候选。只录毛刺的 FSDB 保留三个值，三次均未确认边沿。
- [x] **原版与 Verilator 对照。** Verdi Temporal Flow 导出的 14 ns 活动扇入包含两个时钟、复位和两路数据，逐次配对以有序 VCS FSDB 为证据。Verilator 5.054 夹具用整数时间步替代槽内等待，在 15、16、18 ns 依次得到同样的值。
- [ ] **剩余覆盖。** 右值未知或在可能求值的区间内变化时仍保留该候选。组合事件存在未解析部分、同值提交、复杂的过程内调度及无法唯一匹配的写回仍需执行记录。

夹具为 `test/fixtures/trace/clock_capture_matching_tb.sv`。`WAVE_TEST_VCS_CLOCK_CAPTURE_MATCHING` 指向含 `sequence` 和 `no-sequence` 的目录。证据见 `/tmp/ww-cdc-capture-matching-987-JUVDIu` 的 `sequence/before.jsonl`、`{sequence,no-sequence}/responses.jsonl`、`desktop/verified-bit-0.json`、`verdi/signals-14.rc` 和 `verilator/trace.vcd`。

类型检查、构建和 146 项定向回归通过，无跳过，含 OpenTitan/Nova 和三项优先缺陷。边沿分配的唯一性判定与最多四次写回、四条边沿的 74,954 组穷举结果一致。见 `/tmp/ww-cdc-capture-matching-987-JUVDIu/focused.log` 与 `/tmp/ww-cdc-capture-matching-987-JUVDIu/matching-enumeration.log`。

### 长期对齐批次 988

- [x] **回归根因定位关联新增和移除的 RTL。** 对照本机《Regression Debug Automation User Guide》第 70 页的失败波形和设计变更工作流。基准与待测源码树均可访问时，报告将只存在于一侧的源码关联到该侧已追踪的驱动或条件。两个 VCS 构建将 `revision_logic` 从 `rtl/legacy_logic.sv` 替换为 `rtl/new_logic.sv`。种子 1 和 42 均在 2 ns 出现 `10 ↔ 01`，3 ns 的断言失败归为一组。两份记录都关联到这两个文件。旧版对相同源码位置返回 `sourceOrGitUnavailable`。
- [x] **桌面和仿真器对照。** VNC 从失败条目的 *Open traced RTL changes* 分别直接打开两侧文件的第 2 行。Verilator 5.054 的基准运行到 6 ns 正常结束，待测在 3 ns 报同一断言失败。Verdi Temporal Flow 从两份 VCS FSDB 导出 2 ns 的信号视图。原生 DUTRCA 在校验配置时因缺少 `VERDI-APEX-RT` 许可停止。
- [ ] **剩余覆盖。** 报告以当前提供的源码树为依据，断链或不可用目录保留证据缺口。文件移动仍表现为移除与新增两条，尚未验证原生 DUTRCA 的改名归并和排名。

验收证据位于 `/tmp/ww-regression-added-rtl-988-XRBlor`，见 `regression.json`、`reference/rtl/`、`candidate/rtl/`、`baseline.json`、`reports.jsonl`、`desktop/verified.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和两侧的 `verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 105 项通过、497 项按夹具配置跳过，含 OpenTitan 双种子根因归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-added-rtl-988-XRBlor/regression.log`。

### 长期对齐批次 989

- [x] **同仓库工作树的 RTL 移动与编辑。** 回归使用两个 Git HEAD 的改名证据，核对当前两侧路径，再比较实际文件内容。真实 VCS 双种子用例将 `rtl/legacy_logic.sv` 移到 `rtl/new_logic.sv` 并修改赋值。Git 报告 68% 相似度，Workbench 将两笔失败关联到同一处 RTL 修改，VNC 从失败条目打开左右两侧并定位第 2 行。
- [x] **纯移动和单侧追踪。** 无内容变化的移动保留路径对应关系。有一侧追踪证据时可复用 Git 对应关系。当前工作树重新创建旧文件后，保留相应的新增文件判断。
- [x] **原版与仿真器对照。** Verilator 5.054 在待测侧于 3 ns 复现断言失败，基准在 6 ns 正常结束。原版 Verdi 导出了两边 2 ns 的 Temporal Flow 活动扇入。原生 DUTRCA 校验配置时未能签出 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 当前自动配对需要同一 Git 仓库下可读的提交级改名记录。独立仓库、未提交的移动以及 Git 无法检出的改名仍保留两侧各自的文件证据。原生 DUTRCA 的归并和排名仍待对照。

验收证据在 `/tmp/ww-regression-rtl-renames-989-iJWTHO`，见 `reports.jsonl`、`desktop/verified.json`、`verdi/oracle.log`、`native-rda/oracle.log` 及两侧 `verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 106 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子根因归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-rtl-renames-989-iJWTHO/regression.log`。

### 长期对齐批次 990

- [x] **独立归档的源码对应关系。** 每次候选运行可声明 `sourceFilePairs`。两个独立的 VCS 候选归档分别记录 `tb.sv` 和 `relocated_tb.sv` 第 7 行的同一断言失败。原先为两个失败组，声明路径后合为一组，原始路径仍可打开。两个候选分别修改了 `new_logic.sv` 和 `relocated_logic.sv`，根因汇总将共同改动归到基准 `legacy_logic.sv`，保留各次运行的真实候选路径。
- [x] **桌面及仿真器对照。** VNC 从 `candidate-b` 的失败记录打开 `legacy_logic.sv` 和 `relocated_logic.sv` 对照，定位第 2 行。Verilator 5.054 在 3 ns 复现断言失败，Verdi 导出基准和候选的 2 ns Temporal Flow。原生 DUTRCA 许可仍未能签出。
- [ ] **剩余覆盖。** 显式路径对应后的失败组仍按日志中的源码行号匹配。文件内行号偏移的归类和原生 DUTRCA 排名仍待对照。

验收证据在 `/tmp/ww-regression-source-pairs-990-YsfNmF`，见 `regression.json`、`listing.jsonl`、`reports.jsonl`、`desktop/verified.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和两侧 `verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 107 项通过，497 项按夹具配置跳过，覆盖 OpenTitan 双种子根因归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-source-pairs-990-YsfNmF/regression.log`。

### 长期对齐批次 991

- [x] **配对源码的行号归组。** 对 `sourceFilePairs` 声明的文件，使用源码文本差异将候选侧未改动的行映射到基准侧。真实 VCS 候选分别在 `tb.sv:7` 和插入两行注释后的 `relocated_tb.sv:9` 报同一断言失败。现归为一个组，组内的共同 RTL 修改仍有两次运行支持。编辑区和超出文件的行保留候选位置。定向回归覆盖插入、删除、替换，以及分页保留原始行号。
- [x] **桌面及仿真器对照。** VNC 从候选失败跳到 `relocated_tb.sv` 第 9 行，RTL 修改仍打开两侧文件的第 2 行。Verilator 5.054 在 3 ns 复现第 9 行断言失败。Verdi 导出两侧 2 ns 的 Temporal Flow，原生 DUTRCA 校验阶段仍未能签出 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 自动行号映射适用于已明确配对且可读取的源码。修改后语义等价的断言搬移仍需更强的对应证据。

验收证据在 `/tmp/ww-regression-source-lines-991-4DxdCC`，见 `listing.jsonl`、`group.jsonl`、`desktop/source.json`、`desktop/verified.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和 `candidate-b/verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 108 项通过，497 项按夹具配置跳过，覆盖 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-source-lines-991-4DxdCC/regression.log`。

### 长期对齐批次 992

- [x] **相同相对路径的源码行号对齐。** 从 `referenceSourceRoot` 查找基准文件后，将候选未改动行映射到基准位置。真实 VCS 两次候选均报 `rtl/tb.sv`，分别在第 7 行和插入注释后的第 9 行。原先有两个失败组，本批合为同一组。两次运行的共同 RTL 修改仍可追踪。基准文件不可读时沿用按日志位置归组。
- [x] **桌面及仿真器对照。** VNC 从候选失败定位原始第 9 行。Verilator 5.054 在 3 ns 复现该断言，Verdi 导出两侧 2 ns 的 Temporal Flow。原生 DUTRCA 仍缺少 `VERDI-APEX-RT` 许可证。
- [ ] **剩余覆盖。** 行对齐仍依赖已知基准源码及未改动的文本。改写后语义等价的断言仍需要可核验的语义对应关系。

验收证据在 `/tmp/ww-regression-same-path-lines-992-d0zl7p`，见 `before.jsonl`、`after.jsonl`、`group.jsonl`、`desktop/source.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和 `candidate-b/verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 108 项通过，497 项按夹具配置跳过，覆盖 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-same-path-lines-992-d0zl7p/regression.log`。

### 长期对齐批次 993

- [x] **Git 改名自动参与失败归组。** 同仓库工作树的提交级改名会用于确定基准路径，并由当前源码对齐未改动的行。真实 VCS 日志在 `tb.sv:7` 和 `relocated_tb.sv:9` 报同一断言，清单没有 `sourceFilePairs`。Git 报告该文件改名相似度 88%，两个失败组现合为一个。根因汇总仍找到两次运行共同的 RTL 赋值改动。
- [x] **桌面及仿真器对照。** VNC 从候选失败打开 `relocated_tb.sv` 第 9 行，也能打开共同 RTL 改动的两侧源码。Verilator 5.054 在 3 ns 复现同一断言失败。Verdi 导出两侧 2 ns 的 Temporal Flow。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT` 许可。
- [ ] **剩余覆盖。** 自动配对需要可读的 Git 改名记录和当前工作树路径一致。重建旧路径时保留独立记录。未提交或无法由 Git 识别的改名可用显式配对。

验收证据在 `/tmp/ww-regression-git-groups-993-VJPc8Y`，见 `before.jsonl`、`after.jsonl`、`group.jsonl`、`desktop/source.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和 `candidate-b/verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 108 项通过，497 项按夹具配置跳过，覆盖 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-git-groups-993-VJPc8Y/regression.log`。

### 长期对齐批次 994

- [x] **按实际修改内容归组。** 改动区使用基准源码锚点、文本差异和区内行号。三份真实 VCS 日志的断言名称和失败时刻相同。第 7 行和第 8 行的相同断言改动现归为一组，另一份第 7 行的不同改动单独成组。两组的根因报告分别保留两次和一次运行的 RTL 证据。
- [x] **桌面及仿真器对照。** VNC 从组列表的候选源码位置区分两组，并实测分别跳到原始第 8 行和第 7 行。Verilator 5.054 复现候选断言失败，Verdi 导出两侧 2 ns 的 Temporal Flow。原生 DUTRCA 需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 修改区归组依赖可读取的基准和候选源码。语义相同但文本不同的改写仍需可核验的等价证据。

验收证据在 `/tmp/ww-regression-edited-sites-994-RRpjhx`，见 `before.jsonl`、`after.jsonl`、`groups.jsonl`、`desktop/verified.json`、`verdi/oracle.log`、`native-rda/oracle.log` 和 `candidate-c/verilator/sim.log`。

类型检查、构建和空白检查通过。集中回归 109 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-regression-edited-sites-994-RRpjhx/regression.log`。

### 长期对齐批次 995

- [x] **共享事务端点的关系搜索。** 对照本机《Verdi Transaction and Protocol Debug User Guide》的关系导航搜索说明。VCS 录制中的 `Endpoint` 同时通过父子关系、自定义 `cross_link` 与另一分支的 `annotate-to` 可达。旧版因先访问到该端点，搜索 `Annotation · annotate-to` 返回零项。修复后同一标签对每个事务只返回一项，点击关系命中会展开对应分支。搜索支持原始关系名，隐藏关系仍按显示范围过滤。
- [x] **真实录波和桌面对照。** VNC 验证搜索注解后展开 Branch B 并选中 Endpoint，搜索原始 `cross_link` 和事务名称各返回一项。Verdi T-2022.06-SP2 在同一录波打开关系导航器，显示 Origin、两个分支和 Endpoint。Verdi 本轮核对关系图，Workbench 的关系名搜索用 VNC 验收。

证据在 `/tmp/ww-transaction-multi-edge-search-995-AUayum`，见 `multi.sv`、`sim.log`、`desktop/baseline.json`、`desktop/verified.json` 和 `verdi/relation-recheck.png`。

类型检查、构建和空白检查通过。集中回归 110 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。VNC 大录波复验搜索 1,800 项，取消、分页和第二页定位均通过。见 `/tmp/ww-transaction-multi-edge-search-995-AUayum/regression.log` 和 `/tmp/ww-transaction-multi-edge-search-995-AUayum/large/results.json`。

### 长期对齐批次 996

- [x] **高亮搜索命中的关系路径。** 共享端点在 Branch A 的父子关系已展开时，旧版点击 Branch B 的注解结果会高亮 Branch A。真实 VCS FSDB 的 VNC 对照确认现已高亮 Branch B 的 `Annotation · annotate-to`，共享记录的完整详情只展开一次。同一端点通过根节点的自定义关系命中时，定向测试验证选中 Other relations 下的对应条目。
- [x] **复验大录波导航。** 1,800 个结果的 VNC 复验通过取消、分页与第二页定位。本批录波与批次 995 的 Verdi 关系图对照使用同一份 FSDB。

验收证据在 `/tmp/ww-transaction-relation-route-996-LzH4fC`，见 `desktop/baseline.json`、`desktop/verified.json`、`large/results.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-transaction-relation-route-996-LzH4fC/regression.log`。

### 长期对齐批次 997

- [x] **按指定层数展开事务关系。** 按本机《Verdi Transaction and Protocol Debug User Guide》的 Expand Tree by Level 说明增加多层展开。单层和多层展开均从当前可见分支继续，包含 Other relations 中已显示的端点。隐藏关系保留过滤状态，共享端点按事务 ID 去重。
- [x] **真实 VCS 录波及桌面验收。** 根事务经自定义关系连接 Side，后面有三层父子事务。原 Workbench 点击展开一层后仍显示 2 笔。新版本单层展开显示 3 笔，再展开两层显示 5 笔。折叠后隐藏 Other relations，再执行展开只显示根。Verdi 在同一 FSDB 的关系导航器显示 Origin 和 Other Relations 下的 Side。

验收证据见 `/tmp/ww-transaction-expand-levels-997-BxN6zF` 的 `sim.log`、`desktop/baseline.json`、`desktop/verified.json`、`verdi/relation.png` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过，497 项按夹具配置跳过，包含 OpenTitan、Nova 和三项优先缺陷。1,800 个匹配项的桌面复验也通过了取消、分页和定位。见 `/tmp/ww-transaction-expand-levels-997-BxN6zF/regression.log` 与 `/tmp/ww-transaction-expand-levels-997-BxN6zF/large/results.json`。

### 长期对齐批次 998

- [x] **取消并继续展开事务关系。** 多层展开可取消当前读取。面板保留已完成的层，从该位置继续展开。定向测试在下一层读取阻塞时执行取消，验证未完成的层仍折叠，并可重新读取。
- [x] **真实 VCS 录波及桌面验收。** 181 笔事务的长链初始显示 2 笔，取消多层展开后显示 3 笔，再展开一层显示 4 笔。Verdi T-2022.06-SP2 在同一 FSDB 打开了关系导航器。取消和继续由 Workbench 的 VNC 实测验证。

验收证据见 `/tmp/ww-transaction-cancel-expand-998-Lahz6y` 的 `sim.log`、`desktop/verified.json`、`focused-final.log` 与 `verdi/relation-final.png`。

类型检查、构建和空白检查通过。集中回归 110 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-transaction-cancel-expand-998-Lahz6y/regression.log`。

### 长期对齐批次 999

- [x] **复制及关闭事务关系标签页。** 按 Verdi T-2022.06-SP2《Transaction and Protocol Debug User Guide》第 148 页说明，双击当前标签可复制，初始标签保留。复制后可独立展开或折叠关系，关闭后回到相邻标签。
- [x] **从关系命中跳转到事务边界。** 点击开始、结束或选中事务时保留此前命中的关系路径，共享端点仍高亮所选分支。
- [x] **桌面与集中回归。** VCS FSDB 在 Workbench VNC 实测复制、独立折叠、返回原标签和关闭。Verdi 在同结构的 VCS FSDB 上也实测双击复制和关闭，首个标签保留。类型检查、构建和集中回归通过，110 项通过、497 项按夹具配置跳过。覆盖 OpenTitan 双种子归组、Nova 原生 FSDB 及三项优先缺陷。

证据见 `/tmp/ww-transaction-relation-tabs-999-WOqkdq` 的 `final-desktop/verified.json`、`regression.log`、`class-fixture/verdi-final/duplicate-native.png` 和 `class-fixture/verdi-final/close-native.png`。

### 长期对齐批次 1000

- [x] **从事务关系和事务详情定位类声明。** 对照本机《Verdi Transaction and Protocol Debug User Guide》第 150 页，读取原生 FSDB 的文本 `class_name`。复用录制类声明解析，支持构建清单和调用栈源码。不存在、为空或无法读取的属性不会提供跳转操作。VNC 实测含 `trace_class_pkg::endpoint_record` 的 VCS 录波，点击后打开同次构建源码中的声明，第 3 行。
- [ ] **Verdi 原生类跳转对照。** 同一份 FSDB 在 Verdi T-2022.06-SP2 打开关系导航器，右键显示 `Display Class Definition`，本次录制与启动配置下该命令为灰色。手册要求导入设计并激活源码窗。本次已通过 Workbench 桌面操作，原生类跳转仍待用启用该命令的录制和会话核对。

类型检查、构建和关系导航定向测试通过。证据见 `/tmp/ww-transaction-relation-tabs-999-WOqkdq` 的 `focused-class-final.log`、`class-fixture/sim.log`、`class-fixture/desktop/verified.json` 和 `class-fixture/verdi-final/menu-full.png`。

### 长期对齐批次 1001

- [x] **事务关系行与属性列顺序。** 对照本机《Verdi Transaction and Protocol Debug User Guide》第 149–150 页及第 128 页。关系导航器的显示选项可分别调整关系类型和属性列的顺序，隐藏后再显示的属性列回到已设置的位置。重排后保留当前事务和关系命中路径。排序和过滤适用于当前导航窗口。
- [x] **同一份 VCS FSDB 桌面对照。** Workbench 和 Verdi 均将 `side_link` 移到 `cross_link` 之前，将 `serial` 移到 `class_name` 之前。Workbench VNC 另外验证列的隐藏和恢复，以及共享端点的选中路径。
- [ ] **关系导航器显示配置的复用。** Verdi 的 Configure Columns 提供 Save 和 Restore。跨会话复用、列进制和关系导航器内的 Quick Filter 仍待对照。

证据见 `/tmp/ww-transaction-display-order-1001-gP2Yui` 的 `sim.log`、`desktop-complete/verified.json`、`verdi/relation-order.png`、`verdi/column-order.png` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过，497 项按夹具配置跳过，包含 OpenTitan 双种子归组、Nova 原生 FSDB 和三项优先缺陷。见 `/tmp/ww-transaction-display-order-1001-gP2Yui/regression.log`。

### 长期对齐批次 1002

- [x] **保存和恢复关系导航器布局。** Display options 可将关系顺序、隐藏关系、Other relations 开关、属性列顺序、显隐和进制保存为版本化 JSON。新打开的导航器可以恢复同一文件。定向测试确认无效文件会报错并保留现有布局。
- [x] **属性列进制。** 与事务表共用 Raw、Binary、Decimal 和 Hex 格式化。真实 VCS FSDB 的 32 位 `serial=47` 在十六进制显示为 `0x0000002f`，文本类名按原值显示。Workbench VNC 验证文件保存和重新打开导航器后恢复的取值、行列顺序与隐藏关系。
- [x] **Verdi 保存与恢复对照。** 在同一份录波的 Configure Columns 中保存原生 `.flt`，调换 `serial` 和 `class_name` 后恢复文件，列回到保存时的顺序。
- [ ] **原生布局互操作及 Quick Filter。** 原生 `.flt` 包含录波路径、属性名和 ID、列显隐及顺序。Workbench 布局使用 JSON。原生文件互操作和关系导航器内的 Quick Filter 行为仍待对齐。

证据见 `/tmp/ww-transaction-display-layout-1002-8Fr4yb` 的 `desktop/verified.json`、`transaction-relations.json`、`verdi/isplay.flt`、`verdi/restored.png` 和 `focused-final.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、497 项按夹具配置跳过，包含 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-transaction-display-layout-1002-8Fr4yb/regression.log`。

### 长期对齐批次 1003

- [x] **读取 Verdi 关系导航器列布局。** Restore display options 接受原生 `.flt`，恢复列顺序和显隐。VNC 从 Verdi 在同一 VCS FSDB 保存的文件恢复六列，依次为 `$label`、`$beginTime`、`$endTime`、`$type`、`serial` 和 `class_name`。导入应用于当前录波。
- [x] **关系导航器 Quick Filter。** 选择事务后可勾选属性生成条件，也可编辑表达式。对照本机 Verdi T-2022.06-SP2，选择 `$label` 和 `serial` 后两边均保留根 Origin 和命中记录 Endpoint。Workbench 清除条件后恢复五条记录。定向测试还覆盖 `$R` 及恢复原生列时保留 Workbench 的进制设置。
- [ ] **覆盖边界。** 原生 `.flt` 导入覆盖本机实测的普通列，打包字段和原生文件导出待对照。Quick Filter 覆盖事务属性和时间，保留已展开命中项的祖先。关系类型显隐由 Display options 控制，关系谓词尚待对齐。

证据见 `/tmp/ww-relation-native-layout-1003-zdohYJ` 的 `native.flt`、`verdi/quick-expression.png`、`verdi/quick-applied.png`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-relation-native-layout-1003-zdohYJ/regression.log`。

### 长期对齐批次 1004

- [x] **关系谓词筛选。** 关系导航器 Quick Filter 支持 `has_relation()`、按原始关系名匹配以及 Verdi 的 `_fr` 和 `_to` 方向规则。VCS FSDB 的原生后端确认 `cross_link_fr` 命中 Endpoint、`cross_link_to` 命中 Origin。Workbench VNC 同样核对了两个方向和清除操作。关系数据不完整时界面提示证据缺失。属性存在谓词与原生后端一致，包含标签属性。
- [x] **普通列原生布局往返。** Workbench 从当前录波的 Verdi `.flt` 取得属性 ID，重排列后导出 `.flt`。Verdi T-2022.06-SP2 在新会话恢复导出文件后，`serial` 移到 `class_name` 之前。去掉两个属性 ID 的对照文件未应用重排。本机公开 NPI 属性接口未暴露这些 ID，自定义列导出需要当前录波的原生布局。
- [ ] **待对照项。** 打包列及无原生布局的自定义列导出仍待对齐。方向规则已与原生 FSDB 后端对照，还需核对 Verdi GUI 接受关系谓词的行为。

证据见 `/tmp/ww-relations-predicates-1004-4nS5x3` 的 `native-predicates.json`、`desktop/verified.json`、`verdi/no-id-restored.png`、`verdi-reopen/imported.png` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-relations-predicates-1004-4nS5x3/regression.log`。

### 长期对齐批次 1005

- [x] **Verdi 打包列往返。** 对照本机《Verdi Transaction and Protocol Debug User Guide》第 127–128 页。原生事务表保存的 `.flt` 使用相同的 `-packIdx` 表示一个列组。Workbench 事务表和关系导航器都能恢复该分组。事务表可拆包，也可把现有列组和当前录波的原生属性 ID 一并导出。
- [x] **同一份 VCS FSDB 桌面对照。** Workbench 显示 Endpoint 的 `class_name / serial` 合列，并实测可以在事务表拆成两列。Verdi T-2022.06-SP2 在事务表及关系导航器恢复 Workbench 的导出后，均显示这两项属于 `Pack1`。
- [ ] **剩余差异。** Workbench 事务表在恢复原生布局时保留四个标准列。关系导航器支持恢复和导出打包列，建包和拆包在事务表中操作。缺少同一录波原生属性 ID 时的自定义列导出继续跟踪。

证据见 `/tmp/ww-transaction-packed-layout-1005-6UxMrW` 的 `verdi/packed.flt`、`verdi/workbench-final.flt`、`desktop-verified/verified.json`、`verdi-reopen/imported-table.png` 和 `verdi-reopen/imported-relation.png`。

事务表接入后，集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，包含 OpenTitan、Nova 和三项优先缺陷。关系导航器打包接入后，类型检查、构建、两个定向回归和对应桌面测试通过。见 `/tmp/ww-transaction-packed-layout-1005-6UxMrW/regression.log` 与 `/tmp/ww-transaction-packed-layout-1005-6UxMrW/focused-final.log`。

### 长期对齐批次 1006

- [x] **HDL 空白调整后的失败归组。** 已配对的 Verilog 或 SystemVerilog 文件中，归组可识别仅缩进或连续水平空白变化的同一行，也可归并排版不同的同一处源码修改。比较保留分隔符边界、字符串、转义标识符及预处理文本。带续行的文件沿用原文本匹配。
- [x] **真实模拟器和桌面。** 三次 VCS 运行在 3 ns 报同一断言路径。旧版分成三组，新版将第 7 行和只调整空白的第 8 行归在一起，另一条断言表达式差异保留为独立组。VNC 实测分别打开候选源码第 8 行和第 7 行。Verilator 5.054 重新编译候选后也在 3 ns 报第 8 行。
- [ ] **剩余覆盖。** 跨行重排和语义等价改写仍待提供更强的对应证据。原生 DUTRCA 此流程仍受已有的 `VERDI-APEX-RT` 许可缺口限制，见批次 994。

证据见 `/tmp/ww-regression-hdl-spacing-1006-BAFyY2` 的 `baseline.json`、`grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-hdl-spacing-1006-BAFyY2/regression.log`。

### 长期对齐批次 1007

- [x] **跨行断言排版后的失败归组。** 在已配对源码的单个修改区内，两侧均为完整且同名的独立 `assert property` 语句时，使用断言名和保留分隔符的语句文本对齐。仅换行映射回基准。相同的表达式改动即使分行也可归组，原始诊断行继续用于源码跳转。
- [x] **VCS、Verilator 和桌面。** 三次 VCS 运行均在 3 ns 报错，关闭跨行匹配时分成三组，开启后第 7 行和第 8 行的同一处断言修改合组。比较常量不同的记录单独成组。VNC 跳转确认第 8 行和第 7 行。Verilator 5.054 也在候选第 8 行报出同一断言失败。
- [ ] **剩余覆盖。** 带 action block、预处理、注释或字符串的修改继续按现有文本证据归组。跨修改区和语义等价改写仍待对齐。

证据见 `/tmp/ww-regression-assertion-wrap-1007-WIITEn` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。原生 DUTRCA 许可约束见批次 994。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-wrap-1007-WIITEn/regression.log`。

### 长期对齐批次 1008

- [x] **跨修改区的断言移动。** 配对源码中，完整的独立 `assert property` 分别出现在删除和插入区，且标签在两侧各只出现一次时，关联到基准声明。移动前后文本相同可沿用基准位置。断言有改写时，使用基准位置和断言文本差异归组。重复标签沿用各自的修改区证据。
- [x] **VCS、Verilator 和桌面。** 三次 VCS 运行在 3 ns 报错。关闭移动匹配时分成三组，开启后第 7 行和移到第 20 行的同一处改动合组。比较常量不同的记录单独成组。VNC 验证原始第 7、20 行跳转。Verilator 5.054 也在 3 ns 报第 20 行。
- [ ] **剩余覆盖。** 同一文件内的重复标签、跨文件移动和语义等价改写仍需额外证据。原生 DUTRCA 的许可约束见批次 994。

证据见 `/tmp/ww-regression-assertion-move-1008-tLQcPY` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-move-1008-tLQcPY/regression.log`。

### 长期对齐批次 1009

- [x] **按模块区分重复断言标签。** 跨修改区移动的候选按模块声明和断言标签对应。两侧各自要求模块名唯一、标签在模块内唯一。注释和字符串内的文本不参与计数。同一模块内存在重复标签时，保留各自的源码修改区证据。
- [x] **同文件的两个同名断言。** 三次 VCS 运行各在 3 ns 报两条失败。按模块匹配后，移动前第 8 行和移动后第 21 行合为一组。另一个模块实例的三条同名失败独立成组，比较常量不同的失败也单独成组。VNC 验证原始第 8、21 行跳转，Verilator 5.054 在 3 ns 复现第 21 行。
- [ ] **剩余覆盖。** 同一模块内的生成作用域、跨文件移动和语义等价改写仍需额外证据。原生 DUTRCA 的许可约束见批次 994。

证据见 `/tmp/ww-regression-assertion-scope-1009-YZ700e` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-scope-1009-YZ700e/regression.log`。

### 长期对齐批次 1010

- [x] **命名 generate 内的断言移动。** 配对源码按模块、显式命名生成块和断言标签识别跨修改区移动。运行路径核对生成块名称，同一条源码声明展开为多个下标时，各实例仍沿用完整路径分别归组。
- [x] **同模块的同名断言。** 三次 VCS 运行在 3 ns 共记录九条失败。开启移动匹配后，从七组收敛到五组。`lane[0]` 和 `lane[1]` 各自归并原始第 9 行和候选第 13 行的同一修改。`sibling` 分支的三条同名失败单独成组，比较常量不同的记录也保留各自的位置。VNC 跳转验证第 9、13 行。Verilator 5.054 在 3 ns 复现第 13 行的 `lane[0]` 失败。
- [ ] **剩余覆盖。** 隐式和未命名生成作用域、跨文件移动以及语义等价改写仍需额外证据。原生 DUTRCA 的许可约束见批次 994。

证据见 `/tmp/ww-regression-assertion-generate-1010-wls2NY` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-generate-1010-wls2NY/regression.log`。

### 长期对齐批次 1011

- [x] **隐式命名与未命名生成块。** 识别模块内简单 `if` 和 `for` 隐式生成块。命名块沿用源码名。未命名块按同一父作用域内唯一的生成头对应，并核对失败路径中的 `genblkN`。诊断的完整实例路径继续用于归组和源码跳转。
- [x] **真实模拟器、VIDE 和桌面。** 三次 VCS 运行中，`lane[0]` 和 `lane[1]` 分别归并第 8 行与第 12 行，比较常量不同的记录独立成组。未命名 `genblk2` 的三条记录归在一起，包含移动后的第 18 行。VIDE 的 document symbol 查询分别识别 `lane` 和 `unnamed`。VNC 验证第 8、12 行源码跳转，Verilator 5.054 在 3 ns 复现第 12 行的 `lane[0]` 失败。
- [ ] **剩余覆盖。** 自动生成的实例路径发生重编号、复杂生成语法、跨文件移动以及语义等价改写仍需额外证据。原生 DUTRCA 许可约束见批次 994。

证据见 `/tmp/ww-regression-implicit-generate-1011-h6OsHI` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`candidate-c/vide-symbols.json`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-implicit-generate-1011-h6OsHI/regression.log`。

### 长期对齐批次 1012

- [x] **未命名生成块重编号。** 基准和候选的源码对应到同一个唯一生成块及断言声明时，失败归组识别 `genblkN` 的数字变化。层次前缀和数组下标参与归组，各失败记录保留实际实例名及源码跳转位置。
- [x] **同一修改区包含多条源码变更。** 能从插入和删除区提取完整断言，处理 Git 将移动断言和另一条源码改动放到同一区间的情况。该区间内其他行继续使用原行号证据。
- [x] **真实 VCS 和桌面。** 在目标前加入命名生成块，VCS 将未命名块从 `genblk2` 改为 `genblk3`。三条失败归在一起，分别保留原始第 14、14、21 行及实例名。两个 `lane` 实例仍分别归组。VNC 验证第 21 行跳转。
- [ ] **剩余覆盖。** 本路径匹配以唯一生成头和可核验的声明位置为依据。复杂生成语法、对应生成头本身改写和跨文件移动仍待补齐。原生 DUTRCA 的许可约束见批次 994。

证据见 `/tmp/ww-regression-renumbered-genblk-1012-B1I4Yt` 的 `grouped-final.json`、`candidate-*/sim.log`、`desktop/verified.json` 和 `focused-final.log`。

类型检查、构建和空白检查通过。集中回归 110 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-renumbered-genblk-1012-B1I4Yt/regression.log`。

### 长期对齐批次 1013

- [x] **按断言建立跨文件对应。** 回归清单的 `assertionSourcePairs` 可把同一基准源文件的多个断言对应到不同候选文件。匹配核对完整诊断路径、候选行号和两侧源码中的断言声明。失效对应沿用原位置，改写后的断言保留独立的文本差异证据。
- [x] **文件拆分的 VCS、Verilator 和桌面对照。** 三次 VCS 运行共六条失败。配置对应关系后由四组变成三组。`check_ready` 的三条记录合组，`check_accept` 的原始写法归为两条，改写的一条保留独立组。分页保留各自的文件路径。VNC 验证打开 `check_ready.svh` 第 2 行，Verilator 5.054 在 3 ns 复现 `check_accept.svh` 第 2 行的失败。
- [ ] **剩余覆盖。** 自动识别跨文件断言移动、宏和 action block、语义等价证明仍待对齐。原生 DUTRCA 的许可约束见批次 994。

证据见 `/tmp/ww-regression-assertion-file-split-1013-oH0enH` 的 `regression.json`、`grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 111 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-file-split-1013-oH0enH/regression-final.log`。

### 长期对齐批次 1014

- [x] **自动识别直接 include 的断言迁移。** 诊断指向新增头文件时，查找源码中的唯一直接包含位置。核对基准修改区、标签、作用域和候选声明，再沿用基准位置归组。显式的 `assertionSourcePairs` 优先。定向测试覆盖同一变化区的两条断言、多个包含位置和过期映射。
- [x] **真实 VCS 和桌面复验。** 复用批次 1013 的三次 VCS 运行，去掉清单中的手工断言对应。六条记录仍得到三组，改写的 `check_accept` 保持独立。VNC 从 `check_ready` 组打开候选头文件第 2 行。
- [ ] **剩余覆盖。** 自动识别覆盖直接字面量 `include` 的相对路径。宏展开包含、编译器搜索目录和无包含关系的跨文件迁移仍需编译证据。原生 DUTRCA 许可约束见批次 994。

证据见 `/tmp/ww-regression-include-inference-1014-mtwQKZ` 的 `regression.json`、`grouped.json`、`desktop/verified.json` 和 `focused.log`。模拟器原始产物见批次 1013。

类型检查、构建和空白检查通过。集中回归 111 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-include-inference-1014-mtwQKZ/regression.log`。

### 长期对齐批次 1015

- [x] **按实际编译文件列表解析头文件。** 复用 `traceFilelist` 的工作目录和有序包含目录，支持从独立目录加载的字面量头文件。候选诊断和首个命中的文件一致后，再核对源码变更、作用域及断言声明。定向测试覆盖搜索顺序反转导致的路径冲突。
- [x] **VCS 与 VNC 对照。** VCS 搜索探针分别命中工作目录和首个 `+incdir+`，后者优先于源码目录中的同名文件。三次 VCS 运行共六条失败，加入文件列表证据后从四组收敛到三组。VNC 从失败组打开 `headers/check_ready.svh` 第 2 行。
- [ ] **剩余覆盖。** 宏展开的包含目标和历史构建中无法访问的目录仍需编译证据。原生 DUTRCA 的许可限制见批次 994。

证据见 `/tmp/ww-regression-include-search-1015-29CnWN` 的 `regression.json`、`grouped.json`、`candidate-*/sim.log`、`order-probe/sim*.log`、`desktop/verified.json` 和 `focused.log`。

类型检查、构建和空白检查通过。集中回归 111 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-include-search-1015-29CnWN/regression.log`。

### 长期对齐批次 1016

- [x] **宏展开的断言 include 迁移。** 复用源码宏解析与编译文件列表，按全局和编译单元定义处理条件分支、对象宏别名和带参数的路径宏。失败归组仍要求展开路径命中诊断文件，并核对断言声明和作用域。
- [x] **真实 VCS 和桌面。** 三次 VCS 运行共六条失败。对象宏别名展开到 `check_accept.svh`，文件列表的定义启用带参数宏展开到 `check_ready.svh`。归组得到三组，VNC 跳转验证 `headers/check_ready.svh` 第 2 行。
- [ ] **剩余覆盖。** 其他源文件或头文件向当前文件传递的宏状态仍需按编译输入顺序回放。原生 DUTRCA 许可约束见批次 994。

证据见 `/tmp/ww-regression-include-macros-1016-HemFdv` 的 `regression.json`、`grouped.json`、`candidate-*/sim.log`、`desktop/verified.json` 和 `focused-final.log`。

类型检查、构建和空白检查通过。集中回归 111 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-include-macros-1016-HemFdv/regression.log`。

### 长期对齐批次 1017

- [x] **按编译输入顺序回放宏状态。** 按编译单元依次扫描源文件和实际命中的头文件。同一单元里的先前定义可用于后续 `include`，显式划分的编译单元分别维护宏状态。归组仍要求头文件路径和包含位置唯一，并核对断言标签及作用域。
- [x] **VCS 和桌面验收。** 三次 VCS 运行在 3 ns 共报六条失败。前一个源文件提供 `check_accept.svh` 的路径宏，先前包含的头文件提供 `check_ready.svh` 的带参数路径宏。归组得到大小为 3、2、1 的三组，VNC 从 `check_ready` 组打开 `headers/check_ready.svh` 第 2 行。
- [ ] **剩余覆盖。** 无包含关系的跨文件迁移和复杂预处理语法仍需补齐。原生 DUTRCA 的许可约束见批次 994。

类型检查、构建和空白检查通过。定向测试 6 项通过，集中回归 111 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。证据见 `/tmp/ww-regression-include-units-1017-1YeuGZ` 的 `regression.log`、`focused.log`、`grouped.json`、`candidate-*/sim.log`、`probe/sim.log` 和 `desktop/verified.json`。

### 长期对齐批次 1018

- [x] **独立编译文件中的断言迁移。** 模块从原文件拆到单独编译的文件后，使用两侧文件列表里的活动源码核对唯一的模块、命名生成作用域和断言声明。相同断言沿用基准位置归组，表达式改动仍单独保留。两侧各自保留原始诊断位置。测试覆盖未启用的同名声明、不同模块的同名标签，以及基准出现两个同作用域声明的歧义。
- [x] **VCS、Verilator 和桌面。** 三次 VCS 运行在 3 ns 共报六条失败，使用基准文件列表后从四组收敛到三组。VNC 从归并组跳到候选 `rtl/monitor.sv` 第 5 行。Verilator 5.054 在 3 ns 复现第 4 行的 `check_accept`，随即停止。
- [x] **Verdi 录波对照。** T-2022.06-SP2 的 `fsdbreport` 核对原文件和拆分候选的 `/dual_tb/request`，均在 2 ns 置位、4 ns 清零。按本机《Regression Debug Automation User Guide》第 70–73 页尝试原生 DUTRCA。用 `FSDB_GATE=0` 重录通过录波格式检查，随后配置校验仍无法签出 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 跨文件的未命名生成块重编号、宏生成的断言、带 action block 的声明和等价表达式改写仍需补齐。

类型检查和构建通过。集中回归 112 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。证据见 `/tmp/ww-regression-moved-module-1018-OHZWM5` 的 `regression.log`、`grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle-nogate.log`。

### 长期对齐批次 1019

- [x] **带 action block 的断言归组。** 读取完整属性和通过、失败动作，覆盖命名块和嵌套条件。排版与注释可独立变化，字符串内容按字面保留。单独修改动作体时，归组也会识别日志仍指向原声明行的失败。
- [x] **VCS、Verilator 和桌面。** 三次 VCS 运行在 3 ns 各报两次失败。移动声明的相同失败归并，仅改写失败动作的记录单独成组，三组大小为 3、2、1。VNC 从合并组打开候选 `tb.sv` 第 15 行。Verilator 5.054 在 3 ns 输出两条失败动作，并继续运行到 6 ns。
- [x] **Verdi 录波对照。** `fsdbreport` 导出的三份 `/action_tb/request` 波形一致。原生 DUTRCA 配置校验仍缺少 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 动作体里的 `case`、`fork`、宏生成断言和等价表达式改写继续跟踪。

证据见 `/tmp/ww-regression-assertion-actions-1019-WLVDyr` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv`、`native-rda/oracle.log` 和 `focused.log`。

类型检查、构建和空白检查通过。定向测试 8 项通过。集中回归 113 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-actions-1019-WLVDyr/regression.log`。

### 长期对齐批次 1020

- [x] **归组识别动作块中的控制结构。** 读取完整的 `case` 分支、`fork` 并行块和 `do … while` 循环。测试覆盖范围标签、三元表达式中的冒号、`join_any`、`disable fork` 和 `wait fork`，并核对分支体编辑的归组指纹。
- [x] **VCS、Verilator 和桌面。** 三次 VCS 运行在 3 ns 共报六次失败。归组得到大小为 3、2、1 的三组，只有改动并行分支中输出字符串的失败单独成组。VNC 跳到候选 `tb.sv` 第 21 行。Verilator 5.054 在 3 ns 执行两条失败动作并运行至 6 ns。
- [x] **Verdi 录波对照。** `fsdbreport` 核对三份请求波形一致，原生 DUTRCA 配置校验仍缺 `VERDI-APEX-RT`。VCS 编译日志记录 `cfs_ident_exec` 异常退出，以及随后成功生成 KDB。三次仿真均生成了可读的日志和 FSDB。
- [ ] **剩余覆盖。** 宏生成的断言、跨文件未命名生成块重编号和等价表达式仍需继续核查。

证据见 `/tmp/ww-regression-assertion-control-1020-jGtnVW` 的 `grouped.json`、`candidate-*/compile.log`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 113 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-control-1020-jGtnVW/regression.log`。

### 长期对齐批次 1021

- [x] **按宏展开结果归组。** 复用编译文件列表和有序的宏状态，识别带参数和嵌套的并发断言宏，保留原始调用行。定向测试覆盖跨文件移动、跨行参数，以及调用行不变而头文件中的表达式变化。
- [x] **真实 VCS、Verilator 和 VNC 验收。** 三次 VCS 运行在 3 ns 共报六条失败。配置基准文件列表后，组数由四组收敛到三组，大小分别为 3、2、1。VNC 跳到候选 `monitor.sv` 第 5 行的宏调用。Verilator 5.054 在同一时刻报第 3 行的 `check_accept`，随即停止。VCS 编译日志仍记录 `cfs_ident_exec` 异常退出，三次仿真均产出已核对的失败日志和 FSDB。
- [x] **Verdi 录波对照。** 三份 `/macro_tb/request` 波形一致。原生 DUTRCA 配置校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 单次宏调用展开成多条声明或完整模块、编译器内置宏、跨文件未命名生成块重编号和等价表达式仍需核查。

证据见 `/tmp/ww-regression-assertion-macros-1021-b2LMZC` 的 `baseline-grouped.json`、`grouped.json`、`candidate-*/sim.log`、`candidate-*/compile.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv`、`native-rda/oracle.log` 和 `focused.log`。

类型检查、构建和空白检查通过。定向测试 9 项通过。集中回归 114 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-macros-1021-b2LMZC/regression.log`。

### 长期对齐批次 1022

- [x] **同一宏调用生成模块和多条断言。** 保留宏展开后的声明边界，并将展开行映射到调用行。位于同一调用点的断言按各自的模块作用域、标签和表达式归组。定向测试覆盖单行定义、跨行调用及后续宏调用的行号。
- [x] **VCS、Verilator 和 VNC。** 三次 VCS 运行在 3 ns 共报六条失败。两条断言共用调用行，仍各自归组，改写的一条失败单独保留。VNC 从 `check_ready` 组跳到候选 `monitor.sv` 第 3 行。Verilator 5.054 同在 3 ns 报 `check_accept`，诊断指向参数续行第 4 行。
- [x] **Verdi 录波对照。** `fsdbreport` 核对三份请求波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。VCS 编译仍记录 `cfs_ident_exec` 异常，实际运行生成可读日志和 FSDB。
- [ ] **剩余覆盖。** Verilator 原始断言日志的导入和续行归组、编译器内置宏、跨文件未命名生成块重编号和等价表达式仍需核查。

证据见 `/tmp/ww-regression-assertion-projection-1022-zSPwoW` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-*/compile.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv`、`native-rda/oracle.log` 和 `focused.log`。

类型检查、构建和空白检查通过。定向测试 10 项通过。集中回归 115 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-assertion-projection-1022-zSPwoW/regression.log`。

### 长期对齐批次 1023

- [x] **直接导入 Verilator 断言失败。** 识别带时间戳的断言失败诊断。相邻的 `Verilog $stop` 若提供相同文件名和行号，可补全源路径。时间没有打印单位时使用运行清单的 `scale`。
- [x] **宏续行归组及桌面跳转。** 使用同一个宏调用的行范围、断言标签和编译作用域核对声明。三份 VCS 原始日志与两份 Verilator 原始日志共八次失败，归为 3、3、2 条。VNC 从同组打开 VCS 的 `monitor.sv` 第 3 行和 Verilator 的第 4 行，两条都在 3 ns 失败。
- [ ] **剩余覆盖。** Verilator 默认遇到该失败后即停止，原始日志只提供已报告的失败和时刻。原生 DUTRCA 仍缺 `VERDI-APEX-RT`，VCS 录波的 Verdi 对照沿用批次 1022。编译器内置宏、跨文件未命名生成块重编号和等价表达式继续核查。

证据见 `/tmp/ww-regression-verilator-1023-j2RNNE` 的 `grouped.json`、`desktop/verified.json`、`verilator-b.log` 和 `focused.log`。其余模拟器原始日志和录波见 `/tmp/ww-regression-assertion-projection-1022-zSPwoW`。

类型检查、构建和空白检查通过。集中回归 116 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-verilator-1023-j2RNNE/regression.log`。

### 长期对齐批次 1024

- [x] **跨文件归组与未命名生成块重编号。** 使用两份编译清单匹配唯一的生成块声明和断言标签。按实例下标归组，保留失败记录中的实际层次路径。定向测试还覆盖用户显式命名的 `genblk5`。
- [x] **VCS、Verilator 和 VNC。** VCS 三次运行在 3 ns 共九次失败。拆分模块并插入生成块后，编号从 `genblk1` 变为 `genblk2`。配置基准文件列表后从六组收敛为五组，按下标保留两组表达式改写。Verilator 复现的首个失败也归入对应改写组。VNC 从基准实例组跳到候选 `monitor.sv` 第 8 行。
- [x] **Verdi 录波对照。** 三份 `/gen_tb/request` 波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。VCS 的 `cfs_ident_exec` 仍报告异常，三次仿真均产出已验证的日志和 FSDB。
- [ ] **剩余覆盖。** 复杂或重复生成块的对应、编译器内置宏，以及断言表达式等价性仍需核查。

证据见 `/tmp/ww-regression-genblk-1024-dCYzQK` 的 `baseline.json`、`grouped.json`、`combined.json`、`candidate-*/compile.log`、`candidate-*/sim.log`、`candidate-c/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 117 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-genblk-1024-dCYzQK/regression.log`。

### 长期对齐批次 1025

- [x] **归组比较断言中的源位置宏。** 识别作为断言属性、动作或嵌套宏参数的 `__LINE__` 和 `__FILE__`。实测 VCS 在跨行宏调用中使用首行并保留顶层输入的 `./`，Verilator 5.054 使用结束行并规范化拼写。定向测试核对两种展开值，以及编译器不明确时的跨行行为。
- [x] **真实 VCS、Verilator 和桌面。** VCS 的六条失败归成四组。三条普通断言合组，三个位置宏动作因报告值不同分别保留。候选 B 在 VCS 打印 `./tb.sv 8`，同一输入在 Verilator 打印 `tb.sv 9`。VNC 核对了回归组的候选源码跳转。
- [x] **Verdi 录波对照。** 三份 `/loc_tb/request` 波形一致。原生 DUTRCA 仍缺 `VERDI-APEX-RT`。VCS 日志继续记录 `cfs_ident_exec` 异常，三次仿真均生成可读日志和 FSDB。
- [ ] **剩余覆盖。** 头文件路径拼写、`line` 指令、未核实的编译器方言和断言表达式等价性继续核查。

证据见 `/tmp/ww-regression-builtins-1025-VRI0R9` 的 `vcs-probe.log`、`verilator-probe.log`、`probe-inc`、`grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json` 和 `verdi/*-request.csv`。

类型检查、构建和空白检查通过。集中回归 118 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-builtins-1025-VRI0R9/regression.log`。

### 长期对齐批次 1026

- [x] **头文件中的断言位置宏。** 在包含位置保留头文件断言的模块和生成块作用域，同时记录头文件的物理行号。按实际命中的目录解析相对或绝对 `+incdir` 下的 `__FILE__`。VCS 与 Verilator 探针覆盖工作目录、相对目录和绝对目录。
- [x] **VCS、Verilator 和桌面验收。** 三次 VCS 在 3 ns 共报六条失败。相同相对路径的头文件断言合组，绝对路径展开的动作单独保留。Verilator 5.054 实测相对目录的展开去掉前导 `./`。VNC 从回归组打开候选 `include/checks.svh` 第 1 行。
- [x] **Verdi 录波对照。** 三份 `/loc_tb/request` 波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。VCS 编译仍记录 `cfs_ident_exec` 异常，三次仿真均生成可读日志和 FSDB。
- [ ] **剩余覆盖。** `line` 指令、特殊文件列表的路径拼写和断言表达式等价性继续核查。

证据见 `/tmp/ww-regression-header-builtins-1026-DlZ17M` 的 `default`、`relative` 和 `absolute` 探针，及 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 118 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-header-builtins-1026-DlZ17M/regression.log`。

### 长期对齐批次 1027

- [x] **逻辑位置和物理源码对应。** 跟踪活动的 `line` 指令，按逻辑文件、行号、断言标签和作用域核对唯一声明。宏展开使用逻辑位置。回归失败详情保留原始诊断并提供独立的物理跳转位置。
- [x] **VCS、Verilator 和桌面验收。** 三次 VCS 在 3 ns 共报六条失败，归为 3、2、1 条。两条 `generated/spec.sv:410` 失败分别来自实际头文件第 2、4 行，动作值不变时合组，打印值改为 99 的失败单独保留。VNC 从回归组打开候选头文件第 4 行，Verilator 5.054 打印相同的逻辑位置。
- [x] **Verdi 录波对照。** 三份 `/loc_tb/request` 波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 特殊文件列表路径拼写、续行诊断对应逻辑区间、转义逻辑路径以及断言表达式等价性继续核查。

证据见 `/tmp/ww-regression-line-directive-1027-N4Ju2A` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 119 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-line-directive-1027-N4Ju2A/regression.log`。

### 长期对齐批次 1028

- [x] **宏调用逻辑行区间。** 用编译后声明的调用区间匹配 `line` 之后的首行和续行，带空格的路径可直接核对。Verilator 只报告文件名时，在同一断言标签和调用区间里核对唯一声明。双反斜杠的处理按本机 VCS 和 Verilator 实测区分。
- [x] **VCS、Verilator 和桌面验收。** 四份原始日志共七条失败，归为 3、3、1 条。两种模拟器分别报告 `generated/spec view.sv` 第 410、411 行。VNC 核对候选头文件的第 5、6 行，表达式改写的失败单独保留。
- [x] **Verdi 录波对照。** 三份 `/loc_tb/request` 波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 其他路径转义、特殊文件列表拼写和断言表达式等价性继续核查。

证据见 `/tmp/ww-regression-logical-macro-1028-SxaOsa` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`escaped`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 119 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-logical-macro-1028-SxaOsa/regression.log`。

### 长期对齐批次 1029

- [x] **嵌套文件列表的源码和包含路径。** VCS、Verilator 探针覆盖相对及绝对 `-F`、普通 `-f`、`-F` 嵌套 `-f` 与嵌套 `-F`。回归按已识别的编译器选择输入，并保留用于 `__FILE__` 的路径拼写。定向测试核对两种模拟器选中的物理输入和目录。
- [x] **真实 VCS、Verilator 和桌面。** 三份 VCS 日志共六条失败，归为 3、2、1 条。相同相对路径的头文件断言形成一组，绝对路径导致的动作差异独立成组。Verilator 5.054 从同一份嵌套列表选中工作目录中的头文件。VNC 从 VCS 失败组打开 `cfg/inc/checks.svh` 第 1 行。
- [x] **Verdi 录波对照。** 三份 `/loc_tb/request` 波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 环境变量和更复杂文件列表的原始拼写、其他路径转义和断言表达式等价性仍需核查。

证据见 `/tmp/ww-regression-filelist-1029-7Vlbq7` 下五种文件列表探针，及 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 120 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-filelist-1029-7Vlbq7/regression.log`。

### 长期对齐批次 1030

- [x] **编译环境与路径拼写。** 按候选和基准的环境值展开文件列表路径，保留模拟器用于 `__FILE__` 的拼写。实测 VCS 支持 `$VAR` 和 `${VAR}`，Verilator 5.054 也支持 `$(VAR)`。
- [x] **简单 SVA 布尔谓词等价。** 对相同采样时钟、动作和信号集合，枚举逻辑非、与、或的四态真值。真实 VCS 在 1 ns 和 3 ns 各复现两种德摩根写法的同一失败，四条记录合组。定向测试核对四态真值不同的改写和动作差异分别保留。
- [x] **VCS、Verilator、VNC 和 Verdi 验收。** 三次 VCS 共八条失败，归组大小为 4、2、1、1。Verilator 实测展开了头文件路径。VNC 打开实际头文件第 1 行，Verdi 核对了三份请求波形。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 时序运算符、谓词函数调用、不同采样条件和复杂路径转义继续核查。

证据见 `/tmp/ww-regression-environment-1030-dn4tRB` 的 `bare`、`brace`、`paren` 探针，及 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*-request.csv` 和 `native-rda/oracle.log`。

集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。最终修订通过类型检查、构建及 3 项定向测试。见 `/tmp/ww-regression-environment-1030-dn4tRB/regression.log` 和 `/tmp/ww-regression-environment-1030-dn4tRB/focused-final.log`。

### 长期对齐批次 1031

- [x] **固定周期的 SVA 时序蕴含等价。** 在相同显式时钟下，分别核对布尔前件、后件、`disable iff` 和动作。单周期前后件的 `|=>` 与 `|-> ##1` 可按相同采样周期归组。定向测试覆盖周期、禁止条件和四态谓词变化。
- [x] **VCS、Verilator 和 VNC。** VCS 的两次等价写法均于 3 ns 启动、5 ns 失败，`##2` 在 7 ns 失败。加入 Verilator 5.054 的 5 ns 失败后，两组大小为 3 和 1。VNC 从等价组打开候选第 6 行。
- [x] **Verdi 录波对照。** 三份请求和应答波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 范围延迟、复合序列、采样函数及多时钟关系继续核查。

证据见 `/tmp/ww-regression-temporal-1031-q8qK7Q` 的 `grouped.json`、`combined.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-temporal-1031-q8qK7Q/regression.log`。

### 长期对齐批次 1032

- [x] **SVA 范围延迟与串接顺序。** 对单时钟布尔采样序列，核对前件和后件内每步的谓词、固定延迟和范围边界。支持将 `|=>` 的一拍偏移计入后件首段范围。定向测试覆盖同一周期的范围写法、延迟上界和采样顺序的变化。
- [x] **VCS 和 VNC。** 四次 VCS 各报一次失败，归为 2、1、1 条。两种等价写法都在 11 ns 失败。扩大上界后在 13 ns 失败，交换采样顺序的版本在 11 ns 失败且独立成组。VNC 打开候选断言第 6 行。
- [x] **Verilator 和 Verdi 对照。** Verilator 5.054 拒绝序列前缀中的有界范围延迟，固定延迟版本在 9 ns 报失败。Verdi 核对四份录波的请求、发出、应答和完成信号一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 重复、分支组合、带匹配副作用的序列和多时钟关系继续核查。

证据见 `/tmp/ww-regression-sequences-1032-BGa2HC` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-compile.log`、`verilator-fixed/sim.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-sequences-1032-BGa2HC/regression.log`。

### 长期对齐批次 1033

- [x] **连续重复等价。** 单时钟序列中，固定正次数重复可与相同谓词的逐拍串接合组。归组核对重复范围和采样间隔。定向测试覆盖 `[*2]`、`[*2:2]` 和两次相隔一拍的采样等价，以及 `[*2:3]` 和间隔两拍的独立分组。
- [x] **VCS 和 Verilator。** 四次 VCS 共七条失败，归为 4、2、1 条。固定重复及其等价串接均在 7 ns 和 9 ns 失败。范围扩大后，虽然这组激励下的失败时刻相同，仍保留独立组。Verilator 5.054 对固定重复和范围重复均在 7 ns 报首个失败，并各自归入对应组。
- [x] **VNC 和 Verdi。** VNC 从等价组打开候选 `tb.sv` 第 5 行。Verdi 核对四份录波的请求和应答一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 零次重复、非连续重复、分支组合、采样函数和多时钟关系继续核查。

证据见 `/tmp/ww-regression-sva-repeat-1033-hmEVzk` 的 `grouped.json`、`combined.json`、`candidate-*/sim.log`、`candidate-{a,c}/verilator-sim.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-sva-repeat-1033-hmEVzk/regression.log`。

### 长期对齐批次 1034

- [x] **SVA 分支组合。** 在单时钟、无匹配副作用的采样序列中比较 `or`、`and`、`intersect`，按优先级和括号核对结构。定向测试覆盖三种运算符的分支互换，以及运算符改变产生的差异。
- [x] **VCS、Verilator 和 VNC。** 交换 `or` 的两次 VCS 运行都在 7 ns 失败，Verilator 5.054 的同一失败也归入该组。`and` 在 9 ns 失败并独立成组，`intersect` 在该激励下运行至 14 ns 且未报断言失败。VNC 已从等价组打开候选第 5 行。
- [x] **Verdi 录波对照。** 四份录波的请求、发出、忙和应答信号一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 串接内部的分支组合、非连续重复、采样函数和多时钟关系继续核查。

证据见 `/tmp/ww-regression-sva-branches-1034-GtGWYS` 的 `grouped.json`、`combined.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-sva-branches-1034-GtGWYS/regression.log`。

### 长期对齐批次 1035

- [x] **串接内部的分支和非连续重复。** 维护括号分支在串接中的顺序和延迟。分别匹配 `[*N]`、`[=N]` 与 `[->N]`，并把固定次数和相同上下界的写法对应。相邻断言合成一个源码改动区间时，归组按完整声明分别核对。
- [x] **VCS、Verilator 和 VNC。** 四次 VCS 共六条失败，归为 2、2、1、1 条。串接中的分支互换合组，改变运算符独立成组。另一组尾随空档激励中，`[=2]` 在 15 ns 失败，`[->2]` 未报该断言失败。Verilator 5.054 拒绝 `[=2:2]` 的范围重复，移除该断言后，嵌套分支的 9 ns 失败归入对应组。VNC 打开候选第 5 行。
- [x] **Verdi 录波对照。** 四份录波的相关信号一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 空匹配、采样函数、带匹配副作用的序列和多时钟关系继续核查。

证据见 `/tmp/ww-regression-nested-sequence-1035-AYc2Xe` 的 `grouped.json`、`combined.json`、`candidate-*/sim.log`、`candidate-b/verilator-compile.log`、`verilator-branch/sim.log`、`trailing-gap/*/sim.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-nested-sequence-1035-AYc2Xe/regression.log`。

### 长期对齐批次 1036

- [x] **SVA 采样函数。** 显式时钟下，简单信号的采样调用可作为四态谓词参与归组。`$past(signal)` 和 `$past(signal, 1)` 等价，拍数、门控、边沿或指定采样事件变化保留为独立证据。
- [x] **VCS、Verilator 和 VNC。** 四次 VCS 共七条失败，归为 4、2、1 条。隐式和显式一拍的版本都在 7 ns 和 11 ns 失败。两拍版本仅在 11 ns 失败，带门控版本独立归组。Verilator 5.054 的无门控版本在 7 ns 报首个失败并归入对应组。该版本编译器拒绝 `$past` 的门控参数。VNC 打开候选源码第 5 行。
- [x] **Verdi 录波对照。** 四份录波的请求、授权和门控信号一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 采样函数的复杂参数、多个采样时钟的相互关系、空匹配和带副作用的序列继续核查。

证据见 `/tmp/ww-regression-sampled-sva-1036-tTFRMO` 的 `grouped.json`、`combined.json`、`candidate-*/sim.log`、`candidate-b/verilator-sim.log`、`candidate-d/verilator-compile.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-sampled-sva-1036-tTFRMO/regression.log`。

### 长期对齐批次 1037

- [x] **复杂采样参数。** 支持层次信号、常量索引和选位，以及无副作用的布尔表达式。采样表达式按结构比较，门控按四态真值比较。定向测试覆盖门控改写、不同向量位和指定采样边沿。
- [x] **VCS、Verilator 和 VNC。** VCS 的六条失败归为 4、2 条。等价门控的两个版本分别在 7 ns、11 ns 失败。改用逻辑或的门控虽然在相同时刻失败，仍独立成组。改用另一向量位后跑至 16 ns，未报该断言失败。Verilator 5.054 拒绝门控参数，无门控版本在 7 ns 报失败。VNC 打开候选第 6 行。
- [x] **Verdi 录波对照。** 四份请求、授权和门控信号波形一致。原生 DUTRCA 校验仍缺 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 多个时钟的实际切换、复杂采样事件、空匹配和带副作用的序列继续核查。

证据见 `/tmp/ww-regression-sampled-expressions-1037-veaSOK` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-b/verilator-compile.log`、`verilator-ungated/sim.log`、`desktop/verified.json`、`verdi/*-*.csv` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 和三项优先缺陷。见 `/tmp/ww-regression-sampled-expressions-1037-veaSOK/regression.log`。

### 长期对齐批次 1038

- [x] **SVA 多时钟归组。** 保留前后件显式时钟切换的位置、边沿、信号名与蕴含方式，同时识别域内的等价布尔改写。串接末项的显式时钟允许等价的外层括号。采样函数的事件参数沿用各函数的比较规则。
- [x] **VCS 和桌面验收。** 7 条失败归为两组各 2 条和三组各 1 条。两组等价改写都从 3 ns 开始、9 ns 失败。目标改成下降沿时在 6 ns 失败。改用重叠蕴含或将跨时钟串接改为 `##0` 时在 3 ns 失败。VCS T-2022.06-SP2 的跨时钟 `##0` 需要 `-lca`。VNC 从两个组分别打开候选源码第 20 和 24 行。
- [x] **Verdi 和 Verilator 对照。** Verdi T-2022.06-SP2 的 `fsdbreport` 导出七份 FSDB 中的断言失败时刻，全部与 VCS 诊断和 Workbench 一致。对照本机《Verdi and Siloti Command Reference Manual》第 1118–1119 页的 Assertion Debug 录波工作流。Verilator 5.054 在蕴含右侧的目标时钟 `@` 处报告语法错误。原生 DUTRCA 配置校验需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 复合时钟事件、跨时钟分支等价、空匹配和带副作用的序列继续核查。

证据见 `/tmp/ww-regression-multiclock-1038-Jb1yWe` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-g/compile-lca.log`、`candidate-b/verilator-compile.log`、`desktop/verified.json`、`verdi/*-check_response.txt` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过。见 `/tmp/ww-regression-multiclock-1038-Jb1yWe/regression.log`。

### 长期对齐批次 1039

- [x] **复合 SVA 时钟事件。** 支持 `or`、逗号和事件分组括号，比较每个事件的边沿、层次信号、常量选择和所附 `iff` 门控。等价门控按四态真值归并。门控移到另一边沿或修改下标后保留差异。前件、后件的显式事件共用同一套规则。
- [x] **VCS、Verdi 和桌面对照。** 五次 VCS 运行的 15 条失败分为 9、4、2 条。三个等价版本在 5、6、7 ns 失败，改门控后增加 3 ns，改边沿后少了 6 ns。Verdi `fsdbreport` 导出的失败时刻逐条吻合。两个后件复合时钟版本产生相同的三条失败，全部归入同一组。VNC 分别从等价组和改门控组打开候选源码第 24、25 行。
- [x] **仿真器限制。** Verilator 5.054 在 `or` 和逗号处拒绝复合事件，保留单边沿 `iff` 后在 5 ns 首次报失败。VCS T-2022.06-SP2 在属性时钟和蕴含后件接受复合事件，在实测 `$rose` 的显式事件参数中拒绝多事件和复杂 `iff`。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 跨时钟分支等价、空匹配和带副作用的序列继续核查。

证据见 `/tmp/ww-regression-clock-event-1039-PYBGBW` 的 `grouped.json`、`candidate-*/sim.log`、`verdi/verified.json`、`desktop/verified.json`、`handoff-grouped.json`、`sampled-*/compile.log`、`candidate-*/verilator-compile.log`、`verilator-gate/sim.log` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 121 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan 与 Nova。见 `/tmp/ww-regression-clock-event-1039-PYBGBW/regression.log`。

### 长期对齐批次 1040

- [x] **空匹配与重复简写。** 归组核对同一时钟下固定延迟串接中的 `[*0]` 空匹配。支持 `[*]`、`[+]`、`##[*]` 和 `##[+]` 对应的范围写法。定向测试覆盖首项、中间项、末项及 `##0` 边界。
- [x] **命名属性和本地变量。** 无参直接调用会比较作用域内的命名属性定义。支持文件列表展开后头文件中的定义。整数本地变量改名可合组，类型、位宽以及捕获赋值的内容和顺序仍参与比较。
- [x] **VCS、Verdi 和桌面验收。** 八次 VCS 运行的 15 条失败归为 6、4、2、1、1、1 条。空匹配加 `##1` 与直接采样都在 3 ns 失败，`##2` 版在 5 ns 失败。命名属性改名和等价时序改写后仍在 5 ns 失败。一个改捕获信号的版本通过，另一个同样在 5 ns 失败但独立归组。Verdi `fsdbreport` 时刻逐项吻合。VNC 从两组打开候选第 24、19 行。
- [x] **仿真器和许可。** Verilator 5.054 拒绝 `[*0]` 连续重复。抽出命名属性后编译、运行成功，首条失败在 5 ns。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 带形式参数的属性和序列、带调用的匹配项、跨时钟分支和含范围延迟的空匹配继续核查。

证据见 `/tmp/ww-regression-empty-sva-1040-w0iTIQ` 的 `grouped.json`、`candidate-*/sim.log`、`verdi/verified.json`、`desktop/verified.json`、`candidate-a/verilator-compile.log`、`verilator-local/sim.log` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归 122 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan 与 Nova。见 `/tmp/ww-regression-empty-sva-1040-w0iTIQ/regression.log`。

### 长期对齐批次 1041

- [x] **SVA 属性和序列的实参绑定。** 比较位置实参、命名实参和同一作用域中的默认值。支持形式参数改名，保留类型、位宽和实参信号变化。归组追踪调用位置可见的命名定义，包括命名属性内嵌套调用的序列。
- [x] **VCS 和 Verdi 录波。** 六次 VCS 运行的 75 条失败归为 11 组。三个等价版本在独立属性和序列上各归为 18 条，在嵌套序列上归为 3 条。实参换线但失败时刻相同的版本独立成组。嵌套序列改为两拍延迟后从 5 ns 移到 7 ns。Verdi `fsdbreport` 逐条复核全部失败时刻，包括同一 tick 结束的两次尝试。
- [x] **Verilator 和原生 DUTRCA。** Verilator 5.054 编译运行命名实参版本，首条失败在 1 ns。VCS T-2022.06-SP2 接受本轮直接声明的 `logic` 形式参数，拒绝序列参数前的裸 `input`。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 作用域外的包和层次调用、带方向的本地形式参数及带调用的匹配项继续核查。

VNC 从命名属性和嵌套序列的失败组分别打开候选源码第 24、26 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，123 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-formal-sva-1041-9DLT1H` 的 `grouped.json`、`candidate-*/sim.log`、`candidate-a/compile.log`、`candidate-b/verilator-sim.log`、`verdi/verified.json`、`native-rda/oracle.log`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1042

- [x] **跨文件包作用域。** 两侧编译文件列表中的包定义可参与属性和序列归组。显式包名、单成员导入和解析到唯一定义的通配导入可归到同一组。归组保留包作用域和嵌套序列的内容。
- [x] **VCS、Verdi 和 VNC。** 六条 VCS 失败归为 3、2、1 条。同一包的三种引用形式均在 5 ns 失败。切换到另一个同形包后仍在 5 ns 失败，但独立归组。只修改包内的嵌套序列，把一拍延迟改为两拍，失败移到 7 ns。Verdi 导出的失败时刻逐条吻合。VNC 验证了两个包的候选源码跳转。
- [x] **工具限制。** Verilator 5.054 拒绝本轮包属性引用包序列的夹具。将序列内容写入包属性后，显式导入版本在 5 ns 失败。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 实例层次调用、编译单元级导入、带方向的本地形式参数和带调用的匹配项继续核查。

证据见 `/tmp/ww-regression-package-sva-1042-0qja4L` 的 `grouped.json`、`[a-f]/sim.log`、`verdi/verified.json`、`desktop/verified.json`、`b/verilator-compile.log`、`verilator-single/sim.log` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，124 项通过、0 项失败、497 项按夹具配置跳过。见 `/tmp/ww-regression-package-sva-1042-0qja4L/regression.log`。

### 长期对齐批次 1043

- [x] **编译单元级 SVA 导入。** 将预处理投影与原编译单元关联后再解析依赖。支持跨文件、跨行的单成员和通配导入。定向用例覆盖同文件、同单元前后顺序、显式分离单元及接口内部导入。
- [x] **VCS、Verdi 和 Verilator 对照。** 六条 VCS 失败归为 4、1、1 条。在同一编译命令中，导入文件排在断言源文件之前或之后均在 5 ns 失败。切换包后同在 5 ns 失败且独立成组。修改原包内的延迟后在 7 ns 失败。Verdi 导出的失败时刻逐条吻合。Verilator 5.054 的直接包属性用例在 5 ns 失败，后置导入通过编译检查。
- [x] **编译边界和许可。** VCS T-2022.06-SP2 忽略 `-mfcu`、`-sfcu` 及 `-fileunit`。实测分两次 `vlogan` 分析后，`vcs` 链接报告未声明的标识符。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 实例层次调用、包重导出、带方向的本地形式参数和带调用的匹配项继续核查。

VNC 从后置导入用例的失败记录打开候选源码第 16 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，125 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-unit-sva-1043-3avxqB` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`late/sim.log`、`two-steps/link.log`、`verilator-unit/sim.log`、`verilator-unit/late.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1044

- [x] **SVA 包重导出。** 支持显式成员重导出、显式选择通配导入中的成员、已在包内调用的 SVA 成员的通配重导出，以及多层转发。归组核对最终声明。原始包换线或序列定义变化会影响归组。
- [x] **VCS 和 Verdi 对照。** 七条失败归为 5、1、1 条。五种等价访问方式均在 5 ns 失败。切换到另一个原始包后仍在 5 ns 失败并独立归组。改定义后在 7 ns 失败。Verdi 导出的失败时刻逐条吻合。
- [x] **仿真器限制。** VCS T-2022.06-SP2 拒绝本轮的私有导入、未引用通配成员及不匹配的导出来源。Verilator 5.054 在直接包属性的显式重导出和未引用通配重导出版本均在 5 ns 失败。本批归组采用 VCS 实测的导出可见性。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 补齐其他 SystemVerilog 语境中通配成员的引入，以及实例层次调用、带方向的本地形式参数和带调用的匹配项。

VNC 从两层转发的失败记录打开候选源码第 16 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，126 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-sva-exports-1044-TOVbCY` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`wildcard/compile.log`、`absent/compile.log`、`wrongOrigin/compile.log`、`verilator-specific/sim.log`、`verilator-wildcard/sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1045

- [x] **跨文件实例层次调用。** 解析静态命名的单个模块实例及其逐级子实例，比较实例声明和最终的属性或序列定义。文件列表记录唯一顶层时，从该顶层发起的 `$root` 和等价相对路径可合组。定向测试覆盖参数覆盖值变化。
- [x] **VCS、Verdi 和 Verilator 对照。** 六条 VCS 失败归为 3、1、1、1 条。相对路径、等价延迟写法和 `$root` 写法均在 5 ns 失败。改目标实例后在相同时刻失败并独立成组。只修改跨文件属性定义后从 5 ns 移至 7 ns。Verdi 导出逐条吻合。Verilator 5.054 的 `$root` 用例在 5 ns 失败。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 实例数组、生成作用域的展开路径、向上层次查找和展开后的参数求值继续核查。

VNC 从绝对路径用例的失败记录打开候选源码第 18 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，127 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-hier-sva-1045-C2Vcbw` 的 `grouped.json`、`[a-f]/sim.log`、`verdi/verified.json`、`desktop/verified.json`、`e/verilator-sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1046

- [x] **实例数组和命名生成层次。** 识别单维常量范围和命名生成循环的常量下标。比较沿途的数组声明、生成循环范围和末端属性。定向用例覆盖负下标及绝对路径与相对路径归并。
- [x] **VCS、Verdi、Verilator 和 VNC 对照。** 八条 VCS 失败归为两组各两条和四组各一条。实例数组与生成循环的等价写法均在 5 ns 失败。改下标或循环范围仍在 5 ns 失败，并独立归组。末端属性改动在 7 ns 失败。Verdi 导出的八条时刻逐项吻合。Verilator 5.054 的生成层次用例在 5 ns 失败。VNC 打开候选源码第 22 行。
- [ ] **剩余覆盖。** 多维实例数组、依赖参数的生成范围、展开后的参数求值和向上层次查找。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

证据见 `/tmp/ww-regression-indexed-sva-1046-Bc6z2S` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`e/verilator-sim.log` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，128 项通过、0 项失败、497 项按夹具配置跳过。见 `/tmp/ww-regression-indexed-sva-1046-Bc6z2S/regression.log`。

### 长期对齐批次 1047

- [x] **多维实例数组与参数化生成范围。** 逐维匹配常量下标。针对命名生成循环，按实例求出整数参数、参数覆盖和本地参数的范围。修改默认参数后，即使调用路径、实例声明和失败时刻一致，范围变化也能独立归组。
- [x] **VCS、Verdi 与桌面验收。** 参数化生成用例的五条失败归为 2、1、1、1 条。Verdi 导出的五条时刻逐条吻合。额外的两个默认参数用例均在 5 ns 失败并独立归组。VNC 从绝对路径用例打开候选源码第 17 行。
- [x] **编译器能力。** VCS T-2022.06-SP2 拒绝多维模块实例数组。Verilator 5.054 的三个多维用例都在 5 ns 失败，归为 2、1 条，分别对应等价路径和切换下标。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 命令行参数覆盖、复杂常量表达式、非单位步长和向上层次查找继续核查。

证据见 `/tmp/ww-regression-parameter-sva-1047-AwZA9V` 的 `vcs-grouped.json`、`verilator-grouped.json`、`defaults-grouped.json`、`a/compile.log`、`verdi/verified.json`、`desktop/verified.json` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，129 项通过、0 项失败、497 项按夹具配置跳过。见 `/tmp/ww-regression-parameter-sva-1047-AwZA9V/regression.log`。

### 长期对齐批次 1048

- [x] **命令行参数覆盖。** 使用文件列表中的 VCS `-pvalue+` 和 Verilator `-G` 求整数参数与生成范围。按实例路径匹配层次覆盖。支持基准和候选共享同一工作区、分别使用不同编译配置的场景。
- [x] **VCS、Verdi 和 Verilator 对照。** 六条同在 5 ns 结束的失败按有效生成范围归为 4、2 条。VCS 实测默认值、顶层覆盖、子实例覆盖和重复覆盖的最终数量均为 2。把子实例覆盖改为 3 后单独归组，并与 Verilator 5.054 的 `-GCOUNT=3` 用例对应。Verdi 导出的五条 VCS 失败逐条吻合。
- [ ] **剩余覆盖。** 非整数覆盖、复杂表达式、非单位步长及跨层次向上查找继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从顶层覆盖用例的失败记录打开候选源码第 17 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，130 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-cli-sva-1048-RBpOtS` 的 `grouped.json`、`verdi/verified.json`、`desktop-retry/verified.json`、`repeat/compile.log`、`changed/sim.log`、`verilator/sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1049

- [x] **生成循环算术及固定步长。** 支持有符号 32 位十进制常量的括号和四则运算、取模，比较实际首末下标与步长。检查下标确实由循环生成。定向用例覆盖等价边界、换步长、逆序和缺失下标。
- [x] **VCS、Verdi 和 Verilator 对照。** 五条 VCS 失败均在 5 ns 结束，归为 2、1、1、1 条。等价写法均生成 0、2、4。切换目标下标、延长生成范围和反转顺序各自成组。Verdi 导出的五条时刻逐条吻合。VCS 拒绝引用未生成的下标 1。Verilator 5.054 在等价改写中同样生成 0、2、4 并在 5 ns 失败。
- [ ] **剩余覆盖。** 位宽和有符号性转换、位运算和向上层次查找继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从等价改写的失败记录打开候选源码第 17 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，131 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-strided-sva-1049-B8776J` 的 `grouped.json`、`verdi/verified.json`、`desktop-retry/verified.json`、`f/compile.log`、`b/verilator-sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1050

- [x] **按诊断实例向上解析 SVA。** 从文件列表记录的顶层逐级核对失败诊断中的实例路径，匹配最近的祖先模块类型、命名实例或可见子实例。比较实际绑定的目标。缓存按调用实例保存，使同一源码行在不同实例下分别归组。
- [x] **VCS、Verdi 和 Verilator 对照。** 四次 VCS 运行的八条失败归为 3、2、1、1、1 条。同一绝对调用在右侧实例等价，在左侧实例改绑到右侧父实例后独立成组。修改父属性延迟后，两侧的失败均从 5 ns 推迟到 7 ns。Verdi 导出的时刻逐条吻合。Verilator 5.054 的向上引用用例首次在 5 ns 失败。
- [ ] **剩余覆盖。** 依赖仿真器展开才能确认的层次构造、复杂位宽转换和位运算继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从右侧实例的失败组打开候选源码第 27 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，132 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-upward-sva-1050-cSDOoy` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/verilator-sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1051

- [x] **SVA 模块绑定。** 从编译文件列表解析按模块类型和层次实例绑定的实例，并按诊断路径核对实际绑定。相同实例与相同接线可合组，改变接线会拆组。绑定模块内的向上引用沿实际 DUT 路径解析。
- [x] **VCS、Verdi 和 VNC。** 五次 VCS 运行的十条失败归为七组。模块绑定和逐实例绑定均在 5 ns 失败并按实际实例合组。改接线后仍在 5 ns 失败且独立归组。父属性延迟改动后在 7 ns 失败。Verdi 的十条时刻逐项吻合，VNC 从逐实例绑定组打开候选源码第 26 行。
- [x] **编译器能力。** Verilator 5.054 运行模块类型绑定用例，首次在 5 ns 报失败。在本轮直接用点号指定目标实例的写法处报语法错误。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** 绑定目标列表、接口和 checker 绑定，以及需要完整展开的参数依赖继续核查。

证据见 `/tmp/ww-regression-bind-sva-1051-zpyorN` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/verilator-sim.log`、`b/verilator-lint.log` 和 `native-rda/oracle.log`。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，133 项通过、0 项失败、497 项按夹具配置跳过。见 `/tmp/ww-regression-bind-sva-1051-zpyorN/regression-final.log`。

### 长期对齐批次 1052

- [x] **绑定目标列表与接口断言。** 解析单行和跨行目标列表，校验各目标实例的声明类型，并保留接口内断言的源码位置。目标列表顺序变化可对应到同一实际绑定。
- [x] **VCS 和 Verdi 对照。** 五次 VCS 运行的九条失败归为六组。模块绑定或列出两侧实例时，两侧均在 5 ns 失败并按实例合组。只列左侧时仅有左侧失败。改接线后仍在 5 ns 失败并分组，改父属性延迟后失败移至 7 ns。Verdi 导出的九条时刻逐条吻合。
- [x] **仿真器限制。** Verilator 5.054 跑通接口模块类型绑定，首次在 5 ns 报失败。本轮冒号目标列表的点号路径处报语法错误。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。
- [ ] **剩余覆盖。** SystemVerilog checker 绑定、展开后才能确认的目标和参数依赖继续核查。

VNC 从目标列表的左侧实例失败组打开候选接口源码第 26 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，134 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-bind-list-sva-1052-ILP0Xx` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/verilator-sim.log`、`b/verilator-lint.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1053

- [x] **checker 绑定与默认时钟。** 识别独立声明的 checker，沿诊断实例解析绑定并保留源码位置。使用作用域内默认 clocking block 的采样事件。支持直接声明和按名称选定的默认时钟。显式与默认时钟相同时可比较等价断言。
- [x] **Verilator 与原生录波对照。** Verilator 5.054 的五条 checker 失败归为 2、1、1、1 条。默认和显式上升沿同在 5 ns 失败，下降沿版在 6 ns 失败，延迟变更版在 7 ns 失败，换接线版仍在 5 ns 并独立归组。本机 VCS T-2022.06-SP2 拒绝测试中的 checker 声明，使用 `svaext` 后仍报语法错误。相同实验的绑定接口版本产生十条 VCS 失败，全部与 Verdi 导出逐条吻合。
- [ ] **剩余覆盖。** 模块内声明的 checker、默认 `disable iff` 和复杂 clocking block 继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从 checker 失败组打开候选 `observer.sv` 第 5 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，135 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-checker-sva-1053-1xdd3r` 的 `verilator-grouped.json`、`vcs-grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/svaext-compile.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1054

- [x] **默认禁用条件。** 归组解析作用域内生效的 `default disable iff`。显式条件优先。直接调用具有显式条件的本地命名属性时，以该属性的条件为准。定向回归覆盖默认条件删除、语义变化和四态等价改写。
- [x] **VCS、Verdi 和 Verilator 对照。** 六次 VCS 运行的 18 条失败归为 8 组。等价的默认与显式条件只在 13 ns 失败。去掉 `holdoff` 后增加 9 ns 失败，显式条件改用逻辑与后再增加 5 ns 失败。带自己禁用条件的本地属性在两种外层默认条件下均只在 13 ns 失败。Verdi 的失败时刻逐条吻合。Verilator 5.054 的两种默认条件分别在 13 ns 和 9 ns 报首条失败。
- [ ] **剩余覆盖。** 跨包与跨实例命名属性继承的默认条件、带副作用的禁用条件及模块内 checker 继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从等价条件的失败组打开候选接口源码第 9 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，136 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-default-disable-1054-TcNGgC` 的 `grouped.json`、`verdi/verified.json`、`desktop-retry/verified.json`、`a/verilator-sim.log`、`c/verilator-sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1055

- [x] **跨作用域命名属性的禁用条件。** 用同一调用解析逻辑查找包属性和实例属性。直接调用的属性有显式禁用条件时，忽略调用端默认条件。无显式条件时沿用调用端默认条件。定向回归同时覆盖无效的被调用端默认条件改动。
- [x] **VCS、Verdi 和 Verilator 对照。** 八次 VCS 运行的 22 条失败归为 10 组。包属性和实例属性各自的显式禁用版本均只在 13 ns 失败。去掉显式条件后，调用端默认条件决定是否在 9 ns 增加一次失败。改变被调用端默认条件的两次运行仍合组。Verdi 导出的 22 条失败时刻逐条吻合。Verilator 5.054 的包属性显式条件和调用端默认条件版本分别在 13 ns 和 9 ns 报首败。
- [ ] **剩余覆盖。** 多层属性调用的禁用条件、带副作用的禁用表达式和模块内 checker 继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从包属性失败组打开候选接口源码第 6 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，137 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-cross-scope-disable-1055-nfY5kY` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/verilator-sim.log`、`c/verilator-sim.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1056

- [x] **多层属性转调的禁用条件。** 沿单一命名属性调用链查找显式 `disable iff`，并识别完整转调表达式外围的括号。整条调用链没有显式条件时采用断言侧的默认条件。
- [x] **VCS 与 Verdi 对照。** 五次 VCS 运行的 12 条失败归为六组。最终属性保留显式条件时，两个不同调用端默认条件和带括号转调都只在 13 ns 失败。去掉显式条件后，较宽松的默认条件额外在 9 ns 失败。Verdi 导出的 12 条失败时刻逐条吻合。
- [x] **仿真器限制。** VCS T-2022.06-SP2 接受单一转调，拒绝本轮把带禁用条件的属性放入 `if` 分支或再加一层显式禁用条件的写法。Verilator 5.054 在本轮两个嵌套包属性版本报 `Unexpected Call` 内部错误。
- [ ] **剩余覆盖。** 带副作用的禁用表达式和模块内 checker 继续核查。原生 DUTRCA 校验仍需要 `VERDI-APEX-RT`。

VNC 从等价转调组打开候选接口源码第 9 行。类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，138 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-nested-disable-1056-qinpTD` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`f/compile.log`、`g/compile.log`、`a/verilator-front.log`、`c/verilator-front.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1057

- [x] **模块内 checker 的归组。** 将 checker 的声明作用域和实例路径对应起来，同名 checker 按所属模块分别解析。归组比较生效的时钟和实例接线。定向测试覆盖同名声明、等价时钟和改接线。
- [x] **Slang 展开和桌面验收。** Slang 11.0.0 成功展开四种写法，并确认左右两侧的 checker 实例路径及源码第 24 行。依据展开结果生成的八条测试记录归为六组。等价时钟分别在两个实例内合组，改边沿和延迟各自成组。VNC 从测试记录打开候选源码第 24 行。
- [ ] **真实仿真验收。** 本机 Verilator 5.054 和 Xcelium 23.09-s013 报告模块内 checker 未实现，VCS T-2022.06-SP2 在实例声明处报语法错误。本批时刻使用定向夹具，因此仍缺原生仿真时序和 Verdi 录波对照。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，139 项通过、0 项失败、497 项按夹具配置跳过。

证据见 `/tmp/ww-regression-local-checker-1057-Fra8X1` 的 `verified-hierarchy.json`、`grouped.json`、`desktop/verified.json`、`a/verilator-front.log`、`a/xrun-console.log`、`a/vcs-compile.log` 和 `regression.log`。

### 长期对齐批次 1058

- [x] **禁用条件调用函数。** 归组比较可解析的函数声明、函数体、实参及函数调用依赖。增加计数副作用的版本，即使仍在 13 ns 失败，也会独立成组。空白改写和等价的显式及默认调用可合组。
- [x] **实测和桌面验收。** 五次 VCS 运行的 12 条失败逐条对应 Verdi 导出的 FSDB 结果。删去 `holdoff` 的版本在左右实例额外于 9 ns 失败。Verilator 5.054 的默认禁用条件版本于 13 ns 报告首条失败，并与 VCS 的同实例显式版本同组。VNC 从该组打开候选 `observer.sv` 第 5 行。
- [ ] **仿真器限制。** VCS T-2022.06-SP2 在本用例的跨包函数用作 `default disable iff` 时未生成仿真程序，关闭 KDB 重试记录了编译器段错误。显式禁用条件的版本可正常运行。原生 DUTRCA 仍缺 `VERDI-APEX-RT` 许可证。

类型检查和构建通过。集中回归覆盖 OpenTitan 和 Nova，140 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-disable-function-1058-UmKW8S` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`a/verilator-sim.log`、`vcs-default-plain/compile.log`、`native-rda/oracle.log` 和 `regression.log`。

### 长期对齐批次 1059

- [x] **旧式函数和 packed 返回值。** 识别函数体内声明的输入端口及 packed 整型返回值。同名类方法按独立作用域处理，也可识别包中的同名函数。定向用例复现两种函数体改动导致的错归组，并确认修复后无关方法的改动仍可合组。
- [x] **VCS、Verdi 和桌面。** 六版同源工程实际运行 VCS，16 条失败归为八组，时刻逐条吻合 Verdi 导出的 12 份 FSDB 报告。旧式声明的空白改写及新增同名类方法仍只在 13 ns 失败，并按实例与基准合组。旧式及 packed 函数删除 `holdoff` 后均额外在 9 ns 失败。VNC 从等价组打开含同名类方法的候选 `observer.sv` 第 5 行。
- [x] **Verilator 复验。** Verilator 5.054 在基准和添加类方法版本首先报告 13 ns 失败，在旧式及 packed 函数删除 `holdoff` 的版本首先报告 9 ns 失败。直接把双位函数返回值用于禁用条件时会发出 `WIDTHTRUNC` 告警。本夹具的高位固定为 0，保留告警运行时，首条失败时刻与 VCS 一致。
- [x] **函数引用的包常量。** 复现只修改函数所读的 `localparam`，函数声明和函数体原样保留。VCS 候选两侧各增加一条 9 ns 失败，此前与 13 ns 基准失败合并。修复及复验见批次 1060。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，141 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-function-1059-D1EfpA` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各版本的 `verilator-sim.log`、`captured/grouped.json` 和 `regression.log`。

### 长期对齐批次 1060

- [x] **禁用函数的包常量依赖。** 保留函数读取的 `parameter` 和 `localparam`，沿初始化表达式解析跨包依赖。支持同一声明中的多个常量。包限定引用与可唯一解析的通配导入可合组。未读取的包常量及被形参或局部声明遮蔽的同名常量不参与归组。
- [x] **原生与桌面验收。** 八次 VCS 运行的 20 条失败归为八组，时刻逐条匹配 Verdi 导出的 16 份 FSDB 报告。基准和两个叶常量改动版分开，改动版在左右实例均新增 9 ns 失败。Verilator 5.054 对基准、包限定引用、形参遮蔽及一个叶常量改动版分别报告 13、13、13、9 ns 的首条失败。VNC 从等价组打开包限定引用版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 将读包常量的表达式改写为带 `begin/end` 的条件分支后，VCS 仍在改动版新增 9 ns 失败，原归组会合并，见 `nested/grouped.json`。局部作用域修复见批次 1061。用户定义常量类型及运行时包变量仍待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-constant-1060-upkNIE` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、四个版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1061

- [x] **过程块中的包常量。** 归组按引用位置处理嵌套和命名 `begin/end` 块，识别 `if/else`、`while` 和 `repeat` 的条件。调用参数沿调用处的作用域解析。同名局部声明只遮蔽其所在块及子块，相邻块仍可读取包常量。批次 1060 的原始复现从两组分为四组。
- [x] **原生与桌面验收。** 七次 VCS 运行的 18 条失败归为十组，时刻逐条对应 Verdi 导出的 14 份 FSDB 报告。更改包常量时，两个读包常量的版本都额外在 9 ns 失败，局部遮蔽版本仍在 13 ns 失败。Verilator 5.054 对四个版本分别报告 13、9、13、9 ns 的首条失败。VNC 从条件等价组打开候选 `observer.sv` 第 5 行。另用 VCS 确认 `while` 和 `repeat` 分别将基准及改动版分开。
- [ ] **覆盖边界。** 读取包常量的 `for` 循环已用真实 VCS 复现。候选新增 9 ns 失败，原先合入基准组，循环作用域修复见批次 1062。`case` 和用户定义类型仍需核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-block-1061-y1YCpT` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`loops/`、`for-loop/grouped.json` 和 `regression.log`。

### 长期对齐批次 1062

- [x] **`for` 循环中的包常量。** 分别识别初始化、条件、步进和循环体的引用。循环头声明的整型变量只在当前循环范围内遮蔽包常量。无 `begin/end` 的循环体可包含完整 `if/else`。定向回归覆盖一个声明中的多个循环变量、循环内调用实参、循环后重新读取外层包常量。原始 VCS 复现由两组分为四组。
- [x] **原生与桌面验收。** 九次 VCS 运行的 24 条失败归为 14 组，时刻逐条对应 Verdi 导出的 18 份 FSDB 报告。三种读取包常量的改动各在左右实例增加 9 ns 失败。循环变量遮蔽版本仍在 13 ns 失败并合组。Verilator 5.054 五个版本的首条失败分别为 13、9、13、9、9 ns。VNC 从循环条件等价组打开候选 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 已用 VCS 复现 `case` 选择条件读取包常量时的错归组。候选新增 9 ns 失败，原先合入基准组，修复见批次 1063。用户定义类型仍待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-for-1062-RNIln7` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`case/grouped.json`、各版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1063

- [x] **`case` 中的包常量。** 归组解析选择表达式、分支标签、三元表达式和 `case inside` 范围。分支块中的局部声明只遮蔽块内引用。定向回归覆盖 `case`、`casez`、`casex`、`case inside` 及无冒号的 `default`。原始 VCS 复现由两组分为四组。
- [x] **原生与桌面验收。** 九次 VCS 运行的 24 条失败归为 14 组，时刻逐条对应 Verdi 导出的 18 份 FSDB 报告。三种包常量改动各在左右实例增加一条 9 ns 失败。局部遮蔽版仍在 13 ns 失败并合组。Verilator 5.054 五个版本的首条失败分别为 13、9、9、9、13 ns。VNC 从等价选择表达式组打开候选 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 用户定义类型的包常量已用 VCS 复现。将声明改为 `typedef bit mask_t` 后，候选仍新增 9 ns 失败，原先合入基准组，修复见批次 1064。模式绑定的 `case matches` 也需局部作用域支持。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-case-1063-Jc7Wqu` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`typed/grouped.json`、各版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1064

- [x] **整型类型别名依赖。** 禁用函数引用有类型的包常量时，归组沿 `typedef` 链解析底层整型和 packed 维度里的常量。限定类型名和可唯一解析的包导入可合组。初值改动和仅位宽改动均独立归组。原始 VCS 复现由两组分为四组。
- [x] **原生与桌面验收。** 五次 VCS 运行的 14 条失败归为六组，时刻逐条对应 Verdi 导出的十份 FSDB 报告。初值从 2 改为 0，或底层位宽从 2 缩为 1，均在左右实例额外于 9 ns 失败。Verilator 5.054 对基准、初值改动、宽度改动和包限定写法分别报告 13、9、9、13 ns 的首条失败。VNC 从等价类型组打开候选 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** VCS 复现枚举成员值从 2 变为 0 后，候选增加 9 ns 失败且原先合入基准组，修复见批次 1065。其他复合类型待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-typedef-1064-RKV3Nw` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`enum/grouped.json`、各版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1065

- [x] **枚举成员依赖。** 解析包级 `typedef enum` 的底层类型、显式初始化和隐式递增。函数可直接读取成员或通过有类型的 `localparam` 读取。未引用成员的修改在所用成员有独立初值时可保持同组。原始 VCS 复现由两组分为四组。
- [x] **原生与桌面验收。** 八次 VCS 运行的 22 条失败归为十组，时刻逐条对应 Verdi 导出的 16 份 FSDB 报告。显式值和等价的十进制隐式递增保持同组。改显式值、改隐式递增的前项或改直接引用的成员，均在左右实例额外于 9 ns 失败。Verilator 5.054 五个版本的首条失败分别为 13、13、9、9、9 ns。VNC 从等价组打开隐式递增版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** VCS 用 `MASK[2]` 展开两个成员时，修改起始值会让候选额外在 9 ns 失败，原先合入基准组，修复见批次 1066。其他复合类型继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-enum-1065-0VycAR` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`ranged/grouped.json`、各版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1066

- [x] **区间展开的枚举成员。** 覆盖计数、显式升降序、单成员区间、范围后的隐式成员及符号起始值。展开后的成员依赖可跨包追踪。原始 VCS 复现从两组分为四组。
- [x] **原生与桌面验收。** 11 次 VCS 运行的 30 条失败归为八组，时刻逐条对应 Verdi 导出的 22 份 FSDB 报告。计数、升序、降序、指定同一所用值的手写展开均保持同组。改起始值后，两个实例分别新增一条 9 ns 失败。Verilator 5.054 六个版本的首条失败为 13、9、13、9、9、9 ns。VNC 从等价组打开手写展开版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 从源码建立索引时，每个枚举的范围展开以 4096 个成员为限，避免少量文本触发无界分配。其他复合类型仍待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-ranged-enum-1066-MUOTNR` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各版本的 `verilator-sim.log` 和 `regression.log`。

### 长期对齐批次 1067

- [x] **Packed struct 常量字段归组。** 单字段读取比较该字段类型和初始化值。支持位置式、命名和 `default` 初始化，支持包限定名与类型别名。改变实际读取的字段会拆组。无关字段改动、命名顺序调整和等价初始化保持同组。
- [x] **原生与桌面验收。** 五个命名或默认初始化的 VCS 版本产生 12 条失败，按实例归为四组。两个位置式初始化版本产生六条失败，按实例和字段值归为四组。18 条失败逐条匹配 Verdi 导出的 14 份 FSDB 报告。只改实际读取的字段时，两个实例各新增一条 9 ns 失败。七个 Verilator 5.054 版本的首条失败时刻与 VCS 对应。VNC 从等价组及位置式基准组打开相应的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批覆盖单层字段。具名嵌套 struct 见批次 1068。匿名结构成员、union、重复赋值模式和完整结构跨包比较仍待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。最终集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。变更前后的证据见 `/tmp/ww-regression-sva-struct-1067-Pz3EYC` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`positional/` 和 `regression-final.log`。

### 长期对齐批次 1068

- [x] **具名嵌套 packed struct 常量。** 沿完整字段路径核对包常量，并在每层使用声明该字段的包解析类型。命名、位置式和 `default` 可在不同层组合。叶字段的类型和值相同时，改变无关内层或外层字段仍可归入同组。
- [x] **原生与桌面验收。** 六个 VCS 版本的 14 条失败归为四组，并逐条匹配 Verdi 导出的 12 份 FSDB 报告。只改叶字段值时，左右实例分别新增一条 9 ns 失败。六个 Verilator 5.054 版本的首条失败时刻与 VCS 对应。VNC 从等价组打开包限定版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 将内层类型改为字段内联的匿名 packed struct 后，两次真实 VCS 运行复现错归组，证据见 `inline/grouped.json`，修复见批次 1069。union、重复赋值模式和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。最终集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-nested-struct-1068-SgKLok` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`inline/`、各仿真日志和 `regression-final.log`。

### 长期对齐批次 1069

- [x] **内联匿名 packed struct 字段。** 按括号和花括号边界读取包声明，递归解析匿名字段，沿原字段路径比较叶字段类型和值。具名和内联写法支持同一归组。原始 VCS 复现从两组分为四组，命名、位置式和 `default` 初始化复验通过。
- [x] **原生与桌面验收。** 七个 VCS 版本的 16 条失败归为四组，逐条匹配 Verdi 导出的 14 份 FSDB 报告。只改叶字段的版本在左右实例各新增一条 9 ns 失败。七个 Verilator 5.054 版本的首条失败时刻与 VCS 对应。VNC 从等价组打开包限定版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批解析包级 typedef 中的内联 packed struct 成员。直接匿名声明和重复赋值模式见批次 1070。union 和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。最终集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-inline-struct-1069-k34Gvk` 的 `original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression-final.log`。

### 长期对齐批次 1070

- [x] **直接匿名 packed struct 常量。** 包级 `parameter` 和 `localparam` 可直接记录匿名结构字段，在字段投影时沿类型和初始化逐层解析。具名和直接匿名写法读取相同叶值时可合组。
- [x] **重复赋值模式。** 十进制重复次数与字段总数必须对应。用 `'{2{1}}` 或等价手写展开均可取到相同字段值，修改重复值会独立归组。
- [x] **原生与桌面验收。** 七个结构声明版本产生 16 条 VCS 失败，三个重复赋值版本产生八条失败。两组实验分别归为四组，合计 24 条失败逐条匹配 Verdi 导出的 20 份 FSDB 报告。八个 Verilator 5.054 版本的首条失败与 VCS 对应。VNC 从等价组打开包限定候选 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 符号重复次数和使用定宽位模式初始化的 packed union 见批次 1071。按类型设置默认值和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-direct-struct-1070-wX2PxM` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`repeated/`、各仿真日志和 `regression.log`。

### 长期对齐批次 1071

- [x] **符号重复次数。** 解析由包级有符号 `int` 或 `integer` 常量构成的重复次数表达式。包限定符号和可唯一解析的本包符号可与等值字面量合组。
- [x] **Packed union 成员。** 对用定宽已知位模式初始化的无标签 packed union，按共用位和所读成员类型归组。VCS 对本轮单成员命名赋值模式报 `IAP` 并拒绝生成仿真程序。
- [x] **原生与桌面验收。** 四个重复次数版本和两个 union 版本合计产生 16 条 VCS 失败，逐条匹配 Verdi 导出的 12 份 FSDB 报告。六个 Verilator 5.054 版本的首条失败时刻与 VCS 对应。VNC 从等价组打开使用包限定次数的候选 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** Union 的 X/Z 和整型成员位宽转换见批次 1072。复杂初始化、按类型设置默认值和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-repeat-union-1071-7D279Z` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`packed-union/`、各仿真日志及 `regression.log`。

### 长期对齐批次 1072

- [x] **四态 packed union 读取。** 按成员类型和位宽归一化文字位模式。二进制和十六进制写出的等值 X 保持同组，X 与 Z 独立归组。VCS 读取 `bit` 成员时 X/Z 转为 0。另用五次 VCS 运行核实四位成员中无符号 X 零扩展为 `000x`，有符号 X 和无基数 `'x` 扩展为 `xxxx`。
- [x] **原生与桌面验收。** 八个 VCS 版本有 26 条失败，逐条匹配 Verdi 导出的 16 份 FSDB 报告。六个 Verilator 5.054 版本完成仿真，其中两个混合类型 union 常量通过 `bit` 成员读取时保留 X/Z，首条失败为 13 ns。VCS 对应版本首条失败为 9 ns。按 Verilator 编译上下文读入原生日志时，X、Z、0 的记录正确分为三组。VNC 从等价 X 组打开十六进制版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批覆盖可确认位宽的 `bit`、`logic`、`reg` 成员和可解析类型别名的字面量初始化。符号范围见批次 1073。复杂初始化和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。最终集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-xz-1072-eOkknq` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`widths/`、`verilator-grouped.json`、各仿真日志和 `regression-final.log`。

### 长期对齐批次 1073

- [x] **符号范围及截断。** 支持使用有符号 `int` 或 `integer` 包常量进行算术求值，并保留 packed 维度的上下界。两种算术写法计算出相同范围且成员值相同时可合组。只改宽度常量将 `2'bx0` 从 `x0` 截断为 `0` 后，候选新增 9 ns 失败并独立归组，与显式一位 0 的版本同组。
- [x] **原生与桌面验收。** 六个 VCS 版本的 18 条失败逐条匹配 Verdi 导出的 12 份 FSDB 报告。六个 Verilator 5.054 版本从所读 `logic` 成员得到相同的位模式和首条失败时刻，宽度改动版报告 `WIDTHTRUNC`。VNC 从等价组打开算术范围写法的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 包常量引用初始化见批次 1074。依赖复杂类型或运算的范围、其他非字面量初始化和完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-width-1073-9vvf2l` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1074

- [x] **包常量初始化。** 沿包常量引用链逐级执行已解析的 packed 位宽和符号转换，再比较 union 成员值。直接字面量、包限定引用、两级常量引用所得 `x0` 同组。只改常量位值的候选新增 9 ns 失败并独立归组。有符号和无符号的一位 X 扩展为 `xx` 和 `0x`，分别归组。
- [x] **原生与桌面验收。** 七个 VCS 版本的 16 条失败逐条匹配 Verdi 导出的 14 份 FSDB 报告。七个 Verilator 5.054 版本的所读 `logic` 值和首条失败时刻与 VCS 对应，两个一位扩展版本报告 `WIDTHEXPAND`。VNC 从等价组打开包限定初始化的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 对引用加显式类型转换后，VCS 实测曾复现错合组，修复见批次 1075。复杂表达式及完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-symbol-1074-Uh3pQO` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`cast/`、各仿真日志和 `regression.log`。

### 长期对齐批次 1075

- [x] **显式 packed 转换。** 解析直接或包限定的类型别名，以及定宽和有符号性转换。等价的转换和字面量保持同组。中间转换先把 `x0` 截断为一位 0，再赋给两位 union 时，候选会新增 9 ns 失败并独立成组。嵌套的 `signed'` 和 `unsigned'` 分别得到 `xx` 和 `0x`，两者分别归组。
- [x] **原生与桌面验收。** 八个 VCS 版本的 22 条失败逐条匹配 Verdi 导出的 16 份 FSDB 报告。八个 Verilator 5.054 版本读取的 `logic` 成员值和首条失败时刻与 VCS 对应。VNC 从等价组打开包限定类型转换版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 位拼接和重复拼接见批次 1076。其他复杂表达式和完整结构比较仍需核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-cast-1075-USyDJl` 的 `before.json`、`original-repro-fixed.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1076

- [x] **位拼接及重复拼接。** 归组按每个操作数自身宽度拼接并保留 X/Z，支持嵌套、包限定引用、符号重复次数和作为拼接一部分的零次重复。拼接结果按无符号处理，单个有符号一位 X 拼接后读为 `0x`。
- [x] **原生与桌面验收。** 十个 VCS 版本的 24 条失败归为八组，逐条匹配 Verdi 导出的 20 份 FSDB 报告。普通及嵌套拼接与 `x0` 字面量同组，重复拼接与手写 `xx` 同组。改动所读符号的版本在两个实例额外于 9 ns 失败。七个 Verilator 5.054 版本的所读 `logic` 位值与首条失败时刻与 VCS 对应。VNC 从等价组打开包限定引用版的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批要求拼接操作数可求出自身宽度。一维位选见批次 1077。算术表达式及完整结构比较继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-concat-1076-pjv5si` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1077

- [x] **一维 packed 常量选位。** 按声明范围和方向解析单个位选、固定部分选位以及 `+:`、`-:`。支持包限定名和整型常量下标。两种仿真器都确认本轮部分越界的 `logic`、`bit` 常量赋给四态 union 成员时产生 X。
- [x] **原生与桌面验收。** 十个 VCS 版本的 22 条失败归为四组，逐条匹配 Verdi 导出的 20 份 FSDB 报告。不同选法与 `x0` 字面量同组。所选位变为 0 时，两个实例在 9 ns 各新增一条失败并拆组。八个 Verilator 5.054 版本的 `logic` 成员值和首条失败时刻与 VCS 对应。VNC 从同组结果打开包限定的 indexed part-select 版本的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 多维选位见批次 1078。算术表达式及完整结构比较仍待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-select-1077-YqT6XC` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1078

- [x] **多维 packed 选位。** 支持逐维整数选位、选取整个内维元素以及最后一维操作上的固定或 indexed part-select。按各维自己的升降序及跨度计算结果。外维和内维的等价写法读到 `x0` 时同组，改动实际源位得到 `00` 时独立成组。
- [x] **原生与桌面验收。** 十个 VCS 版本的 22 条失败归为四组，逐条匹配 Verdi 导出的 20 份 FSDB 报告。九个 Verilator 5.054 版本完成仿真。固定内维部分越界的 `SRC[2][2:1]` 在 VCS 中得到 `x0`，在 Verilator 中得到 `00`。额外 Verilator 用例确认被选内维的有效位为 1 时结果为 `01`。同一 Verilator 组的两条失败均在 9 ns，VNC 从等价组打开包限定选位版本 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 计算值作为动态下标、其他 Verilator 越界形态和算术表达式仍待核查。完整 packed struct 比较见批次 1079。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。最终集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-union-multiselect-1078-45cmfv` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`verilator-grouped.json`、各仿真日志和 `regression-final.log`。

### 长期对齐批次 1079

- [x] **完整 packed struct 比较。** SVA 读取整个包级常量时，按声明顺序和类型归一化全部字段，支持嵌套具名和匿名结构。命名顺序调整、位置式和 `default` 初始化计算得到相同值时同组。改外层 `spare` 或内层 `tag` 后分别读到 `101` 和 `110`，都新增 9 ns 失败且独立成组。
- [x] **原生与桌面验收。** 七个 VCS 版本的 18 条失败归为六组，逐条匹配 Verdi 导出的 14 份 FSDB 报告。七个 Verilator 5.054 版本的整个结构值和首条失败时刻一致。VNC 从等价组打开包限定的匿名结构用例 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批覆盖可求值的 packed 向量字段与嵌套 struct。同布局结构常量的整体引用见批次 1080。带 union 的整体值和字段类型默认赋值仍需核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-whole-struct-1079-nC3RZp` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1080

- [x] **完整结构常量引用。** 同布局 packed struct 常量支持同包或跨包的多级复制。归组逐层核对字段顺序、类型和结构有符号性，可将引用和等价直接初始化放入同一组。
- [x] **原生与桌面验收。** 七个 VCS 版本的 18 条失败归为六组，逐条匹配 Verdi 导出的 14 份 FSDB 报告。改动引用链上的外层字段或嵌套字段，分别读到 `101` 和 `110` 并新增 9 ns 失败。七个 Verilator 5.054 版本的结构值和首条失败时刻一致。VNC 从等价组打开跨包限定候选的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 不同布局之间的位重解释、带 union 的整体值及字段类型默认赋值继续核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-struct-reference-1080-BTQXtE` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志和 `regression.log`。

### 长期对齐批次 1081

- [x] **带 union 的完整 packed 常量比较。** 比较无标签 packed union 的共享位值、成员类型和布局，支持嵌套在 packed struct 中的 union 及同布局常量复制。VCS 探针确认四态外层结构保留共享位的 X，整个结构为二态时把 X 转为 0。
- [x] **原生与桌面验收。** 九个 VCS 版本的 26 条断言失败归为 12 组，逐条匹配 Verdi 导出的 18 份 FSDB 报告。九个 Verilator 5.054 版本的整体常量值和首条失败时刻与 VCS 一致。VNC 从等价组打开包限定候选的 `observer.sv` 第 5 行。
- [ ] **覆盖边界。** 本批核查等宽 packed 向量成员。不同布局的位重解释及字段类型默认赋值待核查。原生 DUTRCA 对照仍受 `VERDI-APEX-RT` 许可证限制。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan 和 Nova，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-whole-union-1081-Yq8jgs` 的 `grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`state-probes/`、各仿真日志和 `regression.log`。

### 长期对齐批次 1082

- [x] **跨布局赋值与字段类型默认值。** SVA 整体读取 packed struct 或无标签 packed union 时，归组求出源值，再按目标宽度截断或扩展并保留目标布局。支持直接字面量、常量引用和显式 packed 聚合类型转换。结构赋值模式支持向量字段按内建位型或 typedef 取默认值，显式字段名优先。VCS 探针核对了源类型的符号扩展、typedef 的索引方向、维数、符号以及跨包类型键。
- [x] **原生与桌面验收。** 十一个 VCS 版本的 30 条失败与 Verdi 导出的 22 份 FSDB 报告逐条匹配。归组从 22 组降为 8 组。每个实例内 7 个等价版本合组，`0x00`、`zz00` 和 `0000` 形成其余组。VNC 从合组结果打开显式类型转换版本的 `observer.sv` 第 5 行。
- [ ] **仿真器与覆盖边界。** Verilator 5.054 可运行的十个版本，其聚合值和首条失败时刻与 VCS 一致。Verilator 拒绝将此处的 typedef 作为赋值模式类型键，报 `Assignment pattern key 'high_t' not found as member`。跨布局赋值后再读取单个字段、非向量类型键和有标签 union 的归组尚待核查。原生 DUTRCA 默认拒绝本次带 FSDB-Gate 的波形。按工具提示启用 FSDB-Gate 追踪后，DUTRCA 进入手工模式，随后因 `VERDI-APEX-RT` 许可签出失败而退出。

类型检查、构建和空白检查通过。集中回归覆盖真实 OpenTitan/Nova 录波和三项优先缺陷，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-packed-layout-1082-Flvf2N` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、各仿真日志、`match-sim.log`、`qualified-default-sim.log`、`native-rda/oracle-gate.log` 和 `regression-final.log`。

### 长期对齐批次 1083

- [x] **跨布局赋值后的字段归组。** 支持从字面量、常量复制和类型转换后的 packed 值中读取单个向量字段。沿目标结构的字段顺序定位区间，沿无标签 union 读取共享位。等价的字段类型和值可以合组，未读取的字段可独立变化。无法求值的路径仍保留相关常量，防止只按原表达式拼写合组。
- [x] **原生录波和桌面。** 十二个 VCS 版本的 32 条断言失败逐条匹配 Verdi 导出的 24 份报告。旧实现会混合读取 `xx`、`0x` 和 `zz` 的写法。现在左右实例各自把七个 `xx` 版本合组，`0x`、`zz` 和 `00` 可分开。VS Code VNC 从合组打开显式转换版本的 `observer.sv` 第 5 行。
- [ ] **仿真器与覆盖边界。** 十二个 Verilator 5.054 版本的首条失败时刻都与 VCS 一致。嵌套 union 的二态成员打印值有区别，Verilator 折叠为 `xx`，VCS 读取为 `00`。选中字段后的位切片、整个子结构读值以及有标签 union 继续核查。原生 DUTRCA 的许可证限制见批次 1082。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-packed-projection-1083-8WTWpv` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1084

- [x] **字段位选和子结构归组。** 支持常量下标、固定切片、递增或递减 indexed part-select 及逐维选位。比较选中的位和剩余维度。下标受局部声明遮蔽时保留原表达式。整个子结构比较自身布局和位值，容许外层字段独立变化。
- [x] **原生与桌面验收。** 十七个 VCS 版本的 46 条断言失败逐条匹配 Verdi 导出的 34 份报告，归组从 34 组降至 18 组。固定和 indexed part-select 以及多维读取相同值的六个版本在每个实例内合组。VS Code VNC 从合组结果打开 `+:` 用例的 `observer.sv` 第 5 行。
- [ ] **仿真器与覆盖边界。** 十七个 Verilator 5.054 版本的首条失败时刻均与 VCS 一致。四态父结构中的二态子结构在 VCS 打印 `0001`，在 Verilator 打印 `xz01`，两者在 9 ns 首次失败。对照的已知零用例在 13 ns 首次失败。将父结构改为全二态后，VCS 也在 13 ns 首次失败。依赖运行时变量的下标、有标签 union 和原生 DUTRCA 的对应验收仍待继续。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-packed-selected-1084-hAL6CD` 的 `before.json`、`grouped.json`、`verdi/verified.json`、`desktop/verified.json`、`all-bit-parent/sim.log` 和 `regression-final.log`。

### 长期对齐批次 1085

- [x] **二态字段按读取表达式归组。** VCS 的混合 packed struct 和无标签 union 保留 `===` 比较中的底层 X/Z。归组按相同规则处理字段与位切片。直接 `$isunknown` 按二态值处理，全二态父聚合也按二态赋值处理。十五个 VCS 版本的 50 条失败从 8 组修正为 14 组，逐条匹配 Verdi 导出的 30 份报告。
- [x] **Packed tagged union 的活动标签。** 包级 `const` 比较成员布局、活动标签及对应向量载荷。六个 VCS 版本的 18 条失败逐条匹配 Verdi 导出的 12 份报告。三个等价输入分别在左右实例合组。改载荷、切换标签和 `void` 标签分别归组。VNC 在两套用例中均从合并后的失败项跳到 `observer.sv` 第 5 行。
- [ ] **仿真器与覆盖边界。** Verilator 5.054 在二态字段的 15 个用例中有 4 个首次失败时刻比 VCS 晚 4 ns，涉及 `$isunknown` 在 X/Z 上的折叠和全二态父结构。VCS 使用 `-lca` 编译了 tagged `const` 与 `matches tagged`，对应 tagged `localparam` 报非恒定表达式。Verilator 拒绝本次 tagged union 构造。聚合载荷、更多二态转换表达式及原生 DUTRCA 仍待核查。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，142 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-regression-sva-bit-context-1085-a1P8EY` 的 `verdi/verified.json`、`desktop/verified.json`、`native-bit/`、`bit-select/`、`native-tag/`、`tagged/` 和 `regression.log`。

### 长期对齐批次 1086

- [x] **同步逻辑条件。** 支持手册附录 D 的按位同或写法 `~^` 和 `^~`，包含嵌套与时间偏移。匹配带连字符或点的转义信号名，包括 FSDB 尾部的 HDL 标识符终止空格。对于同步、无时钟或周期触发的槽末条件比较，选区终点已恢复相等时按启用区间分别报告。持续失配时保留原版的区间合并。
- [x] **原生与桌面验收。** Verdi T-2022.06-SP2 对实际 VCS FSDB 输出的 12 条有效规则及 32 条选区和时移变体，与 Workbench 的独立和 SDK 两种 FSDB 读者逐条匹配。相同的 44 条有效规则用 Verilator VCD 重放也匹配。Verilator 将转义名写入 VCD 时省略了反斜杠，VCD 规则按实际记录名设置。VS Code VNC 从保存的比较工程显示 `tb.diff` 的 1–3 ns 和 7–11 ns 两段差异。
- [ ] **剩余覆盖。** 同一 VCS 夹具未录出 packed 多维名，原生 nCompare 对两条对应条件报找不到信号。另有四条未将整个选位写在引号内的规则被原版判为非法，Workbench 的诊断内容仍待核对。异步条件、时钟或周期叠加的剩余规则继续按清单跟踪。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，143 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-verdi-condition-1086-UcpssD` 的 `workbench-new-independent-verified.json`、`workbench-sdk-verified.json`、`matrix-independent-verified.json`、`matrix-sdk-verified.json`、`vcd-verified.json`、`vcd-matrix-verified.json`、`desktop/verified.json` 和 `regression-final.log`。

### 长期对齐批次 1087

- [x] **数组元素与选位条件。** 按 nCompare 规则将相邻的未加引号单级选位绑定到录制信号。完整引号内的多维名称可选择已录制的 packed 行、unpacked 元素、元素位和切片。用 VCS `$fsdbDumpvars(0,tb,"+all")` 确认录波包含多维行与负下标。
- [x] **条件规则诊断。** 非法表达式和缺失操作数返回 `101`，保留规则行号。缺失操作数使用原始拼写和 `GOLDEN` 或 `SECONDARY` 波形归属。VS Code VNC 显示了同一个有效数组规则的 1–3 ns 与 7–11 ns 差异，以及缺失元素规则的第 4 行诊断。
- [x] **仿真对照。** 24 条主规则由 14 条匹配提升为 24 条匹配，9 条语法与缺失操作数变体也全部匹配本机 Verdi。独立和 SDK 两种 FSDB 读者均通过 33 条。Verilator VCD 中可对应的 29 条均匹配。
- [ ] **覆盖边界。** 本次 Verilator 将二维 packed 信号写为单个 `[7:0]`，四条需要原始 packed 行的规则由 VCS FSDB 验收。运行时下标和 indexed part-select 在本机 Verdi 的条件规则中被当作录制名称查找，本批对照了缺失名称诊断。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，144 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-array-conditions-1087-XZInEA` 的 `before-verified.json`、`workbench-new-independent-verified.json`、`workbench-sdk-verified.json`、`syntax-independent-verified.json`、`syntax-sdk-verified.json`、`vcd-verified.json`、`vcd-syntax-verified.json`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1088

- [x] **条件声明与清除。** `-when` 保留声明时的大小写设置和作用域。用无参数的 `-when` 清除条件。空表达式、缺少波形选择符后的表达式、打开波形前声明有效条件，分别返回原版的 `101` 和声明行号。
- [x] **触发器诊断顺序。** 配对时或执行比较时发现只有单侧启用触发器，返回位于 `cmpCompare` 的 `101`。缺失信号、非一位数字时钟和周期范围错误可以优先报告。VNC 验证了关闭忽略大小写后仍按原条件比较，以及单侧触发在第 5 行报错。
- [x] **仿真对照。** 用批次 1087 的实际 VCS FSDB 和 Verilator VCD 对照。25 条主规则从 15 条匹配提升至全部匹配。九条附加规则中有八条在两种 FSDB 读者上匹配。可独立重放的 33 条 Verilator VCD 规则全部匹配。
- [ ] **剩余覆盖。** 一侧只有 `-when`、另一侧为非零周期采样的规则仍由原生 nCompare 执行。本次已得到原版报告，独立重放仍待实现。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，144 项通过、0 项失败、497 项按夹具配置跳过。前一批次的 33 条数组规则复验通过。证据见 `/tmp/ww-ncompare-condition-lifecycle-1088-a7gQbM` 的 `before-verified.json`、`workbench-new-independent-verified.json`、`workbench-sdk-verified.json`、`extras-independent-verified.json`、`extras-sdk-verified.json`、`vcd-verified.json`、`vcd-extras-verified.json`、`desktop/verified.json`、`previous/` 和 `regression-final.log`。

### 长期对齐批次 1089

- [x] **纯条件与非零周期独立重放。** 槽末比较支持一侧只使用 `-when`，另一侧使用非零周期。按出现顺序配对条件区间与周期窗，保留两侧端点。周期窗可检查稳定性，条件侧仅按配对状态报告耗尽。在多信号规则中保留后续差异的条件端点。
- [x] **仿真和桌面验收。** 用实际 VCS FSDB 和 Verilator VCD，对照 Verdi T-2022.06-SP2 的 32 条主规则、12 条晚开启及重开规则、16 条双信号规则。独立 FSDB、SDK FSDB 和 VCD 的值差异、稳定性与耗尽记录均匹配。VNC 用保存的工程独立显示基准 3–7 ns、待测 0–1 ns 的差异和基准 3–15 ns 的 `533`。
- [ ] **剩余覆盖。** 有序槽内变化模式、纯条件与时钟触发混用，以及更复杂的多窗口组合仍待独立对照。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，145 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-mixed-condition-1089-xugMsD` 的 `workbench-new-independent-implicit-verified.json`、`workbench-sdk-implicit-verified.json`、`extras-independent-all-verified.json`、`multiple-independent-all-verified.json`、`extras-sdk-all-verified.json`、`multiple-sdk-all-verified.json`、`vcd-rules-all-verified.json`、`vcd-extras-all-verified.json`、`vcd-multiple-all-verified.json`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1090

- [x] **纯条件与非零周期的有序比较。** `-glitch T` 可独立重放。条件窗与周期窗按顺序配对，取各自采样 tick 的最后一笔值。差异详情保留同刻有序变化。纯条件侧恢复原值的毛刺不触发周期稳定性检查。宽度为 2 ns 的周期窗仍能检出其中的毛刺。
- [x] **VCS、Verdi 与桌面。** 64 条规则在独立和 SDK 两种 FSDB 读者上均匹配原版差异、稳定性和耗尽记录。矩阵覆盖两侧互换、0–2 ns 周期窗、不同的门控开启时刻、时移和多信号。VNC 从保存的工程显示待测 3 ns 的 `01 → 10`，基准 9–12 ns、待测 3–4 ns 的差异，以及基准 9–15 ns 的 `533`。
- [ ] **录波与覆盖边界。** Verilator VCD 重放 60/64 条匹配。剩余四条的差异限于 `tb.pulse`。VCD 只录到该信号的初始 0，VCS FSDB 保留窗内 `0 → 1 → 0`，原版因此报告 `532` 及后续 `533`。纯条件与时钟触发混用仍待独立验收。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，145 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-ordered-when-cycle-1090-Z58QVe` 的 `workbench-new-independent-all-verified.json`、`extras-independent-all-verified.json`、`rules-sdk-all-verified.json`、`extras-sdk-all-verified.json`、`vcd-rules-all-verified.json`、`vcd-extras-all-verified.json`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1091

- [x] **纯条件与时钟触发独立重放。** 一侧仅声明 `-when`，另一侧可使用 `-clock`。复用波形时钟边沿读取，根据边沿和取样偏移按顺序与条件区间配对。报告保留两侧时刻，时钟侧按建立窗和保持窗报告 `530`、`531`，触发耗尽报告 `533`。
- [x] **VCS、Verdi 与桌面。** 80 条主规则和变体均与 Verdi T-2022.06-SP2 的原版报告匹配，两种 FSDB 读者结论一致。覆盖上升沿、下降沿、双边沿、两侧互换、时移、采样偏移和保持窗毛刺。另有一条真实 FSDB 建立窗探针验证 `530`。VNC 从保存的工程显示条件侧 3–7 ns、9–12 ns 配对时钟侧 4–5 ns、8–9 ns，并显示基准 9–15 ns 的 `533`。
- [ ] **录波与覆盖边界。** Verilator VCD 重放 78/80 条匹配。两条 VCD 缺少保持窗内的同 tick 毛刺，由 VCS FSDB 验收。更多跨波形时钟、时钟数不足时的边界，以及数组聚合仍待核对。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，145 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-condition-clock-1091-wGtKuf` 的 `workbench-new-independent-all-verified.json`、`extras-independent-all-verified.json`、`rules-sdk-all-verified.json`、`extras-sdk-all-verified.json`、`vcd-rules-all-verified.json`、`vcd-extras-all-verified.json`、`setup-check-all-verified.json`、`desktop/verified.json` 和 `regression.log`。

### 长期对齐批次 1092

- [x] **跨波形时钟与耗尽。** 用边沿分布不同的两侧录波核对 `-clock G:`、`-clock S:`、时移、选区错过末个边沿及无边沿时钟。64 条跨波形规则和 14 条标量耗尽变体匹配原版，保留双方的取样时刻以及 `533` 的侧别和区间。
- [x] **数组聚合。** 复用已录制元素的聚合读取，支持纯条件与时钟组合中的数组比较。14 条数组规则及 16 条建立窗、保持窗和时移变体与 Verdi T-2022.06-SP2 一致。VNC 显示 `tb.lane[0:1]` 从 `0000` 到 `0111` 的差异，基准窗口为 3–7 ns，待测取样为 4 ns，待测耗尽为 4–15 ns。
- [x] **多后端实录。** 108 条规则在独立 FSDB 读者、SDK 读者和 Verilator VCD 上均匹配原版。
- [ ] **剩余覆盖。** 不同时间精度、条件与时钟同时引用对侧录波、以及跨多个比较选区的组合仍待扩展验收。

类型检查、构建和空白检查通过。集中回归覆盖 OpenTitan、Nova 和三项优先缺陷，145 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-cross-clock-1092-L8af10` 的 `rules-final-all-verified.json`、`extras-final-all-verified.json`、`widths-final-all-verified.json`、`*-sdk-final-all-verified.json`、`vcd-*-final-all-verified.json`、`desktop/verified.json` 和 `regression-final.log`。

### 长期对齐批次 1093

- [x] **混合精度的跨波形门控与时钟。** `-when` 和 `-clock` 分别按使用触发器一侧的 tick 投影。保持窗、建立窗、取样偏移及差异端点按该侧精度处理。`533` 的开始时刻使用该侧最近一次可配取样或选区起点。原版报告可保留未对齐到本侧 tick 的耗尽终点。
- [x] **VCS、Verilator 与桌面。** 用 1 ns 与 100 ps 实录互换基准侧和待测侧。96 条含本侧或对侧信号、0 或 500 ps 时移、单选区或双选区的规则，与 Verdi T-2022.06-SP2 逐条匹配。两种 FSDB 读者及 Verilator VCD 结果一致。VNC 从保存的工程独立显示基准 4 ns 的零宽取样、待测 2.5–6.5 ns 的条件窗口，以及第二个选区基准 8–15 ns 的 `533`。
- [x] **跨精度取样偏移余项。** 本批录得附加矩阵 43/48 条和专项探针 12/24 条匹配，余下 17 条的复现与修复见批次 1094。

类型检查、构建和空白检查通过。集中回归 146 项通过、0 项失败、497 项按夹具配置跳过，覆盖真实 OpenTitan/Nova 录波和三项优先缺陷。补充互换录波方向的用例单独复验通过。证据见 `/tmp/ww-ncompare-cross-precision-1093-JRZPYu` 的 `before-all-verified.json`、`final-all-verified.json`、`reversed-final-all-verified.json`、`extra-final-all-verified.json`、`aperture-final-all-verified.json`、`sdk-*-all-verified.json`、`vcd-*-all-verified.json`、`desktop/verified.json`、`focused-final.log` 和 `regression.log`。

### 长期对齐批次 1094

- [x] **粗时标时钟的取样边界。** 细时标一侧引用对侧粗时标时钟时，仅遍历源选区起点之后的边沿。检查源选区末端时，按粗时标换算 `-sample` 的 tick 数，配对和报告仍按细时标计算取样时刻。保留了 Verdi 的 `533` 侧别和耗尽窗口。批次 1093 的 17 条剩余探针全部匹配。
- [x] **原生对照。** 复验前一批的 168 条规则，再覆盖 355 条时钟形状、门控区间、选区两端、互换录波、正负时移和边沿方向变体。523 条规则在独立 FSDB、SDK FSDB 和 Verilator VCD 上均与 Verdi T-2022.06-SP2 的差异和耗尽记录匹配。VNC 从保存的工程显示基准 3–7 ns 的条件窗口、待测 3.1 ns 的取样和待测侧 3.1–15 ns 的 `533`。
- [ ] **覆盖边界。** 本批验收一侧纯 `-when` 与另一侧 `-clock`。同一侧同时启用条件和时钟时的混合精度、复杂多选区状态仍由各自的清单项跟踪。

类型检查、构建和空白检查通过。集中回归 146 项通过、0 项失败、497 项按夹具配置跳过，覆盖真实 OpenTitan/Nova 录波和三项优先缺陷。证据见 `/tmp/ww-ncompare-sample-1094-0XFrZn` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression.log`。

### 长期对齐批次 1095

- [x] **两侧时钟加单侧条件。** 保留原规则的条件声明侧，只在该侧筛选时钟边沿，再按顺序配对。混合时标下，跨波形条件按原版时钟游标的 tick 查找，差异端点按实际门控关闭时刻和该侧精度计算。耗尽保留对应侧的末次取样或可用边沿。VCD 规则可直接使用 Workbench 引擎。
- [x] **实录与多选区。** 用 1 ns 与 100 ps 的 VCS FSDB 互换两侧。覆盖门控声明侧、信号所属录波、双选区和三选区、500 ps 时移及 0–4 ns 的保持窗。170 条有效规则在独立 FSDB、SDK FSDB 和 Verilator VCD 上均匹配 Verdi T-2022.06-SP2。两条重叠选区同样返回第 2 行的 `101`。VNC 显示基准 5 ns 对待测 2–2.5 ns、基准 10 ns 对待测 5–5.5 ns，以及基准 10–15 ns 的 `533`。
- [ ] **覆盖边界。** 两侧分别声明 `-when` 的混合时标规则、采样偏移与建立窗的组合、条件切换时的数据毛刺仍待原生对照。

类型检查、构建和空白检查通过。集中回归包含 OpenTitan、Nova 及三项优先缺陷，146 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-combined-1095-LYBM9x` 的 `*-all-verified.json`、`all-disjoint-workbench.json`、`desktop/verified.json`、`desktop/mixed.png`、`prior-regression.log` 和 `regression.log`。

### 长期对齐批次 1096

- [x] **单侧门控的稳定性。** 建立检查忽略条件开启前的数据变化，保持检查忽略条件关闭后的变化。`530` 和 `531` 报告配置的时间窗。`-glitch T` 按保存的同 tick 变化识别取样处的脉冲，可继续比较后续边沿。
- [x] **实录和桌面。** 1 ns 和 100 ps 的 VCS 录波互换两侧，覆盖单侧条件、0 或 500 ps 取样偏移、建立窗、保持窗和同 tick 毛刺。192 条规则从 156 条匹配提升至 192 条，两种 FSDB 读法均通过。原版共报告 64 条 `530` 和 16 条 `531`。前一批的 170 条规则复验通过。VNC 显示待测 7.5 ns 发生变化，保持违例报告为 7–9 ns。
- [ ] **录波与双侧条件边界。** Verilator VCD 匹配 160/192 条。本夹具中的 32 条剩余规则均依赖 VCD 未保留的同 tick 中间变化。双侧条件单独运行 128 条原版规则和 32 条延后门控探针。将单侧算法扩展到两侧的试验分别匹配 76 条和 20 条。原版还可报告 19 ns 的选区外锚点及带符号的结束区间，部分同步取样则不产生差异。试验结果保存在临时目录，双侧条件的独立回放仍需实现相应配对规则。

类型检查、构建和空白检查通过。集中回归包含 OpenTitan、Nova 及三项优先缺陷，147 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-dual-1096-8lHRC4` 的 `stability-first-all-verified.json`、`stability-next-all-verified.json`、`stability-sdk-all-verified.json`、`vcd-stability-new-independent-all-verified.json`、`first-all-verified.json`、`cross-first-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png`、`prior-combined.log` 和 `regression.log`。

### 长期对齐批次 1097

- [x] **混合时标原生报告导入。** `.nce` 读取器支持 `-170x100ps` 等有符号 tick 宽度。混合时标 `53x` 的小数 tick 按报告侧波形时标换算，例 `10.5x100ps` 在 1 ns 侧可表示 10.5 ns。时间换算保持整数飞秒。
- [x] **原生报告与桌面。** 来自本机 Verdi T-2022.06-SP2 的 256 份报告逐项匹配，包括 160 份双侧条件报告和 96 份混合时标触发报告。此前无法打开的 7 份均可导入。VNC 从归档报告打开选区外的 19 ns 锚点，显示有符号区间 19 ns → 2 ns。两侧 A 游标分别定位到 `190 × 100 ps` 和 `19 × 1 ns`。
- [ ] **覆盖边界。** 本批验收归档 `.nce` 的导入、显示和定位。双侧条件规则的独立重放继续按批次 1096 跟踪。

类型检查、构建和空白检查通过。集中回归 147 项通过、0 项失败、497 项按夹具配置跳过，包含 OpenTitan、Nova 及三项优先缺陷。证据见 `/tmp/ww-ncompare-signed-report-1097-fkgP6g` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/signed.png` 和 `regression.log`。

### 长期对齐批次 1098

- [x] **原版单侧门控报告补齐取样证据。** 独立重放保留双方的实际取样时刻，并核对该信号对的差异、稳定性和耗尽记录后再绑定。扇入回放可继续处理原规则已经报告的混合时标与时钟参数精度提示。对进入取样槽时已经持有的值，回溯到实际记录该值的变化。
- [x] **实录追踪和失败归类。** 1 ns 对 100 ps 的 VCS FSDB 中，从原始 `.ncr` 和归档 `.nce` 均核实基准 5 ns、待测 2 ns 的取样。追踪定位到 `tb.u.drive`，待测 1 ns 记录的值保持到 2 ns。以待测 2 ns 和 5 ns 为失败时间时，回归排名分别计入 1 对和 2 对取样，两种入口结果相同。Verilator VCD 复现两笔取样配对。
- [ ] **覆盖边界。** 该追踪夹具的时序覆盖仍标为部分覆盖，包含缺少观测和静态追踪边界。双侧分别声明条件的报告在尚未能重放时仍保留原生报告锚点。

类型检查、构建和空白检查通过。集中回归 147 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 及三项优先缺陷。证据见 `/tmp/ww-ncompare-clock-trace-1098-kDKgxe` 的 `before.json`、`after.json`、`new-independent-*.json`、`fanin-independent.json` 和 `regression-final.log`。

### 长期对齐批次 1099

- [x] **跨选区的保持值来源。** 具有已核实取样时刻的原版报告默认读取取样槽进入值的上一笔记录，即使该变化早于当前比较选区。显式指定的追踪起点继续生效。差异和回归排名仍使用选区与失败时间的边界。
- [x] **混合时标与双选区。** 用 1 ns 与 100 ps 的 VCS FSDB，对照四个正负时移、单双选区及 500 ps 取样偏移。12 条比较规则匹配 Verdi T-2022.06-SP2，12 份归档报告均核实取样并定位到 `tb.u.drive`。双选区用例从第二个选区的待测 8.5 ns 取样追到 1 ns 的输入变化。该用例的 `.ncr` 和 `.nce` 失败排名均只计入截至失败的 1 对取样。Verilator VCD 的 12 条比较规则匹配。
- [ ] **覆盖边界。** 此批回溯以可见的录波变化和已核实的取样为依据。双侧分别声明条件的独立重放继续跟踪。

类型检查、构建和空白检查通过。集中回归 147 项通过、0 项失败、497 项按夹具配置跳过，覆盖 OpenTitan、Nova 及三项优先缺陷。证据见 `/tmp/ww-ncompare-shift-trace-1099-lznbAK` 的 `trace-*ps.json`、`final-trace-*ps.json`、`ranking.json`、`portable-all-verified.json`、`vcd-final-all-verified.json` 和 `regression.log`。

### 长期对齐批次 1100

- [x] **双侧门控重开后的原报告选区。** 原生报告的两侧宽度都为负，且两个结束点唯一落在早于锚点的同一比较选区时，按结束点恢复该选区。即使 19 ns 的重开锚点同时落在第二或第三选区，差异仍可从第一选区展开追踪。
- [x] **原生与追踪验收。** VCS 的 1 ns 与 100 ps 录波互换两侧，对照 96 份 Verdi T-2022.06-SP2 报告，覆盖分段边界、单双及三选区、正负时移。修正 48 条记录的选区。两个归档报告验证可显式从 0 ns 开始追踪，仍显示原生 19 ns 锚点及未核实取样状态。
- [ ] **覆盖边界。** 双侧时钟和条件的独立重放仍待实现。选区定位使用报告的可判定端点。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 147 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-reopen-window-1100-zaFrFF` 的 `before-full.json`、`after.json`、`verified.json`、`trace.json` 和 `regression.log`。

### 长期对齐批次 1101

- [x] **双侧条件持续启用时的同步零宽窗。** 时钟边沿同步、时移为零，且规则没有建立时间和取样偏移时，保持窗不足所属录波的一个 tick 即折为零宽。两侧持续为真的条件按原版结果处理，无共同正宽度的取样窗不产生差异。
- [x] **混合时标和录波方向。** 用 1 ns 与 100 ps 的实录交换两侧，覆盖本地或跨录波条件、槽末及有序模式、0–2 ns 的保持时间。数据在后续时钟处变化的 48 条规则由 36 条匹配提升至全部匹配。另一组 72 条规则由 27 条提升至 45 条。两种 FSDB 读法和 Verilator VCD 得到相同结果。
- [ ] **剩余配对规则。** 192 条探针中 128 条匹配。余下 64 条涉及带时移的窗、独立的建立时间与取样偏移，以及不等保持窗。实测不等保持窗矩阵有两个不一致方向，分别为基准 1 ns、待测 500 ps 的保持时间及基准 500 ps、待测 1 ns 的保持时间。两个门控分别重开并改变配对顺序的规则继续跟踪。

类型检查、构建和空白检查通过。集中回归含 OpenTitan 和 Nova，148 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-dual-clock-1101-DfYzkk` 的 `*-all-verified.json`、`regression-final.log` 和两个仿真器的录波。

### 长期对齐批次 1102

- [x] **同步双侧条件的不等保持窗。** 两侧先按各自波形 tick 量化保持时间，再在待测波形的时间精度上截取共同窗。报告按两侧各自可表示的时刻输出端点。基准 1 ns、待测 100 ps 的用例中，2.2 ns 的变化显示为基准 2–2 ns、待测 2.2–2.5 ns。
- [x] **实录对照。** 98 条保持窗矩阵、32 条窗内非对齐变化、18 条上批不等保持窗规则全部匹配本机 Verdi T-2022.06-SP2。两种 VCS FSDB 读法和 Verilator VCD 都得到相同结论。
- [ ] **覆盖边界。** 本批覆盖双侧条件持续启用、边沿同步、零时移、无建立时间和无取样偏移的比较。带时移、建立时间或取样偏移的余项，以及两侧条件重开后的配对仍待跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 148 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-asym-hold-1102-Ni1ZXL` 的 `*-all-verified.json` 和 `regression.log`。

### 长期对齐批次 1103

- [x] **混合时标下同步双侧条件的建立窗。** 首次取样按两侧量化后的共同建立窗定位。后续时钟沿按投影到待测 tick 的基准建立窗开启。处理同一 tick 相接的两窗、无保持时间时的取样边界，以及恢复后的再次分歧。按原版区分持续差异合并与逐窗报告。
- [x] **实录和桌面。** 1 ns 与 100 ps 的录波互换两侧。200 条建立时间矩阵从 18 条匹配提升至全部匹配。新增 96 条三沿和四沿规则，每条对照 8 个波形位，覆盖无保持窗、正宽保持窗、槽末取值和有序变化。合计 296 条新规则及上批 148 条保持窗规则均通过两种 VCS FSDB 读法和 Verilator VCD 对照。VNC 中打开保存的工程，核实第二条差异在基准侧为 3–5 ns，待测侧为 3–5.2 ns。
- [ ] **剩余配对。** 将建立时间增至 3–4 ns、保持时间增至 0 或 2 ns 后，追加的 32 条宽窗探针均仍有差异。原版可为相邻取样报告相互重叠的区间，例如两条报告都从待测侧 3.1 ns 开始，分别在 4 ns 和 5 ns 结束。带时移、取样偏移和门控重开的组合继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 149 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-dual-setup-1103-dJGsu8` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1104

- [x] **相邻取样窗独立重放。** 保留每个时钟沿的原始开窗位置，同一录波变化可计入两个取样窗。一次读取波形并保留重叠区间及开窗前的保持值。宽建立窗的零保持规则可在后续开窗处比较保持值，再按当前时钟沿报告结束点。
- [x] **已验收组合。** 1103 剩余的 32 条规则从 0 条提升至 20 条匹配。新增 64 条四沿规则，覆盖 4–5 ns 建立窗和 0–3 ns 保持窗，其中 40 条匹配。两种 VCS FSDB 读法和 Verilator VCD 得出相同结果。上两批的 444 条规则全部复验通过。VNC 从保存的工程确认待测侧 3.1 ns 的变化分别报告至 4 ns 和 5 ns。
- [ ] **剩余配对。** 两组共 36 条规则仍有差异，涉及零保持窗有序取样时相邻报告的取舍、重叠开窗处零宽差异的取舍，以及 3 ns 保持窗中跨多个窗口的合并。以零保持窗为例，原版在选定的有序规则中保留 6–10 ns 的报告，当前重放在此前的 1–5 ns 窗报告保持值。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-overlap-1104-g8jda6` 的 `before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1105

- [x] **重叠窗的末尾合并。** 最后一对取样窗共享同一持续差异，且前窗结束处及其后无新录波事件时，报告保留首次差异起点和末窗结束点。前窗已记录完整恢复的差异，末窗仅重读相同保持值时，移除重复片段。有序位选仍可读取重叠开窗前的原始总线记录。
- [x] **实录和桌面。** 1104 的 96 条规则由 60 条匹配提升至 68 条。新增宽度矩阵匹配 106/144 条，独立标量矩阵匹配 64/120 条。两种 VCS FSDB 读法与 Verilator VCD 的匹配规则一致，此前 444 条已验收规则全部通过。VNC 从保存的工程核实标量末尾两窗合并为 7–17 ns。
- [ ] **剩余边界。** 1104 的 28 条余项和新矩阵中的 94 条差异仍需跟踪。主要涉及零保持窗中的有序取样、重叠开窗处零宽差异的取舍，以及三个或更多窗口读到同一段变化时较早报告的去重。相同逻辑波形的标量与位选在 Verdi 中可生成不同报告。标量与总线位选实录均保留用于后续核对原始事件顺序。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-overlap-1105-uAbsrE` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1106

- [x] **多个窗口重复读取同一变化。** 逐窗保留上一窗口的报告和录波事件状态。后窗重读前窗已记录的标量恢复序列时，去掉重复片段。同一末尾变化在多个窗口持续且录波游标后续无事件时，保留原始起点并延伸到最后窗口。两个窗口仍可分别报告实际发生在重叠区间的变化。
- [x] **实录和桌面。** 四沿标量矩阵由 64/120 提升至 120/120。加入不等时钟间隔的五沿实录后，128 条规则由 0 条提升至全部匹配，覆盖槽末和有序比较、互换时标方向及 1–4 ns 保持窗。两种 VCS FSDB 读法与 Verilator VCD 的匹配结果一致。此前 444 条已验收规则全部复验通过。VNC 从保存的工程核实跨三个窗口持续的标量差异合并为 7–23 ns。
- [ ] **剩余边界。** 三组总线位选矩阵中还有 66 条未匹配，分别为 1104 的两组共 28 条及 1105 的宽度矩阵 38 条。尚待追踪的规则集中在位选的零保持有序取样、开窗处零宽差异及总线记录影响后续合并的边界。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-multiwindow-1106-fkoNZP` 的 `*-all-verified.json`、`five-before.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-chain.log`。

### 长期对齐批次 1107

- [x] **有序总线位选的开窗边界。** 开窗时的零宽报告取决于后续差异是否在窗内恢复，以及原始总线是否在同一报告 tick 再次变化。零保持窗中，一个位在开窗时变化并在滤选的时钟沿或之前回到对侧保持值时，省略该短脉冲的报告。对已经在前窗报告且只有一个恢复片段的重读进行去重。
- [x] **实录和桌面。** 三组总线位选矩阵分别由 20/32、48/64、106/144 提升至 28/32、54/64、116/144，增加 24 条。四沿和五沿的 248 条标量规则及此前 444 条规则全部复验通过。两种 VCS FSDB 读法与 Verilator VCD 的匹配规则一致。VNC 从同一 FSDB 工程核实 `tb.q[6]` 在 6 ns 有一条零宽记录，`tb.q[5]` 的下一条差异从 7 ns 开始。
- [ ] **剩余边界。** 三组位选矩阵还有 42 条未匹配，涉及零保持窗在相邻报告间移动保持值，以及多个重叠窗内有序记录的取舍与合并。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-opening-1107-7zr2aT` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1108

- [x] **零保持窗的有序位选配对。** 相邻建立窗重叠后，使用开窗前后的实际总线事件判断保持值归属。录波位在开窗处恢复后再次分歧，并于滤选时钟沿或之前恢复时，下一窗可以接收该差异。总线在同一报告 tick 内继续变化也会影响归属。持续分歧可以保留前窗报告。
- [x] **保持窗的有序报告合并。** 最后两窗合并报告时，前窗从保持值开始并经历一次恢复、再次分歧的位选差异，可以保留前窗起点，包括已记录的零宽起点。
- [x] **实录和桌面。** 三组位选规则由 28/32、54/64、116/144 提升至 32/32、60/64、126/144。两种 VCS FSDB 读法和 Verilator VCD 的匹配结果一致。此前 692 条标量和较窄窗口的规则全部复验通过。VNC 核实零保持用例中 `tb.q[6]` 的后续报告归到 6–10 ns，`tb.q[5]` 保留 1–5 ns 的报告。
- [ ] **剩余边界。** 三组位选矩阵还有 22 条未匹配，主要涉及同一保持窗内多次恢复及长保持窗读回旧差异时的报告起点和去重。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-zero-hold-1108-TpXGP5` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1109

- [x] **长保持窗的有序位选。** 前窗已经记录完整恢复的差异时，后窗重读该段保持值可去重。连续三个窗口都读到同一个已恢复的差异时，中间窗保留恢复证据供后窗使用。前一保持窗覆盖到下一时钟沿且末尾持续分歧时，合并报告沿用该窗的首个匹配起点。相邻窗口间的脉冲在恰好恢复于后窗开窗时可形成零宽记录。
- [x] **实录和桌面。** 上批剩余 22 条位选规则全部匹配。三组位选矩阵均通过，合计 240/240。另有 692 条标量和较窄窗口规则全部复验通过。两种 VCS FSDB 读法和 Verilator VCD 的匹配结果一致。VNC 核实同一位选既显示 7–8 ns 的短差异，也显示从同一起点合并到 20 ns 的报告。
- [ ] **剩余范围。** 本批验收针对同步时钟与持续启用的双侧条件。带时移、取样偏移及门控重开的组合继续按清单跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-ordered-wide-1109-4gEWxm` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1110

- [x] **同步时钟的混合时标取样偏移。** 两侧分别按录波时标量化取样偏移，再按原始时钟沿配对。首窗取两侧都已开启的时间，后续窗口用投影到待测时标的基准开窗点，并以先关闭的一侧为结束点。两侧配置不同但量化后相同的偏移也可按同步时钟比较。
- [x] **实录和桌面。** 相同偏移的基本矩阵从 42/80 提升至 70/80，不同偏移矩阵从 0/160 提升至 16/160。新增的宽度矩阵通过 248/280 条，其中 200 条正保持窗规则全部匹配。两种 VCS FSDB 读法和 Verilator VCD 匹配结果一致，此前 932 条规则全部复验通过。VNC 核实 500 ps 偏移的首个差异在基准侧为 2–3 ns，在待测侧为 2.5–3 ns。
- [ ] **剩余范围。** 本批 520 条规则中还有 186 条未匹配，包括量化后仍不同的独立取样偏移、零宽窗以及只有建立时间的规则。带波形时移及门控重开的组合另行跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-sample-1110-p8DZ1y` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1111

- [x] **两侧取样偏移独立配对。** 双侧时钟沿同步且条件持续启用时，对量化后仍不同的取样偏移按原始时钟沿配对。带正宽度的窗口以两侧先关闭的一侧为结束点。零宽节点在待测侧较晚时使用首次定位，在基准侧较晚时按信号对推进到用于关闭当前差异的待测节点。末尾保留原版的负宽度端点。
- [x] **实录和桌面。** 相同偏移矩阵从 70/80 提升至 80/80，不同偏移矩阵从 16/160 提升至 144/160。宽度矩阵复验通过 248/280 条，新增五沿零宽实录通过 60/60 条。两种 VCS FSDB 读法和 Verilator VCD 的匹配规则一致。更早的 932 条规则全部复验通过。VNC 核实基准偏移 1 ns 时，末尾差异为 11 ns → 10 ns。
- [ ] **剩余范围。** 本批 580 条取样偏移规则中还有 48 条未匹配。其中 16 条涉及独立偏移的正宽窗，32 条涉及仅有建立时间的规则。波形时移和门控重开的组合另行跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-independent-sample-1111-NDFkJh` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1112

- [x] **建立窗和独立取样偏移。** 仅有建立时间、两侧取样均跨过录波 tick 时，后续窗口保留开窗处读到的值，报告结束点为偏移后的取样点。细时标一侧单独延后至少一个粗时标 tick 时，按原版的开窗取值规则处理正宽窗。
- [x] **实录与桌面。** 上批剩余的 48 条取样偏移规则全部匹配。相同偏移、独立偏移、宽度矩阵和五沿零宽矩阵合计 580/580 条匹配，两种 VCS FSDB 读法和 Verilator VCD 的结果一致。更早的 932 条规则全部复验通过。VNC 核实 1 ns 取样偏移、无保持窗的用例保留 5–6 ns 的差异。
- [ ] **剩余范围。** 本批验收使用同步时钟和持续启用的双侧条件。波形时移和门控重开的组合继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-setup-sample-1112-g4Qxuw` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1113

- [x] **同步时钟的混合时标波形时移。** 当两侧条件持续启用、使用同一组原始时钟沿且无额外取样偏移时，按待测录波 tick 量化波形时移。时钟窗配对与数据读取使用该时移，报告保留各侧录波时间。零宽窗复用错开取样的配对逻辑，保留负宽度端点。
- [x] **实录和桌面。** ±100 ps、±500 ps、±1 ns 和 ±2 ns 的 256 条时移规则从 0 条提升到 228 条匹配。零宽窗及同时配置建立和保持时间的两组各 64 条全部匹配。两种 VCS FSDB 读法和 Verilator VCD 的匹配规则一致。此前 1512 条规则全部复验通过。VNC 核实 +500 ps 用例的首条差异在基准侧为 2–3 ns，在待测侧为 2.2–2.5 ns。
- [ ] **剩余范围。** 余下 28 条仅配置建立时间或仅配置保持时间，主要涉及时移使两侧窗口分离后的原版游标行为。波形时移与取样偏移、门控重开组合尚待验收。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-shift-1113-L2dQ1P` 的 `shift-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1114

- [x] **时移使单边时钟窗分离。** 正时移下，首个待测窗口与首个基准窗口分离时，后续差异可以沿用首次待测开窗时读到的保持值。负时移超过建立或保持窗宽度，且时移后的首个时钟沿仍在选区内时，按错开节点取值，使用待测窗关闭时刻结束报告，包括末尾负宽度。
- [x] **实录和桌面。** 原 256 条时移规则由 228 条提升到全部匹配。新增 80 条阈值附近的规则有 56 条匹配。两种 VCS FSDB 读法和 Verilator VCD 的匹配规则一致。此前另有 1512 条规则全部复验通过。VNC 核实 −2 ns 时移、仅配置建立时间的用例分别显示基准 1–3 ns 对待测 3–5 ns，以及基准 9 ns → 8 ns 对待测 11 ns → 10 ns。
- [ ] **剩余范围。** 新增边界矩阵仍有 24 条未匹配。主要涉及较大时移将时钟窗移出录波重叠区间时的游标、耗尽位置以及部分正时移仍能延用前一待测窗口的判定。时移与取样偏移、门控重开的组合另行跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-shift-aperture-1114-mFqecw` 的 `shift-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1115

- [x] **时移跨过选区边界。** 负时移让初始待测时钟沿移出选区时，后一个待测窗可以与首个基准窗配对，并在原版耗尽侧和录波时间报告 533。正时移让首个待测窗进入后一基准窗时，按待测时标和开窗保持值选取差异范围。细时标基准与粗时标待测的阈值用例保留基准侧耗尽记录。
- [x] **实录和桌面。** 上批边界矩阵从 56/80 提升至 80/80，其余 1768 条规则全部复验通过。两种 VCS FSDB 读法和 Verilator VCD 的结果一致。VNC 核实 −2.1 ns 时移用例的差异为基准 2–3 ns、待测 5–5.1 ns，待测侧的耗尽区间为 10–16 ns。
- [ ] **剩余范围。** 本批覆盖同步时钟、双侧条件持续启用及单边窗口的时移边界。时移与取样偏移或门控重开的组合继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-shift-boundary-1115-DRGO0s` 的 `boundary-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1116

- [x] **波形时移与取样偏移同时启用。** 同步时钟沿参与同一次配对，波形时移在待测时标上量化，两侧取样偏移按各自录波量化。窗口起点投影到待测 tick，开窗取值和前窗延用按合成后的偏移判定。
- [x] **实录与桌面。** 相同取样偏移的 192 条规则从 0 条提升至全部匹配。新增 384 条独立偏移规则全部匹配。两种 VCS FSDB 读法和 Verilator VCD 逐条结果一致，此前 1848 条规则全部复验通过。VNC 核实取样偏移 1.5 ns、波形时移 +1 ns 时，基准侧 5 ns 的零宽记录指向待测侧 4 ns。
- [ ] **剩余范围。** 本批覆盖 1 ns 与 100 ps 混合录波、双侧条件持续启用、±500 ps 和 ±1 ns 时移，以及零宽窗和两侧同时配置 1 ns 建立与保持时间的窗口。门控重开及组合偏移跨出选区的情况继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-shift-sample-1116-1T5vHy` 的 `combined-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-checked.log`。

### 长期对齐批次 1117

- [x] **组合偏移跨入选区。** 基准录波较粗时，正时移可以把选区前的待测时钟沿移入选区。两侧从各自的录波位置查找首个沿，零宽取样用下一对时钟沿关闭差异，正宽窗用配对后两侧的共同区间。
- [x] **负时移的末次取样。** 边界裁剪后只剩一个有效待测样点、基准还有后续样点时，先比较最后一个待测样点，再在待测录波坐标报告 `533`。末次零宽差异和耗尽记录可以同时出现。
- [x] **实录和桌面。** 有序模式的 128 条边界规则由 50 条提升到 64 条逐端点匹配，另有 128 条槽末模式规则匹配 64 条。两种 VCS FSDB 读法和 Verilator VCD 的结果一致。展开选区起点得到的 576 条有序 FSDB 规则由 216 条提升到 244 条，原先匹配的规则全部通过。更早的 2424 条规则全部复验通过。VNC 打开保存的 FSDB 工程后，显示基准 4–5 ns、待测 2.2–3.5 ns。
- [ ] **剩余范围。** 两组 128 条规则各有 64 条未匹配，展开起点的 576 条规则还有 332 条未匹配。细时标基准与粗时标待测的选区游标、两侧仍有多个样点时的耗尽报告、负时移的正宽窗，以及条件门控重开继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-combined-boundary-1117-DbrKDD` 的 `clip-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1118

- [x] **多个有效样点的耗尽。** 两侧分别在各自的录波时间轴上查找选区内的时钟沿。待测游标从该录波能表示的 tick 起步，保留基准侧落在选区结束点的有效样点。待测侧先耗尽时，在其末次有效样点报告 `533`，结束时间按原始波形时移换算回待测坐标。
- [x] **负时移的正宽窗。** 首个重配对的待测窗口与基准窗口重叠时比较交集。待测窗口在基准窗口关闭后才打开时，按开窗取值，并根据是否有后续待测样点决定保持到哪个关闭点。
- [x] **实录和桌面。** 有序及槽末模式分别从 64/128 提升到 103/128。两种 VCS FSDB 读法和 Verilator VCD 的结果一致。576 条展开选区起点的有序 FSDB 规则由 244 条提升到 331 条，原先匹配的规则全部通过。此前的 2424 条规则全部复验通过。VNC 核实基准 3–6 ns 与待测 4.5–7 ns 的差异，以及待测 10.5–11 ns 的 `533`。
- [ ] **剩余范围。** 有序及槽末模式各有 25 条未匹配，其中 22 条采用细时标基准。展开选区起点的 576 条规则还有 245 条未匹配。细时标基准的正时移选区、部分有宽度的重配对窗口及条件门控重开继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-clipped-cursors-1118-LVvf5X` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1119

- [x] **细时标基准的正时移。** 待测侧按其录波 tick 投影时移来配对样点，按原始时移判定选区内是否还有可达样点。基准侧先耗尽时，按基准时标记录 `533`，并保留仍可比较的末次取样。正宽窗口按重新配对的基准沿取开窗值。
- [x] **细时标基准的负时移。** 先后两个打开的窗口各自保留录波上的差异。待测样点落在首个基准采样点后的同一粗时标区间时，分别回放待测取样前和保持结束后的窗口。
- [x] **实录和桌面。** 有序和槽末模式各由 103/128 提升到 122/128。新增 76 条规则扫描正时移选区结束时间和时标量化阈值，全部匹配。两种 VCS FSDB 读法和 Verilator VCD 结果一致。展开选区起点的 576 条有序 FSDB 规则由 331 条提升到 373 条，原先匹配的规则全部通过。此前的 2424 条规则全部复验通过。VNC 打开保存的 FSDB 工程后，显示基准 5 ns 对待测 3 ns 的零宽差异和基准 5.5–10 ns 的 `533`。
- [ ] **剩余范围。** 两种模式各剩 6 条未匹配，集中在正宽窗口内待测信号恢复、细时标基准的零宽闭合，以及开窗未读到差异后继续推进游标的情况。展开选区起点的矩阵还有 203 条未匹配，条件门控重开继续跟踪。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-fine-golden-1119-4zPcHr` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1120

- [x] **窗口恢复和闭合。** 选区的基准起点投影到基准录波 tick。负时移时，待测信号在可由粗时标游标读取的记录点恢复，报告在下一个基准 tick 闭合。细时标基准在选区入口只保留一个待测样点时可生成零宽记录。正时移时，首个开窗值一致后，基准游标仍可前进到下一建立时间点，并报告待测保持窗已经结束的记录。
- [x] **实录和桌面。** 有序和槽末两组基础规则均从 122/128 提升到 128/128，76 条结束时间规则全部复验通过。两种 VCS FSDB 读法和 Verilator VCD 的结果一致。576 条起点扫描由 373 条提升到 423 条，原先匹配的规则全部通过。此前 2424 条规则全部复验通过。VNC 核实基准 2–3 ns、待测 4.5–5.1 ns 的差异，以及待测 10.5–12.1 ns 的 `533`。
- [ ] **条件门控重开。** 新增 192 条有序 FSDB 规则，覆盖两侧同时门控和两种单侧门控。Verdi 均生成报告，64 条报告与条件持续启用时的结果不同。Workbench 比较引擎在不相同的触发窗口处报错，192 条均待对齐。基础矩阵之外的起点扫描还剩 153 条未匹配。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-recovery-1120-eIDo9F` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1121

- [x] **混合时标的门控取样。** 门控只在完整窗口之间变化时，沿用原来的时钟游标。门控屏蔽样点时，分别查找两侧启用的时钟样点，在先耗尽的一侧记录 `533`。两侧可一一配对的正宽窗口按实际门控边界求交集。
- [x] **实录和桌面。** 192 条门控重开规则由 0 条提升到 132 条逐端点匹配，其中零宽取样 95/96，正宽窗口 37/96。两种 VCS FSDB 读法和 Verilator VCD 逐条结果一致，此前通过的 2756 条规则全部复验通过。VNC 打开保存的 FSDB 工程，核实基准 5 ns 对待测 7 ns 的零宽差异和基准 5.5–10 ns 的 `533`。
- [ ] **剩余范围。** 60 条门控规则待对齐。47 条正宽规则仍因窗口无法配对而返回错误，12 条正宽规则的报告端点或内容仍有差异，1 条零宽规则多报了待测侧耗尽。持续启用矩阵的起点扫描仍有 153 条待对齐。

类型检查、构建和空白检查通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-gate-reopen-1121-AwVXeU` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1122

- [x] **门控裁剪和尾部耗尽。** 门控保留时钟样点时，先完成时移配对，再裁剪建立与保持区间。两侧已有配对窗口的数量可以少于一侧的样点数，游标在末次有效样点报告 `533`。原始时钟沿在波形重叠区之外时，由延迟进入选区的样点可启动比较。
- [x] **实录和桌面。** 192 条门控重开规则由 132 条提升到 170 条，零宽规则 96/96，正宽规则 74/96。新增 21 条选区起点和时移阈值规则全部通过。两种 VCS FSDB 读法与 Verilator VCD 的结果逐条一致。VNC 核实待测门控裁剪后的差异为基准 5–6 ns、待测 3–4.5 ns。
- [ ] **剩余范围。** 正宽门控还有 22 条待对齐，其中 12 条仍返回窗口无法配对，10 条生成报告但端点或记录不同。持续启用的选区起点扫描保持 423/576。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-gated-apertures-1122-YBTM8d` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1123

- [x] **错开的正宽窗口。** 允许错开的首个窗口与后续窗口配对。两侧窗口之间有间隙时，可按已打开的待测窗口取值，保留已结束的基准端点。待测门控关闭后，可丢弃依赖先前保持值的细时标基准窗口。
- [x] **实录和桌面。** 门控重开规则由 170/192 提升到 185/192，正宽规则由 74/96 提升到 89/96，零宽规则保持 96/96。两种 VCS FSDB 读法和 Verilator VCD 逐条结果一致，21 条零宽阈值用例也全部匹配。VNC 核实基准 6–8 ns、待测 4.5–6.5 ns 的差异，以及待测侧 5.5–9.9 ns 的 `533`。
- [ ] **剩余范围。** 基础矩阵剩余 7 条正宽规则均可生成报告，差异集中在门控对保持值的截断及前后窗口的起止点。围绕这 7 条新增选区边界扫描，在 42 条有序 FSDB 规则中匹配 3 条。持续启用的起点扫描保持 423/576。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-separated-gates-1123-JxjXif` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1124

- [x] **门控后的保持值和窗口次序。** 裁掉早期窗口时保留后续窗口的原始次序，回放时按该次序决定读取开窗值还是追踪窗内变化。开窗回读遵守门控边界，负时移下已接受的保持值可延续到基准门控重开。待测侧只剩一个粗时标保持窗口时，报告沿待测 tick 闭合。
- [x] **实录和桌面。** 192 条基础门控规则全部匹配，正宽项由 89/96 提升到 96/96。42 条扩展选区边界规则由 3 条提升到 38 条，早先匹配的规则均通过。两种 VCS FSDB 读法和 Verilator VCD 逐条结果一致。VNC 核实基准 8–9 ns、待测 10.5–12 ns 的差异和待测 11.5–14.1 ns 的 `533`。
- [ ] **剩余范围。** 四条扩展规则仍有差异，涉及选区起点跨过首个时钟沿、结束点与待测末次时钟沿重合时的配对和 `533`。持续启用的起点扫描匹配 423/576。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-held-gates-1124-Ya57Fg` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1125

- [x] **选区端点与门控。** 选区起点先于待测门控开启时，若下一个待测保持窗也无法与基准窗口配对，结束已失配的取样序列。负时移下的门控耗尽按两侧剩余样点记录。正时移下，待测末次样点恰好位于选区端点时保留先前可配对的窗口，并记录零宽 `533`。
- [x] **实录和桌面。** 42 条正宽扩展边界规则由 38 条提升到全部匹配。基础门控矩阵 192/192，零宽时移阈值矩阵 21/21。两种 VCS FSDB 读法与 Verilator VCD 结果逐条一致。VNC 核实基准 5–6 ns、待测 4–5 ns 的差异，以及待测 10 ns 的零宽 `533`。
- [ ] **剩余范围。** 持续启用的 576 条选区起点扫描仍有 153 条差异，继续按选区触及首尾时钟沿的时序核对。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-terminal-gates-1125-qEJcMe` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1126

- [x] **持续启用时的选区起点。** 正时移可以把选区前的待测时钟沿移入选区，两侧从各自的录波位置配对。待测录波较粗时，保留可配对的末次取样并按基准实际采样时刻报告耗尽。负时移下的正宽取样也记录待测侧耗尽。起点落在粗时标基准的 tick 内时，允许该 tick 已有的采样与选区内的待测样点配对。
- [x] **实录和桌面。** 576 条起点扫描由 423 条提升到 467 条，原先匹配的规则全部通过。两种 VCS FSDB 读法和 Verilator VCD 在 576 条上逐条一致。VNC 核实基准 11 ns 对待测 10 ns 的零宽差异，以及基准 11.5–12 ns 的 `533`。
- [ ] **剩余范围。** 起点扫描还剩 109 条差异，其中包括末段只剩一个原始时钟沿时的取样与耗尽，以及大时移下的正宽保持窗。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过，门控基础矩阵 192/192、正宽边界 42/42、零宽阈值 21/21。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-continuous-seek-1126-sFnl8n` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1127

- [x] **末沿取样与耗尽。** 基准只剩最后一个可用时钟沿时，待测侧按原始时移换算选区，再以录波 tick 查找样点。若无可用待测样点，`533` 从待测侧的查找位置开始。正时移下仍可配对的末次零宽取样保留两侧各自的端点。
- [x] **实录和桌面。** 576 条起点扫描由 467 条提升到 527 条，原先匹配的规则全部通过。两种 VCS FSDB 读法和 Verilator VCD 逐条结果一致。VNC 核实待测侧 10.1–14.1 ns 的 `533`，该用例的波形差异列表为空。
- [ ] **剩余范围。** 起点扫描还有 49 条差异，涉及首个可配对窗口、时移与保持窗口的取值，以及读到末沿前的耗尽侧和端点。

类型检查、构建和空白检查通过。此前通过的 2756 条规则在两种 VCS FSDB 读法和 Verilator VCD 上全部复验通过，门控基础矩阵 192/192、正宽边界 42/42、零宽阈值 21/21。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-final-clock-1127-ie7IfM` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1128

- [x] **选区起点和粗时标样点。** 即使选区从录波起点开始，时移使首个待测沿落在选区之前或末次待测样点超出选区时，也从两侧各自的录波时间查找样点。负时移下，选区落在粗时标基准 tick 内时，保留同一 tick 的基准样点与选区内待测样点的配对次序。
- [x] **实录和桌面。** 576 条起点扫描由 527 条提升到 547 条，原先匹配的规则全部通过。VNC 核实基准 8 ns 对待测 10.5 ns 的零宽差异，以及待测 10.5–14.1 ns 的 `533`。
- [ ] **剩余范围。** 起点扫描还有 29 条差异，涉及首个窗口错开后的保持值、大时移下的耗尽端点和细时标基准的正时移取样。

类型检查、构建和空白检查通过。576 条起点扫描在两种 VCS FSDB 读法与 Verilator VCD 上逐条一致。此前通过的 2756 条规则全部复验通过，门控基础矩阵 192/192、正宽边界 42/42、零宽阈值 21/21。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-first-clock-1128-t31Xw2` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1129

- [x] **错开的首窗与保持值。** 先按原始时移计算待测侧的查找位置，再投影到待测 tick。选区起点位于粗时标基准 tick 内时，保留该 tick 的首个建立窗。错开的待测保持窗沿自己的结束时刻闭合。待测侧能读到选区前保留的样点时，用它与选区内的细时标基准样点配对。
- [x] **实录和桌面。** 576 条起点扫描由 547 条提升到 570 条，已有匹配用例全部通过。两种 VCS FSDB 读法和 Verilator VCD 的起点扫描逐条一致。VNC 核实保持窗口在基准侧为 6–8 ns、待测侧为 4.5–6.5 ns，待测侧同时显示 5.5–9.9 ns 的 `533`。
- [ ] **剩余范围。** 六条差异均使用细时标基准，集中在选区起点刚跨过边界时的耗尽端点和负时移下首个已保持样点的读取。

类型检查、构建和空白检查通过。2756 条既有规则全部复验通过，门控基础矩阵 192/192、正宽边界 42/42、零宽阈值 21/21。最终版本的 OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-held-seek-1129-J0yq6T` 的 `*-before.json`、`*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-pinned.log`。

### 长期对齐批次 1130

- [x] **细时标基准的选区起点。** 分数正时移下，基准侧在首个已越过时钟沿后的录波 tick 启动查找时，可提前报告末次基准样点耗尽。负时移下，当粗时标待测窗能从选区起点所在的 tick 保留既有样点时，按该样点与首个基准窗口配对，并按待测 tick 闭合。
- [x] **实录和桌面。** 576 条起点扫描由 570 条提升到全部匹配。两种 VCS FSDB 读法与 Verilator VCD 对起点扫描和扩展探针给出逐条一致的结果。VNC 核实保留基准 11 ns → 8 ns、待测 9 ns → 6 ns 的原版报告顺序，以及基准侧 11.5–12 ns 的 `533`。
- [x] **扩展范围。** 本批 180 条分数起点、时移及取样窗口探针有 164 条匹配。剩余 16 条在批次 1131 修复。

类型检查、构建和空白检查通过。2756 条既有规则全部复验通过，门控基础矩阵 192/192、正宽边界 42/42、零宽阈值 21/21。OpenTitan/Nova 集中回归 150 项通过、0 项失败、497 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-selection-threshold-1130-kwdh7B` 的 `*-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1131

- [x] **分数选区起点、精确时移与最后一个保持窗。** 细时标起点位于两个录波 tick 之间时，按各自的寻址精度保留首个匹配样点。跨过细时标时钟沿而粗侧仍处于前一 tick 时，保留粗侧关闭端点，并报告原版的 `533`。精确正时移使粗侧首个样点越过选区起点时，按粗侧录波坐标报告耗尽。两拍选区的最后保持窗保留原版的报告起点和实际取值时刻。
- [x] **实录和桌面。** 180 条扩展探针全部匹配 Verdi。实际 VS Code 桌面用 +2.2 ns 时移和 5.15 ns 选区起点读取 VCS FSDB，显示基准 11 ns → 8 ns、待测 9 ns → 6 ns 的负宽度差异，以及基准侧 11.5–12 ns 的 `533`。
- [x] **三拍选区。** 本批 36 条围绕首个时钟沿的正时移、取样偏移和选区终点探针有 29 条匹配。首拍保留和末拍耗尽的 7 条差异在批次 1132 修复。

两种 VCS FSDB 读法和 Verilator VCD 的报告逐条一致。2756 条既有规则、576 条起点扫描、255 条门控规则和 180 条扩展探针均匹配 Verdi。类型检查、构建和空白检查通过。Node 集中回归包括 OpenTitan 多种子根因和 OpenTitan/Nova 原生事务关联，333 项通过、0 项失败、700 项按夹具配置跳过。证据见 `/tmp/ww-ncompare-subtick-1131-q2WXMR` 的 `matrix-summary.json`、`longer-probes-new-independent-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1132

- [x] **首沿量化。** 精确正时移使两侧查找命中同一个首沿，且细时标的选区起点仍在该沿所在的录波 tick 内时，两侧门控都覆盖该时刻才按首沿重建窗口。保留首窗及后续已经配对的窗口。
- [x] **末拍耗尽。** 待测侧末次采样越过结束点时，已配对的窗继续产生差异。末次基准沿无待测样点可配对时，从待测侧最后可用的样点报告 `533`。回归同时覆盖把选区延长到足以读到最后样点的情况。
- [x] **实录和桌面。** 三拍选区的 36 条规则全部与 Verdi 一致。实际 VS Code 桌面从 VCS FSDB 读出基准 5 ns、待测 3 ns 的零宽差异，随后显示待测侧 6–10 ns 的 `533`。

两种 VCS FSDB 读法和 Verilator VCD 各验证 3803 条规则，逐项与 Verdi 一致。类型检查、构建和空白检查通过。Node 集中回归通过 333 项，失败 0 项，700 项按夹具配置跳过。其中 OpenTitan/Nova 原生事务、OpenTitan 多种子根因以及同 tick 毛刺、同 ID 插入重试、跨工作树归组的三项优先回归通过。证据见 `/tmp/ww-ncompare-three-apertures-1132-fhBqGS` 中的 `matrix-summary.json`、`longer-probes-new-independent-all-verified.json`、`desktop/verified.json`、`desktop/mixed.png` 和 `regression-final.log`。

### 长期对齐批次 1133

- [x] **隐式敏感列表的锁存器。** Vide 从语法树标识 `always @*`、`always @(*)` 和 `always_comb`。Workbench 在一个进程独占写入、整信号的所有写入都受同一个可解析的单比特条件约束时推断透明电平，并把这些锁存器计入时钟域。先赋默认值和写满 if/else 两个分支的对照用例仍归入组合逻辑。识别用作时钟门控的低电平锁存器 `gate_en`。
- [x] **原版、录波和桌面。** 按本机 `nAnalyzer.pdf` 的时钟域提取流程，Verdi T-2022.06-SP2 将锁存器按透明电平归组。VCS KDB 与 Verilator 展开数据在 Workbench 均给出高、低电平各 3 位锁存器，与 Verdi 对 `clk` 两组的存储计数一致。5–24 ns 的 12 路 VCS FSDB 与 Verilator VCD 槽末值共 240 项一致。VS Code 的时钟域列表显示两组各 3 位，点击 `star_hi` 跳到赋值行。
- [x] **复合使能。** Verdi 另为 `clk && en` 建立 `GEN0_qualified` 域并归入 1 个锁存器。复合谓词与固定部分位写入的后续实测见批次 1134。

复跑实际 OpenTitan 原子适配器的 9 个模块以及 Nova FPnew 双标签的 58 个模块，分别得到 1 组和 10 组时钟。Vide Release 构建、Wave Workbench 构建和类型检查通过。Node 集中回归 347 项通过、0 项失败、688 项按夹具配置跳过。证据见 `/tmp/ww-implicit-latches-1133-CoLVvz` 的 `vcs/clock-summary.txt`、两种展开的 `after.ndjson`、`wave-parity.json`、`desktop/verified.json`、`desktop/clock-domains.png`、`opentitan.ndjson`、`nova.ndjson` 和 `regression-verified.log`。

### 长期对齐批次 1134

- [x] **复合使能。** 隐式敏感进程和 `always_latch` 的单比特 AND、OR、反相和嵌套谓词形成可查看的时钟域。报告保留布尔表达式、透明电平、输入和已识别的父时钟。按实际存储信号匹配 Verdi 生成的域名，五个复合域各计一个锁存器。
- [x] **固定部分位写入。** 按同一进程实际写入的位段推断保持区间。其他使能或无条件写入重叠的位从该区间扣除。验收中 `slices[5:3]` 和 `slices[2:1]` 分属高、低电平透明域，`overlap[5:4]` 保留高电平锁存。主时钟的高、低电平域分别为 8 位与 5 位，与 Verdi 一致。VS Code 显示位段，并可打开源赋值。
- [x] **仿真器对照。** VCS KDB 与 Verilator elaboration 在 Workbench 都得到与 Verdi 一致的 8 个域和存储计数。5–24 ns 的 240 项槽末对照中 229 项一致，11 项集中在 `overlap[5:4]`。Verilator 5.054 样本在这些时刻保留 0，VCS T-2022.06-SP2 记录 1。去掉赋值的重叠部分后，Verilator 仍复现这 11 项。
- [ ] **覆盖边界。** 简单动态选择和混合位段的逐位路径见批次 1135。未解析谓词及同一位的多进程写入仍待对照。

Wave Workbench 类型检查与构建通过。Node 集中回归 349 项通过、0 项失败、688 项按夹具配置跳过。实际 OpenTitan 原子适配器与 Nova FPnew 双标签续验分别报告 1 组和 10 组时钟。证据见 `/tmp/ww-latch-predicates-1134-UMKKco` 的 `vcs/clock-summary.txt`、`parity.json`、`parity-disjoint.json`、`desktop/latch-bits.png`、`regression-final.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1135

- [x] **混合位段的 CDC。** 路径按实际锁存位停止，组合位继续沿扇入回溯。验收覆盖同一总线的高电平锁存位、低电平锁存位和组合位，经过升序重排进入降序采样总线。结构候选保留真实位号，例如 `mixed[2] → reordered[1] → capture_bus[1]`。实际 VS Code 可选中这条路径并打开采样赋值。
- [x] **动态选择。** 单一动态索引与锁存使能独立且合法位范围可求出时，报告可能写入的各位。本轮 `dynamic_write[index]` 的三个合法位均计入使能域，越界索引没有生成额外位。读取 `mixed[index & 1]` 只连第 0 位与第 1 位。
- [x] **结构对照。** VCS KDB 和 Verilator elaboration 均报告相同的 13 条 Workbench 位路径。两个后端的五个域及存储位数均与 Verdi nAnalyzer 短报表一致。实际 OpenTitan 原子适配器和 Nova FPnew 双标签的时钟域查询分别报告 1 组和 10 组。
- [ ] **验收余项。** Verdi 路径导出与动态选择的后续对照见批次 1136。VCS FSDB 与 Verilator VCD 的 248 项槽末实录有 136 项已知值一致、98 项已知值不同、14 项含未知或缺失值。差异涉及混合锁存总线和相关采样，结构路径对照保留各后端的原始录波。同一位的多进程竞争仍待覆盖。

类型检查、构建和空白检查通过。Node 集中回归通过 351 项、0 项失败、688 项按夹具配置跳过。证据见 `/tmp/ww-mixed-latch-cdc-1135-qSflr4` 的 `verified.json`、`vcs/clock-summary.txt`、`vcs/oracle-paths.log`、`wave-parity.json`、`desktop/latch-bits.png`、`opentitan.ndjson`、`nova.ndjson` 和 `regression-final.log`。

### 长期对齐批次 1136

- [x] **原版路径导出。** 按本机 Verdi Tcl 手册先运行 `schCrossingPath`，再用 `schShowCrossingPath -includeMid -dumpFile` 导出。批次 1135 的六组 CDC 域对均出现。Verdi 导出 12 条存储对，Workbench 报告 13 条逐位路径。四组域对的条数一致。动态写入组在 Verdi 合为一条，Workbench 分为三个位。高电平锁存域至目的域的额外 Verdi 路径经过动态选择节点，Workbench 的掩码分析将该高位排除。
- [x] **使能与索引的联合求值。** 在一维 packed 目标、可解析使能和有限四态输入组合下求出使能成立且索引合法的写入位。两种展开均将 `if (idx_bit) by_level[idx_bit]` 收敛至第 1 位，并覆盖低电平使能、掩码、拼接、无条件覆盖写入和越界。Workbench 四组锁存位数分别为 3、1、1、2。Verdi 在相应各组报告 7、8、4、4 位。VS Code 核实第 1 位并打开对应赋值。
- [x] **实录边界。** VCS FSDB 和 Verilator VCD 的 312 个逐位样本中，VCS 已知的 88 个值都匹配，另有 224 个 VCS 未知值。其中越界目标在 VCS 始终保持未知，Verilator 5.054 在 3–6 ns 的第 1 位出现 1。
- [ ] **覆盖边界。** 多维动态写入的位数和坐标见批次 1137。相关输入超过四位且无简单独立索引范围、依赖未知控制表达式及同一位的多进程写入仍待覆盖。

类型检查、构建和空白检查通过。Node 集中回归通过 353 项，失败 0 项，按夹具配置跳过 688 项。OpenTitan 原子适配器和 Nova FPnew 双标签时钟域查询分别得到 1 组和 10 组。证据见 `/tmp/ww-guarded-latch-1136-UPLLZa` 的 `oracle/all-crossings.txt`、`structural-comparison.json`、`vcs/clock-summary.txt`、`wave-parity.json`、`desktop/latch-bits.png`、`regression-final.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1137

- [x] **多维动态写入的锁存位。** 联合计算使能条件和各维索引，保留索引之间共享的输入关系。夹具覆盖二维和三维 packed 目标、动态整行赋值、升序与降序维度、`+:` 和 `-:` 以及固定覆盖写入。同一位的重叠写入区间计数去重。VS Code 列出 `indexed_lane[1][1]` 和 `indexed_lane[1][3]` 并跳转到对应源赋值。
- [x] **结构与录波。** VCS KDB 和 Verilator elaboration 在 Workbench 均得到 5 个域及 19 个锁存位，六个存储信号的坐标逐一相同。Verdi T-2022.06-SP2 的短报表只输出一个 `Floating Net` 组并计数为 6，原版的逐位归属缺少可比证据。VCS FSDB 的多维子段按声明顺序拼接后与 Verilator VCD 对照，840 个逐位样本中 258 个 VCS 已知位均匹配，582 个 VCS 位为未知值。
- [ ] **覆盖边界。** 多维跨域路径的逐坐标传播见批次 1138。同一位的多进程写入和超出枚举能力的相关表达式仍待对照。

类型检查、构建和空白检查通过。Node 集中回归通过 355 项，失败 0 项，按夹具配置跳过 688 项。OpenTitan 原子适配器和 Nova FPnew 双标签续验分别报告 1 组和 10 组时钟。证据见 `/tmp/ww-packed-latch-1137-9jQ7sP` 的 `structural-comparison.json`、`vcs/clock-summary.txt`、`wave-parity.json`、`desktop/latch-bits.png`、`regression-final.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1138

- [x] **多维 packed CDC。** 跨域回溯保留各维坐标并按端口声明方向映射。静态和可枚举的动态索引以及动态部分选择按目标位求依赖。各维共用的索引输入联合求值，结构路径的枚举范围最多四个输入位。组合位继续沿扇入回溯，锁存坐标作为独立的存储端点。
- [x] **两种后端与桌面。** VCS KDB 和 Verilator elaboration 均给出相同的 13 条逐坐标结构路径。VS Code 中打开 `mixed[1][1]` 经 `relay.bus_in[0][2]` 到 `capture_bus[2]` 的路径，跳转到第 27 行的采样赋值。Workbench 报告 16 个目的触发器位、2 个源触发器位及高低电平各 1 个锁存位。
- [ ] **Verdi 与实录对照。** Verdi T-2022.06-SP2 报告 15 个目的触发器位、2 个源触发器位和 1 个 `Floating Net`，本夹具的 `schCrossingPath` 返回空结果。VCS FSDB 和 Verilator VCD 的 756 个逐位样本中，VCS 已知值有 280 项匹配、104 项不同，另有 372 项为 X/Z。动态路径的实录追踪见批次 1139，原版的逐坐标路径仍缺少可比证据。

类型检查、构建和空白检查通过。Node 集中回归通过 357 项，失败 0 项，按夹具配置跳过 688 项。OpenTitan 原子适配器和 Nova FPnew 双标签续验分别报告 1 组和 10 组时钟。证据见 `/tmp/ww-packed-cdc-1138-Y1gAmk` 的 `structural-comparison.json`、`vcs/clock-summary.txt`、`vcs/oracle.log`、`wave-parity.json`、`desktop/verified.json`、`desktop/latch-bits.png`、`regression-final.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1139

- [x] **录波中的锁存位与跨端口路径。** 使用完整声明偏移来确认多维坐标是否属于锁存区间。VCS FSDB 和 Verilator VCD 均可从 `mixed[1][1]` 经升序端口 `relay.bus_in[0][2]` 追到 `capture_bus[2]`，也可直接追到 `capture_grid[1][1]`。VS Code 在 5 ns 观察后者并显示 VCS 记录的 3 ns 源值。
- [x] **动态读与同值采样。** 用与目的值相容的录波样本组合联合求各维坐标。两种录波在 5 ns 和 25 ns 仅保留 `mixed[0][2]`。15 ns 时选择器和采样时钟同拍变化，两个坐标的值均相容，两个候选均标记为可能。25 ns 无可见值变化，按时钟沿推断同值采样。
- [ ] **原版对照。** 按本机 Verdi Tcl 手册运行 Temporal Flow View。Verdi T-2022.06-SP2 在 5、15、25 ns 的动态读取都能导出包含 `capture_indexed`、`dst_clk`、`mixed[1:0]` 和 `row` 的活动输入。直接请求 `capture_grid[1][1]` 未能选中追踪目录，按展平坐标请求 `capture_grid[5]` 也未建立追踪。原版逐坐标路径和同拍顺序仍待验收。

类型检查、构建和空白检查通过。Node 集中回归通过 365 项，失败 0 项，按夹具配置跳过 682 项。OpenTitan 原子适配器检查 9 个模块和 1 个时钟组，Nova FPnew 双标签检查 58 个模块和 10 个时钟组。证据见 `/tmp/ww-observed-packed-cdc-1139-XqwTPK` 的 `vcs-after.ndjson`、`verilator-after.ndjson`、`desktop/verified.json`、`desktop/packed-observation.png`、`oracle/gui/oracle.log`、`regression-complete.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1140

- [x] **同 tick 的动态 packed 读取。** 对唯一时钟沿和唯一可见写入，用 FSDB 的全局序号界定 RHS 可能取值的区间。时钟前更新的索引采用更新值，写入后更新的索引采用先前值，区间内更新保留相容候选。多个索引按序重建共同状态。20 ns 的双索引夹具保留 `grid[0][2]`、`grid[1][2]`、`grid[1][1]`，排除在实际事件流中从未出现的 `grid[0][1]`。
- [x] **录波格式与桌面。** VCS T-2022.06-SP2 的 delta 和 delta 加 sequential 两种 FSDB 均提供本夹具的全局序号。逐项验证了 Verdi SDK、独立 FSDB 后端、VCS 默认录波和 Verilator 5.054 VCD。默认 FSDB 和 VCD 的同拍对照保留所有四个相容坐标。VS Code 显示 20 ns 路径的 FSDB 序号 2 → 6 和中间位 `grid[1][2]`。
- [ ] **原版对照与时序边界。** Verdi T-2022.06-SP2 对四个目的寄存器均可生成 Temporal Flow View，导出的活动输入包含 `grid[0][3:0]` 与各自索引，nAnalyzer 未导出本夹具的跨域路径。原版逐位报告和写入前后排序仍缺少可比证据。单写进程的多采样沿、多写入和同值采样见批次 1141。

类型检查、构建和空白检查通过。Node 集中回归通过 370 项，失败 0 项，按夹具配置跳过 682 项。OpenTitan 原子适配器检查 9 个模块和 1 组时钟，Nova FPnew 双标签检查 58 个模块和 10 组时钟。证据见 `/tmp/ww-ordered-packed-cdc-1140-tgS2Wn` 的 `*-final.ndjson`、`desktop/verified.json`、`desktop/capture-order.png`、`oracle/oracle.log`、`regression.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1141

- [x] **同 tick 的多次写入。** 对单一写进程的非阻塞赋值，将可见写入按序与更早的合格时钟沿配对。仅在可选时钟沿唯一时用其约束采样。25 ns 的两次写入分别使用 FSDB 序号 4 → 7 和 11 → 13，追到 `repeat_grid[1][1]` 和 `repeat_grid[0][2]`。默认观察选择末次可见写入，VS Code 可按变化序号分别观察。
- [x] **同值采样的顺序证据。** 30 ns 的目的值保持为 1，有序 FSDB 仅提供时钟沿序号 3。该沿之前的索引值把候选收敛至 `grid[1][1]`，桌面保留“推断采样”状态。VCS 默认 FSDB 和 Verilator VCD 在本夹具中丢失 25 ns 的中间状态，30 ns 的两个相容坐标均保留。
- [ ] **原版对照与多写进程。** Verdi T-2022.06-SP2 的 Temporal Flow View 导出 25 ns 的 `repeat_grid[0][3:0]` 与索引，以及 30 ns 的 `grid[0][3:0]` 与索引。此次原版导出只到总线层级，逐事件与逐位对照仍待验收。多个无条件写进程的可见变化见批次 1142。

类型检查、构建和空白检查通过。Node 集中回归通过 375 项，失败 0 项，按夹具配置跳过 682 项。OpenTitan 原子适配器检查 9 个模块与 1 组时钟，Nova FPnew 双标签检查 58 个模块与 10 组时钟。证据见 `/tmp/ww-multi-capture-1141-u1zZA0` 的 `vcs.ndjson`、`no-sequence.ndjson`、`settled.ndjson`、`verilator.ndjson`、`desktop/verified.json`、`oracle/oracle.log`、`regression.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1142

- [x] **多个写进程的可见变化。** 对无条件、整信号的非阻塞写入，结合可见写入序列、此前的时钟沿和 RHS 相容值。每笔可见写入都必须能配到独立的进程激活，只有所有可行配对都指向同一激活时才报告来源。35 ns 的两次变化分别由 `first_clk` 与 `second_clk` 触发，FSDB 序号为 3 → 5 与 8 → 10。VS Code 能分别展示 `repeat_grid[1][1]` 与 `repeat_grid[0][2]`。
- [x] **有序与无序对照。** Verdi SDK、独立读者和 delta FSDB 的结果一致。40 ns 时两个进程由同一沿触发，两路数据候选均保留。VCS 默认 FSDB 与 Verilator VCD 在 35 ns 的槽末值一致，缺少两次中间写入的来源证据。
- [ ] **原版与剩余边界。** Verdi T-2022.06-SP2 的 Temporal Flow View 在 35 ns 导出两路时钟、`repeat_grid[0][3:0]` 和索引，在 40 ns 导出 `grid` 两行和索引。逐事件写入归属仍缺少原版对照。多写进程的同值提交用执行记录验收，见批次 1143。

类型检查、构建和空白检查通过。Node 集中回归通过 380 项，失败 0 项，按夹具配置跳过 682 项。OpenTitan 原子适配器检查 9 个模块与 1 组时钟，Nova FPnew 双标签检查 58 个模块与 10 组时钟。证据见 `/tmp/ww-competing-capture-1142-ccJJiv` 的 `vcs.ndjson`、`settled.ndjson`、`verilator.ndjson`、`desktop/verified.json`、`oracle/oracle.log`、`regression.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1143

- [x] **执行探针采集动态 packed 读取。** 操作数映射识别多维选择中的条件表达式和带基数的整数字面量。插入探针时保留字面量，从当前求值一次性采集 packed 总线和索引。VCS 的两次求值均记录 `grid = 00100100`，各自的 `row` 为 0 和 1。执行记录使用完整写入覆盖和匹配的 FSDB 封存。
- [x] **按提交切换同值路径。** 14 ns 的两笔提交均保持 1。提交 11 从 `capture_a` 经 `grid[0][2]` 追到 `right_q`，提交 13 从 `capture_b` 经 `grid[1][1]` 追到 `left_q`。VS Code 可分别查看并跳到第 12 和 14 行。自动观察选择末次提交。
- [ ] **原版和纯波形边界。** Verdi T-2022.06-SP2 的 Temporal Flow View 在 14 ns 导出两路时钟、索引和 `grid[0][3:0]`。同值提交的逐笔证据来自 VCS 探针。Verilator VCD 上该查询锚定到最近的可见变化 4 ns，原版逐提交对照仍待验收。

类型检查、构建和空白检查通过。Node 集中回归通过 382 项，失败 0 项，按夹具配置跳过 681 项。OpenTitan 原子适配器检查 9 个模块与 1 组时钟，Nova FPnew 双标签检查 58 个模块与 10 组时钟。证据见 `/tmp/ww-recorded-packed-1143-LhxzpB` 的 `map-fixed.ndjson`、`recording/raw-fixed.jsonl`、`recording/sealed-covered.jsonl`、`trace-covered.ndjson`、`desktop/verified.json`、`oracle/oracle.log`、`regression-final.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1144

- [x] **执行探针采集多维部分选择。** 对最内层维度的 `+:` 和 `-:` 定宽读取，采集总线和各维运行时索引。VCS 封存的两笔同值提交均为 `2'b10`，分别记录 `row, offset` 为 `0, 0` 和 `1, 1`。
- [x] **逐位与桌面验收。** 升序内层声明 `[0:3]` 下，提交 12 的目的位 0、1 分别追到 `grid[0][1]`、`grid[0][0]`，提交 14 分别追到 `grid[1][3]`、`grid[1][2]`。VS Code 实测提交 12 的位 0 和提交 14 的位 1，并跳转到第 13、15 行。
- [ ] **原版和纯波形对照。** Verdi T-2022.06-SP2 对目的位 0、位 1 和向量 `[1:0]` 均生成 Temporal Flow View，导出两路时钟、`grid[0][0:3]` 及两个索引。原版逐提交归因仍待验收。Verilator 5.054 VCD 的位 1 查询锚定到 4 ns 的可见变化。

类型检查、构建和空白检查通过。Node 集中回归通过 383 项，失败 0 项，按夹具配置跳过 681 项。OpenTitan 原子适配器和 Nova FPnew 双标签分别复验 9 个和 58 个模块、1 组和 10 组时钟。证据见 `/tmp/ww-recorded-packed-parts-1144-tfejdO` 的 `map.ndjson`、`recording/raw.jsonl`、`recording/sealed-covered.jsonl`、`trace.ndjson`、`desktop/verified.json`、`oracle/lanes/oracle.log`、`verilator.ndjson`、`regression.log`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1145

- [x] **整向量 CDC 的逐坐标路径。** 一次查询可返回同一源寄存器经不同 packed 坐标的多条路径，各条保留自己的证据状态。VCS 执行记录的提交 12 展开为 `grid[0][0]` 和 `grid[0][1]`，提交 14 展开为 `grid[1][2]` 和 `grid[1][3]`。VS Code 两笔提交各显示两条路径并可跳到对应赋值。另验收同一个源位经过两条坐标不同、证据状态不同的路径。
- [x] **接口与显示边界。** 多条结果通过 `witnesses` 返回，原有 `witness` 仍提供主路径。每路源的附加路径收集上限为 64 条，超过时标记截断。
- [ ] **原版与波形对照。** Verdi T-2022.06-SP2 的整向量 Temporal Flow View 导出两路时钟、两个索引及 `grid[0][0:3]`，逐提交路径仍待对照。Verilator 5.054 VCD 在请求 14 ns 时仍锚定到 4 ns 的整向量变化。

类型检查、构建和空白检查通过。Node 集中回归通过 383 项，失败 0 项，按夹具配置跳过 681 项。随后新增的共享源位测试与动态部分选择测试共 2 项复验通过。OpenTitan 原子适配器和 Nova FPnew 双标签分别检查 9 个和 58 个模块、1 组和 10 组时钟。证据见 `/tmp/ww-vector-cdc-witness-1145-sY8OKi` 的 `trace.ndjson`、`desktop/verified.json`、`oracle/oracle.log`、`regression.log`、`focused.log`、`verilator.ndjson`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1146

- [x] **分支重汇合后的逐坐标路径。** 逐路径记录经过的节点，允许不同分支共用同一个中间节点，并在当前路径遇到反馈时停止。回归用例在共享节点两侧各有两个坐标，四种组合均可见，其中两条与录波一致、两条因证据不足标为可能。达到单源路径数或全局搜索上限时报告截断。
- [x] **VCS 和桌面复验。** 同值提交 12 与 14 的整向量查询分别保留两个坐标。桌面每笔提交显示两条路径，选择后跳转到对应赋值。
- [ ] **原版与波形对照。** Verdi T-2022.06-SP2 的整向量追踪导出两路时钟、`grid[0][0:3]` 和两个索引，原版逐提交路径仍待对照。Verilator 5.054 的同一查询锚定在 4 ns 的可见变化。

类型检查、构建和空白检查通过。Node 集中回归通过 384 项，失败 0 项，按夹具配置跳过 681 项。OpenTitan 原子适配器和 Nova FPnew 双标签分别复验 9 个和 58 个模块、1 组和 10 组时钟。证据见 `/tmp/ww-multipath-cdc-1146-ronusT` 的 `desktop/verified.json`、`oracle/oracle.log`、`regression.log`、`focused.log`、`verilator.ndjson`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1147

- [x] **按实际经过的中间节点筛选 CDC。** MCP 的 `wave_clock_domains` 支持 `observation.through`，按源到目的顺序指定 1–16 项中间信号或位。支持 HDL 坐标 `grid[0][0]` 以及坐标形式 `grid@{(0,0)}`。同一个共享节点两侧的约束必须在同一条见证路径上成立。测试覆盖反序、错误坐标及误把源寄存器当作中间节点。
- [x] **实录按提交筛选。** VCS 的提交 12 通过 `grid[0][0]` 返回 `right_q`，提交 14 通过 `grid@{(1,3)}` 返回 `left_q`。交换至另一提交的坐标时无匹配证据。MCP 在本批验收，VS Code 筛选入口见批次 1148。
- [ ] **原版与纯波形对照。** Verdi T-2022.06-SP2 的整向量追踪导出两路时钟、两维索引和 `grid[0][0:3]`。逐提交、逐中间坐标的路径仍缺少原版对照。Verilator VCD 在相同查询中锚定 4 ns，并保留可解释该时点的两个时钟域候选。

类型检查、构建和空白检查通过。Node 集中回归通过 385 项，失败 0 项，按夹具配置跳过 681 项。OpenTitan 原子适配器和 Nova FPnew 双标签分别复验 9 个和 58 个模块、1 组和 10 组时钟。证据见 `/tmp/ww-cdc-through-1147-9nW8YA` 的 `vcs.ndjson`、`desktop/verified.json`、`oracle/oracle.log`、`regression.log`、`verilator.ndjson`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1148

- [x] **VS Code 中间节点筛选。** CDC 观察结果提供 **Filter by intermediate signals…**。输入从源到目的的完整信号路径，使用箭头分隔。筛选复用当前游标处的时间图、目的位和已选提交。可编辑或清空筛选。没有匹配路径时显示无匹配，搜索达到上限时显示截断状态。
- [x] **桌面操作。** 在 VCS 录波及同值执行记录上，先验证错误坐标无匹配，再清空恢复两条路径。提交 12 筛选至 `grid[0][1]`，提交 14 筛选至 `grid[1][2]`，对应跳到赋值第 13、15 行。
- [ ] **原版与纯波形对照。** Verdi T-2022.06-SP2 的整向量追踪再次导出两路时钟、`grid[0][0:3]` 和两个索引，逐提交的筛选结果仍待原版对照。Verilator VCD 仍以 4 ns 的最近可见变化为观察锚点。

类型检查、构建和空白检查通过。Node 集中回归通过 385 项，失败 0 项，按夹具配置跳过 681 项。OpenTitan 原子适配器和 Nova FPnew 双标签分别复验 9 个和 58 个模块、1 组和 10 组时钟。证据见 `/tmp/ww-cdc-desktop-through-1148-TeSSf1` 的 `desktop/verified.json`、`desktop/filtered-12.png`、`desktop/filtered-14.png`、`oracle/oracle.log`、`regression.log`、`verilator.ndjson`、`opentitan.ndjson` 和 `nova.ndjson`。

### 长期对齐批次 1149

- [x] **批量重跑失败组代表。** MCP 的 `wave_regression_rerun` 支持显式选择多个失败组。重复选择只运行一次，未知组在启动任何重跑前报错。VS Code 的回归失败列表提供多选入口，结果可打开本次收集的回归。
- [x] **真实重跑。** 从 VCS、Verilator 和 OpenTitan 的初始日志得到四个失败组。VS Code 选中 UVM 超时和 SVA 失败，仅启动一个共享的 VCS 代表运行，两组均复现。通过通知打开收集结果，确认列表只显示该次运行的两个失败组。独立运行 Verilator 复现 UVM 文本日志中的超时。
- [ ] **原版对照。** 本机 Verdi T-2022.06-SP2 按 `RDA_UserGuide.pdf` 第 16–17 页，使用相同日志运行 `autorca -cfg binning.yaml`。Apex/Ultra 许可证签出失败，工具留下空对象报告。原版归类与代表选择仍待对照。

类型检查、构建和空白检查通过。Node 集中回归通过 385 项，失败 0 项，按夹具配置跳过 681 项。同 tick 毛刺、同 ID 插入重试与跨工作树失败归类三项专项回归均通过。证据见 `/tmp/ww-rda-bulk-groups-1149-YrviIB` 的 `regression.log` 和 `triage.ndjson`。

### 长期对齐批次 1150

- [x] **批量结果接入 VCS 调试。** VS Code 可在批量重跑时请求保存检查点。带可启动配置的结果提供恢复入口，可按代表运行、种子和记录选择。恢复配置复用单次重跑的 VCS UCLI 适配器。
- [x] **检查点恢复及失败时刻对照。** 用原 OpenTitan 仲裁仿真参数保存 370 ns 的检查点，VS Code 恢复后继续运行，在 375 ns 重现 `RoundRobinPointerWins_A`。省略 `+rv32a_random_delay=3` 的对照重跑在 275 ns 首次出现同组断言，报告仍能识别同组复现，同时标记首次失败时刻偏移。两个时刻均以飞秒保存，无可比较时间时保留已有的失败组状态。
- [ ] **原版与仿真器边界。** 本轮验证的是 VCS 保存的失败前状态。Verilator 样本用日志确认复现结果。本机 RDA 的原版检查点和交互行为仍待在 Apex/Ultra 许可可用时对照。

类型检查、构建和空白检查通过。Node 集中回归通过 386 项，失败 0 项，按夹具配置跳过 680 项。Nova FPnew 双标签录波复验 58 个模块和 10 个时钟源组。证据见 `/tmp/ww-rda-bulk-groups-1149-YrviIB` 的 `desktop/verified.json`、`desktop/checkpoint-verified.json`、`desktop/checkpoint-restored.png`、`timing-shift.ndjson`、`verilator-explicit.ndjson`、`oracle/oracle.log`、`nova.ndjson` 和 `regression-final.log`。

### 长期对齐批次 1151

- [x] **按失败记录定位。** 批量报告保留所选组的原始代表和同一运行首次复现的记录，包括各自的日志、来源和波形工程。VS Code 在重跑完成后可直接打开这些证据，并把波形游标放在所选记录的实际时刻。常规失败详情也提供按失败时刻打开候选波形的入口。
- [x] **OpenTitan 与 Verdi SmartLog 对照。** 省略延时参数的 VCS 重跑把首次失败从 375 ns 移到 275 ns。VS Code 实测定位到重跑日志第 6 行、`rv32a_atomic_adapter.sv` 第 917 行和波形 275 ns。用同一 VCS 重跑的波形转成 FSDB，按本机 `tcl.pdf` 第 1139、1145、1148–1149 页调用 SmartLog，原版 Tcl 接受日志行和 RTL 行跳转，并在显式同步 nWave 后把游标放到 275000 ps。
- [ ] **其余 SmartLog 流程。** 本轮核对的是记录、源码和波形定位。Upward Track 的组合过滤与汇总，以及从原版 RDA 分组直接进入 SmartLog 的流程仍待核查。

类型检查、构建和空白检查通过。Node 集中回归通过 386 项，失败 0 项，按夹具配置跳过 680 项。Verilator 重跑记录指向日志第 1 行，Nova FPnew 双标签录波复验两次响应时刻的源码追踪。证据见 `/tmp/ww-rda-evidence-1151-AKJtDZ` 的 `desktop/evidence-verified.json`、`oracle/oracle.log`、`oracle/smartlog.png`、`verilator.ndjson`、`nova.ndjson` 和 `regression.log`。

### 长期对齐批次 1152

- [x] **日志向前追查。** VS Code 可从原始或重跑失败行进入日志搜索，也可从当前文本日志的游标行进入。支持包含任一或全部关键词、排除关键词、变更起点及恢复起点历史。结果按实际行号倒序分页。从多次搜索选出的行可合并到同一摘要，支持删除、复制和回跳。MCP 的 `wave_log_track` 复用相同的文本过滤和分页规则。
- [x] **桌面和真实日志。** OpenTitan VCS 日志从断言第 6 行开始，组合搜索保留第 6 行。切换起点到第 9 行后搜索断言摘要，合并第 6、9 行并从摘要跳回第 6 行。独立 MCP 在 OpenTitan、Verilator 和 Nova 日志上分别匹配第 8、6 行，第 2、1 行及第 8、7 行。
- [ ] **原版与输入边界。** 按 `RDA_UserGuide.pdf` 第 19–20 页核对起点、关键词组合和多次搜索摘要。Verdi T-2022.06-SP2 SmartLog 能打开同一 OpenTitan 日志并定位第 9 行，原版 Upward Track 的组合结果尚未取到。当前 Workbench 搜索使用未压缩文本和字面关键词，摘要保留在本次查看期间。RDA 第 135 页的基于 VIP 属性自动收集相关消息仍待核查。

类型检查、构建和空白检查通过。Node 集中回归通过 387 项，失败 0 项，按夹具配置跳过 680 项。证据见 `/tmp/ww-log-track-1152-SR3lE3` 的 `desktop/track-verified.json`、`desktop/summary.png`、`real-log-results.ndjson`、`oracle/smartlog.png` 和 `regression.log`。

### 长期对齐批次 1153

- [x] **错误相关属性消息。** 新增 `wave_log_track` 的 related 模式，从错误锚点向上解析 `NAME(value)` 属性，支持限定属性名，返回共享属性的前序日志行和原始行号。普通关键词搜索仍使用独立路径。
- [x] **真实格式与 MCP。** 用 OpenTitan 风格的 `SRC(...)`、`ID(...)`、`ADDR(...)` 记录，MCP 从错误行返回同一 `ID/ADDR` 的前序接受消息。单元测试覆盖嵌套括号、限定属性和窗口边界。
- [ ] **桌面和原版限制。** VS Code 日志菜单已提供 **Collect related attribute messages…**，本轮桌面重启在验证进程退出阶段超时，尚未取得该菜单的稳定桌面证据。Verdi RDA 手册第 135–136 页限定原版自动关联为特定 Synopsys VIP 的属性格式，并受 `TBRCA_ENABLE_MA_UPWARD_TRACK_ANALYSIS=1` 控制。Workbench 当前实现只处理文本日志的 `NAME(value)` 结构，不宣称覆盖原版 VIP 识别器。

类型检查、构建和空白检查通过。Node 集中回归通过 388 项，失败 0 项，按夹具配置跳过 680 项。证据见 `/tmp/ww-log-track-1152-SR3lE3` 的 `related.ndjson`、`real-log-results.ndjson`、`desktop/track-verified.json` 和 `regression-final.log`。

### 长期对齐批次 1154

- [x] **Assertion Tab 式 attempt 汇总。** 新增 **Browse Assertion Attempts…** 入口。按断言路径聚合 attempt，显示总数、归一化的 pass/fail/vacuous/disabled/unknown 计数、原生 `match`/`failure`/`vacuous-success`/`no-match` 状态计数、首末物理时间和记录号，再进入单个 attempt。单个 attempt 继续复用现有波形游标、源码和失败信号追踪。
- [x] **真实 VCS 对照。** 使用 OpenTitan 仲裁器 VCS 日志读取 259 个验证事件，汇总出 `rv32a_atomic_adapter_tb.dut.RoundRobinPointerWins_A` 的 129 次失败 attempt，首末时刻为 375 ns 和 17.585 us。汇总测试保留全部原始记录号。
- [x] **原生 FSDB 状态对照。** 本机 Verdi T-2022.06-SP2 的 `evaluate_result.fsdb` 返回 12 个 attempt，coverage `complete=true`，包含 `match`、`vacuous-success`、`failure` 和 `no-match`。汇总保留这些原生状态，同时保留归一化结果和物理时间。Verdi `statistics.txt` 的每条 property 总数均为 3，成功/失败计数与 FSDB attempt 汇总一致。证据见 `/tmp/ww-verdi-sva.34a5tN/fsdb-assertion-summary.json` 和 `/tmp/ww-verdi-sva.34a5tN/verdi/statistics.txt`。
- [ ] **剩余 FSDB 边界。** accepted/disabled 的独立状态、property 子序列和局部变量仍需更完整的原生数据库夹具。当前入口对文本/VPI/FSDB 统一使用可读取的 `VerificationEvent` 字段，原生数据库没有字段时保留 unknown。

类型检查、构建和空白检查通过。Node 集中回归上一批通过 388 项，失败 0 项，按夹具配置跳过 680 项。证据见 `/tmp/ww-log-track-1152-SR3lE3` 的 `regression-final.log`、`assertion-summary.json` 和本批 Assertion 汇总测试。

### 长期对齐批次 1155

- [x] **Assertion 源码回退。** 原生 FSDB attempt 没有 source 字段时，Assertion attempt 选择会用附加 VCS KDB 按 assertion path 解析 declaration。解析成功后打开 assertion 声明位置，解析失败仍保留波形和 attempt 信息。
- [x] **真实 KDB 对照。** 对 `verification_timeline_tb.long_check` 使用本机 VCS `simv.daidir`，`wave_source` 返回 `probe.sv:22`，其余 property 通过同一索引可定位。该路径与原生 FSDB 的 12 个 attempt 汇总共用同一 assertion path。
- [ ] **剩余源信息。** 原生 FSDB 的 property 表达式、局部变量和子序列仍没有通过当前接口暴露。KDB 回退只提供 declaration/definition 位置。

类型检查、构建和空白检查通过。证据见 `/tmp/ww-verdi-sva.34a5tN/source-assertion.ndjson`、`fsdb-assertion-summary.json` 和 `verdi/statistics.txt`。

### 长期对齐批次 1156

- [x] **UVM 录制能力矩阵复核。** 真实 Verdi FSDB 的 phase 流返回 32 条记录，包含 common phase 的排队、开始和完成事件，保留 inst_id、domain、phase、时间和调用帧。factory 流返回 5 条记录，包含全局和实例 override 后的 SET/CREATE 事件及调用帧。
- [x] **VCS/OpenTitan 工作流入口复核。** 现有 VS Code 和 MCP 入口可以分别浏览 phase、objection、factory、sequence 及对象来源帧。UVM 事件与事务时间线使用相同 FSDB backend 和 coverage 字段。
- [ ] **剩余在线限制。** 未插桩在线会话的 factory 全量注册表、对象创建/销毁历史和自定义 phase 的完整枚举仍受 VCS UCLI 对关联数组和基类句柄的可见性限制。已有 factory.print 解析和 UCLI 局部对象查询继续作为能力边界内的回退。

证据见 /tmp/ww-fsdb-scale.jCzoQk/uvm-history/factory-history 的 uvm-summary.ndjson、uvm-summary.log，以及清单批次 321–330 的 VCS UCLI 和桌面记录。

### 长期对齐批次 1157

- [x] **Assertion 汇总接入后台。** 新增 MCP/前台工具 wave_assertion_summary，和 VS Code Assertion Attempts 入口使用同一汇总逻辑，返回 property 路径、归一化结果、原生状态、物理时间范围、记录号和 FSDB coverage。
- [x] **真实后台对照。** 对本机 Verdi evaluate_result.fsdb 返回 4 个 property 汇总和 complete=true coverage。long_check 与 short_check 各有 3 次 attempt，其中 2 次 vacuous-success、1 次 failure。后台输出与桌面汇总一致。
- [ ] **剩余字段。** property 子序列、局部变量和原生 accepted/disabled 独立字段仍受当前 FSDB/NPI 接口限制。

证据见 /tmp/ww-verdi-sva.34a5tN/summary.ndjson、fsdb-assertion-summary.json 和 verdi/statistics.txt。

### 长期对齐批次 1158

- [x] **断言状态输入边界。** 结构化 assertion 记录现在接受并保留 `accepted`、`disabled`、`incomplete` 和 `no-match`，汇总按归一化结果和原生状态分别计数。FSDB 原生状态 `accepted` 也映射为独立结果，避免把它折叠成普通 pass。
- [x] **集中回归。** 类型检查、构建和 `test/verification-assertion-summary.test.js` 三项均通过。`npm test` 全量通过 335 项、失败 0 项、跳过 736 项，覆盖断言解析、FSDB/VPI 对照、日志、事件汇总、比较、事务、追踪和回归归类。断言专项 `test/wave-compare.test.js` 仍为 109 项通过、0 项失败、14 项跳过。
- [ ] **剩余原生字段。** Verdi FSDB 当前接口仍未暴露 property 子序列、局部变量及 accepted/disabled 的额外原生字段，结构化输入已可保留这些独立状态。

证据为本次工作树的 `npm run typecheck`、`npm run build`、`node --test test/verification-assertion-summary.test.js` 和 `node --test test/wave-compare.test.js` 输出。

### 长期对齐批次 1159

- [x] **结构化 SVA 子序列和局部变量。** `VerificationEvent` 接受有限大小的 `subsequences` 和标量 `localVariables`，保留 property attempt 的阶段名称及采样值。Assertion Attempts 和普通验证时间轴显示这两类详情，非法嵌套对象和超限记录会标记为 invalid。
- [x] **输入回归。** 新增有效 metadata、`accepted`/`disabled`/`incomplete`/`no-match` 组合以及非法局部变量记录测试。类型检查、构建、断言汇总和日志追踪定向测试通过。随后全量 `npm test` 通过 336 项、失败 0 项、跳过 736 项，共 1072 项。
- [ ] **原生数据库边界。** 本机 Verdi FSDB/NPI 的 assertion callback 仍只返回 path、status、start 和 end，尚未取得可供该字段映射的原生子序列或局部变量数据。

### 长期对齐批次 1160

- [x] **后台断言详情。** `wave_assertion_summary` 现在同时返回按 property 聚合的 `summaries` 和逐 attempt 的 `attempts`。结构化记录中的子序列、标量局部变量、offending expressions、normalized/native status、时间和记录号可由 MCP/前台调用者读取。
- [x] **入口回归。** 断言汇总工具使用临时 JSONL 实测返回聚合和逐 attempt metadata，类型检查、构建及 6 项断言汇总测试通过。 随后 `test/mcp-headless.test.js` 通过 12 项、失败 0 项、跳过 519 项，确认 MCP host 注册路径。
- [ ] **原生字段边界。** FSDB/NPI 没有提供的 property 子序列、局部变量及额外 accepted/disabled 原生属性仍保持省略，并在清单中作为仿真器能力限制。

### 长期对齐批次 1161

- [x] **Upward Track 组合属性。** `wave_log_track` 的 related 模式新增 `attributeMode`。默认 `any` 保持现有共享属性追踪，`all` 要求每个选定属性同时匹配，结果回传实际模式供根因报告复现。
- [x] **输入和 MCP 回归。** 真实格式夹具覆盖同一 `SRC` 不同 `ID` 的排除规则，普通相关搜索、严格组合搜索和 MCP host 均通过。定向日志测试 3/3 通过，MCP 测试 12/12 通过，失败均为 0。
- [ ] **原版边界。** RDA 的 VIP 属性识别和跨消息自动收集仍需要原版 VIP 插桩及许可证可用时对照，Workbench 继续限定为文本日志中的显式 `NAME(value)` 属性。

### 长期对齐批次 1162

- [x] **桌面组合属性入口。** VS Code 的 **Collect related attribute messages…** 现在先选择任一或全部属性匹配，再把模式写入结果标题并复用同一 `wave_log_track` 逻辑。
- [x] **实现验证。** 类型检查、构建和 related log 三项测试通过。MCP host 已在批次 1161 验证 12 项通过。
- [ ] **原版对照。** 当前工作树没有可用的 VIP 插桩和 RDA Apex/Ultra 许可证，原版自动属性识别仍未取得可比结果。

### 长期对齐批次 1163

- [x] **桌面属性键选择。** related 日志入口现在可输入逗号分隔的 `NAME` 键，再选择任一或全部键匹配。空输入继续使用锚点行的全部属性，结果标题保留实际组合模式。
- [x] **回归。** 类型检查、构建和 9 项断言汇总及日志追踪测试通过，MCP 与后台行为保持一致。
- [ ] **原版边界。** Synopsys VIP 属性识别器和 RDA 自动收集仍未在当前许可证条件下取得原版证据。

### 长期对齐批次 1164

- [x] **FSM 重复转移记录。** `wave_fsm` 为每条状态边保留最多 256 个实际转移 tick，并标记超过上限的边。状态图逐次显示这些 tick，点击任一出现位置即可移动 A 游标，首次 occurrence 和 count 保持兼容。
- [x] **回归。** 类型检查、构建和 `wave-compare.test.js` 通过 109 项、失败 0 项、跳过 14 项。新增 FSM 断言确认返回 occurrence 列表。
- [ ] **原版边界。** nState 更复杂的布局编辑、状态表自动推导和超过 256 次边的交互性能仍待原版对照。

### 长期对齐批次 1165

- [x] **集中回归复核。** 在 FSM 重复转移、桌面日志属性键、结构化断言 metadata 和 MCP 逐 attempt 详情均已合入后，重新执行 `npm test`。1075 项测试中 339 项通过、0 项失败、736 项按夹具或外部工具条件跳过。
- [x] **覆盖范围。** 本次结果包含波形比较、同 tick 事件、事务配对、RTL trace、FSM、断言、UVM、日志追踪、回归归类、Verdi breakpoint 互导和模拟波形算子。
- [ ] **未启用夹具。** 736 项跳过项仍代表本机未同时启用的 Verdi FSDB、VCS、OpenTitan、Nova、Chromium 或外部许可证能力，具体限制继续由各批次记录。

### 长期对齐批次 1166

- [x] **FSM decoder 自动状态表。** `wave_fsm` 在未提供 `states` 时复用信号 decoder 中完整宽度、无分支的枚举规则，按 HDL 位宽生成四态编码和状态标签。显式 `states` 仍优先，用于覆盖或补充 decoder 标签。
- [x] **验证。** 类型检查、构建和 FSM 相关定向回归通过，新增测试覆盖完整宽度、部分 mask、分支和格式化标签过滤。随后全量 `npm test` 通过 339 项、失败 0 项、跳过 736 项，共 1075 项。
- [ ] **剩余范围。** 带分支字段、格式化标签和不完整 mask 的 decoder 规则仍按未知或显式状态表处理，nState 自动推导的复杂规则继续核对。

### 长期对齐批次 1167

- [x] **Assertion property 筛选。** `wave_assertion_summary` 新增可选精确 `property` 参数，统一过滤 JSONL、VPI 和 FSDB 读取结果，同时返回选中的路径、聚合摘要和逐 attempt 详情。
- [x] **回归。** 类型检查、构建和 6 项 assertion summary 测试通过，覆盖匹配 property、空结果和 metadata 保留。随后全量 `npm test` 通过 340 项、失败 0 项、跳过 736 项，共 1076 项。
- [ ] **原生筛选边界。** FSDB 后端仍依赖 Verdi NPI 返回的 path/status/time 字段，property 表达式和局部变量继续保持能力缺口。

### 长期对齐批次 1168

- [x] **Assertion 状态筛选。** `wave_assertion_summary` 新增 normalized `result` 和原生 `nativeStatus` 精确过滤，与 property 条件组合后同时作用于 summaries 和 attempts。
- [x] **回归。** 类型检查、构建和 6 项 assertion summary 测试通过，覆盖 accepted 状态与 native status 的组合筛选。随后全量 `npm test` 通过 340 项、失败 0 项、跳过 736 项，共 1076 项。
- [ ] **原生状态边界。** 未被 Verdi NPI 返回的 property 表达式、子序列和局部变量仍无法由状态筛选推导。

### 长期对齐批次 1169

- [x] **桌面 Assertion 状态筛选。** Assertion Attempts 入口新增 All、normalized result、native status 及二者组合筛选。筛选后的 property 摘要和逐 attempt 详情沿用后台同一条过滤语义。
- [x] **回归。** 类型检查、构建和 6 项 assertion summary 测试通过。随后全量 `npm test` 通过 340 项、失败 0 项、跳过 736 项，共 1076 项。
- [ ] **原生字段边界。** 桌面筛选仍只能使用 FSDB/NPI 实际返回的 path/status/time，property 表达式、子序列和局部变量继续保持未知。

### 长期对齐批次 1170

- [x] **nState 自循环绘制。** 状态图画布现在为 `from === to` 的状态边绘制可点击自循环箭头，避免零长度向量产生 NaN 并丢失该转移。列表和画布仍跳到同一 occurrence tick。
- [x] **验证。** 类型检查、构建和 FSM 相关定向测试通过。随后全量 `npm test` 通过 340 项、失败 0 项、跳过 736 项，共 1076 项。
- [ ] **原版边界。** 更复杂的 nState 自动布局、边交叉优化和大状态图性能仍待原版对照。

### 长期对齐批次 1171

- [x] **FSM 状态表合并语义。** `wave_fsm` 先加载 decoder 的完整宽度规则，再用调用者提供的 `states` 覆盖同编码或补充新编码，使 MCP 与桌面状态表行为一致。
- [x] **验证。** 类型检查、构建和 FSM 相关定向回归通过。
- [ ] **剩余范围。** decoder 分支字段、格式化标签和复杂自动布局仍保留原版对照缺口。

### 长期对齐批次 1172

- [x] **FSM MCP 实录验证。** 用模拟波形 backend 验证 `wave_fsm` 自动读取 decoder 标签，显式状态表覆盖已有编码并补充新编码，当前状态和转移标签均按合并结果返回。
- [x] **定向回归。** 类型检查、构建和 FSM decoder、MCP inspection 两项测试通过。随后全量 `npm test` 通过 341 项、失败 0 项、跳过 736 项，共 1077 项。
- [ ] **原版边界。** 更复杂 decoder 分支和 nState 自动布局继续保留原版对照缺口。

### 长期对齐批次 1173

- [x] **FSM 截断原因。** `wave_fsm` 在保留兼容的 `truncated` 外，新增 `transitionTruncated` 和 `sequenceTruncated`，状态图分别提示状态边和序列匹配的结果上限。
- [x] **验证。** 类型检查、构建和 FSM decoder、MCP inspection、波形比较定向测试通过。随后全量 `npm test` 通过 341 项、失败 0 项、跳过 736 项，共 1077 项。
- [ ] **原版边界。** 更高容量状态图和 nState 大库性能仍待原版对照。

### 长期对齐批次 1174

- [x] **大状态集图形布局。** nState 状态图现在对 2–64 个状态提供可视化。小图使用环形布局，大图使用网格布局，状态边和自循环仍可点击跳转到 occurrence tick。
- [x] **验证。** 类型检查、构建和 FSM decoder、MCP inspection 定向测试通过。随后全量 `npm test` 通过 341 项、失败 0 项、跳过 736 项，共 1077 项。随后全量 `npm test` 通过 341 项、失败 0 项、跳过 736 项，共 1077 项。
- [ ] **原版边界。** 超过 64 个状态、复杂边交叉优化和大图性能仍待原版 nState 对照。

### 长期对齐批次 1175

- [x] **同标签 decoder 分支。** FSM 自动状态表现在接受完整宽度、无格式字段且所有分支标签相同的 decoder 规则。分支标签不同的规则继续保留未知状态。
- [x] **验证。** 类型检查、构建和 FSM decoder、MCP inspection 定向测试通过。随后全量 `npm test` 通过 341 项、失败 0 项、跳过 736 项，共 1077 项。
- [ ] **剩余范围。** 分支标签不同、带格式字段和依赖运行时条件的 decoder 规则仍需更强的 nState 原版对照。

### 长期对齐批次 1176

- [x] **通配符信号检索。** `wave_search` 新增 `wildcard` 选项，支持 `*` 匹配任意层级路径字符、`?` 匹配单个字符，并按完整 `scope.name` 路径返回分页结果。桌面前台和 MCP 后台共用同一实现。
- [x] **旧版后台兼容。** 当前预编译 Rust backend 只提供普通文本搜索，因此通配符请求由 TypeScript 分页读取信号目录后过滤，避免把未识别字段传给旧二进制。新增大小写不敏感匹配和空结果边界测试。
- [x] **回归。** 类型检查、构建、VCD backend 协议测试和通配符单元测试通过，结果为 5 项通过、0 项失败、21 项跳过。
- [ ] **原版边界。** 尚未在 Verdi NPI `npi_find_signal_wildcard_dump` 上做逐项性能和语义对照，Rust backend 的原生通配符实现仍待可用 cargo 工具链后再接入。

### 长期对齐批次 1177

- [x] **nState 格式标签。** FSM 自动状态表现在展开完整宽度 decoder 规则中的 `{msb:lsb:hex|dec|signed|bin}` 字段，按规则编码生成可导航的状态标签。依赖运行时条件且分支标签不同的规则仍不会被误标记为静态状态。
- [x] **回归。** 类型检查、构建和 `wave-compare.test.js` 通过，覆盖二进制、十六进制、十进制和有符号字段的标签展开。
- [ ] **原版边界。** nState 的复杂格式化显示、运行时分支状态和超过 64 个节点的交互布局仍需 Verdi 对照。

### 长期对齐批次 1178

- [x] **大状态图扩展。** nState 画布现在支持最多 256 个状态，超过 24 个状态使用按节点数计算尺寸的网格布局并放入横向、纵向滚动容器。状态边仍沿用首个 occurrence 的可点击跳转，完整转移列表继续保留。
- [x] **性能回退。** 超过 256 个状态时仅省略画布并保留状态转换列表，避免一次性创建不可用的大画布。
- [ ] **原版边界。** 256 个状态以上的布局、边交叉优化和 Verdi nState 的编辑能力仍待原版对照。

### 长期对齐批次 1179

- [x] **完整状态规则的分支标签。** nState 自动状态表现在对完整宽度 decoder 规则按实际编码评估 `when` 掩码，选择 decoder 同样使用的首个命中分支。不同分支标签只在无法由该编码确定时保留为未知。
- [x] **回归。** 类型检查、构建和 `wave-compare.test.js` 覆盖同一编码命中多个分支、首分支优先、空条件回退基础标签以及格式字段展开。
- [ ] **原版边界。** 依赖其他信号或运行时对象的分支条件、nState 编辑后的分支优先级仍需 Verdi 对照。

### 长期对齐批次 1180

- [x] **桌面与 MCP 状态表一致。** VS Code nState 状态编码输入框现在复用 `decoderStateLabels`，桌面入口和 `wave_fsm` MCP 入口共同支持格式字段及可由编码确定的分支标签。
- [x] **验证。** 类型检查和构建通过，已有 FSM decoder 单元回归继续覆盖格式字段、确定性分支和显式状态覆盖。
- [ ] **原版边界。** 桌面编辑后的状态表持久化、Verdi nState 的图形化改名和运行时分支编辑仍需原版对照。

### 长期对齐批次 1181

- [x] **nState 工程持久化。** 桌面状态图输入的显式状态映射和连续序列现在随 `.waveproj` 保存、恢复和 VS Code 热退出备份恢复。相同信号再次编辑会替换旧表，未提供映射时不覆盖已有工程配置。
- [x] **输入校验。** 工程读取限制状态表数量、编码宽度、标签长度和序列长度，拒绝重复信号和非法四态键。
- [x] **工程读写回归。** Verilator 工程夹具验证保存后重新读取 `fsmViews`，并确认状态表和序列保持原值。
- [ ] **原版边界。** Verdi nState 图形化改名、边编辑和运行时条件编辑仍需原版对照。

### 长期对齐批次 1182

- [x] **工程状态回填。** 桌面 nState 命令重新打开工程后优先回填该信号保存的状态表和序列。没有工程配置时继续显示 decoder 自动状态表，避免已保存的手工映射只存在于文件而无法继续编辑。
- [x] **验证。** 类型检查和构建通过，状态分析仍经 `inspectStateMachine` 统一校验后才写回工程元数据。
- [ ] **原版边界。** 清除已保存状态表的专用 UI、图形化边编辑和 Verdi nState 的运行时分支编辑仍待对照。

### 长期对齐批次 1183

- [x] **FSM 工程配置入口统一。** MCP 和前台 `wave_fsm` 现在与桌面入口采用相同优先级，调用者显式传入的 `states` 或 `sequence` 优先，其次读取 `.waveproj` 的信号配置，最后使用 decoder 自动标签。
- [x] **验证。** 类型检查和构建通过，工程读取校验继续约束注入到 MCP/前台分析的状态表大小和格式。
- [ ] **原版边界。** Verdi nState 仍支持更丰富的图形化编辑和运行时条件编辑，当前工程配置只保存静态状态表与序列。

### 长期对齐批次 1184

- [x] **工程复制链路。** MCP `wave_save_project` 和回归重跑从已有 `.waveproj` 生成新工程时现在继续传递 `fsmViews`，避免工程复制或 triage 产物丢失 nState 状态表。
- [x] **验证。** 类型检查、构建和 MCP/Verilator 工程定向测试通过，旧工程没有 `fsmViews` 时仍按可选字段处理。
- [ ] **原版边界。** 回归归类中的 nState 图形编辑和 Verdi 原生状态表格式仍未有可比原版工程文件。

### 长期对齐批次 1185

- [x] **真实 headless MCP 验收。** 使用当前预编译 Rust VCD backend 打开 `examples/demo.vcd`，对 `tb.dut.clk` 传入 `LOW/HIGH` 状态表和 `LOW → HIGH` 序列，返回 10 个状态转移 occurrence、5 个连续序列匹配和完整的截断标志，随后正常关闭会话。
- [x] **入口证据。** MCP 响应中的 current、状态标签、转移计数、occurrences 和 sequence matches 与 `wave_fsm` 的结构化接口一致。
- [ ] **原版边界。** 本次是 Workbench headless backend 实测，Verdi nState 图形编辑、FSDB 原生状态表和运行时分支仍需原版对照。

### 长期对齐批次 1186

- [x] **当前构建的工程回填验收。** 直接启动当前仓库构建的 `dist/mcp-headless.js`，通过 stdio JSON-RPC 打开临时 `.waveproj`，不向 `wave_fsm` 传入 `states`，仍从项目 `fsmViews` 取得 `PROJECT_LOW/PROJECT_HIGH` 标签并完成 5 次序列匹配。
- [x] **实例隔离。** 外部 headless MCP 连接使用另一个工作区的旧进程，曾返回未配置状态表。使用当前构建的隔离进程复验后，项目状态注入、转移 occurrence 和序列结果均正确，旧进程结果不作为当前版本证据。
- [ ] **原版边界。** Verdi nState 图形编辑、FSDB 原生状态表和运行时分支仍需原版对照。

### 长期对齐批次 1187

- [x] **自动回归。** `test/mcp-headless.test.js` 新增临时 `.waveproj` 场景，打开项目后省略 `states` 调用 `wave_fsm`，验证当前构建返回项目标签和 5 个序列匹配。
- [x] **回归结果。** MCP 定向测试覆盖该入口，项目配置注入不再只依赖手工 stdio 验收。
- [ ] **原版边界。** Verdi nState 图形编辑、FSDB 原生状态表和运行时分支仍需原版对照。

### 长期对齐批次 1188

- [x] **真实 wildcard modport 对照。** VCS T-2022.06-SP2 编译 `wildcard_tb.sv` 生成 KDB 并运行到 4 ns。原生 KDB 和 independent KDB 均确认 `sink.link.selected` 映射到 `link.data[7]` 与 `link.data[5:4]`，组合 modport 测试各 1 项通过。
- [x] **端到端 RTL trace。** 当前构建的 headless MCP 从同一 VCD 和 KDB 追踪 `wildcard_tb.result[0]` 在 2 ns 的上游，返回 `wildcard_tb.link.data[4]`、`interfacePath=link.selected`、`interfaceRange=[5,4]`、`interfaceComponent=[1,2]` 和按位依赖。输入端的 testbench 过程写入保留为 `unresolvedHierarchicalWrite` frontier，结果标记 partial。
- [x] **能力边界记录。** wildcard modport 的结构映射和被选位传播已经有真实 VCS/KDB 与 independent 对照。TB 对 interface 实例的过程写入仍依赖执行记录或额外探针，不能从静态 KDB 单独声称已解析。
- [ ] **原版边界。** Verdi Trace X 的原生 wildcard modport 图形显示、FSDB interface 事件和同 tick 过程写入顺序仍需专项对照。

### 长期对齐批次 1189

- [x] **可重复 trace 回归。** 新增可选 `WAVE_TEST_WILDCARD_KDB` MCP 夹具测试，验证 wildcard modport 的 `result[0]` 查询返回 `link.data[4]` 按位绑定，并明确保留 `unresolvedHierarchicalWrite` 的 partial frontier。
- [x] **实测结果。** 使用本机 VCS KDB 和 independent KDB 生成的 `/tmp/wave-wildcard-kdb-i89h` 夹具运行该测试，端到端结果通过。
- [ ] **原版边界。** Verdi Trace X 的原生 wildcard modport 图形显示、FSDB interface 事件和同 tick 过程写入顺序仍需专项对照。

### 长期对齐批次 1190

- [x] **Verdi FSDB 原版读取。** 使用 VCS T-2022.06-SP2 加载 Verdi PLI 生成 wildcard FSDB，当前 Verdi NPI backend 返回 `native-fsdb`，搜索 `wildcard_tb.link.data` 找到 `data[7:4]`，FSDB 查询窗口覆盖 0–4 ns。
- [x] **FSDB RTL trace 对照。** 当前 headless MCP 通过 Verdi NPI FSDB 和 VCS KDB 从 `wildcard_tb.result[0]` 追到 `wildcard_tb.link.data[4]`，保留 `interfacePath=link.selected`、`interfaceRange=[5,4]`、`interfaceComponent=[1,2]` 和按位依赖。FSDB 采样模式为 `waveformChanges`，结果仍标记 partial。
- [x] **仿真器能力限制。** Verdi backend 日志确认 T-2022.06-SP2 NPI license 和读取均成功。自动生成的 VIDE workspace 使用了当前 VIDE 不接受的 `external_system_calls` 字段，因此报告 compilation gap，未被误报为 FSDB 读取失败。
- [ ] **原版边界。** Verdi Trace X 图形导出、FSDB interface 同 tick 过程写入顺序和兼容当前 VIDE 版本的 workspace 配置仍需专项核对。

### 长期对齐批次 1191

- [x] **VIDE manifest 兼容回退。** 打开 trace project 时，若当前 VIDE 明确拒绝可选的 `external_system_calls` 字段，Workbench 自动去掉该字段重试。其他 manifest 错误继续原样返回，避免把配置问题误报成 RTL trace 结果缺失。
- [x] **目标能力。** 该回退保留普通静态 Driver/Load 和 KDB/interface 解析，VCS PLI 外部调用关联在不支持该字段的 VIDE 版本中继续作为能力缺口记录。
- [ ] **原版边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义和完整 Trace X 图形导出仍需分别对照。

### 长期对齐批次 1192

- [x] **兼容回退实测。** 在同一 Verdi FSDB wildcard 夹具上重建当前 `dist/mcp-headless.js`，首次 manifest 被 VIDE 拒绝 `external_system_calls` 后自动重试成功。trace 结果的 `simulationProject` 不再包含 TOML 解析错误，只保留可解释的 `External VCS PLI callback execution was not verified.` 限制。
- [x] **功能保持。** Verdi NPI 仍返回 `native-fsdb`，`wildcard_tb.result[0]` 到 `wildcard_tb.link.data[4]` 的按位绑定、interface 元数据和 partial frontier 均保持不变。
- [ ] **原版边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义和完整 Trace X 图形导出仍需分别对照。

### 长期对齐批次 1193

- [x] **兼容回退单元保护。** 提取 `fallbackVideManifest`，只在 manifest 含 `external_system_calls` 且 VIDE 错误指向该字段时删除该行重试。无关错误和没有该字段的 manifest 都不会被吞掉或改写。
- [x] **回归。** `vide-project-config.test.js` 通过 11 项，新增测试覆盖成功回退、无关错误和缺少字段三种边界。
- [ ] **原版边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义和完整 Trace X 图形导出仍需分别对照。

### 长期对齐批次 1194

- [x] **回退误判收紧。** 只有 VIDE 错误文本明确提到 `external_system_calls` 时才触发兼容重试。其他未知字段、源文件错误或没有该字段的 manifest 都保持原错误路径。
- [x] **回归。** 配置测试新增 `other_field` 未知字段反例，确保兼容回退不会隐藏无关 manifest 错误。
- [ ] **原版边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义和完整 Trace X 图形导出仍需分别对照。

### 长期对齐批次 1195

- [x] **Verdi FSDB 可重复回归。** 新增可选 `WAVE_TEST_WILDCARD_FSDB` MCP 测试，打开 native-fsdb、附加 VCS KDB、搜索 wildcard interface 信号，并验证 `result[0]` 到 `link.data[4]` 的按位绑定和 partial coverage。
- [x] **实测夹具。** 使用本机 VCS/Verdi T-2022.06-SP2 生成的 `/tmp/wave-wildcard-fsdb-LEvW` 夹具运行，测试通过。
- [ ] **原版边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义和完整 Trace X 图形导出仍需分别对照。

### 长期对齐批次 1196

- [x] **清单状态审计。** 复核 breakpoint 互导记录后，将 batch 439 的过时未完成项改为已完成。后续批次已经覆盖其列出的周期、同 tick、源码和条件触发场景。
- [x] **保留真实限制。** 周期断点对 VCS 精确调度的依赖、Verilator `exactTimeBreakpoints: false` 和源码列、受保护源码等边界仍保持未完成状态，没有因清理旧 checkbox 而扩大完成声明。
- [ ] **长期边界。** 不同 VIDE 版本的外部调用字段命名、PLI 回调语义、完整 Trace X 图形导出和 breakpoint 跨会话复杂边界仍需分别对照。

### 长期对齐批次 1197

- [x] **RTL trace 计划同步。** 将 Phase 1 计划中的 wildcard modport 子范围补记为已完成，引用 VCS/KDB、independent KDB、Verdi FSDB 和 MCP 的真实证据，同时明确复杂运行时 interface 绑定及同 tick 外部写入仍未完成。
- [ ] **总项边界。** Phase 1 其余复杂 interface/modport 访问形式和跨作用域动态绑定仍需继续核查。

### 长期对齐批次 1198

- [x] **泛型 interface 真实对照。** VCS T-2022.06-SP2 编译 `generic_interface_tb.sv`，KDB 与 independent KDB 均确认 `source`、`sink` 泛型 formal 分别绑定 `narrow_channel.x` 和 `alternate_channel.y`，`link.data` 解析到各自 interface 实例。
- [x] **Verdi FSDB 历史。** 同一运行生成的 Verdi FSDB 由 native FSDB reader 读取，泛型端口输出的历史与独立 KDB 绑定保持一致。定向 KDB 和 backend 测试各 1 项通过。
- [x] **能力边界。** 静态泛型 interface 类型和成员绑定已覆盖。运行时 virtual interface 换绑、泛型数组的动态对象身份和同 tick 外部写入仍保持未完成。
- [ ] **总项边界。** Phase 1 其余复杂 interface/modport 访问形式和跨作用域动态绑定仍需继续核查。

### 长期对齐批次 1199

- [x] **泛型 modport 真实对照。** VCS T-2022.06-SP2 编译 `generic_modport_tb.sv`，independent KDB 确认显式 sender/receiver view 及 wrapper 转发路径分别绑定 `link.tx` 和 `link.rx`，未公开的 `link.unused` 不被解析。
- [x] **Verdi FSDB 历史。** 同一运行的 native FSDB backend 验证两个 interface 实例的 `data` 历史分别在 1 ns 和 3 ns 变化，定向 KDB 和 FSDB 测试各 1 项通过。
- [ ] **边界。** 泛型 interface 数组、virtual interface 运行时换绑和动态对象身份仍需继续对照。

### 长期对齐批次 1200

- [x] **泛型 interface 数组真实对照。** VCS T-2022.06-SP2 编译 `generic_array_tb.sv`，independent KDB 验证 `x[4]`、`x[5]`、`y[3]`、`y[2]` 的 element type、formal bounds 和声明顺序。
- [x] **Verdi FSDB 元数据与历史。** native FSDB reader 对四个重复声明元素分别找到唯一 `data`，并核对 1、2、3、4 ns 的独立变化历史。定向 KDB 和 FSDB 测试各 1 项通过。
- [ ] **边界。** virtual interface 运行时换绑、动态对象身份和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1201

- [x] **virtual interface 静态索引修正。** 真实 VCS/KDB 夹具复验显示，写入 virtual handle 的静态目标现在保留为 `write_port`，同时将物理 interface 绑定保留为 `unresolvedVirtualInterfaceBinding`。更新 MCP 回归，避免把已解析的 handle 目标错误当成缺失。
- [x] **能力边界。** 运行时从 `left` 换绑到 `right`、物理成员提交顺序和同 tick 外部写入仍必须依赖执行记录或探针，静态结果继续标记 partial。
- [ ] **边界。** virtual interface 运行时换绑、动态对象身份和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1202

- [x] **virtual interface 运行时执行记录。** 使用 VCS T-2022.06-SP2、VPI execution probe 和 `seal-vpi` 生成 15 条 `execution-v2.jsonl` 事件。MCP 回归确认 left 在 1 ns 写入、2 ns 读取，right 在 4 ns 写入、5 ns 读取，`result` 同时保留两次 physical read。
- [x] **换绑证据。** 执行事件分别记录 interface member、instance、read/write 方向和值变化，补足静态 `unresolvedVirtualInterfaceBinding` 无法提供的运行时实例身份。
- [ ] **边界。** 动态对象身份、任意外部 C 写入、同 tick 多次 virtual handle 换绑及复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1213

- [x] **集中回归。** virtual interface 换绑事件合入后执行完整 `npm test`，1083 项中 344 项通过、0 项失败、739 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及动态对象身份、任意外部 C 写入、同 tick 多次 virtual handle 换绑和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1203

- [x] **RTL trace 计划同步。** Phase 1 计划现在引用 virtual interface 的静态 handle 目标、VPI execution probe 和 MCP execution trace 证据，明确区分可复验的 physical member 访问与需要运行时绑定的 partial frontier。
- [ ] **剩余边界。** 动态对象身份、任意外部 C 写入、同 tick 多次 virtual handle 换绑及复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1204

- [x] **优先项摘要审计。** 顶部能力摘要已同步批次 3084–3121 的现状，同 ID 插入重试和跨工作树归组不再被描述为已知错误，证据不足的重复事务和未提交改名限制仍明确保留。

### 长期对齐批次 1205

- [x] **VIDE 可选字段兼容扩展。** 当前 VIDE 版本还拒绝 `default_timescale`。manifest 回退现在只针对错误明确指出的 `external_system_calls` 或 `default_timescale` 删除对应可选行，其他未知字段继续报错。
- [x] **回归。** 配置测试新增 `default_timescale` 回退和无关字段反例。泛型数组 VCS/KDB trace 复验不再因该字段产生 TOML compilation gap。
- [ ] **边界。** 不同 VIDE 版本对其他可选 manifest 字段的支持差异仍需逐版本核对。

### 长期对齐批次 1206

- [x] **连续字段回退。** trace project 打开现在最多迭代三次兼容重试，逐个移除当前 VIDE 明确拒绝的 `default_timescale` 和 `external_system_calls`。修复了两个字段同时存在时只完成一次回退的问题。
- [x] **回归。** manifest 单元测试覆盖两个可选字段连续删除，泛型 interface array 的真实 MCP trace 复验不再出现这两个 TOML compilation gap。
- [ ] **边界。** 不同 VIDE 版本对其他可选 manifest 字段的支持差异仍需逐版本核对。

### 长期对齐批次 1207

- [x] **泛型数组 trace 自动回归。** 新增可选 `WAVE_TEST_GENERIC_ARRAY_TRACE` MCP 测试，验证 `generic_tb.p` 在 1 ns 追到 `generic_tb.x[4].data`，并确认连续 manifest 回退后没有 `default_timescale` 或 `external_system_calls` compilation gap。
- [x] **实测结果。** 使用本机 VCS T-2022.06-SP2 KDB/VCD 夹具运行，测试通过。
- [ ] **边界。** 不同 VIDE 版本对其他可选 manifest 字段、virtual interface 动态绑定和复杂跨作用域数组访问仍需逐项核对。

### 长期对齐批次 1208

- [x] **nState 配置清除入口。** 桌面 `inspectFsm` 在已有工程状态表时提供专用的 `Clear saved state table` 操作，删除对应信号的 `fsmViews` 配置并标记工程为脏。下一次打开同一信号会回退到 decoder 自动状态表或四态值输入。
- [x] **验证。** 类型检查、构建和现有 FSM 工程持久化回归通过，清除操作复用工程读写链路，不改变显式编辑和 MCP 状态表优先级。
- [ ] **原版边界。** Verdi nState 图形化边编辑、运行时条件编辑和原生状态表格式仍需继续对照。

### 长期对齐批次 1209

- [x] **集中回归。** nState 清除入口合入后执行完整 `npm test`，1083 项中 344 项通过、0 项失败、739 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及 Verdi nState 图形化边编辑、运行时条件编辑和原生状态表格式仍需继续对照。

### 长期对齐批次 1210

- [x] **nState 图形化改名。** 状态图新增可点击的状态标签列表。改名后同步更新转移列表和画布，并写回当前信号的 `.waveproj` `fsmViews`，保留已有序列配置。
- [x] **验证。** 类型检查、构建，以及 `wave-compare` 和 Verilator 相关定向回归通过，130 项中 114 项通过、0 项失败、16 项跳过。
- [ ] **原版边界。** nState 图形化边编辑、运行时条件编辑和原生状态表格式仍需继续对照。

### 长期对齐批次 1211

- [x] **集中回归。** nState 图形化改名合入后执行完整 `npm test`，1083 项中 344 项通过、0 项失败、739 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及 nState 图形化边编辑、运行时条件编辑和原生状态表格式仍需继续对照。

### 长期对齐批次 1212

- [x] **virtual interface 换绑记录。** VCS VPI execution probe 现在从真实 decompile 和 interface handle 解析静态换绑，在执行事件中记录 `handle → physical interface instance`。物理 member 查询和根查询都会保留该 tick 的换绑事件。
- [x] **验证。** 真实 VCS T-2022.06-SP2 夹具验证 `write_port/read_port` 在 0 ns 绑定 `left`、3 ns 绑定 `right`，MCP execution trace 定向测试通过。无效的标量 RHS 不会被误记为 interface binding。
- [ ] **边界。** 动态对象身份、任意外部 C 写入、同 tick 多次 virtual handle 换绑及复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1214

- [x] **同 tick 多次换绑夹具。** 新增 `virtual_if_same_tick_tb.sv`，在 tick 0 连续执行 `write_port` 的 `left → right → left` 和 `read_port` 的 `right → left` 换绑，再写入物理 member。
- [x] **自动验收。** 可选 MCP 回归按 `ordinal` 检查两个物理 interface 查询和根查询都保留完整换绑顺序，覆盖 event log 的同 tick 有序语义。
- [ ] **边界。** 动态对象身份、任意外部 C 写入和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1215

- [x] **集中回归。** 同 tick virtual interface 换绑夹具合入后执行完整 `npm test`，1084 项中 344 项通过、0 项失败、740 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及动态对象身份、任意外部 C 写入和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1216

- [x] **仿真器边界复核。** 尝试用 VCS T-2022.06-SP2 编译二维 interface 数组端口，VCS 在源文件端口声明处直接报 `Unsupported MDA of interfaces`，未生成 KDB 或可执行仿真结果。
- [x] **证据处理。** 未将该编译器拒绝误记为 Workbench trace 失败，二维 interface 数组保持为仿真器能力限制，后续只对当前 VCS 能生成数据库的跨作用域数组形式继续验收。
- [ ] **剩余范围。** 动态对象身份、任意外部 C 写入和可被当前仿真器 elaboration 的复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1217

- [x] **VPI 外部写入事件。** VCS VPI recorder 新增 `wave_workbench_vpi_external_write`，`vcs_vpi_write_export.c` 和 link wrapper 在成功的 `vpi_put_value` 后为被 `+wave_watch` 选中的目标写入 `external-observation`，保存 API、值、tick 和 ordinal。
- [x] **离线回放语义。** execution reader 接受并报告 `externalWrite`，物理目标查询可将该事件与同 tick 的 value-change callback 一起保留。无匹配 watch 的 VPI 目标不生成伪事件。
- [x] **验证。** C11 语法检查、构建和 `rtl-execution` 定向测试通过。临时 VCS VPI system-task 夹具生成并 seal 后的 execution log 已成功回放 `tb.q=10100101` 的 `vpi_put_value` 事件。
- [x] **预先链接共享库。** 按 VCS `simv` 链接工作流将 export hook、Workbench VPI 库和独立 `libwriter.so` 一起链接，driver 不调用 recorder API，真实运行仍生成同一 `external-observation`。
- [ ] **边界。** 任意未接入 export 或 link wrapper 的外部 C 写入、延时提交、动态对象身份和跨作用域数组访问仍需继续对照。

### 长期对齐批次 1218

- [x] **集中回归。** VPI 外部写入事件合入后执行完整 `npm test`，1085 项中 345 项通过、0 项失败、740 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及未接入 wrapper 的外部 C 写入、动态对象身份和复杂跨作用域数组访问仍需继续对照。

### 长期对齐批次 1219

- [x] **跨作用域数组能力复核。** 真实 VCS 夹具使用一层 wrapper 将 `[3:2]` interface port 转发到 `[1:0]` leaf，并从顶层 `x[4:5]` 连接。VCS 可生成 KDB，但当前 independent Trace 对顶层 `p` 只返回 `unresolvedHierarchicalRead`，没有可复验的跨 wrapper interface 绑定。
- [x] **限制分类。** 二维 interface 数组端口由 VCS T-2022.06-SP2 在 elaboration 阶段直接报 `Unsupported MDA of interfaces`。一层 wrapper 的静态数据库缺口与该编译器限制分别保留。
- [ ] **剩余范围。** Vide/Verdi 原生 Trace X 的跨 wrapper interface 图形证据、其他可被当前仿真器 elaboration 的跨作用域数组形式和动态对象身份仍需继续对照。

### 长期对齐批次 1220

- [x] **外部 VPI 可重复夹具。** 将 VCS system-task 外部写入夹具和 C driver 加入 `test/fixtures/trace`，固定 `vcs_external_vpi_tb.q` 在 tick 1 写入 `10100101`。
- [x] **自动回放入口。** `WAVE_TEST_VCS_EXTERNAL_VPI` 可对 seal 后的真实 execution log 执行 reader 回归，检查 `externalWrite` 的 API、值、tick 和 ordinal。
- [ ] **剩余范围。** 未接入 export 或 link wrapper 的外部 C 写入、延时提交、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1221

- [x] **集中回归。** 可重复外部 VPI 夹具和 reader 测试合入后执行完整 `npm test`，1086 项中 345 项通过、0 项失败、741 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及未接入 export 或 link wrapper 的外部 C 写入、延时提交、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1222

- [x] **集中回归。** 预先链接共享库 hook 夹具合入后执行完整 `npm test`，1086 项中 345 项通过、0 项失败、741 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及未接入 export 或 link wrapper 的外部 C 写入、延时提交、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1223

- [x] **延时提交记录。** VPI wrapper 现在为 watched target 保存四态延时写入的待提交值，在 value-change callback 的实际 tick 生成 `external-observation`，并保留提交时 ordinal。
- [x] **验证夹具。** 新增一纳秒 `vpiTransportDelay` VCS 夹具，确认调用在 tick 1、提交和 external event 在 tick 2，离线 reader 保留 `10100101`。
- [ ] **边界。** 仅能解析带四态二进制值的当前 wrapper 路径，整数格式、延时写入被其他 writer 覆盖、专用 library handle 和更复杂的调度仍需继续对照。

### 长期对齐批次 1224

- [x] **集中回归。** 延时 external VPI 提交路径合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及整数格式、多个 writer 覆盖、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1225

- [x] **数值格式转换。** VPI pending external write 接受宽度不超过 32 位的 `vpiIntVal`，以及按 32 位 word 解码 aval/bval 的 `vpiVectorVal`。X/Z bit 按 VPI 四态编码保留，原有 `vpiBinStrVal` 路径继续保留。
- [x] **真实验收。** 延时 VCS 夹具使用 `vpiVectorVal` 写入 `10100101`，在 tick 2 提交并回放，定向 reader 测试通过。
- [ ] **边界。** 十六进制字符串、多个 writer 覆盖、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1226

- [x] **集中回归。** 整数格式延时 VPI 写入合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及 `vpiVectorVal`、十六进制字符串、多个 writer 覆盖、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1227

- [x] **集中回归。** `vpiVectorVal` 延时写入转换合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [x] **十六进制转换。** VPI pending external write 现在按 nibble 展开 `vpiHexStrVal`，支持定宽值和整 nibble 的 X/Z，并裁剪到 watched signal 声明宽度。
- [x] **真实验收。** 延时 VCS 夹具改用 `vpiHexStrVal="a5"`，在 tick 2 提交并回放为 `10100101`，定向 reader 测试通过。
- [ ] **剩余范围。** 跳过项以及多个 writer 覆盖、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1228

- [x] **集中回归。** `vpiHexStrVal` 延时写入转换合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及多个 writer 覆盖、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1229

- [x] **同 tick pending 清理。** 延时 external VPI pending 项现在保存可确定的 due tick。同一 watched target、同一值和同一提交 tick 的多个 pending writer 在一次 value-change callback 中合并清理，避免后续提交留下过期归因。
- [x] **兼容回退。** 无法从 VPI delay 结构确定 due tick 的写入继续按单个值匹配，已有立即写入和 bin/vector/hex/int 格式保持原路径。
- [ ] **剩余范围。** 多 writer 在同 tick 产生不同值、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1230

- [x] **集中回归。** 同 tick delayed VPI writer pending 清理合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及多 writer 不同值、专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1232

- [x] **集中回归。** 同 due tick 不同值 writer 及过期 pending 清理合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1234

- [x] **集中回归。** `cbAfterDelay` 同值提交回退合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1235

- [x] **nState 转移标签编辑。** 状态图转移列表现在提供可编辑标签。标签按 `from>to` 四态编码保存到 `fsmViews.transitionLabels`，MCP、桌面和重开工程都会复用。
- [x] **输入与持久化校验。** 工程读写限制转移键、标签长度和数量。空标签删除该转移的自定义标签，分析结果继续保留原始 occurrence 和状态路径。
- [x] **回归。** FSM 分析覆盖转移标签读取，Verilator 工程 round-trip 覆盖标签持久化，类型检查和构建通过。
- [ ] **原版边界。** 运行时条件编辑、边的几何布局优化和 Verdi 原生状态表格式仍需继续对照。

### 长期对齐批次 1236

- [x] **集中回归。** nState 转移标签编辑合入后执行完整 `npm test`，1087 项中 345 项通过、0 项失败、742 项按夹具或外部工具条件跳过。
- [ ] **剩余范围。** 跳过项以及运行时条件编辑、边的几何布局优化和 Verdi 原生状态表格式仍需继续对照。

### 长期对齐批次 1237

- [x] **本机手册复核。** Verdi T-2022.06-SP2 `verdi.pdf` pp. 661–670 明确列出 Transition Condition 显示开关、State Animation、Active Annotation、Previous/Next State 和 Search Sequence 的 New/Modify/Delete 操作。
- [x] **范围同步。** Workbench 已覆盖状态动画式 cursor 联动、序列搜索和转移标签持久化。清单继续保留原版 Transition Condition 表达式显示、运行时条件编辑、复杂几何布局和原生状态表格式缺口。
- [ ] **剩余范围。** 原版条件表达式显示和运行时编辑仍需在可取得原生导出或桌面证据时继续对照。

### 长期对齐批次 1238

- [x] **nState Transition Condition 注释。** 状态边现在支持按 `from>to` 四态编码保存条件表达式。MCP `wave_fsm`、前台工具和桌面状态图均返回该字段，状态图提供独立的条件编辑按钮，清空输入会删除注释。状态标签、转移标签和条件注释在状态改名、工程保存及重开时保持。
- [x] **输入与接口校验。** 工程文件和 `wave_fsm` 请求限制条件键、数量、控制字符及 4096 字符长度。原始转移 occurrence、计数和序列搜索不受注释影响。
- [x] **回归。** 类型检查、构建、FSM 定向回归和全量 `npm test` 通过。全量结果为 1087 项测试，345 项通过，0 项失败，742 项按夹具或外部工具条件跳过。
- [ ] **原版边界。** 当前条件是工程级可编辑注释。Verdi 原生运行时条件表达式自动推导、边的几何布局优化和原生状态表格式仍需继续对照。

### 长期对齐批次 1239

- [x] **Transition Condition 显示开关。** nState 状态图增加与 Verdi `View -> Transition Condition` 对应的显示切换。隐藏时保留边的位置和编辑入口，重新显示即可恢复条件文本。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过，125 项中 111 项通过、0 项失败、14 项跳过。
- [ ] **原版边界。** 当前开关作用于 Workbench 状态图。Verdi 的 Junction、Transition Action、State Action 和自动布局仍需继续对照。

### 长期对齐批次 1240

- [x] **nState Transition Action 注释。** 状态边现在支持按 `from>to` 四态编码保存动作文本。MCP、前台工具和桌面状态图均返回动作字段，状态图提供独立编辑按钮，清空输入会删除动作注释。
- [x] **持久化与回归。** 状态改名、条件或标签编辑、工程保存和重开均保留动作注释。类型检查、构建和 FSM/比较定向回归通过，130 项中 114 项通过、0 项失败、16 项跳过。
- [ ] **原版边界。** 当前动作是工程级可编辑注释。Verdi 原生 Transition Action、State Action 自动提取、Junction 和自动布局仍需继续对照。

### 长期对齐批次 1241

- [x] **nState State Action 注释。** 状态列表现在支持按四态状态编码保存动作文本。MCP、前台工具和桌面状态图均返回状态动作，状态图提供独立编辑按钮，清空输入会删除注释。
- [x] **持久化与回归。** 状态标签、转移标签、条件及动作编辑不会丢失状态动作。类型检查、构建和 FSM/比较定向回归通过，130 项中 114 项通过、0 项失败、16 项跳过。
- [ ] **原版边界。** 当前动作是工程级可编辑注释。Verdi 原生 State Action 自动提取、Transition Action/Junction 和自动布局仍需继续对照。

### 长期对齐批次 1242

- [x] **nState 动作显示开关。** 状态图增加 `Transition Action` 和 `State Action` 的独立显示切换。隐藏时保留图形行和编辑入口，重新显示可恢复动作文本。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归继续通过。全量回归将在本批提交前复核。
- [ ] **原版边界。** Verdi 的动作自动提取、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1243

- [x] **nState 视图缩放。** 状态图增加 `Zoom In`、`Zoom Out` 和 `Zoom All`，支持 0.25×–4× 视图缩放，边的点击定位继续使用画布坐标。
- [x] **验证。** 类型检查、构建、FSM/比较定向回归和全量回归通过。
- [ ] **原版边界。** Verdi 的 Fit Select Set、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1244

- [x] **nState Find State。** 状态图增加状态名和四态编码搜索，回车或点击 Find 会定位并聚焦匹配状态条目。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi Find State 的图内平移高亮、Fit Select Set、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1245

- [x] **nState Previous/Next State。** 状态图增加前后状态按钮，按当前 A 游标选择严格相邻的转移 occurrence，并同步波形游标。首尾没有可用转移时保持当前位置。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi State Animation 的状态高亮、重复同状态事件、Active Annotation、Fit Select Set 和自动布局仍需继续对照。

### 长期对齐批次 1246

- [x] **nState 加入波形。** 状态图增加 `Add State Signal to Waveform`，将当前状态信号加入现有波形行，并复用当前游标和工程视图。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi 同时加入时钟信号、Active Annotation、Fit Select Set、Junction 和自动布局仍需继续对照。

### 长期对齐批次 1247

- [x] **nState Active Annotation 与 State Animation 开关。** 状态图增加活动标注和状态动画的独立开关。活动标注控制当前状态文本及图形高亮，状态动画开关控制 Previous/Next State 操作。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi 活动标注的原生信号值、重复同状态事件、时钟联动、Fit Select Set、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1248

- [x] **Active Annotation 转移弧。** 状态图活动标注现在按当前游标选择最近已发生的转移 occurrence，并同时高亮对应转移弧和当前状态。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi 原生状态值、时钟联动、重复同状态事件、Fit Select Set、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1249

- [x] **nState Large Font。** 状态图增加 Large Font 开关，统一放大状态列表、标注和操作控件，保持画布坐标和边点击行为不变。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi Fit Select Set、Junction、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1250

- [x] **nState Junction 与 Fit Select Set。** 状态图增加 Junction 中点辅助节点开关，以及把当前活动状态滚动到可见区域的 Fit Select Set 操作。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi Junction 的复杂条件分段、选择集缩放、端口链接和自动布局仍需继续对照。

### 长期对齐批次 1251

- [x] **nState 快捷键。** 状态图支持 `Shift+Z` 放大、`Z` 缩小、`F` 全部缩放、`X` 切换活动标注和 `A` 聚焦 Find State。输入框及按钮获得焦点时保留浏览器默认行为。
- [x] **验证。** 类型检查、构建和 FSM/比较定向回归通过。
- [ ] **原版边界。** Verdi Search Sequence、端口链接、Junction 复杂布局和其余原生快捷键仍需继续对照。

### 长期对齐批次 1252

- [x] **nState 图形导航。** 对照本机 Verdi T-2022.06-SP2 手册第 663–666 页，Zoom All 适配画布视口，Fit Select Set 缩放并定位选中的节点。Find State 在画布中定位并高亮节点。可用 Ctrl 或 Cmd 点选多个节点，方向键平移，Last View 在两个视图间切换。Fit All Always 随视口尺寸变化重新适配。
- [x] **活动标注。** 开关切换、重命名和 Junction 重绘时沿用最新游标。转移弧查找覆盖同一条边的多次已保存 occurrence。处于同一 tick 且目标相同的多个候选弧保持无高亮。
- [x] **集中验收。** Chromium 读取 demo VCD，验证选中缩放、上一个视图、窗口变窄后的自动适配和游标标注恢复。合并后的 Node 回归通过 350 项，失败 0 项，按夹具配置跳过 737 项。有序 VCS FSDB 毛刺通过 Verdi SDK 和独立读者复验。同 ID 插入重试、跨工作树归组、OpenTitan/Nova 原生 TL-UL 关联及 OpenTitan 多种子根因归组通过。日志见 `/tmp/ww-nstate-1252-regression.log`。
- [ ] **剩余范围。** 转移弧仍受 occurrence 保存上限约束。原版 nState 的条件分段、端口链接、自动提取和 VS Code VNC 对照继续跟踪。

### 长期对齐批次 1253

- [x] **按录波跳转和标注。** Previous/Next State 直接查询当前游标前后的录波事件，Active Annotation 使用游标处最近的实际转移。两者均覆盖状态转移列表每条边最多保留 256 条时间记录之后的变化。录波保留同 tick 事件顺序时，以该 tick 的最后一次转移决定活动弧。
- [x] **集中验收。** 类型检查和构建通过。Chromium 验证前后跳转同步波形游标。Node 回归通过 351 项、失败 0 项、按夹具配置跳过 737 项，覆盖同 tick 毛刺、同 ID 插入重试、跨工作树归组、OpenTitan/Nova 原生 TL-UL 关联和 OpenTitan 多种子根因归组。日志见 `/tmp/ww-nstate-1253-jEZtXQ/regression.log`。
- [x] **真实录波对照。** VCS T-2022.06-SP2 使用 `+fsdb+delta +fsdb+sequential` 生成 FSDB，Verdi SDK 和独立读者均验证跳到 599 ns，并在 601 ns 识别最后一条弧 `01 → 10`。同一夹具由 Verilator 5.054 生成的 VCD 也能跳到 599 ns，601 ns 处记录槽末变化 `00 → 10`。结果见 `/tmp/ww-nstate-1253-jEZtXQ/verified.ndjson`。
- [ ] **剩余范围。** 当前游标以 tick 定位。继续对照 Verdi State Animation 的重复同状态采样，以及命名序列、原生条件和动作提取、端口链接。原版 nState 与 VS Code 的 VNC 交互仍待验收，本批原版 nWave 探针因 Xvfb 缺少默认字体未启动。

### 长期对齐批次 1254

- [x] **nState 命名序列。** 按本机 Verdi T-2022.06-SP2 命令手册第 669–671、688–689 页及 Tcl 手册第 731、736–737 页，增加新建、修改、删除、清空序列，以及按状态或序列向前、向后搜索。支持 `状态:N` 和 `状态:*`，匹配区间按末次采样定位游标。可随 `.waveproj` 保存，并由前台和 headless `wave_fsm` 按名称读取。以录波事件为来源的搜索和旧工程的 `sequence` 字段继续可用。
- [x] **时钟步进与状态延迟。** 按命令手册第 667–669 页，可绑定上升沿或下降沿，指定相对时钟沿的整数 tick 延迟，并逐个有效采样点步进，包括状态编码相同的相邻周期。`Add Signal(s) to Waveform` 可同时加入状态和绑定的时钟信号。
- [x] **集中验收。** Chromium 验证创建命名序列、游标跳转和时钟配置。VCS T-2022.06-SP2 和 Verilator 5.054 分别生成真实 FSDB 和 VCD。Workbench 的 Verdi SDK、独立 FSDB 和 VCD 三条读取路径均在 7–37 ns 匹配 `IDLE, BUSY:2, DONE`，并在 17、27 ns 的两个 `BUSY` 样本之间双向步进。Node 回归通过 352 项、失败 0 项、按夹具配置跳过 737 项，包括同 tick 毛刺、同 ID 插入重试、跨工作树归组、OpenTitan/Nova 原生 TL-UL 和 OpenTitan 多种子归组。证据见 `/tmp/ww-nstate-1254.l6Vc3V/`。
- [ ] **原版与剩余范围。** 本机系统 Xvfb 可启动 Verdi，但原版 nState 批处理在超时前未执行探针。原版序列光标和 VS Code VNC 交互仍待验收。Workbench 当前使用手动时钟绑定、手动延迟及采样 tick 末值，精确循环次数支持 1–9999。继续对照原版 State Delay 自动检测、重复状态的转移弧高亮、条件和动作自动提取及端口链接。

### 长期对齐批次 1255

- [x] **State Delay 检测。** 对照 Verdi 命令手册第 671 页，状态图的 `Detect State Delay` 从绑定时钟沿到已知状态变化计算偏移。至少两个独立时钟周期的偏移一致才写入工程。单周期多次变化或偏移冲突会报告歧义，已有配置继续可用。`wave_fsm` 的 `detectStateDelay` 可在指定时间窗返回偏移和观测数。
- [x] **时钟采样标注。** 绑定时钟后，Active Annotation 显示游标处最近的有效采样时间，并高亮前后状态和对应弧。相邻周期编码相同时画出自环。采样弧由录波计算，原始事件表仍可供定位同 tick 变化。
- [x] **集中验收。** VCS FSDB 的 Verdi SDK 和独立读者，以及 Verilator VCD 读者，均从三个变化检测到 2 ns 延迟，并在 27 ns 给出 `01 → 01` 自环。Chromium 验证配置后刷新采样标注并显示延迟冲突。类型检查、构建和定向测试通过。Node 回归通过 352 项、失败 0 项、按夹具配置跳过 737 项。证据见 `/tmp/ww-nstate-1255.dUbL5F/`。
- [x] **原版 nWave 录波对照。** Verdi T-2022.06-SP2 在 VNC `:25` 上运行 `nWave -nogui`，读取 7、17、27、37、47 ns 的状态为 `00、01、01、10、00`，与 Workbench 样本一致。原始输出见 `/tmp/ww-nstate-1255.dUbL5F/original/nwave.out`。
- [ ] **原版 nState 与剩余范围。** `fsmAnalyzeFSM` 使用模块实例 `fsm_tb.dut` 返回 0。Tcl 手册要求传入 nSchema 识别的完整 FSM 实例，识别探针在 Xvfb 和 VNC 均超时。原版 Detect 结果、序列游标及 VS Code VNC 交互继续待核对。Workbench 的检测基于可见的已知态变化，采样值取 tick 末值。

### 长期对齐批次 1256

- [x] **RTL 条件和源码导航。** 对照 Verdi 命令手册第 672–675 页，nState 的 `Load RTL Conditions` 从链接的 VIDE RTL 追踪读取当前态、可确认的下一态、边沿触发信号、条件输入和转移赋值候选。状态图可跳到转移赋值源码，并将已录波的条件输入加入波形。前台和 headless `wave_fsm` 可用 `rtl: true` 取得相同信息。
- [x] **两进程 FSM 实测。** VCS T-2022.06-SP2 FSDB 和 Verilator 5.054 VCD 加设计数据库的数据在六条 RTL 候选、条件、触发沿及源码位置上完全一致，包含正常转移和复位分支。Chromium 验证从状态图打开对应 RTL。类型检查、构建通过。Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。日志和对照输出见 `/tmp/ww-nstate-1256.KB6l2M/`。
- [ ] **剩余范围。** 当前提取以可解析的整信号赋值和条件为依据，保存各条源码候选，赋值覆盖顺序、动作提取及 FSM 间端口连接仍需实现。实测中 VIDE 对该夹具的局部命名常量未返回值，相关赋值报告为未解析。原版 Verdi 在 VNC 加载自带 VHDL 示例并打开 nSchema，顶层 `system` 查询返回 0，尚未得到子实例的原生状态图及条件表。

### 长期对齐批次 1257

- [x] **RTL 状态编码及固定 NBA 延迟。** 使用当前版 VIDE 并显式链接 VCS KDB 或 Verilator 设计索引后，两端均自动识别模块 `localparam` 的状态编码。对 `current <= #2 next`，VIDE 单独输出 RHS 和精确物理延迟，Workbench 随跨实例 ID 映射传递该字段，并在 nState RTL 条件表显示延迟。普通赋值值字段维持原有追踪语义。
- [x] **真实仿真对照。** 命名 `localparam` 和 SystemVerilog `enum` 两种夹具的 VCS FSDB 与 Verilator VCD 对照均自动得到 `IDLE`、`BUSY`、`DONE` 和六条一致候选，未解析赋值数均为零。枚举夹具的三条非复位转移均携带 2 ns 延迟。对照输出见 `/tmp/ww-nstate-1257.NA3Gw3/after.ndjson`。
- [x] **集中回归。** 以 GCC 14 的 C++ 运行库完成 VIDE 链接，赋值追踪单元测试 49 项通过。使用本次构建的 VIDE，Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。类型检查和 Chromium 的状态图延迟显示、源码跳转通过。
- [ ] **剩余范围。** 固定延迟字段覆盖可解析的字面量和整信号 NBA。动态或事件控制延迟、赋值覆盖顺序、动作提取、FSM 间端口连接及原版 nState 条件表仍待验证或实现。

### 长期对齐批次 1258

- [x] **RTL 写入优先级与保持。** VIDE 标记可按源码顺序执行的单目标过程。Workbench 在同一过程、同种赋值及相同延迟内计算后续写入的覆盖条件，移除确定会被覆盖的分支，同时显示显式自赋值和可确认的隐式保持。可从条件表分别跳到原赋值和覆盖赋值。
- [x] **仿真验收。** VCS 和 Verilator 的同一夹具给出一致的优先级与保持条件。15 ns 时 `request` 和 `urgent` 同时有效，两条状态输出均变为 `10`，与原版 Verdi `fsdbreport` 一致。25 ns 时只剩 `request`，直接 NBA 路径写入 `01`。Chromium 验证两处源码跳转，Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。输出见 `/tmp/ww-nstate-1258.SZOcgT/`。
- [x] **VIDE 回归。** 赋值追踪测试 50 项通过，覆盖可排序过程及循环、同过程写入其他目标时的保守处理。
- [ ] **剩余范围。** 跨过程竞争、循环、过程内时序控制及混合延迟的覆盖顺序仍待实现。原版 nWave 图形探针本次超时。原版 nState 条件表、动作提取和 FSM 端口连接继续待核对。

### 长期对齐批次 1259

- [x] **RTL 状态及转移动作。** `Load RTL Conditions` 联合上游赋值和下游负载追踪，显示由当前状态驱动的组合赋值，以及与状态转移写入共享同一过程和控制分支的动作。保留源语句、可求值的 RHS 和已解析的单级输出端口连接。可打开动作源码，或把动作信号加入波形。前台和 headless `wave_fsm` 的 `rtl: true` 一并返回这些字段。
- [x] **真实仿真对照。** VCS FSDB 和 Verilator VCD 的提取结果一致。`Idle` 时 `ready=1`、`busy=0`，`Busy` 时相反。`Idle → Busy` 分支关联 `pulse=1` 赋值及顶层连接 `action_tb.pulse`。原版 Verdi `fsdbreport` 确认 11 ns 时脉冲拉高，15 ns 进入 `Busy` 时拉低。Chromium 验证动作源码导航，Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。证据见 `/tmp/ww-nstate-1259.0ugdo1/`。
- [ ] **剩余范围。** 动作覆盖顺序、跨过程动作关联、跨 FSM 端口导航以及原版 nState 动作表的直接对照仍待完成。

### 长期对齐批次 1260

- [x] **跨 FSM 端口链路。** `Port Links` 显示从当前状态出发、经过已解析的端口连接、到达另一个实例的状态寄存器的最短 RTL 路径。可逐段打开源码，或沿用当前录波游标打开目标状态图。`wave_fsm` 的 `rtl: true` 返回路径及源码位置。
- [x] **真实仿真对照。** VCS FSDB 和 Verilator VCD 得到同一条五段路径，经过发送端输出、顶层连线、接收端输入和下一态逻辑。连接到同一输入的计数器未被识别为状态机。原版 `fsdbreport` 确认 15 ns 的 `dispatch` 和 25 ns 的 `Idle → Run`。Chromium 验证开关、单段源码跳转和目标状态图保留游标。Node 回归通过 352 项、失败 0 项、跳过 737 项。证据见 `/tmp/ww-nstate-1260.W2hKf3/`。
- [ ] **剩余范围。** 导航覆盖可解析的单目标 RTL 依赖及带自状态控制的边沿触发存储。反向端口导航、同图布局、未录波状态的图形展示以及原版 nState 端口链路交互仍待完成。

### 长期对齐批次 1261

- [x] **双向端口导航。** `Port Links` 提供上游和下游状态图入口，上游搜索在遇到时序生产者时停止。两端按信号流向展示源码路径，打开目标图时复用当前录波游标，并直接载入该图已提取的 RTL 条件和端口链路。
- [x] **仿真对照。** VCS 与 Verilator 从接收端反查到相同的发送端。上下游查询得到完全一致的五段依赖和源码位置，25 ns 的 `Idle → Run` 与原版 `fsdbreport` 一致。Chromium 验证从发送端打开接收端并沿上游链路返回，两次均保留游标。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1261.55CIbe/`。
- [ ] **剩余范围。** 多状态机同图布局、未录波状态的图形展示以及原版 nState 端口链路交互继续待验收。

### 长期对齐批次 1262

- [x] **相连 FSM 同窗。** `Show connected FSMs` 在当前状态图窗口按上游、当前和下游展示状态与转移。各状态机复用波形游标，并根据各自配置的时钟采样。点击已录波转移会移动游标。仅在 RTL 中发现的转移也显示在同一视图，跳转按钮为禁用状态。
- [x] **仿真对照。** 在 VCS FSDB 和 Verilator VCD 中，共享游标 15 ns 时发送端和接收端分别为 `1`、`00`，25 ns 时为 `0`、`01`。Chromium 验证两张状态卡随游标同步更新，并能从相连状态机的转移跳转。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1262.bOiAny/`。
- [ ] **剩余范围。** 同窗布局展示当前 FSM 直接识别的上下游状态机。未录波状态信号的完整图形、全网布局和原版 nState 图形对照仍待完成。

### 长期对齐批次 1263

- [x] **未录波 FSM 静态图。** 设计索引确认状态寄存器和位宽后，`wave_fsm` 的 `rtl: true` 可提取 RTL 状态、转移和端口链路。独立状态图和相连 FSM 同窗视图均展示这些状态及转移。静态转移打开对应 RTL 源码，波形控制根据录波可用性禁用。
- [x] **真实仿真对照。** VCS 只保存发送模块，Verilator 通过 tracing 指令省略接收状态。两者均从对应设计索引及 RTL 得到接收端 `Idle`、`Run`、五条赋值或保持候选和上游发送端，录波转移列表为空。Chromium 验证静态图、禁用控件和源码跳转。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1263.Q9LzYD/`。
- [ ] **剩余范围。** 静态图支持已解析位宽的标量和单维状态向量。多维状态对象、连接全网布局和原版 nState 图形交互仍待完成。

### 长期对齐批次 1264

- [x] **多级相连 FSM 同窗。** `Show connected FSMs` 沿已解析的上下游 RTL 链路展开，按首次发现的位置排列状态机。同一实例只显示一次，连线保留方向、反馈和逐段源码位置。录波和静态状态机可以同窗展示，各自沿用波形游标与采样配置。
- [x] **仿真与界面验收。** VCS FSDB 和 Verilator VCD 均从三状态机环提取了相同的三条有向链路。原版 `fsdbreport` 确认 15、25、35 ns 的状态分别为 `100`、`010`、`001`。Chromium 验证了三张状态卡、静态节点、反馈连线、跨级源码跳转和游标同步。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1264.FBYqPI/`。
- [ ] **剩余范围。** 连接范围取决于设计索引解析。超过 30 秒时显示已解析的部分图。原版 Verdi nState 的图形交互对照仍待验收。

### 长期对齐批次 1265

- [x] **FSM 分析报告。** 对照本机 Verdi T-2022.06-SP2 命令手册第 672–679 页。状态图可查看当前态、下一态、触发时钟、控制输入、动作输出、状态编码和转移明细，并跳到样本 tick 或转移 RTL。绑定时钟时按边沿和延迟统计状态周期，未绑定时统计录波变化。已解析的 RTL 候选与录波统计在同一报告中显示，可导出 JSON。前台和 headless `wave_fsm` 可通过 `analysisReport: true` 获取报告。
- [x] **原版及仿真器对照。** 使用 Verdi 自带字体启动 Xvfb，执行 `schCreateWindow -hierFSM -mode all` 后，原版 nSchema 识别了三台状态机，`fsmAnalyzeFSM` 成功导出三份报告。Workbench 从 VCS FSDB 和 Verilator VCD 得到相同的已知状态周期数与跨状态转移次数，逐项与原版报告一致。原版在每台状态机上额外列出一次启动 Trap State。Workbench 的时钟模式从窗口内首个采样边沿开始，保留连续同态的采样次数。实测见 `/tmp/ww-nstate-1265.I9yUrj/native-verified.ndjson`。
- [x] **集中回归。** TypeScript、构建及 Chromium 通过，覆盖报告刷新、首次采样跳转和 JSON 保存。Node 回归 352 项通过、0 项失败、737 项跳过。启用了 OpenTitan/Nova 原生 TL-UL、OpenTitan 多种子归组和 VCS 有序毛刺用例。
- [ ] **剩余范围。** 原版 Trap State 统计、可累计报告导入、源码报告分类、候选条件级覆盖以及原版 nState 图形交互仍待继续对齐。现有计数按状态编码对归并，同一对编码的多条 RTL 分支共用一份计数。

### 长期对齐批次 1266

- [x] **累计 FSM 报告。** 桌面 `Load Report Files` 和 MCP `wave_fsm.priorReports` 接受 Verdi nState 文本报告及 Workbench JSON。按状态编码和转移编码对累计，历史计数单独显示，首次跳转仍使用当前录波。累计结果可保存并在下一次运行导入。Workbench JSON 校验状态信号、采样模式、时钟边沿和物理延迟。Verdi 文本报告只给出局部信号名，需选择对应的实例报告。
- [x] **原版报告导入和集中回归。** 原版 Verdi 成功导出 `Idle=5`、`Send=1` 的单次报告。Workbench 在 VCS FSDB 和 Verilator VCD 上均合并为 `10/2`，保存再导入为 `15/3`，两条跨状态转移各由 1 累计到 3。Chromium 验证加载、清除、累计行以及文件无效时保留已加载报告。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1266.CpzLuk/verified.ndjson` 和同目录的回归日志。
- [ ] **原版累计往返。** 原版 `fsmAnalyzeFSM` 对同一实例首次导出返回 1，随后以绝对路径导入刚生成的文件返回 0，见 `/tmp/ww-nstate-1266.CpzLuk/native-recheck/evidence.txt`。原版 GUI 启用 `Report Accumulated Statistics` 后保存的文件仍待对照。Workbench 保留了导入的 Verdi Trap State 计数，当前录波的对应统计口径继续待核对。

### 长期对齐批次 1267

- [x] **原版 nState 默认分支报告。** 原版 Verdi 在状态表中为默认分支输出 `Others=Others`，并可能附带未覆盖状态说明。Workbench 可导入带位宽的状态信号和这些报告段落，保留独立的 `Others` 状态与转移计数，并支持 JSON 保存与重新导入。
- [x] **录波中可观测的状态。** 报告显示首个时钟样本前的窗口起点值，以及时钟样本的 X/Z 和未列出二进制编码的次数。VCS FSDB 在 0 ns 保存了 `xx`，之后有两次 X/Z 时钟样本和两次未列出的 `10`。同一 RTL 的 Verilator VCD 从 `00` 开始，保留了两次 `10` 样本。原版 Verdi 对 VCS 波形报告 `Others=5`、`Others → Idle=3` 和 `Trap State=0`。证据见 `/tmp/ww-nstate-1267.dN9Hcd/verified.ndjson` 和 `native/native.rpt`。
- [x] **同一状态对的条件与次数。** 在同一 RTL 中两条独立条件都可触发 `Idle → Active`。原版源码报告显示两条条件，转移统计只给出同一状态对的合计 3 次。Workbench 的 VCS 和 Verilator 报告均显示两条 RTL 候选以及同一状态对的 3 次观测。
- [x] **集中回归。** Chromium 通过。Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过，覆盖 OpenTitan/Nova 原生 TL-UL、OpenTitan 多种子归组和 VCS 同 tick 毛刺。
- [ ] **剩余范围。** Workbench 当前录波的诊断按录波值统计，原版自动将编码归入 `Others` 或 `Trap State` 的规则仍需扩大夹具验证。原版 GUI 保存的累计报告仍待验收。

### 长期对齐批次 1268

- [x] **Partial FSM 和 Duplicate Window。** 对照本机 Verdi 命令手册印刷页 680、684–685。在全图选择一个或多个状态可打开独立局部图。局部图支持添加、剪除、撤销和按前驱、后继或双向展开，双击状态展开双向相邻节点。局部图和复制窗口沿用波形游标及转移的录波或源码跳转。
- [x] **原版和录波对照。** 原版 Verdi Tcl 从全图选择 `Idle` 得到只有 `Idle` 的局部图，在局部窗口重新选中 `Idle` 后，`fsmExpandNext` 加入 `Active`，`fsmUndo` 恢复到 `Idle`。Workbench 在 VCS FSDB 和 Verilator VCD 上复现后继展开、撤销及 15 ns 转移跳转。证据见 `/tmp/ww-nstate-1268.sAiwnk/native-selected/evidence.txt`、`vcs-ui.log` 和 `verilator-ui.log`。
- [x] **集中回归。** 类型检查、构建和 Chromium 通过。Node 回归 352 项通过、0 项失败、737 项跳过，启用了 OpenTitan/Nova 原生 TL-UL、OpenTitan 多种子归组和 VCS 同 tick 毛刺。
- [ ] **剩余范围。** Workbench 通过 `Add States` 添加状态。Verdi 的跨窗口拖放仍待实现。当前局部图沿用全图已有的录波或静态边。

### 长期对齐批次 1269

- [x] **Partial FSM 跨窗口拖放。** 从画布节点或状态列表拖入同一波形会话和状态机的局部图，拖动已选节点可一次加入选中集合。目标图高亮放置区域，按现有状态编码合并，撤销可恢复拖放前的状态集合。
- [x] **桌面和集中回归。** VS Code 桌面打开同一 VCS FSDB 的全图和局部图，真实鼠标拖入 `Active` 后执行撤销。Chromium 使用示例 VCD、VCS FSDB 与 Verilator VCD 验证两图之间的拖放。Node 回归 352 项通过、0 项失败、737 项跳过。桌面截图和日志见 `/tmp/ww-nstate-1269.221Dzu/desktop/dragged.png` 与 `desktop/probe.log`。
- [ ] **剩余范围。** 此批桌面实测覆盖从状态列表拖放，画布节点入口及多选拖放仍待桌面实测。Verdi 的 Ctrl+C 和 Ctrl+V 跨窗口状态交互继续跟踪。

### 长期对齐批次 1270

- [x] **Partial FSM 跨窗口复制粘贴。** 按 Verdi 命令手册印刷页 682、684–685，为状态图加入 `Copy States`、`Paste States` 和画布上的 Ctrl+C、Ctrl+V。复制内容随当前录波会话保存。局部图接收同一状态机中可用的状态编码，粘贴沿用拖放的高亮与撤销行为。
- [x] **桌面和回归验收。** 在 VS Code 桌面使用 VCS FSDB，从状态图画布多选 `Active` 和 `Extra`，拖入局部图后撤销，再用快捷键粘贴两个状态。Chromium 的 VCS FSDB 和 Verilator VCD 用例验证跨窗口复制、粘贴与撤销。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1270.mSSHBv/desktop/probe.log` 与 `desktop/pasted.png`。

### 长期对齐批次 1271

- [x] **nState Object Properties。** 对照本机 Verdi 命令手册印刷页 673–675。状态和转移列表提供属性入口，画布可右键查看对应属性。面板显示状态名称、编码、动作注释和 RTL 动作，以及转移的起止状态、条件、动作和同一状态对的各条 RTL 候选。可从候选跳到赋值及覆盖写入。
- [x] **原版和双仿真器对照。** Verdi Tcl 返回 `Idle=2'b00`，并给同一状态对的条件 `b`、`a` 分别返回优先级 1、2。Workbench 从 VCS FSDB 配套 KDB 和 Verilator VCD 配套 JSON 分别解析到 `a`、`b` 两条赋值，并识别 `b` 对 `a` 的覆盖。Chromium 验证状态属性、转移属性和覆盖源码入口。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1271.TLW6ON/native/evidence.txt` 与 `verified.ndjson`。
- [ ] **剩余范围。** Workbench 展示 RTL 覆盖关系，原版数字优先级在复位路径、跨过程和同状态对多条件中的通用映射仍待核对。

### 长期对齐批次 1272

- [x] **同图查看 RTL 和录波转移。** 加载 RTL 后，状态图和列表显示录波窗口内未观测到的 RTL 候选。录波图用虚线标出这些边，点击打开 RTL。已观测的状态对保留一条图边及录波跳转，多条 RTL 候选可在属性中分别查看。Partial FSM 按合并后的连接展开。
- [x] **双仿真器和界面验收。** 在 VCS FSDB 和 Verilator VCD 的 0–10 ns 窗口中，`Idle → Active` 的录波次数为 0，RTL 仍给出两条候选及源码位置，与原版 Verdi Tcl 查到的两个条件一致。Chromium 验证未观测状态和虚线边对应的列表入口、源码跳转及游标位置。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1272.SmXZOJ/verified.ndjson` 和 `chromium-verified.log`。
- [ ] **剩余范围。** 图形沿用最多 256 个节点的上限。多个条件通向同一状态对时，画布合并到同一边，属性面板保留条件明细。

### 长期对齐批次 1273

- [x] **大状态图分页。** 全图保留全部发现的状态和转移，每页绘制最多 256 个节点。Find State 可直接跳到目标页并选中节点。Partial FSM 的展开使用完整连接关系，跨页转移可在同一个局部图中查看，也可从全图的转移列表跳到波形。
- [x] **录波和界面验收。** 用同一 300 编码夹具生成 VCS FSDB 与 Verilator VCD，两者均通过 Chromium 翻页、搜索、跨页展开和游标跳转。原版 Verdi `fsdbreport` 确认 299 ns 的编码为 `100101011`，300 ns 回到 `000000000`。Node 回归 352 项通过、0 项失败、737 项跳过。证据见 `/tmp/ww-nstate-1273.vPgSox/vcs-ui-final.log`、`verilator-ui-final.log` 和 `verdi-state.txt`。
- [ ] **剩余范围。** 同页节点之间的边直接绘制，跨页边可通过转移列表或 Partial FSM 查看。原版 Verdi nState 的大图布局性能仍待对照。

### 长期对齐批次 1274

- [x] **跨页转移入口。** 当前页列出与其他页相连的状态转移，可定位另一端或直接将两端带入 Partial FSM。录波边可跳转到出现时刻，RTL 边可打开对应赋值。
- [x] **双仿真器验收。** 用 300 编码夹具的 VCS FSDB 和 Verilator VCD 验证切换到另一端所在页、选择 300 ns 的录波跳转和打开包含两个端点的局部图。原版 Verdi 的状态值对照沿用批次 1273 的 `verdi-state.txt`。本次证据见 `/tmp/ww-nstate-1274.CxfYPZ/vcs-ui.log` 和 `verilator-ui.log`。
- [x] **集中回归。** Chromium 三项通过，Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。

### 长期对齐批次 1275

- [x] **保存和恢复 Partial FSM。** 可为局部图命名并保存到 `.waveproj`，从同一信号的 Saved Partial FSMs 菜单重新打开或删除。文件保存状态编码与是否需要重新加载 RTL。打开时用当前录波和 RTL 重建边，源数据缺失时提示可恢复的范围。
- [x] **集中回归。** Node 回归 352 项通过、0 项失败、737 项按夹具配置跳过。
- [x] **双仿真器验收。** 在 300 编码夹具中保存 299 → 0 的局部图，写入并重新读取 `.waveproj` 后再次打开。VCS FSDB 和 Verilator VCD 均恢复两端状态及 300 ns 转移入口。验收日志见 `/tmp/ww-nstate-1275.YIeuqU/vcs-ui.log` 与 `verilator-ui.log`。

### 长期对齐批次 1276

- [x] **直接打开已保存的局部图。** 在 VS Code 命令面板运行 `Wave Workbench: Open Saved Partial FSM…`，可按名称或状态信号选择工程中的局部图。命令从工程加载状态配置，按需要恢复 RTL，并允许打开未录波的状态信号。
- [x] **未录波状态验收。** VCS FSDB 和 Verilator VCD 均通过真实 VIDE 追踪恢复两个状态及五条 RTL 候选。命令注册验收使用这两份录波和替身 VS Code 接口，检查工程重开后直接打开同名局部图。Chromium 验证静态转移跳转到 RTL。证据见 `/tmp/ww-nstate-1276.nVLGWZ/verified.ndjson`、`command-verified.ndjson` 与 `chromium.log`。
- [x] **集中回归。** Node 回归 352 项通过、0 项失败、737 项跳过。

### 长期对齐批次 1277

- [x] **单侧操作恢复比较联动。** 从报告分别打开参考侧和候选侧后即可同步 A 游标和视窗。关闭一侧，再从报告打开时，联动会使用替换后的查看器。
- [x] **定向回归。** 使用替身 VS Code 接口分别读取合成 VCD 和真实 VCS FSDB。验证单侧打开和重开后精确保留 `9007199254740993` 与 `9007199254740994` 的 tick 文本。真实录波来自 `/tmp/ww-u64-tick.VCyDvT/compare`，使用 Verdi T-2022.06-SP2 FSDB Reader。桌面复验待合并进行。

### 长期对齐批次 1278

- [x] **差异导航和波形同步开关。** 对照 Verdi T-2022.06-SP2 `verdi.pdf` pp. 798–800。首个、上一个、下一个和末个差异及对应快捷键遵循当前筛选。关闭同步后可独立浏览报告，双击差异或显式定位仍可跳转波形。
- [x] **一次添加全部差异信号。** 两侧分别添加报告所含差异的信号，重复出现的信号只添加一次。当前筛选只影响报告浏览。批量添加保留游标位置，并在报告达到输出上限时显示截断状态。
- [x] **真实录波及报告验收。** VCS FSDB 和 Verilator VCD 分别用同一 RTL 夹具录制。Verdi 原生 nCompare 在 10、30、50 ns 输出三条差异，涉及两对信号。实际 VS Code 桌面分别打开两种波形的比较工程和原生 `.nce`，验证四向导航、关闭同步后保持 10 ns、双击跳到 50 ns，以及只显示一对信号时仍能把两对都加入波形。原版证据来自批处理报告。桌面脚本、原始报告及截图位于 `/tmp/ww-ncompare-nav-1278.8GR4lt`。
- [x] **集中回归。** 类型检查及构建通过。Node 353 项通过、0 项失败、737 项按夹具配置跳过。两种 FSDB 读者的同 tick 毛刺、同 ID 插入重试、跨工作树源码和 OpenTitan 多种子归组、OpenTitan/Nova 原生 TL-UL 均通过。

### 长期对齐批次 1279

- [x] **差异筛选和属性。** 对照 Verdi T-2022.06-SP2 `verdi.pdf` pp. 799–803。支持选择基准或待测侧、实例路径、相对层数和基准时间范围。时间默认按 ns 解释，可指定单位并精确比较整数飞秒。可在上次高级筛选结果中继续筛选，可仅显示匹配或保留全部并高亮匹配。属性面板列出双侧波形文件、信号、差异区间、原始 tick、已知采样位置和该信号对适用的规则。加载 `.nce` 时也列出报告保存的原始规则条目。
- [x] **真实录波和原版 GUI。** 实际 VS Code 通过 VCS FSDB、Verilator VCD 及原生 `.nce` 验证属性、时间单位、叠加筛选、高亮、重置及重置后双击跳转。原版 Verdi GUI 载入同一 `.nce`，筛选 20–30 ns 后仅保留从 30 ns 开始的 `nav_tb.beta` 差异。证据见 `/tmp/ww-ncompare-properties-1279.33p7wM` 的 `desktop-evidence.json` 和 `verdi-filtered-detail.png`。
- [x] **高位时间及集中回归。** 实际 VS Code 对 VCS FSDB 分别筛选精确的 `9007199254740993ps` 和下一 tick `9007199254740994ps`，前者保留差异，后者排除已结束差异。类型检查及构建通过。Node 353 项通过、0 项失败、737 项按夹具配置跳过，包含三项优先缺陷和 OpenTitan/Nova 定向用例。日志见同目录的 `regression-final.log`。
- [ ] **后续核查。** HDL 声明语言筛选及原版路径与层数对照见批次 1288、1290，属性和多选见批次 1289。原版 Language Type 在其他命名样式中的行为仍待核查。多波形对筛选见批次 1280。

### 长期对齐批次 1280

- [x] **同一 nCompare 报告包含多波形对。** 按原生 `500` 段分配差异、单侧违例和时间单位。VS Code 可浏览全部或选定波形对，按差异打开对应文件、查看属性、批量添加信号或导出。MCP `wave_compare` 返回全部波形对或按零基索引读取某一对，行数上限按波形对计算。自动回归归类使用唯一匹配的波形对。
- [x] **真实 Verdi 与 VS Code 证据。** Verdi T-2022.06-SP2 批处理用两次 VCS FSDB 比较生成同一份原生报告，两对分别含 3 条与 1 条差异。VS Code 实测四条全部显示、第二对单独筛选、属性、批量加入和双侧跳转。第二对精确保留 `9007199254740993 ps`，切回第一对定位到 `10000 ps`。前台和后台 MCP 均验证按索引读取。证据位于 `/tmp/ww-ncompare-pairs-1280.csDdkH`。
- [x] **集中回归。** 类型检查和构建通过。Node 354 项通过、0 项失败、737 项按夹具配置跳过。定向回归覆盖相同信号名横跨波形对、不同单位和时移、单侧违例，以及三个优先缺陷与 OpenTitan/Nova 对照用例。
- [ ] **剩余范围。** 多段原生 `.ncr` 的执行和普通规则追踪见批次 1281。组合原生触发器的多段上游回放仍待对齐。

### 长期对齐批次 1281

- [x] **执行多段 `.ncr`。** 每次 `cmpOpenFsdb` 对应一个波形对。WorkBench 清除前一对的信号选择、时间窗和触发器，并保留作用域和比较选项。同一波形对内重复 `cmpCompare` 时调用 Verdi 原生执行。VS Code 的 nCompare 导入命令直接打开多波形对结果，MCP 可按索引执行指定波形对。
- [x] **从原生报告进入所选规则的追踪。** 使用报告中的波形对序号及两侧波形文件校验对应规则。后台 MCP 使用两份 VCS FSDB 和各自的工程绑定，在 `9007199254740993 ps` 重放第二对的 `u64_tick_tb.q`。此夹具两侧均在静态边界结束，未发现上游差异。
- [x] **实测与回归。** 两组 VCS FSDB 的普通规则由 Workbench 比较，与 Verdi T-2022.06-SP2 的 3 条和 1 条差异逐项一致。重复 `cmpCompare` 的实测报告验证作用域和毛刺选项继承、重新打开后的时间窗重置。VS Code 桌面对多段 `.ncr` 验证筛选、属性和双侧跳转。构建和类型检查通过，Node 集中回归 354 项通过、0 项失败、737 项按夹具配置跳过，新增作用域回归单独通过。证据在 `/tmp/ww-ncompare-rule-1281.DzT0F8` 的 `verify.log`、`trace.log` 和 `desktop-evidence.json`。
- [ ] **剩余范围。** 多段组合触发器回放和回归输入匹配见批次 1282。同一对的重复 `cmpCompare` 仍由 Verdi 执行。原生有序规则的上游回放还要求录波提供有序事件历史。

### 长期对齐批次 1282

- [x] **回归归类从多段规则选择波形对。** 按两侧波形文件匹配唯一的规则段，保留回归工程的源码绑定。多段档案报告按波形对查找原始规则，并用独立 Workbench 比较核验可重放的取样。
- [x] **回放多段组合触发器。** 原生上游探针保留选中段之前的规则命令，并按原始波形对序号取回探针结果。选中段有多个比较时，保留已执行比较的命令。独立取样核验见批次 1283。
- [x] **实测。** Verdi T-2022.06-SP2 对两组真实 VCS FSDB 生成同一份报告。后台 MCP 从规则和档案报告分别追到第二对的 `zero_rank_tb.drive`。候选侧报告锚点为 3 ns，核验的种子和上游取样均为 4 ns。夹具的整体追踪状态仍为部分覆盖。回归输入对同一规则和档案报告均选中第二对并核验 4 ns。另一个普通多段规则按真实 FSDB 文件定位到 `9007199254740993 ps`。证据在 `/tmp/ww-ncompare-regression-1282.WHDLme` 的 `combined.nce`、`oracle.log` 和 `verify.log`。
- [x] **集中回归。** 构建和类型检查通过。Node 355 项通过、0 项失败、737 项按夹具配置跳过。覆盖 OpenTitan/Nova 定向用例和三个优先缺陷。组合触发器多段上游回放本批使用后台 MCP 验收，VS Code 桌面专项复验待合并进行。

### 长期对齐批次 1283

- [x] **按轮核验重复比较。** 记录每次 `cmpCompare` 的规则和时间窗，以各轮原生报告增量确定差异归属，再独立执行该轮规则核验取样。上游探针保留早先轮次的原生命令，取样核验使用所选声明所在轮次。对原生字段完全相同且无法唯一归属的记录，回放提示轮次歧义。
- [x] **实际 VCS FSDB 和 Verdi 对照。** 同一波形对两次比较分别保留截至 8 ns 和 7 ns 的差异。回归入口读取 `.ncr` 或 `.nce` 均分别核验到 4 ns。后台 MCP 从两条差异均追到 `zero_rank_tb.drive`，上游取样为 4 ns，报告锚点仍为 3 ns。相同时间窗的原生重复记录实测触发歧义提示。证据在 `/tmp/ww-ncompare-round-1283.Gc53RH` 的 `rounds.nce`、`verify.log`、`trace-0.log`、`trace-1.log` 和 `duplicate-check.log`。
- [x] **集中回归。** 类型检查、构建和空白检查通过。Node 355 项通过、0 项失败、737 项按夹具配置跳过，包含三个优先缺陷及 OpenTitan/Nova 定向用例。此用例的追踪止于静态边界，整体覆盖为部分。重复原生比较仍依赖 Verdi。VS Code 桌面专项复验见批次 1284。

### 长期对齐批次 1284

- [x] **从通用入口打开多波形对规则。** VS Code 的“打开波形工程”将 `.ncr` 直接交给支持多波形对的比较面板。面板在运行规则时显示比较进度。
- [x] **桌面上游追踪及游标联动。** 预先打开带 RTL 绑定的两侧波形工程。在真实 VS Code 桌面分别打开 VCS FSDB 生成的多波形对 `.ncr` 和 `.nce`，从截至 8 ns、7 ns 的两轮差异各发起追踪。四次均显示 `zero_rank_tb.drive` 及 4 ns 的已核验待测取样。选择候选后，两边波形均显示 `drive`，A 游标分别为 0 ns 和 4 ns。证据见 `/tmp/ww-ncompare-desktop-1284.srDw4K` 的 `ncr-evidence.json`、`desktop-evidence.json` 和四张截图。
- [x] **集中回归。** 构建、类型检查和空白检查通过。Node 355 项通过、0 项失败、737 项按夹具配置跳过。此夹具的追踪整体覆盖仍为部分。

### 长期对齐批次 1285

- [x] **按时间和按层次浏览差异。** 对照 Verdi `verdi.pdf` pp. 797–798。在每个波形对内，按时间模式使用精确的基准时刻排序，同刻按基准信号路径排序。按层次模式显示可独立折叠的实例与信号，同一基准信号下按时间排序。切换视图保留选中记录，筛选、导航、属性和波形动作使用同一条原始记录。
- [x] **Verdi GUI 和 VS Code 桌面对照。** Verdi GUI 在真实 VCS FSDB 报告中把 `alpha` 的两条差异与 `beta` 的一条差异分组。VS Code 在包含同一波形对的双波形报告中验证 10、30、50 ns 的时间顺序和 10、50、30 ns 的层次顺序。展开、折叠、筛选、切换后保留选择及从层次视图跳到双侧 30 ns 通过。第二对的 `9007199254740993 ps` 跳转也通过。证据见 `/tmp/ww-ncompare-view-1285.w7kFqA` 的 `desktop-evidence.json`、`verdi-hierarchy.png` 和 `desktop-hierarchy.png`。
- [x] **集中回归。** 构建、类型检查和空白检查通过。Node 355 项通过、0 项失败、737 项按夹具配置跳过。HDL 转义路径的分组和跳转见批次 1286。

### 长期对齐批次 1286

- [x] **保留 HDL 转义标识符。** `.ncr` 和 `.nce` 的路径转换保留转义标识符内部的点号和斜杠。层次视图和实例深度筛选使用相同的路径分段。查找波形信号时也接受 FSDB SDK 去掉转义终止空白的拼写。
- [x] **真实 VCS FSDB、Verdi GUI 与 VS Code 对照。** Verdi 将含点号和斜杠的转义实例显示为一个节点，包含 5 条差异。VS Code 按该实例筛选同样返回 5 条。选中其中的转义信号后，两侧波形均添加该信号并定位到 10 ns。同一信号的独立 `.ncr` 与 Verdi 原生 `.nce` 都报告 10–20 ns 的差异。证据位于 `/tmp/ww-ncompare-escaped-1286.Qokn5C`。
- [x] **集中回归。** 构建和类型检查通过。Node 356 项通过、0 项失败、737 项按夹具配置跳过。同层信号和子实例的相对顺序见批次 1287。

### 长期对齐批次 1287

- [x] **同层信号优先于子实例。** 对层次视图以及时间视图的同刻差异，比较每一级路径时先排本层信号，再排子实例，各自按名称排序。
- [x] **Verdi GUI 和 VS Code 桌面对照。** 使用同一份真实 VCS FSDB 报告。12 条差异均发生在 10 ns。两种视图的顺序均与原版一致，从 `a_local`、`stimulus`、`z_local` 进入转义实例，再进入 `a_child` 和 `z_child`。VS Code 验证折叠转义实例只隐藏其 3 条差异，从该实例跳转时双侧 A 游标均为 10 ns。证据见 `/tmp/ww-ncompare-siblings-1287.hh6bFQ` 中的 `verdi-time.png`、`verdi-hierarchy.png` 和 `desktop-evidence.json`。
- [x] **集中回归。** 构建、类型检查和空白检查通过。Node 356 项通过、0 项失败、737 项按夹具配置跳过。

### 长期对齐批次 1288

- [x] **实现 HDL 语言筛选。** 对照 Verdi `verdi.pdf` p. 802。从 Verdi FSDB SDK 的声明元数据查询语言，支持 Verilog / SystemVerilog 和 VHDL。筛选可与波形对、比较侧、实例和时间条件组合，缺少语言元数据时显示未知计数。
- [x] **混合语言 FSDB 后端核验。** VCS MX 生成的两侧 FSDB 在 10 ns 有 5 条原生 nCompare 差异。两侧均识别出 2 个 Verilog / SystemVerilog 声明、3 个 VHDL 声明，无法解析的声明返回未知。证据见 `/tmp/ww-ncompare-language-1288.Jso16D` 的 `mixed.nce` 和 `backend-evidence.json`。扩展类型检查、构建及 SDK 后端构建通过。
- [x] **VS Code 桌面验收。** 混合语言报告按声明语言得到 2 条 Verilog / SystemVerilog 和 3 条 VHDL 差异。VHDL 与待测侧实例组合返回 3 条，Verilog 与同一实例组合返回 0 条。重置恢复全部 5 条。Verilator VCD 的 3 条差异显示语言未知。证据见同目录的 `desktop-evidence.json`。
- [ ] **原版语言选项仍有差异。** 对同一混合语言报告，原版 Verdi GUI 使用 `/mixed_tb` 并分别选择 Verilog 和 VHDL 时都保留 5 条差异。选择 VHDL 并输入 `/MIXED_TB/DUT` 时找不到差异。批次 1290 实测实例路径与层数，并补上独立 FSDB 后端的声明语言。原版 Language Type 在其他命名样式中的行为仍待核查。证据见同目录的 `oracle-language`、`oracle-language-single` 和 `oracle-language-case`。

### 长期对齐批次 1289

- [x] **差异多选与属性。** 原版 Verdi 对两条差异多选时仍启用 Selected Error，单条选择时启用 Properties。Workbench 支持 Ctrl 或 Cmd 切换选中状态、Shift 按可见顺序选范围。显式定位一次加入所有已选信号，并使用当前选中行的双侧时间。单条属性补齐差异上限、毛刺、驱动强度、X/Z、容差、偏移及规则语言。其他规则语言代码保留原值待对照。
- [x] **桌面对照与集中回归。** 原版单条属性和多选菜单截图位于 `/tmp/ww-ncompare-language-1288.Jso16D` 的 `oracle-properties/properties-single.png` 和 `verdi-context.png`。真实 VS Code 对同一份 VCS MX 报告验证范围选、离散选择、属性字段，并将两条选中差异的信号加入双侧，各定位到 10 ns。构建和类型检查通过。Node 356 项通过、0 项失败、737 项按夹具配置跳过，含原有三个优先缺陷、OpenTitan/Nova TL-UL 和跨工作树 OpenTitan 回归归类。日志见同目录的 `desktop-evidence.json`、`regression-final.log`。

### 长期对齐批次 1290

- [x] **实例或信号路径与层数。** 同一 VCS MX 报告在 Verdi T-2022.06-SP2 和 VS Code 中按 `/mixed_tb` 筛选时，层数 0、1、2 分别保留 5、2、5 条差异。按 `/mixed_tb/dut` 保留 3 条，完整信号路径 `/mixed_tb/stimulus` 保留 1 条，`/mixed_tb/d*` 没有命中。原版对 `/mixed_tb/dut` 使用两种 Language Type 时均保留 3 条。Workbench 将录波元数据筛选明确标作“声明语言”。
- [x] **独立后端读取混合语言 FSDB。** 识别 VCS MX 的 VHDL 架构作用域和标量 `std_logic`。两个 FSDB 后端均返回同样的 2 个 Verilog / SystemVerilog 和 3 个 VHDL 声明与事件。另用原版 `fsdbreport` 确认 9 种 `std_logic` 状态，两个后端的四态映射按时间返回 `x,x,0,1,z,x,0,1,x`。VS Code 使用独立后端直接比较两份原始 FSDB，与 Verdi 的 5 条差异逐项一致，选择 VHDL 差异后双侧均定位 10 ns。
- [x] **集中回归。** 构建和类型检查通过。Node 356 项通过、0 项失败、737 项按夹具配置跳过。Rust 13 项通过、0 项失败、1 项忽略。桌面、后端和回归证据位于 `/tmp/ww-ncompare-hierarchy-1290.kEOFcY`。
- [ ] **剩余范围。** 标量 `std_logic` 九态显示与比较见批次 1291，向量和复合类型成员见批次 1292。无独立索引的 `std_logic` 和更多混合层次形态仍需单独支持与验收。

### 长期对齐批次 1291

- [x] **保留九态标量。** 两种 FSDB 后端以可选查询模式返回 `U X 0 1 Z W L H -`。桌面波形和比较使用录波原值。已有四态查询仍可供逻辑分析和转换使用。单比特波形保留强弱状态标签，`H`、`L` 分别落在高、低电平线上。
- [x] **原版比较规则。** VCS MX 生成一份遍历九态及一份固定九态的 FSDB。原版 nCompare 的四组 X/Z 设置产生 19、18、18、15 条差异。Workbench 使用 SDK 或独立 FSDB 后端时，逐条匹配信号、区间和两侧值。默认比较分别对待 `U`、`W`、`L`、`H`；`-` 在逻辑比较中为通配符。显式要求驱动强度比较的原生规则交由 Verdi 执行。
- [x] **桌面对照。** 实际 VS Code 分别使用两种 FSDB 后端，在 0–8 ns 的 A 游标逐个显示全部九种状态。证据在 `/tmp/ww-ncompare-vhdl-1291.HPj4ym` 的 `desktop-sdk-evidence.json`、`desktop-independent-evidence.json` 和 `oracle-evidence.json`。
- [x] **集中回归。** 构建和类型检查通过。Node 356 项通过、737 项按夹具配置跳过。Rust 13 项通过、1 项忽略。两套回归均零失败。
- [ ] **剩余范围。** VHDL 向量和复合类型成员的独立后端验收见批次 1292。密集波形概览和四态分析工具仍使用四态投影。

### 长期对齐批次 1292

- [x] **VHDL 九态向量和复合类型成员。** 独立 FSDB 后端保留 VCS MX 录制的向量范围、位序和九态值，可分别读取记录、向量数组和记录数组的叶成员。SDK 后端保留记录成员的完整路径，区分不同数组下标中的同名字段。两种后端在 13 种向量宽度及六组额外的升序、降序、负下标和大下标上逐项一致，最长向量为 261 位。
- [x] **原版与桌面对照。** Verdi nCompare 对九个指定叶信号给出九处差异。两种后端的信号、时间区间和两侧值均逐条一致。VS Code 使用独立后端从报告跳到 `RECORDS[0].DATA[2:0]`，双侧 A 游标均为 2 ns，显示 `1ZL` 与 `1WU`。证据见 `/tmp/ww-ncompare-vhdl-1292.OvJQEP` 的 `backend-and-compare-evidence.json`、`bounds-evidence.json` 和 `desktop-evidence.json`。
- [x] **集中回归。** Node 356 项通过、737 项按夹具配置跳过，Rust 14 项通过、1 项忽略。两套回归均零失败。日志见同目录。
- [ ] **剩余范围。** 整记录和整数组的比较见批次 1293。更多 VHDL 元素类型及无独立索引的成员仍需对照。

### 长期对齐批次 1293

- [x] **整对象比较。** SDK 和独立后端从声明保留 VHDL 记录、向量数组、记录数组与叶成员的关系。按层次或显式路径比较时按录波声明顺序组装成员。对已录波的 `std_logic` 复合对象使用原版报告的编码低两位，逐叶比较仍保留九态。复合形状不兼容时报告比较缺口。
- [x] **原版与桌面对照。** VCS MX 生成两份九态 FSDB，Verdi nCompare 四组 X/Z 规则分别输出 6、5、6、5 条差异。两个后端逐条匹配信号、区间和双侧值，并复验批次 1292 的 7 条整对象差异及 9 条叶成员差异。VS Code 从整记录数组报告跳转后，两侧游标均为 6 ns，各显示四个正确的叶成员。证据见 `/tmp/ww-ncompare-vhdl-1293.ZpcqTV` 的 `oracle-evidence.json` 和 `desktop-evidence.json`。
- [x] **集中回归。** 类型检查和构建通过。Node 356 项与 Rust 14 项通过，零失败。Node 737 项按夹具配置跳过，Rust 1 项忽略。
- [ ] **剩余范围。** 整对象差异的叶成员追踪见批次 1294。复合对象的其他元素类型、部分录波及不同形状的映射仍待核查。

### 长期对齐批次 1294

- [x] **从整对象差异追踪叶成员。** 按比较报告的双侧取样时刻读取 FSDB 叶成员，用录波声明顺序重建报告值。确认报告值后，按原比较规则筛出发生差异的成员，并保留双侧路径、时刻和原始九态值。双侧追踪使用这些成员作为入口。
- [x] **原版报告与桌面验收。** 从 VCS MX 和 Verdi nCompare 的记录数组报告发起追踪。SDK 与独立 FSDB 后端在 6 ns 均识别出 3 个差异成员，排除第 4 个成员。实际 VS Code 选择其中一个成员后，双侧波形均只添加所选成员并定位到 6 ns。无 KDB 的 headless 实测返回相同的 3 个成员，并报告缺少上游追踪所需的设计数据库。证据见 `/tmp/ww-ncompare-vhdl-1294.ryyyKi` 的 `backend-trace-evidence.json`、`desktop-evidence.json` 和 `headless-trace-evidence.json`。
- [x] **集中回归。** 构建和类型检查通过。Node 356 项通过、0 项失败、737 项按夹具配置跳过。日志见同目录的 `regression-final.log`。
- [ ] **剩余范围。** 整对象同 tick 事件证据和 KDB 探查见批次 1295。

### 长期对齐批次 1295

- [x] **同 tick 整记录差异追踪。** 原版 nCompare 报告的整对象值可用 FSDB 事件序号和叶成员历史还原。跨成员顺序缺少证据时报告缺口。一个报告值有多个可核验事件时，VS Code 和 MCP 均可指定匹配位置。Workbench 自算结果按比较时的逐成员变化序号重放。追踪入口使用叶成员的四态变化序号，四态值未变时保留录波证据并报告追踪缺口。
- [x] **真实 VCS MX、Verdi 与 VS Code 验收。** 两种 FSDB 后端读取到相同的 5 ns 叶成员事件及序号。Verdi nCompare 在该 tick 报出整记录值 `001` 和 `111`。MCP 核对 `001` 的两次匹配，FSDB 序号为 4 和 6，分别对应 `TAG` 第 1 和第 3 次变化。`111` 的匹配包含 `DATA[0:1]` 和 `TAG`。VS Code 选择第二次匹配后，双侧都显示 `TAG`，游标为 5 ns。证据位于 `/tmp/ww-ncompare-vhdl-1295.xLeNsi`，含 `order.nce`、`ordered-trace-*.json` 和 `desktop-evidence.json`。
- [x] **集中回归。** 构建和类型检查通过。Node 357 项通过、0 项失败、737 项按夹具配置跳过，包含两种后端的同刻毛刺、OpenTitan/Nova TL-UL 和 OpenTitan 跨工作树归类。日志见同目录的 `regression.log`。
- [ ] **KDB 上游追踪。** 用 `-kdb` 分析并展开批次 1294 的真实 VCS MX 夹具。附加 KDB 成功，Verdi NPI 可定位 `logic_tb.dut.RECS` 的 VHDL 声明，当前桥接用 FSDB 叶路径查找三种成员时未匹配到对象。实测 `RECS(3).TAG` 返回的是整个数组声明，逐叶驱动源仍需验证。证据见 `/tmp/ww-ncompare-vhdl-1294.ryyyKi/kdb-full` 的 `kdb-objects.json` 和 `headless-kdb-trace.json`。

### 长期对齐批次 1233

- [x] **X/Z 十六进制实测。** 临时 VCS 夹具用 `vpiHexStrVal="x5"` 延时写入 8 位 watched target，execution log 在提交 tick 保留 `xxxx0101`，确认 nibble X 展开和离线回放一致。
- [x] **同值提交回退。** recorder 为延时写入注册 `cbAfterDelay`。即使 VCS 不交付 value-change callback，同值写入也能在 due tick 生成 external-observation，已有 value-change 路径会抑制重复事件。
- [x] **真实验收。** 临时夹具用旧值重复延时写入，VCS 只产生 after-delay 事件，两个事件都保留提交 tick。正式双 writer 夹具的值变化和回退事件均可离线回放。
- [ ] **剩余范围。** 专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。

### 长期对齐批次 1231

- [x] **不同值多 writer。** 延时 VPI fixture 在同一目标、同一 due tick 连续提交 `a5` 和 `5a` 两次 transport 写入。Workbench 按值和 due tick匹配 pending，并清理没有得到 callback 的过期项。
- [x] **仿真器边界验收。** VCS T-2022.06-SP2 将同一 scalar、同一 due tick 的两次 transport 写入合并为槽末 `5a` callback，execution log 保留该实际可见提交。`a5` 没有独立 callback，未伪造缺失事件。
- [ ] **剩余范围。** 专用 library handle、更复杂调度、动态对象身份和跨作用域数组仍需继续对照。
