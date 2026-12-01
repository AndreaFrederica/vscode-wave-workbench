// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_delay_expression_tb;
  bit launch_clk, capture_clk, enable;
  logic raw_q, sampled_q;
  int unsigned base = 3, offset = 1;
  tri bridge;

  always @(posedge launch_clk) raw_q <= 1'b1;
  always @(posedge capture_clk) sampled_q <= bridge;
  assign #(base + offset) bridge = enable ? raw_q : 1'bz;

  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_delay_expression_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_expression_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #8 enable = 1;  // 10 ns. Delay 3 + 1.
    #1 base = 5;
    #1 capture();
    #2 capture();
    #4 offset = 2;  // 20 ns. Delay 5 + 2.
    #0 enable = 0;
    #1 base = 1;
    #3 capture();
    #4 capture();
    #4 $finish;
  end
endmodule
