// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_repeated_competing_tb;
  bit launch_clk, capture_clk;
  bit enable_a = 1, enable_b, enable_weak;
  logic [1:0] next_data, a_q, b_q, weak_q, sampled_q;
  tri [1:0] bridge;
  assign (strong0, strong1) #(0) bridge = enable_a ? a_q : 'z;
  assign (strong0, strong1) #(0) bridge = enable_b ? b_q : 'z;
  assign (weak0, weak1) #(0) bridge = enable_weak ? weak_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= next_data;
    b_q <= 2'b01;
    weak_q <= 2'b00;
  end
  always @(posedge capture_clk) sampled_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_repeated_competing_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_repeated_competing_tb);
`endif
    next_data = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12;
    update_a(2'b11);
    enable_b = 1;
    @(bridge);
    capture();
    enable_weak = 1;
    #0;
    update_a(2'b10);
    update_a(2'b01);
  end

  task automatic update_a(input logic [1:0] value);
    next_data = value;
    launch_clk = 1;
    @(bridge);
    capture();
    launch_clk = 0;
    #0;
  endtask

  task automatic capture();
    capture_clk = 1;
    @(sampled_q);
    capture_clk = 0;
    #0;
  endtask

  initial #22 $finish;
endmodule
