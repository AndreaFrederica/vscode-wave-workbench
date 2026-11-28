// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_random_replay_tb (
  input logic clk,
  input logic reset,
  input logic [31:0] driver,
  output logic [31:0] rtl_draw = 0,
  output logic [31:0] bounded_draw = 0
);
  always @(posedge clk) begin
    if (reset) begin
      rtl_draw <= 0;
      bounded_draw <= 0;
    end else begin
      rtl_draw <= $urandom;
      if (driver[0]) bounded_draw <= $urandom_range(63, 7);
    end
  end
endmodule
