// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_iff_process_tb;
  bit launch_clk, capture_a, capture_b;
  bit reset_n = 1, enable = 1, hold = 0;
  logic left_q, right_q, capture_q;

  always @(posedge launch_clk) begin
    left_q <= 1;
    right_q <= 1;
  end
  always @(posedge capture_a iff (enable && !hold) or negedge reset_n)
    if (!reset_n) capture_q <= 1;
    else capture_q <= left_q;
  always @(posedge capture_b) capture_q <= right_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_iff_process_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_iff_process_tb);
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
    #1 capture_a = 0;
    capture_b = 0;
    #9 capture_a = 1;
`ifdef VERILATOR
    reset_n = 0;
`else
    reset_n <= 0;
`endif
    #1 capture_a = 0;
    reset_n = 1;
    #9 hold = 1;
    capture_a = 1;
    reset_n = 0;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #1 capture_a = 0;
    capture_b = 0;
    reset_n = 1;
    #9 reset_n = 0;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #4 $finish;
  end
endmodule
