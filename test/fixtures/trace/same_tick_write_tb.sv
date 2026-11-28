// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module same_tick_write_tb;
  logic [1:0][0:2] lanes = 0;
  bit row = 1;
  bit [1:0] col = 0;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, same_tick_write_tb);
  end
  initial begin
    #5;
    lanes[row][col] <= 1'b1;
    col = 1;
    #5 $finish;
  end
endmodule
