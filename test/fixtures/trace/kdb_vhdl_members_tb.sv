// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ps
module logic_tb;
  reg mode;
  vhdl_leaf dut(.mode(mode));
  initial begin
    mode = $test$plusargs("changed");
    $fsdbDumpfile("logic.fsdb");
    $fsdbDumpvars(0, logic_tb, "+all");
    #10 $finish;
  end
endmodule
