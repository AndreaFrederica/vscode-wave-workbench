// SPDX-License-Identifier: MPL-2.0

module live_unpacked_memory(input bit clk, input logic [7:0] data, output wire [7:0] a, b, c);
  logic [7:0] words [-1:0][3:2]
`ifndef WW_UNPACKED_DEPOSIT_ONLY
    /* verilator forceable */
`endif
    /* verilator public_flat_rw */;
  logic [7:0] singles [3:2];
  always @(posedge clk) begin
    words[-1][3] <= data;
    words[-1][2] <= data ^ 8'h55;
    words[0][3] <= data ^ 8'hAA;
    words[0][2] <= ~data;
    singles[3] <= data;
    singles[2] <= ~data;
  end
  assign a = words[-1][3];
  assign b = words[-1][2];
  assign c = words[0][3];
endmodule

`ifndef VERILATOR

module live_unpacked_tb;
  bit clk;
  logic [7:0] data = 'h12;
  wire [7:0] a, b, c;
  live_unpacked_memory dut(.*);
  initial begin
    #1ns clk = 1;
    #1ns clk = 0;
    #1ns data = 'h34;
    #1ns clk = 1;
    #1ns clk = 0;
    #1ns data = 'h56;
    #1ns clk = 1;
    #1ns clk = 0;
    #10ns $finish;
  end
endmodule
`endif
