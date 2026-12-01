// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_distinct_capture_rhs_tb;
  bit launch_clk, capture_a, capture_b, capture_constant;
  bit enable_a = 1, enable_b = 1;
  logic [1:0] next_a, next_b, a_q, b_q, sampled_q;
  tri [1:0] bridge_a, bridge_b;
  assign #(0) bridge_a = enable_a ? a_q : 'z;
  assign #(0) bridge_b = enable_b ? b_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= next_a;
    b_q <= next_b;
  end
  always @(posedge capture_a) sampled_q <= bridge_a;
  always @(posedge capture_b) sampled_q <= bridge_b;
  always @(posedge capture_constant) sampled_q <= 2'b01;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_distinct_capture_rhs_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_distinct_capture_rhs_tb);
`endif
    next_a = 2'b00;
    next_b = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_a = 1;
    #1 capture_a = 0;
    #9;
    next_a = 2'b11;
    next_b = 2'b10;
    launch_clk = 1;
    wait (bridge_a == 2'b11 && bridge_b == 2'b10);
    capture_a = 1;
    @(sampled_q);
    capture_b = 1;
    @(sampled_q);
    capture_constant = 1;
    @(sampled_q);
    capture_a = 0;
    capture_b = 0;
    capture_constant = 0;
  end

  initial #22 $finish;
endmodule
