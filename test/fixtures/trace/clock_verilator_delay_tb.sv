// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_verilator_delay_tb;
  bit launch_clk, capture_clk, enable, data;
  logic raw_q, sampled_q;
  tri bridge;
  assign #(2, 5, 9) bridge = enable ? raw_q : 1'bz;
  always @(posedge launch_clk) raw_q <= data;
  always @(posedge capture_clk) sampled_q <= bridge;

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
    $fsdbDumpvars(0, clock_verilator_delay_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_verilator_delay_tb);
`endif
    #1 launch(1);
    #8 enable = 1; // 10 ns.
    #1 capture();
    #1 capture();
    #2 launch(0);  // 16 ns.
    #3 capture();
    #1 capture();
    #2 launch(1);  // 25 ns.
    #2 capture();
    #1 enable = 0; // 30 ns.
    #3 capture();
    #3 capture();
    #2 capture();
    #4 $finish;
  end
endmodule
