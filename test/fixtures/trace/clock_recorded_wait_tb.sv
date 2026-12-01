// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_recorded_wait_tb;
  bit launch_clk, capture_a, capture_b;
  bit reset_n = 1, ready = 1;
  logic left_q, right_q, capture_q;

  always @(posedge launch_clk) begin
    left_q <= 1;
    right_q <= 1;
  end
  always @(posedge capture_a or negedge reset_n) begin
    if (!reset_n) capture_q <= 1;
    else begin
      wait (ready);
      capture_q <= left_q;
    end
  end
  always @(posedge capture_b) begin
    capture_q <= right_q;
  end

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_recorded_wait_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_recorded_wait_tb);
`endif
    #1 launch_clk = 1;
    #3 capture_a = 1;
    #1 capture_a = 0;
    ready = 0;
    #7 capture_a = 1;
    #1 capture_a = 0;
    #2 capture_a = 1;
    reset_n = 0;
    #5 ready = 1;
`ifdef VERILATOR
    capture_b = 1;
`else
    capture_b <= 1;
`endif
    #4 $finish;
  end
endmodule
