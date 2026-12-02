# Verdi 调试流程对应操作（0.8.1）

## 比较两次仿真

用命令面板里的 **New Waveform Comparison** 选择基准和待测工程。两边各自的单运行 `.waveproj` 保存其波形、设计数据库及仿真 filelist。保存比较工程后可以编辑信号对应关系和对齐规则。

```json
{
  "format": "wave-workbench-comparison",
  "version": 1,
  "reference": "baseline/run.waveproj",
  "candidate": "modified/run.waveproj",
  "pairs": [
    {"reference": "tb.dut.ready_o", "candidate": "tb.dut.ready_o"}
  ],
  "alignment": {
    "reference": {"clock": "tb.clk", "gate": {"signal": "tb.rst_n", "value": "1"}},
    "candidate": {"clock": "tb.clk", "gate": {"signal": "tb.rst_n", "value": "1"}}
  }
}
```

双方有时钟时，比较从各自条件首次成立后开始，以稳定的时钟边沿为采样点。默认采用上升沿，可设 `"edge": "falling"`。没有时钟时，双方条件首次命中的时刻作为各自的时间原点。没有 `alignment` 时，以原始物理时间为准。时间比较中的 `candidateOffsetFs` 平移待测侧，`toleranceFs` 忽略持续时间不超过该阈值的差异。时间字段用十进制字符串保存飞秒。默认逐位比较 0、1、X、Z，可用 `ignoreX` 和 `ignoreZ` 启用相应的通配规则。

数字信号的时间比较默认在两侧读者都提供有序历史时检查同刻变化。某侧只有槽末值时，报告标明稳定值采样。可设置 `"digitalSampling": "stable"` 固定按稳定值比较。`toleranceFs` 作用于稳定值差异区间。同刻差异单独记录时间和两侧有序值。方向性四态规则可用 `"stateMap": {"01": "equal", "zx": "ignore", "xz": "different"}`，键依次是基准位和待测位。显式规则优先于 X/Z 通配。

Workbench 保存的 VCS 字符串和 UVM 对象引用可与 RTL 一起加入比较工程。文本比较区分大小写、保留空白，对象引用比较归档中的 UVM 对象 ID 或 `null`。时间比较可以显示同一 tick 的中间差异，也可以只比较槽末值。按时钟边沿对齐时比较采样值。四态通配只影响数字信号，缺失的文本样本显示在比较问题中。点击差异可将两侧光标定位到各自的 tick。

两个运行对同一对象使用不同编号时，可在比较工程 JSON 的对应 `pairs` 项加入 `"textValuePairs": [{"reference": "tb.packet@1", "candidate": "tb.packet@2"}]`。每侧的值都必须唯一，差异报告保留两侧原始值。这个配置用于 Workbench 的时间比较和时钟对齐比较。

也可以在同一 `pairs` 项用 `objectReferenceAnchors` 指定两侧已录制的稳定引用路径，例如各自父对象的 `child` 成员。每项填写 `reference` 和 `candidate` 路径。Workbench 从这些路径的历史读取实例编号，建立一对一映射，并把结果写入比较报告。比较目标及证据路径都须为原生 FSDB 中识别到的对象引用。录波中同一个证据路径指向多个对象时，该信号对会报告问题。比较期间遇到没有配对的非空引用时，报告保留差异并标记对应侧覆盖不完整。

在新建对话框可输入 `scope:top.old=top.new` 按相对路径配对整个实例。比较工程的 `pairRules` 可以包含 `{"referenceScope":"top.old","candidateScope":"top.new","nameMaps":[{"referenceSuffix":"_o"}]}`。这里先尝试去掉基准相对路径的 `_o`，再尝试同名匹配。映射支持两端固定的前缀和后缀。使用 `"recursive": false` 只比较直属信号。显式 `pairs` 优先，报告列出未配对的信号和有歧义的匹配。显式配对上限仍为 512，整次比较最多 10,000 对，每条规则最多扫描每侧 50,000 个目录结果。

在比较工程的 JSON 中也可以给 `nameMaps` 添加带变量的规则。以下配置把基准实例的 `lane[1].done` 配到待测实例的 `bank[2].valid`，同时把 `tag007_done` 配到 `tag007_valid`。

```json
{
  "referenceScope": "top.old",
  "candidateScope": "top.new",
  "typeVariables": {
    "I": { "type": "integer", "length": 3 }
  },
  "nameMaps": [
    { "referencePattern": "lane[%d].done", "candidatePattern": "bank[%(3-%1d)].valid" },
    { "referencePattern": "tag%I_done", "candidatePattern": "tag%1I_valid" }
  ]
}
```

`%s` 匹配同一层级内的字符串，`%d` 匹配十进制数字，`%c` 匹配同一层级内的单个字符，`%h` 匹配由点分隔的层级路径。自定义变量支持 `length`、`exclude`、`excludeDigits` 和 `allowEmpty`。目标模式用 `%1d`、`%2d` 等读取该类型的第几个捕获。直接引用保留前导零。`%(…)` 支持整数的加、减、乘、除、取余和括号。匹配按 `nameMaps` 顺序尝试，最后尝试同名。

在单条 `nameMaps` 规则中设置 `"noCase": true`，模式和生成的目标名称均可忽略大小写。在 `pairRules` 的实例规则上设置同一选项，可忽略实例路径及同名配对的大小写。结果保留波形中的名称拼写。目标拼写完全一致时优先采用该候选。仅忽略大小写后出现多个候选时，报告显示歧义。

**Open Project** 可以直接打开 Verdi nCompare 的 `.ncr`，**Import Verdi nCompare Rule** 可以另存为 `.waveproj`。MCP 的 `wave_compare` 同样接受两种文件。规则里的相对波形路径以 `.ncr` 所在目录为基准。

导入支持显式信号对、`-level 0/1` 范围、名称映射和类型变量、大小写规则、多个时间窗、逐对时移、四态规则和 `-glitch`。启用 `-glitch T` 时，两边的波形都需要提供有序事件。其他规则会返回具体的命令或选项错误。

`-time (368ns,372ns) (374ns,377ns)` 分别比较两个区间，并保存为比较工程的 `timeWindows`。时间窗按起点排序，可以共享端点。报告列出每个比较窗口和归属的差异，点击差异后使用该窗口定位。

每条 `cmpSetSignalPair` 使用当时生效的比较选项和该条命令的 `-shift`。一份规则含有多套设置时，比较工程保存为 `groups`。点击差异后，两个波形游标和视窗按该信号对的时移继续联动。

`cmpSetCmpTrigger -clock tb.clk -setup 0ns -hold 0ns -trigger B -sample 2ns` 在双边沿之后 2 ns 采样。周期采样使用 `cmpSetCmpTrigger -cycle 10ns -delay 7ns -width 0ns`。两侧按采样顺序配对，报告保留各自的采样时刻和未配对次数。

非零 `-setup`、`-hold` 和 `-width` 检查窗口内的信号变化。稳定性违例列出触发时刻、检查区间和观测到的变化时刻。点击该时刻可定位对应波形。

波形提供有序事件时，稳定性检查也会检查同一 tick 内恢复原值的毛刺。这个行为适用于 `-glitch F` 和 `-glitch T`。

独立使用 `cmpSetCmpTrigger -when {"tb.en" || "tb.ready"}` 时，比较在两侧条件同时为真的区间进行。`G:` 和 `S:` 可以指定条件信号所在的波形，表达式开头的 `#` 时间偏移适用于整个表达式。

当一侧使用零周期，另一侧使用非零宽度的周期并单独声明 `-when` 时，零周期侧保持选区起点的值。周期侧取样于首个有效门控窗口与周期窗口的交集。比较表分开显示门控锚点和实际取样时刻，也会列出稳定性违例及条件耗尽区间。

当零周期一侧单独声明 `-when` 时，门控开启与另一侧的周期窗口按出现顺序配对。比较表可显示不同的基准和待测取样时刻。按 Verdi 报告语义，后续信号对可能显示带符号的区间长度。

`cmpSetCmpOption -tolerance 1ns 2ns` 允许待测边沿相对基准提前 1 ns 或延后 2 ns。只给一个值时，两侧采用相同的容差。比较按顺序核对下一条边沿的时间和值，报告保留两侧各自的差异区间。

比较页支持点击差异定位两侧 A 游标，分别跳源码或追踪，并导出 JSON 或文本。后台 MCP 用 `wave_compare` 和同一个比较工程批量重跑。

两个运行都绑定 RTL 设计时，可以在比较页点 **追踪上游分叉**。它从选中的差异开始，默认选第一条，分别沿两边的时序依赖找到实际采样的扇入。列表按分叉时间排序，选中一项会把对应信号加入两侧波形并定位各自的 A 游标。MCP 使用 `wave_trace_divergence`，传入比较工程 `project`，可用 `difference` 选择从零开始的差异行，也可用 `startFs`、`maxDepth` 和 `maxSignals` 限制回溯。按拍比较只列符合原工程采样边沿的差异。结果会标出时序证据缺口，最早一项是当前覆盖范围内的候选。

从 Verdi `.nce` 的值差异发起追踪时，请保留原始 `.ncr` 和两边的波形。MCP 可用 `referenceProject` 和 `candidateProject` 指定绑定 RTL 的单运行工程。对依赖信号对顺序的组合触发，追踪会在原生重放中保留所需的前序信号对，并复用原报告中设置相同的上游信号对。MCP 输出中的 `conditionExhaustions` 给出所选差异和匹配到的上游信号各自的 `533` 条件耗尽时段。

**Find Digital Event** 在整个波形的 A 游标之前或之后查找值、转换或多信号组合条件。**Show Changes at Cursor A** 列出数据源保留的同刻变化，可以选择其中一次变化进入追踪。

选择 2–32 条数字信号后运行 **Trace Shared X Sources**，可汇总 A 游标之前首次进入 X 的事件。结果按共用的上游实例、信号和变化合并，显示受影响信号及证据缺口。后台使用 `wave_trace_x_summary`，可指定搜索起点和终点。

## 时钟域与结构跨域候选

打开绑定了仿真源码和 VCS KDB 或 Verilator JSON 的单运行波形工程，执行 **Inspect Clock Domains**。列表按时钟源和触发边沿归组，列出存储信号数量、锁存器数量和派生时钟的上一级时钟。进入某个组后可查看存储信号和跨域候选，并跳到目标信号的 RTL 赋值。报告标明证据缺口。分析使用 elaboration 和 RTL 信息，域成员与候选范围可以包含未转储的信号。

MCP `wave_clock_domains` 默认读取所有设计根，可用 `instance` 限定实例树，并用 `clockSources` 声明已知时钟源的精确设计路径。结果保留实际时钟端、锁存器的透明电平和时钟来源链。单比特与门或或门有唯一已知时钟输入时，报告列出时钟和使能来源。还能识别使能由时钟非活跃电平控制的锁存器保持。多个时钟输入都符合时保留候选，不指定唯一的上一级时钟。

`synchronizerStages` 指定直接单比特同步器候选所需的级数，默认为 2，可选 2–8。分析要求中间级只驱动同一目的时钟的下一级。结果会保留其余跨域候选和证据缺口。时钟约束、RST/CDC 时序与同步器签核需要额外证据。

用 **Inspect Clock Domains with SDC** 为当前工程选择约束文件。时钟列表会显示 `create_clock` 的命名和 `create_generated_clock` 的父时钟，跨域条目会显示命中的 `set_clock_groups` 关系和 `set_false_path`，并保留路径用于追踪。**SDC import issues** 显示未绑定对象、外部 Tcl 变量或当前无法解释的约束。MCP 参数 `sdc` 指定文件，`sdcInstance` 指定解析相对层次路径的实例。

当前导入支持精确的设计对象路径、时钟名通配、整数分频和倍频、反相与组合派生声明，以及带顺序 `-through` 的路径例外。命中例外的依据是报告中的结构路径。完整 STA 时序、边沿限定例外及动态 SDC 工程脚本仍有独立的验收范围。

## 将 UVM 记录关联到协议波形

用 **Link Verification Records to Protocol Transactions** 选择当前波形的 AXI 或 TileLink 解码器及该次运行的 JSONL 记录。字段映射如 `{"source_id":"source","address":"address"}`。每条记录的时间须与候选事务重叠，或落在指定的 tick 容差内。多个可能匹配的事务会显示为歧义。事务起始时间按钮定位波形，记录按钮打开原文件中的对应行。

**Open Protocol Transaction Table** 按字段排序。**Channels** 展开一笔事务的接口握手，点击时间可回到原始波形。**Compare Protocol Transactions** 将当前波形作为待测侧，从另一个 `.waveproj` 选择基准。比较同标识的事务时结合对齐区间、字段值和通道事件。相同区间内若握手不同，并且另一个事务的字段和通道事件能唯一对应，比较器会让出该时间配对。握手时序相同的对齐区间仍可报告响应数据变化。缺少唯一证据且两侧数量不同或证据顺序冲突时，会显示配对歧义。两侧差异行分别定位各自的原始 tick 和信号。后台使用 `wave_decoder_compare`。

**Verification Timeline** 打开结构化断言或 VCS/UVM 文本日志。失败项可打开源码、同步 A 游标和添加关联信号。结构化记录可以携带 attempt、开始及结束 tick、空真结果与信号列表。**Regression Triage** 使用带基准工程和候选运行的版本 1 JSON 清单。每个候选项包含 `name`、`project`、`seed`，可添加 `build`、`inputs`、`events`、`scale`、`comparison` 与 `sourceRoot`。失败按 Git 工作树内的相对源码位置归组，归档或异地运行可在各自清单项显式声明 `sourceRoot`。每条失败保留原始文件和行号，可从分组打开对应日志和源码。

当编译器从构建目录记录 `../../rtl/tb.sv` 一类的相对路径时，在该运行项用 `sourceWorkingDirectory` 指定编译时的工作目录。清单中的相对目录以清单所在位置为基准。归类和源码跳转都使用解析后的路径，`sourceRoot` 继续指定归组时的源码根目录。省略 `sourceRoot` 时，归类会查找解析后的文件所在的 Git 工作树。

源码归档迁移后，在候选运行填写 `sourcePathMappings`，例如 `{"/build/run42/checkout":"./archive/run42"}`，将构建时的绝对目录映射到本地目录。工具按目录边界使用最长的匹配前缀。日志记录相对路径时，`sourceWorkingDirectory` 填写原构建目录，`sourceRoot` 则填写迁移后的源码根目录。双运行追踪读取基准侧的 `referenceSourcePathMappings`，可在清单顶层或候选运行设置。映射用于归组、源码跳转和 RTL 差异定位。原生 VCS 源码停点使用编译路径，波形工程仍需配置可访问的编译列表或 KDB。

清单设置 `referenceSourceRoot` 后，工具会比较两侧相同相对路径的源码，将候选中未改动的行映射回基准行。相对路径不同的文件，可在候选运行填写 `"sourceFilePairs": [{"reference": "rtl/old.sv", "candidate": "core/new.sv"}]`。每侧路径相对于对应的源码根目录，使用正斜杠且每条路径在同一侧只能出现一次。改动区按基准位置、文本差异和区内行号归组，组列表显示一条候选源码位置。跳转使用该次运行的原始路径和行号。根因报告直接比较声明的两个源码文件，并保留各次运行的候选路径。

基准和候选都属于同一 Git 仓库的工作树时，归组也会使用两侧 HEAD 中的改名记录。工具核对工作树中的实际路径，并用文本差异对齐行号。显式的 `sourceFilePairs` 优先。

同一源文件的多个断言拆到不同文件时，可按候选运行填写 `assertionSourcePairs`。例如 `[{"path":"tb.check_ready","reference":{"file":"rtl/tb.sv","line":27},"candidate":{"file":"rtl/check_ready.svh","line":3}}]`。路径分别相对于 `referenceSourceRoot` 和候选源码根目录，行号使用两个断言声明的首行。工具用完整诊断路径和候选位置查找对应关系，再核对两侧的独立 `assert property` 声明。诊断的源码跳转仍使用本次运行的原始位置。

候选诊断指向新增的 `.svh` 或 `.vh` 时，工具也可通过源码自动识别直接的 `include` 迁移。它核对包含语句的相对路径、基准修改区中的断言声明和两侧作用域。多个包含位置或无法核验的源码会沿用原位置，清单中的显式对应优先。

候选运行配置 `traceFilelist` 后，字面量 `include` 可使用文件列表中的 `+incdir+`。搜索顺序为编译工作目录、全局包含目录和对应编译单元的包含目录。工作目录使用 `sourceWorkingDirectory`，缺省时使用文件列表所在目录。归组核对首个命中的头文件和诊断文件。

工具按文件列表的编译单元和输入顺序解析 `include`。命令行 `+define+`、单元内前序源码以及它们已包含的头文件都可以提供宏定义。归组核对当前条件分支和展开后的路径，例如由宏别名或带参数的路径宏得到的头文件。历史源码缺失时，可以用可核验的 `assertionSourcePairs` 显式记录断言对应关系。

模块拆到独立编译的源文件后，候选运行可同时配置 `traceFilelist` 和 `referenceTraceFilelist`。基准文件列表也可来自同一回归清单中的 `referenceRun`。基准编译目录可通过 `referenceSourceWorkingDirectory` 指定，缺省取基准运行的工作目录或基准文件列表所在目录。工具在两次编译的活动源码中按模块、命名生成作用域和断言标签核对唯一声明，沿用完整实例路径，并保留各次运行的源码跳转位置。不同的断言改写按各自的差异归组。

并发断言带通过或失败动作时，归组会同时比较属性表达式和可识别的动作块，包括命名块、条件分支、`case`、`fork` 和循环。只移动声明或调整排版时仍可归并。只改动作体时，即使日志中的断言声明行未变，动作内容差异也参与归组。字符串按字面内容比较。

配置两侧的编译文件列表后，断言归组也能比较从宏展开得到的属性和动作。定义可来自编译单元中先读到的源码或头文件。单次调用生成多条断言时，工具按各自的层次路径和标签匹配。源码跳转沿用诊断里的文件和行号。

当断言使用 `__LINE__` 或 `__FILE__` 时，可用 `sourceCompiler` 和 `referenceSourceCompiler` 指定两侧的 `vcs` 或 `verilator`。原始断言日志也可识别候选编译器。工具按编译器规则和可核对的文件列表拼写比较源位置常量。

头文件中的断言沿用包含位置的模块和生成块作用域。工具用实际命中的包含目录计算头文件里的 `__FILE__`，并保留失败日志指向的头文件和行号。

嵌套的 `-F` 按列表目录解析，保留路径的原始拼写。已识别编译器时，VCS 的嵌套 `-f` 沿用外层路径基准，Verilator 从编译工作目录解析该列表中的源码和包含目录。

历史编译使用环境变量时，可在候选运行中填写 `sourceEnvironment` 和 `referenceSourceEnvironment`，记录两次编译的路径变量。归组使用这些值解析文件并展开 `__FILE__`。

简单布尔断言的逻辑改写按四态真值核对。支持相同采样时钟下由信号名、括号、逻辑非、与、或组成的表达式。归组继续比较动作内容。

单一显式时钟下的时序蕴含会分别核对前件、后件和 `disable iff` 的四态真值，以及后件采样的周期。对单周期布尔前后件，`|=>` 与 `|-> ##1` 对应同一个后件采样周期。

