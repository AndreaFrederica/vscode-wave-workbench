# Wave Workbench 实现结构

扩展宿主、Tcl 命令适配和 Webview 源码使用 TypeScript。FSDB 和 KDB 由 Rust 独立实现和 Verdi SDK 提供两条读取路径，共用逐行 JSON 协议。

| 路径 | 职责 |
| --- | --- |
| `src/extension.ts` | 扩展激活、模块组装、打开的波形会话与当前会话 |
| `src/wave-commands.ts`、`src/wave-files.ts` | 通用 VS Code 命令、最近文件、波形工程打开与保存 |
| `src/wave-sidebar.ts`、`src/wave-source-navigation.ts` | 波形侧栏、源码与波形双向定位 |
| `src/wave-rtl-hover.ts` | RTL 悬停取值、端口与实参映射、总线解码 |
| `src/wave-analysis.ts` | 组装追踪模块，向扩展宿主与静默 MCP 提供统一入口 |
| `src/wave-analysis-projects.ts`、`src/wave-analysis-static.ts` | VIDE 工程生命周期、续查上下文校验，以及静态驱动与负载查询 |
| `src/wave-analysis-bindings.ts` | 波形信号绑定、位段投影、记录字段读取和静态续查 |
| `src/wave-analysis-context.ts`、`src/wave-analysis-observations.ts`、`src/wave-analysis-reports.ts` | 离线和在线采样、波形与执行事件关联、追踪报告 |
| `src/wave-analysis-design.ts` | 源码定位、原理图、执行探针映射与日志查询 |
| `src/wave-analysis-tools.ts`、`src/wave-analysis-trace-tool.ts`、`src/wave-analysis-graphs.ts` | MCP 请求派发、追踪参数和结果组装、图表分页及续查游标 |
| `src/wave-signal-report.ts`、`src/wave-active-drivers.ts`、`src/rtl-trace-path.ts` | 汇总单信号静态上下游、变化时间与实际写入，从证据端点提取路径、生成 Mermaid 图和可选 Markdown |
| `src/wave-signal-paths.ts` | 将证据路径绘成带时刻和源码的图，生成离线的上下游导航 |
| `src/wave-signal-export.ts` | 将本次追踪的快照按分区流式写入独立目录，保存 Markdown、JSON 和 Mermaid 图源 |
| `src/wave-trace-view.ts` | Trace Explorer 命令、选中信号、A 游标联动与视图状态 |
| `src/wave-trace-continuation.ts` | 续查请求、检查点校验、恢复批次、合并结果和续查报告 |
| `src/wave-vide-project.ts` | VIDE 仿真工程选择 |
| `src/wave-schematics.ts` | 信号与模块原理图面板、导航与恢复 |
| `src/live-debug-session.ts` | 在线仿真会话、VS Code 调试适配器与实时波形视图 |
| `src/wave-foreground-tools.ts`、`src/wave-tcl.ts` | 扩展宿主 MCP 工具、波形 Tcl 执行与日志 |
| `src/wave-tcl-console.ts`、`src/wave-dock.ts` | VS Code 调试控制台中的 Tcl 会话、波形编辑器的底部停靠 |
| `src/wave-decoders.ts`、`src/wave-clip-export.ts` | 解码器管理、波形裁剪与导出 |
| `src/wave-editor.ts` | VS Code 自定义编辑器注册、会话生命周期与 Webview 消息路由 |
| `src/wave-editor-surfaces.ts` | 波形 Webview 渲染、编辑器与底部面板之间的状态交接 |
| `src/wave-editor-queries.ts` | 波形窗口与概览、信号搜索与分页、虚拟信号及显示配置恢复 |
| `src/wave-editor-decoders.ts` | Webview 解码器请求、取消、规则目录及配置保存 |
| `src/wave-editor-backend.ts` | 读取波形元数据、恢复设计和视图、切换后端及回退 |
| `src/wave-editor-operations.ts` | 波形编辑器的数学、测量、模拟单位与滞回操作 |
| `src/wave-cache.ts` | 波形缓存预算、诊断和清理面板 |
| `src/wave-documents.ts` | 波形工程文档的打开、保存、备份与恢复 |
| `src/wave-design.ts` | 自动发现和手动接入设计数据库、恢复层次视图、为后端切换打开设计会话 |
| `src/backend-selection.ts` | 为 FSDB、KDB 和 VCD 选择并启动对应后端 |
| `src/viewer.ts` | 波形编辑器会话类型 |
| `src/backend.ts` | 子进程生命周期、请求编号、超时与行分隔 JSON 协议 |
| `src/kdb.ts` | 独立 KDB 会话、层次与源位置缓存 |
| `src/commands.ts`、`src/tcl.ts` | nWave 命令适配与 Tcl 子进程 |
| `src/rtl-selection.ts`、`src/source-sync.ts` | RTL 批量信号提取与实例跟随 |
| `src/view-state.ts` | 保存状态验证、虚拟依赖注册及规范信号恢复 |
| `src/shared/protocol.ts` | 信号、位投影、标记、波形块、保存状态及后端请求/结果类型 |
| `src/shared/signals.ts` | 宿主和浏览器共用的信号身份、标签、位投影及样式恢复 |
| `src/webview/wave.ts` | 波形 Canvas、虚拟列表、操作菜单、分组、标记和悬停 |
| `src/webview/sidebar.ts`、`src/webview/dom.ts` | 侧边栏交互及按元素 ID 推导 DOM 类型 |
| `media/` | HTML、CSS、SVG 静态资源 |
| `src/tcl/bridge.tcl` | Tcl 运行时桥，构建时复制到 `dist/tcl/` |
| `native/src/independent/fsdb/` | FSDB 声明、值页、索引、波形事件和连接求值 |
| `native/src/independent/kdb/` | KDB 归档、设计层次、信号声明和 RTL 来源 |
| `native/src/main.rs` | 两套后端的协议入口、波形查询、缓存和虚拟信号 |

