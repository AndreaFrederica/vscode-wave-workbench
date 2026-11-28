// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_dynamic_tb;
  logic [7:0] data_i = 0;
  logic [0:7] asc = 0;
  logic [3:0] idx = 0;
  wire q = data_i[idx];
  wire qa = asc[idx];
  wire [2:0] up = data_i[idx +: 3];
  wire [2:0] down = data_i[idx -: 3];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_dynamic_tb, "+all");
    #2 data_i[1] = 1'bx;
    #1 data_i[4] = 1'bx;
    #1 asc[4] = 1'bx;
    #1 idx = 1;
    #1 idx = 4;
    #1 data_i[2] = 1;
    #1 idx = 4'b0x00;
    #1 idx = 9;
    #1 idx = 7;
    #3 $finish;
  end
endmodule
