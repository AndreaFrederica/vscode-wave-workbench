// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module latch_packed_dut(input logic row, col, en, data);
  logic [1:0][3:0] indexed_lane, prefix_lane, plus_lane, masked_lane;
  logic [0:1][0:3] minus_lane;
  logic [1:0][1:0][3:0] correlated;
  always @* if (row) indexed_lane[row][{col, row}] = data;
  always @* if (!row) prefix_lane[row] = {4{data}};
  always @* if (row && en) plus_lane[row][col +: 2] = {2{data}};
  always @* if (en && row) minus_lane[row][(3 - int'(col)) -: 2] = {2{data}};
  always @* begin
    if (en) masked_lane[row][{col, row}] = data;
    masked_lane[1][3] = col;
  end
  always @* if (en) correlated[row][row][{col,row}] = data;
endmodule
module latch_packed_tb;
  bit row, col, en, data;
  latch_packed_dut dut(.*);
  initial begin
`ifdef USE_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0,latch_packed_tb,"+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0,latch_packed_tb);
`endif
    #1 en=1; data=1;
    #2 row=1;
    #2 col=1;
    #2 row=0;
    #2 data=0;
    #2 col=0;
    #2 en=0;
    #2 $finish;
  end
endmodule
