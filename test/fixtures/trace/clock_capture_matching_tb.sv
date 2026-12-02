// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_capture_matching_tb;
  bit launch_clk, capture_a, capture_b, reset_n = 1;
  bit first_launch = 1;
  logic [1:0] left_q, right_q, sampled_q;

  always @(posedge launch_clk) begin
    left_q <= 2'b11;
    right_q <= first_launch ? 2'b00 : 2'b10;
  end
  always @(posedge capture_a or negedge reset_n)
    if (!reset_n) sampled_q <= 2'b01;
    else sampled_q <= left_q;
  always @(posedge capture_b) sampled_q <= right_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_capture_matching_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_capture_matching_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_b = 1;
    #1 capture_b = 0;
    first_launch = 0;
    #1 launch_clk = 1;
    #8 capture_a = 1;
    reset_n = 0;
`ifdef VERILATOR
    #1;
`else
    @(sampled_q);
`endif
    $display("first  %0t %b", $time, sampled_q);
    capture_b = 1;
`ifdef VERILATOR
    #1;
`else
    @(sampled_q);
`endif
    $display("second %0t %b", $time, sampled_q);
    capture_a = 0;
    reset_n = 1;
`ifdef VERILATOR
    #1;
`else
    #0;
`endif
    capture_a = 1;
`ifdef VERILATOR
    #1;
`else
    @(sampled_q);
`endif
    $display("third  %0t %b", $time, sampled_q);
    #1 $finish;
  end
endmodule
