// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module simultaneous_tb;
  logic a = 0;
  logic b = 0;

  initial begin
    #2 {a,b} = 2'b11;
    #1 a = 0; b = 0;
    #1 {b,a} = 2'b11;
    #1 {a,b} <= 2'b00;
    #1 a <= 1; b <= 1;
    #3 $finish;
  end
endmodule
