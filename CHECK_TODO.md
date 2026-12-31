# Wave Workbench 检查 TODO

[当前实现目标](IMPLEMENTATION_GOAL.md) 优先完善自动化波形分析。此清单记录验收、复核与需要实际环境的检查。功能实施见 [多引擎解码器计划](DECODER_PLAN.md) 与 [RTL Trace 实施计划](RTL_TRACE_PLAN.md)。

[对照 Verdi 手册的分阶段 TODO](VERDI_GAP_TODO.md) 记录双运行比较、波形查看、因果追踪和在线调试的功能差距及验收用例。

## 自动化波形分析

- [x] 对 `examples/demo.vcd` 通过前台处理器、后台 stdio 和 Tcl `waveTool` 交叉验证六个数字分析接口。前台测试使用模拟的 VS Code 宿主和真实 Native Reader。
- [x] 对照 Tencent/wave-mcp `c1fdbf0` 的 `examples/sample/dump.fst` 检查 10 个边沿、2 路活动统计、5 个窗口和 1 笔事务。CRC 两份 FST 的按事件和按上升沿对比都得到 3 路分歧，最早在 35 ns。无采样的 `GOLDEN` 单独报告 `missingSample`。
- [x] 对 VCS `apu_dispatch_cases/overlap.fsdb` 比较 Verdi SDK 与 Rust 独立读取路径。以 `cv32_apu_overlap_tb.dut.clk_i` 上升沿的稳定值采样，`apu_req && apu_gnt` 开始，`apu_rvalid` 结束。两边 292 个边沿、6 个握手窗口、5 笔 FIFO 配对、1 个未完成请求和 1 个未配对响应一致。
- [x] 在独立 VS Code 1.124.2 扩展开发宿主中打开示例 VCD，前台 MCP 和前台 `wave_tcl` 调用的六个接口均与后台结果逐项一致。Linux 本地 MCP IPC 冒烟通过。
- [x] VS Code 桌面上用 512 路、每路 3600 个采样的 VCD 并行读取六份输入。前台和后台分别显示「比较多次仿真」，MCP `notifications/cancelled` 后状态栏清空，取消请求无迟到结果，后续 `wave_list` 成功。
- [x] 无波形 RTL 会话验证 filelist、已有 `vide.toml`、修改版 VIDE 的 drivers/loads、输入变化和关闭。腾讯 UART 样例 `tx_serial` 的四处驱动行与 pyslang 一致。当前从源码位置或行内唯一标识符进入。
- [x] `xprop` 的 `data_out` 数据依赖包含 `byte_cnt[2:0]`，计数器在测试区间始终为 X。`fsm_stuck` 的 `state` 控制依赖包含 `ack`，180–230 ns 内 `req=1`、`ack=0`、`state=01`、`rd_count=3` 均保持。两例保留部分覆盖和候选标记。
- [x] `wave_diff_trace` 在 35 ns 定位 `crc_diff_tb.dut.crc` 的 `0110` 与 `0111`。用两份 Verilator JSON 和各自的编译宏追踪 `crc[0]`，分别定位源码第 52 和 50 行，参考侧多一个 `data[0]` 输入。独立 VS Code 1.124.2 宿主加载修改版 VIDE 1.3.0，验证双波形、两个追踪图、游标和标记。前后台图与驱动结果一致，前台 Tcl 复核静态负载、活跃驱动和追踪图。
- [x] `test/fixtures/trace/trace_tb.sv` 分别关闭和启用 `TRACE_PREFER_HART_1`，用 Verilator 生成 VCD 及独立的执行记录。`TOP.trace_tb.dut.owner_q` 于 3 ps 首次分歧。两侧 `cursorExecution` 均匹配源码第 47 行、提交序号 7、写入值分别为 0 和 1。参考侧同值写回，最近波形变化仍为 tick 0。
- [x] 腾讯 UART 的 Verilator JSON 可列出 `u_tx`、`u_baud_gen`、3 个模块和 `u_tx` 的 12 个信号。按 `uart_top.u_tx.tx_serial` 找到 4 处驱动。
- [x] 2026-12-25 在独立 VS Code 1.124.2 开发宿主加载修改版 VIDE 1.3.0，复验 CRC 双编辑器、双追踪图和标记，新增 JSON 实例、文件与信号查询、层次定位、按赋值查询、默认窗口、跨进程均匀抽样和前台 Tcl 转 FST。比较跨请求的驱动证据和图时排除每次独立生成的 `revision`。
- [x] `npm test` 通过 423 项，失败 0 项，按环境和夹具跳过 772 项。单独复跑数字查询、差分、静态设计、驱动及追踪显示的 29 项测试全部通过。Linux MCP IPC 冒烟通过。
- [x] 对照真实 Verdi `fsdbreport`、腾讯 `pylibfst` 和两条 FSDB 后端，逐拍核验 1168 个值。两版 nCompare 核验 CRC 和 CV32 共 18 段差异。见 [批次 1483](VERDI_GAP_TODO.md#长期对齐批次-1483)。
- [x] 复验大型 KDB 与 VCS-MX 混合语言的多运行首分歧、双图、源码、标记和 Tcl。Earlgrey 三运行分歧位于 `3706235701 ps`，VHDL 双运行分歧位于 `3 ns`。 [全芯片与混合语言证据](RTL_TRACE_AUDIT.md#2026-12-27-全芯片和混合语言分歧追踪)

### 2026-12-31 从静态上游到在线变化

- [x] SSH 端重新安装修改版 VIDE 后核对安装目录和本地 release 的 SHA-256。清除 `WAVE_WORKBENCH_VIDE_PATH` 后 28 项真实 VCS 回归通过。 [修改版 VIDE 重建复验](RTL_TRACE_AUDIT.md#2026-12-31-修改版-vide-重建复验)
- [x] 从新旧构建记录生成同一份 3,310 路上游采样清单。逐一试采额外的 6 个打包结构体与两个块内向量，核对字符串的排除理由。 [静态清单](RTL_TRACE_AUDIT.md#打包结构体和块内信号的静态清单)
- [x] 核对启动时无回调的初值及拆分总线的同刻变化。通过 MCP、Tcl 验证按 VPI 采样离线重建时间图。 [采样投影](RTL_TRACE_AUDIT.md#复现在线采样范围)
- [x] 用修改版 VIDE 追踪 `apu_en_o`，复核 37,331 次续查、150,746 条端点路径及 124,367 处 tick 0 证据缺口。 [自动遍历和时间图校验](RTL_TRACE_AUDIT.md#自动遍历和时间图校验)
- [x] 从 Driver 规划 3,302 路 VCS 采样，核对两版 VPI、两条 FSDB 路径及拆分成员。复核 4,096 路边界和 300 输入宽赋值。 [静态规划和重新采样](RTL_TRACE_AUDIT.md#静态规划和重新采样)
- [x] 在前台选 `ready` 导出，逐项比对菜单、MCP 和 Tcl 的清单，按清单启动 VCS，查询 tick 1 并打开原理图。 [使用方法](RTL_TRACE_QUICKSTART.md#从上游生成-vcs-采样清单)
- [x] 在 VS Code 中用封存的 VCS 采样核对菜单预览、五种 MCP 和 Tcl 调用、移动游标及工作区重开后的信号和采样来源。 [前台采样与工作区恢复](RTL_TRACE_AUDIT.md#前台采样与工作区恢复)
- [x] 缓存已封存块，在同一时间窗一次扫描多个信号。三轮复跑并核对时间图及报告内容。 [大图耗时对照](RTL_TRACE_AUDIT.md#大图耗时对照)
- [x] 对执行记录建立有文件指纹和波形哈希保护的连续前缀索引。回放和离线各做三轮 128 窗口复测，返回事件 SHA-256 一致，并覆盖损坏缓存、日志修改、序号缺口和重复目标。 [执行记录窗口](RTL_TRACE_AUDIT.md#大图耗时对照)
- [x] 在同一份 VCS 采样范围内逐字节核对在线、回放、FSDB 配合记录离线复查的时间图。3,302 路与补采后的 3,320 路均通过，另逐项核对回调和 54 组 MCP / Tcl 分页。 [三模式全图复验](RTL_TRACE_AUDIT.md#三模式全图复验)
- [x] 用两个读取器核对嵌套结构体与枚举数组的 22 个 FSDB 成员、45 位总线、升降序和 X/Z。三种模式下从 `ready` 续查 `packet` 的同刻三次变化。 [拆分总线续查](RTL_TRACE_AUDIT.md#拆分总线续查)
- [x] 在 4,096 路和 CV32 两个样本上核对批量封存前后的 JSONL、尾页同刻变化及两条 FSDB 路径。 [封存参考波形](RTL_TRACE_AUDIT.md#封存参考波形)
- [x] 检查同刻变化的局部顺序，用真实 CV32 复现并修复 3 个失联节点。按端点、上游边、历史锚点及最短路径核对全图。 [启动时的总线续查](RTL_TRACE_AUDIT.md#启动时的总线续查和全图可达性)
- [x] 从工作区实际配置启动前台和后台 MCP，核对两例 KDB 查询、Tcl、图和报告。实测原理图鸟瞰图与目标节点的重叠面积。 [工作区复测](RTL_TRACE_AUDIT.md#工作区-mcp-和原理图复测)
- [x] 在无手写路径映射的工作区绑定插桩 KDB。核对 VCD 和 CV32 FSDB 的原始行号、编译输入、求值和提交。修改探针映射或在重编译前改动副本时拒绝复用。 [探针源码复验](RTL_TRACE_AUDIT.md#插桩-kdb-与原始-rtl)
- [x] 核对两个 FSDB 读取器从 `apu_en_o` 续查时遇到的重复循环。相同绑定只扣一次位映射预算，区分实例、循环边界和条件。 [静态位依赖复验](RTL_TRACE_AUDIT.md#循环赋值的位依赖与重复续查)
- [x] 复用含 VCS 写入探针的已核验记录前缀。校验跨窗求值和提交、日志更改、未提交写入及 1,024 次续查的 314 个导出文件。 [计时与校验](RTL_TRACE_AUDIT.md#大图耗时对照)
- [x] 在 `evidencePaths` 和报告中从 `apu_en_o` 追到取指和 TB 的实际写入。核对各节点的求值、提交和采样回调序号，保留路径上候选边的证据等级。 [路径示例](RTL_TRACE_QUICKSTART.md#核对路径上的实际写入)
- [x] 在大 `case` 解码器采集阻塞写入的选择值和内部条件。核对六次 `apu_en` 置位和两种 FSDB 读取路径，逐项比较增加探针前后的 55,793 次采样与写入事件。 [分支复核](RTL_TRACE_AUDIT.md#阻塞写入的分支入口)
- [ ] 在同一进程连续运行带写入探针的完整在线和回放报告，检查旧图访问、内存保护和余下的续查点。

### 2026-12-30 从总线变化追到控制输入

- [x] 按信号查输入、使用点和证据缺口。复核时间点到 Driver、Load 的跳转，单列只能跳到整数组的存储器。 [上下游导航](RTL_TRACE_AUDIT.md#从节点查看所有输入和使用点)
- [x] 从 VCS 的目标和时钟开始，用 MCP、Tcl 导出的监视列表做六轮补采。核对初值回调、在线回放与 FSDB 执行记录的 101 个时间节点和 108 条边。 [补采核验](RTL_TRACE_AUDIT.md#从在线缺口补采输入)
- [x] 在 FPnew 的四个运算组核对 5 位状态的字段名、位号、原理图和报告。核对 Verdi SDK、独立 FSDB 和 VCD 上的多路归约、未采样局部变量、X/Z 和源码跳转。 [循环输入核验](RTL_TRACE_AUDIT.md#未转储的循环归约输入)
- [x] 在 VCS 实测 256 路监视，分别对注册序号 64 和 255 设置条件采样及变化断点。复用旧探针核对 64 路限制和剩余补采列表。 [在线容量核验](RTL_TRACE_AUDIT.md#扩大在线采样范围)

- [x] 用 VCD 和两种 FSDB 入口逐位重走 168 条静态路径，核对循环赋值、反向 Load 与 12 个真实 `lzc` 实例。 [逐位路径](RTL_TRACE_AUDIT.md#循环内的逐位路径)
- [x] 从 150,746 个时间端点读完最长 69 跳的证据路径。检查跨页链接、源码行和 VS Code 预览跳转。 [分页核验](RTL_TRACE_AUDIT.md#长路径和跨页导航)
- [x] 在同一组真实分段上对照时序、Driver 和 Load 的合并图与内存占用，核对预算中止时的待查入口。 [内存复核](RTL_TRACE_AUDIT.md#大图内存复核)
- [x] 从缺失的 `q[4]` 和 `q[6]` 区分静态候选写入，核对三种读取方式、图分页、报告与 Linux 桌面右键源码定位。 [候选写入](RTL_TRACE_AUDIT.md#缺少波形时核对候选写入)
- [x] 核对 150,649 个节点、4,668,122 条报告链接和剩余 121,897 条起点缺口。固定输入回放 16,000 段并比较结果哈希和回收后堆内存。 [大图与报告复核](RTL_TRACE_AUDIT.md#大图与报告复核)
- [x] 复查 `any_enabled_multi` 的实际生成分支及 KDB 缺失的 `reg_ena`，用 VPI 直连端口清单核实两种读取器的 Driver 和 Load。对同一组结构体表项、枚举函数、未知及越界下标合计运行 72 次查询。 [结果与边界](RTL_TRACE_AUDIT.md#生成块端口和常量查表)
- [x] 对同一过程中的三个同名计数器分别核对写入范围、条件和右值位选。两种 KDB 入口复查 FPnew 的 12 个 `in_tmp` 实例及 `local_operands`。 [实测](RTL_TRACE_AUDIT.md#过程循环和参数化位选)
- [x] 同一个模块使用标量和升序向量两种类型参数，交叉核对实例位宽、下标、端口和 X/Z 值。复读 18 份单信号报告并渲染全部 99 张图。 [实测](RTL_TRACE_AUDIT.md#类型参数与实例位宽)
- [x] 在 VCD、Verdi FSDB 和独立 FSDB 核对计数器自反馈、同宽不同字段的类型参数、成员变化顺序和生成式多路选择树。核对深度 1 续查与深度 8 的目标位和图规模。 [实测](RTL_TRACE_AUDIT.md#打包计数器结构体和多路选择树)
- [x] 以 FPnew `info_q` 复查 120 个字段，在三种读取方式下对照 42 对多维结构体时间图。核对同循环不同输出的位选和下标变化的次序缺口。 [实测](RTL_TRACE_AUDIT.md#多维结构体与多输出循环)
- [x] 强制每段深度为 1，核对数组、结构体和整总线自动续查与手动选点。用 VCD、Verdi FSDB、独立 FSDB 比对同一位在两个时刻的值与来源。 [实测](RTL_TRACE_AUDIT.md#分段时间图的数组和成员)
- [x] 从非零下标的结构体成员反查输入位，验证 X/Z、打包数组的行偏移和跨模块端口。核对 FPnew 接口扩展后的静态图连通性。 [样例与结果](RTL_TRACE_AUDIT.md#生成端口与结构体数组)
- [x] 追踪含同名循环变量的多个生成实例，逐位核对 X/Z、双下标、参数化复制和枚举端口。 [过程循环核查](RTL_TRACE_AUDIT.md#过程循环和参数化位选)
- [x] 对 CV32 的 101,689 个时序节点逐一复核根可达性和报告引用。 [大图复核](RTL_TRACE_AUDIT.md#大图与报告复核)
- [x] 核对多维 packed 端口和数组查询的位号。按 VCS 实例覆盖值检查升序生成掩码、枚举数组、局部变量和 `case` 默认分支。用同一记录复测大图的导出峰值和链接。 [核验结果](RTL_TRACE_AUDIT.md#生成分支局部变量和打包数组)
- [x] 从 `apu_en_o` 按 Driver 和 Load 方向检查每条赋值的可达性。用同一份 KDB 和不同的转储核对重复声明、枚举、比较端口和 FSDB 表达式切换。 [端口与事件对照](RTL_TRACE_AUDIT.md#端口连接与-fsdb-事件)
- [x] 对照整条信号、分片和源码声明三次静态结果。核对 VCS 未转储的升序总线、Verilator VCD 与 FST 的数组初值和后续写入。在完整时间图核实 tick 0 证据及 2,262 组触发关系。 [静态续查与起点证据](RTL_TRACE_AUDIT.md#静态续查与起点证据)

- [x] 用修改版 VIDE 复查门、双向开关的 Driver 和 Load、数据脚、控制脚、位选择与延时。分别从整条总线和单个位查询，核对同一 tick 的多次变化。
- [x] 对齐在线、回放及离线的逐位 X 来源、保持期间的驱动交接、强制与释放、开关控制变化。核对 544 组点查和 143 组从 tick 1 开始的区间查询，另记录 tick 0 的采样差异。 [复现及边界](RTL_TRACE_AUDIT.md#2026-12-30-从总线变化追到控制输入)
- [x] 核验菜单、前台和静默 MCP、Tcl、争用原理图、键盘与右键跳转、添加波形及 201 份争用、门和延时输出报告。检查快照间保持值、过期续页和运行条件不符的行为。
- [x] 验证自动历史经过多级固定延时、端口和高频输入，保留实际触发的输入变化。回看 tick 5020 之前的两段争用并核对临时存储失败时报告的缺口。 [回看和延时](RTL_TRACE_AUDIT.md#延时门和归档回看)
- [x] 用实际翻转 5,000 次的目标信号和同波形的强制驱动信号复查末次 X。核对跨层级端口方向、延时与回调次序，前台从保留会话打开完整上游图。 [密集波形及跨端口证据](RTL_TRACE_AUDIT.md#延时门和归档回看)
- [x] 从 `data @5017` 的争用采样 #35017 跳到循环后的第 21 行，核对输入回调 #35016 和入口 #35015。模拟 6 秒启动延迟，VCS 会话可暂停。 [前台验证](RTL_TRACE_AUDIT.md#前台和平台验证)
- [x] 反查 APU 的 306 个未接合请求，区分整字、位选和静态预算。用升序、降序计数器核对在线、回放、带记录和普通 FSDB 的回溯。 [续查核验](RTL_TRACE_AUDIT.md#接回位选与整条总线)
- [x] 从 `apu_en_o` 启动长任务，核对 14,048 次续查、95,221 个端点及 2,088,755 处链接。复读时间图时计入已接合的续查，按缺失证据保留 `partial`。 [APU 全图复核](RTL_TRACE_AUDIT.md#从-cv32-apu-单信号遍历到全部可达端点)
- [x] 用四路和三路生成树核对按实例选择分支、打包结构体字段与枚举。用 APU 的整字输出核对同 tick 地址切换时的两个存储器候选。 [核验样本](RTL_TRACE_AUDIT.md#生成树实例参数和存储器读)
- [x] 用 UCLI 的 27 组读数核对 VCS 启动参数、NPI 和独立 KDB。覆盖旧波形、源码变化、构建库变化、位宽冲突、空生成分支和打包枚举数组。 [实例取值](RTL_TRACE_AUDIT.md#生成树实例参数和存储器读)
- [x] 用 `mem[38][9]` 和 `idata[2]` 对照 VCS 在线、封存回放与 FSDB 离线的字下标、镜像内容及回调顺序。用缺样和后续字节写入验证来源边界，在桌面从时间图右键跳转到 `overlap.hex` 第 7 行。 [初值来源](RTL_TRACE_AUDIT.md#从动态地址到镜像文件)
- [x] 对在线动态地址读建立补采清单。`idata[2]` 在地址 35、36、37、38 的同槽候选保留字下标，下一次 `wave_trace_signal` 返回缺少的 VCS 监视路径。MCP 和 Tcl 计划一致，已加入 `x_memory_image_tb.sv` 回归。
- [x] 使用早期执行记录及新 VPI 取值各复跑一次 `apu_en_o` 长任务，逐个核对图中端点、报告链接和未决证据。 [两种录制方式](RTL_TRACE_AUDIT.md#同一信号的两种录制方式)
- [x] 运行 Linux x64 桌面、QEMU Linux ARM64、Wine Windows x64 的适用冒烟。原生桌面验收见下方 [RTL Trace](#rtl-trace)。

### 2026-12-29 在线与离线 X 追踪

- [x] 从一个信号对照 VCS 在线采样、回放与离线执行记录。40 个样本的 396 组查询及补充的 93 组查询通过，逐页核对驱动变化、来源、缺口及 MCP 和 Tcl 的详细报告。 [证据和适用范围](RTL_TRACE_AUDIT.md#2026-12-29-从一个信号追踪-x-来源和持续争用)
- [x] 从保持 X 的总线回到首次争用，复核其后驱动交接。用 VCD、FST 核对默认历史回溯。用 VCS FSDB 核对时钟采样前的 `initial`、总线序号与位序号、force、release 和监视不完整的诊断。
- [x] 用同一份 KDB、FSDB 和执行日志复核固定延时。`held_driver` 的 3 处静态过程时序缺口均已解析，逐个查询输入并用 Tcl 复读。核对 `clk` 在 tick 6 保持 tick 5 的写入。
- [x] 从已安装的 VS Code 扩展菜单打开暂停与停止后的在线报告，核对选择向量位后的源码位置和添加扇入波形。
- [x] 复读 33 份导出，解析 267 个图文件，渲染 35 个 X 图。核对超过摘要容量的 32 个来源以及跨页的 80 条驱动变化。

### 2026-12-27 单信号 Trace 复核

- [x] 用外部覆盖验证无延迟连续赋值的游标计算。基准侧 `1 → 1`，注入侧 `1 → 0`。分别记录表达式与波形差异、实际的仿真器操作及可验证的证据等级。
- [x] 续查时保存累计静态与时间图，导出失败后原游标可重试。RV32A 逐页验证 10,773 个时间端点，三方向均已走完可查询入口。 [续查结果](RTL_TRACE_AUDIT.md#2026-12-27-续查报告与离线图页)

- [x] 导出四组单信号报告和 VCS 同范围、嵌套拼接写入的离线、暂停、回放报告。关闭宿主后核对已采集端点，RV32A 归档保留 1,836 个端点。 [复读结果](RTL_TRACE_AUDIT.md#2026-12-27-导出与离线复读)
- [x] 核对 VIDE 预处理改动前后的 17 份输出，复测 Linux arm64 用户态和 Windows x64 Wine 环境的 MCP、Tcl 和原生进程。Windows 版 VS Code 在 Wine 中复核双包安装和 VCD/FST。 [平台证据](RTL_TRACE_AUDIT.md#2026-12-27-全芯片索引优化与平台验证)
- [x] 在 VCD、FST 和 Tcl 对照 A 游标值、选中变化、证据路径和图覆盖。1 ms 续查预算仍保留三张初始图及待查游标。
- [x] Earlgrey 全芯片从 VCS 的构建记录自动恢复 UVM 与 RTL，复核 1,485 个根输入、1,611 个实际编译文件和三方向的分时续查。验证 include 遮蔽、同长度文件替换、关闭后的清单失效。
- [x] 从 Xcelium 原波形、Verilator 展开树及 `sources.f` 独立生成写入探针。`q`、`q[2]`、`q[1]` 的 13 个 `changeOrder` 选择逐个匹配 RTL 行、物理回调和提交。
- [x] 2026-12-27 拼接写入在 VCS 和 Xcelium 分别核对 19、21 组波形选择。VCS 在线暂停时对照执行日志与实时流，13 组结果的实际写入、贡献位、源码和回调相符。[位级证据](RTL_TRACE_AUDIT.md#2026-12-27-嵌套拼接写入)
- [x] 四组工程逐页读取静态两方向和时间图。续查后核对节点身份、边引用、末端路径、赋值索引和报告。最小工程走完可查询分支，保留 16 处初始顺序未知。[性能记录](RTL_TRACE_AUDIT.md#2026-12-27-三方向续查和插桩开销)

- [x] Linux VS Code 安装两份 VSIX 后，从 A 游标、前台 MCP 和 Tcl 复查单信号追踪。静默 MCP 复查无波形静态工程及分页续查。
- [x] VCS KDB 验证兄弟实例短路径、带宏的跨层引用、虚接口物理读写和同一时刻多次写入。Verilator 宏赋值验证两个实例、两个调用点和六次提交。
- [x] RV32A 两次仲裁，在线暂停和离线回放均匹配提交、同值数据来源及握手回调。多驱动用例逐一验证 `changeOrder` 与未观测的写入。
- [x] 对照独立 KDB、Verdi NPI 的多实例接口参数、升降序位段和拼接映射。
- [x] VCS 同范围合并写入按语句采集 NBA 标记。2 ns、4 ns 的总线和两个位选在离线、在线和回放中核对了六个标记、两次提交及四个观测缺口。 [验收数据](RTL_TRACE_AUDIT.md) · [复现](test/fixtures/trace/README.md#vcs-site-tags-for-coalesced-writes)
- [x] 在 Linux 桌面复查四组信号、104 次 A 游标切换及六个 RTL 赋值链接。在线与回放共 18 组前台 MCP 与 Tcl 查询核对写入摘要和图表。 [性能预算](RTL_TRACE_AUDIT.md#2026-12-27-配套-vsix图表与性能预算)
- [x] 在 Linux、macOS、Windows 的 x64 和 ARM64 原生桌面安装两份 VSIX，用 VCD、FST 分别核对追踪结果。 [六平台双包验收](RTL_TRACE_AUDIT.md#六平台双包验收)

### 2026-12-26 腾讯原名接口验收

- [x] 对照 Tencent/wave-mcp 1.1.1 `c1fdbf0a9b3b66c5251b94351943031e3132d97a`。从上游 `server.py` 抽取 37 个公开工具，在 Workbench 的 `tools/list` 中逐项核对名称、参数名和必填项。前台和后台各自的 MCP 与 Tcl `waveTool` 都在独立 VS Code 1.124.2 开发宿主中通过全部 37 项。双波形检查两侧游标、标记、信号、注释、浏览器地址及关闭状态。
- [x] 使用上游客户端检查 37 个工具的类型、默认值及结果结构。前后台各通过 stdio 21 项和 HTTP 双客户端 19 项，另在后台通过认证、网表复用及审计 30 项。独立回归验证 `--session`、两个连接使用相同请求 ID 时分别取消与断连、令牌与查询内容的日志边界。
- [x] 将腾讯原版断言接到真实 Workbench stdio。245 项工具断言、12 个位选与数组用例、3 组精确时间查询、31 项差分断言通过。固定种子 937，887 组四态查询覆盖未知值、重复写入、嵌套表达式、交易 ID、双沿与越界窗口。
- [x] 1,584 组查询与差分参数边界、1,200 组不同时间精度、位宽和数组录制形式的差分通过。16 种时间精度下的 336,320 个显示标签与腾讯参考实现一致。浏览器双面板用 1 ns 与 100 ps 的独立录波复核缩放、拖动和恢复窗口。
- [x] 五份样例分别使用原会话、静态会话、仅映射、映射加录波、源码列表和 `.f` 文件生成的静态及带波形会话。共 40 个会话，6,512 项层次、信号与源码查询和 2,511 项波形、驱动与追踪对照通过。对同一份会话核对 `_fp` 与 `_query`。单独生成的网表路径不同，比较时排除对应数据集标识。耗时、运行时 ID 和解释文案单独处理。
- [x] `vcd2fst` 的 `fastlz`、`lz4`、`zlib` 三种输出逐事件核对，另测串行回退、错误退出和缓存命中。重开显式输出目录核对数据指纹、实时会话的默认值与新会话隔离，独立修改过的 `netlist/maps.json` 得以保留。
- [x] 1,000,003 周期 FST 的 3 个均匀时钟样本和总边沿数一致。前 220,003 周期内读到 440,005 次时钟变化，命中 220,002 个正时长窗口，另核对状态迁移和事务配对。独立双波形用例在 440,003 ns 捕捉晚发分歧，数据超限的比较报告 `coverage: truncated`。
- [x] CV32 `overlap.fsdb` 在 Verdi T-2022.06-SP2 环境通过腾讯 `fsdb2fst` 读到 8,989 条唯一路径，8,988 条可转换。筛选 `cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o` 后读到 13 条记录。通过用户级 Python 环境验证首次构建与后续使用。
- [x] CV32 210 个作用域、8,988 路信号共 103,888 项对照，VCS 两个四态设计共 5,312 项对照通过。双运行的 326 路分歧以腾讯工具核验，选定的 18 段差异另用 nCompare 核验。 [批次 1484](VERDI_GAP_TODO.md#长期对齐批次-1484)
- [x] 单测复核独立默认值、资源共享、旧版本冲突、输入变化、执行中关闭、FIFO 排队、超时、取消和空闲回收。释放最后一个会话后还在进行的查询持有自己的引用。
- [x] Linux x64 类型检查、编译、Tcl 和 MCP IPC 冒烟通过。`npm test` 通过 474 项、失败 0 项、按环境和夹具跳过 764 项。Rust 通过 23 项，单独复跑忽略项通过 1 项。Playwright 57 项全部通过，包含实际 AMS、VCS UVM、TL-UL、KDB、大型 FSDB 和 FST。`npm run format:check` 与 `858e430` 的 166 份已有告警文件逐项相同。
- [x] 纯 Verilator 与修改版 VIDE 对照 5 个示例、100 次驱动位置集合、356 次守卫判断和 138 个追踪根。对选中行差异使用 VCS 探针、VPI 与原始波形复核。保留默认分支和同值写回的语义差异。 [分支判定和实际提交](RTL_TRACE_AUDIT.md#2026-12-27-分支判定和实际提交)

### 复现命令

在仓库根目录执行 `npm run build`，准备匹配本机平台的 Native 后端。以下命令的第一个参数指向上述提交的本地检出目录。基础对照依赖 Python 3.10+ 与 `pylibfst`。`--protocol` 使用上游测试辅助程序，需安装该检出版本的依赖、`pytest` 和 `httpx`，PATH 需包含 `vcd2fst`。`--long` 包含 `--protocol`，生成独立长波形。下列命令在专用测试环境中运行。

```bash
python3 -m pip install /path/to/wave-mcp pytest httpx
python3 test/compare-wave-mcp.py /path/to/wave-mcp
python3 test/compare-wave-mcp.py /path/to/wave-mcp --protocol --rtl --long
python3 test/compare-wave-mcp.py /path/to/wave-mcp --verdi /path/to/apu_dispatch_cases
python3 test/compare-wave-mcp.py /path/to/wave-mcp --rtl --protocol --long --verdi /path/to/apu_dispatch_cases
python3 test/compare-wave-mcp.py /path/to/wave-mcp --routes /path/to/isolated-workspace /path/to/apu_dispatch_cases/overlap.fsdb
```

`--rtl` 同时检查 Workbench 原有的 CRC、X 传播和状态机工具，需支持 `--json-only` 的 Verilator 和修改版 VIDE，可用 `VERILATOR` 与 `WAVE_WORKBENCH_VIDE_PATH` 指定。新建腾讯网表的可选 Python 环境见[配置说明](COMMANDS.md#腾讯-wave-mcp-接口)。设置 `WAVE_WORKBENCH_WAVE_MCP_PYTHON=native` 可单独运行 Verilator 和 VIDE 路径。

`--verdi` 目录应含 `overlap.fsdb`、`issue_order_comparison/overlap.fsdb`、`simv.daidir`、`sources.f` 及对应源码。使用 PATH 中的 `fsdbreport`、`nCompare`、`vcd2fsdb`、`fst2vcd` 和 `vcd2fst`，`fsdb2vcd` 优先取自 `VERDI_HOME/bin`。联用 `--protocol` 时需 `fsdb2fst`，可通过 `FSDB2FST_BIN` 或上述专用 Python 环境提供。联用 `--long` 时还会调用 `vcs` 编译和运行两个腾讯四态 testbench。规则和报告写入临时目录。

`--routes` 需要独立的 VS Code 工作区打开当前版本并启用 `waveWorkbench.mcpEnabled`。测试前台会打开、调整并关闭 CRC 波形。命令在每条路径上从会话创建运行到关闭，重放腾讯样例和本机 CV32 录波，并访问本地视图服务。将 `WAVE_TEST_EXTENSION` 设为已安装扩展的根目录，可直接验证 VSIX 中的 `dist/mcp.js` 和 `dist/mcp-headless.js`。

## 腾讯工具对照

第一列名称可直接在前台、后台 MCP 和 Tcl 使用。第二列列出 Workbench 专用工具，分别沿用自己的参数和返回格式。见[会话与使用示例](COMMANDS.md#腾讯-wave-mcp-接口)。

| 腾讯工具 | Workbench 相关入口 | 已实现范围 |
| --- | --- | --- |
| `open_session` | `wave_open` | 打开会话目录或 JSON，解析相对路径、映射与 FST，支持复用和输入版本检查 |
| `close_session` | `wave_close`、`wave_static_close` | 释放该会话的默认值和资源引用，报告重复关闭 |
| `session_info` | `wave_list`、`wave_view` | 会话清单、数据集版本、网表健康度、查询默认值和运行统计 |
| `query_defaults_set` | `wave_query_defaults_set` | 按会话原子更新信号和时间，检查 `defaults_revision` |
| `query_defaults_get` | `wave_query_defaults_get` | 返回 tick、物理时间、信号和版本 |
| `query_defaults_clear` | `wave_query_defaults_clear` | 清空条件并递增版本 |
| `prepare_session` | `wave_open`、`wave_design_attach`、`wave_save_project` | 从 FST、VCD 或 FSDB 加可选 RTL 生成可重新打开的 `session.json` |
| `open_static_session` | `wave_static_open` | 从源码列表、`.f`、宏和包含目录构建无波形会话 |
| `convert_vcd_to_fst` | `wave_convert_to_fst` | `vcd2fst` 三种压缩选项、超时和缓存 |
| `convert_fsdb_to_fst` | `wave_convert_to_fst` | `fsdb2fst`、`.hier`、`info_only`、作用域与信号清单，兼容 Verdi 两步转换 |
| `find_instances` | `wave_static_instances` | 模块、父实例、名称、层数、数量和噪声过滤 |
| `list_modules` | `wave_static_modules` | 模块定义和名称筛选 |
| `scope_info` | `wave_static_instances`、`wave_static_signals` | 实例、定义、子实例和局部信号 |
| `list_signals` | `wave_search`、`wave_static_signals` | 端口和内部类型、名称、下划线规则、总线聚合 |
| `signal_info` | `wave_static_signal_info`、`wave_source` | 录波声明、方向、位范围与源码位置 |
| `signal_values` | `wave_signal_values` | 单点保持值、区间记录、位选、数组与全区间均匀抽样 |
| `signal_activity` | `wave_activity` | 起点初始化、终点变化、四态占比、首末变化与截断信息 |
| `find_time_windows` | `wave_find_windows` | 嵌套表达式、四态值、不可判定时长、最短持续时间和命中总数 |
| `signal_connectivity` | `wave_static_connectivity`、`wave_schematic` | 驱动、负载与跨层次端口连接 |
| `signal_drivers` | `wave_trace_drivers`、`wave_static_trace` | 赋值、数据和控制输入、唯一编号及源码行 |
| `signal_loads` | `wave_trace_loads`、`wave_static_trace` | 本地负载和跨模块端口 |
| `signal_fanin` | `wave_trace_drivers` | 上游依赖和深度、数量限制 |
| `active_drivers` | `wave_trace_active_drivers` | 游标时刻守卫、候选驱动及选择依据 |
| `driver_contributors` | `wave_driver_contributors` | 用同一会话的 `driver_unique_id` 读取赋值输入 |
| `trace_value` | `wave_trace_context` | 追溯驱动、守卫、波形值及分支依据 |
| `trace_x` | `wave_trace_x`、`wave_trace_x_causes` | 沿数据与控制路径追溯 X/Z |
| `files` | `wave_static_files` | 按文件名筛选和精确匹配、查文件内模块 |
| `sample_at_clock` | `wave_sample_at_clock` | 上升沿、下降沿、双沿、稳定值和均匀抽样 |
| `fsm_transitions` | `wave_fsm` | 状态集合、迁移计数、首次时间和守卫观察 |
| `signal_downstream` | `wave_trace_downstream` | 逐级下游连接与指定时间后的首次变化 |
| `fold_transactions` | `wave_fold_transactions` | 条件上升沿触发，FIFO 或四态 ID 配对，保留未配对记录 |
| `diff_waveforms` | `wave_diff`、`wave_diff_clusters` | 事件与时钟采样、`after`、多次运行分组、首分歧和覆盖标记 |
| `open_wave_view` | `wave_open`、`wave_diff_trace` | 单波形与双波形联动，返回 `view_id` 和本地浏览器入口 |
| `update_wave_view` | `wave_view`、`wave_present_trace` | 信号、游标、时间范围、标记和 Markdown 注释 |
| `get_view_state` | `wave_view` | 请求状态、实际面板状态、注释与版本 |
| `list_wave_views` | `wave_list` | 列出当前服务管理的波形组 |
| `close_wave_view` | `wave_close` | 按 `view_id` 或 `all_views` 关闭，释放本地监听 |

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

- [x] 在 185 ns 的 A 游标和 445 ns 的在线暂停点之间核对菜单取值。用真实 VCS 仿真、执行回放、VCD、FSDB、Tcl 和 MCP 确认 `apu_en_o` 的输入回调与 RTL 写入位置。比较插桩前后的 13,871 路数字信号记录。[执行核查](RTL_TRACE_AUDIT.md#2026-12-27-从波形变化定位到执行写入)
- [x] 默认 Node 堆完成带记录的 CV32 APU 遍历，复核 15,072 张分图和 4,171 份分项报告。检查无进展、缺少波形和初始时序证据的标注。[内存与完整度](RTL_TRACE_AUDIT.md#带执行记录的长任务)
- [x] 长报告改为按图和正文分段生成。验证多字节源码、跨页锚点、图围栏、取消清理和短报告兼容。按游标定位宿主，忙碌窗口可直接续查。 [大报告与窗口路由](RTL_TRACE_AUDIT.md#2026-12-27-大报告与窗口路由)
- [x] 从波形菜单、MCP 和 Tcl 一次启动单信号遍历，显示分方向进度并支持取消、重新开始和保存报告。RV32A、CV32 APU 在同一预算下的自动遍历与手工续查结果逐字节相同。扩大单段缺口预算后，CV32 APU 的前台与静默三份图再次逐字节相同。[长任务实测](RTL_TRACE_AUDIT.md#2026-12-27-单信号长任务)

- [x] 从单条信号自动追踪变化原因、所有可达驱动和静态负载。双配置仲裁器的 VCD、FST 和 Tcl 核对保持值、变化时刻、静态图、分页、限深后的续查入口及可选详细报告。独立 RTL 会话支持无波形查询。 [使用方法](RTL_TRACE_QUICKSTART.md)
- [x] 用修改版 VIDE 与真实 KDB 核对省略祖先的跨层兄弟实例引用。VCS 虚接口表达式按实际物理接口列出读写，带副作用的未知分支标为采集不完整。三次在线断点与回放匹配。同步和异步 Verilator DPI 作在线与离线对照。 [核查记录](RTL_TRACE_AUDIT.md)
- [x] 复跑 RV32A 两个 hart 的三种探针，在求值点截断同 tick 的候选回调，核对保持时刻仍可追到此前的 `ready`。测量同一个 189 根文件工程的冷、热查询。 [性能数据](RTL_TRACE_AUDIT.md)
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
- [x] 实测参数化 modport 的升降序、拼接和实例覆盖。独立 KDB 和 Verdi NPI 分别验证 VCD、FSDB 的 Driver、Load 及时间图，`BASE=5` 时的 `BASE+1` 指向第 6 位。 [核查](RTL_TRACE_AUDIT.md#2026-12-27-参数覆盖与位映射)
- [x] 对照 VCS 和 Xcelium 的重叠写入、同范围更新及嵌套拼接。VCS 同范围 NBA 在观测前合并时保留未观测。唯一可核对的 modport 延后传播可归因，存在竞争的回调保留候选。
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
- [x] 核对 macOS 和 Windows 的 VS Code 桌面 Trace、原生 MCP 和 Tcl。各架构均在 VS Code 1.124.2 复核源码跳转、图和报告。 [平台矩阵](https://github.com/AndreaFrederica/vscode-wave-workbench/actions/runs/52867846032)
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


## 2026-12-31 追踪核查更新

- [x] 路径候选按信号和十进制 tick 筛选，分页和端点级证据偏移可由前台、后台 MCP、Tcl 复用。
- [x] 选中路径可打开原理图、跳转 RTL、加入波形，并保留原报告图游标。
- [x] 3000 个重复时间接合不会再占用无绘制的零长度边预算，20 条随机端点路径均可渲染。
- [x] 缓存路径索引与直接计算结果一致，支持取消信号。
- [ ] 完成当前工作区同一进程在线、回放、离线三轮的最终内存证据并封存到验收目录。
