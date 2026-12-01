// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_multiple_capture_writers_tb;
  bit launch_clk, capture_clk;
  bit enable_a = 1, enable_b;
  logic [1:0] next_data, a_q, b_q, sampled_q, mixed_q;
  tri [1:0] bridge;
  assign (strong0, strong1) #(0) bridge = enable_a ? a_q : 'z;
  assign (weak0, weak1) #(0) bridge = enable_b ? b_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= next_data;
    b_q <= 2'b00;
  end
  always @(posedge capture_clk) sampled_q <= bridge;
  always @(negedge capture_clk) sampled_q <= bridge;
  always @(posedge capture_clk) mixed_q <= bridge;
  always @(negedge capture_clk) mixed_q <= 2'b10;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_multiple_capture_writers_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_multiple_capture_writers_tb);
`endif
    next_data = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12;
    sample(2'b11);
    enable_b = 1;
    #0;
    sample(2'b10);
    sample(2'b11);
    sample(2'b00);
  end

  task automatic sample(input logic [1:0] value);
    next_data = value;
    launch_clk = 1;
    @(bridge);
    capture_clk = !capture_clk;
    @(sampled_q);
    launch_clk = 0;
    #0;
  endtask

  initial #22 $finish;
endmodule
