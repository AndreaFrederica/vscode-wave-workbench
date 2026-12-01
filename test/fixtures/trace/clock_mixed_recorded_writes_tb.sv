// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_mixed_recorded_writes_tb;
  bit launch_clk, capture_a, capture_b;
  bit left_i = 1, right_i = 1;
  logic left_q, right_q, capture_q;

  always @(posedge launch_clk) begin
    left_q <= left_i;
    right_q <= right_i;
  end
  always @(posedge capture_a) capture_q <= left_q;
  always @(posedge capture_b) capture_q <= right_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_mixed_recorded_writes_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_mixed_recorded_writes_tb);
`endif
    #1 launch_clk = 1;
    #3 capture_a = 1;
    #1 capture_a = 0;
    launch_clk = 0;
    left_i = 0;
    right_i = 0;
    #7 launch_clk = 1;
    #2 capture_a = 1;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #1 capture_a = 0;
    capture_b = 0;
    launch_clk = 0;
    right_i = 1;
    #7 launch_clk = 1;
    #2 capture_a = 1;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #4 $finish;
  end
endmodule
