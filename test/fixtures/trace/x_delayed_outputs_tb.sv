// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_delayed_outputs_tb;
  logic data = 0, enable = 1;
  wire delayed, combined, inverted;
  tri gated;
  assign #4 delayed = data & enable;
  and #(3, 4) conjunction(combined, data, enable);
  not #(2, 3) invert(inverted, data);
  bufif1 #(2, 3, 4) buffer(gated, data, enable);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_delayed_outputs_tb, "+all");
    #5 data = 1;
    #1 data = 0;
    #5 data = 1;
    #6 enable = 0;
    #1 data = 0;
    #6 enable = 1;
    #5 data = 1;
    #1 enable = 0;
    #5 enable = 1;
    #6 $finish;
  end
endmodule
