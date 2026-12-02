// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module packed_relay(input wire [0:1][0:3] bus_in, output wire [3:0] lanes);
  assign lanes = {bus_in[1][1], bus_in[0][2], bus_in[0][0], bus_in[1][3]};
endmodule
module packed_cdc_dut(input logic src_clk, latch_clk, dst_clk, data, row);
  logic whole_source, comb_source;
  logic [1:0][3:0] mixed, capture_grid;
  wire [3:0] lanes;
  logic capture_hi, capture_lo, capture_comb, capture_indexed;
  logic [3:0] capture_bus;
  always_ff @(posedge src_clk) begin
    whole_source <= data;
    comb_source <= !data;
  end
  always @* begin
    if (latch_clk) mixed[1][1] = whole_source;
    if (!latch_clk) mixed[0][2] = whole_source;
    mixed[0][0] = comb_source;
  end
  packed_relay relay(.bus_in(mixed), .lanes(lanes));
  always_ff @(posedge dst_clk) begin
    capture_hi <= mixed[1][1];
    capture_lo <= mixed[0][2];
    capture_comb <= mixed[0][0];
    capture_indexed <= mixed[row][row ? 2'd1 : 2'd2];
    capture_bus <= lanes;
    capture_grid <= mixed;
  end
endmodule
module packed_cdc_tb;
  bit src_clk, latch_clk, dst_clk, data, row;
  packed_cdc_dut dut(.*);
  always #2 src_clk = !src_clk;
  always #3 latch_clk = !latch_clk;
  always #5 dst_clk = !dst_clk;
  initial begin
`ifdef USE_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0,packed_cdc_tb,"+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0,packed_cdc_tb);
`endif
    #1 data=1;
    #6 row=1; data=0;
    #8 row=0;
    #12 $finish;
  end
endmodule
