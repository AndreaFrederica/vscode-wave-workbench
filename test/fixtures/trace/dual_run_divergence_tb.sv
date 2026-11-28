// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module dual_run_divergence_pipe (input logic clk, data_i, output bit q);
  bit stage;
  always_ff @(posedge clk) begin
    stage <= data_i;
    q <= stage;
  end
endmodule

module dual_run_divergence_tb;
  bit clk, data_i;
  wire q;
  dual_run_divergence_pipe dut(.clk(clk), .data_i(data_i), .q(q));
  always #2 clk = !clk;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, dual_run_divergence_tb);
    #1 data_i = $test$plusargs("candidate");
    #6 data_i = 0;
    #8 $finish;
  end
endmodule
