// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_gating_dut (
  input logic clk, rst_n, en, data_i, other_clock,
  output logic latch_high, latch_low, gated_hold_q, gated_direct_q, mux_q, sync_q, tap_q
);
  logic held_enable;
  logic reference_q;
  logic sync_first, tap_first, tap_second;
  wire gated_hold_clk = clk & held_enable;
  wire gated_direct_clk = clk & en;
  wire ambiguous_clk = clk | other_clock;

  always_latch if (clk) latch_high <= data_i;
  always_latch if (!clk) latch_low <= data_i;
  always_latch if (!clk) held_enable <= en;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) reference_q <= 0;
    else reference_q <= data_i;
  always_ff @(posedge gated_hold_clk or negedge rst_n)
    if (!rst_n) gated_hold_q <= 0;
    else gated_hold_q <= reference_q;
  always_ff @(posedge gated_direct_clk or negedge rst_n)
    if (!rst_n) gated_direct_q <= 0;
    else gated_direct_q <= reference_q;
  always_ff @(posedge ambiguous_clk or negedge rst_n)
    if (!rst_n) mux_q <= 0;
    else mux_q <= reference_q;
  always_ff @(posedge other_clock or negedge rst_n) begin
    if (!rst_n) begin
      sync_first <= 0;
      sync_q <= 0;
      tap_first <= 0;
      tap_second <= 0;
    end else begin
      sync_first <= reference_q;
      sync_q <= sync_first;
      tap_first <= reference_q;
      tap_second <= tap_first;
    end
  end
  assign tap_q = tap_first ^ tap_second;
endmodule

module clock_gating_tb;
  bit clk, rst_n, en, data_i, other_clock;
  wire latch_high, latch_low, gated_hold_q, gated_direct_q, mux_q, sync_q, tap_q;
  clock_gating_dut dut(.*);
  always #2 clk = !clk;
  always #3 other_clock = !other_clock;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_gating_tb);
    #1 rst_n = 1;
    #2 en = 1;
    #3 data_i = 1;
    #20 $finish;
  end
endmodule
