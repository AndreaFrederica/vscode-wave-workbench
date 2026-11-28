# Wave Workbench 检查 TODO

[当前实现目标](IMPLEMENTATION_GOAL.md) 优先交付模拟波形和原理图。此清单记录验收、复核与需要实际环境的检查。功能实施见 [多引擎解码器计划](DECODER_PLAN.md) 与 [RTL Trace 实施计划](RTL_TRACE_PLAN.md)。

[对照 Verdi 手册的分阶段 TODO](VERDI_GAP_TODO.md) 记录双运行比较、波形查看、因果追踪和在线调试的功能差距及验收用例。

## 扩展宿主

- [x] 完成主入口与波形编辑器拆分。`extension.ts` 相对 `474d0df` 从 5,008 行减至 276 行，本轮 `wave-editor.ts` 从 809 行减至 455 行。独立模块负责 Webview 停靠切换、波形查询及解码器消息。桌面 VS Code 验证前台 MCP 执行 Tcl、波形搜索、解码规则目录、脉冲测量及停靠往返后恢复波形和标记。真实 VCS 回放的前台与静默 MCP 图、JSON 及 Markdown 报告逐字节一致。类型检查、构建及 Linux MCP IPC 冒烟通过。Node 153 项通过、70 项跳过，包含真实 AMS 样本。Playwright 43 项全部通过，包含分别补跑的真实 MAC、完整芯片 FPU、大型 Verilator FST 及 AMS。

## 多引擎解码器

- [x] 记录开发前基线。Node 75 通过、59 跳过。Rust 9 通过、1 忽略。Playwright 25 通过、5 跳过。
- [x] 运行合并工作区的 Node 测试。82 通过、59 跳过。隔离阶段快照通过 Node 24 项、Rust 10 项、Playwright 26 项，分别跳过或忽略 8、1、5 项。
- [x] 核对旧 JSON 显示、UART、旧工程、虚拟信号恢复。对真实 VCD/FST 样本核对 Lua 和 JS 事务，并对 OpenTitan FSDB 的八路信号核对结果。原有独立 KDB 的层次、定义和 FSDB 关联测试通过。
- [x] 真实 VCD 三引擎结果一致。覆盖跨窗口事务、检查点、宽四态值和大于 u64 的列式时间。Lua 与 JS 同一 SPI fixture 覆盖四种 CPOL/CPHA、同 tick 输入与检查点恢复。
- [x] 在 Linux 桌面 VS Code 验证安装版 Lua/JS 查询、MCP 多实例、Tcl、JSON 和 PNG 及工程恢复。浏览器回归覆盖相同窗口恢复、缩放、取消和拒收旧结果。重命名并恢复清单会触发实际事务行失效和热重载。Native/Node 集成覆盖 Lua/JS 输出虚拟信号及工程快照恢复。
- [x] 测试 JS Worker 和 Lua 子进程的无限循环取消及新实例恢复。脚本管理测试核对重复包和路径边界。
- [x] 保存三引擎、四种事件规模和浏览器事务布局的 [基准报告](benchmarks/decoders/results/results.md)。一百万条以上的生产端到端为 N/A，仍实测引擎及其数据边界。
- [ ] 补做截断及单 tick 极大批次、波形源重新加载、错误检查点和权限回归。
- [ ] 扩展等价语义检验与性能矩阵，覆盖 UART 脚本、I²C、AXI 和 TileLink 的请求响应关联、宽总线与大量实例。补测纯 IPC、热循环、内存和取消分位数。
- [ ] 检查递归、内存与输出激增、畸形缓冲、脚本文件/网络权限以及并发状态。脚本执行范围限可信工作区。
- [ ] 复核 Linux arm64、macOS x64/arm64、Windows x64/arm64 的 Cargo、VSIX 产物及安装运行。补齐相应环境的 RTL、FSDB 和 KDB 回归。

## RTL Trace

