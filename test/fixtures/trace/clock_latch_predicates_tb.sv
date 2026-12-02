// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module latch_dut(input logic clk, data_i, en, aux);
  logic star_hi, paren_lo, comb_hi, complete_mux, defaulted, qualified, compare_hi;
  logic [5:0] slices, overlap;
  wire [5:0] control_bits;
  logic compound_or, compound_inv, compound_explicit, compound_multi;
  logic gate_en, gated_q, explicit_lo;
  wire gated_clk = clk & gate_en;
  always @* if (clk) star_hi = data_i;
  always @(*) if (!clk) paren_lo = data_i;
  always_comb if (clk) comb_hi = data_i;
  always @* if (clk) complete_mux = data_i; else complete_mux = aux;
  always @* begin
    defaulted = aux;
    if (clk) defaulted = data_i;
  end
  always @* if (clk && en) qualified = data_i;
  always_comb if (clk || !en) compound_or = data_i;
  always @* if (!(clk && en)) compound_inv = data_i;
  always_latch if (clk & en) compound_explicit <= data_i;
  always @* if (clk && (en || aux)) compound_multi = data_i;
  always @* begin
    if (clk) slices[5:3] = {3{data_i}};
    if (!clk) slices[2:1] = {2{data_i}};
    slices[0] = aux;
  end
  always @* begin
    if (clk) overlap[5:2] = {4{data_i}};
    overlap[3:0] = {4{aux}};
  end
  assign control_bits = {slices[5:3], overlap[2:0]};
  always @* if (clk == 1'b1) compare_hi = data_i;
  always @* if (!clk) gate_en = en;
  always_latch if (!clk) explicit_lo <= data_i;
  always_ff @(posedge gated_clk) gated_q <= data_i;
endmodule
module latch_tb;
  bit clk, data_i, en, aux;
  latch_dut dut(.*);
  always #5 clk = !clk;
  initial begin
`ifdef USE_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0,latch_tb,"+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0,latch_tb);
`endif
    #1 en = 1;
    #1 data_i = 1;
    #1 aux = 1;
    #3 data_i = 0;
    #4 data_i = 1;
    #2 data_i = 0;
    #3 data_i = 1;
    #2 en = 0;
    #7 $finish;
  end
endmodule
