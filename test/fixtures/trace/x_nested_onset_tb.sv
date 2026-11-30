// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_nested_onset_tb;
  logic [2:3][7:4] q = '0;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_nested_onset_tb, "+all");
    #4 q[3][5] = 1'bx;
    #0 q[2][7] = 1'bx;
    #0 q[3][5] = 1'b0;
    #0 q[3][5] = 1'bx;
    #0 q[2][6] = 1'bx;
    #2 q[2][4] = 1'bx;
    #2 $finish;
  end
endmodule
