// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_mask_report_tb;
  logic [3:0] a=0, b=0, c=0, b_known=0, off=0;
  logic choose=0;
  wire [3:0] mixed = (a & 4'b1100) | (b & 4'b0011);
  wire [3:0] allmask = (a & 4'b1100) | (b & 4'b0000);
  wire [3:0] known = (a & 4'b1100) | (b_known & 4'b0011);
  wire [3:0] condition = choose ? mixed : off;
  wire [3:0] nested = mixed | (c & 4'b0001);
  wire [3:0] passthru = a;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_mask_report_tb, "+all");
    #2 a[3:2] = 2'bxx;
    #1 b[0] = 1'bx;
    #1 b[3] = 1'bx;
    #1 b_known[3:2] = 2'b10;
    #1 off = 4'bxxxx;
    #1 c[0] = 1'bx;
    #1 choose = 1;
    #1 b[3] = 1'b0;
    #1 a[1] = 1'b1;
    #5 $finish;
  end
endmodule
