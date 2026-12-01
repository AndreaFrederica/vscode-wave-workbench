// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_iff_waveform_tb;
  bit launch_clk, capture_a, capture_b, capture_skip;
  bit allow_skip = 1;
  logic [1:0] left_q, right_q, skipped_q, sampled_q;
  bit first_launch = 1;

  always @(posedge launch_clk) begin
    left_q <= 2'b11;
    right_q <= first_launch ? 2'b00 : 2'b10;
    skipped_q <= 2'b01;
  end
  always @(posedge capture_a) sampled_q <= left_q;
  always @(posedge capture_b) sampled_q <= right_q;
  always @(posedge capture_skip iff allow_skip) sampled_q <= skipped_q;

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_iff_waveform_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_iff_waveform_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #2 capture_b = 1;
    #1 capture_b = 0;
    first_launch = 0;
    #1 launch_clk = 1;
    #8 allow_skip = 0;
`ifndef VERILATOR
    #0;
`endif
    capture_skip = 1;
`ifndef VERILATOR
    #0;
`endif
    allow_skip = 1;
    capture_a = 1;
`ifdef VERILATOR
    #1;
`else
    @(sampled_q);
`endif
    capture_b = 1;
    #4 $finish;
  end
endmodule
