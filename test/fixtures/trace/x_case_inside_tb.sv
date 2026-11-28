// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_inside_tb;
  logic clk = 0, a = 0;
  logic signed [3:0] fixed_select = -2;
  logic [2:0] select = 3'b100;
  logic range_match = 0, stable_default = 0, wildcard_match = 0, priority_changes = 0;

  always @(posedge clk) begin
    case (fixed_select) inside
      [4'she:4'shf]: range_match <= a ^ a;
      default: range_match <= 1'b1;
    endcase
    case (select) inside
      default: stable_default <= a | ~a;
      [3'd1:3'd3], 3'd7: stable_default <= 1'b0;
    endcase
    case (select) inside
      [3'd0:3'd3], 3'd7: wildcard_match <= 1'b0;
      3'b1?0: wildcard_match <= a | ~a;
      default: wildcard_match <= 1'b0;
    endcase
    case (select) inside
      [3'd4:3'd5]: priority_changes <= 1'b1;
      3'b1?0: priority_changes <= a ^ a;
      default: priority_changes <= 1'b1;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_inside_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      if ($test$plusargs("HIGH")) select = 3'b110;
      else if (!$test$plusargs("BINARY")) select = 3'b1x0;
      if ($test$plusargs("BINARY")) a = $test$plusargs("ONE");
      else a = 1'bx;
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
