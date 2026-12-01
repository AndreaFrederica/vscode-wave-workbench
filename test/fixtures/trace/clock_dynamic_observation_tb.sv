// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_dynamic_observation_tb;
  bit launch_clk, capture_clk, enable;
  logic raw_q, sampled_q;
  int unsigned latency = 4;
  tri bridge;
  always @(posedge launch_clk) raw_q <= 1'b1;
  always @(posedge capture_clk) sampled_q <= bridge;
  assign #(latency) bridge = enable ? raw_q : 1'bz;
  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask
  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_dynamic_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_dynamic_observation_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #4 capture();
    #3 enable = 1;
    #1 latency = 8;
    #1 capture();
    #2 capture();
    #3 enable = 0;
    #1 latency = 2;
    #4 capture();
    #4 capture();
    #3 $finish;
  end
endmodule