扩展入口管理已打开的波形会话和当前会话。功能模块通过入口传入的回调读取会话，各自注册命令与视图。分析模块和 Trace 视图通过同一个回调读取当前在线仿真会话。前台 MCP 和 Tcl `waveTool` 共用工具派发，入口在注册波形编辑器前装配该派发。

编辑器模块将波形文档处理器和 Webview 解析器注册为同一个自定义编辑器。关闭波形时，编辑器取消解码查询、释放波形后端、KDB 和 Tcl，并通知入口更新当前会话和追踪状态。扩展停用时，入口释放仍打开的会话，VS Code 释放扩展登记的命令和视图。

波形与工作流脚本共用一个浏览器入口，共享工具通过模块导入。esbuild 为扩展宿主生成 CommonJS 模块，为波形编辑器、侧栏、实时波形和原理图各生成一个浏览器包。Webview 从 `media/` 和 `dist/webview/` 加载资源，浏览器包可直接在 Webview 中运行。

## 单信号追踪与写入证据

`wave-analysis-observations.ts` 为时间分析筛选有效的在线采样，保留常量和原始会话记录。`rtl-trace-candidates.ts` 在缺少观测时区分未监视的声明、窗口内无变化以及初值顺序待证。单一且值相符的整信号零时刻回调可以标识初值。`traceCallbackOrdinal` 在分段接合、回放核对和路径选择时统一读取初值或变化编号，报告保留两种采样的证据等级。

