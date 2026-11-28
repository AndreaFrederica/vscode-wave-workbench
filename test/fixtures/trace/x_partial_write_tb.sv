// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_partial_write_tb;
  logic clk = 0;
  logic [1:0] a = 0, b = 0;
  logic [2:0] selector = 3'd4, tag = 3'd4, excluded_tag = 3'd0;
  logic [3:0] descending = 4'b1001;
  logic [0:3] ascending = 4'b0000;
  wire [3:0] downstream = descending | descending;

  always @(posedge clk) begin
    case (selector)
      excluded_tag: descending[2:1] <= 2'b11;
      tag: begin
        #2;
        descending[2:1] <= (a ^ a) | b;
      end
      default: descending[2:1] <= 2'b11;
    endcase
    ascending[0:1] <= a ^ a;
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_partial_write_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      excluded_tag[0] = $test$plusargs("BINARY") ? 1'b0 : 1'bx;
      a = $test$plusargs("BINARY")
        ? {$test$plusargs("A_HIGH") != 0, $test$plusargs("A_LOW") != 0}
        : 2'bxx;
      b = $test$plusargs("BINARY") ? {1'b0, $test$plusargs("B_LOW") != 0} : 2'b0x;
    end
    #1 clk = 1;
    #1 begin
      clk = 0;
      selector = 3'd7;
      tag = 3'd0;
      excluded_tag = 3'd7;
    end
    #3 $finish;
  end
endmodule
