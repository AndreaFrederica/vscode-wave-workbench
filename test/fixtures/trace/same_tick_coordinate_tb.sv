// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module same_tick_coordinate_tb;
  logic [1:0][0:2] lanes = 6'b110000;
  bit row = 1;
  bit [1:0] col = 0;
  bit q = 0;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, same_tick_coordinate_tb);
  end
  initial begin
    #5;
    q <= lanes[row][col];
    col = 1;
    #5 $finish;
  end
endmodule
