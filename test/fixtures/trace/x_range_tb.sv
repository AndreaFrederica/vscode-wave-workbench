// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_range_tb;
  logic [3:0] a = 0;
  wire [3:0] passthru = a;
  wire [3:0] swapped = {a[0],a[1],a[2],a[3]};
  wire [3:0] hi_lo = {a[3:2],a[1:0]};
  wire [1:0] high = a[3:2];
  wire [3:0] shift_left = a << 1'b1;
  wire [3:0] shift_right = a >> 1'b1;
  wire [3:0] mask = a & 4'b1100;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_range_tb, "+all");
    #2 a[3] = 1'bx;
    #1 a[2] = 1'bx;
    #1 a[0] = 1'bx;
    #1 a[1] = 1'b1;
    #3 $finish;
  end
endmodule
