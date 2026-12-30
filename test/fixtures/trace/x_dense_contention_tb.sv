// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_dense_contention_tb;
  logic primary_data = 1, enabled = 0, data = 1, opposing = 0;
  tri q, forced_q;
  assign q = primary_data;
  assign q = enabled ? data : 1'bz;
  assign q = opposing ? 1'b0 : 1'bz;
  assign forced_q = primary_data;
  assign forced_q = opposing ? 1'b0 : 1'bz;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_dense_contention_tb, "+all");
    // Both nets toggle together. Only q is resolved by its drivers.
    #1 force forced_q = q;
    #10;
    repeat (5000) #1 primary_data = ~primary_data;
    #3 opposing = 1;
    #2 enabled = 1;
    #1 data = 0;
    #2 enabled = 0;
    #1 $finish;
  end
endmodule
