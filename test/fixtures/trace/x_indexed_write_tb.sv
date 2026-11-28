// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_indexed_write_tb;
  logic clk = 0;
  logic [1:0] a = 0;
  logic [2:0] dest = 4, next_dest = 2, bit_index = 1, clipped_index = 0;
  logic [5:0] down = 6'b100001, clipped = 6'b100001;
  logic [0:5] up = 6'b100001;
  logic [3:0] one_bit = 4'b1001;

  always @(posedge clk) begin
    down[dest -: 2] <= a ^ a;
    up[next_dest +: 2] <= a ^ a;
    one_bit[bit_index] <= (a ^ a);
    clipped[clipped_index -: 2] = a ^ a;
    dest = 0;
    next_dest = 0;
    bit_index = 0;
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_indexed_write_tb);
    #4 begin
      a = $test$plusargs("BINARY")
        ? {$test$plusargs("A_HIGH") != 0, $test$plusargs("A_LOW") != 0}
        : 2'bxx;
    end
    #1 clk = 1;
    #1 clk = 0;
    #2 $finish;
  end
endmodule
