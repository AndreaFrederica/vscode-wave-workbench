// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_lane_events_tb;
  logic [3:1] left = '1, right = '1;
  wire [3:1] out = left & right;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_lane_events_tb, "+all");
    #3 left[1] = 1'bx;
    #1 left[3] = 1'bx;
    #0 right[3] = 1'bx;
    #0 right[2] = 1'bx;
    #0 left[2] = 1'bx;
    #2 left = '0;
    #2 $finish;
  end
endmodule
