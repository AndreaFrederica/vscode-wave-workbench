// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_cause_tb;
  logic enable = 0, a = 0, b = 0, c = 0;
  wire stage = a ^ b;
  wire q = enable ? stage ^ c : 1'b0;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_cause_tb, "+all");
    #2 a = 1'bx;
    #1 b = 1'bx;
    #1 c = 1'bx;
    #1 enable = 1;
    #3 $finish;
  end
endmodule
