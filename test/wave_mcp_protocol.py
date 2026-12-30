# SPDX-License-Identifier: MPL-2.0
"""Run the public tool assertions from a separate wave-mcp checkout over JSON-RPC."""

import asyncio
import functools
import importlib
import inspect
import itertools
import json
import os
import random
import subprocess
import sys
import tempfile
from concurrent.futures import Future
from contextlib import closing, ExitStack
from pathlib import Path
from threading import Lock, Thread
from unittest.mock import patch
from urllib.request import urlopen

from wave_mcp import server as reference
from wave_mcp.pipeline import prepare_session
from wave_mcp.sources.fst_source import FstSource
from wave_mcp.timeutil import time_to_fst_units


class Workbench:
    """Bind the upstream Python signatures, then send only JSON to Workbench."""

    def __init__(self, server, workspace, tcl=False):
        self.calls = 0
        self.tools = set()
        self.tcl = tcl
        self.process = subprocess.Popen(
            ["node", str(server), str(workspace)], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, text=True, encoding="utf8")
        self.pending = {}
        self.lock = Lock()
        self.reader = Thread(target=self.receive, daemon=True)
        self.reader.start()

    def receive(self):
        try:
            for line in self.process.stdout:
                reply = json.loads(line)
                with self.lock:
                    self.pending.pop(reply["id"]).set_result(reply)
        finally:
            with self.lock:
                for pending in self.pending.values():
                    pending.set_exception(EOFError("Workbench closed the JSON-RPC stream."))

    def close(self):
        self.process.stdin.close()
        try:
            assert self.process.wait(15) == 0
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
            raise
        finally:
            self.reader.join()
            self.process.stdout.close()

    def __getattr__(self, name):
        original = getattr(reference, name)
        signature = inspect.signature(original)

        @functools.wraps(original)
        def send(*args, **kwargs):
            params = dict(signature.bind(*args, **kwargs).arguments)
            tool = {"name": name, "arguments": params}
            if self.tcl:
                script = f"waveTool {name} {{{json.dumps(params)}}}"
                tool = {"name": "wave_tcl", "arguments": {"script": script}}
            pending = Future()
            with self.lock:
                self.calls += 1
                self.pending[self.calls] = pending
                request = {"jsonrpc": "2.0", "method": "tools/call", "id": self.calls, "params": tool}
                self.process.stdin.write(json.dumps(request) + "\n")
                self.process.stdin.flush()
            reply = pending.result(timeout=90)
            assert "error" not in reply, (request, reply)
            result = reply["result"]
            assert not result.get("isError"), (request, result)
            body = json.loads(result["content"][0]["text"])
            if not self.tcl:
                assert body == result["structuredContent"], request
            self.tools.add(name)
            return json.loads(body["result"]) if self.tcl else body
        return send


def check_wire_protocol(checkout, server, workspace):
    """Use Tencent's MCP client test with only the subprocess command changed."""
    sys.path.insert(0, str(checkout / "tests/protocol"))
    import check_query_defaults as wire

    params = wire.StdioServerParameters(command="node", args=[str(server), str(workspace), "--wave-mcp-only"],
                                        cwd=str(workspace))
    opened = []

    class TestClient(wire.ClientSession):
        async def call_tool(self, name, *args, **kwargs):
            reply = await super().call_tool(name, *args, **kwargs)
            if name == "open_session" and not reply.is_error:
                opened.append(reply.structured_content["session_id"])
            return reply

    try:
        with patch.object(wire, "StdioServerParameters", return_value=params), \
                patch.object(wire, "ClientSession", TestClient), \
                patch.object(wire, "PASSED", []), patch.object(wire, "FAILED", []):
            assert asyncio.run(wire.main()) == 0, wire.FAILED
    finally:
        # The VS Code owner survives the test client's stdio process.
        if server.name == "mcp.js" and opened:
            with closing(Workbench(server, workspace)) as client:
                for session_id in opened:
                    client.close_session(session_id=session_id)

    def types(prop):
        if "anyOf" in prop:
            return set().union(*(types(child) for child in prop["anyOf"]))
        if prop["type"] == "array":
            return {("array", item) for item in types(prop["items"])}
        return {prop["type"]}

    async def compare_schemas():
        expected = {tool.name: tool for tool in await reference.mcp.list_tools()}
        async with wire.stdio_client(params) as (read, write):
            async with wire.ClientSession(read, write) as client:
                await client.initialize()
                actual = {tool.name: tool for tool in (await client.list_tools()).tools}
                assert actual.keys() == expected.keys()
                for name, tool in expected.items():
                    assert actual[name].output_schema == tool.output_schema, name
                    left, right = tool.input_schema, actual[name].input_schema
                    assert set(left.get("required", [])) == set(right["required"]), name
                    assert left["properties"].keys() == right["properties"].keys(), name
                    for key, prop in left["properties"].items():
                        local = right["properties"][key]
                        assert types(prop) <= types(local), (name, key, prop, local)
                        assert prop.get("default", ...) == local.get("default", ...), (name, key, prop, local)
                rejected = await client.call_tool("wave_list", {})
                assert rejected.is_error and not rejected.structured_content
        print(f"{server.name}: {len(expected)} MCP signatures, defaults and result schemas checked")

    asyncio.run(compare_schemas())


def check_http_protocol(checkout, server, workspace):
    """Launch Workbench from the upstream dual-client and authenticated HTTP suites."""
    sys.path.insert(0, str(checkout / "tests/protocol"))
    import check_http_sessions
    import check_http_token

    popen = subprocess.Popen

    def launch(command, *args, **kwargs):
        if command[:3] == [sys.executable, "-m", "wave_mcp.server"]:
            command = ["node", str(server), str(workspace), *command[3:]]
        return popen(command, *args, **kwargs)

    suites = [check_http_sessions]
    if using_pyslang() and server.name == "mcp-headless.js":
        # This also checks the generated netlist inside an explicit output directory.
        suites.append(check_http_token)
    # All clients in these two tests communicate only via loopback.
    local = {"NO_PROXY": "*", "no_proxy": "*", "WAVE_MCP_TOKEN": ""}
    for suite in suites:
        with patch.dict(os.environ, local), patch.object(subprocess, "Popen", launch), \
                patch.object(suite, "PASSED", []), patch.object(suite, "FAILED", []):
            assert suite.main() == 0, suite.FAILED
            print(f"{server.name}: {suite.__name__} passed {len(suite.PASSED)} checks")


def upstream_assertions(server, workspace):
    from session_client import SessionClient

    # These upstream stages exercise tool calls. Stages that inspect Python
    # object identity, patch the executor, or test libfst alone stay upstream.
    stages = {
        "query_defaults": "tools atomic revision fallback explicit_wins single_signal cleared static",
        "p3_capabilities": "clock fsm downstream transactions diff_nary",
        "merge_rename": "value_shapes value_batch_and_errors limit find_instances files renames",
        "request_snapshot": "f01 modes revision interleaved diff_identity",
        "predicate": "errors_and_tool",
        "activity": "tool_layer",
        "fingerprint": "tool_envelope",
    }
    total = 0
    for suite, cases in stages.items():
        module = importlib.import_module("test_" + suite)
        with closing(Workbench(server, workspace)) as client, ExitStack() as stack:
            directory = stack.enter_context(tempfile.TemporaryDirectory())

            class Bound(SessionClient):
                def __init__(self, session_path):
                    super().__init__(session_path, client)
                    self.path = Path(session_path)

                @functools.cached_property
                def fst(self):
                    # The upstream assertions use this reader for expected
                    # values only. The code under test uses the native backend.
                    return stack.enter_context(closing(FstSource(str(self.path.parent / "dump.fst"))))

            for name, value in {"srv": client, "bound": Bound, "STATIC_TMP": str(Path(directory) / "static"),
                                "PASSED": [], "FAILED": []}.items():
                stack.enter_context(patch.object(module, name, value, create=True))
            for case in cases.split():
                stage = getattr(module, "_stage_" + case)
                if inspect.signature(stage).parameters:
                    stage(directory)
                else:
                    stage()
            assert client.calls and module.PASSED and not module.FAILED, (suite, module.FAILED)
            total += len(module.PASSED)
    print(f"Upstream assertion stages: {total} passed")


