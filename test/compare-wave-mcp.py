# SPDX-License-Identifier: MPL-2.0
"""Compare Wave Workbench's real stdio server with a local Tencent/wave-mcp checkout."""

import ast
import json
import os
from pathlib import Path
import subprocess
import re
import sys
import tempfile
from contextlib import closing

checkout = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(checkout))
from wave_mcp.analysis.activity import signal_activity
from wave_mcp.analysis.clocking import sample_table
from wave_mcp.analysis.predicate import find_time_windows
from wave_mcp.analysis.transactions import fold_transactions
from wave_mcp.analysis.values import read_values
from wave_mcp.diff import diff_waveforms
from wave_mcp.sources.fst_source import FstSource
from wave_mcp.timeutil import time_to_fst_units

root = Path(__file__).resolve().parents[1]
extension = Path(os.environ.get("WAVE_TEST_EXTENSION", root)).resolve()
server = extension / "dist/mcp-headless.js"


def check_inventory():
    tree = ast.parse((checkout / "wave_mcp/server.py").read_text(encoding="utf8"))
    tools = {fn.name: fn.args for fn in tree.body if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef))
             if any(ast.unparse(d) == "_tool()" for d in fn.decorator_list)}
    table = (root / "CHECK_TODO.md").read_text(encoding="utf8").split("## 腾讯工具对照\n", 1)[1].split("\n## ", 1)[0]
    mapping = dict(re.findall(r"^\| `(\w+)` \| ([^|]+) \|", table, flags=re.M))
    assert tools.keys() == mapping.keys(), tools.keys() ^ mapping.keys()
    request = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    with tempfile.TemporaryDirectory() as workspace:
        reply = subprocess.check_output(["node", str(server), workspace], text=True,
                                        input=request + "\n", timeout=10)
    all_tools = json.loads(reply)["result"]["tools"]
    registered = {t["name"]: t["inputSchema"] for t in all_tools}
    assert len(registered) == len(all_tools), "Duplicate MCP tool names"
    for name, args in tools.items():
        parameters = args.posonlyargs + args.args
        required = {arg.arg for arg in parameters[:len(parameters) - len(args.defaults)]}
        required.update(arg.arg for arg, value in zip(args.kwonlyargs, args.kw_defaults) if value is None)
        schema = registered[name]
        assert set(schema["properties"]) == {arg.arg for arg in parameters + args.kwonlyargs}, name
        assert set(schema.get("required", [])) == required, name
        if "paths" in schema["properties"]:
            choices = schema["properties"]["paths"]["anyOf"]
            assert {"string", "array"} <= {item.get("type") for item in choices}, (name, choices)
        mapped = set(re.findall(r"`(wave_\w+)`", mapping[name]))
        assert mapped and mapped <= registered.keys(), (name, mapped - registered.keys())
    print(f"Inventory checked: {len(tools)} original names, parameters and required arguments, "
          f"{len(registered)} Workbench tools")


def query(calls):
    requests = [json.dumps({"jsonrpc": "2.0", "id": index, "method": "tools/call",
                            "params": {"name": name, "arguments": args}})
                for index, (name, args) in enumerate(calls)]
    with tempfile.TemporaryDirectory() as workspace:
        replies = subprocess.check_output(
            ["node", str(server), workspace], text=True,
            input="\n".join(requests) + "\n", timeout=30)
    results = {}
    for reply in map(json.loads, replies.splitlines()):
        result = reply["result"]
        assert not result.get("isError"), result
        results[reply["id"]] = json.loads(result["content"][0]["text"])
    return [results[i] for i in range(len(requests))]


