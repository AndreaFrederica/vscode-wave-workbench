// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_strength_left (
  input bit clk, enable,
  input logic [1:0] data_i,
  inout tri [1:0] bus
);
  logic [1:0] data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign (weak1, strong0) bus = enable ? data_q : 'z;
endmodule

module clock_strength_right (
  input bit clk, enable,
  input logic [1:0] data_i,
  inout wire [1:0] bus
);
  logic [1:0] data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign (pull0, supply1) bus = enable ? data_q : 'z;
endmodule

module clock_strength_observation_tb;
  bit launch_clk, capture_clk, enable_left = 1, enable_right = 1;
  logic [1:0] left_i = 2'b01, right_i = 2'b10;
  tri [1:0] bridge;
  logic [1:0] capture_q;

  always #2 launch_clk = !launch_clk;
  always #5 capture_clk = !capture_clk;
  clock_strength_left left_driver(launch_clk, enable_left, left_i, bridge);
  clock_strength_right right_driver(launch_clk, enable_right, right_i, bridge);
  always_ff @(posedge capture_clk) capture_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_strength_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_strength_observation_tb);
`endif
    #8 right_i = 2'b00;
    #12 enable_right = 0;
    #8 left_i = 2'bx0;
    right_i = 2'b11;
    enable_right = 1;
    #12 begin
      enable_left = 0;
      enable_right = 0;
    end
    #10 $finish;
  end
endmodule
