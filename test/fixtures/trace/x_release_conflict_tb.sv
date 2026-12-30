// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_release_conflict_tb;
  wire [4:2] q;
  wire scalar;
  reg [4:2] d0 = '1;
  reg [4:2] d1 = '1;
  assign q = d0;
  assign q = d1;
  assign scalar = d0[3];
  assign scalar = d1[3];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_release_conflict_tb, "+all");
    #2 d1[2] = 0;
    #1 force q[3] = 'x;
       force scalar = 'x;
    #1 d1[3] = 0;
    #1 release q[3];
       release scalar;
    #1 force q[3] = 'x;
       force scalar = 'x;
    #1 release scalar;
       release q[3];
    #1 d1 = '1;
    #1 force q = 'x;
    #1 d1 = '0;
    #1 release q;
    #1 d1 = '1;
    #1 force q[4] = 'x;
    #1 d1[4] = 0;
    #1 d1[4] = 1;
    #1 d1[4] = 0;
    #1 release q[4];
    #1 d1 = '1;
    #1 $finish;
  end
endmodule