序列在前件或后件内使用 `@(posedge clk)`、`@(negedge clk)` 或 `@(edge clk)` 时，归组会核对时钟切换的位置、边沿和信号名。显式切换会保留 `|->` 或 `|=>`，因为两者可能在不同的目标边沿开始采样。时钟域内可继续比较等价的四态布尔表达式。

复合时钟事件可以用 `or` 或逗号连接边沿。归组比较各边沿及其自己的 `iff` 门控，允许交换事件顺序或重排等价的布尔门控。时钟信号可以是层次引用或常量选择。

前件和后件由布尔采样串接成序列时，归组还会核对采样顺序、固定延迟和范围边界。对这种序列，`|=> ##[1:2]` 和 `|-> ##[2:3]` 从前件结束后的同一范围开始匹配后件。

连续重复的布尔采样按重复次数和范围比较。`a[*2]` 和 `a ##1 a` 表示同一段连续采样。带范围的重复会保留其上下界。

连续重复的 `[*]`、`[+]` 和串接延迟的 `##[*]`、`##[+]` 会展开为相应范围。同一时钟下，工具可识别固定延迟串接中的 `[*0]` 空匹配，并核对消除空匹配后的有效采样位置。

归组会检查同一作用域或外层作用域内调用的命名属性和序列，包括属性体中调用的序列。位置实参和命名实参按形式参数位置匹配。同一作用域中的简单默认值可与等价的显式实参对应。提供编译文件列表后可比较由头文件带入的定义。形式参数类型、本地变量位宽及匹配赋值的内容和顺序仍参与比较。

两侧均提供编译文件列表时，归组可查找由其他源文件声明的包属性和序列。显式包名、作用域内的单成员导入和解析到唯一定义的通配导入可关联到同一声明。包内序列的改动也会影响引用它的属性。

包重导出可以经过多个包。归组查找最终声明，并比较其定义和实参。通配导入再通配导出时，工具可根据中间包内可识别的 SVA 调用确认该成员已被引入。

提供编译文件列表时，归组可沿静态命名的模块实例逐级查找属性或序列。它会核对目标实例路径、实例声明和被调用的定义。文件列表记录唯一顶层时，可识别从该顶层发起的 `$root` 绝对调用与相对调用。

失败诊断包含完整实例路径，且文件列表能够核对这条路径时，归组也会从实际调用实例向上查找。指向同一父实例的向上引用和绝对路径可以合组。同一模块的不同实例分别解析自己的父实例。

对通过 `bind` 挂到 DUT 的模块，归组会核对诊断中的绑定实例及其声明。按模块类型绑定和按具体实例绑定可匹配同一个生效实例。改变绑定的端口接线或参数会保留归组差异。

接口内的断言使用接口源码位置。使用 `bind` 的冒号目标列表时，归组核对各目标实例及其声明类型。只列出部分实例时，失败记录沿已选目标的实际绑定路径解析。

独立声明的 SystemVerilog `checker` 也可沿模块绑定路径归组。断言可采用作用域内的默认时钟，包括通过名称指定的默认 clocking block。默认时钟与显式时钟相同且断言等价时可合组。

模块内声明并实例化的 checker 按声明作用域和诊断实例路径匹配。同名 checker 可分别解析到各自模块。实例端口接线也参与比较。

归组也会核对断言作用域内生效的 `default disable iff`。断言上的显式条件优先。单一命名属性调用可以逐层转调，包括通过包名或实例层次引用的属性。归组沿调用链查找显式禁用条件，兼容转调表达式外围的括号。整条调用链没有显式禁用条件时，使用断言调用端的默认条件。

当禁用条件调用编译文件列表中可解析的函数时，归组会检查函数的声明、函数体和实参。支持参数写在函数头或函数体开头的声明，以及具有 packed 返回类型的内建整型函数。同名类方法具有独立作用域。函数体按去除空白和注释后的源码比较，保留副作用语句和顺序。

函数读取包里的 `parameter` 或 `localparam` 时，归组会核对引用到的声明和初始化表达式，并沿初始化表达式继续查找依赖。同一个常量的包前缀和无歧义导入可以对应。无包前缀的查找要求能从函数源码确认局部作用域。函数形参和 `begin/end` 块内的局部声明按各自的作用域遮蔽同名常量。在 `if/else`、`while` 和 `repeat` 的条件、过程块及表达式调用实参中，归组沿该引用所在的作用域查找。

过程 `for` 按初始化、条件、步进和循环体各处的引用解析依赖。循环头声明的整型变量在当前循环内遮蔽同名包常量，循环结束后恢复外层作用域。循环体可以是 `begin/end` 块，也可以是一条带 `else` 的条件语句。

过程 `case`、`casez`、`casex` 和 `case inside` 比较选择表达式及分支标签引用的包常量。标签可包含三元表达式或范围。分支过程块内的局部声明按其作用域遮蔽同名常量。

包常量使用整型 `typedef` 时，归组沿类型别名比较底层类型和 packed 维度引用的常量。可经包限定名或可唯一解析的包导入找到类型，比较会同时保留初始化表达式。

归组也会追踪包级 `typedef enum` 的成员值。函数可以直接读取枚举成员，也可通过该枚举类型的包常量读取。省略的初值从前一成员递增，显式指定的成员值保留自己的初始化依赖。

对于 `NAME[count]` 和 `NAME[first:last]`，归组按声明顺序展开十进制下标。升序或降序只决定成员名称的次序，成员值仍按声明递增。范围结束后的隐式成员从上一展开成员继续递增。

禁用函数读取包级 packed struct 常量的单个字段时，归组从命名、`default` 或位置式初始化中取出该字段，并比较其类型和值。类型别名和包限定可沿声明解析。其他字段的初始化值独立于所读字段。

当字段使用另一个具名或内联匿名 packed struct 类型时，归组可沿字段路径逐层查找，包括跨包类型。每层分别解析初始化模式，最终比较读到的叶字段。

包级 `parameter` 和 `localparam` 也可直接声明匿名 packed struct。位置式赋值模式可使用十进制字面量或能解析的有符号整型包常量表达式作为重复次数，归组按字段顺序确定所读位置。无标签 packed union 使用定宽字面量或无基数填充值初始化时，归组按所读成员位宽比较共用位，区分 X 和 Z。VCS 语义下 `bit` 成员的 X/Z 归为 0，Verilator 编译上下文保留未知位以反映实测的常量折叠行为。

Packed union 的成员范围可引用有符号 `int` 或 `integer` 包常量，并使用可解析的算术表达式。归组按求出的位宽截断或扩展字面量，同时保留每一维的上下界。

Union 初始化引用包内或包限定的 packed 向量常量时，归组会沿引用链处理每一步赋值的位宽和符号，再按所读成员类型比较最终位值。

初始化表达式可以包含可解析的 packed 类型转换、定宽转换，以及对定宽操作数的 `signed'` 和 `unsigned'` 转换。归组按嵌套顺序计算各次转换，保留截断、扩展及有符号性的变化。

Union 初始化中的位拼接和重复拼接按操作数自身宽度计算，保留各位的 X/Z。重复次数可引用包级整型常量。拼接结果按无符号值处理，嵌套的零次重复不占位。

初始化读取一维 packed 常量时，归组按照原声明的升序或降序索引计算位选、固定部分选位及 `+:`、`-:` 选位。下标可引用可解析的包常量，越界位填 X，选位结果按无符号值处理。

多维 packed 常量按声明顺序逐维选取。每次外维位选保留该元素的全部内维，最后可以做固定或 indexed part-select。Verilator 5.054 实测的部分越界固定内维切片补 0，VCS 对应用例补 X。归组按编译器上下文处理这项差异。

断言直接使用整个 packed struct 常量时，归组按声明顺序比较全部字段及其位宽和有符号性。命名、位置式和 `default` 初始化计算出相同字段值时可合组，具名和匿名嵌套结构遵循相同规则。

当初始化复制另一个同布局的 packed struct 常量时，归组可沿同包或跨包引用链比较最终结构值。各级声明的字段顺序和类型都参与布局检查。

读取整个 packed struct 或无标签 packed union 时，归组也比较 union 共享的位值和各成员的声明布局。四态外层结构保留共享位中的 X 和 Z，即使嵌套 union 的成员都是 `bit`。整个聚合类型为二态时，X 和 Z 归为 0。

归组会逐维核对模块实例数组的十进制常量下标。对于固定步长的命名生成循环，会在目标实例中解析 `int` 或 `integer` 参数和本地参数，支持有符号十进制常量、括号和常见算术运算。归组按起始下标、末尾下标和有符号步长比较实际生成序列，并检查所引用的下标确实存在。

文件列表记录顶层时，SVA 归组也会应用 VCS 的 `-pvalue+` 和 Verilator 的 `-G` 整数覆盖。VCS 的实例路径覆盖在相应实例生效。同一源码工作区使用不同编译文件列表时，也会比较实际生成范围。

编译单元级导入可在该单元内跨源文件解析。用 `sourceCompiler` 和 `referenceSourceCompiler` 记录两侧所用编译器，或用显式编译单元描述各组文件。模块、包和接口内部的导入沿用各自的作用域。

由布尔采样组成的单时钟序列也可比较 `or`、`and` 和 `intersect` 组合。交换同一运算符的两个分支可归到同一组，各运算符保留自己的匹配语义。

串接中的括号分支会保留所在的采样位置。重复项还会分别核对连续重复 `[*]`、非连续重复 `[=]` 和转到第 N 次命中的重复 `[->]`。同一改动区间中的相邻断言按完整声明独立匹配。

显式时钟下，`$past`、`$rose`、`$fell`、`$stable`、`$changed` 和 `$sampled` 的简单信号调用可参与布尔改写归组。工具按函数、信号、拍数、门控和指定的采样事件检查调用。`$past(signal)` 与 `$past(signal, 1)` 对应。

采样参数可使用层次信号、常量选位和布尔表达式。归组保留被采样表达式的运算结构，并按四态真值比较采样门控。

编译文件列表可用时，断言归组也可按 `line` 指令把日志的逻辑位置对应到实际源码。失败详情保留原始诊断，打开源码时使用唯一匹配的物理文件和行号。

跨行宏调用中的逻辑续行会映射到对应的物理续行，归组仍按整个调用生成的断言内容核对。

模块跨文件移动且未命名生成块重新编号时，工具用两侧源码中唯一的生成块声明核对断言位置。归组保留父实例路径和数组下标，失败详情保留模拟器报告的 `genblkN` 编号。

回归运行的 `events` 可以直接指向 Verilator 的原始日志。带时间单位的断言失败会保留物理时间。日志只打印数字时，通过该运行的 `scale` 声明数字所用的单位。宏调用首行和参数续行可归到同一已核验的声明，打开源码时仍使用模拟器报告的行。

导入 DVsim 的 VCS 运行时，工具可从与运行记录指向同一可执行文件的 `build.log` 提取 `sourceWorkingDirectory`。这也适用于只保留日志的历史运行。编译日志或现存可执行文件比运行日志更新时，请从该次构建的归档确认路径，再显式配置工作目录。重跑发布的清单会保留已记录的工作目录。

重建按编译记录中的顺序使用顶层 `-f`、`-F` 和直接传入的 HDL 源文件。暂存时，顶层 `-f` 和命令行输入路径从原编译目录解析，`-F` 从对应列表所在目录解析，嵌套 `-f` 继承上一级基准。重建后可用 `sources.f` 追踪这些源文件和列表，保留命令行的 include、库和预处理设置。源码、include、库和嵌套列表中的 `$VAR` 与 `${VAR}` 使用重建环境展开，配方 `rerun.build.env` 优先于当前进程环境。VCS 从隔离目录里的 FuseSoC `src` 副本编译，外部源文件需要在重建时可访问。

VCS 重建会解析 `-load` 的共享库路径和 `-cm_hier` 的覆盖率配置路径。重建与重跑显式指定的 `-cm_dir` 指向隔离构建的 `build/simv.vdb`，供 URG 等工具读取。VPI 回调遵循原编译参数的位置和 VCS 行为。

DVsim 复用带覆盖率的 VCS 可执行文件时，重跑会把可用的编译模型复制到本次的 `simv.vdb`，排除历史测试记录，并将 VCS 运行时的 `-cm_dir` 指向这份数据库。重跑报告在 `coverage` 下给出数据库路径和模型复制状态。覆盖率采样项目仍取决于原运行参数。

为候选运行配置 `comparison` 后，在失败记录的操作菜单选择 **Trace failure across both runs**。比较工程的两侧路径需分别指向清单中的 reference 和该候选运行。报告以候选运行原始时间为准，断言取 attempt 结束时间。原生记录使用自身时标，普通日志和结构化 tick 使用清单中的 `scale`。在失败时刻及之前，优先从记录列出的信号选择候选侧最早的差异，其次选择比较范围内候选侧最早的差异。已记录的取样时间作为判断依据。比较表保留触发区间，并额外显示与区间锚点不同的取样时间。报告展示两侧值、上游扇入证据、采样覆盖和截断信息。MCP 的 `wave_regression_triage` 省略 `failure` 时列出分组，传入 `failure.run` 和 `failure.record` 时返回该条失败的追踪报告。

报告中的 `designChanges` 用 Git 比较两侧源码，并把变更区间与实际进入追踪的赋值、条件和未采样操作数的直接驱动关联起来。归档工程可在清单顶层填写 `referenceSourceRoot`，在候选运行填写 `sourceRoot`。工具按根目录相对路径配对文件，缺省使用工程所在的 Git 工作树或工程目录。**Open traced RTL changes** 可直接在 VS Code 打开配对文件的差异。报告保留源与仿真构建的匹配状态，以及仅有静态依赖的证据。

`comparison` 也可指向 Verdi 的 `.ncr` 或 `.nce`。工具核对文件中的两份波形与清单中绑定的运行。追踪 `.nce` 需要原始 `.ncr`。组合触发差异通过原规则的原生重放核对，再使用唯一匹配的 Workbench 取样记录确定实际时刻。候选侧时间依据显示在 `candidateEvidenceSource`。无法核验的组合触发取样计入 `unresolvedNativeSamples`，供诊断报告显示覆盖缺口。

带宽度的触发窗口可保留两侧开始观察到差异的实际时刻，并分别按各自的录波时间显示。原生报告用完整位范围表示未切片总线时，Workbench 根据波形声明核验信号对应关系。

时移后的周期条件比较如果报告了锚点之后的值，失败诊断会检查相应波形。波形的下一次变化出现在选区之外且与报告值相符时，`coverage.nativeOutOfWindowValues` 显示锚点值、选区边界和实际变化时刻。直接追踪该差异会在对应一侧显示证据缺口。

独立重放在已对齐的等周期规则中保留这类差异。带有同刻顺序的录波仍按顺序比较有效窗口内的变化，选区外的提前取值记录其槽末值。比较表和导出显示报告锚点及取值实际记录的时间。回归诊断继续用已核验的取样定位故障。

零周期组合触发可以跨多个选区提供上游排名。Workbench 重放同一规则，以信号对声明所在的比较组为准，核对值差异、稳定性和条件耗尽记录后才使用计算出的分母。通过核验时，`waveformRanking.verifiedBy` 为 `nativeComparisonReplay`，`coverage` 记录比较窗口、参考侧起点和候选侧截止时间。无法唯一核验的信号对，以及同时含有效点样本和持续时间的信号对，显示在 `unranked` 中。

带宽度的原生组合触发，在相关选区都有实际比较时段记录时，按 `durationFs` 排名。分母取候选侧失败时刻之前实际参与比较的时长，时移按两侧的录波时间换算。原生差异的锚点和值逐条核对，区间终点按该时刻以前的实际比较窗口核验。

单条失败追踪和失败组报告都会在 `waveformRanking` 中按波形差异比例排列已有传播证据的上游信号。时间对齐使用比较起点到失败时刻之间的差异持续时间，并受当前窗口限制。条件门控使用两侧同时使能的时段。时钟或周期触发与条件同时启用时，可测量的比较窗口以实际参与比较的持续时间计分。零周期条件规则按实际配对的取样点计分，带宽度的窗口按比较持续时间计分。排序保留上游比较的信号对顺序，并报告触发耗尽的位置。同 tick 有序变化差异单独统计，用于差异比例相同时的排序。按拍对齐和单独配置的时钟触发使用到选中差异为止的有效配对采样。模拟信号使用配置的采样网格、插值和容差，带条件时只计两侧同时使能的网格点。报告逐信号保留分母、缺样及稳定性检查未通过的样本数。仍缺少测量证据的触发组合及历史截断会在报告中标明。

失败组内的 **Summarize shared RTL changes** 对每个运行追踪最早可定位时间的失败。如果该运行的记录均无时间，报告保留对应的证据缺口。MCP 可以用 `group` 传入分组报告的键，默认处理前 8 个运行，可通过 `maxRuns` 处理最多 32 个，报告会列出其余运行。候选运行可用 `reference` 和 `referenceSourceRoot` 指定同种子的基准工程与源码根目录。来自相同文件与基准位置且补丁内容相同的变更按支持运行数和种子数排序。可在清单顶层或候选运行填写 `dutScope` 以标注证据中的赋值实例与 DUT 的位置关系。

配置 `dutScope` 后，失败追踪报告中的 `dutBoundary` 会读取两个 elaboration 的端口方向，并从追踪窗口起点比较到选中的差异。若基准侧 DUT 实例不同，可设置 `referenceDutScope`。比较工程的信号配对可指定改名端口或 packed 切片，例如把基准侧 `data_i[3:2]` 和 `data_i[1:0]` 分别配到候选侧的 `upper_i` 和 `lower_i`。其余端口按相对名称和方向自动配对。报告列出端口首差异、匹配的时序扇入和未覆盖的位段。覆盖判断限定在报告窗口和比较规则内。`wave_trace_divergence` 也可直接传入两侧实例路径。

比较端点也可写成 `bus{3,0,2,1}`。花括号里的 HDL 位号按从左到右排列，两侧在相同列表位置比较。重复或越界位号会在报告中标明。同一端口的多个配对可覆盖不同位，重叠和缺少位都会影响边界覆盖。对于以位列表为起点的双运行追踪，每侧最多展开 32 位。遇到同 tick 差异时，报告按原始波形换算到各位自己的变化序号。`projectedTransitions` 中的序号 0 表示该位沿用进入时槽前的值。缺少历史时，报告保留顺序覆盖缺口。

多维 packed 端点可写成 `bus@[1:0][0:3]{(1,0),(0,3)}`。在 `@` 后按 HDL 声明填写维度，随后列出要比较的坐标。另一侧可填写相同长度的坐标列表或一维位列表，例如 `flat_bus{7,0}`。比较按位置展开为独立的单比特配对，因此波形既可来自展平向量，也可来自按维度拆开的 FSDB 记录。已记录的 unpacked 元素可以作为端点的前缀，例如 `words[1][2]@[1:0][0:3]{(1,0)}`。

单次仿真工程绑定了 VCS KDB 或 Verilator JSON 设计树时，可写成 `bus@{(1,0),(0,3)}` 以自动读取两侧各自的 packed 声明。报告展示解析出的维度。设计库缺少相应声明时，保留该端点的维度缺口，可在比较工程中显式填写该端点的维度。

