// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_changing_capture_guards_tb;
  bit launch_clk, capture_a, capture_b, capture_skip;
  bit allow_a = 1, block_a, allow_b = 1, allow_skip = 1, changing = 1;
  bit enable_a = 1, enable_b;
  logic [1:0] next_data, a_q, b_q, sampled_q, changing_q;
  tri [1:0] bridge;
  assign (strong0, strong1) #(0) bridge = enable_a ? a_q : 'z;
  assign (weak0, weak1) #(0) bridge = enable_b ? b_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= next_data;
    b_q <= 2'b00;
  end
  always @(posedge capture_a) if (allow_a && !block_a) sampled_q <= bridge;
  always @(posedge capture_b) if (allow_b) sampled_q <= bridge;
  always @(posedge capture_skip) if (allow_skip) sampled_q <= bridge;
  always @(posedge capture_a) if (changing) changing_q <= bridge;
  always @(posedge capture_b) if (allow_b) changing_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_changing_capture_guards_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_changing_capture_guards_tb);
`endif
    next_data = 2'b00;
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_a = 1;
    #1 capture_a = 0;
    #9 allow_skip = 0;
    #0 capture_skip = 1;
    #0 capture_skip = 0;
    sample(2'b11, 1);
    enable_b = 1;
    changing = 0;
    #0;
    sample(2'b10, 0);
    changing = 1;
    capture_b = 1;
    #0 capture_b = 0;
    sample(2'b11, 1);
    sample(2'b00, 0);
  end

  task automatic sample(input logic [1:0] value, input bit use_a);
    next_data = value;
    launch_clk = 1;
    @(bridge);
    if (use_a) capture_a = 1;
    else capture_b = 1;
    @(sampled_q);
    launch_clk = 0;
    capture_a = 0;
    capture_b = 0;
    #0;
  endtask

  initial #22 $finish;
endmodule