def check_counter():
    path = str(checkout / "examples/sample/dump.fst")
    clk, reset, count = "top_tb.clk", "top_tb.rst_n", "top_tb.u_counter.count"
    paths = [count, reset]
    bit = count + "[1]"
    _, samples, activity, windows, transactions, uniform = query([
        ("wave_open", {"path": path}),
        ("wave_sample_at_clock", {"clock": clk, "edge": "both", "signals": paths}),
        ("wave_activity", {"signals": paths, "start": "10ns", "end": "50ns", "boundary": "closed"}),
        ("wave_find_windows", {"conditions": [{"signal": clk, "value": "1"}]}),
        ("wave_fold_transactions", {"begin": [{"signal": reset, "value": "1"}],
                                     "finish": [{"signal": bit, "value": "1"}], "fields": [count]}),
        ("wave_sample_at_clock", {"clock": clk, "edge": "both", "signals": paths,
                                  "sampling": "uniform", "limit": 4}),
    ])
    assert all(row["complete"] for row in (samples, activity, windows, transactions))
    with closing(FstSource(path)) as fst:
        assert fst.timescale_exp == -9 and samples["timescale"] == "1ns"
        reference = sample_table(fst, paths, clk, 0, fst.end_time, "both")
        assert [(int(row["tick"]), row["values"]) for row in samples["cycles"]] == [
            (row["time_units"], row["values"]) for row in reference["cycles"]]
        reference = sample_table(fst, paths, clk, 0, fst.end_time, "both", limit=4)
        assert uniform["sampled"] and not uniform["complete"]
        assert [(int(row["tick"]), row["values"]) for row in uniform["cycles"]] == [
            (row["time_units"], row["values"]) for row in reference["cycles"]]
        for row, ref in zip(activity["signals"], signal_activity(fst, paths, 10, 50), strict=True):
            assert (row["signal"], row["changes"], row["xRatio"], row["zRatio"], row["finalValue"]) == (
                ref["path"], ref["toggles"], ref["x_ratio"], ref["z_ratio"], ref["value_last"])
        reference = find_time_windows(fst, {"k": "sig", "name": clk}, 0, fst.end_time)
        assert [(row["start"] + "ns", row["end"] + "ns") for row in windows["windows"]] == [
            (row["start"], row["end"]) for row in reference["windows"]]
        reference = fold_transactions(fst, {"k": "sig", "name": reset}, {"k": "sig", "name": bit}, fields=[count])
        assert transactions["matched"] == reference["complete"] == 1
        txn, = transactions["transactions"]
        ref, = reference["transactions"]
        assert (int(txn["startTick"]), int(txn["endTick"]), txn["fieldsAtStart"], txn["fieldsAtEnd"]) == (
            ref["start_units"], ref["end_units"], ref["fields_at_start"], ref["fields_at_end"])
    print(f"Counter matched: {samples['count']} edges, {len(paths)} activity rows, {windows['totalWindows']} windows, 1 transaction")


def check_defaults():
    path = str(checkout / "examples/sample/dump.fst")
    count = "top_tb.u_counter.count"
    signals = ["top_tb.clk", count, count + "[1]"]
    predicate = {"k": "bin", "op": "LogicalAnd", "l": {"k": "sig", "name": "top_tb.rst_n"},
                 "r": {"k": "bin", "op": "GreaterThan", "l": {"k": "sig", "name": count},
                       "r": {"k": "const", "lit": "8'd1"}}}
    _, saved, sampled, point, windows, cleared = query([
        ("wave_open", {"path": path}),
        ("wave_query_defaults_set", {"signals": signals, "start": "12.5ns", "end": "45ns"}),
        ("wave_signal_values", {"limit": 3, "defaultsRevision": 1}),
        ("wave_signal_values", {"time": "11ns"}),
        ("wave_find_windows", {"predicate": predicate, "minDuration": "4ns", "start": "min", "end": "49ns"}),
        ("wave_query_defaults_clear", {"defaultsRevision": 1}),
    ])
    assert saved["defaults"]["start"] == "12" and cleared["defaults"] == {"signals": [], "revision": 2}
    assert sampled["defaultsUsed"] == ["signals", "start", "end"] and not sampled["complete"]
    assert point["defaultsUsed"] == ["signals"] and point["complete"]
    with closing(FstSource(path)) as fst:
        expected = read_values(fst, signals, 12, 45, 3)
        for actual, ref in zip(sampled["signals"], expected["signals"], strict=True):
            assert actual["sampled"] == ref.get("sampled", False)
            assert [(int(v["tick"]), v["value"]) for v in actual["values"]] == [
                (v["time_units"], v["value"]) for v in ref["values"]]
        assert [v["value"] for v in point["signals"]] == [fst.value_at(s, 11)["value"] for s in signals]
        ref = find_time_windows(fst, predicate, 0, 49, 4)
        assert [(w["start"] + "ns", w["end"] + "ns") for w in windows["windows"]] == [
            (w["start"], w["end"]) for w in ref["windows"]]
        assert int(windows["undecidableTicks"]) == ref["undecidable_units"]
    print("Defaults, point reads, downsampling, bit selection and nested predicates matched")