DUT 边界报告的 `coordinateCoverage` 按端口和运行列出多维映射的 `coveredBits`、`totalBits` 与 `missingOffsets`。缺失偏移用闭区间表示，以所有 packed 维度的右端坐标为偏移 0。拆开的 FSDB 记录和展平的 VCD 向量都使用 HDL 坐标计算覆盖。重复配对列入 `mappingIssues`，缺少坐标列入 `unmatched`。

双运行时序追踪可以将输出差异关联到多维 packed 扇入的常量坐标。路径中的坐标使用比较工程语法，例如 `data_i@[1:0][0:3]{(1,0)}`。单次追踪的 `waveformBindings` 保留实际波形信号名，`waveformCoordinates` 提供对应的 HDL 坐标。多个 FSDB 片段在同一 tick 变化时，各片段保留自己的事件序列，整向量的中间顺序标为未知。

离线驱动、负载和时序追踪也可直接从一个坐标开始，例如 `tb.dut.data_i@{(1,0)}`。绑定的设计库提供维度，波形中的拆分位或展平位也可作为入口。两种转储使用同一个 HDL 坐标和逻辑位号筛选驱动与负载。

部分转储时，单次时序追踪在 `packedWaveformCoverage` 中报告已捕获位数、总位数和缺失偏移区间。实际参与传播的缺失位会出现在时序图的缺口中。双运行的 `coordinateCoverage` 保留可用映射的覆盖数，并在 `unavailableCoordinates` 中列出比较工程请求但波形中缺失的坐标。

参数化 packed 声明中的常量坐标按实例解析。绑定 VCS KDB 或 Verilator JSON 后，驱动和扇入追踪采用该实例 elaboration 后的维度。例如 `logic [1:0][0:COLS-1] lanes` 的 `lanes[1][0]` 在 `COLS=3` 时对应逻辑位 5，在 `COLS=5` 时对应逻辑位 9。

对 `lanes[row][col]` 这样的动态读取，离线时序追踪使用采样点可判定的下标值，保留选中的 HDL 坐标及下标信号的依赖边。读取 `lanes[row]` 时，可从结果的某一位追到选中行内的对应位。四态仿真中，能确认的越界或 X/Z 下标按未知值处理。

当下标在赋值求值的同一 tick 内变化时，匹配的 VCS 执行记录可以提供求值时的操作数。对支持的直接读取形式，使用 `wave_execution_map` 的 `captureOperands` 生成采集点，并将封存的记录作为 `executionLog` 传给追踪。只有波形且无法确定取样顺序时，报告记录下标顺序的证据缺口。

对于 `lanes[row][col] <= data_i` 或 `lane_bank[row] <= payload`，写入候选报告中的 `targetIndex.targetRange` 给出采样下标对应的逻辑位范围。报告保留下标信号的依赖边，并区分写入其他位、已知下标越界和下标无法判定。

对使用简单局部下标的多维 VCS 非阻塞写入，执行探针在求值时保存各下标，并把提交与当时选中的逻辑位范围关联。回放可从波形中选中对应位，查看求值时的下标和提交序号。

配置候选运行的 `rerun` 后，可在可信工作区的失败记录菜单选择 **Rerun and collect evidence**，也可调用 MCP 的 `wave_regression_rerun` 并传入清单路径 `path` 和运行名 `run`。配方的 `run` 和可选的 `build` 均接受 `program`、`args` 和 `env`。命令在本次新建的产物目录运行。程序、参数和环境值支持 `${seed}`、`${output}` 和 `${manifestRoot}`，仿真器的种子选项由命令参数指定。配方用 `waveform` 指定本次产出的波形文件，`events` 可指向原生或结构化记录，默认使用 `run.log`。可选的 `project` 指向本次构建产出的波形工程，用于绑定新的 KDB 或 Verilator 设计库。省略时沿用候选工程的设计绑定。

**Triage Regression Failures** 先扫描输入并显示各组计数，选中一组后按时间和原始记录号建立索引。组内每页读取 100 条失败明细。使用 **Next page**、**Previous page**、**Last page** 或 **Find failure by record number…**。多次运行中的重复记录号可用 `run:record` 指定。MCP 的 `wave_regression_triage` 可传 `page` 获取分组摘要，并用 `page.group` 读取该组的失败。继续读取时把返回的 `nextOffset` 传给 `page.offset`。文本日志记录号对应原始行号，FSDB 断言记录号在原生分页间连续。证据文件变化后需重新打开分组。

常规文本日志的分组索引记录文件偏移，翻页和按记录号查找可直接读取相应行附近的 VCS 诊断。含断言采样记录的日志仍需完整读取，以保留同一时刻多个断言尝试的采样关联。VPI 断言录制按顺序读取，以校验头部和时标。

每次执行在清单旁的 `reruns` 下建独立目录，保留退出状态、构建日志和仿真日志。完成收集时还会生成新的回归清单、波形工程和已配置的比较工程。仿真退出码与验证事件均保留，便于重现带断言失败的运行。

在失败组内选择 **Rerun a representative of this group** 可按组重跑。MCP 的 `wave_regression_rerun` 也接受 `group` 指定一个分组键，或传入 `allGroups: true` 处理清单中的全部失败组。代表用例按清单顺序从已配置重跑的运行中选择，并优先复用前面已经选定的运行。一次执行的产物可用于多组核对。批次清单汇总成功收集的运行，批次报告逐组记录复现次数及缺少配方或证据的情况。MCP 批次可用 `checkpoints: true`，在配置了 VCS 提前量的用例中使用所选组最早的可定位失败生成检查点。

使用现有的 RDA Debug Facilitator 脚本时，在候选项的 `events` 指定原仿真日志，并将重跑配方写为 `rerun.rda`。

```json
{
  "rda": {
    "buildScript": "./rebuild.sh",
    "rerunScript": "./rerun.sh",
    "compileOptions": "-kdb",
    "runOptions": ""
  }
}
```

脚本路径相对于回归清单。Workbench 将 `compileOptions` 和 `runOptions` 分别传入 `SNPS_RCA_COMP_OPT` 和 `SNPS_RCA_RUN_OPT`。可用 `bucketList` 指定已有分组文件，否则每次执行生成一份，每行一个原日志路径。重建脚本收到分组文件，返回 `SUCCESS` 和新仿真可执行文件，或用 `NO_SIMV` 与 `EMPTY_PATH` 将编译交给重跑脚本。重跑脚本收到分组文件、候选原日志和重建结果，以标准输出的末三行报告工作目录、日志和 FSDB。Workbench 保留脚本的输出和诊断，并用返回的产物生成波形工程。

回归清单的 `vcsDebug` 可指定与失败对应的 `program`、可选的 `cwd`、`plusargs` 与 `reverse`。在失败记录菜单选 **Open VCS constraint solver** 或 **Debug VCS null object access**。MCP 可调用 `wave_vcs_ucli` 的 `openFailure`，传入清单 `path`、运行名 `run` 和记录号 `record`。约束入口使用日志里的 `randomize` 调用序号，空对象入口使用源码行及可用的原仿真结束时刻。打开后可在 **VCS Native Debug** 继续检查。反向执行需要支持该模式的 VCS 构建和运行许可。

SVA 失败也可用 **Debug VCS assertion failure** 在原生断言失败断点停住。**Rerun and analyze assertion attempt** 使用本次重跑产生的 FSDB 按断言路径和起止时刻匹配失败尝试。MCP 可使用 `wave_regression_rerun` 的 `assertionRecord`。对于可使用 FSDB 转储命令的直接 VCS 配方，设置 `rerun.vcsSvaScope` 可以自动转储指定层级的波形和断言。匹配结果和转储覆盖写入重跑报告。VS Code 使用唯一匹配的失败时刻定位波形游标。读取原生尝试需要支持该查询的 Verdi SDK 后端。

VCS 的 `Offending` 诊断随对应尝试保留。唯一匹配后，重跑报告显示单个信号、位选和受支持的复合表达式在失败 tick 前与该 tick 稳定后的四态波形值。逻辑、比较和算术等操作可逐项查看，子表达式保留在父表达式中实际使用的位宽。桌面同时加入相关操作数。简单的信号下标按无符号解释，报告保留其原始位值和解释方式。超出支持范围的表达式保留原文。两组值来自 FSDB 波形。

在断言的失败 action 中调用示例宏 `WW_SVA_SAMPLE`，可随仿真日志记录指定信号的 `$sampled` 值。宏参数包含断言与信号的完整路径、信号表达式、失败 tick 和每 tick 的飞秒数。若同一断言可能在同一时刻结束多个尝试，且 action 可取得各自的起始 tick，使用 `WW_SVA_SAMPLE_STARTED`。重跑报告在唯一匹配 FSDB 尝试后显示原生采样操作数及其四态求值，并保留 tick 前和稳定后的观测值。缺少采样操作数时，仅展示可由已记录操作数确定的结果。 [SystemVerilog 示例宏](examples/wave-workbench-sva.svh)

VS Code 会把多周期失败尝试的开始时刻标为 **Assertion start**，并把 A 游标放在结束时刻。可在重跑配置中设置 `assertionClock`，其中 `signal` 为时钟的完整波形路径，`edge` 为 `rising` 或 `falling`。报告显示尝试范围内的波形时钟边沿，以及每个观察点的失败表达式值。它还会报告未知时钟跳变、未落在已确认边沿的边界和截断。同 tick 多个边沿共享一组波形观察值。

失败 action 也可使用 `WW_SVA_SAMPLED_EXPRESSION` 记录 `$past`、`$rose`、`$fell`、`$stable`、`$changed` 和 `$sampled` 调用的模拟器返回值。提供完整调用文本、在同一采样上下文求得的结果和结果的符号属性。用带 `_STARTED` 的宏可附加尝试起始 tick。重跑报告按调用文本匹配采样结果，计算包含这些调用的失败表达式，并保留可取得的原始采样位值。依赖这些调用的波形求值仅在可由其他波形操作数确定结果时显示。 [SystemVerilog 示例宏](examples/wave-workbench-sva.svh)

在命名 sequence 的 match item 中调用 `WW_SVA_STAGE`，可把经过的阶段写入重跑报告。先在属性的局部变量中保存尝试的起始 tick，并将它传给命名 sequence。宏参数依次为断言完整路径、sequence 名、阶段名、尝试起始 tick、阶段 tick、每 tick 的飞秒数。报告按 FSDB 的断言路径和起点绑定唯一尝试，保留阶段名称、物理时刻和日志行号。同起点有多条尝试、记录落在尝试区间外或日志读入不完整时，报告给出相应状态。阶段记录来自显式 match item，属性的通过或失败仍以 FSDB 为准。 [SystemVerilog 示例宏](examples/wave-workbench-sva.svh)

在 VCS 重跑配方中设置 `verdiAssertionAnalyzer: true`，可在唯一匹配的失败尝试上批量运行原生 Verdi Assertion Analyzer。需要对应仿真可执行文件的 VCS KDB 和支持导出命令的 Verdi 安装。Workbench 从 `VERDI_HOME`、`NOVAS_HOME` 或 `PATH` 查找 Verdi。重跑报告中的 `verdiAssertionAnalysis.annotations` 指向展开过的属性及 sequence 注释文本，`scaleFs` 指明每 tick 的飞秒数。分析脚本、Verdi 日志及原始输出一同保留。若 Verdi 无法运行、多个结果共用同一区间或输出与尝试身份不符，报告保留原有失败证据及单独的 Analyzer 状态。

在重跑的 `result.json` 顶部点击 **Inspect assertion operations**，或从命令面板执行 **Wave Workbench: Inspect Assertion Operations…**。选择一条注释即可按原生时间定位波形。绑定到唯一 FSDB 信号时，Workbench 会在波形中选中该信号，并在旁边打开 KDB 定位的 RTL 声明。单 tick 尝试的无时间戳条目使用该尝试时刻，多 tick 尝试的无时间戳条目保留当前游标。无法绑定到转储信号的条目打开原生注释文本的对应行。

断言重跑按原生断言路径和物理起始时刻查询 FSDB，再比较候选的结束时刻。回放日志只保留同路径、同结束时刻的诊断候选，所以同一时刻结束的多个尝试仍可用于判断采样记录是否有歧义。报告中的 `assertionEvidence.coverage.assertionQuery` 记录后端实际执行的查询范围。

启动断言重跑时，Workbench 直接从选中的运行读取原始记录。文本日志保留该行附带的 VCS `Offending` 诊断。FSDB 后端返回所读页的原始偏移，Workbench 校验偏移后再采用结果。未提供偏移确认的后端沿用分页定位。

VCS 配方可以增加 `vcsCheckpointLeadFs`，用正整数的字符串指定在失败前多少飞秒保存状态。用 **Rerun and save a VCS checkpoint** 或 MCP 的 `checkpointRecord` 指定失败记录。重跑在可表示的实际时刻调用 VCS UCLI 保存状态，随后继续收集完整波形。恢复需要保留该尝试中的状态文件及其附属文件，并使用同一 VCS 可执行文件。启动参数均为 plusargs 且沿用进程环境时，结果提供可用于 VS Code `launch.json` 的 `debugConfiguration`。该配置启动独立进程并停在已保存时刻，恢复目录单独接收仿真输出。此恢复使用 VCS 正向调试，暂停前的反向历史及外部 DPI、文件与进程状态取决于仿真器能力。

含断言的 FSDB 可在 **Verification Timeline** 或 `wave_events` 直接打开，需要配置包含 Verdi SDK 的后端。Verdi `assertEval` 生成的结果 FSDB 也支持读取。列表保留每个 attempt 的原始开始和结束时间、FSDB 状态，以及按当前波形精度换算的游标位置。遇到无法精确对齐的时刻时保留原始值。回归清单的 `events` 可引用同样的 FSDB。

VCS 也可以通过 [VPI 断言记录器](native/vpi_assertions.c) 输出 `assertions.jsonl`。编译共享库时包含 `$VCS_HOME/include`，在 VCS 编译参数中加入 `+vpi -assert enable_diag -load /path/wave_sva.so:wave_workbench_register_assertions /path/wave_sva.so`。运行时传入 `+wave_sva=assertions.jsonl`，可用 `+wave_sva_scope=tb.dut` 限定作用域。使用新的记录文件名。记录携带全局时标、开始和结束 tick、原生回调结果、可用的源码位置及回调覆盖。VCS T-2022.06-SP2 支持这里使用的开始、成功及失败回调，本机版本拒绝空真和禁用求值的专用回调。

后台查询可在 `wave_decoder_query` 传入 `verificationPath`、`verificationFields` 和可选的 `verificationToleranceTicks`。VCS 的复现例 `test/fixtures/trace/vcs_uvm_transactions_tb.sv` 生成 `transactions.vcd` 和 `verification.jsonl`，可用 `WAVE_TEST_VCS_UVM_TRANSACTIONS` 指向仿真工作目录运行验收。

含事务流的 FSDB 也可用 **Verification Timeline** 打开。选择事务后可查看原始属性、跳到开始或结束时刻，也可沿父子或前后继关系转到另一条事务。**Link Verification Records to Protocol Transactions** 接受该 FSDB，通过指定属性和时间与 AXI 或 TileLink 波形匹配。MCP 用 `wave_events` 的 `kind: "transaction"` 只读事务。结果保留原生事务 ID、流名、属性格式和关系两端。超过查询上限时，已读事务的关系仍可指向未加载的端点。精确可转换的二进制属性可作为数字与解码字段匹配，宽位向量同时保留原始位串。

**Browse FSDB Transactions in the Waveform Window** 可从当前波形窗口选择一个事务流或所有流。MCP 可在 `wave_events` 用 `streamsOnly: true` 获取流名，再传入完整的 `stream` 以及 `start`、`end`。两端是十进制 tick 字符串，提供 `scale` 时按该精度解释，否则使用 FSDB 精度。窗口包含起点，排除终点，返回与窗口相交的事务和发生在窗口内的零时长记录。未结束的事务保留开放结尾。跨窗或跨流的关系端点仍可出现在结果中。

## 波形测量

选中信号行后，从顶部「测量」菜单或面板里的「＋ 添加测量」添加项目。多选通道时，同一项单通道测量会为每条匹配的通道添加一张卡片。每张卡片顶部显示已绑定通道。点击通道名，按信号名或完整路径搜索并更换。每张卡片可以单独移除。

通过面板的「测量显示方式」选择底部停靠或浮动。底部停靠会为结果留出空间。浮动面板覆盖在波形上，可以拖动左上角手柄移动。切换显示方式会保留测量列表和区间。

各项测量随所选区间更新。自动区间优先使用 A/B 游标，其次使用当前视窗。也可以指定当前视窗或全波形。A/B 读数始终跟随游标。

「脉宽、周期、频率和占空比」支持模拟信号、单比特数字信号和总线位。模拟边沿在测量区间最小值与最大值的中间电平判定。长区间按批读取原始采样，A/B 读数直接读取两个游标位置。

双通道测量初始按列表从上到下取源、目标。两路可分别换绑，选中另一侧当前使用的通道会交换两路。建立／保持时间把源作为数据、目标作为时钟，分别报告各时钟极性在区间内可测得的最小间隔。模拟延时也使用中间电平，边沿时间通过采样间线性插值获得。幅值统计按时间加权，普通实数按零阶保持，PSFXL 和线性派生波形按分段线性插值计算。DC 面积以零为基线，AC 面积以区间均值为基线。

## 紧凑工具栏

波形上方默认显示一排导航菜单和一排游标工具栏。重复的插件标题和文件名已移入「文件」菜单，文件名仍显示在 VS Code 编辑器标签中。

「文件」包含打开波形、Tcl 脚本和命令；「分组」包含新建、移入/移出、改名和整体折叠；「信号」包含重命名、移动、拼接/逻辑、Bus 和事件报告；「源码」包含接入 KDB、声明/实例/模块定义。进制、查找和过滤保留在主工具栏。

分组名称、信号别名和虚拟信号编辑改为浮动面板，打开时不改变波形高度，Escape/取消或点击外部关闭。菜单也可通过 Escape/点击外部关闭。折叠的 Tcl 控制台收纳在底部状态栏右侧，展开后仍可输入指令。

## 时间和幅值游标

在「游标」工具栏可以输入 A/B 时间，或按「A↔B」缩放到两者之间。也可以单击波形设置 A，按住 Shift 单击设置 B。

在波形列表选中实数信号，再按「幅值」。拖动该行右侧的 Y1/Y2 手柄，或在幅值工具栏直接输入数值。ΔY 显示两者的绝对差，有信号单位时一并显示。波形缩放时保留游标数值，超出当前纵轴的游标以箭头标记。选中另一条实数信号后，按「使用选中通道」切换测量源。

## 波形悬停查看

将鼠标放在波形的某一行、某个时间位置，浮层显示完整信号路径、显示名称、位宽、鼠标所在时间、与 A 的时间差、当前进制值以及 Hex/Binary/Unsigned/Signed 值。位行使用对应位投影，虚拟信号使用 Rust 计算结果。A/B 游标与左侧 Value @ A 不会被悬停改变。

优先使用可见窗口已读数据，不增加查询；截断/未读取区域在鼠标停留约 180ms 后只查询该时刻，最多一个查询在途，保留 128 个点值缓存。单时刻查询仍被截断时显示无法确认，不把最后已读值外推成真实值。超长数值每种表示最多显示 1024 字符并注明截断。

