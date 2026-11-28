// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_guarded_tb;
  logic clk = 0, a = 0, select = 0, enable = 1;
  logic known_guard, invariant_else, changing_else;
  always @(posedge clk) begin
    if (enable) begin
      known_guard <= a ^ a;
    end
    if (select & ~select) begin
      invariant_else <= 1'b1;
    end else begin
      invariant_else <= a ^ a;
    end
    if (select) begin
      changing_else <= 1'b1;
    end else begin
      changing_else <= a ^ a;
    end
  end
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_guarded_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      if ($test$plusargs("ONE")) begin a = 1; select = 1; end
      else if (!$test$plusargs("ZERO")) begin a = 1'bx; select = 1'bx; end
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