def check_crc():
    folder = checkout / "examples/viewer_demos/waves"
    paths = [str(folder / f"crc_{kind}.fst") for kind in ("pass", "fail")]
    clock = "crc_diff_tb.clk"
    for tool, options in [("wave_diff", {}), ("wave_diff_clusters", {"clock": clock}),
                          ("wave_diff", {"after": "40ns"})]:
        result, = query([(tool, {"paths": paths, **options})])
        reference = diff_waveforms(paths, **options)
        assert result["runs"][0]["timescale"] == "1ps"
        # GOLDEN is declared without samples. Only compare actually observed signals.
        assert not result["complete"] and {issue["reason"] for issue in result["issues"]} == {"missingSample"}
        missing = {"crc_diff_tb.dut.GOLDEN"}
        if "after" in options:
            missing.update({"crc_diff_tb.rst_n", "crc_diff_tb.dut.rst_n", "crc_diff_tb.packet.nbits"})
            held, = query([(tool, {"paths": paths, "start": options["after"]})])
            assert held["firstDifference"]["timeFs"] == "40000000"
        assert {issue["path"] for issue in result["issues"]} == missing
        assert result["compared"]["signals"] == reference["compared"]["signals"] - len(missing)
        expected = {row["path"]: (row["time_units"] * 1000, row["groups"]) for row in reference["diverging_signals"]}
        actual = {row["path"]: (int(row["timeFs"]), {g["value"]: g["runs"] for g in row["groups"]})
                  for row in result["differences"]}
        assert expected == actual, (expected, actual)
        assert int(result["firstDifference"]["timeFs"]) == reference["first_divergence"]["time_units"] * 1000
        if tool == "wave_diff_clusters":
            assert [cluster["signals"] for cluster in result["clusters"]] == [len(actual)]
        print(f"CRC {tool} matched: {len(actual)} diverging signals, first at {reference['first_divergence']['time']}")


