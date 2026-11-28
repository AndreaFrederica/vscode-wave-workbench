// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_cross_tick_tb;
  logic clk = 0, a = 0;
  logic [2:0] selector = 3'd4, tag = 3'd4, excluded_tag = 3'd0;
  logic [2:0] lower_bound = 3'd4, upper_bound = 3'd5;
  logic stable_match = 0, stable_default = 0, priority_changes = 0;

  always @(posedge clk) begin
    case (selector)
      excluded_tag: stable_match <= 1'b1;
      tag: begin
        #2;
        stable_match <= a ^ a;
      end
      default: stable_match <= 1'b1;
    endcase
  end

  always @(posedge clk) begin
    case (selector)
      excluded_tag: stable_default <= 1'b0;
      default: begin
        #2;
        stable_default <= a | ~a;
      end
    endcase
  end

  always @(posedge clk) begin
    case (selector) inside
      [lower_bound:upper_bound]: begin
        #2;
        priority_changes <= 1'b1;
      end
      3'b1??: begin
        #2;
        priority_changes <= a ^ a;
      end
      default: priority_changes <= 1'b1;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_cross_tick_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      excluded_tag[0] = $test$plusargs("BINARY") ? 1'b0 : 1'bx;
      lower_bound[0] = $test$plusargs("BINARY") ? $test$plusargs("UPPER_LOW") : 1'bx;
    end
    #1 clk = 1;
    #1 begin
      clk = 0;
      selector = 3'd7;
      tag = 3'd0;
      excluded_tag = 3'd7;
      lower_bound = 3'd6;
      upper_bound = 3'd7;
      a = $test$plusargs("BINARY") ? $test$plusargs("ONE") : 1'bx;
    end
    #3 $finish;
  end
endmodule
