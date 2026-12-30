// SPDX-License-Identifier: MPL-2.0

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  summarizeDriverContributors,
  summarizeDrivers,
  traceDriverTarget,
} = require("../dist/wave-active-drivers");
const { signalDrivers, signalExplanation } = require("../dist/wave-signal-report");
const { traceAssignmentCandidates } = require("../dist/rtl-trace-candidates");
const { annotateRecordedValueChanges } = require("../dist/rtl-execution");
const { compareDriverSamples, driveLabel, linkDriverInputs } = require("../dist/trace-driver-changes");

test("driver deltas match unique RTL sites across reordered samples and keep strength changes", () => {
  const site = { file: "top.sv", line: 12, kind: "port", value: "1", strength: 64 };
  const a = { ...site, port: "a.out" };
  const b = { ...site, port: "b.out" };
  const prior = { tick: "7", ordinal: 9, drivers: [a, b] };
  const weak = { ...b, strength: 8 };
  const delta = compareDriverSamples(prior, [weak, a]);
  assert.equal(delta.fromTick, "7");
  assert.equal(delta.fromCallbackOrdinal, 9);
  assert.deepEqual(delta.changes.map(change => change.index), [0]);
  assert.equal(driveLabel(weak, delta.changes[0].before), "1 · strong → weak");
  assert.equal(compareDriverSamples(prior, [b, a]), undefined);
  assert.equal(compareDriverSamples(prior, [a, weak, b]), undefined);
  assert.equal(compareDriverSamples(prior, [weak, b]), undefined);
  assert.equal(compareDriverSamples({ ...prior, drivers: [a, a] }, [weak, a]), undefined);
  assert.equal(compareDriverSamples(prior, [a, { ...weak, net: "other" }]), undefined);
});

const q = 41;
const d = 8;
const enable = 19;
const clock = 24;
const site = (line) => ({
  uri: "file:///test.sv",
  range: { start: { line, character: 0 } },
});
const input = (signal, kind = "data") => ({
  signal,
  kind,
  edge: kind === "trigger" ? "rising" : null,
  location: site(4),
});
const assignment = (line, inputs) => ({
  kind: "nonblocking",
  location: site(line),
  targets: [q],
  inputs,
  hasUnresolvedOperands: false,
});

function trace(assignments) {
  return {
    schemaVersion: 1,
    scope: "elaborated",
    root: q,
    signals: [
      [q, "q"],
      [d, "d"],
      [enable, "en"],
      [clock, "clk"],
    ].map(([id, name]) => ({ id, name, instance: "tb", declaration: site(0) })),
    assignments,
    diagnostics: [],
    frontier: [],
  };
}

function attach(source, nodes, edges, options = {}) {
  return {
    ...source,
    context: {
      tick: "30",
      scale: "1ps",
      sourceMatch: "unverified",
      observations: [],
      temporalTrace: {
        nodes,
        edges,
        gaps: [],
        coverage: { status: "resolvedWithinWindow", reasons: [] },
        ...options.graph,
      },
      ...options.context,
    },
  };
}

const active = "consistentWithObservations";

