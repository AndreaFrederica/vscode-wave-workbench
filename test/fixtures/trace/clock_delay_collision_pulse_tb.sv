// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_delay_collision_pulse_tb;
  bit launch_clk, pulse_clk, settled_clk, enable;
  logic raw_q, pulse_q, settled_q;
  tri bridge;

  always @(posedge launch_clk) raw_q <= 1'b1;
  always @(posedge pulse_clk) pulse_q <= bridge;
  always @(posedge settled_clk) settled_q <= bridge;
  assign #(4, 4, 0) bridge = enable ? raw_q : 1'bz;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_delay_collision_pulse_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_delay_collision_pulse_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #8 enable = 1;
    #4;
    #0 pulse_clk = 1;
    #0 enable = 0;
    #0 settled_clk = 1;
    #1 begin
      pulse_clk = 0;
      settled_clk = 0;
    end
    #2 settled_clk = 1;
    #1 settled_clk = 0;
    #4 $finish;
  end
endmodule
