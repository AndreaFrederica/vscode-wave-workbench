// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module coordinate_core(input logic clk, input logic [1:0][0:3] data_i, output logic q);
  logic stage = 0;
  initial q = 0;
  always @(posedge clk) begin
`ifdef PROBE_UNDUMPED_COORDINATE
    stage <= data_i[1][0] ^ data_i[0][0];
`else
    stage <= data_i[1][0];
`endif
    q <= stage;
  end
endmodule

module coordinate_tb;
  logic clk = 0;
  logic [1:0][0:3] data_i = '0;
  wire q;
  coordinate_core dut(clk, data_i, q);
  always #2 clk = !clk;
  initial begin
`ifdef VERILATOR
    $dumpfile("candidate.vcd");
    $dumpvars(0, coordinate_tb);
`else
    if ($test$plusargs("candidate")) $fsdbDumpfile("candidate.fsdb");
    else $fsdbDumpfile("reference.fsdb");
    $fsdbDumpvars(0, coordinate_tb, "+all");
`endif
    #1 data_i[1][0] = $test$plusargs("candidate");
    #6 data_i = '0;
    #8 $finish;
  end
endmodule
