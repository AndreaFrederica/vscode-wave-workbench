# RTL 追踪快速入门

用仓库里的双请求仲裁 testbench，从 `owner_q` 回溯请求、仲裁和寄存器更新。示例使用 Verilator 5.054 与 VCD。

## 安装两份扩展

复现本轮的短层次路径、参数化 modport 和嵌套拼接写入追踪时，使用与当前 Workbench 配套的修改版 VIDE 工作树。两个仓库并列放置时，可从 Workbench 目录运行 `npm --prefix ../vide/editors/vscode ci` 和 `npm --prefix ../vide/editors/vscode run package:vsix`，再安装生成的 VIDE 包。参数位段绑定依赖双方支持的 `interfaceRangeRequired` 字段。拼接写入依赖修改版 VIDE 提供逐段 `slice` 映射。[拼接示例与结果](RTL_TRACE_AUDIT.md#2026-12-27-嵌套拼接写入)

在 Wave Workbench 工作树执行 `npm ci` 和 `npm run package:native`。驱动与负载追踪、按仿真工程追踪和 VCS KDB 模块内的 RTL 逻辑显示需要项目 fork 提供的 VIDE 接口。下面的命令固定到与桌面核查配套的 `890c6379`。 [Wave Workbench 构建要求](README.md#安装) · [修改版 VIDE 提交](https://github.com/AndreaFrederica/vide/commit/890c6379b378e62afeca662484525d216e703530) · [当前核查和平台范围](RTL_TRACE_AUDIT.md)

```sh
git clone --recurse-submodules --branch wave-workbench-trace https://github.com/AndreaFrederica/vide.git
cd vide
git checkout --detach 890c6379b378e62afeca662484525d216e703530
git submodule update --init --recursive
cd editors/vscode
npm ci
npm run package:vsix
```

构建 VIDE 需要仓库指定的 Rust 工具链、CMake 和支持 C++20 的编译器。在同一个 VS Code 扩展宿主中安装两份 VSIX，安装后重载窗口。Remote SSH 下在远端安装。修改版沿用 `pascal-lab.vide-code-extension` 扩展 ID，请为该扩展关闭自动更新，保留从 VSIX 安装的版本。

## 构建并在 VS Code 追踪

从 Wave Workbench 仓库根目录运行。

```sh
fixture="$PWD/test/fixtures/trace"
mkdir -p build/trace-hart1
cd build/trace-hart1
printf '%s\n' '+define+TRACE_PREFER_HART_1' "$fixture/trace_tb.sv" > sources.f
verilator --json-only --top-module trace_tb -f sources.f
verilator --cc --exe --build --trace-vcd --top-module trace_tb \
  --Mdir obj_vcd -f sources.f "$fixture/sim.cc"
./obj_vcd/Vtrace_tb
```

1. 在 VS Code 打开 `build/trace-hart1` 目录作为工作区，再打开 `trace.vcd`。
2. 从「源码 → 接入设计数据库」选择 **Verilator elaboration JSON**，指定 `obj_dir/Vtrace_tb.tree.json`。保留同目录生成的 `Vtrace_tb.tree.meta.json`。
3. 运行 **Set Simulation Filelist for Active Waveform Trace**，选择 `sources.f` 和工作区目录。插件会为本次仿真创建隔离的 VIDE 项目，并索引实际使用的 TB、RTL 和宏。可以通过 **Preview VIDE Project from Simulation Filelist** 核对配置。
4. 将 `TOP.trace_tb.dut.owner_q` 添加到波形并选中。在 tick 5 设置 A 游标，从「追踪」菜单选择「分析 A 游标的变化原因与上下游」。先读报告里的游标值和最近一次变化，再沿 Mermaid 的输入边回溯。左侧 RTL Trace 显示追踪根、波形和时间，右键节点可跳到 RTL 或加入波形。单独查看一个方向可以用「追踪驱动」或「追踪负载」。
5. 选择「追踪 → 导出 A 游标追踪报告…」并指定一个已有目录。扩展会在新建的 `wave-trace-*` 子目录中打开 `index.md`。在 Markdown 预览中查看上下游总览、指向本次变化的路径和写入证据，点击赋值位置跳到 RTL。关闭仿真或 VS Code 后仍可重新打开这份报告。保留报告目录与 RTL 源码的相对位置，方便再次跳转。
6. 大设计选择「追踪 → 追踪全部可达分支并导出…」。通知显示时间因果、上游、下游各自已查和待查的入口数，可以随时取消。遍历中新发现的分支会增加待查数。完成后从 `index.md` 查看覆盖范围和停止原因，进入各方向的详细报告。大图的侧栏只展示选中信号附近的连接。

两个请求在 tick 2 同时拉高。在 tick 3 的时钟沿，`TRACE_PREFER_HART_1` 使 `owner_q` 更新为 1。tick 5 有请求但未接收，`owner_q` 保持。使用另一目录构建省略该宏的版本，tick 3 的 `owner_q` 为 0。 [样例预期与回归](test/fixtures/trace/README.md#rtl-trace-fixture)

### 从最近报告选择路径并打开原理图

完成报告后可从「原理图 → 从上次报告打开路径…」按信号片段和十进制 tick 过滤端点。搜索 `MEM[36][6] @ 445000` 会返回候选路径，使用「上一页」「下一页」浏览分页结果，选中后可打开对应的模块边界原理图。节点右键支持跳转 RTL 声明、加入当前波形和查看该节点的写入证据。选择「回到报告」不会重新创建图游标，因此不会淘汰同一报告的其他方向。

MCP/Tcl 等价查询使用 `wave_trace_graph_page` 的 `section: "pathCandidates"`。

```json
{
  "graphCursor": "<timing graph cursor>",
  "section": "pathCandidates",
  "signalFilter": "MEM[36][6]",
  "tick": "445000",
  "endpointsOnly": true,
  "offset": 0,
  "limit": 32
}
```

返回项带有 `nodeId`、`hops` 和 `evidenceOffset`。将 `evidenceOffset` 传给 `section: "evidencePaths"` 且 `limit: 1`，再按返回的 `nextStepOffset` 读取整条路径。

### 从执行记录或在线仿真生成报告

在参考波形旁保留同次构建的 `<波形文件名>.wave-build.json`。插件会用其中的编译根、顶层、宏、包含目录和时标配置 VIDE。手动指定 filelist 时，需要包含命令行传入的顶层和默认时标。首页出现 `sourceMismatch` 时，先核对 `Build differences` 列出的构建差异。

- 离线时选中信号并设置 A 游标，选择「追踪 → 用执行记录生成 A 游标追踪报告…」，打开与该波形绑定的 JSONL。
- 在线时保留已接入设计数据库的参考波形，选择「追踪 → 生成在线仿真信号追踪报告…」，也可在命令面板运行「Wave Workbench：生成在线仿真信号追踪报告…」。在仿真时间槽结束处暂停，或在仿真退出后使用该会话保留的最后一个槽末快照。报告取快照的 tick，即便 A 游标停在其他位置。支持执行事件的会话还可选择使用对应的记录回放。
- 两种入口都可以预览、导出详细报告或追踪全部可达分支并导出。先检查标题中的信号路径和 tick，再点 `Direct drivers` 下的源码链接。`Input writer` 指向上游信号的写入位置。

例如 CV32 的 `apu_en_o` 在 445 ns 变为 1。报告中的 `blocking L1040` 对应上游 `apu_en` 的求值 #160 和提交 #161。随后输入回调 #164 使第 3023 行连续赋值的右式变为 1，输出回调 #165 记录了这次变化。若需要比较同一时刻发生的两次过程写入，选中 `apu_en` 再生成报告，查看 `Recorded write outcomes` 中第 226 行和第 1040 行各自的求值与提交。

### 按在线会话的采样范围离线复查

要复现在线会话看到的信号，使用本版 `native/vpi_execution.c` 重新编译探针，以 `+wave_watch=` 注册所需声明。保留同一次仿真的 FSDB、KDB、构建清单和经 `seal-vpi` 封存的 JSONL。打开 FSDB 并绑定 KDB 后，设置 A 游标，选择「追踪 → 用执行记录生成 A 游标追踪报告…」，选取 JSONL，再选「按 VCS 在线采样预览」或「按 VCS 在线采样追踪全部可达分支并导出…」。

需要边移动游标边查上游时，选择「追踪 → 结合执行记录追踪 A 游标…」，选取 JSONL，再选「按 VCS 在线采样追踪」或「按 VCS 在线采样追踪并自动续查」。侧栏显示信号全名、时刻和「VCS 执行记录 · 时隙末采样」。移动 A 游标时按同一记录刷新，沿时间缺口续查时也使用该记录。重新打开工作区可查看上一次保存的信号、时刻和采样来源。选择「按 FSDB 波形追踪」可检查 FSDB 所含的其他信号。

前台和静默 MCP 均可调用 `wave_trace_signal`。把示例路径替换成工作区的文件。`tick` 使用波形自身的时间单位，示例为 1 ps。

```json
{
  "waveform": "reference/overlap.fsdb",
  "signal": "cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o",
  "tick": "445000",
  "mode": "waveform",
  "observationSource": "recording",
  "executionLog": "reference/measured.jsonl",
  "historyStart": "0",
  "vcsWatch": {},
  "detail": "full",
  "background": true,
  "reportDirectory": "reports"
}
```

将返回的 `jobId` 传给 `wave_trace_job`，完成后以 `action: "result"` 取得报告和图表路径。查看 `timing.summary` 的直接原因、`sourceMatch` 和回调顺序，再从 `reportFiles.index` 进入上游路径。未监视的输入会留下缺口，`vcsWatchPlan` 可供下次补采。Tcl 可用 `waveTool wave_trace_signal {…}` 传入同一份 JSON。

`observationSource: "recording"` 从 tick 0 注册值开始，在每个时隙结束时取稳定值，时间图保留有回调证据的中间变化和序号。`wave_trace_context` 返回 `provider.kind: "recording"`。启动值缺失、记录未覆盖游标、序号缺失或波形身份不匹配时，按错误信息检查采样和封存步骤。旧记录可继续使用默认的 `observationSource: "waveform"`。默认模式读取波形中可见的变化，包含 VPI 监视集合之外的上游。

## 通过 MCP 导出图和报告

升级扩展后，先在远端 VS Code 执行 `Developer: Reload Window`，再让 MCP 客户端重启前台和后台两个 stdio 服务。若客户端使用源码目录，先在该目录执行 `npm run build`。用 `tools/list` 确认两端都有 `wave_trace_signal`、`wave_trace_job`，并且 `wave_trace_context` 的输入包含 `observationSource`。旧进程可能仍能打开 FSDB，却在读取新构建清单时返回 `Unsupported trace build manifest`。

在同一 VS Code 工作区启用 `waveWorkbench.mcpEnabled` 并重新加载。MCP 客户端的 stdio 命令为 `node`，参数依次为已安装 Wave Workbench 扩展中的 `dist/mcp.js` 绝对路径和工作区绝对路径。可直接在当前构建目录运行以下命令，先把 `mcp` 改为实际安装路径。命令使用 `jq` 提取响应正文。 [MCP 本地连接](COMMANDS.md#波形工程布局与-mcp090)

```sh
mcp="/absolute/path/to/installed-wave-workbench/dist/mcp.js"
workspace="$PWD"
waveform="$workspace/trace.vcd"
signal="TOP.trace_tb.dut.owner_q"

call_trace_tool() {
  jq -cn --arg name "$1" --argjson args "$2" \
    '{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:$name,arguments:$args}}' |
    node "$mcp" "$workspace" |
    jq -e 'if .error then error(.error.message)
      elif .result.isError then error(.result.content[0].text)
      else .result.content[0].text | fromjson end'
}

call_trace_tool wave_open "$(jq -cn --arg path "$waveform" '{path:$path}')"
call_trace_tool wave_design_attach "$(jq -cn --arg waveform "$waveform" \
  --arg path "$workspace/obj_dir/Vtrace_tb.tree.json" '{waveform:$waveform,path:$path}')"
args="$(jq -cn --arg waveform "$waveform" --arg signal "$signal" \
  --arg filelist "$workspace/sources.f" \
  '{waveform:$waveform,signal:$signal,filelist:$filelist,
    expandReachable:true,format:"mermaid",detail:"full"}')"
call_trace_tool wave_trace_signal \
  "$(printf '%s\n' "$args" | jq -c '. + {tick:"5",historyStart:"0"}')" > signal.json
jq '.timing.summary, .endpoints, .evidencePaths, .complete' signal.json
jq -er '.mermaid' signal.json > overview.mmd
jq -er '.causalMermaid' signal.json > causes.mmd
jq -er '.report' signal.json > signal.md
call_trace_tool wave_trace_graph_page \
  "$(jq -c '{graphCursor:.timing.graphSnapshot.graphCursor,section:"endpoints"}' signal.json)"
call_trace_tool wave_trace_graph_path \
  "$(jq -c '{graphCursor:.timing.graphSnapshot.graphCursor,nodeIds:[.endpoints[].nodeId],
     mode:"all",detail:"full",format:"mermaid"}' signal.json)" > paths.json
```

在 `hart1` 用例里，`timing.summary` 显示 tick 5 读到 1，`change.tick` 为 3。沿 `drivers[].contributors` 可以看到 tick 2 的 `grant[1]` 和触发时钟。`endpoints` 列出沿时间图实际能走到的输入与证据缺口。`complete` 为 `false` 时检查各图的 `metadata`、`frontier` 和 `gaps`。`deferredReports` 给出大报告的分段读取参数。图游标属于生成它的宿主，先导出关心的图再启动下一次分析。

要逐跳查看源码，先用同一个 `graphCursor` 选一个端点。下面读取第一条路径，换成 `endpoint=16` 就能检查预览以外的第 17 条。长路径按 `nextStepOffset` 继续读取。每一跳都能看到输入时刻、输出时刻、证据类型和已定位的源码行。

```sh
cursor=$(jq -er '.timing.graphSnapshot.graphCursor' signal.json)
endpoint=0
step=0
while true; do
  query=$(jq -cn --arg cursor "$cursor" --argjson endpoint "$endpoint" --argjson step "$step" \
    '{graphCursor:$cursor,section:"evidencePaths",offset:$endpoint,limit:1,stepOffset:$step}')
  call_trace_tool wave_trace_graph_page "$query" > path-page.json || break
  jq '.items[0].steps[] | {sourceSignal,sourceTick,targetSignal,targetTick,role,confidence,sites}' path-page.json
  step=$(jq -er '.items[0].nextStepOffset // empty' path-page.json) || break
done
```

要查看同一时刻的其他输入、使用点和缺口，用 `nodeId` 读取邻接关系。下面从 `owner_q` 找到 `grant[1]`，再用对应的静态声明查找写入位置。每个方向有独立的图游标和节点编号。时间节点用 `nodes` 中的下标，静态信号用 `signals[].id`。

```sh
cursor=$(jq -er '.timing.graphSnapshot.graphCursor' signal.json)
root=$(jq -er '.timing.graphSnapshot.metadata.roots[0]' signal.json)
near() {
  call_trace_tool wave_trace_graph_page \
    "$(jq -cn --arg cursor "$1" --argjson id "$2" --arg section "$3" \
       '{graphCursor:$cursor,nodeId:$id,section:$section,limit:128}')"
}
near "$cursor" "$root" inputs > inputs.json
jq '.items[] | {source,sourceSignal,sourceTick,sourceValue,role,sites,feedback}' inputs.json
grant=$(jq -er 'first(.items[] | select(.sourceSignal | endswith(".grant[1]")) | .source)' inputs.json)
near "$cursor" "$grant" consumers > consumers.json
near "$cursor" "$grant" gaps | jq '{items,references}'
driver=$(jq -er '.staticSignals.upstream' consumers.json)
near "$(jq -er '.upstream.graphSnapshot.graphCursor' signal.json)" "$driver" inputs |
  jq '.items[] | {sourceSignal,role,edge,readBits,targetSignal,writtenBits,sites}'
```

出现 `nextOffset` 时保留 `graphCursor`、`nodeId` 和 `section`，把 `offset` 设为该值。`staticSignals` 只在同一请求的各段能确认相同实例和声明时给出。`references` 与时间缺口逐项对应，`record.offset` 可在完整的 `gaps` 中定位原记录。`sites` 标出使用点，`staticSites` 标出缺少波形时可供核对的静态写入。

例如跟踪 `mem[35][9]` 时，先看 `staticSignals.arrayDeclaration`。若其中有 `element: 35` 和 `upstream: true`，**Driver node** 打开的是 `mem` 整个数组的写入位置。回到时间节点的 `point.memorySources` 核对实际字地址、镜像行和回调顺序。若静态图单独收录了 `mem[35]`，链接会直接指向这个字。缺口的声明链接在 `references[i].staticSignals` 中。

导出后，从 `index.md` 的 **Browse upstream paths** 进入 `paths.md`。在 `Trace root` 下点 **Inputs** 里的信号，沿箭头可回到下游。**Other inputs** 列出并行分支和反馈，**Evidence gaps** 给出缺失的信号、时间、原因及可定位的源码。大图按节点编号分页，目录列出根和首批端点。只需查一个端点时，可在 `paths-page-*.md` 中搜索完整信号名或 `endpoint offset 16`。

从时间点的 **Driver node** 或 **Load node** 跳到同一声明，也可从 `index.md` 直接打开 **Static driver paths** 和 **Static load paths**。**Written by** 指向写它的赋值，**Used by** 指向读取它的赋值。每条赋值的 **Reads**、**Writes** 可继续追到相邻信号。以 `owner_q` 为例，第 47 行的写入读取 `grant[1]`，Load 图还可查到 testbench 接收 `owner_q` 的端口。

同一 MCP 调用也可以直接写出报告。下面的命令在工作区中保存每个方向的所有已采集图页。关闭 MCP 后，可从 `summary.json` 找到相应的 Markdown、Mermaid 和图数据文件。

```sh
call_trace_tool wave_trace_signal \
  "$(jq -cn --argjson opts "$args" --arg dest "$workspace" \
      '$opts + {tick:"5",historyStart:"0",reportDirectory:$dest}')" > saved.json
jq '.reportFiles' saved.json
summary="$(jq -er '.reportFiles.summary' saved.json)"
jq '.coverageComplete, .complete, .endpointCount, .diagrams' "$summary"
jq '.sections.endpoints | length' "$(dirname "$summary")/timing.json"
```

`summary.json` 的 `endpoints` 最多列 16 个端点。概览会从根的不同输入分支各选一条有变化或执行证据的路径，优先展示有 `continuousCause` 的直接输入。沿途的候选边仍须逐条核对。`timing.json` 的 `sections.endpoints` 保存本次采集的全部端点。缺少历史值、同刻事件顺序未知或达到时间预算时，先看各图的 `metadata` 和 `sections`，再决定是否在原会话中用 `wave_trace_resume` 续查。

同一节点有多条等长最短路径时，概览、路径页和 `wave_trace_graph_path` 优先选择沿途右值不符或源回调晚于目标的次数较少的一条。多个映像字在 tick 0 初始化时，同一分支上同等匹配、等长的路径优先展示消费时刻较晚的一条。`RHS compatible` 表示样本和右值相容，`RHS differs` 表示二者有差异。用 `mode: "all"` 展开其他候选，结合 `recordedCommit`、`operandValues` 与 `guardEntryValues` 核实实际采样。

大报告从 `drivers.md`、`loads.md`、`timing.md` 进入分页索引。每页可以返回总览、前后翻页、查看对应 JSON 和跳转到另一页的续查段。编写自动化脚本时按 `summary.json` 中对应方向的 `markdownPages` 顺序读取，字段缺省时直接读取 `markdown` 指向的文件。`diagrams` 列出独立的 Mermaid 图页。

在有待查分支的大图中，可用下面的命令接着展开时间图，保存沿用原节点编号的累计结果。`upstream` 和 `downstream` 分别使用各自的 `continuationCursor`。保留同一宿主，在每次成功后使用新返回的游标。待查入口为零时，仍应检查 `metadata` 中的覆盖范围与缺失观测。

```sh
cursor="$(jq -r '.timing.continuationCursor // empty' saved.json)"
if [ -n "$cursor" ]; then
  call_trace_tool wave_trace_resume \
    "$(jq -cn --arg c "$cursor" --arg dest "$workspace" \
      '{continuationCursor:$c,followAllContinuations:true,reportDirectory:$dest}')" > continued.json
  jq '.continuation, .continuationCursor, .reportFiles.index' continued.json
fi
```

当修改版 VIDE 能计算无延迟连续赋值或逻辑门时，`timing.summary.drivers[].cursorDrive` 对照游标稳定时的 RTL 表达式与目标值。图中橙色边框表示取值有差异。比如 `deassert_we_i=0`、`apu_en=1` 时，第 3023 行计算得到 `apu_en_o=1`，若波形为 `0`，报告标记 `differs`。对应强制操作的证据见 [全芯片验收](RTL_TRACE_AUDIT.md#2026-12-27-全芯片和混合语言分歧追踪)。

状态机还要看 `timing.summary.drivers[].beforeChange`。适用的反馈型非阻塞赋值会列出变化前的 `previous`，用它核对分支 `guardMatched`、预期右值 `expected` 与实测值 `observed`。时间戳 `tick` 属于这次变化。要确认是哪条语句实际写入，查看 `attribution` 和 `commitOrdinals`。例如游标在 230 ns 时，`state` 最近一次变化和提交都在 145 ns。 [带 VCS 记录的示例](RTL_TRACE_AUDIT.md#2026-12-27-分支判定和实际提交)

`overview.mmd` 画直接驱动和负载。`causes.mmd` 顺着时间图从上游证据走到所选变化，虚线表示候选关系或续查连接。遇到同一 tick 的数据变化时，查看 `timing.summary.drivers[].contributors[].timing` 和报告中的采样值。`sameTickUnordered` 表示波形无法确定谁先发生。需要所有已记录的分支时读取上面 `mode: "all"` 的 `paths.json`。

全芯片工程可以省略 `expandReachable`，先以默认深度 3 展开，再按预算自动续查。前台 MCP 添加 `preview: true` 打开 Markdown 预览。若工程由 VCS 生成，先接入同一次构建的 KDB。插件可以从编译命令和源文件清单恢复 UVM 与 TB 输入。`upstream.summary.compilation` 中的 `inputIssues` 给出缺失输入，`limitations` 列出影响仿真语义的参数。

若所选信号在 VHDL 模块内，使用 Verdi 后端打开 FSDB 并关联 KDB。`index.md` 中的 VHDL 源码行可直接跳转。`summary.json` 的 `upstream.staticTrace`、`downstream.staticTrace` 和 `timing.activeTrace` 分别保存驱动、负载及游标观测。`overview.mmd` 的虚线表示 Verdi Behavior Trace 分组。缺少逐边事件次序时，`complete` 为 `false`。有分段图快照的方向才会生成独立的 `timing.json`、`drivers.json` 或 `loads.json`。 [混合语言复现](test/fixtures/trace/README.md#vcs-mx-with-a-systemverilog-testbench-and-vhdl-dut)

如果已采集执行记录，可在参数中加 `executionLog` 和 `buildManifest` 的路径。先看 `timing.summary.attribution`。`recordedCommit` 可以沿 `writes.outcomes` 中 `selected` 的提交找到对应求值与源码。`recordedSameValueWrite` 表示写回的值和此前相同。`incompleteExecution` 提示仍有未确认的写入。同一时刻变化多次时加 `changeOrder`，从 1 开始。`change` 是所选变化，`cursorExecution` 是离线记录中这一位在游标处的最后提交。在线仿真暂停时设 `mode: "live"`，省略 `tick` 即查询暂停时刻。 [同槽多次写入复现步骤](test/fixtures/trace/README.md#mixed-commit-coverage-in-a-single-time-slot)

`orderedContinuousCause` 表示无延迟连续赋值或逻辑门的输入和输出回调完整匹配波形，按回调顺序重算表达式能定位使输出改变的输入。用下面的命令查看回调、上游提交和源位置。`sourceWrite` 仅在对应输入可关联到单个执行写入时提供。`callbackOrder` 单独出现时只表示回调的先后。 [同 tick 回调复现](test/fixtures/trace/README.md#vcs-late-callbacks-on-an-undelayed-assignment)

例如选择 `x_logic_gates_tb.lanes` 的 tick 13。`enable` 变化后，三个门同时改变总线的不同位。详细报告的最短路径把第 20、21、22 行列在同一条回调边上。改查 tick 7 时，只有第 20 行的输出位变化，另外两行显示 `targetUnchanged`。 [逻辑门样本](test/fixtures/trace/x_logic_gates_tb.sv)

```sh
jq '.timing.summary.drivers[].contributors[] |
    select(.continuousCause) | {signal, tick, value, continuousCause, sourceWrite}' signal.json
```

### 只打开选中的路径

`wave_trace_signal` 可以遍历很大的图。在同一 MCP 服务中，用刚才的 `signal.json` 选择首个上游端点。后台任务先从 `wave_trace_job` 的 `action: "result"` 返回值中取 `.result` 保存为 `signal.json`。

```sh
jq -e '.evidencePaths[0].nodeId != null' signal.json
call_trace_tool wave_trace_graph_path \
  "$(jq -c '{graphCursor:.timing.graphSnapshot.graphCursor,
    nodeIds:[.evidencePaths[0].nodeId],show:true,detail:"full",format:"mermaid"}' signal.json)" \
  > selected-path.json
jq '{paths, title:.schematic.title, nodes:(.schematic.graph.nodes | length),
     locations:(.schematic.locations | length), schematicOmitted}' selected-path.json
```

前台 `show: true` 直接打开这条路径的原理图。图游标决定原始波形和本次分析的数据，切换到别的波形后也能回看原路径。长路径首次打开时对准目标，左下角「定位信号」可跳到另一个节点。右键单元查看源码，右键信号加入波形。「适应视图」可查看全图。

后台使用 `schematic: true` 读取同一份节点、连线和源码位置。静态 Driver 和 Load 分别使用 `.upstream.graphSnapshot.graphCursor` 和 `.downstream.graphSnapshot.graphCursor`，节点编号来自对应图的 `signals` 分区。按位筛选时传 `nodeSelectors: [{signal: "tb.bus", bit: 3}]`，图中每条线对应实际的位映射。

默认 `mode: "shortest"`，`mode: "all"` 取通往根的所有已记录分支。路径未连通，或图超过 512 个节点、1,024 条边时，`schematicOmitted` 说明原因。`graphSnapshot.graphCursor` 仍可用于分页查询。选择更少的端点后可再次打开。

### 核对路径上的实际写入

用带写入探针的 `executionLog` 或启用写入记录的在线会话执行 `wave_trace_signal`，设置 `detail: "full"`。将结果对象保存到 `signal.json`。`index.md` 在因果图前列出首条含写入的可见路径，`paths.md` 在各节点附上 RTL 链接。用以下命令提取首条路径上的求值、提交探针和采样回调序号。

```sh
jq '.evidencePaths[0].recordedWrites[]? |
  {nodeId, signal, tick, site, evaluationTick, evaluationOrdinal,
   evaluationValue, commitOrdinal, callbackOrdinal}' signal.json
```

在 CV32 APU 样本中，`apu_en_o @ 445000 ps` 的首条路径从 `mem[36][6]` 开始。序号取自同一次 VCS 记录。表中一行表示一个节点，按序号大小读取同一 tick 内各探针和回调的先后顺序。

| 信号 | 采样时间（ps） | 源码行 | 右值求值 | 提交探针 | 采样回调 |
| --- | ---: | --- | --- | --- | --- |
| `idata[6]` | 435000 | `cv32_apu_overlap_tb.sv` L27 | #10968，整字 `0x18c58553` | #11010 | #11001 |
| `instr_rdata_id_o[31:0]` | 445000 | `cv32e40p_if_stage.sv` L242 | #11342，`0x18c58553` | #11381 | #11365 |
| `apu_en` | 445000 | `cv32e40p_decoder.sv` L1040 | #11496，`1` | #11497 | #11532 |

同一时刻查看 `idata` 会读到下一条 `0x00128293`。沿路径回到上一个周期，才能核对取指级锁存的值。`apu_en_o` 第 3023 行连续赋值的回调是 #11533。每条边的证据强度见 `steps[].confidence`，提交仅证明对应节点的写入。外部 PLI 仍使本例的整体源码核验为 `unverified`。

`wave_trace_graph_page` 使用 `section: "evidencePaths"` 可继续按端点和跳数读写入表。`recordedWritesTruncated` 表示本页超过 32 次写入。以 `nodeId` 为 `offset`，查询 `section: "nodes"`、`limit: 1`，检查 `point.recordedWriter` 和 `recordedWordEvidence`。没有写入探针的路径可继续核对波形、回调和 RTL 候选。

### 核对解码器选中的分支

在绑定 KDB 的工作区运行 `wave_execution_map`。选择写入内部使能 `apu_en` 的过程，保留 `apu_en_o` 为最终追踪目标。

```sh
call_trace_tool wave_execution_map "$(jq -cn --arg w "$waveform" \
  '{waveform:$w,instance:"cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i",
    signal:"apu_en",captureOperands:true,captureGuardEntry:true}')" > decoder-map.json
jq '.statements[] | {line:.source.line, sampleGuards, guardEntries}' decoder-map.json
```

将该映射和所需的其他映射一起交给 [VCS 插桩构建流程](test/fixtures/trace/README.md#vcs-nba-commit-probes)。重新仿真后，用本次 KDB、波形和执行记录追踪 `apu_en_o`，从 `detail: "full"` 的结果中读取控制输入。

```sh
jq '.evidencePaths[0] |
    {inputs:[.steps[] | select(.branchEntry) |
      {sourceSignal,sourceCallbackOrdinal,branchEntry,confidence}],
     writes:[.recordedWrites[]? | select(.guardEntryValues) |
      {signal,commitOrdinal,guardEntryValues,guardEntryNextOrdinals}]}' signal.json
```

这次插桩额外采集了分支入口，事件编号随本次记录重新分配。在 445000 ps，`instr_rdata_i` 回调 #11369 的值是 `0x18c58553`。第 296 行 `case` 在事件 #11496 前采到相同的指令，低 7 位为 `0x53`。第 1036 行 `if` 在事件 #11505 前采到 `FPU=1`、`ZFINX=1`、`fs_off_i=0`。第 1040 行求值 #11512、提交 #11513，随后 `apu_en` 和 `apu_en_o` 的回调依次为 #11548 和 #11549。分支采样能核实实际进入的条件，单个输入的必要性仍按边上的 `confidence` 判断。

### 追踪带延时的输出

在 [延时门样本](test/fixtures/trace/x_delayed_outputs_tb.sv) 中选中 `x_delayed_outputs_tb.combined`，把 A 游标设在 tick 21，选择「追踪 → 分析 A 游标的变化原因与上下游」。第 8 行的与门有 4 ns 下降延时。`enable` 在 17 变为 0，此时 `data` 保持 tick 11 的 1。`data` 在 18 才下降，这次变化没有改变已经为 0 的表达式。报告用实线标出 `enable @17` 到 `combined @21`，并列出 `data` 在求值时的取值。

如已打开配套 FSDB 并关联 KDB，使用相应的 `waveform` 和封存日志 `executionLog` 查询。

```sh
call_trace_tool wave_trace_signal \
  "$(jq -cn --arg wave "$waveform" --arg log "$executionLog" \
    '{waveform:$wave,executionLog:$log,signal:"x_delayed_outputs_tb.combined",
      tick:"21",historyStart:"0",detail:"full"}')" > delayed.json
jq '.timing.summary | {change,callbackOrdinal,attribution,
    inputs:[.drivers[].contributors[] | {signal,tick,value,callbackOrdinal,driveDelay}]}' delayed.json
jq -r '.causalMermaid' delayed.json > delayed.mmd
```

若改查 tick 9，`data` 在 5 到 6 的短脉冲已被门延时滤掉。输出最后一次变化仍是 tick 4。可从回调编号找到这次变化，初始求值证据不足时，报告保留 `unresolved`。多个输入在求值时刻同时变化、历史被截断、延时无法精确换算为 tick 或重放与观测冲突时，查看候选和缺口。 [可执行回归](test/fixtures/trace/README.md#live-x-sources-and-driver-history)

在 [多级延时样本](test/fixtures/trace/x_long_delay_tb.sv) 中，把 A 放在 tick 560，选择 `x_long_delay_tb.forwarded`，执行同一菜单。沿图回到 `dut.delayed @548` 和 `dut.d @473`，再跨过输入端口到 `q @473`、`enable @353`。用 MCP 时省略 `historyStart` 即可启用自动历史。查看 `evidencePaths` 中的 `driveDelay` 能分别读出 75 ns 和 120 ns。若手动指定历史起点，需把起点移到输入变化之前，以便核对该次求值前的值。

在暂停或保留的在线会话中，也可让前台直接打开该图。Tcl 将 `LIVE_ID` 换成当前 `wave_live_status` 返回的 `liveSessionId`。MCP 调用 `wave_present_trace` 时传同一组参数。`executionLog` 可用于同时核对封存记录。

```tcl
waveTool wave_present_trace {{"signal":"x_long_delay_tb.forwarded","tick":"560","historyStart":"0","liveSessionId":"LIVE_ID","apply":true,"show":true}}
```

### 单独查询静态图和时间图

仅需要某一张图时可复用上面的 `args`。

```sh
call_trace_tool wave_trace_drivers "$args" > drivers.json
call_trace_tool wave_trace_context \
  "$(printf '%s\n' "$args" | jq -c '. + {tick:"3",historyStart:"0"}')" > context.json
jq -er '.mermaid' drivers.json > drivers.mmd
jq -er '.temporalMermaid' context.json > causality.mmd
jq -er '.report' context.json > trace-report.md
```

大图的 `mermaidPages` 和 `temporalMermaidPages` 返回全部图页。需要继续回溯时，静态结果的 `staticCoverage.stops` 和时间图的 `context.temporalTrace.gaps` 给出停止原因以及可用的续查入口。Trace Explorer 对应入口是 **Continue from**。 [预算、分页与续查参数](COMMANDS.md#rtl-追踪与波形证据)

在界面的「追踪」菜单中可自动续查上游驱动、下游负载或 A 游标的上游。每批最多查询 64 段，续查时限为 100 秒。达到预算或在续查期间取消后，Trace Explorer 保留已得到的图和待查入口，可通过 **Continue next batch** 继续。MCP 请求也可用 `followContinuations` 指定较小的续查数量，`detail: "full"` 将续查总览和证据加入同一份报告。 [自动续查输出](COMMANDS.md#rtl-追踪与波形证据)

在 Trace Explorer 的 **Combined static dependencies** 或 **Combined time graph** 中，**Continue next batch** 将下一批结果加入原图，并打开更新后的详细报告。

重新打开工作区后，可在保存的离线合并图上使用 **Continue next batch**。续查会先核验波形、RTL、编译配置、设计数据库及使用过的执行记录。输入变化时仍可查看保存的图，并从当前输入开始一次新追踪。在线续查对应原仿真会话。

MCP 结果含 `continuationCursor` 时，将它交给 `wave_trace_resume` 可查询下一批上游，并把新证据接到同一张图上。后续使用当前 MCP 会话中最新响应的游标。 [跨请求续查](COMMANDS.md#rtl-追踪与波形证据)

MCP 可从单个信号设置 `followAllContinuations: true` 自动追踪可解析路径。静态查询用 `wave_trace_drivers` 或 `wave_trace_loads`，离线时间因果用 `wave_trace_context`，在线仿真用 `wave_live_trace`。达到单次预算时可用 `wave_trace_resume` 继续。分页图的 `frontier`、`queryFailures` 和 `gaps` 分别列出剩余入口、失败查询与证据缺口。

已知上游的波形变化时，可在 `wave_trace_context` 中用 `continueFrom` 指定 `signal`、`tick` 以及可选的 `changeOrder` 和 `historyStart`。追踪会核对根图包含该变化，再用入口自己的历史窗口生成并接合第二段。此参数独立使用。

合并时间图的节点保留可用的 `declaration` 和 `waveformSignal`。从 Trace Explorer 或本次追踪原理图选中续查节点，可跳到其 RTL 声明或加入对应的波形。只有已绑定到参考波形的节点提供加入波形操作。

大型图和报告可用 `output: "paged"` 生成快照。之后用 `wave_trace_graph_page` 分页读取 `mermaid` 或 `report`，也可以在创建快照时用 `format: "mermaid"` 和 `detail: "full"` 预先生成。只要图游标仍有效，续查结束后仍可导出图表和完整报告。 [图快照分页](COMMANDS.md#rtl-追踪与波形证据)

在大型时间图的 `nodes` 分页找到关注的上游节点后，将原图游标和节点编号交给 `wave_trace_graph_path`。默认提取每个选定节点到根的一条最短路径。设为 `mode: "all"` 可保留原快照中这些节点通往追踪根的所有已记录分支。用局部快照的游标分页导出 Mermaid 和详细报告。 [路径提取](COMMANDS.md#rtl-追踪与波形证据)

### 查中间信号只有 RTL 声明的路径

先用 `wave_open` 打开波形，用 `wave_design_attach` 关联同次构建的 `simv.daidir`。从已转储的位开始时，静态续查会尝试核对中间信号的声明。直接从未转储的位开始时，给 `wave_trace_drivers` 或 `wave_trace_loads` 传入下列参数。

```json
{
  "waveform": "/path/to/live.vcd",
  "signal": "undumped_packed_tb.q[4]",
  "allowUndumped": true,
  "maxDepth": 1,
  "followContinuations": 6
}
```

要同时查看上下游，调用 `wave_trace_signal` 并在相同参数中加上 `"mode": "static", "detail": "full"`。Tcl 使用 `waveTool wave_trace_signal {<JSON>}`。`declarationOnly` 标出仅能从 RTL 确认的信号。可以跳转到对应声明，采样值和发生时间需要波形或执行记录。 [生成测试波形](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)

用同一份波形追 `undumped_packed_tb.result[4]`，设置 `tick` 为 `"3"`、`maxDepth` 为 `3`。在 RTL Trace 的时间图中展开 `q[4]` 的缺口，点击缺口跳到第 5 行声明。子项列出第 16 行的使用位置，以及第 5 行初始化和第 14 行非阻塞赋值两个静态候选。切换到 `result[6]` 和 tick 5，对应的非阻塞赋值在第 15 行。在原理图中右键点击静态驱动，选择打开源码。MCP 可用 `wave_trace_graph_page` 读取 `gaps` 和 `assignmentSources`。 [候选字段](COMMANDS.md)

从有波形的信号做时间追踪时，查看 `timing.graphSnapshot.metadata.gapSummary.timeZero`。`byReason` 统计证据时间和目标节点时间均为 0 的剩余缺口。`triggerEdges` 按边沿计数，`triggerRelations` 按源信号、目标信号和边沿去重，`runtimeArguments` 统计关联启动参数的记录。用 `wave_trace_graph_path` 核对具体路径上的回调和赋值位置。

### 追到具体的生成实例和数组位

在「追踪」菜单中选择信号和 A 游标。看上游时沿 Driver 边读到赋值语句及右值，看下游时沿 Load 边读到使用该信号的语句。查看节点的完整实例路径、RTL 行号和位范围，能区分同一个 `for generate` 在不同通道里的赋值。

用[生成实例样本](test/fixtures/trace/README.md#static-trace-through-an-undumped-bus)复现时，先打开 `generate_locals_tb/live.fsdb` 并关联同目录的 `simv.daidir`。给前台或静默 MCP 的 `wave_trace_signal` 传入以下参数，将路径换成本地文件。

```json
{
  "waveform": "/path/to/generate_locals_tb/live.fsdb",
  "signal": "generate_locals_tb.dut.gated[2]",
  "tick": "2",
  "historyStart": "0",
  "detail": "full",
  "reportDirectory": "/path/to/workspace/reports"
}
```

在时间图中，`gated[2]` 为 `0`，反相分支读取的 `copy[2]` 为 `1`。对应的局部变量是 `generate_locals_tb.dut.rows[2].compute.sample`。也可以把它直接作为 `signal` 单独查询。实际的 `Mask` 和 `Modes` 来自同次运行的 `vcsParameters`，只有第 0 路直通、第 2 路反相。缺少匹配的实例参数时，查看 `unresolvedGenerateBranch` 和备选赋值。

对于多维 packed 端口，按 HDL 下标查询。例如 `packed_ports_tb.copy[1][2]` 在 tick 5 可以沿输出端口追到 `data[0][2]`。波形合并存储多行时，声明的维度决定了对应的扁平位号。`continuationIdentityMismatch` 表示续查返回的定义与起点记录不一致，核对层次、构建文件和源路径映射后再查。

在 `packed_lanes_tb` 样本中，将 `wave_trace_signal` 的 `signal` 设为 `packed_lanes_tb.selected[2].result[3]`，`tick` 设为 `"4"`，`historyStart` 设为 `"0"`。这次读取经过第 2 个结构体的 `result` 字段，沿输入端口回到 `data[1][3]`。在按位展开的图里，根位号是 14，来源位号是 7，两者都读到 `x`。也可以用 `packed_lanes_tb.selected[2][4]` 指定相同位置。[样例与结果](RTL_TRACE_AUDIT.md#生成端口与结构体数组)

## 一次启动长时间追踪

沿用上面的 `call_trace_tool`、`waveform`、`workspace` 和 `signal`。前台脚本可多次连接同一 VS Code 窗口。使用静默 MCP 时请在同一个 `dist/mcp-headless.js` 进程内发起、轮询和读取任务。把 `wave_trace_signal` 的 `background` 设为 `true` 即可立即拿到 `jobId`。纯 RTL 查询改用 `sessionId` 和 `signal`，在线查询指定 `liveSessionId`。

```sh
job="$(call_trace_tool wave_trace_signal \
  "$(jq -cn --arg waveform "$waveform" --arg signal "$signal" \
    --arg filelist "$workspace/sources.f" --arg dest "$workspace" \
    '{waveform:$waveform,signal:$signal,filelist:$filelist,tick:"5",
      historyStart:"0",background:true,reportDirectory:$dest}')" |
  jq -er '.jobId')"
status="$(jq -cn --arg job "$job" '{jobId:$job}')"
while call_trace_tool wave_trace_job "$status" > progress.json; do
  jq '{status,phase,progress,elapsedMs,error}' progress.json
  case "$(jq -r .status progress.json)" in
    running|cancelling) sleep 1 ;;
    completed)
      call_trace_tool wave_trace_job "$(jq -cn --arg job "$job" '{jobId:$job,action:"result"}')" > job.json
      jq '.reportFiles.index, .result.timing.summary, .result.coverageComplete' job.json
      break ;;
    *) break ;;
  esac
done
```

在另一个调用中传 `{"jobId":"返回的任务编号","action":"cancel"}` 可取消任务。每个服务一次运行一个长追踪，保留最近四个任务的状态。图和续查游标有各自的缓存，跨会话复查时使用已导出的文件。

Tcl 控制台选中已接入设计和 filelist 的波形后，执行以下命令。最后一行可以反复执行，完成后将 `action` 改为 `result` 取得报告，运行中改为 `cancel` 即可取消。

```tcl
set call [waveTool wave_trace_signal {{"signal":"TOP.trace_tb.dut.owner_q","tick":"5","historyStart":"0","background":true,"reportDirectory":"."}}]
regexp {"jobId"\s*:\s*"([^"]+)"} $call -> job
waveTool wave_trace_job [string map [list JOB $job] {{"jobId":"JOB","action":"status"}}]
```

`maxContinuations` 默认每个方向 16,384 次续查，最高 100,000。三个方向共用遍历时限。后台任务默认一小时，报告写盘另计。大工程可在 VS Code 设置中调整 `waveWorkbench.traceBackgroundBudgetMs`。MCP 或 Tcl 调用时可用 `continuationBudgetMs` 覆盖本次时限，例如 `7200000` 代表两小时，最高 `86400000`。`wave_trace_job` 会列出实际时限和次数上限。

`status: "completed"` 表示任务已返回结果。判断因果证据是否充分还要看 `complete`、`coverageComplete` 和各方向的 `stopReasons`。遇到 `requestBudget`、`timeBudget` 或 `memoryBudget`，从 `result` 取对应方向的 `continuationCursor` 交给 `wave_trace_resume`。若待查数为零但仍有 `waveformUnavailable`，可对照原始转储范围和 `gaps` 排查。

遇到 `gapBudget`，先查看 `timing.graphSnapshot.metadata.gapSummary.byReason`。一个 CSR 多路选择器可能在同一时刻关联很多输入位。可用 `"maxTemporalGaps":32768` 重查，每段最多 65536 条。重复到达的相同依赖可在边和缺口的 `additionalSources` 查看其他段内来源。

如果 `timing.summary.attribution` 为 `unprovenMemberOrder`，波形能确认同一 tick 内多个结构体成员的槽末值。要检查某一位的变化，请把 `signal` 设为完整成员路径，例如 `typed_structs_tb.u_result.data_o.result[3]`。`changeOrder` 按所查信号的记录计数。

## 回放与在线追踪

| 手头的数据 | VS Code 入口 | MCP 入口与证据 |
| --- | --- | --- |
| 波形、同次展开 JSON 或 KDB、仿真编译配置 | 「追踪驱动」「追踪负载」「查看 A 游标追踪证据」 | `wave_trace_drivers`、`wave_trace_loads`、`wave_trace_context`。离线时间图给出观测及候选路径 |
| 同次构建的执行 JSONL | 「结合执行记录追踪 A 游标…」或 **Open Execution Recording** | `wave_trace_context` 加 `executionLog` 核对波形与执行序列，`wave_execution_trace` 可单独读执行事件 |
| 支持在线控制的 Verilator harness 或 VCS `simv` | **Start Live Trace Harness** 或 **Start VCS Live Trace**，随后使用 **Control Live Trace** 和 **Trace Live Signal** | `wave_live_status` 报告能力，`wave_live_control` 步进和设断点，`wave_live_trace` 查询当前或保留的槽末快照 |

带源码映射的执行回放需要对应的源码、编译信息和覆盖声明。实时会话使用相同构建清单及执行日志时，可核对根信号和上游的求值、提交与回调。VCS 可用 `wave_execution_map` 生成探针，固定目标和数组字 NBA 可选 `captureGuards`。 [执行记录与在线控制参数](COMMANDS.md#rtl-追踪与波形证据) · [VCS NBA 构建及回放命令](test/fixtures/trace/README.md#vcs-nba-commit-probes)

**插桩后跳回原始 RTL**　用 `generate-vcs-nba` 生成副本，保留同目录的 `execution-probes.json`。通过 `record-vcs-build.mjs --executable simv --discover-sources` 编译，再用 `record-trace-run.mjs --vcs-kdb simv.daidir` 运行并用 `seal-vpi` 封存。打开这次仿真的波形，关联这份 **插桩后的** `simv.daidir`。插件从相邻的 `simv.wave-vcs-build.json` 核对可执行文件、库、探针包、映射和各份副本的指纹，按原始路径恢复 VIDE 编译输入和 KDB 源码跳转。

自动映射要求每处插桩保留行数。旧构建可用显式源码映射和对应的原始编译清单。用报告中的 `sourceMatch`、赋值行和提交序号分别核对构建、源码和执行证据。VCD 使用默认波形观测并附加 `executionLog`，FSDB 可加 `observationSource: "recording"` 复现在线采样。

同一位段在一个时刻有多条 NBA 时，生成 `wave_execution_map` 时可加 `captureNbaSchedule: true`，再用 `generate-vcs-nba` 生成 VCS 探针。打开详细报告的写入图，沿每次求值查看 RTL 行、标记回调、目标读回值和提交结论。仿真器合并的中间更新可见 `assignment-unobserved`。[同范围示例](test/fixtures/trace/README.md#vcs-site-tags-for-coalesced-writes)

已有 VCS 项目可先关联与波形对应的 `simv.daidir`。插件可从 `vcs_rebuild` 恢复 testbench 的编译参数，也可使用显式 filelist、`vide.toml` 或带哈希的构建清单。报告中的编译缺口、未采集信号及同一时槽的候选用于判断哪些关系还需要更多证据。 [TB 编译配置与兼容性](RTL_TRACE_PLAN.md#testbench-与-vide-工程配置)

### 查看未转储的过程局部变量

使用配套修改版 VIDE，打开带 KDB 的 FSDB。对打包结构体，已知位号时可用 `status_o[2]`，已知字段时可用 `status_o.OF`。在 FPnew 的 `status_t` 中两者选中同一位。查看 `paths.md` 的缺口行，或打开追踪原理图，右键候选输入即可加入波形、跳转到 RTL 声明。

用仓库的三路归约样例复现时，先打开样例的 `live.fsdb` 并关联 `simv.daidir`。在同一 MCP 会话查询时间图根节点的缺口。 [样例构建](test/fixtures/trace/README.md)

```bash
call_trace_tool wave_trace_signal \
  "$(jq -cn --arg wave "$waveform" \
    '{waveform:$wave,signal:"loop_reductions_tb.or_out[2]",tick:"2",
      historyStart:"0",maxDepth:8,detail:"full"}')" > reduction.json
call_trace_tool wave_trace_graph_page \
  "$(jq -c '.timing.graphSnapshot | {graphCursor,section:"gaps",nodeId:.metadata.roots[0]}' reduction.json)" \
  | jq '.items[].evidence | {reason,tick,loopReductions}'
```

在波形的 Tcl 控制台查看同一组候选，可执行以下命令。

```tcl
waveTool wave_present_trace {{"signal":"loop_reductions_tb.or_out[2]","tick":"2","historyStart":"0","maxDepth":8,"apply":true,"show":true}}
```

`mask[1]` 从 0 变到 1，`lanes[1][2]` 保持 1。六个候选输入来自 OR 循环的三路数据位和三路掩码。`priorValue` 与 `endValue` 分别是该 tick 前和槽末的观测值。`flags` 缺少采样时，`unmapped` 提醒你仍需检查具体执行次序。候选过多时 `omitted` 给出省略位数。 [实测结果](RTL_TRACE_AUDIT.md#未转储的循环归约输入)

同一个测试工程的 `guarded_out[2]` 在 tick 2 由 0 变为 1。用下面的查询查看两次候选写入，`driverIndex` 是 `staticDrivers.assignments` 的下标。

```bash
call_trace_tool wave_trace_context \
  "$(jq -cn --arg wave "$waveform" \
    '{waveform:$wave,signal:"loop_reductions_tb.guarded_out[2]",tick:"2",
      historyStart:"0",maxDepth:8,detail:"full"}')" \
  | jq '.context.temporalTrace.gaps[] | select(.driverInputs) |
      {tick,reason,staticDrivers,driverInputs}'
```

第一个写入读取 `lanes[0][2]`，第二个读取 `lanes[1][2]`。后者的条件为 `mask[1] && !mask[2]`。`driverInputs[].inputs[].kind` 用 `data` 和 `control` 区分数据位与条件位。`mask[1]` 在该 tick 从 0 变为 1。切到 tick 5 可以看到 `lanes[1][2]` 变为 X。右键原理图或追踪树中的候选输入可打开声明，有波形绑定时还可添加到波形。未转储的 `flags` 保留 `unmapped`，执行顺序需要结合语句记录核实。

### 从上游生成 VCS 采样清单

已有波形、对应的设计和配套修改版 VIDE 时，选中目标，在波形工具栏选择 **追踪 → 从上游生成 VCS 采样清单…**，再选择报告目录。任务只沿 Driver 展开。报告中的 **VCS signal list** 链接打开 `vcs-signals.json`，该文件是启动参数 `signals` 所需的 JSON 数组。先看报告里的静态前沿和 `omitted`，确认当前预算覆盖到哪里。启动仿真时再为未列出的推进时钟或断点保留位置。

要预留时钟，用 `vcsWatch.signals` 指定它。以下例子从 CV32 的 `apu_en_o` 出发。沿用上面的 `call_trace_tool`、`waveform`、`workspace` 和后台任务轮询方法。

```bash
job="$(call_trace_tool wave_trace_signal \
  "$(jq -cn --arg wave "$waveform" --arg dest "$workspace/reports" \
    '{waveform:$wave,signal:"cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o",
      mode:"static",includeLoads:false,maxDepth:3,maxSignals:4096,maxAssignments:4096,
      vcsWatch:{signals:["cv32_apu_overlap_tb.clk"],limit:4096},
      maxContinuations:50000,background:true,reportDirectory:$dest}')" | jq -er '.jobId')"
status="$(jq -cn --arg job "$job" '{jobId:$job}')"
call_trace_tool wave_trace_job "$status"
```

在同一会话轮询到 `completed` 后，取出清单，替换与本次设计对应的 `vcs-start.json` 中的 `signals`。

```bash
call_trace_tool wave_trace_job "$(jq -c '.action="result"' <<<"$status")" > planned.json
jq '.result.vcsWatchPlan | {count:(.signals|length),limit,omitted,upstream}' planned.json
jq -e --slurpfile trace planned.json \
  '.signals = ($trace[0].result.vcsWatchPlan.signals | select(length > 0))' \
  vcs-start.json > vcs-planned.json
call_trace_tool wave_live_start "$(cat vcs-planned.json)"
```

在波形的 Tcl 控制台可以直接使用当前设计。把返回的任务编号代入第二行。

```tcl
waveTool wave_trace_signal {{"signal":"cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o","mode":"static","includeLoads":false,"vcsWatch":{"signals":["cv32_apu_overlap_tb.clk"]},"background":true}}
waveTool wave_trace_job {{"jobId":"JOB_ID","action":"result"}}
```

静态图给出可能参与计算的声明。启动后，在目标发生变化的时间调用 `wave_trace_signal` 并传入 `liveSessionId`，用回调和动态路径核对哪一支参与了这次变化。若只需补齐动态采样缺口，沿用下节的默认请求即可。

### 从在线缺口补采输入

在 VCS 会话中，先监视目标信号和推进仿真所需的时钟。暂停到目标时刻，沿用上文的 `call_trace_tool`，把 `liveSessionId` 设为 `wave_live_start` 返回的会话编号。以下例子追到 `apu_en_o` 在 445000 ps 的变化，波形精度为 1 ps。

```bash
signal=cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o
call_trace_tool wave_trace_signal \
  "$(jq -cn --arg wave "$waveform" --arg id "$liveSessionId" --arg target "$signal" \
    '{waveform:$wave,liveSessionId:$id,mode:"live",signal:$target,tick:"445000",
      historyStart:"0",maxDepth:3,maxSignals:512,maxAssignments:1024,
      followContinuations:1,detail:"full"}')" > live-trace.json
jq '{gaps:.timing.graphSnapshot.metadata.gapSummary.byBindingIssue,vcsWatchPlan}' live-trace.json
```

在已关联该波形的 Tcl 控制台中，将 `LIVE_ID` 替换成相同的会话编号。

```tcl
waveTool wave_trace_signal {{"signal":"cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o","liveSessionId":"LIVE_ID","mode":"live","tick":"445000","historyStart":"0","maxDepth":3,"maxSignals":512,"maxAssignments":1024,"followContinuations":1,"detail":"full"}}
```

1. 打开报告的 `index.md` 或 `summary.json` 查看 `vcsWatchPlan`。`liveSignalUnavailable` 表示缺少在线采样。查看 `timing.json` 的 `sections.gaps[].evidence.watchSignal` 可找到建议监视的整条信号，例如查询 `instr[4]` 会建议监视 `instr`。
2. `added` 大于零时，用 `vcsWatchPlan.signals` **整体替换**下一次 `wave_live_start` 的 `signals`。它保留原有时钟和注册顺序。若已把原启动参数保存为 `vcs-start.json`，可用下面的命令生成下一轮参数。

   ```bash
   jq --slurpfile trace live-trace.json \
     '($trace[0].vcsWatchPlan | select(.added > 0)) as $plan | .signals = $plan.signals' \
     vcs-start.json > vcs-next.json
   ```

3. 结束本次会话后，使用相同的程序、工作目录和激励重新运行，在同一时刻重新追踪。保留每次运行自己的构建清单和执行记录。增加监视项可能改变回调编号。没有建议列表或 `added` 为零时停止补采。达到 `vcsWatchPlan.limit` 后，`omitted` 给出尚缺的信号数，`pending` 列出其中前 64 路，供调整优先级。

用 `wave_live_status` 查看 `capabilities.watchLimit`。新版 VCS 探针最多监视 4,096 路，旧版支持 256 或 64 路。已编译的仿真程序若仍加载旧探针，按原有 VCS 构建流程重新编译、链接 `native/vpi_execution.c`，并用新程序重新录制波形。 [容量与兼容性实测](RTL_TRACE_AUDIT.md#扩大在线采样范围)

反复补采时可让后台任务优先追踪时间关系。`maxStaticContinuations` 给 Driver 和 Load 各自设置一个较小的续查上限，取值为 0 到 `maxContinuations`。设为 0 时两个静态方向只查起始范围。下面的 Tcl 命令在已关联波形的会话中启动任务。

```tcl
waveTool wave_trace_signal {{"signal":"cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o","liveSessionId":"LIVE_ID","mode":"live","tick":"445000","historyStart":"0","background":true,"maxStaticContinuations":0,"maxContinuations":50000,"maxDepth":3,"maxSignals":4096,"maxAssignments":4096,"maxTemporalNodes":4096,"maxTemporalEdges":16384,"maxTemporalGaps":32768,"detail":"full"}}
```

将返回的 `jobId` 代入 `waveTool wave_trace_job {{"jobId":"JOB_ID","action":"result"}}`。任务完成后查看 `result.vcsWatchPlan` 和 `progress.timing`。`progress.upstream.remaining` 或 `progress.downstream.remaining` 大于零时，使用对应的 `result.upstream.continuationCursor` 或 `result.downstream.continuationCursor` 调用 `wave_trace_resume`。需要一次生成三张完整遍历图时，省略 `maxStaticContinuations`，核对三个方向的 `remaining`、`queryFailures` 和逐项证据缺口。

时间节点的 `point.initialCallbackOrdinal` 标出能与启动采样核对的回调，`point.valueChangeOrdinal` 标出已观测到变化的回调。两种编号都可以用 `callbackOrdinal` 选中路径。逐跳结果用 `sourceInitialSample` 和 `targetInitialSample` 标出初值端。要证明具体的赋值与触发条件，继续检查语句执行、调度和提交记录。 [实测补采过程](RTL_TRACE_AUDIT.md#从在线缺口补采输入)

### 从存储器读数追到初始化文件

在 Linux 上配置 VCS、Verdi 和修改版 VIDE，从 Wave Workbench 源码根目录执行。下面的例子会编译一个独立的仿真程序。`--discover-sources` 先从 VCS 取得源码清单，再为正式构建记录文件指纹。`--input` 指定需要核对的外部输入。样本在 tick 0 先填充 `0x13`，随后从地址 32 加载 `boot.hex`。

```sh
npm run build
repo="$PWD"
work="$(mktemp -d)"
cp test/fixtures/trace/x_memory_image_tb.sv "$work/"
gcc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -Inative \
  native/vpi_execution.c -o "$work/probe.so"
cd "$work"
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
printf '%s\n' x_memory_image_tb.sv > sources.f
printf '%s\n' 00000013 00000013 00000013 00000293 00000124 > boot.hex
node "$repo/scripts/record-vcs-build.mjs" --executable simv --discover-sources -- \
  "$VCS_HOME/bin/vcs" -full64 -sverilog -kdb -debug_access+all -nogenid_db \
  +vpi -top x_memory_image_tb -P "$pli/novas.tab" "$pli/pli.a" \
  -load "$work/probe.so:wave_workbench_register_vpi" "$work/probe.so" -f sources.f
./simv +fsdb+sequential +fsdb+delta "+image=$work/boot.hex"
mv trace.fsdb comparison.fsdb
node "$repo/scripts/record-trace-run.mjs" --vcs-kdb simv.daidir \
  --waveform trace.fsdb --input boot.hex -- ./simv \
  +fsdb+sequential +fsdb+delta "+image=$work/boot.hex" \
  +wave_statement_scope=x_memory_image_tb +wave_execution_events=callbacks.jsonl \
  +wave_watch=x_memory_image_tb.clk +wave_watch=x_memory_image_tb.addr \
  +wave_watch=x_memory_image_tb.idata '+wave_watch=x_memory_image_tb.mem[35]'
node "$repo/scripts/verilator-execution.mjs" seal-vpi \
  trace.fsdb callbacks.jsonl measured.jsonl --reference-wave comparison.fsdb
```

打开 `trace.fsdb` 并关联 `simv.daidir`，保留旁边的 `trace.fsdb.wave-build.json`。在波形里选 `x_memory_image_tb.idata[9]`，把 A 游标移到 1 ps。用「追踪」菜单加载 `measured.jsonl`，查看上游时间图。右键 `boot.hex L4` 选择「查看源码」即可定位镜像里的 `00000293`。点存储器信号仍可查看 HDL 声明。也可以在同一 MCP 会话中依次执行以下调用，路径替换为 `work` 的绝对路径。

```json
[
  {"name":"wave_open","arguments":{"path":"/work/trace.fsdb","backend":"verdi"}},
  {"name":"wave_design_attach","arguments":{"waveform":"/work/trace.fsdb","path":"/work/simv.daidir"}},
  {"name":"wave_trace_signal","arguments":{"waveform":"/work/trace.fsdb","signal":"x_memory_image_tb.idata[9]","tick":"1","historyStart":"0","executionLog":"/work/measured.jsonl","detail":"full","reportDirectory":"/work"}},
  {"name":"wave_present_trace","arguments":{"waveform":"/work/trace.fsdb","signal":"x_memory_image_tb.mem[35][9]","tick":"0","historyStart":"0","executionLog":"/work/measured.jsonl"}}
]
```

`wave_trace_context` 和 `wave_live_trace` 的 `context.temporalTrace.nodes[].memorySources` 给出文件、行列、完整字、初值对照和可核实的回调顺序。`wave_trace_signal` 返回 `causalMermaid` 和详细报告。前台调用 `wave_present_trace` 可追加 `apply: true` 和 `show: true`。Tcl 使用 `waveTool` 加工具名和同一份参数。在线启动时将 `boot.hex` 放入 `stimulusFiles`，将要观察的字列入 `signals`，把仿真输出写到与参考波形分开的文件夹。

当前对照范围为单行声明、字宽和地址范围明确的升序一维 `reg` 或 `logic` 存储器。支持字面文件名，以及同一 `initial` 块中相邻的 `$value$plusargs` 字符串读取、失败即 `$fatal`、`$readmemh` 或 `$readmemb`。每份镜像上限 4 MiB。文件匹配和初值相同只说明观测一致。判断哪条赋值实际执行还需要相应的执行记录。 [在线、回放和离线测试](test/fixtures/trace/README.md#live-x-sources-and-driver-history)

### 找出信号为什么变成 X

在波形中选中一条数字信号。可直接选择一位，例如 `dut.q[2]`。使用与本次编译对应的设计数据库和修改版 VIDE。

1. **离线**时把 A 游标放在 X 区间，选择「追踪 → 追踪 A 游标的 X 来源与驱动变化…」。工具会向前找进入 X 的变化。同一个 tick 内有多次变化时，可以指定其中一次，或查看槽末值。
2. **在线**时在仿真时间槽结束处暂停，或在当前会话退出并保留采样后，选择「追踪 → 追踪在线仿真的 X 来源与驱动变化…」。标题中的 `Live` 和 tick 对应仿真快照。波形游标可以留在另一个时刻。用 `Use execution recording…` 选择同次构建的已封存 JSONL，核对回放证据。
3. 选择冲突行打开原理图，检查各驱动的值、强度和开关路径。把鼠标移到行上，使用源码图标选择 RTL 行，或用树形图标添加直接或递归扇入。`Drivers changed while X` 表示输出保持 X 期间驱动又发生了变化。
4. 选择「生成在线仿真信号追踪报告…」或「用执行记录生成 A 游标追踪报告…」。在 `X sources and contention` 查看来源和驱动变化，在 `Evidence gap` 查看还缺哪些输入、回调或时序信息。仅有波形时，同一时刻的多个候选会保留为可能路径。

例如 `x_held_driver_tb.q` 在 tick 3 进入 X，tick 5 和 6 的驱动变化分别对应回调 #6、#9。在 tick 5 的 `Drivers changed while X` 行点击源码图标。第 6 行的 `Z → 1` 是驱动接入，选择 `Matching initial write` 可跳到第 12 行的 `second = 1`。这一关联使用配套修改版 VIDE 的 `initialOffsetFs` 和波形观测。图上的虚线连接同一时刻的输入和驱动，实际提交序号见执行记录。

对于有延时的门，沿虚线回到输入实际变化的时刻。`x_held_primitive_driver_tb.q` 在 tick 3 进入 X。第 6 行的 `delayed_gate` 在 tick 6 从 Z 变成 1，对应第 13 行 tick 5 的使能写入和 1 ns 上升延时。在 tick 11 选择该门的 `1 → Z`，图中 `turn-off delay 2 ns` 指向 tick 9 的 `gate_enable` 变化。右键打开源码可查看第 16 行，加入波形可对照使能与驱动变化的间隔。 [三态门样本](test/fixtures/trace/x_held_primitive_driver_tb.sv)

检查整段时间时，选择「追踪 → 按时间范围查找总线争用…」。默认取 A、B 游标之间的区间，仅设置 A 时取当前视窗。离线时输入首尾 tick，选择执行记录或使用波形和 RTL。仿真暂停在槽末或已退出并保留采样时，选择 `Use retained live simulation` 查询在线记录，或选择 `Verify live simulation against recording…` 核对封存记录。输入的首尾 tick 都计入查询。

区间开始之前的争用带有 `X still present at range start`。选择驱动变化行可以把游标移到该次交接并打开原理图。用右侧按钮可直接跳到源码或添加扇入。在 MCP 或 Tcl 中使用 `wave_trace_contention_range`。把会话的 `liveSessionId` 和原始区间一起传给后续每一页的请求，将 `nextOnset` 原样填入 `resumeFrom`。

**回看旧时刻**　在 [长记录样本](test/fixtures/trace/x_deep_contention_tb.sv) 运行到 tick 5020 后，保留当前会话，把 A、B 分别设为 9 和 6。区间菜单中选择在线记录，选中 tick 6 的 `data` 变化。源码按钮可打开第 16 行，原理图显示回调 #11。用 MCP 复查时，将 `wave_live_status` 返回的 `liveSessionId` 与已关联设计的波形路径放入请求。

```sh
call_trace_tool wave_trace_signal \
  "$(jq -cn --arg wave "$waveform" --arg id "$liveSessionId" \
    '{waveform:$wave,liveSessionId:$id,mode:"live",signal:"x_deep_contention_tb.q",
      tick:"7",detail:"full"}')" |
  jq '.timing.summary | {heldSample,change,attribution,x}'
```

`heldSample` 给出 tick 6 和 8 两个采样边界。`change` 对应进入 X 的 tick 3，`x.driverChanges` 列出截至 tick 7 的驱动变化。再查 tick 5014 会定位到下一段争用。`discardedSnapshots` 统计移出内存的快照，历史记录可用时支持从临时文件回读。`discardedEvents`、`missingOrdinals` 和报告中的缺口可用于判断哪些时刻还能核实。 [实测](RTL_TRACE_AUDIT.md#延时门和归档回看)

在 [密集翻转样本](test/fixtures/trace/x_dense_contention_tb.sv) 中，选择 `q`，把 A、B 分别设为 5020、5017。选择冲突期间的 `data` 交接，在原理图上右键 `data` 查看源码。第 21 行位于循环之后，报告用 `matchingWrite.entryOrdinal` 和 `valueChangeOrdinal` 标明匹配的语句入口和输入变化。查看最初何时进入 X，可把区间起点向前移到 5014。

例如选择 `x_vector_switch_xz_tb.ascending[1]`。Driver 与 Load 都经过第 13 行的双向 `tranif1 ascending_low`。第 19 行的 `high_en` 在 tick 100 从 0 变成 X。每 tick 为 100 ps，声明的 2.25 ns 延时量化为 23 tick，信号在 tick 123 进入 X。报告的 `switchInputs` 和争用图给出这次控制变化及匹配的源码。tick 0 尚缺少开关状态的证据，区间查询把它列在 `unresolved`。 [查看开关样本](test/fixtures/trace/x_vector_switch_xz_tb.sv)

再查整条 `ascending` 的 tick 140。VCS 的相邻快照位于 tick 133 和 160。回调记录确认这段时间内截至 140 没有新事件，报告显示保持值 `x1x`，`heldSample` 给出两个快照的时刻。

- **时间图**沿最后一次总线变化回到 tick 133。只有 `[3]` 变化，对应第 14 行的 `ascending_high` 和控制输入 `low_en`。第 9、13 行的驱动所覆盖的位保持原值，报告标为 `targetUnchanged`。
- **X 来源图**分别展示 `[1]` 在 tick 123 和 `[3]` 在 tick 133 进入 X 的路径。右键点击争用原理图中的控制信号，可跳到匹配的赋值行或将它加入波形。

在原理图中右键单击节点，或聚焦节点后按 `Shift+F10`。选择「查看源码」打开对应的 RTL 行，选择「加入波形」将该位添加到当前波形。菜单按节点提供可用操作。

如果输出一直为 X，留意 `Contention resumed after release` 行。在 `x_release_conflict_tb.q[3]` 上，tick 3 的 `force` 首次引入 X。tick 4 的 `d1[3]` 从 1 变成 0。tick 5 的 `release` 恢复两个方向相反的强驱动，输出仍为 X。打开这次释放对应的图，从 `force`、`d1[3]`、`release` 可分别跳到第 16、18、19 行。第 18 行来自输入波形与 `initial` 固定延时写入的匹配。 [查看样本](test/fixtures/trace/x_release_conflict_tb.sv)

在 MCP 中打开同一张争用图，先从 `wave_trace_x_causes` 的 `causes` 或 `driverChanges` 选择有 `continuousDrivers` 的一行。使用该行的位名、发生时刻和回调序号。例如在 `x_held_driver_tb` 样本中，tick 6 的查询能看到 tick 5 第二路驱动接入的回调 #6。调用 `wave_present_trace` 时使用以下参数。

```json
{
  "signal": "x_held_driver_tb.q",
  "tick": "5",
  "contentionCallback": 6,
  "executionLog": "reference/measured.jsonl",
  "apply": true,
  "show": true
}
```

前台打开图并将 A 游标移到 tick 5，后台返回 `schematic.graph` 及 `schematic.locations`。在线采样可将 `executionLog` 换成 `liveSessionId`，在线回放同时提供两者。每次重新录制后，从相应记录读取回调序号。

向 `wave_trace_signal` 传入 `detail: "full"` 及已存在的 `reportDirectory` 后，打开返回的 `reportFiles.index`。来源或驱动历史超过摘要容量时，跟随其中的 `Full X report and diagrams` 链接查看逐项证据和分图。

[可复现的 VCS 用例](test/fixtures/trace/README.md#live-x-sources-and-driver-history) · [MCP 与 Tcl 参数](COMMANDS.md#x-来源和持续争用)

## 在桌面 VS Code 验证 VSIX

在 GitHub Actions 的 `Platform VSIX` 中手动运行时勾选 `rtl_trace`。Linux x64 构建一次双请求仲裁 testbench 供各平台复用。桌面测试在对应架构安装 Wave Workbench 和固定提交的修改版 VIDE，运行 `scripts/smoke-rtl-trace.mjs`，输出 VS Code 版本、平台、架构和两种格式的图统计。 [平台验证配置](.github/workflows/release.yml)

按双请求仲裁 fixture 的构建说明生成 `hart1` 目录，包含 `trace.vcd`、`trace.fst` 和同一构建配置的 Verilator JSON 与元数据。目录可复制到另一台机器，在目标系统上运行对应架构的两份 VSIX。 [双请求仲裁 fixture](test/fixtures/trace/README.md#rtl-trace-fixture)

```text
node scripts/smoke-rtl-trace.mjs "<VS Code 桌面可执行文件>" "<Wave Workbench VSIX>" "<VIDE VSIX>" "<hart1 目录>"
```

第一个参数使用桌面程序本体，例如 Windows 的 `Code.exe`、macOS 应用包内 `Contents/MacOS/Electron`，或 Linux 的 `/usr/share/code/code`。脚本在隔离目录安装两份扩展，启动真实扩展宿主，通过 MCP 核对 Driver、Load、FST/VCD 时间图及详细报告，并打开对应的 RTL 赋值位置。运行结果和导出的图保存在输出目录。 [VS Code 扩展测试入口](https://code.visualstudio.com/api/working-with-extensions/testing-extension#advanced-setup-your-own-runner)