移动到其他行/时刻时更新，离开、滚动、拖动、点击、失焦或 Escape 时收起；过期回复不会把提示重新打开。悬停辅助线和行高亮只作参考，不改变已保存状态。

## 命名时间标记

在波形中点击定位 A，按 `M`，或选择「标记 → 在 A 处添加标记」。输入名称、时间和颜色即可保存；时间使用当前显示单位，支持逗号/下划线数字分隔。UI 标记不改变 A/B 游标。

标记显示为顶部标签、定位点和贯穿波形的虚线。点击标签将 A 跳到该时刻，双击/右键编辑，拖动标签调整时间。「标记 → 管理时间标记」提供时间排序列表、跳转/编辑/删除，以及上一个/下一个标记和整体显示/隐藏。同一时刻或相距不足 20px 的标签合并显示 +N，提示和列表保留全部名称/时间。

标记带只在当前时间窗口有可见命名标记时出现，增加 24px；隐藏后收回。编辑和管理均为浮层。最多 2000 个命名标记，名称唯一；A/B 保留为游标名。时间超过 dump 或不能表示为整数 tick 时拒绝保存。

既有 `wvSetMarker -name fdiv_accept -keepViewRange 3707211701` 可继续使用，时间按 Tcl 当前单位解释。同名 Tcl 标记更新已有位置；传统 Tcl 的 B 游标行为保留，UI 新建标记独立于 B。

标记随视图保存；名称、时间、颜色和显示状态可通过 wvSaveSignal/wvRestoreSignal 保存恢复。带自定义颜色或隐藏状态时使用 Wave Workbench 自有 waveRestoreView 扩展，原生 Verdi 不支持此扩展。

## 实例 → RTL → 波形

1. 打开 FSDB 并接入匹配 KDB。默认使用上下两个原生 VS Code 编辑器分组：上方 RTL（60%）、下方波形（40%）。侧边栏「上方代码 / 下方波形」按钮可恢复布局，分隔线可拖动调整。
2. 左侧 VS Code 活动栏进入 Wave Workbench，侧边栏的 Hierarchy/Instance 树显示层级和 Module 两列。点击箭头展开/折叠，点击实例名打开该实例的真实 RTL 源码；树采用虚拟渲染。
3. 侧边栏树下方的 Signals 区域同步显示该实例**已 dump 的直属信号**，按页读取并虚拟滚动。双击信号，或选择后点「添加选中」。
4. 在原生 VS Code RTL 编辑器中，将光标放在信号上或选中信号名称，右键 `Add Selected RTL Signals to Wave`、点击编辑器顶部 `+`，或按 `Ctrl+Alt+Enter` / `Cmd+Alt+Enter`，加入目标波形。
5. 从 KDB 打开的 RTL 优先匹配这个实例的信号；直接打开文件或存在歧义时仍需选择实例。支持选中数组元素文本，尚不提供任意 RTL 表达式求值。

源码由 VS Code/Vide 编辑器承载，源码固定打开在上方组，波形保留在下方组；侧边栏可见时，波形内部的重复层级栏隐藏。这里没有在网页内复制一个 RTL 编辑器，也未复刻 Verdi 的整个窗口管理系统。

无 KDB 时，波形窗口中的 FSDB 层次预览也能选择模块、查看其 dump 信号。KDB 侧边栏只展示 SDK 返回的真实实例，不从波形名称猜测 elaboration。

## 选中代码批量添加波形

在 RTL 中选择多行代码（支持多选区），点编辑器顶部 `+`、右键 `Wave Workbench: Add Selected RTL Signals to Wave`，或按 `Ctrl+Alt+Enter`（macOS 为 `Cmd+Alt+Enter`）。无需选区时，仍支持光标所在单个信号。

轻量提取器过滤注释、字符串、数值字面量、语言关键字、函数/实例调用名和 named-port 标签，从选区提取信号引用，再一次交给 Rust 匹配当前实例。重复引用/重复添加去重，结果整批送到波形；保持当前时间窗口，并滚动显示新增行。

优先使用 KDB 源码对应实例；没有实例上下文时整批选择一个 dump 实例，不会逐个弹窗。匹配不到的名称（包含未 dump 对象、类型、函数内局部变量等）和歧义项会跳过，通知显示计数，完整名单在 Output → Wave Workbench。结果截断时不添加不完整候选，要求先选定实例。

支持相对子层级引用、静态单个位下标。动态下标提取整个源 Bus 和下标表达式中的标识符；packed part-select 目前添加整条 Bus。跨多个 module/interface 的选择需分批，宏展开/完整预处理和语义表达式求值不在轻量提取器范围内。每批最多 10000 个标识符、单选区最多 2 MiB，仍受会话 100000 个信号上限约束。

## 手动切换 RTL 自动定位

在上方手动打开/切换 Verilog 或 SystemVerilog 文件时，侧边栏自动展开并滚动到对应 KDB 实例，更新直属信号列表，保持源码编辑焦点。一个文件包含多个 module 时，跟随光标所在声明。当前未编译进 KDB 的模块不会跳转。

匹配先依据声明名查 KDB，再验证源码真实路径或与构建快照的磁盘内容一致；可使用现有 sourcePathMappings。相同文件名但内容不同不会直接匹配。存在多个实例时优先使用此前选择和当前层级最近的实例；仍有歧义时显示实例选择框，并记住结果。快速切换文件会丢弃旧查询结果。

反向层级索引在首次使用时建立，随后按会话缓存，避免每次切换都遍历和加载全部源码。识别声明的轻量文本扫描支持普通 module/interface/program；宏生成的声明名与复杂预处理场景仍需从 KDB 树定位。

## 实例对象与图标

主树展示 elaboration 后的模块/program 实例和包含这些实例的 generate 层级。显示名称与 Module 定义类型是两列，按名称自然排序；源码文件通过点击实例定位。默认隐藏接口、package、过程块及没有模块的 generate，勾选「显示接口 / 其他作用域」可检查完整作用域。接口的 Module 列使用其真实接口定义类型，修复此前错误显示父模块 `tb` 的问题。

模块、接口、generate、package、函数/任务和其他作用域使用不同的细线 SVG 图标；统一 16px 尺寸、1.5px 描边，颜色跟随 VS Code 主题。

层级列表只查询名称、类型与定义名，不提前读取源码文件/行号；源位置在点击时查询。层级/源位置缓存按当前 KDB 会话隔离，最多各 512 项，重复展开复用已有结果。

## 波形分组

波形上方始终显示分组工具栏。先 Ctrl/Shift 多选信号，再点「＋ 分组」输入名称并确认；没有信号时可创建空组。目标组下拉框控制后续新增信号的归属，「选中移入」「移出分组」用于移动已有信号。

点击组标题折叠/展开，或用「展开全部 / 折叠全部」。双击标题或工具栏「重命名」修改名称。可把波形中的信号行拖到组标题；右键组标题可移除组并保留信号。相同组的信号集中显示，组标题只出现一次。

空组、组顺序和折叠状态会随 VS Code 当前波形视图保存。现有 Tcl 导出保留信号的分组归属，尚不导出空组和折叠状态。

## Bus 位操作

选择数字总线后，工具栏「展开 Bus」或行前箭头按位展开，「收回 Bus」隐藏子位。右键还可「拆分为独立位」和「同源位还原总线」；后者会把相同源 Bus 的所有位行合并回原 Bus。

支持末尾为一维 packed 范围的数字信号，例如 `[7:0]`、`[0:7]`、`[15:8]` 和负下标。数组元素的已有索引保留。多维 packed/结构体、模拟值尚不支持；任意来源拼接通过下述虚拟信号入口操作。

位行共享原 Bus 的 Rust 缓存/数据读取，Canvas、A 值、报告与跳变搜索采用相同位投影；跳变搜索过滤其他位变化造成的重复事件。源码定位保留原始父信号路径，复制位路径使用真实位下标。删除父 Bus 同时删除它的子位，移动到组时一起移动。

视图状态保存/恢复会校验原 Bus 位宽。`wvSaveSignal` 遇到位行时生成 `waveRestoreView` JSON 描述的 Tcl 扩展重放；该脚本只能在 Wave Workbench 中重放，受现有 1 MiB 脚本限制。普通无位行的配置继续使用传统 wvAddSignal 导出。

## 拼接与四态逻辑虚拟信号

Ctrl/Shift 选中输入行，点击「拼接 / 逻辑」，输入结果名并选择操作，然后创建。拼接顺序按列表从上到下，第一个输入放在高位。可选择原始信号、位行、或已有虚拟信号；最多 64 个输入。NOT 只接受一个输入。

AND/OR/XOR/NOT 是按位运算，较短输入按 unsigned 零扩展到最大输入位宽。AND 的 0、OR 的 1 具有控制作用；其余遇到 X/Z 的未知结果输出 X，NOT Z 为 X；拼接保留 X/Z。同一时刻各输入全部更新后再计算，结果只保留真正变化的事件。

结果在 Rust 中按窗口计算，原始及派生块共用 LRU 缓存；没有读取的截断尾部不会外推为已知结果。结果也可展开 Bus 位或作为下一次运算输入。当前限制 16 层依赖、4096 个虚拟定义、65536 位结果，并对单次输入和计算工作量设上限；达到事件截断会提示，工作量超限会要求缩小窗口。

虚拟信号没有单独的 RTL 声明，源码需从输入行定位。保存使用 Wave Workbench 的 waveRestoreView 扩展，包含完整依赖链，重开后会先注册依赖再恢复显示。原始输入的 ID/名称/层级需要匹配当前波形。尚无算术/比较/归约、signed 扩展、任意文本表达式或模拟运算。

## 查找、编辑与事件报告

波形工具栏提供查找、过滤、重命名、上下移动和事件报告，信号右键菜单提供复制路径、剪切/复制/粘贴、高亮、数值表示、游标定位等入口。Ctrl/Cmd+F 查找已添加信号，Ctrl/Cmd+Shift+F 过滤可见信号；输入框内保留文本编辑快捷键。

剪切/复制/粘贴缓冲当前波形中的信号描述，已有信号去重；尚不跨窗口。显示名称重命名不改变真实信号路径。事件报告只涵盖当前窗口，包含起点状态，每批按预算读取，总表最多 5000 条，截断会提示；表中文字可直接选取复制。

截图菜单逐项实现情况、限制和依赖顺序见 `FEATURES.md`。

## 波形操作

| 操作 | 行为 |
| --- | --- |
| 点击信号名 | 选择当前行 |
| Ctrl/⌘+点击 | 增选/取消该行 |
| Shift+点击 | 连续选择 |
| 右键信号 | 分组、删除所选、进制、KDB 源码定位及分组展开/折叠菜单 |
| 组标题 | 折叠/展开，隐藏信号不渲染、不读取事件；原信号仍在配置中 |
| 拖动已选行 | 将选中信号一起移到目标信号前 |
| 拖入 Signals/目录信号 | 添加到波形列表末尾 |
| Delete | 删除所选信号 |
| 进制下拉框 | 作用于所选信号 |
| A/B 输入框 | 直接输入精确时间，支持逗号/下划线数字分隔；使用当前窗口时间单位 |
| 单击波形 | 设置 A |
| Shift+单击波形 | 设置 B |
| 左键拖动时间范围 | 框选缩放 |
| A↔B 按钮 | 缩放到两个游标之间 |
| 中键/右键拖动 | 平移时间 |
| 右键单击波形 | 打开操作菜单 |

折叠组仍计入已添加信号总数，组标题是独立虚拟行，不会把信号索引错当成显示行索引。保存/恢复仍包含隐藏信号。

## 鼠标滚轮和侧键

- 普通滚轮：上下滚动信号列表，包括在 Canvas 上滚动，不改变时间缩放。
- Ctrl/⌘+滚轮：以鼠标位置为中心缩放时间。
- Shift+滚轮、横向滚轮/触控板横滑：平移时间。
- 波形区和侧边栏实例树内的鼠标后退/前进键：回到前一个/后一个选中的实例和 RTL。没有导航历史时不操作。

这些是当前插件定义并测试的交互映射，不宣称与所有版本 Verdi 的鼠标/快捷键配置完全一致。

值列独立查询 A 时刻的值，即使 A 在当前显示窗口之外也不会把可见窗口的最后值误当成 A 的值。只查询可见信号行，并丢弃过期游标请求的响应。

## 范围

现有 Tcl、主题、虚拟滚动和 Rust 缓存继续工作。Signals 面板是 FSDB 中已记录的信号，不等于 KDB 的所有声明；KDB 每级子项仍受现有 SDK 接口返回上限约束。driver/load 追踪、原理图、任意表达式虚拟信号、完整复合类型展开及 Verdi 全部菜单仍未实现。

## 在 VS Code 中调试在线 RTL

已经通过 Wave Workbench 启动在线仿真时，从命令面板运行 **Wave Workbench: Attach VS Code Debugger to Live RTL**。调试工具栏可暂停、继续和单步。「变量」显示当前采样的信号，「监视」和「调试控制台」可按完整层次路径查询值，也可用 `$tick` 查询时间。

