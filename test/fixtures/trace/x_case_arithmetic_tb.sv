// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_arithmetic_tb;
  logic clk = 0, a = 0;
  logic [2:0] select = 3'd4, tag = 3'd4, other_tag = 3'd0;
  logic [2:0] selector_mask = 3'b000;
  logic [2:0] lower_bound = 3'd2, upper_bound = 3'd6;
  logic [2:0] priority_low = 3'd4, priority_high = 3'd5;
  logic [3:0] later_tag = 4'd7;
  logic label_match = 0, stable_default = 0, in_range = 0;
  logic range_priority = 0, exact_changes = 0, stable_priority = 0;

  logic signed [2:0] narrow = 3'sd3, negative = -3'sd4;
  logic signed [3:0] signed_tag = 4'sd2;
  logic wide_context = 0, signed_context = 0;

  always @(posedge clk) begin
    case (narrow + 3'sd1)
      (signed_tag * 4'sd2): wide_context <= a ^ a;
      default: wide_context <= 1'b1;
    endcase
    case (negative + 3'sd1)
      ((-signed_tag) - 4'sd1): signed_context <= a | ~a;
      default: signed_context <= 1'b0;
    endcase
    case ((select + selector_mask))
      other_tag: label_match <= 1'b1;
      (tag ^ 3'b000): begin
        tag = 3'd0;
        selector_mask = 3'b111;
        label_match <= a ^ a;
      end
      (later_tag ^ 4'b0000): label_match <= 1'b1;
      default: label_match <= 1'b1;
    endcase
    case ({select[2:1], select[0]})
      3'd3, (other_tag | 3'b000): stable_default <= 1'b0;
      default: stable_default <= a | ~a;
    endcase
    case (select) inside
      [(lower_bound + 3'd0):(upper_bound - 3'd0)]: in_range <= a ^ a;
      default: in_range <= 1'b1;
    endcase
    case (select) inside
      [(priority_low * 3'd1):(priority_high / 3'd1)]: range_priority <= 1'b1;
      3'b1??: range_priority <= a ^ a;
      default: range_priority <= 1'b1;
    endcase
    case (select + (priority_low % 3'd2))
      3'd4: exact_changes <= 1'b1;
      default: exact_changes <= a ^ a;
    endcase
    case (select) inside
      [other_tag:3'd3]: stable_priority <= 1'b0;
      [(lower_bound + 3'd0):(upper_bound - 3'd0)]: stable_priority <= a | ~a;
      default: stable_priority <= 1'b0;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_arithmetic_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      tag = 3'd4;
      selector_mask = 3'b000;
      if ($test$plusargs("BINARY")) begin
        a = $test$plusargs("ONE");
        other_tag[0] = $test$plusargs("OTHER_ONE");
        priority_low[0] = $test$plusargs("PRIORITY_ONE");
      end else begin
        a = 1'bx;
        other_tag[0] = 1'bx;
        priority_low[0] = 1'bx;
      end
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
