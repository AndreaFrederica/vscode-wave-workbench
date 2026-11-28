// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module parallel_dut (
  input logic clk_a, clk_b, data_i, sel_i,
  output logic captured
);
  logic launch;
  wire fast = launch;
  wire slow = launch & sel_i;
  wire slow_end = ~slow;
  wire merged = fast ^ slow_end;
  always_ff @(posedge clk_a) launch <= data_i;
  always_ff @(posedge clk_b) captured <= merged;
endmodule
module parallel_tb;
  bit clk_a, clk_b, data_i, sel_i;
  wire captured;
  parallel_dut dut(.*);
  always #2 clk_a = !clk_a;
  always #3 clk_b = !clk_b;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, parallel_tb);
    #1 data_i = 1;
    #11 sel_i = 1;
    #15 $finish;
  end
endmodule
