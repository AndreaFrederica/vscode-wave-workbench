// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_index_merge_tb;
  logic [7:0] data_i=0;
  logic [3:0] a=0, b=0;
  logic choose=0;
  wire q = data_i[choose ? a : b];
  wire [2:0] part = data_i[(choose ? a : b) +: 3];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_index_merge_tb, "+all");
    #1 data_i[0] = 1'bx;
    #1 a = 4'b0010;
    #1 choose = 1'bx;
    #1 a = 4'b0x00; b = 4'b0x00;
    #1 b = 4'b0000;
    #1 a = 4'b0000;
    #1 b = 4'b001x;
    #1 choose = 1'bz;
    #1 choose = 1'b1;
    #3 $finish;
  end
endmodule
