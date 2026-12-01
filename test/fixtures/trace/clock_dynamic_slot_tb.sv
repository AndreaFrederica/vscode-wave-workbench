// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_dynamic_slot_tb;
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
    $fsdbDumpvars(0, clock_dynamic_slot_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_dynamic_slot_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #8 enable = 1;    // 10 ns. Evaluate in the active region with latency 4.
    #0 latency = 8;
    #2 capture();    // 12 ns. Still waiting on a drive.
    #2 capture();    // 15 ns. Observe the drive that settled at 14 ns.
    #4 latency = 2;  // 20 ns. Update latency before evaluating the release.
    #0 enable = 0;
    #1 capture();    // 21 ns. Still driving.
    #2 capture();    // 24 ns. Observe the release at 22 ns.
    #8 $finish;
  end
endmodule
