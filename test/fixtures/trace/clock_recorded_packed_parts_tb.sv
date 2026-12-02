// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_recorded_packed_parts_tb;
  bit launch_clk, capture_a, capture_b, row, offset;
  logic [1:0] left_q, right_q, capture_q;
  wire [1:0][0:3] grid = {2'b00, left_q, right_q, 2'b00};

  always @(posedge launch_clk) begin
    left_q <= 2'b10;
    right_q <= 2'b10;
  end
  always @(posedge capture_a)
    capture_q <= grid[row][(offset ? 2'd2 : 2'd0) +: 2];
  always @(posedge capture_b)
    capture_q <= grid[row][(offset ? 2'd3 : 2'd1) -: 2];

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_recorded_packed_parts_tb, "+all");
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_recorded_packed_parts_tb);
`endif
    #1 launch_clk = 1;
    #3 capture_a = 1;
    #1 capture_a = 0;
    #9 begin
      capture_a = 1;
`ifdef VERILATOR
      row = 1;
      offset = 1;
      capture_b = 1;
`else
      row <= 1;
      offset <= 1;
      capture_b <= 1;
`endif
    end
    #4 $finish;
  end
endmodule
