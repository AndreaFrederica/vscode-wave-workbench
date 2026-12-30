// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_sibling_force_tb;
  logic first = 1, second = 0, opposing = 0;
  tri [2:4] q;
  assign q = {first ? 1'b1 : 1'bz, 1'b0, 1'b1};
  assign q = {second ? 1'b1 : 1'bz, 1'bz, 1'bz};
  assign q = {opposing ? 1'b0 : 1'bz, 1'bz, 1'bz};
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_sibling_force_tb, "+all");
    #2 force q[3] = 1'bx;
    #1 opposing = 1;
    #1 force q[3] = 1'bx;
    #1 second = 1;
    #1 first = 0;
    #1 force q[4] = 1'bx;
    #1 release q[3];
    #1 first = 1;
    #1 release q[4];
    #1 force q[2] = 1'bx;
    #1 second = 0;
    #1 release q[2];
    #1 opposing = 0;
    #1 $finish;
  end
endmodule
