// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { compareSolverSamples, readSolverDistribution, readSolverPartitions, readSolverRelations, readVcsPackedMemberType, solverExpressionReferences, solverHistogram, splitVcsPackedStruct } = require("../dist/vcs-solver-distribution");
const { findIncludedSolverSource, findSolverExpressionSource, solverConstraintMacroRange, solverPackedExpression, solverPackedFieldReferences } = require("../dist/vcs-solver-source");

test("VCS original partitions retain only active random variables under each native heading", () => {
  const report = [
    "Variable List in Partition #: 1",
    "a\tType:Rand Mode:ON\tValue:4'h1",
    "state\tType:Rand Mode:OFF\tValue:4'h2",
    "Variable List in Partition #: 3",
    "b\tType:Rand Mode:ON\tValue:4'h1",
    "c\tType:Rand Mode:ON\tValue:4'h1",
    "c\tType:Rand Mode:ON\tValue:4'h1",
  ].join("\r\n");
  assert.deepEqual(readSolverPartitions(report), [
    { id: "1", variables: ["a"] },
    { id: "3", variables: ["b", "c"] },
  ]);
});

test("VCS packed original values use widths and declaration order from the binary record", () => {
  const live = "(count => 'b11111111111111111111111111111111,n => (a => 'b1110,e => 'b011,flag => 'b1),lanes => 'b01010011,bits => 'b10)";
  const original = splitVcsPackedStruct("p", live, "50'h3fffffff79d4e");
  assert.equal(original.bits.length, 50);
  assert.deepEqual(original.members, [
    { name: "p.count", bits: "11111111111111111111111111111101" },
    { name: "p.n", bits: "11100111" },
    { name: "p.n.a", bits: "1110" },
    { name: "p.n.e", bits: "011" },
    { name: "p.n.flag", bits: "1" },
    { name: "p.lanes", bits: "01010011" },
    { name: "p.bits", bits: "10" },
  ]);
  assert.equal(splitVcsPackedStruct("p", live, "49'h3fffffff79d4e"), undefined);
  assert.deepEqual(splitVcsPackedStruct("p", "(a => 'b00,b => 'b00)", "4'hz").members,
    [{ name: "p.a", bits: "zz" }, { name: "p.b", bits: "zz" }]);
  assert.equal(splitVcsPackedStruct("p", "(a => ('b0),b => 'b00)", "2'h0"), undefined);
  assert.equal(splitVcsPackedStruct("p", "(a => 'b0,a => 'b1)", "2'h1"), undefined);
});

test("VCS expression navigation selects source within its reported block and rejects ambiguity", () => {
  const declaration = "  constraint limits {";
  const header = "class request;\n";
  const source = [
    header.trimEnd(),
    declaration,
    "    /* fixed_values[1] == 8'h23; */",
    "    fixed_values[1] == 8'h23; fixed_values[0] == 8'h12;",
    "    if (queue.size() > 2) queue[2] == 8'h9a;",
    "    if (queue.size() > 3)",
    "      queue[2] == 8'h9a;",
    "    retry == 2; retry == 2;",
    "  }",
    "endclass",
  ].join("\n");
  function find(expression) {
    const range = findSolverExpressionSource(source, "limits", header.length, header.length + declaration.length, expression);
    return range && source.slice(range.start, range.end);
  }
  assert.equal(find("(fixed_values[1] == 8'H23)"), "fixed_values[1] == 8'h23;");
  assert.equal(find("(queue.size() > 2) -> (queue[2] == 8'h9A)"), "if (queue.size() > 2) queue[2] == 8'h9a;");
  assert.equal(find("(queue.size() > 3) -> (queue[2] == 8'h9a)"), "if (queue.size() > 3)\n      queue[2] == 8'h9a;");
  assert.equal(find("(retry == 2)"), undefined);
  assert.equal(find("(queue.size() > 4) -> (queue[2] == 8'h9a)"), undefined);
});

