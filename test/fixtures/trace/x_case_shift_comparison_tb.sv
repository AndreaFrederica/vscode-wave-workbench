// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_shift_comparison_tb;
  logic clk = 0, a = 0;
  logic [2:0] bits = 3'b100;
  logic signed [3:0] signed_source = -4'sd8, signed_limit = -4'sd1;
  logic [3:0] descending = 4'b1011;
  logic [2:0] zero_lanes = '0, mixed_lanes = 3'b100;
  logic [1:0] bit_index = 2, ascending_base = 1, descending_base = 2, column = 0;
  logic [1:0] expected = 2'b01;
  logic test_value = 1'b1;
  logic bit_match = 0, ascending_match = 0, descending_match = 0;
  logic stable_lane = 0, changing_lane = 0;

  always @(posedge clk) begin
    case ((bits >> bit_index) == 3'b001)
      1'b1: begin
        bit_index = 0;
        bit_match <= a ^ a;
      end
      default: bit_match <= 1'b1;
    endcase
    case (((signed_source >>> (ascending_base + 1'b1)) < signed_limit))
      1'b1: ascending_match <= a | ~a;
      default: ascending_match <= 1'b0;
    endcase
    case (test_value)
      ((descending >> descending_base) >= expected): descending_match <= a ^ a;
      default: descending_match <= 1'b1;
    endcase
    case ((zero_lanes << column) != 3'b000)
      1'b1: stable_lane <= 1'b0;
      default: stable_lane <= a | ~a;
    endcase
    case ((mixed_lanes << column) !== 3'b100)
      1'b0: changing_lane <= 1'b1;
      default: changing_lane <= a ^ a;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_shift_comparison_tb);
    #1 clk = 1;
    #1 clk = 0;
    #2 begin
      bit_index = 2;
      if ($test$plusargs("BINARY")) begin
        a = $test$plusargs("ONE");
        column = $test$plusargs("COLUMN_ONE") ? 2'b01 : 2'b00;
      end else begin
        a = 1'bx;
        column = 2'b0x;
      end
    end
    #1 clk = 1;
    #1 clk = 0;
    #1 $finish;
  end
endmodule
