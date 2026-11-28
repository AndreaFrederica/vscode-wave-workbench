// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_casez_tb;
  logic clk = 0, a = 0;
  logic [2:0] select = 3'b100;
  logic wildcard_match = 0, priority_changes = 0, plain_default = 0;

  always @(posedge clk) begin
    casez (select)
      3'b1??: wildcard_match <= a ^ a;
      default: wildcard_match <= 1'b1;
    endcase
    casez (select)
      3'b10?: priority_changes <= a ^ a;
      3'b11?: priority_changes <= 1'b1;
      default: priority_changes <= 1'b0;
    endcase
    case (select)
      3'b0??: plain_default <= 1'b0;
      default: plain_default <= a | ~a;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_casez_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      case ($test$plusargs("AB1") * 2 + $test$plusargs("AB0"))
        0: if ($test$plusargs("BINARY")) select = 3'b100; else select = 3'b1zx;
        1: select = 3'b101;
        2: select = 3'b110;
        3: select = 3'b111;
      endcase
      if ($test$plusargs("BINARY")) a = $test$plusargs("ONE");
      else a = 1'bx;
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