test("VCS expression navigation matches expanded foreach indices and nested branch guards", () => {
  const declaration = "constraint limits {";
  const source = [
    declaration,
    "  foreach (values[i]) {",
    "    if (mode == 1) {",
    "      values[i] < 4'hc;",
    "      if (use_extra == 1) values[i] > 4'h3;",
    "      else values[i] > 4'h1;",
    "    } else {",
    "      values[i] == 4'h7;",
    "    }",
    "  }",
    "  tail == 4'ha;",
    "}",
  ].join("\n");
  function find(expression) {
    const range = findSolverExpressionSource(source, "limits", 0, declaration.length, expression);
    return range && source.slice(range.start, range.end);
  }
  assert.equal(find("(mode == 1'h1) -> (values[0] < 4'hc)"), "values[i] < 4'hc;");
  assert.equal(find("((mode == 1'h1) && (use_extra == 1'h1)) -> (values[1] > 4'h3)"), "values[i] > 4'h3;");
  assert.equal(find("((mode == 1'h1) && (!(use_extra == 1'h1))) -> (values[2] > 4'h1)"), "values[i] > 4'h1;");
  assert.equal(find("(!(mode == 1'h1)) -> (values[2] == 4'h7)"), "values[i] == 4'h7;");
  assert.equal(find("(tail == 4'hA)"), "tail == 4'ha;");
  assert.equal(find("(mode == 1'h1) -> (values[2] == 4'h7)"), undefined);
  assert.equal(find("(mode == 1'h1) -> (other[2] < 4'hc)"), undefined);
});

test("VCS expression navigation binds each foreach iterator to its declared dimension", () => {
  const declaration = "constraint limits {";
  const source = [
    declaration,
    "  foreach (matrix[i,j])",
    "    matrix[i][j] > matrix[i][1];",
    "  foreach (other[i])",
    "    foreach (other[,j])",
    "      other[i][j] < 4'ha;",
    "}",
  ].join("\n");
  function find(expression) {
    const range = findSolverExpressionSource(source, "limits", 0, declaration.length, expression);
    return range && source.slice(range.start, range.end);
  }
  assert.equal(find("(matrix[-1][2] > matrix[-1][1])"), "matrix[i][j] > matrix[i][1];");
  assert.equal(find("(other[0][1] < 4'ha)"), "other[i][j] < 4'ha;");
  assert.equal(find("(matrix[-1][2] > matrix[0][1])"), undefined);
  assert.equal(find("(matrix[-1][2] > matrix[-1][2])"), undefined);
});

test("VCS expression navigation uses verified packed member bit ranges", () => {
  const declaration = "constraint limits {";
  const source = [
    declaration,
    "  p.count == (flip ? -1 : -3);",
    "  p.n.a == -2;",
    "  p.n.e == B;",
    "  p.n.flag == 1;",
    "  p.lanes == 'h53;",
    "}",
  ].join("\n");
  const packed = splitVcsPackedStruct("p",
    "(count => 'b" + "0".repeat(32) + ",n => (a => 'b1110,e => 'b011,flag => 'b1),lanes => 'b01010011,bits => 'b10)");
  function find(expression) {
    const range = findSolverExpressionSource(source, "limits", 0, declaration.length, expression, packed.selections);
    return range && source.slice(range.start, range.end);
  }
  const signed = "((signed'((p[17:14]))) == (-2))";
  assert.equal(find(signed), "p.n.a == -2;");
  assert.equal(find("((signed'((p[49:18]))) == (flip ? (-1) : (-3)))"), "p.count == (flip ? -1 : -3);");
  assert.equal(find("((p[13:11]) == B)"), "p.n.e == B;");
  assert.equal(find("((p[10:10]) == 1'h1)"), "p.n.flag == 1;");
  assert.equal(find("((p[9:2]) == 8'h53)"), "p.lanes == 'h53;");
  assert.equal(find("((p[13:11]) inside {[3'h2:3'h3]})"), undefined);
  assert.equal(find("((p[17:13]) == (-2))"), undefined);
  assert.equal(solverPackedExpression('log("p[17:14]")', packed.selections), 'log("p[17:14]")');
  assert.equal(solverPackedExpression("((other.p[17:14]) == 1)", packed.selections), "((other.p[17:14]) == 1)");
  const normalized = solverPackedExpression(signed, packed.selections);
  assert.equal(solverExpressionReferences(normalized, "p.n"), true);
  assert.equal(solverExpressionReferences(normalized, "p.n.a"), true);
  assert.equal(solverExpressionReferences(normalized, "p.n.e"), false);
});

