// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_index_expr_tb;
  logic [7:0] data_i=0;
  logic [3:0] a=0,b=0;
  logic choose=1;
  wire masked = data_i[(a & 4'b0111) | (b & 4'b0010)];
  wire sum = data_i[(a & 4'b0111) + (b & 4'b0001)];
  wire mux = data_i[choose ? (a & 4'b0111) : (b & 4'b0011)];
  wire [2:0] part = data_i[((a & 4'b0111) | (b & 4'b0010)) +: 3];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_index_expr_tb, "+all");
    #2 data_i[0]=1'bx;
    #1 data_i[2]=1'bx;
    #1 a[3]=1'bx; b[0]=1'bx;
    #1 a[2]=1'bx;
    #1 b[1]=1'bx;
    #1 choose=0;
    #1 a[2]=1'b0;
    #1 b[1]=1'b0;
    #3 $finish;
  end
endmodule
