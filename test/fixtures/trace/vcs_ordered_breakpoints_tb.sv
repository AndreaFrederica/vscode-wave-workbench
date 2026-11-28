// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module ordered_tb;
  logic mark = 0;
  logic other = 0;

  initial begin
    mark = 1;
    #5 mark = 0;
    #0 mark = 1;
    #0 other = 1;
    #0 mark = 0;
    #4 $finish;
  end
endmodule