test("VCS constraint navigation reverses flattened member selects using declared dimensions", () => {
  const source = [
    "constraint limits {",
    "  data.alpha[5:6] == 2'b01;",
    "  data.alpha[7] == 1'b1;",
    "  data.beta[10:9] == 2'b10;",
    "  data.beta[8] == 1'b0;",
    "  data.lanes[1][2:1] == 2'b01;",
    "  data.lanes[0:1] == 6'd4;",
    "}",
  ].join("\n");
  const members = [
    { name: "data.alpha", selection: "data[13:10]", ...readVcsPackedMemberType("VECTOR {} {{4 7}} bit", 4) },
    { name: "data.beta", selection: "data[9:6]", ...readVcsPackedMemberType("VECTOR {} {{11 8}} bit", 4) },
    { name: "data.lanes", selection: "data[5:0]", ...readVcsPackedMemberType("ARRAY_PACKED {} {{0 1}{2 0}} VECTOR {} {} bit", 6) },
  ];
  const candidates = [
    ["((data[12:11]) == 2'h1)", "data.alpha[5:6] == 2'b01;"],
    ["((data[10]) == 1'h1)", "data.alpha[7] == 1'b1;"],
    ["((data[8:7]) == 2'h2)", "data.beta[10:9] == 2'b10;"],
    ["((data[6]) == 1'h0)", "data.beta[8] == 1'b0;"],
    ["((data[2:1]) == 2'h1)", "data.lanes[1][2:1] == 2'b01;"],
  ];
  for (const [expression, selected] of candidates) {
    const span = findSolverExpressionSource(source, "limits", 0, 19, expression, members);
    assert.equal(span && source.slice(span.start, span.end), selected);
  }
  assert.equal(solverPackedExpression("((data[5:3]) == 3'h1)", members), "(data.lanes[0] == 3'h1)");
  assert.equal(solverPackedExpression("((data[4:1]) == 4'h1)", members), "((data[4:1]) == 4'h1)");
  assert.equal(readVcsPackedMemberType("VECTOR {} {{4 7}} bit", 3).dimensions, undefined);
  const normalized = solverPackedExpression(candidates[0][0], members);
  assert.equal(solverExpressionReferences(normalized, "data.alpha"), true);
  assert.equal(solverExpressionReferences(normalized, "data.beta"), false);
});

test("VCS constraint navigation compares indexed selections with compiler shifts and masks", () => {
  const members = [
    { name: "data.alpha", selection: "data[13:10]", dimensions: [[4, 7]] },
    { name: "data.beta", selection: "data[9:6]", dimensions: [[11, 8]] },
    { name: "data.lanes", selection: "data[5:0]", dimensions: [[0, 1], [2, 0]] },
  ];
  const cases = [
    ["data.alpha[5 +: 2] == 1;", "((data[12:11]) == 2'h1)"],
    ["data.beta[10 -: 2] == 2;", "((data[8:7]) == 2'h2)"],
    ["data.alpha[idx +: 2] == 0;", "((2'(((data[13:10]) >> (6 - idx)))) == 2'h0)"],
    ["data.beta[idx -: 2] == 0;", "((2'(((data[9:6]) >> (idx - 9)))) == 2'h0)"],
    ["data.lanes[row][off] == 0;", "(((data >> (0 + ((3 * (1 - (signed'((32'(row)))))) + (signed'((32'(off))))))) & 1'h1) == 1'h0)"],
  ];
  const find = (statements, report) => {
    const source = "constraint limits {\n" + statements.join("\n") + "\n}";
    const range = findSolverExpressionSource(source, "limits", 0, 19, report, members);
    return range && source.slice(range.start, range.end);
  };
  for (const [statement, report] of cases)
    assert.equal(find(cases.map(([line]) => line), report), statement);
  assert.equal(find(["data.alpha[5:6] == 1;", cases[0][0]], cases[0][1]), undefined);
  assert.equal(find(["data.lanes[row][off] == 0;"], cases[4][1].replace("3 *", "2 *")), undefined);
  assert.equal(find(["data.alpha[idx -: 2] == 0;"], cases[2][1]), undefined);
});

