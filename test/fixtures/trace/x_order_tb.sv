// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module x_order_tb;
  logic [3:0] data_i = 0;
  logic [1:0] idx = 0;
  wire q = data_i[idx];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_order_tb, "+all");
    #1 data_i[1] = 1'bx;
    #1 data_i[2] = 1'bx;
    #3 idx = 1;
    #0 idx = 0;
    #0 idx = 2;
    #0 idx = 0;
    #0 idx[1] = 1'bx;
    #0 idx = 0;
    #3 $finish;
  end
endmodule