也可在 `.vscode/launch.json` 中使用 **Wave Workbench RTL**，按 F5 启动已经构建好的在线仿真。

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "RTL: Launch Verilator",
      "type": "wave-workbench-live",
      "request": "launch",
      "program": "${workspaceFolder}/obj_dir/Vtestbench",
      "cwd": "${workspaceFolder}",
      "clock": "TOP.testbench.clk",
      "executionLog": "${workspaceFolder}/execution.jsonl",
      "stopOnEntry": true
    }
  ]
}
```

`clock` 指定单步目标的 1 bit 时钟，单步推进至下一上升沿，省略时推进一个仿真时间槽。Verilator 需要带在线采样接口的 harness，源码断点还需要匹配构建的 `executionLog`。VCS 使用带 Wave Workbench VPI 的 `simv`，在启动配置中填 `"backend": "vcs"`、`signals` 和需要源码断点的 `statementScopes`。VCS 在首次观察到目标行时确认断点。需要保存 VCS 记录时，可在 `recording` 中指定输出路径。

VCS 源码断点可在槽末采样上检查四态值。用 `tb.dut.q === 01x?` 比较，其中 `?` 匹配一位。用 `&&` 连接条件，`$instance == tb.dut` 限定到某个实例。命中计数支持 `N`、`>= N` 和 `% N`。Logpoint 输出可引用 `{$tick}`、`{$instance}` 或 `{tb.dut.q}`。函数断点支持 `$tick >= 3000`，使用原始仿真 tick。

### 从旧波形给下一次仿真设置断点

在曲线或时间尺上右键，选择 **在此处设置仿真断点**。也可以先放置 A 游标，再执行 **Set Simulation Breakpoint at Cursor A**。支持绝对时间、从启动或附加起算的延时，以及指定数字信号或总线位的变化。单比特可选上升沿和下降沿。绝对时间用红色虚线显示，**管理仿真断点**可启用、禁用或移除条目。

保存 `.waveproj`。在相应的 `launch.json` 配置中设置 `"breakpointProject": "${workspaceFolder}/failure.waveproj"`。启动时读取已保存的断点。使用 `"stopOnEntry": false` 可直接运行到第一个断点。仿真可用相同的 testbench、seed 和 plusargs 复现原波形。

重编带当前 VPI 的 VCS `simv` 可在对齐到时间精度的目标 tick 停在槽末，即使该时刻原本没有活动。VCS 启动会自动加入断点所需信号，初始 watch 使用有序四态变化回调。旧 VPI 或 Verilator harness 的时间断点在达到目标的首个已观察槽末停住。只有槽末采样的信号用连续采样值判断边沿。断点存放在 Wave Workbench 工程内。

如果 VCS 录制的源码位置使用相对路径，可在调试配置中用 `sourceDirectory` 指定编译时的源码路径基准。

暂停 VCS 后用 **Add Live Sampled Signal** 加采。该命令使用设计数据库里选中的实例，或接受完整路径。新增信号从当前槽末开始有值。用 **Save Live Simulation Evidence** 保存样本并关联同一运行的模拟器波形与执行记录。重开工程后可通过 **Show Simulation Evidence** 查起采时间并打开相应文件。

**VCS Native Debug** 启动独立 UCLI 会话，用于读取真实线程、调用栈、变量和执行语句步进。选择反向模式时，扩展用带 `-debug_access+reverse` 的构建启动 `-ucli2Proc`，然后检测模拟器是否接受 `config reversedebug on`。反向操作取决于构建选项和 VCS 运行许可。可以在 UVM phase 方法或 sequence body 设置 VCS 源码断点，使用 **Inspect a SystemVerilog object** 查看当前构建公开的对象字段。在 `randomize()` 调用处使用 **Step into constraint solver**，暂停后菜单可以读取 solver 的调用位置与统计。MCP 的 `wave_vcs_ucli` 也支持 VCS 原生检查点和状态文件，状态恢复试验覆盖同一种子、待执行 NBA 和已采样信号。DPI 进程状态及外部文件的重放需要由测试环境管理。

**Show Live UVM Phase States** 在 VCS 暂停时显示可读取的 phase 状态、实例 ID 和当前回调的 objection。可以筛选 Executing 状态，从列表选择一个实例设置一次性入口断点，也可以从 **Browse Recorded UVM History** 为下一次运行设置入口断点。若需要枚举全部已注册域，将 [UVM phase 枚举辅助包](examples/wave_workbench_uvm_phases.sv) 编译到 UVM 包之后，在启动测试的 initial 块里于 `run_test()` 前调用 `wave_workbench_uvm_phases::install()`。辅助包通过 UVM 1.2 的 phase 回调登记实际调度节点，Workbench 暂停时读取这些节点。用常规 `vcs-ucli` 启动原有构建时，可读取 common phase 句柄和当前 phase 上下文。

安装辅助包后，在线 phase 列表还显示可读取的 objection 总数。若使用 VCS 和 Verdi-aware FSDB 录制，在编译时加入 `+define+WAVE_WORKBENCH_UVM_OBJECTION_FSDB`，运行时启用 `+UVM_VERDI_TRACE=UVM_AWARE +UVM_PHASE_TRACE`。**Browse Recorded UVM History** 可从 phase 实例进入该实例的 objection 历史，也可从 objection 返回所属 phase。同名 phase 的历史依据录波中的实例 ID 关联。旧录波若只有按 phase 名称记录的 objection stream，历史菜单会标为共享流。

在历史列表选择 **Filter history by attribute**，再选已有字段和值。连续添加的条件同时生效。例如在 phase 历史筛选 `State=DONE`，或在 objection 历史同时筛选 `action=raised` 和 `target`。**Clear history filters** 恢复当前列表的全部已读取记录。选择 objection 后可从录制的调用栈打开源码。用 `+UVM_VERDI_TRACE=UVM_AWARE+COMPWAVE` 录制组件时，还可打开同一 FSDB 记录的源组件、类名和对象 ID。

历史筛选中的 `Time`、`Begin Time` 和 `End Time` 使用 FSDB 的精确物理时间。在可读取完整记录的实例 objection 流中，先将波形光标 A 放到关心的 tick，再选择 **Active objections at waveform cursor**。列表显示各源对象尚未释放的 raise 及剩余次数。传播记录保留在完整历史中。**Show all objection records** 可恢复完整历史。

辅助包会记录有未释放 objection 时的 phase 清理，也会记录能收到 `OBJTN_CLEAR` 报告的显式清零。历史中选择 `cleared` 可查看原因及调用栈。波形光标移到该 tick 后，活动列表清零，其他 phase 实例继续独立显示。

若 FSDB 同时记录了所属 phase 的历史，可用 **Verdi active objection rows at waveform cursor** 核对 Verdi 的活动行。一条源对象的 drop 在该视图中隐藏该对象最近的 raise。更早的 raise 可能在源对象计数已归零后继续显示，随后在 phase 完成或清零时消失。查看实际剩余次数时使用 **Active objections at waveform cursor**。

新版辅助包在同一 objection 流记录 phase 结束和清零的发生顺序。一个 phase 实例在同一 tick 结束并重新进入时，活动视图保留新一轮的 raise。旧 FSDB 使用独立录制的 phase 历史作为结束边界。对于明确记录了同一实例重新进入的 tick，Workbench 可根据严格递增且互异的 VCS 事务 ID 推断跨流顺序。

在暂停的 VCS `launch.json` 会话中，从 objection 记录选择 **Inspect live source component** 可按组件全名查看当前 UVM 实例、动态类和成员值。选择标量成员可打开它的声明。**Go to live source class declaration** 打开当前动态类的声明。录波和当前运行之间以组件全名对应，成员值来自当前暂停位置。

离线查看带 COMPWAVE 的 FSDB 时，从 objection 选择 **Go to recorded source class declaration**，也可从对象 ID 记录选择 **Go to recorded class declaration**。Workbench 使用录制的动态类全名和调用栈中的源码路径，并应用工程的源码路径映射。若调用栈中的文件无法定位声明，可选择包含完整类作用域的源码文件。

类定义经字面路径的 `include` 引入时，Workbench 沿引用保留外层包或模块的作用域，跳到声明所在的头文件。工程配置了仿真 filelist 或 Vide 构建清单时，也可从其中的源文件和 include 目录查找。

离线类导航使用工程的编译宏及源码中的对象式宏，处理 `ifdef`、`ifndef`、`elsif`、`else` 和 `endif`。include 路径或类名由对象式宏给出时，仍可跳到原文件中的声明。

工程指定编译单元时，类导航按单元读取编译宏和 include 目录。源文件中的宏定义在同一编译单元内按文件顺序传递。类名可以使用带简单参数和 token 拼接的宏。

类声明使用带默认值或嵌套实参的宏时，导航保留原文件位置。整个类由宏生成时，跳到宏的调用行。

离线录波带匹配的 `.wave-build.json` 时，Workbench 优先打开源码链的 SHA-256 与录波构建一致的声明。校验覆盖定位到声明前读取的编译单元源文件及 include 文件。候选源码有变动、缺少指纹或 include 无法解析时，导航菜单显示对应状态。

用 VCS `+UVM_TR_RECORD` 录制自动事务后，打开对应波形并执行 **Browse Recorded UVM Sequences**。可读取整个 FSDB 或当前波形窗口。列表按 FSDB 父子关系展开序列和 sequence item，显示类、对象 ID、sequencer 和起止时间。同一个对象反复执行时，每次执行保留独立的事务 ID。可叠加属性条件，或按波形光标 A 查看该 tick 覆盖的执行。窗口外父记录可从当前记录的关系菜单按 ID 读取。

用 **Sort sequence executions by attribute** 在同一层级按名称、对象 ID、起止时间、phase、线程或 sequencer 排序。对于时间属性，排序使用原始物理时间。

用 **Add sequence execution to waveform** 将选中的执行加入时域波形。**Add listed executions to waveform** 加入符合当前属性和光标条件的执行。轨道按 FSDB 流展示区间，重复添加同一事务只保留一条。单击条目定位光标并标记边界，双击打开原事务。波形工程保存轨道，重开时可继续查看。事务录波的时间精度高于当前波形时，轨道保留原始区间位置，游标跳转要求起点可用当前 tick 表示。

选择执行后可跳到起止时间、沿父子关系导航、打开类声明或调用栈源码。选择 **Open FSDB transaction timeline** 会选中该次事务，并在对应波形上标记起止时间。原始属性可在 **Recorded attributes** 查看。

暂停 VCS `launch.json` 会话后，执行 **Inspect Live UVM Sequence**，或从录波的序列执行选择 **Inspect matching live sequence**。Workbench 枚举当前可达的活序列句柄。同一对象的不同引用合并显示，同名对象按各自的句柄、sequencer 和当前对象 ID 显示。录波入口按类名和序列名筛选，同名项中优先显示与录波的 sequencer 名称一致的候选，由用户选择当前对象。

在线列表可通过 **Show active sequences only** 筛选，或通过 **Enter a sequence handle** 直接读取完整句柄。**Set one-shot sequence method breakpoint** 在当前对象的选定方法上设置一次性断点，支持继承和重写的方法。直接使用暂停帧里的 `this` 可以查看当前序列、线程和类声明，也可用 **Find live sequence references** 查找其完整引用路径。

选中具有完整句柄路径的活序列后，使用 **Add sequence fields to live waveform**。可以保留默认的 `m_sequence_state` 和 `m_inst_id`，或输入数字位向量、字符串和可读取运行时 ID 的 UVM 对象引用成员。字符串保留大小写和空白，对象引用显示 UVM 对象 ID 或 `null`。实时查看器按所属序列的 UVM 运行时对象 ID 命名通道，可将多个同名对象加入同一窗口。每个字段从添加时开始采集，执行 **Show Changes at Cursor A** 可查看 VCS 回调在同一 tick 内报告的变化。

在同一 VCS 会话暂停时，使用 **Add VCS Design Signals to Live Waveform** 加入数字设计信号，可和序列字段在同一个查看器中观察。两者共用 VCS 时间和变化回调。切到该查看器并执行 **Save Live Simulation Evidence** 后，`.waveproj` 及其 `.samples.vcd` 可一起归档。离线打开工程时可继续读取同 tick 的变化顺序，**Show Simulation Evidence** 列出每条通道首次采集的 tick。

回退或恢复检查点后，Workbench 从恢复位置开始新的采集段，并重新绑定当时可读的通道。序列字段须通过对象身份校验。用 **Show VCS Waveform Passes** 选择采集段，可在各段查看器中分别保存工程。采集段编号一并写入 `.waveproj`。配套 VCD 使用带标记的 UTF-8 十六进制文本记录保存字符串和引用，Workbench 读者在离线重开时解码。

使用 Verdi SDK 或独立 FSDB 后端打开含 `fsdbDumpClassObject` 录制的 FSDB，可在波形信号列表中按实例名（例如 `parent_sequence@1`）搜索，加入数字、实数、字符串和对象引用成员。引用显示 FSDB 中的类名与实例编号，或 `null`。继承字段保留各层 `super` 的路径。原生录波启用了 `+fsdb+delta` 时，可用 **Show Changes at Cursor A** 检查同一 tick 内的有序变化。在两种后端中打开同一录波时，保存的类成员轨道使用相同的实例路径。

使用链接了 Wave Workbench VPI 回调库的 VCS `simv`，可从 **Capture VCS design signals** 或 UVM 序列的字段采集菜单将 `real` 和 `shortreal` 加入在线波形。该库在每次 UCLI 变化停点读取完整精度。数字、实数和文本可共用同一个波形工程。保存工程时，实数写入配套 VCD 的实数通道。普通 `simv` 的 UCLI 实数读值仅显示六位小数，可通过原生 FSDB 查看完整精度。

对于动态数组、队列和关联数组，打开编译时的 SystemVerilog 源文件，暂停仿真并使用 **Sample VCS Collection Elements at Source Lines**。输入元素或成员路径，或路径的 JSON 数组，随后填写写入之后会执行的源码行。选择整个复合元素可查看 VCS 返回的值记录，选择具体成员可建立独立轨道。关联键中的点号和空格会在波形路径中编码以保留准确的层级。VCS 在执行观测行之前读取显式索引或键，元素缺失时显示为 `<unavailable>`。多个源码行在同一 tick 触发时，变化列表按实际观测顺序显示。保存的 `.waveproj` 在 **Show Simulation Evidence** 中保留每条轨道使用的源码位置。轨道的覆盖取决于已配置源码行，跳过这些位置的写入不会进入记录。

在暂停的 VCS 会话中，展开 unpacked 数组至整型叶元素，再使用 **Deposit VCS Value…** 输入仿真器支持的字面量。多维数组需要选到最后一维元素，例如 `words[-1][3]`。Workbench 校验当前暂停和栈帧，并回读修改后该元素的值。后续 RTL 赋值可覆盖 Deposit。 [数组编辑对照](VERDI_GAP_TODO.md#长期对齐批次-868)

命令面板里的 **Deposit VCS Value…** 接受完整的整型信号或数组叶路径，例如 `tb.dut.words[-1][3]`，并以当前回读值填充编辑框。

编辑 VCS 自动任务的局部量或经局部句柄访问的成员时，目标应处在当前活动执行帧。活动帧内可通过已展开的数组或队列编辑整数元素，也可在 Watch 使用带明确键的关联数组元素。非活动帧中的变量可通过支持的调试查询浏览。 [跨线程对照](VERDI_GAP_TODO.md#长期对齐批次-871)

使用 **Browse VCS Collection Elements for Waveform** 可从集合路径列出当前暂停位置的元素和复合成员。选中轨道后可选择 **Automatic statement sampling** 或填写源码观测行。自动模式需要链接当前 Workbench VPI 库，使用目标所属模块中可登记回调的语句和槽末观测采集。普通动态数组和队列按当前索引枚举，关联键枚举同样使用 Workbench VPI 库。已有键可以直接输入完整元素路径以浏览其成员。集合成员增删后，再次打开浏览命令可查看当前列表。**Show Simulation Evidence** 会显示自动观测的模块范围。

自动采样也会绑定被监视对象所属类及其基类的方法，包括包内的类。仿真执行下一条可观测语句时，Workbench 可以识别替换到同一路径的子类对象。不同对象即使执行同一方法，波形仍分别读取选定路径的值。

Workbench 还会在 VCS 已展开的层次中查找向选定集合写入的跨模块赋值，包括外部模块的 task 和函数。调用出现在调用参数、条件表达式、数组索引或位切片时，Workbench 会沿 VPI 提供的关系查找函数体。它会检查赋值两侧的表达式。直接的阻塞和非阻塞赋值可以记录到同一条轨道。自动识别依赖 VCS 提供带层次路径的赋值文本和可注册的回调。

集合元素以层次路径绑定到 task 或函数的 `ref` 参数时，Workbench 根据调用文本定位实参，在例程语句处采样对应波形。形参转传给内层 task 或函数时，采样也会跟踪可解析的绑定链。VCS 可以把命名实参按形参顺序提供给采样器。同一例程绑定不同集合时，各轨道仍按自己的路径读值。

外部 C 代码通过 DPI 调用导出的 HDL task 或函数时，Workbench 也会发现例程并采样 VCS 报告的语句事件。对于函数体或 task 体只有一条赋值的情况，自动采样还会使用 VCS 的调用帧入口。在进入下一次调用时可以读到前一次写入，槽末回调读取最终值。可见的同 tick 写入取决于当前 VCS 构建交付的回调。

C 代码通过 VPI 立即修改集合时，可在每次写入成功后调用 `wave_workbench_pli_sample_collections()`。包含 [VCS PLI 头文件](native/vcs_pli_execution.h)，并在 VCS 构建中将注册 `wave_workbench_register_vpi` 的同一共享库加入链接输入。探针读取当前启用的集合轨道，结果沿用在线波形和离线归档的事件顺序。延时写入应在实际提交后采样。

写入代码以 `.o` 或 `.a` 参与 `simv` 链接时，可加入 `native/vcs_vpi_write_wrap.c` 和 `-LDFLAGS '-Wl,--wrap=vpi_put_value'`，并链接当前 Workbench VPI 共享库。链接器会转接可重定向的 `vpi_put_value` 调用。封装在成功的立即写入后采样，调用方可以沿用原有源码。参见 [GNU ld 的 `--wrap` 说明](https://sourceware.org/binutils/docs/ld/Options.html#index-_002d_002dwrap_003dsymbol)。

写入方是预先链接的 Linux 共享库时，可在 VCS 命令中把 `native/vcs_vpi_write_export.c` 和该共享库作为 `simv` 链接输入，并保留 Workbench VPI 库的注册和链接。该入口通过 `simv` 导出 `vpi_put_value`，让解析到此符号的共享库调用原 VCS API，并在成功的立即写入后采样。已绑定到特定库句柄的调用和延时提交需要各自的观测入口。选择一种链接接入方式即可。

对于 VCS UCLI 无法读取的关联键拼写，例如键中含引号或反斜杠，使用浏览器选择 VPI 枚举到的成员。Workbench 通过实际元素句柄读取其中的数字、字符串和嵌套实数成员。删除的键在文本轨道显示为 `<unavailable>`，在实数轨道留下采样缺口。同名键重新插入后，轨道继续按该键采样。首次采集时实数成员需可读，Workbench 由此确定实数轨道类型。

使用更新后的 Workbench VPI 回调库时，也可为这类关联键选择整个类对象或结构体。波形文本轨道显示按成员组织的快照，可用 **Show Changes at Cursor A** 查看同一 tick 内的各次观测。结构内的实数保留完整精度，四态字段保留二进制字面量，可同时将成员单独加入轨道。空对象引用显示为 `null`。循环引用显示 `$ref`，其中 `$` 指快照根对象。结构遍历最多 8 层、128 个成员，达到采样上限时会标记截断。

选择 **Add sequence to Watch** 或 **Add sequencer to Watch** 可把选中的活对象加入 VS Code 原生 Watch。Watch 在每个暂停点按完整句柄重新求值，并可展开查看成员。sequencer 表达式通过序列的 `m_sequencer` 读取当前绑定。

在线列表也会扫描定长数组、动态数组和队列中的序列句柄，并保留原始下标。扫描最多读取 256 个数组元素。VCS T-2022.06-SP2 的关联数组查询返回元素数量和对象值，读取单个对象仍需要键。可在 **Enter a sequence handle** 输入完整路径，包括负整数下标或带引号的字符串键。

在 VCS 启动配置中设置 `"vcsRecordUvmSequenceThreads": true`，可记录进入 `start`、调度 `body` 和从 `start` 返回时的线程 ID。**Browse Live UVM Sequence Thread History** 显示当前会话最近 4096 条事件。也可从活序列的操作菜单打开该对象的记录。选择事件后，已打开的时域波形会将光标移到对应时间。回退或恢复检查点后再次前进时，新事件显示新的 Pass。

为离线序列浏览保留线程时，在同一 VCS 启动配置增加 `"vcsUvmSequenceThreadRecording": {"directory": "sequence-capture", "scope": "tb_top"}`，并通过 `plusargs` 启用 `+UVM_TR_RECORD`。`directory` 相对于仿真的工作目录解析，使用新的目录名。`scope` 取设计中用于录波的顶层作用域。正常结束的正向运行输出 `sequences.fsdb` 和相邻的 `sequences.fsdb.uvm-threads.json`。两者可一起归档或移动。

打开该录波并执行 **Browse Recorded UVM Sequences**，用 **Thread** 属性按 body 线程筛选。选中一次执行后，可查看三阶段的线程 ID，也可将光标跳到波形上可表示的时间点。Workbench 核对 FSDB 的 SHA-256，并用运行时对象 ID、序列名和精确起止时间匹配唯一执行。缺少匹配记录或只有部分生命周期时，该行仍可浏览。经过回退或在会话内恢复检查点的运行只提供在线线程历史。

在标准 `launch.json` 中使用 `"type": "wave-workbench-live"`、`"request": "launch"` 和 `"backend": "vcs-ucli"`，将 `program` 指向带反向调试选项的 `simv`。启动后可用 VS Code 的反向单步和反向继续，用 **VCS Simulation Checkpoints** 创建、查看及恢复检查点，也可从 RTL 源码位置执行 **Reverse Simulation to Source Line**。

迁移 VCS Workbench 检查点时，带上 `.wwvcscheckpoint` 完整目录、`simv`、`simv.daidir` 及声明的输入。恢复配置设置新的 `program`、`cwd`、`checkpointPath` 和 `"relocateCheckpoint": true`。新归档按原相对路径校验 `cwd` 内的输入和 `simv.daidir` 内的共享库，目录外的依赖仍按原绝对路径校验。新旧目录使用相同的 VCS 版本和仿真参数。旧归档缺少迁移元数据时，其依赖按记录的原路径校验。 [迁移验收](VERDI_GAP_TODO.md#长期对齐批次-900)

如在单独目录保存 RTL，迁移时在保存和恢复配置里分别声明对应的 `sourceDirectory`。该路径默认为仿真 `cwd`。迁移会按相对路径把调用栈、源码断点和反向源码定位对应到新目录，同时向 VCS 发送原编译路径。断点计数沿用归档中的编译位置。把需要校验内容的 RTL 加入 `stimulusFiles`，Workbench 会在恢复时以及绑定迁移后断点时核对文件。 [源码迁移验收](VERDI_GAP_TODO.md#长期对齐批次-901)

RTL、TB 和库位于不同目录时，`vcs-ucli` 的 `sourcePathMappings` 可同时声明多个原编译目录及其本地对应目录。键使用绝对编译路径，值可以相对于 VS Code 工作区。Workbench 匹配最具体的目录，使用映射后的路径核对已声明的源码输入，并拒绝指向同一目标目录的多条反向映射。再次保存检查点会保存当前映射，恢复配置可以按原编译目录覆盖映射。 [多目录验收](VERDI_GAP_TODO.md#长期对齐批次-902)

在 VCS 启动配置中启用 `"vcsUndoHistory": true` 后，从命令面板调用 **Undo Last Simulation Command** 和 **Redo Last Simulation Command**。Workbench 用 VCS 原生检查点保留当前会话最近八次移动及对应断点状态，同一 tick 内也能回到已保存的不同位置。开启此功能会保留可前向恢复的 VCS 检查点。撤销后执行新的仿真移动，会从当前位置记录新分支。正向运行可能先停在 VCS 报告的旧 active point。 保存仿真检查点时会同时保存撤销和重做位置。恢复配置继续启用 `vcsUndoHistory`，即可从保存时的位置使用两侧仍可恢复的记录。

从实时求解器继续、回退或恢复检查点时，VCS 会为退出求解器自动保存内部检查点。接近原生容量时，Workbench 临时留出一个位置，并在操作完成后释放本次退出求解器生成的内部检查点。VCS 的 active point 仍可在检查点列表中恢复。接近容量时存盘也会暂时留出一个位置，供原生归档生成恢复锚点。归档写入后会释放锚点占用的实时位置。

在 `vcs-ucli` 的 `launch.json` 中用 `vcsCheckpointDepth` 设置 VCS 用户检查点容量，接受 2–50 的整数。新会话默认使用 VCS 的 10 个位置。新归档记录临时扩容前的容量，重开时沿用该容量，也可以在恢复配置里显式覆盖。恢复时 VCS 仍会列出归档中已保存的检查点。新容量控制恢复后新建的检查点，全部 50 个实时位置占满时仍可能触发原生淘汰。

在 `vcs-ucli` 的 `launch.json` 中，用 `vcsAssertionBreakpoints` 列出需在失败时暂停的断言层次路径。Workbench 在调试控制台显示命中时的 VCS 断言报告。撤销、重做或从存档重开断言暂停点时，显示带标记的原始报告。恢复配置中同名断言会关联新会话的断点 ID，数组顺序可变。

用 `vcsSolverBreakpoints` 指定 VCS 的 `randomize()` 调用序号，例如 `[1]`。命中后 Workbench 进入求解器，并在调试控制台输出调用位置、统计、冲突约束和相关变量。撤销、重做或重开存档时可查看命中时的记录。VCS 在保留后续检查点的历史位置可能拒绝实时约束查询。

停在实时求解器时，从命令面板打开 **VCS Constraint Solver**。按类对象路径、约束块名称和 VCS 表达式 ID 启用或禁用约束表达式，随后用 **Re-randomize** 请求 2–1000 次样本。调试控制台显示 VCS 的重新求解输出和采样值。 **VCS Solver Distribution** 视图可切换采样变量、调整整数范围和箱宽，并重置到默认范围。范围外样本单独计数，64 位整数按原值显示。 分布视图还显示原求解值，并统计与原值相同和不同的样本数。VCS 以十六进制报告原值时，视图并列显示精确的十进制值。 点 **Show variable relations** 可检查该变量涉及的约束表达式和 VCS 报告的相关变量。点击同批已采样的变量可切换到它，点击约束块的文件和行号可跳到源码。仿真继续运行、修改约束或重新采样后，旧分布仍可浏览，查询当前关系需要用新采样。当前会话的历史断点继续显示首次命中时记录的诊断。

在实时求解器的 **VCS Constraint Solver** 菜单中，用 **Add temporary constraint** 为指定类对象添加 SystemVerilog 约束表达式。用 **Remove temporary constraint** 选择并移除当前会话中通过该菜单添加的约束块。添加或移除后可重新采样。编辑过临时约束的会话保存时，会清理 VCS 自动生成的约束编辑和重求解内部检查点，以完成原生存档。 在可写求解器位置存盘时，Workbench 核对哪些临时约束仍生效，并保存对应的菜单记录。用 `checkpointPath` 重开后可以查看这些约束。若需在恢复位置重新采样和移除约束，恢复配置将 `vcsKeepFuture` 和 `vcsUndoHistory` 设为 `false`。保留后续检查点的历史位置仍受 VCS 的只读限制。

在同一菜单选择 **Re-randomize once**，输入当前 `randomize()` 对象的完整层次路径，例如 `dist_tb.obj`。**VCS Single Re-randomization** 逐项比较同一对象的随机字段，包括可读取的固定数组元素、动态数组、队列和 packed struct 成员。数组或队列改变长度时，表中显示新增和移除的元素。第一次执行前读取当前对象值，连续执行则以上一次留在对象中的值为起点。VCS 报告求解冲突时，表中显示本次无解，详情可在调试控制台查看。单次和分布重求解都会释放本次求解新建的 VCS 内部检查点。

单次重求解结果可切换原始解、重求解结果，以及相对于原始解或上一次结果的对照。原始值来自 VCS 对本次 `randomize()` 的原始报告。关系树中的变量值随视图切换。VCS 提供 packed struct 原始整体值和完整的原生二进制布局时，Workbench 显示成员原始位值，包括嵌套结构体的整体位值，并用实际位值判断变化。

在单次重求解结果表中点击变量名，可以逐层展开相关变量，并从约束块打开源码。关系节点显示该次比较记录的前后值。VCS 将 packed struct 成员的约束记在结构体名下时，关系树会显示实际查询的变量名。仿真继续、修改约束或再次求解后，需要重新生成结果才能查询新的分支。

单次重求解会读取 VCS 的约束变更报告。变量节点可查看当前对象上由 Workbench 添加、且在表达式中引用该变量的临时约束。被禁用的表达式有单独标记。关系树中的 **Solved together** 仍来自 VCS 的求解报告。

单次重求解面板的 **Original solver partitions** 展开 VCS 报告的原始分区。变量关系树可以沿 **Variables in shared temporary constraints** 浏览共同出现在启用表达式中的变量。切换到原始解时，关系树显示原始求解关系。

在单次重求解和分布视图的关系面板中，点击约束表达式可打开并选中源码里的对应语句。Workbench 在 VCS 报告的约束块内定位，支持 `foreach` 展开的直接数组下标，包括多维数组、负下标、嵌套循环和省略维度的写法，也支持带嵌套 `if/else` 条件的表达式。VCS 无法按元素查询时，Workbench 从完整约束报告中选出引用该元素的表达式。找不到唯一源码匹配时，编辑器打开约束块声明。

单次重求解前后的 VCS packed struct 布局一致时，关系面板按成员位段筛选约束。若 VCS 将字段显示为位选，可以点击该表达式跳到使用具名字段的源语句。批量采样时，选择 **Re-randomize with packed members** 并输入类实例的完整层次路径。原生列的宽度、求解变量的声明位置和成员布局相符时，分布视图显示具名字段的直方图、原值对照和约束跳转。布局无法确认时保留 VCS 的整体样本。

已确认编码的枚举成员在分布和原值对照中显示符号及完整位值，同一编码归入同一类别。未声明的编码按位值显示。本机 VCS T-2022.06-SP2 的类型查询会截断超过 32 位的枚举编码，视图对这些成员保留完整数值。

对于 VCS 展平的成员单比特选择和常量范围，Workbench 根据成员的声明上下界还原源下标，支持升序、降序和多维 packed array。在确认唯一的源码语句时，约束链接选中整条语句。

对于成员的 `+:`、`-:` 范围和动态下标，Workbench 对照成员位宽、方向和步长，核对 VCS 展平后的位移及选取位宽。若原生报告的位序与 HDL 声明冲突，链接回到约束块声明。

关系面板将跨字段的固定范围列在所有与其相交的字段下。VCS 将动态位选改写成对整个对象的移位时，Workbench 根据唯一匹配的已保存源码筛选字段，并计入约束的分支条件。源码无法核对时，关系继续按原生报告中的整体对象或位段显示。

安装支持宏展开查询的 Vide 后，两种视图都可从展开后的约束跳回宏调用。Workbench 优先使用 `breakpointProject` 指定的 `.waveproj` 中保存的仿真分析工程。未绑定时，Workbench 从当前 VCS 程序的重建记录还原编译输入。宏生成整条语句时选中调用。宏用于表达式一部分时选中包含调用的语句。展开无法确认或源码有未保存改动时，编辑器打开约束块声明。

宏生成整个约束块时，跳转选中 VCS 报告行上的宏调用。条件编译的分支依据 Vide 在仿真编译配置中确认的未编译区间筛选。若多个编译上下文给出了不同区间，编辑器打开约束块声明。

约束块通过 `include` 引入表达式时，Workbench 使用 Vide 在仿真编译配置中解析的头文件和源区间。点击后可直接打开实际参与编译的头文件，嵌套包含和同名头文件遵循该配置的搜索顺序。表达式跨越多个文件、匹配有歧义或目标文件有未保存改动时，编辑器打开 VCS 报告的约束块声明。

关系面板中的 **Open variable declaration** 打开 VCS 报告的变量声明。单次重求解可按实际对象定位 packed struct 成员。数组元素、容器长度和分布变量可按求解报告定位到对应声明行。VCS 返回唯一源码位置时，面板会显示该入口。

在 `vcs-ucli` 会话中，通过 VS Code 的 **Edit Breakpoint** 给源码行设置表达式条件，例如 `tb.dut.matrix[2][-2:0] == 3'b101`。表达式由 VCS 的 `stop -cond` 解析。VCS 拒绝的表达式会在相应断点上显示原始诊断。MCP 的 `wave_vcs_ucli` 也可在 `atSource` 和 `atTask` 中传入 `condition`。本机 T-2022.06-SP2 的源码条件接受上面的固定范围，拒绝 `+:` 和 `-:` 选择。

