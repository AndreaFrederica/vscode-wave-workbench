// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_packed_driver_order_tb;
  bit launch_clk, early_clk, late_clk;
  bit enable_a = 1, enable_b, enable_c, enable_weak;
  logic [1:0] a_q, b_q, c_q, weak_q, early_q, late_q;
  tri [1:0] bridge;

  assign #(0) bridge = enable_a ? a_q : 'z;
  assign #(0) bridge = enable_b ? b_q : 'z;
  assign #(0) bridge = enable_c ? c_q : 'z;
  assign (weak0, weak1) #(0) bridge = enable_weak ? weak_q : 'z;
  always @(posedge launch_clk) begin
    a_q <= 2'b00;
    b_q <= 2'b11;
    c_q <= 2'b01;
    weak_q <= 2'b00;
  end
  always @(posedge early_clk) early_q <= bridge;
  always @(posedge late_clk) late_q <= bridge;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_packed_driver_order_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_packed_driver_order_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #12 early_clk = 1;
    #0 enable_a = 0;
    #0 enable_b = 1;
    #0 enable_weak = 1;
    late_clk = 1;
    #0 enable_c = 1;
    #1 begin
      early_clk = 0;
      late_clk = 0;
    end
    #4 late_clk = 1;
    #1 late_clk = 0;
    #2 $finish;
  end
endmodule
