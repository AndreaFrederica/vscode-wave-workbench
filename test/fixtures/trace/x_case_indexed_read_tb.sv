// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_case_indexed_read_tb;
  logic clk = 0, a = 0;
  logic [2:0] bits = 3'b100;
  logic [0:3] ascending = 4'b1011;
  logic [3:0] descending = 4'b1011;
  logic [1:0][0:2] zero_lanes = '0, mixed_lanes = 6'b000100;
  logic [1:0] bit_index = 2, ascending_base = 1, descending_base = 2, column = 0;
  logic [1:0] expected = 2'b01;
  logic row = 0;
  logic bit_match = 0, ascending_match = 0, descending_match = 0;
  logic stable_lane = 0, changing_lane = 0;

  always @(posedge clk) begin
    case (bits[bit_index])
      1'b1: begin
        bit_index = 0;
        bit_match <= a ^ a;
      end
      default: bit_match <= 1'b1;
    endcase
    case (ascending[ascending_base +: 2])
      2'b01: ascending_match <= a | ~a;
      default: ascending_match <= 1'b0;
    endcase
    case (expected)
      descending[descending_base -: 2]: descending_match <= a ^ a;
      default: descending_match <= 1'b1;
    endcase
    case (zero_lanes[row][column])
      1'b1: stable_lane <= 1'b0;
      default: stable_lane <= a | ~a;
    endcase
    case (mixed_lanes[row][column])
      1'b1: changing_lane <= 1'b1;
      default: changing_lane <= a ^ a;
    endcase
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_case_indexed_read_tb);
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
