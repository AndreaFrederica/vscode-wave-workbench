// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module sampled_tb;
  logic clk = 0;
  logic [4:7] ascending = '0;
  logic signed [-2:1] delta = '0;
  logic [15:12] descending = '0;
  logic [1:0][3:0] packed_multi = '0;
  wire [2:3][-2:1] matrix = packed_multi;
  int signed index = -2;
  always #1 clk = !clk;
  always @(posedge clk) begin
    ascending = ~ascending ^ 4'h7;
    descending = ~descending ^ 4'he;
    delta = ascending[4] ? 4'sb1010 : 4'sb0010;
    packed_multi = {ascending, descending};
    $strobe("COND %0t %b %b %b %b %b", $time, ascending[4], descending[12],
           delta[index], delta < 0, delta[8] === 1'bx);
    $strobe("PACKED %0t %b %b %b %b", $time, packed_multi[1][3],
           matrix[2][index], matrix[2][index+:2], matrix[3][index-1+:2]);
  end
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, sampled_tb);
    #8 $finish;
  end
endmodule
