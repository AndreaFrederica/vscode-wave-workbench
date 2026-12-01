// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_delay_driver(input bit clk, enable, data_i, inout tri bus);
  logic data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign #(2, 3, 4) bus = enable ? data_q : 1'bz;
endmodule

module clock_delay_observation_tb;
  bit clk, sample_clk, left_enable = 1, right_enable;
  bit left_data = 1, right_data;
  tri bridge;
  logic result;

  always #2 clk = !clk;
  always #5 sample_clk = !sample_clk;
  clock_delay_driver left_driver(clk, left_enable, left_data, bridge);
  clock_delay_driver right_driver(clk, right_enable, right_data, bridge);
  always_ff @(posedge sample_clk) result <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_delay_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_observation_tb);
`endif
    #13 left_enable = 0;
    #7 right_enable = 1;
    #13 right_enable = 0;
    #7 left_enable = 1;
    #1 left_enable = 0;
    #10 $finish;
  end
endmodule
