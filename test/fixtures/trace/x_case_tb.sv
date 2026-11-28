// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_tb;
  logic clk = 0, a = 0;
  logic [1:0] select = 2'b10, fixed_select = 2'b01;
  logic exact_match = 0, stable_default = 0, wildcard_match = 0, priority_changes = 0;

  always @(posedge clk) begin
    case (fixed_select)
      2'b01: exact_match <= a ^ a;
      default: exact_match <= 1'b1;
    endcase
    case (select)
      default: stable_default <= a ^ a;
      2'b00, 2'b01: stable_default <= 1'b1;
    endcase
    casez (select)
      2'b1?: wildcard_match <= a | ~a;
      2'b11: wildcard_match <= 1'b0;
      default: wildcard_match <= 1'b0;
    endcase
    casex (select)
      2'b10: priority_changes <= a ^ a;
      2'b11: priority_changes <= 1'b1;
      default: priority_changes <= 1'b0;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      if ($test$plusargs("ONE")) begin a = 1; select = 2'b11; end
      else if (!$test$plusargs("ZERO")) begin a = 1'bx; select = 2'b1x; end
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
