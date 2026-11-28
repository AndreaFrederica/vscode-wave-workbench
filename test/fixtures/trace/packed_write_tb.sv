// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module packed_write_core #(parameter int COLS=4)(
  input logic clk, row, data_i, input logic signed [3:0] col,
  input logic [0:COLS-1] payload,
  output logic [1:0][0:COLS-1] lanes, lane_bank
);
  initial begin lanes=0; lane_bank=0; end
  always @(posedge clk) begin
    lanes[row][col] <= data_i;
    lane_bank[row] <= payload;
  end
endmodule

module packed_write_tb;
  logic clk=0, row=0, data_i=0;
  logic signed [3:0] col=0;
  logic [0:2] payload=0;
  wire [1:0][0:2] lanes, lane_bank;
  packed_write_core #(.COLS(3)) dut(clk,row,data_i,col,payload,lanes,lane_bank);
  always #2 clk=!clk;
  initial begin
`ifdef VERILATOR
    $dumpfile("candidate.vcd");
    $dumpvars(0, packed_write_tb);
`else
    if ($test$plusargs("candidate")) $fsdbDumpfile("candidate.fsdb");
    else $fsdbDumpfile("reference.fsdb");
    $fsdbDumpvars(0, packed_write_tb, "+all");
`endif
    #1 row=1;
    data_i=$test$plusargs("candidate");
    payload=data_i ? 3'b110 : 3'b000;
    #4 col=1;
    #4 row=0; col=2;
    #4 col=3;
    #4 col=4'bx;
    #5 $finish;
  end
endmodule