源码断点的 **Hit Count** 支持 `N` 或 `== N`（仅第 N 次暂停）、`>= N`（从第 N 次起暂停）和 `% N`（每 N 次暂停）。有表达式条件时只计条件为真的命中。MCP 的 `atSource` 和 `atTask` 使用同样的 `hitCondition` 写法。

在支持 VCS 反向检查点的 VS Code 会话中，启用带命中次数的源码断点后，Workbench 最多保留 16 次断点暂停的检查点。**Reverse Continue** 优先恢复仍启用断点的上一次已保存命中，包括已触发的一次性断点。 同一 tick 内，手动检查点会记录当前位置是在一次已保存的命中处，还是在该命中之后。恢复后，反向继续沿着这个顺序查找。没有可用记录时使用 VCS 原生反向继续。恢复 Workbench 保存的检查点后，已在该检查点记录过的源码断点从保存的计数继续。 保存后新增或编辑的断点以当前定义从零开始计数。 恢复 VCS 的启动检查点时也从零计数。 默认情况下，VCS 回退时会删除后续内存检查点。在 `launch.json` 中设置 `"vcsKeepFuture": true` 可保留它们，并从 **VCS Simulation Checkpoints** 前向恢复。Workbench 保存的检查点也会还原断点计数和命中顺序。 Workbench 还会为正向运行时能确认对应暂停位置的 VCS 原生停点检查点记录计数。前向恢复遇到缺少计数记录的检查点时，调试控制台会提示。VCS 可能会在原活动点额外暂停。如果列表打开后检查点已失效，恢复请求会显示提示并保留当前暂停位置。恢复其他原生检查点时，Workbench 使用目标时间槽之前的命中记录来恢复可确认的计数。一次性断点在恢复到目标命中之前时重新启用，在恢复到目标命中或之后时保持关闭。按时间反向运行到目标时间槽入口时，Workbench 使用已记录的条件命中重建计数。反向单步或按源码、信号定位时，如果目标与一次已记录命中落在同一 tick，调试控制台会提示计数无法精确恢复。随后可按时间回到该槽入口以重新建立计数。


VCS 的 `vcs-ucli` 后端也可在暂停时用 **Wave Workbench: Save Simulation Checkpoint** 存盘。选择一个新目录，例如 `simulation.wwvcscheckpoint`，然后用相同的 VCS 构建启动新会话，并在启动配置中加入 `"checkpointPath": "${workspaceFolder}/simulation.wwvcscheckpoint"`。Workbench 核对 `simv`、相邻 `.daidir` 中生成的共享库摘要、`plusargs` 和恢复后的仿真位置，并将保存的计数应用到首次运行前重新绑定的相同源码断点。存档还保留可确认的命中时刻，包括同一 tick 内的多次命中。重新绑定后，Workbench 使用这些记录重建反向定位所需的计数。新会话会载入 VCS 原生会话存档中仍可用的较早检查点，并为此前已记录的检查点恢复已知断点计数。 为重新绑定的相同断点执行 **Reverse Continue** 时，会按存档中的命中顺序回退。同一 tick 内的多次暂停按各自的检查点区分。 Linux 上可读取 VCS 进程映射时，Workbench 记录启动及存盘时具有可执行映射的共享库原路径和摘要，包括外部 DPI/PLI 共享库。恢复前核对存档依赖的文件，并在导入前确认新进程实际加载了同一组库。重新存盘时保留来源存档的依赖。可在 `stimulusFiles` 中登记仿真输入、启动后才加载且存盘前已卸载的共享库，或映射不可读取时需要校验的库。相对路径从 `cwd` 解析，存盘和恢复时核对文件内容。使用 `vcsKeepFuture` 保留的分支检查点会保存各自可确认的条件命中时刻。重开存档后切换分支，再按时间回退时，计数会根据该分支的记录重建。

从 VS Code 停止 VCS 原生调试会话时，Workbench 会等待 UCLI 正常退出，再确认停止。收到成功响应后即可读取或复制已收尾的 FSDB。VCS 退出超时时，Workbench 会终止进程，并报告仿真输出可能不完整。

VCS T-2022.06-SP2 实测可在恢复配置的 `cwd` 下重建并接续存档中的多份相对路径 FSDB。VCS 按保存时记录的绝对路径重开绝对路径 FSDB。若恢复和原运行需要各自的波形文件，转储文件使用相对路径，两个启动配置分别设置各自的 `cwd`。

在 `vcs-ucli` 会话添加 **Logpoint**，可用 `tick={$tick} scope={$instance} value={tb.dut.result}` 在 Debug Console 输出命中处的时间槽、当前 HDL 作用域和信号值。变量按 VCS 原生二进制格式输出，保留 X/Z。取值失败时保留原占位符。消息为单行，可与表达式条件和命中次数合用，输出后仿真继续。MCP 的 `atSource` 和 `atTask` 接受 `logMessage`，结果随运行命令返回。实测反向运行经过日志断点时没有输出，随后正向经过时再次输出。

暂停在类实例创建后，可在该类的非静态方法内设置源码断点，并在 **Expression** 中填写 `$object == tb.worker`。也可加上方法参数条件，例如 `$object == tb.worker && value == 7`。Workbench 把类句柄路径交给 VCS 的 `-object`，把剩余表达式交给 `-cond`。绑定时句柄为 null 会在断点上显示 VCS 诊断。MCP 的 `atSource` 和 `atTask` 使用 `objectPath` 指定类句柄路径。

Verilator 的 `harness` 后端可以保存暂停时的检查点，并在新的 VS Code 调试会话继续运行。用 `--no-timing --savable` 构建 C++ 驱动的模型，在 harness 中加入 [检查点接口](native/verilator_checkpoint.h)。暂停后执行 **Wave Workbench: Save Simulation Checkpoint**，选择要创建的目录。复制启动配置并加入 `"checkpointPath": "${workspaceFolder}/simulation.wwcheckpoint"`，用相同的可执行文件、工作目录和 plusargs 启动。若驱动读入文件，在两份配置的 `stimulusFiles` 中列出输入文件，恢复时核对内容。新会话的实时波形从检查点 tick 开始。

