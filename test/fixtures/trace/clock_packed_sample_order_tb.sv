// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_packed_sample_order_tb;
  bit launch_clk, before_clk, between_clk, after_clk, correlated_clk;
  bit before_row, between_row, after_row, correlated_row, correlated_col;
  bit repeat_clk, repeat_row, hold_clk, hold_row;
  bit first_clk, second_clk, ambiguous_clk, competing_row;
  logic high_q, low_q, extra_q, unreachable_q, zero_q;
  bit before_q, between_q, after_q, correlated_q;
  bit repeat_q, hold_q, competing_q, ambiguous_q;
  wire [1:0][3:0] grid, repeat_grid;
  assign grid = {1'b0, extra_q, high_q, 2'b00, low_q, unreachable_q, 1'b0};
  assign repeat_grid = {2'b00, high_q, 2'b00, zero_q, 2'b00};

  always_ff @(posedge launch_clk) begin
    high_q <= 1;
    low_q <= 1;
    extra_q <= 1;
    unreachable_q <= 1;
    zero_q <= 0;
  end
  always @(posedge before_clk)
    before_q <= grid[before_row][before_row ? 2'd1 : 2'd2];
  always @(posedge between_clk)
    between_q <= grid[between_row][between_row ? 2'd1 : 2'd2];
  always @(posedge after_clk)
    after_q <= grid[after_row][after_row ? 2'd1 : 2'd2];
  always @(posedge correlated_clk)
    correlated_q <= grid[correlated_row][correlated_col ? 2'd1 : 2'd2];
  always @(posedge repeat_clk)
    repeat_q <= repeat_grid[repeat_row][repeat_row ? 2'd1 : 2'd2];
  always @(posedge hold_clk)
    hold_q <= grid[hold_row][hold_row ? 2'd1 : 2'd2];
  always @(posedge first_clk)
    competing_q <= repeat_grid[competing_row][competing_row ? 2'd1 : 2'd2];
  always @(posedge second_clk)
    competing_q <= repeat_grid[competing_row][competing_row ? 2'd1 : 2'd2];
  always @(posedge ambiguous_clk)
    ambiguous_q <= grid[competing_row][competing_row ? 2'd1 : 2'd2];
  always @(posedge ambiguous_clk)
    ambiguous_q <= grid[!competing_row][competing_row ? 2'd2 : 2'd1];

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_packed_sample_order_tb, "+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_packed_sample_order_tb);
`endif
    #1 launch_clk = 1;
    #4 before_row = 1;
    #0 before_clk = 1;
    #5 between_clk = 1;
    #0 between_row = 1;
    #5 after_clk = 1;
    @(posedge after_q) after_row = 1;
    #5 correlated_clk = 1;
    #0 correlated_row = 1;
    #0 correlated_col = 1;
    #5 repeat_row = 1;
    hold_clk = 1;
    #0 repeat_clk = 1;
    @(posedge repeat_q) begin
      repeat_clk = 0;
      repeat_row = 0;
      #0 repeat_clk = 1;
    end
    #1 hold_clk = 0;
    #4 hold_row = 1;
    #0 hold_clk = 1;
    #5 competing_row = 1;
    #0 first_clk = 1;
    @(posedge competing_q) begin
      competing_row = 0;
      #0 second_clk = 1;
    end
    #5 ambiguous_clk = 1;
    #5 $finish;
  end
endmodule
