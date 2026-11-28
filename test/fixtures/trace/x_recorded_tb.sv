// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_recorded_tb;
  logic clk = 0;
  logic a = 0, b = 0;
  logic q, different, blocking_result;
  always @(posedge clk) begin
    q <= a ^ a;
    different <= a ^ b;
    blocking_result = a | ~a;
  end
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_recorded_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 if ($test$plusargs("ONE")) a = 1'b1;
       else if ($test$plusargs("ZERO")) a = 1'b0;
       else a = 1'bx;
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
