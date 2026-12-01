// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_delay_tuple_tb;
  bit launch_clk, capture_clk, enable, data;
  logic raw_q, sampled_q, sampled_pair_q;
  int unsigned rise_delay = 2, fall_delay = 5, release_delay = 9;
  tri bridge, bridge_pair;
  assign #(rise_delay, fall_delay + 0, release_delay) bridge = enable ? raw_q : 1'bz;
  assign #(rise_delay, fall_delay + 0) bridge_pair = enable ? raw_q : 1'bz;
  always @(posedge launch_clk) raw_q <= data;
  always @(posedge capture_clk) begin
    sampled_q <= bridge;
    sampled_pair_q <= bridge_pair;
  end

  task launch(input bit value);
    data = value;
    launch_clk = 1;
    #1 launch_clk = 0;
  endtask

  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_delay_tuple_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_tuple_tb);
`endif
    #1 launch(1);
    #8 enable = 1;      // 10 ns. Rise due at 12 ns.
    #1 rise_delay = 3;
    #2 capture();      // 13 ns.
    #2 launch(0);      // 16 ns. Fall due at 21 ns.
    #1 fall_delay = 4;
    #2 capture();      // 20 ns.
    #1 capture();      // 22 ns.
    #2 launch(1);      // 25 ns. Rise due at 28 ns.
    #3 capture();      // 29 ns.
    #1 enable = 0;     // 31 ns. Release due at 40 ns (VCS) or 35 ns (Verilator).
    #2 release_delay = 6;
    #1 capture();      // 34 ns.
    #2 capture();      // 37 ns.
    #3 capture();      // 41 ns.
    #4 $finish;
  end
endmodule
