// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_delay_x_tb;
  bit launch_clk, capture_clk, enable;
  logic data, raw_q, sampled_q;
  logic [31:0] rise_delay = 2, fall_delay = 5, release_delay = 9;
  tri bridge;
  assign #(rise_delay, fall_delay, release_delay) bridge = enable ? raw_q : 1'bz;
  always @(posedge launch_clk) raw_q <= data;
  always @(posedge capture_clk) sampled_q <= bridge;

  task launch(input logic value);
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
    $fsdbDumpvars(0, clock_delay_x_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_x_tb);
`endif
    #1 launch(1);
    #8 enable = 1;    // 10 ns
    #3 capture();    // 13 ns
    #2 launch(1'bx); // 16 ns
    #2 capture();    // 19 ns
    #2 capture();    // 22 ns
    #2 launch(0);    // 25 ns
    #5 capture();    // 31 ns
    rise_delay = 7;
    release_delay = 3;
    #2 launch(1'bx); // 34 ns
    #2 capture();    // 37 ns
    #2 enable = 0;   // 40 ns
    #10 capture();   // 50 ns
    #2 enable = 1;   // 53 ns
    #3 capture();    // 56 ns
    #2 launch(0);    // 59 ns
    #5 capture();    // 65 ns
    #2 rise_delay = 32'b10x1;
    #2 launch(1);    // 70 ns
    #1 capture();    // 72 ns
    #12 capture();   // 85 ns
    #3 $finish;
  end
endmodule
