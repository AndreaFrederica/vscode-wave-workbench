// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_observation_tb;
  bit launch_clk, capture_clk;
  bit reset_n, choose_right, left_i, right_i;
  logic left_q, right_q, capture_q;

  always #2 launch_clk = !launch_clk;
  always #5 capture_clk = !capture_clk;

  always_ff @(posedge launch_clk) begin
    left_q <= left_i;
    right_q <= right_i;
  end

  always_ff @(posedge capture_clk)
    if (!reset_n) capture_q <= 0;
    else if (choose_right) capture_q <= right_q;
    else capture_q <= left_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_observation_tb);
`endif
    #6;
    reset_n = 1;
    left_i = 1;
    #11 choose_right = 1;
    #13 right_i = 1;
    #7 choose_right = 0;
    #13 $finish;
  end
endmodule
