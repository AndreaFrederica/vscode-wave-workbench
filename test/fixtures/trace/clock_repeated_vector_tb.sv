// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_repeated_vector_tb;
  bit launch_clk, capture_clk;
  bit enable_a = 1, enable_b;
  logic [1:0] next_data, a_q, b_q, sampled_q, final_q;
  tri [1:0] bridge;
  assign (strong0, strong1) #(0) bridge = enable_a ? a_q : 'z;
  assign (weak0, weak1) #(0) bridge = enable_b ? b_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= next_data;
    b_q <= 2'b00;
  end
  always @(posedge capture_clk) sampled_q <= bridge;
  always @(negedge capture_clk) final_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_repeated_vector_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_repeated_vector_tb);
`endif
    next_data = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12;
    update_a(2'b11);
    enable_b = 1;
    #0;
    update_a(2'b10);
    update_a(2'b11);
    update_a(2'b00);
    capture_clk = 0;
  end

  task automatic update_a(input logic [1:0] value);
    next_data = value;
    launch_clk = 1;
    @(bridge);
    if (capture_clk) capture_clk = 0;
    #0 capture_clk = 1;
    @(sampled_q);
    launch_clk = 0;
    #0;
  endtask

  initial #22 $finish;
endmodule
