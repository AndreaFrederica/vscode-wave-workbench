// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_repeat_tb;
  logic data_i = 0, enable = 0;
  wire one = ~data_i;
  wire two = data_i ^ enable;
  initial begin
`ifndef VERILATOR
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_repeat_tb, "+all");
`endif
    $dumpfile("trace.vcd");
    $dumpvars(0, x_repeat_tb);
    #2 data_i = 1;
    #2 data_i = 1'bx;
    #2 data_i = 0;
    #2 data_i = 1'bx;
    #2 data_i = 0;
    #2 enable = 1'bx;
    #2 enable = 0;
    #2 data_i = 1;
    #2 $finish;
  end
endmodule
