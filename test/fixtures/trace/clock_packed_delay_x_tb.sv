// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_packed_delay_x_tb;
  bit launch_clk, capture_clk, enable;
  logic [1:0] data, raw_q, sampled_q;
  logic [31:0] rise_delay = 2, fall_delay = 5, release_delay = 9;
  tri [1:0] bridge;
  assign #(rise_delay + 0, fall_delay, release_delay) bridge = enable ? raw_q : 'z;
  always @(posedge launch_clk) raw_q <= data;
  always @(posedge capture_clk) sampled_q <= bridge;

  task launch(input logic [1:0] value);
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
    $fsdbDumpvars(0, clock_packed_delay_x_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_packed_delay_x_tb);
`endif
    #1 launch(2'b11);
    #8 enable = 1;       // 10 ns
    #5 capture();        // 15 ns
    #4 launch(2'b1x);    // 20 ns. Unknown low bit.
    #2 capture();        // 23 ns
    #7 capture();        // 31 ns
    #3 launch(2'b10);    // 35 ns
    #6 capture();        // 42 ns
    rise_delay = 8;
    release_delay = 3;
    #2 launch(2'b0x);    // 45 ns. Shortest delay has changed.
    #4 capture();        // 50 ns
    #8 launch(2'bx0);    // 59 ns. Known low bit.
    #5 capture();        // 65 ns
    rise_delay = 32'b10x1;
    #3 launch(2'b01);    // 69 ns. Arithmetic result is unknown in VCS.
    #2 capture();        // 72 ns
    #7 capture();        // 80 ns
    #3 $finish;
  end
endmodule