若启动配置也指定了 `breakpointProject`，保存的绝对与相对定时断点在恢复后按相同定义重新绑定。待触发的相对断点保留原目标 tick，周期断点保留原相位、首周期条件结果和剩余跳过次数，已结算的一次性断点保持结算。修改过的定义从恢复点重新绑定。反向调试可沿恢复后新采集的历史回退到检查点。 [跨进程验收](VERDI_GAP_TODO.md#长期对齐批次-889)

在恢复点重新绑定相同的项目源码断点、项目信号沿断点、VS Code 源码行断点或函数断点时，Workbench 恢复命中计数。源码断点还按源码内容和绑定位置匹配。同一定义的跳过、一次性和取模命中规则从保存计数接续。反向回放只回退检查点以后发生的匹配次数。 [计数验收](VERDI_GAP_TODO.md#长期对齐批次-890)

驱动在首个 `eval()` 前调用 `restore_checkpoint`，保留恢复后的模型输出和驱动位置，并在首个 live snapshot 返回 `persistentCheckpoints: true` 及 `restoredCheckpoint: true`。在命令循环中用 `checkpoint_command` 保存槽末的模型、仿真上下文和显式传入的驱动字段。夹具 [verilator_checkpoint.cc](test/fixtures/trace/verilator_checkpoint.cc) 展示从输入文件重建驱动并恢复读取位置。本机 Verilator 5.054 的 `--timing` 构建无法与 `--savable` 同用。DPI、随机源和进程外资源的恢复取决于驱动是否保存这些状态。

槽末暂停时可以用 **Wave Workbench: Deposit Verilator Signal…** 或 Variables 的右键菜单写入二态值。驱动在 snapshot 的 `depositSignals` 数组中声明允许写入的采样路径，并用 [verilator_deposit.h](native/verilator_deposit.h) 处理 `deposit <path> <bits>`。回调校验路径和位宽，更新模型后回传同一 tick 的完整 snapshot。后续 RTL 或驱动赋值可以覆盖该值。反向重放按原顺序补发检查点之后的 Deposit，同 tick 的检查点记录已经执行的次数。仲裁示例公开 `TOP.req_i` 并在同一 tick 重新求值。 [Verilator 驱动示例](test/fixtures/trace/verilator_checkpoint.cc)

harness 可在 `depositRanges` 为允许部分写入的路径声明 packed 左右边界。选择信号后可输入 `[3]` 或 `[3:2]`，留空时写入整条信号。Workbench 核对选中位的回读。存在部分 Force 时，可对范围内未被强制的位 Deposit。示例中的 OpenTitan 输入网由单个向量值驱动，同值驱动保持 Deposit，驱动值变化时更新整个向量。对过程变量直接写入后，下一次实际 RTL 赋值接管该变量。 [驱动接口](native/verilator_deposit.h) · [Verilator 模型求值文档](https://verilator.org/guide/latest/connecting.html)

槽末暂停时可通过 **Wave Workbench: Force or Release Verilator Signal…** 或 Variables 右键持续强制二态值。列表显示哪些信号正在强制，可改强制值或释放。harness 在槽末 snapshot 中用 `forceSignals` 声明目标，用 `forcedSignals` 报告当前活动路径，并用 [verilator_force.h](native/verilator_force.h) 处理 `force <path> <bits>` 和 `release <path>`。回调应用模型的原生强制和释放语义，再求值并回传同一 tick 的有效值。 [forceable 模型配置示例](test/fixtures/trace/verilator_arbiter_force.vlt)

模型支持持久检查点时，harness 保存和恢复强制状态。Workbench 核对活动路径并按原顺序补发检查点之后的 Deposit、Force 和 Release。OpenTitan 仲裁器用 Verilator 5.040 验证了完整流程。5.054 的同一模型可在线操作，加 `--savable` 后生成的 `VlForceVec` 缺少序列化运算符，示例以 `WW_ARB_NO_CHECKPOINT` 构建在线版本。当前验收覆盖槽末的整个 packed 信号、单个位和静态切片。 [Verilator 驱动示例](test/fixtures/trace/verilator_checkpoint.cc)

harness 可在槽末 snapshot 中用 `forceRanges` 为部分信号声明 HDL 左右边界，用同名 `forceMasks` 报告逐位掩码。掩码和有效值都按声明从左到右排列。选择信号后，输入 `[3]` 或 `[3:2]` 可只操作对应位，留空则操作整条信号。重叠 Force 更新交集中的位，Release 清除选中的强制位，其他位仍按各自的驱动或强制状态求值。反向调试同时核对检查点的掩码和有效值。示例驱动的 C++ 掩码辅助函数支持最多 64 位。 [掩码辅助函数](native/verilator_deposit.h) · [Verilator forceable 文档](https://verilator.org/guide/latest/extensions.html)

支持定时编辑的 harness 在每个槽末 snapshot 报告 `nextEditableTick`。从 Verilator 的信号编辑命令输入绝对时间或带 `+` 的延时，例如在 1 ns 暂停时输入 `+2 ns, 5 ns`，在 3 ns 执行 Force，5 ns 释放。只填一个时间即可定时 Deposit 或 Release。时间栏留空时立即操作。目标信号可以是整条信号、位或静态切片。

槽末推进至指定 tick 时，Workbench 发送 `advance-edits <tick>` 和以制表符分隔的编辑命令。同 tick 的任务按提交顺序交给 harness。OpenTitan 示例先应用编辑，再施加普通驱动并求值。定时 Deposit 在同槽可被驱动覆盖，harness 用 `scheduledEditDeposits` 报告每次 Deposit 当时的回读，另返回槽末 snapshot。检查点保留待执行任务。反向移动到过去后，保留该时刻已经提交的任务，后续期间提交的任务从新分支移除。 [定时编辑驱动示例](test/fixtures/trace/verilator_checkpoint.cc)

在 **Schedule Clock** 中可输入周期或频率、占空比和初始电平，并可指定开始及释放时间。留空的开始时间使用 harness 报告的下一槽。**Schedule Waveform** 接受逗号分隔的 `值 @ 时间`，例如 `00 @ +2 ns, 10 @ 4 ns`，随后可指定重复周期与停止时间。所有边沿都须落在仿真 tick 上。重复计划在检查点保存周期和相位。到达停止 tick 后，计划中的重复边沿停止，Force 同时释放，Deposit 已写入的值仍按原信号驱动规则更新。 [对照与范围](VERDI_GAP_TODO.md#长期对齐批次-860)

在槽末暂停时执行 **Wave Workbench: Manage Scheduled Verilator Signal Edits…**。列表按下一次执行时刻列出信号和切片，打开计划可查看各待执行点、重复周期和停止时刻。选择 **Cancel Future Edits** 会停止该计划后续的写入和自动释放，当前强制值继续保持。若目标切片已有活动 Force，可选择 **Cancel and Release Selected Bits** 同时立即释放该切片。释放按实际 HDL 位范围执行。保存检查点保留当时的待执行计划。反向回到取消之前，会恢复计划和当时的相位。

Verilator 信号编辑还可使用暂停采样值作为下标。比如 `[TOP.cycle]` 选择一位，`[TOP.cycle - 1 +: 2]` 选择两个升序坐标覆盖的位。Workbench 在当前暂停处求值并显示解析后的 HDL 路径。定时或循环操作沿用这次解析的位号，检查点和反向回放也保留该位号。表达式使用已采样信号和 `$tick`。如果 harness 在 `sampleShapes` 中提供类型，Workbench 按声明的有符号性解释样本。缺少类型描述时，按无符号整数解释。表达式结果须为已知整数，所选位须在声明范围内。

对于定长 unpacked 数组，harness 在编辑目录和采样值中使用完整的叶路径，并通过 `sampleShapes` 声明该元素所属数组的 `unpacked` 边界。暂停后可选择数组名 `TOP.words`，输入 `[TOP.row][3][2:0]` 以定位数组元素并选择其三个 packed 位，也可以直接选取已列出的元素。Workbench 校验 unpacked 下标和元素位段，再把实际坐标发给 harness。定时编辑、检查点和反向回放使用解析后的元素坐标。 [Verilator 数组示例](test/fixtures/trace/verilator_unpacked_edit.cc)

下标表达式可以读取有声明信息的采样数组。表达式 `[TOP.row][2 + TOP.words[TOP.row][3][1]]` 读取下标为 3 的元素中的第 1 位，用其值计算编辑目标的列号。动态读取要求采齐表达式可能访问的元素。执行时的目标坐标仍以提交时的采样为准。 [原版绑定对照](VERDI_GAP_TODO.md#长期对齐批次-870)

动态数组和队列可在槽末开放所采集元素的 Deposit。harness 使用 `depositCollections` 将容器根路径映射到只读的长度采样信号，保留跟踪范围内的叶路径，并把缺席元素采为 X。定时 Deposit 以开始执行该时间槽前的长度判断元素是否存在，缺席时记录跳过。对 Verilator 5.054，示例用夹具专用的 `VlQueue` 序列化实现保存检查点。 [动态容器示例](test/fixtures/trace/verilator_collection_edit.cc)

可在 Watch 和条件断点中使用 `sv: TOP.queue_values.size()` 或 `sv: TOP.dynamic_values[TOP.dynamic_values.size() - 1]`。表达式用当前采样的实际长度和元素声明求值。负数、越界或未知下标按元素声明返回两态的 0 或四态的 X。长度内未采集的元素返回 X。直接查看波形轨道时，缺席元素显示采样记录里的 X。 [动态容器读值验收](VERDI_GAP_TODO.md#长期对齐批次-878)

harness 可在 `queueCollections` 中列出 `depositCollections` 里属于队列的根路径。此时可以在 Watch、断点或 Deposit 的目标选择框使用 `[$]` 和 `[$-1]`。定时 Deposit 保存提交时解析出的整数下标。使用完整 `associativeCatalogues` 的关联数组可在 `sv:` 表达式调用 `.num()`、`.size()` 和 `.exists(key)`。计数和存在性均以当前快照的存在位为准。 [集合方法验收](VERDI_GAP_TODO.md#长期对齐批次-879)

当 Verilator harness 在当前快照声明 `collectionReads: true` 时，暂停态的 `sv:` Watch 可读取动态数组或队列里实际存在的未采集元素，包括在语句探针停点读取。Workbench 按当前长度和下标定位元素，支持把查到的值继续用于下标或位段计算。运行中的断点继续依据录制的样本求值。

harness 可以使用 `read_collection_command` 处理 `read-collection PATH`。应回传原 HDL 路径、当前 tick、语句停点序号（如适用）和元素位串，无法读取时返回 `bits: null`。这一查询在暂停点执行，结果仅用于该次 Watch 求值。 [harness 接口](native/verilator_collection_read.h) · [验收](VERDI_GAP_TODO.md#长期对齐批次-880)

部分采集的关联数组可在 `associativeCatalogues` 的根声明设置 `partial: true`，并开启 `collectionReads`。暂停态的 `sv:` Watch 可读取目录外的整数键或字符串键，也可调用 `.exists(key)`。harness 确认键缺席时返回 `bits: null` 和 `absent: true`，Workbench 使用声明的缺席值和存在性 0。无法确认时只返回 `bits: null`，结果为 X。`.num()` 和 `.size()` 仍要求完整目录。 [关联查询验收](VERDI_GAP_TODO.md#长期对齐批次-882)

使用支持 `collectionReads` 的 Verilator harness 时，可以在 `launch.json` 设置 `"breakpointCollectionReads": true`。在 VS Code 的 Breakpoints 面板添加函数断点，把 `sv:` 表达式填入名称。每个槽末会先完成所需的集合查询，再判断是否命中。反向继续从命中前的检查点恢复，并在重放该命中槽时核对查询值。 [实时条件验收](VERDI_GAP_TODO.md#长期对齐批次-883)

同一配置也支持具备 `collectionReads` 的 Verilator 语句探针。在源码行的条件断点填入 `sv:` 表达式。Workbench 在对应语句执行前按事件序号查询，并在反向继续时回到该语句复核命中时的读值。同一 tick 内的多个命中可依次回退。 [语句条件验收](VERDI_GAP_TODO.md#长期对齐批次-884)

在 `launch.json` 中设置 `breakpointProject` 可加载 `.waveproj` 保存的断点。开启 `breakpointCollectionReads` 后，项目中的信号沿和一次性绝对或相对时间断点可以查询未采集的集合元素。Verilator 的时间条件在目标 tick 的槽末样本上求值。反向继续会复核同一槽内命中的条件读值，并恢复本次停点的断点组。 [波形项目断点验收](VERDI_GAP_TODO.md#长期对齐批次-885)

周期相对断点以会话启动时的 tick 为相位起点。Verilator 在首个周期的槽末判断条件。首次为真后按固定周期继续，首次为假则停止该断点的周期触发。跳过次数只消耗已采到的周期，首周期条件缺少采样时会报告诊断。反向继续会恢复首周期判断和跳过计数，并复核影响周期的实时查询值。 [周期条件验收](VERDI_GAP_TODO.md#长期对齐批次-886)

支持精确定时的 Verilator harness 在槽末 snapshot 声明 `timeBreakpoints: true`，并以 `nextEditableTick` 报告下一次常规事件。如果断点 tick 在当前槽末和下一次常规事件之间，Workbench 发送 `advance-to <tick>`。harness 将模拟时间推进至目标并返回槽末样本，保留下一次常规事件及其 `nextEditableTick`。与常规事件同 tick 的断点使用常规推进，先执行同槽计划编辑及 HDL，再判断槽末条件。反向回放按原波形样本的时间重新请求空闲槽并核对停点。没有声明该能力的 Verilator harness 仍依赖普通采样。 [驱动示例](test/fixtures/trace/verilator_collection_edit.cc) · [定时验收](VERDI_GAP_TODO.md#长期对齐批次-887)

Verilator harness 同时声明 `timeSlotEntryBreakpoints: true` 时，项目中的整数 tick 定时断点改在槽入口求值。驱动处理 `advance-entry <tick>`，推进仿真时间并回传 `timeSlotEntry: true` 及求值前的 snapshot。入口 snapshot 省略 `nextEditableTick`。在该入口可以查询集合。继续后，常规槽由 `advance` 或 `advance-edits` 执行，空闲槽由 `advance-to` 完成。实时波形在槽完成后记录该 tick。反向继续可以从同 tick 的槽末停点退回槽入口，也可以复核在槽入口执行的首次周期条件查询。 [槽入口验收](VERDI_GAP_TODO.md#长期对齐批次-888)

支持入口保存的驱动同时声明 `timeSlotEntryCheckpoints: true`。在这一暂停点执行 **Wave Workbench: Save Simulation Checkpoint**，驱动处理 `checkpoint-entry <file>`，保存上一已完成槽的模型及驱动状态。驱动可用 `checkpoint_entry_command` 临时切回保存时钟，前提是进入当前槽时只推进仿真时间，输入、定时编辑和 HDL 求值均留到继续时执行。用 `checkpointPath` 重开后，Workbench 重新进入目标槽并核对采样，继续时执行保存的计划。启用 `reverseReplay` 可回到该检查点的槽入口。 [驱动接口](native/verilator_checkpoint.h) · [入口检查点验收](VERDI_GAP_TODO.md#长期对齐批次-891)

启用 `reverseReplay` 的 Verilator 会话也可以在活动语句入口保存。Workbench 从保留的槽末检查点重放到前一已完成槽，将模型、语句序号和本槽的 Deposit 一起写入档案。用 `checkpointPath` 重开时，Workbench 按原顺序重建语句事件和 Deposit，并核对执行序列、采样、调用栈和局部变量。重开后的反向调试从已存的语句开始，运行期间需要保留检查点目录。 [语句检查点验收](VERDI_GAP_TODO.md#长期对齐批次-892)

在启用 `reverseReplay` 的 Verilator 启动配置中设置 `"persistReplayHistory": true`，保存检查点时会同时保存已有的波形、语句记录、编辑和断点历史。用 `checkpointPath` 和 `reverseReplay` 重开后，可反向越过保存点，回到档案中的会话起点。源码和函数断点在启动时重新绑定同一定义后恢复历史命中。归档应保留完整目录，包含 `replay.jsonl.gz` 和 `replay-anchor`，早期档案中的 `replay.jsonl` 也可读取。 [反向历史验收](VERDI_GAP_TODO.md#长期对齐批次-893) · [压缩和服务验收](VERDI_GAP_TODO.md#长期对齐批次-894)

启用历史归档后，保存时还会将当前保留的最多八个中间检查点写入 `replay-checkpoints`。这些检查点按 `replayCheckpointInterval` 生成。重开后，反向调试从能复核目标的最近检查点开始。有更早的断点条件证据需要核对时，会选择该证据之前的检查点。反向后另存分支，新档案包含分支仍可到达的检查点。 [中间检查点验收](VERDI_GAP_TODO.md#长期对齐批次-895)

启用历史归档的 Verilator 调试会将超出 2,048 条内存事件缓冲的执行记录和语句采样分块写入磁盘。保存时，这些记录随压缩档案保存。重开后可从早期源码断点恢复语句位置及相关 Deposit。旧档案仍按原有的事件覆盖范围回放。 [长语句记录验收](VERDI_GAP_TODO.md#长期对齐批次-896)

将 Verilator 工程移到新目录后，可在标准 `launch.json` 设置新的 `cwd`、`program`、`checkpointPath` 和 `"relocateCheckpoint": true`。同一可执行文件可以位于新路径。原 `cwd` 下的 `stimulusFiles` 按原相对位置核对内容，目录外的文件继续按原绝对路径核对。所有 plusargs 仍须一致，因此要随工程迁移的文件应使用相对参数。原目录下的源码位置会映射到新 `cwd`，源码断点仍校验执行记录里的摘要。此选项适用于能通过相对路径重新打开依赖的检查点驱动。 [工程迁移验收](VERDI_GAP_TODO.md#长期对齐批次-899)

关联数组使用 `depositAssociative` 将各叶路径映射到其一位只读存在采样。暂停时选择数组后可输入 `[-3]` 或 `["a.b x]"][3:0]`。harness 登记字符串路径时使用 JSON 字符串转义，并将空白、点号、方括号和非 ASCII 字符写成小写的 `\uXXXX` 转义，方便命令和波形记录保留同一个键。定时操作沿用提交时解析的键，在该槽开始时按存在位检查键是否可写。 [关联数组验收](VERDI_GAP_TODO.md#长期对齐批次-873)

关联元素也可用于 `sv:` 断点条件，例如 `TOP.named_values["a.b x]"][7:4] == 4'h4`。整数键可以来自有符号采样值。harness 可在 `associativeDefaults` 按容器提供缺席键的 HDL 默认位串，供条件读取已登记的缺席键。条件绑定需要预先登记常量键，动态下标超出登记范围时按 X 读取。 [断点验收](VERDI_GAP_TODO.md#长期对齐批次-874)

字符串下标也可以取自采样变量。在 VS Code 的 Watch 输入 `sv: TOP.named_values[TOP.name_key]` 可查看当前元素的二进制位串，输入 `TOP.name_key` 可查看带引号的键值。同一个元素表达式可用于 `sv:` 断点。在 Deposit 的元素选择框输入 `[TOP.name_key][3:0]` 可修改当前键的低四位，定时编辑沿用提交时解析出的键。

harness 在槽末的 `stringKeySamples` 中将 HDL 字符串路径映射到 `values` 里的只读载体。载体总宽度在会话内固定，包含 16 位高位优先的字节长度、UTF-8 内容和补齐到总宽度的零位，最多 4096 位。它随普通采样一起记录和核对回放。加载 `verilatorTree` 时，Workbench 使用树中已有的 HDL 声明，并从 harness 补充树中缺少的采样类型。 [字符串键夹具](test/fixtures/trace/verilator_collection_edit.cc) · [验收](VERDI_GAP_TODO.md#长期对齐批次-875)

对于原始 HDL 字节串，`stringKeySamples` 的值可以提供 `signal` 和 `encoding: "bytes"`。具有原始字节键的字符串数组同时在 `associativeCatalogues` 声明 `stringEncoding: "bytes"`。载体保留原字节，键路径用 `\u00ff` 一类转义表示单个字节。Watch、断点和 Deposit 接受八进制字节转义，例如 `"\377."`。输入的普通 Unicode 文本按 UTF-8 编码，因此 `"ÿ."` 对应另一个键。 [原始字节键验收](VERDI_GAP_TODO.md#长期对齐批次-881)

要在仿真运行中发现新键，harness 在首个槽末采样的 `associativeCatalogues` 声明容器路径、`key` 类型（`integer` 或 `string`）及 `element` 的 signed 和 packed 边界。声明在会话中固定，即使数组最初为空也可在运行前绑定断点。每个槽末都要枚举这些容器的所有当前键，在 `depositAssociative`、`depositSignals`、`sampleShapes` 和相应的 `depositRanges` 中登记新键。已登记的键保留相同的存在位路径，删除后将存在位采为 0、波形采为 X。Watch 和断点通过 `associativeDefaults` 读取缺席键的 HDL 默认位串。

新键会进入完整实时波形查看器和暂停时的 Deposit 选择器。使用 `checkpoint_command` 与 `restore_checkpoint` 时，harness 随模型保存并恢复已发现的键。回放逐槽核对键身份和采样值。 [在线发现示例](test/fixtures/trace/verilator_collection_edit.cc) · [验收](VERDI_GAP_TODO.md#长期对齐批次-876)

单线程 Verilator 5.054 模型可在同一个求值线程上使用 `VerilatorThreadRandomState{model}`。保存时把它传给 `checkpoint_command`，恢复时按同一顺序传给 `restore_checkpoint`。经过验证的场景包括线程级 `$urandom` 和 `$urandom_range`。C++ 驱动有自己的随机数生成器时，可把生成器状态编码成字符串并作为驱动字段保存。示例同时恢复 `std::mt19937` 和 RTL 线程随机状态。[随机状态接口](native/verilator_random_checkpoint.h) · [驱动示例](test/fixtures/trace/verilator_random_replay.cc)

通过 DPI 读取只读二进制输入时，可将 `CheckpointInputFile` 作为驱动字段传给保存和恢复接口，并在 `stimulusFiles` 声明对应文件。恢复进程打开该文件并定位到已保存的字节偏移。Workbench 以文件内容摘要核对输入。若 DPI 调用把结果留到下一拍消费，驱动还需保存待消费值及其有效状态。示例覆盖待消费字节、跳过请求和 EOF。[文件游标接口](native/verilator_file_checkpoint.h) · [DPI 驱动示例](test/fixtures/trace/verilator_dpi_replay.cc)

异步输入可在首次运行时按仿真实际接收的顺序记录。每行写入三个用空白分隔的十进制整数，依次为交付 tick、从零开始的连续序号和无符号 64 位值。记录完成后，把文件加入 `stimulusFiles`，并把 `RecordedInputReplay` 传给保存与恢复接口。驱动在每个相关槽反复调用 `take(tick)` 直到该槽的输入取完。相同 tick 的输入按记录顺序交付，漏过应交付的 tick 会报错。[异步输入回放接口](native/verilator_input_replay.h)

对于由驱动控制的二进制输出，DPI 函数可把字节追加到 `CheckpointOutputBuffer`。驱动把该缓冲区传给保存和恢复接口，在命令循环调用 `exportCommand()`，并在 live snapshot 声明 `bufferedOutput: true`。每个仿真进程各自维护一份内存缓冲区，保存和恢复均包括当前输出前缀。驱动可将滚动输出签名作为采样值，以便回放时逐槽核对。暂停后执行 **Wave Workbench: Export Buffered Simulation Output**，选择现有目录中的新文件名。回放使用同一个命令导出已恢复位置的前缀。该接口适用于接入 harness 的单路追加流和支持硬链接的本地文件系统。[输出缓冲接口](native/verilator_output_checkpoint.h) · [DPI 驱动示例](test/fixtures/trace/verilator_output_replay.cc)

大输出可使用同一头文件里的 `CheckpointOutputFile`。在 `main()` 中创建实例，把它作为驱动字段传给保存和恢复接口，在 live snapshot 同时声明 `chunkedOutput: true`、`bufferedOutput: true` 和 `persistentCheckpoints: true`。Workbench 启动时提供该仿真进程的私有临时目录。驱动每写满 1 MiB 就封存一块，检查点状态文件仅保存未写满的尾块和完整块的数量。自动检查点通过硬链接复用完整块。手动保存的检查点包含自有的 `output/*.bin` 数据，归档和迁移时需保留整个检查点目录。Workbench 在恢复时按块顺序校验 SHA-256。导出仍使用同一个暂停态命令，逐块写入新文件。[分块输出接口](native/verilator_output_checkpoint.h) · [DPI 驱动示例](test/fixtures/trace/verilator_output_replay.cc)

使用本地 Unix 域套接字与 DPI 驱动交互时，可在标准 `launch.json` 设置 `"externalServiceSocket": "service.sock"` 和 `"reverseReplay": true`，相对路径以 `cwd` 为基准。驱动调用 `ExternalExchange::request(tick, bytes)`，将该对象作为检查点字段，并在槽末快照返回 `nextExternalOrdinal`。服务端每行接收一个 UTF-8 JSON 对象，字段为从零起算的 `ordinal`、十进制字符串 `tick` 和小写十六进制 `request`。用一行 JSON 返回相同的 `ordinal` 和小写十六进制 `response`，每条请求或回复上限均为 64 KiB 原始字节。

Workbench 在调试进程外保留交换记录。验证候选进程和重复经过已执行时间槽时，按 tick、序号和请求内容复用回复。继续到第一条新请求时才向服务发送下一笔交换。空闲连接关闭后，新请求会建立连接。若服务在发送请求后断开，或 4 秒内没有返回完整回复，会以结果未知结束该运行。该接口覆盖经驱动接入的同步请求和回复。[交换接口](native/verilator_external_exchange.h) · [DPI 驱动示例](test/fixtures/trace/verilator_external_replay.cc)

要跨 VS Code 会话恢复，请在首次启动时配置 `"externalExchangeJournal": "exchange-log"`，路径相对于 `cwd` 并指向一个新目录。用 **Wave Workbench: Save Simulation Checkpoint** 保存暂停点。带持久交换日志的检查点包含 `external-exchanges.jsonl.gz`，其中保存当前会话已知的完整请求、回复和推送批次。离线恢复时设置 `checkpointPath`，省略套接字与交换日志选项。更换仿真 `cwd` 时可使用 `relocateCheckpoint` 校验移后的输入。启用历史归档时，可反向回放到原会话起点。仿真到达归档边界后的第一笔交换时会提示需要原服务和日志。

要在线继续或读取保存之后才写入的回复，请使用原来的套接字和交换日志。旧检查点也使用此方式。Workbench 在发送前为序号创建独占占位记录，并在回复交给仿真前持久化请求和回复。服务端可从每笔新增请求读取稳定的 `journalId` 与 `ordinal`。若宿主重启时只找到占位记录，恢复进程仍可回放已完成的前缀，到该笔请求时以结果未知停止。未配置日志的会话使用内存记录和自动检查点。 [离线恢复验收](VERDI_GAP_TODO.md#长期对齐批次-898)

服务端支持按 `journalId` 和 `ordinal` 读取已完成交换时，可在启动项设置 `"externalExchangeLookup": true`。Workbench 遇到有占位记录的序号，会发送仅含 `lookup: true`、`journalId` 和 `ordinal` 的只读查询。服务端已持久保存原交易时，返回 `lookup: "completed"`，原始 `journalId`、`ordinal`、`tick`、`request` 和 `response`。若尚无已完成记录，返回 `lookup: "unknown"` 及原查询标识。Workbench 校验标识、tick 和请求字节，持久化回复后继续仿真。服务报告未知、回复不匹配或超时时，仿真保留交换记录并停在该请求处。已完成的本地记录可直接用于后续回放。

服务端也可在已连接的 Unix 域套接字上发送独立的 JSON 行 `{"push":"ff00"}`。驱动在选定的仿真 tick 调用 `ExternalExchange::collect(tick)`，宿主发送带 `collect: true` 的交换帧，服务端用对应序号和空 `response` 确认。确认前收到的推送按连接顺序一起交给驱动，确认后收到的归入下一次收集。每批最多 64 KiB，包含每条消息的四字节大端长度前缀。空消息和空批次分别记录。已确认批次可从交换日志跨进程回放。服务端若要支持丢失确认后的查证，需返回 `collect: true` 及同样编码的原始批次。未确认的推送仍在宿主内存中，连接带着未收集数据断开时报告错误。[推送收集接口](native/verilator_external_exchange.h)

兼容服务可用 `"externalPushResume": true` 启用断线恢复。首次启动需要新建交换日志，后续恢复使用同一选项和日志。服务给每个推送增加从 1 起连续递增的 `sequence`。Workbench 的每笔收集请求带上上次持久化的 `pushAfter`，初值为 0。服务重发游标之后属于该批次的完整消息，并在确认中返回最后一条的 `pushThrough`。空批次回传原游标。服务必须以 `journalId` 和 `ordinal` 识别同一收集，重试时保持原 tick、消息顺序和批次结束序号。Workbench 在一笔收集中遇到断线时自动重连一次，继续使用原收集标识。宿主重启也能从日志里的保留记录重新发起同一收集。序号跳变或确认游标不匹配会终止运行。

Verilator harness 可在选定赋值之前调用 DPI 探针。探针先发出有序的 `assignment-entered` 事件，再调用 `statement_pause` 提供该位置的信号快照。harness 在初始快照声明 `statementEntryEvents: true` 和 `interactiveStatements: true`。使用匹配的 `executionLog` 可以绑定 VS Code 源码断点，条件读取赋值前的信号值。**Step Into** 推进到下一处带探针的赋值，**Step Over** 推进到当前槽结束或后续启用的断点。暂停期间 Variables 显示探针采样，实时波形保留到最近一次已提交槽。完成当前槽后可保存检查点。[暂停接口](native/verilator_statement_pause.h) · [驱动示例](test/fixtures/trace/verilator_statement_pause.cc)

开启 `reverseReplay` 后，从源码执行 **Reverse Simulation to Source Line** 可回到较早的探针，也可在当前 tick 从后一个探针回到前一个。Workbench 从早于目标槽的已提交检查点启动候选进程，核对之前的槽末样本以及目标槽到赋值入口为止的执行序列和探针采样。校验成功后，候选进程停在赋值之前，可从该处继续单步。DAP 返回 `pauseTiming: "statement-entry"`。

使用 `editable_statement_pause` 的 Verilator harness 可以在赋值入口开放即时 Deposit。探针在暂停快照中报告 `statementDeposits: true` 和允许写入的路径。继续使用 **Deposit Verilator Signal** 或 Variables 右键操作，改值会在同一语句停点回读，并在恢复执行后由该槽的 RTL 消费。Workbench 按语句事件序号重放写入。实时波形在该槽执行完毕后提交样本，持久检查点在槽末保存。 [探针接口](native/verilator_statement_pause.h) · [语句停点示例](test/fixtures/trace/verilator_statement_pause.cc)

探针也可在 `frameLocals.editable` 中列出可写的自动任务局部变量。在 Variables 的 Locals 中使用 **Deposit Verilator Local**，按变量位宽输入二进制值。命令绑定当前任务与语句序号，同名变量处在另一个调用或语句时需要重新选择。反向执行会在活动调用中恢复原先的写入。 [自动任务夹具](test/fixtures/trace/verilator_statement_pause_tb.sv)

槽内 Deposit 的下标也可引用当前任务的局部变量。探针在 `frameLocals.shapes` 中提供其类型及 packed 边界。例如四位有符号 `local_index = -1` 时，`[local_index + 2]` 解析到目标位 `[1]`。反向恢复沿用写入时解析的位号。

槽内探针也可以开放定长 unpacked 数组的叶元素。可先用局部变量选择行，再用另一个已采样元素的位计算列。每次写入绑定当前语句序号。反向回放在重放写入前核对声明和原始采样，再按记录顺序恢复该语句内的写入。 [语句停点验收](VERDI_GAP_TODO.md#长期对齐批次-871)

语句快照还可提供动态数组长度、队列长度、关联键存在位及字符串键采样。插入、删除和重建后的探针各自采集对应语句入口的状态。若需在启动时绑定读取关联数组的源码条件，首个槽末快照要声明该数组的 `associativeCatalogues`，语句快照提供该停点的目录和样本。暂停时可修改已存在的元素，反向回放会以原语句位置核对集合声明、值和每次写入。 [槽内集合验收](VERDI_GAP_TODO.md#长期对齐批次-877)

多维 packed 目标在 `depositRanges` 或 `forceRanges` 中按 HDL 声明顺序列出各维边界，例如 `[[1,0],[-1,0]]`。对该信号输入 `[1]` 选中外层元素，输入 `[1][-1]` 选中单个位，输入 `[1][-1:0]` 选中内层切片。坐标可以引用采样位和当前任务的局部变量。Workbench 按声明位序核对回读，反向回放使用已解析的 HDL 路径。 [驱动示例](test/fixtures/trace/verilator_statement_pause.cc)

在具备槽内探针和匹配 `executionLog` 的会话中，**Step Back** 按执行顺序回到上一个已记录的赋值入口，可跨越没有探针的时间槽。到达最早的赋值入口后，下一次 **Step Back** 回到前一个已提交时间槽。配置 `clock` 时，**Step Back** 使用采样的时钟上升沿。

可用 `node scripts/verilator-execution.mjs generate-verilator-live MAPS_JSON NEW_OUTPUT_DIRECTORY SCALE` 为执行映射选中的赋值生成探针。编译时先加入生成的 `wave_workbench_probe.sv`，再用生成目录中的源码替换相应输入文件，并链接 `native/verilator_execution.cc`。把生成的 `execution-source.jsonl` 配置为 `executionLog`。单线程 harness 在初始化求值完成后通过 `wave_workbench_set_statement_sampler` 提供槽内快照，并使用执行状态接口保存和恢复事件序号。槽末仍由 harness 提供提交采样。生成器把静态和带索引 generate 的执行位置传给探针，例如 `TOP.indexed_tb.lane[2]`。可以在执行映射内选择需要记录的实例。

生成器也可在 task 或 function 内为选定赋值生成入口探针。若要在 VS Code 的 **Call Stack** 中查看同步调用链，在调用前用 `wave_workbench_call_enter(caller, callee, file, line, column)` 记录原始源码中调用的位置，并在返回后用 `wave_workbench_call_leave(callee)` 成对退出。嵌套调用中的 `caller` 与当前帧的 `callee` 对应。停在带探针的赋值时，栈顶显示当前语句，后续帧可跳转到各级调用位置。反向回放会核对探针值和调用链。Variables 继续显示探针选中的信号。该接口支持在同一时间槽内返回的同步调用。

使用自动调用探针时，在 Verilator 的 `wave_execution_map` 请求中设置 `"captureCalls": true`，并把返回的映射传给 `generate-verilator-live`。生成器可在同一模块内为指向所选赋值的独立 task 调用和简单赋值右侧的直接 function 调用插桩。实参支持简单变量和字面量，调用位置来自原始源码。可继续用此前的显式标记方式记录其他同步调用点。跨时间槽、递归和无法确认调用点的调用留待其他调试能力覆盖。

在同一个请求中设置 `"captureLocals": true`，可在选定的 task 或 function 赋值入口采样当前帧内可见的 packed 整数型参数和局部变量。暂停后在 VS Code 的 **Locals** 中查看等位宽二进制值，也可在 **Debug Console** 直接输入变量名。嵌套块中的同名声明优先。Step Back 校验和恢复入口处的局部值。单处探针最多采集 64 个局部量，每个最多 4096 位。当前范围为正在执行的帧。

源码断点条件可以用 `state == 1011 && TOP.value == 0` 同时检查当前帧局部变量和采样信号。日志断点中的 `{state}` 使用该入口处采样的局部值。条件使用相同位宽的四态掩码，`?` 匹配任一位。断点所在行的各个已选入口都需要能解析表达式。局部变量条件需要由当前生成器写出位宽的 `executionLog`。开启 `reverseReplay` 后，**Reverse Continue** 可回到仍启用的源码断点上一次实际命中的赋值入口，包含同一个 tick 内较早的命中。

使用 `sv:` 前缀可让断点条件按 SystemVerilog 整数表达式求值，例如 `sv: (state + 4'd1 == 4'h8) && ($tick == 1 || $tick == 5)`。支持括号、四态比较、逻辑、位运算、移位及基本整数算术。新生成的 Verilator 局部量映射保留声明中的符号和一维 packed 下标，可用 `sv: delta[index] && delta < 0`。断点表达式的越界位选求值为 X。缺少符号信息的操作数按无符号向量参与运算。原有掩码条件仍可直接输入。

用当前 VPI 源码重建 VCS 运行程序后，启动时 Watch 的信号和暂停后通过 **Add Sampled Signal** 加采的信号都可在 `sv:` 条件中使用 VPI 提供的符号和 packed 声明范围。多维示例为 `sv: tb.dut.matrix[2][tb.dut.index+:2] == 2'b10`。VPI 提供各维范围且总位宽与采样匹配时，断点按 HDL 下标取值，最多支持八个 packed 维度。

VCS 的静态 unpacked 数组按完整 HDL 坐标采样，例如 `tb.dut.rows[2][-1]`。常量下标可以直接取已采样元素。使用动态下标时，先采齐该条件可能选到的元素。例如 `tb.dut.rows[2][tb.dut.col]` 只需采齐第 2 行的列。条件按所选元素的 packed 声明取位，数组越界时使用该元素类型的默认无效读取值。

Verilator harness 的启动或附加配置可通过 `verilatorTree` 指定同一次构建的 elaboration `.tree.json`。调试器读取配套的 `.tree.meta.json`，用完整信号路径和采样位宽绑定声明。源码断点和采样断点都可使用绑定信号的符号与一维下标。例如 `sv: TOP.lane[0].delta[TOP.index] && TOP.lane[0].delta < 0`。

构建流程可在链接后运行 `node scripts/verilator-execution.mjs seal-live-build EXECUTABLE TREE_JSON NEW_MANIFEST_JSON`，记录同一构建的可执行文件、声明树和伴随元数据的 SHA-256。在 `launch.json` 同时设置 `verilatorTree` 和 `verilatorBuildManifest`，启动时校验三个文件，附加时用正在运行的 harness 启动时记录的摘要校验。文件路径可随构建产物迁移，摘要须匹配。生成清单时由构建流程负责传入配套文件。

需要在同一配置中使用 `executionLog` 时，生成清单的命令追加 `--execution-log SOURCE_JSONL`。启动和附加都会在绑定源码断点前校验映射文件的完整内容。已有清单可继续用于声明校验，配置 `executionLog` 时须生成包含该映射摘要的新清单。

对于 Verilator 的静态 unpacked 数组，harness 使用 HDL 元素名采样，例如 `TOP.rows[2][-1]`。配套的 `verilatorTree` 提供声明范围，动态下标要求采齐条件可能选到的元素。条件 `sv: TOP.rows[TOP.row][TOP.col][2][-2+:2] == 2'b10` 先选数组元素，再按其 packed 声明切片。越界时，Workbench 按声明将 `logic` 元素读为 X、`bit` 元素读为 0。VCS 和 Verilator 均支持最多八个静态 unpacked 维度，此条件需要指定全部 unpacked 下标。

一维 packed 信号也可以在 `sv:` 中使用固定部分选择 `bus[7:4]` 和索引部分选择 `bus[index +: 4]`、`bus[index -: 4]`。固定范围的方向须与声明一致。固定上下界与索引选择的宽度须为常量整数。部分越界时，范围内的位保留原值，越界位填 X。

Verilator 的多维 packed 信号和已采集的局部变量可按声明顺序取位，例如 `sv: TOP.matrix[TOP.row][TOP.col]`。只指定外层索引时，结果是该位置剩余维度的位向量，例如 `TOP.matrix[3]`。动态索引可使用负数，越界或含 X/Z 的索引返回等位宽的 X。此语法需要 `verilatorTree` 或局部探针映射中的维度信息，最多支持八个 packed 维度。

多维 packed 条件也支持在最后一维选择中使用固定范围或 `+:`、`-:`，例如 `TOP.matrix[TOP.row][TOP.col+:3]`。外层范围 `TOP.matrix[2:3]` 保留所选元素的全部内层位。结果为无符号向量，按所选维度的声明顺序排列，越界元素按完整元素位宽填 X。部分选择后即结束下标链，结果最多 4096 位。

同一行有多个已映射赋值时，可在目标赋值开头使用 VS Code 的 **Inline Breakpoint**。调试适配器向编辑器提供该行可绑定的列，各内联断点可使用独立的条件和命中次数。普通行断点覆盖该行所有已映射赋值。VCS 原生 UCLI 适配器使用行断点。[Debug Adapter Protocol](https://microsoft.github.io/debug-adapter-protocol/specification#Requests_BreakpointLocations)

在支持检查点的 Verilator 启动配置中设置 `"reverseReplay": true`，可使用 VS Code 的反向单步、反向继续和波形右键菜单 **从此处反向调试仿真**。反向单步默认回到上一采样时间槽。配置 `clock` 后回到上一次已采样的 0→1 边沿。反向继续查找当前仍启用的断点上一次实际命中的位置。再早时回到会话开始的检查点。波形菜单支持已采样的时刻、信号变化及位边沿。

Workbench 选取目标槽或更早处最近的可用检查点，逐槽核对回放采样。默认每 1024 个采样槽保存一次临时检查点，可在 `launch.json` 用 `replayCheckpointInterval` 调整。会话保留启动检查点和最近八个中间检查点。有序事件模式选取目标槽之前且事件记录仍可核对的中间检查点，其余情况从启动检查点重跑。

有序事件的 harness 需要保存和恢复 **下一条执行事件的序号**，并在槽末快照返回 `nextEventOrdinal`。恢复后的首个快照直接报告检查点的序号和采样，后续 `advance` 从该序号继续。使用原生探针时，可用 `wave_workbench_execution_checkpoint` 取得序号状态，保存其中的两个字段，并在恢复时调用 `wave_workbench_restore_execution`。Workbench 会保留检查点之前已记录的事件，并逐槽比较之后的事件序列和波形。

Workbench 验证到目标位置后才切换仿真进程，并将实时波形保留到目标槽。继续运行时，波形从该槽追加。回放期间可用暂停按钮取消操作。此模式需要每个观测时间槽对应独立 tick，定位精度为槽末采样。

Verilator harness 提供有序执行事件且启动配置包含匹配的 `executionLog` 时，可从 RTL 编辑器执行 **Reverse Simulation to Source Line**。Workbench 按事件顺序找到该行上一次执行的位置，核对源码摘要及目标槽的事件序列，再跳到对应赋值的列。连续执行可在同一个槽内查看更早的赋值。调试器的时间、变量和波形继续显示该槽末的状态。

打开同一次运行或参数一致的归档波形，在目标时刻或信号行右键选择 **从此处反向调试仿真**。按时刻回退使用波形的物理时间。按信号回退从当前仿真时刻查找上一次变化，单比特行也可选上升或下降沿。命中后游标定位到 VCS 报告的时间。VCS 可在信号变化时暂停，而绝对时间回退可停在该时刻待提交的 NBA 之前。此后端使用 VCS 原生变量和线程，实时采样查看器仍使用 `vcs` 后端。

在「断点」面板新增函数断点并填 `tb.dut.q == 0010` 可以按采样值暂停。源码断点的定位来自 RTL 执行事件，变量视图展示暂停时间槽结束时的采样。停止启动的调试会话会关闭仿真，结束附加调试会保留原仿真。原有 Trace Live Signal 和 MCP 可查询同一在线会话。

在线会话启动或附加时，VS Code 底部打开「实时波形」。可在「信号」菜单选择已采样的信号。默认从仿真起点显示到最新采样，时间轴随仿真向右扩展。缩放或点击时间轴可检查历史，勾选「跟随最新」回到自动增长视图。长时间运行时，早期采样存入当前会话的临时文件。大范围显示采样概览，放大可读取原始采样，历史游标查询也使用原始采样。
