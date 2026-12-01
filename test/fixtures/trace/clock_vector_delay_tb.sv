// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_vector_delay_driver(
  input bit clk, enable,
  input logic [1:0] data_i,
  inout tri [1:0] bus
);
  logic [1:0] data_q;
  always_ff @(posedge clk) data_q <= data_i;
  assign #(2, 3, 4) bus = enable ? data_q : 'z;
endmodule

module clock_vector_delay_tb;
  bit clk, sample_clk, enable = 1;
  logic [1:0] data_i = 2'b01;
  tri [1:0] bridge;
  logic [1:0] result;
  clock_vector_delay_driver source_driver(clk, enable, data_i, bridge);
  always_ff @(posedge sample_clk) result <= bridge;

  task launch;
    clk = 1;
    #0 clk = 0;
  endtask

  task capture;
    sample_clk = 1;
    #1 sample_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_vector_delay_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_vector_delay_tb);
`endif
    #1 launch();
    #4 capture();
    #6 begin
      data_i = 2'b00;
      launch();
    end
    #1 begin
      data_i = 2'b10;
      launch();
    end
    #2;
    #0 capture();
    #1 capture();
    #4 enable = 0;
    #4;
    #0 capture();
    #3 $finish;
  end
endmodule
