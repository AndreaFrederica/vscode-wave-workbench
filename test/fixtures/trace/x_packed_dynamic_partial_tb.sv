// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_packed_dynamic_partial_tb;
  logic [1:0][1:0] data = '0, sel = '0;
  logic [1:0] col = '0;
  wire out = data[sel[1][0]][col];
  wire [1:0] lanes = data[sel[1][0]];
  wire [1:0] window = data[sel[1][0]][col +: 2];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_packed_dynamic_partial_tb, "+all");
    #2 sel[1][0] = 1'b1;
    #2 data[1][0] = 1'bx;
    #2 data[1][0] = 1'b0;
    #1 sel[1][0] = 1'bx;
    #2 sel[1][0] = 1'b1;
    #1 col = 2;
    #2 $finish;
  end
endmodule
