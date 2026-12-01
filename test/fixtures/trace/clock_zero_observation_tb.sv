// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_zero_driver(input bit clk, enable, data_i, inout tri bus);
  logic data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign #(0, 0, 3) bus = enable ? data_q : 1'bz;
endmodule

module clock_zero_observation_tb;
  bit clk, sample_clk, left_enable = 1, right_enable;
  bit left_data = 1, right_data;
  tri bridge;
  logic result;
  always #2 clk = !clk;
  always_ff @(posedge sample_clk) result <= bridge;
  clock_zero_driver left_driver(clk, left_enable, left_data, bridge);
  clock_zero_driver right_driver(clk, right_enable, right_data, bridge);

  task sample_edge;
    sample_clk = 1;
    #1 sample_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_zero_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_zero_observation_tb);
`endif
    #5 sample_edge();
    #6 left_enable = 0;
    #3 sample_edge();
    #4 right_enable = 1;
    #5 sample_edge();
    #6 begin
      right_enable = 0;
      left_enable = 1;
    end
    #1 sample_edge();
    #4 sample_edge();
    #4 left_enable = 0;
    #4 sample_edge();
    #1 left_enable = 1;
    #0 sample_edge();
    #4 right_data = 1;
    #5 right_enable = 1;
    #0 sample_edge();
    #4 $finish;
  end
endmodule
