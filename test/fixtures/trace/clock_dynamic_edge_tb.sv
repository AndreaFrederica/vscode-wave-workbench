// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_dynamic_edge_tb;
  bit launch_clk, early_clk, late_clk, enable, zero_enable;
  bit zero_early_clk, zero_late_clk;
  logic raw_q, early_q, late_q, zero_early_q, zero_late_q;
  int unsigned latency = 4;
  int unsigned zero_latency = 0;
  tri bridge, zero_bridge;

  always @(posedge launch_clk) raw_q <= 1'b1;
  always @(posedge early_clk) early_q <= bridge;
  always @(posedge late_clk) late_q <= bridge;
  assign #(latency) bridge = enable ? raw_q : 1'bz;
  always @(posedge zero_early_clk) zero_early_q <= zero_bridge;
  always @(posedge zero_late_clk) zero_late_q <= zero_bridge;
  assign #(zero_latency) zero_bridge = zero_enable ? raw_q : 1'bz;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_dynamic_edge_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_dynamic_edge_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #8 enable = 1;
    #0 latency = 8;
    #10 latency = 2;
    #0 enable = 0;
    #10 $finish;
  end

  initial begin
    #14 early_clk = 1;
    #0 late_clk = 1;
    #1 begin
      early_clk = 0;
      late_clk = 0;
    end
    #7 early_clk = 1;
    #0 late_clk = 1;
    #1 begin
      early_clk = 0;
      late_clk = 0;
    end
  end

  initial begin
    #16 zero_early_clk = 1;
    #0 zero_enable = 1;
    #0 zero_latency = 4;
    zero_late_clk = 1;
    #1 begin
      zero_early_clk = 0;
      zero_late_clk = 0;
    end
  end
endmodule
