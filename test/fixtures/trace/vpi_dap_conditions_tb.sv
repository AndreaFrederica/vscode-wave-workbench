// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module watched(input bit clk, input logic d, output logic q);
  always @(posedge clk) begin
    q <= d;
  end
endmodule

module dap_conditions_tb;
  bit clk;
  logic d = 0, a, b;
  watched left(clk, d, a);
  watched right(clk, d, b);
  always #1 clk = !clk;
  initial begin
    #2 d = 1'bx;
    #4 d = 1;
    #6 $finish;
  end
endmodule
