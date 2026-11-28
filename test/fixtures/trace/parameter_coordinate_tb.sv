// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module parameter_coordinate_core #(parameter integer COLS=4)(
  input logic clk, input logic data_i, output logic q
);
  wire [1:0][0:COLS-1] lanes;
  logic stage = 0;
  initial q = 0;
  assign lanes[1][0] = data_i;
  always @(posedge clk) begin
    stage <= lanes[1][0];
    q <= stage;
  end
endmodule

module parameter_coordinate_tb;
  logic clk = 0;
  logic data_i = 0;
  wire q3, q5;
  parameter_coordinate_core #(.COLS(3)) narrow(clk, data_i, q3);
  parameter_coordinate_core #(.COLS(5)) wide(clk, data_i, q5);
  always #2 clk = !clk;
  initial begin
`ifdef VERILATOR
    $dumpfile("candidate.vcd");
    $dumpvars(0, parameter_coordinate_tb);
`else
    if ($test$plusargs("candidate")) $fsdbDumpfile("candidate.fsdb");
    else $fsdbDumpfile("reference.fsdb");
    $fsdbDumpvars(0, parameter_coordinate_tb, "+all");
`endif
    #1 data_i = $test$plusargs("candidate");
    #6 data_i = 0;
    #8 $finish;
  end
endmodule