test("VCS packed relationships use matched dynamic expressions and physical slice overlap", () => {
  const members = [
    { name: "data.alpha", selection: "data[13:10]", dimensions: [[4, 7]] },
    { name: "data.beta", selection: "data[9:6]", dimensions: [[11, 8]] },
    { name: "data.lanes", selection: "data[5:0]", dimensions: [[0, 1], [2, 0]] },
  ];
  const source = "constraint limits {\n  if (data.alpha[7] == 1) data.lanes[row][2:1] == 0;\n}";
  const declaration = { source, name: "limits", start: 0, end: 19 };
  const shift = "(((data >> ((0 + ((3 * (1 - (signed'((32'(row)))))) + 2)) - 1)) & 2'h3) == 2'h0)";
  const report = "((data[10]) == 1'h1) -> " + shift;
  assert.equal(solverPackedFieldReferences(report, "data.alpha", members, declaration), true);
  assert.equal(solverPackedFieldReferences(report, "data.beta", members, declaration), false);
  assert.equal(solverPackedFieldReferences(report, "data.lanes", members, declaration), true);
  assert.equal(solverPackedFieldReferences(report, "data.beta", members), true);
  assert.equal(solverPackedFieldReferences(shift, "row", members, declaration), true);
  const cross = "((data[11:8]) == 4'h0)";
  assert.equal(solverPackedFieldReferences(cross, "data.alpha", members), true);
  assert.equal(solverPackedFieldReferences(cross, "data.beta", members), true);
  assert.equal(solverPackedFieldReferences(cross, "data.lanes", members), false);
  assert.equal(solverPackedFieldReferences("(pkg::data[11:8] == 0)", "data.beta", members), false);
});

test("VCS expression navigation maps expanded constraint macros back to their calls", () => {
  const declaration = "constraint limits {";
  const source = [
    declaration,
    "  volume > `MIN;",
    "  `SET_LEVEL(channel, 3)",
    "  tail == 4;",
    "}",
  ].join("\n");
  function expansion(call, text) {
    const start = source.indexOf(call);
    return { start, end: start + call.length, text };
  }
  const expansions = [expansion("`MIN", "2"), expansion("`SET_LEVEL(channel, 3)", "channel == 3;")];
  function find(expression, mappings = expansions) {
    const range = findSolverExpressionSource(source, "limits", 0, declaration.length, expression, [], mappings);
    return range && source.slice(range.start, range.end);
  }
  assert.equal(find("(volume > 2)"), "volume > `MIN;");
  assert.equal(find("(channel == 3)"), "`SET_LEVEL(channel, 3)");
  assert.equal(find("(tail == 4)"), "tail == 4;");
  assert.equal(find("(channel == 3)", [...expansions, { ...expansions[1], text: "channel == 9;" }]), undefined);
  assert.equal(find("(tail == 4)", [expansions[0]]), undefined);
  assert.equal(find("(tail == 4)", [expansions[0], { ...expansions[1], text: "tail == 4;" }]), undefined);
});

test("VCS constraint navigation selects a multiline macro invocation that declares the block", () => {
  const call = "`WHOLE(generated,\n    x, 4'h7)";
  const source = "class item_t;\n  " + call + "\nendclass";
  const declarationStart = source.indexOf("  `WHOLE");
  const declarationEnd = source.indexOf("\n", declarationStart);
  const start = source.indexOf(call);
  const end = start + call.length;
  const expansions = [{ start, end, text: "constraint generated { x == 4'h7; x > 0; }" }];
  const find = (name, expression, mapping = expansions) =>
    findSolverExpressionSource(source, name, declarationStart, declarationEnd, expression, [], mapping);

  assert.deepEqual(solverConstraintMacroRange(source, "generated", declarationStart, declarationEnd),
    { start, end, conditional: false });
  assert.deepEqual(find("generated", "(x == 4'h7)"), { start, end });
  assert.deepEqual(find("generated", "(x > 4'h0)"), { start, end });
  assert.equal(find("other", "(x == 4'h7)"), undefined);
  assert.equal(find("generated", "(x == 4'h6)"), undefined);
  assert.equal(find("generated", "(x == 4'h7)", []), undefined);
  assert.equal(find("generated", "(x == 4'h7)", [
    ...expansions, { start, end, text: "constraint generated { x == 4'h6; }" },
  ]), undefined);
});