def check_rtl():
    demos = checkout / "examples/viewer_demos"
    waves = demos / "waves"
    with tempfile.TemporaryDirectory() as directory:
        def project(name, variant):
            build = Path(directory) / variant
            build.mkdir()
            rtl = demos / "rtl" / name / f"{name}_top.sv"
            filelist = build / "sources.f"
            define = f"+define+{variant}\n" if name == "crc_diff" else ""
            filelist.write_text(f'{define}"{rtl}"\n', encoding="utf8")
            top = name + "_tb"
            subprocess.run([os.getenv("VERILATOR", "verilator"), "--json-only", "--timing",
                            "-Wno-fatal", "--top-module", top, "--Mdir", str(build),
                            "-f", str(filelist)], check=True, timeout=30)
            return {"design": str(build / f"V{top}.tree.json"), "filelist": str(filelist)}

        paths = [str(waves / f"crc_{kind}.fst") for kind in ("pass", "fail")]
        projects = [project("crc_diff", variant) for variant in ("PATTERN_A", "PATTERN_B")]
        result, left, right = query([
            ("wave_diff_trace", {"paths": paths, "projects": projects,
                                 "signals": ["crc_diff_tb.dut.crc"], "apply": True}),
            *(("wave_view", {"waveform": path, "action": "snapshot"}) for path in paths),
        ])
        assert result["comparison"]["firstDifference"]["timeFs"] == "35000000"
        assert [row["value"] for row in result["traces"]] == ["0110", "0111"]
        for index, (row, snapshot) in enumerate(zip(result["traces"], (left, right), strict=True)):
            assert str(snapshot["cursorA"]) == row["tick"] == "35000"
            assert any(m["name"] == "First divergence" for m in snapshot["markers"])
            assert row["view"]["schematic"]["kind"] == "temporal"
            writers = row["view"]["drivers"]["drivers"]
            update, = [w for w in writers if w["location"]["line"] == (52, 50)[index]]
            assert update["status"] == "active"
            data = {item["signal"] for item in update["contributors"] if item["role"] == "data"}
            assert ("crc_diff_tb.dut.data[0]" in data) == (index == 0)
        print("CRC trace matched: 35 ns, data[0] present only on the reference crc[0] assignment")

        for name, target, tick, inputs in [
            ("fsm_stuck", "state", "230000", ["req", "ack", "state", "rd_count"]),
            ("xprop", "data_out", "390000", ["data_out", "byte_cnt"]),
        ]:
            config = project(name, name)
            scope = name + "_tb.dut."
            _, _, drivers, activity = query([
                ("wave_open", {"path": str(waves / f"{name}.fst")}),
                ("wave_design_attach", {"path": config["design"]}),
                ("wave_trace_active_drivers", {"filelist": config["filelist"], "signal": scope + target,
                                               "tick": tick, "historyStart": "0"}),
                ("wave_activity", {"signals": [scope + s for s in inputs],
                                   "start": "180000" if name == "fsm_stuck" else "0", "end": tick}),
            ])
            contributors = [item for row in drivers["drivers"] for item in row["contributors"]]
            if name == "fsm_stuck":
                assert any(c["signal"] == scope + "ack" and c["role"] == "control" for c in contributors)
                assert all(row["changes"] == 0 for row in activity["signals"])
                assert [row["finalValue"] for row in activity["signals"]] == ["1", "0", "01", "00000011"]
                assert (drivers["requestedTick"], drivers["tick"], drivers["cursorValue"]) == ("230000", "145000", "01")
                guarded, = [d for d in drivers["drivers"] if d["location"]["line"] == 50]
                assert guarded["atCursor"]["guardState"] == "excluded"
                feedback, = [d for d in drivers["drivers"] if d["location"]["line"] == 42]
                assert feedback["atCursor"]["guardState"] == "excluded"
                assert feedback["beforeChange"] == {
                    "tick": "145000", "previous": "00", "guardMatched": True,
                    "expected": "01", "observed": "01", "rhsMatched": True,
                }
                _, _, detail = query([
                    ("wave_open", {"path": str(waves / f"{name}.fst")}),
                    ("wave_design_attach", {"path": config["design"]}),
                    ("wave_driver_contributors", {"filelist": config["filelist"], "signal": scope + target,
                                                  "tick": tick, "historyStart": "0",
                                                  "assignment": guarded["assignment"]}),
                ])
                assert scope + "ack" in detail["roles"]["control"]
                assert any(c["signal"] == scope + "ack" and c["cursorValue"] == "0"
                           for c in detail["driver"]["contributors"])
            else:
                assert activity["signals"][1]["xRatio"] == 1
                assert {scope + f"byte_cnt[{i}]" for i in range(3)} <= {
                    c["signal"] for c in contributors if c["role"] == "data"}
            print(f"{name} trace and waveform observations matched")


