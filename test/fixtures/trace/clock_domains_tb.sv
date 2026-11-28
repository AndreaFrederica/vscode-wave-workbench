// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_domains_sink (
  input logic clk, rst_n, data_i,
  output logic sample_o
);
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) sample_o <= 0;
    else sample_o <= data_i;
  end
endmodule

module clock_domains_dut (
  input logic clk_a, clk_b, rst_n, data_i,
  output logic same_o, sampled_o, falling_o, divided_o
);
  logic launch;
  logic inverted_clk;
  logic divided_clk;
  wire bridge_data = launch;

  assign inverted_clk = ~clk_a;
  always_ff @(posedge clk_a or negedge rst_n) begin
    if (!rst_n) begin
      launch <= 0;
      divided_clk <= 0;
    end else begin
      launch <= data_i;
      divided_clk <= !divided_clk;
    end
  end
  clock_domains_sink same_domain(clk_a, rst_n, bridge_data, same_o);
  clock_domains_sink other_domain(clk_b, rst_n, bridge_data, sampled_o);
  clock_domains_sink inverted_domain(inverted_clk, rst_n, bridge_data, falling_o);
  clock_domains_sink divided_domain(divided_clk, rst_n, bridge_data, divided_o);
endmodule

module clock_domains_tb;
  bit clk_a, clk_b, rst_n, data_i;
  wire same_o, sampled_o, falling_o, divided_o;
  clock_domains_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_domains_tb);
    #1 rst_n = 1;
    #2 data_i = 1;
    #7 data_i = 0;
    #20 $finish;
  end
endmodule
