// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module latch_cdc_dut(input logic source_clk, latch_clk, dest_clk, en, in_hi, in_lo, in_comb,
                     input logic [1:0] index);
  logic high_launch, low_launch, comb_launch;
  logic [2:0] mixed, dynamic_write;
  logic capture_hi, capture_lo, capture_comb, capture_selected;
  logic [2:0] capture_bus;
  wire [0:2] reordered = {mixed[0], mixed[2], mixed[1]};
  always_ff @(posedge source_clk) begin
    high_launch <= in_hi;
    low_launch <= in_lo;
    comb_launch <= in_comb;
  end
  always @* begin
    if (latch_clk) mixed[2] = high_launch;
    if (!latch_clk) mixed[1] = low_launch;
    mixed[0] = comb_launch;
  end
  always @* if (en) dynamic_write[index] = high_launch;
  always_ff @(posedge dest_clk) begin
    capture_hi <= mixed[2];
    capture_lo <= mixed[1];
    capture_comb <= mixed[0];
    capture_bus <= reordered;
    capture_selected <= mixed[index & 2'b01];
  end
endmodule
module mixed_latch_cdc_tb;
  bit source_clk, latch_clk, dest_clk, en, in_hi, in_lo, in_comb;
  bit [1:0] index;
  latch_cdc_dut dut(.*);
  always #2 source_clk = !source_clk;
  always #4 latch_clk = !latch_clk;
  always #5 dest_clk = !dest_clk;
  initial begin
`ifdef USE_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0,mixed_latch_cdc_tb,"+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0,mixed_latch_cdc_tb);
`endif
    #1 en=1; in_hi=1; in_lo=1; in_comb=1;
    #10 in_hi=0; index=1;
    #8 in_lo=0; in_comb=0; index=2;
    #16 $finish;
  end
endmodule