- [x] 将扩展宿主的追踪协调文件 `src/wave-analysis.ts` 从 4,851 行拆到 88 行。Linux VS Code 前台 MCP 与静默 MCP 通过真实 VCS/KDB 的两组在线断点和离线回放。拆分前后的分页节点、边、Mermaid 和报告一致，比较报告时归一化了 VIDE revision 与会话标识。类型检查和构建通过，Node 163 项通过、70 项跳过，Playwright 含单独补跑的大型 FST 共 42 项通过，百万信号 FSDB 用例跳过。 [模块职责](ARCHITECTURE.md)
- [x] 真实 VCS 的动态位选阻塞赋值保留两层分支入口、请求位与写入下标。在线断点与离线回放从 7 ns 的提交 8 追到 `q[2]` 的目标下标，8 ns 的无目标结果 11 可回到带入口证据的求值 10。前台与静默 MCP 的分页图和报告一致，报告比较归一化本地 revision 和会话标识。Chromium 渲染两图，原始和探针波形的四个设计信号共 13 条记录一致。Node 162 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-indexed-packed-writes)
- [x] 真实 VCS 验证带嵌套条件的动态位段 NBA。7 ns 的提交 9 写入 `q[2:3]`，从 `q[2]` 追到 6 ns 的目标下标及两处条件实际读取的位。前台与静默 MCP 的在线图和离线图分别一致，报告比较时归一化本地 revision 和会话标识。Chromium 渲染两图，原始和探针 VCD 的四个设计信号共 12 条初值及变化记录一致。Node 160 项通过、70 项跳过，随后单独通过旧索引和截断范围回归。 [复现步骤](test/fixtures/trace/README.md#vcs-indexed-packed-writes)
- [x] 真实 VCS 延迟进入 NBA 的嵌套条件保留两处位级来源。3 ns 入口发生后同槽将 `req[0]` 拉低再恢复，图仍回溯到 2 ns 的回调 0。5 ns 的 `else` 入口回溯到 `req[1]=X` 的回调 3。在线断点和离线回放核对 7 ns 的提交 9，前台与静默 MCP 的分页图及报告一致，比较报告时归一化本地 revision 和在线会话 ID。Chromium 渲染两图，原始和探针 VCD 对三个设计信号的 11 条初值及变化记录一致。Node 159 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-nested-packed-guards)
- [x] 真实 VCS 嵌套条件的两次总线读取使用各自的入口位和时间。在线和离线时间图从 7 ns 的提交 7 追到 `req[0] @ 2 ns`、`req[1] @ 4 ns`，分页边、Mermaid 和详细报告均保留两处条件的 RTL 位置。前台与静默 MCP 的图、分页和报告一致，在线报告比较时归一化会话标识。Chromium 渲染两张图。原始与插桩 VCD 的三个设计信号在五个记录时间槽末值一致。Node 158 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-nested-packed-guards)
- [x] 捕获 VCS 仲裁循环的阻塞赋值分支入口。真实双 hart 波形和执行记录验证 `selected_valid` 提交 187、213 分别回溯到请求位 1、0，图保留循环下标及 RTL 位置。Linux VS Code 前台和静默 MCP 的在线分页图及详细报告逐字节一致。两张时间图经 Chromium 渲染。探针与原始仿真的 11 路信号在 11,495 个槽末值一致。Node 157 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-rv32a-dual-hart-ready-callbacks)
- [x] VCS 动态位选阻塞赋值贯通映射、探针及回放。双 hart 的在线断点和离线回放从 `hart_q` 提交 168、226 追到 `ready` 提交 162、219，并从对应 RTL 求值回溯 `state_q`、`init_busy_i` 和 `selected_valid`。分页路径可选择三跳外的 `state_q`。前台与静默 MCP 的图和详细报告一致，Chromium 渲染两张在线图。11 路信号在 11,495 个槽末值与原始仿真一致。Node 156 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-rv32a-dual-hart-ready-callbacks)
- [x] 真实 VCS 双 hart 仲裁从 `hart_q` 的提交 136 和 174 回溯到各自的 `ready[1]` 和 `ready[0]` 变化。VPI 采集支持枚举状态 `state_q`，在线断点快照与回放均读取到四位状态值。Linux VS Code 前台和静默 MCP 的两组离线路径及两组在线路径分别比较，Mermaid 和详细报告逐字节一致。Chromium 渲染两张在线时间图。原始与探针波形的 11 路信号比较了 11,495 个槽末值。Node 155 项通过、70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-rv32a-dual-hart-ready-callbacks)
- [x] 为可核实的无延时单驱动连续赋值标出使 RHS 达到输出值的输入回调。真实 VCS 在 5 ns 由 `a[1]` 的回调 0 变更 RHS，`q` 在回调 1 更新。前台与静默 MCP 的完整图、分页路径、Mermaid 和详细报告一致，Chromium 渲染通过。回归覆盖同槽两次输出各自归因、回调缺失、记录值与波形不一致、RHS 反复到达输出值。双 hart 回放保留握手路径，未记录的操作数使其维持候选。Node 154 项通过，70 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-late-callbacks-on-an-undelayed-assignment)
- [x] 无延时连续赋值按已核验的回调顺序排除晚到的输入变化。真实 VCS 样本中 `a[1]`、`q`、`b[1]` 在 5 ns 依次产生回调 0、1、2，回放图保留 `a[1]` 的上升沿和 `b[1]` 的先前低值。前台与静默 MCP 结果一致，同一版本复跑双 hart 握手路径。Node 144 项通过，77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-late-callbacks-on-an-undelayed-assignment)
- [x] 修正局部 `logic` 的无延时连续赋值识别。真实 RV32A VCS 回放中，`capture_atomic=1` 的两条握手路径均排除了与右侧表达式不相符的低电平候选，并在就绪边标出波形组合证据。前台和静默 MCP 分页核对一致。VIDE 40 项、Node 143 项通过，Node 77 项跳过。
- [x] 补齐 RV32A 握手逻辑中的动态位选择。真实 VCS 双 hart 回放从 `hart_q` 的提交 121 和 151 反查到选中 hart 的 `valid`、`ready` 位，并保留选择索引。前台与静默 MCP 的两份分页路径和报告一致。类型检查、构建及 143 项 Node 测试通过，77 项 Node 测试跳过。
- [x] 真实 VCS 在一条边的预算下续查等待原因。首项为 `inhibit` 在 7 ns 的第一次变化。续查一段即核对回调 7、接回阻塞提交 8，局部报告保留回调及 RTL 源码。前台和静默 MCP 的在线、离线快照逐项一致。回归覆盖续查回调缺失及回调 14 的同值变化。Node 143 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-upstream-writer-of-a-wait-condition)
- [x] 从 VCS 等待恢复事件继续追到实际 RTL 驱动。7 ns 的回调 7 关联阻塞提交 8、RTL 第 33 行和 3 ns 的 `trigger_value`。MCP 按回调序号抽取单跳和双跳局部路径，分页报告保留恢复边界和源码位置。Node 143 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-upstream-writer-of-a-wait-condition)
- [x] VCS 探针记录等待实际恢复时的事件顺序。真实用例在 7 ns 两次使谓词成立，直接提交 10 和延迟提交 16 均记录恢复时下一事件序号为 6，图只把回调 5 标为原因。前台和静默 MCP 的四组在线、离线结果一致。旧日志仍按原规则读取。Node 142 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-wait-resumed-during-a-pulse)
- [x] 核对同 tick 重复变化的等待因果。真实 VCS 波形在 7 ns 记录 `ready=1 → 0 → 1`，图保留第一次置位及第三次变化，只把回调 7 对应的第三次变化标为原因。直接提交 10 与延迟提交 16 在前台和静默 MCP 的在线、离线图和报告一致。回归同时覆盖条件反复为真时的歧义。Node 141 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-repeated-changes-in-a-wait)
- [x] VCS 同 tick 的多路等待条件按回调顺序重算四态谓词。实测 7 ns 先记录 `ready` 回调 4，后记录 `inhibit` 回调 5，直接和延迟 NBA 均把解除归因于回调 5。前台和静默 MCP 的在线及离线结果一致。回归覆盖丢失回调、序号重复、值不符和回调晚于同 tick 赋值求值。Node 140 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-ordered-callbacks-in-a-wait)
- [x] 真实 VCS 核对掩码、四态相等和有符号关系比较组合的等待条件。直接和延迟 NBA 均把 7 ns 的 `status=11x1` 标为解除等待的变化，报告保留 `balance=1111`。原始与插桩波形的八路信号一致。前台与静默 MCP 的四份在线、离线图和报告一致。VIDE 40 项、Node 139 项通过，Node 77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-masked-and-signed-comparisons-in-a-wait)
- [x] 分辨复合等待的解除条件。VIDE 返回已绑定的条件表达式，Wave Workbench 用恢复采样和波形历史重算四态条件。VCS 的直接和延迟样本均只把 7 ns 的 `inhibit` 变化标为解除原因。短窗口和多路同 tick 变化只保留可用证据。Linux VS Code 前台与静默 MCP 的四组在线、离线图及报告一致。VIDE 40 项、Node 138 项通过，Node 77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-compound-wait-before-an-nba)
- [x] 真实 VCS 核对复合 `wait` 的 Driver/Load 双向关联、恢复采样、短窗口和在线提交断点。`q_direct` 在 7 ns 命中提交 8，`q` 在 10 ns 命中提交 14。两者均记录 7 ns 时 `ready=1`、`inhibit=0`、`rescue=0`。前台与静默 MCP 的四组时间图和报告一致，Chromium 渲染四张 Mermaid 图。原始与插桩波形的八路设计信号一致。类型检查、构建、40 项 VIDE 测试和 137 项 Node 测试通过，77 项 Node 测试跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-compound-wait-before-an-nba)
- [x] 真实 VCS 验证独立 `wait (ready);` 经 `#3` 到 NBA 的控制依赖。Driver 和 Load 双向识别等待，控制边回溯至 7 ns 的实际恢复，数据边回溯至 9 ns。短窗口保留 7 ns 的执行采样。10 ns 的提交 8 在离线回放及在线断点一致。前台和静默 MCP 的图和报告逐项核对，Chromium 渲染两图。VIDE 40 项测试通过，Node 134 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-standalone-wait-before-an-nba)
- [x] 真实 VCS 验证 `case` 内 `wait (ready) q <= d` 的恢复证据。分支入口记录 `sel=1 @ 5 ns`，等待恢复记录 `ready=1 @ 9 ns`。提交 8 的图分别回溯到 2 ns 的选择、9 ns 的等待恢复和 8 ns 的数据。前台和静默 MCP 的离线和在线时间图及报告一致。类型检查、构建、40 项 VIDE 测试和 133 项 Node 测试通过，77 项 Node 测试跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-wait-resume-inside-a-case)
- [x] 验证 VCS 延迟分支的独立入口时间戳。真实 `#3` 样本在 5 ns 进入并于 8 ns 提交，Trace 沿 2 ns 的选择变化回溯。7 ns 的同值变化留在波形历史中，数据依赖仍使用 7 ns 的采样。短窗口保留已记录的 5 ns 入口并标注缺口。前台与静默 MCP 的离线和在线图及报告一致，Chromium 渲染两张图。类型检查、构建和 131 项 Node 测试通过，77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-timestamped-branch-entry-after-a-procedural-delay)
- [x] 实测 VCS `case`、`casez`、`casex`、`case inside` 的 NBA 分支入口。四条路径在 5 ns 保留入口的四态选择值，沿控制边回到 2 ns，9 ns 核对四条默认分支。带延迟的写入保持原有执行证据。前台与静默 MCP 的八组离线和一组在线时间图及报告一致，在线比较归一化会话 ID。在线断点命中提交 15，Chromium 渲染九张图。逐个核对原始和插桩 VCD 的 12 路设计信号，全部变化一致。VIDE 测试 40 项通过，Node 130 项通过、77 项跳过。 [复现步骤](test/fixtures/trace/README.md#vcs-case-branch-entry)
- [x] 实测固定目标 NBA 的 `if/else` 入口采集与时间追踪。真实 VCS 样本 5 ns 的入口值为 1、求值采样为 0，图沿入口值回溯至 2 ns。离线回放核对提交 6、12，在线断点命中提交 6。前台与静默 MCP 的时间图和详细报告一致，在线报告比较时仅归一化会话 ID。Chromium 渲染三张 Mermaid 图。 [复现步骤](test/fixtures/trace/README.md#vcs-fixed-target-branch-entry)
- [x] 实测普通 `case`、`casez`、`casex` 的公共比较类型、优先级和四态规则。VCS VCD/KDB 的八组前台和静默 MCP 分页、Mermaid 与报告一致，Chromium 渲染八张图。Linux VS Code 1.124.2 从 A 游标追踪并打开原理图。未 dump 的后置标签需要取值时，静默 MCP 保留覆盖缺口。重跑此前七组 `case inside` 用例。VIDE 40 项通过，Node 149 项通过、58 项跳过。 [复现步骤](test/fixtures/trace/README.md#procedural-case-comparison-type)
- [x] 真实 VCS VCD/KDB 验证 `case inside`。从单一信号查询时，时间图按实际匹配结果保留数据、选择值和时钟边。七组前台与静默 MCP 分页、Mermaid 和详细报告一致，Chromium 成功渲染七张时间图。VIDE 赋值追踪 40 项通过，启用本地样本后 Node 148 项通过、58 项跳过。带容差或无界的范围以及无法解析的项类型仍保留待核实信息。 [复现步骤](test/fixtures/trace/README.md#procedural-case-inside)
- [x] 用真实 VCS VCD/KDB 复核反馈环、查询预算和未 dump 信号。前台与静默 MCP 收敛到相同的七段续查结果，时间图和报告标注两个闭环。`hidden` 无采样，队列归零后仍为部分覆盖。Chromium 渲染静态图、首批时间图及续查后的时间图。 [复现步骤](test/fixtures/trace/README.md#feedback-and-missing-samples-in-a-time-trace)
- [x] 核对扩展主入口拆分。相对 `474d0df`，`src/extension.ts` 从 5,008 行减至 272 行。Linux VS Code 1.124.2 开发模式验证 50 个命令注册、前台 MCP 打开带游标值的下游原理图、Tcl 调试控制台求值和前台与静默追踪结果一致。TypeScript 检查及构建通过。启用本地样本后 Node 147 项通过、58 项跳过。Playwright 42 项全部通过，包含分别补跑的完整芯片 FPU 脚本与百万信号 FSDB 目录。
- [x] 核对整槽已有精确提交时的回调归因。VCS 样本 3 ns 的四组回调、求值和提交在 VCD、FSDB、在线暂停及前台和静默 MCP 中一致。把提交 15 的回调改为同槽旁路信号后，VCD 撤下该归因并保留其他三条。FSDB 保留槽末值并报告差异。Node 回归 146 项通过、58 项跳过。 [复现步骤](test/fixtures/trace/README.md#mixed-commit-coverage-in-a-single-time-slot)
- [x] 在同槽包含精确和未观测提交的 VCS VCD/FSDB 样本中，验证回调 43、求值 40、提交 44 的直接关联。整总线和 bit 3 的路径返回 `writer2.d`，bit 2 保留回调 35 及候选写入。在线提交断点命中 44，前台与静默 MCP 的图和报告一致。回归验证错误的回调序号会撤下归因并拒绝恢复槽内变化。 [复现步骤](test/fixtures/trace/README.md#mixed-commit-coverage-in-a-single-time-slot)
- [x] 用真实 VCS VCD/FSDB 验证同一 RTL 位置有两个重叠 modport 写入实例。回调 10、12 匹配 `writer` 的求值 8、7，回调 20、21 匹配 `writer2` 的求值 18、17。前台和静默 MCP 的整总线、逐次位变化及在线回放一致，VS Code 在线报告保留四次配对。回归覆盖进程身份缺失时保留候选，物理提交状态继续记录为 `assignment-unobserved`。 [复现步骤](test/fixtures/trace/README.md#two-writer-instances-on-the-same-modport)
- [x] 用真实 VCS KDB/VCD 与 Verilator JSON/VCD 验证循环内无 `default` 的 `case generate`。位 0、2 回溯到 `edge_data @ 5 ps`，位 1 回溯到 `center_data @ 6 ps`。位 3 的迭代未匹配任何标签，两种仿真结果均无上游边。前台和静默 MCP 的八组 Driver、分页时间图与详细报告以及四组 Load 逐项一致，比较时归一化本地 VIDE revision。Chromium 渲染四张时间图。Node 回归通过 142 项、跳过 59 项。VIDE 赋值追踪 39 项通过。 [复现步骤](test/fixtures/trace/README.md#generate-case-without-default)
- [x] 复验扩展主入口拆分。相比 `474d0df`，`src/extension.ts` 从 5,008 行缩至 256 行。Linux x64 0.9.25 的 VSIX 在隔离的 VS Code 中注册了清单里的 46 个命令。前台与静默 MCP 的在线及执行日志追踪获得相同的两次提交与 Mermaid 图，报告比较时归一化本次会话标识和本地 VIDE revision。真实 FSDB/KDB、Verilator FST、侧栏 Tcl 等 8 项宿主及数据集成测试通过。Node 默认回归 121 项通过、76 项跳过，配置外部样本后补齐 Playwright 全部 41 项。Linux MCP IPC 冒烟通过。
- [x] 用真实 VCS 和 Verilator 的 VCD 复核循环内无 `else` 的条件 generate。`negative_only[0]` 与 `center_only[1]` 分别绑定 `lane=-1` 与 `lane=0`，均追到 `data @ 5 ps`。其余四个输出位没有驱动路径。VS Code 前台与静默 MCP 的十二组分页时间图及报告一致，Load 只到达两个实际写入位。回归覆盖缺失作用域且条件为真或无法求值时保留诊断。Node 136 项通过、61 项跳过，VIDE 赋值追踪 39 项通过。
- [x] 用 Verilator 5.054 核对循环内同一行的单语句 generate 分支。`result_bus[0]` 和 `[2]` 沿 `else` 的 `src_a @ 5 ps` 回溯，`[1]` 沿 `if` 的 `src_b @ 6 ps` 回溯。Load 回到相应的输出位。VCD 与 FST 的六组前台和静默 MCP 分页图、源码位置及 Markdown 逐项一致。Node 135 项通过、61 项跳过。
- [x] 用 Verilator 5.054 的 VCD、FST 和展开 JSON 复核匿名 generate 循环。三个位经各自的迭代、局部信号和条件分支回溯至 `src_a @ 5 ps`、`src_b @ 6 ps`、`src_a @ 5 ps`。Load 反向回到对应位。VS Code 前台和静默 MCP 的六张分页时间图、源码与详细报告逐项一致，跨格式比较时统一构建路径。命名循环 VCD 获得相同的三个输入路径。Chromium 渲染四张图，Node 134 项通过、61 项跳过，VIDE 赋值追踪 39 项通过。
- [x] 用真实 VCS T-2022.06-SP2 的 KDB、FSDB 和 VCD 复核匿名循环 `generate`。`result_bus[0]`、`[1]`、`[2]` 分别沿各自的局部信号回溯到 `src_a @ 5 ps`、`src_b @ 6 ps` 和 `src_a @ 5 ps`。Load 从两个源分别到达位 0、2 和位 1。独立后端在 Linux VS Code 前台及静默 MCP 的六组自动时间图及详细报告一致，每图有五个节点、四条边。Verdi NPI 静默 MCP 同样通过六组追踪，Chromium 渲染四张图。Node 133 项通过、61 项跳过。
- [x] 核对匿名条件 generate 的实例分支。VCS T-2022.06-SP2 VCD/KDB 与 Verilator 5.054 VCD/JSON 都将 `probe_positive @ 5` 追到 `p.a`，将 `probe_negative @ 10` 追到 `n.b`，对应 RTL 第 23、24 行。Linux VS Code 前台、独立后端静默 MCP 与 Verdi NPI 静默 MCP 的六组 Driver 和六组时间图、报告一致，另验证 Load 排除未激活分支。同行 `probe_inline` 的 KDB 结果保留两个候选，Verilator 按列号追到 `a`。Node 132 项通过、61 项跳过，VIDE 赋值追踪 39 项通过。
- [x] 复核扩展入口拆分。激活测试确认扩展清单中的 46 个命令各注册一次。Linux x64 VSIX 与修改版 VIDE 1.3.0 在隔离的 VS Code 1.124.2 中通过 VCD/FST 静态追踪、时间图、报告分页、源码跳转、Tcl 共用报告及 VCS 在线提交断点验证。解包 VSIX 通过 Tcl、静默波形裁剪和 MCP IPC 冒烟。Node 130 项通过、62 项跳过。Playwright 共 41 项通过，AMS 项配置 `XCELIUM_HOME` 后单独复跑通过。
- [x] 修改版 VIDE 识别 ANSI `output wire` 等普通输出网线上的无延迟连续赋值。已匹配构建的 Verilator VCD 中，`q @ 5 ns` 排除与输出值冲突的 `s159 @ 0 ns`，并保留 `s159 @ 5 ns` 的同槽顺序标记。续查从 80 段降至 40 段，仍回溯到 161 跳外的 `stimulus`。前台与静默 MCP 的 162 个节点、161 条边、40 条续查接回记录及报告逐项一致，时间图为 `resolvedWithinWindow`。VCS VCD 和 KDB 反例核对了延迟、驱动强度及同一网线两个驱动。VIDE 赋值追踪测试 38 项通过，Node 120 项通过、70 项跳过。
- [x] 核对分批续查后的局部时间图和报告。真实 Verilator VCD 从 `TOP.chain_tb.q @ 5 ns` 分批续查 80 段到达 `stimulus`。前台与静默 MCP 均返回 161 跳，再用局部图游标选取 `s120 @ 5 ns` 得到 40 跳。两张局部图各保留 40 和 10 条续查接回记录，重新选取后稳定保留原图节点号及每条因果边的 RTL 位置。前台与静默 MCP 的图、分页和 Markdown 逐项一致，Chromium 渲染两张图。Linux VSIX 的 VCD/FST 冒烟覆盖局部图游标再次查询。启用 VCS 样本的 Node 回归通过 120 项、跳过 70 项。
- [x] 核对扩展宿主入口拆分后的初始化顺序。`extension.ts` 从 5,008 行减到 255 行。Trace 分析和视图共用在线会话回调。Linux x64 VSIX 在隔离的 VS Code 1.124.2 与修改版 VIDE 1.3.0 中通过 VCD/FST 的 Driver、Load、源码跳转和时间图冒烟，Tcl 能读取前台 MCP 创建的同一报告页。Node 回归通过 120 项、跳过 70 项，Playwright 40 项全部通过，Linux MCP IPC 冒烟通过。
- [x] 在线时间图用已核对的波形绑定补齐整总线声明范围。VCS 提交断点样本的在线与离线节点路径一致，`wave_trace_graph_path` 在两端都接受 `tb.amount[2:0]` 和 `tb.choose[1:0]`。前台与静默 MCP 提取的局部图一致。路径选择回归同时覆盖映射后的波形别名。启用实际 VCS 样本的 Node 套件通过 120 项、跳过 70 项。
- [x] 将 VCS 在线移位和三元选择验收加入仓库回归。以仓库样本重新生成原始和插桩构建，静默 MCP 测试通过实际提交断点验证两条位路径、日志变异后的回退，以及自然退出后的原始记录一致性。启用该用例的完整 Node 测试通过 120 项、跳过 70 项。 [复现步骤](test/fixtures/trace/README.md#vcs-recorded-shift-and-mux-operands)
- [x] VCS 在线验证移位和三元选择的精确位路径。两种 MCP 宿主均在 3 ns 命中 `q` 的实际 NBA 提交 5。暂停期间查询 `q[5]`、`r[3]`，两路分别使用求值 2、3 与提交 5、7，并追到 `a[4] @ 1 ns`。VS Code 的 Trace Live Signal 报告与前台 MCP 的报告在归一化本地 VIDE revision 后一致。在线与离线记录逐字节一致。把离线求值 2 的 `amount` 从 `010` 改成 `011` 后，两种宿主均返回 `eventSequenceDiffers` 并撤下根提交归因。Chromium 渲染了两张在线时间图。启用 VCS 和 Verilator 样本的在线回归 8 项通过、3 项跳过。
- [x] VCS KDB 自动生成移位和三元表达式的操作数映射。真实 VCS 插桩在 tick 3 为 `q` 保存 `amount=010`，为 `r` 保存 `choose=01`。两路回放分别关联提交 5、7，并从输出位折回升序总线的 `a[4] @ 1 ns`。原始和插桩 VCD 的 14 个设计信号变化按路径、时间及值核对一致。前台与静默 MCP 的图和报告一致，比较时归一化本地 VIDE revision。移除操作数记录可复现信号级候选。Chromium 渲染两张图，Node 回归 123 项通过、66 项跳过。
- [x] 用四态同槽采样复验无延迟三元驱动。真实 VCS VCD/KDB 中，`q[2] @ 8 ns` 变为 X，图回溯至当槽的 `select_arm=0x`、`a[1] @ 2 ns` 和 `b[2] @ 6 ns`。三条边均标记 `sameTickUnordered`。前台与静默 MCP 的四组图、分页和报告按本地 VIDE revision 归一化后一致。Chromium 渲染 8 ns 图。Node 回归 123 项通过、66 项跳过，覆盖条件同槽变为 X 和 Z。
- [x] 用真实 VCS VCD/KDB 复验运行时三元条件的位路径。`q[2]` 在 2 ns 追到升序总线的 `a[1]`，6 ns 因同槽组合只支持假分支而追到 `b[2]`。8 ns 条件刚变为 X 时保留分支候选，10 ns 条件稳定为 X 时保留两路数据位。条件边标为 `condition`。前台和静默 MCP 四组结果在归一化本地 VIDE revision 后一致，Chromium 渲染四张图。Node 回归 123 项通过、66 项跳过。
- [x] 在真实 VCS VCD/KDB 中核对同槽移位。12 ns 的 `q[5]=1` 只与 `amount=2` 的组合相符，图追到 `data[4]` 并保留 `sameTickUnordered`。9 ns 的 `q[5]=0` 与两个移位量均相符，图保留总线数据和两种移位量候选。前台与静默 MCP 的四组图、分页及报告在归一化本地 VIDE revision 后一致。Chromium 渲染四张图。Node 回归通过 122 项、跳过 66 项。
- [x] 用 VCS VCD/KDB 的运行时移位复验按位时间图。 `q[5] @ 6 ns` 追到 `data[4] @ 6 ns` 和 `amount=2 @ 2 ns`。9 ns 与 12 ns 的同槽变化保留总线级候选，15 ns 的结果保留 X 和可见的移位量候选。前台与静默 MCP 的四组图和分页一致，详细报告仅本地 VIDE revision 数字不同。Chromium 渲染四张图。Node 回归通过 121 项、跳过 65 项。
- [x] 在真实 VCS VCD/KDB 样本核对固定移位及常量条件的位路径。8 位目标的 `q_left[5] @ 2 ns` 和 `q_mux[5] @ 2 ns` 追到升序输入 `data[4]`，算术右移的 `q_right[7] @ 4 ns` 追到 `signed_data[3]`。前台与静默 MCP 的静态边、时间节点、缺口及报告逐项一致。Chromium 渲染 6 张图。Node 回归 121 项通过、65 项跳过。
- [x] 从整总线 Driver 和 Load 快照沿普通 RTL 赋值推导位依赖。真实 VCS FSDB/KDB 的符号扩展路径穿过两条端口边和一条连续赋值。前台与静默 MCP 的 10 个结果逐项一致，Driver 和 Load 图通过 Chromium 渲染。Node 回归通过 120 项、跳过 65 项。用拼接和跨段重编号核对位映射，同一赋值的冲突表达式保留缺口。
- [x] 用真实 VCS FSDB 和 KDB 验证宽度转换的静态位路径。前台与静默 MCP 的九次查询在路径、位边、分页、Mermaid 和详细报告上逐项一致。位级 Driver 从 `whole_signed_input[3]` 跨三条赋值到达 `whole_signed[1]`。整总线快照核对符号扩展、无符号零扩展、截断、四态到两态转换和输出端口 Load。Chromium 渲染五张图。附加厂商样本的 Node 回归 119 项通过、65 项跳过。
- [x] 收尾扩展宿主入口拆分。相比提交 `474d0df`，`extension.ts` 从 5,008 行减到 253 行。注册波形编辑器前建立前台 MCP 与 Tcl 共用的工具派发，侧栏就绪前的报错仍写入输出频道。Linux x64 VSIX 在隔离的 VS Code 1.124.2 与修改版 VIDE 1.3.0 中通过 VCD/FST 的 Driver、Load 和时间图冒烟，两种格式均得到 16 条赋值、38 个时间节点及 50 条边。解包 VSIX 的 Tcl、静默波形裁剪及 MCP IPC 冒烟通过。带本机 FSDB/KDB 与 Verilator fixture 的 Node 回归通过 125 项，跳过 61 项。Playwright 39 项全部通过，包含真实 MAC/FPU FSDB、百万信号目录和大型 Verilator FST。
- [x] 完成扩展宿主入口拆分。`extension.ts` 为 249 行，负责组装模块和管理当前波形会话。设计数据库发现、接入及层次恢复移到 `wave-design.ts`，波形编辑器从 1,192 行缩至 942 行。真实 FSDB/KDB 源码定位、后端切换、Verilator 工程重开及侧栏 Tcl 共 3 项宿主测试通过。Linux VS Code 1.124.2 安装测试 VSIX 和修改版 VIDE 1.3.0 后，VCD 和 FST 的 Driver、Load 和时间因果图冒烟均通过。Node 114 项通过、67 项跳过，Playwright 39 项全部通过。解包 VSIX 的静默 MCP、波形裁剪和 Tcl 冒烟通过。
- [x] 扩展宿主入口从 5,008 行拆到 265 行，源码导航与 RTL 悬停取值各自独立。三组 TypeScript 检查、格式检查及 Linux x64 VSIX 打包通过。Node 110 项通过、57 项因缺少环境配置跳过。39 项 Playwright 用例均已通过，覆盖真实 MAC/FPU FSDB、KDB 和大型 Verilator FST。解包后的本地 MCP、静默波形裁剪和 Tcl 冒烟通过。
- [x] 波形编辑器和文档处理器由编辑器模块统一注册，扩展宿主入口减至 246 行。Linux VS Code 1.124.2 从波形菜单复验 Verilator Driver/Load 和 VCS FSDB 的 A 游标时间追踪。静态图各含 161 条赋值，时间图含 265 个节点和 273 条边，三份报告与前台 MCP 分页结果在忽略 VIDE revision 后一致。默认 Node 回归 106 项通过、67 项跳过。另有 3 项宿主测试通过，覆盖真实 FSDB/KDB 源码定位、Verilator 工程保存与恢复和侧栏 Tcl。全部 39 项 Playwright 测试及 Linux MCP IPC 冒烟通过。
- [x] 从 Trace 视图提取续查查询、检查点恢复和合并报告。隔离的 Linux VS Code 将测试批次设为两段，用真实 Verilator VCD 复验 Driver 和 Load，用 VCS FSDB 复验时间因果。重启并续查至四段后，静态图各有 160 条赋值，时间图有 262 个节点、267 条边。三张图分别与前台 MCP 的分页结果逐项一致。
- [x] 核对拆分后的扩展入口及各模块依赖。Linux x64 VSIX 与修改版 VIDE 1.3.0 在隔离的 VS Code 1.124.2 中打开 VCD 和 FST，复验 Driver、Load、源码跳转、时间图和报告分页。Verilator 在线和离线流水线保留相同的两次提交。默认 Node 110 项通过、67 项跳过，3 项宿主适配测试通过，39 项 Playwright 用例均通过，包含真实 FSDB/KDB 和大型 FST。解包 VSIX 通过静默 MCP、Tcl 和波形裁剪冒烟。
- [x] 在 Linux VS Code 和静默后台以单个 Verilator 信号验证自动遍历、预算续查、`frontier` / `queryFailures` 分页及详细报告。用真实 VCD 核对 161 条静态赋值与 323 个时间节点，用 FST 和执行日志核对在线、离线写入归因一致。
- [x] 拆分扩展宿主后，通过真实 Linux VS Code 波形菜单复验自动续查。Verilator 链路的 Driver 和 Load 均跨 5 段取得 161 条赋值，VCS FSDB 的 A 游标时间图跨 8 段取得 270 个节点和 273 条边。与前台 MCP 分页报告对比时，忽略各查询独立刷新时产生的 VIDE revision 数字。时间图保留 `gapBudget`。
- [x] Linux VS Code 通过真实波形菜单复核同一根 `hart_q[0:0]` 的静态与时间自动续查。界面报告与 MCP 分页拼接报告逐字节一致，时间图保留 520 个待查入口。独立 VCS 样本核对 Trace Explorer 续查后的节点、边和缺口与 MCP 恢复相同，新增结果写入工作区状态。
- [x] 在隔离的 Linux VS Code 1.124.2 中完成 VCS FSDB 时间追踪后立即退出，重启后逐项核对 261 个节点、261 条边和 1,026 个缺口，并从恢复的缺口追查 `wide_causal_tb.d_257 @ 2`。隔离宿主将首批预算设为两段。回归测试核对单点续查传递原执行记录路径、tick 和变化序号。
- [x] 关闭并重新打开 Linux VS Code 后，从同一张合并图继续批量查询。用 Verilator VCD 验证 Driver 和 Load，用 VCS FSDB 与 KDB 验证 A 游标时间因果。隔离宿主将首批和续查各设为两段，恢复图的相关分页章节逐项匹配前台 MCP。修改隔离 VCD 后拒绝旧的批次，仍可查看保存的图。回归覆盖离线执行记录变更。
- [x] 用真实 VCS VCD 验证 tick 0 的初始采样、声明初始化和后续更新的上游来源。前台和静默 MCP 的时间图一致，只有首个时钟采样时保留触发缺口。Chromium 渲染三张图，Node 回归覆盖同槽变化及晚开始的采集。
- [x] 在真实 VCS 波形中区分启动初始化与运行时写入。前台和静默 MCP 都从 6 ns 的 `state` 变化排除启动初始化，并保留过程内自动变量初始化的静态关系。VIDE 追踪测试 35 项通过，Wave Workbench Node 105 项通过、65 项跳过。
- [x] 相邻或显式构建清单的 MCP 续查在批内复用 VIDE 工程。OpenTitan RV32A VCD 静默 MCP 的四段查询从 25.68 秒降至 6.58 秒。前台、静默与修改前的图、报告和分页一致。隔离测试在续查途中改写清单，结果返回 `contextChanged` 并保留已核验段。
- [x] 真实 OpenTitan MAC VCS FSDB 的清单缺四个 include 哈希时，前台及静默 MCP 同样报告 `unverified`，从 `x28` 续查四段并返回 199 个时间节点和 400 条边。完整清单和已记录哈希冲突的反例继续返回 `mismatched`。
- [x] VCS 运行记录复用 KDB 源文件清单中 include 的编译时哈希。用原 OpenTitan MAC VCS 可执行文件重跑，在新 FSDB 的清单中核对 54 个编译根和四个 include。前台与静默 MCP 的 `x28` 四段续查图、报告及核验结果一致，包含 207 个节点、454 条边和 65 个待查入口。改动清单中的一个 include 哈希，两端都返回 `mismatched`。正常清单仍因 VCS 的时间单位和 PLI 选项未映射而返回 `unverified`。回归覆盖仿真期间头文件变化和缺少 KDB 源文件清单。
- [x] VCS 默认时间单位与精度从重建参数传到修改版 VIDE 和编译报告。真实 VCS VCD 验证 `1ns/1ps` 默认值、`10ns/100ps` 指令和 `1ns/10fs` 模块声明可同时生效，波形图使用 `10fs`。与参考清单冲突的默认尺度返回 `mismatched`，保留波形观测并停止时间归因。OpenTitan MAC FSDB 的前台与静默 MCP 结果一致，`x28` 四段续查得到 763 个节点、1,105 条边和 140 个待查入口，PLI 仍列为未核验。
- [x] VCS 运行清单核对 `-P` 的 PLI 表和链接对象，时间图保留回调执行缺口。在真实 VCS VCD 中，`$wb_drive` 于 5 ns 写入 `target`，图保留 `target → observed` 及 `externalPliCallbacks`。用错误的表哈希和缺失对象复验文件级状态，波形观测仍可查询。OpenTitan MAC FSDB 核对 Verdi 表和库，`x28` 四段续查有 207 个节点和 454 条边。前台与静默 MCP 的分页、图和报告一致。
- [x] 将已记录的 VCS PLI 系统调用加入修改版 VIDE 的 Driver 和 Load 候选图。真实 VCS 样例定位 `$wb_drive` 的 RTL 调用行，将 `input_value @ 2 ns` 和 `target @ 5 ns` 加入 `observed` 时间图。仅附加 KDB 时也能从 `-P` 表恢复调用。前台与静默 MCP 的静态图、时间图和报告一致，时间图有 5 个节点、7 条边和 4 处缺口。回调的实参方向与执行仍待核验。
- [x] 为真实 VCS PLI 样例采集同步写入。前台与静默 MCP 均将 `target @ 5 ns` 关联到求值 1、提交 4，并保留实参 `input_value=1` 和 `tf_getp(2)`、`tf_putp(1)` 的顺序、值及 C 源码位置。图与报告一致。回归确认将提交移到其他 tick 会被拒绝。未插桩回调仍保留覆盖缺口。
- [x] 用真实 VCS 在 PLI 写入提交 4 时暂停。VS Code、前台 MCP 与静默 MCP 从 `tb.observed @ 5 ns` 追到 `tb.target` 的求值 1 和两个 C 步骤，在线与离线图均为 5 个节点、7 条边，Mermaid 在 Chromium 中渲染。篡改记录中的采集库哈希、PLI 对象哈希或 plusargs 后，两端均停止引用旧提交。恢复至 7 ns 自然退出，在线和离线原始事件记录逐字节一致。整体报告保留 `externalPliCallbacks`。
- [x] 用真实 VCS VCD 和 KDB 验证静态追踪的部分位采集。从 `tb.q[2:1]` 开始，完整波形到达 `a` 和 `b`。仅保留 `middle[2]` 的波形副本追到 `a` 并记录缺失位 1。仅保留 `middle[1]` 的副本追到 `b` 并记录缺失位 2。前台与静默 MCP 的分页和图一致，详细报告归一化 VIDE revision 后一致。用 VS Code 波形菜单从 `tb.scalar` 发起同类查询并核对报告，隔离宿主将单段深度设为 1。Chromium 渲染带缺位提示的图。VIDE 的 assignment trace 回归通过 38 项。
- [x] 用同一 VCS VCD 和 KDB 验证 `tb.scalar @ 2 ps` 的时间因果图。完整采集保留 `middle[1] @ 2 ps` 与 `middle[2] @ 1 ps` 两条路径。两个只采集一位的副本各保留一条路径，将另一位列为 `waveformBitsUnavailable`，覆盖为 `partial`。VS Code 波形菜单显示缺位，前台与静默 MCP 的图及分页一致，详细报告在归一化 VIDE revision 后一致。Chromium 渲染缺位图。Node 112 项通过、67 项跳过，回归区分采集范围内的值、缺位和越界 `X`。
- [x] 用 VCS KDB 和 Verilator 展开树核对同一参数化声明的 `[2:0]` 与 `[5:0]` 两种实例范围。以两种仿真器生成的 VCD 和分别缩减位采集的副本运行 Driver 和时间追踪。前台与静默 MCP 的 16 对查询图及分页一致，详细报告归一化 VIDE revision 后一致。两条缺位路径分别报告位 0 和位 1。VCS 的 8 个查询也用 Verdi NPI 复验，结果与独立 KDB 读取器一致。
- [x] 用归档 RV32A VCS 波形和执行记录验证按信号、tick 和槽内变化序号提取时间路径。前台与静默 MCP 对请求 `10`、请求 `11`、`ready=10` 及 `selected_hart=1` 的选择结果一致，路径图有 7 个节点、8 条因果边、1 个已接合续查。逐页核对同一图的节点编号查询。报告保留 `hart_q` 的求值 120、提交 121 和三个采样操作数，Chromium 渲染局部图。Node 通过 114 项、跳过 67 项。
- [x] 局部因果路径保留筛中节点的证据缺口。RV32A 路径仍为 7 个节点和 8 条因果边，额外显示 5 个未解决缺口和 3 个待查入口。VCS 单个位采集样本从 `middle[2] @ 1 ps` 到 `scalar @ 2 ps` 的局部图显示缺失的 `middle[1]` 及对应 RTL。两例的前台与静默 MCP 分页和详细报告一致，Chromium 渲染两图。Node 通过 114 项、跳过 67 项。
- [x] 用真实 VCS RV32A VCD 和 2.97 MB 执行记录验证跨进程回放索引。新启动的 Linux VS Code 与静默 MCP 从序号 17,287 之后扫描，均返回 `hart_q @ 57315000 ps` 的求值 17,762 和提交 17,763，证据和报告与冷回放逐项一致。Chromium 渲染执行图。等长修改结束记录后重新扫描并报告 `missingEventOrdinals`。Node 114 项通过、67 项跳过，回归还覆盖索引损坏、波形哈希不符及命中检查点后重新核对源码。
- [x] 局部路径的详细报告保留外部执行、写入操作数、分支入口值和固件来源。真实 VCS VCD 从 `tb.observed` 追到提交 4，报告列出 `tf_getp(2)`、`tf_putp(1)` 及 C 源码核验。OpenTitan MAC FSDB 从 `u_imem.mem[36] @ 931000 ps` 反查至 `tl_i.a_data @ 890000 ps`，最短路径为 13 条边，报告列出任务输入提交 514、成员写入提交 525 和固件偏移 16–19 的四次读取。前台和静默 MCP 的 Mermaid 与 Markdown 一致，结构化缺口中一条段内信号编号不同。Chromium 渲染两张图，Node 114 项通过、67 项跳过。同一轮的 `x28` 深查询达到边和缺口预算，尚未在其快照中复验这条路径。
- [x] `wave_trace_resume` 支持按时间图前沿编号续查。真实 OpenTitan MAC FSDB 从 `x28 @ 2051001 ps` 查询，历史起点设为 `875000 ps`，边预算设为 16,384。前台与静默 MCP 从 665 个待查入口按序选择 `wr_data[28]` 与 `wr_data[0] @ 917000 ps`，接回了最短 49 条边的路径，到达 `tl_i.a_data`、任务提交 514 和 525 及固件偏移 16–19。两端的局部图、全部分页和报告逐项一致，Chromium 渲染含固件证据的一页。合并图仍有 680 个待查入口。Node 114 项通过、67 项跳过。
- [x] Trace Explorer 可以把所选的待查缺口接回原时间图。隔离的 Linux VS Code 1.124.2 使用真实 VCS FSDB，首批预算设为两段，退出并恢复 `wide_causal_tb.q @ 5` 的时间图。选择队列中编号 2 的 `d_259 @ 2`，只新增这一段，保留队首，合并图从 260 增至 261 个节点，含 264 条边及 772 条缺口。前台 MCP 按同一编号续查后，节点、边和缺口逐项一致。Node 114 项通过、67 项跳过。
- [x] 用同一 `x28` 初始快照验证静默 MCP 按默认顺序续查两段。队首先后处理 `wr_data[31:0] @ 1015000 ps` 和 `wr_be[3:0] @ 1029000 ps`。合并图有 4,289 个节点、8,747 条边及 682 个待查入口，局部查询仍可提取最短 49 条边的固件来源路径，并核对任务提交 514、525 和固件偏移 16–19。
- [x] 首次 MCP 查询的 `followContinuations: 0` 已用真实 Verilator 流水线覆盖静态 Driver、离线 FST 与在线 Trace。在线从 `second_q @ tick 3` 的提交 8 接回 `first_q @ tick 1` 的提交 4，前台与静默 MCP 的节点、边和 Mermaid 一致，报告归一化会话 ID 后一致。隔离 Linux VS Code 1.124.2 将界面首批预算设为 0、单段深度设为 1，执行待查缺口的命令并核对前台 MCP 的续查附录。仿真仍暂停在 tick 3，替换会话后拒绝旧续查并保留旧图分页。Chromium 渲染合并图。
- [x] 静态 Driver 和 Load 共用 `frontierIndices`。隔离 Linux VS Code 1.124.2 用 Verilator 链路 VCD 各查询两段后重启，从合并图续查所选分支，分别将 96 条赋值扩展至 128 条。两组信号、赋值和缺口均与前台 MCP 分页一致。静默 MCP 用仲裁器 FST 从四个待查入口选中末项 `accept`，只新增一段，前三项保持原顺序。回归覆盖按实际查询顺序分配段号、合并共享前沿及恢复后继续自动遍历。
- [x] MCP 可从静态 Driver 或 Load 快照按完整信号路径或原图信号 ID 提取声明级依赖路径。真实 Verilator 仲裁器 FST 中，`request` 与 `owner_q` 之间的 Driver 和 Load 最短路径均经过 5 条赋值，全部分支图各含 8 个信号和 9 条赋值。Linux VS Code 前台与静默 MCP 的分页、Mermaid 和 Markdown 完全一致。Chromium 渲染两张图。报告保留读写范围、源位置及路径节点上的缺口。
- [x] 静态 Driver 与 Load 的位路径用原图已有的 RTL 数据位映射跨赋值追踪。真实 VCS FSDB 和独立 KDB 验证 `lanes[0] → lanes[2] → lanes[3] → ascending_bus[1]`。`lanes[1]` 在该 Driver 快照中不可达，`ascending_bus[3]` 在从 `lanes[0]` 发起的 Load 快照中不可达。前台与静默 MCP 的位边分页、赋值、Mermaid 和 Markdown 一致。回归覆盖同一声明的不同位以及缺少位映射的赋值。
- [x] 静态位路径使用展开结果补全范围已知的等宽直连端口，并标记 `fromPort`。真实 VCS VCD/KDB 和 Verilator VCD/展开树均核对 `tb.a[0]` 到 `tb.short_lane.q[0]` 的三条 Driver 边，以及 `tb.short_lane.q[0]` 到 `tb.qshort[0]` 的 Load 边。前台与静默 MCP 的位边、赋值和图表报告一致。VCS Driver 的 `middle` 声明范围只出现在静默端的信号分页。Chromium 渲染两张 VCS 图，Node 118 项通过、66 项跳过。回归覆盖升降序范围以及位宽不等、字段、动态索引和转换端口。
- [x] 用窗口前采样时刻合并相同的稳定值续查请求。真实 OpenTitan MAC FSDB 的前台和静默 MCP 首批 64 段接回 100 处前序历史缺口，复核完整分页和报告。VCD、FST、FSDB 复跑整总线、单比特及手动续查。
- [x] 自动历史搜索将连续观测到 tick 0 的稳定总线位接回初始采样。OpenTitan MAC FSDB 从 `x28 @ 2051001 ps` 续查 64 段，原先 57 条未接合缺口全部接到对应位的初始采样。时间图有 1,904 个节点和 7,132 条证据边，仍有 432 个不同的待查请求。Linux VS Code 前台和静默 MCP 的全部分页和详细报告一致，Chromium 渲染含 `shift_right_result[31]` 初始采样及对应续查边的图页。VCD 与 FST 实测稳定单个位，Node 回归覆盖晚开始采集及密集总线中的真实变化。
- [x] 复跑 OpenTitan MAC FSDB 的同一批 64 段，逐项确认 5,177 条 tick 0 缺口已有输入采样，求值顺序仍待核实。MCP 分页、Mermaid 和详细报告保留采样值并给出对应诊断。前台与静默 MCP 全部分页一致，Chromium 渲染代表图页。Node 回归同时检查无输入采样与无法确认时钟边沿的反例。
- [x] 用 VCS 的 tick 0 探针回放核对初始采样。VCD 只记录 `seed=1`，`early` 实际读到 `seed=0` 并关联提交 6，`late` 关联提交 8，并回溯至同槽的 `seed` 阻塞提交 3。Linux VS Code 前台与静默 MCP 的四组时间图和详细报告一致。回归覆盖未核验日志、未观测写入、多次提交及不一致的波形回调。
- [x] 在真实 VCS 会话暂停于 tick 0 时，VS Code 的 Trace Live Signal、前台与静默 MCP 均核对 `early` 的操作数与 `late` 的上游提交。在线图与离线回放逐项一致，前台与静默分页报告仅会话 ID 不同。改动日志中 `late` 的操作数后，分页 MCP 返回 `eventSequenceDiffers`，只保留独立核验的 `seed` 提交。Chromium 渲染两张合并图。恢复仿真至自然退出后，两端记录均逐字节匹配离线记录。
- [x] 修改版 VIDE 将可求值的 RTL package 参数与声明交给 Driver、Load 和时间图。OpenTitan MAC FSDB 的 `x28 @ 2051001 ps` 首批 64 段新增 120 个参数节点，`waveformMissing` 从 1,533 条降到 43 条。前台与静默 MCP 的分页、Mermaid 和详细报告一致。图中核对 `VEC_MODE16=10` 和 `OPCODE_AMO=0101111` 的证据边及声明行。VIDE 回归覆盖限定名、类型位宽、无法求值及可覆盖的模块参数。
- [x] 通过独立 KDB 核对五个实例参数的展开值和声明位置。OpenTitan MAC FSDB 的同一根信号续查 64 段后，`waveformMissing` 从 43 条降到 0，合并图保留 7 个实际使用的实例参数节点及 431 个待查入口。前台和静默 MCP 的分页、Mermaid 与报告逐项一致。Chromium 渲染 `COREV_PULP` 和 `P_WMACC` 的证据边。用 Verdi NPI 查询 `decoder_i.alu_en @ 2023000 ps` 时，缺少值的参数保留为 `instanceParameterValueUnavailable`，并附带声明定位。
- [x] Verdi NPI 桥接读取实例参数的实际展开值。OpenTitan MAC KDB 的五个参数值和声明位置均与独立读取器一致。VCS 测试工程验证两个实例的不同覆盖值、有符号位串、68 位和 X/Z，实数及字符串仅返回声明定位。Verdi 路径用真实 OpenTitan MAC FSDB 重跑 64 段，保留 7 个已使用的参数节点和 554 个待查入口，前台与静默 MCP 的分页、Mermaid 和 Markdown 逐项一致。
- [x] Verdi FSDB SDK 读取窗口前的采样时保留 seek 返回的真实变化时刻。OpenTitan MAC FSDB 从 `x28 @ 2051001 ps` 续查 64 段，未接合缺口从 21 条降到 0。报告包含 `rst_n @ 1911000 ps` 及 `apu_valid`、`shift_left` 的 tick 0 初始采样。前台和静默 MCP 的节点、边、前沿、53 页 Mermaid 和详细报告均与独立读取器一致。真实 VCS FSDB 回归核对窗口前种子、恰在窗口起点的变化及跨窗口查询。
- [x] 续查按实际生效的历史起点去重。OpenTitan MAC FSDB 的 `x28 @ 2051001 ps` 首批 64 段的待查请求从 431 个降到 419 个，已接回的缺口从 209 条增至 212 条。经 `wave_trace_resume` 再查询 8 段后，时间图有 2,182 个节点、8,185 条边和 681 条已接回缺口，新展开路径后尚有 423 个待查入口。Linux VS Code 1.124.2 前台与静默 MCP 的全部分页、Mermaid 和报告逐项一致。单元回归覆盖跨批次共享、显式历史边界和同 tick 的不同变化序号。
- [x] MCP 允许从同一个图游标按需生成 Mermaid 和 Markdown。OpenTitan MAC FSDB 首批 64 段和恢复至 72 段后，前台与静默 MCP 按需读取的全部分页与预先生成的结果逐项一致。Verilator FST 宿主测试验证无续查游标的静态 Driver 和时间图仍可生成两种输出。
- [x] 同一 OpenTitan MAC FSDB 用静默 MCP 连续查询十批，共 640 段。时间图有 10,820 个节点、55,901 条边和 9,138 处已接回缺口，仍有 728 个待查入口。两条失败请求来自隔离 VIDE 使用的构建清单未纳入 KDB 指向的生成 testbench，涉及 `clk_i @ 2051000 ps` 和 `core_rst_ni @ 0 ps`。
- [x] 从原仿真的 `vcs_rebuild` 修正编译根后，原 OpenTitan MAC FSDB 续查至 192 段，两条生成 testbench 查询均恢复，失败数为 0，仍有 635 个待查入口。用同一个 VCS 可执行文件通过 `record-trace-run.mjs --vcs-kdb` 生成新 FSDB 和匹配清单。VS Code 前台与静默 MCP 的 Driver、Load、时钟与复位时间图和详细报告一致，四张图均已在 Chromium 渲染。清单保留 53 个已记录的编译根哈希，生成文件和未记录的 include 继续标为 `unverified`。Node 通过 108 项、跳过 67 项，覆盖运行中生成源码变化时拒绝写入清单。
- [x] 用修正的构建清单重跑 OpenTitan MAC FSDB 的 640 段。查询失败和未接合缺口均为 0。累计接回 9,140 处，时间图有 10,835 个节点、55,917 条边和 730 个待查入口。逐条核对确认 42,666 条初始求值顺序缺口与 450 条触发边沿缺口均在 tick 0。合并图导出 324 页 Mermaid，Chromium 已渲染首页。
- [x] 在 OpenTitan MAC 的 ALU 用 VCS 阻塞赋值探针记录固定 packed 位段的 RHS 操作数。在同一次 FSDB 和执行日志的回放中，`adder_in_a[1]` 的 tick 0 初值关联求值 37 和提交 38，`adder_in_b[1]` 关联求值 87 和提交 88。同次仿真能看到更早的 `X` 操作数和后来的已知值。两条局部图的初始求值顺序缺口分别由 12 和 14 降至 0，前台与静默 MCP 的图和报告一致。原始与插桩 FSDB 的四路 ALU 信号共 44 个样本逐项一致，仿真均报告 `x28=480`。Chromium 渲染两张图。Node 109 项通过、67 项跳过。
- [x] OpenTitan MAC 的整总线启动回放将 `adder_in_a[35:0]` 和 `adder_in_b[35:0]` 各自的 32 位关联到四次实际阻塞提交，各保留 4 位待核实。用同次 VCS FSDB 和执行记录由 `x28 @ 2051001 ps` 自动续查五批共 320 段，两条总线和记录的提交均由根图可达。合并图有 7,896 个节点、24,908 条边和 670 个待查入口，链路其余部分保留波形候选证据。Linux VS Code 前台和静默 MCP 的合并图分页逐项一致，完整报告含 169 页合并 Mermaid。Chromium 渲染了从 `x28` 到八次提交的局部图。整总线局部查询的两端图及报告一致。
- [x] 通过 MCP `wave_trace_graph_path` 从同一 `x28` 时间快照提取两条 13 边的最短路径。路径合计 16 个时间节点并保留 8 次 VCS 提交。Linux VS Code 前台与静默 MCP 的路径、证据分页、Mermaid 和 Markdown 一致。Chromium 渲染输出。覆盖环路、不可达节点和多宿主 IPC 路由。Node 110 项通过、67 项跳过。
- [x] 同一工具可用 `mode: "all"` 导出已保存图中通往追踪根的全部分支。OpenTitan MAC 的 `x28` 时间图从两条 ALU 总线提取 198 个节点、1,216 条候选边和 311 个已接合缺口，保留 8 次 VCS 提交。用原图的正反可达性独立重算边集合。前台、静默 MCP 的证据分页、Mermaid 和 Markdown 完全一致，Chromium 渲染全部 4 页。原图仍有 670 个待查入口。回归覆盖多个根、反馈、不可达支路和同一缺口的双接点。
- [x] 同一构建清单的单个 MCP 批次复用相同信号、方向和预算的 RTL 查询。OpenTitan 三批共 192 段实测复用 37 次，前台与静默 MCP 的节点、边、缺口和源码分页，与缓存前的静默结果逐项一致。Node 108 项通过、67 项跳过。
- [x] 用真实 VCS VCD 验证单一无延迟连续驱动的组合输入归因。直连和反相排除了无法产生输出的旧值，显式延迟、net 声明延迟和多驱动保留候选。五张时间图在前台和静默 MCP 一致。
- [x] 验证 VCS 同槽三次重叠 modport 求值。VCD、恢复槽内变化后的 FSDB、在线 MCP 及 VS Code 报告对五次物理值变化返回相同的求值序号。回归覆盖缺失回调时保留兼容组件。
- [ ] 复核不同调度器、复杂左值与合并更新中的实际物理提交。VCS 同范围 NBA 在观测前合并时保留未观测。支持唯一可核对的 modport 延后传播。
  - [x] 复验 8 项开放的 RTL Trace 验收，按非跨平台的 7 项更新实现和验证记录。记录包含真实 VCS 和 Verilator 的跨文件引用、虚接口、KDB 端口表达式、宏插桩、外部事件、延后物理回调和单次 `x28` 查询。 [逐项结果](RTL_TRACE_AUDIT.md#2026-11-23-非跨平台修复)
  - [x] 用同一份 RTL 比较同槽三次写入 `q[2:1]`。VCS T-2022.06-SP2 在 2 ns 和 4 ns 分别观测到最终提交 11 和 20，两槽各保留两条未观测结果，位级时间图保留 `incomplete`。Xcelium 23.09-s013 的 VCD 与 VPI 在两槽各保留三次总线变化，4 ns 的 `q[2]` 可按 `changeOrder` 定位回调 9 和 11，写入来源仍为候选。Linux VS Code 前台与静默 MCP 的六份分页图、Mermaid 和报告一致，在线报告仅需归一化会话 ID。VCS 在线与离线原始执行记录逐字节一致，Chromium 渲染六张图。 [复现步骤](test/fixtures/trace/README.md#same-range-nba-writes-in-vcs-and-xcelium)
  - [x] VCS T-2022.06-SP2 同步重叠 modport 样本在 3 ns 取得四次物理提交。VCD、FSDB 及在线暂停回放对提交 13、15、22、23 的归因一致。前台和静默 MCP 设置的提交断点均命中 23，图与报告一致，VS Code 界面报告保留四条提交。延后传播及 4 ns 两组件同时兼容的反例继续报告 `assignment-unobserved`。Node 回归 144 项通过、58 项跳过。
  - [x] VCS 混合 NBA 样本分别核对动态位段、固定范围和整信号的提交。`mixed[1] @ 2 ns` 两次变化分别关联提交 15、17，回溯至 `a[0]` 和 `b[1]`。4 ns 的整信号提交 28 保留实际写入。前台与静默 MCP 共 14 份分页结果一致，报告对比归一化会话 ID 和本地 VIDE revision。插桩前后 `q` 和 `mixed` 的槽末值一致，在线和离线原始执行记录逐字节一致。Chromium 渲染 8 张时间图。
  - [x] 固定重叠位段在 VCS T-2022.06-SP2 分别核实提交。2 ns 的 `q[2:1]`、`q[1:0]`、`q[3]` 分别对应提交 8、10、12。在线和离线 MCP 可按 `changeOrder` 将 `q[1]` 的两次变化追到 `a[0]` 和 `b[1]`，前台与静默宿主的图和报告一致，比较时归一化会话 ID。在线回调和提交序列共同恢复中间变化。插桩前后槽末值一致。新旧重叠记录及原有整信号合并样本通过回归，Node 124 项通过、68 项跳过。
  - [x] VCS 部分越界的 NBA 现在可核实实际写入的位。真实 VCD/KDB 覆盖升序和降序总线的两端。2 ns 的四次同值提交可核实，4 ns 的提交 14、16、18、20 均回溯至 `d[0] @ 3 ns`。执行记录保留完整 RHS、尝试范围及实际写入范围。前台与静默 MCP 的图和报告在归一化会话 ID 后一致。在线和离线执行记录逐字节一致，四路 VCD 信号在插桩前后逐项一致。回归拒绝与求值不符的提交值，Node 124 项通过、68 项跳过。
  - [x] VCS 动态 NBA 无可写目标时记录 `assignment-no-target`。真实 VCD/KDB 分别验证完全越界和 X 下标，在同槽保留 `q[0] @ 2 ns` 的提交 6 及 `q[1] @ 4 ns` 的提交 13，并回溯到 `first @ 1 ns` 和 `second @ 3 ns`。前台与静默 MCP 的在线和离线结果按实际 RTL 位置核对一致，报告仅需归一化在线会话 ID。插桩前后 `q` 的 VCD 变化和在线、离线原始执行记录分别一致。Chromium 渲染四张图。Node 122 项通过、69 项跳过。
  - [x] 真实 VCS 捕获升序 `[7:8]` 和降序 `[0:-1]` 的越界目标及完整 RHS。MCP 和执行图标明相应求值与未观测结果。位级回归核对缺口只影响重叠位，在线和离线原始记录一致。
- [x] 复跑 Linux 的 Tcl、VCD 读取与 MCP 传输冒烟，并用 Wine 6 的 Windows x64 Node 核对新版 MCP 命名管道。
- [x] 使用 Linux x64 的实际 VSIX 安装 Wave Workbench 0.9.23 和修改版 VIDE 1.3.0，验证 VCD 与 FST 的静态追踪、时间图、报告分页及源码跳转。解包目录中的静默 MCP 通过打开 VCD、截取精确事件及 Tcl 查询的冒烟测试。
- [x] GitHub 在 `8707800` 复验 Tcl 版本清单修复，Windows x64 和 arm64 均完成原生 VSIX 打包及静默波形与 Tcl 冒烟。Linux、macOS 的 x64 与 arm64 通过完整打包工作流。
- [x] 将 MCP 冒烟脚本的 Windows 注册目录改用生产目录函数。Linux 和 Wine 下的 Windows x64 Node 均通过注册、路由、取消与退出清理测试。
- [x] 用真实 VCS FSDB 在 Linux VS Code 验证独立时间图缺口预算。只保留 12 条根缺口时，全部用于保留不同的上游入口。增加预算后恢复 3 条缺口记录，并清除 `gapBudget`。用 Verilator FST 和执行日志复验在线与离线 MCP。
- [x] 用同次 OpenTitan MAC FSDB 与执行记录，从 `x28` 核对合并时间图中的固件来源。MCP 分页后仍可沿证据边找到 `0x9062be2b` 的 task 入参、成员写入和文件偏移 16–19。Mermaid、报告、原理图与 Trace Explorer 回归覆盖相应的证据和源码位置。
- [x] 用实际 Verilator 流水线验证在线会话停止、替换和自然退出。VS Code、前台与静默 MCP 可追查同一会话的保留快照，旧会话替换后仅可读取已生成的分页图。真实 Verilator 与 VCS 在线回归 11 项全部通过。
- [x] 用真实 Verilator VCD 从 `TOP.chain_tb.q @ 5` 续查五段。MCP 分页节点带有 `TOP.chain_tb.stimulus` 的波形路径和声明。在 Linux VS Code 的同一追踪原理图使用源码和波形按钮核对两项操作。验收用隔离测试钩子选择大型图中视口外的节点。
- [x] 用真实 OpenTitan MAC FSDB 核对同一时间图分别一次续查 6 段与分批续查 2、1、3 段。合并节点、边、缺口、源码、待查入口和 Mermaid 逐项相同。两份详细报告排除各次独立编译的 VIDE revision 后一致。
- [x] 用真实 OpenTitan MAC FSDB 核对合并时间图的赋值来源。前台 VS Code 与静默 MCP 的 27 页 Mermaid 和详细报告逐字节一致。图中 8,537 组边与赋值编号关联可对应 440 条实例、文件和源码行列。Chromium 按默认 Mermaid 限制渲染全部页面并逐页核对引用。样本仍有 102 个待查入口。
- [x] 用带执行记录的真实 OpenTitan FSDB 核对 `u_imem.mem[36] @ 931000 ps`。前台与静默 MCP 的整字证据章节逐字一致，四次字节提交均映射到 `cv32e40p_dsp_mem.sv` 第 116–119 行。Chromium 渲染的 Mermaid 保留四个提交及赋值编号。回归覆盖两段共同观测时的位段证据及 Trace Explorer、原理图源码定位。
- [x] 修复静默 MCP 打开波形时忽略工作区 `waveWorkbench.fsdbBackend`。对同一 OpenTitan 整字样本，前台和静默 MCP 默认均使用配置的独立 Reader 和 KDB，续查一段得到 157 个时间节点、355 条边和 56 个待查入口，完整报告逐字节一致。回归覆盖显式后端覆盖和 Tcl `wvOpenFile`。
- [x] 同时请求 Mermaid 和详细报告时，分页工具复用同一次合并图导出。用同一 OpenTitan FSDB 验证静态 Driver 与时间图，前台和静默 MCP 的分页节点、边、前沿、Mermaid 和报告一致。时间图从首批一段恢复后累计三段，得到 206 个节点和 468 条边，剩余 62 个入口。对比独立编译的报告时归一化 VIDE revision。
- [x] 显式 filelist 的 MCP 批次复用一份隔离 VIDE 工程，批次结束释放进程。从同一 OpenTitan FSDB 的 `x28` 续查六段时，静默 MCP 的实测进程启动次数从 7 降到 1，耗时从 27.4 秒降到 10.8 秒。前台与静默 MCP 核对同一查询、分批恢复和图表。对比时按信号路径核对局部编号。真实 VCS 样本的嵌套 filelist 在续查中变化时返回 `contextChanged`。
- [x] 用 OpenTitan FSDB 的 `x28 @ 2051001 ps` 核对 `followAllContinuations` 的 64 段请求上限和后续恢复。前台、静默 MCP 续至 72 段的报告与前沿均逐字节一致，仍有 328 个待查入口和 `gapBudget`。真实 VS Code 侧栏将首批的 36,614 条未接合缺口分为 287 页，测试逐项核对全部页面并操作展开首页。
- [x] MCP 和详细报告汇总时间图缺口的原因及状态。OpenTitan `x28` 续查至 80 段，两端均得到 243 条已接合缺口、1,479 条待查缺口和 49,812 条未解决缺口。逐条重算分页统计。详细报告与 322 个去重后的待查入口逐字节一致。
- [x] 细分时间图 `unmapped` 缺口的波形绑定问题。OpenTitan `x28` 续查至 80 段，前台和静默 MCP 均报告 41,534 条未找到匹配波形，另有 1 条为重复路径。原生 FSDB 查询确认 `u_core.a_data[31:0]` 有三个不同的波形对象 ID。回归覆盖设计对象、源码位置和声明不匹配等分支。
- [x] 修改版 VIDE 提供可核对的 RTL 枚举字面量。OpenTitan `x28 @ 2051001 ps` 续查六段后，前台和静默 MCP 均从根追到两个 `ALU_AND=0010101` 常量节点，定位到 `cv32e40p_pkg.sv` 第 94 行。报告逐字节一致，Chromium 渲染包含该常量的图页。仍有 45 个待查入口。
- [x] 用同一次 VCS 仿真的 FSDB 和 VCD 核对隐式枚举递增。前台和静默 MCP 的 Driver、Load 和八次时间查询的核对结果一致。有符号值从 `NEG_BASE=-2` 递增到 `NEG_NEXT=-1` 和 `ZERO=0`，时间图保留声明位置，详细报告逐字节一致且图页可在 Chromium 渲染。Rust 回归覆盖 68 位补码和溢出。
- [x] VCS 的 FSDB、VCD 和 KDB 验证了由同宽整数表达式初始化的枚举。前台与静默 MCP 的 Driver、Load 和时间查询一致，Driver 和时间详细报告逐字节一致，两种图均已用 Chromium 渲染。Rust 回归覆盖混合位宽和暂未支持的除法，后续隐式项从下一个可确认值恢复。
- [x] 用 VCS 仿真核对初始化表达式中的导入包参数、带包名的 `localparam` 和前置枚举项。两种波形格式的 Driver、Load 和时间路径在前台及静默 MCP 一致。时间详细报告仅 VIDE revision 不同。Rust 回归确认实例可覆盖参数仍保留为未知。
- [x] 用 VCS 的 FSDB 和 VCD 核对混合位宽枚举及隐式递增。前台与静默 MCP 均从 `direct_q @ 5 ps` 追到 `DIRECT_MIX=00010011`。同样的嵌套混合符号表达式在 VCS 为 2，在 Verilator 为 18。追踪保留其声明和波形根值，并将常量编码留作缺口。
- [x] 用 VCS 的 FSDB、VCD 和 KDB 核对字面量枚举范围，覆盖计数、升序与降序下标。前台与静默 MCP 的 Driver、Load 和 12 条时间查询一致。各生成项有独立身份，并指向共享的 RTL 声明。
- [x] VCS 的 FSDB 和 VCD 复验无法确认的枚举编码。前台与静默 MCP 均返回 `enumValueUnavailable`，保留根波形值和枚举声明，详细报告忽略 VIDE revision 后一致。Mermaid 图已用 Chromium 渲染。
- [ ] 核对 macOS 和 Windows 的 VS Code 桌面 Trace。原生 Windows x64 与 arm64 的 MCP 命名管道注册已复验通过。 [平台矩阵](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/45012295235)
- [x] 逐项核对 454 条 RTL Trace 清单中的 31 条开放项。核查表记录现有证据、验收状态和缺口，覆盖 Phase 0–7，并附本轮仿真回归、Linux 桌面实测和性能复测。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 复验并通过 9 项 Trace 验收，覆盖隔离编译配置、Driver/Load、递归、图与报告。修复 Verdi NPI 切片别名的物理总线范围、Verilator 展开参数读取和解码器实例标识。Linux VSIX、当前 Windows x64 Node 在 Wine 下的 MCP 命名管道，以及三个真实双 hart VCS 回放用例均通过。 [修复与复验](RTL_TRACE_AUDIT.md#修复与复验)
- [x] VCS KDB 上的静态和时间图已能绑定普通向下层次引用。复验子实例端口、局部网线、双实例引用隔离、常量索引 generate 和从 RHS 追踪的写入目标。Linux VS Code 与静默 MCP 的 `q_pair` 图一致。 [复现夹具](test/fixtures/trace/README.md#vcs-hierarchical-reads)
- [x] 用 VCS 跨文件夹具从子实例反向查找父层的层次读写。独立 MCP 核对同名实例、generate 元素及 Load 的继续追踪。Linux VS Code 扩展宿主核对 Driver、Load 和父层赋值源码跳转。 [复现夹具](test/fixtures/trace/README.md#vcs-hierarchical-reads)
- [x] 用 VCS KDB 与 VCD 复验子实例中以父模块类型名限定的向上读写。两个相同父模块的读写分别绑定各自实例，并在不同 tick 核对读取时间图。 [复现夹具](test/fixtures/trace/README.md#vcs-upward-references)
- [x] 从父层信号反查子层向上读写。VCS 跨文件夹具核对两个父实例分别查到各自叶实例。同文件向下引用夹具核对兄弟实例的引用点不会造成误报。 [复现夹具](test/fixtures/trace/README.md#vcs-upward-references)
- [x] 用 VCS 验证 `lane[SELECT]` 在两个实例中分别选中 `lane[0]` 和 `lane[1]`，反查 Load 只命中被选元素，读取时间图分别核对 2 ns 和 4 ns。 [复现夹具](test/fixtures/trace/README.md#vcs-parameterized-xmr)
- [x] 复验 Trace 版本契约，VCS 与 Verilator 的新旧实时快照生产端与读取端通过 8 组交叉验证。回归覆盖不支持的版本、能力缺失、时基不匹配及无效时基。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 复验真实双 hart 仲裁、并发自动 task 回放和 Verilator 单线程 NBA 探针。修复动态 Verilator 输出位段及迟到的 Trace 响应。实际仿真、MCP 与 Linux 桌面的证据已写回。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 用 VCS 核对 Driver/Load、异步复位、同过程 NBA 覆盖与保持，并修复虚接口成员写入误指向 handle 变量。OpenTitan RV32A 的 189 个编译根也通过增量 Trace 与 Definition、References、Rename 实测。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 在静默 MCP 核对真实 VCD、FST 及两种 FSDB 后端的图分页、取消、关闭和重启，关闭后旧续查失效，同一进程保留已生成的快照。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 修复数组字读口的单个位误用整字比较。在真实 OpenTitan FSDB 核对 `cpu_rdata_o[5]` 到 `mem[36][5]` 的来源及同槽歧义。整图的剩余缺口记在核查表。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 修复整字段的执行日志与位读取的匹配。OpenTitan 从解码器指令输入发起一次 MCP 查询，连到实际取指、IMEM 四次提交及文件偏移 16–19。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 复跑 Xcelium SHM 和 Vivado WDB 的 Trace 生命周期。修复普通 MCP 续查漏核对设计索引更新的问题。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 修复长 `case` 条件缺失。真实 CV32E40P FSDB 的 ALU 在操作码 `0x18` 下只保留实际匹配的 case 分支，直接上游边从 84 条降到 18 条。VIDE 增加 48 标签回归。 [全量核查](RTL_TRACE_AUDIT.md)
- [x] 修复跨文件 Load 从中间信号展开时漏掉完整层次路径，以及头文件宏生成路径时的声明查询和反向索引问题。真实 VCS 核对两个同名实例和 2 ns 的时间图。 [复现夹具](test/fixtures/trace/README.md#vcs-load-through-an-intermediate-cross-file-reference)

## 模拟波形与混合信号解码

- [x] 从同一次 VCS 仿真生成实数 VCD 和 FSDB，再转换成 FST。四条读取路径均能列出实数变量并读出数字对照信号，当前实数查询返回不支持。
- [x] 用同源 VCS 实测 VCD、FST 和 Verdi SDK FSDB 的四个实数样点。Node 同时核对数字与实数查询和 LuaJIT/V8 混合采样事务。
- [x] 浏览器验证实数与数字同屏、A 游标、Tcl 统计及原理图布局与交叉操作消息。桌面 VS Code 同一宿主通过 MCP 核对原理图节点、连线、源码与实数裁剪。
- [ ] 对照源文件核对各格式的实数初始值、负数、指数写法、同 tick、缺样、非均匀时间和单位。覆盖同名但不同类型的信号及数字回归。
- [ ] 在真实 VS Code 验证数字与实数同屏、游标、区间测量、尖峰保留、工程恢复及 PNG、CSV、JSON、MCP/Tcl 结果一致。
- [ ] 对照 Builtin、LuaJIT 和 V8 的阈值、滞回、ADC 采样结果。检查缺样、插值、跨批次与随机窗口边界。
- [ ] 使用真实 RNM、AMS 或 SPICE 产物核对原理图联动、连续时间精度和各格式的实际覆盖。实施见 [模拟波形计划](ANALOG_WAVE_PLAN.md)。

- [x] 独立 FSDB 与 VCD 逐点对照两个实数信号和数字信号，使用 testbench 与 Verdi SDK 核对 `shortreal`。回归覆盖窗口初值、截断及超过 32 位的 tick。
- [x] 浏览器核对原理图从选中信号展开上游、返回与刷新 A 游标消息。重复布局时核对节点数量。

## RTL 模块原理图

- [x] 核对 Verilator 展开的实例、generate 层级、真实端口引用、总线切片、常量、未接端口和模块内过程的读写关系。
- [x] 用 OpenTitan 工作区的 CV32E40P 仿真展开树核对顶层和 `dut` 的模块图。在 VS Code 1.124.2 验证进入 `dut`、返回父模块和跳到实例源码。
- [ ] 扩展复杂端口表达式和 SystemVerilog interface/modport，并验证大规模模块的布局和网线定位。
- [x] 用真实 VCS KDB 分别验证独立后端和 Verdi NPI 读取实例数组、端口方向、切片及常量。在 VS Code 1.124.2 从 FSDB 打开 KDB 模块图，确认实例下钻、返回和将总线加入波形。
- [ ] 扩展 KDB 模块内部的行为逻辑、综合网表的模块及器件层视图，以及直接从 RTL 自动生成。
