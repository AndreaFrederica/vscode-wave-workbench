# RTL Trace fixture

The testbench connects a two-requester arbiter to a Verilator harness. The
fixture covers combinational dependencies, generated instance paths, bit
selects, explicit and shorthand port connections, nonblocking assignments,
register hold, asynchronous reset, and two continuous drivers on one net.

From this directory, build either or both configurations with Verilator 5.054:

~~~sh
for target in hart0 hart1; do
  mkdir -p "$target"
  if [ "$target" = hart1 ]; then
    set -- +define+TRACE_PREFER_HART_1
  else
    set --
  fi
  verilator --json-only --top-module trace_tb --Mdir "$target" "$@" trace_tb.sv
  for format in fst vcd; do
    verilator --cc --exe --build "--trace-$format" --top-module trace_tb \
      --Mdir "$target/obj_$format" "$@" trace_tb.sv sim.cc
    (cd "$target" && "./obj_$format/Vtrace_tb")
  done
done
~~~

The simulation takes these paths in both waveform formats.

| Tick | Event | hart0 target owner / valid | hart1 target owner / valid |
| --- | --- | --- | --- |
| 1 | Reset while clock rises | 0 / 0 | 0 / 0 |
| 3 | Both requests accepted at a rising edge | 0 / 1 | 1 / 1 |
| 5 | Request present with accept low | 0 / 1 | 1 / 1 |
| 7 | Hart 1 accepted at a rising edge | 1 / 1 | 1 / 1 |
| 8 | Reset while clock falls | 0 / 0 | 0 / 0 |

Set `WAVE_TEST_RTL_TRACE` to this directory and run `npm test` from the repository
root to check the waveform values and generated instance paths.

## Feedback and missing samples in a time trace

Copy `time_feedback_tb.sv` to a scratch directory and run:

~~~sh
printf '%s\n' time_feedback_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top time_feedback_tb -f sources.f -o simv
./simv
~~~

Open `time_feedback.vcd` with `wave_open`, then attach `simv.daidir` with
`wave_design_attach`. Call `wave_trace_context` with `filelist` pointing to
`sources.f` and these arguments:

~~~json
{
  "signal": "time_feedback_tb.q",
  "tick": "3",
  "historyStart": "0",
  "maxDepth": 1,
  "followContinuations": 0,
  "output": "paged"
}
~~~

The first response reports two pending time points. Pass its
`continuationCursor` to `wave_trace_resume` with `followAllContinuations: true`,
`output: "paged"`, `format: "mermaid"` and `detail: "full"`. Read
`feedbackEdges`, `gaps`, `mermaid`, and `report` using `wave_trace_graph_page`.
The time graph marks the closure of the feedback loop at ticks 0 and 3. The
undumped `hidden` signal keeps coverage partial after the pending queue empties.

## Procedural case inside

Copy `case_inside_tb.sv` to a scratch directory and build it with VCS.

~~~sh
printf '%s\n' case_inside_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top case_inside_tb -f sources.f -o simv
./simv
~~~

Use the modified VIDE server. Open `case_inside.vcd`, attach `simv.daidir`,
and pass `sources.f` as `filelist` to `wave_trace_drivers`,
`wave_trace_loads`, and `wave_trace_context`. Static Drivers of
`case_inside_tb.q` include all three writes. Loads of `case_inside_tb.sel`
include the selector dependency of each write.

For each timed query, set `historyStart` to two ticks before `tick`, use
`output: "paged"`, and request `format: "mermaid"` and `detail: "full"`.
Read the `nodes`, `edges`, `mermaid`, and `report` sections with
`wave_trace_graph_page`.

| Signal | Tick (ns) | Selector | Data source |
| --- | ---: | --- | --- |
| `q` | 3 | `0101` | `a`, first matching range |
| `q` | 7 | `0111` | `b`, wildcard label |
| `q` | 11 | `10z1` | `a`, first of two matching labels |
| `q` | 15 | `1x01` | `c`, default |
| `q` | 19 | `10z0` | `b`, wildcard label |
| `q` | 23 | `0010` | `c`, default |
| `signed_q` | 3 | `0001` | `c`, after the later unsigned label sets the comparison type |

The clock and selector remain in each time graph. The report for tick 15
shows both label groups evaluating to X and the default write taking effect.

## Procedural case comparison type

Build `case_common_type_tb.sv` with the same VCS options, replacing the source
and top names. Open `case_common_type.vcd`, attach `simv.daidir`, and query
`wave_trace_context` with the generated filelist and a two-tick history.

| Tick (ns) | Selector | `q` (case) | `qz` (casez) | `qx` (casex) |
| ---: | --- | --- | --- | --- |
| 3 | `1111` | `b` | | |
| 7 | `10z1` | Missing label observation | `a` | `a` |
| 11 | `1x01` | `d` | `c` | `a` |
| 15 | `10z0` | | `b` | `b` |

The undumped eight-bit unsigned `late_label` sets the comparison type for
`q`. At tick 3 the earlier labels compare against a zero-extended selector,
and `late_label` contributes no time edge. At tick 7 the preceding labels
fail, and the graph reports `waveformMissing` for `late_label` and partial
coverage. At tick 11 the ordinary case matches an explicit X in its label.

## Parameterized generate branches

Two instances of the same module select different branches of a named
`if/else` and `case`. The negative instance also exercises an assignment in a
nested generate block. The same pair exposes unnamed branches through
`probe_positive` and `probe_negative`. `probe_inline` puts both unnamed
branches on one source line.

~~~sh
verilator --json-only --top-module generate_tb \
  --json-only-output generate.tree.json \
  --json-only-meta-output generate.tree.meta.json generate_tb.sv
verilator --binary --timing --trace-vcd --top-module generate_tb \
  --Mdir generate_sim generate_tb.sv
./generate_sim/Vgenerate_tb
~~~

Set `WAVE_TEST_GENERATE` to the directory with these files to run the
specialization regression. Open the VCD with the JSON files beside it. At tick
11, `generate_tb.positive` is 1 from `p.a` and `generate_tb.negative` is 0 from
`n.b`. The case outputs select the opposite inputs.

For the KDB check, run the following commands in a separate scratch directory
with a copy of `generate_tb.sv`.

~~~sh
vcs -full64 -kdb -sverilog -debug_access+all -timescale=1ns/1ns -top generate_tb generate_tb.sv -o simv
./simv
~~~

Attach `simv.daidir` to `generate.vcd` and select a file list containing
`generate_tb.sv`. Driver, Load and time queries follow `probe_positive` to
`p.a` at tick 5 and `probe_negative` to `n.b` at tick 10. KDB reports both
`probe_inline` candidates because the two branches share source line 43.
The Verilator tree provides a column and resolves `probe_inline` to `a`.

### VCS anonymous generate loops

Copy `anonymous_generate_loop_tb.sv` to a scratch directory and build it with
the Verdi PLI enabled. The same run writes FSDB and VCD.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
vcs -full64 -sverilog -kdb -debug_access+all -top anonymous_generate_loop_tb \
    +define+WITH_FSDB -P "$pli/novas.tab" "$pli/pli.a" anonymous_generate_loop_tb.sv -o simv
./simv
printf '+define+WITH_FSDB\nanonymous_generate_loop_tb.sv\n' > sources.f
~~~

Set `WAVE_TEST_VCS_ANONYMOUS_LOOP` to the build directory and
`WAVE_WORKBENCH_VIDE_PATH` to the modified VIDE server. The regression in
`test/mcp-headless.test.js` verifies both waveforms, including a trace rooted
at a local signal whose VCD variable name includes `genblk1[-1]`. Set
`WAVE_TEST_INDEPENDENT=1` to run against the independent reader and KDB.
The time graph for each output bit reaches the selected source through the
local `intermediate` and `result_value` signals.

### Verilator generate loops

Copy `anonymous_generate_loop_tb.sv` into a scratch directory and into an
`fst` subdirectory. Build each copy with the named waveform and matching
elaboration metadata. Verilator 5.054 needs the LZ4 and zlib development
libraries for the FST build.

~~~sh
top=anonymous_generate_loop_tb
verilator --json-only --top-module "$top" \
    --json-only-output anonymous_generate_loop.tree.json \
    --json-only-meta-output anonymous_generate_loop.tree.meta.json "$top.sv"
verilator --binary --timing --trace-vcd --top-module "$top" "$top.sv"
"./obj_dir/V$top"
printf '%s.sv\n' "$top" > sources.f

cd fst
verilator --json-only -DWITH_FST --top-module "$top" \
    --json-only-output anonymous_generate_loop.tree.json \
    --json-only-meta-output anonymous_generate_loop.tree.meta.json "$top.sv"
verilator --binary --timing --trace-fst -DWITH_FST --top-module "$top" "$top.sv"
"./obj_dir/V$top"
printf '+define+WITH_FST\n%s.sv\n' "$top" > sources.f
~~~

Set `WAVE_TEST_VERILATOR_ANONYMOUS_LOOP` to the parent scratch directory.
The standalone MCP regression verifies both waveform formats with the modified
VIDE server. Roots `result_bus[0]`, `[1]`, and `[2]` reach `src_a`, `src_b`, and
`src_a`, respectively, through separate `genblk1` iterations.

For the single-statement branch variant, add `-DWITH_INLINE_GENERATE` to
both elaboration and simulation commands in each directory. Add
`+define+WITH_INLINE_GENERATE` to each `sources.f` and set
`WAVE_TEST_VERILATOR_INLINE_LOOP` to the parent scratch directory. The two
branches share a source line. The time graphs retain the selected assignment
column and the corresponding source signal for each bit.

### Generate loops without else

Build `generate_without_else_tb.sv` using Verilator JSON and VCD, or VCS KDB
and VCD, with top `generate_without_else_tb`. Attach the matching design and
use a filelist containing `generate_without_else_tb.sv`. At tick 5,
`negative_only[0]` traces via lane −1 and `center_only[1]` via lane 0. Both
reach `data`. A Load trace from `data` reaches only these two output bits.
The other bits have no assignment after specializing the generate loop.
The regression for an absent scope also exercises a true or unavailable
condition, which retains `unresolvedGenerateBranch`.

To check the fixed-delay `initial` writes through both hold intervals, copy
`generate_without_else_tb.sv` to an empty directory and set `repo` to the
Workbench checkout and `WAVE_WORKBENCH_VIDE_PATH` to the matching VIDE binary.
Use Verilator with timing support, a C++20 compiler, Python and `vcd2fst`.

```sh
printf '%s\n' generate_without_else_tb.sv > sources.f
verilator --json-only --timing --top-module generate_without_else_tb -f sources.f
cp obj_dir/Vgenerate_without_else_tb.tree*.json .
verilator --binary --timing --trace-vcd -CFLAGS -std=c++20 -LDFLAGS -pthread \
  --top-module generate_without_else_tb -f sources.f
./obj_dir/Vgenerate_without_else_tb
vcd2fst generate_without_else.vcd generate_without_else.fst
export WAVE_TEST_GENERATE_WITHOUT_ELSE="$PWD"
cd "$repo"
npm run build
node --test --test-name-pattern='same initial writes' test/mcp-headless.test.js
```

`wave_trace_signal` on `generate_without_else_tb.data` at ticks 7 and 11
must identify changes at ticks 5 and 10, on lines 17 and 18 respectively.

### Generate case without default

Run these commands from `test/fixtures/trace` with VCS and Verilator on PATH.

~~~sh
top=generate_without_default_tb
fixture=$(mktemp -d)
mkdir "$fixture/vcs" "$fixture/verilator"
for simulator in vcs verilator; do
  cp "$top.sv" "$fixture/$simulator/"
  printf '%s.sv\n' "$top" > "$fixture/$simulator/sources.f"
done
(
  cd "$fixture/vcs"
  vcs -full64 -sverilog -kdb -debug_access+all -top "$top" "$top.sv" -o simv
  ./simv
)
(
  cd "$fixture/verilator"
  verilator --json-only --top-module "$top" \
    --json-only-output generate_without_default.tree.json \
    --json-only-meta-output generate_without_default.tree.meta.json "$top.sv"
  verilator --binary --timing --trace-vcd -Wno-fatal --top-module "$top" "$top.sv"
  ./obj_dir/Vgenerate_without_default_tb
)
export WAVE_TEST_GENERATE_WITHOUT_DEFAULT="$fixture"
~~~

Use the modified VIDE server and run `npm test` from the repository root.

Bits 0 and 2 trace to `edge_data` at 5 ps via lanes −1 and 1. Bit 1 traces
to `center_data` at 6 ps via lane 0. Load from either input reaches its
corresponding bits. Lane 2 matches none of the case labels. Bit 3 has no
writer or upstream edge. VCS dumps this bit as Z and Verilator dumps it as 0.
An absent scope retains `unresolvedGenerateBranch` when a label matches,
the expression cannot be evaluated, or the operands have different widths.

### Parameter overrides, shared generated nets and packed FSDB fields

`vcs_generate_params_tb.sv` instantiates the same request tree with four
and three inputs. At tick 3 only the four-input tree responds to bit 3.
At tick 5 both trees respond to bit 2, through different leaf branches.
All generated writers address the same `tree.nodes` declaration in each
instance. At tick 2 the five-bit `state` is `11000`. The FSDB field
`state.mode[2]` selects bit 3 of the packed receiver and the `Run` literal
uses the width from `tree_types`.

Run from the repository root with VCS, the Verdi SDK and the modified VIDE
server on the test path.

~~~sh
export WAVE_TEST_VCS_GENERATE_PARAMS=$(mktemp -d)
cp test/fixtures/trace/vcs_generate_params_tb.sv "$WAVE_TEST_VCS_GENERATE_PARAMS/"
(
  cd "$WAVE_TEST_VCS_GENERATE_PARAMS"
  pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
  echo vcs_generate_params_tb.sv >sources.f
  vcs -full64 -sverilog -kdb -nogenid_db -debug_access+all \
    -top vcs_generate_params_tb -P "$pli/novas.tab" "$pli/pli.a" -f sources.f
  ./simv +fsdb+sequential +fsdb+delta
)
npm test
~~~

## Hierarchical reads

The two leaf instances share a declaration. The middle module reads their
internal signals by name and computes their XOR. Build the elaboration tree
and VCD together to verify the independent signal paths.

~~~sh
verilator --json-only --top-module dotted_tb --json-only-output dotted.tree.json \
  --json-only-meta-output dotted.tree.meta.json dotted_tb.sv
verilator --binary --timing --trace-vcd --top-module dotted_tb \
  --Mdir dotted_sim dotted_tb.sv
./dotted_sim/Vdotted_tb
~~~

Open `dotted.vcd` and trace `dotted_tb.q` at tick 5. The left and right
instances produce 1 and 0 from their respective TB inputs. A Load trace
from either leaf's `internal_a` reaches the XOR and the TB output. The
left leaf also reaches the observer in a separate instance.

## Named modports

Use `modport_tb.sv` to build a pair of channels of the same interface type.
Build the tree and waveform with top `iface_tb`, using
`interface.tree.json`, `interface.tree.meta.json` and `interface.vcd` as output
names. The first registered output `iface_tb.p` rises at tick 2 via `x.datum`.
The second output `iface_tb.n` rises at tick 5 via `y.datum`.

The explicit read and write aliases in `modport_alias_tb.sv` are covered by
VCS and Xcelium VCDs with a Verilator JSON tree from the same source. Run in a
scratch build directory so the waveform and simulator files stay together.

~~~sh
verilator --json-only --top-module alias_tb modport_alias_tb.sv
vcs -full64 -kdb -sverilog -timescale=1ns/1ns -debug_access+all modport_alias_tb.sv -o simv
./simv
# Alternatively, run Xcelium in its own build directory.
xrun -64bit -sv -timescale 1ns/1ns -access +rwc -top alias_tb modport_alias_tb.sv
~~~

Associate `alias.vcd` with the generated tree and an ordered source list for
`modport_alias_tb.sv`. Query `alias_tb.p` at tick 3 and `alias_tb.n` at tick 5.
The upstream graphs reach `x.datum` and `a`, or `y.datum` and `b`,
respectively. Load graphs from the two interface members reach the matching
reader and output. Verilator 5.054 exports the tree for this fixture. Generating
its simulation model raises a variable scope error.

Set `WAVE_TEST_MODPORT_KDB` to the VCS `simv.daidir` directory to enable the KDB
source-location and NPI alias-binding assertions in `test/kdb.test.js`.
For the KDB-backed MCP check, build the interface and each module as separate
source files in the same VCS invocation. List all four files in the build
manifest and attach `simv.daidir` to the waveform. To check alias names as
waveform roots, dump FSDB with VCS and query `alias_tb.x.receiver.rx_data` or
`alias_tb.x.sender.tx_data` at tick 3. Both resolve to `alias_tb.x.datum` and
show the value `1`.

## VCS-MX with a SystemVerilog testbench and VHDL DUT

Use a Linux build with the Verdi SDK enabled, VCS-MX, and the matching Verdi
installation. Run from the repository root. Keep the source files beside each
simulation so its KDB resolves the correct version of the VHDL assignment.

```sh
export WAVE_TEST_VCS_MX_TRACE="$(mktemp -d)"
fixture="$PWD/test/fixtures/trace/mixed-language"
mkdir -p "$WAVE_TEST_VCS_MX_TRACE/.vscode"
printf '%s\n' '{"waveWorkbench.fsdbBackend":"verdi"}' \
  > "$WAVE_TEST_VCS_MX_TRACE/.vscode/settings.json"
for run in ref alt; do
  d="$WAVE_TEST_VCS_MX_TRACE/$run"
  mkdir -p "$d/worklib"
  cp "$fixture/mix_tb.sv" "$d/"
  if [ "$run" = alt ]; then
    sed "s/b when sel = '1' else a/a when sel = '1' else b/" \
      "$fixture/mix_leaf.vhd" > "$d/mix_leaf.vhd"
  else
    cp "$fixture/mix_leaf.vhd" "$d/"
  fi
  (
    set -e
    cd "$d"
    printf 'WORK > DEFAULT\nDEFAULT : ./worklib\n' > synopsys_sim.setup
    vhdlan -full64 -kdb mix_leaf.vhd -l vhdlan.log
    vlogan -full64 -sverilog -kdb mix_tb.sv -l vlogan.log
    vcs -full64 -kdb -debug_access+all -timescale=1ns/1ps mix_tb -o simv -l elab.log
    ./simv > sim.log 2>&1
  ) || exit 1
done
env -u DISPLAY node --test --test-name-pattern='VCS-MX exposes' test/mcp-headless.test.js
```

`mix_tb.u_leaf.Q` first differs at 3 ns. At 3.5 ns the reference side reports
the assignment on line 17 at tick 3000 and the load on line 21. The test checks
the archived links and Mermaid source, both schematics, markers, and the Tcl
result. Dotted edges show Verdi Behavior Trace groups. Per-edge execution
order is unavailable, so the graph reports partial coverage.

## VCS Driver and Load matrix

Build `driver_load_tb.sv` with VCS using the command below, substituting
`driver_load_tb` for the module name and filename. Run the regression with
`WAVE_TEST_VCS_DRIVER_LOAD="$PWD"` and the test name pattern `VCS case data`.

The DUT output reaches zero on falling reset edges at 1 and 10 ns.
At 3 ns the second NBA takes effect, and a clock edge at 5 ns leaves the
previous value in place. The `case` selects two different data paths at
7 and 9 ns. The Load checks cover data, control, bit selection and trigger
edges.

## VCS virtual modport handles

Build and run in a scratch directory with VCS and configure a Trace-capable
VIDE server in the scratch workspace.

```sh
cp "$repo/test/fixtures/trace/virtual_if_tb.sv" .
printf '%s\n' virtual_if_tb.sv > sources.f
vcs -full64 -kdb -sverilog -timescale=1ns/1ns -debug_access+all \
  -top virtual_if_tb virtual_if_tb.sv -o simv
./simv
WAVE_TEST_VCS_VIRTUAL_INTERFACE="$PWD" node --test \
  --test-name-pattern='VCS virtual-interface' "$repo/test/mcp-headless.test.js"
```

The virtual handles select `left` first and `right` second. The data written
to the physical members is 3 at 1 ns and 9 at 4 ns. `result` receives the
values on the next tick. The Load query for `stimulus` reports the two
unresolved write locations, and the Driver query for `result` reports both
unresolved read locations. The VCD contains the physical member values.

