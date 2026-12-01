// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_repeated_capture_tb;
  bit launch_clk, capture_clk;
  bit enabled = 1;
  logic [1:0] next_data, source_q, sampled_q;
  tri [1:0] bridge;
  assign #(0) bridge = enabled ? source_q : 'z;
  always @(posedge launch_clk) source_q <= next_data;
  always @(posedge capture_clk) sampled_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_repeated_capture_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_repeated_capture_tb);
`endif
    next_data = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12;
    foreach_change(2'b11);
    foreach_change(2'b10);
    foreach_change(2'b01);
  end

  task automatic foreach_change(input logic [1:0] value);
    next_data = value;
    launch_clk = 1;
    @(bridge);
    capture_clk = 1;
    @(sampled_q);
    launch_clk = 0;
    capture_clk = 0;
    #0;
  endtask

  initial #22 $finish;
endmodule
