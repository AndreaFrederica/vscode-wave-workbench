// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module dynamic_coordinate_core #(parameter int COLS=4)(
  input logic clk, row, input logic signed [3:0] col,
  input logic [1:0][0:COLS-1] lanes, output logic q,
  output logic [0:COLS-1] lane
);
  initial begin q=0; lane=0; end
  always @(posedge clk) begin
    q <= lanes[row][col];
    lane <= lanes[row];
  end
endmodule

module dynamic_coordinate_tb;
  logic clk=0, row=0;
  logic signed [3:0] col=0;
  logic [1:0][0:2] lanes='0;
  wire q;
  wire [0:2] lane;
  dynamic_coordinate_core #(.COLS(3)) dut(clk,row,col,lanes,q,lane);
  always #2 clk=!clk;
  initial begin
`ifdef VERILATOR
    $dumpfile("candidate.vcd");
    $dumpvars(0, dynamic_coordinate_tb);
`else
    if ($test$plusargs("candidate")) $fsdbDumpfile("candidate.fsdb");
    else $fsdbDumpfile("reference.fsdb");
    $fsdbDumpvars(0, dynamic_coordinate_tb, "+all");
`endif
    #1 row=1;
    lanes[1][0]=$test$plusargs("candidate");
`ifdef PROBE_UNDUMPED_DYNAMIC_COORDINATE
    lanes[0][0]=0;
    #4 row=0; col=0;
`else
    lanes[0][0]=1;
    #4 col=1;
`endif
    #4 col=3;
    #4 col=-1;
    #4 col=4'bx;
    #5 $finish;
  end
endmodule
