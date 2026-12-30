// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps
module x_logic_gates_tb;
  logic a = 0, b = 0, enable = 1;
  wire buffered, inverted, extra;
  wire both, either, parity, neither, opposite, same;
  tri gated, negated;
  wire [1:3] lanes;

  buf pair(buffered, extra, a);
  not invert(inverted, a);
  and conjunction(both, a, b);
  or disjunction(either, a, b);
  xor compare_bits(parity, a, b);
  nor no_inputs(neither, a, b);
  nand not_both(opposite, a, b);
  xnor compare_enable(same, a, b, enable);
  bufif1 when_high(gated, a, enable);
  notif0 when_low(negated, a, enable);
  xor left_gate(lanes[1], a, enable);
  buf middle_gate(lanes[2], enable);
  and right_gate(lanes[3], b, enable);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_logic_gates_tb, "+all");
    #3 a = 1;
    #2 b = 1;
    #2 a = 1'bz;
    #2 enable = 0;
    #2 a = 0;
    #2 enable = 1'bx;
    #2 a = 1'bx;
    #2 b = 0;
    #2 $finish;
  end
endmodule