Capture the runtime binding with the VPI statement callbacks.

```sh
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" \
  "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -kdb -sverilog -timescale=1ns/1ns -debug_access+all +vpi \
  -top virtual_if_tb -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  virtual_if_tb.sv -o simv
./simv +wave_statement_scope=virtual_if_tb \
  "+wave_execution_events=$PWD/raw.jsonl" +wave_watch=virtual_if_tb.result \
  +wave_watch=virtual_if_tb.left.data +wave_watch=virtual_if_tb.right.data
node "$repo/scripts/verilator-execution.mjs" seal-vpi \
  trace.vcd raw.jsonl execution-v2.jsonl
WAVE_TEST_VCS_VIRTUAL_INTERFACE_EXECUTION="$PWD" node --test \
  --test-name-pattern='physical interface accesses' "$repo/test/mcp-headless.test.js"
```

Query `wave_execution_trace` for either physical member or for `result`.
Statement entries list the member and access direction. Virtual handle
assignment entries also record the handle and the physical interface instance
selected at that tick. Value-change events record physical transitions
separately.

The same-tick rebinding fixture uses `virtual_if_same_tick_tb.sv`. Build it
with the same VPI command and run the optional check with
`WAVE_TEST_VCS_VIRTUAL_INTERFACE_SAME_TICK="$PWD"`. The execution log keeps
the `left → right → left` write-handle sequence and the corresponding
`right → left` read-handle sequence at tick 0 through event ordinals.

Use `virtual_if_expr_tb.sv` with the same VPI library to exercise
expression operands, selected bits, concatenated writes and short-circuit
conditions. Compile `virtual_if_expr_tb` as the top module. Use
`+wave_statement_scope=virtual_if_expr_tb` and watch `result`, `left.data`,
`right.data`, `left.mask` and `right.mask` under that top in this order.
At 3 ns the RHS reads three physical members. At 7 ns the assignment
writes two members of `right`. Rebinding changes the 9 ns read to
`right.data`. At 11 ns a short circuit skips a read. At 12 ns the probe
must report an incomplete access set and evaluate the condition only once.
Set `WAVE_TEST_VCS_VIRTUAL_INTERFACE_EXPR` to the capture directory with
`trace.vcd`, `execution-v2.jsonl` and `simv.daidir` for the headless MCP test.

For C code that calls `vpi_put_value` directly, link
`native/vcs_vpi_write_export.c` with the VPI recorder. A watched target then
gets an `external-observation` execution event with the `vpi_put_value` API,
the committed value, tick and ordinal. The export hook only records targets
declared with `+wave_watch`.

The repeatable fixture is `vcs_external_vpi_tb.sv` with
`vcs_external_vpi_driver.c`. Build the driver as a shared library, pass
`native/vcs_vpi_write_export.c` as a `simv` link input together with the
Workbench VPI library, run with `+wave_execution_events=execution.jsonl` and
`+wave_watch=vcs_external_vpi_tb.q`, then seal the log with
`node scripts/verilator-execution.mjs seal-vpi trace.vcd execution.jsonl execution-v2.jsonl`.
Run the optional regression with
`WAVE_TEST_VCS_EXTERNAL_VPI="$PWD" node --test --test-name-pattern='real VCS external VPI' test/rtl-execution.test.js`.

The delayed variant uses `vcs_external_vpi_delayed_tb.sv` and
`vcs_external_vpi_delayed_driver.c`. It uses `vpiHexStrVal` with a
one-nanosecond transport delay, which is reported at the value-change commit
tick. Run it with
`WAVE_TEST_VCS_EXTERNAL_VPI_DELAYED="$PWD" node --test --test-name-pattern='delayed VCS external VPI' test/rtl-execution.test.js`.
The recorder also registers `cbAfterDelay`, so a delayed write that produces
no value-change callback still receives an execution event at its due tick.

## VCS full-precision live real members

Build the reference fixture with the Wave Workbench VPI library and reverse debugging.

```sh
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" \
  "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -debug_access+all+reverse \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$repo/test/fixtures/trace/vcs_fsdb_class_real_tb.sv" -o simv
WAVE_TEST_VCS_LIVE_REAL_PROGRAM="$PWD/simv" node --test \
  --test-name-pattern='full-precision real members' "$repo/test/rtl-live-trace.test.js"
```

Launch `simv` with the VS Code `wave-workbench-live` debugger and the `vcs-ucli` backend. Advance to 1 ns and capture `vcs_fsdb_class_real_tb.heartbeat`, `vcs_fsdb_class_real_tb.obj.gain`, and `vcs_fsdb_class_real_tb.obj.level`. At 3 ns the gain track has two ordered changes. The regression captures the same intervals after restoring a VCS checkpoint and reopens the two exported VCD files.

## VCS hierarchical reads

Build `xmr_leaf.sv` and `xmr_tb.sv` in a scratch directory with VCS and
run the simulation. Keep both sources and `sources.f` beside `simv.daidir`
and `xmr.vcd`.

```sh
printf '%s\n' xmr_leaf.sv xmr_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top xmr_tb -f sources.f -o simv
./simv
```

Point `WAVE_TEST_VCS_XMR` at the scratch directory and
`WAVE_WORKBENCH_VIDE_PATH` at the modified VIDE executable. Run
`node --test --test-name-pattern='binds VCS hierarchical reads' test/mcp-headless.test.js`.
The regression checks the output port and local net in `u_leaf`, distinct
bindings for two instances of `local_value`, and the constant-index path
`lane[1].u_indexed.local_value`. It checks the transition from
`u_other.local_value` to `q_pair` at 4 ns and the load from `stimulus`
to the hierarchical write target `u_leaf.external_value`. Starting at the
child declarations, it checks the parent write, the distinct sets of reads
from `u_leaf` and `u_other`, downstream Load continuation to `q_follow`,
and the absence of a read from `lane[0].u_indexed.local_value`.
For the same-file variant, concatenate `xmr_leaf.sv` and `xmr_tb.sv` into
one source file in a separate scratch directory and build with that source
alone. Set `WAVE_TEST_VCS_XMR_SINGLE` to its directory.

## VCS Load through an intermediate cross-file reference

Copy the files in `xmr_intermediate` to a scratch directory and run
these commands in that directory.

~~~sh
printf '%s\n' '-top mid_tb' mid_leaf.sv mid_observer.sv mid_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -timescale=1ns/1ns -f sources.f -o simv
./simv
~~~

Set `WAVE_TEST_VCS_XMR_INTERMEDIATE` to that directory and run
`node --test --test-name-pattern='intermediate signal' test/mcp-headless.test.js`
with the rebuilt VIDE server. Load from `u_leaf.stimulus` reaches
`u_observer.observed` through `u_leaf.middle`. The same lookup from
`u_other.stimulus` stays in that instance. The time graph for `observed`
links to the change of `u_leaf.middle` at 2 ns.

To verify the relative sibling path, copy the same fixture to a separate
directory and replace `mid_tb.u_leaf.middle` with `u_leaf.middle` in
`mid_observer.sv`. Keep the line numbers and the sibling `u_other`. Run
the same build and set `WAVE_TEST_VCS_XMR_SHORT` to this directory.

To check the same reference from an included macro, make a second build
directory and add `+incdir+.` and `+define+WAVE_TEST_XMR_MACRO` to the filelist.
Set `WAVE_TEST_VCS_XMR_INTERMEDIATE_MACRO` to the second directory.

Add `+define+WAVE_TEST_XMR_NESTED_MACRO` alongside the macro flag to
exercise nested expansion with token pasting. Set
`WAVE_TEST_VCS_XMR_NESTED_MACRO` to that build directory.

## VCS upward references

Copy `xmr_up_leaf.sv` and `xmr_upward.sv` to a scratch directory and build
them with VCS.

```sh
printf '%s\n' xmr_up_leaf.sv xmr_upward.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top xmr_up_tb -f sources.f -o simv
./simv
```

Set `WAVE_TEST_VCS_XMR_UPWARD` to that directory and
`WAVE_WORKBENCH_VIDE_PATH` to the modified VIDE executable. Run
`node --test --test-name-pattern='binds VCS upward references' test/mcp-headless.test.js`.
The same source reference reads each parent's own `shared_value`.
The regression checks both static inputs and the 2 ns and 4 ns transitions.
Loads from each leaf's `write_value` reach its own parent's `external_value`.
Starting at the parent signals, Loads reach the corresponding leaf result and
Drivers identify that leaf's writer in `xmr_up_leaf.sv`.

## VCS parameterized XMR

Copy `xmr_leaf.sv` and `xmr_parameter_tb.sv` to a scratch directory.

```sh
printf '%s\n' xmr_leaf.sv xmr_parameter_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top xmr_parameter_tb -f sources.f -o simv
./simv
```

Set `WAVE_TEST_VCS_XMR_PARAMETER` to that directory and
`WAVE_WORKBENCH_VIDE_PATH` to the modified VIDE executable. Run
`node --test --test-name-pattern='actual VCS parameter' test/mcp-headless.test.js`.
The two instances use the default `SELECT=0` and the override `SELECT=1`.
The regression checks the selected lane, the 2 ns and 4 ns transitions,
and reverse Load queries from both elements. The result using
`(SELECT + 1) % 2` selects the opposite lane in each instance.

## Equal VCS drivers

Copy `equal_drivers_tb.sv` to a scratch directory and run VCS.

```sh
printf '%s\n' equal_drivers_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -top equal_drivers_tb -f sources.f -o simv
./simv
```

Set `WAVE_TEST_VCS_EQUAL_DRIVERS` to that directory and run
`node --test --test-name-pattern='preserves both equal VCS drivers' test/mcp-headless.test.js`.
At tick 2 the VCD records `x` and `1` in order. Both continuous assignments
remain candidates for the final value, with their own source locations.

## Live X sources and driver history

Run this from the Wave Workbench root on Linux with VCS, Verdi, GCC, the native
backend and the modified VIDE server. Set `VCS_HOME`, `VERDI_HOME` and
`WAVE_WORKBENCH_VIDE_PATH` to the two installations and the VIDE executable.

```sh
npm run build
WAVE_TEST_VCS_LIVE_X=1 node --test test/live-x-trace.test.js
```

The test builds the VPI probe and each VCS project in a temporary directory.
It captures a reference FSDB, verifies a second run against that waveform,
seals the callbacks, then runs the same executable under live control. Each
probe compares live, replay and offline causes, driver changes and gaps.
`-nogenid_db` skips the optional DVE C identifier scan on T-2022.06-SP2.
`-kdb` supplies elaboration data for every project.

The same test also checks the following VCS build and stimulus inputs.

- `x_watch_limit_tb.sv` registers 4096 watches, then toggles lanes 0, 63,
  64, 255 and 4095 in order. Lane 64 must supply a condition sample and lane 4095
  must pause on its callback. Verify the final values through MCP after
  clearing both masks, and check that adding a 4097th watch fails cleanly.
- `x_watch_members_tb.sv` delivers `ready` through a packed `packet` with a
  nested array of lanes. Compare the static `vcsWatch` plan in MCP and Tcl,
  reserve the clock, check a two-watch budget and restart VCS using the plan.
  `seal-vpi --reference-wave` must match each FSDB member by its full suffix,
  width and event history. Run with `+change_payload` to change only the
  payload of lane zero and require the reference check to reject the run.
  With `maxDepth: 1`, resume the third startup change of both `packet` and
  `data[7:0]` by their word-local orders, then follow all three tick 1
  callbacks. Check the selected changes in live, replay and recorded-watch
  traces.
- `x_indexed_members_tb.sv` splits a 45-bit word across 22 FSDB rows.
  Read the word at ticks 0 through 3 through both KDB readers. Compare
  FSDB and VPI values, including X and Z, across ascending, descending,
  parameterized and multidimensional struct arrays and an enum array.
- `x_enum_pipeline_tb.sv` instantiates a bypass and a one-stage pipeline.
  Check the different ascending ranges of `ready`, the active `lanes[0]`
  branch, and both instances of the packed enum `ops` in the live samples
  and the FSDB. The recorded VPI entries belong to this build and waveform.
