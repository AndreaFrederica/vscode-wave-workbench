// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { Backend } = require("../dist/backend");
const { compareWaveforms, nativeOutOfWindowValue, readSignalEvents } = require("../dist/wave-compare");
const { readTraceObservations } = require("../dist/rtl-trace-observations");
const {
  parseComparisonOptions,
  readComparisonProject,
  saveComparisonProject,
} = require("../dist/wave-compare-project");
const { compileNamePattern, parseNameCaptures } = require("../dist/wave-compare-name-pattern");
const { compileNCompareRules, readNCompareRule } = require("../dist/wave-ncompare");
const { withNativeNCompareReport } = require("../dist/wave-ncompare-native");
const { readNCompareReport, readNCompareReports } = require("../dist/wave-ncompare-report");
const { comparisonPlotRange, comparisonReport, comparisonSettingsFor, createComparisonRunner } = require("../dist/wave-compare-run");
const { registerWaveComparison } = require("../dist/wave-compare-editor");
const { rankUpstreamWaveforms, traceComparisonDivergence } = require("../dist/wave-divergence");
const { findWaveEvent, orderedWaveEvents } = require("../dist/wave-find-event");
const { decoderStateLabels, findFsmSample, findFsmSequence, findStateTransition, inspectStateMachine } = require("../dist/wave-fsm");
const { firstUnknown } = require("../dist/wave-trace-unknown");
const { linkVerificationTransactions, readVerificationEvents } = require("../dist/verification-events");
const { assertionSummaryTool } = require("../dist/verification-assertion-summary");
const {
  collectRecordedVerdiAssertion, evaluateRecordedVerdiAssertions, importAssertionEvaluation, readAssertionEvaluation,
} = require("../dist/regression-rerun");
const { readVerdiAssertionReport } = require("../dist/verdi-assertion-operations");
const { compareAssertionRecordings } = require("../dist/verification-assertion-compare");
const { protocolNativeSelectionPairs, resolveProtocolSelection } = require("../dist/wave-transaction-selection");
const { protocolTransactionKey } = require("../dist/shared/protocol-transaction-key");
const { unfinishedTransactionIds } = require("../dist/wave-transaction-timeline");
const { DecoderScheduler } = require("../dist/decoder-runtime/scheduler");
const { decoderRegistry } = require("../dist/decoder-runtime/registry");
const { decodeWaveWindow } = require("../dist/wave-decoder-service");

test("protocol selection sync excludes ambiguous and indistinguishable transaction bindings", () => {
  const request = { start: "5", end: "8", label: "Get", fields: { source: 3 } };
  const other = { ...request, fields: { source: 4 } };
  const event = (record, id) => ({ record, nativeTransaction: { id } });
  const verification = {
    events: [event(1, "4"), event(2, "7")],
    links: [{ record: 1, status: "linked", candidates: [0] }],
  };
  assert.deepEqual(protocolNativeSelectionPairs([request, other], verification)
    .map(pair => pair.id), ["4"]);
  assert.deepEqual(protocolNativeSelectionPairs([request, { ...request }], verification), []);
  verification.links.push({ record: 2, status: "ambiguous", candidates: [0, 1] });
  assert.deepEqual(protocolNativeSelectionPairs([request, other], verification), []);
});

test("focused protocol selection checks FSDB overlap boundaries and both directions of uniqueness", async () => {
  const request = { start: "50", end: "55", label: "Get", fields: { source: 3 } };
  const later = { ...request, start: "60", end: "65" };
  const event = (id, tick, endTick) => ({
    record: Number(id), tick, endTick, kind: "transaction", attributes: { source_id: 3 },
    nativeTransaction: { id, category: "transaction" },
  });
  const requestEvent = event("4", "49", "70");
  let allEvents = [requestEvent];
  let allTransactions = [request];
  let truncated = false;
  const decode = async (start, end) => ({
    transactions: allTransactions.filter(item => BigInt(item.start) < BigInt(end) &&
      BigInt(item.end) > BigInt(start)),
    truncated: false,
  });
  const read = async (query) => ({
    events: allEvents.filter(item => "id" in query ? item.nativeTransaction.id === query.id
      : BigInt(item.tick) < BigInt(query.end) && BigInt(item.endTick) > BigInt(query.start)),
    truncated: !("id" in query) && truncated,
    invalid: 0,
  });
  const resolve = selection => resolveProtocolSelection(selection, { start: 0n, end: 101n },
    { source_id: "source" }, 0n, decode, read, AbortSignal.timeout(5000));
  const fromWave = { key: protocolTransactionKey(request), start: request.start, end: request.end };
  assert.equal((await resolve(fromWave))?.id, "4");
  assert.equal((await resolve({ id: "4" }))?.key, fromWave.key);
  allTransactions = [request, later];
  assert.equal(await resolve(fromWave), undefined);
  assert.equal(await resolve({ id: "4" }), undefined);
  allTransactions = [request];
  allEvents = [requestEvent, event("6", "47", "50")];
  assert.equal(await resolve(fromWave), undefined);
  assert.equal(await resolve({ id: "4" }), undefined);
  allEvents = [requestEvent];
  truncated = true;
  assert.equal(await resolve(fromWave), undefined);
  assert.equal(await resolve({ id: "4" }), undefined);
});
const { matchRegressionAssertion, readRerunAssertion } = require("../dist/regression-assertion");
const { collectVerdiAssertionAnalysis } = require("../dist/regression-verdi-assertion");
const { parseVerdiAssertionOperations } = require("../dist/verdi-assertion-operations");
const { compareTransactions } = require("../dist/wave-transaction-compare");
const {
  triageVerificationRegression,
} = require("../dist/verification-regression");

test("nCompare reports errors that the simulator writes only to stdout", {
  skip: process.platform === "win32",
}, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncompare-diagnostics-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = path.join(directory, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "nCompare"), [
    "#!/bin/sh",
    "printf '%s\\n' 'Verdi (R)' '[ERROR] Could not checkout Verdi Elite (Verdi) license.'",
    "exit 1",
  ].join("\n"), { mode: 0o700 });
  await assert.rejects(withNativeNCompareReport([], directory, operation(), () => {
    assert.fail("Failed native runs do not produce a report.");
  }), /Could not checkout Verdi Elite \(Verdi\) license/);
});

test("nCompare reports retain native intervals, clocks and partial signal pairs", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-nce-report-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "compare.nce");
  await writeFile(filename, [
    '100 "rules.ncr" 0 1',
    '201 9 "The rule produced a warning"',
    "010 3 F F 1000 100 T T 0ns 0ns 5ns 1 5ns 20ns 2 2",
    '500 "reference waves.fsdb" "candidate.fsdb" 1p 1n 2 2 4',
    "510 11ns 6ns 2ns 3ns `/rtl/q[1:0]` `/gate/q[1:0]` 3 1 2 10 01",
    "511 16ns 11ns 0ns 0ns `/rtl/q[1:0]` `/gate/q[1:0]` 3 1 2",
    "531 9x1ns 2ns F `/gate/q[1:0]` 3 1 2",
    "533 12ns 3ns T `/rtl/enable` 3 1 2",
  ].join("\n"));
  const result = await readNCompareReport(filename, operation());
  assert.equal(result.complete, true);
  assert.equal(result.reference.path, path.join(directory, "reference waves.fsdb"));
  assert.deepEqual(result.pairs, [
    { reference: "rtl.q[1:0]", candidate: "gate.q[1:0]" },
    { reference: "rtl.enable", candidate: "" },
  ]);
  assert.deepEqual(result.differences.map(row => [
    row.nativeCode, row.referenceTick, row.candidateTick, row.candidateEndFsExclusive,
  ]), [[510, "11000", "6", "9000000"], [511, "16000", "11", "11000000"]]);
  assert.deepEqual(result.stabilityViolations, [{
    pair: 0, side: "candidate", window: 0, startFs: "9000000", endFs: "11000000", startTick: "9", kind: "hold",
  }]);
  assert.equal(result.conditionExhaustions[0].pair, 1);
  assert.equal(result.conditionExhaustions[0].startTick, "12000");
  assert.equal(result.nativeReport.messages[0].line, 9);
  assert.equal((await readNCompareReport(filename, operation(), 1)).truncated, true);
  await writeFile(filename, [
    '201 9 "Maximum of total errors reached."',
    '500 "reference waves.fsdb" "candidate.fsdb" 1p 1n 2 2 1',
    "510 11ns 6ns 2ns 3ns `/rtl/q` `/gate/q` 3 1 2 1 0",
  ].join("\n"));
  const nativeLimit = await readNCompareReport(filename, operation());
  assert.equal(nativeLimit.differences.length, 1);
  assert.equal(nativeLimit.truncated, true);
  assert.equal(nativeLimit.complete, false);
});

test("nCompare waveform pairs keep separate bounds, ticks and one-sided evidence", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-nce-waveform-pairs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "multi.nce");
  await writeFile(filename, [
    '100 "multi.ncr" 0 0',
    "010 3 F F 1000 100 F F 0ns 0ns 0ns 1 0ns 60ns 2 2",
    "010 6 F F 1000 100 F F 0ns 0ns 5ns 1 70ns 90ns 5 5",
    '500 "one/left.fsdb" "one/right.fsdb" 1p 1p 1 1 2',
    '510 11ns 11ns 2ns 2ns "/tb/q" "/tb/q" 3 1 2 1 0',
    '531 12ns 2ns F "/tb/q" 3 1 2',
    '500 "two/left.fsdb" "two/right.fsdb" 1n 1p 1 1 2',
    '510 80ns 75ns 2ns 2ns "/tb/q" "/tb/q" 6 4 5 0 1',
    '533 76ns 2ns F "/tb/q" 6 4 5',
  ].join("\n"));
  const reports = await readNCompareReports(filename, operation());
  assert.deepEqual(reports.map(item => item.pairs), [
    [{ reference: "tb.q", candidate: "tb.q" }], [{ reference: "tb.q", candidate: "tb.q" }],
  ]);
  assert.deepEqual(reports.map(item => [
    path.relative(directory, item.reference.path),
    item.firstDifference.referenceTick, item.firstDifference.candidateTick,
    item.range.startFs, item.range.endFs, item.alignment.candidateOffsetFs,
  ]), [
    [path.join("one", "left.fsdb"), "11000", "11000", "0", "60000000", "0"],
    [path.join("two", "left.fsdb"), "80", "75000", "70000000", "90000000", "5000000"],
  ]);
  assert.equal(reports[0].stabilityViolations[0].pair, 0);
  assert.deepEqual(reports[0].conditionExhaustions, []);
  assert.equal(reports[1].conditionExhaustions[0].pair, 0);
  assert.deepEqual(reports[1].stabilityViolations, []);
  await assert.rejects(readNCompareReport(filename, operation()), /Select a waveform pair/);
});

test("nCompare rules and reports keep punctuation inside escaped HDL names", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncompare-escaped-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const rule = path.join(directory, "compare.ncr");
  const report = path.join(directory, "compare.nce");
  const spelling = "/tb/\\dut.dot/slash /\\leaf.dot/slash ";
  const endpoint = "tb.\\dut.dot/slash .\\leaf.dot/slash ";
  await writeFile(rule, [
    "cmpSetDelimiter /",
    "cmpOpenFsdb ref.fsdb changed.fsdb",
    "cmpSetSignalPair {" + spelling + "} {" + spelling + "}",
    "cmpCompare",
  ].join("\n"));
  await writeFile(report, [
    '500 "ref.fsdb" "changed.fsdb" 1p 1p 1 1 1',
    '510 10ns 10ns 1ns 1ns "' + spelling + '" "' + spelling + '" 3 1 2 1 0',
  ].join("\n"));
  const pair = { reference: endpoint, candidate: endpoint };
  const compiled = await readNCompareRule(rule, operation());
  assert.deepEqual(compiled.pairs.map(({ reference, candidate }) => ({ reference, candidate })), [pair]);
  assert.deepEqual((await readNCompareReport(report, operation())).pairs, [pair]);
});

test("nCompare reopens waveforms with fresh pairs and time bounds while keeping comparison preferences", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncr-sections-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "multi.ncr");
  await writeFile(filename, [
    "cmpOpenFsdb one/ref.fsdb one/test.fsdb",
    "cmpSetScopePath tb",
    "cmpSetCmpOption -x T -time (1ns,10ns)",
    "cmpSetSignalPair q",
    "cmpCompare",
    "cmpSetSignalPair r",
    "cmpCompare",
    "cmpOpenFsdb two/ref.fsdb two/test.fsdb",
    "cmpSetSignalPair q",
    "cmpCompare",
  ].join("\n"));
  const { sections, commands } = await compileNCompareRules(filename, operation());
  assert.deepEqual(sections.map(section => section.comparisonCount), [2, 1]);
  assert.deepEqual(sections[0].rounds.map(({ project, comparisonCommand }) => [
    project.pairs[0].reference, project.timeWindows[0].endFs, commands[comparisonCommand].line,
  ]), [["tb.q", "10000000", 5], ["tb.r", "10000000", 7]]);
  assert.deepEqual(sections[0].project.groups.map(group => group.pairs[0].reference), ["tb.q", "tb.r"]);
  assert.deepEqual(sections[0].project.groups[0].timeWindows, [{ startFs: "1000000", endFs: "10000000" }]);
  assert.equal(sections[1].project.pairs[0].reference, "tb.q");
  assert.equal(sections[1].project.timeWindows, undefined);
  assert.equal(sections[1].project.ignoreX, false);
  assert.deepEqual(commands.filter(command => command.command === "cmpOpenFsdb").map(command => command.args[0]),
    [path.join(directory, "one/ref.fsdb"), path.join(directory, "two/ref.fsdb")]);
  assert.equal(sections[1].commands[sections[1].pairCommands[0].index].command, "cmpSetSignalPair");
  await assert.rejects(readNCompareRule(filename, operation()), /Choose a waveform pair/);
});

test("nCompare mixed-precision one-sided reports restore the affected waveform ticks", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-nce-mixed-precision-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "compare.nce");
  for (const [leftScale, rightScale, suffix, setup, hold, exhaust, candidateTick] of [
    ["1p", "10p", "ps", "300", "500", "200", "300"],
    ["10p", "1p", "x10ps", "3000", "5000", "2000", "3000"],
  ]) {
    await writeFile(filename, [
      '201 1 "The time unit of golden waveform file is different from the time unit of secondary waveform file."',
      "010 3 F F 1000 100 F F 0ns 0ns 0ns 1 2ns 9ns 2 2",
      `500 "left.fsdb" "right.fsdb" ${leftScale} ${rightScale} 4 4 5`,
      `530 ${setup}${suffix} ${exhaust}${suffix} F \`/tb/q\` 3 1 2`,
      `531 ${hold}${suffix} ${exhaust}${suffix} F \`/tb/q\` 3 1 2`,
      `532 ${setup}${suffix} ${exhaust}${suffix} F \`/tb/q\` 3 1 2`,
      `533 ${exhaust}${suffix} ${setup}${suffix} F \`/tb/q\` 3 1 2`,
      "531 5ns 2ns T \`/tb/r\` 3 1 2",
    ].join("\n"));
    const result = await readNCompareReport(filename, operation());
    assert.deepEqual(result.stabilityViolations.map(row => [row.kind, row.side, row.window, row.startFs, row.endFs, row.startTick]), [
      ["setup", "candidate", 0, "3000000", "5000000", candidateTick],
      ["hold", "candidate", 0, "5000000", "7000000", hold],
      ["cycle", "candidate", 0, "3000000", "5000000", candidateTick],
      ["hold", "reference", 0, "5000000", "7000000", leftScale === "1p" ? "5000" : "500"],
    ]);
    assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.window, row.startFs, row.endFs, row.startTick]),
      [["candidate", 0, "2000000", "5000000", exhaust]]);
  }
});

test("nCompare signed widths preserve report endpoints and fit both in the waveform", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-nce-negative-width-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "compare.nce");
  await writeFile(file, [
    "010 3 F F 1000 100 T T 0ns 0ns 0ns 1 0ns 60ns 2 2",
    '500 "reference.fsdb" "candidate.fsdb" 1n 1n 1 1 1',
    "510 41ns 41ns -12ns -12ns `/tb/q` `/tb/q` 3 1 2 0 1",
  ].join("\n"));
  const { firstDifference: row } = await readNCompareReport(file, operation());
  for (const [start, end, tick] of [
    [row.startFs, row.endFsExclusive, row.referenceTick],
    [row.candidateStartFs, row.candidateEndFsExclusive, row.candidateTick],
  ]) {
    assert.deepEqual([start, end, tick], ["41000000", "29000000", "41"]);
    const plot = comparisonPlotRange(BigInt(start), BigInt(end), 60000000n);
    assert.ok(plot.start < BigInt(end));
    assert.ok(plot.end > BigInt(start));
  }
  await writeFile(file, [
    '201 1 "The time unit of golden waveform file is different from the time unit of secondary waveform file."',
    "010 3 T F 1000 100 T T 0ns 0ns 500ps 2 0ns 15ns 18ns 25ns 2 2",
    '500 "reference.fsdb" "candidate.fsdb" 100p 1n 1 1 4',
    "510 190x100ps 19ns -170x100ps -17ns `/tb/q` `/tb/q` 3 1 2 0 1",
    "510 200x100ps 20ns 5x100ps 0ns `/tb/q` `/tb/q` 3 1 2 0 1",
    "533 4x100ps 10.5x100ps F `/tb/q` 3 1 2",
    "533 20x100ps -5.5x100ps F `/tb/q` 3 1 2",
  ].join("\n"));
  const mixed = await readNCompareReport(file, operation());
  assert.equal(mixed.complete, true);
  assert.deepEqual(mixed.differences.map(row => [
    row.window, row.startFs, row.endFsExclusive, row.referenceTick,
    row.candidateStartFs, row.candidateEndFsExclusive, row.candidateTick,
  ]), [
    [0, "19000000", "2000000", "190", "19000000", "2000000", "19"],
    [1, "20000000", "20500000", "200", "20000000", "20000000", "20"],
  ]);
  assert.deepEqual(mixed.conditionExhaustions.map(row => [
    row.window, row.side, row.startFs, row.endFs, row.startTick,
  ]), [
    [0, "candidate", "4000000", "14500000", "4"],
    [0, "candidate", "20000000", "14500000", "20"],
  ]);
});

const operation = () => new AbortController().signal;

async function checkAtomicAdapterCorrelation(t, directory, waveformFile) {
  const binary = process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend");
  const backend = new Backend(binary);
  t.after(() => backend.dispose());
  const signal = AbortSignal.timeout(20000);
  const meta = await backend.request("open", { path: path.resolve(directory, waveformFile) });
  const registry = await decoderRegistry([], directory);
  const scope = "rv32a_atomic_adapter_tb.wave_memory_bus.";
  const instance = {
    decoderId: "opentitan.tlul",
    engine: "builtin",
    bindings: { clk: scope + "clk", rst_n: scope + "rst_n", h2d: scope + "packed_h2d", d2h: scope + "packed_d2h" },
  };
  const scheduler = new DecoderScheduler(binary);
  const waveform = { start: BigInt(meta.start), end: BigInt(meta.end) + 1n };
  const decode = (start, end) => decodeWaveWindow({ backend, meta }, scheduler, registry, instance, start, end, signal);
  const read = transactionQuery => readVerificationEvents(path.resolve(directory, "memory_bus.fsdb"), {
    scale: meta.scale, kind: "transaction", backend: () => new Backend(binary), transactionQuery,
  }, signal);
  const { events, truncated } = await read();
  const { transactions } = await decode(String(waveform.start), String(waveform.end));
  assert.equal(truncated, false);
  assert.equal(events.length, 976);
  assert.equal(transactions.length, events.length);
  const fields = { source_id: "source", address: "address", "$start": "$accept" };
  const links = linkVerificationTransactions(events, transactions, fields, 0n, signal);
  const pairs = protocolNativeSelectionPairs(transactions, { events, links });
  assert.equal(pairs.length, events.length);
  const stalled = pairs.filter(({ transaction }) => transaction.fields.wait_cycles > 0);
  assert.equal(stalled.length, 2);
  const lookup = selection => resolveProtocolSelection(selection, waveform, fields, 0n, decode, read, signal);
  for (const { id, key, transaction } of stalled) {
    const event = events.find(candidate => candidate.nativeTransaction.id === id);
    assert.ok(BigInt(transaction.start) < BigInt(event.tick));
    assert.equal(transaction.points.find(point => point.label === "UL A · " + transaction.label).tick, event.tick);
    assert.equal(BigInt(transaction.end), BigInt(event.endTick) + 1n);
    assert.equal((await lookup({ id }))?.key, key);
    assert.equal((await lookup({ key, start: transaction.start, end: transaction.end }))?.id, id);
  }
}

const opentitanAtomicTlul = process.env.WAVE_TEST_OPENTITAN_ATOMIC_TLUL;
test("OpenTitan atomic adapter FSDB correlation uses the accepted TL-UL request tick", {
  skip: !opentitanAtomicTlul,
}, t => checkAtomicAdapterCorrelation(t, opentitanAtomicTlul, "memory_bus.vcd"));

const novaAtomicTlul = process.env.WAVE_TEST_NOVA_ATOMIC_TLUL;
test("Nova atomic adapter uses waveform and transaction data from the same FSDB", {
  skip: !novaAtomicTlul,
}, t => checkAtomicAdapterCorrelation(t, novaAtomicTlul, "memory_bus.fsdb"));

const vcsAxiOutstanding = process.env.WAVE_TEST_VCS_AXI_OUTSTANDING;
const vcsDenseAxi = process.env.WAVE_TEST_VCS_AXI_DENSE;
const vcsSameTick = process.env.WAVE_TEST_VCS_TRANSACTION_SAME_TICK;
test("unfinished transaction search keys select only open records", () => {
  assert.deepEqual(unfinishedTransactionIds([
    ["closed", ["integer", "0"]],
    ["open", ["integer", "1"]],
    ["finished", ["integer", "0"]],
    ["missing", null],
  ]), ["open"]);
});

test("transaction column layouts retain packed order and lossless radix choices", () => {
  const { formatTransactionAttribute, readTransactionColumnLayout } =
    require("../dist/wave-transaction-timeline");
  const layout = {
    version: 1,
    columns: [["transaction"], ["start"], ["end"], ["stream"], ["attribute:source_id", "attribute:address"]],
    radices: { "attribute:address": "Hex" },
  };
  assert.deepEqual(readTransactionColumnLayout(JSON.parse(JSON.stringify(layout))), layout);
  assert.throws(() => readTransactionColumnLayout({ ...layout, columns: [...layout.columns, ["attribute:address"]] }));
  assert.throws(() => readTransactionColumnLayout({ ...layout, radices: { "attribute:address": "Octal" } }));
  assert.equal(formatTransactionAttribute({ format: "binary", value: "100000000000000000000000000000000000000000000000000001" }, "Hex"),
    "0x20000000000001");
  assert.equal(formatTransactionAttribute({ format: "binary", value: "10xz" }, "Decimal"), "10xz");
  const { readVerdiTransactionColumns, visibleVerdiColumnGroups, writeVerdiTransactionColumns } =
    require("../dist/wave-verdi-transaction-columns");
  const native = readVerdiTransactionColumns("-file sample.fsdb\n-name $label -visible\n" +
    "-name class_name -id 256 -visible -packIdx 3\n-name serial -id 257 -visible -packIdx 3\n");
  const groups = visibleVerdiColumnGroups(native.entries);
  assert.deepEqual(groups, [["$label"], ["class_name", "serial"]]);
  const exported = writeVerdiTransactionColumns(native.recording, groups.flat(), new Set(groups.flat()),
    new Map([["class_name", "256"], ["serial", "257"]]), groups);
  assert.deepEqual(visibleVerdiColumnGroups(readVerdiTransactionColumns(exported).entries), groups);
});

test("transaction table sorting preserves exact ticks, wide attributes and ties", () => {
  const { sortTransactionRecords } = require("../dist/wave-transaction-timeline");
  const record = (id, tick, format, value) => ({
    id, tick, nativeTransaction: { attributes: [{ name: "serial", format, value }] },
  });
  const rows = [
    record("larger", "9007199254740993", "integer", "9007199254740993"),
    record("smaller", "9007199254740992", "binary", (9007199254740992n).toString(2)),
    record("missing", undefined, "unavailable", ""),
    record("equal", "9007199254740992", "integer", "9007199254740992"),
  ];
  const sort = (column, descending) =>
    sortTransactionRecords(rows, row => row, { column, descending }).map(row => row.id);
  for (const column of ["start", "attribute:serial"]) {
    assert.deepEqual(sort(column, false), ["smaller", "equal", "larger", "missing"]);
    assert.deepEqual(sort(column, true), ["larger", "smaller", "equal", "missing"]);
  }
});

test("native FSDB pages across the detail cap within one tick and preserves stream order", {
  skip: !vcsSameTick,
}, async t => {
  const binary = process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend");
  const backend = new Backend(binary);
  t.after(() => backend.dispose());
  const file = path.resolve(vcsSameTick, "same-tick.fsdb");
  const read = (query, limit = 200) => backend.request("fsdbTransactions", {
    path: file, limit,
    transactionQuery: { start: "5", end: "6", scaleFs: "1000000", ...query },
  });
  const density = await read({ overviewBins: 128 });
  assert.deepEqual(density.overview, [10051]);
  const first = await read({ offset: 0 });
  assert.equal(first.truncated, true);
  assert.equal(first.transactions.at(-1).label, "Packet 199");
  const next = await read({ offset: 200 });
  assert.equal(next.transactions[0].label, "Packet 200");
  const last = await read({ offset: 10000 });
  assert.equal(last.offset, 10000);
  assert.equal(last.truncated, false);
  assert.equal(last.transactions.length, 51);
  assert.equal(last.transactions[0].label, "Packet 10000");
  assert.deepEqual(last.transactions.slice(-2).map(({ id, label }) => [id, label]), [
    ["20098", "Packet 10049"], ["20100", "Side"],
  ]);
  const scoped = await read({ offset: 10049, stream: "$trans_root.tb.burst" });
  assert.deepEqual(scoped.transactions.map(tx => tx.label), ["Packet 10049"]);
  const keys = await backend.request("fsdbTransactions", {
    path: file, limit: 1, transactionQuery: { orderKey: "attribute:serial" },
  });
  assert.equal(keys.truncated, false);
  assert.deepEqual(keys.transactions, []);
  assert.equal(keys.orderKeys.length, 10051);
  assert.deepEqual(keys.orderKeys.at(-1), ["20100", null]);
  const [id, [, serial]] = keys.orderKeys.at(-2);
  assert.equal(id, "20098");
  assert.equal(BigInt("0b" + serial), 10049n);
});

test("native FSDB density counts every matching transaction with a detail limit of one", {
  skip: !vcsDenseAxi,
}, async t => {
  const binary = process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend");
  const backend = new Backend(binary);
  t.after(() => backend.dispose());
  const file = path.resolve(vcsDenseAxi, "axi.fsdb");
  const read = (start, end, overviewBins, stream) => backend.request("fsdbTransactions", {
    path: file,
    limit: 1,
    transactionQuery: { start, end, scaleFs: "1000000", overviewBins, stream },
  });
  const full = await read("0", "1172020", 128);
  assert.equal(full.overview.length, 128);
  assert.equal(full.overview.reduce((total, count) => total + count, 0), 12004);
  assert.equal(full.finalized, true);
  assert.equal(full.truncated, false);
  assert.deepEqual(full.transactions, []);
  const late = await read("72004", "72020", 4);
  assert.deepEqual(late.overview, [3, 1, 0, 0]);
  const scoped = await read("72005", "72006", 128, "$trans_root.tb.axi.writes");
  assert.deepEqual(scoped.overview, [1]);
});

test("VCS AXI cross-selection distinguishes same-ID reads and writes in both directions", {
  skip: !vcsAxiOutstanding,
}, async t => {
  const binary = process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend");
  const backend = new Backend(binary);
  t.after(() => backend.dispose());
  const meta = await backend.request("open", { path: path.resolve(vcsAxiOutstanding, "axi.vcd") });
  const registry = await decoderRegistry([], vcsAxiOutstanding);
  const decoderId = "amba.axi4";
  const manifest = registry.definitions.get(decoderId).manifest;
  const bindings = Object.fromEntries(manifest.inputs.filter(input => input.required !== false)
    .map(({ id }) => [id, "vcs_axi_outstanding_tb." + id]));
  const instance = { decoderId, engine: "builtin", bindings };
  const scheduler = new DecoderScheduler("");
  const waveform = { start: BigInt(meta.start), end: BigInt(meta.end) + 1n };
  const signal = AbortSignal.timeout(20000);
  const decode = (start, end) => decodeWaveWindow({ backend, meta }, scheduler,
    registry, instance, start, end, signal);
  const read = transactionQuery => readVerificationEvents(path.resolve(vcsAxiOutstanding, "axi.fsdb"), {
    scale: meta.scale, kind: "transaction", backend: () => new Backend(binary), transactionQuery,
  }, signal);
  const fields = { txn_id: "id", address: "address" };
  const lookup = (selection, extraFields) => resolveProtocolSelection(
    selection, waveform, { ...fields, ...extraFields }, 0n, decode, read, signal);
  const { events } = await read();
  assert.deepEqual(events.map(event => [event.nativeTransaction.label, event.attributes.txn_id, event.tick, event.endTick]), [
    ["Write", 1, "5", "11"], ["Read", 2, "7", "13"], ["Read", 1, "5", "15"], ["Read", 1, "9", "17"],
  ]);
  const readAtFive = { id: events[2].nativeTransaction.id };
  assert.equal(await lookup(readAtFive, { "$label": "$kind" }), undefined);
  assert.equal(await lookup(readAtFive, { "$start": "$start" }), undefined);
  for (const event of events) {
    const selectors = { "$label": "$kind", "$start": "$start" };
    const id = event.nativeTransaction.id;
    const pair = await lookup({ id }, selectors);
    assert.ok(pair, "Missing pair for FSDB " + id);
    const { key, transaction } = pair;
    assert.equal(transaction.start, event.tick);
    assert.equal(BigInt(transaction.end), BigInt(event.endTick) + 1n);
    assert.equal(transaction.kind, event.nativeTransaction.label);
    assert.equal(transaction.fields.response, event.attributes.txn_id === 2 ? "SLVERR" : "OKAY");
    assert.equal((await lookup({ key, start: transaction.start, end: transaction.end }, selectors))?.id, id);
  }
});
const pairs = [{ reference: "top.input", candidate: "top.output" }];
const large = 9_007_199_254_740_993n;

test("nCompare combined triggers keep their source and settings through project reload", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncompare-gated-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const rule = path.join(directory, "gated.ncr");
  const project = path.join(directory, "gated.waveproj");
  await writeFile(rule, [
    "cmpOpenFsdb ref.fsdb candidate.fsdb",
    'cmpSetCmpTrigger GOLDEN -when {"tb.enable"} -clock tb.clk -trigger F -setup 2ns -hold 1ns',
    'cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 3ns -width 2ns -when G: {"tb.enable"}',
    "cmpSetSignalPair tb.q",
    "cmpCompare",
  ].join("\n"));
  const imported = await readNCompareRule(rule, operation());
  await saveComparisonProject(project, imported);
  const restored = await readComparisonProject(project);
  assert.equal(restored.ncompareRule, rule);
  assert.equal(restored.trigger.reference.edge, "falling");
  assert.equal(restored.trigger.reference.setupFs, "2000000");
  assert.equal(restored.trigger.candidate.periodFs, "10000000");
  assert.equal(restored.condition.candidate.source, "reference");
});

test("VCD projects replay shared and independent zero-period conditions", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncompare-zero-condition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = "$timescale 1ns $end\n$scope module tb $end\n" +
    "$var wire 1 ! clk $end\n$var wire 1 # data $end\n$var wire 1 % stamp $end\n" +
    "$var wire 1 & pulse $end\n$var wire 2 ( seq [1:0] $end\n$var wire 1 ) aperture_signal $end\n" +
    "$upscope $end\n$enddefinitions $end\n";
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header +
      "#0\n0!\n1#\n0%\n0&\nb00 (\n0)\n#2\n1!\n#3\n0!\n#7\nb01 (\nb11 (\nb00 (\n#8\n1!\nb01 (\nb11 (\nb00 (\n#9\n0!\n#12\n1!\n#13\n0!\n#26\n1%\n"),
    writeFile(path.join(directory, "candidate.vcd"), header +
      "#0\n0!\n0#\n0%\n0&\nb00 (\n0)\n#5\n1!\n#6\n0!\n1)\n#7\n0)\nb01 (\nb10 (\nb00 (\n#8\n1!\n1&\n0&\nb01 (\nb10 (\nb00 (\n#9\n0!\n#10\n1%\n"),
  ]);
  const rule = path.join(directory, "shared.ncr");
  const project = path.join(directory, "shared.waveproj");
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }),
    () => {},
  );
  const rules = [
    "cmpOpenFsdb reference.vcd candidate.vcd",
    "cmpSetCmpOption -time (1ns,9ns) -glitch F",
    "cmpSetCmpTrigger GOLDEN -cycle 0ns -delay 0ns -width 0ns",
    'cmpSetCmpTrigger GOLDEN -when {"tb.clk"}',
    "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 0ns",
  ];
  const compare = async (names, conditionSource = "reference") => {
    await writeFile(rule, [...rules, ...names.map(name => "cmpSetSignalPair tb." + name), "cmpCompare"].join("\n"));
    const imported = await readNCompareRule(rule);
    await saveComparisonProject(project, imported);
    assert.equal((await readComparisonProject(project)).condition.candidate.source, conditionSource ?? undefined);
    return runner.fromTool(directory, { project }, operation());
  };
  const compared = await compare(["data", "clk", "stamp"]);
  const rows = result => result.differences.map(row => [
    result.pairs[row.pair].reference, row.startFs, row.endFsExclusive, row.candidateStartFs,
  ]);
  assert.equal(compared.complete, true);
  assert.deepEqual(rows(compared), [
    ["tb.clk", "2000000", "1000000", "3000000"],
    ["tb.data", "2000000", "3000000", "3000000"],
    ["tb.clk", "8000000", "1000000", "7000000"],
    ["tb.data", "8000000", "9000000", "7000000"],
  ]);
  const reordered = await compare(["stamp", "clk", "data"]);
  assert.equal(reordered.complete, true);
  assert.deepEqual(rows(reordered), [
    ["tb.data", "2000000", "1000000", "3000000"],
    ["tb.clk", "2000000", "1000000", "3000000"],
  ]);
  assert.deepEqual(reordered.conditionExhaustions.map(row => [
    reordered.pairs[row.pair].reference, row.startFs, row.endFs,
  ]).sort(), [["tb.clk", "8000000", "9000000"], ["tb.data", "2000000", "9000000"]]);
  const trace = await runner.traceInput(project, { difference: 1 }, operation());
  assert.deepEqual(rows(trace.result), rows(reordered));

  rules[1] = "cmpSetCmpOption -time (6ns,8ns) -glitch T";
  const orderedPoint = await compare(["pulse", "data"]);
  assert.equal(orderedPoint.complete, true);
  assert.deepEqual(rows(orderedPoint), [["tb.data", "8000000", "6000000", "8000000"]]);
  rules[1] = "cmpSetCmpOption -time (4ns,9ns) -glitch T";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 0ns -width 0ns";
  const lateOrderedPoint = await compare(["stamp", "data"]);
  assert.equal(lateOrderedPoint.complete, true);
  assert.deepEqual(rows(lateOrderedPoint), [["tb.data", "8000000", "4000000", "4000000"]]);
  assert.deepEqual(lateOrderedPoint.conditionExhaustions.map(row => [
    lateOrderedPoint.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]), [["tb.data", "reference", "8000000", "9000000"]]);

  rules[3] = 'cmpSetCmpTrigger GOLDEN -when S: {"tb.clk"}';
  const inheritedOrderedPoint = await compare(["stamp", "data"], "candidate");
  assert.equal(inheritedOrderedPoint.complete, true);
  assert.deepEqual(rows(inheritedOrderedPoint), [
    ["tb.data", "5000000", "4000000", "4000000"],
    ["tb.data", "8000000", "4000000", "8000000"],
  ]);
  assert.deepEqual(inheritedOrderedPoint.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (0ns,10ns) -glitch T";
  const retainedBeforeOpening = await compare(["stamp", "clk", "data"], "candidate");
  assert.equal(retainedBeforeOpening.complete, true);
  assert.deepEqual(rows(retainedBeforeOpening), [
    ["tb.data", "5000000", "0", "0"],
    ["tb.data", "8000000", "0", "4000000"],
  ]);
  assert.deepEqual(retainedBeforeOpening.conditionExhaustions.map(row => [
    retainedBeforeOpening.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]), [["tb.data", "reference", "8000000", "10000000"]]);

  rules[1] = "cmpSetCmpOption -time (0ns,8ns) -glitch T";
  const shiftedOpening = await compare(["stamp -shift 1ns", "data -shift 1ns"], "candidate");
  assert.equal(shiftedOpening.complete, true);
  assert.deepEqual(rows(shiftedOpening), [["tb.data", "6000000", "1000000", "0"]]);
  assert.deepEqual(shiftedOpening.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]), [
    ["reference", "6000000", "8000000"],
  ]);

  rules[1] = "cmpSetCmpOption -time (4ns,9ns) -glitch T";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when G: {"tb.clk"}';
  rules.push('cmpSetCmpTrigger SECONDARY -when G: {"tb.clk"}');
  const declaredPoint = await compare(["stamp", "data", "pulse"]);
  assert.equal((await readComparisonProject(project)).condition.declaredOnBoth, true);
  assert.equal(declaredPoint.complete, true);
  assert.deepEqual(rows(declaredPoint).sort(), [
    ["tb.data", "8000000", "4000000", "8000000"],
    ["tb.pulse", "8000000", "4000000", "8000000"],
  ]);
  assert.equal(declaredPoint.differences.find(row => declaredPoint.pairs[row.pair].reference === "tb.pulse").candidateValue, "1");
  assert.deepEqual(declaredPoint.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (2ns,9ns) -glitch T";
  const declaredOpening = await compare(["stamp", "data"]);
  assert.equal(declaredOpening.complete, true);
  assert.deepEqual(rows(declaredOpening), []);
  assert.deepEqual(declaredOpening.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]).sort(), [
    ["candidate", "2000000", "9000000"], ["candidate", "8000000", "9000000"],
  ]);
  rules.pop();

  rules[1] = "cmpSetCmpOption -time (6ns,10ns) -glitch T";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when S: {"tb.clk"}';
  const shiftedClose = await compare(["stamp -shift 1ns", "clk -shift 1ns", "data -shift 1ns"], "candidate");
  assert.equal(shiftedClose.complete, true);
  assert.deepEqual(rows(shiftedClose).filter(row => row[0] === "tb.data"), [
    ["tb.data", "6000000", "6000000", "5000000"],
    ["tb.data", "9000000", "6000000", "9000000"],
  ]);
  assert.deepEqual(shiftedClose.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (2ns,13ns) -glitch T";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when {"tb.clk"}';
  const extendingReference = await compare(["stamp", "clk", "data"]);
  assert.equal(extendingReference.complete, true);
  assert.deepEqual(rows(extendingReference).filter(row => row[0] === "tb.data"), [
    ["tb.data", "2000000", "2000000", "2000000"],
    ["tb.data", "8000000", "2000000", "6000000"],
    ["tb.data", "12000000", "2000000", "10000000"],
  ]);
  assert.deepEqual(extendingReference.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (2ns,13ns) -glitch T";
  rules[2] = "cmpSetCmpTrigger GOLDEN -cycle 4ns -delay 2ns -width 0ns";
  rules[3] = 'cmpSetCmpTrigger SECONDARY -when {"tb.clk"}';
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 0ns -delay 0ns -width 0ns";
  const candidateTail = await compare(["data", "clk", "stamp"], "candidate");
  assert.equal(candidateTail.complete, true);
  assert.deepEqual(candidateTail.conditionExhaustions.map(row => [
    candidateTail.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]), [["tb.data", "candidate", "8000000", "13000000"]]);

  rules[1] = "cmpSetCmpOption -time (1ns,9ns) -glitch F";
  rules[2] = "cmpSetCmpTrigger GOLDEN -cycle 0ns -delay 0ns -width 0ns";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 0ns";

  rules[3] = 'cmpSetCmpTrigger GOLDEN -when {"tb.data"}';
  const unbroken = await compare(["data", "clk", "stamp"]);
  assert.deepEqual(unbroken.conditionExhaustions.map(row => [
    unbroken.pairs[row.pair].reference, row.startFs, row.endFs,
  ]), [["tb.data", "0", "9000000"]]);

  rules[3] = "cmpSetCmpTrigger GOLDEN -when {1}";
  const invalid = await compare(["data"]);
  assert.deepEqual(invalid.ruleDiagnostics, [
    { code: "101", line: 4, text: "No signals in logical expression: 1." },
  ]);

  rules[1] = "cmpSetCmpOption -time (3ns,7ns) -glitch F";
  rules[3] = 'cmpSetCmpTrigger SECONDARY -when {"tb.clk"}';
  const periodicGate = await compare(["data -shift -1ns", "clk -shift -1ns", "stamp -shift -1ns"], "candidate");
  assert.equal(periodicGate.complete, true);
  assert.deepEqual(rows(periodicGate), [["tb.data", "3000000", "7000000", "5000000"]]);
  assert.equal(periodicGate.differences[0].candidateTick, "6");
  assert.equal(periodicGate.differences[0].candidateSampleFs, "6000000");
  assert.deepEqual(periodicGate.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (1ns,9ns) -glitch F";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when {"tb.clk"}';
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 0ns -delay 0ns -width 0ns";
  const shared = await compare(["data", "clk", "stamp"]);
  assert.deepEqual(rows(shared), [["tb.data", "2000000", "3000000", "1000000"]]);
  assert.deepEqual(shared.stabilityViolations.map(row => [row.side, row.changeFs]), [["candidate", "5000000"]]);
  assert.deepEqual(shared.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    [["candidate", "1000000", "9000000"], ["candidate", "1000000", "9000000"]]);

  rules[1] = "cmpSetCmpOption -time (5ns,8ns) -glitch F";
  rules.push('cmpSetCmpTrigger SECONDARY -when {"tb.clk"}');
  const independent = await compare(["data", "clk", "stamp"], null);
  assert.equal(independent.complete, true);
  assert.deepEqual(rows(independent), [["tb.data", "8000000", "8000000", "8000000"]]);
  assert.deepEqual(independent.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["reference", "8000000", "8000000"]));
  const openSide = async side => {
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: path.join(directory, side + ".vcd") }) };
  };
  const [reference, candidate] = await Promise.all([openSide("reference"), openSide("candidate")]);
  const ranking = await rankUpstreamWaveforms({ reference, candidate }, independent.pairs,
    comparisonSettingsFor(independent, 0).options, 5000000n, 8000000n, operation(),
    new Set([independent.pairs[0]]));
  assert.equal(ranking.measure, "pairedSamples");
  assert.deepEqual(ranking.candidates.map(row => [row.pair.reference, row.total, row.mismatch]),
    [["tb.data", "1", "1"]]);
  assert.equal(ranking.candidates[0].exhausted[0].side, "reference");
  const beforeSample = await rankUpstreamWaveforms({ reference, candidate }, independent.pairs,
    comparisonSettingsFor(independent, 0).options, 5000000n, 8000000n, operation(),
    new Set([independent.pairs[0]]), 7999999n);
  assert.deepEqual(beforeSample.candidates, []);
  assert.equal(beforeSample.unranked[0].issues[0].reason, "noComparableSamples");

  rules[5] = 'cmpSetCmpTrigger SECONDARY -when {!"tb.clk"}';
  rules[1] = "cmpSetCmpOption -time (1ns,9ns) -glitch F";
  const terminal = await compare(["data", "clk", "stamp"], null);
  assert.deepEqual(rows(terminal), [
    ["tb.clk", "2000000", "1000000", "2000000"],
    ["tb.data", "2000000", "8000000", "2000000"],
  ]);
  assert.deepEqual(terminal.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["reference", "8000000", "9000000"]));
  rules[1] = "cmpSetCmpOption -time (7ns,9ns) -glitch F";
  const exhaustedTerminal = await compare(["data", "clk", "stamp"], null);
  assert.deepEqual(rows(exhaustedTerminal), []);
  assert.deepEqual(exhaustedTerminal.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["reference", "8000000", "9000000"]));

  rules[1] = "cmpSetCmpOption -time (1ns,9ns) -glitch F";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 0ns";
  rules[5] = 'cmpSetCmpTrigger SECONDARY -when {"tb.clk"}';
  const independentMixed = await compare(["data -shift 1ns", "clk -shift 1ns", "stamp -shift 1ns"], null);
  assert.equal(independentMixed.complete, true);
  assert.deepEqual(rows(independentMixed), [["tb.data", "7000000", "9000000", "6000000"]]);
  assert.deepEqual(independentMixed.conditionExhaustions.map(row => [
    independentMixed.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]).sort(), [
    ["tb.clk", "candidate", "5000000", "8000000"],
    ["tb.data", "candidate", "8000000", "8000000"],
    ["tb.stamp", "candidate", "5000000", "8000000"],
  ]);
  const noEligibleCycle = await compare(["data", "clk", "stamp"], null);
  assert.deepEqual(rows(noEligibleCycle), []);
  assert.deepEqual(noEligibleCycle.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["candidate", "8000000", "9000000"]));

  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 1ns";
  rules[5] = 'cmpSetCmpTrigger SECONDARY -when {#1ns "tb.clk"}';
  const mixedWithWidth = await compare(["data -shift 1ns", "clk -shift 1ns", "stamp -shift 1ns"], null);
  assert.equal(mixedWithWidth.complete, true);
  assert.deepEqual(rows(mixedWithWidth), [["tb.data", "7000000", "8000000", "6000000"]]);
  assert.equal(mixedWithWidth.differences[0].candidateEndFsExclusive, "7000000");
  assert.deepEqual(mixedWithWidth.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["candidate", "6000000", "8000000"]));

  rules[5] = 'cmpSetCmpTrigger SECONDARY -when {"tb.clk"}';
  const terminalCycle = await compare(["data", "clk", "stamp"], null);
  assert.equal(terminalCycle.complete, true);
  assert.deepEqual(rows(terminalCycle), [["tb.data", "8000000", "8000000", "8000000"]]);
  assert.deepEqual(terminalCycle.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    Array.from({ length: 3 }, () => ["candidate", "8000000", "9000000"]));

  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 2ns";
  const stable = await compare(["data", "stamp", "pulse", "clk"], null);
  assert.deepEqual(rows(stable), [
    ["tb.clk", "5000000", "1000000", "5000000"],
    ["tb.data", "5000000", "9000000", "5000000"],
  ]);
  rules[1] = rules[1].replace("-glitch F", "-glitch T");
  const ordered = await compare(["data", "stamp", "pulse", "clk"], null);
  assert.equal(ordered.complete, true);
  assert.equal(ordered.digitalSampling, "ordered");
  assert.deepEqual(rows(ordered), [...rows(stable), ["tb.pulse", "8000000", "1000000", "8000000"]]);
  assert.deepEqual(ordered.differences[2].changeOrders, { reference: 0, candidate: 1 });
  assert.deepEqual(ordered.differences[2].orderedChanges, { reference: [], candidate: ["1", "0"] });
  assert.deepEqual(ordered.conditionExhaustions, stable.conditionExhaustions);

  const intermediate = await compare(["seq", "stamp", "pulse", "clk", "data"], null);
  const secondChange = intermediate.differences.find(row => intermediate.pairs[row.pair].reference === "tb.seq");
  assert.ok(secondChange);
  assert.deepEqual([secondChange.startFs, secondChange.endFsExclusive, secondChange.referenceValue, secondChange.candidateValue],
    ["8000000", "8000000", "11", "10"]);
  assert.deepEqual(secondChange.changeOrders, { reference: 2, candidate: 2 });

  const shiftedPairs = ["seq", "stamp", "pulse", "clk", "data"].map(name => name + " -shift 1ns");
  const shiftedOrdered = await compare(shiftedPairs, null);
  assert.deepEqual(rows(shiftedOrdered).filter(([name]) => ["tb.data", "tb.seq", "tb.pulse"].includes(name)), [
    ["tb.data", "7000000", "1000000", "6000000"],
    ["tb.seq", "7000000", "9000000", "6000000"],
    ["tb.pulse", "9000000", "1000000", "8000000"],
  ]);
  rules[1] = rules[1].replace("-glitch T", "-glitch F");
  const shiftedStable = await compare(shiftedPairs, null);
  assert.deepEqual(rows(shiftedStable).filter(([name]) => name === "tb.data"), [
    ["tb.data", "7000000", "1000000", "6000000"],
  ]);

  rules[1] = "cmpSetCmpOption -time (5ns,9ns) -glitch F";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when S: {!"tb.stamp"}';
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 0ns -width 3ns";
  rules[5] = 'cmpSetCmpTrigger SECONDARY -when S: {!"tb.stamp"}';
  const continuous = await compare(["aperture_signal", "data"], "candidate");
  assert.equal(continuous.complete, true);
  assert.deepEqual(rows(continuous), [["tb.aperture_signal", "6000000", "7000000", "6000000"]]);
  assert.deepEqual(continuous.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    [["reference", "0", "9000000"], ["reference", "5000000", "9000000"]]);
  const continuousReordered = await compare(["data", "aperture_signal"], "candidate");
  assert.deepEqual(rows(continuousReordered), [["tb.data", "5000000", "9000000", "5000000"]]);
  rules[1] = "cmpSetCmpOption -time (7ns,9ns) -glitch T";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 0ns -width 2ns";
  const apertureGlitch = await compare(["pulse", "data"], "candidate");
  assert.deepEqual(rows(apertureGlitch), [["tb.pulse", "8000000", "8000000", "8000000"]]);
  assert.deepEqual(apertureGlitch.differences[0].changeOrders, { reference: 0, candidate: 1 });

  rules[1] = "cmpSetCmpOption -time (5ns,9ns) -glitch T";
  rules[3] = 'cmpSetCmpTrigger GOLDEN -when S: {"tb.clk"}';
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 1ns -width 3ns";
  rules[5] = 'cmpSetCmpTrigger SECONDARY -when S: {"tb.clk"}';
  const changingShared = await compare(["aperture_signal", "pulse", "clk", "data"], "candidate");
  assert.equal(changingShared.complete, true);
  assert.deepEqual(rows(changingShared), [
    ["tb.data", "6000000", "5000000", "6000000"],
    ["tb.pulse", "8000000", "5000000", "8000000"],
  ]);
  assert.deepEqual(changingShared.differences[1].changeOrders, { reference: 0, candidate: 1 });
  assert.deepEqual(changingShared.conditionExhaustions, []);

  rules[1] = "cmpSetCmpOption -time (4ns,9ns) -glitch T";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 0ns -width 2ns";
  const clockFirst = await compare(["clk", "aperture_signal", "data", "pulse"], "candidate");
  assert.deepEqual(rows(clockFirst), [
    ["tb.data", "5000000", "4000000", "5000000"],
    ["tb.clk", "5000000", "6000000", "5000000"],
  ]);
  assert.deepEqual(clockFirst.conditionExhaustions.map(row => [
    clockFirst.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]).sort(), [
    ["tb.aperture_signal", "reference", "5000000", "9000000"],
    ["tb.clk", "reference", "8000000", "9000000"],
    ["tb.data", "reference", "5000000", "9000000"],
    ["tb.pulse", "reference", "5000000", "9000000"],
  ]);

  rules[1] = "cmpSetCmpOption -time (6ns,8ns) -glitch F";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 2ns";
  const sharedExhausted = await compare(["clk -shift 1ns", "data -shift 1ns"], "candidate");
  assert.deepEqual(rows(sharedExhausted), []);
  assert.deepEqual(sharedExhausted.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    [["candidate", "5000000", "7000000"], ["candidate", "5000000", "7000000"]]);

  rules[1] = "cmpSetCmpOption -time (7ns,9ns) -glitch T";
  rules[4] = "cmpSetCmpTrigger SECONDARY -cycle 0ns -delay 0ns -width 0ns";
  const declaredOnBoth = await compare(["stamp", "pulse", "clk", "data"], "candidate");
  assert.equal((await readComparisonProject(project)).condition.declaredOnBoth, true);
  assert.deepEqual(rows(declaredOnBoth), [
    ["tb.data", "8000000", "7000000", "8000000"],
    ["tb.pulse", "8000000", "7000000", "8000000"],
  ]);
  assert.deepEqual(declaredOnBoth.differences[1].changeOrders, { reference: 0, candidate: 1 });
  assert.deepEqual(declaredOnBoth.conditionExhaustions, []);

  rules[3] = 'cmpSetCmpTrigger GOLDEN -when {"tb.clk"}';
  rules[5] = 'cmpSetCmpTrigger SECONDARY -when {"tb.clk"}';
  const independentOrdered = await compare(["stamp", "pulse", "clk", "data"], null);
  assert.deepEqual(rows(independentOrdered), rows(declaredOnBoth));
  assert.deepEqual(independentOrdered.differences[1].changeOrders, { reference: 0, candidate: 1 });
  assert.equal((await readComparisonProject(project)).condition.declaredOnBoth, undefined);
  rules[1] = "cmpSetCmpOption -time (1ns,9ns) -glitch T";
  const pulseFirst = await compare(["pulse", "stamp", "clk", "data"], null);
  assert.deepEqual(rows(pulseFirst).find(([name]) => name === "tb.pulse"), ["tb.pulse", "8000000", "8000000", "8000000"]);

  rules[3] = 'cmpSetCmpTrigger SECONDARY -when G: {"tb.clk"}';
  rules.pop();
  const inherited = await compare(["stamp", "pulse", "clk", "data"], "reference");
  const restoredCondition = (await readComparisonProject(project)).condition;
  assert.equal(restoredCondition.declaredOn, "candidate");
  assert.equal(restoredCondition.declaredOnBoth, undefined);
  assert.equal(inherited.complete, true);
  assert.deepEqual(rows(inherited), [["tb.data", "1000000", "9000000", "2000000"]]);
  assert.equal(inherited.differences[0].candidateEndFsExclusive, "1000000");
  assert.deepEqual(inherited.conditionExhaustions.map(row => [
    inherited.pairs[row.pair].reference, row.side, row.startFs, row.endFs,
  ]).sort(), [["tb.clk", "reference", "1000000", "9000000"], ["tb.data", "reference", "1000000", "9000000"]]);
  assert.deepEqual(inherited.stabilityViolations.map(row => [
    inherited.pairs[row.pair].reference, row.kind, row.side, row.changeFs,
  ]), [["tb.clk", "cycle", "reference", "2000000"]]);

  rules[1] = "cmpSetCmpOption -time (7ns,9ns) -glitch T";
  const gatedPulse = await compare(["aperture_signal -shift 2.5ns", "data -shift 2.5ns"], "reference");
  assert.deepEqual(gatedPulse.stabilityViolations.map(row => [
    gatedPulse.pairs[row.pair].candidate, row.side, row.startFs, row.endFs, row.changeFs,
  ]), [["tb.aperture_signal", "candidate", "4500000", "6500000", "6000000"]]);
});

test("Mixed-period gate declarations retain their source and separate sample times", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ncompare-periodic-gate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = "$timescale 1ns $end\n$scope module tb $end\n" +
    "$var wire 1 ! gate $end\n$var wire 1 # stable $end\n$var wire 1 % unstable $end\n" +
    "$var wire 1 & quiet $end\n$var wire 1 ) aperture $end\n" +
    "$var wire 1 * periodic_pulse $end\n$var wire 1 + gate_pulse $end\n$var wire 1 ? gate_change $end\n" +
    "$upscope $end\n$enddefinitions $end\n#0\n0!\n0#\n0%\n0&\n0)\n0*\n0+\n0?\n";
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header + "#3\n1!\n#4\n1?\n#5\n0!\n1%\n#6\n1!\n1+\n0+\n#8\n0!\n"),
    writeFile(path.join(directory, "candidate.vcd"), header + "#1\n1#\n1%\n#3\n1*\n0*\n#4\n1)\n#8\n"),
  ]);
  const rule = path.join(directory, "compare.ncr");
  const project = path.join(directory, "saved.waveproj");
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }),
    () => {},
  );
  const compare = async (zero, periodic, source, delay = 1, width = 1,
    pairs = ["stable", "unstable", "quiet"], gateOwner = periodic, ordered = false) => {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd",
      `cmpSetCmpOption -time (0ns,8ns) -glitch ${ordered ? "T" : "F"}`,
      `cmpSetCmpTrigger ${zero} -cycle 0ns -delay 0ns -width 0ns`,
      `cmpSetCmpTrigger ${gateOwner} -when ${source}: {"tb.gate"}`,
      `cmpSetCmpTrigger ${periodic} -cycle 3ns -delay ${delay}ns -width ${width}ns`,
      ...pairs.map(name => "cmpSetSignalPair tb." + name),
      "cmpCompare",
    ].join("\n"));
    await saveComparisonProject(project, await readNCompareRule(rule));
    return runner.fromTool(directory, { project }, operation());
  };
  const remote = await compare("GOLDEN", "SECONDARY", "G");
  const { condition } = await readComparisonProject(project);
  assert.equal(condition.declaredOn, "candidate");
  assert.equal(condition.candidate.source, "reference");
  const names = (result, rows) => rows.map(row => [result.pairs[row.pair].reference, row.side]);
  assert.equal(remote.complete, true);
  assert.deepEqual(remote.differences.map(row => [remote.pairs[row.pair].reference,
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceSampleFs, row.candidateSampleFs, row.referenceValue, row.candidateValue]), [
    ["tb.stable", "0", "8000000", "3000000", "4000000", "0", "4000000", "0", "1"],
  ]);
  assert.deepEqual(names(remote, remote.stabilityViolations), [["tb.unstable", "reference"]]);
  assert.deepEqual(names(remote, remote.conditionExhaustions), [["tb.stable", "reference"], ["tb.unstable", "reference"]]);
  const local = await compare("SECONDARY", "GOLDEN", "G");
  assert.deepEqual(local.differences, []);
  assert.deepEqual(names(local, local.stabilityViolations), [["tb.stable", "candidate"], ["tb.unstable", "candidate"]]);
  assert.deepEqual(names(local, local.conditionExhaustions), [["tb.stable", "candidate"], ["tb.unstable", "candidate"]]);
  const closed = await compare("GOLDEN", "SECONDARY", "S");
  assert.deepEqual(closed.differences, []);
  assert.deepEqual(closed.stabilityViolations, []);
  assert.deepEqual(names(closed, closed.conditionExhaustions),
    [["tb.stable", "candidate"], ["tb.unstable", "candidate"], ["tb.quiet", "candidate"]]);
  const changesDuringAperture = await compare("GOLDEN", "SECONDARY", "G", 0, 2, ["aperture"]);
  assert.deepEqual(changesDuringAperture.differences, []);
  assert.deepEqual(changesDuringAperture.stabilityViolations.map(row =>
    [row.side, row.startFs, row.endFs, row.changeFs]), [["candidate", "3000000", "5000000", "4000000"]]);

  for (const pairs of [["stable", "quiet"], ["quiet", "stable"]]) {
    const gated = await compare("GOLDEN", "SECONDARY", "G", 0, 1, pairs, "GOLDEN");
    const [difference] = gated.differences;
    const [exhaustion] = gated.conditionExhaustions;
    assert.equal(gated.complete, true);
    assert.equal(gated.differences.length, 1);
    assert.equal(gated.pairs[difference.pair].reference, "tb.stable");
    assert.deepEqual([difference.startFs, difference.endFsExclusive, difference.candidateStartFs,
      difference.candidateEndFsExclusive, difference.referenceSampleFs, difference.candidateSampleFs],
      ["6000000", pairs[0] === "stable" ? "8000000" : "0", "3000000", "4000000", "6000000", "3000000"]);
    assert.equal(gated.conditionExhaustions.length, 1);
    assert.deepEqual([exhaustion.pair, exhaustion.side, exhaustion.startFs, exhaustion.endFs],
      [difference.pair, "reference", "6000000", "8000000"]);
  }
  const openingPulse = await compare("GOLDEN", "SECONDARY", "G", 0, 1, ["periodic_pulse"], "GOLDEN", true);
  assert.deepEqual(openingPulse.differences, []);
  assert.deepEqual(openingPulse.stabilityViolations, []);
  assert.deepEqual(openingPulse.conditionExhaustions, []);
  const gatePulse = await compare("GOLDEN", "SECONDARY", "G", 0, 1, ["gate_pulse"], "GOLDEN", true);
  assert.deepEqual(gatePulse.differences, []);
  assert.deepEqual(gatePulse.stabilityViolations.map(row =>
    [row.side, row.startFs, row.endFs, row.changeFs]), [["reference", "0", "8000000", "6000000"]]);
  assert.deepEqual(gatePulse.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    [["reference", "6000000", "8000000"]]);
  const gateChange = await compare("GOLDEN", "SECONDARY", "G", 0, 1, ["gate_change", "stable"], "GOLDEN");
  assert.deepEqual(gateChange.stabilityViolations.map(row =>
    [row.side, row.startFs, row.endFs, row.changeFs]), [["reference", "0", "8000000", "4000000"]]);
  assert.deepEqual(names(gateChange, gateChange.conditionExhaustions),
    [["tb.stable", "reference"], ["tb.gate_change", "reference"]]);
});

test("native divergence orders upstream evidence by aligned sample time", async () => {
  const ns = value => String(value * 1000000);
  const names = ["output", "a", "b", "fallback", "late"].map(name => "tb." + name);
  const pairs = names.map(name => ({ reference: name, candidate: name }));
  const difference = (pair, anchor, reference, candidate) => ({
    pair, nativeCode: 510, startFs: ns(anchor), endFsExclusive: ns(anchor + 1),
    candidateStartFs: ns(anchor - 1), candidateEndFsExclusive: ns(anchor),
    referenceTick: String(reference ?? anchor), candidateTick: String(candidate ?? anchor - 1),
    referenceSampleFs: reference === undefined ? undefined : ns(reference),
    candidateSampleFs: candidate === undefined ? undefined : ns(candidate),
    referenceValue: "0", candidateValue: "1",
  });
  const seed = difference(0, 8, 9, 9);
  const rows = [difference(1, 1, 4, 7), difference(1, 2, 4, 6), difference(2, 3, 4, 5),
    difference(3, 8), difference(4, 4, 4, 10)];
  const recording = { start: "0", scale: "1ns" };
  const sources = { reference: { meta: recording }, candidate: { meta: recording } };
  const trace = async (side, { tick }) => {
    assert.equal(tick, "9");
    const nodes = [{ signal: 0, tick }];
    const waveformBindings = { "0:": names[0] };
    for (const row of rows) {
      const signal = nodes.length;
      nodes.push({ signal, tick: row[side === "reference" ? "referenceTick" : "candidateTick"],
        value: side === "reference" ? "0" : "1" });
      waveformBindings[signal + ":"] = names[row.pair];
    }
    return { context: { waveformBindings, temporalTrace: { nodes, coverage: { status: "resolvedWithinWindow" },
      edges: nodes.slice(1).map(({ signal }) => ({ source: signal, target: 0, kind: "data" })) } } };
  };
  const result = { pairs, range: { startFs: "0", endFs: ns(15) }, options: {}, digitalSampling: "stable",
    alignment: { mode: "time", candidateOffsetFs: ns(1) }, complete: true, issues: [], mappingIssues: [],
    conditionExhaustions: [], differences: [seed], nativeReport: { pairTriggers: [[{ condition: true, cycle: true }]] } };
  const compareNativeFanIn = async requested => ({ ...result,
    differences: rows.filter(row => row.pair !== 3 || includeFallback).map(row => ({ ...row,
      pair: requested.findIndex(pair => pair.reference === names[row.pair]),
    })) });
  let includeFallback = true;
  const partial = await traceComparisonDivergence({ ...result, compareNativeFanIn }, sources, trace, operation());
  assert.deepEqual(partial.upstream.map(row => [row.pair.reference, row.difference.startFs, row.comparisonTimeFs]),
    [["tb.b", ns(3), ns(6)], ["tb.a", ns(2), ns(7)], ["tb.fallback", ns(8), ns(8)]]);
  assert.equal(partial.earliestUpstream.pair.reference, "tb.b");
  assert.equal(partial.scope.endFs, ns(10));
  assert.equal(partial.scope.unverifiedUpstreamSamples, 1);
  assert.equal(partial.upstream[2].sampleSource, "reportAnchor");
  assert.equal(partial.complete, false);
  includeFallback = false;
  const verified = await traceComparisonDivergence({ ...result, compareNativeFanIn }, sources, trace, operation());
  assert.equal(verified.complete, true);
});

test("ordered nCompare reports recover only uniquely recorded changes", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-nce-ordered-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = "$timescale 1ns $end\n$scope module tb $end\n" +
    "$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n";
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header + "#20\n"),
    writeFile(path.join(directory, "candidate.vcd"), header + "#5\n1!\n0!\n#10\n1!\n0!\n1!\n0!\n#20\n"),
  ]);
  const report = [
    '100 "rules.ncr" 0 0',
    "010 3 T F 1000 100 T T 0ns 0ns 0ns 1 0ns 20ns 2 2",
    '500 "reference.vcd" "candidate.vcd" 1n 1n 1 1 3',
    "510 5ns 5ns 0ns 0ns `/tb/q` `/tb/q` 3 1 2 0 1",
    "510 10ns 10ns 0ns 0ns `/tb/q` `/tb/q` 3 1 2 0 1",
    "510 15ns 15ns 0ns 0ns `/tb/q` `/tb/q` 3 1 2 0 1",
  ].join("\n");
  const filename = path.join(directory, "compare.nce");
  await writeFile(filename, report);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }),
    () => {},
  );
  const result = await runner.fromTool(directory, { project: "compare.nce" }, operation());
  assert.deepEqual(result.differences.map(row => row.changeOrders), [
    { reference: 0, candidate: 1 }, { reference: 0 }, { reference: 0 },
  ]);
  assert.deepEqual(result.differences.map(row => row.nativeChangeEvidence.candidate), [
    { status: "matched", order: 1 }, { status: "ambiguous", orders: [1, 3] }, { status: "valueNotRecorded" },
  ]);
  const rule = [
    "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -x T -z T -glitch T",
    "cmpSetSignalPair tb.q", "cmpCompare",
  ].join("\n");
  await writeFile(path.join(directory, "rules.ncr"), rule);
  const nativeTrace = await runner.traceInput(filename, { difference: 1 }, operation());
  assert.equal(nativeTrace.result.differences[1].nativeCode, 510);
  assert.deepEqual(nativeTrace.result.differences[1].nativeChangeEvidence.candidate, { status: "ambiguous", orders: [1, 3] });
  assert.equal(nativeTrace.result.nativeReport.resolvedRule, path.join(directory, "rules.ncr"));
  const selected = [];
  const recording = { start: "0", scale: "1ns" };
  const sources = { reference: { meta: recording }, candidate: { meta: recording } };
  const trace = async (side, args) => {
    selected.push([side, args.tick, args.changeOrder]);
    return {};
  };
  const divergence = await traceComparisonDivergence(nativeTrace.result, sources, trace, operation(), {
    difference: 1, candidateChangeOrder: 3,
  });
  assert.deepEqual(divergence.seed.difference.changeOrders, { reference: 0, candidate: 3 });
  assert.deepEqual(selected, [["reference", "9", undefined], ["candidate", "10", 3]]);
  assert.deepEqual(nativeTrace.result.differences[1].changeOrders, { reference: 0 });
  await assert.rejects(traceComparisonDivergence(nativeTrace.result, sources, trace, operation(), {
    difference: 1, candidateChangeOrder: 2,
  }), /recorded change order.*candidate/);
  await writeFile(path.join(directory, "other.ncr"), rule.replace("reference.vcd candidate.vcd", "reference.vcd reference.vcd"));
  await assert.rejects(runner.traceInput(filename, { rule: "other.ncr" }, operation()), /candidate waveform differs/);
  await writeFile(path.join(directory, "other.ncr"), rule.replace("-glitch T", "-glitch T -time (1ns,19ns)"));
  await assert.rejects(runner.traceInput(filename, { rule: "other.ncr" }, operation()), /does not reproduce/);
  await writeFile(filename, report.replace("candidate.vcd", "missing.vcd"));
  const offline = await runner.fromTool(directory, { project: "compare.nce", limit: 1 }, operation());
  assert.equal(offline.firstDifference.referenceValue, "0");
  assert.deepEqual(offline.firstDifference.changeOrders, { reference: 0 });
  assert.equal(offline.firstDifference.nativeChangeEvidence.candidate.status, "unavailable");
});

test("packed trace keeps each FSDB fragment's order during coincident changes", async () => {
  const record = (id, index) => ({
    id, scope: "tb.dut", name: "data[" + index + "][0:1]", width: 2, supported: true,
  });
  const samples = {
    low: { events: [["0", "00"], ["1", "01"], ["1", "00"]], truncated: false },
    high: { events: [["0", "00"], ["1", "10"]], truncated: false },
  };
  const evidence = await readTraceObservations(
    { request: async () => samples },
    { start: "0", end: "2", scale: "1ns", supportsOrderedHistory: true },
    new Map(), "2", "0", undefined, undefined, operation(), undefined,
    new Map([[0, {
      name: "tb.dut.data", width: 4, dimensions: [[1, 0], [0, 1]],
      pieces: [{ offset: 0, signal: record("low", 0) }, { offset: 2, signal: record("high", 1) }],
    }]]),
  );
  assert.deepEqual(evidence.observations[0].history.filter(event => event.tick === "1"),
    [{ tick: "1", value: undefined }, { tick: "1", value: "1000", unorderedMembers: true }]);
  for (const fragment of evidence.packedFragments.get(0))
    assert.ok(fragment.history.every(event => !event.unorderedMembers));
  assert.deepEqual(evidence.packedFragments.get(0).map(({ range, history }) => [
    range, history.filter(event => event.tick === "1").map(event => event.value),
  ]), [[[1, 0], ["01", "00"]], [[3, 2], ["10"]]]);
});

const vcsGlitchDirectory = process.env.WAVE_TEST_VCS_ORDERED_FSDB_COMPARE;
const vcsGlitchOnlyDirectory = process.env.WAVE_TEST_VCS_GLITCH_ONLY_FSDB_COMPARE;
const independentGlitchBinary = process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY;
for (const { directory, sequence } of [
  { directory: vcsGlitchDirectory, sequence: true },
  { directory: vcsGlitchOnlyDirectory, sequence: false },
]) for (const reader of ["Verdi SDK", "independent"]) {
  test(
    `VCS FSDB comparison with the ${reader} reader preserves glitches at window boundaries (${sequence ? "with sequence" : "glitch only"})`,
    {
      skip: !directory || (reader === "independent" && !independentGlitchBinary),
    },
    async (t) => {
      const independent = reader === "independent";
      const binary = independent ? independentGlitchBinary :
        process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
        path.resolve(__dirname, "../bin/wave-backend");
      const open = async (name) => {
        const backend = new Backend(binary, {
          useVerdiLibraries: !independent,
          args: independent ? ["--independent"] : [],
        });
        t.after(() => backend.dispose());
        const filename = path.join(directory, name);
        return {
          backend,
          meta: await backend.request("open", { path: filename }),
        };
      };
      const [reference, candidate] = await Promise.all([
        open("native-steady.fsdb"),
        open("native-glitch.fsdb"),
      ]);
      const options = {
        pairs: [{ reference: "tb.q", candidate: "tb.q" }],
        startFs: "5000000",
        endFs: "5000000",
      };
      const ordered = await compareWaveforms(
        reference,
        candidate,
        options,
        operation(),
      );
      assert.equal(ordered.complete, true);
      assert.equal(ordered.digitalSampling, "ordered");
      assert.deepEqual(ordered.firstDifference.orderedChanges, {
        reference: [],
        candidate: ["1", "0"],
      });
      assert.equal(Boolean(candidate.meta.supportsEventSequence), sequence);
      if (independent) {
        const id = candidate.meta.signals.find((signal) => signal.name === "q").id;
        const request = {
          signals: [id], start: "5", end: "5", preserveSameTick: true, includeEventSequence: true,
        };
        const { [id]: full } = await candidate.backend.request("query", { ...request, limit: 3 });
        assert.deepEqual(full, {
          events: [["0", "0"], ["5", "1"], ["5", "0"]],
          ...(sequence ? { eventSequence: [2, 2, 4] } : {}),
          truncated: false,
        });
        const { [id]: clipped } = await candidate.backend.request("query", { ...request, limit: 2 });
        assert.deepEqual(clipped, {
          events: full.events.slice(0, 2),
          ...(sequence ? { eventSequence: full.eventSequence.slice(0, 2) } : {}),
          truncated: true,
        });
      }
      const stable = await compareWaveforms(
        reference,
        candidate,
        { ...options, digitalSampling: "stable" },
        operation(),
      );
      assert.equal(stable.complete, true);
      assert.equal(stable.digitalSampling, "stable");
      assert.equal(stable.firstDifference, null);
    },
  );
}

test("typed name patterns preserve numbered captures and evaluate index expressions", () => {
  const variables = parseNameCaptures({
    I: { type: "integer", length: 3 },
    H: { type: "hierarchy", length: 2 },
    S: { type: "string", length: 2, exclude: "_", excludeDigits: true, allowEmpty: true },
  });
  const map = compileNamePattern(
    "%H.lane[%d].tag%I_%S%c%%",
    "%1H.bank[%((7-%1d)*3+%1I/2%4)].%1c%1S_%1I%%",
    variables,
  );
  assert.equal(map("top.unit.lane[2].tag007_abq%"), "top.unit.bank[18].qab_007%");
  assert.equal(map("top.unit.lane[2].tag007_q%"), "top.unit.bank[18].q_007%");
  assert.equal(map("top.unit.lane[2].tag7_abq%"), undefined);
  assert.equal(map("top.unit.lane[2].tag007_a2q%"), undefined);
  assert.equal(map("top.lane[2].tag007_abq%"), undefined);
  assert.equal(compileNamePattern("m%spp%s", "h%1stt%2s")("mapping"), "hatting");
  assert.equal(compileNamePattern("lane_%s_END", "bank_%1s", {}, true)("Lane_MiXeD_End"), "bank_MiXeD");
  assert.equal(compileNamePattern("lane%d", "bank%(%1d/0)")("lane2"), undefined);
  assert.throws(() => compileNamePattern("lane%d", "bank%2d"), /unavailable capture/);
  assert.throws(() => compileNamePattern("lane%s", "bank%(%1s+1)"), /Invalid operand/);
  assert.throws(() => parseNameCaptures({ d: { type: "char" } }), /Invalid comparison name variable/);
  assert.throws(() => parseComparisonOptions({
    pairRules: [{ referenceScope: "a", candidateScope: "b", nameMaps: [{ candidatePattern: "q" }] }],
  }), /reference and candidate name patterns/);
});

test("case-insensitive scope rules preserve actual names and report folded collisions", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-case-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, scope, signals) => {
    const filename = path.join(directory, name + ".vcd");
    const variables = signals.map(([signal], index) => `$var wire 1 ${index} ${signal} $end`);
    const values = signals.map(([, value], index) => value + index);
    await writeFile(filename, [
      "$timescale 1ns $end", `$scope module ${scope} $end`, ...variables,
      "$upscope $end", "$enddefinitions $end", "#0", ...values, "#10",
    ].join("\n") + "\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate, duplicate] = await Promise.all([
    open("ref", "RTL", [["Lane01", "1"], ["ready", "1"]]),
    open("cand", "Netlist", [["BANK_01", "0"], ["READY", "1"]]),
    open("duplicate", "Netlist", [["BANK_01", "0"], ["bank_01", "1"], ["READY", "1"]]),
  ]);
  const pattern = { referencePattern: "lane%d", candidatePattern: "Bank_%1d", noCase: true };
  const rule = { referenceScope: "rtl", candidateScope: "netlist", recursive: false, noCase: true, nameMaps: [pattern] };
  const compare = (right, changes = {}) => compareWaveforms(
    reference, right, parseComparisonOptions({ pairRules: [{ ...rule, ...changes }] }), operation(),
  );
  const caseSensitive = await compare(candidate, { noCase: false, referenceScope: "RTL", candidateScope: "Netlist", nameMaps: [] });
  assert.equal(caseSensitive.pairs.length, 0);
  const fallback = await compare(candidate, { nameMaps: [{ ...pattern, noCase: false }] });
  assert.deepEqual(fallback.pairs, [{ reference: "RTL.ready", candidate: "Netlist.READY" }]);
  const local = await compare(candidate, { noCase: false, referenceScope: "RTL", candidateScope: "Netlist" });
  assert.deepEqual(local.pairs, [{ reference: "RTL.Lane01", candidate: "Netlist.BANK_01" }]);
  const unique = await compare(candidate);
  assert.equal(unique.complete, true);
  assert.equal(unique.pairs[unique.firstDifference.pair].candidate, "Netlist.BANK_01");
  const ambiguous = await compare(duplicate);
  assert.equal(ambiguous.complete, false);
  assert.deepEqual(ambiguous.mappingIssues, [
    { rule: 0, side: "candidate", signal: "Netlist.Bank_01", reason: "ambiguousSignal" },
  ]);
  const exact = await compare(duplicate, { nameMaps: [{ ...pattern, candidatePattern: "bank_%1d" }] });
  assert.equal(exact.pairs.find(pair => pair.reference === "RTL.Lane01").candidate, "Netlist.bank_01");
});

test("nCompare signal patterns map multidimensional leaves through a saved project", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-array-pattern-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const writeWave = async (filename, names, changed) => {
    await writeFile(path.join(directory, filename), [
      "$timescale 1ns $end", "$scope module tb $end",
      ...names.map((name, index) => `$var wire 4 ${index} ${name} [3:0] $end`),
      "$upscope $end", "$enddefinitions $end", "#0",
      ...names.map((_, index) => `b0000 ${index}`),
      "#2", ...names.map((_, index) => `b${changed && (index === 1 || index === 5) ? "0101" : "0100"} ${index}`), "#5", "",
    ].join("\n"));
  };
  const [left, right] = ["left.vcd", "right.vcd"];
  await Promise.all([
    writeWave(left, ["source[-1][0]", "source[-1][1]", "source[0][1]", "unrelated", "shared[1]", "shared[0]"], false),
    writeWave(right, ["target[5][1]", "target[5][0]", "target[4][0]", "unrelated", "shared[1]", "shared[0]"], true),
  ]);
  const rule = path.join(directory, "array.ncr");
  await writeFile(rule, [
    `cmpOpenFsdb ${left} ${right}`, "cmpSetCmpOption -time (0ns,5ns) -glitch F",
    "cmpSetSignalPair {tb.source[-%d][%d]} {tb.target[%(4+%1d)][%(1-%2d)]}",
    "cmpSetSignalPair {tb.source[%d][%d]} {tb.target[%(4-%1d)][%(1-%2d)]}",
    "cmpCompare", "",
  ].join("\n"));
  const saved = path.join(directory, "array.waveproj");
  await saveComparisonProject(saved, await readNCompareRule(rule));
  const project = await readComparisonProject(saved);
  const read = async filename => {
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate] = await Promise.all([read(project.reference), read(project.candidate)]);
  const result = await compareWaveforms(reference, candidate, project, operation());
  assert.equal(result.complete, true);
  assert.equal(result.pairs.length, 3);
  assert.equal(result.differences.length, 1);
  const row = result.firstDifference;
  assert.deepEqual(result.pairs[row.pair], { reference: "tb.source[-1][1]", candidate: "tb.target[5][0]" });
  assert.deepEqual([row.startFs, row.referenceValue, row.candidateValue], ["2000000", "0100", "0101"]);

  await writeFile(rule, [
    `cmpOpenFsdb ${left} ${right}`, "cmpSetCmpOption -time (0ns,5ns) -glitch F",
    "cmpSetSignalPair {tb.source[-1][0:1]} {tb.target[5][1:0]}", "cmpCompare", "",
  ].join("\n"));
  const aggregate = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(aggregate.complete, true);
  assert.equal(aggregate.differences.length, 1);
  assert.deepEqual(aggregate.pairs, [{ reference: "tb.source[-1][0:1]", candidate: "tb.target[5][1:0]" }]);
  const difference = aggregate.firstDifference;
  assert.deepEqual([difference.startFs, difference.endFsExclusive, difference.referenceValue, difference.candidateValue],
    ["2000000", "5000000", "01000100", "01000101"]);

  await writeFile(rule, [
    `cmpOpenFsdb ${left} ${right}`, "cmpSetCmpOption -time (0ns,5ns) -glitch F",
    "cmpSetSignalPair {tb.sha%s[%d:%d]} {tb.sha%1s[%1d:%2d]}", "cmpCompare", "",
  ].join("\n"));
  const wildcard = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(wildcard.complete, true);
  assert.deepEqual(wildcard.pairs, [{ reference: "tb.shared[1:0]", candidate: "tb.shared[1:0]" }]);
  assert.deepEqual([wildcard.firstDifference.referenceValue, wildcard.firstDifference.candidateValue],
    ["01000100", "01000101"]);
});

test("nCompare orders array members by their own same-tick changes", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-array-glitch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const writeWave = async (name, changes, delayedEnable = false, skipFirstEnable = false) => {
    const filename = path.join(directory, name);
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var reg 1 a pulse[1] $end", "$var reg 1 b pulse[0] $end",
      "$var reg 1 c matched[1] $end", "$var reg 1 d matched[0] $end",
      "$var reg 1 e enable $end",
      "$var reg 1 f clk $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0a", "0b", "0c", "0d", "0e", "0f",
      ...(skipFirstEnable ? ["#5"] : delayedEnable ? ["#5", "1e"] : ["#4", "1e", "#5"]),
      "1f", ...changes, "#7", "0e", "0f",
      ...(delayedEnable ? ["#10", "1e"] : ["#9", "1e", "#10"]), "1f", ...changes, "#12", "0e", "0f", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate, delayed, lateOnly] = await Promise.all([
    writeWave("left.vcd", ["1c", "0c", "1d", "0d"]),
    writeWave("right.vcd", ["1a", "0a", "1b", "0b", "1d", "0d", "1c", "0c"]),
    writeWave("delayed.vcd", ["1a", "0a", "1b", "0b", "1d", "0d", "1c", "0c"], true),
    writeWave("late-only.vcd", ["1a", "0a", "1b", "0b"], true, true),
  ]);
  const rule = path.join(directory, "array-glitch.ncr");
  for (const { glitch, trigger, differenceCount, stabilityCount } of [
    { glitch: "T", differenceCount: 1, stabilityCount: 0 },
    { glitch: "F", differenceCount: 0, stabilityCount: 0 },
    { glitch: "T", trigger: 'cmpSetCmpTrigger -when {"tb.enable"}', differenceCount: 1, stabilityCount: 0 },
    { glitch: "T", trigger: 'cmpSetCmpTrigger -clock tb.clk -setup 1ns -hold 2ns\ncmpSetCmpTrigger -when {"tb.enable"}',
      differenceCount: 1, stabilityCount: 0 },
    { glitch: "T", trigger: 'cmpSetCmpTrigger -clock tb.clk -setup 1ns -hold 0ns\ncmpSetCmpTrigger -when {"tb.enable"}',
      differenceCount: 0, stabilityCount: 0 },
    { glitch: "T", trigger: "cmpSetCmpTrigger -cycle 3ns -delay 2ns -width 0ns", differenceCount: 0, stabilityCount: 0 },
    { glitch: "F", trigger: "cmpSetCmpTrigger -cycle 3ns -delay 1ns -width 2ns", differenceCount: 0, stabilityCount: 3 },
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd right.vcd",
      `cmpSetCmpOption -time (0ns,9ns) -glitch ${glitch}`,
      ...(trigger ? [trigger] : []),
      "cmpSetSignalPair tb.pulse", "cmpSetSignalPair tb.matched", "cmpCompare", "",
    ].join("\n"));
    const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
    assert.equal(result.complete, true);
    assert.equal(result.pairs.length, 2);
    assert.equal(result.differences.length, differenceCount);
    assert.equal(result.stabilityViolations.length, stabilityCount);
    if (differenceCount) {
      const row = result.firstDifference;
      assert.equal(result.pairs[row.pair].reference, "tb.pulse[1:0]");
      assert.deepEqual([row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue],
        ["5000000", "5000000", "00", "11"]);
    }
    for (const row of result.stabilityViolations)
      assert.deepEqual([row.kind, row.startFs, row.endFs, row.changeFs],
        ["cycle", "4000000", "6000000", "5000000"]);
  }
  await writeFile(rule, [
    "cmpOpenFsdb left.vcd right.vcd",
    "cmpSetCmpOption -time (0ns,12ns) -glitch T",
    'cmpSetCmpTrigger -clock tb.clk -setup 1ns -hold 2ns',
    'cmpSetCmpTrigger -when {"tb.enable"}',
    "cmpSetSignalPair tb.pulse", "cmpCompare", "",
  ].join("\n"));
  const repeated = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(repeated.complete, true);
  assert.deepEqual(repeated.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
    [["5000000", "5000000", "00", "11"], ["10000000", "10000000", "00", "11"]]);
  for (const glitch of ["T", "F"]) {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd delayed.vcd",
      `cmpSetCmpOption -time (0ns,9ns) -glitch ${glitch}`,
      "cmpSetCmpTrigger -clock tb.clk -setup 1ns -hold 2ns",
      'cmpSetCmpTrigger -when {"tb.enable"}',
      "cmpSetSignalPair tb.pulse", "cmpSetSignalPair tb.matched", "cmpCompare", "",
    ].join("\n"));
    const result = await compareWaveforms(reference, delayed, await readNCompareRule(rule), operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
      glitch === "T" ? [["5000000", "5000000", "00", "11"]] : []);
  }
  const independent = async (pair, other = delayed, end = 8) => {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd delayed.vcd",
      `cmpSetCmpOption -time (0ns,${end}ns) -glitch T`,
      'cmpSetCmpTrigger -when {"tb.enable"}',
      `cmpSetSignalPair tb.${pair}`, "cmpCompare", "",
    ].join("\n"));
    return compareWaveforms(reference, other, await readNCompareRule(rule), operation());
  };
  const openingPulse = await independent("pulse");
  assert.equal(openingPulse.complete, true);
  assert.deepEqual(openingPulse.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
    [["5000000", "5000000", "00", "11"]]);
  const simultaneousChanges = await independent("matched");
  assert.equal(simultaneousChanges.complete, true);
  assert.deepEqual(simultaneousChanges.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.changeOrders]),
  [["5000000", "5000000", "00", "11", { reference: 2, candidate: 1 }]]);
  const reopened = await independent("matched", delayed, 12);
  assert.equal(reopened.complete, true);
  assert.deepEqual(reopened.differences.map(row => [row.startFs, row.referenceValue, row.candidateValue]),
    [["5000000", "00", "11"], ["10000000", "00", "11"]]);
  const exhausted = await independent("pulse", lateOnly, 12);
  assert.equal(exhausted.complete, true);
  assert.deepEqual(exhausted.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
    [["10000000", "12000000", "00", "11"]]);
  assert.deepEqual(exhausted.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "10"]]);
});

test("nCompare retains signed widths and first opening values for disjoint conditions", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-disjoint-condition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const readWave = async (name, changes) => {
    const file = path.join(directory, name);
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 a early $end", "$var wire 1 b late $end", "$var wire 1 n never $end",
      "$var wire 1 x earlier_windows $end", "$var wire 1 y later_windows $end",
      "$var wire 1 q data $end", "$upscope $end", "$enddefinitions $end",
      "#0", "0a", "0b", "0n", "0q", "0x", "0y", "#2", "1a", "1x",
      "#3", "0x", "#4", "0a", "#5", "1y", "#6", "0y", "#7", "1x", "#8", "0x",
      "#9", "1b", "1y", ...changes, "#10", "0y", "#13", "0b", "#14", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  };
  const [reference, candidate] = await Promise.all([
    readWave("left.vcd", []), readWave("right.vcd", ["1q", "0q"]),
  ]);
  const rule = path.join(directory, "when.ncr");
  for (const [gate, glitch] of [["late", "T"], ["late", "F"], ["never", "T"]]) {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd right.vcd",
      `cmpSetCmpOption -time (1ns,14ns) -glitch ${glitch}`,
      'cmpSetCmpTrigger GOLDEN -when {"tb.early"}',
      `cmpSetCmpTrigger SECONDARY -when {"tb.${gate}"}`,
      "cmpSetSignalPair tb.data", "cmpCompare", "",
    ].join("\n"));
    const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
      gate === "late" && glitch === "T" ? [["9000000", "4000000", "0", "1"]] : []);
    assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startTick, row.endFs]),
      gate === "never" ? [["candidate", "1", "14000000"]] : []);
  }
  await writeFile(rule, [
    "cmpOpenFsdb left.vcd right.vcd", "cmpSetCmpOption -time (1ns,14ns) -glitch T",
    'cmpSetCmpTrigger GOLDEN -when {"tb.earlier_windows"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.later_windows"}',
    "cmpSetSignalPair tb.data", "cmpCompare", "",
  ].join("\n"));
  const repeated = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(repeated.complete, true);
  assert.deepEqual(repeated.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
    [["9000000", "8000000", "0", "1"]]);
});

test("nCompare carries held mismatches across overlapping and disjoint condition windows", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-mixed-condition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const readWave = async (name, candidate) => {
    const file = path.join(directory, name);
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 a first $end", "$var wire 1 b second $end",
      "$var wire 1 q held $end", "$var wire 1 r pulse $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0a", "0b", candidate ? "1q" : "0q", "0r",
      "#2", "1a", "#3", "1b", ...(candidate ? ["1r", "0r"] : []), "#4", "0a", "#5", "0b",
      "#8", "1a", "#10", "0a", "#12", "1b", ...(candidate ? ["1r", "0r"] : []), "#14", "0b", "#15", "",
      "#17", "1a", "1b", ...(candidate ? ["1r", "0r"] : []), "#19", "0a", "0b", "#22", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  };
  const [reference, candidate] = await Promise.all([readWave("left.vcd", false), readWave("right.vcd", true)]);
  const rule = path.join(directory, "when.ncr");
  await writeFile(rule, [
    "cmpOpenFsdb left.vcd right.vcd", "cmpSetCmpOption -time (0ns,15ns) -glitch T",
    'cmpSetCmpTrigger GOLDEN -when {"tb.first"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.second"}',
    "cmpSetSignalPair tb.held", "cmpSetSignalPair tb.pulse", "cmpCompare", "",
  ].join("\n"));
  const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.differences.map(row =>
    [result.pairs[row.pair].reference, row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue]),
  [
    ["tb.held", "3000000", "10000000", "0", "1"],
    ["tb.pulse", "3000000", "3000000", "0", "1"],
    ["tb.pulse", "12000000", "10000000", "0", "1"],
  ]);
  const commands = await readFile(rule, "utf8");
  await writeFile(rule, commands.replace("(0ns,15ns)", "(0ns,22ns)"));
  const threeWindows = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(threeWindows.complete, true);
  assert.deepEqual(threeWindows.differences.map(row =>
    [threeWindows.pairs[row.pair].reference, row.startFs, row.endFsExclusive]),
  [
    ["tb.held", "3000000", "10000000"],
    ["tb.pulse", "3000000", "3000000"],
    ["tb.pulse", "12000000", "17000000"],
    ["tb.held", "17000000", "19000000"],
  ]);
});

test("nCompare consumes consecutive disjoint windows per signal before an overlap", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-disjoint-then-overlap-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const readWave = async (name, candidate) => {
    const file = path.join(directory, name);
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 a early $end", "$var wire 1 b late $end",
      "$var wire 1 h held $end", "$var wire 1 r rise $end", "$var wire 1 p pulse $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0a", "0b", candidate ? "1h" : "0h", "0r", "0p",
      "#2", "1a", "#4", "0a", "#5", "1b", "#6", ...(candidate ? ["1r"] : []), "#7", "0b",
      "#8", "1a", "#10", "0a", "#11", "1b", "#13", "0b",
      "#16", "1a", "#17", "1b", ...(candidate ? ["1p", "0p"] : []),
      "#18", "0a", ...(candidate ? ["1p", "0p"] : []), "#19", "0b",
      "#20", "1a", "#22", "0a",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  };
  const [reference, candidate] = await Promise.all([readWave("left.vcd", false), readWave("right.vcd", true)]);
  const rule = path.join(directory, "when.ncr");
  await writeFile(rule, [
    "cmpOpenFsdb left.vcd right.vcd", "cmpSetCmpOption -time (0ns,22ns) -glitch T",
    'cmpSetCmpTrigger GOLDEN -when {"tb.early"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.late"}',
    "cmpSetSignalPair tb.held", "cmpSetSignalPair tb.rise", "cmpSetSignalPair tb.pulse", "cmpCompare", "",
  ].join("\n"));
  const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.differences.map(row =>
    [result.pairs[row.pair].reference, row.startFs, row.endFsExclusive]),
  [
    ["tb.held", "5000000", "10000000"],
    ["tb.rise", "11000000", "19000000"],
    ["tb.held", "17000000", "19000000"],
    ["tb.pulse", "17000000", "17000000"],
  ]);
  assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startTick, row.endFs]),
    Array(3).fill(["candidate", "17", "22000000"]));
});

test("nCompare samples clock pulses in tick order and reports exhausted clocks", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-clock-pulses-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const readWave = async (name, data, lastRise) => {
    const file = path.join(directory, name);
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var reg 1 c clk $end", "$var reg 1 x four_state $end", "$var reg 1 q data $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0c", "0x", data,
      "#2", "1c", "1x", "#3", "0c", "0x",
      "#4", "1c", "0c", "xx", "1x",
      "#5", "1c", "0c", "1c", "0c", ...(lastRise ? ["1c"] : []), "xx", "0x",
      "#6", "0c", "1c", "1x", "xx",
      "#7", "0c", "0x", "#8", "1c", "1x", "#9", "0c", "0x", "#10", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  };
  const [reference, candidate, shortClock] = await Promise.all([
    readWave("left.vcd", "0q", true), readWave("right.vcd", "1q", true),
    readWave("short.vcd", "1q", false),
  ]);
  const rule = path.join(directory, "clock.ncr");
  const compare = async (clock, edge, glitch, other = candidate) => {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd right.vcd",
      `cmpSetCmpOption -time (0ns,10ns) -glitch ${glitch}`,
      `cmpSetCmpTrigger -clock tb.${clock} -trigger ${edge} -setup 0ns -hold 0ns`,
      "cmpSetSignalPair tb.data", "cmpCompare", "",
    ].join("\n"));
    return compareWaveforms(reference, other, await readNCompareRule(rule), operation());
  };
  const ordered = await compare("clk", "B", "T");
  assert.deepEqual(ordered.differences.map(row => row.referenceTick),
    ["2", "3", "4", "4", "5", "5", "5", "5", "5", "6", "6", "7", "8", "9"]);
  const stable = await compare("clk", "F", "F");
  assert.deepEqual(stable.differences.map(row => row.referenceTick), ["3", "4", "7", "9"]);
  const fourState = await compare("four_state", "B", "T");
  assert.deepEqual(fourState.differences.map(row => row.referenceTick), ["2", "3", "4", "5", "6", "7", "8", "9"]);
  const exhausted = await compare("clk", "R", "T", shortClock);
  assert.deepEqual(exhausted.differences.map(row => [row.referenceTick, row.candidateTick]),
    [["2", "2"], ["4", "4"], ["5", "5"], ["5", "5"], ["5", "6"], ["6", "8"]]);
  assert.deepEqual(exhausted.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "8"]]);
});

test("nCompare clock defaults retain reference ticks and check array glitches at the sample", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-clock-defaults-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const readWave = async (filename, scale, tick, changes) => {
    const file = path.join(directory, filename);
    await writeFile(file, [
      `$timescale ${scale} $end`, "$scope module tb $end",
      "$var reg 1 c clk $end", "$var reg 1 a pulse[1] $end",
      "$var reg 1 b pulse[0] $end", "$var reg 1 q data $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0c", "0a", "0b", "0q",
      `#${tick}`, "1c", ...changes, `#${2 * tick}`, "0c", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  };
  const [reference, candidate] = await Promise.all([
    readWave("golden.vcd", "1ps", 100, []),
    readWave("secondary.vcd", "10ps", 10, ["1a", "0a", "1b", "0b", "1q"]),
  ]);
  const rule = path.join(directory, "clock.ncr");
  const saved = path.join(directory, "clock.waveproj");
  for (const [glitch, hold, setupStart, differenceEnd] of [
    ["T", "", "80000", "120000"],
    ["F", "", undefined, "120000"],
    ["T", " -hold 0ps", undefined, "100000"],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb golden.vcd secondary.vcd",
      `cmpSetCmpOption -time (0ps,200ps) -glitch ${glitch}`,
      "cmpSetCmpTrigger -clock tb.clk -trigger R" + hold,
      "cmpSetSignalPair tb.pulse", "cmpSetSignalPair tb.data", "cmpCompare", "",
    ].join("\n"));
    await saveComparisonProject(saved, await readNCompareRule(rule));
    const options = await readComparisonProject(saved);
    assert.equal(options.trigger.candidate.useReferenceClockDefaults, true);
    const result = await compareWaveforms(reference, candidate, options, operation());
    assert.equal(result.complete, true);
    assert.equal(result.differences.length, 1);
    const row = result.firstDifference;
    assert.equal(result.pairs[row.pair].reference, "tb.data");
    assert.deepEqual([row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue],
      ["100000", differenceEnd, "0", "1"]);
    assert.equal(result.stabilityViolations.length, setupStart ? 1 : 0);
    if (setupStart) {
      const violation = result.stabilityViolations[0];
      assert.equal(result.pairs[violation.pair].candidate, "tb.pulse[1:0]");
      assert.deepEqual([violation.side, violation.kind, violation.startFs, violation.endFs, violation.changeFs],
        ["candidate", "setup", setupStart, "100000", "100000"]);
    }
  }

  const compare = async (commands) => {
    await writeFile(rule, [
      "cmpOpenFsdb golden.vcd secondary.vcd", ...commands, "cmpSetSignalPair tb.data", "cmpCompare",
    ].join("\n"));
    await saveComparisonProject(saved, await readNCompareRule(rule));
    return compareWaveforms(reference, candidate, await readComparisonProject(saved), operation());
  };
  const inherited = await compare([
    "cmpSetCmpTrigger -clock tb.clk -trigger F -setup 5ps -hold 10ps -sample -1ps",
    "cmpSetCmpTrigger",
    "cmpSetCmpTrigger GOLDEN -clock S: tb.clk -hold 0ps",
    "cmpSetCmpTrigger SECONDARY -clock tb.clk",
  ]);
  assert.equal(inherited.complete, true);
  assert.deepEqual(inherited.options.trigger.reference, {
    clock: "tb.clk", source: "candidate", edge: "falling", noCase: false,
    setupFs: "5000", holdFs: "0", sampleFs: "-1000",
  });
  assert.equal(inherited.options.trigger.candidate.holdFs, "10000");

  const bare = await compare(["cmpSetCmpTrigger -clock tb.clk"]);
  assert.equal(bare.complete, false);
  assert.deepEqual(bare.ruleDiagnostics, [{
    code: "101", line: 4, side: "reference", text: "<-setup> out of range.",
  }]);
  const empty = await compare([
    "cmpSetCmpOption -time (0ps,10ps)", "cmpSetCmpTrigger -clock tb.clk -setup 0ps -hold 0ps",
  ]);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.differences, []);

  const short = await readWave("short.vcd", "10ps", 5, ["1q"]);
  const compareUnequal = async (window) => {
    await writeFile(rule, [
      "cmpOpenFsdb golden.vcd short.vcd",
      ...window ? [`cmpSetCmpOption -time (${window})`] : [],
      "cmpSetCmpTrigger -clock tb.clk -setup 0ps -hold 0ps",
      "cmpSetCmpTrigger GOLDEN -clock tb.clk -sample 20ps",
      "cmpSetSignalPair tb.data", "cmpCompare",
    ].join("\n"));
    return compareWaveforms(reference, short, await readNCompareRule(rule), operation());
  };
  const implicit = await compareUnequal();
  assert.equal(implicit.complete, true);
  assert.deepEqual(implicit.differences, []);
  assert.deepEqual(implicit.conditionExhaustions.map(({ side, startFs, endFs }) => [side, startFs, endFs]),
    [["reference", "0", "100000"]]);
  const explicit = await compareUnequal("0ps,130ps");
  assert.equal(explicit.complete, true);
  assert.deepEqual(explicit.differences.map(row => [row.startFs, row.candidateSampleFs]), [["120000", "50000"]]);
  assert.deepEqual(explicit.conditionExhaustions, []);

  await writeFile(rule, [
    "cmpOpenFsdb short.vcd golden.vcd",
    "cmpSetCmpTrigger -clock tb.clk -setup 1000ps -hold 0ps",
    "cmpSetCmpOption -time (0ps,20ps) (30ps,125ps)",
    "cmpSetCmpOption",
    "cmpSetSignalPair tb.data",
    "cmpCompare",
  ].join("\n"));
  const timeErrorProject = path.join(directory, "time-error.waveproj");
  await saveComparisonProject(timeErrorProject, await readNCompareRule(rule));
  const failed = await compareWaveforms(short, reference, await readComparisonProject(timeErrorProject), operation());
  assert.equal(failed.complete, false);
  assert.deepEqual(failed.pairs, []);
  assert.deepEqual(failed.ruleDiagnostics, [{
    code: "101", line: 3, text: "<(30ps,125ps)> out of range.",
  }]);

  await writeFile(rule, [
    "cmpOpenFsdb short.vcd golden.vcd",
    "cmpSetCmpOption -time (1,2)",
    "cmpSetSignalPair tb.data",
    "cmpCompare",
  ].join("\n"));
  const unitless = await compareWaveforms(short, reference, await readNCompareRule(rule), operation());
  assert.equal(unitless.complete, true);
  assert.deepEqual(unitless.options.timeWindows, [{ startFs: "10000", endFs: "20000" }]);
});

test("nCompare reports the original missing-clock declaration after a project round trip", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-clock-diagnostic-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const wave = path.join(directory, "record.vcd");
  await writeFile(wave, [
    "$timescale 1ns $end", "$scope module tb $end", "$var wire 1 ! clk $end",
    "$var wire 1 # q $end", "$upscope $end", "$enddefinitions $end",
    "#0", "0!", "0#", "#2", "1!", "1#", "#5", "",
  ].join("\n"));
  const rule = path.join(directory, "diagnostic.ncr");
  await writeFile(rule, [
    "cmpOpenFsdb record.vcd",
    "cmpSetCmpTrigger -clock tb.clk -setup 0ns -hold 0ns",
    "cmpSetSignalPair tb.q",
    "if {1} {",
    "  cmpSetCmpTrigger GOLDEN -clock S: tb.missing",
    "}",
    "cmpSetCmpTrigger -clock tb.clk -setup 0ns -hold 0ns",
    "cmpCompare",
  ].join("\n"));
  const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
  t.after(() => backend.dispose());
  const meta = await backend.request("open", { path: wave });
  const source = { backend, meta };
  const project = await readNCompareRule(rule, operation());
  const saved = path.join(directory, "diagnostic.waveproj");
  await saveComparisonProject(saved, project);
  const result = await compareWaveforms(source, source, await readComparisonProject(saved), operation());
  assert.equal(result.complete, false);
  assert.deepEqual(result.pairs, []);
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.ruleDiagnostics, [{
    code: "101", line: 4, side: "candidate", clock: "tb.missing",
    text: "Can't find signal <tb.missing> in SECONDARY waveform file.",
  }]);
  const report = comparisonReport({ ...result, reference: { project: wave }, candidate: { project: wave } });
  assert.match(report, /Compared signals 0\nResult failed/);
  assert.match(report, /101\t4\tcandidate\ttb\.missing/);

  for (const [trigger, line, expected] of [
    ["-cycle 4ns -delay 3ns -width 2ns", 4, "<-width or -delay> out of range."],
    ["-cycle 6ns -delay 0ns -width 0ns", 4, "<-cycle> out of range."],
    ["-cycle 4ns -delay -1ns -width 0ns", 2, "Wrong number of args for option or command <-delay>."],
  ]) {
    await writeFile(rule, ["cmpOpenFsdb record.vcd", "cmpSetCmpTrigger " + trigger,
      "cmpSetSignalPair tb.q", "cmpCompare"].join("\n"));
    await saveComparisonProject(saved, await readNCompareRule(rule, operation()));
    const result = await compareWaveforms(source, source, await readComparisonProject(saved), operation());
    assert.equal(result.complete, false);
    assert.deepEqual(result.pairs, []);
    assert.deepEqual(result.ruleDiagnostics.map(({ code, line, text }) => [code, line, text]), [["101", line, expected]]);
  }
});

test("nCompare retains clock progress across empty and overlapping windows", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-clock-windows-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, rising, end, data = 0, dataAt) => {
    const filename = path.join(directory, name + ".vcd");
    const changes = rising.flatMap(tick => [[tick, "1!"], [tick + 1, "0!"]]);
    if (dataAt !== undefined) changes.push([dataAt, data + "%"]);
    changes.sort(([left], [right]) => left - right);
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end", "$var wire 1 ! clk $end",
      "$var wire 1 % data $end", "$upscope $end", "$enddefinitions $end", "#0", "0!", (dataAt === undefined ? data : 0) + "%",
      ...changes.flatMap(([tick, value]) => ["#" + tick, value]),
      "#" + end, "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate] = await Promise.all([
    open("short", [5, 8], 10), open("long", [2, 12, 22], 24),
  ]);
  const filename = path.join(directory, "clocks.ncr");
  const compare = async (windows, trigger) => {
    await writeFile(filename, [
      "cmpOpenFsdb short.vcd long.vcd", "cmpSetCmpOption -time " + windows,
      "cmpSetCmpTrigger -clock tb.clk -setup 0ns -hold 0ns",
      ...(trigger ? ["cmpSetCmpTrigger " + trigger] : []), "cmpSetSignalPair tb.clk", "cmpCompare",
    ].join("\n"));
    const result = await compareWaveforms(reference, candidate, await readNCompareRule(filename), operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences, []);
    return result.conditionExhaustions.map(({ window, side, startFs, endFs }) => [window, side, startFs, endFs]);
  };
  assert.deepEqual(await compare("(3ns,) (6ns,8ns)"), [[0, "candidate", "3000000", "10000000"]]);
  assert.deepEqual(await compare("(0ns,1ns) (2ns,3ns) (6ns,8ns)"),
    [[2, "candidate", "6000000", "8000000"]]);
  assert.deepEqual(await compare("(0ns,) (0ns,5ns) (6ns,8ns)", "GOLDEN -clock tb.clk -sample 3ns"),
    [[2, "candidate", "6000000", "8000000"]]);
  assert.deepEqual(await compare("(2ns,3ns)", "SECONDARY -clock tb.clk -sample 3ns"),
    [[0, "reference", "2000000", "3000000"]]);
  assert.deepEqual(await compare("(0ns,3ns) (5ns,6ns) (7ns,8ns)", "SECONDARY -clock tb.clk -sample 3ns"),
    [[2, "candidate", "7000000", "8000000"]]);

  const denser = await open("dense", [2, 8, 12, 18, 24], 26, 1);
  await writeFile(filename, [
    "cmpOpenFsdb short.vcd dense.vcd",
    "cmpSetCmpOption -time (0ns,7ns) (8ns,9ns)",
    "cmpSetCmpTrigger -clock tb.clk -setup 0ns -hold 0ns",
    "cmpSetCmpTrigger SECONDARY -clock tb.clk -sample 3ns",
    "cmpSetSignalPair tb.data",
    "cmpCompare",
  ].join("\n"));
  const delayed = await compareWaveforms(reference, denser, await readNCompareRule(filename), operation());
  assert.equal(delayed.complete, true);
  assert.deepEqual(delayed.conditionExhaustions, []);
  assert.deepEqual(delayed.differences.map(({ startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive }) =>
    [startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive]), [
    ["5000000", "5000000", undefined, undefined],
    ["8000000", "8000000", "11000000", "9000000"],
  ]);

  const [touchingReference, touchingCandidate] = await Promise.all([
    open("touching-reference", [20, 40, 60, 80], 110),
    open("touching-candidate", [30, 50, 70, 90], 120, 1, 55),
  ]);
  await writeFile(filename, [
    "cmpOpenFsdb touching-reference.vcd touching-candidate.vcd",
    "cmpSetCmpOption -time (0ns,62ns) (62ns,100ns)",
    "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 1ns -hold 1ns -sample 2ns",
    "cmpSetCmpTrigger SECONDARY -clock tb.clk -setup 1ns -hold 1ns -sample 3ns",
    "cmpSetSignalPair tb.data", "cmpCompare",
  ].join("\n"));
  const touching = await compareWaveforms(touchingReference, touchingCandidate, await readNCompareRule(filename), operation());
  const positions = result => result.differences.map(({ window, referenceTick, candidateTick, endFsExclusive }) =>
    [window, referenceTick, candidateTick, endFsExclusive]);
  assert.deepEqual(positions(touching), [[1, "62", "73", "63000000"], [1, "82", "93", "83000000"]]);
  const report = path.join(directory, "touching.nce");
  await writeFile(report, [
    "011 1 T `G:/tb/clk` R 1ns 1ns 2ns F 100ns 0ns 50ns F ``",
    "011 2 T `S:/tb/clk` R 1ns 1ns 3ns F 100ns 0ns 50ns F ``",
    "010 3 F F 1000 100 T T 0ns 0ns 0ns 2 0ns 62ns 62ns 100ns 2 2",
    '500 "touching-reference.vcd" "touching-candidate.vcd" 1n 1n 1 1 2',
    "510 62ns 73ns 1ns 1ns `/tb/data` `/tb/data` 3 1 2 0 1",
    "510 82ns 93ns 1ns 1ns `/tb/data` `/tb/data` 3 1 2 0 1",
  ].join("\n"));
  assert.deepEqual(positions(await readNCompareReport(report, operation())), positions(touching));

  await writeFile(filename, [
    "cmpOpenFsdb touching-reference.vcd touching-candidate.vcd",
    "cmpSetCmpOption -time (0ns,55ns)",
    "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 1ns -hold 5ns -sample 2ns",
    "cmpSetCmpTrigger SECONDARY -clock tb.clk -setup 1ns -hold 5ns -sample 3ns",
    "cmpSetSignalPair tb.data", "cmpCompare",
  ].join("\n"));
  const clipped = await compareWaveforms(touchingReference, touchingCandidate, await readNCompareRule(filename), operation());
  assert.deepEqual(clipped.stabilityViolations, [{
    kind: "hold", side: "candidate", pair: 0, window: 0, sampleFs: "53000000",
    startFs: "53000000", endFs: "55000000", changeFs: "55000000", changeTick: "55",
  }]);

  await writeFile(filename, [
    "cmpOpenFsdb dense.vcd short.vcd",
    "cmpSetCmpOption -time (2ns,4ns) (8ns,10ns)",
    "cmpSetCmpTrigger GOLDEN -cycle 4ns -delay 1ns -width 2ns",
    "cmpSetCmpTrigger SECONDARY -cycle 5ns -delay 2ns -width 2ns",
    "cmpSetSignalPair tb.data -shift -2ns",
    "cmpCompare",
  ].join("\n"));
  const periodic = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(periodic.complete, true);
  assert.deepEqual(periodic.conditionExhaustions, []);
  assert.deepEqual(periodic.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive, row.candidateTick,
  ]), [
    ["3000000", "4000000", "6000000", "6000000", "6"],
    ["9000000", "8000000", "12000000", "10000000", "10"],
  ]);

  const filteredCommands = [
    "cmpOpenFsdb dense.vcd short.vcd",
    "cmpSetCmpTrigger GOLDEN -cycle 4ns -delay 1ns -width 2ns",
    "cmpSetCmpTrigger SECONDARY -cycle 5ns -delay 2ns -width 2ns",
    "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 0ns -hold 0ns",
    "cmpSetSignalPair tb.data",
    "cmpCompare",
  ];
  await writeFile(filename, filteredCommands.join("\n"));
  const filtered = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(filtered.complete, true);
  assert.deepEqual(filtered.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [["2000000", "2000000", "2000000", "4000000"]]);
  assert.deepEqual(filtered.conditionExhaustions.map(({ side, startFs, endFs }) => [side, startFs, endFs]),
    [["reference", "8000000", "10000000"]]);

  filteredCommands.splice(4, 0, "cmpSetCmpTrigger SECONDARY -clock tb.clk -setup 0ns -hold 0ns");
  await writeFile(filename, filteredCommands.join("\n"));
  const doubleFiltered = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(doubleFiltered.complete, true);
  assert.deepEqual(doubleFiltered.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [["2000000", "2000000", "8000000", "8000000"]]);
  assert.deepEqual(doubleFiltered.conditionExhaustions, []);

  filteredCommands.splice(1, 0, "cmpSetCmpOption -time (0ns,) (5ns,9ns)");
  await writeFile(filename, filteredCommands.join("\n"));
  const nested = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.deepEqual(nested.differences.map(row => [row.window, row.startFs, row.candidateSampleFs]),
    [[0, "2000000", "8000000"]]);
  assert.deepEqual(nested.conditionExhaustions.map(({ window, side, startFs, endFs }) => [window, side, startFs, endFs]),
    [[1, "reference", "5000000", "9000000"]]);

  filteredCommands[6] = "cmpSetSignalPair tb.data -shift 2ns";
  await writeFile(filename, filteredCommands.join("\n"));
  const nestedShifted = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(nestedShifted.complete, true);
  assert.deepEqual(nestedShifted.differences.map(({ window, startFs, candidateSampleFs, candidateEndFsExclusive }) =>
    [window, startFs, candidateSampleFs, candidateEndFsExclusive]), [
    [0, "8000000", "8000000", "8000000"],
    [1, "8000000", "8000000", "7000000"],
  ]);
  assert.deepEqual(nestedShifted.conditionExhaustions, []);

  filteredCommands[1] = "cmpSetCmpOption -time (0ns,) (3ns,9ns)";
  filteredCommands[3] = "cmpSetCmpTrigger SECONDARY -cycle 5ns -delay 3ns -width 2ns";
  filteredCommands[6] = "cmpSetSignalPair tb.data -shift 1ns";
  await writeFile(filename, filteredCommands.join("\n"));
  const retained = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(retained.complete, true);
  assert.deepEqual(retained.differences.map(({ window, startFs, candidateSampleFs }) =>
    [window, startFs, candidateSampleFs]), [
    [0, "2000000", "5000000"],
    [0, "8000000", "8000000"],
    [1, "8000000", "5000000"],
  ]);
  assert.deepEqual(retained.conditionExhaustions.map(({ window, side, startFs, endFs }) => [window, side, startFs, endFs]),
    [[1, "reference", "8000000", "9000000"]]);

  filteredCommands[0] = "cmpOpenFsdb short.vcd dense.vcd";
  filteredCommands[6] = "cmpSetSignalPair tb.data";
  for (const [start, expectedWindows, expectedExhaustions] of [
    [2, [0, 1], []],
    [6, [0], [[1, "reference", "6000000", "9000000"]]],
  ]) {
    filteredCommands[1] = `cmpSetCmpOption -time (0ns,) (${start}ns,9ns)`;
    await writeFile(filename, filteredCommands.join("\n"));
    const retainedCandidate = await compareWaveforms(reference, denser, await readNCompareRule(filename), operation());
    assert.equal(retainedCandidate.complete, true);
    assert.deepEqual(retainedCandidate.differences.map(({ window, startFs, candidateSampleFs }) =>
      [window, startFs, candidateSampleFs]), expectedWindows.map(window => [window, "5000000", "8000000"]));
    assert.deepEqual(retainedCandidate.conditionExhaustions.map(({ window, side, startFs, endFs }) =>
      [window, side, startFs, endFs]), expectedExhaustions);
  }

  filteredCommands.splice(5, 1);
  filteredCommands[0] = "cmpOpenFsdb dense.vcd short.vcd";
  filteredCommands[5] = "cmpSetSignalPair tb.data -shift 1ns";
  filteredCommands[1] = "cmpSetCmpOption -time (0ns,) (2ns,8ns)";
  await writeFile(filename, filteredCommands.join("\n"));
  const boundaryOpening = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.deepEqual(boundaryOpening.differences.map(({ window, startFs, candidateSampleFs }) =>
    [window, startFs, candidateSampleFs]), [
    [0, "2000000", "3000000"], [1, "2000000", "4000000"], [0, "8000000", "8000000"],
  ]);
  assert.deepEqual(boundaryOpening.conditionExhaustions.map(({ window, side, startFs }) =>
    [window, side, startFs]), [[1, "candidate", "4000000"]]);

  filteredCommands[0] = "cmpOpenFsdb short.vcd dense.vcd";
  filteredCommands[5] = "cmpSetSignalPair tb.data -shift 2ns";
  filteredCommands[1] = "cmpSetCmpOption -time (0ns,) (2ns,10ns)";
  await writeFile(filename, filteredCommands.join("\n"));
  const samePhase = await compareWaveforms(reference, denser, await readNCompareRule(filename), operation());
  assert.deepEqual(samePhase.differences.map(({ window, startFs, candidateSampleFs }) =>
    [window, startFs, candidateSampleFs]), [
    [0, "5000000", "3000000"], [1, "5000000", "3000000"],
    [0, "8000000", "8000000"], [1, "8000000", "8000000"],
  ]);
  assert.deepEqual(samePhase.conditionExhaustions, []);

  filteredCommands[1] = "cmpSetCmpOption -time (6ns,8ns)";
  await writeFile(filename, filteredCommands.join("\n"));
  const clippedOpening = await compareWaveforms(reference, denser, await readNCompareRule(filename), operation());
  assert.deepEqual(clippedOpening.differences.map(({ startFs, candidateStartFs, candidateEndFsExclusive }) =>
    [startFs, candidateStartFs, candidateEndFsExclusive]), [["8000000", "7000000", "6000000"]]);
  assert.deepEqual(clippedOpening.conditionExhaustions, []);

  filteredCommands[0] = "cmpOpenFsdb dense.vcd short.vcd";
  filteredCommands[1] = "cmpSetCmpOption -time (7ns,9ns)";
  filteredCommands[5] = "cmpSetSignalPair tb.data -shift -1ns";
  await writeFile(filename, filteredCommands.join("\n"));
  const heldTail = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(heldTail.complete, true);
  assert.deepEqual(heldTail.differences.map(({ startFs, candidateStartFs, candidateEndFsExclusive, candidateTick }) =>
    [startFs, candidateStartFs, candidateEndFsExclusive, candidateTick]), [
    ["8000000", "11000000", "10000000", "10"],
  ]);
  assert.deepEqual(heldTail.conditionExhaustions, []);

  const zeroRule = side => "cmpSetCmpTrigger " + side + " -cycle 0ns -delay 0ns -width 0ns";
  const zeroCommands = [filteredCommands[0], "cmpSetCmpOption -time (0ns,) (7ns,9ns)",
    zeroRule("GOLDEN"), zeroRule("SECONDARY"), filteredCommands[5], "cmpSetSignalPair tb.clk -shift -1ns",
    "cmpCompare"];
  await writeFile(filename, zeroCommands.join("\n"));
  const saved = path.join(directory, "zero-period.waveproj");
  await saveComparisonProject(saved, await readNCompareRule(filename, operation()));
  const zeroPair = await compareWaveforms(denser, reference, await readComparisonProject(saved), operation());
  assert.equal(zeroPair.complete, true);
  assert.deepEqual(zeroPair.differences.map(({ startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive }) =>
    [startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive]), [
    ["0", "9000000", "1000000", "10000000"],
    ["7000000", "9000000", "8000000", "10000000"],
  ]);
  assert.deepEqual(zeroPair.stabilityViolations.map(({ side, startFs, endFs, kind }) => [side, startFs, endFs, kind]), [
    ["reference", "0", "9000000", "cycle"],
    ["candidate", "1000000", "10000000", "cycle"],
    ["reference", "7000000", "9000000", "cycle"],
    ["candidate", "8000000", "10000000", "cycle"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (7ns,9ns)";
  zeroCommands[3] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 1ns -width 2ns";
  zeroCommands.splice(4, 0, "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 0ns -hold 0ns");
  await writeFile(filename, zeroCommands.join("\n"));
  const mixedZero = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(mixedZero.complete, true);
  assert.deepEqual(mixedZero.differences.map(({ pair, startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive }) =>
    [mixedZero.pairs[pair].reference, startFs, endFsExclusive, candidateStartFs, candidateEndFsExclusive]), [
    ["tb.clk", "8000000", "7000000", "9000000", "10000000"],
    ["tb.data", "8000000", "8000000", "9000000", "10000000"],
  ]);
  assert.equal(mixedZero.firstDifference, mixedZero.differences[0]);

  zeroCommands[1] += " -maxerror 1";
  await writeFile(filename, zeroCommands.join("\n"));
  const limited = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.differences.map(({ pair }) => limited.pairs[pair].reference), ["tb.data"]);

  zeroCommands[1] = "cmpSetCmpOption -time (7ns,9ns)";
  [zeroCommands[5], zeroCommands[6]] = [zeroCommands[6], zeroCommands[5]];
  await writeFile(filename, zeroCommands.join("\n"));
  const clockFirst = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(clockFirst.complete, true);
  assert.deepEqual(clockFirst.stabilityViolations.map(({ pair, side, startFs, endFs, kind, changeFs }) =>
    [clockFirst.pairs[pair].reference, side, startFs, endFs, kind, changeFs]), [
    ["tb.clk", "reference", "7000000", "9000000", "cycle", "8000000"],
  ]);
  assert.deepEqual(clockFirst.differences.map(({ pair, startFs, endFsExclusive }) =>
    [clockFirst.pairs[pair].reference, startFs, endFsExclusive]), [
    ["tb.data", "8000000", "7000000"],
  ]);

  zeroCommands[1] += " -maxerror 1";
  zeroCommands[5] = "cmpSetSignalPair tb.data -shift -1ns";
  zeroCommands[6] = "cmpSetSignalPair tb.clk -shift 0ns";
  await writeFile(filename, zeroCommands.join("\n"));
  const groupedZero = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(groupedZero.truncated, true);
  assert.deepEqual(groupedZero.differences, []);
  assert.deepEqual(groupedZero.stabilityViolations.map(({ pair, side, startFs, endFs }) =>
    [groupedZero.pairs[pair].reference, side, startFs, endFs]), [
    ["tb.clk", "reference", "7000000", "9000000"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (0ns,9ns)";
  zeroCommands[3] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 0ns";
  zeroCommands[5] = "cmpSetSignalPair tb.clk -shift 0ns";
  zeroCommands[6] = "cmpSetSignalPair tb.data -shift 0ns";
  await writeFile(filename, zeroCommands.join("\n"));
  const repeated = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(repeated.complete, true);
  assert.deepEqual(repeated.stabilityViolations.map(({ kind, side, startFs, endFs, changeFs }) =>
    [kind, side, startFs, endFs, changeFs]), [
    ["cycle", "reference", "0", "9000000", "2000000"],
    ["cycle", "reference", "0", "9000000", "8000000"],
  ]);
  assert.deepEqual(repeated.differences.map(({ pair, startFs, endFsExclusive }) =>
    [repeated.pairs[pair].reference, startFs, endFsExclusive]), [
    ["tb.data", "2000000", "0"],
    ["tb.data", "8000000", "0"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (1ns,9ns) -maxerror 3";
  zeroCommands.splice(7, 0, "cmpSetCmpOption -time (1ns,8ns) -maxerror 3",
    "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 3ns -width 0ns",
    "cmpSetSignalPair tb.data -shift 1ns", "cmpSetSignalPair tb.clk -shift 1ns");
  await writeFile(filename, zeroCommands.join("\n"));
  const coincident = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(coincident.truncated, true);
  assert.deepEqual(coincident.stabilityViolations.map(({ side, changeFs }) => [side, changeFs]), [
    ["reference", "2000000"], ["reference", "8000000"],
  ]);
  assert.deepEqual(coincident.differences.map(({ pair, startFs, endFsExclusive, candidateSampleFs }) =>
    [coincident.pairs[pair].reference, startFs, endFsExclusive, candidateSampleFs]), [
    ["tb.clk", "2000000", "1000000", "3000000"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (1ns,9ns) -maxerror 1";
  zeroCommands[7] = "cmpSetCmpOption -time (1ns,8ns) -maxerror 1";
  await writeFile(filename, zeroCommands.join("\n"));
  const sharedOpening = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(sharedOpening.truncated, true);
  assert.deepEqual(sharedOpening.stabilityViolations.map(({ changeFs }) => changeFs), ["2000000"]);
  assert.deepEqual(sharedOpening.differences.map(({ pair, startFs, endFsExclusive, candidateSampleFs }) =>
    [sharedOpening.pairs[pair].reference, startFs, endFsExclusive, candidateSampleFs]), [
    ["tb.data", "2000000", "2000000", "3000000"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (0ns,9ns) -maxerror 6";
  zeroCommands[3] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 3ns -width 0ns";
  zeroCommands[5] = "cmpSetSignalPair tb.clk -shift -1ns";
  zeroCommands[6] = "cmpSetSignalPair tb.data -shift -1ns";
  zeroCommands[7] = "cmpSetCmpOption -time (1ns,9ns) -maxerror 6";
  zeroCommands[8] = "cmpSetCmpTrigger SECONDARY -cycle 4ns -delay 2ns -width 0ns";
  zeroCommands[9] = "cmpSetSignalPair tb.data -shift 2ns";
  zeroCommands[10] = "cmpSetSignalPair tb.clk -shift 2ns";
  await writeFile(filename, zeroCommands.join("\n"));
  const staggered = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(staggered.truncated, true);
  assert.deepEqual(staggered.stabilityViolations.map(({ changeFs }) => changeFs), ["2000000", "8000000"]);
  assert.deepEqual(staggered.differences.map(({ pair, startFs, candidateSampleFs }) =>
    [staggered.pairs[pair].reference, startFs, candidateSampleFs]), [
    ["tb.data", "2000000", "4000000"],
    ["tb.clk", "2000000", "2000000"],
    ["tb.data", "2000000", "2000000"],
    ["tb.data", "8000000", "6000000"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (0ns,9ns) -maxerror 4";
  zeroCommands[7] = "cmpSetCmpOption -time (1ns,9ns) -maxerror 4";
  await writeFile(filename, zeroCommands.join("\n"));
  const pending = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(pending.truncated, true);
  assert.deepEqual(pending.stabilityViolations.map(({ changeFs }) => changeFs), ["2000000", "8000000"]);
  assert.deepEqual(pending.differences.map(({ pair, startFs, candidateSampleFs }) =>
    [pending.pairs[pair].reference, startFs, candidateSampleFs]), [
    ["tb.data", "2000000", "4000000"],
    ["tb.clk", "2000000", "2000000"],
    ["tb.data", "2000000", "2000000"],
  ]);

  zeroCommands[1] = "cmpSetCmpOption -time (0ns,9ns)";
  zeroCommands[7] = "cmpSetCmpOption -time (1ns,9ns)";
  zeroCommands[9] = "cmpSetSignalPair tb.data -shift 3ns";
  zeroCommands[10] = "cmpSetSignalPair tb.clk -shift 3ns";
  await writeFile(filename, zeroCommands.join("\n"));
  const reopened = await compareWaveforms(denser, reference, await readNCompareRule(filename), operation());
  assert.equal(reopened.complete, true);
  assert.deepEqual(reopened.differences.map(({ pair, startFs, candidateSampleFs }) =>
    [reopened.pairs[pair].reference, startFs, candidateSampleFs]), [
    ["tb.data", "2000000", "4000000"],
    ["tb.data", "8000000", "2000000"],
    ["tb.clk", "8000000", "2000000"],
    ["tb.data", "8000000", "8000000"],
  ]);
});

test("nCompare compares finite windows past a short waveform's last tick", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-recording-tail-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, events, end) => {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end", "$var wire 1 ! q $end",
      "$upscope $end", "$enddefinitions $end",
      ...events.flatMap(([tick, value]) => ["#" + tick, value + "!"]),
      "#" + end, "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate] = await Promise.all([
    open("gold", [[0, 0], [2, 1], [4, 0], [8, 1], [9, 0], [12, 1], [14, 0], [16, 1], [17, 0]], 18),
    open("short", [[0, 0], [1, 1], [4, 0], [6, 1], [9, 0]], 10),
  ]);
  const filename = path.join(directory, "tail.ncr");
  const compare = async (windows, shift = 0) => {
    await writeFile(filename, [
      "cmpOpenFsdb gold.vcd short.vcd", "cmpSetCmpOption -time " + windows,
      "cmpSetSignalPair tb.q -shift " + shift + "ns", "cmpCompare",
    ].join("\n"));
    const result = await compareWaveforms(reference, candidate, await readNCompareRule(filename), operation());
    assert.equal(result.complete, true);
    return result.differences.map(row => [Number(row.startFs) / 1e6, Number(row.endFsExclusive) / 1e6]);
  };
  assert.deepEqual(await compare("(0ns,18ns)"), [[1, 2], [6, 8], [12, 14], [16, 17]]);
  assert.deepEqual(await compare("(0ns,)"), [[1, 2], [6, 8]]);
  assert.deepEqual(await compare("(0ns,18ns)", 1), [[4, 5], [7, 8], [9, 10]]);
  assert.deepEqual(await compare("(11ns,18ns)"), [[1, 4], [6, 9], [12, 14], [16, 17]]);
  assert.deepEqual(await compare("(0ns,5ns) (12ns,18ns)"), [[1, 2], [9, 14], [16, 17]]);
});

test("nCompare rules replay through a saved comparison project", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-ncr-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const files = ["ref waves.vcd", "candidate.vcd"];
  const source = (scope, name, value) => [
    "$timescale 1ns $end", `$scope module ${scope} $end`, `$var wire 1 ! ${name} $end`,
    "$upscope $end", "$enddefinitions $end", "#0", "0!", "#2", value + "!", "#10",
  ].join("\n") + "\n";
  await Promise.all([
    writeFile(path.join(directory, files[0]), source("RTL", "Addr01", "1")),
    writeFile(path.join(directory, files[1]), source("Netlist", "DATA_01", "0")),
  ]);
  const rule = path.join(directory, "mapping.ncr");
  const script = [
    "cmpSetDelimiter /",
    "cmpSetTimeUnit 1 ns",
    `cmpOpenFsdb {${files[0]}} ${files[1]}`,
    "cmpSetScopePath /rtl /Netlist",
    "cmpSetCmpOption -nocase T -time (1,4) (6,7) -x T",
    "cmpSetTypeVar Q 2INTEGER",
    "cmpSetNameMap {/rtl/addr%Q} {/Netlist/absent%1Q} -nocase , {/rtl/addr%Q} {/Netlist/data_%1Q} -nocase",
    "cmpSetSignalPair addr01",
    "cmpCompare",
  ].join("\n");
  await writeFile(rule, script);
  const imported = await readNCompareRule(rule, operation());
  assert.deepEqual(imported.timeWindows, [
    { startFs: "1000000", endFs: "4000000" }, { startFs: "6000000", endFs: "7000000" },
  ]);
  const saved = path.join(directory, "mapping.waveproj");
  await saveComparisonProject(saved, imported);
  const restored = await readComparisonProject(saved);
  const [left, right] = await Promise.all([restored.reference, restored.candidate].map(async filename => {
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }));
  const result = await compareWaveforms(left, right, restored, operation());
  assert.equal(result.complete, true);
  assert.equal(result.firstDifference.startFs, "2000000");
  assert.deepEqual(result.pairs, [{ reference: "RTL.Addr01", candidate: "Netlist.DATA_01" }]);
  assert.deepEqual(result.differences.map(({ startFs, endFsExclusive, window }) => [startFs, endFsExclusive, window]), [
    ["2000000", "4000000", 0], ["6000000", "7000000", 1],
  ]);
  const limited = await compareWaveforms(left, right, restored, operation(), 1);
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.differences, [result.differences[0]]);
  await writeFile(rule, script.replace("cmpCompare", [
    "cmpSetCmpOption -time (3,5)",
    "cmpSetSignalPair addr01 -shift 1ns",
    "cmpCompare",
  ].join("\n")));
  await saveComparisonProject(saved, await readNCompareRule(rule, operation()));
  const grouped = await compareWaveforms(left, right, await readComparisonProject(saved), operation());
  assert.equal(grouped.complete, true);
  assert.deepEqual(grouped.pairs, [result.pairs[0], result.pairs[0]]);
  assert.deepEqual(grouped.groups.map(group => group.alignment.candidateOffsetFs), ["0", "1000000"]);
  assert.deepEqual(grouped.differences.map(({ pair, referenceTick, candidateTick }) =>
    [pair, referenceTick, candidateTick]), [[0, "2", "2"], [1, "3", "2"], [0, "6", "6"]]);
  await writeFile(rule, script.replace("-x T", "-x T -maxerror 3 -maxerrorpersignal 0")
    .replace("cmpCompare", [
      "cmpSetCmpOption -time (3,5) -maxerror 2 -maxerrorpersignal 1",
      "cmpSetSignalPair addr01 -shift 1ns",
      "cmpCompare",
    ].join("\n")));
  await saveComparisonProject(saved, await readNCompareRule(rule, operation()));
  const limitedProject = await readComparisonProject(saved);
  assert.equal(limitedProject.nativeMaxErrors, 2);
  assert.deepEqual(limitedProject.groups.map(group => group.nativeMaxErrorsPerSignal), [3, 1]);
  const nativeLimited = await compareWaveforms(left, right, limitedProject, operation());
  assert.equal(nativeLimited.complete, false);
  assert.equal(nativeLimited.truncated, true);
  assert.deepEqual(nativeLimited.differences, grouped.differences.slice(0, 2));
  await writeFile(rule, script.replace("-x T", "-x T -maxerror 1 -maxerrorpersignal 0")
    .replace("cmpCompare", [
      "cmpSetCmpOption -time (3,5) -maxerror 0",
      "cmpSetSignalPair addr01 -shift 1ns",
      "cmpCompare",
    ].join("\n")));
  const raisedLimit = await readNCompareRule(rule, operation());
  assert.equal(raisedLimit.nativeMaxErrors, 200000);
  assert.deepEqual(raisedLimit.groups.map(group => group.nativeMaxErrorsPerSignal), [1, 200000]);
  const raised = await compareWaveforms(left, right, raisedLimit, operation());
  assert.equal(raised.truncated, true);
  assert.deepEqual(raised.differences, grouped.differences.slice(0, 2));
  await writeFile(rule, script.replace("cmpSetSignalPair addr01", [
    "cmpSetCmpTrigger GOLDEN -cycle 2ns -delay 1ns -width 0ns",
    "cmpSetCmpTrigger SECONDARY -cycle 2ns -delay 0ns -width 0ns",
    "cmpSetSignalPair addr01",
  ].join("\n")));
  await saveComparisonProject(saved, await readNCompareRule(rule, operation()));
  const triggered = await compareWaveforms(left, right, await readComparisonProject(saved), operation());
  assert.equal(triggered.complete, true);
  assert.deepEqual(triggered.alignment.unpairedTriggerSamples, { reference: 0, candidate: 0 });
  assert.deepEqual(triggered.differences.map(({ startFs, endFsExclusive, candidateSampleFs }) =>
    [startFs, endFsExclusive, candidateSampleFs]), [
      ["2000000", "2000000", "1000000"], ["4000000", "4000000", "3000000"],
      ["7000000", "7000000", "6000000"],
    ]);
  await writeFile(rule, script.replace("cmpSetSignalPair addr01", [
    "cmpSetCmpTrigger -cycle 4ns -delay 1ns -width 2ns",
    "cmpSetSignalPair addr01",
  ].join("\n")));
  const stable = await compareWaveforms(left, right, await readNCompareRule(rule, operation()), operation());
  assert.equal(stable.complete, true);
  assert.deepEqual(stable.differences.map(({ startFs, endFsExclusive }) => [startFs, endFsExclusive]), [
    ["2000000", "4000000"], ["7000000", "7000000"],
  ]);
  assert.deepEqual(stable.stabilityViolations, []);
  await writeFile(rule, script.replace("(1,4) (6,7)", "(0,3)").replace("cmpSetSignalPair addr01", [
    "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 4ns -width 0ns",
    "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 0ns -width 0ns",
    "cmpSetSignalPair addr01",
  ].join("\n")));
  const firstPastEnd = await compareWaveforms(left, right, await readNCompareRule(rule, operation()), operation());
  assert.equal(firstPastEnd.complete, true);
  assert.deepEqual(firstPastEnd.differences.map(({ startFs, endFsExclusive, candidateSampleFs }) =>
    [startFs, endFsExclusive, candidateSampleFs]), [["4000000", "3000000", "0"]]);
  await writeFile(rule, script.replace("(1,4) (6,7)", "(0,3)").replace("cmpSetSignalPair addr01", [
    "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 0ns -width 0ns",
    "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 4ns -width 0ns",
    "cmpSetSignalPair addr01",
  ].join("\n")));
  const emptyCandidate = await compareWaveforms(left, right, await readNCompareRule(rule, operation()), operation());
  assert.equal(emptyCandidate.complete, true);
  assert.deepEqual(emptyCandidate.differences, []);
  assert.deepEqual(emptyCandidate.conditionExhaustions, []);
  await writeFile(rule, script.replace("(1,4) (6,7)", "(0,3)").replace("cmpSetSignalPair addr01", [
    "cmpSetCmpTrigger -cycle 4ns -delay 1ns -width 3ns",
    "cmpSetCmpTrigger -clock G: addr01 -setup 1ns -hold 1ns",
    "cmpSetSignalPair addr01 -shift 1ns",
    "cmpSetCmpTrigger -cycle",
    "cmpSetSignalPair addr01",
  ].join("\n")));
  const triggerStack = await readNCompareRule(rule, operation());
  assert.equal(triggerStack.groups[0].trigger.reference.periodFs, "4000000");
  assert.equal(triggerStack.groups[0].trigger.reference.clockFilter.clock, "rtl.addr01");
  assert.equal(triggerStack.groups[0].trigger.candidate.clockFilter.source, "reference");
  assert.equal(triggerStack.groups[1].trigger.reference.clock, "rtl.addr01");
  const shiftedStrobe = await compareWaveforms(left, right, triggerStack.groups[0], operation());
  assert.equal(shiftedStrobe.complete, true);
  assert.deepEqual(shiftedStrobe.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["2000000", "3000000", "1000000", "2000000"],
  ]);
  await writeFile(rule, script.replace("cmpSetSignalPair addr01", [
    'cmpSetCmpTrigger -when G: {#1ns "addr01" == 1}',
    "cmpSetSignalPair addr01",
  ].join("\n")));
  await saveComparisonProject(saved, await readNCompareRule(rule, operation()));
  const conditioned = await compareWaveforms(left, right, await readComparisonProject(saved), operation());
  assert.equal(conditioned.complete, true);
  assert.deepEqual(conditioned.differences.map(({ startFs, endFsExclusive }) => [startFs, endFsExclusive]), [
    ["3000000", "4000000"], ["6000000", "7000000"],
  ]);
  await writeFile(rule, script.replace("(6,7)", "(3,7)"));
  const overlapping = await compareWaveforms(left, right, await readNCompareRule(rule, operation()), operation());
  assert.equal(overlapping.complete, false);
  assert.deepEqual(overlapping.ruleDiagnostics, [{ code: "101", line: 5, text: "<(3,7)> out of range." }]);
  await writeFile(rule, script.replace("cmpCompare", "catch {cmpSetCmpTrigger unknown}\ncmpCompare"));
  await assert.rejects(readNCompareRule(rule, operation()), /Unsupported nCompare trigger unknown/);
});

test("nCompare pairs continuous unequal periodic windows and preserves exhaustion and pending data", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-unequal-periods-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const openHistory = async (side, events) => {
    const filename = path.join(directory, side + ".vcd");
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 2 ! q [1:0] $end", "$var wire 1 + gate $end", "$var wire 1 % stamp $end",
      "$upscope $end", "$enddefinitions $end",
      ...events, "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const open = (side, pulse, pending, held = false, closes = false) => openHistory(side, [
    "#0", "b00 !", "1+", "0%", "#370", "b" + pulse + " !", ...(held ? [] : ["#375", "b00 !"]),
    ...(closes ? ["#445", "0+"] : []),
    ...(pending ? ["#455", "b" + pending + " !", "#465", "b00 !"] : []), "#500", "1%",
  ]);
  const [reference, candidate, candidateWithoutPending, heldCandidate] = await Promise.all([
    open("reference", "10", "01"), open("candidate", "01", "10"), open("no-pending", "01"),
    open("held", "01", undefined, true),
  ]);
  const rule = path.join(directory, "unequal.ncr");
  const compare = async (referencePeriod, candidatePeriod, stop, source = candidate,
    declarations = ["cmpSetSignalPair tb.q -shift 1ns"], baseline = reference, start = 360) => {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd", `cmpSetCmpOption -time (${start}ns,${stop}ns) -glitch F`,
      `cmpSetCmpTrigger GOLDEN -cycle ${referencePeriod}ns -width 5ns -when {"tb.gate"}`,
      `cmpSetCmpTrigger SECONDARY -cycle ${candidatePeriod}ns -width 5ns -when {"tb.gate"}`,
      ...declarations, "cmpCompare",
    ].join("\n"));
    return compareWaveforms(baseline, source, await readNCompareRule(rule), operation());
  };
  const ns = tick => String(tick * 1000000);
  const ranges = report => report.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    row.referenceValue, row.candidateValue,
  ]);
  const fasterReference = await compare(10, 12, 400);
  assert.equal(fasterReference.complete, true);
  assert.deepEqual(ranges(fasterReference), [
    [ns(370), ns(375), ns(369), ns(374), "10", "00"],
    [ns(390), ns(400), ns(389), ns(399), "00", "10"],
  ]);
  assert.equal(fasterReference.differences[0].candidateSampleFs, ns(369));
  assert.equal(fasterReference.differences[1].candidateSampleFs, undefined);
  assert.deepEqual(fasterReference.differences[1].nativeOutOfWindowValues, [{
    side: "candidate", anchorFs: ns(389), anchorValue: "00", reportedValue: "10",
    windowEndFs: ns(399), recordedFs: ns(455),
  }]);
  assert.deepEqual(fasterReference.conditionExhaustions, [
    { pair: 0, window: 0, side: "candidate", startFs: "0", endFs: ns(399), startTick: "0" },
  ]);
  const shortSelection = await compare(10, 12, 395);
  assert.equal(shortSelection.complete, true);
  assert.deepEqual(ranges(shortSelection), ranges(fasterReference).slice(0, 1));
  const fasterCandidate = await compare(12, 10, 400, candidateWithoutPending);
  assert.equal(fasterCandidate.complete, true);
  assert.deepEqual(ranges(fasterCandidate), [[ns(372), ns(375), ns(371), ns(374), "10", "01"]]);
  assert.deepEqual(fasterCandidate.conditionExhaustions, [
    { pair: 0, window: 0, side: "reference", startFs: "0", endFs: ns(400), startTick: "0" },
  ]);
  const pendingFasterCandidate = await compare(12, 10, 400);
  assert.equal(pendingFasterCandidate.complete, true);
  assert.deepEqual(ranges(pendingFasterCandidate), [
    ...ranges(fasterCandidate), [ns(396), ns(400), ns(395), ns(399), "00", "10"],
  ]);
  const signed = await compare(12, 10, 398);
  assert.equal(signed.complete, true);
  assert.deepEqual(signed.conditionExhaustions, []);
  assert.deepEqual(ranges(signed), [
    ...ranges(fasterCandidate), [ns(396), ns(395), ns(395), ns(394), "00", "10"],
  ]);
  assert.equal(signed.differences.at(-1).nativeOutOfWindowValues[0].recordedFs, ns(455));
  const interrupted = await compare(12, 10, 410, candidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.gate -shift 1ns"]);
  assert.equal(interrupted.complete, true);
  assert.deepEqual(ranges(interrupted), [
    ...ranges(fasterCandidate), [ns(396), ns(405), ns(395), ns(404), "00", "10"],
  ]);
  assert.deepEqual(interrupted.conditionExhaustions, [
    { pair: 0, window: 0, side: "reference", startFs: "0", endFs: ns(410), startTick: "0" },
    { pair: 1, window: 0, side: "reference", startFs: ns(360), endFs: ns(410), startTick: "360" },
  ]);
  const prefix = ["#0", "b01 !", "0+", "0%", "#35", "1+"];
  const [terminalReference, terminalCandidate, staggeredReference, staggeredCandidate] = await Promise.all([
    openHistory("terminal-ref", [...prefix, "#380", "b00 !", "#500", "1%"]),
    openHistory("terminal-cand", [...prefix, "#370", "b00 !", "#380", "b01 !", "#500", "1%"]),
    openHistory("staggered-ref", [...prefix, "#380", "b00 !", "#455", "b01 !", "#500", "1%"]),
    openHistory("staggered-cand", [...prefix, "#367", "b00 !", "#378", "b01 !", "#456", "b00 !", "#500", "1%"]),
  ]);
  const terminal = await compare(12, 10, 410, terminalCandidate,
    ["cmpSetSignalPair tb.q", "cmpSetSignalPair tb.stamp"], terminalReference);
  assert.equal(terminal.complete, true);
  assert.deepEqual(ranges(terminal), [
    [ns(372), ns(375), ns(372), ns(375), "01", "00"],
    [ns(384), ns(395), ns(384), ns(395), "00", "01"],
    [ns(408), ns(410), ns(408), ns(410), "00", "01"],
  ]);
  assert.deepEqual(terminal.conditionExhaustions, [
    { pair: 0, window: 0, side: "reference", startFs: ns(35), endFs: ns(410), startTick: "35" },
  ]);
  assert.equal(terminal.differences.at(-1).candidateSampleFs, ns(408));
  const repeated = await compare(10, 8, 440, terminalCandidate,
    ["cmpSetSignalPair tb.q", "cmpSetSignalPair tb.stamp"], terminalReference);
  assert.equal(repeated.complete, true);
  assert.deepEqual(ranges(repeated), [
    [ns(370), ns(373), ns(370), ns(373), "01", "00"],
    [ns(380), ns(389), ns(380), ns(389), "00", "01"],
    [ns(400), ns(405), ns(400), ns(405), "00", "01"],
    [ns(420), ns(421), ns(420), ns(421), "00", "01"],
    [ns(440), ns(437), ns(440), ns(437), "00", "01"],
  ]);
  assert.deepEqual(repeated.conditionExhaustions.map(({ pair, startFs, endFs }) => [pair, startFs, endFs]),
    [[0, ns(35), ns(440)], [1, ns(360), ns(440)]]);
  assert.equal(repeated.differences.at(-1).candidateSampleFs, ns(440));
  const lateReturn = await compare(10, 7, 410, terminalCandidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift 1ns"], terminalReference);
  assert.equal(lateReturn.complete, true);
  assert.deepEqual(ranges(lateReturn), [
    [ns(371), ns(372), ns(370), ns(371), "01", "00"],
    [ns(390), ns(393), ns(389), ns(392), "00", "01"],
    [ns(410), ns(407), ns(409), ns(406), "00", "01"],
  ]);
  assert.deepEqual(lateReturn.conditionExhaustions.map(({ pair, startFs }) => [pair, startFs]),
    [[0, ns(35)], [1, ns(360)]]);
  const beforeResume = await compare(12, 8, 381, terminalCandidate,
    ["cmpSetSignalPair tb.q", "cmpSetSignalPair tb.stamp"], terminalReference);
  assert.equal(beforeResume.complete, true);
  assert.deepEqual(ranges(beforeResume), [[ns(372), ns(373), ns(372), ns(373), "01", "00"]]);
  assert.deepEqual(beforeResume.conditionExhaustions.map(({ pair, startFs }) => [pair, startFs]),
    [[1, ns(35)], [0, ns(35)]]);
  for (const [shift, end] of [[0, 400], [1, 385]]) {
    const staggered = await compare(10, 12, 400, staggeredCandidate,
      [`cmpSetSignalPair tb.q -shift ${shift}ns`], staggeredReference);
    assert.equal(staggered.complete, true);
    assert.deepEqual(ranges(staggered), [
      [ns(370), ns(375), ns(370 - shift), ns(375 - shift), "01", "00"],
      [ns(380), ns(end), ns(380 - shift), ns(end - shift), "00", "01"],
    ]);
  }
  const held = await compare(10, 12, 400, heldCandidate);
  assert.equal(held.complete, false);
  assert.match(held.issues[0].reason, /Held or repeated changes/);
  assert.deepEqual(held.conditionExhaustions, fasterReference.conditionExhaustions);
  const gateFirst = await compare(10, 12, 400, candidate,
    ["cmpSetSignalPair tb.gate -shift 1ns", "cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift 1ns"]);
  assert.equal(gateFirst.complete, true);
  assert.deepEqual(gateFirst.differences, []);
  assert.deepEqual(gateFirst.conditionExhaustions, [
    ...fasterReference.conditionExhaustions,
    ...[2, 1].map(pair => ({ pair, window: 0, side: "candidate", startFs: ns(359), endFs: ns(399), startTick: "359" })),
  ]);
  const dataFirst = await compare(10, 12, 400, candidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.gate -shift 1ns"]);
  assert.equal(dataFirst.complete, true);
  assert.deepEqual(ranges(dataFirst), ranges(fasterReference));
  assert.deepEqual(dataFirst.conditionExhaustions, fasterReference.conditionExhaustions);
  const shiftedFirst = await compare(10, 12, 400, candidate,
    ["cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.q -shift 1ns"]);
  assert.equal(shiftedFirst.complete, true);
  assert.equal(shiftedFirst.differences[0].pair, 1);
  assert.deepEqual(ranges(shiftedFirst), ranges(fasterReference));
  assert.deepEqual(shiftedFirst.conditionExhaustions, [
    { ...fasterReference.conditionExhaustions[0], pair: 1 },
    { pair: 0, window: 0, side: "reference", startFs: ns(360), endFs: ns(400), startTick: "360" },
  ]);
  const [closingReference, closingCandidate] = await Promise.all([
    open("closing-reference", "10", "01", false, true), open("closing-candidate", "01", "10", false, true),
  ]);
  const closes = await compare(10, 12, 400, closingCandidate,
    ["cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.q -shift 1ns"], closingReference);
  assert.equal(closes.complete, true);
  assert.deepEqual(ranges(closes), ranges(fasterReference).slice(0, 1));
  assert.deepEqual(closes.conditionExhaustions, [shiftedFirst.conditionExhaustions[1]]);

  const reopen = (side, pulse, pending, opens, changes = 455) => openHistory(side, [
    "#0", "b00 !", "1+", "0%", "#370", "b" + pulse + " !", "#375", "b00 !",
    "#445", "0+", "#" + opens, "1+", "#" + changes, "b" + pending + " !", "#500", "1%",
  ]);
  const [reopenedReference, reopenedCandidate, laterCandidate] = await Promise.all([
    reopen("reopened-ref", "10", "01", 450), reopen("reopened-cand", "01", "10", 450),
    reopen("reopened-cand-late", "01", "10", 453),
  ]);
  const reopenComparison = (stop, source = reopenedCandidate) => compare(12, 10, stop, source, [
    "cmpSetSignalPair tb.q -shift -1ns", "cmpSetSignalPair tb.stamp -shift -1ns",
  ], reopenedReference);
  const exhaustionRanges = report => report.conditionExhaustions.map(row => [row.pair, row.side, row.startFs, row.endFs]);
  const openFirstGate = (side, pulse) => openHistory(side, [
    "#0", "b00 !", "0+", "0%", "#37", "1+", "#407", "b" + pulse + " !",
    "#412", "b00 !", "#537", "1%",
  ]);
  const [initialReference, initialCandidate] = await Promise.all([
    openFirstGate("initial-ref", "10"), openFirstGate("initial-cand", "01"),
  ]);
  const initial = await compare(12, 10, 437, initialCandidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift 1ns"], initialReference, 37);
  assert.equal(initial.complete, true);
  assert.deepEqual(ranges(initial), [[ns(409), ns(362), ns(408), ns(361), "10", "01"]]);
  assert.deepEqual(exhaustionRanges(initial), [
    [1, "reference", ns(37), ns(437)], [0, "reference", ns(37), ns(437)],
  ]);
  const shortInitialPairs = ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift 1ns"];
  const shortFirstAperture = await compare(10, 12, 49, initialCandidate, shortInitialPairs, initialReference, 37);
  assert.equal(shortFirstAperture.complete, true);
  assert.deepEqual(shortFirstAperture.conditionExhaustions, []);
  assert.deepEqual(ranges(shortFirstAperture), [
    [ns(47), ns(49), ns(46), ns(48), "00", "01"],
    [ns(47), ns(49), ns(46), ns(48), "0", "1"],
  ]);
  const shortSecondAperture = await compare(10, 12, 62, initialCandidate, shortInitialPairs, initialReference, 37);
  assert.equal(shortSecondAperture.complete, true);
  assert.deepEqual(exhaustionRanges(shortSecondAperture), [[1, "reference", ns(37), ns(62)]]);
  assert.deepEqual(ranges(shortSecondAperture), [[ns(47), ns(62), ns(46), ns(61), "00", "01"]]);
  assert.deepEqual(shortSecondAperture.firstDifference.nativeOutOfWindowValues, [{
    side: "candidate", anchorFs: ns(46), anchorValue: "00", reportedValue: "01",
    windowEndFs: ns(61), recordedFs: ns(407),
  }]);
  const mixedShort = await compare(10, 12, 62, initialCandidate,
    ["cmpSetSignalPair tb.stamp -shift -1ns", "cmpSetSignalPair tb.q -shift 1ns"], initialReference, 37);
  assert.equal(mixedShort.complete, true);
  assert.equal(mixedShort.firstDifference.pair, 1);
  assert.deepEqual(ranges(mixedShort), [[ns(47), ns(62), ns(46), ns(61), "00", "01"]]);
  assert.deepEqual(exhaustionRanges(mixedShort), [[0, "reference", ns(37), ns(62)]]);
  const mixedFourthCycle = await compare(12, 10, 85, initialCandidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift -1ns"], initialReference, 37);
  assert.equal(mixedFourthCycle.complete, true);
  assert.deepEqual(ranges(mixedFourthCycle), [
    [ns(49), ns(72), ns(48), ns(71), "00", "01"],
    [ns(85), ns(82), ns(84), ns(81), "00", "01"],
  ]);
  assert.deepEqual(exhaustionRanges(mixedFourthCycle), [[1, "reference", ns(37), ns(85)]]);
  const mixedAtRecordingStart = await compare(12, 10, 25, candidate,
    ["cmpSetSignalPair tb.stamp", "cmpSetSignalPair tb.q -shift 1ns"], reference, 0);
  assert.equal(mixedAtRecordingStart.complete, true);
  assert.deepEqual(mixedAtRecordingStart.differences, []);
  assert.deepEqual(exhaustionRanges(mixedAtRecordingStart), [[1, "reference", ns(1), ns(25)]]);
  const shortPulse = (name, raisesAt, value, returnsAt) => openHistory(name, [
    "#0", "b00 !", "0+", "0%", "#37", "1+",
    "#" + raisesAt, "b" + value + " !", "#" + returnsAt, "b00 !", "#137", "1%",
  ]);
  const [initialPulseReference, initialPulseCandidate] = await Promise.all([
    shortPulse("initial-pulse-ref", 45, "10", 48),
    shortPulse("initial-pulse-cand", 48, "01", 52),
  ]);
  const latchedShort = await compare(10, 12, 49, initialPulseCandidate,
    ["cmpSetSignalPair tb.q", "cmpSetSignalPair tb.stamp -shift -1ns"], initialPulseReference, 37);
  assert.equal(latchedShort.complete, true);
  assert.deepEqual(latchedShort.conditionExhaustions, []);
  assert.deepEqual(ranges(latchedShort), [[ns(47), ns(49), ns(47), ns(49), "10", "00"]]);
  const [referenceChanges, candidateHeld] = await Promise.all([
    openHistory("initial-reference-changes", [
      "#0", "b00 !", "0+", "0%", "#37", "1+", "#45", "b10 !", "#127", "b01 !", "#137", "1%",
    ]),
    openHistory("initial-candidate-held", [
      "#0", "b00 !", "0+", "0%", "#37", "1+", "#127", "b10 !", "#137", "1%",
    ]),
  ]);
  const laterPending = await compare(12, 10, 62, candidateHeld,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp"], referenceChanges, 37);
  assert.equal(laterPending.complete, true);
  assert.deepEqual(laterPending.conditionExhaustions, []);
  assert.deepEqual(ranges(laterPending), [
    [ns(49), ns(52), ns(48), ns(51), "10", "00"],
    [ns(61), ns(62), ns(60), ns(61), "01", "00"],
  ]);
  assert.deepEqual(laterPending.differences[1].nativeOutOfWindowValues, [{
    side: "reference", anchorFs: ns(61), anchorValue: "10", reportedValue: "01",
    windowEndFs: ns(62), recordedFs: ns(127),
  }]);
  const mixedUnequalAtRecordingStart = await compare(12, 10, 43, candidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp"], reference, 0);
  assert.equal(mixedUnequalAtRecordingStart.complete, true);
  assert.deepEqual(exhaustionRanges(mixedUnequalAtRecordingStart), [
    [1, "reference", ns(0), ns(43)], [0, "reference", ns(1), ns(43)],
  ]);
  const mixedUnequalAfterOpening = await compare(12, 10, 93, initialCandidate,
    ["cmpSetSignalPair tb.q -shift 1ns", "cmpSetSignalPair tb.stamp -shift -1ns"], initialReference, 37);
  assert.equal(mixedUnequalAfterOpening.complete, true);
  assert.deepEqual(exhaustionRanges(mixedUnequalAfterOpening), [
    [1, "reference", ns(37), ns(93)], [0, "reference", ns(37), ns(93)],
  ]);
  assert.deepEqual(ranges(mixedUnequalAfterOpening), [
    [ns(49), ns(72), ns(48), ns(71), "00", "01"],
    [ns(85), ns(90), ns(84), ns(89), "00", "01"],
  ]);
  const earlierCandidate = await compare(12, 10, 62, initialCandidate,
    ["cmpSetSignalPair tb.q -shift -2ns", "cmpSetSignalPair tb.stamp -shift -2ns"], initialReference, 37);
  assert.equal(earlierCandidate.complete, true);
  assert.deepEqual(earlierCandidate.differences, []);
  assert.deepEqual(exhaustionRanges(earlierCandidate), [[1, "candidate", ns(39), ns(64)]]);
  const pendingAtInitialGate = await compare(12, 10, 437, initialCandidate,
    ["cmpSetSignalPair tb.stamp -shift 1ns", "cmpSetSignalPair tb.q -shift 1ns"], initialReference, 37);
  assert.equal(pendingAtInitialGate.complete, true);
  assert.deepEqual(ranges(pendingAtInitialGate).slice(0, 2), [
    [ns(49), ns(72), ns(48), ns(71), "0", "1"],
    [ns(85), ns(92), ns(84), ns(91), "0", "1"],
  ]);
  assert.deepEqual(pendingAtInitialGate.differences[0].nativeOutOfWindowValues, [{
    side: "candidate", anchorFs: ns(48), anchorValue: "0", reportedValue: "1",
    windowEndFs: ns(436), recordedFs: ns(537),
  }]);
  const skewedReopen = await reopenComparison(400, laterCandidate);
  assert.equal(skewedReopen.complete, true);
  assert.deepEqual(ranges(skewedReopen), [
    [ns(372), ns(375), ns(373), ns(376), "10", "01"],
    [ns(450), ns(400), ns(451), ns(401), "01", "00"],
  ]);
  assert.deepEqual(skewedReopen.differences[1].nativeOutOfWindowValues, [{
    side: "reference", anchorFs: ns(450), anchorValue: "00", reportedValue: "01",
    windowEndFs: ns(400), recordedFs: ns(455),
  }]);
  assert.deepEqual(exhaustionRanges(skewedReopen), [
    [1, "candidate", ns(361), ns(401)], [0, "reference", ns(450), ns(400)],
  ]);
  const equalCounts = await reopenComparison(398);
  assert.equal(equalCounts.complete, true);
  assert.deepEqual(exhaustionRanges(equalCounts), [[1, "candidate", ns(361), ns(399)]]);
  const closesAtSelectionEnd = await reopenComparison(444);
  assert.equal(closesAtSelectionEnd.complete, true);
  assert.deepEqual(ranges(closesAtSelectionEnd).slice(1), [444, 425, 405].map(end =>
    [ns(450), ns(end), ns(451), ns(end + 1), "01", "00"]));
  assert.deepEqual(exhaustionRanges(closesAtSelectionEnd), [
    [1, "candidate", ns(361), ns(445)], [0, "reference", ns(450), ns(444)],
  ]);
  const changesAtReopen = await reopen("reopened-ref-edge", "10", "01", 450, 450);
  const atAnchor = await compare(12, 10, 400, reopenedCandidate,
    ["cmpSetSignalPair tb.q -shift -1ns"], changesAtReopen);
  const recorded = {
    anchorFs: ns(450), anchorValue: "01", reportedValue: "01", windowEndFs: ns(400), recordedFs: ns(450),
  };
  assert.deepEqual(atAnchor.differences[1].nativeOutOfWindowValues, [{ side: "reference", ...recorded }]);
  assert.deepEqual(await nativeOutOfWindowValue(changesAtReopen, "tb.q", BigInt(ns(450)),
    BigInt(ns(400)), "01", operation()), recorded);
  const reportFile = path.join(directory, "reopened.nce");
  await writeFile(reportFile, [
    '011 1 F `` "R" 20ns 20ns 0ns T 12ns 0ns 5ns T `G:"tb.gate"`',
    '011 2 F `` "R" 20ns 20ns 0ns T 10ns 0ns 5ns T `S:"tb.gate"`',
    "010 3 F F 1000 100 F F 0ns 0ns -1ns 1 360ns 400ns 2 2",
    '500 "reopened-ref-edge.vcd" "reopened-cand.vcd" 1n 1n 1 1 2',
    "533 450ns -50ns T `/tb/q[1:0]` 3 1 2",
    "510 450ns 451ns -50ns -50ns `/tb/q[1:0]` `/tb/q[1:0]` 3 1 2 01 00",
  ].join("\n"));
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }),
    () => {},
  );
  const imported = await runner.runNativeReport(reportFile, operation());
  assert.equal(imported.conditionExhaustions[0].window, 0);
  assert.equal(imported.firstDifference.window, 0);
  assert.deepEqual(imported.firstDifference.nativeOutOfWindowValues, [{ side: "reference", ...recorded }]);

  const archive = path.join(directory, "archived.nce");
  const left = path.join(directory, "reference.vcd");
  const right = path.join(directory, "candidate.vcd");
  await writeFile(archive, [
    '100 "missing.ncr" 0 0',
    '011 1 F `` "R" 20ns 20ns 0ns T 10ns 0ns 5ns T `G:"tb.gate"`',
    '011 2 F `` "R" 20ns 20ns 0ns T 12ns 0ns 5ns T `S:"tb.gate"`',
    "010 3 F F 1000 100 F F 0ns 0ns 1ns 1 360ns 400ns 2 2",
    "010 4 F F 1000 100 F F 0ns 0ns 1ns 1 360ns 456ns 2 2",
    "010 5 F F 1000 100 F F 0ns 0ns 0ns 1 360ns 400ns 2 2",
    '500 "reference.vcd" "candidate.vcd" 1n 1n 1 1 4',
    "510 390ns 389ns 10ns 10ns `/tb/q[1:0]` `/tb/q[1:0]` 3 1 2 00 10",
    "510 390ns 389ns 11ns 11ns `/tb/q[1:0]` `/tb/q[1:0]` 3 1 2 00 10",
    "510 390ns 389ns 66ns 66ns `/tb/q[1:0]` `/tb/q[1:0]` 4 1 2 00 10",
    "510 390ns 390ns 5ns 5ns `/tb/q[1:0]` `/tb/q[1:0]` 5 1 2 00 10",
  ].join("\n"));
  const archiveEvidence = [{ side: "candidate", anchorFs: ns(389), anchorValue: "00", reportedValue: "10",
    windowEndFs: ns(399), recordedFs: ns(455) }];
  const archiveResult = (await runner.regressionInput(archive, left, right, operation())).result;
  assert.deepEqual(archiveResult.firstDifference.nativeOutOfWindowValues, archiveEvidence);
  assert.deepEqual(archiveResult.differences.map(row => row.nativeOutOfWindowValues),
    [archiveEvidence, archiveEvidence, undefined, [{ ...archiveEvidence[0], anchorFs: ns(390), windowEndFs: ns(400) }]]);
  assert.ok(archiveResult.differences.every(row => row.candidateSampleFs === undefined));
});

test("nCompare clock and period triggers retain the exhausted side and its local clock", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-mixed-trigger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, candidate) => {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 ! clk $end", "$var wire 1 % q $end", "$var wire 1 & gate $end", "$var wire 1 + late $end",
      "$upscope $end", "$enddefinitions $end",
      "#0", "0!", "0%", "1&", "0+", "#8", ...(candidate ? ["1%"] : []),
      "#12", "1!", "#13", "1+", "#16", "0!", "#24", "1!", "#28", "0!", "#40", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate] = await Promise.all([open("left", false), open("right", true)]);
  const rule = path.join(directory, "mixed.ncr");
  const commands = [
    "cmpOpenFsdb left.vcd right.vcd", "cmpSetCmpOption -time (0ns,40ns)",
    "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 2ns -hold 3ns",
    "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 7ns -width 2ns",
    "cmpSetSignalPair tb.q", "cmpCompare",
  ];
  await writeFile(rule, commands.join("\n"));
  const mixed = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.deepEqual(mixed.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]),
  [["24000000", "27000000", "17000000", "19000000"]]);
  assert.deepEqual(mixed.conditionExhaustions.map(row => [row.side, row.startTick]), [["reference", "24"]]);

  commands[2] = "cmpSetCmpTrigger -clock tb.clk -setup 2ns -hold 3ns";
  await writeFile(rule, commands.join("\n"));
  const saved = path.join(directory, "stacked.waveproj");
  await saveComparisonProject(saved, await readNCompareRule(rule));
  const project = await readComparisonProject(saved);
  assert.equal(project.trigger.candidate.clockFilter.clock, "tb.clk");
  const stacked = await compareWaveforms(reference, candidate, project, operation());
  assert.equal(stacked.complete, true);
  assert.deepEqual(stacked.differences, []);
  assert.deepEqual(stacked.conditionExhaustions, [{
    pair: 0, window: 0, side: "candidate", startFs: "24000000", endFs: "40000000", startTick: "24",
  }]);

  commands[1] = "cmpSetCmpOption -time (8ns,18ns) (20ns,40ns)";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  await writeFile(rule, commands.join("\n"));
  const selected = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(selected.complete, true);
  assert.deepEqual(selected.differences.map(row =>
    [row.window, row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    [0, "12000000", "15000000", "12000000", "12000000"],
    [1, "24000000", "27000000", "24000000", "24000000"],
  ]);
  assert.deepEqual(selected.conditionExhaustions, []);
  assert.equal(selected.alignment.referenceCycles, 2);
  assert.equal(selected.alignment.candidateCycles, 2);
  assert.deepEqual(selected.alignment.unpairedTriggerSamples, { reference: 0, candidate: 0 });

  commands[1] = "cmpSetCmpOption -time (0ns,18ns) (20ns,40ns)";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 12ns -delay 2ns -width 2ns";
  await writeFile(rule, commands.join("\n"));
  const exhausted = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(exhausted.complete, true);
  assert.deepEqual(exhausted.differences, []);
  assert.deepEqual(exhausted.conditionExhaustions, [{
    pair: 0, window: 0, side: "candidate", startFs: "12000000", endFs: "18000000", startTick: "12",
  }]);

  commands[1] = "cmpSetCmpOption -time (0ns,40ns)";
  commands.splice(4, 0, 'cmpSetCmpTrigger -when {"tb.gate"}');
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 4ns -width 0ns";
  await writeFile(rule, commands.join("\n"));
  const { ncompareRule, ...gatedOptions } = await readNCompareRule(rule);
  assert.equal(ncompareRule, rule);
  const gated = await compareWaveforms(reference, candidate, gatedOptions, operation());
  assert.equal(gated.complete, true);
  assert.deepEqual(gated.differences.map(row => [row.startFs, row.endFsExclusive]), [["22000000", "27000000"]]);
  assert.deepEqual(gated.conditionExhaustions, stacked.conditionExhaustions);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands[5] = "cmpSetSignalPair tb.q -shift 2ns";
  await writeFile(rule, commands.join("\n"));
  const shifted = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(shifted.complete, true);
  assert.deepEqual(shifted.conditionExhaustions, []);
  assert.deepEqual(shifted.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["12000000", "27000000", "10000000", "25000000"],
  ]);

  commands[5] = "cmpSetSignalPair tb.q";
  commands.splice(4, 1,
    'cmpSetCmpTrigger GOLDEN -when {"tb.late"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.gate"}');
  await writeFile(rule, commands.join("\n"));
  const partiallyEnabled = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(partiallyEnabled.complete, true);
  assert.deepEqual(partiallyEnabled.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["22000000", "27000000"],
  ]);
  assert.deepEqual(partiallyEnabled.conditionExhaustions.map(row => [row.side, row.startTick]), [["reference", "24"]]);
});

test("nCompare reports exhaustion and held differences for cycle-filtered clocks", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-short-clock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, shorter, fullClock = !shorter, extraClocks = 0, recordingEnd = 55 + extraClocks * 10) => {
    const filename = path.join(directory, name + ".vcd");
    const tail = Array.from({ length: Math.max(extraClocks, Math.floor((recordingEnd - 55) / 10)) }, (_, index) => {
      const edge = 52 + index * 10;
      const early = String(index % 2);
      const clock = index < extraClocks ? [`#${edge}`, "1!", `#${edge + 4}`, "0!"] : [];
      return [`#${edge - 4}`, early + "A", String(1 - Number(early)) + "B", ...clock];
    }).flat();
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 ! clk $end", "$var wire 1 % data $end", "$var wire 1 & gate $end",
      "$var wire 1 + held $end", "$var wire 1 * pulse $end",
      "$var wire 1 A early $end", "$var wire 1 B late $end",
      "$var wire 1 C burst $end", "$var wire 1 D tail $end", "$var wire 1 E aperture $end",
      "$var wire 1 F reopen_pulse $end",
      "$var wire 1 G skipped_clock_pulse $end", "$var wire 1 H skipped_clock_tail $end",
      "$var wire 1 I overlapping_gate $end",
      "$var wire 2 J opening_data [1:0] $end",
      "$upscope $end", "$enddefinitions $end",
      "#0", "0!", "0%", "1&", "0+", "0*", "1A", "0B", "0C", "0D", "0E", "0F", "0G", "0H", "0I", "b00 J",
      ...(shorter ? ["#1", "1+"] : []),
      "#2", "1!", ...(shorter ? fullClock ? ["#5", "1E"] : [] : ["#5", "1C"]), "#6", "0!",
      ...(shorter ? [] : ["#7", "0C"]), "#8", "0A", "1B", "1I",
      ...(fullClock ? ["#10", ...(shorter ? ["1G", "0G", "b01 J", "b10 J"] : ["b11 J"])] : []),
      ...(shorter ? ["#11", "1*", "0*"] : []),
      "#12", "1!", "#16", "0!", "#18", "1A", "0B", ...(shorter && fullClock ? ["1F", "0F"] : []),
      ...(shorter && fullClock ? ["#20", "1G", "0G"] : []),
      ...(shorter && fullClock ? ["#21", "0E"] : []), "#22", "1!",
      ...(shorter ? ["#23", "1*", "0*", ...(fullClock ? ["1F", "0F"] : [])] : []), "#24", "0I", "#26", "0!",
      "#28", "0A", "1B", "1I",
      ...(shorter && fullClock ? ["#30", "1H", "0H"] : []),
      ...(fullClock ? ["#32", "1!", "#36", "0!"] : []), "#38", "1A", "0B",
      ...(shorter && fullClock ? ["1F", "0F"] : []),
      ...(shorter ? ["#39", "1%", "0%", ...(fullClock ? ["1D", "1E"] : [])] : []),
      ...(shorter && fullClock ? ["#40", "1G", "0G"] : []),
      ...(fullClock ? ["#42", "1!", "#44", "0I", "#46", "0!"] : []),
      ...tail, `#${recordingEnd}`, "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [reference, candidate] = await Promise.all([open("left", false), open("right", true)]);
  const rule = path.join(directory, "clock-tail.ncr");
  const commands = [
    "cmpOpenFsdb left.vcd right.vcd", "cmpSetCmpOption -time (0ns,55ns) -glitch F",
    "cmpSetCmpTrigger -clock tb.clk -trigger R -setup 2ns -hold 3ns",
    "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger -when {"tb.gate"}',
    "cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.data", "cmpCompare",
  ];
  await writeFile(rule, commands.join("\n"));
  const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startTick, row.endFs]), [
    ["candidate", "22", "55000000"], ["candidate", "39", "55000000"],
  ]);

  const gatedCandidate = await open("right-long", true, true);
  const gatedRule = path.join(directory, "gated-clock-tail.ncr");
  await writeFile(gatedRule, [
    "cmpOpenFsdb left.vcd right-long.vcd", "cmpSetCmpOption -time (0ns,55ns) -glitch T",
    commands[2], commands[3],
    'cmpSetCmpTrigger GOLDEN -when {"tb.gate"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.early"}',
    "cmpSetSignalPair tb.gate", "cmpCompare",
  ].join("\n"));
  const gated = await compareWaveforms(reference, gatedCandidate, await readNCompareRule(gatedRule), operation());
  assert.equal(gated.complete, true);
  assert.deepEqual(gated.differences, []);
  assert.deepEqual(gated.conditionExhaustions.map(row => [row.side, row.startTick, row.endFs]),
    [["candidate", "42", "55000000"]]);

  const gatedCommands = (await readFile(gatedRule, "utf8")).replace("cmpSetSignalPair tb.gate",
    "cmpSetSignalPair tb.reopen_pulse");
  await writeFile(gatedRule, gatedCommands);
  const reopened = await compareWaveforms(reference, gatedCandidate, await readNCompareRule(gatedRule), operation());
  assert.equal(reopened.complete, true);
  assert.deepEqual(reopened.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["18000000", "25000000"], ["38000000", "35000000"],
  ]);
  assert.deepEqual(reopened.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "42"]]);

  const skipCommands = [
    "cmpOpenFsdb left.vcd right-long.vcd", "cmpSetCmpOption -time (0ns,55ns) -glitch T",
    commands[2], "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger GOLDEN -when {"tb.late"}', 'cmpSetCmpTrigger SECONDARY -when {"tb.gate"}',
  ];
  const compareSkipped = async signals => {
    await writeFile(gatedRule, [...skipCommands, ...signals.map(signal => "cmpSetSignalPair " + signal), "cmpCompare"].join("\n"));
    return compareWaveforms(reference, gatedCandidate, await readNCompareRule(gatedRule), operation());
  };
  const skippedTail = await compareSkipped(["tb.skipped_clock_tail"]);
  assert.equal(skippedTail.complete, true);
  assert.deepEqual(skippedTail.differences.map(row => [row.startFs, row.endFsExclusive]), [["30000000", "38000000"]]);
  const skippedGroup = await compareSkipped(["tb.skipped_clock_pulse", "tb.skipped_clock_tail"]);
  assert.equal(skippedGroup.complete, true);
  assert.deepEqual(skippedGroup.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["10000000", "25000000"], ["30000000", "35000000"],
  ]);
  assert.deepEqual(skippedGroup.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "32"], [0, "reference", "42"],
  ]);

  skipCommands[4] = 'cmpSetCmpTrigger GOLDEN -when {"tb.overlapping_gate"}';
  const overlappingGate = await compareSkipped(["tb.skipped_clock_pulse", "tb.skipped_clock_tail"]);
  assert.equal(overlappingGate.complete, true);
  assert.deepEqual(overlappingGate.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["10000000", "20000000"], ["20000000", "20000000"], ["30000000", "35000000"],
  ]);
  assert.deepEqual(overlappingGate.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [0, "candidate", "42"], [1, "candidate", "42"],
  ]);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 4ns -width 0ns";
  await writeFile(rule, commands.join("\n"));
  const missed = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(missed.complete, true);
  assert.deepEqual(missed.differences, []);
  assert.deepEqual(missed.conditionExhaustions.map(row => [row.side, row.startTick, row.endFs]), [
    ["candidate", "22", "55000000"], ["candidate", "22", "55000000"],
  ]);

  commands[4] = 'cmpSetCmpTrigger GOLDEN -when {"tb.gate" == 0}';
  commands.splice(5, 0, 'cmpSetCmpTrigger SECONDARY -when {"tb.gate"}');
  await writeFile(rule, commands.join("\n"));
  const inactive = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(inactive.complete, true);
  assert.deepEqual(inactive.differences, []);
  assert.deepEqual(inactive.conditionExhaustions, []);

  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 20ns -delay 2ns -width 2ns";
  commands.splice(4, commands.length - 4, 'cmpSetCmpTrigger -when {"tb.gate"}',
    "cmpSetSignalPair tb.held", "cmpCompare");
  await writeFile(rule, commands.join("\n"));
  const sparse = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(sparse.complete, true);
  assert.deepEqual(sparse.conditionExhaustions, []);
  assert.deepEqual(sparse.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["1000000", "15000000"], ["40000000", "25000000"],
  ]);

  commands[0] = "cmpOpenFsdb right.vcd left.vcd";
  commands[1] = "cmpSetCmpOption -time (0ns,55ns) -glitch T";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 2ns -width 2ns";
  commands[5] = "cmpSetSignalPair tb.pulse";
  await writeFile(rule, commands.join("\n"));
  const pulses = await compareWaveforms(candidate, reference, await readNCompareRule(rule), operation());
  assert.equal(pulses.complete, true);
  assert.deepEqual(pulses.conditionExhaustions, []);
  assert.deepEqual(pulses.differences.map(row => [row.startFs, row.endFsExclusive, row.orderedChanges]), [
    ["11000000", "11000000", { reference: ["1", "0"], candidate: [] }],
    ["23000000", "23000000", { reference: ["1", "0"], candidate: [] }],
  ]);

  commands[0] = "cmpOpenFsdb left.vcd right.vcd";
  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 30ns -delay 2ns -width 2ns";
  commands.splice(5, 1, "cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.pulse");
  await writeFile(rule, commands.join("\n"));
  const group = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(group.complete, true);
  assert.deepEqual(group.differences, []);
  assert.deepEqual(group.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "32"], [0, "reference", "42"],
  ]);

  commands[1] = "cmpSetCmpOption -time (0ns,31ns) -glitch F";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 30ns -delay 2ns -width 2ns";
  commands[6] = "cmpSetSignalPair tb.data";
  await writeFile(rule, commands.join("\n"));
  const single = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(single.complete, true);
  assert.deepEqual(single.differences, []);
  assert.deepEqual(single.conditionExhaustions.map(row => [row.pair, row.side, row.startTick, row.endFs]), [
    [0, "candidate", "22", "31000000"],
    [1, "candidate", "39", "31000000"],
  ]);

  commands[1] = "cmpSetCmpOption -time (0ns,55ns) -glitch T";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands.splice(4, commands.length - 4,
    'cmpSetCmpTrigger GOLDEN -when {"tb.early"}', 'cmpSetCmpTrigger SECONDARY -when {"tb.late"}',
    "cmpSetSignalPair tb.held", "cmpCompare");
  await writeFile(rule, commands.join("\n"));
  const alternating = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(alternating.complete, true);
  assert.deepEqual(alternating.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["10000000", "18000000"],
  ]);
  assert.deepEqual(alternating.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "22"]]);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 2ns -width 2ns";
  await writeFile(rule, commands.join("\n"));
  const mutedComplement = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(mutedComplement.complete, true);
  assert.deepEqual(mutedComplement.differences, []);
  assert.deepEqual(mutedComplement.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "22"]]);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 12ns -width 2ns";
  await writeFile(rule, commands.join("\n"));
  const retainedComplement = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(retainedComplement.complete, true);
  assert.deepEqual(retainedComplement.differences, alternating.differences);
  assert.deepEqual(retainedComplement.conditionExhaustions, alternating.conditionExhaustions);

  commands.splice(6, 1, "cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.held");
  await writeFile(rule, commands.join("\n"));
  const retainedGroup = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(retainedGroup.complete, true);
  assert.deepEqual(retainedGroup.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [1, "10000000", "15000000"],
  ]);
  assert.deepEqual(retainedGroup.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "candidate", "12"], [0, "candidate", "22"],
  ]);

  const partialClockRule = path.join(directory, "partial-clock.ncr");
  await writeFile(partialClockRule, [
    "cmpOpenFsdb left.vcd right-long.vcd", commands[1], commands[2],
    "cmpSetCmpTrigger GOLDEN -cycle 30ns -delay 2ns -width 2ns", commands[4], commands[5],
    "cmpSetSignalPair tb.held", "cmpSetSignalPair tb.skipped_clock_pulse", "cmpSetSignalPair tb.opening_data", "cmpCompare",
  ].join("\n"));
  const partialClock = await compareWaveforms(reference, gatedCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(partialClock.complete, true);
  assert.deepEqual(partialClock.differences.map(row =>
    [row.pair, row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.orderedChanges]), [
    [0, "10000000", "8000000", "0", "1", undefined],
    [1, "10000000", "5000000", "0", "1", { reference: [], candidate: ["1", "0"] }],
    [2, "10000000", "5000000", "11", "01", { reference: ["11"], candidate: ["01", "10"] }],
  ]);
  assert.deepEqual(partialClock.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "2"], [2, "reference", "2"], [0, "reference", "42"],
  ]);

  const [longReference, longCandidate] = await Promise.all([
    open("longer-left", false, true, 10), open("longer-right", true, true, 10),
  ]);
  await writeFile(partialClockRule, [
    "cmpOpenFsdb longer-left.vcd longer-right.vcd", "cmpSetCmpOption -time (0ns,155ns) -glitch T", commands[2],
    "cmpSetCmpTrigger GOLDEN -cycle 30ns -delay 2ns -width 2ns", commands[4], commands[5],
    "cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.held", "cmpCompare",
  ].join("\n"));
  const repeatedRetained = await compareWaveforms(longReference, longCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(repeatedRetained.complete, true);
  assert.deepEqual(repeatedRetained.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [1, "10000000", "35000000"], [1, "120000000", "75000000"],
  ]);
  assert.deepEqual(repeatedRetained.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "122"], [0, "reference", "142"],
  ]);

  const retainedClockRules = await readFile(partialClockRule, "utf8");
  await writeFile(partialClockRule, retainedClockRules.replace("(0ns,155ns)", "(8ns,155ns)"));
  const movedSelection = await compareWaveforms(longReference, longCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(movedSelection.complete, true);
  assert.deepEqual(movedSelection.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [1, "40000000", "35000000"],
  ]);
  assert.deepEqual(movedSelection.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "102"], [0, "reference", "142"],
  ]);

  const movedAndShiftedRules = retainedClockRules.replace("(0ns,155ns)", "(8ns,155ns)")
    .replace("cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.gate -shift 2ns")
    .replace("cmpSetSignalPair tb.held", "cmpSetSignalPair tb.held -shift 2ns");
  await writeFile(partialClockRule, movedAndShiftedRules);
  const movedAndShifted = await compareWaveforms(longReference, longCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(movedAndShifted.complete, true);
  assert.deepEqual(movedAndShifted.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [["40000000", "37000000", "38000000", "35000000"]]);
  assert.deepEqual(movedAndShifted.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "102"], [0, "reference", "142"],
  ]);

  await writeFile(partialClockRule, [
    "cmpOpenFsdb longer-left.vcd longer-right.vcd", "cmpSetCmpOption -time (8ns,155ns) -glitch T",
    commands[2], "cmpSetCmpTrigger GOLDEN -cycle 30ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger -when {"tb.gate"}',
    "cmpSetSignalPair tb.gate -shift 2ns", "cmpSetSignalPair tb.held -shift 2ns", "cmpCompare",
  ].join("\n"));
  const continuouslyEnabled = await compareWaveforms(longReference, longCandidate,
    await readNCompareRule(partialClockRule), operation());
  assert.equal(continuouslyEnabled.complete, true);
  assert.deepEqual(continuouslyEnabled.differences.map(row => [
    row.pair, row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [
    [1, "12000000", "27000000", "10000000", "25000000"],
    [1, "70000000", "47000000", "68000000", "45000000"],
    [1, "130000000", "67000000", "128000000", "65000000"],
  ]);
  assert.deepEqual(continuouslyEnabled.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "reference", "132"], [0, "reference", "142"],
  ]);

  const [shortShiftedPeer, equalPeer] = await Promise.all([
    open("short-shifted-peer", true, true, 0, 155), open("equal-shifted-peer", true, true, 1, 155),
  ]);
  const shiftedRule = await readNCompareRule(partialClockRule);
  const peerExhausted = await compareWaveforms(longReference, shortShiftedPeer, shiftedRule, operation());
  assert.equal(peerExhausted.complete, true);
  assert.deepEqual(peerExhausted.differences.map(row => [row.startFs, row.endFsExclusive]),
    [["12000000", "27000000"], ["70000000", "47000000"]]);
  assert.deepEqual(peerExhausted.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]),
    [[0, "candidate", "42"], [1, "candidate", "42"]]);
  const equalCount = await compareWaveforms(longReference, equalPeer, shiftedRule, operation());
  assert.equal(equalCount.complete, true);
  assert.deepEqual(equalCount.differences.map(row => [row.startFs, row.endFsExclusive]),
    [["12000000", "27000000"], ["70000000", "47000000"], ["130000000", "57000000"]]);
  assert.deepEqual(equalCount.conditionExhaustions, []);

  const shortPeer = await open("shorter-peer", true, true, 0, 155);
  const peerExhaustionRules = retainedClockRules.replace("longer-right.vcd", "shorter-peer.vcd");
  await writeFile(partialClockRule, peerExhaustionRules);
  const peerExhaustion = await compareWaveforms(longReference, shortPeer, await readNCompareRule(partialClockRule), operation());
  assert.equal(peerExhaustion.complete, true);
  assert.deepEqual(peerExhaustion.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [1, "10000000", "35000000"],
  ]);
  assert.deepEqual(peerExhaustion.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "candidate", "32"], [0, "candidate", "42"],
  ]);

  await writeFile(partialClockRule, [
    commands[0], commands[1], commands[2], "cmpSetCmpTrigger GOLDEN -cycle 20ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger GOLDEN -when {"tb.gate"}', 'cmpSetCmpTrigger SECONDARY -when {"tb.late"}',
    "cmpSetSignalPair tb.gate", "cmpSetSignalPair tb.held", "cmpCompare",
  ].join("\n"));
  const shortGatedClock = await compareWaveforms(reference, candidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(shortGatedClock.complete, true);
  assert.deepEqual(shortGatedClock.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [1, "10000000", "15000000"],
  ]);
  assert.deepEqual(shortGatedClock.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [1, "candidate", "12"], [0, "candidate", "22"],
  ]);

  const earlyRules = [
    commands[0], commands[1], commands[2], "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger GOLDEN -when {"tb.early"}', 'cmpSetCmpTrigger SECONDARY -when {"tb.gate"}',
    "cmpSetSignalPair tb.held", "cmpCompare",
  ];
  await writeFile(partialClockRule, earlyRules.join("\n"));
  const earlyClock = await compareWaveforms(reference, candidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(earlyClock.complete, true);
  assert.deepEqual(earlyClock.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["1000000", "15000000"], ["40000000", "25000000"],
  ]);
  assert.deepEqual(earlyClock.conditionExhaustions, []);

  earlyRules[3] = "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 2ns -width 2ns";
  await writeFile(partialClockRule, earlyRules.join("\n"));
  const shorterFilteredClock = await compareWaveforms(reference, candidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(shorterFilteredClock.complete, true);
  assert.deepEqual(shorterFilteredClock.differences.map(row => [row.startFs, row.endFsExclusive]), [["1000000", "25000000"]]);
  assert.deepEqual(shorterFilteredClock.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "22"]]);

  const filteredDataRules = [
    "cmpOpenFsdb left.vcd right-long.vcd", commands[1], commands[2],
    "cmpSetCmpTrigger GOLDEN -cycle 20ns -delay 2ns -width 2ns",
    'cmpSetCmpTrigger -when {"tb.gate"}', "cmpSetSignalPair tb.aperture", "cmpCompare",
  ];
  await writeFile(partialClockRule, filteredDataRules.join("\n"));
  const goldenFilteredData = await compareWaveforms(reference, gatedCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(goldenFilteredData.complete, true);
  assert.deepEqual(goldenFilteredData.differences.map(row => [row.startFs, row.endFsExclusive]), [["20000000", "25000000"]]);

  filteredDataRules[3] = "cmpSetCmpTrigger SECONDARY -cycle 20ns -delay 2ns -width 2ns";
  await writeFile(partialClockRule, filteredDataRules.join("\n"));
  const secondaryFilteredData = await compareWaveforms(reference, gatedCandidate, await readNCompareRule(partialClockRule), operation());
  assert.equal(secondaryFilteredData.complete, true);
  assert.deepEqual(secondaryFilteredData.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["10000000", "15000000"], ["20000000", "25000000"],
  ]);
  assert.deepEqual(secondaryFilteredData.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "42"]]);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands[1] = "cmpSetCmpOption -time (0ns,35ns) -glitch T";
  commands.splice(4, commands.length - 4, 'cmpSetCmpTrigger -when {"tb.gate"}',
    "cmpSetSignalPair tb.held -shift 4ns", "cmpCompare");
  await writeFile(rule, commands.join("\n"));
  const separated = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(separated.complete, true);
  assert.deepEqual(separated.conditionExhaustions, []);
  assert.deepEqual(separated.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["10000000", "19000000", "6000000", "15000000"],
    ["30000000", "29000000", "26000000", "25000000"],
  ]);

  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 2ns -width 2ns";
  commands[5] = "cmpSetSignalPair tb.held -shift -7ns";
  await writeFile(rule, commands.join("\n"));
  const narrow = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(narrow.complete, true);
  assert.deepEqual(narrow.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["3000000", "5000000", "10000000", "12000000"],
    ["10000000", "15000000", "17000000", "22000000"],
  ]);
  assert.deepEqual(narrow.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "22"]]);

  commands[1] = "cmpSetCmpOption -time (0ns,25ns) -glitch T";
  commands[5] = "cmpSetSignalPair tb.held -shift -4ns";
  commands.splice(6, 0, "cmpSetSignalPair tb.burst -shift -4ns");
  await writeFile(rule, commands.join("\n"));
  const negativeShift = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(negativeShift.complete, true);
  assert.deepEqual(negativeShift.differences.map(row =>
    [row.pair, row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    [0, "6000000", "15000000", "10000000", "19000000"],
    [1, "6000000", "10000000", "10000000", "14000000"],
  ]);
  assert.deepEqual(negativeShift.conditionExhaustions.map(row => [row.pair, row.side, row.startTick]), [
    [0, "candidate", "22"], [1, "candidate", "22"],
  ]);
  commands.splice(6, 1);

  commands[1] = "cmpSetCmpOption -time (0ns,31ns) -glitch T";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands[5] = "cmpSetSignalPair tb.held -shift 8ns";
  await writeFile(rule, commands.join("\n"));
  const overlap = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
  assert.equal(overlap.complete, true);
  assert.deepEqual(overlap.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["10000000", "25000000", "2000000", "17000000"],
  ]);
  assert.deepEqual(overlap.conditionExhaustions.map(row => [row.side, row.startTick]), [["reference", "22"]]);

  const fullCandidate = await open("right-full", true, true);
  commands[0] = "cmpOpenFsdb left.vcd right-full.vcd";
  commands[1] = "cmpSetCmpOption -time (0ns,55ns) -glitch T";
  commands[5] = "cmpSetSignalPair tb.tail -shift -9ns";
  await writeFile(rule, commands.join("\n"));
  const finalAperture = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(finalAperture.complete, true);
  assert.deepEqual(finalAperture.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["30000000", "34000000", "39000000", "43000000"],
  ]);
  assert.deepEqual(finalAperture.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "39"]]);

  commands.splice(4, commands.length - 4, 'cmpSetCmpTrigger GOLDEN -when {"tb.early"}',
    'cmpSetCmpTrigger SECONDARY -when {"tb.late"}', "cmpSetSignalPair tb.held -shift 6ns", "cmpCompare");
  await writeFile(rule, commands.join("\n"));
  const alternatingShift = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(alternatingShift.complete, true);
  assert.deepEqual(alternatingShift.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["20000000", "21000000", "14000000", "15000000"],
    ["40000000", "41000000", "34000000", "35000000"],
  ]);
  assert.deepEqual(alternatingShift.conditionExhaustions, []);

  commands[1] = "cmpSetCmpOption -time (0ns,25ns) -glitch T";
  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 2ns -width 2ns";
  commands[6] = "cmpSetSignalPair tb.held -shift -7ns";
  await writeFile(rule, commands.join("\n"));
  const boundaryShift = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(boundaryShift.complete, true);
  assert.deepEqual(boundaryShift.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["3000000", "5000000", "10000000", "12000000"],
    ["21000000", "25000000", "28000000", "32000000"],
  ]);
  assert.deepEqual(boundaryShift.conditionExhaustions, []);

  commands[1] = "cmpSetCmpOption -time (0ns,55ns) -glitch T";
  commands[4] = 'cmpSetCmpTrigger GOLDEN -when {"tb.gate"}';
  commands[5] = 'cmpSetCmpTrigger SECONDARY -when {"tb.early"}';
  commands[6] = "cmpSetSignalPair tb.held -shift -6ns";
  await writeFile(rule, commands.join("\n"));
  const asymmetricShift = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(asymmetricShift.complete, true);
  assert.deepEqual(asymmetricShift.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["14000000", "15000000", "20000000", "21000000"],
  ]);
  assert.deepEqual(asymmetricShift.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "42"]]);

  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands[6] = "cmpSetSignalPair tb.held -shift 6ns";
  await writeFile(rule, commands.join("\n"));
  const reopenedShift = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(reopenedShift.complete, true);
  assert.deepEqual(reopenedShift.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["10000000", "11000000", "4000000", "5000000"],
    ["24000000", "35000000", "18000000", "29000000"],
  ]);
  assert.deepEqual(reopenedShift.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "42"]]);

  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 2ns -width 4ns";
  commands[5] = 'cmpSetCmpTrigger SECONDARY -when {"tb.gate"}';
  commands[6] = "cmpSetSignalPair tb.aperture -shift -9ns";
  await writeFile(rule, commands.join("\n"));
  const widerCycle = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(widerCycle.complete, true);
  assert.deepEqual(widerCycle.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["1000000", "6000000"], ["10000000", "12000000"], ["30000000", "33000000"],
  ]);
  assert.deepEqual(widerCycle.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "39"]]);

  commands[1] = "cmpSetCmpOption -time (0ns,42ns) -glitch T";
  commands[3] = "cmpSetCmpTrigger SECONDARY -cycle 10ns -delay 2ns -width 2ns";
  commands[6] = "cmpSetSignalPair tb.aperture -shift 8ns";
  await writeFile(rule, commands.join("\n"));
  const terminalClock = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(terminalClock.complete, true);
  assert.deepEqual(terminalClock.differences.map(row =>
    [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]), [
    ["20000000", "23000000", "12000000", "15000000"],
    ["40000000", "42000000", "32000000", "34000000"],
  ]);
  assert.deepEqual(terminalClock.conditionExhaustions, []);

  commands[1] = "cmpSetCmpOption -time (0ns,55ns) -glitch T";
  commands[2] = "cmpSetCmpTrigger -clock tb.clk -trigger R -setup 1ns -hold 3ns";
  commands[6] = "cmpSetSignalPair tb.aperture -shift -8ns";
  await writeFile(rule, commands.join("\n"));
  const halfWidth = await compareWaveforms(reference, fullCandidate, await readNCompareRule(rule), operation());
  assert.equal(halfWidth.complete, true);
  assert.deepEqual(halfWidth.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["2000000", "5000000"], ["11000000", "13000000"], ["31000000", "34000000"],
  ]);
  assert.deepEqual(halfWidth.conditionExhaustions.map(row => [row.side, row.startTick]), [["candidate", "39"]]);

  commands[0] = "cmpOpenFsdb right-full.vcd left.vcd";
  commands[3] = "cmpSetCmpTrigger GOLDEN -cycle 10ns -delay 2ns -width 2ns";
  commands[6] = "cmpSetSignalPair tb.aperture -shift 8ns";
  await writeFile(rule, commands.join("\n"));
  const positiveHalfWidth = await compareWaveforms(fullCandidate, reference, await readNCompareRule(rule), operation());
  assert.equal(positiveHalfWidth.complete, true);
  assert.deepEqual(positiveHalfWidth.differences.map(row => [row.startFs, row.endFsExclusive]), [
    ["10000000", "13000000"], ["20000000", "21000000"], ["40000000", "43000000"],
  ]);
  assert.deepEqual(positiveHalfWidth.conditionExhaustions.map(row => [row.side, row.startTick]), [
    ["reference", "40"],
  ]);
});

test("nCompare reports exhaustion at the last enable transition on the affected side", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-condition-exhaustion-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function open(name, changes) {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(filename, "$timescale 1ns $end\n$scope module tb $end\n" +
      "$var wire 1 ! en $end\n$var wire 1 % q $end\n$upscope $end\n$enddefinitions $end\n" +
      "#0\n0!\n0%\n" + changes + "#40\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const [reference, candidate, disjoint] = await Promise.all([
    open("left", "#5\n1!\n#10\n0!\n#25\n1!\n#30\n0!\n"),
    open("right", "#5\n1!\n#10\n0!\n#25\n1%\n"),
    open("disjoint", "#12\n1!\n#15\n0!\n#32\n1!\n#37\n0!\n"),
  ]);
  const rule = path.join(directory, "compare.ncr");
  await writeFile(rule, [
    "cmpOpenFsdb left.vcd right.vcd",
    'cmpSetCmpTrigger -when {"tb.en"}',
    "cmpSetCmpOption -time (0ns,32ns) (34ns,40ns)",
    "cmpSetSignalPair tb.q -shift 2ns", "cmpCompare",
  ].join("\n"));
  const options = await readNCompareRule(rule, operation());
  const result = await compareWaveforms(reference, candidate, options, operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.conditionExhaustions, [{
    pair: 0, side: "candidate", window: 0, startFs: "5000000", endFs: "30000000", startTick: "5",
  }]);
  const separate = await compareWaveforms(reference, disjoint, {
    pairs: options.pairs, condition: options.condition,
  }, operation());
  assert.deepEqual(separate.conditionExhaustions, []);
  assert.deepEqual(separate.differences, []);
  assert(separate.issues.some(issue => issue.reason === "Condition windows did not overlap."));
});

test("shifted combined triggers preserve both waveform coordinates and the original enable opening", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-shifted-strobe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function open(name, value, factor, unit) {
    const filename = path.join(directory, name + ".vcd");
    const events = [
      [0, "0!\n0#\n" + value + "%"], [7, "1#"], [8, "1!"], [11, "0#"],
      [19, "1#"], [23, "0#"], [31, "1#"], [35, "0#"], [38, "0!"],
      [43, "1#"], [47, "0#"], [55, "1#"], [59, "0#"], [64, ""],
    ];
    await writeFile(filename, "$timescale " + unit + " $end\n$scope module tb $end\n" +
      "$var wire 1 ! e $end\n$var wire 1 # clk $end\n$var wire 1 % q $end\n" +
      "$upscope $end\n$enddefinitions $end\n" +
      events.map(([time, changes]) => "#" + (time * factor) + "\n" + changes).join("\n") + "\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const [reference, candidate] = await Promise.all([open("left", 0, 1, "1ns"), open("right", 1, 1000, "1ps")]);
  const rule = path.join(directory, "compare.ncr");
  const compare = async (trigger, offset, start) => {
    await writeFile(rule, [
      "cmpOpenFsdb left.vcd right.vcd",
      "cmpSetCmpOption -time (" + start + "ns,45ns)",
      "cmpSetCmpTrigger " + trigger,
      "cmpSetSignalPair tb.q -shift " + offset + "ns",
      "cmpCompare",
    ].join("\n"));
    return compareWaveforms(reference, candidate, await readNCompareRule(rule, operation()), operation());
  };
  const cycle = '-cycle 12ns -delay 3ns -width 4ns -when {"tb.e"}';
  const clock = '-clock G: tb.clk -setup 3ns -hold 3ns -when G: {"tb.e"}';
  const selected = [
    { result: await compare(cycle, 4, 10), times: ["13000000", "38000000", "9000000", "34000000", "13", "9000"] },
    { result: await compare(cycle, -4, 10), times: ["13000000", "29000000", "17000000", "33000000", "13", "17000"] },
    { result: await compare(clock, 4, 0), times: ["16000000", "34000000", "12000000", "30000000", "16", "12000"] },
  ];
  for (const { result, times } of selected) {
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive, row.referenceTick, row.candidateTick,
    ]), [times]);
  }
  assert.deepEqual(selected[0].result.conditionExhaustions, []);
  assert.deepEqual(selected[1].result.conditionExhaustions, [{
    pair: 0, side: "candidate", window: 0, startFs: "8000000", endFs: "49000000", startTick: "8000",
  }]);
  assert.deepEqual(selected[2].result.conditionExhaustions, []);
});

test("ordered combined triggers compare glitches only inside an enabled strobe", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-ordered-strobe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const signals = "$var wire 1 ! en $end\n$var wire 1 # clk $end\n$var wire 1 % q $end\n$var wire 1 & alternate $end\n";
  async function open(name, pulses, changes = []) {
    const file = path.join(directory, name + ".vcd");
    const events = new Map([[0, "0!\n0#\n0%\n0&"], [10, "1!"], [12, "1#\n0#"], [34, "0!"], [42, ""]]);
    for (const [time, eventsAtTime] of changes) events.set(time, eventsAtTime);
    for (const [time, values] of pulses) {
      const data = values.map(value => value + "%").join("\n");
      events.set(time, [events.get(time), data].filter(Boolean).join("\n"));
    }
    await writeFile(file, "$timescale 1ns $end\n$scope module tb $end\n" + signals +
      "$upscope $end\n$enddefinitions $end\n" +
      [...events].sort(([a], [b]) => a - b).map(([time, changes]) => "#" + time + "\n" + changes).join("\n") + "\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  }
  const [reference, candidate, interruptedRef, interruptedCandidate] = await Promise.all([
    open("reference", []),
    open("candidate", [[10, ["1", "0"]], [14, ["1", "0"]], [15, ["1", "0"]]]),
    open("interrupted-ref", [], [[12, "1#\n0#\n0!\n1!"]]),
    open("interrupted-candidate", [[12, ["1", "0"]]], [[12, "1#\n0#\n0!\n1!"]]),
  ]);
  const options = parseComparisonOptions({
    pairs: [{ reference: "tb.q", candidate: "tb.q" }],
    digitalSampling: "ordered",
    trigger: {
      reference: { clock: "tb.clk", setupFs: "2000000", holdFs: "3000000" },
      candidate: { clock: "tb.clk", setupFs: "2000000", holdFs: "3000000" },
    },
    condition: { reference: { expression: '"tb.en"' }, candidate: { expression: '"tb.en"' } },
  });
  const compared = await compareWaveforms(reference, candidate, options, operation());
  assert.equal(compared.complete, true);
  assert.equal(compared.digitalSampling, "ordered");
  assert.deepEqual(compared.differences.map(row => [row.referenceTick, row.candidateTick,
    row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.changeOrders]),
  [["10", "10", "10000000", "10000000", "0", "1", { reference: 0, candidate: 1 }],
    ["14", "14", "14000000", "14000000", "0", "1", { reference: 0, candidate: 1 }]]);
  assert.deepEqual(compared.differences.map(row => [row.referenceSampleFs, row.candidateSampleFs]),
    [["10000000", "10000000"], ["14000000", "14000000"]]);
  const disabled = await compareWaveforms(interruptedRef, interruptedCandidate, options, operation());
  assert.equal(disabled.complete, true);
  assert.deepEqual(disabled.differences, []);

  const periodic = {
    ...options,
    candidateOffsetFs: "2000000",
    trigger: {
      reference: { periodFs: "12000000", delayFs: "8000000", widthFs: "4000000" },
      candidate: { periodFs: "12000000", delayFs: "8000000", widthFs: "4000000" },
    },
  };
  const [pulseInUnpairedWindow, pulseAtClose] = await Promise.all([
    open("longer-window", [[32, ["1", "0"]]]),
    open("closing-edge", [[34, ["1", "0"]]]),
  ]);
  const unpaired = await compareWaveforms(reference, pulseInUnpairedWindow, periodic, operation());
  assert.equal(unpaired.complete, true);
  assert.deepEqual(unpaired.differences, []);
  assert.deepEqual(unpaired.conditionExhaustions, []);
  const exhausted = await compareWaveforms(reference, pulseAtClose, periodic, operation());
  assert.equal(exhausted.complete, true);
  assert.deepEqual(exhausted.conditionExhaustions, [{
    pair: 0, side: "candidate", startFs: "10000000", endFs: "40000000", startTick: "10",
  }]);

  const isolatedEnable = await open("isolated", [[12, ["1", "0"]]],
    [[10, ""], [12, "1#\n0#\n1!\n0!"]]);
  const oneStrobe = { periodFs: "20000000", delayFs: "12000000", widthFs: "6000000" };
  const isolatedOptions = { ...options, trigger: { reference: oneStrobe, candidate: oneStrobe } };
  const paired = await compareWaveforms(reference, isolatedEnable, { ...isolatedOptions, endFs: "26000000" }, operation());
  const unpairedPulse = await compareWaveforms(reference, isolatedEnable, isolatedOptions, operation());
  assert.equal(paired.complete, true);
  assert.equal(unpairedPulse.complete, true);
  assert.deepEqual(paired.differences, []);
  assert.deepEqual(paired.conditionExhaustions, []);
  assert.deepEqual(unpairedPulse.conditionExhaustions, [{
    pair: 0, side: "candidate", startFs: "12000000", endFs: "42000000", startTick: "12",
  }]);

  const handoff = [[12, "1#\n0#\n0!\n1&"]];
  const [handoffRef, handoffCandidate] = await Promise.all([
    open("handoff-ref", [], handoff),
    open("handoff-candidate", [[11, ["1", "0"]], [12, ["1", "0"]]], handoff),
  ]);
  const expression = '"tb.en" || "tb.alternate"';
  const handedOff = await compareWaveforms(handoffRef, handoffCandidate, {
    ...options, condition: { reference: { expression }, candidate: { expression } },
  }, operation());
  assert.equal(handedOff.complete, true);
  assert.deepEqual(handedOff.differences.map(row => row.startFs), ["12000000"]);

  const recurring = { periodFs: "20000000", delayFs: "9000000", widthFs: "6000000" };
  const reopenedOptions = { ...options, trigger: { reference: recurring, candidate: recurring } };
  const handoffOptions = { ...reopenedOptions, condition: { reference: { expression }, candidate: { expression } } };
  const afterHandoff = await compareWaveforms(handoffCandidate, handoffRef, handoffOptions, operation());
  assert.equal(afterHandoff.complete, true);
  assert.deepEqual(afterHandoff.differences.map(row => row.startFs), ["11000000", "12000000"]);
  assert.deepEqual(afterHandoff.conditionExhaustions, [{
    pair: 0, side: "reference", startFs: "12000000", endFs: "42000000", startTick: "12",
  }]);

  const [pulseAfterRestart, heldAfterRestart] = await Promise.all([
    open("pulse-after-restart", [[13, ["1", "0"]]], [[12, "1#\n0#\n0!\n1!"]]),
    open("held-after-restart", [[13, ["1"]]], [[12, "1#\n0#\n0!\n1!"]]),
  ]);
  const pulseAfter = await compareWaveforms(interruptedRef, pulseAfterRestart, reopenedOptions, operation());
  const heldAfter = await compareWaveforms(interruptedRef, heldAfterRestart, reopenedOptions, operation());
  assert.equal(pulseAfter.complete, true);
  assert.equal(heldAfter.complete, true);
  assert.deepEqual(pulseAfter.differences.map(row => [row.startFs, row.endFsExclusive]), [["13000000", "13000000"]]);
  assert.deepEqual(heldAfter.differences.map(row => [row.startFs, row.endFsExclusive]), [["13000000", "34000000"]]);
  assert.deepEqual(pulseAfter.conditionExhaustions, [{
    pair: 0, side: "candidate", startFs: "12000000", endFs: "42000000", startTick: "12",
  }]);
  assert.deepEqual(heldAfter.conditionExhaustions, [{
    pair: 0, side: "reference", startFs: "12000000", endFs: "42000000", startTick: "12",
  }]);
  const pulsesOnBothSides = await compareWaveforms(interruptedCandidate, pulseAfterRestart, reopenedOptions, operation());
  assert.equal(pulsesOnBothSides.complete, true);
  assert.deepEqual(pulsesOnBothSides.differences.map(row => row.startFs), ["12000000", "13000000"]);
  assert.deepEqual(pulsesOnBothSides.conditionExhaustions, pulseAfter.conditionExhaustions);
  const heldBeforeRestart = await open("held-before-restart", [[11, ["1"]]], [[12, "1#\n0#\n0!\n1!"]]);
  const heldOnBothSides = await compareWaveforms(heldBeforeRestart, heldAfterRestart, reopenedOptions, operation());
  assert.equal(heldOnBothSides.complete, true);
  assert.deepEqual(heldOnBothSides.differences.map(row => [row.startFs, row.endFsExclusive]),
    [["11000000", "12000000"], ["12000000", "13000000"]]);
  assert.deepEqual(heldOnBothSides.conditionExhaustions, pulseAfter.conditionExhaustions);

  const [laterRestart, pulseAfterLaterRestart] = await Promise.all([
    open("later-restart", [], [[13, "0!\n1!"]]),
    open("pulse-after-later-restart", [[14, ["1", "0"]]], [[13, "0!\n1!"]]),
  ]);
  const pulseBetween = await compareWaveforms(laterRestart, interruptedCandidate, reopenedOptions, operation());
  const pulseAfterBoth = await compareWaveforms(interruptedRef, pulseAfterLaterRestart, reopenedOptions, operation());
  assert.equal(pulseBetween.complete, true);
  assert.equal(pulseAfterBoth.complete, true);
  assert.deepEqual(pulseBetween.differences, []);
  assert.deepEqual(pulseAfterBoth.differences.map(row => row.startFs), ["14000000"]);
  const expected = { pair: 0, startFs: "13000000", endFs: "42000000", startTick: "13" };
  assert.deepEqual(pulseBetween.conditionExhaustions, [{ ...expected, side: "reference" }]);
  assert.deepEqual(pulseAfterBoth.conditionExhaustions, [{ ...expected, side: "candidate" }]);

  const restarts = [[12, "1#\n0#\n0!\n1!"], [33, "0!\n1!"]];
  const [twiceReopened, heldDuringRestarts] = await Promise.all([
    open("twice-reopened", [], restarts),
    open("held-during-restarts", [[13, ["1"]]], restarts),
  ]);
  const heldCandidate = await compareWaveforms(twiceReopened, heldDuringRestarts, reopenedOptions, operation());
  assert.equal(heldCandidate.complete, true);
  assert.deepEqual(heldCandidate.differences.map(row => [row.startFs, row.endFsExclusive]),
    [["13000000", "15000000"], ["33000000", "15000000"]]);
  assert.deepEqual(heldCandidate.conditionExhaustions, [{
    pair: 0, side: "candidate", startFs: "33000000", endFs: "42000000", startTick: "33",
  }]);
  const heldReference = await compareWaveforms(heldDuringRestarts, twiceReopened, reopenedOptions, operation());
  assert.equal(heldReference.complete, false);
  assert.equal(heldReference.truncated, true);
  assert.equal(heldReference.differences.length, 100);
  assert(heldReference.differences.every(row => row.startFs === "29000000" && row.endFsExclusive === "15000000"));
});

test("nCompare applies independent condition offsets and retains them when saved", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-condition-offsets-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [left, right] = await Promise.all(["ref", "cand"].map(async (side, value) => {
    const file = path.join(directory, side + ".vcd");
    await writeFile(file, "$timescale 1ns $end\n$scope module tb $end\n" +
      "$var wire 1 a a $end\n$var wire 1 b b $end\n$var wire 1 q q $end\n" +
      "$upscope $end\n$enddefinitions $end\n#0\n0a\n1b\n" + value + "q\n" +
      "#5\n1a\n#10\n0b\n#15\n0a\n#20\n1a\n#40\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  }));
  const rule = path.join(directory, "compare.ncr");
  const project = path.join(directory, "compare.waveproj");
  async function compare(expression) {
    await writeFile(rule, "cmpSetTimeUnit 1ns\ncmpOpenFsdb ref.vcd cand.vcd\n" +
      "cmpSetCmpTrigger -when {" + expression + "}\ncmpSetSignalPair tb.q\ncmpCompare\n");
    await saveComparisonProject(project, await readNCompareRule(rule));
    const result = await compareWaveforms(left, right, await readComparisonProject(project), operation());
    assert.equal(result.complete, true);
    return result.differences.map(row => [row.startFs, row.endFsExclusive]);
  }
  assert.deepEqual(await compare('#2 "tb.a" && "tb.b"'), [["7000000", "10000000"]]);
  assert.deepEqual(await compare('#2 ("tb.a" && #1 "tb.b")'), [["7000000", "13000000"]]);
  assert.deepEqual(await compare('(#2 "tb.a") && (#-3 "tb.a")'), [["7000000", "37000000"]]);
  assert.deepEqual(await compare('"tb.a" || #-1500ps "tb.b"'), [["0", "38000000"]]);
});

test("nCompare replays XNOR and escaped condition operands across separate enable windows", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-condition-xnor-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [reference, candidate] = await Promise.all(["reference", "candidate"].map(async (side, value) => {
    const file = path.join(directory, side + ".vcd");
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 1 a a $end", "$var wire 1 b b $end", "$var wire 1 e \\flag.dot $end",
      "$var wire 1 d diff $end", "$var wire 1 h held $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0a", "0b", "0e", "0d", value + "h",
      "#1", value + "d", "#3", "1b", "1e", "#7", "0b", "0e", "#11", "1b", "#15", "0d", "#16", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  }));
  const rule = path.join(directory, "compare.ncr");
  for (const [expression, end, expected] of [
    ['"tb.a" ~^ "tb.b"', 15, [[1, 3], [7, 11], [0, 11]]],
    ['"tb.a" ~^ "tb.b"', 14, [[1, 11], [0, 11]]],
    ['"tb.a" ^~ "tb.b"', 15, [[1, 3], [7, 11], [0, 11]]],
    ['"tb.\\flag.dot"', 15, [[3, 7], [3, 7]]],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd", `cmpSetCmpOption -time (0ns,${end}ns) -glitch F`,
      "cmpSetCmpTrigger -when {" + expression + "}", "cmpSetSignalPair tb.diff", "cmpSetSignalPair tb.held",
      "cmpCompare", "",
    ].join("\n"));
    const result = await compareWaveforms(reference, candidate, await readNCompareRule(rule), operation());
    assert.equal(result.complete, true);
    const windows = result.differences.map(row => [Number(row.startFs) / 1e6, Number(row.endFsExclusive) / 1e6]);
    assert.deepEqual(windows.sort(), expected.sort());
  }
});

test("nCompare binds array condition names and reports declaration diagnostics", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-array-condition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const [reference, candidate] = await Promise.all(["reference", "candidate"].map(async (side, value) => {
    const file = path.join(directory, side + ".vcd");
    await writeFile(file, [
      "$timescale 1ns $end", "$scope module tb $end",
      "$var wire 4 a a [3:0] $end", "$var wire 4 m mem[-1][1] [3:0] $end", "$var wire 1 q q $end",
      "$upscope $end", "$enddefinitions $end",
      "#0", "b1000 a", "b0100 m", value + "q", "#5", "b0000 a", "b0000 m", "#10", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  }));
  const rule = path.join(directory, "compare.ncr");
  const project = path.join(directory, "compare.waveproj");
  const open = "cmpOpenFsdb reference.vcd candidate.vcd";
  const compare = async commands => {
    await writeFile(rule, [...commands, "cmpCompare", ""].join("\n"));
    await saveComparisonProject(project, await readNCompareRule(rule));
    return compareWaveforms(reference, candidate, await readComparisonProject(project), operation());
  };
  const run = trigger => compare([open, "cmpSetScopePath tb tb", "cmpSetCmpTrigger -when " + trigger, "cmpSetSignalPair q"]);
  for (const trigger of ["{a[3]}", "{a[3:2] == 2'b10}", '{"mem[-1][1][2]"}']) {
    const result = await run(trigger);
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [row.startFs, row.endFsExclusive]), [["0", "5000000"]]);
  }
  for (const [trigger, side, message] of [
    ['{"a"[3]}', undefined, 'Wrong logical expression: "a"[3].'],
    ["{mem[-1][1]}", undefined, "Wrong logical expression: mem[-1][1]."],
    ['S: {"mem[-1][8]"}', "candidate", "Can't find signal <mem[-1][8]> in SECONDARY waveform file."],
  ]) {
    const result = await run(trigger);
    assert.equal(result.complete, false);
    assert.deepEqual(result.differences, []);
    assert.deepEqual(result.ruleDiagnostics, [{ code: "101", line: 3, ...(side && { side }), text: message }]);
  }
  const declaredNoCase = await compare([open, "cmpSetScopePath tb tb", "cmpSetCmpOption -nocase T",
    "cmpSetCmpTrigger -when {A[3]}", "cmpSetCmpOption -nocase F", "cmpSetSignalPair q"]);
  assert.equal(declaredNoCase.complete, true);
  assert.deepEqual(declaredNoCase.differences.map(row => [row.startFs, row.endFsExclusive]), [["0", "5000000"]]);

  const noPeer = await compare([open, "cmpSetCmpTrigger GOLDEN -when {tb.a[3]}", "cmpSetSignalPair tb.q"]);
  assert.deepEqual(noPeer.ruleDiagnostics, [{ code: "101", line: 4,
    text: "GOLDEN(SECONDARY) trigger must be setted if SECONDARY(GOLDEN) trigger has been setted." }]);
  for (const [directive, text] of [
    ["cmpSetCmpTrigger -when {}", "Wrong logical expression: ."],
    ["cmpSetCmpTrigger -when G:", "Wrong number of args for option or command <-when>."],
  ]) {
    const invalid = await compare([open, directive, "cmpSetSignalPair tb.q"]);
    assert.deepEqual(invalid.ruleDiagnostics, [{ code: "101", line: 2, text }]);
  }
});

test("nCompare pairs condition-only windows with periodic and clock strobes", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-condition-only-strobe-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = [
    "$timescale 1ns $end", "$scope module tb $end", "$var wire 1 g gate $end",
    "$var wire 1 d delayed $end", "$var wire 1 h held $end", "$var wire 1 a late $end",
    "$var wire 1 p pulse $end", "$var wire 2 o ordered [1:0] $end", "$var wire 1 c clk $end",
    "$var wire 2 x lane[0] [1:0] $end", "$var wire 2 y lane[1] [1:0] $end",
    "$upscope $end", "$enddefinitions $end",
  ].join("\n");
  for (const [filename, values] of [
    ["reference.vcd", "\n#0\n1g\n0d\n0h\n0a\n0p\nb00 o\n0c\nb00 x\nb00 y\n" +
      "#2\n1c\n#3\n1a\n#4\n0c\n#6\n1c\n#7\n0g\n0a\n#16\n"],
    ["candidate.vcd", "\n#0\n1g\n0d\n1h\n0a\n0p\nb00 o\n0c\nb01 x\nb10 y\n#1\n1d\n" +
      "#3\n1a\n1p\nb01 o\n0p\nb10 o\n#4\n1c\n#6\n0c\n#7\n0g\n0a\n#15\n0d\n#16\n"],
  ]) await writeFile(path.join(directory, filename), header + values);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  for (const [gateSide, periodicSide, exhausted, width] of [
    ["GOLDEN", "SECONDARY", "reference", 0],
    ["SECONDARY", "GOLDEN", "candidate", 1],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -time (0ns,15ns) -glitch F",
      "cmpSetCmpTrigger " + gateSide + ' -when {"tb.gate"}',
      "cmpSetCmpTrigger " + periodicSide + " -cycle 4ns -width " + width + "ns",
      "cmpSetSignalPair tb.delayed", "cmpSetSignalPair tb.held", "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row =>
      [result.pairs[row.pair].reference, row.endFsExclusive, row.candidateEndFsExclusive]),
    [["tb.held", exhausted === "reference" ? "7000000" : "1000000", exhausted === "candidate" ? "7000000" : "0"]]);
    assert.deepEqual(result.stabilityViolations, []);
    assert.deepEqual(result.conditionExhaustions.map(row => [result.pairs[row.pair].reference, row.side, row.startFs, row.endFs]),
      [["tb.held", exhausted, "0", "15000000"]]);
  }
  await writeFile(rule, [
    "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -time (0ns,15ns) -glitch T",
    'cmpSetCmpTrigger SECONDARY -when {"tb.late"}', "cmpSetCmpTrigger GOLDEN -cycle 3ns -width 0ns",
    "cmpSetSignalPair tb.pulse", "cmpSetSignalPair tb.ordered", "cmpCompare", "",
  ].join("\n"));
  const ordered = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
  assert.equal(ordered.complete, true);
  assert.deepEqual(ordered.stabilityViolations, []);
  assert.deepEqual(ordered.differences.map(row => [
    ordered.pairs[row.pair].reference, row.referenceValue, row.candidateValue, row.candidateStartFs,
  ]), [["tb.ordered", "00", "10", "3000000"]]);
  const clockRule = (await readFile(rule, "utf8")).replace("GOLDEN -cycle 3ns -width 0ns",
    "GOLDEN -clock tb.clk -setup 0ns -hold 1ns");
  await writeFile(rule, clockRule);
  const clock = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
  assert.equal(clock.complete, true);
  assert.deepEqual(clock.stabilityViolations, []);
  assert.deepEqual(clock.differences.map(row => [
    clock.pairs[row.pair].reference, row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [["tb.ordered", "2000000", "3000000", "3000000", "7000000"]]);
  await writeFile(rule, clockRule.replace("-clock tb.clk", "-clock S: tb.clk")
    .replace("cmpSetSignalPair tb.pulse\ncmpSetSignalPair tb.ordered", "cmpSetSignalPair tb.lane"));
  const array = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
  assert.equal(array.complete, true);
  assert.deepEqual(array.differences.map(row => [
    row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.candidateStartFs,
  ]), [["4000000", "5000000", "0000", "0110", "3000000"]]);
});

test("nCompare projects condition and clock triggers to each paired waveform's precision", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-condition-clock-precision-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = scale => [
    "$timescale " + scale + " $end", "$scope module tb $end", "$var wire 1 g gate $end",
    "$var wire 1 h held $end", "$var wire 1 c clk $end", "$upscope $end", "$enddefinitions $end",
  ].join("\n");
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header("1ns") +
      "\n#0\n0g\n0h\n0c\n#2\n1c\n#3\n1g\n0c\n#5\n1c\n#6\n0c\n#7\n0g\n#9\n1g\n#10\n1c\n#11\n0c\n#12\n0g\n#16\n"),
    writeFile(path.join(directory, "candidate.vcd"), header("100ps") +
      "\n#0\n0g\n1h\n0c\n#34\n1g\n#45\n1c\n#66\n0c\n#74\n0g\n#94\n1g\n#124\n0g\n#164\n"),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  for (const [recordings, gateSide, gateOwner, clockSide, clockOwner, difference, exhaustion] of [
    ["reference.vcd candidate.vcd", "GOLDEN", "S", "SECONDARY", "S",
      [3000000, 7000000, 4500000, 5000000], ["candidate", 7500000, 14500000]],
    ["reference.vcd candidate.vcd", "SECONDARY", "G", "GOLDEN", "S",
      [4000000, 4000000, 2500000, 6500000], ["reference", 8000000, 15000000]],
    ["candidate.vcd reference.vcd", "GOLDEN", "S", "SECONDARY", "G",
      [3000000, 7000000, 4000000, 4000000], ["candidate", 7000000, 14500000]],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb " + recordings,
      "cmpSetCmpOption -time (0ns,7ns) (8ns,15ns) -glitch T",
      `cmpSetCmpTrigger ${gateSide} -when ${gateOwner}: {"tb.gate"}`,
      `cmpSetCmpTrigger ${clockSide} -clock ${clockOwner}: tb.clk -setup 500ps -hold 500ps -sample 0ps`,
      "cmpSetSignalPair tb.held -shift 500ps", "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    ]), [difference.map(String)]);
    assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]), [exhaustion.map(String)]);
  }
  for (const [delay, samples, exhaustion] of [
    ["900ps", ["2900000", "5900000"], []],
    ["1100ps", ["3100000"], [["candidate", "3100000", "15000000"]]],
    ["1400ps", [], [["candidate", "0", "15000000"]]],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -time (0ns,15ns) -glitch T",
      'cmpSetCmpTrigger GOLDEN -when {"tb.gate"}',
      "cmpSetCmpTrigger SECONDARY -clock G: tb.clk -setup 0ns -hold 0ns -sample " + delay,
      "cmpSetSignalPair tb.held", "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => row.candidateSampleFs), samples);
    assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]), exhaustion);
  }
  await writeFile(rule, [
    "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -time (0ns,15ns) -glitch T",
    'cmpSetCmpTrigger GOLDEN -clock G: tb.clk -setup 0ns -hold 500ps -when G: {"tb.gate"}',
    "cmpSetCmpTrigger SECONDARY -clock G: tb.clk -setup 0ns -hold 500ps",
    "cmpSetSignalPair tb.held", "cmpCompare", "",
  ].join("\n"));
  const combined = await runner.fromTool(directory, { project: rule }, operation());
  assert.equal(combined.complete, true);
  assert.deepEqual(combined.differences.map(row => [
    row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
  ]), [
    ["5000000", "5000000", "2000000", "2500000"],
    ["10000000", "10000000", "5000000", "5500000"],
  ]);
  assert.deepEqual(combined.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]),
    [["reference", "10000000", "15000000"]]);
  assert.deepEqual(combined.differences.map(row => [row.referenceSampleFs, row.candidateSampleFs]),
    [["5000000", "2000000"], ["10000000", "5000000"]]);
});

test("nCompare uses the coarser hold resolution for synchronized condition-gated clocks", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-synchronized-clock-aperture-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = (scale, value) => [
    "$timescale " + scale + " $end", "$scope module tb $end",
    "$var wire 1 c clk $end", "$var wire 1 g gate $end", "$var wire 1 q data $end",
    "$upscope $end", "$enddefinitions $end", "#0", "0c", "1g", value + "q", "",
  ].join("\n");
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header("1ns", "0") + "#2\n1c\n#4\n0c\n#6\n"),
    writeFile(path.join(directory, "candidate.vcd"), header("100ps", "0") + "#20\n1c\n#22\n1q\n#40\n0c\n#60\n"),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  for (const [files, referenceHold, candidateHold, expected] of [
    ["reference.vcd candidate.vcd", "500ps", "500ps", []],
    ["reference.vcd candidate.vcd", "1ns", "1ns", [["2000000", "3000000", "2200000", "3000000"]]],
    ["reference.vcd candidate.vcd", "1ns", "500ps", [["2000000", "2000000", "2200000", "2500000"]]],
    ["candidate.vcd reference.vcd", "500ps", "1ns", []],
    ["candidate.vcd reference.vcd", "1ns", "1ns", [["2000000", "3000000", "2000000", "3000000"]]],
  ]) {
    await writeFile(rule, [
      "cmpOpenFsdb " + files, "cmpSetCmpOption -time (0ns,6ns) -glitch T",
      `cmpSetCmpTrigger GOLDEN -clock G: tb.clk -setup 0ns -hold ${referenceHold} -when G: {"tb.gate"}`,
      `cmpSetCmpTrigger SECONDARY -clock S: tb.clk -setup 0ns -hold ${candidateHold} -when S: {"tb.gate"}`,
      "cmpSetSignalPair tb.data", "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    ]), expected);
  }
});

test("nCompare reopens synchronized mixed-timescale setup windows on the golden clock", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-synchronized-clock-setup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = scale => [
    "$timescale " + scale + " $end", "$scope module tb $end",
    "$var wire 1 c clk $end", "$var wire 1 g gate $end", "$var wire 1 q data $end",
    "$var wire 1 r reopen $end", "$upscope $end", "$enddefinitions $end", "#0", "0c", "1g", "0q", "0r", "",
  ].join("\n");
  const candidateClock = "#10\n1q\n#20\n1c\n#30\n0c\n#50\n1c\n";
  const candidateTail = "#60\n0c\n#100\n1c\n#110\n0c\n#160\n";
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header("1ns") +
      "#2\n1c\n#3\n0c\n1r\n#5\n1c\n#6\n0c\n#7\n0r\n#9\n1r\n#10\n1c\n#11\n0c\n#12\n0r\n#16\n"),
    writeFile(path.join(directory, "recovers.vcd"), header("100ps") + candidateClock + "0q\n" + candidateTail),
    writeFile(path.join(directory, "persists.vcd"), header("100ps") + candidateClock + candidateTail),
    writeFile(path.join(directory, "delayed.vcd"), header("100ps") +
      "#20\n1c\n#22\n1q\n#30\n0c\n1r\n#50\n1c\n#52\n0q\n#60\n0c\n#70\n0r\n#90\n1r\n#100\n1c\n#104\n1q\n#110\n0c\n#120\n0r\n#160\n"),
    writeFile(path.join(directory, "settles.vcd"), header("100ps") + candidateClock + "0q\n" +
      "#60\n0c\n#100\n1c\n1q\n#110\n0c\n#160\n"),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  for (const [candidate, secondarySetup, hold, glitch, expected, goldenSetup = "2ns",
    sample = "0ns", secondarySample = sample, shift = "0ns", exhaustion = [], swap = false,
    selection = "(0ns,15ns)", goldenGate = "gate", secondaryGate = "gate"] of [
    ["recovers", "0ns", "0ns", "T", [[3, 5, 3, 5]]],
    ["recovers", "0ns", "1ns", "T", [[2, 3, 2, 3], [3, 5, 3, 5]]],
    ["persists", "1ns", "1ns", "T", [[1, 3, 1, 3], [3, 11, 3, 11]]],
    ["persists", "1ns", "1ns", "F", [[1, 3, 1, 3], [3, 6, 3, 6], [8, 11, 8, 11]]],
    ["delayed", "0ns", "1ns", "T", [[2, 3, 2.5, 3], [5, 5, 5, 5.2], [10, 11, 10.4, 11]], "0ns", "500ps"],
    ["delayed", "0ns", "0ns", "T", [[3, 5, 3, 5], [11, 10, 11, 10]], "0ns", "1ns", "0ns"],
    ["delayed", "0ns", "0ns", "T", [], "0ns", "0ns", "100ps"],
    ["delayed", "1ns", "0ns", "T", [[2, 3, 2.2, 3], [5, 6, 5, 6]], "1ns", "1ns"],
    ["delayed", "1ns", "1ns", "T", [[4, 6, 4, 6]], "1ns", "0ns", "1ns"],
    ["delayed", "1ns", "1ns", "T", [[2, 3, 2.2, 2.5], [4, 5, 3.5, 5.2], [10, 11, 10.4, 10.5]], "1ns", "0ns", "0ns", "500ps"],
    ["delayed", "0ns", "0ns", "T", [[2, 4, 3, 5], [10, 9, 11, 10]], "0ns", "0ns", "0ns", "-1ns"],
    ["delayed", "1ns", "0ns", "T", [[1, 3, 3, 5], [9, 8, 11, 10]], "1ns", "0ns", "0ns", "-2ns"],
    ["recovers", "1ns", "0ns", "T", [[3, 5, 1, 3]], "1ns", "0ns", "0ns", "2ns"],
    ["delayed", "0ns", "1ns", "T", [[2, 3, 5, 5.1]], "0ns", "0ns", "0ns", "-2100ps",
      [["candidate", "10000000", "16000000"]]],
    ["recovers", "1ns", "0ns", "T", [[3, 5, 1, 2.9]], "1ns", "0ns", "0ns", "2100ps"],
    ["delayed", "1ns", "1ns", "T", [[3, 4, 2.5, 3], [5, 7, 4, 6]], "1ns", "1500ps", "1500ps", "1ns"],
    ["delayed", "1ns", "1ns", "T", [[3, 4, 2, 3], [5, 5, 4, 4], [10, 12, 9, 11]],
      "1ns", "1500ps", "1500ps", "1ns", [], true],
    ["delayed", "0ns", "0ns", "T", [[5, 7, 2.9, 5.5]],
      "0ns", "500ps", "500ps", "2100ps", [], false, "(4ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[4, 5, 2.2, 3.5]],
      "1ns", "500ps", "500ps", "2100ps", [], false, "(4ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[9, 9, 11.5, 11.5]],
      "0ns", "1500ps", "1500ps", "-2100ps", [["candidate", "11500000", "14100000"]], false, "(4ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [],
      "0ns", "1500ps", "1500ps", "-1ns", [["candidate", "6500000", "11000000"]], false, "(2ns,10ns)"],
    ["delayed", "0ns", "0ns", "T", [[4, 5, 2.5, 2.9]],
      "0ns", "500ps", "500ps", "2100ps", [["candidate", "5500000", "7900000"]], false, "(2ns,10ns)"],
    ["delayed", "1ns", "1ns", "T", [[3, 6, 4.5, 7]],
      "1ns", "500ps", "500ps", "-1ns", [["candidate", "10500000", "11000000"]], false, "(2ns,10ns)"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "1500ps", "1500ps", "-2100ps", [["candidate", "11000000", "14100000"]], true, "(4ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[5, 5, 3, 3]],
      "0ns", "500ps", "500ps", "2100ps", [["reference", "5500000", "10000000"]], true, "(2ns,10ns)"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "1500ps", "1500ps", "2100ps", [["reference", "2100000", "6000000"]], true, "(2ns,6ns)"],
    ["delayed", "1ns", "1ns", "T", [[2, 3, 4, 5], [4, 5, 6, 7]],
      "1ns", "500ps", "500ps", "-2100ps", [], true, "(2ns,10ns)"],
    ["settles", "1ns", "1ns", "T", [[2, 3, 4.5, 5.1]],
      "1ns", "500ps", "500ps", "-2100ps", [["candidate", "10500000", "12100000"]], false, "(2ns,10ns)"],
    ["delayed", "1ns", "1ns", "T", [[5, 5, 6, 6]],
      "1ns", "1500ps", "1500ps", "-1ns", [], true, "(2ns,10ns)"],
    ["settles", "1ns", "1ns", "T", [[10, 9, 8, 7]],
      "1ns", "1500ps", "1500ps", "2100ps", [], true, "(4ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[5, 5, 7, 7]],
      "0ns", "500ps", "500ps", "-2100ps", [["reference", "5500000", "10000000"]], true, "(2ns,10ns)", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[10, 11, 11, 12.5]],
      "1ns", "1500ps", "1500ps", "-1ns", [], false, "(4ns,12ns)", "reopen"],
    ["delayed", "0ns", "0ns", "T", [],
      "0ns", "500ps", "500ps", "2100ps", [], true, "(2ns,10ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[5, 6, 3, 4.5]],
      "1ns", "1500ps", "1500ps", "2100ps", [], false, "(4ns,12ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[6, 8, 4.5, 6.5]],
      "1ns", "500ps", "500ps", "2100ps", [["candidate", "5500000", "9900000"]], false, "(4ns,12ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[3, 4, 5, 6]],
      "1ns", "1500ps", "1500ps", "-2100ps", [], true, "(2ns,10ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[5, 7, 4, 6]],
      "1ns", "1500ps", "1500ps", "1ns", [], false, "(2ns,10ns)", "reopen", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[8, 9, 10.5, 12]],
      "1ns", "1500ps", "1500ps", "-2100ps", [["candidate", "11500000", "14100000"]], false, "(4ns,12ns)", "reopen", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[5, 6, 4, 5]],
      "1ns", "500ps", "500ps", "1ns", [["candidate", "5000000", "9000000"]], true, "(1.9ns,10ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "500ps", "500ps", "-1ns", [], true, "(1.9ns,10ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[4, 5, 5, 6]],
      "1ns", "500ps", "500ps", "-1ns", [["reference", "5500000", "10000000"]], true, "(2.1ns,10ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "500ps", "500ps", "-1ns", [["candidate", "10000000", "12000000"]], true, "(2ns,11ns)", "gate", "reopen"],
    ["delayed", "1ns", "1ns", "T", [[5, 6, 4, 5]],
      "1ns", "500ps", "500ps", "1ns", [["candidate", "10000000", "10000000"]], true, "(2ns,11ns)", "gate", "reopen"],
    ["delayed", "0ns", "0ns", "T", [[11, 11, 10, 10]],
      "0ns", "1500ps", "1500ps", "1ns", [["reference", "11500000", "12000000"]], true, "(2.1ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[3, 4, 5, 6], [5, 5, 7, 7]],
      "1ns", "1500ps", "1500ps", "-2100ps", [["candidate", "11000000", "14100000"]], true, "(2ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "1500ps", "1500ps", "-2100ps", [["candidate", "10100000", "14100000"]], false, "(8ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[11, 10, 10.5, 9]],
      "0ns", "500ps", "500ps", "1ns", [], false, "(7ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [],
      "0ns", "500ps", "500ps", "-2100ps", [["candidate", "10500000", "14100000"]], false, "(0ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[8, 8, 10.5, 10.5]],
      "0ns", "500ps", "500ps", "-2100ps", [["candidate", "10500000", "14100000"]], false, "(5.1ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[4, 6, 3, 5]],
      "1ns", "500ps", "500ps", "1ns", [], false, "(2.1ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[6, 8, 4.5, 6.5]],
      "1ns", "500ps", "500ps", "2100ps", [["candidate", "5500000", "9900000"]], false, "(5.1ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [],
      "0ns", "1500ps", "1500ps", "-2100ps", [["candidate", "11000000", "14100000"]], true, "(3.9ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[11, 8, 9, 6]],
      "0ns", "1500ps", "1500ps", "2100ps", [["reference", "11500000", "12000000"]], true, "(5.1ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[4, 5, 5, 6]],
      "1ns", "500ps", "500ps", "-1ns", [], true, "(4.9ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[5, 6, 3, 4]],
      "1ns", "1500ps", "1500ps", "2ns", [], true, "(4.95ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [],
      "1ns", "1500ps", "1500ps", "2ns", [["candidate", "6000000", "10000000"]], true, "(5.05ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[5, 7, 3, 5]],
      "0ns", "500ps", "500ps", "2200ps", [], true, "(5.05ns,12ns)"],
    ["delayed", "0ns", "0ns", "T", [[11, 8, 9, 6]],
      "0ns", "1500ps", "1500ps", "2200ps", [["reference", "11500000", "12000000"]], true, "(5.15ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[5, 5, 4, 4], [10, 11, 9, 10]],
      "1ns", "500ps", "500ps", "1ns", [], true, "(5.05ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[10, 12, 9, 11]],
      "1ns", "1500ps", "1500ps", "1ns", [], true, "(5.05ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[2, 3, 1, 2], [4, 5, 3, 4], [10, 11, 9, 10]],
      "1ns", "500ps", "500ps", "1ns", [], true, "(2.05ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[4, 5, 2, 3], [10, 11, 8, 9]],
      "1ns", "500ps", "500ps", "2ns", [], true, "(2.05ns,13ns)"],
    ["delayed", "1ns", "1ns", "T", [[5, 5, 3, 3]],
      "1ns", "1500ps", "1500ps", "2ns", [["candidate", "6000000", "10000000"]], true, "(2.05ns,12ns)"],
    ["delayed", "1ns", "1ns", "T", [[5, 5, 3, 3], [10, 12, 8, 10]],
      "1ns", "1500ps", "1500ps", "2ns", [], true, "(2.05ns,13ns)"],
  ]) {
    const recordings = swap ? `${candidate}.vcd reference.vcd` : `reference.vcd ${candidate}.vcd`;
    await writeFile(rule, [
      `cmpOpenFsdb ${recordings}`, `cmpSetCmpOption -time ${selection} -glitch ${glitch}`,
      `cmpSetCmpTrigger GOLDEN -clock G: tb.clk -setup ${goldenSetup} -hold ${hold} -sample ${sample} -when G: {"tb.${goldenGate}"}`,
      `cmpSetCmpTrigger SECONDARY -clock S: tb.clk -setup ${secondarySetup} -hold ${hold} -sample ${secondarySample} -when S: {"tb.${secondaryGate}"}`,
      `cmpSetSignalPair tb.data -shift ${shift}`, "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    ]), expected.map(row => row.map(ns => String(ns * 1000000))));
    assert.deepEqual(result.conditionExhaustions.map(row => [row.side, row.startFs, row.endFs]), exhaustion);
  }
});

test("nCompare retains a data change in both overlapping clock windows", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-overlapping-clock-setup-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = scale => [
    "$timescale " + scale + " $end", "$scope module tb $end",
    "$var wire 1 c clk $end", "$var wire 1 g gate $end",
    "$var wire 1 a pulse $end", "$var wire 1 b held $end", "$var wire 1 p persistent $end",
    "$var wire 2 v packed [1:0] $end",
    "$upscope $end", "$enddefinitions $end", "#0", "0c", "1g", "0a", "0b", "0p", "b00 v", "",
  ].join("\n");
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header("1ns") +
      "#2\n1c\n#3\n0c\n#5\n1c\n#6\n0c\n#10\n1c\n#11\n0c\n#15\n1c\n#16\n0c\n#21\n1c\n#22\n0c\n#27\n"),
    writeFile(path.join(directory, "wide.vcd"), header("100ps") +
      "#10\nb11 v\n#20\n1c\n#30\n0c\n#50\n1c\n#59\nb01 v\n#60\n0c\nb10 v\n#61\nb10 v\n#70\nb01 v\n" +
      "#80\nb00 v\n#90\nb01 v\n#100\n1c\n#110\n0c\n#150\n1c\n#160\n0c\n#210\n1c\n#220\n0c\n#270\n"),
    writeFile(path.join(directory, "candidate.vcd"), header("100ps") +
      "#10\nb11 v\n#20\n1c\n#30\n0c\n#31\n1a\n#50\n1c\n0a\n#60\n0c\nb00 v\n#70\n1p\nb11 v\n#81\n1b\n" +
      "#100\n1c\nb01 v\n#110\n0c\n#121\n0b\n#150\n1c\n#160\n0c\n#210\n1c\n#220\n0c\n#270\n"),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  for (const [signal, hold, expected, end = 20, glitch = "F", goldenSetup = "3ns", recording = "candidate"] of [
    ["pulse", "2ns", [[3, 4, 3.1, 4], [3, 5, 3.1, 5]]],
    ["held", "0ns", [[12, 15, 12, 15]]],
    ["persistent", "2ns", [[7, 17, 7, 17]]],
    ["persistent", "3ns", [[7, 18, 7, 18]]],
    ["persistent", "3ns", [[7, 24, 7, 24]], 25],
    ["packed[0]", "0ns", [[1, 2, 1, 2], [2, 5, 2, 5], [7, 10, 7, 10], [12, 15, 12, 15]], 20, "T"],
    ["packed[1]", "0ns", [[1, 2, 1, 2], [2, 5, 2, 5]], 20, "T"],
    ["packed[0]", "0ns", [[1, 2, 1, 2], [1, 5, 1, 5], [11, 15, 11, 15]], 20, "T", "4ns"],
    ["packed[1]", "0ns", [[1, 2, 1, 2], [6, 10, 6, 10]], 20, "T", "4ns"],
    ["packed[0]", "5ns", [[1, 6, 1, 6], [2, 6, 2, 6], [7, 8, 7, 8], [7, 20, 7, 20], [9, 10, 9, 10]],
      20, "T", "3ns", "wide"],
  ]) {
    await writeFile(rule, [
      `cmpOpenFsdb reference.vcd ${recording}.vcd`, `cmpSetCmpOption -time (0ns,${end}ns) -glitch ${glitch}`,
      `cmpSetCmpTrigger GOLDEN -clock G: tb.clk -setup ${goldenSetup} -hold ${hold} -when G: {"tb.gate"}`,
      `cmpSetCmpTrigger SECONDARY -clock S: tb.clk -setup 1ns -hold ${hold} -when S: {"tb.gate"}`,
      `cmpSetSignalPair {tb.${signal}}`, "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.differences.map(row => [
      row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive,
    ]), expected.map(row => row.map(ns => String(ns * 1000000))));
  }
});

test("nCompare condition-gated clocks qualify stability events and retain the reported aperture", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-clock-condition-stability-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = scale => [
    "$timescale " + scale + " $end", "$scope module tb $end",
    "$var wire 1 c clk $end", "$var wire 1 g gate $end",
    "$var wire 1 a before $end", "$var wire 1 b during $end", "$var wire 1 p pulse $end",
    "$upscope $end", "$enddefinitions $end",
  ].join("\n");
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), header("1ns") +
      "\n#0\n0c\n0g\n0a\n0b\n0p\n#7\n1c\n#10\n0c\n"),
    writeFile(path.join(directory, "candidate.vcd"), header("100ps") +
      "\n#0\n0c\n0g\n0a\n0b\n0p\n#40\n1a\n#50\n1g\n#70\n1c\n1p\n0p\n1p\n#75\n1b\n#80\n0g\n#100\n0c\n"),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  await writeFile(rule, [
    "cmpOpenFsdb reference.vcd candidate.vcd", "cmpSetCmpOption -time (0ns,10ns) -glitch T",
    "cmpSetCmpTrigger GOLDEN -clock tb.clk -setup 4ns -hold 2ns",
    'cmpSetCmpTrigger SECONDARY -clock tb.clk -setup 4ns -hold 2ns -when {"tb.gate"}',
    "cmpSetSignalPair tb.before", "cmpSetSignalPair tb.during", "cmpSetSignalPair tb.pulse", "cmpCompare", "",
  ].join("\n"));
  const result = await runner.fromTool(directory, { project: rule }, operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.differences.map(row => result.pairs[row.pair].candidate), ["tb.before"]);
  assert.deepEqual(result.stabilityViolations.map(row => [
    result.pairs[row.pair].candidate, row.kind, row.startFs, row.endFs, row.changeFs,
  ]), [
    ["tb.pulse", "setup", "3000000", "7000000", "7000000"],
    ["tb.during", "hold", "7000000", "9000000", "7500000"],
  ]);
});

test("nCompare retains the comparison cursors when clock gates reopen at different times", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-staggered-clock-reopen-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const waveform = (opens, changed) => {
    const rows = ["$timescale 100ps $end", "$scope module tb $end",
      "$var wire 1 c clk $end", "$var wire 1 e early $end", "$var wire 1 g gate $end",
      "$var wire 1 p held $end", "$var wire 1 r recovers $end", "$var wire 1 f fresh $end",
      "$var wire 1 u reopened_pulse $end", "$var wire 1 v terminal_pulse $end",
      "$upscope $end", "$enddefinitions $end", "#0", "0c", "1e", "1g", "0p", "0r", "0f", "0u", "0v"];
    for (let tick = 10; tick <= 140; tick += 10) {
      rows.push("#" + tick, tick % 20 === 10 ? "1c" : "0c");
      if (tick === 30) rows.push("0e", "0g");
      if (tick === 60) rows.push("1e");
      if (tick === opens) rows.push("1g");
      if (changed && tick === 10) rows.push("1p", "1r");
      if (changed && tick === 130) rows.push("0r", "1f");
      if (changed && tick === 110) rows.push("1u", "0u");
      if (changed && tick === 130) rows.push("1v", "0v");
    }
    return rows.join("\n") + "\n";
  };
  await Promise.all([
    writeFile(path.join(directory, "reference.vcd"), waveform(100, false)),
    writeFile(path.join(directory, "candidate.vcd"), waveform(80, true)),
  ]);
  const runner = createComparisonRunner(
    { asAbsolutePath: relative => path.resolve(__dirname, "..", relative) },
    () => ({ get: () => undefined }), () => {},
  );
  const rule = path.join(directory, "compare.ncr");
  const compare = async (golden, secondary, selection, ordered = false) => {
    await writeFile(rule, [
      "cmpOpenFsdb reference.vcd candidate.vcd", `cmpSetCmpOption -time ${selection} -glitch ${ordered ? "T" : "F"}`,
      `cmpSetCmpTrigger GOLDEN -clock G: tb.clk -setup 0ns -hold 100ps -when G: {"tb.${golden}"}`,
      `cmpSetCmpTrigger SECONDARY -clock S: tb.clk -setup 0ns -hold 100ps -when S: {"tb.${secondary}"}`,
      "cmpSetSignalPair tb.held", "cmpSetSignalPair tb.recovers", "cmpSetSignalPair tb.fresh",
      ...(ordered ? ["cmpSetSignalPair tb.reopened_pulse", "cmpSetSignalPair tb.terminal_pulse"] : []),
      "cmpCompare", "",
    ].join("\n"));
    const result = await runner.fromTool(directory, { project: rule, engine: "workbench" }, operation());
    assert.equal(result.complete, true);
    assert.deepEqual(result.issues, []);
    return result;
  };
  const fs = tick => String(tick * 100000);
  for (const [golden, secondary, end, side, anchor, expected] of [
    ["gate", "early", "10.9", "reference", 90, { held: [[10, 30]], recovers: [[10, 11]], fresh: [] }],
    ["gate", "early", "13", "reference", 130, { held: [[10, 71], [130, 111]], recovers: [[10, 11], [110, 91]], fresh: [[130, 111]] }],
    ["gate", "gate", "13", "reference", 130, { held: [[10, 91], [130, 130]], recovers: [[10, 11], [110, 111]], fresh: [[130, 130]] }],
    ["early", "gate", "12.9", "candidate", 110, { held: [[10, 71], [90, 111]], recovers: [[10, 71], [90, 111]], fresh: [] }],
    ["early", "gate", "13", "candidate", 130, { held: [[10, 71], [90, 130]], recovers: [[10, 11], [80, 91], [110, 111]], fresh: [] }],
  ]) {
    const result = await compare(golden, secondary, `(0ns,${end}ns)`);
    for (const [signal, spans] of Object.entries(expected)) {
      const pair = result.pairs.findIndex(row => row.reference === "tb." + signal);
      assert.deepEqual(result.differences.filter(row => row.pair === pair).map(row =>
        [row.startFs, row.endFsExclusive, row.candidateStartFs, row.candidateEndFsExclusive]),
      spans.map(([from, to]) => [fs(from), fs(to), fs(from), fs(to)]));
    }
    const anchors = end === "10.9" ? new Set([fs(10), fs(anchor)]) : new Set([fs(anchor)]);
    assert.equal(result.conditionExhaustions.length, 3);
    assert.deepEqual(new Set(result.conditionExhaustions.map(row => row.side)), new Set([side]));
    assert.deepEqual(new Set(result.conditionExhaustions.map(row => row.startFs)), anchors);
  }
  for (const [golden, secondary, selection, heldWindows, exhaustion] of [
    ["early", "gate", "(0ns,9ns) (9ns,13ns)", [[0, 10, 71]], [0, "candidate", 90, 90]],
    ["gate", "early", "(0ns,9ns) (9ns,13ns)", [[0, 10, 30]], [0, "reference", 90, 90]],
    ["gate", "early", "(0ns,6.5ns) (7.5ns,13ns)", [[0, 10, 11], [1, 110, 111]], [1, "reference", 130, 130]],
    ["gate", "early", "(0ns,6.5ns) (9.5ns,13ns)", [[0, 10, 11], [1, 110, 130]], undefined],
  ]) {
    const result = await compare(golden, secondary, selection);
    const held = result.pairs.findIndex(row => row.reference === "tb.held");
    assert.deepEqual(result.differences.filter(row => row.pair === held).map(row =>
      [row.window, row.startFs, row.endFsExclusive]),
    heldWindows.map(([window, from, to]) => [window, fs(from), fs(to)]));
    const [window, side, from, to] = exhaustion ?? [];
    assert.deepEqual(result.conditionExhaustions.filter(row => row.pair === held).map(row =>
      [row.window, row.side, row.startFs, row.endFs]),
    exhaustion ? [[window, side, fs(from), fs(to)]] : []);
  }
  for (const [secondary, selection, reopeningClose, terminalClose, window] of [
    ["early", "(0ns,13ns)", 91, 111, 0],
    ["gate", "(0ns,8.9ns) (8.9ns,13ns)", 111, 130, 1],
  ]) {
    const result = await compare("gate", secondary, selection, true);
    const pulses = result.differences.filter(row => result.pairs[row.pair].reference.endsWith("_pulse"));
    assert.deepEqual(pulses.map(row => [
      row.window, row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.orderedChanges,
    ]), [
      [window, fs(110), fs(reopeningClose), "0", "1", { reference: [], candidate: ["1", "0"] }],
      [window, fs(130), fs(terminalClose), "0", "1", { reference: [], candidate: ["1", "0"] }],
    ]);
  }
});

test("saved scope rules pair renamed and nested signals with directional state maps", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-scopes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const open = async (name, scope, signal, value, extra = "") => {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(
      filename,
      "$timescale 1ns $end\n$scope module " +
        scope +
        " $end\n" +
        "$var wire 1 ! " +
        signal +
        " $end\n" +
        extra +
        "$scope module child $end\n$var wire 1 # q $end\n$upscope $end\n" +
        "$upscope $end\n$enddefinitions $end\n#0\n" +
        value +
        "!\n0#\n#10\n",
    );
    const backend = new Backend(
      path.resolve(__dirname, "../bin/wave-backend-independent"),
    );
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [left, right, ambiguous] = await Promise.all([
    open("left", "rtl", "valid_o", 0),
    open("right", "netlist", "valid", 1),
    open("ambiguous", "rtl", "valid_o", 0, "$var wire 1 % valid $end\n"),
  ]);
  const pairRules = [
    {
      referenceScope: "rtl",
      candidateScope: "netlist",
      nameMaps: [{ referenceSuffix: "_o" }, {
        referencePattern: "child.%C",
        candidatePattern: "child.%1C",
      }],
      typeVariables: { C: { type: "char" } },
    },
  ];
  const filename = path.join(directory, "mapped.waveproj");
  await saveComparisonProject(filename, {
    reference: path.join(directory, "left.vcd"),
    candidate: path.join(directory, "right.vcd"),
    pairs: [],
    pairRules,
    stateMap: { "01": "equal", 10: "different" },
  });
  const project = await readComparisonProject(filename);
  const result = await compareWaveforms(left, right, project, operation());
  assert.equal(result.complete, true);
  assert.deepEqual(result.pairs, [
    { reference: "rtl.valid_o", candidate: "netlist.valid" },
    { reference: "rtl.child.q", candidate: "netlist.child.q" },
  ]);
  assert.equal(result.firstDifference, null);
  const direct = await compareWaveforms(
    left,
    right,
    {
      pairs: [],
      pairRules: [{ ...pairRules[0], recursive: false }],
      stateMap: { "01": "different" },
    },
    operation(),
  );
  assert.equal(direct.pairs.length, 1);
  assert.equal(direct.firstDifference.candidateValue, "1");
  const reversed = await compareWaveforms(
    right,
    left,
    {
      pairs: [{ reference: "netlist.valid", candidate: "rtl.valid_o" }],
      stateMap: project.stateMap,
    },
    operation(),
  );
  assert.equal(reversed.firstDifference.referenceValue, "1");
  const conflict = await compareWaveforms(
    ambiguous,
    right,
    project,
    operation(),
  );
  assert.equal(conflict.complete, false);
  assert.deepEqual(conflict.mappingIssues, [
    {
      rule: 0,
      side: "candidate",
      signal: "netlist.valid",
      reason: "ambiguousSignal",
    },
  ]);
});

test("time comparison reports single-tick glitches even at the requested start", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-glitch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header =
    "$timescale 1ns $end\n$scope module top $end\n" +
    "$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n";
  const open = async (name, contents) => {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(filename, contents);
    const backend = new Backend(
      path.resolve(__dirname, "../bin/wave-backend-independent"),
    );
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  };
  const [steady, glitch, unknown, delayed, recovered, high] = await Promise.all([
    open("steady", header + "#10\n"),
    open("glitch", header + "#5\n1!\n0!\n#10\n"),
    open("unknown", header + "#5\nx!\n0!\n#10\n"),
    open("delayed", header + "#6\n1!\n0!\n#10\n"),
    open("recovered", header + "#4\n1!\n#5\n0!\n#10\n"),
    open("high", header + "#5\n1!\n#10\n"),
  ]);
  const options = {
    pairs: [{ reference: "top.q", candidate: "top.q" }],
    startFs: "5000000",
    toleranceFs: "1",
  };
  const glitchResult = await compareWaveforms(
    steady,
    glitch,
    options,
    operation(),
  );
  assert.equal(glitchResult.complete, true);
  assert.equal(glitchResult.digitalSampling, "ordered");
  assert.deepEqual(glitchResult.firstDifference, {
    pair: 0,
    startFs: "5000000",
    endFsExclusive: "5000000",
    referenceTick: "5",
    candidateTick: "5",
    referenceValue: "0",
    candidateValue: "0",
    orderedChanges: { reference: [], candidate: ["1", "0"] },
  });
  const fallback = await compareWaveforms(
    steady,
    { ...glitch, meta: { ...glitch.meta, supportsOrderedHistory: false } },
    options,
    operation(),
  );
  assert.equal(fallback.digitalSampling, "stable");
  assert.equal(fallback.firstDifference, null);
  const slotEnd = source => ({ ...source, meta: { ...source.meta, supportsOrderedHistory: false } });
  const nativeGlitch = {
    ...options, digitalSampling: "ordered", nativeMaxErrorsPerSignal: 100,
    edgeTolerance: { earlyFs: "0", lateFs: "0" },
  };
  for (const [reference, candidate, expectedHistory, expectedValue] of [
    [slotEnd(steady), glitch, { reference: false, candidate: true }, ["0", "1"]],
    [glitch, slotEnd(steady), { reference: true, candidate: false }, ["1", "0"]],
    [slotEnd(steady), slotEnd(high), { reference: false, candidate: false }, ["0", "1"]],
  ]) {
    const replay = await compareWaveforms(reference, candidate, nativeGlitch, operation());
    assert.equal(replay.complete, true);
    assert.deepEqual(replay.orderedHistory, expectedHistory);
    assert.deepEqual([replay.firstDifference.referenceValue, replay.firstDifference.candidateValue], expectedValue);
    for (const side of ["reference", "candidate"]) {
      if (!expectedHistory[side]) assert.equal(replay.firstDifference.changeOrders?.[side], undefined);
    }
  }
  await assert.rejects(compareWaveforms(slotEnd(steady), glitch,
    { ...options, digitalSampling: "ordered" }, operation()), /requires event history/);
  const stable = await compareWaveforms(
    steady,
    glitch,
    { ...options, digitalSampling: "stable" },
    operation(),
  );
  assert.equal(stable.firstDifference, null);
  const masked = await compareWaveforms(
    steady,
    unknown,
    { ...options, ignoreX: true },
    operation(),
  );
  assert.equal(masked.firstDifference, null);
  const same = await compareWaveforms(glitch, glitch, options, operation());
  assert.equal(same.firstDifference, null);

  const rule = path.join(directory, "glitch.ncr");
  async function compareOrdered(left, right, flags) {
    await writeFile(rule, [
      "cmpOpenFsdb steady.vcd glitch.vcd", "cmpSetCmpOption -glitch T " + flags,
      "cmpSetSignalPair top.q", "cmpCompare",
    ].join("\n"));
    const result = await compareWaveforms(left, right, await readNCompareRule(rule), operation());
    assert.equal(result.complete, true);
    return result.differences.map(row => [row.startFs, row.endFsExclusive, row.referenceValue, row.candidateValue, row.changeOrders]);
  }
  for (const tolerance of ["", "-tolerance 0ns", "-tolerance 2ns"])
    assert.deepEqual(await compareOrdered(steady, glitch, `${tolerance} -time (5ns,8ns)`),
      [["5000000", "5000000", "0", "1", { reference: 0, candidate: 1 }]]);
  assert.deepEqual(await compareOrdered(glitch, delayed, "-tolerance 2ns -time (4ns,8ns)"), []);
  assert.deepEqual(await compareOrdered(glitch, delayed, "-tolerance 2ns -time (5ns,8ns)"), [
    ["5000000", "5000000", "1", "0", { reference: 1, candidate: 0 }],
    ["6000000", "6000000", "0", "1", { reference: 0, candidate: 1 }],
  ]);
  assert.deepEqual(await compareOrdered(recovered, steady, "-tolerance 2ns -time (5ns,8ns)"), []);
  assert.deepEqual(await compareOrdered(steady, high, "-tolerance 2ns"),
    [["5000000", "10000000", "0", "1", { reference: 0, candidate: 1 }]]);

  for (const digitalSampling of ["stable", "ordered"]) {
    const strobe = { periodFs: "8000000", delayFs: "4000000", widthFs: "2000000" };
    const settings = { pairs: options.pairs, digitalSampling, trigger: { reference: strobe, candidate: strobe } };
    const checked = await compareWaveforms(steady, glitch, settings, operation());
    assert.equal(checked.complete, true);
    assert.equal(checked.firstDifference, null);
    assert.deepEqual(checked.stabilityViolations, [{
      pair: 0, side: "candidate", kind: "cycle",
      sampleFs: "4000000", startFs: "4000000", endFs: "6000000", changeFs: "5000000", changeTick: "5",
    }]);
    const edge = { ...strobe, delayFs: "5000000", widthFs: "1000000" };
    const atBoundary = await compareWaveforms(steady, glitch, {
      ...settings, trigger: { reference: edge, candidate: edge },
    }, operation());
    assert.deepEqual(atBoundary.stabilityViolations, []);
    assert.equal(atBoundary.firstDifference, null);
  }
});

test("nCompare edge tolerance preserves unmatched pulses and both time anchors", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-edge-tolerance-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = "$timescale 1ns $end\n$scope module tb $end\n" +
    "$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n";
  async function open(name, changes) {
    const file = path.join(directory, name + ".vcd");
    await writeFile(file, header + changes + "#40\n");
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: file }) };
  }
  const [left, right] = await Promise.all([
    open("ref", "#10\n1!\n#20\n0!\n"),
    open("cand", "#8\n1!\n#9\n0!\n#12\n1!\n#22\n0!\n"),
  ]);
  const pathToRule = path.join(directory, "compare.ncr");
  const compare = async tolerance => {
    await writeFile(pathToRule, "cmpOpenFsdb ref.vcd cand.vcd\n" +
      "cmpSetCmpOption -tolerance " + tolerance + "\ncmpSetSignalPair tb.q\ncmpCompare\n");
    return compareWaveforms(left, right, await readNCompareRule(pathToRule, operation()), operation());
  };
  const symmetric = await compare("2ns");
  assert.equal(symmetric.complete, true);
  assert.deepEqual(symmetric.differences.map(row =>
    [row.startFs, row.candidateStartFs, row.endFsExclusive, row.candidateEndFsExclusive]),
    [["10000000", "9000000", "12000000", "12000000"]]);
  const lateOnly = await compare("0ns 2ns");
  assert.deepEqual(lateOnly.differences.map(row => [row.startFs, row.endFsExclusive]), [["8000000", "9000000"]]);
});

test("transaction pairing preserves matching same-ID requests around a retry", async () => {
  const selection = {
    decoderId: "opentitan.tlul",
    bindings: {},
    start: "0",
    end: "50",
  };
  const txn = (start, data) => ({
    start: String(start),
    end: String(start + 1),
    label: "Get",
    fields: { source: 7, address: 4096, data },
  });
  const compare = (left, right, extra) =>
    compareTransactions(
      {
        reference: { ...selection, waveform: "left" },
        candidate: { ...selection, waveform: "right" },
        identity: ["source", "address"],
        ...extra,
      },
      async ({ waveform }) => ({
        scale: "1ns",
        result: {
          transactions: waveform === "left" ? left : right,
          warnings: [],
        },
      }),
      operation(),
    );
  const result = await compare(
    [txn(10, "aa"), txn(30, "bb")],
    [txn(11, "aa"), txn(21, "cc"), txn(31, "bb")],
    { candidateOffsetFs: "-1000000" },
  );
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.rows.map((row) => [
      row.reference?.start,
      row.candidate?.start,
      row.differences,
    ]),
    [
      ["10", "11", []],
      ["30", "31", []],
      [undefined, "21", ["missingReference"]],
    ],
  );
  const ambiguous = await compare(
    [txn(10, "aa")],
    [txn(8, "aa"), txn(12, "aa")],
  );
  assert.equal(ambiguous.complete, false);
  assert.deepEqual(
    ambiguous.gaps.map(({ reason }) => reason),
    ["ambiguousIdentity", "ambiguousIdentity", "ambiguousIdentity"],
  );
  const atOriginalStart = await compare(
    [txn(10, "aa"), { ...txn(30, "bb"), end: "34" }],
    [txn(10, "aa"), txn(30, "retry"), { ...txn(32, "bb"), end: "36" }],
  );
  assert.equal(atOriginalStart.complete, true);
  assert.deepEqual(atOriginalStart.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["10", "10", []],
    ["30", "32", ["start", "end"]],
    [undefined, "30", ["missingReference"]],
  ]);
  const responseError = await compare(
    [txn(10, "ok")],
    [txn(10, "error"), txn(20, "ok")],
  );
  assert.deepEqual(responseError.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["10", "10", ["data"]],
    [undefined, "20", ["missingReference"]],
  ]);
  const interleaved = await compare(
    [txn(2, "lead"), txn(10, "aa"), txn(20, "bb"), txn(30, "tail")],
    [txn(3, "lead"), txn(10, "bb"), txn(20, "aa"), txn(31, "tail")],
  );
  assert.equal(interleaved.complete, false);
  assert.deepEqual(interleaved.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["2", "3", ["start", "end"]],
    ["10", undefined, ["ambiguousIdentity"]],
    ["20", undefined, ["ambiguousIdentity"]],
    ["30", "31", ["start", "end"]],
    [undefined, "10", ["ambiguousIdentity"]],
    [undefined, "20", ["ambiguousIdentity"]],
  ]);
  const sameTick = await compare(
    [txn(10, "aa"), txn(10, "bb")],
    [txn(10, "bb"), txn(10, "aa")],
  );
  assert.equal(sameTick.complete, true);
  assert.deepEqual(sameTick.rows.map(row => [
    row.reference?.fields.data, row.candidate?.fields.data, row.differences,
  ]), [["aa", "aa", []], ["bb", "bb", []]]);
  const handshake = (start, latency) => ({
    ...txn(start, "aa"),
    end: String(start + latency + 1),
    points: [
      { channel: "A", label: "Get", tick: String(start) },
      { channel: "D", label: "AccessAckData", tick: String(start + latency) },
    ],
  });
  const repeated = await compare(
    [handshake(4, 4), handshake(14, 6)],
    [handshake(8, 4), handshake(18, 2), handshake(24, 6)],
  );
  assert.equal(repeated.complete, true);
  assert.deepEqual(repeated.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["4", "8", ["start", "end"]],
    ["14", "24", ["start", "end"]],
    [undefined, "18", ["missingReference"]],
  ]);
  const delayedRequest = (start, wait, data = "aa") => ({
    ...handshake(start, 6),
    fields: { ...txn(start, data).fields, wait_cycles: wait / 2, latency_cycles: (6 - wait) / 2 },
    points: [
      { channel: "A", label: "Wait", tick: String(start) },
      { channel: "A", label: "Get", tick: String(start + wait) },
      { channel: "D", label: "AccessAckData", tick: String(start + 6) },
    ],
  });
  for (const fields of [undefined, ["data"]]) {
    const sameIntervalRetry = await compare(
      [delayedRequest(4, 2)],
      [delayedRequest(4, 4), delayedRequest(16, 2)],
      { fields },
    );
    assert.deepEqual(sameIntervalRetry.rows.map(row => [
      row.reference?.start, row.candidate?.start, row.differences,
    ]), [
      ["4", "16", ["start", "end"]],
      [undefined, "4", ["missingReference"]],
    ]);
  }
  const errorAtSameInterval = await compare(
    [delayedRequest(4, 2)],
    [delayedRequest(4, 2, "error"), delayedRequest(16, 2)],
  );
  assert.deepEqual(errorAtSameInterval.rows.map(row => [
    row.reference?.start, row.candidate?.start, row.differences,
  ]), [
    ["4", "4", ["data"]],
    [undefined, "16", ["missingReference"]],
  ]);
});

test("FSDB transaction pairing prefers a unique equal payload within both enabled tolerances", () => {
  const { compareTransactionRecords } = require("../dist/wave-transaction-compare");
  const txn = (start, end, acceptDelay) => ({
    start, end, label: "Get", fields: { source: 7, acceptDelay },
  });
  const compare = (startToleranceFs, endToleranceFs) => compareTransactionRecords({
    identity: ["source"], fields: ["acceptDelay"], startToleranceFs, endToleranceFs,
  }, {
    scale: "1ns", transactions: [txn("3", "9", 2)], truncated: false, warnings: [],
  }, {
    scale: "1ps", transactions: [txn("3000", "9000", 4), txn("13000", "19000", 2)],
    truncated: false, warnings: [],
  }, operation(), undefined, true);
  const rows = result => result.rows.map(row => [row.reference?.start, row.candidate?.start, row.differences]);
  assert.deepEqual(rows(compare("10000000", "10000000")), [
    ["3", "13000", []], [undefined, "3000", ["missingReference"]],
  ]);
  for (const [start, end] of [["0", "0"], ["9999999", "10000000"], ["10000000", "9999999"]])
    assert.deepEqual(rows(compare(start, end)), [
      ["3", "3000", ["acceptDelay"]], [undefined, "13000", ["missingReference"]],
    ]);
});

test("FSDB transaction pairing resolves repeated payloads using both tolerance windows", () => {
  const { compareTransactionRecords } = require("../dist/wave-transaction-compare");
  const stream = intervals => ({
    scale: "1ns", truncated: false, warnings: [],
    transactions: intervals.map(([start, end]) => ({
      start: String(start), end: String(end), label: "Get", fields: { source: 7, acceptDelay: 2 },
    })),
  });
  const compare = (left, right, options = {}) => compareTransactionRecords({
    identity: ["source"], fields: ["acceptDelay"],
    startToleranceFs: "10000000", endToleranceFs: "10000000", ...options,
  }, stream(left), stream(right), operation(), undefined, true);
  const pairs = result => result.rows.filter(row => row.reference && row.candidate)
    .map(row => [row.reference.start, row.candidate.start]);
  assert.deepEqual(pairs(compare(
    [[110, 120], [140, 150]],
    [[113, 123], [127, 132], [143, 153]],
  )), [["110", "113"], ["140", "143"]]);
  assert.deepEqual(pairs(compare(
    [[30, 40]],
    [[9, 34], [26, 27], [33, 43], [39, 60]],
  )), [["30", "33"]]);
  assert.deepEqual(pairs(compare(
    [[30, 40]],
    [[9, 34], [26, 27], [33, 43], [39, 60]],
    { compareStart: false, endToleranceFs: "5000000" },
  )), [["30", "33"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[94, 98], [101, 105]],
  )), [["100", "101"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[92, 96], [98, 102]],
  )), [["100", "98"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[101, 105], [110, 114]],
  )), [["100", "110"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[100, 107], [104, 108]],
  )), [["100", "100"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[98, 102], [101, 105], [104, 108]],
  )), [["100", "101"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[94, 98], [99, 103], [100, 108]],
  )), [["100", "100"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[98, 102], [101, 105], [104, 108], [109, 113]],
  )), [["100", "101"]]);
  const intervals = starts => starts.map(start => [start, start + 4]);
  assert.deepEqual(pairs(compare(intervals([100]), intervals([94, 96, 97, 103, 108]))),
    [["100", "108"]]);
  assert.deepEqual(pairs(compare(
    intervals([100]), intervals([92, 93, 94, 95, 96, 97, 98, 99, 101]),
  )), [["100", "99"]]);
  assert.equal(compare([[100, 104]], [[98, 102], [100, 104], [100, 106], [104, 108]])
    .rows.find(row => row.reference && row.candidate).candidate.end, "106");
  const endRejected = [[91, 106], [92, 132], [93, 108], [94, 109]];
  assert.deepEqual(pairs(compare([[100, 115]], endRejected)), [["100", "91"]]);
  assert.deepEqual(pairs(compare(endRejected, [[100, 115]])), [["91", "100"]]);
  assert.deepEqual(pairs(compare(
    [[100, 115]], [[91, 131], [92, 107], [93, 108], [94, 109], [95, 135]],
  )), [["100", "92"]]);
  assert.deepEqual(pairs(compare(
    [[100, 115]], [[91, 106], [92, 107], [100, 140], [100, 115], [102, 117]],
  )), [["100", "100"]]);
  const paired = result => result.rows.find(row => row.reference && row.candidate);
  const rejectedEnds = [[91, 131], [92, 132], [93, 133], [94, 134], [95, 135]];
  const fallback = paired(compare([[100, 115]], rejectedEnds));
  assert.equal(fallback.candidate.start, "94");
  assert.deepEqual(fallback.differences, ["end"]);
  const exactFallback = paired(compare([[100, 115]], [[91, 131], [100, 140], [100, 142], [101, 143]]));
  assert.equal(exactFallback.candidate.end, "142");
  assert.deepEqual(exactFallback.differences, ["end"]);
  const reverseFallback = paired(compare([[90, 130], [91, 131], [98, 138], [104, 119]], [[100, 115]]));
  assert.equal(reverseFallback.reference.start, "98");
  assert.deepEqual(reverseFallback.differences, ["end"]);
  assert.deepEqual(pairs(compare(intervals([96, 103]), intervals([95, 98, 105]))),
    [["96", "98"], ["103", "105"]]);
  assert.deepEqual(pairs(compare(intervals([96, 103]), intervals([96, 98, 105]))),
    [["96", "96"], ["103", "98"]]);
  assert.deepEqual(pairs(compare(intervals([94, 105]), intervals([94, 103]))),
    [["94", "94"]]);
  const pairedWithEndDifference = compare([[96, 104], [104, 112]], [[97, 105], [103, 143]]);
  assert.deepEqual(pairs(pairedWithEndDifference), [["96", "97"], ["104", "103"]]);
  assert.deepEqual(pairedWithEndDifference.rows.find(row => row.reference?.start === "104").differences, ["end"]);
  assert.equal(compare([[100, 104]], [[100, 104], [100, 108]])
    .rows.find(row => row.reference && row.candidate).candidate.end, "108");
  assert.equal(compare([[100, 104]], [[102, 110], [102, 103]])
    .rows.find(row => row.reference && row.candidate).candidate.end, "103");
  assert.deepEqual(pairs(compare(
    [[100, 104]], [[94, 98], [101, 105]], { compareStart: false },
  )), []);
  assert.deepEqual(pairs(compare(
    [[100, 104], [106, 110]], [[101, 105]],
  )), [["106", "101"]]);
  assert.deepEqual(pairs(compare(
    [[490, 495], [508, 510]], [[500, 504]],
  )), [["490", "500"]]);
  assert.deepEqual(pairs(compare(intervals([90, 96, 105]), intervals([100]))), [["96", "100"]]);
  assert.deepEqual(pairs(compare(intervals([90, 101, 102]), intervals([100]))), [["90", "100"]]);
  assert.deepEqual(pairs(compare(intervals([95, 96, 97, 98, 102, 109]), intervals([100]))),
    [["102", "100"]]);
  assert.equal(compare([[100, 104], [100, 108]], [[100, 104]])
    .rows.find(row => row.reference && row.candidate).reference.end, "108");
  assert.equal(compare([[102, 110], [102, 103]], [[100, 104]])
    .rows.find(row => row.reference && row.candidate).reference.end, "103");
  assert.deepEqual(pairs(compare(
    [[94, 98], [101, 105]], [[100, 104]], { startToleranceFs: "7000000" },
  )), [["101", "100"]]);
  assert.deepEqual(pairs(compare(
    [[94, 98], [102, 106]], [[100, 104]], { startToleranceFs: "7000000" },
  )), [["94", "100"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104], [106, 110]], [[101, 105]], { compareStart: false },
  )), []);
  assert.deepEqual(pairs(compare(
    [[60, 64], [64, 68]], [[52, 56], [60, 64]],
  )), [["60", "52"], ["64", "60"]]);
  assert.deepEqual(pairs(compare(
    [[60, 64], [64, 68]], [[52, 56], [60, 64]],
    { compareStart: false },
  )), [["60", "52"], ["64", "60"]]);
  assert.deepEqual(pairs(compare(
    [[100, 104], [104, 108], [140, 144], [144, 148]],
    [[92, 96], [101, 105], [106, 110], [133, 137], [141, 145]],
  )), [["100", "101"], ["104", "106"], ["140", "133"], ["144", "141"]]);
  assert.deepEqual(pairs(compare(intervals([97, 103]), intervals([94, 98, 100, 106]))),
    [["97", "98"], ["103", "106"]]);
  assert.deepEqual(pairs(compare(intervals([94, 98, 100, 106]), intervals([97, 103]))),
    [["98", "97"], ["100", "103"]]);
  const duplicateBegins = compare(intervals([97, 103]), [[94, 98], [97, 101], [97, 103], [103, 107]]);
  assert.equal(duplicateBegins.rows.find(row => row.reference?.start === "97").candidate.end, "103");
  const endOverlap = [[96, 104], [104, 112]];
  const tailOverrun = [[97, 105], [99, 107], [104, 145]];
  const pairedTail = compare(endOverlap, tailOverrun);
  assert.deepEqual(pairs(pairedTail), [["96", "99"], ["104", "104"]]);
  assert.deepEqual(pairedTail.rows.find(row => row.reference?.start === "104").differences, ["end"]);
  assert.deepEqual(pairs(compare(tailOverrun, endOverlap)), [["99", "96"], ["104", "104"]]);
  assert.deepEqual(pairs(compare(endOverlap, [[94, 102], [104, 145], [105, 113]])),
    [["96", "94"], ["104", "105"]]);
  const threeRefs = [[96, 104], [100, 108], [104, 112]];
  const rejectedLast = compare(threeRefs, [[95, 103], [96, 104], [100, 108], [104, 145]]);
  assert.deepEqual(pairs(rejectedLast), [["96", "96"], ["100", "100"], ["104", "104"]]);
  assert.deepEqual(rejectedLast.rows.find(row => row.reference?.start === "104").differences, ["end"]);
  assert.deepEqual(pairs(compare(threeRefs, [[96, 104], [100, 108], [104, 145], [105, 113]])),
    [["96", "96"], ["100", "100"], ["104", "105"]]);
  assert.deepEqual(pairs(compare(threeRefs, [[96, 104], [98, 106], [102, 110], [104, 145]])),
    [["96", "96"], ["100", "98"], ["104", "104"]]);
  assert.deepEqual(pairs(compare(threeRefs, [[96, 104], [97, 105], [104, 145], [105, 113]])),
    [["96", "96"], ["100", "97"], ["104", "105"]]);
  assert.equal(compare(threeRefs, [[96, 104], [100, 107], [100, 108], [104, 145]])
    .rows.find(row => row.reference?.start === "100").candidate.end, "108");
  const twoRefs = [[97, 105], [103, 111]];
  const twoByFour = compare(twoRefs, [[94, 102], [98, 106], [100, 108], [106, 147]]);
  assert.deepEqual(pairs(twoByFour), [["97", "98"], ["103", "100"]]);
  const exactEndOverrun = compare(twoRefs, [[96, 104], [97, 138], [100, 108], [103, 111]]);
  assert.deepEqual(pairs(exactEndOverrun), [["97", "97"], ["103", "103"]]);
  assert.deepEqual(exactEndOverrun.rows.find(row => row.reference?.start === "97").differences, ["end"]);
  assert.deepEqual(pairs(compare([[94, 102], [98, 106], [100, 141], [106, 114]], twoRefs)),
    [["94", "97"], ["98", "103"]]);
  assert.deepEqual(pairs(compare(twoRefs, [[94, 135], [98, 139], [100, 108], [106, 114]])),
    [["97", "100"], ["103", "106"]]);
  assert.deepEqual(pairs(compare(twoRefs, [[94, 102], [98, 106], [100, 141], [106, 147]])),
    [["97", "94"], ["103", "98"]]);
  assert.deepEqual(pairs(compare(endOverlap, [[94, 135], [96, 104], [100, 108], [107, 115]])),
    [["96", "96"], ["104", "100"]]);
  const crossingLead = compare([[93, 101], [95, 103], [101, 109], [105, 146]], endOverlap);
  assert.deepEqual(pairs(crossingLead), [["95", "96"], ["105", "104"]]);
  assert.deepEqual(crossingLead.rows.find(row => row.reference?.start === "105").differences, ["end"]);
});

test("comparison preserves exact physical time across differing scales above 2^53", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function makeWave(name, scale, signal, times, values) {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(
      filename,
      [
        "$timescale " + scale + " $end",
        "$scope module top $end",
        "$var wire 2 ! " + signal + " [1:0] $end",
        "$upscope $end",
        "$enddefinitions $end",
        ...times.flatMap((tick, index) => [
          "#" + tick,
          "b" + values[index] + " !",
        ]),
      ].join("\n") + "\n",
    );
    const backend = new Backend(
      path.resolve(__dirname, "../bin/wave-backend-independent"),
    );
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const reference = await makeWave(
    "reference",
    "1ps",
    "input",
    [large, large + 2n, large + 4n, large + 6n],
    ["00", "xz", "10", "01"],
  );
  const candidate = await makeWave(
    "candidate",
    "100fs",
    "output",
    [large * 10n, large * 10n + 10n, large * 10n + 30n, large * 10n + 50n],
    ["00", "01", "10", "01"],
  );
  const options = {
    pairs,
    candidateOffsetFs: "1000",
    startFs: String(large * 1000n + 1500n),
  };
  const result = await compareWaveforms(
    reference,
    candidate,
    options,
    operation(),
  );
  assert.equal(result.complete, true);
  assert.deepEqual(result.firstDifference, {
    pair: 0,
    startFs: String(large * 1000n + 2000n),
    endFsExclusive: String(large * 1000n + 4000n),
    referenceTick: String(large + 2n),
    candidateTick: String(large * 10n + 10n),
    referenceValue: "xz",
    candidateValue: "01",
  });
  assert.equal(
    (
      await compareWaveforms(
        reference,
        candidate,
        {
          ...options,
          ignoreX: true,
          ignoreZ: true,
        },
        operation(),
      )
    ).firstDifference,
    null,
  );
  const noOverlap = await compareWaveforms(
    reference,
    candidate,
    {
      pairs,
      candidateOffsetFs: String(large * 1000n + 100000n),
    },
    operation(),
  );
  assert.equal(noOverlap.reason, "noOverlap");
  const missing = await compareWaveforms(
    reference,
    candidate,
    {
      pairs: [{ reference: "top.missing", candidate: "top.output" }],
    },
    operation(),
  );
  assert.deepEqual(missing.issues, [
    { pair: 0, side: "reference", reason: "missingSignal" },
  ]);
});

test("ordered truncated queries preserve all events at a page boundary", async () => {
  const events = ["0", "1", "1", "2", "3", "4", "5"].map((time, index) => [
    time,
    String(index % 2),
  ]);
  const source = {
    backend: {
      async request(_method, { start, limit }) {
        const slice = events.filter(([time]) => Number(time) >= Number(start));
        return {
          id: {
            events: slice.slice(0, limit),
            truncated: slice.length > limit,
          },
        };
      },
    },
  };
  const result = [];
  for await (const event of readSignalEvents(
    source,
    { id: "id" },
    0n,
    5n,
    operation(),
    true,
    3,
  ))
    result.push([String(event[0]), event[1]]);
  assert.deepEqual(result, events);
});

test("comparison project saves run references relative to the project directory", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "comparison-project-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "comparison.waveproj");
  const project = {
    reference: path.join(directory, "baseline", "run.waveproj"),
    candidate: path.join(directory, "modified", "run.waveproj"),
    pairs,
    candidateOffsetFs: "-50",
    toleranceFs: "2",
  };
  await saveComparisonProject(filename, project);
  assert.deepEqual(await readComparisonProject(filename), project);
});

test("cycle alignment pairs reset-relative sampling edges with different phases and lengths", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-clock-compare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function wave(name, events) {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(
      filename,
      "$timescale 1ns $end\n$scope module top $end\n" +
        "$var wire 1 ! clk $end\n$var wire 1 @ reset $end\n$var wire 1 # valid $end\n" +
        "$upscope $end\n$enddefinitions $end\n#0\n0!\n0@\n0#\n" +
        events,
    );
    const backend = new Backend(
      path.resolve(__dirname, "../bin/wave-backend-independent"),
    );
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const reference = await wave(
    "reference",
    "#1\n1@\n#2\n1!\n1#\n#3\n0!\n#4\n1!\n0#\n#5\n0!\n#6\n1!\n",
  );
  const candidate = await wave(
    "candidate",
    "#11\n1@\n#12\n1!\n1#\n#13\n0!\n#14\n1!\n0#\n1#\n#15\n0#\n",
  );
  const rule = {
    clock: "top.clk",
    edge: "rising",
    gate: { signal: "top.reset", value: "1" },
  };
  const aligned = await compareWaveforms(
    reference,
    candidate,
    {
      pairs: [{ reference: "top.valid", candidate: "top.valid" }],
      alignment: { reference: rule, candidate: rule },
    },
    operation(),
  );
  assert.deepEqual(aligned.firstDifference, {
    pair: 0,
    cycle: 1,
    startFs: "4000000",
    endFsExclusive: "4000001",
    referenceTick: "4",
    candidateTick: "14",
    referenceValue: "0",
    candidateValue: "1",
  });
  assert.equal(aligned.complete, false);
  assert.equal(aligned.alignment.referenceCycles, 3);
  assert.equal(aligned.alignment.candidateCycles, 2);
  const resetOnly = {
    pairs: [{ reference: "top.valid", candidate: "top.valid" }],
    alignment: {
      reference: { gate: rule.gate },
      candidate: { gate: rule.gate },
    },
  };
  const timeAligned = await compareWaveforms(
    reference,
    candidate,
    resetOnly,
    operation(),
  );
  assert.equal(timeAligned.alignment.candidateOffsetFs, "-10000000");
  assert.equal(timeAligned.firstDifference.referenceTick, "4");
  assert.equal(timeAligned.firstDifference.candidateTick, "14");
  assert.equal(
    (
      await compareWaveforms(
        reference,
        candidate,
        {
          ...resetOnly,
          toleranceFs: "1000000",
        },
        operation(),
      )
    ).firstDifference,
    null,
  );
  const query = {
    conditions: [
      { signal: "top.valid", from: "1", value: "0" },
      { signal: "top.reset", value: "?" },
    ],
  };
  assert.deepEqual(
    await findWaveEvent(candidate, { ...query, tick: "12" }, operation()),
    { tick: "15", values: ["0", "1"] },
  );
  assert.equal(
    await findWaveEvent(
      candidate,
      { ...query, direction: "previous", tick: "15" },
      operation(),
    ),
    null,
  );
  const ordered = await orderedWaveEvents(
    candidate,
    "top.valid",
    "14",
    operation(),
  );
  assert.equal(ordered.stable, "1");
  assert.deepEqual(ordered.changes, [
    { order: 1, value: "0" },
    { order: 2, value: "1" },
  ]);
  const stableOnly = await orderedWaveEvents(
    {
      ...candidate,
      meta: { ...candidate.meta, supportsOrderedHistory: false },
    },
    "top.valid",
    "14",
    operation(),
  );
  assert.equal(stableOnly.ordered, false);
  assert.deepEqual(stableOnly.changes, [{ order: undefined, value: "1" }]);
  const fsm = await inspectStateMachine(
    reference,
    {
      signal: "top.valid",
      tick: "2",
      states: { 0: "IDLE", 1: "BUSY" },
      sequence: ["IDLE", "BUSY", "IDLE"],
    },
    operation(),
  );
  assert.equal(fsm.current.label, "BUSY");
  assert.deepEqual(fsm.matches, [{ start: "0", end: "4" }]);
  assert.equal(fsm.transitions[1].from.label, "BUSY");
  assert.deepEqual(fsm.transitions[0].occurrences, ["2"]);
});

test("FSM navigation reads transitions beyond the presentation limit and keeps the last ordered edge", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-fsm-transitions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "fsm.vcd");
  await writeFile(file, [
    "$timescale 1ns $end", "$scope module tb $end", "$var reg 2 ! state $end",
    "$upscope $end", "$enddefinitions $end", "#0", "b00 !",
    ...Array.from({ length: 600 }, (_, i) => "#" + (i + 1) + "\nb" + ((i + 1) % 2) + " !"),
    "#601", "b01 !", "b10 !", "b00 !", "#1000000", "",
  ].join("\n"));
  const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend"));
  t.after(() => backend.dispose());
  const meta = await backend.request("open", { path: file });
  assert.equal(meta.supportsOrderedHistory, true);
  const source = { backend, meta };
  const signal = meta.signals.find(({ name }) => name === "state[1:0]" || name === "state");
  const result = await inspectStateMachine(source, { signal: "tb.state", tick: "599" }, operation());
  const rising = result.transitions.find(({ from, to }) => from.bits === "00" && to.bits === "01");
  assert.equal(rising.occurrencesTruncated, true);
  assert.equal(rising.occurrences.at(-1), "511");
  assert.deepEqual(result.activeTransition, { tick: "599", from: "00", to: "01" });
  const seek = (tick, direction) => findStateTransition(source, signal, tick, direction, operation());
  assert.deepEqual(await seek("598", "next"), result.activeTransition);
  assert.deepEqual(await seek("600", "previous"), result.activeTransition);
  assert.deepEqual(await seek("999999", "active"), { tick: "601", from: "10", to: "00" });
  assert.equal(await seek("0", "previous"), undefined);
  assert.equal(await seek("601", "next"), undefined);
});

test("FSM samples unchanged states at delayed clock edges and searches named loop sequences", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-fsm-clock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "fsm.vcd");
  await writeFile(file, [
    "$timescale 1ns $end", "$scope module tb $end", "$var reg 2 ! state $end",
    '$var wire 1 " clk $end', "$var reg 2 % clean $end", "$upscope $end", "$enddefinitions $end", "#0", "b00 !", "b00 %", '0"',
    "#5", '1"', "#10", '0"', "#15", '1"', "#17", "b01 !", "b01 %", "#20", '0"',
    "#25", '1"', "#30", '0"', "#35", '1"', "#37", "b00 !", "b10 !", "b10 %", "#40", '0"',
    "#45", '1"', "#47", "b00 !", "b00 %", "#50", '0"', "#55", '1"', "#57", "",
  ].join("\n"));
  const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend"));
  t.after(() => backend.dispose());
  const meta = await backend.request("open", { path: file });
  const source = { backend, meta };
  const signal = meta.signals.find(({ name }) => name === "state[1:0]" || name === "state");
  const clock = { signal: "tb.clk", edge: "rising", delay: "2" };
  const states = { "00": "IDLE", "01": "BUSY", "10": "DONE" };
  const sequences = [
    { name: "fixed", states: ["IDLE", "BUSY:2", "DONE"] },
    { name: "variable", states: ["IDLE", "BUSY:*", "DONE"] },
    { name: "same", states: ["BUSY", "BUSY"] },
  ];
  const inspect = (sequenceName, overrides) => inspectStateMachine(source, {
    signal: "tb.state", states, clock, sequences, sequenceName, ...overrides,
  }, operation());
  assert.deepEqual((await inspect("fixed")).matches, [{ start: "7", end: "37" }]);
  assert.deepEqual((await inspect("variable")).matches, [{ start: "7", end: "37" }]);
  assert.deepEqual((await inspect("same", { start: "16", end: "27" })).matches, [{ start: "17", end: "27" }]);
  assert.deepEqual((await inspect("fixed", { clock: { ...clock, delay: "0" } })).matches, [{ start: "15", end: "45" }]);
  assert.deepEqual((await inspect("fixed", { clock: undefined })).matches, []);
  const sample = (await inspect("same", { tick: "33" })).clockSample;
  assert.deepEqual(sample, { tick: "27", bits: "01", transition: { tick: "27", from: "01", to: "01" } });
  assert.deepEqual((await inspect("fixed", { detectStateDelay: true })).stateDelay,
    { status: "ambiguous", observations: 3, offsets: ["2", "2"], tick: "37" });
  assert.deepEqual((await inspect("fixed", { signal: "tb.clean", detectStateDelay: true })).stateDelay,
    { status: "detected", delay: "2", observations: 3 });
  assert.deepEqual((await inspect("fixed", { end: "35", detectStateDelay: true })).stateDelay,
    { status: "insufficient", observations: 1 });
  assert.deepEqual((await inspect("fixed", { start: "38", end: "57", detectStateDelay: true })).stateDelay,
    { status: "insufficient", observations: 1 });
  assert.equal(await findFsmSample(source, signal, "17", "next", clock, operation()), "27");
  assert.equal(await findFsmSample(source, signal, "27", "previous", clock, operation()), "17");
  assert.equal(await findFsmSample(source, signal, "35", "previous", { ...clock, edge: "falling" }, operation()), "32");
  for (const [cursor, direction] of [["27", "next"], ["38", "previous"]]) {
    assert.deepEqual(await findFsmSequence(source, signal, cursor, direction,
      sequences[0].states, new Map(Object.entries(states)), operation(), clock), { start: "7", end: "37" });
  }
  await assert.rejects(inspect("missing"), /Unknown FSM sequence/);
});

test("FSM decoder labels use only complete-width unbranched rules", () => {
  assert.deepEqual(
    decoderStateLabels(2, [
      { mask: "3", value: "0", label: "IDLE" },
      { mask: "3", value: "1", label: "BUSY", branches: [] },
      { mask: "1", value: "0", label: "PARTIAL" },
      { mask: "3", value: "2", label: "FIELD {1:0:bin}" },
      { mask: "3", value: "3", label: "BRANCHED", branches: [{ when: [] }] },
      { mask: "3", value: "2", label: "SAME", branches: [
        { when: [{ mask: "3", value: "2" }], label: "SAME" },
        { when: [{ mask: "3", value: "2" }], label: "SAME" },
      ] },
      { mask: "3", value: "3", label: "BASE", branches: [
        { when: [{ mask: "1", value: "1" }], label: "ODD" },
        { when: [{ mask: "2", value: "2" }], label: "MSB" },
      ] },
    ]),
    [["00", "IDLE"], ["01", "BUSY"], ["10", "FIELD 10"], ["10", "SAME"], ["11", "ODD"]],
  );
  assert.deepEqual(
    decoderStateLabels(4, [
      {
        mask: "15",
        value: "13",
        label: "HEX {3:2:hex} DEC {1:0:dec} SIGN {3:2:signed}",
      },
    ]),
    [["1101", "HEX 0x3 DEC 1 SIGN -1"]],
  );
});

test("FSM inspection merges decoder labels with explicit state overrides", async () => {
  const source = {
    meta: { start: "0", end: "2" },
    backend: {
      async request(method) {
        if (method === "search")
          return {
            total: 1,
            signals: [{
              id: "state", scope: "top", name: "state", width: 2, supported: true,
              decoder: { rules: [
                { mask: "3", value: "0", label: "IDLE" },
                { mask: "3", value: "1", label: "BUSY" },
              ] },
            }],
          };
        if (method === "query")
          return { state: { events: [["0", "00"], ["1", "01"], ["2", "10"]], truncated: false } };
        throw Error("Unexpected backend request " + method);
      },
    },
  };
  const fsm = await inspectStateMachine(source, {
    signal: "top.state", tick: "2", states: { "01": "OVERRIDE", "10": "EXTRA" },
    transitionLabels: { "00>01": "enter", "01>10": "advance" },
    transitionConditions: { "00>01": "req_valid && ready", "01>10": "grant" },
    transitionActions: { "00>01": "start_tx", "01>10": "finish_tx" },
    stateActions: { "00": "reset_regs", "01": "accept_req" },
  }, operation());
  assert.deepEqual(fsm.states, { "00": "IDLE", "01": "OVERRIDE", "10": "EXTRA" });
  assert.equal(fsm.current.label, "EXTRA");
  assert.deepEqual(fsm.transitions.map(({ label }) => label), ["enter", "advance"]);
  assert.deepEqual(fsm.transitions.map(({ condition }) => condition), ["req_valid && ready", "grant"]);
  assert.deepEqual(fsm.transitions.map(({ action }) => action), ["start_tx", "finish_tx"]);
  assert.deepEqual(fsm.stateActions, { "00": "reset_regs", "01": "accept_req" });
});

test("text comparison keeps same-tick order, exact values and unavailable samples", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-text-compare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const text = (value) => "s" + Buffer.from(value).toString("hex") + " !";
  async function wave(name, pulse, state) {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(filename, [
      "$timescale 1ns $end",
      "$comment wave-workbench-utf8-hex-strings $end",
      "$scope module top $end",
      "$var string 1 ! value $end",
      "$var wire 1 + bit $end",
      "$upscope $end",
      "$enddefinitions $end",
      "#0", text('"start"'), state + "+",
      "#2", text(pulse), text('"start"'),
      "#4", text(name === "ref" ? '"x"' : '"X"'),
      "#6", text('""'),
      "#7", text(name === "ref" ? "null" : "<unavailable>"),
      "#8", text('"end"'),
      "#10", "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const [reference, candidate] = await Promise.all([
    wave("ref", '"Wait-for x"', "x"), wave("cand", '"Wait for x"', "1"),
  ]);
  const options = {
    pairs: [
      { reference: "top.value", candidate: "top.value" },
      { reference: "top.bit", candidate: "top.bit" },
    ],
    ignoreX: true,
  };
  const compare = (overrides = {}) => compareWaveforms(reference, candidate, { ...options, ...overrides }, operation());
  const ordered = await compare();
  assert.deepEqual(ordered.issues, [{ pair: 0, reason: "missingSample" }]);
  assert.equal(ordered.complete, false);
  assert.deepEqual(ordered.differences.map(row => [row.pair, row.startFs, row.endFsExclusive]), [
    [0, "2000000", "2000000"], [0, "4000000", "6000000"],
  ]);
  assert.deepEqual(ordered.firstDifference.orderedChanges, {
    reference: ['"Wait-for x"', '"start"'],
    candidate: ['"Wait for x"', '"start"'],
  });
  assert.deepEqual(ordered.differences.slice(1).map(row => [row.referenceValue, row.candidateValue]), [
    ['"x"', '"X"'],
  ]);
  const stable = await compare({ digitalSampling: "stable" });
  assert.equal(stable.differences.length, 1);
  assert.equal(stable.firstDifference.startFs, "4000000");
  const mappedOptions = parseComparisonOptions({
    ...options,
    pairs: [{ ...options.pairs[0], textValuePairs: [
      { reference: "Wait-for x", candidate: "Wait for x" },
      { reference: "x", candidate: "X" },
    ] }, options.pairs[1]],
  });
  const mapped = await compare(mappedOptions);
  assert.deepEqual(mapped.differences, []);
  assert.deepEqual(mapped.issues, ordered.issues);
  assert.deepEqual(mapped.pairs[0].textValuePairs, mappedOptions.pairs[0].textValuePairs);
  assert.throws(() => parseComparisonOptions({
    pairs: [{ ...options.pairs[0], textValuePairs: [
      { reference: "x", candidate: "X" },
      { reference: "y", candidate: "X" },
    ] }],
  }), /unique text value pairs/);
  const incompatible = await compare({ pairs: [{ reference: "top.value", candidate: "top.bit" }] });
  assert.deepEqual(incompatible.issues, [{ pair: 0, reason: "incompatibleSignal" }]);
});

for (const { name, binary, options } of [
  { name: "Verdi", binary: process.env.WAVE_WORKBENCH_VERDI_BACKEND, options: {} },
  { name: "Independent", binary: process.env.WAVE_WORKBENCH_INDEPENDENT_BACKEND,
    options: { args: ["--independent"], useVerdiLibraries: false } },
]) {
  test(`${name} FSDB reference anchors remap shifted IDs and preserve same-tick omissions`, {
    skip: !process.env.WAVE_TEST_VCS_REFERENCE_ANCHORS || !binary ||
      name === "Independent" && !process.env.WAVE_TEST_INDEPENDENT_UVM_OBJECT_FSDB,
  }, async (t) => {
    const directory = process.env.WAVE_TEST_VCS_REFERENCE_ANCHORS;
    async function open(run) {
      const backend = new Backend(binary, options);
      t.after(() => backend.dispose());
      const meta = await backend.request("open", { path: path.join(directory, run, "uvm-native.fsdb") });
      return { backend, meta };
    }
    const [reference, shifted, changed] = await Promise.all(["reference", "shifted", "changed"].map(open));
    const root = "$object_root.vcs_uvm_transactions_tb.parent_sequence.parent_sequence@";
    const peer = root + "1.wave_peer";
    const anchors = [1, 2].map(instance => {
      const name = root + instance + ".child";
      return { reference: name, candidate: name };
    });
    const compare = (candidate, objectReferenceAnchors) => compareWaveforms(reference, candidate,
      parseComparisonOptions({ startFs: "11000000", endFs: "16000000",
        pairs: [{ reference: peer, candidate: peer, objectReferenceAnchors }],
      }), operation());
    const equivalent = await compare(shifted, anchors);
    assert.equal(equivalent.complete, true);
    assert.deepEqual(equivalent.differences, []);
    assert.equal(equivalent.pairs[0].textValuePairs.length, 2);
    const omission = await compare(changed, anchors);
    assert.equal(omission.complete, true);
    assert.equal(omission.differences.length, 1);
    assert.equal(omission.firstDifference.startFs, "12000000");
    assert.deepEqual(Object.values(omission.firstDifference.orderedChanges).map(values => values.length), [2, 1]);
    const incomplete = await compare(shifted, anchors.slice(0, 1));
    assert.equal(incomplete.complete, false);
    assert(incomplete.issues.some(issue => issue.reason === "unmappedObjectReference"));
  });
}

test("recorded UVM transactions resolve only their own native FSDB class members", {
  skip: !process.env.WAVE_TEST_VCS_UVM_CLASS_TRANSACTION_FSDB || !process.env.WAVE_WORKBENCH_VERDI_BACKEND,
}, async (t) => {
  const { recordedUvmObjectMembers } = require("../dist/verification-uvm-wave");
  const file = process.env.WAVE_TEST_VCS_UVM_CLASS_TRANSACTION_FSDB;
  const backend = () => new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND, { useVerdiLibraries: true });
  const wave = backend();
  t.after(() => wave.dispose());
  const meta = await wave.request("open", { path: file });
  const independentBinary = process.env.WAVE_TEST_INDEPENDENT_UVM_CLASS_TRANSACTION_BACKEND;
  const independent = independentBinary && new Backend(independentBinary, { args: ["--independent"], useVerdiLibraries: false });
  const independentMeta = independent && await independent.request("open", { path: file });
  if (independent) {
    t.after(() => independent.dispose());
    assert.equal(independentMeta.backend, "rust-independent-fsdb");
  }
  const recording = await readVerificationEvents(file, { backend, kind: "transaction" }, operation());
  const parents = recording.events.filter(row => row.message === "parent_sequence" && row.uvmSequence &&
    row.nativeTime.start !== "9").sort((a, b) => Number(a.uvmSequence.objectId) - Number(b.uvmSequence.objectId));
  assert.deepEqual(parents.map(row => [row.uvmSequence.objectId, row.uvmSequence.runtimeId]), [["1", "630"], ["2", "642"]]);
  const identities = [];
  for (const parent of parents) {
    const result = await recordedUvmObjectMembers(wave, meta, parent, operation());
    assert.equal(result.start, parent.nativeTime.start);
    assert.ok(result.signals.every(signal => signal.scope.includes(`.parent_sequence@${parent.uvmSequence.objectId}`)));
    assert.ok(result.signals.some(signal => signal.text && signal.name === "wave_label"));
    const state = result.signals.find(signal => signal.displayName === "super.super.m_sequence_state");
    assert.ok(state);
    identities.push(state.id);
    if (independent) {
      const actual = await recordedUvmObjectMembers(independent, independentMeta, parent, operation());
      assert.deepEqual(actual.signals.map(field => field.id).sort(), result.signals.map(field => field.id).sort());
      const strings = result.signals.filter(field => field.name === "wave_label" || field.name === "wave_peer");
      const request = { signals: [state.id, ...strings.map(field => field.id)], start: "11", end: "17",
        preserveSameTick: true, includeEventSequence: true };
      assert.deepEqual(await independent.request("query", request), await wave.request("query", request));
    }
  }
  assert.notEqual(identities[0], identities[1]);
  const [first, second] = parents;
  const wrongObject = { ...first, uvmSequence: { ...first.uvmSequence, runtimeId: second.uvmSequence.runtimeId } };
  assert.equal(await recordedUvmObjectMembers(wave, meta, wrongObject, operation()), undefined);
  const undumped = { ...first, uvmSequence: { ...first.uvmSequence, objectId: "3" } };
  assert.equal(await recordedUvmObjectMembers(wave, meta, undumped, operation()), undefined);
});

test("analog comparison uses an explicit grid and keeps gaps without a linear endpoint", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-analog-compare-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function wave(name, values) {
    const filename = path.join(directory, name + ".vcd");
    await writeFile(
      filename,
      "$timescale 1ns $end\n$scope module top $end\n" +
        "$var real 1 ! voltage $end\n$var wire 1 ? enable $end\n$upscope $end\n$enddefinitions $end\n" +
        [...values.map(([time, value]) => [time, "r" + value + " !"]),
          [0, "0?"], [1, "1?"], [4, "0?"], [6, "1?"], [8, "0?"]]
          .sort(([left], [right]) => left - right)
          .flatMap(([time, value]) => ["#" + time, value])
          .join("\n") +
        "\n#10\n",
    );
    const backend = new Backend(
      path.resolve(__dirname, "../bin/wave-backend-independent"),
    );
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const reference = await wave("reference", [
    [0, 0],
    [10, 1],
  ]);
  const candidate = await wave("candidate", [
    [0, 0],
    [5, 0.9],
  ]);
  const pairs = [{ reference: "top.voltage", candidate: "top.voltage" }];
  const settings = {
    analog: {
      sampleStepFs: "1000000",
      interpolation: "linear",
      absoluteTolerance: 0.15,
      unit: "V",
    },
  };
  const result = await compareWaveforms(reference, candidate, { ...settings, pairs }, operation());
  assert.equal(result.firstDifference.startFs, "2000000");
  assert.equal(result.firstDifference.endFsExclusive, "6000000");
  assert(result.issues.some((issue) => issue.reason === "missingSample"));
  const ranking = await rankUpstreamWaveforms({ reference, candidate }, pairs, settings, 0n, 10000000n, operation());
  assert.equal(ranking.measure, "analogSamples");
  assert.deepEqual(ranking.candidates, [{
    pair: pairs[0], measure: "analogSamples", orderedTicks: 0, total: "6", mismatch: "4",
    missingSamples: 5, unstableSamples: 0, mismatchPpm: 666666,
  }]);
  const gate = { expression: "top.enable == 1'b1" };
  const gatedSettings = parseComparisonOptions({
    ...settings, pairs, condition: { reference: gate, candidate: gate },
  });
  const gated = await rankUpstreamWaveforms({ reference, candidate }, pairs, gatedSettings, 0n, 10000000n, operation());
  assert.deepEqual(gated.candidates, [{
    pair: pairs[0], measure: "analogSamples", orderedTicks: 0, total: "3", mismatch: "2",
    missingSamples: 2, unstableSamples: 0, mismatchPpm: 666666,
  }]);
  const terminal = await rankUpstreamWaveforms({ reference, candidate }, pairs,
    gatedSettings, 0n, 2000000n, operation());
  assert.equal(terminal.total, "2");
  assert.equal(terminal.candidates[0].mismatch, "1");
});

test("ranking counts only overlapping enabled time and clips mismatches across disabled gaps", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-rank-gate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  async function wave(side, changes) {
    const filename = path.join(directory, side + ".vcd");
    await writeFile(filename, [
      "$timescale 1ns $end", "$scope module top $end", "$var wire 1 ! gate $end",
      "$var wire 1 # data $end", "$upscope $end", "$enddefinitions $end", ...changes, "",
    ].join("\n"));
    const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend-independent"));
    t.after(() => backend.dispose());
    return { backend, meta: await backend.request("open", { path: filename }) };
  }
  const [reference, candidate] = await Promise.all([
    wave("reference", ["#0", "0!", "0#", "#1", "1!", "#4", "0!", "#6", "1!", "#9", "0!", "#10"]),
    wave("candidate", ["#0", "0!", "1#", "#2", "1!", "#3", "0!", "#5", "1!", "#8", "0!", "#10"]),
  ]);
  const pairs = [{ reference: "top.data", candidate: "top.data" }];
  const gate = { expression: "top.gate == 1'b1" };
  const ranking = await rankUpstreamWaveforms({ reference, candidate }, pairs, {
    condition: { reference: gate, candidate: gate },
  }, 0n, 10000000n, operation());
  assert.equal(ranking.measure, "durationFs");
  assert.equal(ranking.total, "3000000");
  assert.deepEqual(ranking.candidates, [{
    pair: pairs[0], measure: "durationFs", orderedTicks: 0, total: "3000000", mismatch: "3000000",
    mismatchPpm: 1000000,
  }]);
  const strobe = { periodFs: "5000000", delayFs: "2000000", widthFs: "1000000" };
  const combined = await rankUpstreamWaveforms({ reference, candidate }, pairs, {
    condition: { reference: gate, candidate: gate },
    trigger: { reference: strobe, candidate: strobe },
  }, 0n, 10000000n, operation());
  assert.deepEqual(combined.candidates, [{
    pair: pairs[0], measure: "durationFs", orderedTicks: 0, total: "2000000", mismatch: "2000000",
    mismatchPpm: 1000000,
  }]);
});

test("first unknown keeps the same-tick order and the previous high impedance sample", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-first-x-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "glitch.vcd");
  await writeFile(
    file,
    "$timescale 1ns $end\n$scope module tb $end\n" +
      "$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#4\nz!\nx!\n0!\n#10\n",
  );
  const backend = new Backend(
    path.resolve(__dirname, "../bin/wave-backend-independent"),
  );
  t.after(() => backend.dispose());
  const source = {
    backend,
    meta: await backend.request("open", { path: file }),
  };
  assert.deepEqual(
    await firstUnknown(source, "tb.q", undefined, "10", operation()),
    {
      tick: "4",
      value: "x",
      previous: "z",
      changeOrder: 2,
      ordered: true,
      firstObservedSample: false,
    },
  );
});

test("digital event searches cross multiple native pages and retain a one-tick four-state pulse", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-event-pages-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "dense.vcd");
  const events = [
    "$timescale 1ns $end",
    "$scope module tb $end",
    "$var wire 1 ! pulse $end",
    "$var wire 2 @ qualifier [1:0] $end",
    "$upscope $end",
    "$enddefinitions $end",
    "#0",
    "0!",
    "b00 @",
  ];
  for (let tick = 1; tick <= 9000; tick++) {
    events.push("#" + tick, tick % 2 ? "b01 @" : "b0z @");
    if (tick === 8196) events.push("x!");
    if (tick === 8197) events.push("0!");
  }
  await writeFile(filename, events.join("\n") + "\n");
  const backend = new Backend(
    path.resolve(__dirname, "../bin/wave-backend-independent"),
  );
  t.after(() => backend.dispose());
  const source = {
    backend,
    meta: await backend.request("open", { path: filename }),
  };
  const conditions = [
    { signal: "tb.pulse", from: "0", value: "X" },
    { signal: "tb.qualifier", value: "?Z" },
  ];
  const expected = { tick: "8196", values: ["x", "0z"] };
  assert.deepEqual(
    await findWaveEvent(source, { conditions, tick: "32" }, operation()),
    expected,
  );
  assert.deepEqual(
    await findWaveEvent(
      source,
      { conditions, tick: "8999", direction: "previous" },
      operation(),
    ),
    expected,
  );
  assert.equal(
    await findWaveEvent(source, { conditions, tick: "8196" }, operation()),
    null,
  );
});

test("verification files retain concurrent attempts, vacuity, untimed messages and relative regression evidence", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-event-records-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const failed = (attempt, path = "tb.dut.protocol") => ({
    kind: "assertion",
    path,
    attempt,
    tick: "298",
    endTick: "301",
    result: "fail",
  });
  const file = path.join(directory, "events.log");
  await writeFile(
    file,
    [
      failed("A"),
      failed("B"),
      { ...failed("C"), result: "vacuous" },
      failed("D", "tb.dut.separate"),
    ]
      .map((event) => JSON.stringify(event))
      .join("\n") +
      "\nWARNING: no timestamp\n" +
      "UVM_INFO tb.sv(13) @ 301: reporter@@req [TRANSACTION] op=2 id=334\n",
  );
  const events = await readVerificationEvents(
    file,
    { scale: "1ns" },
    operation(),
  );
  assert.deepEqual(
    events.events
      .filter(({ kind }) => kind === "assertion")
      .map(({ attempt }) => attempt),
    ["A", "B", "C", "D"],
  );
  assert.equal(
    events.events.find(({ result }) => result === "vacuous").endTick,
    "301",
  );
  assert.equal(
    events.events.find(({ kind }) => kind === "uvm").component,
    "reporter@@req",
  );
  assert.equal(
    events.events.find(({ kind }) => kind === "log").tick,
    undefined,
  );
  const manifest = path.join(directory, "regression.json");
  await writeFile(
    manifest,
    JSON.stringify({
      version: 1,
      reference: "ok.waveproj",
      runs: [
        {
          name: "one",
          project: "failed.waveproj",
          seed: "42",
          build: "build.json",
          inputs: ["image.bin"],
          events: "events.log",
        },
      ],
    }),
  );
  const result = await triageVerificationRegression(manifest, operation());
  assert.deepEqual(
    result.groups.map(({ failures }) => failures.length),
    [2, 1],
  );
  assert.equal(result.runs[0].seed, "42");
  assert.equal(result.runs[0].inputs[0], path.join(directory, "image.bin"));
});

test("VCS failure blocks preserve solver identity and null-object source records", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-vcs-failure-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "vcs.log");
  await writeFile(log, [
    "Solver failed when solving following set of constraints",
    "constraint bounds // (constraint_mode = ON) (test.sv:5)",
    "  from randomize serial 3 partition 2.",
    "Error-[CNST-CIF] Constraints inconsistency failure",
    "test.sv, 21",
    "",
    "Error-[NOA] Null object access",
    "test.sv, 12",
    "  The object at dereference depth 1 is being used before it was",
    "  #0 in tb.run at test.sv:12",
    "Time: 5000 ps",
    "Error-[CNST-CIF] Constraints inconsistency failure",
    "test.sv, 30",
  ].join("\n"));
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, runs: [{ name: "test", seed: "1", events: "vcs.log" }] }));
  const { groups } = await triageVerificationRegression(manifest, operation());
  assert.deepEqual(groups.map(group => group.category), ["constraint", "nullObject", "constraint"]);
  const [solver, nullObject, second] = groups.map(group => group.failures[0].event);
  assert.deepEqual(solver.diagnostic, {
    code: "CNST-CIF", type: "constraint", serial: 3, partition: 2,
    constraints: [{ name: "bounds", file: "test.sv", line: 5 }],
  });
  assert.deepEqual([nullObject.record, nullObject.source, nullObject.diagnostic.dereferenceDepth, nullObject.diagnostic.stack],
    [7, { file: "test.sv", line: 12 }, 1, ["#0 in tb.run at test.sv:12"]]);
  assert.equal(second.diagnostic.serial, undefined);
});

test("VCS offending expressions stay with the corresponding concurrent assertion attempt", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-vcs-offending-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "vcs.log");
  await writeFile(log, [
    '"test.sv", 10: tb.long_check: started at 1ns failed at 5ns',
    "  Offending 'ready[index]'",
    "  Offending 'valid == 1'b1'",
    '"test.sv", 20: tb.short_check: started at 3ns failed at 5ns',
    "  Offending 'response'",
    "unrelated simulator output",
    "  Offending 'unassociated_expression'",
  ].join("\n"));
  const { events } = await readVerificationEvents(log, { kind: "assertion" }, operation());
  assert.deepEqual(events.map(event => event.offendingExpressions), [
    ["ready[index]", "valid == 1'b1"], ["response"],
  ]);
});

test("Verilator assertion diagnostics preserve the reported point and resolve the stop-file path", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-verilator-assertions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "sim.log");
  await writeFile(log, [
    "[3] %Error: monitor.sv:4: Assertion failed in top.check: 'assert' failed.",
    "%Error: rtl/monitor.sv:4: Verilog $stop",
    "[3.5ns] %Fatal: checker.sv:6: Assertion failed in top.other: mismatch",
    "%Error: wrong.sv:6: Verilog $stop",
    "Aborting...",
  ].join("\n"));
  const unknown = await readVerificationEvents(log, { kind: "assertion" }, operation());
  assert.equal(unknown.events.find(event => event.path === "top.check").nativeTime, undefined);
  const streamed = [];
  const { events } = await readVerificationEvents(log, { kind: "assertion", scale: "1ns" }, operation());
  await readVerificationEvents(log, { failuresOnly: true, scale: "1ns",
    visitFailure: event => streamed.push(event) }, operation());
  assert.deepEqual(streamed, events);
  assert.deepEqual(events.map(event => [event.path, event.source, event.endTick, event.nativeTime]), [
    ["top.check", { file: "rtl/monitor.sv", line: 4 }, "3", { start: "3", end: "3", scaleFs: "1000000" }],
    ["top.other", { file: "checker.sv", line: 6 }, undefined, { start: "3500000", end: "3500000", scaleFs: "1" }],
  ]);
});

test("native assertion samples require an unambiguous attempt and operand value", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-sva-sampled-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "vcs.log");
  const sample = (overrides = {}) => "WW_SVA_SAMPLE " + JSON.stringify({
    path: "tb.check", signal: "tb.dat", bits: "X", scaleFs: "1000", end: "5000", ...overrides,
  });
  await writeFile(file, [
    '"tb.sv", 10: tb.check: started at 1ns failed at 5ns',
    sample(), // Ambiguous once the second attempt is read.
    '"tb.sv", 10: tb.check: started at 3ns failed at 5ns',
    sample({ start: "3000" }),
    sample({ start: "1000", bits: "1" }),
    sample({ start: "1000", bits: "0" }),
    sample({ path: "tb.unmatched" }),
  ].join("\n"));
  const recording = await readVerificationEvents(file, { kind: "assertion" }, operation());
  assert.equal(recording.events[0].sampledValues, undefined);
  assert.deepEqual(recording.events[1].sampledValues, [{ signal: "tb.dat", bits: "x" }]);
  assert.deepEqual(recording.sampleAssociation, { records: 5, ambiguous: 1, unmatched: 1, conflicts: 1, complete: false });
  const truncated = await readVerificationEvents(file, { kind: "assertion", limit: 1 }, operation());
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.events[0].sampledValues, undefined);
});

test("sequence stages stay with the unique FSDB attempt start", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-sva-stages-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = path.join(directory, "sim.log");
  const step = (start, tick, stage, extra = {}) => "WW_SVA_STAGE " + JSON.stringify({
    path: "tb.check", sequence: "s_exchange", stage,
    start: String(start), tick: String(tick), scaleFs: "1000000", ...extra,
  });
  const lines = [
    step(1, 1, "request", { localVariables: { captured: "10xz" } }),
    step(3, 3, "request", { localVariables: { captured: "0001" } }), step(1, 3, "wait"),
    step(1, 3, "check enable"), step(1, 4, "other instance", { path: "tb.other" }),
    '"tb.sv", 10: tb.check: started at 1ns failed at 5ns',
    "  Offending 'ack'",
    '"tb.sv", 10: tb.check: started at 3ns failed at 7ns',
  ];
  await writeFile(log, lines.join("\n"));
  const [original] = (await readVerificationEvents(log, { kind: "assertion" }, operation())).events;
  const attempts = [
    { path: original.path, status: "failure", start: "1", end: "5" },
    { path: original.path, status: "failure", start: "3", end: "7" },
  ];
  const backend = () => ({
    request: async () => ({ scale: "1ns", attempts, finalized: true }),
    dispose() {},
  });
  const getEvidence = async () => {
    const matched = await matchRegressionAssertion(original, undefined, "replay.fsdb", backend, operation());
    assert.equal(matched.status, "matched");
    return readRerunAssertion(original.path, matched.expected, log, operation(), matched.attemptsAtStart);
  };
  const first = await getEvidence();
  assert.deepEqual(first.event.offendingExpressions, ["ack"]);
  assert.deepEqual(first.stageEvidence.stages.map(({ stage, tickFs }) => [stage, tickFs]),
    [["request", "1000000"], ["wait", "3000000"], ["check enable", "3000000"]]);
  const browse = () => assertionSummaryTool(directory,
    { path: "replay.fsdb", stageLog: "sim.log", result: "fail", property: original.path }, operation(), backend);
  const summary = await browse();
  assert.equal(summary.stageLog.filename, log);
  assert.deepEqual(summary.attempts.map(attempt => attempt.stageEvidence.stages.map(stage => stage.record)), [[1, 3, 4], [2]]);
  assert.deepEqual(summary.attempts.map(attempt => attempt.stageEvidence.stages[0].localVariables),
    [{ captured: "10xz" }, { captured: "0001" }]);
  attempts.push({ path: original.path, status: "success", start: "1", end: "6" });
  const ambiguous = await getEvidence();
  assert.equal(ambiguous.stageEvidence.status, "ambiguous");
  assert.deepEqual(ambiguous.stageEvidence.stages, []);
  assert.equal((await browse()).attempts[0].stageEvidence.status, "ambiguous");
  attempts.pop();
  await writeFile(log, [...lines, step(1, 6, "late")].join("\n"));
  assert.equal((await getEvidence()).stageEvidence.status, "outsideAttempt");
  await writeFile(log, [...lines, step(1, 0, "invalid")].join("\n"));
  const malformed = await getEvidence();
  assert.equal(malformed.stageEvidence.status, "incomplete");
  assert.equal(malformed.stageEvidence.invalid, 1);
  assert.deepEqual(malformed.event.offendingExpressions, ["ack"]);
  const invalidSummary = await browse();
  assert.equal(invalidSummary.stageLog.invalid, 1);
  assert.equal(invalidSummary.attempts[0].stageEvidence.status, "incomplete");
  await writeFile(log, [...lines, step(1, 2, "invalid local", { localVariables: { captured: "10xz\n" } })].join("\n"));
  assert.equal((await browse()).stageLog.invalid, 1);
});

test("Verdi annotations must identify the exact FSDB and attempt requested", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-verdi-analysis-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const program = path.join(directory, "simv");
  const waveform = path.join(directory, "native.fsdb");
  await writeFile(waveform, "");
  await mkdir(program + ".daidir");
  await writeFile(path.join(program + ".daidir", "simv.kdb"), "");
  const timing = { start: "1", end: "5", scaleFs: "100000" };
  const annotations = "sequence s/*0*/; (1'b1 ##1 ack/*0*//*5*/); endsequence\n";
  for (const [end, status] of [["5", "collected"], ["7", "unavailable"]]) {
    const output = path.join(directory, end);
    await mkdir(output);
    const result = await collectVerdiAssertionAnalysis(output, program, waveform, "top.check", timing,
      async (command, cwd) => {
        assert.deepEqual(command.args.slice(0, 6), ["-batch", "-simflow", "-simBin", program, "-ssf", waveform]);
        assert.match(await readFile(path.join(cwd, "analyze.tcl"), "utf8"), /-beginTime 1 -endTime 5/);
        await mkdir(path.join(cwd, "verdiLog"));
        await writeFile(path.join(cwd, "verdiLog", "turbo.log"), [
          "Assertion Name: top.check", "Current Active FSDB: " + waveform,
          "Begin Time: 1", "End   Time: " + end, "*********** Dump  ***********",
          annotations + "*********** End of Dump ***********", "",
        ].join("\n"));
        return { code: 0, signal: null };
      });
    assert.equal(result.status, status);
    if (status !== "collected") {
      assert.equal(result.annotations, undefined);
      continue;
    }
    assert.equal(await readFile(result.annotations, "utf8"), annotations);
    const analyzerReport = path.join(output, "result.json");
    await writeFile(analyzerReport, JSON.stringify({
      waveform, waveProject: path.join(output, "collected.waveproj"), verdiAssertionAnalysis: result,
    }));
    const attempts = [
      { path: "top.check", status: "failure", start: "1", end: "5" },
      { path: "top.check", status: "failure", start: "2", end: "5" },
    ];
    const browse = (filter = "fail") => assertionSummaryTool(directory,
      { path: waveform, analyzerReport, result: filter }, operation(), () => ({
        request: async () => ({ scale: "100ps", attempts, finalized: true }),
        dispose() {},
      }));
    const summary = await browse();
    assert.equal(summary.analyzerReport.status, "associated");
    assert.equal(summary.attempts[0].nativeAnalysis.sequences[0].expression, "s");
    assert.equal(summary.attempts[0].nativeAnalysis.operations.length, 2);
    assert.equal(summary.attempts[0].nativeAnalysis.operations.find(operation => operation.expression === "s").declaration, "sequence");
    assert.equal(summary.attempts[1].nativeAnalysis, undefined);
    assert.equal((await browse("pass")).analyzerReport.status, "filtered");
    attempts.push({ path: "top.check", status: "success", start: "1", end: "5" });
    assert.equal((await browse()).analyzerReport.status, "ambiguous");
    await writeFile(result.annotations, annotations + "// altered\n");
    await assert.rejects(browse(), /annotations differ/);
  }
});

test("direct Verdi analysis verifies all native attempts at the selected interval before launching", async () => {
  const event = { kind: "assertion", path: "top.check", nativeStatus: "failure", record: 1,
    nativeTime: { start: "3", end: "7", scaleFs: "1000000" } };
  const attempts = [
    { path: event.path, status: "failure", start: "3", end: "7" },
    { path: event.path, status: "success", start: "3", end: "7" },
  ];
  const collect = (finalized = true) => collectRecordedVerdiAssertion("/unavailable.fsdb", "/missing-simv",
    event, () => ({
      request: async (name, args) => {
        assert.equal(name, "fsdbAssertions");
        assert.deepEqual(args.assertionQuery, { path: event.path, startFs: "3000000" });
        return { scale: "1ns", attempts, finalized, queryApplied: true };
      },
      dispose() {},
    }), operation());
  await assert.rejects(collect(), /one uniquely identified FSDB attempt/);
  attempts.shift();
  await assert.rejects(collect(), /one uniquely identified FSDB attempt/);
  await assert.rejects(collect(false), /could not verify/);
});

test("external assertion evaluation imports matching reader logs and rejects conflicting input or output paths", async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), "wave-external-assertions-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const log = path.join(workspace, "assertEvalLog");
  const source = path.join(workspace, "original.fsdb");
  const other = path.join(workspace, "another.fsdb");
  const evaluated = path.join(log, "evaluate_result.fsdb");
  await mkdir(log);
  await Promise.all([source, other, evaluated].map(file => writeFile(file, "fixture")));
  const input = path.join(log, "fsdb.00000.log");
  const output = path.join(log, "fsdb.00001.log");
  const command = "Command Line: /bin/assertEval -ssf ./original.fsdb -store all\n";
  const pathLine = file => "# The corresponding FSDB file is " + file + "\n";
  const inputRecord = file => pathLine(file) + "[BASIC]dumper version : FSDB Dumper for VCS, Release Verdi\n";
  await Promise.all([
    writeFile(path.join(log, "turbo.log"), command),
    writeFile(input, inputRecord(other)),
    writeFile(output, pathLine(evaluated)),
  ]);
  await assert.rejects(importAssertionEvaluation(evaluated, log, operation()), /different input recordings/);
  await Promise.all([writeFile(input, inputRecord(source)), writeFile(output, pathLine(other))]);
  await assert.rejects(importAssertionEvaluation(evaluated, log, operation()), /selected evaluation FSDB/);
  await writeFile(output, pathLine(evaluated));
  const pair = await importAssertionEvaluation(evaluated, log, operation());
  assert.equal(pair.original, source);
  assert.match(pair.originalSha256, /^[a-f0-9]{64}$/);
  assert.match(pair.evaluatedSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await readAssertionEvaluation(evaluated), pair);
  await writeFile(source, "changed");
  await assert.rejects(readAssertionEvaluation(evaluated), /recording changed|contents changed/);
});

test("assertion comparison preserves original ticks and ambiguous same-start observations", async () => {
  const native = (path, start, end, status = "failure") => ({ path, start, end, status });
  const reference = [native("top.check", "1", "3", "success"), native("top.duplicate", "5", "7"),
    native("top.duplicate", "5", "8"), native("top.old", "8", "9")];
  const candidate = [native("top.check", "8", "28"), native("top.duplicate", "48", "68"),
    native("top.duplicate", "48", "88"), native("top.new", "98", "108")];
  const compare = (finalized = true) => compareAssertionRecordings("/workspace", {
    reference: "reference.fsdb", candidate: "candidate.fsdb", candidateOffsetFs: "200000",
  }, operation(), filename => ({
    request: async () => filename.endsWith("reference.fsdb")
      ? { scale: "1n", attempts: reference, finalized } : { scale: "100ps", attempts: candidate, finalized: true },
    dispose() {},
  }));
  const compared = await compare();
  assert.equal(compared.complete, true);
  assert.equal(compared.matched, 1);
  assert.deepEqual(compared.differences.map(row => row.kind), ["changed", "ambiguous", "referenceOnly", "candidateOnly"]);
  assert.equal(compared.firstDifference.candidate[0].nativeTime.start, "8");
  assert.equal(compared.firstDifference.candidate[0].startFs, "800000");
  assert.equal(compared.firstDifference.startFs, "1000000");
  assert.equal((await compare(false)).differences[0].kind, "unverified");
});

test("a saved assertion comparison maps hierarchy before pairing unique displaced attempts", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-assertion-compare-project-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "compare.json"), JSON.stringify({
    format: "wave-workbench-assertion-comparison", version: 1,
    reference: "reference.fsdb", candidate: "candidate.fsdb",
    scopePairs: [{ reference: "top", candidate: "dut" }], property: "top.check",
    candidateOffsetFs: "-1000000", startToleranceFs: "1000000",
  }));
  const attempt = (path, start, end) => ({ path, start, end, status: "failure" });
  const reference = [attempt("top.check", "1", "3")];
  const candidate = [attempt("dut.check", "3", "5"), attempt("dut_other.check", "3", "5")];
  const run = () => compareAssertionRecordings(directory, { project: "compare.json" }, operation(), filename => ({
    request: async () => ({ scale: "1ns", finalized: true, attempts:
      filename === path.join(directory, "reference.fsdb") ? reference : candidate }),
    dispose() {},
  }));
  const first = await run();
  assert.equal(first.differences.length, 1);
  assert.equal(first.firstDifference.startDeltaFs, "1000000");
  assert.equal(first.firstDifference.candidate[0].path, "dut.check");
  assert.equal(first.firstDifference.candidate[0].nativeTime.start, "3");
  reference.push(attempt("top.check", "3", "5"));
  assert.deepEqual((await run()).differences.map(row => row.kind), ["ambiguous", "ambiguous", "ambiguous"]);
  candidate.push(attempt("top.check", "4", "6"));
  await assert.rejects(run(), /Several candidate assertions map/);
});

test("assertion windows preserve original record numbers and legacy truncation", async () => {
  const assertionWindow = { paths: ["top.selected"], firstStartFs: "3000000", lastStartFs: "3000000" };
  const selected = { path: "top.selected", start: "3", end: "5", status: "failure" };
  const other = { ...selected, path: "top.other" };
  const read = response => readVerificationEvents("recording.fsdb", {
    kind: "assertion", assertionWindow, limit: 1,
    backend: () => ({
      request: async (_method, args) => {
        assert.deepEqual(args.assertionWindow, assertionWindow);
        return { scale: "1ns", finalized: true, unreadable: 0, ...response };
      },
      dispose() {},
    }),
  }, operation());
  const native = await read({ attempts: [selected], windowApplied: true, recordNumbers: [11_004] });
  assert.equal(native.events[0].record, 11_004);
  assert.equal(native.coverage.complete, true);
  assert.deepEqual(native.coverage.assertionWindow, assertionWindow);
  const old = await read({ attempts: [other], truncated: true });
  assert.deepEqual(old.events, []);
  assert.equal(old.coverage.complete, false);
  await assert.rejects(read({ attempts: [other], windowApplied: true, recordNumbers: [11_004] }), /outside the requested window/);
});

test("assertion indexes apply inclusive windows in record order and follow FSDB replacement", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-assertion-index-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "assertions.fsdb");
  await writeFile(filename, "first recording");
  const attempt = (path, start, end) => ({ path, start, end, status: "failure" });
  let attempts = [[51, attempt("dut.check", "6", "7")], [52, attempt("dut.check", "3", "4")],
    [70, attempt("top.check", "3", "5")]];
  const calls = [];
  const backend = () => ({
    request: async (_method, { assertionWindow, limit }) => {
      calls.push(assertionWindow);
      const rows = attempts.filter(([, row]) => assertionWindow.paths.includes(row.path) &&
        (assertionWindow.firstStartFs === undefined || BigInt(row.start) * 1000000n >= BigInt(assertionWindow.firstStartFs)) &&
        (assertionWindow.lastStartFs === undefined || BigInt(row.start) * 1000000n <= BigInt(assertionWindow.lastStartFs)));
      return { scale: "1ns", finalized: true, unreadable: 0, visited: 70, windowApplied: true,
        truncated: rows.length > limit, attempts: rows.slice(0, limit).map(row => row[1]),
        recordNumbers: rows.slice(0, limit).map(row => row[0]), assertionIndex: attempts };
    },
    dispose() {},
  });
  const read = (firstStartFs, lastStartFs, limit = 1, paths = ["top.check", "dut.check"]) =>
    readVerificationEvents(filename, { kind: "assertion", assertionWindow: { paths, firstStartFs, lastStartFs },
      backend, limit }, operation());
  const original = await read("3000000", "3000000");
  assert.deepEqual(original.events.map(row => row.record), [52]);
  assert.equal(original.coverage.complete, false);
  const wider = await read("3000000", "6000000", 1, ["dut.check", "top.check"]);
  assert.deepEqual(wider.events.map(row => row.record), [51]);
  assert.equal(wider.coverage.assertionIndexUsed, true);
  assert.equal(wider.coverage.visitedAssertions, 0);
  assert.equal(wider.truncated, true);
  assert.deepEqual((await read(undefined, "3000000", 2)).events.map(row => row.record), [52, 70]);
  assert.deepEqual((await read("6000001", undefined)).events, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].indexLimit, 4096);

  await writeFile(filename, "replacement recording");
  attempts = [[81, attempt("top.check", "4", "5")]];
  const replaced = await read("4000000", "4000000");
  assert.deepEqual(replaced.events.map(row => row.record), [81]);
  assert.equal(replaced.coverage.assertionIndexUsed, undefined);
  assert.equal(calls.length, 2);
});

test("a dense FSDB assertion index seeks by completion tick and verifies original ordinals", {
  skip: !process.env.WAVE_TEST_VCS_DENSE_ASSERTIONS,
}, async () => {
  const backend = new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend"), { useVerdiLibraries: true });
  const filename = process.env.WAVE_TEST_VCS_DENSE_ASSERTIONS;
  const read = (assertionWindow, limit = 1) => backend.request("fsdbAssertions", { path: filename, limit, assertionWindow });
  const window = { firstStartFs: "22001000000", lastStartFs: "22001000000" };
  try {
    const { assertionIndexOverflow, assertionSparseIndex: sparseIndex } =
      await read({ ...window, indexLimit: 4096, buildSparseIndex: true });
    assert.equal(assertionIndexOverflow, true);
    assert.ok(sparseIndex.blocks.length > 1);
    const normal = await read(window, 2);
    const sought = await read({ ...window, sparseIndex }, 2);
    assert.deepEqual(normal.recordNumbers, [11001, 11004]);
    assert.deepEqual(sought.recordNumbers, normal.recordNumbers);
    assert.deepEqual(sought.attempts, normal.attempts);
    assert.equal(sought.attempts[1].end, "22003");
    assert.equal(sought.truncated, false);
    assert.equal(sought.assertionSparseIndexUsed, true);
    assert.ok(sought.visited < normal.visited / 20);
    const limited = await read({ ...window, sparseIndex });
    assert.deepEqual(limited.recordNumbers, [11001]);
    assert.equal(limited.truncated, true);
    sparseIndex.blocks.at(-1).digest = "0".repeat(64);
    await assert.rejects(read({ ...window, sparseIndex }, 2), /index no longer matches/);
  } finally {
    backend.dispose();
  }
});

test("independent assertion indexes reopen a late virtual FSDB window at native packet checkpoints", {
  skip: !process.env.WAVE_TEST_VCS_SEGMENTED_ASSERTIONS || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
}, async () => {
  const root = process.env.WAVE_TEST_VCS_SEGMENTED_ASSERTIONS;
  const filename = path.join(root, "manual", "nested.vf");
  const assertionSegments = { mode: "stitch", paths: [
    path.join(root, "manual", "second.fsdb"), path.join(root, "manual", "first.fsdb"),
  ] };
  const window = { firstStartFs: "22001000000", lastStartFs: "22001000000" };
  const read = async (assertionWindow, limit = 2) => {
    const backend = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY, { args: ["--independent"] });
    try {
      return await backend.request("fsdbAssertions", { path: filename, assertionSegments, assertionWindow, limit });
    } finally {
      backend.dispose();
    }
  };
  const cold = await read({ ...window, buildSparseIndex: true, indexLimit: 4096 }, 1);
  assert.equal(cold.assertionIndexOverflow, true);
  assert.equal(cold.truncated, true);
  const sparseIndex = cold.assertionSparseIndex;
  const warm = await read({ ...window, sparseIndex });
  assert.deepEqual(warm.recordNumbers, [11001, 11004]);
  assert.deepEqual(warm.assertionRanges, cold.assertionRanges);
  assert.equal(warm.assertionSparseIndexUsed, true);
  assert.equal(warm.attempts[1].end, "22003");
  assert.ok(warm.visited < cold.visited / 20);
  const tampered = structuredClone(sparseIndex);
  tampered.blocks.pop();
  await assert.rejects(read({ ...window, sparseIndex: tampered }), /index no longer matches/);
});

test("virtual FSDB assertion indexes follow member replacement and reject missing members", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-fsdb-stitch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "capture.vf");
  const first = path.join(directory, "first.fsdb");
  const second = path.join(directory, "second part.fsdb");
  await writeFile(filename, "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n" +
    "[VRTL_FILE_SOURCE]\nFileType = switch\nFile1 = second part.fsdb\nFile2 = first.fsdb\n");
  await writeFile(first, "segment 1");
  await writeFile(second, "segment 2");
  let calls = 0;
  const backend = () => ({
    request: async () => {
      const attempt = { path: "dut.check", status: "failure", start: "3", end: "4" };
      const record = ++calls;
      return { scale: "1ns", finalized: true, unreadable: 0, windowApplied: true, recordNumbers: [record],
        attempts: [attempt], assertionIndex: [[record, attempt]] };
    },
    dispose() {},
  });
  const read = recordingIdentity => readVerificationEvents(filename, {
    kind: "assertion", backend, assertionWindow: { paths: ["dut.check"] }, recordingIdentity,
  }, operation());
  const original = await read();
  assert.equal(original.events[0].record, 1);
  assert.match(original.coverage.recordingIdentity, /^[a-z0-9]{64}$/);
  assert.equal((await read(original.coverage.recordingIdentity)).coverage.assertionIndexUsed, true);
  await writeFile(second, "replaced segment 2");
  await assert.rejects(read(original.coverage.recordingIdentity), /FSDB recording changed/);
  const refreshed = await read();
  assert.equal(refreshed.events[0].record, 2);
  assert.notEqual(refreshed.coverage.recordingIdentity, original.coverage.recordingIdentity);
  await rm(first);
  await assert.rejects(read(), /Cannot read FSDB segment.*first\.fsdb/);
  assert.equal(calls, 2);
});

test("virtual FSDB transactions preserve segment-qualified IDs, relations and page boundaries", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-segmented-txn-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "capture.vf");
  await writeFile(filename, "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n" +
    "[VRTL_FILE_SOURCE]\nFileType = switch\nFile1 = first.fsdb\nFile2 = second.fsdb\n");
  await Promise.all(["first.fsdb", "second.fsdb"].map(name => writeFile(path.join(directory, name), "segment")));
  const stream = "dut.requests";
  const backend = () => ({
    request: async (_method, { path: source, transactionQuery: query, limit }) => {
      const first = source.endsWith("first.fsdb");
      const reply = { scale: first ? "1ns" : "1ps", visited: 0, unreadable: 0, truncated: false,
        finalized: true, streams: [stream], transactions: [], relations: [] };
      if (query.streamsOnly) return reply;
      const start = first ? 10 : 100_000;
      const rows = ["0", "2"].map((id, index) => ({ id, stream, label: "request", category: "transaction",
        start: String(start + index), end: String(start + index + 1), attributes: [] }));
      const matched = query.ids ? rows.filter(row => query.ids.includes(row.id)) : rows.slice(query.offset ?? 0);
      return { ...reply, transactions: matched.slice(0, limit), truncated: matched.length > limit,
        idBatchApplied: query.ids !== undefined, offset: query.offset,
        relations: [{ name: "parent-child", master: "0", slave: "2" }] };
    },
    dispose() {},
  });
  const read = (transactionQuery, limit) => readVerificationEvents(filename, {
    kind: "transaction", backend, transactionQuery, limit,
  }, operation());
  const listing = await read({});
  assert.deepEqual(listing.events.map(row => row.nativeTransaction.id), ["1:0", "1:2", "2:0", "2:2"]);
  assert.deepEqual(listing.relations.map(({ master, slave }) => [master, slave]), [["1:0", "1:2"], ["2:0", "2:2"]]);
  const page = await read({ start: "0", end: "200000", offset: 1 }, 2);
  assert.deepEqual(page.events.map(row => row.nativeTransaction.id), ["1:2", "2:0"]);
  assert.equal(page.truncated, true);
  const lookup = await read({ ids: ["1:0", "2:0", "2:999"] });
  assert.deepEqual(lookup.events.map(row => [row.nativeTransaction.id, row.nativeTime.start]), [["1:0", "10000"], ["2:0", "100000"]]);
  assert.deepEqual(lookup.missingTransactionIds, ["2:999"]);
});

test("virtual FSDB sequence threads stay with their physical recordings when runtime IDs and ticks repeat", async t => {
  const { matchRecordedUvmSequenceThreads, readRecordedUvmSequenceExecution, saveUvmSequenceThreads } =
    require("../dist/uvm-sequence-thread-recording");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-segmented-uvm-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "capture.vf");
  const first = path.join(directory, "first.fsdb");
  const second = path.join(directory, "second.fsdb");
  await writeFile(filename, "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n" +
    "[VRTL_FILE_SOURCE]\nFileType = switch\nFile1 = first.fsdb\nFile2 = second.fsdb\n");
  const stream = "$trans_root.sequencer";
  for (const [file, thread] of [[first, 7], [second, 17]]) {
    await writeFile(file, path.basename(file));
    await saveUvmSequenceThreads(file, [["start", "2", thread], ["body", "3", thread + 1], ["end", "5", thread]]
      .map(([phase, tick, thread]) => ({ phase, tick, thread, scale: "1ns", object: "30", name: "sequence", pass: 1 })), 0);
  }
  let duplicate = false;
  let secondHasTransactions = true;
  const backend = () => ({
    request: async (_method, { path: source, transactionQuery: query }) => {
      const available = source !== second || secondHasTransactions;
      const attributes = Object.entries({ snps_object_id: "sequence @1 (@30)",
        sequencer_type: "sequencer @2 (@40)", starting_phase: "N/A" })
        .map(([name, value]) => ({ name, value, format: "string" }));
      const ids = duplicate && source === second ? ["20", "21"] : ["20"];
      const transactions = available && !query.streamsOnly ? ids.filter(id => !query.id || id === query.id)
        .map(id => ({ id, stream, label: "sequence", start: "2", end: "5", attributes })) : [];
      if (query.start !== undefined) assert.deepEqual([query.start, query.end, query.scaleFs], ["2", "3", "1000000"]);
      return { scale: "1ns", finalized: true, unreadable: 0, truncated: false, visited: transactions.length,
        streams: available ? [stream] : [], transactions, relations: [] };
    },
    dispose() {},
  });
  const read = (transactionQuery = {}) => readVerificationEvents(filename, { backend, kind: "transaction", transactionQuery }, operation());
  const recording = await read();
  const lookup = await read({ id: "2:20" });
  const { matches } = await matchRecordedUvmSequenceThreads(recording, operation());
  assert.deepEqual([...matches].map(([row, events]) => [row.nativeTransaction.id, events[1].thread]), [["1:20", 8], ["2:20", 18]]);
  assert.equal((await readRecordedUvmSequenceExecution(lookup, lookup.events[0], backend, operation())).execution[1].thread, 18);

  duplicate = true;
  assert.equal((await readRecordedUvmSequenceExecution(lookup, lookup.events[0], backend, operation())).execution, undefined);

  secondHasTransactions = false;
  const single = await read();
  assert.equal(single.transactionSource, first);
  assert.equal((await matchRecordedUvmSequenceThreads(single, operation())).matches.get(single.events[0])[1].thread, 8);
  secondHasTransactions = true;
  await writeFile(second, "replaced");
  await assert.rejects(matchRecordedUvmSequenceThreads(recording, operation()), /FSDB recording changed/);
  const changed = await matchRecordedUvmSequenceThreads(await read(), operation());
  assert.deepEqual([...changed.matches.keys()].map(row => row.nativeTransaction.id), ["1:20"]);
  assert.match(changed.notes[0], /Segment 2.*different FSDB fingerprint/);
});

test("wave projects preserve segment-qualified selections and reject changed member contents", async t => {
  const { cp } = require("node:fs/promises");
  const { readWaveProject, saveWaveProject } = require("../dist/project");
  const { fsdbContentHash, waveformHash } = require("../dist/rtl-execution");
  const { prepareVirtualStream } = require("../dist/wave-transaction-timeline");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-segmented-project-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const capture = path.join(directory, "capture");
  await mkdir(capture);
  const manifest = path.join(capture, "joined.vf");
  const member = path.join(capture, "back.fsdb");
  await Promise.all([
    writeFile(manifest, "@FSDB rc file Version 1.0\n[VRTL_FILE_HEADER]\nVersion = 1\n" +
      "[VRTL_FILE_SOURCE]\nFileType = switch\nFile1 = front.fsdb\nFile2 = back.fsdb\n"),
    writeFile(path.join(capture, "front.fsdb"), "first data"),
    writeFile(member, "second data"),
  ]);
  assert.equal(await fsdbContentHash(member), await waveformHash(member));
  const sha256 = await fsdbContentHash(manifest);
  const stream = { name: "Selected", recording: manifest, expressions: [], selectedResults: { ids: ["2:0"], sha256 } };
  const layout = { recording: manifest, tracks: [["virtual", "Selected"]], overviewMode: "interval-occupancy" };
  const track = { recording: manifest, sha256, stream: "tb.sequences",
    executions: [{ id: "2:0", name: "sequence", startFs: "1000", endFs: "2000" }] };
  await saveWaveProject(path.join(capture, "review.waveproj"), member, { chosen: [], uvmSequenceTracks: [track] },
    undefined, undefined, undefined, undefined, undefined, undefined, [stream], [layout]);
  const moved = path.join(directory, "moved");
  await cp(capture, moved, { recursive: true });
  const project = await readWaveProject(path.join(moved, "review.waveproj"));
  const restored = project.virtualStreams[0];
  const copiedManifest = path.join(moved, "joined.vf");
  assert.deepEqual(restored, { ...stream, recording: copiedManifest });
  assert.deepEqual(project.transactionTrackLayouts, [{ ...layout, recording: copiedManifest }]);
  assert.deepEqual(project.view.uvmSequenceTracks, [{ ...track, recording: copiedManifest }]);
  const ordering = { keys: async () => ({ keys: [["2:0", ["integer", "1"]]], partial: false, scaleFs: "1" }) };
  const prepare = () => prepareVirtualStream(copiedManifest, restored, ordering, undefined, () => {}, operation(), false);
  assert.deepEqual((await prepare()).stream.ids, ["2:0"]);
  await writeFile(path.join(moved, "back.fsdb"), "edited data");
  assert.equal(await waveformHash(copiedManifest), await waveformHash(manifest));
  await assert.rejects(prepare(), /FSDB contents changed/);
});

test("Verdi operation annotations keep native timing and exclude local names from RTL navigation", () => {
  const operations = parseVerdiAssertionOperations([
    "check/*0*/: assert property(p/*0*//*5*/);",
    "======",
    "property p/*0*/(started);",
    "time previous;",
    '@(posedge clk/*NF*//*1*/) (req/*1*/, started/*\'h1*/ = previous/*\'h0*/, $display("fake/*1*//*4*/")) |=> s/*0*//*5*/(started);',
    "endproperty",
    "======",
    "sequence s/*0*/(started);",
    "(1'b1 ##1 ack/*x*//*5*/[started/*'h3*/] && late/*1*//*7*/);",
    "endsequence",
  ].join("\n"), "1", "5");
  assert.deepEqual(operations.filter(operation => operation.reference)
    .map(({ reference, value, tick, section, line }) => [reference, value, tick, section, line]), [
    ["clk", "NF", "1", "p", 5], ["req", "1", undefined, "p", 5],
    ["ack", "x", "5", "s", 9], ["late", "1", undefined, "s", 9],
  ]);
  assert.equal(operations.find(operation => operation.expression === "p" && operation.tick)?.tick, "5");
  assert.deepEqual(operations.filter(operation => operation.local)
    .map(({ expression, value, local, section, tick }) => [expression, value, local, section, tick]),
  [["started", "'h1", "parameter", "p", undefined], ["previous", "'h0", "variable", "p", undefined],
    ["started", "'h3", "parameter", "s", undefined]]);
  assert.equal(operations.find(operation => operation.reference === "ack").bitIndex, 3);
  assert.equal(operations.find(operation => operation.expression === "s" && operation.tick).declarationLine, 8);
  assert.equal(operations.find(operation => operation.expression === "previous").declarationLine, 4);
});

const assertionFixture = process.env.WAVE_TEST_NATIVE_ASSERTIONS;
const successfulAssertionFixture = process.env.WAVE_TEST_VCS_SUCCESSFUL_ASSERTIONS;
test("independent FSDB preserves coincident successful and failed attempts in VCS status layouts", {
  skip: !successfulAssertionFixture || !process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY ||
    !process.env.WAVE_WORKBENCH_VERDI_BACKEND,
}, async () => {
  const sdk = new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND);
  const independent = new Backend(process.env.WAVE_TEST_INDEPENDENT_FSDB_BINARY,
    { args: ["--independent"], useVerdiLibraries: false });
  try {
    for (const mode of ["success", "index-only", "status-only", "indexed", "env-status", "wide"]) {
      const filename = path.join(successfulAssertionFixture, mode, "waves.fsdb");
      const [vendor, native] = await Promise.all([
        sdk.request("fsdbAssertions", { path: filename }), independent.request("fsdbAssertions", { path: filename }),
      ]);
      assert.equal(native.unreadable, 0, mode);
      assert.deepEqual(native.attempts, vendor.attempts, mode);
      assert.deepEqual(native.attempts.filter(row => row.path === "top.b").map(row => row.status), ["success", "failure"]);
      if (mode !== "wide") {
        const window = { paths: ["top.b"], firstStartFs: "5000000", lastStartFs: "5000000" };
        const indexed = await independent.request("fsdbAssertions", {
          path: filename, assertionWindow: { ...window, buildSparseIndex: true },
        });
        const cached = await independent.request("fsdbAssertions", {
          path: filename, assertionWindow: { ...window, sparseIndex: indexed.assertionSparseIndex },
        });
        assert.equal(cached.assertionSparseIndexUsed, true, mode);
        assert.deepEqual(cached.attempts, [{ path: "top.b", start: "5", end: "9", status: "success" }], mode);
      }
    }
  } finally {
    sdk.dispose();
    independent.dispose();
  }
});

const overlappingAssertionFixture = process.env.WAVE_TEST_VERDI_OVERLAPPING_EXPRESSIONS;
test("Verdi evaluation links same-end failures to distinct original Analyzer annotations", {
  skip: !overlappingAssertionFixture || !process.env.VERDI_HOME || !process.env.WAVE_WORKBENCH_VERDI_BACKEND,
}, async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), "wave-assertion-evaluation-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const original = path.join(workspace, "overlap.fsdb");
  const source = path.join(workspace, "overlap.sv");
  const filelist = path.join(workspace, "sources.f");
  const simulation = path.join(overlappingAssertionFixture, "simv");
  await Promise.all([
    copyFile(path.join(overlappingAssertionFixture, "overlap.fsdb"), original),
    copyFile(path.join(overlappingAssertionFixture, "overlap.sv"), source),
    writeFile(filelist, "./overlap.sv\n"),
  ]);
  const backend = () => new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND);
  const signal = AbortSignal.timeout(60000);
  const evaluation = await evaluateRecordedVerdiAssertions(original, filelist, signal);
  t.after(() => rm(path.dirname(evaluation.evaluated), { recursive: true, force: true }));
  const link = await readAssertionEvaluation(evaluation.evaluated);
  assert.equal(link.original, original);
  const output = await readVerificationEvents(evaluation.evaluated, { kind: "assertion", backend }, signal);
  const failures = output.events.filter(event => event.path === "top.b" && event.nativeStatus === "failure");
  assert.deepEqual(failures.map(event => [event.tick, event.endTick]), [["3", "9"], ["5", "9"]]);
  const locals = [];
  for (const failure of failures) {
    const collected = await collectRecordedVerdiAssertion(link.original, simulation, failure, backend, signal,
      undefined, link.originalIdentity);
    t.after(() => rm(path.dirname(collected.report), { recursive: true, force: true }));
    assert.equal(collected.verdiAssertionAnalysis.status, "collected");
    const report = await readVerdiAssertionReport(collected.report, signal);
    locals.push(report.operations.find(row => row.expression === "captured" && row.local === "variable").value);
  }
  assert.deepEqual(locals, ["'h1", "'h2"]);
  await copyFile(original, original + ".replacement");
  await rename(original + ".replacement", original);
  await assert.rejects(readAssertionEvaluation(evaluation.evaluated), /recording changed/);
});

test("VCS VPI and Verdi FSDB align native assertion attempts and expose coverage", {
  skip: !assertionFixture,
}, async () => {
  const backend = () => new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend"), { useVerdiLibraries: true });
  const [vpi, fsdb, limited] = await Promise.all([
    readVerificationEvents(path.join(assertionFixture, "assertions.jsonl"), { scale: "1ps" }, operation()),
    readVerificationEvents(path.join(assertionFixture, "verdi/assertEvalLog/evaluate_result.fsdb"), { scale: "1ps", backend }, operation()),
    readVerificationEvents(path.join(assertionFixture, "verdi/assertEvalLog/evaluate_result.fsdb"), { limit: 2, backend }, operation()),
  ]);
  const failures = (result) => result.events.filter(({ result }) => result === "fail")
    .map(({ path, tick, endTick }) => [path, tick, endTick]).sort();
  assert.deepEqual(failures(vpi), [
    ["verification_timeline_tb.long_check", "1000", "5000"],
    ["verification_timeline_tb.short_check", "3000", "5000"],
  ]);
  assert.deepEqual(failures(fsdb), failures(vpi));
  assert.equal(vpi.coverage.finalized, true);
  assert.equal(vpi.coverage.complete, false);
  assert.equal(vpi.coverage.summary.missingVacuousCallbacks, 4);
  assert.equal(fsdb.events.filter(({ result }) => result === "vacuous").length, 7);
  assert.equal(fsdb.events.filter(({ result }) => result === "no-match").length, 2);
  assert.equal(fsdb.events.length, 12);
  assert.equal(limited.events.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.coverage.complete, false);
});

test("regression grouping matches checkout-relative files and preserves evidence", async (t) => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "wave-regression-worktrees-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = await Promise.all(
    ["baseline", "candidate", "copied-run"].map(async (name, index) => {
      const sourceRoot = path.join(directory, name);
      const sources = ["rtl/tb.sv", "other/tb.sv"].map((file) =>
        path.join(sourceRoot, file),
      );
      await mkdir(sourceRoot);
      if (index < 2)
        await writeFile(path.join(sourceRoot, ".git"), "gitdir: elsewhere\n");
      const events = name + ".log";
      await writeFile(
        path.join(directory, events),
        sources
          .map(
            (source, fileIndex) =>
              JSON.stringify({
                kind: "assertion",
                path: "tb.check",
                result: "fail",
                attempt: "A" + fileIndex,
                tick: String(index + 9),
                endTick: String(index + 10),
                source: { file: source, line: 26 },
              }) +
              "\n" +
              `Error: "${source}", 40: tb.check: at time ${index + 12} ns: DUT timeout\n`,
          )
          .join(""),
      );
      return {
        name,
        seed: String(index),
        project: name + "/build/test.waveproj",
        events,
        scale: "1ns",
        sourceRoot: index === 2 ? name : undefined,
      };
    }),
  );
  const manifest = path.join(directory, "regression.json");
  await writeFile(
    manifest,
    JSON.stringify({ version: 1, reference: "base.waveproj", runs }),
  );
  const result = await triageVerificationRegression(manifest, operation());
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(
    result.groups.map(({ label, failures }) => [label, failures.length]),
    [
      ["tb.check", 3],
      ["tb.check", 3],
      ["DUT timeout", 3],
      ["DUT timeout", 3],
    ],
  );
  assert.deepEqual(
    result.groups[0].failures.map(({ event }) => event.source.file),
    runs.map(({ name }) => path.join(directory, name, "rtl/tb.sv")),
  );
});

test("regression grouping resolves paths relative to the simulator source working directory", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-compile-paths-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { indexVerificationRegressionGroup, resolveRegressionSource, summarizeVerificationRegression } =
    require("../dist/verification-regression");
  const paths = ["rtl/tb.sv", "library/tb.sv"];
  const runs = [];
  for (const name of ["absolute", "relative", "inferred"]) {
    const root = path.join(directory, name);
    const cwd = path.join(root, "out", "build");
    await mkdir(cwd, { recursive: true });
    await mkdir(path.join(root, ".git"));
    const sources = paths.map(file => name === "absolute" ? path.join(root, file) : "../../" + file);
    const events = path.join(directory, name + ".log");
    await writeFile(events, sources.map(file => `Error: "${file}", 26: tb.check: at time 2 ns: DUT timeout\n`).join(""));
    runs.push({
      name, seed: "1", scale: "1ns", events, project: name + ".waveproj",
      sourceRoot: name === "inferred" ? undefined : name,
      sourceWorkingDirectory: path.join(name, "out", "build"),
    });
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, runs }));
  const summary = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(summary.groups.map(({ label, failureCount }) => [label, failureCount]),
    [["DUT timeout", 3], ["DUT timeout", 3]]);
  const triage = await triageVerificationRegression(manifest, operation());
  assert.deepEqual(triage.groups.map(({ key, failures }) => [key, failures.length]),
    summary.groups.map(({ key, failureCount }) => [key, failureCount]));
  const group = await indexVerificationRegressionGroup(manifest, summary.groups[0].key, operation());
  const page = await group.page(0, 3, operation());
  assert.deepEqual(page.map(({ event }) => event.source.file),
    [path.join(directory, "absolute", "rtl/tb.sv"), "../../rtl/tb.sv", "../../rtl/tb.sv"]);
  const recorded = await group.find(page[1].event.record, "relative")(operation());
  const relative = group.runs.find(run => run.name === recorded.run);
  assert.equal(resolveRegressionSource(relative, recorded.event.source.file, path.dirname(recorded.file)),
    path.join(directory, "relative", "rtl/tb.sv"));
});

test("regression grouping and change evidence accept aliased checkout roots", {
  skip: process.platform === "win32",
}, async t => {
  const { pathToFileURL } = require("node:url");
  const { correlateRegressionChanges } = require("../dist/regression-source-changes");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-source-alias-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = [];
  const roots = {};
  const sites = [];
  for (const [index, side] of ["reference", "candidate"].entries()) {
    const root = path.join(directory, side);
    const alias = path.join(directory, side + "-alias");
    const file = path.join(root, "rtl", "tb.sv");
    await mkdir(path.dirname(file), { recursive: true });
    await mkdir(path.join(root, ".git"));
    await writeFile(file, `assign output_value = ${index};\n`);
    await symlink(root, alias, "dir");
    const events = side + ".log";
    await writeFile(path.join(directory, events), `Error: "${file}", 1: tb.check: at time 2 ns: DUT timeout\n`);
    runs.push({ name: side, events, project: side + ".waveproj", seed: "1", scale: "1ns", sourceRoot: alias });
    roots[side] = alias;
    sites.push({ side, location: { uri: pathToFileURL(file).href, range: { start: { line: 0, character: 0 } } } });
  }
  const rtlAlias = path.join(directory, "candidate-rtl");
  await symlink(path.join(directory, "candidate", "rtl"), rtlAlias, "dir");
  const inferredEvents = path.join(directory, "inferred.log");
  await writeFile(inferredEvents, `Error: "${path.join(rtlAlias, "tb.sv")}", 1: tb.check: at time 2 ns: DUT timeout\n`);
  runs.push({ ...runs[1], name: "inferred", events: inferredEvents, sourceRoot: undefined });
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, runs }));
  const triage = await triageVerificationRegression(manifest, operation());
  assert.equal(triage.groups.length, 1);
  assert.deepEqual(triage.groups[0].failures.map(({ run }) => run), ["reference", "candidate", "inferred"]);
  assert.equal(triage.groups[0].failures[2].event.source.file, path.join(rtlAlias, "tb.sv"));

  const unrelated = path.join(directory, "tb.sv");
  await writeFile(unrelated, "assign output_value = 0;\n");
  const report = await correlateRegressionChanges(roots, [...sites, {
    ...sites[1], location: { ...sites[1].location, uri: pathToFileURL(unrelated).href },
  }], operation());
  assert.equal(report.outsideRoots, 1);
  assert.deepEqual(report.issues, []);
  assert.equal(report.matches.length, 1);
  assert.equal(report.matches[0].file, "rtl/tb.sv");
  assert.deepEqual(report.matches[0].evidence, sites);
  assert.equal(report.matches[0].paths.candidate, path.join(roots.candidate, "rtl", "tb.sv"));
});

test("regression traces added and removed RTL while preserving unavailable source gaps", async t => {
  const { pathToFileURL } = require("node:url");
  const { correlateRegressionChanges } = require("../dist/regression-source-changes");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-whole-files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const roots = {
    reference: path.join(directory, "reference"),
    candidate: path.join(directory, "candidate"),
  };
  await Promise.all(Object.values(roots).map(root => mkdir(root)));
  const added = path.join(roots.candidate, "new", "datapath.sv");
  const removed = path.join(roots.reference, "legacy.sv");
  await mkdir(path.dirname(added));
  await writeFile(added, "module datapath;\r\nendmodule");
  await writeFile(removed, "module legacy;\nendmodule\n");
  const site = (side, file, line) => ({
    side,
    location: { uri: pathToFileURL(file).href, range: { start: { line, character: 0 } } },
  });
  const missing = path.join(roots.candidate, "missing.sv");
  const presentEvidence = [site("candidate", added, 1), site("reference", removed, 0)];
  const sites = [...presentEvidence, site("reference", path.join(roots.reference, "new", "datapath.sv"), 1),
    site("candidate", missing, 0)];
  const report = await correlateRegressionChanges(roots, sites, operation());
  assert.equal(report.comparedFiles, 2);
  assert.deepEqual(report.issues, [{ file: "missing.sv", reason: "sourceOrGitUnavailable" }]);
  const empty = { start: 0, count: 0 };
  const whole = { start: 1, count: 2 };
  assert.deepEqual(report.matches.map(({ file, fileChange, hunk, evidence }) => ({ file, fileChange, hunk, evidence })), [
    { file: "new/datapath.sv", fileChange: "added", hunk: { reference: empty, candidate: whole },
      evidence: [presentEvidence[0]] },
    { file: "legacy.sv", fileChange: "deleted", hunk: { reference: whole, candidate: empty },
      evidence: [presentEvidence[1]] },
  ]);
  const unavailable = await correlateRegressionChanges({ ...roots, reference: path.join(directory, "offline") },
    [presentEvidence[0]], operation());
  assert.deepEqual(unavailable.matches, []);
  assert.deepEqual(unavailable.issues, [{ file: "new/datapath.sv", reason: "sourceOrGitUnavailable" }]);
  if (process.platform !== "win32") {
    await symlink(path.join(directory, "offline"), path.join(roots.reference, "new"), "dir");
    const broken = await correlateRegressionChanges(roots, [presentEvidence[0]], operation());
    assert.deepEqual(broken.issues, unavailable.issues);
    assert.deepEqual(broken.matches, []);
  }
});

test("regression compares moved RTL between linked worktrees at the actual source paths", async t => {
  const { execFileSync } = require("node:child_process");
  const { pathToFileURL } = require("node:url");
  const { correlateRegressionChanges } = require("../dist/regression-source-changes");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-git-renames-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const roots = { reference: path.join(directory, "base"), candidate: path.join(directory, "next") };
  const git = (root, ...args) => execFileSync("git", ["-C", root, "-c", "user.name=Regression Fixture",
    "-c", "user.email=fixture@example.invalid", ...args], { stdio: "pipe" });
  await mkdir(roots.reference);
  git(roots.reference, "init", "-q");
  const oldPath = "old datapath.sv";
  const newPath = "new datapath.sv";
  const changed = path.join(roots.reference, oldPath);
  const unchanged = "module pipeline_unit(input logic data, output logic out);\n"
    + "  logic [31:0] observed_a, observed_b, observed_c;\n";
  await writeFile(changed, unchanged + "  assign out = data;\nendmodule\n");
  await writeFile(path.join(roots.reference, "side.sv"), "module side(input clk);\nendmodule\n");
  git(roots.reference, "add", ".");
  git(roots.reference, "commit", "-qm", "Before move");
  git(roots.reference, "worktree", "add", "-q", "--detach", roots.candidate);
  git(roots.candidate, "mv", oldPath, newPath);
  git(roots.candidate, "mv", "side.sv", "relocated.sv");
  await writeFile(path.join(roots.candidate, newPath), unchanged + "  assign out = ~data;\nendmodule\n");
  git(roots.candidate, "add", ".");
  git(roots.candidate, "commit", "-qm", "Relocate RTL");
  const site = (side, file, line) => ({
    side,
    location: { uri: pathToFileURL(path.join(roots[side], file)).href, range: { start: { line, character: 0 } } },
  });
  const evidence = [site("reference", oldPath, 2), site("candidate", newPath, 2)];
  const pureMove = site("candidate", "relocated.sv", 0);
  const report = await correlateRegressionChanges(roots, [...evidence, pureMove], operation());
  assert.deepEqual(report.issues, []);
  assert.equal(report.comparedFiles, 2);
  assert.equal(report.matches.length, 1);
  assert.deepEqual(report.matches[0].evidence, evidence);
  assert.deepEqual(report.matches[0].paths, {
    reference: path.join(roots.reference, oldPath), candidate: path.join(roots.candidate, newPath),
  });
  const { rename, hunk, fileChange } = report.matches[0];
  assert.equal(rename.reference, oldPath);
  assert.equal(rename.candidate, newPath);
  assert.ok(rename.similarity >= 50 && rename.similarity < 100);
  assert.deepEqual(hunk, { reference: { start: 3, count: 1 }, candidate: { start: 3, count: 1 } });
  assert.equal(fileChange, undefined);
  assert.deepEqual(report.renames.map(row => [row.candidate, row.changed]).sort(),
    [[newPath, true], ["relocated.sv", false]]);
  const candidateOnly = await correlateRegressionChanges(roots, [evidence[1]], operation());
  assert.deepEqual(candidateOnly.matches[0].rename, rename);
  assert.deepEqual(candidateOnly.matches[0].evidence, [evidence[1]]);
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const event = (side, file) => JSON.stringify({
    kind: "assertion", path: "tb.check", result: "fail", attempt: "attempt",
    source: { file: path.join(roots[side], file), line: 1 }, tick: "2", endTick: "2",
  }) + "\n";
  await writeFile(path.join(directory, "left.log"), event("reference", oldPath));
  await writeFile(path.join(directory, "right.log"), event("candidate", newPath));
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, reference: "base/run.waveproj", runs: [
    { name: "left", sourceRoot: "base", events: "left.log", seed: "1" },
    { name: "right", sourceRoot: "next", events: "right.log", seed: "2" },
  ] }));
  const summary = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(summary.groups.map(group => group.failureCount), [2]);
  assert.equal(JSON.parse(summary.groups[0].key).at(-2), oldPath);
  const index = await indexVerificationRegressionGroup(manifest, summary.groups[0].key, operation());
  assert.deepEqual((await index.page(0, 2, operation())).map(record => record.event.source.file),
    [path.join(roots.reference, oldPath), path.join(roots.candidate, newPath)]);
  await writeFile(path.join(roots.candidate, oldPath), unchanged);
  const recreated = await correlateRegressionChanges(roots, [evidence[1]], operation());
  assert.equal(recreated.renames, undefined);
  assert.equal(recreated.matches[0].fileChange, "added");
  const separated = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(separated.groups.map(group => group.failureCount), [1, 1]);
});

test("regression preserves archived file pairs through classification, paging and source correlation", async t => {
  const { pathToFileURL } = require("node:url");
  const { correlateRegressionChanges } = require("../dist/regression-source-changes");
  const { indexVerificationRegressionGroup, readRegressionManifest, summarizeVerificationRegression } =
    require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-archive-pair-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const roots = { reference: path.join(directory, "left"), candidate: path.join(directory, "right") };
  await Promise.all(Object.values(roots).map(root => mkdir(root)));
  const reference = "tb.sv";
  const candidate = "moved.sv";
  const oldFile = path.join(roots.reference, reference);
  const newFile = path.join(roots.candidate, candidate);
  const reused = path.join(roots.candidate, reference);
  await writeFile(oldFile, "assign out = in;\n");
  await writeFile(newFile, "assign out = ~in;\n");
  await writeFile(reused, "assign out = other;\n");
  const event = file => JSON.stringify({
    kind: "assertion", path: "tb.check", result: "fail", attempt: "attempt",
    source: { file, line: 1 }, tick: "2", endTick: "2",
  }) + "\n";
  await writeFile(path.join(directory, "left.log"), event(oldFile));
  await writeFile(path.join(directory, "right.log"), event(newFile) + event(reused));
  const filename = path.join(directory, "regression.json");
  const sourceFilePairs = [{ reference, candidate }];
  const manifest = {
    version: 1, runs: [
      { name: "left", sourceRoot: "left", events: "left.log", seed: "1" },
      { name: "right", sourceRoot: "right", events: "right.log", seed: "2", sourceFilePairs },
    ],
  };
  await writeFile(filename, JSON.stringify(manifest));
  const summary = await summarizeVerificationRegression(filename, operation());
  const full = await triageVerificationRegression(filename, operation());
  assert.deepEqual(full.groups.map(({ key, failures }) => [key, failures.length]),
    summary.groups.map(({ key, failureCount }) => [key, failureCount]));
  assert.deepEqual(summary.groups.map(group => group.failureCount), [2, 1]);
  const index = await indexVerificationRegressionGroup(filename, summary.groups[0].key, operation());
  assert.deepEqual((await index.page(0, 2, operation())).map(row => row.event.source.file), [oldFile, newFile]);
  const site = (side, file) => ({
    side, location: { uri: pathToFileURL(file).href, range: { start: { line: 0, character: 0 } } },
  });
  const sites = [site("reference", oldFile), site("candidate", newFile)];
  const changed = await correlateRegressionChanges(roots, sites, operation(), undefined, sourceFilePairs);
  assert.equal(changed.matches.length, 1);
  assert.deepEqual(changed.matches[0].rename, { reference, candidate, configured: true });
  assert.deepEqual(changed.matches[0].evidence, sites);
  await rm(oldFile);
  const missing = await correlateRegressionChanges(roots, sites, operation(), undefined, sourceFilePairs);
  assert.deepEqual(missing.issues, [{ file: candidate, reason: "configuredSourcePairUnavailable" }]);
  assert.deepEqual(missing.matches, []);
  for (const pairs of [[{ reference: "../outside.sv", candidate }],
    [...sourceFilePairs, { reference: "other.sv", candidate }]]) {
    manifest.runs[1].sourceFilePairs = pairs;
    await writeFile(filename, JSON.stringify(manifest));
    await assert.rejects(readRegressionManifest(filename, operation()), /[Ss]ource file pairs/);
  }
});

test("regression maps unchanged failure lines across edits in explicitly paired sources", async t => {
  const { indexVerificationRegressionGroup, summarizeVerificationRegression } =
    require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-archive-lines-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await Promise.all(["left", "right"].map(side => mkdir(path.join(directory, side))));
  const reference = path.join(directory, "left", "tb.sv");
  const candidate = path.join(directory, "right", "moved.sv");
  await writeFile(reference, "module tb;\n  first_check();\n  unused();\n  second_check();\n  old_check();\nendmodule\n");
  await writeFile(candidate, "// moved\nmodule tb;\n  first_check();\n  second_check();\n  new_check();\nendmodule\n");
  const events = (file, lines) => lines.map(line => JSON.stringify({
    kind: "assertion", path: "tb.check", result: "fail", attempt: String(line),
    source: { file, line }, tick: "2", endTick: "2",
  })).join("\n") + "\n";
  await writeFile(path.join(directory, "left.log"), events(reference, [2, 4, 5]));
  await writeFile(path.join(directory, "right.log"), events(candidate, [3, 4, 5, 12]));
  const filename = path.join(directory, "regression.json");
  await writeFile(filename, JSON.stringify({ version: 1, referenceSourceRoot: "left", runs: [
    { name: "left", sourceRoot: "left", events: "left.log", seed: "1" },
    { name: "right", sourceRoot: "right", events: "right.log", seed: "2",
      sourceFilePairs: [{ reference: "tb.sv", candidate: "moved.sv" }] },
  ] }));
  const summary = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(summary.groups.map(group => group.failureCount), [2, 2, 1, 1, 1]);
  const full = await triageVerificationRegression(filename, operation());
  assert.deepEqual(full.groups.map(({ key, failures }) => [key, failures.length]),
    summary.groups.map(({ key, failureCount }) => [key, failureCount]));
  for (const [index, expected] of [[0, [2, 3]], [1, [4, 4]]]) {
    const group = await indexVerificationRegressionGroup(filename, summary.groups[index].key, operation());
    assert.deepEqual((await group.page(0, 2, operation())).map(row => row.event.source.line), expected);
  }
  const samePath = path.join(directory, "right", "tb.sv");
  await writeFile(samePath, await readFile(candidate));
  await writeFile(path.join(directory, "right.log"), events(samePath, [3, 4, 5, 12]));
  const manifest = JSON.parse(await readFile(filename, "utf8"));
  delete manifest.runs[1].sourceFilePairs;
  await writeFile(filename, JSON.stringify(manifest));
  const implicit = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(implicit.groups.map(group => group.failureCount), [2, 2, 1, 1, 1]);
  const group = await indexVerificationRegressionGroup(filename, implicit.groups[0].key, operation());
  assert.deepEqual((await group.page(0, 2, operation())).map(row => row.event.source.line), [2, 3]);
  await rm(reference);
  const missingReference = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(missingReference.groups.map(group => group.failureCount), [2, 2, 1, 1, 1]);
  assert.deepEqual(JSON.parse(missingReference.groups[1].key).slice(-2), ["tb.sv", 5]);
});

test("regression groups identical assertion edits across shifts and separates different edits", async t => {
  const { indexVerificationRegressionGroup, summarizeVerificationRegression } =
    require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-edited-lines-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "", "  check: assert property (a);", 3],
    ["first", "", "  check: assert property (b);", 3],
    ["different", "", "  check: assert property (c);", 3],
    ["shifted", "// archive header\n", "\tcheck:  assert property\n    (b);  ", 5],
    ["reference-spacing", "", "\tcheck:  assert property\n    (a);  ", 4],
    ["moved-and-edited", "", "  check: assert property\n    (b);", 7, true],
    ["moved-reference", "", "  check: assert property (a);", 6, true],
    ["string-one", "", '  check: assert property (a) else $error("a b");', 3],
    ["string-two", "", '  check: assert property (a) else $error("a  b");', 3],
  ];
  for (const [name, header, statement, line, moved] of variants) {
    await mkdir(path.join(directory, name));
    const file = path.join(directory, name, "tb.sv");
    const context = "  initial begin\n    a = 0;\n  end\n";
    await writeFile(file, header + "module tb;\n  logic a, b, c;\n" +
      (moved ? context + statement + "\n" : statement + "\n" + context) + "endmodule\n");
    await writeFile(path.join(directory, name + ".log"), JSON.stringify({
      kind: "assertion", path: "tb.check", result: "fail", attempt: "attempt",
      source: { file, line }, tick: "2", endTick: "2",
    }) + "\n");
  }
  const filename = path.join(directory, "regression.json");
  await writeFile(filename, JSON.stringify({
    version: 1, referenceSourceRoot: "reference",
    runs: variants.map(([name], seed) => ({ name, seed: String(seed), sourceRoot: name, events: name + ".log" })),
  }));
  const summary = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(summary.groups.map(group => group.failureCount), [3, 3, 1, 1, 1]);
  assert.equal(summary.groups[1].editedSource.run, "first");
  const full = await triageVerificationRegression(filename, operation());
  assert.deepEqual(full.groups.map(g => g.failures.map(f => f.run)),
    [["reference", "reference-spacing", "moved-reference"], ["first", "shifted", "moved-and-edited"],
      ["different"], ["string-one"], ["string-two"]]);
  const index = await indexVerificationRegressionGroup(filename, summary.groups[1].key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(f => f.event.source.line), [3, 5, 7]);
  const { mapRegressionSourceLines } = require("../dist/regression-source-changes");
  const reference = path.join(directory, "reference", "tb.sv");
  const moved = path.join(directory, "moved-and-edited", "tb.sv");
  const sibling = "module sibling;\n  check: assert property (a);\nendmodule\n";
  for (const file of [reference, moved])
    await writeFile(file, await readFile(file, "utf8") + sibling);
  const scoped = await mapRegressionSourceLines({ reference, candidate: moved }, operation());
  assert.equal(scoped(7, "tb.check").referenceStart, 3);
  const duplicate = "  if (1) begin : nested\n    check: assert property (a);\n  end\n";
  for (const file of [reference, moved]) {
    const source = await readFile(file, "utf8");
    await writeFile(file, source.replace("endmodule\n", duplicate + "endmodule\n"));
  }
  const implicit = await mapRegressionSourceLines({ reference, candidate: moved }, operation());
  assert.equal(implicit(7, "tb.check").referenceStart, 3);

  const block = "    initial begin\n      a = 0;\n    end\n";
  const prefix = "module tb;\n  logic a, b;\n  generate\n    if (1) begin : lane\n";
  const suffix = "    end\n    if (1) begin : sibling\n      check: assert property (a);\n    end\n  endgenerate\nendmodule\n";
  await writeFile(reference, prefix + "      check: assert property (a);\n" + block + suffix);
  await writeFile(moved, prefix + block + "      check: assert property\n        (b);\n" + suffix);
  const generated = await mapRegressionSourceLines({ reference, candidate: moved }, operation());
  assert.equal(generated(8, "tb.lane.check").referenceStart, 5);
  assert.equal(generated(8, "tb.lane[3].check").referenceStart, 5);
  assert.notEqual(generated(8, "tb.sibling.check").referenceStart, 5);
  for (const file of [reference, moved]) {
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace("  generate\n", "").replace("  endgenerate\n", "").replace("begin : lane", "begin"));
  }
  const unnamed = await mapRegressionSourceLines({ reference, candidate: moved }, operation());
  assert.equal(unnamed(7, "tb.genblk1.check").referenceStart, 4);
  assert.notEqual(unnamed(7, "tb.sibling.check").referenceStart, 4);
  assert.equal(unnamed.assertionGroupPath(7, 4, "tb.genblk3[2].check"), "tb.genblk[2].check");
  assert.equal(unnamed.assertionGroupPath(6, 4, "tb.genblk3[2].check"), undefined);
  assert.equal(unnamed.assertionGroupPath(7, 4, "tb.sibling.check"), undefined);
});

test("regression pairs individual assertions after one source file splits into two", async t => {
  const { indexVerificationRegressionGroup, summarizeVerificationRegression } =
    require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-assertion-pairs-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const left = path.join(directory, "left");
  const right = path.join(directory, "right");
  await Promise.all([mkdir(left), mkdir(right)]);
  const labels = ["check_a", "check_b"];
  const statement = label => label + ": assert property (ready);\n";
  await writeFile(path.join(left, "tb.sv"), "module tb;\n" + labels.map(statement).join("") + "endmodule\n");
  await writeFile(path.join(right, "tb.sv"), "module tb;\n" +
    labels.map(label => '`include "' + label + '.svh"\n').join("") + "endmodule\n");
  for (const label of labels) await writeFile(path.join(right, label + ".svh"), statement(label));
  const pairs = labels.map((label, index) => ({
    path: "tb." + label,
    reference: { file: "tb.sv", line: index + 2 },
    candidate: { file: label + ".svh", line: 1 },
  }));
  for (const side of ["reference", "candidate"]) {
    const root = side === "reference" ? left : right;
    const records = pairs.map(pair => JSON.stringify({
      kind: "assertion", path: pair.path, result: "fail", attempt: pair.path, tick: "2", endTick: "2",
      source: { file: path.join(root, pair[side].file), line: pair[side].line },
    }));
    await writeFile(path.join(directory, side + ".log"), records.join("\n") + "\n");
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "left", runs: [
    { name: "left", seed: "1", sourceRoot: "left", events: "reference.log" },
    { name: "right", seed: "2", sourceRoot: "right", events: "candidate.log", assertionSourcePairs: pairs },
  ] }));
  const summary = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(summary.groups.map(group => group.failureCount), [2, 2]);
  const result = await indexVerificationRegressionGroup(manifest, summary.groups[1].key, operation());
  assert.deepEqual((await result.page(0, 2, operation())).map(row => row.event.source.file),
    [path.join(left, "tb.sv"), path.join(right, "check_b.svh")]);
  const automatic = JSON.parse(await readFile(manifest, "utf8"));
  delete automatic.runs[1].assertionSourcePairs;
  await writeFile(manifest, JSON.stringify(automatic));
  const inferred = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(inferred.groups, summary.groups);
  const conflicting = path.join(right, "alternate.sv");
  await writeFile(conflicting, 'module alternate;\n`include "check_b.svh"\nendmodule\n');
  const ambiguous = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(ambiguous.groups.map(group => group.failureCount), [2, 1, 1]);
  await rm(conflicting);
  await writeFile(path.join(right, "check_b.svh"), statement("different"));
  const stale = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(stale.groups.map(group => group.failureCount), [2, 1, 1]);
  await rm(path.join(right, "check_b.svh"));
  for (const folder of ["active", "shadow"]) {
    await mkdir(path.join(right, folder));
    await writeFile(path.join(right, folder, "check_b.svh"), statement("check_b"));
  }
  const candidateLog = path.join(directory, "candidate.log");
  await writeFile(candidateLog, (await readFile(candidateLog, "utf8"))
    .replace(path.join(right, "check_b.svh"), path.join(right, "active", "check_b.svh")));
  automatic.runs[1].traceFilelist = "right/sources.f";
  await writeFile(manifest, JSON.stringify(automatic));
  const filelist = path.join(right, "sources.f");
  await writeFile(filelist, "+incdir+active+shadow\ntb.sv\n");
  const compiled = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(compiled.groups.map(group => group.failureCount), [2, 2]);
  await writeFile(filelist, "+incdir+shadow+active\ntb.sv\n");
  const wrongOrder = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(wrongOrder.groups.map(group => group.failureCount), [2, 1, 1]);
  await writeFile(filelist, "+define+USE_SPLIT_HEADER\n+incdir+active+shadow\ntb.sv\n");
  await writeFile(path.join(right, "tb.sv"), [
    "module tb;",
    '`include "check_a.svh"',
    '`define MAKE_HEADER(NAME) `"NAME.svh`"',
    "`ifdef USE_SPLIT_HEADER",
    "`include `MAKE_HEADER(check_b)",
    "`else",
    '`include "check_b.svh"',
    "`endif",
    "endmodule",
    "",
  ].join("\n"));
  const preprocessed = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(preprocessed.groups, summary.groups);
  await writeFile(path.join(right, "prefix.sv"), '`define SPLIT_MACROS "macros.svh"\n');
  await writeFile(path.join(right, "active", "macros.svh"), '`define MAKE_HEADER(NAME) `"NAME.svh`"\n');
  const fileWithIncludes = path.join(right, "tb.sv");
  await writeFile(fileWithIncludes, (await readFile(fileWithIncludes, "utf8"))
    .replace('`define MAKE_HEADER(NAME) `"NAME.svh`"', "`include `SPLIT_MACROS"));
  await writeFile(filelist, "+define+USE_SPLIT_HEADER\n+incdir+active+shadow\nprefix.sv\ntb.sv\n");
  const compiledMacros = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(compiledMacros.groups, summary.groups);
});

test("regression maps concurrent assertions through complete action blocks", async t => {
  const { mapRegressionSourceLines, readAssertionSourcePair } = require("../dist/regression-source-changes");
  const root = await mkdtemp(path.join(tmpdir(), "wave-regression-assertion-actions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const roots = { reference: path.join(root, "reference"), candidate: path.join(root, "candidate") };
  await Promise.all(Object.values(roots).map(directory => mkdir(directory)));
  const files = {
    reference: path.join(roots.reference, "monitor.sv"), candidate: path.join(roots.candidate, "monitor.sv"),
  };
  const declaration = 'check: assert property (@(posedge clk) valid)';
  const action = [
    declaration, "  begin $display(\"pass\"); end else begin : failure",
    "    if (valid) $display(\"nested else; end\");",
    "    else $display(\"failed;  keep spacing\");",
    "  end : failure",
  ].join("\n");
  const write = (file, body, prefix = "") =>
    writeFile(file, "module monitor;\n" + prefix + body + "\nendmodule\n");
  await write(files.reference, action);
  const formatted = action.replace('else begin', 'else\n  begin')
    .replace('if (valid)', 'if (/* sampled */ valid)');
  await write(files.candidate, formatted, "  wire moved;\n");
  let map = await mapRegressionSourceLines(files, operation());
  assert.equal(map(3, "tb.monitor.check"), 2);
  assert.equal(map(7, "tb.monitor.check"), 2);
  const pair = { reference: { file: "monitor.sv", line: 2 },
    candidate: { file: "monitor.sv", line: 3 }, path: "tb.monitor.check" };
  assert.deepEqual(await readAssertionSourcePair(roots, pair, operation()),
    { file: "monitor.sv", line: 2, fingerprint: undefined });

  await write(files.candidate, action.replace(";  keep", "; keep"));
  map = await mapRegressionSourceLines(files, operation());
  assert.equal(map(2, "tb.monitor.check").referenceStart, 2);
  const changed = await readAssertionSourcePair(roots, { ...pair, candidate: { ...pair.candidate, line: 2 } }, operation());
  assert.equal(changed.fingerprint, map(2, "tb.monitor.check").fingerprint);

  await write(files.reference, declaration + " else $display(\"missing\");");
  await write(files.candidate, declaration + " else $display(\"changed\");");
  map = await mapRegressionSourceLines(files, operation());
  assert.equal(map(2, "tb.monitor.check").referenceStart, 2);
  assert.notEqual(map(2, "tb.monitor.check").fingerprint, changed.fingerprint);

  const control = [
    declaration + " else begin",
    "  unique case (op) inside",
    "    [1:3]: fork : report",
    "      do retry(); while (busy);",
    '      $display("original branch");',
    "    join_any : report",
    "    choose ? a : b: disable fork;",
    "    default wait fork;",
    "  endcase",
    "end",
  ].join("\n");
  await write(files.reference, control);
  await write(files.candidate, control.replace("original branch", "changed branch"));
  map = await mapRegressionSourceLines(files, operation());
  const mapped = map(2, pair.path);
  assert.equal(mapped.referenceStart, 2);
  assert.equal(await readAssertionSourcePair(roots, { ...pair, candidate: { ...pair.candidate, line: 2 } }, operation())
    .then(entry => entry.fingerprint), mapped.fingerprint);
});

test("regression identifies assertions moved to a separately compiled module file", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-moved-module-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const moduleSource = (expression, name = "monitor") =>
    "module " + name + ";\n  check: assert property (" + expression + ");\nendmodule\n";
  const directive = String.fromCharCode(96);
  const top = "module tb;\n  monitor dut();\nendmodule\n";
  const runs = ["reference", "moved", "edited"].map((name, index) => ({
    name, seed: String(index), sourceRoot: name, traceFilelist: name + "/sources.f",
    events: name + "/failure.log", ...(index > 0 && { referenceRun: "reference" }),
  }));
  for (const [index, run] of runs.entries()) {
    const root = path.join(directory, run.name);
    await mkdir(root);
    await writeFile(path.join(root, "tb.sv"), top + (index === 0 ? moduleSource("ready") : ""));
    const inactive = directive + "ifdef DECOY\n" + moduleSource("stale") + directive + "else\n";
    await writeFile(path.join(root, "monitor.sv"), inactive +
      (index === 0 ? "" : moduleSource(index === 1 ? "ready" : "changed")) + directive + "endif\n");
    await writeFile(path.join(root, "sibling.sv"), moduleSource("ready", "sibling"));
    await writeFile(path.join(root, "sources.f"), "tb.sv\nmonitor.sv\nsibling.sv\n");
    await writeFile(path.join(root, "failure.log"), JSON.stringify({
      kind: "assertion", path: "tb.dut.check", result: "fail", attempt: "1", tick: "3", endTick: "3",
      source: { file: index === 0 ? "tb.sv" : "monitor.sv", line: index === 0 ? 5 : 7 },
    }) + "\n");
  }
  const filename = path.join(directory, "regression.json");
  await writeFile(filename, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const result = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(result.groups.map(group => group.failureCount), [2, 1]);
  const index = await indexVerificationRegressionGroup(filename, result.groups[0].key, operation());
  const records = await index.page(0, 2, operation());
  assert.deepEqual(records.map(row => row.event.source), [
    { file: "tb.sv", line: 5 }, { file: "monitor.sv", line: 7 },
  ]);
  await writeFile(path.join(directory, "reference", "sources.f"), "+define+DECOY\ntb.sv\nmonitor.sv\nsibling.sv\n");
  const ambiguous = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(ambiguous.groups.map(group => group.failureCount), [1, 1, 1]);
});

test("regression classifies compiled assertion macros by expansion and preserves invocation lines", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-assertion-macros-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = ["reference", "moved", "edited", "macro-edit"].map((name, index) => ({
    name, seed: String(index + 1), sourceRoot: name, traceFilelist: name + "/sources.f",
    events: name + "/failures.log", ...(index > 0 && { referenceRun: "reference" }),
  }));
  const top = "module tb;\nmonitor dut();\nendmodule\n";
  const monitor = expression => [
    "module monitor;",
    '`MAKE(check,',
    '    ' + expression + ");",
    "endmodule",
    "",
  ].join("\n");
  for (const [index, run] of runs.entries()) {
    const root = path.join(directory, run.name);
    const moved = index === 1 || index === 2;
    const source = moved ? "monitor.sv" : "tb.sv";
    await mkdir(root);
    await writeFile(path.join(root, "vars.svh"), [
      "`define OP " + (index === 3 ? "changed" : "ready"),
      "`define EMIT(LABEL, EXPR) LABEL: assert property (EXPR) else $error(\"literal LABEL\");",
      "`define MAKE(LABEL, EXPR) `EMIT(LABEL, EXPR)",
      "",
    ].join("\n"));
    await writeFile(path.join(root, "prefix.sv"), "`include \"vars.svh\"\n");
    await writeFile(path.join(root, "tb.sv"), top + (moved ? "" : monitor("`OP")));
    if (moved) await writeFile(path.join(root, source), monitor(index === 2 ? "changed" : "ready"));
    await writeFile(path.join(root, "sources.f"), "+incdir+.\nprefix.sv\ntb.sv\n" + (moved ? "monitor.sv\n" : ""));
    await writeFile(path.join(root, "failures.log"), JSON.stringify({
      kind: "assertion", result: "fail", attempt: "1", tick: "3", endTick: "3",
      path: "tb.dut.check", source: { file: source, line: moved ? 2 : 5 },
    }) + "\n");
  }
  const filename = path.join(directory, "regression.json");
  await writeFile(filename, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(filename, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 2]);
  const records = await Promise.all(groups.map(async ({ key }) =>
    (await indexVerificationRegressionGroup(filename, key, operation())).page(0, 2, operation())));
  assert.deepEqual(records.map(rows => rows.map(({ run, event }) => [run, event.source.file, event.source.line])), [
    [["reference", "tb.sv", 5], ["moved", "monitor.sv", 2]],
    [["edited", "monitor.sv", 2], ["macro-edit", "tb.sv", 5]],
  ]);
});

test("regression distinguishes assertions declared by the same module macro invocation", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-generated-monitor-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = ["reference", "moved", "edited"].map((name, index) => ({
    name, seed: String(index + 1), sourceRoot: name, traceFilelist: name + "/sources.f",
    events: name + "/sim.log", ...(index && { referenceRun: "reference" }),
  }));
  const top = "module tb;\nmonitor dut();\nendmodule\n";
  for (const [index, run] of runs.entries()) {
    const root = path.join(directory, run.name);
    const file = index ? "monitor.sv" : "tb.sv";
    const line = index ? 1 : 4;
    await mkdir(root);
    await writeFile(path.join(root, "assertions.svh"), [
      "`define MONITOR(EXPR) module monitor; check_a: assert property (EXPR); check_b: assert property (ready); endmodule",
      "`define EXTRA module extra; probe: assert property (ready); endmodule",
      "",
    ].join("\n"));
    await writeFile(path.join(root, "prefix.sv"), "`include \"assertions.svh\"\n");
    await writeFile(path.join(root, "sources.f"), "+incdir+.\nprefix.sv\ntb.sv\n" + (index ? "monitor.sv\n" : ""));
    const call = index ? "`MONITOR(\n  " + (index === 2 ? "changed" : "ready") + ")\n" : "`MONITOR(ready)\n";
    await writeFile(path.join(root, "tb.sv"), top + (index ? "" : call + "`EXTRA\n"));
    if (index) await writeFile(path.join(root, file), call + "`EXTRA\n");
    const records = [["tb.dut.check_a", line], ["tb.dut.check_b", line], ["tb.sibling.probe", line + (index ? 2 : 1)]];
    await writeFile(path.join(root, "sim.log"), records.map(([label, number]) => index === 2
      ? "[3] %Error: " + file + ":" + (label === "tb.sibling.probe" ? number : number + 1) + ": Assertion failed in " + label
      : '"' + file + '", ' + number + ': ' + label + ': started at 3ns failed at 3ns').join("\n") + "\n");
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const result = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(result.groups.map(group => [group.label, group.failureCount]).sort(), [
    ["tb.dut.check_a", 1], ["tb.dut.check_a", 2], ["tb.dut.check_b", 3], ["tb.sibling.probe", 3],
  ]);
  const key = result.groups.find(group => group.label === "tb.sibling.probe").key;
  const index = await indexVerificationRegressionGroup(manifest, key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(row => row.event.source.line), [5, 3, 3]);
});

test("regression preserves generated instance indices when the owning module moves files", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-moved-generate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = ["reference", "moved"].map((name, index) => ({
    name, seed: String(index + 1), sourceRoot: name, traceFilelist: name + "/sources.f",
    events: name + "/sim.log", ...(index && { referenceRun: "reference" }),
  }));
  const top = "module tb;\nmonitor dut();\nendmodule\n";
  const monitor = (inserted) => "module monitor;\ngenerate\n" +
    (inserted ? "if (1) begin : inserted\nend\n" : "") +
    "for (genvar i = 0; i < 2; i++) begin\ncheck: assert property (ready);\nend\n" +
    "if (1) begin : genblk5\ncheck: assert property (ready);\nend\nendgenerate\nendmodule\n";
  for (const [index, run] of runs.entries()) {
    const root = path.join(directory, run.name);
    const file = index ? "monitor.sv" : "tb.sv";
    const line = index ? 6 : 7;
    const instance = "tb.dut.genblk" + (index + 1);
    await mkdir(root);
    await writeFile(path.join(root, "tb.sv"), top + (index ? "" : monitor(false)));
    if (index) await writeFile(path.join(root, file), monitor(true));
    await writeFile(path.join(root, "sources.f"), "tb.sv\n" + (index ? "monitor.sv\n" : ""));
    const records = [[instance + "[0].check", line], [instance + "[1].check", line], ["tb.dut.genblk5.check", line + 3]];
    await writeFile(path.join(root, "sim.log"), records.map(([label, number]) =>
      '"' + file + '", ' + number + ': ' + label + ': started at 3ns failed at 3ns').join("\n") + "\n");
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const result = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(result.groups.map(group => group.failureCount), [2, 2, 2]);
  const paths = await Promise.all(result.groups.map(async ({ key }) => {
    const index = await indexVerificationRegressionGroup(manifest, key, operation());
    return (await index.page(0, 2, operation())).map(row => row.event.path);
  }));
  assert.deepEqual(paths, [
    ["tb.dut.genblk1[0].check", "tb.dut.genblk2[0].check"],
    ["tb.dut.genblk1[1].check", "tb.dut.genblk2[1].check"],
    ["tb.dut.genblk5.check", "tb.dut.genblk5.check"],
  ]);
});

test("compiled assertions use simulator-specific source location macros", async t => {
  const { readSimulationFilelist } = require("../dist/vide-project-config");
  const { compiledRegressionAssertions } = require("../dist/regression-source-changes");
  const root = await mkdtemp(path.join(tmpdir(), "wave-regression-location-macros-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filelist = path.join(root, "sources.f");
  await writeFile(filelist, "./tb.sv\n");
  await writeFile(path.join(root, "tb.sv"), [
    "`define REPORT(V) $display(\"where\", `__FILE__, `__LINE__, V);",
    "`define CHECK(V) check: assert property (ready) else `REPORT(V)",
    "module tb;",
    "`CHECK(",
    "  `__LINE__)",
    "direct: assert property (ready) else $display(`__LINE__);",
    "endmodule",
    "",
  ].join("\n"));
  const sourceSpellings = new Map();
  const manifest = await readSimulationFilelist(filelist, root, undefined, undefined, sourceSpellings);
  const vcs = await compiledRegressionAssertions(root, { manifest, sourceSpellings, compiler: "vcs" }, operation());
  const verilator = await compiledRegressionAssertions(root, { manifest, sourceSpellings, compiler: "verilator" }, operation());
  const unknown = await compiledRegressionAssertions(root, { manifest, sourceSpellings }, operation());
  assert.match(vcs.get("check")[0].text, /"\.\/tb\.sv" , 4 , 4/);
  assert.match(verilator.get("check")[0].text, /"tb\.sv" , 5 , 5/);
  assert.equal(vcs.get("check")[0].line, 4);
  assert.equal(verilator.get("check")[0].line, 4);
  assert.equal(unknown.has("check"), false);
  assert.match(unknown.get("direct")[0].text, /\( 6 \)/);

  const include = path.join(root, "include");
  await mkdir(include);
  await writeFile(path.join(include, "checks.svh"),
    'included: assert property (ready) else $display(`__FILE__, `__LINE__);\n');
  await writeFile(path.join(root, "tb.sv"), [
    "module tb;",
    '`include "checks.svh"',
    "endmodule",
    "",
  ].join("\n"));
  for (const directory of ["./include", include]) {
    const includeSpellings = new Map();
    await writeFile(filelist, "+incdir+" + directory + "\n./tb.sv\n");
    const includedManifest = await readSimulationFilelist(filelist, root, undefined, undefined, sourceSpellings, includeSpellings);
    for (const compiler of ["vcs", "verilator"]) {
      const assertions = await compiledRegressionAssertions(root, {
        manifest: includedManifest, compiler, sourceSpellings, includeSpellings,
      }, operation());
      const [declaration] = assertions.get("included");
      assert.equal(declaration.file, "include/checks.svh");
      assert.equal(declaration.line, 1);
      assert.deepEqual(declaration.scope, ["tb"]);
      const spelling = (compiler === "vcs" ? directory : path.normalize(directory)) + "/checks.svh";
      assert.ok(declaration.text.includes(JSON.stringify(spelling) + " , 1"));
    }
  }
});

test("nested simulation lists preserve source and include spellings for each compiler", async t => {
  const { readSimulationFilelist } = require("../dist/vide-project-config");
  const root = await mkdtemp(path.join(tmpdir(), "wave-regression-nested-filelist-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filelist = path.join(root, "sources.f");
  for (const prefix of ["", "cfg"]) {
    await mkdir(path.join(root, prefix, "rtl"), { recursive: true });
    await mkdir(path.join(root, prefix, "inc"), { recursive: true });
    await writeFile(path.join(root, prefix, "rtl", "tb.sv"), "module tb;\nendmodule\n");
  }
  await writeFile(filelist, "-F ./cfg/inner.f\n");
  await writeFile(path.join(root, "cfg", "inner.f"), "-f ./child.f\n");
  await writeFile(path.join(root, "cfg", "child.f"), "+incdir+./inc\n./rtl/tb.sv\n");
  for (const compiler of ["vcs", "verilator"]) {
    const sourceSpellings = new Map();
    const includeSpellings = new Map();
    const manifest = await readSimulationFilelist(filelist, root, undefined, undefined,
      sourceSpellings, includeSpellings, compiler);
    const prefix = compiler === "vcs" ? "cfg" : "";
    const source = path.join(root, prefix, "rtl", "tb.sv");
    const include = path.join(root, prefix, "inc");
    assert.deepEqual(manifest.sources.map(entry => entry.path), [source]);
    assert.deepEqual(manifest.includeDirectories, [include]);
    assert.equal(sourceSpellings.get(source), compiler === "vcs" ? "./cfg/./rtl/tb.sv" : "./rtl/tb.sv");
    assert.equal(includeSpellings.get(include), compiler === "vcs" ? "./cfg/./inc" : "./inc");
  }
});

test("assertion matching preserves four-state predicate semantics and action bodies", async t => {
  const { mapRegressionSourceLines, readAssertionSourcePair } = require("../dist/regression-source-changes");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-boolean-assertion-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const roots = { reference: path.join(directory, "ref"), candidate: path.join(directory, "cand") };
  await Promise.all(Object.values(roots).map(root => mkdir(root)));
  const site = { file: "tb.sv", line: 2 };
  const compare = async (left, right, clocks = ["posedge clk", "posedge clk"]) => {
    await Promise.all([left, right].map((body, index) =>
      writeFile(path.join(index ? roots.candidate : roots.reference, site.file),
        "module tb;\ncheck: assert property (@(" + clocks[index] + ") " + body + "\nendmodule\n")));
    return (await readAssertionSourcePair(roots, { path: "tb.check", reference: site, candidate: site }, operation())).fingerprint;
  };
  assert.equal(await compare('!(a || b)) else $error("failed");',
    '!a && !b) else $error("failed");'), undefined);
  assert.ok(await compare('!(a || b)) else $error("failed");',
    '!a && !b) else $error("changed");'));
  assert.ok(await compare("a && (!a || b));", "a && b);"));
  const next = "disable iff (!rst_n) (req && !holdoff) |=> !(ack || busy));";
  const delayed = "disable iff (!rst_n) (!holdoff && req) |-> ##1 (!busy && !ack));";
  assert.equal(await compare(next, delayed), undefined);
  assert.ok(await compare(next, delayed.replace("##1", "##2")));
  assert.ok(await compare(next, delayed.replace("!rst_n", "rst_n")));
  assert.ok(await compare(next, delayed.replace("!busy && !ack", "!busy || !ack")));
  const sequence = "(req && !holdoff) ##1 issued |=> ##[1:2] !(ack || busy) ##1 done);";
  const shifted = "(!holdoff && req) ##[1:1] issued |-> ##[2:3] (!busy && !ack) ##1 done);";
  assert.equal(await compare(sequence, shifted), undefined);
  assert.ok(await compare(sequence, shifted.replace("[2:3]", "[2:4]")));
  assert.ok(await compare(sequence, shifted.replace("(!busy && !ack) ##1 done", "done ##1 (!busy && !ack)")));
  const repeated = "(req && !holdoff)[*2] |=> ack);";
  const consecutive = "(!holdoff && req) ##1 (!holdoff && req) |-> ##1 ack);";
  assert.equal(await compare(repeated, consecutive), undefined);
  assert.equal(await compare(repeated, repeated.replace("[*2]", "[*2:2]")), undefined);
  assert.ok(await compare(repeated, repeated.replace("[*2]", "[*2:3]")));
  assert.ok(await compare(repeated, consecutive.replace("##1", "##2")));
  const branches = "((req ##1 issued) or (req ##2 busy)) |=> ack);";
  const swapped = "((req ##2 busy) or (req ##1 issued)) |=> ack);";
  for (const operator of ["or", "and", "intersect"]) {
    assert.equal(await compare(branches.replace(" or ", " " + operator + " "),
      swapped.replace(" or ", " " + operator + " ")), undefined);
  }
  assert.ok(await compare(branches, swapped.replace(" or ", " and ")));
  assert.ok(await compare(swapped.replace(" or ", " and "), swapped.replace(" or ", " intersect ")));
  const nested = "req ##1 ((issue ##1 busy) or (issue ##2 done)) |=> ack);";
  const nestedSwapped = "req ##1 ((issue ##2 done) or (issue ##1 busy)) |=> ack);";
  assert.equal(await compare(nested, nestedSwapped), undefined);
  assert.ok(await compare(nested, nestedSwapped.replace(" or ", " and ")));
  assert.ok(await compare(nested, nestedSwapped.replace("##2 done", "##3 done")));
  const nonconsecutive = "(req && !holdoff)[=2] ##1 done |=> ack);";
  const nonconsecutiveRange = "(!holdoff && req)[=2:2] ##1 done |-> ##1 ack);";
  assert.equal(await compare(nonconsecutive, nonconsecutiveRange), undefined);
  assert.ok(await compare(nonconsecutive, nonconsecutiveRange.replace("[=2:2]", "[->2]")));
  assert.ok(await compare(nonconsecutive, nonconsecutiveRange.replace("[=2:2]", "[*2]")));
  const sampled = "$rose(req) |=> ($past(grant) && !$sampled(blocked)));";
  const sampledRewrite = "$rose(req) |-> ##1 (!$sampled(blocked) && $past(grant,1)));";
  assert.equal(await compare(sampled, sampledRewrite), undefined);
  assert.ok(await compare(sampled, sampledRewrite.replace("grant,1", "grant,2")));
  assert.ok(await compare(sampled, sampledRewrite.replace("grant,1", "grant,1,qualify")));
  assert.ok(await compare(sampled, sampledRewrite.replace("$rose", "$fell")));
  assert.ok(await compare(sampled, sampledRewrite.replace("$rose(req)", "$rose(req, @(posedge other))")));
  const gated = "$rose(req[0]) |=> $past((dut.grant[0] && visible),1,qualify && !flush));";
  const gatedRewrite = "$rose(req[0]) |-> ##1 $past(dut.grant[0] && visible,1,!flush && qualify));";
  assert.equal(await compare(gated, gatedRewrite), undefined);
  assert.ok(await compare(gated, gatedRewrite.replace("grant[0]", "grant[1]")));
  assert.ok(await compare(gated, gatedRewrite.replace("!flush && qualify", "!flush || qualify")));
  assert.ok(await compare(gated, gatedRewrite.replace("!flush && qualify)", "!flush && qualify, @(negedge clk))")));
  const explicitlySampled = "$rose(req,@(posedge other)) |=> ack);";
  assert.equal(await compare(explicitlySampled, explicitlySampled.replace("|=>", "|-> ##1")), undefined);
  const clocked = "(req && !holdoff) |=> @(posedge other) !(ack || busy));";
  const clockedRewrite = "(!holdoff && req) |=> @(posedge other) (!busy && !ack));";
  assert.equal(await compare(clocked, clockedRewrite), undefined);
  assert.ok(await compare(clocked, clockedRewrite.replace("posedge other", "negedge other")));
  assert.ok(await compare(clocked, clockedRewrite.replace("posedge other", "posedge third")));
  assert.ok(await compare(clocked, clockedRewrite.replace("|=>", "|->")));
  const handoff = "(req && !holdoff) ##1 @(posedge other) issued |-> @(posedge other) !(ack || busy));";
  const handoffRewrite = "(!holdoff && req) ##1 (@(posedge other) issued) |-> @(posedge other) (!busy && !ack));";
  assert.equal(await compare(handoff, handoffRewrite), undefined);
  assert.ok(await compare(handoff, handoffRewrite.replace("##1", "##0")));
  assert.ok(await compare(handoff, handoffRewrite.replace("@(posedge other) issued", "@(posedge third) issued")));
  const event = "posedge dut.clks[0] iff (enabled && !blocked) or negedge alt_clk";
  const eventRewrite = "(negedge alt_clk, posedge dut.clks[0] iff (!blocked && enabled))";
  assert.equal(await compare("req |=> ack);", "req |-> ##1 ack);", [event, eventRewrite]), undefined);
  assert.ok(await compare("req |-> ack);", "req |-> ack);", [event, eventRewrite.replace("&&", "||")]));
  assert.ok(await compare("req |-> ack);", "req |-> ack);", [event, eventRewrite.replace("[0]", "[1]")]));
  assert.ok(await compare("req |-> ack);", "req |-> ack);",
    [event, "(negedge alt_clk iff (!blocked && enabled), posedge dut.clks[0])"]));
  assert.equal(await compare(`req |=> @(${event}) ack);`, `req |=> @(${eventRewrite}) ack);`), undefined);
  assert.equal(await compare(`$rose(req,@(${event})) |=> ack);`, `$rose(req,@(${eventRewrite})) |-> ##1 ack);`), undefined);
  assert.equal(await compare("req |-> holdoff[*0] ##1 ack);", "req |-> ack);"), undefined);
  assert.equal(await compare("req ##1 holdoff[*0] ##2 done |-> ack);", "req ##2 done |-> ack);"), undefined);
  assert.equal(await compare("req ##1 holdoff[*0] |-> ack);", "req |-> ack);"), undefined);
  assert.equal(await compare("req |-> holdoff[*] ##1 ack);", "req |-> holdoff[*0:$] ##1 ack);"), undefined);
  assert.equal(await compare("req |-> holdoff[+] ##1 ack);", "req |-> holdoff[*1:$] ##1 ack);"), undefined);
  assert.equal(await compare("req |-> ##[+] ack);", "req |-> ##[1:$] ack);"), undefined);
  assert.ok(await compare("req |-> holdoff[*0] ##0 ack);", "req |-> ack);"));
  assert.ok(await compare("req |-> holdoff[*0] ##2 ack);", "req |-> ack);"));
  assert.ok(await compare("req |-> holdoff[*0:1] ##1 ack);", "req |-> ack);"));
  const pairedFiles = { reference: path.join(roots.reference, site.file), candidate: path.join(roots.candidate, site.file) };
  await Promise.all([
    writeFile(pairedFiles.reference,
      "module tb;\ncheck: assert property (@(posedge clk) " + nested +
      "\nother: assert property (@(posedge clk) " + nonconsecutive + "\nendmodule\n"),
    writeFile(pairedFiles.candidate,
      "module tb;\ncheck: assert property (@(posedge clk) " + nestedSwapped +
      "\nother: assert property (@(posedge clk) " + nonconsecutiveRange + "\nendmodule\n"),
  ]);
  const map = await mapRegressionSourceLines(pairedFiles, operation());
  assert.equal(map(2, "tb.check"), 2);
  assert.equal(map(3, "tb.other"), 3);
});

test("regression compares named property definitions and preserves local match assignments", async t => {
  const { mapRegressionSourceLines, readAssertionSourcePair } = require("../dist/regression-source-changes");
  const { summarizeVerificationRegression } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-property-definition-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const definitions = [
    ["logic [7:0]", "saved", "(req && !busy, saved = data) |=> saved == expected"],
    ["logic [7:0]", "stored", "(!busy && req, stored = data) |-> ##1 stored == expected"],
    ["logic [7:0]", "stored", "(!busy && req, stored = alternate) |-> ##1 stored == expected"],
    ["logic [8:0]", "stored", "(!busy && req, stored = data) |-> ##1 stored == expected"],
  ];
  const names = ["reference", "rewrite", "newAssignment", "newWidth"];
  const pathFor = (name, file) => path.join(directory, name, file);
  const moduleHead = "module tb;\n";
  const call = "check: assert property (capture);\n";
  const site = { file: "direct.sv", line: 7 };
  for (const [index, name] of names.entries()) {
    const [type, local, body] = definitions[index];
    const definition = "property capture;\n" + type + " " + local + ";\n"
      + "@(posedge clk) " + body + ";\nendproperty\n";
    await mkdir(pathFor(name, ""));
    await Promise.all([
      writeFile(pathFor(name, "direct.sv"), moduleHead + "\n" + definition + call + "endmodule\n"),
      writeFile(pathFor(name, "tb.sv"), moduleHead + '\x60include "capture.svh"\n' + call + "endmodule\n"),
      writeFile(pathFor(name, "capture.svh"), definition),
      writeFile(pathFor(name, "sources.f"), "tb.sv\n"),
      writeFile(pathFor(name, "sim.log"), '"tb.sv", 3: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    const roots = { reference: pathFor("reference", ""), candidate: pathFor(name, "") };
    const pair = await readAssertionSourcePair(roots, { path: "tb.check", reference: site, candidate: site }, operation());
    const map = await mapRegressionSourceLines({
      reference: pathFor("reference", site.file), candidate: pathFor(name, site.file),
    }, operation());
    if (index < 2) {
      assert.equal(pair.fingerprint, undefined, name);
      assert.equal(map(site.line, "tb.check"), site.line, name);
    } else {
      assert.ok(pair.fingerprint, name);
      assert.equal(map(site.line, "tb.check").fingerprint, pair.fingerprint, name);
    }
  }
  const runs = names.map(name => ({ name, seed: name, sourceRoot: name,
    events: name + "/sim.log", traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" }));
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 1, 1]);
});

test("regression binds positional, named and default SVA actuals and tracks nested declarations", async t => {
  const { mapRegressionSourceLines } = require("../dist/regression-source-changes");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-formals-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = { reference: path.join(directory, "reference.sv"), candidate: path.join(directory, "candidate.sv") };
  const source = (a, b, range, actuals, type = "logic") => [
    "module tb;",
    "sequence respond(" + type + " " + a + ", logic " + b + " = grant);",
    "  " + a + " ##" + range + " " + b + ";",
    "endsequence",
    "property complete(logic first, logic second = grant);",
    "  @(posedge clk) req |-> respond(first, second);",
    "endproperty",
    "direct: assert property (@(posedge clk) respond(" + actuals + "));",
    "nested: assert property (complete(req, grant));",
    "endmodule",
  ].join("\n");
  await writeFile(paths.reference, source("start", "finish", "1", "req, grant"));
  for (const [candidate, changedDirect, changedNested] of [
    [source("arm", "end_ok", "[1:1]", ".end_ok(grant), .arm(req)"), false, false],
    [source("arm", "end_ok", "1", "req"), false, false],
    [source("arm", "end_ok", "1", ".end_ok(), .arm(req)"), false, false],
    [source("arm", "end_ok", "1", ".end_ok(alternate), .arm(req)"), true, false],
    [source("arm", "end_ok", "2", "req, grant"), true, true],
    [source("arm", "end_ok", "1", "req, grant", "bit"), true, true],
  ]) {
    await writeFile(paths.candidate, candidate);
    const map = await mapRegressionSourceLines(paths, operation());
    const direct = map(8, "tb.direct");
    const nested = map(9, "tb.nested");
    assert.equal(typeof direct === "object", changedDirect, candidate);
    assert.equal(typeof nested === "object", changedNested, candidate);
  }
});

test("regression resolves package SVA definitions and lexical imports across compiled files", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-packages-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePackage = (name, delay) => [
    "package " + name + ";",
    "  sequence delayed(logic ready);",
    "    ##" + delay + " ready;",
    "  endsequence",
    "  property response(logic req, logic ready);",
    "    req |-> delayed(ready);",
    "  endproperty",
    "endpackage\n",
  ].join("\n");
  const variants = [
    ["reference", "", "common::response", "1"],
    ["explicit", "import common::response;", "response", "[1:1]"],
    ["wildcard", "import common::*;", "response", "1"],
    ["bodyEdit", "", "common::response", "2"],
    ["otherImport", "import alternate::response;", "response", "1"],
    ["otherQualified", "", "alternate::response", "1"],
  ];
  const runs = [];
  for (const [name, imports, reference, delay] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "common.sv"), sourcePackage("common", delay)),
      writeFile(path.join(root, "alternate.sv"), sourcePackage("alternate", "1")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", imports, "check: assert property (@(posedge clk) " + reference + "(req, ready));", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "common.sv\nalternate.sv\ntb.sv\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 3: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1]);
  const members = await Promise.all(groups.map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "explicit", "wildcard"], ["otherImport", "otherQualified"], ["bodyEdit"]]);
});

test("regression resolves only the compilation-unit imports visible at an SVA call", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-unit-imports-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const header = "import\n  check_pkg::ready;\n";
  const direct = "module tb;\ncheck: assert property (@(posedge clk) check_pkg::ready(request));\nendmodule\n";
  const unqualified = direct.replace("check_pkg::", "");
  const packages = "package check_pkg;\nproperty ready(logic input_value);\ninput_value;\nendproperty\nendpackage\n";
  const variants = [
    ["reference", direct, "", "pkg.sv\ntb.sv\n"],
    ["earlier", unqualified, header, "pkg.sv\nimport.sv\ntb.sv\n"],
    ["sameFile", header + unqualified, "", "pkg.sv\ntb.sv\n"],
    ["late", unqualified, header, "pkg.sv\ntb.sv\nimport.sv\n"],
    ["separate", unqualified, header, "pkg.sv\n-C imports.f\ntb.sv\n"],
    ["otherScope", unqualified, "interface shadow;\n" + header + "endinterface\n", "pkg.sv\nimport.sv\ntb.sv\n"],
  ];
  const runs = [];
  for (const [name, source, imports, list] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    const line = source.split("\n").findIndex(text => text.startsWith("check:")) + 1;
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), source),
      writeFile(path.join(root, "pkg.sv"), packages),
      writeFile(path.join(root, "import.sv"), imports),
      writeFile(path.join(root, "imports.f"), "import.sv\n"),
      writeFile(path.join(root, "sources.f"), list),
      writeFile(path.join(root, "sim.log"), '"tb.sv", ' + line + ": tb.check: started at 3ns failed at 3ns\n"),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log", sourceCompiler: "vcs",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f", referenceSourceCompiler: "vcs" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  const members = await Promise.all(groups.map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "earlier", "sameFile", "late"], ["separate", "otherScope"]]);
});

test("regression follows SVA package re-exports to the selected original declaration", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-exports-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packageSource = (name, delay) =>
    "package " + name + ";\nproperty response(logic req, logic ready);\nreq |-> ##" + delay + " ready;\nendproperty\nendpackage\n";
  const variants = [
    ["reference", "origin", "", "", 1],
    ["specific", "bridge", "import origin::response;\nexport origin::response;", "", 1],
    ["selectedWildcard", "bridge", "import origin::*;\nexport origin::response;", "", 1],
    ["usedWildcard", "bridge", "import origin::*;\nexport origin::*;\nproperty anchor(logic req, logic ready);\nresponse(req, ready);\nendproperty", "", 1],
    ["throughFacade", "facade", "import origin::response;\nexport *::*;", "import bridge::response;\nexport bridge::response;", 1],
    ["switched", "bridge", "import alternate::response;\nexport alternate::response;", "", 1],
    ["changedBody", "bridge", "import origin::response;\nexport origin::response;", "", 2],
    ["unusedWildcard", "bridge", "import origin::*;\nexport origin::*;", "", 1],
    ["privateImport", "bridge", "import origin::response;", "", 1],
  ];
  const runs = [];
  for (const [name, qualifier, bridge, facade, delay] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "origin.sv"), packageSource("origin", delay)),
      writeFile(path.join(root, "alternate.sv"), packageSource("alternate", 1)),
      writeFile(path.join(root, "bridges.sv"), "package bridge;\n" + bridge + "\nendpackage\npackage facade;\n" + facade + "\nendpackage\n"),
      writeFile(path.join(root, "tb.sv"), "module tb;\ncheck: assert property (@(posedge clk) " + qualifier + "::response(req, ready));\nendmodule\n"),
      writeFile(path.join(root, "sources.f"), "origin.sv\nalternate.sv\nbridges.sv\ntb.sv\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 2: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log", sourceCompiler: "vcs",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f", referenceSourceCompiler: "vcs" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  const members = await Promise.all(groups.map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members[0], ["reference", "specific", "selectedWildcard", "usedWildcard", "throughFacade"]);
  assert.deepEqual(members[1], ["unusedWildcard", "privateImport"]);
  assert.deepEqual(members.slice(2).flat().sort(), ["changedBody", "switched"]);
});

test("regression distinguishes SVA target instances and follows cross-file definition edits", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-instances-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "left", "1", "child left();"],
    ["rewrite", "left", "[1:1]", "child left();"],
    ["absolute", "$root.tb.left", "1", "child left();"],
    ["otherInstance", "right", "1", "child left();"],
    ["nested", "branch.left", "1", "child left();"],
    ["definitionEdit", "left", "2", "child left();"],
    ["parameterEdit", "left", "1", "child #(.LIMIT(2)) left();"],
  ];
  const runs = [];
  for (const [name, hierarchy, delay, left] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "child.sv"), [
        "module child #(parameter LIMIT = 1);",
        "property response(logic req, logic ready);",
        "req |-> ##" + delay + " ready;",
        "endproperty",
        "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", left, "child right();", "wrapper branch();",
        "check: assert property (@(posedge clk) " + hierarchy + ".response(req, ready));",
        "endmodule", "module wrapper;", "child left();", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "child.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 5: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 1, 1, 1, 1]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(row => row.run), ["reference", "rewrite", "absolute"]);
});

test("regression preserves instance-array and named generate indices in SVA calls", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-indexed-hierarchy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "cells[-1]", "1", 2],
    ["absolute", "$root.tb.cells[-1]", "[1:1]", 2],
    ["otherCell", "cells[0]", "1", 2],
    ["lane", "lanes[0].cell", "1", 2],
    ["absoluteLane", "$root.tb.lanes[0].cell", "[1:1]", 2],
    ["otherLane", "lanes[1].cell", "1", 2],
    ["changedBody", "lanes[0].cell", "2", 2],
    ["changedLoop", "lanes[0].cell", "1", 3],
  ];
  const runs = [];
  for (const [name, hierarchy, delay, limit] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "leaf.sv"), "module leaf;\nproperty response(logic req, logic ready);\n" +
        "req |-> ##" + delay + " ready;\nendproperty\nendmodule\n"),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "leaf cells[0:-1]();", "for (genvar lane=0; lane<" + limit + "; lane++) begin : lanes",
        "  leaf cell();", "end", "check: assert property (@(posedge clk) " + hierarchy + ".response(req, ready));", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "leaf.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 6: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 2, 1, 1, 1, 1]);
  const members = await Promise.all(groups.slice(0, 2).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, 2, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "absolute"], ["lane", "absoluteLane"]]);
});

test("regression resolves multidimensional SVA paths and evaluates instance-specific generate ranges", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-parameter-hierarchy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "wrap.lanes[0].unit", "1", "2", 1],
    ["equivalent", "$root.tb.wrap.lanes[0].unit", "[1:1]", "2", 1],
    ["otherGeneratedIndex", "wrap.lanes[1].unit", "1", "2", 1],
    ["newOverride", "wrap.lanes[0].unit", "1", "3", 1],
    ["matrix", "cells[0][-1]", "1", "2", 1],
    ["absoluteMatrix", "$root.tb.cells[0][-1]", "[1:1]", "2", 1],
    ["otherMatrixIndex", "cells[-1][0]", "1", "2", 1],
    ["defaultBaseline", "wrap.lanes[0].unit", "1", "", 1],
    ["defaultEdit", "wrap.lanes[0].unit", "1", "", 2],
  ];
  const runs = [];
  for (const [name, hierarchy, delay, override, count] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "leaf.sv"), [
        "module leaf;", "property response(logic req, logic ready);",
        "req |-> ##" + delay + " ready;", "endproperty", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "leaf cells[0:-1][0:-1]();",
        override ? "wrapper #(.COUNT(" + override + ")) wrap();" : "wrapper wrap();",
        "check: assert property (@(posedge clk) " + hierarchy + ".response(req, ready));",
        "endmodule", "module wrapper #(parameter int COUNT = " + count + ");",
        "localparam int LAST = COUNT - 1;", "for (genvar i=0; i<=LAST; i++) begin : lanes",
        "  leaf unit();", "end", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "leaf.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 4: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    const reference = name.startsWith("default") ? "defaultBaseline" : "reference";
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log", referenceSourceRoot: reference,
      traceFilelist: name + "/sources.f", referenceTraceFilelist: reference + "/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1, 1, 1, 1]);
  const members = await Promise.all(groups.slice(0, 2).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "equivalent", "defaultBaseline"], ["matrix", "absoluteMatrix"]]);
});

test("regression compares recorded top and instance SVA overrides in one source checkout", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-cli-overrides-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "tb.sv"), [
    "module tb #(parameter int COUNT = 2);",
    "wrapper #(.COUNT(COUNT)) wrap();",
    "check: assert property (@(posedge clk) wrap.lanes[0].unit.response(req, ready));",
    "endmodule",
    "module wrapper #(parameter int COUNT = 1);",
    "localparam int LAST = COUNT - 1;",
    "for (genvar i=0; i<=LAST; i++) begin : lanes",
    "  leaf unit();", "end", "endmodule",
    "module leaf;",
    "property response(logic req, logic ready);",
    "req |-> ##1 ready;", "endproperty", "endmodule\n",
  ].join("\n"));
  await writeFile(path.join(directory, "sim.log"), '"tb.sv", 3: tb.check: started at 3ns failed at 5ns\n');
  const variants = [
    ["reference", ""],
    ["sameTop", "-pvalue+tb.COUNT=2"],
    ["sameChild", "-pvalue+tb.wrap.COUNT=2"],
    ["lastWins", "-pvalue+tb.wrap.COUNT=3\n-pvalue+tb.wrap.COUNT=2"],
    ["changedChild", "-pvalue+tb.wrap.COUNT=3"],
    ["changedTop", "-GCOUNT=3"],
  ];
  const runs = [];
  for (const [name, options] of variants) {
    await writeFile(path.join(directory, name + ".f"), "tb.sv\n-top tb\n" + options + "\n");
    runs.push({ name, seed: name, sourceRoot: ".", events: "sim.log", traceFilelist: name + ".f",
      referenceTraceFilelist: "reference.f", sourceCompiler: name === "changedTop" ? "verilator" : "vcs",
      referenceSourceCompiler: "vcs" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: ".", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [4, 2]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 4, operation())).map(row => row.run), ["reference", "sameTop", "sameChild", "lastWins"]);
});

test("regression groups equivalent generate progressions and preserves stride and direction", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-generate-step-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "0", "i < N * 2", "i += 2", 2],
    ["rewrite", "0", "i <= N * 2 - 2", "i = i + (4 / 2)", 2],
    ["otherIndex", "0", "i < N * 2", "i += 2", 4],
    ["otherStride", "0", "i < N * 2", "i += 4", 0],
    ["descending", "N * 2 - 2", "i >= 0", "i -= 2", 2],
    ["wrongIndex", "0", "i < N * 2", "i += 2", 1],
  ];
  const runs = [];
  for (const [name, first, condition, step, index] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), [
        "module tb #(parameter int N = 3);",
        "for (genvar i = " + first + "; " + condition + "; " + step + ") begin : lanes",
        "  leaf unit();", "end",
        "check: assert property (@(posedge clk) lanes[" + index + "].unit.response(req, ready));",
        "endmodule", "module leaf;", "property response(logic req, logic ready);",
        "req |-> ##1 ready;", "endproperty", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "tb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 5: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 1, 1, 1, 1]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 2, operation())).map(row => row.run), ["reference", "rewrite"]);
});

test("regression resolves upward SVA names from each diagnostic instance", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-upward-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "stage.response", "1"],
    ["equivalent", "stage.response", "[1:1]"],
    ["absolute", "$root.tb.right.response", "1"],
    ["editedAncestor", "stage.response", "2"],
  ];
  const runs = [];
  for (const [name, call, delay] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "stage left();", "stage right();", "endmodule",
        "module stage;", "property response(logic req, logic ready);", "req |-> ##" + delay + " ready;",
        "endproperty", "observer mon();", "endmodule", "module observer;",
        "check: assert property (@(posedge clk) " + call + "(req, ready));", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "tb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), ["right", "left"].map(instance =>
        '"tb.sv", 12: tb.' + instance + ".mon.check: started at 3ns failed at 5ns\n").join("")),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1, 1, 1]);
  const members = await Promise.all(groups.map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members.slice(0, 2), [["reference", "equivalent", "absolute"], ["reference", "equivalent"]]);
  assert.deepEqual(members.slice(2).flat().sort(), ["absolute", "editedAncestor", "editedAncestor"]);
});

test("regression compares bound assertion instances and detects changed port connections", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-bind-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "bind stage observer mon(clk, req, ready);", "stage.response", "1"],
    ["explicit", "bind tb.left observer mon(clk, req, ready);\nbind tb.right observer mon(clk, req, ready);", "stage.response", "[1:1]"],
    ["changedPort", "bind stage observer mon(clk, req, alternate);", "stage.response", "1"],
    ["changedParent", "bind stage observer mon(clk, req, ready);", "stage.response", "2"],
    ["rightTarget", "bind stage observer mon(clk, req, ready);", "$root.tb.right.response", "1"],
  ];
  const runs = [];
  for (const [name, bind, call, delay] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "stage left();", "stage right();", "endmodule",
        "module stage;", "property response(logic req, logic ready);", "req |-> ##" + delay + " ready;",
        "endproperty", "endmodule", "module observer(input bit clk, req, ready);",
        "check: assert property (@(posedge clk) " + call + "(req, ready));", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "bindings.sv"), bind + "\n"),
      writeFile(path.join(root, "sources.f"), "tb.sv\nbindings.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), ["right", "left"].map(instance =>
        '"tb.sv", 11: tb.' + instance + ".mon.check: started at 3ns failed at 5ns\n").join("")),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1, 1, 1, 1, 1]);
  const members = await Promise.all(groups.slice(0, 2).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "explicit", "rightTarget"], ["reference", "explicit"]]);
});

test("regression attributes interface assertions to the instances selected by a bind target list", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-interface-bind-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "bind stage observer mon(clk, req, ready);", ["left", "right"]],
    ["list", "bind stage : tb.right,\n  tb.left observer mon(clk, req, ready);", ["left", "right"]],
    ["onlyLeft", "bind stage : tb.left observer mon(clk, req, ready);", ["left"]],
    ["changedPort", "bind stage : tb.left, tb.right observer mon(clk, req, other);", ["left", "right"]],
  ];
  const runs = [];
  for (const [name, binding, instances] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), "module tb;\nstage left();\nstage right();\nendmodule\nmodule stage;\nendmodule\n"),
      writeFile(path.join(root, "observer.sv"), [
        "interface observer(input bit clk, req, ready);",
        "check: assert property (@(posedge clk) req |-> ##1 ready);",
        "endinterface\n",
      ].join("\n")),
      writeFile(path.join(root, "binding.sv"), binding + "\n"),
      writeFile(path.join(root, "sources.f"), "tb.sv\nobserver.sv\nbinding.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), instances.map(instance =>
        '"observer.sv", 2: tb.' + instance + ".mon.check: started at 3ns failed at 5ns\n").join("")),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1, 1]);
  const members = await Promise.all(groups.slice(0, 2).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "list", "onlyLeft"], ["reference", "list"]]);
});

test("regression compares bound checker assertions using their effective clocks", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-checker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "default clocking cb @(posedge clk);", "", "ready"],
    ["explicit", "", "@(posedge clk) ", "ready"],
    ["namedDefault", "clocking cb @(posedge clk);\nendclocking\ndefault clocking cb;", "", "ready"],
    ["changedEdge", "default clocking cb @(negedge clk);", "", "ready"],
    ["changedConnection", "default clocking cb @(posedge clk);", "", "alternate"],
  ];
  const runs = [];
  for (const [name, clock, event, connection] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    const observer = [
      "checker observer(clk, req, ready);", clock,
      ...(clock.startsWith("default clocking cb @") ? ["endclocking"] : []),
      "check: assert property (" + event + "req |-> ##1 ready);", "endchecker\n",
    ].join("\n");
    const line = observer.split("\n").findIndex(text => text.startsWith("check:")) + 1;
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), "module tb;\nstage dut();\nendmodule\nmodule stage;\nendmodule\n"),
      writeFile(path.join(root, "observer.sv"), observer),
      writeFile(path.join(root, "binding.sv"), "bind stage observer mon(clk, req, " + connection + ");\n"),
      writeFile(path.join(root, "sources.f"), "tb.sv\nobserver.sv\nbinding.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), "[5] %Error: observer.sv:" + line + ": Assertion failed in tb.dut.mon.check: 'assert' failed.\n"),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log", scale: "1ns",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 1, 1]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(row => row.run), ["reference", "explicit", "namedDefault"]);
});

test("regression applies default disable conditions and respects explicit assertion and property guards", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-default-disable-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "default disable iff (!rst_n || holdoff);", "req |-> ##1 ready"],
    ["explicit", "", "disable iff (holdoff || !rst_n) req |-> ##[1:1] ready"],
    ["override", "default disable iff rst_n;", "disable iff (holdoff || !rst_n) req |-> ##1 ready"],
    ["removed", "", "req |-> ##1 ready"],
    ["changed", "default disable iff !rst_n;", "req |-> ##1 ready"],
    ["namedA", "default disable iff !rst_n;", "response"],
    ["namedB", "default disable iff rst_n;", "response"],
  ];
  const runs = [];
  for (const [name, disable, body] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", disable, "property response;",
        "disable iff (!rst_n || holdoff) req |-> ##1 ready;", "endproperty",
        "check: assert property (@(posedge clk) " + body + ");", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "tb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 6: tb.check: started at 3ns failed at 5ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 2, 1, 1]);
  const members = await Promise.all(groups.slice(0, 2).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "explicit", "override"], ["namedA", "namedB"]]);
});

test("regression uses the explicit disable guard of a directly called package or instance property", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-cross-scope-disable-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "checks::response", "!rst_n", true, "!rst_n"],
    ["packageExplicit", "checks::response", "!rst_n || holdoff", true, "!rst_n"],
    ["packageDefault", "checks::response", "!rst_n", false, "!rst_n"],
    ["instanceA", "dut.response", "!rst_n", true, "!rst_n"],
    ["instanceB", "dut.response", "!rst_n || holdoff", true, "!rst_n"],
    ["callerA", "dut.response", "!rst_n", false, "!rst_n || holdoff"],
    ["callerB", "dut.response", "!rst_n || holdoff", false, "!rst_n || holdoff"],
    ["calleeDefault", "dut.response", "!rst_n", false, "holdoff"],
  ];
  const runs = [];
  for (const [name, call, callerGuard, explicit, calleeGuard] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    const declaration = [
      "property response(logic req, logic ready, logic rst_n, logic holdoff);",
      (explicit ? "disable iff (!rst_n || holdoff) " : "") + "req |-> ##1 ready;",
      "endproperty",
    ].join("\n");
    await Promise.all([
      writeFile(path.join(root, "checks.sv"), "package checks;\n" + declaration + "\nendpackage\n"),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "stage dut();", "default disable iff (" + callerGuard + ");",
        "check: assert property (@(posedge clk) " + call + "(req, ready, rst_n, holdoff));",
        "endmodule", "module stage;", "default disable iff (" + calleeGuard + ");",
        declaration, "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "checks.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 4: tb.check: started at 11ns failed at 13ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 2, 2, 1, 1]);
  const members = await Promise.all(groups.slice(0, 3).map(async group => {
    const index = await indexVerificationRegressionGroup(file, group.key, operation());
    return (await index.page(0, 2, operation())).map(row => row.run);
  }));
  assert.deepEqual(members, [["reference", "packageExplicit"], ["instanceA", "instanceB"], ["callerA", "calleeDefault"]]);
});

test("regression follows explicit disable guards through chains of named property aliases", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-nested-sva-disable-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "!rst_n", "checks::leaf(req, ready, rst_n, holdoff)", "disable iff (!rst_n || holdoff) "],
    ["changedDefault", "!rst_n || holdoff", "checks::leaf(req, ready, rst_n, holdoff)", "disable iff (!rst_n || holdoff) "],
    ["parenthesized", "!rst_n", "(checks::leaf(req, ready, rst_n, holdoff))", "disable iff (!rst_n || holdoff) "],
    ["noLeafGuard", "!rst_n", "checks::leaf(req, ready, rst_n, holdoff)", ""],
    ["noLeafGuardChangedDefault", "!rst_n || holdoff", "checks::leaf(req, ready, rst_n, holdoff)", ""],
  ];
  const runs = [];
  for (const [name, guard, call, leafGuard] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "checks.sv"), [
        "package checks;", "property leaf(logic req, logic ready, logic rst_n, logic holdoff);",
        leafGuard + "req |-> ##1 ready;", "endproperty", "endpackage\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "default disable iff (" + guard + ");", "property response;", call + ";", "endproperty",
        "check: assert property (@(posedge clk) response);", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "checks.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 6: tb.check: started at 11ns failed at 13ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 1, 1]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(row => row.run), ["reference", "changedDefault", "parenthesized"]);
});

test("regression resolves module-local checker declarations by lexical scope and runtime instance", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-module-local-checker-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "posedge", "", "ready"],
    ["explicit", "posedge", "@(posedge clk) ", "ready"],
    ["changedEdge", "negedge", "", "ready"],
    ["changedPort", "posedge", "", "alternate"],
  ];
  const runs = [];
  for (const [name, edge, explicit, port] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "tb.sv"), [
        "module tb;", "stage dut();", "unrelated other();", "endmodule",
        "module stage;", "checker observer(clk, req, ready);",
        "default clocking cb @(" + edge + " clk);", "endclocking",
        "check: assert property (" + explicit + "req |-> ##1 ready);",
        "endchecker", "observer mon(clk, req, " + port + ");", "endmodule",
        "module unrelated;", "checker observer(clk, req, ready);",
        "check: assert property (@(negedge clk) req |-> ##4 ready);",
        "endchecker", "observer mon(clk, req, ready);", "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "tb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 9: tb.dut.mon.check: started at 3ns failed at 5ns\n' +
        '"tb.sv", 15: tb.other.mon.check: started at 4ns failed at 12ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [4, 2, 1, 1]);
  assert.equal(groups[0].label, "tb.other.mon.check");
  const index = await indexVerificationRegressionGroup(file, groups[1].key, operation());
  assert.deepEqual((await index.page(0, 2, operation())).map(row => row.run), ["reference", "explicit"]);
});

test("regression compares functions called by default and explicit assertion disables", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-guard-function-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", "", "!rst_n || masked", true],
    ["spacing", "", "!rst_n  ||  masked", true],
    ["explicit", "", "!rst_n || masked", false],
    ["changedReturn", "", "!rst_n", true],
    ["sideEffect", "calls++;", "!rst_n || masked", true],
  ];
  const runs = [];
  for (const [name, action, result, usesDefault] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "gates.sv"), [
        "package gates;", "int calls;", "function automatic bit stop_assertion(input bit rst_n, masked);",
        action, "return " + result + ";", "endfunction", "endpackage\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;",
        usesDefault ? "default disable iff gates::stop_assertion(rst_n, masked);" : "",
        "check: assert property (@(posedge clk) " +
          (usesDefault ? "" : "disable iff (gates::stop_assertion(rst_n, masked)) ") +
          "req |-> ##1 ready);",
        "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "gates.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 3: tb.check: started at 11ns failed at 13ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [3, 1, 1]);
  const index = await indexVerificationRegressionGroup(manifest, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 3, operation())).map(row => row.run), ["reference", "spacing", "explicit"]);
});

test("regression resolves legacy and packed functions without indexing class methods", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-function-scope-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const legacy = "function automatic bit stop_assertion;\ninput bit rst_n, masked;";
  const packed = "function automatic bit [1:0] stop_assertion(input bit rst_n, masked);";
  const unrelatedMethod = [
    "class alternative;", "function bit stop_assertion(input bit rst_n, masked);",
    "return !rst_n;", "endfunction", "endclass",
  ].join("\n");
  const variants = [
    ["reference", legacy, "!rst_n || masked", ""],
    ["classMethod", legacy, "!rst_n  ||  masked", unrelatedMethod],
    ["legacyChanged", legacy, "!rst_n", ""],
    ["packed", packed, "{1'b0, !rst_n || masked}", ""],
    ["packedChanged", packed, "{1'b0, !rst_n}", ""],
  ];
  const runs = [];
  for (const [name, header, result, before] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    await Promise.all([
      writeFile(path.join(root, "gates.sv"), [
        "package gates;", before, header, "return " + result + ";", "endfunction", "endpackage\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;",
        "check: assert property (@(posedge clk) disable iff (gates::stop_assertion(rst_n, masked)) req |-> ##1 ready);",
        "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "gates.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 2: tb.check: started at 11ns failed at 13ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(manifest, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 1, 1, 1]);
  const index = await indexVerificationRegressionGroup(manifest, groups[0].key, operation());
  assert.deepEqual((await index.page(0, 2, operation())).map(row => row.run), ["reference", "classMethod"]);
});

test("regression follows package constants through assertion guard functions", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-sva-guard-constant-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const variants = [
    ["reference", 1, 1, 7, false, ""],
    ["qualified", 1, 1, 7, true, ""],
    ["unused", 1, 1, 8, false, ""],
    ["changedFirst", 0, 1, 7, false, ""],
    ["changedSecond", 1, 0, 7, false, ""],
    ["shadowPort", 1, 1, 7, false, "port"],
    ["shadowPortChanged", 0, 1, 7, false, "port"],
    ["shadowLocal", 1, 1, 7, false, "local"],
    ["shadowLocalChanged", 0, 1, 7, false, "local"],
    ["branch", 1, 1, 7, false, "branch"],
    ["branchQualified", 1, 1, 7, true, "branch"],
    ["branchChanged", 0, 1, 7, false, "branch"],
    ["block", 1, 1, 7, false, "block"],
    ["blockChanged", 0, 1, 7, false, "block"],
    ["sibling", 1, 1, 7, false, "sibling"],
    ["siblingChanged", 0, 1, 7, false, "sibling"],
    ["loop", 1, 1, 7, false, "loop"],
    ["loopQualified", 1, 1, 7, true, "loop"],
    ["loopChanged", 0, 1, 7, false, "loop"],
    ["loopShadow", 1, 1, 7, false, "loopShadow"],
    ["loopShadowChanged", 0, 1, 7, false, "loopShadow"],
    ["afterLoop", 1, 1, 7, false, "afterLoop"],
    ["afterLoopChanged", 0, 1, 7, false, "afterLoop"],
    ["caseSelect", 1, 1, 7, false, "caseSelect"],
    ["caseQualified", 1, 1, 7, true, "caseSelect"],
    ["caseChanged", 0, 1, 7, false, "caseSelect"],
    ["caseLabel", 1, 1, 7, false, "caseLabel"],
    ["caseLabelChanged", 0, 1, 7, false, "caseLabel"],
    ["caseInside", 1, 1, 7, false, "caseInside"],
    ["caseInsideChanged", 0, 1, 7, false, "caseInside"],
    ["caseShadow", 1, 1, 7, false, "caseShadow"],
    ["caseShadowChanged", 0, 1, 7, false, "caseShadow"],
    ["typed", 1, 1, 7, false, "typed", [2, 2]],
    ["typedQualified", 1, 1, 7, true, "typed", [2, 2]],
    ["typedValue", 1, 1, 7, false, "typed", [2, 0]],
    ["typedWidth", 1, 1, 7, false, "typed", [1, 2]],
    ["enumValue", 1, 1, 7, false, "enumValue", "MASK_OFF = 1, MASK_ON = 2"],
    ["enumImplicit", 1, 1, 7, false, "enumValue", "MASK_OFF = 1, MASK_ON"],
    ["enumUnused", 1, 1, 7, false, "enumValue", "MASK_OFF = 3, MASK_ON = 2"],
    ["enumChanged", 1, 1, 7, false, "enumValue", "MASK_OFF = 1, MASK_ON = 0"],
    ["enumSymbolic", 1, 1, 7, false, "enumDirect", "MASK_OFF = BASE, MASK_ON"],
    ["enumQualified", 1, 1, 7, true, "enumDirect", "MASK_OFF = BASE, MASK_ON"],
    ["enumSymbolicChanged", 0, 1, 7, false, "enumDirect", "MASK_OFF = BASE, MASK_ON"],
    ["rangedCount", 1, 1, 7, false, "enumValue", "MASK[2] = 1", "MASK1"],
    ["rangedExpanded", 1, 1, 7, false, "enumValue", "MASK0 = 1, MASK1 = 2", "MASK1"],
    ["rangedAscending", 1, 1, 7, false, "enumValue", "MASK[0:1] = 1", "MASK1"],
    ["rangedDescending", 1, 1, 7, false, "enumValue", "MASK[3:2] = 1", "MASK2"],
    ["rangedChanged", 1, 1, 7, false, "enumValue", "MASK[3:2] = 0", "MASK2"],
    ["rangedFollowing", 1, 1, 7, false, "enumValue", "MASK[7:7] = 1, AFTER", "AFTER"],
    ["rangedSymbolic", 1, 1, 7, false, "enumValue", "MASK[2] = BASE", "MASK1"],
    ["rangedSymbolicChanged", 0, 1, 7, false, "enumValue", "MASK[2] = BASE", "MASK1"],
    ["struct", 1, 1, 0, false, "struct", { pattern: "enable: 1, unused: 0" }],
    ["structUnused", 1, 1, 0, false, "struct", { pattern: "enable: 1, unused: 1" }],
    ["structQualified", 1, 1, 0, true, "struct", { pattern: "unused: 0, enable: 1", alias: true }],
    ["structDefault", 1, 1, 0, false, "struct", { pattern: "default: 1, unused: 0" }],
    ["structPositional", 1, 1, 0, false, "struct", { pattern: "1, 0" }],
    ["structChanged", 1, 1, 0, false, "struct", { pattern: "enable: 0, unused: 0" }],
    ["structPositionalChanged", 1, 1, 0, false, "struct", { pattern: "0, 1" }],
    ["structTypeChanged", 1, 1, 0, false, "struct", { pattern: "enable: 1, unused: 0", type: "logic" }],
    ["nested", 1, 1, 0, false, "nested", { pattern: "control: '{enable: 1, unused: 0}, spare: 0" }],
    ["nestedQualified", 1, 1, 0, true, "nested", { pattern: "spare: 1, control: '{unused: 1, enable: 1}" }],
    ["nestedPositional", 1, 1, 0, false, "nested", { pattern: "'{1, 0}, 0" }],
    ["nestedDefault", 1, 1, 0, false, "nested", { pattern: "control: '{default: 1, unused: 0}, default: 0" }],
    ["nestedChanged", 1, 1, 0, false, "nested", { pattern: "control: '{enable: 0, unused: 0}, spare: 0" }],
    ["inlineNested", 1, 1, 0, false, "nested", { inline: true, pattern: "control: '{enable: 1, unused: 0}, spare: 0" }],
    ["inlineQualified", 1, 1, 0, true, "nested", { inline: true, pattern: "spare: 1, control: '{unused: 1, enable: 1}" }],
    ["inlineChanged", 1, 1, 0, false, "nested", { inline: true, pattern: "'{0, 0}, 0" }],
    ["directStruct", 1, 1, 0, false, "nested", { direct: true, pattern: "control: '{enable: 1, unused: 0}, spare: 0" }],
    ["directParameter", 1, 1, 0, true, "nested", { direct: true, parameter: true, pattern: "spare: 1, control: '{unused: 1, enable: 1}" }],
    ["directRepeated", 1, 1, 0, false, "nested", { direct: true, pattern: "control: '{2{1}}, spare: 0" }],
    ["directChanged", 1, 1, 0, false, "nested", { direct: true, pattern: "control: '{2{0}}, spare: 0" }],
    ["symbolicRepeat", 1, 1, 0, false, "nested", { direct: true, symbolic: true, pattern: "control: '{COUNT{1}}, spare: 0" }],
    ["symbolicRepeatQualified", 1, 1, 0, false, "nested", { direct: true, symbolic: true, pattern: "control: '{options::COUNT{1}}, spare: 0" }],
    ["symbolicRepeatChanged", 1, 1, 0, false, "nested", { direct: true, symbolic: true, pattern: "control: '{COUNT{0}}, spare: 0" }],
    ["packedUnion", 1, 1, 0, false, "nested", { direct: true, union: true, pattern: "control: 1'b1, spare: 0" }],
    ["packedUnionChanged", 1, 1, 0, false, "nested", { direct: true, union: true, pattern: "control: 1'b0, spare: 0" }],
    ["unionX", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, type: "logic", pattern: "control: 1'bx, spare: 0" }],
    ["unionHexX", 1, 1, 0, true, "unionUnknown", { direct: true, union: true, type: "logic", pattern: "control: 1'hx, spare: 0" }],
    ["unionZ", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, type: "logic", pattern: "control: 1'bz, spare: 0" }],
    ["unionBitX", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, pattern: "control: 1'bx, spare: 0" }],
    ["unionBitZ", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, pattern: "control: 1'bz, spare: 0" }],
    ["unionBitZero", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, pattern: "control: 1'b0, spare: 0" }],
    ["unionWidth", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, type: "logic", range: "WIDTH-1:0", pattern: "control: 2'bx0, spare: 0" }],
    ["unionWidthLiteral", 2, 1, 0, true, "unionUnknown", { direct: true, union: true, type: "logic", range: "1:0", pattern: "control: 2'bx0, spare: 0" }],
    ["unionWidthChanged", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, type: "logic", range: "options::WIDTH-1:0", pattern: "control: 2'bx0, spare: 0" }],
    ["unionWidthZero", 1, 1, 0, false, "unionUnknown", { direct: true, union: true, type: "logic", range: "0:0", pattern: "control: 1'b0, spare: 0" }],
    ["unionSymbol", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: ["localparam logic [1:0] INIT = 2'bx0;"], pattern: "control: INIT, spare: 0" }],
    ["unionSymbolChain", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [3:0] FIRST = 4'b10x0;", "localparam logic [1:0] INIT = FIRST;",
    ], pattern: "control: options::INIT, spare: 0" }],
    ["unionSymbolChanged", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: ["localparam logic [1:0] INIT = 2'b00;"], pattern: "control: INIT, spare: 0" }],
    ["unionSignedSymbol", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: ["localparam logic signed INIT = 1'bx;"], pattern: "control: INIT, spare: 0" }],
    ["unionSignedExpanded", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", pattern: "control: 2'bxx, spare: 0" }],
    ["unionCast", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "typedef logic [1:0] init_t;", "localparam logic [1:0] INIT = 2'bx0;",
    ], pattern: "control: options::init_t'(INIT), spare: 0" }],
    ["unionNarrowCast", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [1:0] INIT = 2'bx0;",
    ], pattern: "control: 1'(INIT), spare: 0" }],
    ["unionSignCast", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "typedef logic init_t;", "localparam logic [1:0] INIT = 2'b0x;",
    ], pattern: "control: signed'(init_t'(INIT)), spare: 0" }],
    ["unionConcat", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic HEAD = 1'bx;",
    ], pattern: "control: {options::HEAD, 1'b0}, spare: 0" }],
    ["unionConcatZeroRepeat", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic HEAD = 1'bx;",
    ], pattern: "control: {{0{1'b1}}, {HEAD}, 1'b0}, spare: 0" }],
    ["unionConcatChanged", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic HEAD = 1'b0;",
    ], pattern: "control: {HEAD, 1'b0}, spare: 0" }],
    ["unionReplicate", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic HEAD = 1'bx;", "localparam int COUNT = WIDTH;",
    ], pattern: "control: {COUNT{HEAD}}, spare: 0" }],
    ["unionSelect", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [5:2] SOURCE = 4'b0x00;", "localparam int LOW = 3;",
    ], pattern: "control: options::SOURCE[LOW +: WIDTH], spare: 0" }],
    ["unionSelectAscending", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [2:5] SOURCE = 4'b0x00;",
    ], pattern: "control: SOURCE[3:4], spare: 0" }],
    ["unionSelectOutside", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam bit [5:2] SOURCE = 4'b0000;",
    ], pattern: "control: SOURCE[6:5], spare: 0" }],
    ["unionSelectChanged", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [5:2] SOURCE = 4'b0000;",
    ], pattern: "control: {SOURCE[4], 1'b0}, spare: 0" }],
    ["unionMultiSelect", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "typedef logic [3:1][1:0] matrix_t;", "localparam matrix_t SOURCE = 6'b00x000;", "localparam int OUTER = 2;",
    ], pattern: "control: options::SOURCE[OUTER][0 +: WIDTH], spare: 0" }],
    ["unionMultiAscending", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [1:3][0:1] SOURCE = 6'b00x000;",
    ], pattern: "control: SOURCE[2][0:1], spare: 0" }],
    ["unionMultiOuterSlice", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [3:1][0:0] SOURCE = 3'b0x0;",
    ], pattern: "control: SOURCE[2:1], spare: 0" }],
    ["unionMultiOutside", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [3:1][1:0] SOURCE = 6'b000000;",
    ], pattern: "control: {SOURCE[4][1], 1'b0}, spare: 0" }],
    ["unionMultiInnerOutside", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [3:1][1:0] SOURCE = 6'b000000;",
    ], pattern: "control: SOURCE[2][2:1], spare: 0" }],
    ["unionMultiChanged", 2, 1, 0, false, "unionUnknown", { direct: true, union: true, range: "WIDTH-1:0", constants: [
      "localparam logic [3:1][1:0] SOURCE = 6'b000000;",
    ], pattern: "control: SOURCE[2], spare: 0" }],
    ["wholeStruct", 1, 1, 0, false, "wholeStruct", { direct: true, pattern: "control: '{enable: 1'b1, unused: 1'b0}, spare: 1'b0" }],
    ["wholeStructQualified", 1, 1, 0, true, "wholeStruct", { direct: true, pattern: "'{1'b1, 1'b0}, 1'b0" }],
    ["wholeStructDefault", 1, 1, 0, false, "wholeStruct", { direct: true, pattern: "default: 0, control: '{default: 0, enable: 1}" }],
    ["wholeStructSpareChanged", 1, 1, 0, false, "wholeStruct", { direct: true, pattern: "'{1'b1, 1'b0}, 1'b1" }],
    ["wholeStructTagChanged", 1, 1, 0, false, "wholeStruct", { direct: true, pattern: "'{1'b1, 1'b1}, 1'b0" }],
    ["wholeStructCopy", 1, 1, 0, false, "wholeStruct", { copy: true, pattern: "'{1'b1, 1'b0}, 1'b0" }],
    ["wholeStructCopyChanged", 1, 1, 0, false, "wholeStruct", { copy: true, pattern: "'{1'b1, 1'b0}, 1'b1" }],
    ["wholeUnion", 2, 1, 0, false, "wholeUnion", { direct: true, union: true, range: "1:0", spare: "logic", pattern: "control: 2'bx0, spare: 1'b0" }],
    ["wholeUnionPositional", 2, 1, 0, true, "wholeUnion", { direct: true, union: true, range: "1:0", spare: "logic", pattern: "2'bx0, 1'b0" }],
    ["wholeUnionSymbol", 2, 1, 0, false, "wholeUnion", { direct: true, union: true, range: "1:0", spare: "logic", constants: [
      "localparam logic [1:0] SOURCE = 2'bx0;",
    ], pattern: "control: SOURCE, spare: 1'b0" }],
    ["wholeUnionChanged", 2, 1, 0, false, "wholeUnion", { direct: true, union: true, range: "1:0", spare: "logic", pattern: "control: 2'b00, spare: 1'b0" }],
    ["wholeUnionTwoState", 2, 1, 0, false, "wholeUnion", { direct: true, union: true, type: "bit", range: "1:0", spare: "logic", pattern: "control: 2'bx0, spare: 1'b0" }],
    ["wholeUnionTwoStateZero", 2, 1, 0, false, "wholeUnion", { direct: true, union: true, type: "bit", range: "1:0", spare: "logic", pattern: "control: 2'b00, spare: 1'b0" }],
    ["layoutFields", 2, 1, 0, false, "layout", { initializer: "'{high:3'bxx0, spare:1'b0}" }],
    ["layoutLiteral", 2, 1, 0, true, "layout", { initializer: "4'bxx00" }],
    ["layoutSigned", 2, 1, 0, false, "layout", { initializer: "SOURCE", signed: true }],
    ["layoutCast", 2, 1, 0, false, "layout", { initializer: "cfg_t'((SOURCE))", signed: true }],
    ["layoutTypeDefault", 2, 1, 0, false, "layout", { initializer: "'{high_t:3'bxx0, default:'0}" }],
    ["layoutCrossPackageDefault", 2, 1, 0, true, "layout", {
      initializer: "'{high_t:3'bxx0, default:'0}", externalType: true,
    }],
    ["layoutBuiltinDefault", 2, 1, 0, false, "layout", { initializer: "'{high:3'bxx0, logic:'0, default:'1}" }],
    ["layoutUnsigned", 2, 1, 0, false, "layout", { initializer: "SOURCE" }],
    ["projectionNamed", 2, 1, 0, false, "projection", { initializer: "'{high:3'bxx0, spare:'0}" }],
    ["projectionLiteral", 2, 1, 0, true, "projection", { initializer: "4'bxx01" }],
    ["projectionSigned", 2, 1, 0, false, "projection", { initializer: "SOURCE", signed: true }],
    ["projectionCast", 2, 1, 0, true, "projection", { initializer: "cfg_t'((SOURCE))", signed: true }],
    ["projectionChanged", 2, 1, 0, false, "projection", { initializer: "SOURCE" }],
    ["projectionOpaque", 2, 1, 0, false, "projection", { initializer: "4'b1100 & {MASK, 3'b000}" }],
    ["projectionOpaqueChanged", 2, 0, 0, false, "projection", { initializer: "4'b1100 & {MASK, 3'b000}" }],
    ["selectionFixed", 2, 1, 0, false, "selection", { initializer: "4'bxx00", select: "2:1" }],
    ["selectionPlus", 2, 1, 0, true, "selection", { initializer: "4'bxx11", select: "options::INDEX+:2" }],
    ["selectionMinus", 2, 1, 0, false, "selection", { initializer: "4'bxx01", select: "2-:2" }],
    ["selectionChanged", 2, 0, 0, false, "selection", { initializer: "4'bxx00", select: "INDEX+:2" }],
    ["selectionShadow", 2, 1, 0, false, "selection", { initializer: "4'bxx00", select: "INDEX+:2", localIndex: true }],
    ["selectionShadowChanged", 2, 1, 0, false, "selection", { initializer: "4'bxx10", select: "INDEX+:2", localIndex: true }],
    ["childPattern", 1, 1, 0, false, "wholeChild", { direct: true, pattern: "control: '{1, 0}, spare: 0" }],
    ["childPacked", 1, 1, 0, true, "wholeChild", { direct: true, packed: "3'b101" }],
    ["childChanged", 1, 1, 0, false, "wholeChild", { direct: true, packed: "3'b111" }],
    ["childMixedUnknown", 1, 1, 0, false, "wholeChild", { direct: true, packed: "3'bx00", spare: "logic" }],
    ["childMixedZero", 1, 1, 0, false, "wholeChild", { direct: true, packed: "3'b000", spare: "logic" }],
    ["childAllBitUnknown", 1, 1, 0, false, "wholeChild", { direct: true, packed: "3'bx00" }],
    ["bitContextEqualX", 2, 1, 0, false, "bitContextEqual", { initializer: "3'bx00", bitContext: true }],
    ["bitContextEqualQualified", 2, 1, 0, true, "bitContextEqual", { initializer: "3'bx01", bitContext: true }],
    ["bitContextEqualZ", 2, 1, 0, false, "bitContextEqual", { initializer: "3'bz00", bitContext: true }],
    ["bitContextEqualZero", 2, 1, 0, false, "bitContextEqual", { initializer: "3'b000", bitContext: true }],
    ["bitContextUnknownX", 2, 1, 0, false, "bitContextUnknown", { initializer: "3'bx00", bitContext: true }],
    ["bitContextUnknownZero", 2, 1, 0, false, "bitContextUnknown", { initializer: "3'b000", bitContext: true }],
    ["bitContextSelectX", 2, 1, 0, false, "bitContextSelect", { initializer: "3'bx00", bitContext: true }],
    ["bitContextSelectZero", 2, 1, 0, false, "bitContextSelect", { initializer: "3'b000", bitContext: true }],
    ["taggedAlpha", 2, 1, 0, false, "tagged", { tagged: "tagged alpha 2'b10" }],
    ["taggedQualified", 2, 1, 0, true, "tagged", { tagged: "tagged alpha 2'h2" }],
    ["taggedPayload", 2, 1, 0, false, "tagged", { tagged: "tagged alpha 2'b11" }],
    ["taggedBeta", 2, 1, 0, false, "tagged", { tagged: "tagged beta 1'b1" }],
    ["taggedVoid", 2, 1, 0, false, "tagged", { tagged: "tagged none" }],
  ];
  const runs = [];
  for (const [name, base, mask, unused, qualified, shadow, typeLayout, enumMember = "MASK_ON"] of variants) {
    const root = path.join(directory, name);
    await mkdir(root);
    const packagePrefix = qualified ? "options::" : "";
    const maskExpression = qualified ? "gates::USE_HOLDOFF" : "USE_HOLDOFF";
    const typed = Array.isArray(typeLayout) ? typeLayout : undefined;
    const members = typeof typeLayout === "string" ? typeLayout : undefined;
    const structure = typeLayout && !typed && !members ? typeLayout : undefined;
    const port = shadow === "port" ? "USE_HOLDOFF" : "holdoff";
    const branch = [
      "if (identity(" + maskExpression + ")) begin",
      "  return !rst_n || holdoff;",
      "end", "return !rst_n;",
    ];
    const localBlock = [
      "begin : local_scope", "  bit USE_HOLDOFF = 1;",
      "  holdoff = holdoff && identity(USE_HOLDOFF);", "end : local_scope",
    ];
    const shadowLoop = "for (int USE_HOLDOFF = 1, i = 0; USE_HOLDOFF != 0 && i == 0; USE_HOLDOFF--, i++)";
    const body = {
      local: ["localparam bit USE_HOLDOFF = 1;", "return !rst_n || USE_HOLDOFF && holdoff;"],
      port: ["return !rst_n || USE_HOLDOFF;"],
      branch,
      block: [...localBlock, "return !rst_n || holdoff;"],
      sibling: [...localBlock, "begin : package_scope", ...branch, "end : package_scope"],
      loop: ["for (int i = 0; i < " + maskExpression + "; i++) begin", "return !rst_n || holdoff;", "end", "return !rst_n;"],
      loopShadow: [shadowLoop, "return !rst_n || (identity(USE_HOLDOFF) && holdoff);", "return !rst_n;"],
      afterLoop: [
        shadowLoop, "if (rst_n) holdoff = holdoff && identity(USE_HOLDOFF);",
        "else holdoff = 0;", "return !rst_n || (identity(USE_HOLDOFF) && holdoff);",
      ],
      caseSelect: [
        "case (identity(" + maskExpression + "))", "1: return !rst_n || holdoff;",
        "default: return !rst_n;", "endcase",
      ],
      caseLabel: [
        "priority casez (1'b1)", "1'b0, rst_n ? identity(USE_HOLDOFF) : 1'b0: return !rst_n || holdoff;",
        "default: return !rst_n;", "endcase",
      ],
      caseInside: [
        "case (1'b1) inside", "[1'b0:USE_HOLDOFF]: return !rst_n || holdoff;",
        "default return !rst_n;", "endcase",
      ],
      caseShadow: [
        "casex (rst_n)", "1: begin : branch_scope", "bit USE_HOLDOFF = 1;",
        "return !rst_n || (identity(USE_HOLDOFF) && holdoff);", "end",
        "default: return !rst_n;", "endcase",
      ],
      typed: ["return !rst_n || (USE_HOLDOFF == 2 && holdoff);"],
      struct: ["return !rst_n || (" + packagePrefix + "CFG.enable && holdoff);"],
      nested: ["return !rst_n || (" + packagePrefix + "CFG.control.enable && holdoff);"],
      unionUnknown: ["return !rst_n || ($isunknown(" + packagePrefix + "CFG.control.enable) && holdoff);"],
      wholeStruct: ["return !rst_n || ((" + packagePrefix + "CFG === 3'b100) && holdoff);"],
      wholeUnion: ["return !rst_n || ((" + packagePrefix + "CFG === 3'bx00) && holdoff);"],
      layout: ["return !rst_n || ((" + packagePrefix + "CFG === 4'bxx00) && holdoff);"],
      projection: ["return !rst_n || ((" + packagePrefix + "CFG.high === 3'bxx0) && holdoff);"],
      selection: [
        ...(structure?.localIndex ? ["int INDEX = 0;"] : []),
        "return !rst_n || ((" + packagePrefix + "CFG.high[" + structure?.select + "] === 2'bxx) && holdoff);",
      ],
      wholeChild: ["return !rst_n || ((" + packagePrefix + "CFG.control === 2'b10) && holdoff);"],
      bitContextEqual: ["return !rst_n || ((" + packagePrefix + "CFG.high === 2'bx0) && holdoff);"],
      bitContextUnknown: ["return !rst_n || ($isunknown((" + packagePrefix + "CFG.high)) && holdoff);"],
      bitContextSelect: ["return !rst_n || ($isunknown(" + packagePrefix + "CFG.high[1]) && holdoff);"],
      tagged: [
        "if (" + packagePrefix + "CFG matches tagged alpha .payload) return !rst_n || ((payload === 2'b10) && holdoff);",
        "return !rst_n;",
      ],
      enumValue: ["return !rst_n || (USE_HOLDOFF == 2 && holdoff);"],
      enumDirect: ["return !rst_n || (" + (qualified ? "gates::" : "") + "MASK_ON == 2 && holdoff);"],
    }[shadow] ?? ["return !rst_n || " + maskExpression + " && holdoff;"];
    const structureDeclarations = [];
    const layoutDeclarations = structure?.externalType ? [
      "package layout_types;",
      "typedef struct packed { logic [2:0] high; logic spare; } cfg_t;",
      "endpackage",
    ] : [];
    if (structure?.tagged) {
      structureDeclarations.push(
        "typedef union tagged packed { logic [1:0] alpha; logic beta; void none; } cfg_t;",
        "const cfg_t CFG = " + structure.tagged + ";",
      );
    } else if (structure?.initializer) {
      const signed = structure.signed ? "signed " : "";
      const cfgType = structure.externalType ? "layout_types::cfg_t" : "cfg_t";
      structureDeclarations.push(
        "typedef logic [0:2] high_t;",
        ...(!structure.externalType ? [structure.bitContext
          ? "typedef struct packed { bit [1:0] high; logic spare; } cfg_t;"
          : "typedef struct packed { logic [2:0] high; logic spare; } cfg_t;"] : []),
        "typedef struct packed " + signed + "{ logic [1:0] lead; logic last; } source_t;",
        "localparam source_t SOURCE = '{2'bx0, 1'b0};",
        "localparam int INDEX = " + mask + ";",
        "localparam " + cfgType + " CFG = " + structure.initializer + ";",
      );
    } else if (structure) {
      structureDeclarations.push("typedef " + (structure.type ?? "bit") + " field_t;");
      if (structure.symbolic) structureDeclarations.push("localparam int STEP = 1;", "localparam int COUNT = STEP + 1;");
      const kind = structure.union ? "union" : "struct";
      const flatType = structure.range
        ? kind + " packed { " + (structure.type ?? "logic") + " [" + structure.range + "] enable; bit [" + structure.range + "] unused; }"
        : kind + " packed { field_t enable; bit unused; }";
      if (structure.range) structureDeclarations.push("localparam int WIDTH = " + base + ";");
      structureDeclarations.push(...(structure.constants ?? []));
      const inlineType = "struct packed { " + flatType + " control; " + (structure.spare ?? "bit") + " spare; }";
      const initializer = " CFG = " + (structure.packed ?? "'{" + structure.pattern + "}") + ";";
      if (structure.direct) {
        const keyword = structure.parameter ? "parameter" : "localparam";
        structureDeclarations.push(keyword + " " + inlineType + initializer);
      } else {
        if (structure.inline) structureDeclarations.push("typedef " + inlineType + " config_t;");
        else if (shadow === "nested" || shadow === "wholeStruct") {
          structureDeclarations.push("typedef " + flatType + " control_t;",
            "typedef struct packed { control_t control; bit spare; } config_t;");
        } else structureDeclarations.push("typedef " + flatType + " config_t;");
        if (structure.alias) structureDeclarations.push("typedef config_t alias_t;");
        if (structure.copy) {
          structureDeclarations.push("localparam config_t BASE_CFG = '{" + structure.pattern + "};",
            "localparam config_t CFG = options::BASE_CFG;");
        } else structureDeclarations.push("localparam " + (structure.alias ? "alias_t" : "config_t") + initializer);
      }
    }
    await Promise.all([
      writeFile(path.join(root, "options.sv"), [
        ...layoutDeclarations,
        "package options;", "parameter bit BASE = " + base + ", MASK = " + mask + ";",
        "localparam int UNUSED = " + unused + ";",
        ...(typed ? ["localparam int WIDTH = " + typed[0] + ";", "typedef bit [WIDTH-1:0] mask_t;"] : []),
        ...structureDeclarations,
        "endpackage\n",
      ].join("\n")),
      writeFile(path.join(root, "gates.sv"), [
        "package gates;", "import options::*;",
        ...(members ? [
          "typedef enum bit [1:0] { " + members + " } guard_t;",
          "localparam guard_t USE_HOLDOFF = " + enumMember + ";",
        ] : typed ? [
          "typedef " + packagePrefix + "mask_t guard_t;",
          "localparam guard_t USE_HOLDOFF = " + typed[1] + ";",
        ] : ["localparam bit USE_HOLDOFF = " + packagePrefix + "BASE & " + packagePrefix + "MASK;"]),
        "function automatic bit identity(input bit value);", "return value;", "endfunction",
        "function automatic bit stop_assertion(input bit rst_n, " + port + ");",
        ...body,
        "endfunction", "endpackage\n",
      ].join("\n")),
      writeFile(path.join(root, "tb.sv"), [
        "module tb;",
        "check: assert property (@(posedge clk) disable iff (gates::stop_assertion(rst_n, holdoff)) req |-> ##1 ready);",
        "endmodule\n",
      ].join("\n")),
      writeFile(path.join(root, "sources.f"), "options.sv\ngates.sv\ntb.sv\n-top tb\n"),
      writeFile(path.join(root, "sim.log"), '"tb.sv", 2: tb.check: started at 11ns failed at 13ns\n'),
    ]);
    runs.push({ name, seed: name, sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(manifest, operation());
  const memberships = await Promise.all(groups.map(async group => {
    const index = await indexVerificationRegressionGroup(manifest, group.key, operation());
    return (await index.page(0, group.failureCount, operation())).map(row => row.run);
  }));
  assert.deepEqual(memberships.map(runs => runs.join(",")).sort(), [
    "afterLoop", "afterLoopChanged",
    "bitContextEqualX,bitContextEqualQualified", "bitContextEqualZ", "bitContextEqualZero",
    "bitContextSelectX,bitContextSelectZero", "bitContextUnknownX,bitContextUnknownZero",
    "block,blockChanged", "branch,branchQualified", "branchChanged",
    "caseChanged", "caseInside", "caseInsideChanged", "caseLabel", "caseLabelChanged",
    "caseSelect,caseQualified", "caseShadow,caseShadowChanged",
    "changedFirst", "changedSecond", "childChanged", "childMixedUnknown", "childMixedZero,childAllBitUnknown",
    "childPattern,childPacked", "enumChanged", "enumSymbolic,enumQualified", "enumSymbolicChanged",
    "enumValue,enumImplicit,enumUnused,rangedCount,rangedExpanded,rangedAscending,rangedDescending,rangedFollowing",
    "layoutFields,layoutLiteral,layoutSigned,layoutCast,layoutTypeDefault,layoutCrossPackageDefault,layoutBuiltinDefault", "layoutUnsigned",
    "loop,loopQualified", "loopChanged", "loopShadow,loopShadowChanged",
    "projectionChanged", "projectionNamed,projectionLiteral,projectionSigned,projectionCast",
    "projectionOpaque", "projectionOpaqueChanged",
    "rangedChanged", "rangedSymbolic", "rangedSymbolicChanged",
    "reference,qualified,unused",
    "selectionChanged", "selectionFixed,selectionPlus,selectionMinus", "selectionShadow", "selectionShadowChanged",
    "shadowLocal,shadowLocalChanged", "shadowPort,shadowPortChanged",
    "sibling", "siblingChanged",
    "struct,structUnused,structQualified,structDefault,structPositional,nested,nestedQualified,nestedPositional,nestedDefault,inlineNested,inlineQualified,directStruct,directParameter,directRepeated,symbolicRepeat,symbolicRepeatQualified,packedUnion",
    "structChanged,structPositionalChanged,nestedChanged,inlineChanged,directChanged,symbolicRepeatChanged,packedUnionChanged", "structTypeChanged",
    "taggedAlpha,taggedQualified", "taggedBeta", "taggedPayload", "taggedVoid",
    "typed,typedQualified", "typedValue", "typedWidth",
    "unionBitX,unionBitZ,unionBitZero", "unionSignedSymbol,unionSignedExpanded,unionSignCast,unionReplicate",
    "unionSymbolChanged,unionNarrowCast,unionConcatChanged,unionSelectChanged,unionMultiChanged",
    "unionWidth,unionWidthLiteral,unionSymbol,unionSymbolChain,unionCast,unionConcat,unionConcatZeroRepeat,unionSelect,unionSelectAscending,unionSelectOutside,unionMultiSelect,unionMultiAscending,unionMultiOuterSlice,unionMultiOutside,unionMultiInnerOutside",
    "unionWidthChanged,unionWidthZero",
    "unionX,unionHexX", "unionZ",
    "wholeStruct,wholeStructQualified,wholeStructDefault,wholeStructCopy",
    "wholeStructSpareChanged,wholeStructCopyChanged", "wholeStructTagChanged",
    "wholeUnion,wholeUnionPositional,wholeUnionSymbol", "wholeUnionChanged", "wholeUnionTwoState", "wholeUnionTwoStateZero",
  ]);
  const verilatorManifest = path.join(directory, "verilator-regression.json");
  const verilatorRuns = runs.filter(run => run.name.startsWith("unionBit")).map(run => ({
    ...run, sourceCompiler: "verilator", referenceSourceCompiler: "verilator",
    referenceTraceFilelist: "unionBitX/sources.f",
  }));
  await writeFile(verilatorManifest, JSON.stringify({ version: 1, referenceSourceRoot: "unionBitX", runs: verilatorRuns }));
  const verilator = await summarizeVerificationRegression(verilatorManifest, operation());
  assert.deepEqual(verilator.groups.map(group => group.failureCount), [1, 1, 1]);
  const multiSelectRuns = runs.filter(run =>
    ["unionMultiSelect", "unionMultiInnerOutside", "unionMultiChanged"].includes(run.name)).map(run => ({
    ...run, sourceCompiler: "verilator", referenceSourceCompiler: "verilator",
    referenceTraceFilelist: "unionMultiSelect/sources.f",
  }));
  await writeFile(verilatorManifest, JSON.stringify({ version: 1, referenceSourceRoot: "unionMultiSelect", runs: multiSelectRuns }));
  const multiSelect = await summarizeVerificationRegression(verilatorManifest, operation());
  assert.deepEqual(multiSelect.groups.map(group => group.failureCount), [2, 1]);
  const multiSelectIndex = await indexVerificationRegressionGroup(verilatorManifest, multiSelect.groups[0].key, operation());
  assert.deepEqual((await multiSelectIndex.page(0, 2, operation())).map(row => row.run),
    ["unionMultiInnerOutside", "unionMultiChanged"]);
});

test("regression keeps logical assertion diagnostics and restores physical source locations", async t => {
  const { summarizeVerificationRegression, indexVerificationRegressionGroup } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-regression-logical-line-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const names = ["reference", "shifted", "changed"];
  const runs = [];
  for (const [index, name] of names.entries()) {
    const root = path.join(directory, name);
    await mkdir(root);
    await writeFile(path.join(root, "tb.sv"), "module tb;\n`include \"checks.svh\"\nendmodule\n");
    await writeFile(path.join(root, "checks.svh"), "\n".repeat(index) +
      '`line 410 "generated/spec.sv" 0\n' +
      "check: assert property (ready) else $display(`__FILE__, " + (index === 2 ? "99" : "`__LINE__") + ");\n");
    await writeFile(path.join(root, "sources.f"), "tb.sv\n");
    await writeFile(path.join(root, "sim.log"), '"generated/spec.sv", 410: tb.check: started at 3ns failed at 3ns\n');
    runs.push({ name, seed: String(index + 1), sourceRoot: name, events: name + "/sim.log",
      traceFilelist: name + "/sources.f", referenceTraceFilelist: "reference/sources.f" });
  }
  const file = path.join(directory, "regression.json");
  await writeFile(file, JSON.stringify({ version: 1, referenceSourceRoot: "reference", runs }));
  const { groups } = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(groups.map(group => group.failureCount), [2, 1]);
  const index = await indexVerificationRegressionGroup(file, groups[0].key, operation());
  const page = await index.page(0, 2, operation());
  assert.deepEqual(page.map(row => row.event.source), Array(2).fill({ file: "generated/spec.sv", line: 410 }));
  assert.deepEqual(page.map(row => row.physicalSource), names.slice(0, 2).map((name, i) => ({
    file: path.join(directory, name, "checks.svh"), line: i + 2,
  })));

  for (const [index, name] of names.entries()) {
    const root = path.join(directory, name);
    await writeFile(path.join(root, "checks.svh"), [
      "`define CHECK(EXPR) check: assert property (EXPR);",
      ...Array(index).fill(""),
      '`line 410 "generated/spec view.sv" 0',
      "`CHECK(",
      index === 2 ? "  other)" : "  ready)",
      "",
    ].join("\n"));
    const vcs = '"generated/spec view.sv", 410: tb.check: started at 3ns failed at 3ns\n';
    const verilator = "[3] %Error: spec view.sv:411: Assertion failed in tb.check\n";
    await writeFile(path.join(root, "sim.log"), index === 1 ? verilator : vcs);
  }
  const multiline = await summarizeVerificationRegression(file, operation());
  assert.deepEqual(multiline.groups.map(group => group.failureCount), [2, 1]);
  const grouped = await indexVerificationRegressionGroup(file, multiline.groups[0].key, operation());
  const records = await grouped.page(0, 2, operation());
  assert.deepEqual(records.map(row => [row.event.source.line, row.physicalSource.line]), [[410, 3], [411, 5]]);
});

test("regression remaps archived compiler paths for both failure groups and RTL evidence", async t => {
  const { pathToFileURL } = require("node:url");
  const { correlateRegressionChanges } = require("../dist/regression-source-changes");
  const { readRegressionManifest, resolveRegressionSource } = require("../dist/verification-regression");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-relocated-regression-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runs = [];
  const recorded = [];
  for (const [index, side] of ["ref", "cand"].entries()) {
    const old = path.join(directory, side + "-old");
    const filename = path.join(old, "rtl", "tb.sv");
    const adjacent = path.join(directory, side + "-old-other", "rtl", "tb.sv");
    recorded.push(filename);
    const local = path.join(directory, side, "rtl");
    await mkdir(local, { recursive: true });
    await writeFile(path.join(local, "tb.sv"), `assign answer = ${index};\n`);
    const events = side + ".log";
    await writeFile(path.join(directory, events), [filename, adjacent].map((file) =>
      `Error: "${file}", 1: tb.check: at time 2 ns: DUT timeout\n`).join(""));
    runs.push({
      name: side, events, seed: "1", scale: "1ns", sourceRoot: side,
      sourcePathMappings: { [old]: "unused", [path.join(old, "rtl")]: path.join(side, "rtl") },
    });
  }
  const manifest = path.join(directory, "regression.json");
  await writeFile(manifest, JSON.stringify({ version: 1, runs, referenceSourcePathMappings: runs[0].sourcePathMappings }));
  const result = await triageVerificationRegression(manifest, operation());
  assert.deepEqual(result.groups.map(({ failures }) => failures.map(({ run }) => run)),
    [["ref", "cand"], ["ref"], ["cand"]]);
  assert.deepEqual(result.groups[0].failures.map(({ event }) => event.source.file), recorded);
  const { referenceSourcePathMappings, runs: parsed } = await readRegressionManifest(manifest, operation());
  const [left, right] = parsed;
  assert.equal(resolveRegressionSource(right, recorded[1], directory), path.join(right.sourceRoot, "rtl", "tb.sv"));
  assert.equal(resolveRegressionSource(right, path.join(directory, "cand-old-other", "rtl", "tb.sv"), directory),
    path.join(directory, "cand-old-other", "rtl", "tb.sv"));
  const sides = ["reference", "candidate"];
  const evidence = recorded.map((file, index) => ({
    side: sides[index], location: { uri: pathToFileURL(file).href, range: { start: { line: 0, character: 0 } } },
  }));
  const report = await correlateRegressionChanges({ reference: left.sourceRoot, candidate: right.sourceRoot },
    evidence, operation(), { reference: referenceSourcePathMappings, candidate: right.sourcePathMappings });
  assert.equal(report.outsideRoots, 0);
  assert.deepEqual(report.matches.map(row => row.file), ["rtl/tb.sv"]);
  assert.deepEqual(report.matches[0].evidence, evidence);
});

test("transaction conditions retain wide integers, physical time and Verdi list syntax", () => {
  const {
    compileTransactionCondition, readTransactionConditions, writeTransactionConditions,
  } = require("../dist/wave-transaction-conditions");
  const expression = 'has_attribute("wide") && ($beginTime == 5ns && wide == 64\'h20000000000001 || $label == "Side") && !has_tag("wide")';
  const condition = compileTransactionCondition(expression);
  const row = {
    start: ["integer", "5000"],
    transaction: ["text", "Packet 10049"],
    "attribute:wide": ["binary", (9007199254740993n).toString(2)],
    "presence:attribute:wide": ["tag", ""],
  };
  assert.equal(condition.matches(key => row[key], 1000n), true);
  assert.equal(condition.matches(key => row[key], 1000000n), false);
  assert.equal(condition.matches(key => key === "attribute:wide" ? null : row[key], 1000n), false);
  const bitwise = compileTransactionCondition(
    "(wide & 0x20000000000000) == 0x20000000000000 && ((wide ^ 1) | 2) == 0x20000000000002");
  assert.deepEqual(bitwise.keys, ["attribute:wide"]);
  assert.equal(bitwise.matches(key => row[key], 1000n), true);
  assert.equal(bitwise.matches(() => null, 1000n), false);
  assert.equal(bitwise.matches(() => ["binary", "10xz"], 1000n), false);
  const ticks = compileTransactionCondition("$endTime > $beginTime && $beginTime == 5ns");
  assert.equal(ticks.matches(key => key === "end" ? ["integer", "5001"] : row[key], 1000n), true);
  const duration = compileTransactionCondition("$endTime - $beginTime + 2ns == 3ns");
  const later = key => key === "end" ? ["integer", "6000"] : row[key];
  assert.equal(duration.matches(later, 1000n), true);
  assert.equal(duration.matches(key => row[key], 1000n), false);
  const arithmetic = compileTransactionCondition("wide + 7 / 3 - 11 % 4 == 0x20000000000000");
  assert.equal(arithmetic.matches(key => row[key], 1000n), true);
  const undefinedQuotient = compileTransactionCondition("wide / 0 != 0 || wide % 0 == 0");
  assert.equal(undefinedQuotient.matches(key => row[key], 1000n), false);
  const shifts = compileTransactionCondition(
    "(wide >> 53) == 1 && (wide << 10) == 64'h8000000000000400 && (wide << 11) == 64'h800 && (wide << 64) == 0");
  const wide = ["binary", (9007199254740993n).toString(2).padStart(64, "0")];
  assert.equal(shifts.matches(() => wide, 1000n), true);
  assert.equal(shifts.matches(() => ["binary", "x" + wide[1].slice(1)], 1000n), false);
  const logicalRight = compileTransactionCondition("(-8 >> 1) == 2147483644 && (1 >> 128'h10000000000000000) == 0");
  assert.equal(logicalRight.matches(() => null, 1000n), true);
  assert.equal(compileTransactionCondition("(4'h8 << 1) == 0").matches(() => null, 1000n), true);
  const reductions = compileTransactionCondition(
    "(&value) == 0 && (|value) == 1 && (^value) == 1 && (~&value) == 1 && (~|value) == 0 && (^~value) == 0");
  assert.equal(reductions.matches(() => ["binary", "0111"], 1000n), true);
  assert.equal(reductions.matches(() => ["binary", "111"], 1000n), false);
  const maskedUnknown = compileTransactionCondition("(&value) == 0 && (|value) == 1 && value == \"0x1z\"");
  assert.equal(maskedUnknown.matches(() => ["binary", "0x1z"], 1000n), true);
  assert.equal(compileTransactionCondition("(^value) != 0").matches(() => ["binary", "0x1z"], 1000n), false);
  assert.equal(compileTransactionCondition("~(&4'hf) == 0").matches(() => null, 1000n), true);
  const complement = compileTransactionCondition(
    "~wide == 64'hffff_ffff_ffff_fff8 && ~wide == -8 && (~wide & 4'hf) == 8");
  const seven = ["binary", "0".repeat(61) + "111"];
  assert.equal(complement.matches(() => seven, 1000n), true);
  assert.equal(complement.matches(() => ["binary", "00000111"], 1000n), false);
  assert.equal(complement.matches(() => ["binary", "0".repeat(61) + "x11"], 1000n), false);
  const sized = compileTransactionCondition("~4'h7 == 4'h8 && ~8'h7 == 8'hf8");
  assert.equal(sized.matches(() => null, 1000n), true);
  const recordedExpectation = compileTransactionCondition("has_error()");
  assert.deepEqual(recordedExpectation.keys, ["presence:tag:__have_expect_val"]);
  assert.equal(recordedExpectation.matches(() => ["tag", ""], 1000n), true);
  assert.equal(recordedExpectation.matches(() => null, 1000n), false);
  assert.throws(() => compileTransactionCondition("wide == 3 unexpected"), /Unexpected token/);
  assert.throws(() => compileTransactionCondition("wide == 3 &&"), /Expected/);
  assert.throws(() => compileTransactionCondition("$beginTime == 5ps; process.exit()"), /Unexpected text/);
  const vendor = '@verdi rc file Version 1.0\n[EV_EXPR_LIST]\nItem_0 = exp1 %24beginTime%3D%3D5ns%20%26%26%20%24label%3D%3D%22Packet%2010049%22\n';
  const saved = readTransactionConditions(vendor);
  assert.deepEqual(saved, [{ name: "exp1", expression: '$beginTime==5ns && $label=="Packet 10049"' }]);
  assert.equal(writeTransactionConditions(saved), vendor);
  saved.push({ name: "Second condition", expression });
  assert.deepEqual(readTransactionConditions(writeTransactionConditions(saved)), saved);
});

test("transaction relation search follows all visible edges to a shared endpoint", async t => {
  const { showTransactionRelations } = require("../dist/wave-transaction-relations");
  const directory = await mkdtemp(path.join(tmpdir(), "wave-relation-search-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "graph.fsdb");
  await writeFile(file, "");
  const relations = [
    { name: "parent-child", master: "0", slave: "1" },
    { name: "parent-child", master: "0", slave: "2" },
    { name: "parent-child", master: "1", slave: "3" },
    { name: "annotate-to", master: "2", slave: "3" },
    { name: "cross_link", master: "0", slave: "3" },
    { name: "side_link", master: "0", slave: "4" },
    { name: "parent-child", master: "4", slave: "5" },
    { name: "parent-child", master: "5", slave: "6" },
    { name: "parent-child", master: "6", slave: "7" },
    { name: "parent-child", master: "7", slave: "8" },
  ];
  let receive;
  const webview = {
    html: "",
    onDidReceiveMessage(handler) {
      receive = handler;
      return { dispose() {} };
    },
    postMessage: async () => true,
  };
  const code = { ViewColumn: { Beside: 2 },
    Uri: { file: filename => filename },
    workspace: { fs: { writeFile, readFile: uri => readFile(uri.fsPath) } },
    window: {
      createWebviewPanel: () => ({ webview, onDidDispose() {} }),
      showSaveDialog: async ({ defaultUri }) => defaultUri,
      showOpenDialog: async () => [{ fsPath: layoutFile }],
    } };
  let layoutFile = path.join(directory, "transaction-relations.json");
  let blocked = false;
  let notifyBlocked;
  const waiting = new Promise(resolve => { notifyBlocked = resolve; });
  const backend = () => ({
    dispose() { this.abortRequest?.(); },
    async request(method, { transactionQuery }) {
      assert.equal(method, "fsdbTransactions");
      const ids = new Set(transactionQuery.ids ?? [transactionQuery.id]);
      if (blocked && ids.has("8")) {
        await new Promise((_resolve, reject) => {
          this.abortRequest = () => reject(Error("Backend disposed"));
          notifyBlocked();
        });
      }
      const labels = ["Origin", "Branch A", "Branch B", "Endpoint", "Side", "First", "Second", "Third", "Fourth"];
      return { scale: "1ns", finalized: true, idBatchApplied: true,
        transactions: [...ids].map(id => ({ id, label: labels[Number(id)], stream: "test",
          category: "transaction", start: id, end: id,
          attributes: id === "3" ? [
            { name: "class_name", format: "text", value: "pkg::endpoint" },
            { name: "serial", format: "integer", value: "47" },
          ]
            : id === "2" ? [{ name: "class_name", format: "unavailable", value: "" }] : [] })),
        relations: relations.filter(edge => ids.has(edge.master) || ids.has(edge.slave)) };
    },
  });
  const selections = { event: () => ({ dispose() {} }), fire() {} };
  const jumps = [];
  const classes = [];
  await showTransactionRelations(code, file, "0", "1ns", backend, async (event, boundary) => {
    jumps.push([event.nativeTransaction.id, boundary]);
  },
    error => { throw error; }, selections, async (event, className) => {
      classes.push([event.nativeTransaction.id, className]);
    });
  await receive({ action: "expand", id: "1" });
  assert.match(webview.html, /data-transaction="3">\s*<div class="record-title"><span class="role">Child · parent-child/);
  await receive({ action: "find", query: "Annotation · annotate-to" });
  assert.match(webview.html, /1 matches/);
  await receive({ action: "finding", index: 0 });
  assert.match(webview.html, /data-transaction="3" aria-current="true">\s*<div class="record-title"><span class="role">Annotation · annotate-to/);
  assert.equal([...webview.html.matchAll(/data-transaction="3"/g)].length, 1);
  assert.match(webview.html, /Child · parent-child<\/span> Endpoint · #3 · Already shown/);
  assert.match(webview.html, /data-action="classDefinition" data-id="3"/);
  assert.doesNotMatch(webview.html, /data-action="classDefinition" data-id="2"/);
  await receive({ action: "classDefinition", id: "2" });
  await receive({ action: "classDefinition", id: "3" });
  assert.deepEqual(classes, [["3", "pkg::endpoint"]]);
  await receive({ action: "end", id: "3" });
  assert.deepEqual(jumps, [["3", "end"]]);
  assert.match(webview.html, /data-transaction="3" aria-current="true">\s*<div class="record-title"><span class="role">Annotation · annotate-to/);
  await receive({ action: "find", query: "cross_link" });
  assert.match(webview.html, /1 matches/);
  await receive({ action: "finding", index: 0 });
  assert.match(webview.html, /Other relations<\/summary>.*data-transaction="3" aria-current="true"/s);
  await receive({ action: "visibility", hiddenRelations: [], showOther: true,
    relationOrder: ["Slave · side-link", "Slave · cross-link"],
    columns: ["class_name", "serial"], columnOrder: ["serial", "class_name"] });
  const other = webview.html.split("<summary>Other relations</summary>")[1];
  assert.match(other, /Side · #4.*Endpoint · #3/s);
  assert.match(other, /data-transaction="3" aria-current="true".*<b>serial<\/b><code>47<\/code>.*<b>class_name<\/b><code>pkg::endpoint<\/code>/s);
  assert.match(webview.html, /1 matches/);
  await receive({ action: "saveDisplay", hiddenRelations: ["Annotation · annotate-to"],
    columns: ["serial", "class_name"], columnOrder: ["serial", "class_name"],
    columnRadices: [["serial", "Hex"]], showOther: true });
  assert.equal(webview.html.split("<summary>Other relations</summary>")[1], other);
  await receive({ action: "find", query: "Endpoint" });
  assert.match(webview.html, /1 matches/);
  await receive({ action: "visibility", hiddenRelations: ["Annotation · annotate-to"], columns: [], showOther: true });
  await receive({ action: "find", query: "annotate-to" });
  assert.match(webview.html, /No matches/);
  await receive({ action: "visibility", hiddenRelations: [], columns: [], showOther: false });
  await receive({ action: "expandLevels", levels: 2 });
  assert.doesNotMatch(webview.html, /data-transaction="4"/);
  await receive({ action: "visibility", hiddenRelations: [], columns: [], showOther: true });
  await receive({ action: "expandLevel" });
  assert.match(webview.html, /data-transaction="5"/);
  assert.doesNotMatch(webview.html, /data-transaction="6"/);
  await receive({ action: "collapse" });
  await receive({ action: "expandLevels", levels: 2 });
  assert.match(webview.html, /data-transaction="6"/);
  await showTransactionRelations(code, file, "0", "1ns", backend, async () => {},
    error => { throw error; }, selections);
  await receive({ action: "restoreDisplay" });
  const restored = webview.html.split("<summary>Other relations</summary>")[1];
  assert.match(restored, /Side · #4.*Endpoint · #3/s);
  assert.match(restored, /<b>serial<\/b><code>0x2f<\/code>.*<b>class_name<\/b><code>pkg::endpoint<\/code>/s);
  assert.match(webview.html, /value="Annotation · annotate-to" > /);
  await writeFile(path.join(directory, "transaction-relations.json"), '{"version":2}');
  const beforeInvalidRestore = webview.html;
  await assert.rejects(receive({ action: "restoreDisplay" }), /Invalid transaction relation display layout/);
  assert.equal(webview.html, beforeInvalidRestore);
  await receive({ action: "expandLevels", levels: 2 });
  blocked = true;
  const expanding = receive({ action: "expandLevels", levels: 2 });
  await waiting;
  await receive({ action: "cancelExpansion" });
  await expanding;
  assert.match(webview.html, /Expansion canceled/);
  assert.match(webview.html, /data-transaction="7"/);
  assert.doesNotMatch(webview.html, /data-transaction="8"/);
  blocked = false;
  await receive({ action: "expandLevel" });
  assert.doesNotMatch(webview.html, /Expansion canceled/);
  assert.match(webview.html, /data-transaction="8"/);
  await receive({ action: "duplicateTab" });
  assert.match(webview.html, /data-index="1" aria-pressed="true"/);
  assert.match(webview.html, /data-transaction="8"/);
  await receive({ action: "collapse" });
  assert.doesNotMatch(webview.html, /data-transaction="8"/);
  await receive({ action: "closeTab" });
  assert.match(webview.html, /data-index="0" aria-pressed="true"/);
  assert.match(webview.html, /data-action="closeTab" disabled/);
  assert.match(webview.html, /data-transaction="8"/);
  layoutFile = path.join(directory, "native.flt");
  await writeFile(layoutFile, "; columns\n-file graph.fsdb\n-name $stream -invisible\n-name $label -visible\n-name serial -id 257 -visible\n");
  await receive({ action: "restoreDisplay" });
  assert.match(webview.html, /<b>\$label<\/b><code>Endpoint<\/code>.*<b>serial<\/b><code>0x2f<\/code>/s);
  await receive({ action: "select", id: "3" });
  await receive({ action: "toggleQuickFilter" });
  await receive({ action: "applyQuickFilter", expression: "$label == $R.$label && serial == 47" });
  assert.match(webview.html, /data-transaction="0"/);
  assert.match(webview.html, /data-transaction="3"/);
  assert.doesNotMatch(webview.html, /data-transaction="4"/);
  await receive({ action: "clearQuickFilter" });
  assert.match(webview.html, /data-transaction="4"/);
  await receive({ action: "applyQuickFilter", expression: 'has_relation("cross_link_fr")' });
  assert.match(webview.html, /data-transaction="3"/);
  assert.doesNotMatch(webview.html, /data-transaction="4"/);
  await receive({ action: "applyQuickFilter", expression: 'has_relation("cross_link_to")' });
  assert.doesNotMatch(webview.html, /data-transaction="[34]"/);
  await receive({ action: "applyQuickFilter", expression: 'has_relation("side_link_fr")' });
  assert.match(webview.html, /data-transaction="4"/);
  assert.doesNotMatch(webview.html, /data-transaction="3"/);
  await receive({ action: "exportVerdiColumns", hiddenRelations: [], showOther: true,
    columns: ["serial", "$label"], columnOrder: ["serial", "$label"] });
  const output = await readFile(path.join(directory, "transaction-columns.flt"), "utf8");
  assert.match(output, /-name serial -id 257 -visible\n-name \$label -visible/);
  await writeFile(layoutFile, "-file graph.fsdb\n-name class_name -id 256 -visible -packIdx 1\n" +
    "-name serial -id 257 -visible -packIdx 1\n");
  await receive({ action: "restoreDisplay" });
  await receive({ action: "clearQuickFilter" });
  assert.match(webview.html, /<b>class_name \/ serial<\/b><code>pkg::endpoint \/ 0x2f<\/code>/);
});

test("native FSDB relation predicates report each endpoint even when only one stream is selected", {
  skip: !process.env.WAVE_TEST_VCS_TRANSACTION_MULTI_RELATION,
}, async t => {
  const { compileTransactionCondition } = require("../dist/wave-transaction-conditions");
  const reader = new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend"));
  t.after(() => reader.dispose());
  const file = path.resolve(process.env.WAVE_TEST_VCS_TRANSACTION_MULTI_RELATION, "ref/compare.fsdb");
  async function matches(expression, stream) {
    const condition = compileTransactionCondition(expression);
    const columns = new Map();
    for (const orderKey of condition.keys) {
      const data = await reader.request("fsdbTransactions", {
        path: file, limit: 1, transactionQuery: { stream, orderKey },
      });
      assert.deepEqual(data.transactions, []);
      assert.equal(data.truncated, false);
      columns.set(orderKey, new Map(data.orderKeys));
    }
    return [...columns.get(condition.keys[0]).keys()].filter(id =>
      condition.matches(key => columns.get(key).get(id), 1000000n));
  }
  assert.deepEqual(await matches('has_relation("parent-child_to") && has_attribute()', "$trans_root.tb.requests"),
    ["0", "8"]);
  assert.deepEqual(await matches('has_relation("parent-child_fr") && has_attribute("tag_key")', "$trans_root.tb.tags"),
    ["1", "5", "9", "13"]);
  assert.deepEqual(await matches('has_relation() && !has_attribute()', "$trans_root.tb.noise"), ["3", "11"]);
  assert.deepEqual(await matches('has_relation("unrelated") || has_tag()'), []);
});

test("transaction hierarchy rows reuse a leaf row across depths and keep children below their parents", () => {
  const { transactionHierarchyRows } = require("../dist/wave-transaction-display-rows");
  const records = [
    ["0", "1", "14", ""],
    ["1", "2", "6", "0"],
    ["2", "3", "5", "0,1"],
    ["3", "8", "12", "0"],
    ["4", "9", "10", "100"],
  ];
  const keys = (index, type) => records.map(record => [record[0], [type, record[index]]]);
  const starts = keys(1, "integer");
  const ends = keys(2, "integer");
  const parents = keys(3, "text");
  const hierarchy = transactionHierarchyRows(starts, ends, parents);
  assert.equal(hierarchy.rootCount, 2);
  assert.equal(hierarchy.verdiRowCount, 2);
  assert.deepEqual(hierarchy.rows.map(row => [...row]), [
    ["0"], ["4"], ["1"], ["2", "3"],
  ]);
  const separated = transactionHierarchyRows(starts, ends, parents, new Set(["4"]));
  assert.equal(separated.rootCount, 1);
  assert.equal(separated.verdiRowCount, 1);
  assert.deepEqual(separated.rows.map(row => [...row]), [
    ["0"], ["1"], ["2", "3"], ["4"],
  ]);
  parents[0][1][1] = "2";
  assert.throws(() => transactionHierarchyRows(starts, ends, parents), /cyclic parent transactions/);
});

test("Verdi row rules can address descendants in a single recorded chain", () => {
  const { transactionHierarchyRows } = require("../dist/wave-transaction-display-rows");
  const records = [
    ["0", "1", "24", ""],
    ["1", "1", "24", ""],
    ["2", "3", "22", "0"],
    ["3", "6", "20", "2"],
    ["4", "10", "17", "3"],
    ["5", "11", "11", ""],
  ];
  const keys = (index, type) => records.map(record => [record[0], [type, record[index]]]);
  const starts = keys(1, "integer");
  const ends = keys(2, "integer");
  const parents = keys(3, "text");
  const messageIds = new Set(["5"]);
  const hierarchy = transactionHierarchyRows(starts, ends, parents, messageIds);
  assert.equal(hierarchy.rootCount, 2);
  assert.equal(hierarchy.verdiRowCount, 6);
  assert.deepEqual(hierarchy.rows.map(row => [...row]), [["0"], ["1"], ["2"], ["3"], ["4"], ["5"]]);
  parents[4][1][1] = "2";
  assert.equal(transactionHierarchyRows(starts, ends, parents, messageIds).verdiRowCount, 2);
});

test("native FSDB parent keys return direct parents independently of the detail limit", {
  skip: !process.env.WAVE_TEST_VCS_TRANSACTION_PARENT_KEYS,
}, async t => {
  const reader = new Backend(process.env.WAVE_WORKBENCH_VERDI_BACKEND ??
    path.resolve(__dirname, "../bin/wave-backend"));
  t.after(() => reader.dispose());
  const file = path.resolve(process.env.WAVE_TEST_VCS_TRANSACTION_PARENT_KEYS);
  const details = await reader.request("fsdbTransactions", { path: file, limit: 100 });
  assert.equal(details.truncated, false);
  const expected = new Map(details.transactions.map(({ id }) => [id, new Set()]));
  for (const { name, master, slave } of details.relations)
    if (name === "parent-child") expected.get(slave).add(master);
  assert([...expected.values()].some(parents => parents.size), "The fixture must include a parent-child edge");
  const keys = await reader.request("fsdbTransactions", {
    path: file, limit: 1, transactionQuery: { orderKey: "parents" },
  });
  assert.equal(keys.truncated, false);
  assert.equal(keys.unreadable, 0);
  assert.deepEqual(keys.transactions, []);
  assert.deepEqual(keys.relations, []);
  assert.equal(keys.visited, expected.size);
  assert.deepEqual(new Map(keys.orderKeys.map(([id, [format, value]]) => {
    assert.equal(format, "text");
    return [id, new Set(value ? value.split(",") : [])];
  })), expected);
});

test("comparison links viewers opened or replaced by one-sided source actions", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "wave-compare-side-links-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const real = process.env.WAVE_TEST_EXACT_COMPARE;
  const sources = real ? [path.join(real, "ref/trace.fsdb"), path.join(real, "changed/trace.fsdb")]
    : ["ref", "changed"].map(name => path.join(directory, name + ".vcd"));
  const endpoint = real ? "u64_tick_tb.q" : "test.q";
  const tick = "9007199254740993";
  const end = "9007199254740994";
  if (!real) await Promise.all(sources.map((file, side) => writeFile(file, [
    "$timescale 1 ps $end", "$scope module test $end", "$var wire 1 ! q $end", "$upscope $end",
    "$enddefinitions $end", "#9007199254740992", "0!", "#" + tick, side ? "0!" : "1!", "#" + end, "0!", "",
  ].join("\n"))));

  const calls = [];
  const errors = [];
  let onMessage;
  let onDispose;
  const panel = {
    reveal() {},
    onDidDispose(callback) { onDispose = callback; },
    webview: {
      onDidReceiveMessage(callback) { onMessage = callback; return { dispose() {} }; },
      async postMessage() {},
    },
  };
  const context = { subscriptions: [], asAbsolutePath: name => path.resolve(__dirname, "..", name) };
  const code = {
    ViewColumn: { One: 1, Two: 2, Three: 3 },
    Uri: { file: fsPath => ({ fsPath }) },
    commands: { registerCommand: () => ({ dispose() {} }) },
    workspace: { getConfiguration: () => ({ get() {} }) },
    window: { createWebviewPanel: () => panel },
  };
  const files = {
    async openWaveform(filename) {
      const backend = new Backend(path.resolve(__dirname, "../bin/wave-backend"), {useVerdiLibraries: Boolean(real)});
      t.after(() => backend.dispose());
      const meta = await backend.request("open", { path: filename });
      const viewer = {
        backend, meta, uri: { fsPath: filename }, panel: { visible: true, reveal() {} },
        async ui(action, args) { calls.push({ viewer, action, args }); },
      };
      opened.push(viewer);
      return viewer;
    },
  };
  const opened = [];
  const editor = registerWaveComparison(code, context, files, {async openKdbSource() {}}, {}, async () => {},
    message => t.diagnostic(message.trim()), error => errors.push(String(error)));
  const project = {
    ...parseComparisonOptions({ pairs: [{ reference: endpoint, candidate: endpoint }] }),
    reference: sources[0], candidate: sources[1],
  };
  editor.show(path.join(directory, "compare.waveproj"), project);
  t.after(() => onDispose?.());
  for (let attempt = 0; attempt < 100 && !panel.webview.html.includes('data-action="source-reference"') && !errors.length; attempt++)
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(errors, []);
  assert.match(panel.webview.html, /data-action="source-reference"/);

  await onMessage({ action: "source-reference", index: 0 });
  await onMessage({ action: "source-candidate", index: 0 });
  assert.deepEqual(opened.map(viewer => viewer.uri.fsPath), sources);
  editor.syncCursor(opened[0], tick);
  assert.deepEqual(calls.at(-1), { viewer: opened[1], action: "cursor", args: { time: tick, reveal: true } });

  opened[1].disposed = true;
  await onMessage({ action: "source-candidate", index: 0 });
  assert.equal(opened.length, 3);
  editor.syncCursor(opened[0], end);
  assert.deepEqual(calls.at(-1), { viewer: opened[2], action: "cursor", args: { time: end, reveal: true } });
  editor.syncWindow(opened[0], tick, end);
  assert.deepEqual(calls.at(-1), { viewer: opened[2], action: "window", args: { start: tick, end } });
  assert.deepEqual(errors, []);
});