`rtl-vcs-watches.ts` 的 `planVcsWatches` 按当前 VPI 注册顺序保留已监视信号和显式预留的时钟，再从未解决的时间缺口按声明去重。请求 `vcsWatch` 时按 Driver 图追加可监视的声明，保留整个打包变量，排除常量、过程循环变量和缺少可靠宽度的路径。宿主读取探针快照中的 `watchLimit`，最多使用 4,096 路。旧探针声明 256 时按 256 路规划，未声明容量时按 64 路规划。条件采样和变化断点沿用十六进制掩码，从最低位起按注册次序映射。探针校验整个掩码后再修改断点。`wave-signal-report.ts` 将同一份 `vcsWatchPlan` 提供给波形菜单、MCP、Tcl 和离线报告。每次重新采样都从新会话读取回调。 [生成清单和在线补采](RTL_TRACE_QUICKSTART.md#从上游生成-vcs-采样清单)

VPI 在 `observationCoverage.signals` 中记录每个声明的宽度。`seal-vpi --reference-wave` 首先查完整声明，FSDB 只保存成员时用 `wave-compare-array.ts` 恢复有层次和索引的成员集，要求位宽之和等于探针声明。旧记录可从 `driverChangeMask` 的长度取得宽度。核验逐个比对两次仿真的成员名、位宽、时间和值。`live-execution-history.ts` 只缓存已经写完的事件块，按访问顺序淘汰，最多 64 块、4 MiB 序列化数据。新事件仍从可追加的尾部读取。

`wave-analysis-static.ts` 使用 KDB 的打包字段顺序，把 FSDB 拆分存储的字段名和对应位号映射回同一 RTL 声明。修改版 VIDE 提供打包结构体宽度和复合赋值的读写关系。`rtl-trace-loops.ts` 校验计数变量、常量边界与写入形式，`rtl-trace-bits.ts` 合并每次迭代对同一输出位的读取。每个符合条件的循环最多展开 256 次迭代，按位宽、输入数和迭代数计算的候选分析预算为 16,384。

`rtl-trace-driver-inputs.ts` 为缺少波形的中间变量提供循环归约位 `loopReductions`、普通阻塞赋值的数据位和条件位 `driverInputs`。两种候选都由 `driverIndex` 指向本段的静态写入，每个缺口共用 32 位预览上限。采样来自当前时间图的窗口，分支是否命中需要执行记录。 [查看候选输入](RTL_TRACE_QUICKSTART.md#查看未转储的过程局部变量)

`wave_trace_signal` 以同一选中实例、位段和游标组织 Driver、Load 与时间因果图。`wave-signal-report.ts` 从三张图提取概览、路径、逐条写入和 Markdown。`wave_trace_graph_page` 分页读取同一快照，`wave_trace_resume` 从返回的边界继续。前台、静默 MCP 与 Tcl 共用这一流程。

`wave-trace-jobs.ts` 按方向分配后台续查次数。`maxStaticContinuations` 可单独收紧 Driver 和 Load。设为 0 时，时间追踪获得全部续查时间，两个静态方向仍返回起始范围和待查边界。`trace-markdown.ts` 在生成每份报告时按源文件复用相对链接，链接缓存限 1,024 个文件，行列号逐项生成。

`rtl-trace-path.ts` 对时间图做广度优先遍历，记录每个节点通往根的最短下一跳，同时保留全部输入。反向使用点和缺口按需索引。`inputs`、`consumers` 和 `gaps` 都能按节点分页。端点列表和 `evidencePaths` 共用顺序。`offset` 选择端点，`stepOffset` 指定路径中的起始步。`wave-signal-paths.ts` 用同一索引生成 `paths.md`，列出其他分支、反馈和缺口的证据。

`rtl-static-evidence.ts` 以静态信号 ID 索引赋值。多输入、多输出关系按页展开，逐位子图直接索引筛选后的位边。合并时间分段时按实例、词法作用域、声明坐标和所选数组元素核对身份。共享观察点的来源一致时，`staticSignals` 给出同次查询中的静态节点编号。每个方向优先匹配字下标，只有整个数组可用时用 `arrayDeclaration` 标明范围。关联保存在请求内的弱映射中，时间图单独续查和一次完成可导出相同的 JSON。`wave-static-paths.ts` 分别生成 `drivers-paths.md` 和 `loads-paths.md`，`wave-signal-export.ts` 在写时间路径前解析静态分页锚点。

`wave-trace-jobs.ts` 在同一分析服务中持有长任务的进度和取消信号。前台 stdio 客户端断开后，任务仍由对应的扩展宿主管理。`wave_trace_job` 按任务编号回到该宿主。三个方向分别维护待查队列，达到预算后返回剩余入口。`wave-signal-export.ts` 分批写入图数据与 Markdown，保留跨页锚点，完成上下文校验后写入 `index.md`。失败或取消时清理本次输出目录。预览图超过 8,192 条记录时，追踪树只接收局部图，完整图保留在分页接口和导出文件中。

每个单信号请求先把三张图及续查状态保存在自己的 `TraceStorage` 中，防止并发请求提前淘汰尚在导出的快照。指定 `reportDirectory` 时按页写出 `sections`，时间图包含全部已采集端点。写完数据后复核查询上下文，最后生成 `index.md`，再向会话公布游标。失败或取消会清理本次新建的目录。离线报告用相对文件链接串联各图，JSON 保留查询覆盖范围、停止原因和证据缺口。

`wave_trace_resume` 导出时由 `wave-analysis-graphs.ts` 锁定当前游标，在独立的 `TraceStorage` 中展开所选方向。`wave-signal-export.ts` 写出该方向的累计图与可跳转源码的报告。保存成功后才替换原游标。输入版本变化使旧游标失效。

`wave-analysis-projects.ts` 允许多次仿真依次取用空闲的 VIDE 编译索引。跨波形复用要求同一路径的 KDB、相同的编译清单、完整索引和有效的依赖指纹。核对范围包括源码、库映射、头文件搜索目录和编辑器脏文档。每次转用时清除端口查询缓存，波形采样、执行日志、时间图和游标归各自会话。

`wave-active-drivers.ts` 在游标稳定值上计算无延迟连续赋值，按声明位号对齐驱动和目标样本。`wave-signal-report.ts` 在图和 Markdown 中标记差异，单独保留变化时刻的执行归因。VHDL 信号使用 `wave-vhdl-evidence.ts` 将 Verdi KDB 的源码位置与 Behavior Trace 分组转成原理图、Mermaid 与报告，虚线表示分组成员。

`wave_execution_map` 通过修改版 VIDE 获取带源码位置和哈希的语句。`generate-vcs-nba` 为同一目标保留共享提交标记。可选的 `captureNbaSchedule` 再为重复固定目标的赋值点分别插入位置标记。`native/vpi_execution.c` 的 `nba-tag-observed` 事件保留标记对应的求值序号和回调时读到的目标位段。`rtl-execution.ts` 用时间槽、实例、过程、语句、目标范围和位宽校验关联，重复或冲突的标记失去关联资格。执行图与写入图分别从回放和在线流显示该证据。只有独立的提交证据才可缩小变化归因范围。[验收记录](RTL_TRACE_AUDIT.md)

## 类型检查

`npm run typecheck` 执行三组检查：

- `tsconfig.json` 检查所有 TypeScript 源码及 VS Code API 使用。
- `tsconfig.core.json` 对后端协议、KDB、Tcl 桥、共享模型、RTL 提取、源码比较和状态恢复启用完整 `strict`，包括隐式 any 和空值检查。
- `tsconfig.webview.json` 单独检查浏览器入口，不加载 Node/VS Code 全局类型。

旧界面事件处理器和部分宿主消息派发尚使用兼容配置：允许推导出的 any，未全面启用空值检查。JSON/VS Code 消息边界保留现有运行时验证；TypeScript 类型不能验证外部 JSON。迁移不使用 `@ts-nocheck`。

后端客户端按方法推导参数及返回类型，例如 `request('query', ...)` 要求十进制字符串时间戳，`request('open', ...)` 必须提供路径。`type-tests/backend.ts` 用编译检查防止这些约束意外退化。

## 构建、调试与发布

```bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:ui
npm run format:check
npm run package
```

测试加载 `dist/` 编译产物。`npm test`、`npm run test:ui` 和 VSIX 打包会先执行类型检查和构建。F5 配置先执行构建，使用生成的 source map 调试 TypeScript；修改源码后重新构建再重启调试。

VSIX 包含 `dist/`、`media/`、Tcl 桥与原生二进制，不分发 TypeScript 源码、source map、测试或构建依赖。用户机器运行插件无需 npm install 或 TypeScript 编译器。

## 外部仿真工程

插件运行不依赖原 OpenTitan 目录。可选 MAC/FPU 脚本与完整芯片层次测试通过 `WAVE_TEST_PROJECT_ROOT` 定位外部工程，搭配 `WAVE_TEST_KDB`、`WAVE_TEST_FSDB`、`WAVE_TEST_FPU_RUN` 选择数据。仓库不包含仿真数据或 Verdi SDK。

## MCP

`src/mcp.ts` 提供 MCP 入口，通过扩展宿主的会话访问已打开的波形。切换波形后端后，MCP 工具使用同一个会话。 [接口与配置](COMMANDS.md#波形工程布局与-mcp090)

前台 `wave-foreground-tools.ts` 和后台 `mcp-headless.ts` 通过 `wave-tools.ts` 向 MCP 和 Tcl `waveTool` 注册同一份工具定义。`wave-mcp-schema.ts` 定义 Tencent/wave-mcp 1.1.1 的公开工具参数。`wave-mcp.ts` 为每个服务创建一套会话、并发队列和视图。stdio 可并行处理连续只读请求，更新默认值和关闭等操作按请求顺序执行。[使用方法](COMMANDS.md#腾讯-wave-mcp-接口)

| 模块 | 职责 |
| --- | --- |
| `mcp-transport.ts`、`mcp-stdio.ts`、`mcp-http.ts` | 共用工具派发与结构化响应，处理启动会话、兼容工具列表、连接级请求 ID 和取消、认证及调用日志 |
| `wave-mcp-schema.ts`、`wave-mcp-migration.ts` | 原名工具的参数类型、默认值、返回结构和旧接口迁移提示 |
| `wave-mcp-manifest.ts`、`wave-convert-fst.ts` | 解析 `session.json`，准备 FST、可选腾讯网表及 Verilator 工程，校验输入版本后发布清单 |
| `wave-mcp-session.ts`、`wave-mcp-resource.ts`、`wave-mcp-execution.ts` | 会话 ID、资源引用、排队、并发、取消、空闲回收和释放 |
| `wave-mcp-request.ts`、`wave-mcp-identity.ts`、`wave-mcp-time.ts` | 默认值版本、不可变查询参数、精确时间和可复现指纹 |
| `wave-mcp-hierarchy.ts`、`wave-mcp-maps.ts`、`wave-mcp-map-trace.ts`、`wave-mcp-trace.ts` | 解析模块及信号声明，沿映射、端口和完整层次定位驱动，核对波形与守卫 |
| `native/src/fst/`、`wave-fst-columns.ts`、`wave-mcp-values.ts` | 恢复仅在初始帧出现的参数，分列读取数字事件、累积活动统计和采样时钟。窗口时间戳在内部用固定 16 位十六进制表示，`time_units` 在外部保留精确 tick |
| `wave-mcp-queries.ts`、`wave-query-batch.ts`、`wave-clock-queries.ts`、`wave-window-queries.ts` | 在相同的四态查询实现上适配不同接口的起止边界、抽样和事务 ID 配对规则 |
| `wave-mcp-diff.ts`、`wave-run-diff.ts` | 多次运行的首分歧、按值分组、数据覆盖和时钟边沿扫描。腾讯接口按原始 tick 比较，`wave_diff` 按物理时间比较 |
| `wave-managed-views.ts`、`wave-managed-protocol.ts`、`wave-managed-browser.ts` | 单波形与双波形视图生命周期、请求和实际状态、访问令牌、本地 HTTP 及浏览器画布 |

## 多引擎波形解码

`src/decoder-runtime` 负责脚本目录注册、信号事件批次、检查点、结果缓存和运行调度，复用原生波形查询。JSON 适配器复用现有逐字规则和 UART。JavaScript 使用扩展宿主的 V8 Worker，LuaJIT 通过 `wave-backend --decoder-lua` 在独立 Rust 进程中运行。UI、MCP、Tcl 和图片导出的事务查询共用宿主调度器。 [解码 API](DECODER_API.md)
