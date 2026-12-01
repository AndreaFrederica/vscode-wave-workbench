// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_ordered_capture_targets_tb;
  bit launch_clk, capture_a, capture_b, capture_neighbor, capture_constant, capture_extra;
  logic [1:0] data_a, data_neighbor, a_q, neighbor_q;
  logic data_b, b_q;
  logic [0:3] sampled_q;
  logic [1:0] write_bit = 0, write_pair = 2, write_extra = 0;
  always @(posedge launch_clk) begin
    a_q <= data_a;
    b_q <= data_b;
    neighbor_q <= data_neighbor;
  end
  always @(posedge capture_a) sampled_q[0:1] <= a_q;
  always @(posedge capture_b) sampled_q[write_bit] <= b_q;
  always @(posedge capture_neighbor) sampled_q[write_pair +: 2] <= neighbor_q;
  always @(posedge capture_constant) sampled_q[0] <= 1'b1;

  always @(posedge capture_extra) sampled_q[write_extra] <= 1'b1;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_ordered_capture_targets_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_ordered_capture_targets_tb);
`endif
    data_a = 0;
    data_b = 1;
    data_neighbor = 0;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_a = 1;
    capture_neighbor = 1;
    #1 capture_a = 0;
    capture_neighbor = 0;
    #9;
    data_a = 2'b11;
    data_b = 0;
    data_neighbor = 2'b11;
    launch_clk = 1;
    wait (a_q == 2'b11 && b_q == 0 && neighbor_q == 2'b11);
    capture_a = 1;
    @(sampled_q);
    capture_neighbor = 1;
    @(sampled_q);
    capture_b = 1;
    @(sampled_q);
    capture_constant = 1;
    @(sampled_q);
    capture_a = 0;
    capture_neighbor = 0;
    capture_b = 0;
    capture_constant = 0;
    #6 write_extra = 2;
    write_bit = 1;
    #0 capture_extra = 1;
    #0 capture_extra = 0;
    #0 write_bit = 0;
    #0 capture_b = 1;
    @(sampled_q);
    capture_b = 0;
    #4 capture_extra = 1;
    #0 capture_extra = 0;
    write_extra = 0;
    #0 capture_constant = 1;
    @(sampled_q);
    capture_constant = 0;
  end

  initial #26 $finish;
endmodule
