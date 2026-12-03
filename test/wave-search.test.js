const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wildcardMatch } = require('../dist/wave-search');

test('wildcard signal paths support * and ?', () => {
  assert.equal(wildcardMatch('tb.dut.data[7:0]', 'tb.dut.*'), true);
  assert.equal(wildcardMatch('tb.dut.clk', 'tb.dut.???'), true);
  assert.equal(wildcardMatch('tb.dut.rst_n', 'tb.dut.???'), false);
  assert.equal(wildcardMatch('TOP.DUT.CLK', 'top.*.clk'), true);
  assert.equal(wildcardMatch('tb.dut.clk', 'tb.other.*'), false);
});
