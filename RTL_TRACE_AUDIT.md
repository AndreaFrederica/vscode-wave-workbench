# RTL Trace 全量待办核查

## 2026-12-31 从一个信号生成采样清单并追到实际变化

在 CV32 APU 重叠发射样例上选中 `cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o`。445000 ps 处，`cv32e40p_decoder.sv` 第 3023 行的连续赋值将输出置 1。第 407 轮的执行记录中，数据输入 `apu_en` 的回调 #1736 先于 `apu_en_o` 的 #1737，右值计算与波形一致。`deassert_we_i` 为 0，报告把它列作控制条件。`orderedContinuousCause` 描述这段局部关系。外部 PLI 仍使整次构建的 `sourceMatch` 为 `unverified`。

使用 Wave Workbench `858e430` 和配套修改版 VIDE `e906df06` 之上的本地工作树。下列轮次在本机的 `opentitan-pre-bus/build/wave-trace-acceptance-20261227/live-x/README.md` 建有索引。命令和样例见 [快速复现](RTL_TRACE_QUICKSTART.md#从上游生成-vcs-采样清单) 及 [VCS 探针用例](test/fixtures/trace/README.md#live-x-sources-and-driver-history)。

### 2026-12-31 修改版 VIDE 重建复验

上次把生成块、嵌套成员和实例参数回归失败归因于 `target/release/vide` 过旧。复查 `src/headless-vide.ts` 的路径选择和两份程序的 SHA-256 后，定位到 SSH 端 VS Code 安装目录中的 `server/vide`。此前指定 `WAVE_WORKBENCH_VIDE_PATH` 会绕过该文件。旧程序摘要以 `3cf5e660` 开头。安装由 VIDE `12fa34af` 构建的 Linux x64 VSIX 后，安装目录与本地 release 程序摘要均为 `d5d4308d57a11bf42ecb73aec85e0bf454e1bfc94eddb34ad95e6c181724edf7`。清除路径覆盖后通过 28 项真实 VCS 用例。另启用 Verilator 宽扇入用例通过 29 项，覆盖命名 generate 启动回调、嵌套成员、空 generate、实例参数、动态内存地址、暂停争用、延时门和位级强制。

### 六平台双包验收

2026-12-31 在 `release.yml` 手动选择 `rtl_trace=true`。Wave Workbench `f181b46` 和配套修改版 VIDE `890c6379` 分别打包，在 Linux、macOS、Windows 的 x64 和 ARM64 原生环境安装 Wave Workbench 0.9.33 与 VIDE 1.3.0。六组桌面均使用 VS Code 1.124.2。逐任务链接和输出摘要收在 `live-x/ui/platforms-52867846032.json`。 [构建与桌面日志](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/52867846032)

六个平台的 VCD、FST 共 12 次查询均从 `TOP.trace_tb.dut.owner_q` 的 tick 5 回到 tick 3 的变化，得到 16 条赋值、34 个时间节点、43 条边和 19 个端点。检查覆盖源码跳转、Driver、Load、前台 MCP 与 Tcl、Mermaid、分页、路径导出及 VCS 采样规划。实际 VCS 在线调试、FSDB 及 KDB 的商业环境证据来自 Linux x64。 [前台和平台验证](#前台和平台验证)

### 复现在线采样范围

第 503 轮在启动快照中核对 3,302 路。431 路在 tick 0 没有值回调，348 路到 445000 ps 仍未改变。探针在注册监视点时记录 `initialValue`，随后按原始序号应用同刻回调。两个时刻的槽末值均与 3,302 路在线快照逐项相同。启动值没有回调序号。执行记录头上限为 64 MiB，单个事件上限为 4 MiB。缺少初值、时间覆盖不足、回调序号断裂、波形摘要变化等情况见 [采样投影测试](test/rtl-recorded-samples.test.js)。

第 507、508 轮定位到被 FSDB 拆行的完整声明。在线图比回放多 37 组信号、时间和值，涉及 `mhpmevent_q`、`index_nodes`、`apu_read_regs` 等。以 VPI 整条声明为单位恢复历史后，第 524 轮的三种模式在前 96 次续查中均得到 2,047 个节点、2,893 条边。`x_watch_members_tb.sv` 在 tick 1 连续改变 `packet` 三次。槽末观察值为 `000100000`，三种时间图均标明 `orderAtTick=3`。旧筛选条件在同一用例中丢失该次序。 [操作步骤](RTL_TRACE_QUICKSTART.md#按在线会话的采样范围离线复查)

### 三模式全图复验

在同一份构建和 VPI 采样范围内，对照暂停中的 VCS、同一会话结合执行记录回放，以及离线打开 FSDB 并指定 `observationSource: "recording"`。第 507 轮的 3,302 路和第 516、539 轮的 3,320 路在旧逻辑下都漏掉 37 个观测点和 354 个不同的关系。使用 `650098d` 的拆分总线历史修复后，第 525 和 527 轮各跑完三种模式。静态续查预算设为零，单独核验可达的时间图。默认 `waveform` 模式还会看到监视集合外的 FSDB 变化。

| 轮次 | 监视数 | 时间续查 | 节点 | 边 | 回调引用 | 其中初值 / 位投影 | 归一化图各节字节数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 525 | 3,302 | 14,622 | 97,501 | 188,040 | 3,116 | 1,581 / 709 | 416,671,046 |
| 527 | 3,320 | 14,662 | 98,071 | 189,815 | 3,175 | 1,606 / 743 | 418,657,077 |

每份图的时间队列剩余和查询失败均为 0。先核实会话 ID 和 `provider`，再去掉本轮会话 ID、来源 `kind` 和回放中 14 处 `restoredFromCallbacks: true` 标记。分别比较元数据和原顺序的 `sections`，每轮的三份内容一致。再逐项核对信号、tick、值、位偏移和回调序号，每份图检查 9 组 MCP / Tcl 入口分页。原始和归一化 SHA-256 见 `live-x/apu/live525/full-comparison.json` 和 `live-x/apu/live527/full-comparison.json`，逐项核对见各自的 `modes-verified.json`。

第 526 轮按静态清单采集 3,310 路，自动补采 `mem[1]`、`mem[36]`、`mem[37]`、`mem[0]`、`mem[35]`、`mem[38]`、`mem[33]`、`mem[34]`、`mem[32]` 及 `irq_sec_i`。第 527 轮使用这份 3,320 路清单，未再请求补采。`apu_en` 与 `apu_en_o` 在 445000 ps 的回调分别为 #9656 和 #9657。回调序号随监视集合改变。

### 拆分总线续查

第 527 轮三种图均保留了 2,191 个无法继续的 `staticBudget` 缺口。VCS 采集的是整条声明，FSDB 可以只存它的子字段。`d37b950` 在确认观测成功、声明位宽一致且存在可解析成员后，允许续查整条声明。重复回调按同一信号、时刻和次序匹配。位选单独检查索引。`x_watch_members_tb.sv` 在深度 1 的 `ready` 查询中产生 4 个续查点，三种模式均接回启动值和 tick 1 的第 1、2、3 次变化。

`x_indexed_members_tb.sv` 使用 `$bits(packet)`、参数化和多维结构体数组、枚举数组。Verdi 与独立读取器分别用原始波形和 VCS 记录核对 tick 0–3 的 45 位值，22 个字段的次序和 X/Z 均匹配。证据见 `live-x/ports/proof-550/549-values.json`。 [复现样本](test/fixtures/trace/README.md#live-x-sources-and-driver-history)

### 启动时的总线续查和全图可达性

第 543 轮从 `apu_en_o @ 445000 ps` 开始，沿输入边、续查接合和历史锚点反向遍历。105,615 个节点中有 3 个无法从根到达。VCS 启动时一条声明在 tick 0 有多次变化。已知的是该信号的局部顺序，跨信号回调序号仍然缺失。续查遗漏 `changeOrder` 后，子查询返回了同刻较早的变化。

Workbench `73fee91` 和 `892d2e5` 分别修复 FSDB 拆分成员和直接绑定总线。只有信号、时间和顺序均与锚点一致的整条声明才沿用该次序。位投影、初始样本和顺序未知的成员保留各自的语义。`x_watch_members_tb.sv` 在 `ready → packet → data[7:0]` 上分别选中第三次启动变化，独立检查时间和值。在线、回放和离线三种查询在 tick 1 都接回 19 条静态深度边界上的关系。

真实 CV32 例中，`apu_write_regs_o` 只需第三次变化，`fmt_outputs` 需要第二、三次，`apu_write_regs` 需要全部三次。两个 FSDB 读取器经 MCP、Tcl 验证了这 12 次选择。第 567 轮在线图的 107,709 个节点全部可达，106,100 个端点的最短路径中最长 67 跳。按信号、位、tick、值、变化次序及回调号对照第 543 轮，仅移除了上述三个孤立观测和终点在它们上的 11 条关系。不同求值处的采样点即使取值相同也单独保留。第 567 轮仅遍历时间关系。证据见 `live-x/apu/parents586/proof.json` 和 `live-x/apu/live567/audit-stream/`。

### 工作区 MCP 和原理图复测

在 `opentitan-pre-bus` 按 `.codex/config.toml` 中的命令启动前台和后台进程。前台使用独立 VS Code 1.151.0 窗口，后台直接运行 `dist/mcp-headless.js`。两端各列出 125 个工具。独立 FSDB 读取器加 KDB 查询 `ready @ 1` 和 `apu_en_o @ 445000`，两端的时间图和输入分页均与 Tcl 相同。9 份响应在归一化进程内游标和输出目录后相同。47 个导出文件中有 45 个逐字节相同，两份 `index.md` 的差异仅为 `wave_trace_resume` 游标。详见 `live-x/ui/mcp599/comparison.json`。升级前已运行的客户端需要重新连接。 [检查步骤](RTL_TRACE_QUICKSTART.md#通过-mcp-导出图和报告)

`be08f28` 在取景、恢复视图或打开鸟瞰图时优先避开选中信号，再选择遮挡节点面积较小的角落。缩放、平移和拖动鸟瞰窗口时保持位置。`892d2e5` 与修改版 VIDE `890c6379` 安装在 Linux x64 上，核对了 1,247 个程序和资源文件。在 Verdi 读取器的实测页面上，`apu_en_o` 的鸟瞰图移到右上角，`ready` 的鸟瞰图保持右下角，两者与目标节点的相交面积均为 0。五项前台追踪调用与 Tcl 相符，重开工作区后 `ready` 保持移动后的 tick 1 和录制采样方式。见 `live-x/ui/slots594`、`slots595`、`refresh596` 和 `installed-593.json`。

### 循环赋值的位依赖与重复续查

将 `apu_en_o` 的两份完整 Load 遍历各 3,054 次续查送入同一归并器。修复前 Verdi 读取器得到 6,920 条赋值，独立读取器得到 6,919 条。差异出现在 `fpnew_opgroup_multifmt_slice.sv` 第 518 行。重复路径耗尽 16,384 的位分析预算，同一赋值在有位表和无位表时形成了两个记录。

按归并后的信号 ID、赋值、索引、守卫、范围和常量复用位表。两份遍历各有 75 次可展开的循环引用，涉及 13 处实例内赋值。其中 6 处的操作数在部分路径上缺少 `[2:0]` 的范围信息，分别核算后共 19 组绑定。完整展开所需预算从按重复路径估算的 29,970 降到实测的 9,527。两次重放各得 4,555 个信号、6,911 条赋值、871 条反馈边和 29 个缺口。原始续查来源仍可从 `sources` 查看。回归另覆盖第九次重复访问、另一个实例、更改参数值和只被守卫引用的常量。`test/trace-fixture.test.js` 通过 113 项，跳过 2 项。

### 插桩 KDB 与原始 RTL

在 Linux x64、VCS T-2022.06-SP2、配套修改版 VIDE `890c6379` 上，按 [VCS 插桩构建步骤](test/fixtures/trace/README.md#vcs-nba-commit-probes) 重建 `clock_tb`。直接绑定插桩构建产生的 `simv.daidir`，在空工作区以 `wave_trace_signal` 读取 VCD 和 `executionLog`。`q` 在 tick 5 回到原始 `vpi_live_tb.sv` 第 8 行，`d` 在 tick 4 回到第 14 行。两者均为 `sourceMatch: matched` 和 `recordedCommit`。测试另覆盖编译输出位于子目录、探针映射被改写和副本指纹不符。

在 CV32 APU 用例中插桩 TB、取指、解码和控制器四个文件。构建清单恢复 59 个编译根、60 份文件，777 个参数、1,681 个变量及 25 条标量端口记录的路径都回到原始工程。3,320 路采样的 `cycles.csv` 和 `dispatch.csv` 与基准逐字节一致，FSDB 通过 `seal-vpi --reference-wave`。本机证据在 `live-x/clock-626/` 和 `live-x/apu/clock615/repro626/`。

独立和 Verdi 两条路径均在 435000 ps 找到 TB 第 27 行对 `idata` 的提交 #11010。445000 ps 时，取指级第 242 行提交的 `instr_rdata_id_o` 是 `0x18c58553`（#11381），第 246 行提交的 PC 为 `0x90`（#11386）。同刻的 `idata` 已经换成下一条 `0x00128293`。解码器第 1040 行对 `apu_en` 的提交是 #11497，`apu_en` 和 `apu_en_o` 的回调为 #11532、#11533。第 3023 行连续赋值的局部判定为 `orderedContinuousCause`。外部 PLI 执行仍使全局 `sourceMatch` 为 `unverified`。

逐条回读 71,345 个事件并检查时间、序号和原始文件指纹。54,296 条值变化、15,552 条语句进入、749 次右值求值和 748 次提交均已计入。每次提交按 `evaluationOrdinal` 对齐实例、过程、语句、目标、写入种类及值，计 642 次非阻塞和 106 次阻塞写入。仿真在 2915000 ps 结束，最后一次 `idata` 求值 #71340 没有提交记录，保留为待定。证据位于 `live-x/apu/clock615/repro626/write-evidence.json` 和 `write-timeline.png`。

本轮 `npm run typecheck`、构建及 Linux 实机回归通过。Node 主套件通过 776 项，跳过 633 项。Playwright 通过 60 项。独立 FSDB 定向套件通过 244 项，跳过 457 项。`test/trace-fixture.test.js` 覆盖长路径分段、跨段赋值号、重复提交、字内贡献位段、超限标记和 Markdown 源码链接。

### 阻塞写入的分支入口

对 `apu_en` 生成映射时，原先第 1040 行的控制输入包括 12 个已解析的 `OPCODE_*` 包常量。连同 4 个其他输入，超过探针的 8 个采样位置。改用静态值读取已解析标签，并在所选分支的第一条 `if` 前保存选择值。动态标签仍在入口采样。回归还覆盖分支内的同名声明及跨过分支末尾的非法位置。

重新插桩后，VCS 在 445000、1045000、1585000、2125000、2675000、2725000 ps 六次将 `apu_en` 写为 1。前五次的选择输入为 `0x18c58553`，最后一次为 `0x00c58753`。每次入口采样和此前最后一次 `instr_rdata_i` 回调一致，低七位均为 `0x53`。逐次检查第 1036 行条件成立，第 1040 行求值、提交均已配对。 [445000 ps 详解](RTL_TRACE_QUICKSTART.md#核对解码器选中的分支)

对照第 626 轮，新增 96 条采样语句入口，位于插桩副本第 1035、1036、1040 行，分别增加 18、54、24 条。按时间、实例、信号、值和事件种类核对，54,296 条值变化、749 次求值和 748 次提交顺序及内容一致。新记录共 71,441 条，末次未提交求值编号为 #71436。使用各自的记录序号回查。两条 FSDB 路径均从 KDB 回到原始文件，`sourceMatch` 因外部 PLI 保留 `unverified`。

第 650 轮在同一进程暂停到 445000 ps，以 1,024 次时间续查为上限，分别运行在线、在线附带回放记录和离线记录三种查询。9 组邻接查询和路径首页逐一核对 MCP 与 Tcl，下一个任务结束后重读前一份时间图。三图各有 11,841 个节点、17,160 条边，余下 1,230 个待查点。核验会话标识并去掉来源种类和回调恢复标记后，时间图数据区 23,898,523 字节相同。现场数据在 `live-x/apu/clock648/case/write-evidence.json`、`write-timeline.png` 和 `live-x/apu/live650/partial-comparison.json`。

### 封存参考波形

`233293d` 对 VPI 监视路径批量查找唯一精确匹配，切片、拆分结构体和别名沿用原解析路径。`seal-vpi --reference-wave` 每批预取至多 64 个物理句柄的有序历史，遇到截断回读完整的边界 tick。时隙末值查询和有序事件查询分别匹配预取页。保留两次仿真的逐成员、逐事件检查。

Linux x64、Node 24.14.0、相同 release 读取器及记录，每组 3 次，表中为封存用时中位数。`query` 是两份波形合计的读取请求次数。每个样本新旧封存文件逐字节相同，CV32 两种读取器也一致。调试版在 4,096 路样本上的原始封存用时为 133.999 秒，超过回归用例的 90 秒上限。批量版 3 次中位数为 1.539 秒，原超时下 30 项专项测试通过。

| 样本 | 读取器 | 原用时 | 批量用时 | `query` 原次数 | `query` 批量次数 |
| --- | --- | ---: | ---: | ---: | ---: |
| 4,096 路 | 独立 FSDB | 3.766 s | 0.618 s | 8,192 | 128 |
| CV32 3,320 路 | 独立 FSDB | 12.577 s | 4.178 s | 10,670 | 224 |
| CV32 3,320 路 | Verdi | 18.531 s | 10.612 s | 10,670 | 224 |

### 前台采样与工作区恢复

Linux x64 的 VS Code 1.151.0 中，分别打开 `x_watch_members_tb.ready @ 4` 和 `apu_en_o @ 445000` 的 FSDB 并绑定对应 KDB。前台 MCP 和 `waveTool` 对照 `wave_trace_context`、`wave_trace_signal`、`wave_trace_active_drivers`、`wave_driver_contributors`、`wave_present_trace`。归一化各次生成的查询游标和重复添加信号产生的可见状态后，两个样本的五组回复逐字段一致。3,302 路记录中 `apu_en` 的 #9628 先于 `apu_en_o` 的 #9629。菜单预览展示了打包总线在 tick 1 的第三次变化。证据位于 `live-x/ui/slots531` 和 `live-x/ui/slots532`。

在「结合执行记录追踪 A 游标」中选择 VCS 在线采样并自动续查，`ready` 从 tick 4 的 0 刷新至 tick 1 的 1。关闭整个测试窗口再打开该工作区，复核「已恢复的追踪结果」、`provider.kind=recording`、游标和 JSONL 路径。该轮验证了保存结果的恢复。证据位于 `live-x/ui/refresh534`。类型检查、扩展构建和 29 项真实 VCS 专项回归通过。

### 打包结构体和块内信号的静态清单

对第 478 轮排除的 9 个对象逐一运行 VCS。6 个打包结构体和两个命名 `always_comb` 块内的 `special_res` 向量可以采样。字符串 `image` 无法作为数字信号注册。新探针记录了 108 个打包结构体的实际位宽。用同一源码、实例和行号匹配 KDB 后，旧清单也能从结构体叶字段和块内声明恢复这些宽度。第 519、520 轮分别读取新旧构建记录，8,899 次静态续查均无查询失败，MCP、Tcl 与导出的 3,310 路清单顺序一致，仍有 `unresolvedRelations`。第 526 轮按清单执行并封存 54,279 条值回调、6,685 条语句进入记录。动态索引选择的存储器字需在观察到地址后补采。

### 静态规划和重新采样

在波形工具栏选择「追踪 → 从上游生成 VCS 采样清单…」。MCP 和 Tcl 使用 `wave_trace_signal`、`mode: "static"`、`includeLoads: false` 和 `vcsWatch: {}`。设置 `vcsWatch.signals` 可先保留时钟。生成的 `vcs-signals.json` 可作为 `wave_live_start` 的 `signals`。启动后按变化时刻查询 `mode: "live"`，可用 `wave_present_trace` 打开原理图。

| 核查项 | 实测结果 |
| --- | --- |
| 静态 Driver | 第 478 轮后台完成 8,899 次续查，覆盖 4,562 个信号、25,393 个赋值点。保留 `cv32_apu_overlap_tb.clk` 后新增 3,301 路。跳过 1,218 个常量、33 个局部量或仅有声明的节点、9 个路径或宽度不支持的节点。导出的 3,302 路与第 466 轮注册顺序逐项相同。 |
| 大扇入 | `csr_rdata_int` 的一条赋值耗尽局部信号预算，原菜单导出遗漏 6 路，续查返回 `noProgress`。改为后台和 `vcsWatch` 的静态部分每段默认允许 4,096 个信号及 4,096 个赋值。用 Verilator 生成的 300 输入归约复核，默认找回全部输入和输出。显式限制为 65 时保留 `noProgress` 和 `complete: false`。 |
| 前台导出 | 第 486 轮在 Linux VS Code 从同一信号生成 3,302 路，与第 478 轮 MCP、Tcl 清单的集合相同。菜单采用上游遍历顺序，MCP 测试预留时钟为首项。第 493 轮直接使用菜单清单，VCS 采到 54,217 次值变化和 6,685 次赋值入口。 |
| 启动回调 | `x_block_callbacks_tb.sv` 在模块和 `gen_regs` 块内声明同名信号并赋相反的值。测试核对在线、在线附回放、离线附记录的过程赋值与输入回调。第 490 轮以 197 路 CV32 样本复核，在线和在线附回放的 3,652 个节点事件元组逐项相同，4,787 条边逐条相同。共 249 个回调引用，其中启动采样 182 个，均可回查原始记录。 |
| 3,302 路三模式 | 第 484 轮的在线、记录回放和 FSDB 离线任务均完成，时间图分别为 97,501/98,555/123,553 个节点和 188,040/194,239/337,494 条边。三个任务的目标值与主要回调均能复核，但全图并非逐节点相同。回放相对在线多出初始记录和静态候选，离线还包含未被 VCS 记录的 FSDB 变化。该差异已保留在 `live484/modes-verified.json` 和 `live484/replay-differences.json`，不能把大图三模式宣称为字节级等价。 |
| 监视顺序与断点 | `x_watch_limit_tb.sv` 注册 4,096 路。序号 64 的条件命中，序号 4,095 的变化断点暂停，拒绝第 4,097 路。旧探针仍按返回的容量规划。 |
| 打包结构 | 修改版 VIDE 递归展开嵌套打包结构体及其定长数组，使用声明作用域求解界限。`x_watch_members_tb.sv` 实测 9 位 `packet`。独立 Linux VS Code 中，选 `ready` 从菜单取得 `ready`、`data`、`fault`、`packet`，MCP、Tcl 和文件顺序相同。按此清单启动并运行到结束，追到 tick 1，打开时间原理图。仅改变 `packet.lanes[0].payload` 后，参考核验拒绝封存并指出具体成员。 |
| 完整声明与 FSDB 成员 | 第 466、484 轮各注册 3,302 路。Verdi SDK 和独立 FSDB 找到相同的 100 个拆分声明、1,304 个成员、4,443 位。两种读取器逐成员核验参考波形，分别得到字节一致的封存文件。每轮 54,217 条值回调、6,685 条语句进入记录。第 466 轮使用旧掩码长度，第 484 轮使用新版探针显式宽度。 |

`apu/plan478/proof.json` 记录 MCP 与 Tcl 比较。`apu/watch-check/proof.json` 和 `members.json` 记录两版探针及字段宽度。`ui/watch485` 保存菜单、预览、图表和会话输出。接入真实设计时先看 `upstream.continuation.stopReasons`，再看 `vcsWatchPlan.omitted`。前者反映追踪阶段的覆盖，后者只统计超出采样容量的候选。

### 自动遍历和时间图校验

第 407 轮关联 FSDB、KDB 和执行记录。`wave_trace_signal` 完成时间 25,378 次、Driver 8,899 次、Load 3,054 次续查。三条队列均已耗尽，查询失败数为 0。总用时 4,949.013 秒。时间图含 153,694 个节点、519,711 条边和 11,461 条反馈边。共核查 150,746 条端点路径、4,201,790 跳，最长 69 跳。核对 8,033 页 Markdown 的 8,626,189 个链接，文件或锚点缺失数为 0。入口位于 `reports/auto/apuparam/wave-trace-IXUaeG/index.md`，首张原因图位于 `live-x/apu/407p/charts/causes-1.png`。

覆盖为 `partial`。时间图 513,705 处中接回 389,338 处。余下 124,367 处全部位于 tick 0，其中 93,488 处在窗口内无变化，16,628 处初值顺序待证，14,012 处触发待证，239 处未映射。另有 Driver 83 处、Load 29 处静态缺口。对未采集的 `temp_status` 和 `special_res`，保留写入点、条件与可观测输入。两条 FSDB 路径核对 FPnew 四个运算组的 40 个状态位用例。转换单元再核对 8 例、72 个输入位，另查两次未激活分支。对应 `ports/fpnew410`、`ports/special432`。

### 大图耗时对照

第 466、484 轮分别用旧版和带位宽的 VPI 记录同一批 3,302 路信号，在线时间图完整展开 14,622 次，耗时分别为 4,178.34、1,295.21 秒。归一化会话 ID 后，时间图各节摘要一致，包含 97,501 个节点、188,040 条边。3,116 处回调引用中有 709 处位投影，逐个核对时间、路径和值。两轮对照包括多个代码改动及主机负载差异。`apu/live466/sections-stream.json` 和 `apu/live484/sections-stream.json` 保存各节摘要。

第 484 轮的三模式全图比较采用事件值、回调序号和关系集合分别核对。在线与回放共有 17,010 个节点值，在线与离线共有 16,756 个节点值。在线、回放的 1,558 个局部关系仍逐条相同，完整 3,302 路图存在额外初值和 FSDB-only 变化。采用同一监视集合后于第 525、527 轮复验。 [三模式全图复验](#三模式全图复验)

固定 CV32 `apu_en_o @ 445000`、Linux x64、Node 24.14.0 和相同的 VIDE 构建。每组运行三次，计时包含导出，取中位数。`apu/report-perf.json` 和 `apu/live-perf.json` 保留各轮数据、环境和归一化摘要。

| 工作量 | 改动前 | 改动后 | 一致性 |
| --- | ---: | ---: | --- |
| 离线，每方向 256 次续查 | 75.606 秒 | 67.400 秒 | 缓存报告源码链接后，去除输出路径和本次游标差异，371 个 Markdown 和 Mermaid 文件摘要逐项相同。Node CPU 时间由 70.24 降至 60.78 秒。 |
| 在线，3,302 路，512 次时间续查 | 145.33 秒 | 55.26 秒 | 已封存块缓存后为 63.35 秒，进一步把同一时间窗的多信号比对合成一次扫描后为 55.26 秒。三组均得到 6,323 个节点，去除会话编号和运行目录后时间图各节内容相同。 |
| 执行记录窗口，3,302 路，256 次续查 | 53.29 秒（回放）、53.56 秒（离线） | 34.31 秒（回放）、37.08 秒（离线） | 新增已核验前缀索引。128 个递减时间窗的批量结果 SHA-256 相同，事件数均为 6,262。回放图 4,090 节，离线图 4,740 节，图节摘要和邻接分页保持一致。 |

执行记录前缀只缓存通过顺序、头信息、波形哈希和完整性核对的连续片段。查询仍重新解析返回事件并重新解析源码身份，文件指纹变化、日志尾部缺失、事件序号断裂和波形哈希不匹配都会舍弃索引。`test/rtl-execution.test.js` 覆盖冷读、进程外缓存、损坏缓存、修改记录和重复目标。

在 CV32 加入写入探针后，3,320 路监视和写入覆盖共用一个 JSONL。`readExecutionEvidenceBatch` 以前在每次续查时扫描到请求时间。现在按信号和实例为同时包含求值、覆盖和提交的已验证前缀建立索引，每次查询重新核对本次写入配对、源码和覆盖。跨实例接口访问或绑定仍走完整扫描。`test/rtl-recorded-samples.test.js` 验证窗口前求值与窗口内提交、挂起写入、切换信号、修改返回结果以及重写日志后的配对错误。

固定 `apu_en_o @ 445000 ps`，启用 Node CPU 采样，限制为 1,024 次时间续查，静态续查预算为 0。第 634 和 635 轮从 160.29 秒降到 64.31 秒，含 Markdown 和 Mermaid 导出。314 个文件中 313 个逐字节相同，`index.md` 分别替换本次返回的三个续查游标后也一致。采样中 `readExecutionEvidenceBatch` 自身耗时从 34.70 秒降到 0.95 秒。该工作量的时间图包含 11,142 个节点和 16,101 条边，仍有 1,216 个待续查点。原始数据见 `live-x/apu/live635/performance.json`。

补跑四次，分别核对输出并合并同配置计时。旧版三次为 160.29、160.36、156.81 秒，新版三次为 64.31、64.31、60.27 秒，中位数相差 2.49 倍。第 642 轮同样的查询增加路径写入摘要，首条 24 跳路径命中第 27、242、1040 行三次提交。核查时按 `recordedWrites` 的序号回查对应的 `measured.jsonl`，边的等级仍取自 `steps`。 [回查步骤](RTL_TRACE_QUICKSTART.md#核对路径上的实际写入)

使用相同插桩记录跑完三方向续查。第 628 轮和启用记录前缀索引的第 636 轮，Verdi 读取路径用时分别为 3,096.35 和 1,843.23 秒，采样到的 MCP 进程峰值 RSS 为 2,833 和 2,748 MiB，7,479 个文件逐字节一致。每种配置各跑一次，计时包含后台查询和完整导出。第 630 轮在同一进程运行在线和回放时间图，再与第 636 轮的离线时间图核对，忽略核验过的会话与来源标记后 471,720,850 字节相同。两次在线任务的静态续查预算均为 0。

第 644、645 轮使用 `7695935` 的路径明细，分别通过 Verdi 和独立 FSDB 读取同一份 VCS 记录。时间、Driver、Load 的续查数为 16,309、8,899、3,054，余量和失败数均为零。两份时间图各有 108,013 个节点、233,137 条边、106,558 个端点。按可达性复查，每个节点均能从根反向访问。静态图按实例、源码位置、信号、输入角色、位段和反馈关系配对，25,391 条 Driver 赋值、6,911 条 Load 赋值一致。Driver 和 Load 仍有 83 和 29 个关系缺口。时间图 309,351 个缺口中，224,577 个接回图内，84,774 个仍未解析。每轮证据保存在 `live-x/apu/live644/` 和 `live645/` 下的 `audit-recording/`。

在线测试中 Node 的 `readFileSync` 调用中位数从 127,192 减为 60，采样到的进程峰值 RSS 中位数从 904 MiB 变为 928 MiB。以上数字只对应表中的固定续查预算。完整遍历的耗时和缺口单独记录。

## 2026-12-30 从总线变化追到控制输入

从单个信号出发，`wave_trace_signal` 同时给出上游驱动、下游使用点和带时间的变化路径。缺少局部样本时，报告列出可核查的 RTL 输入。在线采样缺少整路信号时，可将补采列表交给下一次仿真。 [三方向查询](#从节点查看所有输入和使用点) · [VCS 在线采样](#扩大在线采样范围) · [FPnew 输入核对](#未转储的循环归约输入)

Wave Workbench `main` 基于 `858e430`，配套 VIDE `feature/reference-access-classification` 基于 `e906df06`。本轮使用两个仓库的本地工作树构建。修改版 VIDE 的 `assignment_trace/primitive.rs` 为每个驱动端子生成一条关系，`references/access.rs` 标记读、写与双向连接。LSP 返回 `primitive`、位选择和可求值的延时。Wave Workbench 用 `rtl-trace-bits.ts` 筛选位号，`rtl-trace-candidates.ts` 核对相邻变化，`trace-driver-changes.ts` 匹配 VPI 采样、输入变化与源码。 [运行入口](RTL_TRACE_QUICKSTART.md#找出信号为什么变成-x) · [可执行用例](test/live-x-trace.test.js)

### 单信号复现

选择 [`x_vector_switch_xz_tb.ascending`](test/fixtures/trace/x_vector_switch_xz_tb.sv)，通过 `wave_trace_signal` 传入 `tick: "140"`、`historyStart: "0"`、`includeLoads: true`、`detail: "full"`，指定 `reportDirectory` 导出报告。查询在线记录时带 `liveSessionId`，核对回放时再加 `executionLog`。离线复现使用相应的参考 FSDB、KDB 和封存记录。

| 要核对的问题 | 本轮实测 |
| --- | --- |
| 谁连接了这个信号 | `ascending[1]` 的 Driver、Load 分别从两个方向经过第 13 行的 `tranif1 ascending_low`，另一端是 `ascending_one`，控制脚是 `high_en`。静态追踪该位不会经过第 14 行。 |
| 游标处的值从何而来 | tick 140 前后两次 VCS 槽末快照在 133、160。连续回调确认了截至 140 的保持区间。`heldSample` 给出边界，读到 `x1x`，最后一次总线变化仍是 133。查询 231 超出记录并返回错误。 |
| 哪一位导致了这次变化 | tick 133 只有 `[3]` 变化。时间图经过第 14 行到 `low_en`。第 9、13 行的固定位段本次取值相同，标为 `suppressed / targetUnchanged`。逐次比较相邻样本也适用于同一 tick 内有多次变化的总线。 |
| 两个 X 各自来自哪里 | 第 19 行 `high_en` 在 100 由 0 变 X。第 20 行 `low_en` 同时由 0 变 Z。时间精度为 100 ps，2.25 ns、3.25 ns 量化为 23、33 tick，分别对应 `[1]` 在 123 和 `[3]` 在 133 的 X。两条路径均出现在 X 来源图。 |

`switchRoutes` 来自 VPI 的开关连接和控制状态。`switchInputs` 中的 `consistentWithObservations` 表示直接相连的命名开关、控制脚、文件行号、位号和观测时差吻合。多跳开关缺少各级内部事件顺序时保留已观测到的路由。`matchingWrite` 指向符合条件的赋值。要确认语句实际执行与提交，还需对应的执行探针。含外部 PLI 的样本可以同时返回回调匹配和源码构建 `unverified`。

另查 [`x_release_conflict_tb.q[3]`](test/fixtures/trace/x_release_conflict_tb.sv)。tick 3 的第 16 行强制该位为 X，tick 4 的第 18 行改变 `d1[3]`，tick 5 的第 19 行释放。回调 #11 记录 release，#12 记录释放后的信号，#16 记录恢复监测时的冲突。输出仍为 X，来源和驱动交接分别保存在 `causes` 和 `driverChanges`。

### 从 CV32 APU 单信号遍历到全部可达端点

从 `cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o` 在 445000 ps 的上升沿开始，关联 `overlap.fsdb`、配套 KDB 和同次构建的 `execution-fsdb.jsonl`。`wave_trace_signal` 使用自动历史、`background: true`、`detail: "full"` 和输出目录。第 184 轮每段预算为 3 层、512 个信号、1,024 条赋值、4,096 个时间节点、16,384 条时间边和 16,384 个缺口。用 `wave_trace_job` 获取进度和结果，Tcl `waveTool` 复读同一任务。 [调用步骤](RTL_TRACE_QUICKSTART.md#一次启动长时间追踪)

| 方向 | 已续查 | 待查 | 查询失败 | 导出内容 |
| --- | ---: | ---: | ---: | --- |
| 变化时间图 | 10,018 | 0 | 0 | 96,780 个节点，547,069 条边，95,221 个端点 |
| 静态 Driver | 2,107 | 0 | 0 | 2,798 个信号，7,330 条赋值，200 个缺口 |
| 静态 Load | 1,923 | 0 | 0 | 3,597 个信号，5,543 条赋值，508 个缺口 |

此次将 `continuationBudgetMs` 设为 43,200,000。任务耗时 1,346,273 ms，采样峰值 RSS 为 3,271 MiB，导出约 1,609 MiB。早先用默认一小时时限运行时，时间图分配到的预算用完仍有 1,899 个待查入口。报告写盘另计。机器负载和前沿大小都会影响耗时。

复读三个图文件、2,440 个 Markdown 文件和 4,517 个 Mermaid 文件。逐项核对 2,088,755 处文件、源码行和页内链接，以及 162,581 个分段赋值索引，缺失数均为零。把已接合的续查关系与普通时间边一起反向遍历，根信号可达全部节点和端点，时间图另保留 58,263 条反馈引用。第 162 轮只读 `edges` 时漏掉了 1,198 个端点。

**证据覆盖为 `partial`**。898,427 条时间缺口中已接合 136,817 条，待查和未匹配均为零。余下 761,610 条包括窗口内无变化 555,484 条、初始顺序未知 101,621 条、触发条件未证实 103,574 条、波形未绑定 771 条、实例参数缺失 150 条和位数据缺失 10 条。需要核验某一条路径时，使用 `wave_trace_graph_path`，结合 `gapSummary.byReason`、`sourceMatch` 与实际提交事件判读。

### 同一信号的两种录制方式

2026-12-30 在 Wave Workbench `858e430` 和修改版 VIDE `e906df06` 的工作树上再次追踪 `apu_en_o @445000 ps`。两次均使用 `wave_trace_signal` 的完整报告和后台续查，分别关联对应的 FSDB、KDB 和执行记录。早期记录含写入探针，新录制从 VCS 取得实例参数与变量布局，监测 26 个信号。

| 复读项 | 早期执行记录 | 带实例取值的 VPI 记录 |
| --- | ---: | ---: |
| 时间图、Driver、Load 续查 | 10,034、2,077、1,923 | 10,015、2,041、1,781 |
| 时间节点、边、可达端点 | 97,026、547,553、95,467 | 97,168、547,472、95,607 |
| 静态 Driver 信号、赋值、缺口 | 2,738、7,252、158 | 2,692、7,164、128 |
| 静态 Load 信号、赋值、缺口 | 3,583、5,521、469 | 3,335、5,087、219 |
| 已接合、证据不足的时间关系 | 136,805、760,838 | 136,812、759,903 |
| 实例参数缺失、位数据缺失 | 138、10 | 0、0 |
| Markdown、Mermaid 文件 | 2,439、4,514 | 2,412、4,525 |
| 核对文件、源码和页内链接 | 2,087,123 | 2,062,871 |
| 任务用时、采样峰值 RSS | 871.282 s、2,903 MiB | 955.850 s、3,298 MiB |

两次的待查、查询失败、未匹配续查、不可达端点、缺失赋值索引及失效链接均为零。新录制的 `partial` 包含 555,004 条窗口内无变化、103,350 条触发条件待证实、101,416 条初始顺序未知、133 条波形未绑定。计数按各分段的关系累计，一个信号可以对应多条。

### 静态续查与起点证据

2026-12-30，用上表第二份记录固定 `cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o @445000 ps`，对照每次增加的绑定依据。表中每格依次记录信号数、赋值数和图中剩余的静态缺口。

| 绑定依据 | Driver | Load |
| --- | ---: | ---: |
| 已转储的整条信号 | 2,692 / 7,164 / 128 | 3,335 / 5,087 / 219 |
| 增加 FSDB 分片和具体位 | 2,715 / 7,256 / 83 | 3,347 / 5,116 / 149 |
| 增加 KDB 与 VIDE 共同确认的 HDL 声明 | 2,715 / 7,258 / 35 | 3,349 / 5,118 / 125 |

最后一轮静态任务完成 2,209 次 Driver 和 1,911 次 Load 续查，队列和失败数均为零。对 178 个候选分别核对实例、名字和声明位置，可查询数从 115 增至 174。图中上游 47 个、下游 15 个信号标为 `declarationOnly`，保留源码跳转。另用 VCS 只转储输入和输出，`q[4:7]` 的两侧分别接 `hi`、`lo`。Verdi 和独立读取器均从 `result[4]` 经 `q[4]` 查到 `hi[1]`，从 `result[6]` 查到 `lo[1]`。直接从中间位开始需开启 `allowUndumped`。反向切片和越界请求返回错误。 [样本复现](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

逐项核对带参数记录中 759,903 条证据不足的时间关系，证据时间和目标节点时间都为 tick 0。其中 555,004 条在窗口中找不到变化，101,416 条缺初始化顺序，103,350 条缺触发证据，133 条引用 `+image=%s` 运行参数。触发证据涉及上升沿 51,794 次、下降沿 51,556 次，按源、目标和边沿去重后共 2,262 组。报告和侧栏汇总 `gapSummary.timeZero`，原始图保留每个缺口。只计同时满足两个时间条件的未解决记录。成功接合、等待续查和未匹配的条目另计。

用 Verilator 的 VCD、FST 实测 `mem[35][9]` 从 `boot.hex` 第 4 行取初值。后续字节写入可追到 `idata[15]`。FST 通过 `sv_array` 作用域验证重复的数组名，图中显示 HDL 字名，波形绑定保留实际路径。 [复现命令](test/fixtures/trace/README.md#verilator-memory-image-and-byte-writes)

### 端口连接与 FSDB 事件

继续用同一份 APU 记录。沿 Driver 从赋值目标到输入、沿 Load 从输入到目标做有向遍历，逐条核对合并图中的赋值能否从 `apu_en_o` 到达。每格依次为可达赋值数、全部赋值数、静态缺口数。缺口统计覆盖本轮实际走到的分支。

| 变化 | Driver | Load |
| --- | ---: | ---: |
| 支持从未转储的声明续查 | 7,254 / 7,258 / 35 | 5,064 / 5,118 / 125 |
| 修改版 VIDE 返回同一定义的非 ANSI 端口声明与重复声明 | 8,654 / 8,654 / 33 | 6,116 / 6,116 / 90 |
| 独立 KDB 解析枚举、转换、分片、比较和逻辑端口 | 8,729 / 8,729 / 28 | 6,350 / 6,350 / 153 |

例如 `pa_fpu_frbus.v` 中 `ctrl_frbus_ex2_wb_req` 在第 28 行声明端口、第 41 行声明连线。VIDE 用同一符号的声明来源确认两处位置。KDB 新增的边包括 `OpCode_SI(operator_i[1:0])`、`OpBIsZero_SI(cnt_result == 0)` 和 FPnew 的枚举转换。上下游端口表达式缺口分别从 5、8 降至 0、1。下游到达更多分支后出现 61 个待确认的子程序副作用和 53 个待确定的 generate 分支。赋值可达只验证图的连接，仍需逐项核对这些缺口。

在 VCS 分别生成 VCD、FSDB，复用同一设计的 KDB。修改版 VIDE 识别 `$fsdbDumpvars` 的观察用途。独立 FSDB 读取器识别 `bit` 类型，保留直接记录的前缀，从标记时刻开始计算连接表达式。两份设计共 27 条路径，另用 6 份样本在 tick 1、2、17、513、300000、4294967313 切换，每份 11 条路径。93 条路径的事件值与时间戳逐项对齐 Verdi SDK。39 组时间因果查询的节点名、时刻和值在 VCD 和两种 FSDB 读取模式中一致。 [复现端口用例](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

### 生成分支、局部变量和打包数组

用相同 `apu_en_o @445000`、VCS 实例参数、回调记录和 `maxDepth=3`、`maxSignals=512`、`maxAssignments=1024` 重跑三方向后台导出。此前下游因 `memoryBudget` 停在 1,456 次续查，还有 280 个入口。按方向写出报告并释放已消费的页面后，时序、Driver 和 Load 分别完成 12,127、2,891 和 2,705 次续查。三边均无待查入口和查询失败。Load 仍有 `noProgress`，单次赋值预算会在 `instr_rdata_i` 处截断。

这次快照 `reports/auto/apuparam/wave-trace-Z121yc` 的时间图包含 100,567 个节点和 632,925 条边。从根遍历可达全部 99,004 个端点。复读 2,410,766 个文件、源码和页内链接，失效数为 0。`orderedContinuousCause` 对应回调 #1737。接合了 164,169 条关系，尚有 960,879 条证据缺口，报告标记 `partial`。该次快照先于下面的多维端口和生成分支修正。

继续按[样本说明](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)生成 VCD 和 FSDB。用 Verdi NPI 及独立 KDB 各跑一次静默 MCP。SDK 组合通过 13 项，独立组合通过 12 项，另有 1 项 SDK 专用回归。核对以下路径。

- `packed_queries_tb` 将参数宽度从 8 改到 4，`$high(d)` 选择下标 3，`$left`、`$right` 按升序 `[4:7]` 取值。`packed_ports_tb` 的分行 FSDB 和扁平 VCD 都能把 `copy[1][2]` 追到 `data[0][2]`，并识别三维切片和 X/Z。
- `generate_locals_tb` 记录升序掩码 `1011` 和枚举数组 `01101000`。KDB 返回的 `npiPackedArrayParameter` 通过同次仿真的 VPI 值核对。仅第 0 路和第 2 路写入 `gated`。从第 2 路直接追 `compute.sample` 仅命中第 2 路写入。原三路和四路请求树中的 `Child` 仍保留声明来源及参数值。
- `enum_lookup_tb` 在 tick 5 用 `xxz` 选择默认分支 `ready[2]`，读到 `0`。修改版 VIDE 只展开参数类型匹配、分支直接返回枚举常量且覆盖默认分支的自动函数。包含 `$display` 的对照函数报告 `unresolvedSubroutineEffects`。
- 实际 CV32 的 `mhpmcounter_write_lower` 和 `mhpmcounter_write_upper` 已按计数器位展开。FPnew 的 `fmt_in_ready`、`fmt_out_valid` 按实例核对屏蔽的格式；`local_result` 的匿名 `else if` 以不同的块起始行定位。对 `in_ready_o` 查询时，`fpnew_pkg::get_opgroup(op_i)` 的枚举选择保留 `op_i` 依赖。

### 生成端口与结构体数组

从 `packed_lanes_tb` 的同一份 VCS 构建生成 VCD 和 FSDB。独立 FSDB 和 Verdi SDK 返回的 40 条路径、位宽和事件逐条一致。独立 KDB 和 NPI 都能连接 12 个端口。启用掩码 `101` 让返回枚举的常量函数跳过第 1 项，选中第 2 项。核对 `outputs[0:2]` 和 `selected[2:0]` 的两种声明方向。

| 查询 | 时间 | 根值 | `data` 的扁平来源位 |
| --- | --- | --- | --- |
| `outputs[0].result` | 1 | `0101` | 0 至 3 |
| `outputs[1].result[3]` | 2 | `1` | 7 |
| `outputs` | 3 | `010111010011000` | 8 至 11 |
| `selected[2].result[3]` 或 `selected[2][4]` | 4 | `x` | 7 |
| `selected[2][1]` | 4 | `z` | 4 |

分行 FSDB 曾把 `words_i[1]` 作为单独的存储器字，越过端口后丢失行偏移。现在按声明的 packed 维度计算选择范围，和扁平 VCD 一样保留原总线的位号。静默 MCP 专项回归通过 SDK 组合 17 项、独立组合 16 项，另跳过 1 项 SDK 专用样本。[构建及复现](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

从 `apu_en_o` 启动静态后台导出，单次 `maxDepth=3`、`maxSignals=4096`、`maxAssignments=4096`。按每条赋值的读写关系从根重新遍历。表中三项数字依次表示信号数、可达赋值数和未解关系数。

| 快照 | Driver | Load |
| --- | --- | --- |
| 生成分支与枚举查表 | 3,283 / 8,816 / 12 | 4,260 / 6,517 / 88 |
| 生成作用域和参数化操作数切片 | 3,584 / 9,437 / 58 | 4,461 / 6,795 / 111 |
| 连接 `lane_aux[lane]` 和 `fmt_outputs[fmt]`、`fmt_outputs[FMT]` 的字段 | 4,542 / 11,427 / 139 | 4,500 / 6,876 / 95 |
| 按声明绑定循环局部量，保留多维目标和双下标端口 | 4,549 / 11,450 / 128 | 4,537 / 6,936 / 82 |
| 验证生成条件中的函数和实际分支，识别枚举端口 | 4,562 / 11,461 / 116 | 4,555 / 6,911 / 77 |
| 同一份 RTL 用新增的 VPI 端口探针重建、录制 | 4,562 / 11,461 / 115 | 4,555 / 6,911 / 76 |
| 验证 `int_width` 的枚举覆盖和常量返回值 | 4,562 / 11,461 / 100 | 4,555 / 6,911 / 29 |
| 按声明区分同名计数器，复用已展开的驱动 | 4,562 / 11,461 / 83 | 4,555 / 6,911 / 29 |

八个快照中所有赋值都能从根到达。最后两份静态快照 `reports/auto/apustatic/wave-trace-ZHw321` 和 `reports/auto/apustatic/wave-trace-btUdOj` 各完成上游 4,038 次、下游 3,054 次查询，两个方向的待查入口和查询失败均为 0。最后一份中，17 个深度停止点在其他路径上找到了同一声明的完整驱动。上游还保留 53 个过程循环、27 个更新求值、2 个运行时输入和 1 个过程时序缺口。下游保留 26 个过程循环和 3 个更新求值缺口。可达性统计只核对图的连通性。

### 生成块端口和常量查表

在 FPnew 的 `gen_operation_groups[2].i_opgroup_block`，修改版 VIDE 将 `any_enabled_multi` 的有界迭代展开成逐项判断。Workbench 用同一轮 VCS 记录的 `FpFmtMask`、`FmtUnitTypes` 和声明维度验证 `gen_merged_slice` 未启用。分别从 `dst_fmt_i`、`in_valid_i` 查询 Load，深度 2 时各保留 4 条赋值。反向掩码类型、含额外语句的函数继续保留未证实分支。

`gen_output_pipeline[0].reg_ena` 在 KDB 中缺少生成作用域。新探针从 `-debug_access+all` 的仿真采集 777 个参数和 1,573 个变量，其中 121 个生成块标量取得完整端口列表，96 个为空，25 个有一条直连。两种 KDB 入口在深度 4 分别得到 23 条 Driver 赋值和 20 条 Load 赋值，下游保留一条过程循环诊断。`generate_locals_tb` 复查了直连输入、输出、仅内部使用的标量和含表达式的端口。旧记录、截断扫描或源码失配保留相应缺口。

`enum_lookup_tb` 的只读函数按无符号枚举索引选择 package 常量结构体数组的 `int unsigned` 成员。VCD、Verdi FSDB、独立 FSDB 各执行 24 个查询。在 tick 1、2、3，测得宽度依次为 64、16、8，与右值相符。tick 1 的偏置为 1023，tick 2 的指数上限为 31。在 tick 4 的 `xxz` 和 tick 7 的越界索引 `111` 下保留实测值，表项右值匹配字段留空。

同一夹具的 `int_width(fmt)` 在 tick 1、2、3、4、6、7 分别返回 16、32、64、0、8、0。只有枚举分支覆盖全部二态输入且默认分支的 `$fatal` 受 `!$isunknown(fmt)` 保护时，才可排除该调用。`xz` 和 `z1` 进入默认分支。包含 `$display` 的函数保留 `unresolvedSubroutineEffects`。 [复现步骤](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

### 过程循环和参数化位选

`generated_loops_tb` 同时声明了真实波形 `lanes[1].b` 和 `for (int unsigned b = 0; b < WIDTH; b++)` 的循环变量。在 VCD、Verdi FSDB、独立 FSDB 分别查询这两个对象。前者没有负载。后者只按循环声明和所在生成实例建节点，未从同名波形取样。单次写入、步长 1、范围已知且通道互不重叠时，按目标位反推候选下标，并把它用于右值和条件位选。时间图保留 `sampleOnly`、`possible` 和 `unresolvedProceduralLoop`。对整条总线、越界、未知上限和含附加写入的循环分别保留候选集合或未定状态。

| 波形入口 | tick | 值 | 经过的选择 | 到达的来源 |
| --- | --- | --- | --- | --- |
| `result[0][3]` | 2 | `1` | `lanes[0].folded[3]`，候选 `b=3` | `payload[11]` |
| `result[1][3]` | 3 | `x` | `lanes[1].folded[3]`，候选 `b=3` | `payload[15]` |
| `result[1][0]` | 3 | `z` | `lanes[1].folded[0]`，候选 `b=0` | `payload[12]` |
| `codes_out[1][7]` | 3 | `z` | 枚举基类型 `[4:7]` 的 `code_o[7]` 和 `code_i[7]` | `codes_in[0]` |

表中的来源采用扁平位号。按 HDL 路径查询 `payload[0][1]`，三种方式在 tick 3 都返回 `x10z`，Load 只进入 `lanes[1].u_copy`。FPnew 中 `is_boxed_i` 对应的 `inp_pipe_is_boxed_q[NUM_INP_REGS][fmt]` 由两种 KDB 接口分别核对到 `[2:0]`。`class_mask_o` 对应 `[9:0]`，单元素外层 `[0:0]` 保留。`packed_queries_tb` 将 `W` 从 8 覆盖为 4，`gen_levels.LEVELS` 与 `$clog2(W)` 都等于 2，tick 6 的复制结果为 `0000xzxz`。 [复现步骤](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

另外三个循环在同一过程里各自声明 `b`。按声明位置区分后，`by_lane[1][3]` 只保留迭代 1 的有效分支，`mirrored[0]` 反向选位，二者在 tick 3 都读到 `payload` 的第 15 位。`middle[1][2]` 在写入区间 `[6:5]` 内读到第 14 位。对 FPnew 的 12 个 `in_tmp` 实例分别复核低两位和最高位。两种 KDB 入口均测得 FMA 的 `in_tmp[0]` 取自 `in_i[50]`，转换单元取自 `in_i[31]`。`LANE=0` 时 `local_operands[1][0]` 选到 `operands_i[32]`。这里的零乘积化简要求另一个操作数是二态值。

### 类型参数与实例位宽

[`named_elements_tb`](test/fixtures/trace/vcs_named_elements_tb.sv) 把 `named_pipe` 实例化两次。修改版 VIDE 保留 `T [2:3] lanes` 和 `T [0:0] stage` 的下标表达式，Workbench 从对应实例的 KDB 声明恢复元素维度。用 VCD、Verdi FSDB、独立 FSDB 各执行 13 次直接查询和 5 次分段查询。

| 入口 | tick | 取值 | `maxDepth=1` 续查经过的声明 | 已接合 |
| --- | --- | --- | --- | --- |
| `vector_pipe.q[4]` | 2 | `x` | `stage[0][4]` → `lanes[3][4]` → `b[4]` | 10 |
| `scalar_pipe.q` | 1 | `1` | `stage[0]` → `lanes[2]` → `a` → `a[4]` | 11 |
| `scalar_pipe.q` | 3 | `z` | `stage[0]` → `lanes[2]` → `a` → `a[4]` | 16 |

`vector_pipe` 的元素范围为 `[4:7]`，HDL 下标 4 对应扁平位 3。`scalar_pipe` 的元素宽度为 1。两种 FSDB 入口还在 FPnew 的 `aux_o` 上核对了三个 `[0:0][4:0]` 和一个 `[0:0]` 的 `out_pipe_aux_q`。原始查询在 `live-x/ports/named313` 和 `live-x/ports/aux313`。同目录的 `examples-313` 保存六种夹具的 18 份报告，逐条检查端点和路径后用 Chromium 渲染全部 99 张 Mermaid 图。

### 打包计数器、结构体和多路选择树

下面三组 VCS 样本分别用 VCD、Verdi FSDB 和独立 FSDB 查询。使用同一次构建的 KDB，检查直接追踪和从 `maxDepth=1` 自动续查的图。`test/fixtures/trace/README.md` 提供构建与 MCP 测试命令。

| VCS 样本 | 检查点 | 实测 |
| --- | --- | --- |
| [`packed_counters_tb`](test/fixtures/trace/vcs_packed_counters_tb.sv) | `count[3][1]`，`ring[3][1] @ 7` | 加法依赖限制在扁平位 12 到 15，反馈环 14 个节点、25 条边、6 个接合点 |
| [`typed_structs_tb`](test/fixtures/trace/vcs_typed_structs_tb.sv) | `u_result.data_o.result[3] @ 3` | 沿位 6、20、13 回到 `data[1].result[3]` 的 X。三种读取方式都得到 16 个节点、17 条边 |
| [`generated_tree_tb`](test/fixtures/trace/vcs_generated_tree_tb.sv) | `q[2] @ 1, 3, 4` | 经四层 `nodes` 分别连到 `data[0][2]` 的 1、`data[7][2]` 的 X 和 `data[6][2]` 的 Z |

结构体测试让两个实例使用不同的七位类型。`u_packet.data_o.payload[0]` 使用升序下标并追到 Z。两种 FSDB 入口观察到 `u_result.data_o` 的槽末值 `x10z101`，成员间的次序记为 `unprovenMemberOrder`。对整组指定 `changeOrder=1` 会返回该变化不可用。在 FPnew 的两个仲裁树中，KDB 对三行 38 位和七行 39 位的 `data_nodes` 分别解析出 21 和 56 个字段。

生成树使用 `2**level` 和 `2**(level+1)` 确定读写行。tick 3 的 `select_bus[5:3]` 变化没有进入选中路径，tick 4 的选择输入是 `choose[6]`。三种读法的目标时刻路径一致，原始记录方式影响早期候选数量。tick 3 的 VCD 图有 35 个节点、37 条边，两种 FSDB 图各有 69 个节点、81 条边。历史仍有 `unprovenInitialOrder`。在 CV32 的 `ff_one_i` 复查 `first_one_o[0]`，31 个 `index_nodes` 都位于第 0 列。`mhpmcounter_q[3]` 的选中范围是 192 到 255。

原始结果位于 `live-x/ports/` 下的 `counter315`、`shape315`、`arbiter316dev`、`typed320`、`typedpage320`、`fanout324` 和 `tree324`。VCS 端口与生成结构的 MCP 回归在 SDK 配置通过 26 项，在独立配置通过 25 项、跳过 1 项。

### 多维结构体与多输出循环

在 CV32 的 FPnew 实例中，KDB 解析 `fpnew_fma_multi.info_q` 的两个外层维度，按声明顺序展开 5 × 3 个元素、每个元素 8 个字段。共 120 个字段。修改版 VIDE 保留具名类型的多维坐标，Wave Workbench 按实例字段宽度计算赋值覆盖范围。FSDB 按成员存值时，读值后继续按 RTL 位选追踪。

[`matrix_fields_tb`](test/fixtures/trace/vcs_matrix_fields_tb.sv) 使用混合升降序维度。VCD、Verdi FSDB、独立 FSDB 各查询 14 个观测点。逐项比较 `maxDepth=1` 自动续查与 `maxDepth=8` 的节点数、边数，42 对全部相等。不同格式可保留不同的早期候选，例如 `adjusted.bits[2]` 的 VCD 图有 9 个节点、10 条边，两种 FSDB 图各有 9 个节点、11 条边。

| 观测点 | 三种读法共同确认的事实 |
| --- | --- |
| `adjusted.bits[2] @ 3` | X 经 `magnitude[0]`、`picked.magnitude[0]`、`lanes[2][4].magnitude[0]` 回到 `raw[10]`。VCD 读取扁平位 10，FSDB 读取对应成员 |
| `flags[2]`、`low[2][1] @ 3` | 同一循环选中 `k=2`，分别回到 `raw[10]` 的 X 和 `raw[9]` 的 1。索引标为 `sampleOnly` |
| `selected.magnitude[0] @ 4` | `row` 与 `column` 同刻变化，两个下标均记录 `unprovenPackedIndexOrder`。直接查询 `lanes[3][5].magnitude[0]` 能追到 `raw[6]` 的 Z |
| `selected.magnitude[0] @ 5` | 下标已稳定，经扁平位 6 回到 `raw[6]` 的 X |

在 `live-x/ports/fields326dev`、`matrix328`、`missing328` 复查原始字段、时间图和 FPnew 的映射。两种 FSDB 入口都能追到 `info_q`、`operand_a`、`operand_c`，`is_boxed_1op[0]` 只读取 `is_boxed_i[0]`。未记录的过程局部变量 `temp_status`、`special_res` 仍有 `unmapped` 缺口。新增样本后，VCS 端口与生成结构 MCP 回归在 SDK 配置通过 28 项，独立配置通过 27 项、跳过 1 项。

### 循环内的逐位路径

静态查询在每段仍有本地信号编号时解析循环下标。对能证明写入范围的单计数器循环，用同一次迭代计算左值、右值和条件。只有条件确定排除了某次写入，才去掉对应候选。下标或切片越界、范围重叠、展开预算不足时保留不确定性。动态查询单独保留与采样矛盾的候选及原因。循环范围仍无法证明运行时执行顺序。

用 `matrix_fields_tb` 和过程循环样本，对整条总线和单个位分别发起 Driver 与 Load 查询。每对信号在深度 1 续查和深度 12 下分别读取，从 `wave_trace_graph_path` 的 `bitEdges` 独立重走连接，并与 Tcl 对照。VCD、独立 FSDB 和 Verdi 三个入口共 72 组，168 条位路径中 114 条可达、54 条按预期不可达。比如 `flags[2]` 只连到 `raw[10]`，`raw[9]` 对应另一个字段。

再检查 CV32 中 FPnew 的 12 个 `lzc` 实例。两种 FSDB 读取方式各核对 131 条 Driver、131 条 Load 和 36 条动态查询。实测数据在验收目录的 `live-x/ports/lane-path339/proof.json`、`lzc339i/summary.json` 与 `lzc339v/summary.json`。

### 分段时间图的数组和成员

把 `maxDepth` 设成 1，强制 `wave_trace_signal` 从中间节点续查。`by_lane[1][3] @ 3` 的两次续查分别接回 tick 3 的 `x` 和 tick 0 的 `0`。两份 FSDB 图都显示 `payload[0][1][3]`，VCD 图显示 `payload[15]`。三者均保留声明偏移 15。对整个 `by_lane` 查询，VCD 的 `payload` 和 `payload[15:0]` 按同一条实测总线接合。结构体数组 `outputs[2].result[2] @ 3` 经过 `words_i[1][2]`、`local_words[1][2]` 回到 `data[2][2]`。核验样本位于 `live-x/ports/packed311/`。

部分记录只允许从确实观测到的分片继续位选。整条总线仍要求完整取值。在 tick 4 的第一次变化和 tick 6 从 `out` 回溯，已记录该分片的样本两次都接回 `data[3][5]`，缺失样本报告 `waveformBitsUnavailable`。拼接继续核对位号、同 tick 次序、值、初值标记以及可用的回调和提交序号。原始查询在 `live-x/ports/partial311`。

### 缺少波形时核对候选写入

VCS 的 `undumped_packed_tb` 只转储输出。查询 `result[4] @ 3` 时，消费者在第 16 行，`q[4]` 的声明和初始化在第 5 行，另有第 14 行的 NBA 写入。改查 `result[6] @ 5` 后，NBA 写入切换到第 15 行。VCD、独立 FSDB 和 Verdi SDK 各核对四个位、三种深度。`wave_trace_graph_page` 从同一快照的 `gaps` 和 `assignmentSources` 可取回这些位置，聚焦路径和详细报告保留各段的来源编号。

`unmapped` 与 `waveformBitsUnavailable` 保留原来的缺口。可用的静态 Driver 依位段筛选，单处最多显示 32 项，计数和 `partial` 标明范围。它们没有实测时间或采样值。CV32 APU 中的 FPnew `special_res` 可定位第 683 行的声明和第 686、687、691 行的写入，`temp_status` 可定位第 515 行和第 516、518 行，后者仍有未展开的关系。

Linux x64 在独立 VS Code 1.124.2 中安装两份 VSIX，分别用 MCP 和 Tcl 打开原理图、右键跳转两处不同的源行。复测 APU 在线、回放、离线追踪与镜像来源。原始查询见 `live-x/ports/undrill335` 和 `missing334`，21 份报告的 114 张图经 Chromium 渲染，见 `live-x/ports/examples-335`。前台截图及返回值见 `live-x/ui/driver336`、`live-x/ui/apumem335`。

### 大图与报告复核

`reports/auto/apuparam/wave-trace-5hI7GU` 从 `apu_en_o @ 445000` 的第 1737 个记录点开始。Linux x64 给 Node 设置 12 GiB 老生代上限，追踪进程 RSS 峰值 4,465 MiB。三个方向都没有失败或待查入口。

| 方向 | 查询 | 已核对的可达内容 | 仍缺的证据 |
| --- | ---: | --- | --- |
| 时序 | 24,238 | 150,649 个节点、510,792 条边、147,701 个端点和 324,897 条赋值来源 | 494,979 条缺口已接回 373,082 条 |
| Driver | 8,515 | 4,562 个信号和 24,300 条赋值 | 53 处过程循环、27 处更新求值、2 处运行时输入、1 处过程时序 |
| Load | 3,054 | 4,555 个信号和 6,911 条赋值 | 26 处过程循环、3 处更新求值 |

其余 121,897 条时序缺口的目标和证据均在 tick 0，其中 90,899 条窗口内没有变化，16,531 条初值顺序未定，13,888 条缺少触发证据，579 条缺少映射。从 `overlap.hex` 的 `mem[37][7]` 可以经过 `idata[7]`、`instr_rdata_i` 连到 `apu_en` 和 `apu_en_o`，路径内仍有候选边。复读 6,320 份 Markdown 的 4,668,122 个引用，文件和锚点缺失均为零。调用参数、统计、抽查路径及图数据摘要见 `live-x/apu/325p`。

在同一组序列化分段上替换记录复用策略。相同来源、缺口和续查目标按有限容量分代复用，合并前核对对象内容。16,000 段、255,489 条续查关系的结果哈希相同，显式 GC 后的 JS 堆从 1,474.7 MiB 降至 442.1 MiB。这里测量的是保留的对象，整次查询峰值另计。

`reports/auto/apuparam/wave-trace-GAxVzk` 记录分片续查修复后的同一请求。14,572 次时序、4,038 次 Driver 和 3,054 次 Load 查询均无失败和待查入口，静态两方向的 11,461 和 6,911 条赋值全部可达。122,634 个时序节点全部可达，时间图有 964,307 条边和 121,071 个端点。4,072 个 Markdown 文件的 2,847,144 个链接均能定位。231,288 条续查已接合，未接合记录的时间和目标时间均为 0。按原因统计如下。

| 原因 | 条数 |
| --- | ---: |
| 窗口里找不到变化 | 930,181 |
| 初值顺序未定 | 179,508 |
| 未观测到触发 | 177,659 |
| 波形位缺失 | 24,727 |
| 未映射 | 173 |

此轮已消除静态预算中断，未映射项包括运行参数 `image` 133 条、`data_nodes` 21 条及类型参数修复前的 `out_pipe_aux_q` 19 条。统计单位为输入与目标之间的证据缺口，同一信号会多次出现。

在 `reports/auto/apuparam/wave-trace-TATfKh` 中，`apu_en_o @ 445000` 的回调为 1737。12,907 次时序查询产生 103,110 个可达节点、835,905 条边、88,588 条反馈关系和 101,547 个端点。所有引用赋值的边都能找到来源。3,780 份 Markdown 中的 2,718,556 个链接全部通过目标和锚点检查。此轮早于分片续查修复，199,388 条续查已接合，剩余 1,171,502 条缺口均在 tick 0，其中 16,500 条因静态预算停止。

`reports/auto/apuparam/wave-trace-P5jtoo` 记录 `apu_en_o @ 445000` 的静态和时序结果。该次在结构体数组端口接通后运行，静态查询对应表中 4,542 和 4,500 个信号的快照。时序完成 12,394 次查询，静态 Driver 和 Load 分别完成 3,988 和 3,015 次，三个方向都没有待查入口或失败查询。波形和连续回调顺序支持 `orderedContinuousCause`，根回调序号为 1737。

从根沿时间边和已接合的续查重走，101,689 个节点全部可达，100,126 个端点的节点、时间和取值逐一匹配。652,512 条边中引用赋值的边均有来源记录，68,898 条反馈关系均有有效边或缺口。检查 2,640,811 个链接，逐页复核指向 1,386 个文件的锚点，失效数为 0。1,183,659 条缺口记录中 165,396 条已接合，其余 1,018,263 条包含窗口内无变化、初值顺序未定等情况，报告的证据覆盖仍为 `partial`。

### 长路径和跨页导航

`apu_en_o @ 445000` 第 330 轮在 12 GiB 老生代上限下完成 25,378 次时序、8,515 次 Driver、3,054 次 Load 续查，耗时 3,579.947 秒，宿主 RSS 峰值 4,524 MiB。`reports/auto/apuparam/wave-trace-Uf8rJ4` 中 153,694 个时间节点全部可达，519,711 条边，150,746 个端点。6,573 个 Markdown 文件中的 4,722,373 处引用均有目标。513,623 条缺口接回 389,338 条，剩余 124,285 条全部在 tick 0。窗口内无变化 93,488 条，初值顺序未定 16,628 条，触发证据不足 14,012 条，缺少映射 157 条。

固定这些时间分段回放，按端点顺序读 `wave_trace_graph_page` 的 `evidencePaths`。1,313 页覆盖 150,746 个端点，另做 52,701 次步长续读。4,201,790 跳中有 710,200 跳位于前 32 步之后，最长路径 69 跳。逐跳核对赋值位置和续查衔接，保留段号和段内赋值编号。多条路径共有的下游部分在 `paths.md` 中只写一次。早期分页回放实测 626 页，检查 313,929 个节点链接和指向 50 个源文件的 467,619 个源码链接。完整图的其他分支可以通过 `wave_trace_graph_path` 选择 `mode: "all"` 查询。

在 Linux x64 VS Code 中从 `owner_q @ 5` 报告进入 `Browse upstream paths`，点击输入再跳至 `trace_tb.sv` 第 47 行。MCP 与 Tcl 读取预览外的第 17 个端点也得到相同结果。见验收目录 `live-x/ui/path349/trace.log` 和 `live-x/apu/replay/`。

### 大图内存复核

从相同的已录制分段重新遍历，核对合并图各分区摘要。时序复用重复的边、缺口和来源，静态图复用声明、位置、操作数和赋值中的相同记录。复用前检查结构相等，按容量轮换索引。下表为显式回收后保留的 JS 堆，单位 MiB。静态输入取自启用逐位循环分析后的第 341 轮。

| 输入 | 续查次数 | 遍历后，修改前 → 后 | 合并后，修改前 → 后 |
| --- | ---: | ---: | ---: |
| 时间图 | 25,378 | 2,169.5 → 668.0 | 2,802.5 → 1,302.3 |
| Driver | 8,899 | 638.5 → 366.0 | 683.9 → 411.3 |
| Load | 3,054 | 308.0 → 240.6 | 306.9 → 238.5 |

另以默认 Node 堆执行完整请求。第 332 轮时间图与第 330 轮文件摘要一致，Driver 剩两个入口。第 338 轮完成 8,899 次 Driver 续查，Load 在 128 次后触发 `memoryBudget`，留下 370 个可续查入口。两轮均在 `frontier` 和任务进度中保留了中止位置。实际运行统计见 `live-x/apu/332p/` 和 `live-x/apu/338p/`。

### 从节点查看所有输入和使用点

CV32 APU 的 `decoder_i.apu_en_o @ 445000` 用 VCS FSDB、KDB、修改版 VIDE 和同次执行记录追踪。每段深度 3，静态信号和赋值各 4,096，时间节点 4,096、边 16,384、缺口 32,768，总续查上限 50,000。第 344、348、356、358、359 和 361 轮在默认 Node 堆下分别完成 25,378 次时间、8,899 次 Driver 和 3,054 次 Load 续查。六轮均无待查入口或查询失败，耗时 3,085–3,344 秒，宿主峰值 RSS 为 3,156–3,514 MiB。

| 图 | 读到的关系 | 仍需证据 |
| --- | --- | --- |
| 时间 | 153,694 个节点、519,711 条边、150,746 个端点 | 513,705 个缺口中接回 389,338 个。余下 93,488 个窗口内无变化、16,628 个初值顺序待证、14,012 个触发待证、239 个未映射 |
| Driver | 4,562 个信号、25,393 个赋值 | 83 处，包含过程循环、更新求值、运行时输入和过程延时 |
| Load | 4,555 个信号、6,918 个赋值 | 29 处 |

从 `wave_trace_graph_page` 为同一 `nodeId` 分别读 `inputs`、`consumers` 和 `gaps`。前两项按 RTL 读写或时间流向排列。第 359 轮对已保存的时间分段逐节点回放，两方向各核对 543,374 条关系，其中 23,663 条跨段，11,461 条反馈。该批分段生成时对缺少局部写入点的另外 82 个缺口尚未分列。实跑第 361 轮另核对 Driver 233 页和 Load 68 页，7,803 个 Markdown 中的 7,641,255 个引用均有对应文件和锚点。

第 365 轮在保存的分段上复核 `paths.md` 到 `drivers-paths.md`、`loads-paths.md` 的跳转。153,694 个时间节点都有 Driver，148,736 个也有 Load。124,285 个未解决缺口中，122,682 个可定位 Load。`mem[35][9]` 等时间点保留具体字、位与读取来源。只有数组声明可供跳转时，`staticSignals.arrayDeclaration` 标出数组、元素和适用方向。浏览时可用 **Written by** 和 **Used by** 返回其他读写点。

长链上反复引用的附加源码位置按三元组打包，回放核对了边的 3,041,677 个和缺口的 3,228,896 个附加引用。相同分段的驻留堆从 1,327 降至 1,046 MiB。静态续查的内存判断结合最近一次主要回收后的堆使用量和当前上限，在导出阶段仍保留硬上限。 [分页操作](RTL_TRACE_QUICKSTART.md#通过-mcp-导出图和报告)

### 从在线缺口补采输入

复用 CV32 APU 的 VCS `simv`、`overlap.hex` 和语句探针，从 `cv32_apu_overlap_tb.clk` 和 `dut.core_i.id_stage_i.decoder_i.apu_en_o` 开始。每轮推进 45 个时钟周期后查询 445000 ps，时间起点 0，每段深度 3，信号 512、赋值 1,024，每方向续查一次。把本轮 `vcsWatchPlan.signals` 作为下一轮 VPI 列表，重新记录运行清单与回调。

| 轮次 | 已监视信号 | 时间节点 | 下轮新增信号 |
| --- | ---: | ---: | ---: |
| 380 | 2 | 1 | 2 |
| 381 | 4 | 21 | 3 |
| 382 | 7 | 25 | 3 |
| 383 | 10 | 31 | 19 |
| 384 | 29 | 67 | 10 |
| 385 | 39 | 81 | 13 |
| 386 | 52 | 101 | 0 |

第 391 轮用这 52 路重跑。在线观测、在线加执行记录、FSDB 加执行记录三条路径得到相同的 101 组信号、值、时刻和回调编号，108 条边逐项相等，其中 38 条含回调先后依据。在线采样中 25 个点为初值，FSDB 中 5 个点为初值。其余 20 个点在两种记录中有不同的前值证据，因而单独保留 `initialCallbackOrdinal` 和 `valueChangeOrdinal`。对照原始 VPI 记录，49 个带回调编号的节点逐点匹配。25 个静态预算缺口中接回 1 个，余下 24 个和 8 个触发条件待证。

另从带其他调试信号的 26 路启动列表补采到 64 路，时间节点从 27 个增加到 93 个。第 392 轮报告列出尚缺的 7 路。对未监视的 `instr[4]` 查询，根标记为 `unmapped`，建议补采完整的 `instr`。已知 RTL 常量保留常量证据。MCP 与 Tcl 比对了补采列表，并在每份报告上核对三个方向各三种邻接页。

独立核对存储器和端口传播时，第 366 轮的三个根分别是 `mem[35][9] @ 0`、`idata[2] @ 425000`、`apu_en_o @ 445000`。值依次为 1、0、1，回调编号为 14、1441、1737。字来源可跳到 `overlap.hex` 第 4 行，读出路径包含 `mem[35][2]` 和 415000 ps 的地址 `0x8c`。改变运行目录的对照组报告 `Simulation working directory` 差异并省略无法核实的回调编号。 [补采步骤](RTL_TRACE_QUICKSTART.md#从在线缺口补采输入)

### 扩大在线采样范围

第 393 轮保留 52 路，扩大 `apu_en_o @ 445000 ps` 的查询预算。时间图完成 37 次续查，得到 486 个节点、835 条边和 471 个端点。静态上游完成 8,899 次续查，下游完成 3,054 次。三个方向均无待查项或查询失败。总用时 1,126.39 秒，采样到的宿主峰值 RSS 为 2,023 MiB。1,358 个缺口中有 864 个对应未监视的信号，按声明去重后还需要 47 路。原探针可加入 12 路，余下 35 路进入 `pending`。

`native/vpi_execution.c` 用 `watchLimit` 报告容量。在真实 VCS 上让 256 路按顺序注册，0、63、64、255 号依次翻转。对 64 号采集条件值，对 255 号在变化回调处暂停，命中两次且信号正确。清除掩码后运行到退出，末路值为 0。拒绝第 257 路后已有断点仍生效。第 418 轮复用原 64 路程序，MCP 和 Tcl 均返回 93 个时间节点、7 路待补信号，结果和第 392 轮一致。 [VCS 回归](test/live-x-trace.test.js) · [探针测试激励](test/fixtures/trace/x_watch_limit_tb.sv)

### 未转储的循环归约输入

修改版 VIDE 为可确定宽度的打包结构体和整变量的阻塞 `|=`、`&=`、`^=` 提供位宽和读写关系。Workbench 在边界可求值、无条件守卫的自累积循环中，按输出位合并各轮读取。`evidence.loopReductions` 给出计数区间 `[start, endExclusive)`、静态写入位置、候选位和可用的波形值。`driverIndex` 指向同一缺口中 `staticDrivers.assignments` 的下标。未观测到的过程局部变量仍带 `unmapped`。条件分支、超出预算或未知边界保留静态缺口。

第 405 轮用 Verdi SDK、独立 FSDB 和 VCD 各跑 8 例。24 份报告共核对 138 个候选输入，MCP 和 Tcl 的缺口页与追踪原理图一致，Chromium 成功渲染 96 张图。`or_out[2] @2` 的三路数据位为 2、7、12，`mask[1]` 从 0 变为 1。`and_out[2] @5` 保留 X，`xor_out[2] @8` 保留 Z 且只使用第 1、2 路。第 413 轮用隔离安装的两个 VSIX，在 Linux VS Code 上右键添加 `mask[2:0]` 并跳到声明第 9 行，A 游标保持 tick 2。

第 410 轮在 CV32 的四个 FPnew 运算组逐位核对 `NV`、`DZ`、`OF`、`UF`、`NX`。Verdi SDK 和独立 FSDB 共 40 例，字段名与等价位号的节点、边和缺口逐项相等。MCP 与 Tcl 对照 360 个邻接页和 40 份原理图。以 `status_o.OF` 为例，查询点在 445000 ps，实际追到的 `temp_status[2]` 缺口在 tick 0。第 0 组的 `lane_status[2]` 采样为 0，`lane_masks[0]` 为 1。采样给出槽末值，实际迭代读到的值仍需执行记录核实。 [MCP 操作](RTL_TRACE_QUICKSTART.md#查看未转储的过程局部变量) · [测试激励](test/fixtures/trace/vcs_loop_reductions_tb.sv)

### 接回位选与整条总线

第 162 轮共 13,197 次续查，可达 92,091 个端点。提高每段时间节点、边和缺口上限后，原来的 433 个 `nodeBudget` 缺口全部消除。逐条复读 306 个未接合请求，其中 273 条在位选反馈环上把整条总线的值交给了单个位的请求，另有 33 条在 `csr_rdata_int` 上重复命中静态预算。修复位选并扩大静态预算后，第 169 轮共 13,736 次续查，未匹配降至零，复核 2,034,116 处链接。第 184 轮又核验了参数化生成树、枚举、结构体和按地址读存储器。

从 `trans_addr_q[2]` 的 435000 ps 查到 365000 ps，位值 `1` 续查 `[2]`，整字 `0x74` 续查 `[31:0]`。`waveformBindings` 现在按节点实际读取的范围保存两个路径。另在 [`x_packed_counter_tb`](test/fixtures/trace/x_packed_counter_tb.sv) 查询 `incr[0]` 和 `next_asc[7]`。VCS 在线、在线回放、FSDB 和 FSDB 加封存记录各自进行 4 次续查，5 处关系全部接回，整字 `00001110` 分别指向 `[7:0]` 和 `[0:7]`。在线续查可从保留的快照或归档取得窗口之前的取值。

### 生成树、实例参数和存储器读

[`vcs_generate_params_tb`](test/fixtures/trace/vcs_generate_params_tb.sv) 在同一设计中例化四路和三路生成树。对 13 个信号与时刻组合分别查静态驱动、FSDB 和带执行记录的时间图，共 39 份结果。`state.mode[2]` 对应结构体第 3 位，`state` 在 tick 2 的值为 `11000`。生成分支使用实际实例的参数和声明位置，外层信号允许跨生成作用域引用。

`dut.instr_rdata_i[2]` 在 425000 ps 的地址从 `0x8c` 变为 `0x90`。`mem[35]` 的 `0x293` 和 `mem[36]` 的 `0x18c58553` 在第 2 位都为 0，只有前者匹配整个读出字。报告的 `wordReads` 保留候选值与匹配依据。同一 tick 内缺少求值顺序时，时间关系保留 `sameTickUnordered`，置信度为 `possible`。

用 VCS UCLI 对原始构建和带探针构建各读取 27 个值，逐项相同。除法流水线的 `NUM_OUT_REGS` 为 1，FSDB 有 `out_pipe_ready[0:1]`。该样本的独立 KDB 返回 0，Verdi NPI 没有返回此参数值。重新运行有构建指纹的 `simv`，启动时通过 VPI 采集到 777 个实例参数，`NUM_OUT_REGS` 与 UCLI 一致。参数证据只适用于配套的波形、仿真构建和源声明。第 184 轮使用早期录制的波形，报告保留该轮缺口。

用 `native/vpi_execution.c`、`scripts/record-vcs-build.mjs`、`scripts/record-trace-run.mjs` 复录。新清单包含 777 个参数和 1,573 条变量记录。`src/vcs-parameter-bindings.ts` 将实例证据关联到对应会话。`out_pipe_ready` 的 `[0:1]` 与 VCS 一致，保留 KDB 的原始 `[0:0]` 供排查。修改版 VIDE 从打包枚举类型恢复元素宽度，显式区分循环和生成分支。用 [`x_enum_pipeline_tb`](test/fixtures/trace/x_enum_pipeline_tb.sv) 分别检查旁路和单级实例的 `ready`、`ops`、`op_o`。封存与普通 FSDB、在线和带封存记录的在线会话都得到 `op_o = 1001`。

### 从动态地址到镜像文件

VCS 对 CV32 testbench、解码器和控制器记录了 6,685 次赋值入口和 1,077 次值变化。VPI 的赋值位置容量从 1,024 调到 8,192。按源位置排序后检查同一行的歧义，保留不能唯一定位的入口。封存时用未开启这些监听的参考 FSDB 核对采样。外部 PLI 执行仍为 `unverified`，报告分别列出文件身份、入口、值变化和提交。

`src/rtl-memory-image.ts` 和 `src/rtl-runtime-inputs.ts` 使用源文件、运行参数及刺激文件的指纹核对 `$readmemh`。`src/wave-analysis-observations.ts` 在同一在线会话中按实际地址读取监测字，`src/rtl-execution.ts` 先核对完整字的变化顺序，再投影到所选位。三种模式经 MCP 和 Tcl 复查。

| 观测点 | 核验结果 |
| --- | --- |
| `mem[1][3] @0` | 地址在镜像之前，保留 `outsideImage` |
| `mem[35] @0` | 回调 #6 为 `0x13`，#14 为 `0x293`，与 `overlap.hex` 第 4 行相同 |
| `mem[38][9] @0` | 回调 #9 为 `0x13`，#17 为 `0x128293`，第 9 位变为 1，对应第 7 行 |
| 动态地址补采 | `idata[2]` 在在线 trace 中保留 `mem[35]`、`mem[36]` 等同槽候选。单一地址生成 `watchSignal`，多地址生成 `watchSignals`，随后 `vcsWatchPlan` 和 Tcl 结果使用同一顺序。`x_memory_image_tb.sv` 覆盖整字读取、位选择和地址切换。 |
| `idata[2] @425000 ps` | 回调 #1441，保留地址 35 和 36 的候选，整字对照到 35 |
| `apu_en_o @445000 ps` | 回调 #1737，Linux 桌面时间原理图包含 84 个节点和 113 条边 |

安装 Linux x64 的两份 VSIX，在隔离的 VS Code 1.124.2 中从 `wave_present_trace` 的镜像节点右键打开 `overlap.hex`，用活动编辑器路径和光标核对第 7 行。用 [`x_memory_image_tb`](test/fixtures/trace/x_memory_image_tb.sv) 验证在线缺失 `mem[36]` 时保留未采样状态，tick 5 的字节写入与 tick 0 的初值分开显示。 [可复现实验](RTL_TRACE_QUICKSTART.md#从存储器读数追到初始化文件)

### 延时门和归档回看

在 [`x_long_delay_tb.forwarded`](test/fixtures/trace/x_long_delay_tb.sv) 上从 tick 560 回看，VCS 在线、封存回放、FSDB 离线三方都得到以下上游路径。端口按 RTL 声明方向连线，只有单驱动、完整且相同的二值变化才标为与波形一致。端口别名的回调先后可以与 HDL 方向相反，图中保留原序号。第 355 tick 的 `data` 变化未改变已经排队的输出。

```text
enable @353 #718 → q @473 #723 → dut.d @473 #722
                   120 ns         ↓ 75 ns
                                dut.delayed @548 #895 → forwarded @548 #896
```

前台 MCP 和 Tcl 均通过 `wave_present_trace` 用保留会话打开时间图。小型长链在横向适配导致字号过小时改为纵向，节点中折行显示说明，悬停可查看完整文本。另在 Verilator 5.49 的 VCD、FST 中各核对 11 个自动查询和 5 个指定历史起点的查询。对比 Linux x64、QEMU Linux ARM64 和 Wine Windows x64 的 MCP 结果。

在 [`x_delayed_outputs_tb`](test/fixtures/trace/x_delayed_outputs_tb.sv) 中，`combined` 在 tick 21 的下降对应 `enable` 在 17 的变化，输入回调 #19，输出 #24。`data` 在 18 下降，对此门的结果已无影响。另一条反相路径在 20 上升。`gated` 在 21 转为 Z。上升、下降和关断分别按 HDL 固定延时重放，5 至 6 的短脉冲被滤掉。多次求值冲突、初值不清或重放与输出矛盾时保留候选。`driveDelay` 记录输入求值时刻、方向、飞秒数和能核验的回调对。

在 [`x_long_delay_tb`](test/fixtures/trace/x_long_delay_tb.sv) 中，`enable @353` 经过 120 ns 到 `q @473`，再经过 75 ns 到 `secondary @548`。把游标移到 560，依然能追到 353。明确从 353 开始时缺少求值前的状态，根边保留候选。`masked` 的 `busy` 输入连续翻转 231 次后保持为 1，`permit @241` 经过 175 ns 产生 `masked @416`。VCS 的在线、回放和 FSDB 离线模式以及 Verilator 5.49 的 VCD、FST 样本均核对了实际求值时间和方向。

在 [`x_deep_contention_tb`](test/fixtures/trace/x_deep_contention_tb.sv) 中，两个冲突区间之间翻转无关信号 5,000 次。仿真停在 tick 5020，4,757 个快照已移出内存，`discardedEvents` 和 `missingOrdinals` 均为 0。回看 tick 7 得到保持区间 6 到 8，来源是 tick 3，先后在 5、6 发生驱动变化。回看 5018 得到区间 5017 到 5019，来源是 5014。查询 6 到 9 可从回调 #11 进入原理图并定位第 16 行。模拟归档第二块写入失败后，仿真仍到达结束点。2,700 条事件中报告丢失 652 条，保留最后 2,048 条的序号与窗口覆盖。

在 [`x_dense_contention_tb`](test/fixtures/trace/x_dense_contention_tb.sv) 中，目标 `q` 自身翻转 5,000 次。回看 tick 5018，三种模式均找到 tick 5014 的争用及 5016、5017 的驱动变化。区间延长到 5020 后还可见 5019 的交接。自动历史或从 0 开始的密集历史允许在最后一次变化附近重新取样，`focusedHistory` 给出实际起点。核验前缀时发现 tick 1 对 `forced_q` 的强制赋值，即使它的波形与 `q` 一致也保留强制驱动语义。显式从 1 开始且记录不完整时返回 `incompleteHistory` 与 `unresolved`。

循环后的写入难以从 `initial` 中的文字延时算出时刻。用 `wave_trace_contention_range` 查询 5014 到 5020，`opposing`、`enabled`、`data`、`enabled` 的输入变化依次定位到第 19、20、21、22 行。每个输入都核对 VCS 语句入口的右值、写入范围、唯一的输入变化回调和波形。`data` 的入口 #35015、变化 #35016 对应争用采样 #35017。图中这条连接保留 `consistentWithObservations`，外部 PLI 的执行状态保留 `unverified`。

### 在线、回放与离线核对

| 检查 | 结果 |
| --- | --- |
| VCS T-2022.06-SP2 点查 | 42 个工程的 451 组查询和 5 个附加工程的 93 组查询通过。比较每个 X 的来源、驱动交接、监测缺口与回调。用 `maxCauses: 1` 逐页还原，并经 Tcl 调用相同工具。 |
| 从 tick 1 开始查区间 | 42 个工程的 143 组区间，在线、回放、离线共 429 份响应逐项一致，另用 Tcl 复核 429 次。按 `maxOnsets: 1` 复读 258 页，并从区间记录打开 122 张在线争用图。 |
| 从 tick 0 开始查区间 | 另查相同的 143 组区间。在线与回放一致。25 组离线 FSDB 在首个在线回调之前额外记录了一次尚未稳定的初始 X。逐项核对后，差异限于这一次 `unresolved` 和 `scannedOnsets` 的计数。 |
| 争用原理图 | 13 个专门样本的 121 个回调在三种模式共生成 363 个 `wave_present_trace` 结果。另在 42 个工程的 125 路信号上复查离线区间中的 98 个回调。比对回调序号、驱动和控制输入、开关路径、force/release 和源码位置。 |
| 逻辑门 | 104 个观测点在三种模式得到 312 组结果，核验 360 个驱动及 309 条带回调顺序的因果关系。294 组得到 `orderedContinuousCause`，17 组没有观察到变化，1 组执行证据不全。同一回调对应多条门赋值时列出关联行。 |
| 过期与不兼容输入 | 过期会话、旧分页游标、错误方向的位段和超出保留范围的时刻均返回错误。更换仿真运行目录后，MCP 与 Tcl 的区间和原理图核对均拒绝使用不匹配的日志，原视图保留。 |
| 报告 | 22 个样本共 67 个观测点，三种模式共导出 201 份报告。分批复读结构化图并在 Chromium 渲染 618、240、165、126、141 张 Mermaid 图，共 1,290 张。持续冲突样本的 80 条驱动变化分布在 21 张 X 分图中。 |
| CV32 APU | 在 FSDB 在线、回放、离线及 VCD 离线中复核 3 路信号，12 组 MCP 和 Tcl 结果一致。`apu_en_o` @ 445000 ps 经过第 3023 行回到 `apu_en` 第 1040 行的求值 #160、提交 #161，连续赋值的输入和输出回调为 #164、#165。 [执行探针和时序](#2026-12-27-从波形变化定位到执行写入) |

### 前台和平台验证

新增两组前台操作。跨端口延时图经 `wave_present_trace` 和 Tcl 打开，另在 `x_dense_contention_tb.q` 将 A、B 分别设为 5020、5017。区间查询和原理图都能跳到第 21 行，右键菜单可定位 `data` 源码，添加扇入可见四个输入。模拟 VCS 启动前等待 6 秒，原来 5.55 秒超时，调整首次取样的启动时限后 7.19 秒进入暂停状态。VCS 首次取样时限为 60 秒，常规交互为 5 秒。

在隔离的 Linux x64 VS Code 1.124.2 安装 Wave Workbench 0.9.33 和配套 VIDE 1.3.0，分批加载本轮构建验证 14 组前台操作。暂停与退出后可打开第 5 tick、回调 #6 的争用图。按位选择 `q[2]` 可添加 `data[2]`。A=9、B=6 时，离线、保留在线和核对封存记录三个菜单都以 6、9 为首尾，打开回调 #11，跳到第 14 行。长记录样本中同一操作跳到第 16 行。右键菜单可添加 `d1[3]`、`high_en`、`enable_b` 和 `gate_enable`，并跳到开关、控制、门与释放语句。用 Shift+F10 打开 force 的菜单并跳到第 16 行。

CV32 实例的时间图标题显示 `cv32_apu_overlap_tb.mem[38][9] @ 0`，从右键菜单定位到 `overlap.hex` 第 7 行。再追 `idata[2] @425000`，检查切换后的 ALU 图包含 84 个节点、113 条边。

Linux x64、QEMU 中运行的 Debian ARM64 和 Wine Windows x64 均通过 VS Code 双包 VCD 与 FST 冒烟。`owner_q` 均返回 16 条赋值、34 个时间节点、43 条边和 19 个端点。另复查读取器、IPC 和 MCP。原生 Windows 和 macOS 桌面安装与运行仍待复验。

**复现**　在 Linux 配置 VCS、Verdi、构建好的原生后端与修改版 VIDE 后，在 Wave Workbench 根目录运行以下命令。真实 VCS 集成测试会在临时目录重新编译样本和 VPI 库。VIDE 工作区另执行 `cargo test --locked --offline --workspace -- --test-threads=4`，通过 765 项，忽略 9 项。 [环境变量与样本说明](test/fixtures/trace/README.md#live-x-sources-and-driver-history) · [桌面验证入口](RTL_TRACE_QUICKSTART.md#在桌面-vs-code-验证-vsix)

```sh
npm run typecheck
npm run build
WAVE_TEST_VCS_LIVE_X=1 node --test test/live-x-trace.test.js
node --test test/trace-fixture.test.js test/wave-trace-presentation.test.js
cargo test --manifest-path native/Cargo.toml --locked --offline
```

## 2026-12-29 从一个信号追踪 X 来源和持续争用

在 Linux x64 上使用 Wave Workbench `858e430` 和修改版 VIDE `e906df06` 的工作树。VCS T-2022.06-SP2 生成 KDB、顺序 FSDB 和 VPI 执行记录。每个用例单独运行参考仿真和在线仿真。通过 `wave_trace_x_causes` 查来源，`wave_trace_x_fanin` 查扇入，`wave_trace_signal` 汇总静态上下游、时间图和执行证据。`wave_trace_graph_page` 可按 `xCauses`、`xDriverChanges`、`xGaps` 分页读取。 [复现命令和样本](test/fixtures/trace/README.md#live-x-sources-and-driver-history) · [界面与报告](RTL_TRACE_QUICKSTART.md#找出信号为什么变成-x)

| 检查 | 实测结果 |
| --- | --- |
| 40 个 VCS 用例，396 组信号、时刻及变化序号 | 逐项比较在线采样摘要、在线回放及离线封存记录。396 组回放回调匹配，来源、持续期间的驱动变化和缺口逐页相等。MCP 与 Tcl 使用 `maxCauses: 1` 续查，详情和图表一致。 |
| 5 个补充用例，93 组查询 | 校验升序、降序和位段上的相邻位 force、同值 force、release 及持续争用。另查 34 个时间范围，逐项拼回 `maxOnsets: 1` 的结果，与整段查询一致。 |
| 纯波形与时钟采样 | VCS 的 VCD 及由它转换的 FST 均从 `active[1]` @ 4 回到 tick 3 的 4 个候选。VCS FSDB 的 `clocked_x` 在 tick 5 采到的 `clock_data` 回到 tick 4 的 `initial`，同时保留赋值位置。 |
| 总线与目标位 | `x_vector_force_tb.q` 在 tick 5 的第 5 次变化对应 `q[2]` 第 1 次变化。使用 `waveformChangeOrder` 对该位查活跃扇入，回调仍为 #13，`rootChangeOrder` 保留 5。 |
| 导出与复读 | 8 个用例生成 33 份在线、回放及离线报告。Chromium 中解析 267 个 Mermaid 文件，渲染其中 35 个 X 图。单次持续争用中的 80 条驱动变化在 21 张分图中保留边界连接，完整列表在 `x.md`。 |

**读图示例**　`x_held_driver_tb.q` @ 6。初始 `first` 驱动 1，tick 3 的 `opposing` 打开反向驱动，回调 #3 报告冲突。tick 5 的 `second` 也开始驱动 1，tick 6 的 `first` 退出，回调依次为 #6、#9。后两次事件的总线读回都为 X。只查看总线变化会漏掉这两次交接。若记录缺少相应位的驱动监视，报告列出证据缺口。

静默 MCP 使用独立 FSDB 读取器打开该样本，关联 KDB 与执行日志。后台报告的时间图有 5 个节点、4 条边、0 条时间缺口。外部 VCS PLI 的执行环境仍属 `unverified`。两个静态方向均保留 `unresolvedRelations`，后台查询失败数为零。`executionReplayMatch` 只核对已记录回调，源码和构建校验单独报告。

**固定延时的核对**　在同一份 FSDB、KDB 和执行日志上对照修改前后的 VIDE 与 Wave Workbench。`q` 的静态 Driver 中 `unresolvedProceduralTiming` 从 3 处降至 0 处。逐个查询输入信号，MCP 后台任务和 Tcl 返回相同的驱动状态。下表是用实际变化时刻与 RTL 固定延时及赋值结果做的交叉核对。`active` 的证据等级为 `consistentWithObservations`，单凭时间吻合无法证明仿真器执行过该语句。

| 查询 | 变化 tick | 对应源码 | 核对结果 |
| --- | --- | --- | --- |
| `x_held_driver_tb.opposing` @ 6 | 3 | 第 11 行 | 与第 15 行的 tick 9 写入区分 |
| `x_held_driver_tb.second` @ 6 | 5 | 第 12 行 | 对应第二个高电平驱动接入 |
| `x_held_driver_tb.first` @ 6 | 6 | 第 13 行 | 对应第一个高电平驱动退出 |
| `x_cause_class_tb.clk` @ 2、4、5、6 | 2、4、5、5 | 第 25、27、28、28 行 | 游标移到保持区后仍指向上一次写入 |

在 `wildcard_tb.result[0]` @ 2 的 VCD 和 FSDB 中都经过 modport 找到 `link.data[4]`。第 19 行 `#2` 的 `initialOffsetFs` 为 `"2000000"`，未解析赋值列表均为空。VCD 的静态覆盖为 `resolvedWithinScope`，FSDB 的外部 PLI 校验缺口使覆盖为 `partial`。

**安装版操作**　在隔离的 Linux VS Code 里安装两份 VSIX。从「追踪」选择在线 X 来源，验证暂停在 tick 6 时读取仿真快照，A 游标位于 tick 2。结束会话后用保留快照再次生成报告。用向量案例从 `q` 第 5 次变化选择 `q[2]`，跳到第 13 行，并把 `q[2]` 和 `data[2]` 加入波形。

## 2026-12-27 从波形变化定位到执行写入

**目标信号**　`cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o`。在 `overlap.fsdb` 和 `overlap.vcd` 的 445000 ps，输出由 0 变为 1。第 3023 行连续赋值使用 `deassert_we_i ? 1'b0 : apu_en`。同一个 tick 内的执行记录给出了以下顺序。

| 记录序号 | 观测 | 对根信号的意义 |
| --- | --- | --- |
| 157 | 指令变为 `0x18c58553` | 进入本次译码 |
| 158、159 | `cv32e40p_decoder.sv` 第 226 行求值并写入 `apu_en = 0` | 默认值 |
| 160、161 | 同文件第 1040 行求值并写入 `apu_en = 1` | 选中分支的写入 |
| 164、165 | `apu_en` 变化，随后 `apu_en_o` 变化 | 依次代入采集到的输入，右式变为 1 并保持到输出变化 |
| 167 | `deassert_we_o` 再次写入 0 | 该信号上次变化在 85000 ps |

`wave_trace_signal` 对 `apu_en` 给出 `recordedCommit`，对 `apu_en_o` 给出 `orderedContinuousCause`。时间图的 `callbackOrder`、`continuousCause` 和上游 `sourceWrite` 可分别查到输入和输出回调、写入位置及序号。该归因要求单个可解析的无延迟连续驱动，回调与波形匹配且足以按顺序重算右式。多驱动、延时或缺少输入记录时保留证据边界。[操作和查询参数](RTL_TRACE_QUICKSTART.md#从执行记录或在线仿真生成报告)

**仿真核对**　VCS T-2022.06-SP2 记录 `apu_en` 的 4 个和 `deassert_we_o` 的 5 个过程写入点。原构建与插桩构建在不同目录中运行同一 `overlap.hex`，启用 `+dispatch_cases +fsdb+sequential +fsdb+delta`，两者都输出 `CV32_APU_OVERLAP_PASS`。两份 CSV 各 287 行，逐字节相同。重复运行的执行记录也逐字节相同。编译工具在原构建和插桩构建都记录了 `cfs_ident_exec` 异常，主编译完成并产出可运行的仿真程序和 KDB。

用 `wave_diff` 分批核对 0 至 2915000 ps 的全部数字信号，FSDB 的 10,084 路和 VCD 的 3,787 路均无差异。FSDB 目录还包含 TB 字符串 `image`，单独记作不支持的类型。`seal-vpi --reference-wave` 用未插桩的参考波形检查探针目标的完整变化。另用 `vcs_late_continuous_callback_tb.sv` 核对同一 tick 的多次变化。普通 FSDB 缺失中间变化时封存失败，开启顺序和 delta 记录后通过。独立读取器和 Verdi SDK 分别核对。

**工程与入口**　从 KDB 恢复了 59 个编译根、60 个文件、两个包含目录、宏和时间单位。只提供缺少顶层与默认时间单位的 filelist 会报告构建差异，补齐 `-top` 和 `-timescale=1ns/1ps` 后各入口均匹配。Verdi 并发读取 `kdb.elab++` 时会创建并删除 `.lock`，此次对照的 22 个文件内容和时间戳一致。工程指纹忽略临时读锁，继续检查设计文件变化。

静默 MCP 与 Tcl 分别查询三个信号的 FSDB、VCD、在线执行和记录回放。Linux x64 安装版 VS Code 分别从前台追踪菜单、命令面板和 MCP 打开报告，点击上游写入跳到第 1040 行。把 A 游标放在 185 ns，在线仿真步进 45 个时钟后暂停，在线菜单生成的报告使用 445 ns。离线执行记录菜单沿用 A 游标。

### 带执行记录的长任务

`wave_trace_signal` 使用 `background: true`、`historyStart: "auto"`、`maxDepth: 3`、`maxSignals: 256`、`maxAssignments: 512`，指定 `executionLog` 和 `reportDirectory`。记录时间、Driver 和 Load 三个方向的续查数为 9,451、1,875、1,853，待查与查询失败均为零。时间图共有 93,904 个节点、537,107 条边和 92,115 个端点。

`coverageComplete` 为 `false`。3,550,631 条时间缺口记录中，135,404 条已接到其他分支，306 条未匹配，3,414,921 条未解决。主要集中在初始时刻缺少变化、事件先后或触发证据。静态图还保留未解析连接、缺少波形和无法继续推进的入口。任务完成度和因果证据完整度分别报告。

| Linux x64，Node 24.14，同一波形和记录 | 进入导出时 RSS (MiB) | 宿主峰值 RSS (MiB) | 耗时 (s) | 导出期间相邻状态回包最长间隔 (s) |
| --- | ---: | ---: | ---: | ---: |
| 对照版本，V8 老生代上限 12 GiB | 6,977 | 9,732 | 979.0 | 24.646 |
| 限制缓存、复用缺口记录、按需生成图页，默认堆 | 2,238 | 4,017 | 924.8 | 4.255 |

按约 1 秒轮询一次，表中是单次端到端观测，包含查询和文件写入。保留最近 64 个展开查询，按内容和深度相等检查复用重复记录，按页生成并压缩复用的图源。两次 `timing.json`、`drivers.json`、`loads.json` 的 SHA-256 前缀分别相同，为 `bd50fd34ef02`、`2baa66bf755a`、`c001a41b4463`。15,072 张分图和 4,171 份分项 Markdown 也逐字节相同。比较范围排除改为纵向布局的总览和包含总览的首页。

## 2026-12-27 单信号长任务

在 Linux x64 的 VS Code 1.124.2 安装 Wave Workbench 0.9.33 和修改版 VIDE 1.3.0。用「追踪 → 追踪全部可达分支并导出…」选择输出目录，检查任务通知、Markdown 预览与源码跳转。`owner_q` 跳到 `trace_tb.sv` 第 47 行。RV32A 的 `hart_q[0:0]` 在进度通知中取消后，输出目录已清理，再次执行后跳到 `rv32a_atomic_adapter.sv` 第 747 行。CV32 APU 的 `apu_en_o` 跳到 `cv32e40p_decoder.sv` 第 3023 行。后者从点击菜单到打开源码用时 506.79 秒，扩展宿主采样峰值 2,837 MiB。

静默 MCP 使用已接入设计的波形，`wave_trace_signal` 传 `background: true`、`maxDepth: 3`、`maxSignals: 256`、`maxAssignments: 512`、`historyStart: "auto"` 和 `reportDirectory`。`wave_trace_job` 返回每个方向的续查次数，`action: "result"` 与 Tcl `waveTool` 取得的任务结果逐项相同。逐页读取所有时间端点，并与导出 JSON 的顺序和内容核对。

| 根与 tick | 时间续查 | Driver 续查 | Load 续查 | 时间节点 | 时间边 | 时间端点 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RV32A `hart_q`，380000 | 637 | 99 | 89 | 11,161 | 28,628 | 10,773 |
| CV32 APU `apu_en_o`，445000 | 9,147 | 1,875 | 1,846 | 91,729 | 440,382 | 89,952 |

两组查询的三个方向均为零待查、零查询失败。相同参数下，自动遍历与每批最多 64 段的手动续查得到的 `timing.json`、`drivers.json`、`loads.json` 的 SHA-256 分别相同。RV32A 菜单使用波形记录的完整 `[0:0]` 名称，静态两方向分别续查 100、90 段。表中 RV32A 使用省略范围的路径。

CV32 APU 默认单段 1,024 条缺口记录触发 `gapBudget`。长任务将默认值调到 16,384 后，保留的时间缺口记录从 599,391 增至 663,581，时间节点、边和端点数量相同。时间续查队列耗尽，静态结果仍报告 `unresolvedRelations`、`waveformUnavailable` 和 `noProgress`。`complete` 与 `coverageComplete` 均为 `false`。前台菜单和静默 MCP 使用新的单段预算，三份 JSON 逐字节相同。时间、上游、下游详细报告分别有 1,286、326、387 页。

旧实现用默认 Node 堆时在第 784 个 Load 续查处触发 `memoryBudget`，保存了 394 个待查入口。扩大堆后测得长任务进程峰值 4,080 MiB。对单次静态遍历中结构完全相同的控制条件、输入与编译元数据复用引用，默认堆下峰值为 2,897 MiB，耗时 566.84 秒。两次完整导出的三份图逐字节相同。数字为宿主进程的 `VmHWM`，VIDE 和读取器各自占用额外内存。

**其他入口**　`wave_static_open` 接入仲裁器的 Verilator JSON 和 filelist，纯 RTL 作业在深度 1 续查 12 次。限定一次续查后从游标恢复得到同样的图规模。VCS 在 `fsm_stuck` 的 145 ns 时钟沿暂停，继续步进至 235 ns，分别查 145 ns 和 230 ns 的 `state` 与 `req`。离线、在线和在线叠加已封存执行记录共 12 次任务。`state` 在 145 ns 第 42 行提交，序号 134，`req` 在第 41 行提交，序号 131。三种模式的最近变化和写入记录一致，Tcl 读取的任务结果与 MCP 相同。

## 2026-12-27 分支判定和实际提交

`test/compare-wave-mcp.py --rtl --protocol` 分别用源文件列表和 `.f` 编译五个示例。显式设定 `WAVE_WORKBENCH_WAVE_MCP_PYTHON=native` 时，Workbench 走 Verilator 与修改版 VIDE 的独立路径。腾讯 `c1fdbf0` 作参考，100 次驱动位置集合核对通过。356 次守卫对照中 342 次相同，另外 14 次落在 `fsm_stuck`、`xprop` 第 56 行的 `default`。命中显式项时，独立路径将默认项排除。

138 个追踪根的值都相同。其中 52 次选中同一行，6 次选中相同的多位写入集合，64 次在保留的多个候选中找到参考行，16 次选中的行有差异。用下列 VCS 回放区分稳定值下的守卫、最近变化和同值写回。

| 信号和查询时刻 | 波形变化 | VCS 探针和 VPI 回调 |
| --- | --- | --- |
| `fsm_stuck_tb.dut.state`，230 ns | 145 ns 从 `00` 变为 `01` | 第 42 行提交 134。用 `00` 检查分支，守卫成立，右值为 `01` |
| `fsm_stuck_tb.dut.req`，230 ns | 145 ns | 第 41 行提交 131 |
| `crc_diff_tb.dut.capturing`，390 ns | 25 ns | 第 45 行提交 25 |
| `xprop_tb.dut.shreg`，390 ns | 375 ns | 第 45 行提交 378 |
| `xprop_tb.dut.shift_ticks`，210 ns 和 230 ns | 210 ns 变为 `000` | 第 34 行提交 208。225 ns 第 41 行再次写 `000`，提交 227 |

VCS T-2022.06-SP2 用 `-full64 -sverilog -debug_access+all -kdb -timescale=1ns/1ps` 分别编译原始与插桩设计。`wave_execution_map` 采集操作数和 NBA 调度，`generate-vcs-nba` 生成探针，`seal-vpi --reference-wave` 核对原始波形。`wave_diff` 按事件比较每个示例的参考 FST、原始 VCD 和插桩 VCD。每例选取 8 路信号，24 路均完成，差异与读取问题为 0。两版 VCS 的逐信号回调顺序相同，三个示例分别有 91、510、170 条记录。16 次带日志的 `wave_trace_signal` 中 15 次得到 `recordedCommit`，1 次得到 `recordedSameValueWrite`。Tcl 对照每次的摘要和总览图。

独立 KDB 读取器补充标量 ANSI `output reg` 的类型记录，要求声明与端口对象互相对应。`fsm_stuck` 的 `req` 以及 `clock_liberty_bank_tb.sv` 第 2、8、16 行均与 Verdi NPI 的 `npiReg` 相符。独立的 VCS-MX 成员定位用例同时复核 VHDL 嵌套声明。

## 2026-12-27 大报告与窗口路由

在未分页的 CV32 APU 导出中，时间报告约 371 MiB，两个静态报告分别约 133 和 166 MiB。导出改为分段生成并按字节和图数分页，保留源码行、图围栏、前后页与跨页的续查链接。小型仲裁器的 16 张静态图和 29 张时间图仍可在各自的单文件报告中查看。

取同一次实际导出的 1,286 份时间 Markdown 和导航页做独立重组测试。两次得到 419,092,072 字节，SHA-256 一致。分段后额外堆占用从 837 降至 6 MiB，进程峰值从 1,029 降至 375 MiB，最长计时器阻塞从 2,216 降至 30 ms。首次输出从 2,219 增至 4,187 ms，总用时从 4,792 增至 6,351 ms。这组数字仅度量报告处理。

在 Linux 上让宿主的 `wave_list` 延迟 3.5 秒。旧桥在 3,246 ms 返回游标失效，宿主收到 0 次续查。按游标中的进程号定位唯一注册后，耗时 257 ms，宿主收到一次续查。多窗口、损坏注册、无响应窗口、取消和退出清理继续由 `scripts/smoke-mcp.mjs` 检查。

## 2026-12-27 全芯片和混合语言分歧追踪

Linux x64，VS Code 1.124.2，Wave Workbench 0.9.33 与修改版 VIDE 1.3.0，VCS / Verdi T-2022.06-SP2。使用独立安装目录，前台 MCP 通过扩展宿主运行。静默 MCP 另开进程。

### 全芯片外部覆盖

Earlgrey 的 `chip_sw_cv32e40p_dsp_smoke_vseq` 以种子 1 运行两次，使用同一个 `simv.daidir`。目标为 `tb.dut.top_earlgrey.u_cv32e40p_dsp.u_core.u_core.core_i.id_stage_i.decoder_i.apu_en_o`。基准组在三个观察点读到 `1 → 1 → 1`。注入组用 UCLI 在 3,706,235,701 ps 强制为 0，1,000 ps 后强制为 1，再过 10 ps 释放，读到 `1 → 0 → 1`。两次均在 3,727,531,701 ps 完成，FPU 接收和返回各 8 笔，UVM_ERROR 和 UVM_FATAL 均为 0。

`wave_diff_trace` 只比较上述信号，每侧设置 `maxDepth: 3`、`maxSignals: 256`、`maxAssignments: 512`。前台传 `show: true` 和 `apply: true`，打开两个编辑器及原理图。静默比较另加入先前存档的正常运行。两端都返回首分歧 `3706235701000 fs`，各自的 A 游标和 `First divergence` 标记落在 tick `3706235701`。

| 调用 | 首次 MCP | 同宿主 Tcl 复查 | 值分组（从 0 编号） |
| --- | ---: | ---: | --- |
| 前台两次运行 | 60.71 s | 12.73 s | `1 → [0]`、`0 → [1]` |
| 静默三次运行 | 60.95 s | 12.19 s | `1 → [0,1]`、`0 → [2]` |

前台和静默的四张代表图各有 40 个节点、56 条边、35 个可跳转源码位置。两组 Tcl 重查与 MCP 的比较对象和相应原理图逐项一致。`comparison.complete` 为 `true`，外层 `complete` 为 `false`，部分上游依赖缺少观测。

复核 `cv32e40p_decoder.sv` 第 3023 行 `assign apu_en_o = (deassert_we_i) ? 1'b0 : apu_en`。修改版 VIDE 识别四态 ANSI 输出变量上的无延迟连续赋值。两侧游标均读到 `deassert_we_i=0`、`apu_en=1`。静默 `wave_trace_signal` 报告基准侧算得 1、实测 1，注入侧算得 1、实测 0。`cursorDrive.status` 分别为 `matches` 和 `differs`。两份 FSDB 的写入归因仍为 `unresolved`。外部覆盖的独立证据来自 UCLI 命令和读回日志。

另用两份提前停止的 FSDB 单独测量默认深度的索引开销。逐侧启动 VIDE 用 156.54 s 和 156.59 s，复用同一 KDB 对应的空闲索引用 117.86 s。三次输出的 SHA-256 均为 `e388f793843241cc8e8eee8d7898eba5ac0dfa0f975152c1a94fe22d45fb1155`。上表用的是完整跑完的仿真和显式的局部查询预算。

### VCS-MX 混合语言

使用 [SystemVerilog TB 与 VHDL DUT](test/fixtures/trace/README.md#vcs-mx-with-a-systemverilog-testbench-and-vhdl-dut) 交换多路选择器的数据输入。`mix_tb.u_leaf.Q` 在 3 ns 首次分歧，参考侧为 1，另一侧为 0。两侧各有 9 个节点、8 条边和 3 个源码映射。前台首次查询 16.97 s，Tcl 复查 16.63 s。静默 `VCS-MX exposes` 回归验证相同分歧、分组及文件。

参考侧 A 游标在 tick 3500，最后一次赋值变化在 tick 3000。Markdown 预览点击 `mix_leaf.vhd` 第 17 行，编辑器实际打开该源码行。负载为第 21 行。另一侧保持 0，最近一次可见变化对应复位赋值。Verdi Behavior Trace 给出成员分组和观测值，缺少逐边事件时序，图保留部分覆盖标记。

## 2026-12-27 续查报告与离线图页

`wave_trace_resume` 以 `reportDirectory` 导出当前方向从首段到本批结束的所有图页。最小 FST 从 `maxDepth: 1`、`followContinuations: 0` 起步，上游和时间图分别续查 13、24 段，待查入口均降为 0。分别用不存在的目录触发失败，再用同一游标重试。静默 MCP 和 Tcl 都成功归档，重开文件后逐项对照页数和可点击的 RTL 行。

RV32A `hart_q` 从 tick 380000 回溯至 tick 355000。按每批 64 个入口继续展开，各批逐页比较时间图端点与磁盘 JSON。三张图的可查队列均已耗尽，查询失败数均为 0。

| 方向 | 累计续查段 | 节点或信号 | 边或赋值 | Mermaid 页 |
| --- | ---: | ---: | ---: | ---: |
| 时间因果 | 637 | 11,161 | 28,628 | 99 |
| 上游 Driver | 99 | 246 | 1,134 | 6 |
| 下游 Load | 89 | 380 | 1,131 | 13 |

最终时间图共 10,773 个端点。时间图仍记录 `staticFrontier`、`missingObservations` 和 `unmatchedContinuation`。两张静态图仍有 `unresolvedRelations` 和 `waveformUnavailable`。可继续查询的分支数与因果证据完整性分别报告。

## 2026-12-27 导出与离线复读

在独立的 Linux x64 VS Code 1.124.2 安装本地 Wave Workbench 0.9.33 与修改版 VIDE 1.3.0。使用包内进程。四个工作区先查深度 3 的局部图，再从前台 `wave_trace_signal` 以默认续查预算、`preview: true` 和 `reportDirectory` 导出。表中耗时包括前台预览请求。关闭宿主后重新解析磁盘上的 JSON 和 Markdown，并按 `endpointCount` 核对 `timing.json` 全部端点。

| 信号 | 首次 Driver (ms) | 导出 (s) | 最近变化 tick | 时间节点 / 边 | 已存端点 | 上游 / 下游信号 | 待续查（时间 / 驱动 / 负载） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FST 仲裁 `owner_q` | 399 | 1.50 | 3 | 34 / 48 | 19 | 18 / 2 | 0 / 0 / 0 |
| CV32 APU `apu_en_o` | 4,022 | 14.91 | 445000 | 770 / 972 | 595 | 792 / 646 | 214 / 230 / 176 |
| RV32A `hart_q` | 2,315 | 8.45 | 355000 | 1,904 / 4,410 | 1,836 | 232 / 324 | 107 / 20 / 17 |
| Earlgrey `apu_en_o` | 40,472 | 102.27 | 3706231701 | 427 / 544 | 379 | 559 / 545 | 60 / 211 / 134 |

四组 `complete` 都为 `false`。仲裁已走完可查询路径，仍有同刻顺序等证据缺口。APU 和 RV32A 每个方向走到 64 次续查。全芯片触及时间预算，端点和待续查数随时间预算内的实际进度变化。四组另开窗口，复核 A 游标切换、追踪菜单、图表预览与源码跳转。

两组 VCS 写入样本各导出离线、在线暂停和回放三份报告。在 tick 4 核对整总线和两个位选，共 18 次前台 MCP 和 18 次 Tcl 单信号查询。每次比较写入、来源行、求值序号、位段及图源，另核对静默 MCP 基线。同范围 NBA 回放跳到 `same_range_tb.sv` 第 13 行，嵌套拼接跳到 `packed_concat_tb.sv` 第 18 行。前者图覆盖已满足，合并写入中的中间提交仍有观测缺口，保留 `coverageComplete: true` 和 `complete: false`。

运行 [快速入门](RTL_TRACE_QUICKSTART.md#通过-mcp-导出图和报告) 可生成最小样本。`test/trace-fixture.test.js` 覆盖多页图、取消和失败清理、并发请求。`test/mcp-headless.test.js` 经静默 MCP 和 Tcl 导出后关闭进程并复读文件。`test/fixtures/trace/smoke-ide.cjs` 核对 FST 报告和编辑器。

## 2026-12-27 全芯片索引优化与平台验证

在同一 Linux x64 主机上对 `tb.dut.top_earlgrey.u_cv32e40p_dsp.u_core.u_core.core_i.id_stage_i.decoder_i.apu_en_o` 各启动三次新进程。使用同一 FSDB、VCS KDB、1,485 个编译根和 1,611 个文件。以首次查询为冷启动，重复查询为热查询，未清理操作系统文件缓存。RSS 取独立 VIDE 服务进程的 `VmHWM`。

| VIDE 预处理实现 | 三次首次 Driver (ms) | 三次重复 Driver (ms) | 三次峰值 RSS (MiB) |
| --- | --- | --- | --- |
| 保存完整 token 轨迹 | 55,288 / 55,439 / 55,468 | 148 / 159 / 121 | 5,337.36 / 5,339.18 / 5,337.74 |
| 按需生成宏展开轨迹 | 39,972 / 40,295 / 39,849 | 115 / 113 / 117 | 3,152.11 / 3,154.90 / 3,154.72 |

首次查询中位数降低 27.9%，峰值 RSS 中位数降低 40.9%。只查 include 和指令时，Slang 保留语法树并提取指令。查询宏来源时按编译单元共享完整展开轨迹。对照六轮的 17 份结果，归一化会话游标后，静态查询、单信号首段、报告、图源及分区内容一致。修改版 VIDE 的 `cargo test --offline --locked --workspace --all-targets --no-fail-fast` 通过 752 项，忽略 6 项。

Linux arm64 在 QEMU 用户态、Windows x64 GNU 在 Wine 11 中分别执行本平台 Node、VIDE、原生读取器与 Tcl。两边原生测试各 23 项通过、1 项忽略。各完成 21 次静默 MCP 调用，覆盖无波形静态会话、VCD/FST、路径、分页、续查和 Tcl。两种波形的单信号时间图各为 34 节点、48 条边、19 个端点，磁盘归档一致。Windows 路径比较统一了 `file:///z:/`、`file:///Z:/` 和 `file:///z%3A/` 的盘符形式，保留其余路径的大小写和 URI 边界。修复前仲裁的上下游各有 7、1 个信号，复测为 18、2 个。

Linux x64 原生和 Wine 下的 Windows x64 VS Code 1.124.2 均通过 `scripts/smoke-rtl-trace.mjs` 双 VSIX 安装测试。两格式固定参数的 `wave_trace_context` 均为 34 节点、43 条边、19 个端点。原生 Windows 和 macOS 桌面仍需复验。

## 2026-12-27 配套 VSIX、图表与性能预算

在 Linux x64 的 VS Code 1.124.2 隔离目录安装 Wave Workbench 0.9.33 和本地修改版 VIDE 1.3.0。逐文件对比安装结果与包内容，VS Code 改写的 `package.json` 除外。使用包内 VIDE、Tcl 和原生后端。测试时波形和设计已打开，每次调用重新启动 MCP stdio 客户端。最小工程使用 Verilator FST 和 JSON，另外三组使用 VCS FSDB 和 KDB。

| 信号 | 首次 / 重复 Driver (ms) | Load (ms) | 首次 / 重复时间图 (ms) | 每次时间图窗口数 | 热时间图节点页 (ms / B) | A 游标处理 / 两帧 p95 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 仲裁 `owner_q` | 404 / 274 | 263 | 301 / 272 | 3 | 251 / 5,427 | 3.1 / 33.9 |
| CV32 APU `apu_en_o` | 4,340 / 304 | 468 | 352 / 317 | 2 | 259 / 13,226 | 2.9 / 33.8 |
| RV32A `hart_q` | 2,776 / 353 | 860 | 406 / 351 | 3 | 257 / 14,420 | 4.3 / 33.9 |
| Earlgrey `apu_en_o` | 57,228 / 329 | 1,385 | 1,595 / 334 | 3 | 254 / 17,314 | 2.9 / 33.9 |

`maxDepth=3`、`maxSignals=256`、`maxAssignments=512`，使用 `output=paged` 获取快照，再取最多 128 个节点。窗口数按 `wave-backend` 的 `query` 请求计，含缓存命中。每组用 Webview 的 A 输入框在两个值不同的时刻切换 26 次，104 次显示时刻与读数均吻合。每次等待两个 `requestAnimationFrame`，统计第 25 个有序样本。桌面运行于 Xvfb，结果包括显示器帧间隔。

| 工程 | `wave_trace_signal` 耗时 (s) | 返回正文 (B) | 窗口请求 | 时间图节点 / 边 | 上游 / 下游信号 | 峰值 RSS，扩展宿主 / 最大单个 VIDE / 最大单个读取器 (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 仲裁 | 1.57 | 80,444 | 9 | 34 / 48 | 18 / 2 | 208 / 29 / 5 |
| CV32 APU | 13.40 | 37,854 | 156 | 770 / 972 | 792 / 646 | 448 / 932 / 113 |
| RV32A | 8.01 | 38,549 | 132 | 1,904 / 4,410 | 232 / 324 | 281 / 460 / 93 |
| Earlgrey | 101.69 | 39,503 | 37 | 427 / 544 | 549 / 537 | 330 / 5,941 / 644 |

单信号请求紧随局部查询，开启 `detail: "full"`、`show: true` 与 `preview: true`，采用默认续查。返回正文为紧凑 JSON 的 UTF-8 字节数。RSS 每 240 ms 采样，表中是各类进程各自的观测峰值。仲裁队列清空，仍有 16 个时间证据缺口。APU 和 RV32A 三个方向各走 64 段。全芯片走了 15、49、56 段，到时保留 60、208、133 个入口。四组在新窗口由「追踪」菜单触发，检查 Markdown 渲染的 SVG，再点击源码链接，分别打开 `trace_tb.sv` 第 47 行、`cv32e40p_decoder.sv` 第 3023 行、`rv32a_atomic_adapter.sv` 第 747 行和全芯片构建的 `cv32e40p_decoder.sv` 第 3023 行。

增量失效另用 `trace_top` 和两个 include 目录验证。首次 187.6 ms、同会话复查 5.9 ms，进程复用。保持文件大小和 mtime 改写头文件、加入优先目录的同名头文件、删除遮蔽文件、改写源文件、关闭重开后，依次在 156.5、156.0、156.8、156.2、152.1 ms 重建，驱动按 `a → b → c → b → a → a` 变化。此处为静默 MCP 单项耗时。

**复验预算** 以相同主机和工程为基准，热局部查询目标 500 ms 内，节点首屏 400 ms 内，A 游标处理 p95 为 8 ms 内，两帧观察 p95 为 50 ms 内。局部图优先取三层，单次时间图窗口请求目标为三次以内。全芯片首次 Driver 的回归参考为 75 秒和 7 GiB 单进程 RSS。单信号默认自动续查共用 100 秒、每方向最多 64 段，首批含展示的回归参考为 110 秒和 256 KiB 正文。预算只约束续查调度，已经开始的索引、必需的首段和展示另计。对话式查询可传 `followContinuations: 0` 先查看直接证据和续查入口。 [报告和续查](RTL_TRACE_QUICKSTART.md)

## 2026-12-27 VCS 同范围写入的观测顺序

`same_range_tb` 在 2 ns 和 4 ns 分别对 `q[2:1]` 连续执行三条非阻塞赋值。VCS T-2022.06-SP2 原版和插桩版监视 `q`、`a`、`b`、`c`、`done`，八个值变化回调逐项一致。封装时用原始 VCD 核验插桩波形。独立 VPI 观察器监视总线与单个位，2 ns 只看到最终目标值，4 ns 总线保持原值。

| 时间 | 赋值行号 | 求值序号和 RHS | 位置标记回调序号 | 回调读到的位段 | 目标提交及总线变化 |
| --- | --- | --- | --- | --- | --- |
| 2 ns | 13、14、15 | 6 `01`、7 `11`、8 `10` | 9、13、14 | `10`、`10`、`10` | 10、11 未观测，12 确认求值 8，回调 15 读到 `1101` |
| 4 ns | 20、21、22 | 19 `00`、20 `01`、21 `10` | 22、26、27 | `10`、`10`、`10` | 23、24 未观测，25 确认求值 21，总线保持 `1101` |

标记编号表示 VPI 观察到的先后。三个位置标记全部到达时，仍只有共享目标探针能确认最后一次写入。报告以虚线显示标记回调及读回值，保留 `incompleteExecution`。静默 MCP 用 `wave_trace_signal` 在每个时间点分别查询 `q`、`q[2]` 和 `q[1]`。离线封装日志、在线实时流、在线指定封装日志的 18 组结果核对了标记、赋值行、读回值和写入结论。在线分别在 `q=1101` 和 `done=1` 暂停。[复现步骤](test/fixtures/trace/README.md#vcs-site-tags-for-coalesced-writes)

前台 VS Code 进一步验证两种 VCS 夹具。在 4 ns 分别查询整条总线和两个位，比较离线封装日志、在线流及在线日志回放。两组共 18 次前台 MCP 与 18 次 Tcl `waveTool` 的摘要和写入图一致，写入结论、源码行、位段和求值序号与静默 MCP 一致。实时会话用 Tcl 分别按 `done` 单步及命中 `q=1110` 断点。在线 Markdown 预览里的链接打开了 `same_range_tb.sv` 第 13 行和 `packed_concat_tb.sv` 第 18 行。另以缺少顶层声明的显式 filelist 覆盖同范围夹具的构建清单，报告正确提示 `Top modules` 不匹配，恢复相邻构建清单后匹配。

## 2026-12-27 嵌套拼接写入

使用 `packed_concat_tb.sv` 的同一份源码分别从 VCS KDB 和 Verilator JSON 加 `sources.f` 请求映射。修改版 VIDE 在建立索引前将固定且互不重叠的左值分段，整个拼接的宽度决定 RHS 的求值宽度。两条路径的 `q`、`p`、`r` 分别得到 7、4、4 个逐字段相同的赋值点。`d` 下游有 12 个映射。分别在每个仿真器内部对照原始执行和插桩执行，四个信号的全部回调顺序与四态值逐项相同。VCS T-2022.06-SP2 共 13 次，Xcelium 23.09-s013 共 15 次。只插桩 `q` 也通过了原波形核验。

| 位置和查询 | VCS | Xcelium |
| --- | --- | --- |
| 第 15 行，2 ns，`q[2:0]` | `q=0100`，回调 14，提交 17 | 相同 |
| 第 18 行，4 ns，`q` | `0100 → 1110`，回调 23。提交 25 写高两位、27 写低两位，变化位分别追到 `d[4]`、`d[1]` | `0100 → 0110 → 1110`，`changeOrder` 1、2 分别对应回调 23、25 和提交 26、28 |
| 第 20 行，5 ns，`q` | 最近变化仍在 4 ns，提交 31、33 同值写回 | 低位提交 32，高位提交 34。最近变化仍在 4 ns |
| 第 23 行，7 ns，升序 `p[0:1]` | `11 → 00`，回调 38，提交 40、42 | `11 → 10 → 00`，回调 39、41，提交 42、44 |
| 第 23 行，7 ns，`q` | `0xz0`，回调 39，提交 41 | `0xz0`，回调 40，提交 43 |

静默 MCP 分别查询 19、21 组。VCS 在 `q=0100`、`q=1110`、`p=00` 三个断点暂停，用 `mode: "live"` 对照实时流和带 `executionLog` 的回放。13 组总线、选位和较早时刻的查询逐项核对了变化、回调、提交、源码行与贡献位。覆盖不完整、位段冲突、波形不一致时，整条总线保留证据缺口。 [复现步骤](test/fixtures/trace/README.md#nested-packed-concatenation-writes)

## 2026-12-27 三方向续查和插桩开销

每个工程单独启动静默 MCP。打开波形与设计后，首次 `wave_trace_signal` 使用 `detail: "full"`、`maxDepth: 3` 和 `followContinuations: 1`。用 `wave_trace_resume` 每方向再取五次，每次一段。最小工程每次最多八段，队列用完即停。在每次续查前后，按每页最多 128 项读取可用的全部区段、报告、Mermaid 和时间图末端，再用 `wave_trace_graph_path` 的 `mode: "all"` 核对最后一组末端。表中体积是紧凑 UTF-8 JSON，排除 JSON-RPC 外层。累计分页包含重复读取的早期节点。

| 工程 | 首查时间 | 首查字节 | 上游信号 | 下游信号 | 时间节点和边 | 页数与累计字节 |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| 双请求仲裁 | 223 ms | 58,741 | 16 → 18 | 2 → 2 | 22 / 28 → 34 / 48 | 44 页，189,887 |
| Earlgrey 全芯片 | 66.532 s | 183,684 | 31 → 303 | 192 → 243 | 76 / 76 → 119 / 125 | 176 页，21,547,720 |
| CV32 APU | 4.736 s | 127,020 | 31 → 292 | 186 → 237 | 30 / 29 → 95 / 99 | 175 页，15,215,693 |
| RV32A 双 hart | 3.356 s | 232,324 | 48 → 67 | 119 → 156 | 197 / 332 → 588 / 1,175 | 255 页，17,159,472 |

729 次 MCP 请求均成功。续查时已有信号和赋值编号稳定，节点、末端与边引用有效。最大单页 2,081,457 字节。最小工程走完队列后，仍有 16 个 `unprovenInitialOrder`。全芯片的 15 次续查每次 356–2,736 ms，上游、下游、时间图还分别有 93、76、24 个待查入口。首查耗时包含冷索引，图规模与请求预算有关。

两个 VCS 工程各先预热原始和插桩程序一次，后续七轮交替运行顺序。计时从进程启动到退出，含许可证、VCD 与事件落盘。峰值取 `/usr/bin/time` 的最大 RSS。RV32A 固定 `+rv32a_random_delay=3 +ntb_random_seed=1`，监视 11 路信号，256 个请求全部完成。末轮两组都通过 `seal-vpi --reference-wave`。事件数取尾记录的 `eventCount`。

| 工程 | 原始与插桩中位数 | 峰值 RSS，KiB | VCD 字节 | 事件数 | 原始与封存 JSONL 字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 嵌套拼接，四路监视 | 506.34 → 515.38 ms | 108,368 → 111,356 | 452 → 2,721 | 43 | 12,271 → 16,476 |
| RV32A | 669.93 → 953.52 ms | 130,088 → 135,776 | 7,689,472 → 7,760,143 | 37,684 | 9,532,994 → 9,536,635 |

## 2026-12-27 全芯片自动追踪

Linux x64 静默 MCP 打开 `chip_earlgrey_asic-sim-vcs` 中的 `fpu_soc.fsdb`，关联 `default/simv.daidir`。使用 `wave_trace_signal`，传入 `detail: "full"`、`tick: "3706241700"` 和 `tb.dut.top_earlgrey.u_cv32e40p_dsp.u_core.u_core.core_i.id_stage_i.decoder_i.apu_en_o`。编译配置由构建记录自动恢复。

- `-ntb_opts uvm-1.2`、UVM 头文件、`.svp` 和实际 include 路径解析出 1,485 个 RTL 根输入、1,611 个参与编译文件。`compilation.complete` 只描述源输入覆盖。DPI、PLI、`-xprop` 等仿真条件在报告中另列。
- 在 A 游标处值为 1，最后一次观测变化为 3,706,231,701 ps。`cv32e40p_decoder.sv` 第 3023 行的 `deassert_we_i` 在 3,706,181,701 ps 已为 0，`apu_en` 在输出变化的同一 tick 变为 1。缺少该 tick 内的调度顺序，报告标记 `sameTickUnordered`，归因保留 `unresolved`。
- 首次打开 FSDB 3.164 s，接入 KDB 1.751 s。首次单信号请求耗时 100.366 s，返回 27,266 字节。时间因果图、Driver 和 Load 分别续查 7、8、9 段，未发生子查询失败，剩余 23、132、80 个待查入口。时间图有 119 个节点和 125 条边，静态上游有 312 个信号、357 处赋值，静态下游有 246 个信号、150 处赋值。`complete: false`。同一会话两次单独查询静态驱动耗时 211 和 81 ms。
- 单信号首段默认深度 3，自动续查默认共享 100 s。首次建立索引的时间计入预算，三个方向均执行首段。时间图先用剩余时间的一半，后续两方向再分配剩余时间。每个方向的图和续查游标独立保留。首次计算及收尾耗时可能超出续查预算。
- 单独一次全芯片跨端口追踪中，228 个 VIDE 响应仅传一次完整清单。`knownCompilation` 按私有工程、版本和预处理 profile 隔离。保留旧时间戳的等长头文件修改使输入从 `a` 切到 `b`，新建高优先级同名头文件后切到 `c`，删除后回到 `b`，修改根文件和关闭重开后均为 `a`。初次 186.2 ms，同工程复查 5.9 ms，等长修改后 158.5 ms。VIDE `cargo test --offline --locked --workspace --all-targets --no-fail-fast` 通过 746 项，忽略 6 项。

## 2026-12-27 Xcelium 同范围写入

在 `same_range_tb` 上从 Xcelium 23.09-s013 的 VCD、同源 Verilator JSON 与 `sources.f` 生成 7 个赋值点。`wave_execution_map` 的 `taggedNba: true` 使用修改版 VIDE。两条独立输入路径（Verilator JSON 和 VCS KDB）生成的 Xcelium RTL 和 `execution-probes.json` 逐字节一致。四个信号的 12 次 VPI 回调与原始仿真逐项一致。

| 时刻 | `q` 依次变化为 | 原始源码行 | 回调序号 | 提交序号 |
| --- | --- | --- | --- | --- |
| 2 ns | `1011`、`1111`、`1101` | 13、14、15 | 9、11、13 | 10、12、14 |
| 4 ns | `1001`、`1011`、`1101` | 20、21、22 | 20、22、24 | 21、23、25 |

`changeOrder` 对选中位实际发生的变化计数。`q[2]` 在 4 ns 的第 2 次变化匹配第 22 行，`q[1]` 在 2 ns 的第 2 次变化匹配第 15 行。6 个总线和 7 个位选查询的 `sourceMatch` 均为 `matched`，`attribution` 均为 `recordedCommit`。另测升序 `[0:3]`、`[4:7]` 及动态与静态重叠写入，各自核对了 6、8 个提交和 3、7 路原始波形。

同一源码在 VCS T-2022.06-SP2 上的两次中间写入仅有求值与未观测结果，最终提交为 11 和 20。`assignment-unobserved` 保留原始求值序号，避免将求值误认成已发生的物理更新。[双仿真器复现](test/fixtures/trace/README.md#same-range-nba-writes-in-vcs-and-xcelium)

## 2026-12-27 参数覆盖与位映射

VCS T-2022.06-SP2 同一接口的 `low.BASE=1` 和 `high.BASE=5` 分别绑定两个 writer 与两个 reader。Verdi NPI 对 `high` 的 `BASE+1` 返回 2，读取其 `BASE` 操作数得到 5。对可验证的整数加减重新求值，并按声明方向换算 `+:` 和 `-:` 选位。修改版 VIDE 标记需要展开范围的引用，Workbench 用对应实例的 KDB 范围完成绑定。 [构建与测试命令](test/fixtures/trace/README.md#parameterized-modport-selections)

| 实际查询 | 独立 KDB 和 Verdi NPI 在 VCD、FSDB 的结果 |
| --- | --- |
| `p[0] @ 1 ns` | 值 1，经 `low.data[1]` 回溯至 `a[0]`。 |
| `q[1] @ 3 ns` | 值 0，经 `rb.payload[1]`、`high.data[6]`、`wb.payload[1]` 回溯至 `b[1]`。`high.data[2]` 无驱动赋值。 |
| `q_up[1]` 和 `q_pair[1]` | 升序总线映射至 `high.ascending[5]`，反序拼接映射至 `high.split[5]`。初始顺序缺口保留。 |
| `b[1]` 的 Load | 仅到达 `q`、`q_up`、`q_pair` 三组输出。 |

`cargo test --locked --offline -p hir-def --lib` 通过 109 项，`-p ide --lib` 通过 260 项，忽略 6 项。两种后端各通过 KDB、MCP 两项专项回归。

## 2026-12-26 单信号追踪复验

Linux x64，Wave Workbench `858e430`、修改版 VIDE `e906df06` 加本地改动。以实际仿真波形、同次展开数据和采集日志为依据。下文 11 月的计数对应当时核查范围。 [快速入门](RTL_TRACE_QUICKSTART.md) · [分阶段 TODO](RTL_TRACE_PLAN.md) · [测试夹具](test/fixtures/trace/README.md)

| 查询 | 观测和判据 |
| --- | --- |
| `wave_trace_signal` 与 `waveTool` | 在 `hart1` 的 VCD 和 FST，`owner_q @ 5` 保持 1，最近变化在 3，输入 `grant[1]` 在 2。`hart0` 在游标处为 0。复核没有记录变化时的提示。上游 18 个信号、16 条赋值，下游 2 个信号、1 条赋值。`hart1` 时间图 34 个节点、43 条边，有 13 条初始顺序缺口。19 个可达终点和证据边界中的首批 16 个均可提取到根的路径。 |
| 独立静态工程 | `wave_static_open` 加 Verilator 展开 JSON 和 `sources.f` 后从 `trace_tb.dut.owner_q` 发起请求。深度 1、首批 0 次续查时留下 4 个入口，沿游标再查询 12 段得到 18 个信号和 16 条赋值。 |
| 静态跨层访问 | `mid_tb.u_leaf.middle` 和缩写 `u_leaf.middle` 均能跨实例回溯 `u_leaf.stimulus`，下游到 `u_observer.observed`，排除同类型 `u_other`。VCS wildcard、宏与嵌套宏、虚接口、即时和延迟外部 VPI 写入等 14 个定向测试通过。修改版 VIDE `cargo test --locked --offline -p ide --lib` 通过 259 项，忽略 6 项。 |
| 波形与执行记录 | 两级 Verilator 流水线在 tick 3 的 `second_q` 只凭波形可见 `first_q` 在 1 和 3 的两个候选。加入同次构建的记录后从提交 8 回溯至 tick 1 的提交 4。在线 `stepClock` 两次停在 tick 3，与离线回放匹配。 |
| 同步和异步 DPI | `recorded_dpi` 在 tick 3 实参 4、返回 8。`deferred_dpi` 在 tick 1 采集 3 和 6，tick 2 通知完成，tick 3 的 `input_arg=4`，`result=6` 来自之前的请求。两例 C++ 位置与内容哈希均命中，在线步进与回放的事件序列匹配。 |
| 虚接口实际访问 | VCS T-2022.06-SP2 的 `virtual_if_expr_tb` 在 3 ns 读 `left.data`、`right.data`、`left.mask`，5 ns 只读 `left.data`。7 ns 读左侧两成员并拼接写右侧两成员。8 ns 换绑，9 ns 读 `right.data`。11 ns 短路，12 ns 的条件函数仅执行一次，未知分支标记 `interfaceAccessesIncomplete`。3、7、12 ns 的 `wave_live_trace` 与 `wave_trace_signal` 共六次查询均核对到相同的构建与执行序列。 |
| RV32A 的同槽顺序 | 从 OpenTitan `rv32a_atomic_adapter` 仿真工程重建 VCS KDB。三组探针均通过两个 hart 的提交及保持值查询。带分支记录时，`hart_q @ 375000 ps` 求值 198、提交 200，依赖 `ready[1] @ 370000 ps` 回调 195，随后撤销的回调 204 晚于求值。在 465000 ps 复查另一 hart，回调 260 先于提交 274。 |
| RV32A 在线与离线 | 监视 11 路信号，先运行 38 个时钟，再运行 9 个时钟。四次报告查询后暂停时刻均保持。两条链路均从 `hart_q=1 @ 375000 ps` 提交 200 追到 `selected_hart` 的同值提交 189 和 `ready[1]` 的回调 195，来源在 370000 ps。`hart_q=0 @ 465000 ps` 提交 274 对应 `selected_hart` 提交 268 和 `ready[0]` 回调 260，来源在 455000 ps。两处 `executionReplayMatch.status` 均为 `matched`。在线图只使用监视的信号，其他输入保留缺口。 |
| 宏与多实例 | 从空目录执行[宏用例](test/fixtures/trace/README.md#verilator-assignments-written-with-macros)。生成的四个语句 ID 各自指向调用点及定义。两个实例在 tick 1 和 3 共得到六对求值与提交。`wave_execution_trace` 的覆盖完整，匹配波形哈希。`wave_trace_signal` 在 3 ns 指向第 6 行，左侧提交 10 写 0，右侧提交 15 写 1。 |
| VCS 重叠写入 | `overlap_write_tb.q[1] @ 2` 按 `changeOrder` 1、2 分别命中回调 7、9 及提交 8、10。两份 `cursorExecution` 均为提交 10，值 0。`same_range_tb` 在 2、4 ns 对中间写入报告未观测，Xcelium 23.09-s013 记录三次总线变化，`q[2] @ 4` 两次变化对应回调 9、11。 |
| 多实例 modport | VCS 在 3 ns 产生 `x101 → 1001 → 1011 → 0101`，`data[2]` 三次变化对应回调 10、12、21 和提交 13、15、23。混合用例在 4 ns 首次变化保留两项未确认写入，第二次变化 `0011 → 1011` 由 `writer2` 的求值 40、回调 43 和提交 44 解释。在线暂停时用 `changeOrder` 逐项选择，FSDB 由已验证的回调重建顺序。 [复现步骤](test/fixtures/trace/README.md#mixed-commit-coverage-in-a-single-time-slot) |
| Linux 桌面 | VS Code 1.124.2 隔离安装 Wave Workbench 0.9.33 和修改版 VIDE 1.3.0 后执行 `scripts/smoke-rtl-trace.mjs`。从 A 游标打开单信号分析，前台 MCP 和 Tcl 分别核对 VCD、FST 的图、完整报告、终点分页与路径。 |

### RV32A 文件清单性能

同一静默 MCP 进程，Verdi NPI FSDB 与重建 KDB。清单含 189 个根文件、194 个编译输入、3 个 include 目录。目标 `hart_q`，tick 280000，历史从 0 开始，深度 3，上限为 256 个信号和 512 条赋值。按表中顺序分别运行一次，记录端到端墙钟秒数。两次实验各自启动新进程。单信号请求用 `followContinuations: 1` 和 `detail: "full"`。

| 请求 | 每次重建索引 | 校验后复用索引 | 结果规模 |
| --- | ---: | ---: | --- |
| 首次 Driver | 5.977 | 5.989 | 22 条赋值、21 个信号 |
| 重复 Driver | 5.865 | 0.370 | 22 条赋值、21 个信号 |
| Load | 8.189 | 2.830 | 140 条赋值、115 个信号 |
| 时间图首次 / 重复 | 6.106 / 6.176 | 0.412 / 0.381 | 108 个节点、155 条边、68 条缺口，分页元数据 1,049 字节 |
| 单信号详细报告 | 10.494 | 4.686 | 包含三张图的快照与报告，后一次响应 137,112 字节 |

每次重新解析仿真编译配置。为同一波形保留一个空闲、独占的 VIDE 会话，按编译输入和包含目录状态校验复用条件。Load 查询也携带实际编译配置，供多编译单元的跨模块连接核验。以上为该样本在指定查询顺序的实测值。

## 2026-11-22 原始核查范围

2026-11-22 核查 Wave Workbench `1e200f0` 和 VIDE `cfb0a7c0` 的本地工作树，两边均包含未提交改动。原计划共 454 个复选项，423 个已记录完成，31 个仍开放。本表逐项核查这 31 项，复跑横跨 Phase 0–7 的代表性回归。已勾选的历史子项以原计划执行记录为索引，复跑范围见下文。

| 阶段 | 已勾选历史子项 | 纳入本表的开放项 |
| --- | ---: | ---: |
| 0 基线、协议与 testbench 配置 | 104 | 8 |
| 1 VIDE 静态语义 | 11 | 4 |
| 2 LSP 与扩展 API | 5 | 0 |
| 3 静态追踪、图与报告 | 112 | 9 |
| 4 离线时间因果 | 81 | 3 |
| 5 精确执行和回放 | 57 | 3 |
| 6 在线调试 | 26 | 0 |
| 7 性能与交付 | 27 | 4 |

## 逐项结论

行号对应首轮核查时的原计划。本轮开始时有 8 项开放。新增通过 1 项，当前有 24 项通过，7 项保留验收缺口。 [原计划](RTL_TRACE_PLAN.md)

| 原计划行 | 检查项 | 已核对的能力 | 验收状态与缺口 |
| ---: | --- | --- | --- |
| 51 | 版本化协议 | 验证静态和时间图、构建清单、执行日志及实时快照的版本。实际 VCS 与 Verilator 的新旧生产端和读取端通过 8 组配对，回归同时验证能力缺失、时基错误及会话内版本变化。 | 通过。 |
| 78 | IDE 隔离项目与加载状态 | `openTraceProject` 接入真实 filelist。复验核对 revision、实际编译根、顶层、宏、包含路径和未采用选项。 | 通过。 |
| 105 | 仿真编译配置导入 | filelist 回归覆盖嵌套文件、环境变量、命名库、`-libmap`、覆盖项和缺失输入。真实 VCS 样本复验部分静态图和构建失配。 | 通过。无法映射的工具选项及生成输入以缺口显示。 |
| 121 | OpenTitan 固件输入端到端 | 新 VCS 运行记录 `+firmware`、固件及 FSDB 哈希。52 次实际读取逐字节匹配文件，仿真报告 `x28=480`。同次波形和执行记录回放把解码器观测接到 TB 任务、总线写入及文件偏移。 | 通过。第 533 项记录了同一次 `x28` 查询接到固件字节的实测路径。 |
| 131 | 解码器到实际取指与固件写入 | 修复数组字和执行日志结构体成员的位读取。真实 OpenTitan 从 `instr_rdata_i @ 2023000 ps` 出发，同一图经过 `cpu_rdata_o @ 2009000 ps`、字 36 的四次实际提交、任务提交和文件偏移 16–19。 | 通过。取指路径保留同槽候选边。 |
| 144 | 自动 task 调用身份 | 原样本用显式调用标识关联 13 次入口与成员写入。实际 VCS 并发夹具验证同一调用点的两个自动 task 在同 tick 反序提交，按身份找回调用点、成员写入和各自的文件字节。 | 通过。 |
| 152 | 四字节写入、握手与文件偏移 | 同次 OpenTitan FSDB 的两级 TL-UL 接受均匹配地址、source、掩码和数据。四个物理提交按位可达任务及文件读取。 | 通过。提交来源使用执行日志，波形允许的其他槽内候选仍显示。 |
| 178 | DPI 和外部激励 | Verilator 真实 C++ 线程记录请求和结果的捕获 tick 与跨线程顺序，也可独立提交完成事件。在线与波形回放核对了捕获、送达及 RTL 消费。同步 VCS DPI 已复验。 | 部分。VCS 自主外部回调仍缺同等采集。 |
| 188 | wildcard、接口与限定引用 | 独立 KDB 的 `.*` 复合 modport，以及 VCS 的参数化 generate、向上和向下读写、跨文件 Load、嵌套头文件宏及标识符拼接均通过。短兄弟路径已用 VCS 核实语义。 | 部分。短路径全工程索引使两项 RV32A 回归超时，已撤回该实现。VCS 对运行时 generate 下标给出编译诊断。 |
| 191 | Driver/Load 双向索引 | Rust 有读写位置、条件、NBA、多驱动和位选择用例。VCS 回归覆盖两次异步复位、同过程 NBA 覆盖、保持、两个 `case` 分支及位选 Load。 | 通过。复杂运行时绑定由第 196、245 和 492 项继续验收。 |
| 196 | 层次、参数与复杂语义诊断 | FST/KDB 覆盖端口、generate、选位和常量。VIDE 与实仿真核对复杂索引、过程循环、任务副作用、虚接口换绑、过程覆盖和未建模调度的诊断。 | 通过静态语义与诊断验收。精确运行时关联继续在第 245、267 项验证。 |
| 201 | 增量索引、取消和编辑功能 | OpenTitan RV32A 的 189 个编译根复验未保存修改、revision 与另一文件的图稳定性。大型样本同样通过 Definition、References、Rename，得到 1 个定义、16 个引用和 17 处重命名编辑。修复取消后的迟到响应。 | 通过功能验收。大型导航请求的延迟见第 533 项。 |
| 218 | FST、层次与实例绑定 | 仲裁 FST/VCD 回归覆盖两种宏构建、重复实例、端口及实际展开参数。单独 FST 样本核对端口切片和常量。 | 通过。复杂对象由第 245、267 项继续验收。 |
| 245 | 虚接口和物理写入 | VCS 语句回调从换绑后的 modport 取出物理成员。MCP 从 `left.data`、`right.data` 与 `result` 回放对应读取、写入、位置及实际值。 | 部分。运行时记录覆盖直接赋值操作数。复杂表达式及无运行记录的静态请求保留绑定缺口。 |
| 267 | KDB 其余端口表达式和匿名 generate | 独立 VCS KDB 补齐左移、右移、乘法和条件端口表达式。真实 VCS 波形核对运行值与 Load。匿名循环和嵌套条件通过 VCD、FSDB 对照。Verilator 覆盖等宽动态位段输出。 | 通过已确认的缺项。VCS 对所测的动态输出位段给出编译诊断。 |
| 274 | 有界 Fan-in/Fan-out 与缓存 | VCS KDB、Verilator 展开树、Xcelium SHM HDL 索引和 Vivado WDB 均通过 MCP 的关闭、取消及重新打开。修复外部设计文件更新后旧续查仍被接受。 | 通过。已有桌面用例复验 filelist 更新与并发查询。 |
| 276 | MCP Driver/Load 与 UI | 当前 Linux VSIX 通过 Driver、Load、时间图及源码联动。同版 VIDE 的静默 MCP 比对了图和报告。 | 通过。跨平台由第 557 项验收。 |
| 297 | 自动递归、预算与环路 | 回归核对共享节点、静态和时间环路、停止原因、分批续查及候选歧义。真实 VCS 样本耗尽前沿后保留缺样及反馈。 | 通过。返回实际覆盖与剩余缺口。 |
| 309 | 静态图与详细报告 | MCP 支持图、Mermaid、分页、续查、Markdown 和源码引用。Trace 界面专项覆盖渲染和操作。 | 通过。见桌面实测。 |
| 322 | 时间图、回放和在线报告 | FST/VCD/FSDB 时间图支持触发、保持和缺口。Verilator 与 VCS 同构建回放核对实际提交。 | 通过。复杂物理提交由第 492 项继续验收。 |
| 326 | UI/MCP 逐边和双 hart 验收 | 打包版 Linux VS Code 与静默 MCP 对照双 hart 回放及真实等值双驱动。既有环路、未 dump 和宽扇入夹具复验前沿、分页及续查。 | 通过。 |
| 363 | 有界组合与顺序时间图 | 回归覆盖跨周期、保持、触发、同值写入、位索引、预算和反馈。 | 通过。无充分采样时以候选、未观测或缺口表示。 |
| 377 | 歧义与诊断 | 同位段 NBA 已用 VCS 与 Xcelium 对照。日志截断、X/Z、时基与构建差异有回归。 | 通过。其他调度器行为随 Provider 增量验收。 |
| 416 | 双 hart 与跨周期 | 两套真实 Verilator FST 核对竞争时的 grant、双路 request 及最近值变化。实际 RV32A VCS 回放核对两路 `selected_hart`、ready 位、捕获和跨周期保持。 | 通过。 |
| 436 | Verilator 插桩入口 | 实测 Verilator 5.054 单线程的探针流式记录、两级 NBA 实际提交和在线离线回放。真实 `--threads 2` 模型返回明确诊断，未生成补丁目录。 | 通过。实际提交目前覆盖可识别的单线程模型存储点。 |
| 440 | 构建级 ID 与语句映射 | Verilator 5.054 为每实例的两个单行赋值宏调用生成独立 ID，回放显示调用与定义位置并核对哈希。实测六组 NBA 求值和提交，包括常量折叠存储。 | 部分。跨文件、多语句及复杂预处理宏仍缺通用的执行插桩。 |
| 492 | VCS 合并与复杂目标 | 延后 modport 传播可在本时间槽结束前关联唯一匹配的物理回调。同步样本与歧义反例通过。 | 部分。VCS 合并后无独立回调的同范围 NBA、无法唯一匹配的重叠组件和部分复杂左值保留未观测。 |
| 533 | 性能和预算 | 二分查找缩短历史定位，复用同一波形的信号名查询。单次 `x28` MCP 查询指定已观察到的解码器变更后到达四次 IMEM 提交及固件偏移 16–19。 | 部分。已测窗口读取、MCP 游标更新及进程内存。大型设计桌面 A 游标的端到端延迟和自动选择大图续查入口仍有缺口。 |
| 540 | 缓存、取消、分页及过期结果 | 图回归覆盖共享、环路、缓存、续查和并发文件更新。相同 MCP 用 VCD、FST 和独立及 NPI FSDB 对照分页、取消及退出。 | 通过。其他平台桌面由第 557 项继续验收。 |
| 557 | 原生平台与 VSIX | 本地 Linux x64 桌面通过。远端 `main` 的六平台 package smoke 全部通过，含原生 Windows x64/arm64 命名管道。 | 部分。原生 Windows 与 macOS 桌面 Trace 仍待运行。 |
| 562 | 使用文档与交付证据 | Quickstart 区分公开基线和本地构建，记录复现命令、六平台打包与四块 VIDE 验收。 | 通过文档验收。当前修改版的原生桌面覆盖由第 557 项继续验证。 |

## 本轮实测

### 2026-11-23 非跨平台修复

- Verilator 5.054 真实 C++ 工作线程在 1 ps 捕获输入 3、结果 6 和独立完成事件。独立事件在 2 ps 进入记录，RTL 在 3 ps 消费结果，此时 RTL 输入已经是 4。在线与同次 VCD 回放一致。
- 真实 VCS 的嵌套宏及标识符拼接可追踪完整的层次路径。Load 从 `u_leaf.stimulus` 经 `u_leaf.middle` 到达 `u_observer.observed`，`u_other` 保持独立。时间图也从 2 ns 的实际变化接上。
- VCS 虚接口的四次实际访问分别指向 `left.data` 和 `right.data`。MCP 回放保留访问方向、物理成员和原 RTL 行号，独立的物理变化事件核对了值 3 和 9。
- 独立 KDB 将四种端口表达式绑定到实际操作数。VCS 上四个端口在 2 ns 的值依次为 `f0`、`0f`、`2c` 和 `3c`。匿名 generate 复跑覆盖独立 KDB、VCD 和 FSDB。
- Verilator 两个实例的常规和条件宏调用得到四个语句 ID。日志里六次提交的源码哈希匹配，回放报告同时显示宏定义和调用位置。
- 延后传播的 VCS 重叠 modport 样本在 2 ns 核对两个 `data` 提交，求值 27 和 26 分别关联回调 29 和 31。同步重叠样本保留原有提交，4 ns 具备两个相容解释的反例保留未观测。更换同范围 NBA 的探针标记后，VCS 仍只提供最终物理结果。
- MCP `wave_trace_context` 从 `x28 @ 2051001 ps` 使用 `continueFrom` 接合 `id_stage_i.instr_rdata_i @ 2023000 ps`。合并图有 5,623 个节点和 12,178 条边。逐边核对根可达 IMEM 提交 553、555、557、559 及固件文件偏移 16–19。其余分支仍遵循预算。

- 同一个 OpenTitan FSDB 会话做 100 次游标位置 MCP 查询。信号名查找从 2,500 次降至 22 次，波形窗口读取均为 200 次。热查询中位数从 3.72 秒降至 3.06 秒，第 95 百分位从 3.89 秒降至 3.22 秒。采样点最高 MCP 进程 RSS 从 370 MiB 降至 332 MiB。单次完整路径查询使用 61 次波形读取，耗时约 99 秒。
- Linux VS Code 1.124.2 的最小双 hart 夹具用实际 A 游标菜单命令查询六个位置。VCD 首次用时 175 ms，后续为 22–43 ms。FST 首次用时 178 ms，后续为 19–51 ms。两种格式的静态图、时间图和源码跳转继续通过。
- 最终 Node 回归通过 193 项，跳过 67 项，失败 0 项。撤回短路径全工程索引后，两项 RV32A 分别在 13.9 秒和 27.5 秒通过。最终两个 Linux x64 VSIX 在隔离的 VS Code 1.124.2 重跑 VCD、FST 和源码联动，两个格式各有 34 个时间节点和 43 条边。

### 2026-11-23 首次补测

- 实际 VCS 的三文件夹具中，旧版从 `u_leaf.stimulus` 展开漏掉了另一文件中的 `u_observer.observed`。VIDE 批量匹配当前图中的声明，Workbench 从 `u_leaf.middle` 接上该引用。同名 `u_other.middle` 保持独立，Driver 时间图核对 2 ns 的实际变化。 [复现夹具](test/fixtures/trace/README.md#vcs-load-through-an-intermediate-cross-file-reference)
- 通过头文件宏生成同一层次路径时，Workbench 在名称内部发起声明查询，保留名称起始列用于源码核验。VIDE 直接解析展开树中的引用 token，避免根据共享的源码偏移回查错误 token。VCS 夹具的 Driver、Load 和时间图通过。嵌套宏带标识符拼接的 VCS 对照样本能解析 `observed` 声明，VIDE 仍将展开后的右值标为未知。
- 同机对照的 RV32A Load，原版约 6.4 秒，批量搜索所有短引用的草稿约 74 秒，按完整层次路径匹配中间节点的版本约 8.5 秒。最终查询保留 115 个信号和 140 条赋值。
- 从 `x28` 图选中 `decoder_i.instr_rdata_i @ 2023000 ps` 的前沿并调用一次 MCP 续查。合并图有 6,062 个节点、16,384 条边，尚未进入 IMEM 提交，仍可通过两段独立查询核对接点和完整路径。
- 最终 Node 回归 187 项通过、69 项跳过。VIDE Trace 41 项通过。两个更新包在隔离的 Linux VS Code 1.124.2 中通过 VCD 和 FST 的 Driver、Load、时间图及源码联动验证。

### 修复与复验

- Verdi NPI 的 modport 成员查询按实际物理声明填充 `packedRange`，同时保留别名的 `interfaceRange`。重新构建 Verdi SDK 后端后，真实 VCS KDB 的 modport 位选、切片、拼接、嵌套别名和源码跳转通过。NPI 专项 7 项通过、22 项跳过。
- 独立 KDB 读取接口实际端口时接受与普通端口相同的连接记录类型。真实 VCS KDB 复验 `.*` 从 `sink.link.selected` 映射到 `link.data[7]` 与 `link.data[5:4]`，Verdi NPI 同时通过。VCD 时间图在 2 ns 从顶层 `result[0]` 追到 `link.data[4]`。 [复现夹具](test/fixtures/trace/README.md#wildcard-modport-binding)
- 对照同一查询的原始 VIDE LSP 与 MCP 响应，定位到 Wave Workbench 缺少普通 KDB 层次引用绑定。VIDE 输出引用点的相对路径，Wave Workbench 核对展开实例、声明文件及行号后接入因果图。VCS VCD/KDB 的 MCP 回归追到 `u_leaf.p`、`u_leaf.local_value` 和 `lane[1].u_indexed.local_value`。从 `stimulus` 做 Load 查询可见 `u_leaf.external_value` 的写入。4 ns 时间图把 `q_pair` 连到 `u_other.local_value`。在 Linux VS Code 1.124.2 复验 `q_pair`，9 个赋值、7 个时间节点和 6 条边与静默 MCP 相同，源码跳转通过。 [复现夹具](test/fixtures/trace/README.md#vcs-hierarchical-reads)
- 将叶模块与父模块拆成两个源文件，用 VCS T-2022.06-SP2 重新生成 KDB 和 VCD。独立 MCP 的 Load 从 `u_leaf.local_value` 到 `q_local`、`q_pair` 和下一级 `q_follow`，从 `u_other.local_value` 只到 `q_pair`，从 `lane[1]` 到 `q_indexed`，`lane[0]` 无对应读点。Driver 从 `u_leaf.external_value` 找到父层的 `stimulus` 赋值。Linux VS Code 1.124.2 扩展宿主复验 Load 与 Driver 各三条赋值及父模块源码跳转。 [复现夹具](test/fixtures/trace/README.md#vcs-hierarchical-reads)
- 另用 VCS 生成两个同类型父实例的 KDB 与 VCD。以模块类型名 `xmr_up_middle` 限定信号时，Wave Workbench 使用最近的实际祖先实例。独立 MCP 的 Driver 和时间图分别在 `u_left` 的 2 ns、`u_right` 的 4 ns 匹配各自的 `shared_value`。从两个叶实例的 `write_value` 发起 Load 均指向各自父实例的 `external_value`。以这两个父信号为根，工作区索引找到另一源文件中的读点和写点，KDB 复验每个引用点属于各自的叶实例。同文件向下引用样本也复验了兄弟实例的引用不会生成未解析 Load。 [复现夹具](test/fixtures/trace/README.md#vcs-upward-references)
- Linux x64 0.9.33 VSIX 解包到独立扩展目录后，在 VS Code 1.124.2 复验跨文件 Driver、Load、时间图和源码跳转。向上引用的两个实例各得到 3 条 Load 赋值、5 条 Driver 赋值和 7 个时间节点、6 条边，反查写入点跳到 `xmr_up_leaf.sv`。
- 实际 VCS 核对默认参数 `SELECT=0` 和覆盖参数 `SELECT=1`。两个实例的 Driver 和时间图分别追到 `lane[0]` 的 2 ns 与 `lane[1]` 的 4 ns。以叶信号为根的 Load 只发现该实例中被选元素的引用。使用运行时 `stimulus` 作 generate 下标的对照样本在 VCS 展开时返回 `XMRE`。 [复现夹具](test/fixtures/trace/README.md#vcs-parameterized-xmr)
- 同一 VCS 夹具加入 `lane[(SELECT + 1) % 2]`。VIDE 返回表达式和参数声明 ID，Wave Workbench 用各实例 KDB 参数值求下标。两套 Driver、Load 和时间图分别命中互补元素。另将 `q_local` 的 RHS 替换为宏 `LOCAL_REF(u_leaf)`，Driver 和反向 Load 均保留该引用。 [复现夹具](test/fixtures/trace/README.md#vcs-parameterized-xmr)
- 回归先复现了 VIDE 在取消后返回成功响应时 Trace 仍接收旧结果的问题。修复在响应返回后再次检查取消状态，单测验证 Load 结果被拒绝。静态契约、构建清单及执行日志版本校验的回归同时通过。
- 回归覆盖隔离 VIDE 项目在响应返回前关闭的情况。查询入口、返回和跨实例展开均检查会话状态。
- 用真实 VCS VCD、Verilator FST 和 OpenTitan RV32A FSDB 复验静默 MCP，FSDB 分别使用独立读取器和 Verdi NPI。分页保留首节点，取消的请求不发迟到响应，紧随其后的查询成功。关闭波形使旧续查入口失效，同一进程仍可读取已生成的固定图快照。终止 MCP 进程后旧快照失效，新进程重查返回相同的节点、边和缺口统计。
- Xcelium 23.09 生成 SHM 和实际 HDL 源码索引，Vivado 2021.2 生成 WDB。两者均通过上述生命周期复验。使用已附加的 SHM 索引时，在原路径写入更新可复现 MCP 误接收旧续查。修复把设计文件纳入普通续查的输入核验，更新后返回 `contextChanged`。
- 修复实时快照接受无效时基的问题，拒绝未知单位、零值、溢出和下溢。重新编译 VCS T-2022.06-SP2 的 VPI 库和 Verilator 5.054 的 FST 夹具。两个仿真器分别用旧生产端和快照格式 v1，与旧 VSIX 和当前读取端交叉，8 组均从 tick 0 启动并步进到 tick 1。VCS 返回 1 ns 和槽内值变化能力，Verilator 返回 1 ps。两组实仿真的步进、断点和离线回放测试通过，实时专项 10 项通过、3 项跳过。
- VIDE IDE 单元套件通过 247 项，忽略 6 项。实际 LSP 对跨文件 XMR 的 `shared_value` 和 `external_value` 分别核对唯一的定义和引用，两个 Rename 各返回涉及两个文件的编辑。在包含 189 个编译根的 RV32A 工程中，`hart_q` 返回 1 个定义、16 个引用和 17 处重命名编辑。未保存的修改把输入从 `selected_hart` 改到 `rr_q`，revision 从 7 更新为 8，另一 TB 文件的 Trace 结果保持一致。包含导航、源码更新和查询的整轮耗时约 156 秒。
- 两套最小仲裁 FST 在 tick 2 读到 `request=11`，两组 `grant` 分别为 `01` 和 `10`。真实双 hart VCS 样本核对 `hart_q @ 380000 ps` 保持自 375000 ps 的提交 200，`hart_q @ 470000 ps` 保持自 465000 ps 的提交 274。对应的 `selected_hart` 为 1、0，两条捕获边来自 370000、455000 ps 的求值。后续保持查询已加入两路 VCS 回放回归。
- 用 Linux x64 VSIX 与 VIDE 在 VS Code 1.124.2 对照同一双 hart VCS VCD、KDB 和日志。两次查询各有 45 个静态信号、132 条赋值。hart1 的时间图有 24 个节点、26 条边、16 个缺口，hart0 有 226 个节点、442 条边、163 个缺口。静态图、时间图、局部路径分页、Mermaid 和 Markdown 与静默 MCP 逐项一致，两个实际写入点均通过源码跳转。
- VCS 的 `equal_drivers_tb.q @ 2 ns` 在同一 tick 依次观测到 `x` 和 `1`。两条连续赋值均保留为候选。VS Code 扩展宿主与静默 MCP 的静态赋值、候选和完整时间图一致，两个候选均可跳到源码。 [复现夹具](test/fixtures/trace/README.md#equal-vcs-drivers)
- 实际 VCS 采集两个同时进入的自动 task。1 ns 的输入提交 7、11 在 3 ns 以 17、23 的顺序写同一 packed 成员。静默 MCP 按调用标识 2、1 追到文件偏移 1、0，关联源文件位置通过哈希匹配。 [复现夹具](test/fixtures/trace/README.md#concurrent-vcs-task-calls)
- 以 Verilator 5.054 给同一个两级流水线分别生成 `--threads 1` 和 `--threads 2` 模型。单线程补丁在 1、3、5、7 ps 记录八次实际 NBA 提交，在线和封装 FST 的离线回放逐项匹配。双线程模型返回要求单线程的诊断。 [复现夹具](test/fixtures/trace/README.md#recorded-pipeline-in-live-mode)
- VCS 对输出端口 `.result(bus[idx+:2])` 返回 `IPC-E`。同源 Verilator 5.054 生成展开 JSON 和 VCD。修复前 Trace 返回 `unresolvedPortExpression`。修复后 `bus[3] @ 2 ns` 的 Driver 和时间图包含 `dut.result` 与 `idx`，`bus[0]` 的最近变化仍在 tick 0，`idx` 的 Load 到达 `bus`。同 tick 的采样仍保留候选。 [复现夹具](test/fixtures/trace/README.md#dynamic-verilator-output-part-select)
- 用第二组 Verilator 输出连接核对五种展开形式。2 ns 的时间图从 `plain[3]`、`expr[4]`、`minus[3]`、`asc[2]`、`offset[7]` 分别追到各自实例的输出和 `idx`。从 `idx` 反查能到达五个目标。物理低位偏移按目标声明范围转换为 HDL 下标。 [复现夹具](test/fixtures/trace/README.md#dynamic-verilator-output-part-select)
- 复跑 VCS FSDB 和 KDB 的过程覆盖。强制期间 `net_out @ 3 ps = 1`，释放后 `net_out @ 5 ps = 0`。过程赋值取消后 `temporary @ 7 ps = 1`。静态图保留相应语句，三次查询均报告 `proceduralOverride`。
- 新建 VCS 夹具复验位置实参、命名实参和嵌套函数。三个结果在 2 ns 均为 0，图保留 `data` 和任务或内部函数读取的 `config_bit`，并显示 `unresolvedSubroutineEffects`。
- 本次复跑含大型 Verilator FST 的 Playwright 共 38 项通过、6 项跳过。最新 Linux x64 原生包、Tcl 和 MCP IPC 冒烟通过。Verdi NPI 专项复验 wildcard、切片、范围和嵌套别名，4 项通过、2 项跳过。
- 最新 Linux x64 0.9.33 VSIX 与本地修改后的 VIDE 1.3.0 通过隔离 VS Code 1.124.2 冒烟。VCD 和 FST 各有 16 条赋值、34 个时间节点和 43 条边。使用实际 VCS 和 Verilator 夹具的 Node 回归 156 项通过、94 项跳过。
- 完成数组字、结构体成员和设计索引失效修复后，启用实际仿真与宏映射夹具的 Node 回归 159 项通过、94 项跳过。
- 补上动态输出位段矩阵，并启用更多 VCS 和 KDB 夹具后，Node 回归 185 项通过、69 项跳过。重新生成的 KDB 核对了有符号接口索引及有效常量宽度。Verdi NPI 的 KDB 回归 9 项通过、20 项跳过。最新 Workbench VSIX 通过 Linux MCP IPC 和隔离桌面冒烟。
- OpenTitan MAC 同构建回放中，当前 Linux VS Code、当前静默 MCP 和本次修改前的 VSIX 对同一 `x28 @ 2051001 ps` 请求均返回 2,884 个节点、8,192 条边和 `traversalBudget`。归档的早期 0.9.22 桌面结果为 3,177 个节点和 6,133 条边，含整字和文件字节路径。当前复验提高边预算后达到 4,096 节点上限。分段可从解码器追到 `instr_aligned=0x9062be2b @ 2009000 ps`，从 `u_imem.cpu_rdata_o` 追到 `mem[36] @ 931000 ps` 的四次提交 553、555、557、559。同一次执行日志也确认文件偏移 16–19、任务输入提交 514 和总线写入提交 525。当前整图尚未复现归档路径。
- 交叉换包使用同一 FSDB、执行日志及源码映射。0.9.22 Workbench 配当前 VIDE 得到 3,222 个节点、6,224 条边，能找到四次写入和文件输入。当前 Workbench 配旧 VIDE 仍返回 2,884 个节点、8,192 条边。将旧查询的静态图及相同波形观测分别交给两版时间图生成器，旧版发现 26 次数组字读取，当前版在相同预算内发现 1 次。
- 进一步核对 `x28` 图的 ALU 扇入，发现 VIDE 对超过 32 个标签的过程 `case` 放弃了条件求值。提高到 128 个标签并加入 48 标签的优先级回归后，真实 FSDB 的 `alu_i.result_o @ 2051000 ps` 依据稳定的 `operator_i=0x18` 只保留第 943 行的写入，直接上游边从 84 条降至 18 条。整图仍达到 8,192 条边，保留预算缺口。更新 VIDE 后扩展 Node 回归仍为 185 项通过、69 项跳过，最新两份 VSIX 通过 Linux 桌面 Trace 冒烟。
- 修复等宽 packed 数组字读取的位依赖，按声明的低有效端对齐输出和样本位，并按位核对读值。真实 FSDB 的 `cpu_rdata_o[5] @ 2009000 ps` 到 `mem[36][5] @ 931000 ps = 1` 保留地址同槽切换的候选标记。本地试验扩大时间图预算后，`x28` 图中 11 个位节点连接到提交 553、555、557 和 559，文件读取仍未接回。该试验使用更高的临时上限，单次墙钟约 70 秒，峰值 RSS 约 2.0 GiB。正式请求上限沿用原值。
- 修复读取已记录的等宽结构体成员时比较位值与整字段的问题。当前 MCP 从解码器 `instr_rdata_i @ 2023000 ps` 一次返回 2,608 个节点、3,986 条边。位 3、10、17、28 各经 23 条边到字 36 的对应提交，并各经 13 条边到任务输入 514、总线成员写入 525 和真实文件偏移 16–19。内存实际写入由日志确认。跨组合和总线的路径保留采样能够支持的候选关系。
- 同版静默 MCP 的 `x28=480 @ 2051000 ps` 到解码器变化点有 13 条边。用同一 FSDB、执行日志、信号全名、tick、值及槽内序号核对两段查询，从 `x28` 接到上述四次 IMEM 提交和固件字节。Linux VS Code 的打包版按同一请求得到逐节点、逐边一致的路径证据，两段分别约 99 和 90 秒。原预算为 3,091 个节点和 8,192 条边，扩大边预算后为 4,096 个节点和 12,144 条边。两种预算下的单次 `x28` 查询都保留了遍历预算缺口。
- 同次 FSDB 在 TL-UL CDC 的两侧核对实际接受。主端在 895000 ps、设备端在 931000 ps 上升沿前均满足 `valid=ready=1`，地址为 `0x90`、source 为 `0x21`、掩码为 `0xf`，数据为 `0x9062be2b`。IMEM 同时有请求、授权和写使能。四次提交的字节值分别与偏移 16–19 的文件读取一致。
- 用原 VCS 插桩可执行文件重新运行 `+firmware=cv_mac_trace.bin`。启动清单和封装后的执行记录均核对到本次 FSDB。逐字节核对了 52 次实际读取及固件 SHA-256 `5b53d4bd3ac4447219808815b7ddcda2082c646a2fc04e56cc658d22cebe2b1f`。仿真报告 `x28=480`，新日志的 1,532 项事件与已验收记录逐项一致。使用原 RTL 的显式 filelist 时，编译清单正确标出插桩构建的差异。回放副本使用相同的波形哈希和新执行记录，保留原 RTL 的源码坐标，得到相同的 2,608 节点、3,986 条边和四次字节读取。
- 实际 Verilator 5.054 的 `wave_execution_map` 在两个实例中均返回两个不同的宏调用坐标。宏生成的赋值现在报告 `unsupportedMacroExpansion`，保留源文件与调用行。 [复现夹具](test/fixtures/trace/README.md#verilator-assignments-written-with-macros)
- Verilator 5.054 的延后 DPI 夹具在第一个上升沿启动 C++ 工作线程，在第二个上升沿消费结果。3 ps 的当前 RTL 输入为 4，探针捕获的实际请求值为 3，结果为 6。VCD 封装回放和在线逐项一致，两个 C++ 位置通过哈希核对。这组记录的时间对应 RTL 消费点。
- 实际 VCS 虚接口样本先在 1 ns 写入 `left.data=3`，再在 4 ns 写入 `right.data=9`，`result` 在 2、5 ns 读到对应值。修复前静态 Load 把两次写入都指向 `write_port` 变量，修复后保留两个写入位置的 `unresolvedVirtualInterfaceBinding`。Driver 对两个读取位置报告同一缺口，MCP 保留四个实际观测。VIDE IDE 回归 247 项通过、6 项忽略。 [复现夹具](test/fixtures/trace/README.md#vcs-virtual-modport-handles)
- 实际 VCS Driver/Load 夹具核对 1、10 ns 的异步复位、3 ns 的顺序 NBA 覆盖、5 ns 的保持以及 7、9 ns 的 `case` 数据。Load 确认连续与阻塞数据关系、控制关系、位选、上升时钟与下降复位边沿。波形不能确定槽内顺序时保留候选。 [复现夹具](test/fixtures/trace/README.md#vcs-driver-and-load-matrix)
- 解码器视图的实例标识改用 Web Crypto 的随机字节。标签按钮的布局断言等待重绘后取两行坐标，项目往返测试连续通过 8 次。加载真实 MAC FSDB/KDB 及大型 FST 的全量 UI 回归 40 项通过、4 项跳过，覆盖项目恢复、标签及 UART。
- Verilator 展开树读取参数时，识别 `GPARAM` 和 `LPARAM` 的已展开常量。两种仲裁构建在 VCD 和 FST 中分别核对 `PreferHart1=0/1`。使用同一份修改版 VIDE 后，Linux VS Code 与静默 MCP 的 FST/VCD 静态图和时间图逐项相同，报告仅归一化本地 revision。每种波形有 16 条赋值及 34 个时间节点、43 条边。
- 真实 VCS 环路样本按一层起步自动续查，耗尽前沿后保留两条反馈边和 17 项缺口。未采集的 `hidden` 在分页缺口和报告中均可检索。
- 用真实 VCS VCD/KDB 对照隔离 filelist。嵌套 `-F`、宏、包含路径和顶层均回传实际配置，缺失的生成子清单及 `-licqueue` 出现在编译缺口，静态图仍可查询。改写构建清单中的源码哈希后，MCP 返回 `mismatched` 并保留波形观测。
- Linux 本地 VSIX 打包、桌面 Trace 和 Unix socket 冒烟通过。当前 Windows 冒烟使用生产注册目录函数，在 Wine 6 的 Windows x64 Node 22.22.2 和原生 Windows CI 上完成两宿主路由、取消与清理。原生 Windows 与 macOS 桌面 Trace 仍待复验。
- 启用可用的仿真和 KDB 样本后，修复工作树的 Node 回归 163 项通过、76 项跳过。原生 SDK-free Rust 回归 13 项通过、1 项忽略。

### 首轮核查记录

- Wave Workbench 的 TypeScript 类型检查、Prettier、构建和 Linux x64 VSIX 打包通过。Linux Unix socket MCP 冒烟通过，覆盖双会话路由、取消与正常退出清理。
- Node 独立后端全套回归 184 项通过、54 项跳过。另跑 Verdi NPI 的 KDB/FSDB 回归，6 项通过、22 项跳过、1 项失败。对 `slice_tb.tx.link.tx` 查询得到 `interfaceRange: [7, 6]`，其物理声明 `slice_tb.x.datum` 的 `packedRange: [7, 4]` 未随别名返回。普通信号解析填充位宽，NPI 的 `interfaceMember` 走独立查找入口。 [对应实现](native/src/kdb.rs) · [对应回归](test/kdb.test.js)
- VIDE 以 GCC 14 和 Python 3.11 重新构建并运行 `ide`、`project-model` 和 `preproc-expand`，354 项通过、6 项忽略。
- 当前 0.9.33 VSIX 与修改版 VIDE 1.3.0 在实际 Linux VS Code 1.124.2 完成桌面冒烟。用 Verilator 5.054 从当前仓库重建夹具，VCD 与 FST 逐项匹配，均有 16 条赋值、38 个时间节点和 50 条边。检查了 Driver、Load、分页、详细报告和 RTL 源码跳转。较早一组 Verilator 夹具的 Load 查询找不到 `TOP.trace_tb.request`。
- 用当前 `native/vpi_execution.c` 重建 VCS 入口与值变化 fixture。分开封装有语句入口与仅值回调两份记录，覆盖同值 NBA 的入口断点、步进、自然退出和在线/离线事件序列。
- 复跑 Verilator 两种仲裁构建、匿名 generate、多实例执行顺序、在线流水线及语句断点。VCS 复跑嵌套守卫、索引位段、部分越界、多个 wait 形式和同位段 NBA。
- 同位段 NBA 的 Linux 桌面与静默 MCP 已逐项对照 VCS 在线/离线与 Xcelium 离线的六份分页图。Xcelium 的回调可核对物理值序列，VCS 的合并更新保留未观测结果。 [复现步骤](test/fixtures/trace/README.md#same-range-nba-writes-in-vcs-and-xcelium)
- 当前静默 MCP 使用同次 OpenTitan MAC FSDB、KDB 与执行 JSONL 回放 `u_imem.mem[36] @ 931000 ps`，核出四次实际字节提交。取指和文件读取之间的其余归因仍按上表验收。
- Trace Playwright 专项为 6 项通过、1 项跳过，包含约 499 MB 的 Verilator FST 及层级源码联动。常规全量 Playwright 为 34 项通过、7 项跳过、3 项失败，失败集中在解码器的项目还原、叠加值和 UART 参数测试。

### 静默 MCP 性能复测

Linux x64 使用当前工作树构建和 Release VIDE。查询限制为深度 3、256 信号、512 赋值。打开波形、接入展开数据库后测量单次请求墙钟时间。同一进程重复传入显式 filelist，重复请求耗时包含配置准备。

| 样本 | Driver 首次 / 重复 | Load | 时间图首次 / 重复 | 时间图摘要 / 节点页 |
| --- | ---: | ---: | ---: | ---: |
| Verilator 小 FST `multi.q @ 5` | 165 / 143 ms | 141 ms | 162 / 146 ms | 643 / 2,902 字节 |
| OpenTitan RV32A FSDB `hart_q @ 280000 ps` | 3,001 / 2,813 ms | 2,883 ms | 2,957 / 2,844 ms | 972 / 15,968 字节 |

FST 有 9 个节点和 18 条边，FSDB 有 33 个节点、39 条边和 19 个缺口。Driver 响应分别为 2,423 与 112,705 字节。RV32A Load 响应为 741,873 字节。FSDB 节点页首次读取约 10 ms。这些数据是单机单次采样。

重新构建独立读取器后，对同样的两个样本执行十条请求，测试进程与子进程的最大 RSS 为 518,008 KiB，合计墙钟耗时 16.17 秒。RV32A 时间图首次 3,077 ms，复查 3,004 ms，首次节点页 3 ms。该峰值是 `time -v` 报告的单进程最大值。

向上层次引用反查复验后，同组十条请求合计 17.36 秒，最大 RSS 为 515,784 KiB。RV32A 首次 Driver 为 3,061 ms，重复 Driver 为 3,070 ms，Load 为 3,328 ms，首次和重复时间图为 3,447 和 3,301 ms。时间图保持 33 个节点、39 条边和 19 个缺口。草稿对局部图中的每个信号执行全工作区查询时，实测 Load 耗时 36.10 秒。当前实现对每次局部查询的根信号查找非祖先引用，图中其他信号沿用祖先模块检查。

RV32A 的独立 VIDE LSP 进程加载 189 个编译根。深度 1 的 `hart_q` Driver 首次 2,255 ms，热查询 48 ms，修改 RTL 后首次 2,260 ms。另一文件的 TB 查询在修改前后分别为 343 和 327 ms。本次采样记录了响应时间和图的等价性。

单独分段计时复查中，RV32A 的 References 为 75,519 ms，随后 Rename 为 78,595 ms。该次 Trace 冷查询为 2,275 ms，热查询为 51 ms，修改后为 2,307 ms。导航超时与已证实的功能结果分别记录。

双 hart 回放单批四条时间查询约 27 秒，每条约 6.5–7.0 秒。分段计时中，每条请求的首个 VIDE 查询约 4.7 秒，波形采样约 1–3 ms。测试在同一 MCP 会话内加验了两次保持查询，原有 20 秒的子进程超时不足。该夹具允许 40 秒，产品查询预算沿用原值。

同一 OpenTitan MAC VCS 探针可执行文件每种模式运行三次。关闭执行采集时墙钟耗时 1.10–1.12 秒，启用 12 路观察和执行记录时为 1.09–1.13 秒。峰值 RSS 的两组范围均在 153–157 MiB。每次采集生成 1,532 个事件及 276,555 字节的原始 JSONL。六次仿真均得到 `x28=480`。这些数据测量同一二进制文件的采集开关。

### VIDE 验收

| 改动 | 本地验证 |
| --- | --- |
| 读写引用分类 | `cargo test --locked --offline -p ide --lib semantic_index::` 通过 7 项，覆盖读写、端口方向和宏实参映射。 |
| 静态分析 | `cargo test --locked --offline -p ide --lib assignment_trace::` 通过 41 项，覆盖 Driver、Load、层次索引、虚接口缺口和长 `case` 优先级。上一轮完整 IDE 通过 247 项、忽略 6 项。 |
| LSP | 实际 Release 服务器通过跨文件 XMR、189 个编译根的 RV32A 增量查询及 Definition、References、Rename。静默 MCP 使用同一服务器通过 VCD、FST、FSDB 查询和取消。 |
| VS Code 扩展 API | 在 `editors/vscode` 执行 `npm run typecheck` 和 `node --import tsx --test test/analysisApi.test.ts`，两项 API 测试分别核对超时、取消及拒绝旧会话的响应。Linux VS Code 1.124.2 安装两份当前本地 VSIX 并核对源码跳转。 |

### 原生平台

| 平台 | 核对结果 |
| --- | --- |
| Linux x64 | 本地 VSIX、Tcl、两种打包读取器和 MCP IPC。桌面结果见本轮实测。 |
| Linux arm64 | 当前 `main` 的 CI 打包与包冒烟通过。桌面 Trace 待测。 |
| macOS x64 / arm64 | 当前 `main` 的两项 CI 打包与包冒烟通过。两种架构的原生桌面 Trace 待测。 |
| Windows x64 / arm64 | 旧 CI 在第二宿主命名管道注册断言失败。当前 `main` 两个架构的日志均报告 `MCP local IPC smoke passed on win32`。VS Code 桌面 Trace 待测。 |

旧平台工作流使用 `8707800`。之后的冒烟脚本改用生产注册目录函数，本轮手动从 `main` 的 `1e200f0` 运行六平台矩阵。当前 HEAD 的普通 Checks 在 `npm run format:check` 失败。本地核查已修正 `wave-tools.ts` 的格式。 [六平台复验](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/45012295235) · [旧平台工作流](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/44798601976) · [HEAD Checks](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/44922011340)
