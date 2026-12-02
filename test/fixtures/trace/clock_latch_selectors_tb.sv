// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module latch_selector_dut(input logic enable, idx_bit, data, input logic [1:0] idx);
  logic [3:0] by_level, low_level, masked, paired;
  logic [3:0] impossible, overlapping;
  always @* if (idx_bit) by_level[idx_bit] = data;
  always @* if (!idx_bit) low_level[idx_bit + 1] = data;
  always @* if (enable) masked[idx & 2'b01] = data;
  always @* if (idx_bit && enable) paired[{idx_bit, idx[0]}] = data;
  always @* if (idx_bit) impossible[idx_bit + 4] = data;
  always @* begin
    if (enable) overlapping[idx & 2'b01] = data;
    overlapping[0] = idx_bit;
  end
endmodule

module latch_selectors_tb;
  bit enable, idx_bit, data;
  bit [1:0] idx;
  latch_selector_dut dut(.*);
  initial begin
`ifdef USE_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0,latch_selectors_tb,"+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0,latch_selectors_tb);
`endif
    #1 enable = 1; data = 1;
    #2 idx_bit = 1;
    #2 idx = 1;
    #2 data = 0;
    #2 idx_bit = 0; idx = 3;
    #2 enable = 0;
    #2 $finish;
  end
endmodule