- `x_memory_image_tb.sv` fills memory with `0x13` before loading `boot.hex`
  at address 32. The fourth image word sets `mem[35][9]`. A synchronous
  read at tick 1 sees `0x293`, and the write at tick 5 changes one byte.
  Only the reference FSDB includes `mem[36]`. The live trace must retain
  the missing sample when `idata[2]` reads that word at tick 3.
  [Build and inspect the example](../../../RTL_TRACE_QUICKSTART.md#从存储器读数追到初始化文件)

`x_logic_gates_tb` checks four-state logic, multiple outputs, control pins and
disjoint writes to an ascending bus. At tick 13 the three gates on lines 20–22
share one pair of input and output callbacks. The causal diagram lists all
three locations. At tick 7 only line 20 changes a lane. `x_mixed_drive_tb`
connects the change on `enable_b` at line 10 to the named gate `g_b` at line 6.
Use the matching VIDE build to obtain per-pin expressions and literal delays.

`x_delayed_outputs_tb` exercises a delayed assignment, `and`, `not` and
`bufif1`. At tick 21 the falling `combined` and `delayed` outputs and the
turn-off of `gated` all follow the change on `enable` at tick 17. At that
time `data` still holds the 1 recorded at tick 11. Its fall at tick 18
explains the rising `inverted` output at tick 20. Check `driveDelay` in
the contributors, timing edges and paths. The pulse from 5 to 6 produces
no new `combined` transition. A query at tick 9 should identify the tick 4
callback while leaving the initial writer unresolved.

`x_long_delay_tb` covers two stages of 120 ns and 75 ns, including paths
through module ports. The falling edge at 548 traces to `enable` at 353.
`data` falls at 355 while the pending output is already low. The dense gate
holds `busy` high after 231 toggles. The input at 241 that raises `masked`
at 416 is `permit`. Compare the callback on `busy` across all three modes.
For Verilator, compile this same fixture with `--binary --timing --trace`
and inspect `trace.vcd` or convert it with `vcd2fst`.

`x_deep_contention_tb` runs until tick 5020 with 5,000 unrelated changes
between two episodes. At tick 7 the previous and next slot ends are 6 and 8.
The cause starts at 3 and driver changes follow at 5 and 6. At 5014 a new
episode begins. Check the recorded cause both at the edge and at 5018.
With `historyStart` set to 5000 the earlier force history is unknown.

`x_dense_contention_tb` toggles the target itself 5,000 times. At 5018
the last transition to X is at 5014 and the two driver changes are at
5016 and 5017. Scanning through 5020 adds the change at 5019. `forced_q`
follows the same waveform under a force at tick 1. Check the override
history before attributing contention in the focused window.

`x_packed_counter_tb` uses descending and ascending packed counters. At
tick 195, follow `incr[0]` and `next_asc[7]` back across the automatic
window. Each feedback addition reads an entire byte. Check both the bit
path and the full declaration in `waveformBindings` and verify that the
continuations carrying `00001110` connect to the entire byte.

`x_held_driver_tb.q` enters X at tick 3. The breakpoint on `first == 0`
pauses at tick 6. A page size of one must still return both driver changes
at ticks 5 and 6. A second run with `+wave_record_drivers` checks the
missing-history diagnostic. `+wave_record_driver_changes` enables continuous
driver sampling. The `driverChangeMask` in each watched signal's coverage
uses the declaration's left-to-right value order. A zero marks a bit without
continuous monitoring. A force on another bit can leave a conflict intact.

`x_held_driver_tb` links the handoffs at ticks 5 and 6 to `second` and `first`.
`x_held_data_tb` separates the tri-state enable at tick 5, the data change at
tick 6, and the release at tick 8. The masked data change at tick 9 leaves
the drive unchanged. `x_held_vector_driver_tb` compares the whole ascending
bus with bit 2 and one-onset pages. A sibling callback and its corresponding
driver sample have a single monitor ordinal. `x_contention_order_tb` enters X
twice within tick 3. Changes 1 and 3 trace to `b` on line 10 and `a` on line 12.

`x_sibling_force_tb` exercises force before the first conflict, repeated
force, release and resumed sampling. `x_vector_force_tb` distinguishes the
fifth vector change from the first change on bit 2 at tick 5.

`x_multi_force_tb` forces an already contended net to X at tick 7. Releasing
the net at tick 8 restores the same drives. The monitor sample links to the
release statement even though the resolved value and both drives stayed
the same.

In `x_release_conflict_tb` the force comes first. Inspect `q[3]` and `scalar`
at tick 7. Both went to X at tick 3. The input `d1[3]` fell at tick 4 on
line 18. At tick 5 each release exposed conflicting drives. The two signals'
callbacks interleave. A range starting at tick 5 must still identify the
preceding force and input write. The second release at tick 7 has no new
input change. At tick 11 the whole bus resolves to X after a word-wide
force. At tick 17 the release on bit 4 follows three input transitions,
so the result omits a unique input attribution.

`x_vector_switch_xz_tb` connects ascending and descending vectors through
delayed bidirectional switches. Both Driver and Load on `ascending[1]` must
visit `ascending_low` on line 13. Its control `high_en` changes from 0 to X
at tick 100 on line 19. The declared 2.25 ns delay rounds to 23 ticks at
100 ps precision. VPI observes X at tick 123. Check `switchInputs` for
the matching write, and `unresolved` for the startup X with missing drive
evidence. Compare `wave_trace_contention_range` on `[1,180]` in the live
session, with a replay log and in the reference FSDB. A one-bit part
selection preserves the parent declaration's callback sequence.

Query the whole `ascending` bus at tick 140 after the simulation has
advanced through tick 160. With continuous VPI monitoring, `wave_trace_signal`
reports `cursorValue` `x1x` and `heldSample` with `fromTick` `133` and
`nextSnapshotTick` `160` in `timing.summary`. The two X onsets remain at
ticks 123 and 133. A query at tick 231 is outside the retained run and
must fail.

The other fixtures cover a known final value after transient contention, different
entry times on separate lanes, multidimensional part selects and late input
changes. See the [MCP and Tcl examples](../../../COMMANDS.md#x-来源和持续争用).

## Trace X force and release recording

Copy `x_cause_evidence_tb.sv` to a scratch directory and set `repo` to the Wave Workbench checkout. Use the same VCS run for the FSDB and the execution log.

```sh
printf '%s\n' x_cause_evidence_tb.sv > sources.f
cc -std=c11 -D_GNU_SOURCE -shared -fPIC -I"$VCS_HOME/include" \
  "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all -top x_cause_evidence_tb \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" "$PWD/wave_vpi.so" \
  -f sources.f -o simv
./simv +wave_execution_events=raw.jsonl +wave_record_overrides \
  +wave_statement_scope=x_cause_evidence_tb \
  +wave_watch=x_cause_evidence_tb.forced \
  +wave_watch=x_cause_evidence_tb.forced_net \
  +wave_watch=x_cause_evidence_tb.skipped_force
node "$repo/scripts/verilator-execution.mjs" seal-vpi trace.fsdb raw.jsonl sealed.jsonl
```

Open a waveform project that binds `trace.fsdb`, `simv.daidir` and `sources.f`.
Use **Trace X Causes at Cursor with Execution Recording** and select
`sealed.jsonl`, or pass it as `executionLog` to `wave_trace_x_causes`.
Set `WAVE_TEST_VCS_X_FORCE_EXECUTION` and `WAVE_TEST_VCS_X_SAME_VALUE_EXECUTION`
to this directory to run both MCP regressions.

## Trace X delayed continuous drivers

The live regression watches `q`, `a` and `b` in both delayed continuous
fixtures. The pulse on `b` at ticks 4–5 in `x_delay_tb` is filtered. The
only contention starts at tick 10 and traces to the fall at tick 8, line 12.
In `x_vector_contention_tb` at tick 8, bit 1 traces to the rise at tick 6
and bit 2 to the fall at tick 3. Both use a delay of 2 ns. In
`x_held_primitive_driver_tb` the gate contributes 1 at tick 6 and Z at tick
11 while `q` stays X. The two `driverInputs` point to `gate_enable` at ticks
5 and 9, with rise and turn-off delays of 1 and 2 ns respectively. These
links describe consistency with the observations. Use the execution log to
check the actual statement commits.

Build the same VPI library with `x_delay_tb.sv` as the top `x_delay_tb`.
Use the following arguments in the VCS run that produces `trace.fsdb`.

```sh
./simv +fsdb+sequential +fsdb+delta +wave_execution_events=raw.jsonl \
  +wave_record_drivers +wave_statement_scope=x_delay_tb \
  +wave_watch=x_delay_tb.q +wave_watch=x_delay_tb.a +wave_watch=x_delay_tb.b
node "$repo/scripts/verilator-execution.mjs" seal-vpi trace.fsdb raw.jsonl sealed.jsonl
```

The driver option also records force and release callbacks. At a recorded
scalar X transition, it samples the effective values and strengths of the
continuous drivers returned by VCS. Set `WAVE_TEST_VCS_X_DELAYED_CONTENTION`
to the directory containing the waveform project and sealed log, then run
`node --test --test-name-pattern='effective delayed driver values' test/mcp-headless.test.js`.

For the packed-vector case use `x_vector_contention_tb.sv` and watch
`x_vector_contention_tb.q` with `+wave_record_drivers`. The recording includes
per-bit driver evidence for the vector changes. Set
`WAVE_TEST_VCS_X_VECTOR_CONTENTION` to the waveform project directory and
use the test name pattern `vector contention bits`.

For `x_contention_order_tb.sv`, keep the same `+fsdb+sequential +fsdb+delta`
and `+wave_record_drivers` flags. Use `+wave_statement_scope=x_contention_order_tb`
and watch `q`, `a` and `b` under that top. The two input watches contribute
to the callback sequence numbers checked by the test. Use a fresh execution
log path on each run. After sealing, set `WAVE_TEST_VCS_X_ORDERED_CONTENTION`
to the directory containing `run.waveproj`, `trace.fsdb` and `sealed.jsonl`.
Compare `wave_trace_signal` at tick `3` with `changeOrder` set to `1`, `2`
and `3`. The first and third transitions have opposite recorded drives at
lines 5 and 6. The second and the settled value are both known.

For two child output ports driving the same scalar net, use
`x_port_drive_tb.sv` and watch `x_port_drive_tb.q` with the same driver option.
Set `WAVE_TEST_VCS_X_PORT_DRIVE` to the waveform project directory and use
the test name pattern `output ports of separate instances`.

For a conducting bidirectional switch, use `x_tran_drive_tb.sv` and watch
`x_tran_drive_tb.q` and `x_tran_drive_tb.remote`. Set
`WAVE_TEST_VCS_X_SWITCH_DRIVE` to the waveform project directory and use
the test name pattern `conducting bidirectional switch`.

For the delayed-switch case use `x_delayed_tran_tb.sv`. Watch `q`, `remote`,
and `enable` under the top `x_delayed_tran_tb`. The enable watch supplies
the observed control history for the switch delay. Set
`WAVE_TEST_VCS_X_DELAYED_SWITCH` to the project directory and use the test
name pattern `actual conduction time`.

For switches connected to net bits, use `x_bit_tran_tb.sv` and watch `q`,
`remote`, `link`, and `enable` under `x_bit_tran_tb`. Set
`WAVE_TEST_VCS_X_BIT_SWITCH` to the waveform project directory and use the
test name pattern `selected net bits`. The fixture covers both range
directions, a direct bit pair, and a path through a scalar net.
With a fresh driver recording, also set `WAVE_TEST_VCS_X_SWITCH_ROUTES`
to that directory and run the test matching `recorded switches` to verify
the route and its source links.

To test contention by time range, set `WAVE_TEST_VCS_X_VECTOR_CONTENTION`
and `WAVE_TEST_VCS_X_ORDERED_CONTENTION` to the corresponding waveform
project directories. Build `x_vector_contention_order_tb.sv` with the same
VCS recording options, watch `x_vector_contention_order_tb.q`, and set
`WAVE_TEST_VCS_X_VECTOR_CONTENTION_ORDER` to that project directory. Run
the MCP tests with the name pattern `VCS contention range`. The fixtures
cover a new X bit while another remains X, multiple onsets at the same tick,
and the change number of a selected bit when another bit changes first.
For changes in the drivers while the resolved net stays X, compile
`x_held_driver_tb.sv`, run with `+wave_record_driver_changes` and
`+wave_watch=x_held_driver_tb.q`, and set `WAVE_TEST_VCS_X_HELD_DRIVERS`
to the sealed waveform project directory.
For simultaneous changes on different bits of the same net, compile
`x_held_vector_driver_tb.sv` and watch `x_held_vector_driver_tb.q` with
the same options. Set `WAVE_TEST_VCS_X_HELD_VECTOR_DRIVERS` to that project.
To check the timing of a delayed three-state gate while the net stays X,
compile `x_held_primitive_driver_tb.sv`, watch `x_held_primitive_driver_tb.q`
with the same options, and set `WAVE_TEST_VCS_X_HELD_PRIMITIVE_DRIVERS` to
the sealed project directory.
For a handoff between child instance outputs, compile
`x_held_port_driver_tb.sv` and watch `x_held_port_driver_tb.q` with the same
options. Set `WAVE_TEST_VCS_X_HELD_PORT_DRIVERS` to the sealed project
directory.
For a handoff between zero-delay bidirectional switches, compile
`x_held_switch_driver_tb.sv` and watch `x_held_switch_driver_tb.q` with
the same options. Set `WAVE_TEST_VCS_X_HELD_SWITCH_DRIVERS` to the sealed
project directory.
For fixed switch delays and an inertially rejected pulse, compile
`x_held_delayed_switch_tb.sv` and watch `x_held_delayed_switch_tb.q` with
`+wave_record_driver_changes`. Set `WAVE_TEST_VCS_X_HELD_DELAYED_SWITCH`
to the sealed project directory.
For fractional numeric and time-literal delays, compile
`x_held_fractional_switch_tb.sv` and watch `x_held_fractional_switch_tb.q`,
`x_held_fractional_switch_tb.first`, and `x_held_fractional_switch_tb.second`
with `+wave_record_driver_changes`. The declaring module rounds delays
to 100 ps and the FSDB records in 1 ps ticks. Set
`WAVE_TEST_VCS_X_HELD_FRACTIONAL_SWITCH` to the sealed project directory.
For overridden instance parameters and arithmetic delays, compile
`x_held_expression_switch_tb.sv` and watch the `q`, `first`, and `second`
signals under `x_held_expression_switch_tb.dut` with
`+wave_record_driver_changes`. Set `WAVE_TEST_VCS_X_HELD_EXPRESSION_SWITCH`
to the sealed project directory. Set
`WAVE_TEST_VCS_X_HELD_EXPRESSION_SWITCH_INDEPENDENT` to the same directory
to exercise the independent FSDB and KDB readers together.
For run-time delay operands, compile `x_held_runtime_switch_tb.sv` and
record its `q`, `first`, and `second` nets with the same options. Seal
the default run for `WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_AFTER` and
the run with `+delay_before_edge` for `WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_BEFORE`.
The runs with `+delay_same_tick_before` and `+delay_same_tick_after` go in
`WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_SAME_BEFORE` and
`WAVE_TEST_VCS_X_HELD_RUNTIME_SWITCH_SAME_AFTER` respectively.
For a control edge at a pending switch deadline, compile
`x_held_switch_deadline_tb.sv` and record `q`, `first`, and `second`
with `+wave_record_driver_changes`. Seal the default, `+nba`,
`+early_cancel`, and `+reverse` runs for
`WAVE_TEST_VCS_X_SWITCH_DEADLINE_BLOCKING`, `WAVE_TEST_VCS_X_SWITCH_DEADLINE_NBA`,
`WAVE_TEST_VCS_X_SWITCH_DEADLINE_CANCEL`, and `WAVE_TEST_VCS_X_SWITCH_DEADLINE_REVERSE`
respectively.
Seal `+repeat_closed` and `+repeat_open` runs for
`WAVE_TEST_VCS_X_SWITCH_DEADLINE_REPEAT_CLOSED` and
`WAVE_TEST_VCS_X_SWITCH_DEADLINE_REPEAT_OPEN`. Both observe the
turn-on at 12.3 ns with ordered FSDB changes. The former stays closed
when the first path opens at 16.2 ns. The latter opens at 15.6 ns.
For delayed `X/Z` switch controls, compile `x_held_switch_xz_tb.sv` and
record `q`, `first`, `second`, and `isolated` with
`+wave_record_driver_changes`. Seal the default run for
`WAVE_TEST_VCS_X_SWITCH_UNKNOWN_X`, the `+use_z` run for
`WAVE_TEST_VCS_X_SWITCH_UNKNOWN_Z`, and the `+pending_unknown` run for
`WAVE_TEST_VCS_X_SWITCH_UNKNOWN_PENDING`.
For per-bit attribution on ascending and descending vectors, compile
`x_vector_switch_xz_tb.sv` and record `descending`, `ascending`,
`high_en`, and `low_en` with `+wave_record_driver_changes`. Seal the run
for `WAVE_TEST_VCS_X_VECTOR_SWITCH_UNKNOWN`.
For multiple indeterminate switches in one network, compile
`x_network_switch_xz_tb.sv` and record `serial_net`, `middle`,
`parallel_net`, `mixed_net`, `shared_net`, `bypass_net`, `unequal_net`,
`near_en`, and `far_en` with
`+wave_record_driver_changes`. Seal the run for
`WAVE_TEST_VCS_X_SWITCH_UNKNOWN_NETWORK`.
Run the same fixture with `+ordinary_only` or `+resistive_only` to
isolate each of the two paths into `unequal_net` and the opposite-polarity
paths into `mixed_net` and `unequal_mixed_net`. Include
`unequal_mixed_net` in the watched signals.
Also watch `fixed_equal_net`, `fixed_zero_net`, `fixed_one_net`,
`fixed_remote_net`, `fixed_masked_net`, and `fixed_same_net`.
The first four reach X with a definite local or remote drive still present.
The last two stay at zero with a weaker opposite drive or a same-polarity
drive behind the uncertain switch.
Watch `contention_net`, `mixed_contention_net`, `held_mixed_net`,
`contend`, and `held_contend` for
definite contention in the presence of an uncertain branch. At 14 ns
the strong pair in `contention_net` accounts for the observed X, and
at 16 ns a third definite drive is added while the net stays X. The
pull-strength pair in `mixed_contention_net` contends with a stronger
uncertain path at 14 ns. The stronger path opens at 21.3 ns. For the
opposite polarity, `held_mixed_net` enters X at 7 ns and gains the
stronger uncertain path at 12.3 ns without a four-state value change.
For an alternative resistive path, compile `x_alt_contention_tb.sv`
with ordered FSDB dumping and watch `q`, `remote_zero`, and `en`.
Seal the default run under `onset` and the `+held` run under `held`.
Set `WAVE_TEST_VCS_X_ALT_CONTENTION` to their parent directory.
Both runs verify the same remote driver at strong through the uncertain
path and at pull through the definite resistive path.
Compile `x_undelayed_control_tb.sv` with ordered FSDB dumping and record
`high_net`, `low_net`, `held`, `near_en`, and `far_en`. Seal the
run for `WAVE_TEST_VCS_X_UNDELAYED_CONTROL`. The active-high switch
sees X and the active-low resistive switch sees Z, both at 10 ns.
The known-open path remains excluded from `low_net` and `held`
records its driver changes while the value stays X.
Compile `x_correlated_switch_tb.sv` with ordered FSDB dumping and watch
`series_net`, `middle`, `parallel_net`, `bypass`, `distinct_net`,
`together_net`, `en`, `pair_en`, `highz_middle`, `highz_far`, `highz_one`,
`highz_en`, and `highz_value`. Seal
the run for `WAVE_TEST_VCS_X_CORRELATED_SWITCH`. The two opposed series
switches share one control and have no joint binary assignment. The
parallel control retains an alternative path through two active-low
switches.
The opposing drivers on `distinct_net` require incompatible assignments
to one control. Both drivers on `together_net` can conduct when
`pair_en` is 1.
The high-impedance branch contributes no drive to the X at 10 ns.
When it drives 0, both opposite-polarity paths explain the X at 14 ns.
Rerun with `+hold_highz_x` and seal for `WAVE_TEST_VCS_X_HELD_SWITCH_STRENGTH`.
The target stays X from 10 through 16 ns while its resolved strength changes
at 13 ns and 15 ns.
Include `held_down`, `held_up`, and `neighbor` in the same capture and
use it for `WAVE_TEST_VCS_X_HELD_VECTOR_STRENGTH`. The adjacent known bits
toggle at 11 and 14 ns while the held-X bits retain their driver sets.
Add `+same_tick_highz` and seal for `WAVE_TEST_VCS_X_SAME_TICK_STRENGTH`.
The blocking drive and nonblocking release both occur at 13 ns. The
scalar and vector target bits stay X across both recorded drive changes.
Also pass `+onset_tick_highz` and seal for `WAVE_TEST_VCS_X_ONSET_TICK_STRENGTH`.
The target enters X at 10 ns before the NBA adds the second driver in the same tick.
Use `+repeated_onset_tick` with the same watched signals for
`WAVE_TEST_VCS_X_REPEATED_ONSET_STRENGTH`. The target enters X twice at
10 ns, with a recorded driver change in each X episode.
Add `+held_prefix_tick` to that run for `WAVE_TEST_VCS_X_HELD_PREFIX_STRENGTH`.
The target enters X at 9 ns, before the first drive change and both value
transitions at 10 ns.
For two short switch pulses in a single slot, compile `x_delta_switch_tb.sv`
with ordered FSDB dumping and record `q`, `first`, `second`, and `en`.
Seal the run for `WAVE_TEST_VCS_X_DELTA_SWITCH`. At 10 ns, `second`
enters X at changes 1 and 3 and returns to 1 at changes 2 and 4.
The held X on `q` retains four ordered driver observations at 10 ns,
covering both attachments and both removals of `second_path`. Re-record
with the current VPI collector to include those observations.
Compile the same fixture with `+define+WAVE_TEST_DELAYED_SWITCH` to
exercise a 2 ns turn-on and a zero-delay turn-off. Seal the default run
in `verified` and the `+cancel` run in `cancelled`. Point
`WAVE_TEST_VCS_X_ASYMMETRIC_SWITCH` at their parent directory. The
default run sees both driver changes at 12 ns. The cancellation run
schedules the control reversal before the turn-on at the same tick.
Compile `x_coincident_switch_tb.sv` and record `q`, `peer0`, `peer1`,
`en0`, and `en1` to validate two coincident delays against both
endpoints. Seal the default run in `verified` and `+cancel_second` in
`cancelled`, and point `WAVE_TEST_VCS_X_COINCIDENT_SWITCH` to their
parent. At 12 ns the default run sees four states on the held X.
The cancellation run sees only the first path connect and disconnect.
Compile `x_wide_switch_tb.sv` with ordered FSDB dumping and record
`q`, `peer0` through `peer6`, and `en0` through `en6`. Seal the
run for `WAVE_TEST_VCS_X_WIDE_SWITCH`. At 12 ns all seven paths close
and reopen, yielding fourteen ordered observations on `q`.
For strength-only endpoint changes, compile `x_strength_switch_tb.sv`
and watch `q`, `peer`, `delayed_q`, `delayed_peer`, `bias`, and `en`.
Seal the default run in `verified` and the `+inactive` run in
`inactive_control`, with `WAVE_TEST_VCS_X_STRENGTH_SWITCH` pointing to
their parent directory. Both peers remain X in the default run as their
resolved strengths change from weak to strong and back. The inactive
control reverses before VCS applies the switches.

## Concurrent VCS task calls

Copy `concurrent_task_tb.sv` to a scratch directory and set `repo` to the
Wave Workbench checkout. The two calls share one source location and keep
separate automatic arguments.

```sh
printf '\012\013' > stimulus.bin
printf '%s\n' concurrent_task_tb.sv > sources.f
node "$repo/test/fixtures/trace/concurrent-task-probes.cjs"
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -I"$PWD" \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -top concurrent_task_tb \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" "$PWD/wave_vpi.so" \
  -f sources.f -o simv
./simv +wave_execution_events=raw.jsonl \
  +wave_watch=concurrent_task_tb.bus.data +wave_watch=concurrent_task_tb.result
node "$repo/scripts/verilator-execution.mjs" seal-vpi task.vcd raw.jsonl \
  sealed.jsonl probes.json --task-transfers task-transfers.json
```

Set `WAVE_TEST_VCS_CONCURRENT_TASK` to that directory and run
`node --test --test-name-pattern='matches concurrent VCS task calls' test/mcp-headless.test.js`.
Both calls enter at tick 1. At tick 3 the visible writes occur in reverse
order. MCP links each field update to the matching argument and the actual
`$fgetc` offset.

## Wildcard modport binding

Build `wildcard_tb.sv` with VCS and KDB. Set `WAVE_TEST_WILDCARD_KDB`
to the resulting `simv.daidir` and run the wildcard test in
`test/kdb.test.js`. Repeat with `WAVE_TEST_INDEPENDENT=1`.
The implicit `.*` connection maps `sink.link.selected` to
`link.data[7]` and `link.data[5:4]` in that order, and connects
`sink.result` to the parent `result`. In `wildcard.vcd`, trace
`wildcard_tb.result[0]` at tick 2 to `wildcard_tb.link.data[4]`.

## Dynamic Verilator output part-select

Copy `dynamic_output_tb.sv` to a scratch directory.

```sh
printf '%s\n' dynamic_output_tb.sv > sources.f
verilator --json-only --top-module dynamic_output_tb dynamic_output_tb.sv
verilator --binary --timing --trace-vcd --top-module dynamic_output_tb dynamic_output_tb.sv
./obj_dir/Vdynamic_output_tb
```

Set `WAVE_TEST_VERILATOR_DYNAMIC_OUTPUT` to this directory and run
`node --test --test-name-pattern='Verilator output part-select' test/mcp-headless.test.js`.
At 2 ns the high bit receives the selected output value, the low bit
retains its prior value and Load from `idx` reaches the destination bus.

The `dynamic_output_matrix.sv` fixture adds a widened selector, an addition,
a descending part select, an ascending bus and a nonzero declared bound.
Copy it to the scratch directory as `ports.sv`, list that file in
`sources.f`, and use the same Verilator commands with top `ports`. Set
`WAVE_TEST_VERILATOR_OUTPUT_MATRIX` to the scratch directory. The regression
checks the five changed bits at tick 2 and their Load paths from `ports.idx`.

## Modport bit and part selections

Build `modport_slice_tb.sv` using the VCS command below with `-top slice_tb`.
Set `WAVE_TEST_MODPORT_SLICE_KDB` to the generated `simv.daidir` to test
the independent reader or Verdi NPI. In `slice.vcd` and `slice.fsdb`, trace `p[1]`,
`n[0]`, and `o[1]` at ticks 1, 2, and 3. The physical dependencies are
`datum[7]`, `datum[4]`, and `ascending[1]`, respectively. In FSDB,
`slice_tb.x.receiver.rx[7:6]` can also be the root of a Driver or Load trace.

Build `modport_bounds_tb.sv` with `-top bounds_tb` and set
`WAVE_TEST_MODPORT_BOUNDS_KDB` to its `simv.daidir` with either reader. It checks the VCS
encoding of negative indices, indices above 255, single bits, and one-bit
part selections. Open `bounds.fsdb` to inspect the selected aliases.

Build `modport_concat_tb.sv` with `-top concat_tb` and set
`WAVE_TEST_MODPORT_CONCAT_KDB` to its `simv.daidir`. In both dumps,
`r[3]` and `r[0]` trace to `datum[4]` and `a[1]` at tick 1,
`r[2]` traces to `ascending[2]` and `a[0]` at tick 2, and
`r[1]` traces to `datum[7]` and `b` at tick 3. Load traces from
the physical bits recover those same output bits.

In either FSDB reader, start a trace at
`concat_tb.x.receiver.with_repeat` or an individual bit of that alias.
Load tracing from bit 3 or bit 0 reaches `p[1]`, `r[3]`, and `r[0]`
through their shared `datum[4]` storage. Cursor A at tick 1 displays the
dependency from either alias bit to `a[1]`.

Build `modport_nested_tb.sv` with `-top nested_tb` and set
`WAVE_TEST_MODPORT_NESTED_KDB` to its `simv.daidir`. Use both readers to
trace `q[4]` and `q[0]` through the nested receive alias to `data[7]` and
`a[5]` at tick 1. From `nested_tb.overlap.data[2]`, Driver tracing finds
the two RHS bits `b[5]` and `b[2]`. At tick 3 the VCD records this bit
changing to 1 and then back to 0. The detailed time report retains the two
candidate components of the assignment.

### Parameterized modport selections

In a scratch directory, point `repo` to the Workbench checkout. Use the
modified VIDE binary with `interfaceRangeRequired` support. The fixture
checks the two payloads in the simulator before finishing.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
cp "$repo/test/fixtures/trace/modport_parameter_tb.sv" .
printf '%s\n' modport_parameter_tb.sv > sources.f
vcs -full64 -sverilog -kdb -debug_access+all -timescale=1ns/1ns \
  -top param_tb -P "$pli/novas.tab" "$pli/pli.a" modport_parameter_tb.sv -o simv
./simv
export WAVE_TEST_MODPORT_PARAMETER="$PWD"
export WAVE_WORKBENCH_VIDE_PATH="$repo/../vide/target/release/vide"
cd "$repo"
for independent in 1 0; do
  WAVE_TEST_INDEPENDENT=$independent node --test \
    --test-name-pattern='parameter overrides resolve|parameterized modport traces' \
    test/kdb.test.js test/mcp-headless.test.js
done
~~~

Use a build with both readers for this loop. In `param.vcd` and `param.fsdb`,
`param_tb.q[1]` at tick 3 traces through `high.data[6]` to `b[1]`.
`q_up[1]` and `q_pair[1]` use `high.ascending[5]` and `high.split[5]`.
The other instance maps `p[0]` to `low.data[1]`.

### VCS value-change recording

From a scratch directory, set `repo` to the Wave Workbench checkout and
`VCS_HOME` and `VERDI_HOME` to your simulator and Verdi installations.
Compile the nested modport fixture with the value-change callback.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ns \
  -top nested_tb -P "$pli/novas.tab" "$pli/pli.a" \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$repo/test/fixtures/trace/modport_nested_tb.sv" -o simv
./simv +wave_execution_events=raw.jsonl +wave_watch=nested_tb.overlap.data \
  +wave_watch=nested_tb.writer.d +wave_watch=nested_tb.b
node "$repo/scripts/verilator-execution.mjs" seal-vpi nested.vcd raw.jsonl execution-vcd.jsonl
node "$repo/scripts/verilator-execution.mjs" seal-vpi nested.fsdb raw.jsonl execution-fsdb.jsonl
~~~

Call `wave_execution_trace` with `instance="nested_tb.overlap"`,
`signal="data"`, and `tick="3"`. A `wave_trace_context` query for
`nested_tb.overlap.data[2]` with either sealed log reports the callbacks
for `0101` and `1001` in that order. With the VCD, the time graph and
report identify the compatible components `data[2:0]` and `data[3:1]`,
using the recorded values of `writer.d` and the full target transitions.
Use `changeOrder: 1` or `changeOrder: 2` to trace the changes individually
to `writer.d[2]` and `writer.d[5]` respectively. The FSDB retains the
slot-end value. In offline replay with the matching execution log, the time
graph restores both changes from the callbacks and marks their provenance.
The report also shows the original FSDB samples and the sequence difference.
Exact assignment commits require execution probes.
Query the whole `nested_tb.overlap.data` bus at tick 3 to compare the
upstream callbacks for `b` and `writer.d` with the two target changes.
The VCD time graph links matching nodes to their callback ordinals.

### VCS late callbacks on an undelayed assignment

Use `vcs_late_continuous_callback_tb.sv` and the value-change probe above.
Build top `late_continuous_callback_tb`, watch its `a`, `b`, and `q`, and
seal `trace.vcd` with the callback log. With an isolated fixture directory,
put the VCD, sealed log, build manifest and `simv.daidir` in `original/`.

The waveform at tick 5 contains rising edges on `a[1]`, `b[1]`, and `q`.
The value-change log records `a` as callback 0, `q` as callback 1, and
`b` as callback 2. Query `q` at tick 5. With the verified log, its
immediate dependencies include the first callback on `a[1]` and the
prior low sample on `b[1]`. With waveform-only evidence, both rises
remain candidates. Filtering requires a verified callback sequence
that matches the signal history and a resolved undelayed driver.
With complete input coverage, callback 0 changes the RHS to the
observed output value and the RHS holds until callback 1. The graph edge
includes `continuousCause: { sourceOrdinal: 0, targetOrdinal: 1 }`.
The Mermaid graph and detailed report show the same callback pair.
`wave_trace_signal` reports `orderedContinuousCause`. Callback 2 occurs
after the selected output, so the earlier value of `b[1]` is retained.

For the ordered FSDB reference check, add `+define+TRACE_FSDB` and the
Verdi PLI flags above to the VCS build. Keep `simv` in `original/`.
From the fixture directory with empty output directories, run

~~~sh
mkdir -p reference unsequenced
(cd original && ./simv +fsdb+sequential +fsdb+delta +wave_execution_events=raw.jsonl \
  +wave_watch=late_continuous_callback_tb.a +wave_watch=late_continuous_callback_tb.b \
  +wave_watch=late_continuous_callback_tb.q)
(cd reference && ../original/simv +fsdb+sequential +fsdb+delta)
(cd unsequenced && ../original/simv)
WAVE_TEST_VCS_ORDERED_FSDB="$PWD" node --test --test-name-pattern='seal-vpi checks ordered FSDB' \
  "$repo/test/rtl-execution.test.js"
~~~

This test uses `bin/wave-backend-independent` from the packaged build.
`seal-vpi --reference-wave` compares complete ordered digital histories
and rejects the unsequenced reference. Compare matching FSDB dumps when
VCD and FSDB have different end ticks.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_LATE_CONTINUOUS_CALLBACK=/path/to/fixture \
node --test --test-name-pattern='after a continuous output change' test/mcp-headless.test.js
~~~

### VCS RV32A dual-hart ready callbacks

Use the OpenTitan RV32A atomic adapter unit test, top
`rv32a_atomic_adapter_tb`, and its ordered VCS source list. With the
original waveform and KDB open, collect execution maps with
`captureOperands: true` for `hart_q` and `rr_q` in
`rv32a_atomic_adapter_tb.dut`. Generate VCS NBA probes and compile the
probe library and the instrumented design as described below. For these
two signals, list the single writer process for each from tick 0 in
`coverage.json`.

In the fixture's `rebuild/` directory, run the instrumented simulation
with the following watch list in order. The packed enum `state_q`
appears as a four-bit value in the callback recording.

~~~sh
instance=rv32a_atomic_adapter_tb.dut
watches=()
for signal in clk_i rst_ni hart_q rr_q capture_atomic selected_hart \
  atomic_req_valid_i atomic_req_ready_o selected_valid init_busy_i state_q; do
  watches+=("+wave_watch=$instance.$signal")
done
./simv +dump_rv32a_wave +rv32a_random_delay=3 +ntb_random_seed=1 \
  +wave_execution_events=raw.jsonl "${watches[@]}"
node "$repo/scripts/verilator-execution.mjs" seal-vpi rv32a_atomic_adapter.vcd \
  raw.jsonl covered.jsonl ../generated/execution-probes.json ../coverage.json
~~~

Place the build manifest beside the VCD and bind it to the replay waveform
and instrumented executable hashes. Use the [recorded probe build](#vcs-nba-commit-probes)
for automatic source mapping. For earlier builds, use the original RTL hashes
and set source path mappings in `workspace/.vscode/settings.json` for the
instrumented source and the build's source directory. Attach
`rebuild/simv.daidir` to the VCD. In the verified VCS T-2022.06-SP2
recording, the two transitions of `hart_q` at 375000 and 465000 ps link
to commits 136 and 174, and to ready callbacks 131 and 168 through
`capture_atomic` callbacks 132 and 169. For live verification, start the
same executable with the same ordered watches and seed, then use a
commit breakpoint on the `hart_q` assignment. Query `wave_live_trace`
at each matching stop with the sealed replay and build manifest.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_RV32A_READY=/path/to/fixture \
node --test --test-name-pattern='both RV32A commits' test/mcp-headless.test.js
~~~

To capture the procedural source of each ready transition, include an
execution map for `atomic_req_ready_o` with `captureGuards: true`.
Verify that the map includes both blocking assignments and the
`selected_hart` target index. Include the ready process in writer
coverage from tick 0, regenerate the probes, and repeat the same run
with the same ordered watch list. The instrumented run records the
blocking writes to ready bits 1 and 0 at commits 162 and 219, followed
by ready callbacks 163 and 220. Each evaluation records
`state_q=StIdle`, `init_busy_i=0`, and `selected_valid=1`. The root
NBA commits in this recording are 168 and 226. A path query for
`state_q` joins the sampled guard to the root in three edges.
Use `WAVE_TEST_VCS_RV32A_READY_WRITER` with the instrumented fixture
and the same Node test command to check these paths.

To trace the arbitration loop, add maps for `selected_valid` and
`selected_hart` with `captureGuardEntry: true`. Add both processes
to writer coverage and repeat the instrumented run. At the branch that
writes `selected_valid=1`, the probe records the request bus, the
loop-local `idx`, and the previous `selected_valid` value at entry.
The two paths reach request bit 1 at the 370000 ps branch entry and
request bit 0 at the 380000 ps entry. Both request bits rose at
370000 ps. The ready evaluation at 455000 ps reads the
`selected_valid` write from 380000 ps, before a later same-slot
re-evaluation. Use `WAVE_TEST_VCS_RV32A_BRANCH` with this fixture.

### VCS nested packed guards

Use `vcs_nested_packed_guard_tb.sv` with the VCS DPI probe steps below.
Build top `nested_packed_guard_tb` and map `q` with
`captureGuardEntry: true`. Keep the original KDB in `original/`.
Build the instrumented copy with `generate-vcs-nba`, watch `req`,
`idx`, and `q` in that order, and seal the reference waveform and
recording as `probe/reference.vcd` and `probe/covered.jsonl`.
Declare the sole procedural writer of `q` from tick 1. Bind the
reference build manifest to the new waveform and executable hashes.

The outer condition at tick 3 reads bit 0 from the change at tick 2.
The inner condition at tick 5 reads bit 1 from the change at tick 4.
The write at tick 7 records a third bus value and index. Trace
`nested_packed_guard_tb.q` at tick 7 with the sealed recording.
The two control edges carry their own source bit, callback ordinal,
entry tick, and RTL position.

Repeat with `vcs_nested_packed_nba_guard_tb.sv` and top
`nested_packed_nba_guard_tb` for a fixed-target NBA. The outer condition
samples bit 0 at tick 3 before callbacks 1 and 2 drop and restore the bit.
The inner condition samples `X` on bit 1 and takes the else branch at tick 5.
Callback 5 changes the bus after that entry. The trace for the tick 7 NBA
commit 9 should link to request callbacks 0 and 3. For live trace, set a
commit breakpoint on the mapped else assignment at line 18.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_NESTED_PACKED_GUARD=/path/to/fixture \
WAVE_TEST_VCS_NESTED_PACKED_NBA_GUARD=/path/to/nba-fixture \
node --test --test-name-pattern='each nested packed guard' test/mcp-headless.test.js
~~~

### VCS modport component evaluations

Open the original `nested.vcd` with its KDB. Call `wave_execution_map` for
instance `nested_tb.overlap` and signals `data` and `bypass`, and put the
two responses in an array. Follow the VCS DPI build steps below with
`generate-vcs-nba`, top `nested_tb`, and the FSDB PLI options above.
Store the instrumented waveform at `capture/nested.vcd` and seal the
recording as `execution-vcd.jsonl` at the parent directory. Watch
`nested_tb.overlap.data`, `nested_tb.overlap.bypass`, `nested_tb.writer.d`,
and `nested_tb.b`. Use the original source and its KDB for trace replay.
Set `WAVE_TEST_VCS_MODPORT_EVALUATION` to the parent directory for the
replay regression.

At tick 3, the evaluations record `100` for `data[3:1]`, `101` for
`data[2:0]`, and `0` for `bypass`. The probe retains the original
`bus_if.joined` assignment and records unobserved outcomes for the physical
writes. The time graph links the compatible modport components to their
recorded evaluations and the two physical value-change callbacks.

To match using the captured component values, declare writer coverage for
the physical `data` and `bypass` targets and record the two target watches.
The whole `data` bus and `data[2]` both identify their compatible component
for each change. In live mode, set an `assignment-evaluated` breakpoint with
the physical target instance and the component statement ID. Supply a matched
build manifest and the sealed reference recording to `wave_live_trace` to
recover both changes from the callbacks at the pause.

To reproduce repeated evaluations in one slot, use a scratch copy of
`modport_nested_tb.sv` and replace the single tick 3 assignment of
`b = 7'b1000101` with the following block, preserving the other stimulus.

~~~systemverilog
begin
  b = 7'b1000101;
  #0 b = 7'b0100011;
  #0 b = 7'b1000101;
end
~~~

Build the original copy's KDB, regenerate its execution maps, and watch
`nested_tb.overlap.data`, `nested_tb.overlap.bypass`, `nested_tb.writer.d`
and `nested_tb.b`. At tick 3 the physical data callbacks report
`0101, 1001, 1011, 0101, 1001`. Query the whole bus and bit 2, including
the individual bit changes through `changeOrder`. The last callback pairs
with the third evaluation of the upper slice when the full slot supports
a unique one-to-one match. The report keeps the physical commit status
`assignment-unobserved`.

#### Two writer instances on the same modport

Use `modport_multiple_writers_tb.sv` in the same VCS build and recording
steps. Both instances execute the same RTL source line and write the same
two ranges of `nested_tb.overlap.data`. Generate a new execution map for
`data` and `bypass` from the original KDB. The map has four `data`
statement IDs across two process IDs. Declare both processes in the writer
coverage for each physical target. Watch `nested_tb.overlap.data`,
`nested_tb.overlap.bypass`, `nested_tb.writer.d`, `nested_tb.writer2.d`,
`nested_tb.b`, `nested_tb.c`, `nested_tb.first` and `nested_tb.second`.

Query `nested_tb.overlap.data` at tick 3 with `historyStart: "0"`. The
waveform and recording yield `x101 → 1001 → 1011 → 0101`. The first two
changes match `nested_tb.writer` and the last two match
`nested_tb.writer2`. Query `data[2]` with `changeOrder` 1, 2 and 3 to
select the first, second and fourth bus callbacks. For online replay,
use the verified build manifest, pause on the second writer's
`assignment-committed` event with `timing: "simulator-commit"` and query the
same reference recording. Regenerate and rebuild the probes to record the
physical commits. With the watches in the order above, the four data commits
are 13, 15, 22 and 23. The running harness advertises `modportCommitEvents`.
The supported probe observes the entire physical word on both sides of the
assignment. Each value-change callback must fit exactly one evaluated
component. Delayed callbacks, incomplete probe maps and ambiguous components
retain `assignment-unobserved`.

To test an ambiguous transition, replace the final `#1 $finish;` in a
scratch copy with the following stimulus, then rebuild the original KDB
and regenerate the probes.

~~~systemverilog
#1 first = 0; b = 7'b0010011;
#0 first = 1;
#1 $finish;
~~~

At tick 4 the callback changes `0101` to `0011`. Both component
evaluations fit that transition. The recording includes the callback and
two unobserved outcomes. Set `WAVE_TEST_VCS_MODPORT_COMMITS` to the
instrumented two-writer directory containing `execution-vcd.jsonl` and
`execution-fsdb.jsonl`, and optionally set `WAVE_TEST_VCS_MODPORT_AMBIGUOUS`
to the ambiguous variant directory containing `execution-vcd.jsonl`.
Run `node --test test/rtl-execution.test.js` from the built repository.

#### Mixed commit coverage in a single time slot

Starting with `modport_multiple_writers_tb.sv`, replace the final `#1 $finish;`
in a scratch copy with the following stimulus. Rebuild the original KDB and
regenerate the probes using the same signal order.

~~~systemverilog
#1 first = 0; second = 0; b = 7'b0010011; c = 7'b1010011;
#0 first = 1;
#0 second = 1;
#1 $finish;
~~~

At tick 4, callback 35 changes the bus to `0011` with ambiguous component
evaluations. Callback 43 changes it to `1011` and links to commit 44 of
`writer2`. A query for `data[3]` links to commit 44. A query for
`data[2]` retains callback 35 and the unobserved outcomes. The same
execution recording restores both changes from the FSDB slot-end value.
Use `wave_live_trace` with the matching sealed FSDB recording after
pausing on the second writer's simulator-commit breakpoint.

Set `WAVE_TEST_VCS_MODPORT_MIXED` to this instrumented directory with
both sealed recordings. Run `node --test --test-name-pattern='modport signal reports' test/mcp-headless.test.js`
with `WAVE_WORKBENCH_VIDE_PATH` set. At the paused tick, use
`wave_trace_signal` with `changeOrder` 1 or 2 to inspect the two callbacks.

At tick 3 all four bus changes have physical commit evidence. Each time
graph node carries both the callback and commit ordinal. To reproduce an
invalid link, edit a copy of the sealed log and change commit 15's
`valueChangeOrdinal` from 12 to 11, the callback for `bypass`. The VCD
query keeps the other three links and lists 15 under the unverified
commit callbacks. A coalesced FSDB sample retains the original dumped
value when the recording's commit and callback evidence disagree.

### VCS live trace

Compile `vpi_live_tb.sv` with the same shared library in a scratch
directory. The testbench writes `live.vcd` during each run.

~~~sh
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ns \
  -top clock_tb -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$repo/test/fixtures/trace/vpi_live_tb.sv" -o simv
./simv +wave_execution_events=offline.jsonl +wave_watch=clock_tb.clk \
  +wave_watch=clock_tb.d +wave_watch=clock_tb.q
cp live.vcd reference.vcd
node "$repo/scripts/verilator-execution.mjs" seal-vpi reference.vcd offline.jsonl sealed.jsonl
~~~

Set `WAVE_TEST_VCS_LIVE` to the scratch directory to run the Node test.
For the IDE, open `reference.vcd` with `simv.daidir` and run
**Start VCS Live Trace** with `simv` and the three watched signals.
Two rising edges reach tick 3 with `q=0101`. A signal breakpoint on
`q=1010` stops at tick 5. For replay verification, use a build manifest
with the hashes of `reference.vcd`, `simv` and the fixture's RTL, then
pass this manifest and `sealed.jsonl` to `wave_live_trace`. The time graph
can link callback 8 for `q` and its input `d` at callback 5.

Build the sampled declaration fixture in a separate scratch directory.

~~~sh
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" "$repo/native/vpi_execution.c" -o wave_vpi.so
"$VCS_HOME/bin/vcs" -full64 -sverilog +vpi -debug_access+all -top sampled_tb \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" "$PWD/wave_vpi.so" \
  "$repo/test/fixtures/trace/vpi_sampled_shapes_tb.sv" -o simv
WAVE_TEST_VCS_SAMPLED_SHAPES="$PWD" node --test \
  --test-name-pattern="declaration range of a dynamically sampled bus" "$repo/test/rtl-live-trace.test.js"
~~~

The test adds the descending bus at tick 1 and stops at tick 5 using
its declared index along with a signed negative index.

To include assignment entry, run the same executable with
`+wave_statement_scope=clock_tb` and `+wave_execution_events=raw.jsonl`,
keeping the three `+wave_watch` arguments. Copy the resulting `live.vcd` to
`reference.vcd` and seal `raw.jsonl` as `sealed.jsonl` in that directory.
Set `WAVE_TEST_VCS_STATEMENTS` to this directory for the mixed-event replay
test. In **Start VCS Live Trace**, enter `clock_tb` as the assignment scope.
`wave_execution_trace` at tick 1 returns the statement ID for the NBA on
line 8. Set a breakpoint on that ID with `eventKind: "assignment-entered"`
to pause at tick 1, where the sampled value of `q` is still `0000`.

### VCS DPI assignment probes

With the unmodified fixture's VCD and KDB open, call `wave_execution_map`
for `clock_tb.d` and `clock_tb.q`, using `clock_tb` as `instance` and each
leaf name as `signal`. Save the two responses as an array in `maps.json`.
Run the following in a fresh scratch directory. For the example coverage
file, list `clock_tb.d` starting at tick 1 and the single `processId` shared
by both of its selected writes. The `q` probes record its NBA evaluations.

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate maps.json generated
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -I"$PWD/generated" \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ns \
  -top clock_tb -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$PWD/wave_vpi.so" "$PWD/generated/wave_workbench_probe.sv" \
  "$PWD/generated/vpi_live_tb.sv" -o simv
./simv +wave_execution_events=raw.jsonl +wave_watch=clock_tb.clk \
  +wave_watch=clock_tb.d +wave_watch=clock_tb.q
cp live.vcd reference.vcd
node "$repo/scripts/verilator-execution.mjs" seal-vpi reference.vcd raw.jsonl \
  sealed.jsonl generated/execution-probes.json coverage.json
~~~

Set `WAVE_TEST_VCS_DPI` to this scratch directory to run the replay test.
Use a `waveWorkbench.sourcePathMappings` entry from the generated testbench
path to the original fixture and a reference build manifest with the
original source hash. `wave_trace_context` at tick 4 identifies the write
to `d` at line 14. Run the same executable with **Start VCS Live Trace**
and use the `d` statement ID at line 14 for an `assignment-committed`
breakpoint. The resulting pause retains the committed `1010` value.

### VCS PLI synchronous write probes

Build the extension, then copy the files from `test/fixtures/trace/vcs_pli` into a scratch directory. The PLI task reads its second argument and writes the first. The probe records the read and intended write before the call to `tf_putp`, then samples the mapped signal immediately after `tf_putp` returns.

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate-vcs-pli calls.json generated
cc -fPIC -I"$VCS_HOME/include" -I"$repo/native" -c driver.c -o driver.o
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -I"$PWD/generated" \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_vpi.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ps \
  -top tb -P drivers.tab driver.o \
  -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$PWD/wave_vpi.so" "$PWD/tb.sv" -o simv
./simv +wave_execution_events=raw.jsonl +wave_watch=tb.target \
  +wave_watch=tb.input_value +wave_watch=tb.observed
node - <<'NODE'
const { writeFileSync } = require("node:fs");
const { sites } = require("./generated/execution-probes.json");
writeFileSync("coverage.json", JSON.stringify([
  { instance: "tb", signal: "target", start: "1", writers: [sites[0].processId] },
]));
NODE
node "$repo/scripts/verilator-execution.mjs" seal-vpi trace.vcd raw.jsonl \
  sealed.jsonl generated/execution-probes.json coverage.json
WAVE_TEST_VCS_PLI="$PWD" node --test --test-name-pattern='VCS PLI replay' \
  "$repo/test/rtl-execution.test.js"
~~~

The fixture declares write coverage for its single callback after the declaration initializer at tick 0. In MCP, attach `simv.daidir` to `trace.vcd` and call `wave_trace_context` for `tb.observed` at tick 5000 with `executionLog` set to `sealed.jsonl`.

For an online comparison, use `record-trace-run.mjs --vcs-kdb simv.daidir --manifest build.json --waveform trace.vcd -- ./simv ...` in place of the direct run above. Supply the compile-time hash of `tb.sv` in `build.json`, and keep the same watch arguments. Archive the waveform, its adjacent `.wave-build.json` and `sealed.jsonl` together before launching the live run, since the testbench writes `trace.vcd` again. Attach the archived reference waveform to `simv.daidir`, then launch `wave_live_start` with `backend: "vcs"` from the original run directory. Watch `tb.input_value`, `tb.target` and `tb.observed`.

Use `wave_live_control` with `action: "setStatementBreakpoint"`, `instance: "tb"`, `eventKind: "assignment-committed"` and the statement ID in `generated/execution-probes.json`. Resume and wait for `breakEvent.ordinal` 4 at tick 5000. Call `wave_live_trace` for `tb.observed` with the archived `executionLog`, `historyStart: "0"`, `format: "mermaid"` and `detail: "full"`. The selected replay and the upstream `target` replay match the live events. The graph traces back to `tf_getp(2)` and `tf_putp(1)` in the detailed report, and the capture still reports the `externalPliCallbacks` coverage gap.

### VCS NBA commit probes

Use the DPI assignment probe steps with `generate-vcs-nba maps.json generated`.
In the clock fixture, include the observed `d` and `q` writers in `coverage.json`.
The capture includes the same-value commit to `q` at tick 1. It can trigger an
`assignment-committed` breakpoint with `timing: "simulator-commit"`. At tick 5,
the time graph links the NBA to the blocking write to `d` at tick 4.

To follow both KDB navigation and VIDE analysis back to the original RTL,
keep `execution-probes.json` beside the generated package. In a fresh
directory with `maps.json` and `coverage.json` for the two writers, run
the following commands after building the extension.

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate-vcs-nba maps.json generated
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -I"$PWD/generated" \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_vpi.so
node "$repo/scripts/record-vcs-build.mjs" --executable simv --discover-sources -- \
  vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ns \
  -top clock_tb -load "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
  "$PWD/wave_vpi.so" "$PWD/generated/wave_workbench_probe.sv" \
  "$PWD/generated/vpi_live_tb.sv"
node "$repo/scripts/record-trace-run.mjs" --vcs-kdb simv.daidir \
  --waveform live.vcd -- ./simv +wave_execution_events=raw.jsonl \
  +wave_watch=clock_tb.clk +wave_watch=clock_tb.d +wave_watch=clock_tb.q
node "$repo/scripts/verilator-execution.mjs" seal-vpi live.vcd raw.jsonl \
  sealed.jsonl generated/execution-probes.json coverage.json
~~~

Open `live.vcd`, attach the instrumented `simv.daidir` and query
`clock_tb.q` at tick 5 with `executionLog` set to `sealed.jsonl`.
The saved `live.vcd.wave-build.json` should list the original testbench
and its hash. The executable, its libraries and the probe map must match
`simv.wave-vcs-build.json`. Automatic path recovery requires line-preserving
edits in every instrumented file. For older maps, supply the explicit
source mappings and reference manifest described above.

Repeat the build with `vcs_nba_burst_tb.sv`, top `nba_burst_tb`, and `q` as the
selected signal. Declare its initial process as the writer from tick 1. VCS
reports one observed update for the three assignments at tick 1. Replay retains
all three evaluations, two `assignment-unobserved` events and the final observed
commit. The independent commit at tick 2 can still be attributed. Set
`WAVE_TEST_VCS_NBA` to a directory containing these two builds as `integrated`
and `burst`, with `reference.vcd` and `sealed.jsonl` in each, to run the replay test.

### VCS fixed packed writes

Use the VCS NBA probe steps with `vcs_packed_write_tb.sv`, top
`packed_write_tb`, and execution maps for `d` and `q` from the original
waveform and KDB. The map includes four blocking sites for `d` and two NBA
sites for `q`. Provide both processes in the writer coverage, with one
coverage entry per signal starting at tick 1. Watch `clk`, `d` and `q`.
Set `WAVE_TEST_VCS_PACKED_WRITE` to the directory containing the sealed log
and its `reference.vcd` to run the replay check.

With the instrumented reference open, query `packed_write_tb.q[0]` and
`packed_write_tb.q[7]` at tick 3. Their commits trace to `d[7]` and `d[0]`,
respectively. At tick 5, `q[7]` traces to the individual blocking write to
`d[0]`. Compare settled source signals between the two builds. VCS exposes
additional intermediate writes in the instrumented waveform, which is the
waveform used to verify those changes against the execution log.

### VCS fixed-target branch entry

Compile `vcs_fixed_guard_entry_tb.sv` with top `fixed_guard_tb` in
`original/`. Open its VCD with the original KDB and a matching build
manifest. Call `wave_execution_map` for `fixed_guard_tb.q` with
`captureOperands: true` and `captureGuardEntry: true`. The returned map
has the named true block on line 11 and the bare else branch on line 14.

Use the [VCS NBA commit probe steps](#vcs-nba-commit-probes) in `probe/`.
Watch `fixed_guard_tb.clk`, `.select_a`, `.a`, `.b`, and `.q` in that
order. Declare writer coverage for `q` from tick 1 using the process ID
from the map. Save `reference.vcd`, `sealed.jsonl`, and the matching build
manifest in `probe/`, including the instrumented executable hash for
online replay.

Query `wave_trace_context` at ticks 5 and 9 with the sealed log. At tick 5,
evaluation 4 samples `select_a=0` after the block changed it. Commit 6
comes from the true branch entered with `select_a=1`. The time graph follows
the observed `select_a=1` at tick 2 and labels the edge as matching the
recorded branch entry. Tick 9 associates the bare else entry value of 0
with evaluation 10 and commit 12. An online breakpoint on the first
statement's `assignment-committed` event reproduces commit 6.

~~~sh
WAVE_TEST_VCS_FIXED_GUARD=/path/to/fixture \
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
node --test --test-name-pattern='fixed-target NBA' test/mcp-headless.test.js
~~~

### VCS case branch entry

Build `vcs_case_entry_tb.sv` with top `case_entry_tb` in `original/` using
the [fixed-target branch entry steps](#vcs-fixed-target-branch-entry).
Generate a map for each of `q`, `qz`, `qx`, `qi`, and `delayed_q`
with `captureOperands: true` and `captureGuardEntry: true`. The map includes
the selected and default arm of each of the four ordinary outputs.
`delayed_q` has an NBA probe and a `#1` delay before the assignment.

Compile the generated probe in `probe/`. Pass the watch signals in this
order under `case_entry_tb`: `clk`, `sel`, `sz`, `sx`, `si`, `a`,
`b`, `q`, `qz`, `qx`, `qi`, `delayed_q`. Declare writer coverage
from tick 1 for each of the five mapped outputs. Seal the execution log
against `reference.vcd` and copy the matching build manifest with
the instrumented executable hash.

| Trace target | Case form | Branch entry at tick 5 | Evaluation / commit |
| --- | --- | --- | --- |
| `q` | `case` | `sel=0101` | 7 / 15 |
| `qz` | `casez` | `sz=10z1` | 9 / 17 |
| `qx` | `casex` | `sx=1x01` | 11 / 19 |
| `qi` | `case inside` | `si=0110` | 13 / 21 |

For each output, query `wave_trace_context` at tick 5 with
`historyStart: "0"` and the sealed log. The graph follows the selector's
tick 2 change. Each NBA samples `0000` at evaluation because its arm clears
the selector before the assignment. At tick 9 each default arm records
`0000` and its graph follows the tick 5 change. At tick 6 the delayed
write to `delayed_q` records tick 5 as the entry time when rebuilt with the
timestamped probes. Archived logs made before timestamp support retain the
original evidence. An online
`assignment-committed` breakpoint on the first `q` statement stops at
commit 15 and reproduces its branch-entry trace.

### VCS timestamped branch entry after a procedural delay

Use `vcs_timed_case_entry_tb.sv` with top `timed_case_tb` and the same
VCS NBA commit-probe steps. Map `q` with `captureOperands: true` and
`captureGuardEntry: true`. Set writer coverage from tick 1 and watch
`clk`, `sel`, `d`, and `q` in that order under `timed_case_tb`.

At tick 5, the case arm records `sel=1` before its `#3` delay. The input
returns to 1 at tick 7 and supplies `d=0x5a` in the same tick. At tick 8
evaluation 6 produces `0x5a` and commit 8 updates `q`.
`wave_trace_context` at tick 8 with `historyStart: "0"` and the sealed log
links the branch entry to the original selector change at tick 2 and the
data input to tick 7. With `historyStart: "7"`, the graph keeps the
recorded branch-entry sample at tick 5 and reports the history gap.
A live `assignment-committed` breakpoint on the selected arm reproduces
the same control and data edges.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_TIMED_CASE=/path/to/fixture \
node --test --test-name-pattern='delayed NBA' test/mcp-headless.test.js
~~~

### VCS wait resume inside a case

Use `vcs_wait_resume_tb.sv` with top `wait_resume_tb` and the same
VCS NBA commit-probe steps. Map `q` with `captureOperands: true` and
`captureGuardEntry: true`. Set writer coverage from tick 1 and watch
`clk`, `sel`, `ready`, `d`, and `q` in that order under `wait_resume_tb`.

The arm is selected at tick 5 with `sel=1`. At tick 6 the selector
changes to 0 while the process is waiting. At tick 9 `ready=1` resumes
the process and evaluation 6 schedules commit 8. Query `wave_trace_context`
at tick 9 with the sealed log and `historyStart: "0"`. The time graph
links the selection to tick 2, the wait resume to tick 9, and the data to
tick 8. Use a live `assignment-committed` breakpoint on the mapped wait
arm to reproduce the graph while paused at commit 8.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_WAIT_RESUME=/path/to/fixture \
node --test --test-name-pattern='case entry from a wait resume' test/mcp-headless.test.js
~~~

### VCS standalone wait before an NBA

Use `vcs_standalone_wait_tb.sv` with top `standalone_wait_tb` and the
VCS NBA commit-probe steps. Map `q` with `captureOperands: true` and
`captureGuardEntry: true`. Set writer coverage from tick 1 and watch
`clk`, `ready`, `d`, and `q` in that order under `standalone_wait_tb`.

The independent `wait (ready);` resumes at tick 7. A procedural `#3`
delays the assignment to tick 10, where evaluation 6 schedules commit 8.
`ready` falls at tick 8 and rises again at tick 9. Static Driver and Load
graphs link `ready` and `q` through the wait. In
`wave_trace_context` with the sealed log and `historyStart: "0"`, the
control edge follows the tick 7 resume and the data edge follows tick 9.
With `historyStart: "9"`, the graph keeps the recorded tick 7 sample
and reports the earlier history gap. The first mapped statement also
supports an online `assignment-committed` breakpoint at commit 8.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_STANDALONE_WAIT=/path/to/fixture \
node --test --test-name-pattern='independent wait' test/mcp-headless.test.js
~~~

### VCS compound wait before an NBA

Use `vcs_compound_wait_tb.sv` with top `compound_wait_tb` and the VCS
NBA commit-probe steps. Map both `q` and `q_direct` with `captureOperands`
and `captureGuardEntry`, then pass both maps in the JSON array to
`generate-vcs-nba`. Set writer coverage for both signals from tick 1.
Watch `clk`, `ready`, `inhibit`, `rescue`, `select_path`, `d`, `q`, and
`q_direct` in that order under `compound_wait_tb`.

The predicate is `ready && (!inhibit || rescue)`. Both waits resume at
tick 7 with `ready=1`, `inhibit=0`, and `rescue=0`. The time graph links
the three operands back to ticks 6, 7, and 0 respectively. The standalone
wait delays evaluation to tick 10, using data from tick 9 and reaching
commit 14. The direct wait inside a `case` arm separately records the
selector at tick 5, uses data from tick 4, and reaches commit 8 at tick 7.
Both graphs mark the transition of `inhibit` at tick 7 with
`waitResumeCause: "uniqueObservedTransition"`. The report lists that
change under **Observed changes that enabled a wait**. The predicate is
false in the waveform immediately before tick 7 and true under the
three recorded resume samples. The marker requires a single observed
operand transition in that tick and a complete observation window.
Query `q` with `historyStart: "9"` to verify that all three recorded tick 7
samples remain available when the earlier waveform history is outside
the window. Both statements can be selected in online commit breakpoints.

The probe supports local integral signals, integer literals, logical and
bitwise operators, equality and relational comparisons, and parentheses.
It samples the operands after the simulator resumes the statement.
Conditions that call functions or use other expression forms remain
eligible for static dependency analysis where VIDE can resolve them.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_COMPOUND_WAIT=/path/to/fixture \
node --test --test-name-pattern='compound wait' test/mcp-headless.test.js
~~~

### VCS masked and signed comparisons in a wait

Use `vcs_compare_wait_tb.sv` with top `compare_wait_tb`. Map `q` and
`q_direct` with `captureOperands` and `captureGuardEntry` and set writer
coverage from tick 1, as in the compound wait procedure. Watch `clk`,
`ready`, `status`, `balance`, `select_path`, `d`, `q`, and `q_direct`
in that order under `compare_wait_tb`.

The wait checks `(status & 4'b1011) === 4'b10x1` and
`balance < 4'sd0` with `ready` high. At tick 7, `status` changes from
`00x1` to `11x1`. Masking retains the unknown bit, and the case equality
becomes true. The signed `balance` was already `1111` at tick 6.
Both traces mark `status` as the observed change that enabled the wait
and include the other operand samples. The direct NBA inside the
`case` reaches commit 9 at tick 7. The independent wait followed by
a delay reaches commit 15 at tick 10.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_COMPARE_WAIT=/path/to/fixture \
node --test --test-name-pattern='masked four-state comparison' test/mcp-headless.test.js
~~~

### VCS ordered callbacks in a wait

Use `vcs_ordered_wait_tb.sv` with top `ordered_wait_tb` and the compound
wait procedure above. Watch `clk`, `ready`, `inhibit`, `rescue`,
`select_path`, `d`, `q`, and `q_direct` in that order. At tick 7,
callback 4 sets `ready` to 1 and callback 5 changes `inhibit` to 0.
Replaying the callbacks against the four-state predicate identifies
callback 5 as the transition that makes the wait condition true.

Both the direct commit at tick 7 and the delayed commit at tick 10
return `waitResumeCause: "orderedCallbacks"` and
`waitResumeCallbackOrdinal: 5` on the `inhibit` edge.
This attribution requires complete callbacks for the operands,
agreement with the waveform and the recorded resume samples, and a
predicate that stays true after the enabling transition within the
slot. On an incomplete trace, the graph retains the available operand
samples and candidate edges.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_ORDERED_WAIT=/path/to/fixture \
node --test --test-name-pattern='ordered callbacks in the same tick' test/mcp-headless.test.js
~~~

### VCS repeated changes in a wait

Use `vcs_repeated_wait_tb.sv` and top `repeated_wait_tb` with the same
execution maps, writer coverage and watched signals as the ordered
wait example. At tick 7, callbacks 4 and 5 change `ready` to 1 and back
to 0. Callback 6 clears `inhibit`. Callback 7 changes `ready` to 1
again and makes the predicate true. In the time graph, callback 7
is the third change of `ready` in that tick. The first change to the
same value is retained as a candidate without the cause marker.
Check direct commit 10 at tick 7 and delayed commit 16 at tick 10.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_REPEATED_WAIT=/path/to/fixture \
node --test --test-name-pattern='repeated same-value changes' test/mcp-headless.test.js
~~~

### VCS wait resumed during a pulse

Use `vcs_pulsed_wait_tb.sv` with top `pulsed_wait_tb` and the ordered
wait procedure. Build the probe with the current `native/vpi_execution.c`.
At tick 7, callback 5 clears `inhibit` and the simulator resumes both
waits. Callbacks 7 and 8 set and clear `inhibit` again in the same tick.
Both NBA evaluations preserve a resume boundary of 6 in
`guardEntryNextOrdinals`. The boundary is exclusive, so only callbacks
with a smaller ordinal can explain the recorded resume.

Check that direct commit 10 at tick 7 and delayed commit 16 at tick
10 both identify callback 5 and the first `inhibit` change in the slot.
Recordings with complete operand callbacks and matching waveform
history can use the boundary to distinguish multiple true intervals.
Earlier recordings use the existing whole-slot inference.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_PULSED_WAIT=/path/to/fixture \
node --test --test-name-pattern='condition is true twice' test/mcp-headless.test.js
~~~

### VCS upstream writer of a wait condition

Use `vcs_wait_driver_tb.sv` with top `wait_driver_tb`. In addition to
the two NBA maps from the pulse example, map `inhibit` with
`captureOperands: true` and include all three of its blocking writers
in the coverage declaration. Watch `clk`, `ready`, `inhibit`, `rescue`,
`select_path`, `d`, `q`, `q_direct`, `trigger_value`, and `later_value`
in that order.

At tick 7, the first blocking assignment to `inhibit` emits callback 7
and commit 8. Its captured operand comes from `trigger_value` at tick 3.
The wait resumes before event 9. The later write to the same value emits
callback 14 and commit 15. Query `q` at tick 10 or `q_direct` at tick 7
with `output: "paged"`. In `wave_trace_graph_path`, select
`{"signal":"wait_driver_tb.inhibit","tick":"7","callbackOrdinal":7}` or
`{"signal":"wait_driver_tb.trigger_value","tick":"3","callbackOrdinal":1}`.
The paths should have one and two edges respectively and retain the
blocking writer at RTL line 33.

To verify continuation, add `maxTemporalEdges: 1`,
`maxTemporalGaps: 128` and `followContinuations: 0` to the paged query
for `q`. Its first frontier entry should select the first change of
`inhibit` at tick 7. Call `wave_trace_resume` with
`followContinuations: 1` on that cursor. The joined gap should retain
callback 7 and the upstream commit 8. Both callback selectors above
should return the same hop counts in the combined graph. For live
verification, stop at the commit of `q` and run the same operations
using `wave_live_trace` as the initial query.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_WAIT_DRIVER=/path/to/fixture \
node --test --test-name-pattern='exact VCS wait cause' test/mcp-headless.test.js
~~~

### VCS dynamic packed writes

Use the VCS NBA probe steps with `vcs_dynamic_write_tb.sv`, top
`dynamic_write_tb`, and an execution map for `q`. The execution map includes
the simple index variable `index` at line 10. Include the `q` writer in the
coverage file from tick 1. Watch `clk`, `d`, `index` and `q`, using the same
watch order for the offline recording and live session. Set
`WAVE_TEST_VCS_DYNAMIC_WRITE` to the directory with the sealed log and its
`reference.vcd` for the replay test.

Query `dynamic_write_tb.q[-1]` at tick 2. The commit targets bit −1 even
though `index` has reached 2 by the end of that slot. At tick 4, the
commit targets bit 2 and the index waveform ends in X. Unknown and
out-of-range indices at ticks 6 and 8 have no writable bits. Current
probes record `assignment-no-target` for both evaluations. At
tick 10, the commit to `q[1]` can still be attributed.

Use `vcs_no_target_tb.sv`, top `no_target_tb`, and a map for `q` to
exercise valid commits in the same slot as an invalid selection. Watch
`no_target_tb.index`, `no_target_tb.first`, `no_target_tb.second`, and
`no_target_tb.q` in that order. Declare writer coverage for `q` from tick 1.
The original and instrumented VCDs both show `0000`, `0001`, and `0011`
at ticks 0, 2, and 4. The sealed log pairs the two no-target outcomes with
evaluations 2 and 10. Commits 6 and 13 write bits 0 and 1 respectively.
Set `WAVE_TEST_VCS_NO_TARGET` to the directory containing `reference.vcd`
and `sealed.jsonl` to run the replay test.

### VCS indexed packed writes

Use the VCS NBA probe steps with `vcs_indexed_write_tb.sv`, top
`indexed_write_tb`, and execution maps for `ascending` and `descending`
from the original VCD and KDB. The maps include the direction and literal
width for each indexed part-select. Declare both writers from tick 1.
Watch `clk`, `d`, `index`, `ascending` and `descending` in that order.
Set `WAVE_TEST_VCS_INDEXED_WRITE` to the directory containing
`reference.vcd` and `sealed.jsonl` to run the replay check.

At tick 4 the two commits target `[4:5]` and `[4:3]` respectively, using
the captured base 4 even though the value of `index` at the end of the
slot is 7. Both bit 4 queries trace to `d[1]`. The evaluations retain
the attempted ranges `[7:8]` at tick 6 and `[0:-1]` at tick 8. When the
current probe verifies the in-range bits, the commit lists both the
actual and attempted ranges. Older captures can report these outcomes
as unobserved. The unknown index at tick 10 produces
`assignment-no-target`. Later in-bounds commits remain verifiable.

Use `vcs_guarded_indexed_nba_tb.sv` and map `q` with
`captureGuardEntry: true` to exercise nested guards on an indexed
part-select. Keep the original KDB in `original/`. Watch `req`, `idx`,
`q`, and `dest` in order and declare the sole procedural writer of `q`
from tick 1. Put the verified waveform and sealed recording in
`probe/reference.vcd` and `probe/covered.jsonl`. At tick 7,
the NBA selects `[2:3]` using the value of `dest` from tick 6.
The subsequent transition of `dest` to zero happens after the NBA
evaluation. The trace for `q[2]` should retain this target index and
the two source bits sampled at the branch entries.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_GUARDED_INDEXED_NBA=/path/to/fixture \
node --test --test-name-pattern='recorded guards and target' test/mcp-headless.test.js
~~~

For a single-bit blocking write, repeat with
`vcs_guarded_indexed_blocking_tb.sv` and top
`guarded_indexed_blocking_tb`. The commit at tick 7 writes bit 2 and
retains the two branch-entry reads. At tick 8 the target index is
unknown. `wave_execution_trace` pairs the two recorded branch-entry
samples on evaluation 10 with the `assignment-no-target` outcome 11.
Use `WAVE_TEST_VCS_GUARDED_INDEXED_BLOCKING` and the same Node test
command to verify both cases.

Use `vcs_partial_target_tb.sv`, top `partial_tb`, to exercise clipping
at both ends of ascending and descending declarations. Map writes to
`asc_left`, `asc_right`, `desc_left`, and `desc_right`, and declare
coverage for each from tick 1. Watch these four signals in that order
followed by `d`, `hi`, `lo`, `zero`, and `above`. VCS T-2022.06-SP2
records four same-value commits at tick 2. At tick 4 the committed bit
of each signal becomes 1 and traces to `d[0]` at tick 3. Set
`WAVE_TEST_VCS_PARTIAL_TARGET` to the directory containing
`reference.vcd` and `sealed.jsonl` to run the replay regression.

### VCS overlapping packed writes

Use the VCS NBA probe steps with `vcs_overlap_write_tb.sv`, top
`overlap_write_tb`, and execution maps for `q` and `mixed` from the original
waveform and KDB. Declare both writers starting at tick 1. Watch
`clk`, `a`, `b`, `q` and `mixed` in the same order in both sessions.
Set `WAVE_TEST_VCS_OVERLAP_WRITE` to the directory with the sealed log and
its `reference.vcd` for the replay check.

For the projected `wave_trace_signal` check, set `WAVE_TEST_VCS_OVERLAP_REPORT`
to the parent of `original/simv.daidir`, `workspace/` and `probe/`.
Keep `reference.vcd`, `reference.vcd.wave-build.json` and `covered.jsonl`
in `probe/`. On `q[1]`, callbacks 7 and 9 select commits 8 and 10.
Both queries report the settled cursor at commit 10. Commit 12 writes
another bit.

At tick 2, the current probes record distinct commits for `q[2:1]`,
`q[1:0]`, and `q[3]`. Query `q[1]` with `changeOrder: 1` and
`changeOrder: 2` to trace the two changes to `a[0]` and `b[1]`.
Repeat with `wave_live_trace` using `executionLog` and the corresponding
instrumented VCD. The live snapshot contains the settled value and the
verified callbacks restore both changes. The `mixed` writes use separate
markers for the dynamic range, fixed range, and whole-variable writes.
At tick 2, `mixed[1]` changes twice and traces to `a[0]` and `b[1]`
respectively. At tick 4, the `mixed[2]` query follows the whole-variable
write of `4'b1000`. To include the index and control values, append `index` and
`phase` to the watch list in both recordings. Older captures can report
some overlapping commits as unobserved. Compare the settled values with
the original VCD and use the instrumented VCD for replay.

### Nested packed concatenation writes

Create `workspace/`, `original/`, `vcs/` and `xcelium/` under a scratch
directory. Copy `packed_concat_tb.sv` into `original/` and list it in
`original/sources.f`. In `original/`, build `simv.daidir` with VCS
`-full64 -sverilog -debug_access+all -kdb -top packed_concat_tb -f sources.f`.
Run `./simv` and also generate the Verilator design in that directory.

~~~sh
verilator --json-only -Wno-fatal --top-module packed_concat_tb \
  --json-only-output design.tree.json --json-only-meta-output design.tree.meta.json \
  -f sources.f
~~~

Use the matching VIDE fork. Open the original VCD with `wave_open`
and attach the KDB with `wave_design_attach`. Call `wave_execution_map`
with `instance: "packed_concat_tb"`, `taggedNba: true`, `captureOperands: true`
and `signal` set to `q`, `p`, then `r`. Save the array of three responses
as `vcs/maps.json`. Repeat with `design.tree.json` and the absolute path
to `sources.f` as `filelist`, saving `xcelium/maps.json`. Both paths should
produce identical sets of 7, 4 and 4 sites. Keep the original HDL path
in the maps and manifests.

Follow the [VCS probe build](#vcs-nba-commit-probes) in `vcs/` and the
[Xcelium probe build](#tagged-nba-commits-in-xcelium) in `xcelium/`.
Generate probes from the complete array in each directory. Declare
the process IDs of all three signal writers in `coverage.json`, with
`start: "1"`. Watch `q`, `p`, `r`, `d` in order. Run the unmodified HDL
with the same four VPI watches under each simulator in a separate directory.
Check that each `signal-value-changed` sequence matches its own reference.
Seal the instrumented `live.vcd` and `raw.jsonl` as `verified.jsonl` using
`--reference-wave` with that simulator's original VCD. Place
`live.vcd.wave-build.json` beside each capture as in the same-range example.
Use the SHA-256 of the VCS `simv` for live replay.

From the Workbench checkout run the optional MCP test with both readers
available. Set `fixture` to the absolute scratch path.

~~~sh
WAVE_TEST_PACKED_CONCAT="$fixture" node --test \
  --test-name-pattern='VCS and Xcelium preserve nested' test/mcp-headless.test.js
~~~

At 4 ns the high and low parts of `q` come from `d[4:3]` and `d[1:0]`.
VCS reports one bus change with two writers. Xcelium reports two ordered
changes. At 5 ns both parts are written again with identical values. At
7 ns check ascending `p[0:1]` and `q=0xz0`. For live VCS, copy the built
VCD and manifest before relaunching the harness. Watch the same four
signals and pause successively on `q=0100`, `q=1110` and `p=00`.
Run `wave_trace_signal` in `mode: "live"` with `detail: "full"`,
`historyStart: "0"` and each selected tick, with and without `executionLog`.
Compare changes, callback IDs, selected commits, source lines and operands.

### Same-range NBA writes in VCS and Xcelium

Copy `same_range_tb.sv` into `original/` under a scratch directory.
Write `same_range_tb.sv` to `original/sources.f`. Build the original
with VCS and KDB in that directory. Follow the [VCS NBA probe steps](#vcs-nba-commit-probes)
in `probe/` using an execution map for `same_range_tb.q` with
`captureOperands: true`. Declare its initial process as the writer
from tick 1. Watch `q`, `a`, `b`, and `c` in that order.
Use `probe/reference.vcd` and `probe/covered.jsonl` for replay and keep
the KDB at `original/simv.daidir`. Save the build manifest in
`probe/reference.vcd.wave-build.json`. From the fixture directory:

~~~sh
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const sha256 = path => createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const source = fs.realpathSync("original/same_range_tb.sv");
fs.writeFileSync("probe/reference.vcd.wave-build.json", JSON.stringify({
  format: "wave-workbench-build", schemaVersion: 1,
  waveformSha256: sha256("probe/reference.vcd"), harnessSha256: sha256("probe/simv"),
  files: [{ path: source, sha256: sha256(source) }], roots: [source],
  defines: [], include_dirs: [], top_modules: ["same_range_tb"],
}));
JS
~~~

Generate the elaboration tree in `original/` with Verilator 5.054.
In `xcelium/`, build the VPI callback recorder and run the same original
source with Xcelium. Set `repo` to the Wave Workbench checkout and
`xcelium_include` to Xcelium's `tools/include` directory.

~~~sh
(cd original && verilator --json-only --top-module same_range_tb \
  --json-only-output same_range.tree.json \
  --json-only-meta-output same_range.tree.meta.json same_range_tb.sv)
(
  cd xcelium
  cc -std=c11 -shared -fPIC -I"$xcelium_include" \
    "$repo/native/vpi_execution.c" -o wave_vpi.so
  xrun -64bit -sv -access +rwc -top same_range_tb \
    -loadvpi "$PWD/wave_vpi.so:wave_workbench_register_vpi" \
    ../original/same_range_tb.sv +wave_execution_events=raw.jsonl \
    +wave_watch=same_range_tb.q +wave_watch=same_range_tb.a \
    +wave_watch=same_range_tb.b +wave_watch=same_range_tb.c
  node "$repo/scripts/verilator-execution.mjs" seal-vpi live.vcd raw.jsonl sealed.jsonl
)
~~~

VCS T-2022.06-SP2 records three evaluations in each slot, two
`assignment-unobserved` outcomes and the final commit (11 at 2 ns and 20
at 4 ns). The 4 ns commit preserves the bus value. The bit-level time
trace reports incomplete transition evidence for both slots. Xcelium
23.09-s013 records all three bus changes in each slot in both VCD and VPI.
At 4 ns, `q[2]` changes twice. Query with `changeOrder` 1 and 2 for
callback ordinals 9 and 11. The time trace reports matching callback values
and keeps assignment evidence at candidate confidence.

Create `workspace/` under the fixture directory and run the regression
with the modified VIDE server.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_NBA_SAME_RANGE=/path/to/fixture \
node --test --test-name-pattern='same-range NBA|signal reports distinguish' test/mcp-headless.test.js
~~~

### VCS site tags for coalesced writes

Use the `original/` build of `same_range_tb.sv` from the previous section.
Create sibling directories `workspace/` and `vcs-schedule/`. Open
`original/live.vcd` with `original/simv.daidir` and request `wave_execution_map`
with `instance: "same_range_tb"`, `signal: "q"`, `captureOperands: true` and
`captureNbaSchedule: true`. Save an array containing the full response in
`vcs-schedule/maps.json`. In `vcs-schedule/`, run the following commands.

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate-vcs-nba maps.json generated
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" -I"$PWD/generated" \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_nba.so
vcs -full64 -sverilog -kdb -debug_access+all +vpi -timescale=1ns/1ns \
  -top same_range_tb -load "$PWD/wave_nba.so:wave_workbench_register_vpi" \
  "$PWD/wave_nba.so" generated/wave_workbench_probe.sv generated/same_range_tb.sv -o simv
./simv +wave_execution_events=raw.jsonl +wave_watch=same_range_tb.q \
  +wave_watch=same_range_tb.a +wave_watch=same_range_tb.b \
  +wave_watch=same_range_tb.c +wave_watch=same_range_tb.done
cp live.vcd reference.vcd
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const sha256 = path => createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const source = fs.realpathSync("../original/same_range_tb.sv");
const { sites } = require("./generated/execution-probes.json");
const writers = [...new Set(sites.map(site => site.processId))];
fs.writeFileSync("coverage.json", JSON.stringify([{ instance: "same_range_tb", signal: "q", start: "1", writers }]));
fs.writeFileSync("reference.vcd.wave-build.json", JSON.stringify({
  format: "wave-workbench-build", schemaVersion: 1, files_complete: true,
  waveformSha256: sha256("reference.vcd"), harnessSha256: sha256("simv"),
  files: [{ path: source, sha256: sha256(source) }], roots: [source],
  defines: [], include_dirs: [], top_modules: ["same_range_tb"],
  runtime: { workingDirectory: process.cwd(), plusargs: [] },
}));
JS
node "$repo/scripts/verilator-execution.mjs" seal-vpi reference.vcd raw.jsonl verified.jsonl \
  generated/execution-probes.json coverage.json --reference-wave ../original/live.vcd
WAVE_TEST_VCS_NBA_SCHEDULE="$PWD/.." node --test --test-name-pattern="VCS site tag" "$repo/test/mcp-headless.test.js"
~~~

Use `wave_trace_signal` on `same_range_tb.q` at ticks 2 and 4 with
`detail: "full"`, `historyStart: "0"` and `executionLog` pointing to `verified.jsonl`.
Compare `timing.summary.writes.outcomes` and `writeMermaidPages` with live
queries paused at `q=1101` and `done=1`. The six `nba-tag-observed` records
point to distinct evaluations. VCS T-2022.06-SP2 already reads `10` at the
first site callback of each tick. Both ticks retain two unobserved outcomes
and one verified commit. The site callbacks describe the order in which VPI
observed the extra tags. Intermediate bus values require separate evidence.

### Tagged NBA commits in Xcelium

Use `original/`, `workspace/` and the unmodified `xcelium/live.vcd` from
the preceding example. The elaborated JSON and `sources.f` are sufficient
for the modified VIDE. In one MCP session, open that VCD, attach
`original/same_range.tree.json` with `wave_design_attach` and call
`wave_execution_map` with these arguments. Resolve the filelist relative
to the MCP workspace.

~~~json
{
  "instance": "same_range_tb", "signal": "q", "taggedNba": true,
  "captureOperands": true, "filelist": "../original/sources.f"
}
~~~

Save the result as a one-element JSON array in `xc-json/maps.json`.
Expect one blocking initialization and six nonblocking assignments.
Run these commands in a fresh `xc-json/` directory. The coverage declaration
applies to this fixture's single writer from tick 1.

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate-xcelium-nba maps.json generated
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const { sites } = require("./generated/execution-probes.json");
const writers = [...new Set(sites.map(site => site.processId))];
if (sites.length !== 7 || writers.length !== 1) throw Error("Check the same_range_tb map");
fs.writeFileSync("coverage.json", JSON.stringify([
  { instance: "same_range_tb", signal: "q", start: "1", writers }
]));
JS
cc -std=c11 -shared -fPIC -I"$xcelium_include" -Igenerated \
  -DWAVE_WORKBENCH_VCS_PROBES "$repo/native/vpi_execution.c" -o wave_nba.so
xrun -64bit -sv -access +rwc -timescale 1ns/1ns -top same_range_tb \
  -loadvpi "$PWD/wave_nba.so:wave_workbench_register_vpi" -sv_lib "$PWD/wave_nba.so" \
  generated/same_range_tb.sv +wave_execution_events=raw.jsonl \
  +wave_watch=same_range_tb.q +wave_watch=same_range_tb.a \
  +wave_watch=same_range_tb.b +wave_watch=same_range_tb.c
node "$repo/scripts/verilator-execution.mjs" seal-vpi live.vcd raw.jsonl verified.jsonl \
  generated/execution-probes.json coverage.json --reference-wave ../xcelium/live.vcd
node --input-type=commonjs <<'JS'
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const sha256 = path => createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const source = fs.realpathSync("../original/same_range_tb.sv");
fs.writeFileSync("live.vcd.wave-build.json", JSON.stringify({
  format: "wave-workbench-build", schemaVersion: 1,
  waveformSha256: sha256("live.vcd"), harnessSha256: sha256("generated/execution-probes.json"),
  files: [{ path: source, sha256: sha256(source) }], roots: [source],
  defines: [], include_dirs: [], top_modules: ["same_range_tb"],
}));
JS
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide WAVE_TEST_XCELIUM_NBA="$PWD" \
  node --test --test-name-pattern='Xcelium NBA tags' "$repo/test/mcp-headless.test.js"
~~~

On Xcelium 23.09-s013 the module-local DPI imports identify the writing
instance. The assignment updates its target before the tag callback.
At 4 ns `q[2]` changes twice. With this recorder the second change maps to
callback 24, commit 25 and line 22. The test checks 13 bus and bit selections
against the original source. Recheck callback order and compare the original
waveform for other scheduler versions.

### VCS packed dependency with an unresolved guard

Build `vcs_unresolved_control_tb.sv` with VCS as top
`unresolved_control_tb` using `-kdb -debug_access+all -timescale=1ns/1ns`.
In the generated VCD, query `q[3]` at tick 2. The Driver graph identifies
`data[0]`, and the time graph includes its change at tick 1. The report
marks the `$time` guard as unresolved. The Load query for `data[1]`
excludes `q[3]` and retains the unresolved call that drives `r`.

For execution replay, generate the NBA probes using the `q` statement map
from the original VCD and KDB. Watch `clk`, `data` and `q` in both sessions.
The commit query and live breakpoint can identify the write to `q[3]` at
tick 2 while the report retains the static control gap.

### VCS undumped packed write history

Use `vcs_undumped_packed_tb.sv` with top `undumped_packed_tb`. Obtain the
execution maps for `q` and `result` from an original waveform with `q`
dumped. Enable operand capture on the `result` assignment and declare
writer coverage for both signals from tick 1. For the instrumented run,
use the fixture's dump list and watch `clk`, `hi`, `lo` and `result`.

At tick 5, the time graph traces `result` through `q[4:5]` at tick 1 and
`q[6:7]` at tick 3 to the corresponding bits of `hi` and `lo`. To check
partial recovery, omit the source hash for the second write in the replay
log. Bits 6 and 7 then show their captured values at tick 5.

Repeat with `vcs_undumped_overlap_tb.sv`, top `undumped_overlap_tb`,
and add `recovery` to the watch list. At tick 5, the captured values of
bits 6 and 7 remain visible because an overlapping commit at tick 3
was unobserved. Bits 4 and 5 still trace to tick 1. At tick 7, bits 6
and 7 trace to the confirmed recovery write at tick 5 and its RHS.

### VCS recorded shift and mux operands

Use `vcs_recorded_selectors_tb.sv` and the [VCS NBA commit probe steps](#vcs-nba-commit-probes).
Keep the original build in `original/` and the instrumented build in `probe/`.
Compile the original with top `tb`. Place `live.vcd.wave-build.json` next to
the original VCD. Use the `wave-workbench-build` format, schema version 1,
top `tb`, the original source in `roots` and `files`, and the SHA-256 hashes
of the source and VCD. Set `include_dirs` and `defines` to empty arrays.
Open `original/live.vcd` with `original/simv.daidir` attached.
Call `wave_execution_map` for `tb` and each
of `q` and `r`, with `captureOperands: true`. Save both results in the
array passed to `generate-vcs-nba`, writing to `probe/generated/`.

Compile the generated testbench and probe with top `tb`. Run the instrumented
executable from `probe/` and record `raw.jsonl`. Use these watch signals in
order: `tb.clk`, `tb.a`, `tb.b`, `tb.amount`, `tb.choose`, `tb.q`, and
`tb.r`. Copy the resulting `live.vcd` to `reference.vcd` and seal the events
to `sealed.jsonl`. Declare writer coverage from tick 1 for `tb.q` and `tb.r`
with the corresponding process IDs from `generated/execution-probes.json`.
Copy the original build manifest to `reference.vcd.wave-build.json`.
Use absolute paths for the original source so both manifests resolve it
from their respective directories. Set `waveformSha256` to the SHA-256
of the reference VCD and `harnessSha256` to the SHA-256 of the
instrumented `probe/simv`.

From the repository root, use the modified VIDE and run the MCP regression
against the directory containing `original/` and `probe/`.

~~~sh
WAVE_WORKBENCH_VIDE_PATH=/path/to/vide \
WAVE_TEST_VCS_RECORDED_SELECTORS=/path/to/fixture \
node --test --test-name-pattern='recorded VCS shift' test/mcp-headless.test.js
~~~

The test breaks on the commit to `q` at tick 3, traces `q[5]` and `r[3]` to
`a[4] @ 1 ns`, and verifies that a changed recorded shift amount removes
the execution attribution. It then runs the simulation to exit and compares
the online and offline raw recordings.

### VCS same-tick RHS combinations

Build `vcs_multi_rhs_tb.sv` with top `multi_rhs_tb`. Use the VCS NBA
probe steps for `left_q`, `right_q`, `and_q` and `or_q` with writer
coverage starting at tick 1. Watch `clk`, `seed`, `left_q`, `right_q`,
`and_q` and `or_q` in the same order offline and live.

At tick 3, both source registers fall from 1 to 0 while the two result
registers rise to 1. The recorded RHS in the AND trace retains the
pair `(1,1)`. The OR trace retains `(0,1)`, `(1,0)` and `(1,1)`.
The time graph shows the number of compatible observed combinations,
and the detailed report lists each pair. The live and offline traces
can be queried through MCP.

Repeat in a fresh directory with `captureOperands: true` in the
`wave_execution_map` requests. The returned maps contain
`sampleOperands: ["left_q", "right_q"]` for `and_q` and `or_q`.
Pass the returned maps directly to the generator. In both evaluations at
tick 3, the log records the actual inputs as `operandValues`. Both queries
retain only `(1,1)` when those values are available. Replay the same log
with the operand fields omitted to verify the three OR candidates again.

To reproduce a missing waveform source, change the generated copy's
`$dumpvars` list to `clk, seed, left_q, and_q, or_q` and omit
`right_q` from both VPI watch lists. Keep its operand capture enabled.
With complete writer coverage, the OR trace links the captured `right_q=1`
to commit 7 at tick 1 and continues to `seed`. The graph retains the waveform
gap and traces the dumped `left_q` to tick 1. If the replay log omits
`right_q`'s writer coverage, the same query shows the captured sample at
tick 3 with evaluation order 16.

### VCS startup operand reads

Build `vcs_startup_operand_tb.sv` with top `startup_tb`. Follow the VCS NBA
probe steps with writer coverage starting at tick 0 for `seed`, `early` and
`late`. Request `captureOperands: true` for the two result signals and watch
`seed`, `early` and `late` in that order. Use the instrumented VCD for replay.

At tick 0, the VCD shows `seed=1`. The evaluation for `early` reads
`seed=0`, and the evaluation for `late` reads `seed=1` after the blocking
write. With `executionLog`, the time graph links each initial result sample
to its recorded commit. The `early` graph retains the captured operand and
its waveform evidence gap. The `late` graph reaches the blocking write to
`seed` in the same slot.

### VCS elaborated parameter values

Build `vcs_parameter_values_tb.sv` with top `parameter_tb` and options
`-kdb -debug_access+all -timescale=1ns/1ns`. Set
`WAVE_TEST_NPI_PARAMETER_KDB` to the resulting `simv.daidir` and run
`node --test --test-name-pattern='integral parameters' test/kdb.test.js`
with the Verdi SDK backend. The fixture checks different parameter values
for two instances with a shared declaration, including signed, 68-bit and
four-state values. Real and string parameters have declaration locations
and their integral value field is absent.

### Verdi FSDB window seed

Build `selective_dump_tb.sv` with VCS, top `selective_tb` and the
Verdi FSDB PLI. Run the simulator and set `WAVE_TEST_VERDI_SEED_FSDB`
to its `selective.fsdb`. Run
`node --test --test-name-pattern='window seed keeps' test/backend.test.js`
with the Verdi SDK backend. The regression checks that a query at tick 4
returns the source event at tick 3. It also queries the transition itself
and a window straddling it.

## Interface arrays with named modports

Run VCS in a scratch directory with `fixture` set to the absolute path of
`modport_array_tb.sv` and `VERDI_HOME` set to the Verdi installation.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
vcs -full64 -kdb -sverilog -timescale=1ns/1ns -debug_access+all -top array_tb \
  -P "$pli/novas.tab" "$pli/pli.a" "$fixture" -o simv
./simv
~~~

Open `array.vcd` or `array.fsdb` from that directory with the independent
reader. A Driver or time trace of `array_tb.p` at tick 1 reaches
`channels[4].data` and `a`. The trace of `array_tb.n` at tick 3 reaches
`channels[5].data` and `b`. A Load trace from either member or TB input
reaches its corresponding output. The FSDB also exposes the per-element
sender and receiver aliases.

For automated checks, set `WAVE_TEST_MODPORT_ARRAY_KDB` to the generated
`simv.daidir` and `WAVE_TEST_MODPORT_ARRAY_FSDB` to `array.fsdb`. Use
`WAVE_TEST_INDEPENDENT=1` to exercise independent KDB reverse bindings.

Repeat the build with `modport_array_expr_tb.sv` to exercise selection by
constant arithmetic and a generate loop. The writer at `src.drive[0]` uses
`link[7]` and the one at `src.drive[1]` uses `link[6]`. The sink uses
`-(2-1)` and `2*2-4` to select the corresponding receiver members. The VCD
and FSDB preserve the same output transition ticks as the fixed-index fixture.

Build `modport_array_param_tb.sv` with the same command to exercise
per-instance integer parameters. `lx.DEST` is 7 and `ly.DEST` is 6 after
evaluating their localparams. `rx.DEST` is −1 and `ry.DEST` is 0. The Driver
and Load graphs keep the two channels separate. The time graph labels these
values as elaborated parameters. Set `WAVE_TEST_PARAMETER_INTERFACE_KDB` to
the generated `simv.daidir` for the independent reader regression.

## Independent KDB port connections

The same VCS command can build `generic_interface_tb.sv` with `-top generic_tb`.
The two copies of the generic source and sink ports connect to unrelated
interface types that both declare `data`. The VCD and FSDB show
`p` changing at tick 1 through `x.data` and `n` changing at tick 3 through
`y.data`. Set `WAVE_TEST_GENERIC_INTERFACE_KDB` to the generated
`simv.daidir` and `WAVE_TEST_GENERIC_INTERFACE_FSDB` to `generic.fsdb`
for the reader regressions.

Use `generic_modport_tb.sv` with the same top and command to pass explicit
sender and receiver views to the generic ports on channel `x`. The modules
on channel `y` forward their typed views through a wrapper. Both waveforms
give the same transition ticks as `generic_interface_tb.sv`. In FSDB, the
sender `tx` and receiver `rx` alias paths trace to each channel's `data`.
Set `WAVE_TEST_GENERIC_MODPORT_KDB` to the resulting `simv.daidir` for the
independent KDB regression.

Use `generic_array_tb.sv` with the same top and VCS command for generic
interface arrays. The two pairs of module instances use different interface
types. The source formals have bounds `[7:6]` and the sink formals `[-1:0]`.
The outputs `p`, `n`, `r`, and `s` rise at ticks 1–4 through
`x[4]`, `x[5]`, `y[3]`, and `y[2]`, respectively. Set
`WAVE_TEST_GENERIC_ARRAY_KDB` and `WAVE_TEST_GENERIC_ARRAY_FSDB` to the
generated database and FSDB for the binding and repeated-declaration regressions.

Compile and run `independent_ports_tb.sv` with VCS from a scratch directory.

~~~sh
vcs -full64 -kdb -sverilog -debug_access+all -timescale=1ns/1ns \
  -top ports_tb independent_ports_tb.sv -o simv
./simv
~~~

Set `WAVE_TEST_INDEPENDENT_PORTS_KDB` to the resulting `simv.daidir` and run
`WAVE_TEST_INDEPENDENT=1 node --test test/kdb.test.js`. The fixture covers
named, positional, shorthand, wildcard, non-ANSI, and bidirectional ports,
plus a generate scope and both open and concatenated connections. Add
`+define+WAVE_TEST_FSDB` and the Verdi VCS PLI when generating `ports.fsdb` for
the independent waveform and KDB integration check.

## Static trace through an undumped bus

Build both Wave Workbench readers and the modified VIDE first. Set `VCS_HOME`,
`VERDI_HOME` and `WAVE_WORKBENCH_VIDE_PATH`. From the extension root, record
VCD and FSDB runs against the same KDB for each design. The multidimensional
port case requests `+all` so VCS records each packed row in FSDB.

```bash
set -e
repo=$PWD
cases=$(mktemp -d)
pli=$VERDI_HOME/share/PLI/VCS/LINUX64
vpi=$cases/wave_vpi.so
cc -std=c11 -shared -fPIC -I"$VCS_HOME/include" native/vpi_execution.c -o "$vpi"
for top in port_types_tb undumped_packed_tb packed_queries_tb packed_ports_tb packed_lanes_tb named_elements_tb packed_counters_tb typed_structs_tb matrix_fields_tb loop_reductions_tb generated_tree_tb generated_loops_tb generate_locals_tb enum_lookup_tb
do (
  mkdir "$cases/$top"
  cd "$cases/$top"
  src=vcs_${top}.sv
  cp "$repo/test/fixtures/trace/$src" .
  printf '%s\n' "$src" >sources.f
  extra=()
  if [[ $top == generate_locals_tb || $top == enum_lookup_tb || $top == packed_lanes_tb || $top == generated_loops_tb || $top == packed_queries_tb || $top == named_elements_tb || $top == packed_counters_tb || $top == generated_tree_tb || $top == matrix_fields_tb || $top == loop_reductions_tb ]]; then
    extra=(+vpi -load "$vpi:wave_workbench_register_vpi" "$vpi")
  fi
  node "$repo/scripts/record-vcs-build.mjs" --executable simv \
    --source "$src" -- "$VCS_HOME/bin/vcs" \
    -full64 -sverilog -debug_access+all -kdb -nogenid_db \
    -top "$top" +define+WITH_FSDB "${extra[@]}" -P "$pli/novas.tab" "$pli/pli.a" -f sources.f
  node "$repo/scripts/record-trace-run.mjs" --vcs-kdb simv.daidir \
    --waveform live.vcd -- ./simv
  node "$repo/scripts/record-trace-run.mjs" --vcs-kdb simv.daidir \
    --waveform live.fsdb -- ./simv +dumpFSDB
)
done
export WAVE_TEST_VCS_UNDUMPED_PACKED=$cases/undumped_packed_tb
export WAVE_TEST_VCS_PORT_TYPES=$cases/port_types_tb
export WAVE_TEST_VCS_PACKED_QUERIES=$cases/packed_queries_tb
export WAVE_TEST_VCS_PACKED_PORTS=$cases/packed_ports_tb
export WAVE_TEST_VCS_PACKED_LANES=$cases/packed_lanes_tb
export WAVE_TEST_VCS_NAMED_ELEMENTS=$cases/named_elements_tb
export WAVE_TEST_VCS_PACKED_COUNTERS=$cases/packed_counters_tb
export WAVE_TEST_VCS_TYPED_STRUCTS=$cases/typed_structs_tb
export WAVE_TEST_VCS_GENERATED_TREE=$cases/generated_tree_tb
export WAVE_TEST_VCS_MATRIX_FIELDS=$cases/matrix_fields_tb
export WAVE_TEST_VCS_LOOP_REDUCTIONS=$cases/loop_reductions_tb
export WAVE_TEST_VCS_GENERATED_LOOPS=$cases/generated_loops_tb
export WAVE_TEST_VCS_GENERATE_LOCALS=$cases/generate_locals_tb
export WAVE_TEST_VCS_ENUM_LOOKUP=$cases/enum_lookup_tb
for independent in 0 1
do
  WAVE_TEST_INDEPENDENT=$independent node --test \
    --test-name-pattern='undumped ascending bus|non-ANSI ports|packed dimension queries|multidimensional packed ports|packed struct lanes|type parameter arrays|packed counter feedback|typed arbiter feedback|packed matrix fields|bitwise loop reductions|generated mux tree|generated procedural loops|generated block locals|enum lookup functions' \
    test/mcp-headless.test.js
done
```

The two driver walks must select different halves of `q[4:7]`. Check that
`q[4]` reaches `result` on the load walk and carries `declarationOnly` in
the static MCP and Tcl reports. `port_types_tb` exercises non-ANSI port
redeclarations, signed and ascending enum casts, slices, comparisons and
logical expressions. The last two changes introduce `X/Z` on both inputs.
`packed_queries_tb` overrides a width of eight with four and checks the HDL
indices selected by array queries. Its nested `LEVELS` parameter and
`$clog2(W)` replication count must both resolve to two. At tick 6 the
repeated value is `0000xzxz`. `packed_ports_tb` connects packed rows,
subranges and a three-dimensional slice across ports. Trace `copy[1][2]`
at tick 5 through the output port to `data[0][2]` in both formats.

`packed_lanes_tb` connects generated instances to an ascending array of
packed structures and uses an enum-returning constant function to choose a
descending array element. `FMT` must be 2. At tick 4, both
`selected[2].result[3]` and `selected[2][4]` select flat bit 14 and reach
`data[1][3]` (bit 7, X). Bit 11 reaches `data[1][0]` (bit 4, Z).

`named_elements_tb` instantiates `named_pipe` twice. The declaration
`T [2:3] lanes` has shape `[2:3][4:7]` in `vector_pipe` and `[2:3]`
in `scalar_pipe`. At tick 2, `vector_pipe.q[4]` reaches `b[4]` (X) and
`vector_pipe.q[7]` reaches `b[7]` (Z). At ticks 1 and 3, `scalar_pipe.q`
reaches `a[4]` through HDL index 2. Check both the direct trace and a
depth-one walk across the intermediate array.

`typed_structs_tb` passes two different seven-bit packed structs through
the same parameterized arbiter. At tick 3 `u_result.data_o.result[3]`
reaches `data[1].result[3]` through rows 0 and 2 of `data_nodes`.
`u_packet.data_o.payload[0]` reaches `packets[1].payload[0]` (Z) using
ascending HDL indices. The FSDB dump without delta order records several
members of `u_result.data_o` changing together. The aggregate trace must
report the settled `x10z101` and `unprovenMemberOrder`. Only the
individual member traces can identify the recorded member transitions.

`generated_tree_tb` builds an eight-input mux tree with `2**level` and
`2**(level+1)` indices. Follow `q[2]` through four rows of `dut.nodes`.
At tick 1 it reaches `data[0][2]` (1). At tick 3 the off-path selector
changes leave the path to `data[7][2]` (X) intact. At tick 4 both
`choose[6]` and `data[6][2]` (Z) change. Verify the selected bits and
compare depth-one continuations with a depth-eight trace for each dump.

`matrix_fields_tb` declares `sample_t [2:3][5:4] lanes`. The member
`lanes[2][4].magnitude[0]` maps to `raw[10]`. At tick 3 this X reaches
`adjusted.bits[2]` while `adjusted.sign` has its own writer. Tick 4 changes
both indices and the data together. Expect `unprovenPackedIndexOrder` for
both indices. At tick 5 the stable selection reaches `raw[6]`. The two
independent destinations in the same `for` both use candidate iteration 2
when tracing `flags[2]` or `low[2][1]` at tick 3.

`loop_reductions_tb` uses four separate automatic `flags` variables.
At tick 2 the OR output bit 2 changes when mask bit 1 goes high.
The trace shows lane bits 2, 7 and 12, their mask bits and slot boundary
samples. The XOR loop starts at 1 and reads only bits 7 and 12. The samples
include X at tick 6 and Z at tick 8. The missing local remains a gap with
static candidate inputs. At `guarded_out[2]`, inspect the two candidate
writes to `select_lane.flags`. The default reads `lanes[0][2]`, the guarded
write reads `lanes[1][2]` under `mask[1] && !mask[2]`. The latter data bit
is X at tick 5. Both writes remain candidates in the absence of a record of
which statements executed.

`generated_loops_tb` has two generated lanes. A dumped variable `b` shadows
the spelling of an undumped `for` counter. At tick 3, `result[1][3]` must
reach `payload[0][1][3]` (flat bit 15, X) through the candidate iteration
3. Check that only `lanes[1]` reads the row `payload[0][1]`. For enum
ports, `codes_out[1][7]` must traverse `code_o[7]` and `code_i[7]` in
the declared `[4:7]` order and reach bit 0 of `codes_in` (Z).
Check that the split FSDB rows produce no memory reads in the time graph.
The three sibling loops each declare their own counter `b`. The assignments
to `by_lane[1][3]` and `mirrored[0]` both read flat bit 15 at tick 3.
`middle[1][2]` reads bit 14 through the indexed part select. Set `maxDepth`
to 1 and follow all continuations for `by_lane[1][3]` and `by_lane`. Check
the two source changes at ticks 3 and 0 and the whole bus name in VCD.
For `wave_trace_context` with `output: "paged"`, select the change at tick 3
using `continueFrom` with `generated_loops_tb.payload[0][1][3]` in FSDB or
`generated_loops_tb.payload[15]` in VCD. The graph must join that change.

`generate_locals_tb` uses the recorded VPI parameter values to distinguish an
absent branch from a missing KDB record. Only lane 0 forwards its input and
lane 2 inverts it. Trace the local variable `dut.rows[2].compute.sample`
directly and through `dut.gated[2]` at tick 2. The package function tests the
same four modes against two masks. The active branch belongs to `active_group`.
At tick 2, trace `monitored[2]` through `rows[2].u_direct` to `data[2]`.
Use the current VPI probe and `-debug_access+all`. The optional final field
of each generated scalar record holds the full list of direct port connections.
`internal_only` has an empty list. `expression` has an unproven connection
through an AND operation, so its list is absent.

In `enum_lookup_tb` the four-state opcode at tick 5 takes the default arm and
selects `ready[2]`. `with_effect` contains a system task and retains a
subroutine stop. The packed struct table yields widths 64, 16 and 8 at
ticks 1, 2 and 3. Check the sampled RHS for those values, the bias and
the exponent limit. At ticks 4 and 7 the selector is `xxz` or out of range.
The trace keeps the recorded outputs and omits the RHS match.
For `integer_width`, ticks 1, 2, 3, 4, 6 and 7 yield 16, 32, 64, 0, 8
and 0. The four enum cases cover the entire binary domain. Unknown `fmt`
values take the default arm and skip the guarded `$fatal`.

## Verilator memory image and byte writes

Use Verilator with JSON output, a C++20 compiler and the LZ4 development
files. The tests build `x_memory_image_tb.sv` in temporary directories.

```bash
WAVE_TEST_VERILATOR_MEMORY_IMAGE=1 node --test \
  --test-name-pattern='Verilator (vcd|fst) traces an HDL memory' test/mcp-headless.test.js
```

Both formats must resolve the HDL word, locate the selected bit in the
initialization file and follow the later write back to the input data.

## Packed port slices

Use `parameter_packed_tb.sv` to check the elaborated range of a parameterized net. Build with `vcs -full64 -sverilog -kdb -debug_access+all -timescale=1ps/1ps -top tb parameter_packed_tb.sv -o simv` and run `./simv` in the build directory. Set `WAVE_TEST_PACKED_PARAMETER_KDB` to the absolute path of `simv.daidir` and run `node --test --test-name-pattern='KDB packed ranges' test/kdb.test.js` from the repository. The same regression supports the independent reader with `WAVE_TEST_INDEPENDENT=1`. Use `WAVE_TEST_PACKED_PARAMETER_BACKEND` to select a freshly built executable.

The reference `full.vcd` records both `middle` buses. For a partial capture, retain only bit 1 of `tb.short_lane.middle` and bit 0 of `tb.long_lane.middle` in a copy of the VCD. Attach the matching design and trace `tb.short_lane.q` and `tb.long_lane.q` with `maxDepth: 1` and `followAllContinuations: true`. Static Driver reports `unavailableBits` 0 and 1 respectively. A time trace at tick 2 reports `waveformBitsUnavailable` for the same bits and keeps the observed upstream path. The same fixture can be built with Verilator using `--json-only --top-module tb` and `--binary --timing --trace-vcd --top-module tb`.

Build the timing-enabled testbench with a C++20 toolchain. It connects an
ascending TB input slice to the DUT and sends the DUT result to a descending TB
output slice.

~~~sh
verilator --json-only --top-module port_slice_tb -Wno-LITENDIAN port_slice_tb.sv
verilator --binary --timing --trace-fst --top-module port_slice_tb \
  -Wno-LITENDIAN --Mdir port_slice_sim port_slice_tb.sv
./port_slice_sim/Vport_slice_tb
~~~

Set `WAVE_TEST_PORT_SLICE` to this directory to test the two port ranges, Mermaid
labels and detailed report.

For the independent KDB case, compile the same fixture with VCS to verify
indexed selects, one-bit selects, and constant inputs.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
vcs -full64 -kdb -sverilog -debug_access+all -top port_slice_tb \
  +define+WAVE_TEST_KDB_PACKED -P "$pli/novas.tab" "$pli/pli.a" port_slice_tb.sv -o simv
./simv
~~~

Set `WAVE_TEST_INDEPENDENT_PACKED_KDB` to the resulting `simv.daidir` and run
`WAVE_TEST_INDEPENDENT=1 node --test test/kdb.test.js`. Open `port_slice.fsdb` in
independent mode for dynamic tracing. At tick 5, `dut_response` is `00100000`,
the fixed indexed selects produce `10`, and the signed, unsigned, unknown, and
fill examples produce `11`, `01`, `xz`, and `11`.
The conversion examples cover widening to `0010`, truncation to `01`, signed
widening to `1110`, and a two-state port that turns `1x` into `10`. The whole
signal examples also cover a parameterized destination width and zero extension
into a signed formal. Set `WAVE_TEST_PACKED_CONVERSION_FSDB` to the resulting FSDB
for the backend declaration and sampling test.
The dynamic input `tb_request[index]` produces `1`, `0`, and `x` at ticks 5,
6, and 7. Trace Loads from `index` to verify the selected port and the data input.

## Arrayed module ports

Build the VCS fixture and sample its FSDB to verify ordered slices and broadcast ports.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
vcs -full64 -kdb -sverilog -debug_access+all -top arrays_tb \
  -P "$pli/novas.tab" "$pli/pli.a" array_ports_tb.sv -o simv
./simv
~~~

Set `WAVE_TEST_ARRAY_PORTS_KDB` to `simv.daidir` and
`WAVE_TEST_ARRAY_PORTS_FSDB` to `arrays.fsdb`. Tick 5 contains `1001`, `0110`,
and `00111100` in the three composite outputs. The split and broadcast constant
ports produce `1001` and `1010`.

## Packed output concatenation

Compile `output_concat_tb.sv` with VCS KDB and the Verdi FSDB PLI. Point
`WAVE_TEST_OUTPUT_CONCAT_KDB` at the resulting `simv.daidir` for the KDB regression.

~~~sh
pli="$VERDI_HOME/share/PLI/VCS/LINUX64"
vcs -full64 -sverilog -kdb -debug_access+all -top tb \
  -P "$pli/novas.tab" "$pli/pli.a" output_concat_tb.sv -o simv
./simv
~~~

Both `out.vcd` and `out.fsdb` record `upper[2]`, `lane[1]`, `tail_a` and
`tail_b` rising at 2, 5, 8 and 11 ps respectively. The corresponding child
output bits are `dut.q[0]`, `dut.q[2]`, `dut.q[4]` and `dut.q[5]`.
At 2 ps, `{sign_hi, sign_lo}` is `1100` and `{zero_hi, zero_lo}` is
`0100`. Driver tracing links `sign_hi[1]` to `s.q[0]` and assigns a
constant zero to `zero_hi[1]`. The two-bit concatenation receives only
`n.q[1:2]`. Its two targets rise at 5 and 8 ps respectively. Load tracing
from `n.q[0]` returns neither target.

## Execution recording

Build the opt-in Verilator recorder and generate its waveform-bound event file.
The harness records the `owner_q` process trigger, branch, NBA evaluation and
commit. It checks that only one owner evaluation occurs per tick and compares
the scheduled value to the post-evaluation signal.

~~~sh
verilator --cc --exe --build --trace-fst --top-module trace_tb \
  +define+WAVE_EXECUTION_TRACE -CFLAGS -DWAVE_EXECUTION_TRACE trace_tb.sv sim.cc
./obj_dir/Vtrace_tb > execution.raw.jsonl
node record-execution.mjs trace_tb.sv trace.fst execution.raw.jsonl execution.jsonl
~~~

Set `WAVE_TEST_EXECUTION_TRACE` to this directory for the playback test. The
`wave_trace_context` MCP tool accepts `executionLog` alongside the waveform.
`wave_execution_trace` also replays the file with an exact instance and signal
name. The execution header declares coverage for the `owner_q` writer, and a
completion record identifies the last recorded tick and event count. The
replay checks both before reporting that the signal held through the cursor.

## Same-tick writes in multiple instances

The execution-order fixture instantiates two copies of one writer. Each writer
performs a blocking write and schedules two NBAs to the same one-bit register
within one activation. On Verilator 5.054, the generated code stores both NBA
values in the same delayed temporary and applies its final value to the
register. The fixture records the blocking assignment at its source probe,
links the superseded NBA to its replacement and samples the final NBA value
after `eval()`. Events sampled after evaluation carry `timing: "end-of-slot"`.
Their ordinals order the records, and the probe establishes the assignment
sequence within each instance.

~~~sh
verilator --json-only --top-module execution_order_tb -Wno-BLKANDNBLK execution_order_tb.sv
cp obj_dir/Vexecution_order_tb.tree{,.meta}.json .
verilator --cc --exe --build --trace-fst --top-module execution_order_tb \
  -Wno-BLKANDNBLK --Mdir order_obj execution_order_tb.sv execution_order.cc
./order_obj/Vexecution_order_tb > order.raw.jsonl
node record-execution.mjs execution_order_tb.sv trace.fst order.raw.jsonl execution.jsonl \
  execution-order-coverage.json
~~~

Set `WAVE_TEST_EXECUTION_ORDER` to this directory to exercise both instance
paths. At tick 3, both registers perform writes and finish at their previous
values. At tick 5, the clock triggers both writers and both registers hold.

The `wave_execution_map` tool returns the elaborated statement IDs for a
selected signal. For the two-instance example, attach
`Vexecution_order_tb.tree.json` to the waveform and call the tool for
`q` in `TOP.execution_order_tb.first` and `TOP.execution_order_tb.second`.
Save the two tool result objects as a JSON array and pass that file as the
optional sixth argument to `record-execution.mjs`. Each scope in this fixture
has one writer. The recorder matches its existing probe markers to the
generated coordinates and emits the generated IDs in the recording.

## Recorded pipeline in live mode

Build `sampled_pipe_tb.sv` with top `sampled_pipe_tb`. Generate the Verilator
elaboration JSON from the original RTL and attach it to a FST or VCD of the
same design. Run `wave_execution_map` for `first_q` and `second_q` in
`TOP.sampled_pipe_tb` and save the two tool results as an array in
`maps.json`. From a scratch directory, with `repo` pointing to the Wave
Workbench checkout and its TypeScript output built, run:

~~~sh
node "$repo/scripts/verilator-execution.mjs" generate maps.json generated
verilator --cc --exe --trace-fst --top-module sampled_pipe_tb --Mdir obj_dir \
  -CFLAGS "-I$repo/native -I$PWD/generated" \
  generated/wave_workbench_probe.sv generated/sampled_pipe_tb.sv \
  "$repo/test/fixtures/trace/sampled_pipe_sim.cc" "$repo/native/verilator_execution.cc"
node "$repo/scripts/verilator-execution.mjs" scheduler \
  generated/execution-probes.json obj_dir obj_verified
make -C obj_verified -f Vsampled_pipe_tb.mk
./obj_verified/Vsampled_pipe_tb > raw.jsonl
node - <<'JS'
const fs = require("node:fs");
const { sites } = require("./generated/execution-probes.json");
const coverage = ["first_q", "second_q"].map((signal) => {
  const instance = "TOP.sampled_pipe_tb";
  const writers = [...new Set(sites
    .filter(site => site.signal === signal && site.instance === instance)
    .map(site => site.processId))];
  return { instance, signal, start: "0", writers };
});
fs.writeFileSync("coverage.json", JSON.stringify(coverage));
JS
node "$repo/scripts/verilator-execution.mjs" seal \
  generated/execution-probes.json trace.fst 1ps raw.jsonl execution.jsonl coverage.json
~~~

Set `WAVE_TEST_LIVE_RECORDED_UPSTREAM` and `WAVE_TEST_RECORDED_UPSTREAM` to
this directory for the live and offline tests. The same executable generates
the FST and serves live snapshots. To verify the IDE integration, attach the
original elaboration, add its hashes and the executable SHA-256 to the build
manifest, and start the harness. After two rising clock edges, use **Trace
Live Signal** or `wave_live_trace` on `second_q` with the execution JSONL.
The time graph identifies commit 8 at tick 3 and traces it to `first_q` commit
4 at tick 1. The execution graph and detailed report also include the
`first_q` evaluation (order 1) and commit (order 4). Both forms of evidence
are available through MCP. The VS Code live trace command opens the same
upstream event details in Markdown.

The harness deasserts `value` at tick 2. At tick 3, `first_q` falls to 0
and `second_q` rises to 1. A waveform-only query shows both samples
of `first_q` as candidates. With the execution log, evaluation 7
records RHS 1 and keeps the edge from the `first_q` change at tick 1.
Compare the offline graph, the online graph and the Markdown report.

## Verilator assignments written with macros

Build in a scratch directory with a C++20 compiler. The mapper resolves
both `WRITE_Q` calls at 5:5 and 6:14 to the definition at 2:1. The two
elaborated instances yield four statement IDs and two process IDs.

```sh
cp "$repo/test/fixtures/trace/macro_map_tb.sv" .
verilator --binary --timing --trace-vcd -CFLAGS "-std=c++20 -pthread" -LDFLAGS "-pthread" \
  --top-module macro_map_tb macro_map_tb.sv
./obj_dir/Vmacro_map_tb
verilator --json-only --timing --top-module macro_map_tb macro_map_tb.sv
WAVE_TEST_VERILATOR_MACRO_MAP="$PWD" node --test \
  --test-name-pattern='both Verilator assignment macro sites' "$repo/test/mcp-headless.test.js"
```

Open `macro.vcd` and attach `obj_dir/Vmacro_map_tb.tree.json`. Call
`wave_execution_map` for `signal: "q"` with `instance: "macro_map_tb.left"`
and then `instance: "macro_map_tb.right"`. Save the two result objects
as an array in `maps.json`. Build the instrumented model with separate
storage for the public signals so that each scheduler store has a unique
target. The harness selects a single simulation thread and an empty model
name. The original elaboration tree supplies the source coordinates.

```sh
tool="$repo/scripts/verilator-execution.mjs"
node "$tool" generate maps.json generated
verilator --cc --timing --public-flat-rw --exe --trace-vcd \
  --top-module macro_map_tb --Mdir instrumented \
  -CFLAGS "-std=c++20 -pthread -I$repo/native -I$PWD/generated" -LDFLAGS "-pthread" \
  generated/wave_workbench_probe.sv generated/macro_map_tb.sv \
  "$repo/test/fixtures/trace/macro_sim.cc" "$repo/native/verilator_execution.cc"
node "$tool" scheduler generated/execution-probes.json instrumented model
make -C model -f Vmacro_map_tb.mk
./model/Vmacro_map_tb >raw.jsonl
node <<'NODE'
const fs = require('node:fs');
const hash = file => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const coverage = require('./maps.json').map(({instance, signal, statements}) => ({
  instance, signal, start: '0', writers: [...new Set(statements.map(site => site.processId))]
}));
fs.writeFileSync('coverage.json', JSON.stringify(coverage));
const rtl = 'macro_map_tb.sv';
fs.writeFileSync('build.json', JSON.stringify({
  format: 'wave-workbench-build', schemaVersion: 1,
  roots: [rtl], files: [{path: rtl, sha256: hash(rtl)}], files_complete: true,
  top_modules: ['macro_map_tb'], defines: [], include_dirs: [], parameter_overrides: [],
  verilatorArtifacts: {
    treeSha256: hash('obj_dir/Vmacro_map_tb.tree.json'),
    metadataSha256: hash('obj_dir/Vmacro_map_tb.tree.meta.json')
  },
  waveformSha256: hash('macro.vcd'), harnessSha256: hash('model/Vmacro_map_tb'),
  runtime: {workingDirectory: process.cwd(), plusargs: [], files: []}
}));
NODE
node "$tool" seal generated/execution-probes.json macro.vcd 1ns raw.jsonl replay.jsonl coverage.json
WAVE_TEST_VERILATOR_MACRO_REPLAY="$PWD" node --test \
  --test-name-pattern='Verilator replay pairs' "$repo/test/mcp-headless.test.js"
```

The replay checks all six pairs of evaluations and commits against their
source hashes. At tick 3 the second macro call writes 0 on the left and 1
on the right. The sealer accepts Verilator's `$finish` location message
on stdout and rejects malformed event records.

## Recorded DPI call

The `recorded_dpi` fixture calls `adjust` from a blocking assignment. Generate
the elaboration tree from `recorded_dpi/recorded_dpi_tb.sv` with top
`recorded_dpi_tb` and use `wave_execution_map` for
`TOP.recorded_dpi_tb.result`. Use the assignment's ID in `external.json`
under `assignments`. In `steps`, map `adjust.entry` and `adjust.result` to
lines 5 and 9 of `recorded_dpi/stimulus.cc`, each at column 3.

Generate the probes with `generate maps.json generated external.json`.
Build the generated package and instrumented RTL with `--trace-vcd`, linking
`recorded_dpi/harness.cc`, `recorded_dpi/stimulus.cc` and
`native/verilator_execution.cc`. Include the generated and native directories.
Run the executable from the scratch directory and redirect stdout to
`raw.jsonl`. Seal the generated `trace.vcd` at `1ps` with writer coverage for
`TOP.recorded_dpi_tb.result`. Set `WAVE_TEST_RECORDED_DPI` to the scratch
directory to run the replay test. At tick 3, the recorded argument and return
value are 4 and 8. The evaluated assignment points to both C++ locations.

### Deferred DPI worker

Set `repo` to the Wave Workbench checkout and run these commands in a clean
scratch directory with Verilator 5.054 on `PATH`.

```sh
cp "$repo/test/fixtures/trace/deferred_dpi/recorded_dpi_tb.sv" \
  "$repo/test/fixtures/trace/deferred_dpi/worker.cc" .
cp "$repo/test/fixtures/trace/recorded_dpi/harness.cc" .
node "$repo/test/fixtures/trace/deferred_dpi/map.cjs"
node "$repo/scripts/verilator-execution.mjs" generate maps.json generated external.json
verilator --cc --exe --build --trace-vcd --top-module recorded_dpi_tb \
  -CFLAGS "-std=c++17 -I$repo/native -I$PWD/generated -pthread" -LDFLAGS "-pthread" \
  generated/wave_workbench_probe.sv generated/recorded_dpi_tb.sv \
  harness.cc worker.cc "$repo/native/verilator_execution.cc"
./obj_dir/Vrecorded_dpi_tb > raw.jsonl
node "$repo/scripts/verilator-execution.mjs" seal generated/execution-probes.json \
  trace.vcd 1ps raw.jsonl execution.jsonl coverage.json
WAVE_TEST_DEFERRED_DPI="$PWD" WAVE_TEST_DEFERRED_DPI_STAMPS=1 \
  WAVE_TEST_DEFERRED_DPI_AUTONOMOUS=1 node --test \
  --test-name-pattern='deferred Verilator DPI' "$repo/test/rtl-execution.test.js"
```

At tick 3 the RTL input is 4, the worker's captured input is 3, and its result
is 6. The test checks both C++ source hashes and matches the live event
sequence against the VCD replay. The callback is captured at tick 1 and
delivered to the recorder at the next slot boundary. RTL consumes the
result at tick 3. Call `wave_workbench_observe_external` from the worker
for source-mapped observations and join workers before the final drain.

## VCS FSDB finalization and checkpoint restore

Build the fixture with a reverse-enabled VCS and the Verdi FSDB dumper.

~~~sh
vcs -full64 -sverilog -debug_access+all+reverse \
  -P "$VERDI_HOME/share/PLI/VCS/LINUX64/novas.tab" \
  "$VERDI_HOME/share/PLI/VCS/LINUX64/pli.a" \
  vcs_fsdb_stop_tb.sv -o simv
~~~

Set `WAVE_TEST_VCS_FSDB_STOP` to the resulting `simv` and `VERDI_HOME` to the
Verdi installation when running `test/rtl-live-trace.test.js` from the repository
root. The test copies both FSDB files on each DAP stop reply and converts
the copies with Verdi. It restores into a separate working directory and
checks that each waveform retains its earlier samples and records new
ones, including when an original FSDB has been moved.

## VCS assertion failures at the same tick

Build `vcs_verification_timeline_tb.sv` with VCS using
`-full64 -sverilog -debug_access+all+reverse`. Set
`WAVE_TEST_VCS_ASSERTION_UNDO` to the resulting `simv` for the
`test/rtl-live-trace.test.js` regression. Two assertions fail at 5 ns.
The test checks their paths and reports after undo and after reopening
the saved history with the assertion order reversed.

## VCS constraint solver diagnostics after restore

Build `vcs_solver_undo_tb.sv` with VCS using
`-full64 -sverilog -debug_access+all+reverse`. Set
`WAVE_TEST_VCS_SOLVER_UNDO` to the resulting `simv` for
`test/rtl-live-trace.test.js`. The first randomize call at 10 ns has
two conflicting constraints. The test verifies the same report after
undo and redo both in the original session and after reopening an archive.