test("VCS source navigation uses the verified active branch even when inactive braces differ", () => {
  const source = [
    "constraint limits {",
    "  `ifdef PICK_LIVE",
    "  x == 4'ha;",
    "  `else",
    "  { x == 4'ha;",
    "  `endif",
    "  y == 1;",
    "}",
    "endclass",
  ].join("\n");
  const inactiveStart = source.indexOf("{ x");
  const inactive = [{ start: inactiveStart, end: source.indexOf("\n", inactiveStart) }];
  const range = solverConstraintMacroRange(source, "limits", 0, 19);
  assert.equal(range.conditional, true);
  assert.equal(findSolverExpressionSource(source, "limits", 0, 19, "(x == 4'ha)", [], []), undefined);
  const selected = findSolverExpressionSource(source, "limits", 0, 19, "(x == 4'ha)", [], [], inactive);
  assert.equal(source.slice(selected.start, selected.end), "x == 4'ha;");
  assert.equal(selected.start, source.indexOf("x =="));
  const next = findSolverExpressionSource(source, "limits", 0, 19, "(y == 1)", [], [], inactive);
  assert.equal(source.slice(next.start, next.end), "y == 1;");
});

test("VCS included constraints map unique statements to their originating file", () => {
  const map = (texts, uri) => texts.map((text, character) => ({
    text, source: { uri, range: { start: { line: 0, character }, end: { line: 0, character: character + 1 } } },
  }));
  const local = map(["a", "==", "4", "'h", "3", ";"], "file:///macro.sv");
  const included = map(["b", "==", "4", "'h", "4", ";"], "file:///outer.svh");
  assert.deepEqual(findIncludedSolverSource([...local, ...included], "(b == 4'h4)"), {
    uri: "file:///outer.svh", start: { line: 0, character: 0 }, end: { line: 0, character: 6 },
  });
  assert.equal(findIncludedSolverSource([...included, ...included], "(b == 4'h4)"), undefined);
  assert.equal(findIncludedSolverSource([...local.slice(0, 2), ...included.slice(2)], "(a == 4'h4)"), undefined);
});

test("VCS distribution keeps signed and wide integer samples exact", () => {
  const [offset, wide] = readSolverDistribution([
    "offset,wide_value,",
    "integer,bit[63:0],",
    "-2,9007199254740993,",
    "1,9007199254740994,",
    "-2,9007199254740993,",
  ].join("\r\n"));
  assert.deepEqual(offset.values, ["-2", "1", "-2"]);
  assert.deepEqual(solverHistogram(wide).bins, [
    { label: "9007199254740993", count: 2 },
    { label: "9007199254740994", count: 1 },
  ]);
  assert.deepEqual(solverHistogram(offset, { min: "-1", max: "2", width: "2" }), {
    range: { min: "-1", max: "2", width: "2" },
    bins: [{ label: "-1 to 0", count: 0 }, { label: "1 to 2", count: 1 }],
    outside: 2,
  });
  assert.throws(() => solverHistogram(wide, { min: "0", max: "200", width: "1" }), /at most 100 bins/);
});

test("VCS packed distribution projects verified fields from exact native samples", () => {
  const layout = {
    root: "p",
    originalBits: "1".repeat(64),
    members: [
      { name: "p.head", selection: "p[63:60]", high: 63, low: 60, signed: true },
      { name: "p.tail", selection: "p[59:0]", high: 59, low: 0, signed: false },
    ],
  };
  const columns = readSolverDistribution("p,\nbit[63:0],\n18446744073709551615,\n64'h9000000000000001,", [layout]);
  assert.deepEqual(columns.slice(1).map(column => [column.name, column.values, column.queryVariable]), [
    ["p.head", ["-1", "-7"], "p"],
    ["p.tail", ["1152921504606846975", "1"], "p"],
  ]);
  assert.deepEqual(compareSolverSamples(columns, "")[1], {
    status: "compared", original: "4'sb1111", decimal: "-1", matches: 1, differences: 1,
  });
  const signed = readSolverDistribution("p,\nbit signed[63:0],\n-1,\n64'h9000000000000001,", [layout]);
  assert.deepEqual(signed[0].values, ["-1", "-8070450532247928831"]);
  assert.deepEqual(signed.slice(1), columns.slice(1));
  for (const raw of ["p,\nbit[62:0],\n1,", "p,\nbit[63:0],\n18446744073709551616,", "p,\nbit[63:0],\nunknown,"])
    assert.deepEqual(readSolverDistribution(raw, [layout]), readSolverDistribution(raw));
});

