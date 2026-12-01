// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_recorded_writes_tb;
  bit launch_clk, capture_a, capture_b;
  logic left_q, right_q, capture_q;

  always @(posedge launch_clk) begin
    left_q <= 1;
    right_q <= 1;
  end
  always @(posedge capture_a) capture_q <= left_q;
  always @(posedge capture_b) capture_q <= right_q;

  // The VCS run schedules the second capture in a subsequent NBA round
  // at the same simulation time. Both writes keep the sampled value.
  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_recorded_writes_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_recorded_writes_tb);
`endif
    #1 launch_clk = 1;
    #3 capture_a = 1;
    #1 capture_a = 0;
    #9 capture_a = 1;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #4 $finish;
  end
endmodule
