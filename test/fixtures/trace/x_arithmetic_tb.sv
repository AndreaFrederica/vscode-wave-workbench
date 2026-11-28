// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_arithmetic_tb;
  logic [3:0] a = 4'b0011, b = 4'b0010;
  wire [3:0] mul = (a & 4'b0111) * b;
  wire [3:0] div = (a & 4'b0111) / b;
  wire [3:0] rem = (a & 4'b0111) % b;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_arithmetic_tb, "+all");
    #1 a[3] = 1'bx;
    #1 a[2] = 1'bx;
    #1 b[0] = 1'bx;
    #1 a[2] = 0;
    #1 b = 0;
    #3 $finish;
  end
endmodule