def check_selects(client, directory):
    import test_bit_select as bits
    from session_client import SessionClient

    wave = bits._write_fst(str(directory / "bits.fst"))
    rtl = directory / "bits.sv"
    rtl.write_text(bits.RTL, encoding="utf8")
    built = prepare_session(str(directory / "bits"), wave, top="top", filelist=[str(rtl)])
    assert built["steps"][0]["ok"], built
    count = 0
    with closing(SessionClient(built["session_path"], client)) as bound:
        for suite in (bits.TestToolsOnSelects(), bits.TestAnalysisToolsOnSelects()):
            for name, method in inspect.getmembers(suite, inspect.ismethod):
                if name.startswith("test_") and "client" in inspect.signature(method).parameters:
                    method(bound)
                    count += 1
    assert count == 12
    print(f"Upstream vector, part-select and array tool tests: {count} passed")


def check_exact_ticks(client, directory):
    import session_client
    import test_timeutil

    def bound(manifest):
        return session_client.SessionClient(manifest, client)

    test = test_timeutil.test_signal_query_uses_the_exact_tick
    with patch.object(session_client, "bound", bound):
        for index, params in enumerate(test.pytestmark[0].args[1]):
            work = directory / f"time-{index}"
            work.mkdir()
            test(work, *params)
    print("Upstream exact-tick queries passed")


def check_diff(client, directory):
    import test_diff as diff
    from fstgen import clocked_pair

    tmp = str(directory)
    a, b = clocked_pair(tmp, tmp, n_cycles=100, period=2000, diverge_cycle=42)
    with patch.multiple(diff, diff_waveforms=client.diff_waveforms, srv=client, PASSED=[], FAILED=[]):
        diff._stage_basic(tmp, a, b, 85000)
        diff._stage_params(a, b, 85000)
        diff._stage_edges(tmp, b)
        diff._stage_mcp_wrapper(a, b)
        assert diff.PASSED and not diff.FAILED, diff.FAILED
        print(f"Upstream waveform comparison assertions: {len(diff.PASSED)} passed")


def check_fields(expected, actual, where):
    """Allow extensions, compare every reference field except explanatory prose and runtime ids."""
    if isinstance(expected, dict):
        assert isinstance(actual, dict), (where, expected, actual)
        for name, value in expected.items():
            if name in {"note", "hint", "timing_note", "branches_note", "select_note", "reason_note", "undecidable_note",
                        "undecided_note", "elapsed_sec", "session_id"}:
                continue
            assert name in actual, (where, name, actual)
            if name in ("error", "detail") and expected.get("error_type") == actual.get("error_type") and expected.get("error_type"):
                assert actual[name], (where, name, actual)
                continue
            check_fields(value, actual[name], where + "." + name)
    elif isinstance(expected, list):
        assert isinstance(actual, list) and len(expected) == len(actual), (where, expected, actual)
        for index, (a, b) in enumerate(zip(expected, actual)):
            check_fields(a, b, f"{where}[{index}]")
    else:
        assert actual == expected, (where, expected, actual)


def compare_manifest(client, manifest, cases, label):
    """Opening one manifest in both servers also compares their data and query fingerprints."""
    with ExitStack() as stack:
        for service in (reference, client):
            result = service.open_session(str(manifest))
            assert result.get("session_id"), result
            stack.callback(service.close_session, session_id=result["session_id"])
        count = 0
        for tool, args in cases:
            expected = getattr(reference, tool)(**args)
            actual = getattr(client, tool)(**args)
            check_fields(expected, actual, f"{label}/{tool}({args})")
            count += 1
        print(f"{label}: {count} reference comparisons passed")


def compare_recording(client, wave, cases):
    manifest = wave.with_suffix(".json")
    manifest.write_text(json.dumps({"top": "top", "fst_path": wave.name}), encoding="utf8")
    compare_manifest(client, manifest, cases, wave.name)


def compare_conversions(client, directory):
    source = Path(__file__).resolve().parents[1] / "examples/demo.vcd"
    for pack in ("fastlz", "lz4", "zlib"):
        wave = directory / f"{pack}.vcd"
        wave.write_bytes(source.read_bytes())
        options = dict(vcd_path=str(wave), pack=pack)
        expected = reference.convert_vcd_to_fst(**options, out_path=str(directory / f"expected-{pack}.fst"))
        actual = client.convert_vcd_to_fst(**options)
        assert expected["status"] == actual["status"] == "ok", (expected, actual)
        for field in ("pack", "parallel", "vcd_bytes", "streaming", "pid"):
            assert expected[field] == actual[field], (field, expected, actual)
        with closing(FstSource(expected["fst_path"])) as left, closing(FstSource(actual["fst_path"])) as right:
            assert left.signals.keys() == right.signals.keys() and len(left.signals) == 4
            for path in left.signals:
                assert left.all_values(path) == right.all_values(path), (pack, path)
        cached = client.convert_vcd_to_fst(**options)
        assert cached["cached"] and cached["fst_path"] == actual["fst_path"]
        assert cached["parallel"] == actual["parallel"]
        compare_recording(client, Path(actual["fst_path"]), [
            ("signal_values", dict(paths=["tb.dut.clk", "tb.dut.data"])),
            ("signal_activity", dict(paths="tb.dut.data")),
            ("sample_at_clock", dict(paths="tb.dut.data", clock="tb.dut.clk")),
        ])
    print("VCD conversions: all three compressors, event streams and cache hits matched")


def check_published_session(client, checkout, directory):
    """Resume a live session and reopen its exported manifest in either server."""
    sample = checkout / "examples/sample"
    output = directory / "published"
    options = dict(top="top_tb", wave_path=str(sample / "dump.fst"),
                   filelist_path=str(sample / "rtl.f"), out_dir=str(output))
    with ExitStack() as stack:
        first = client.prepare_session(**options)
        sid = first["session_id"]
        stack.callback(client.close_session, session_id=sid)
        defaults = client.query_defaults_set(paths="top_tb.u_counter.count", start="15ns", session_id=sid)
        resumed = client.prepare_session(session_id=sid, **options)
        assert resumed["session_id"] == sid and resumed["dataset"] == first["dataset"], (first, resumed)
        assert resumed["query_defaults"] == defaults["query_defaults"], resumed
        opened = client.open_session(session_path=str(output))
        stack.callback(client.close_session, session_id=opened["session_id"])
        assert opened["dataset"] == first["dataset"] and opened["resource_shared"], (first, opened)
        assert not opened["query_defaults"]["is_set"]
    if using_pyslang():
        compare_manifest(client, output, [
            ("trace_value", dict(path="top_tb.u_counter.count", time="25ns", max_depth=3)),
            ("signal_values", dict(paths="top_tb.u_counter.count", time="25ns")),
        ], "Reopened netlist")
        maps = output / "netlist/maps.json"
        assert maps.stat().st_nlink == 1
        edited = maps.read_bytes() + b"\n"
        maps.write_bytes(edited)
        conflict = client.prepare_session(**options)
        assert conflict.get("parameter") == "out_dir" and maps.read_bytes() == edited, conflict
    print("Prepared session resume, defaults, exported manifest and read-only reuse passed")