def check_verdi(folder):
    """Use one real CV32 recording and its issue-order variant across all three tools."""
    paths = [str(folder / subdir / "overlap.fsdb") for subdir in (".", "issue_order_comparison")]
    prefix = "cv32_apu_overlap_tb.dut."
    clock = prefix + "clk_i"
    bus = prefix + "core_i.id_stage_i.instr_rdata_i"
    handshake = [prefix + s for s in ("apu_req", "apu_gnt", "apu_rvalid")]
    signals = handshake + [bus]
    begin = {"k": "bin", "op": "LogicalAnd", "l": {"k": "sig", "name": handshake[0]},
             "r": {"k": "sig", "name": handshake[1]}}
    finish = {"k": "sig", "name": handshake[2]}
    conditions = {"beginPredicate": begin, "finishPredicate": finish}

    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)

        def run(*command):
            subprocess.run(command, check=True, cwd=work, timeout=90, stdout=subprocess.DEVNULL)

        def hdl(name):
            return "/" + name.replace(".", "/")

        run("fsdbreport", paths[0], "-w", "80", "-of", "b", "-s", hdl(clock), *map(hdl, signals), "-o", "values.txt")
        lines = (work / "values.txt").read_text().splitlines()
        assert lines[0].startswith("Time(1ps)")
        rows = [line.lower().split() for line in lines[2:] if line.strip()]
        edges = [(int(row[0]), dict(zip(signals, row[2:], strict=True)))
                 for prev, row in zip(rows, rows[1:]) if prev[1] == "0" and row[1] == "1"]
        assert len(edges) == 292
        assert all(len(values[bus]) == 32 and "*" not in values[bus] for _, values in edges)
        if "--protocol" in sys.argv[2:] or "--long" in sys.argv[2:]:
            from wave_mcp_protocol import check_cv32, check_vcs_fourstate
            if "--long" in sys.argv[2:]:
                check_vcs_fourstate(checkout, server, work)
            check_cv32(server, folder, work, clock, signals, edges, begin, finish,
                       exhaustive="--long" in sys.argv[2:])
        converted, = query([("wave_convert_to_fst", {"path": paths[0], "output": str(work / "one.fst")})])
        assert converted["scale"] == "1ps" and converted["via"] == ["fsdb2vcd", "vcd2fst"]
        with closing(FstSource(str(work / "one.fst"))) as fst:
            assert fst.timescale_exp == -12
            reference = sample_table(fst, signals, clock, 0, fst.end_time, "rising")
            assert edges == [(c["time_units"], c["values"]) for c in reference["cycles"]]
            expected = fold_transactions(fst, begin, finish)
            reference_windows = find_time_windows(fst, begin, 0, fst.end_time)
        for backend in ("verdi", "independent"):
            opened, samples, windows, events, clocked, activity = query([
                ("wave_open", {"path": paths[0], "backend": backend}),
                ("wave_sample_at_clock", {"clock": clock, "signals": signals}),
                ("wave_find_windows", {"predicate": begin}),
                ("wave_fold_transactions", conditions),
                ("wave_fold_transactions", {**conditions, "clock": clock}),
                ("wave_activity", {"signals": handshake}),
            ])
            assert opened["backend"] == {"verdi": "native-fsdb", "independent": "rust-independent-fsdb"}[backend]
            assert all(r["complete"] for r in (samples, windows, events, clocked, activity))
            assert edges == [(int(c["tick"]), c["values"]) for c in samples["cycles"]]
            assert windows["totalWindows"] == reference_windows["total_hits"] == 6
            assert [(int(w["start"]), int(w["end"])) for w in windows["windows"]] == [
                (time_to_fst_units(w["start"], -12), time_to_fst_units(w["end"], -12))
                for w in reference_windows["windows"]]
            for index, signal in enumerate(activity["signals"], 2):
                assert signal["changes"] == sum(p[index] != r[index] for p, r in zip(rows, rows[1:]))
            assert [(int(t["startTick"]), int(t["endTick"]) if "endTick" in t else None)
                    for t in events["transactions"]] == [
                (t["start_units"], t.get("end_units")) for t in expected["transactions"]]
            assert (events["matched"], events["open"], events["unmatchedEnds"]) == (5, 1, 0)
            assert (clocked["matched"], clocked["open"], clocked["unmatchedEnds"]) == (5, 1, 1)
            assert clocked["transactions"][-2] == {"status": "unmatchedEnd", "endTick": "2875000"}
            assert clocked["transactions"][-1] == {"status": "incomplete", "startTick": "2875000"}
            print(f"{backend}: {len(edges)} rising edges × {len(signals)} values, 6 windows, 5 completed transactions")

        rule, report = work / "compare.ncr", work / "compare.nce"
        rule.write_text("\n".join(["cmpSetDelimiter /", f"cmpOpenFsdb {{{paths[0]}}} {{{paths[1]}}}",
                                  *(f"cmpSetSignalPair {hdl(s)} {hdl(s)}" for s in signals), "cmpCompare", ""]))
        run("nCompare", "-rule", str(rule), "-report", str(report))
        records = [line.split() for line in report.read_text().splitlines() if line.startswith("510 ")]
        native, = records
        assert native[1:5] == ["1245000ps", "1245000ps", "30000ps", "30000ps"]
        assert native[5:7] == [f"`{hdl(bus)}[31:0]`"] * 2
        comparison, diff, _, design, source, drivers = query([
            ("wave_compare", {"project": str(rule)}),
            ("wave_diff", {"paths": paths, "signals": signals}),
            ("wave_open", {"path": paths[0]}),
            ("wave_design_attach", {"path": str(folder / "simv.daidir")}),
            ("wave_source", {"signal": bus}),
            ("wave_trace_active_drivers", {"signal": bus, "tick": "1245000", "maxDepth": 1,
                                           "filelist": str(folder / "sources.f")}),
        ])
        assert comparison["complete"] and diff["complete"]
        interval, = comparison["differences"]
        first, = diff["differences"]
        assert comparison["pairs"][interval["pair"]] == {"reference": bus, "candidate": bus}
        assert interval["startFs"] == first["timeFs"] == "1245000000"
        assert interval["endFsExclusive"] == "1275000000"
        assert [interval["referenceValue"], interval["candidateValue"]] == native[-2:]
        assert first["path"] == bus and [g["value"] for g in first["groups"]] == native[-2:]
        assert design["kind"] == "kdb" and source["file"].endswith("cv32e40p_id_stage.sv")
        assert drivers["cursorValue"] == native[-2] and any(d["kind"] == "port" for d in drivers["drivers"])
        print(f"nCompare: one exact mismatch on {bus} [1245,1275) ns, KDB declaration line {source['line']}")

        # Compare the same Tencent CRC fixture through a separate vendor path.
        # Parse native rows directly to keep the oracle independent of our .nce reader.
        waves = checkout / "examples/viewer_demos/waves"
        for kind in ("pass", "fail"):
            run("fst2vcd", "-f", str(waves / f"crc_{kind}.fst"), "-o", f"{kind}.vcd")
            run("vcd2fsdb", f"{kind}.vcd", "-o", f"{kind}.fsdb")
        pairs = ["crc_diff_tb.dut.crc", "crc_diff_tb.crc_residue", "crc_diff_tb.dut.crc_residue", "crc_diff_tb.clk"]
        crc_rule = work / "crc.ncr"
        crc_rule.write_text("\n".join(["cmpSetDelimiter /", "cmpOpenFsdb pass.fsdb fail.fsdb",
                                       *(f"cmpSetSignalPair {hdl(s)} {hdl(s)}" for s in pairs), "cmpCompare", ""]))
        run("nCompare", "-rule", "crc.ncr", "-report", "crc.nce")
        records = [line.split() for line in (work / "crc.nce").read_text().splitlines() if line.startswith("510 ")]
        assert len(records) == 17
        oracle = []
        for record in records:
            assert record[1] == record[2] and record[3] == record[4] and record[5] == record[6]
            start = time_to_fst_units(record[1], -15)
            duration = time_to_fst_units(record[3], -15)
            name = record[5].strip("`/").replace("/", ".").removesuffix("[3:0]")
            oracle.append((name, start, start + duration, *record[-2:]))
        result, = query([("wave_compare", {"project": str(crc_rule)})])
        assert result["complete"] and len(result["pairs"]) == 4
        computed = [(result["pairs"][d["pair"]]["reference"], int(d["startFs"]), int(d["endFsExclusive"]),
                     d["referenceValue"], d["candidateValue"]) for d in result["differences"]]
        assert sorted(oracle) == sorted(computed)
        print("Tencent CRC vs nCompare: 17/17 intervals, signal paths and both values matched")


check_inventory()
check_counter()
check_defaults()
check_crc()
if "--protocol" in sys.argv[2:] or "--long" in sys.argv[2:]:
    from wave_mcp_protocol import check_protocol
    check_protocol(checkout, server, "--rtl" in sys.argv[2:], "--long" in sys.argv[2:])
if "--rtl" in sys.argv[2:]:
    check_rtl()
if "--verdi" in sys.argv[2:]:
    check_verdi(Path(sys.argv[sys.argv.index("--verdi") + 1]).resolve())
if "--routes" in sys.argv[2:]:
    from wave_mcp_protocol import check_routes
    index = sys.argv.index("--routes")
    check_routes(checkout, server, Path(sys.argv[index + 1]).resolve(), Path(sys.argv[index + 2]).resolve())
