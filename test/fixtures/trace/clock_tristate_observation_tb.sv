// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_tristate_driver (
  input bit clk, enable, data_i,
  inout tri bus
);
  logic data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign bus = enable ? data_q : 1'bz;
endmodule

module clock_tristate_vector_driver (
  input bit clk, enable,
  input logic [0:1] data_i,
  inout tri [1:0] bus
);
  logic [0:1] data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign bus = enable ? data_q : 'z;
endmodule

module clock_tristate_observation_tb;
  bit launch_clk, capture_clk;
  bit enable_left = 1, enable_right, left_i = 1, right_i;
  tri bridge;
  logic capture_q;
  tri [2:3] vector_bridge;
  logic [7:6] vector_q;

  always #2 launch_clk = !launch_clk;
  always #5 capture_clk = !capture_clk;
  clock_tristate_driver left_driver(launch_clk, enable_left, left_i, bridge);
  clock_tristate_driver right_driver(launch_clk, enable_right, right_i, bridge);
  clock_tristate_vector_driver vector_left(launch_clk, enable_left, 2'b1z, vector_bridge);
  clock_tristate_vector_driver vector_right(launch_clk, enable_right, {right_i, 1'b0}, vector_bridge);
  always_ff @(posedge capture_clk) capture_q <= bridge;
  always_ff @(posedge capture_clk) vector_q <= vector_bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_tristate_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_tristate_observation_tb);
`endif
    #10;
    enable_left = 0;
    enable_right = 1;
    #10 enable_right = 0;
    #10;
    enable_left = 1;
    enable_right = 1;
    #7 right_i = 1;
    #13 enable_right = 0;
    #15;
    enable_left = 0;
    enable_right = 1;
    #5 $finish;
  end
endmodule