test("a driver input link requires a unique RTL site and one transition at the expected tick", () => {
  const driver = {
    ...assignment(4, [input(enable), input(d)]), kind: "continuous", delayFreeContinuous: true,
    value: { op: "conditional", args: [
      { op: "signal", args: enable }, { op: "signal", args: d }, { op: "literal", args: ["z", false] },
    ] },
  };
  const write = {
    ...assignment(7, []), kind: "blocking", targets: [enable], initialOffsetFs: "7000",
    value: { op: "literal", args: ["1", false] },
  };
  const observed = { status: "observed", width: 1, history: [] };
  const data = { ...observed, signal: d, waveformSignal: "tb.d", initial: { tick: "2", value: "1" } };
  const control = {
    ...observed, signal: enable, waveformSignal: "tb.en", initial: { tick: "3", value: "0" },
    history: [{ tick: "7", value: "1" }, { tick: "10", value: "0" }],
  };
  function link({ site = driver, tick = "7", prior = "z", en = control, bus = data, extra = [], recorded = {} } = {}) {
    const row = {
      tick, signal: "tb.q", callbackOrdinal: 8,
      continuousDrivers: [{ file: "./test.sv", line: 5, value: "1", strength: 64, ...recorded }],
      driverDelta: { changes: [{ index: 0, before: { value: prior } }] },
    };
    linkDriverInputs(trace([site, write, ...extra]), {
      scale: "1ps", observations: [{ ...observed, signal: q, waveformSignal: "tb.q" }, bus, en],
    }, [row], true);
    return row.driverInputs?.[0];
  }
  assert.deepEqual(link(), {
    signal: "tb.en", tick: "7", before: "0", value: "1", driverIndex: 0, evidence: active,
    matchingWrite: { uri: "file:///test.sv", line: 8, initialOffsetFs: "7000" },
  });
  assert.equal(link({ extra: [write] }).matchingWrite, undefined);
  assert.equal(link({ extra: [driver] }), undefined);
  assert.equal(link({ prior: "0" }), undefined);
  assert.equal(link({ site: { ...driver, delayFreeContinuous: false } }), undefined);
  assert.equal(link({ site: { ...driver, location: { ...site(4), uri: "file:///bad%2ftest.sv" } } }), undefined);
  assert.equal(link({ bus: { ...data, historyTruncated: true } }), undefined);
  assert.equal(link({ bus: { ...data, initial: undefined } }), undefined);
  assert.equal(link({ bus: { ...data, history: [{ tick: "7", value: "0" }] } }), undefined);
  assert.equal(link({ en: { ...control, history: [{ tick: "7", value: "x" }, ...control.history] } }), undefined);
  const gate = {
    ...driver, instance: "tb", kind: "primitive", primitive: { kind: "bufif1", name: "switch_b" },
    inputs: [input(enable, "control"), input(d)],
    value: { op: "conditional", args: [
      { op: "signal", args: enable },
      { op: "unary", args: ["reduceOr", { op: "signal", args: d }] },
      { op: "literal", args: ["z", false] },
    ] },
  };
  const recorded = { kind: "primitive", primitive: "tb.switch_b" };
  assert.deepEqual(link({ site: gate, recorded, extra: [driver] }), link());
  assert.equal(link({ site: gate, recorded: { ...recorded, primitive: "other.switch_b" } }), undefined);
  assert.equal(link({ site: gate, recorded, extra: [gate] }), undefined);
  assert.equal(link({ site: gate }), undefined);
  assert.equal(link({ recorded }), undefined);
  assert.equal(link({ site: { ...gate, delayFreeContinuous: false }, recorded }), undefined);
  const delayed = { ...gate, delayFreeContinuous: false, continuousDelayFs: ["1000", "2000", "3000"] };
  const rise = { site: delayed, tick: "8", recorded };
  assert.deepEqual(link(rise), { ...link(), delayKind: "rise", delayFs: "1000" });
  assert.equal(link({ ...rise, tick: "7" }), undefined);
  assert.equal(link({ ...rise, tick: "9" }), undefined);
  assert.equal(link({ ...rise, prior: "0" }), undefined);
  assert.equal(link({ ...rise, site: { ...delayed, continuousDelayFs: ["1500", "2000", "3000"] } }), undefined);
  assert.equal(link({ ...rise, bus: { ...data, history: [{ tick: "8", value: "0" }] } }), undefined);
  const turnOff = { site: delayed, tick: "13", prior: "1", recorded: { ...recorded, value: "z" } };
  assert.deepEqual(link(turnOff), {
    signal: "tb.en", tick: "10", before: "1", value: "0", driverIndex: 0, evidence: active,
    delayKind: "turnOff", delayFs: "3000", matchingWrite: undefined,
  });
  const bounced = [...control.history, { tick: "11", value: "1" }, { tick: "12", value: "0" }];
  assert.equal(link({ ...turnOff, en: { ...control, history: bounced } }), undefined);
});

