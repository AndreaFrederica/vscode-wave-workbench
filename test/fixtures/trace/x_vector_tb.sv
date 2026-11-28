// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_vector_tb;
  logic enable = 0;
  logic [3:0] a = 0, b = 0;
  logic [0:3] asc = 0;
  wire [3:0] middle = a & 4'b1100;
  wire [3:0] q = enable ? (middle | (b & 4'b0011)) : 4'b0000;
  wire [3:0] swapped = {asc[3],asc[0],asc[1],asc[2]};
  wire [3:0] left_shift = a << 1;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_vector_tb, "+all");
    #2 a[3] = 1'bx;
    #1 b[1] = 1'bx;
    #1 a[0] = 1'bx;
    #1 b[3] = 1'bx;
    #1 asc[0] = 1'bx;
    #1 asc[3] = 1'bx;
    #1 enable = 1;
    #1 a[2] = 1'bx;
    #1 b[0] = 1'bx;
    #3 $finish;
  end
endmodule