test("VCS packed enum samples retain names and the exact encoded member value", () => {
  const layout = {
    root: "data",
    originalBits: "11010000",
    members: [{
      name: "data.state", selection: "data[7:4]", high: 7, low: 4,
      ...readVcsPackedMemberType("ENUM state_t { {NEG 13} {POS 2}}", 4),
    }],
  };
  const columns = readSolverDistribution("data,\nbit[7:0],\n208,\n32,\n42,\n64,", [layout]);
  assert.equal(columns[1].type, "state_t");
  assert.deepEqual(columns[1].values, ["NEG (4'b1101)", "POS (4'b0010)", "POS (4'b0010)", "4'b0100"]);
  assert.deepEqual(compareSolverSamples(columns, "")[1], {
    status: "compared", original: "NEG (4'b1101)", decimal: undefined, matches: 1, differences: 3,
  });
  assert.deepEqual(solverHistogram(columns[1]).bins, [
    { label: "NEG (4'b1101)", count: 1 },
    { label: "POS (4'b0010)", count: 2 },
    { label: "4'b0100", count: 1 },
  ]);
  assert.equal(readVcsPackedMemberType("ENUM state_t {{FIRST 2} {SECOND 2}}", 4).enumeration, undefined);
  assert.equal(readVcsPackedMemberType("ENUM state_t {{INVALID 16}}", 4).enumeration, undefined);
  assert.deepEqual(readVcsPackedMemberType("ENUM state_t {{HIGH -2128394905}}", 32).enumeration.symbols, [
    { label: "HIGH", bits: "10000001001000110100010101100111" },
  ]);
  assert.equal(readVcsPackedMemberType("ENUM state_t {{HIGH -2128394905}}", 33).enumeration, undefined);
});

test("VCS distribution handles an empty result and counts categorical values", () => {
  assert.deepEqual(readSolverDistribution("\n\n"), []);
  const [result] = readSolverDistribution("state,\nstate_t,\nIdle,\nBusy,\nIdle,");
  assert.deepEqual(solverHistogram(result), {
    bins: [{ label: "Idle", count: 2 }, { label: "Busy", count: 1 }],
    outside: 0,
  });
  assert.throws(() => readSolverDistribution("a,b,\nint,int,\n1,"), /incomplete columns/);
});

test("VCS solver relation records preserve expressions and distinguish variables solved together", () => {
  const relations = readSolverRelations([
    "valid\tfile:source/related.sv\tline:9\tMode:ON",
    "{",
    "(offset inside {[(-2):2]})\tisOrdered:FALSE",
    "(peer == (offset + 2))\tisOrdered:FALSE",
    "}",
  ].join("\n"), "peer\tValue:3\nlimit\tValue:10", "peer\tValue:3");
  assert.deepEqual(relations.blocks, [{
    name: "valid", file: "source/related.sv", line: 9, mode: "ON",
    expressions: ["(offset inside {[(-2):2]})", "(peer == (offset + 2))"],
  }]);
  assert.deepEqual(relations.variables, [
    { name: "peer", solvedTogether: true }, { name: "limit", solvedTogether: false },
  ]);
});

test("VCS solver comparison matches the original value across native radix and reports missing values", () => {
  const columns = readSolverDistribution(
    "wide,offset,state,failed,missing,\nbit[63:0],integer,state_t,int,int,\n" +
    "9007199254740995,-2,4,2,0,\n9007199254740994,-1,0,3,0,",
  );
  const report = [
    "wide\tType:Rand Mode:ON\tValue:64'h20000000000003",
    "offset\tType:Rand Mode:ON\tValue:32'shfffffffe",
    "state\tType:Rand Mode:ON\tValue:Cyan (4)",
    "failed\tType:Rand Mode:ON\tValue:NULL",
  ].join("\n");
  assert.deepEqual(compareSolverSamples(columns, report), [
    { status: "compared", original: "64'h20000000000003", decimal: "9007199254740995", matches: 1, differences: 1 },
    { status: "compared", original: "32'shfffffffe", decimal: "-2", matches: 1, differences: 1 },
    { status: "compared", original: "Cyan (4)", decimal: "4", matches: 1, differences: 1 },
    { status: "unsolved" },
    { status: "unavailable" },
  ]);
});
