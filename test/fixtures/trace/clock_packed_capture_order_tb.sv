// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_packed_capture_order_tb;
  bit launch_clk, capture_clk;
  bit enable_a = 1, enable_b, enable_c;
  logic [1:0] a_q, b_q, c_q, sampled_q;
  tri [1:0] bridge;
  assign #(0) bridge = enable_a ? a_q : 'z;
  assign #(0) bridge = enable_b ? b_q : 'z;
  assign #(0) bridge = enable_c ? c_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= 2'b00;
    b_q <= 2'b11;
    c_q <= 2'b01;
  end
  always @(posedge capture_clk) sampled_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_packed_capture_order_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_packed_capture_order_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12;
    enable_a = 0;
    #0 enable_b = 1;
    #0 capture_clk = 1;
    @(sampled_q);
    capture_clk = 0;
    enable_c = 1;
    #0 capture_clk = 1;
    #1 capture_clk = 0;
  end
  initial #22 $finish;
endmodule
