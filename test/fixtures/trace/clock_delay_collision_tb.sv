// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_delay_collision_tb;
  bit launch_clk, capture_clk;
  bit commit_enable, cancel_enable;
  logic raw_q, commit_q, cancel_q;
  tri commit_bridge, cancel_bridge;
  int unsigned latency = 4;

  always @(posedge launch_clk) raw_q <= 1'b1;
  always @(posedge capture_clk) begin
    commit_q <= commit_bridge;
    cancel_q <= cancel_bridge;
  end
  assign #(latency) commit_bridge = commit_enable ? raw_q : 1'bz;
  assign #(latency) cancel_bridge = cancel_enable ? raw_q : 1'bz;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_delay_collision_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_collision_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #8 begin
      commit_enable = 1;
      cancel_enable = 1;
    end
    #4 cancel_enable = 0;
    #0 commit_enable = 0;
    #12 $finish;
  end

  initial begin
    #12 capture_clk = 1;
    #1 capture_clk = 0;
    #1;
    #0 capture_clk = 1;
    #1 capture_clk = 0;
    #1 capture_clk = 1;
    #1 capture_clk = 0;
    #3 capture_clk = 1;
    #1 capture_clk = 0;
  end
endmodule
