// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_packed_counter_tb;
  logic clk = 0;
  logic [7:0] q = 0;
  logic [0:7] asc = 0;
  wire [7:0] incr = q + 8'd1;
  wire [0:7] next_asc = asc + 8'd1;
  always @(posedge clk) begin
    q <= incr;
    asc <= next_asc;
  end
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_packed_counter_tb, "+all");
    repeat (40) #5 clk = ~clk;
    #1 $finish;
  end
endmodule
