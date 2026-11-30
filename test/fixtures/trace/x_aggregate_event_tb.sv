// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_aggregate_event_tb;
  logic [2:3][7:4] data = '0;
  wire out = data[3][5];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_aggregate_event_tb, "+all");
    #4 data[3][5] = 1'bx;
    #0 data[2][7] = 1'b1;
    #0 data[3][5] = 1'b0;
    #0 data[3][4] = 1'b1;
    #0 data[3][5] = 1'bx;
    #0 data[2][6] = 1'b1;
    #2 data[3][5] = 1'b0;
    #2 $finish;
  end
endmodule
