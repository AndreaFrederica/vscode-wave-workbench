// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_fanin_tb;
  logic a = 0, b = 0, choose_a = 1, mask = 1;
  wire prepared = a & mask;
  wire culprit = choose_a ? prepared : b;
  wire one = ~culprit;
  wire two = culprit ^ 1'b1;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_fanin_tb, "+all");
    #2 b = 1;
    #2 a = 1'bx;
    #2 a = 0;
    #2 a = 1'bx;
    #2 a = 0;
    #2 $finish;
  end
endmodule
