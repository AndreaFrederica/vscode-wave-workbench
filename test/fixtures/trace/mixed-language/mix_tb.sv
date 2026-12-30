// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module mix_tb;
  logic clk, rst_n, sel, a, b;
  wire picked, result, sink;
  mix_leaf u_leaf (.clk(clk), .rst_n(rst_n), .sel(sel), .a(a), .b(b), .picked(picked), .result(result));
  assign sink = result & rst_n;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, mix_tb, "+all");
    clk = 0; rst_n = 0; sel = 0; a = 0; b = 0;
    #1 clk = 1;
    #1 clk = 0; rst_n = 1; a = 1;
    #1 clk = 1;
    #1 clk = 0; sel = 1;
    #1 clk = 1;
    #1 clk = 0; b = 1;
    #1 clk = 1;
    #1 $finish;
  end
endmodule