def boundary_cases():
    """Exercise lookup precedence, parsing, defaults and bounds on the upstream counter."""
    clk, rst = "top_tb.clk", "top_tb.rst_n"
    mod, cnt = "top_tb.u_counter", "top_tb.u_counter.count"
    pred, end = dict(k="sig", name=clk), dict(k="sig", name=rst)
    timed = ("active_drivers", "trace_x", "trace_value", "signal_downstream")
    plural = ("signal_values", "signal_activity", "sample_at_clock")
    singular = ("signal_info", "signal_drivers", "signal_loads", "signal_fanin",
                "signal_connectivity", "fsm_transitions")
    for tool in (*timed, *plural, *singular, "session_info", "query_defaults_get",
                 "list_modules", "files", "find_instances"):
        yield tool, {}

    paths = (clk, cnt, mod, rst, mod + ".clk", cnt + "[1]", cnt + "[2:0]", cnt + "[0:2]",
             cnt + "[96]", cnt + "[2][0]", cnt + "[2:0][0]", "no.such", "foo", "top_tb",
             "", cnt.upper(), " " + cnt, "/top_tb/u_counter/count", "top_tb.no.such",
             "top_tb.no_such", mod + ".no_such")
    for path in paths:
        for name in (*singular, "scope_info", "list_signals"):
            yield name, dict(path=path)
        for name in timed:
            yield name, dict(path=path, time="15ns")
        for name in plural:
            yield name, dict(paths=path, **({"clock": clk} if name == "sample_at_clock" else {}))

    for depth, limit in itertools.product((-2, 0, 1, 2, 8, 30, 50, 200), (-2, 0, 1, 3, 500, 12000)):
        yield "find_instances", dict(max_depth=depth, limit=limit)
        for path in (mod + ".rst_n", cnt, rst):
            for name in ("signal_fanin", "signal_downstream"):
                yield name, dict(path=path, max_depth=depth, limit=limit)
    for limit in (-3, 0, 1, 2, 1000, 12000, 50000):
        yield "signal_values", dict(paths=[cnt, clk], limit=limit)
        yield "sample_at_clock", dict(paths=cnt, clock=clk, limit=limit)
        yield "fold_transactions", dict(start_cond=pred, end_cond=end, limit=limit)
        for aggregate in (True, False):
            yield "list_signals", dict(path=mod, limit=limit, aggregate_buses=aggregate)
    for text in ("Top", "top", "top_tb", mod, "TOP_TB", "top_tb.", "u_counter", "counter",
                 "clk", "xxxx", "*", "_", ""):
        for field in ("name_contains", "module", "under"):
            yield "find_instances", {field: text}
        yield "list_modules", dict(name_contains=text)
        yield "list_signals", dict(path=mod, name_contains=text)
        yield "list_signals", dict(path=mod, signal_type=text)
        yield "files", dict(name=text)
        yield "files", dict(name=text, exact=True)
        yield "files", dict(modules_of=text)
        yield "driver_contributors", dict(driver_unique_id=text)

    def windows(**args):
        yield "signal_values", dict(paths=[cnt, clk], **args)
        yield "sample_at_clock", dict(paths=cnt, clock=clk, **args)
        yield "signal_activity", dict(paths=[cnt, clk], **args)
        yield "find_time_windows", dict(predicate=pred, **args)
        yield "fsm_transitions", dict(path=cnt, **args)
        yield "fold_transactions", dict(start_cond=pred, end_cond=end, **args)

    for instant in ("-1ns", "0", "0ns", "10ns", "3.5ns", "60ns", "120ns", "250ns", "1000s",
                    "1e-8", "1.2e-8s", "0.00000001 s", "1 ns", "2NS", "3NS", "0.5 ns", "min",
                    "max", "not", "1us", "1µs", "0s", "1.5ps", "1500ps", "-0", "+12ns", "0x1", "", None):
        yield "signal_values", dict(paths=[cnt, clk], time=instant)
        yield from windows(start=instant)
        yield from windows(end=instant)
        for tool in timed:
            yield tool, dict(path=cnt, time=instant)
        yield "find_time_windows", dict(predicate=pred, min_duration=instant)
    for start, stop in ((30, 10), (30, 30), (200, 210), (100, 110)):
        yield from windows(start=f"{start}ns", end=f"{stop}ns")
    for edge in ("posedge", "negedge", "rising", "falling", "both", "any", "RISING",
                 "Rising", "dual", "", "rise"):
        for clock in ("abc", cnt, clk, ""):
            yield "sample_at_clock", dict(paths=[rst, cnt], clock=clock, edge=edge)
    for names in ([clk, clk, cnt], [], ["foo"], [clk, "foo"], ["foo", "bar"], ["", clk],
                  [" " + clk], [" " + clk + " ", cnt], [cnt + "[100:66]"]):
        yield "sample_at_clock", dict(paths=names, clock=clk)
        yield "signal_values", dict(paths=names)
        yield "signal_activity", dict(paths=names)
        yield "fold_transactions", dict(start_cond=pred, end_cond=end, fields=names)
    for driver in ("counter.count#0", "counter.count#1", "counter.count#-1", "counter.count#2",
                   "counter.count#99", "foo.bar#0", "abc#0", "counter.missing#0", "counter.count#x"):
        yield "driver_contributors", dict(driver_unique_id=driver)


def diff_boundary_cases(checkout):
    waves = checkout / "examples/viewer_demos/waves"
    pair = [str(waves / f"crc_{kind}.fst") for kind in ("pass", "fail")]
    crc = "crc_diff_tb.dut.crc"
    for scope in (None, "crc_diff_tb.dut", "crc_diff_tb", "crc_diff_tb.", "foo", ""):
        for signals in (None, [], [crc], [crc, crc], [crc, "missing"], [crc + "[1]", crc + "[2:1]"],
                        ["foo"], ["foo", "foo"], [""]):
            yield "diff_waveforms", dict(fst_paths=pair, scope=scope, signals=signals)
    for clock in ("foo", "", crc, "crc_diff_tb.clk", None):
        for after in (None, "min", "max", "-1", "10ns", "12ps", "35ns", "50ns", "400ns", "10s", ""):
            yield "diff_waveforms", dict(fst_paths=pair, clock=clock, after=after)
    for runs in (pair * 2, pair * 3, pair * 5, [pair[0], str(checkout / "examples/sample/dump.fst")],
                 [], [pair[0]]):
        yield "diff_waveforms", dict(fst_paths=runs)


