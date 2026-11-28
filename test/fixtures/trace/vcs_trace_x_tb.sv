// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module trace_x_tb;
  logic d0 = 0, d1 = 0, select = 0;
  logic undisclosed = 0;
  wire one = d0;
  wire two = d0 ^ d1;
  wire unknown_control = select ? 1'b1 : 1'b0;
  wire missing_dump = undisclosed;
  wire conflicting;
  assign conflicting = d0;
  assign conflicting = d1;
  initial begin
    $dumpfile("trace_x.vcd");
    $dumpvars(0, d0, d1, select, one, two, unknown_control, missing_dump, conflicting);
    #2 d0 = 1'b1;
    #2 begin
      d0 = 1'bx;
      d1 = 1'bz;
      select = 1'bx;
      undisclosed = 1'bx;
    end
    #2 $finish;
  end
endmodule
