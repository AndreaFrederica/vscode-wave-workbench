// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_four_state_waveform_tb;
  logic capture_a = 0, reset_n = 1;
  bit launch_clk, capture_b;
  bit first_launch = 1;
  bit reset_launch;
  logic [2:0] left_q, right_q, sampled_q, dual_edge_q;

  always @(posedge launch_clk) begin
    left_q <= reset_launch ? 3'b100 : first_launch ? 3'b011 : 3'b110;
    right_q <= first_launch ? 3'b000 : 3'b111;
  end
  always @(posedge capture_a or negedge reset_n)
    if (reset_n === 1'b0) sampled_q <= 3'b001;
    else sampled_q <= left_q;
  always @(posedge capture_b) sampled_q <= right_q;
  always @(edge capture_a) dual_edge_q <= left_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_four_state_waveform_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_four_state_waveform_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_b = 1;
    #1 capture_b = 0;
    #9 capture_a = 1'bx;
    @(sampled_q);
    $display("clock 0->x %b", sampled_q);
    capture_a = 1'bz;
    #0;
    first_launch = 0;
    launch_clk = 1;
    @(left_q);
    capture_a = 1;
    @(sampled_q);
    $display("clock z->1 %b", sampled_q);
    launch_clk = 0;
    reset_launch = 1;
    #0;
    launch_clk = 1;
    @(left_q);
    reset_n = 1'bx;
    @(sampled_q);
    $display("reset 1->x %b", sampled_q);
    reset_n = 0;
    @(sampled_q);
    $display("reset x->0 %b", sampled_q);
    capture_b = 1;
    @(sampled_q);
    $display("clock 0->1 %b", sampled_q);
    capture_a = 1'bz;
    @(dual_edge_q);
    $display("dual-edge clock 1->z %b", dual_edge_q);
    #1 $finish;
  end
endmodule
