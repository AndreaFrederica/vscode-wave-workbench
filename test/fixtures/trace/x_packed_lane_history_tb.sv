// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_packed_lane_history_tb;
  logic [1:0][1:0] left = '1, right = '1;
  wire [1:0][1:0] out = left & right;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_packed_lane_history_tb, "+all");
    #3 left[0][0] = 1'bx;
    #1 left[1][1] = 1'bx;
    #0 right[1][1] = 1'bx;
    #0 right[1][0] = 1'bx;
    #0 left[1][0] = 1'bx;
    #2 left = '0;
    #2 $finish;
  end
endmodule