def mixed_diff_cases(directory):
    """Compare ordering, width, raw time units and packed versus dumped selects."""
    from fstgen import write_fst

    def recording(key, width=3, exp=-12, offset=0, factor=1, reverse=False,
                  missing=False, bus="data", last=12):
        signals = {"clk": 1, bus: width}
        if not missing:
            signals["aux"] = 1
        if reverse:
            signals = dict(reversed(list(signals.items())))
        changes = []
        for step in range(last):
            tick = offset + step * factor
            value = "x" * width if step == 6 else f"{step % (1 << width):0{width}b}"
            changes.extend([(tick, "clk", str(step % 2)), (tick, bus, value)])
            if not missing:
                changes.append((tick, "aux", str(step // 2 % 2)))
        return write_fst(str(directory / f"{key}.fst"), signals, changes, timescale_exp=exp)

    base = recording("base")
    variants = {
        "scale": dict(exp=-9), "width": dict(width=6), "offset": dict(offset=3),
        "end": dict(last=5), "period": dict(factor=2), "reverse": dict(reverse=True),
        "missing": dict(missing=True), "range": dict(bus="data [2:0]"), "index": dict(bus="data[2]"),
        "mixed": dict(exp=-10, offset=1, width=6, reverse=True, missing=True),
    }
    selections = (None, ["top.data"], ["top.data[1]"], ["top.aux", "top.clk"], ["top.data[1:0]"])
    for key, settings in variants.items():
        other = recording(key, **settings)
        runs = ([base, other], [other, base], [base, base, other])
        for files, clock, after, signals in itertools.product(
                runs, (None, "top.clk"), (None, "2ps", "3ps", "5ps"), selections):
            yield "diff_waveforms", dict(fst_paths=files, clock=clock, after=after, signals=signals)


def four_state_cases():
    def sig(name):
        return {"k": "sig", "name": "top." + name}

    def constant(lit):
        return {"k": "const", "lit": lit}

    paths = ["top.clk", "top.bus", "top.bus[0]", "top.bus[2:1]", "top.req", "top.gnt", "top.clk", "top.no_such_signal"]
    operators = ("LogicalAnd LogicalOr Equality Inequality CaseEquality CaseInequality BinaryAnd BinaryOr "
                 "BinaryXor LessThan LessThanEqual GreaterThan GreaterThanEqual").split()
    operands = [(sig("req"), sig("gnt")), (sig("bus"), constant("4'b10z0")),
                (sig("bus"), constant("4'b1011")), (sig("bus[3]"), sig("req"))]
    for left, right in [(0, 400), (100, 150), (19, 19), (0, 1), (108, 126), (401, 444), (400, 440), (300, 4000)]:
        window = {"start": f"{left}ns", "end": f"{right}ns"}
        for tool in ("signal_activity", "signal_values"):
            yield tool, dict(paths=paths, **window)
        yield "signal_values", dict(paths=paths, time=window["end"])
        for clk, edge, limit in itertools.product(("top.clk", "top.bus[3]"), ("rising", "falling", "both"), (1, 4, 41, 1000)):
            yield "sample_at_clock", dict(paths=paths, clock=clk, edge=edge, limit=limit, **window)
        for path in paths:
            yield "fsm_transitions", dict(path=path, **window)
        for begin, finish in (("req", "gnt"), ("clk", "req")):
            for ident, limit in itertools.product((None, "top.bus", "top.bus[1:0]"), (1, 3, 1000)):
                yield "fold_transactions", dict(start_cond=sig(begin), end_cond=sig(finish), id_field=ident,
                                                fields=["top.bus", "top.gnt"], limit=limit, **window)
        for op, (lhs, rhs) in itertools.product(operators, operands):
            yield "find_time_windows", dict(predicate=dict(k="bin", op=op, l=lhs, r=rhs), **window)
        for predicate in (sig("bus"), sig("clk"), sig("req"), dict(k="cond", cond=sig("clk"), t=sig("req"), f=sig("gnt")),
                          dict(k="cond", c=sig("clk"), t=sig("bus"), f=sig("req"))):
            yield "find_time_windows", dict(predicate=predicate, **window)
    for time in (1, "min", "max"):
        yield "signal_values", dict(paths="top.clk", time=time)
    yield "signal_values", dict(paths="top.clk", time="1ns", start="10ns", end="16ns", limit=1)
    yield "sample_at_clock", dict(paths="top.bus", clock="top.bus")
    yield "sample_at_clock", dict(paths="top.bus", clock="top.clk", edge="pos")
    yield "find_time_windows", dict(predicate=sig("no_sig"))


def check_four_state(client, directory):
    from fstgen import write_fst

    def changes():
        rnd = random.Random(937)
        for tick in range(401):
            yield tick, "clk", str(tick % 2)
            if tick % 4 == 0:
                yield tick, "bus [3:0]", "".join(rnd.choices("01xz", weights=(5, 6, 1, 1), k=4))
            for name in ("req", "gnt"):
                if not tick or rnd.random() < 0.2:
                    yield tick, name, rnd.choice("0111010xz")

    wave = directory / "four-state.fst"
    write_fst(str(wave), {"clk": 1, "bus [3:0]": 4, "req": 1, "gnt": 1}, changes(), timescale_exp=-9)
    compare_recording(client, wave, four_state_cases())


def check_time_labels(server):
    """Exercise decimal ties and random unsigned 64-bit ticks at all 16 FST scales."""
    from wave_mcp.timeutil import format_fst_time

    scales = ("1s", "100ms", "10ms", "1ms", "100us", "10us", "1us", "100ns",
              "10ns", "1ns", "100ps", "10ps", "1ps", "100fs", "10fs", "1fs")
    rng = random.Random(450)
    count = 0
    script = """
        const { formatTime } = require(process.argv[1]);
        const ticks = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        process.stdout.write(JSON.stringify(ticks.map(t => formatTime(t, process.argv[2]))));
    """
    for index, scale in enumerate(scales):
        ticks = list(range(0, 100_000, 5)) + [10**n for n in range(20)]
        ticks.extend(rng.randint(1, 2**64 - 1) for _ in range(1000))
        result = subprocess.check_output(
            ["node", "-e", script, str(server.with_name("wave-mcp-time.js")), scale],
            input=json.dumps(list(map(str, ticks))), text=True)
        for tick, actual in zip(ticks, json.loads(result), strict=True):
            expected = format_fst_time(tick, -index)
            assert expected == actual, (scale, tick, expected, actual)
            count += 1
    print(f"FST time labels: {count} comparisons passed")


def check_long(client, directory):
    import test_clocking as clocking
    from fstgen import write_fst

    def changes():
        yield 0, "clk", "0"
        yield 0, "q", "0" * 32
        yield 0, "held", "1010"
        yield 0, "sparse", "0" * 32
        for cycle in range(1, 1_000_004):
            yield 2 * cycle, "clk", "0"
            yield 2 * cycle, "q", f"{cycle:032b}"
            if cycle % 100_000 == 0:
                yield 2 * cycle, "sparse", f"{cycle:032b}"
            yield 2 * cycle + 1, "clk", "1"

    wave = directory / "million.fst"
    write_fst(str(wave), {"clk": 1, "q": 32, "held": 4, "sparse": 32}, changes(), timescale_exp=-9)
    paths = ["top.q", "top.held", "top.sparse"]
    end = "440007ns"
    clock = dict(k="sig", name="top.clk")
    compare_recording(client, wave, [
        ("sample_at_clock", dict(paths=paths, clock="top.clk", limit=3)),
        ("sample_at_clock", dict(paths=paths, clock="top.clk", limit=3, end=end)),
        ("signal_values", dict(paths="top.q", limit=3)),
        ("signal_activity", dict(paths=["top.clk", *paths], end=end)),
        ("find_time_windows", dict(predicate=clock, end=end)),
        ("fsm_transitions", dict(path="top.clk", end=end)),
        ("fold_transactions", dict(start_cond=clock, end_cond=clock, fields=["top.q"], limit=5, end=end)),
    ])
    with patch.object(clocking, "diff_waveforms", client.diff_waveforms):
        clocking.test_diff_start_between_clock_changes(directory)
        clocking.test_diff_sees_late_divergence_with_complete_clock(str(wave), directory)
    print("Upstream long-clock and offset comparisons passed")


def signal_cases(names):
    for offset in range(0, len(names), 12):
        paths = names[offset:offset + 12]
        for window in ({}, {"start": "9ns", "end": "19ns"}, {"start": "20ns", "end": "20ns"},
                       {"start": "20ns", "end": "1999ns"}):
            yield "signal_values", dict(paths=paths, limit=8, **window)
            yield "signal_activity", dict(paths=paths, **window)
            if window:
                yield "signal_values", dict(paths=paths, time=window["start"])
    for path in names:
        for tool in ("signal_connectivity", "signal_drivers", "signal_loads", "signal_fanin",
                     "signal_downstream", "active_drivers", "trace_value", "trace_x", "fsm_transitions"):
            args = {"path": path}
            if tool in {"active_drivers", "trace_value", "trace_x", "signal_downstream"}:
                args["time"] = "25ns"
            if tool in {"trace_value", "trace_x", "signal_fanin", "signal_downstream"}:
                args["max_depth"] = 3
            yield tool, args


def hierarchy_cases(directory, files, maps, fst):
    yield "find_instances", {}
    yield "find_instances", {"under": ""}
    for flags in ({}, {"filter_noise": True}, {"limit": 1}, {"limit": 0}, {"limit": -1},
                  {"name_contains": "u_"}, {"name_contains": "u_", "limit": 1}):
        yield "find_instances", dict(under="", max_depth=10, **flags)
    yield "find_instances", {"name_contains": "DUT"}
    yield "find_instances", {"module": "missing"}
    for module in maps["modules"]:
        for flags in ({}, {"name_contains": "U_"}, {"name_contains": "tb"}, {"name_contains": "__missing__"}):
            yield "find_instances", dict(module=module, **flags)
    for flags in ({}, {"name_contains": "_tb"}, {"name_contains": "TOP"}, {"name_contains": "__missing__"}):
        yield "list_modules", flags
    for flags in ({}, {"name": "SV"}, {"name": "sv", "exact": True},
                  {"name": "missing.sv"}, {"modules_of": str(directory / "missing.sv")}):
        yield "files", flags
    for file in files:
        name = Path(file).name
        for flags in ({"name": name}, {"name": name, "exact": True}, {"name": name.upper(), "exact": True},
                      {"modules_of": file}, {"modules_of": file, "name": "__ignored__"}, {"modules_of": name}):
            yield "files", flags
    scopes = list(fst.scopes if fst else maps["instance_tree"])
    if not fst:
        scopes.extend(sorted({s.split(".")[-1] for s in scopes} | set(maps["modules"])))
    for scope in dict.fromkeys(scopes + ["__missing__"]):
        yield "scope_info", {"path": scope}
        yield "find_instances", {"under": scope, "max_depth": 3}
        for flags in ({}, {"aggregate_buses": False}, {"underscore_style": True},
                      {"name_contains": "CLK"}, {"name_contains": "__missing__"},
                      {"limit": 0}, {"limit": 1}, {"limit": -1}):
            yield "list_signals", dict(path=scope, **flags)
        for kind in ("port", "InPUT", "OutPUT", "INOUT", "Parameter", "Internal-wire",
                     "internal-register", "wire", "REG"):
            yield "list_signals", {"path": scope, "signal_type": kind}
    if fst:
        for path, signal in fst.signals.items():
            yield "signal_info", {"path": path}
            if signal.length > 1:
                for suffix in ("[0]", "[3:0]"):
                    yield "signal_info", {"path": path + suffix}
    else:
        for scope, mod in maps["instance_tree"].items():
            module = maps["modules"][mod]
            for signal in sorted(set(module["signals"]) | set(module["ports"]) | set(module["loc"])):
                for base in (scope, mod, scope.split(".")[-1]):
                    for suffix in ("", "[0]"):
                        yield "signal_info", {"path": f"{base}.{signal}{suffix}"}
    yield "signal_info", {"path": "__missing__.signal_not_real"}
    yield "signal_info", {}


def using_pyslang():
    configured = os.getenv("WAVE_WORKBENCH_WAVE_MCP_PYTHON", "").strip()
    python = "Scripts/python.exe" if os.name == "nt" else "bin/python"
    return configured != "native" if configured else (Path.home() / ".wave-workbench/wave-mcp" / python).is_file()


def check_native_branches(client, fst, top, counts):
    """Check matching source sites and distinguish settled guards from earlier write evidence."""
    prefix = top + (".u_counter." if top == "top_tb" else ".dut.")
    # The reference lists every case label as a control. VIDE keeps the
    # selected and preceding labels. Both must retain the live control nets.
    later_labels = {"fsm_stuck_tb": {"WAIT_ACK", "CAPTURE"}, "xprop_tb": {"SHIFT", "FLUSH"}}
    for path in sorted(name for name in fst.signals if name.startswith(prefix)):
        drivers = reference.signal_drivers(path=path).get("drivers", [])
        if not drivers:
            continue
        generated = client.signal_drivers(path=path)["drivers"]
        lines = [row["line"] for row in drivers]
        assert [row["line"] for row in generated] == lines, (path, drivers, generated)
        for original, actual in zip(drivers, generated, strict=True):
            assert Path(original["file"]).resolve() == Path(actual["file"]).resolve()
            assert actual["kind"] == ("continuous" if original["kind"] == "assign" else original["kind"])
            assert actual["snippet"] and (actual["snippet"] in original["snippet"] or
                                          original["snippet"] in actual["snippet"]), (path, original, actual)
            assert actual["rhs"] == original["rhs"], (path, original, actual)
            missing = set(original["control"]) - set(actual["control"])
            assert not set(actual["control"]) - set(original["control"])
            assert {name.split(".")[-1] for name in missing} <= later_labels.get(top, set())
            counts["sites"] += 1
        for when in ("25ns", "145ns", "230ns", "390ns"):
            if time_to_fst_units(when, fst.timescale_exp) > fst.end_time:
                continue
            args = dict(path=path, time=when)
            ref = reference.active_drivers(**args)["active_drivers"]
            got = client.active_drivers(**args)["active_drivers"]
            for left, right in zip(ref, got, strict=True):
                assert left["line"] == right["line"] and left["driver_unique_id"] == right["driver_unique_id"]
                assert left["rhs_values"] == right["rhs_values"], (args, left, right)
                for name, bits in right["control_values"].items():
                    assert left["control_values"][name] == bits, (args, name, left, right)
                if left["guard_active"] != right["guard_active"]:
                    # Both examples cover a defined state. Their default arms
                    # have no selector exclusions in the reference guard.
                    assert path in {"fsm_stuck_tb.dut.state", "xprop_tb.dut.fsm_state"}
                    assert right["line"] == 56 and left["guard_active"] and right["guard_active"] is False
                    counts["excluded_defaults"] += 1
                else:
                    counts["matching_guards"] += 1
            expected = reference.trace_value(**args, max_depth=3)["tree"]
            tree = client.trace_value(**args, max_depth=3)["tree"]
            assert (tree["signal"], tree["value"]) == (path, expected["value"]), (args, expected, tree)
            branches = tree.get("conflicting_drivers", [tree])
            sites = [branch["driver"]["line"] for branch in branches]
            assert sites and set(sites) <= set(lines), (args, tree)
            if expected.get("conflicting_drivers"):
                assert sites == [branch["driver"]["line"] for branch in expected["conflicting_drivers"]]
                counts["same_site_set"] += 1
                continue
            selected = expected["driver"]["line"]
            if selected in sites:
                counts["same_site" if len(sites) == 1 else "among_candidates"] += 1
            else:
                # Review each observed change that differs from the settled
                # reference choice. A new disagreement must fail this check.
                assert (path, when, selected, sites[0]) in {
                    ("crc_diff_tb.dut.capturing", "145ns", 41, 45),
                    ("crc_diff_tb.dut.capturing", "230ns", 41, 45),
                    ("crc_diff_tb.dut.capturing", "390ns", 41, 45),
                    ("fsm_stuck_tb.dut.req", "25ns", 34, 41),
                    ("fsm_stuck_tb.dut.req", "145ns", 34, 41),
                    ("fsm_stuck_tb.dut.req", "230ns", 34, 41),
                    ("xprop_tb.dut.shift_ticks", "230ns", 46, 34),
                    ("xprop_tb.dut.shreg", "390ns", 42, 45),
                } and len(sites) == 1, (args, expected, tree)
                assert time_to_fst_units(tree["sample_time"], fst.timescale_exp) <= time_to_fst_units(when, fst.timescale_exp)
                counts["different_site"] += 1
            if path == "fsm_stuck_tb.dut.state" and when == "230ns":
                selected = next(row for row in got if row["line"] == 42)
                assert tree["sample_time"] == "145ns" and selected["guard_active"] is False
                row = next(branch["driver"] for branch in branches if branch["driver"]["line"] == 42)
                assert row["before_change"] == selected["before_change"] == {
                    "tick": "145000", "previous": "00", "guardMatched": True,
                    "expected": "01", "observed": "01", "rhsMatched": True,
                }
                assert all("before_change" not in child.get("driver", {})
                           for branch in branches for child in branch["contributors"])


def compare_sessions(client, checkout, directory, build_rtl):
    counts = {"sessions": 0, "hierarchy": 0, "signals": 0}
    native = dict.fromkeys(("sites", "matching_guards", "excluded_defaults",
                            "same_site", "same_site_set", "among_candidates", "different_site"), 0)
    using_provider = using_pyslang()
    for manifest in sorted((checkout / "examples").rglob("session.json")):
        data = json.loads(manifest.read_text(encoding="utf8"))
        files = [str((manifest.parent / file).resolve()) for file in data["filelist"]]
        maps_path = (manifest.parent / data["maps_path"]).resolve()
        wave = (manifest.parent / data["fst_path"]).resolve()
        maps = json.loads(maps_path.read_text(encoding="utf8"))
        variants = {"full": {"session_path": str(manifest)}}
        for name in ("static", "maps-only", "full-maps-only"):
            saved = directory / f"{manifest.parent.name}-{name}.json"
            saved.write_text(json.dumps(dict(data, filelist=[] if "maps-only" in name else files,
                                             maps_path=str(maps_path), fst_path=str(wave) if "full" in name else None)))
            variants[name] = {"session_path": str(saved)}
        if build_rtl:
            variants["generated"] = {"top": data["top"], "filelist": files}
            filelist = next(Path(files[0]).parent.glob("*.f"), None)
            if filelist:
                variants["filelist"] = {"top": data["top"], "filelist_path": str(filelist)}
            for mode in ("generated", "filelist"):
                if mode in variants:
                    variants[mode + "-wave"] = dict(variants[mode], wave_path=str(wave))
        for name, params in variants.items():
            prefix = f"{manifest.parent.name}/{name}"
            with ExitStack() as stack:
                def load(service, label):
                    if "session_path" in params:
                        reply = service.open_session(**params)
                    else:
                        prepare = service.prepare_session if "wave_path" in params else service.open_static_session
                        reply = prepare(**params, out_dir=str(directory / prefix / label))
                    assert reply.get("session_id"), (prefix, label, reply)
                    stack.callback(service.close_session, session_id=reply["session_id"])
                    return reply

                expected = load(reference, "upstream")
                actual = load(client, "workbench")
                fst = reference.SESSIONS.get(expected["session_id"]).fst
                if name.endswith("-wave"):
                    provider = "wave-mcp-pyslang" if using_provider else "verilator-vide"
                    assert actual["netlist_available"] and any(
                        step.get("provider") == provider for step in actual["steps"]), actual
                    if using_provider:
                        check_fields(expected["netlist_health"], actual["netlist_health"], prefix)
                    else:
                        check_native_branches(client, fst, data["top"], native)
                if name == "full":
                    check_fields(expected, actual, prefix)
                if name == "full" or name.endswith("-wave"):
                    for tool, args in signal_cases(list(fst.signals)):
                        # Generated Verilator + VIDE traces include their own
                        # execution evidence and source identities. The maps
                        # path above checks the exact reference trace schema.
                        if name != "full" and not using_provider and tool not in ("signal_values", "signal_activity"):
                            continue
                        ref = getattr(reference, tool)(**args)
                        here = getattr(client, tool)(**args)
                        if name != "full":
                            for row in (ref, here):
                                # The providers write netlists into different output directories.
                                data_id = row["_fp"]["dataset"]
                                row["_fp"]["dataset"] = {"wave": data_id["wave"]}
                        check_fields(ref, here, f"{prefix}/{tool}({args})")
                        counts["signals"] += 1
                for key in ("num_scopes", "num_signals", "definition_coverage", "num_modules", "num_instances"):
                    if key in expected:
                        assert expected[key] == actual[key], (prefix, key, expected[key], actual[key])
                seen = set()
                for tool, args in hierarchy_cases(directory, files, maps, fst):
                    signature = (tool, json.dumps(args, sort_keys=True))
                    if signature in seen:
                        continue
                    seen.add(signature)
                    ref = getattr(reference, tool)(**args)
                    here = getattr(client, tool)(**args)
                    # Distinct generated manifests and netlist providers have distinct identities.
                    for row in (ref, here):
                        if "_fp" in row:
                            row["_fp"].pop("dataset")
                    assert ref == here, (prefix, tool, args, ref, here)
                    counts["hierarchy"] += 1
                counts["sessions"] += 1
    print("Reference session comparisons:", counts)
    if build_rtl and not using_provider:
        assert native["sites"] and native["excluded_defaults"] and native["among_candidates"]
        print("Verilator + VIDE branch comparisons:", native)


def cv32_cases(fst, clock):
    for scope in fst.scopes:
        yield "scope_info", dict(path=scope)
        yield "find_instances", dict(under=scope, max_depth=3, limit=150)
        for kind in (None, "port", "internal-register", "internal-wire", "parameter", "inout", "input", "output"):
            yield "list_signals", dict(path=scope, signal_type=kind)
    paths = list(fst.signals)
    for path in paths:
        yield "signal_info", dict(path=path)
    for offset in range(0, len(paths), 16):
        group = paths[offset:offset + 16]
        yield "signal_values", dict(paths=group, limit=5)
        yield "signal_activity", dict(paths=group)
        yield "sample_at_clock", dict(paths=group, limit=4, clock=clock)
    # Cross the native reader's 64-handle page boundary with a nonzero seed.
    wide = dict(paths=paths[:200], start="445ns", end="1275ns")
    yield "signal_values", dict(**wide, limit=5)
    yield "signal_activity", wide
    yield "sample_at_clock", dict(**wide, clock=clock, limit=4)


def cv32_trace_cases(path, instants):
    for tool in ("signal_connectivity", "signal_drivers", "signal_loads", "signal_fanin"):
        yield tool, dict(path=path)
    for instant in instants:
        yield "active_drivers", dict(path=path, time=instant)
        for tool in ("signal_downstream", "trace_value", "trace_x"):
            yield tool, dict(path=path, time=instant, max_depth=2)


def cv32_traces():
    top = "cv32_apu_overlap_tb.dut"
    stage = top + ".core_i.id_stage_i"
    decoder = stage + ".decoder_i"
    paths = [decoder + ".apu_en_o", decoder + ".deassert_we_i", decoder + ".apu_op_o",
             stage + ".instr_rdata_i", stage + ".apu_en", top + ".apu_req", top + ".apu_rvalid",
             top + ".apu_gnt", top + ".clk_i", top + ".rst_ni", top + ".core_i.apu_busy"]
    for path in paths:
        yield from cv32_trace_cases(path, ("5ns", "455ns", "1245ns", "2875ns"))
    for path in (decoder + ".apu_en_o", decoder + ".deassert_we_i", stage + ".apu_en",
                 top + ".apu_req", top + ".apu_rvalid", top + ".apu_gnt"):
        yield "fsm_transitions", dict(path=path)
    yield "list_modules", {}
    yield "files", {}


def cv32_all_traces(fst):
    """Probe every recorded name, including the testbench memory, in reproducible order."""
    groups = {"internal": [], "arrays": [], "testbench": []}
    for path in fst.signals:
        if path.count(".") < 2:
            groups["testbench"].append(path)
        elif path.endswith("]"):
            groups["arrays"].append(path)
        else:
            groups["internal"].append(path)
    for group, paths in groups.items():
        rng = random.Random(169)
        for path in rng.sample(paths, len(paths)):
            instant = rng.choice(("0ns", "455ns", "1245ns", "2875ns"))
            yield from cv32_trace_cases(path, [instant])
            yield "fsm_transitions", dict(path=path)
        print(f"CV32 {group}: {len(paths)} signals checked")


def check_vcs_fourstate(checkout, server, directory):
    """Run the upstream HDL with VCS. Omit the TB from elaboration to exercise DUT-root recovery."""
    source = checkout / "tests/fourstate"
    env = {key: value for key, value in os.environ.items()
           if key not in {"CPATH", "CPLUS_INCLUDE_PATH", "LIBRARY_PATH"}}
    env["PATH"] = os.defpath + os.pathsep + env["PATH"]
    for name, rtl in (("fourstate", "fourstate_top.sv"), ("fourstate_ext", "fourstate_ext.sv")):
        work = directory / name
        work.mkdir()
        top = "tb_" + name
        design = str(source / "rtl" / rtl)
        subprocess.run(["vcs", "-full64", "-sverilog", "-debug_access+all", "-timescale=1ns/1ps",
                        "-top", top, design, str(source / "tb" / (top + ".sv")), "-R"],
                       check=True, cwd=work, env=env, timeout=120)
        options = dict(out_dir=str(work / "session"), wave_path=str(work / (name + ".vcd")),
                       top=top, filelist=[design])
        manifest = str(work / "session/session.json")
        with closing(Workbench(server, work)) as client, ExitStack() as stack:
            if using_pyslang():
                opened = client.prepare_session(**options)
            else:
                prepare_session(**options)
                opened = client.open_session(manifest)
            stack.callback(client.close_session, session_id=opened["session_id"])
            upstream = reference.open_session(manifest)
            stack.callback(reference.close_session, session_id=upstream["session_id"])
            fst = reference.SESSIONS.get(upstream["session_id"]).fst
            paths = list(fst.signals)
            assert opened["netlist_available"] and fst.timescale_exp == -12

            def compare(tool, **args):
                expected = getattr(reference, tool)(**args)
                actual = getattr(client, tool)(**args)
                check_fields(expected, actual, f"{name}/{tool}({args})")
                return actual

            start = client.calls
            for scope in fst.scopes:
                compare("scope_info", path=scope)
                compare("list_signals", path=scope)
            extra = ["tb_fourstate.dut.u_hidden.u_inner.shadow"] if name == "fourstate" else []
            for path in paths + extra:
                for tool in ("signal_info", "signal_connectivity", "signal_drivers",
                             "signal_loads", "signal_fanin", "fsm_transitions"):
                    compare(tool, path=path)
                for instant in (0, 20, 30, 70, 75, 115, 140, 180, 185, 220):
                    for tool in ("active_drivers", "trace_value", "trace_x", "signal_downstream"):
                        result = compare(tool, path=path, time=f"{instant}ns")
                        for driver in result.get("active_drivers", [])[:4]:
                            compare("driver_contributors", driver_unique_id=driver["driver_unique_id"])
                        if path == "tb_fourstate.dut.u_tri.bus" and tool == "trace_x" and instant == 180:
                            drivers = result["tree"]["conflicting_drivers"]
                            assert sorted(row["driver"]["line"] for row in drivers) == [38, 39]
            compare("signal_values", paths=paths)
            compare("signal_activity", paths=paths)
            print(f"VCS {name}: {len(paths)} signals, {client.calls - start} comparisons passed")


def check_cv32(server, folder, directory, clock, signals, edges, begin, finish, exhaustive=False):
    """Reuse a real VCS netlist and recording in both MCPs and check against fsdbreport."""
    with closing(Workbench(server, folder)) as client, ExitStack() as stack:
        source = str(folder / "overlap.fsdb")
        selection = directory / "apu.txt"
        selection.write_text("cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o\n", encoding="utf8")
        for key, params in [
            ("census", {"info_only": True}),
            ("decoder", {"scopes": ["decoder_i"]}),
            ("apu", {"signals_file": str(selection)}),
        ]:
            def run(service, label):
                target = {} if key == "census" else {"out_path": str(directory / f"{key}-{label}.fst")}
                result = service.convert_fsdb_to_fst(fsdb_path=source, **params, **target)
                assert result.get("status") == "ok", result
                return result

            expected, actual = run(reference, "reference"), run(client, "workbench")
            check_fields(expected["stats"], actual["stats"], f"CV32 conversion {key}")
            if key != "census":
                with closing(FstSource(expected["fst_path"])) as left, closing(FstSource(actual["fst_path"])) as right:
                    assert left.signals.keys() == right.signals.keys() and left.signals
                    for path in left.signals:
                        assert left.all_values(path) == right.all_values(path), path
            print(f"CV32 {key} conversion matched: {actual['stats']}")
        converted = client.convert_fsdb_to_fst(fsdb_path=str(folder / "overlap.fsdb"),
                                                out_path=str(directory / "cv32.fst"))
        assert converted["status"] == "ok", converted
        options = dict(out_dir=str(directory / "cv32"), top="cv32_apu_overlap_tb",
                       wave_path=converted["fst_path"], filelist_path=str(folder / "sources.f"))
        manifest = str(directory / "cv32/session.json")
        if using_pyslang():
            session = client.prepare_session(**options)
            assert any(row.get("provider") == "wave-mcp-pyslang" for row in session["steps"]), session
        else:
            prepare_session(**options)
            session = client.open_session(manifest)
        stack.callback(client.close_session, session_id=session["session_id"])
        upstream = reference.open_session(manifest)
        stack.callback(reference.close_session, session_id=upstream["session_id"])
        fst = reference.SESSIONS.get(upstream["session_id"]).fst
        assert session["netlist_available"] and session["netlist_health"]["diagnostic_errors"] == 0, session
        check_fields(upstream["netlist_health"], session["netlist_health"], "CV32/netlist")
        check_fields(upstream["definition_coverage"], session["definition_coverage"], "CV32/definitions")
        count = 0

        def compare(tool, **args):
            nonlocal count
            expected = getattr(reference, tool)(**args)
            actual = getattr(client, tool)(**args)
            check_fields(expected, actual, f"CV32/{tool}({str(args)[:240]})")
            count += 1
            return actual

        for tool, args in cv32_cases(fst, clock):
            compare(tool, **args)
        print(f"CV32 catalogue: {len(fst.scopes)} scopes, {len(fst.signals)} signals, {count} comparisons passed")
        traces = cv32_traces()
        if exhaustive:
            traces = itertools.chain(traces, cv32_all_traces(fst))
        for tool, args in traces:
            result = compare(tool, **args)
            if tool == "active_drivers":
                for driver in result.get("active_drivers", [])[:4]:
                    if driver.get("driver_unique_id"):
                        compare("driver_contributors", driver_unique_id=driver["driver_unique_id"])
        compare("find_time_windows", predicate=begin)
        compare("fold_transactions", start_cond=begin, end_cond=finish, fields=signals)
        cycles = compare("sample_at_clock", paths=signals, clock=clock)["cycles"]
        assert edges == [(c["time_units"], c["values"]) for c in cycles]
        if exhaustive:
            variant = client.convert_fsdb_to_fst(
                fsdb_path=str(folder / "issue_order_comparison/overlap.fsdb"),
                out_path=str(directory / "cv32-variant.fst"))
            assert variant["status"] == "ok", variant
            runs = [converted["fst_path"], variant["fst_path"]]
            top = options["top"]
            scopes = (top + ".dut.core_i.id_stage_i.decoder_i", top + ".dut.core_i",
                      top + ".dut", top, None)
            for sampling in (None, clock):
                for scope in scopes:
                    result = compare("diff_waveforms", fst_paths=runs, scope=scope, clock=sampling)
                    assert result["coverage"] == "complete", result
                    if scope is None:
                        assert result["compared"]["signals"] == len(fst.signals)
                        print(f"CV32 diff ({sampling or 'all changes'}): {result['compared']}")
        print(f"CV32 total: {count} comparisons passed, including {len(cycles)} edges checked with fsdbreport")


def check_protocol(checkout, server, build_rtl, long_wave=False):
    sys.path.insert(0, str(checkout / "tests" / "unit"))
    check_wire_protocol(checkout, server, checkout)
    check_http_protocol(checkout, server, checkout)
    upstream_assertions(server, checkout)
    with tempfile.TemporaryDirectory() as directory, closing(Workbench(server, checkout)) as client:
        compare_conversions(client, Path(directory))
        if build_rtl:
            check_published_session(client, checkout, Path(directory))
        check_selects(client, Path(directory))
        check_exact_ticks(client, Path(directory))
        check_diff(client, Path(directory))
        cases = itertools.chain(boundary_cases(), diff_boundary_cases(checkout))
        compare_manifest(client, checkout / "examples/sample/session", cases, "Query and diff boundaries")
        check_four_state(client, Path(directory))
        compare_sessions(client, checkout, Path(directory), build_rtl)
        if long_wave:
            compare_manifest(client, checkout / "examples/sample/session",
                             mixed_diff_cases(Path(directory)), "Mixed-recording diff")
            check_time_labels(server)
            check_long(client, Path(directory))


def check_routes(checkout, headless, workspace, fsdb):
    """Exercise both stdio bridges and their Tcl endpoints in a dedicated development window."""
    check_wire_protocol(checkout, headless.with_name("mcp.js"), workspace)
    check_wire_protocol(checkout, headless, workspace)
    check_http_protocol(checkout, headless.with_name("mcp.js"), workspace)
    sample = checkout / "examples/sample"
    waves = checkout / "examples/viewer_demos/waves"
    runs = [str(waves / f"crc_{kind}.fst") for kind in ("pass", "fail")]
    count, clock = "top_tb.u_counter.count", "top_tb.clk"
    rtl = dict(top="top_tb", filelist=[str(sample / name) for name in ("counter.sv", "top_tb.sv")])
    target = "cv32_apu_overlap_tb.dut.core_i.id_stage_i.decoder_i.apu_en_o"
    for server, tcl in itertools.product((headless, headless.with_name("mcp.js")), (False, True)):
        route = f"{server.name}/{'Tcl' if tcl else 'MCP'}"
        with tempfile.TemporaryDirectory() as directory, closing(Workbench(server, workspace, tcl)) as client:
            work = Path(directory)
            with ExitStack() as stack:
                session = str(sample / "session")
                ids = {}
                for service in (reference, client):
                    sid = service.open_session(session)["session_id"]
                    ids[service] = sid
                    stack.callback(service.close_session, session_id=sid)
                assert client.session_info(session_id=ids[client])["netlist_available"]
                for tool, args in [
                    ("find_instances", dict(under="", max_depth=4)),
                    ("list_modules", {}),
                    ("scope_info", dict(path="top_tb.u_counter")),
                    ("list_signals", dict(path="top_tb.u_counter")),
                    ("signal_info", dict(path=count)),
                    ("files", {}),
                    ("query_defaults_set", dict(paths=count, start="10ns", end="45ns")),
                    ("query_defaults_get", {}),
                    ("signal_values", dict(limit=3)),
                    ("signal_activity", dict(paths=[count, clock])),
                    ("find_time_windows", dict(predicate=dict(k="sig", name=clock))),
                    ("sample_at_clock", dict(clock=clock)),
                    ("fsm_transitions", {}),
                    ("fold_transactions", dict(start_cond=dict(k="sig", name="top_tb.rst_n"),
                                               end_cond=dict(k="sig", name=count + "[1]"), fields=[count])),
                    ("signal_connectivity", {}),
                    ("signal_drivers", {}),
                    ("signal_loads", {}),
                    ("signal_fanin", {}),
                    ("active_drivers", dict(time="25ns")),
                    ("trace_value", dict(time="25ns")),
                    ("trace_x", dict(time="25ns")),
                    ("signal_downstream", dict(path="top_tb.rst_n", time="5ns", max_depth=2)),
                    ("query_defaults_clear", {}),
                ]:
                    expected = getattr(reference, tool)(session_id=ids[reference], **args)
                    actual = getattr(client, tool)(session_id=ids[client], **args)
                    assert "error" not in expected and "error" not in actual, (route, tool, expected, actual)
                    check_fields(expected, actual, route + "/" + tool)
                    if tool == "active_drivers":
                        driver = next(row for row in actual["active_drivers"] if row["guard_active"])
                        name = driver["driver_unique_id"]
                        check_fields(reference.driver_contributors(name, session_id=ids[reference]),
                                     client.driver_contributors(name, session_id=ids[client]), route + "/driver_contributors")
            check_fields(reference.diff_waveforms(runs), client.diff_waveforms(runs), route + "/diff_waveforms")
            with ExitStack() as stack:
                static = client.open_static_session(**rtl, out_dir=str(work / "static"))
                stack.callback(client.close_session, session_id=static["session_id"])
                assert static["netlist_available"], static
                params = dict(**rtl, wave_path=str(sample / "dump.fst"), out_dir=str(work / "full"))
                first = client.prepare_session(**params)
                sid = first["session_id"]
                stack.callback(client.close_session, session_id=sid)
                again = client.prepare_session(session_id=sid, **params)
                assert again["session_id"] == sid and again["resource_id"] == first["resource_id"]
                active = client.active_drivers(session_id=sid, path=count, time="25ns")
                assert any(item["line"] == 13 and item["guard_active"] for item in active["active_drivers"]), active
            vcd = headless.parents[1] / "examples/demo.vcd"
            converted = client.convert_vcd_to_fst(vcd_path=str(vcd), out_path=str(work / "demo.fst"))
            assert converted["status"] == "ok", converted
            listing = work / "selected.txt"
            listing.write_text(target + "\n", encoding="utf8")
            subset = client.convert_fsdb_to_fst(fsdb_path=str(fsdb), signals_file=str(listing), out_path=str(work / "apu.fst"))
            assert subset["status"] == "ok", subset
            sid = client.prepare_session(wave_path=subset["fst_path"], out_dir=str(work / "converted"))["session_id"]
            try:
                assert client.signal_values(paths=target, session_id=sid)["signals"][0]["count"] == 13
            finally:
                client.close_session(session_id=sid)
            view = client.open_wave_view(fst_paths=runs, labels=["pass", "fail"], signals=[{"path": "crc_diff_tb.dut.crc"}],
                                         cursor={"time": 35, "unit": "ns"}, viewport={"from": 20, "to": 80, "unit": "ns"})
            view_id = view["view_id"]
            try:
                assert view["renderer"] == "wave-workbench" and "Wave Workbench" in view["native_hint"]
                assert all(path in view["native_hint"] for path in runs)
                group = next(row for row in client.list_wave_views()["views"] if row["view_id"] == view_id)
                with urlopen(group["url"], timeout=10) as page:
                    assert page.status == 200
                update = client.update_wave_view(view_id=view_id, cursor={"time": 40, "unit": "ns"},
                                                 markers=[{"time": 35, "unit": "ns", "label": "Mismatch"}],
                                                 annotation={"markdown": "CRC comparison"})
                assert "error" not in update, update
                state = client.get_view_state(view_id=view_id)
                assert state["annotations"][-1]["markdown"] == "CRC comparison"
                assert len(state["actual"]["panes"]) == 2
                for pane in state["actual"]["panes"]:
                    assert pane["page_ready"] and pane["cursor"]["time"] == "40000", pane
                    assert pane["signals"] and pane["markers"][0]["time"] == 35000, pane
            finally:
                client.close_wave_view(view_id=view_id)
            assert all(row["view_id"] != view_id for row in client.list_wave_views()["views"])
            assert len(client.tools) == 37, client.tools
            print(f"{route}: all 37 tools passed")