test("a signal report separates sampled X sources, incomplete coverage and simulator callbacks", () => {
  const change = { signal: q, tick: "20", orderAtTick: 1, value: "x" };
  const reply = attach(trace([assignment(1, [input(d)])]), [change], [], {
    context: { selectedTransition: change, sourceMatch: "matched" },
  });
  const x = {
    causeCount: 1, gapCount: 0, gaps: [], locations: [],
    causes: [{
      signal: "tb.d", tick: "19", changeOrder: 1, value: "x", reason: "initialBlock",
      evidence: "settledExpression", possibleAssignment: { uri: "file:///project/top.sv", line: 13 },
    }],
  };
  const summary = signalDrivers(reply, undefined, x);
  assert.equal(summary.attribution, "observedXSource");
  const text = signalExplanation("tb.q", summary, "/project");
  assert.match(text, /Matching RTL assignment .*top\.sv.*#L13/);
  assert.ok(text.indexOf("## X sources") < text.indexOf("## Direct drivers"));
  assert.notEqual(signalDrivers(reply, undefined, { ...x, gapCount: 1 }).attribution, "observedXSource");
  x.causes[0].reason = "forcedX";
  assert.notEqual(signalDrivers(reply, undefined, x).attribution, "recordedForce");
  x.causes[0].recordedOverride = { kind: "force", ordinal: 2, tick: "19" };
  assert.equal(signalDrivers(reply, undefined, x).attribution, "recordedForce");
});

test("a held conflict on one lane does not explain the next force on its neighbor", () => {
  const change = { signal: q, tick: "4", orderAtTick: 1, value: "xx1" };
  const reply = attach(trace([assignment(1, [input(d)])]), [change], [], {
    context: {
      selectedTransition: change,
      observations: [{ signal: q, waveformSignal: "tb.q[2:4]", width: 3, value: "xx1", history: [] }],
    },
  });
  const prior = {
    signal: "tb.q[2]", tick: "3", reason: "busContention", evidence: "settledExpression",
    continuousDrivers: [{ value: "1" }, { value: "0" }],
  };
  const forced = {
    signal: "tb.q[3]", tick: "4", reason: "forcedX", evidence: "settledExpression",
    recordedOverride: { kind: "force", ordinal: 5, tick: "4" },
  };
  const x = { causes: [prior, forced], causeCount: 2, gapCount: 0, gaps: [], locations: [] };
  assert.equal(signalDrivers(reply, undefined, x).attribution, "recordedForce");
  change.tick = "8";
  change.value = "x01";
  assert.equal(signalDrivers(reply, undefined, { ...x, causeCount: 1, causes: [prior] }).attribution, "retainedX");
});

test("continuous output identifies the input commit and ordered callbacks without assigning that commit to the output", () => {
  const source = trace([
    { ...assignment(3022, [input(d)]), kind: "continuous", delayFreeContinuous: true },
    { ...assignment(1039, []), kind: "blocking", targets: [d] },
  ]);
  const change = { signal: q, tick: "20", orderAtTick: 1, value: "1" };
  const writer = { assignment: 1, commitOrdinal: 161, evaluation: { ordinal: 160, tick: "20" } };
  const data = { ...change, signal: d, recordedWriter: writer };
  const edge = {
    source: 1, target: 0, assignment: 0, kind: "data", confidence: "possible",
    timing: "sameTickUnordered", continuousCause: { sourceOrdinal: 164, targetOrdinal: 165 },
  };
  const reply = attach(source, [change, data], [edge], {
    context: { sourceMatch: "matched", selectedTransition: change },
  });
  annotateRecordedValueChanges(reply.context.temporalTrace, []);
  const summary = signalDrivers(reply);
  assert.equal(summary.attribution, "orderedContinuousCause");
  assert.equal(summary.callbackOrdinal, 165);
  const [driver] = summary.drivers;
  assert.equal(driver.status, "active");
  assert.equal(driver.commitOrdinals, undefined);
  const [contributor] = driver.contributors;
  assert.equal(contributor.status, "active");
  assert.equal(contributor.sourceWrite.location.line, 1040);
  assert.equal(contributor.sourceWrite.evaluationOrdinal, 160);
  assert.equal(contributor.sourceWrite.commitOrdinal, 161);
  assert.equal(contributor.sourceWrite.callbackOrdinal, 164);
  const report = signalExplanation("tb.q", summary);
  assert.match(report, /input callback #164 changed the RHS before output callback #165/);
  assert.match(report, /Input writer .*L1040.*evaluated #160 at tick 20, commit #161/);
  delete edge.continuousCause;
  assert.equal(signalDrivers(reply).attribution, "unresolved");
  data.recordedWordWriters = [writer];
  assert.equal(signalDrivers(reply).drivers[0].contributors[0].sourceWrite, undefined);
  reply.context.sourceMatch = "mismatched";
  reply.context.sourceVerification = { mismatches: ["Top modules", "Default RTL timescale"] };
  assert.equal(signalDrivers(reply).attribution, "sourceMismatch");
  assert.match(signalExplanation("tb.q", signalDrivers(reply)), /Build differences.*Top modules.*Default RTL timescale/);
  assert.doesNotMatch(signalExplanation("tb.q", signalDrivers(reply)), /commit #161/);
});

test("a feedback guard can match the old state and be excluded at a later cursor", () => {
  const writer = {
    ...assignment(7, [
      input(q, "control"), input(enable, "control"), input(d), input(clock, "trigger"),
    ]),
    triggerResolved: true,
    guards: [
      { location: site(4), takenWhenTrue: false, expression: { op: "signal", args: q } },
      { location: site(5), takenWhenTrue: true, expression: { op: "signal", args: enable } },
    ],
    value: { op: "signal", args: d },
  };
  const base = trace([writer]);
  const sample = (signal, initial, history = []) => ({
    signal, width: 1, status: "observed", projected: false, historyTruncated: false,
    initial: { tick: "0", value: initial }, history,
    value: history.at(-1)?.value ?? initial,
  });
  const change = { tick: "20", value: "1" };
  const observations = [
    sample(q, "0", [change]), sample(d, "1"),
    sample(enable, "1"), sample(clock, "0", [change]),
  ];
  const evaluate = () => {
    const context = { observations, tick: "30", historyStart: "0" };
    context.assignmentCandidates = traceAssignmentCandidates(base, context);
    return attach(base, [{ signal: q, ...change }], [], { context });
  };
  const root = signalDrivers(evaluate());
  assert.equal(root.attribution, "unresolved");
  assert.equal(root.drivers[0].cursorGuard, "excluded");
  assert.deepEqual(root.drivers[0].beforeChange, {
    tick: "20", previous: "0", guardMatched: true,
    expected: "1", observed: "1", rhsMatched: true,
  });
  assert.match(signalExplanation("tb.q", root), /before tick 20.*matches.*`1`/);
  const comparison = () => summarizeDrivers(evaluate()).drivers[0].beforeChange;
  observations[1] = sample(d, "0");
  assert.equal(comparison().rhsMatched, false);
  observations[1] = sample(d, "0", [change]);
  assert.equal(comparison().rhsMatched, undefined);
  observations[2] = sample(enable, "0", [change]);
  assert.equal(comparison(), undefined);
  observations[2] = sample(enable, "1");
  writer.triggerResolved = false;
  assert.equal(comparison(), undefined);
  writer.triggerResolved = true;
  observations[0] = sample(q, "0", [change, { tick: "20", value: "0" }, change]);
  assert.equal(comparison(), undefined);
});

test("active drivers join graph nodes to the selected transition and distinguish repeating assignments", () => {
  const base = trace([
    assignment(2, [input(d), input(enable), input(clock, "trigger")]),
    assignment(5, [input(d)]),
    assignment(8, [input(d)]),
  ]);
  const reply = attach(
    base,
    [
      { signal: q, tick: "30", value: "1", orderAtTick: 2 },
      { signal: q, tick: "30", value: "x", orderAtTick: 1 },
      { signal: d, tick: "26", value: "x" },
      { signal: enable, tick: "28", value: "1" },
      { signal: clock, tick: "30", value: "1" },
    ],
    [
      { source: 2, target: 1, assignment: 0, kind: "data", confidence: active },
      {
        source: 2,
        target: 0,
        assignment: 1,
        kind: "data",
        confidence: "possible",
      },
      { source: 2, target: 0, assignment: 0, kind: "data", confidence: active },
      {
        source: 3,
        target: 0,
        assignment: 0,
        kind: "data",
        role: "condition",
        confidence: active,
      },
      {
        source: 4,
        target: 0,
        assignment: 0,
        kind: "trigger",
        confidence: active,
      },
    ],
    {
      graph: { rootNodes: [0, 1] },
      context: {
        selectedTransition: {
          signal: q,
          tick: "30",
          value: "x",
          orderAtTick: 1,
        },
      },
    },
  );
  const first = summarizeDrivers(reply);
  assert.equal(first.changeOrder, 1);
  assert.equal(first.value, "x");
  assert.deepEqual(
    first.drivers.map((driver) => driver.status),
    ["active", "unknown", "unknown"],
  );
  assert.equal(first.drivers[0].contributors[0].signal, "tb.d");
  assert.equal(first.drivers[0].contributors[0].tick, "26");
  assert.equal(first.drivers[0].contributors[0].value, "x");
  assert.equal(first.drivers[0].contributors[0].status, "active");
  reply.context.selectedTransition = {
    signal: q,
    tick: "30",
    value: "1",
    orderAtTick: 2,
  };
  const second = summarizeDrivers(reply);
  assert.deepEqual(
    second.drivers.map((driver) => driver.status),
    ["active", "possible", "unknown"],
  );
  assert.deepEqual(
    second.drivers[0].contributors.map((item) => item.role),
    ["data", "control", "trigger"],
  );
  assert.equal(second.drivers[1].contributors[0].status, "possible");
  assert.equal(second.drivers[0].location.line, 3);
  assert.equal(second.complete, false);
});

test("recorded constant writes keep their commit evidence and aligned false guards suppress other assignments", () => {
  const base = trace([
    assignment(1, []),
    assignment(2, [input(enable, "control")]),
  ]);
  const guards = [
    { location: site(2), expected: true, value: 0, match: false },
  ];
  const reply = attach(
    base,
    [
      {
        signal: q,
        tick: "28",
        value: "1",
        recordedWriter: { assignment: 0, commitOrdinal: 6 },
      },
    ],
    [],
    {
      context: {
        assignmentCandidates: {
          status: "observedChange",
          change: { tick: "28", value: "1" },
          multipleChangesAtTick: false,
          candidates: [
            {
              assignment: 1,
              status: "contradictedByObservations",
              guards,
              triggers: [],
            },
          ],
        },
      },
    },
  );
  const result = summarizeDrivers(reply);
  assert.equal(result.requestedTick, "30");
  assert.equal(result.tick, "28");
  assert.equal(result.complete, true);
  assert.equal(result.drivers[0].evidence, "recordedCommit");
  assert.deepEqual(result.drivers[0].commitOrdinals, [6]);
  assert.deepEqual(result.drivers[0].contributors, []);
  assert.equal(result.drivers[1].status, "suppressed");
  assert.deepEqual(result.drivers[1].guards, guards);
  reply.execution = {
    waveformMatch: "verified",
    cursor: {
      status: "committed",
      latestCommit: { tick: "30", ordinal: 9, value: "1" },
    },
  };
  const held = summarizeDrivers(reply);
  assert.equal(held.cursorExecution.tick, "30");
  assert.equal(held.cursorExecution.ordinal, 9);
  assert.equal(held.tick, "28");
  assert.deepEqual(held.drivers[0].commitOrdinals, [6]);
  reply.context.assignmentCandidates.multipleChangesAtTick = true;
  assert.equal(summarizeDrivers(reply).drivers[1].status, "unknown");
});

test("structural results, coverage gaps, missing selections, and output budgets stay visible", () => {
  const base = trace([
    assignment(1, [input(d)]),
    assignment(2, [input(enable)]),
  ]);
  const result = summarizeDrivers(base, undefined, { maxDrivers: 1 });
  assert.equal(result.complete, false);
  assert.equal(result.drivers[0].status, "structural");
  assert.equal(result.counts.structural, 2);
  assert.equal(result.coverage.omitted, 1);
  assert.ok(result.diagnostics.includes("maxDrivers"));
  base.frontier.push({ signal: q, reason: "assignments" });
  const gap = attach(
    base,
    [
      { signal: q, tick: "30", value: "0" },
      { signal: d, tick: "30", value: "0" },
    ],
    [{ source: 1, target: 0, assignment: 0, kind: "data", confidence: active }],
    { graph: { gaps: [{ signal: q, reason: "nodeBudget" }] } },
  );
  const partial = summarizeDrivers(gap);
  assert.equal(partial.drivers[0].status, "active");
  assert.equal(partial.complete, false);
  assert.equal(partial.coverage.gaps, 1);
  assert.ok(partial.diagnostics.includes("staticCoverage"));
  assert.ok(partial.diagnostics.includes("temporalCoverage"));
  gap.context.selectedTransition = {
    signal: q,
    tick: "30",
    value: "1",
    orderAtTick: 2,
  };
  assert.equal(summarizeDrivers(gap).drivers[0].status, "unknown");
});

test("bounded signal overviews keep a recorded writer beyond the structural display limit", () => {
  const source = trace(Array.from({ length: 22 }, (_, index) => assignment(index + 1, [])));
  const reply = attach(source, [{
    signal: q, tick: "28", value: "1", valueChangeOrdinal: 112,
    recordedWriter: { assignment: 21, commitOrdinal: 113 },
  }], [], {
    context: {
      assignmentCandidates: {
        status: "observedChange",
        change: { tick: "28", value: "1" },
        multipleChangesAtTick: false,
        candidates: [],
      },
    },
  });
  const overview = summarizeDrivers(reply, undefined, { maxDrivers: 1, prioritizeEvidence: true });
  assert.equal(overview.drivers[0].assignment, 21);
  assert.deepEqual(overview.drivers[0].commitOrdinals, [113]);
  assert.equal(overview.callbackOrdinal, 112);
  assert.equal(overview.coverage.omitted, 21);
  assert.equal(summarizeDrivers(reply, undefined, { maxDrivers: 1 }).drivers[0].assignment, 0);
});

test("a held register keeps its writer while cursor guards and inputs use settled values", () => {
  const source = trace([
    {
      ...assignment(2, [
        input(d),
        input(enable, "control"),
        input(clock, "trigger"),
      ]),
      guards: [
        {
          location: site(1),
          takenWhenTrue: true,
          expression: { op: "signal", args: enable },
        },
      ],
    },
    {
      ...assignment(5, [input(enable, "control")]),
      guards: [
        {
          location: site(4),
          takenWhenTrue: false,
          expression: { op: "signal", args: enable },
        },
      ],
    },
  ]);
  const nodes = [
    {
      signal: q,
      tick: "20",
      value: "1",
      recordedWriter: { assignment: 0, commitOrdinal: 8 },
    },
    { signal: d, tick: "19", value: "1", bit: 1 },
  ];
  const sample = (signal, value, width = 1, range) => ({
    signal,
    value,
    width,
    range,
    history: [],
    status: "observed",
    historyTruncated: false,
  });
  const reply = attach(
    source,
    nodes,
    [{ source: 1, target: 0, assignment: 0, kind: "data", confidence: active }],
    {
      context: {
        observations: [
          sample(q, "1"),
          sample(enable, "0"),
          sample(d, "x1", 2, [1, 0]),
        ],
      },
    },
  );
  const result = summarizeDrivers(reply);
  assert.equal(result.requestedTick, "30");
  assert.equal(result.tick, "20");
  assert.equal(result.cursorValue, "1");
  assert.equal(result.drivers[0].status, "active");
  assert.equal(result.drivers[0].evidence, "recordedCommit");
  assert.equal(result.drivers[0].atCursor.guardState, "excluded");
  assert.equal(result.drivers[1].status, "unknown");
  assert.equal(result.drivers[1].atCursor.guardState, "matched");
  assert.equal(result.drivers[0].contributors[0].value, "1");
  assert.equal(result.drivers[0].contributors[0].cursorValue, "x");
  reply.context.observations[1].value = "x";
  const unknown = summarizeDrivers(reply).drivers[0].atCursor;
  assert.equal(unknown.guardState, "unknown");
  assert.equal(unknown.guards[0].value, "x");
  assert.equal(unknown.guards[0].match, null);
  reply.context.sourceMatch = "mismatched";
  assert.equal(summarizeDrivers(reply).drivers[0].atCursor, undefined);
});

test("only the selected driver appears in standalone structural contributors", () => {
  const source = trace([
    assignment(2, [input(d)]),
    {
      ...assignment(5, [
        input(d),
        input(enable, "control"),
        input(clock, "trigger"),
      ]),
      targetIndex: { op: "signal", args: enable },
    },
    { ...assignment(6, []), targets: [enable] },
  ]);
  const result = summarizeDriverContributors(source, 1);
  assert.equal(result.driver.assignment, 1);
  assert.equal(result.driver.location.line, 6);
  assert.deepEqual(result.roles, {
    data: ["tb.d"],
    control: [],
    trigger: ["tb.clk"],
    index: ["tb.en"],
  });
  assert.equal(result.driver.status, "structural");
  assert.equal(result.complete, true);
  assert.throws(() => summarizeDriverContributors(source, 2), /does not drive/);
  assert.throws(() => summarizeDriverContributors(source, 3), /does not drive/);
});

test("settled continuous expressions retain four-state tri-state drive evidence", () => {
  const source = trace([
    {
      ...assignment(5, [input(enable), input(d)]),
      kind: "continuous",
      delayFreeContinuous: true,
      value: {
        op: "conditional",
        args: [
          { op: "signal", args: enable },
          { op: "signal", args: d },
          { op: "fillUnknown", args: "z" },
        ],
      },
    },
  ]);
  source.signals[0].packedRange = [1, 0];
  assert.deepEqual(summarizeDriverContributors(source, 0).roles.control, [
    "tb.en",
  ]);
  const observations = [
    { signal: q, value: "zz", width: 2, range: [1, 0], status: "observed" },
    { signal: d, value: "1z", width: 2, range: [1, 0], status: "observed" },
    { signal: enable, value: "0", width: 1, status: "observed" },
  ];
  const reply = attach(source, [], [], { context: { observations } });
  const drive = () =>
    summarizeDrivers(reply).drivers[0].atCursor.continuousDrive;
  assert.deepEqual(drive(), {
    bits: "zz",
    range: [1, 0],
    state: "highImpedance",
  });
  observations[2].value = "1";
  assert.deepEqual(drive(), {
    bits: "1z",
    range: [1, 0],
    state: "partiallyHighImpedance",
  });
  observations[2].value = "x";
  assert.deepEqual(drive(), {
    bits: "xz",
    range: [1, 0],
    state: "partiallyHighImpedance",
  });
  observations[2].status = "truncated";
  assert.deepEqual(drive(), { state: "unavailable" });
  source.assignments[0].delayFreeContinuous = undefined;
  assert.equal(drive(), undefined);
});

test("a cursor drive comparison uses only aligned samples and keeps the change attribution separate", () => {
  const source = trace([{
    ...assignment(5, [input(d)]),
    kind: "continuous",
    delayFreeContinuous: true,
    value: { op: "signal", args: d },
  }]);
  source.signals[0].packedRange = [0, 3];
  const observed = { signal: q, value: "1x0z", width: 4, range: [0, 3], status: "observed" };
  const data = { signal: d, value: "1X1Z", width: 4, status: "observed" };
  const reply = attach(source, [], [], { context: { observations: [observed, data] } });
  const compare = () => summarizeDrivers(reply).drivers[0].atCursor.driveComparison;
  assert.deepEqual(compare(), {
    driven: "1x1z", observed: "1x0z", range: [0, 3], status: "differs",
  });
  const root = signalDrivers(reply);
  assert.deepEqual(root.drivers[0].cursorDrive, compare());
  assert.equal(root.attribution, "noObservedChange");
  assert.match(signalExplanation("tb.q", root), /cursor 30.*`1x1z`.*`1x0z`.*differs/);
  Object.assign(observed, { projected: true, bit: 2, value: "0" });
  assert.deepEqual(compare(), {
    driven: "1", observed: "0", range: [2, 2], status: "differs",
  });
  observed.bit = 4;
  assert.equal(compare(), undefined);
  Object.assign(observed, { projected: false, range: [1, 2], width: 2, value: "x1" });
  assert.equal(compare().status, "matches");
  observed.range = [2, 1];
  assert.equal(compare(), undefined);
  Object.assign(observed, { range: [0, 3], width: 4, value: "01z0" });
  source.assignments[0].targetRange = [1, 2];
  assert.deepEqual(compare(), {
    driven: "1z", observed: "1z", range: [1, 2], status: "matches",
  });
  observed.status = "truncated";
  assert.equal(compare(), undefined);
  reply.context.sourceMatch = "mismatched";
  assert.equal(summarizeDrivers(reply).drivers[0].atCursor, undefined);
});

test("case guards honor ordered labels, local parameters, default and four-state matching", () => {
  const wait = 80;
  const capture = 81;
  const labels = [
    [{ op: "signal", args: wait }],
    [{ op: "signal", args: capture }],
    [{ op: "literal", args: ["xx", false] }],
  ];
  const guard = (index, takenWhenTrue) => ({
    caseSelector: site(1),
    location: site(index + 2),
    takenWhenTrue,
    expression: {
      op: "value",
      args: {
        op: "caseMatch",
        args: [{ op: "signal", args: q }, labels, [index, index + 1], "equal"],
      },
    },
  });
  const source = trace([
    { ...assignment(5, []), guards: [guard(0, false), guard(1, true)] },
    {
      ...assignment(6, []),
      guards: [guard(0, false), guard(1, false), guard(2, false)],
    },
  ]);
  source.signals[0].packedRange = [1, 0];
  source.signals.push(
    ...[
      [wait, "WAIT", "01"],
      [capture, "CAPTURE", "10"],
    ].map(([id, name, bits]) => ({
      id,
      name,
      instance: "tb",
      instanceParameter: true,
      instanceParameterValue: { bits, signed: false },
    })),
  );
  const observed = {
    signal: q,
    width: 2,
    value: "01",
    range: [1, 0],
    status: "observed",
  };
  const reply = attach(source, [], [], {
    context: { observations: [observed] },
  });
  const states = () =>
    summarizeDrivers(reply).drivers.map((row) => row.atCursor.guardActive);
  assert.deepEqual(states(), [false, false]);
  observed.value = "10";
  assert.deepEqual(states(), [true, false]);
  observed.value = "11";
  assert.deepEqual(states(), [false, true]);
  observed.value = "xx";
  assert.deepEqual(states(), [false, false]);
  observed.status = "unavailable";
  assert.deepEqual(states(), [null, null]);
});

test("stable driver IDs identify the same source assignment when trace numbering changes", () => {
  const source = trace([
    assignment(2, [input(d)]),
    assignment(5, [input(enable)]),
  ]);
  const id = summarizeDrivers(source).drivers[1].driverId;
  assert.equal(traceDriverTarget(id), "tb.q");
  source.assignments.reverse();
  const result = summarizeDriverContributors(source, id);
  assert.equal(result.driver.assignment, 0);
  assert.deepEqual(result.roles.data, ["tb.en"]);
  assert.throws(() => traceDriverTarget("not-an-id"), /Invalid trace driver/);
  source.assignments[0].location = site(10);
  assert.throws(
    () => summarizeDriverContributors(source, id),
    /does not match/,
  );
});
