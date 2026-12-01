// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_repeat_observation_tb;
  bit launch_clk, capture_clk, data_i;
  logic data_q, high_q;
  tri filtered_bus, visible_bus, held_bus;
  logic filtered_q, visible_q, held_q;

  always @(posedge launch_clk) begin
    data_q = data_i;
    high_q = 1'b1;
  end
  assign #(2, 3, 4) filtered_bus = data_q ? high_q : 1'bz;
  assign #(0, 3, 4) visible_bus = data_q ? high_q : 1'bz;
  assign #(0, 3, 4) held_bus = data_q ? 1'bz : high_q;
  always_ff @(posedge capture_clk) begin
    filtered_q <= filtered_bus;
    visible_q <= visible_bus;
    held_q <= held_bus;
  end
  task launch(input bit value);
    data_i = value;
    launch_clk = 1;
    #0 launch_clk = 0;
    #0;
  endtask
  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask
  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_repeat_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_repeat_observation_tb);
`endif
    #1 launch(0);
    #4 capture();
    #4 launch(1);
    launch(0);
    #1 capture();
    #5 capture();
    #6 $finish;
  end
endmodule
