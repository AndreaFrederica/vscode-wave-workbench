// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_recorded_packed_reads_tb;
  bit launch_clk, capture_a, capture_b, row;
  logic left_q, right_q, capture_q;
  wire [1:0][3:0] grid = {2'b00, left_q, 2'b00, right_q, 2'b00};
  always @(posedge launch_clk) begin
    left_q <= 1;
    right_q <= 1;
  end
  always @(posedge capture_a)
    capture_q <= grid[row][row ? 2'd1 : 2'd2];
  always @(posedge capture_b)
    capture_q <= grid[row][row ? 2'd1 : 2'd2];

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_recorded_packed_reads_tb, "+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_recorded_packed_reads_tb);
`endif
    #1 launch_clk = 1;
    #3 capture_a = 1;
    #1 capture_a = 0;
    #9 begin
      capture_a = 1;
`ifdef VERILATOR
      row = 1;
      capture_b = 1;
`else
      row <= 1;
      capture_b <= 1;
`endif
    end
    #4 $finish;
  end
endmodule
