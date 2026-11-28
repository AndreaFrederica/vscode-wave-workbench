// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module vcs_wave_breakpoints_tb;
  logic pulse = 0;
  logic [3:0] bus = '0;

  initial begin
    #40 pulse = 1;
    #0 pulse = 0;
    #10 bus = 4'h8;
    #10 bus = '0;
    #40 $finish;
  end
endmodule
