// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_late_source_tb;
  logic left = 1'b1, right = 1'b1;
  wire out = left & right;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_late_source_tb, "+all");
    #4 left = 1'bx;
    #0 right = 1'bx;
    #2 left = 1'b0;
    #2 $finish;
  end
endmodule
